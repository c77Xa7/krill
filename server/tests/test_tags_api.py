"""Tag editing API (T2.3) and history/undo endpoints."""

from pathlib import Path
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app import settings_service
from app.jobs import worker
from app.library.models import Track
from app.library.reader import read_file
from tests.conftest import pick


async def finish(authed: AsyncClient, job: dict[str, Any]) -> dict[str, Any]:
    assert await worker.run_once("test") is True
    r = await authed.get(f"/api/jobs/{job['id']}")
    return r.json()


async def edit(authed: AsyncClient, track_id: int, changes: dict[str, Any]) -> dict[str, Any]:
    r = await authed.post(f"/api/tracks/{track_id}/tags", json={"changes": changes})
    assert r.status_code == 202, r.text
    return await finish(authed, r.json())


async def test_edit_standard_custom_and_multi_value_fields(
    authed: AsyncClient, music: Path, scanned: dict[str, Track]
) -> None:
    track = pick(scanned, "flac")
    tid, path = track.id, music / track.relative_path
    job = await edit(
        authed,
        tid,
        {
            "Title": ["Edited"],
            "genre": ["Jazz", "Funk"],
            "Mood Board": ["calm"],
            "date": ["1999-12-31"],
            "discnumber": ["2"],
            "comment": [],
        },
    )
    assert job["status"] == "done", job
    assert set(job["result"]["changed"]) >= {"date", "discnumber", "genre", "mood_board", "title"}
    info = read_file(path)
    assert (info.title, info.genres, info.date, info.disc_no) == (
        "Edited",
        ["Jazz", "Funk"],
        "1999-12-31",
        2,
    )
    assert info.tags["mood_board"] == ["calm"]

    detail = (await authed.get(f"/api/tracks/{tid}")).json()
    assert detail["title"] == "Edited" and detail["genres"] == ["Jazz", "Funk"]

    history = (await authed.get(f"/api/tracks/{tid}/history")).json()
    assert len(history) == 1 and history[0]["source"] == "user"
    fields = {c["field"]: c for c in history[0]["changes"]}
    assert fields["title"]["new_value"] == ["Edited"]

    page = (await authed.get("/api/history")).json()
    assert page["items"][0]["id"] == history[0]["id"]

    undo = await authed.post(f"/api/change-sets/{history[0]['id']}/undo")
    assert undo.status_code == 202
    assert (await finish(authed, undo.json()))["status"] == "done"
    assert read_file(path).title == track.title
    again = await authed.post(f"/api/change-sets/{history[0]['id']}/undo")
    assert again.status_code == 409


@pytest.mark.parametrize(
    ("changes", "message"),
    [
        ({"tracknumber": ["0"]}, "whole number"),
        ({"tracknumber": ["3/12"]}, "whole number"),
        ({"bpm": ["fast"]}, "bpm"),
        ({"date": ["2021-02-30"]}, "not a real date"),
        ({"date": ["21/02/2021"]}, "YYYY"),
        ({"title": ["a" * 1001]}, "at most 1000"),
        ({"title": ["one", "two"]}, None),  # multi-value title is allowed
        ({"date": ["2001", "2002"]}, None),  # an album of several years can keep them all
        ({"date": ["2001", "02"]}, "YYYY"),
        ({"tracknumber": ["1", "2"]}, "one value"),
        ({"rating": ["5"]}, "cannot be edited"),
        ({"POPM:MusicBee": ["196"]}, "cannot be edited"),
        ({"../etc": ["x"]}, "valid field name"),
        ({"title": ["bad\x07bell"]}, "control characters"),
        ({}, "Nothing to change"),
    ],
)
async def test_validation(
    authed: AsyncClient, scanned: dict[str, Track], changes: dict[str, Any], message: str | None
) -> None:
    track = pick(scanned, "mp3")
    r = await authed.post(f"/api/tracks/{track.id}/tags", json={"changes": changes})
    if message is None:
        assert r.status_code == 202, r.text
    else:
        assert r.status_code == 422, r.text
        assert message in r.text


async def test_read_only_mode_refuses_at_the_api(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track]
) -> None:
    await settings_service.set_value(db, "library.read_only", True)
    await db.commit()
    track = pick(scanned, "mp3")
    r = await authed.post(f"/api/tracks/{track.id}/tags", json={"changes": {"title": ["x"]}})
    assert r.status_code == 409 and "read-only" in r.json()["detail"]
    settings = (await authed.get("/api/library/settings")).json()
    assert settings["read_only"] is True


async def test_failed_write_shows_the_reason(
    authed: AsyncClient, scanned: dict[str, Track]
) -> None:
    track = pick(scanned, "ogg")
    job = await edit(authed, track.id, {"title": [track.title]})
    assert job["status"] == "failed"
    assert job["error"] == "The file already has these values."


async def test_unknown_track_and_change_set(authed: AsyncClient) -> None:
    assert (
        await authed.post("/api/tracks/999/tags", json={"changes": {"title": ["x"]}})
    ).status_code == 404
    assert (await authed.post("/api/change-sets/999/undo")).status_code == 404
    assert (await authed.post("/api/jobs/999/undo")).status_code == 404
