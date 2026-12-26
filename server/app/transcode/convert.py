"""Converting library files to another format (MusicBee's "Convert"), the ffmpeg side.

Pure functions, no I/O: the formats and qualities on offer, and the ffmpeg command for one file.
The file write itself (temp file, tags, cover, verify, rename, change log) is in
`app/library/writer.py`, like every other write to the music folder.

ffmpeg writes audio only (`-map_metadata -1`, no pictures); Krill copies the tags and cover with
its own tag writer afterwards, so they map between formats the same way edits do.
"""

from dataclasses import dataclass
from pathlib import Path
from typing import Literal

Format = Literal["mp3", "aac", "opus", "vorbis", "flac", "alac"]


@dataclass(frozen=True)
class FormatSpec:
    label: str
    suffix: str
    codec: str  # the reader's codec name for files already in this format
    qualities: tuple[str, ...]  # first is the default
    lossless: bool = False


FORMATS: dict[str, FormatSpec] = {
    "mp3": FormatSpec("MP3", ".mp3", "mp3", ("320", "256", "192", "128", "v0", "v2")),
    "aac": FormatSpec("AAC (.m4a)", ".m4a", "aac", ("256", "320", "192", "128")),
    "opus": FormatSpec("Opus", ".opus", "opus", ("160", "192", "128", "96", "256")),
    "vorbis": FormatSpec("Ogg Vorbis", ".ogg", "vorbis", ("q6", "q8", "q5", "q4", "q10")),
    "flac": FormatSpec("FLAC", ".flac", "flac", ("8", "5", "0"), lossless=True),
    "alac": FormatSpec("Apple Lossless (.m4a)", ".m4a", "alac", ("lossless",), lossless=True),
}

# The never-up rule's steps, per lossy format: (quality, nominal kbps). The CBR steps are the
# MPEG-1 Layer III bitrates, which libmp3lame needs and the AAC and Opus encoders take as well.
_CBR = (32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320)
STEPS: dict[str, tuple[tuple[str, int], ...]] = {
    "mp3": tuple((str(k), k) for k in _CBR),
    "aac": tuple((str(k), k) for k in _CBR),
    "opus": tuple((str(k), k) for k in _CBR),
    "vorbis": tuple(
        (f"q{i}", k) for i, k in enumerate((64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 500))
    ),
}
_VBR_KBPS = {"v0": 245, "v2": 190}  # LAME's typical average for its VBR presets
# Reader codec names of lossless formats: higher than any lossy target.
LOSSLESS_CODECS = frozenset(
    {"flac", "alac", "wave", "aiff", "wavpack", "monkeysaudio", "trueaudio", "optimfrog", "dsf"}
)
# A read bitrate is an average a little either side of the nominal one (160 kbps AAC can read
# as 158 or 163), so a source counts as a step it is within this much of.
_SLACK = 1.05


class ConvertError(ValueError):
    """A format or quality Krill does not offer; the message is shown to the user."""


@dataclass(frozen=True)
class Target:
    format: str
    quality: str

    @classmethod
    def of(cls, format: str, quality: str | None = None) -> "Target":
        spec = FORMATS.get(format)
        if spec is None:
            raise ConvertError(f"Krill cannot convert to {format!r}.")
        quality = quality or spec.qualities[0]
        # A never-up plan item can carry any step below the qualities on offer.
        if quality not in spec.qualities and quality not in dict(STEPS.get(format, ())):
            raise ConvertError(f"{spec.label} does not offer quality {quality!r}.")
        return cls(format, quality)

    @property
    def spec(self) -> FormatSpec:
        return FORMATS[self.format]

    @property
    def label(self) -> str:
        q = self.quality
        if self.format == "mp3" and q.startswith("v"):
            return f"MP3 VBR V{q[1:]}"
        if self.format == "vorbis":
            return f"Ogg Vorbis quality {q[1:]}"
        if self.format == "flac":
            return f"FLAC level {q}"
        if self.spec.lossless:
            return self.spec.label
        return f"{self.spec.label} {q} kbps"

    @property
    def kbps(self) -> int | None:
        """Nominal bitrate; None for lossless formats."""
        if self.spec.lossless:
            return None
        return _VBR_KBPS.get(self.quality) or dict(STEPS[self.format])[self.quality]

    def never_up(self, codec: str | None, bitrate: int | None) -> "Target | None":
        """This target as the never-up rule gives it for a source file (bitrate in bits/s): the
        same for a lossless source or one at or above the target's bitrate, else capped at the
        source's own bitrate, rounded down to this format's next step. None when converting
        could only go up: a lossy source into a lossless format, or a bitrate that is unknown
        or below the lowest step."""
        if (codec or "").lower() in LOSSLESS_CODECS:
            return self
        top = self.kbps
        if top is None or not bitrate:
            return None
        source = bitrate / 1000 * _SLACK
        if source >= top:
            return self
        fits = [q for q, k in STEPS[self.format] if k <= source]
        return Target(self.format, fits[-1]) if fits else None

    def same_as(self, suffix: str, codec: str | None) -> bool:
        """Whether a file is already in this format (its quality is not checked)."""
        return (
            suffix.lower() == self.spec.suffix
            and (codec or self.spec.codec).lower() == self.spec.codec
        )


def _codec_args(t: Target, sample_rate: int | None) -> list[str]:
    q = t.quality
    rate: list[str] = []
    # Lossy encoders take at most 48 kHz; hi-res sources are resampled to the 44.1/48 family.
    if t.format in {"mp3", "aac", "vorbis"} and sample_rate and sample_rate > 48000:
        rate = ["-ar", "48000" if sample_rate % 48000 == 0 else "44100"]
    match t.format:
        case "mp3":
            quality = ["-q:a", q[1:]] if q.startswith("v") else ["-b:a", f"{q}k"]
            return ["-c:a", "libmp3lame", *quality, "-id3v2_version", "3", *rate]
        case "aac":
            return ["-c:a", "aac", "-b:a", f"{q}k", "-movflags", "+faststart", *rate]
        case "opus":
            return ["-c:a", "libopus", "-b:a", f"{q}k", "-vbr", "on", "-ar", "48000"]
        case "vorbis":
            return ["-c:a", "libvorbis", "-q:a", q[1:], *rate]
        case "flac":
            return ["-c:a", "flac", "-compression_level", q]
        case _:  # alac
            return ["-c:a", "alac"]


def ffmpeg_args(
    ffmpeg: str, src: Path, dest: Path, t: Target, sample_rate: int | None
) -> list[str]:
    """Encode the first audio stream of `src` into `dest`, with no tags or pictures."""
    return [
        ffmpeg,
        "-nostdin",
        "-v",
        "error",
        "-y",
        "-i",
        str(src),
        "-map",
        "0:a:0",
        "-map_metadata",
        "-1",
        *_codec_args(t, sample_rate),
        str(dest),
    ]
