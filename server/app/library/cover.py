"""Cover art changes (T4.5), built as change plans: embed an image in tracks, remove it, and
optionally save it as a folder image such as cover.jpg. Nothing is written here; the plan's
apply job writes through library/writer.py, which keeps the old cover for undo."""

import asyncio
import io
from pathlib import Path, PurePosixPath

from PIL import Image
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app import settings_service
from app.library import folders, grouping, plans, winpath, writer
from app.library.models import Album, ChangePlan, LibraryRoot, Track
from app.library.reader import read_embedded_art

# Formats the writer can embed art in (writer._write_art).
ART_SUFFIXES = {".mp3", ".flac", ".m4a", ".m4b", ".mp4", ".ogg", ".oga", ".opus"}
FOLDER_IMAGE_MIMES = {".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png"}


def existing_folder_image(album: Album, data: bytes) -> str | None:
    """The name of the album's folder image (cover.jpg, say), when a new cover can replace it.

    The album page shows the folder image before embedded art, so a suggested cover that only
    went into the tracks would never show. None when there is none or its type differs."""
    if not album.art_folder_image:
        return None
    name = PurePosixPath(album.art_folder_image).name
    try:
        check_save_as(name, plans.check_image(data)[0])
    except plans.PlanError:
        return None
    return name


def check_save_as(name: str, mime: str) -> None:
    """A folder image name: a plain .jpg or .png file name that matches the image's type."""
    suffix = Path(name).suffix.lower()
    if name != Path(name).name or name.startswith(".") or not winpath.valid_name(name):
        raise plans.PlanError("The folder image name must be a plain file name, like cover.jpg.")
    if suffix not in FOLDER_IMAGE_MIMES:
        raise plans.PlanError("Folder images must be .jpg or .png files.")
    if FOLDER_IMAGE_MIMES[suffix] != mime:
        raise plans.PlanError(f"This image is not a {suffix} image; use a matching name.")


def _over_shown(
    shown: str | None, save_as: str, data: bytes, names: list[str]
) -> tuple[str, bytes]:
    """The folder image to write. A cover.png saved beside a cover.jpg would never show, as the
    first of the cover names wins: then the image that shows is replaced, in its own type."""
    order = [n.casefold() for n in names]
    if shown is None or save_as.casefold() not in order:
        return save_as, data
    if order.index(shown.casefold()) >= order.index(save_as.casefold()):
        return save_as, data
    suffix = Path(shown).suffix.lower()
    if FOLDER_IMAGE_MIMES.get(suffix) is None:
        return save_as, data
    if FOLDER_IMAGE_MIMES[suffix] != plans.check_image(data)[0]:
        out = io.BytesIO()
        with Image.open(io.BytesIO(data)) as im:
            if suffix == ".png":
                im.save(out, "PNG")
            else:
                im.convert("RGB").save(out, "JPEG", quality=95)
        data = out.getvalue()
    return shown, data


async def folder_images(db: AsyncSession, tracks: list[Track]) -> dict[int, bytes]:
    """Each track's album folder image (track id to bytes), for "use the folder image"."""
    album_ids = {t.album_id for t in tracks if t.album_id}
    albums = {
        a.id: a for a in (await db.execute(select(Album).where(Album.id.in_(album_ids)))).scalars()
    }
    cache: dict[tuple[int, str], bytes | None] = {}
    out: dict[int, bytes] = {}
    for t in tracks:
        a = albums.get(t.album_id or 0)
        if a is None or not a.art_folder_image or a.art_root_id is None:
            continue
        key = (a.art_root_id, a.art_folder_image)
        if key not in cache:
            root = await db.get(LibraryRoot, a.art_root_id)
            data = None
            if root is not None:
                try:
                    base = folders.resolve_inside(folders.music_root(), root.rel_path)
                    path = folders.resolve_inside(base, a.art_folder_image)
                    data = await asyncio.to_thread(path.read_bytes)
                    plans.check_image(data)
                except (OSError, folders.UnsafePath, plans.PlanError):
                    data = None
            cache[key] = data
        if (data := cache[key]) is not None:
            out[t.id] = data
    return out


async def build_plan(
    db: AsyncSession,
    user_id: int,
    changes: list[tuple[Track, bytes | None]],
    *,
    save_as: str | None = None,
    source: str = "art",
    title: str = "",
) -> ChangePlan:
    plan = await plans.new_plan(db, user_id, source, title or "Cover art", {"save_as": save_as})
    items = await art_items(db, plan, changes, save_as=save_as)
    if not items:
        raise plans.PlanError("Every file already has this cover, so there is nothing to change.")
    await plans.add_items(db, plan, items)
    return plan


async def art_items(
    db: AsyncSession,
    plan: ChangePlan,
    changes: list[tuple[Track, bytes | None]],
    *,
    save_as: str | None = None,
    note: str | None = None,
) -> list[plans.NewItem]:
    """One `art` item per track whose cover differs, and with `save_as` one `folder_image` item
    per folder whose image differs. Images are stored in the plan once per distinct content."""
    image_ids: dict[str, int] = {}
    items: list[plans.NewItem] = []
    seen_folders: set[tuple[int, str]] = set()
    art_names: list[str] = await settings_service.get(db, "library.folder_art_names")

    async def stored(data: bytes, digest: str) -> int:
        if digest not in image_ids:
            image_ids[digest] = (await plans.add_image(db, plan, data)).id
        return image_ids[digest]

    for t, data in changes:
        if PurePosixPath(t.relative_path).suffix.lower() not in ART_SUFFIXES:
            continue
        digest = writer.art_digest(data)
        image_id = None
        if data is not None and digest is not None:
            image_id = await stored(data, digest)
        try:
            path = await writer.track_path(db, t)
        except writer.WriteError:
            continue
        old = await asyncio.to_thread(read_embedded_art, path)
        old_digest = writer.art_digest(old)
        if old_digest != digest:
            items.append(
                plans.NewItem(
                    t,
                    "art",
                    {
                        "art": {
                            "old": [old_digest] if old_digest else None,
                            "new": [digest] if digest else None,
                        }
                    },
                    image_id=image_id,
                    note=note,
                )
            )
        folder_key = (t.library_root_id, t.folder)
        if save_as and data is not None and folder_key not in seen_folders:
            seen_folders.add(folder_key)
            shown = await asyncio.to_thread(grouping.image_in, path.parent, art_names)
            name, image = await asyncio.to_thread(_over_shown, shown, save_as, data, art_names)
            target = path.parent / name
            cur = await asyncio.to_thread(target.read_bytes) if target.is_file() else None
            new_digest = writer.art_digest(image)
            if cur != image and new_digest is not None:
                cur_digest = writer.art_digest(cur)
                items.append(
                    plans.NewItem(
                        t,
                        "folder_image",
                        {
                            name: {
                                "old": [cur_digest] if cur_digest else None,
                                "new": [new_digest],
                            }
                        },
                        image_id=await stored(image, new_digest),
                        note=note,
                    )
                )
    return items
