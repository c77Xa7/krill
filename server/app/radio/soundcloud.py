"""The Mixes tab's Feed: uploads of SoundCloud accounts the user follows (PROJECT.md 6.14,
decision 135).

Each user brings their own SoundCloud app (developers.soundcloud.com): its client ID and secret
are stored per user, the secret encrypted (app.crypto) and never returned. Krill gets an access
token with the client-credentials grant (Basic auth to secure.soundcloud.com/oauth/token), keeps
it encrypted until it expires (about an hour) and then renews it with the refresh token, falling
back to a new client-credentials token. SoundCloud allows only 50 client-credentials tokens per
app in 12 hours, hence the cache. API calls send `Authorization: OAuth <token>`.

Accounts are found with GET /resolve?url=https://soundcloud.com/<name>; the server builds that
address from what the user typed, so clients never send a URL for the server to fetch. A
`soundcloud_feed` job (Refresh, a new follow, or every REFRESH_EVERY from the scheduler) reads
each account's newest PER_ACCOUNT uploads (GET /users/{urn}/tracks, linked_partitioning paging)
and keeps exactly those. Krill never streams or embeds SoundCloud: items link to its pages, and
Save to Saved mixes makes an ordinary mix.
"""

import asyncio
import logging
import re
import shlex
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any, Literal
from urllib.parse import quote, urlsplit

import httpx
from fastapi import APIRouter, HTTPException, Query, status
from pydantic import BaseModel, ValidationError
from sqlalchemy import delete, exists, func, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app import __version__, crypto
from app.auth.deps import CurrentAuth, DbSession
from app.db import get_sessionmaker
from app.jobs import queue
from app.jobs.context import JobContext, JobFailed
from app.library.query import Group, Kind, bad, compile_filter
from app.library.schemas import JobOut
from app.models import Job
from app.radio.models import Mix, SoundCloudConfig, SoundCloudFollow, SoundCloudUpload
from app.radio.router import MixIn, MixOut, mix_out, save_mix

log = logging.getLogger("krill.soundcloud")

API = "https://api.soundcloud.com"
TOKEN_URL = "https://secure.soundcloud.com/oauth/token"  # noqa: S105
# crypto purposes: one secret's ciphertext can't stand in for another's
SECRET = "soundcloud-secret"  # noqa: S105
TOKEN = "soundcloud-token"  # noqa: S105
JOB = "soundcloud_feed"
PAGE = 100
PER_ACCOUNT = 200
REFRESH_EVERY = timedelta(hours=6)
MAX_WAIT = 60.0  # longest Retry-After Krill waits out before giving up for this refresh
_LOCK = 0x6B6C_7363_0001  # advisory lock id: one scheduler decision at a time across workers

# Tests swap these for an httpx.MockTransport and a sleep that returns at once.
transport_factory: Callable[[], httpx.AsyncBaseTransport | None] = lambda: None  # noqa: E731
sleep: Callable[[float], Any] = asyncio.sleep


class SoundCloudError(Exception):
    """Something went wrong talking to SoundCloud; the message is for the user."""


class BadCredentials(SoundCloudError):
    pass


class NotFound(SoundCloudError):
    pass


class RateLimited(SoundCloudError):
    pass


def client() -> httpx.AsyncClient:
    return httpx.AsyncClient(
        transport=transport_factory(),
        timeout=20.0,
        headers={
            "User-Agent": f"Krill/{__version__} (self-hosted music server)",
            "Accept": "application/json; charset=utf-8",
        },
        follow_redirects=False,
    )


def _is_api(url: str) -> bool:
    parts = urlsplit(url)
    return parts.scheme == "https" and parts.hostname == "api.soundcloud.com"


def _retry_after(r: httpx.Response) -> float:
    try:
        return min(MAX_WAIT, max(1.0, float(r.headers.get("retry-after", "5"))))
    except ValueError:
        return 5.0


