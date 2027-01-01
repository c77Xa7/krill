import re
from datetime import datetime
from typing import Any

from pydantic import BaseModel, Field, field_validator, model_validator


class MountFolder(BaseModel):
    folder_id: str
    name: str


class MountListing(BaseModel):
    folder_id: str
    # Display only: the folder's path under the music mount. Never sent back by clients.
    label: str
    parent_id: str | None
    children: list[MountFolder]


class RootOut(BaseModel):
    id: int
    name: str
    label: str
    created_at: datetime
    last_scan_at: datetime | None
    track_count: int


class RootCreate(BaseModel):
    folder_id: str
    name: str | None = Field(default=None, max_length=128)


class RootRename(BaseModel):
    name: str = Field(max_length=128)


# Formats auto-convert can start from, by the reader's codec name (app/library/reader.py _codec).
AUTO_CONVERT_SOURCES = (
    "flac", "alac", "wave", "aiff", "wavpack", "monkeysaudio", "mp3", "aac", "opus", "vorbis", "asf"
)  # fmt: skip


class TrashOut(BaseModel):
    files: int
    bytes: int


class LibrarySettings(BaseModel):
    scan_interval_minutes: int = Field(ge=0, le=1440, description="0 turns scheduled scans off")
    watcher_enabled: bool
    audio_extensions: list[str] = Field(min_length=1, max_length=64)
    folder_art_names: list[str] = Field(max_length=64)
    read_only: bool = Field(default=True, description="When on, Krill never changes files")
    bypass_trash: bool = Field(
        default=False,
        description="Delete files for good instead of moving them to Krill's trash; undo cannot "
        "bring them back",
    )
    measure_loudness: bool = Field(
        default=False,
        description="Measure the loudness of tracks without ReplayGain tags, for volume levelling",
    )
    online_lyrics: bool = Field(
        default=False, description="Look up lyrics the files lack on LRCLIB when they are opened"
    )
    online_artists: bool = Field(
        default=False,
        description="Look up an artist's biography (Wikipedia) and similar artists (Deezer) when "
        "the artist is opened",
    )
    organiser_pattern: str = Field(
        default="{albumartist}/{album}/[{disc}-][{track:02} - ]{title}", max_length=500
    )
    organiser_auto_on_new: bool = Field(
        default=False,
        description="Organise new files, and files retagged outside Krill, when a scan finds them",
    )
    organiser_auto_cleanup: bool = Field(
        default=False,
        description="After auto-organise, remove the folders the files came from once no audio "
        "is left (leftover files go to Krill's trash folder)",
    )
    organiser_auto_convert: bool = Field(
        default=False,
        description="Convert new files in one of the `from` formats when a scan finds them; the "
        "originals go to Krill's trash folder once converted",
    )
    organiser_auto_convert_from: list[str] = Field(
        default=["flac"], max_length=16, description="Source formats, by codec (flac, alac, ...)"
    )
    organiser_auto_convert_format: str = Field(default="mp3", max_length=16)
    organiser_auto_convert_quality: str = Field(default="320", max_length=16)
    organiser_auto_convert_never_up: bool = Field(
        default=True,
        description="Never convert up in bitrate: a lossy file below the target's bitrate keeps "
        "its own (rounded down to the format's next step), and one that could only go up is "
        "left as it is",
    )
    organiser_max_path_length: int = Field(
        default=200, ge=0, le=1000, description="Longest relative path the organiser makes; 0: none"
    )
    musicbrainz_enabled: bool = True
    musicbrainz_contact: str = Field(
        default="", max_length=200, description="Email or URL sent in the MusicBrainz User-Agent"
    )
    health_required_fields: list[str] = Field(
        default=["title", "artist", "album", "tracknumber", "date"], max_length=32
    )

    @field_validator("organiser_pattern")
    @classmethod
    def _pattern(cls, v: str) -> str:
        from app.library.organise import check_pattern

        check_pattern(v)  # PatternError is a ValueError, so it becomes a 422
        return v

    @field_validator("organiser_auto_convert_from")
    @classmethod
    def _convert_from(cls, v: list[str]) -> list[str]:
        out = list(dict.fromkeys(s.strip().lower() for s in v if s.strip()))
        if bad := [s for s in out if s not in AUTO_CONVERT_SOURCES]:
            raise ValueError(f"Krill cannot convert from {', '.join(bad)}")
        return out

    @model_validator(mode="after")
    def _convert_target(self) -> "LibrarySettings":
        from app.transcode.convert import ConvertError, Target

        try:
            Target.of(self.organiser_auto_convert_format, self.organiser_auto_convert_quality)
        except ConvertError as e:
            raise ValueError(str(e)) from e
        return self

    @field_validator("musicbrainz_contact")
    @classmethod
    def _contact(cls, v: str) -> str:
        v = v.strip()
        if v and (re.search(r"[\x00-\x1f()]", v) or " " in v):
            raise ValueError("The contact is an email address or URL, like me@example.com")
        return v

    @field_validator("health_required_fields")
    @classmethod
    def _fields(cls, v: list[str]) -> list[str]:
        out = list(dict.fromkeys(f.strip().lower() for f in v if f.strip()))
        if any(not re.fullmatch(r"[a-z0-9][a-z0-9_. -]{0,63}", f) for f in out):
            raise ValueError("Field names are tag names, like title or composer")
        return out

    @field_validator("audio_extensions")
    @classmethod
    def _exts(cls, v: list[str]) -> list[str]:
        out = sorted({e.strip().lower().lstrip(".") for e in v if e.strip()})
        if not out or any(not re.fullmatch(r"[a-z0-9]{1,8}", e) for e in out):
            raise ValueError("Extensions are 1 to 8 letters or digits, like flac or mp3")
        return out

    @field_validator("folder_art_names")
    @classmethod
    def _art(cls, v: list[str]) -> list[str]:
        out = [n.strip() for n in v if n.strip()]
        if any(re.search(r"[\/]|^\.\.?$", n) or len(n) > 128 for n in out):
            raise ValueError("Cover art names are plain file names, like cover.jpg")
        return out


