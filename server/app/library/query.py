"""Track query engine (T3.4): filter groups, multi-column sort, keyset paging, full-text search.

Clients send field names, operators and values only. Every field maps to a known column,
a personal-metadata column or a JSONB tag key, so no SQL ever comes from a client.
"""

import base64
import json
import re
from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta
from typing import Annotated, Any, Literal

from fastapi import HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import (
    ColumnElement,
    Integer,
    Select,
    SmallInteger,
    Text,
    and_,
    cast,
    exists,
    false,
    func,
    literal,
    not_,
    or_,
    select,
    true,
    tuple_,
)
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.library import virtual
from app.library.models import PersonalMetadata, Track

Kind = Literal["text", "number", "date", "bool"]
Op = Literal[
    "eq",
    "neq",
    "contains",
    "starts_with",
    "in",
    "not_in",
    "gt",
    "gte",
    "lt",
    "lte",
    "between",
    "empty",
    "not_empty",
    "last_days",
]

OPS: dict[Kind, set[str]] = {
    "text": {"eq", "neq", "contains", "starts_with", "in", "not_in", "empty", "not_empty"},
    "number": {
        "eq",
        "neq",
        "in",
        "not_in",
        "gt",
        "gte",
        "lt",
        "lte",
        "between",
        "empty",
        "not_empty",
    },
    "date": {"gt", "gte", "lt", "lte", "between", "empty", "not_empty", "last_days"},
    "bool": {"eq", "neq"},
}

PM = aliased(PersonalMetadata, name="pm")

# Field name -> (kind, column). Personal fields come from the caller's own row.
FIELDS: dict[str, tuple[Kind, Any]] = {
    "title": ("text", Track.title),
    "artist": ("text", Track.artist),
    "album": ("text", Track.album),
    "album_artist": ("text", Track.album_artist),
    "genre": ("text", Track.genre),
    "date": ("text", Track.date),
    "format": ("text", Track.format),
    "codec": ("text", Track.codec),
    "path": ("text", Track.relative_path),
    "folder": ("text", Track.folder),
    "status": ("text", Track.status),
    "year": ("number", Track.year),
    "track_no": ("number", Track.track_no),
    "track_total": ("number", Track.track_total),
    "disc_no": ("number", Track.disc_no),
    "disc_total": ("number", Track.disc_total),
    "duration": ("number", Track.duration),
    "bitrate": ("number", Track.bitrate),
    "sample_rate": ("number", Track.sample_rate),
    "bit_depth": ("number", Track.bit_depth),
    "channels": ("number", Track.channels),
    "file_size": ("number", Track.file_size),
    "id": ("number", Track.id),
    "album_id": ("number", Track.album_id),
    "library_root_id": ("number", Track.library_root_id),
    "added": ("date", Track.created_at),
    "updated": ("date", Track.updated_at),
    "compilation": ("bool", Track.compilation),
    "has_lyrics": ("bool", Track.has_lyrics),
    "has_art": ("bool", Track.has_embedded_art),
    "rating": ("number", PM.rating),
    "album_rating": ("number", PM.album_rating),
    "loved": ("bool", func.coalesce(PM.loved, false())),
    "play_count": ("number", func.coalesce(PM.play_count, 0)),
    "skip_count": ("number", func.coalesce(PM.skip_count, 0)),
    "last_played": ("date", PM.last_played),
}
# What a virtual tag's pattern can name besides any raw tag (library/virtual.py).
VIRTUAL_TOKENS: dict[str, Any] = {
    "title": Track.title,
    "artist": Track.artist,
    "album": Track.album,
    "albumartist": Track.album_artist,
    "genre": Track.genre,
    "date": Track.date,
    "year": Track.year,
    "decade": func.nullif(Track.year // 10 * 10, 0),
    "track": Track.track_no,
    "tracktotal": Track.track_total,
    "disc": Track.disc_no,
    "disctotal": Track.disc_total,
    "format": Track.format,
    "codec": Track.codec,
    "bitrate": (Track.bitrate + 500) // 1000,
    "rating": func.rtrim(func.to_char(PM.rating / 20.0, "FM0.9"), "."),  # stars: 4, 4.5
    "plays": func.coalesce(PM.play_count, 0),
}
TAG_PREFIX = "tag:"
RANDOM = "random"  # only to sort by
TAG_NAME = re.compile(r"^[a-z0-9][a-z0-9_ .:/-]{0,63}$")
MAX_RULES = 100
MAX_FIELD = 300  # a virtual tag is named by its pattern
MAX_DEPTH = 5
EPOCH = datetime(1970, 1, 1, tzinfo=UTC)

Scalar = str | int | float | bool


class Rule(BaseModel):
    field: str = Field(max_length=MAX_FIELD)
    op: Op
    value: Scalar | None = None
    # For "in" and "not_in" (up to 1000 values) and "between" (exactly two).
    values: list[Scalar] | None = Field(default=None, max_length=1000)


class Group(BaseModel):
    op: Literal["and", "or"] = "and"
    rules: list["Rule | Group"] = Field(default_factory=list, max_length=MAX_RULES)


Group.model_rebuild()


class SortKey(BaseModel):
    field: str = Field(max_length=MAX_FIELD)
    desc: bool = False


class TrackQuery(BaseModel):
    """A saved-filter body: everything except paging."""

    filter: Group | None = None
    q: Annotated[str | None, Field(max_length=200)] = None
    sort: list[SortKey] = Field(default_factory=list, max_length=6)
    include_missing: bool = False


DEFAULT_SORT = [SortKey(field="artist"), SortKey(field="album"), SortKey(field="disc_no"),
                SortKey(field="track_no")]  # fmt: skip


def bad(message: str) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, message)


