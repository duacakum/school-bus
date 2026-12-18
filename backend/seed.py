"""Тестовые данные: python backend/seed.py"""
import asyncio
import secrets
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from sqlalchemy import select  # noqa: E402

from app.db import Session, Student, init_db  # noqa: E402
from app.service import parent_link  # noqa: E402

NAMES = [  # имя, класс, адрес
    ("Аня Смирнова", "1А", "ул. Абая 12, подъезд 1"), ("Борис Ким", "2Б", "ул. Абая 14, подъезд 2"),
    ("Вера Ахметова", "3А", "ул. Сатпаева 5, подъезд 4"), ("Глеб Орлов", "4В", "ул. Сатпаева 9, подъезд 1"),
    ("Дина Нурланова", "1Б", "мкр. Орбита-3, дом 21"), ("Егор Петров", "2А", "мкр. Орбита-3, дом 25"),
    ("Жанна Касымова", "3Б", "ул. Тимирязева 40, подъезд 3"), ("Заур Беков", "4А", "ул. Тимирязева 44, подъезд 2"),
    ("Ирина Лебедева", "1В", "ул. Жандосова 8, подъезд 1"), ("Камила Омарова", "2В", "ул. Жандосова 12, подъезд 5"),
    ("Лев Захаров", "3В", "ул. Розыбакиева 3, подъезд 2"), ("Мадина Серик", "4Б", "ул. Розыбакиева 7, подъезд 1"),
    ("Назар Волков", "1А", "ул. Байкадамова 15, подъезд 3"), ("Оля Мельник", "2Б", "ул. Байкадамова 19, подъезд 4"),
    ("Павел Ли", "3А", "ул. Навои 22, подъезд 1"), ("Рустам Алиев", "4В", "ул. Навои 26, подъезд 2"),
    ("София Тихонова", "1Б", "мкр. Аксай-4, дом 6"), ("Тимур Жумабаев", "2А", "мкр. Аксай-4, дом 10"),
    ("Ульяна Кох", "3Б", "мкр. Самал-2, дом 33"), ("Фарид Нуриев", "4А", "мкр. Самал-2, дом 37"),
]
# имя, класс, адрес, порядок утром, порядок вечером (вечером маршрут идёт в обратную сторону), телефон
DEMO = [(n, g, a, i + 1, len(NAMES) - i, f"+770100000{i + 1:02d}") for i, (n, g, a) in enumerate(NAMES)]


async def main():
    await init_db()
    async with Session() as db:
        if not (await db.scalars(select(Student).limit(1))).first():
            for n, g, a, om, oe, ph in DEMO:
                db.add(Student(name=n, grade=g, address=a, order_morning=om, order_evening=oe,
                               parent_phone=ph, parent_token=secrets.token_urlsafe(9)))
            await db.commit()
            print("Созданы 20 тестовых учеников.\n")
        else:
            print("В базе уже есть ученики:\n")
        for s in (await db.scalars(select(Student).where(Student.active.is_(True)).order_by(Student.order_morning))).all():
            print(f"{s.name:<16} утро №{s.order_morning}  вечер №{s.order_evening}\n   {parent_link(s)}")


asyncio.run(main())
