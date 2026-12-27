"""Import of a STATIC radio app backup zip."""

import io
import json
import zipfile
from typing import Any

from httpx import AsyncClient
from PIL import Image

from app.radio import images

ZIP = {"Content-Type": "application/zip"}
WITH_IMAGE = "11111111-1111-1111-1111-111111111111"
BAD_IMAGE = "22222222-2222-2222-2222-222222222222"


def picture(fmt: str) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (8, 8), "red").save(buf, fmt)
    return buf.getvalue()


def backup() -> dict[str, Any]:
    return {
        "stations": [
            {
                "id": WITH_IMAGE,
                "streamUrl": "http://stream.example/one",
                "radioBrowserUuid": "aaaaaaaa-0000-0000-0000-000000000001",
                "nameSource": "Radio One Source",
                "nameOverride": "Radio One",
                "imageSource": "https://img.example/one.png",
                "imageOverride": f"file:///data/user/0/com.staticradio.app/files/images/{WITH_IMAGE}.jpg",
                "countryCodeSource": "jp",
                "countryCodeOverride": None,
                "latitudeSource": 35.6,
                "longitudeSource": 139.7,
                "genres": ["pop", "Electronic"],
                "bitrateSource": 128,
                "bitrateOverride": 320,
                "languageSource": "japanese",
                "descriptionOverride": "Tokyo pop",
                "websiteUrl": "https://one.example",
                "isFavorite": True,
                "clickCountSnapshot": 900,
                "popularityTier": "🔥",
                "dateAddedEpochMillis": 1700000000000,
                "mood": "crowd safe",
                "style": "Radio show",
                "is24x7": False,
                "liveTimesFrom": "08:00",
                "liveTimesTo": "20:00",
            },
            {
                "id": BAD_IMAGE,
                "streamUrl": "https://stream.example/two",
                "nameSource": "Two FM",
                "imageSource": "https://img.example/two.png",
                "latitudeOverride": 999,  # out of range: dropped, the station is kept
                "genres": ["house"],
                "is24x7": True,
                "clickCountSnapshot": 5,
                "dateAddedEpochMillis": None,
            },
            {"id": "x", "streamUrl": "ftp://nope.example/", "nameSource": "Bad"},
        ],
        "mixes": [
            {
                "id": "m1",
                "url": "https://soundcloud.com/dj/set",
                "fullTitle": "DJ - Summer Set",
                "artist": "DJ",
                "mixTitle": "Summer Set",
                "sourceRadio": "Radio One",
                "genre": "pop, house",
                "mood": "crowd safe",
                "style": "DJ set",
                "image": "https://img.example/mix.jpg",
                "releasedDate": "05/07/2024",
                "sourceStreamingSite": "SOUNDCLOUD",
                "isFavorite": True,
                "dateAddedEpochMillis": 1710000000000,
            },
            {"id": "m2", "url": "https://www.mixcloud.com/dj/other/", "mixTitle": "Other"},
        ],
        "genreVocabulary": ["pop", "electronic", "techno"],
        "moodVocabulary": ["crowd safe", "dark"],
        "styleVocabulary": ["DJ set", "Radio show"],
    }


def make_zip(
    obj: dict[str, Any], extra: dict[str, bytes] | None = None, image: bytes | None = None
) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("stations.json", json.dumps(obj))
        z.writestr("mixes.json", json.dumps(obj))
        z.writestr(f"images/{WITH_IMAGE}.jpg", image or picture("JPEG"))
        z.writestr(f"images/{BAD_IMAGE}.jpg", b"\xff\xd8\xff not really a jpeg")
        for k, v in (extra or {}).items():
            z.writestr(k, v)
    return buf.getvalue()


