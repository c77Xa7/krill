"""Health and MusicBrainz: over many albums at once, one request a second, so this is a job of
minutes to hours in a lane of its own (queue.SLOW_JOBS).

- `missing_tracks`: finds each album's exact release and stores its track list (`album_releases`);
  missing_tracks.py compares it with what the album has. Changes no file.
- `missing_tag` and `missing_track_number`: one change plan with the values MusicBrainz has for the
  tags asked for that tracks lack; each album is looked up once, however many tags. Values already
  there are never replaced, and nothing is applied: the user reviews the plan.

Stopping the job keeps what it found so far."""

import re
from collections import defaultdict
from datetime import UTC, datetime, timedelta
from typing import Any, Literal, get_args

from pydantic import BaseModel, Field, model_validator
from sqlalchemy import func, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app import settings_service
from app.db import get_sessionmaker
from app.jobs.context import JobCancelled, JobContext, JobFailed
from app.library import batch, health_report, musicbrainz, plans
from app.library.missing_tracks import title_key
from app.library.models import Album, AlbumRelease, Track

AGAIN_AFTER = timedelta(days=90)  # an album checked since then, with the same tracks, is not again
TRIES = 3  # releases read per album at most
ALIKE = 0.8  # how many of an album's titles its release must have
MAX_FAILURES = 5  # in a row: MusicBrainz is down
Tag = Literal[
    "title",
    "artist",
    "albumartist",
    "album",
    "date",
    "label",
    "genre",
    "tracknumber",
    "discnumber",
    "originaldate",
    "catalognumber",
    "barcode",
    "media",
]


class LookupAll(BaseModel):
    what: Literal["missing_tracks", "missing_tag", "missing_track_number"]
    field: Tag | None = Field(default=None, description="One tag, for missing_tag: older clients")
    fields: list[Tag] = Field(default=[], description="The tags to fill in, for missing_tag")
    album_id: int | None = Field(default=None, description="This album only, checked again")

    @model_validator(mode="after")
    def _complete(self) -> "LookupAll":
        asked = [*self.fields, *([self.field] if self.field else [])]
        if (self.what == "missing_tag") != bool(asked):
            raise ValueError("Give the fields for missing_tag, and only then")
        # One way to say it, so the same lookup asked for twice is seen to be the same.
        self.field = None
        self.fields = [f for f in get_args(Tag) if f in asked]
        return self

    @property
    def tags(self) -> list[Tag]:
        return ["tracknumber"] if self.what == "missing_track_number" else self.fields


# --- finding the release -------------------------------------------------------------------


def _count(rel: dict[str, Any]) -> int:
    return int(rel.get("track-count") or 0) or sum(
        int(m.get("track-count") or 0) for m in rel.get("media") or []
    )


def track_list(release: dict[str, Any]) -> list[dict[str, Any]]:
    out = []
    for m in release.get("media") or []:
        for t in m.get("tracks") or []:
            rec = t.get("recording") or {}
            if t.get("position"):
                out.append(
                    {
                        "disc": int(m.get("position") or 1),
                        "number": int(t["position"]),
                        "title": t.get("title") or rec.get("title") or "",
                        "length": t.get("length") or rec.get("length"),
                    }
                )
    return out


def is_same(release: dict[str, Any], tracks: list[Track]) -> bool:
    """Whether nearly all of the album's titled tracks are on the release; without any title,
    whether it has as many tracks."""
    listed = track_list(release)
    theirs = {title_key(t["title"]) for t in listed}
    ours = [k for t in tracks if (k := title_key(t.title))]
    if not ours:
        return len(listed) == len(tracks)
    return sum(k in theirs for k in ours) >= ALIKE * len(ours)


async def exact_release(
    client: musicbrainz.Client, album: Album, tracks: list[Track]
) -> dict[str, Any] | None:
    """The album's own release: the one its files name; else one with exactly its title and artist
    that has its tracks, the smallest that could hold them all (a bigger edition would call bonus
    tracks missing)."""
    if album.mb_release_id:
        try:
            return await client.release(album.mb_release_id)
        except musicbrainz.NotFound:
            pass  # removed there since: search as for any album
    title, artist = title_key(album.title), title_key(album.album_artist)
    if not title or not artist:
        return None
    need = max(
        len(tracks), max((t.track_no or 0 for t in tracks if (t.track_no or 0) < 100), default=0)
    )
    found = [
        r
        for r in await client.search_candidates(album.album_artist, album.title, 25)
        if title_key(r.get("title")) == title
        and title_key(musicbrainz.credit(r.get("artist-credit") or [])[0]) == artist
        and _count(r) >= need
    ]
    found.sort(key=lambda r: (_count(r), r.get("status") != "Official"))
    seen: set[int] = set()
    for r in found:
        if _count(r) in seen:  # another pressing of the same track list
            continue
        seen.add(_count(r))
        release = await client.release(r["id"])
        if is_same(release, tracks):
            return release
        if len(seen) == TRIES:
            break
    return None


