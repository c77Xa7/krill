"""New releases (PROJECT.md decision 128): albums released within a month either side of today.

A `new_releases` job asks three free sources, none of which needs a key:

- Deezer: each library artist's albums (exact name), and Deezer's editorial new releases.
- Apple (the iTunes Search API): each library artist's albums. iTunes allows about 20 requests a
  minute, so each refresh asks about the next APPLE_PER_REFRESH artists, round the library.
- MusicBrainz (when it is on and has a contact): release groups first released in the window, by
  the library's artists (their MusicBrainz IDs or names) and up to MB_GLOBAL_PAGES pages of all.

Results are merged on the artist and the title without edition words, so one release found by
several sources is one row that links to each. Rows outside the window are dropped on refresh.
"""

import asyncio
import calendar
import re
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, date, datetime
from typing import Annotated, Any, Literal

import httpx
from fastapi import APIRouter, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import Select, delete, func, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app import settings_service
from app.auth.deps import CurrentAuth, DbSession
from app.db import get_sessionmaker
from app.jobs import queue
from app.jobs.context import JobContext
from app.library import musicbrainz, pictures
from app.library.grouping import norm
from app.library.models import Album, Artist, NewRelease, Track
from app.library.schemas import JobOut
from app.models import Job

router = APIRouter(prefix="/api/releases", tags=["releases"])

DEEZER = pictures.DEEZER
ITUNES = "https://itunes.apple.com/search"
MAX_ARTISTS = 2000  # library artists asked about, most tracks first
APPLE_PER_REFRESH = 200  # about ten minutes at iTunes' rate
MB_CHUNK = 25  # library artists per MusicBrainz query
MB_GLOBAL_PAGES = 20  # of 100 release groups: MusicBrainz has thousands a month
apple_limiter = musicbrainz.RateLimiter(3.0)
PRIORITY = {"deezer": 0, "apple": 1, "musicbrainz": 2}  # whose cover, genre, label and so on win
KINDS = ("album", "ep", "single", "compilation")
_ERRORS = (httpx.HTTPError, musicbrainz.MusicBrainzError, ValueError, KeyError, TypeError)


def add_months(d: date, n: int) -> date:
    m = d.month - 1 + n
    y, m = d.year + m // 12, m % 12 + 1
    return d.replace(year=y, month=m, day=min(d.day, calendar.monthrange(y, m)[1]))


def window(today: date | None = None) -> tuple[date, date]:
    today = today or date.today()
    return add_months(today, -1), add_months(today, 1)


_EDITION = re.compile(
    r"\s*[(\[][^)\]]*\b(deluxe|remaster(ed)?|edition|expanded|anniversary|bonus|explicit|clean"
    r"|version)\b[^)\]]*[)\]]",
    re.IGNORECASE,
)
_SUFFIX = re.compile(r"\s+-\s+(single|ep)$", re.IGNORECASE)


def clean_title(title: str) -> str:
    """The title without Apple's " - Single" and without edition words in brackets."""
    return _SUFFIX.sub("", _EDITION.sub("", title)).strip() or title.strip()


def release_key(artist: str, title: str) -> str:
    return f"{norm(artist)}\x1f{norm(clean_title(title))}"


def _date(value: Any) -> date | None:
    """A full YYYY-MM-DD date (MusicBrainz often has only a year: not good enough here)."""
    try:
        return date.fromisoformat(str(value or "")[:10])
    except ValueError:
        return None


@dataclass
class Found:
    title: str
    artist: str
    released: date
    source: str
    url: str
    kind: str | None = None
    genre: str | None = None
    label: str | None = None
    tracks: int | None = None
    cover: str | None = None


