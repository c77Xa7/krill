"""Play history and counts (T6.5).

A play counts once the listener has heard half the track or four minutes, whichever comes first;
stopping or skipping before that counts a skip. Clients apply the rule as they play and the
server checks it again.

Counts go through the personal metadata service. Database copies change at once and are not
logged as change sets (the play history is the record). Fields stored in files are marked
`file_pending` and written in batches by the `personal_flush` job, so a play never rewrites a
file on its own.
"""

from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import func, select, tuple_, update
from sqlalchemy.ext.asyncio import AsyncSession

from app import settings_service
from app.db import get_sessionmaker
from app.jobs import queue
from app.jobs.context import JobContext
from app.library import personal, writer
from app.library.models import Album, Artist, PersonalMetadata, PlayEvent, Track, TrackArtist
from app.models import Job

PLAY_FRACTION = 0.5
PLAY_SECONDS = 240.0
SLACK = 2.0  # most client timing error allowed when checking a play (10% of short thresholds)
FLUSH_MINUTES = 10
_LAST_FLUSH = "personal.last_flush"


def play_threshold(duration: float | None) -> float:
    """Seconds of listening after which a play counts."""
    if not duration or duration <= 0:
        return PLAY_SECONDS
    return min(duration * PLAY_FRACTION, PLAY_SECONDS)


def counts_as_play(played: float, duration: float | None) -> bool:
    need = play_threshold(duration)
    return played + min(SLACK, need * 0.1) >= need


class PlayError(Exception):
    """A play report that does not follow the rules; the message is shown to the client."""


async def record(
    db: AsyncSession,
    user_id: int,
    track: Track,
    kind: str,
    played_seconds: float,
    at: datetime,
    client: str | None = None,
) -> PlayEvent:
    """Store a play or skip and update the counts. The caller commits."""
    if kind == "play" and not counts_as_play(played_seconds, track.duration):
        raise PlayError("Not enough of the track was played to count a play.")
    if kind == "skip" and counts_as_play(played_seconds, track.duration) and played_seconds > 0:
        raise PlayError("Enough of the track was played that this is a play, not a skip.")
    event = PlayEvent(
        user_id=user_id,
        track_id=track.id,
        kind=kind,
        at=at,
        played_seconds=played_seconds,
        client=client,
    )
    db.add(event)
    cur = await personal.db_values(db, user_id, track.id)
    if kind == "play":
        values: personal.Values = {"play_count": cur["play_count"] + 1}
        if cur["last_played"] is None or at > cur["last_played"]:
            values["last_played"] = at
    else:
        values = {"skip_count": cur["skip_count"] + 1}
    await personal.set_in_database(db, track.id, user_id, values, source="play", log=False)
    modes = await personal.modes_for(db, user_id)
    if any(modes[f] != "database" for f in values):
        await db.execute(
            update(PersonalMetadata)
            .where(PersonalMetadata.user_id == user_id, PersonalMetadata.track_id == track.id)
            .values(file_pending=True)
        )
    await db.flush()
    return event


# --- batched file writes -------------------------------------------------------------------


async def flush_tick(db: AsyncSession, now: datetime | None = None) -> Job | None:
    """Queue a flush when statistics wait for files and the last one was a while ago."""
    now = now or datetime.now(UTC)
    last = await settings_service.get(db, _LAST_FLUSH)
    if last and now - datetime.fromisoformat(last) < timedelta(minutes=FLUSH_MINUTES):
        return None
    pending = await db.scalar(
        select(PersonalMetadata.id).where(PersonalMetadata.file_pending.is_(True)).limit(1)
    )
    if pending is None:
        return None
    busy = await db.scalar(
        select(Job.id)
        .where(Job.type == "personal_flush", Job.status.in_(("queued", "running")))
        .limit(1)
    )
    if busy is not None:
        return None
    job = await queue.enqueue(db, "personal_flush", {}, max_attempts=1)
    await settings_service.set_value(db, _LAST_FLUSH, now.isoformat())
    await db.commit()
    return job


