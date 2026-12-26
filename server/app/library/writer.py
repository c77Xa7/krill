"""The only module allowed to write music files (CLAUDE.md rule 2, PROJECT.md 6.2, T2.1).

Safe write path, for every change:
1. Refuse if read-only mode is on, or if the file changed since the last scan.
2. Copy the file to a hidden temp file in the same directory.
3. Write the tags to the copy with mutagen.
4. Re-read the copy: every changed field must hold the intended value and every other tag
   must be unchanged.
5. The copy's audio hash must equal the original's.
6. Commit the change set (old and new values, for undo), so that even a crash in the next step
   leaves a record; it is taken back when the file could not be replaced.
7. Atomically replace the original, retrying with back-off while Windows has it locked.
8. Record the new size, modified time and hash, so the scanner skips Krill's own writes.
The temp file is always removed. Any failure before step 7 leaves the original untouched.
"""

import asyncio
import base64
import contextlib
import errno
import hashlib
import io
import os
import shutil
import time
import uuid
from collections.abc import AsyncIterator, Callable
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import mutagen
from mutagen.flac import FLAC, Picture
from mutagen.id3 import APIC, ID3, POPM, TXXX, UFID, Frames, TextFrame
from mutagen.mp4 import MP4, MP4Cover, MP4FreeForm
from mutagen.oggopus import OggOpus
from mutagen.oggvorbis import OggVorbis
from PIL import Image
from sqlalchemy import delete, func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app import settings_service
from app.assistant.guard import refuse_if_assistant
from app.config import get_settings
from app.db import get_sessionmaker
from app.library import folders, grouping, winpath
from app.library.audio_hash import HashError, audio_hash, mp3_body_digest, packet_difference
from app.library.models import ChangeSet, LibraryRoot, TagChange, Track
from app.library.reader import (
    _ID3_FRAMES,
    ReadError,
    TrackInfo,
    _int,
    _key,
    read_embedded_art,
    read_file,
)
from app.transcode import convert
from app.transcode.convert import Target as ConvertTarget

Values = list[str] | None  # None removes the field

# Retry schedule for files locked by another program (seconds between attempts).
LOCK_RETRIES = (0.5, 1.0, 2.0, 4.0)
TEMP_PREFIX = ".krill-"  # hidden: the scanner skips dot files
_MP4_SUFFIXES = {".m4a", ".m4b", ".mp4"}

# Fields stored together in one ID3 frame / MP4 atom ("3/12").
_PAIRS = {
    "tracknumber": "tracktotal",
    "tracktotal": "tracknumber",
    "discnumber": "disctotal",
    "disctotal": "discnumber",
}

_ID3_TEXT = {
    "title": "TIT2",
    "artist": "TPE1",
    "albumartist": "TPE2",
    "album": "TALB",
    "composer": "TCOM",
    "genre": "TCON",
    "date": "TDRC",
    "originaldate": "TDOR",
    "grouping": "TIT1",
    "subtitle": "TIT3",
    "conductor": "TPE3",
    "remixer": "TPE4",
    "bpm": "TBPM",
    "compilation": "TCMP",
    "label": "TPUB",
    "isrc": "TSRC",
    "copyright": "TCOP",
    "encodedby": "TENC",
    "language": "TLAN",
    "initialkey": "TKEY",
    "mood": "TMOO",
    "albumsort": "TSOA",
    "artistsort": "TSOP",
    "albumartistsort": "TSO2",
    "titlesort": "TSOT",
    "composersort": "TSOC",
    "lyricist": "TEXT",
    "media": "TMED",
    "encoder": "TSSE",
    "originalartist": "TOPE",
}
# ID3v2.3 frames that reading turns into others: a custom tag of that name stays a custom one.
_V23_ONLY = {"TDAT", "TIME", "TRDA", "TSIZ"}
_MP4_ATOMS = {
    "title": "\xa9nam",
    "artist": "\xa9ART",
    "albumartist": "aART",
    "album": "\xa9alb",
    "composer": "\xa9wrt",
    "genre": "\xa9gen",
    "date": "\xa9day",
    "grouping": "\xa9grp",
    "comment": "\xa9cmt",
    "lyrics": "\xa9lyr",
    "copyright": "cprt",
    "albumsort": "soal",
    "artistsort": "soar",
    "albumartistsort": "soaa",
    "titlesort": "sonm",
    "composersort": "soco",
    "encoder": "\xa9too",
}
# Other MP4 text atoms, which the reader names by the atom itself, in lower case.
_MP4_TEXT = {
    a.lower(): a
    for a in (
        "apID",
        "catg",
        "desc",
        "keyw",
        "ldes",
        "ownr",
        "purd",
        "sosn",
        "tven",
        "tvnn",
        "tvsh",
    )
}
# Picard's names for MusicBrainz IDs in ID3 TXXX and MP4 freeform atoms.
_MB_NAMES = {
    "musicbrainz_albumid": "MusicBrainz Album Id",
    "musicbrainz_artistid": "MusicBrainz Artist Id",
    "musicbrainz_albumartistid": "MusicBrainz Album Artist Id",
    "musicbrainz_releasegroupid": "MusicBrainz Release Group Id",
    "musicbrainz_releasetrackid": "MusicBrainz Release Track Id",
}


# Spellings for custom fields Krill writes itself (ID3 TXXX, MP4 freeform). Personal
# metadata names follow PROJECT.md 6.3; provisional until checked against MusicBee files.
_CUSTOM_NAMES = _MB_NAMES | {
    "rating": "RATING",
    "loved": "LOVED",
    "play_count": "PLAY_COUNT",
    "skip_count": "SKIP_COUNT",
    "last_played": "LAST_PLAYED",
}
# ID3 POPM owners Krill knows, by the reader's key ("popm:<email>", normalised).
POPM_EMAILS = {_key(f"popm:{e}"): e for e in ("Windows Media Player 9 Series", "MusicBee")}


# Names the change log uses for what Krill did to a file. A tag of the same name could not be told
# apart from them in the log: undoing an edit of a "CONVERT" tag would trash the song.
LOG_NAMES = {
    "path", "sidecars", "art", "folder_image", "trash", "delete", "restore", "convert",
}  # fmt: skip


class WriteError(Exception):
    """A write that did not happen. The message is shown to the user; the file is untouched."""


class ReadOnlyMode(WriteError):
    pass


class FileInUse(WriteError):
    pass


class FileChanged(WriteError):
    pass


class VerifyFailed(WriteError):
    pass


READ_ONLY_MOUNT = (
    "The music folder is read-only for Krill (the operating system refused the write). "
    "In Docker, set MUSIC_MOUNT_MODE=rw in .env and run docker compose up -d; on an SMB or "
    "network share, also check that the share and its permissions allow writing."
)


