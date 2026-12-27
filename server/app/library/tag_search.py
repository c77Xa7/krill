"""Find tags for an album, the way MusicBee's "Auto-Tag by Album" does: search MusicBrainz for
releases that match the album, list them for the user to choose from, then look the chosen one up
(`musicbrainz_lookup`), which makes a change plan.

The search runs as a `tag_search` job, never in a request. Its result is the candidate list: when
MusicBrainz is off, unconfigured or failing, "errors" has a message instead.
"""

from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app import settings_service
from app.db import get_sessionmaker
from app.jobs.context import JobContext, JobFailed
from app.library import musicbrainz
from app.library.models import Album, Track


async def _musicbrainz(contact: str, artist: str, album: str) -> list[dict[str, Any]]:
    async with musicbrainz.Client(contact) as client:
        return [
            musicbrainz.candidate(r)
            for r in await client.search_candidates(artist, album)
            if r.get("id")
        ]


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


def rank(candidates: list[dict[str, Any]], tracks: int) -> list[dict[str, Any]]:
    """Releases with the album's track count first; within that, MusicBrainz's own order."""
    return sorted(candidates, key=lambda c: c.get("track_count") != tracks)


async def search_job(ctx: JobContext) -> dict[str, Any]:
    """Payload: album_id, and optional artist and album to search for instead of the tags."""
    album_id = int(ctx.payload["album_id"])
    async with get_sessionmaker()() as db:
        album, tracks = await album_tracks(db, album_id)
        artist = str(ctx.payload.get("artist") or album.album_artist or "").strip()
        title = str(ctx.payload.get("album") or album.title or "").strip()
        mb_on = bool(await settings_service.get(db, "musicbrainz.enabled"))
        contact = str(await settings_service.get(db, "musicbrainz.contact") or "")
    errors: dict[str, str] = {}
    candidates: list[dict[str, Any]] = []
    if not title:
        errors["all"] = "Enter an album title to search for."
        return {"album_id": album_id, "artist": artist, "album": title, "candidates": [],
                "errors": errors, "track_count": len(tracks)}  # fmt: skip
    if not mb_on:
        errors["musicbrainz"] = "MusicBrainz suggestions are turned off in Settings."
    else:
        await ctx.progress({"step": "searching MusicBrainz"})
        try:
            candidates += await _musicbrainz(contact, artist, title)
        except musicbrainz.MusicBrainzError as e:
            errors["musicbrainz"] = str(e)
    return {
        "album_id": album_id,
        "artist": artist,
        "album": title,
        "track_count": len(tracks),
        "candidates": rank(candidates, len(tracks)),
        "errors": errors,
    }
