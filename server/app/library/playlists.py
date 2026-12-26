"""Playlists (T5.1, T5.2): manual playlists with ordered entries (duplicates allowed) and smart
playlists evaluated live from a track query. App data only: nothing here touches files."""

from datetime import UTC, datetime
from typing import Any

from sqlalchemy import delete, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.library import query as engine
from app.library.models import (
    Album,
    PersonalMetadata,
    Playlist,
    PlaylistEntry,
    PlaylistFolder,
    Track,
)
from app.library.query import TrackQuery

MAX_ENTRIES = 20_000
MAX_SMART_LIMIT = 10_000
COVERS = 4  # albums in a playlist's default picture


class PlaylistError(Exception):
    """A request that cannot be done; the message is shown to the user."""


async def get(db: AsyncSession, user_id: int, playlist_id: int, *, lock: bool = False) -> Playlist:
    p = await db.get(Playlist, playlist_id, with_for_update=lock)
    if p is None or p.user_id != user_id:
        raise LookupError("No such playlist")
    return p


async def name_taken(db: AsyncSession, user_id: int, name: str, exclude: int | None = None) -> bool:
    q = select(Playlist.id).where(
        Playlist.user_id == user_id, func.lower(Playlist.name) == name.lower()
    )
    if exclude is not None:
        q = q.where(Playlist.id != exclude)
    return (await db.scalar(q.limit(1))) is not None


async def free_name(db: AsyncSession, user_id: int, name: str) -> str:
    """`name`, or `name (2)`, `name (3)`... when taken (imports never overwrite)."""
    out, n = name, 2
    while await name_taken(db, user_id, out):
        out = f"{name} ({n})"
        n += 1
    return out


def smart_query(p: Playlist) -> TrackQuery:
    return TrackQuery.model_validate(p.query or {})


async def count(db: AsyncSession, p: Playlist) -> int:
    if p.kind == "smart":
        q = engine.base_query(p.user_id, smart_query(p)).subquery()
        n = (await db.execute(select(func.count()).select_from(q))).scalar_one()
        return min(n, p.limit) if p.limit else n
    return (
        await db.scalar(
            select(func.count())
            .select_from(PlaylistEntry)
            .join(Track, Track.id == PlaylistEntry.track_id)
            .where(PlaylistEntry.playlist_id == p.id, Track.status == "present")
        )
    ) or 0


async def cover_albums(db: AsyncSession, p: Playlist) -> list[int]:
    """The first albums with a cover, in the playlist's order, for its default picture."""
    has_art = or_(Album.art_folder_image.is_not(None), Album.art_track_id.is_not(None))
    if p.kind == "manual":
        rows = await db.execute(
            select(Track.album_id)
            .join(PlaylistEntry, PlaylistEntry.track_id == Track.id)
            .join(Album, Album.id == Track.album_id)
            .where(PlaylistEntry.playlist_id == p.id, Track.status == "present", has_art)
            .group_by(Track.album_id)
            .order_by(func.min(PlaylistEntry.position))
            .limit(COVERS)
        )
        return [i for i in rows.scalars() if i is not None]
    # shortcut: looks at the first 100 tracks only; look further if smart playlists of long
    # albums show too few covers.
    first, _ = await entries(db, p, 0, 100)
    ids = list(dict.fromkeys(t.album_id for _, t, _ in first if t.album_id))
    found = set((await db.execute(select(Album.id).where(Album.id.in_(ids), has_art))).scalars())
    return [i for i in ids if i in found][:COVERS]


async def entries(
    db: AsyncSession, p: Playlist, offset: int, limit: int
) -> tuple[list[tuple[int | None, Track, PersonalMetadata | None]], int]:
    """(entry id or None for smart rows, track, the owner's personal values), and the total."""
    total = await count(db, p)
    if p.kind == "smart":
        limit = max(0, min(limit, total - offset))
        if not limit:
            return [], total
        rows, _, _ = await engine.run(db, p.user_id, smart_query(p), cursor=None, limit=limit,
                                      offset=offset)  # fmt: skip
        return [(None, t, pm) for t, pm in rows], total
    PM = PersonalMetadata
    rows = (
        await db.execute(
            select(PlaylistEntry.id, Track, PM)
            .join(Track, Track.id == PlaylistEntry.track_id)
            .outerjoin(PM, (PM.track_id == Track.id) & (PM.user_id == p.user_id))
            .where(PlaylistEntry.playlist_id == p.id, Track.status == "present")
            .order_by(PlaylistEntry.position)
            .offset(offset)
            .limit(limit)
        )
    ).all()
    return [(e, t, pm) for e, t, pm in rows], total


async def _all_entries(db: AsyncSession, p: Playlist) -> list[PlaylistEntry]:
    return list(
        (
            await db.execute(
                select(PlaylistEntry)
                .where(PlaylistEntry.playlist_id == p.id)
                .order_by(PlaylistEntry.position, PlaylistEntry.id)
            )
        ).scalars()
    )


def _manual(p: Playlist) -> None:
    if p.kind != "manual":
        raise PlaylistError(
            "A smart playlist's tracks come from its rules; edit the rules instead."
        )


async def _renumber(db: AsyncSession, ids: list[int]) -> None:
    if ids:
        await db.execute(
            update(PlaylistEntry), [{"id": e, "position": i} for i, e in enumerate(ids)]
        )


