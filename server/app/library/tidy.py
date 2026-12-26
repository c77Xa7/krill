"""Tidy values: find a tag field's near-duplicate values ("The Trilogy Tapes" and "Trilogy
Tapes", "Drum & Bass" and "drum'n'bass") and merge each group into one value through a batch
plan the user reviews. Nothing here writes a file."""

import re
import unicodedata
from collections import defaultdict
from typing import Annotated

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import array

from app.auth.deps import CurrentAuth, DbSession
from app.library import batch, plans
from app.library.models import Track
from app.library.plans_api import PlanOut, plan_out

router = APIRouter(prefix="/api/tidy", tags=["tidy"])

# Fields whose values are numbers, dates, IDs or long text: nothing to tidy there.
SKIP = re.compile(
    r"^(musicbrainz_.*|replaygain_.*|acoustid.*|itunes.*|discogs_.*|tracknumber|tracktotal|"
    r"totaltracks|discnumber|disctotal|totaldiscs|date|year|originaldate|originalyear|"
    r"releasedate|isrc|barcode|catalognumber|upc|asin|bpm|length|compilation|lyrics|"
    r"unsyncedlyrics|comment|description|encoder|encodedby|encoding|encodersettings|"
    r"script|media|key|initialkey|website|url)$"
)
MAX_GROUPS = 3000
# What joins several values written as one: "Electronic / Experimental", "Rap & Electronic",
# "Rock, Pop". Not a bare "&" ("R&B") or "/" ("AC/DC") without spaces round it.
SEVERAL = re.compile(r"\s+[/&+|\\]\s+|\s*,\s+|\s*;\s*")
# In genre-like fields a slash, colon, comma or bar always separates ("Hip Hop/Rap",
# "Electro:Dance"), so every group's suggestion is split on them. "&" and "+" are left out
# there ("Drum & Bass"); names elsewhere keep theirs ("AC/DC", "Earth, Wind & Fire").
GENRE_LIKE = {"genre", "style", "mood"}
CLEAR = re.compile(r"\s*[/:;,|\\]\s*")
# Trailing words a label name is often written with or without.
COMPANY = re.compile(r"(\s+(records?|recordings?|recs|music|label|ltd|limited|inc|llc|gmbh|co))+$")


class TidyField(BaseModel):
    name: str
    tracks: int


class TidyOptions(BaseModel):
    accents: bool = Field(default=True, description="É and e are the same")
    punctuation: bool = Field(
        default=True, description="Ignore punctuation and spaces (Hip-Hop, Hip Hop, HipHop)"
    )
    ampersand: bool = Field(default=True, description="&, + and 'n' are 'and'")
    the: bool = Field(default=True, description="Ignore a leading 'The' (or a trailing ', The')")
    company: bool = Field(
        default=False, description="Ignore trailing Records, Recordings, Music, Ltd and the like"
    )
    similar: bool = Field(
        default=True, description="Also group spellings one letter apart (names of 6+ letters)"
    )
    several: bool = Field(
        default=True,
        description="Find values holding several (A / B, A & B, A, B) and suggest A; B",
    )


class TidyGroupsRequest(BaseModel):
    field: str = Field(min_length=1, max_length=64)
    options: TidyOptions = TidyOptions()


class TidyValue(BaseModel):
    value: str
    tracks: int


class TidyGroup(BaseModel):
    values: list[TidyValue]  # most used first
    suggested: str
    similar: bool = Field(description="Only grouped by a one-letter difference: check it first")
    several: bool = Field(
        default=False, description="One value that looks like several: split it with ';'"
    )


class GroupsOut(BaseModel):
    field: str
    distinct: int
    groups: list[TidyGroup]
    truncated: bool


class TidyMerge(BaseModel):
    values: list[Annotated[str, Field(max_length=1000)]] = Field(min_length=1, max_length=1000)
    to: str = Field(min_length=1, max_length=1000)


class TidyPlanRequest(BaseModel):
    field: str = Field(min_length=1, max_length=64)
    merges: list[TidyMerge] = Field(min_length=1, max_length=MAX_GROUPS)
    organise: bool = Field(
        default=False, description="Also move the changed files to the organiser pattern's path"
    )


def tidy_key(value: str, o: TidyOptions) -> str:
    """What two values must share to count as the same."""
    s = unicodedata.normalize("NFKC", value).casefold().strip().replace(chr(0x2019), "'")
    if o.accents:
        s = "".join(c for c in unicodedata.normalize("NFKD", s) if not unicodedata.combining(c))
    if o.ampersand:
        s = re.sub(r"\s*(&|\+|\band\b|'n'|\bn\b)\s*", " and ", s)
    if o.the:
        s = re.sub(r"^the\s+|,\s*the$", "", s)
    if o.company:
        s = COMPANY.sub("", re.sub(r"[.,]+$", "", s))
    if o.punctuation:
        s = re.sub(r"[\W_]+", "", s)
    return re.sub(r"\s+", " ", s).strip() or value.casefold()


def _deletions(key: str) -> set[str]:
    return {key[:i] + key[i + 1 :] for i in range(len(key))} | {key}


def split_suggestion(value: str, pattern: re.Pattern[str]) -> str:
    """The value with its parts joined by "; ", or the value itself when it has one part."""
    parts = [p.strip() for p in pattern.split(value)]
    if len(parts) < 2 or not all(parts):
        return value.strip()
    return "; ".join(dict.fromkeys(parts))


