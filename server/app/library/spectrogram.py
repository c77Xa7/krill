"""A track's spectrogram (More info): frequency up, time across, drawn by ffmpeg.

It only reads the file. The image has no axes: clients draw their own from the track's sample rate,
as its top edge is half of that.
"""

import asyncio
import contextlib
import shutil
from pathlib import Path

SIZE = "1024x512"
# ffmpeg keeps all the audio it draws in memory (about 100 MB for these ten minutes in mono), so a
# DJ mix is drawn from its first ten minutes. web/src/features/tags/spectrogram.ts has it too.
MAX_SECONDS = 600
TIMEOUT = 60
_slots = asyncio.Semaphore(2)


class SpectrogramError(Exception):
    """No image; the message is shown to the user."""


async def render(path: Path) -> bytes:
    """The spectrogram as a JPEG."""
    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg is None:
        raise SpectrogramError("ffmpeg is not installed on the server.")
    async with _slots:
        proc = await asyncio.create_subprocess_exec(
            ffmpeg, "-nostdin", "-v", "error", "-t", str(MAX_SECONDS), "-i", str(path),
            "-filter_complex",
            f"[0:a:0]aformat=channel_layouts=mono,showspectrumpic=s={SIZE}:legend=0",
            "-frames:v", "1", "-c:v", "mjpeg", "-q:v", "3", "-f", "image2pipe", "-",
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
        )  # fmt: skip
        try:
            out, err = await asyncio.wait_for(proc.communicate(), TIMEOUT)
        except TimeoutError:
            raise SpectrogramError("Reading the file took too long.") from None
        finally:
            if proc.returncode is None:
                with contextlib.suppress(ProcessLookupError):
                    proc.kill()
                await proc.wait()
    if proc.returncode != 0 or not out:
        why = err.decode("utf-8", "replace").strip().splitlines()
        raise SpectrogramError(f"ffmpeg could not read the audio ({(why or ['no audio'])[-1]}).")
    return out
