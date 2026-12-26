"""The assistant's tools (T7.3, T7.4): read, navigate, play and propose. Nothing here writes a file.

Every tool is declared in `TOOLS` with a Pydantic argument model (its JSON schema goes to the
model) and a handler. There is deliberately no tool that approves, applies, rejects or undoes
anything: approval exists only as user API endpoints (CLAUDE.md rule 11), and the write guard
(`app.assistant.guard`) refuses writes made while the loop runs.

Results are paged and capped (`MAX_RESULT_CHARS`); tag values inside them are untrusted data.
"""

import json
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from pathlib import PurePosixPath
from typing import Annotated, Any, Literal
from uuid import uuid4

from fastapi import HTTPException
from pydantic import BaseModel, Field, ValidationError
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.assistant.models import AppProposal
from app.jobs import queue
from app.library import batch, flags, health_report, organise, personal, plans, playlists, writer
from app.library import query as engine
from app.library.models import Album, Artist, ChangePlan, Playlist, SavedFilter, Track
from app.library.query_api import track_row
from app.library.schemas import TrackRow
from app.models import Setting
from app.settings_service import get as get_setting

MAX_RESULT_CHARS = 12_000
MAX_PAGE = 50
MAX_IDS = 500

Kind = Literal["read", "navigate", "play", "propose", "app"]


@dataclass
class ToolContext:
    db: AsyncSession
    user_id: int
    conversation_id: int | None
    include_paths: bool = False
    allow_app_changes: bool = False
    # Client actions (navigate / play) and proposals made during this message.
    events: list[dict[str, Any]] = field(default_factory=list)


class ToolError(Exception):
    """A problem the model should see and can fix (bad arguments, nothing found)."""


Handler = Callable[[ToolContext, Any], Awaitable[dict[str, Any]]]


@dataclass
class Tool:
    name: str
    kind: Kind
    description: str
    args: type[BaseModel]
    handler: Handler

    def schema(self) -> dict[str, Any]:
        return {
            "type": "function",
            "function": {
                "name": self.name,
                "description": self.description,
                "parameters": self.args.model_json_schema(),
            },
        }


TOOLS: dict[str, Tool] = {}


def tool(name: str, kind: Kind, description: str, args: type[BaseModel]):
    def wrap(fn: Handler) -> Handler:
        TOOLS[name] = Tool(name, kind, description, args, fn)
        return fn

    return wrap


def cap(result: dict[str, Any]) -> str:
    """JSON for the model, cut to MAX_RESULT_CHARS (lists are shortened, not the JSON text)."""
    text = json.dumps(result, ensure_ascii=False, default=str)
    if len(text) <= MAX_RESULT_CHARS:
        return text
    trimmed = dict(result)
    for key, value in result.items():
        if isinstance(value, list):
            keep = len(value)
            while keep > 1:
                keep //= 2
                trimmed[key] = value[:keep]
                if len(json.dumps(trimmed, ensure_ascii=False, default=str)) <= MAX_RESULT_CHARS:
                    break
            trimmed["truncated"] = f"{key}: showing {keep} of {len(value)}; ask for less"
    text = json.dumps(trimmed, ensure_ascii=False, default=str)
    return text[:MAX_RESULT_CHARS]


async def run_tool(ctx: ToolContext, name: str, raw_args: str) -> tuple[dict[str, Any], str]:
    """Run one tool call. Returns (result, one-line summary). Never raises for model mistakes."""
    t = TOOLS.get(name)
    if t is None:
        return {"error": f"There is no tool named {name!r}."}, f"Unknown tool {name}"
    try:
        args = t.args.model_validate(json.loads(raw_args or "{}"))
    except (ValueError, ValidationError) as e:
        return {"error": f"Invalid arguments: {str(e)[:500]}"}, f"{name}: invalid arguments"
    try:
        result = await t.handler(ctx, args)
    except ToolError as e:
        return {"error": str(e)}, f"{name}: {e}"
    except plans.PlanError as e:
        return {"error": str(e)}, f"{name}: {e}"
    except HTTPException as e:
        return {"error": str(e.detail)}, f"{name}: {e.detail}"
    return result, str(result.pop("_summary", name))


# --- shapes ---------------------------------------------------------------------------------


