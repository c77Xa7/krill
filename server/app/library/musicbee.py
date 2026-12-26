"""MusicBee import (T5.5, PROJECT.md 6.13), from MusicBee's iTunes-format library XML.

The upload is kept under the data folder with a server-made name and worked through in steps,
each a `musicbee_import` job, so nothing changes before the user has seen a dry run:

1. analyse: count tracks and playlists, find the common folder prefixes of the Windows paths,
   and suggest which library folder each one is.
2. match: with the user's prefix mappings, match tracks by mapped path; the rest by artist,
   album, title and duration (within 2 s) as candidates for the user to confirm.
3. plan: with the confirmed candidates and a conflict policy, work out the value changes and
   store them as change plans (personal items) for review. Values follow the storage modes when
   a plan is applied, so file writes use the safe writer with change log and undo.
4. finish: create or update playlists (database only; a name in use gets a suffix) and set dates
   added. Re-running any step only applies differences.

A value MusicBee leaves empty (no rating, no plays) never clears one Krill has.
"""

import plistlib
import re
import uuid
from collections import Counter, defaultdict
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path, PureWindowsPath
from typing import Any
from urllib.parse import unquote, urlparse

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.db import get_sessionmaker
from app.jobs.context import JobContext, JobFailed
from app.library import personal, plans
from app.library import playlists as playlist_svc
from app.library.models import (
    ImportRun,
    LibraryRoot,
    PersonalMetadata,
    Playlist,
    PlaylistEntry,
    Track,
)

MAX_UPLOAD = 512 * 1024 * 1024
POLICIES = ("musicbee", "krill", "merge")
DURATION_SLACK = 2.0
MAX_LISTED = 2000  # fuzzy candidates and unmatched tracks kept for the wizard
STATS = ("play_count", "skip_count", "last_played")


def imports_dir() -> Path:
    return get_settings().data_dir / "imports"


def new_file_name() -> str:
    return f"{uuid.uuid4().hex}.xml"


def file_path(run: ImportRun) -> Path:
    if not re.fullmatch(r"[0-9a-f]{32}\.xml", run.file_name):
        raise JobFailed("The upload is missing.")
    return imports_dir() / run.file_name


# --- parsing -----------------------------------------------------------------------------


@dataclass
class MBTrack:
    id: str
    location: str | None  # a Windows path such as D:\Music\a.mp3, or a POSIX path
    artist: str | None
    album: str | None
    title: str | None
    duration: float | None
    rating: int | None
    loved: bool
    play_count: int
    skip_count: int
    last_played: datetime | None
    date_added: datetime | None


@dataclass
class MBPlaylist:
    key: str  # the persistent ID, or the playlist ID
    name: str
    track_ids: list[str]


def _utc(v: Any) -> datetime | None:
    if not isinstance(v, datetime):
        return None
    return v.replace(tzinfo=UTC) if v.tzinfo is None else v.astimezone(UTC)


def location_path(url: str) -> str | None:
    """file://localhost/D:/Music/a%20b.mp3 -> D:\\Music\\a b.mp3; UNC hosts -> \\\\host\\share."""
    if not url.lower().startswith("file:"):
        return None
    u = urlparse(url)
    path = unquote(u.path)
    if re.match(r"^/[A-Za-z]:/", path):
        return str(PureWindowsPath(path[1:]))
    if u.netloc and u.netloc.lower() != "localhost":
        return str(PureWindowsPath(f"//{u.netloc}{path}"))
    return path


def _rating(t: dict[str, Any]) -> int | None:
    if t.get("Rating Computed") or not isinstance(t.get("Rating"), int):
        return None
    r = max(0, min(100, int(t["Rating"])))
    r = int(round(r / 10) * 10)  # half stars
    return r or None


def _int(v: Any) -> int:
    return v if isinstance(v, int) and v > 0 else 0


def _str(v: Any) -> str | None:
    return v.strip() or None if isinstance(v, str) else None


