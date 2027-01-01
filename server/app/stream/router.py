"""Streaming (T6.1): signed, expiring URLs with HTTP range requests.

A stream is the original file unless transcoding is on and the client's own policy asks for it
(T9.1, app/transcode/). The transcode target is part of the signed URL, and every response
says what it carries (X-Krill-Transcoded, X-Krill-Format, X-Krill-Bitrate) so clients can
show the source badge; the JSON from POST /api/tracks/{id}/stream carries the label.
"""

import re
from datetime import UTC, datetime
from pathlib import Path, PurePosixPath
from typing import Annotated, Any, Literal

from fastapi import APIRouter, HTTPException, Query, status
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import CurrentAuth, DbSession
from app.library import loudness, writer
from app.library.models import Track
from app.models import User
from app.stream import cast, signing
from app.transcode import service as transcode
from app.transcode.policy import FORMATS, Format, Policy, Target, is_lossless, resolve

router = APIRouter(tags=["stream"])

MEDIA_TYPES = {
    "mp3": "audio/mpeg",
    "flac": "audio/flac",
    "m4a": "audio/mp4",
    "m4b": "audio/mp4",
    "mp4": "audio/mp4",
    "aac": "audio/aac",
    "ogg": "audio/ogg",
    "oga": "audio/ogg",
    "opus": "audio/ogg",
    "wav": "audio/wav",
    "aif": "audio/aiff",
    "aiff": "audio/aiff",
    "wv": "audio/wavpack",
    "ape": "audio/x-ape",
    "wma": "audio/x-ms-wma",
}


class ClientPrefs(BaseModel):
    """A client's own transcode settings; each device keeps its own (T9.1)."""

    policy: Policy = "never"
    # Unset: the server's default format and bitrate.
    format: Format | None = None
    bitrate: Literal[96, 128, 160, 192, 256, 320] | None = None
    # The client is on mobile data (used by the "mobile" policy).
    metered: bool = False


class SourceInfo(BaseModel):
    transcoded: bool
    label: str
    format: str
    codec: str | None
    bitrate: int | None
    sample_rate: int | None
    bit_depth: int | None


class ReplayGain(BaseModel):
    track_gain: float | None
    track_peak: float | None
    album_gain: float | None
    album_peak: float | None


class StreamInfo(BaseModel):
    url: str
    expires_at: datetime
    duration: float | None
    source: SourceInfo
    replaygain: ReplayGain
    content_type: str = Field(description="Media type of the stream (Chromecast needs it)")
    cast_url: str = Field(
        description="The same stream for a Chromecast, which cannot send a sign-in: under the "
        "public path /s/, and absolute when Krill has a public address (decision 141)"
    )
    art_url: str = Field(
        description="The track's cover (512 px, or a placeholder) for a Chromecast, signed and "
        "addressed like cast_url"
    )


def _format_name(t: Track) -> str:
    return (t.codec if t.format in ("m4a", "mp4") and t.codec == "alac" else t.format).upper()


def source_label(t: Track) -> str:
    fmt = _format_name(t)
    lossless = is_lossless(t.format, t.codec)
    detail = ""
    if lossless and t.bit_depth and t.sample_rate:
        khz = t.sample_rate / 1000
        detail = f" {t.bit_depth}/{khz:g}"
    elif t.bitrate:
        detail = f" {round(t.bitrate / 1000)} kbps" if t.bitrate > 1000 else f" {t.bitrate} kbps"
    return f"Original · {fmt}{detail}"


def transcoded_label(t: Track, target: Target) -> str:
    return f"Transcoded · {_format_name(t)} → {FORMATS[target.format][2]} {target.kbps} kbps"


def source_info(t: Track, target: Target | None) -> SourceInfo:
    if target is None:
        return SourceInfo(
            transcoded=False,
            label=source_label(t),
            format=t.format,
            codec=t.codec,
            bitrate=t.bitrate,
            sample_rate=t.sample_rate,
            bit_depth=t.bit_depth,
        )
    return SourceInfo(
        transcoded=True,
        label=transcoded_label(t, target),
        format=FORMATS[target.format][0],
        codec=target.format,
        bitrate=target.kbps * 1000,
        sample_rate=48000 if target.format == "opus" else t.sample_rate,
        bit_depth=None,
    )


def source_headers(t: Track, target: Target | None) -> dict[str, str]:
    """What a stream or download response carries, for the source badge (PROJECT.md 6.11)."""
    if target is None:
        kbps = str(round(t.bitrate / 1000)) if t.bitrate else ""
        return {"X-Krill-Transcoded": "0", "X-Krill-Format": t.format, "X-Krill-Bitrate": kbps}
    return {
        "X-Krill-Transcoded": "1",
        "X-Krill-Format": target.format,
        "X-Krill-Bitrate": str(target.kbps),
        "X-Krill-Source-Format": t.format,
    }


def decide(t: Track, prefs: ClientPrefs, enabled: bool, default: Target) -> Target | None:
    """The transcode a Krill client gets for a track under its own settings, or None."""
    target = Target(prefs.format or default.format, prefs.bitrate or default.kbps)
    return resolve(
        enabled=enabled,
        policy=prefs.policy,
        metered=prefs.metered,
        fmt=t.format,
        codec=t.codec,
        bitrate=t.bitrate,
        target=target,
    )


