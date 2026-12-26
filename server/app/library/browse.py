"""Browse API (T1.9) and cover art (T1.8): IDs only, keyset paging, basic sorting.

Folder IDs are signed tokens (kind "index") over root ID + folder; clients cannot build
or edit them, so no path ever comes from a client.
"""

import base64
import json
from collections import Counter
from typing import Annotated, Any, Literal

from fastapi import APIRouter, HTTPException, Query, Request, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import Select, func, or_, select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.elements import ColumnElement

from app.auth.deps import CurrentAuth, DbSession
from app.library import art, folders, personal, spectrogram, writer
from app.library import query as engine
from app.library.models import Album, Artist, LibraryRoot, PersonalMetadata, Track, TrackArtist
from app.library.pictures import picture_keys
from app.library.schemas import (
    AlbumDetail,
    AlbumOut,
    AlbumTags,
    ArtistDetail,
    ArtistOut,
    FolderEntry,
    FolderListing,
    Page,
    PersonalOut,
    TrackDetail,
    TrackOut,
    TrackRow,
)
from app.stream import cast, signing

router = APIRouter(prefix="/api", tags=["browse"])

Limit = Annotated[int, Query(ge=1, le=500)]
FOLDER_KIND = "index"


# --- paging ---------------------------------------------------------------------------


def _encode(value: Any, row_id: int) -> str:
    return base64.urlsafe_b64encode(json.dumps([value, row_id]).encode()).decode().rstrip("=")


def _decode(cursor: str) -> tuple[Any, int]:
    try:
        value, row_id = json.loads(base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)))
        if not isinstance(row_id, int) or not isinstance(value, str | int | float):
            raise ValueError
        return value, row_id
    except (ValueError, TypeError) as e:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Invalid cursor") from e


async def _page(
    db: AsyncSession,
    q: Select[Any],
    key: Any,
    id_col: Any,
    cursor: str | None,
    limit: int,
    desc: bool = False,
) -> tuple[list[Any], str | None]:
    """Keyset page over (key, id). Returns rows and the cursor for the next page."""
    if cursor:
        value, row_id = _decode(cursor)
        pair = tuple_(key, id_col)
        q = q.where(pair < (value, row_id) if desc else pair > (value, row_id))
    order = (key.desc(), id_col.desc()) if desc else (key, id_col)
    rows = (await db.execute(q.add_columns(key).order_by(*order).limit(limit + 1))).all()
    more = len(rows) > limit
    rows = rows[:limit]
    nxt = _encode(rows[-1][1], rows[-1][0].id) if more and rows else None
    return [r[0] for r in rows], nxt


def _text_key(col: Any) -> ColumnElement[str]:
    return func.lower(func.coalesce(col, ""))


# --- shaping --------------------------------------------------------------------------


def track_out(t: Track) -> TrackOut:
    return TrackOut(
        id=t.id,
        title=t.title,
        file_name=t.relative_path.rsplit("/", 1)[-1],
        artist=t.artist,
        artists=t.artists,
        album=t.album,
        album_id=t.album_id,
        album_artist=t.album_artist,
        track_no=t.track_no,
        disc_no=t.disc_no,
        year=t.year,
        genre=t.genre,
        duration=t.duration,
        format=t.format,
        codec=t.codec,
        bitrate=t.bitrate,
        sample_rate=t.sample_rate,
        bit_depth=t.bit_depth,
        status=t.status,
        has_art=t.has_embedded_art or t.album_id is not None,
    )


def track_row(t: Track, pm: PersonalMetadata | None) -> TrackRow:
    return TrackRow(
        **track_out(t).model_dump(),
        path=t.relative_path,
        folder_id=folder_token(t.library_root_id, t.folder),
        file_size=t.file_size,
        added=t.created_at,
        rating=pm.rating if pm else None,
        loved=pm.loved if pm else False,
        play_count=pm.play_count if pm else 0,
        last_played=pm.last_played if pm else None,
    )


def album_out(a: Album) -> AlbumOut:
    return AlbumOut(
        id=a.id,
        title=a.title,
        album_artist=a.album_artist,
        album_artist_id=a.album_artist_id,
        year=a.year,
        track_count=a.track_count,
        disc_count=a.disc_count,
        duration=a.duration,
        is_compilation=a.is_compilation,
        has_art=bool(a.art_folder_image or a.art_track_id),
    )


_TRACK_ORDER = (Track.disc_no.nulls_last(), Track.track_no.nulls_last(), Track.id)


