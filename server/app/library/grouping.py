"""Album and artist grouping (PROJECT.md 5.2, T1.7).

Rules:
- An album is album artist + album title. MusicBrainz release IDs split it only when its
  tracks carry different IDs (two releases with one name); a lone ID never splits siblings,
  and tracks in one folder never split from each other (they take the folder's main ID).
- Album artist falls back to the first track artist; compilations (COMPILATION flag or
  album artist "Various Artists") fall back to "Various Artists". So do tracks without an
  album artist whose folder holds the same album title by two or more artists (an untagged
  various-artists album would otherwise split into one album per track artist).
- Multi-disc sets share one album, ordered by disc then track.
- Tracks without an album title belong to no album.
- Inconsistencies (mixed years or genres inside an album, one folder split across
  differently spelled album artists) are recorded in `albums.issues`, never merged.
"""

import os
import re
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

from sqlalchemy import delete, exists, func, or_, select, tuple_, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app import settings_service
from app.library import folders
from app.library.models import Album, Artist, LibraryRoot, Track, TrackArtist

VARIOUS = "Various Artists"
SEP = "\x1f"


def norm(value: str | None) -> str:
    return re.sub(r"\s+", " ", (value or "").strip()).casefold()


def effective_album_artist(t: Any, various: set[int] | frozenset[int] = frozenset()) -> str:
    if t.album_artist and t.album_artist.strip():
        return t.album_artist
    if t.compilation or t.id in various:
        return VARIOUS
    return t.artists[0] if t.artists else "Unknown Artist"


def base_key(t: Any, various: set[int] | frozenset[int] = frozenset()) -> str | None:
    """Album artist + album title, folded. None when the track has no album title."""
    if not norm(t.album):
        return None
    return SEP.join((norm(effective_album_artist(t, various)), norm(t.album)))


def _no_album_artist(t: Any) -> bool:
    return not (t.album_artist or "").strip() and not t.compilation and bool(norm(t.album))


async def folder_various(db: AsyncSession, tracks: list[Track]) -> set[int]:
    """IDs of tracks without an album artist whose folder holds the same album title by two or
    more different first artists: they group as "Various Artists". Reads the flushed rows."""
    places = {(t.library_root_id, t.folder) for t in tracks if _no_album_artist(t)}
    if not places:
        return set()
    rows = await db.execute(
        select(Track.id, Track.library_root_id, Track.folder, Track.album, Track.artists).where(
            tuple_(Track.library_root_id, Track.folder).in_(places),
            Track.status == "present",
            func.coalesce(func.trim(Track.album_artist), "") == "",
            Track.compilation.is_(False),
        )
    )
    artists: dict[tuple[int, str, str], set[str]] = defaultdict(set)
    ids: dict[tuple[int, str, str], set[int]] = defaultdict(set)
    for tid, root_id, folder, album, names in rows:
        if not norm(album):
            continue
        k = (root_id, folder, norm(album))
        artists[k].add(norm(names[0]) if names else "")
        ids[k].add(tid)
    return {tid for k, found in artists.items() if len(found) > 1 for tid in ids[k]}


async def _artist_ids(db: AsyncSession, names: set[str]) -> dict[str, int]:
    """Upsert artists by folded name; returns folded name -> id."""
    by_key = {norm(n): n for n in names if norm(n)}
    if not by_key:
        return {}
    await db.execute(
        insert(Artist)
        .values([{"name": n, "name_key": k} for k, n in by_key.items()])
        .on_conflict_do_nothing(index_elements=["name_key"])
    )
    rows = await db.execute(
        select(Artist.name_key, Artist.id).where(Artist.name_key.in_(list(by_key)))
    )
    return {k: v for k, v in rows}


def _keys_for_base(base: str, tracks: list[Track]) -> dict[int, str]:
    """Album key per track of one base. MusicBrainz release IDs split an album only when its
    tracks carry two or more different IDs; tracks without an ID then join the largest one.
    One folder is one release: its tracks all take the folder's most common ID, so stray IDs
    inside a folder never split it."""
    by_folder: dict[tuple[int, str], list[Track]] = defaultdict(list)
    for t in tracks:
        by_folder[(t.library_root_id, t.folder)].append(t)
    release: dict[int, str | None] = {}
    for group in by_folder.values():
        found = Counter(t.mb_release_id for t in group if t.mb_release_id).most_common(1)
        release |= {t.id: found[0][0] if found else None for t in group}
    ids = Counter(r for r in release.values() if r)
    if len(ids) <= 1:
        return {t.id: base for t in tracks}
    main = ids.most_common(1)[0][0]
    return {t.id: SEP.join((base, release[t.id] or main)) for t in tracks}