async def fetch_token(
    http: httpx.AsyncClient, client_id: str, secret: str, refresh_token: str | None = None
) -> dict[str, Any]:
    """A new access token: from the refresh token when there is one, else client credentials."""
    if refresh_token:
        r = await http.post(
            TOKEN_URL,
            data={
                "grant_type": "refresh_token",
                "client_id": client_id,
                "client_secret": secret,
                "refresh_token": refresh_token,
            },
        )
        if r.status_code == 200 and r.json().get("access_token"):
            return r.json()
    r = await http.post(
        TOKEN_URL, data={"grant_type": "client_credentials"}, auth=(client_id, secret)
    )
    if r.status_code in (400, 401, 403):
        raise BadCredentials("SoundCloud did not accept this client ID and secret.")
    if r.status_code == 429:
        raise RateLimited("SoundCloud is limiting new tokens for this app. Try again later.")
    if r.status_code != 200:
        raise SoundCloudError(f"SoundCloud answered {r.status_code}. Try again later.")
    data = r.json()
    if not data.get("access_token"):
        raise SoundCloudError("SoundCloud sent no access token.")
    return data


def _plain(enc: str | None) -> str | None:
    if not enc:
        return None
    try:
        return crypto.decrypt(TOKEN, enc)
    except crypto.Unreadable:
        return None


class Session:
    """API calls with the user's cached token: a new one when it has expired or on a 401."""

    def __init__(self, db: AsyncSession, cfg: SoundCloudConfig, http: httpx.AsyncClient):
        self.db, self.cfg, self.http = db, cfg, http

    async def token(self, renew: bool = False) -> str:
        cfg = self.cfg
        now = datetime.now(UTC)
        cached = _plain(cfg.access_token_enc)
        if (
            not renew
            and cached
            and cfg.token_expires_at
            and cfg.token_expires_at > now + timedelta(seconds=60)
        ):
            return cached
        try:
            secret = crypto.decrypt(SECRET, cfg.client_secret_enc)
        except crypto.Unreadable:
            raise BadCredentials(
                "The stored SoundCloud secret can't be read (APP_SECRET_KEY changed). "
                "Enter it again."
            ) from None
        data = await fetch_token(self.http, cfg.client_id, secret, _plain(cfg.refresh_token_enc))
        token, refresh = str(data["access_token"]), data.get("refresh_token")
        cfg.access_token_enc = crypto.encrypt(TOKEN, token)
        cfg.refresh_token_enc = crypto.encrypt(TOKEN, str(refresh)) if refresh else None
        cfg.token_expires_at = now + timedelta(seconds=int(data.get("expires_in") or 3600))
        await self.db.commit()
        return token

    async def get(self, url: str, params: dict[str, Any] | None = None) -> httpx.Response:
        """GET an API address. Redirects are returned, not followed."""
        renew = renewed = False
        waits = 0
        while True:
            token = await self.token(renew)
            renew = False
            r = await self.http.get(url, params=params, headers={"Authorization": f"OAuth {token}"})
            if r.status_code == 401 and not renewed:
                renew = renewed = True
                continue
            if r.status_code == 429 and waits < 2:
                waits += 1
                await sleep(_retry_after(r))
                continue
            break
        if r.status_code in (401, 403):
            raise BadCredentials("SoundCloud refused Krill's access token for this app.")
        if r.status_code == 404:
            raise NotFound("SoundCloud has no such account.")
        if r.status_code == 429:
            raise RateLimited("SoundCloud asked Krill to slow down.")
        if not (r.is_success or r.is_redirect):
            raise SoundCloudError(f"SoundCloud answered {r.status_code}. Try again later.")
        return r


# --- accounts -----------------------------------------------------------------------------

_NAME = re.compile(r"^[A-Za-z0-9_-]{1,100}$")
_HOSTS = ("soundcloud.com", "www.soundcloud.com", "m.soundcloud.com")


