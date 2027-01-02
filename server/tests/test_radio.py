"""Radio stations, mixes and the shared vocabularies (PROJECT.md 6.14)."""

import base64
import io
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import httpx
import pytest
from httpx import AsyncClient
from PIL import Image
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.library import musicbrainz
from app.library.audio_hash import audio_hash
from app.library.models import Track
from app.library.reader import read_file
from app.radio import images, net, vocab
from app.radio.icy import IcyStripper
from app.radio.models import RadioStation
from app.radio.router import is_online, tiers
from tests.conftest import pick
from tests.test_bulk import approve, undo
from tests.test_writer import FORMATS

PUBLIC = "93.184.216.34"


def station(**kw: Any) -> dict[str, Any]:
    return {"name": "Test FM", "stream_url": "http://stream.example/live", **kw}


@pytest.fixture
def upstream(monkeypatch: pytest.MonkeyPatch) -> dict[str, httpx.Response]:
    """Map of URL -> canned response for every outbound request; hosts resolve publicly unless
    their name starts with "private"."""
    routes: dict[str, httpx.Response] = {}

    async def resolve(host: str) -> list[str]:
        return ["10.0.0.5"] if host.startswith("private") else [PUBLIC]

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url.copy_with(query=None))
        if url not in routes:
            return httpx.Response(404)
        r = routes[url]  # a fresh copy: a response can be read only once
        return httpx.Response(r.status_code, headers=r.headers, content=r.content)

    monkeypatch.setattr(net, "resolve", resolve)
    monkeypatch.setattr(net, "transport_factory", lambda: httpx.MockTransport(handler))
    return routes


