"""Track query engine, quick search, saved filters and per-user settings (T3.4, T3.7, T3.1)."""

from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.library.models import Album, Artist, LibraryRoot, PersonalMetadata, Playlist, Track
from app.models import User
from app.radio.models import Mix, RadioStation

ROWS: list[dict[str, Any]] = [
    {"title": "Alpha", "artist": "Zed", "album": "First", "year": 1990, "genre": "Rock",
     "tags": {"mood": ["Calm", "Warm"]}, "bitrate": 320},
    {"title": "Beta", "artist": "Abba", "album": "Gold", "year": 1979, "genre": "Pop",
     "tags": {"mood": ["Happy"]}, "bitrate": 128},
    {"title": "Gamma ray", "artist": "abba", "album": "Gold", "year": 1979, "genre": "Pop",
     "track_no": 2, "bitrate": 256},
    {"title": "Delta 100%", "artist": None, "album": None, "year": None, "genre": None},
    {"title": "Epsilon", "artist": "Mid", "album": "Second", "year": 2005, "genre": "Jazz",
     "status": "missing"},
]  # fmt: skip


@pytest.fixture
async def rows(db: AsyncSession) -> dict[str, int]:
    root = LibraryRoot(name="Synthetic", rel_path="synthetic")
    db.add(root)
    await db.flush()
    ids: dict[str, int] = {}
    for i, r in enumerate(ROWS):
        t = Track(
            library_root_id=root.id,
            relative_path=f"f/{i}.flac",
            folder="f",
            file_size=1000 + i,
            mtime=0.0,
            format="flac",
            **{"tags": {}, **r},
        )
        db.add(t)
        await db.flush()
        ids[r["title"]] = t.id
    await db.commit()
    return ids


async def query(authed: AsyncClient, **body: Any) -> dict[str, Any]:
    r = await authed.post("/api/tracks/query", json=body)
    assert r.status_code == 200, r.text
    return r.json()


def titles(page: dict[str, Any]) -> list[str]:
    return [t["title"] for t in page["items"]]


def rule(field: str, op: str, value: Any = None, values: Any = None) -> dict[str, Any]:
    return {"op": "and", "rules": [{"field": field, "op": op, "value": value, "values": values}]}


async def test_default_sort_hides_missing_and_counts(authed: AsyncClient, rows: dict) -> None:
    page = await query(authed, with_total=True)
    # Artist, album, disc, track: empty artist first, "Abba"/"abba" together case-insensitively.
    assert titles(page) == ["Delta 100%", "Beta", "Gamma ray", "Alpha"]
    assert page["total"] == 4
    assert "Epsilon" in titles(await query(authed, include_missing=True))


@pytest.mark.parametrize(
    ("flt", "expected"),
    [
        (rule("artist", "eq", "ABBA"), {"Beta", "Gamma ray"}),
        (rule("artist", "neq", "abba"), {"Alpha", "Delta 100%"}),
        (rule("title", "contains", "MMA"), {"Gamma ray"}),
        (rule("title", "contains", "100%"), {"Delta 100%"}),
        (rule("title", "contains", "_"), set()),
        (rule("title", "starts_with", "al"), {"Alpha"}),
        (rule("genre", "in", values=["pop", "rock"]), {"Alpha", "Beta", "Gamma ray"}),
        (rule("genre", "empty"), {"Delta 100%"}),
        # not_in keeps blank values; the column filter adds "not_empty" to drop them.
        (rule("genre", "not_in", values=["POP"]), {"Alpha", "Delta 100%"}),
        (rule("year", "not_in", values=[1979]), {"Alpha", "Delta 100%"}),
        (rule("tag:mood", "not_in", values=["calm"]), {"Beta", "Gamma ray", "Delta 100%"}),
        (rule("year", "between", values=[1980, 2000]), {"Alpha"}),
        (rule("year", "lt", 1990), {"Beta", "Gamma ray"}),
        (rule("year", "empty"), {"Delta 100%"}),
        (rule("bitrate", "gte", 256), {"Alpha", "Gamma ray"}),
        (rule("tag:mood", "eq", "calm"), {"Alpha"}),
        (rule("tag:mood", "contains", "app"), {"Beta"}),
        (rule("tag:mood", "not_empty"), {"Alpha", "Beta"}),
        (rule("tag:mood", "empty"), {"Gamma ray", "Delta 100%"}),
        (rule("added", "last_days", 1), {"Alpha", "Beta", "Gamma ray", "Delta 100%"}),
        (rule("compilation", "eq", True), set()),
        (
            {"op": "or", "rules": [
                {"field": "year", "op": "gt", "value": 1985},
                {"op": "and", "rules": [{"field": "genre", "op": "eq", "value": "pop"},
                                        {"field": "track_no", "op": "eq", "value": 2}]},
            ]},
            {"Alpha", "Gamma ray"},
        ),
    ],
)  # fmt: skip
async def test_filters(authed: AsyncClient, rows: dict, flt: dict, expected: set[str]) -> None:
    assert set(titles(await query(authed, filter=flt))) == expected