def _os_failure(e: OSError, what: str = "Writing") -> WriteError:
    """The user-facing error for a failed file operation."""
    if e.errno == errno.EROFS:
        return ReadOnlyMode(READ_ONLY_MOUNT)
    return WriteError(f"{what} failed ({e.strerror or e}).")


def as_write_error(e: WriteError | OSError) -> WriteError:
    """For a job that carries on with its next file: a drive error reads like any other failure."""
    return e if isinstance(e, WriteError) else _os_failure(e, "Reaching the file")


@dataclass
class WriteResult:
    change_set: ChangeSet
    changed: dict[str, tuple[Values, Values]]  # field -> (old, new); only real changes


async def is_read_only(db: AsyncSession) -> bool:
    return bool(await settings_service.get(db, "library.read_only"))


async def track_path(db: AsyncSession, track: Track) -> Path:
    root = await db.get(LibraryRoot, track.library_root_id)
    if root is None:
        raise WriteError("This track's library folder was removed.")
    try:
        base = folders.resolve_inside(folders.music_root(), root.rel_path)
        return folders.resolve_inside(base, track.relative_path)
    except folders.UnsafePath as e:
        raise WriteError("The file is outside the library folder.") from e


# --- format-specific tag editing ---------------------------------------------------------


def _truthy(values: Values) -> bool:
    return bool(values) and values[0].strip().lower() in {"1", "true", "yes"}  # type: ignore[index]


def _split(values: Values) -> str | None:
    return values[0] if values else None


def _number_pair(
    changes: dict[str, Values], current: dict[str, list[str]], n_key: str, total_key: str
) -> tuple[str, str]:
    """Number and total for a combined "n/total" field, each changed or kept as it was."""
    old_n, _, old_total = (_split(current.get(n_key)) or "").partition("/")
    old_total = old_total or _split(current.get(total_key)) or ""
    n, total = old_n, old_total
    if n_key in changes:
        n, _, new_total = (_split(changes[n_key]) or "").partition("/")
        total = new_total or ("" if not n else total)  # "n/total" sets both
    if total_key in changes:
        total = _split(changes[total_key]) or ""
    return n.strip(), total.strip()


def fold_pairs(
    suffix: str, current: dict[str, list[str]], changes: dict[str, Values]
) -> dict[str, Values]:
    """Changes in the form the file reads back as. ID3 keeps number and total in one frame
    ("3/12"), which the reader reports as tracknumber, so a plan shows that combined value."""
    if suffix.lower() != ".mp3":
        return changes
    out = dict(changes)
    for n_key, t_key in (("tracknumber", "tracktotal"), ("discnumber", "disctotal")):
        if n_key in out or t_key in out:
            n, total = _number_pair(out, current, n_key, t_key)
            out.pop(t_key, None)
            out[n_key] = [f"{n}/{total}" if total else n] if n else None
    return out


def _id3_version(id3: ID3) -> int:
    """The ID3 version to save: each file keeps its own (2.3 or 2.4; none gets 2.3), except
    that a field holding several values needs 2.4. ID3v2.3 has no way to store them, and saving
    it joins every one with "/" ("Ambient; Electronic" would come back as "Ambient/Electronic")."""
    if id3.version[1] == 4 and len(id3):
        return 4
    multi = any(len(getattr(f, "text", None) or []) > 1 for f in id3.values())
    return 4 if multi else 3


def _text_frame(key: str) -> str | None:
    """The ID3 text frame the reader names by its own ID ("tlen" for TLEN), if `key` is one."""
    fid = key.upper()
    cls = Frames.get(fid)
    if cls is None or not issubclass(cls, TextFrame) or fid in {"TXXX", *_ID3_FRAMES, *_V23_ONLY}:
        return None
    return fid


def _apply_id3(id3: ID3, changes: dict[str, Values], current: dict[str, list[str]]) -> None:
    for frame, (n_key, t_key) in (
        ("TRCK", ("tracknumber", "tracktotal")),
        ("TPOS", ("discnumber", "disctotal")),
    ):
        if n_key in changes or t_key in changes:
            n, total = _number_pair(changes, current, n_key, t_key)
            id3.delall(frame)
            if n:
                id3.add(Frames[frame](encoding=3, text=[f"{n}/{total}" if total else n]))
    for key, values in changes.items():
        if key in _PAIRS:
            continue
        # Custom frames read as the same field ("TXXX:GENRE"): the field is replaced whole.
        custom = [f for f in id3.getall("TXXX") if _key(f.desc) == key]
        if key != "lyrics":  # its frame (USLT) is not read as a tag
            for f in custom:
                id3.delall(f.HashKey)
        if key == "musicbrainz_trackid":
            id3.delall("UFID:http://musicbrainz.org")
            if values:
                id3.add(UFID(owner="http://musicbrainz.org", data=values[0].encode()))
        elif key.startswith("popm:"):
            # Ratings: keep the owner's spelling and the play counter of an existing frame.
            frames = [f for f in id3.getall("POPM") if _key(f"popm:{f.email}") == key]
            email = frames[0].email if frames else POPM_EMAILS.get(key, key[5:])
            count = getattr(frames[0], "count", 0) if frames else 0
            for f in frames:
                id3.delall(f.HashKey)
            if values:
                id3.add(POPM(email=email, rating=int(values[0]), count=count))
        elif key == "comment":
            id3.delall("COMM")
            if values:
                id3.add(Frames["COMM"](encoding=3, lang="eng", desc="", text=values))
        elif key == "lyrics":
            id3.delall("USLT")
            if values:
                id3.add(Frames["USLT"](encoding=3, lang="eng", desc="", text="\n".join(values)))
        elif key in _ID3_TEXT:
            frame = _ID3_TEXT[key]
            id3.delall(frame)
            if values:
                id3.add(Frames[frame](encoding=3, text=values))
        else:
            frame = _text_frame(key)
            if frame:
                id3.delall(frame)
            if values and frame and not custom:
                id3.add(Frames[frame](encoding=3, text=values))
            elif values:
                # Custom field: reuse the existing TXXX description's spelling if there is one.
                desc = custom[0].desc if custom else _CUSTOM_NAMES.get(key, key)
                id3.add(TXXX(encoding=3, desc=desc, text=values))