def _track(ctx: ToolContext, r: TrackRow) -> dict[str, Any]:
    out: dict[str, Any] = {
        "id": r.id,
        "title": r.title,
        "artist": r.artist,
        "album": r.album,
        "album_id": r.album_id,
        "album_artist": r.album_artist,
        "track_no": r.track_no,
        "disc_no": r.disc_no,
        "year": r.year,
        "genre": r.genre,
        "duration": round(r.duration) if r.duration else None,
        "format": r.format,
        "rating": r.rating,
        "loved": r.loved,
        "play_count": r.play_count,
    }
    if ctx.include_paths:
        out["path"] = r.path
    return out


def _playable(r: TrackRow) -> dict[str, Any]:
    return {
        "id": r.id,
        "title": r.title,
        "file_name": r.file_name,
        "artist": r.artist,
        "album": r.album,
        "album_id": r.album_id,
        "duration": r.duration,
        "has_art": r.has_art,
        "format": r.format,
    }


async def _rows(ctx: ToolContext, track_ids: list[int]) -> list[TrackRow]:
    q = engine.base_query(ctx.user_id, engine.TrackQuery()).where(Track.id.in_(track_ids))
    by_id = {t.id: track_row(t, pm) for t, pm in (await ctx.db.execute(q)).all()}
    return [by_id[i] for i in dict.fromkeys(track_ids) if i in by_id]


# --- read -----------------------------------------------------------------------------------


class SearchArgs(BaseModel):
    q: str | None = Field(default=None, max_length=200, description="Free-text search")
    filter: engine.Group | None = Field(
        default=None,
        description=(
            "Rules on fields: title, artist, album, album_artist, genre, year, track_no, "
            "disc_no, duration, format, rating (0-100), album_rating (0-100), loved, "
            "play_count, last_played, added, has_art, "
            "has_lyrics, or tag:<name>. Ops: eq, neq, contains, starts_with, in, gt, "
            "gte, lt, lte, between, empty, not_empty, last_days."
        ),
    )
    sort: list[engine.SortKey] = Field(default_factory=list, max_length=6)
    limit: int = Field(default=25, ge=1, le=MAX_PAGE)
    cursor: str | None = Field(default=None, description="next_cursor from the previous page")


@tool(
    "search_tracks",
    "read",
    "Find tracks by text and/or filter rules. Returns a page of tracks, the total and a cursor.",
    SearchArgs,
)
async def search_tracks(ctx: ToolContext, a: SearchArgs) -> dict[str, Any]:
    tq = engine.TrackQuery(filter=a.filter, q=a.q, sort=a.sort)
    rows, nxt, total = await engine.run(
        ctx.db, ctx.user_id, tq, cursor=a.cursor, limit=a.limit, with_total=a.cursor is None
    )
    tracks = [_track(ctx, track_row(t, pm)) for t, pm in rows]
    return {
        "total": total,
        "tracks": tracks,
        "next_cursor": nxt,
        "_summary": f"Searched tracks: {total if total is not None else len(tracks)} found",
    }


class CountArgs(BaseModel):
    field: Literal["genre", "artist", "album_artist", "album", "year", "format", "rating"]
    q: str | None = Field(default=None, max_length=200)
    filter: engine.Group | None = None
    limit: int = Field(default=50, ge=1, le=200)


@tool(
    "count_values",
    "read",
    "Count tracks per value of one field (e.g. every genre spelling and how many tracks use "
    "it), optionally within a search or filter. Most common first.",
    CountArgs,
)
async def count_values(ctx: ToolContext, a: CountArgs) -> dict[str, Any]:
    _, col = engine.FIELDS[a.field]
    base = engine.base_query(ctx.user_id, engine.TrackQuery(filter=a.filter, q=a.q))
    n = func.count()
    rows = (
        await ctx.db.execute(
            base.with_only_columns(col, n).group_by(col).order_by(n.desc(), col).limit(a.limit)
        )
    ).all()
    distinct = await ctx.db.scalar(base.with_only_columns(func.count(func.distinct(col))))
    return {
        "field": a.field,
        "distinct_values": distinct,
        "values": [{"value": v, "tracks": n} for v, n in rows],
        "_summary": f"Counted {a.field}: {distinct} values",
    }


class IdArg(BaseModel):
    id: int


