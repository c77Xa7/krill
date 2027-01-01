"""Server-wide settings stored in the `settings` table (user_id NULL)."""

from typing import Any

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Setting

DEFAULTS: dict[str, Any] = {
    "library.scan_interval_minutes": 15,
    "library.watcher_enabled": False,
    "library.audio_extensions": [
        "mp3",
        "flac",
        "m4a",
        "m4b",
        "mp4",
        "ogg",
        "oga",
        "opus",
        "wav",
        "aif",
        "aiff",
        "wv",
        "ape",
    ],
    "library.folder_art_names": [
        "cover.jpg",
        "cover.png",
        "folder.jpg",
        "folder.png",
        "front.jpg",
        "front.png",
        "album.jpg",
        "album.png",
    ],
    "library.last_scheduled_scan": None,
    # Measure the loudness of tracks without ReplayGain tags (library/loudness.py): hours of
    # decoding for a big library, so off until the owner turns it on.
    "library.measure_loudness": False,
    # Look up lyrics the files lack, and artists' biographies and similar artists, online when
    # someone opens them (library/online.py). Off: it tells other services what is played.
    "online.lyrics": False,
    "online.artists": False,
    # Blocks every file write at the writer (T2.5). On until the owner turns it off.
    "library.read_only": True,
    # Delete files for good instead of moving them to <data>/trash (decision 139). Undo cannot
    # bring such a file back.
    "library.bypass_trash": False,
    # Where ratings and play statistics are stored (PROJECT.md 6.3): file, database or both.
    "personal.storage_modes": {
        "rating": "both",
        "loved": "database",
        "play_count": "database",
        "skip_count": "database",
        "last_played": "database",
    },
    # File organiser (T4.4): default pattern, and the longest relative path it creates.
    "organiser.pattern": "{albumartist}/{album}/[{disc}-][{track:02} - ]{title}",
    "organiser.max_path_length": 200,
    # Organise new files when a scan finds them (applied at once, logged and undoable), and
    # remove the folders they came from: empty ones, and ones with only non-audio leftovers,
    # which go to <data>/trash first.
    "organiser.auto_on_new": False,
    "organiser.auto_cleanup": False,
    # Convert new files whose format is in `from` to `format`/`quality` when a scan finds them
    # (applied at once like auto-organise; originals go to Krill's trash, undoable).
    "organiser.auto_convert": False,
    "organiser.auto_convert_from": ["flac"],
    "organiser.auto_convert_format": "mp3",
    "organiser.auto_convert_quality": "320",
    # On for everyone, those who turned auto-convert on before this setting existed included.
    "organiser.auto_convert_never_up": True,
    # MusicBrainz suggestions (T4.6). The contact goes in the User-Agent MusicBrainz asks for.
    "musicbrainz.enabled": True,
    "musicbrainz.contact": "",
    # Library health (T4.7): tags every track should have.
    "health.required_fields": [
        "title",
        "artist",
        "album",
        "albumartist",
        "tracknumber",
        "date",
        "genre",
        "label",
    ],
    # Transcoding (T9.1): off until the owner turns it on. Format and bitrate are the default
    # for clients and for Subsonic apps that give only a bit rate limit.
    "transcode.enabled": False,
    "transcode.format": "opus",
    "transcode.bitrate": 160,
    "transcode.cache_limit_mb": 2048,
    # Nightly database backup (T13.1): hour in server local time, and how long files are kept.
    "backup.enabled": True,
    "backup.hour": 3,
    "backup.retention_days": 14,
    "backup.last_scheduled": None,
}


async def get(db: AsyncSession, key: str) -> Any:
    row = (
        await db.execute(select(Setting.value).where(Setting.user_id.is_(None), Setting.key == key))
    ).scalar_one_or_none()
    return DEFAULTS.get(key) if row is None else row


async def set_value(db: AsyncSession, key: str, value: Any) -> None:
    stmt = insert(Setting).values(user_id=None, key=key, value=value)
    await db.execute(
        stmt.on_conflict_do_update(
            index_elements=["user_id", "key"], set_={"value": stmt.excluded.value}
        )
    )