# A field's (kind, column, tag name): the tracks' own below, or another list's (the Feed).
Resolve = Callable[[str], tuple[Kind, Any, str | None]]


def _token(name: str) -> ColumnElement[Any]:
    """A virtual tag's {name} as text."""
    if name in VIRTUAL_TOKENS:
        return cast(VIRTUAL_TOKENS[name], Text)
    if not TAG_NAME.match(name):
        raise ValueError(f"{{{name}}} is not a tag name.")
    return Track.tags[name].op("->>")(0)


def _resolve(field: str) -> tuple[Kind, Any, str | None]:
    """(kind, column, tag name). Tag fields are text over a JSONB array of strings."""
    if field.startswith(TAG_PREFIX):
        name = field[len(TAG_PREFIX) :].lower()
        if not TAG_NAME.match(name):
            raise bad(f"Invalid tag field: {field}")
        return "text", Track.tags[name], name
    if field.startswith(virtual.PREFIX):
        try:
            return "text", virtual.expression(field[len(virtual.PREFIX) :], _token), None
        except ValueError as e:
            raise bad(str(e)) from e
    if field not in FIELDS:
        raise bad(f"Unknown field: {field}")
    kind, col = FIELDS[field]
    return kind, col, None


# --- values --------------------------------------------------------------------------


def _is_int_col(col: Any) -> bool:
    return isinstance(col.type, Integer | SmallInteger)


def _number(col: Any, v: Any) -> int | float:
    if isinstance(v, bool) or not isinstance(v, int | float):
        raise bad("Expected a number")
    if _is_int_col(col):
        if isinstance(v, float) and not v.is_integer():
            raise bad("Expected a whole number")
        return int(v)
    return float(v)


def _date(v: Any) -> datetime:
    if not isinstance(v, str):
        raise bad("Expected a date")
    try:
        d = datetime.fromisoformat(v) if "T" in v or " " in v else None
        if d is None:
            day = date.fromisoformat(v)
            d = datetime(day.year, day.month, day.day)
    except ValueError as e:
        raise bad(f"Invalid date: {v}") from e
    return d if d.tzinfo else d.replace(tzinfo=UTC)


def _text(v: Any) -> str:
    if not isinstance(v, str) or len(v) > 500:
        raise bad("Expected text (up to 500 characters)")
    return v


def like_escape(v: str) -> str:
    return v.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


# --- filters -------------------------------------------------------------------------


def _tag_any(col: Any, pred: Any) -> ColumnElement[bool]:
    """True when any value of the tag array matches pred(value_column)."""
    elems = func.jsonb_array_elements_text(col).table_valued("value").render_derived()
    return exists(select(literal(1)).select_from(elems).where(pred(func.lower(elems.c.value))))


