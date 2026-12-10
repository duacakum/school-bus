"""Конечный автомат рейса. Единственное место, где меняется состояние."""
from __future__ import annotations

import asyncio
import secrets
from datetime import datetime
from typing import Optional
from zoneinfo import ZoneInfo

from sqlalchemy import select

from . import events
from .config import settings
from .db import PushSub, Session, Skip, Student, Trip, TripStop, utcnow

LOCK = asyncio.Lock()
ACTIVE = ("en_route", "arrived")


# ---------- утилиты ----------
def now_local() -> datetime:
    return datetime.now(ZoneInfo(settings.timezone))


def today() -> str:
    return now_local().date().isoformat()


def planned_direction() -> str:
    return "morning" if now_local().hour < 12 else "evening"


def order_col(direction: str):
    return Student.order_morning if direction == "morning" else Student.order_evening


def current(trip: Trip) -> Optional[TripStop]:
    return next((s for s in trip.stops if s.status in ACTIVE), None)


def _advance(trip: Trip) -> None:
    """Если сейчас нет активной остановки — первая pending становится en_route."""
    if current(trip):
        return
    for s in trip.stops:
        if s.status == "pending":
            s.status = "en_route"
            s.updated_at = utcnow()
            return


def leg_info(trip: Trip) -> Optional[dict]:
    """Перегон: автобус отъехал от прошлой остановки и едет к текущей (en_route).
    None, если едем к первой остановке или стоим на проверке в конце."""
    if trip.status != "in_progress" or not trip.leg_started_at:
        return None
    cur = current(trip)
    if not cur or cur.status != "en_route":
        return None
    prev = [s for s in trip.stops if s.position < cur.position and s.status in ("done", "missed")]
    if not prev:
        return None
    return {"from": prev[-1].position, "to": cur.position, "seconds": settings.leg_seconds,
            "elapsed": max(0.0, (utcnow() - trip.leg_started_at).total_seconds())}


def parent_link(st: Student) -> str:
    return f"{settings.base_url.rstrip('/')}/t/{st.parent_token}"


async def active_trip(db) -> Optional[Trip]:
    return (await db.scalars(
        select(Trip).where(Trip.status == "in_progress").order_by(Trip.id.desc()).limit(1)
    )).first()


async def _student(db, token: str) -> Optional[Student]:
    return (await db.scalars(
        select(Student).where(Student.parent_token == token, Student.active.is_(True))
    )).first()


# ---------- ученики ----------
async def create_student(name, grade, address, om, oe, phone="") -> Student:
    async with Session() as db:
        st = Student(name=name, grade=grade, address=address, order_morning=om, order_evening=oe,
                     parent_phone=phone, parent_token=secrets.token_urlsafe(9))
        db.add(st)
        await db.commit()
    await events.hub.broadcast()
    return st


async def list_students() -> list[Student]:
    async with Session() as db:
        return list((await db.scalars(
            select(Student).where(Student.active.is_(True)).order_by(Student.order_morning, Student.id)
        )).all())


async def deactivate_student(sid: int) -> bool:
    async with Session() as db:
        st = await db.get(Student, sid)
        if not st or not st.active:
            return False
        st.active = False
        await db.commit()
    await events.hub.broadcast()
    return True


# ---------- рейс ----------
async def start_trip(direction: str, chat_id=None, message_id=None) -> Optional[Trip]:
    """None — рейс уже идёт. ValueError — нет активных учеников."""
    async with LOCK, Session() as db:
        if await active_trip(db):
            return None
        students = list((await db.scalars(
            select(Student).where(Student.active.is_(True)).order_by(order_col(direction), Student.id)
        )).all())
        if not students:
            raise ValueError("no_students")
        skipped = set((await db.scalars(
            select(Skip.student_id).where(Skip.day == today(), Skip.direction == direction)
        )).all())
        stops = [TripStop(student=s, position=i, kind="student",
                          status="skipped" if s.id in skipped else "pending")
                 for i, s in enumerate(students)]
        stops.append(TripStop(student=None, position=len(students), kind="final", status="pending"))
        trip = Trip(direction=direction, day=today(), card_chat_id=chat_id,
                    card_message_id=message_id, stops=stops, leg_started_at=utcnow())
        _advance(trip)
        db.add(trip)
        await db.commit()

    riders = [s for s in stops if s.kind == "student" and s.status != "skipped"]
    events.push([s.student.id for s in riders], "Школьный автобус выехал на маршрут")
    for s in riders:
        events.emit("trip_started", s.student, direction, trip.id)
    await events.hub.broadcast()
    return trip


