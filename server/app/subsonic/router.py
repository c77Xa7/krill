"""Subsonic / OpenSubsonic API (M8) at /rest/<method>[.view], GET or POST form.

Read-mostly: browsing, search, playlists, streaming the original file, cover art. Ratings,
song stars (Krill's "loved") and scrobbles go through the personal metadata service and the
play counter, like the web app's own calls. `stream` honours `maxBitRate` and `format` when
transcoding is switched on (T9.4); otherwise, and for `download`, the original file is sent.
Every response is HTTP 200 with a Subsonic status, errors included, as Subsonic clients expect.
"""

import contextlib
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any
from urllib.parse import parse_qsl

from fastapi import APIRouter, Request, Response
from sqlalchemy import Select, and_, delete, desc, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import DbSession
from app.library import art, lyrics, personal, plays, writer
from app.library import playlists as pl
from app.library.models import (
    Album,
    Artist,
    LibraryRoot,
    PersonalMetadata,
    Playlist,
    PlaylistEntry,
    Track,
)
from app.library.query import like_escape, search_condition
from app.models import Job, User
from app.scrobble import service as scrobble
from app.stream.router import file_response
from app.subsonic import data as d
from app.subsonic.auth import authenticate
from app.subsonic.models import Star
from app.subsonic.response import (
    GENERIC,
    MISSING_PARAM,
    NOT_AUTHORIZED,
    NOT_FOUND,
    SubsonicError,
    error,
    ok,
)
from app.transcode import service as transcode
from app.transcode.policy import resolve_subsonic

router = APIRouter(prefix="/rest", include_in_schema=False)

Payload = dict[str, Any]
MAX_LIST = 500


class Params:
    """Query and form parameters; Subsonic repeats a name for lists (id=1&id=2)."""

    def __init__(self, items: list[tuple[str, str]]) -> None:
        self.items = items
        self.first: dict[str, str] = {}
        for k, v in items:
            self.first.setdefault(k, v)

    def get(self, name: str, default: str | None = None) -> str | None:
        return self.first.get(name, default)

    def need(self, name: str) -> str:
        v = self.first.get(name)
        if v is None or v == "":
            raise SubsonicError(MISSING_PARAM, f"Required parameter is missing: {name}")
        return v

    def all(self, name: str) -> list[str]:
        return [v for k, v in self.items if k == name and v != ""]

    def int(self, name: str, default: int, lo: int = 0, hi: int | None = None) -> int:
        raw = self.first.get(name)
        try:
            n = int(raw) if raw not in (None, "") else default
        except ValueError:
            raise SubsonicError(GENERIC, f"Not a number: {name}") from None
        n = max(lo, n)
        return min(n, hi) if hi is not None else n

    def bool(self, name: str, default: bool) -> bool:
        raw = self.first.get(name)
        return default if raw is None else raw.lower() in ("true", "1", "yes")


@dataclass
class Ctx:
    db: AsyncSession
    user: User
    p: Params


Handler = Callable[[Ctx], Awaitable[Payload | Response]]
HANDLERS: dict[str, Handler] = {}


def method(*names: str) -> Callable[[Handler], Handler]:
    def deco(fn: Handler) -> Handler:
        for n in names:
            HANDLERS[n.lower()] = fn
        return fn

    return deco


@router.api_route("/{name}", methods=["GET", "POST"])
async def dispatch(name: str, request: Request, db: DbSession) -> Response:
    items = list(request.query_params.multi_items())
    ctype = request.headers.get("content-type", "")
    if request.method == "POST" and ctype.startswith("application/x-www-form-urlencoded"):
        # OpenSubsonic formPost: urlencoded only, so no multipart parser is needed.
        body = (await request.body()).decode("utf-8", "replace")  # app/body_limit.py: 1 MB
        items += parse_qsl(body, keep_blank_values=True)
    p = Params(items)
    fmt = p.get("f", "xml") or "xml"
    callback = p.get("callback")
    name = name.removesuffix(".view").lower()
    try:
        user = await authenticate(db, p.first)
        handler = HANDLERS.get(name)
        if handler is None:
            raise SubsonicError(NOT_FOUND, f"Unknown method: {name}")
        result = await handler(Ctx(db, user, p))
        await db.commit()  # last_used_at, and any change the method made
    except SubsonicError as e:
        await db.rollback()
        return error(fmt, e.code, e.message, callback)
    if isinstance(result, Response):
        return result
    return ok(fmt, result, callback)


# --- helpers -------------------------------------------------------------------------------