def profile_url(text: str) -> str:
    """The soundcloud.com address of a profile from a username or a profile (or track) link."""
    t = text.strip()
    if _NAME.match(t):
        return f"https://soundcloud.com/{t}"
    parts = urlsplit(t if "://" in t else f"https://{t}")
    if parts.scheme in ("http", "https") and (parts.hostname or "").lower() in _HOSTS:
        name = parts.path.strip("/").split("/")[0]
        if _NAME.match(name):
            return f"https://soundcloud.com/{name}"
    raise ValueError("Enter a SoundCloud username or a profile address like soundcloud.com/name.")


def _https(url: Any) -> str | None:
    return url[:2000] if isinstance(url, str) and url.startswith("https://") else None


def big_art(url: Any) -> str | None:
    """SoundCloud's artwork addresses end in -large (100 px); -t500x500 is the 500 px one."""
    u = _https(url)
    return re.sub(r"-large(\.\w+)$", r"-t500x500\1", u) if u else None


async def resolve_user(s: Session, text: str) -> dict[str, Any]:
    r = await s.get(f"{API}/resolve", {"url": profile_url(text)})
    if r.is_redirect:
        location = r.headers.get("location", "")
        if not _is_api(location):
            raise SoundCloudError("SoundCloud sent Krill somewhere unexpected.")
        r = await s.get(location)
    data = r.json()
    if data.get("kind") == "track":
        data = data.get("user") or {}
    if data.get("kind") != "user" or not (data.get("urn") or data.get("id")):
        raise NotFound("That is not a SoundCloud account.")
    return data


def _follow_fields(u: dict[str, Any]) -> dict[str, Any]:
    return {
        "username": str(u.get("username") or u.get("permalink") or "SoundCloud user")[:200],
        "permalink_url": _https(u.get("permalink_url")),
        "avatar_url": big_art(u.get("avatar_url")),
    }


# --- uploads ------------------------------------------------------------------------------


def _int(v: Any) -> int | None:
    return v if isinstance(v, int) and not isinstance(v, bool) else None


def _when(v: Any) -> datetime | None:
    """SoundCloud dates: "2024/03/01 12:00:00 +0000", or ISO 8601 in newer responses."""
    if not isinstance(v, str):
        return None
    try:
        return datetime.strptime(v, "%Y/%m/%d %H:%M:%S %z")
    except ValueError:
        pass
    try:
        d = datetime.fromisoformat(v.replace("Z", "+00:00"))
    except ValueError:
        return None
    return d if d.tzinfo else d.replace(tzinfo=UTC)


def tags(tag_list: str | None) -> list[str]:
    """SoundCloud's tag list: space-separated, multi-word tags in double quotes."""
    if not tag_list:
        return []
    try:
        words = shlex.split(tag_list)
    except ValueError:
        words = tag_list.replace('"', "").split()
    return list(dict.fromkeys(w.strip() for w in words if w.strip()))


def upload_row(t: dict[str, Any], user_id: int, follow_id: int) -> dict[str, Any] | None:
    urn = t.get("urn") or (f"soundcloud:tracks:{t['id']}" if _int(t.get("id")) else None)
    url = _https(t.get("permalink_url"))
    if not isinstance(urn, str) or not url:
        return None
    likes = t.get("favoritings_count", t.get("likes_count"))
    return {
        "user_id": user_id,
        "follow_id": follow_id,
        "sc_urn": urn[:100],
        "title": (str(t.get("title") or "").strip() or "Untitled")[:500],
        "permalink_url": url,
        "artwork_url": big_art(t.get("artwork_url"))
        or big_art((t.get("user") or {}).get("avatar_url")),
        "uploaded_at": _when(t.get("created_at")),
        "duration_ms": _int(t.get("duration")),
        "genre": str(t.get("genre") or "").strip()[:200] or None,
        "tag_list": str(t.get("tag_list") or "").strip() or None,
        "description": str(t.get("description") or "").strip() or None,
        "playback_count": _int(t.get("playback_count")),
        "likes_count": _int(likes),
    }


