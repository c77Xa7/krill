"""Subsonic API (M8): credentials, auth, and every endpoint in XML and JSON."""

import hashlib
from pathlib import Path
from typing import Any
from xml.etree import ElementTree as ET

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.jobs import worker
from app.library.models import Album, PersonalMetadata, Playlist, Track
from app.subsonic.models import SubsonicCredential
from tests.conftest import pick

NS = "{http://subsonic.org/restapi}"


async def new_credential(authed: AsyncClient, kind: str = "password") -> dict[str, Any]:
    r = await authed.post("/api/subsonic/credentials", json={"name": "Phone", "kind": kind})
    assert r.status_code == 201, r.text
    return r.json()


@pytest.fixture
async def creds(authed: AsyncClient) -> dict[str, str]:
    """Query parameters that sign in with a fresh app password (plain form)."""
    c = await new_credential(authed)
    return {"u": c["username"], "p": c["secret"], "c": "test", "v": "1.16.1"}


async def call(
    client: AsyncClient, creds: dict[str, str], method: str, fmt: str = "json", **params: Any
) -> Any:
    """The parsed response body: the JSON "subsonic-response" object, or the XML root."""
    r = await client.get(f"/rest/{method}", params={**creds, "f": fmt, **params})
    assert r.status_code == 200, r.text
    if fmt == "json":
        return r.json()["subsonic-response"]
    root = ET.fromstring(r.content)  # noqa: S314 (our own response)
    assert root.tag == f"{NS}subsonic-response"
    return root


def status(body: Any) -> str:
    return body["status"] if isinstance(body, dict) else body.attrib["status"]


async def ok(client: AsyncClient, creds: dict[str, str], method: str, **params: Any) -> Any:
    body = await call(client, creds, method, **params)
    assert status(body) == "ok", body
    return body


# --- credentials and auth ---------------------------------------------------------------


async def test_auth_methods(authed: AsyncClient) -> None:
    pw = await new_credential(authed)
    key = await new_credential(authed, "apikey")
    secret, user = pw["secret"], pw["username"]
    salt = "c19b2d"
    token = hashlib.md5((secret + salt).encode()).hexdigest()  # noqa: S324 (Subsonic protocol)
    good = [
        {"u": user, "p": secret},
        {"u": user, "p": "enc:" + secret.encode().hex()},
        {"u": user, "t": token, "s": salt},
        {"apiKey": key["secret"]},
    ]
    for params in good:
        assert status(await call(authed, params, "ping")) == "ok", params

    def code(body: Any) -> int:
        return body["error"]["code"]

    # The login password is not a Subsonic password.
    assert code(await call(authed, {"u": user, "p": "correct horse battery"}, "ping")) == 40
    assert code(await call(authed, {"u": user, "t": token, "s": "other"}, "ping")) == 40
    assert code(await call(authed, {"u": "nobody", "p": secret}, "ping")) == 40
    assert code(await call(authed, {"apiKey": "ks_wrong"}, "ping")) == 44
    assert code(await call(authed, {"apiKey": key["secret"], "u": user}, "ping")) == 43
    assert code(await call(authed, {}, "ping")) == 10

    # Listing never shows a secret; revoking stops the credential at once.
    listed = (await authed.get("/api/subsonic/credentials")).json()
    assert {c["kind"] for c in listed} == {"password", "apikey"}
    assert all("secret" not in c for c in listed)
    for c in (pw, key):
        r = await authed.delete(f"/api/subsonic/credentials/{c['credential']['id']}")
        assert r.status_code == 204
    assert code(await call(authed, {"u": user, "p": secret}, "ping")) == 40
    assert code(await call(authed, {"u": user, "t": token, "s": salt}, "ping")) == 40
    assert code(await call(authed, {"apiKey": key["secret"]}, "ping")) == 44
    assert (await authed.get("/api/subsonic/credentials")).json() == []


async def test_secrets_are_stored_encrypted_or_hashed(
    authed: AsyncClient, db: AsyncSession
) -> None:
    pw = await new_credential(authed)
    key = await new_credential(authed, "apikey")
    rows = {c.kind: c for c in (await db.execute(select(SubsonicCredential))).scalars()}
    assert rows["password"].secret_enc and pw["secret"] not in rows["password"].secret_enc
    assert rows["apikey"].secret_enc is None
    assert rows["apikey"].key_hash == hashlib.sha256(key["secret"].encode()).hexdigest()


