"""Changes made offline on Android and sent later (T11.4): the latest change wins, both values
are logged."""

from datetime import UTC, datetime, timedelta
from pathlib import Path

from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.library.models import ChangeSet, PersonalMetadata, TagChange, Track
from app.library.reader import read_file
from tests.conftest import pick
from tests.test_personal import run_queued


def iso(dt: datetime) -> str:
    return dt.isoformat()


async def put(authed: AsyncClient, track_id: int, **body: object) -> dict[str, object]:
    r = await authed.put(f"/api/tracks/{track_id}/personal", json=body)
    assert r.status_code == 200, r.text
    return r.json()


async def logged(
    db: AsyncSession, track_id: int, source: str
) -> list[tuple[str, list[str] | None, list[str] | None]]:
    db.expire_all()
    rows = await db.execute(
        select(TagChange.field, TagChange.old_value, TagChange.new_value)
        .join(ChangeSet, ChangeSet.id == TagChange.change_set_id)
        .where(ChangeSet.track_id == track_id, ChangeSet.source == source)
        .order_by(TagChange.id)
    )
    return [(f, o, n) for f, o, n in rows.all()]


async def test_newer_offline_change_wins_and_logs_both_values(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track]
) -> None:
    tid = pick(scanned, "flac").id
    await put(authed, tid, loved=False)  # loved is stored in the database by default
    await put(authed, tid, loved=True)  # on the server, now
    later = datetime.now(UTC) + timedelta(seconds=1)  # made offline after that

    body = await put(authed, tid, loved=False, changed_at=iso(later))
    assert body["kept_server"] == []
    assert body["values"]["loved"] is False  # type: ignore[index]
    assert await logged(db, tid, "offline") == [("loved", ["1"], None)]
    pm = await db.scalar(select(PersonalMetadata).where(PersonalMetadata.track_id == tid))
    assert pm is not None and pm.loved_changed_at == later


async def test_older_offline_change_keeps_the_server_value(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track]
) -> None:
    tid = pick(scanned, "mp3").id
    earlier = datetime.now(UTC) - timedelta(hours=1)  # rated offline an hour ago...
    await put(authed, tid, loved=True)  # ...but loved changed on the server since

    body = await put(authed, tid, loved=False, changed_at=iso(earlier))
    assert body["kept_server"] == ["loved"]
    assert body["values"]["loved"] is True  # type: ignore[index]
    assert body["job"] is None
    # Both values in the change log: old is the offline value, new the one kept.
    assert await logged(db, tid, "offline") == [("loved", None, ["1"])]

    # A field the server has not changed since still applies from the same request.
    body = await put(authed, tid, loved=False, rating=60, changed_at=iso(earlier))
    assert body["kept_server"] == ["loved"]
    assert body["job"]["type"] == "personal_write"  # type: ignore[index]  # rating is "both"


async def test_offline_rating_in_files_goes_through_the_safe_write(
    authed: AsyncClient, db: AsyncSession, music: Path, scanned: dict[str, Track]
) -> None:
    track = pick(scanned, "ogg")
    tid, path = track.id, music / track.relative_path
    at = datetime.now(UTC) - timedelta(minutes=3)
    body = await put(authed, tid, rating=80, changed_at=iso(at))  # rating is "both"
    assert body["job"]["type"] == "personal_write"  # type: ignore[index]
    jobs = await run_queued(db)
    assert all(j.status == "done" for j in jobs), [j.error for j in jobs]
    assert read_file(path).tags["rating"] == ["80"]
    pm = await db.scalar(select(PersonalMetadata).where(PersonalMetadata.track_id == tid))
    assert pm is not None and pm.rating == 80 and pm.rating_changed_at == at

    # The same value sent again from another offline phone, older: nothing to log.
    body = await put(authed, tid, rating=80, changed_at=iso(at - timedelta(hours=1)))
    assert body["kept_server"] == []
    assert await logged(db, tid, "offline") == []


async def test_changed_at_in_the_future_is_refused(
    authed: AsyncClient, scanned: dict[str, Track]
) -> None:
    tid = pick(scanned, "flac").id
    soon = datetime.now(UTC) + timedelta(hours=1)
    r = await authed.put(
        f"/api/tracks/{tid}/personal", json={"loved": True, "changed_at": iso(soon)}
    )
    assert r.status_code == 422
