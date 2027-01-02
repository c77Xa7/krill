"""Radio stations, saved mixes and the shared vocabularies (PROJECT.md 6.14).

Stations play through the stream relay: a signed URL (like track streams) that the server
answers by fetching the station's stream, stripping its ICY metadata and recording the current
StreamTitle. Browsers cannot read ICY metadata themselves, and an HTTPS page cannot play an
HTTP-only stream. Mixes are bookmarks: Krill links to them and never fetches their audio.
"""

import asyncio
import re
import zoneinfo
from collections.abc import AsyncIterator
from datetime import UTC, date, datetime
from functools import cache, partial
from typing import Annotated, Literal
from urllib.parse import urlsplit

import httpx
from fastapi import APIRouter, HTTPException, Query, status
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func, select, update
from sqlalchemy.dialects.postgresql import array

from app.auth.deps import CurrentAuth, DbSession
from app.config import get_settings
from app.db import get_sessionmaker
from app.library import batch, pictures, plans
from app.library.models import Track
from app.library.plans_api import PlanOut, plan_out
from app.radio import images, net, vocab
from app.radio.icy import IcyStripper
from app.radio.models import (
    Mix,
    MixGenre,
    MixTrack,
    RadioStation,
    StationGenre,
    VocabTerm,
)
from app.stream import cast, signing

router = APIRouter(tags=["radio"])

Kind = Literal["genre", "mood", "style"]
Source = Literal["soundcloud", "mixcloud", "youtube", "other"]
HHMM = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
Url = Annotated[str, Field(min_length=1, max_length=2000)]


@cache
def _zones() -> frozenset[str]:
    return frozenset(zoneinfo.available_timezones())


_DENIED = HTTPException(status.HTTP_403_FORBIDDEN, "This link has expired or is not valid.")


def _http_url(v: str | None) -> str | None:
    if v is None or not v.strip():
        return None
    v = v.strip()
    if urlsplit(v).scheme not in ("http", "https"):
        raise ValueError("Use an http:// or https:// address")
    return v


def _text(v: str | None) -> str | None:
    return v.strip() or None if v is not None else None


# --- vocabularies ------------------------------------------------------------------------------


class TermOut(BaseModel):
    id: int | None = Field(description="None for a genre that is not in your own list")
    kind: Kind
    name: str
    stations: int
    mixes: int
    tracks: int = Field(description="Tracks with this genre (genres only)")
    listed: bool = Field(
        default=True, description="In the genre list the user chose, their own or MusicBrainz's"
    )


class TermIn(BaseModel):
    kind: Kind
    name: str = Field(min_length=1, max_length=100)


class TermRename(BaseModel):
    kind: Kind
    name: str = Field(min_length=1, max_length=100, description="The name now")
    to: str = Field(min_length=1, max_length=100)
    apply: bool = Field(default=False, description="False only counts what would change")


class RenameOut(BaseModel):
    tracks: int = Field(description="Tracks whose files carry it")
    stations: int
    mixes: int
    plan: PlanOut | None = Field(
        default=None, description="The files' tag plan, not approved yet: the client applies it"
    )


@router.get("/api/vocab")
async def list_terms(db: DbSession, auth: CurrentAuth, kind: Kind) -> list[TermOut]:
    """One list per kind, shared by radio and mixes. Genres also list your music's genres (read
    from the files), spelt as most of its tracks spell them, and all of MusicBrainz's when that is
    the list you chose."""
    user = auth[0]
    use = await vocab.usage(db, user.id)
    terms = (
        await db.execute(
            select(VocabTerm).where(VocabTerm.user_id == user.id, VocabTerm.kind == kind)
        )
    ).scalars()
    out: dict[str, TermOut] = {}
    for t in terms:
        s, m = use.get(t.id, (0, 0))
        out[t.name_key] = TermOut(id=t.id, kind=kind, name=t.name, stations=s, mixes=m, tracks=0)
    if kind == "genre":
        for k, (name, n) in (await vocab.library_genres(db)).items():
            if k in out:
                out[k].name, out[k].tracks = name, n
            else:
                out[k] = TermOut(id=None, kind=kind, name=name, stations=0, mixes=0, tracks=n)
        listed = await vocab.listed_genres(db, user.id)
        for k, term in out.items():
            term.listed = k in listed
        for k, name in listed.items():
            if k not in out:  # one of MusicBrainz's that nothing uses
                out[k] = TermOut(id=None, kind=kind, name=name, stations=0, mixes=0, tracks=0)
    return sorted(out.values(), key=lambda t: t.name.casefold())


