"""Library health reports (T4.7): every deliberate problem in the test library is reported, and
each fix builds a change plan."""

from pathlib import Path
from typing import Any

from httpx import AsyncClient
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from app.library.models import Track
from tests.test_bulk import approve, items_of
from tests.test_personal import run_queued
from tests.test_scan import run_job


def by_kind(report: dict[str, Any], kind: str) -> list[dict[str, Any]]:
    return [f for f in report["findings"] if f["kind"] == kind]


def ids_of(ids: dict[str, int], *paths: str) -> set[int]:
    return {ids[p] for p in paths}


async def test_deliberate_problems_are_reported(
    authed: AsyncClient, db: AsyncSession, music: Path, scanned: dict[str, Track]
) -> None:
    path_ids = {p: t.id for p, t in scanned.items()}
    band_ids = {i for p, i in path_ids.items() if p.startswith("The Band/")}
    # A file the scanner cannot read.
    (music / "Unsorted" / "broken.mp3").write_bytes(b"not audio at all" * 64)
    await run_job(db, "scan", {"full": True})
    await run_queued(db)  # audio hashes, for duplicates

    r = await authed.get("/api/library/health-report")
    assert r.status_code == 200, r.text
    report = r.json()

    dup = [set(f["track_ids"]) for f in by_kind(report, "duplicate")]
    # The deliberate copy; the untagged 440 Hz tone also matches a compilation track's audio.
    assert ids_of(path_ids, "Test Tones/2019 - Signal Path/01 Track 1.flac",
                  "Duplicates/Carrier (copy).flac") in dup  # fmt: skip
    assert ids_of(path_ids, "Unsorted/untagged.ogg",
                  "Compilations/Various Tones Vol. 1/05 Track 5.ogg") in dup  # fmt: skip

    missing = {f["detail"]["field"]: set(f["track_ids"]) for f in by_kind(report, "missing_tag")}
    assert ids_of(path_ids, "Unsorted/untagged.ogg", "Unsorted/no title.m4a") <= missing["title"]
    assert ids_of(path_ids, "Unsorted/untagged.ogg", "Unsorted/no album.mp3") <= missing["album"]
    assert all(f["fix"]["kind"] == "batch" for f in by_kind(report, "missing_tag"))
    # How many tracks lack each common tag, checked for or not.
    assert {f: len(ids) for f, ids in missing.items()}.items() <= report["missing"].items()
    assert report["missing"]["composer"] > 0

    numbers = {i for f in by_kind(report, "missing_track_number") for i in f["track_ids"]}
    assert ids_of(path_ids, "Unsorted/no album.mp3", "Unsorted/untagged.ogg") <= numbers

    no_art = {i for f in by_kind(report, "missing_art") for i in f["track_ids"]}
    assert ids_of(path_ids, "Edge Case Ensemble/2022 - Questions/01 Track 1.mp3") <= no_art

    spelling = by_kind(report, "album_artist_spelling")
    assert spelling and set(spelling[0]["track_ids"]) == band_ids
    assert spelling[0]["fix"]["ops"] == [
        {"op": "set", "field": "albumartist", "values": ["The Band"]}
    ]
    years = by_kind(report, "mixed_years")
    assert any(set(f["track_ids"]) <= band_ids for f in years)

    errors = by_kind(report, "scan_error")
    assert [f["detail"]["path"] for f in errors] == ["Unsorted/broken.mp3"]
    assert report["counts"]["duplicate"] == len(dup) == 2


async def test_fix_becomes_a_plan(
    authed: AsyncClient, db: AsyncSession, music: Path, scanned: dict[str, Track]
) -> None:
    report = (await authed.get("/api/library/health-report")).json()
    fix = by_kind(report, "album_artist_spelling")[0]["fix"]
    r = await authed.post(
        "/api/plans/batch", json={"target": {"track_ids": fix["track_ids"]}, "ops": fix["ops"]}
    )
    assert r.status_code == 201, r.text
    items = await items_of(authed, r.json()["id"])
    assert [i["changes"]["albumartist"]["new"] for i in items] == [["The Band"]]
    out = await approve(authed, db, r.json()["id"])
    assert out["status"] == "applied", out
    # Regrouped into one album: the spelling finding is gone.
    report = (await authed.get("/api/library/health-report")).json()
    assert by_kind(report, "album_artist_spelling") == []