# --- albums ---------------------------------------------------------------------------

AlbumSort = Literal["title", "artist", "year", "recent"]


@router.get("/albums")
async def list_albums(
    _: CurrentAuth,
    db: DbSession,
    sort: AlbumSort = "artist",
    cursor: str | None = None,
    limit: Limit = 100,
) -> Page[AlbumOut]:
    keys: dict[str, Any] = {
        "title": _text_key(Album.title),
        "artist": func.lower(Album.album_artist + " " + Album.title),
        "year": func.coalesce(Album.year, 0),
        "recent": Album.id,
    }
    rows, nxt = await _page(
        db, select(Album), keys[sort], Album.id, cursor, limit, desc=sort == "recent"
    )
    return Page[AlbumOut](items=[album_out(a) for a in rows], next_cursor=nxt)


AlbumSortField = Literal[
    "title",
    "album_artist",
    "year",
    "track_count",
    "disc_count",
    "duration",
    "added",
    "genre",
    "format",
    "label",
]


class AlbumQuery(BaseModel):
    filter: engine.Group | None = None
    sort: AlbumSortField = "album_artist"
    desc: bool = False
    cursor: str | None = Field(default=None, max_length=4000)
    limit: int = Field(default=60, ge=1, le=500)


def _album_mode(col: Any) -> Any:
    """The most common non-empty value of a track column over the album's present tracks."""
    return (
        select(func.mode().within_group(col))
        .where(Track.album_id == Album.id, Track.status == "present", func.coalesce(col, "") != "")
        .correlate(Album)
        .scalar_subquery()
    )


def _album_extras() -> dict[str, Any]:
    return {
        "genre": _album_mode(Track.genre),
        "format": _album_mode(func.upper(Track.format)),
        "label": _album_mode(Track.tags["label"].op("->>")(0)),
    }


def _matching_tracks(user_id: int, group: engine.Group) -> Select[Track, PersonalMetadata]:
    """Present tracks matching a track filter (any field, personal fields, tag:<name>)."""
    return engine.base_query(user_id, engine.TrackQuery(filter=group))


@router.post("/albums/query")
async def query_albums(body: AlbumQuery, auth: CurrentAuth, db: DbSession) -> Page[AlbumOut]:
    """Albums with at least one track matching the filter, sorted by any album field."""
    extras = _album_extras()
    keys: dict[str, Any] = {
        "title": _text_key(Album.title),
        "album_artist": func.lower(Album.album_artist + " " + Album.title),
        "year": func.coalesce(Album.year, 0),
        "track_count": Album.track_count,
        "disc_count": Album.disc_count,
        "duration": Album.duration,
        "added": Album.id,
        **{k: _text_key(v) for k, v in extras.items()},
    }
    q = select(Album)
    if body.filter is not None:
        matching = _matching_tracks(auth[0].id, body.filter).with_only_columns(Track.album_id)
        q = q.where(Album.id.in_(matching))
    rows, nxt = await _page(db, q, keys[body.sort], Album.id, body.cursor, body.limit, body.desc)
    found: dict[int, Any] = {}
    if rows:
        res = await db.execute(
            select(Album.id, *extras.values()).where(Album.id.in_([a.id for a in rows]))
        )
        found = {r[0]: r[1:] for r in res}
    ratings = await personal.album_ratings(db, auth[0].id, [a.id for a in rows])
    items = [
        album_out(a).model_copy(
            update=dict(zip(extras, found.get(a.id, ()), strict=False), rating=ratings.get(a.id))
        )
        for a in rows
    ]
    return Page[AlbumOut](items=items, next_cursor=nxt)


