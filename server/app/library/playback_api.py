"""Play history (T6.5) and lyrics (T6.7). IDs only."""

from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import select

from app.auth.deps import CurrentAuth, DbSession
from app.library import lyrics as lyrics_svc
from app.library import plays
from app.library.models import PersonalMetadata, Track
from app.library.query_api import track_row
from app.library.schemas import TrackRow
from app.scrobble import service as scrobble

router = APIRouter(tags=["playback"])


class PlayIn(BaseModel):
    track_id: int
    kind: Literal["play", "skip"]
    played_seconds: float = Field(ge=0, le=86_400)
    at: datetime | None = Field(
        default=None, description="When it was played (for plays sent later); defaults to now"
    )
    client: str | None = Field(default=None, max_length=40)


class PlayOut(BaseModel):
    id: int
    kind: str
    at: datetime
    play_count: int
    skip_count: int
    scrobbles_queued: int


class PlayRow(BaseModel):
    id: int
    at: datetime
    track: TrackRow


class PlayPage(BaseModel):
    items: list[PlayRow]


class TopTrack(BaseModel):
    track: TrackRow
    plays: int


class TopAlbum(BaseModel):
    id: int
    title: str
    album_artist: str
    plays: int


class TopArtist(BaseModel):
    id: int
    name: str
    plays: int


class PlayStats(BaseModel):
    plays: int
    tracks: int = Field(description="Different tracks played")
    seconds: float = Field(description="About how long was listened: the played tracks' lengths")
    first: datetime | None = Field(description="The first play counted here")
    top_tracks: list[TopTrack]
    top_albums: list[TopAlbum]
    top_artists: list[TopArtist]


class LyricLine(BaseModel):
    time_ms: int
    text: str


class LyricsOut(BaseModel):
    synced: list[LyricLine] | None
    plain: str | None
    source: Literal["sidecar", "embedded"]


@router.post("/api/plays", status_code=status.HTTP_201_CREATED)
async def report_play(body: PlayIn, auth: CurrentAuth, db: DbSession) -> PlayOut:
    """Count a play (after half the track or four minutes) or a skip (stopped before that)."""
    user = auth[0]
    t = await db.get(Track, body.track_id)
    if t is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such track")
    now = datetime.now(UTC)
    at = body.at or now
    if at.tzinfo is None:
        at = at.replace(tzinfo=UTC)
    if at > now + timedelta(minutes=5):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "That time is in the future.")
    try:
        event = await plays.record(db, user.id, t, body.kind, body.played_seconds, at, body.client)
    except plays.PlayError as e:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(e)) from e
    queued = await scrobble.queue_listen(db, event, t)
    await db.commit()
    pm = await db.scalar(
        select(PersonalMetadata).where(
            PersonalMetadata.user_id == user.id, PersonalMetadata.track_id == t.id
        )
    )
    return PlayOut(
        id=event.id,
        kind=event.kind,
        at=event.at,
        play_count=pm.play_count if pm else 0,
        skip_count=pm.skip_count if pm else 0,
        scrobbles_queued=queued,
    )


async def _personal(
    db: DbSession, user_id: int, track_ids: set[int]
) -> dict[int, PersonalMetadata]:
    q = select(PersonalMetadata).where(
        PersonalMetadata.user_id == user_id, PersonalMetadata.track_id.in_(track_ids)
    )
    return {pm.track_id: pm for pm in (await db.execute(q)).scalars()}


@router.get("/api/plays/stats")
async def play_stats(
    auth: CurrentAuth,
    db: DbSession,
    days: Annotated[
        int | None, Query(ge=1, le=3660, description="The last so many days; all if left out")
    ] = None,
) -> PlayStats:
    """The profile's own listening: totals and the most played tracks, albums and artists."""
    since = datetime.now(UTC) - timedelta(days=days) if days else None
    s = await plays.stats(db, auth[0].id, since)
    pms = await _personal(db, auth[0].id, {t.id for t, _ in s["top_tracks"]})
    return PlayStats(
        plays=s["plays"],
        tracks=s["tracks"],
        seconds=s["seconds"],
        first=s["first"],
        top_tracks=[
            TopTrack(track=track_row(t, pms.get(t.id)), plays=n) for t, n in s["top_tracks"]
        ],
        top_albums=[
            TopAlbum(id=i, title=title, album_artist=artist, plays=n)
            for i, title, artist, n in s["top_albums"]
        ],
        top_artists=[TopArtist(id=i, name=name, plays=n) for i, name, n in s["top_artists"]],
    )


@router.get("/api/plays")
async def recent_plays(
    auth: CurrentAuth,
    db: DbSession,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    before: Annotated[int | None, Query(description="Only plays older than this play ID")] = None,
) -> PlayPage:
    """Recently played, newest first."""
    rows = await plays.recent(db, auth[0].id, limit, before)
    pms = await _personal(db, auth[0].id, {t.id for _, t in rows})
    return PlayPage(
        items=[PlayRow(id=e.id, at=e.at, track=track_row(t, pms.get(t.id))) for e, t in rows]
    )


@router.get("/api/tracks/{track_id}/lyrics")
async def track_lyrics(track_id: int, _: CurrentAuth, db: DbSession) -> LyricsOut:
    t = await db.get(Track, track_id)
    if t is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such track")
    found = await lyrics_svc.get(db, t)
    if found is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No lyrics for this track")
    return LyricsOut(
        synced=[LyricLine(time_ms=x.time_ms, text=x.text) for x in found.synced]
        if found.synced is not None
        else None,
        plain=found.plain,
        source=found.source,  # type: ignore[arg-type]
    )
