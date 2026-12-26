"""Health's "Fix all": the choices for each kind of finding, deleting duplicates by quality, tracks
missing from albums, and the library-wide MusicBrainz lookup (decision 189)."""

from pathlib import Path
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app import settings_service
from app.jobs import worker
from app.library import health_fix, health_mb, missing_tracks
from app.library.models import Album, AlbumRelease, Track
from tests.test_bulk import approve, items_of, undo
from tests.test_health_report import by_kind
from tests.test_musicbrainz import CONTACT, RELEASE, FakeMusicBrainz, release_json
from tests.test_musicbrainz import mb as mb
from tests.test_personal import fresh, run_queued


def track(path: str, **kw: Any) -> Track:
    kw.setdefault("tags", {})
    return Track(relative_path=path, **kw)


async def album_of(db: AsyncSession, scanned: dict[str, Track], prefix: str) -> list[Track]:
    album = next(t.album_id for p, t in scanned.items() if p.startswith(prefix))
    out = [t for t in scanned.values() if t.album_id == album]
    assert album and len(out) > 1
    # In its own folder first: one album also has a copy of a track elsewhere.
    return sorted(out, key=lambda t: (not t.relative_path.startswith(prefix), t.track_no or 0))


async def write(
    authed: AsyncClient, db: AsyncSession, ids: list[int], field: str, values: list[str] | None
) -> None:
    op = {"op": "set", "field": field, "values": values} if values else {"op": "clear", "field": field}  # fmt: skip  # noqa: E501
    r = await authed.post("/api/plans/batch", json={"target": {"track_ids": ids}, "ops": [op]})
    assert r.status_code == 201, r.text
    assert (await approve(authed, db, r.json()["id"]))["status"] == "applied"


async def fix(authed: AsyncClient, db: AsyncSession, kind: str, choice: str) -> dict[str, Any]:
    body = {"kind": kind, "choice": choice}
    shown = (await authed.post("/api/library/health-fix/preview", json=body)).json()
    r = await authed.post("/api/library/health-fix", json=body)
    assert r.status_code == 201, r.text
    plan = await approve(authed, db, r.json()["id"])
    assert plan["status"] == "applied", plan
    assert plan["result"]["applied"] == shown["tracks"]
    return plan


# --- file names ----------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        ("03 - Song.mp3", (None, 3, "Song")),
        ("03. Song.flac", (None, 3, "Song")),
        ("03_Song_Name.mp3", (None, 3, "Song Name")),
        ("1-03 Song.mp3", (1, 3, "Song")),
        ("2.11 - Song.mp3", (2, 11, "Song")),
        ("Artist - 07 - Song.mp3", (None, 7, "Song")),
        ("07.mp3", (None, 7, "07")),
        ("Song.mp3", (None, None, "Song")),
        ("1999 - Song.mp3", (None, None, "1999 - Song")),
        ("00 Intro.mp3", (None, None, "00 Intro")),
        ("7th Heaven.mp3", (None, None, "7th Heaven")),
    ],
)
def test_file_names(name: str, expected: tuple[int | None, int | None, str]) -> None:
    assert health_fix.parse_name(f"Folder/{name}") == expected


def test_a_title_keeps_a_number_that_is_not_the_tracks() -> None:
    assert health_fix.title_from_name(track("99 Luftballons.mp3", track_no=4)) == "99 Luftballons"
    assert health_fix.title_from_name(track("04 Song.mp3", track_no=4)) == "Song"
    assert health_fix.title_from_name(track("04 Song.mp3")) == "Song"


def test_numbers_from_names_never_give_two_tracks_one_number() -> None:
    names = ["01 A.mp3", "02 B.mp3", "02 C.mp3", "03 D.mp3", "E.mp3"]
    tracks = [track(n, id=i) for i, n in enumerate(names)]
    tracks[0].track_no = 3  # what "03 D" would become
    assert health_fix.numbers_from_names(tracks) == {}
    tracks[0].track_no = None
    assert health_fix.numbers_from_names(tracks) == {0: (None, 1), 3: (None, 3)}


# --- mixed tags ----------------------------------------------------------------------------