async def _pm(db: AsyncSession, user_id: int, track_ids: list[int]) -> dict[int, PersonalMetadata]:
    if not track_ids:
        return {}
    rows = await db.execute(
        select(PersonalMetadata).where(
            PersonalMetadata.user_id == user_id, PersonalMetadata.track_id.in_(track_ids)
        )
    )
    return {pm.track_id: pm for pm in rows.scalars()}


async def _songs(db: AsyncSession, user_id: int, tracks: list[Track]) -> list[Payload]:
    ids = [t.id for t in tracks]
    pms = await _pm(db, user_id, ids)
    artists = await d.first_artists(db, ids)
    album_ids = {t.album_id for t in tracks if t.album_id}
    with_art = set()
    if album_ids:
        with_art = set(
            (
                await db.execute(
                    select(Album.id).where(
                        Album.id.in_(album_ids),
                        or_(Album.art_track_id.is_not(None), Album.art_folder_image.is_not(None)),
                    )
                )
            ).scalars()
        )
    return [
        d.song(t, pms.get(t.id), artists.get(t.id), album_art=t.album_id in with_art)
        for t in tracks
    ]


async def _stars(db: AsyncSession, user_id: int, kind: str, ids: list[int]) -> dict[int, datetime]:
    if not ids:
        return {}
    rows = await db.execute(
        select(Star.item_id, Star.created_at).where(
            Star.user_id == user_id, Star.kind == kind, Star.item_id.in_(ids)
        )
    )
    return {i: at for i, at in rows}


async def _albums(db: AsyncSession, user_id: int, albums: list[Album]) -> list[Payload]:
    stars = await _stars(db, user_id, "album", [a.id for a in albums])
    return [d.album(a, stars.get(a.id)) for a in albums]


def _album_count() -> Any:
    return (
        select(func.count(Album.id))
        .where(Album.album_artist_id == Artist.id)
        .correlate(Artist)
        .scalar_subquery()
    )


async def _artists(db: AsyncSession, user_id: int, q: Select[Artist, Any]) -> list[Payload]:
    rows = (await db.execute(q)).all()
    stars = await _stars(db, user_id, "artist", [a.id for a, _ in rows])
    return [d.artist(a, n, stars.get(a.id)) for a, n in rows]


async def _track(db: AsyncSession, value: str | None) -> Track:
    _, n = d.parse_id(value, "tr")
    t = await db.get(Track, n)
    if t is None or t.status != "present":
        raise SubsonicError(NOT_FOUND, "Song not found")
    return t


async def _playlist(ctx: Ctx, value: str | None) -> Playlist:
    _, n = d.parse_id(value, "pl")
    try:
        return await pl.get(ctx.db, ctx.user.id, n)
    except LookupError:
        raise SubsonicError(NOT_FOUND, "Playlist not found") from None


PRESENT = Track.status == "present"


# --- system --------------------------------------------------------------------------------


@method("ping")
async def ping(ctx: Ctx) -> Payload:
    return {}


@method("getLicense")
async def get_license(ctx: Ctx) -> Payload:
    return {"license": {"valid": True}}


@method("getOpenSubsonicExtensions")
async def get_extensions(ctx: Ctx) -> Payload:
    names = ("apiKeyAuthentication", "songLyrics", "formPost")
    return {"openSubsonicExtensions": [{"name": n, "versions": [1]} for n in names]}


@method("getMusicFolders")
async def get_music_folders(ctx: Ctx) -> Payload:
    roots = (await ctx.db.execute(select(LibraryRoot).order_by(LibraryRoot.id))).scalars()
    return {"musicFolders": {"musicFolder": [{"id": r.id, "name": r.name} for r in roots]}}


@method("getUser")
async def get_user(ctx: Ctx) -> Payload:
    roots = (await ctx.db.execute(select(LibraryRoot.id))).scalars()
    yes = ("adminRole", "settingsRole", "downloadRole", "playlistRole", "coverArtRole",
           "streamRole", "scrobblingEnabled")  # fmt: skip
    no = ("uploadRole", "commentRole", "podcastRole", "jukeboxRole", "shareRole",
          "videoConversionRole")  # fmt: skip
    user: Payload = {"username": ctx.user.username}
    user |= {k: True for k in yes} | {k: False for k in no}
    user["folder"] = list(roots)
    return {"user": user}


