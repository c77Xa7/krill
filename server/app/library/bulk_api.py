"""Building change plans (M4): batch tag edits (T4.3), the organiser (T4.4) and cover art
(T4.5). These endpoints only store a plan for review; approving it in plans_api is the only way
it reaches the files. IDs only: clients never send paths."""

import base64
import binascii
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field

from app import settings_service
from app.assistant.guard import refuse_if_assistant
from app.auth import access
from app.auth.deps import CurrentAuth, DbSession
from app.jobs import queue
from app.library import (
    bandcamp,
    batch,
    convert,
    cover,
    delete,
    organise,
    plans,
    remove_tags,
    writer,
)
from app.library.models import Album, Track
from app.library.plans_api import PlanOut, plan_out
from app.library.schemas import JobOut
from app.transcode.convert import FORMATS, ConvertError
from app.transcode.convert import Target as ConvertTarget

router = APIRouter(prefix="/api", tags=["plans"])

PREVIEW_LIMIT = 50


def _conflict(e: Exception) -> HTTPException:
    return HTTPException(status.HTTP_409_CONFLICT, str(e))


async def _tracks(db: DbSession, user_id: int, target: batch.Target) -> list[Track]:
    try:
        tracks = await batch.resolve_target(db, user_id, target)
    except plans.PlanError as e:
        raise _conflict(e) from e
    if not tracks:
        raise _conflict(plans.PlanError("No tracks match, so there is nothing to change."))
    return tracks


@router.post("/plans/batch", status_code=status.HTTP_201_CREATED)
async def create_batch_plan(body: batch.BatchRequest, auth: CurrentAuth, db: DbSession) -> PlanOut:
    """Batch tag edit as a plan for review (set, clear, replace, case, renumber, copy)."""
    try:
        plan = await batch.build_plan(db, auth[0].id, body)
    except plans.PlanError as e:
        raise _conflict(e) from e
    await db.commit()
    return await plan_out(db, plan)


class BatchCount(BaseModel):
    tracks: int = Field(description="Tracks the operations would change")


@router.post("/plans/batch/count")
async def count_batch(body: batch.BatchRequest, auth: CurrentAuth, db: DbSession) -> BatchCount:
    """How many tracks a batch edit would change, without storing a plan."""
    try:
        return BatchCount(tracks=await batch.count_changes(db, auth[0].id, body))
    except plans.PlanError as e:
        raise _conflict(e) from e


class OrganiseRequest(BaseModel):
    target: batch.Target
    pattern: str | None = Field(
        default=None, max_length=500, description="Leave out to use the pattern from Settings"
    )
    cleanup_empty: bool = Field(default=False, description="Remove folders the moves leave empty")


class OrganisePreviewRow(BaseModel):
    track_id: int
    old: str
    new: str
    notes: list[str]


async def _pattern(db: DbSession, pattern: str | None) -> str:
    pattern = pattern or await settings_service.get(db, "organiser.pattern")
    assert isinstance(pattern, str)
    try:
        organise.check_pattern(pattern)
    except organise.PatternError as e:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(e)) from e
    return pattern


@router.post("/organise/preview")
async def organise_preview(
    body: OrganiseRequest, auth: CurrentAuth, db: DbSession
) -> list[OrganisePreviewRow]:
    """Where the pattern would put the first 50 target tracks. Changes nothing."""
    pattern = await _pattern(db, body.pattern)
    tracks = await _tracks(db, auth[0].id, body.target)
    try:
        rows = await organise.preview(db, tracks[:PREVIEW_LIMIT], pattern)
    except plans.PlanError as e:
        raise _conflict(e) from e
    return [OrganisePreviewRow.model_validate(r) for r in rows]


@router.post("/plans/organise", status_code=status.HTTP_201_CREATED)
async def create_organise_plan(body: OrganiseRequest, auth: CurrentAuth, db: DbSession) -> PlanOut:
    """Move and rename files from their tags, as a plan for review."""
    pattern = await _pattern(db, body.pattern)
    tracks = await _tracks(db, auth[0].id, body.target)
    try:
        plan = await organise.build_plan(
            db, auth[0].id, tracks, pattern, cleanup_empty=body.cleanup_empty
        )
    except plans.PlanError as e:
        raise _conflict(e) from e
    await db.commit()
    return await plan_out(db, plan)


