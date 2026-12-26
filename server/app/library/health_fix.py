"""Fixing every finding of one kind at once (Health): the user picks how in a dialog, which first
shows how many files it changes; then it is a stored change plan like any other, logged and
undoable. Nothing is written here."""

import re
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from pathlib import PurePosixPath
from typing import Literal

from pydantic import BaseModel, Field, model_validator
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app import settings_service
from app.library import batch, delete, health_report, plans
from app.library.models import Album, ChangePlan, PlaylistEntry, Track
from app.transcode.policy import is_lossless

FixKind = Literal[
    "mixed_years",
    "mixed_genres",
    "mixed_compilation_flag",
    "missing_track_number",
    "missing_tag",
    "duplicate",
]
CHOICES: dict[str, set[str]] = {
    "mixed_years": {"highest", "lowest", "all"},
    "mixed_genres": {"first", "last", "all"},
    "mixed_compilation_flag": {"add", "remove"},
    "missing_track_number": {"filename"},
    "missing_tag": {"filename"},  # titles; the other tags come from MusicBrainz (health_mb.py)
    "duplicate": {"higher", "lower"},
}


class FixAll(BaseModel):
    kind: FixKind
    choice: Literal[
        "highest", "lowest", "all", "first", "last", "add", "remove", "filename", "higher", "lower"
    ] = Field(
        description="mixed_years: highest, lowest, all. mixed_genres: first, last, all. "
        "mixed_compilation_flag: add, remove. missing_track_number and missing_tag (titles): "
        "filename. duplicate: keep the higher or lower quality file, or with `bitrate` where to "
        "look when no copy has that one"
    )
    bitrate: int | None = Field(
        default=None,
        ge=32,
        le=512,
        description="duplicate: keep the copy at this bitrate, in kbps. When there is none, the "
        "nearest one above it (choice higher; lossless counts as above every bitrate) or below it "
        "(lower), then the nearest on the other side",
    )
    across_albums: bool = Field(
        default=False,
        description="duplicate: also delete copies that belong to different albums",
    )

    @model_validator(mode="after")
    def _fits(self) -> "FixAll":
        if self.choice not in CHOICES[self.kind]:
            raise ValueError(f"{self.choice} is not a way to fix {self.kind}")
        if self.bitrate is not None and self.kind != "duplicate":
            raise ValueError(f"{self.kind} has no bitrate")
        return self


@dataclass
class Built:
    edits: list[tuple[Track, dict[str, list[str] | None]]] = field(default_factory=list)
    trash: list[tuple[Track, Track]] = field(default_factory=list)  # a copy, and the one kept
    left: int = 0  # tracks (or groups of copies) this choice cannot fix


# --- file names ----------------------------------------------------------------------------

_SEP = r"[\s._\-\u2013\u2014)\]]"
_LEAD = re.compile(rf"^\s*[\[(]?(?:(\d{{1,2}})[-.](?=\d))?(\d{{1,3}})(?:{_SEP}+(.*))?$")
_MIDDLE = re.compile(rf"^.*\s[-\u2013\u2014]\s(\d{{1,3}}){_SEP}+(.+)$")


def parse_name(path: str) -> tuple[int | None, int | None, str]:
    """(disc, track number, title) from a file name: "03 - Song", "1-03 Song" and
    "Artist - 03 - Song"; without a number, (None, None, the whole name)."""
    stem = PurePosixPath(path).stem.strip()
    if " " not in stem:
        stem = stem.replace("_", " ")
    if m := _LEAD.match(stem):
        disc, number, rest = m.groups()
        if int(number):
            return (int(disc) if disc else None), int(number), (rest or "").strip() or stem
    if (m := _MIDDLE.match(stem)) and int(m.group(1)):
        return None, int(m.group(1)), m.group(2).strip()
    return None, None, stem


def title_from_name(t: Track) -> str:
    """The file name as a title. A leading number goes when it is the track's own, so
    "99 Luftballons" on track 4 keeps it."""
    _, number, title = parse_name(t.relative_path)
    if number is not None and t.track_no in (None, number):
        return title
    return PurePosixPath(t.relative_path).stem


def numbers_from_names(tracks: list[Track]) -> dict[int, tuple[int | None, int]]:
    """Track id -> (disc, number) for an album's tracks without a number. A number another track of
    that disc has, or that two names share, is no track number: those stay as they are."""
    taken: Counter[tuple[int, int]] = Counter(
        (t.disc_no or 1, t.track_no) for t in tracks if t.track_no is not None
    )
    found: dict[int, tuple[int | None, int]] = {}
    for t in tracks:
        if t.track_no is None:
            disc, number, _ = parse_name(t.relative_path)
            if number is not None:
                found[t.id] = (disc, number)
                taken[(t.disc_no or disc or 1, number)] += 1
    by_id = {t.id: t for t in tracks}
    return {i: v for i, v in found.items() if taken[(by_id[i].disc_no or v[0] or 1, v[1])] == 1}