@method("getScanStatus")
async def get_scan_status(ctx: Ctx) -> Payload:
    scanning = await ctx.db.scalar(
        select(func.count()).where(Job.type == "scan", Job.status.in_(("queued", "running")))
    )
    count = await ctx.db.scalar(select(func.count()).select_from(Track).where(PRESENT))
    return {"scanStatus": {"scanning": bool(scanning), "count": count or 0}}


# Methods Krill has nothing for yet: an empty, valid answer keeps clients happy.
EMPTY = {
    "getNowPlaying": {"nowPlaying": {}},
    "getArtistInfo": {"artistInfo": {}},
    "getArtistInfo2": {"artistInfo2": {}},
    "getAlbumInfo": {"albumInfo": {}},
    "getAlbumInfo2": {"albumInfo": {}},
    "getSimilarSongs": {"similarSongs": {}},
    "getSimilarSongs2": {"similarSongs2": {}},
    "getTopSongs": {"topSongs": {}},
    "getPodcasts": {"podcasts": {}},
    "getInternetRadioStations": {"internetRadioStations": {}},
    "getBookmarks": {"bookmarks": {}},
    "getShares": {"shares": {}},
}


def _empty(payload: Payload) -> Handler:
    async def handler(ctx: Ctx) -> Payload:
        return payload

    return handler


for _name, _payload in EMPTY.items():
    method(_name)(_empty(_payload))


# --- browsing ------------------------------------------------------------------------------


async def _indexed_artists(ctx: Ctx) -> list[Payload]:
    q = (
        select(Artist, _album_count())
        .where(select(Album.id).where(Album.album_artist_id == Artist.id).exists())
        .order_by(Artist.name_key)
    )
    artists = await _artists(ctx.db, ctx.user.id, q)
    artists.sort(key=lambda a: d.sort_name(a["name"]))
    groups: dict[str, list[Payload]] = {}
    for a in artists:
        groups.setdefault(d.index_letter(a["name"]), []).append(a)
    return [{"name": k, "artist": v} for k, v in sorted(groups.items(), key=lambda kv: kv[0])]


@method("getArtists")
async def get_artists(ctx: Ctx) -> Payload:
    index = await _indexed_artists(ctx)
    return {"artists": {"ignoredArticles": d.IGNORED_ARTICLES, "index": index}}


@method("getIndexes")
async def get_indexes(ctx: Ctx) -> Payload:
    index = await _indexed_artists(ctx)
    changed = await ctx.db.scalar(select(func.max(Track.updated_at)))
    modified = int(changed.timestamp() * 1000) if changed else 0
    return {
        "indexes": {
            "lastModified": modified,
            "ignoredArticles": d.IGNORED_ARTICLES,
            "index": index,
        }
    }


async def _artist_albums(db: AsyncSession, artist_id: int) -> list[Album]:
    rows = await db.execute(
        select(Album)
        .where(Album.album_artist_id == artist_id)
        .order_by(func.coalesce(Album.year, 0), Album.id)
    )
    return list(rows.scalars())


async def _album_tracks(db: AsyncSession, album_id: int) -> list[Track]:
    rows = await db.execute(
        select(Track)
        .where(Track.album_id == album_id, PRESENT)
        .order_by(
            func.coalesce(Track.disc_no, 1), func.coalesce(Track.track_no, 0), Track.relative_path
        )
    )
    return list(rows.scalars())


@method("getArtist")
async def get_artist(ctx: Ctx) -> Payload:
    _, n = d.parse_id(ctx.p.get("id"), "ar")
    found = (await ctx.db.execute(select(Artist, _album_count()).where(Artist.id == n))).first()
    if found is None:
        raise SubsonicError(NOT_FOUND, "Artist not found")
    ar, count = found
    stars = await _stars(ctx.db, ctx.user.id, "artist", [n])
    out = d.artist(ar, count, stars.get(n))
    out["album"] = await _albums(ctx.db, ctx.user.id, await _artist_albums(ctx.db, n))
    return {"artist": out}


async def _album_payload(ctx: Ctx, album_id: int) -> Payload:
    a = await ctx.db.get(Album, album_id)
    if a is None:
        raise SubsonicError(NOT_FOUND, "Album not found")
    out = (await _albums(ctx.db, ctx.user.id, [a]))[0]
    out["song"] = await _songs(ctx.db, ctx.user.id, await _album_tracks(ctx.db, a.id))
    return out


@method("getAlbum")
async def get_album(ctx: Ctx) -> Payload:
    _, n = d.parse_id(ctx.p.get("id"), "al")
    return {"album": await _album_payload(ctx, n)}