@router.get("/albums/{album_id}/tags")
async def album_tags(album_id: int, _: CurrentAuth, db: DbSession) -> list[AlbumTags]:
    """Every tag of the album's present tracks, for the album editor's shared values."""
    if await db.get(Album, album_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Album not found")
    rows = await db.execute(
        select(Track.id, Track.tags)
        .where(Track.album_id == album_id, Track.status == "present")
        .order_by(*_TRACK_ORDER)
    )
    return [AlbumTags(track_id=i, tags=t) for i, t in rows]


@router.get("/albums/{album_id}")
async def get_album(album_id: int, auth: CurrentAuth, db: DbSession) -> AlbumDetail:
    album = await db.get(Album, album_id)
    if album is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Album not found")
    rows = await db.execute(
        select(Track, PersonalMetadata)
        .outerjoin(
            PersonalMetadata,
            (PersonalMetadata.track_id == Track.id) & (PersonalMetadata.user_id == auth[0].id),
        )
        .where(Track.album_id == album_id, Track.status == "present")
        .order_by(*_TRACK_ORDER)
    )
    found = rows.all()

    def most_common(values: list[str | None]) -> str | None:
        counts = Counter(v for v in values if v)
        return counts.most_common(1)[0][0] if counts else None

    return AlbumDetail(
        **album_out(album).model_dump(exclude={"genre", "label", "rating"}),
        rating=(await personal.album_ratings(db, auth[0].id, [album_id])).get(album_id),
        genre=most_common([t.genre for t, _ in found]),
        label=most_common([(t.tags.get("label") or [None])[0] for t, _ in found]),
        mb_release_id=album.mb_release_id,
        issues=album.issues,
        tracks=[track_row(t, pm) for t, pm in found],
    )


# --- artists --------------------------------------------------------------------------


def _artist_art() -> Any:
    """The newest of the artist's own albums that has cover art."""
    return (
        select(Album.id)
        .where(
            Album.album_artist_id == Artist.id,
            or_(Album.art_folder_image.is_not(None), Album.art_track_id.is_not(None)),
        )
        .order_by(Album.year.desc().nulls_last(), Album.id)
        .limit(1)
        .correlate(Artist)
        .scalar_subquery()
    )


def _artist_counts() -> tuple[Any, Any]:
    albums = (
        select(func.count())
        .where(Album.album_artist_id == Artist.id)
        .correlate(Artist)
        .scalar_subquery()
    )
    tracks = (
        select(func.count())
        .select_from(TrackArtist)
        .join(Track, Track.id == TrackArtist.track_id)
        .where(TrackArtist.artist_id == Artist.id, Track.status == "present")
        .correlate(Artist)
        .scalar_subquery()
    )
    return albums, tracks


@router.get("/artists")
async def list_artists(
    auth: CurrentAuth,
    db: DbSession,
    cursor: str | None = None,
    limit: Limit = 100,
    album_artists_only: bool = False,
) -> Page[ArtistOut]:
    q = select(Artist)
    if album_artists_only:
        q = q.where(select(Album.id).where(Album.album_artist_id == Artist.id).exists())
    return await _artist_page(db, auth[0].id, q, Artist.name_key, cursor, limit)


class ArtistQuery(BaseModel):
    filter: engine.Group | None = None
    sort: Literal["name", "album_count", "track_count"] = "name"
    desc: bool = False
    album_artists_only: bool = False
    cursor: str | None = Field(default=None, max_length=4000)
    limit: int = Field(default=100, ge=1, le=500)


@router.post("/artists/query")
async def query_artists(body: ArtistQuery, auth: CurrentAuth, db: DbSession) -> Page[ArtistOut]:
    """Artists of (or album artists over) tracks matching the filter, sorted by name or count."""
    albums, tracks = _artist_counts()
    q = select(Artist)
    if body.album_artists_only:
        q = q.where(select(Album.id).where(Album.album_artist_id == Artist.id).exists())
    if body.filter is not None:
        matching = _matching_tracks(auth[0].id, body.filter)
        q = q.where(
            or_(
                Artist.id.in_(
                    select(TrackArtist.artist_id).where(
                        TrackArtist.track_id.in_(matching.with_only_columns(Track.id))
                    )
                ),
                Artist.id.in_(
                    select(Album.album_artist_id).where(
                        Album.id.in_(matching.with_only_columns(Track.album_id))
                    )
                ),
            )
        )
    key = {"name": Artist.name_key, "album_count": albums, "track_count": tracks}[body.sort]
    return await _artist_page(db, auth[0].id, q, key, body.cursor, body.limit, body.desc)


async def _artist_page(
    db: AsyncSession,
    user_id: int,
    q: Select[Any],
    key: Any,
    cursor: str | None,
    limit: int,
    desc: bool = False,
) -> Page[ArtistOut]:
    albums, tracks = _artist_counts()
    rows, nxt = await _page(db, q, key, Artist.id, cursor, limit, desc)
    counts: dict[int, tuple[int, int, int | None]] = {}
    if rows:
        found = await db.execute(
            select(Artist.id, albums, tracks, _artist_art()).where(
                Artist.id.in_([a.id for a in rows])
            )
        )
        counts = {i: (a, t, art) for i, a, t, art in found}
    pics = await picture_keys(db, user_id, "artist", [a.name_key for a in rows])
    items = [
        ArtistOut(
            id=a.id,
            name=a.name,
            album_count=counts[a.id][0],
            track_count=counts[a.id][1],
            art_album_id=counts[a.id][2],
            has_picture=a.name_key in pics,
        )
        for a in rows
    ]
    return Page[ArtistOut](items=items, next_cursor=nxt)


@router.get("/artists/{artist_id}")
async def get_artist(artist_id: int, auth: CurrentAuth, db: DbSession) -> ArtistDetail:
    artist = await db.get(Artist, artist_id)
    if artist is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Artist not found")
    albums_q, tracks_q = _artist_counts()
    _, track_count = (
        await db.execute(select(albums_q, tracks_q).where(Artist.id == artist_id))
    ).one()
    own = list(
        (
            await db.execute(
                select(Album)
                .where(Album.album_artist_id == artist_id)
                .order_by(func.coalesce(Album.year, 0), Album.id)
            )
        ).scalars()
    )
    others = (
        await db.execute(
            select(Album)
            .where(
                Album.id.in_(
                    select(Track.album_id)
                    .join(TrackArtist, TrackArtist.track_id == Track.id)
                    .where(TrackArtist.artist_id == artist_id, Track.status == "present")
                ),
                Album.album_artist_id.is_distinct_from(artist_id),
            )
            .order_by(func.coalesce(Album.year, 0), Album.id)
        )
    ).scalars()
    return ArtistDetail(
        id=artist.id,
        name=artist.name,
        album_count=len(own),
        track_count=track_count,
        has_picture=bool(await picture_keys(db, auth[0].id, "artist", [artist.name_key])),
        albums=[album_out(a) for a in own],
        appears_on=[album_out(a) for a in others],
    )


# --- tracks ---------------------------------------------------------------------------

TrackSort = Literal["title", "artist", "album", "recent"]


@router.get("/tracks")
async def list_tracks(
    _: CurrentAuth,
    db: DbSession,
    sort: TrackSort = "artist",
    cursor: str | None = None,
    limit: Limit = 100,
    include_missing: bool = False,
) -> Page[TrackOut]:
    keys: dict[str, Any] = {
        "title": _text_key(Track.title),
        "artist": _text_key(Track.artist),
        "album": _text_key(Track.album),
        "recent": Track.id,
    }
    q = select(Track)
    if not include_missing:
        q = q.where(Track.status == "present")
    rows, nxt = await _page(db, q, keys[sort], Track.id, cursor, limit, desc=sort == "recent")
    return Page[TrackOut](items=[track_out(t) for t in rows], next_cursor=nxt)


@router.get("/tracks/{track_id}")
async def get_track(track_id: int, auth: CurrentAuth, db: DbSession) -> TrackDetail:
    t = await db.get(Track, track_id)
    if t is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Track not found")
    extra = {
        name: getattr(t, name)
        for name in TrackDetail.model_fields
        if name not in TrackOut.model_fields and name != "personal"
    }
    mine = PersonalOut(**await personal.db_values(db, auth[0].id, t.id))
    return TrackDetail(**track_out(t).model_dump(), **extra, personal=mine)


@router.get(
    "/tracks/{track_id}/spectrogram",
    response_class=Response,
    responses={200: {"content": {"image/jpeg": {}}}},
)
async def track_spectrogram(track_id: int, _: CurrentAuth, db: DbSession) -> Response:
    """The track's spectrogram, without axes: 0 Hz at the bottom, half its sample rate at the top,
    its first ten minutes at most from left to right."""
    t = await db.get(Track, track_id)
    if t is None or t.status != "present":
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Track not found")
    try:
        path = await writer.track_path(db, t)
        await db.close()  # drawing takes seconds: do not hold a connection meanwhile
        image = await spectrogram.render(path)
    except (writer.WriteError, spectrogram.SpectrogramError) as e:
        raise HTTPException(status.HTTP_409_CONFLICT, str(e)) from None
    return Response(
        image, media_type="image/jpeg", headers={"Cache-Control": "private, max-age=3600"}
    )


# --- folders --------------------------------------------------------------------------


def folder_token(root_id: int, folder: str) -> str:
    return folders.sign(f"{root_id}:{folder}", kind=FOLDER_KIND)


@router.get("/folders")
async def browse_folders(
    auth: CurrentAuth, db: DbSession, folder_id: str | None = None
) -> FolderListing:
    """The library as folders. Without folder_id: the library roots."""
    if folder_id is None:
        roots = (await db.execute(select(LibraryRoot).order_by(LibraryRoot.name))).scalars()
        return FolderListing(
            folder_id=None,
            name="Library",
            parent_id=None,
            folders=[FolderEntry(folder_id=folder_token(r.id, ""), name=r.name) for r in roots],
            tracks=[],
        )
    root, folder = None, ""
    try:
        root_part, folder = folders.verify(folder_id, kind=FOLDER_KIND).split(":", 1)
        root = await db.get(LibraryRoot, int(root_part))
    except (folders.InvalidFolderId, ValueError):
        pass
    if root is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Unknown folder")

    prefix = folder + "/" if folder else ""
    below = (
        await db.execute(
            select(Track.folder)
            .where(
                Track.library_root_id == root.id,
                Track.status == "present",
                Track.folder.startswith(prefix, autoescape=True) if prefix else Track.folder != "",
            )
            .distinct()
        )
    ).scalars()
    names = sorted({f[len(prefix) :].split("/", 1)[0] for f in below}, key=str.casefold)
    tracks = await db.execute(
        select(Track, PersonalMetadata)
        .outerjoin(
            PersonalMetadata,
            (PersonalMetadata.track_id == Track.id) & (PersonalMetadata.user_id == auth[0].id),
        )
        .where(
            Track.library_root_id == root.id,
            Track.folder == folder,
            Track.status == "present",
        )
        .order_by(*_TRACK_ORDER[:2], Track.relative_path)
    )
    if folder:
        parent = folder.rsplit("/", 1)[0] if "/" in folder else ""
        parent_id, name = folder_token(root.id, parent), folder.rsplit("/", 1)[-1]
    else:
        parent_id, name = None, root.name
    return FolderListing(
        folder_id=folder_id,
        name=name,
        parent_id=parent_id,
        folders=[FolderEntry(folder_id=folder_token(root.id, prefix + n), name=n) for n in names],
        tracks=[track_row(t, pm) for t, pm in tracks],
    )


# --- art ------------------------------------------------------------------------------

ArtSize = Annotated[int, Query(description="96, 256 or 512")]


async def _art_response(request: Request, db: AsyncSession, size: int, **ids: int) -> Response:
    if size not in art.SIZES:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "size must be 96, 256 or 512")
    found = await art.thumbnail(db, size=size, **ids)
    if found is None:
        return Response(
            art.PLACEHOLDER_SVG,
            media_type="image/svg+xml",
            headers={"X-Krill-Placeholder": "1", "Cache-Control": "private, no-cache"},
        )
    etag, data = found
    # Kept by the browser but checked each time (a 304 when unchanged), so a new cover shows.
    headers = {"ETag": f'"{etag}"', "Cache-Control": "private, no-cache"}
    if request.headers.get("if-none-match") == headers["ETag"]:
        return Response(status_code=status.HTTP_304_NOT_MODIFIED, headers=headers)
    return Response(data, media_type="image/jpeg", headers=headers)