async def flush_job(ctx: JobContext) -> dict[str, Any]:
    """Write pending statistics to files (file and both modes). Read-only mode waits."""
    sm = get_sessionmaker()
    async with sm() as db:
        if await writer.is_read_only(db):
            return {"written": 0, "waiting": True}
        rows = (
            await db.execute(
                select(PersonalMetadata.id).where(PersonalMetadata.file_pending.is_(True))
            )
        ).scalars()
        ids = list(rows)
    written, failed = 0, []
    for i, pm_id in enumerate(ids):
        await ctx.check_cancelled()
        async with sm() as db:
            pm = await db.get(PersonalMetadata, pm_id)
            if pm is None:
                continue
            track_id = pm.track_id  # a rollback expires `pm`
            track = await db.get(Track, track_id)
            m = await personal.modes_for(db, pm.user_id)
            values = {
                f: getattr(pm, f)
                for f in personal.FIELDS
                if m[f] != "database"
                and track is not None
                and personal.as_strings(f, getattr(pm, f)) is not None
                and personal.as_strings(f, getattr(pm, f))
                != personal.as_strings(f, personal.file_value(f, track.tags))
            }
            try:
                if values and track is not None and track.status == "present":
                    await personal.write_to_file(
                        db, track, pm.user_id, values, source="play", job_id=ctx.job_id
                    )
                    written += 1
                pm.file_pending = False
                await db.commit()
            except (writer.WriteError, OSError) as e:
                await db.rollback()
                failed.append({"track_id": track_id, "error": str(writer.as_write_error(e))})
        await ctx.progress({"done": i + 1, "total": len(ids)})
    return {"written": written, "failed": failed}


async def recent(
    db: AsyncSession, user_id: int, limit: int, before: int | None = None
) -> list[tuple[PlayEvent, Track]]:
    q = (
        select(PlayEvent, Track)
        .join(Track, Track.id == PlayEvent.track_id)
        .where(PlayEvent.user_id == user_id, PlayEvent.kind == "play")
        .order_by(PlayEvent.at.desc(), PlayEvent.id.desc())
        .limit(limit)
    )
    if before is not None:
        # By time, not ID: plays made offline arrive later than they happened.
        last = select(PlayEvent.at, PlayEvent.id).where(
            PlayEvent.id == before, PlayEvent.user_id == user_id
        )
        q = q.where(tuple_(PlayEvent.at, PlayEvent.id) < last.scalar_subquery())
    return [(e, t) for e, t in (await db.execute(q)).all()]


TOP = 10


async def stats(db: AsyncSession, user_id: int, since: datetime | None) -> dict[str, Any]:
    """What one profile played since then (or ever): totals, and its most played."""
    mine = [PlayEvent.user_id == user_id, PlayEvent.kind == "play"]
    if since is not None:
        mine.append(PlayEvent.at >= since)
    # A play is reported once it counts, halfway: the track's length is nearer to what was heard.
    heard = func.coalesce(Track.duration, PlayEvent.played_seconds)
    n = func.count().label("plays")
    total = (
        await db.execute(
            select(
                n,
                func.count(PlayEvent.track_id.distinct()),
                func.coalesce(func.sum(heard), 0.0),
                func.min(PlayEvent.at),
            )
            .join(Track, Track.id == PlayEvent.track_id)
            .where(*mine)
        )
    ).one()
    tracks = await db.execute(
        select(Track, n)
        .join(PlayEvent, PlayEvent.track_id == Track.id)
        .where(*mine)
        .group_by(Track.id)
        .order_by(n.desc(), func.max(PlayEvent.at).desc(), Track.id)
        .limit(TOP)
    )
    albums = await db.execute(
        select(Album.id, Album.title, Album.album_artist, n)
        .join(Track, Track.album_id == Album.id)
        .join(PlayEvent, PlayEvent.track_id == Track.id)
        .where(*mine)
        .group_by(Album.id)
        .order_by(n.desc(), func.max(PlayEvent.at).desc(), Album.id)
        .limit(TOP)
    )
    artists = await db.execute(
        select(Artist.id, Artist.name, n)
        .join(TrackArtist, TrackArtist.artist_id == Artist.id)
        .join(PlayEvent, PlayEvent.track_id == TrackArtist.track_id)
        .where(*mine)
        .group_by(Artist.id)
        .order_by(n.desc(), func.max(PlayEvent.at).desc(), Artist.id)
        .limit(TOP)
    )
    return {
        "plays": total[0],
        "tracks": total[1],
        "seconds": total[2],
        "first": total[3],
        "top_tracks": list(tracks.all()),
        "top_albums": list(albums.all()),
        "top_artists": list(artists.all()),
    }


async def count(db: AsyncSession, user_id: int) -> int:
    return (
        await db.scalar(
            select(func.count()).select_from(PlayEvent).where(PlayEvent.user_id == user_id)
        )
    ) or 0
