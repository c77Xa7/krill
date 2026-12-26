"""Share link routes: the owner's API under /api/share, and the public page and stream under /s/.

The public routes take no login and reach one album only: its page, its cover, its own tracks
(each checked against the link's album) and, when the link allows it, all of them as one ZIP.
A link that is unknown, revoked, expired or over its play or view limit is a 404, and so is
everything here while the feature is off (the setting itself stays readable, so it can be turned
on).
"""

import asyncio
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from ipaddress import ip_address
from pathlib import Path as FilePath
from pathlib import PurePosixPath
from typing import Annotated, Any, Literal

from fastapi import APIRouter, HTTPException, Path, Request, Response, status
from fastapi.responses import HTMLResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, select, update

from app import settings_service
from app.auth.deps import CurrentAuth, DbSession
from app.db import get_sessionmaker
from app.library import art, writer
from app.library.models import Album, Track
from app.library.winpath import clean_component
from app.share import page, service
from app.share.models import ShareLink, ShareLinkUse
from app.stream import zip as zips
from app.stream.router import file_response, source_info
from app.transcode import service as transcode
from app.transcode.policy import BITRATES, FORMATS, Target, resolve

api = APIRouter(prefix="/api/share", tags=["share"])
public = APIRouter(prefix="/s", include_in_schema=False)