def icy_body(metaint: int, parts: list[tuple[bytes, str | None]]) -> bytes:
    out = b""
    for audio, title in parts:
        assert len(audio) == metaint
        meta = f"StreamTitle='{title}';".encode() if title is not None else b""
        blocks = -(-len(meta) // 16)
        out += audio + bytes([blocks]) + meta.ljust(blocks * 16, b"\0")
    return out


def test_icy_stripper_handles_any_chunking() -> None:
    body = icy_body(4, [(b"AAAA", "One - Song"), (b"BBBB", None), (b"CCCC", "Two - Tune")])
    for size in (1, 3, 7, len(body)):
        s = IcyStripper(4)
        audio, titles = b"", []
        for i in range(0, len(body), size):
            a, t = s.feed(body[i : i + size])
            audio += a
            titles += t
        assert audio == b"AAAABBBBCCCC"
        assert titles == ["One - Song", "Two - Tune"]


def test_broadcast_hours_and_tiers() -> None:
    def s(**kw: Any) -> RadioStation:
        kw.setdefault("always_live", False)
        return RadioStation(id=kw.pop("id", 1), **kw)

    at = datetime(2026, 12, 6, 23, 30, tzinfo=UTC)
    assert is_online(s(), at) is None
    assert is_online(s(always_live=True), at) is True
    assert is_online(s(live_from="22:00", live_to="02:00", time_zone="UTC"), at) is True
    assert is_online(s(live_from="08:00", live_to="20:00", time_zone="UTC"), at) is False
    # 23:30 UTC is 08:30 the next morning in Tokyo.
    assert is_online(s(live_from="08:00", live_to="20:00", time_zone="Asia/Tokyo"), at) is True

    ranked = [s(id=i, click_count=c) for i, c in enumerate([5, 50, 500, 5000, 50000], 1)]
    assert tiers([*ranked, s(id=9, click_count=None)]) == {1: 1, 2: 2, 3: 3, 4: 4, 5: 5}


async def test_stations_and_shared_vocabulary(authed: AsyncClient) -> None:
    r = await authed.post(
        "/api/radio/stations",
        json=station(genres=["Techno", " techno ", "Dub"], mood="Calm", country_code="de"),
    )
    assert r.status_code == 201, r.text
    s = r.json()
    assert (s["genres"], s["mood"], s["country_code"], s["online"]) == (
        ["Techno", "Dub"],
        "Calm",
        "DE",
        None,
    )

    bad = [
        station(stream_url="ftp://stream.example/x"),
        station(live_from="7:30", live_to="09:00"),
        station(time_zone="Mars/Olympus"),
        station(country_code="DEU"),
    ]
    for body in bad:
        assert (await authed.post("/api/radio/stations", json=body)).status_code == 422, body

    # A mix tagged "techno" shares the station's term.
    r = await authed.post(
        "/api/mixes",
        json={
            "url": "https://soundcloud.com/dj/set",
            "title": "Set",
            "genres": ["TECHNO"],
            "tracks": [{"artist": "A", "title": "B", "at_seconds": 90}, {"artist": " "}],
        },
    )
    assert r.status_code == 201, r.text
    mix = r.json()
    assert mix["source"] == "soundcloud" and mix["genres"] == ["Techno"]
    assert mix["tracks"] == [{"artist": "A", "title": "B", "at_seconds": 90}]

    genres = {t["name"]: t for t in (await authed.get("/api/vocab?kind=genre")).json()}
    assert (genres["Techno"]["stations"], genres["Techno"]["mixes"]) == (1, 1)
    moods = (await authed.get("/api/vocab?kind=mood")).json()
    assert [(t["name"], t["stations"]) for t in moods] == [("Calm", 1)]

    # Renaming a term renames it everywhere, after a count of what changes.
    async def rename(kind: str, name: str, to: str, apply: bool = True) -> dict[str, Any]:
        body = {"kind": kind, "name": name, "to": to, "apply": apply}
        r = await authed.post("/api/vocab/rename", json=body)
        assert r.status_code == 200, r.text
        return r.json()

    counts = {"tracks": 0, "stations": 1, "mixes": 1, "plan": None}
    assert await rename("genre", "techno", "Hard techno", apply=False) == counts
    assert (await authed.get("/api/radio/stations")).json()[0]["genres"] == ["Techno", "Dub"]
    assert await rename("genre", "techno", "Hard techno") == counts
    sid = s["id"]
    listed = (await authed.get("/api/radio/stations")).json()
    assert listed[0]["genres"] == ["Hard techno", "Dub"]
    # Renaming to a name in the list merges the two: the station keeps one, the mix moves over.
    await rename("genre", "Hard techno", "dub")
    assert (await authed.get("/api/radio/stations")).json()[0]["genres"] == ["dub"]
    assert (await authed.get("/api/mixes")).json()[0]["genres"] == ["dub"]
    genres = {t["name"]: t for t in (await authed.get("/api/vocab?kind=genre")).json()}
    assert set(genres) == {"dub"} and (genres["dub"]["stations"], genres["dub"]["mixes"]) == (1, 1)
    # Moods merge too.
    body = {"url": mix["url"], "title": "Set", "mood": "Chill", "genres": ["dub"]}
    r = await authed.put(f"/api/mixes/{mix['id']}", json=body)
    assert r.status_code == 200, r.text
    await rename("mood", "calm", "chill")
    assert (await authed.get("/api/radio/stations")).json()[0]["mood"] == "chill"
    moods = (await authed.get("/api/vocab?kind=mood")).json()
    assert [(t["name"], t["stations"], t["mixes"]) for t in moods] == [("chill", 1, 1)]
    # Deleting unlinks it.
    assert (await authed.delete(f"/api/vocab/{genres['dub']['id']}")).status_code == 204
    assert (await authed.get("/api/mixes")).json()[0]["genres"] == []

    # Edit and delete.
    r = await authed.put(f"/api/radio/stations/{sid}", json=station(name="Renamed", favourite=True))
    assert r.json()["name"] == "Renamed" and r.json()["favourite"] and r.json()["genres"] == []
    assert (await authed.delete(f"/api/radio/stations/{sid}")).status_code == 204
    assert (await authed.get("/api/radio/stations")).json() == []


async def test_genre_list_includes_music_genres(
    authed: AsyncClient, scanned: dict[str, Track]
) -> None:
    music = {g for t in scanned.values() for g in t.genres}
    assert music
    names = {t["name"].casefold(): t for t in (await authed.get("/api/vocab?kind=genre")).json()}
    for g in music:
        assert names[g.casefold()]["tracks"] > 0
        assert names[g.casefold()]["id"] is None  # not in the list until a station or mix uses it


def test_musicbrainz_genres_have_capitals() -> None:
    genres = vocab.musicbrainz_genres()
    assert all(k == vocab.key(name) for k, name in genres.items())  # still the same genres
    for name in ("Drum And Bass", "Lo-Fi Hip Hop", "R&B", "UK Garage", "Hi-NRG", "2-Step", "C86",
                 "Children's Music", "Rock Steady", "Forró Universitário"):  # fmt: skip
        assert genres.get(vocab.key(name), name) == name
        assert vocab.capitals(name.lower()) == name
    # What Find tags writes is spelt the same, unless the library has the genre already.
    assert musicbrainz.spelt("uk garage", {}) == "UK Garage"
    assert musicbrainz.spelt("uk garage", {"uk garage": "Uk garage"}) == "Uk garage"


async def test_the_chosen_genre_list_is_shown_in_full(authed: AsyncClient) -> None:
    async def listed() -> dict[str, bool]:
        return {t["name"]: t["listed"] for t in (await authed.get("/api/vocab?kind=genre")).json()}

    # No music at all. The user's own list, until they choose.
    assert await listed() == {}
    assert (await authed.post("/api/vocab", json={"kind": "genre", "name": "Goa Krill"})).is_success
    assert await listed() == {"Goa Krill": True}

    await authed.put("/api/me/settings/ui.genre_list", json={"value": "musicbrainz"})
    out = await listed()
    assert out["Goa Trance"] and not out["Goa Krill"]
    assert len(out) == 2233 + 1


async def test_mix_and_station_genres_follow_the_librarys_spelling(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track]
) -> None:
    ids = [t.id for t in scanned.values()][:3]

    async def tag(*genres: str) -> None:
        for i, g in zip(ids, genres, strict=True):
            t = await db.get(Track, i, populate_existing=True)
            assert t is not None
            t.genres = [g]
        await db.commit()

    async def genres() -> tuple[list[str], list[str]]:
        m = (await authed.get("/api/mixes")).json()[0]
        s = (await authed.get("/api/radio/stations")).json()[0]
        return m["genres"], s["genres"]

    # Saved before the library had it, in another case; ";" separates values as everywhere.
    mix = {
        "url": "https://soundcloud.com/a/b",
        "title": "Mix",
        "genres": ["dub zouk", "Gabber; DUB ZOUK"],
    }
    assert (await authed.post("/api/mixes", json=mix)).status_code == 201
    station = {"name": "S", "stream_url": "http://radio.example/s", "genres": ["dub zouk"]}
    assert (await authed.post("/api/radio/stations", json=station)).status_code == 201
    assert await genres() == (["dub zouk", "Gabber"], ["dub zouk"])

    # The spelling most tracks have, and it follows them. One the library lacks stays as typed.
    await tag("Dub Zouk", "Dub Zouk", "DUB zouk")
    assert await genres() == (["Dub Zouk", "Gabber"], ["Dub Zouk"])
    listed = {t["name"]: t for t in (await authed.get("/api/vocab?kind=genre")).json()}
    assert "dub zouk" not in listed
    assert (listed["Dub Zouk"]["tracks"], listed["Dub Zouk"]["mixes"]) == (3, 1)
    await tag("Dub-Zouk", "DUB zouk", "DUB zouk")
    assert await genres() == (["DUB zouk", "Gabber"], ["DUB zouk"])


