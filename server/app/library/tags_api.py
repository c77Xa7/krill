"""Tag editing API (T2.3) and change history with undo (T2.2). IDs only; writes run as jobs."""

import asyncio
import re
from datetime import UTC, date, datetime, timedelta
from typing import Annotated, Any, Literal

from fastapi import APIRouter, HTTPException, Query, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import Select, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import CurrentAuth, DbSession
from app.jobs import queue
from app.library import personal, writer
from app.library.models import Album, ChangeSet, TagChange, Track
from app.library.reader import _key
from app.library.schemas import JobOut, Page, PersonalOut
from app.models import Job, User

router = APIRouter(prefix="/api", tags=["tags"])

MAX_FIELDS = 64
MAX_VALUES = 50
MAX_LEN = 1000
LONG_FIELDS = {"lyrics", "comment"}
LONG_LEN = 20000
NUMBER_FIELDS = {"tracknumber", "tracktotal", "discnumber", "disctotal"}
DATE_FIELDS = {"date", "originaldate"}
SINGLE_FIELDS = NUMBER_FIELDS | {"bpm", "compilation"}
# Not editable here: ratings and play statistics go through the personal-metadata service,
# cover art is out of scope for M2, and reader-internal keys are not real tag names.
RESERVED = re.compile(
    r"^(popm:.*|rating|fmps_.*|metadata_block_picture|coverart|coverartmime|covr|"
    r"play_?count|skip_?count|last_?played|loved|" + "|".join(sorted(writer.LOG_NAMES)) + r")$"
)
FIELD_NAME = re.compile(r"^[a-z0-9][a-z0-9_. -]{0,63}$")


def _check_date(v: str) -> None:
    m = re.fullmatch(r"(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?", v)
    if not m:
        raise ValueError("Dates are YYYY, YYYY-MM or YYYY-MM-DD")
    y, mo, d = (int(x) if x else 1 for x in m.groups())
    try:
        date(y, mo, d)
    except ValueError as e:
        raise ValueError(f"{v} is not a real date") from e


def validate_changes(raw: dict[str, list[str] | None]) -> dict[str, list[str] | None]:
    """Field names normalised; values checked for numbers, dates and lengths."""
    if not raw:
        raise ValueError("Nothing to change")
    if len(raw) > MAX_FIELDS:
        raise ValueError(f"At most {MAX_FIELDS} fields per edit")
    out: dict[str, list[str] | None] = {}
    for name, values in raw.items():
        key = _key(name)
        if RESERVED.match(key):
            raise ValueError(f"“{name}” cannot be edited here")
        if not FIELD_NAME.match(key):
            raise ValueError(f"“{name}” is not a valid field name")
        clean = [v.strip() for v in values or [] if v.strip()]
        if not clean:
            out[key] = None
            continue
        if len(clean) > MAX_VALUES:
            raise ValueError(f"{key}: at most {MAX_VALUES} values")
        if key in SINGLE_FIELDS and len(clean) > 1:
            raise ValueError(f"{key} takes one value")
        limit = LONG_LEN if key in LONG_FIELDS else MAX_LEN
        for v in clean:
            if len(v) > limit:
                raise ValueError(f"{key}: values are at most {limit} characters")
            if "\x00" in v or (key not in LONG_FIELDS and re.search(r"[\x01-\x1f]", v)):
                raise ValueError(f"{key}: control characters are not allowed")
        v = clean[0]
        if key in NUMBER_FIELDS and not re.fullmatch(r"[1-9]\d{0,3}", v):
            raise ValueError(f"{key} is a whole number from 1 to 9999")
        if key == "bpm" and not re.fullmatch(r"[1-9]\d{0,2}", v):
            raise ValueError("bpm is a whole number from 1 to 999")
        if key in DATE_FIELDS:
            for one in clean:  # an album of several years can keep them all ("2018; 2019")
                _check_date(one)
        if key == "compilation":
            if v.lower() not in {"1", "0", "true", "false"}:
                raise ValueError("compilation is 1 or 0")
            clean = ["1"] if v.lower() in {"1", "true"} else []
        out[key] = clean or None
    return out


