"""Artist and record label pictures (PROJECT.md decision 122). A playlist's own picture is kept
here too, through the playlists API.

The user uploads a picture, or Krill finds one as a `find_pictures` job, never in a request:

- artists: an `artist.jpg` (or .jpeg, .png) in an album folder or the folder above it; fanart.tv
  by the MusicBrainz artist ID in the tags (with FANART_API_KEY); Deezer by exact name.
- labels: the MusicBrainz label with exactly that name, then its fanart.tv logo (with the key)
  or its Wikidata logo or image from Wikimedia Commons.

Found pictures only fill gaps: a picture the user uploaded, or one found before, is kept.
Pictures live in the database, shrunk to 600 pixels, never in the music files.
"""

import asyncio
import base64
import binascii
import hashlib
import io
from itertools import zip_longest
from pathlib import PurePosixPath
from typing import Annotated, Any, Literal
from urllib.parse import quote

import httpx
from fastapi import APIRouter, HTTPException, Query, Request, Response, status
from PIL import Image
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app import settings_service
from app.auth.deps import CurrentAuth, DbSession
from app.config import get_settings
from app.db import get_sessionmaker
from app.jobs import queue
from app.jobs.context import JobContext
from app.library import folders, musicbrainz, personal, plans
from app.library.grouping import VARIOUS, norm
from app.library.models import Album, Artist, LibraryRoot, Picture, Track
from app.library.schemas import JobOut
from app.radio import net

router = APIRouter(prefix="/api/pictures", tags=["pictures"])

Kind = Literal["artist", "label"]
MAX_SIDE = 600  # stored at most this size on a side
FANART = "https://webservice.fanart.tv/v3/music"
DEEZER = "https://api.deezer.com"
WIKIDATA = "https://www.wikidata.org/wiki/Special:EntityData"
COMMONS = "https://commons.wikimedia.org/wiki/Special:FilePath"
LOCAL_NAMES = {"artist.jpg", "artist.jpeg", "artist.png"}
NOT_ARTISTS = {norm(VARIOUS), norm("Unknown Artist")}
MAX_FIND = 5000
# Deezer allows 50 requests in 5 seconds.
deezer_limiter = musicbrainz.RateLimiter(0.15)

Name = Annotated[str, Query(min_length=1, max_length=500)]


def shrink(data: bytes, mime: str) -> tuple[bytes, str]:
    with Image.open(io.BytesIO(data)) as im:
        if max(im.size) <= MAX_SIDE:
            return data, mime
        im.thumbnail((MAX_SIDE, MAX_SIDE))
        out = io.BytesIO()
        if mime == "image/png":
            im.save(out, "PNG", optimize=True)
        else:
            im.convert("RGB").save(out, "JPEG", quality=88)
        return out.getvalue(), mime


def _key(name: str) -> str:
    key = norm(name)
    if not key:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Give a name.")
    return key


async def _whose(db: AsyncSession, user_id: int, kind: str) -> int:
    """Pictures of artists and labels are the same for everyone, kept as the owner's; those of
    playlists belong to the profile whose playlist it is."""
    return user_id if kind == "playlist" else await personal.owner_id(db) or user_id


async def picture_keys(db: AsyncSession, user_id: int, kind: str, keys: list[str]) -> set[str]:
    """Which of these name keys have a picture."""
    if not keys:
        return set()
    user_id = await _whose(db, user_id, kind)
    rows = await db.execute(
        select(Picture.name_key).where(
            Picture.user_id == user_id, Picture.kind == kind, Picture.name_key.in_(keys)
        )
    )
    return set(rows.scalars())


# --- the user's own pictures ------------------------------------------------------------


class PictureIn(BaseModel):
    name: str = Field(min_length=1, max_length=500)
    image_base64: str = Field(
        max_length=(plans.MAX_IMAGE_BYTES * 4) // 3 + 4, description="JPEG or PNG, at most 10 MB"
    )


