"""Change plans (T4.1): create, partial approval, edit, reject, apply, revalidation, undo; and the
writer's cover art and moves (T4.4, T4.5) across formats."""

import io
import os
from pathlib import Path
from typing import Any

import pytest
from httpx import AsyncClient
from PIL import Image
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.library import plans, writer
from app.library.audio_hash import audio_hash
from app.library.models import ChangePlan, ChangePlanItem, ChangeSet, Track
from app.library.reader import read_embedded_art, read_file
from tests.conftest import pick
from tests.test_personal import fresh, run_queued
from tests.test_writer import FORMATS


def jpeg(colour: str = "#FF2E88", size: int = 32) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (size, size), colour).save(buf, "JPEG")
    return buf.getvalue()


async def make_plan(
    db: AsyncSession, items: list[plans.NewItem], source: str = "batch", **options: Any
) -> ChangePlan:
    plan = await plans.new_plan(db, 1, source, "Test plan", options)
    await plans.add_items(db, plan, items)
    await db.commit()
    await db.refresh(plan)
    return plan


def title_item(t: Track, new: str) -> plans.NewItem:
    old = t.tags.get("title")
    return plans.NewItem(t, "tags", {"title": {"old": old, "new": [new]}})


async def apply(authed: AsyncClient, db: AsyncSession, plan_id: int) -> dict[str, Any]:
    r = await authed.post(f"/api/plans/{plan_id}/approve")
    assert r.status_code == 202, r.text
    jobs = await run_queued(db)
    assert jobs[-1].status == "done", jobs[-1].error
    return (await authed.get(f"/api/plans/{plan_id}")).json()


async def test_plan_review_partial_approval_and_apply(
    authed: AsyncClient, db: AsyncSession, music: Path, scanned: dict[str, Track]
) -> None:
    a, b, c = (pick(scanned, f) for f in ("mp3", "flac", "m4a"))
    pa, pb, pc = (music / t.relative_path for t in (a, b, c))
    ta, tb, tc = a.title, b.title, c.title
    ids = a.id, b.id, c.id
    plan = await make_plan(db, [title_item(a, "A new"), title_item(b, "B new"), title_item(c, "C")])
    pid = plan.id

    r = await authed.get(f"/api/plans/{pid}")
    assert r.json()["counts"]["total"] == 3 and r.json()["status"] == "draft"
    items = (await authed.get(f"/api/plans/{pid}/items")).json()["items"]
    assert [i["changes"]["title"]["new"] for i in items] == [["A new"], ["B new"], ["C"]]
    assert items[0]["path"] == a.relative_path

    # Exclude one, edit another's new value.
    r = await authed.post(
        f"/api/plans/{pid}/include", json={"include": False, "item_ids": [items[1]["id"]]}
    )
    assert r.json()["counts"]["included"] == 2
    r = await authed.patch(
        f"/api/plans/{pid}/items/{items[2]['id']}", json={"new": {"title": ["C edited"]}}
    )
    assert r.status_code == 200 and r.json()["changes"]["title"]["new"] == ["C edited"]
    bad = await authed.patch(
        f"/api/plans/{pid}/items/{items[2]['id']}", json={"new": {"artist": ["x"]}}
    )
    assert bad.status_code == 409

    hashes = [await audio_hash(p) for p in (pa, pb, pc)]
    out = await apply(authed, db, pid)
    assert out["status"] == "applied"
    assert out["result"]["applied"] == 2

    assert read_file(pa).title == "A new"
    assert read_file(pb).title == tb  # excluded
    assert read_file(pc).title == "C edited"
    assert [await audio_hash(p) for p in (pa, pb, pc)] == hashes
    statuses = {i.track_id: i.status for i in (await db.execute(select(ChangePlanItem))).scalars()}
    assert statuses == dict(zip(ids, ("applied", "skipped", "applied"), strict=True))

    # Approved plans are frozen.
    assert (await authed.post(f"/api/plans/{pid}/approve")).status_code == 409
    assert (await authed.post(f"/api/plans/{pid}/reject")).status_code == 409

    # Undo the whole plan.
    r = await authed.post(f"/api/plans/{pid}/undo")
    assert r.status_code == 202
    await run_queued(db)
    assert read_file(pa).title == ta
    assert read_file(pc).title == tc


