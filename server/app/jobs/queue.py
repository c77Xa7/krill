"""Postgres-backed job queue (PROJECT.md 4.4)."""

from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import Exists, and_, exists, false, func, or_, select, true, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.config import get_settings
from app.models import Job

TRANSCODE = "transcode"
# Lookups a person waits for in a dialog. They only read other services and draft plans, so a lane
# of their own keeps them from waiting behind a scan.
LOOKUP_JOBS = frozenset({"tag_search", "musicbrainz_lookup"})
# Lookups over the whole library, a request a second: hours, so they have a lane to themselves.
SLOW_JOBS = frozenset({"health_lookup", "find_covers"})
# Decodes every track without gain tags: hours, beside everything else.
MEASURE_JOBS = frozenset({"measure_loudness"})
# Jobs that change files. Only one runs at a time, on any worker (one tagging process at once);
# the others wait in the queue, and the UI shows them as waiting.
FILE_JOBS = frozenset(
    {
        "apply_plan",
        "write_tags",
        "undo",
        "personal_write",
        "personal_migrate",
        "personal_flush",
        "cleanup_folders",
    }
)
# Jobs that read every file. They take minutes, so they let a file job go first: at a checkpoint
# they pause (JobContext.give_way, `progress.paused`) until it is done. Only then is it claimed, so
# the two never touch the files at the same time.
SCAN_JOBS = frozenset({"scan", "hash_tracks"}) | MEASURE_JOBS
# Serialises claims of non-transcode jobs, so two workers never both see no file job running.
CLAIM_LOCK = 0x6B72696C6C  # "krill"


async def enqueue(
    db: AsyncSession,
    type: str,
    payload: dict[str, Any] | None = None,
    *,
    user_id: int | None = None,
    priority: int = 0,
    max_attempts: int = 3,
) -> Job:
    job = Job(
        type=type,
        payload=payload or {},
        user_id=user_id,
        priority=priority,
        max_attempts=max_attempts,
    )
    db.add(job)
    await db.flush()
    return job


def _stale(now: datetime) -> datetime:
    return now - timedelta(seconds=get_settings().job_lease_seconds)


def _running(types: frozenset[str], now: datetime, *, unpaused: bool = False) -> Exists:
    """Is one of these jobs running (on a live worker)?"""
    other = aliased(Job)
    return exists().where(
        other.type.in_(types),
        other.status == "running",
        func.coalesce(other.heartbeat_at, other.started_at) >= _stale(now),
        func.coalesce(other.progress["paused"].as_boolean(), false()).is_(false())
        if unpaused
        else true(),
    )


async def file_job_due(db: AsyncSession) -> bool:
    """Is a file-changing job running, or ready to?"""
    now = datetime.now(UTC)
    ready = exists().where(Job.type.in_(FILE_JOBS), Job.status == "queued", Job.run_after <= now)
    return bool(await db.scalar(select(or_(ready, _running(FILE_JOBS, now)))))


async def resume_scan(db: AsyncSession, job_id: int, *, force: bool = False) -> bool:
    """Take a paused scan's pause off, unless a file job is running (or ready, without `force`).
    Under the claim lock, so no file job starts at the same moment."""
    await db.execute(select(func.pg_advisory_xact_lock(CLAIM_LOCK)))
    now = datetime.now(UTC)
    busy = await db.scalar(select(_running(FILE_JOBS, now))) if force else await file_job_due(db)
    if not busy:
        await db.execute(
            update(Job)
            .where(Job.id == job_id)
            .values(progress=Job.progress.op("-")("paused"), heartbeat_at=now)
        )
    await db.commit()
    return not busy


async def waiting_for(db: AsyncSession, job: Job) -> str | None:
    """What a queued file job waits for: another "change", or a "scan" about to pause for it."""
    if job.status != "queued" or job.type not in FILE_JOBS:
        return None
    now = datetime.now(UTC)
    ahead = exists().where(Job.type.in_(FILE_JOBS), Job.status == "queued", Job.id < job.id)
    if await db.scalar(select(or_(ahead, _running(FILE_JOBS, now)))):
        return "change"
    return "scan" if await db.scalar(select(_running(SCAN_JOBS, now))) else None