def group_values(counts: dict[str, int], o: TidyOptions, field: str = "") -> list[TidyGroup]:
    """Values sharing a key form a group; with `similar`, groups whose keys are one letter apart
    (an insertion, deletion or change, found by shared single deletions) join."""
    tight = o.several and field in GENRE_LIKE
    by_key: dict[str, list[str]] = defaultdict(list)
    for v in counts:
        by_key[tidy_key(v, o)].append(v)
    keys = list(by_key)
    parent = {k: k for k in keys}

    def find(k: str) -> str:
        while parent[k] != k:
            parent[k] = parent[parent[k]]
            k = parent[k]
        return k

    if o.similar:
        seen: dict[str, str] = {}
        for k in keys:
            if len(k) < 6:
                continue
            for d in _deletions(k):
                if d in seen:
                    a, b = find(seen[d]), find(k)
                    if a != b:
                        parent[b] = a
                else:
                    seen[d] = k
    joined: dict[str, list[str]] = defaultdict(list)
    for k in keys:
        joined[find(k)].append(k)
    groups = []
    for ks in joined.values():
        values = sorted(
            (v for k in ks for v in by_key[k]), key=lambda v: (-counts[v], v.casefold(), v)
        )
        if len(values) < 2:
            continue
        groups.append(
            TidyGroup(
                values=[TidyValue(value=v, tracks=counts[v]) for v in values],
                suggested=split_suggestion(values[0], CLEAR) if tight else values[0].strip(),
                similar=len(ks) > 1,
            )
        )
    groups.sort(key=lambda g: (g.similar, -sum(v.tracks for v in g.values), g.suggested))
    if o.several:
        grouped = {v.value for g in groups for v in g.values}
        for v in sorted(counts, key=lambda v: (-counts[v], v.casefold())):
            if v in grouped:
                continue
            # A clear separator in a genre-like field is ticked like a merge; "A & B" waits.
            clear = split_suggestion(v, CLEAR) if tight else v.strip()
            loose = split_suggestion(v, SEVERAL)
            if clear != v.strip() or loose != v.strip():
                groups.append(
                    TidyGroup(
                        values=[TidyValue(value=v, tracks=counts[v])],
                        suggested=clear if clear != v.strip() else loose,
                        similar=False,
                        several=clear == v.strip(),
                    )
                )
    return groups


def _field(name: str) -> str:
    try:
        return batch._field(name)  # pyright: ignore[reportPrivateUsage]
    except plans.PlanError as e:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(e)) from e


@router.get("/fields")
async def tidy_fields(auth: CurrentAuth, db: DbSession) -> list[TidyField]:
    """Every text tag field on present tracks, most used first."""
    key = func.jsonb_object_keys(Track.tags).label("key")
    sub = select(key).where(Track.status == "present").subquery()
    rows = await db.execute(
        select(sub.c.key, func.count()).group_by(sub.c.key).order_by(func.count().desc())
    )
    out = []
    for name, n in rows:
        try:
            batch._field(name)  # pyright: ignore[reportPrivateUsage]
        except plans.PlanError:
            continue
        if not SKIP.match(name):
            out.append(TidyField(name=name, tracks=n))
    return out


@router.post("/groups")
async def tidy_groups(body: TidyGroupsRequest, auth: CurrentAuth, db: DbSession) -> GroupsOut:
    """The field's values that look like the same value written differently."""
    field = _field(body.field)
    value = func.jsonb_array_elements_text(Track.tags[field]).label("value")
    sub = select(value).where(Track.status == "present", Track.tags.has_key(field)).subquery()
    rows = await db.execute(select(sub.c.value, func.count()).group_by(sub.c.value))
    counts = {v: n for v, n in rows if v.strip()}
    groups = group_values(counts, body.options, field)
    return GroupsOut(
        field=field,
        distinct=len(counts),
        groups=groups[:MAX_GROUPS],
        truncated=len(groups) > MAX_GROUPS,
    )


@router.post("/plan", status_code=status.HTTP_201_CREATED)
async def tidy_plan(body: TidyPlanRequest, auth: CurrentAuth, db: DbSession) -> PlanOut:
    """One batch plan that rewrites every listed value to its group's chosen value."""
    field = _field(body.field)
    mapping: dict[str, str] = {}
    for m in body.merges:
        to = m.to.strip()
        if not to:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "A new value is empty.")
        for v in m.values:
            if v in mapping and mapping[v] != to:
                raise HTTPException(
                    status.HTTP_422_UNPROCESSABLE_CONTENT, f"“{v}” is in two groups."
                )
            if v != to:
                mapping[v] = to
    if not mapping:
        raise HTTPException(status.HTTP_409_CONFLICT, "These groups would not change anything.")
    ids = list(
        (
            await db.execute(
                select(Track.id)
                .where(
                    Track.status == "present",
                    Track.tags[field].has_any(array(list(mapping))),
                )
                .order_by(Track.id)
                .limit(plans.MAX_ITEMS + 1)
            )
        ).scalars()
    )
    if not ids:
        raise HTTPException(status.HTTP_409_CONFLICT, "No tracks carry these values any more.")
    if len(ids) > plans.MAX_ITEMS:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"These groups change more than {plans.MAX_ITEMS:,} tracks. Choose fewer at a time.",
        )
    req = batch.BatchRequest(
        target=batch.Target(track_ids=ids),
        ops=[batch.MapOp(op="map", field=field, mapping=mapping)],
        organise=body.organise,
    )
    n = len(body.merges)
    try:
        plan = await batch.build_plan(
            db,
            auth[0].id,
            req,
            source="tidy",
            title=f"Tidy {field}: {n:,} group{'s' if n != 1 else ''} merged",
        )
    except plans.PlanError as e:
        raise HTTPException(status.HTTP_409_CONFLICT, str(e)) from e
    await db.commit()
    return await plan_out(db, plan)
