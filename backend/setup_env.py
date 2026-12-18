"""Мастер настройки: python backend/setup_env.py

Проверяет токен бота, сам находит ваш Telegram ID (вы просто пишете боту),
генерирует VAPID-ключи и записывает .env."""
import base64
import re
import time
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parents[1]
ENV, EXAMPLE = ROOT / ".env", ROOT / ".env.example"


def tg(token: str, method: str, **params) -> dict:
    try:
        return httpx.get(f"https://api.telegram.org/bot{token}/{method}", params=params, timeout=40).json()
    except httpx.HTTPError as e:
        return {"ok": False, "description": f"нет связи с Telegram: {e}"}


def ask(prompt: str, default: str = "") -> str:
    v = input(f"{prompt}{f' [{default}]' if default else ''}: ").strip()
    return v or default


def yes(prompt: str, default: bool = True) -> bool:
    v = input(f"{prompt} [{'Y/n' if default else 'y/N'}]: ").strip().lower()
    return default if not v else v in ("y", "yes", "д", "да")


def read_env(text: str) -> dict:
    return dict(m.groups() for m in re.finditer(r"^([A-Z_]+)=(.*)$", text, re.M))


def write_env(text: str, updates: dict) -> str:
    for k, v in updates.items():
        if re.search(rf"^{k}=.*$", text, re.M):
            text = re.sub(rf"^{k}=.*$", lambda _: f"{k}={v}", text, count=1, flags=re.M)
        else:
            text += f"\n{k}={v}"
    return text


def vapid() -> tuple[str, str]:
    from cryptography.hazmat.primitives import serialization as s
    from py_vapid import Vapid
    v = Vapid()
    v.generate_keys()
    b64 = lambda b: base64.urlsafe_b64encode(b).rstrip(b"=").decode()  # noqa: E731
    return (b64(v.public_key.public_bytes(s.Encoding.X962, s.PublicFormat.UncompressedPoint)),
            b64(v.private_key.private_numbers().private_value.to_bytes(32, "big")))


def find_users(token: str, seconds: int = 120) -> dict[int, str]:
    """Ждёт, пока вы напишете боту, и возвращает {id: имя}."""
    found, offset, end = {}, None, time.time() + seconds
    while time.time() < end and not found:
        r = tg(token, "getUpdates", timeout=20, **({"offset": offset} if offset else {}))
        for u in r.get("result", []):
            offset = u["update_id"] + 1
            f = (u.get("message") or u.get("callback_query") or {}).get("from")
            if f and not f.get("is_bot"):
                found[f["id"]] = " ".join(filter(None, [f.get("first_name"), f.get("last_name")])) + (
                    f" (@{f['username']})" if f.get("username") else "")
    return found


def main() -> None:
    base = ENV.read_text(encoding="utf-8") if ENV.exists() else EXAMPLE.read_text(encoding="utf-8")
    cur = read_env(base)
    up: dict[str, str] = {}

    print("\n=== 1. Бот ===\nСоздайте бота у @BotFather (/newbot) и вставьте токен.")
    while True:
        token = ask("BOT_TOKEN", cur.get("BOT_TOKEN", ""))
        me = tg(token, "getMe") if token else {}
        if me.get("ok"):
            break
        print("  ✗ Токен не подошёл:", me.get("description", "пусто"))
    uname = me["result"]["username"]
    print(f"  ✓ Бот @{uname}")
    up["BOT_TOKEN"] = token
    tg(token, "deleteWebhook")  # long polling не работает при активном webhook

    print(f"\n=== 2. Ваш Telegram ID ===\nОткройте https://t.me/{uname}, нажмите Start. Жду до 2 минут…")
    users = find_users(token)
    staff = {int(x) for x in re.findall(r"-?\d+", cur.get("STAFF_TELEGRAM_IDS", ""))}
    admin = {int(x) for x in re.findall(r"-?\d+", cur.get("ADMIN_TELEGRAM_IDS", ""))}
    for uid, name in users.items():
        print(f"  Нашёл: {uid} — {name}")
        if yes("  Сделать администратором и водителем (сопровождающим)?"):
            admin.add(uid); staff.add(uid)
        elif yes("  Тогда хотя бы водителем?", False):
            staff.add(uid)
    if not users:
        print("  Не дождался сообщения. ID можно узнать у @userinfobot и ввести вручную.")
    extra = ask("Telegram ID других водителей через запятую (Enter — пропустить)")
    staff |= {int(x) for x in re.findall(r"-?\d+", extra)}
    if not admin:
        admin = {int(x) for x in re.findall(r"-?\d+", ask("Telegram ID администратора"))}
    up["STAFF_TELEGRAM_IDS"] = ",".join(map(str, sorted(staff)))
    up["ADMIN_TELEGRAM_IDS"] = ",".join(map(str, sorted(admin)))

    print("\n=== 3. Сайт ===")
    up["STAFF_PHONE"] = ask("Телефон сопровождающего (для кнопки «Позвонить»)", cur.get("STAFF_PHONE", ""))
    up["BASE_URL"] = ask("Публичный адрес (после туннеля впишите https://…trycloudflare.com)", cur.get("BASE_URL", "http://localhost:8000")).rstrip("/")

    print("\n=== 4. Карта ===\nТёмная карта Mapbox. Токен (публичный, начинается с pk.) берётся на account.mapbox.com → Tokens.")
    up["VITE_MAPBOX_TOKEN"] = ask("VITE_MAPBOX_TOKEN (Enter — позже; тогда карта покажет подсказку)", cur.get("VITE_MAPBOX_TOKEN", ""))

    if not cur.get("VAPID_PRIVATE_KEY"):
        up["VAPID_PUBLIC_KEY"], up["VAPID_PRIVATE_KEY"] = vapid()
        print("\n✓ Сгенерированы ключи Web Push")

    ENV.write_text(write_env(base, up), encoding="utf-8")
    print(f"\n✓ Записан {ENV}\n\nДальше:\n  cd backend && uvicorn app.main:app --host 0.0.0.0 --port 8000\n"
          f"  затем в Telegram напишите боту /start — появится карточка рейса.\n"
          f"Если вписали токен Mapbox — пересоберите сайт: cd frontend && npm run build")


if __name__ == "__main__":
    main()