def _apply_mp4(tags: Any, changes: dict[str, Values], current: dict[str, list[str]]) -> None:
    for atom, (n_key, t_key) in (
        ("trkn", ("tracknumber", "tracktotal")),
        ("disk", ("discnumber", "disctotal")),
    ):
        if n_key in changes or t_key in changes:
            n, total = _number_pair(changes, current, n_key, t_key)
            tags.pop(atom, None)
            if n:
                tags[atom] = [(int(n), int(total) if total else 0)]
    for key, values in changes.items():
        if key in _PAIRS:
            continue
        # Freeform atoms read as the same field ("----:com.apple.iTunes:GENRE") go too.
        existing = [a for a in tags if a.startswith("----:") and _key(a.split(":", 2)[2]) == key]
        for a in existing:
            del tags[a]
        if key == "compilation":
            tags.pop("cpil", None)
            if values:
                tags["cpil"] = _truthy(values)
        elif key == "bpm":
            tags.pop("tmpo", None)
            if values:
                tags["tmpo"] = [int(values[0])]
        elif key in _MP4_ATOMS:
            tags.pop(_MP4_ATOMS[key], None)
            if values:
                tags[_MP4_ATOMS[key]] = values
        else:
            atom = _MP4_TEXT.get(key)
            if atom:
                tags.pop(atom, None)
            if values and atom and not existing:
                tags[atom] = values
            elif values:
                name = f"----:com.apple.iTunes:{_CUSTOM_NAMES.get(key, key)}"
                tags[existing[0] if existing else name] = [MP4FreeForm(v.encode()) for v in values]


def _apply_vorbis(tags: Any, changes: dict[str, Values]) -> None:
    for key, values in changes.items():
        for existing in [k for k in tags.keys() if _key(k) == key]:  # noqa: SIM118 (iterating yields pairs)
            del tags[existing]
        if values:
            tags[key.upper()] = values


def _write_tags(path: Path, changes: dict[str, Values], current: dict[str, list[str]]) -> None:
    audio = mutagen.File(path)  # type: ignore[attr-defined]
    if isinstance(audio, MP4):
        if audio.tags is None:
            audio.add_tags()
        _apply_mp4(audio.tags, changes, current)
        audio.save()
    elif isinstance(audio, FLAC | OggVorbis | OggOpus):
        if audio.tags is None:
            audio.add_tags()
        _apply_vorbis(audio.tags, changes)
        audio.save()
    elif audio is not None and (audio.tags is None or isinstance(audio.tags, ID3)):
        if path.suffix.lower() != ".mp3":
            raise WriteError(f"Krill cannot write tags to {path.suffix} files yet.")
        if audio.tags is None:
            audio.add_tags()
        id3: ID3 = audio.tags  # type: ignore[assignment]
        was = _id3_version(id3)
        _apply_id3(id3, changes, current)
        audio.save(v2_version=max(was, _id3_version(id3)))
    else:
        raise WriteError(f"Krill cannot write tags to {path.suffix} files yet.")


# --- verification ------------------------------------------------------------------------


def _expected(
    current: dict[str, list[str]], changes: dict[str, Values], suffix: str
) -> dict[str, list[str]]:
    """The tags the reader should see after the write (track/disc numbers checked apart)."""
    want = {k: v for k, v in current.items() if k not in _PAIRS}
    for key, values in changes.items():
        if key in _PAIRS:
            continue
        if values:
            want[key] = list(values)
        else:
            want.pop(key, None)
    # MP4 stores compilation as a flag, which the reader reports as "1" or nothing.
    if suffix in _MP4_SUFFIXES and "compilation" in changes:
        want.pop("compilation", None)
        if _truthy(changes["compilation"]):
            want["compilation"] = ["1"]
    return want


def _numbers(info: TrackInfo) -> tuple[Any, ...]:
    return info.track_no, info.track_total, info.disc_no, info.disc_total


def _shown(values: list[str] | None) -> str:
    return "; ".join(repr(v[:60]) for v in values) if values else "(empty)"


def _verify(before: TrackInfo, after: TrackInfo, changes: dict[str, Values], suffix: str) -> None:
    want = _expected(before.tags, changes, suffix)
    got = {k: v for k, v in after.tags.items() if k not in _PAIRS}

    def same(k: str) -> bool:
        a, b = got.get(k), want.get(k)
        # A field left alone may come back from its frames in another order: same values.
        if k not in changes and a and b:
            return sorted(a) == sorted(b)
        return a == b

    diff = sorted(k for k in set(got) | set(want) if not same(k))
    if diff:
        k = diff[0]
        raise VerifyFailed(
            f"The written tags did not read back as intended ({', '.join(diff)}): "
            f"{k} should be {_shown(want.get(k))} but read back as {_shown(got.get(k))}."
        )
    expect = list(_numbers(before))
    for i, key in enumerate(("tracknumber", "tracktotal", "discnumber", "disctotal")):
        if key in changes:
            v = _split(changes[key])
            n, _, total = (v or "").partition("/")
            expect[i] = _int(n)  # as the reader does: "A1" is no number
            if i % 2 == 0 and _PAIRS[key] not in changes:
                if total:  # "n/total" sets both
                    expect[i + 1] = _int(total)
                elif not n and suffix in _MP4_SUFFIXES | {".mp3"}:
                    expect[i + 1] = None  # one frame holds both, so clearing drops the total
    if list(_numbers(after)) != expect:
        raise VerifyFailed("Track or disc numbers did not read back as intended.")
    if after.has_embedded_art != before.has_embedded_art:
        raise VerifyFailed("Cover art changed unexpectedly.")


# --- the write -----------------------------------------------------------------------------


def _with_retry(action: Callable[[], object]) -> None:
    """Run a file operation, retrying while Windows reports the file locked by another program."""
    for delay in (*LOCK_RETRIES, None):
        try:
            action()
            return
        except OSError as e:
            if e.errno == errno.EROFS:
                raise ReadOnlyMode(READ_ONLY_MOUNT) from e
            if not isinstance(e, PermissionError):
                raise
            if delay is None:
                raise FileInUse(
                    "The file is in use by another program (for example a player or MusicBee). "
                    "Close it and try again."
                ) from e
            time.sleep(delay)


def normalise_changes(changes: dict[str, Values]) -> dict[str, Values]:
    """Common, lower-case field names; empty strings dropped; [] means remove."""
    out: dict[str, Values] = {}
    for raw, values in changes.items():
        key = _key(raw)
        clean = [v for v in values if v.strip()] if values is not None else None
        out[key] = clean or None
    if bad := sorted(LOG_NAMES & out.keys()):
        raise WriteError(f"Krill cannot edit a tag called {bad[0].upper()}.")
    return out


async def _prepare(db: AsyncSession, track: Track) -> Path:
    """Refuse in read-only mode, lock the track, and check its file is as the last scan saw it."""
    refuse_if_assistant()
    if await is_read_only(db):
        raise ReadOnlyMode(
            "Krill is in read-only mode, so it does not change files. "
            "Turn read-only mode off in Settings to edit tags."
        )
    # One writer per track at a time, across workers.
    await db.execute(text("SELECT pg_advisory_xact_lock(7000, :id)"), {"id": track.id})
    await db.refresh(track)
    if track.status == "trashed":
        raise FileChanged(
            "The file was deleted. If it is still in Krill's trash, undo its deletion first."
        )
    path = await track_path(db, track)
    try:
        st = path.stat()
    except FileNotFoundError as e:
        raise FileChanged("The file is gone. Run a scan to update the library.") from e
    except OSError as e:
        raise _os_failure(e, "Reading") from e
    if (st.st_size, st.st_mtime) != (track.file_size, track.mtime):
        raise FileChanged(
            "The file changed outside Krill since the last scan. Run a scan, then try again."
        )
    return path


