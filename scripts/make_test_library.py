"""Generate Krill's synthetic test library.

Usage (from the repo root):
    uv run --project server python scripts/make_test_library.py --out ./test-library

Writes short sine-tone clips in MP3, FLAC, M4A and OGG with known tags, including
Windows-unfriendly titles, multi-value artists, a compilation, a multi-disc album,
embedded cover art, missing tags, a duplicate and deliberate inconsistencies.
Output is deterministic: the same tags (and the same manifest.json) on every run.
Never point Krill tests at a real music library; use this instead.
"""

from __future__ import annotations

import argparse
import base64
import json
import shutil
import struct
import subprocess
import sys
import zlib
from dataclasses import asdict, dataclass, field
from pathlib import Path

from mutagen.flac import FLAC, Picture
from mutagen.id3 import (
    APIC,
    ID3,
    TALB,
    TCMP,
    TCON,
    TDRC,
    TIT2,
    TPE1,
    TPE2,
    TPOS,
    TRCK,
    TXXX,
    UFID,
    USLT,
)
from mutagen.mp4 import MP4, MP4Cover
from mutagen.oggopus import OggOpus
from mutagen.oggvorbis import OggVorbis

DURATION_S = 3
FORMATS = ("mp3", "flac", "m4a", "ogg", "opus")
ENCODERS = {
    "mp3": ["-c:a", "libmp3lame", "-b:a", "128k"],
    "flac": ["-c:a", "flac"],
    "m4a": ["-c:a", "aac", "-b:a", "128k"],
    "ogg": ["-c:a", "libvorbis", "-q:a", "3"],
    "opus": ["-c:a", "libopus", "-b:a", "64k"],
}


@dataclass
class Track:
    path: str  # relative to the library root, always a valid Windows filename
    fmt: str
    freq: float
    title: str | None = None
    artists: list[str] = field(default_factory=list)
    album: str | None = None
    album_artist: str | None = None
    track: int | None = None
    track_total: int | None = None
    disc: int | None = None
    disc_total: int | None = None
    year: str | None = None
    genre: str | None = None
    compilation: bool = False
    cover: str | None = None  # hex colour of the embedded cover
    # Extra tags by common (Vorbis-style, lowercase) name: MusicBrainz IDs, ReplayGain, custom.
    extra: dict[str, str] = field(default_factory=dict)
    lyrics: str | None = None
    note: str = ""


def _album(
    folder: str,
    fmt: str,
    titles: list[str],
    *,
    artist: str,
    album: str,
    year: str,
    genre: str,
    cover: str | None,
    base_freq: float,
    album_artist: str | None = None,
    note: str = "",
) -> list[Track]:
    total = len(titles)
    return [
        Track(
            path=f"{folder}/{i:02d} Track {i}.{fmt}",
            fmt=fmt,
            freq=round(base_freq * 2 ** (i / 12), 2),
            title=title,
            artists=[artist],
            album=album,
            album_artist=album_artist or artist,
            track=i,
            track_total=total,
            disc=1,
            disc_total=1,
            year=year,
            genre=genre,
            cover=cover,
            note=note,
        )
        for i, title in enumerate(titles, start=1)
    ]


