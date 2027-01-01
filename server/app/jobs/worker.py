"""Worker entry point: `python -m app.jobs.worker`."""

import asyncio
import contextlib
import logging
import os
import socket
import tempfile
from pathlib import Path

from app.backup import backup_tick
from app.config import get_settings
from app.db import get_sessionmaker
from app.jobs import queue
from app.jobs.context import JobCancelled, JobContext, JobFailed
from app.jobs.handlers import get_handler
from app.library.plays import flush_tick
from app.library.schedule import scheduler_tick, watcher_loop
from app.logging import setup_logging
from app.radio.soundcloud import feed_tick as soundcloud_tick
from app.scrobble.service import tick as scrobble_tick

log = logging.getLogger("krill.worker")
HEARTBEAT = Path(tempfile.gettempdir()) / "krill-worker-heartbeat"
SCHEDULER_SECONDS = 30
WATCHER_RETRY_SECONDS = 60
HEARTBEAT_SECONDS = 15


async def _beat(job_id: int | None = None) -> None:
    """Keep the liveness file and the running job's lease fresh, even during long jobs."""
    while True:
        HEARTBEAT.touch()
        if job_id is not None:
            try:
                await queue.heartbeat(get_sessionmaker(), job_id)
            except Exception:
                log.exception("job heartbeat failed", extra={"job_id": job_id})
        await asyncio.sleep(HEARTBEAT_SECONDS)


def short_error(e: BaseException, limit: int = 500) -> str:
    """One line for the UI. Database errors embed their whole SQL and parameters, so use the
    driver's own message for those."""
    cause = getattr(e, "orig", None) or e
    lines = str(cause).strip().splitlines()
    text = f"{type(cause).__name__}: {lines[0] if lines else ''}".rstrip(": ")
    return text if len(text) <= limit else text[: limit - 1] + "…"


async def run_once(
    worker_id: str,
    *,
    transcode: bool = False,
    lookup: bool = False,
    files: bool = False,
    slow: bool = False,
    measure: bool = False,
) -> bool:
    """Claim and run one job (a transcode in a transcode lane, a lookup in the lookup lane, a
    file change in the files lane, a library-wide lookup in the slow lane, loudness in the
    measure lane, anything else but a transcode otherwise).
    Returns False when the queue had nothing to run."""
    sm = get_sessionmaker()
    async with sm() as db:
        job = await queue.claim(
            db,
            worker_id,
            transcode=transcode,
            lookup=lookup,
            files=files,
            slow=slow,
            measure=measure,
        )
    if job is None:
        return False
    log.info("job started", extra={"job_id": job.id, "job_type": job.type})
    async with sm() as db:
        handler = get_handler(job.type)
        if handler is None:
            job.attempts = job.max_attempts  # unknown type: never retry
            await queue.fail(db, job, f"Unknown job type: {job.type}")
            return True
        ctx = JobContext(job_id=job.id, payload=job.payload, user_id=job.user_id)
        beat = asyncio.create_task(_beat(job.id))  # supervised: cancelled when the job ends
        try:
            result = await handler(ctx)
        except JobCancelled:
            await queue.finish_cancelled(db, job.id)
            log.info("job cancelled", extra={"job_id": job.id})
        except JobFailed as e:
            log.info("job failed", extra={"job_id": job.id, "reason": str(e)})
            job.attempts = job.max_attempts
            await queue.fail(db, job, str(e))
        except Exception as e:
            # The full traceback goes to the log; the job keeps a short message for the UI.
            log.exception("job failed", extra={"job_id": job.id})
            await queue.fail(db, job, short_error(e))
        else:
            await queue.complete(db, job.id, result)
            log.info("job done", extra={"job_id": job.id})
        finally:
            beat.cancel()
    return True


async def _watch_forever(stop: asyncio.Event) -> None:
    """The optional file watcher; restarted after errors so it never takes the worker down.

    Starting it reads every folder and holds up the whole worker meanwhile (17 s to 3 minutes for
    45,000 files on a Windows drive mount), and on such a mount it can fail every time: so it waits
    longer after each failure, and never starts during a file change, whose lease could run out.
    The scheduled scan finds what it misses."""
    loop = asyncio.get_running_loop()
    wait = WATCHER_RETRY_SECONDS
    started = loop.time()
    while not stop.is_set():
        try:
            async with get_sessionmaker()() as db:
                busy = await queue.file_job_due(db)
            if busy:
                await asyncio.sleep(5)
                continue
            started = loop.time()
            await watcher_loop(stop)
        except Exception:
            if loop.time() - started > 3600:
                wait = WATCHER_RETRY_SECONDS
            log.exception("watcher error, trying again in %d s", wait)
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(stop.wait(), wait)
            wait = min(wait * 2, 6 * 3600)


async def _lane(
    worker_id: str,
    poll: float,
    *,
    transcode: bool = False,
    lookup: bool = False,
    files: bool = False,
    slow: bool = False,
    measure: bool = False,
) -> None:
    """A lane beside the main loop: transcodes (one ffmpeg each, one lane per core), lookups, or
    file changes, which a scan or a picture search in the main loop would otherwise hold up."""
    while True:
        try:
            if not await run_once(
                worker_id,
                transcode=transcode,
                lookup=lookup,
                files=files,
                slow=slow,
                measure=measure,
            ):
                await asyncio.sleep(poll)
        except Exception:
            log.exception("job lane error")
            await asyncio.sleep(poll * 5)


async def main() -> None:
    setup_logging("worker")
    worker_id = f"{socket.gethostname()}:{os.getpid()}"
    poll = get_settings().worker_poll_seconds
    log.info("worker started", extra={"worker_id": worker_id})
    stop = asyncio.Event()
    watcher = asyncio.create_task(_watch_forever(stop))  # supervised: lives as long as main
    lanes = [  # supervised: cancelled when main ends
        asyncio.create_task(_lane(f"{worker_id}:t{i}", poll, transcode=True))
        for i in range(os.cpu_count() or 1)
    ]
    lanes.append(asyncio.create_task(_lane(f"{worker_id}:lookup", poll, lookup=True)))
    lanes.append(asyncio.create_task(_lane(f"{worker_id}:files", poll, files=True)))
    lanes.append(asyncio.create_task(_lane(f"{worker_id}:slow", poll, slow=True)))
    lanes.append(asyncio.create_task(_lane(f"{worker_id}:measure", poll, measure=True)))
    next_tick = 0.0
    loop = asyncio.get_running_loop()
    try:
        while True:
            HEARTBEAT.touch()
            try:
                if loop.time() >= next_tick:
                    next_tick = loop.time() + SCHEDULER_SECONDS
                    async with get_sessionmaker()() as db:
                        await scheduler_tick(db)
                        await flush_tick(db)
                        await scrobble_tick(db)
                        await backup_tick(db)
                        await soundcloud_tick(db)
                if not await run_once(worker_id):
                    await asyncio.sleep(poll)
            except Exception:
                # Database unavailable or similar: keep the worker alive and retry.
                log.exception("worker loop error")
                await asyncio.sleep(poll * 5)
    finally:
        stop.set()
        for lane in lanes:
            lane.cancel()
        await watcher


if __name__ == "__main__":
    asyncio.run(main())