async def add(
    db: AsyncSession, p: Playlist, track_ids: list[int], at: int | None = None
) -> list[int]:
    """Insert tracks (in order, duplicates kept) at index `at`, or at the end. New entry ids."""
    _manual(p)
    found = set((await db.execute(select(Track.id).where(Track.id.in_(track_ids)))).scalars())
    if missing := [i for i in track_ids if i not in found]:
        raise LookupError(f"No such track: {missing[0]}")
    current = await _all_entries(db, p)
    if len(current) + len(track_ids) > MAX_ENTRIES:
        raise PlaylistError(f"A playlist can hold at most {MAX_ENTRIES:,} tracks.")
    new = [PlaylistEntry(playlist_id=p.id, track_id=t, position=0) for t in track_ids]
    db.add_all(new)
    await db.flush()
    at = len(current) if at is None else max(0, min(at, len(current)))
    order = [e.id for e in current[:at]] + [e.id for e in new] + [e.id for e in current[at:]]
    await _renumber(db, order)
    p.updated_at = datetime.now(UTC)
    return [e.id for e in new]


async def remove(db: AsyncSession, p: Playlist, entry_ids: list[int]) -> int:
    _manual(p)
    result = await db.execute(
        delete(PlaylistEntry).where(
            PlaylistEntry.playlist_id == p.id, PlaylistEntry.id.in_(entry_ids)
        )
    )
    await _renumber(db, [e.id for e in await _all_entries(db, p)])
    p.updated_at = datetime.now(UTC)
    return result.rowcount  # type: ignore[attr-defined]


async def move(db: AsyncSession, p: Playlist, entry_ids: list[int], to: int) -> None:
    """Move entries (kept in their current relative order) so the first lands at index `to` of
    the list without them."""
    _manual(p)
    current = await _all_entries(db, p)
    moving = set(entry_ids)
    if not moving <= {e.id for e in current}:
        raise LookupError("No such entry")
    picked = [e.id for e in current if e.id in moving]
    rest = [e.id for e in current if e.id not in moving]
    to = max(0, min(to, len(rest)))
    await _renumber(db, rest[:to] + picked + rest[to:])
    p.updated_at = datetime.now(UTC)


async def order(db: AsyncSession, p: Playlist, entry_ids: list[int]) -> None:
    """Put the entries in this order. Entries left out (their files are missing, or they were
    added since) stay behind the one they followed."""
    _manual(p)
    named = set(entry_ids)
    current = [e.id for e in await _all_entries(db, p)]
    if len(named) != len(entry_ids) or not named <= set(current):
        raise LookupError("No such entry")
    behind: dict[int | None, list[int]] = {}
    last: int | None = None
    for e in current:
        if e in named:
            last = e
        else:
            behind.setdefault(last, []).append(e)
    await _renumber(
        db, behind.get(None, []) + [x for e in entry_ids for x in (e, *behind.get(e, []))]
    )
    p.updated_at = datetime.now(UTC)


async def already_in(db: AsyncSession, p: Playlist, track_ids: list[int]) -> set[int]:
    """Which of these tracks the playlist already holds."""
    rows = await db.execute(
        select(PlaylistEntry.track_id).where(
            PlaylistEntry.playlist_id == p.id, PlaylistEntry.track_id.in_(track_ids)
        )
    )
    return set(rows.scalars())


async def get_folder(db: AsyncSession, user_id: int, folder_id: int) -> PlaylistFolder:
    f = await db.get(PlaylistFolder, folder_id)
    if f is None or f.user_id != user_id:
        raise LookupError("No such folder")
    return f


async def folder_name_taken(
    db: AsyncSession, user_id: int, name: str, exclude: int | None = None
) -> bool:
    q = select(PlaylistFolder.id).where(
        PlaylistFolder.user_id == user_id, func.lower(PlaylistFolder.name) == name.lower()
    )
    if exclude is not None:
        q = q.where(PlaylistFolder.id != exclude)
    return (await db.scalar(q.limit(1))) is not None


async def put_in_folder(db: AsyncSession, p: Playlist, folder_id: int | None) -> None:
    """Not an edit of the playlist: when it last changed stays."""
    await db.execute(
        update(Playlist)
        .where(Playlist.id == p.id)
        .values(folder_id=folder_id, updated_at=Playlist.updated_at)
    )


async def replace(db: AsyncSession, p: Playlist, track_ids: list[int]) -> bool:
    """Make the playlist hold exactly these tracks in this order (imports). True if it changed."""
    _manual(p)
    current = await _all_entries(db, p)
    if [e.track_id for e in current] == track_ids:
        return False
    await db.execute(delete(PlaylistEntry).where(PlaylistEntry.playlist_id == p.id))
    db.add_all(
        PlaylistEntry(playlist_id=p.id, track_id=t, position=i) for i, t in enumerate(track_ids)
    )
    p.updated_at = datetime.now(UTC)
    await db.flush()
    return True


def check_smart(query: dict[str, Any] | None, limit: int | None) -> dict[str, Any]:
    q = TrackQuery.model_validate(query or {})
    if q.filter is not None:
        engine.compile_filter(q.filter)  # raises a 422 for bad rules
    for key in q.sort:
        engine.sort_expr(key.field)
    if limit is not None and not 1 <= limit <= MAX_SMART_LIMIT:
        raise PlaylistError(f"The limit is from 1 to {MAX_SMART_LIMIT:,}.")
    return q.model_dump(mode="json")