async def _read(path: Path) -> TrackInfo:
    try:
        return await asyncio.to_thread(read_file, path)
    except ReadError as e:
        raise WriteError(f"Krill could not read the file ({e}).") from e


async def _safe_replace(
    path: Path,
    edit: Callable[[Path], None],
    verify: Callable[[Path, TrackInfo], None],
    log: Callable[[TrackInfo, os.stat_result], AbstractAsyncContextManager[int]],
    known_hash: str | None = None,
) -> tuple[TrackInfo, str, int]:
    """Edit a temp copy, verify it and its audio, then atomically replace the original.

    `known_hash` is the original's audio hash when Krill already has it for this exact file
    (same size and mtime), which saves reading the whole file once more.
    `log` gives the `_logged` entry for the copy's tags and size, open while the file is replaced.
    Returns the copy's tags as read back, its audio hash and the change set's id. The temp file is
    always removed.
    """
    tmp = path.with_name(f"{TEMP_PREFIX}{uuid.uuid4().hex[:12]}{path.suffix}")
    try:
        try:
            await asyncio.to_thread(_with_retry, lambda: shutil.copyfile(path, tmp))
            await asyncio.to_thread(edit, tmp)
            after = await asyncio.to_thread(read_file, tmp)
        except OSError as e:
            raise _os_failure(e) from e
        except (ReadError, ValueError, mutagen.MutagenError) as e:  # type: ignore[attr-defined]
            raise WriteError(f"Writing failed ({e}).") from e
        await asyncio.to_thread(verify, tmp, after)
        try:
            if known_hash:
                original_hash, new_hash = known_hash, await audio_hash(tmp)
            else:
                original_hash, new_hash = await asyncio.gather(audio_hash(path), audio_hash(tmp))
        except HashError as e:
            raise VerifyFailed(f"Could not check the audio ({e}).") from e
        if original_hash != new_hash and not await _same_mp3_body(path, tmp):
            try:
                why = await packet_difference(path, tmp)
            except HashError as e:
                why = str(e)
            raise VerifyFailed(f"The audio would have changed, so nothing was written ({why}).")
        try:
            async with log(after, tmp.stat()) as cs_id:
                await asyncio.to_thread(_with_retry, lambda: os.replace(tmp, path))
        except OSError as e:
            raise _os_failure(e) from e
    finally:
        with contextlib.suppress(OSError):
            tmp.unlink()
    return after, new_hash, cs_id


async def _same_mp3_body(original: Path, copy: Path) -> bool:
    """Whether every byte outside the tags is unchanged, for MP3s whose packet hash counts
    tag bytes as audio (see `mp3_body_digest`)."""
    if original.suffix.lower() != ".mp3":
        return False
    a, b = await asyncio.gather(
        asyncio.to_thread(mp3_body_digest, original), asyncio.to_thread(mp3_body_digest, copy)
    )
    return a == b


def _known_hash(track: Track) -> str | None:
    """The stored audio hash, if it was taken of the file as it is now (`_prepare` has checked
    the file's size and mtime against the track)."""
    if track.audio_hash and track.hash_mtime is not None and track.hash_mtime == track.mtime:
        return track.audio_hash
    return None


def _record(
    track: Track, path: Path, after: TrackInfo | None, new_hash: str | None
) -> os.stat_result:
    """Store the file as Krill left it, so the scanner skips Krill's own writes."""
    st = path.stat()
    if after is not None:
        for field, value in vars(after).items():
            if field != "format" and hasattr(track, field):
                setattr(track, field, value)
    track.file_size, track.mtime = st.st_size, st.st_mtime
    if new_hash is not None:
        track.audio_hash, track.hash_mtime = new_hash, st.st_mtime
    track.scanned_at = func.now()
    return st


async def _log(
    db: AsyncSession,
    track: Track,
    st: os.stat_result,
    rows: list[TagChange],
    *,
    source: str,
    user_id: int | None,
    job_id: int | None,
) -> ChangeSet:
    cs = ChangeSet(
        track_id=track.id,
        user_id=user_id,
        job_id=job_id,
        source=source,
        size_after=st.st_size,
        mtime_after=st.st_mtime,
    )
    db.add(cs)
    await db.flush()
    for row in rows:
        row.change_set_id = cs.id
        db.add(row)
    await db.flush()
    return cs


@contextlib.asynccontextmanager
async def _logged(
    track: Track,
    st: os.stat_result,
    rows: list[TagChange],
    *,
    source: str,
    user_id: int | None,
    job_id: int | None,
) -> AsyncIterator[int]:
    """The change set for the file change made inside this block. It is committed first, on its own
    connection: a crash, or a database error later on, never leaves a changed file without its old
    values. When the change itself fails, the change set goes again. `st` is the file as it will
    be. The caller then takes it into its own session with `_adopt`."""
    async with get_sessionmaker()() as own:
        cs = ChangeSet(
            track_id=track.id,
            user_id=user_id,
            job_id=job_id,
            source=source,
            size_after=st.st_size,
            mtime_after=st.st_mtime,
        )
        own.add(cs)
        await own.flush()
        cs_id = cs.id
        for row in rows:
            row.change_set_id = cs_id
            own.add(row)
        await own.commit()
    try:
        yield cs_id
    except Exception:
        async with get_sessionmaker()() as own:
            await own.execute(delete(ChangeSet).where(ChangeSet.id == cs_id))
            await own.commit()
        raise


async def _adopt(db: AsyncSession, cs_id: int, st: os.stat_result) -> ChangeSet:
    """The change set `_logged` wrote, with the file's size and time as they turned out."""
    cs = await db.get(ChangeSet, cs_id)
    assert cs is not None
    cs.size_after, cs.mtime_after = st.st_size, st.st_mtime
    await db.flush()
    return cs


