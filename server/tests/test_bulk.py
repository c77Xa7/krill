"""Batch tag editing (T4.3), the file organiser (T4.4) and cover art plans (T4.5): each builds
a change plan, and the applied result matches the dry-run exactly."""

import base64
import io
import os
import shutil
from pathlib import Path
from typing import Any

import pytest
from httpx import AsyncClient
from PIL import Image
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.library import batch, organise, winpath, writer
from app.library.audio_hash import audio_hash
from app.library.models import Album, Track
from app.library.reader import read_embedded_art, read_file
from tests.conftest import pick
from tests.test_personal import run_queued
from tests.test_plans import jpeg
from tests.test_writer import FORMATS


async def items_of(authed: AsyncClient, plan_id: int) -> list[dict[str, Any]]:
    r = await authed.get(f"/api/plans/{plan_id}/items", params={"limit": 500})
    assert r.status_code == 200, r.text
    return r.json()["items"]


async def approve(authed: AsyncClient, db: AsyncSession, plan_id: int) -> dict[str, Any]:
    r = await authed.post(f"/api/plans/{plan_id}/approve")
    assert r.status_code == 202, r.text
    jobs = await run_queued(db)
    assert jobs[-1].status == "done", jobs[-1].error
    return (await authed.get(f"/api/plans/{plan_id}")).json()


async def undo(authed: AsyncClient, db: AsyncSession, plan_id: int) -> None:
    r = await authed.post(f"/api/plans/{plan_id}/undo")
    assert r.status_code == 202, r.text
    jobs = await run_queued(db)
    assert jobs[-1].status == "done", jobs[-1].error


# --- batch operations (pure) ---------------------------------------------------------------


def _t(tid: int, album: int | None, disc: int | None, **tags: list[str]) -> Track:
    path = f"Album/{tid} File {tid}.mp3"
    return Track(id=tid, album_id=album, disc_no=disc, relative_path=path, tags=dict(tags))


def _ops(*ops: dict[str, Any]) -> list[batch.Op]:
    return batch.BatchRequest.model_validate({"target": {"track_ids": [1]}, "ops": ops}).ops


def test_split_moves_the_artist_out_of_the_title() -> None:
    va = ["Various Artists"]
    tracks = [
        _t(1, 1, 1, title=["cr - stained blue"], artist=va, albumartist=va),
        _t(2, 1, 1, title=["perlah - frail bird (ft. pi - lo)"], artist=va),
        _t(3, 1, 1, title=["no separator here"], artist=va),
        _t(4, 1, 1, title=[" - nothing before"], artist=va),
    ]
    out = batch.apply_ops(tracks, _ops({"op": "split", "delimiter": " - ", "first": "to"}))
    assert [s["title"] for s in out] == [
        ["stained blue"],
        ["frail bird (ft. pi - lo)"],  # the first separator only
        ["no separator here"],
        [" - nothing before"],
    ]
    assert [s["artist"] for s in out] == [["cr"], ["perlah"], va, va]
    assert out[0]["albumartist"] == va
    # The title first: split at the last separator.
    t = [_t(1, 1, 1, title=["frail bird - part 2 - perlah"])]
    out = batch.apply_ops(t, _ops({"op": "split", "first": "field"}))
    assert out[0]["title"] == ["frail bird - part 2"] and out[0]["artist"] == ["perlah"]


