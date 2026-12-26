"""M3U and M3U8 playlists (T5.4).

Export writes UTF-8 with `#EXTINF` lines. Paths are either relative to the music folder (the
folder that holds every library folder; save the playlist there) or absolute under a prefix the
user chooses, such as `D:\\Music`, so the file works in a player on another computer.

Import reads relative paths, absolute paths and Windows paths. A path matches a track when the
path, with a mapped prefix removed, ends with the track's path inside its library folder (or
inside the music folder). Unmatched lines are reported, never guessed.
"""

import re
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import PurePosixPath
from urllib.parse import unquote, urlparse

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.library.models import LibraryRoot, Track

MAX_BYTES = 5 * 1024 * 1024


@dataclass
class Entry:
    path: str
    title: str | None = None
    duration: int | None = None


def _windows(prefix: str) -> bool:
    return bool(re.match(r"^[A-Za-z]:[\\/]", prefix)) or prefix.startswith("\\\\")


def export(
    rows: Iterable[tuple[Track, str]],
    *,
    absolute_prefix: str | None = None,
) -> str:
    """rows: (track, its library folder's path inside the music folder)."""
    lines = ["#EXTM3U"]
    for t, root_rel in rows:
        rel = f"{root_rel}/{t.relative_path}" if root_rel else t.relative_path
        if absolute_prefix:
            sep = "\\" if _windows(absolute_prefix) else "/"
            path = absolute_prefix.rstrip("\\/") + sep + rel.replace("/", sep)
        else:
            path = rel
        name = " - ".join(x for x in (t.artist, t.title) if x) or PurePosixPath(rel).stem
        secs = round(t.duration) if t.duration else -1
        lines.append(f"#EXTINF:{secs},{name.replace(chr(10), ' ')}")
        lines.append(path)
    return "\r\n".join(lines) + "\r\n"


def parse(content: str) -> list[Entry]:
    out: list[Entry] = []
    info: tuple[int | None, str | None] = (None, None)
    for raw in content.lstrip("\ufeff").splitlines():
        line = raw.strip()
        if not line:
            continue
        if line.startswith("#EXTINF:"):
            secs, _, title = line[8:].partition(",")
            try:
                info = (int(float(secs)), title.strip() or None)
            except ValueError:
                info = (None, title.strip() or None)
            continue
        if line.startswith("#"):
            continue
        if line.lower().startswith("file:"):
            url = urlparse(line)
            line = unquote(url.path)
            if re.match(r"^/[A-Za-z]:/", line):
                line = line[1:]
        out.append(Entry(path=line, duration=info[0], title=info[1]))
        info = (None, None)
    return out


def _norm(path: str) -> str:
    p = path.replace("\\", "/")
    p = re.sub(r"^[A-Za-z]:/", "", p)
    p = re.sub(r"^//[^/]+/[^/]+/", "", p)  # \\server\share\
    parts = [s for s in p.split("/") if s not in ("", ".")]
    return "/".join(parts).casefold()


class Matcher:
    """Finds tracks for playlist paths: mapped prefixes first, then the longest path suffix."""

    def __init__(self, index: dict[str, int], mappings: list[tuple[str, str]]) -> None:
        self.index = index
        # (normalised prefix, the library folder's path inside the music folder)
        self.mappings = sorted(
            ((_norm(p), r.casefold()) for p, r in mappings), key=lambda m: -len(m[0])
        )

    @classmethod
    async def load(
        cls, db: AsyncSession, mappings: list[tuple[str, int]] | None = None
    ) -> "Matcher":
        roots = {r.id: r.rel_path for r in (await db.execute(select(LibraryRoot))).scalars()}
        index: dict[str, int] = {}
        rows = await db.execute(
            select(Track.id, Track.library_root_id, Track.relative_path).where(
                Track.status == "present"
            )
        )
        for tid, root_id, rel in rows.all():
            root_rel = roots.get(root_id, "")
            full = f"{root_rel}/{rel}" if root_rel else rel
            index.setdefault(full.casefold(), tid)
            index.setdefault(rel.casefold(), tid)
        maps = [(p, roots[r]) for p, r in mappings or [] if r in roots]
        return cls(index, maps)

    def match(self, path: str) -> int | None:
        p = _norm(path)
        for prefix, root_rel in self.mappings:
            if prefix and (p == prefix or p.startswith(prefix + "/")):
                rest = p[len(prefix) :].lstrip("/")
                key = f"{root_rel}/{rest}" if root_rel else rest
                if key in self.index:
                    return self.index[key]
        parts = p.split("/")
        for i in range(len(parts)):
            if (tid := self.index.get("/".join(parts[i:]))) is not None:
                return tid
        return None