@tool("get_track", "read", "One track's details and all its tags.", IdArg)
async def get_track(ctx: ToolContext, a: IdArg) -> dict[str, Any]:
    rows = await _rows(ctx, [a.id])
    if not rows:
        raise ToolError("No such track.")
    t = await ctx.db.get(Track, a.id)
    assert t is not None
    tags = {k: [v[:300] for v in vals[:20]] for k, vals in (t.tags or {}).items()}
    return {**_track(ctx, rows[0]), "tags": tags, "_summary": f"Read track {a.id}"}


class AlbumListArgs(BaseModel):
    q: str | None = Field(default=None, max_length=200, description="Text in title or artist")
    missing_year: bool = False
    limit: int = Field(default=25, ge=1, le=MAX_PAGE)
    offset: int = Field(default=0, ge=0)


@tool(
    "list_albums", "read", "List albums, optionally matching text or missing a year.", AlbumListArgs
)
async def list_albums(ctx: ToolContext, a: AlbumListArgs) -> dict[str, Any]:
    q = select(Album).where(Album.track_count > 0)
    if a.q:
        like = f"%{engine.like_escape(a.q)}%"
        q = q.where(
            Album.title.ilike(like, escape="\\") | Album.album_artist.ilike(like, escape="\\")
        )
    if a.missing_year:
        q = q.where(Album.year.is_(None))
    total = await ctx.db.scalar(select(func.count()).select_from(q.subquery()))
    rows = (
        await ctx.db.execute(
            q.order_by(Album.album_artist, Album.title).offset(a.offset).limit(a.limit)
        )
    ).scalars()
    albums = [
        {
            "id": al.id,
            "title": al.title,
            "album_artist": al.album_artist,
            "year": al.year,
            "tracks": al.track_count,
            "compilation": al.is_compilation,
        }
        for al in rows
    ]
    return {"total": total, "albums": albums, "_summary": f"Listed albums: {total} found"}


@tool("get_album", "read", "An album and its tracks.", IdArg)
async def get_album(ctx: ToolContext, a: IdArg) -> dict[str, Any]:
    al = await ctx.db.get(Album, a.id)
    if al is None:
        raise ToolError("No such album.")
    ids = (
        await ctx.db.execute(
            select(Track.id)
            .where(Track.album_id == al.id, Track.status == "present")
            .order_by(Track.disc_no.nulls_last(), Track.track_no.nulls_last(), Track.id)
        )
    ).scalars()
    tracks = [_track(ctx, r) for r in await _rows(ctx, list(ids))]
    return {
        "id": al.id,
        "title": al.title,
        "album_artist": al.album_artist,
        "year": al.year,
        "compilation": al.is_compilation,
        "tracks": tracks,
        "_summary": f"Read album “{al.title}”",
    }


class NoArgs(BaseModel):
    pass


@tool("list_playlists", "read", "The user's playlists with their track counts.", NoArgs)
async def list_playlists(ctx: ToolContext, _: NoArgs) -> dict[str, Any]:
    rows = (
        await ctx.db.execute(
            select(Playlist).where(Playlist.user_id == ctx.user_id).order_by(Playlist.name)
        )
    ).scalars()
    out = [
        {"id": p.id, "name": p.name, "kind": p.kind, "tracks": await playlists.count(ctx.db, p)}
        for p in rows
    ]
    return {"playlists": out, "_summary": f"Listed {len(out)} playlists"}


class PlaylistArgs(BaseModel):
    id: int
    limit: int = Field(default=50, ge=1, le=MAX_PAGE)
    offset: int = Field(default=0, ge=0)


@tool("get_playlist", "read", "A playlist's tracks, in order.", PlaylistArgs)
async def get_playlist(ctx: ToolContext, a: PlaylistArgs) -> dict[str, Any]:
    try:
        p = await playlists.get(ctx.db, ctx.user_id, a.id)
    except LookupError as e:
        raise ToolError("No such playlist.") from e
    entries, total = await playlists.entries(ctx.db, p, a.offset, a.limit)
    tracks = [_track(ctx, track_row(t, pm)) for _, t, pm in entries]
    return {
        "id": p.id,
        "name": p.name,
        "kind": p.kind,
        "total": total,
        "tracks": tracks,
        "_summary": f"Read playlist “{p.name}”",
    }


