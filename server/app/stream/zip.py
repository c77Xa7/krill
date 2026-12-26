"""Original files as one ZIP (decision 142): albums, playlists, or any set of tracks.

`POST /api/zip` picks the files by ID (never by path) and answers with a link that works for an
hour without the sign-in, because a browser's or Android's own downloader cannot send it. The
random token in the link is the credential. The ZIP is made while it is sent, uncompressed (audio
does not shrink), so nothing is written to disk.
"""

import asyncio
import io
import secrets
import time
import zipfile
from collections.abc import AsyncIterable, AsyncIterator, Generator, Sequence
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import Annotated
from urllib.parse import quote

from fastapi import APIRouter, HTTPException, status
from fastapi import Path as PathParam
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from starlette.concurrency import iterate_in_threadpool

from app.auth.deps import CurrentAuth, DbSession
from app.library import plans, writer
from app.library.batch import Target, resolve_target
from app.library.models import Track
from app.library.winpath import clean_component
from app.transcode.policy import FORMATS
from app.transcode.policy import Target as Transcode

router = APIRouter(prefix="/api/zip", tags=["stream"])

TTL = 3600
MAX_TRACKS = 5000
CHUNK = 1024 * 1024


@dataclass(frozen=True)
class _Ticket:
    name: str
    files: list[tuple[Path, str]]
    expires: float


# shortcut: kept in this process, so a restart ends the links (ask again); move to Postgres if the
# api ever runs more than one process.
_tickets: dict[str, _Ticket] = {}


class ZipRequest(BaseModel):
    target: Target
    name: str = Field(min_length=1, max_length=200, description="Name of the file, without .zip")


class ZipLink(BaseModel):
    url: str = Field(description="Relative link, valid for an hour; no sign-in needed")
    name: str
    tracks: int
    bytes: int = Field(description="Size of the audio files, near enough the size of the ZIP")


def names(
    tracks: list[Track], numbered: bool, transcoded: Sequence[Transcode | None] = ()
) -> list[str]:
    """Each track's name in the ZIP: "Artist - Album/01 Song.flac", with a folder per disc when the
    album has several, or for a playlist or picked tracks "01 Song.flac" in their own order.
    `transcoded` says what each track was transcoded to, if it was (share links)."""
    discs: dict[int | None, set[int]] = {}
    for t in tracks:
        discs.setdefault(t.album_id, set()).add(t.disc_no or 1)
    width = max(2, len(str(len(tracks))))
    out: list[str] = []
    seen: set[str] = set()
    for i, t in enumerate(tracks, 1):
        path = PurePosixPath(t.relative_path)
        if transcoded and (target := transcoded[i - 1]):
            path = path.with_suffix("." + FORMATS[target.format][0])
        file = clean_component(path.name)
        if numbered:
            folder = ""
            file = f"{i:0{width}d} {file}"
        else:
            title = " - ".join(x for x in (t.album_artist or t.artist, t.album) if x)
            folder = clean_component(title or "Unknown album", 150) + "/"
            if len(discs[t.album_id]) > 1:
                folder += f"Disc {t.disc_no or 1}/"
        name, n = folder + file, 1
        while name.lower() in seen:  # two files of one name from different folders
            n += 1
            p = PurePosixPath(file)
            name = f"{folder}{p.stem} ({n}){p.suffix}"
        seen.add(name.lower())
        out.append(name)
    return out


class _Pipe(io.RawIOBase):
    """Collects what zipfile writes until it is sent. It cannot seek, so zipfile streams."""

    def __init__(self) -> None:
        self.data = bytearray()

    def writable(self) -> bool:
        return True

    def write(self, b: bytes) -> int:  # type: ignore[override]
        self.data += b
        return len(b)

    def take(self) -> bytes:
        out = bytes(self.data)
        self.data.clear()
        return out


def _add(z: zipfile.ZipFile, pipe: _Pipe, path: Path, name: str) -> Generator[bytes]:
    info = zipfile.ZipInfo.from_file(path, name, strict_timestamps=False)
    with path.open("rb") as src, z.open(info, "w", force_zip64=True) as dst:
        while chunk := src.read(CHUNK):
            dst.write(chunk)
            yield pipe.take()


async def _stream(files: AsyncIterable[tuple[Path, str]]) -> AsyncIterator[bytes]:
    """Each file is asked for only when its turn comes, so one still being made (a transcode) is
    waited for while the rest of the ZIP is already on its way."""
    pipe = _Pipe()
    with zipfile.ZipFile(pipe, "w", zipfile.ZIP_STORED) as z:
        async for path, name in files:
            with closing(_add(z, pipe, path, name)) as chunks:
                async for chunk in iterate_in_threadpool(chunks):
                    yield chunk
    yield pipe.take()


def response(
    name: str, files: AsyncIterable[tuple[Path, str]], headers: dict[str, str] | None = None
) -> StreamingResponse:
    """The files, each with its name in the ZIP, as a download called `name`."""
    return StreamingResponse(
        _stream(files),
        media_type="application/zip",
        headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{quote(name)}",
            "Cache-Control": "no-store",
            **(headers or {}),
        },
    )


@router.post("")
async def make_zip(body: ZipRequest, auth: CurrentAuth, db: DbSession) -> ZipLink:
    """A link to download the original files of some tracks or albums as one ZIP."""
    try:
        tracks = await resolve_target(db, auth[0].id, body.target)
        if not tracks:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "There are no tracks to download.")
        if len(tracks) > MAX_TRACKS:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                f"That is {len(tracks):,} tracks. One ZIP holds at most {MAX_TRACKS:,}.",
            )
        paths = [await writer.track_path(db, t) for t in tracks]
    except (plans.PlanError, writer.WriteError) as e:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(e)) from None
    missing = await asyncio.to_thread(lambda: sum(not p.is_file() for p in paths))
    if missing:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND,
            f"{missing} of {len(tracks)} files are not available. Scan the library and try again.",
        )
    now = time.monotonic()
    for old in [k for k, v in _tickets.items() if v.expires < now]:
        del _tickets[old]
    token = secrets.token_urlsafe(24)
    name = clean_component(body.name, 150) + ".zip"
    files = list(zip(paths, names(tracks, body.target.track_ids is not None), strict=True))
    _tickets[token] = _Ticket(name, files, now + TTL)
    return ZipLink(
        url=f"/api/zip/{token}",
        name=name,
        tracks=len(tracks),
        bytes=sum(t.file_size or 0 for t in tracks),
    )


@router.get(
    "/{token}",
    response_class=StreamingResponse,
    responses={200: {"content": {"application/zip": {}}}},
)
async def get_zip(token: Annotated[str, PathParam(max_length=64)]) -> StreamingResponse:
    """The ZIP behind a link from POST /api/zip."""
    ticket = _tickets.get(token)
    if ticket is None or ticket.expires < time.monotonic():
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, "This download link has expired. Start it again in Krill."
        )

    async def files() -> AsyncIterator[tuple[Path, str]]:
        for file in ticket.files:
            yield file

    return response(ticket.name, files())
