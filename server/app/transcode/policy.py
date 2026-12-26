"""When a stream is transcoded, and to what (T9.1, PROJECT.md 6.11).

Pure functions, no I/O. Transcoding happens only when the server switch is on, the client's
policy asks for it, and the source is worth shrinking: lossless files always are, lossy files
only when they are above the target bitrate. Anything else is sent as the original file.
"""

from dataclasses import dataclass
from typing import Literal

Format = Literal["opus", "aac", "mp3"]
Policy = Literal["never", "mobile", "always"]

# Target format: (file extension, media type, label).
FORMATS: dict[str, tuple[str, str, str]] = {
    "opus": ("opus", "audio/ogg", "Opus"),
    "aac": ("m4a", "audio/mp4", "AAC"),
    "mp3": ("mp3", "audio/mpeg", "MP3"),
}
BITRATES = (96, 128, 160, 192, 256, 320)
LOSSLESS = {"flac", "wav", "aif", "aiff", "wv", "ape", "alac"}
# Subsonic `format` values Krill can produce. "raw" means the original file.
SUBSONIC_FORMATS: dict[str, str] = {"opus": "opus", "aac": "aac", "m4a": "aac", "mp3": "mp3"}
SUBSONIC_KBPS = (32, 320)


@dataclass(frozen=True)
class Target:
    format: str
    kbps: int

    @property
    def variant(self) -> str:
        """The target as it travels in signed stream URLs, e.g. "opus-160"."""
        return f"{self.format}-{self.kbps}"

    @classmethod
    def parse(cls, variant: str) -> "Target | None":
        fmt, _, kbps = variant.partition("-")
        if fmt not in FORMATS or not kbps.isdigit():
            return None
        n = int(kbps)
        return cls(fmt, n) if SUBSONIC_KBPS[0] <= n <= SUBSONIC_KBPS[1] else None


def is_lossless(fmt: str, codec: str | None) -> bool:
    return fmt in LOSSLESS or codec == "alac"


def worth_it(fmt: str, codec: str | None, bitrate: int | None, target: Target) -> bool:
    """Lossless sources always; lossy ones only above the target. An unknown lossy bitrate
    keeps the original, since it may already be at or below the target."""
    if is_lossless(fmt, codec):
        return True
    return bitrate is not None and bitrate > target.kbps * 1000


def resolve(
    *,
    enabled: bool,
    policy: Policy,
    metered: bool,
    fmt: str,
    codec: str | None,
    bitrate: int | None,
    target: Target,
) -> Target | None:
    """The transcode a Krill client gets for a track, or None for the original file.

    `metered` is the client's report that it is on mobile data; only the "mobile" policy uses it.
    """
    if not enabled or policy == "never" or (policy == "mobile" and not metered):
        return None
    return target if worth_it(fmt, codec, bitrate, target) else None


def resolve_subsonic(
    *,
    enabled: bool,
    format_param: str | None,
    max_bitrate: int,
    default: Target,
    fmt: str,
    codec: str | None,
    bitrate: int | None,
) -> Target | None:
    """The transcode for a Subsonic `stream` call (T9.4), or None for the original file.

    `format=raw`, no format and no bit rate limit, or transcoding switched off on the server
    all give the original. A format Krill cannot produce falls back to the server's default
    format when a limit was given. `maxBitRate` is in kbps (0 means no limit) and is clamped
    to 32-320; without one, the server's default bitrate is the target.
    """
    asked = (format_param or "").strip().lower()
    if not enabled or asked == "raw":
        return None
    want = SUBSONIC_FORMATS.get(asked)
    if want is None and max_bitrate <= 0:
        return None
    kbps = (
        max(SUBSONIC_KBPS[0], min(SUBSONIC_KBPS[1], max_bitrate))
        if max_bitrate > 0
        else default.kbps
    )
    target = Target(want or default.format, kbps)
    return target if worth_it(fmt, codec, bitrate, target) else None