class TagEdit(BaseModel):
    changes: dict[str, list[str] | None] = Field(
        description="Field name to its new values; null or [] removes the field"
    )

    @field_validator("changes")
    @classmethod
    def _valid(cls, v: dict[str, list[str] | None]) -> dict[str, list[str] | None]:
        return validate_changes(v)


class FieldChangeOut(BaseModel):
    field: str
    old_value: list[str] | None
    new_value: list[str] | None


class ChangeSetOut(BaseModel):
    id: int
    track_id: int
    track_title: str | None
    track_file: str
    job_id: int | None
    source: str
    created_at: datetime
    undone_by_id: int | None
    file_written: bool = Field(description="False for database-only personal metadata changes")
    gone: bool = Field(
        description="It deleted the file, which is no longer in Krill's trash (emptied since, or "
        "bypassed), so it cannot be undone"
    )
    changes: list[FieldChangeOut]


def _is_gone(changes: list[FieldChangeOut]) -> bool:
    return any(
        c.field == "delete"
        or (c.field == "trash" and not writer.in_trash((c.new_value or [""])[0]))
        for c in changes
    )


def _job_out(job: Job) -> JobOut:
    return JobOut.model_validate(job, from_attributes=True)


async def _refuse_if_read_only(db: AsyncSession) -> None:
    if await writer.is_read_only(db):
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "Krill is in read-only mode, so it does not change files. "
            "Turn read-only mode off in Settings to edit tags.",
        )


async def _history(db: AsyncSession, sets: list[ChangeSet]) -> list[ChangeSetOut]:
    if not sets:
        return []
    ids = [s.id for s in sets]
    fields: dict[int, list[FieldChangeOut]] = {i: [] for i in ids}
    for c in (
        await db.execute(
            select(TagChange).where(TagChange.change_set_id.in_(ids)).order_by(TagChange.id)
        )
    ).scalars():
        fields[c.change_set_id].append(FieldChangeOut.model_validate(c, from_attributes=True))
    tracks = {
        t.id: t
        for t in (
            await db.execute(select(Track).where(Track.id.in_({s.track_id for s in sets})))
        ).scalars()
    }
    gone = await asyncio.to_thread(
        lambda: {s.id for s in sets if s.undone_by_id is None and _is_gone(fields[s.id])}
    )
    return [
        ChangeSetOut(
            id=s.id,
            track_id=s.track_id,
            track_title=tracks[s.track_id].title,
            track_file=tracks[s.track_id].relative_path.rsplit("/", 1)[-1],
            job_id=s.job_id,
            source=s.source,
            created_at=s.created_at,
            undone_by_id=s.undone_by_id,
            file_written=s.size_after is not None,
            gone=s.id in gone,
            changes=fields[s.id],
        )
        for s in sets
    ]


def _seen_by(user: User, q: Select[ChangeSet]) -> Select[ChangeSet]:
    """The history also says how others rate: all of it is the owner's, others see what they
    changed themselves, and can undo that."""
    return q if user.is_owner else q.where(ChangeSet.user_id == user.id)


