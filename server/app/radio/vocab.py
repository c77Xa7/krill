"""The shared genre, mood and style lists (PROJECT.md 6.14)."""

import re
from functools import cache
from pathlib import Path

from sqlalchemy import delete, func, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.library.batch import split_values
from app.models import Setting
from app.radio.models import MixGenre, StationGenre, VocabTerm

MAX_GENRES = 20  # on one station or mix
# The user setting that picks the genre list the rules and suggestions go by: "musicbrainz", or
# the user's own.
GENRE_LIST = "ui.genre_list"
# MusicBrainz's genres, one a line (public domain, CC0; fetched 2026-12-31). In Krill rather than
# asked for, as MusicBrainz is often too busy to answer and can be switched off. For a newer copy:
# curl "https://musicbrainz.org/ws/2/genre/all?fmt=txt"
MUSICBRAINZ_GENRES = Path(__file__).with_name("musicbrainz_genres.txt")
ABBREVIATIONS = {"aor", "asmr", "bh", "eai", "ebm", "edm", "fm", "idm", "mpb", "nrg", "nwobhm",
                 "opm", "rkt", "tbm", "uk", "us", "ytpmv"}  # fmt: skip


def clean(name: str) -> str:
    return re.sub(r"\s+", " ", name).strip()[:100]


def key(name: str) -> str:
    return clean(name).casefold()


def capitals(genre: str) -> str:
    """MusicBrainz writes genres in lower case: "deep house" -> "Deep House"."""
    return re.sub(
        r"(^|[\s\-/&])(\w+)",
        lambda m: m[1] + (m[2].upper() if m[2] in ABBREVIATIONS else m[2][0].upper() + m[2][1:]),
        genre,
    )


@cache
def musicbrainz_genres() -> dict[str, str]:
    names = MUSICBRAINZ_GENRES.read_text(encoding="utf-8").splitlines()
    return {k: capitals(clean(n)) for n in names if (k := key(n))}


async def listed_genres(db: AsyncSession, user_id: int) -> dict[str, str]:
    """The genres in the list the user chose, MusicBrainz's or their own: key -> name."""
    chosen = await db.scalar(
        select(Setting.value).where(Setting.user_id == user_id, Setting.key == GENRE_LIST)
    )
    if chosen == "musicbrainz":
        return musicbrainz_genres()
    own = (
        select(VocabTerm.name_key, VocabTerm.name)
        .where(VocabTerm.user_id == user_id, VocabTerm.kind == "genre")
        .order_by(VocabTerm.name_key)
    )
    return {k: n for k, n in await db.execute(own)}


async def upsert(db: AsyncSession, user_id: int, kind: str, names: list[str]) -> list[VocabTerm]:
    """Terms for these names in this order, created when new. Blank names are skipped."""
    wanted: dict[str, str] = {}
    for n in names:
        if (k := key(n)) and k not in wanted:
            wanted[k] = clean(n)
    if not wanted:
        return []
    await db.execute(
        insert(VocabTerm)
        .values(
            [
                {"user_id": user_id, "kind": kind, "name": n, "name_key": k}
                for k, n in wanted.items()
            ]
        )
        .on_conflict_do_nothing(index_elements=["user_id", "kind", "name_key"])
    )
    rows = await db.execute(
        select(VocabTerm).where(
            VocabTerm.user_id == user_id,
            VocabTerm.kind == kind,
            VocabTerm.name_key.in_(list(wanted)),
        )
    )
    by_key = {t.name_key: t for t in rows.scalars()}
    return [by_key[k] for k in wanted]


async def one(db: AsyncSession, user_id: int, kind: str, name: str | None) -> int | None:
    terms = await upsert(db, user_id, kind, [name] if name else [])
    return terms[0].id if terms else None


async def library_genres(db: AsyncSession) -> dict[str, tuple[str, int]]:
    """The music library's genres by key: (its most common spelling, tracks with any of them)."""
    from app.library.models import Track

    g = func.unnest(Track.genres).label("g")
    sub = select(g).where(Track.status == "present").subquery()
    rows = await db.execute(
        select(sub.c.g, func.count()).group_by(sub.c.g).order_by(func.count().desc(), sub.c.g)
    )
    out: dict[str, tuple[str, int]] = {}
    for name, n in rows:
        if k := key(name or ""):
            first, total = out.get(k, (clean(name), 0))
            out[k] = (first, total + n)
    return out


async def genres_of(
    db: AsyncSession, link: type[StationGenre] | type[MixGenre], ids: list[int]
) -> dict[int, list[str]]:
    """Station or mix id -> its genres, spelt as the music library spells them now (decision 179).
    A saved "Folk; Indie" is two genres, as everywhere else."""
    if not ids:
        return {}
    owner = link.station_id if link is StationGenre else link.mix_id  # type: ignore[union-attr]
    rows = await db.execute(
        select(owner, VocabTerm.name)
        .join(VocabTerm, VocabTerm.id == link.term_id)
        .where(owner.in_(ids))
        .order_by(link.position)
    )
    library = await library_genres(db)
    out: dict[int, dict[str, str]] = {}
    for i, name in rows:
        for g in split_values([name]):
            out.setdefault(i, {}).setdefault(key(g), library.get(key(g), (g, 0))[0])
    return {i: list(names.values())[:MAX_GENRES] for i, names in out.items()}


