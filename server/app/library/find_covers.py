"""Find a cover for every album without one (Settings, Library, Pictures; PROJECT.md decision 193).

A job: the release the files name, on the Cover Art Archive; else Deezer, for an album of exactly
that title and artist; else the album's exact release on MusicBrainz. What it finds becomes one
change plan the user reviews. Nothing is written here. Stopping it keeps what it found so far."""

import contextlib
from typing import Any

import httpx
from sqlalchemy import select

from app import settings_service
from app.db import get_sessionmaker
from app.jobs.context import JobCancelled, JobContext, JobFailed
from app.library import cover, health_mb, health_report, musicbrainz, pictures, plans
from app.library.missing_tracks import title_key
from app.library.models import Album, Track

# shortcut: the pictures wait in memory until the plan is made; store them as they come should
# libraries turn up with more than some 1,000 albums without a cover.
MAX_BYTES = 200 * 1024 * 1024


async def _deezer(http: httpx.AsyncClient, album: Album) -> bytes | None:
    title, artist = title_key(album.title), title_key(album.album_artist)
    if not title or not artist:
        return None
    words = f"{album.album_artist} {album.title}"
    await pictures.deezer_limiter.wait()
    r = await http.get(f"{pictures.DEEZER}/search/album", params={"q": words, "limit": 25})
    for hit in r.json().get("data") or [] if r.status_code == 200 else []:
        url = hit.get("cover_xl") or ""
        if (
            title_key(hit.get("title")) == title
            and title_key((hit.get("artist") or {}).get("name")) == artist
            and url
            and "/cover//" not in url  # Deezer's stand-in for "no picture"
        ):
            found = await pictures.download(http, url)
            return found[0] if found else None
    return None


async def _cover(
    http: httpx.AsyncClient, mb: musicbrainz.Client | None, album: Album, tracks: list[Track]
) -> bytes | None:
    if mb and album.mb_release_id and (data := await mb.front_cover(album.mb_release_id)):
        return data
    with contextlib.suppress(httpx.HTTPError, ValueError):
        if data := await _deezer(http, album):
            return data
    if mb and (release := await health_mb.exact_release(mb, album, tracks)):
        return await mb.front_cover(release["id"], musicbrainz.group_id(release))
    return None


async def find_covers_job(ctx: JobContext) -> dict[str, Any]:
    """Result: how many albums had no cover, how many were found, and the plan's id."""
    if ctx.user_id is None:
        raise JobFailed("No user asked for this.")
    changes: list[tuple[Track, bytes | None]] = []
    done = found = size = failures = 0
    stopped = False
    note: str | None = None
    plan_id: int | None = None
    async with get_sessionmaker()() as db:
        contact = str(await settings_service.get(db, "musicbrainz.contact") or "")
        mb = None
        if contact and await settings_service.get(db, "musicbrainz.enabled"):
            mb = musicbrainz.Client(contact)
        else:
            note = "Only Deezer was asked: turn MusicBrainz on and add a contact in Settings."
        none = Album.art_track_id.is_(None) & Album.art_folder_image.is_(None)
        q = select(Album).where(Album.track_count > 0, none).order_by(Album.album_artist, Album.id)
        albums = list((await db.execute(q)).scalars())
        tracks = await health_report.album_tracks(db, {a.id for a in albums})
        await db.commit()  # the looking takes minutes: hold nothing open meanwhile
        http = httpx.AsyncClient(
            transport=musicbrainz.transport_factory(),
            headers={"User-Agent": musicbrainz.user_agent("no contact given")},
            timeout=musicbrainz.TIMEOUT,
            follow_redirects=True,
        )
        try:
            for a in albums:
                await ctx.progress({"done": done, "total": len(albums), "found": found})
                try:
                    await ctx.check_cancelled()
                except JobCancelled:
                    stopped = True
                    break
                mine = tracks.get(a.id, [])
                if len(changes) + len(mine) > plans.MAX_ITEMS or size > MAX_BYTES:
                    note = "That is as much as one plan holds. Apply it, then look again."
                    break
                try:
                    data = await _cover(http, mb, a, mine)
                    failures = 0
                except musicbrainz.MusicBrainzError as e:
                    data = None
                    failures += not isinstance(e, musicbrainz.NotFound)
                    if failures == health_mb.MAX_FAILURES and mb is not None:
                        await mb.http.aclose()
                        mb, note = None, f"MusicBrainz stopped answering: {e}"
                if data:
                    size += len(data)
                    found += 1
                    changes += [(t, data) for t in mine]
                done += 1
        finally:
            await http.aclose()
            if mb is not None:
                await mb.http.aclose()
        if changes:
            title = f"Album artwork for {found:,} album{'' if found == 1 else 's'}"
            with contextlib.suppress(plans.PlanError):  # files that cannot hold a cover
                plan_id = (await cover.build_plan(db, ctx.user_id, changes, title=title)).id
                await db.commit()
    return {
        "plan_id": plan_id,
        "total": len(albums),
        "found": found,
        "stopped": stopped,
        "note": note,
    }