class ArtRequest(BaseModel):
    target: batch.Target
    source: Literal["upload", "folder", "remove"] = Field(
        description="upload: image_base64; folder: each album's folder image; remove: no cover"
    )
    image_base64: str | None = Field(
        default=None,
        max_length=(plans.MAX_IMAGE_BYTES * 4) // 3 + 4,
        description="JPEG or PNG, at most 10 MB, for source=upload",
    )
    save_as: str | None = Field(
        default=None,
        max_length=128,
        description="Also save the image in each folder under this name, like cover.jpg",
    )


@router.post("/plans/art", status_code=status.HTTP_201_CREATED)
async def create_art_plan(body: ArtRequest, auth: CurrentAuth, db: DbSession) -> PlanOut:
    """Set or remove embedded cover art (and optionally a folder image), as a plan for review."""
    tracks = await _tracks(db, auth[0].id, body.target)
    try:
        if body.source == "upload":
            if not body.image_base64:
                raise plans.PlanError("Choose an image to upload.")
            try:
                data = base64.b64decode(body.image_base64, validate=True)
            except (binascii.Error, ValueError) as e:
                raise plans.PlanError("The image upload is damaged.") from e
            mime, _, _ = plans.check_image(data)
            if body.save_as:
                cover.check_save_as(body.save_as, mime)
            changes: list[tuple[Track, bytes | None]] = [(t, data) for t in tracks]
            title = "Set cover art"
        elif body.source == "folder":
            if body.save_as:
                raise plans.PlanError("The folder image is already in the folder.")
            found = await cover.folder_images(db, tracks)
            if not found:
                raise plans.PlanError("None of these albums has a folder image.")
            changes = [(t, found[t.id]) for t in tracks if t.id in found]
            title = "Embed folder images"
        else:
            changes = [(t, None) for t in tracks]
            title = "Remove cover art"
        plan = await cover.build_plan(
            db, auth[0].id, changes, save_as=body.save_as if body.source == "upload" else None,
            title=f"{title} ({len(changes):,} track{'s' if len(changes) != 1 else ''})",
        )  # fmt: skip
    except plans.PlanError as e:
        raise _conflict(e) from e
    await db.commit()
    return await plan_out(db, plan)


class MusicBrainzRequest(BaseModel):
    include_art: bool = Field(default=True, description="Also suggest the Cover Art Archive front")
    release_id: str | None = Field(
        default=None,
        pattern=r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
        description="A release the user chose from a tag search; else Krill finds one",
    )


class BandcampRequest(BaseModel):
    url: str = Field(max_length=500, description="A Bandcamp album page address")
    include_art: bool = Field(default=True, description="Also suggest the album's cover")
    page: str | None = Field(
        default=None,
        max_length=bandcamp.MAX_PAGE_BYTES,
        description="The album page's HTML, copied from the user's own browser when Bandcamp "
        "refuses Krill's requests; read instead of fetching the page",
    )


class TagSearchRequest(BaseModel):
    artist: str | None = Field(default=None, max_length=300, description="Default: album artist")
    album: str | None = Field(default=None, max_length=300, description="Default: album title")