@router.get(
    "/{kind}",
    response_class=Response,
    responses={200: {"content": {"image/jpeg": {}, "image/png": {}}}},
)
async def get_picture(
    kind: Kind, name: Name, request: Request, auth: CurrentAuth, db: DbSession
) -> Response:
    return await picture_response(request, db, auth[0].id, kind, _key(name))


async def picture_response(
    request: Request, db: AsyncSession, user_id: int, kind: str, key: str
) -> Response:
    user_id = await _whose(db, user_id, kind)
    pic = await db.scalar(
        select(Picture).where(
            Picture.user_id == user_id, Picture.kind == kind, Picture.name_key == key
        )
    )
    if pic is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No picture.")
    etag = f'"{hashlib.sha256(pic.data).hexdigest()[:24]}"'
    headers = {"ETag": etag, "Cache-Control": "private, no-cache", "X-Krill-Source": pic.source}
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=status.HTTP_304_NOT_MODIFIED, headers=headers)
    return Response(pic.data, media_type=pic.mime, headers=headers)


def uploaded(image_base64: str) -> tuple[bytes, str]:
    """An upload's bytes and type; a 422 when it is not a usable JPEG or PNG."""
    try:
        data = base64.b64decode(image_base64, validate=True)
    except (binascii.Error, ValueError) as e:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "The upload is damaged.") from e
    try:
        mime, _, _ = plans.check_image(data)
    except plans.PlanError as e:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(e)) from e
    return data, mime


@router.put("/{kind}", status_code=status.HTTP_204_NO_CONTENT)
async def set_picture(kind: Kind, body: PictureIn, auth: CurrentAuth, db: DbSession) -> None:
    """Give an artist or label a picture (JPEG or PNG), replacing any it had."""
    data, mime = uploaded(body.image_base64)
    await store(db, auth[0].id, kind, _key(body.name), data, mime, "upload", replace=True)
    await db.commit()


