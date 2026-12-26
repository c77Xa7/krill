"""The Android app download page (T11.7)."""

import shutil

from httpx import AsyncClient

from app.downloads import downloads_dir


async def test_serves_the_newest_apk(client: AsyncClient, authed: AsyncClient) -> None:
    d = downloads_dir()
    shutil.rmtree(d, ignore_errors=True)
    assert (await authed.get("/api/apps/android")).json()["available"] is False
    assert (await client.get("/download/android.apk")).status_code == 404
    assert "No Krill for Android" in (await client.get("/download")).text

    d.mkdir(parents=True)
    (d / "krill-android-1.9.0.apk").write_bytes(b"old")
    (d / "krill-android-1.10.0.apk").write_bytes(b"newest")  # by number, not by name
    (d / "notes.txt").write_bytes(b"ignored")
    (d / "krill-android-..apk").write_bytes(b"ignored")
    try:
        info = (await authed.get("/api/apps/android")).json()
        assert info == {
            "available": True,
            "version": "1.10.0",
            "size": 6,
            "url": "/download/android.apk",
        }
        client.headers.pop("Authorization")  # the phone has no sign-in yet
        r = await client.get("/download/android.apk")
        assert r.status_code == 200 and r.content == b"newest"
        assert r.headers["content-type"] == "application/vnd.android.package-archive"
        assert "krill-android-1.10.0.apk" in r.headers["content-disposition"]
        assert "1.10.0" in (await client.get("/download")).text
        assert (await client.get("/api/apps/android")).status_code == 401
    finally:
        shutil.rmtree(d, ignore_errors=True)


async def test_serves_the_newest_windows_installer(
    client: AsyncClient, authed: AsyncClient
) -> None:
    """The Windows app's update manifest and installer (T12.3)."""
    d = downloads_dir()
    shutil.rmtree(d, ignore_errors=True)
    assert (await authed.get("/api/apps/windows")).json() == {
        "available": False,
        "version": None,
        "size": None,
        "url": "/download/windows.exe",
    }
    assert (await client.get("/download/windows.exe")).status_code == 404
    assert "No Krill for Windows" in (await client.get("/download")).text

    d.mkdir(parents=True)
    (d / "Krill_0.9.0_x64-setup.exe").write_bytes(b"old")
    (d / "Krill_0.10.0_x64-setup.exe").write_bytes(b"newest")
    (d / "Krill_0.11.0_x64_en-US.msi").write_bytes(b"not served")
    (d / "krill-android-2.0.0.apk").write_bytes(b"apk")  # the other app, under its old name
    try:
        info = (await authed.get("/api/apps/windows")).json()
        assert info == {
            "available": True,
            "version": "0.10.0",
            "size": 6,
            "url": "/download/windows.exe",
        }
        client.headers.pop("Authorization")
        r = await client.get("/download/windows.exe")
        assert r.status_code == 200 and r.content == b"newest"
        assert "Krill_0.10.0_x64-setup.exe" in r.headers["content-disposition"]
        page = (await client.get("/download")).text
        assert "Krill for Windows 0.10.0" in page and "Krill for Android 2.0.0" in page
        assert "SmartScreen" in page
        assert (await client.get("/api/apps/windows")).status_code == 401
    finally:
        shutil.rmtree(d, ignore_errors=True)


async def test_serves_the_newest_linux_packages(client: AsyncClient, authed: AsyncClient) -> None:
    d = downloads_dir()
    shutil.rmtree(d, ignore_errors=True)
    d.mkdir(parents=True)
    (d / "Krill_0.9.0_amd64.deb").write_bytes(b"old")
    (d / "Krill_0.10.0_amd64.deb").write_bytes(b"newest")
    (d / "Krill_0.10.0_amd64.AppImage").write_bytes(b"appimage")
    try:
        assert (await authed.get("/api/apps/linux")).json() == {
            "available": True,
            "version": "0.10.0",
            "size": 6,
            "url": "/download/linux.deb",
        }
        client.headers.pop("Authorization")
        assert (await client.get("/download/linux.deb")).content == b"newest"
        assert (await client.get("/download/linux.AppImage")).content == b"appimage"
        assert "Krill for Linux 0.10.0" in (await client.get("/download")).text
        assert (await client.get("/api/apps/linux")).status_code == 401
    finally:
        shutil.rmtree(d, ignore_errors=True)