async def test_revalidation_drops_changed_files(
    authed: AsyncClient, db: AsyncSession, music: Path, scanned: dict[str, Track]
) -> None:
    a, b = pick(scanned, "mp3"), pick(scanned, "flac")
    b_id, b_title, path = b.id, b.title, music / b.relative_path
    plan = await make_plan(db, [title_item(a, "A new"), title_item(b, "B new")])
    pid = plan.id
    # Another program edits b after the plan was made (newer mtime), and the scan saw it.
    st = path.stat()
    os.utime(path, (st.st_atime, st.st_mtime + 10))
    db.expire_all()
    tb = await db.get(Track, b_id)
    assert tb is not None
    tb.mtime = path.stat().st_mtime
    await db.commit()

    out = await apply(authed, db, pid)
    assert out["status"] == "partial"
    assert out["result"] == {
        "applied": 1,
        "stale": 1,
        "failed": 0,
        "skipped": 0,
        "folders_removed": 0,
    }
    items = (await authed.get(f"/api/plans/{pid}/items")).json()["items"]
    assert items[1]["status"] == "stale" and "changed since" in items[1]["error"]
    assert read_file(path).title == b_title


async def test_old_values_are_checked_too(
    authed: AsyncClient, db: AsyncSession, music: Path, scanned: dict[str, Track]
) -> None:
    """A plan whose old values no longer match the file is stale even if size and time match."""
    a = pick(scanned, "flac")
    pa, title = music / a.relative_path, a.title
    item = plans.NewItem(a, "tags", {"title": {"old": ["Not the real title"], "new": ["X"]}})
    plan = await make_plan(db, [item])
    pid = plan.id
    out = await apply(authed, db, pid)
    assert out["status"] == "failed" and out["result"]["stale"] == 1
    assert read_file(pa).title == title


async def test_reject_and_ownership(
    authed: AsyncClient, client: AsyncClient, db: AsyncSession, scanned: dict[str, Track]
) -> None:
    plan = await make_plan(db, [title_item(pick(scanned, "mp3"), "x")])
    pid = plan.id
    assert (await authed.post(f"/api/plans/{pid}/reject")).json()["status"] == "rejected"
    assert (await authed.post(f"/api/plans/{pid}/approve")).status_code == 409
    assert (await authed.get("/api/plans/999")).status_code == 404
    lst = (await authed.get("/api/plans", params={"status": "rejected"})).json()
    assert [p["id"] for p in lst] == [plan.id]


async def test_read_only_mode_refuses_approval(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track]
) -> None:
    from app import settings_service

    plan = await make_plan(db, [title_item(pick(scanned, "mp3"), "x")])
    pid = plan.id
    await settings_service.set_value(db, "library.read_only", True)
    await db.commit()
    r = await authed.post(f"/api/plans/{pid}/approve")
    assert r.status_code == 409 and "read-only" in r.json()["detail"]


async def test_nothing_included_cannot_be_approved(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track]
) -> None:
    plan = await make_plan(db, [title_item(pick(scanned, "mp3"), "x")])
    pid = plan.id
    await authed.post(f"/api/plans/{pid}/include", json={"include": False})
    r = await authed.post(f"/api/plans/{pid}/approve")
    assert r.status_code == 409


async def test_several_items_for_one_file(
    authed: AsyncClient, db: AsyncSession, music: Path, scanned: dict[str, Track]
) -> None:
    """A later item for the same file sees Krill's own earlier write, not an outside change."""
    a = pick(scanned, "m4a")
    pa = music / a.relative_path
    plan = await make_plan(db, [title_item(a, "One")])
    pid = plan.id
    img = await plans.add_image(db, plan, jpeg())
    img_data = img.data
    await plans.add_items(
        db,
        plan,
        [
            plans.NewItem(
                a,
                "art",
                {
                    "art": {
                        "old": [writer.art_digest(read_embedded_art(pa))],
                        "new": ["upload"],
                    }
                },
                image_id=img.id,
            )
        ],
    )
    await db.commit()
    out = await apply(authed, db, pid)
    assert out["result"]["applied"] == 2, out
    assert read_embedded_art(pa) == img_data


# --- cover art through the writer ------------------------------------------------------


@pytest.mark.parametrize("fmt", FORMATS)
async def test_art_write_and_undo(
    db: AsyncSession, music: Path, scanned: dict[str, Track], fmt: str
) -> None:
    from app.library import edits

    track = pick(scanned, fmt)
    path = music / track.relative_path
    before_tags, before_hash = read_file(path).tags, await audio_hash(path)
    old_art = read_embedded_art(path)
    new = jpeg("#00E5A0")

    result = await writer.write_art(db, track, new, source="art", expect=writer.art_digest(old_art))
    cs_id, track_id = result.change_set.id, track.id
    await db.commit()
    assert read_embedded_art(path) == new
    assert read_file(path).tags == before_tags
    assert await audio_hash(path) == before_hash

    await edits.undo_change_set(db, cs_id, user_id=None, job_id=None)
    await db.commit()
    assert read_embedded_art(path) == old_art
    assert await audio_hash(path) == before_hash

    # Removing art, then undoing the removal.
    t = await fresh(db, track_id)
    if old_art is not None:
        removed = await writer.write_art(db, t, None, source="art")
        cs_id = removed.change_set.id
        await db.commit()
        assert read_embedded_art(path) is None
        await edits.undo_change_set(db, cs_id, user_id=None, job_id=None)
        await db.commit()
        assert read_embedded_art(path) == old_art