def parse(path: Path) -> tuple[list[MBTrack], list[MBPlaylist]]:
    try:
        with path.open("rb") as f:
            data = plistlib.load(f)
    except Exception as e:  # invalid plist, expat errors (entity declarations are refused)
        raise JobFailed("That file is not a MusicBee (iTunes-format) library XML.") from e
    if not isinstance(data, dict) or not isinstance(data.get("Tracks"), dict):
        raise JobFailed("That file is not a MusicBee (iTunes-format) library XML.")
    tracks: list[MBTrack] = []
    for key, t in data["Tracks"].items():
        if not isinstance(t, dict):
            continue
        ms = t.get("Total Time")
        tracks.append(
            MBTrack(
                id=str(t.get("Track ID", key)),
                location=location_path(t["Location"])
                if isinstance(t.get("Location"), str)
                else None,
                artist=_str(t.get("Artist")),
                album=_str(t.get("Album")),
                title=_str(t.get("Name")),
                duration=ms / 1000 if isinstance(ms, int | float) and ms > 0 else None,
                rating=_rating(t),
                loved=t.get("Loved") is True,
                play_count=_int(t.get("Play Count")),
                skip_count=_int(t.get("Skip Count")),
                last_played=_utc(t.get("Play Date UTC")),
                date_added=_utc(t.get("Date Added")),
            )
        )
    lists: list[MBPlaylist] = []
    for p in data.get("Playlists") or []:
        if not isinstance(p, dict) or p.get("Master") or p.get("Folder"):
            continue
        if "Distinguished Kind" in p or not _str(p.get("Name")):
            continue
        items = p.get("Playlist Items") or []
        lists.append(
            MBPlaylist(
                key=str(p.get("Playlist Persistent ID") or p.get("Playlist ID")),
                name=str(p["Name"]).strip()[:200],
                track_ids=[
                    str(i["Track ID"]) for i in items if isinstance(i, dict) and "Track ID" in i
                ],
            )
        )
    return tracks, lists


# --- analyse -----------------------------------------------------------------------------


def _parts(path: str) -> list[str]:
    return [p for p in re.split(r"[\\/]+", path) if p]


def _join(parts: list[str], windows: bool) -> str:
    if windows:
        p = "\\".join(parts)
        return p + "\\" if len(parts) == 1 and parts[0].endswith(":") else p
    return "/" + "/".join(parts)


def common_prefixes(paths: list[str]) -> list[tuple[str, int]]:
    """The deepest common folder of the paths on each drive or share, with counts."""
    groups: dict[str, list[list[str]]] = defaultdict(list)
    windows: dict[str, bool] = {}
    for p in paths:
        parts = _parts(p)
        if len(parts) < 2:
            continue
        is_unc = p.startswith("\\\\")
        head = parts[0] if not is_unc else f"\\\\{parts[0]}\\{parts[1]}"
        key = head.casefold()
        windows[key] = is_unc or bool(re.match(r"^[A-Za-z]:$", parts[0]))
        groups[key].append(parts[:-1])  # folders only
    out = []
    for key, folders in groups.items():
        first = folders[0]
        n = len(first)
        for f in folders[1:]:
            n = min(n, len(f))
            for i in range(n):
                if f[i].casefold() != first[i].casefold():
                    n = i
                    break
        prefix = first[:n]
        text = (
            ("\\\\" + "\\".join(prefix)) if key.startswith("\\\\") else _join(prefix, windows[key])
        )
        out.append((text, len(folders)))
    return sorted(out, key=lambda x: -x[1])


async def _root_index(db: AsyncSession) -> tuple[dict[tuple[int, str], int], dict[int, str]]:
    roots = {r.id: r.rel_path for r in (await db.execute(select(LibraryRoot))).scalars()}
    index: dict[tuple[int, str], int] = {}
    rows = await db.execute(
        select(Track.id, Track.library_root_id, Track.relative_path).where(
            Track.status == "present"
        )
    )
    for tid, root_id, rel in rows.all():
        index.setdefault((root_id, rel.casefold()), tid)
    return index, roots


def _norm_rel(path: str) -> str:
    return "/".join(_parts(path)).casefold()


def _strip(path: str, prefix: str) -> str | None:
    p, pre = _norm_rel(path), _norm_rel(prefix)
    if not pre:
        return p
    if p.startswith(pre + "/"):
        return p[len(pre) + 1 :]
    return None


def _tails(location: str, prefix: str, extra: int = 0) -> list[str]:
    """Keys to look a path up by, longest first: every tail that still holds the whole path
    below the prefix (the prefix may sit inside the library folder), then `extra` shorter ones
    (the prefix may sit above it)."""
    parts = _norm_rel(location).split("/")
    keep = len(_norm_rel(prefix).split("/")) if _norm_rel(prefix) else 0
    return ["/".join(parts[i:]) for i in range(min(len(parts), keep + 1 + extra))]