async def fetch_uploads(s: Session, urn: str) -> list[dict[str, Any]]:
    """The account's newest PER_ACCOUNT uploads, following next_href page by page."""
    url: str | None = f"{API}/users/{quote(urn, safe=':')}/tracks"
    params: dict[str, Any] | None = {
        "linked_partitioning": "true",
        "limit": PAGE,
        "access": "playable,preview,blocked",
    }
    out: list[dict[str, Any]] = []
    while url and len(out) < PER_ACCOUNT:
        data = (await s.get(url, params)).json()
        out += [t for t in data.get("collection") or [] if isinstance(t, dict)]
        nxt = data.get("next_href")
        url, params = (nxt, None) if isinstance(nxt, str) and _is_api(nxt) else (None, None)
    return out[:PER_ACCOUNT]


async def store(db: AsyncSession, follow: SoundCloudFollow, rows: list[dict[str, Any]]) -> None:
    """Keep exactly these uploads for the account: update known ones, add new, drop the rest."""
    rows = list({r["sc_urn"]: r for r in rows}.values())
    if rows:
        stmt = insert(SoundCloudUpload).values(rows)
        await db.execute(
            stmt.on_conflict_do_update(
                index_elements=["user_id", "sc_urn"],
                set_={c: stmt.excluded[c] for c in rows[0] if c not in ("user_id", "sc_urn")}
                | {"fetched_at": func.now()},
            )
        )
    await db.execute(
        delete(SoundCloudUpload).where(
            SoundCloudUpload.follow_id == follow.id,
            SoundCloudUpload.sc_urn.not_in([r["sc_urn"] for r in rows]),
        )
    )


async def get_config(db: AsyncSession, user_id: int) -> SoundCloudConfig | None:
    return await db.scalar(select(SoundCloudConfig).where(SoundCloudConfig.user_id == user_id))


async def feed_job(ctx: JobContext) -> dict[str, Any]:
    uid = ctx.user_id
    if uid is None:
        raise JobFailed("This refresh belongs to no user.")
    notes: list[str] = []
    async with get_sessionmaker()() as db:
        cfg = await get_config(db, uid)
        if cfg is None:
            raise JobFailed("Add your SoundCloud app's client ID and secret in Settings first.")
        follows = list(
            (
                await db.execute(
                    select(SoundCloudFollow)
                    .where(SoundCloudFollow.user_id == uid)
                    .order_by(SoundCloudFollow.id)
                )
            ).scalars()
        )
        async with client() as http:
            s = Session(db, cfg, http)
            for i, f in enumerate(follows):
                await ctx.check_cancelled()
                try:
                    found = await fetch_uploads(s, f.sc_urn)
                except BadCredentials as e:
                    raise JobFailed(str(e)) from None
                except RateLimited:
                    notes.append("SoundCloud asked Krill to slow down; the next refresh goes on.")
                    break
                except NotFound:
                    notes.append(f"{f.username} is no longer on SoundCloud.")
                    continue
                except (SoundCloudError, httpx.HTTPError, ValueError) as e:
                    log.warning("soundcloud uploads failed: %s", type(e).__name__)
                    notes.append(f"Could not read the uploads of {f.username} this time.")
                    continue
                user = next((t["user"] for t in found if isinstance(t.get("user"), dict)), None)
                if user:
                    for k, v in _follow_fields(user).items():
                        if v:
                            setattr(f, k, v)
                await store(db, f, [r for t in found if (r := upload_row(t, uid, f.id))])
                await db.commit()
                await ctx.progress({"done": i + 1, "total": len(follows)})
        cfg.refreshed_at = datetime.now(UTC)
        cfg.notes = notes
        await db.commit()
        total = await db.scalar(select(func.count()).where(SoundCloudUpload.user_id == uid))
    return {"uploads": total or 0, "accounts": len(follows), "notes": notes}