async def write_tags(
    db: AsyncSession,
    track: Track,
    changes: dict[str, Values],
    *,
    source: str,
    user_id: int | None = None,
    job_id: int | None = None,
    expect: dict[str, Values] | None = None,
    regroup: bool = True,
) -> WriteResult:
    """Write tag changes to one track's file through the safe write path, and log them.

    `expect` (used by undo and change plans) lists values the file must still hold, else
    FileChanged. With `regroup` off the caller regroups the track's album later (a plan does it
    once for all its tracks). The caller commits. Raises WriteError (or a subclass) with a
    user-facing message.
    """
    changes = normalise_changes(changes)
    if not changes:
        raise WriteError("Nothing to change.")
    path = await _prepare(db, track)
    before = await _read(path)
    if expect and any(before.tags.get(_key(k)) != (v or None) for k, v in expect.items()):
        raise FileChanged("The file changed since this edit was planned, so it was left alone.")
    real = {k: (before.tags.get(k)) for k in changes}
    if all((real[k] or None) == changes[k] for k in changes):
        raise WriteError("The file already has these values.")
    suffix = path.suffix.lower()
    # A number and its total can share one frame, so an edit of one can change the other.
    keys = list(dict.fromkeys([*changes, *(_PAIRS[k] for k in changes if k in _PAIRS)]))
    changed: dict[str, tuple[Values, Values]] = {}

    def log(after: TrackInfo, st: os.stat_result) -> AbstractAsyncContextManager[int]:
        for k in keys:
            if (old := before.tags.get(k)) != (new := after.tags.get(k)):
                changed[k] = (old, new)
        rows = [TagChange(field=f, old_value=o, new_value=n) for f, (o, n) in changed.items()]
        return _logged(track, st, rows, source=source, user_id=user_id, job_id=job_id)

    after, new_hash, cs_id = await _safe_replace(
        path,
        lambda tmp: _write_tags(tmp, changes, before.tags),
        lambda _tmp, after: _verify(before, after, changes, suffix),
        log,
        _known_hash(track),
    )

    # The original is replaced: record the file as Krill left it.
    cs = await _adopt(db, cs_id, _record(track, path, after, new_hash))
    if regroup:
        await grouping.regroup(db, [track.id])
    return WriteResult(change_set=cs, changed=changed)


async def changes_of(db: AsyncSession, change_set_id: int) -> list[TagChange]:
    return list(
        (
            await db.execute(select(TagChange).where(TagChange.change_set_id == change_set_id))
        ).scalars()
    )


# --- cover art (T4.5) --------------------------------------------------------------------------


def art_digest(data: bytes | None) -> str | None:
    return None if data is None else "sha256:" + hashlib.sha256(data).hexdigest()


def _front(types: list[int]) -> int | None:
    """Index of the picture Krill treats as the cover: the first front cover, else the first."""
    if not types:
        return None
    return types.index(3) if 3 in types else 0


def _picture(data: bytes, mime: str, like: Picture | None) -> Picture:
    pic = Picture()
    pic.type, pic.mime, pic.data = 3, mime, data
    pic.desc = like.desc if like is not None else ""
    with Image.open(io.BytesIO(data)) as im:
        pic.width, pic.height = im.size
        pic.depth = 24 if im.mode in {"RGB", "YCbCr"} else 32
    return pic


def _write_art(path: Path, data: bytes | None, mime: str) -> None:
    """Replace (or with None remove) the cover picture, keeping every other picture."""
    audio = mutagen.File(path)  # type: ignore[attr-defined]
    if isinstance(audio, FLAC):
        pics = list(audio.pictures)
        i = _front([p.type for p in pics])
        if data is not None:
            new = _picture(data, mime, pics[i] if i is not None else None)
            pics = [new, *pics] if i is None else [*pics[:i], new, *pics[i + 1 :]]
        elif i is not None:
            del pics[i]
        audio.clear_pictures()
        for p in pics:
            audio.add_picture(p)
        audio.save()
    elif isinstance(audio, MP4):
        if audio.tags is None:
            audio.add_tags()
        covers = list(audio.tags.get("covr", []))  # type: ignore[union-attr]
        fmt = MP4Cover.FORMAT_PNG if mime == "image/png" else MP4Cover.FORMAT_JPEG
        if data is not None:
            covers[:1] = [MP4Cover(data, imageformat=fmt)]
        else:
            covers = covers[1:]
        audio.tags.pop("covr", None)  # type: ignore[union-attr]
        if covers:
            audio.tags["covr"] = covers  # type: ignore[index]
        audio.save()
    elif isinstance(audio, OggVorbis | OggOpus):
        if audio.tags is None:
            audio.add_tags()
        vc: Any = audio.tags
        blocks = [Picture(base64.b64decode(b)) for b in vc.get("metadata_block_picture", [])]
        i = _front([p.type for p in blocks])
        if data is not None:
            new = _picture(data, mime, blocks[i] if i is not None else None)
            blocks = [new, *blocks] if i is None else [*blocks[:i], new, *blocks[i + 1 :]]
        elif i is not None:
            del blocks[i]
        for k in [k for k in vc.keys() if _key(k) == "metadata_block_picture"]:  # noqa: SIM118
            del vc[k]
        if blocks:
            vc["METADATA_BLOCK_PICTURE"] = [base64.b64encode(p.write()).decode() for p in blocks]
        audio.save()
    elif path.suffix.lower() == ".mp3" and audio is not None:
        if audio.tags is None:
            audio.add_tags()
        id3: ID3 = audio.tags  # type: ignore[assignment]
        version = _id3_version(id3)
        frames = id3.getall("APIC")
        i = _front([f.type for f in frames])
        desc = frames[i].desc if i is not None else ""
        if i is not None:
            # Frames are keyed by description: drop the cover, then re-add the others.
            id3.delall("APIC")
            for j, f in enumerate(frames):
                if j != i:
                    id3.add(f)
        if data is not None:
            id3.add(APIC(encoding=3, mime=mime, type=3, desc=desc, data=data))
        audio.save(v2_version=version)
    else:
        raise WriteError(f"Krill cannot write cover art to {path.suffix} files yet.")


async def write_art(
    db: AsyncSession,
    track: Track,
    data: bytes | None,
    mime: str = "image/jpeg",
    *,
    source: str,
    user_id: int | None = None,
    job_id: int | None = None,
    expect: str | bool | None = False,
    regroup: bool = True,
) -> WriteResult:
    """Embed (or with None remove) a track's cover through the safe write path, and log it.

    The old cover is kept in the change log for undo. `expect` is the digest of the cover the
    file must still hold (None: no cover); False skips the check.
    """
    path = await _prepare(db, track)
    before = await _read(path)
    old = await asyncio.to_thread(read_embedded_art, path)
    if expect is not False and art_digest(old) != expect:
        raise FileChanged("The cover changed since this edit was planned, so it was left alone.")
    if old == data:
        raise WriteError("The file already has this cover.")

    def verify(tmp: Path, after: TrackInfo) -> None:
        if after.tags != before.tags or _numbers(after) != _numbers(before):
            raise VerifyFailed("Tags changed unexpectedly while writing the cover.")
        now = read_embedded_art(tmp)
        if (data is not None and now != data) or (data is None and now == old):
            raise VerifyFailed("The cover did not read back as intended.")

    row = TagChange(
        field="art",
        old_value=[art_digest(old)] if old else None,  # type: ignore[list-item]
        new_value=[art_digest(data)] if data else None,  # type: ignore[list-item]
        old_art=old,
    )
    after, new_hash, cs_id = await _safe_replace(
        path,
        lambda tmp: _write_art(tmp, data, mime),
        verify,
        lambda _after, st: _logged(track, st, [row], source=source, user_id=user_id, job_id=job_id),
        _known_hash(track),
    )
    cs = await _adopt(db, cs_id, _record(track, path, after, new_hash))
    if regroup:
        await grouping.regroup(db, [track.id])
    return WriteResult(change_set=cs, changed={"art": (row.old_value, row.new_value)})