async def regroup(db: AsyncSession, track_ids: list[int]) -> None:
    """Assign albums and artists for these tracks, then refresh every album they touched."""
    if not track_ids:
        return
    await db.flush()
    rows = list(
        (
            await db.execute(
                select(Track)
                .where(Track.id.in_(track_ids))
                .execution_options(populate_existing=True)
            )
        ).scalars()
    )
    touched_albums: set[int] = {t.album_id for t in rows if t.album_id}
    various = await folder_various(db, rows)

    # Every present track of each affected base (new and previous), so a release-ID split is
    # decided on all of them.
    bases = {b for t in rows if (b := base_key(t, various))}
    if touched_albums:
        old_keys = await db.execute(select(Album.group_key).where(Album.id.in_(touched_albums)))
        bases |= {SEP.join(k.split(SEP)[:2]) for k in old_keys.scalars()}
    by_base: dict[str, dict[int, Track]] = defaultdict(dict)
    if bases:
        cond = or_(
            *(
                or_(Album.group_key == b, Album.group_key.startswith(b + SEP, autoescape=True))
                for b in bases
            )
        )
        mates = list(
            (
                await db.execute(
                    select(Track)
                    .join(Album, Track.album_id == Album.id)
                    .where(cond, Track.status == "present")
                    .execution_options(populate_existing=True)
                )
            ).scalars()
        )
        various |= await folder_various(db, mates)
        for t in [*mates, *rows]:
            if (b := base_key(t, various)) in bases and t.status == "present":
                by_base[b][t.id] = t
    keys: dict[int, str] = {}
    members: dict[int, Track] = {}
    for b, tracks in by_base.items():
        keys |= _keys_for_base(b, list(tracks.values()))
        members |= tracks

    if keys:
        firsts = {k: members[tid] for tid, k in reversed(list(keys.items()))}
        await db.execute(
            insert(Album)
            .values(
                [
                    {
                        "group_key": k,
                        "title": t.album,
                        "album_artist": effective_album_artist(t, various),
                    }
                    for k, t in firsts.items()
                ]
            )
            .on_conflict_do_nothing(index_elements=["group_key"])
        )
    found = await db.execute(
        select(Album.group_key, Album.id).where(Album.group_key.in_(set(keys.values())))
    )
    album_ids: dict[str, int] = {k: v for k, v in found}

    joined: dict[int, set[int]] = defaultdict(set)
    for t in {**{t.id: t for t in rows}, **members}.values():
        new_album = album_ids.get(keys[t.id]) if t.id in keys else None
        if t.album_id != new_album:
            if t.album_id:
                touched_albums.add(t.album_id)
            # Through the unit of work: one batched UPDATE at the next flush, not one statement
            # per track evaluated against the whole identity map (T13.4).
            t.album_id = new_album
            if new_album:
                joined[new_album].add(t.id)
        if new_album:
            touched_albums.add(new_album)

    names = {a for t in rows for a in t.artists}
    names |= {effective_album_artist(t, various) for t in rows if base_key(t, various)}
    artist_ids = await _artist_ids(db, names)
    await db.execute(delete(TrackArtist).where(TrackArtist.track_id.in_(track_ids)))
    links = []
    for t in rows:
        seen: set[int] = set()
        for pos, name in enumerate(t.artists):
            aid = artist_ids.get(norm(name))
            if aid and aid not in seen:
                seen.add(aid)
                links.append({"track_id": t.id, "artist_id": aid, "position": pos})
    if links:
        await db.execute(insert(TrackArtist).values(links).on_conflict_do_nothing())

    await refresh_albums(db, touched_albums, artist_ids)
    if joined:
        from app.library import personal  # it imports the writer, which imports this module

        await personal.join_albums(db, joined)
    await prune_orphans(db)


def image_in(path: Path, names: list[str]) -> str | None:
    """The name of the first configured cover image in this folder (case-insensitive)."""
    try:
        present = {n.casefold(): n for n in os.listdir(path)}
    except OSError:
        return None
    return next((present[n.casefold()] for n in names if n.casefold() in present), None)


def _folder_image(base: Path, folder: str, names: list[str]) -> str | None:
    """The folder's cover image, as a relative path."""
    try:
        actual = image_in(folders.resolve_inside(base, folder), names)
    except (OSError, ValueError):
        return None
    if actual is None:
        return None
    return f"{folder}/{actual}" if folder else actual


