"""Tracks an album should have but does not (Health, issue flags), found two ways:

- `gaps`: numbers left out between 1 and the highest track number the album has. It knows nothing
  of tracks after that one.
- `from_releases`: the track list of the album's release on MusicBrainz, stored by the check in
  health_mb.py. Compared with the tracks the album has now, so adding a missing track settles it.
"""

import re
import unicodedata
from collections import defaultdict
from collections.abc import Iterable
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.library.models import AlbumRelease, Track


def number_ranges(numbers: Iterable[int]) -> str:
    """1, 3 and 7 to 9 as "1, 3, 7-9"."""
    out: list[list[int]] = []
    for n in sorted(set(numbers)):
        if out and n == out[-1][-1] + 1:
            out[-1].append(n)
        else:
            out.append([n])
    return ", ".join(f"{r[0]}-{r[-1]}" if len(r) > 1 else str(r[0]) for r in out)


def left_out(numbers: Iterable[int]) -> list[int]:
    have = {n for n in numbers if n > 0}
    if not have:
        return []
    low, high = min(have), max(have)
    # "101, 102, 104": the disc in front of the number.
    base = low // 100 * 100 if low > 100 and low // 100 == high // 100 else 0
    return [n for n in range(base + 1, high) if n not in have]


async def gaps(db: AsyncSession, album_id: int | None = None) -> dict[int, dict[int, list[int]]]:
    """Album id -> disc -> the numbers left out."""
    disc = func.coalesce(Track.disc_no, 1)
    rows = await db.execute(
        select(Track.album_id, disc, func.array_agg(Track.track_no.distinct()))
        .where(
            Track.status == "present",
            Track.album_id.is_not(None) if album_id is None else Track.album_id == album_id,
            Track.track_no.is_not(None),
        )
        .group_by(Track.album_id, disc)
        .having(func.max(Track.track_no) > func.count(Track.track_no.distinct()))
    )
    out: dict[int, dict[int, list[int]]] = defaultdict(dict)
    for aid, disc_no, numbers in rows:
        assert aid is not None
        if missing := left_out(n for n in numbers if n):
            out[aid][disc_no] = missing
    return dict(out)


def title_key(title: str | None) -> str:
    """A title for comparing: letters and digits only, without accents or "(feat. …)"."""
    t = re.sub(r"[(\[]\s*(feat|ft|featuring)\b[^)\]]*[)\]]", "", title or "", flags=re.IGNORECASE)
    t = unicodedata.normalize("NFKD", t).casefold()
    return "".join(c for c in t if c.isalnum())


def not_in(
    release: list[dict[str, Any]], have: list[tuple[int | None, int | None, str | None]]
) -> list[dict[str, Any]]:
    """The release's tracks (disc, number, title) that none of an album's tracks (the same three)
    is, by its place or by its title."""
    discs = {t["disc"] for t in release}
    places = {(1 if len(discs) == 1 else (d or 1), n) for d, n, _ in have if n}
    titles = {k for _, _, t in have if (k := title_key(t))}
    return [
        t
        for t in release
        if (t["disc"], t["number"]) not in places and title_key(t["title"]) not in titles
    ]


async def from_releases(
    db: AsyncSession, album_id: int | None = None
) -> dict[int, tuple[AlbumRelease, list[dict[str, Any]]]]:
    """Album id -> its MusicBrainz release and the release's tracks the album lacks."""
    q = select(AlbumRelease).where(func.jsonb_array_length(AlbumRelease.tracks) > 0)
    if album_id is not None:
        q = q.where(AlbumRelease.album_id == album_id)
    stored = {r.album_id: r for r in (await db.execute(q)).scalars()}
    if not stored:
        return {}
    have: dict[int, list[tuple[int | None, int | None, str | None]]] = defaultdict(list)
    for aid, disc, number, title in await db.execute(
        select(Track.album_id, Track.disc_no, Track.track_no, Track.title).where(
            Track.album_id.in_(stored), Track.status == "present"
        )
    ):
        assert aid is not None
        have[aid].append((disc, number, title))
    out = {}
    for aid, r in stored.items():
        if have[aid] and (missing := not_in(r.tracks, have[aid])):
            out[aid] = (r, missing)
    return out
