"""Tidy values: near-duplicate values of a tag field, merged through a reviewed batch plan."""

from pathlib import Path

from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.library import batch
from app.library.audio_hash import audio_hash
from app.library.models import Track
from app.library.reader import read_file
from app.library.tidy import TidyOptions, group_values, tidy_key
from tests.test_bulk import approve, items_of, undo


def groups(counts: dict[str, int], **opts: bool) -> list[tuple[list[str], str, bool]]:
    return [
        ([v.value for v in g.values], g.suggested, g.similar)
        for g in group_values(counts, TidyOptions(**opts))
    ]


def test_keys() -> None:
    o = TidyOptions()
    same = [
        ("The Trilogy Tapes", "Trilogy Tapes", "trilogy  tapes", "Trilogy Tapes, The"),
        ("Drum & Bass", "Drum and Bass", "drum'n'bass", "Drum \u2019n\u2019 Bass", "Drum + Bass"),
        ("Hip-Hop", "Hip Hop", "HipHop", "hip hop"),
        ("Björk", "Bjork", "BJÖRK"),
    ]
    for values in same:
        assert len({tidy_key(v, o) for v in values}) == 1, values
    assert tidy_key("Warp Records", o) != tidy_key("Warp", o)
    assert tidy_key("Warp Records", TidyOptions(company=True)) == tidy_key("Warp", o)
    assert tidy_key("The Band", TidyOptions(the=False)) != tidy_key("Band", o)
    assert tidy_key("Björk", TidyOptions(accents=False)) != tidy_key("Bjork", o)


def test_groups() -> None:
    counts = {
        "The Trilogy Tapes": 5,
        "Trilogy Tapes": 2,
        "Ninja Tune": 9,
        "Ninja Tunes": 1,
        "Rock": 5,
        "Rack": 1,
        "Warp": 3,
        "Warp Records": 2,
        "Hyperdub": 4,
    }
    # Same-key groups first (most tracks first), then the one-letter ones; short names never
    # join by spelling.
    assert groups(counts) == [
        (["The Trilogy Tapes", "Trilogy Tapes"], "The Trilogy Tapes", False),
        (["Ninja Tune", "Ninja Tunes"], "Ninja Tune", True),
    ]
    assert groups(counts, similar=False, company=True, several=False) == [
        (["The Trilogy Tapes", "Trilogy Tapes"], "The Trilogy Tapes", False),
        (["Warp", "Warp Records"], "Warp", False),
    ]


def test_several_values_in_one() -> None:
    counts = {"Electronic / Experimental": 4, "Rock, Pop": 1, "R&B": 2, "AC/DC": 1,
              "Rap & Electronic": 3, "Rap and Electronic": 1}  # fmt: skip
    found = [(g.values[0].value, g.suggested) for g in group_values(counts, TidyOptions())
             if g.several]  # fmt: skip
    # A value already in a merge group ("Rap & Electronic") is left to that group.
    assert found == [("Electronic / Experimental", "Electronic; Experimental"),
                     ("Rock, Pop", "Rock; Pop")]  # fmt: skip
    assert not [g for g in group_values(counts, TidyOptions(several=False)) if g.several]


def test_genre_suggestions_split_on_clear_separators() -> None:
    counts = {"Hip Hop/Rap": 354, "Hip-Hop/Rap": 352, "Hip Hop / Rap": 156, "Electro:Dance": 161,
              "Electro, Dance": 51, "Drum & Bass": 9, "Drum and Bass": 2, "R&B": 4,
              "Electronic/Experimental": 3, "Rock & Pop": 1}  # fmt: skip
    found = {g.values[0].value: (g.suggested, g.several)
             for g in group_values(counts, TidyOptions(), "genre")}  # fmt: skip
    assert found == {
        "Hip Hop/Rap": ("Hip Hop; Rap", False),
        "Electro:Dance": ("Electro; Dance", False),
        "Drum & Bass": ("Drum & Bass", False),  # "&" never splits a merge
        "Electronic/Experimental": ("Electronic; Experimental", False),  # ticked: clear slash
        "Rock & Pop": ("Rock; Pop", True),  # unticked: "&" may be one genre
    }
    # Other fields keep their names whole.
    artists = group_values(
        {"AC/DC": 3, "AC-DC": 1, "Earth, Wind & Fire": 2}, TidyOptions(), "artist"
    )
    assert [(g.suggested, g.several) for g in artists] == [
        ("AC/DC", False),
        ("Earth; Wind; Fire", True),
    ]


