"""Transcode pipeline and cache (T9.2, PROJECT.md 6.11).

ffmpeg makes whole-file transcodes in the worker (`transcode` jobs, one per CPU core at most,
see app.jobs.worker), so the result is an ordinary file: range requests, seeking and gapless
decoding work as they do for originals. Files live in `<data_dir>/transcode`, named after the
track, its size and modified time, and the target, so a changed file never serves a stale
transcode. Serving a file touches its modified time; after each transcode the least recently
used files are removed until the cache is under its size limit.

A request that needs a transcode queues a job (or joins the one already queued or running for
the same file and target, under an advisory lock) and waits for the file to appear.
"""

import asyncio
import contextlib
import os
import shutil
import time
from pathlib import Path
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app import settings_service
from app.config import get_settings
from app.db import get_sessionmaker
from app.jobs import queue
from app.jobs.context import JobContext, JobFailed
from app.library import writer
from app.library.models import Track
from app.models import Job
from app.transcode.policy import FORMATS, Target

JOB = "transcode"
WAIT_SECONDS = 600
POLL_SECONDS = 0.2


class TranscodeError(Exception):
    pass


# --- settings --------------------------------------------------------------------------------


async def enabled(db: AsyncSession) -> bool:
    return bool(await settings_service.get(db, "transcode.enabled"))


async def default_target(db: AsyncSession) -> Target:
    return Target(
        str(await settings_service.get(db, "transcode.format")),
        int(await settings_service.get(db, "transcode.bitrate")),
    )


# --- cache -----------------------------------------------------------------------------------


def cache_dir() -> Path:
    return get_settings().data_dir / "transcode"


def cache_key(t: Track, target: Target) -> str:
    return f"{t.id}-{t.file_size}-{int(t.mtime)}-{target.variant}"


def cache_path(t: Track, target: Target) -> Path:
    return cache_dir() / f"{cache_key(t, target)}.{FORMATS[target.format][0]}"


def cached(path: Path) -> bool:
    """True when the transcode is in the cache; marks it as just used."""
    try:
        os.utime(path)
    except OSError:
        return False
    return True


def _entries() -> list[tuple[float, int, Path]]:
    out: list[tuple[float, int, Path]] = []
    with contextlib.suppress(FileNotFoundError):
        for p in cache_dir().iterdir():
            if p.name.startswith("."):  # transcodes in progress
                continue
            with contextlib.suppress(OSError):
                st = p.stat()
                out.append((st.st_mtime, st.st_size, p))
    return out


def usage() -> tuple[int, int]:
    """(files, bytes) in the cache."""
    entries = _entries()
    return len(entries), sum(size for _, size, _ in entries)


def evict(limit_bytes: int, keep: Path | None = None) -> int:
    """Remove least recently used transcodes until the cache fits `limit_bytes`. The file just
    made is kept even if it alone is over the limit. Returns how many files were removed."""
    entries = sorted(_entries())
    total = sum(size for _, size, _ in entries)
    removed = 0
    for _, size, p in entries:
        if total <= limit_bytes:
            break
        if p == keep:
            continue
        try:
            p.unlink()
        except FileNotFoundError:
            pass
        except OSError:
            continue  # being served right now (Windows locks open files): try the next one
        total -= size
        removed += 1
    return removed


async def limit_bytes(db: AsyncSession) -> int:
    return int(await settings_service.get(db, "transcode.cache_limit_mb")) * 1024 * 1024


# --- jobs ------------------------------------------------------------------------------------


async def request(db: AsyncSession, t: Track, target: Target) -> int:
    """Queue the transcode, or return the job already queued or running for it. Commits."""
    key = cache_key(t, target)
    # Two requests for the same file at once must share one job: serialise on the key.
    await db.execute(select(func.pg_advisory_xact_lock(func.hashtext(f"transcode:{key}"))))
    job_id = await db.scalar(
        select(Job.id).where(
            Job.type == JOB,
            Job.status.in_(("queued", "running")),
            Job.payload["key"].astext == key,
        )
    )
    if job_id is None:
        payload = {"track_id": t.id, "format": target.format, "kbps": target.kbps, "key": key}
        job_id = (await queue.enqueue(db, JOB, payload, priority=10, max_attempts=1)).id
    await db.commit()
    return job_id


async def prepare(db: AsyncSession, t: Track, target: Target) -> None:
    """Start the transcode early (when a client asks for a stream link) unless it is cached."""
    if not cache_path(t, target).is_file():
        await request(db, t, target)


async def ensure(db: AsyncSession, t: Track, target: Target) -> Path:
    """The cached transcode, made first if needed. Raises TranscodeError if it fails."""
    path = cache_path(t, target)
    if cached(path):
        return path
    job_id = await request(db, t, target)
    deadline = time.monotonic() + WAIT_SECONDS
    sm = get_sessionmaker()
    while time.monotonic() < deadline:
        if cached(path):
            return path
        async with sm() as s:
            row = (await s.execute(select(Job.status, Job.error).where(Job.id == job_id))).one()
        if row.status in ("failed", "cancelled"):
            raise TranscodeError(row.error or "The transcode was cancelled.")
        if row.status == "done" and not cached(path):
            job_id = await request(db, t, target)  # removed from the cache already: make it again
        await asyncio.sleep(POLL_SECONDS)
    raise TranscodeError("The transcode took too long.")


def ffmpeg_args(src: Path, dest: Path, target: Target) -> list[str]:
    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg is None:
        raise JobFailed("ffmpeg not found")
    codec = {
        "opus": ["-c:a", "libopus", "-vbr", "on", "-ar", "48000"],
        "aac": ["-c:a", "aac", "-movflags", "+faststart"],
        "mp3": ["-c:a", "libmp3lame", "-id3v2_version", "3"],
    }[target.format]
    return [
        ffmpeg,
        "-nostdin",
        "-v",
        "error",
        "-y",
        "-i",
        str(src),
        "-map",
        "0:a:0",
        "-map_metadata",
        "0",
        *codec,
        "-b:a",
        f"{target.kbps}k",
        str(dest),
    ]


async def transcode_job(ctx: JobContext) -> dict[str, Any]:
    p = ctx.payload
    target = Target(str(p["format"]), int(p["kbps"]))
    async with get_sessionmaker()() as db:
        t = await db.get(Track, int(p["track_id"]))
        if t is None or t.status != "present":
            raise JobFailed("The track is no longer in the library.")
        dest = cache_path(t, target)
        if dest.is_file():
            return {"path": dest.name, "cached": True}
        try:
            src = await writer.track_path(db, t)
        except writer.WriteError as e:
            raise JobFailed(str(e)) from None
        limit = await limit_bytes(db)
    if not src.is_file():
        raise JobFailed("The file is not available.")
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_name(f".{dest.stem}.{ctx.job_id}{dest.suffix}")
    proc = await asyncio.create_subprocess_exec(
        *ffmpeg_args(src, tmp, target),
        stdout=asyncio.subprocess.DEVNULL,
        stderr=asyncio.subprocess.PIPE,
    )
    _, err = await proc.communicate()
    if proc.returncode != 0:
        tmp.unlink(missing_ok=True)
        raise JobFailed(err.decode("utf-8", "replace").strip()[:500] or "ffmpeg failed")
    os.replace(tmp, dest)
    removed = evict(limit, keep=dest)
    return {"path": dest.name, "bytes": dest.stat().st_size, "evicted": removed}