async def test_formats_and_transport(authed: AsyncClient, creds: dict[str, str]) -> None:
    xml = await call(authed, creds, "ping", "xml")
    assert xml.attrib["status"] == "ok" and xml.attrib["openSubsonic"] == "true"
    r = await authed.get("/rest/ping.view", params={**creds, "f": "jsonp", "callback": "cb"})
    assert r.text.startswith("cb({") and r.text.endswith(");")
    # formPost extension: parameters in a form body.
    r = await authed.post("/rest/ping", data={**creds, "f": "json"})
    assert r.json()["subsonic-response"]["status"] == "ok"
    bad = await call(authed, creds, "noSuchMethod", "xml")
    assert bad.attrib["status"] == "failed" and bad.find(f"{NS}error").attrib["code"] == "70"


# --- every endpoint in both formats ----------------------------------------------------------


@pytest.mark.parametrize("fmt", ["json", "xml"])
async def test_every_endpoint(
    authed: AsyncClient,
    creds: dict[str, str],
    scanned: dict[str, Track],
    db: AsyncSession,
    fmt: str,
) -> None:
    album = (await db.execute(select(Album).order_by(Album.id))).scalars().first()
    assert album is not None and album.album_artist_id is not None
    t = pick(scanned, "flac")
    cases: list[tuple[str, dict[str, Any], str]] = [
        ("ping", {}, ""),
        ("getLicense", {}, "license"),
        ("getOpenSubsonicExtensions", {}, "openSubsonicExtensions"),
        ("getMusicFolders", {}, "musicFolders"),
        ("getIndexes", {}, "indexes"),
        ("getArtists", {}, "artists"),
        ("getArtist", {"id": f"ar-{album.album_artist_id}"}, "artist"),
        ("getAlbum", {"id": f"al-{album.id}"}, "album"),
        ("getMusicDirectory", {"id": f"al-{album.id}"}, "directory"),
        ("getSong", {"id": f"tr-{t.id}"}, "song"),
        ("getGenres", {}, "genres"),
        ("getRandomSongs", {"size": 3}, "randomSongs"),
        ("getSongsByGenre", {"genre": "Electronic"}, "songsByGenre"),
        ("search3", {"query": "sine"}, "searchResult3"),
        ("search2", {"query": "sine"}, "searchResult2"),
        ("getPlaylists", {}, "playlists"),
        ("getStarred", {}, "starred"),
        ("getStarred2", {}, "starred2"),
        ("getLyricsBySongId", {"id": f"tr-{t.id}"}, "lyricsList"),
        ("getLyrics", {"artist": t.artist, "title": t.title}, "lyrics"),
        ("getUser", {"username": "owner"}, "user"),
        ("getScanStatus", {}, "scanStatus"),
        ("getNowPlaying", {}, "nowPlaying"),
        ("getArtistInfo2", {"id": f"ar-{album.album_artist_id}"}, "artistInfo2"),
    ]
    for kind in ("random", "newest", "highest", "frequent", "recent", "alphabeticalByName",
                 "alphabeticalByArtist", "starred"):  # fmt: skip
        cases.append(("getAlbumList2", {"type": kind}, "albumList2"))
        cases.append(("getAlbumList", {"type": kind}, "albumList"))
    cases.append(
        ("getAlbumList2", {"type": "byYear", "fromYear": 2030, "toYear": 1990}, "albumList2")
    )
    cases.append(("getAlbumList2", {"type": "byGenre", "genre": "Electronic"}, "albumList2"))
    for method, params, key in cases:
        body = await call(authed, creds, method, fmt, **params)
        assert status(body) == "ok", (method, params, body if fmt == "json" else ET.tostring(body))
        if not key:
            continue
        if fmt == "json":
            assert key in body, (method, body)
        else:
            assert body.find(f"{NS}{key}") is not None, (method, ET.tostring(body))


