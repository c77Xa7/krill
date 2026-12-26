"""Batch tag editing (T4.3): operations over a selection or a filter, built as a change plan.

Nothing is written here. The plan's items hold each file's old and new values exactly as they
will be written, so the dry-run and the result match.
"""

import re
from collections import defaultdict
from pathlib import PurePosixPath
from typing import Annotated, Literal

from pydantic import BaseModel, Field, field_validator, model_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app import settings_service
from app.library import organise, plans, writer
from app.library import query as engine
from app.library.models import ChangePlan, Track
from app.library.reader import _key

Values = list[str] | None


class Target(BaseModel):
    """Exactly one of: track IDs (in this order), album IDs (their tracks, album by album, in
    disc and track order), or a track query (in its sort order)."""

    track_ids: list[int] | None = Field(default=None, min_length=1, max_length=plans.MAX_ITEMS)
    album_ids: list[int] | None = Field(default=None, min_length=1, max_length=5000)
    query: engine.TrackQuery | None = None

    @model_validator(mode="after")
    def _one(self) -> "Target":
        if sum(x is not None for x in (self.track_ids, self.album_ids, self.query)) != 1:
            raise ValueError("Give exactly one of track_ids, album_ids or query")
        return self


async def resolve_target(db: AsyncSession, user_id: int, target: Target) -> list[Track]:
    if target.track_ids is not None:
        rows = (
            await db.execute(
                select(Track).where(Track.id.in_(target.track_ids), Track.status == "present")
            )
        ).scalars()
        by_id = {t.id: t for t in rows}
        return [by_id[i] for i in dict.fromkeys(target.track_ids) if i in by_id]
    if target.album_ids is not None:
        order = {a: i for i, a in enumerate(dict.fromkeys(target.album_ids))}
        rows = (
            await db.execute(
                select(Track)
                .where(Track.album_id.in_(order), Track.status == "present")
                .limit(plans.MAX_ITEMS + 1)
            )
        ).scalars()
        tracks = list(rows)
        if len(tracks) > plans.MAX_ITEMS:
            raise plans.PlanError(f"The albums hold more than {plans.MAX_ITEMS:,} tracks.")
        return sorted(
            tracks,
            key=lambda t: (
                order[t.album_id or 0],
                t.disc_no or 0,
                t.track_no or 0,
                t.relative_path,
            ),
        )
    assert target.query is not None
    q = engine.base_query(user_id, target.query)
    for key in target.query.sort or engine.DEFAULT_SORT:
        _, expr = engine.sort_expr(key.field)
        q = q.order_by(expr.desc() if key.desc else expr)
    rows = (await db.execute(q.order_by(Track.id).limit(plans.MAX_ITEMS + 1))).all()
    if len(rows) > plans.MAX_ITEMS:
        raise plans.PlanError(
            f"The filter matches more than {plans.MAX_ITEMS:,} tracks. Narrow it first."
        )
    return [t for t, _ in rows]


FieldName = Annotated[str, Field(min_length=1, max_length=64)]


class SetOp(BaseModel):
    op: Literal["set"]
    field: FieldName
    values: list[Annotated[str, Field(max_length=1000)]] = Field(min_length=1, max_length=50)

    @field_validator("values")
    @classmethod
    def _not_blank(cls, v: list[str]) -> list[str]:
        if not any(x.strip() for x in v):
            raise ValueError("Set needs a value. To remove a field, use Clear.")
        return v


class ClearOp(BaseModel):
    op: Literal["clear"]
    field: FieldName


class ReplaceOp(BaseModel):
    op: Literal["replace"]
    field: FieldName
    find: str = Field(min_length=1, max_length=200)
    replace: str = Field(default="", max_length=1000)
    regex: bool = False
    case_sensitive: bool = False


class CaseOp(BaseModel):
    op: Literal["case"]
    field: FieldName
    mode: Literal["upper", "lower", "title", "sentence"]


class RenumberOp(BaseModel):
    """Track numbers in target order, from `start`, restarting for each album and disc."""

    op: Literal["renumber"]
    start: int = Field(default=1, ge=1, le=9999)
    per_album: bool = True
    set_total: bool = False


