"""Telegram-бот водителя/сопровождающего: вся работа в одной обновляемой карточке."""
from __future__ import annotations

import logging
from html import escape
from typing import Optional

from aiogram import Bot, Dispatcher, F, Router
from aiogram.client.default import DefaultBotProperties
from aiogram.enums import ParseMode
from aiogram.exceptions import TelegramBadRequest
from aiogram.filters import Command, CommandObject, CommandStart
from aiogram.types import (BotCommand, BotCommandScopeChat, CallbackQuery, InlineKeyboardButton,
                           InlineKeyboardMarkup, Message)
from sqlalchemy import select

from . import service
from .config import settings
from .db import Session, Skip, Student, Trip

log = logging.getLogger("bus.bot")
bot: Optional[Bot] = (Bot(settings.bot_token, default=DefaultBotProperties(parse_mode=ParseMode.HTML))
                      if settings.bot_token else None)
dp = Dispatcher()
router = Router()
dp.include_router(router)


def is_staff(uid: int) -> bool:
    return uid in settings.staff_ids


def is_admin(uid: int) -> bool:
    return uid in settings.admin_ids


def kb(*rows: list[tuple[str, str]]) -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup(inline_keyboard=[
        [InlineKeyboardButton(text=t, callback_data=d) for t, d in row] for row in rows])


# ---------- отрисовка карточки ----------
async def _idle(db, note: Optional[str]):
    day = service.today()
    lines = ([note, ""] if note else []) + ["🚌 <b>Школьная развозка</b>", f"Сегодня {day}", ""]
    for d, icon, label in (("morning", "🌅", "Утро → школа"), ("evening", "🌇", "Вечер → домой")):
        students = (await db.scalars(select(Student).where(Student.active.is_(True))
                                     .order_by(service.order_col(d), Student.id))).all()
        skipped = set((await db.scalars(select(Skip.student_id).where(Skip.day == day, Skip.direction == d))).all())
        lines.append(f"{icon} {label}: едет <b>{len(students) - len(skipped & {s.id for s in students})}</b> из {len(students)}")
        miss = [escape(s.name) for s in students if s.id in skipped]
        if miss:
            lines.append("    🚫 не едут: " + ", ".join(miss))
    lines += ["", "Выберите рейс:"]
    return "\n".join(lines), kb([("🚌 Начать утренний рейс", "go:morning")],
                                [("🏠 Начать вечерний рейс", "go:evening")])