@router.post("/api/vocab", status_code=status.HTTP_201_CREATED)
async def add_term(body: TermIn, db: DbSession, auth: CurrentAuth) -> TermOut:
    terms = await vocab.upsert(db, auth[0].id, body.kind, [body.name])
    if not terms:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Enter a name.")
    await db.commit()
    return TermOut(
        id=terms[0].id, kind=body.kind, name=terms[0].name, stations=0, mixes=0, tracks=0
    )


async def _term(db: DbSession, user_id: int, term_id: int) -> VocabTerm:
    t = await db.get(VocabTerm, term_id)
    if t is None or t.user_id != user_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such entry.")
    return t


@router.post("/api/vocab/rename")
async def rename_term(body: TermRename, db: DbSession, auth: CurrentAuth) -> RenameOut:
    """Renames a genre, mood or style everywhere. Stations and mixes change at once (merged into
    the list's entry when the new name is already there). In music files only that value of the
    field changes, through a tag plan the client approves (PROJECT.md decision 129)."""
    user = auth[0]
    to = vocab.clean(body.to)
    if not to:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Enter a name.")
    mapping = await vocab.track_mapping(db, body.kind, body.name, to)
    ids: list[int] = []
    if mapping:
        ids = list(
            (
                await db.execute(
                    select(Track.id)
                    .where(
                        Track.status == "present",
                        Track.tags[body.kind].has_any(array(list(mapping))),
                    )
                    .order_by(Track.id)
                    .limit(plans.MAX_ITEMS + 1)
                )
            ).scalars()
        )
    if len(ids) > plans.MAX_ITEMS:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"This changes more than {plans.MAX_ITEMS:,} tracks: use Tidy values in parts.",
        )
    stations, mixes = await vocab.rename(db, user.id, body.kind, body.name, to, apply=body.apply)
    out = RenameOut(tracks=len(ids), stations=stations, mixes=mixes)
    if not body.apply:
        return out
    if ids:
        req = batch.BatchRequest(
            target=batch.Target(track_ids=ids),
            ops=[batch.MapOp(op="map", field=body.kind, mapping=mapping)],
        )
        title = f"Rename {body.kind} “{body.name}” to “{to}”"
        try:
            plan = await batch.build_plan(db, user.id, req, source="vocab", title=title)
        except plans.PlanError as e:
            raise HTTPException(status.HTTP_409_CONFLICT, str(e)) from e
        await db.commit()
        out.plan = await plan_out(db, plan)
    else:
        await db.commit()
    return out


class RebuildOut(BaseModel):
    removed: list[str]
    added: list[str]


@router.post("/api/vocab/genres/rebuild")
async def rebuild_genres(db: DbSession, auth: CurrentAuth, apply: bool = False) -> RebuildOut:
    """The genre list made again from the library, stations and mixes: genres nothing uses go,
    every genre on a track is added. Without `apply`, only what would change."""
    removed, added = await vocab.rebuild_genres(db, auth[0].id, apply=apply)
    if apply:
        await db.commit()
    return RebuildOut(removed=removed, added=added)


