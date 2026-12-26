"""MusicBee import wizard API (T5.5). The XML is uploaded as the raw request body and stored
under the data folder with a server-made name; each step runs as a job. Value changes reach
tracks only through the change plans the user reviews and approves."""

import contextlib
import os
from datetime import datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, HTTPException, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import select

from app.auth.deps import CurrentAuth, DbSession
from app.jobs import queue
from app.library import musicbee
from app.library.models import ImportRun

router = APIRouter(prefix="/api/imports", tags=["imports"])


class Prefix(BaseModel):
    prefix: str
    count: int
    suggested_root_id: int | None


class Analysis(BaseModel):
    tracks: int
    playlists: int
    without_location: int
    prefixes: list[Prefix]


class Mapping(BaseModel):
    prefix: Annotated[str, Field(min_length=1, max_length=500)]
    root_id: int


class FuzzyRow(BaseModel):
    id: str = Field(description="MusicBee's track ID")
    track_id: int
    location: str | None
    artist: str | None
    album: str | None
    title: str | None
    krill_path: str


class UnmatchedRow(BaseModel):
    id: str
    location: str | None
    artist: str | None
    title: str | None


class MatchOut(BaseModel):
    mappings: list[Mapping]
    matched_count: int
    fuzzy_count: int
    unmatched_count: int
    fuzzy: list[FuzzyRow] = Field(description=f"First {musicbee.MAX_LISTED:,}")
    unmatched: list[UnmatchedRow] = Field(description=f"First {musicbee.MAX_LISTED:,}")


class PlaylistPreview(BaseModel):
    name: str
    tracks: int
    matched: int
    action: Literal["create", "update", "unchanged", "keep"]


class PlanSummary(BaseModel):
    policy: str
    tracks: int = Field(description="Matched tracks considered")
    changes: int = Field(description="Tracks whose values change (plan items)")
    by_field: dict[str, int]
    conflicts: int = Field(description="Values both have that differ")
    dates_added: int
    playlists: list[PlaylistPreview]
    plan_ids: list[int]


class FinishSummary(BaseModel):
    dates_added: int
    playlists: dict[str, int]


class ImportOut(BaseModel):
    id: int
    status: str
    error: str | None
    job_id: int | None
    policy: str | None
    accept_fuzzy: list[str]
    analysis: Analysis | None
    match: MatchOut | None
    plan: PlanSummary | None
    finish: FinishSummary | None
    created_at: datetime
    updated_at: datetime


class MatchRequest(BaseModel):
    mappings: list[Mapping] = Field(max_length=20)


class PlanRequest(BaseModel):
    policy: Literal["musicbee", "krill", "merge"] = "musicbee"
    accept_fuzzy: list[str] = Field(
        default_factory=list, max_length=200_000, description="Fuzzy candidates to use (IDs)"
    )


def _out(run: ImportRun) -> ImportOut:
    s: dict[str, Any] = run.summary or {}
    m = s.get("match")
    return ImportOut(
        id=run.id,
        status=run.status,
        error=run.error,
        job_id=run.job_id,
        policy=run.options.get("policy"),
        accept_fuzzy=run.options.get("accept_fuzzy", []),
        analysis=s.get("analysis"),  # type: ignore[arg-type]
        match=MatchOut.model_validate({k: v for k, v in m.items() if k != "exact"}) if m else None,
        plan=s.get("plan"),  # type: ignore[arg-type]
        finish=s.get("finish"),  # type: ignore[arg-type]
        created_at=run.created_at,
        updated_at=run.updated_at,
    )


async def _get(db: DbSession, auth: CurrentAuth, import_id: int) -> ImportRun:
    run = await db.get(ImportRun, import_id, with_for_update=True)
    if run is None or run.user_id != auth[0].id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such import")
    if run.status in ("uploaded", "analysing", "matching", "planning", "finishing"):
        raise HTTPException(status.HTTP_409_CONFLICT, "This import is busy; wait for it to finish.")
    return run