def merge(found: Iterable[Found], kept: Iterable[NewRelease] = ()) -> dict[str, dict[str, Any]]:
    """Rows to store, one per release: each field from the best source that has it, the
    earliest date, and a link to every source. Rows kept from earlier refreshes rank last."""
    groups: dict[str, list[tuple[int, dict[str, Any]]]] = {}
    for f in found:
        rec = {**f.__dict__, "title": _SUFFIX.sub("", f.title).strip() or f.title,
               "sources": [{"source": f.source, "url": f.url}]}  # fmt: skip
        groups.setdefault(release_key(f.artist, f.title), []).append((PRIORITY[f.source], rec))
    for r in kept:
        rec = {"title": r.title, "artist": r.artist, "released": r.release_date, "kind": r.kind,
               "genre": r.genre, "label": r.label, "tracks": r.track_count, "cover": r.cover_url,
               "sources": r.sources}  # fmt: skip
        groups.setdefault(r.key, []).append((9, rec))
    out: dict[str, dict[str, Any]] = {}
    for key, recs in groups.items():
        recs.sort(key=lambda x: x[0])
        best = recs[0][1]

        def pick(field: str, recs: list[tuple[int, dict[str, Any]]] = recs) -> Any:
            return next((r[field] for _, r in recs if r.get(field)), None)

        sources: dict[str, dict[str, str]] = {}
        for _, r in reversed(recs):  # the better source's link wins
            for s in r["sources"]:
                sources[s["source"]] = s
        out[key] = {
            "key": key,
            "title": best["title"],
            "artist": best["artist"],
            "artist_key": norm(best["artist"]),
            "release_date": min(r["released"] for _, r in recs),
            "kind": pick("kind"),
            "genre": pick("genre"),
            "label": pick("label"),
            "track_count": pick("tracks"),
            "cover_url": pick("cover"),
            "sources": sorted(sources.values(), key=lambda s: PRIORITY.get(s["source"], 9)),
        }
    return out


# --- sources ------------------------------------------------------------------------------


async def _json(http: httpx.AsyncClient, url: str, **params: Any) -> Any:
    r = await http.get(url, params=params)
    if r.status_code in (403, 429):
        raise Busy
    r.raise_for_status()
    return r.json()


class Busy(Exception):
    """The source asked Krill to slow down: stop asking it for this refresh."""


async def deezer_album(http: httpx.AsyncClient, album_id: int) -> Found | None:
    await pictures.deezer_limiter.wait()
    a = await _json(http, f"{DEEZER}/album/{album_id}")
    released = _date(a.get("release_date"))
    if "error" in a or released is None:
        return None
    genres = (a.get("genres") or {}).get("data") or []
    kind = {"compile": "compilation"}.get(a.get("record_type"), a.get("record_type"))
    return Found(
        title=a["title"],
        artist=(a.get("artist") or {}).get("name") or "",
        released=released,
        source="deezer",
        url=a.get("link") or f"https://www.deezer.com/album/{album_id}",
        kind=kind if kind in KINDS else None,
        genre=genres[0]["name"] if genres else None,
        label=a.get("label") or None,
        tracks=a.get("nb_tracks") or None,
        cover=a.get("cover_big") or None,
    )


async def deezer_artist(http: httpx.AsyncClient, name: str, lo: date, hi: date) -> list[Found]:
    await pictures.deezer_limiter.wait()
    hits = (await _json(http, f"{DEEZER}/search/artist", q=name, limit=5)).get("data") or []
    hit = next((h for h in hits if norm(h.get("name")) == norm(name)), None)
    if hit is None:
        return []
    await pictures.deezer_limiter.wait()
    albums = (await _json(http, f"{DEEZER}/artist/{hit['id']}/albums", limit=100)).get("data")
    out = []
    for a in albums or []:
        d = _date(a.get("release_date"))
        if d and lo <= d <= hi and (f := await deezer_album(http, a["id"])):
            out.append(f)
    return out


async def deezer_editorial(http: httpx.AsyncClient, lo: date, hi: date) -> list[Found]:
    await pictures.deezer_limiter.wait()
    albums = (await _json(http, f"{DEEZER}/editorial/0/releases", limit=100)).get("data") or []
    out = []
    for a in albums:
        f = await deezer_album(http, a["id"])
        if f and lo <= f.released <= hi:
            out.append(f)
    return out


def _apple_label(copyright: str | None) -> str | None:
    """ "℗ 2026 Warp Records" is the best Apple has for a label."""
    label = re.sub(r"^\W*(\(?[pc]\)?)?\W*(\d{4}\W+)?", "", copyright or "", flags=re.I).strip()
    return label or None