async def test_mixed_years_and_genres(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track]
) -> None:
    tracks = await album_of(db, scanned, "Test Tones/2019")
    ids = [t.id for t in tracks]
    await write(authed, db, ids, "date", ["2018-04-02"])
    await write(authed, db, ids[:1], "date", ["2021"])

    async def dates() -> list[list[str]]:
        return [(await fresh(db, i)).tags["date"] for i in ids]

    plan = await fix(authed, db, "mixed_years", "highest")
    assert await dates() == [["2021"]] * len(ids)
    await undo(authed, db, plan["id"])
    assert await dates() == [["2021"], *[["2018-04-02"]] * (len(ids) - 1)]
    plan = await fix(authed, db, "mixed_years", "lowest")  # the fuller date of that year
    assert await dates() == [["2018-04-02"]] * len(ids)
    await undo(authed, db, plan["id"])
    await fix(authed, db, "mixed_years", "all")
    assert await dates() == [["2018", "2021"]] * len(ids)

    await write(authed, db, ids, "genre", ["Techno"])
    await write(authed, db, ids[1:2], "genre", ["House"])

    async def genres() -> list[list[str]]:
        return [(await fresh(db, i)).genres for i in ids]

    plan = await fix(authed, db, "mixed_genres", "first")
    assert await genres() == [["Techno"]] * len(ids)
    await undo(authed, db, plan["id"])
    plan = await fix(authed, db, "mixed_genres", "last")
    assert await genres() == [["House"]] * len(ids)
    await undo(authed, db, plan["id"])
    await fix(authed, db, "mixed_genres", "all")
    assert await genres() == [["Techno", "House"]] * len(ids)


async def test_the_compilation_flag_and_titles_and_numbers(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track]
) -> None:
    tracks = await album_of(db, scanned, "Test Tones/2019")
    ids = [t.id for t in tracks]
    await write(authed, db, ids[:1], "compilation", ["1"])
    report = (await authed.get("/api/library/health-report")).json()
    assert by_kind(report, "mixed_compilation_flag")
    plan = await fix(authed, db, "mixed_compilation_flag", "remove")
    assert not any([(await fresh(db, i)).compilation for i in ids])
    await undo(authed, db, plan["id"])
    await fix(authed, db, "mixed_compilation_flag", "add")
    assert all([(await fresh(db, i)).compilation for i in ids])

    # "01 Track 1.flac", "02 Track 2.flac", …
    await write(authed, db, ids, "tracknumber", None)
    await write(authed, db, ids[:1], "title", None)
    await fix(authed, db, "missing_track_number", "filename")
    # "Carrier (copy).flac" says no number.
    n = len(ids)
    assert [(await fresh(db, i)).track_no for i in ids] == [*range(1, n), None]
    await fix(authed, db, "missing_tag", "filename")
    assert (await fresh(db, ids[0])).title == "Track 1"


async def test_a_choice_must_fit_the_kind(authed: AsyncClient, scanned: dict[str, Track]) -> None:
    body = {"kind": "mixed_years", "choice": "higher"}
    for path in ("/api/library/health-fix", "/api/library/health-fix/preview"):
        assert (await authed.post(path, json=body)).status_code == 422


# --- duplicates ----------------------------------------------------------------------------


