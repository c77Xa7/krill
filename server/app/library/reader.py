"""Read tags and technical info from audio files into one common model (T1.3).

Read only: this module never writes. Formats: MP3 (ID3v2.3/2.4), FLAC, MP4/M4A (AAC, ALAC),
Ogg Vorbis, Ogg Opus, plus whatever else mutagen recognises (WAV/AIFF with ID3, APEv2 files).
"""

from __future__ import annotations

import base64
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import mutagen
from mutagen.apev2 import APEv2
from mutagen.flac import FLAC, Picture
from mutagen.id3 import ID3
from mutagen.mp3 import MP3
from mutagen.mp4 import MP4
from mutagen.oggopus import OggOpus
from mutagen.oggvorbis import OggVorbis


class ReadError(Exception):
    """The file could not be read as audio. Recorded as a scan error, never fatal."""


# ID3 text frames to common (Vorbis-style) names.
_ID3_FRAMES = {
    "TIT2": "title",
    "TIT1": "grouping",
    "TIT3": "subtitle",
    "TPE1": "artist",
    "TPE2": "albumartist",
    "TPE3": "conductor",
    "TPE4": "remixer",
    "TALB": "album",
    "TCOM": "composer",
    "TCON": "genre",
    "TRCK": "tracknumber",
    "TPOS": "discnumber",
    "TDRC": "date",
    "TYER": "date",
    "TDOR": "originaldate",
    "TORY": "originaldate",
    "TBPM": "bpm",
    "TCMP": "compilation",
    "TPUB": "label",
    "TSRC": "isrc",
    "TCOP": "copyright",
    "TENC": "encodedby",
    "TSSE": "encoder",
    "TLAN": "language",
    "TKEY": "initialkey",
    "TMOO": "mood",
    "TSOA": "albumsort",
    "TSOP": "artistsort",
    "TSO2": "albumartistsort",
    "TSOT": "titlesort",
    "TSOC": "composersort",
    "TEXT": "lyricist",
    "TOPE": "originalartist",
    "TMED": "media",
}

# MP4 atoms to common names.
_MP4_ATOMS = {
    "\xa9nam": "title",
    "\xa9ART": "artist",
    "aART": "albumartist",
    "\xa9alb": "album",
    "\xa9wrt": "composer",
    "\xa9gen": "genre",
    "\xa9day": "date",
    "\xa9grp": "grouping",
    "\xa9cmt": "comment",
    "\xa9too": "encoder",
    "\xa9lyr": "lyrics",
    "cprt": "copyright",
    "soal": "albumsort",
    "soar": "artistsort",
    "soaa": "albumartistsort",
    "sonm": "titlesort",
    "soco": "composersort",
    "tmpo": "bpm",
}

# Spellings used by different taggers for the same field.
_ALIASES = {
    "album_artist": "albumartist",
    "album artist": "albumartist",
    "totaltracks": "tracktotal",
    "totaldiscs": "disctotal",
    "year": "date",
    "unsyncedlyrics": "lyrics",
    "unsynced lyrics": "lyrics",
    "itunescompilation": "compilation",
    "musicbrainz track id": "musicbrainz_trackid",
    "musicbrainz release track id": "musicbrainz_releasetrackid",
    "musicbrainz album id": "musicbrainz_albumid",
    "musicbrainz artist id": "musicbrainz_artistid",
    "musicbrainz album artist id": "musicbrainz_albumartistid",
    "musicbrainz release group id": "musicbrainz_releasegroupid",
}

# Tags that hold binary art, not text; never copied into the tags JSON.
_ART_KEYS = {"metadata_block_picture", "coverart", "coverartmime", "covr"}


@dataclass
class TrackInfo:
    format: str
    codec: str | None = None
    duration: float | None = None
    bitrate: int | None = None
    sample_rate: int | None = None
    bit_depth: int | None = None
    channels: int | None = None

    title: str | None = None
    artist: str | None = None
    artists: list[str] = field(default_factory=list)
    album: str | None = None
    album_artist: str | None = None
    track_no: int | None = None
    track_total: int | None = None
    disc_no: int | None = None
    disc_total: int | None = None
    year: int | None = None
    date: str | None = None
    genre: str | None = None
    genres: list[str] = field(default_factory=list)
    compilation: bool = False
    mb_track_id: str | None = None
    mb_recording_id: str | None = None
    mb_release_id: str | None = None
    mb_artist_id: str | None = None
    mb_album_artist_id: str | None = None
    rg_track_gain: float | None = None
    rg_track_peak: float | None = None
    rg_album_gain: float | None = None
    rg_album_peak: float | None = None
    has_lyrics: bool = False
    has_embedded_art: bool = False
    tags: dict[str, list[str]] = field(default_factory=dict)