def _rule(r: Rule, resolve: Resolve) -> ColumnElement[bool]:
    kind, col, tag = resolve(r.field)
    op = r.op
    if op not in OPS[kind]:
        raise bad(f"Operator {op} does not apply to {r.field}")
    if op in ("empty", "not_empty"):
        if tag is not None:
            cond: ColumnElement[bool] = Track.tags.has_key(tag)
        elif kind == "text":
            cond = func.coalesce(col, "") != ""
        else:
            cond = col.is_not(None)
        return not_(cond) if op == "empty" else cond

    if kind == "text":
        if op in ("in", "not_in"):
            vals = [_text(v).lower() for v in r.values or []]
            if not vals:
                raise bad(f"{op} needs at least one value")
            if tag is not None:
                cond = _tag_any(col, lambda e: e.in_(vals))
            else:
                cond = func.lower(func.coalesce(col, "")).in_(vals)
            return not_(cond) if op == "not_in" else cond
        v = _text(r.value).lower()
        if op in ("eq", "neq"):
            if tag is not None:
                cond = _tag_any(col, lambda e: e == v)
            else:
                cond = func.lower(func.coalesce(col, "")) == v
            return not_(cond) if op == "neq" else cond
        pattern = f"%{like_escape(v)}%" if op == "contains" else f"{like_escape(v)}%"
        if tag is not None:
            return _tag_any(col, lambda e: e.like(pattern, escape="\\"))
        return col.ilike(pattern, escape="\\")

    if kind == "bool":
        if not isinstance(r.value, bool):
            raise bad("Expected true or false")
        cond = func.coalesce(col, false()) == r.value
        return not_(cond) if op == "neq" else cond

    if kind == "number":
        if op in ("in", "not_in"):
            vals = [_number(col, v) for v in r.values or []]
            if not vals:
                raise bad(f"{op} needs at least one value")
            # NULL is never "in" a list, so not_in keeps blank values; "empty" rules handle them.
            return col.in_(vals) if op == "in" else or_(col.is_(None), col.not_in(vals))
        conv = lambda v: _number(col, v)  # noqa: E731
    else:
        if op == "last_days":
            days = r.value
            if isinstance(days, bool) or not isinstance(days, int) or not 0 < days <= 36500:
                raise bad("last_days needs a number of days")
            return col >= func.now() - timedelta(days=days)
        conv = _date

    if op == "between":
        if not r.values or len(r.values) != 2:
            raise bad("between needs two values")
        lo, hi = conv(r.values[0]), conv(r.values[1])
        return col.between(lo, hi)
    v = conv(r.value)
    return {
        "eq": col == v,
        "neq": col.is_distinct_from(v),
        "gt": col > v,
        "gte": col >= v,
        "lt": col < v,
        "lte": col <= v,
    }[op]


def compile_filter(
    g: Group, depth: int = 0, count: list[int] | None = None, resolve: Resolve = _resolve
) -> ColumnElement[bool]:
    count = [0] if count is None else count
    if depth > MAX_DEPTH:
        raise bad(f"Filters can nest at most {MAX_DEPTH} groups deep")
    parts: list[ColumnElement[bool]] = []
    for item in g.rules:
        count[0] += 1
        if count[0] > MAX_RULES:
            raise bad(f"Filters can have at most {MAX_RULES} rules")
        parts.append(
            compile_filter(item, depth + 1, count, resolve)
            if isinstance(item, Group)
            else _rule(item, resolve)
        )
    if not parts:
        return true()
    return and_(*parts) if g.op == "and" else or_(*parts)


def ts_query(q: str) -> Any | None:
    """Prefix full-text query over title, artists, album and genre; None for no words."""
    words = re.findall(r"\w+", q.lower())[:10]
    if not words:
        return None
    return func.to_tsquery("simple", " & ".join(f"{w}:*" for w in words))


def search_condition(q: str) -> ColumnElement[bool] | None:
    tsq = ts_query(q)
    return None if tsq is None else Track.search.op("@@")(tsq)


# --- sorting and paging --------------------------------------------------------------


def today() -> str:
    return datetime.now(UTC).date().isoformat()


def sort_expr(field: str) -> tuple[Kind, Any]:
    """The key a field sorts by. NULLs become a low sentinel so keyset comparisons work."""
    if field == RANDOM:
        # New every day (UTC) and the same all day, so pages and devices agree on the order.
        return "text", func.md5(func.concat(Track.id, ":", today()))
    kind, col, tag = _resolve(field)
    if tag is not None:
        return "text", func.lower(func.coalesce(Track.tags[tag].op("->>")(0), ""))
    if not getattr(getattr(col, "expression", col), "nullable", True):
        return kind, func.lower(col) if kind == "text" else col
    if kind == "text":
        return kind, func.lower(func.coalesce(col, ""))
    if kind == "number":
        return kind, func.coalesce(col, -1)
    if kind == "date":
        return kind, func.coalesce(col, EPOCH)
    return kind, func.coalesce(col, false())


def _encode(values: list[Any], row_id: int) -> str:
    out = [v.isoformat() if isinstance(v, datetime) else v for v in values]
    return base64.urlsafe_b64encode(json.dumps([out, row_id]).encode()).decode().rstrip("=")


def _decode(cursor: str, keys: list[tuple[Kind, Any]]) -> tuple[list[Any], int]:
    try:
        raw, row_id = json.loads(base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)))
        if not isinstance(row_id, int) or not isinstance(raw, list) or len(raw) != len(keys):
            raise ValueError
        values: list[Any] = []
        for (kind, expr), v in zip(keys, raw, strict=True):
            if kind == "text" and isinstance(v, str):
                values.append(v)
            elif kind == "number" and isinstance(v, int | float) and not isinstance(v, bool):
                values.append(int(v) if _is_int_col(expr) else float(v))
            elif kind == "date" and isinstance(v, str):
                values.append(datetime.fromisoformat(v))
            elif kind == "bool" and isinstance(v, bool):
                values.append(v)
            else:
                raise ValueError
        return values, row_id
    except (ValueError, TypeError) as e:
        raise bad("Invalid cursor") from e


