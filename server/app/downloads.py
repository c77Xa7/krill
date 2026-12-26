"""The app download page and update manifest (T11.7, T12.3, PROJECT.md 7.3): while the repository
is private, the server hands out the apps the owner copies from GitHub into
`<data_dir>/downloads`: the Android APK, the Windows installer and the Linux packages.

Public on purpose: a phone or PC needs the app before it can sign in, and the files hold no
secrets or library data. Only files named like the build output are served, picked by the
server; clients never name a file.
"""

import html
import re
from dataclasses import dataclass
from pathlib import Path

from fastapi import APIRouter, HTTPException, status
from fastapi.responses import FileResponse, HTMLResponse
from pydantic import BaseModel

from app.auth.deps import CurrentAuth
from app.config import get_settings

router = APIRouter(tags=["downloads"])


@dataclass(frozen=True)
class _App:
    name: str
    pattern: re.Pattern[str]
    url: str
    media_type: str
    filename: str  # with {v} for the version
    note: str


_ANDROID = _App(
    "Krill for Android",
    re.compile(r"^krill-android-(\d+(?:\.\d+)*)\.apk$"),
    "/download/android.apk",
    "application/vnd.android.package-archive",
    "krill-android-{v}.apk",
    "Android 10 or later. Allow installs from your browser when Android asks. "
    "Updates install over the old version and keep your downloads.",
)
# Tauri's NSIS installer keeps its build name, so the owner copies it as it is (docs/windows.md).
_WINDOWS = _App(
    "Krill for Windows",
    re.compile(r"^Krill_(\d+(?:\.\d+)*)_x64-setup\.exe$"),
    "/download/windows.exe",
    "application/vnd.microsoft.portable-executable",
    "Krill_{v}_x64-setup.exe",
    "Windows 11 or Windows 10 22H2, 64-bit. The installer is not signed, so Windows "
    "SmartScreen warns: choose More info, then Run anyway. Updates install over the old "
    "version and keep your settings.",
)

_LINUX = _App(
    "Krill for Linux",
    re.compile(r"^Krill_(\d+(?:\.\d+)*)_amd64\.deb$"),
    "/download/linux.deb",
    "application/vnd.debian.binary-package",
    "Krill_{v}_amd64.deb",
    "For Ubuntu 22.04, Debian 12, Mint 21 and later, 64-bit. Open it with your software "
    "installer. Updates install over the old version and keep your settings.",
)
_APPIMAGE = _App(
    "Krill for Linux (AppImage)",
    re.compile(r"^Krill_(\d+(?:\.\d+)*)_amd64\.AppImage$"),
    "/download/linux.AppImage",
    "application/vnd.appimage",
    "Krill_{v}_amd64.AppImage",
    "For other 64-bit Linux systems. Allow it to run as a program, then open it; there is "
    "nothing to install.",
)


def downloads_dir() -> Path:
    return get_settings().data_dir / "downloads"


def _latest(app: _App) -> tuple[Path, str] | None:
    """The newest file for `app` by version number, or None."""
    d = downloads_dir()
    if not d.is_dir():
        return None
    found = [
        (tuple(int(p) for p in m.group(1).split(".")), f, m.group(1))
        for f in d.iterdir()
        if f.is_file() and (m := app.pattern.match(f.name))
    ]
    if not found:
        return None
    _, path, version = max(found)
    return path, version


class AppDownload(BaseModel):
    available: bool
    version: str | None = None
    size: int | None = None
    url: str


def _info(app: _App) -> AppDownload:
    found = _latest(app)
    if found is None:
        return AppDownload(available=False, url=app.url)
    return AppDownload(available=True, version=found[1], size=found[0].stat().st_size, url=app.url)


@router.get("/api/apps/android")
async def android_app(_: CurrentAuth) -> AppDownload:
    """Whether the server offers the Android app, and which version."""
    return _info(_ANDROID)


@router.get("/api/apps/windows")
async def windows_app(_: CurrentAuth) -> AppDownload:
    """Whether the server offers the Windows app, and which version: the Windows app's update
    manifest (it compares the version with its own)."""
    return _info(_WINDOWS)


@router.get("/api/apps/linux")
async def linux_app(_: CurrentAuth) -> AppDownload:
    """The same for Linux."""
    return _info(_LINUX)


def _serve(app: _App) -> FileResponse:
    found = _latest(app)
    if found is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"No {app.name} on this server yet.")
    return FileResponse(
        found[0], media_type=app.media_type, filename=app.filename.format(v=found[1])
    )


@router.get("/download/android.apk", include_in_schema=False)
async def android_apk() -> FileResponse:
    return _serve(_ANDROID)


@router.get("/download/windows.exe", include_in_schema=False)
async def windows_installer() -> FileResponse:
    return _serve(_WINDOWS)


@router.get("/download/linux.deb", include_in_schema=False)
async def linux_deb() -> FileResponse:
    return _serve(_LINUX)


@router.get("/download/linux.AppImage", include_in_schema=False)
async def linux_appimage() -> FileResponse:
    return _serve(_APPIMAGE)


def _section(app: _App) -> str:
    found = _latest(app)
    if found is None:
        return f"<p>No {app.name} has been put on this server yet.</p>"
    return (
        f'<p><a href="{app.url}">Download {app.name} {html.escape(found[1])}</a>'
        f" ({found[0].stat().st_size / 1_000_000:.1f} MB)</p><p>{html.escape(app.note)}</p>"
    )


@router.get("/download", include_in_schema=False)
async def download_page() -> HTMLResponse:
    return HTMLResponse(
        "<!doctype html><html lang=en><meta charset=utf-8>"
        '<meta name=viewport content="width=device-width,initial-scale=1">'
        "<title>Get krill</title>"
        '<body style="font:16px system-ui;max-width:36rem;margin:2rem auto;padding:0 1rem">'
        "<h1>Get krill</h1><h2>Android</h2>"
        + _section(_ANDROID)
        + "<h2>Windows</h2>"
        + _section(_WINDOWS)
        + "<h2>Linux</h2>"
        + _section(_LINUX)
        + _section(_APPIMAGE)
        + "</body></html>"
    )