@tool("library_stats", "read", "Counts and totals for the whole library.", NoArgs)
async def library_stats(ctx: ToolContext, _: NoArgs) -> dict[str, Any]:
    present = Track.status == "present"
    tracks, seconds = (
        await ctx.db.execute(
            select(func.count(), func.coalesce(func.sum(Track.duration), 0)).where(present)
        )
    ).one()
    formats = (
        await ctx.db.execute(
            select(Track.format, func.count()).where(present).group_by(Track.format)
        )
    ).all()
    missing = {}
    for name, col in (("year", Track.year), ("genre", Track.genre), ("album", Track.album)):
        missing[name] = await ctx.db.scalar(select(func.count()).where(present, col.is_(None)))
    return {
        "tracks": tracks,
        "hours": round(float(seconds or 0) / 3600, 1),
        "albums": await ctx.db.scalar(
            select(func.count()).select_from(Album).where(Album.track_count > 0)
        ),
        "artists": await ctx.db.scalar(select(func.count()).select_from(Artist)),
        "formats": {f: n for f, n in formats},
        "tracks_missing": missing,
        "_summary": "Read library statistics",
    }


class HealthArgs(BaseModel):
    kind: str | None = Field(default=None, description="Only findings of this kind")
    limit: int = Field(default=30, ge=1, le=100)


@tool(
    "health_report",
    "read",
    "Library health findings: duplicates, missing tags, track numbers, art, album issues.",
    HealthArgs,
)
async def health(ctx: ToolContext, a: HealthArgs) -> dict[str, Any]:
    r = await health_report.report(ctx.db)
    found = [f for f in r.findings if a.kind is None or f.kind == a.kind][: a.limit]
    return {
        "counts": r.counts,
        "findings": [
            {
                "kind": f.kind,
                # A scan error names the file by its path.
                "summary": f.summary
                if ctx.include_paths or f.kind != "scan_error"
                else "A file or folder could not be read",
                "track_ids": f.track_ids[:50],
                "album_id": f.album_id,
            }
            for f in found
        ],
        "_summary": f"Read the health report: {sum(r.counts.values())} findings",
    }


# --- navigate and play (client actions) ---------------------------------------------------


class OpenViewArgs(BaseModel):
    view: Literal[
        "home",
        "tracks",
        "albums",
        "artists",
        "folders",
        "playlists",
        "recents",
        "now-playing",
        "health",
        "organise",
        "history",
        "settings",
        "album",
        "artist",
        "playlist",
        "track",
    ]
    id: int | None = Field(default=None, description="For album, artist, playlist or track")


@tool("open_view", "navigate", "Show a page in the user's app.", OpenViewArgs)
async def open_view(ctx: ToolContext, a: OpenViewArgs) -> dict[str, Any]:
    if a.view in {"album", "artist", "playlist", "track"}:
        if a.id is None:
            raise ToolError(f"Give the {a.view}'s id.")
        path = f"/{a.view}s/{a.id}"
    else:
        path = f"/{a.view}"
    ctx.events.append({"type": "action", "action": {"kind": "navigate", "path": path}})
    return {"ok": True, "_summary": f"Opened {path}"}


class FilterViewArgs(BaseModel):
    q: str | None = Field(default=None, max_length=200)
    filter: engine.Group | None = None
    sort: list[engine.SortKey] = Field(default_factory=list, max_length=6)


@tool(
    "show_tracks",
    "navigate",
    "Open the Tracks view with a search, filter and/or sort applied.",
    FilterViewArgs,
)
async def show_tracks(ctx: ToolContext, a: FilterViewArgs) -> dict[str, Any]:
    if a.filter is not None:
        engine.compile_filter(a.filter)
    for key in a.sort:
        engine.sort_expr(key.field)
    query = engine.TrackQuery(filter=a.filter, q=a.q, sort=a.sort).model_dump(mode="json")
    ctx.events.append({"type": "action", "action": {"kind": "show_tracks", "query": query}})
    return {"ok": True, "_summary": "Showed tracks"}


class TrackIdsArgs(BaseModel):
    track_ids: list[int] = Field(min_length=1, max_length=MAX_IDS)


@tool("select_tracks", "navigate", "Select tracks in the user's Tracks view.", TrackIdsArgs)
async def select_tracks(ctx: ToolContext, a: TrackIdsArgs) -> dict[str, Any]:
    ctx.events.append({"type": "action", "action": {"kind": "select", "track_ids": a.track_ids}})
    return {"ok": True, "_summary": f"Selected {len(a.track_ids)} tracks"}


