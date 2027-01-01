"""Playlists API (T5.1, T5.2, T5.4): manual and smart playlists, their folders and
pictures, M3U export and import. IDs only; an M3U import sends the file's text, and its paths
are only matched against the index."""

from datetime import UTC, datetime
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Query, Request, Response, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.auth.deps import CurrentAuth, DbSession
from app.config import get_settings
from app.library import m3u, pictures, plans
from app.library import playlists as svc
from app.library.models import LibraryRoot, Playlist, PlaylistFolder
from app.library.query import TrackQuery
from app.library.query_api import track_row
from app.library.schemas import TrackRow

router = APIRouter(prefix="/api/playlists", tags=["playlists"])
folders_router = APIRouter(prefix="/api/playlist-folders", tags=["playlists"])

Name = Annotated[str, Field(min_length=1, max_length=200)]


def _clean_name(v: str) -> str:
    v = " ".join(v.split())
    if not v:
        raise ValueError("Enter a name")
    return v


class PlaylistOut(BaseModel):
    id: int
    name: str
    kind: Literal["manual", "smart"]
    query: TrackQuery | None
    limit: int | None
    track_count: int
    folder_id: int | None
    ranked: bool = Field(description="Its albums are numbered by their place in it")
    has_picture: bool = Field(description="The user gave it a picture of its own")
    cover_album_ids: list[int] = Field(
        description="Up to 4 albums whose covers make its default picture"
    )
    created_at: datetime
    updated_at: datetime


class PlaylistIn(BaseModel):
    name: Name
    kind: Literal["manual", "smart"] = "manual"
    query: TrackQuery | None = Field(default=None, description="Smart playlists: their rules")
    limit: int | None = Field(default=None, ge=1, le=svc.MAX_SMART_LIMIT)
    track_ids: list[int] = Field(default_factory=list, max_length=svc.MAX_ENTRIES)
    folder_id: int | None = None

    _name = field_validator("name")(_clean_name)


class PlaylistPatch(BaseModel):
    name: Name | None = None
    query: TrackQuery | None = None
    limit: int | None = Field(
        default=None, ge=0, le=svc.MAX_SMART_LIMIT, description="0 removes it"
    )
    folder_id: int | None = Field(default=None, ge=0, description="0 takes it out of its folder")
    ranked: bool | None = Field(default=None, description="Manual playlists: number its albums")

    @field_validator("name")
    @classmethod
    def _n(cls, v: str | None) -> str | None:
        return None if v is None else _clean_name(v)


class EntryRow(BaseModel):
    entry_id: int | None = Field(description="None for smart playlists")
    position: int
    track: TrackRow


class EntryPage(BaseModel):
    items: list[EntryRow]
    total: int


class AddTracks(BaseModel):
    track_ids: list[int] = Field(min_length=1, max_length=svc.MAX_ENTRIES)
    at: int | None = Field(default=None, ge=0, description="Insert at this index; end if left out")


class TrackIds(BaseModel):
    track_ids: list[int] = Field(min_length=1, max_length=svc.MAX_ENTRIES)


class AlreadyIn(BaseModel):
    track_ids: list[int] = Field(description="Those the playlist already holds")


class PlaylistPicture(BaseModel):
    image_base64: str = Field(
        max_length=(plans.MAX_IMAGE_BYTES * 4) // 3 + 4, description="JPEG or PNG, at most 10 MB"
    )


class FolderIn(BaseModel):
    name: Name

    _name = field_validator("name")(_clean_name)


class FolderOut(BaseModel):
    id: int
    name: str


class EntryIds(BaseModel):
    entry_ids: list[int] = Field(min_length=1, max_length=svc.MAX_ENTRIES)


class MoveEntries(EntryIds):
    to: int = Field(ge=0, description="Index in the list without the moved entries")


class PrefixMapping(BaseModel):
    prefix: str = Field(min_length=1, max_length=500, description="e.g. D:\\Music")
    root_id: int


class M3UImport(BaseModel):
    name: Name
    content: str = Field(max_length=m3u.MAX_BYTES)
    mappings: list[PrefixMapping] = Field(default_factory=list, max_length=20)

    _name = field_validator("name")(_clean_name)


class M3UImportResult(BaseModel):
    playlist: PlaylistOut
    matched: int
    unmatched: list[str] = Field(description="Paths with no track, in file order (first 500)")
    unmatched_count: int


