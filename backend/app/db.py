from __future__ import annotations

from datetime import datetime, timezone
from typing import Optional

from sqlalchemy import BigInteger, ForeignKey, String, Text, UniqueConstraint
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship

from .config import settings


def utcnow() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


engine = create_async_engine(settings.database_url)
Session = async_sessionmaker(engine, expire_on_commit=False)


class Base(DeclarativeBase):
    pass


class Student(Base):
    __tablename__ = "students"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(80))
    grade: Mapped[str] = mapped_column(String(20))
    address: Mapped[str] = mapped_column(String(200))
    order_morning: Mapped[int] = mapped_column(default=0)
    order_evening: Mapped[int] = mapped_column(default=0)
    parent_token: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    parent_phone: Mapped[str] = mapped_column(String(32), default="")
    active: Mapped[bool] = mapped_column(default=True)


class Skip(Base):
    """«Сегодня не едем», нажатое до старта рейса."""
    __tablename__ = "skips"
    __table_args__ = (UniqueConstraint("student_id", "day", "direction"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    student_id: Mapped[int] = mapped_column(ForeignKey("students.id"))
    day: Mapped[str] = mapped_column(String(10))
    direction: Mapped[str] = mapped_column(String(10))


class Trip(Base):
    __tablename__ = "trips"
    id: Mapped[int] = mapped_column(primary_key=True)
    direction: Mapped[str] = mapped_column(String(10))            # morning | evening
    day: Mapped[str] = mapped_column(String(10))
    status: Mapped[str] = mapped_column(String(12), default="in_progress")  # in_progress | completed | cancelled
    awaiting_check: Mapped[bool] = mapped_column(default=False)
    leg_started_at: Mapped[Optional[datetime]] = mapped_column(nullable=True)  # когда автобус отъехал от прошлой остановки
    started_at: Mapped[datetime] = mapped_column(default=utcnow)
    finished_at: Mapped[Optional[datetime]] = mapped_column(nullable=True)
    card_chat_id: Mapped[Optional[int]] = mapped_column(BigInteger, nullable=True)
    card_message_id: Mapped[Optional[int]] = mapped_column(BigInteger, nullable=True)
    stops: Mapped[list["TripStop"]] = relationship(order_by="TripStop.position", lazy="selectin")


class TripStop(Base):
    __tablename__ = "trip_stops"
    id: Mapped[int] = mapped_column(primary_key=True)
    trip_id: Mapped[int] = mapped_column(ForeignKey("trips.id"), index=True)
    student_id: Mapped[Optional[int]] = mapped_column(ForeignKey("students.id"), nullable=True)
    position: Mapped[int]
    kind: Mapped[str] = mapped_column(String(10))                 # student | final
    status: Mapped[str] = mapped_column(String(10), default="pending")
    # pending | en_route | arrived | done | missed | skipped
    updated_at: Mapped[datetime] = mapped_column(default=utcnow)
    student: Mapped[Optional["Student"]] = relationship(lazy="joined")


class PushSub(Base):
    __tablename__ = "push_subs"
    id: Mapped[int] = mapped_column(primary_key=True)
    student_id: Mapped[int] = mapped_column(ForeignKey("students.id"), index=True)
    endpoint: Mapped[str] = mapped_column(Text, unique=True)
    p256dh: Mapped[str] = mapped_column(Text)
    auth: Mapped[str] = mapped_column(Text)
    student: Mapped["Student"] = relationship(lazy="joined")


async def init_db() -> None:
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        # мягкая миграция для баз, созданных до появления таймера перегона
        cols = [r[1] for r in (await conn.exec_driver_sql("PRAGMA table_info(trips)")).fetchall()]
        if "leg_started_at" not in cols:
            await conn.exec_driver_sql("ALTER TABLE trips ADD COLUMN leg_started_at DATETIME")
