"""Safe writer (T2.1) and read-only mode (T2.5). Runs on a private copy of the test library."""

import errno
import os
from pathlib import Path

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app import settings_service
from app.library import writer
from app.library.audio_hash import audio_hash
from app.library.models import ChangeSet, LibraryRoot, TagChange, Track
from app.library.reader import read_file
from tests.conftest import pick
from tests.test_scan import last_run, run_job

FORMATS = ["mp3", "flac", "m4a", "ogg", "opus"]


def temp_files(music: Path) -> list[Path]:
    return [p for p in music.rglob("*") if p.name.startswith(writer.TEMP_PREFIX)]


@pytest.mark.parametrize("fmt", FORMATS)
async def test_write_keeps_audio_and_logs_the_change(
    db: AsyncSession, root: LibraryRoot, music: Path, scanned: dict[str, Track], fmt: str
) -> None:
    track = pick(scanned, fmt)
    track_id, root_id, path = track.id, track.library_root_id, music / track.relative_path
    before = read_file(path)
    hash_before = await audio_hash(path)

    result = await writer.write_tags(
        db,
        track,
        {
            "title": ["New Title"],
            "artist": ["Ada", "Grace"],
            "krill_writer_note": ["custom value"],
            "tracknumber": ["7"],
        },
        source="user",
    )
    change_set_id = result.change_set.id
    await db.commit()

    after = read_file(path)
    assert after.title == "New Title"
    assert after.artists == ["Ada", "Grace"]
    assert after.tags["krill_writer_note"] == ["custom value"]
    assert after.track_no == 7
    assert after.track_total == before.track_total
    assert after.album == before.album  # untouched fields survive
    assert await audio_hash(path) == hash_before
    assert not temp_files(music)

    db.expire_all()
    row = await db.get(Track, track_id)
    assert row is not None and row.title == "New Title" and row.audio_hash == hash_before
    st = path.stat()
    assert (row.file_size, row.mtime) == (st.st_size, st.st_mtime)
    changes = {
        c.field: (c.old_value, c.new_value)
        for c in (
            await db.execute(select(TagChange).where(TagChange.change_set_id == change_set_id))
        ).scalars()
    }
    assert changes["title"] == ([before.title], ["New Title"])
    assert changes.get("krill_writer_note") == (None, ["custom value"]), changes
    assert "tracknumber" in changes

    # The scanner sees Krill's own write as unchanged.
    await run_job(db, "scan", {"root_id": root_id})
    assert (await last_run(db)).changed == 0


async def test_removing_a_field(db: AsyncSession, music: Path, scanned: dict[str, Track]) -> None:
    track = pick(scanned, "flac")
    assert read_file(music / track.relative_path).genre
    await writer.write_tags(db, track, {"genre": None}, source="user")
    await db.commit()
    assert read_file(music / track.relative_path).genre is None


@pytest.mark.parametrize("fmt", FORMATS)
async def test_several_years_are_kept(
    db: AsyncSession, music: Path, scanned: dict[str, Track], fmt: str
) -> None:
    track = pick(scanned, fmt)
    path = music / track.relative_path
    hash_before = await audio_hash(path)
    await writer.write_tags(db, track, {"date": ["2018", "2021"]}, source="user")
    await db.commit()
    info = read_file(path)
    assert info.tags["date"] == ["2018", "2021"] and info.year == 2018
    assert await audio_hash(path) == hash_before


@pytest.mark.parametrize("fmt", FORMATS)
async def test_compilation_is_set_and_cleared(
    db: AsyncSession, music: Path, scanned: dict[str, Track], fmt: str
) -> None:
    track = pick(scanned, fmt)
    path = music / track.relative_path
    hash_before = await audio_hash(path)
    was = read_file(path).compilation  # the ogg sample is one already
    for on in (not was, was):
        await writer.write_tags(db, track, {"compilation": ["1"] if on else None}, source="user")
        await db.commit()
        info = read_file(path)
        assert info.compilation is on
        assert ("compilation" in info.tags) is on
        assert track.compilation is on
    assert await audio_hash(path) == hash_before