def _trip(trip: Trip, note: Optional[str]):
    morning = trip.direction == "morning"
    stops, cur = trip.stops, service.current(trip)
    students = [s for s in stops if s.kind == "student"]
    cnt = lambda *st: sum(s.status in st for s in students)  # noqa: E731
    prog = (f"✅ {cnt('done')}   🚫 {cnt('skipped')}   ⚠️ {cnt('missed')}   "
            f"⏳ {cnt('pending', 'en_route', 'arrived')}")
    skipped = [escape(s.student.name) for s in students if s.status == "skipped"]
    head = f"{'🌅' if morning else '🌇'} <b>{'Утренний' if morning else 'Вечерний'} рейс</b>"
    tail = ("\n🚫 Не едут: " + ", ".join(skipped)) if skipped else ""
    pre = f"{note}\n\n" if note else ""

    if cur is None:
        return f"{pre}{head}\n\n{prog}", kb([("🔄 Обновить", "ref:0")])

    step = f"{cur.position + 1:02d} из {len(stops):02d}"
    if cur.kind == "final":
        if trip.awaiting_check:
            text = (f"{pre}{head} · {step}\n\n🔒 <b>Проверка безопасности</b>\n"
                    "Пройдите по салону и убедитесь, что в нём не осталось детей и вещей.")
            return text, kb([("👀 Салон проверен, детей внутри нет", f"chk:{trip.id}")],
                            [("↩️ Назад", f"bck:{trip.id}")])
        where = "Приехали в школу" if morning else "Все дома"
        return (f"{pre}{head} · {step}\n\n🏁 Все остановки пройдены.\n\n{prog}{tail}",
                kb([(f"🏁 {where} / Завершить", f"fin:{trip.id}")]))

    st = cur.student
    nxt = next((s for s in students if s.position > cur.position and s.status == "pending"), None)
    leg = service.leg_info(trip)
    left = max(0, int((leg["seconds"] - leg["elapsed"] + 59) // 60)) if leg else 0
    state = ("🟠 На месте — ждём ребёнка" if cur.status == "arrived"
             else "🚌 Едем к остановке" + (f" · перегон ≈ {left} мин" if left else ""))
    text = (f"{pre}{head} · <b>{step}</b>\n\n👤 <b>{escape(st.name)}</b> · {escape(st.grade)} класс\n"
            f"📍 {escape(st.address)}\n\n{state}\n\n{prog}{tail}"
            + (f"\nДалее: {escape(nxt.student.name)}" if nxt else ""))
    ref = f"{trip.id}:{cur.id}"
    if cur.status == "en_route":
        return text, kb([("📍 Я на месте", f"arr:{ref}")])
    return text, kb([("✅ Сел(а)" if morning else "✅ Вышел(ла)", f"brd:{ref}")],
                    [("⏳ Ждём 2 мин", f"wait:{ref}"), ("🚫 Не вышел", f"mis:{ref}")])


async def render(note: Optional[str] = None):
    async with Session() as db:
        trip = await service.active_trip(db)
        return _trip(trip, note) if trip else await _idle(db, note)


async def _edit(chat_id: int, message_id: int, note: Optional[str] = None) -> None:
    text, markup = await render(note)
    try:
        await bot.edit_message_text(text, chat_id=chat_id, message_id=message_id, reply_markup=markup)
    except TelegramBadRequest as e:
        if "not modified" not in str(e):
            log.warning("edit failed: %s", e)


async def refresh_card() -> None:
    """Вызывается API после действий родителя — карточка пересчитывается без перезапуска."""
    if not bot:
        return
    async with Session() as db:
        trip = await service.active_trip(db)
    if trip and trip.card_chat_id and trip.card_message_id:
        await _edit(trip.card_chat_id, trip.card_message_id)


async def notify_staff(text: str) -> None:
    if not bot:
        return
    for uid in settings.staff_ids:
        try:
            await bot.send_message(uid, text)
        except Exception as e:  # noqa: BLE001
            log.warning("notify %s failed: %s", uid, e)


# ---------- хендлеры персонала ----------
@router.message(CommandStart())
@router.message(Command("menu"))
async def start(m: Message):
    uid = m.from_user.id
    if is_staff(uid):
        text, markup = await render()
        sent = await m.answer(text, reply_markup=markup)
        async with Session() as db:
            trip = await service.active_trip(db)
        if trip:
            await service.bind_card(trip.id, sent.chat.id, sent.message_id)
    elif not is_admin(uid):
        await m.answer(f"Нет доступа. Ваш Telegram ID: <code>{uid}</code>\nПередайте его администратору.")
    if is_admin(uid):
        await m.answer(ADMIN_HELP)


@router.callback_query(F.data)
async def on_cb(cb: CallbackQuery):
    if not is_staff(cb.from_user.id):
        return await cb.answer("Нет доступа", show_alert=True)
    p = cb.data.split(":")
    kind, toast, note = p[0], None, None
    try:
        if kind == "go":
            trip = await service.start_trip(p[1], cb.message.chat.id, cb.message.message_id)
            toast = None if trip else "Рейс уже идёт"
        elif kind in ("arr", "brd", "wait", "mis"):
            act = {"arr": "arrive", "brd": "board", "wait": "wait", "mis": "miss"}[kind]
            ok = await service.act(act, int(p[1]), int(p[2]))
            toast = ("Родителям отправлено напоминание" if kind == "wait" else None) if ok else "Карточка устарела — обновил"
        elif kind in ("fin", "bck", "chk"):
            act = {"fin": "request", "bck": "back", "chk": "confirm"}[kind]
            ok = await service.finish(act, int(p[1]))
            if not ok:
                toast = "Карточка устарела — обновил"
            elif kind == "chk":
                note = "✅ <b>Рейс завершён.</b> Родителям отправлено уведомление."
    except ValueError:
        toast = "В базе нет активных учеников"
    await cb.answer(toast)
    await _edit(cb.message.chat.id, cb.message.message_id, note)
    async with Session() as db:
        trip = await service.active_trip(db)
    if trip:
        await service.bind_card(trip.id, cb.message.chat.id, cb.message.message_id)


# ---------- команды администратора ----------
ADMIN_HELP = (
    "<b>Команды администратора</b>\n"
    "/add_student Имя | Класс | Адрес | порядок_утро | порядок_вечер [| телефон родителя]\n"
    "/students — список и ссылки\n"
    "/del_student ID — убрать ученика из рейсов\n"
    "/reset_trip — сбросить зависший рейс"
)


@router.message(Command("add_student"))
async def add_student(m: Message, command: CommandObject):
    if not is_admin(m.from_user.id):
        return
    parts = [x.strip() for x in (command.args or "").split("|")]
    try:
        if len(parts) < 5 or not all(parts[:3]):
            raise ValueError
        om, oe = int(parts[3]), int(parts[4])
    except ValueError:
        return await m.answer("Формат:\n<code>/add_student Аня Смирнова | 2А | Абая 12, подъезд 3 | 1 | 4</code>\n"
                              "(необязательно 6-м полем — телефон родителя)")
    st = await service.create_student(parts[0], parts[1], parts[2], om, oe, parts[5] if len(parts) > 5 else "")
    await m.answer(f"✅ <b>{escape(st.name)}</b> добавлен(а) (id {st.id})\n"
                   f"Ссылка для родителей:\n{service.parent_link(st)}")


@router.message(Command("students"))
async def students(m: Message):
    if not is_admin(m.from_user.id):
        return
    items = await service.list_students()
    if not items:
        return await m.answer("Учеников пока нет. /add_student")
    blocks = [f"<b>{s.id}. {escape(s.name)}</b> · {escape(s.grade)}\n📍 {escape(s.address)}\n"
              f"🌅 №{s.order_morning}   🌇 №{s.order_evening}\n🔗 {service.parent_link(s)}" for s in items]
    for i in range(0, len(blocks), 10):
        await m.answer("\n\n".join(blocks[i:i + 10]), disable_web_page_preview=True)


@router.message(Command("del_student"))
async def del_student(m: Message, command: CommandObject):
    if not is_admin(m.from_user.id):
        return
    arg = (command.args or "").strip()
    ok = arg.isdigit() and await service.deactivate_student(int(arg))
    await m.answer("🗑 Убран из рейсов" if ok else "Не нашёл такого ученика. Формат: /del_student ID")


@router.message(Command("reset_trip"))
async def reset_trip(m: Message):
    if not is_admin(m.from_user.id):
        return
    trip = await service.reset_trip()
    if not trip:
        return await m.answer("Активного рейса нет.")
    if trip.card_chat_id and trip.card_message_id:
        await _edit(trip.card_chat_id, trip.card_message_id, "♻️ Рейс сброшен администратором.")
    await m.answer("♻️ Рейс сброшен. Родители увидят «Ожидаем выезд».")


async def run_polling() -> None:
    # Long polling не работает, пока у бота выставлен webhook — снимаем его
    await bot.delete_webhook(drop_pending_updates=False)
    staff_cmds = [BotCommand(command="start", description="Карточка рейса")]
    admin_cmds = staff_cmds + [
        BotCommand(command="students", description="Ученики и ссылки родителей"),
        BotCommand(command="add_student", description="Добавить ученика"),
        BotCommand(command="del_student", description="Убрать ученика"),
        BotCommand(command="reset_trip", description="Сбросить зависший рейс"),
    ]
    for uid in settings.staff_ids | settings.admin_ids:      # меню команд для своих; чат мог ещё не существовать
        try:
            cmds = admin_cmds if uid in settings.admin_ids else staff_cmds
            await bot.set_my_commands(cmds, scope=BotCommandScopeChat(chat_id=uid))
        except Exception:  # noqa: BLE001
            pass
    me = await bot.get_me()
    log.info("Бот @%s запущен. Водители: %s, админы: %s", me.username,
             sorted(settings.staff_ids) or "—", sorted(settings.admin_ids) or "—")
    await dp.start_polling(bot, handle_signals=False)