def _after(exprs: list[Any], descs: list[bool], values: list[Any]) -> ColumnElement[bool]:
    """Rows after the cursor in (exprs..., id) order with mixed directions."""
    if len(set(descs)) == 1:  # one direction: a row comparison the index can use
        pair = tuple_(*exprs)
        return pair < tuple_(*values) if descs[0] else pair > tuple_(*values)
    ors: list[ColumnElement[bool]] = []
    for i, (e, d) in enumerate(zip(exprs, descs, strict=True)):
        eqs = [exprs[j] == values[j] for j in range(i)]
        ors.append(and_(*eqs, e < values[i] if d else e > values[i]))
    return or_(*ors)


def base_query(user_id: int, query: TrackQuery) -> Select[Track, PersonalMetadata]:
    q = select(Track, PM).outerjoin(PM, and_(PM.track_id == Track.id, PM.user_id == user_id))
    if not query.include_missing:
        q = q.where(Track.status == "present")
    if query.filter is not None:
        q = q.where(compile_filter(query.filter))
    if query.q and (cond := search_condition(query.q)) is not None:
        q = q.where(cond)
    return q


async def run(
    db: AsyncSession,
    user_id: int,
    query: TrackQuery,
    *,
    cursor: str | None,
    limit: int,
    with_total: bool = False,
    offset: int = 0,
) -> tuple[list[tuple[Track, PersonalMetadata | None]], str | None, int | None]:
    sort = query.sort or DEFAULT_SORT
    keys = [sort_expr(s.field) for s in sort]
    exprs = [e for _, e in keys] + [Track.id]
    # The id tiebreak follows the last key's direction so one-direction sorts stay a row compare.
    descs = [s.desc for s in sort] + [sort[-1].desc]
    q = base_query(user_id, query)
    total = None
    if with_total:
        total = (await db.execute(select(func.count()).select_from(q.subquery()))).scalar_one()
    if cursor:
        values, row_id = _decode(cursor, keys)
        q = q.where(_after(exprs, descs, [*values, row_id]))
    elif offset:
        # Offset paging lets a virtual table jump straight to any row; cursors stay cheapest
        # for walking forward.
        q = q.offset(offset)
    order = [e.desc() if d else e.asc() for e, d in zip(exprs, descs, strict=True)]
    rows = (await db.execute(q.add_columns(*exprs[:-1]).order_by(*order).limit(limit + 1))).all()
    more = len(rows) > limit
    rows = rows[:limit]
    nxt = _encode(list(rows[-1][2:]), rows[-1][0].id) if more and rows else None
    return [(r[0], r[1]) for r in rows], nxt, total


async def virtual_values(
    db: AsyncSession, user_id: int, ids: list[int], patterns: list[str]
) -> dict[int, list[str]]:
    """What virtual tags show for these tracks."""
    if not ids or not patterns:
        return {}
    exprs = [_resolve(virtual.PREFIX + p)[1] for p in patterns]
    rows = await db.execute(
        select(Track.id, *exprs)
        .outerjoin(PM, and_(PM.track_id == Track.id, PM.user_id == user_id))
        .where(Track.id.in_(ids))
    )
    return {r[0]: list(r[1:]) for r in rows}


async def column_values(
    db: AsyncSession,
    user_id: int,
    query: TrackQuery,
    field: str,
    *,
    search: str | None,
    limit: int,
) -> tuple[list[tuple[Scalar | None, int]], bool]:
    """A column's distinct values over the query's tracks, with counts, for the column filter.
    Text values are grouped without case (as filters compare them); None is the blank value.
    Returns (values, more)."""
    kind, col, tag = _resolve(field)
    if tag is not None or kind == "date":
        raise bad(f"{field} has no value list")
    q = base_query(user_id, query)
    if kind == "text":
        key: Any = func.lower(func.coalesce(col, ""))
        shown: Any = func.min(col)
        if search:
            q = q.where(key.like(f"%{like_escape(search.lower())}%", escape="\\"))
    else:
        key = shown = col
        if search:
            q = q.where(func.cast(col, Text).like(f"%{like_escape(search)}%", escape="\\"))
    rows = (
        await db.execute(
            q.with_only_columns(key, shown, func.count())
            .group_by(key)
            .order_by(key.asc().nulls_first())
            .limit(limit + 1)
        )
    ).all()
    out: list[tuple[Scalar | None, int]] = []
    for k, value, n in rows[:limit]:
        if kind == "text":
            out.append((None if k == "" else value, n))
        else:
            out.append((value, n))
    return out, len(rows) > limit