async def test_import_static_backup_twice(authed: AsyncClient) -> None:
    data = make_zip(backup())
    r = await authed.post("/api/radio/import/static", content=data, headers=ZIP)
    assert r.status_code == 200, r.text
    first = r.json()
    assert first["stations_added"] == 2
    assert first["stations_updated"] == 0
    assert first["stations_skipped"] == 1
    assert first["mixes_added"] == 2
    # Two FM's image is not a real image: only the image is dropped, not the station.
    assert (first["images_stored"], first["images_not_kept"]) == (1, 1)
    # pop electronic techno house / crowd safe dark / DJ set, Radio show
    assert first["terms_added"] == 8
    assert first["skipped"] == [
        "Two FM (image only): That file is not a readable image.",
        "Bad: stream_url: Value error, Use an http:// or https:// address",
    ]

    stations = {s["name"]: s for s in (await authed.get("/api/radio/stations")).json()}
    one, two = stations["Radio One"], stations["Two FM"]
    assert one["image_url"] == "https://img.example/one.png"  # the fallback link is kept
    assert one["custom_image"] is True and two["custom_image"] is False
    r = await authed.get(f"/api/radio/stations/{one['id']}/image")
    assert r.status_code == 200 and r.headers["content-type"] == "image/jpeg"
    assert r.content == picture("JPEG")
    assert (await authed.get(f"/api/radio/stations/{two['id']}/image")).status_code == 404
    assert one["country_code"] == "JP"
    assert one["time_zone"] == "Asia/Tokyo"
    assert (one["bitrate"], one["language"], one["latitude"]) == (320, "japanese", 35.6)
    assert one["genres"] == ["pop", "electronic"]  # the vocabulary's spelling
    assert (one["mood"], one["style"]) == ("crowd safe", "Radio show")
    assert (one["live_from"], one["live_to"], one["always_live"]) == ("08:00", "20:00", False)
    assert one["favourite"] is True and one["click_count"] == 900
    assert one["homepage"] == "https://one.example" and one["description"] == "Tokyo pop"
    assert one["created_at"].startswith("2023-11-14")
    assert one["tier"] > two["tier"]
    assert two["always_live"] is True and two["latitude"] is None

    mixes = {m["url"]: m for m in (await authed.get("/api/mixes")).json()}
    sc = mixes["https://soundcloud.com/dj/set"]
    assert (sc["title"], sc["artist"], sc["show"], sc["source"]) == (
        "DJ - Summer Set",
        "DJ",
        "Radio One",
        "soundcloud",
    )
    assert sc["genres"] == ["pop", "house"] and sc["released"] == "2024-07-05"
    assert sc["favourite"] is True and sc["created_at"].startswith("2024-03-09")
    assert mixes["https://www.mixcloud.com/dj/other/"]["title"] == "Other"

    # A tracklist added in Krill survives a re-import.
    await authed.put(
        f"/api/mixes/{sc['id']}",
        json={**sc, "tracks": [{"artist": "A", "title": "B"}]},
    )
    # Re-import overwrites the stored image, here with a PNG.
    data = make_zip(backup(), image=picture("PNG"))
    r = await authed.post("/api/radio/import/static", content=data, headers=ZIP)
    again = r.json()
    assert (again["stations_added"], again["stations_updated"]) == (0, 2)
    assert (again["mixes_added"], again["mixes_updated"]) == (0, 2)
    assert again["terms_added"] == 0
    assert len((await authed.get("/api/radio/stations")).json()) == 2
    after = {m["url"]: m for m in (await authed.get("/api/mixes")).json()}
    assert len(after) == 2
    assert after[sc["url"]]["tracks"] == [{"artist": "A", "title": "B", "at_seconds": None}]
    r = await authed.get(f"/api/radio/stations/{one['id']}/image")
    assert r.headers["content-type"] == "image/png" and r.content == picture("PNG")
    stored = images.find(one["id"])
    assert stored is not None and stored.suffix == ".png"
    assert not stored.with_suffix(".jpg").exists()

    # Deleting the station deletes its image file.
    assert (await authed.delete(f"/api/radio/stations/{one['id']}")).status_code == 204
    assert images.find(one["id"]) is None


async def test_a_webp_station_image_is_stored_as_png(authed: AsyncClient) -> None:
    data = make_zip(backup(), image=picture("WEBP"))
    r = await authed.post("/api/radio/import/static", content=data, headers=ZIP)
    assert r.json()["images_stored"] == 1
    one = {s["name"]: s for s in (await authed.get("/api/radio/stations")).json()}["Radio One"]
    r = await authed.get(f"/api/radio/stations/{one['id']}/image")
    assert r.status_code == 200 and r.headers["content-type"] == "image/png"


async def test_import_rejects_unsafe_and_non_zip(authed: AsyncClient) -> None:
    url = "/api/radio/import/static"
    r = await authed.post(url, content=b"not a zip", headers=ZIP)
    assert r.status_code == 422 and "not a zip" in r.json()["detail"]
    slip = make_zip(backup(), {"../evil.txt": b"x"})
    r = await authed.post(url, content=slip, headers=ZIP)
    assert r.status_code == 422 and "unsafe" in r.json()["detail"]
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("other.json", "{}")
    r = await authed.post(url, content=buf.getvalue(), headers=ZIP)
    assert r.status_code == 422
    # One changed byte in the packed list of stations.
    whole = bytearray(make_zip(backup()))
    whole[whole.index(b"streamUrl")] ^= 1
    r = await authed.post(url, content=bytes(whole), headers=ZIP)
    assert r.status_code == 422 and "damaged" in r.json()["detail"]
    assert (await authed.get("/api/radio/stations")).json() == []
    authed.headers.pop("Authorization")
    assert (await authed.post(url, content=make_zip(backup()), headers=ZIP)).status_code == 401