def test_batch_operations() -> None:
    a = _t(1, 1, 1, title=["hello world"], artist=["The Band"], genre=["rock"])
    b = _t(2, 1, 1, title=["SECOND song"], artist=["Band, The"])
    c = _t(3, 2, 1, title=["third"], artist=["The Band"])
    tracks = [a, b, c]

    out = batch.apply_ops(tracks, _ops({"op": "set", "field": "Genre", "values": ["Pop", " "]}))
    assert [s["genre"] for s in out] == [["Pop"]] * 3
    out = batch.apply_ops(tracks, _ops({"op": "clear", "field": "genre"}))
    assert out[0]["genre"] is None
    out = batch.apply_ops(
        tracks,
        _ops({"op": "replace", "field": "artist", "find": "band, the", "replace": "The Band"}),
    )
    assert [s["artist"] for s in out] == [["The Band"]] * 3
    out = batch.apply_ops(
        tracks,
        _ops({"op": "replace", "field": "title", "find": r"^(\w+) (\w+)$", "replace": r"\2 \1",
              "regex": True}),
    )  # fmt: skip
    assert out[0]["title"] == ["world hello"] and out[2]["title"] == ["third"]
    # Plain replace treats backslashes literally.
    out = batch.apply_ops(
        tracks, _ops({"op": "replace", "field": "title", "find": "third", "replace": r"a\1b"})
    )
    assert out[2]["title"] == [r"a\1b"]
    out = batch.apply_ops(tracks, _ops({"op": "case", "field": "title", "mode": "title"}))
    assert [s["title"] for s in out] == [["Hello World"], ["Second Song"], ["Third"]]
    out = batch.apply_ops(tracks, _ops({"op": "case", "field": "title", "mode": "sentence"}))
    assert out[1]["title"] == ["Second song"]
    before = [t.tags.get("label") for t in tracks]
    each = {"op": "each", "field": "label", "values": {str(tracks[0].id): " Warp; Ninja Tune "}}
    out = batch.apply_ops(tracks, _ops(each))
    assert [s.get("label") for s in out] == [["Warp", "Ninja Tune"], *before[1:]]
    out = batch.apply_ops(tracks, _ops({"op": "copy", "field": "artist", "to": "albumartist"}))
    assert out[1]["albumartist"] == ["Band, The"]
    # A track without an artist keeps the album artist it has.
    out = batch.apply_ops(
        tracks,
        _ops(
            {"op": "set", "field": "albumartist", "values": ["Kept"]},
            {"op": "clear", "field": "artist"},
            {"op": "copy", "field": "artist", "to": "albumartist"},
        ),
    )
    assert out[1]["albumartist"] == ["Kept"]
    out = batch.apply_ops(tracks, _ops({"op": "renumber", "set_total": True}))
    assert [(s["tracknumber"], s["tracktotal"]) for s in out] == [
        (["1"], ["2"]), (["2"], ["2"]), (["1"], ["1"])
    ]  # fmt: skip
    out = batch.apply_ops(tracks, _ops({"op": "renumber", "per_album": False, "start": 5}))
    assert [s["tracknumber"] for s in out] == [["5"], ["6"], ["7"]]
    # TEXTBEFORE / TEXTAFTER, by instance, from the end, and case-insensitive.
    t = [_t(1, 1, 1, title=["A - B - C"]), _t(2, 1, 1, title=["no dash"])]
    text = {"op": "text", "field": "title", "delimiter": " - "}
    out = batch.apply_ops(t, _ops(text | {"mode": "after"}))
    assert [s["title"] for s in out] == [["B - C"], ["no dash"]]
    out = batch.apply_ops(t, _ops(text | {"mode": "before", "instance": -1}))
    assert out[0]["title"] == ["A - B"]
    out = batch.apply_ops(t, _ops(text | {"mode": "after", "instance": 3}))
    assert out[0]["title"] == ["A - B - C"]  # no third delimiter: unchanged
    out = batch.apply_ops(
        [_t(1, 1, 1, title=["Live AT Wembley"])],
        _ops({"op": "text", "field": "title", "mode": "before", "delimiter": " at ",
              "case_sensitive": False}),
    )  # fmt: skip
    assert out[0]["title"] == ["Live"]
    with pytest.raises(Exception, match="instance"):
        _ops(text | {"mode": "after", "instance": 0})
    # The track's own number comes off the front; other leading numbers stay.
    t = [
        _t(1, 1, 1, title=["1 The Song"], tracknumber=["1"]),
        _t(2, 1, 1, title=["02. Next One"], tracknumber=["2/10"]),
        _t(3, 1, 1, title=["99 Luftballons"], tracknumber=["3"]),
        _t(4, 1, 1, title=["4"], tracknumber=["4"]),
        _t(5, 1, 1, title=["12 - Twelve"], tracknumber=["1"]),
    ]
    out = batch.apply_ops(t, _ops({"op": "strip_number"}))
    assert [s["title"] for s in out] == [
        ["The Song"], ["Next One"], ["99 Luftballons"], ["4"], ["12 - Twelve"]
    ]  # fmt: skip
    # A "#" before the number is only looked past when asked to.
    hashed = [
        _t(1, 1, 1, title=["#1 The Song"], tracknumber=["1"]),
        _t(2, 1, 1, title=["# 02 - Next One"], tracknumber=["2"]),
        _t(3, 1, 1, title=["#1 Crush"], tracknumber=["3"]),
        _t(4, 1, 1, title=["4. Plain"], tracknumber=["4"]),
    ]
    plain = [s["title"] for s in batch.apply_ops(hashed, _ops({"op": "strip_number"}))]
    assert plain == [["#1 The Song"], ["# 02 - Next One"], ["#1 Crush"], ["Plain"]]
    out = batch.apply_ops(hashed, _ops({"op": "strip_number", "hash": True}))
    assert [s["title"] for s in out] == [["The Song"], ["Next One"], ["#1 Crush"], ["Plain"]]
    # After a renumber in the same batch, the new number is the one removed.
    out = batch.apply_ops(t[2:3], _ops({"op": "renumber", "start": 99}, {"op": "strip_number"}))
    assert out[0]["title"] == ["Luftballons"]
    # A track with no title shows its file name, so title edits start from that; an edit that
    # changes nothing leaves the track without a title.
    untitled = [_t(5, 1, 1, tracknumber=["5"])]
    assert batch.apply_ops(untitled, _ops({"op": "strip_number"}))[0]["title"] == ["File 5"]
    unchanged = batch.apply_ops(untitled, _ops({"op": "replace", "field": "title", "find": "x",
                                                "replace": "y"}))  # fmt: skip
    assert "title" not in unchanged[0]
    # The source tracks are never modified.
    assert a.tags["title"] == ["hello world"]


