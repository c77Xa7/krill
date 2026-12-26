"""Personal metadata service: ratings and play statistics (PROJECT.md 6.3, T2.4).

Every rating and statistics change goes through this module (CLAUDE.md rule 2). Each field
has a storage mode:
- database: only the personal_metadata table; files are never touched for the field.
- file: written to the file through the safe writer; the table mirrors the file.
- both: written to the file and the table.

Conflict rule for file/both, applied when a scan re-reads a file: if the file changed outside
Krill since Krill's last write (or is new), the file value wins and the change is logged;
otherwise the database value is written to the file again. Krill never removes a value from a
file on its own: an empty database value never overwrites a file value.

File conventions (provisional until checked against the owner's MusicBee files, T2.0):
- MP3: rating in ID3 POPM (byte 1/64/128/196/255 for 1-5 stars, MusicBee's half-star bytes
  13/54/118/186/242); an existing POPM frame is updated, else one for Windows Media Player.
- FLAC, Ogg, Opus: Vorbis RATING 0-100. MP4: freeform ----:com.apple.iTunes:RATING 0-100.
- Other fields, all formats: LOVED (1), PLAY_COUNT, SKIP_COUNT, LAST_PLAYED (ISO 8601) as
  ID3 TXXX, Vorbis comments or MP4 freeform atoms.
"""

from collections import Counter, defaultdict
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import SmallInteger, func, literal, select
from sqlalchemy import update as sql_update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app import settings_service
from app.assistant.guard import refuse_if_assistant
from app.db import get_sessionmaker
from app.jobs import queue
from app.jobs.context import JobContext, JobFailed
from app.library import writer
from app.library.models import ChangeSet, PersonalMetadata, TagChange, Track
from app.models import User

FIELDS = ("rating", "loved", "play_count", "skip_count", "last_played")
# Fields whose last change time is kept, so a change sent later from an offline phone loses to a
# newer one (T11.4: latest change wins).
STAMPED = ("rating", "loved")
MODES = ("file", "database", "both")
SETTING = "personal.storage_modes"
WMP_KEY = "popm:windows_media_player_9_series"
# Half-star rating (0-100) to POPM byte, as MusicBee and Windows Media Player write them.
_POPM_BYTES = {
    10: 13, 20: 1, 30: 54, 40: 64, 50: 118, 60: 128, 70: 186, 80: 196, 90: 242, 100: 255,
}  # fmt: skip
_POPM_RATING = {b: r for r, b in _POPM_BYTES.items()}
_DEFAULTS: dict[str, Any] = {
    "rating": None,
    "loved": False,
    "play_count": 0,
    "skip_count": 0,
    "last_played": None,
}
_MAX_DRY_RUN_ITEMS = 5000

Values = dict[str, Any]


class PersonalError(Exception):
    """A change that cannot be made; the message is shown to the user."""


# --- modes -------------------------------------------------------------------------------


async def modes(db: AsyncSession) -> dict[str, str]:
    return dict(await settings_service.get(db, SETTING))


async def modes_for(db: AsyncSession, user_id: int) -> dict[str, str]:
    """Where this user's values are kept. A file has room for one person's rating and counts, the
    owner's; those of other profiles are only in the database (PROJECT.md decision 191)."""
    if user_id == await owner_id(db):
        return await modes(db)
    return dict.fromkeys(FIELDS, "database")


async def set_modes(db: AsyncSession, new: dict[str, str]) -> None:
    current = await modes(db)
    for field, mode in new.items():
        if field not in FIELDS or mode not in MODES:
            raise PersonalError(f"Unknown storage mode {field}={mode}")
        current[field] = mode
    await settings_service.set_value(db, SETTING, current)


async def owner_id(db: AsyncSession) -> int | None:
    """Personal metadata found in files belongs to the server's owner."""
    return await db.scalar(select(User.id).order_by(User.is_owner.desc(), User.id).limit(1))


# --- conversions -------------------------------------------------------------------------


def _popm_rating(byte: int) -> int | None:
    if byte in _POPM_RATING:
        return _POPM_RATING[byte]
    if byte <= 0:
        return None
    for limit, rating in ((31, 20), (95, 40), (159, 60), (223, 80)):
        if byte <= limit:
            return rating
    return 100


def _int(values: list[str] | None) -> int | None:
    try:
        return int(float(values[0])) if values else None
    except ValueError:
        return None


