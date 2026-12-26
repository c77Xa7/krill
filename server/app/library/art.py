"""Cover art, read only (T1.8): embedded pictures and folder images, served as cached JPEG
thumbnails by album or track ID. Album art prefers a folder image (see grouping)."""

import asyncio
import hashlib
import io
from pathlib import Path
from uuid import uuid4

from PIL import Image, UnidentifiedImageError
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.library import folders
from app.library.models import Album, LibraryRoot, Track
from app.library.reader import read_embedded_art

SIZES = (96, 256, 512)
MAX_SOURCE_BYTES = 50 * 1024 * 1024

PLACEHOLDER_SVG = (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">'
    '<rect width="64" height="64" fill="#1f1f1f"/>'
    '<circle cx="32" cy="32" r="18" fill="none" stroke="#5c5c5c" stroke-width="3"/>'
    '<circle cx="32" cy="32" r="4" fill="#5c5c5c"/></svg>'
)


def cache_dir() -> Path:
    # shortcut: stale thumbnails (old mtimes, removed albums) are never pruned; add a cleanup
    # job when the cache size starts to matter.
    return get_settings().data_dir / "cache" / "art"


async def _root_path(db: AsyncSession, root_id: int | None) -> Path | None:
    root = await db.get(LibraryRoot, root_id) if root_id is not None else None
    if root is None:
        return None
    try:
        return folders.resolve_inside(folders.music_root(), root.rel_path)
    except folders.UnsafePath:
        return None


async def _track_source(db: AsyncSession, track: Track) -> tuple[str, Path] | None:
    base = await _root_path(db, track.library_root_id)
    if base is None or not track.has_embedded_art or track.status != "present":
        return None
    try:
        path = folders.resolve_inside(base, track.relative_path)
    except folders.UnsafePath:
        return None
    return f"t{track.id}-{track.mtime:.0f}", path


async def _album_source(db: AsyncSession, album: Album) -> tuple[str, Path, bool] | None:
    """(cache key, file, is an embedded-art audio file) for the album's art source."""
    if album.art_folder_image:
        base = await _root_path(db, album.art_root_id)
        if base is not None:
            try:
                path = folders.resolve_inside(base, album.art_folder_image)
                mtime = path.stat().st_mtime
            except (folders.UnsafePath, OSError):
                pass
            else:
                digest = hashlib.sha1(album.art_folder_image.encode()).hexdigest()[:12]  # noqa: S324
                return f"f{album.art_root_id}-{digest}-{mtime:.0f}", path, False
    if album.art_track_id is not None:
        track = await db.get(Track, album.art_track_id)
        if track is not None and (src := await _track_source(db, track)):
            return src[0], src[1], True
    return None


def _render(path: Path, embedded: bool, size: int, out: Path) -> bytes | None:
    """Thumbnail into the cache; None when the source is not a usable image."""
    if embedded:
        data = read_embedded_art(path)
    else:
        try:
            if path.stat().st_size > MAX_SOURCE_BYTES:
                return None
            data = path.read_bytes()
        except OSError:
            return None
    if not data:
        return None
    try:
        with Image.open(io.BytesIO(data)) as img:
            img.draft("RGB", (size, size))  # fast JPEG downscale on decode
            thumb = img.convert("RGB")
            thumb.thumbnail((size, size), Image.Resampling.LANCZOS)
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError):
        return None
    buf = io.BytesIO()
    thumb.save(buf, "JPEG", quality=85, optimize=True)
    jpeg = buf.getvalue()
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_suffix(f".{uuid4().hex}.tmp")  # two requests may write the same picture
    tmp.write_bytes(jpeg)
    tmp.replace(out)  # cache only; atomic so readers never see half a file
    return jpeg


async def thumbnail(
    db: AsyncSession, *, album_id: int | None = None, track_id: int | None = None, size: int
) -> tuple[str, bytes] | None:
    """(etag, JPEG bytes) for the album's or track's art, or None for the placeholder.

    A track without its own embedded art falls back to its album's art.
    """
    source: tuple[str, Path, bool] | None = None
    if track_id is not None:
        track = await db.get(Track, track_id)
        if track is None:
            return None
        if src := await _track_source(db, track):
            source = (src[0], src[1], True)
        elif track.album_id is not None:
            album_id = track.album_id
    if source is None and album_id is not None:
        album = await db.get(Album, album_id)
        source = await _album_source(db, album) if album is not None else None
    if source is None:
        return None
    key, path, embedded = source
    etag = f"{key}-{size}"
    cached = cache_dir() / f"{etag}.jpg"
    if cached.exists():
        return etag, await asyncio.to_thread(cached.read_bytes)
    data = await asyncio.to_thread(_render, path, embedded, size, cached)
    return (etag, data) if data else None