async def test_browse_content(
    authed: AsyncClient, creds: dict[str, str], scanned: dict[str, Track], db: AsyncSession
) -> None:
    albums = list((await db.execute(select(Album).where(Album.track_count > 0))).scalars())
    artists = (await ok(authed, creds, "getArtists"))["artists"]
    listed = [a for i in artists["index"] for a in i["artist"]]
    assert {a["id"] for a in listed} == {f"ar-{a.album_artist_id}" for a in albums}
    assert sum(a["albumCount"] for a in listed) == len(albums)

    album = next(a for a in albums if a.track_count > 1)
    got = (await ok(authed, creds, "getAlbum", id=f"al-{album.id}"))["album"]
    assert got["songCount"] == album.track_count == len(got["song"])
    song = got["song"][0]
    assert song["albumId"] == f"al-{album.id}" and song["id"].startswith("tr-")
    assert song["contentType"].startswith("audio/") and song["isDir"] is False
    tracks = [s["track"] for s in got["song"] if "track" in s]
    assert tracks == sorted(tracks) or len({s.get("discNumber") for s in got["song"]}) > 1

    # A bare number is a song id (some clients drop prefixes); unknown ids are 70.
    t = pick(scanned, "mp3")
    assert (await ok(authed, creds, "getSong", id=str(t.id)))["song"]["id"] == f"tr-{t.id}"
    missing = await call(authed, creds, "getAlbum", id="al-999999")
    assert missing["error"]["code"] == 70

    # An empty query (sent as "" by syncing clients) lists everything, paged.
    present = [t for t in scanned.values() if t.status == "present"]
    everything = (await ok(authed, creds, "search3", query='""', songCount=500))["searchResult3"]
    assert len(everything["song"]) == len(present)
    assert len(everything["album"]) == len(albums)
    paged = (await ok(authed, creds, "search3", query="", songCount=2, songOffset=2, albumCount=0))[
        "searchResult3"
    ]
    assert [s["id"] for s in paged["song"]] == [s["id"] for s in everything["song"][2:4]]
    assert "album" not in paged

    rand = (await ok(authed, creds, "getRandomSongs", size=2))["randomSongs"]["song"]
    assert len(rand) == 2
    newest = (await ok(authed, creds, "getAlbumList2", type="newest", size=1))["albumList2"]
    assert len(newest["album"]) == 1
    bad = await call(authed, creds, "getAlbumList2", type="sideways")
    assert bad["status"] == "failed"


async def test_stream_download_and_cover(
    authed: AsyncClient, creds: dict[str, str], scanned: dict[str, Track], db: AsyncSession
) -> None:
    for fmt, media in (("mp3", "audio/mpeg"), ("flac", "audio/flac"), ("m4a", "audio/mp4"),
                       ("ogg", "audio/ogg")):  # fmt: skip
        t = pick(scanned, fmt)
        r = await authed.get(
            "/rest/stream", params={**creds, "id": f"tr-{t.id}", "maxBitRate": 128, "format": "mp3"}
        )
        assert r.status_code == 200 and r.headers["content-type"] == media
        assert len(r.content) == t.file_size  # original file, whatever was asked for
        assert r.headers["x-krill-transcoded"] == "0"
        part = await authed.get(
            "/rest/stream", params={**creds, "id": f"tr-{t.id}"}, headers={"Range": "bytes=0-9"}
        )
        assert part.status_code == 206 and part.content == r.content[:10]
    t = pick(scanned, "mp3")
    r = await authed.get("/rest/download", params={**creds, "id": f"tr-{t.id}"})
    assert r.status_code == 200 and "attachment" in r.headers["content-disposition"]
    assert len(r.content) == t.file_size

    album = (
        (await db.execute(select(Album).where(Album.art_track_id.is_not(None)))).scalars().first()
    )
    assert album is not None
    for cover_id in (f"al-{album.id}", f"ar-{album.album_artist_id}", f"tr-{album.art_track_id}"):
        r = await authed.get("/rest/getCoverArt", params={**creds, "id": cover_id, "size": 200})
        assert r.status_code == 200 and r.headers["content-type"] == "image/jpeg", cover_id
        assert r.content[:2] == b"\xff\xd8"
    r = await authed.get("/rest/getCoverArt", params={**creds, "id": "al-999999", "f": "json"})
    assert r.json()["subsonic-response"]["error"]["code"] == 70


async def test_lyrics(
    authed: AsyncClient, creds: dict[str, str], scanned: dict[str, Track], music: Path
) -> None:
    with_text = next(t for t in scanned.values() if "lyrics" in (t.tags or {}))
    got = (await ok(authed, creds, "getLyricsBySongId", id=f"tr-{with_text.id}"))["lyricsList"]
    (entry,) = got["structuredLyrics"]
    assert entry["synced"] is False and entry["line"] == [{"value": "Sine, sine, sine"}]

    flac = pick(scanned, "flac")
    lrc = (music / flac.relative_path).with_suffix(".lrc")
    lrc.write_text("[00:00.00]First\n[00:01.25]Second\n", encoding="utf-8")
    got = (await ok(authed, creds, "getLyricsBySongId", id=f"tr-{flac.id}"))["lyricsList"]
    lines = got["structuredLyrics"][0]["line"]
    assert lines == [{"start": 0, "value": "First"}, {"start": 1250, "value": "Second"}]
    xml = await call(authed, creds, "getLyricsBySongId", "xml", id=f"tr-{flac.id}")
    xml_lines = xml.findall(f"{NS}lyricsList/{NS}structuredLyrics/{NS}line")
    assert [(x.attrib["start"], x.text) for x in xml_lines] == [("0", "First"), ("1250", "Second")]