def file_value(field: str, tags: dict[str, list[str]]) -> Any:
    """A field's value as stored in a file's tags (the reader's tag dict), or its default."""
    if field == "rating":
        popm = sorted(k for k in tags if k.startswith("popm:"))
        if popm:
            byte = _int(tags[popm[0]])
            return _popm_rating(byte) if byte is not None else None
        raw = _int(tags.get("rating"))
        if raw is None or raw <= 0:
            return None
        return min(100, round(raw / 10) * 10) or None
    if field == "loved":
        return bool(tags.get("loved")) and tags["loved"][0].strip().lower() in {"1", "true"}
    if field in ("play_count", "skip_count"):
        return max(0, _int(tags.get(field)) or 0)
    if field == "last_played":
        try:
            raw = tags.get("last_played")
            return datetime.fromisoformat(raw[0]) if raw else None
        except ValueError:
            return None
    raise KeyError(field)


def as_strings(field: str, value: Any) -> list[str] | None:
    """The change-log (and file) form of a value; None for the default (absent) value."""
    if value is None or value == _DEFAULTS[field]:
        return None
    if field == "loved":
        return ["1"]
    if field == "last_played":
        return [value.astimezone(UTC).isoformat(timespec="seconds")]
    return [str(value)]


def from_strings(field: str, values: list[str] | None) -> Any:
    if values is None:
        return _DEFAULTS[field]
    if field == "loved":
        return True
    if field == "last_played":
        return datetime.fromisoformat(values[0])
    return int(values[0])


def file_changes(field: str, value: Any, track: Track) -> dict[str, list[str] | None]:
    """The raw tag changes that store one field in this track's file."""
    if field == "rating" and track.format == "mp3":
        keys = sorted(k for k in track.tags if k.startswith("popm:")) or [WMP_KEY]
        byte = _POPM_BYTES[value] if value else None
        return {k: [str(byte)] if byte else None for k in keys}
    return {field: as_strings(field, value)}


def _same(field: str, a: Any, b: Any) -> bool:
    return as_strings(field, a) == as_strings(field, b)


# --- database ----------------------------------------------------------------------------


async def db_values(db: AsyncSession, user_id: int, track_id: int) -> Values:
    row = (
        await db.execute(
            select(PersonalMetadata).where(
                PersonalMetadata.user_id == user_id, PersonalMetadata.track_id == track_id
            )
        )
    ).scalar_one_or_none()
    return {f: getattr(row, f) for f in FIELDS} if row else dict(_DEFAULTS)


async def _store(
    db: AsyncSession, user_id: int, track_id: int, values: Values, at: datetime | None = None
) -> None:
    stamps = {f"{f}_changed_at": at or datetime.now(UTC) for f in values if f in STAMPED}
    values = {**values, **stamps}
    stmt = insert(PersonalMetadata).values(user_id=user_id, track_id=track_id, **values)
    await db.execute(
        stmt.on_conflict_do_update(
            index_elements=["user_id", "track_id"],
            set_={**{f: stmt.excluded[f] for f in values}, "updated_at": func.now()},
        )
    )


async def set_in_database(
    db: AsyncSession,
    track_id: int,
    user_id: int,
    values: Values,
    *,
    source: str,
    job_id: int | None = None,
    log: bool = True,
    at: datetime | None = None,
) -> ChangeSet | None:
    """Change the database copy only, logged as a database-only change set.

    `at` is when the change was made, if not now (a change queued offline, T11.4).
    """
    refuse_if_assistant()
    old = await db_values(db, user_id, track_id)
    changed = {f: v for f, v in values.items() if not _same(f, old[f], v)}
    if not changed:
        return None
    await _store(db, user_id, track_id, changed, at)
    if not log:
        return None
    cs = ChangeSet(track_id=track_id, user_id=user_id, job_id=job_id, source=source)
    db.add(cs)
    await db.flush()
    for f, v in changed.items():
        db.add(
            TagChange(
                change_set_id=cs.id,
                field=f,
                old_value=as_strings(f, old[f]),
                new_value=as_strings(f, v),
            )
        )
    await db.flush()
    return cs


async def write_to_file(
    db: AsyncSession,
    track: Track,
    user_id: int,
    values: Values,
    *,
    source: str,
    job_id: int | None = None,
    at: datetime | None = None,
) -> ChangeSet:
    """Store fields in the file through the safe writer, then mirror them in the database."""
    raw: dict[str, list[str] | None] = {}
    for f, v in values.items():
        raw |= file_changes(f, v, track)
    result = await writer.write_tags(db, track, raw, source=source, user_id=user_id, job_id=job_id)
    await set_in_database(db, track.id, user_id, values, source=source, log=False, at=at)
    return result.change_set


