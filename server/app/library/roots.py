"""Library roots: folders under the music mount that Krill indexes (T1.1)."""

import os

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.library import folders
from app.library.grouping import prune_orphans
from app.library.models import LibraryRoot


class RootError(ValueError):
    """A root request that cannot be accepted; the message is shown to the user."""


async def list_roots(db: AsyncSession) -> list[LibraryRoot]:
    return list((await db.execute(select(LibraryRoot).order_by(LibraryRoot.id))).scalars())


def _check_readable(rel: str) -> None:
    try:
        path = folders.resolve_inside(folders.music_root(), rel)
    except folders.UnsafePath as e:
        raise RootError(str(e)) from e
    if not path.is_dir():
        raise RootError("That folder no longer exists.")
    try:
        with os.scandir(path) as it:
            next(it, None)
    except OSError as e:
        raise RootError(f"Krill cannot read that folder ({e.strerror or e}).") from e


async def add_root(db: AsyncSession, folder_id: str, name: str | None) -> LibraryRoot:
    try:
        rel = folders.normalise_rel(folders.verify(folder_id))
    except (folders.InvalidFolderId, folders.UnsafePath) as e:
        raise RootError("Unknown folder. Pick it again from the folder list.") from e
    _check_readable(rel)
    for other in await list_roots(db):
        if folders.overlaps(rel, other.rel_path):
            raise RootError(
                f"That folder overlaps the library root “{other.name}”. "
                "Roots cannot contain each other."
            )
    label = (name or "").strip() or (rel.rsplit("/", 1)[-1] if rel else "Music")
    root = LibraryRoot(name=label[:128], rel_path=rel)
    db.add(root)
    await db.flush()
    return root


async def rename_root(db: AsyncSession, root_id: int, name: str) -> LibraryRoot | None:
    root = await db.get(LibraryRoot, root_id)
    if root is None:
        return None
    label = name.strip()
    if not label:
        raise RootError("Enter a name.")
    root.name = label[:128]
    return root


async def remove_root(db: AsyncSession, root_id: int) -> bool:
    """Forget a root and its tracks. Only the index changes; no file is touched."""
    root = await db.get(LibraryRoot, root_id)
    if root is None:
        return False
    await db.delete(root)  # tracks cascade in the database
    await db.flush()
    await prune_orphans(db)
    return True
