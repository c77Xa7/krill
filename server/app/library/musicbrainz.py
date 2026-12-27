"""MusicBrainz suggestions (T4.6): look up an album's release and turn it into a change plan.

Lookups run as a `musicbrainz_lookup` job, never in a request. Requests to MusicBrainz are
limited to one per second for the whole process and carry the User-Agent MusicBrainz asks for,
`Krill/<version> ( <contact> )`, with the contact from Settings. The result is always a plan for
the user to review: nothing is applied automatically.

Finding the release: the album's release ID; else a track's recording ID (its releases with the
same track count); else a search by album artist, album title and track count.

Pairing tracks with the release: by disc and track number; a track without one uses the number its
file name starts with; when that leaves tracks unpaired and the counts agree, in album order.
"""

import asyncio
import re
import time
from collections.abc import Callable
from pathlib import PurePosixPath
from typing import Any

import httpx
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app import __version__, settings_service
from app.db import get_sessionmaker
from app.jobs.context import JobContext, JobFailed
from app.library import cover, plans, writer
from app.library.models import Album, Track

API = "https://musicbrainz.org/ws/2"
COVER_ART = "https://coverartarchive.org"
MIN_INTERVAL = 1.0  # seconds between MusicBrainz requests (their rate limit)
MIN_SCORE = 90  # search results below this are not trusted
TIMEOUT = 20.0
# MusicBrainz answers 503 ("server is currently busy") at random to half or more of all requests
# when it is loaded, whoever asks, with Retry-After: 1. Each try has the same chance, so waiting
# longer between tries does not help: ask again at the pace it names, often enough to get through.
ATTEMPTS = 25
# When it is overloaded a connection can also hang with no answer at all; a new one often works.
SILENT_TRIES = 3
COVER_TIMEOUT = 40.0  # the Cover Art Archive often takes longer than MusicBrainz to answer
COVER_TRIES = 2
RETRY_WAIT = 1.0  # seconds, never below the server's Retry-After


class MusicBrainzError(Exception):
    """A lookup that failed; the message is shown to the user."""


class NotFound(MusicBrainzError):
    pass


class RateLimiter:
    """At most one request per `interval` seconds across every caller in this process."""

    def __init__(self, interval: float) -> None:
        self.interval = interval
        self._lock = asyncio.Lock()
        self._last = -1e9

    async def wait(self) -> None:
        async with self._lock:
            delay = self._last + self.interval - time.monotonic()
            if delay > 0:
                await asyncio.sleep(delay)
            self._last = time.monotonic()


limiter = RateLimiter(MIN_INTERVAL)
# Tests swap in an httpx.MockTransport; production uses the network.
transport_factory: Callable[[], httpx.AsyncBaseTransport | None] = lambda: None  # noqa: E731


def _retry_wait(r: httpx.Response) -> float:
    try:
        after = float(r.headers.get("retry-after") or 0)
    except ValueError:
        after = 0.0
    return max(RETRY_WAIT, min(after, 30.0))


def user_agent(contact: str) -> str:
    return f"Krill/{__version__} ( {contact} )"