# --- duplicates ----------------------------------------------------------------------------


def quality(t: Track) -> tuple[int, int]:
    """How good a file's audio is: lossless above lossy, then its resolution or bitrate."""
    if is_lossless(t.format, t.codec):
        return 1, (t.sample_rate or 0) * (t.bit_depth or 16)
    return 0, t.bitrate or 0


def quality_text(t: Track) -> str:
    name = (t.codec if t.codec == "alac" else t.format or "").upper()
    if is_lossless(t.format, t.codec):
        depth = f" {t.bit_depth}-bit" if t.bit_depth else ""
        return f"{name}{depth}" + (f" {t.sample_rate / 1000:g} kHz" if t.sample_rate else "")
    return f"{name} {round(t.bitrate / 1000)} kbps" if t.bitrate else name


def _wanted(t: Track, higher: bool, kbps: int | None) -> tuple[int, int]:
    """How much a copy is the one to keep: by quality, or by how near it is to a bitrate."""
    lossless, amount = quality(t)
    if kbps is None:
        sign = 1 if higher else -1
        return sign * lossless, sign * amount
    if not lossless and not amount:
        return 0, 0  # of unknown bitrate: only when there is nothing else
    target = kbps * 1000
    # Lossless is above every bitrate, the lowest resolution nearest.
    away = 10**12 + amount if lossless else amount - target
    # Variable bitrates average a little beside what they were made at: within 5% is the same.
    if abs(away) * 20 <= target:
        return 3, -abs(away)
    return (2 if (away > 0) == higher else 1), -abs(away)


def choose(
    group: list[Track], sizes: dict[int, int], higher: bool, across: bool, kbps: int | None = None
) -> tuple[list[tuple[Track, Track]], int]:
    """(copies to delete, each with the one that stays; groups left alone because each copy is on
    an album of its own). Between equal files the one on the fuller album stays, then the one with
    more tags, then the shorter path (not "Song (copy)")."""

    def rank(t: Track) -> tuple[int, int, int, int, int, int]:
        size = sizes.get(t.album_id or 0, 0)
        return *_wanted(t, higher, kbps), size, len(t.tags), -len(t.relative_path), -t.id

    parts: dict[int | None, list[Track]] = defaultdict(list)
    for t in group:
        parts[None if across else t.album_id].append(t)
    if not across and len(parts) > 1 and (loose := parts.pop(None, None)):
        # A copy on no album goes with the fullest album's.
        parts[max(parts, key=lambda a: sizes.get(a or 0, 0))] += loose
    gone: list[tuple[Track, Track]] = []
    for part in parts.values():
        keep = max(part, key=rank)
        gone += [(t, keep) for t in part if t is not keep]
    return gone, 0 if gone else 1


# --- every finding of a kind ---------------------------------------------------------------


async def _albums_with(db: AsyncSession, issue: str) -> list[list[Track]]:
    ids = set(
        (await db.execute(select(Album.id).where(Album.issues.contains([{"type": issue}]))))
        .scalars()
        .all()
    )
    found = await health_report.album_tracks(db, ids)
    return [found[i] for i in sorted(found)]


def _years(tracks: list[Track], choice: str) -> list[str] | None:
    years = sorted({t.year for t in tracks if t.year})
    if not years:
        return None
    if choice == "all":
        return [str(y) for y in years]
    year = years[-1] if choice == "highest" else years[0]
    # The fullest date the album has for that year ("2019-05-01"), the most common first.
    dates = Counter(t.date for t in tracks if t.year == year and t.date)
    return [dates.most_common(1)[0][0]] if dates else [str(year)]


def _genres(tracks: list[Track], choice: str) -> list[str] | None:
    every: dict[str, str] = {}  # by its folded name, spelt as it comes first
    for t in tracks:
        for g in t.genres:
            every.setdefault(" ".join(g.split()).casefold(), g)
    names = list(every.values())
    if not names:
        return None
    return names if choice == "all" else [names[0] if choice == "first" else names[-1]]