async def set_genres(
    db: AsyncSession,
    user_id: int,
    link: type[StationGenre] | type[MixGenre],
    owner_id: int,
    names: list[str],
) -> None:
    """Replace the genres of one station or mix, keeping their order. New names join the list."""
    ids = [t.id for t in await upsert(db, user_id, "genre", split_values(names))]
    owner = "station_id" if link is StationGenre else "mix_id"
    await db.execute(delete(link).where(getattr(link, owner) == owner_id))
    if ids:
        await db.execute(
            insert(link).values(
                [{owner: owner_id, "term_id": t, "position": i} for i, t in enumerate(ids)]
            )
        )


async def names(db: AsyncSession, ids: set[int]) -> dict[int, str]:
    if not ids:
        return {}
    rows = await db.execute(select(VocabTerm.id, VocabTerm.name).where(VocabTerm.id.in_(ids)))
    return {i: n for i, n in rows}


async def usage(db: AsyncSession, user_id: int) -> dict[int, tuple[int, int]]:
    """Term id -> (stations, mixes) using it."""
    from app.radio.models import Mix, RadioStation

    out: dict[int, list[int]] = {}
    for link, owner, col, slot in (
        (StationGenre, RadioStation, StationGenre.station_id, 0),
        (MixGenre, Mix, MixGenre.mix_id, 1),
    ):
        rows = await db.execute(
            select(link.term_id, func.count())
            .join(owner, owner.id == col)
            .where(owner.user_id == user_id)
            .group_by(link.term_id)
        )
        for t, n in rows:
            out.setdefault(t, [0, 0])[slot] += n
        for fk in (owner.mood_id, owner.style_id):
            rows = await db.execute(
                select(fk, func.count())
                .where(owner.user_id == user_id, fk.is_not(None))
                .group_by(fk)
            )
            for t, n in rows:
                if t is not None:
                    out.setdefault(t, [0, 0])[slot] += n
    return {t: (a, b) for t, (a, b) in out.items()}


async def rename(
    db: AsyncSession, user_id: int, kind: str, old: str, new: str, *, apply: bool
) -> tuple[int, int]:
    """Stations and mixes using `old`. With `apply`, they use `new` instead: the term is renamed,
    or merged into the list's `new` term when there is one."""
    from app.radio.models import Mix, RadioStation

    rows = await db.execute(
        select(VocabTerm).where(
            VocabTerm.user_id == user_id,
            VocabTerm.kind == kind,
            VocabTerm.name_key.in_([key(old), key(new)]),
        )
    )
    terms = {t.name_key: t for t in rows.scalars()}
    src = terms.get(key(old))
    if src is None:
        return 0, 0
    used = (await usage(db, user_id)).get(src.id, (0, 0))
    if not apply:
        return used
    dst = terms.get(key(new), src)
    if dst is not src:
        for link, owner in (
            (StationGenre, StationGenre.station_id),
            (MixGenre, MixGenre.mix_id),
        ):
            # An owner with both keeps its link to `new`; the others move over.
            both = select(owner).where(link.term_id == dst.id)
            await db.execute(delete(link).where(link.term_id == src.id, owner.in_(both)))
            await db.execute(update(link).where(link.term_id == src.id).values(term_id=dst.id))
        for model in (RadioStation, Mix):
            for fk in ("mood_id", "style_id"):
                col = getattr(model, fk)
                await db.execute(update(model).where(col == src.id).values({fk: dst.id}))
        await db.delete(src)
        await db.flush()
    dst.name, dst.name_key = clean(new), key(new)
    return used


async def track_mapping(db: AsyncSession, field: str, old: str, new: str) -> dict[str, str]:
    """Each value of the tag field holding `old` (any case, alone or among ";"-separated values)
    to the same value with only `old` renamed: "Rap; Electronic" -> "Rap; Electro"."""
    from app.library.models import Track

    value = func.jsonb_array_elements_text(Track.tags[field]).label("v")
    sub = select(value).where(Track.status == "present", Track.tags.has_key(field)).subquery()
    out: dict[str, str] = {}
    for (v,) in await db.execute(select(sub.c.v).distinct()):
        parts = [p.strip() for p in v.split(";")]
        if any(key(p) == key(old) for p in parts):
            to = "; ".join(clean(new) if key(p) == key(old) else p for p in parts)
            if to != v:
                out[v] = to
    return out


async def rebuild_genres(
    db: AsyncSession, user_id: int, *, apply: bool
) -> tuple[list[str], list[str]]:
    """The genre list made again from what is in the database: (removed, added). Genres no
    station or mix uses and no track has go; every genre on a track is added. Nothing that uses a
    genre loses it."""
    used = await usage(db, user_id)
    terms = list(
        (
            await db.execute(
                select(VocabTerm).where(VocabTerm.user_id == user_id, VocabTerm.kind == "genre")
            )
        ).scalars()
    )
    music = {k: name for k, (name, _) in (await library_genres(db)).items()}
    have = {t.name_key for t in terms}
    removed = [t for t in terms if t.id not in used and t.name_key not in music]
    added = sorted((n for k, n in music.items() if k not in have), key=str.casefold)
    if apply:
        for t in removed:
            await db.delete(t)
        await upsert(db, user_id, "genre", added)
    return sorted((t.name for t in removed), key=str.casefold), added