def test_batch_rejects_reserved_fields_and_bad_patterns() -> None:
    with pytest.raises(Exception, match="cannot be batch edited"):
        batch.apply_ops([_t(1, 1, 1)], _ops({"op": "set", "field": "rating", "values": ["5"]}))
    with pytest.raises(Exception, match="not valid"):
        batch.apply_ops(
            [_t(1, 1, 1, title=["x"])],
            _ops({"op": "replace", "field": "title", "find": "(", "regex": True}),
        )


# --- batch API across formats ------------------------------------------------------------


async def test_batch_plan_matches_result_across_formats(
    authed: AsyncClient, db: AsyncSession, music: Path, scanned: dict[str, Track]
) -> None:
    tracks = [pick(scanned, f) for f in FORMATS]
    paths = [music / t.relative_path for t in tracks]
    hashes = [await audio_hash(p) for p in paths]
    body = {
        "target": {"track_ids": [t.id for t in tracks]},
        "ops": [
            {"op": "set", "field": "genre", "values": ["Batch Genre", "Second"]},
            {"op": "case", "field": "title", "mode": "upper"},
            {"op": "copy", "field": "artist", "to": "composer"},
            {"op": "renumber", "per_album": False, "start": 7},
        ],
    }
    r = await authed.post("/api/plans/batch", json=body)
    assert r.status_code == 201, r.text
    plan = r.json()
    assert plan["source"] == "batch" and plan["status"] == "draft"
    assert plan["counts"]["total"] == len(FORMATS)
    items = await items_of(authed, plan["id"])
    # MP3 keeps number and total in one frame: the plan shows "7/7", and an edit keeps the total.
    mp3 = next(i for i in items if i["path"].endswith(".mp3"))
    assert mp3["changes"]["tracknumber"]["new"] == ["7/7"]
    r = await authed.patch(
        f"/api/plans/{plan['id']}/items/{mp3['id']}", json={"new": {"tracknumber": ["8"]}}
    )
    assert r.json()["changes"]["tracknumber"]["new"] == ["8/7"], r.text
    dry = {i["track_id"]: i["changes"] for i in await items_of(authed, plan["id"])}

    ids = [t.id for t in tracks]
    out = await approve(authed, db, plan["id"])
    assert out["status"] == "applied", out
    for i, p, h in zip(ids, paths, hashes, strict=True):
        tags = read_file(p).tags
        for field, change in dry[i].items():
            assert tags.get(field) == change["new"], (p.name, field)
        assert await audio_hash(p) == h

    await undo(authed, db, plan["id"])
    for i, p in zip(ids, paths, strict=True):
        for field, change in dry[i].items():
            assert read_file(p).tags.get(field) == change["old"], (p.name, field)


async def test_batch_by_query_and_no_op(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track]
) -> None:
    query = {"filter": {"rules": [{"field": "album", "op": "eq", "value": "Mixed Feelings"}]}}
    r = await authed.post(
        "/api/plans/batch",
        json={"target": {"query": query}, "ops": [{"op": "set", "field": "albumartist",
                                                    "values": ["The Band"]}]},
    )  # fmt: skip
    assert r.status_code == 201, r.text
    count = await authed.post(
        "/api/plans/batch/count",
        json={"target": {"query": query}, "ops": [{"op": "replace", "field": "albumartist",
                                                    "find": "^Band, The$", "replace": "The Band",
                                                    "regex": True}]},
    )  # fmt: skip
    assert count.status_code == 200 and count.json() == {"tracks": 1}
    # Only the one track spelled "Band, The" changes.
    items = await items_of(authed, r.json()["id"])
    assert [i["changes"]["albumartist"] for i in items] == [
        {"old": ["Band, The"], "new": ["The Band"]}
    ]
    again = await authed.post(
        "/api/plans/batch",
        json={"target": {"track_ids": [items[0]["track_id"]]},
              "ops": [{"op": "set", "field": "album", "values": ["Mixed Feelings"]}]},
    )  # fmt: skip
    assert again.status_code == 409 and "would not change" in again.json()["detail"]
    both = await authed.post(
        "/api/plans/batch", json={"target": {"track_ids": [1], "query": query}, "ops": []}
    )
    assert both.status_code == 422


async def test_suggest_existing_values(authed: AsyncClient, scanned: dict[str, Track]) -> None:
    """The tag editors' suggestions: a field's values by prefix, without case, most used first."""
    r = await authed.get("/api/tags/suggest", params={"field": "Album", "prefix": "MIXED f"})
    assert r.status_code == 200 and r.json() == ["Mixed Feelings"]
    r = await authed.get("/api/tags/suggest", params={"field": "albumartist", "prefix": ""})
    assert "Band, The" in r.json() and len(r.json()) <= 10
    r = await authed.get("/api/tags/suggest", params={"field": "album", "prefix": "%"})
    assert r.json() == []  # wildcards are plain text
    r = await authed.get("/api/tags/suggest", params={"field": "rating", "prefix": "1"})
    assert r.status_code == 422