async def save_folder_image(
    db: AsyncSession,
    track: Track,
    name: str,
    data: bytes | None,
    *,
    source: str,
    user_id: int | None = None,
    job_id: int | None = None,
    expect: str | bool | None = False,
) -> ChangeSet:
    """Write (or with None delete) an image such as cover.jpg in a track's folder. Logged on
    that track with the old image kept for undo. Only names without folders are allowed."""
    if not name or name != Path(name).name or name.startswith(".") or not winpath.valid_name(name):
        raise WriteError("That is not a valid image file name.")
    if Path(name).suffix.lower() not in {".jpg", ".jpeg", ".png"}:
        raise WriteError("Folder images must be .jpg or .png files.")
    path = await _prepare(db, track)
    target = path.parent / name
    old = target.read_bytes() if target.is_file() else None
    if expect is not False and art_digest(old) != expect:
        raise FileChanged("The folder image changed since this edit was planned.")
    if old == data:
        raise WriteError("The folder already has this image.")
    row = TagChange(
        field="folder_image",
        old_value=[name, art_digest(old)] if old else None,  # type: ignore[list-item]
        new_value=[name, art_digest(data)] if data else None,  # type: ignore[list-item]
        old_art=old,
    )
    st = path.stat()
    logged = _logged(track, st, [row], source=source, user_id=user_id, job_id=job_id)
    if data is None:
        try:
            async with logged as cs_id:
                await asyncio.to_thread(_with_retry, target.unlink)
        except OSError as e:
            raise _os_failure(e, "Deleting") from e
    else:
        tmp = target.with_name(f"{TEMP_PREFIX}{uuid.uuid4().hex[:12]}{target.suffix}")
        try:
            await asyncio.to_thread(tmp.write_bytes, data)
            if await asyncio.to_thread(tmp.read_bytes) != data:
                raise VerifyFailed("The image did not read back as intended.")
            async with logged as cs_id:
                await asyncio.to_thread(_with_retry, lambda: os.replace(tmp, target))
        except OSError as e:
            raise _os_failure(e) from e
        finally:
            with contextlib.suppress(OSError):
                tmp.unlink()
    cs = await _adopt(db, cs_id, st)
    await grouping.regroup(db, [track.id])
    return cs


# --- moves (T4.4) ------------------------------------------------------------------------------


def existing_case(base: Path, rel: str) -> str:
    """`rel` with each existing folder spelled as it already is on disk (case-insensitive
    drives would otherwise store a spelling that differs from the real folder's)."""
    parts = rel.split("/")
    out: list[str] = []
    here = base
    for part in parts[:-1]:
        try:
            names = {n.casefold(): n for n in os.listdir(here)}
        except OSError:
            names = {}
        part = names.get(part.casefold(), part)
        out.append(part)
        here = here / part
    return "/".join([*out, parts[-1]])


def _rename(src: Path, dest: Path) -> None:
    """Move without ever replacing an existing file; case-only renames go through a temp name."""
    if src.parent == dest.parent and src.name.casefold() == dest.name.casefold():
        tmp = src.with_name(f"{TEMP_PREFIX}mv-{uuid.uuid4().hex[:12]}{src.suffix}")
        _with_retry(lambda: os.rename(src, tmp))
        try:
            _with_retry(lambda: os.rename(tmp, dest))
        except BaseException:
            # Never left under the hidden name, which scans skip.
            _with_retry(lambda: os.rename(tmp, src))
            raise
        return
    if dest.exists():
        raise WriteError(f"A file already exists at {dest.name}.")
    _with_retry(lambda: os.rename(src, dest))


async def move_track(
    db: AsyncSession,
    track: Track,
    new_rel: str,
    *,
    source: str,
    sidecars: list[list[str]] | None = None,
    user_id: int | None = None,
    job_id: int | None = None,
    expect_rel: str | None = None,
    regroup: bool = True,
) -> WriteResult:
    """Rename or move a track's file (and its sidecars) inside its library folder, and log it.

    Never replaces an existing file. Sidecars are [old, new] relative paths; ones that are gone
    are skipped, and a sidecar that cannot move is left where it is.
    """
    path = await _prepare(db, track)
    if expect_rel is not None and track.relative_path != expect_rel:
        raise FileChanged("The file moved since this change was planned, so it was left alone.")
    root = await db.get(LibraryRoot, track.library_root_id)
    assert root is not None  # track_path checked it
    base = folders.resolve_inside(folders.music_root(), root.rel_path)
    try:
        new_rel = folders.normalise_rel(new_rel)
    except folders.UnsafePath as e:
        raise WriteError("The new path leaves the library folder.") from e
    if problem := winpath.problem(new_rel):
        raise WriteError(f"The new path is not valid on Windows ({problem}).")
    new_rel = existing_case(base, new_rel)
    old_rel = track.relative_path
    if new_rel == old_rel:
        raise WriteError("The file is already there.")
    case_only = new_rel.casefold() == old_rel.casefold()
    taken = await db.scalar(
        select(Track.id).where(
            Track.library_root_id == track.library_root_id,
            func.lower(Track.relative_path) == new_rel.lower(),
            Track.id != track.id,
        )
    )
    if taken is not None:
        raise WriteError("Another track already uses that path.")
    # Resolve the folder only: resolving the file would return an existing file's own spelling
    # on case-insensitive drives and turn a case-only rename into a no-op.
    folder_rel, _, name = new_rel.rpartition("/")
    dest = folders.resolve_inside(base, folder_rel) / name
    if dest.exists() and not case_only:
        raise WriteError(f"A file already exists at {new_rel}.")
    row = TagChange(field="path", old_value=[old_rel], new_value=[new_rel])
    try:
        await asyncio.to_thread(dest.parent.mkdir, parents=True, exist_ok=True)
        async with _logged(
            track, path.stat(), [row], source=source, user_id=user_id, job_id=job_id
        ) as cs_id:
            await asyncio.to_thread(_rename, path, dest)
    except OSError as e:
        raise _os_failure(e, "Moving") from e

    moved: list[list[str]] = []
    for old_side, new_side in sidecars or []:
        try:
            src = folders.resolve_inside(base, old_side)
            side_folder, _, side_name = existing_case(base, new_side).rpartition("/")
            dst = folders.resolve_inside(base, side_folder) / side_name
            if not src.is_file() or winpath.problem(new_side):
                continue
            await asyncio.to_thread(dst.parent.mkdir, parents=True, exist_ok=True)
            await asyncio.to_thread(_rename, src, dst)
            moved.append([old_side, dst.relative_to(base).as_posix()])
        except (OSError, WriteError, folders.UnsafePath):
            continue  # shortcut: a sidecar that cannot move stays put; not reported per file yet

    track.relative_path = new_rel
    track.folder = new_rel.rpartition("/")[0]
    cs = await _adopt(db, cs_id, _record(track, dest, None, None))
    if moved:
        db.add(
            TagChange(
                change_set_id=cs.id,
                field="sidecars",
                old_value=[m[0] for m in moved],
                new_value=[m[1] for m in moved],
            )
        )
        await db.flush()
    if regroup:
        await grouping.regroup(db, [track.id])
    return WriteResult(change_set=cs, changed={"path": ([old_rel], [new_rel])})