def build_tracks() -> list[Track]:
    tracks: list[Track] = []

    tracks += _album(
        "Test Tones/2019 - Signal Path",
        "flac",
        ["Carrier", "Sideband", "Harmonic", "Overtone", "Fundamental", "Decay"],
        artist="Test Tones",
        album="Signal Path",
        year="2019",
        genre="Electronic",
        cover="#0266FC",
        base_freq=220.0,
    )
    tracks += _album(
        "The Synthetics/2021 - Night Shift",
        "mp3",
        ["Clock In", "Fluorescent", "Coffee Machine", "Graveyard Hours", "Clock Out"],
        artist="The Synthetics",
        album="Night Shift",
        year="2021",
        genre="Synthpop",
        cover="#FF2E88",
        base_freq=261.63,
    )

    # Multi-disc album: one album, ordered by disc then track.
    for disc, titles in (
        (1, ["Overture", "Allegro", "Adagio"]),
        (2, ["Scherzo", "Rondo", "Finale"]),
    ):
        for i, title in enumerate(titles, start=1):
            tracks.append(
                Track(
                    path=f"Orchestra of Tones/2015 - Two Sides/{disc}-{i:02d} {title}.m4a",
                    fmt="m4a",
                    freq=round(196.0 * 2 ** ((disc * 3 + i) / 12), 2),
                    title=title,
                    artists=["Orchestra of Tones"],
                    album="Two Sides",
                    album_artist="Orchestra of Tones",
                    track=i,
                    track_total=3,
                    disc=disc,
                    disc_total=2,
                    year="2015",
                    genre="Classical",
                    cover="#C6FF00",
                    note="multi-disc",
                )
            )

    # Compilation with multi-value artists.
    comp = [
        ("Opening Tone", ["Alpha Oscillator"]),
        ("Duet in A", ["Alpha Oscillator", "Beta Filter"]),
        ("Low Pass", ["Beta Filter"]),
        ("Feedback Loop", ["Gamma Delay", "Delta Reverb", "Alpha Oscillator"]),
        ("Closing Tone", ["Delta Reverb"]),
    ]
    for i, (title, artists) in enumerate(comp, start=1):
        tracks.append(
            Track(
                path=f"Compilations/Various Tones Vol. 1/{i:02d} Track {i}.ogg",
                fmt="ogg",
                freq=round(329.63 * 2 ** (i / 12), 2),
                title=title,
                artists=artists,
                album="Various Tones Vol. 1",
                album_artist="Various Artists",
                track=i,
                track_total=len(comp),
                disc=1,
                disc_total=1,
                year="2020",
                genre="Electronic",
                compilation=True,
                cover="#7B2CFF",
                note="compilation; multi-value artists" if len(artists) > 1 else "compilation",
            )
        )

    # Titles that are illegal or awkward as Windows file names (organiser tests).
    awkward = [
        ("mp3", "What? Why: How*"),
        ("flac", "Trailing dot."),
        ("mp3", "Pipe | Dream"),
        ("flac", "CON"),
        ("mp3", '<Angles> & "Quotes"'),
        ("flac", "Back\\Slash/Forward"),
        ("mp3", "Ends with space "),
    ]
    for i, (fmt, title) in enumerate(awkward, start=1):
        tracks.append(
            Track(
                path=f"Edge Case Ensemble/2022 - Questions/{i:02d} Track {i}.{fmt}",
                fmt=fmt,
                freq=round(293.66 * 2 ** (i / 12), 2),
                title=title,
                artists=["Edge Case Ensemble"],
                album="Questions? Answers: All*",
                album_artist="Edge Case Ensemble",
                track=i,
                track_total=len(awkward),
                disc=1,
                disc_total=1,
                year="2022",
                genre="Experimental",
                cover=None,
                note="windows-unfriendly title; no cover art",
            )
        )

    # Deliberate inconsistencies for health reports: album artist spelling, year, genre.
    inconsistent = [
        ("flac", "The Band", "2018", "Rock"),
        ("m4a", "Band, The", "2018", "Rock"),
        ("mp3", "The Band", "2019", "rock"),
    ]
    for i, (fmt, album_artist, year, genre) in enumerate(inconsistent, start=1):
        tracks.append(
            Track(
                path=f"The Band/Mixed Feelings/{i:02d} Track {i}.{fmt}",
                fmt=fmt,
                freq=round(349.23 * 2 ** (i / 12), 2),
                title=f"Feeling {i}",
                artists=["The Band"],
                album="Mixed Feelings",
                album_artist=album_artist,
                track=i,
                track_total=3,
                disc=1,
                disc_total=1,
                year=year,
                genre=genre,
                cover="#FF5F1F",
                note="inconsistent album artist/year/genre",
            )
        )

    # MusicBrainz IDs, ReplayGain, lyrics and custom tags on one track per main format.
    rich = {
        "musicbrainz_trackid": "0f4b8e2a-1111-4c3d-9e8f-000000000001",
        "musicbrainz_albumid": "0f4b8e2a-2222-4c3d-9e8f-000000000002",
        "musicbrainz_artistid": "0f4b8e2a-3333-4c3d-9e8f-000000000003",
        "replaygain_track_gain": "-6.50 dB",
        "replaygain_track_peak": "0.988525",
        "replaygain_album_gain": "-7.10 dB",
        "replaygain_album_peak": "0.999969",
        "krill_test_custom": "custom value",
    }
    for t in tracks:
        if t.path.endswith("01 Track 1.flac") or t.path.endswith("01 Track 1.mp3"):
            t.extra = dict(rich)
            t.lyrics = "Sine, sine, sine"
        if t.path == "Orchestra of Tones/2015 - Two Sides/1-01 Overture.m4a":
            t.extra = dict(rich)
            t.lyrics = "Sine, sine, sine"

    # Missing tags.
    tracks += [
        Track(path="Unsorted/untagged.ogg", fmt="ogg", freq=440.0, note="no tags at all"),
        Track(
            path="Unsorted/opus tone.opus",
            fmt="opus",
            freq=523.25,
            title="Opus Tone",
            artists=["Test Tones"],
            album="Loose Ends",
            album_artist="Test Tones",
            track=1,
            track_total=1,
            year="2023",
            genre="Electronic",
            cover="#00E5A0",
            extra={"krill_test_custom": "opus custom"},
            note="Ogg Opus",
        ),
        Track(
            path="Unsorted/no album.mp3",
            fmt="mp3",
            freq=466.16,
            title="Lonely Single",
            artists=["Test Tones"],
            note="missing album, track number and cover",
        ),
        Track(
            path="Unsorted/no title.m4a",
            fmt="m4a",
            freq=493.88,
            artists=["The Synthetics"],
            album="Night Shift",
            year="2021",
            note="missing title",
        ),
    ]
    return tracks


