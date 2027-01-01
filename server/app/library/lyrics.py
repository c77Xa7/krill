"""Lyrics (T6.7): a sidecar `.lrc` next to the file first, then embedded lyrics (ID3 SYLT, then
USLT / Vorbis LYRICS / MP4 ©lyr, which the scan stores as the `lyrics` tag). Text with LRC time
tags is synced; anything else is plain. Last, when the owner turned it on, LRCLIB (library/
online.py). Read only: nothing here writes files."""

import asyncio
import contextlib
import re
from dataclasses import dataclass
from pathlib import Path

from mutagen.id3 import ID3, ID3NoHeaderError
from sqlalchemy.ext.asyncio import AsyncSession

from app.library import online, writer
from app.library.models import Track

MAX_LRC_BYTES = 512 * 1024
_TIME = re.compile(r"\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]")
_OFFSET = re.compile(r"^\[offset:\s*([+-]?\d+)\]", re.IGNORECASE)
_META = re.compile(r"^\[[a-z]+:.*\]$", re.IGNORECASE)
_WORD = re.compile(r"<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>")


@dataclass
class Line:
    time_ms: int
    text: str


@dataclass
class Lyrics:
    synced: list[Line] | None
    plain: str | None
    source: str  # sidecar | embedded | online


def _ms(m: re.Match[str]) -> int:
    frac = m.group(3) or "0"
    frac_ms = int(frac.ljust(3, "0")[:3]) if len(frac) <= 3 else 0
    return (int(m.group(1)) * 60 + int(m.group(2))) * 1000 + frac_ms


def parse_lrc(text: str) -> list[Line] | None:
    """Timed lines in order, or None when the text has no time tags."""
    offset = 0
    out: list[Line] = []
    for raw in text.lstrip("﻿").splitlines():
        line = raw.strip()
        if m := _OFFSET.match(line):
            offset = int(m.group(1))
            continue
        times = []
        while m := _TIME.match(line):
            times.append(_ms(m))
            line = line[m.end() :]
        if not times:
            continue
        words = _WORD.sub("", line).strip()
        out += [Line(max(0, t - offset), words) for t in times]
    if not out:
        return None
    return sorted(out, key=lambda x: x.time_ms)


def plain_text(text: str) -> str:
    lines = [ln for ln in text.lstrip("﻿").splitlines() if not _META.match(ln.strip())]
    return "\n".join(lines).strip()


def _from_text(text: str, source: str) -> Lyrics | None:
    if not text.strip():
        return None
    synced = parse_lrc(text)
    if synced is not None:
        return Lyrics(synced=synced, plain="\n".join(x.text for x in synced), source=source)
    return Lyrics(synced=None, plain=plain_text(text), source=source)


def _sidecar(path: Path) -> str | None:
    try:
        for p in path.parent.iterdir():
            if p.suffix.lower() == ".lrc" and p.stem.casefold() == path.stem.casefold():
                if p.stat().st_size > MAX_LRC_BYTES:
                    return None
                data = p.read_bytes()
                try:
                    return data.decode("utf-8-sig")
                except UnicodeDecodeError:
                    return data.decode("cp1252", errors="replace")
    except OSError:
        return None
    return None


def _sylt(path: Path) -> list[Line] | None:
    try:
        tags = ID3(path)
    except (ID3NoHeaderError, OSError, ValueError):
        return None
    for frame in tags.getall("SYLT"):
        if frame.format != 2 or not frame.text:  # 2: milliseconds
            continue
        return [Line(int(t), str(s).strip()) for s, t in sorted(frame.text, key=lambda x: x[1])]
    return None


def _read(path: Path, fmt: str) -> tuple[str | None, list[Line] | None]:
    side = _sidecar(path)
    sylt = _sylt(path) if fmt == "mp3" and side is None else None
    return side, sylt


async def get(db: AsyncSession, track: Track) -> Lyrics | None:
    embedded = (track.tags or {}).get("lyrics")
    path = None
    with contextlib.suppress(writer.WriteError):  # a removed library folder: embedded only
        path = await writer.track_path(db, track)
    side, sylt = await asyncio.to_thread(_read, path, track.format) if path else (None, None)
    if side and (found := _from_text(side, "sidecar")):
        return found
    if sylt:
        return Lyrics(synced=sylt, plain="\n".join(x.text for x in sylt), source="embedded")
    if embedded and (found := _from_text("\n".join(embedded), "embedded")):
        return found
    return _from_text(await online.lyrics(db, track) or "", "online")