# --- conversion and the trash -----------------------------------------------------------------


def trash_dir() -> Path:
    """Where deleted files wait, in Krill's data folder. Krill deletes from it only when the user
    empties it (`empty_trash`)."""
    return get_settings().data_dir / "trash"


def trash_usage() -> tuple[int, int]:
    """(files, bytes) in Krill's trash folder."""
    files = size = 0
    for dirpath, _dirs, names in os.walk(trash_dir()):
        for name in names:
            with contextlib.suppress(OSError):
                size += (Path(dirpath) / name).stat().st_size
                files += 1
    return files, size


def empty_trash() -> tuple[int, int]:
    """Delete everything in Krill's trash folder for good. Returns what was removed (files, bytes).
    Undo of the deletes that put files there stops working: it reports the file is gone."""
    files, size = trash_usage()
    base = trash_dir()
    if base.is_dir():
        for child in base.iterdir():
            if child.is_dir() and not child.is_symlink():
                shutil.rmtree(child, ignore_errors=True)
            else:
                with contextlib.suppress(OSError):
                    child.unlink()
    return files, size


def in_trash(trashed_rel: str) -> bool:
    """Whether a deleted file still waits in Krill's trash, so undo can put it back."""
    try:
        return folders.resolve_inside(trash_dir() / "files", trashed_rel).is_file()
    except folders.UnsafePath:
        return False


def restore_leftovers(name: str, roots: list[str]) -> int:
    """Put back the covers, logs and other files a plan's folder clean-up moved to the trash folder
    `name` (laid out like the music folder), into the library folders `roots` only. A file whose
    place is taken stays in the trash. Returns how many went back."""
    base, back = trash_dir() / name, 0
    for dirpath, _dirs, names in os.walk(base, topdown=False):
        for n in names:
            src = Path(dirpath) / n
            rel = src.relative_to(base).as_posix()
            if src.is_symlink() or not any(not r or rel.startswith(f"{r}/") for r in roots):
                continue
            with contextlib.suppress(OSError, WriteError, folders.UnsafePath):
                _move_file(src, folders.resolve_inside(folders.music_root(), rel))
                back += 1
        with contextlib.suppress(OSError):
            Path(dirpath).rmdir()  # only when empty
    return back


def _move_file(src: Path, dest: Path) -> None:
    """Move a file without ever replacing one. Across drives (music folder to data folder) it is
    copied under a hidden temp name, checked by size, renamed into place, and only then is the
    original removed."""
    if dest.exists():
        raise WriteError(f"A file already exists at {dest.name}.")
    dest.parent.mkdir(parents=True, exist_ok=True)
    try:
        _with_retry(lambda: os.rename(src, dest))
        return
    except OSError as e:
        if e.errno != errno.EXDEV:
            raise
    tmp = dest.with_name(f"{TEMP_PREFIX}{uuid.uuid4().hex[:12]}{dest.suffix}")
    try:
        shutil.copy2(src, tmp)
        if tmp.stat().st_size != src.stat().st_size:
            raise VerifyFailed("The copy did not match the original, so nothing was moved.")
        _with_retry(lambda: os.rename(tmp, dest))
    finally:
        with contextlib.suppress(OSError):
            tmp.unlink()
    try:
        _with_retry(src.unlink)
    except BaseException:
        dest.unlink(missing_ok=True)
        raise


def trash_leftovers(children: list[Path], dest: Path) -> list[str]:
    """Move a folder's leftover files and sub-folders into the trash folder `dest`, laid out the
    same. Returns the names of the children that are gone from the folder."""
    out: list[str] = []
    for child in children:
        folder = child.is_dir() and not child.is_symlink()
        files = [p for p in child.rglob("*") if not p.is_dir()] if folder else [child]
        for f in files:
            _move_file(f, dest / f.relative_to(child.parent))
        if folder:
            for dirpath, _dirs, _names in os.walk(child, topdown=False):
                Path(dirpath).rmdir()
        out.append(child.name)
    return out


async def _root_base(db: AsyncSession, root_id: int) -> Path:
    root = await db.get(LibraryRoot, root_id)
    if root is None:
        raise WriteError("This track's library folder was removed.")
    return folders.resolve_inside(folders.music_root(), root.rel_path)


async def trash_track(
    db: AsyncSession,
    track: Track,
    *,
    source: str,
    user_id: int | None = None,
    job_id: int | None = None,
    permanent: bool = False,
) -> WriteResult:
    """Delete a track's file by moving it into Krill's trash folder, and log it for undo.

    The track stays in the database as "trashed", so undo can put the file back. With `permanent`
    (the owner chose to bypass the trash, decision 139) the file is deleted for good and logged as
    "delete", which undo refuses.
    """
    path = await _prepare(db, track)
    rel = f"{uuid.uuid4().hex[:12]}/{path.name}"
    if permanent:
        row = TagChange(field="delete", old_value=[track.relative_path], new_value=None)
    else:
        row = TagChange(field="trash", old_value=[track.relative_path], new_value=[rel])
    try:
        st = path.stat()
        async with _logged(
            track, st, [row], source=source, user_id=user_id, job_id=job_id
        ) as cs_id:
            if permanent:
                await asyncio.to_thread(_with_retry, path.unlink)
            else:
                await asyncio.to_thread(_move_file, path, trash_dir() / "files" / rel)
    except OSError as e:
        raise _os_failure(e, "Deleting") from e
    album_id = track.album_id
    track.status, track.missing_since = "trashed", func.now()
    cs = await _adopt(db, cs_id, st)
    if album_id:
        await grouping.refresh_albums(db, {album_id})
    await grouping.prune_orphans(db)
    return WriteResult(change_set=cs, changed={row.field: (row.old_value, row.new_value)})


