"""Library health reports (T4.7): problems found in the index, each with a suggested fix.

A fix is never applied here. It names the tracks and the batch operations (or cover art
change) that would repair the finding; the client sends it to the plan endpoints, so every fix
is a change plan. Fixing every finding of a kind at once, deleting duplicates included, is
health_fix.py's; looking many albums up on MusicBrainz is health_mb.py's. Scan errors have no fix:
repairing broken files is out of scope.
"""

from collections import Counter, defaultdict
from typing import Any, Literal

from pydantic import BaseModel, Field
from sqlalchemy import ColumnElement, func, or_, select
from sqlalchemy.dialects.postgresql import aggregate_order_by
from sqlalchemy.ext.asyncio import AsyncSession

from app import settings_service
from app.library import batch, missing_tracks
from app.library.models import Album, ScanError, ScanRun, Track

MAX_PER_KIND = 500
MAX_TRACK_IDS = batch.plans.MAX_ITEMS
# Tags offered to check, with how many tracks lack each; the user can add any other.
COMMON_TAGS = (
    "title", "artist", "album", "albumartist", "genre", "label", "date", "tracknumber",
    "discnumber", "originaldate", "catalognumber", "barcode", "isrc", "media", "composer",
    "conductor", "lyricist", "producer", "remixer", "mood", "style", "grouping", "bpm",
    "initialkey", "language", "copyright", "comment",
)  # fmt: skip
SAME_LENGTH = 2.0  # seconds two files of one song may differ

Kind = Literal[
    "duplicate",
    "missing_tag",
    "missing_track_number",
    "missing_tracks",
    "missing_tracks_musicbrainz",
    "missing_art",
    "album_artist_spelling",
    "mixed_years",
    "mixed_genres",
    "mixed_compilation_flag",
    "scan_error",
]


class Fix(BaseModel):
    """What the client offers: a batch edit (ops may be empty: the user fills in values), or a
    cover art change for the tracks (upload, folder image or MusicBrainz)."""

    kind: Literal["batch", "art"]
    track_ids: list[int]
    ops: list[batch.Op] = Field(default_factory=list)


class Finding(BaseModel):
    kind: Kind
    summary: str
    track_ids: list[int] = Field(default_factory=list)
    album_id: int | None = None
    detail: dict[str, Any] = Field(default_factory=dict)
    fix: Fix | None = None


class HealthReport(BaseModel):
    counts: dict[str, int] = Field(description="Findings per kind, before the per-kind limit")
    findings: list[Finding]
    missing: dict[str, int] = Field(
        description="How many tracks lack each common tag, and each one checked for missing_tag"
    )


def _plural(n: int, word: str) -> str:
    return f"{n:,} {word}{'' if n == 1 else 's'}"


async def album_tracks(db: AsyncSession, album_ids: set[int]) -> dict[int, list[Track]]:
    rows = (
        await db.execute(
            select(Track)
            .where(Track.album_id.in_(album_ids), Track.status == "present")
            .order_by(Track.disc_no.nulls_last(), Track.track_no.nulls_last(), Track.relative_path)
        )
    ).scalars()
    out: dict[int, list[Track]] = defaultdict(list)
    for t in rows:
        assert t.album_id is not None
        out[t.album_id].append(t)
    return out


def _set_most_common(tracks: list[Track], field: str, values: list[str | None]) -> Fix | None:
    common = Counter(v for v in values if v).most_common(1)
    if not common:
        return None
    op = batch.SetOp(op="set", field=field, values=[common[0][0]])
    return Fix(kind="batch", track_ids=[t.id for t in tracks], ops=[op])


