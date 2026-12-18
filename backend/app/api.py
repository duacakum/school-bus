import secrets

from fastapi import APIRouter, Header, HTTPException, WebSocket, WebSocketDisconnect
from pydantic import BaseModel

from . import events, service, tgbot
from .config import settings

router = APIRouter()


class SubIn(BaseModel):
    endpoint: str
    keys: dict[str, str]


class GpsIn(BaseModel):
    lat: float
    lng: float


@router.post("/api/gps")
async def gps(p: GpsIn, x_gps_token: str = Header(default="")):
    """Живая позиция автобуса (необязательно). Без GPS_TOKEN в .env эндпоинт выключен."""
    ok = settings.gps_token and secrets.compare_digest(x_gps_token.encode(), settings.gps_token.encode())
    if not ok:
        raise HTTPException(403, "GPS отключён или неверный токен")
    if not (-90 <= p.lat <= 90 and -180 <= p.lng <= 180):
        raise HTTPException(422, "Неверные координаты")
    await events.hub.broadcast(f"gps:{p.lat:.6f},{p.lng:.6f}")
    return {"ok": True}


@router.get("/api/track/{token}")
async def track(token: str):
    state = await service.parent_state(token)
    if state is None:
        raise HTTPException(404, "Ссылка недействительна")
    return state


async def _skip(token: str, flag: bool):
    code, st = await service.parent_skip(token, flag)
    if code == "none":
        raise HTTPException(404, "Ссылка недействительна")
    if code == "late":
        raise HTTPException(409, "Автобус уже подъехал к остановке — изменить нельзя")
    await events.hub.broadcast()
    await tgbot.refresh_card()
    await tgbot.notify_staff(f"🚫 <b>{st.name}</b>: сегодня не едет" if flag
                             else f"↩️ <b>{st.name}</b>: возвращён(а) в рейс")
    return await service.parent_state(token)


@router.post("/api/track/{token}/skip")
async def skip(token: str):
    return await _skip(token, True)


@router.post("/api/track/{token}/unskip")
async def unskip(token: str):
    return await _skip(token, False)


@router.post("/api/track/{token}/subscribe")
async def subscribe(token: str, sub: SubIn):
    if not await service.save_subscription(token, sub.endpoint, sub.keys.get("p256dh", ""), sub.keys.get("auth", "")):
        raise HTTPException(404, "Ссылка недействительна")
    return {"ok": True}


@router.get("/api/manifest/{token}")
async def manifest(token: str):
    """Манифест с персональным start_url — иначе установленное PWA открылось бы без токена."""
    from fastapi.responses import JSONResponse
    return JSONResponse({
        "name": "Школьная развозка", "short_name": "Развозка",
        "start_url": f"/t/{token}", "scope": "/", "display": "standalone",
        "background_color": "#000000", "theme_color": "#000000", "lang": "ru",
        "icons": [{"src": "/icons/icon-192.png", "sizes": "192x192", "type": "image/png", "purpose": "any maskable"},
                  {"src": "/icons/icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any maskable"}],
    }, media_type="application/manifest+json")


@router.websocket("/ws/{token}")
async def ws(ws: WebSocket, token: str):
    await ws.accept()
    if not await service.token_valid(token):
        return await ws.close(code=4404)
    events.hub.clients.add(ws)
    try:
        while True:
            if await ws.receive_text() == "ping":
                await ws.send_text("pong")
    except WebSocketDisconnect:
        pass
    finally:
        events.hub.clients.discard(ws)