@router.delete("/{kind}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_picture(kind: Kind, name: Name, auth: CurrentAuth, db: DbSession) -> None:
    await drop(db, auth[0].id, kind, _key(name))
    await db.commit()


async def drop(db: AsyncSession, user_id: int, kind: str, key: str) -> None:
    user_id = await _whose(db, user_id, kind)
    await db.execute(
        delete(Picture).where(
            Picture.user_id == user_id, Picture.kind == kind, Picture.name_key == key
        )
    )


async def store(
    db: AsyncSession,
    user_id: int,
    kind: str,
    key: str,
    data: bytes,
    mime: str,
    source: str,
    *,
    replace: bool,
) -> None:
    data, mime = shrink(data, mime)
    user_id = await _whose(db, user_id, kind)
    values = {"user_id": user_id, "kind": kind, "name_key": key, "mime": mime, "data": data,
              "source": source}  # fmt: skip
    q = insert(Picture).values(values)
    index = ["user_id", "kind", "name_key"]
    if replace:
        q = q.on_conflict_do_update(index_elements=index, set_=values)
    else:
        q = q.on_conflict_do_nothing(index_elements=index)
    await db.execute(q)


# --- finding pictures -------------------------------------------------------------------


class FindRequest(BaseModel):
    names: list[str] | None = Field(
        default=None,
        max_length=MAX_FIND,
        description="Artists or labels to find pictures for; leave out for every one without",
    )


@router.post("/{kind}/find", status_code=status.HTTP_202_ACCEPTED)
async def find_pictures(kind: Kind, body: FindRequest, auth: CurrentAuth, db: DbSession) -> JobOut:
    """Look for pictures as a job; its result counts those found."""
    job = await queue.enqueue(
        db, "find_pictures", {"kind": kind, "names": body.names}, user_id=auth[0].id, max_attempts=1
    )
    await db.commit()
    return JobOut.model_validate(job, from_attributes=True)


async def download(http: httpx.AsyncClient, url: str) -> tuple[bytes, str] | None:
    r = await http.get(url)
    if r.status_code != 200 or len(r.content) > plans.MAX_IMAGE_BYTES:
        return None
    try:
        mime, _, _ = plans.check_image(r.content)
    except plans.PlanError:
        return None
    return r.content, mime


async def _local_artist(db: AsyncSession, artist_id: int) -> tuple[bytes, str] | None:
    folders_ = (
        await db.execute(
            select(Track.library_root_id, Track.folder)
            .join(Album, Album.id == Track.album_id)
            .where(Album.album_artist_id == artist_id, Track.status == "present")
            .distinct()
            .limit(50)
        )
    ).all()
    seen: set[tuple[int, str]] = set()
    for root_id, folder in folders_:
        root = await db.get(LibraryRoot, root_id)
        if root is None:
            continue
        parent = str(PurePosixPath(folder).parent) if "/" in folder else None
        for rel in (folder, parent):
            if rel is None or (root_id, rel) in seen:
                continue
            seen.add((root_id, rel))
            try:
                path = folders.resolve_inside(
                    folders.resolve_inside(folders.music_root(), root.rel_path), rel
                )
                names = await asyncio.to_thread(lambda p=path: [n.name for n in p.iterdir()])
            except (OSError, folders.UnsafePath):
                continue
            for name in names:
                if name.casefold() in LOCAL_NAMES:
                    try:
                        data = await asyncio.to_thread((path / name).read_bytes)
                        mime, _, _ = plans.check_image(data)
                    except (OSError, plans.PlanError):
                        continue
                    return data, mime
    return None


async def _fanart(http: httpx.AsyncClient, path: str, field: str) -> tuple[bytes, str] | None:
    key = get_settings().fanart_api_key
    if not key:
        return None
    r = await http.get(f"{FANART}/{path}", params={"api_key": key})
    if r.status_code != 200:
        return None
    images = sorted(r.json().get(field) or [], key=lambda i: -int(i.get("likes") or 0))
    for img in images[:3]:
        if url := img.get("url"):
            found = await download(http, url)
            if found:
                return found
    return None


async def _deezer_artist(http: httpx.AsyncClient, name: str) -> tuple[bytes, str] | None:
    await deezer_limiter.wait()
    r = await http.get(f"{DEEZER}/search/artist", params={"q": name, "limit": 10})
    if r.status_code != 200:
        return None
    for item in r.json().get("data") or []:
        url = item.get("picture_xl") or ""
        # Deezer's stand-in for "no picture" has an empty image hash: .../artist//1000x1000...
        if norm(item.get("name")) == norm(name) and url and "/artist//" not in url:
            return await download(http, url)
    return None


async def artist_mbid(db: AsyncSession, artist_id: int) -> str | None:
    return await db.scalar(
        select(Track.mb_album_artist_id)
        .join(Album, Album.id == Track.album_id)
        .where(Album.album_artist_id == artist_id, Track.mb_album_artist_id.is_not(None))
        .limit(1)
    )


async def find_artist(
    db: AsyncSession, http: httpx.AsyncClient, artist: Artist
) -> tuple[bytes, str, str] | None:
    if found := await _local_artist(db, artist.id):
        return (*found, "file")
    if (mbid := await artist_mbid(db, artist.id)) and (
        found := await _fanart(http, mbid, "artistthumb")
    ):
        return (*found, "fanart")
    if found := await _deezer_artist(http, artist.name):
        return (*found, "deezer")
    return None


async def _wikidata(http: httpx.AsyncClient, qid: str) -> tuple[bytes, str] | None:
    r = await http.get(f"{WIKIDATA}/{qid}.json")
    if r.status_code != 200:
        return None
    claims = (r.json().get("entities", {}).get(qid) or {}).get("claims", {})
    for prop in ("P154", "P18"):  # logo image, then image
        for claim in claims.get(prop) or []:
            file = claim.get("mainsnak", {}).get("datavalue", {}).get("value")
            if isinstance(file, str) and file:
                # Commons renders SVG logos as PNG at a width.
                return await download(http, f"{COMMONS}/{quote(file)}?width={MAX_SIDE}")
    return None


async def find_label(
    mb: musicbrainz.Client | None, http: httpx.AsyncClient, name: str
) -> tuple[bytes, str, str] | None:
    if mb is None:
        return None
    q = f'label:"{musicbrainz._lucene(name)}"'  # pyright: ignore[reportPrivateUsage]
    labels = (await mb.get("label", query=q, limit=5)).get("labels") or []
    exact = [
        x for x in labels if norm(x.get("name")) == norm(name) and int(x.get("score") or 0) >= 90
    ]
    if not exact:
        return None
    mbid = exact[0]["id"]
    if found := await _fanart(http, f"labels/{mbid}", "musiclabel"):
        return (*found, "fanart")
    data = await mb.get(f"label/{mbid}", inc="url-rels")
    for rel in data.get("relations") or []:
        if rel.get("type") == "wikidata":
            qid = str(rel.get("url", {}).get("resource", "")).rsplit("/", 1)[-1]
            if qid.startswith("Q") and (found := await _wikidata(http, qid)):
                return (*found, "wikidata")
    return None


async def _artists_to_find(db: AsyncSession, names: list[str] | None) -> list[Artist]:
    q = select(Artist).where(Artist.id.in_(select(Album.album_artist_id)))
    if names is not None:
        q = q.where(Artist.name_key.in_([norm(n) for n in names]))
    return [a for a in (await db.execute(q.order_by(Artist.name_key))).scalars()
            if a.name_key not in NOT_ARTISTS]  # fmt: skip


async def find_pictures_job(ctx: JobContext) -> dict[str, Any]:
    """Payload: kind, names (None: every artist or label without a picture)."""
    from app.library.labels import label_names

    kind: Kind = ctx.payload["kind"]
    names: list[str] | None = ctx.payload.get("names")
    user_id = ctx.user_id
    assert user_id is not None
    sm = get_sessionmaker()
    async with sm() as db:
        contact = str(await settings_service.get(db, "musicbrainz.contact") or "")
        mb_on = bool(await settings_service.get(db, "musicbrainz.enabled"))
        if kind == "artist":
            todo: list[tuple[str, Any]] = [
                (a.name_key, a) for a in await _artists_to_find(db, names)
            ]
        else:
            wanted = {norm(n) for n in names} if names is not None else None
            todo = [(norm(n), n) for n in await label_names(db)
                    if wanted is None or norm(n) in wanted]  # fmt: skip
        have = await picture_keys(db, user_id, kind, [k for k, _ in todo])
    todo = [(k, x) for k, x in todo if k not in have]
    found = 0
    note = None
    mb = musicbrainz.Client(contact) if kind == "label" and contact and mb_on else None
    if kind == "label" and mb is None:
        note = "Labels are looked up on MusicBrainz: turn it on and add a contact in Settings."
    http = httpx.AsyncClient(
        transport=musicbrainz.transport_factory(),
        headers={"User-Agent": musicbrainz.user_agent(contact or "no contact given")},
        timeout=musicbrainz.TIMEOUT,
        follow_redirects=True,
    )
    try:
        for i, (key, item) in enumerate(todo):
            await ctx.check_cancelled()
            try:
                async with sm() as db:
                    if kind == "artist":
                        pic = await find_artist(db, http, item)
                    else:
                        pic = await find_label(mb, http, item)
                    if pic:
                        await store(db, user_id, kind, key, pic[0], pic[1], pic[2], replace=False)
                        await db.commit()
                        found += 1
            except (httpx.HTTPError, musicbrainz.MusicBrainzError, ValueError, KeyError):
                pass  # one artist or label failing never stops the rest
            await ctx.progress({"done": i + 1, "total": len(todo), "found": found})
    finally:
        await http.aclose()
        if mb is not None:
            await mb.http.aclose()
    return {"kind": kind, "total": len(todo), "found": found, "note": note}


# --- image search (the user picks a result) ----------------------------------------------

ITUNES = "https://itunes.apple.com/search"
WIKIDATA_API = "https://www.wikidata.org/w/api.php"
# Images are fetched for the user only from these hosts (and their subdomains), so the image
# endpoint can't be pointed anywhere else.
IMAGE_HOSTS = ("dzcdn.net", "mzstatic.com", "wikimedia.org", "fanart.tv", "coverartarchive.org",
               "archive.org")  # fmt: skip


class SearchRequest(BaseModel):
    kind: Literal["album", "artist", "label", "station"]
    query: str = Field(min_length=1, max_length=200)


class ImageResult(BaseModel):
    url: str = Field(
        description="The full image, for GET /api/pictures/remote/image; a station's is used as its "
        "image address instead"
    )
    thumb: str
    title: str
    source: str


def _http(contact: str = "") -> httpx.AsyncClient:
    return httpx.AsyncClient(
        transport=musicbrainz.transport_factory(),
        headers={"User-Agent": musicbrainz.user_agent(contact or "no contact given")},
        timeout=10.0,
    )


async def _search_deezer(http: httpx.AsyncClient, kind: str, q: str) -> list[ImageResult]:
    r = await http.get(f"{DEEZER}/search/{kind}", params={"q": q, "limit": 12})
    out = []
    for item in r.json().get("data") or [] if r.status_code == 200 else []:
        pic = "cover" if kind == "album" else "picture"
        url, thumb = item.get(f"{pic}_xl") or "", item.get(f"{pic}_medium") or ""
        if url and f"/{kind}//" not in url:
            title = item.get("title") or item.get("name") or ""
            if kind == "album":
                title = f"{item.get('artist', {}).get('name', '')} · {title}"
            out.append(ImageResult(url=url, thumb=thumb or url, title=title, source="Deezer"))
    return out


async def _search_itunes(http: httpx.AsyncClient, q: str) -> list[ImageResult]:
    r = await http.get(ITUNES, params={"term": q, "entity": "album", "limit": 12})
    out = []
    for item in r.json().get("results") or [] if r.status_code == 200 else []:
        art = item.get("artworkUrl100") or ""
        if "100x100" in art:
            out.append(
                ImageResult(
                    url=art.replace("100x100", "1200x1200"),
                    thumb=art.replace("100x100", "300x300"),
                    title=f"{item.get('artistName', '')} · {item.get('collectionName', '')}",
                    source="Apple Music",
                )
            )
    return out


async def _search_wikidata(http: httpx.AsyncClient, q: str) -> list[ImageResult]:
    r = await http.get(
        WIKIDATA_API,
        params={
            "action": "wbsearchentities",
            "search": q,
            "language": "en",
            "type": "item",
            "limit": 8,
            "format": "json",
        },
    )
    hits = r.json().get("search") or [] if r.status_code == 200 else []
    if not hits:
        return []
    ids = "|".join(h["id"] for h in hits)
    r = await http.get(
        WIKIDATA_API,
        params={"action": "wbgetentities", "ids": ids, "props": "claims", "format": "json"},
    )
    entities = r.json().get("entities") or {} if r.status_code == 200 else {}
    out = []
    for h in hits:
        claims = (entities.get(h["id"]) or {}).get("claims") or {}
        for prop in ("P154", "P18"):
            for claim in claims.get(prop) or []:
                file = claim.get("mainsnak", {}).get("datavalue", {}).get("value")
                if isinstance(file, str) and file:
                    base = f"{COMMONS}/{quote(file)}"
                    title = h.get("label", "")
                    if h.get("description"):
                        title += f" ({h['description']})"
                    full, thumb = f"{base}?width={MAX_SIDE}", f"{base}?width=300"
                    out.append(ImageResult(url=full, thumb=thumb, title=title, source="Wikidata"))
    return out


async def _search_radio_browser(q: str) -> list[ImageResult]:
    """Logos of the stations with this name. They are on the stations' own sites, so they are not
    fetched through remote_image: the one picked becomes the station's image address."""
    params: dict[str, str | int] = {"name": q, "limit": 30, "hidebroken": "true",
                                    "order": "clickcount", "reverse": "true"}  # fmt: skip
    base = get_settings().radio_browser_url.rstrip("/")
    async with net.client(10.0) as http:
        r = await http.get(f"{base}/json/stations/search", params=params)
        rows = r.json() if r.status_code == 200 else []
    found: dict[str, ImageResult] = {}  # the same logo is often there once per stream
    for row in rows:
        url = str(row.get("favicon") or "").strip()
        if url.startswith(("http://", "https://")) and len(url) <= 2000:
            title = str(row.get("name") or "").strip()
            found.setdefault(
                url, ImageResult(url=url, thumb=url, title=title, source="Radio Browser")
            )
    return list(found.values())


@router.post("/search")
async def search_images(body: SearchRequest, auth: CurrentAuth, db: DbSession) -> list[ImageResult]:
    """Pictures to choose from: album covers from Deezer and Apple Music, artist pictures from
    Deezer, label logos and images from Wikidata, station logos from both Radio Browser and
    Wikidata."""
    contact = str(await settings_service.get(db, "musicbrainz.contact") or "")
    try:
        async with _http(contact) as http:
            if body.kind == "album":
                deezer, itunes = await asyncio.gather(
                    _search_deezer(http, "album", body.query), _search_itunes(http, body.query)
                )
                both = zip_longest(deezer, itunes)
                return [x for pair in both for x in pair if x is not None]
            if body.kind == "artist":
                return await _search_deezer(http, "artist", body.query)
            if body.kind == "station":
                # Either may be down or know nothing of the station: show what the other has.
                both = await asyncio.gather(
                    _search_radio_browser(body.query),
                    _search_wikidata(http, body.query),
                    return_exceptions=True,
                )
                lists = [x for x in both if not isinstance(x, BaseException)]
                if not lists:
                    raise httpx.TransportError("no answer")
                return [x for found in lists for x in found]
            return await _search_wikidata(http, body.query)
    except (httpx.HTTPError, ValueError) as e:
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY, f"The image search is not answering: {type(e).__name__}"
        ) from None


