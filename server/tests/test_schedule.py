import asyncio
import shutil
from datetime import UTC, datetime, timedelta
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app import settings_service
from app.jobs import queue
from app.jobs.context import JobContext
from app.library import jobs as library_jobs
from app.library.models import LibraryRoot, Track
from app.library.schedule import scheduler_tick, watcher_loop
from app.models import Job

T0 = datetime(2026, 12, 4, 12, 0, tzinfo=UTC)


async def run_scan(db: AsyncSession, job: Job) -> None:
    await library_jobs.scan(JobContext(job.id, job.payload))
    await queue.complete(db, job.id, None)


async def test_no_roots_or_interval_zero_means_no_scan(db: AsyncSession) -> None:
    assert await scheduler_tick(db, T0) is None
    db.add(LibraryRoot(name="R", rel_path="r"))
    await settings_service.set_value(db, "library.scan_interval_minutes", 0)
    await db.commit()
    assert await scheduler_tick(db, T0) is None


async def test_scheduled_scans_run_on_time_and_pick_up_changes(
    db: AsyncSession, root: LibraryRoot, music: Path
) -> None:
    job = await scheduler_tick(db, T0)
    assert job is not None and job.payload["trigger"] == "schedule"
    assert await scheduler_tick(db, T0 + timedelta(minutes=14)) is None  # not due yet
    await run_scan(db, job)
    count = len((await db.execute(select(Track.id))).all())

    shutil.copyfile(music / "Unsorted/opus tone.opus", music / "Unsorted/new tone.opus")
    later = await scheduler_tick(db, T0 + timedelta(minutes=15))
    assert later is not None and later.id != job.id
    await run_scan(db, later)

    assert len((await db.execute(select(Track.id))).all()) == count + 1


async def test_tick_does_not_stack_scans(db: AsyncSession, root: LibraryRoot) -> None:
    first = await scheduler_tick(db, T0)
    second = await scheduler_tick(db, T0 + timedelta(hours=1))
    assert first is not None and second is not None and first.id == second.id


async def _wait_for_scan_job(db: AsyncSession, seconds: float) -> Job | None:
    for _ in range(int(seconds * 10)):
        db.expire_all()
        job = (await db.execute(select(Job).where(Job.type == "scan"))).scalar_one_or_none()
        if job is not None:
            return job
        await asyncio.sleep(0.1)
    return None


async def test_watcher_queues_a_scan_after_changes(
    db: AsyncSession, root: LibraryRoot, music: Path
) -> None:
    await settings_service.set_value(db, "library.watcher_enabled", True)
    await db.commit()
    stop = asyncio.Event()
    task = asyncio.create_task(watcher_loop(stop, recheck_ms=500, debounce_ms=200))
    try:
        await asyncio.sleep(1)  # let the watcher start
        shutil.copyfile(music / "Unsorted/opus tone.opus", music / "Unsorted/watched.opus")
        job = await _wait_for_scan_job(db, 10)
        assert job is not None and job.payload["trigger"] == "watcher"
    finally:
        stop.set()
        await asyncio.wait_for(task, 5)


async def test_watcher_ignores_changes_while_disabled(
    db: AsyncSession, root: LibraryRoot, music: Path
) -> None:
    stop = asyncio.Event()
    task = asyncio.create_task(watcher_loop(stop, recheck_ms=300, debounce_ms=100))
    try:
        await asyncio.sleep(0.5)
        (music / "Unsorted/ignored.opus").write_bytes(b"x")
        assert await _wait_for_scan_job(db, 1.5) is None
    finally:
        stop.set()
        await asyncio.wait_for(task, 5)