async def duplicate_groups(db: AsyncSession) -> list[list[Track]]:
    """Files that are the same track: with identical audio, or the same song on the same album
    (title, artist, album, disc and track number, and length within SAME_LENGTH seconds) in another
    file, usually of another quality."""
    present = Track.status == "present"
    first = func.coalesce(func.nullif(func.trim(Track.album_artist), ""), Track.artist, "")
    song = (
        func.lower(func.trim(Track.title)),
        func.lower(first),
        func.lower(func.coalesce(func.trim(Track.album), "")),
        func.coalesce(Track.disc_no, 1),
        func.coalesce(Track.track_no, 0),
    )
    ids = func.array_agg(aggregate_order_by(Track.id, Track.duration, Track.id))
    same_audio = select(ids).where(present, Track.audio_hash.is_not(None))
    same_song = select(ids).where(
        present, func.trim(Track.title) != "", Track.duration.is_not(None)
    )
    hashed = [
        list(g)
        for g in (
            await db.execute(same_audio.group_by(Track.audio_hash).having(func.count() > 1))
        ).scalars()
    ]
    songs = [
        list(g)
        for g in (await db.execute(same_song.group_by(*song).having(func.count() > 1))).scalars()
    ]
    every = {i for g in hashed + songs for i in g}
    rows = (await db.execute(select(Track).where(Track.id.in_(every)))).scalars()
    by_id = {t.id: t for t in rows}
    for g in list(songs):  # in order of length: split where it jumps
        cut = [
            n
            for n in range(1, len(g))
            if (by_id[g[n]].duration or 0) - (by_id[g[n - 1]].duration or 0) > SAME_LENGTH
        ]
        if cut:
            songs.remove(g)
            songs += [g[a:b] for a, b in zip([0, *cut], [*cut, len(g)], strict=True)]
    # Groups that share a file are one.
    root = {i: i for i in every}

    def top(i: int) -> int:
        while root[i] != i:
            i = root[i]
        return i

    for g in hashed + songs:
        for i in g[1:]:
            root[top(i)] = top(g[0])
    groups: dict[int, list[Track]] = defaultdict(list)
    for i in sorted(every):
        groups[top(i)].append(by_id[i])
    return [
        sorted(g, key=lambda t: t.relative_path)
        for g in sorted(groups.values(), key=lambda g: g[0].id)
        if len(g) > 1
    ]


async def _duplicates(db: AsyncSession) -> list[Finding]:
    from app.library.health_fix import quality_text

    out = []
    for g in await duplicate_groups(db):
        same = len({t.audio_hash for t in g}) == 1 and g[0].audio_hash is not None
        name = next((t.title for t in g if t.title), None)
        out.append(
            Finding(
                kind="duplicate",
                summary=(f"“{name}”: " if name else "")
                + f"{_plural(len(g), 'file')} "
                + ("with identical audio" if same else "of the same track"),
                track_ids=[t.id for t in g],
                detail={
                    "identical": same,
                    "files": [{"path": t.relative_path, "quality": quality_text(t)} for t in g],
                },
            )
        )
    return out


def lacks(field: str) -> ColumnElement[bool]:
    """The tracks without a tag. A track number that is no number counts as none."""
    return Track.track_no.is_(None) if field == "tracknumber" else ~Track.tags.has_key(field)


async def _missing_counts(db: AsyncSession, fields: list[str]) -> dict[str, int]:
    names = list(dict.fromkeys([*COMMON_TAGS, *fields]))
    counts = [func.count().filter(lacks(f)) for f in names]
    row = (await db.execute(select(*counts).where(Track.status == "present"))).one()
    return dict(zip(names, row, strict=True))


async def _missing_tags(db: AsyncSession, fields: list[str]) -> list[Finding]:
    out = []
    for field in fields:
        if field == "tracknumber":
            continue  # reported per album with a renumber fix
        ids = list(
            (
                await db.execute(
                    select(Track.id)
                    .where(Track.status == "present", lacks(field))
                    .order_by(Track.relative_path)
                    .limit(MAX_TRACK_IDS)
                )
            ).scalars()
        )
        if ids:
            out.append(
                Finding(
                    kind="missing_tag",
                    summary=f"{_plural(len(ids), 'track')} without {field}",
                    track_ids=ids,
                    detail={"field": field},
                    fix=Fix(kind="batch", track_ids=ids),
                )
            )
    return out


