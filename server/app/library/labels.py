"""Record labels (the "label" tag). Labels are read from track tags; nothing here writes a file.
A label's albums come from the album query with a `tag:label` filter; its picture is in
library/pictures.py."""

from typing import Any

from fastapi import APIRouter
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import CurrentAuth, DbSession
from app.library.models import Track
from app.library.pictures import picture_keys

router = APIRouter(prefix="/api/labels", tags=["labels"])


class LabelOut(BaseModel):
    name: str
    album_count: int
    track_count: int
    has_image: bool


def _key(col: Any) -> Any:
    """grouping.norm in SQL: trimmed, inner spaces collapsed, lower case."""
    return func.lower(func.regexp_replace(func.trim(col), r"\s+", " ", "g"))


def _labels() -> Any:
    value = func.jsonb_array_elements_text(Track.tags["label"]).label("value")
    rows = (
        select(value, Track.album_id)
        .where(Track.status == "present", Track.tags.has_key("label"))
        .subquery()
    )
    key = _key(rows.c.value)
    return (
        select(
            key.label("key"),
            func.mode().within_group(func.trim(rows.c.value)).label("name"),
            func.count(func.distinct(rows.c.album_id)).label("albums"),
            func.count().label("tracks"),
        )
        .where(key != "")
        .group_by(key)
        .order_by(key)
    )


async def label_names(db: AsyncSession) -> list[str]:
    return [r.name for r in (await db.execute(_labels())).all()]


@router.get("")
async def list_labels(auth: CurrentAuth, db: DbSession) -> list[LabelOut]:
    """Every label on a present track, with album and track counts, by name."""
    rows = (await db.execute(_labels())).all()
    pics = await picture_keys(db, auth[0].id, "label", [r.key for r in rows])
    return [
        LabelOut(name=r.name, album_count=r.albums, track_count=r.tracks, has_image=r.key in pics)
        for r in rows
    ]