def test_which_copy_stays() -> None:
    flac = track("A/song.flac", id=1, album_id=1, format="flac", sample_rate=44100, bit_depth=16)
    hires = track("A/song hi.flac", id=2, album_id=1, format="flac", sample_rate=96000, bit_depth=24)  # fmt: skip  # noqa: E501
    mp3 = track("A/song.mp3", id=3, album_id=1, format="mp3", bitrate=320_000)
    low = track("A/song low.mp3", id=4, album_id=1, format="mp3", bitrate=128_000)
    group, sizes = [low, flac, mp3, hires], {1: 10, 2: 3}

    def gone(copies: list[Track], *how: Any) -> tuple[list[Track], int]:
        pairs, left = health_fix.choose(copies, sizes, *how)
        assert all(keep in copies and keep is not t for t, keep in pairs)
        return [t for t, _ in pairs], left

    assert gone(group, True, False) == ([low, flac, mp3], 0)
    assert gone(group, False, False) == ([flac, mp3, hires], 0)

    # A copy on another album is that album's own, unless the user says otherwise.
    other = track("B/song.mp3", id=5, album_id=2, format="mp3", bitrate=320_000)
    assert gone([mp3, other], True, False) == ([], 1)
    assert gone([mp3, other], True, True) == ([other], 0)  # the fuller album
    # A copy on no album goes with the album's.
    loose = track("song.mp3", id=6, format="mp3", bitrate=128_000)
    assert gone([mp3, other, loose], True, False) == ([loose], 0)
    # Equal files: the shorter path stays.
    copy = track("A/song (copy).mp3", id=0, album_id=1, format="mp3", bitrate=320_000)
    assert gone([copy, mp3], True, False) == ([copy], 0)


@pytest.mark.parametrize(
    ("kbps", "higher", "copies", "stays"),
    [
        (320, True, ["flac", 320, 128], 320),
        (320, False, ["flac", 320, 128], 320),
        (320, True, ["flac", 256, 128], "flac"),  # none: up from there
        (320, False, ["flac", 256, 128], 256),  # or down
        (192, True, [128, 256, 320, "flac"], 256),  # the nearest that way
        (192, False, [64, 128, 256], 128),
        (320, True, [256, 128], 256),  # nothing that way: the nearest the other
        (320, False, ["hires", "flac"], "flac"),
        (256, False, [262, 128], 262),  # a variable bitrate made at 256
        (320, True, [None, 128], 128),  # an unknown one only when there is nothing else
        (320, False, [None, "flac"], "flac"),
    ],
)
def test_the_copy_at_a_bitrate_stays(
    kbps: int, higher: bool, copies: list[int | str | None], stays: int | str
) -> None:
    def copy(i: int, q: int | str | None) -> Track:
        if isinstance(q, str):
            rate, depth = (96000, 24) if q == "hires" else (44100, 16)
            return track(q, id=i, album_id=1, format="flac", sample_rate=rate, bit_depth=depth,
                         bitrate=900_000)  # fmt: skip
        return track(str(q), id=i, album_id=1, format="mp3", bitrate=q and q * 1000)

    group = [copy(i, q) for i, q in enumerate(copies, 1)]
    pairs, left = health_fix.choose(group, {}, higher, False, kbps)
    assert left == 0 and len(pairs) == len(copies) - 1
    assert {keep.relative_path for _, keep in pairs} == {str(stays)}


async def test_delete_duplicates(
    authed: AsyncClient, db: AsyncSession, music: Path, scanned: dict[str, Track]
) -> None:
    one, two = (await album_of(db, scanned, "Test Tones/2019"))[:2]
    two_id, one_id = two.id, one.id
    await run_queued(db)  # audio hashes
    # Another encoding of a song on the same album.
    row, one = await fresh(db, two_id), await fresh(db, one_id)
    row.title, row.track_no, row.duration = one.title, one.track_no, one.duration
    row.format, row.bitrate, row.bit_depth = "mp3", 128_000, None
    await db.commit()

    report = (await authed.get("/api/library/health-report")).json()
    songs = [f for f in by_kind(report, "duplicate") if two_id in f["track_ids"]]
    assert len(songs) == 1 and one_id in songs[0]["track_ids"]
    assert not songs[0]["detail"]["identical"]
    assert "MP3 128 kbps" in [f["quality"] for f in songs[0]["detail"]["files"]]

    body = {"kind": "duplicate", "choice": "higher"}
    shown = (await authed.post("/api/library/health-fix/preview", json=body)).json()
    assert shown["bytes"] > 0 and not shown["permanent"]
    # Down from 160 kbps the lossless one goes instead, and the dialog says what stays.
    ask = {**body, "choice": "lower", "bitrate": 160}
    down = (await authed.post("/api/library/health-fix/preview", json=ask)).json()
    assert any("keeps MP3 128 kbps" in e for e in down["examples"]), down["examples"]
    for bad in ({**ask, "bitrate": 0}, {"kind": "mixed_years", "choice": "all", "bitrate": 320}):
        r = await authed.post("/api/library/health-fix/preview", json=bad)
        assert r.status_code == 422
    path = music / (await fresh(db, two_id)).relative_path
    plan = await fix(authed, db, "duplicate", "higher")
    gone = {i["track_id"] for i in await items_of(authed, plan["id"])}
    assert two_id in gone and one_id not in gone
    assert not path.exists()
    # Never every copy of a song.
    for f in by_kind(report, "duplicate"):
        assert set(f["track_ids"]) - gone
    await undo(authed, db, plan["id"])
    assert path.exists()


