from pathlib import Path
from typing import Any

import pytest

from app.library.reader import ReadError, read_file


def test_every_generated_file_reads_with_expected_values(
    test_library: Path, manifest: list[dict[str, Any]]
) -> None:
    for expected in manifest:
        info = read_file(test_library / expected["path"])
        where = expected["path"]
        assert info.format == expected["fmt"], where
        assert info.title == expected["title"], where
        assert info.artists == expected["artists"], where
        assert info.album == expected["album"], where
        assert info.album_artist == expected["album_artist"], where
        assert info.track_no == expected["track"], where
        assert info.track_total == expected["track_total"], where
        assert info.disc_no == expected["disc"], where
        assert info.disc_total == expected["disc_total"], where
        assert info.year == (int(expected["year"]) if expected["year"] else None), where
        assert info.genre == expected["genre"], where
        assert info.compilation == expected["compilation"], where
        assert info.has_embedded_art == (expected["cover"] is not None), where
        assert info.has_lyrics == (expected["lyrics"] is not None), where
        assert info.duration and 2.5 < info.duration < 3.5, where
        assert info.sample_rate in (44100, 48000), where
        assert info.channels == 1, where
        assert info.codec, where
        for key, value in expected["extra"].items():
            assert info.tags.get(key) == [value], f"{where}: {key}"


def test_rich_tags_map_to_columns(test_library: Path) -> None:
    for rel in (
        "Test Tones/2019 - Signal Path/01 Track 1.flac",
        "The Synthetics/2021 - Night Shift/01 Track 1.mp3",
        "Orchestra of Tones/2015 - Two Sides/1-01 Overture.m4a",
    ):
        info = read_file(test_library / rel)
        assert info.mb_recording_id == "0f4b8e2a-1111-4c3d-9e8f-000000000001", rel
        assert info.mb_release_id == "0f4b8e2a-2222-4c3d-9e8f-000000000002", rel
        assert info.mb_artist_id == "0f4b8e2a-3333-4c3d-9e8f-000000000003", rel
        assert info.rg_track_gain == -6.5, rel
        assert info.rg_album_peak == pytest.approx(0.999969), rel


def test_technical_info(test_library: Path) -> None:
    flac = read_file(test_library / "Test Tones/2019 - Signal Path/02 Track 2.flac")
    assert (flac.codec, flac.bit_depth) == ("flac", 16)
    assert read_file(test_library / "Unsorted/opus tone.opus").codec == "opus"
    m4a = read_file(test_library / "Orchestra of Tones/2015 - Two Sides/2-01 Scherzo.m4a")
    assert m4a.codec == "aac" and m4a.bitrate


def test_compilation_and_multi_value_artists(test_library: Path) -> None:
    info = read_file(test_library / "Compilations/Various Tones Vol. 1/04 Track 4.ogg")
    assert info.compilation
    assert info.artists == ["Gamma Delay", "Delta Reverb", "Alpha Oscillator"]
    assert info.artist == "Gamma Delay; Delta Reverb; Alpha Oscillator"


@pytest.mark.parametrize(
    ("name", "content"),
    [
        ("empty.mp3", b""),
        ("noise.flac", b"fLaC" + b"\x00" * 10),
        ("garbage.m4a", b"\x00\x01not really an mp4 file" * 4),
        ("text.ogg", b"OggS but not really"),
    ],
)
def test_corrupt_files_raise_read_error(tmp_path: Path, name: str, content: bytes) -> None:
    f = tmp_path / name
    f.write_bytes(content)
    with pytest.raises(ReadError):
        read_file(f)