async def test_filter_by_track_ids(authed: AsyncClient, rows: dict) -> None:
    """How the Android app asks for what is on the phone: tracks, and the albums holding them."""
    chosen = (await query(authed))["items"][::2]
    flt = rule("id", "in", values=[t["id"] for t in chosen])
    assert {t["id"] for t in (await query(authed, filter=flt))["items"]} == {
        t["id"] for t in chosen
    }
    r = await authed.post("/api/albums/query", json={"filter": flt})
    assert r.status_code == 200, r.text
    assert {a["id"] for a in r.json()["items"]} == {t["album_id"] for t in chosen if t["album_id"]}


async def test_full_text_search_is_prefix_based(authed: AsyncClient, rows: dict) -> None:
    assert titles(await query(authed, q="gam")) == ["Gamma ray"]
    assert set(titles(await query(authed, q="abb gold"))) == {"Beta", "Gamma ray"}
    assert len(titles(await query(authed, q="!!!"))) == 4  # no words: no search


@pytest.mark.parametrize(
    "sort",
    [
        [{"field": "title"}],
        [{"field": "year", "desc": True}, {"field": "title"}],
        [{"field": "artist"}, {"field": "bitrate", "desc": True}],
        [{"field": "added", "desc": True}],
        [{"field": "tag:mood"}, {"field": "title", "desc": True}],
        [{"field": "rating", "desc": True}],
    ],
)
async def test_keyset_pages_match_one_big_page(
    authed: AsyncClient, rows: dict, sort: list[dict[str, Any]]
) -> None:
    full = titles(await query(authed, sort=sort, limit=100))
    seen: list[str] = []
    cursor = None
    while True:
        page = await query(authed, sort=sort, limit=1, cursor=cursor)
        seen += titles(page)
        cursor = page["next_cursor"]
        if not cursor:
            break
    assert seen == full and len(full) == 4
    by_offset = [titles(await query(authed, sort=sort, limit=1, offset=i))[0] for i in range(4)]
    assert by_offset == full


async def test_personal_fields_are_the_callers(
    authed: AsyncClient, db: AsyncSession, rows: dict
) -> None:
    owner = (await db.execute(select(User))).scalar_one()
    other = User(username="someone", password_hash="x")
    db.add(other)
    await db.flush()
    db.add(PersonalMetadata(user_id=owner.id, track_id=rows["Beta"], rating=80, loved=True))
    db.add(PersonalMetadata(user_id=other.id, track_id=rows["Alpha"], rating=100, play_count=9))
    await db.commit()
    page = await query(authed, filter=rule("rating", "gte", 60))
    assert titles(page) == ["Beta"]
    assert page["items"][0]["rating"] == 80 and page["items"][0]["loved"] is True
    folder = await authed.get("/api/folders", params={"folder_id": page["items"][0]["folder_id"]})
    assert folder.json()["name"] == "f"
    assert titles(await query(authed, filter=rule("loved", "eq", True))) == ["Beta"]
    assert titles(await query(authed, filter=rule("play_count", "gt", 0))) == []
    rated = await query(authed, sort=[{"field": "rating", "desc": True}])
    assert titles(rated)[0] == "Beta"