async def test_renaming_a_genre_changes_only_that_value_in_files(
    authed: AsyncClient, db: AsyncSession, music: Path, scanned: dict[str, Track]
) -> None:
    tracks = [pick(scanned, f) for f in FORMATS]
    paths = [music / t.relative_path for t in tracks]
    others = {
        t.id
        for t in scanned.values()
        if any(g.casefold() == "electronic" for g in t.tags.get("genre", []))
    }
    expected = len(others | {t.id for t in tracks})
    # Rap and Electronic as two values; the first file also has Electro already (a merge).
    for ids, value in (
        ([t.id for t in tracks[1:]], "Rap; Electronic"),
        ([tracks[0].id], "electronic; Rap; Electro"),
    ):
        body = {
            "target": {"track_ids": ids},
            "ops": [{"op": "set", "field": "genre", "values": [value]}],
        }
        r = await authed.post("/api/plans/batch", json=body)
        assert r.status_code == 201, r.text
        await approve(authed, db, r.json()["id"])
    hashes = [await audio_hash(p) for p in paths]
    station_body = station(genres=["Electronic", "Electro"])
    assert (await authed.post("/api/radio/stations", json=station_body)).status_code == 201
    mix = {"url": "https://soundcloud.com/dj/set", "title": "Set", "genres": ["electronic"]}
    assert (await authed.post("/api/mixes", json=mix)).status_code == 201

    body = {"kind": "genre", "name": "Electronic", "to": "Electro"}
    preview = (await authed.post("/api/vocab/rename", json=body)).json()
    assert preview == {"tracks": expected, "stations": 1, "mixes": 1, "plan": None}
    r = await authed.post("/api/vocab/rename", json={**body, "apply": True})
    assert r.status_code == 200, r.text
    plan = r.json()["plan"]
    assert plan["source"] == "vocab" and plan["status"] == "draft"
    assert plan["counts"]["total"] == expected

    # Stations and mixes changed at once, in the same request.
    assert (await authed.get("/api/radio/stations")).json()[0]["genres"] == ["Electro"]
    assert (await authed.get("/api/mixes")).json()[0]["genres"] == ["Electro"]

    assert (await approve(authed, db, plan["id"]))["status"] == "applied"
    assert read_file(paths[0]).tags["genre"] == ["Electro", "Rap"]
    for p in paths[1:]:
        assert read_file(p).tags["genre"] == ["Rap", "Electro"], p.name
    for p, h in zip(paths, hashes, strict=True):
        assert await audio_hash(p) == h, p.name
    names = {t["name"] for t in (await authed.get("/api/vocab?kind=genre")).json()}
    assert "Electro" in names and not {"Electronic", "electronic"} & names

    await undo(authed, db, plan["id"])
    assert read_file(paths[0]).tags["genre"] == ["electronic", "Rap", "Electro"]
    for p in paths[1:]:
        assert read_file(p).tags["genre"] == ["Rap", "Electronic"], p.name