@router.delete("/api/vocab/{term_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_term(term_id: int, db: DbSession, auth: CurrentAuth) -> None:
    """Removes it from the list and from every station and mix using it."""
    await db.delete(await _term(db, auth[0].id, term_id))
    await db.commit()


# --- stations --------------------------------------------------------------------------------


class StationIn(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    stream_url: Url
    homepage: str | None = Field(default=None, max_length=2000)
    image_url: str | None = Field(default=None, max_length=2000)
    country_code: str | None = Field(default=None, max_length=2)
    language: str | None = Field(default=None, max_length=60)
    latitude: float | None = Field(default=None, ge=-90, le=90)
    longitude: float | None = Field(default=None, ge=-180, le=180)
    bitrate: int | None = Field(default=None, ge=0, le=10_000)
    codec: str | None = Field(default=None, max_length=20)
    description: str | None = Field(default=None, max_length=5000)
    favourite: bool = False
    genres: list[str] = Field(default_factory=list, max_length=20)
    mood: str | None = Field(default=None, max_length=100)
    style: str | None = Field(default=None, max_length=100)
    live_from: str | None = Field(default=None, description="HH:MM in time_zone")
    live_to: str | None = None
    always_live: bool = False
    time_zone: str | None = Field(default=None, description="IANA zone of the broadcast hours")
    radio_browser_uuid: str | None = Field(default=None, max_length=36)
    click_count: int | None = Field(default=None, ge=0)

    _urls = field_validator("homepage", "image_url")(_http_url)
    _texts = field_validator("name", "language", "codec", "description", "mood", "style")(_text)

    @field_validator("stream_url")
    @classmethod
    def _stream(cls, v: str) -> str:
        out = _http_url(v)
        if out is None:
            raise ValueError("Enter the stream address")
        return out

    @field_validator("country_code")
    @classmethod
    def _cc(cls, v: str | None) -> str | None:
        v = _text(v)
        if v is not None and not re.fullmatch(r"[A-Za-z]{2}", v):
            raise ValueError("Use a two-letter country code")
        return v.upper() if v else None

    @field_validator("live_from", "live_to")
    @classmethod
    def _hhmm(cls, v: str | None) -> str | None:
        v = _text(v)
        if v is not None and not HHMM.match(v):
            raise ValueError("Use 24-hour HH:MM, for example 07:30")
        return v

    @field_validator("time_zone")
    @classmethod
    def _tz(cls, v: str | None) -> str | None:
        v = _text(v)
        if v is not None and v not in _zones():
            raise ValueError("Unknown time zone")
        return v


class StationOut(StationIn):
    id: int
    tier: int | None = Field(description="Popularity 1 (least) to 5, from Radio Browser clicks")
    online: bool | None = Field(description="Inside its broadcast hours now; None without hours")
    now_playing: str | None
    created_at: datetime
    custom_image: bool = Field(
        default=False,
        description="Krill stores an image for it (GET .../image); shown instead of image_url",
    )


def is_online(s: RadioStation, now: datetime | None = None) -> bool | None:
    """Overnight windows wrap past midnight; equal ends mean all day."""
    if s.always_live:
        return True
    if not (s.live_from and s.live_to):
        return None
    tz = zoneinfo.ZoneInfo(s.time_zone or "UTC")
    t = (now or datetime.now(UTC)).astimezone(tz).strftime("%H:%M")
    a, b = s.live_from, s.live_to
    if a == b:
        return True
    return a <= t < b if a < b else (t >= a or t < b)


def tiers(stations: list[RadioStation]) -> dict[int, int]:
    """Percentile of each station's click count among those that have one, in fifths."""
    ranked = sorted(
        (s for s in stations if s.click_count is not None), key=lambda s: s.click_count or 0
    )
    n = len(ranked)
    return {s.id: min(5, int(i / n * 5) + 1) for i, s in enumerate(ranked)}


async def _station_out(db: DbSession, stations: list[RadioStation]) -> list[StationOut]:
    ids = [s.id for s in stations]
    genres = await vocab.genres_of(db, StationGenre, ids)
    names = await vocab.names(db, {i for s in stations for i in (s.mood_id, s.style_id) if i})
    all_user = (
        (await db.execute(select(RadioStation).where(RadioStation.user_id == stations[0].user_id)))
        .scalars()
        .all()
        if stations
        else []
    )
    tier = tiers(list(all_user))
    return [
        StationOut(
            id=s.id,
            name=s.name,
            stream_url=s.stream_url,
            homepage=s.homepage,
            image_url=s.image_url,
            country_code=s.country_code,
            language=s.language,
            latitude=s.latitude,
            longitude=s.longitude,
            bitrate=s.bitrate,
            codec=s.codec,
            description=s.description,
            favourite=s.favourite,
            genres=genres.get(s.id, []),
            mood=names.get(s.mood_id) if s.mood_id else None,
            style=names.get(s.style_id) if s.style_id else None,
            live_from=s.live_from,
            live_to=s.live_to,
            always_live=s.always_live,
            time_zone=s.time_zone,
            radio_browser_uuid=s.radio_browser_uuid,
            click_count=s.click_count,
            tier=tier.get(s.id),
            online=is_online(s),
            now_playing=s.now_playing,
            created_at=s.created_at,
            custom_image=images.find(s.id) is not None,
        )
        for s in stations
    ]


async def _station(db: DbSession, user_id: int, station_id: int) -> RadioStation:
    s = await db.get(RadioStation, station_id)
    if s is None or s.user_id != user_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such station.")
    return s


async def _save_station(db: DbSession, user_id: int, s: RadioStation, body: StationIn) -> None:
    data = body.model_dump(exclude={"genres", "mood", "style"})
    for k, v in data.items():
        setattr(s, k, v)
    s.mood_id = await vocab.one(db, user_id, "mood", body.mood)
    s.style_id = await vocab.one(db, user_id, "style", body.style)
    if s.id is None:
        db.add(s)
        await db.flush()
    await vocab.set_genres(db, user_id, StationGenre, s.id, body.genres)
    await db.commit()
    await db.refresh(s)


@router.get("/api/radio/stations")
async def list_stations(db: DbSession, auth: CurrentAuth) -> list[StationOut]:
    """Favourites first, then by name."""
    rows = await db.execute(
        select(RadioStation)
        .where(RadioStation.user_id == auth[0].id)
        .order_by(RadioStation.favourite.desc(), func.lower(RadioStation.name))
    )
    return await _station_out(db, list(rows.scalars()))


@router.post("/api/radio/stations", status_code=status.HTTP_201_CREATED)
async def add_station(body: StationIn, db: DbSession, auth: CurrentAuth) -> StationOut:
    s = RadioStation(user_id=auth[0].id)
    await _save_station(db, auth[0].id, s, body)
    return (await _station_out(db, [s]))[0]


@router.put("/api/radio/stations/{station_id}")
async def update_station(
    station_id: int, body: StationIn, db: DbSession, auth: CurrentAuth
) -> StationOut:
    s = await _station(db, auth[0].id, station_id)
    await _save_station(db, auth[0].id, s, body)
    return (await _station_out(db, [s]))[0]


@router.delete("/api/radio/stations/{station_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_station(station_id: int, db: DbSession, auth: CurrentAuth) -> None:
    await db.delete(await _station(db, auth[0].id, station_id))
    await db.commit()
    images.remove(station_id)


@router.get(
    "/api/radio/stations/{station_id}/image",
    response_class=FileResponse,
    responses={200: {"content": {"image/jpeg": {}, "image/png": {}}}},
)
async def station_image(station_id: int, db: DbSession, auth: CurrentAuth) -> FileResponse:
    """The image Krill stores for the station (see custom_image), or else a JPEG or PNG made of the
    one at its image address, whatever kind that is."""
    s = await _station(db, auth[0].id, station_id)
    path = images.find(station_id) or (await images.fetched(s.image_url) if s.image_url else None)
    if path is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "This station has no image Krill can show.")
    return FileResponse(path, headers={"Cache-Control": "private, no-cache"})


class StationImageIn(BaseModel):
    image_base64: str = Field(
        max_length=(plans.MAX_IMAGE_BYTES * 4) // 3 + 4, description="JPEG or PNG, at most 10 MB"
    )


@router.put("/api/radio/stations/{station_id}/image", status_code=status.HTTP_204_NO_CONTENT)
async def set_station_image(
    station_id: int, body: StationImageIn, db: DbSession, auth: CurrentAuth
) -> None:
    """Give the station an image of its own (JPEG or PNG), shown instead of its image address."""
    await _station(db, auth[0].id, station_id)
    data, mime = pictures.uploaded(body.image_base64)
    images.save(station_id, pictures.shrink(data, mime)[0])


@router.delete("/api/radio/stations/{station_id}/image", status_code=status.HTTP_204_NO_CONTENT)
async def delete_station_image(station_id: int, db: DbSession, auth: CurrentAuth) -> None:
    """Back to the image at the station's image address, if it has one."""
    await _station(db, auth[0].id, station_id)
    images.remove(station_id)


class StationPlay(BaseModel):
    url: str = Field(description="Relative URL of the stream relay; no Authorization header needed")
    cast_url: str = Field(
        description="The same for a Chromecast, addressed like a track's cast_url"
    )
    expires_at: datetime


@router.post("/api/radio/stations/{station_id}/play")
async def play_station(station_id: int, db: DbSession, auth: CurrentAuth) -> StationPlay:
    """A signed URL for the station's stream through the server (valid for six hours)."""
    s = await _station(db, auth[0].id, station_id)
    expires, sig = signing.make(auth[0].id, s.id, "radio")
    return StationPlay(
        url=f"/api/radio/stream/{s.id}?u={auth[0].id}&e={expires}&s={sig}",
        cast_url=await cast.link(db, "radio", auth[0].id, s.id),
        expires_at=datetime.fromtimestamp(expires, UTC),
    )


class NowPlaying(BaseModel):
    title: str | None


@router.get("/api/radio/stations/{station_id}/now-playing")
async def now_playing(station_id: int, db: DbSession, auth: CurrentAuth) -> NowPlaying:
    """The last title the station announced while it was playing through the relay."""
    s = await _station(db, auth[0].id, station_id)
    return NowPlaying(title=s.now_playing)


_PLAYLIST = ("mpegurl", "scpls", "x-pls")


MAX_PLAYLIST_BYTES = 65536


async def _from_playlist(r: httpx.Response) -> str | None:
    """The first stream address in a .pls or .m3u playlist (not HLS, which is not relayed)."""
    raw = b""
    try:
        async with asyncio.timeout(15):
            async for chunk in r.aiter_bytes():
                raw += chunk
                if len(raw) >= MAX_PLAYLIST_BYTES:  # one that never ends must not fill the memory
                    break
    except TimeoutError:
        pass  # what came so far may hold the address
    finally:
        await r.aclose()
    body = raw[:MAX_PLAYLIST_BYTES].decode("utf-8", "replace")
    if "#EXT-X-" in body:
        return None
    for line in body.splitlines():
        line = line.strip()
        if line.lower().startswith("file") and "=" in line:
            line = line.split("=", 1)[1].strip()
        if line.startswith(("http://", "https://")):
            return line
    return None


async def _save_title(station_id: int, title: str) -> None:
    # Its own session: the request's session is finished while the stream is still running.
    async with get_sessionmaker()() as db:
        await db.execute(
            update(RadioStation).where(RadioStation.id == station_id).values(now_playing=title)
        )
        await db.commit()


@cast.router.get("/radio/{station_id}")
@router.get("/api/radio/stream/{station_id}", include_in_schema=False)
async def relay(
    station_id: int,
    db: DbSession,
    u: Annotated[int, Query()],
    e: Annotated[int, Query()],
    s: Annotated[str, Query(max_length=64)],
) -> StreamingResponse:
    if not signing.check(u, station_id, e, s, "radio"):
        raise _DENIED
    station = await db.get(RadioStation, station_id)
    if station is None or station.user_id != u:
        raise _DENIED
    url = station.stream_url
    # shortcut: one upstream connection per listener, no per-user cap; add one if it is shared.
    http = net.client(httpx.Timeout(30.0, connect=10.0))
    try:
        r = await net.open_checked(http, url, {"Icy-MetaData": "1"})
        ctype = r.headers.get("content-type", "").lower()
        if r.status_code < 400 and any(p in ctype for p in _PLAYLIST):
            inner = await _from_playlist(r)
            if inner is None:
                raise HTTPException(
                    status.HTTP_502_BAD_GATEWAY, "This is an HLS or empty playlist, not a stream."
                )
            r = await net.open_checked(http, inner, {"Icy-MetaData": "1"})
    except net.BlockedUrl as err:
        await http.aclose()
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(err)) from None
    except httpx.HTTPError as err:
        await http.aclose()
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY, f"The station did not answer: {type(err).__name__}"
        ) from None
    except HTTPException:
        await http.aclose()
        raise
    if r.status_code >= 400:
        await r.aclose()
        await http.aclose()
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, f"The station answered {r.status_code}.")

    interval = r.headers.get("icy-metaint", "")
    metaint = int(interval) if interval.isdecimal() else 0
    stripper = IcyStripper(metaint) if metaint > 0 else None
    last: list[str | None] = [station.now_playing]

    async def body() -> AsyncIterator[bytes]:
        try:
            async for chunk in r.aiter_bytes():
                if stripper is None:
                    yield chunk
                    continue
                audio, titles = stripper.feed(chunk)
                if titles and titles[-1] != last[0]:
                    last[0] = titles[-1]
                    await _save_title(station_id, titles[-1])
                if audio:
                    yield audio
        finally:
            await r.aclose()
            await http.aclose()

    media = r.headers.get("content-type", "audio/mpeg").split(";")[0] or "audio/mpeg"
    headers = {"Cache-Control": "no-store", "X-Krill-Transcoded": "false"}
    if name := r.headers.get("icy-name"):
        headers["X-Krill-Station"] = name.encode("latin-1", "replace").decode("latin-1")[:200]
    return StreamingResponse(body(), media_type=media, headers=headers)