@pytest.mark.parametrize(
    "body",
    [
        {"filter": rule("nope", "eq", "x")},
        {"filter": rule("title", "gt", "x")},
        {"filter": rule("year", "eq", "1990")},
        {"filter": rule("year", "eq", 1990.5)},
        {"filter": rule("added", "gt", "not a date")},
        {"filter": rule("year", "between", values=[1])},
        {"filter": rule("tag:Bad Name!", "eq", "x")},
        {"filter": rule("loved", "eq", "yes")},
        {"sort": [{"field": "nope"}]},
        {"cursor": "garbage"},
        {"sort": [{"field": "year"}], "cursor": "W1sieCJdLCAxXQ"},  # ["x"] for a number key
    ],
)
async def test_bad_queries_are_422(authed: AsyncClient, rows: dict, body: dict) -> None:
    r = await authed.post("/api/tracks/query", json=body)
    assert r.status_code == 422, r.text


async def test_deep_or_large_filters_are_rejected(authed: AsyncClient) -> None:
    g: dict[str, Any] = {"op": "and", "rules": []}
    for _ in range(7):
        g = {"op": "and", "rules": [g]}
    assert (await authed.post("/api/tracks/query", json={"filter": g})).status_code == 422
    many = {"op": "or", "rules": [{"op": "and", "rules": [rule("year", "eq", 1)] * 60}] * 2}
    assert (await authed.post("/api/tracks/query", json={"filter": many})).status_code == 422


async def test_quick_search(authed: AsyncClient, db: AsyncSession, rows: dict) -> None:
    db.add(Album(group_key="k", title="Gold", album_artist="ABBA"))
    db.add(Artist(name="ABBA", name_key="abba"))
    await db.commit()
    r = await authed.get("/api/search", params={"q": "gold"})
    body = r.json()
    assert {t["title"] for t in body["tracks"]} == {"Beta", "Gamma ray"}
    assert [a["title"] for a in body["albums"]] == ["Gold"]
    assert (await authed.get("/api/search", params={"q": "abb"})).json()["artists"][0][
        "name"
    ] == "ABBA"


async def test_quick_search_finds_labels_playlists_stations_and_mixes(
    authed: AsyncClient, db: AsyncSession, rows: dict
) -> None:
    uid = (await db.execute(select(User.id))).scalar_one()
    track = await db.get(Track, rows["Beta"])
    assert track is not None
    track.tags = {**track.tags, "label": ["Warp Records"]}
    db.add(Playlist(user_id=uid, name="Warp favourites"))
    db.add(RadioStation(user_id=uid, name="Warp Radio", stream_url="http://s.example/live"))
    db.add(Mix(user_id=uid, url="https://m.example/1", source="other", title="Set", artist="Warpy"))
    await db.commit()
    body = (await authed.get("/api/search", params={"q": "warp"})).json()
    assert [x["name"] for x in body["labels"]] == ["Warp Records"]
    assert [x["name"] for x in body["playlists"]] == ["Warp favourites"]
    assert [x["name"] for x in body["stations"]] == ["Warp Radio"]
    assert [(x["name"], x["detail"]) for x in body["mixes"]] == [("Set", "Warpy")]


async def test_saved_filters_round_trip(authed: AsyncClient, rows: dict) -> None:
    q = {"filter": rule("genre", "eq", "pop"), "sort": [{"field": "title", "desc": True}]}
    r = await authed.post("/api/saved-filters", json={"name": "Pop", "query": q})
    assert r.status_code == 201, r.text
    fid = r.json()["id"]
    dup = await authed.post("/api/saved-filters", json={"name": "Pop", "query": {}})
    assert dup.status_code == 409
    bad = await authed.post("/api/saved-filters", json={"name": "Bad", "query": {
        "filter": rule("nope", "eq", 1)}})  # fmt: skip
    assert bad.status_code == 422

    saved = (await authed.get("/api/saved-filters")).json()
    assert [s["name"] for s in saved] == ["Pop"]
    assert titles(await query(authed, **saved[0]["query"])) == ["Gamma ray", "Beta"]

    r = await authed.patch(f"/api/saved-filters/{fid}", json={"name": "Pop music"})
    assert r.json()["name"] == "Pop music" and r.json()["query"]["sort"][0]["desc"] is True
    assert (await authed.delete(f"/api/saved-filters/{fid}")).status_code == 204
    assert (await authed.get("/api/saved-filters")).json() == []
    assert (await authed.delete(f"/api/saved-filters/{fid}")).status_code == 404