async def numberless_albums(db: AsyncSession) -> list[list[Track]]:
    """The tracks of every album with a track without a number, then each such track on no album by
    itself."""
    rows = list(
        (
            await db.execute(
                select(Track)
                .where(Track.status == "present", Track.track_no.is_(None))
                .order_by(Track.relative_path)
            )
        ).scalars()
    )
    ids = {t.album_id for t in rows if t.album_id is not None}
    albums = await album_tracks(db, ids)
    return [*(albums[i] for i in sorted(ids)), *([t] for t in rows if t.album_id is None)]


async def _missing_track_numbers(db: AsyncSession) -> list[Finding]:
    rows = list(
        (
            await db.execute(
                select(Track)
                .where(Track.status == "present", Track.track_no.is_(None))
                .order_by(Track.album_id.nulls_last(), Track.relative_path)
            )
        ).scalars()
    )
    album_ids = {t.album_id for t in rows if t.album_id is not None}
    albums = await album_tracks(db, album_ids)
    names = await _album_names(db, album_ids)
    out = []
    for album_id in sorted(album_ids, key=lambda i: names[i].casefold()):
        tracks = sorted(albums[album_id], key=lambda t: (t.disc_no or 1, t.relative_path))
        missing = [t.id for t in tracks if t.track_no is None]
        out.append(
            Finding(
                kind="missing_track_number",
                summary=f"{names[album_id]}: {_plural(len(missing), 'track')} "
                "without a track number",
                track_ids=missing,
                album_id=album_id,
                # Renumber the whole album in file name order, which the user reviews first.
                fix=Fix(
                    kind="batch",
                    track_ids=[t.id for t in tracks],
                    ops=[batch.RenumberOp(op="renumber")],
                ),
            )
        )
    loose = [t.id for t in rows if t.album_id is None]
    if loose:
        out.append(
            Finding(
                kind="missing_track_number",
                summary=f"{_plural(len(loose), 'track')} without a track number or album",
                track_ids=loose,
                fix=Fix(kind="batch", track_ids=loose),
            )
        )
    return out


async def _album_names(db: AsyncSession, ids: set[int]) -> dict[int, str]:
    rows = await db.execute(
        select(Album.id, Album.title, Album.album_artist).where(Album.id.in_(ids))
    )
    return {i: f"“{title}” by {artist}" for i, title, artist in rows}


async def _missing_tracks(db: AsyncSession) -> list[Finding]:
    gaps = await missing_tracks.gaps(db)
    releases = await missing_tracks.from_releases(db)
    names = await _album_names(db, {*gaps, *releases})
    out = []
    for i in sorted(gaps, key=lambda i: names[i].casefold()):
        discs = [
            (f"disc {d}: " if len(gaps[i]) > 1 or d > 1 else "") + missing_tracks.number_ranges(n)
            for d, n in sorted(gaps[i].items())
        ]
        n = sum(map(len, gaps[i].values()))
        out.append(
            Finding(
                kind="missing_tracks",
                summary=f"{names[i]}: track{'' if n == 1 else 's'} {'; '.join(discs)} missing",
                album_id=i,
                detail={"discs": {str(d): n for d, n in gaps[i].items()}},
            )
        )
    for i in sorted(releases, key=lambda i: names[i].casefold()):
        release, lacks = releases[i]
        out.append(
            Finding(
                kind="missing_tracks_musicbrainz",
                summary=f"{names[i]}: {_plural(len(lacks), 'track')} missing",
                album_id=i,
                detail={
                    "url": f"https://musicbrainz.org/release/{release.release_id}",
                    "of": len(release.tracks),
                    "tracks": lacks,
                },
            )
        )
    return out