@method("getMusicDirectory")
async def get_music_directory(ctx: Ctx) -> Payload:
    """Folder-style browsing over the same tree: artist, then albums, then songs."""
    kind, n = d.parse_id(ctx.p.get("id"), "ar", "al")
    if kind == "al":
        album = await _album_payload(ctx, n)
        return {
            "directory": {
                "id": album["id"],
                "name": album["name"],
                "parent": album.get("artistId"),
                "child": album["song"],
            }
        }
    ar = await ctx.db.get(Artist, n)
    if ar is None:
        raise SubsonicError(NOT_FOUND, "Artist not found")
    children = await _albums(ctx.db, ctx.user.id, await _artist_albums(ctx.db, n))
    for c in children:
        c["parent"] = d.sid("ar", n)
    return {"directory": {"id": d.sid("ar", n), "name": ar.name, "child": children}}


@method("getSong")
async def get_song(ctx: Ctx) -> Payload:
    t = await _track(ctx.db, ctx.p.get("id"))
    return {"song": (await _songs(ctx.db, ctx.user.id, [t]))[0]}


@method("getGenres")
async def get_genres(ctx: Ctx) -> Payload:
    rows = await ctx.db.execute(
        select(Track.genre, func.count(Track.id), func.count(func.distinct(Track.album_id)))
        .where(PRESENT, Track.genre.is_not(None), Track.genre != "")
        .group_by(Track.genre)
        .order_by(Track.genre)
    )
    genres = [{"value": g, "songCount": s, "albumCount": a} for g, s, a in rows]
    return {"genres": {"genre": genres}}


# --- lists ---------------------------------------------------------------------------------


def _album_list_query(ctx: Ctx) -> Select[Album]:
    p, uid = ctx.p, ctx.user.id
    kind = p.need("type")
    q = select(Album).where(Album.track_count > 0)
    pm_join = and_(PersonalMetadata.track_id == Track.id, PersonalMetadata.user_id == uid)
    if kind == "random":
        return q.order_by(func.random())
    if kind == "newest":
        return q.order_by(desc(Album.created_at), desc(Album.id))
    if kind == "alphabeticalByName":
        return q.order_by(func.lower(Album.title), Album.id)
    if kind == "alphabeticalByArtist":
        return q.order_by(func.lower(Album.album_artist), func.coalesce(Album.year, 0), Album.id)
    if kind in ("highest", "frequent", "recent"):
        agg = {
            "highest": func.avg(PersonalMetadata.rating),
            "frequent": func.sum(PersonalMetadata.play_count),
            "recent": func.max(PersonalMetadata.last_played),
        }[kind]
        col = {
            "highest": PersonalMetadata.rating,
            "frequent": PersonalMetadata.play_count,
            "recent": PersonalMetadata.last_played,
        }[kind]
        sub = (
            select(Track.album_id.label("album_id"), agg.label("score"))
            .join(PersonalMetadata, pm_join)
            .where(PRESENT, Track.album_id.is_not(None), col.is_not(None))
            .group_by(Track.album_id)
            .subquery()
        )
        q = q.join(sub, sub.c.album_id == Album.id)
        if kind == "frequent":
            q = q.where(sub.c.score > 0)
        return q.order_by(desc(sub.c.score), Album.id)
    if kind == "starred":
        q = q.join(Star, and_(Star.item_id == Album.id, Star.kind == "album", Star.user_id == uid))
        return q.order_by(desc(Star.created_at), Album.id)
    if kind == "byYear":
        start, end = p.int("fromYear", 0), p.int("toYear", 9999)
        lo, hi = min(start, end), max(start, end)
        q = q.where(Album.year.between(lo, hi))
        order = Album.year if start <= end else desc(Album.year)
        return q.order_by(order, Album.id)
    if kind == "byGenre":
        genre = p.need("genre")
        has = select(Track.id).where(
            Track.album_id == Album.id,
            PRESENT,
            or_(Track.genre == genre, Track.genres.contains([genre])),
        )
        return q.where(has.exists()).order_by(func.lower(Album.title), Album.id)
    raise SubsonicError(GENERIC, f"Unknown list type: {kind}")


async def _album_list(ctx: Ctx) -> list[Payload]:
    size = ctx.p.int("size", 10, 1, MAX_LIST)
    offset = ctx.p.int("offset", 0)
    rows = await ctx.db.execute(_album_list_query(ctx).offset(offset).limit(size))
    return await _albums(ctx.db, ctx.user.id, list(rows.scalars()))