async def test_user_settings(authed: AsyncClient) -> None:
    assert (await authed.get("/api/me/settings")).json() == {}
    theme = {"mode": "dark", "accent": {"dark": "#c6ff3d"}}
    r = await authed.put("/api/me/settings/ui.theme", json={"value": theme})
    assert r.status_code == 200
    assert (await authed.get("/api/me/settings")).json() == {"ui.theme": theme}
    # Only the ui.* namespace: server settings cannot be reached.
    r = await authed.put("/api/me/settings/library.read_only", json={"value": False})
    assert r.status_code == 422
    big = await authed.put("/api/me/settings/ui.big", json={"value": "x" * 40_000})
    assert big.status_code == 413
    assert (await authed.delete("/api/me/settings/ui.theme")).status_code == 204
    assert (await authed.get("/api/me/settings")).json() == {}


async def test_column_values(authed: AsyncClient, rows: dict) -> None:
    async def values(**body: Any) -> dict[str, Any]:
        r = await authed.post("/api/tracks/values", json=body)
        assert r.status_code == 200, r.text
        return r.json()

    # Text groups without case; the blank value is null and sorts first; missing files are out.
    out = await values(field="artist")
    assert out["more"] is False
    assert [(v["value"] and v["value"].lower(), v["count"]) for v in out["values"]] == [
        (None, 1), ("abba", 2), ("zed", 1)
    ]  # fmt: skip
    assert (await values(field="year", limit=2)) == {
        "values": [{"value": None, "count": 1}, {"value": 1979, "count": 2}],
        "more": True,
    }
    assert [v["value"] for v in (await values(field="genre", search="O"))["values"]] == [
        "Pop", "Rock"
    ]  # fmt: skip
    # Values come from the query's tracks only.
    flt = rule("genre", "eq", "pop")
    assert [v["value"] for v in (await values(field="title", query={"filter": flt}))["values"]] == [
        "Beta", "Gamma ray"
    ]  # fmt: skip
    for bad in ({"field": "added"}, {"field": "tag:mood"}, {"field": "nope"}):
        assert (await authed.post("/api/tracks/values", json=bad)).status_code == 422


async def test_virtual_tags(authed: AsyncClient, db: AsyncSession, rows: dict) -> None:
    user = (await db.execute(select(User))).scalar_one()
    db.add(PersonalMetadata(user_id=user.id, track_id=rows["Alpha"], rating=90))
    await db.commit()
    decade = "{genre}[ {decade}s]"
    page = await query(
        authed,
        sort=[{"field": "title"}],
        virtual=[
            decade,
            "[{track:03} - ]{title}",
            "{label|mood}",
            "[{rating} stars]",
            "100% {year}",
        ],
    )
    assert {t["title"]: t["virtual"] for t in page["items"]} == {
        "Alpha": ["Rock 1990s", "Alpha", "Calm", "4.5 stars", "100% 1990"],
        "Beta": ["Pop 1970s", "Beta", "Happy", "", "100% 1979"],
        "Delta 100%": ["", "Delta 100%", "", "", "100% "],
        "Gamma ray": ["Pop 1970s", "002 - Gamma ray", "", "", "100% 1979"],
    }
    # It sorts, pages, filters and lists its values like any other column.
    field = f"virtual:{decade}"
    sort = [{"field": field, "desc": True}, {"field": "title"}]
    first = await query(authed, sort=sort, limit=2)
    rest = await query(authed, sort=sort, limit=2, cursor=first["next_cursor"])
    assert titles(first) + titles(rest) == ["Alpha", "Beta", "Gamma ray", "Delta 100%"]
    assert titles(await query(authed, filter=rule(field, "eq", "pop 1970S"))) == [
        "Beta",
        "Gamma ray",
    ]
    r = await authed.post("/api/tracks/values", json={"field": field, "search": "pop"})
    assert r.json()["values"] == [{"value": "Pop 1970s", "count": 2}]
    for wrong in ("no tag", "{title", "{title} ]", "[a [{title}]]", "[x]{title}", "{ti'tle}"):
        r = await authed.post("/api/tracks/query", json={"virtual": [wrong]})
        assert r.status_code == 422, wrong