# --- missing tracks ------------------------------------------------------------------------


def test_numbers_left_out() -> None:
    assert missing_tracks.left_out([2, 4, 5]) == [1, 3]
    assert missing_tracks.left_out([1, 2, 3]) == []
    assert missing_tracks.left_out([]) == []
    assert missing_tracks.left_out([101, 102, 104]) == [103]
    assert missing_tracks.number_ranges([1, 3, 7, 8, 9]) == "1, 3, 7-9"


def test_not_in_a_release() -> None:
    release = [
        {"disc": 1, "number": 1, "title": "Intro"},
        {"disc": 1, "number": 2, "title": "Café (feat. Someone)"},
        {"disc": 1, "number": 3, "title": "End"},
    ]
    assert missing_tracks.not_in(release, [(None, 1, "x"), (1, None, "CAFE")]) == release[2:]


async def test_missing_tracks_from_numbers_and_musicbrainz(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track], mb: FakeMusicBrainz
) -> None:
    tracks = await album_of(db, scanned, "Edge Case")
    album = await db.get(Album, tracks[0].album_id)
    assert album is not None
    album_id, n, title = album.id, len(tracks), album.title
    listed = release_json(album, [*tracks, tracks[0], tracks[0]])
    for t, theirs in zip(tracks, listed["media"][0]["tracks"], strict=False):
        theirs["title"] = theirs["recording"]["title"] = t.title
    # The first track goes: a gap the numbers show. The last two only MusicBrainz knows of.
    tracks[0].status = "missing"
    await db.commit()

    flags = {"rules": ["missing_tracks", "missing_tracks_musicbrainz"], "album_id": album_id}
    r = await authed.post("/api/library/album-flags", json=flags)
    assert r.json()[0]["flags"] == ["missing_tracks"]
    report = (await authed.get("/api/library/health-report")).json()
    found = [f for f in by_kind(report, "missing_tracks") if f["album_id"] == album_id]
    assert found[0]["detail"]["discs"] == {"1": [1]} and title in found[0]["summary"]

    # Without a contact there is no lookup.
    body = {"what": "missing_tracks"}
    assert (await authed.post("/api/library/health-lookup", json=body)).status_code == 409
    await settings_service.set_value(db, "musicbrainz.contact", CONTACT)
    await db.commit()
    mb.releases[RELEASE] = listed
    credit = [{"name": album.album_artist, "joinphrase": "", "artist": {"id": "ar"}}]
    mb.search = [
        {"id": "other", "title": f"{title} (Live)", "artist-credit": credit, "track-count": n + 2},
        {"id": RELEASE, "title": title.upper(), "artist-credit": credit, "track-count": n + 2},
    ]
    body["album_id"] = album_id  # type: ignore[assignment]
    await run_queued(db)
    r = await authed.post("/api/library/health-lookup", json=body)
    assert r.status_code == 202, r.text
    # One at a time: the same again is that job, another is refused.
    assert (await authed.post("/api/library/health-lookup", json=body)).json()["id"] == r.json()[
        "id"
    ]
    other = {"what": "missing_tag", "field": "date"}
    assert (await authed.post("/api/library/health-lookup", json=other)).status_code == 409
    assert (await authed.get("/api/library/health-lookup")).json()["id"] == r.json()["id"]
    assert not await worker.run_once("main")  # only the slow lane takes it
    assert await worker.run_once("slow", slow=True)
    job = (await authed.get(f"/api/jobs/{r.json()['id']}")).json()
    assert job["result"]["found"] == 1, (job, [str(q.url) for _, q in mb.requests])
    assert (await authed.get("/api/library/health-lookup")).json() is None

    report = (await authed.get("/api/library/health-report")).json()
    found = by_kind(report, "missing_tracks_musicbrainz")
    assert [f["album_id"] for f in found] == [album_id]
    assert [t["number"] for t in found[0]["detail"]["tracks"]] == [1, n + 1, n + 2]
    assert found[0]["detail"]["url"].endswith(RELEASE)
    r = await authed.post("/api/library/album-flags", json=flags)
    assert r.json()[0]["flags"] == ["missing_tracks", "missing_tracks_musicbrainz"]

    # Checked: not again until something changes.
    db.expire_all()
    due = await health_mb._albums_to_check(db, None)  # pyright: ignore[reportPrivateUsage]
    stored = await db.scalar(select(AlbumRelease).where(AlbumRelease.album_id == album_id))
    assert stored is not None
    assert (album_id in due) == (stored.track_count != (await db.get(Album, album_id)).track_count)  # type: ignore[union-attr]