async def test_batch_edit_then_organise(
    authed: AsyncClient, db: AsyncSession, music: Path, scanned: dict[str, Track]
) -> None:
    query = {"filter": {"rules": [{"field": "album", "op": "eq", "value": "Mixed Feelings"}]}}
    before = {t.id: t.relative_path for t in scanned.values() if t.album == "Mixed Feelings"}
    r = await authed.post(
        "/api/plans/batch",
        json={"target": {"query": query}, "organise": True,
              "ops": [{"op": "set", "field": "album", "values": ["Mixed Up"]},
                      {"op": "set", "field": "albumartist", "values": ["The Band"]}]},
    )  # fmt: skip
    assert r.status_code == 201, r.text
    plan = r.json()
    assert plan["counts"]["by_kind"] == {"tags": 3, "move": 3}
    items = await items_of(authed, plan["id"])
    # Every tag write comes before the moves, and the moves use the new tags.
    assert [i["kind"] for i in items] == ["tags"] * 3 + ["move"] * 3
    news = [i["changes"]["path"]["new"][0] for i in items[3:]]
    assert news == [f"The Band/Mixed Up/0{n} - Feeling {n}.{ext}"
                    for n, ext in ((1, "flac"), (2, "m4a"), (3, "mp3"))]  # fmt: skip

    out = await approve(authed, db, plan["id"])
    assert out["status"] == "applied", out
    for n in news:
        assert read_file(music / n).album == "Mixed Up", n
    assert not (music / "The Band" / "Mixed Feelings").exists()
    # Albums are regrouped once, after the last item: one "Mixed Up" album, the old one gone.
    q = select(Album.title).join(Track, Track.album_id == Album.id).where(Track.id.in_(before))
    titles = (await db.execute(q.distinct())).scalars().all()
    assert titles == ["Mixed Up"]
    assert await db.scalar(select(Album.id).where(Album.title == "Mixed Feelings")) is None

    await undo(authed, db, plan["id"])
    for rel in before.values():
        assert read_file(music / rel).album == "Mixed Feelings", rel
    # Off by default: tags only.
    r = await authed.post(
        "/api/plans/batch",
        json={"target": {"query": query}, "ops": [{"op": "set", "field": "album",
                                                    "values": ["Mixed Up"]}]},
    )  # fmt: skip
    assert r.json()["counts"]["by_kind"] == {"tags": 3}


def test_pattern_values_from_new_tags() -> None:
    t = Track(id=1, relative_path="a/b.mp3", album="Old", title="T", track_no=1, tags={})
    v = organise.values_for(
        t, False, {"album": ["New"], "tracknumber": ["4/9"], "date": ["2001-02-03"],
                   "artist": ["A", "B"], "discnumber": ["2"]},
    )  # fmt: skip
    assert (v["album"], v["track"], v["tracktotal"], v["year"], v["artist"], v["disc"]) == (
        "New",
        "4",
        "9",
        "2001",
        "A; B",
        "",
    )
    assert v["title"] == "T"


# --- organiser -------------------------------------------------------------------------------


def _values(**kw: str) -> dict[str, str]:
    base = dict.fromkeys(organise.TOKENS, "")
    base["filename"] = "orig"
    return {**base, **kw}


def test_render_tokens_fallbacks_and_windows_names() -> None:
    p = organise.DEFAULT_PATTERN
    v = _values(albumartist="AC/DC", album="Back: In Black?", year="1980", track="1", title="Hells")
    assert organise.render(p, v) == "AC-DC/Back - In Black/01 - Hells"
    # Optional groups drop out; missing values fall back.
    assert organise.render(p, _values(title="x")) == "Unknown Artist/Unknown Album/x"
    assert organise.render(p, _values()) == "Unknown Artist/Unknown Album/orig"
    assert organise.render(p, _values(artist="Solo", album="A")) == "Solo/A/orig"
    assert organise.render("{albumartist|artist}/{title}", _values(artist="Solo", title="t")) == (
        "Solo/t"
    )
    assert organise.render(
        "{disc}-{track:03} {title}", _values(disc="2", track="7", title="t")
    ) == ("2-007 t")
    for title in ("CON", "Trailing dot.", "Ends with space ", '<Angles> & "Quotes"', "a|b*c"):
        rel = organise.render("{album}/{title}", _values(album="A", title=title))
        assert winpath.problem(rel + ".mp3") is None, rel
    for bad in ("", "{nope}/{title}", "{title}/x", "[{title}", "{title} }", "[[{title}]]"):
        with pytest.raises(organise.PatternError):
            organise.check_pattern(bad)


def test_fit_shortens_long_paths() -> None:
    stem = "A" * 120 + "/" + "B" * 120 + "/" + "C" * 120
    rel, short = organise.fit(stem, ".flac", 200)
    assert short and len(rel) <= 200 and rel.endswith(".flac") and rel.count("/") == 2
    assert organise.fit("a/b", ".mp3", 200) == ("a/b.mp3", False)