async def apple_artist(http: httpx.AsyncClient, name: str, lo: date, hi: date) -> list[Found]:
    await apple_limiter.wait()
    data = await _json(http, ITUNES, term=name, entity="album", attribute="artistTerm", limit=200)
    out = []
    for it in data.get("results") or []:
        d = _date(it.get("releaseDate"))
        if not d or not lo <= d <= hi or norm(it.get("artistName")) != norm(name):
            continue
        title = it.get("collectionName") or ""
        kind = m.group(1).lower() if (m := _SUFFIX.search(title)) else "album"
        art = it.get("artworkUrl100") or ""
        out.append(
            Found(
                title=title,
                artist=it["artistName"],
                released=d,
                source="apple",
                url=(it.get("collectionViewUrl") or "").split("?")[0],
                kind=kind,
                genre=it.get("primaryGenreName") or None,
                label=_apple_label(it.get("copyright")),
                tracks=it.get("trackCount") or None,
                cover=art.replace("100x100", "600x600") if "100x100" in art else None,
            )
        )
    return out


def _mb_found(g: dict[str, Any]) -> Found | None:
    released = _date(g.get("first-release-date"))
    if released is None:
        return None
    artist, _ = musicbrainz.credit(g.get("artist-credit") or [])
    kind = (g.get("primary-type") or "").lower()
    if "Compilation" in (g.get("secondary-types") or []):
        kind = "compilation"
    tags = sorted(g.get("tags") or [], key=lambda t: -int(t.get("count") or 0))
    return Found(
        title=g.get("title") or "",
        artist=artist,
        released=released,
        source="musicbrainz",
        url=f"https://musicbrainz.org/release-group/{g['id']}",
        kind=kind if kind in KINDS else None,
        genre=tags[0]["name"].title() if tags else None,
        cover=f"https://coverartarchive.org/release-group/{g['id']}/front-250",
    )


async def mb_search(
    mb: musicbrainz.Client, query: str, lo: date, hi: date, pages: int = 5
) -> list[Found]:
    q = f"({query}) AND firstreleasedate:[{lo.isoformat()} TO {hi.isoformat()}]"
    out: list[Found] = []
    offset = 0
    for _ in range(pages):
        data = await mb.get("release-group", query=q, limit=100, offset=offset)
        groups = data.get("release-groups") or []
        out += [f for g in groups if (f := _mb_found(g)) and lo <= f.released <= hi]
        offset += len(groups)
        if not groups or offset >= int(data.get("count") or 0):
            break
    return out


def _mb_artist(name: str, mbid: str | None) -> str:
    lucene = musicbrainz._lucene  # pyright: ignore[reportPrivateUsage]
    return f'arid:"{lucene(mbid)}"' if mbid else f'artist:"{lucene(name)}"'


# --- the job ------------------------------------------------------------------------------


async def library_artists(db: AsyncSession) -> list[tuple[str, str | None]]:
    """(name, MusicBrainz ID) of the library's album artists, most tracks first."""
    rows = (
        await db.execute(
            select(Artist.name, func.sum(Album.track_count).label("n"))
            .join(Album, Album.album_artist_id == Artist.id)
            .group_by(Artist.id)
            .order_by(func.sum(Album.track_count).desc(), Artist.name)
        )
    ).all()
    ids = dict(
        (
            await db.execute(
                select(Track.album_artist, func.min(Track.mb_album_artist_id))
                .where(Track.mb_album_artist_id.is_not(None), Track.album_artist.is_not(None))
                .group_by(Track.album_artist)
            )
        ).all()
    )
    by_key = {norm(k): v for k, v in ids.items() if k}
    names = [n for n, _ in rows if norm(n) not in pictures.NOT_ARTISTS][:MAX_ARTISTS]
    return [(n, by_key.get(norm(n))) for n in names]