async def _suggest(db: AsyncSession, prefix: str, paths: list[str]) -> int | None:
    """The library folder most of a sample of these paths are in."""
    index, _ = await _root_index(db)
    by_rel: dict[str, set[int]] = defaultdict(set)
    for (root_id, rel), _tid in index.items():
        by_rel[rel].add(root_id)
    votes: Counter[int] = Counter()
    for p in paths[:500]:
        for key in _tails(p, prefix, extra=3):
            if hit := by_rel.get(key):
                votes.update(hit)
                break
    return votes.most_common(1)[0][0] if votes else None


async def analyse(db: AsyncSession, run: ImportRun) -> dict[str, Any]:
    tracks, lists = parse(file_path(run))
    paths = [t.location for t in tracks if t.location]
    prefixes = []
    for prefix, count in common_prefixes(paths):
        under = [p for p in paths if _strip(p, prefix) is not None]
        prefixes.append(
            {
                "prefix": prefix,
                "count": count,
                "suggested_root_id": await _suggest(db, prefix, under),
            }
        )
    return {
        "tracks": len(tracks),
        "playlists": len(lists),
        "without_location": len(tracks) - len(paths),
        "prefixes": prefixes,
    }


# --- match -------------------------------------------------------------------------------


def _key(*parts: str | None) -> tuple[str, ...]:
    return tuple(" ".join((p or "").casefold().split()) for p in parts)


async def match(
    db: AsyncSession, run: ImportRun, mappings: list[tuple[str, int]]
) -> dict[str, Any]:
    tracks, _ = parse(file_path(run))
    index, roots = await _root_index(db)
    maps = [(m, r) for m, r in mappings if r in roots]
    maps.sort(key=lambda m: -len(_norm_rel(m[0])))
    exact: dict[str, int] = {}
    rest: list[MBTrack] = []
    for t in tracks:
        tid = None
        if t.location:
            for prefix, root_id in maps:
                rel = _strip(t.location, prefix)
                if rel is not None:
                    keys = _tails(t.location, prefix)
                    # The prefix may be the music folder that holds the library folder.
                    if (under := _strip(rel, roots[root_id])) is not None:
                        keys.append(under)
                    tid = next((index[(root_id, k)] for k in keys if (root_id, k) in index), None)
                    break
        if tid is None:
            rest.append(t)
        else:
            exact[t.id] = tid

    # Fuzzy: same artist, album and title, duration within 2 s, one candidate only.
    taken = set(exact.values())
    by_key: dict[tuple[str, ...], list[tuple[int, float | None, str]]] = defaultdict(list)
    rows = await db.execute(
        select(
            Track.id, Track.artist, Track.album, Track.title, Track.duration, Track.relative_path
        ).where(Track.status == "present")
    )
    for tid, artist, album, title, duration, rel in rows.all():
        if tid not in taken and title:
            by_key[_key(artist, album, title)].append((tid, duration, rel))
    fuzzy: list[dict[str, Any]] = []
    unmatched: list[dict[str, Any]] = []
    for t in rest:
        hits = [
            h
            for h in by_key.get(_key(t.artist, t.album, t.title), [])
            if t.title
            and t.duration is not None
            and h[1] is not None
            and abs(h[1] - t.duration) <= DURATION_SLACK
        ]
        if len(hits) == 1:
            fuzzy.append(
                {
                    "id": t.id,
                    "track_id": hits[0][0],
                    "location": t.location,
                    "artist": t.artist,
                    "album": t.album,
                    "title": t.title,
                    "krill_path": hits[0][2],
                }
            )
        else:
            unmatched.append(
                {"id": t.id, "location": t.location, "artist": t.artist, "title": t.title}
            )
    return {
        "mappings": [{"prefix": m, "root_id": r} for m, r in maps],
        "exact": exact,
        "fuzzy": fuzzy[:MAX_LISTED],
        "fuzzy_count": len(fuzzy),
        "unmatched": unmatched[:MAX_LISTED],
        "unmatched_count": len(unmatched),
        "matched_count": len(exact),
    }


# --- plan --------------------------------------------------------------------------------


def _wanted(mb: MBTrack) -> personal.Values:
    """MusicBee's values; empty ones are left out so they never clear Krill's."""
    out: personal.Values = {}
    if mb.rating:
        out["rating"] = mb.rating
    if mb.loved:
        out["loved"] = True
    if mb.play_count:
        out["play_count"] = mb.play_count
    if mb.skip_count:
        out["skip_count"] = mb.skip_count
    if mb.last_played:
        out["last_played"] = mb.last_played
    return out


def _empty(field: str, v: Any) -> bool:
    return personal.as_strings(field, v) is None