class Client:
    def __init__(self, contact: str) -> None:
        if not contact:
            raise MusicBrainzError(
                "Add a contact email or URL in Settings first; MusicBrainz asks every app for one."
            )
        self.http = httpx.AsyncClient(
            transport=transport_factory(),
            headers={"User-Agent": user_agent(contact), "Accept": "application/json"},
            timeout=TIMEOUT,
            follow_redirects=True,
        )

    async def __aenter__(self) -> "Client":
        return self

    async def __aexit__(self, *_: object) -> None:
        await self.http.aclose()

    async def get(self, path: str, **params: str | int) -> dict[str, Any]:
        silent = 0
        for attempt in range(ATTEMPTS):
            await limiter.wait()
            try:
                r = await self.http.get(f"{API}/{path}", params={**params, "fmt": "json"})
            except httpx.TransportError as e:
                silent += 1
                if silent < SILENT_TRIES:
                    continue
                raise MusicBrainzError(
                    "MusicBrainz is not answering at the moment; try again in a few minutes."
                    f" ({type(e).__name__})"
                ) from e
            except httpx.HTTPError as e:
                raise MusicBrainzError(f"MusicBrainz could not be reached ({e}).") from e
            if r.status_code == 503:
                if attempt < ATTEMPTS - 1:
                    await asyncio.sleep(_retry_wait(r))
                continue
            if r.status_code == 404:
                raise NotFound("MusicBrainz does not know that ID.")
            if r.status_code != 200:
                raise MusicBrainzError(f"MusicBrainz answered {r.status_code}.")
            return r.json()
        raise MusicBrainzError("MusicBrainz is busy at the moment; try again in a minute.")

    async def release(self, mbid: str) -> dict[str, Any]:
        return await self.get(
            f"release/{mbid}",
            inc="recordings+artist-credits+release-groups+media+labels+genres+isrcs",
        )

    async def recording_releases(self, mbid: str) -> list[dict[str, Any]]:
        data = await self.get(f"recording/{mbid}", inc="releases+media")
        return list(data.get("releases") or [])

    async def search_releases(self, artist: str, album: str, tracks: int) -> list[dict[str, Any]]:
        q = f'release:"{_lucene(album)}" AND artist:"{_lucene(artist)}" AND tracks:{tracks}'
        data = await self.get("release", query=q, limit=5)
        return list(data.get("releases") or [])

    async def search_candidates(
        self, artist: str, album: str, limit: int = 10
    ) -> list[dict[str, Any]]:
        """Releases matching an album title and artist, best first (for the user to choose)."""
        q = f'release:"{_lucene(album)}"'
        if artist:
            q += f' AND artist:"{_lucene(artist)}"'
        data = await self.get("release", query=q, limit=limit)
        return list(data.get("releases") or [])

    async def search_recordings(
        self, mbid: str | None, artist: str, title: str
    ) -> list[dict[str, Any]]:
        if mbid:
            inc = "releases+artist-credits+genres"
            return [await self.get(f"recording/{mbid}", inc=inc)]
        q = f'recording:"{_lucene(title)}" AND artist:"{_lucene(artist)}"'
        data = await self.get("recording", query=q, limit=10)
        return list(data.get("recordings") or [])

    async def front_cover(self, release_id: str, group_id: str | None = None) -> bytes | None:
        """The release's front cover (500 px) from the Cover Art Archive, or None. Many editions
        have no picture of their own: with `group_id`, then the one its release group shows."""
        data = await self._cover(f"release/{release_id}")
        if data is None and group_id:
            data = await self._cover(f"release-group/{group_id}")
        return data

    async def _cover(self, path: str) -> bytes | None:
        for _ in range(COVER_TRIES):
            try:
                r = await self.http.get(f"{COVER_ART}/{path}/front-500", timeout=COVER_TIMEOUT)
            except httpx.HTTPError:
                continue
            if r.status_code >= 500:
                continue
            if r.status_code != 200 or len(r.content) > plans.MAX_IMAGE_BYTES:
                return None
            try:
                plans.check_image(r.content)
            except plans.PlanError:
                return None
            return r.content
        return None


def _lucene(s: str) -> str:
    return s.replace("\\", "\\\\").replace('"', '\\"')


def credit(credits: list[dict[str, Any]]) -> tuple[str, list[str]]:
    """(display name, artist IDs) of an artist credit."""
    name = "".join(f"{c.get('name', '')}{c.get('joinphrase', '')}" for c in credits).strip()
    ids = [c["artist"]["id"] for c in credits if c.get("artist", {}).get("id")]
    return name, ids


def group_id(release: dict[str, Any]) -> str | None:
    return (release.get("release-group") or {}).get("id")


def labels(release: dict[str, Any]) -> list[str]:
    """The release's labels, without MusicBrainz's "[no label]" for a self-released one."""
    names = [(li.get("label") or {}).get("name") for li in release.get("label-info") or []]
    return list(dict.fromkeys(n for n in names if n and n != "[no label]"))


def genre_names(items: list[dict[str, Any]] | None) -> list[str]:
    """Genre names, the most voted first."""
    ranked = sorted(items or [], key=lambda g: -int(g.get("count") or 0))
    return [g["name"] for g in ranked if g.get("name")][:3]


async def genre_spellings(db: AsyncSession) -> dict[str, str]:
    name = func.unnest(Track.genres).label("g")
    rows = (await db.execute(select(name).where(Track.status == "present").distinct())).scalars()
    return {g.casefold(): g for g in rows}


def spelt(genre: str, library: dict[str, str]) -> str:
    """MusicBrainz writes genres in lower case: as the library has it, else "Deep House"."""
    return library.get(genre.casefold()) or re.sub(r"\b[a-z]", lambda m: m[0].upper(), genre)