async def _out(db: DbSession, p: Playlist, pictured: set[str] | None = None) -> PlaylistOut:
    if pictured is None:
        pictured = await pictures.picture_keys(db, p.user_id, "playlist", [str(p.id)])
    return PlaylistOut(
        id=p.id,
        name=p.name,
        kind=p.kind,  # type: ignore[arg-type]
        query=svc.smart_query(p) if p.kind == "smart" else None,
        limit=p.limit,
        track_count=await svc.count(db, p),
        folder_id=p.folder_id,
        ranked=p.ranked,
        has_picture=str(p.id) in pictured,
        cover_album_ids=await svc.cover_albums(db, p),
        created_at=p.created_at,
        updated_at=p.updated_at,
    )


async def _get(db: DbSession, auth: CurrentAuth, playlist_id: int, lock: bool = False) -> Playlist:
    try:
        return await svc.get(db, auth[0].id, playlist_id, lock=lock)
    except LookupError:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such playlist") from None


async def _commit(db: DbSession) -> None:
    try:
        await db.commit()
    except IntegrityError as e:
        await db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, "A playlist with that name exists") from e


def _err(e: Exception) -> HTTPException:
    if isinstance(e, LookupError):
        return HTTPException(status.HTTP_404_NOT_FOUND, str(e).strip("'\""))
    return HTTPException(status.HTTP_409_CONFLICT, str(e))


@router.get("")
async def list_playlists(auth: CurrentAuth, db: DbSession) -> list[PlaylistOut]:
    rows = (
        (
            await db.execute(
                select(Playlist).where(Playlist.user_id == auth[0].id).order_by(Playlist.name)
            )
        )
        .scalars()
        .all()
    )
    pictured = await pictures.picture_keys(db, auth[0].id, "playlist", [str(p.id) for p in rows])
    return [await _out(db, p, pictured) for p in rows]


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_playlist(body: PlaylistIn, auth: CurrentAuth, db: DbSession) -> PlaylistOut:
    if await svc.name_taken(db, auth[0].id, body.name):
        raise HTTPException(status.HTTP_409_CONFLICT, "A playlist with that name exists")
    p = Playlist(user_id=auth[0].id, name=body.name, kind=body.kind)
    try:
        if body.folder_id is not None:
            p.folder_id = (await svc.get_folder(db, auth[0].id, body.folder_id)).id
        if body.kind == "smart":
            if body.track_ids:
                raise svc.PlaylistError("Smart playlists take rules, not tracks.")
            p.query = svc.check_smart(
                body.query.model_dump(mode="json") if body.query else None, body.limit
            )
            p.limit = body.limit
        db.add(p)
        await db.flush()
        if body.kind == "manual" and body.track_ids:
            await svc.add(db, p, body.track_ids)
    except (svc.PlaylistError, LookupError) as e:
        raise _err(e) from e
    await _commit(db)
    await db.refresh(p)
    return await _out(db, p)


@router.get("/{playlist_id}")
async def get_playlist(playlist_id: int, auth: CurrentAuth, db: DbSession) -> PlaylistOut:
    return await _out(db, await _get(db, auth, playlist_id))


@router.patch("/{playlist_id}")
async def update_playlist(
    playlist_id: int, body: PlaylistPatch, auth: CurrentAuth, db: DbSession
) -> PlaylistOut:
    p = await _get(db, auth, playlist_id, lock=True)
    if body.name is not None:
        if await svc.name_taken(db, auth[0].id, body.name, exclude=p.id):
            raise HTTPException(status.HTTP_409_CONFLICT, "A playlist with that name exists")
        p.name = body.name
    if body.query is not None or body.limit is not None:
        if p.kind != "smart":
            raise HTTPException(status.HTTP_409_CONFLICT, "Only smart playlists have rules.")
        limit = p.limit if body.limit is None else (body.limit or None)
        query = body.query.model_dump(mode="json") if body.query else p.query
        try:
            p.query = svc.check_smart(query, limit)
        except svc.PlaylistError as e:
            raise _err(e) from e
        p.limit = limit
    if body.ranked is not None:
        if p.kind != "manual":
            raise HTTPException(status.HTTP_409_CONFLICT, "A smart playlist has no ranks.")
        p.ranked = body.ranked
    if body.model_dump(exclude={"folder_id"}, exclude_none=True):
        p.updated_at = datetime.now(UTC)
        await db.flush()
    if body.folder_id is not None:
        try:
            folder = (
                await svc.get_folder(db, auth[0].id, body.folder_id) if body.folder_id else None
            )
        except LookupError as e:
            raise _err(e) from e
        await svc.put_in_folder(db, p, folder.id if folder else None)
    await _commit(db)
    await db.refresh(p)
    return await _out(db, p)


