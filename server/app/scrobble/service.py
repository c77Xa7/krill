"""Scrobbling to ListenBrainz and Last.fm (T6.6). Off until the user links an account.

Each counted play of a track longer than 30 seconds becomes a `scrobble_items` row per linked
service. The `scrobble_send` job sends due rows in batches of up to 50; when a service cannot
be reached, is down or rate-limits, rows wait and are retried with backoff (up to six hours
apart), so listens made while offline are sent later. A rejected token disables the account.
Tokens and session keys never leave the server.
"""

import hashlib
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app import __version__
from app.config import get_settings
from app.db import get_sessionmaker
from app.jobs import queue
from app.jobs.context import JobContext
from app.library.models import PlayEvent, ScrobbleAccount, ScrobbleItem, Track
from app.models import Job

SERVICES = ("listenbrainz", "lastfm")
LISTENBRAINZ = "https://api.listenbrainz.org"
LASTFM = "https://ws.audioscrobbler.com/2.0/"
LASTFM_AUTH = "https://www.last.fm/api/auth/"
BATCH = 50
MIN_SECONDS = 30
MAX_BACKOFF = timedelta(hours=6)

# Tests swap in an httpx.MockTransport; production uses the network.
transport_factory: Callable[[], httpx.AsyncBaseTransport | None] = lambda: None  # noqa: E731


class ScrobbleError(Exception):
    """A problem to show the user (bad token, service unavailable)."""


class Retry(Exception):
    """The service could not take the listens now; try again later."""


class Rejected(Exception):
    """The service refused the credentials; the account is disabled."""


def _client() -> httpx.AsyncClient:
    return httpx.AsyncClient(
        transport=transport_factory(),
        timeout=20,
        headers={"User-Agent": f"Krill/{__version__}"},
    )


# --- ListenBrainz ----------------------------------------------------------------------------


async def listenbrainz_user(token: str) -> str:
    """The user name for a token, or ScrobbleError."""
    try:
        async with _client() as http:
            r = await http.get(
                f"{LISTENBRAINZ}/1/validate-token", headers={"Authorization": f"Token {token}"}
            )
    except httpx.HTTPError as e:
        raise ScrobbleError("ListenBrainz could not be reached.") from e
    data = r.json() if r.headers.get("content-type", "").startswith("application/json") else {}
    if r.status_code != 200 or not data.get("valid"):
        raise ScrobbleError("ListenBrainz did not accept that token.")
    return str(data.get("user_name") or "")


async def _send_listenbrainz(token: str, items: list[ScrobbleItem]) -> None:
    payload = [
        {
            "listened_at": int(i.played_at.timestamp()),
            "track_metadata": {
                "artist_name": i.artist,
                "track_name": i.title,
                **({"release_name": i.album} if i.album else {}),
                "additional_info": {
                    **({"duration_ms": i.duration * 1000} if i.duration else {}),
                    "submission_client": "Krill",
                    "submission_client_version": __version__,
                },
            },
        }
        for i in items
    ]
    body = {"listen_type": "single" if len(items) == 1 else "import", "payload": payload}
    try:
        async with _client() as http:
            r = await http.post(
                f"{LISTENBRAINZ}/1/submit-listens",
                json=body,
                headers={"Authorization": f"Token {token}"},
            )
    except httpx.HTTPError as e:
        raise Retry("ListenBrainz could not be reached.") from e
    if r.status_code == 401:
        raise Rejected("ListenBrainz rejected the token.")
    if r.status_code == 429 or r.status_code >= 500:
        raise Retry(f"ListenBrainz answered {r.status_code}.")
    if r.status_code != 200:
        raise ScrobbleError(f"ListenBrainz refused the listens ({r.status_code}): {r.text[:200]}")


# --- Last.fm ---------------------------------------------------------------------------------


def lastfm_keys() -> tuple[str, str] | None:
    s = get_settings()
    if not s.lastfm_api_key or not s.lastfm_api_secret:
        return None
    return s.lastfm_api_key, s.lastfm_api_secret


def lastfm_sign(params: dict[str, str], secret: str) -> str:
    text = "".join(f"{k}{params[k]}" for k in sorted(params) if k not in ("format", "callback"))
    return hashlib.md5((text + secret).encode()).hexdigest()  # noqa: S324 (Last.fm's scheme)


async def _lastfm(params: dict[str, str], *, post: bool) -> dict[str, Any]:
    keys = lastfm_keys()
    if keys is None:
        raise ScrobbleError("Last.fm is not set up on this server (LASTFM_API_KEY).")
    params = {**params, "api_key": keys[0]}
    params["api_sig"] = lastfm_sign(params, keys[1])
    params["format"] = "json"
    try:
        async with _client() as http:
            r = await (http.post(LASTFM, data=params) if post else http.get(LASTFM, params=params))
    except httpx.HTTPError as e:
        raise Retry("Last.fm could not be reached.") from e
    try:
        data: dict[str, Any] = r.json()
    except ValueError:
        data = {}
    code = data.get("error")
    if code in (9, 4, 14, 15, 26):  # bad session, auth failed, token not authorised/expired
        raise Rejected(str(data.get("message") or "Last.fm rejected the session."))
    if code in (11, 16, 29) or r.status_code == 429 or r.status_code >= 500:
        raise Retry(str(data.get("message") or f"Last.fm answered {r.status_code}."))
    if code or r.status_code != 200:
        raise ScrobbleError(str(data.get("message") or f"Last.fm answered {r.status_code}."))
    return data