async def test_album_flags_follow_the_chosen_rules(
    authed: AsyncClient, scanned: dict[str, Track]
) -> None:
    async def flags_of(**body: Any) -> dict[int, list[str]]:
        r = await authed.post("/api/library/album-flags", json=body)
        assert r.status_code == 200, r.text
        return {x["id"]: x["flags"] for x in r.json()}

    no_art = scanned["Edge Case Ensemble/2022 - Questions/01 Track 1.mp3"].album_id
    assert no_art is not None
    got = await flags_of(rules=["missing_art"])
    assert got[no_art] == ["missing_art"]
    assert all(f == ["missing_art"] for f in got.values())

    # No genre is in the list yet, so every album with a genre breaks that rule; adding them
    # all (the rebuild) clears it.
    with_genre = {t.album_id for t in scanned.values() if t.genres and t.album_id}
    both = ["genre_not_listed", "missing_art"]
    got = await flags_of(rules=both)
    assert with_genre <= {a for a, f in got.items() if "genre_not_listed" in f}
    assert got[no_art][-1] == "missing_art"  # in the rules' order
    assert await flags_of(rules=both, album_id=no_art) == {no_art: got[no_art]}
    await authed.post("/api/vocab/genres/rebuild?apply=true")
    got = await flags_of(rules=both)
    assert not any("genre_not_listed" in f for f in got.values())


async def test_the_genre_rule_goes_by_the_chosen_list(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track]
) -> None:
    track = await db.get(Track, next(t.id for t in scanned.values() if t.album_id and t.genres))
    assert track is not None
    album = track.album_id
    await db.execute(update(Track).where(Track.album_id == album).values(genres=["Drum  AND Bass"]))
    await db.commit()

    async def listed() -> tuple[bool, dict[str, bool]]:
        body = {"rules": ["genre_not_listed"], "album_id": album}
        flagged = (await authed.post("/api/library/album-flags", json=body)).json()
        terms = (await authed.get("/api/vocab?kind=genre")).json()
        return not flagged, {t["name"]: t["listed"] for t in terms}

    async def choose(which: str) -> None:
        r = await authed.put("/api/me/settings/ui.genre_list", json={"value": which})
        assert r.status_code == 200

    assert await authed.post("/api/vocab", json={"kind": "genre", "name": "Krillcore"})
    ok, terms = await listed()  # the user's own list, until they choose
    assert not ok and terms["Krillcore"] and not terms["Drum AND Bass"]
    await choose("musicbrainz")
    ok, terms = await listed()
    assert ok and terms["Drum AND Bass"] and not terms["Krillcore"]
    await db.execute(update(Track).where(Track.album_id == album).values(genres=["Krillcore"]))
    await db.commit()
    assert not (await listed())[0]
    await choose("own")  # still as it was
    assert (await listed())[0]


async def test_album_flags_of_the_users_own_rules(
    authed: AsyncClient, scanned: dict[str, Track]
) -> None:
    async def broken(when: str, **rule: Any) -> set[int]:
        custom = [{"id": "custom:x", "name": "Mine", "when": when, **rule}]
        r = await authed.post("/api/library/album-flags", json={"custom": custom})
        assert r.status_code == 200, r.text
        assert all(x["flags"] == ["custom:x"] for x in r.json())
        return {x["id"] for x in r.json()}

    formats: dict[int, set[str]] = {}
    titles: dict[int, set[str | None]] = {}
    for t in scanned.values():
        if t.album_id:
            formats.setdefault(t.album_id, set()).add((t.format or "").lower())
            titles.setdefault(t.album_id, set()).add(t.title)
    mp3 = {"rules": [{"field": "format", "op": "eq", "value": "mp3"}]}
    assert await broken("any", filter=mp3) == {a for a, f in formats.items() if "mp3" in f}
    assert await broken("all", filter=mp3) == {a for a, f in formats.items() if f == {"mp3"}}
    assert await broken("differs", field="title") == {a for a, f in titles.items() if len(f) > 1}
    assert await broken("any", filter={"rules": [{"field": "tag:label", "op": "empty"}]})
    # The user's own play data can be asked about too.
    assert await broken("any", filter={"rules": [{"field": "rating", "op": "empty"}]})

    for bad in (
        {"when": "any"},
        {"when": "differs"},
        {"when": "differs", "field": "nonsense"},
        {"when": "any", "filter": {"rules": [{"field": "nonsense", "op": "empty"}]}},
        {"when": "any", "id": "missing_art", "filter": mp3},
    ):
        custom = [{"id": "custom:x", "name": "Mine", **bad}]
        r = await authed.post("/api/library/album-flags", json={"custom": custom})
        assert r.status_code == 422, bad
