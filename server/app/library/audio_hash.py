"""Hash of the audio stream only, so a track keeps its identity through tag edits (T1.4).

Method: ffmpeg demuxes the first audio stream and copies its packets, unchanged, into
ffmpeg's MD5 muxer (`-map 0:a:0 -c copy -f md5`). Tags live outside the audio packets in
every supported container (ID3/APE blocks, FLAC metadata blocks, MP4 `udta`/`ilst` atoms,
Ogg comment headers, which ffmpeg treats as extradata), so tag edits and embedded art
never change the hash, while any change to the encoded audio does. No decoding happens,
so it is fast; the cost is reading the whole file, which is why it runs as a background job.
"""

import asyncio
import hashlib
import re
import shutil
from pathlib import Path

PREFIX = "md5:"


class HashError(Exception):
    pass


async def audio_hash(path: Path) -> str:
    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg is None:
        raise HashError("ffmpeg not found")
    proc = await asyncio.create_subprocess_exec(
        ffmpeg,
        "-nostdin",
        "-v",
        "error",
        "-i",
        str(path),
        "-map",
        "0:a:0",
        "-c",
        "copy",
        "-f",
        "md5",
        "-",
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    out, err = await proc.communicate()
    m = re.search(rb"MD5=([0-9a-f]{32})", out)
    if proc.returncode != 0 or m is None:
        raise HashError(err.decode("utf-8", "replace").strip()[:500] or "ffmpeg failed")
    return PREFIX + m.group(1).decode()


async def _packets(path: Path) -> list[tuple[str, str]]:
    """(size, md5) of each audio packet, from ffmpeg's framemd5 muxer."""
    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg is None:
        raise HashError("ffmpeg not found")
    proc = await asyncio.create_subprocess_exec(
        ffmpeg, "-nostdin", "-v", "error", "-i", str(path), "-map", "0:a:0", "-c", "copy",
        "-f", "framemd5", "-",
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
    )  # fmt: skip
    out, err = await proc.communicate()
    if proc.returncode != 0:
        raise HashError(err.decode("utf-8", "replace").strip()[:500] or "ffmpeg failed")
    rows = [line.split(",") for line in out.decode().splitlines() if not line.startswith("#")]
    return [(r[4].strip(), r[5].strip()) for r in rows if len(r) >= 6]


async def packet_difference(before: Path, after: Path) -> str:
    """Where two files' audio packets differ, in words, to explain a refused write."""
    a, b = await asyncio.gather(_packets(before), _packets(after))
    first = next((i for i, (x, y) in enumerate(zip(a, b, strict=False)) if x != y), None)
    if first is None and len(a) == len(b):
        return "the packets match"
    where = f"first at packet {first + 1}" if first is not None else "only in length"
    if first is not None and first < len(a) and first < len(b):
        where += f" ({a[first][0]} bytes before, {b[first][0]} after)"
    return f"{len(a)} packets before and {len(b)} after, {where}"


def mp3_body_digest(path: Path) -> str:
    """SHA-256 of an MP3's bytes between its leading ID3v2 tag(s) and a trailing ID3v1 tag.

    ffmpeg can count tag bytes as audio: a cut-short last frame swallows the ID3v1 tag, and some
    files' ID3v2 tag is read as the first packet. A tag write then changes the packet hash
    while every byte outside the tags stays the same, which this shows.
    """
    with path.open("rb") as f:
        size = f.seek(0, 2)
        start = 0
        while True:
            f.seek(start)
            head = f.read(10)
            if len(head) < 10 or head[:3] != b"ID3":
                break
            length = 0
            for b in head[6:10]:
                length = (length << 7) | (b & 0x7F)
            start += 10 + length + (10 if head[5] & 0x10 else 0)  # footer flag
        end = size
        if size - start >= 128:
            f.seek(size - 128)
            if f.read(3) == b"TAG":
                end = size - 128
        f.seek(start)
        digest = hashlib.sha256()
        left = max(end - start, 0)
        while left:
            chunk = f.read(min(left, 1 << 20))
            if not chunk:
                break
            digest.update(chunk)
            left -= len(chunk)
    return digest.hexdigest()
