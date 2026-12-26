from fastapi import APIRouter, HTTPException, status

from app.auth.deps import CurrentAuth, DbSession
from app.jobs import queue
from app.library import plans
from app.library.schemas import JobOut
from app.models import Job

router = APIRouter(prefix="/api/jobs", tags=["jobs"])


@router.get("/{job_id}")
async def get_job(job_id: int, _: CurrentAuth, db: DbSession) -> JobOut:
    job = await db.get(Job, job_id)
    if job is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Job not found")
    out = JobOut.model_validate(job, from_attributes=True)
    return out.model_copy(update={"waiting_for": await queue.waiting_for(db, job)})


@router.post("/{job_id}/cancel")
async def cancel_job(job_id: int, auth: CurrentAuth, db: DbSession) -> JobOut:
    """Queued jobs stop at once; running ones stop at their next checkpoint. The owner can stop any,
    others their own."""
    job = await db.get(Job, job_id)
    if job is None or not (auth[0].is_owner or job.user_id == auth[0].id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Job not found")
    if not await queue.request_cancel(db, job_id):
        raise HTTPException(status.HTTP_409_CONFLICT, "That job has already finished")
    await db.refresh(job)
    if job.type == "apply_plan" and job.status == "cancelled":  # it never started
        await plans.close_cancelled(db, job.payload["plan_id"], {})
        await db.refresh(job)
    return JobOut.model_validate(job, from_attributes=True)
