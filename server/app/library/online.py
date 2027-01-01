"""Things looked up online when someone opens them (PROJECT.md decisions 237 and 238): lyrics from
LRCLIB; an artist's biography from Wikipedia and similar artists from Deezer. Both are off until
the owner turns them on in Settings. Answers are kept in the database, never in the music files."""

import hashlib
import logging
import time
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app import settings_service
from app.auth.deps import CurrentAuth, DbSession
from app.library import musicbrainz, pictures
from app.library.grouping import VARIOUS, norm
from app.library.models import Artist, OnlineLookup, Track

log = logging.getLogger("krill.online")
router = APIRouter(tags=["playback"])

LYRICS = "online.lyrics"
ARTISTS = "online.artists"
LRCLIB = "https://lrclib.net/api/get"
WIKIDATA = "https://www.wikidata.org/w/api.php"
WIKIPEDIA = "https://en.wikipedia.org/w/api.php"
TIMEOUT = 10.0
FOUND = timedelta(days=90)
NOT_FOUND = timedelta(days=7)
MAX_SIMILAR = 20
NOT_ARTISTS = {norm(VARIOUS), norm("Unknown Artist")}

# When a service that said "too many requests" may be asked again, by kind.
_wait_until: dict[str, float] = {}


async def _cached(
    db: AsyncSession,
    kind: str,
    key: str,
    fetch: Callable[[httpx.AsyncClient], Awaitable[dict[str, Any] | None]],
) -> dict[str, Any] | None:
    """What `fetch` finds, or the kept answer while it is recent. A service that fails is asked
    again next time, and an old answer is better than none until then."""
    digest = hashlib.sha256(key.encode()).hexdigest()
    row = await db.get(OnlineLookup, (kind, digest))
    old = row.data if row else None
    now = datetime.now(UTC)
    if row and now - row.fetched_at < (FOUND if old else NOT_FOUND):
        return old
    if time.monotonic() < _wait_until.get(kind, 0):
        return old
    await db.commit()  # gives the connection back while the service answers
    try:
        async with httpx.AsyncClient(
            transport=musicbrainz.transport_factory(),
            headers={"User-Agent": musicbrainz.user_agent("https://krillfm.cc")},
            timeout=TIMEOUT,
        ) as http:
            data = await fetch(http)
    except (httpx.HTTPError, ValueError, KeyError, TypeError, AttributeError) as e:
        if isinstance(e, httpx.HTTPStatusError) and e.response.status_code == 429:
            after = e.response.headers.get("retry-after", "")
            _wait_until[kind] = time.monotonic() + (int(after) if after.isdigit() else 60)
        log.info("%s lookup failed: %s", kind, type(e).__name__)
        return old
    values = {"data": data, "fetched_at": now}
    await db.execute(
        insert(OnlineLookup)
        .values(kind=kind, key=digest, **values)
        .on_conflict_do_update(index_elements=["kind", "key"], set_=values)
    )
    await db.commit()
    return data


async def _json(http: httpx.AsyncClient, url: str, **params: str | int) -> dict[str, Any]:
    r = await http.get(url, params=params)
    r.raise_for_status()
    return r.json()


# --- lyrics -----------------------------------------------------------------------------------


async def lyrics(db: AsyncSession, t: Track) -> str | None:
    """LRC text with times when there are any, else the plain words."""
    title, artist, seconds = t.title, t.artist, round(t.duration or 0)
    if not title or not artist or not seconds or not await settings_service.get(db, LYRICS):
        return None

    async def fetch(http: httpx.AsyncClient) -> dict[str, Any] | None:
        params = {"track_name": title, "artist_name": artist, "duration": seconds}
        r = await http.get(LRCLIB, params=params)
        if r.status_code == 404:
            return None
        r.raise_for_status()
        found = r.json()
        text = found["syncedLyrics"] or found["plainLyrics"]
        return (
            {"text": "Instrumental" if found["instrumental"] else text}
            if text or found["instrumental"]
            else None
        )

    found = await _cached(db, "lyrics", f"{norm(artist)}\x1f{norm(title)}\x1f{seconds}", fetch)
    return found["text"] if found else None


# --- artists ----------------------------------------------------------------------------------