async def test_rename_mapping_reaches_inside_values_holding_several(
    db: AsyncSession, scanned: dict[str, Track]
) -> None:
    tid = pick(scanned, "flac").id
    genre = ["Rap; Electronic", "Electronica", "ELECTRONIC"]
    await db.execute(update(Track).where(Track.id == tid).values(tags={"genre": genre}))
    mapping = await vocab.track_mapping(db, "genre", "electronic", "Electro")
    assert mapping["Rap; Electronic"] == "Rap; Electro"
    assert mapping["ELECTRONIC"] == "Electro"
    assert "Electronica" not in mapping


async def test_relay_strips_icy_metadata_and_records_the_title(
    authed: AsyncClient, upstream: dict[str, httpx.Response]
) -> None:
    upstream["http://stream.example/live"] = httpx.Response(
        200,
        headers={"content-type": "audio/mpeg", "icy-metaint": "4", "icy-name": "Test FM"},
        content=icy_body(4, [(b"AAAA", "Artist - Title"), (b"BBBB", None)]),
    )
    sid = (await authed.post("/api/radio/stations", json=station())).json()["id"]
    play = (await authed.post(f"/api/radio/stations/{sid}/play")).json()
    url = play["url"]

    # No Authorization header is needed; a tampered signature is refused.
    headers = {"Authorization": ""}
    assert (await authed.get(url[:-2] + "xx", headers=headers)).status_code == 403
    r = await authed.get(url, headers=headers)
    assert r.status_code == 200, r.text
    assert r.content == b"AAAABBBB"
    assert r.headers["content-type"].startswith("audio/mpeg")
    assert r.headers["x-krill-transcoded"] == "false"
    # The same relay for a Chromecast, under the public path.
    cast = play["cast_url"]
    assert cast.startswith(f"/s/cast/radio/{sid}?")
    assert (await authed.get(cast[:-2] + "xx", headers=headers)).status_code == 403
    assert (await authed.get(cast, headers=headers)).status_code == 200
    now = (await authed.get(f"/api/radio/stations/{sid}/now-playing")).json()
    assert now == {"title": "Artist - Title"}


