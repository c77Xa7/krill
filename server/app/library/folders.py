"""Opaque folder IDs and safe path resolution (CLAUDE.md rule 3: clients never send paths).

Folders that are not in the index yet (when picking a library root) are identified by a
signed token: the relative path plus an HMAC with the app secret. Clients can only echo
tokens the server gave them; a forged or edited token is rejected.
"""

import base64
import hashlib
import hmac
import os
import stat
from pathlib import Path, PurePosixPath

from app.config import get_settings

# Folders that are never music: Windows system folders and common NAS/OS clutter.
SYSTEM_NAMES = {
    "$recycle.bin",
    "system volume information",
    "@eadir",
    "#recycle",
    "lost+found",
    "desktop.ini",
    "thumbs.db",
}


class InvalidFolderId(ValueError):
    pass


class UnsafePath(ValueError):
    pass


def _mac(kind: str, rel: str) -> str:
    key = get_settings().app_secret_key.encode()
    digest = hmac.new(key, f"{kind}:{rel}".encode(), hashlib.sha256).digest()[:16]
    return base64.urlsafe_b64encode(digest).decode().rstrip("=")


def sign(rel: str, kind: str = "mount") -> str:
    body = base64.urlsafe_b64encode(rel.encode()).decode().rstrip("=")
    return f"{body}.{_mac(kind, rel)}"


def verify(token: str, kind: str = "mount") -> str:
    try:
        body, mac = token.split(".", 1)
        rel = base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)).decode()
    except (ValueError, UnicodeDecodeError) as e:
        raise InvalidFolderId("Unknown folder") from e
    if not hmac.compare_digest(mac, _mac(kind, rel)):
        raise InvalidFolderId("Unknown folder")
    return rel


def normalise_rel(rel: str) -> str:
    """'' for the base folder, else a clean POSIX relative path. Rejects anything escaping."""
    p = PurePosixPath(rel.replace("\\", "/"))
    if p.is_absolute() or ".." in p.parts:
        raise UnsafePath("Path must stay inside the music folder")
    s = p.as_posix()
    return "" if s == "." else s


def resolve_inside(base: Path, rel: str) -> Path:
    """Join and resolve symlinks, then check the result is still inside base."""
    rel = normalise_rel(rel)
    base_resolved = base.resolve()
    target = (base_resolved / rel).resolve() if rel else base_resolved
    if target != base_resolved and not target.is_relative_to(base_resolved):
        raise UnsafePath("Path leaves the music folder")
    return target


def is_hidden_or_system(entry: os.DirEntry[str]) -> bool:
    name = entry.name
    if name.startswith(".") or name.casefold() in SYSTEM_NAMES:
        return True
    try:
        attrs = entry.stat(follow_symlinks=False).st_file_attributes  # type: ignore[attr-defined]
    except (AttributeError, OSError):
        return False  # not Windows, or no attributes
    return bool(attrs & (stat.FILE_ATTRIBUTE_HIDDEN | stat.FILE_ATTRIBUTE_SYSTEM))


def music_root() -> Path:
    return get_settings().music_root


def list_subfolders(rel: str) -> list[str]:
    """Names of visible sub-folders of a mount folder, sorted case-insensitively."""
    folder = resolve_inside(music_root(), rel)
    names: list[str] = []
    with os.scandir(folder) as it:
        for entry in it:
            if entry.is_dir(follow_symlinks=True) and not is_hidden_or_system(entry):
                names.append(entry.name)
    return sorted(names, key=str.casefold)


def child_rel(parent: str, name: str) -> str:
    return f"{parent}/{name}" if parent else name


def overlaps(a: str, b: str) -> bool:
    """True if either folder contains the other. Case-insensitive: Windows-backed mounts."""
    a, b = a.casefold(), b.casefold()
    if a == b or a == "" or b == "":
        return True
    return a.startswith(b + "/") or b.startswith(a + "/")