class BrowserStation(BaseModel):
    uuid: str
    name: str
    stream_url: str
    homepage: str | None
    image_url: str | None
    country_code: str | None
    language: str | None
    tags: list[str]
    latitude: float | None
    longitude: float | None
    bitrate: int | None
    codec: str | None
    click_count: int | None


def _num(row: dict[str, object], k: str) -> float | None:
    v = row.get(k)
    try:
        return float(v) if isinstance(v, (int, float, str)) and v != "" else None
    except ValueError:
        return None


def _or_none(v: object) -> str | None:
    return str(v).strip() or None if v not in (None, "") else None


@router.get("/api/radio/search")
async def search_radio_browser(
    auth: CurrentAuth,
    name: Annotated[str | None, Query(max_length=100)] = None,
    tag: Annotated[str | None, Query(max_length=100)] = None,
) -> list[BrowserStation]:
    """Search Radio Browser (radio-browser.info) by station name or tag, most popular first."""
    if not (name or tag):
        return []
    params: dict[str, str | int] = {
        "limit": 30,
        "hidebroken": "true",
        "order": "clickcount",
        "reverse": "true",
    }
    if name:
        params["name"] = name
    if tag:
        params["tag"] = tag
    base = get_settings().radio_browser_url.rstrip("/")
    try:
        async with net.client() as http:
            r = await http.get(f"{base}/json/stations/search", params=params)
            r.raise_for_status()
            rows = r.json()
    except (httpx.HTTPError, ValueError) as err:
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY, f"Radio Browser is not answering: {type(err).__name__}"
        ) from None
    out: list[BrowserStation] = []
    for row in rows if isinstance(rows, list) else []:
        url = _or_none(row.get("url_resolved")) or _or_none(row.get("url"))
        if not url or not row.get("stationuuid"):
            continue

        num = partial(_num, row)
        bitrate = num("bitrate")
        clicks = num("clickcount")
        out.append(
            BrowserStation(
                uuid=str(row["stationuuid"]),
                name=(_or_none(row.get("name")) or url)[:200],
                stream_url=url[:2000],
                homepage=_or_none(row.get("homepage")),
                image_url=_or_none(row.get("favicon")),
                country_code=(_or_none(row.get("countrycode")) or "")[:2].upper() or None,
                language=(_or_none(row.get("language")) or "")[:60] or None,
                tags=[t.strip() for t in str(row.get("tags") or "").split(",") if t.strip()][:10],
                latitude=num("geo_lat"),
                longitude=num("geo_long"),
                bitrate=int(bitrate) if bitrate else None,
                codec=(_or_none(row.get("codec")) or "")[:20] or None,
                click_count=int(clicks) if clicks is not None else None,
            )
        )
    return out