async def test_relay_follows_playlists_and_refuses_private_addresses(
    authed: AsyncClient, upstream: dict[str, httpx.Response]
) -> None:
    upstream["http://stream.example/listen.pls"] = httpx.Response(
        200,
        headers={"content-type": "audio/x-scpls"},
        content=b"[playlist]\nFile1=http://stream.example/live\n",
    )
    upstream["http://stream.example/live"] = httpx.Response(
        200, headers={"content-type": "audio/aac"}, content=b"raw"
    )
    upstream["http://stream.example/moved"] = httpx.Response(
        302, headers={"location": "http://private.lan/live"}
    )

    async def get(stream_url: str) -> httpx.Response:
        sid = (
            await authed.post("/api/radio/stations", json=station(stream_url=stream_url))
        ).json()["id"]
        url = (await authed.post(f"/api/radio/stations/{sid}/play")).json()["url"]
        return await authed.get(url)

    r = await get("http://stream.example/listen.pls")
    assert (r.status_code, r.content, r.headers["content-type"]) == (200, b"raw", "audio/aac")
    assert (await get("http://private.lan/live")).status_code == 400
    # A redirect is checked too.
    r = await get("http://stream.example/moved")
    assert r.status_code == 400 and "private network" in r.text
    assert (await get("http://stream.example/gone")).status_code == 502


async def test_radio_browser_search_and_mix_lookup(
    authed: AsyncClient, upstream: dict[str, httpx.Response]
) -> None:
    upstream["https://de1.api.radio-browser.info/json/stations/search"] = httpx.Response(
        200,
        json=[
            {
                "stationuuid": "9617a958-0601-11e8-ae97-52543be04c81",
                "name": "Groove Salad",
                "url": "http://ice1.somafm.com/groovesalad-128-mp3",
                "url_resolved": "http://ice2.somafm.com/groovesalad-128-mp3",
                "homepage": "https://somafm.com/",
                "favicon": "https://somafm.com/img/groovesalad120.png",
                "countrycode": "US",
                "language": "english",
                "tags": "ambient,chillout, downtempo",
                "geo_lat": None,
                "geo_long": "",
                "bitrate": 128,
                "codec": "MP3",
                "clickcount": 4321,
            },
            {"name": "no uuid", "url": "http://x"},
        ],
    )
    r = await authed.get("/api/radio/search", params={"name": "groove"})
    assert r.status_code == 200, r.text
    [hit] = r.json()
    assert hit["stream_url"] == "http://ice2.somafm.com/groovesalad-128-mp3"
    assert hit["tags"] == ["ambient", "chillout", "downtempo"]
    assert (hit["latitude"], hit["bitrate"], hit["click_count"]) == (None, 128, 4321)
    assert (await authed.get("/api/radio/search")).json() == []

    upstream["https://www.mixcloud.com/oembed/"] = httpx.Response(
        200, json={"title": "Late Night Set", "author_name": "DJ Test", "image": "https://i/x.jpg"}
    )
    r = await authed.post("/api/mixes/lookup", json={"url": "https://www.mixcloud.com/dj/late/"})
    assert r.json() == {
        "url": "https://www.mixcloud.com/dj/late/",
        "source": "mixcloud",
        "title": "Late Night Set",
        "artist": "DJ Test",
        "image_url": "https://i/x.jpg",
        "description": None,
    }
    r = await authed.post("/api/mixes/lookup", json={"url": "https://example.org/mix"})
    assert r.json()["source"] == "other" and r.json()["title"] is None
    r = await authed.post("/api/mixes/lookup", json={"url": "https://soundcloud.com/missing"})
    assert r.status_code == 502


