"""Auto-DJ (PROJECT.md decision 234)."""

from datetime import UTC, datetime

from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.library import similar
from app.library.models import LibraryRoot, PersonalMetadata, Track
from app.models import User
from tests.test_profiles import _add, _token


async def library(db: AsyncSession) -> dict[str, Track]:
    root = LibraryRoot(name="R", rel_path="nowhere")
    db.add(root)
    await db.flush()
    rows = {}
    for genre, year in (("House", 1994), ("Techno", 1996), ("Folk", 1971)):
        for n in range(12):
            name = f"{genre} {n}"
            rows[name] = Track(
                library_root_id=root.id,
                relative_path=f"{name}.flac",
                folder="",
                file_size=1,
                mtime=1.0,
                format="flac",
                title=name,
                artist=f"{genre} artist {n // 3}",
                genre=genre,
                genres=[genre],
                year=year,
            )
    db.add_all(rows.values())
    await db.commit()
    return rows


async def ask(client: AsyncClient, **body: object) -> list[str]:
    r = await client.post("/api/tracks/similar", json=body)
    assert r.status_code == 200, r.text
    return [t["title"] for t in r.json()]


async def test_goes_on_like_the_seeds(authed: AsyncClient, db: AsyncSession) -> None:
    rows = await library(db)
    seed = rows["House 0"]
    got = await ask(authed, track_ids=[seed.id], exclude=[seed.id], limit=8)
    assert len(got) == len(set(got)) == 8
    assert "House 0" not in got
    assert sum(t.startswith("House") for t in got) >= 6
    assert not any(t.startswith("Folk") for t in got)


async def test_stays_within_a_genre_or_decade(authed: AsyncClient, db: AsyncSession) -> None:
    await library(db)
    got = await ask(authed, genre="techno", limit=100)
    assert len(got) == 12 and all(t.startswith("Techno") for t in got)
    got = await ask(authed, decade=1970, limit=100)
    assert len(got) == 12 and all(t.startswith("Folk") for t in got)
    assert len(await ask(authed, limit=100)) == 36  # anything
    body = (await authed.get("/api/auto-dj")).json()
    assert body["decades"] == [{"decade": 1990, "tracks": 24}, {"decade": 1970, "tracks": 12}]
    assert {g["genre"]: g["tracks"] for g in body["genres"]} == {
        "House": 12,
        "Techno": 12,
        "Folk": 12,
    }


async def test_ratings_and_plays_count(authed: AsyncClient, db: AsyncSession) -> None:
    rows = await library(db)
    user = (await db.execute(select(User))).scalar_one()
    bad, heard = rows["House 1"], rows["House 2"]
    db.add_all(
        [
            PersonalMetadata(user_id=user.id, track_id=bad.id, rating=20),
            PersonalMetadata(
                user_id=user.id, track_id=heard.id, play_count=1, last_played=datetime.now(UTC)
            ),
        ]
    )
    await db.commit()
    assert "House 1" not in await ask(authed, genre="House", limit=100)
    assert (await ask(authed, genre="House", limit=100)).count("House 2") == 1  # last, not never


async def test_a_small_library_goes_round(authed: AsyncClient, db: AsyncSession) -> None:
    rows = await library(db)
    everything = [t.id for t in rows.values()]
    got = await ask(authed, exclude=everything, limit=100)
    assert len(got) == 16  # all but the last twenty queued


async def test_artists_take_turns(db: AsyncSession) -> None:
    a = [Track(id=i, artist="A") for i in range(5)]
    b = [Track(id=i, artist="B") for i in range(5, 8)]
    assert [t.artist for t in similar.deal([*a, *b], 4)] == ["A", "B", "A", "B"]
    assert len(similar.deal([*a, *b], 50)) == 8


async def test_every_profile_may_ask(
    authed: AsyncClient, client: AsyncClient, db: AsyncSession
) -> None:
    await library(db)
    assert (await authed.post("/api/tracks/similar", json={"genre": ""})).status_code == 422
    await _add(authed, "kid", "pin", "1234")
    kid = await _token(client, "kid", "1234")
    r = await client.post("/api/tracks/similar", json={"limit": 3}, headers=kid)
    assert r.status_code == 200 and len(r.json()) == 3