@router.post("/tracks/{track_id}/tags", status_code=status.HTTP_202_ACCEPTED)
async def edit_tags(track_id: int, body: TagEdit, auth: CurrentAuth, db: DbSession) -> JobOut:
    """Queue a tag write. Poll the job; its result names the change set when done."""
    if await db.get(Track, track_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Track not found")
    await _refuse_if_read_only(db)
    job = await queue.enqueue(
        db,
        "write_tags",
        {"track_id": track_id, "changes": body.changes},
        user_id=auth[0].id,
        priority=10,  # interactive: ahead of scans
        max_attempts=1,
    )
    await db.commit()
    return _job_out(job)


@router.get("/tags/suggest")
async def suggest_values(
    auth: CurrentAuth,
    db: DbSession,
    field: Annotated[str, Query(min_length=1, max_length=64)],
    prefix: Annotated[str, Query(max_length=200)] = "",
    limit: Annotated[int, Query(ge=1, le=50)] = 10,
) -> list[str]:
    """Values a tag field already has on present tracks that start with `prefix` (without
    case), most used first: the tag editors' suggestions. Spellings that differ only in case
    count as one value, shown as its most common spelling. Genres go on with those of the genre
    list the user chose."""
    from app.library.query import like_escape
    from app.radio import vocab

    key = _key(field)
    if RESERVED.match(key) or not FIELD_NAME.match(key):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, f"“{field}” has no suggestions")
    value = func.trim(func.jsonb_array_elements_text(Track.tags[key])).label("value")
    sub = select(value).where(Track.status == "present", Track.tags.has_key(key)).subquery()
    low = func.lower(sub.c.value)
    rows = await db.execute(
        select(func.mode().within_group(sub.c.value))
        .where(sub.c.value != "", low.like(f"{like_escape(prefix.strip().lower())}%", escape="\\"))
        .group_by(low)
        .order_by(func.count().desc(), low)
        .limit(limit)
    )
    out = list(rows.scalars())
    if key == "genre" and len(out) < limit:
        have, start = {vocab.key(v) for v in out}, vocab.key(prefix)
        listed = await vocab.listed_genres(db, auth[0].id)
        out += [n for k, n in listed.items() if k.startswith(start) and k not in have]
    return out[:limit]


@router.get("/tracks/{track_id}/history")
async def track_history(track_id: int, auth: CurrentAuth, db: DbSession) -> list[ChangeSetOut]:
    q = select(ChangeSet).where(ChangeSet.track_id == track_id).order_by(ChangeSet.id.desc())
    return await _history(db, list((await db.execute(_seen_by(auth[0], q))).scalars()))


@router.get("/history")
async def history(
    auth: CurrentAuth,
    db: DbSession,
    cursor: str | None = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> Page[ChangeSetOut]:
    """Every change, newest first."""
    q = _seen_by(auth[0], select(ChangeSet)).order_by(ChangeSet.id.desc()).limit(limit + 1)
    if cursor:
        if not cursor.isdigit():
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Invalid cursor")
        q = q.where(ChangeSet.id < int(cursor))
    sets = list((await db.execute(q)).scalars())
    nxt = str(sets[limit - 1].id) if len(sets) > limit else None
    return Page[ChangeSetOut](items=await _history(db, sets[:limit]), next_cursor=nxt)


async def _enqueue_undo(db: AsyncSession, payload: dict[str, Any], user_id: int) -> JobOut:
    await _refuse_if_read_only(db)
    job = await queue.enqueue(db, "undo", payload, user_id=user_id, priority=10, max_attempts=1)
    await db.commit()
    return _job_out(job)


@router.post("/change-sets/{change_set_id}/undo", status_code=status.HTTP_202_ACCEPTED)
async def undo_change(change_set_id: int, auth: CurrentAuth, db: DbSession) -> JobOut:
    q = select(ChangeSet).where(ChangeSet.id == change_set_id)
    cs = await db.scalar(_seen_by(auth[0], q))
    if cs is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Change not found")
    if cs.undone_by_id is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "That change was already undone")
    return await _enqueue_undo(db, {"change_set_id": change_set_id}, auth[0].id)


@router.post("/jobs/{job_id}/undo", status_code=status.HTTP_202_ACCEPTED)
async def undo_whole_job(job_id: int, auth: CurrentAuth, db: DbSession) -> JobOut:
    """Undo every change a job made that is not undone yet."""
    left = (
        await db.execute(
            _seen_by(
                auth[0],
                select(ChangeSet).where(
                    ChangeSet.job_id == job_id, ChangeSet.undone_by_id.is_(None)
                ),
            ).limit(1)
        )
    ).first()
    if left is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "That job has no changes to undo")
    return await _enqueue_undo(db, {"job_id": job_id}, auth[0].id)


# --- personal metadata (T2.4) ---------------------------------------------------------------

Mode = Literal["file", "database", "both"]
PersonalField = Literal["rating", "loved", "play_count", "skip_count", "last_played"]