async def test_missing_tags_from_musicbrainz_become_a_plan(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track], mb: FakeMusicBrainz
) -> None:
    await settings_service.set_value(db, "musicbrainz.contact", CONTACT)
    tracks = await album_of(db, scanned, "Edge Case")
    ids = [t.id for t in tracks]
    album = await db.get(Album, tracks[0].album_id)
    assert album is not None
    album.mb_release_id = RELEASE
    release = release_json(album, tracks)
    release["genres"] = [{"name": "deep house", "count": 1}, {"name": "ambient", "count": 5}]
    release["label-info"] = [{"label": {"name": "Warp"}}]
    mb.releases[RELEASE] = release
    for t in tracks:
        t.tags = {k: v for k, v in t.tags.items() if k not in {"genre", "label"}}
    await db.commit()

    async def lookup(**body: Any) -> dict[int, dict[str, Any]]:
        r = await authed.post("/api/library/health-lookup", json=body)
        assert r.status_code == 202, r.text
        assert await worker.run_once("slow", slow=True)
        job = (await authed.get(f"/api/jobs/{r.json()['id']}")).json()
        assert job["status"] == "done", job
        plan_id = job["result"]["plan_id"]
        items = await items_of(authed, plan_id) if plan_id else []
        return {i["track_id"]: {f: c["new"] for f, c in i["changes"].items()} for i in items}

    album_id = album.id
    got = await lookup(what="missing_tag", field="label", album_id=album_id)
    assert got == {i: {"label": ["Warp"]} for i in ids}
    got = await lookup(what="missing_tag", field="genre", album_id=album_id)
    assert got == {i: {"genre": ["Ambient", "Deep House"]} for i in ids}
    # Every track has a title: nothing to do, and never a change to a value that is there.
    assert await lookup(what="missing_tag", field="title", album_id=album_id) == {}

    # Several tags at once: one request for the album, and only what each track lacks.
    release["barcode"] = "0123456789012"
    release["label-info"] = [{"label": {"name": "Warp"}, "catalog-number": "WARP 1"}]
    release["media"][0]["format"] = "CD"
    db.expire_all()
    one = await fresh(db, ids[0])
    one.tags = {**one.tags, "label": ["Mine"]}
    await db.commit()
    asked = len(mb.requests)
    many = ["label", "genre", "title", "catalognumber", "barcode", "media"]
    got = await lookup(what="missing_tag", fields=many, album_id=album_id)
    assert len(mb.requests) == asked + 1
    new = {
        "genre": ["Ambient", "Deep House"],
        "catalognumber": ["WARP 1"],
        "barcode": ["0123456789012"],
        "media": ["CD"],
    }
    assert got == {i: new if i == ids[0] else {**new, "label": ["Warp"]} for i in ids}

    for bad in ({}, {"fields": []}, {"fields": ["composer"]}):
        r = await authed.post("/api/library/health-lookup", json={"what": "missing_tag", **bad})
        assert r.status_code == 422
