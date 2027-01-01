"""Library management API: mount folders, roots, settings, scans (T1.1, T1.5, T1.6)."""

import asyncio
import logging
from typing import Annotated

from fastapi import APIRouter, HTTPException, Query, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select

from app import settings_service
from app.auth import access
from app.auth.deps import CurrentAuth, DbSession
from app.jobs import queue
from app.jobs.queue import CLAIM_LOCK, FILE_JOBS
from app.library import flags, folders, health_fix, loudness, online, roots, writer
from app.library import health_report as health
from app.library.health_fix import FixAll, FixPreview
from app.library.health_mb import LookupAll
from app.library.health_report import HealthReport
from app.library.jobs import request_scan
from app.library.models import LibraryRoot, ScanError, ScanRun, Track
from app.library.plans import PlanError
from app.library.plans_api import PlanOut, plan_out
from app.library.schemas import (
    JobOut,
    LibrarySettings,
    LibrarySettingsChange,
    LoudnessOut,
    MountFolder,
    MountListing,
    Page,
    RootCreate,
    RootOut,
    RootRename,
    ScanErrorOut,
    ScanRequest,
    ScanRunOut,
    TrashOut,
)
from app.models import Job

router = APIRouter(prefix="/api/library", tags=["library"])
log = logging.getLogger("krill.trash")

_SETTING_KEYS = {
    "scan_interval_minutes": "library.scan_interval_minutes",
    "watcher_enabled": "library.watcher_enabled",
    "audio_extensions": "library.audio_extensions",
    "folder_art_names": "library.folder_art_names",
    "measure_loudness": loudness.SETTING,
    "online_lyrics": online.LYRICS,
    "online_artists": online.ARTISTS,
    "read_only": "library.read_only",
    "bypass_trash": "library.bypass_trash",
    "organiser_pattern": "organiser.pattern",
    "organiser_max_path_length": "organiser.max_path_length",
    "organiser_auto_on_new": "organiser.auto_on_new",
    "organiser_auto_cleanup": "organiser.auto_cleanup",
    "organiser_auto_convert": "organiser.auto_convert",
    "organiser_auto_convert_from": "organiser.auto_convert_from",
    "organiser_auto_convert_format": "organiser.auto_convert_format",
    "organiser_auto_convert_quality": "organiser.auto_convert_quality",
    "organiser_auto_convert_never_up": "organiser.auto_convert_never_up",
    "musicbrainz_enabled": "musicbrainz.enabled",
    "musicbrainz_contact": "musicbrainz.contact",
    "health_required_fields": "health.required_fields",
}


def _label(rel: str) -> str:
    return f"/{rel}" if rel else "/"


@router.get("/mount-folders")
async def list_mount_folders(_: CurrentAuth, folder_id: str | None = None) -> MountListing:
    """Browse folders under the music mount, for picking a library root."""
    try:
        rel = folders.normalise_rel(folders.verify(folder_id)) if folder_id else ""
        names = folders.list_subfolders(rel)
    except (folders.InvalidFolderId, folders.UnsafePath):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Unknown folder") from None
    except OSError as e:
        raise HTTPException(
            status.HTTP_409_CONFLICT, f"Krill cannot read that folder ({e.strerror or e})."
        ) from None
    parent = rel.rsplit("/", 1)[0] if "/" in rel else ""
    return MountListing(
        folder_id=folders.sign(rel),
        label=_label(rel),
        parent_id=folders.sign(parent) if rel else None,
        children=[
            MountFolder(folder_id=folders.sign(folders.child_rel(rel, n)), name=n) for n in names
        ],
    )


async def _root_out(db: DbSession, root: LibraryRoot) -> RootOut:
    count = (
        await db.execute(
            select(func.count()).where(Track.library_root_id == root.id, Track.status == "present")
        )
    ).scalar_one()
    return RootOut(
        id=root.id,
        name=root.name,
        label=_label(root.rel_path),
        created_at=root.created_at,
        last_scan_at=root.last_scan_at,
        track_count=count,
    )


@router.get("/roots")
async def list_roots(_: CurrentAuth, db: DbSession) -> list[RootOut]:
    return [await _root_out(db, r) for r in await roots.list_roots(db)]


@router.post("/roots", status_code=status.HTTP_201_CREATED)
async def add_root(body: RootCreate, _: CurrentAuth, db: DbSession) -> RootOut:
    try:
        root = await roots.add_root(db, body.folder_id, body.name)
    except roots.RootError as e:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(e)) from None
    await db.commit()
    await db.refresh(root)
    return await _root_out(db, root)