# --- mixes -----------------------------------------------------------------------------------


def detect_source(url: str) -> Source:
    host = (urlsplit(url).hostname or "").lower()
    if host == "soundcloud.com" or host.endswith(".soundcloud.com"):
        return "soundcloud"
    if host == "mixcloud.com" or host.endswith(".mixcloud.com"):
        return "mixcloud"
    if host in ("youtu.be",) or host == "youtube.com" or host.endswith(".youtube.com"):
        return "youtube"
    return "other"


class MixTrackIn(BaseModel):
    artist: str | None = Field(default=None, max_length=300)
    title: str | None = Field(default=None, max_length=300)
    at_seconds: int | None = Field(default=None, ge=0, le=7 * 24 * 3600)

    _t = field_validator("artist", "title")(_text)


class MixIn(BaseModel):
    url: Url
    title: str = Field(min_length=1, max_length=300)
    artist: str | None = Field(default=None, max_length=200)
    show: str | None = Field(default=None, max_length=200, description="Radio show or event")
    image_url: str | None = Field(default=None, max_length=2000)
    released: date | None = None
    description: str | None = Field(default=None, max_length=5000)
    favourite: bool = False
    genres: list[str] = Field(default_factory=list, max_length=20)
    mood: str | None = Field(default=None, max_length=100)
    style: str | None = Field(default=None, max_length=100)
    tracks: list[MixTrackIn] = Field(default_factory=list, max_length=500)

    _urls = field_validator("image_url")(_http_url)
    _texts = field_validator("title", "artist", "show", "description", "mood", "style")(_text)

    @field_validator("url")
    @classmethod
    def _url(cls, v: str) -> str:
        out = _http_url(v)
        if out is None:
            raise ValueError("Enter the mix's address")
        return out