# Exact duplicate audio of Signal Path track 1 with different tags (duplicate detection).
DUPLICATE = Track(
    path="Duplicates/Carrier (copy).flac",
    fmt="flac",
    freq=0,  # copied, not generated
    title="Carrier (copy)",
    artists=["Test Tones"],
    album="Signal Path",
    album_artist="Test Tones",
    track=1,
    track_total=6,
    year="2019",
    genre="Electronic",
    note="same audio as Test Tones/2019 - Signal Path/01 Track 1.flac",
)
DUPLICATE_SOURCE = "Test Tones/2019 - Signal Path/01 Track 1.flac"


def png(hex_colour: str, size: int = 64) -> bytes:
    """A solid-colour PNG, built by hand so it is byte-identical on every run."""
    r, g, b = (int(hex_colour[i : i + 2], 16) for i in (1, 3, 5))
    row = b"\x00" + bytes((r, g, b)) * size
    raw = zlib.compress(row * size, 9)

    def chunk(kind: bytes, data: bytes) -> bytes:
        return (
            struct.pack(">I", len(data))
            + kind
            + data
            + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)
        )

    header = struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", raw) + chunk(b"IEND", b"")


def encode(ffmpeg: str, track: Track, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        ffmpeg,
        "-nostdin",
        "-loglevel",
        "error",
        "-y",
        "-f",
        "lavfi",
        "-i",
        f"sine=frequency={track.freq}:sample_rate=44100:duration={DURATION_S}",
        "-ac",
        "1",
        "-map_metadata",
        "-1",
        "-fflags",
        "+bitexact",
        "-flags:a",
        "+bitexact",
        *ENCODERS[track.fmt],
        str(dest),
    ]
    subprocess.run(cmd, check=True)  # noqa: S603 - fixed argument list, no shell


def _num(n: int | None, total: int | None) -> str | None:
    if n is None:
        return None
    return f"{n}/{total}" if total else str(n)


# TXXX / MP4 freeform names that taggers such as Picard use for these fields.
_ID3_TXXX = {
    "musicbrainz_albumid": "MusicBrainz Album Id",
    "musicbrainz_artistid": "MusicBrainz Artist Id",
    "musicbrainz_trackid": "MusicBrainz Track Id",
}


