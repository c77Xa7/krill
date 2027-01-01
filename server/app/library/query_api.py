"""Track queries, quick search and saved filters (T3.4, T3.7, T3.9)."""

from datetime import datetime
from typing import Annotated, Any

from fastapi import APIRouter, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError

from app.auth.deps import CurrentAuth, DbSession
from app.library import query as engine
from app.library.browse import album_out, track_out, track_row
from app.library.labels import _labels
from app.library.models import Album, Artist, NewRelease, Playlist, SavedFilter, Track
from app.library.query import TrackQuery
from app.library.schemas import AlbumOut, ArtistOut, QueryPage, TrackOut
from app.radio.models import Mix, RadioStation, SoundCloudFollow, SoundCloudUpload

router = APIRouter(prefix="/api", tags=["query"])


class TrackQueryPage(TrackQuery):
    cursor: str | None = Field(default=None, max_length=4000)
    limit: int = Field(default=100, ge=1, le=500)
    # Ignored when cursor is given.
    offset: int = Field(default=0, ge=0, le=10_000_000)
    with_total: bool = False
    virtual: list[Annotated[str, Field(max_length=250)]] = Field(
        default=[], max_length=10, description="Patterns of virtual tags to answer with"
    )


@router.post("/tracks/query")
async def query_tracks(body: TrackQueryPage, auth: CurrentAuth, db: DbSession) -> QueryPage:
    rows, nxt, total = await engine.run(
        db,
        auth[0].id,
        body,
        cursor=body.cursor,
        limit=body.limit,
        with_total=body.with_total,
        offset=body.offset,
    )
    items = [track_row(t, pm) for t, pm in rows]
    values = await engine.virtual_values(db, auth[0].id, [t.id for t in items], body.virtual)
    for t in items:
        t.virtual = values.get(t.id)
    return QueryPage(items=items, next_cursor=nxt, total=total)


class ColumnValuesRequest(BaseModel):
    query: TrackQuery = Field(default_factory=TrackQuery)
    field: str = Field(max_length=engine.MAX_FIELD)
    search: str | None = Field(default=None, max_length=200)
    limit: int = Field(default=500, ge=1, le=1000)


class ColumnValue(BaseModel):
    value: engine.Scalar | None = Field(description="null for blank values")
    count: int


class ColumnValues(BaseModel):
    values: list[ColumnValue]
    more: bool = Field(description="More values exist than the limit; search to narrow them")


@router.post("/tracks/values")
async def column_values(
    body: ColumnValuesRequest, auth: CurrentAuth, db: DbSession
) -> ColumnValues:
    """A column's distinct values over a track query, with counts (the table's column filter)."""
    values, more = await engine.column_values(
        db, auth[0].id, body.query, body.field, search=body.search, limit=body.limit
    )
    return ColumnValues(values=[ColumnValue(value=v, count=n) for v, n in values], more=more)


# --- quick search (command menu) ------------------------------------------------------


class SearchHit(BaseModel):
    """A label, playlist, station, mix, SoundCloud upload or new release: what the command menu
    shows and opens."""

    id: int | None = None
    name: str
    detail: str | None = None


class SearchResults(BaseModel):
    tracks: list[TrackOut]
    albums: list[AlbumOut]
    artists: list[ArtistOut]
    labels: list[SearchHit] = []
    playlists: list[SearchHit] = []
    stations: list[SearchHit] = []
    mixes: list[SearchHit] = []
    releases: list[SearchHit] = []
    feed: list[SearchHit] = Field(default=[], description="Uploads in the Mixes tab's Feed")