@router.delete("/{playlist_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_playlist(playlist_id: int, auth: CurrentAuth, db: DbSession) -> Response:
    await db.delete(await _get(db, auth, playlist_id))
    await pictures.drop(db, auth[0].id, "playlist", str(playlist_id))
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/{playlist_id}/tracks")
async def playlist_tracks(
    playlist_id: int,
    auth: CurrentAuth,
    db: DbSession,
    offset: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int, Query(ge=1, le=500)] = 200,
) -> EntryPage:
    p = await _get(db, auth, playlist_id)
    rows, total = await svc.entries(db, p, offset, limit)
    return EntryPage(
        items=[
            EntryRow(entry_id=e, position=offset + i, track=track_row(t, pm))
            for i, (e, t, pm) in enumerate(rows)
        ],
        total=total,
    )


@router.post("/{playlist_id}/tracks")
async def add_tracks(
    playlist_id: int, body: AddTracks, auth: CurrentAuth, db: DbSession
) -> PlaylistOut:
    p = await _get(db, auth, playlist_id, lock=True)
    try:
        await svc.add(db, p, body.track_ids, body.at)
    except (svc.PlaylistError, LookupError) as e:
        raise _err(e) from e
    await _commit(db)
    await db.refresh(p)
    return await _out(db, p)


@router.post("/{playlist_id}/tracks/remove")
async def remove_tracks(
    playlist_id: int, body: EntryIds, auth: CurrentAuth, db: DbSession
) -> PlaylistOut:
    p = await _get(db, auth, playlist_id, lock=True)
    try:
        await svc.remove(db, p, body.entry_ids)
    except svc.PlaylistError as e:
        raise _err(e) from e
    await _commit(db)
    await db.refresh(p)
    return await _out(db, p)


@router.post("/{playlist_id}/tracks/move")
async def move_tracks(
    playlist_id: int, body: MoveEntries, auth: CurrentAuth, db: DbSession
) -> PlaylistOut:
    p = await _get(db, auth, playlist_id, lock=True)
    try:
        await svc.move(db, p, body.entry_ids, body.to)
    except (svc.PlaylistError, LookupError) as e:
        raise _err(e) from e
    await _commit(db)
    await db.refresh(p)
    return await _out(db, p)


@router.post("/{playlist_id}/tracks/order")
async def order_tracks(
    playlist_id: int, body: EntryIds, auth: CurrentAuth, db: DbSession
) -> PlaylistOut:
    """Put the whole playlist in this order (moving an album moves all its tracks at once)."""
    p = await _get(db, auth, playlist_id, lock=True)
    try:
        await svc.order(db, p, body.entry_ids)
    except (svc.PlaylistError, LookupError) as e:
        raise _err(e) from e
    await _commit(db)
    await db.refresh(p)
    return await _out(db, p)


@router.post("/{playlist_id}/tracks/check")
async def check_tracks(
    playlist_id: int, body: TrackIds, auth: CurrentAuth, db: DbSession
) -> AlreadyIn:
    """Which of these tracks the playlist already holds, to warn before adding them again."""
    found = await svc.already_in(db, await _get(db, auth, playlist_id), body.track_ids)
    return AlreadyIn(track_ids=[t for t in dict.fromkeys(body.track_ids) if t in found])


# --- its picture ----------------------------------------------------------------------------


@router.get(
    "/{playlist_id}/picture",
    response_class=Response,
    responses={200: {"content": {"image/jpeg": {}, "image/png": {}}}},
)
async def get_playlist_picture(
    playlist_id: int, request: Request, auth: CurrentAuth, db: DbSession
) -> Response:
    p = await _get(db, auth, playlist_id)
    return await pictures.picture_response(request, db, p.user_id, "playlist", str(p.id))


@router.put("/{playlist_id}/picture", status_code=status.HTTP_204_NO_CONTENT)
async def set_playlist_picture(
    playlist_id: int, body: PlaylistPicture, auth: CurrentAuth, db: DbSession
) -> None:
    """Give a playlist a picture of its own, in place of its albums' covers."""
    p = await _get(db, auth, playlist_id)
    data, mime = pictures.uploaded(body.image_base64)
    await pictures.store(db, p.user_id, "playlist", str(p.id), data, mime, "upload", replace=True)
    await db.commit()


@router.delete("/{playlist_id}/picture", status_code=status.HTTP_204_NO_CONTENT)
async def delete_playlist_picture(playlist_id: int, auth: CurrentAuth, db: DbSession) -> None:
    p = await _get(db, auth, playlist_id)
    await pictures.drop(db, p.user_id, "playlist", str(p.id))
    await db.commit()


# --- folders --------------------------------------------------------------------------------


