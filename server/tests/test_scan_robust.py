"""Unusual files never fail a whole scan (the 45k-library failure, Dec 2026)."""

from pathlib import Path
from typing import Any

import pytest
from mutagen.id3 import ID3, TXXX
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.jobs import worker
from app.library import jobs as library_jobs
from app.library.models import LibraryRoot, ScanError
from app.library.reader import TrackInfo, read_file
from tests.test_scan import last_run, run_job, tracks

A, B = "11111111-2222-3333-4444-555555555555", "66666666-7777-8888-9999-000000000000"


def test_joined_musicbrainz_ids_keep_the_first(music: Path) -> None:
    path = next(music.rglob("*.mp3"))
    id3 = ID3(path)
    id3.add(TXXX(encoding=3, desc="MusicBrainz Artist Id", text=[f"{A}/{B}"]))
    id3.add(TXXX(encoding=3, desc="MusicBrainz Album Id", text=["not-an-id"]))
    id3.save()
    info = read_file(path)
    assert info.mb_artist_id == A
    assert info.mb_release_id is None
    assert info.tags["musicbrainz_artistid"] == [f"{A}/{B}"]  # the tag itself is kept as written


async def test_a_file_the_database_rejects_becomes_a_scan_error(
    db: AsyncSession, root: LibraryRoot, music: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    bad = sorted(p.relative_to(music).as_posix() for p in music.rglob("*.flac"))[0]
    real = library_jobs.read_file

    def reader(path: Path) -> TrackInfo:
        info = real(path)
        if path.as_posix().endswith(bad):
            info.format = "x" * 40  # longer than the column allows
        return info

    monkeypatch.setattr(library_jobs, "read_file", reader)
    await run_job(db, "scan", {"root_id": root.id})

    run = await last_run(db)
    assert run.status == "done"
    assert run.error_count == 1
    error = (await db.execute(select(ScanError))).scalar_one()
    assert error.relative_path == bad and "Could not be stored" in error.error
    indexed = await tracks(db)
    assert bad not in indexed
    audio = [
        p
        for p in music.rglob("*")
        if p.suffix.lower() in {".mp3", ".flac", ".m4a", ".ogg", ".opus"}
    ]
    assert len(indexed) == len(audio) - 1


def test_job_errors_are_one_short_line() -> None:
    class Orig(Exception):
        pass

    class Wrapped(Exception):
        orig: Any = Orig("value too long for type character varying(64)")

    e = Wrapped("INSERT INTO tracks ... " + "x" * 100_000)
    assert worker.short_error(e) == "Orig: value too long for type character varying(64)"
    long = worker.short_error(ValueError("y" * 5000))
    assert len(long) == 500 and "\n" not in long
