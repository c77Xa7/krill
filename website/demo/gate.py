"""The public demo of Krill (README.md): stands in front of a Krill of its own, lets one visitor in at a time (line.py), and
after each visit puts the database, files and settings back as they were. Runs in Krill's image."""

import asyncio
import contextlib
import json
import logging
import os
import re
import secrets
import shutil
import time
from collections.abc import AsyncIterator
from pathlib import Path

import asyncpg
import httpx
import uvicorn
from app import __version__
from line import Full, Line
from starlette.applications import Starlette
from starlette.background import BackgroundTask
from starlette.requests import Request
from starlette.responses import HTMLResponse, JSONResponse, RedirectResponse, Response, StreamingResponse
from starlette.routing import Route

SITE = os.environ.get("DEMO_SITE", "https://krillfm.cc")
DB = os.environ["DATABASE_URL"].replace("+asyncpg", "").rsplit("/", 1)[0]
KRILL = "http://127.0.0.1:4747"
LIVE, CLEAN, MUSIC = Path("/data/live"), Path("/data/clean"), Path("/music")
MOST_BYTES = 12_000_000
# Accounts, keys and passwords have no place in a demo; nor has another way in than through the line.
CLOSED = re.compile(r"/api/(auth/(?!open$)|profiles|assistant|scrobble|subsonic|share|soundcloud/config|backups).*")
SHUT = re.compile(r"/(rest|s|download|docs|redoc|openapi\.json)(/.*)?", re.IGNORECASE)
HOP = {"connection", "keep-alive", "transfer-encoding", "upgrade", "te", "trailer", "proxy-authorization", "proxy-authenticate"}

log = logging.getLogger("demo")
line = Line()
client = httpx.AsyncClient(base_url=KRILL, timeout=httpx.Timeout(60, read=300), limits=httpx.Limits(max_connections=60))
running: list[asyncio.subprocess.Process] = []
token = ""


async def sql(*commands: str) -> None:
    conn = await asyncpg.connect(f"{DB}/postgres")
    try:
        for c in commands:
            await conn.execute(c)
    finally:
        await conn.close()


async def stop() -> None:
    for p in running:
        with contextlib.suppress(ProcessLookupError):
            p.kill()
        await p.wait()
    running.clear()