class MixOut(MixIn):
    id: int
    source: Source
    created_at: datetime


async def mix_out(db: DbSession, mixes: list[Mix]) -> list[MixOut]:
    ids = [m.id for m in mixes]
    genres = await vocab.genres_of(db, MixGenre, ids)
    tracks: dict[int, list[MixTrackIn]] = {}
    if ids:
        for t in (
            await db.execute(
                select(MixTrack).where(MixTrack.mix_id.in_(ids)).order_by(MixTrack.position)
            )
        ).scalars():
            tracks.setdefault(t.mix_id, []).append(
                MixTrackIn(artist=t.artist, title=t.title, at_seconds=t.at_seconds)
            )
    names = await vocab.names(db, {i for m in mixes for i in (m.mood_id, m.style_id) if i})
    return [
        MixOut(
            id=m.id,
            url=m.url,
            source=m.source,  # type: ignore[arg-type]
            title=m.title,
            artist=m.artist,
            show=m.show,
            image_url=m.image_url,
            released=m.released,
            description=m.description,
            favourite=m.favourite,
            genres=genres.get(m.id, []),
            mood=names.get(m.mood_id) if m.mood_id else None,
            style=names.get(m.style_id) if m.style_id else None,
            tracks=tracks.get(m.id, []),
            created_at=m.created_at,
        )
        for m in mixes
    ]