async def sync_from_file(db: AsyncSession, track: Track, user_id: int, fields: list[str]) -> None:
    """After an undo restored these fields in a file: the database copy follows the file."""
    m = await modes(db)
    values = {f: file_value(f, track.tags) for f in fields if m[f] != "database"}
    await set_in_database(db, track.id, user_id, values, source="undo", log=False)


async def undo_database_change(
    db: AsyncSession, cs: ChangeSet, fields: list[TagChange], *, job_id: int | None
) -> ChangeSet:
    """Undo a database-only change set; refuses if the values changed since."""
    user_id = cs.user_id or await owner_id(db)
    if user_id is None:
        raise writer.WriteError("No user owns these values.")
    now = await db_values(db, user_id, cs.track_id)
    if any(as_strings(c.field, now[c.field]) != c.new_value for c in fields):
        raise writer.FileChanged("These values changed since this edit, so it cannot be undone.")
    undo = await set_in_database(
        db,
        cs.track_id,
        user_id,
        {c.field: from_strings(c.field, c.old_value) for c in fields},
        source="undo",
        job_id=job_id,
    )
    if undo is None:
        raise writer.WriteError("Nothing to undo.")
    return undo


# --- album ratings (decision 167) --------------------------------------------------------


async def album_ratings(db: AsyncSession, user_id: int, album_ids: list[int]) -> dict[int, int]:
    """Album id -> its rating, for the rated ones."""
    rows = await db.execute(
        select(Track.album_id, func.max(PersonalMetadata.album_rating))
        .join(PersonalMetadata, PersonalMetadata.track_id == Track.id)
        .where(
            Track.album_id.in_(album_ids),
            Track.status == "present",
            PersonalMetadata.user_id == user_id,
            PersonalMetadata.album_rating.is_not(None),
        )
        .group_by(Track.album_id)
    )
    return {a: r for a, r in rows if a is not None and r is not None}


async def set_album_rating(
    db: AsyncSession, user_id: int, album_id: int, rating: int | None
) -> None:
    """The album's own rating, on every one of its tracks. Database only: files never change."""
    refuse_if_assistant()
    tracks = select(Track.id).where(Track.album_id == album_id, Track.status == "present")
    if rating is None:
        await db.execute(
            sql_update(PersonalMetadata)
            .where(PersonalMetadata.user_id == user_id, PersonalMetadata.track_id.in_(tracks))
            # updated_at orders the loved tracks: this is no change to one.
            .values(album_rating=None, updated_at=PersonalMetadata.updated_at)
        )
        return
    stmt = insert(PersonalMetadata).from_select(
        ["user_id", "track_id", "album_rating"],
        tracks.with_only_columns(literal(user_id), Track.id, literal(rating, SmallInteger)),
        include_defaults=False,
    )
    await db.execute(
        stmt.on_conflict_do_update(
            index_elements=["user_id", "track_id"],
            set_={"album_rating": stmt.excluded.album_rating},
        )
    )


async def join_albums(db: AsyncSession, joined: dict[int, set[int]]) -> None:
    """Tracks that moved to another album (album id -> their ids): they take the rating of the
    tracks already there. A new album, as when its name was edited, keeps what they bring."""
    rated: dict[tuple[int, int], dict[int, int]] = defaultdict(dict)
    rows = await db.execute(
        select(
            PersonalMetadata.user_id,
            Track.album_id,
            Track.id,
            PersonalMetadata.album_rating,
        )
        .join(PersonalMetadata, PersonalMetadata.track_id == Track.id)
        .where(
            Track.album_id.in_(joined),
            Track.status == "present",
            PersonalMetadata.album_rating.is_not(None),
        )
    )
    for user_id, album_id, track_id, rating in rows:
        if album_id is not None and rating is not None:
            rated[(user_id, album_id)][track_id] = rating
    if not rated:
        return
    members: dict[int, set[int]] = defaultdict(set)
    for album_id, track_id in await db.execute(
        select(Track.album_id, Track.id).where(
            Track.album_id.in_({a for _, a in rated}), Track.status == "present"
        )
    ):
        if album_id is not None:
            members[album_id].add(track_id)
    for (user_id, album_id), values in rated.items():
        decide = members[album_id] - joined[album_id]
        found = Counter(r for t, r in values.items() if not decide or t in decide)
        rating = found.most_common(1)[0][0] if found else None
        if set(values) != members[album_id] or set(values.values()) != {rating}:
            await set_album_rating(db, user_id, album_id, rating)


# --- user changes ------------------------------------------------------------------------


