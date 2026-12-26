"""Issue flags on album covers (PROJECT.md decision 148): which albums break the rules the user
switched on in Settings. Read only; fixing is the health report's and the tag editors' job."""

from collections import defaultdict
from typing import Any, Literal

from pydantic import BaseModel, Field, model_validator
from sqlalchemy import ColumnElement, Text, and_, cast, distinct, false, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.library import missing_tracks
from app.library import query as engine
from app.library.models import Album, Track
from app.radio.models import VocabTerm

Rule = Literal[
    "genre_not_listed",
    "mixed_years",
    "mixed_genres",
    "mixed_compilation_flag",
    "album_artist_spelling",
    "missing_art",
    "missing_track_number",
    "missing_tags",
    "missing_tracks",
    "missing_tracks_musicbrainz",
]
SETTING = "ui.flag_rules"  # where the user's choice of rules is kept (a user setting)
MAX_CUSTOM = 30


class CustomRule(BaseModel):
    """A rule the user made: an album breaks it when any (or every) track matches a filter, or
    when its tracks do not all have the same value in a field."""

    id: str = Field(pattern=r"^custom:[a-z0-9-]{1,40}$")
    name: str = Field(min_length=1, max_length=80)
    when: Literal["any", "all", "differs"]
    filter: engine.Group | None = None
    field: str | None = Field(default=None, max_length=80)

    @model_validator(mode="after")
    def _complete(self) -> "CustomRule":
        if self.when == "differs" and not self.field:
            raise ValueError("Choose the field that should be the same on every track")
        if self.when != "differs" and not (self.filter and self.filter.rules):
            raise ValueError("Add at least one condition")
        return self


def _broken(rule: CustomRule) -> ColumnElement[bool]:
    """Whether a group of tracks (an album) breaks the rule, as an aggregate."""
    if rule.when == "differs":
        _, col, _ = engine._resolve(rule.field or "")
        return func.count(distinct(func.coalesce(cast(col, Text), ""))) > 1
    assert rule.filter is not None
    match = func.coalesce(engine.compile_filter(rule.filter), false())
    return func.bool_or(match) if rule.when == "any" else func.bool_and(match)


# The scanner's own album issues (Album.issues) for these rules.
_ISSUES = {
    "mixed_years": "mixed_years",
    "mixed_genres": "mixed_genres",
    "mixed_compilation_flag": "mixed_compilation_flag",
    "split_album": "album_artist_spelling",
}


def _genre_key(col: Any) -> ColumnElement[str]:
    """vocab.key in SQL: trimmed, inner spaces collapsed, lower case."""
    return func.lower(func.regexp_replace(func.trim(col), r"\s+", " ", "g"))


async def album_flags(
    db: AsyncSession,
    user_id: int,
    rules: set[str],
    fields: list[str],
    custom: list[CustomRule] | None = None,
    album_id: int | None = None,
) -> tuple[dict[int, list[str]], dict[int, list[str]]]:
    """(album id -> the rules it breaks, album id -> which of `fields` a track lacks), for albums
    breaking at least one; `album_id` looks at that album only."""
    out: dict[int, set[str]] = defaultdict(set)
    lacking: dict[int, list[str]] = defaultdict(list)
    present = Track.status == "present"
    if album_id is not None:
        present = and_(present, Track.album_id == album_id)
    if rules & {*_ISSUES.values(), "missing_art"}:
        rows = await db.execute(
            select(Album.id, Album.issues, Album.art_track_id, Album.art_folder_image).where(
                Album.track_count > 0, *([Album.id == album_id] if album_id is not None else [])
            )
        )
        for aid, issues, art, folder in rows:
            for i in issues or []:
                if (r := _ISSUES.get(str(i.get("type")))) in rules:
                    out[aid].add(r)
            if "missing_art" in rules and art is None and folder is None:
                out[aid].add("missing_art")
    if "genre_not_listed" in rules:
        g = func.unnest(Track.genres).label("g")
        sub = select(Track.album_id, g).where(present, Track.album_id.is_not(None)).subquery()
        listed = select(VocabTerm.name_key).where(
            VocabTerm.user_id == user_id, VocabTerm.kind == "genre"
        )
        rows = await db.execute(
            select(sub.c.album_id).where(_genre_key(sub.c.g).not_in(listed)).distinct()
        )
        for (aid,) in rows:
            out[aid].add("genre_not_listed")
    if "missing_tracks" in rules:
        for aid in await missing_tracks.gaps(db, album_id):
            out[aid].add("missing_tracks")
    if "missing_tracks_musicbrainz" in rules:
        for aid in await missing_tracks.from_releases(db, album_id):
            out[aid].add("missing_tracks_musicbrainz")
    # The rest in one pass over the tracks: (rule, the tag it is about, whether an album breaks it).
    checks: list[tuple[str, str | None, ColumnElement[bool]]] = []
    if "missing_track_number" in rules:
        checks.append(("missing_track_number", None, func.bool_or(Track.track_no.is_(None))))
    if "missing_tags" in rules:
        checks += [("missing_tags", f, func.bool_or(~Track.tags.has_key(f))) for f in fields]
    checks += [(c.id, None, _broken(c)) for c in custom or []]
    if checks:
        pm = engine.PM
        rows = await db.execute(
            select(Track.album_id, *(c.label(f"c{i}") for i, (_, _, c) in enumerate(checks)))
            .outerjoin(pm, and_(pm.track_id == Track.id, pm.user_id == user_id))
            .where(present, Track.album_id.is_not(None))
            .group_by(Track.album_id)
        )
        for aid, *broken in rows:
            assert aid is not None
            for (rule, tag, _), hit in zip(checks, broken, strict=True):
                if hit:
                    out[aid].add(rule)
                    if tag is not None:
                        lacking[aid].append(tag)
    order = [*Rule.__args__, *(c.id for c in custom or [])]  # type: ignore[attr-defined]
    return {a: sorted(r, key=order.index) for a, r in out.items()}, lacking
