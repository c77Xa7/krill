"""Windows filename rules (PROJECT.md 4.3) for the organiser and the writer's moves.

The music lives on NTFS, reached through SMB or WSL mounts, so every name Krill creates must be
valid on Windows even when the container runs Linux.
"""

import re

RESERVED = {"CON", "PRN", "AUX", "NUL"} | {f"{p}{i}" for p in ("COM", "LPT") for i in range(1, 10)}
MAX_COMPONENT = 255
# Characters Windows refuses in names, with readable stand-ins (others are dropped).
_REPLACE = {'"': "'", ":": " -", "/": "-", "\\": "-", "|": "-"}
_DROP = re.compile(r"[<>?*\x00-\x1f]")
_SPACES = re.compile(r"\s+")


def is_reserved(name: str) -> bool:
    """CON, NUL.txt, com1.mp3 ... (the part before the first dot, ignoring case and spaces)."""
    return name.split(".")[0].strip().upper() in RESERVED


def clean_component(value: str, max_len: int = MAX_COMPONENT) -> str:
    """Turn any text (a tag value) into a valid Windows file or folder name, predictably."""
    for bad, good in _REPLACE.items():
        value = value.replace(bad, good)
    value = _DROP.sub("", value)
    value = _SPACES.sub(" ", value).strip().rstrip(". ")
    if not value:
        return "_"
    if is_reserved(value):
        stem, dot, rest = value.partition(".")
        value = f"{stem.rstrip()}_{dot}{rest}"
    if len(value) > max_len:
        value = value[:max_len].rstrip(". ") or "_"
    return value


def problem(rel: str) -> str | None:
    """Why a relative path is not valid on Windows, or None when it is."""
    for part in rel.split("/"):
        if not part:
            return "empty folder name"
        if _DROP.search(part) or any(c in part for c in _REPLACE):
            return f"'{part}' contains characters Windows does not allow"
        if part != part.lstrip() or part.endswith((" ", ".")):
            return f"'{part}' starts or ends with a space or a dot"
        if is_reserved(part):
            return f"'{part}' is a reserved name on Windows"
        if len(part) > MAX_COMPONENT:
            return f"'{part[:20]}…' is longer than {MAX_COMPONENT} characters"
    return None


def valid_name(name: str) -> bool:
    return "/" not in name and problem(name) is None