# --- personal metadata ------------------------------------------------------------------


async def _pm(db: AsyncSession, track_id: int) -> PersonalMetadata | None:
    while await worker.run_once("test"):  # file writes of "both"-mode fields
        pass
    db.expire_all()
    return await db.scalar(select(PersonalMetadata).where(PersonalMetadata.track_id == track_id))


async def test_stars_ratings_and_scrobbles(
    authed: AsyncClient, creds: dict[str, str], scanned: dict[str, Track], db: AsyncSession
) -> None:
    t = pick(scanned, "flac")
    album = (await db.execute(select(Album).order_by(Album.id))).scalars().first()
    assert album is not None
    # _pm expires the session, so keep plain ids rather than reading expired ORM attributes.
    tid, t_album_id = t.id, t.album_id
    album_id, artist_id = album.id, album.album_artist_id
    await ok(authed, creds, "star", id=f"tr-{tid}", albumId=f"al-{album_id}",
             artistId=f"ar-{artist_id}")  # fmt: skip
    pm = await _pm(db, tid)
    assert pm is not None and pm.loved is True
    starred = (await ok(authed, creds, "getStarred2"))["starred2"]
    assert [s["id"] for s in starred["song"]] == [f"tr-{tid}"]
    assert [a["id"] for a in starred["album"]] == [f"al-{album_id}"]
    assert [a["id"] for a in starred["artist"]] == [f"ar-{artist_id}"]
    assert "starred" in (await ok(authed, creds, "getSong", id=f"tr-{tid}"))["song"]
    listed = (await ok(authed, creds, "getAlbumList2", type="starred"))["albumList2"]["album"]
    assert [a["id"] for a in listed] == [f"al-{album_id}"]
    # Starring twice is fine.
    await ok(authed, creds, "star", albumId=f"al-{album_id}")
    await ok(authed, creds, "unstar", id=f"tr-{tid}", albumId=f"al-{album_id}",
             artistId=f"ar-{artist_id}")  # fmt: skip
    pm = await _pm(db, tid)
    assert pm is not None and pm.loved is False
    empty = (await ok(authed, creds, "getStarred2"))["starred2"]
    assert empty == {"artist": [], "album": [], "song": []}

    # Ratings: 1-5 stars to Krill's 0-100; 0 clears. Rating is "both" by default, so a job
    # writes the file and then the database copy.
    await ok(authed, creds, "setRating", id=f"tr-{tid}", rating=4)
    pm = await _pm(db, tid)
    assert pm is not None and pm.rating == 80
    assert (await ok(authed, creds, "getSong", id=f"tr-{tid}"))["song"]["userRating"] == 4
    highest = (await ok(authed, creds, "getAlbumList2", type="highest"))["albumList2"]["album"]
    assert highest[0]["id"] == f"al-{t_album_id}"
    await ok(authed, creds, "setRating", id=f"tr-{tid}", rating=0)
    pm = await _pm(db, tid)
    assert pm is not None and pm.rating is None
    bad = await call(authed, creds, "setRating", id=f"tr-{tid}", rating=9)
    assert bad["status"] == "failed"

    # Scrobbles: a submission counts a play; "now playing" counts nothing.
    await ok(authed, creds, "scrobble", id=f"tr-{tid}", submission="false")
    pm = await _pm(db, tid)
    assert pm is not None and pm.play_count == 0
    await ok(authed, creds, "scrobble", id=f"tr-{tid}", time=1_700_000_000_000)
    pm = await _pm(db, tid)
    assert pm is not None and pm.play_count == 1 and pm.last_played is not None
    assert pm.last_played.year == 2023
    song = (await ok(authed, creds, "getSong", id=f"tr-{tid}"))["song"]
    assert song["playCount"] == 1
    frequent = (await ok(authed, creds, "getAlbumList2", type="frequent"))["albumList2"]["album"]
    assert [a["id"] for a in frequent] == [f"al-{t_album_id}"]


async def test_rating_in_read_only_file_mode_fails(
    authed: AsyncClient, creds: dict[str, str], scanned: dict[str, Track], db: AsyncSession
) -> None:
    from app import settings_service
    from app.library import personal

    t = pick(scanned, "mp3")
    await personal.set_modes(db, {**await personal.modes(db), "rating": "file"})
    await settings_service.set_value(db, "library.read_only", True)
    await db.commit()
    bad = await call(authed, creds, "setRating", id=f"tr-{t.id}", rating=3)
    assert bad["status"] == "failed" and bad["error"]["code"] == 50
    assert "read-only" in bad["error"]["message"]