@router.post("/albums/{album_id}/tag-search", status_code=status.HTTP_202_ACCEPTED)
async def tag_search(
    album_id: int, body: TagSearchRequest, auth: CurrentAuth, db: DbSession
) -> JobOut:
    """Search MusicBrainz for releases matching the album, as a job; its result
    lists candidates to choose from (MusicBee's Auto-Tag by Album)."""
    if await db.get(Album, album_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such album")
    job = await queue.enqueue(
        db,
        "tag_search",
        {"album_id": album_id, "artist": body.artist, "album": body.album},
        user_id=auth[0].id,
        max_attempts=1,
    )
    await db.commit()
    return JobOut.model_validate(job, from_attributes=True)


@router.post("/albums/{album_id}/bandcamp", status_code=status.HTTP_202_ACCEPTED)
async def bandcamp_lookup(
    album_id: int, body: BandcampRequest, auth: CurrentAuth, db: DbSession
) -> JobOut:
    """Read a Bandcamp album page as a job; its result names the plan to review."""
    if await db.get(Album, album_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such album")
    if not await settings_service.get(db, "bandcamp.enabled"):
        raise HTTPException(status.HTTP_409_CONFLICT, "Bandcamp suggestions are turned off.")
    payload: dict[str, Any] = {"album_id": album_id, "include_art": body.include_art}
    try:
        payload["url"] = url = bandcamp.check_album_url(body.url)
        if body.page:
            payload["data"] = bandcamp.pasted_page(body.page, url)
    except bandcamp.BandcampError as e:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(e)) from e
    job = await queue.enqueue(
        db,
        "bandcamp_lookup",
        payload,
        user_id=auth[0].id,
        max_attempts=1,
    )
    await db.commit()
    return JobOut.model_validate(job, from_attributes=True)


@router.post("/albums/{album_id}/musicbrainz", status_code=status.HTTP_202_ACCEPTED)
async def musicbrainz_lookup(
    album_id: int, body: MusicBrainzRequest, auth: CurrentAuth, db: DbSession
) -> JobOut:
    """Look the album up on MusicBrainz as a job; its result names the plan to review."""
    if await db.get(Album, album_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such album")
    if not await settings_service.get(db, "musicbrainz.enabled"):
        raise HTTPException(status.HTTP_409_CONFLICT, "MusicBrainz suggestions are turned off.")
    if not await settings_service.get(db, "musicbrainz.contact"):
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "Add a contact email or URL in Settings first; MusicBrainz asks every app for one.",
        )
    job = await queue.enqueue(
        db,
        "musicbrainz_lookup",
        {"album_id": album_id, "include_art": body.include_art, "release_id": body.release_id},
        user_id=auth[0].id,
        max_attempts=1,
    )
    await db.commit()
    return JobOut.model_validate(job, from_attributes=True)


class ConvertFormat(BaseModel):
    format: str
    label: str
    qualities: list[str] = Field(description="The first is the default")
    lossless: bool


@router.get("/convert/formats")
async def convert_formats(auth: CurrentAuth) -> list[ConvertFormat]:
    """The formats and qualities Krill converts to (MP3 qualities "v0"/"v2" are VBR, Vorbis
    "q6" is quality 6, FLAC "8" is the compression level)."""
    return [
        ConvertFormat(format=k, label=v.label, qualities=list(v.qualities), lossless=v.lossless)
        for k, v in FORMATS.items()
    ]


class ConvertRequest(BaseModel):
    target: batch.Target
    format: str = Field(max_length=16)
    quality: str | None = Field(default=None, max_length=16)
    destination: Literal["source", "folder"] = Field(
        default="source", description="Next to each original, or into `root_id` by `pattern`"
    )
    root_id: int | None = Field(default=None, description="Library folder, with destination=folder")
    pattern: str | None = Field(
        default=None, max_length=500, description="Organiser pattern; Settings' when left out"
    )
    delete_originals: bool = Field(
        default=False, description="Move each original to the trash once its copy is written"
    )


@router.post("/plans/convert", status_code=status.HTTP_201_CREATED)
async def create_convert_plan(body: ConvertRequest, auth: CurrentAuth, db: DbSession) -> PlanOut:
    """Convert files to another format, as a plan for review."""
    if body.delete_originals:
        access.need(auth[0], "delete")
    try:
        target = ConvertTarget.of(body.format, body.quality)
    except ConvertError as e:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(e)) from e
    tracks = await _tracks(db, auth[0].id, body.target)
    try:
        plan = await convert.build_plan(
            db,
            auth[0].id,
            tracks,
            target,
            destination=body.destination,
            root_id=body.root_id,
            pattern=body.pattern,
            delete_originals=body.delete_originals,
        )
    except plans.PlanError as e:
        raise _conflict(e) from e
    await db.commit()
    return await plan_out(db, plan)


