"""A track's spectrogram (More info): a JPEG drawn by ffmpeg, never a change to the file."""

import io
from pathlib import Path

import pytest
from httpx import AsyncClient
from PIL import Image

from app.library.models import Track
from tests.conftest import pick


@pytest.mark.parametrize("fmt", ["mp3", "flac", "m4a", "ogg"])
async def test_spectrogram(
    authed: AsyncClient, scanned: dict[str, Track], music: Path, fmt: str
) -> None:
    t = pick(scanned, fmt)
    path = music / t.relative_path
    before = (path.stat().st_size, path.stat().st_mtime)
    r = await authed.get(f"/api/tracks/{t.id}/spectrogram")
    assert r.status_code == 200, r.text
    assert r.headers["content-type"] == "image/jpeg"
    assert Image.open(io.BytesIO(r.content)).size == (1024, 512)
    assert (path.stat().st_size, path.stat().st_mtime) == before


async def test_spectrogram_refusals(
    authed: AsyncClient, scanned: dict[str, Track], music: Path
) -> None:
    assert (await authed.get("/api/tracks/999999/spectrogram")).status_code == 404
    t = pick(scanned, "mp3")
    (music / t.relative_path).write_bytes(b"not audio")
    r = await authed.get(f"/api/tracks/{t.id}/spectrogram")
    assert r.status_code == 409 and "could not read the audio" in r.json()["detail"]
    authed.headers.pop("Authorization")
    assert (await authed.get(f"/api/tracks/{t.id}/spectrogram")).status_code == 401