def resolve(policy: str, mb: personal.Values, krill: personal.Values) -> personal.Values:
    """The new values for the fields that change under the policy."""
    out: personal.Values = {}
    for f, v in mb.items():
        cur = krill[f]
        if policy == "krill" and not _empty(f, cur):
            continue
        if policy == "merge" and not _empty(f, cur) and f in STATS:
            v = max(v, cur)
        if personal.as_strings(f, v) != personal.as_strings(f, cur):
            out[f] = v
    return out


def matched_ids(run: ImportRun) -> dict[str, int]:
    """MusicBee track ID -> Krill track ID: path matches plus the candidates the user confirmed."""
    m = run.summary.get("match") or {}
    out = dict(m.get("exact") or {})
    accepted = set(run.options.get("accept_fuzzy") or [])
    for f in m.get("fuzzy") or []:
        if f["id"] in accepted:
            out[f["id"]] = f["track_id"]
    return out


async def plan(db: AsyncSession, run: ImportRun, policy: str) -> dict[str, Any]:
    tracks, lists = parse(file_path(run))
    ids = matched_ids(run)
    by_id = {t.id: t for t in tracks}
    tids = sorted(set(ids.values()))
    current: dict[int, personal.Values] = {}
    for chunk in range(0, len(tids), 5000):
        rows = await db.execute(
            select(PersonalMetadata).where(
                PersonalMetadata.user_id == run.user_id,
                PersonalMetadata.track_id.in_(tids[chunk : chunk + 5000]),
            )
        )
        for pm in rows.scalars():
            current[pm.track_id] = {f: getattr(pm, f) for f in personal.FIELDS}
    track_rows = {
        t.id: t
        for chunk in range(0, len(tids), 5000)
        for t in (
            await db.execute(select(Track).where(Track.id.in_(tids[chunk : chunk + 5000])))
        ).scalars()
    }
    default = {f: personal.from_strings(f, None) for f in personal.FIELDS}
    items: list[plans.NewItem] = []
    by_field: Counter[str] = Counter()
    conflicts = 0
    dates = 0
    seen: set[int] = set()
    for mb_id, tid in ids.items():
        if tid in seen or tid not in track_rows:
            continue  # two MusicBee entries for one file: the first wins
        seen.add(tid)
        mb = by_id.get(mb_id)
        if mb is None:
            continue
        cur = current.get(tid, default)
        wanted = _wanted(mb)
        conflicts += sum(
            1
            for f, v in wanted.items()
            if not _empty(f, cur[f]) and personal.as_strings(f, v) != personal.as_strings(f, cur[f])
        )
        new = resolve(policy, wanted, cur)
        if new:
            by_field.update(new.keys())
            items.append(
                plans.NewItem(
                    track=track_rows[tid],
                    kind="personal",
                    changes={
                        f: {"old": personal.as_strings(f, cur[f]), "new": personal.as_strings(f, v)}
                        for f, v in new.items()
                    },
                )
            )
        if _date_added(policy, mb, track_rows[tid]) is not None:
            dates += 1
    plan_ids: list[int] = []
    for start in range(0, len(items), plans.MAX_ITEMS):
        chunk = items[start : start + plans.MAX_ITEMS]
        part = f" (part {start // plans.MAX_ITEMS + 1})" if len(items) > plans.MAX_ITEMS else ""
        p = await plans.new_plan(
            db,
            run.user_id,
            "musicbee",
            f"MusicBee import: ratings and play statistics for {len(chunk):,} tracks{part}",
            {"import_id": run.id},
        )
        await plans.add_items(db, p, chunk)
        plan_ids.append(p.id)
    return {
        "policy": policy,
        "tracks": len(seen),
        "changes": len(items),
        "by_field": dict(by_field),
        "conflicts": conflicts,
        "dates_added": dates,
        "playlists": await _playlist_preview(db, run, lists, ids, policy),
        "plan_ids": plan_ids,
    }


def _date_added(policy: str, mb: MBTrack, track: Track) -> datetime | None:
    """The new date added, or None to leave it."""
    if mb.date_added is None or policy == "krill":
        return None
    new = mb.date_added if policy == "musicbee" else min(mb.date_added, track.created_at)
    return new if new != track.created_at else None


# --- playlists and finishing -------------------------------------------------------------


def _source(p: MBPlaylist) -> str:
    return f"musicbee:{p.key}"[:120]


