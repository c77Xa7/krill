"""Settings, File Management, Removing Tags: whole tags taken out of every file that has them,
through change plans (logged and undoable like any edit)."""

import re
from typing import Annotated

from pydantic import BaseModel, Field
from sqlalchemy import ColumnElement, func, select
from sqlalchemy.dialects.postgresql import array
from sqlalchemy.ext.asyncio import AsyncSession

from app.library import plans
from app.library.health_report import COMMON_TAGS
from app.library.models import ChangePlan, Track
from app.library.tags_api import NUMBER_FIELDS, RESERVED

# Track and disc numbers share a frame with their totals, and lyrics have a frame of their own that
# is not read as a tag, so its text would not be in the log to undo.
KEPT = NUMBER_FIELDS | {"lyrics"}
# What Krill and other players read. Everything else is listed first.
USED = re.compile(
    r"^(artists|(album|artist|albumartist|title|composer)sort|compilation|originalyear|"
    r"replaygain_(track|album)_(gain|peak)|"
    r"musicbrainz_(trackid|albumid|artistid|albumartistid|releasegroupid|releasetrackid)|"
    + "|".join(COMMON_TAGS)
    + r")$"
)


class LibraryTag(BaseModel):
    name: str
    tracks: int
    example: str
    used: bool = Field(description="Krill or other players read it")


class RemoveTagsRequest(BaseModel):
    tags: list[Annotated[str, Field(max_length=1000)]] = Field(min_length=1, max_length=1000)


def removable(name: str) -> bool:
    """Not ratings and play statistics (the personal-metadata service's), nor KEPT."""
    return name not in KEPT and not RESERVED.match(name)


async def library_tags(db: AsyncSession) -> list[LibraryTag]:
    """Every tag on present tracks that can be removed, most used first."""
    each = func.jsonb_each(Track.tags).table_valued("key", "value")
    value = func.left(each.c.value.op("->>")(0), 100)
    rows = await db.execute(
        select(each.c.key, func.count(), func.min(value.collate("C")))
        .select_from(Track)
        .join(each, Track.status == "present")
        .group_by(each.c.key)
        .order_by(func.count().desc(), each.c.key)
    )
    return [
        LibraryTag(name=k, tracks=n, example=v or "", used=bool(USED.match(k)))
        for k, n, v in rows
        if removable(k)
    ]


def _having(tags: list[str]) -> ColumnElement[bool]:
    return (Track.status == "present") & Track.tags.has_any(array(tags))


def _checked(req: RemoveTagsRequest) -> list[str]:
    tags = list(dict.fromkeys(req.tags))
    if bad := [t for t in tags if not removable(t)]:
        raise plans.PlanError(f"“{bad[0]}” cannot be removed here.")
    return tags


async def count(db: AsyncSession, req: RemoveTagsRequest) -> int:
    where = _having(_checked(req))
    return await db.scalar(select(func.count()).select_from(Track).where(where)) or 0


async def build_plans(db: AsyncSession, user_id: int, req: RemoveTagsRequest) -> list[ChangePlan]:
    """As many plans as the plan size limit needs."""
    tags = _checked(req)
    tracks = (
        await db.execute(select(Track).where(_having(tags)).order_by(Track.relative_path))
    ).scalars()
    items = [
        plans.NewItem(t, "tags", {k: {"old": t.tags[k], "new": None} for k in tags if k in t.tags})
        for t in tracks
    ]
    if not items:
        raise plans.PlanError("No file has these tags any more.")
    names = ", ".join(t or "(no name)" for t in tags[:5])
    if len(tags) > 5:
        names += f" and {len(tags) - 5} more"
    parts = [items[i : i + plans.MAX_ITEMS] for i in range(0, len(items), plans.MAX_ITEMS)]
    out: list[ChangePlan] = []
    for i, part in enumerate(parts, start=1):
        title = f"Remove tags: {names} ({len(part):,} file{'' if len(part) == 1 else 's'}"
        title += f", part {i} of {len(parts)})" if len(parts) > 1 else ")"
        plan = await plans.new_plan(db, user_id, "batch", title, {"remove_tags": tags})
        await plans.add_items(db, plan, part)
        out.append(plan)
    return out