async def test_organise_edge_cases_apply_and_undo(
    authed: AsyncClient, db: AsyncSession, music: Path, scanned: dict[str, Track]
) -> None:
    edge = sorted(
        (t for t in scanned.values() if t.relative_path.startswith("Edge Case")),
        key=lambda t: t.relative_path,
    )
    originals = {t.id: t.relative_path for t in edge}
    # A lyrics sidecar follows its track.
    first = edge[0]
    lrc = music / first.relative_path.replace(".mp3", ".lrc")
    lrc.write_text("[00:00.00] la", encoding="utf-8")
    target = {"track_ids": [t.id for t in edge]}
    preview = await authed.post(
        "/api/organise/preview", json={"target": target, "pattern": "{album}/{track:02} {title}"}
    )
    assert preview.status_code == 200, preview.text
    rows = preview.json()
    news = [r["new"] for r in rows]
    assert all(winpath.problem(n) is None for n in news), news
    assert len({n.casefold() for n in news}) == len(news)
    assert news[0] == "Questions Answers - All/01 What Why - How.mp3"

    r = await authed.post(
        "/api/plans/organise",
        json={"target": target, "pattern": "{album}/{track:02} {title}", "cleanup_empty": True},
    )
    assert r.status_code == 201, r.text
    plan = r.json()
    assert plan["source"] == "organiser" and plan["counts"]["by_kind"] == {"move": len(edge)}
    items = await items_of(authed, plan["id"])
    assert [i["changes"]["path"]["new"][0] for i in items] == news
    assert items[0]["sidecars"] == [[lrc.relative_to(music).as_posix(),
                                     news[0].replace(".mp3", ".lrc")]]  # fmt: skip

    out = await approve(authed, db, plan["id"])
    assert out["status"] == "applied", out
    assert out["result"]["folders_removed"] >= 1
    for n in news:
        assert (music / n).is_file(), n
    assert (music / news[0].replace(".mp3", ".lrc")).is_file()
    assert not (music / "Edge Case Ensemble").exists()  # left empty, removed
    db.expire_all()
    rows_db = {t.id: t.relative_path for t in (await db.execute(select(Track))).scalars()}
    assert [rows_db[i] for i in originals] == news

    await undo(authed, db, plan["id"])
    db.expire_all()
    rows_db = {t.id: t.relative_path for t in (await db.execute(select(Track))).scalars()}
    assert {i: rows_db[i] for i in originals} == originals
    for rel in originals.values():
        assert (music / rel).is_file(), rel
    assert lrc.is_file()