async def build(db: AsyncSession, req: FixAll) -> Built:
    out = Built()
    if req.kind in {"mixed_years", "mixed_genres", "mixed_compilation_flag"}:
        for tracks in await _albums_with(db, req.kind):
            new: dict[str, list[str] | None]
            if req.kind == "mixed_compilation_flag":
                new = {"compilation": ["1"] if req.choice == "add" else None}
            elif req.kind == "mixed_years":
                new = {"date": _years(tracks, req.choice)}
            else:
                new = {"genre": _genres(tracks, req.choice)}
            date = new.get("date")
            for t in tracks:
                # A track of the year that stays keeps its own date, which may say more.
                if not (date and req.choice != "all" and str(t.year) == date[0][:4]):
                    out.edits.append((t, new))
    elif req.kind == "missing_track_number":
        for tracks in await health_report.numberless_albums(db):
            found = numbers_from_names(tracks)
            for t in tracks:
                if t.track_no is not None:
                    continue
                if t.id not in found:
                    out.left += 1
                    continue
                disc, number = found[t.id]
                new = {"tracknumber": [str(number)]}
                if disc is not None and t.disc_no is None:
                    new["discnumber"] = [str(disc)]
                out.edits.append((t, new))
    elif req.kind == "missing_tag":
        rows = (
            await db.execute(
                select(Track)
                .where(Track.status == "present", ~Track.tags.has_key("title"))
                .order_by(Track.album_id.nulls_last(), Track.relative_path)
            )
        ).scalars()
        out.edits = [(t, {"title": [title_from_name(t)]}) for t in rows]
    else:
        groups = await health_report.duplicate_groups(db)
        ids = {t.album_id for g in groups for t in g if t.album_id is not None}
        rows = await db.execute(select(Album.id, Album.track_count).where(Album.id.in_(ids)))
        sizes = {i: n for i, n in rows}
        for g in groups:
            gone, left = choose(g, sizes, req.choice == "higher", req.across_albums, req.bitrate)
            out.trash += gone
            out.left += left
    return out


class FixPreview(BaseModel):
    tracks: int = Field(description="Files the fix changes or deletes")
    albums: int
    left: int = Field(description="Tracks, or groups of copies, this choice cannot fix")
    bytes: int = Field(description="duplicate: how much room the deleted files take")
    in_playlists: int = Field(description="duplicate: deleted files that are in a playlist")
    permanent: bool = Field(description="duplicate: Krill's trash is bypassed, so no undo")
    more: bool = Field(description="Over the size of one plan: run the fix again for the rest")
    examples: list[str] = Field(description="The first few changes, in words")


def _example(item: plans.NewItem) -> str:
    changes = "; ".join(
        f"{f}: {', '.join(c['old'] or []) or 'none'} → {', '.join(c['new'] or []) or 'none'}"
        for f, c in item.changes.items()
    )
    return f"{PurePosixPath(item.track.relative_path).name} ({changes})"


def _items(built: Built) -> list[plans.NewItem]:
    return [i for t, new in built.edits if (i := batch.tag_item(t, new)) is not None]


async def preview(db: AsyncSession, req: FixAll) -> FixPreview:
    built = await build(db, req)
    items = _items(built)
    tracks = [t for t, _ in built.trash] or [i.track for i in items]
    cut = tracks[: plans.MAX_ITEMS]
    in_playlists = 0
    if built.trash:
        in_playlists = (
            await db.scalar(
                select(func.count(func.distinct(PlaylistEntry.track_id))).where(
                    PlaylistEntry.track_id.in_([t.id for t in cut])
                )
            )
            or 0
        )
    return FixPreview(
        tracks=len(cut),
        albums=len({t.album_id for t in cut if t.album_id is not None}),
        left=built.left,
        bytes=sum(t.file_size for t in cut) if built.trash else 0,
        in_playlists=in_playlists,
        permanent=bool(await settings_service.get(db, "library.bypass_trash")),
        more=len(tracks) > len(cut),
        examples=[
            f"{t.relative_path} ({quality_text(t)}; keeps {quality_text(keep)})"
            for t, keep in built.trash[:5]
        ]
        if built.trash
        else [_example(i) for i in items[:5]],
    )


TITLES: dict[tuple[str, str], str] = {
    ("mixed_years", "highest"): "Keep the latest year",
    ("mixed_years", "lowest"): "Keep the earliest year",
    ("mixed_years", "all"): "Give every track all the album's years",
    ("mixed_genres", "first"): "Keep the first genre",
    ("mixed_genres", "last"): "Keep the last genre",
    ("mixed_genres", "all"): "Give every track all the album's genres",
    ("mixed_compilation_flag", "add"): "Mark whole albums as compilations",
    ("mixed_compilation_flag", "remove"): "Remove the compilation flag",
    ("missing_track_number", "filename"): "Track numbers from file names",
    ("missing_tag", "filename"): "Titles from file names",
}


async def build_plan(db: AsyncSession, user_id: int, req: FixAll) -> ChangePlan:
    built = await build(db, req)
    if req.kind == "duplicate":
        return await delete.build_plan(db, user_id, [t for t, _ in built.trash][: plans.MAX_ITEMS])
    items = _items(built)[: plans.MAX_ITEMS]
    if not items:
        raise plans.PlanError("There is nothing this would change.")
    n = len(items)
    title = f"Health: {TITLES[(req.kind, req.choice)]} ({n:,} track{'' if n == 1 else 's'})"
    plan = await plans.new_plan(db, user_id, "health", title, {"fix": req.model_dump()})
    await plans.add_items(db, plan, items)
    return plan