def allowed_image_url(url: str) -> bool:
    try:
        u = httpx.URL(url)
    except (httpx.InvalidURL, TypeError):
        return False
    host = u.host.lower()
    return u.scheme == "https" and any(host == h or host.endswith(f".{h}") for h in IMAGE_HOSTS)


@router.get(
    "/remote/image",
    response_class=Response,
    responses={200: {"content": {"image/jpeg": {}, "image/png": {}}}},
)
async def remote_image(
    url: Annotated[str, Query(max_length=2000)], auth: CurrentAuth, db: DbSession
) -> Response:
    """An image search result, fetched by the server (the browser can't read other sites'
    images). Only from the image search's own hosts."""
    r: httpx.Response | None = None
    async with _http() as http:
        for _ in range(5):  # redirects, each checked against the hosts
            if not allowed_image_url(url):
                raise HTTPException(
                    status.HTTP_422_UNPROCESSABLE_CONTENT, "Not an image search result."
                )
            try:
                r = await http.get(url)
            except httpx.HTTPError as e:
                raise HTTPException(
                    status.HTTP_502_BAD_GATEWAY, "The image could not be fetched."
                ) from e
            if r.is_redirect and r.headers.get("location"):
                url = str(r.url.join(r.headers["location"]))
                continue
            break
    if r is None or r.status_code != 200 or len(r.content) > plans.MAX_IMAGE_BYTES:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "The image could not be fetched.")
    try:
        mime, _, _ = plans.check_image(r.content)
    except plans.PlanError as e:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(e)) from e
    return Response(r.content, media_type=mime, headers={"Cache-Control": "private, max-age=600"})