async def refresh_job(ctx: JobContext) -> dict[str, Any]:
    lo, hi = window()
    sm = get_sessionmaker()
    async with sm() as db:
        contact = str(await settings_service.get(db, "musicbrainz.contact") or "")
        mb_on = bool(await settings_service.get(db, "musicbrainz.enabled"))
        start = int(await settings_service.get(db, "new_releases.apple_offset") or 0)
        artists = await library_artists(db)
    notes: list[str] = []
    counts = {"deezer": 0, "apple": 0, "musicbrainz": 0}
    done = {"deezer": 0, "apple": 0, "musicbrainz": 0}
    start = start % len(artists) if artists else 0
    apple_names = [n for n, _ in artists[start:] + artists[:start]][:APPLE_PER_REFRESH]

    async def report() -> None:
        await ctx.progress({"done": done["deezer"], "total": len(artists), **counts})

    async def each(source: str, names: Iterable[str], fetch: Any) -> list[Found]:
        out: list[Found] = []
        for name in names:
            await ctx.check_cancelled()
            try:
                out += await fetch(http, name, lo, hi)
            except Busy:
                notes.append(
                    f"{source.title()} asked Krill to slow down; the next refresh goes on."
                )
                break
            except _ERRORS:
                pass  # one artist failing never stops the rest
            done[source] += 1
            counts[source] = len(out)
            if done[source] % 20 == 0:
                await report()
        return out

    async def deezer() -> list[Found]:
        out = await each("deezer", [n for n, _ in artists], deezer_artist)
        try:
            out += await deezer_editorial(http, lo, hi)
        except (Busy, *_ERRORS):
            pass
        return out

    async def apple() -> list[Found]:
        return await each("apple", apple_names, apple_artist)

    async def mb() -> list[Found]:
        if not (mb_on and contact):
            notes.append(
                "Turn on MusicBrainz and add a contact in Settings to include its releases."
            )
            return []
        out: list[Found] = []
        async with musicbrainz.Client(contact) as client:
            try:
                for i in range(0, len(artists), MB_CHUNK):
                    await ctx.check_cancelled()
                    chunk = artists[i : i + MB_CHUNK]
                    out += await mb_search(
                        client, " OR ".join(_mb_artist(n, m) for n, m in chunk), lo, hi
                    )
                    done["musicbrainz"] = i + len(chunk)
                    counts["musicbrainz"] = len(out)
                q = "status:official AND (primarytype:album OR primarytype:ep)"
                out += await mb_search(client, q, lo, hi, MB_GLOBAL_PAGES)
            except musicbrainz.MusicBrainzError as e:
                notes.append(str(e))
        return out

    http = httpx.AsyncClient(
        transport=musicbrainz.transport_factory(),
        headers={"User-Agent": musicbrainz.user_agent(contact or "no contact given")},
        timeout=musicbrainz.TIMEOUT,
        follow_redirects=True,
    )
    try:
        results = await asyncio.gather(deezer(), apple(), mb())
    finally:
        await http.aclose()
    found = [f for r in results for f in r]
    async with sm() as db:
        total = await store(db, found, lo, hi)
        await settings_service.set_value(db, "new_releases.apple_offset", start + len(apple_names))
        await settings_service.set_value(
            db,
            "new_releases.last",
            {"at": datetime.now(UTC).isoformat(), "notes": notes, **counts},
        )
        await db.commit()
    return {"releases": total, "notes": notes, **counts}


async def store(db: AsyncSession, found: list[Found], lo: date, hi: date) -> int:
    """Merge what was found into the stored releases, dropping those outside the window."""
    kept = (
        await db.execute(select(NewRelease).where(NewRelease.release_date.between(lo, hi)))
    ).scalars()
    rows = list(merge(found, kept).values())
    await db.execute(delete(NewRelease))
    for i in range(0, len(rows), 1000):
        await db.execute(insert(NewRelease).values(rows[i : i + 1000]))
    return len(rows)


# --- the API ------------------------------------------------------------------------------


class ReleaseSource(BaseModel):
    source: str
    url: str


class ReleaseOut(BaseModel):
    id: int
    title: str
    artist: str
    release_date: date
    kind: str | None
    genre: str | None
    label: str | None
    track_count: int | None
    cover_url: str | None
    sources: list[ReleaseSource]
    in_library: bool = Field(description="The artist is in the library")


class ReleasePage(BaseModel):
    items: list[ReleaseOut]
    total: int
    next_offset: int | None


class ReleasesInfo(BaseModel):
    start: date
    end: date
    total: int
    refreshed_at: datetime | None
    notes: list[str]
    genres: list[str]
    refreshing: bool


def _in_library() -> Any:
    return NewRelease.artist_key.in_(select(Artist.name_key))