async def refresh_albums(
    db: AsyncSession, album_ids: set[int], artist_ids: dict[str, int] | None = None
) -> None:
    """Recompute counts, display values, art source and issues for these albums."""
    if not album_ids:
        return
    tracks = (
        (
            await db.execute(
                select(Track)
                .where(Track.album_id.in_(album_ids), Track.status == "present")
                .order_by(Track.disc_no.nulls_last(), Track.track_no.nulls_last(), Track.id)
                .execution_options(populate_existing=True)
            )
        )
        .scalars()
        .all()
    )
    various = await folder_various(db, list(tracks))
    by_album: dict[int, list[Track]] = defaultdict(list)
    for t in tracks:
        assert t.album_id is not None
        by_album[t.album_id].append(t)

    roots = {r.id: r for r in (await db.execute(select(LibraryRoot))).scalars()}
    art_names: list[str] = await settings_service.get(db, "library.folder_art_names")
    artist_ids = dict(artist_ids or {})

    for album_id, items in by_album.items():
        title = Counter(t.album for t in items).most_common(1)[0][0]
        album_artist = Counter(effective_album_artist(t, various) for t in items).most_common(1)[0][
            0
        ]
        if norm(album_artist) not in artist_ids:
            artist_ids |= await _artist_ids(db, {album_artist})
        releases = Counter(t.mb_release_id for t in items if t.mb_release_id)
        years = sorted({t.year for t in items if t.year})
        genres = sorted({t.genre for t in items if t.genre})
        issues: list[dict[str, Any]] = []
        if len(years) > 1:
            issues.append({"type": "mixed_years", "values": years})
        if len(genres) > 1:
            issues.append({"type": "mixed_genres", "values": genres})
        if len({t.compilation for t in items}) > 1:
            issues.append({"type": "mixed_compilation_flag"})

        art_folder = art_root = art_track = None
        for t in items:
            root = roots.get(t.library_root_id)
            if root is None:
                continue
            base = folders.resolve_inside(folders.music_root(), root.rel_path)
            if found := _folder_image(base, t.folder, art_names):
                art_folder, art_root = found, root.id
                break
        if art_folder is None:
            art_track = next((t.id for t in items if t.has_embedded_art), None)

        await db.execute(
            update(Album)
            .where(Album.id == album_id)
            .values(
                title=title,
                album_artist=album_artist,
                album_artist_id=artist_ids.get(norm(album_artist)),
                mb_release_id=releases.most_common(1)[0][0] if releases else None,
                year=years[0] if years else None,
                is_compilation=any(t.compilation for t in items)
                or norm(album_artist) == norm(VARIOUS),
                track_count=len(items),
                disc_count=max((t.disc_no or 1) for t in items),
                duration=sum(t.duration or 0 for t in items),
                art_folder_image=art_folder,
                art_root_id=art_root,
                art_track_id=art_track,
                issues=issues,
            )
        )

    await _mark_split_albums(db, set(by_album))


async def _mark_split_albums(db: AsyncSession, album_ids: set[int]) -> None:
    """Flag albums whose tracks share folders with a same-titled album under another artist."""
    if not album_ids:
        return
    pairs = (
        await db.execute(
            select(Track.album_id, Track.library_root_id, Track.folder)
            .where(Track.album_id.is_not(None), Track.status == "present")
            .distinct()
        )
    ).all()
    albums = {
        a.id: a
        for a in (
            await db.execute(select(Album).where(Album.id.in_({p[0] for p in pairs})))
        ).scalars()
    }
    by_place: dict[tuple[int, str, str], set[int]] = defaultdict(set)
    for album_id, root_id, folder in pairs:
        a = albums.get(album_id) if album_id is not None else None
        if a is not None:
            by_place[(root_id, folder, norm(a.title))].add(a.id)

    splits: dict[int, set[int]] = defaultdict(set)
    for ids in by_place.values():
        if len(ids) > 1:
            for i in ids:
                splits[i] |= ids - {i}
    for album_id in album_ids | set(splits):
        a = albums.get(album_id)
        if a is None:
            continue
        others = splits.get(album_id)
        kept = [i for i in a.issues if i.get("type") != "split_album"]
        if others:
            kept.append(
                {
                    "type": "split_album",
                    "other_album_ids": sorted(others),
                    "album_artists": sorted({albums[o].album_artist for o in others}),
                }
            )
        if kept != a.issues:
            await db.execute(update(Album).where(Album.id == album_id).values(issues=kept))


async def prune_orphans(db: AsyncSession) -> None:
    """Drop albums with no present tracks and artists nothing refers to."""
    await db.execute(
        delete(Album).where(~exists().where(Track.album_id == Album.id, Track.status == "present"))
    )
    await db.execute(
        delete(Artist).where(
            ~exists().where(TrackArtist.artist_id == Artist.id),
            ~exists().where(Album.album_artist_id == Artist.id),
        )
    )
