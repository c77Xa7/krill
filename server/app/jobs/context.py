import asyncio
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import select, update

from app.db import get_sessionmaker
from app.jobs import queue
from app.models import Job

# How long a paused scan waits for a file job that nothing starts.
GIVE_WAY_SECONDS = 15


class JobCancelled(Exception):
    """Raised by a handler when the user asked the job to stop."""


class JobFailed(Exception):
    """A handler's expected failure: the message is shown to the user and the job is not retried."""


@dataclass
class JobContext:
    job_id: int
    payload: dict[str, Any]
    user_id: int | None = None
    last_progress: dict[str, Any] = field(default_factory=dict[str, Any])
    unclaimed: bool = False  # a file job is ready but no worker starts it: stop waiting for it

    async def progress(self, data: dict[str, Any]) -> None:
        """Publish progress for the UI and refresh the job's heartbeat."""
        self.last_progress = data
        async with get_sessionmaker()() as db:
            await db.execute(
                update(Job)
                .where(Job.id == self.job_id)
                .values(progress=data, heartbeat_at=datetime.now(UTC))
            )
            await db.commit()

    async def check_cancelled(self) -> None:
        async with get_sessionmaker()() as db:
            flag = (
                await db.execute(select(Job.cancel_requested).where(Job.id == self.job_id))
            ).scalar_one_or_none()
        if flag:
            raise JobCancelled

    async def file_job_due(self) -> bool:
        if self.unclaimed:
            return False
        async with get_sessionmaker()() as db:
            return await queue.file_job_due(db)

    async def give_way(self) -> bool:
        """For the jobs that read every file (queue.SCAN_JOBS), at a checkpoint: pause while a job
        that changes files wants to run, so the user does not wait for a scan. True when it did:
        files may have moved since. If no worker takes that job, carry on after a while."""
        if not await self.file_job_due():
            return False
        before = self.last_progress
        await self.progress({**before, "paused": True})
        self.last_progress = before
        started = asyncio.get_running_loop().time()
        while True:
            force = asyncio.get_running_loop().time() - started > GIVE_WAY_SECONDS
            async with get_sessionmaker()() as db:
                if await queue.resume_scan(db, self.job_id, force=force):
                    self.unclaimed = force
                    return True
            await asyncio.sleep(0.5)
            await self.check_cancelled()