@method("getAlbumList2")
async def get_album_list2(ctx: Ctx) -> Payload:
    return {"albumList2": {"album": await _album_list(ctx)}}


@method("getAlbumList")
async def get_album_list(ctx: Ctx) -> Payload:
    return {"albumList": {"album": await _album_list(ctx)}}


@method("getRandomSongs")
async def get_random_songs(ctx: Ctx) -> Payload:
    p = ctx.p
    q = select(Track).where(PRESENT)
    if genre := p.get("genre"):
        q = q.where(or_(Track.genre == genre, Track.genres.contains([genre])))
    if p.get("fromYear"):
        q = q.where(Track.year >= p.int("fromYear", 0))
    if p.get("toYear"):
        q = q.where(Track.year <= p.int("toYear", 9999))
    if p.get("musicFolderId"):
        q = q.where(Track.library_root_id == p.int("musicFolderId", 0))
    rows = await ctx.db.execute(q.order_by(func.random()).limit(p.int("size", 10, 1, MAX_LIST)))
    return {"randomSongs": {"song": await _songs(ctx.db, ctx.user.id, list(rows.scalars()))}}


@method("getSongsByGenre")
async def get_songs_by_genre(ctx: Ctx) -> Payload:
    genre = ctx.p.need("genre")
    rows = await ctx.db.execute(
        select(Track)
        .where(PRESENT, or_(Track.genre == genre, Track.genres.contains([genre])))
        .order_by(Track.album_id, Track.disc_no, Track.track_no, Track.id)
        .offset(ctx.p.int("offset", 0))
        .limit(ctx.p.int("count", 10, 1, MAX_LIST))
    )
    return {"songsByGenre": {"song": await _songs(ctx.db, ctx.user.id, list(rows.scalars()))}}


@method("search3")
async def search3(ctx: Ctx) -> Payload:
    return {"searchResult3": await _search(ctx)}


@method("search2")
async def search2(ctx: Ctx) -> Payload:
    return {"searchResult2": await _search(ctx)}


async def _search(ctx: Ctx) -> Payload:
    p = ctx.p
    # Clients send "" (two quote characters) to mean everything, for offline sync.
    text = (p.get("query") or "").strip().strip('"').strip()
    like = f"%{like_escape(text)}%"

    def page(prefix: str) -> tuple[int, int]:
        return p.int(f"{prefix}Offset", 0), p.int(f"{prefix}Count", 20, 0, MAX_LIST)

    out: Payload = {}
    off, n = page("artist")
    if n:
        q = select(Artist, _album_count()).where(
            select(Album.id).where(Album.album_artist_id == Artist.id).exists()
        )
        if text:
            q = q.where(Artist.name.ilike(like, escape="\\"))
        out["artist"] = await _artists(
            ctx.db, ctx.user.id, q.order_by(Artist.name_key, Artist.id).offset(off).limit(n)
        )
    off, n = page("album")
    if n:
        aq = select(Album).where(Album.track_count > 0)
        if text:
            aq = aq.where(
                or_(
                    Album.title.ilike(like, escape="\\"),
                    Album.album_artist.ilike(like, escape="\\"),
                ),
            )
        rows = await ctx.db.execute(
            aq.order_by(func.lower(Album.title), Album.id).offset(off).limit(n)
        )
        out["album"] = await _albums(ctx.db, ctx.user.id, list(rows.scalars()))
    off, n = page("song")
    if n:
        sq = select(Track).where(PRESENT)
        if text:
            cond = search_condition(text)
            title = Track.title.ilike(like, escape="\\")
            sq = sq.where(or_(cond, title) if cond is not None else title)
        rows = await ctx.db.execute(sq.order_by(Track.id).offset(off).limit(n))
        out["song"] = await _songs(ctx.db, ctx.user.id, list(rows.scalars()))
    return out


# --- playlists -----------------------------------------------------------------------------