@tool("show_track", "navigate", "Show one track in the details panel.", IdArg)
async def show_track(ctx: ToolContext, a: IdArg) -> dict[str, Any]:
    ctx.events.append({"type": "action", "action": {"kind": "focus", "track_id": a.id}})
    return {"ok": True, "_summary": f"Showed track {a.id}"}


class PlayArgs(BaseModel):
    track_ids: list[int] = Field(min_length=1, max_length=MAX_IDS)
    mode: Literal["play", "next", "queue"] = Field(
        default="play", description="play now, play next, or add to the end of the queue"
    )


@tool("play", "play", "Play tracks now, next, or add them to the queue.", PlayArgs)
async def play(ctx: ToolContext, a: PlayArgs) -> dict[str, Any]:
    rows = await _rows(ctx, a.track_ids)
    if not rows:
        raise ToolError("None of those tracks exist.")
    ctx.events.append(
        {
            "type": "action",
            "action": {"kind": "play", "mode": a.mode, "tracks": [_playable(r) for r in rows]},
        }
    )
    return {"ok": True, "tracks": len(rows), "_summary": f"{a.mode.title()}: {len(rows)} tracks"}


# --- propose file changes (change plans; never applied here) --------------------------------


class TargetArg(BaseModel):
    track_ids: list[int] | None = Field(default=None, max_length=plans.MAX_ITEMS)
    album_ids: list[int] | None = Field(default=None, max_length=200)
    query: engine.TrackQuery | None = None


async def _target(ctx: ToolContext, t: TargetArg) -> batch.Target:
    if t.album_ids:
        ids = list(
            (
                await ctx.db.execute(
                    select(Track.id)
                    .where(Track.album_id.in_(t.album_ids), Track.status == "present")
                    .order_by(
                        Track.album_id, Track.disc_no.nulls_last(), Track.track_no.nulls_last()
                    )
                )
            ).scalars()
        )
        if not ids:
            raise ToolError("Those albums have no tracks.")
        return batch.Target(track_ids=ids)
    try:
        return batch.Target(track_ids=t.track_ids, query=t.query)
    except ValidationError as e:
        raise ToolError("Give track_ids, album_ids or query.") from e


async def _proposed(ctx: ToolContext, plan: ChangePlan) -> dict[str, Any]:
    plan.source = "assistant"
    plan.options = {**(plan.options or {}), "conversation_id": ctx.conversation_id}
    await ctx.db.flush()
    n = (await plans.counts(ctx.db, plan.id))["total"]
    ctx.events.append({"type": "proposal", "plan_id": plan.id, "title": plan.title, "items": n})
    return {
        "proposal_id": plan.id,
        "title": plan.title,
        "items": n,
        "status": "waiting for the user to review and approve",
        "_summary": f"Proposed: {plan.title}",
    }


class TagOpsArgs(BaseModel):
    target: TargetArg
    ops: list[batch.Op] = Field(min_length=1, max_length=20)
    title: str | None = Field(default=None, max_length=200, description="Short description")


@tool(
    "propose_tag_changes",
    "propose",
    "Propose tag edits for many tracks with batch operations (set, clear, find and replace, "
    "case, renumber, copy). Creates a proposal the user reviews; nothing changes until they "
    "approve it.",
    TagOpsArgs,
)
async def propose_tag_changes(ctx: ToolContext, a: TagOpsArgs) -> dict[str, Any]:
    req = batch.BatchRequest(target=await _target(ctx, a.target), ops=a.ops)
    plan = await batch.build_plan(ctx.db, ctx.user_id, req, source="assistant", title=a.title or "")
    return await _proposed(ctx, plan)


class TrackTags(BaseModel):
    track_id: int
    tags: dict[
        Annotated[str, Field(max_length=64)],
        list[Annotated[str, Field(max_length=1000)]] | None,
    ] = Field(description="Field name to its new values; null clears the field")


class SetTagsArgs(BaseModel):
    changes: list[TrackTags] = Field(min_length=1, max_length=MAX_IDS)
    title: str = Field(max_length=200, description="Short description of the change")


