import shutil
from pathlib import Path

import mutagen
import pytest

from app.library.audio_hash import audio_hash

FILES = [
    "Test Tones/2019 - Signal Path/01 Track 1.flac",
    "The Synthetics/2021 - Night Shift/01 Track 1.mp3",
    "Orchestra of Tones/2015 - Two Sides/1-01 Overture.m4a",
    "Compilations/Various Tones Vol. 1/01 Track 1.ogg",
    "Unsorted/opus tone.opus",
]


def _retag(path: Path) -> None:
    audio = mutagen.File(path)  # type: ignore[attr-defined]
    assert audio is not None
    if audio.tags is None:
        audio.add_tags()
    tags = audio.tags
    assert tags is not None
    if path.suffix == ".mp3":
        from mutagen.id3 import TIT2, TXXX

        tags.add(TIT2(encoding=3, text="A brand new, much longer title " * 20))
        tags.add(TXXX(encoding=3, desc="extra", text="x" * 5000))
    elif path.suffix == ".m4a":
        tags["\xa9nam"] = ["A brand new, much longer title " * 20]
        tags["----:com.apple.iTunes:extra"] = [b"x" * 5000]
    else:
        tags["TITLE"] = ["A brand new, much longer title " * 20]
        tags["EXTRA"] = ["x" * 5000]
    audio.save()


@pytest.mark.parametrize("rel", FILES)
async def test_tag_changes_keep_the_hash(test_library: Path, tmp_path: Path, rel: str) -> None:
    copy = tmp_path / Path(rel).name
    shutil.copyfile(test_library / rel, copy)
    before = await audio_hash(copy)
    original_bytes = copy.read_bytes()

    _retag(copy)

    assert copy.read_bytes() != original_bytes  # the file really changed
    assert await audio_hash(copy) == before


async def test_different_audio_gives_a_different_hash(test_library: Path) -> None:
    a = await audio_hash(test_library / "Test Tones/2019 - Signal Path/01 Track 1.flac")
    b = await audio_hash(test_library / "Test Tones/2019 - Signal Path/02 Track 2.flac")
    dup = await audio_hash(test_library / "Duplicates/Carrier (copy).flac")
    assert a != b
    assert a == dup  # same audio, different tags