async def latest_wins(
    db: AsyncSession, track_id: int, user_id: int, values: Values, changed_at: datetime
) -> tuple[Values, list[str]]:
    """A change made offline at `changed_at` (T11.4): fields changed on the server since then
    keep the server's value. Both values are logged (old: the offline value, new: the value
    kept), so undoing that entry applies the offline value after all.

    Returns the values still to apply and the fields where the server's value was kept.
    """
    row = (
        await db.execute(
            select(PersonalMetadata).where(
                PersonalMetadata.user_id == user_id, PersonalMetadata.track_id == track_id
            )
        )
    ).scalar_one_or_none()
    kept: Values = {}
    for f, v in values.items():
        since = getattr(row, f"{f}_changed_at", None) if row and f in STAMPED else None
        if since is not None and since > changed_at and not _same(f, getattr(row, f), v):
            kept[f] = getattr(row, f)
    if kept:
        cs = ChangeSet(track_id=track_id, user_id=user_id, source="offline")
        db.add(cs)
        await db.flush()
        for f, v in kept.items():
            db.add(
                TagChange(
                    change_set_id=cs.id,
                    field=f,
                    old_value=as_strings(f, values[f]),
                    new_value=as_strings(f, v),
                )
            )
        await db.flush()
    return {f: v for f, v in values.items() if f not in kept}, sorted(kept)


async def update(
    db: AsyncSession,
    track: Track,
    user_id: int,
    values: Values,
    *,
    changed_at: datetime | None = None,
) -> tuple[int | None, str | None]:
    """A user's change (rating, loved, ...). Database parts apply now; file parts are queued.

    `changed_at` marks a change made offline and sent later; see latest_wins (the caller has
    already dropped the fields that lost). Returns (job id of the file write or None, note for
    the user or None). The caller commits.
    """
    m = await modes_for(db, user_id)
    now = {f: v for f, v in values.items() if m[f] == "database"}
    later = {f: v for f, v in values.items() if m[f] != "database"}
    note = None
    if later and await writer.is_read_only(db):
        if any(m[f] == "file" for f in later):
            raise PersonalError(
                "Krill is in read-only mode and these values are stored only in files. "
                "Turn read-only mode off in Settings, or store them in the database."
            )
        now |= later  # both: keep the database copy; the file catches up on a full scan
        later = {}
        note = "Saved in Krill only: read-only mode is on, so the file was not changed."
    source = "offline" if changed_at else "user"
    if now:
        await set_in_database(db, track.id, user_id, now, source=source, at=changed_at)
    if not later:
        return None, note
    payload: dict[str, Any] = {
        "track_id": track.id,
        "values": {f: as_strings(f, v) for f, v in later.items()},
    }
    if changed_at:
        payload["at"] = changed_at.isoformat()
    job = await queue.enqueue(
        db, "personal_write", payload, user_id=user_id, priority=10, max_attempts=1
    )
    return job.id, note


async def personal_write_job(ctx: JobContext) -> dict[str, Any]:
    """Payload: track_id + values (strings), or track_ids to re-write database values (scan)."""
    sm = get_sessionmaker()
    if "track_id" in ctx.payload:
        async with sm() as db:
            track = await db.get(Track, ctx.payload["track_id"])
            if track is None:
                raise JobFailed("The track is no longer in the library.")
            user_id = ctx.user_id or await owner_id(db)
            assert user_id is not None
            values = {f: from_strings(f, v) for f, v in ctx.payload["values"].items()}
            at = datetime.fromisoformat(ctx.payload["at"]) if "at" in ctx.payload else None
            try:
                cs = await write_to_file(
                    db, track, user_id, values, source="user", job_id=ctx.job_id, at=at
                )
            except writer.WriteError as e:
                raise JobFailed(str(e)) from e
            await db.commit()
            return {"track_id": track.id, "change_set_id": cs.id}

    failed: list[dict[str, Any]] = []
    ids = ctx.payload["track_ids"]
    for i, tid in enumerate(ids):
        await ctx.check_cancelled()
        async with sm() as db:
            m = await modes(db)
            track, user_id = await db.get(Track, tid), await owner_id(db)
            if track is None or user_id is None:
                continue
            want = await db_values(db, user_id, tid)
            values = {
                f: want[f]
                for f in FIELDS
                if m[f] == "both"
                and as_strings(f, want[f]) is not None
                and not _same(f, want[f], file_value(f, track.tags))
            }
            if not values:
                continue
            try:
                await write_to_file(db, track, user_id, values, source="system", job_id=ctx.job_id)
                await db.commit()
            except writer.WriteError as e:
                await db.rollback()
                failed.append({"track_id": tid, "error": str(e)})
        await ctx.progress({"done": i + 1, "total": len(ids)})
    return {"written": len(ids) - len(failed), "failed": failed}


# --- scans -------------------------------------------------------------------------------