def write_tags(track: Track, file: Path) -> None:
    cover = png(track.cover) if track.cover else None
    if track.fmt == "mp3":
        tags = ID3()
        if track.title is not None:
            tags.add(TIT2(encoding=3, text=track.title))
        if track.artists:
            tags.add(TPE1(encoding=3, text=track.artists))
        if track.album:
            tags.add(TALB(encoding=3, text=track.album))
        if track.album_artist:
            tags.add(TPE2(encoding=3, text=track.album_artist))
        if (t := _num(track.track, track.track_total)) is not None:
            tags.add(TRCK(encoding=3, text=t))
        if (d := _num(track.disc, track.disc_total)) is not None:
            tags.add(TPOS(encoding=3, text=d))
        if track.year:
            tags.add(TDRC(encoding=3, text=track.year))
        if track.genre:
            tags.add(TCON(encoding=3, text=track.genre))
        if track.compilation:
            tags.add(TCMP(encoding=3, text="1"))
        if cover:
            tags.add(APIC(encoding=3, mime="image/png", type=3, desc="Cover", data=cover))
        for key, value in track.extra.items():
            if key == "musicbrainz_trackid":
                tags.add(UFID(owner="http://musicbrainz.org", data=value.encode("ascii")))
            else:
                tags.add(TXXX(encoding=3, desc=_ID3_TXXX.get(key, key), text=value))
        if track.lyrics:
            tags.add(USLT(encoding=3, lang="eng", desc="", text=track.lyrics))
        tags.save(file, v2_version=4)
        return

    if track.fmt == "m4a":
        mp4 = MP4(file)
        if mp4.tags is None:
            mp4.add_tags()
        t = mp4.tags
        assert t is not None
        if track.title is not None:
            t["\xa9nam"] = [track.title]
        if track.artists:
            t["\xa9ART"] = track.artists
        if track.album:
            t["\xa9alb"] = [track.album]
        if track.album_artist:
            t["aART"] = [track.album_artist]
        if track.track:
            t["trkn"] = [(track.track, track.track_total or 0)]
        if track.disc:
            t["disk"] = [(track.disc, track.disc_total or 0)]
        if track.year:
            t["\xa9day"] = [track.year]
        if track.genre:
            t["\xa9gen"] = [track.genre]
        if track.compilation:
            t["cpil"] = True
        if cover:
            t["covr"] = [MP4Cover(cover, imageformat=MP4Cover.FORMAT_PNG)]
        for key, value in track.extra.items():
            t["----:com.apple.iTunes:" + _ID3_TXXX.get(key, key)] = [value.encode("utf-8")]
        if track.lyrics:
            t["©lyr"] = [track.lyrics]
        mp4.save()
        return

    # Vorbis comments (FLAC and OGG).
    audio = {"flac": FLAC, "ogg": OggVorbis, "opus": OggOpus}[track.fmt](file)
    if audio.tags is None:
        audio.add_tags()
    audio.tags.clear()  # start from nothing, also when re-tagging a copied file
    if isinstance(audio, FLAC):
        audio.clear_pictures()
    vc: dict[str, list[str]] = {}
    if track.title is not None:
        vc["TITLE"] = [track.title]
    if track.artists:
        vc["ARTIST"] = track.artists
    if track.album:
        vc["ALBUM"] = [track.album]
    if track.album_artist:
        vc["ALBUMARTIST"] = [track.album_artist]
    if track.track:
        vc["TRACKNUMBER"] = [str(track.track)]
    if track.track_total:
        vc["TRACKTOTAL"] = [str(track.track_total)]
    if track.disc:
        vc["DISCNUMBER"] = [str(track.disc)]
    if track.disc_total:
        vc["DISCTOTAL"] = [str(track.disc_total)]
    if track.year:
        vc["DATE"] = [track.year]
    if track.genre:
        vc["GENRE"] = [track.genre]
    if track.compilation:
        vc["COMPILATION"] = ["1"]
    for key, value in track.extra.items():
        vc[key.upper()] = [value]
    if track.lyrics:
        vc["LYRICS"] = [track.lyrics]
    for key, values in vc.items():
        audio[key] = values

    if cover:
        pic = Picture()
        pic.type = 3
        pic.mime = "image/png"
        pic.desc = "Cover"
        pic.width = pic.height = 64
        pic.depth = 24
        pic.data = cover
        if isinstance(audio, FLAC):
            audio.add_picture(pic)
        else:
            audio["METADATA_BLOCK_PICTURE"] = [base64.b64encode(pic.write()).decode("ascii")]
    audio.save()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--out", type=Path, required=True, help="Output folder (wiped first)")
    args = parser.parse_args(argv)

    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg is None:
        print("ffmpeg not found on PATH.", file=sys.stderr)
        return 1

    out: Path = args.out.resolve()
    if out.exists():
        # Refuse to wipe anything that is not a previously generated test library.
        if any(out.iterdir()) and not (out / "manifest.json").is_file():
            print(f"{out} exists and is not a generated test library; refusing.", file=sys.stderr)
            return 1
        shutil.rmtree(out)
    out.mkdir(parents=True)

    tracks = build_tracks()
    for track in tracks:
        dest = out / track.path
        encode(ffmpeg, track, dest)
        write_tags(track, dest)

    dup_dest = out / DUPLICATE.path
    dup_dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(out / DUPLICATE_SOURCE, dup_dest)
    write_tags(DUPLICATE, dup_dest)
    tracks.append(DUPLICATE)

    manifest = {"tracks": [asdict(t) for t in sorted(tracks, key=lambda t: t.path)]}
    (out / "manifest.json").write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    counts = {f: sum(t.fmt == f for t in tracks) for f in FORMATS}
    print(f"Wrote {len(tracks)} tracks to {out}: {counts}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
