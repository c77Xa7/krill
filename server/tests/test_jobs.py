import asyncio
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import get_sessionmaker
from app.jobs import context, queue, worker
from app.jobs.context import JobContext
from app.jobs.handlers import HANDLERS, get_handler
from app.models import Job


async def _get(job_id: int) -> Job:
    async with get_sessionmaker()() as s:
        job = await s.get(Job, job_id)
        assert job is not None
        return job


async def test_ping_job_is_picked_up_and_completed(db: AsyncSession) -> None:
    job = await queue.enqueue(db, "ping", {"message": "hello"})
    await db.commit()

    assert await worker.run_once("test-worker") is True

    done = await _get(job.id)
    assert done.status == "done"
    assert done.result == {"pong": "hello"}
    assert done.attempts == 1
    assert done.finished_at is not None
    assert await worker.run_once("test-worker") is False  # queue now empty


async def test_failing_job_is_retried_then_marked_failed(
    db: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def boom(ctx: JobContext) -> dict[str, Any] | None:
        raise RuntimeError("kaboom")

    get_handler("ping")  # load the registry before patching it
    monkeypatch.setitem(HANDLERS, "boom", boom)
    job = await queue.enqueue(db, "boom", max_attempts=2)
    await db.commit()

    await worker.run_once("w")
    first = await _get(job.id)
    assert first.status == "queued"  # re-queued with back-off
    assert first.error and "kaboom" in first.error

    # Skip the back-off delay.
    first.run_after = first.created_at
    async with get_sessionmaker()() as s:
        await s.merge(first)
        await s.commit()

    await worker.run_once("w")
    final = await _get(job.id)
    assert final.status == "failed"
    assert final.attempts == 2


async def test_unknown_job_type_fails_without_retry(db: AsyncSession) -> None:
    job = await queue.enqueue(db, "does-not-exist")
    await db.commit()
    await worker.run_once("w")
    assert (await _get(job.id)).status == "failed"


async def test_concurrent_claims_never_return_the_same_job(db: AsyncSession) -> None:
    first = await queue.enqueue(db, "ping")
    second = await queue.enqueue(db, "ping")
    await db.commit()

    sm = get_sessionmaker()
    async with sm() as a, sm() as b:
        # Hold a's claim open (no commit) so b must skip the locked row.
        await a.begin()
        locked = (
            await a.execute(select(Job).where(Job.id == first.id).with_for_update(skip_locked=True))
        ).scalar_one()
        locked_id = locked.id
        claimed = await queue.claim(b, "b")
        await a.rollback()

    assert locked_id == first.id
    assert claimed is not None and claimed.id == second.id


async def test_long_jobs_keep_their_heartbeat_fresh(
    db: AsyncSession, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """A long job must not look like a dead worker (container health) or a stale lease."""
    monkeypatch.setattr(worker, "HEARTBEAT_SECONDS", 0.05)
    monkeypatch.setattr(worker, "HEARTBEAT", tmp_path / "beat")
    seen: list[Any] = []

    async def slow(ctx: JobContext) -> dict[str, Any] | None:
        for _ in range(3):
            await asyncio.sleep(0.2)
            seen.append(await _get(ctx.job_id))
        return None

    get_handler("ping")
    monkeypatch.setitem(HANDLERS, "slow", slow)
    job = await queue.enqueue(db, "slow")
    await db.commit()

    await worker.run_once("w")

    beats = [j.heartbeat_at for j in seen]
    assert beats == sorted(beats) and len(set(beats)) == 3  # refreshed during the job
    assert (tmp_path / "beat").exists()
    assert (await _get(job.id)).status == "done"


async def test_lookups_do_not_wait_behind_a_long_job(db: AsyncSession) -> None:
    await queue.enqueue(db, "scan")
    search = await queue.enqueue(db, "tag_search")
    await queue.enqueue(db, "hash_tracks")
    await db.commit()
    sm = get_sessionmaker()
    async with sm() as s:
        assert (job := await queue.claim(s, "main")) and job.type == "scan"
    async with sm() as s:
        assert (job := await queue.claim(s, "look", lookup=True)) and job.id == search.id
    async with sm() as s:
        assert await queue.claim(s, "look", lookup=True) is None  # never the other jobs


async def test_a_scan_pauses_for_a_file_change(db: AsyncSession) -> None:
    """The user's change does not wait for a scan: the scan pauses, and carries on after it."""
    scan = await queue.enqueue(db, "scan")
    change = await queue.enqueue(db, "apply_plan", {"plan_id": 1})
    await db.commit()
    sm = get_sessionmaker()

    async def files_lane() -> Job | None:
        async with sm() as s:
            return await queue.claim(s, "files", files=True)

    async with sm() as s:
        assert (job := await queue.claim(s, "main")) and job.id == scan.id
    assert await files_lane() is None  # not beside a scan that is reading files
    async with sm() as s:
        assert await queue.waiting_for(s, await _get(change.id)) == "scan"

    ctx = JobContext(job_id=scan.id, payload={})
    pause = asyncio.create_task(ctx.give_way())
    async with asyncio.timeout(5):
        while (claimed := await files_lane()) is None:  # noqa: ASYNC110
            await asyncio.sleep(0.05)
    assert claimed.id == change.id
    await asyncio.sleep(0.8)
    assert not pause.done()  # paused while the change is made
    async with sm() as s:
        await queue.complete(s, change.id)
    assert await asyncio.wait_for(pause, 5) is True
    assert not ((await _get(scan.id)).progress or {}).get("paused")
    assert await ctx.give_way() is False  # nothing waits now


async def test_a_paused_scan_carries_on_when_nothing_takes_the_change(
    db: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(context, "GIVE_WAY_SECONDS", 0)
    scan = await queue.enqueue(db, "scan")
    await queue.enqueue(db, "write_tags", {"track_id": 1})
    await db.commit()
    async with get_sessionmaker()() as s:
        await queue.claim(s, "main")
    assert await asyncio.wait_for(JobContext(job_id=scan.id, payload={}).give_way(), 5) is True


async def test_only_one_file_changing_job_runs_at_a_time(db: AsyncSession) -> None:
    """One tagging process at once: a second file job waits until the first is done, while
    other jobs still run."""
    first = await queue.enqueue(db, "apply_plan", {"plan_id": 1})
    second = await queue.enqueue(db, "write_tags", {"track_id": 1})
    other = await queue.enqueue(db, "ping")
    await db.commit()

    sm = get_sessionmaker()
    async with sm() as s:
        a = await queue.claim(s, "a")
    async with sm() as s:
        b = await queue.claim(s, "b")
    async with sm() as s:
        assert await queue.claim(s, "c") is None  # the second file job waits
    assert a is not None and a.id == first.id
    assert b is not None and b.id == other.id
    assert (await _get(second.id)).status == "queued"

    async with sm() as s:
        await queue.complete(s, first.id)
    async with sm() as s:
        c = await queue.claim(s, "c")
    assert c is not None and c.id == second.id


@pytest.mark.parametrize("change", [True, False])
async def test_the_watcher_does_not_start_during_a_file_change(
    db: AsyncSession, monkeypatch: pytest.MonkeyPatch, change: bool
) -> None:
    """Starting it can freeze the worker for minutes, long enough to look like a crash."""
    stop, started = asyncio.Event(), asyncio.Event()

    async def watcher(stop: asyncio.Event) -> None:
        started.set()
        await stop.wait()

    monkeypatch.setattr(worker, "watcher_loop", watcher)
    if change:
        await queue.enqueue(db, "write_tags", {"track_id": 1})
        await db.commit()
    task = asyncio.create_task(worker._watch_forever(stop))
    await asyncio.sleep(0.5)
    task.cancel()
    assert started.is_set() is not change