async def claim(
    db: AsyncSession,
    worker_id: str,
    *,
    transcode: bool = False,
    lookup: bool = False,
    files: bool = False,
    slow: bool = False,
    measure: bool = False,
) -> Job | None:
    """Claim the next runnable job. Concurrent workers never get the same job.

    A job left 'running' by a crashed worker (stale heartbeat) is claimed again, so
    resumable handlers such as the scanner pick up where they stopped. Transcodes have their
    own lanes (`transcode=True`) so a long scan never holds up playback, and vice versa.
    With `lookup=True` only lookups are claimed, with `files=True` only file-changing jobs
    (FILE_JOBS); the main lane takes those too when it is free. SLOW_JOBS go to `slow=True`
    only, and MEASURE_JOBS to `measure=True`.
    A file-changing job is not claimed while another one, or a scan that has not paused for it, is
    running; nor a scan during one.
    """
    now = datetime.now(UTC)
    if not transcode:
        await db.execute(select(func.pg_advisory_xact_lock(CLAIM_LOCK)))
    stale = _stale(now)
    file_job_running = _running(FILE_JOBS, now)
    next_id = (
        select(Job.id)
        .where(
            (Job.type == TRANSCODE) if transcode else (Job.type != TRANSCODE),
            Job.type.in_(LOOKUP_JOBS) if lookup else true(),
            Job.type.in_(FILE_JOBS) if files else true(),
            Job.type.in_(SLOW_JOBS) if slow else Job.type.not_in(SLOW_JOBS),
            Job.type.in_(MEASURE_JOBS) if measure else Job.type.not_in(MEASURE_JOBS),
            or_(Job.type.not_in(FILE_JOBS | SCAN_JOBS), ~file_job_running),
            or_(Job.type.not_in(FILE_JOBS), ~_running(SCAN_JOBS, now, unpaused=True)),
            or_(
                and_(Job.status == "queued", Job.run_after <= now),
                and_(
                    Job.status == "running",
                    func.coalesce(Job.heartbeat_at, Job.started_at) < stale,
                ),
            ),
        )
        .order_by(Job.priority.desc(), Job.id)
        .limit(1)
        .with_for_update(skip_locked=True)
        .scalar_subquery()
    )
    job = (
        await db.execute(
            update(Job)
            .where(Job.id == next_id)
            .values(
                status="running",
                attempts=Job.attempts + 1,
                locked_by=worker_id,
                progress=Job.progress.op("-")("paused"),  # from a worker that stopped mid-pause
                started_at=now,
                heartbeat_at=now,
            )
            .returning(Job)
        )
    ).scalar_one_or_none()
    await db.commit()
    return job


async def complete(db: AsyncSession, job_id: int, result: dict[str, Any] | None = None) -> None:
    await db.execute(
        update(Job)
        .where(Job.id == job_id)
        .values(status="done", result=result, finished_at=datetime.now(UTC), locked_by=None)
    )
    await db.commit()


async def fail(db: AsyncSession, job: Job, error: str) -> None:
    """Re-queue with back-off while attempts remain, else mark failed."""
    now = datetime.now(UTC)
    if job.attempts < job.max_attempts:
        values: dict[str, Any] = {
            "status": "queued",
            "error": error,
            "locked_by": None,
            "run_after": now + timedelta(seconds=2**job.attempts * 5),
        }
    else:
        values = {"status": "failed", "error": error, "finished_at": now, "locked_by": None}
    await db.execute(update(Job).where(Job.id == job.id).values(**values))
    await db.commit()


async def heartbeat(sessionmaker: Any, job_id: int) -> None:
    """Refresh a running job's lease so it is not reclaimed as stale."""
    async with sessionmaker() as db:
        await db.execute(
            update(Job)
            .where(Job.id == job_id, Job.status == "running")
            .values(heartbeat_at=datetime.now(UTC))
        )
        await db.commit()


async def finish_cancelled(db: AsyncSession, job_id: int) -> None:
    await db.execute(
        update(Job)
        .where(Job.id == job_id)
        .values(status="cancelled", finished_at=datetime.now(UTC), locked_by=None)
    )
    await db.commit()


async def request_cancel(db: AsyncSession, job_id: int) -> bool:
    """Ask a job to stop. Queued jobs are cancelled at once; running ones stop at a checkpoint."""
    job = await db.get(Job, job_id)
    if job is None or job.status not in ("queued", "running"):
        return False
    job.cancel_requested = True
    if job.status == "queued":
        job.status = "cancelled"
        job.finished_at = datetime.now(UTC)
    await db.commit()
    return True