def suggested_tags(release: dict[str, Any]) -> dict[tuple[int, int], dict[str, list[str]]]:
    """Tags for each (disc, track) position of a release, by MusicBrainz's Picard names."""
    album_artist, album_artist_ids = credit(release.get("artist-credit") or [])
    media = release.get("media") or []
    group = release.get("release-group") or {}
    numbers = [li.get("catalog-number") for li in release.get("label-info") or []]
    common: dict[str, list[str]] = {
        "album": [release.get("title") or ""],
        "albumartist": [album_artist],
        "date": [release.get("date") or ""],
        "originaldate": [group.get("first-release-date") or ""],
        "label": labels(release),
        "catalognumber": list(dict.fromkeys(n for n in numbers if n and n != "[none]")),
        "barcode": [release.get("barcode") or ""],
        "genre": genre_names(release.get("genres")) or genre_names(group.get("genres")),
        "musicbrainz_albumid": [release["id"]],
        "musicbrainz_albumartistid": album_artist_ids,
        "musicbrainz_releasegroupid": [group_id(release) or ""],
        "disctotal": [str(len(media))],
    }
    out: dict[tuple[int, int], dict[str, list[str]]] = {}
    for medium in media:
        disc = int(medium.get("position") or 1)
        tracks = medium.get("tracks") or []
        for t in tracks:
            rec = t.get("recording") or {}
            artist, artist_ids = credit(t.get("artist-credit") or rec.get("artist-credit") or [])
            pos = int(t.get("position") or 0)
            if not pos:
                continue
            tags = {
                **common,
                "title": [t.get("title") or rec.get("title") or ""],
                "artist": [artist or album_artist],
                "musicbrainz_trackid": [rec.get("id") or ""],
                "musicbrainz_releasetrackid": [t.get("id") or ""],
                "musicbrainz_artistid": artist_ids or album_artist_ids,
                "tracknumber": [str(pos)],
                "tracktotal": [str(medium.get("track-count") or len(tracks))],
                "discnumber": [str(disc)],
                "media": [medium.get("format") or ""],
                "isrc": list(rec.get("isrcs") or []),
            }
            out[(disc, pos)] = {k: [x for x in v if x] for k, v in tags.items()}
    return out


def candidate(rel: dict[str, Any]) -> dict[str, Any]:
    """A search result as a row the user picks from."""
    media = rel.get("media") or []
    formats = [m.get("format") for m in media if m.get("format")]
    return {
        "source": "musicbrainz",
        "id": rel["id"],
        "url": f"https://musicbrainz.org/release/{rel['id']}",
        "title": rel.get("title") or "",
        "artist": credit(rel.get("artist-credit") or [])[0],
        "date": rel.get("date") or None,
        "country": rel.get("country") or None,
        "label": next(iter(labels(rel)), None),
        "format": " + ".join(dict.fromkeys(formats)) or None,
        "track_count": int(rel.get("track-count") or 0)
        or sum(int(m.get("track-count") or 0) for m in media)
        or None,
        "disc_count": len(media) or None,
        "score": int(rel.get("score") or 0),
        "cover_url": f"{COVER_ART}/release/{rel['id']}/front-250",
    }


async def find_release(client: Client, album: Album, tracks: list[Track]) -> str:
    if album.mb_release_id:
        return album.mb_release_id
    n = len(tracks)
    for rec_id in dict.fromkeys(t.mb_recording_id for t in tracks if t.mb_recording_id):
        for rel in await client.recording_releases(rec_id):
            count = sum(int(m.get("track-count") or 0) for m in rel.get("media") or [])
            if count == n and rel.get("id"):
                return rel["id"]
        break  # one recording is enough to decide; more would only spend rate limit
    if not album.title or not album.album_artist:
        raise MusicBrainzError("This album has no title or album artist to search for.")
    for rel in await client.search_releases(album.album_artist, album.title, n):
        if int(rel.get("score") or 0) >= MIN_SCORE and rel.get("id"):
            return rel["id"]
    raise MusicBrainzError("No MusicBrainz release matches this album closely enough.")


def _number(t: Track) -> int:
    """The track number, else the number the file name starts with ("03 Title", "3. Title")."""
    if t.track_no:
        return t.track_no
    m = re.match(r"\s*(\d{1,3})(?!\d)", PurePosixPath(t.relative_path).stem)
    return int(m.group(1)) if m else 0


def pair(
    tracks: list[Track], by_pos: dict[tuple[int, int], Any], single_disc: bool
) -> dict[int, tuple[int, int]]:
    """The release position for each track: by track number (or the file name's number when the
    tag is missing); when that leaves some unpaired and the counts agree, in album order."""
    where = {t.id: (1 if single_disc else (t.disc_no or 1), _number(t)) for t in tracks}
    if len(tracks) == len(by_pos) and set(where.values()) != set(by_pos):
        ordered = sorted(
            tracks, key=lambda t: (t.disc_no or 1, _number(t) or 10**6, t.relative_path)
        )
        where = {t.id: pos for t, pos in zip(ordered, sorted(by_pos), strict=True)}
    return where