async def feed_tick(db: AsyncSession, now: datetime | None = None) -> list[Job]:
    """Queue a feed refresh for each user with credentials and follows whose last one is
    REFRESH_EVERY old and who has none waiting."""
    now = now or datetime.now(UTC)
    if not (await db.execute(select(func.pg_try_advisory_xact_lock(_LOCK)))).scalar_one():
        return []
    last = (
        select(func.max(Job.created_at))
        .where(Job.type == JOB, Job.user_id == SoundCloudConfig.user_id)
        .scalar_subquery()
    )
    followed = exists().where(SoundCloudFollow.user_id == SoundCloudConfig.user_id)
    pending = exists().where(
        Job.type == JOB,
        Job.user_id == SoundCloudConfig.user_id,
        Job.status.in_(("queued", "running")),
    )
    due = await db.execute(
        select(SoundCloudConfig.user_id).where(
            followed, ~pending, or_(last.is_(None), last < now - REFRESH_EVERY)
        )
    )
    jobs = [await queue.enqueue(db, JOB, user_id=uid, max_attempts=1) for (uid,) in due]
    await db.commit()
    return jobs


async def _running(db: AsyncSession, user_id: int) -> Job | None:
    return await db.scalar(
        select(Job)
        .where(Job.type == JOB, Job.user_id == user_id, Job.status.in_(("queued", "running")))
        .order_by(Job.id.desc())
        .limit(1)
    )


async def request_refresh(db: AsyncSession, user_id: int) -> Job:
    return await _running(db, user_id) or await queue.enqueue(
        db, JOB, user_id=user_id, max_attempts=1
    )


# --- the API ------------------------------------------------------------------------------

router = APIRouter(prefix="/api/soundcloud", tags=["soundcloud"])


def _http(e: SoundCloudError) -> HTTPException:
    code = {
        BadCredentials: status.HTTP_422_UNPROCESSABLE_CONTENT,
        NotFound: status.HTTP_404_NOT_FOUND,
        RateLimited: status.HTTP_429_TOO_MANY_REQUESTS,
    }.get(type(e), status.HTTP_502_BAD_GATEWAY)
    return HTTPException(code, str(e))


class SoundCloudSettings(BaseModel):
    configured: bool
    client_id: str | None
    secret_last4: str | None
    follows: int


class CredentialsIn(BaseModel):
    # No length rules here: a validation error would echo the secret back in the response.
    client_id: str
    client_secret: str


class FollowIn(BaseModel):
    account: str


class FollowOut(BaseModel):
    id: int
    username: str
    permalink_url: str | None
    avatar_url: str | None
    uploads: int


class FeedItem(BaseModel):
    id: int
    title: str
    account: str
    account_id: int
    permalink_url: str
    artwork_url: str | None
    uploaded_at: datetime | None
    duration_ms: int | None
    genre: str | None
    tags: list[str]
    description: str | None
    playback_count: int | None
    likes_count: int | None
    mix_id: int | None


class FeedPage(BaseModel):
    items: list[FeedItem]
    total: int
    next_offset: int | None


class FeedAccount(BaseModel):
    id: int
    name: str


class FeedInfo(BaseModel):
    configured: bool
    total: int
    accounts: list[FeedAccount]
    genres: list[str]
    refreshed_at: datetime | None
    notes: list[str]
    refreshing: bool


async def _settings(db: AsyncSession, user_id: int) -> SoundCloudSettings:
    cfg = await get_config(db, user_id)
    n = await db.scalar(
        select(func.count())
        .select_from(SoundCloudFollow)
        .where(SoundCloudFollow.user_id == user_id)
    )
    return SoundCloudSettings(
        configured=cfg is not None,
        client_id=cfg.client_id if cfg else None,
        secret_last4=cfg.secret_last4 if cfg else None,
        follows=n or 0,
    )