async def test_rebuilding_the_genre_list_from_the_library(
    authed: AsyncClient, scanned: dict[str, Track]
) -> None:
    music = {g.casefold() for t in scanned.values() for g in t.genres}
    for name in ("Nothing Uses This", "Polka"):
        assert (await authed.post("/api/vocab", json={"kind": "genre", "name": name})).status_code
    assert (
        await authed.post("/api/radio/stations", json=station(genres=["Polka"]))
    ).status_code == 201

    preview = (await authed.post("/api/vocab/genres/rebuild")).json()
    assert preview["removed"] == ["Nothing Uses This"]  # Polka is a station's
    assert {g.casefold() for g in preview["added"]} == music
    listed = await authed.get("/api/vocab?kind=genre")
    assert any(t["name"] == "Nothing Uses This" for t in listed.json())  # a preview changes nothing

    assert (await authed.post("/api/vocab/genres/rebuild?apply=true")).json() == preview
    terms = {t["name"].casefold(): t for t in (await authed.get("/api/vocab?kind=genre")).json()}
    assert "nothing uses this" not in terms and terms["polka"]["stations"] == 1
    assert all(terms[g]["id"] is not None for g in music)  # now saved in the list
    again = (await authed.post("/api/vocab/genres/rebuild")).json()
    assert again == {"removed": [], "added": []}


async def test_a_shared_link_becomes_the_mixs_own_address(
    authed: AsyncClient, upstream: dict[str, httpx.Response]
) -> None:
    upstream["https://on.soundcloud.com/AbC123"] = httpx.Response(
        302, headers={"location": "https://soundcloud.com/dj/late?utm_source=clipboard&si=1f"}
    )
    upstream["https://soundcloud.com/oembed"] = httpx.Response(
        200,
        json={
            "title": "Late Night Set by DJ Test",
            "author_name": "DJ Test",
            "thumbnail_url": "https://i1.sndcdn.com/a-t500x500.jpg",
            "description": "Two hours.",
        },
    )
    r = await authed.post("/api/mixes/lookup", json={"url": "https://on.soundcloud.com/AbC123"})
    assert r.json() == {
        "url": "https://soundcloud.com/dj/late",
        "source": "soundcloud",
        "title": "Late Night Set",
        "artist": "DJ Test",
        "image_url": "https://i1.sndcdn.com/a-t500x500.jpg",
        "description": "Two hours.",
    }
    # A short link that leads off SoundCloud is not followed.
    upstream["https://on.soundcloud.com/AbC123"] = httpx.Response(
        302, headers={"location": "http://private.example/x"}
    )
    r = await authed.post("/api/mixes/lookup", json={"url": "https://on.soundcloud.com/AbC123"})
    assert r.json()["url"] == "https://on.soundcloud.com/AbC123"
    upstream["https://www.youtube.com/oembed"] = httpx.Response(200, json={"title": "Set"})
    r = await authed.post(
        "/api/mixes/lookup", json={"url": "https://www.youtube.com/watch?v=abc&si=track-me"}
    )
    assert r.json()["url"] == "https://www.youtube.com/watch?v=abc"


