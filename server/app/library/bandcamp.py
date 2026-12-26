"""Bandcamp suggestions: turn an album page the user names by its link into a change plan.

Bandcamp has no public API, so this reads an album page's schema.org JSON-LD (album, artist, date,
tracks, cover, label) plus its `data-tralbum` attribute (per-track artists on compilations). If
Bandcamp changes those pages, lookups fail with a message and nothing else breaks. There is no
search: Bandcamp answers automated requests with a browser check (decision 151).

Only `https://<name>.bandcamp.com/album/...` pages and `*.bcbits.com` images are fetched, so a
client-supplied URL cannot point the server anywhere else. Lookups run as jobs, and their result
is a plan the user reviews: nothing is applied automatically.
"""

import html
import json
import re
from collections.abc import Callable
from datetime import datetime
from pathlib import PurePosixPath
from typing import Any
from urllib.parse import urlsplit

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app import __version__, settings_service
from app.db import get_sessionmaker
from app.jobs.context import JobContext, JobFailed
from app.library import cover, plans, writer
from app.library.models import Album, Track

TIMEOUT = 20.0
MAX_PAGE_BYTES = 5 * 1024 * 1024
_LD_JSON = re.compile(r'<script type="application/ld\+json">\s*(.*?)\s*</script>', re.S)
_TRALBUM = re.compile(r'data-tralbum="([^"]*)"')

# Tests swap in an httpx.MockTransport; production uses the network.
transport_factory: Callable[[], httpx.AsyncBaseTransport | None] = lambda: None  # noqa: E731


class BandcampError(Exception):
    """A lookup that failed; the message is shown to the user."""


def check_album_url(url: str) -> str:
    """The URL without query or fragment, if it is a Bandcamp album page; else BandcampError."""
    parts = urlsplit(url.strip())
    host = (parts.hostname or "").lower()
    if (
        parts.scheme != "https"
        or not host.endswith(".bandcamp.com")
        or parts.port not in (None, 443)
        or parts.username
        or not parts.path.startswith("/album/")
    ):
        raise BandcampError("That is not a Bandcamp album address.")
    return f"https://{host}{parts.path}"


BLOCKED = (
    "Bandcamp is refusing automated requests from this server at the moment (it answers with a "
    "browser check instead of data), so Krill cannot read it. Paste the album page's source from "
    "your own browser instead."
)


def _check_not_blocked(r: httpx.Response) -> None:
    """Bandcamp's bot protection answers 200 with a "Client Challenge" page meant for browsers.
    Krill does not try to get past it: it says so instead of failing to parse the page."""
    if "Client Challenge" in r.text[:4000] or "/_fs-ch-" in r.text[:4000]:
        raise BandcampError(BLOCKED)


def _image_ok(url: str) -> bool:
    parts = urlsplit(url)
    return parts.scheme == "https" and (parts.hostname or "").lower().endswith(".bcbits.com")


class Client:
    def __init__(self) -> None:
        self.http = httpx.AsyncClient(
            transport=transport_factory(),
            headers={"User-Agent": f"Mozilla/5.0 (compatible; Krill/{__version__})"},
            timeout=TIMEOUT,
            follow_redirects=False,  # a redirect could leave bandcamp.com
        )

    async def __aenter__(self) -> "Client":
        return self

    async def __aexit__(self, *_: object) -> None:
        await self.http.aclose()

    async def album(self, url: str) -> dict[str, Any]:
        """The album page's data: JSON-LD under "ld", and the trackinfo list under "tracks"."""
        url = check_album_url(url)
        try:
            r = await self.http.get(url)
        except httpx.HTTPError as e:
            raise BandcampError(f"Bandcamp could not be reached ({e}).") from e
        if r.status_code == 404:
            raise BandcampError("Bandcamp does not have that album any more.")
        if r.status_code != 200 or len(r.content) > MAX_PAGE_BYTES:
            raise BandcampError(f"Bandcamp answered {r.status_code}.")
        _check_not_blocked(r)
        return parse_album_page(r.text)

    async def image(self, url: str | None) -> bytes | None:
        if not url or not _image_ok(url):
            return None
        try:
            r = await self.http.get(url)
        except httpx.HTTPError:
            return None
        if r.status_code != 200 or len(r.content) > plans.MAX_IMAGE_BYTES:
            return None
        try:
            plans.check_image(r.content)
        except plans.PlanError:
            return None
        return r.content


def parse_album_page(page: str) -> dict[str, Any]:
    m = _LD_JSON.search(page)
    try:
        ld = json.loads(m.group(1)) if m else None
    except ValueError:
        ld = None
    if not isinstance(ld, dict) or ld.get("@type") != "MusicAlbum":
        raise BandcampError("Bandcamp's album page was not understood.")
    tracks: list[dict[str, Any]] = []
    if t := _TRALBUM.search(page):
        try:
            tracks = list(json.loads(html.unescape(t.group(1))).get("trackinfo") or [])
        except (ValueError, AttributeError):
            tracks = []
    return {"ld": ld, "tracks": tracks}


def pasted_page(page: str, url: str) -> dict[str, Any]:
    """The data of an album page the user copied from their own browser (when Bandcamp refuses
    Krill's requests), checked to be the page of `url`. Its values are untrusted, like a fetched
    page's: tags are validated when the plan is built, and only bcbits.com covers are fetched."""
    if "Client Challenge" in page[:4000] or "/_fs-ch-" in page[:4000]:
        raise BandcampError("That is Bandcamp's browser check, not the album page. Copy it again.")
    data = parse_album_page(page)
    own = data["ld"].get("@id") or data["ld"].get("url")
    if isinstance(own, str) and own:
        try:
            other = check_album_url(own)
        except BandcampError:
            other = None
        if other != url:
            raise BandcampError(f"That page is for another album ({own}).")
    return data