_GONE = HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
# The same visitor carrying on with something already counted is not counted again: seeking in a
# track (a long mix takes hours), or asking for the ZIP twice, as some phones' downloaders do.
PLAY_LASTS = timedelta(hours=6)
VIEW_LASTS = timedelta(hours=6)
ZIP_RETRY = timedelta(minutes=10)
Token = Annotated[str, Path(min_length=16, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")]


# --- the owner's API ---------------------------------------------------------------------


class ShareSettings(BaseModel):
    enabled: bool = Field(description="Album share links are on; off, every /s/ link is a 404")
    public_url: str = Field(
        default="", max_length=300, description="Address /s/ links are reached at, if not this one"
    )


class ShareLinkIn(BaseModel):
    album_id: int
    expires_days: int = Field(default=7, ge=1, le=365)
    max_plays: int | None = Field(default=None, ge=1, le=100_000)
    max_views: int | None = Field(
        default=None,
        ge=1,
        le=100_000,
        description="Visits allowed; one visitor's within six hours are one. Null for no limit",
    )
    max_zips: int | None = Field(
        default=0,
        ge=0,
        le=100_000,
        description="Times the album may be downloaded as a ZIP: 0 for never, null for no limit",
    )
    transcode: str | None = Field(
        default=None, max_length=16, description='A transcode target such as "mp3-192"'
    )


class ShareLinkOut(BaseModel):
    id: int
    album_id: int
    album_title: str
    album_artist: str
    created_at: datetime
    expires_at: datetime
    max_plays: int | None
    plays: int
    max_views: int | None
    views: int
    max_zips: int | None = Field(description="0: no ZIP download; null: no limit")
    zips: int
    transcode: str | None
    status: str = Field(description="active, revoked, expired or used up")
    last_used_at: datetime | None
    uses: int


class ShareLinkCreated(ShareLinkOut):
    token: str = Field(description="Shown once; only its hash is stored")
    path: str = Field(description="/s/<token>")


@api.get("/settings")
async def get_share_settings(_: CurrentAuth, db: DbSession) -> ShareSettings:
    return ShareSettings(enabled=await service.enabled(db), public_url=await service.public_url(db))


@api.put("/settings")
async def put_share_settings(body: ShareSettings, _: CurrentAuth, db: DbSession) -> ShareSettings:
    url = body.public_url.strip().rstrip("/")
    if url and not url.startswith(("https://", "http://")):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "The address starts with https://"
        )
    await settings_service.set_value(db, service.ENABLED, body.enabled)
    await settings_service.set_value(db, service.PUBLIC_URL, url)
    await db.commit()
    return ShareSettings(enabled=body.enabled, public_url=url)


async def _require_on(db: DbSession) -> None:
    if not await service.enabled(db):
        raise _GONE


async def _out(db: DbSession, link: ShareLink) -> dict[str, Any]:
    album = await db.get(Album, link.album_id)
    uses = (
        await db.execute(select(func.count()).where(ShareLinkUse.link_id == link.id))
    ).scalar_one()
    return {
        "id": link.id,
        "album_id": link.album_id,
        "album_title": album.title if album else "",
        "album_artist": album.album_artist if album else "",
        "created_at": link.created_at,
        "expires_at": link.expires_at,
        "max_plays": link.max_plays,
        "plays": link.plays,
        "max_views": link.max_views,
        "views": link.views,
        "max_zips": link.max_zips,
        "zips": link.zips,
        "transcode": link.transcode,
        "status": service.status_of(link),
        "last_used_at": link.last_used_at,
        "uses": uses,
    }


@api.get("/links")
async def list_share_links(auth: CurrentAuth, db: DbSession) -> list[ShareLinkOut]:
    """The owner's links, newest first (the last 200)."""
    await _require_on(db)
    rows = await db.execute(
        select(ShareLink)
        .where(ShareLink.user_id == auth[0].id)
        .order_by(ShareLink.id.desc())
        .limit(200)
    )
    return [ShareLinkOut.model_validate(await _out(db, link)) for link in rows.scalars()]


@api.post("/links", status_code=status.HTTP_201_CREATED)
async def create_share_link(
    body: ShareLinkIn, auth: CurrentAuth, db: DbSession
) -> ShareLinkCreated:
    await _require_on(db)
    if await db.get(Album, body.album_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such album")
    if body.transcode is not None:
        target = Target.parse(body.transcode)
        if target is None or target.kbps not in BITRATES or target.format not in FORMATS:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Unknown transcode target")
        if not await transcode.enabled(db):
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                "Transcoding is off. Turn it on in Settings, or share the original files.",
            )
    token = service.new_token()
    link = ShareLink(
        user_id=auth[0].id,
        album_id=body.album_id,
        token_hash=service.token_hash(token),
        expires_at=datetime.now(UTC) + timedelta(days=body.expires_days),
        max_plays=body.max_plays,
        plays=0,
        max_views=body.max_views,
        views=0,
        max_zips=body.max_zips,
        zips=0,
        transcode=body.transcode,
    )
    db.add(link)
    await db.commit()
    await db.refresh(link)
    return ShareLinkCreated.model_validate(
        {**await _out(db, link), "token": token, "path": f"/s/{token}"}
    )


@api.post("/links/{link_id}/revoke", status_code=status.HTTP_204_NO_CONTENT)
async def revoke_share_link(link_id: int, auth: CurrentAuth, db: DbSession) -> Response:
    await _require_on(db)
    link = await db.get(ShareLink, link_id)
    if link is None or link.user_id != auth[0].id:
        raise _GONE
    if link.revoked_at is None:
        link.revoked_at = datetime.now(UTC)
        await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# --- the public page and stream ----------------------------------------------------------


def _ip(request: Request) -> str:
    """The visitor's address, for the log and the per-visitor limit only, never for access. Through
    a Cloudflare Tunnel every request comes from the tunnel, and Cloudflare names the visitor in
    CF-Connecting-IP (it replaces any the visitor sent). Someone who reaches Krill directly could
    make one up, which only gets round their own limit: the per-link limit still holds."""
    try:
        return str(ip_address(request.headers.get("cf-connecting-ip", "")))
    except ValueError:
        return request.client.host if request.client else "unknown"


def _visitor(ip: str) -> str:
    """The key of the per-visitor limit. One IPv6 customer has a whole /64 of addresses."""
    try:
        a = ip_address(ip)
    except ValueError:
        return ip
    return a.packed[:8].hex() if a.version == 6 and not a.ipv4_mapped else ip


async def _link(request: Request, db: DbSession, token: str, *, used_up: bool = False) -> ShareLink:
    """The usable link for `token`, after the on/off switch and both rate limits. Only a real
    link gets a count of its own, so made-up tokens cost no memory."""
    await _require_on(db)
    busy = HTTPException(
        status.HTTP_429_TOO_MANY_REQUESTS, "Too many requests", headers={"Retry-After": "60"}
    )
    if not service.per_ip.allow(_visitor(_ip(request))):
        raise busy
    link = await service.find_active(db, token, used_up=used_up)
    if link is None:
        raise _GONE
    if not service.per_token.allow(link.token_hash):
        raise busy
    # The last visitor allowed may go on, and nobody new comes in.
    if service.out_of_views(link) and not await _counted(db, request, link, VIEW_LASTS, view=True):
        raise _GONE
    return link


async def _log(  # the caller commits
    db: DbSession, request: Request, link: ShareLink, track_id: int | None, *, zipped: bool = False
) -> None:
    now = datetime.now(UTC)
    link.last_used_at = now
    db.add(
        ShareLinkUse(link_id=link.id, at=now, ip=_ip(request)[:64], track_id=track_id, zip=zipped)
    )
    await db.flush()


async def _counted(
    db: DbSession,
    request: Request,
    link: ShareLink,
    within: timedelta,
    *,
    track_id: int | None = None,
    view: bool = False,
) -> bool:
    """This visitor started this track (the ZIP, without a track) on this link within that time,
    or with `view` came to it."""
    if view:
        what = ShareLinkUse.track_id.is_(None) & ~ShareLinkUse.zip
    else:
        what = ShareLinkUse.zip if track_id is None else ShareLinkUse.track_id == track_id
    return bool(
        await db.scalar(
            select(ShareLinkUse.id)
            .where(
                ShareLinkUse.link_id == link.id,
                ShareLinkUse.ip == _ip(request)[:64],
                ShareLinkUse.at > datetime.now(UTC) - within,
                what,
            )
            .limit(1)
        )
    )


async def _view(db: DbSession, request: Request, link: ShareLink) -> None:
    """Count this visitor's visit, unless it already is. The page itself does not count one: chat
    apps fetch it to preview a link. Its cover, a track or the ZIP does."""
    if await _counted(db, request, link, VIEW_LASTS, view=True):
        return
    # One at a time per link, so a visitor's own requests at the same moment are one visit.
    await db.execute(select(ShareLink.id).where(ShareLink.id == link.id).with_for_update())
    if not await _counted(db, request, link, VIEW_LASTS, view=True):
        await _spend(db, link, "views")
        await _log(db, request, link, None)


async def _spend(db: DbSession, link: ShareLink, what: Literal["plays", "views", "zips"]) -> None:
    """Count one; a 404 when none is left. The database checks and counts in one step, so
    requests sent at the same moment cannot share the last one."""
    used, most = {
        "plays": (ShareLink.plays, ShareLink.max_plays),
        "views": (ShareLink.views, ShareLink.max_views),
        "zips": (ShareLink.zips, ShareLink.max_zips),
    }[what]
    done = await db.scalar(
        update(ShareLink)
        .where(ShareLink.id == link.id, most.is_(None) | (used < most))
        .values({used: used + 1})
        .returning(ShareLink.id)
        .execution_options(synchronize_session=False)
    )
    if done is None:
        raise _GONE


def _target(link: ShareLink, t: Track, on: bool) -> Target | None:
    wanted = Target.parse(link.transcode) if link.transcode else None
    if wanted is None:
        return None
    return resolve(
        enabled=on,
        policy="always",
        metered=False,
        fmt=t.format,
        codec=t.codec,
        bitrate=t.bitrate,
        target=wanted,
    )


async def _tracks(db: DbSession, album_id: int) -> list[Track]:
    rows = await db.execute(
        select(Track)
        .where(Track.album_id == album_id, Track.status == "present")
        .order_by(Track.disc_no.nulls_last(), Track.track_no.nulls_last(), Track.id)
    )
    return list(rows.scalars())


def _zip_note(link: ShareLink, tracks: list[Track], on: bool) -> str | None:
    """What the ZIP holds, for its button; None when the link has no ZIP."""
    if link.max_zips == 0:
        return None
    target = next((x for t in tracks if (x := _target(link, t, on))), None)
    if target:
        return f"Transcoded · {FORMATS[target.format][2]} {target.kbps} kbps"
    return f"Original files · {max(1, round(sum(t.file_size or 0 for t in tracks) / 1e6)):,} MB"


@public.get("/{token}", response_class=HTMLResponse)
async def share_page(token: Token, request: Request, db: DbSession) -> HTMLResponse:
    link = await _link(request, db, token)
    album = await db.get(Album, link.album_id)
    if album is None:
        raise _GONE
    on = await transcode.enabled(db)
    rows = []
    tracks = await _tracks(db, album.id)
    for t in tracks:
        by = t.artist if t.artist and t.artist != album.album_artist else None
        label = source_info(t, _target(link, t, on)).label
        rows.append((t.id, t.title or PurePosixPath(t.relative_path).stem, by, t.duration, label))
    html = page.render(
        token=token,
        title=album.title,
        artist=album.album_artist,
        year=album.year,
        tracks=rows,
        expires_at=link.expires_at,
        zip_note=_zip_note(link, tracks, on) if tracks else None,
        zips_left=None if link.max_zips is None else max(0, link.max_zips - link.zips),
    )
    return HTMLResponse(
        html,
        headers={
            "Content-Security-Policy": page.CSP,
            "Cache-Control": "no-store",
            "X-Robots-Tag": "noindex, nofollow",
        },
    )


@public.get("/{token}/art")
async def share_art(token: Token, request: Request, db: DbSession) -> Response:
    link = await _link(request, db, token)
    await _view(db, request, link)
    await db.commit()
    found = await art.thumbnail(db, size=512, album_id=link.album_id)
    if found is None:
        return Response(art.PLACEHOLDER_SVG, media_type="image/svg+xml")
    return Response(found[1], media_type="image/jpeg", headers={"Cache-Control": "no-store"})


@public.head("/{token}/t/{track_id}")
@public.get("/{token}/t/{track_id}")
async def share_stream(token: Token, track_id: int, request: Request, db: DbSession) -> Any:
    """One of the shared album's tracks, original or transcoded as the link says. The headers
    say which (X-Krill-Transcoded, -Format, -Bitrate), as for any Krill stream."""
    # The last play of a link still gets the rest of its track; a new play is refused below.
    link = await _link(request, db, token, used_up=True)
    t = await db.get(Track, track_id)
    # Only the shared album's own tracks: anything else is as unknown as a wrong token.
    if t is None or t.album_id != link.album_id or t.status != "present":
        raise _GONE
    try:
        path = await writer.track_path(db, t)
    except writer.WriteError:
        raise _GONE from None
    if not path.is_file():
        raise _GONE
    target = _target(link, t, await transcode.enabled(db))
    if target:
        try:
            path = await transcode.ensure(db, t, target)
        except transcode.TranscodeError:
            raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "Try again later") from None
    if request.method == "GET":
        await _view(db, request, link)
    rng = request.headers.get("range", "").replace(" ", "")
    if request.method == "GET" and (
        not rng
        or rng.startswith("bytes=0-")
        or not await _counted(db, request, link, PLAY_LASTS, track_id=t.id)
    ):
        # A play is a request from the start of the file. A later range carries on with it, but
        # only for the visitor who started it: otherwise "bytes=1-" would be a free download.
        await _spend(db, link, "plays")
        await _log(db, request, link, t.id)
    await db.commit()
    response = file_response(path, t, target)
    response.headers["Cache-Control"] = "no-store"
    return response