async def restore_track(
    db: AsyncSession,
    track: Track,
    trashed_rel: str,
    *,
    source: str,
    user_id: int | None = None,
    job_id: int | None = None,
) -> WriteResult:
    """Put a trashed track's file back where it was (undo of `trash_track`)."""
    refuse_if_assistant()
    if await is_read_only(db):
        raise ReadOnlyMode("Krill is in read-only mode, so it does not change files.")
    await db.execute(text("SELECT pg_advisory_xact_lock(7000, :id)"), {"id": track.id})
    await db.refresh(track)
    # "missing": the file went to the trash, but a crash came before the track was marked.
    if track.status not in ("trashed", "missing"):
        raise FileChanged("The track is not in the trash any more.")
    try:
        src = folders.resolve_inside(trash_dir() / "files", trashed_rel)
    except folders.UnsafePath as e:
        raise WriteError("The trashed file's path is not valid.") from e
    if not src.is_file():
        raise FileChanged("The file is no longer in Krill's trash folder.")
    dest = await track_path(db, track)
    taken = await db.scalar(
        select(Track.id).where(
            Track.library_root_id == track.library_root_id,
            func.lower(Track.relative_path) == track.relative_path.lower(),
            Track.status == "present",
            Track.id != track.id,
        )
    )
    if taken is not None or dest.exists():
        raise WriteError(f"A file already exists at {track.relative_path}.")
    row = TagChange(field="restore", old_value=[trashed_rel], new_value=[track.relative_path])
    try:
        async with _logged(
            track, src.stat(), [row], source=source, user_id=user_id, job_id=job_id
        ) as cs_id:
            await asyncio.to_thread(_move_file, src, dest)
    except OSError as e:
        raise _os_failure(e, "Restoring") from e
    with contextlib.suppress(OSError):
        src.parent.rmdir()
    track.status, track.missing_since = "present", None
    cs = await _adopt(db, cs_id, _record(track, dest, None, None))
    await grouping.regroup(db, [track.id])
    return WriteResult(change_set=cs, changed={"restore": (row.old_value, row.new_value)})


_CHECKED = ("title", "artist", "album", "albumartist", "date", "genre")


def _check_converted(before: TrackInfo, after: TrackInfo, had_art: bool) -> None:
    if before.duration and (after.duration is None or abs(after.duration - before.duration) > 1.5):
        raise VerifyFailed("The converted file's length does not match the original.")
    diff = [k for k in _CHECKED if before.tags.get(k) and after.tags.get(k) != before.tags.get(k)]
    if diff:
        raise VerifyFailed(f"Tags did not carry over ({', '.join(diff)}).")
    if _numbers(after) != _numbers(before):
        raise VerifyFailed("Track or disc numbers did not carry over.")
    if had_art and not after.has_embedded_art:
        raise VerifyFailed("The cover did not carry over.")


def _image_mime(data: bytes) -> str:
    with Image.open(io.BytesIO(data)) as im:
        return "image/png" if im.format == "PNG" else "image/jpeg"


async def convert_track(
    db: AsyncSession,
    track: Track,
    target: ConvertTarget,
    dest_rel: str,
    *,
    source: str,
    user_id: int | None = None,
    job_id: int | None = None,
) -> tuple[Track, WriteResult]:
    """Write a converted copy of a track's file at `dest_rel` (in the same library folder), with
    its tags and cover, and add it to the library. The original is left as it is.

    ffmpeg encodes into a hidden temp file next to the destination; Krill then writes the tags
    and cover with its own tag writer, reads the copy back to check them and the length, and
    renames it into place, never over an existing file. Undo moves the new file to the trash.
    """
    from app.library import jobs as scan  # scan imports this module
    from app.library import personal

    path = await _prepare(db, track)
    base = await _root_base(db, track.library_root_id)
    try:
        dest_rel = folders.normalise_rel(dest_rel)
    except folders.UnsafePath as e:
        raise WriteError("The new path leaves the library folder.") from e
    if problem := winpath.problem(dest_rel):
        raise WriteError(f"The new path is not valid on Windows ({problem}).")
    dest_rel = existing_case(base, dest_rel)
    folder_rel, _, name = dest_rel.rpartition("/")
    dest = folders.resolve_inside(base, folder_rel) / name
    taken = await db.scalar(
        select(Track.id).where(
            Track.library_root_id == track.library_root_id,
            func.lower(Track.relative_path) == dest_rel.lower(),
            # A trashed or missing track's row is reused by the upsert below.
            Track.status == "present",
        )
    )
    if taken is not None or dest.exists():
        raise WriteError(f"The file already exists at {dest_rel}.")
    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg is None:
        raise WriteError("ffmpeg is not installed on the server.")
    before = await _read(path)
    art = await asyncio.to_thread(read_embedded_art, path)
    tmp = dest.with_name(f"{TEMP_PREFIX}{uuid.uuid4().hex[:12]}{dest.suffix}")
    try:
        try:
            await asyncio.to_thread(dest.parent.mkdir, parents=True, exist_ok=True)
        except OSError as e:
            raise _os_failure(e) from e
        proc = await asyncio.create_subprocess_exec(
            *convert.ffmpeg_args(ffmpeg, path, tmp, target, before.sample_rate),
            stdout=asyncio.subprocess.DEVNULL,
            stderr=asyncio.subprocess.PIPE,
        )
        _, err = await proc.communicate()
        if proc.returncode != 0 or not tmp.is_file():
            if b"Read-only file system" in err:
                raise ReadOnlyMode(READ_ONLY_MOUNT)
            msg = err.decode("utf-8", "replace").strip().splitlines()
            raise WriteError(f"ffmpeg could not convert the file ({(msg or ['failed'])[-1]}).")
        try:
            if before.tags:
                await asyncio.to_thread(_write_tags, tmp, dict(before.tags), {})
            if art is not None:
                await asyncio.to_thread(_write_art, tmp, art, _image_mime(art))
            after = await asyncio.to_thread(read_file, tmp)
        except OSError as e:
            raise _os_failure(e) from e
        except (ReadError, ValueError, mutagen.MutagenError) as e:  # type: ignore[attr-defined]
            raise WriteError(f"Writing the tags failed ({e}).") from e
        _check_converted(before, after, art is not None)
        try:
            await asyncio.to_thread(_rename, tmp, dest)
        except OSError as e:
            raise _os_failure(e) from e
    finally:
        with contextlib.suppress(FileNotFoundError):
            tmp.unlink()

    root = await db.get(LibraryRoot, track.library_root_id)
    assert root is not None
    st = dest.stat()
    ids = await scan._upsert(db, root, [(dest_rel, after)], {dest_rel: (st.st_size, st.st_mtime)})
    new = await db.get(Track, ids[0], populate_existing=True)
    assert new is not None
    await grouping.regroup(db, ids)
    await personal.reconcile(db, ids, set(ids))
    row = TagChange(field="convert", old_value=[track.relative_path], new_value=[dest_rel])
    cs = await _log(db, new, st, [row], source=source, user_id=user_id, job_id=job_id)
    return new, WriteResult(change_set=cs, changed={"convert": (row.old_value, row.new_value)})
