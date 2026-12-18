from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

ROOT = Path(__file__).resolve().parents[2]


def _ids(raw: str) -> set[int]:
    return {int(x) for x in raw.replace(";", ",").split(",") if x.strip().lstrip("-").isdigit()}


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=ROOT / ".env", env_file_encoding="utf-8", extra="ignore")

    bot_token: str = ""
    staff_telegram_ids: str = ""
    admin_telegram_ids: str = ""
    base_url: str = "http://localhost:8000"
    staff_phone: str = ""
    timezone: str = "Asia/Almaty"
    database_url: str = f"sqlite+aiosqlite:///{ROOT / 'data.db'}"
    vapid_public_key: str = ""
    vapid_private_key: str = ""
    vapid_subject: str = "mailto:admin@example.com"
    outgoing_webhook_url: str = ""
    gps_token: str = ""             # если задан — включает POST /api/gps для живой позиции автобуса
    leg_seconds: int = 240          # длительность перегона между остановками, сек

    @property
    def staff_ids(self) -> set[int]:
        return _ids(self.staff_telegram_ids)

    @property
    def admin_ids(self) -> set[int]:
        return _ids(self.admin_telegram_ids)


settings = Settings()
