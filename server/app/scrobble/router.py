"""Scrobbling settings (T6.6): link ListenBrainz with a user token, Last.fm by authorising
Krill on last.fm. Tokens and session keys are stored on the server and never returned."""

from typing import Literal

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select, update

from app.auth.deps import CurrentAuth, DbSession
from app.library.models import ScrobbleAccount, ScrobbleItem
from app.scrobble import service

router = APIRouter(prefix="/api/scrobble", tags=["scrobble"])

Service = Literal["listenbrainz", "lastfm"]


class AccountOut(BaseModel):
    service: Service
    linked: bool
    enabled: bool
    username: str | None
    pending: int
    failed: int
    last_error: str | None


class ScrobbleStatus(BaseModel):
    lastfm_available: bool = Field(description="The server has a Last.fm API key")
    accounts: list[AccountOut]


class ListenBrainzIn(BaseModel):
    token: str = Field(min_length=8, max_length=200)


class LastfmStart(BaseModel):
    token: str
    url: str = Field(description="Open this page to allow Krill, then call complete")


class LastfmComplete(BaseModel):
    token: str = Field(min_length=8, max_length=200)


class AccountPatch(BaseModel):
    enabled: bool


async def _status(db: DbSession, user_id: int) -> ScrobbleStatus:
    accounts = {
        a.service: a
        for a in (
            await db.execute(select(ScrobbleAccount).where(ScrobbleAccount.user_id == user_id))
        ).scalars()
    }
    out = []
    for s in service.SERVICES:
        counts = dict(
            (
                await db.execute(
                    select(ScrobbleItem.status, func.count())
                    .where(ScrobbleItem.user_id == user_id, ScrobbleItem.service == s)
                    .group_by(ScrobbleItem.status)
                )
            ).all()
        )
        last_error = await db.scalar(
            select(ScrobbleItem.error)
            .where(
                ScrobbleItem.user_id == user_id,
                ScrobbleItem.service == s,
                ScrobbleItem.error.is_not(None),
                ScrobbleItem.status != "sent",
            )
            .order_by(ScrobbleItem.id.desc())
            .limit(1)
        )
        a = accounts.get(s)
        out.append(
            AccountOut(
                service=s,  # type: ignore[arg-type]
                linked=a is not None,
                enabled=bool(a and a.enabled),
                username=a.username if a else None,
                pending=counts.get("pending", 0),
                failed=counts.get("failed", 0),
                last_error=last_error,
            )
        )
    return ScrobbleStatus(lastfm_available=service.lastfm_keys() is not None, accounts=out)


async def _link(db: DbSession, user_id: int, s: str, token: str, username: str) -> None:
    a = await db.scalar(
        select(ScrobbleAccount).where(
            ScrobbleAccount.user_id == user_id, ScrobbleAccount.service == s
        )
    )
    if a is None:
        db.add(ScrobbleAccount(user_id=user_id, service=s, token=token, username=username or None))
    else:
        a.token, a.username, a.enabled = token, username or None, True
    # Listens that waited for the account go out now.
    await db.execute(
        update(ScrobbleItem)
        .where(
            ScrobbleItem.user_id == user_id,
            ScrobbleItem.service == s,
            ScrobbleItem.status == "pending",
        )
        .values(next_attempt_at=func.now())
    )
    await service.request_send(db)


def _bad(e: Exception) -> HTTPException:
    return HTTPException(status.HTTP_409_CONFLICT, str(e))


@router.get("")
async def scrobble_status(auth: CurrentAuth, db: DbSession) -> ScrobbleStatus:
    return await _status(db, auth[0].id)


@router.put("/listenbrainz")
async def link_listenbrainz(
    body: ListenBrainzIn, auth: CurrentAuth, db: DbSession
) -> ScrobbleStatus:
    """Link ListenBrainz with the user token from listenbrainz.org/settings."""
    try:
        name = await service.listenbrainz_user(body.token.strip())
    except service.ScrobbleError as e:
        raise _bad(e) from e
    await _link(db, auth[0].id, "listenbrainz", body.token.strip(), name)
    await db.commit()
    return await _status(db, auth[0].id)


@router.post("/lastfm/start")
async def start_lastfm(auth: CurrentAuth) -> LastfmStart:
    """Step 1: a token and the last.fm page where the user allows Krill."""
    try:
        token, url = await service.lastfm_start()
    except service.ScrobbleError as e:
        raise _bad(e) from e
    return LastfmStart(token=token, url=url)


@router.post("/lastfm/complete")
async def complete_lastfm(body: LastfmComplete, auth: CurrentAuth, db: DbSession) -> ScrobbleStatus:
    """Step 2, after the user allowed Krill on last.fm: store the session."""
    try:
        key, name = await service.lastfm_session(body.token)
    except service.ScrobbleError as e:
        raise _bad(e) from e
    await _link(db, auth[0].id, "lastfm", key, name)
    await db.commit()
    return await _status(db, auth[0].id)


@router.patch("/{svc}")
async def set_enabled(
    svc: Service, body: AccountPatch, auth: CurrentAuth, db: DbSession
) -> ScrobbleStatus:
    a = await db.scalar(
        select(ScrobbleAccount).where(
            ScrobbleAccount.user_id == auth[0].id, ScrobbleAccount.service == svc
        )
    )
    if a is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not linked")
    a.enabled = body.enabled
    if body.enabled:
        await _link(db, auth[0].id, svc, a.token, a.username or "")
    await db.commit()
    return await _status(db, auth[0].id)


@router.delete("/{svc}")
async def unlink(svc: Service, auth: CurrentAuth, db: DbSession) -> ScrobbleStatus:
    """Forget the account and its unsent listens."""
    a = await db.scalar(
        select(ScrobbleAccount).where(
            ScrobbleAccount.user_id == auth[0].id, ScrobbleAccount.service == svc
        )
    )
    if a is not None:
        await db.delete(a)
    await db.execute(
        update(ScrobbleItem)
        .where(
            ScrobbleItem.user_id == auth[0].id,
            ScrobbleItem.service == svc,
            ScrobbleItem.status == "pending",
        )
        .values(status="failed", error="The account was unlinked.")
    )
    await db.commit()
    return await _status(db, auth[0].id)