async def _session_config(db: AsyncSession, user_id: int) -> SoundCloudConfig:
    cfg = await get_config(db, user_id)
    if cfg is None:
        raise HTTPException(
            status.HTTP_409_CONFLICT, "Add your SoundCloud app's client ID and secret first."
        )
    return cfg


@router.get("/settings")
async def get_soundcloud_settings(auth: CurrentAuth, db: DbSession) -> SoundCloudSettings:
    return await _settings(db, auth[0].id)


@router.put("/credentials")
async def set_credentials(
    body: CredentialsIn, auth: CurrentAuth, db: DbSession
) -> SoundCloudSettings:
    """Check the app's client ID and secret with SoundCloud, then store them, the secret
    encrypted. Only its last four characters ever come back."""
    cid, secret = body.client_id.strip(), body.client_secret.strip()
    for v in (cid, secret):
        if not 8 <= len(v) <= 200 or any(c.isspace() for c in v):
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                "That doesn't look like a SoundCloud client ID and secret.",
            )
    try:
        async with client() as http:
            data = await fetch_token(http, cid, secret)
    except SoundCloudError as e:
        raise _http(e) from None
    except httpx.HTTPError:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "Could not reach SoundCloud.") from None
    cfg = await get_config(db, auth[0].id) or SoundCloudConfig(user_id=auth[0].id)
    cfg.client_id, cfg.client_secret_enc = cid, crypto.encrypt(SECRET, secret)
    cfg.secret_last4 = secret[-4:]
    refresh = data.get("refresh_token")
    cfg.access_token_enc = crypto.encrypt(TOKEN, str(data["access_token"]))
    cfg.refresh_token_enc = crypto.encrypt(TOKEN, str(refresh)) if refresh else None
    cfg.token_expires_at = datetime.now(UTC) + timedelta(
        seconds=int(data.get("expires_in") or 3600)
    )
    db.add(cfg)
    await db.commit()
    return await _settings(db, auth[0].id)


@router.post("/credentials/test")
async def test_credentials(auth: CurrentAuth, db: DbSession) -> SoundCloudSettings:
    """Ask SoundCloud for a new token with the stored client ID and secret."""
    cfg = await _session_config(db, auth[0].id)
    try:
        async with client() as http:
            await Session(db, cfg, http).token(renew=True)
    except SoundCloudError as e:
        raise _http(e) from None
    except httpx.HTTPError:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "Could not reach SoundCloud.") from None
    return await _settings(db, auth[0].id)


@router.delete("/credentials")
async def delete_credentials(auth: CurrentAuth, db: DbSession) -> SoundCloudSettings:
    """Forget the client ID, secret and tokens. Followed accounts and the feed stay."""
    await db.execute(delete(SoundCloudConfig).where(SoundCloudConfig.user_id == auth[0].id))
    await db.commit()
    return await _settings(db, auth[0].id)


async def _follows_out(db: AsyncSession, user_id: int) -> list[FollowOut]:
    n = (
        select(func.count())
        .where(SoundCloudUpload.follow_id == SoundCloudFollow.id)
        .scalar_subquery()
    )
    rows = await db.execute(
        select(SoundCloudFollow, n)
        .where(SoundCloudFollow.user_id == user_id)
        .order_by(func.lower(SoundCloudFollow.username), SoundCloudFollow.id)
    )
    return [
        FollowOut(
            id=f.id,
            username=f.username,
            permalink_url=f.permalink_url,
            avatar_url=f.avatar_url,
            uploads=count,
        )
        for f, count in rows
    ]


@router.get("/follows")
async def list_follows(auth: CurrentAuth, db: DbSession) -> list[FollowOut]:
    return await _follows_out(db, auth[0].id)