async def _playlist_payload(ctx: Ctx, p: Playlist, with_entries: bool) -> Payload:
    out: Payload = {
        "id": d.sid("pl", p.id),
        "name": p.name,
        "owner": ctx.user.username,
        "public": False,
        "created": d.iso(p.created_at),
        "changed": d.iso(p.updated_at),
        "readonly": p.kind == "smart",
    }
    if with_entries:
        rows, total = await pl.entries(ctx.db, p, 0, pl.MAX_ENTRIES)
        tracks = [t for _, t, _ in rows]
        out["songCount"] = total
        out["duration"] = round(sum(t.duration or 0 for t in tracks))
        out["entry"] = await _songs(ctx.db, ctx.user.id, tracks)
        if tracks:
            out["coverArt"] = out["entry"][0].get("coverArt")
    else:
        out["songCount"] = await pl.count(ctx.db, p)
        if p.kind == "manual":
            total = await ctx.db.scalar(
                select(func.coalesce(func.sum(Track.duration), 0))
                .select_from(PlaylistEntry)
                .join(Track, Track.id == PlaylistEntry.track_id)
                .where(PlaylistEntry.playlist_id == p.id, PRESENT)
            )
            out["duration"] = round(total or 0)
        else:
            out["duration"] = 0
    return out


@method("getPlaylists")
async def get_playlists(ctx: Ctx) -> Payload:
    rows = await ctx.db.execute(
        select(Playlist).where(Playlist.user_id == ctx.user.id).order_by(func.lower(Playlist.name))
    )
    items = [await _playlist_payload(ctx, p, False) for p in rows.scalars()]
    return {"playlists": {"playlist": items}}


@method("getPlaylist")
async def get_playlist(ctx: Ctx) -> Payload:
    p = await _playlist(ctx, ctx.p.get("id"))
    return {"playlist": await _playlist_payload(ctx, p, True)}


def _song_ids(values: list[str]) -> list[int]:
    return [d.parse_id(v, "tr")[1] for v in values]


def _playlist_error(e: Exception) -> SubsonicError:
    if isinstance(e, LookupError):
        return SubsonicError(NOT_FOUND, str(e))
    return SubsonicError(NOT_AUTHORIZED, str(e))


@method("createPlaylist")
async def create_playlist(ctx: Ctx) -> Payload:
    """New playlist from `name`, or, with `playlistId`, replace that playlist's songs."""
    songs = _song_ids(ctx.p.all("songId"))
    try:
        if ctx.p.get("playlistId"):
            p = await _playlist(ctx, ctx.p.get("playlistId"))
            await pl.replace(ctx.db, p, songs)
            if name := (ctx.p.get("name") or "").strip():
                p.name = await pl.free_name(ctx.db, ctx.user.id, name) if name != p.name else name
        else:
            name = ctx.p.need("name").strip()[:200]
            p = Playlist(
                user_id=ctx.user.id,
                name=await pl.free_name(ctx.db, ctx.user.id, name),
                kind="manual",
            )
            ctx.db.add(p)
            await ctx.db.flush()
            if songs:
                await pl.add(ctx.db, p, songs)
    except (pl.PlaylistError, LookupError) as e:
        raise _playlist_error(e) from e
    await ctx.db.flush()
    await ctx.db.refresh(p)
    return {"playlist": await _playlist_payload(ctx, p, True)}


@method("updatePlaylist")
async def update_playlist(ctx: Ctx) -> Payload:
    p = await _playlist(ctx, ctx.p.need("playlistId"))
    try:
        if (name := (ctx.p.get("name") or "").strip()) and name != p.name:
            if await pl.name_taken(ctx.db, ctx.user.id, name, exclude=p.id):
                raise pl.PlaylistError("A playlist with that name exists.")
            p.name = name[:200]
            p.updated_at = datetime.now(UTC)
        remove = {int(i) for i in ctx.p.all("songIndexToRemove") if i.isdigit()}
        if remove:
            rows, _ = await pl.entries(ctx.db, p, 0, pl.MAX_ENTRIES)
            ids = [e for i, (e, _, _) in enumerate(rows) if i in remove and e is not None]
            if ids:
                await pl.remove(ctx.db, p, ids)
        if add := _song_ids(ctx.p.all("songIdToAdd")):
            await pl.add(ctx.db, p, add)
    except (pl.PlaylistError, LookupError) as e:
        raise _playlist_error(e) from e
    return {}


@method("deletePlaylist")
async def delete_playlist(ctx: Ctx) -> Payload:
    p = await _playlist(ctx, ctx.p.get("id"))
    await ctx.db.delete(p)
    return {}


# --- media ---------------------------------------------------------------------------------