async def test_read_only_mode_blocks_writes(
    db: AsyncSession, music: Path, scanned: dict[str, Track]
) -> None:
    await settings_service.set_value(db, "library.read_only", True)
    await db.commit()
    track = pick(scanned, "mp3")
    path = music / track.relative_path
    data = path.read_bytes()
    with pytest.raises(writer.ReadOnlyMode, match="read-only"):
        await writer.write_tags(db, track, {"title": ["x"]}, source="user")
    assert path.read_bytes() == data
    assert (await db.execute(select(ChangeSet))).first() is None


async def test_read_only_is_the_default(db: AsyncSession) -> None:
    assert await writer.is_read_only(db) is True


async def test_failure_before_replace_leaves_the_original(
    db: AsyncSession, music: Path, scanned: dict[str, Track], monkeypatch: pytest.MonkeyPatch
) -> None:
    track = pick(scanned, "m4a")
    path = music / track.relative_path
    data, mtime = path.read_bytes(), path.stat().st_mtime

    def crash(src: object, dst: object) -> None:
        raise RuntimeError("power cut")

    monkeypatch.setattr(writer.os, "replace", crash)
    with pytest.raises(RuntimeError):
        await writer.write_tags(db, track, {"title": ["x"]}, source="user")
    assert path.read_bytes() == data and path.stat().st_mtime == mtime
    assert not temp_files(music)


async def test_locked_file_reports_in_use(
    db: AsyncSession, music: Path, scanned: dict[str, Track], monkeypatch: pytest.MonkeyPatch
) -> None:
    track = pick(scanned, "ogg")
    path = music / track.relative_path
    data = path.read_bytes()
    calls: list[int] = []

    def locked(src: object, dst: object) -> None:
        calls.append(1)
        raise PermissionError(13, "The process cannot access the file")

    monkeypatch.setattr(writer, "LOCK_RETRIES", (0, 0))
    monkeypatch.setattr(writer.os, "replace", locked)
    with pytest.raises(writer.FileInUse, match="in use"):
        await writer.write_tags(db, track, {"title": ["x"]}, source="user")
    assert len(calls) == 3  # first try plus two retries
    assert path.read_bytes() == data
    assert not temp_files(music)


async def test_read_only_mount_is_explained(
    db: AsyncSession, music: Path, scanned: dict[str, Track], monkeypatch: pytest.MonkeyPatch
) -> None:
    track = pick(scanned, "mp3")

    def erofs(src: object, dst: object) -> None:
        raise OSError(errno.EROFS, "Read-only file system")

    copyfile = writer.shutil.copyfile
    monkeypatch.setattr(writer.shutil, "copyfile", erofs)
    with pytest.raises(writer.ReadOnlyMode, match="MUSIC_MOUNT_MODE=rw"):
        await writer.write_tags(db, track, {"title": ["x"]}, source="user")
    monkeypatch.setattr(writer.shutil, "copyfile", copyfile)
    monkeypatch.setattr(writer.os, "replace", erofs)
    with pytest.raises(writer.ReadOnlyMode, match="read-only for Krill"):
        await writer.write_tags(db, track, {"title": ["x"]}, source="user")
    assert not temp_files(music)


async def test_file_changed_outside_krill_is_refused(
    db: AsyncSession, music: Path, scanned: dict[str, Track]
) -> None:
    track = pick(scanned, "flac")
    path = music / track.relative_path
    st = path.stat()
    os.utime(path, (st.st_atime, st.st_mtime + 10))
    with pytest.raises(writer.FileChanged, match="changed outside Krill"):
        await writer.write_tags(db, track, {"title": ["x"]}, source="user")