async def start() -> None:
    env = {**os.environ, "MUSIC_ROOT": str(LIVE / "music"), "DATA_DIR": str(LIVE / "app")}
    api = ["uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "4747", "--proxy-headers", "--no-access-log"]
    for cmd in (api, ["python", "-m", "app.jobs.worker"]):
        running.append(await asyncio.create_subprocess_exec(*cmd, cwd="/app", env=env))
    for _ in range(240):
        with contextlib.suppress(httpx.HTTPError):
            if (await client.get("/api/health")).status_code == 200:
                return
        await asyncio.sleep(0.25)
    raise RuntimeError("Krill did not start")


async def call(method: str, path: str, body: object = None, key: str = "") -> object:
    r = await client.request(method, path, json=body, headers={"authorization": f"Bearer {key}"} if key else {})
    r.raise_for_status()
    return r.json() if r.content else None


async def first_time() -> None:
    """Sets up the Krill every visit starts from, once."""
    shutil.rmtree(LIVE, ignore_errors=True)
    shutil.copytree(MUSIC, LIVE / "music")
    (LIVE / "app").mkdir(parents=True)
    await sql("DROP DATABASE IF EXISTS demo WITH (FORCE)", "CREATE DATABASE demo")
    done = await asyncio.create_subprocess_exec("alembic", "upgrade", "head", cwd="/app")
    if await done.wait():
        raise RuntimeError("the database could not be made")
    await start()
    code = await asyncio.create_subprocess_exec("krill", "setup-code", stdout=asyncio.subprocess.PIPE, cwd="/app")
    setup_code = (await code.communicate())[0].decode().strip()
    owner = await call("POST", "/api/auth/setup", {"username": "owner", "password": secrets.token_urlsafe(24), "setup_code": setup_code})
    key: str = owner["token"]  # type: ignore[index]
    settings = await call("GET", "/api/library/settings", key=key)
    await call("PUT", "/api/library/settings", {**settings, "read_only": False}, key)  # type: ignore[dict-item]
    top = await call("GET", "/api/library/mount-folders", key=key)
    await call("POST", "/api/library/roots", {"folder_id": top["folder_id"], "name": "Demo music"}, key)  # type: ignore[index]
    await call("POST", "/api/profiles", {"username": "visitor", "access": "delete", "sign_in": "none"}, key)
    want, tracks = sum(p.suffix in (".mp3", ".flac") for p in MUSIC.rglob("*")), []  # noqa: ASYNC240
    conn = await asyncpg.connect(f"{DB}/demo")
    for _ in range(240):
        await asyncio.sleep(0.5)
        tracks = (await call("POST", "/api/tracks/query", {"limit": 500}, key))["items"]  # type: ignore[index]
        busy = await conn.fetchval("SELECT count(*) FROM jobs WHERE status IN ('queued', 'running')")
        if len(tracks) == want and not busy:
            break
    else:
        raise RuntimeError(f"found {len(tracks)} of {want} tracks")
    await conn.close()
    visitor = await let_in()
    for name, genres in {"Late Shift": ("Techno", "Dub", "Drum & Bass"), "Slow Morning": ("Ambient", "Synthpop")}.items():
        ids = [t["id"] for t in tracks if t["genre"] in genres]
        await call("POST", "/api/playlists", {"name": name, "track_ids": ids}, visitor)
    for i, t in enumerate(tracks):
        if i % 3 == 0:
            await call("PUT", f"/api/tracks/{t['id']}/personal", {"rating": 100 if i % 2 else 80}, visitor)
    theme = {"mode": "dark", "accents": {"dark": "#C6FF00", "light": "#FF2E88"}}
    await call("PUT", "/api/me/settings/ui.theme", {"value": theme}, visitor)
    # The invented genres are not on Krill's own list.
    rules = {"rules": ["mixed_years", "mixed_genres"], "fields": [], "custom": []}
    await call("PUT", "/api/me/settings/ui.flag_rules", {"value": rules}, visitor)
    await asyncio.sleep(2)
    await stop()
    await sql("DROP DATABASE IF EXISTS demo_clean WITH (FORCE)", "CREATE DATABASE demo_clean TEMPLATE demo")
    shutil.rmtree(CLEAN, ignore_errors=True)
    shutil.copytree(LIVE, CLEAN)
    (CLEAN / "done").write_text(__version__)


async def let_in() -> str:
    free = (await call("GET", "/api/auth/status"))["open_profiles"]  # type: ignore[index]
    return (await call("POST", "/api/auth/open", {"profile_id": free[0]["id"]}))["token"]  # type: ignore[index]


async def renew() -> None:
    global token
    began = time.monotonic()
    await stop()
    done = CLEAN / "done"
    if not done.exists() or done.read_text() != __version__:  # a new Krill sets itself up afresh
        await first_time()
    await sql("DROP DATABASE IF EXISTS demo WITH (FORCE)", "CREATE DATABASE demo TEMPLATE demo_clean")
    await asyncio.to_thread(shutil.rmtree, LIVE, ignore_errors=True)
    await asyncio.to_thread(shutil.copytree, CLEAN, LIVE)
    await start()
    token = await let_in()
    line.ready = True
    log.info("as new after %.1f s", time.monotonic() - began)


async def keep() -> None:
    while True:
        try:
            broken = any(p.returncode is not None for p in running)
            if line.tick(time.monotonic()) or not running or broken:
                if broken and line.active:
                    line.active = line.visitor = None
                line.ready = False
                await renew()
        except Exception:
            log.exception("could not make Krill new; trying again")
            await stop()
            await asyncio.sleep(10)
        await asyncio.sleep(0.5)


def answer(body: dict[str, object], status: int = 200) -> JSONResponse:
    return JSONResponse(body, status, {"Access-Control-Allow-Origin": SITE, "Cache-Control": "no-store"})


async def ticket_in(request: Request) -> str:
    return (await request.body())[:100].decode("ascii", "ignore")


async def status(_: Request) -> Response:
    return answer(line.state(None, time.monotonic()))


async def wait(request: Request) -> Response:
    """Joins the line, or says how it is going; the page asks every few seconds."""
    now, ticket = time.monotonic(), await ticket_in(request)
    if not ticket:
        address = request.headers.get("cf-connecting-ip") or (request.client.host if request.client else "")
        try:
            ticket = line.join(address, now)
        except Full:
            return answer({"state": "full"})
    line.seen(ticket, now)
    return answer({"ticket": ticket, **line.state(ticket, now)})


async def leave(request: Request) -> Response:
    line.leave(await ticket_in(request), time.monotonic())
    return answer({})


# What the last visitor's browser kept must not meet the new Krill.
ENTER = """<!doctype html><meta charset="utf-8"><title>Krill demo</title><script>
(async () => {
  localStorage.clear(); sessionStorage.clear()
  for (const d of (await indexedDB.databases?.()) ?? []) indexedDB.deleteDatabase(d.name)
  localStorage.setItem('krill.serverUrl', JSON.stringify(location.origin))
  localStorage.setItem('krill.token', %s)
  location.replace('/albums')
})()
</script>"""


async def enter(request: Request) -> Response:
    ticket = request.query_params.get("t", "")
    if not line.enter(ticket, time.monotonic()):
        return RedirectResponse(f"{SITE}/demo", 303)
    page = HTMLResponse(ENTER % json.dumps(json.dumps(token)), headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"})
    page.set_cookie("demo", ticket, httponly=True, samesite="lax", secure=SITE.startswith("https"))
    return page


async def proxy(request: Request) -> Response:
    path, reading = request.url.path, request.method in ("GET", "HEAD")
    if not line.active or not secrets.compare_digest(request.cookies.get("demo", "").encode(), line.active.encode()):
        if reading and not path.startswith(("/api/", "/assets/")):
            return RedirectResponse(f"{SITE}/demo", 303)
        return JSONResponse({"detail": "This visit to the demo is over."}, 401)
    if SHUT.fullmatch(path):
        return JSONResponse({"detail": "Not in the demo."}, 404)
    if not reading and CLOSED.fullmatch(path):
        return JSONResponse({"detail": "This is switched off in the demo."}, 403)
    if int(request.headers.get("content-length") or 0) > MOST_BYTES or "chunked" in request.headers.get("transfer-encoding", ""):
        return JSONResponse({"detail": "That file is too big for the demo."}, 413)
    headers = [(k, v) for k, v in request.headers.items() if k not in HOP | {"cookie", "x-forwarded-proto", "x-forwarded-for"}]
    headers += [("x-forwarded-proto", SITE.split(":")[0]), ("x-forwarded-for", request.headers.get("cf-connecting-ip", "127.0.0.1"))]
    url = httpx.URL(path=path, query=request.url.query.encode())
    try:
        r = await client.send(client.build_request(request.method, url, headers=headers, content=await request.body()), stream=True)
    except httpx.HTTPError:
        return JSONResponse({"detail": "The demo is starting again."}, 502)

    async def body() -> AsyncIterator[bytes]:
        with contextlib.suppress(httpx.HTTPError):  # the visit ended while it was sent
            async for chunk in r.aiter_raw():
                yield chunk

    out = StreamingResponse(body(), r.status_code, background=BackgroundTask(r.aclose))
    out.raw_headers = [(k, v) for k, v in r.headers.raw if k.decode().lower() not in HOP | {"x-frame-options", "content-security-policy"}]
    if csp := r.headers.get("content-security-policy"):
        out.headers["Content-Security-Policy"] = csp.replace("frame-ancestors 'none'", f"frame-ancestors {SITE}")
    out.headers["X-Robots-Tag"] = "noindex"
    return out


@contextlib.asynccontextmanager
async def life(_: Starlette) -> AsyncIterator[None]:
    task = asyncio.create_task(keep())
    yield
    task.cancel()
    await stop()


app = Starlette(
    routes=[
        Route("/_demo/status", status),
        Route("/_demo/line", wait, methods=["POST"]),
        Route("/_demo/leave", leave, methods=["POST"]),
        Route("/_demo/enter", enter),
        Route("/{path:path}", proxy, methods=["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]),
    ],
    lifespan=life,
)

if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    logging.getLogger("httpx").setLevel(logging.WARNING)
    # Tickets are in some addresses, and nobody needs a list of visitors: no access log.
    uvicorn.run(app, host="0.0.0.0", port=8080, access_log=False, timeout_graceful_shutdown=3)
