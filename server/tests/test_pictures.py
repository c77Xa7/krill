"""Record labels, and artist and label pictures: uploaded, or found by a job from a local
artist.jpg, Deezer, fanart.tv or MusicBrainz and Wikidata (decisions 121 and 122)."""

import base64
import io
from pathlib import Path
from typing import Any

import httpx
import pytest
from httpx import AsyncClient
from PIL import Image
from sqlalchemy.ext.asyncio import AsyncSession

from app import settings_service
from app.library import musicbrainz, pictures
from app.library.models import Album, LibraryRoot, Track
from tests.test_personal import run_queued
from tests.test_plans import jpeg


def png(size: tuple[int, int] = (40, 30)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", size, "red").save(buf, "PNG")
    return buf.getvalue()


async def labelled(db: AsyncSession) -> None:
    root = LibraryRoot(name="Synthetic", rel_path="synthetic")
    a1 = Album(group_key="a1", title="One", album_artist="X")
    a2 = Album(group_key="a2", title="Two", album_artist="Y")
    db.add_all([root, a1, a2])
    await db.flush()
    rows = [
        (a1, {"label": ["Warp"]}, "present"),
        (a1, {"label": ["warp  "]}, "present"),
        (a2, {"label": ["Warp", "Ninja Tune"]}, "present"),
        (a2, {"label": [""]}, "present"),
        (a2, {"label": ["Gone Records"]}, "missing"),
        (a2, {}, "present"),
    ]
    for i, (album, tags, st) in enumerate(rows):
        db.add(Track(library_root_id=root.id, relative_path=f"f/{i}.flac", folder="f",
                     file_size=1, mtime=0.0, format="flac", album_id=album.id, tags=tags,
                     status=st))  # fmt: skip
    await db.commit()


async def test_labels_albums_and_uploaded_pictures(authed: AsyncClient, db: AsyncSession) -> None:
    await labelled(db)
    r = await authed.get("/api/labels")
    assert r.status_code == 200, r.text
    assert [(x["name"], x["album_count"], x["track_count"], x["has_image"]) for x in r.json()] == [
        ("Ninja Tune", 1, 1, False),
        ("Warp", 2, 3, False),
    ]
    # Albums of a label come from the album query's tag filter.
    flt = {"rules": [{"field": "tag:label", "op": "eq", "value": "ninja tune"}]}
    r = await authed.post("/api/albums/query", json={"filter": flt})
    assert [a["title"] for a in r.json()["items"]] == ["Two"]
    # The album page names the album's label: its tracks' most common first label.
    two = (await authed.get(f"/api/albums/{r.json()['items'][0]['id']}")).json()
    assert (two["label"], two["genre"]) == ("Warp", None)

    for data in (jpeg(), png((1200, 800))):
        r = await authed.put(
            "/api/pictures/label",
            json={"name": " WARP", "image_base64": base64.b64encode(data).decode()},
        )
        assert r.status_code == 204, r.text
    assert [x["has_image"] for x in (await authed.get("/api/labels")).json()] == [False, True]
    r = await authed.get("/api/pictures/label", params={"name": "warp"})
    assert r.status_code == 200 and r.headers["content-type"] == "image/png"
    assert r.headers["x-krill-source"] == "upload"
    with Image.open(io.BytesIO(r.content)) as im:
        assert im.size == (600, 400)  # shrunk to fit 600 pixels
    again = await authed.get(
        "/api/pictures/label", params={"name": "Warp"}, headers={"if-none-match": r.headers["etag"]}
    )
    assert again.status_code == 304
    # An artist of the same name is another picture.
    assert (await authed.get("/api/pictures/artist", params={"name": "warp"})).status_code == 404
    bad = await authed.put(
        "/api/pictures/label",
        json={"name": "Warp", "image_base64": base64.b64encode(b"not an image").decode()},
    )
    assert bad.status_code == 422
    assert (await authed.delete("/api/pictures/label", params={"name": "warp"})).status_code == 204
    assert (await authed.get("/api/pictures/label", params={"name": "warp"})).status_code == 404


class Fake:
    def __init__(self) -> None:
        self.calls: list[str] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        url = request.url
        self.calls.append(f"{url.host}{url.path}")
        if url.host == "api.deezer.com":
            q = url.params["q"]
            if q == "Edge Case Ensemble":
                return httpx.Response(200, json={"data": [
                    {"name": "Edge Case Ensemble Tribute", "picture_xl": "https://cdn.test/no.jpg"},
                    {"name": "edge case ensemble", "picture_xl": "https://cdn.test/ece.jpg"},
                ]})  # fmt: skip
            # Deezer's stand-in picture for an artist without one.
            return httpx.Response(200, json={"data": [
                {"name": q, "picture_xl": "https://e-cdns-images.dzcdn.net/images/artist//1000x1000.jpg"}
            ]})  # fmt: skip
        if url.host == "cdn.test" and url.path == "/ece.jpg":
            return httpx.Response(200, content=jpeg("#00FF00"))
        if url.host == "webservice.fanart.tv" and url.path == "/v3/music/labels/L-ninja":
            return httpx.Response(200, json={"musiclabel": [
                {"url": "https://cdn.test/ninja-low.png", "likes": "1"},
                {"url": "https://cdn.test/ninja.png", "likes": "5"},
            ]})  # fmt: skip
        if url.host == "cdn.test" and url.path == "/ninja.png":
            return httpx.Response(200, content=png())
        if url.host == "musicbrainz.org" and url.path == "/ws/2/label":
            name = "Warp" if "Warp" in url.params["query"] else "Ninja Tune"
            return httpx.Response(200, json={"labels": [
                {"id": "L-other", "name": f"{name} Records", "score": 100},
                {"id": f"L-{name.split()[0].lower()}", "name": name, "score": 100},
            ]})  # fmt: skip
        if url.host == "musicbrainz.org" and url.path == "/ws/2/label/L-warp":
            return httpx.Response(200, json={"relations": [
                {"type": "discogs", "url": {"resource": "https://www.discogs.com/label/23528"}},
                {"type": "wikidata", "url": {"resource": "https://www.wikidata.org/wiki/Q1132331"}},
            ]})  # fmt: skip
        if url.host == "www.wikidata.org" and url.path.endswith("/Q1132331.json"):
            return httpx.Response(200, json={"entities": {"Q1132331": {"claims": {"P154": [
                {"mainsnak": {"datavalue": {"value": "Warp Records logo.svg"}}}
            ]}}}})  # fmt: skip
        if url.host == "commons.wikimedia.org" and url.path.endswith("/Warp Records logo.svg"):
            assert url.params["width"] == "600"
            return httpx.Response(200, content=png())
        return httpx.Response(404)


@pytest.fixture
def fake(monkeypatch: pytest.MonkeyPatch) -> Fake:
    f = Fake()
    monkeypatch.setattr(musicbrainz, "transport_factory", lambda: httpx.MockTransport(f.handler))
    monkeypatch.setattr(musicbrainz, "limiter", musicbrainz.RateLimiter(0))
    monkeypatch.setattr(pictures, "deezer_limiter", musicbrainz.RateLimiter(0))
    return f


async def find(authed: AsyncClient, db: AsyncSession, kind: str, **body: Any) -> dict[str, Any]:
    r = await authed.post(f"/api/pictures/{kind}/find", json=body)
    assert r.status_code == 202, r.text
    jobs = await run_queued(db)
    assert jobs[-1].status == "done", jobs[-1].error
    assert jobs[-1].result is not None
    return jobs[-1].result


async def test_find_artist_pictures(
    authed: AsyncClient, db: AsyncSession, music: Path, scanned: dict[str, Track], fake: Fake
) -> None:
    # An artist.jpg in the artist's folder, above the album folders, comes first.
    (music / "The Band" / "Artist.JPG").write_bytes(jpeg("#0000FF"))
    out = await find(authed, db, "artist")
    # "Band, The" (a misspelt album artist) shares the folder, so it gets the file too.
    assert out["found"] == 3 and out["total"] >= 4
    sources = {}
    for name in ("The Band", "Edge Case Ensemble", "Orchestra of Tones"):
        r = await authed.get("/api/pictures/artist", params={"name": name})
        sources[name] = r.headers.get("x-krill-source") if r.status_code == 200 else None
    assert sources == {"The Band": "file", "Edge Case Ensemble": "deezer",
                       "Orchestra of Tones": None}  # fmt: skip
    artists = (await authed.post("/api/artists/query", json={"limit": 100})).json()["items"]
    assert {a["name"] for a in artists if a["has_picture"]} == {
        "The Band", "Band, The", "Edge Case Ensemble"
    }  # fmt: skip

    # Found pictures only fill gaps: an upload is kept, and nothing is asked again.
    up = await authed.put(
        "/api/pictures/artist",
        json={"name": "the band", "image_base64": base64.b64encode(png()).decode()},
    )
    assert up.status_code == 204
    fake.calls.clear()
    again = await find(authed, db, "artist", names=["The Band", "Edge Case Ensemble"])
    assert again == {"kind": "artist", "total": 0, "found": 0, "note": None}
    assert fake.calls == []
    r = await authed.get("/api/pictures/artist", params={"name": "The Band"})
    assert r.headers["x-krill-source"] == "upload"


async def test_find_label_pictures(
    authed: AsyncClient, db: AsyncSession, fake: Fake, monkeypatch: pytest.MonkeyPatch
) -> None:
    await labelled(db)
    # MusicBrainz needs a contact first.
    out = await find(authed, db, "label")
    assert out["found"] == 0 and "contact" in out["note"]
    await settings_service.set_value(db, "musicbrainz.contact", "test@example.com")
    await db.commit()

    class Keyed:
        fanart_api_key = "k"

    monkeypatch.setattr(pictures, "get_settings", Keyed)
    out = await find(authed, db, "label")
    assert out == {"kind": "label", "total": 2, "found": 2, "note": None}
    labels = {x["name"]: x["has_image"] for x in (await authed.get("/api/labels")).json()}
    assert labels == {"Ninja Tune": True, "Warp": True}
    ninja = await authed.get("/api/pictures/label", params={"name": "Ninja Tune"})
    warp = await authed.get("/api/pictures/label", params={"name": "Warp"})
    # fanart.tv's best-liked logo; Warp has none there, so its Wikidata logo.
    assert ninja.headers["x-krill-source"] == "fanart"
    assert warp.headers["x-krill-source"] == "wikidata"
    assert "webservice.fanart.tv/v3/music/labels/L-warp" in fake.calls


async def test_image_search_and_remote_images(
    authed: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        url = request.url
        if url.host == "api.deezer.com" and url.path == "/search/album":
            return httpx.Response(200, json={"data": [
                {"title": "Two Sides", "artist": {"name": "Orchestra"},
                 "cover_xl": "https://e-cdns-images.dzcdn.net/images/cover/abc/1000x1000.jpg",
                 "cover_medium": "https://e-cdns-images.dzcdn.net/images/cover/abc/250x250.jpg"},
                {"title": "No cover", "artist": {"name": "X"},
                 "cover_xl": "https://e-cdns-images.dzcdn.net/images/album//1000x1000.jpg"},
            ]})  # fmt: skip
        if url.host == "itunes.apple.com":
            return httpx.Response(200, json={"results": [
                {"artistName": "Orchestra", "collectionName": "Two Sides",
                 "artworkUrl100": "https://is1-ssl.mzstatic.com/a/100x100bb.jpg"},
            ]})  # fmt: skip
        if url.host == "www.wikidata.org" and url.params["action"] == "wbsearchentities":
            return httpx.Response(200, json={"search": [
                {"id": "Q1", "label": "Warp", "description": "record label"},
                {"id": "Q2", "label": "Warp", "description": "weaving"},
            ]})  # fmt: skip
        if url.host == "www.wikidata.org":
            return httpx.Response(200, json={"entities": {
                "Q1": {"claims": {"P154": [{"mainsnak": {"datavalue": {"value": "Warp.svg"}}}]}},
                "Q2": {"claims": {}},
            }})  # fmt: skip
        if url.host == "is1-ssl.mzstatic.com":
            return httpx.Response(302, headers={"location": "https://example.com/evil.jpg"})
        if url.host == "commons.wikimedia.org":
            return httpx.Response(302, headers={"location": "https://upload.wikimedia.org/w.png"})
        if url.host == "upload.wikimedia.org":
            return httpx.Response(200, content=png())
        return httpx.Response(404)

    monkeypatch.setattr(musicbrainz, "transport_factory", lambda: httpx.MockTransport(handler))
    r = await authed.post("/api/pictures/search", json={"kind": "album", "query": "Two Sides"})
    assert r.status_code == 200, r.text
    # Deezer and Apple Music alternate; Deezer's "no cover" stand-in is left out.
    assert [(x["source"], x["title"], x["url"]) for x in r.json()] == [
        ("Deezer", "Orchestra · Two Sides",
         "https://e-cdns-images.dzcdn.net/images/cover/abc/1000x1000.jpg"),
        ("Apple Music", "Orchestra · Two Sides", "https://is1-ssl.mzstatic.com/a/1200x1200bb.jpg"),
    ]  # fmt: skip
    r = await authed.post("/api/pictures/search", json={"kind": "label", "query": "Warp"})
    labels = r.json()
    assert [x["title"] for x in labels] == ["Warp (record label)"]

    # Results are fetched through the server, following redirects only to allowed hosts.
    ok = await authed.get("/api/pictures/remote/image", params={"url": labels[0]["url"]})
    assert ok.status_code == 200 and ok.headers["content-type"] == "image/png", ok.text
    for url in ("https://is1-ssl.mzstatic.com/a/1200x1200bb.jpg", "https://example.com/x.png",
                "http://upload.wikimedia.org/w.png", "https://127.0.0.1/x.png",
                "https://evil-dzcdn.net/x.jpg"):  # fmt: skip
        r = await authed.get("/api/pictures/remote/image", params={"url": url})
        assert r.status_code == 422, url