@router.get(
    "/art/albums/{album_id}",
    response_class=Response,
    responses={200: {"content": {"image/jpeg": {}, "image/svg+xml": {}}}},
)
async def album_art(
    album_id: int, request: Request, _: CurrentAuth, db: DbSession, size: ArtSize = 256
) -> Response:
    return await _art_response(request, db, size, album_id=album_id)


@router.get(
    "/art/tracks/{track_id}",
    response_class=Response,
    responses={200: {"content": {"image/jpeg": {}, "image/svg+xml": {}}}},
)
async def track_art(
    track_id: int, request: Request, _: CurrentAuth, db: DbSession, size: ArtSize = 256
) -> Response:
    return await _art_response(request, db, size, track_id=track_id)


@cast.router.get("/art/{track_id}")
async def signed_track_art(
    track_id: int,
    request: Request,
    db: DbSession,
    u: Annotated[int, Query(description="User ID")],
    e: Annotated[int, Query(description="Expiry, Unix seconds")],
    s: Annotated[str, Query(max_length=64, description="Signature")],
) -> Response:
    """A track's 512 px cover from the signed `art_url` of POST /api/tracks/{id}/stream, for a
    Chromecast, which cannot send the sign-in (decision 141)."""
    if not signing.check(u, track_id, e, s, signing.ART):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "This link is invalid or has expired.")
    return await _art_response(request, db, 512, track_id=track_id)