class TextOp(BaseModel):
    """Excel's TEXTBEFORE and TEXTAFTER: the text before or after the `instance`-th `delimiter`
    (a negative instance counts from the end). A value without that delimiter, or that would
    become empty, stays as it is."""

    op: Literal["text"]
    field: FieldName
    mode: Literal["before", "after"]
    delimiter: str = Field(min_length=1, max_length=100)
    instance: int = Field(default=1, ge=-50, le=50)
    case_sensitive: bool = True

    @model_validator(mode="after")
    def _instance(self) -> "TextOp":
        if self.instance == 0:
            raise ValueError("The instance is 1 or more, or -1 or less to count from the end")
        return self


class StripNumberOp(BaseModel):
    """Removes the track's own number from the start of a field ("1 The Song", "01. The Song",
    "1 - The Song" become "The Song" on track 1). Other leading numbers are left alone, so
    "99 Luftballons" on track 4 keeps its name. With `hash` a "#" before the number goes with it
    ("#1 The Song")."""

    op: Literal["strip_number"]
    field: FieldName = "title"
    hash: bool = False


class SplitOp(BaseModel):
    """A field holding two values split in two at `delimiter` ("Artist - Title" in the title of a
    compilation): the `first` part stays in `field`, or moves to `to`. With the artist first the
    title splits at the first delimiter, with the title first at the last one. A value without
    the delimiter, or with nothing on one side, stays as it is."""

    op: Literal["split"]
    field: FieldName = "title"
    to: FieldName = "artist"
    delimiter: str = Field(default=" - ", min_length=1, max_length=100)
    first: Literal["to", "field"] = "to"


class MapOp(BaseModel):
    """Exact values to other values (Tidy values): each listed value becomes its new one,
    duplicates then dropped; other values stay."""

    op: Literal["map"]
    field: FieldName
    mapping: dict[str, Annotated[str, Field(min_length=1, max_length=1000)]] = Field(
        min_length=1, max_length=20_000
    )


class EachOp(BaseModel):
    """A value of its own for each track (Health's By hand, track by track); a track that is not
    listed stays as it is."""

    op: Literal["each"]
    field: FieldName
    values: dict[int, Annotated[str, Field(min_length=1, max_length=1000)]] = Field(
        min_length=1, max_length=plans.MAX_ITEMS, description="By track ID; several with ;"
    )


class CopyOp(BaseModel):
    op: Literal["copy"]
    field: FieldName
    to: FieldName


Op = Annotated[
    SetOp
    | ClearOp
    | ReplaceOp
    | CaseOp
    | RenumberOp
    | CopyOp
    | MapOp
    | EachOp
    | TextOp
    | StripNumberOp
    | SplitOp,
    Field(discriminator="op"),
]


class BatchRequest(BaseModel):
    target: Target
    ops: list[Op] = Field(min_length=1, max_length=20)
    organise: bool = Field(
        default=False,
        description="Also move the changed files to where Settings' organiser pattern puts them "
        "with their new tags, removing folders left empty",
    )


def _field(name: str) -> str:
    from app.library.tags_api import FIELD_NAME, RESERVED

    key = _key(name)
    if RESERVED.match(key) or not FIELD_NAME.match(key):
        raise plans.PlanError(f"“{name}” cannot be batch edited.")
    return key


def _title(s: str) -> str:
    return " ".join(w[:1].upper() + w[1:].lower() for w in s.split(" "))


def _case(s: str, mode: str) -> str:
    if mode == "upper":
        return s.upper()
    if mode == "lower":
        return s.lower()
    if mode == "title":
        return _title(s)
    low = s.lower()
    return low[:1].upper() + low[1:]


def _compile(op: ReplaceOp) -> re.Pattern[str]:
    flags = 0 if op.case_sensitive else re.IGNORECASE
    try:
        # shortcut: user regexes run unbounded; fine for the single owner, add a timeout
        # (e.g. the `regex` package) if untrusted users can ever reach this.
        return re.compile(op.find if op.regex else re.escape(op.find), flags)
    except re.error as e:
        raise plans.PlanError(f"The search pattern is not valid: {e}.") from e


def text_part(value: str, op: TextOp) -> str:
    flags = 0 if op.case_sensitive else re.IGNORECASE
    found = list(re.finditer(re.escape(op.delimiter), value, flags))
    if len(found) < abs(op.instance):
        return value
    m = found[op.instance - 1 if op.instance > 0 else op.instance]
    out = (value[: m.start()] if op.mode == "before" else value[m.end() :]).strip()
    return out or value


