import shutil
from pathlib import Path

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.library import folders
from app.library.models import LibraryRoot, ScanError, ScanRun, Track


@pytest.fixture
def mount(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    m = tmp_path / "mount"
    for d in ("Music/Rock", "Music/Jazz", "Audiobooks", ".snapshots", "$RECYCLE.BIN"):
        (m / d).mkdir(parents=True)
    (m / "Music" / "file.mp3").write_bytes(b"x")
    monkeypatch.setattr(folders, "music_root", lambda: m)
    return m


async def child_id(client: AsyncClient, name: str, folder_id: str | None = None) -> str:
    params = {"folder_id": folder_id} if folder_id else {}
    r = await client.get("/api/library/mount-folders", params=params)
    assert r.status_code == 200, r.text
    return next(c["folder_id"] for c in r.json()["children"] if c["name"] == name)


async def test_browse_mount_folders(authed: AsyncClient, mount: Path) -> None:
    top = (await authed.get("/api/library/mount-folders")).json()
    assert top["label"] == "/" and top["parent_id"] is None
    assert [c["name"] for c in top["children"]] == ["Audiobooks", "Music"]  # hidden/system gone

    music = await child_id(authed, "Music")
    inner = (await authed.get("/api/library/mount-folders", params={"folder_id": music})).json()
    assert inner["label"] == "/Music"
    assert [c["name"] for c in inner["children"]] == ["Jazz", "Rock"]
    assert inner["parent_id"] == top["folder_id"]


@pytest.mark.parametrize(
    "folder_id",
    [
        "Music",  # a raw path
        "../etc",
        folders.sign("Music") + "x",  # tampered
        folders.sign("Music", kind="other"),  # signed for another purpose
    ],
)
async def test_paths_and_forged_ids_are_rejected(
    authed: AsyncClient, mount: Path, folder_id: str
) -> None:
    r = await authed.get("/api/library/mount-folders", params={"folder_id": folder_id})
    assert r.status_code == 404
    r = await authed.post("/api/library/roots", json={"folder_id": folder_id})
    assert r.status_code == 422
    assert "Unknown folder" in r.json()["detail"]


async def test_escaping_token_is_rejected(authed: AsyncClient, mount: Path) -> None:
    # Even a correctly signed token cannot name a folder outside the mount.
    r = await authed.get("/api/library/mount-folders", params={"folder_id": folders.sign("../")})
    assert r.status_code == 404


async def test_add_rename_and_remove_roots(
    authed: AsyncClient, mount: Path, db: AsyncSession
) -> None:
    music = await child_id(authed, "Music")
    r = await authed.post("/api/library/roots", json={"folder_id": music})
    assert r.status_code == 201, r.text
    root = r.json()
    assert (root["name"], root["label"], root["track_count"]) == ("Music", "/Music", 0)
    assert "rel_path" not in root

    r = await authed.patch(f"/api/library/roots/{root['id']}", json={"name": "  My music "})
    assert r.json()["name"] == "My music"
    r = await authed.patch(f"/api/library/roots/{root['id']}", json={"name": "   "})
    assert r.status_code == 422

    db.add(
        Track(
            library_root_id=root["id"],
            relative_path="file.mp3",
            folder="",
            file_size=1,
            mtime=1.0,
            format="mp3",
        )
    )
    await db.commit()
    assert (await authed.get("/api/library/roots")).json()[0]["track_count"] == 1

    assert (await authed.delete(f"/api/library/roots/{root['id']}")).status_code == 204
    assert (await authed.get("/api/library/roots")).json() == []
    assert (mount / "Music" / "file.mp3").exists()  # index only, never files
    assert (await authed.delete(f"/api/library/roots/{root['id']}")).status_code == 404


@pytest.mark.parametrize(
    ("first", "second"),
    [(["Music"], ["Music", "Rock"]), (["Music", "Rock"], ["Music"]), (["Music"], ["Music"])],
)
async def test_overlapping_roots_are_rejected(
    authed: AsyncClient, mount: Path, first: list[str], second: list[str]
) -> None:
    async def folder(path: list[str]) -> str:
        fid = None
        for name in path:
            fid = await child_id(authed, name, fid)
        assert fid
        return fid

    r = await authed.post("/api/library/roots", json={"folder_id": await folder(first)})
    assert r.status_code == 201
    r = await authed.post("/api/library/roots", json={"folder_id": await folder(second)})
    assert r.status_code == 422
    assert "overlaps the library root" in r.json()["detail"]


async def test_whole_mount_overlaps_everything(authed: AsyncClient, mount: Path) -> None:
    top = (await authed.get("/api/library/mount-folders")).json()["folder_id"]
    assert (await authed.post("/api/library/roots", json={"folder_id": top})).status_code == 201
    books = await child_id(authed, "Audiobooks")
    assert (await authed.post("/api/library/roots", json={"folder_id": books})).status_code == 422


async def test_vanished_folder_is_rejected(authed: AsyncClient, mount: Path) -> None:
    books = await child_id(authed, "Audiobooks")
    shutil.rmtree(mount / "Audiobooks")
    r = await authed.post("/api/library/roots", json={"folder_id": books})
    assert r.status_code == 422
    assert "no longer exists" in r.json()["detail"]


async def test_library_endpoints_need_auth(client: AsyncClient, mount: Path) -> None:
    for method, url in [
        ("GET", "/api/library/mount-folders"),
        ("GET", "/api/library/roots"),
        ("GET", "/api/library/settings"),
        ("POST", "/api/library/scan"),
        ("GET", "/api/jobs/1"),
    ]:
        assert (await client.request(method, url)).status_code == 401


async def test_settings_round_trip(authed: AsyncClient) -> None:
    s = (await authed.get("/api/library/settings")).json()
    assert s["scan_interval_minutes"] == 15 and s["watcher_enabled"] is False
    assert "flac" in s["audio_extensions"]

    s |= {"scan_interval_minutes": 60, "audio_extensions": [".FLAC", "mp3", "mp3"]}
    r = await authed.put("/api/library/settings", json=s)
    assert r.status_code == 200, r.text
    again = (await authed.get("/api/library/settings")).json()
    assert again["scan_interval_minutes"] == 60
    assert again["audio_extensions"] == ["flac", "mp3"]

    for bad in (
        {"audio_extensions": ["mp3; rm -rf"]},
        {"audio_extensions": []},
        {"folder_art_names": ["../cover.jpg"]},
        {"scan_interval_minutes": -1},
    ):
        assert (await authed.put("/api/library/settings", json=s | bad)).status_code == 422


async def test_scan_request_and_cancel(authed: AsyncClient, mount: Path) -> None:
    r = await authed.post("/api/library/scan", json={})
    assert r.status_code == 202
    job = r.json()
    assert job["type"] == "scan" and job["status"] == "queued"

    again = (await authed.post("/api/library/scan", json={"full": True})).json()
    assert again["id"] == job["id"]  # one scan at a time

    assert (await authed.get(f"/api/jobs/{job['id']}")).json()["status"] == "queued"
    r = await authed.post(f"/api/jobs/{job['id']}/cancel")
    assert r.status_code == 200 and r.json()["status"] == "cancelled"
    assert (await authed.post(f"/api/jobs/{job['id']}/cancel")).status_code == 409

    assert (await authed.post("/api/library/scan", json={"root_id": 999})).status_code == 404


async def test_scan_runs_and_paged_errors(authed: AsyncClient, db: AsyncSession) -> None:
    root = LibraryRoot(name="R", rel_path="r")
    db.add(root)
    await db.flush()
    run = ScanRun(library_root_id=root.id, kind="full", status="done")
    db.add(run)
    await db.flush()
    for i in range(3):
        db.add(ScanError(scan_run_id=run.id, relative_path=f"bad{i}.mp3", error="Corrupt"))
    await db.commit()

    runs = (await authed.get("/api/library/scan-runs")).json()
    assert [r["id"] for r in runs] == [run.id]

    url = f"/api/library/scan-runs/{run.id}/errors"
    page = (await authed.get(url, params={"limit": 2})).json()
    assert [e["relative_path"] for e in page["items"]] == ["bad0.mp3", "bad1.mp3"]
    rest = (await authed.get(url, params={"limit": 2, "cursor": page["next_cursor"]})).json()
    assert [e["relative_path"] for e in rest["items"]] == ["bad2.mp3"]
    assert rest["next_cursor"] is None
    assert (await authed.get(url, params={"cursor": "../x"})).status_code == 422
