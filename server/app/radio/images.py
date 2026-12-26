"""Station images. Krill stores its own (from a STATIC backup), one file per station in
`<data_dir>/radio-images/<station id>.<jpg|png>`: paths are built from the database ID only. Of a
station with only an image address, it keeps a JPEG or PNG copy in the cache, for Android Auto,
which shows no icons (.ico) and loads nothing from the web itself."""

import asyncio
import io
from collections.abc import Callable
from hashlib import sha256
from pathlib import Path
from uuid import uuid4

import httpx
from PIL import Image, UnidentifiedImageError

from app.config import get_settings
from app.library.plans import MAX_IMAGE_BYTES, PlanError, check_image
from app.radio import net

EXTS = {"image/jpeg": "jpg", "image/png": "png"}


def _dir() -> Path:
    return get_settings().data_dir / "radio-images"


def find(station_id: int) -> Path | None:
    for ext in EXTS.values():
        if (p := _dir() / f"{station_id}.{ext}").is_file():
            return p
    return None


def save(station_id: int, data: bytes) -> None:
    """Store a JPEG or PNG for the station, replacing any earlier one. Raises PlanError when the
    data is not a usable image (the same checks as cover art uploads). Other kinds (STATIC saves
    some station logos as WebP) are converted to PNG first."""
    _write(_dir(), str(station_id), data, lambda: remove(station_id))


def _write(folder: Path, name: str, data: bytes, before: Callable[[], None] = lambda: None) -> Path:
    try:
        mime, _, _ = check_image(data)
    except PlanError:
        data = _to_png(data)
        mime, _, _ = check_image(data)
    folder.mkdir(parents=True, exist_ok=True)
    out = folder / f"{name}.{EXTS[mime]}"
    tmp = out.with_suffix(f".{uuid4().hex}.tmp")  # two requests may write the same picture
    tmp.write_bytes(data)
    before()
    return tmp.replace(out)


async def fetched(url: str) -> Path | None:
    """The image at a station's image address as a JPEG or PNG file, fetched once; None when there
    is no usable image there (an SVG is not one).

    shortcut: a copy is never fetched again, so a logo changed at the same address stays old; give
    it an age limit when that matters."""
    folder = get_settings().data_dir / "cache" / "radio"
    name = sha256(url.encode()).hexdigest()
    for ext in EXTS.values():
        if (p := folder / f"{name}.{ext}").is_file():
            return p
    try:
        async with asyncio.timeout(20), net.client() as http:
            r = await net.open_checked(http, url)
            try:
                data = b""
                async for chunk in r.aiter_bytes():
                    data += chunk
                    if len(data) > MAX_IMAGE_BYTES:
                        return None
            finally:
                await r.aclose()
        if r.status_code != 200:
            return None
        return await asyncio.to_thread(_write, folder, name, data)
    except (net.BlockedUrl, httpx.HTTPError, httpx.InvalidURL, PlanError, TimeoutError):
        return None


def remove(station_id: int) -> None:
    for ext in EXTS.values():
        (_dir() / f"{station_id}.{ext}").unlink(missing_ok=True)


def _to_png(data: bytes) -> bytes:
    """A WebP, GIF, icon, BMP or AVIF as PNG; anything else is returned unchanged for check_image to
    refuse."""
    try:
        with Image.open(io.BytesIO(data)) as im:
            if im.format not in ("WEBP", "GIF", "ICO", "BMP", "AVIF") or max(im.size) > 5000:
                return data
            out = io.BytesIO()
            im.convert("RGBA").save(out, "PNG")
            return out.getvalue()
    except (UnidentifiedImageError, OSError, SyntaxError, Image.DecompressionBombError):
        return data