@router.post("/follows", status_code=status.HTTP_201_CREATED)
async def add_follow(body: FollowIn, auth: CurrentAuth, db: DbSession) -> FollowOut:
    """Follow an account by username or profile address, then refresh the feed."""
    uid = auth[0].id
    cfg = await _session_config(db, uid)
    try:
        profile_url(body.account[:500])
    except ValueError as e:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(e)) from None
    try:
        async with client() as http:
            u = await resolve_user(Session(db, cfg, http), body.account[:500])
    except SoundCloudError as e:
        raise _http(e) from None
    except (httpx.HTTPError, ValueError):
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "Could not reach SoundCloud.") from None
    urn = str(u.get("urn") or f"soundcloud:users:{u['id']}")[:100]
    f = await db.scalar(
        select(SoundCloudFollow).where(
            SoundCloudFollow.user_id == uid, SoundCloudFollow.sc_urn == urn
        )
    )
    if f is None:
        f = SoundCloudFollow(user_id=uid, sc_urn=urn, **_follow_fields(u))
        db.add(f)
    await db.flush()
    await request_refresh(db, uid)
    await db.commit()
    return next(x for x in await _follows_out(db, uid) if x.id == f.id)


@router.delete("/follows/{follow_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_follow(follow_id: int, auth: CurrentAuth, db: DbSession) -> None:
    """Unfollow: the account's uploads leave the feed. Mixes saved from it stay."""
    f = await db.get(SoundCloudFollow, follow_id)
    if f is None or f.user_id != auth[0].id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such account.")
    await db.delete(f)
    await db.commit()


def _mix_id(user_id: int) -> Any:
    """The saved mix with the upload's address, if any (saving makes one; so can adding it)."""
    return (
        select(func.min(Mix.id))
        .where(Mix.user_id == user_id, Mix.url == SoundCloudUpload.permalink_url)
        .scalar_subquery()
    )


def _filtered(stmt: Any, user_id: int, q: str | None, rules: Group | None) -> Any:
    stmt = stmt.where(SoundCloudUpload.user_id == user_id)
    if q:
        like = f"%{q}%"
        stmt = stmt.where(
            or_(
                SoundCloudUpload.title.ilike(like),
                SoundCloudFollow.username.ilike(like),
                SoundCloudUpload.genre.ilike(like),
                SoundCloudUpload.tag_list.ilike(like),
            )
        )
    if rules is None:
        return stmt
    up = SoundCloudUpload
    saved = exists().where(Mix.user_id == user_id, Mix.url == up.permalink_url)
    fields: dict[str, tuple[Kind, Any]] = {
        "title": ("text", up.title),
        "account": ("text", SoundCloudFollow.username),
        "genre": ("text", up.genre),
        "tags": ("text", up.tag_list),
        "description": ("text", up.description),
        "uploaded": ("date", up.uploaded_at),
        "duration": ("number", up.duration_ms // 1000),
        "plays": ("number", up.playback_count),
        "likes": ("number", up.likes_count),
        "saved": ("bool", saved),
    }

    def resolve(field: str) -> tuple[Kind, Any, str | None]:
        if field not in fields:
            raise bad(f"Unknown field: {field}")
        return *fields[field], None

    return stmt.where(compile_filter(rules, resolve=resolve))


@router.get("/feed/info")
async def feed_info(auth: CurrentAuth, db: DbSession) -> FeedInfo:
    uid = auth[0].id
    cfg = await get_config(db, uid)
    total = await db.scalar(
        select(func.count()).select_from(SoundCloudUpload).where(SoundCloudUpload.user_id == uid)
    )
    genres = await db.execute(
        select(func.min(SoundCloudUpload.genre))
        .where(SoundCloudUpload.user_id == uid, SoundCloudUpload.genre.is_not(None))
        .group_by(func.lower(SoundCloudUpload.genre))
        .order_by(func.lower(SoundCloudUpload.genre))
    )
    return FeedInfo(
        configured=cfg is not None,
        total=total or 0,
        accounts=[FeedAccount(id=f.id, name=f.username) for f in await _follows_out(db, uid)],
        genres=[g for (g,) in genres if g],
        refreshed_at=cfg.refreshed_at if cfg else None,
        notes=cfg.notes if cfg else [],
        refreshing=await _running(db, uid) is not None,
    )


@router.get("/feed")
async def list_feed(
    auth: CurrentAuth,
    db: DbSession,
    q: Annotated[str | None, Query(max_length=200)] = None,
    filter: Annotated[
        str | None, Query(max_length=20_000, description="The track query's filter rules, as JSON")
    ] = None,
    sort: Literal["date", "title", "account", "duration"] = "date",
    desc: bool = True,
    offset: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int, Query(ge=1, le=200)] = 60,
) -> FeedPage:
    """The followed accounts' uploads, newest first by default. Refresh with POST .../refresh."""
    uid = auth[0].id
    try:
        rules = Group.model_validate_json(filter) if filter else None
    except ValidationError as e:
        raise bad("Invalid filter") from e
    args = (uid, q, rules)
    base = select(func.count()).select_from(SoundCloudUpload).join(SoundCloudFollow)
    total = await db.scalar(_filtered(base, *args)) or 0
    col = {
        "date": SoundCloudUpload.uploaded_at,
        "title": func.lower(SoundCloudUpload.title),
        "account": func.lower(SoundCloudFollow.username),
        "duration": SoundCloudUpload.duration_ms,
    }[sort]
    rows: Any = await db.execute(
        _filtered(
            select(SoundCloudUpload, SoundCloudFollow.username, _mix_id(uid)).join(
                SoundCloudFollow
            ),
            *args,
        )
        .order_by(
            col.desc().nulls_last() if desc else col.asc().nulls_last(),
            SoundCloudUpload.uploaded_at.desc().nulls_last(),
            SoundCloudUpload.id,
        )
        .offset(offset)
        .limit(limit)
    )
    items = [
        FeedItem(
            id=u.id,
            title=u.title,
            account=name,
            account_id=u.follow_id,
            permalink_url=u.permalink_url,
            artwork_url=u.artwork_url,
            uploaded_at=u.uploaded_at,
            duration_ms=u.duration_ms,
            genre=u.genre,
            tags=tags(u.tag_list),
            description=u.description,
            playback_count=u.playback_count,
            likes_count=u.likes_count,
            mix_id=mix_id,
        )
        for u, name, mix_id in rows
    ]
    return FeedPage(
        items=items,
        total=total,
        next_offset=offset + len(items) if offset + len(items) < total else None,
    )


@router.post("/feed/refresh", status_code=status.HTTP_202_ACCEPTED)
async def refresh_feed(auth: CurrentAuth, db: DbSession) -> JobOut:
    """Read the followed accounts' uploads again, as a job (one at a time)."""
    await _session_config(db, auth[0].id)
    job = await request_refresh(db, auth[0].id)
    await db.commit()
    return JobOut.model_validate(job, from_attributes=True)


@router.post("/feed/{item_id}/save")
async def save_to_mixes(item_id: int, auth: CurrentAuth, db: DbSession) -> MixOut:
    """Save an upload as a mix (title, DJ, image, date, genre, link and description). Saving it
    again returns the mix already saved."""
    uid = auth[0].id
    row = (
        await db.execute(
            select(SoundCloudUpload, SoundCloudFollow.username, _mix_id(uid))
            .join(SoundCloudFollow)
            .where(SoundCloudUpload.id == item_id, SoundCloudUpload.user_id == uid)
        )
    ).first()
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such upload.")
    u, account, mix_id = row[0], row[1], row[2]
    m = await db.get(Mix, mix_id) if mix_id else None
    if m is None:
        m = Mix(user_id=uid)
        body = MixIn(
            url=u.permalink_url,
            title=u.title[:300],
            artist=account[:200],
            image_url=u.artwork_url,
            released=u.uploaded_at.date() if u.uploaded_at else None,
            description=(u.description or "")[:5000] or None,
            genres=[u.genre[:100]] if u.genre else [],
        )
        await save_mix(db, uid, m, body)
    return (await mix_out(db, [m]))[0]