async def bind_card(trip_id: int, chat_id: int, message_id: int) -> None:
    async with Session() as db:
        trip = await db.get(Trip, trip_id)
        if trip and (trip.card_chat_id, trip.card_message_id) != (chat_id, message_id):
            trip.card_chat_id, trip.card_message_id = chat_id, message_id
            await db.commit()


_NEW = {"arrive": "arrived", "board": "done", "miss": "missed"}
_NEED = {"arrive": "en_route", "board": "arrived", "wait": "arrived", "miss": "arrived"}


async def act(action: str, trip_id: int, stop_id: int) -> bool:
    """arrive | board | wait | miss — действия на остановке ученика. False — кнопка устарела."""
    async with LOCK, Session() as db:
        trip = await db.get(Trip, trip_id)
        if not trip or trip.status != "in_progress":
            return False
        stop = next((s for s in trip.stops if s.id == stop_id), None)
        if not stop or stop.kind != "student" or stop.status != _NEED[action]:
            return False
        st, direction, nxt = stop.student, trip.direction, None
        if action == "wait":
            nxt = next((s for s in trip.stops if s.position > stop.position
                        and s.kind == "student" and s.status == "pending"), None)
        else:
            stop.status = _NEW[action]
            stop.updated_at = utcnow()
            if action != "arrive":
                trip.leg_started_at = utcnow()      # «Сел» / «Не вышел» = автобус тронулся, пошёл перегон
                _advance(trip)
        await db.commit()

    if action == "arrive":
        events.push([st.id], "Автобус у вашего подъезда, можно выходить")
        events.emit("stop_arrived", st, direction, trip_id)
    elif action == "board":
        events.push([st.id], f"{st.name} в автобусе" if direction == "morning"
                    else f"{st.name} вышел(ла) на остановке")
        events.emit("student_boarded", st, direction, trip_id)
    elif action == "miss":
        events.push([st.id], f"{st.name} не вышел(ла) к автобусу. Автобус продолжает маршрут")
        events.emit("student_missed", st, direction, trip_id)
    elif action == "wait":
        events.push([st.id], "Автобус ждёт у подъезда")
        if nxt:
            events.push([nxt.student.id], "Небольшая задержка на 2–3 минуты")
    await events.hub.broadcast()
    return True


async def finish(action: str, trip_id: int) -> bool:
    """request — «Завершить», back — «Назад», confirm — «Салон проверен»."""
    async with LOCK, Session() as db:
        trip = await db.get(Trip, trip_id)
        if not trip or trip.status != "in_progress":
            return False
        fin = trip.stops[-1]
        if action == "request" and fin.status == "en_route":
            trip.awaiting_check, fin.status, trip.leg_started_at = True, "arrived", None
        elif action == "back" and trip.awaiting_check:
            trip.awaiting_check, fin.status = False, "en_route"
        elif action == "confirm" and trip.awaiting_check:
            trip.awaiting_check, fin.status = False, "done"
            trip.status, trip.finished_at = "completed", utcnow()
        else:
            return False
        fin.updated_at = utcnow()
        direction = trip.direction
        done = [s.student for s in trip.stops if s.kind == "student" and s.status == "done"]
        await db.commit()

    if action == "confirm":
        events.push([s.id for s in done], "Дети доставлены в школу" if direction == "morning"
                    else "Все дети доставлены домой")
        for s in done:
            events.emit("trip_completed", s, direction, trip_id)
    await events.hub.broadcast()
    return True


async def reset_trip() -> Optional[Trip]:
    async with LOCK, Session() as db:
        trip = await active_trip(db)
        if not trip:
            return None
        trip.status, trip.awaiting_check, trip.finished_at = "cancelled", False, utcnow()
        await db.commit()
    await events.hub.broadcast()
    return trip