def file_response(
    path: Path, t: Track, target: Target | None, *, download: bool = False
) -> FileResponse:
    """The original or transcoded file, with range requests and the source headers."""
    name = PurePosixPath(t.relative_path)
    if target:
        name = name.with_suffix("." + FORMATS[target.format][0])
    return FileResponse(
        path,
        media_type=media_type(t, target),
        headers={"Cache-Control": "private, max-age=3600", **source_headers(t, target)},
        filename=name.name if download else None,
        content_disposition_type="attachment" if download else "inline",
    )


def _gain(tags: dict[str, list[str]], key: str) -> float | None:
    raw = (tags.get(key) or [None])[0]
    if raw is None:
        return None
    m = re.match(r"\s*([-+]?\d+(?:\.\d+)?)", raw)
    return float(m.group(1)) if m else None


def replaygain(t: Track) -> ReplayGain:
    tags: dict[str, list[str]] = t.tags or {}
    out = ReplayGain(
        track_gain=_gain(tags, "replaygain_track_gain"),
        track_peak=_gain(tags, "replaygain_track_peak"),
        album_gain=_gain(tags, "replaygain_album_gain"),
        album_peak=_gain(tags, "replaygain_album_peak"),
    )
    # Opus R128 gains are Q7.8 dB relative to -23 LUFS; ReplayGain's reference is about -18.
    for field, key in (("track_gain", "r128_track_gain"), ("album_gain", "r128_album_gain")):
        if getattr(out, field) is None and (r := _gain(tags, key)) is not None:
            setattr(out, field, round(r / 256 + 5, 2))
    return out


async def levels(db: AsyncSession, t: Track) -> ReplayGain:
    """The file's gain tags, or what Krill measured when it has none (decision 235)."""
    out = replaygain(t)
    if out.track_gain is None and out.album_gain is None:
        out.track_gain, out.track_peak = loudness.gain(t)
        if out.track_gain is not None:
            out.album_gain, out.album_peak = await loudness.album_gain(db, t.album_id)
    return out


def stream_url(user_id: int, track_id: int, target: Target | None = None) -> tuple[str, int]:
    variant = target.variant if target else ""
    expires, sig = signing.make(user_id, track_id, variant)
    extra = f"&v={variant}" if variant else ""
    return f"/api/stream/{track_id}?u={user_id}&e={expires}&s={sig}{extra}", expires


def media_type(t: Track, target: Target | None) -> str:
    return (FORMATS[target.format][1] if target else MEDIA_TYPES.get(t.format)) or (
        "application/octet-stream"
    )


async def _track(db: DbSession, track_id: int) -> Track:
    t = await db.get(Track, track_id)
    if t is None or t.status != "present":
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such track")
    return t


@router.post("/api/tracks/{track_id}/stream")
async def stream_info(
    track_id: int, auth: CurrentAuth, db: DbSession, prefs: ClientPrefs | None = None
) -> StreamInfo:
    """A signed URL for playing a track (valid for six hours), with its source and ReplayGain.

    Send the device's transcode settings to get a transcoded stream when the server allows it;
    the transcode starts at once so it is ready (or nearly) when the URL is fetched.
    """
    t = await _track(db, track_id)
    target = None
    if prefs and prefs.policy != "never" and await transcode.enabled(db):
        target = decide(t, prefs, True, await transcode.default_target(db))
    url, expires = stream_url(auth[0].id, t.id, target)
    info = StreamInfo(
        url=url,
        expires_at=datetime.fromtimestamp(expires, UTC),
        duration=t.duration,
        source=source_info(t, target),
        replaygain=await levels(db, t),
        content_type=media_type(t, target),
        cast_url=await cast.link(db, "stream", auth[0].id, t.id, target.variant if target else ""),
        art_url=await cast.link(db, "art", auth[0].id, t.id),
    )
    if target:
        await transcode.prepare(db, t, target)
    return info


_DENIED = HTTPException(status.HTTP_403_FORBIDDEN, "This link is invalid or has expired.")


@cast.router.head("/stream/{track_id}")
@cast.router.get("/stream/{track_id}")
@router.head("/api/stream/{track_id}", include_in_schema=False)
@router.get(
    "/api/stream/{track_id}",
    response_class=FileResponse,
    responses={200: {"content": {"audio/*": {}}}, 206: {"description": "Partial content"}},
)
async def stream(
    track_id: int,
    db: DbSession,
    u: Annotated[int, Query(description="User ID")],
    e: Annotated[int, Query(description="Expiry, Unix seconds")],
    s: Annotated[str, Query(max_length=64, description="Signature")],
    v: Annotated[str, Query(max_length=16, description="Transcode target")] = "",
    dl: Annotated[bool, Query(description="Download as an attachment")] = False,
) -> Any:
    """The original or transcoded file, with range requests. Needs a URL from
    POST /api/tracks/{id}/stream. Headers say which: X-Krill-Transcoded, -Format, -Bitrate."""
    if not signing.check(u, track_id, e, s, v):
        raise _DENIED
    target = Target.parse(v) if v else None
    if v and target is None:
        raise _DENIED
    user = await db.get(User, u)
    if user is None:
        raise _DENIED
    t = await _track(db, track_id)
    try:
        path = await writer.track_path(db, t)
    except writer.WriteError:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "The file is not available.") from None
    if not path.is_file():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "The file is not available.")
    # Switched off since the link was made: send the original, and the headers say so.
    if target and not await transcode.enabled(db):
        target = None
    if target:
        try:
            path = await transcode.ensure(db, t, target)
        except transcode.TranscodeError as err:
            raise HTTPException(
                status.HTTP_503_SERVICE_UNAVAILABLE, f"Transcoding failed: {err}"
            ) from None
    return file_response(path, t, target, download=dl)