async def _folder(db: DbSession, auth: CurrentAuth, folder_id: int) -> PlaylistFolder:
    try:
        return await svc.get_folder(db, auth[0].id, folder_id)
    except LookupError as e:
        raise _err(e) from e


async def _save_folder(db: DbSession, f: PlaylistFolder, exclude: int | None = None) -> FolderOut:
    taken = HTTPException(status.HTTP_409_CONFLICT, "A folder with that name exists")
    if await svc.folder_name_taken(db, f.user_id, f.name, exclude=exclude):
        raise taken
    db.add(f)
    try:
        await db.commit()
    except IntegrityError as e:
        await db.rollback()
        raise taken from e
    await db.refresh(f)
    return FolderOut(id=f.id, name=f.name)


@folders_router.get("")
async def list_folders(auth: CurrentAuth, db: DbSession) -> list[FolderOut]:
    rows = await db.execute(
        select(PlaylistFolder)
        .where(PlaylistFolder.user_id == auth[0].id)
        .order_by(PlaylistFolder.name)
    )
    return [FolderOut(id=f.id, name=f.name) for f in rows.scalars()]


@folders_router.post("", status_code=status.HTTP_201_CREATED)
async def create_folder(body: FolderIn, auth: CurrentAuth, db: DbSession) -> FolderOut:
    return await _save_folder(db, PlaylistFolder(user_id=auth[0].id, name=body.name))


@folders_router.patch("/{folder_id}")
async def rename_folder(
    folder_id: int, body: FolderIn, auth: CurrentAuth, db: DbSession
) -> FolderOut:
    f = await _folder(db, auth, folder_id)
    with db.no_autoflush:
        f.name = body.name
        return await _save_folder(db, f, exclude=f.id)


@folders_router.delete("/{folder_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_folder(folder_id: int, auth: CurrentAuth, db: DbSession) -> None:
    """Delete a folder; its playlists stay, outside any folder."""
    await db.delete(await _folder(db, auth, folder_id))
    await db.commit()


# --- M3U ------------------------------------------------------------------------------------


@router.get(
    "/{playlist_id}/m3u",
    response_class=Response,
    responses={200: {"content": {"audio/x-mpegurl": {}}}},
)
async def export_m3u(
    playlist_id: int,
    auth: CurrentAuth,
    db: DbSession,
    paths: Annotated[Literal["relative", "absolute"], Query()] = "relative",
    prefix: Annotated[
        str | None,
        Query(max_length=500, description="For absolute paths: the music folder as another "
              "computer sees it, e.g. D:\\Music. Defaults to the server's music folder."),
    ] = None,
) -> Response:  # fmt: skip
    """The playlist as UTF-8 M3U8. Relative paths are relative to the music folder."""
    p = await _get(db, auth, playlist_id)
    roots = {r.id: r.rel_path for r in (await db.execute(select(LibraryRoot))).scalars()}
    total = await svc.count(db, p)
    rows = []
    for offset in range(0, total, 500):
        page, _ = await svc.entries(db, p, offset, 500)
        rows += [(t, roots.get(t.library_root_id, "")) for _, t, _ in page]
    absolute = (prefix or str(get_settings().music_root)) if paths == "absolute" else None
    text = m3u.export(rows, absolute_prefix=absolute)
    safe = "".join(c if c.isalnum() or c in " -_." else "_" for c in p.name).strip() or "playlist"
    return Response(
        text.encode("utf-8"),
        media_type="audio/x-mpegurl; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{safe}.m3u8"'},
    )


@router.post("/import-m3u", status_code=status.HTTP_201_CREATED)
async def import_m3u(body: M3UImport, auth: CurrentAuth, db: DbSession) -> M3UImportResult:
    """Create a playlist from an M3U file's text. Unmatched paths are reported, not guessed."""
    entries = m3u.parse(body.content)
    if not entries:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "The file lists no tracks.")
    matcher = await m3u.Matcher.load(db, [(m.prefix, m.root_id) for m in body.mappings])
    ids: list[int] = []
    unmatched: list[str] = []
    for e in entries:
        tid = matcher.match(e.path)
        if tid is None:
            unmatched.append(e.path)
        else:
            ids.append(tid)
    p = Playlist(user_id=auth[0].id, name=await svc.free_name(db, auth[0].id, body.name))
    db.add(p)
    await db.flush()
    if ids:
        try:
            await svc.add(db, p, ids)
        except svc.PlaylistError as e:
            raise _err(e) from e
    await _commit(db)
    await db.refresh(p)
    return M3UImportResult(
        playlist=await _out(db, p),
        matched=len(ids),
        unmatched=unmatched[:500],
        unmatched_count=len(unmatched),
    )