async def _albums(db: AsyncSession) -> list[Finding]:
    albums = list(
        (
            await db.execute(
                select(Album)
                .where(
                    or_(
                        Album.issues != [],
                        Album.art_track_id.is_(None) & Album.art_folder_image.is_(None),
                    )
                )
                .order_by(Album.album_artist, Album.title, Album.id)
            )
        ).scalars()
    )
    tracks = await album_tracks(db, {a.id for a in albums})
    out: list[Finding] = []
    for a in albums:
        mine = tracks.get(a.id, [])
        ids = [t.id for t in mine]
        name = f"“{a.title}” by {a.album_artist}"
        if a.art_track_id is None and a.art_folder_image is None and mine:
            out.append(
                Finding(
                    kind="missing_art",
                    summary=f"{name} has no cover art",
                    track_ids=ids,
                    album_id=a.id,
                    fix=Fix(kind="art", track_ids=ids),
                )
            )
        for issue in a.issues:
            kind = issue.get("type")
            if kind == "split_album":
                others = await album_tracks(db, set(issue.get("other_album_ids") or []))
                every = mine + [t for ts in others.values() for t in ts]
                out.append(
                    Finding(
                        kind="album_artist_spelling",
                        summary=f"{name} is split by album artist spelling: "
                        + ", ".join(issue.get("album_artists") or []),
                        track_ids=[t.id for t in every],
                        album_id=a.id,
                        detail=issue,
                        fix=_set_most_common(every, "albumartist", [t.album_artist for t in every]),
                    )
                )
            elif kind == "mixed_years":
                out.append(
                    Finding(
                        kind="mixed_years",
                        summary=f"{name} has tracks from different years",
                        track_ids=ids,
                        album_id=a.id,
                        detail=issue,
                        fix=_set_most_common(
                            mine, "date", [str(t.year) if t.year else None for t in mine]
                        ),
                    )
                )
            elif kind == "mixed_genres":
                out.append(
                    Finding(
                        kind="mixed_genres",
                        summary=f"{name} has tracks in different genres",
                        track_ids=ids,
                        album_id=a.id,
                        detail=issue,
                        fix=_set_most_common(mine, "genre", [t.genre for t in mine]),
                    )
                )
            elif kind == "mixed_compilation_flag":
                out.append(
                    Finding(
                        kind="mixed_compilation_flag",
                        summary=f"{name} is marked as a compilation on only some tracks",
                        track_ids=ids,
                        album_id=a.id,
                        detail=issue,
                        fix=Fix(
                            kind="batch",
                            track_ids=ids,
                            ops=[batch.SetOp(op="set", field="compilation", values=["1"])],
                        ),
                    )
                )
    return out


async def _scan_errors(db: AsyncSession) -> list[Finding]:
    latest = (
        select(func.max(ScanRun.id))
        .where(ScanRun.status.in_(["done", "failed", "cancelled"]))
        .group_by(ScanRun.library_root_id)
    )
    rows = (
        await db.execute(
            select(ScanError).where(ScanError.scan_run_id.in_(latest)).order_by(ScanError.id)
        )
    ).scalars()
    return [
        Finding(
            kind="scan_error",
            summary=f"{e.relative_path or 'A library folder'} could not be read",
            detail={"path": e.relative_path, "error": e.error, "scan_run_id": e.scan_run_id},
        )
        for e in rows
    ]


async def report(db: AsyncSession) -> HealthReport:
    fields = list(await settings_service.get(db, "health.required_fields") or [])
    findings = [
        *await _duplicates(db),
        *await _missing_tags(db, fields),
        *(await _missing_track_numbers(db) if "tracknumber" in fields else []),
        *await _missing_tracks(db),
        *await _albums(db),
        *await _scan_errors(db),
    ]
    counts = Counter(f.kind for f in findings)
    kept: list[Finding] = []
    seen: Counter[str] = Counter()
    for f in findings:
        seen[f.kind] += 1
        if seen[f.kind] <= MAX_PER_KIND:
            kept.append(f)
    return HealthReport(
        counts=dict(counts), findings=kept, missing=await _missing_counts(db, fields)
    )