async def test_verification_failure_writes_nothing(
    db: AsyncSession, music: Path, scanned: dict[str, Track], monkeypatch: pytest.MonkeyPatch
) -> None:
    track = pick(scanned, "mp3")
    path = music / track.relative_path
    data = path.read_bytes()
    real = writer._write_tags

    def sloppy(p: Path, changes: dict[str, writer.Values], current: dict[str, list[str]]) -> None:
        real(p, changes | {"album": ["Clobbered"]}, current)  # an unrequested change

    monkeypatch.setattr(writer, "_write_tags", sloppy)
    with pytest.raises(writer.VerifyFailed, match="album"):
        await writer.write_tags(db, track, {"title": ["x"]}, source="user")
    assert path.read_bytes() == data
    assert not temp_files(music)


async def test_id3v23_moves_to_v24_only_for_several_values(
    db: AsyncSession, root: LibraryRoot, music: Path, scanned: dict[str, Track]
) -> None:
    """ID3v2.3 cannot hold several values in one field (saving joins them with "/"), so a v2.3
    file moves to v2.4 when it would hold several; otherwise it keeps v2.3 (decision 38)."""
    from mutagen.id3 import ID3, TCON, TXXX

    track = pick(scanned, "mp3")
    track_id, root_id, path = track.id, track.library_root_id, music / track.relative_path
    id3 = ID3(path)
    for frame in id3.values():  # one value per field, as a v2.3 file holds them
        if len(getattr(frame, "text", None) or []) > 1:
            frame.text = frame.text[:1]
    id3.delall("TCON")
    id3.add(TCON(encoding=1, text=["Ambient / Electronic"]))
    id3.add(TXXX(encoding=1, desc="KRILL_PAIR", text=["One"]))
    id3.save(path, v2_version=3)
    await run_job(db, "scan", {"root_id": root_id})
    db.expire_all()
    hash_before = await audio_hash(path)
    album = read_file(path).album

    # One value each: the file stays v2.3.
    track = await db.get(Track, track_id)
    assert track is not None
    await writer.write_tags(db, track, {"genre": ["Ambient"]}, source="user")
    await db.commit()
    assert ID3(path).version[:2] == (2, 3)

    db.expire_all()
    track = await db.get(Track, track_id)
    assert track is not None
    await writer.write_tags(
        db, track, {"genre": ["Ambient", "Electronic"], "krill_pair": ["One", "Two"]}, source="user"
    )
    await db.commit()
    assert ID3(path).version[:2] == (2, 4)
    after = read_file(path)
    assert after.tags["genre"] == ["Ambient", "Electronic"]
    assert after.tags["krill_pair"] == ["One", "Two"]
    assert after.album == album
    assert await audio_hash(path) == hash_before


def test_verify_ignores_frame_order_of_untouched_fields() -> None:
    from app.library.reader import TrackInfo

    def info(tags: dict[str, list[str]]) -> TrackInfo:
        return TrackInfo(format="mp3", tags=tags)

    before = info({"comment": ["long", "short"], "genre": ["A / B"]})
    writer._verify(
        before,
        info({"comment": ["short", "long"], "genre": ["A", "B"]}),
        {"genre": ["A", "B"]},
        ".mp3",
    )
    # A changed field must come back exactly, and a lost value is still caught, with the values.
    with pytest.raises(
        writer.VerifyFailed, match=r"genre should be 'A'; 'B' but read back as 'A/B'"
    ):
        writer._verify(
            before,
            info({"comment": ["long", "short"], "genre": ["A/B"]}),
            {"genre": ["A", "B"]},
            ".mp3",
        )
    with pytest.raises(writer.VerifyFailed, match="comment"):
        writer._verify(
            before, info({"comment": ["long"], "genre": ["A", "B"]}), {"genre": ["A", "B"]}, ".mp3"
        )