async def reconcile(db: AsyncSession, track_ids: list[int], changed_outside: set[int]) -> list[int]:
    """Apply the conflict rule to tracks a scan just re-read.

    `changed_outside` are tracks that are new or whose file changed since Krill last saw it.
    Returns tracks whose database values must be written back to their files.
    """
    m = await modes(db)
    fields = [f for f in FIELDS if m[f] != "database"]
    user_id = await owner_id(db)
    if not fields or user_id is None or not track_ids:
        return []
    tracks = (await db.execute(select(Track).where(Track.id.in_(track_ids)))).scalars()
    rows = {
        r.track_id: r
        for r in (
            await db.execute(
                select(PersonalMetadata).where(
                    PersonalMetadata.user_id == user_id, PersonalMetadata.track_id.in_(track_ids)
                )
            )
        ).scalars()
    }
    rewrite: list[int] = []
    for t in tracks:
        row = rows.get(t.id)
        take: Values = {}
        log: Values = {}
        for f in fields:
            fv = file_value(f, t.tags)
            dv = getattr(row, f) if row else _DEFAULTS[f]
            if _same(f, fv, dv):
                continue
            if m[f] == "file" or t.id in changed_outside or as_strings(f, dv) is None:
                take[f] = fv
                if as_strings(f, dv) is not None:
                    log[f] = fv  # a real conflict: record both values
            else:
                rewrite.append(t.id)
        if log:
            await set_in_database(db, t.id, user_id, log, source="system")
        rest = {f: v for f, v in take.items() if f not in log}
        if rest:
            await set_in_database(db, t.id, user_id, rest, source="system", log=False)
    return sorted(set(rewrite))


# --- migration between modes -------------------------------------------------------------


async def personal_migrate_job(ctx: JobContext) -> dict[str, Any]:
    """Payload: field, direction (to_files | to_database), dry_run.

    to_files writes database values into files (never removing a file value);
    to_database imports file values into the database. A dry run lists the exact changes.
    """
    field, direction = ctx.payload["field"], ctx.payload["direction"]
    dry_run = bool(ctx.payload.get("dry_run", True))
    sm = get_sessionmaker()
    async with sm() as db:
        user_id = await owner_id(db)  # whoever asks: files hold the owner's values
        if user_id is None:
            raise JobFailed("There is no user yet.")
        rows = (
            await db.execute(
                select(Track, PersonalMetadata)
                .outerjoin(
                    PersonalMetadata,
                    (PersonalMetadata.track_id == Track.id) & (PersonalMetadata.user_id == user_id),
                )
                .where(Track.status == "present")
                .order_by(Track.id)
            )
        ).all()
        plan: list[dict[str, Any]] = []
        for track, row in rows:
            fv = file_value(field, track.tags)
            dv = getattr(row, field) if row else _DEFAULTS[field]
            new, old = (dv, fv) if direction == "to_files" else (fv, dv)
            if _same(field, new, old) or as_strings(field, new) is None:
                continue  # nothing to copy, and never remove a value
            plan.append(
                {
                    "track_id": track.id,
                    "title": track.title,
                    "file": track.relative_path.rsplit("/", 1)[-1],
                    "from": as_strings(field, old),
                    "to": as_strings(field, new),
                }
            )
        if dry_run:
            return {
                "dry_run": True,
                "total": len(plan),
                "changes": plan[:_MAX_DRY_RUN_ITEMS],
                "truncated": len(plan) > _MAX_DRY_RUN_ITEMS,
            }
        if direction == "to_files" and plan and await writer.is_read_only(db):
            raise JobFailed("Krill is in read-only mode, so it does not change files.")

    failed: list[dict[str, Any]] = []
    for i, item in enumerate(plan):
        await ctx.check_cancelled()
        async with sm() as db:
            value = from_strings(field, item["to"])
            try:
                if direction == "to_files":
                    track = await db.get(Track, item["track_id"])
                    assert track is not None
                    await write_to_file(
                        db, track, user_id, {field: value}, source="system", job_id=ctx.job_id
                    )
                else:
                    await set_in_database(
                        db,
                        item["track_id"],
                        user_id,
                        {field: value},
                        source="system",
                        job_id=ctx.job_id,
                    )
                await db.commit()
            except writer.WriteError as e:
                await db.rollback()
                failed.append({"track_id": item["track_id"], "error": str(e)})
        if i % 50 == 0 or i == len(plan) - 1:
            await ctx.progress({"done": i + 1, "total": len(plan)})
    return {
        "dry_run": False,
        "total": len(plan),
        "applied": len(plan) - len(failed),
        "failed": failed,
    }
