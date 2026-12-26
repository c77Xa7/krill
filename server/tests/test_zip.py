"""ZIP downloads (decision 142): original files only, by ID, behind a link that expires."""

import io
import zipfile
from pathlib import Path

import pytest
from httpx import AsyncClient

from app.library.models import Track
from app.stream import zip as zips


def _anon(authed: AsyncClient) -> AsyncClient:
    return AsyncClient(transport=authed._transport, base_url="http://test")  # pyright: ignore[reportPrivateUsage]


async def test_album_zip_holds_the_original_files(
    authed: AsyncClient, scanned: dict[str, Track], music: Path
) -> None:
    album = next(t.album_id for t in scanned.values() if t.album_id)
    tracks = [t for t in scanned.values() if t.album_id == album]
    r = await authed.post(
        "/api/zip", json={"target": {"album_ids": [album]}, "name": 'AC/DC: "Live"'}
    )
    link = r.json()
    assert (r.status_code, link["tracks"]) == (200, len(tracks))
    assert link["name"] == "AC-DC - 'Live'.zip"
    # The link works without the sign-in, and more than once (a download that is tried again).
    for _ in range(2):
        r = await _anon(authed).get(link["url"])
        assert (r.status_code, r.headers["content-type"]) == (200, "application/zip")
        assert "attachment" in r.headers["content-disposition"]
        with zipfile.ZipFile(io.BytesIO(r.content)) as z:
            assert z.testzip() is None
            got = sorted(z.read(n) for n in z.namelist())
            assert len({n.split("/")[0] for n in z.namelist()}) == 1  # one album folder
        root = next(p for p in (music, *music.iterdir()) if (p / tracks[0].relative_path).is_file())
        assert got == sorted((root / t.relative_path).read_bytes() for t in tracks)


async def test_picked_tracks_keep_their_order(
    authed: AsyncClient, scanned: dict[str, Track]
) -> None:
    ids = [t.id for t in scanned.values()][:3][::-1]
    r = await authed.post("/api/zip", json={"target": {"track_ids": ids}, "name": "Mix"})
    body = (await _anon(authed).get(r.json()["url"])).content
    names = zipfile.ZipFile(io.BytesIO(body)).namelist()
    assert [n[:3] for n in names] == ["01 ", "02 ", "03 "]
    by_id = {t.id: t for t in scanned.values()}
    assert [n[3:] for n in names] == [by_id[i].relative_path.rsplit("/", 1)[-1] for i in ids]


async def test_links_need_a_sign_in_to_make_and_expire(
    authed: AsyncClient, scanned: dict[str, Track], monkeypatch: pytest.MonkeyPatch
) -> None:
    ids = [next(iter(scanned.values())).id]
    body = {"target": {"track_ids": ids}, "name": "One"}
    assert (await _anon(authed).post("/api/zip", json=body)).status_code == 401
    assert (await authed.get("/api/zip/not-a-token")).status_code == 404
    gone = {"target": {"track_ids": [999999]}, "name": "None"}
    assert (await authed.post("/api/zip", json=gone)).status_code == 404
    url = (await authed.post("/api/zip", json=body)).json()["url"]
    late = zips.time.monotonic() + zips.TTL + 1
    monkeypatch.setattr(zips.time, "monotonic", lambda: late)
    assert (await authed.get(url)).status_code == 404


def test_names_never_collide_or_escape() -> None:
    def track(path: str, album: int | None, disc: int | None = None) -> Track:
        return Track(relative_path=path, album_id=album, disc_no=disc, album="X", album_artist="A")

    assert zips.names([track("a/01.mp3", 1), track("b/01.MP3", 1)], False) == [
        "A - X/01.mp3",
        "A - X/01 (2).MP3",
    ]
    assert zips.names([track("cd1/01.mp3", 1, 1), track("cd2/01.mp3", 1, 2)], False) == [
        "A - X/Disc 1/01.mp3",
        "A - X/Disc 2/01.mp3",
    ]
    odd = Track(relative_path="x/..\\..\\evil.mp3", album_id=2, album="../..", album_artist=None)
    assert all(".." not in n.split("/") and "\\" not in n for n in zips.names([odd], False))