@pytest.mark.parametrize("fmt", ["mp3", "m4a"])
async def test_a_field_stored_twice_is_replaced_whole(
    db: AsyncSession, music: Path, scanned: dict[str, Track], fmt: str
) -> None:
    """Genre in both the standard frame/atom and a custom "GENRE" one reads as one field, so a
    write replaces both (else the old values come back and the read-back check refuses)."""
    from mutagen.id3 import ID3, TXXX
    from mutagen.mp4 import MP4, MP4FreeForm

    track = pick(scanned, fmt)
    track_id, root_id, path = track.id, track.library_root_id, music / track.relative_path
    if fmt == "mp3":
        id3 = ID3(path)
        id3.add(TXXX(encoding=3, desc="GENRE", text=["Electronic", "Hip Hop"]))
        id3.save(path)
    else:
        mp4 = MP4(path)
        assert mp4.tags is not None
        mp4.tags["----:com.apple.iTunes:GENRE"] = [
            MP4FreeForm(b"Electronic"),
            MP4FreeForm(b"Hip Hop"),
        ]
        mp4.save()
    await run_job(db, "scan", {"root_id": root_id})
    db.expire_all()
    track = await db.get(Track, track_id)
    assert track is not None
    assert "Hip Hop" in read_file(path).tags["genre"]
    await writer.write_tags(db, track, {"genre": ["Electronic", "Hip-Hop"]}, source="user")
    await db.commit()
    assert read_file(path).tags["genre"] == ["Electronic", "Hip-Hop"]


async def test_packet_difference_explains_an_audio_change(
    music: Path, scanned: dict[str, Track], tmp_path: Path
) -> None:
    from app.library.audio_hash import packet_difference

    path = music / pick(scanned, "mp3").relative_path
    assert await packet_difference(path, path) == "the packets match"
    cut = tmp_path / "cut.mp3"
    data = path.read_bytes()
    cut.write_bytes(data[: len(data) - 2000])
    assert "packets before and" in await packet_difference(path, cut)


async def test_mp3_whose_last_frame_holds_the_id3v1_tag(
    db: AsyncSession, music: Path, scanned: dict[str, Track]
) -> None:
    """A cut-short last frame makes ffmpeg read the ID3v1 tag as audio, so updating that tag
    changes the packet hash. No byte outside the tags changes, so the write goes ahead."""
    from mutagen.id3 import ID3

    track = pick(scanned, "mp3")
    track_id, root_id, path = track.id, track.library_root_id, music / track.relative_path
    data = path.read_bytes()
    path.write_bytes(data[:-100])  # cut the last frame short
    ID3(path).save(path, v1=2)  # and add an ID3v1 tag after it
    await run_job(db, "scan", {"root_id": root_id})
    db.expire_all()
    body = writer.mp3_body_digest(path)
    hash_before = await audio_hash(path)
    track = await db.get(Track, track_id)
    assert track is not None
    await writer.write_tags(db, track, {"title": ["Changed"], "genre": ["A", "B"]}, source="user")
    await db.commit()
    assert read_file(path).title == "Changed"
    assert writer.mp3_body_digest(path) == body
    assert await audio_hash(path) != hash_before  # what used to refuse the write


@pytest.mark.parametrize("fmt", ["mp3", "flac"])
async def test_a_write_that_changes_the_audio_is_refused(
    db: AsyncSession,
    music: Path,
    scanned: dict[str, Track],
    fmt: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    track = pick(scanned, fmt)
    path = music / track.relative_path
    original = path.read_bytes()
    real = writer._write_tags

    def damage(p: Path, changes: dict[str, writer.Values], current: dict[str, list[str]]) -> None:
        real(p, changes, current)
        data = bytearray(p.read_bytes())
        data[len(data) // 2] ^= 0xFF  # one byte in the middle of the audio
        p.write_bytes(bytes(data))

    monkeypatch.setattr(writer, "_write_tags", damage)
    with pytest.raises(writer.VerifyFailed, match="audio would have changed"):
        await writer.write_tags(db, track, {"title": ["X"]}, source="user")
    assert path.read_bytes() == original