async def _mix(db: DbSession, user_id: int, mix_id: int) -> Mix:
    m = await db.get(Mix, mix_id)
    if m is None or m.user_id != user_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such mix.")
    return m


async def save_mix(db: DbSession, user_id: int, m: Mix, body: MixIn) -> None:
    for k, v in body.model_dump(exclude={"genres", "mood", "style", "tracks"}).items():
        setattr(m, k, v)
    m.source = detect_source(body.url)
    m.mood_id = await vocab.one(db, user_id, "mood", body.mood)
    m.style_id = await vocab.one(db, user_id, "style", body.style)
    if m.id is None:
        db.add(m)
        await db.flush()
    await vocab.set_genres(db, user_id, MixGenre, m.id, body.genres)
    for old in (await db.execute(select(MixTrack).where(MixTrack.mix_id == m.id))).scalars():
        await db.delete(old)
    db.add_all(
        MixTrack(mix_id=m.id, position=i, artist=t.artist, title=t.title, at_seconds=t.at_seconds)
        for i, t in enumerate(body.tracks)
        if t.artist or t.title
    )
    await db.commit()
    await db.refresh(m)


@router.get("/api/mixes")
async def list_mixes(db: DbSession, auth: CurrentAuth) -> list[MixOut]:
    """Favourites first, then newest first."""
    rows = await db.execute(
        select(Mix)
        .where(Mix.user_id == auth[0].id)
        .order_by(Mix.favourite.desc(), Mix.created_at.desc(), Mix.id.desc())
    )
    return await mix_out(db, list(rows.scalars()))