async def test_folder_image_save_and_undo(
    db: AsyncSession, music: Path, scanned: dict[str, Track]
) -> None:
    from app.library import edits

    track = pick(scanned, "flac")
    target = (music / track.relative_path).parent / "cover.jpg"
    assert not target.exists()
    cs = await writer.save_folder_image(db, track, "cover.jpg", jpeg(), source="art", expect=None)
    cs_id = cs.id
    await db.commit()
    assert target.read_bytes() == jpeg()
    with pytest.raises(writer.WriteError):
        await writer.save_folder_image(db, track, "../x.jpg", jpeg(), source="art")
    await edits.undo_change_set(db, cs_id, user_id=None, job_id=None)
    await db.commit()
    assert not target.exists()


# --- moves through the writer -----------------------------------------------------------


@pytest.mark.parametrize("fmt", FORMATS)
async def test_move_and_undo(
    db: AsyncSession, music: Path, scanned: dict[str, Track], fmt: str
) -> None:
    from app.library import edits

    track = pick(scanned, fmt)
    old_rel, track_id = track.relative_path, track.id
    before = await audio_hash(music / old_rel)
    new_rel = f"Moved/{fmt}/Song.{fmt}"
    result = await writer.move_track(db, track, new_rel, source="organise", expect_rel=old_rel)
    cs_id = result.change_set.id
    await db.commit()
    assert not (music / old_rel).exists()
    assert await audio_hash(music / new_rel) == before
    t = await fresh(db, track_id)
    assert (t.relative_path, t.folder) == (new_rel, f"Moved/{fmt}")

    await edits.undo_change_set(db, cs_id, user_id=None, job_id=None)
    await db.commit()
    assert (music / old_rel).exists() and not (music / new_rel).exists()
    assert (await fresh(db, track_id)).relative_path == old_rel


async def test_move_refuses_collisions_and_bad_names(
    db: AsyncSession, music: Path, scanned: dict[str, Track]
) -> None:
    a, b = pick(scanned, "mp3"), pick(scanned, "flac")
    pa = music / a.relative_path
    with pytest.raises(writer.WriteError, match="already"):
        await writer.move_track(db, a, b.relative_path.upper(), source="organise")
    for bad in ("x/CON.mp3", "x/a:b.mp3", "x/trailing./a.mp3", "../out.mp3"):
        with pytest.raises(writer.WriteError):
            await writer.move_track(db, a, bad, source="organise")
    assert pa.exists()


async def test_case_only_rename(db: AsyncSession, music: Path, scanned: dict[str, Track]) -> None:
    track = pick(scanned, "ogg")
    folder, _, name = track.relative_path.rpartition("/")
    new_rel = f"{folder}/{name.upper()}"
    await writer.move_track(db, track, new_rel, source="organise")
    await db.commit()
    assert name.upper() in os.listdir(music / folder)
    assert name not in os.listdir(music / folder)


async def test_move_takes_sidecars_and_existing_folder_case(
    db: AsyncSession, music: Path, scanned: dict[str, Track]
) -> None:
    from app.library import edits

    track = pick(scanned, "mp3")
    track_id = track.id
    stem = Path(track.relative_path).with_suffix("")
    lrc = music / f"{stem}.lrc"
    lrc.write_text("[00:00.00]hi", encoding="utf-8")
    (music / "Existing Folder").mkdir()
    new_rel = "existing folder/new.mp3"
    result = await writer.move_track(
        db,
        track,
        new_rel,
        source="organise",
        sidecars=[[f"{stem.as_posix()}.lrc", "existing folder/new.lrc"]],
    )
    cs_id = result.change_set.id
    await db.commit()
    assert (await fresh(db, track_id)).relative_path == "Existing Folder/new.mp3"
    assert (music / "Existing Folder" / "new.lrc").read_text(encoding="utf-8") == "[00:00.00]hi"
    assert not lrc.exists()
    await edits.undo_change_set(db, cs_id, user_id=None, job_id=None)
    await db.commit()
    assert lrc.exists()
    sets = (await db.execute(select(ChangeSet))).scalars().all()
    assert len(sets) == 2