async def _file(ctx: Ctx, attachment: bool) -> Response:
    t = await _track(ctx.db, ctx.p.get("id"))
    try:
        path = await writer.track_path(ctx.db, t)
    except writer.WriteError:
        raise SubsonicError(NOT_FOUND, "The file is not available.") from None
    if not path.is_file():
        raise SubsonicError(NOT_FOUND, "The file is not available.")
    target = None
    if not attachment and await transcode.enabled(ctx.db):
        target = resolve_subsonic(
            enabled=True,
            format_param=ctx.p.get("format"),
            max_bitrate=ctx.p.int("maxBitRate", 0),
            default=await transcode.default_target(ctx.db),
            fmt=t.format,
            codec=t.codec,
            bitrate=t.bitrate,
        )
    await ctx.db.commit()
    if target:
        try:
            path = await transcode.ensure(ctx.db, t, target)
        except transcode.TranscodeError as e:
            raise SubsonicError(GENERIC, f"Transcoding failed: {e}") from None
    return file_response(path, t, target, download=attachment)


@method("stream")
async def stream(ctx: Ctx) -> Response:
    # timeOffset is not supported: clients seek with range requests instead.
    return await _file(ctx, attachment=False)


@method("download")
async def download(ctx: Ctx) -> Response:
    return await _file(ctx, attachment=True)


@method("getCoverArt")
async def get_cover_art(ctx: Ctx) -> Response:
    kind, n = d.parse_id(ctx.p.get("id"), "al", "tr", "ar", "pl")
    want = ctx.p.int("size", art.SIZES[-1], 1)
    size = next((s for s in art.SIZES if s >= want), art.SIZES[-1])
    ids: dict[str, int] = {}
    if kind == "al":
        ids = {"album_id": n}
    elif kind == "tr":
        ids = {"track_id": n}
    elif kind == "ar":
        first = await ctx.db.scalar(
            select(Album.id)
            .where(
                Album.album_artist_id == n,
                or_(Album.art_track_id.is_not(None), Album.art_folder_image.is_not(None)),
            )
            .order_by(desc(func.coalesce(Album.year, 0)), Album.id)
            .limit(1)
        )
        ids = {"album_id": first} if first else {}
    else:
        p = await _playlist(ctx, ctx.p.get("id"))
        rows, _ = await pl.entries(ctx.db, p, 0, 1)
        ids = {"track_id": rows[0][1].id} if rows else {}
    found = await art.thumbnail(ctx.db, size=size, **ids) if ids else None
    if found is None:
        raise SubsonicError(NOT_FOUND, "No cover art")
    etag, jpeg = found
    await ctx.db.commit()
    return Response(
        jpeg,
        media_type="image/jpeg",
        headers={"ETag": f'"{etag}"', "Cache-Control": "private, max-age=86400"},
    )


@method("getLyricsBySongId")
async def get_lyrics_by_song_id(ctx: Ctx) -> Payload:
    t = await _track(ctx.db, ctx.p.get("id"))
    found = await lyrics.get(ctx.db, t)
    if found is None:
        return {"lyricsList": {}}
    entry: Payload = {
        "displayArtist": t.artist,
        "displayTitle": t.title,
        "lang": "xxx",
        "offset": 0,
        "synced": found.synced is not None,
    }
    if found.synced:
        entry["line"] = [{"start": x.time_ms, "value": x.text} for x in found.synced]
    else:
        entry["line"] = [{"value": line} for line in (found.plain or "").split("\n")]
    return {"lyricsList": {"structuredLyrics": [entry]}}


@method("getLyrics")
async def get_lyrics(ctx: Ctx) -> Payload:
    artist, title = ctx.p.get("artist"), ctx.p.get("title")
    q = select(Track).where(PRESENT, Track.has_lyrics.is_(True))
    if title:
        q = q.where(func.lower(Track.title) == title.lower())
    if artist:
        q = q.where(func.lower(Track.artist) == artist.lower())
    t = (await ctx.db.execute(q.limit(1))).scalar() if (artist or title) else None
    found = await lyrics.get(ctx.db, t) if t else None
    if t is None or found is None:
        return {"lyrics": {}}
    return {"lyrics": {"artist": t.artist, "title": t.title, "value": found.plain}}


# --- personal: stars, ratings, scrobbles ----------------------------------------------------


async def _personal(ctx: Ctx, track: Track, values: personal.Values) -> None:
    try:
        await personal.update(ctx.db, track, ctx.user.id, values)
    except personal.PersonalError as e:
        raise SubsonicError(NOT_AUTHORIZED, str(e)) from e


def _star_targets(ctx: Ctx) -> tuple[list[int], list[int], list[int]]:
    songs, albums, artists = [], [], []
    for v in ctx.p.all("id"):
        kind, n = d.parse_id(v, "tr", "al", "ar")
        {"tr": songs, "al": albums, "ar": artists}[kind].append(n)
    albums += [d.parse_id(v, "al")[1] for v in ctx.p.all("albumId")]
    artists += [d.parse_id(v, "ar")[1] for v in ctx.p.all("artistId")]
    if not (songs or albums or artists):
        raise SubsonicError(MISSING_PARAM, "Required parameter is missing: id")
    return songs, albums, artists