async def _step(db: DbSession, run: ImportRun, step: str) -> ImportOut:
    job = await queue.enqueue(
        db,
        "musicbee_import",
        {"import_id": run.id, "step": step},
        user_id=run.user_id,
        max_attempts=1,
    )
    run.job_id = job.id
    run.status = {"analyse": "uploaded"}.get(step, musicbee.RUNNING[step])
    await db.commit()
    await db.refresh(run)
    return _out(run)


@router.post(
    "/musicbee",
    status_code=status.HTTP_201_CREATED,
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {"application/xml": {"schema": {"type": "string", "format": "binary"}}},
        }
    },
)
async def upload_musicbee(request: Request, auth: CurrentAuth, db: DbSession) -> ImportOut:
    """Upload MusicBee's iTunes-format library XML (the raw file as the body), then analyse it."""
    if int(request.headers.get("content-length") or 0) > musicbee.MAX_UPLOAD:
        raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "The file is too large.")
    folder = musicbee.imports_dir()
    folder.mkdir(parents=True, exist_ok=True)
    name = musicbee.new_file_name()
    tmp = folder / f".{name}.part"
    size = 0
    try:
        with tmp.open("wb") as f:
            async for chunk in request.stream():
                size += len(chunk)
                if size > musicbee.MAX_UPLOAD:
                    raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "The file is too large.")
                f.write(chunk)
        if not size:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "The file is empty.")
        os.replace(tmp, folder / name)
    finally:
        with contextlib.suppress(FileNotFoundError):
            tmp.unlink()
    run = ImportRun(user_id=auth[0].id, file_name=name)
    db.add(run)
    await db.flush()
    return await _step(db, run, "analyse")


@router.get("")
async def list_imports(auth: CurrentAuth, db: DbSession) -> list[ImportOut]:
    rows = await db.execute(
        select(ImportRun)
        .where(ImportRun.user_id == auth[0].id)
        .order_by(ImportRun.id.desc())
        .limit(20)
    )
    return [_out(r) for r in rows.scalars()]


@router.get("/{import_id}")
async def get_import(import_id: int, auth: CurrentAuth, db: DbSession) -> ImportOut:
    run = await db.get(ImportRun, import_id)
    if run is None or run.user_id != auth[0].id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such import")
    return _out(run)


@router.post("/{import_id}/match", status_code=status.HTTP_202_ACCEPTED)
async def match_import(
    import_id: int, body: MatchRequest, auth: CurrentAuth, db: DbSession
) -> ImportOut:
    """Match tracks with these folder mappings (MusicBee's folder -> a library folder)."""
    run = await _get(db, auth, import_id)
    if not run.summary.get("analysis"):
        raise HTTPException(status.HTTP_409_CONFLICT, "Upload and analyse the file first.")
    run.options = {"mappings": [m.model_dump() for m in body.mappings]}
    return await _step(db, run, "match")


@router.post("/{import_id}/plan", status_code=status.HTTP_202_ACCEPTED)
async def plan_import(
    import_id: int, body: PlanRequest, auth: CurrentAuth, db: DbSession
) -> ImportOut:
    """Work out the changes as plans for review (a dry run: nothing changes yet)."""
    run = await _get(db, auth, import_id)
    if not run.summary.get("match"):
        raise HTTPException(status.HTTP_409_CONFLICT, "Match the tracks first.")
    run.options = {**run.options, "policy": body.policy, "accept_fuzzy": body.accept_fuzzy}
    return await _step(db, run, "plan")


@router.post("/{import_id}/finish", status_code=status.HTTP_202_ACCEPTED)
async def finish_import(import_id: int, auth: CurrentAuth, db: DbSession) -> ImportOut:
    """Create or update the playlists and set dates added (Krill's own data, no file changes)."""
    run = await _get(db, auth, import_id)
    if not run.summary.get("plan"):
        raise HTTPException(status.HTTP_409_CONFLICT, "Review the changes first.")
    return await _step(db, run, "finish")


@router.delete("/{import_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_import(import_id: int, auth: CurrentAuth, db: DbSession) -> None:
    """Forget an import and delete its uploaded file. Applied changes stay (undo in History)."""
    run = await _get(db, auth, import_id)
    with contextlib.suppress(Exception):
        musicbee.file_path(run).unlink(missing_ok=True)
    await db.delete(run)
    await db.commit()