# --- playlists --------------------------------------------------------------------------


async def test_playlists(
    authed: AsyncClient, creds: dict[str, str], scanned: dict[str, Track], db: AsyncSession
) -> None:
    a, b, c = [t for _, t in sorted(scanned.items()) if t.status == "present"][:3]
    made = (
        await ok(
            authed, creds, "createPlaylist", name="Road trip", songId=[f"tr-{a.id}", f"tr-{b.id}"]
        )
    )["playlist"]
    assert made["name"] == "Road trip" and made["songCount"] == 2
    assert [e["id"] for e in made["entry"]] == [f"tr-{a.id}", f"tr-{b.id}"]
    pid = made["id"]
    # The web app sees the same playlist.
    web = (await authed.get("/api/playlists")).json()
    assert [p["name"] for p in web] == ["Road trip"]

    # A second one with the same name gets a free name rather than failing.
    again = (await ok(authed, creds, "createPlaylist", name="Road trip"))["playlist"]
    assert again["name"] != "Road trip"
    await ok(authed, creds, "deletePlaylist", id=again["id"])

    await ok(authed, creds, "updatePlaylist", playlistId=pid, name="Long drive",
             songIndexToRemove=0, songIdToAdd=[f"tr-{c.id}", f"tr-{c.id}"])  # fmt: skip
    got = (await ok(authed, creds, "getPlaylist", id=pid))["playlist"]
    assert got["name"] == "Long drive"
    assert [e["id"] for e in got["entry"]] == [f"tr-{b.id}", f"tr-{c.id}", f"tr-{c.id}"]
    listed = (await ok(authed, creds, "getPlaylists"))["playlists"]["playlist"]
    assert [(p["id"], p["songCount"]) for p in listed] == [(pid, 3)]

    # createPlaylist with playlistId replaces the songs.
    await ok(authed, creds, "createPlaylist", playlistId=pid, songId=[f"tr-{a.id}"])
    got = (await ok(authed, creds, "getPlaylist", id=pid))["playlist"]
    assert [e["id"] for e in got["entry"]] == [f"tr-{a.id}"]

    r = await authed.get("/rest/getCoverArt", params={**creds, "id": pid})
    assert r.status_code == 200

    # Smart playlists are read-only here.
    smart = (
        await authed.post("/api/playlists", json={"name": "Smart", "kind": "smart", "query": {}})
    ).json()
    sid = f"pl-{smart['id']}"
    assert (await ok(authed, creds, "getPlaylist", id=sid))["playlist"]["readonly"] is True
    bad = await call(authed, creds, "updatePlaylist", playlistId=sid, songIdToAdd=f"tr-{a.id}")
    assert bad["status"] == "failed" and bad["error"]["code"] == 50

    await ok(authed, creds, "deletePlaylist", id=pid)
    db.expire_all()
    names = [p.name for p in (await db.execute(select(Playlist))).scalars()]
    assert names == ["Smart"]
    gone = await call(authed, creds, "getPlaylist", id=pid)
    assert gone["error"]["code"] == 70


async def test_other_users_playlists_are_hidden(
    authed: AsyncClient, creds: dict[str, str], db: AsyncSession
) -> None:
    from app.models import User

    other = User(username="guest", password_hash="x")
    db.add(other)
    await db.flush()
    p = Playlist(user_id=other.id, name="Private", kind="manual")
    db.add(p)
    await db.commit()
    assert (await ok(authed, creds, "getPlaylists"))["playlists"] == {"playlist": []}
    assert (await call(authed, creds, "getPlaylist", id=f"pl-{p.id}"))["error"]["code"] == 70
    assert (await call(authed, creds, "deletePlaylist", id=f"pl-{p.id}"))["error"]["code"] == 70


def test_response_shapes() -> None:
    from app.subsonic.response import ok as render_ok

    r: Response | Any = render_ok(
        "xml", {"a": {"b": [{"x": 1}, {"x": 2}], "flag": True, "n": None}}
    )
    root = ET.fromstring(r.body)  # noqa: S314 (our own response)
    a = root.find(f"{NS}a")
    assert a is not None and a.attrib == {"flag": "true"}
    assert [b.attrib["x"] for b in a.findall(f"{NS}b")] == ["1", "2"]