class ConvertLibraryRequest(BaseModel):
    format: str = Field(max_length=16)
    quality: str | None = Field(default=None, max_length=16)
    never_up: bool = Field(
        default=True, description="Never convert up in bitrate (each file keeps a lower bitrate)"
    )
    delete_originals: bool = Field(
        default=False, description="Move each original to the trash once its copy is written"
    )


@router.post("/plans/convert-library", status_code=status.HTTP_201_CREATED)
async def create_convert_library_plans(
    body: ConvertLibraryRequest, auth: CurrentAuth, db: DbSession
) -> list[PlanOut]:
    """Convert the whole library, each file next to its original, as one or more plans (as many
    as the plan size limit needs). Each plan's options.left_out is how many files were left out
    (already in the format, could only go up, or already converted)."""
    try:
        target = ConvertTarget.of(body.format, body.quality)
    except ConvertError as e:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(e)) from e
    try:
        built = await convert.build_library_plans(
            db,
            auth[0].id,
            target,
            never_up=body.never_up,
            delete_originals=body.delete_originals,
        )
    except plans.PlanError as e:
        raise _conflict(e) from e
    await db.commit()
    return [await plan_out(db, p) for p in built]


@router.get("/library/tags")
async def list_library_tags(auth: CurrentAuth, db: DbSession) -> list[remove_tags.LibraryTag]:
    """Every tag the library's files have and that can be removed, most used first."""
    return await remove_tags.library_tags(db)


@router.post("/plans/remove-tags/count")
async def count_remove_tags(
    body: remove_tags.RemoveTagsRequest, auth: CurrentAuth, db: DbSession
) -> BatchCount:
    """How many files have any of these tags."""
    try:
        return BatchCount(tracks=await remove_tags.count(db, body))
    except plans.PlanError as e:
        raise _conflict(e) from e


@router.post("/plans/remove-tags", status_code=status.HTTP_201_CREATED)
async def create_remove_tags_plans(
    body: remove_tags.RemoveTagsRequest, auth: CurrentAuth, db: DbSession
) -> list[PlanOut]:
    """Remove these tags from every file that has them, as one or more plans (as many as the plan
    size limit needs)."""
    try:
        built = await remove_tags.build_plans(db, auth[0].id, body)
    except plans.PlanError as e:
        raise _conflict(e) from e
    await db.commit()
    return [await plan_out(db, p) for p in built]


class DeleteRequest(BaseModel):
    target: batch.Target
    cleanup_folders: bool = Field(
        default=True,
        description="Remove folders left with no audio; their leftovers go to the trash too",
    )


class CleanupFoldersRequest(BaseModel):
    dry_run: bool = Field(default=True, description="Only list the folders; change nothing")


@router.post("/folders/cleanup", status_code=status.HTTP_202_ACCEPTED)
async def cleanup_folders(body: CleanupFoldersRequest, auth: CurrentAuth, db: DbSession) -> JobOut:
    """Remove folders in the library folders that hold no audio, as a job (the rule the cleanup
    after organising uses; leftover files go to Krill's trash). Run a dry run first: its result
    lists the folders, and the user's own client then starts the real run."""
    if not body.dry_run:
        refuse_if_assistant()
    if not body.dry_run and await writer.is_read_only(db):
        raise _conflict(plans.PlanError("Krill is in read-only mode, so it does not change files."))
    job = await queue.enqueue(
        db, "cleanup_folders", {"dry_run": body.dry_run}, user_id=auth[0].id, max_attempts=1
    )
    await db.commit()
    return JobOut.model_validate(job, from_attributes=True)


@router.post("/plans/delete", status_code=status.HTTP_201_CREATED)
async def create_delete_plan(body: DeleteRequest, auth: CurrentAuth, db: DbSession) -> PlanOut:
    """Delete tracks (their files go to Krill's trash folder), as a plan for review."""
    tracks = await _tracks(db, auth[0].id, body.target)
    try:
        plan = await delete.build_plan(db, auth[0].id, tracks, cleanup_folders=body.cleanup_folders)
    except plans.PlanError as e:
        raise _conflict(e) from e
    await db.commit()
    return await plan_out(db, plan)