@tool(
    "propose_track_tags",
    "propose",
    "Propose different tag values per track (e.g. a year for each album's tracks). Creates a "
    "proposal the user reviews; nothing changes until they approve it.",
    SetTagsArgs,
)
async def propose_track_tags(ctx: ToolContext, a: SetTagsArgs) -> dict[str, Any]:
    from app.library.tags_api import validate_changes

    ids = [c.track_id for c in a.changes]
    tracks = {
        t.id: t
        for t in (
            await ctx.db.execute(select(Track).where(Track.id.in_(ids), Track.status == "present"))
        ).scalars()
    }
    items: list[plans.NewItem] = []
    for c in a.changes:
        t = tracks.get(c.track_id)
        if t is None:
            raise ToolError(f"No such track: {c.track_id}.")
        try:
            valid = validate_changes(c.tags)
        except ValueError as e:
            raise ToolError(f"Track {t.id}: {e}.") from e
        valid = writer.fold_pairs(PurePosixPath(t.relative_path).suffix, t.tags, valid)
        changes = {f: {"old": t.tags.get(f), "new": v} for f, v in valid.items()}
        changes = {f: x for f, x in changes.items() if (x["old"] or None) != (x["new"] or None)}
        if changes:
            items.append(plans.NewItem(t, "tags", changes))
    if not items:
        raise ToolError("Those values are already in the files; nothing would change.")
    plan = await plans.new_plan(ctx.db, ctx.user_id, "assistant", a.title)
    await plans.add_items(ctx.db, plan, items)
    return await _proposed(ctx, plan)


class RatingChange(BaseModel):
    track_id: int
    rating: int | None = Field(default=None, ge=0, le=100, description="0-100, 10 per half star")
    loved: bool | None = None


class RatingsArgs(BaseModel):
    changes: list[RatingChange] = Field(min_length=1, max_length=MAX_IDS)
    title: str = Field(max_length=200)


@tool(
    "propose_ratings",
    "propose",
    "Propose ratings or loved flags. They follow the user's storage mode (file, database or "
    "both). Creates a proposal; nothing changes until the user approves it.",
    RatingsArgs,
)
async def propose_ratings(ctx: ToolContext, a: RatingsArgs) -> dict[str, Any]:
    ids = [c.track_id for c in a.changes]
    tracks = {
        t.id: t
        for t in (
            await ctx.db.execute(select(Track).where(Track.id.in_(ids), Track.status == "present"))
        ).scalars()
    }
    items: list[plans.NewItem] = []
    for c in a.changes:
        t = tracks.get(c.track_id)
        if t is None:
            raise ToolError(f"No such track: {c.track_id}.")
        old = await personal.db_values(ctx.db, ctx.user_id, t.id)
        changes: dict[str, dict[str, Any]] = {}
        for f, v in (("rating", c.rating), ("loved", c.loved)):
            if v is not None and old[f] != v:
                changes[f] = {
                    "old": personal.as_strings(f, old[f]),
                    "new": personal.as_strings(f, v),
                }
        if changes:
            items.append(plans.NewItem(t, "personal", changes))
    if not items:
        raise ToolError("Those values are already set; nothing would change.")
    plan = await plans.new_plan(ctx.db, ctx.user_id, "assistant", a.title)
    await plans.add_items(ctx.db, plan, items)
    return await _proposed(ctx, plan)


class OrganiseArgs(BaseModel):
    target: TargetArg
    pattern: str = Field(
        max_length=300,
        description="Path pattern with tokens such as {albumartist}/{album}/{tracknumber} {title}",
    )


@tool(
    "propose_organise",
    "propose",
    "Propose renaming and moving files to a path pattern. Creates a proposal; nothing moves "
    "until the user approves it.",
    OrganiseArgs,
)
async def propose_organise(ctx: ToolContext, a: OrganiseArgs) -> dict[str, Any]:
    try:
        organise.check_pattern(a.pattern)
    except organise.PatternError as e:
        raise ToolError(str(e)) from e
    tracks = await batch.resolve_target(ctx.db, ctx.user_id, await _target(ctx, a.target))
    if not tracks:
        raise ToolError("No tracks match.")
    plan = await organise.build_plan(ctx.db, ctx.user_id, tracks, a.pattern, cleanup_empty=True)
    return await _proposed(ctx, plan)


class LookupArgs(BaseModel):
    album_id: int
    include_art: bool = Field(default=True, description="Also suggest the front cover")