async def _biography(http: httpx.AsyncClient, name: str, mbid: str | None) -> dict[str, str] | None:
    """The start of the artist's English Wikipedia article, found through Wikidata: by the
    MusicBrainz ID in the tags, else the best match of exactly that name that has such an ID.
    shortcut: two artists of one name without IDs in the tags both get the better known one's."""
    found = await _json(
        http,
        WIKIDATA,
        action="query",
        generator="search",
        gsrsearch=f"haswbstatement:P434={mbid}" if mbid else f"{name} haswbstatement:P434",
        gsrlimit=10,
        prop="entityterms",
        wbetterms="label|alias",
        wbetlanguage="en",
        format="json",
    )
    pages = sorted(
        (found.get("query") or {}).get("pages", {}).values(), key=lambda p: p.get("index", 0)
    )

    def called(p: dict[str, Any], what: str) -> bool:
        return norm(name) in map(norm, (p.get("entityterms") or {}).get(what) or [])

    page = (
        next(iter(pages), None)
        if mbid
        else next((p for what in ("label", "alias") for p in pages if called(p, what)), None)
    )
    if page is None:
        return None
    item = page["title"]
    entity = await _json(
        http,
        WIKIDATA,
        action="wbgetentities",
        ids=item,
        props="sitelinks",
        sitefilter="enwiki",
        format="json",
    )
    title = entity["entities"][item].get("sitelinks", {}).get("enwiki", {}).get("title")
    if not title:
        return None
    article = await _json(
        http,
        WIKIPEDIA,
        action="query",
        prop="extracts|info",
        inprop="url",
        exintro=1,
        explaintext=1,
        redirects=1,
        titles=title,
        format="json",
        formatversion=2,
    )
    page = article["query"]["pages"][0]
    text = (page.get("extract") or "").strip()
    return {"text": text, "url": page["fullurl"]} if text else None


async def _similar(http: httpx.AsyncClient, name: str) -> list[str]:
    await pictures.deezer_limiter.wait()
    found = await _json(http, f"{pictures.DEEZER}/search/artist", q=name, limit=10)
    same = [a for a in found["data"] if norm(a["name"]) == norm(name)]
    if not same:
        return []
    await pictures.deezer_limiter.wait()
    related = await _json(
        http, f"{pictures.DEEZER}/artist/{int(same[0]['id'])}/related", limit=MAX_SIMILAR
    )
    return [a["name"] for a in related["data"]]


class Biography(BaseModel):
    text: str
    url: str


class SimilarArtist(BaseModel):
    name: str
    artist_id: int | None  # when the library has them


class ArtistAbout(BaseModel):
    biography: Biography | None
    similar: list[SimilarArtist]


@router.get("/api/artists/{artist_id}/about")
async def artist_about(artist_id: int, _: CurrentAuth, db: DbSession) -> ArtistAbout:
    """The artist's biography (Wikipedia) and similar artists (Deezer), those in the library
    first. Empty while the owner has this turned off."""
    artist = await db.get(Artist, artist_id)
    if artist is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such artist")
    name = artist.name
    if artist.name_key in NOT_ARTISTS or not await settings_service.get(db, ARTISTS):
        return ArtistAbout(biography=None, similar=[])
    mbid = await pictures.artist_mbid(db, artist_id)

    async def biography(http: httpx.AsyncClient) -> dict[str, Any] | None:
        return await _biography(http, name, mbid)

    async def similar(http: httpx.AsyncClient) -> dict[str, Any] | None:
        names = await _similar(http, name)
        return {"names": names} if names else None

    # One after the other: they share the session.
    bio = await _cached(db, "biography", mbid or norm(name), biography)
    alike = await _cached(db, "similar", norm(name), similar)
    names: list[str] = alike["names"] if alike else []
    rows = await db.execute(
        select(Artist.name_key, Artist.id).where(Artist.name_key.in_([norm(n) for n in names]))
    )
    here = {key: id_ for key, id_ in rows}
    out = [SimilarArtist(name=n, artist_id=here.get(norm(n))) for n in names]
    return ArtistAbout(
        biography=Biography(**bio) if bio else None,
        similar=sorted(out, key=lambda a: a.artist_id is None),
    )