async def build_plan(
    db: AsyncSession,
    user_id: int,
    album: Album,
    tracks: list[Track],
    release: dict[str, Any],
    art: bytes | None,
) -> tuple[int | None, dict[str, Any]]:
    """(plan id or None when nothing would change, summary) for a release."""
    from app.library.tags_api import validate_changes

    by_pos = suggested_tags(release)
    single_disc = len(release.get("media") or []) <= 1
    title = (
        f"MusicBrainz: {release.get('title')} by {credit(release.get('artist-credit') or [])[0]}"
    )
    plan = await plans.new_plan(
        db, user_id, "musicbrainz", title, {"release_id": release["id"], "album_id": album.id}
    )
    note = f"MusicBrainz release {release['id']}"
    items: list[plans.NewItem] = []
    unmatched: list[int] = []
    where = pair(tracks, by_pos, single_disc)
    spellings = await genre_spellings(db)
    for t in tracks:
        tags = by_pos.get(where[t.id])
        if tags is None:
            unmatched.append(t.id)
            continue
        # A genre is a matter of taste: only for a track that has none.
        genre = [] if t.tags.get("genre") else [spelt(g, spellings) for g in tags["genre"]]
        tags = {**tags, "genre": genre}
        changed: dict[str, list[str] | None] = {
            f: v for f, v in tags.items() if v and v != (t.tags.get(f) or [])
        }
        if not changed:
            continue
        try:
            valid = validate_changes(changed)
        except ValueError:
            # A value Krill would not accept (an odd date, say): suggest the rest.
            valid = {}
            for f, v in changed.items():
                try:
                    valid.update(validate_changes({f: v}))
                except ValueError:
                    continue
        valid = writer.fold_pairs(PurePosixPath(t.relative_path).suffix, t.tags, valid)
        changes = {f: {"old": t.tags.get(f), "new": v} for f, v in valid.items()}
        changes = {f: c for f, c in changes.items() if (c["old"] or None) != (c["new"] or None)}
        if changes:
            items.append(plans.NewItem(t, "tags", changes, note=note))
    matched = [t for t in tracks if t.id not in unmatched]
    if art is not None and matched:
        items += await cover.art_items(
            db,
            plan,
            [(t, art) for t in matched],
            save_as=cover.existing_folder_image(album, art),
            note=note,
        )
    summary = {
        "release_id": release["id"],
        "matched": len(matched),
        "unmatched_track_ids": unmatched,
    }
    if not items:
        await db.delete(plan)
        return None, summary
    await plans.add_items(db, plan, items)
    return plan.id, summary


async def lookup_job(ctx: JobContext) -> dict[str, Any]:
    """Payload: album_id, include_art. Result: plan_id (None when the files already match)."""
    album_id = int(ctx.payload["album_id"])
    async with get_sessionmaker()() as db:
        if not await settings_service.get(db, "musicbrainz.enabled"):
            raise JobFailed("MusicBrainz suggestions are turned off in Settings.")
        contact = str(await settings_service.get(db, "musicbrainz.contact") or "")
        album = await db.get(Album, album_id)
        if album is None:
            raise JobFailed("The album no longer exists.")
        tracks = list(
            (
                await db.execute(
                    select(Track)
                    .where(Track.album_id == album_id, Track.status == "present")
                    .order_by(Track.disc_no.nulls_last(), Track.track_no.nulls_last(), Track.id)
                )
            ).scalars()
        )
        if not tracks:
            raise JobFailed("The album has no tracks.")
        try:
            async with Client(contact) as client:
                await ctx.progress({"step": "finding release"})
                release_id = ctx.payload.get("release_id") or await find_release(
                    client, album, tracks
                )
                await ctx.progress({"step": "reading release", "release_id": release_id})
                release = await client.release(release_id)
                art = None
                if ctx.payload.get("include_art"):
                    await ctx.progress({"step": "fetching cover", "release_id": release_id})
                    art = await client.front_cover(release_id, group_id(release))
        except MusicBrainzError as e:
            raise JobFailed(str(e)) from e
        owner = ctx.user_id
        if owner is None:
            raise JobFailed("No user asked for this lookup.")
        plan_id, summary = await build_plan(db, owner, album, tracks, release, art)
        await db.commit()
    return {"plan_id": plan_id, "album_id": album_id, **summary, "cover_found": art is not None}
