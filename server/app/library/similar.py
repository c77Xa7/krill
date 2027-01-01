"""Auto-DJ: tracks that go with what was played (PROJECT.md decision 234).

Picked from tags, ratings and plays; nothing listens to the audio. Every track in reach gets a
score (shared genres, same artist, near in time, liked, not just heard) with some chance in it,
and the best ones are dealt out so that no artist comes up too often.
"""

from collections import Counter
from collections.abc import Sequence
from datetime import timedelta

from sqlalchemy import ColumnElement, Float, and_, case, cast, func, literal, select, text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.selectable import TableValuedAlias

from app.library.models import PersonalMetadata, Track, TrackArtist

PER_ARTIST = 2  # in one batch, while there is enough else
POOL = 8  # candidates looked at for each track wanted
NEAR_YEARS = 5
HEARD_DAYS = 2
WORST = 20  # one star or less is never picked


def _genres() -> TableValuedAlias:
    return func.unnest(Track.genres).table_valued("genre").render_derived()


def _score(seeds: Sequence[Track]) -> ColumnElement[float]:
    zero = literal(0.0)
    genres = Counter(g.lower() for t in seeds for g in t.genres)
    artists = {a.lower() for t in seeds for a in (t.artists or [t.artist or ""]) if a}
    years = sorted(t.year for t in seeds if t.year)
    pm = PersonalMetadata
    score: ColumnElement[float] = func.random() * 2.5
    if genres:
        top = [g for g, _ in genres.most_common(8)]
        value = _genres()
        shared = (
            select(func.count())
            .select_from(value)
            .where(func.lower(value.c.genre).in_(top))
            .scalar_subquery()
        )
        score = score + func.least(shared, 2) * 2.0
    if artists:
        score = score + case((func.lower(Track.artist).in_(artists), 1.5), else_=zero)
    if years:
        middle = years[len(years) // 2]
        score = score + case(
            (Track.year.between(middle - NEAR_YEARS, middle + NEAR_YEARS), 1.0), else_=zero
        )
    score = score + cast(func.coalesce(pm.rating, 50) - 50, Float) / 50
    score = score + case((pm.loved, 1.0), else_=zero)
    score = score - case((pm.skip_count > func.coalesce(pm.play_count, 0), 1.5), else_=zero)
    return score - case((pm.last_played > func.now() - timedelta(days=HEARD_DAYS), 2.0), else_=zero)


def deal(tracks: Sequence[Track], limit: int) -> list[Track]:
    """The best `limit`, with few per artist while others are left and no artist twice running
    when it can be helped."""
    seen: Counter[str] = Counter()
    first: list[Track] = []
    rest: list[Track] = []
    for t in tracks:
        who = (t.artist or "").lower()
        seen[who] += 1
        (first if seen[who] <= PER_ARTIST else rest).append(t)
    left = (first + rest)[:limit]
    out: list[Track] = []
    while left:
        last = out[-1].artist if out else None
        out.append(left.pop(next((i for i, t in enumerate(left) if t.artist != last), 0)))
    return out


async def similar(
    db: AsyncSession,
    user_id: int,
    *,
    track_ids: Sequence[int] = (),
    album_id: int | None = None,
    artist_id: int | None = None,
    genre: str | None = None,
    decade: int | None = None,
    exclude: Sequence[int] = (),
    limit: int = 25,
) -> list[Track]:
    """Tracks to play after the seeds (tracks, an album or an artist), or within a genre or a
    decade; from the whole library without any of these."""
    seeds: list[Track] = []
    seed_q = select(Track).where(Track.status == "present")
    if track_ids:
        seed_q = seed_q.where(Track.id.in_(track_ids))
    elif album_id is not None:
        seed_q = seed_q.where(Track.album_id == album_id)
    elif artist_id is not None:
        seed_q = seed_q.join(TrackArtist).where(TrackArtist.artist_id == artist_id)
    if track_ids or album_id is not None or artist_id is not None:
        seeds = list((await db.execute(seed_q.order_by(Track.id).limit(200))).scalars())

    pm = PersonalMetadata
    base = (
        select(Track)
        .outerjoin(pm, and_(pm.track_id == Track.id, pm.user_id == user_id))
        .where(Track.status == "present", func.coalesce(pm.rating, 50) > WORST)
    )
    if genre is not None:
        value = _genres()
        base = base.where(
            select(literal(1))
            .select_from(value)
            .where(func.lower(value.c.genre) == genre.lower())
            .exists()
        )
    if decade is not None:
        base = base.where(Track.year.between(decade, decade + 9))
    ranked = base.order_by(_score(seeds).desc()).limit(limit * POOL)
    rows = list((await db.execute(ranked.where(Track.id.not_in(exclude)))).scalars())
    if not rows and exclude:  # a small library goes round again, but not at once
        rows = list((await db.execute(ranked.where(Track.id.not_in(exclude[-20:])))).scalars())
    return deal(rows, limit)


async def choices(db: AsyncSession) -> tuple[list[tuple[str, int]], list[tuple[int, int]]]:
    """The genres (most tracks first) and decades (newest first) there are, with track counts."""
    value = _genres()
    genres = await db.execute(
        select(func.min(value.c.genre), func.count())
        .select_from(Track)
        .join(value, literal(True))
        .where(Track.status == "present", func.trim(value.c.genre) != "")
        .group_by(func.lower(value.c.genre))
        .order_by(func.count().desc(), func.lower(value.c.genre))
        .limit(1000)
    )
    decade = Track.year - Track.year % 10
    decades = await db.execute(
        select(decade.label("decade"), func.count())
        .where(Track.status == "present", Track.year > 0)
        .group_by("decade")
        .order_by(text("decade DESC"))
    )
    return [(g, n) for g, n in genres], [(int(d), n) for d, n in decades]