class PersonalEdit(BaseModel):
    """Only the fields sent are changed. rating: 10-100 in steps of 10 (half stars), or null."""

    rating: int | None = Field(default=None, ge=10, le=100, multiple_of=10)
    loved: bool | None = None
    changed_at: datetime | None = Field(
        default=None,
        description="When the change was made, for changes queued offline and sent later "
        "(T11.4). A field changed on the server since then keeps the server's value.",
    )


class PersonalResult(BaseModel):
    values: PersonalOut
    job: JobOut | None = Field(description="The file write, when a field is stored in files")
    note: str | None = None
    kept_server: list[str] = Field(
        default=[], description="Fields that kept a newer value from the server (changed_at)"
    )


class StorageModes(BaseModel):
    rating: Mode
    loved: Mode
    play_count: Mode
    skip_count: Mode
    last_played: Mode


class MigrateRequest(BaseModel):
    field: PersonalField
    direction: Literal["to_files", "to_database"]
    dry_run: bool = True


@router.put("/tracks/{track_id}/personal")
async def set_personal(
    track_id: int, body: PersonalEdit, auth: CurrentAuth, db: DbSession
) -> PersonalResult:
    """Database fields change at once; fields stored in files are written by a job."""
    track = await db.get(Track, track_id)
    if track is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Track not found")
    values = {f: getattr(body, f) for f in body.model_fields_set if f != "changed_at"}
    if "loved" in values and values["loved"] is None:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "loved is true or false")
    if not values:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Nothing to change")
    user_id = auth[0].id
    at = body.changed_at
    kept: list[str] = []
    if at is not None:
        at = at if at.tzinfo else at.replace(tzinfo=UTC)
        if at > datetime.now(UTC) + timedelta(minutes=5):
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT, "That time is in the future."
            )
        values, kept = await personal.latest_wins(db, track_id, user_id, values, at)
    job_id, note = None, None
    try:
        if values:
            job_id, note = await personal.update(db, track, user_id, values, changed_at=at)
    except personal.PersonalError as e:
        raise HTTPException(status.HTTP_409_CONFLICT, str(e)) from None
    await db.commit()
    job = await db.get(Job, job_id) if job_id else None
    return PersonalResult(
        values=PersonalOut(**await personal.db_values(db, user_id, track_id)),
        job=_job_out(job) if job else None,
        note=note,
        kept_server=kept,
    )


class AlbumRating(BaseModel):
    rating: int | None = Field(
        ge=10, le=100, multiple_of=10, description="10-100 in half stars, or null to clear it"
    )


@router.put("/albums/{album_id}/rating")
async def set_album_rating(
    album_id: int, body: AlbumRating, auth: CurrentAuth, db: DbSession
) -> AlbumRating:
    """The album's own rating, apart from its tracks' (decision 167). No file changes."""
    if await db.get(Album, album_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Album not found")
    await personal.set_album_rating(db, auth[0].id, album_id, body.rating)
    await db.commit()
    return body


@router.get("/personal/settings")
async def get_storage_modes(_: CurrentAuth, db: DbSession) -> StorageModes:
    return StorageModes.model_validate(await personal.modes(db))


@router.put("/personal/settings")
async def put_storage_modes(body: StorageModes, _: CurrentAuth, db: DbSession) -> StorageModes:
    """Changing a mode moves no values: run a migration (dry run first) to copy them."""
    await personal.set_modes(db, body.model_dump())
    await db.commit()
    return StorageModes.model_validate(await personal.modes(db))


@router.post("/personal/migrate", status_code=status.HTTP_202_ACCEPTED)
async def migrate_personal(body: MigrateRequest, auth: CurrentAuth, db: DbSession) -> JobOut:
    """Copy one field's values into files or into the database. A dry run changes nothing and
    lists every change in the job result."""
    if body.direction == "to_files" and not body.dry_run:
        await _refuse_if_read_only(db)
    job = await queue.enqueue(
        db, "personal_migrate", body.model_dump(), user_id=auth[0].id, max_attempts=1
    )
    await db.commit()
    return _job_out(job)