# --- the job -------------------------------------------------------------------------------


def _names(items: list[dict[str, Any]] | None) -> list[str]:
    """Genre names, the most voted first."""
    ranked = sorted(items or [], key=lambda g: -int(g.get("count") or 0))
    return [g["name"] for g in ranked if g.get("name")][:3]


def _extra_tags(release: dict[str, Any]) -> dict[str, list[str]]:
    labels = [(li.get("label") or {}).get("name") for li in release.get("label-info") or []]
    genres = _names(release.get("genres")) or _names(
        (release.get("release-group") or {}).get("genres")
    )
    numbers = [li.get("catalog-number") for li in release.get("label-info") or []]
    first = (release.get("release-group") or {}).get("first-release-date")
    return {
        "label": list(dict.fromkeys(x for x in labels if x)),
        "genre": genres,
        "catalognumber": list(dict.fromkeys(x for x in numbers if x and x != "[none]")),
        "barcode": [release["barcode"]] if release.get("barcode") else [],
        "originaldate": [first] if first else [],
    }


async def _genre_spellings(db: AsyncSession) -> dict[str, str]:
    name = func.unnest(Track.genres).label("g")
    rows = (await db.execute(select(name).where(Track.status == "present").distinct())).scalars()
    return {g.casefold(): g for g in rows}


def spelt(genre: str, library: dict[str, str]) -> str:
    """MusicBrainz writes genres in lower case: as the library has it, else "Deep House"."""
    return library.get(genre.casefold()) or re.sub(r"\b[a-z]", lambda m: m[0].upper(), genre)


async def _albums_to_check(db: AsyncSession, album_id: int | None) -> list[int]:
    if album_id is not None:
        return [album_id]
    due = datetime.now(UTC) - AGAIN_AFTER
    rows = await db.execute(
        select(Album.id)
        .outerjoin(AlbumRelease, AlbumRelease.album_id == Album.id)
        .where(
            Album.track_count > 0,
            or_(
                AlbumRelease.album_id.is_(None),
                AlbumRelease.checked_at < due,
                AlbumRelease.track_count != Album.track_count,
            ),
        )
        .order_by(AlbumRelease.checked_at.nulls_first(), Album.id)
    )
    return list(rows.scalars())


async def _store(db: AsyncSession, album: Album, release: dict[str, Any] | None) -> None:
    values = {
        "release_id": release["id"] if release else None,
        "tracks": track_list(release) if release else [],
        "track_count": album.track_count,
        "checked_at": datetime.now(UTC),
    }
    await db.execute(
        insert(AlbumRelease)
        .values(album_id=album.id, **values)
        .on_conflict_do_update(index_elements=["album_id"], set_=values)
    )
    await db.commit()


async def _lacking(db: AsyncSession, req: LookupAll) -> tuple[dict[int, list[Track]], list[Track]]:
    """(album id -> its tracks without one of the tags, tracks without one on no album)."""
    lacks = or_(*(health_report.lacks(f) for f in req.tags))
    q = select(Track).where(Track.status == "present", lacks).order_by(Track.album_id, Track.id)
    if req.album_id is not None:
        q = q.where(Track.album_id == req.album_id)
    by_album: dict[int, list[Track]] = defaultdict(list)
    loose: list[Track] = []
    for t in (await db.execute(q)).scalars():
        if t.album_id is None:
            loose.append(t)
        else:
            by_album[t.album_id].append(t)
    return by_album, loose


async def _loose_tags(client: musicbrainz.Client, t: Track) -> dict[str, list[str]]:
    """Tags for a track on no album: from the recording its file names, else the one recording
    with exactly its title and artist."""
    if not t.mb_recording_id and not (t.title and t.artist):
        return {}
    for rec in await client.search_recordings(t.mb_recording_id, t.artist or "", t.title or ""):
        name = musicbrainz.credit(rec.get("artist-credit") or [])[0]
        if not t.mb_recording_id and (
            title_key(rec.get("title")) != title_key(t.title)
            or title_key(name) != title_key(t.artist)
        ):
            continue
        out = {
            "title": [rec.get("title") or ""],
            "artist": [name],
            "genre": _names(rec.get("genres")),
        }
        official = [r for r in rec.get("releases") or [] if r.get("status") == "Official"]
        for r in (official or rec.get("releases") or [])[:1]:
            by = musicbrainz.credit(r.get("artist-credit") or [])[0]
            out |= {
                "album": [r.get("title") or ""],
                "albumartist": [by or name],
                "date": [r.get("date") or ""],
            }
        return {f: [x for x in v if x] for f, v in out.items()}
    return {}