@router.post("/api/mixes", status_code=status.HTTP_201_CREATED)
async def add_mix(body: MixIn, db: DbSession, auth: CurrentAuth) -> MixOut:
    m = Mix(user_id=auth[0].id)
    await save_mix(db, auth[0].id, m, body)
    return (await mix_out(db, [m]))[0]


@router.put("/api/mixes/{mix_id}")
async def update_mix(mix_id: int, body: MixIn, db: DbSession, auth: CurrentAuth) -> MixOut:
    m = await _mix(db, auth[0].id, mix_id)
    await save_mix(db, auth[0].id, m, body)
    return (await mix_out(db, [m]))[0]


@router.delete("/api/mixes/{mix_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_mix(mix_id: int, db: DbSession, auth: CurrentAuth) -> None:
    await db.delete(await _mix(db, auth[0].id, mix_id))
    await db.commit()


class MixLookupIn(BaseModel):
    url: Url


class MixLookup(BaseModel):
    url: str = Field(description="The mix's own address: a short share link followed, no tracking")
    source: Source
    title: str | None = None
    artist: str | None = None
    image_url: str | None = None
    description: str | None = None


OEMBED = {
    "soundcloud": "https://soundcloud.com/oembed",
    "mixcloud": "https://www.mixcloud.com/oembed/",
    "youtube": "https://www.youtube.com/oembed",
}


SHORT_LINK = "on.soundcloud.com"  # what SoundCloud's app shares


async def _own_address(http: httpx.AsyncClient, url: str) -> str:
    """A shared link as the mix's own address: SoundCloud's short links lead to it, and apps add
    tracking (utm_…, si) to theirs."""
    if urlsplit(url).hostname == SHORT_LINK:
        r = await http.get(url)
        to = r.headers.get("location", "")
        if to.startswith("https://") and detect_source(to) == "soundcloud":
            url = to
    u = httpx.URL(url)
    kept = [(k, v) for k, v in u.params.multi_items() if k != "si" and not k.startswith("utm_")]
    return str(u.copy_with(params=kept) if kept else u.copy_with(query=None))


@router.post("/api/mixes/lookup")
async def lookup_mix(body: MixLookupIn, auth: CurrentAuth) -> MixLookup:
    """Title, artist, artwork and description from the provider's official oEmbed endpoint
    (SoundCloud, Mixcloud, YouTube). Other sites return just the source."""
    url = _http_url(body.url)
    if url is None:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Enter the mix's address.")
    source = detect_source(url)
    if source == "other":
        return MixLookup(url=url, source=source)
    try:
        async with net.client() as http:
            url = await _own_address(http, url)
            r = await http.get(OEMBED[source], params={"format": "json", "url": url})
            r.raise_for_status()
            data = r.json()
    except (httpx.HTTPError, httpx.InvalidURL, ValueError):
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY, "Could not read the mix's details. Fill them in yourself."
        ) from None
    # Mixcloud names its artwork `image`; the others use oEmbed's `thumbnail_url`.
    image = _or_none(data.get("thumbnail_url")) or _or_none(data.get("image"))
    title, artist = _or_none(data.get("title")) or "", _or_none(data.get("author_name")) or ""
    return MixLookup(
        url=url,
        source=source,
        # SoundCloud's title ends with "by <account>".
        title=title.removesuffix(f" by {artist}")[:300] or None,
        artist=artist[:200] or None,
        image_url=image if image and image.startswith(("http://", "https://")) else None,
        description=(_or_none(data.get("description")) or "")[:5000] or None,
    )