_SEP = r"[\s\-\u2013\u2014._):]"


def strip_number(value: str, number: Values, hash_too: bool = False) -> str:
    m = re.match(r"\s*(\d+)", (number or [""])[0])
    if not m:
        return value
    n = int(m.group(1))
    lead = r"\s*(?:#\s*)?" if hash_too else r"\s*"
    out = re.sub(rf"^{lead}0*{n}(?={_SEP}){_SEP}*", "", value, count=1).strip()
    return out or value


def split_two(value: str, op: SplitOp) -> tuple[str, str] | None:
    """(what stays in the field, what goes to `to`), or None when the value has no clean split."""
    at = value.find(op.delimiter) if op.first == "to" else value.rfind(op.delimiter)
    if at < 0:
        return None
    a, b = value[:at].strip(), value[at + len(op.delimiter) :].strip()
    if not a or not b:
        return None
    return (b, a) if op.first == "to" else (a, b)


def split_values(values: list[str]) -> list[str]:
    """ ";" separates values in every field, as in the tag editors: "Electronic; Experimental"
    is two values. Each is trimmed; empty ones and repeats go."""
    parts = (p.strip() for v in values for p in v.split(";"))
    return list(dict.fromkeys(p for p in parts if p))


def apply_ops(tracks: list[Track], ops: list[Op]) -> list[dict[str, Values]]:
    """Each track's tags after the operations, as {field: values or None}, in target order."""
    states: list[dict[str, Values]] = [{k: list(v) for k, v in t.tags.items()} for t in tracks]
    for op in ops:
        if isinstance(op, RenumberOp):
            counters: dict[object, list[int]] = defaultdict(list)
            for i, t in enumerate(tracks):
                group = (t.album_id, t.disc_no) if op.per_album else None
                counters[group].append(i)
            for idx in counters.values():
                for n, i in enumerate(idx, start=op.start):
                    states[i]["tracknumber"] = [str(n)]
                    if op.set_total:
                        states[i]["tracktotal"] = [str(len(idx) + op.start - 1)]
            continue
        field = _field(op.field)
        pattern = _compile(op) if isinstance(op, ReplaceOp) else None
        to = _field(op.to) if isinstance(op, (CopyOp, SplitOp)) else None
        # A track without a title shows its file name; edits that change text start from it.
        from_name = field == "title" and isinstance(op, (ReplaceOp, CaseOp, TextOp, StripNumberOp))
        for t, state in zip(tracks, states, strict=True):
            cur = state.get(field)
            borrowed, had = None, field in state
            if from_name and not cur:
                borrowed = cur = state[field] = [PurePosixPath(t.relative_path).stem]
            if isinstance(op, SetOp):
                state[field] = [v.strip() for v in op.values if v.strip()] or None
            elif isinstance(op, EachOp):
                if value := op.values.get(t.id, "").strip():
                    state[field] = [value]
            elif isinstance(op, ClearOp):
                state[field] = None
            elif isinstance(op, ReplaceOp) and cur:
                assert pattern is not None
                repl = op.replace if op.regex else op.replace.replace("\\", "\\\\")
                try:
                    out = [pattern.sub(repl, v).strip() for v in cur]
                except (re.error, IndexError) as e:
                    raise plans.PlanError(f"The replacement is not valid: {e}.") from e
                state[field] = [v for v in out if v] or None
            elif isinstance(op, CaseOp) and cur:
                state[field] = [_case(v, op.mode) for v in cur]
            elif isinstance(op, MapOp) and cur:
                mapped = [op.mapping.get(v, v).strip() for v in cur]
                state[field] = list(dict.fromkeys(v for v in mapped if v)) or None
            elif isinstance(op, TextOp) and cur:
                state[field] = [text_part(v, op) for v in cur]
            elif isinstance(op, StripNumberOp) and cur:
                state[field] = [strip_number(v, state.get("tracknumber"), op.hash) for v in cur]
            elif isinstance(op, SplitOp) and cur and len(cur) == 1:
                assert to is not None
                if parts := split_two(cur[0], op):
                    state[field], state[to] = [parts[0]], [parts[1]]
            elif isinstance(op, CopyOp):
                assert to is not None
                if cur:  # nothing to copy: what is there stays
                    state[to] = list(cur)
            for name in (field, to):
                if name and (vals := state.get(name)) and any(";" in v for v in vals):
                    state[name] = split_values(vals) or None
            if borrowed is not None and state.get(field) == borrowed:
                # Unchanged: the track keeps no title rather than gaining its file name.
                if had:
                    state[field] = t.tags[field]
                else:
                    del state[field]
    return states