async def test_auto_organise_new_files_and_trash_leftovers(
    authed: AsyncClient,
    db: AsyncSession,
    music: Path,
    scanned: dict[str, Track],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app import settings_service
    from app.config import get_settings
    from app.jobs import queue

    monkeypatch.setattr(get_settings(), "data_dir", tmp_path / "data")
    src = pick(scanned, "flac")
    known = [t.id for t in scanned.values()]
    folder = f"{src.album_artist}/{src.album}/"
    incoming = music / "Incoming" / "Some Download"
    incoming.mkdir(parents=True)
    shutil.copyfile(music / src.relative_path, incoming / "track.flac")
    (incoming / "info.nfo").write_text("ripped by someone", encoding="utf-8")
    await settings_service.set_value(db, "organiser.auto_on_new", True)
    await settings_service.set_value(db, "organiser.auto_cleanup", True)
    await queue.enqueue(db, "scan", {})
    await db.commit()
    jobs = await run_queued(db)
    by_type = {j.type: j for j in jobs}
    auto = by_type["auto_organise"]
    assert auto.status == "done" and auto.result and auto.result["plan_id"], auto.result
    assert by_type["apply_plan"].status == "done", by_type["apply_plan"].error
    new = await db.execute(select(Track.relative_path).where(Track.id.not_in(known)))
    rel = new.scalars().one()
    assert rel.startswith(folder) and " - " in rel, rel
    assert (music / rel).is_file()
    assert not (music / "Incoming").exists()  # emptied and removed, parents too
    trashed = tmp_path / "data" / "trash" / f"plan-{auto.result['plan_id']}"
    assert (trashed / "lib" / "Incoming" / "Some Download" / "info.nfo").is_file()


async def test_cleanup_redundant_folders(
    authed: AsyncClient,
    db: AsyncSession,
    music: Path,
    scanned: dict[str, Track],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Settings' folder cleanup: a dry run lists the folders with no audio and changes nothing;
    the real run trashes their leftovers and removes them. Folders with audio, hidden folders
    and folders with too many leftovers stay."""
    from app.config import get_settings
    from app.library import plans

    monkeypatch.setattr(get_settings(), "data_dir", tmp_path / "data")
    (music / "Old" / "Scans").mkdir(parents=True)
    (music / "Old" / "cover.jpg").write_bytes(b"x")
    (music / "Old" / "Scans" / "back.jpg").write_bytes(b"x")
    (music / "Empty" / "Deeper").mkdir(parents=True)
    (music / "Synced" / ".stfolder").mkdir(parents=True)
    (music / "Big").mkdir()
    for i in range(plans.LEFTOVER_MAX_FILES + 1):
        (music / "Big" / f"{i}.txt").write_text("", encoding="utf-8")
    kept = music / pick(scanned, "mp3").relative_path
    kept.parent.joinpath("folder.jpg").write_bytes(b"x")

    async def run(dry_run: bool) -> dict[str, Any]:
        r = await authed.post("/api/folders/cleanup", json={"dry_run": dry_run})
        assert r.status_code == 202, r.text
        job = [j for j in await run_queued(db) if j.type == "cleanup_folders"][-1]
        assert job.status == "done" and job.result is not None, job.error
        return job.result

    dry = await run(True)
    assert sorted(f["path"] for f in dry["folders"]) == ["Empty", "Old"]
    assert dry["total"] == 2 and dry["files"] == 2
    assert (music / "Old" / "cover.jpg").is_file() and (music / "Empty").is_dir()

    done = await run(False)
    assert done["removed"] == 2 and done["trashed"] == 2 and not done["failed"], done
    assert not (music / "Old").exists() and not (music / "Empty").exists()
    trash = tmp_path / "data" / "trash" / done["trash"] / "lib"
    assert (trash / "Old" / "cover.jpg").is_file()
    assert (trash / "Old" / "Scans" / "back.jpg").is_file()
    assert (music / "Synced" / ".stfolder").is_dir() and (music / "Big").is_dir()
    assert kept.is_file() and kept.parent.joinpath("folder.jpg").is_file()


async def test_cleanup_folders_refused_when_read_only(
    authed: AsyncClient, db: AsyncSession, scanned: dict[str, Track]
) -> None:
    from app import settings_service

    await settings_service.set_value(db, "library.read_only", True)
    await db.commit()
    r = await authed.post("/api/folders/cleanup", json={"dry_run": False})
    assert r.status_code == 409, r.text
    r = await authed.post("/api/folders/cleanup", json={"dry_run": True})
    assert r.status_code == 202, r.text


async def test_auto_convert_new_files(
    authed: AsyncClient,
    db: AsyncSession,
    music: Path,
    scanned: dict[str, Track],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """New FLAC files are converted to MP3 where the pattern puts them; the originals go to
    Krill's trash and the new MP3 files are left alone by the next auto-convert."""
    from app import settings_service
    from app.config import get_settings
    from app.jobs import queue

    monkeypatch.setattr(get_settings(), "data_dir", tmp_path / "data")
    src = pick(scanned, "flac")
    known = [t.id for t in scanned.values()]
    folder = f"{src.album_artist}/{src.album}/"
    incoming = music / "Incoming" / "Lossless Download"
    incoming.mkdir(parents=True)
    shutil.copyfile(music / src.relative_path, incoming / "track.flac")
    for key, value in {
        "organiser.auto_on_new": True,
        "organiser.auto_cleanup": True,
        "organiser.auto_convert": True,
        "organiser.auto_convert_from": ["flac"],
        "organiser.auto_convert_format": "mp3",
        "organiser.auto_convert_quality": "320",
    }.items():
        await settings_service.set_value(db, key, value)
    await queue.enqueue(db, "scan", {})
    await db.commit()
    jobs = await run_queued(db)
    auto = next(j for j in jobs if j.type == "auto_organise")
    assert auto.status == "done" and auto.result, auto.error
    assert len(auto.result["converted"]) == 1, auto.result
    assert auto.result["plan_id"] is None  # nothing left to organise
    applied = [j for j in jobs if j.type == "apply_plan"]
    assert applied and all(j.status == "done" for j in applied), [j.result for j in applied]
    db.expire_all()
    rows = (await db.execute(select(Track).where(Track.id.not_in(known)))).scalars().all()
    present = [t for t in rows if t.status == "present"]
    assert len(present) == 1, [(t.relative_path, t.status) for t in rows]
    rel = present[0].relative_path
    assert rel.startswith(folder) and rel.endswith(".mp3"), rel
    assert (music / rel).is_file()
    assert not (music / "Incoming").exists()


async def test_auto_organise_untitled_then_retagged_outside(
    authed: AsyncClient, db: AsyncSession, music: Path, scanned: dict[str, Track]
) -> None:
    """No title or album artist: the artist names the folder and the file keeps its name. An
    album artist added later by another program moves it again on the next scan."""
    from mutagen.flac import FLAC

    from app import settings_service
    from app.jobs import queue

    src = pick(scanned, "flac")
    known = [t.id for t in scanned.values()]
    incoming = music / "Incoming"
    incoming.mkdir()
    shutil.copyfile(music / src.relative_path, incoming / "Some Song.flac")
    f = FLAC(incoming / "Some Song.flac")
    for key in ("title", "albumartist", "tracknumber", "discnumber", "disctotal", "tracktotal"):
        f.pop(key, None)
    f["artist"], f["album"] = ["Solo Artist"], ["Lone Album"]
    f.save()
    await settings_service.set_value(db, "organiser.auto_on_new", True)
    await settings_service.set_value(db, "organiser.auto_cleanup", True)

    async def scan_and_path() -> str:
        await queue.enqueue(db, "scan", {})
        await db.commit()
        jobs = {j.type: j for j in await run_queued(db)}  # the latest job of each type
        assert jobs["auto_organise"].result and jobs["auto_organise"].result["plan_id"], jobs[
            "auto_organise"
        ].result
        assert jobs["apply_plan"].status == "done", jobs["apply_plan"].error
        db.expire_all()
        q = select(Track.relative_path).where(Track.id.not_in(known))
        return (await db.execute(q)).scalars().one()

    rel = await scan_and_path()
    assert rel == "Solo Artist/Lone Album/Some Song.flac", rel

    f = FLAC(music / rel)  # another program sets the album artist
    f["albumartist"] = ["Lone Band"]
    f.save()
    rel = await scan_and_path()
    assert rel == "Lone Band/Lone Album/Some Song.flac", rel
    assert (music / rel).is_file() and not (music / "Solo Artist").exists()

    # A change that leaves the pattern values alone moves nothing.
    f = FLAC(music / rel)
    f["comment"] = ["just a note"]
    f.save()
    await queue.enqueue(db, "scan", {})
    await db.commit()
    autos = sum(1 for j in await run_queued(db) if j.type == "auto_organise")
    assert autos == 2


async def test_auto_organise_off_and_first_scan(db: AsyncSession, music: Path, root: Any) -> None:
    from app import settings_service
    from app.jobs import queue

    await settings_service.set_value(db, "organiser.auto_on_new", True)
    await settings_service.set_value(db, "library.read_only", False)
    await queue.enqueue(db, "scan", {})
    await db.commit()
    jobs = await run_queued(db)
    assert "auto_organise" not in {j.type for j in jobs}  # a new library folder's first scan


async def test_organise_collisions_and_case_only(
    authed: AsyncClient, db: AsyncSession, music: Path, scanned: dict[str, Track]
) -> None:
    band = sorted(
        (t for t in scanned.values() if t.relative_path.startswith("The Band/")),
        key=lambda t: t.relative_path,
    )
    mp3s = sorted(
        (t for t in scanned.values() if t.relative_path.startswith("Edge Case")
         and t.relative_path.endswith(".mp3")),
        key=lambda t: t.relative_path,
    )[:3]  # fmt: skip
    # Every track gets the same name: collisions get " (2)", " (3)" in order.
    r = await authed.post(
        "/api/organise/preview",
        json={"target": {"track_ids": [t.id for t in mp3s]}, "pattern": "Same/{albumartist}"},
    )
    news = [row["new"] for row in r.json()]
    assert news == [
        "Same/Edge Case Ensemble.mp3",
        "Same/Edge Case Ensemble (2).mp3",
        "Same/Edge Case Ensemble (3).mp3",
    ]
    assert "renamed to avoid a name collision" in r.json()[1]["notes"]

    # A case-only rename ("01 track 1" back to "01 Track 1") is planned and applied.
    one_id, one_folder, one_rel = band[0].id, band[0].folder, band[0].relative_path
    pattern = {
        "target": {"track_ids": [one_id]},
        "pattern": "{albumartist}/{album}/{track:02} Track {track}",
    }
    r = await authed.post("/api/plans/organise", json=pattern)
    assert r.status_code == 409  # already in place
    folder = music / one_folder
    proper = Path(one_rel).name
    (folder / proper).rename(folder / proper.lower())
    # The scan has not run, so tell the index about the new spelling as a rescan would.
    t = await db.get(Track, one_id)
    assert t is not None
    lower_rel = f"{one_folder}/{proper.lower()}"
    t.relative_path = lower_rel
    t.mtime = (folder / proper.lower()).stat().st_mtime
    await db.commit()
    r = await authed.post("/api/plans/organise", json=pattern)
    assert r.status_code == 201, r.text
    item = (await items_of(authed, r.json()["id"]))[0]
    assert item["note"] == "case-only rename"
    assert item["changes"]["path"] == {"old": [lower_rel], "new": [one_rel]}
    out = await approve(authed, db, r.json()["id"])
    assert out["status"] == "applied", out
    assert proper in [p.name for p in folder.iterdir()]


# --- cover art ---------------------------------------------------------------------------


async def test_art_plan_upload_folder_image_and_undo(
    authed: AsyncClient, db: AsyncSession, music: Path, scanned: dict[str, Track]
) -> None:
    tracks = [pick(scanned, f) for f in FORMATS]
    paths = [music / t.relative_path for t in tracks]
    before = [read_embedded_art(p) for p in paths]
    hashes = [await audio_hash(p) for p in paths]
    image = jpeg("#00E5A0", 48)
    body = {
        "target": {"track_ids": [t.id for t in tracks]},
        "source": "upload",
        "image_base64": base64.b64encode(image).decode(),
        "save_as": "cover.jpg",
    }
    bad = await authed.post("/api/plans/art", json={**body, "save_as": "cover.png"})
    assert bad.status_code == 409
    bad = await authed.post("/api/plans/art", json={**body, "image_base64": "bm90IGFuIGltYWdl"})
    assert bad.status_code == 409
    r = await authed.post("/api/plans/art", json=body)
    assert r.status_code == 201, r.text
    plan = r.json()
    folders_ = {p.parent for p in paths}
    assert plan["counts"]["by_kind"] == {"art": len(tracks), "folder_image": len(folders_)}
    items = await items_of(authed, plan["id"])
    assert all(i["changes"].get("art", {}).get("new") == [writer.art_digest(image)]
               for i in items if i["kind"] == "art")  # fmt: skip
    img = await authed.get(f"/api/plans/{plan['id']}/images/{items[0]['image_id']}")
    assert img.status_code == 200 and img.content == image

    out = await approve(authed, db, plan["id"])
    assert out["status"] == "applied", out
    for p, h in zip(paths, hashes, strict=True):
        assert read_embedded_art(p) == image
        assert await audio_hash(p) == h
    for f in folders_:
        assert (f / "cover.jpg").read_bytes() == image

    await undo(authed, db, plan["id"])
    assert [read_embedded_art(p) for p in paths] == before
    for f in folders_:
        assert not (f / "cover.jpg").exists()


async def test_a_new_cover_replaces_the_one_that_shows(
    authed: AsyncClient, db: AsyncSession, music: Path, scanned: dict[str, Track]
) -> None:
    """A PNG over a folder's cover.jpg: a cover.png beside it would never show."""
    track = pick(scanned, "flac")
    track_id, album_id, path = track.id, track.album_id, music / track.relative_path
    folder = path.parent

    async def change(image: bytes, save_as: str) -> int:
        body = {
            "target": {"track_ids": [track_id]},
            "source": "upload",
            "image_base64": base64.b64encode(image).decode(),
            "save_as": save_as,
        }
        plan = (await authed.post("/api/plans/art", json=body)).json()
        assert (await approve(authed, db, plan["id"]))["status"] == "applied"
        return plan["id"]

    async def shown() -> tuple[int, int, int]:
        r = await authed.get(f"/api/art/tracks/{track_id}")
        # Browsers must ask again each time, or a new cover would not show for a day.
        assert r.headers["cache-control"] == "private, no-cache"
        album = await authed.get(f"/api/art/albums/{album_id}")
        with Image.open(io.BytesIO(album.content)) as im:
            return im.convert("RGB").getpixel((5, 5))  # type: ignore[return-value]

    await change(jpeg("#00FF00", 48), "cover.jpg")
    old = (folder / "cover.jpg").read_bytes()
    r, g, b = await shown()
    assert g > 200 and r < 60 and b < 60
    buf = io.BytesIO()
    Image.new("RGB", (48, 48), "#FF0000").save(buf, "PNG")
    os.utime(folder / "cover.jpg", (1, 1))  # as if it was saved a while ago
    plan_id = await change(buf.getvalue(), "cover.png")
    assert not (folder / "cover.png").exists()
    r, g, b = await shown()
    assert r > 200 and g < 60 and b < 60
    assert read_embedded_art(path) == buf.getvalue()
    await undo(authed, db, plan_id)
    assert (folder / "cover.jpg").read_bytes() == old


async def test_art_plan_from_folder_image_and_remove(
    authed: AsyncClient, db: AsyncSession, music: Path, scanned: dict[str, Track]
) -> None:
    edge = [t for t in scanned.values() if t.relative_path.startswith("Edge Case")]
    target = {"track_ids": [t.id for t in edge]}
    edge_paths = [music / t.relative_path for t in edge]
    r = await authed.post("/api/plans/art", json={"target": target, "source": "folder"})
    assert r.status_code == 409  # no folder image yet
    image = jpeg("#7B2CFF")
    folder = music / edge[0].folder
    (folder / "folder.jpg").write_bytes(image)
    album = await db.get(Album, edge[0].album_id)
    assert album is not None
    album.art_folder_image, album.art_root_id = (
        f"{edge[0].folder}/folder.jpg",
        edge[0].library_root_id,
    )
    await db.commit()

    r = await authed.post("/api/plans/art", json={"target": target, "source": "folder"})
    assert r.status_code == 201, r.text
    out = await approve(authed, db, r.json()["id"])
    assert out["status"] == "applied", out
    assert all(read_embedded_art(p) == image for p in edge_paths)

    r = await authed.post("/api/plans/art", json={"target": target, "source": "remove"})
    assert r.status_code == 201, r.text
    out = await approve(authed, db, r.json()["id"])
    assert all(read_embedded_art(p) is None for p in edge_paths)
    again = await authed.post("/api/plans/art", json={"target": target, "source": "remove"})
    assert again.status_code == 409
