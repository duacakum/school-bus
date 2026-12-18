import asyncio
import logging
from contextlib import asynccontextmanager, suppress

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles

from . import tgbot
from .api import router
from .config import ROOT
from .db import init_db

logging.basicConfig(level=logging.INFO)
log = logging.getLogger("bus")
DIST = ROOT / "frontend" / "dist"


@asynccontextmanager
async def lifespan(app: FastAPI):
    await init_db()
    task = None
    if tgbot.bot:
        task = asyncio.create_task(tgbot.run_polling())  # long polling в том же event loop
        task.add_done_callback(lambda t: t.cancelled() or (t.exception() and log.error("Бот остановился: %r", t.exception())))
    else:
        log.warning("BOT_TOKEN не задан — работает только сайт")
    yield
    if task:
        task.cancel()
        with suppress(asyncio.CancelledError, Exception):
            await task
    if tgbot.bot:
        await tgbot.bot.session.close()


app = FastAPI(title="School Bus", lifespan=lifespan)
app.include_router(router)
if (DIST / "assets").is_dir():
    app.mount("/assets", StaticFiles(directory=DIST / "assets"), name="assets")


@app.get("/{path:path}")
async def spa(path: str):
    if path.startswith(("api/", "ws/")):
        raise HTTPException(404)
    if not DIST.is_dir():
        return PlainTextResponse("Фронтенд не собран: cd frontend && npm install && npm run build", status_code=503)
    f = (DIST / path).resolve()
    if path and f.is_file() and DIST.resolve() in f.parents:
        nocache = {"Cache-Control": "no-cache"} if f.name in ("sw.js", "manifest.webmanifest") else None
        return FileResponse(f, headers=nocache)
    return FileResponse(DIST / "index.html", headers={"Cache-Control": "no-cache"})