def describe(ops: list[Op]) -> str:
    parts = []
    for op in ops:
        if isinstance(op, RenumberOp):
            parts.append("renumber tracks")
        elif isinstance(op, CopyOp):
            parts.append(f"copy {op.field} to {op.to}")
        elif isinstance(op, ReplaceOp):
            parts.append(f"replace in {op.field}")
        elif isinstance(op, CaseOp):
            parts.append(f"{op.mode} case {op.field}")
        elif isinstance(op, MapOp):
            parts.append(f"tidy {op.field}")
        elif isinstance(op, EachOp):
            parts.append(f"set {op.field} track by track")
        elif isinstance(op, TextOp):
            fn = "TEXTBEFORE" if op.mode == "before" else "TEXTAFTER"
            parts.append(f'{op.field} = {fn}({op.field}, "{op.delimiter}", {op.instance})')
        elif isinstance(op, StripNumberOp):
            parts.append(f"remove track numbers from {op.field}")
        elif isinstance(op, SplitOp):
            parts.append(f'split {op.to} from {op.field} at "{op.delimiter}"')
        else:
            parts.append(f"{op.op} {op.field}")
    return ", ".join(parts)


async def count_changes(db: AsyncSession, user_id: int, req: BatchRequest) -> int:
    """How many tracks the operations would change (find and replace shows it before Apply)."""
    tracks = await resolve_target(db, user_id, req.target)
    return sum(
        any((v or None) != (t.tags.get(f) or None) for f, v in new.items())
        for t, new in zip(tracks, apply_ops(tracks, req.ops), strict=True)
    )


def tag_item(t: Track, new: dict[str, Values], note: str | None = None) -> plans.NewItem | None:
    """The plan item that gives a track these values, as its file will hold them; None when it has
    them already."""
    from app.library.tags_api import validate_changes

    old = t.tags
    changed = {f: v for f, v in new.items() if (v or None) != (old.get(f) or None)}
    if not changed:
        return None
    try:
        valid = validate_changes(changed)
    except ValueError as e:
        raise plans.PlanError(f"{t.relative_path}: {e}.") from e
    valid = writer.fold_pairs(PurePosixPath(t.relative_path).suffix, old, valid)
    changes = {f: {"old": old.get(f), "new": v} for f, v in valid.items()}
    changes = {f: c for f, c in changes.items() if (c["old"] or None) != (c["new"] or None)}
    return plans.NewItem(t, "tags", changes, note=note) if changes else None


async def build_plan(
    db: AsyncSession, user_id: int, req: BatchRequest, *, source: str = "batch", title: str = ""
) -> ChangePlan:
    tracks = await resolve_target(db, user_id, req.target)
    if not tracks:
        raise plans.PlanError("No tracks match, so there is nothing to change.")
    states = apply_ops(tracks, req.ops)
    items: list[plans.NewItem] = []
    for t, new in zip(tracks, states, strict=True):
        if (item := tag_item(t, new)) is not None:
            items.append(item)
    if not items:
        raise plans.PlanError("These operations would not change any track.")
    n = len(items)
    options: dict[str, object] = {"ops": [op.model_dump() for op in req.ops]}
    moves: list[plans.NewItem] = []
    if req.organise:
        pattern = await settings_service.get(db, "organiser.pattern")
        assert isinstance(pattern, str)
        # The moves come after every tag write, so each file is tagged where it is, then moved.
        new_tags = {i.track.id: {f: c["new"] for f, c in i.changes.items()} for i in items}
        moves = await organise.move_items(db, [i.track for i in items], pattern, new_tags)
        options |= {"pattern": pattern, "cleanup_empty": True}
    then = f", {len(moves):,} moved" if moves else ""
    plan = await plans.new_plan(
        db,
        user_id,
        source,
        title or f"Batch edit: {describe(req.ops)} ({n:,} track{'s' if n != 1 else ''}{then})",
        options,
    )
    await plans.add_items(db, plan, items + moves)
    return plan
