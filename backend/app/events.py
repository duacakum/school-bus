"""WebSocket-хаб, Web Push и исходящие вебхуки (n8n)."""
from __future__ import annotations

import asyncio
import json
import logging
from datetime import datetime, timezone

import httpx
from fastapi import WebSocket
from pywebpush import WebPushException, webpush
from sqlalchemy import delete, select

from .config import settings
from .db import PushSub, Session

log = logging.getLogger("bus.events")
_tasks: set[asyncio.Task] = set()


def _spawn(coro) -> None:
    t = asyncio.create_task(coro)
    _tasks.add(t)
    t.add_done_callback(_tasks.discard)


class Hub:
    """Всем открытым клиентам уходит «update» — они сами перезапрашивают своё состояние
    (так по сокету не утекают данные о чужих детях)."""

    def __init__(self) -> None:
        self.clients: set[WebSocket] = set()

    async def broadcast(self, msg: str = "update") -> None:
        dead = []
        for ws in list(self.clients):
            try:
                await ws.send_text(msg)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self.clients.discard(ws)


hub = Hub()


# ---------- Web Push ----------
def _send(info: dict, payload: dict) -> None:
    webpush(
        subscription_info=info,
        data=json.dumps(payload, ensure_ascii=False),
        vapid_private_key=settings.vapid_private_key,
        vapid_claims={"sub": settings.vapid_subject},  # новый dict на каждый вызов
        ttl=3600,
    )


async def _push(student_ids: list[int], body: str, title: str) -> None:
    if not student_ids or not settings.vapid_private_key:
        return
    async with Session() as db:
        subs = (await db.scalars(select(PushSub).where(PushSub.student_id.in_(student_ids)))).all()

    async def one(sub: PushSub) -> None:
        info = {"endpoint": sub.endpoint, "keys": {"p256dh": sub.p256dh, "auth": sub.auth}}
        payload = {"title": title, "body": body, "tag": "bus", "url": f"/t/{sub.student.parent_token}"}
        try:
            await asyncio.to_thread(_send, info, payload)
        except WebPushException as e:
            code = getattr(getattr(e, "response", None), "status_code", None)
            if code in (404, 410):
                async with Session() as db:
                    await db.execute(delete(PushSub).where(PushSub.id == sub.id))
                    await db.commit()
            else:
                log.warning("push failed: %s", e)
        except Exception as e:  # noqa: BLE001
            log.warning("push error: %s", e)

    await asyncio.gather(*(one(s) for s in subs))


def push(student_ids, body: str, title: str = "Школьная развозка") -> None:
    """Fire-and-forget: рассылка не задерживает ответ боту/API."""
    ids = [i for i in student_ids if i]
    if ids:
        _spawn(_push(ids, body, title))


# ---------- Webhooks ----------
async def _post(payload: dict) -> None:
    try:
        async with httpx.AsyncClient(timeout=8) as c:
            await c.post(settings.outgoing_webhook_url, json=payload)
    except Exception as e:  # noqa: BLE001
        log.warning("webhook failed: %s", e)


def emit(event: str, student, direction: str, trip_id: int | None) -> None:
    """trip_started | stop_arrived | student_boarded | student_skipped | student_missed | trip_completed"""
    if not settings.outgoing_webhook_url or student is None:
        return
    _spawn(_post({
        "event": event,
        "time": datetime.now(timezone.utc).isoformat(),
        "trip_id": trip_id,
        "direction": direction,
        "student": student.name,
        "grade": student.grade,
        "parent_phone": student.parent_phone,
    }))
