"""Krill rows as Subsonic objects (T8.2). IDs carry a kind prefix: ar-, al-, tr-, pl-."""

from datetime import UTC, datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.library import loudness
from app.library.models import Album, Artist, PersonalMetadata, Track, TrackArtist
from app.stream.router import MEDIA_TYPES
from app.subsonic.response import NOT_FOUND, SubsonicError

PREFIXES = {"ar": "artist", "al": "album", "tr": "song", "pl": "playlist"}


def sid(kind: str, n: int) -> str:
    return f"{kind}-{n}"


def parse_id(value: str | None, *kinds: str) -> tuple[str, int]:
    """("tr", 12) from "tr-12". Bare numbers are songs (some clients drop the prefix)."""
    if not value:
        raise SubsonicError(10, "Required parameter is missing: id")
    kind, _, num = value.partition("-")
    if not num and kind.isdigit():
        kind, num = "tr", kind
    if kind not in kinds or not num.isdigit():
        raise SubsonicError(NOT_FOUND, f"Not found: {value}")
    return kind, int(num)


def iso(d: datetime | None) -> str | None:
    if d is None:
        return None
    if d.tzinfo is None:
        d = d.replace(tzinfo=UTC)
    return d.astimezone(UTC).isoformat().replace("+00:00", "Z")


def stars_rating(rating: int | None) -> int | None:
    """Krill 0-100 to Subsonic 1-5 (0 means unrated)."""
    if not rating:
        return None
    return max(1, min(5, round(rating / 20)))


async def first_artists(db: AsyncSession, track_ids: list[int]) -> dict[int, int]:
    if not track_ids:
        return {}
    rows = (
        await db.execute(
            select(TrackArtist.track_id, TrackArtist.artist_id)
            .where(TrackArtist.track_id.in_(track_ids))
            .order_by(TrackArtist.track_id, TrackArtist.position)
        )
    ).all()
    out: dict[int, int] = {}
    for tid, aid in rows:
        out.setdefault(tid, aid)
    return out


def album_has_art(a: Album) -> bool:
    return a.art_track_id is not None or a.art_folder_image is not None


def song(
    t: Track,
    pm: PersonalMetadata | None,
    artist_id: int | None = None,
    album_art: bool = False,
) -> dict[str, Any]:
    cover = sid("al", t.album_id) if t.album_id and album_art else None
    if t.has_embedded_art:
        cover = sid("tr", t.id)
    measured = loudness.gain(t) if t.rg_track_gain is None else (t.rg_track_gain, t.rg_track_peak)
    rg = {
        "trackGain": measured[0],
        "trackPeak": measured[1],
        "albumGain": t.rg_album_gain,
        "albumPeak": t.rg_album_peak,
    }
    return {
        "id": sid("tr", t.id),
        "parent": sid("al", t.album_id) if t.album_id else None,
        "isDir": False,
        "title": t.title or t.relative_path.rsplit("/", 1)[-1],
        "album": t.album,
        "artist": t.artist,
        "track": t.track_no,
        "discNumber": t.disc_no,
        "year": t.year,
        "genre": t.genre,
        "coverArt": cover,
        "size": t.file_size,
        "contentType": MEDIA_TYPES.get(t.format, "application/octet-stream"),
        "suffix": t.format,
        "duration": round(t.duration) if t.duration else None,
        "bitRate": round(t.bitrate / 1000) if t.bitrate else None,
        "samplingRate": t.sample_rate,
        "bitDepth": t.bit_depth,
        "channelCount": t.channels,
        "albumId": sid("al", t.album_id) if t.album_id else None,
        "artistId": sid("ar", artist_id) if artist_id else None,
        "type": "music",
        "mediaType": "song",
        "isVideo": False,
        "userRating": stars_rating(pm.rating if pm else None),
        "starred": iso(pm.updated_at) if pm and pm.loved else None,
        "playCount": pm.play_count if pm else 0,
        "played": iso(pm.last_played) if pm else None,
        "created": iso(t.created_at),
        "musicBrainzId": t.mb_recording_id,
        "replayGain": {k: v for k, v in rg.items() if v is not None} or None,
    }


def album(a: Album, starred: datetime | None = None) -> dict[str, Any]:
    return {
        "id": sid("al", a.id),
        "name": a.title,
        "title": a.title,
        "album": a.title,
        "artist": a.album_artist,
        "artistId": sid("ar", a.album_artist_id) if a.album_artist_id else None,
        "isDir": True,
        "coverArt": sid("al", a.id) if album_has_art(a) else None,
        "songCount": a.track_count,
        "duration": round(a.duration or 0),
        "created": iso(a.created_at),
        "year": a.year,
        "isCompilation": a.is_compilation,
        "musicBrainzId": a.mb_release_id,
        "starred": iso(starred),
    }


def artist(ar: Artist, album_count: int, starred: datetime | None = None) -> dict[str, Any]:
    return {
        "id": sid("ar", ar.id),
        "name": ar.name,
        "albumCount": album_count,
        "coverArt": sid("ar", ar.id),
        "starred": iso(starred),
    }


IGNORED_ARTICLES = "The El La Los Las Le Les"


def index_letter(name: str) -> str:
    n = name.strip()
    for article in IGNORED_ARTICLES.split():
        if n.lower().startswith(article.lower() + " "):
            n = n[len(article) + 1 :]
            break
    first = n[:1].upper()
    return first if first.isalpha() else "#"


def sort_name(name: str) -> str:
    n = name.strip()
    for article in IGNORED_ARTICLES.split():
        if n.lower().startswith(article.lower() + " "):
            return n[len(article) + 1 :].lower()
    return n.lower()