@router.get("/search")
async def search(
    auth: CurrentAuth,
    db: DbSession,
    q: Annotated[str, Query(min_length=1, max_length=200)],
    limit: Annotated[int, Query(ge=1, le=50)] = 8,
) -> SearchResults:
    tsq = engine.ts_query(q)
    tracks = (
        []
        if tsq is None
        else (
            await db.execute(
                select(Track)
                .where(Track.search.op("@@")(tsq), Track.status == "present")
                .order_by(func.ts_rank(Track.search, tsq).desc(), Track.id)
                .limit(limit)
            )
        ).scalars()
    )
    like = f"%{engine.like_escape(q.strip())}%"
    albums = (
        await db.execute(
            select(Album)
            .where(
                or_(
                    Album.title.ilike(like, escape="\\"),
                    Album.album_artist.ilike(like, escape="\\"),
                )
            )
            .order_by(func.lower(Album.title), Album.id)
            .limit(limit)
        )
    ).scalars()
    artists = (
        await db.execute(
            select(Artist)
            .where(Artist.name.ilike(like, escape="\\"))
            .order_by(Artist.name_key, Artist.id)
            .limit(limit)
        )
    ).scalars()
    uid = auth[0].id
    found = _labels().subquery()
    labels = await db.execute(
        select(found.c.name).where(found.c.name.ilike(like, escape="\\")).limit(limit)
    )
    playlists = await db.execute(
        select(Playlist.id, Playlist.name)
        .where(Playlist.user_id == uid, Playlist.name.ilike(like, escape="\\"))
        .order_by(func.lower(Playlist.name))
        .limit(limit)
    )
    stations = await db.execute(
        select(RadioStation.id, RadioStation.name, RadioStation.country_code)
        .where(RadioStation.user_id == uid, RadioStation.name.ilike(like, escape="\\"))
        .order_by(func.lower(RadioStation.name))
        .limit(limit)
    )
    mixes = await db.execute(
        select(Mix.id, Mix.title, Mix.artist)
        .where(
            Mix.user_id == uid,
            or_(Mix.title.ilike(like, escape="\\"), Mix.artist.ilike(like, escape="\\")),
        )
        .order_by(func.lower(Mix.title))
        .limit(limit)
    )
    releases = await db.execute(
        select(NewRelease.id, NewRelease.title, NewRelease.artist)
        .where(
            or_(
                NewRelease.title.ilike(like, escape="\\"),
                NewRelease.artist.ilike(like, escape="\\"),
            )
        )
        .order_by(NewRelease.release_date.desc())
        .limit(limit)
    )
    feed = await db.execute(
        select(SoundCloudUpload.id, SoundCloudUpload.title, SoundCloudFollow.username)
        .join(SoundCloudFollow)
        .where(
            SoundCloudUpload.user_id == uid,
            or_(
                SoundCloudUpload.title.ilike(like, escape="\\"),
                SoundCloudFollow.username.ilike(like, escape="\\"),
            ),
        )
        .order_by(SoundCloudUpload.uploaded_at.desc().nulls_last())
        .limit(limit)
    )
    return SearchResults(
        tracks=[track_out(t) for t in tracks],
        albums=[album_out(a) for a in albums],
        artists=[ArtistOut(id=a.id, name=a.name, album_count=0, track_count=0) for a in artists],
        labels=[SearchHit(name=n) for (n,) in labels],
        playlists=[SearchHit(id=i, name=n) for i, n in playlists],
        stations=[SearchHit(id=i, name=n, detail=c) for i, n, c in stations],
        mixes=[SearchHit(id=i, name=n, detail=a) for i, n, a in mixes],
        releases=[SearchHit(id=i, name=n, detail=a) for i, n, a in releases],
        feed=[SearchHit(id=i, name=n, detail=a) for i, n, a in feed],
    )


# --- saved filters ---------------------------------------------------------------------

Name = Annotated[str, Field(min_length=1, max_length=120, pattern=r"\S")]


class SavedFilterIn(BaseModel):
    name: Name
    query: TrackQuery


class SavedFilterPatch(BaseModel):
    name: Name | None = None
    query: TrackQuery | None = None


class SavedFilterOut(BaseModel):
    id: int
    name: str
    query: TrackQuery
    created_at: datetime
    updated_at: datetime


def _out(f: SavedFilter) -> SavedFilterOut:
    return SavedFilterOut(
        id=f.id,
        name=f.name,
        query=TrackQuery.model_validate(f.query),
        created_at=f.created_at,
        updated_at=f.updated_at,
    )


def _check(q: TrackQuery) -> dict[str, Any]:
    """Compile once so a saved filter is always one the engine accepts."""
    engine.base_query(0, q)
    for s in q.sort:
        engine.sort_expr(s.field)
    return q.model_dump(mode="json", exclude_defaults=True)


async def _owned(db: DbSession, user_id: int, filter_id: int) -> SavedFilter:
    f = await db.get(SavedFilter, filter_id)
    if f is None or f.user_id != user_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Saved filter not found")
    return f


async def _commit(db: DbSession) -> None:
    try:
        await db.commit()
    except IntegrityError as e:
        await db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, "A saved filter with that name exists") from e


@router.get("/saved-filters")
async def list_saved_filters(auth: CurrentAuth, db: DbSession) -> list[SavedFilterOut]:
    rows = await db.execute(
        select(SavedFilter)
        .where(SavedFilter.user_id == auth[0].id)
        .order_by(func.lower(SavedFilter.name), SavedFilter.id)
    )
    return [_out(f) for f in rows.scalars()]


@router.post("/saved-filters", status_code=status.HTTP_201_CREATED)
async def create_saved_filter(
    body: SavedFilterIn, auth: CurrentAuth, db: DbSession
) -> SavedFilterOut:
    f = SavedFilter(user_id=auth[0].id, name=body.name.strip(), query=_check(body.query))
    db.add(f)
    await _commit(db)
    await db.refresh(f)
    return _out(f)


@router.patch("/saved-filters/{filter_id}")
async def update_saved_filter(
    filter_id: int, body: SavedFilterPatch, auth: CurrentAuth, db: DbSession
) -> SavedFilterOut:
    f = await _owned(db, auth[0].id, filter_id)
    if body.name is not None:
        f.name = body.name.strip()
    if body.query is not None:
        f.query = _check(body.query)
    await _commit(db)
    await db.refresh(f)
    return _out(f)


@router.delete("/saved-filters/{filter_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_saved_filter(filter_id: int, auth: CurrentAuth, db: DbSession) -> None:
    await db.delete(await _owned(db, auth[0].id, filter_id))
    await db.commit()
