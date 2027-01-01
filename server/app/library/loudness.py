"""Loudness of tracks without ReplayGain tags (PROJECT.md decision 235).

ffmpeg's EBU R128 meter decodes each such track once; the result stays in the database, keyed by
the audio hash, so tag edits and moves do not measure again. Nothing is written to music files.
It turns into the same gain values ReplayGain tags hold, which clients already apply.
"""

import asyncio
import logging
import math
import re
import shutil
from pathlib import Path
from typing import Any

from sqlalchemy import ColumnElement, and_, func, not_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app import settings_service
from app.db import get_sessionmaker
from app.jobs import queue
from app.jobs.context import JobContext
from app.library import folders
from app.library.models import LibraryRoot, Track
from app.models import Job

log = logging.getLogger(__name__)

SETTING = "library.measure_loudness"
REFERENCE = -18.0  # LUFS: ReplayGain 2's reference
SILENT = -50.0  # quieter than any music: no gain
BATCH = 2  # measured side by side: HDDs and SMB shares do not like many parallel readers
JOB = "measure_loudness"


class LoudnessError(Exception):
    pass


def parse(report: str) -> tuple[float, float]:
    """(integrated LUFS, sample peak as a fraction of full scale) from ffmpeg's summary."""
    summary = report[report.rfind("Summary:") :]
    level = re.search(r"\bI:\s+(-?[\d.]+|-?inf|nan) LUFS", summary)
    peak = re.search(r"\bPeak:\s+(-?[\d.]+|-?inf|nan) dBFS", summary)
    if "Summary:" not in report or level is None or peak is None:
        raise LoudnessError(report.strip()[-500:] or "ffmpeg failed")
    lufs, db = float(level.group(1)), float(peak.group(1))
    return (lufs if math.isfinite(lufs) else -70.0), (10 ** (db / 20) if math.isfinite(db) else 0.0)


async def measure(path: Path) -> tuple[float, float]:
    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg is None:
        raise LoudnessError("ffmpeg not found")
    proc = await asyncio.create_subprocess_exec(
        ffmpeg, "-nostdin", "-hide_banner", "-nostats", "-threads", "1", "-i", str(path),
        "-map", "0:a:0", "-af", "ebur128=peak=sample:framelog=verbose", "-f", "null", "-",
        stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.PIPE,
    )  # fmt: skip
    _, err = await proc.communicate()
    text = err.decode("utf-8", "replace")
    if proc.returncode != 0:
        raise LoudnessError(text.strip()[-500:] or "ffmpeg failed")
    return parse(text)


def gain(t: Track) -> tuple[float | None, float | None]:
    """A measured track's (gain in dB, peak)."""
    if t.loudness is None or t.loudness < SILENT:
        return None, None
    return round(REFERENCE - t.loudness, 2), t.loudness_peak


async def album_gain(db: AsyncSession, album_id: int | None) -> tuple[float | None, float | None]:
    """The album's (gain, peak) once all of its tracks are measured: the mean of their energy.

    shortcut: R128 would gate the album as one long track; this is within a fraction of a dB for
    music. Measure albums whole if anyone hears it.
    """
    if album_id is None:
        return None, None
    power = func.coalesce(Track.duration, 0) * func.power(10.0, Track.loudness / 10)
    left, energy, seconds, peak = (
        await db.execute(
            select(
                func.count().filter(Track.loudness.is_(None)),
                func.sum(power),
                func.sum(Track.duration),
                func.max(Track.loudness_peak),
            ).where(Track.album_id == album_id, Track.status == "present")
        )
    ).one()
    if left or not energy or not seconds:
        return None, None
    lufs = 10 * math.log10(energy / seconds)
    return (None, None) if lufs < SILENT else (round(REFERENCE - lufs, 2), peak)


_UNTAGGED: ColumnElement[bool] = and_(
    Track.status == "present",
    not_(
        or_(Track.tags.has_key("replaygain_track_gain"), Track.tags.has_key("r128_track_gain")),
    ),
)
# The hash job comes first: it is what a measurement belongs to.
_DUE = and_(
    _UNTAGGED,
    Track.audio_hash.is_not(None),
    Track.loudness_hash.is_distinct_from(Track.audio_hash),
)


async def counts(db: AsyncSession) -> tuple[int, int]:
    """(tracks without gain tags, those still to measure)."""
    found = await db.execute(
        select(
            func.count(),
            func.count().filter(
                or_(
                    Track.audio_hash.is_(None),
                    Track.loudness_hash.is_distinct_from(Track.audio_hash),
                )
            ),
        ).where(_UNTAGGED)
    )
    untagged, left = found.one()
    return untagged, left


async def enqueue_if_needed(db: AsyncSession) -> None:
    """Start measuring when it is on, something is due and no job is at it. The caller commits."""
    if not await settings_service.get(db, SETTING):
        return
    busy = select(Job.id).where(Job.type == JOB, Job.status.in_(("queued", "running"))).exists()
    due = select(Track.id).where(_DUE).exists()
    if await db.scalar(select(and_(due, ~busy))):
        await queue.enqueue(db, JOB, priority=-1)


async def measure_job(ctx: JobContext) -> dict[str, Any]:
    done = failed = 0
    async with get_sessionmaker()() as db:
        roots = {r.id: r for r in (await db.execute(select(LibraryRoot))).scalars()}

        async def one(t: Track) -> tuple[float, float] | None:
            try:
                base = folders.resolve_inside(
                    folders.music_root(), roots[t.library_root_id].rel_path
                )
                return await measure(folders.resolve_inside(base, t.relative_path))
            except (LoudnessError, KeyError, OSError, folders.UnsafePath) as e:
                log.warning("loudness of track %s not measured: %s", t.id, e)
                return None

        while await settings_service.get(db, SETTING):  # turned off: stop
            await ctx.check_cancelled()
            await ctx.give_way()
            batch = list(
                (
                    await db.execute(select(Track).where(_DUE).order_by(Track.id).limit(BATCH))
                ).scalars()
            )
            if not batch:
                break
            for t, found in zip(batch, await asyncio.gather(*(one(t) for t in batch)), strict=True):
                t.loudness, t.loudness_peak = found or (None, None)
                t.loudness_hash = t.audio_hash  # also on failure: a bad file is not tried forever
                done += found is not None
                failed += found is None
            await db.commit()
            db.expunge_all()
            await ctx.progress({"measured": done})
    return {"measured": done, "failed": failed}