def _key(raw: str) -> str:
    k = raw.strip().lower()
    return _ALIASES.get(k, k.replace(" ", "_"))


def _add(tags: dict[str, list[str]], key: str, values: Any) -> None:
    items = values if isinstance(values, list | tuple) else [values]
    # Keep values exactly as written (files are the truth); drop only empty ones.
    clean = [s for v in items if (s := str(v).replace("\x00", "")).strip()]
    if clean:
        tags.setdefault(_key(key), []).extend(clean)


def _read_id3(id3: ID3, tags: dict[str, list[str]]) -> tuple[bool, bool]:
    has_art = has_lyrics = False
    for frame in id3.values():
        fid = frame.FrameID
        if fid == "APIC":
            has_art = True
        elif fid in ("USLT", "SYLT"):
            has_lyrics = True
        elif fid == "TXXX":
            _add(tags, frame.desc, list(frame.text))
        elif fid == "UFID" and frame.owner == "http://musicbrainz.org":
            _add(tags, "musicbrainz_trackid", frame.data.decode("ascii", "replace"))
        elif fid == "COMM":
            _add(tags, "comment", list(frame.text))
        elif fid == "POPM":
            # Kept verbatim for the M2 rating inspector; conventions are still open.
            _add(tags, f"popm:{frame.email}", str(frame.rating))
        elif fid == "TCON":
            _add(tags, "genre", list(frame.genres))
        elif fid.startswith("T") and hasattr(frame, "text"):
            _add(tags, _ID3_FRAMES.get(fid, fid.lower()), [str(t) for t in frame.text])
    return has_art, has_lyrics


def _read_mp4(mp4: MP4, tags: dict[str, list[str]]) -> tuple[bool, bool]:
    t = mp4.tags or {}
    for atom, value in t.items():
        if atom == "covr":
            continue
        if atom == "trkn" and value:
            n, total = value[0]
            _add(tags, "tracknumber", str(n) if n else [])
            _add(tags, "tracktotal", str(total) if total else [])
        elif atom == "disk" and value:
            n, total = value[0]
            _add(tags, "discnumber", str(n) if n else [])
            _add(tags, "disctotal", str(total) if total else [])
        elif atom == "cpil":
            if value:
                _add(tags, "compilation", "1")
        elif atom.startswith("----:"):
            name = atom.split(":", 2)[2]
            _add(tags, name, [bytes(v).decode("utf-8", "replace") for v in value])
        elif atom in _MP4_ATOMS:
            _add(tags, _MP4_ATOMS[atom], list(value) if isinstance(value, list) else value)
        elif isinstance(value, list) and all(isinstance(v, str) for v in value):
            _add(tags, atom, value)
    return bool(t.get("covr")), "\xa9lyr" in t


def _first(tags: dict[str, list[str]], key: str) -> str | None:
    values = tags.get(key)
    return values[0] if values else None


def _int(value: str | None) -> int | None:
    if not value:
        return None
    m = re.match(r"\s*(\d+)", value)
    return int(m.group(1)) if m else None


def _num_total(
    tags: dict[str, list[str]], key: str, total_key: str
) -> tuple[int | None, int | None]:
    raw = _first(tags, key)
    n = _int(raw)
    total = _int(raw.split("/", 1)[1]) if raw and "/" in raw else None
    return n, total or _int(_first(tags, total_key))


_UUID = re.compile(r"[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}")


def _mbid(tags: dict[str, list[str]], key: str) -> str | None:
    """The first MusicBrainz ID in a tag. Taggers join several IDs into one value
    ("id1/id2" in ID3v2.3), which the indexed column must not receive whole."""
    m = _UUID.search(_first(tags, key) or "")
    return m.group(0).lower() if m else None


def _float(value: str | None) -> float | None:
    if not value:
        return None
    m = re.match(r"\s*([-+]?\d+(?:\.\d+)?)", value)
    return float(m.group(1)) if m else None


def _codec(audio: Any) -> str | None:
    if isinstance(audio, MP3):
        return "mp3"
    if isinstance(audio, FLAC):
        return "flac"
    if isinstance(audio, OggOpus):
        return "opus"
    if isinstance(audio, OggVorbis):
        return "vorbis"
    if isinstance(audio, MP4):
        codec = getattr(audio.info, "codec", "") or ""
        return "aac" if codec.startswith("mp4a") else codec or None
    return type(audio).__name__.lower()