@tool(
    "propose_musicbrainz",
    "propose",
    "Look an album up on MusicBrainz (and the Cover Art Archive) in the background. The result "
    "is a proposal of corrected tags and art for the user to review in Organise.",
    LookupArgs,
)
async def propose_musicbrainz(ctx: ToolContext, a: LookupArgs) -> dict[str, Any]:
    if await ctx.db.get(Album, a.album_id) is None:
        raise ToolError("No such album.")
    if not await get_setting(ctx.db, "musicbrainz.enabled"):
        raise ToolError("MusicBrainz suggestions are turned off in Settings.")
    if not await get_setting(ctx.db, "musicbrainz.contact"):
        raise ToolError("MusicBrainz needs a contact email or URL in Settings first.")
    job = await queue.enqueue(
        ctx.db,
        "musicbrainz_lookup",
        {"album_id": a.album_id, "include_art": a.include_art},
        user_id=ctx.user_id,
        max_attempts=1,
    )
    ctx.events.append({"type": "lookup", "job_id": job.id, "album_id": a.album_id})
    return {
        "job_id": job.id,
        "status": "looking up; the user will find the proposal in Organise",
        "_summary": f"Started a MusicBrainz lookup for album {a.album_id}",
    }


# --- app changes: playlists and saved filters ------------------------------------------------