def test_map_op() -> None:
    t = Track(tags={"genre": ["rock", "Rock", "Pop"], "label": ["x"]})
    op = batch.MapOp(op="map", field="genre", mapping={"rock": "Rock", "Pop": "Pop Music"})
    assert batch.apply_ops([t], [op]) == [{"genre": ["Rock", "Pop Music"], "label": ["x"]}]
    # ";" in a new value splits it into several, without repeats.
    t = Track(tags={"genre": ["Electronic / Experimental", "Electronic"]})
    split = {"Electronic / Experimental": "Electronic;  Experimental"}
    op = batch.MapOp(op="map", field="genre", mapping=split)
    assert batch.apply_ops([t], [op]) == [{"genre": ["Electronic", "Experimental"]}]
    rep = batch.ReplaceOp(op="replace", field="genre", find=" / ", replace=";")
    t = Track(tags={"genre": ["Rap / Electronic"]})
    assert batch.apply_ops([t], [rep]) == [{"genre": ["Rap", "Electronic"]}]


async def test_tidy_genre_through_a_plan(
    authed: AsyncClient, db: AsyncSession, music: Path, scanned: dict[str, Track]
) -> None:
    fields = {f["name"]: f["tracks"] for f in (await authed.get("/api/tidy/fields")).json()}
    assert "genre" in fields and "albumartist" in fields
    assert not {"tracknumber", "date", "musicbrainz_albumid"} & set(fields)

    r = await authed.post("/api/tidy/groups", json={"field": "genre"})
    assert r.status_code == 200, r.text
    out = r.json()
    rock = next(g for g in out["groups"] if g["suggested"] == "Rock")
    assert [(v["value"], v["tracks"]) for v in rock["values"]] == [("Rock", 2), ("rock", 1)]
    r = await authed.post("/api/tidy/groups", json={"field": "albumartist"})
    assert any(
        {"The Band", "Band, The"} <= {v["value"] for v in g["values"]} for g in r.json()["groups"]
    )
    r = await authed.post("/api/tidy/groups", json={"field": "rating"})
    assert r.status_code == 422

    mixed = [t for t in scanned.values() if t.relative_path.startswith("The Band/Mixed")]
    lower = next(t for t in mixed if t.tags.get("genre") == ["rock"])
    path = music / lower.relative_path
    before = await audio_hash(path)
    body = {"field": "genre", "merges": [{"values": ["Rock", "rock"], "to": "Rock"}]}
    r = await authed.post("/api/tidy/plan", json=body)
    assert r.status_code == 201, r.text
    plan = r.json()
    assert plan["source"] == "tidy" and plan["counts"]["total"] == 1
    [item] = await items_of(authed, plan["id"])
    assert item["changes"] == {"genre": {"old": ["rock"], "new": ["Rock"]}}

    assert (await approve(authed, db, plan["id"]))["status"] == "applied"
    assert read_file(path).tags["genre"] == ["Rock"]
    assert await audio_hash(path) == before
    await undo(authed, db, plan["id"])
    assert read_file(path).tags["genre"] == ["rock"]

    # Nothing to change, or one value in two groups.
    r = await authed.post(
        "/api/tidy/plan", json={"field": "genre", "merges": [{"values": ["Rock"], "to": "Rock"}]}
    )
    assert r.status_code == 409
    two = [{"values": ["rock"], "to": "Rock"}, {"values": ["rock"], "to": "Rock music"}]
    r = await authed.post("/api/tidy/plan", json={"field": "genre", "merges": two})
    assert r.status_code == 422