@public.get("/{token}/zip")
async def share_zip(token: Token, request: Request, db: DbSession) -> Response:
    """The whole album as one ZIP, in the link's quality, as often as the link allows."""
    link = await _link(request, db, token)
    album = await db.get(Album, link.album_id)
    tracks = await _tracks(db, link.album_id)
    if link.max_zips == 0 or album is None or not tracks:
        raise _GONE
    try:
        paths = [await writer.track_path(db, t) for t in tracks]
    except writer.WriteError:
        raise _GONE from None
    if not await asyncio.to_thread(lambda: all(p.is_file() for p in paths)):
        raise _GONE
    on = await transcode.enabled(db)
    targets = [_target(link, t, on) for t in tracks]
    await _view(db, request, link)
    if not await _counted(db, request, link, ZIP_RETRY):
        await _spend(db, link, "zips")
        await _log(db, request, link, None, zipped=True)
    await db.commit()
    for t, target in zip(tracks, targets, strict=True):
        if target:
            await transcode.prepare(db, t, target)

    async def files() -> AsyncIterator[tuple[FilePath, str]]:
        names = zips.names(tracks, False, targets)
        for t, path, target, name in zip(tracks, paths, targets, names, strict=True):
            if target:
                async with get_sessionmaker()() as own:
                    path = await transcode.ensure(own, t, target)
            yield path, name

    await db.commit()  # gives the connection back: a slow download must not hold one
    made = next((x for x in targets if x), None)
    headers = {"X-Krill-Transcoded": "1" if made else "0"}
    if made:
        headers |= {"X-Krill-Format": made.format, "X-Krill-Bitrate": str(made.kbps)}
    title = " - ".join(x for x in (album.album_artist, album.title) if x)
    return zips.response(clean_component(title or "Album", 150) + ".zip", files(), headers)


router = APIRouter()
router.include_router(api)
router.include_router(public)
