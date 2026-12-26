"""Change plan review API (T4.1, T4.2): list, page through items, include or exclude, edit new
values, approve (queues the apply job), reject, and undo an applied plan. IDs only."""

from datetime import datetime
from typing import Annotated, Any

from fastapi import APIRouter, HTTPException, Query, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import select

from app.auth import access
from app.auth.deps import CurrentAuth, DbSession
from app.jobs import queue
from app.library import plans, writer
from app.library.models import ChangePlan, ChangePlanItem, ChangeSet, PlanImage, Track
from app.library.schemas import JobOut

router = APIRouter(prefix="/api/plans", tags=["plans"])

Values = list[str] | None


class PlanOut(BaseModel):
    id: int
    source: str
    title: str
    status: str
    options: dict[str, Any]
    job_id: int | None
    result: dict[str, Any]
    created_at: datetime
    counts: dict[str, Any] = Field(
        description="total, included, tracks, by_kind {kind: n}, by_status {status: n}"
    )


class FieldChange(BaseModel):
    old: Values
    new: Values


class PlanItemOut(BaseModel):
    id: int
    track_id: int
    kind: str
    include: bool
    changes: dict[str, FieldChange]
    image_id: int | None
    sidecars: list[list[str]]
    note: str | None
    status: str
    error: str | None
    title: str | None
    artist: str | None
    album: str | None
    path: str


class PlanItemPage(BaseModel):
    items: list[PlanItemOut]
    total: int


class ItemEdit(BaseModel):
    include: bool | None = None
    new: dict[str, Values] | None = Field(
        default=None, description="Field to its new values; only fields the item already changes"
    )


class IncludeRequest(BaseModel):
    include: bool
    item_ids: list[int] | None = Field(default=None, max_length=plans.MAX_ITEMS)


async def plan_out(db: DbSession, plan: ChangePlan) -> PlanOut:
    return PlanOut(
        id=plan.id,
        source=plan.source,
        title=plan.title,
        status=plan.status,
        options=plan.options,
        job_id=plan.job_id,
        result=plan.result,
        created_at=plan.created_at,
        counts=await plans.counts(db, plan.id),
    )


def _item_out(item: ChangePlanItem, t: Track) -> PlanItemOut:
    return PlanItemOut(
        id=item.id,
        track_id=item.track_id,
        kind=item.kind,
        include=item.include,
        changes={f: FieldChange(**c) for f, c in item.changes.items()},
        image_id=item.image_id,
        sidecars=item.sidecars,
        note=item.note,
        status=item.status,
        error=item.error,
        title=t.title,
        artist=t.artist,
        album=t.album,
        path=t.relative_path,
    )


async def _plan(db: DbSession, auth: CurrentAuth, plan_id: int, lock: bool = False) -> ChangePlan:
    try:
        return await plans.get_plan(db, auth[0].id, plan_id, lock=lock)
    except LookupError:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such plan") from None


def _conflict(e: plans.PlanError) -> HTTPException:
    return HTTPException(status.HTTP_409_CONFLICT, str(e))


@router.get("")
async def list_plans(
    auth: CurrentAuth,
    db: DbSession,
    status_: Annotated[str | None, Query(alias="status", max_length=16)] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> list[PlanOut]:
    q = select(ChangePlan).where(ChangePlan.user_id == auth[0].id)
    if status_:
        q = q.where(ChangePlan.status == status_)
    rows = (await db.execute(q.order_by(ChangePlan.id.desc()).limit(limit))).scalars()
    return [await plan_out(db, p) for p in rows]


@router.get("/{plan_id}")
async def get_plan(plan_id: int, auth: CurrentAuth, db: DbSession) -> PlanOut:
    return await plan_out(db, await _plan(db, auth, plan_id))


@router.get("/{plan_id}/items")
async def list_items(
    plan_id: int,
    auth: CurrentAuth,
    db: DbSession,
    offset: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int, Query(ge=1, le=500)] = 200,
) -> PlanItemPage:
    plan = await _plan(db, auth, plan_id)
    rows = (
        await db.execute(
            select(ChangePlanItem, Track)
            .join(Track, Track.id == ChangePlanItem.track_id)
            .where(ChangePlanItem.plan_id == plan.id)
            .order_by(ChangePlanItem.position)
            .offset(offset)
            .limit(limit)
        )
    ).all()
    total = (await plans.counts(db, plan.id))["total"]
    return PlanItemPage(items=[_item_out(i, t) for i, t in rows], total=total)