class LibrarySettingsChange(LibrarySettings):
    """Only the settings to change. The rest stay as they are, whatever the client last loaded."""

    scan_interval_minutes: int = Field(default=15, ge=0, le=1440)
    watcher_enabled: bool = False
    audio_extensions: list[str] = Field(default=[], min_length=1, max_length=64)
    folder_art_names: list[str] = Field(default=[], max_length=64)


class LoudnessOut(BaseModel):
    untagged: int = Field(description="Tracks without ReplayGain tags")
    left: int = Field(description="Those not measured yet")


class ScanRequest(BaseModel):
    root_id: int | None = None
    full: bool = False


class JobOut(BaseModel):
    id: int
    type: str
    status: str
    progress: dict[str, Any] | None
    result: dict[str, Any] | None
    error: str | None
    cancel_requested: bool
    created_at: datetime
    started_at: datetime | None
    finished_at: datetime | None
    # A queued file change waits for another "change", or for a "scan" to pause.
    waiting_for: str | None = None


class ScanRunOut(BaseModel):
    id: int
    job_id: int | None
    library_root_id: int | None
    kind: str
    status: str
    trigger: str
    files_seen: int
    added: int
    changed: int
    unchanged: int
    removed: int
    error_count: int
    message: str | None
    created_at: datetime
    started_at: datetime | None
    finished_at: datetime | None


class ScanErrorOut(BaseModel):
    id: int
    library_root_id: int | None
    relative_path: str | None
    error: str
    created_at: datetime


class Page[T](BaseModel):
    items: list[T]
    next_cursor: str | None = None


class TrackOut(BaseModel):
    id: int
    title: str | None
    file_name: str
    artist: str | None
    artists: list[str]
    album: str | None
    album_id: int | None
    album_artist: str | None
    track_no: int | None
    disc_no: int | None
    year: int | None
    genre: str | None
    duration: float | None
    format: str
    codec: str | None
    bitrate: int | None
    sample_rate: int | None
    bit_depth: int | None
    status: str
    has_art: bool


class TrackRow(TrackOut):
    """A tracks-table row (T3.5): the track plus the caller's ratings and stats."""

    path: str
    # Signed token of the track's folder, for "Show in folder" (never a path from clients).
    folder_id: str
    file_size: int
    added: datetime
    rating: int | None
    loved: bool
    play_count: int
    last_played: datetime | None
    virtual: list[str] | None = Field(
        default=None, description="The virtual tags asked for, in the order of the request"
    )


class QueryPage(Page[TrackRow]):
    total: int | None = None


class PersonalOut(BaseModel):
    """Ratings and play statistics (PROJECT.md 6.3). rating: 0-100 in half stars (10 each)."""

    rating: int | None
    loved: bool
    play_count: int
    skip_count: int
    last_played: datetime | None


class TrackDetail(TrackOut):
    library_root_id: int
    # Display only, relative to its library root. Never accepted from clients.
    relative_path: str
    file_size: int
    channels: int | None
    track_total: int | None
    disc_total: int | None
    date: str | None
    genres: list[str]
    compilation: bool
    mb_track_id: str | None
    mb_recording_id: str | None
    mb_release_id: str | None
    mb_artist_id: str | None
    mb_album_artist_id: str | None
    rg_track_gain: float | None
    rg_track_peak: float | None
    rg_album_gain: float | None
    rg_album_peak: float | None
    has_lyrics: bool
    audio_hash: str | None
    tags: dict[str, list[str]]
    personal: PersonalOut
    missing_since: datetime | None
    created_at: datetime = Field(description="When Krill first saw the track")


class AlbumOut(BaseModel):
    id: int
    title: str
    album_artist: str
    album_artist_id: int | None
    year: int | None
    track_count: int
    disc_count: int
    duration: float
    is_compilation: bool
    has_art: bool
    # The most common value over the album's tracks; filled by the album query only.
    genre: str | None = None
    format: str | None = None
    label: str | None = None
    # The album's own rating (decision 167), 10-100 in half stars; not in every list.
    rating: int | None = None


class AlbumTags(BaseModel):
    track_id: int
    tags: dict[str, list[str]]


class AlbumDetail(AlbumOut):
    mb_release_id: str | None
    issues: list[dict[str, Any]]
    tracks: list[TrackRow]


class ArtistOut(BaseModel):
    id: int
    name: str
    album_count: int
    track_count: int
    # One of the artist's own albums with cover art, shown when the artist has no picture.
    art_album_id: int | None = None
    has_picture: bool = False


class ArtistDetail(ArtistOut):
    albums: list[AlbumOut]
    # Albums by others that this artist appears on (compilations, features).
    appears_on: list[AlbumOut]


class FolderEntry(BaseModel):
    folder_id: str
    name: str


class FolderListing(BaseModel):
    folder_id: str | None
    name: str
    parent_id: str | None
    folders: list[FolderEntry]
    tracks: list[TrackRow]