# ---------- действия родителя ----------
async def parent_skip(token: str, skip: bool) -> tuple[str, Optional[Student]]:
    """-> ('ok' | 'late' | 'none', student)"""
    direction, trip_id = planned_direction(), None
    async with LOCK, Session() as db:
        st = await _student(db, token)
        if not st:
            return "none", None
        trip = await active_trip(db)
        if trip:
            direction, trip_id = trip.direction, trip.id
            stop = next((s for s in trip.stops if s.student_id == st.id), None)
            if not stop:
                return "late", st
            if skip:
                if stop.status == "skipped":
                    return "ok", st
                if stop.status not in ("pending", "en_route"):
                    return "late", st
                stop.status = "skipped"
            else:
                if stop.status != "skipped":
                    return "ok", st
                if any(s.position > stop.position and s.status != "pending" for s in trip.stops):
                    return "late", st
                stop.status = "pending"
            stop.updated_at = utcnow()
            _advance(trip)
        else:
            if await db.scalar(select(Trip.id).where(Trip.status == "completed", Trip.day == today(),
                                                     Trip.direction == direction).limit(1)):
                return "late", st
            cond = (Skip.student_id == st.id, Skip.day == today(), Skip.direction == direction)
            existing = await db.scalar(select(Skip).where(*cond))
            if skip and not existing:
                db.add(Skip(student_id=st.id, day=today(), direction=direction))
            elif not skip and existing:
                await db.delete(existing)
        await db.commit()
    if skip:
        events.emit("student_skipped", st, direction, trip_id)
    return "ok", st


async def save_subscription(token: str, endpoint: str, p256dh: str, auth: str) -> bool:
    async with Session() as db:
        st = await _student(db, token)
        if not st:
            return False
        sub = await db.scalar(select(PushSub).where(PushSub.endpoint == endpoint))
        if sub:
            sub.student_id, sub.p256dh, sub.auth = st.id, p256dh, auth
        else:
            db.add(PushSub(student_id=st.id, endpoint=endpoint, p256dh=p256dh, auth=auth))
        await db.commit()
        return True


async def token_valid(token: str) -> bool:
    async with Session() as db:
        return await _student(db, token) is not None


async def parent_state(token: str) -> Optional[dict]:
    """Состояние для PWA. Чужие дети обезличены: наружу идут только позиция/статус/метка mine."""
    async with Session() as db:
        st = await _student(db, token)
        if not st:
            return None
        trip = await active_trip(db)
        phase, leg = "in_progress", None
        if trip is None:
            direction = planned_direction()
            trip = (await db.scalars(
                select(Trip).where(Trip.status == "completed", Trip.day == today(), Trip.direction == direction)
                .order_by(Trip.id.desc()).limit(1))).first()
            phase = "completed"
        else:
            direction = trip.direction

        if trip:
            leg = leg_info(trip)
            stops = [{"position": s.position, "kind": s.kind, "status": s.status,
                      "mine": s.student_id == st.id} for s in trip.stops]
        else:
            phase = "waiting"
            students = (await db.scalars(
                select(Student).where(Student.active.is_(True)).order_by(order_col(direction), Student.id)
            )).all()
            skipped = set((await db.scalars(
                select(Skip.student_id).where(Skip.day == today(), Skip.direction == direction))).all())
            stops = [{"position": i, "kind": "student", "status": "skipped" if s.id in skipped else "pending",
                      "mine": s.id == st.id} for i, s in enumerate(students)]
            stops.append({"position": len(stops), "kind": "final", "status": "pending", "mine": False})

    mine = next((s for s in stops if s["mine"]), None)
    can_skip = can_unskip = False
    if mine and phase != "completed":
        if phase == "waiting":
            can_skip, can_unskip = mine["status"] == "pending", mine["status"] == "skipped"
        else:
            can_skip = mine["status"] in ("pending", "en_route")
            can_unskip = mine["status"] == "skipped" and all(
                s["status"] == "pending" for s in stops if s["position"] > mine["position"])
    return {
        "student": {"name": st.name, "grade": st.grade},
        "direction": direction, "phase": phase, "stops": stops,
        "can_skip": can_skip, "can_unskip": can_unskip, "leg": leg,
        "staff_phone": settings.staff_phone, "vapid_public_key": settings.vapid_public_key,
    }
