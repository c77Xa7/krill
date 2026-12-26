import shutil
from collections import Counter
from pathlib import Path
from types import ModuleType

import mutagen
import pytest

from tests.conftest import load_generator

pytestmark = pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg not installed")


def _load() -> ModuleType:
    return load_generator()


def _tags(root: Path) -> dict[str, dict[str, str]]:
    out: dict[str, dict[str, str]] = {}
    for f in sorted(root.rglob("*")):
        if f.suffix in {".mp3", ".flac", ".m4a", ".ogg", ".opus"}:
            audio = mutagen.File(f)  # type: ignore[attr-defined]
            assert audio is not None, f
            tags = audio.tags or {}
            out[f.relative_to(root).as_posix()] = {
                str(k): repr(tags[k]) for k in sorted(tags.keys())
            }
    return out


def test_generator_is_deterministic_and_covers_all_formats(tmp_path: Path) -> None:
    gen = _load()
    a, b = tmp_path / "a", tmp_path / "b"
    assert gen.main(["--out", str(a)]) == 0
    assert gen.main(["--out", str(b)]) == 0

    tags_a = _tags(a)
    assert tags_a == _tags(b)
    assert (a / "manifest.json").read_bytes() == (b / "manifest.json").read_bytes()

    formats = Counter(Path(p).suffix for p in tags_a)
    assert len(tags_a) >= 30
    assert set(formats) == {".mp3", ".flac", ".m4a", ".ogg", ".opus"}


def test_generator_refuses_to_wipe_unknown_folder(tmp_path: Path) -> None:
    (tmp_path / "my-music").mkdir()
    (tmp_path / "my-music" / "song.mp3").write_bytes(b"precious")
    assert _load().main(["--out", str(tmp_path / "my-music")]) == 1
    assert (tmp_path / "my-music" / "song.mp3").read_bytes() == b"precious"
