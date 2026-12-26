"""Shoutcast/Icecast in-band metadata (ICY): strip it from the audio and read StreamTitle.

With `Icy-MetaData: 1` the server sends `icy-metaint` bytes of audio, then one length byte
(times 16), then that many bytes of metadata such as `StreamTitle='Artist - Title';`, repeated.
"""

import re

_TITLE = re.compile(rb"StreamTitle='(.*?)';", re.S)


def stream_title(meta: bytes) -> str | None:
    m = _TITLE.search(meta.rstrip(b"\0"))
    if m is None:
        return None
    raw = m.group(1)
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        text = raw.decode("latin-1")
    return text.strip()[:500] or None


class IcyStripper:
    """Feed it chunks of an ICY response; get the audio back and any titles seen."""

    def __init__(self, metaint: int) -> None:
        self.metaint = metaint
        self.audio_left = metaint
        self.meta_left: int | None = None  # None: in audio; -1: next byte is the length
        self.meta = bytearray()

    def feed(self, chunk: bytes) -> tuple[bytes, list[str]]:
        out = bytearray()
        titles: list[str] = []
        i, n = 0, len(chunk)
        while i < n:
            if self.meta_left is None:
                take = min(self.audio_left, n - i)
                out += chunk[i : i + take]
                i += take
                self.audio_left -= take
                if self.audio_left == 0:
                    self.meta_left = -1
            elif self.meta_left == -1:
                self.meta_left = chunk[i] * 16
                self.meta = bytearray()
                i += 1
                if self.meta_left == 0:
                    self.meta_left, self.audio_left = None, self.metaint
            else:
                take = min(self.meta_left, n - i)
                self.meta += chunk[i : i + take]
                i += take
                self.meta_left -= take
                if self.meta_left == 0:
                    if (t := stream_title(bytes(self.meta))) is not None:
                        titles.append(t)
                    self.meta_left, self.audio_left = None, self.metaint
        return bytes(out), titles