async def test_a_stations_icon_is_served_as_png(
    authed: AsyncClient, upstream: dict[str, httpx.Response]
) -> None:
    async def station(name: str) -> str:
        body = {"name": name, "stream_url": f"http://s.example/{name}"}
        r = await authed.post(
            "/api/radio/stations", json=body | {"image_url": f"https://img.example/{name}"}
        )
        assert r.json()["custom_image"] is False
        return f"/api/radio/stations/{r.json()['id']}/image"

    icon = io.BytesIO()
    Image.new("RGBA", (32, 32), "red").save(icon, "ICO")
    upstream["https://img.example/icon"] = httpx.Response(200, content=icon.getvalue())
    url = await station("icon")
    r = await authed.get(url)
    assert (r.status_code, r.headers["content-type"]) == (200, "image/png")
    assert Image.open(io.BytesIO(r.content)).size == (32, 32)
    # Kept: the site is asked once.
    del upstream["https://img.example/icon"]
    assert (await authed.get(url)).status_code == 200

    # An image stored for the station itself comes first, and goes when the station does.
    own = images._dir() / f"{url.split('/')[-2]}.png"  # pyright: ignore[reportPrivateUsage]
    own.parent.mkdir(parents=True, exist_ok=True)
    own.write_bytes(b"own")
    assert (await authed.get(url)).content == b"own"
    assert (await authed.delete(url.removesuffix("/image"))).status_code == 204
    assert not own.exists()

    upstream["https://img.example/page"] = httpx.Response(200, content=b"<svg/>")
    assert (await authed.get(await station("page"))).status_code == 404
    assert (await authed.get(await station("missing"))).status_code == 404


async def test_a_station_gets_a_picture_of_its_own(
    authed: AsyncClient, upstream: dict[str, httpx.Response], monkeypatch: pytest.MonkeyPatch
) -> None:
    r = await authed.post(
        "/api/radio/stations", json={"name": "One", "stream_url": "http://s.example/one"}
    )
    station = f"/api/radio/stations/{r.json()['id']}"

    async def custom() -> bool:
        return (await authed.get("/api/radio/stations")).json()[0]["custom_image"]

    def upload(kind: str) -> dict[str, str]:
        out = io.BytesIO()
        Image.new("RGB", (1200, 900), "red").save(out, kind)
        return {"image_base64": base64.b64encode(out.getvalue()).decode()}

    for kind in ("JPEG", "PNG"):  # the second takes the first one's place
        assert (await authed.put(f"{station}/image", json=upload(kind))).status_code == 204
        r = await authed.get(f"{station}/image")
        assert r.headers["content-type"] == f"image/{kind.lower()}"
        assert Image.open(io.BytesIO(r.content)).size == (600, 450)
    assert await custom() is True
    bad = {"image_base64": base64.b64encode(b"<svg/>").decode()}
    assert (await authed.put(f"{station}/image", json=bad)).status_code == 422
    assert (await authed.put("/api/radio/stations/0/image", json=upload("PNG"))).status_code == 404
    assert (await authed.delete(f"{station}/image")).status_code == 204
    assert await custom() is False

    # Image search: the logos Radio Browser knows, each once, though Wikidata does not answer.
    def down(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("down")

    monkeypatch.setattr(musicbrainz, "transport_factory", lambda: httpx.MockTransport(down))
    base = get_settings().radio_browser_url.rstrip("/")
    upstream[f"{base}/json/stations/search"] = httpx.Response(
        200,
        json=[
            {"name": "One", "favicon": "https://img.example/one.png"},
            {"name": "One (mp3)", "favicon": "https://img.example/one.png"},
            {"name": "No logo", "favicon": ""},
            {"name": "Odd", "favicon": "javascript:alert(1)"},
        ],
    )
    r = await authed.post("/api/pictures/search", json={"kind": "station", "query": "One"})
    assert [(x["title"], x["url"]) for x in r.json()] == [("One", "https://img.example/one.png")]