@router.patch("/{plan_id}/items/{item_id}")
async def edit_item(
    plan_id: int, item_id: int, body: ItemEdit, auth: CurrentAuth, db: DbSession
) -> PlanItemOut:
    plan = await _plan(db, auth, plan_id, lock=True)
    try:
        item = await plans.edit_item(db, plan, item_id, include=body.include, new=body.new)
    except LookupError:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such item") from None
    except plans.PlanError as e:
        raise _conflict(e) from e
    track = await db.get(Track, item.track_id)
    assert track is not None
    out = _item_out(item, track)
    await db.commit()
    return out


@router.post("/{plan_id}/include")
async def set_include(
    plan_id: int, body: IncludeRequest, auth: CurrentAuth, db: DbSession
) -> PlanOut:
    plan = await _plan(db, auth, plan_id, lock=True)
    try:
        await plans.set_include(db, plan, body.include, body.item_ids)
    except plans.PlanError as e:
        raise _conflict(e) from e
    await db.commit()
    return await plan_out(db, plan)


@router.post("/{plan_id}/approve", status_code=status.HTTP_202_ACCEPTED)
async def approve(plan_id: int, auth: CurrentAuth, db: DbSession) -> JobOut:
    """Apply every included item as a job. This is the only way a plan reaches the files."""
    plan = await _plan(db, auth, plan_id, lock=True)
    deletes = select(ChangePlanItem.id).where(
        ChangePlanItem.plan_id == plan.id,
        ChangePlanItem.kind == "trash",
        ChangePlanItem.include.is_(True),
    )
    if await db.scalar(deletes.limit(1)) is not None:
        access.need(auth[0], "delete")
    try:
        job = await plans.approve(db, plan, auth[0].id)
    except plans.PlanError as e:
        raise _conflict(e) from e
    await db.commit()
    return JobOut.model_validate(job, from_attributes=True)


@router.post("/{plan_id}/reject")
async def reject(plan_id: int, auth: CurrentAuth, db: DbSession) -> PlanOut:
    plan = await _plan(db, auth, plan_id, lock=True)
    try:
        await plans.reject(db, plan)
    except plans.PlanError as e:
        raise _conflict(e) from e
    await db.commit()
    return await plan_out(db, plan)


@router.post("/{plan_id}/undo", status_code=status.HTTP_202_ACCEPTED)
async def undo(plan_id: int, auth: CurrentAuth, db: DbSession) -> JobOut:
    """Undo every change the plan's job made, newest first (same as undoing the job)."""
    plan = await _plan(db, auth, plan_id)
    if plan.job_id is None or plan.status in {"draft", "rejected", "applying"}:
        raise HTTPException(status.HTTP_409_CONFLICT, "This plan has no applied changes.")
    left = await db.scalar(
        select(ChangeSet.id)
        .where(ChangeSet.job_id == plan.job_id, ChangeSet.undone_by_id.is_(None))
        .limit(1)
    )
    if left is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "This plan's changes were already undone.")
    if await writer.is_read_only(db):
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "Krill is in read-only mode, so it does not change files. "
            "Turn read-only mode off in Settings first.",
        )
    job = await queue.enqueue(db, "undo", {"job_id": plan.job_id}, user_id=auth[0].id)
    await db.commit()
    return JobOut.model_validate(job, from_attributes=True)


@router.get(
    "/{plan_id}/images/{image_id}",
    response_class=Response,
    responses={200: {"content": {"image/jpeg": {}, "image/png": {}}}},
)
async def image(plan_id: int, image_id: int, auth: CurrentAuth, db: DbSession) -> Response:
    plan = await _plan(db, auth, plan_id)
    img = await db.get(PlanImage, image_id)
    if img is None or img.plan_id != plan.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such image")
    return Response(
        img.data, media_type=img.mime, headers={"Cache-Control": "private, max-age=3600"}
    )
