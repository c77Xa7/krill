"""Transcoding settings, the dashboard of active transcodes, and per-track decisions (M9)."""

from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter
from pydantic import BaseModel, Field
from sqlalchemy import select

from app import settings_service
from app.auth.deps import CurrentAuth, DbSession
from app.library.models import Track
from app.models import Job
from app.stream.router import ClientPrefs, decide, source_label, transcoded_label
from app.transcode import service
from app.transcode.policy import Format, Target

router = APIRouter(prefix="/api/transcode", tags=["transcode"])

_KEYS = {
    "enabled": "transcode.enabled",
    "format": "transcode.format",
    "bitrate": "transcode.bitrate",
    "cache_limit_mb": "transcode.cache_limit_mb",
}


class TranscodeSettings(BaseModel):
    """Server-wide. Format and bitrate are the defaults for clients that set none and for
    Subsonic apps that give only a bit rate limit."""

    enabled: bool
    format: Format
    bitrate: Literal[96, 128, 160, 192, 256, 320]
    cache_limit_mb: Annotated[int, Field(ge=100, le=1_000_000)]


class ActiveTranscode(BaseModel):
    job_id: int
    status: str
    track_id: int
    title: str | None
    artist: str | None
    label: str
    created_at: datetime
    started_at: datetime | None


class TranscodeStatus(BaseModel):
    enabled: bool
    active: list[ActiveTranscode]
    cache_files: int
    cache_bytes: int
    cache_limit_bytes: int


class DecisionsRequest(BaseModel):
    track_ids: Annotated[list[int], Field(max_length=20_000)]
    prefs: ClientPrefs


class Decision(BaseModel):
    track_id: int
    transcoded: bool
    label: str


@router.get("/settings")
async def get_transcode_settings(_: CurrentAuth, db: DbSession) -> TranscodeSettings:
    values = {k: await settings_service.get(db, key) for k, key in _KEYS.items()}
    return TranscodeSettings.model_validate(values)


@router.put("/settings")
async def put_transcode_settings(
    body: TranscodeSettings, _: CurrentAuth, db: DbSession
) -> TranscodeSettings:
    for field, key in _KEYS.items():
        await settings_service.set_value(db, key, getattr(body, field))
    await db.commit()
    if limit := await service.limit_bytes(db):
        service.evict(limit)
    return body


@router.get("/status")
async def transcode_status(_: CurrentAuth, db: DbSession) -> TranscodeStatus:
    """Transcodes queued or running now, and how full the cache is."""
    rows = (
        await db.execute(
            select(Job, Track)
            .join(Track, Track.id == Job.payload["track_id"].as_integer())
            .where(Job.type == service.JOB, Job.status.in_(("queued", "running")))
            .order_by(Job.id)
        )
    ).all()
    active = [
        ActiveTranscode(
            job_id=job.id,
            status=job.status,
            track_id=t.id,
            title=t.title,
            artist=t.artist,
            label=transcoded_label(t, Target(job.payload["format"], int(job.payload["kbps"]))),
            created_at=job.created_at,
            started_at=job.started_at,
        )
        for job, t in rows
    ]
    files, size = service.usage()
    return TranscodeStatus(
        enabled=await service.enabled(db),
        active=active,
        cache_files=files,
        cache_bytes=size,
        cache_limit_bytes=await service.limit_bytes(db),
    )


@router.post("/decisions")
async def transcode_decisions(
    body: DecisionsRequest, _: CurrentAuth, db: DbSession
) -> list[Decision]:
    """Whether each track would be transcoded for a device with these settings, and its label:
    for queue icons and the download dialog. Starts nothing."""
    enabled = await service.enabled(db)
    default = await service.default_target(db)
    tracks = (await db.execute(select(Track).where(Track.id.in_(body.track_ids)))).scalars()
    out: list[Decision] = []
    for t in tracks:
        target = decide(t, body.prefs, enabled, default)
        label = transcoded_label(t, target) if target else source_label(t)
        out.append(Decision(track_id=t.id, transcoded=target is not None, label=label))
    return out