def _date(s: str | None) -> str:
    """Bandcamp's "19 Feb 2002 00:00:00 GMT" as 2002-02-19."""
    try:
        return datetime.strptime((s or "")[:11], "%d %b %Y").date().isoformat()
    except ValueError:
        return ""


def _name(x: Any) -> str:
    return str(x.get("name") or "").strip() if isinstance(x, dict) else ""


def _label(ld: dict[str, Any]) -> str:
    for rel in ld.get("albumRelease") or []:
        if label := _name((rel or {}).get("recordLabel")):
            return label
    publisher, artist = _name(ld.get("publisher")), _name(ld.get("byArtist"))
    return publisher if publisher and publisher.casefold() != artist.casefold() else ""


def suggested_tags(data: dict[str, Any]) -> dict[int, dict[str, list[str]]]:
    """Tags for each track position of the album, by Krill's field names."""
    ld = data["ld"]
    album_artist = _name(ld.get("byArtist"))
    items = ((ld.get("track") or {}).get("itemListElement")) or []
    artists = {
        int(t.get("track_num") or 0): str(t.get("artist") or "").strip()
        for t in data["tracks"]
        if isinstance(t, dict)
    }
    keywords = [k for k in ld.get("keywords") or [] if isinstance(k, str) and k.strip()]
    total = str(int(ld.get("numTracks") or len(items)))
    common = {
        "album": [str(ld.get("name") or "")],
        "albumartist": [album_artist],
        "date": [_date(ld.get("datePublished"))],
        "label": [_label(ld)],
        "genre": keywords[:1],
        "tracktotal": [total],
    }
    out: dict[int, dict[str, list[str]]] = {}
    for it in items:
        pos = int((it or {}).get("position") or 0)
        title = _name((it or {}).get("item"))
        if not pos or not title:
            continue
        out[pos] = {
            **common,
            "title": [title],
            "artist": [artists.get(pos) or album_artist],
            "tracknumber": [str(pos)],
        }
    return {p: {k: [x for x in v if x] for k, v in tags.items()} for p, tags in out.items()}


async def build_plan(
    db: AsyncSession,
    user_id: int,
    album: Album,
    tracks: list[Track],
    url: str,
    data: dict[str, Any],
    art: bytes | None,
) -> tuple[int | None, dict[str, Any]]:
    """(plan id or None when nothing would change, summary) for a Bandcamp album."""
    from app.library.tags_api import validate_changes

    by_pos = suggested_tags(data)
    ld = data["ld"]
    plan = await plans.new_plan(
        db,
        user_id,
        "bandcamp",
        f"Bandcamp: {ld.get('name')} by {_name(ld.get('byArtist'))}",
        {"url": url, "album_id": album.id},
    )
    note = f"Bandcamp {url}"
    # Bandcamp has no discs: with the same number of tracks, match in album order; otherwise
    # by track number on single-disc albums only.
    in_order = len(tracks) == len(by_pos)
    multi_disc = len({t.disc_no or 1 for t in tracks}) > 1
    items: list[plans.NewItem] = []
    unmatched: list[int] = []
    for i, t in enumerate(tracks):
        pos = sorted(by_pos)[i] if in_order else (0 if multi_disc else (t.track_no or 0))
        tags = by_pos.get(pos)
        if tags is None:
            unmatched.append(t.id)
            continue
        if t.tags.get("genre"):
            tags = {k: v for k, v in tags.items() if k != "genre"}  # keep the user's genre
        changed = {f: v for f, v in tags.items() if v and v != (t.tags.get(f) or [])}
        if not changed:
            continue
        valid: dict[str, list[str] | None] = {}
        for f, v in changed.items():
            try:
                valid.update(validate_changes({f: v}))
            except ValueError:
                continue  # a value Krill would not accept: suggest the rest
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
    result = {"url": url, "matched": len(matched), "unmatched_track_ids": unmatched}
    if not items:
        await db.delete(plan)
        return None, result
    await plans.add_items(db, plan, items)
    return plan.id, result


async def album_tracks(db: AsyncSession, album_id: int) -> tuple[Album, list[Track]]:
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
    return album, tracks


async def lookup_job(ctx: JobContext) -> dict[str, Any]:
    """Payload: album_id, url, include_art, and `data` when the user pasted the page (see
    `pasted_page`). Result: plan_id (None when the files already match)."""
    album_id = int(ctx.payload["album_id"])
    async with get_sessionmaker()() as db:
        if not await settings_service.get(db, "bandcamp.enabled"):
            raise JobFailed("Bandcamp suggestions are turned off in Settings.")
        album, tracks = await album_tracks(db, album_id)
        try:
            url = check_album_url(str(ctx.payload.get("url") or ""))
            async with Client() as client:
                data = ctx.payload.get("data")
                if not isinstance(data, dict):
                    await ctx.progress({"step": "reading album", "url": url})
                    data = await client.album(url)
                art = None
                if ctx.payload.get("include_art"):
                    await ctx.progress({"step": "fetching cover", "url": url})
                    art = await client.image(str(data["ld"].get("image") or ""))
        except BandcampError as e:
            raise JobFailed(str(e)) from e
        if ctx.user_id is None:
            raise JobFailed("No user asked for this lookup.")
        plan_id, result = await build_plan(db, ctx.user_id, album, tracks, url, data, art)
        await db.commit()
    return {"plan_id": plan_id, "album_id": album_id, **result, "cover_found": art is not None}