async def lastfm_start() -> tuple[str, str]:
    """(token, the page where the user allows Krill)."""
    try:
        data = await _lastfm({"method": "auth.getToken"}, post=False)
    except (Retry, Rejected) as e:
        raise ScrobbleError(str(e)) from e
    token = str(data["token"])
    keys = lastfm_keys()
    assert keys is not None
    return token, f"{LASTFM_AUTH}?api_key={keys[0]}&token={token}"


async def lastfm_session(token: str) -> tuple[str, str]:
    """(session key, user name) once the user has allowed the token."""
    try:
        data = await _lastfm({"method": "auth.getSession", "token": token}, post=False)
    except Rejected as e:
        raise ScrobbleError("Last.fm has not been allowed yet, or the link expired.") from e
    except Retry as e:
        raise ScrobbleError(str(e)) from e
    return str(data["session"]["key"]), str(data["session"].get("name") or "")


async def _send_lastfm(session_key: str, items: list[ScrobbleItem]) -> None:
    params = {"method": "track.scrobble", "sk": session_key}
    for n, i in enumerate(items):
        params[f"artist[{n}]"] = i.artist
        params[f"track[{n}]"] = i.title
        params[f"timestamp[{n}]"] = str(int(i.played_at.timestamp()))
        if i.album:
            params[f"album[{n}]"] = i.album
        if i.duration:
            params[f"duration[{n}]"] = str(i.duration)
    await _lastfm(params, post=True)


# --- queue -----------------------------------------------------------------------------------


async def queue_listen(db: AsyncSession, event: PlayEvent, track: Track) -> int:
    """Add a counted play to each linked service's queue. Returns how many rows were added."""
    if event.kind != "play" or not track.title or not (track.artist or track.album_artist):
        return 0
    if track.duration is not None and track.duration < MIN_SECONDS:
        return 0
    accounts = (
        await db.execute(
            select(ScrobbleAccount).where(
                ScrobbleAccount.user_id == event.user_id, ScrobbleAccount.enabled.is_(True)
            )
        )
    ).scalars()
    n = 0
    for a in accounts:
        db.add(
            ScrobbleItem(
                user_id=event.user_id,
                service=a.service,
                track_id=track.id,
                artist=track.artist or track.album_artist or "",
                title=track.title,
                album=track.album,
                duration=round(track.duration) if track.duration else None,
                played_at=event.at,
            )
        )
        n += 1
    if n:
        await request_send(db)
    return n


async def request_send(db: AsyncSession) -> Job | None:
    busy = await db.scalar(
        select(Job.id).where(Job.type == "scrobble_send", Job.status == "queued").limit(1)
    )
    if busy is not None:
        return None
    return await queue.enqueue(db, "scrobble_send", {}, max_attempts=1)


async def tick(db: AsyncSession, now: datetime | None = None) -> Job | None:
    """Queue a send when listens are due (retries after being offline)."""
    now = now or datetime.now(UTC)
    due = await db.scalar(
        select(ScrobbleItem.id)
        .where(ScrobbleItem.status == "pending", ScrobbleItem.next_attempt_at <= now)
        .limit(1)
    )
    if due is None:
        return None
    job = await request_send(db)
    await db.commit()
    return job


def backoff(attempts: int) -> timedelta:
    return min(timedelta(minutes=2**attempts), MAX_BACKOFF)


async def send_job(ctx: JobContext) -> dict[str, Any]:
    sm = get_sessionmaker()
    now = datetime.now(UTC)
    tally = {"sent": 0, "waiting": 0, "failed": 0}
    async with sm() as db:
        groups = (
            await db.execute(
                select(ScrobbleItem.user_id, ScrobbleItem.service)
                .where(ScrobbleItem.status == "pending", ScrobbleItem.next_attempt_at <= now)
                .distinct()
            )
        ).all()
    for user_id, service in groups:
        while True:
            await ctx.check_cancelled()
            async with sm() as db:
                account = await db.scalar(
                    select(ScrobbleAccount).where(
                        ScrobbleAccount.user_id == user_id, ScrobbleAccount.service == service
                    )
                )
                items = list(
                    (
                        await db.execute(
                            select(ScrobbleItem)
                            .where(
                                ScrobbleItem.user_id == user_id,
                                ScrobbleItem.service == service,
                                ScrobbleItem.status == "pending",
                                ScrobbleItem.next_attempt_at <= now,
                            )
                            .order_by(ScrobbleItem.played_at)
                            .limit(BATCH)
                        )
                    ).scalars()
                )
                if not items:
                    break
                if account is None:  # unlinked: these will not be sent
                    for i in items:
                        i.status, i.error = "failed", "The account is not linked."
                    tally["failed"] += len(items)
                    await db.commit()
                    continue
                if not account.enabled:  # paused or rejected: wait until it is linked again
                    for i in items:
                        i.next_attempt_at = now + MAX_BACKOFF
                    tally["waiting"] += len(items)
                    await db.commit()
                    break
                send = _send_listenbrainz if service == "listenbrainz" else _send_lastfm
                try:
                    await send(account.token, items)
                except Retry as e:
                    for i in items:
                        i.attempts += 1
                        i.next_attempt_at = now + backoff(i.attempts)
                        i.error = str(e)
                    tally["waiting"] += len(items)
                    await db.commit()
                    break  # the service is unavailable: leave the rest for later
                except Rejected as e:
                    account.enabled = False
                    for i in items:
                        i.error = str(e)  # kept pending: sent once the account is linked again
                        i.next_attempt_at = now + MAX_BACKOFF
                    tally["waiting"] += len(items)
                    await db.commit()
                    break
                except ScrobbleError as e:
                    for i in items:
                        i.status, i.error = "failed", str(e)
                    tally["failed"] += len(items)
                    await db.commit()
                    continue
                for i in items:
                    i.status, i.error = "sent", None
                tally["sent"] += len(items)
                await db.commit()
    return tally