async def _existing(db: AsyncSession, run: ImportRun) -> dict[str, Playlist]:
    rows = await db.execute(
        select(Playlist).where(Playlist.user_id == run.user_id, Playlist.source.like("musicbee:%"))
    )
    return {p.source or "": p for p in rows.scalars()}


async def _playlist_preview(
    db: AsyncSession, run: ImportRun, lists: list[MBPlaylist], ids: dict[str, int], policy: str
) -> list[dict[str, Any]]:
    existing = await _existing(db, run)
    out = []
    for p in lists:
        tracks = [ids[i] for i in p.track_ids if i in ids]
        have = existing.get(_source(p))
        if have is None:
            action = "create"
        elif have.kind != "manual" or policy == "krill":
            action = "keep"
        else:
            current = list(
                (
                    await db.execute(
                        select(PlaylistEntry.track_id)
                        .where(PlaylistEntry.playlist_id == have.id)
                        .order_by(PlaylistEntry.position)
                    )
                ).scalars()
            )
            action = "unchanged" if current == tracks else "update"
        out.append(
            {"name": p.name, "tracks": len(p.track_ids), "matched": len(tracks), "action": action}
        )
    return out


async def finish(db: AsyncSession, run: ImportRun) -> dict[str, Any]:
    tracks, lists = parse(file_path(run))
    policy = run.options.get("policy", "musicbee")
    ids = matched_ids(run)
    by_id = {t.id: t for t in tracks}
    dates = 0
    for mb_id, tid in ids.items():
        mb = by_id.get(mb_id)
        track = await db.get(Track, tid)
        if mb is None or track is None:
            continue
        if (new := _date_added(policy, mb, track)) is not None:
            track.created_at = new
            dates += 1
    existing = await _existing(db, run)
    tally = Counter[str]()
    for p in lists:
        track_ids = [ids[i] for i in p.track_ids if i in ids]
        have = existing.get(_source(p))
        if have is None:
            name = await playlist_svc.free_name(db, run.user_id, p.name)
            new_list = Playlist(user_id=run.user_id, name=name, source=_source(p))
            db.add(new_list)
            await db.flush()
            existing[new_list.source or ""] = new_list
            if track_ids:
                await playlist_svc.replace(db, new_list, track_ids)
            tally["created"] += 1
        elif have.kind != "manual" or policy == "krill":
            tally["kept"] += 1
        elif await playlist_svc.replace(db, have, track_ids):
            tally["updated"] += 1
        else:
            tally["unchanged"] += 1
    return {"dates_added": dates, "playlists": dict(tally)}


# --- the job -----------------------------------------------------------------------------

RUNNING = {"analyse": "analysing", "match": "matching", "plan": "planning", "finish": "finishing"}
_DONE = {"analyse": "analysed", "match": "matched", "plan": "planned", "finish": "finished"}


async def import_job(ctx: JobContext) -> dict[str, Any]:
    """Payload: import_id, step (analyse | match | plan | finish)."""
    sm = get_sessionmaker()
    step = ctx.payload["step"]
    async with sm() as db:
        run = await db.get(ImportRun, ctx.payload["import_id"], with_for_update=True)
        if run is None:
            raise JobFailed("The import no longer exists.")
        run.status, run.error = RUNNING[step], None
        await db.commit()
    try:
        async with sm() as db:
            run = await db.get(ImportRun, ctx.payload["import_id"])
            assert run is not None
            if step == "analyse":
                result = await analyse(db, run)
                run.summary = {"analysis": result}
            elif step == "match":
                maps = [(m["prefix"], m["root_id"]) for m in run.options.get("mappings", [])]
                result = await match(db, run, maps)
                run.summary = {"analysis": run.summary.get("analysis"), "match": result}
            elif step == "plan":
                result = await plan(db, run, run.options.get("policy", "musicbee"))
                run.summary = {**run.summary, "plan": result}
                run.plan_id = result["plan_ids"][0] if result["plan_ids"] else None
            else:
                result = await finish(db, run)
                run.summary = {**run.summary, "finish": result}
            run.status = _DONE[step]
            await db.commit()
    except Exception as e:
        async with sm() as db:
            run = await db.get(ImportRun, ctx.payload["import_id"])
            if run is not None:
                run.status = "failed"
                run.error = str(e) if isinstance(e, JobFailed) else "The import step failed."
                await db.commit()
        raise
    small = {k: v for k, v in result.items() if k not in ("exact", "fuzzy", "unmatched")}
    return {"import_id": ctx.payload["import_id"], "step": step, **small}