def _fill(
    t: Track, fields: list[Tag], known: dict[str, list[str]], spellings: dict[str, str]
) -> plans.NewItem | None:
    """The plan item with what MusicBrainz knows of the tags the track lacks."""
    changes: dict[str, list[str] | None] = {}
    for field in fields:
        if t.track_no is not None if field == "tracknumber" else field in t.tags:
            continue
        values = known.get(field)
        if values and field == "genre":
            values = [spelt(g, spellings) for g in values]
        if not values:
            continue
        new: dict[str, list[str] | None] = {field: values}
        if field == "tracknumber" and t.disc_no is None and known["disctotal"] != ["1"]:
            new["discnumber"] = known["discnumber"]
        try:
            batch.tag_item(t, new)
        except plans.PlanError:
            continue  # a value Krill would not write (an odd date)
        changes |= new
    return batch.tag_item(t, changes, "MusicBrainz") if changes else None


async def lookup_job(ctx: JobContext) -> dict[str, Any]:
    """Payload: a LookupAll. Result: how many were checked and found, and the plan's id."""
    req = LookupAll.model_validate(ctx.payload)
    if ctx.user_id is None:
        raise JobFailed("No user asked for this lookup.")
    done = found = failures = 0
    stopped = False
    note: str | None = None
    items: list[plans.NewItem] = []
    async with get_sessionmaker()() as db:
        if not await settings_service.get(db, "musicbrainz.enabled"):
            raise JobFailed("MusicBrainz suggestions are turned off in Settings.")
        contact = str(await settings_service.get(db, "musicbrainz.contact") or "")
        lacking: dict[int, list[Track]] = {}
        loose: list[Track] = []
        if req.what == "missing_tracks":
            work: list[int | Track] = [*await _albums_to_check(db, req.album_id)]
        else:
            lacking, loose = await _lacking(db, req)
            work = [*lacking, *loose]
        spellings = await _genre_spellings(db) if "genre" in req.tags else {}
        try:
            client = musicbrainz.Client(contact)
        except musicbrainz.MusicBrainzError as e:
            raise JobFailed(str(e)) from e
        async with client:
            for one in work:
                await ctx.progress({"done": done, "total": len(work), "found": found})
                try:
                    await ctx.check_cancelled()
                except JobCancelled:
                    stopped = True
                    break
                try:
                    if isinstance(one, Track):
                        new = {one.id: await _loose_tags(client, one)}
                        tracks = [one]
                    else:
                        album = await db.get(Album, one)
                        tracks = (await health_report.album_tracks(db, {one})).get(one, [])
                        if album is None or not tracks:
                            done += 1
                            continue
                        release = await exact_release(client, album, tracks)
                        if req.what == "missing_tracks":
                            await _store(db, album, release)
                            found += release is not None
                            done += 1
                            failures = 0
                            continue
                        new = _release_tags(release, tracks) if release else {}
                        wanted = {t.id for t in lacking[one]}
                        tracks = [t for t in tracks if t.id in wanted]
                    failures = 0
                except musicbrainz.NotFound:
                    done += 1
                    failures = 0
                    if req.what == "missing_tracks" and not isinstance(one, Track):
                        album = await db.get(Album, one)
                        if album is not None:
                            await _store(db, album, None)
                    continue
                except musicbrainz.MusicBrainzError as e:
                    failures += 1
                    done += 1
                    if failures == MAX_FAILURES:
                        stopped, note = True, str(e)
                        break
                    continue
                for t in tracks:
                    if len(items) >= plans.MAX_ITEMS:
                        break
                    item = _fill(t, req.tags, new.get(t.id, {}), spellings)
                    if item is not None:
                        items.append(item)
                        found += 1
                done += 1
        plan_id = None
        if items:
            n = len(items)
            plan = await plans.new_plan(
                db,
                ctx.user_id,
                "musicbrainz",
                f"MusicBrainz: missing {', '.join(req.tags)} ({n:,} track{'' if n == 1 else 's'})",
            )
            await plans.add_items(db, plan, items)
            plan_id = plan.id
            await db.commit()
    return {
        "plan_id": plan_id,
        "checked": done,
        "total": len(work),
        "found": found,
        "stopped": stopped,
        "note": note,
    }


def _release_tags(release: dict[str, Any], tracks: list[Track]) -> dict[int, dict[str, list[str]]]:
    """Each track's tags on the release: by its title when only one track there has it, else by its
    number, or its place when the counts agree."""
    by_pos = musicbrainz.suggested_tags(release)
    extra = _extra_tags(release)
    media = {int(m.get("position") or 1): m.get("format") for m in release.get("media") or []}
    where = musicbrainz.pair(tracks, by_pos, len(release.get("media") or []) <= 1)
    titles: dict[str, list[tuple[int, int]]] = defaultdict(list)
    for pos, tags in by_pos.items():
        titles[title_key((tags.get("title") or [""])[0])].append(pos)
    out: dict[int, dict[str, list[str]]] = {}
    for t in tracks:
        same = titles.get(title_key(t.title), []) if title_key(t.title) else []
        pos = same[0] if len(same) == 1 else where[t.id]
        tags = by_pos.get(pos) if pos else None
        if pos and tags is not None:
            medium = media.get(pos[0])
            out[t.id] = {**tags, **extra, "media": [medium] if medium else []}
    return out
