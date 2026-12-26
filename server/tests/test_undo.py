"""Change log and undo (T2.2)."""

import os
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.jobs import queue
from app.jobs.context import JobContext, JobFailed
from app.library import edits
from app.library.audio_hash import audio_hash
from app.library.models import ChangeSet, Track
from app.library.reader import read_file
from tests.conftest import pick
from tests.test_writer import FORMATS


async def run(db: AsyncSession, job_type: str, payload: dict[str, Any]) -> dict[str, Any]:
    job = await queue.enqueue(db, job_type, payload)
    await db.commit()
    handler = edits.write_tags_job if job_type == "write_tags" else edits.undo_job
    return await handler(JobContext(job.id, payload))


@pytest.mark.parametrize("fmt", FORMATS)
async def test_undo_restores_exact_previous_values(
    db: AsyncSession, music: Path, scanned: dict[str, Track], fmt: str
) -> None:
    track = pick(scanned, fmt)
    path = music / track.relative_path
    original = read_file(path)
    hash_before = await audio_hash(path)

    done = await run(
        db,
        "write_tags",
        {
            "track_id": track.id,
            "changes": {
                "title": ["Changed"],
                "artist": ["One", "Two"],
                "album": None,
                "krill_writer_note": ["note"],
                "tracknumber": ["9"],
            },
        },
    )
    assert read_file(path).title == "Changed"

    await run(db, "undo", {"change_set_id": done["change_set_id"]})
    restored = read_file(path)
    assert restored.tags == original.tags
    assert (restored.track_no, restored.track_total) == (original.track_no, original.track_total)
    assert restored.has_embedded_art == original.has_embedded_art
    assert await audio_hash(path) == hash_before

    db.expire_all()
    cs = await db.get(ChangeSet, done["change_set_id"])
    assert cs is not None and cs.undone_by_id is not None
    undo = await db.get(ChangeSet, cs.undone_by_id)
    assert undo is not None and undo.source == "undo"


async def test_undo_refuses_when_the_file_changed_since(
    db: AsyncSession, music: Path, scanned: dict[str, Track]
) -> None:
    track = pick(scanned, "flac")
    first = await run(db, "write_tags", {"track_id": track.id, "changes": {"title": ["A"]}})
    await run(db, "write_tags", {"track_id": track.id, "changes": {"title": ["B"]}})

    with pytest.raises(JobFailed, match="changed since this edit"):
        await run(db, "undo", {"change_set_id": first["change_set_id"]})
    assert read_file(music / track.relative_path).title == "B"


async def test_undo_refuses_after_an_outside_change(
    db: AsyncSession, music: Path, scanned: dict[str, Track]
) -> None:
    track = pick(scanned, "mp3")
    done = await run(db, "write_tags", {"track_id": track.id, "changes": {"title": ["A"]}})
    path = music / track.relative_path
    st = path.stat()
    os.utime(path, (st.st_atime, st.st_mtime + 5))
    with pytest.raises(JobFailed, match="changed outside Krill"):
        await run(db, "undo", {"change_set_id": done["change_set_id"]})


async def test_undo_twice_is_refused(db: AsyncSession, scanned: dict[str, Track]) -> None:
    track = pick(scanned, "ogg")
    done = await run(db, "write_tags", {"track_id": track.id, "changes": {"title": ["A"]}})
    await run(db, "undo", {"change_set_id": done["change_set_id"]})
    with pytest.raises(JobFailed, match="already undone"):
        await run(db, "undo", {"change_set_id": done["change_set_id"]})


async def test_undo_a_whole_job(db: AsyncSession, music: Path, scanned: dict[str, Track]) -> None:
    """A job that wrote several tracks (as batch jobs will) is undone in one go."""
    from app.library import writer

    picked = [pick(scanned, f) for f in ("mp3", "flac", "m4a")]
    originals = {t.id: read_file(music / t.relative_path).tags for t in picked}
    paths = {t.id: music / t.relative_path for t in picked}
    job_id = (await queue.enqueue(db, "batch_test")).id
    await db.commit()  # as a real job: it is in the database before it runs
    for t in picked:
        await writer.write_tags(db, t, {"genre": ["Batch"]}, source="batch", job_id=job_id)
    await db.commit()

    result = await run(db, "undo", {"job_id": job_id})
    assert result == {"undone": 3, "failed": []}
    for tid, tags in originals.items():
        assert read_file(paths[tid]).tags == tags
    db.expire_all()
    left = (
        await db.execute(
            select(ChangeSet).where(ChangeSet.job_id == job_id, ChangeSet.undone_by_id.is_(None))
        )
    ).first()
    assert left is None


async def test_write_job_reports_writer_errors(db: AsyncSession, scanned: dict[str, Track]) -> None:
    track = pick(scanned, "opus")
    with pytest.raises(JobFailed, match="already has these values"):
        await run(
            db, "write_tags", {"track_id": track.id, "changes": {"title": [track.title or ""]}}
        )
