import importlib.util
import os
import shutil
import sys
from pathlib import Path

import mutagen
import pytest
from mutagen.id3 import POPM
from mutagen.mp4 import MP4FreeForm

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "inspect_tags.py"
FILES = {
    "mp3": "The Synthetics/2021 - Night Shift/01 Track 1.mp3",
    "flac": "Test Tones/2019 - Signal Path/01 Track 1.flac",
    "m4a": "Orchestra of Tones/2015 - Two Sides/1-01 Overture.m4a",
    "ogg": "Compilations/Various Tones Vol. 1/01 Track 1.ogg",
}


def load():  # type: ignore[no-untyped-def]
    spec = importlib.util.spec_from_file_location("inspect_tags", SCRIPT)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def add_ratings(path: Path) -> None:
    audio = mutagen.File(path)  # type: ignore[attr-defined]
    assert audio is not None and audio.tags is not None
    if path.suffix == ".mp3":
        audio.tags.add(POPM(email="MusicBee", rating=196, count=7))
    elif path.suffix == ".m4a":
        audio.tags["----:com.apple.iTunes:RATING"] = [MP4FreeForm(b"80")]
    else:
        audio.tags["RATING"] = ["80"]
    audio.save()


def test_dumps_every_format_and_never_writes(
    test_library: Path, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    copies = []
    for rel in FILES.values():
        copy = tmp_path / Path(rel).name
        shutil.copyfile(test_library / rel, copy)
        add_ratings(copy)
        copies.append(copy)
    before = {p: (p.read_bytes(), os.stat(p).st_mtime_ns) for p in copies}

    assert load().main([str(p) for p in copies]) == 0

    out = capsys.readouterr().out
    assert "POPM:MusicBee: email='MusicBee' rating=196 count=7" in out
    assert "RATING='80'" in out  # Vorbis comment (FLAC and Ogg)
    assert "'----:com.apple.iTunes:RATING': [freeform(format=1) '80']" in out
    assert "TXXX:krill_test_custom" in out
    assert "covr: ['<135 bytes" in out or "covr: ['<" in out
    for p, (data, mtime) in before.items():
        assert (p.read_bytes(), os.stat(p).st_mtime_ns) == (data, mtime)


def test_reports_unreadable_files(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    bad = tmp_path / "bad.mp3"
    bad.write_bytes(b"nope")
    assert load().main([str(bad), str(tmp_path / "missing.flac")]) == 1
    assert capsys.readouterr().out.count("ERROR") == 2