def _filtered(
    stmt: Select[Any],
    q: str | None,
    in_library: bool,
    genre: str | None,
    label: str | None,
    kind: str | None,
    source: str | None,
    start: date | None,
    end: date | None,
) -> Select[Any]:
    lo, hi = window()
    stmt = stmt.where(NewRelease.release_date.between(max(lo, start or lo), min(hi, end or hi)))
    if q:
        like = f"%{q}%"
        stmt = stmt.where(
            or_(
                NewRelease.title.ilike(like),
                NewRelease.artist.ilike(like),
                NewRelease.label.ilike(like),
            )
        )
    if in_library:
        stmt = stmt.where(_in_library())
    if genre:
        stmt = stmt.where(func.lower(NewRelease.genre) == genre.lower())
    if label:
        stmt = stmt.where(NewRelease.label.ilike(f"%{label}%"))
    if kind:
        stmt = stmt.where(NewRelease.kind == kind)
    if source:
        stmt = stmt.where(NewRelease.sources.contains([{"source": source}]))
    return stmt


async def _running(db: AsyncSession) -> Job | None:
    return (
        await db.execute(
            select(Job)
            .where(Job.type == "new_releases", Job.status.in_(("queued", "running")))
            .order_by(Job.id.desc())
            .limit(1)
        )
    ).scalar_one_or_none()


@router.get("/info")
async def releases_info(auth: CurrentAuth, db: DbSession) -> ReleasesInfo:
    lo, hi = window()
    in_window = NewRelease.release_date.between(lo, hi)
    total = await db.scalar(select(func.count()).select_from(NewRelease).where(in_window)) or 0
    genres = (
        await db.execute(
            select(NewRelease.genre)
            .where(in_window, NewRelease.genre.is_not(None))
            .group_by(NewRelease.genre)
            .order_by(NewRelease.genre)
        )
    ).scalars()
    last = await settings_service.get(db, "new_releases.last") or {}
    return ReleasesInfo(
        start=lo,
        end=hi,
        total=total,
        refreshed_at=last.get("at"),
        notes=last.get("notes") or [],
        genres=[g for g in genres if g],
        refreshing=await _running(db) is not None,
    )


@router.get("")
async def list_releases(
    auth: CurrentAuth,
    db: DbSession,
    q: Annotated[str | None, Query(max_length=200)] = None,
    in_library: bool = False,
    genre: Annotated[str | None, Query(max_length=200)] = None,
    label: Annotated[str | None, Query(max_length=200)] = None,
    kind: Literal["album", "ep", "single", "compilation"] | None = None,
    source: Literal["deezer", "apple", "musicbrainz"] | None = None,
    start: date | None = None,
    end: date | None = None,
    sort: Literal["date", "artist", "title"] = "date",
    desc: bool = True,
    offset: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int, Query(ge=1, le=200)] = 60,
) -> ReleasePage:
    """Stored new releases in the window, filtered. Refresh them with POST /api/releases/refresh."""
    args = (q, in_library, genre, label, kind, source, start, end)
    total = await db.scalar(_filtered(select(func.count()).select_from(NewRelease), *args)) or 0
    col = {"date": NewRelease.release_date, "artist": NewRelease.artist_key,
           "title": func.lower(NewRelease.title)}[sort]  # fmt: skip
    rows = (
        await db.execute(
            _filtered(select(NewRelease, _in_library().label("in_library")), *args)
            .order_by(col.desc() if desc else col, NewRelease.artist_key, NewRelease.id)
            .offset(offset)
            .limit(limit)
        )
    ).all()
    items = [
        ReleaseOut.model_validate({**row[0].__dict__, "in_library": row._mapping["in_library"]})
        for row in rows
    ]
    return ReleasePage(
        items=items,
        total=total,
        next_offset=offset + len(items) if offset + len(items) < total else None,
    )


@router.post("/refresh", status_code=status.HTTP_202_ACCEPTED)
async def refresh_releases(auth: CurrentAuth, db: DbSession) -> JobOut:
    """Look new releases up again, as a job (one at a time)."""
    job = await _running(db) or await queue.enqueue(
        db, "new_releases", {}, user_id=auth[0].id, max_attempts=1
    )
    await db.commit()
    return JobOut.model_validate(job, from_attributes=True)