@router.patch("/roots/{root_id}")
async def rename_root(root_id: int, body: RootRename, _: CurrentAuth, db: DbSession) -> RootOut:
    try:
        root = await roots.rename_root(db, root_id, body.name)
    except roots.RootError as e:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(e)) from None
    if root is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Library root not found")
    await db.commit()
    await db.refresh(root)
    return await _root_out(db, root)


@router.delete("/roots/{root_id}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_root(root_id: int, _: CurrentAuth, db: DbSession) -> Response:
    """Forget a root and its tracks in the index. Files are never touched."""
    if not await roots.remove_root(db, root_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Library root not found")
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/settings")
async def get_library_settings(auth: CurrentAuth, db: DbSession) -> LibrarySettings:
    values = {k: await settings_service.get(db, key) for k, key in _SETTING_KEYS.items()}
    if not access.may(auth[0], "edit"):  # for this profile no file changes, whatever the setting
        values["read_only"] = True
    return LibrarySettings.model_validate(values)


@router.put("/settings")
async def put_library_settings(
    body: LibrarySettingsChange, auth: CurrentAuth, db: DbSession
) -> LibrarySettings:
    """Saves the settings that were sent and answers with all of them. A page loaded a while ago
    therefore never puts back an old value of something else, such as read-only mode."""
    for field in body.model_fields_set:
        await settings_service.set_value(db, _SETTING_KEYS[field], getattr(body, field))
    if body.measure_loudness:
        await loudness.enqueue_if_needed(db)
    await db.commit()
    return await get_library_settings(auth, db)


@router.get("/loudness")
async def get_loudness(_: CurrentAuth, db: DbSession) -> LoudnessOut:
    """How far measuring loudness has come."""
    untagged, left = await loudness.counts(db)
    return LoudnessOut(untagged=untagged, left=left)


@router.get("/trash")
async def get_trash(_: CurrentAuth) -> TrashOut:
    """How much is waiting in Krill's trash folder."""
    files, size = await asyncio.to_thread(writer.trash_usage)
    return TrashOut(files=files, bytes=size)


@router.post("/trash/empty")
async def empty_trash(auth: CurrentAuth, db: DbSession) -> TrashOut:
    """Delete everything in Krill's trash folder for good. Undo of those deletes stops working."""
    # Held until this request ends, so no file job starts while the trash is emptied.
    await db.execute(select(func.pg_advisory_xact_lock(CLAIM_LOCK)))
    busy = await db.scalar(
        select(Job.id)
        .where(Job.type.in_(FILE_JOBS), Job.status.in_(("queued", "running")))
        .limit(1)
    )
    if busy is not None:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "Krill is changing files right now. Empty the trash once that job has finished.",
        )
    files, size = await asyncio.to_thread(writer.empty_trash)
    log.info("trash emptied", extra={"user_id": auth[0].id, "files": files, "bytes": size})
    return TrashOut(files=files, bytes=size)


@router.post("/scan", status_code=status.HTTP_202_ACCEPTED)
async def start_scan(body: ScanRequest, auth: CurrentAuth, db: DbSession) -> JobOut:
    """Queue a scan ("Rescan now"). If a scan is already queued or running, that job is returned."""
    if body.root_id is not None and await db.get(LibraryRoot, body.root_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Library root not found")
    job = await request_scan(db, root_id=body.root_id, full=body.full)
    job.user_id = job.user_id or auth[0].id
    await db.commit()
    await db.refresh(job)
    return JobOut.model_validate(job, from_attributes=True)


@router.get("/scan-runs")
async def list_scan_runs(
    _: CurrentAuth, db: DbSession, limit: Annotated[int, Query(ge=1, le=100)] = 20
) -> list[ScanRunOut]:
    rows = await db.execute(select(ScanRun).order_by(ScanRun.id.desc()).limit(limit))
    return [ScanRunOut.model_validate(r, from_attributes=True) for r in rows.scalars()]


@router.get("/scan-runs/{run_id}/errors")
async def list_scan_errors(
    run_id: int,
    _: CurrentAuth,
    db: DbSession,
    cursor: str | None = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
) -> Page[ScanErrorOut]:
    if await db.get(ScanRun, run_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Scan run not found")
    q = select(ScanError).where(ScanError.scan_run_id == run_id)
    if cursor:
        if not cursor.isdigit():
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Invalid cursor")
        q = q.where(ScanError.id > int(cursor))
    rows = list((await db.execute(q.order_by(ScanError.id).limit(limit + 1))).scalars())
    more = len(rows) > limit
    items = [ScanErrorOut.model_validate(r, from_attributes=True) for r in rows[:limit]]
    return Page[ScanErrorOut](items=items, next_cursor=str(items[-1].id) if more else None)


class AlbumFlags(BaseModel):
    id: int
    flags: list[str] = Field(description="Rules broken: Krill's own, and custom:… ids")
    missing: list[str] = Field(description="Which of `fields` a track lacks")


class FlagQuery(BaseModel):
    rules: list[flags.Rule] = Field(default_factory=list, max_length=20)
    fields: list[str] = Field(
        default_factory=list,
        max_length=30,
        description="Tags every track should have, for missing_tags",
    )
    custom: list[flags.CustomRule] = Field(default_factory=list, max_length=flags.MAX_CUSTOM)
    album_id: int | None = Field(default=None, description="Look at this album only")


@router.post("/album-flags")
async def album_flags(body: FlagQuery, auth: CurrentAuth, db: DbSession) -> list[AlbumFlags]:
    """The albums that break the given rules (the issue icon on covers), with which ones. Changes
    nothing: a POST only because the user's own rules hold filters."""
    from app.library.tags_api import FIELD_NAME

    keys = [f.strip().lower() for f in body.fields]
    if any(not FIELD_NAME.match(k) for k in keys):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Invalid field name")
    found, missing = await flags.album_flags(
        db, auth[0].id, set(body.rules), keys, body.custom, body.album_id
    )
    return [AlbumFlags(id=a, flags=r, missing=missing.get(a, [])) for a, r in sorted(found.items())]


@router.get("/health-report")
async def health_report(_: CurrentAuth, db: DbSession) -> HealthReport:
    """Problems in the library, each with a suggested fix to build as a change plan."""
    return await health.report(db)


@router.post("/health-fix/preview")
async def health_fix_preview(body: FixAll, _: CurrentAuth, db: DbSession) -> FixPreview:
    """What fixing every finding of a kind this way would change. Changes nothing."""
    return await health_fix.preview(db, body)


@router.post("/health-fix", status_code=status.HTTP_201_CREATED)
async def create_health_fix(body: FixAll, auth: CurrentAuth, db: DbSession) -> PlanOut:
    """Fix every finding of a kind, or delete the duplicates, as a stored change plan."""
    if body.kind == "duplicate":
        access.need(auth[0], "delete")
    try:
        plan = await health_fix.build_plan(db, auth[0].id, body)
    except PlanError as e:
        raise HTTPException(status.HTTP_409_CONFLICT, str(e)) from e
    await db.commit()
    return await plan_out(db, plan)


@router.post("/find-covers", status_code=status.HTTP_202_ACCEPTED)
async def find_covers(auth: CurrentAuth, db: DbSession) -> JobOut:
    """Look online for a cover for every album without one, as a job; what it finds becomes a plan
    for review. Returns the job already going, if there is one."""
    job = await _running(db, "find_covers")
    if job is None:
        job = await queue.enqueue(db, "find_covers", user_id=auth[0].id, max_attempts=1)
        await db.commit()
    return JobOut.model_validate(job, from_attributes=True)


@router.post("/health-lookup", status_code=status.HTTP_202_ACCEPTED)
async def health_lookup(body: LookupAll, auth: CurrentAuth, db: DbSession) -> JobOut:
    """Look albums up on MusicBrainz as a job: for the tracks they lack, or for values for missing
    tags, which become a plan for review. Returns the job already going, if there is one."""
    if not await settings_service.get(db, "musicbrainz.enabled"):
        raise HTTPException(status.HTTP_409_CONFLICT, "MusicBrainz suggestions are turned off.")
    if not await settings_service.get(db, "musicbrainz.contact"):
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "Add a contact email or URL in Settings first; MusicBrainz asks every app for one.",
        )
    payload = body.model_dump()
    job = await _running(db, "health_lookup")
    if job is not None and job.payload != payload:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "Krill is still looking something else up on MusicBrainz. Wait for it, or stop it.",
        )
    if job is None:
        job = await queue.enqueue(db, "health_lookup", payload, user_id=auth[0].id, max_attempts=1)
        await db.commit()
    return JobOut.model_validate(job, from_attributes=True)


@router.get("/health-lookup")
async def running_health_lookup(_: CurrentAuth, db: DbSession) -> JobOut | None:
    """The lookup that is going on, for its progress after the page was left."""
    job = await _running(db, "health_lookup")
    return JobOut.model_validate(job, from_attributes=True) if job else None


async def _running(db: DbSession, job_type: str) -> Job | None:
    return (
        await db.execute(
            select(Job)
            .where(Job.type == job_type, Job.status.in_(("queued", "running")))
            .order_by(Job.id)
            .limit(1)
        )
    ).scalar_one_or_none()