def read_file(path: Path) -> TrackInfo:
    """Read one file. Raises ReadError for anything that is not readable audio."""
    try:
        audio = mutagen.File(path)  # type: ignore[attr-defined]
    except Exception as e:  # mutagen raises many types for corrupt input
        raise ReadError(f"{type(e).__name__}: {e}") from e
    if audio is None:
        raise ReadError("Not a recognised audio file")

    tags: dict[str, list[str]] = {}
    has_art = has_lyrics = False
    raw = audio.tags
    if isinstance(audio, MP4):
        has_art, has_lyrics = _read_mp4(audio, tags)
    elif isinstance(raw, ID3):
        has_art, has_lyrics = _read_id3(raw, tags)
    elif isinstance(raw, APEv2):
        for k, v in raw.items():
            if k.lower().startswith("cover art"):
                has_art = True
            elif getattr(v, "kind", 0) == 0:  # text item
                _add(tags, k, str(v).split("\x00"))
    elif raw is not None:  # Vorbis comments (FLAC, Ogg)
        for k, v in raw.items() if hasattr(raw, "items") else []:
            if k.lower() in _ART_KEYS:
                has_art = True
            else:
                _add(tags, k, v)
    if isinstance(audio, FLAC) and audio.pictures:
        has_art = True
    has_lyrics = has_lyrics or "lyrics" in tags

    info = audio.info
    fmt = path.suffix.lower().lstrip(".")
    track_no, track_total = _num_total(tags, "tracknumber", "tracktotal")
    disc_no, disc_total = _num_total(tags, "discnumber", "disctotal")
    date = _first(tags, "date")
    artists = tags.get("artist", [])
    genres = tags.get("genre", [])
    comp = (_first(tags, "compilation") or "").strip().lower() in {"1", "true", "yes"}

    length = getattr(info, "length", None)
    bitrate = getattr(info, "bitrate", None)
    if not bitrate and length and fmt in {"flac", "ogg", "opus"}:
        bitrate = int(path.stat().st_size * 8 / length)

    return TrackInfo(
        format=fmt,
        codec=(_codec(audio) or "")[:32] or None,
        duration=round(length, 3) if length else None,
        bitrate=int(bitrate) if bitrate else None,
        # Opus always decodes at 48 kHz; mutagen does not report it.
        sample_rate=48000
        if isinstance(audio, OggOpus)
        else getattr(info, "sample_rate", None) or None,
        bit_depth=getattr(info, "bits_per_sample", None) or None,
        channels=getattr(info, "channels", None) or None,
        title=_first(tags, "title"),
        artist="; ".join(artists) or None,
        artists=list(artists),
        album=_first(tags, "album"),
        album_artist=_first(tags, "albumartist"),
        track_no=track_no,
        track_total=track_total,
        disc_no=disc_no,
        disc_total=disc_total,
        year=_int(date[:4]) if date and re.match(r"\d{4}", date) else None,
        date=date[:32] if date else None,
        genre="; ".join(genres) or None,
        genres=list(genres),
        compilation=comp,
        mb_track_id=_mbid(tags, "musicbrainz_releasetrackid"),
        mb_recording_id=_mbid(tags, "musicbrainz_trackid"),
        mb_release_id=_mbid(tags, "musicbrainz_albumid"),
        mb_artist_id=_mbid(tags, "musicbrainz_artistid"),
        mb_album_artist_id=_mbid(tags, "musicbrainz_albumartistid"),
        rg_track_gain=_float(_first(tags, "replaygain_track_gain")),
        rg_track_peak=_float(_first(tags, "replaygain_track_peak")),
        rg_album_gain=_float(_first(tags, "replaygain_album_gain")),
        rg_album_peak=_float(_first(tags, "replaygain_album_peak")),
        has_lyrics=has_lyrics,
        has_embedded_art=has_art,
        tags=tags,
    )


def read_embedded_art(path: Path) -> bytes | None:
    """The embedded cover image (front cover preferred), or None. Read only."""
    try:
        audio = mutagen.File(path)  # type: ignore[attr-defined]
    except Exception:
        return None
    if audio is None:
        return None
    pictures: list[tuple[int, bytes]] = []  # (picture type, data); type 3 is the front cover
    if isinstance(audio, FLAC):
        pictures += [(p.type, p.data) for p in audio.pictures]
    tags: Any = audio.tags
    if isinstance(audio, MP4):
        pictures += [(3, bytes(c)) for c in (tags or {}).get("covr", [])]
    elif isinstance(tags, ID3):
        pictures += [(f.type, f.data) for f in tags.getall("APIC")]
    elif isinstance(tags, APEv2):
        for k, v in tags.items():
            if k.lower().startswith("cover art"):
                data = bytes(v.value)
                pictures.append((3 if "front" in k.lower() else 0, data.split(b"\x00", 1)[-1]))
    elif tags is not None and hasattr(tags, "get"):
        for b64 in tags.get("metadata_block_picture", []) or []:
            try:
                pic = Picture(base64.b64decode(b64))
            except Exception:  # noqa: S112  (malformed block: skip it)
                continue
            pictures.append((pic.type, pic.data))
    if not pictures:
        return None
    return sorted(pictures, key=lambda p: p[0] != 3)[0][1]