class NewPlaylistArgs(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    track_ids: list[int] = Field(default_factory=list, max_length=MAX_IDS)


class AddToPlaylistArgs(BaseModel):
    playlist_id: int
    track_ids: list[int] = Field(min_length=1, max_length=MAX_IDS)


class SmartPlaylistArgs(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    query: engine.TrackQuery
    limit: int | None = Field(default=None, ge=1)


class SavedFilterArgs(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    query: engine.TrackQuery


class IssueRuleArgs(BaseModel):
    name: str = Field(
        min_length=1, max_length=80, description="What is wrong, e.g. 'A track without a label'"
    )
    when: Literal["any", "all", "differs"] = Field(
        description="any: one track matching `filter` is enough; all: every track matches it; "
        "differs: the album's tracks do not all have the same value in `field`"
    )
    filter: engine.Group | None = Field(default=None, description="For any and all")
    field: str | None = Field(default=None, description="For differs, e.g. year or tag:label")


APP_TITLES = {
    "create_issue_rule": "Add issue flag rule “{name}”",
    "create_playlist": "Create playlist “{name}”",
    "add_to_playlist": "Add {n} tracks to a playlist",
    "create_smart_playlist": "Create smart playlist “{name}”",
    "create_saved_filter": "Save filter “{name}”",
}


async def apply_app_change(
    db: AsyncSession, user_id: int, kind: str, payload: dict[str, Any]
) -> dict[str, Any]:
    """Make a playlist or saved-filter change. Database only; never touches files."""
    if kind == "create_playlist":
        a = NewPlaylistArgs.model_validate(payload)
        p = Playlist(
            user_id=user_id, name=await playlists.free_name(db, user_id, a.name), source="assistant"
        )
        db.add(p)
        await db.flush()
        if a.track_ids:
            await playlists.add(db, p, a.track_ids)
        return {"playlist_id": p.id, "name": p.name}
    if kind == "add_to_playlist":
        a2 = AddToPlaylistArgs.model_validate(payload)
        p = await playlists.get(db, user_id, a2.playlist_id, lock=True)
        await playlists.add(db, p, a2.track_ids)
        return {"playlist_id": p.id, "added": len(a2.track_ids)}
    if kind == "create_smart_playlist":
        a3 = SmartPlaylistArgs.model_validate(payload)
        query = playlists.check_smart(a3.query.model_dump(mode="json"), a3.limit)
        p = Playlist(
            user_id=user_id,
            name=await playlists.free_name(db, user_id, a3.name),
            kind="smart",
            query=query,
            limit=a3.limit,
            source="assistant",
        )
        db.add(p)
        await db.flush()
        return {"playlist_id": p.id, "name": p.name}
    if kind == "create_saved_filter":
        a4 = SavedFilterArgs.model_validate(payload)
        if a4.query.filter is not None:
            engine.compile_filter(a4.query.filter)
        name = a4.name
        taken = await db.scalar(
            select(func.count()).where(SavedFilter.user_id == user_id, SavedFilter.name == name)
        )
        if taken:
            raise ToolError(f"A saved filter named “{name}” already exists.")
        f = SavedFilter(user_id=user_id, name=name, query=a4.query.model_dump(mode="json"))
        db.add(f)
        await db.flush()
        return {"saved_filter_id": f.id, "name": f.name}
    if kind == "create_issue_rule":
        rule = await _issue_rule(db, IssueRuleArgs.model_validate(payload), user_id)
        mine = (Setting.user_id == user_id, Setting.key == flags.SETTING)
        row = await db.scalar(select(Setting).where(*mine).with_for_update())
        value = dict(row.value) if row and isinstance(row.value, dict) else {}
        custom: list[Any] = value["custom"] if isinstance(value.get("custom"), list) else []
        if len(custom) >= flags.MAX_CUSTOM:
            raise ToolError(f"There are already {flags.MAX_CUSTOM} rules of the user's own.")
        value["custom"] = [*custom, {**rule.model_dump(mode="json"), "on": True}]
        if row:
            row.value = value
        else:
            db.add(Setting(user_id=user_id, key=flags.SETTING, value=value))
        await db.flush()
        return {"rule_id": rule.id, "name": rule.name}
    raise ToolError(f"Unknown change {kind}.")


async def _issue_rule(db: AsyncSession, a: IssueRuleArgs, user_id: int) -> flags.CustomRule:
    """The rule the arguments describe, tried out once so one that cannot run is never saved."""
    try:
        rule = flags.CustomRule(id=f"custom:{uuid4()}", **a.model_dump())
    except ValidationError as e:
        raise ToolError(e.errors()[0]["msg"]) from e
    await flags.album_flags(db, user_id, set(), [], [rule], album_id=0)
    return rule


async def _app_change(ctx: ToolContext, kind: str, args: BaseModel) -> dict[str, Any]:
    payload = args.model_dump(mode="json")
    title = APP_TITLES[kind].format(
        name=payload.get("name", ""), n=len(payload.get("track_ids") or [])
    )
    if ctx.allow_app_changes:
        result = await apply_app_change(ctx.db, ctx.user_id, kind, payload)
        ctx.events.append({"type": "app_change", "title": title, "result": result})
        return {"done": True, **result, "_summary": title}
    proposal = AppProposal(
        user_id=ctx.user_id,
        conversation_id=ctx.conversation_id,
        kind=kind,
        title=title,
        payload=payload,
    )
    ctx.db.add(proposal)
    await ctx.db.flush()
    ctx.events.append({"type": "app_proposal", "id": proposal.id, "title": title})
    return {
        "proposal_id": proposal.id,
        "status": "waiting for the user to approve",
        "_summary": f"Proposed: {title}",
    }


@tool(
    "create_playlist",
    "app",
    "Create a playlist, optionally with tracks. Asks the user first unless they allowed it.",
    NewPlaylistArgs,
)
async def create_playlist(ctx: ToolContext, a: NewPlaylistArgs) -> dict[str, Any]:
    return await _app_change(ctx, "create_playlist", a)


@tool(
    "add_to_playlist",
    "app",
    "Add tracks to the end of a playlist. Asks the user first unless they allowed it.",
    AddToPlaylistArgs,
)
async def add_to_playlist(ctx: ToolContext, a: AddToPlaylistArgs) -> dict[str, Any]:
    return await _app_change(ctx, "add_to_playlist", a)


@tool(
    "create_smart_playlist",
    "app",
    "Create a smart playlist from a track query. Asks the user first unless they allowed it.",
    SmartPlaylistArgs,
)
async def create_smart_playlist(ctx: ToolContext, a: SmartPlaylistArgs) -> dict[str, Any]:
    return await _app_change(ctx, "create_smart_playlist", a)


@tool(
    "create_saved_filter",
    "app",
    "Save a track query as a named filter. Asks the user first unless they allowed it.",
    SavedFilterArgs,
)
async def create_saved_filter(ctx: ToolContext, a: SavedFilterArgs) -> dict[str, Any]:
    return await _app_change(ctx, "create_saved_filter", a)


@tool(
    "create_issue_rule",
    "app",
    "Add an issue flag rule of the user's own (Settings, Library, Issue Flags): albums that break "
    "it get the warning icon. It only marks albums and never changes a file. Asks the user first "
    "unless they allowed it.",
    IssueRuleArgs,
)
async def create_issue_rule(ctx: ToolContext, a: IssueRuleArgs) -> dict[str, Any]:
    rule = await _issue_rule(ctx.db, a, ctx.user_id)
    found, _ = await flags.album_flags(ctx.db, ctx.user_id, set(), [], [rule])
    return {**await _app_change(ctx, "create_issue_rule", a), "albums_flagged_now": len(found)}


def schemas() -> list[dict[str, Any]]:
    return [t.schema() for t in TOOLS.values()]