async def _set_stars(ctx: Ctx, on: bool) -> Payload:
    songs, albums, artists = _star_targets(ctx)
    for n in songs:
        await _personal(ctx, await _track(ctx.db, d.sid("tr", n)), {"loved": on})
    for kind, ids, model in (("album", albums, Album), ("artist", artists, Artist)):
        for n in ids:
            if await ctx.db.get(model, n) is None:
                raise SubsonicError(NOT_FOUND, f"{kind.title()} not found")
        if not ids:
            continue
        uid = ctx.user.id
        if on:
            have = set(await _stars(ctx.db, uid, kind, ids))
            ctx.db.add_all(Star(user_id=uid, kind=kind, item_id=n) for n in set(ids) - have)
        else:
            await ctx.db.execute(
                delete(Star).where(Star.user_id == uid, Star.kind == kind, Star.item_id.in_(ids))
            )
    return {}


@method("star")
async def star(ctx: Ctx) -> Payload:
    return await _set_stars(ctx, True)


@method("unstar")
async def unstar(ctx: Ctx) -> Payload:
    return await _set_stars(ctx, False)


async def _starred(ctx: Ctx) -> Payload:
    uid = ctx.user.id
    artists = await _artists(
        ctx.db,
        uid,
        select(Artist, _album_count())
        .join(Star, and_(Star.item_id == Artist.id, Star.kind == "artist", Star.user_id == uid))
        .order_by(desc(Star.created_at)),
    )
    albums = (
        await ctx.db.execute(
            select(Album)
            .join(Star, and_(Star.item_id == Album.id, Star.kind == "album", Star.user_id == uid))
            .order_by(desc(Star.created_at))
        )
    ).scalars()
    tracks = (
        await ctx.db.execute(
            select(Track)
            .join(PersonalMetadata, PersonalMetadata.track_id == Track.id)
            .where(PersonalMetadata.user_id == uid, PersonalMetadata.loved.is_(True), PRESENT)
            .order_by(desc(PersonalMetadata.updated_at))
        )
    ).scalars()
    return {
        "artist": artists,
        "album": await _albums(ctx.db, uid, list(albums)),
        "song": await _songs(ctx.db, uid, list(tracks)),
    }


@method("getStarred2")
async def get_starred2(ctx: Ctx) -> Payload:
    return {"starred2": await _starred(ctx)}


@method("getStarred")
async def get_starred(ctx: Ctx) -> Payload:
    return {"starred": await _starred(ctx)}


@method("setRating")
async def set_rating(ctx: Ctx) -> Payload:
    kind, n = d.parse_id(ctx.p.get("id"), "tr", "al", "ar")
    if kind != "tr":
        raise SubsonicError(NOT_AUTHORIZED, "Krill rates songs only.")
    raw = ctx.p.need("rating")
    if not raw.isdigit() or int(raw) > 5:
        raise SubsonicError(GENERIC, "Rating is 0 to 5.")
    stars = int(raw)
    t = await _track(ctx.db, d.sid("tr", n))
    await _personal(ctx, t, {"rating": stars * 20 if stars else None})
    return {}


@method("scrobble")
async def scrobble_(ctx: Ctx) -> Payload:
    """Submissions count as plays (the client decided the song was played); "now playing"
    notifications (submission=false) are accepted and dropped."""
    if not ctx.p.bool("submission", True):
        return {}
    ids = ctx.p.all("id")
    if not ids:
        raise SubsonicError(MISSING_PARAM, "Required parameter is missing: id")
    times = ctx.p.all("time")
    now = datetime.now(UTC)
    for i, v in enumerate(ids):
        t = await _track(ctx.db, v)
        at = now
        if i < len(times) and times[i].isdigit():
            at = min(datetime.fromtimestamp(int(times[i]) / 1000, UTC), now)
        played = t.duration or plays.PLAY_SECONDS
        with contextlib.suppress(plays.PlayError):
            event = await plays.record(ctx.db, ctx.user.id, t, "play", played, at, "subsonic")
            await scrobble.queue_listen(ctx.db, event, t)
    return {}


# --- for tests and the settings page ---------------------------------------------------------


def methods() -> list[str]:
    return sorted(HANDLERS)
