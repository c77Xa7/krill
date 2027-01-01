"""Library index tables (PROJECT.md 5.1 to 5.3). Files stay the truth; this is their index."""

from datetime import date, datetime
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    Computed,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    SmallInteger,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import ARRAY, JSONB, TSVECTOR
from sqlalchemy.orm import Mapped, mapped_column

from app.models import Base

# Weighted search vector over the main text fields (PROJECT.md 5.1).
_SEARCH_SQL = (
    "setweight(to_tsvector('simple', coalesce(title, '')), 'A') || "
    "setweight(to_tsvector('simple', coalesce(artist, '')), 'B') || "
    "setweight(to_tsvector('simple', coalesce(album_artist, '')), 'B') || "
    "setweight(to_tsvector('simple', coalesce(album, '')), 'B') || "
    "setweight(to_tsvector('simple', coalesce(genre, '')), 'C')"
)


class LibraryRoot(Base):
    __tablename__ = "library_roots"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(128))
    # POSIX path relative to the music mount. Never sent by clients (see library/folders.py).
    rel_path: Mapped[str] = mapped_column(Text, unique=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    last_scan_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Artist(Base):
    """Derived from track tags on every scan; never edited directly."""

    __tablename__ = "artists"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(Text)
    # Case- and space-folded name; one row per distinct artist.
    name_key: Mapped[str] = mapped_column(Text, unique=True)


class Album(Base):
    """Derived grouping of tracks (PROJECT.md 5.2)."""

    __tablename__ = "albums"

    id: Mapped[int] = mapped_column(primary_key=True)
    group_key: Mapped[str] = mapped_column(Text, unique=True)
    title: Mapped[str] = mapped_column(Text)
    album_artist: Mapped[str] = mapped_column(Text)
    album_artist_id: Mapped[int | None] = mapped_column(
        ForeignKey("artists.id", ondelete="SET NULL"), index=True
    )
    mb_release_id: Mapped[str | None] = mapped_column(String(64))
    year: Mapped[int | None] = mapped_column(Integer)
    is_compilation: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))
    track_count: Mapped[int] = mapped_column(Integer, server_default="0")
    disc_count: Mapped[int] = mapped_column(Integer, server_default="1")
    duration: Mapped[float] = mapped_column(Float, server_default="0")
    # Where cover art comes from: a folder image (relative path) or a track's embedded art.
    art_track_id: Mapped[int | None] = mapped_column(Integer)
    art_folder_image: Mapped[str | None] = mapped_column(Text)
    art_root_id: Mapped[int | None] = mapped_column(Integer)
    # Inconsistencies found while grouping, for health reports (never silently merged).
    issues: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, server_default=text("'[]'::jsonb"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class AlbumRelease(Base):
    """An album's release on MusicBrainz as the Health check last found it (library/health_mb.py),
    to say which of its tracks the album lacks. No release and no tracks: none was found."""

    __tablename__ = "album_releases"

    album_id: Mapped[int] = mapped_column(
        ForeignKey("albums.id", ondelete="CASCADE"), primary_key=True
    )
    release_id: Mapped[str | None] = mapped_column(String(64))
    # [{"disc": 1, "number": 3, "title": "…", "length": milliseconds or null}]
    tracks: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, server_default=text("'[]'::jsonb"))
    # How many tracks the album had then: with more or fewer it is due again.
    track_count: Mapped[int] = mapped_column(Integer, server_default="0")
    checked_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Track(Base):
    __tablename__ = "tracks"
    __table_args__ = (
        UniqueConstraint("library_root_id", "relative_path"),
        Index("ix_tracks_tags", "tags", postgresql_using="gin"),
        Index("ix_tracks_search", "search", postgresql_using="gin"),
        Index("ix_tracks_folder", "library_root_id", "folder"),
        Index("ix_tracks_album_order", "album_id", "disc_no", "track_no"),
        # Trigram indexes for "contains" filters (T3.4). Sort-key expression indexes live in
        # migration 7c1e2f3a9b10 only: Alembic cannot reflect expression indexes.
        *(
            Index(
                f"ix_tracks_trgm_{c}", c, postgresql_using="gin", postgresql_ops={c: "gin_trgm_ops"}
            )
            for c in ("title", "artist", "album", "album_artist")
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    library_root_id: Mapped[int] = mapped_column(
        ForeignKey("library_roots.id", ondelete="CASCADE"), index=True
    )
    relative_path: Mapped[str] = mapped_column(Text)
    # Parent folder of the file, relative to the root ('' for the root itself).
    folder: Mapped[str] = mapped_column(Text)
    file_size: Mapped[int] = mapped_column(BigInteger)
    mtime: Mapped[float] = mapped_column(Float)
    # present | missing (file gone; row kept so history survives, see PROJECT.md decision)
    status: Mapped[str] = mapped_column(String(16), server_default="present", index=True)
    missing_since: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    format: Mapped[str] = mapped_column(String(16))
    codec: Mapped[str | None] = mapped_column(String(32))
    duration: Mapped[float | None] = mapped_column(Float)
    bitrate: Mapped[int | None] = mapped_column(Integer)
    sample_rate: Mapped[int | None] = mapped_column(Integer)
    bit_depth: Mapped[int | None] = mapped_column(Integer)
    channels: Mapped[int | None] = mapped_column(Integer)

    title: Mapped[str | None] = mapped_column(Text)
    artist: Mapped[str | None] = mapped_column(Text)
    artists: Mapped[list[str]] = mapped_column(ARRAY(Text), server_default=text("'{}'::text[]"))
    album: Mapped[str | None] = mapped_column(Text)
    album_artist: Mapped[str | None] = mapped_column(Text)
    track_no: Mapped[int | None] = mapped_column(Integer)
    track_total: Mapped[int | None] = mapped_column(Integer)
    disc_no: Mapped[int | None] = mapped_column(Integer)
    disc_total: Mapped[int | None] = mapped_column(Integer)
    year: Mapped[int | None] = mapped_column(Integer)
    date: Mapped[str | None] = mapped_column(String(32))
    genre: Mapped[str | None] = mapped_column(Text)
    genres: Mapped[list[str]] = mapped_column(ARRAY(Text), server_default=text("'{}'::text[]"))
    compilation: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))
    mb_track_id: Mapped[str | None] = mapped_column(String(64))
    mb_recording_id: Mapped[str | None] = mapped_column(String(64), index=True)
    mb_release_id: Mapped[str | None] = mapped_column(String(64))
    mb_artist_id: Mapped[str | None] = mapped_column(String(64))
    mb_album_artist_id: Mapped[str | None] = mapped_column(String(64))
    rg_track_gain: Mapped[float | None] = mapped_column(Float)
    rg_track_peak: Mapped[float | None] = mapped_column(Float)
    rg_album_gain: Mapped[float | None] = mapped_column(Float)
    rg_album_peak: Mapped[float | None] = mapped_column(Float)
    has_lyrics: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))
    has_embedded_art: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))
    # Every tag read from the file, keyed by normalised name, values always lists of strings.
    tags: Mapped[dict[str, list[str]]] = mapped_column(JSONB, server_default=text("'{}'::jsonb"))

    # Hash of the audio stream only (library/audio_hash.py); NULL until the hash job runs.
    audio_hash: Mapped[str | None] = mapped_column(String(64), index=True)
    # The mtime the hash was computed at, so a changed file is re-hashed.
    hash_mtime: Mapped[float | None] = mapped_column(Float)
    # Measured for tracks without gain tags (library/loudness.py): LUFS, the sample peak (1.0 is
    # full scale), and the audio hash both belong to.
    loudness: Mapped[float | None] = mapped_column(Float)
    loudness_peak: Mapped[float | None] = mapped_column(Float)
    loudness_hash: Mapped[str | None] = mapped_column(String(64))

    album_id: Mapped[int | None] = mapped_column(ForeignKey("albums.id", ondelete="SET NULL"))
    search: Mapped[Any] = mapped_column(TSVECTOR, Computed(_SEARCH_SQL, persisted=True))

    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )
    scanned_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class TrackArtist(Base):
    __tablename__ = "track_artists"

    track_id: Mapped[int] = mapped_column(
        ForeignKey("tracks.id", ondelete="CASCADE"), primary_key=True
    )
    artist_id: Mapped[int] = mapped_column(
        ForeignKey("artists.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    position: Mapped[int] = mapped_column(Integer, server_default="0")


class ScanRun(Base):
    __tablename__ = "scan_runs"

    id: Mapped[int] = mapped_column(primary_key=True)
    job_id: Mapped[int | None] = mapped_column(ForeignKey("jobs.id", ondelete="SET NULL"))
    library_root_id: Mapped[int | None] = mapped_column(
        ForeignKey("library_roots.id", ondelete="CASCADE")
    )
    # full | incremental
    kind: Mapped[str] = mapped_column(String(16))
    # queued | running | done | failed | cancelled
    status: Mapped[str] = mapped_column(String(16), server_default="queued")
    trigger: Mapped[str] = mapped_column(String(16), server_default="manual")
    files_seen: Mapped[int] = mapped_column(Integer, server_default="0")
    added: Mapped[int] = mapped_column(Integer, server_default="0")
    changed: Mapped[int] = mapped_column(Integer, server_default="0")
    unchanged: Mapped[int] = mapped_column(Integer, server_default="0")
    removed: Mapped[int] = mapped_column(Integer, server_default="0")
    error_count: Mapped[int] = mapped_column(Integer, server_default="0")
    message: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class ScanError(Base):
    __tablename__ = "scan_errors"

    id: Mapped[int] = mapped_column(primary_key=True)
    scan_run_id: Mapped[int] = mapped_column(
        ForeignKey("scan_runs.id", ondelete="CASCADE"), index=True
    )
    library_root_id: Mapped[int | None] = mapped_column(
        ForeignKey("library_roots.id", ondelete="CASCADE")
    )
    relative_path: Mapped[str | None] = mapped_column(Text)
    error: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class ChangeSet(Base):
    """One write to one file, or one database-only change of personal metadata: the unit of
    undo (PROJECT.md 6.2, 6.3, T2.2). Database-only changes have no size_after/mtime_after."""

    __tablename__ = "change_sets"

    id: Mapped[int] = mapped_column(primary_key=True)
    track_id: Mapped[int] = mapped_column(ForeignKey("tracks.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    job_id: Mapped[int | None] = mapped_column(
        ForeignKey("jobs.id", ondelete="SET NULL"), index=True
    )
    # user | batch | organise | art | musicbrainz | health | import | assistant | undo | system
    source: Mapped[str] = mapped_column(String(16))
    # The file as Krill left it, to tell later outside edits apart from its own.
    size_after: Mapped[int | None] = mapped_column(BigInteger)
    mtime_after: Mapped[float | None] = mapped_column(Float)
    # Set when this change was undone, pointing at the change set that undid it.
    undone_by_id: Mapped[int | None] = mapped_column(
        ForeignKey("change_sets.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class TagChange(Base):
    """Old and new values of one field within a change set. Values are lists of strings;
    NULL means the field was absent."""

    __tablename__ = "tag_changes"

    id: Mapped[int] = mapped_column(primary_key=True)
    change_set_id: Mapped[int] = mapped_column(
        ForeignKey("change_sets.id", ondelete="CASCADE"), index=True
    )
    field: Mapped[str] = mapped_column(Text)
    old_value: Mapped[list[str] | None] = mapped_column(JSONB)
    new_value: Mapped[list[str] | None] = mapped_column(JSONB)
    # Previous embedded cover art, kept when a change replaces or removes it.
    old_art: Mapped[bytes | None] = mapped_column(LargeBinary)


class PersonalMetadata(Base):
    """Ratings and play statistics per user and track (PROJECT.md 6.3, T2.4).

    Holds the database copy of every field; which fields also live in files is the
    per-field storage mode. Only library/personal.py writes this table.
    """

    __tablename__ = "personal_metadata"
    __table_args__ = (UniqueConstraint("user_id", "track_id"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    track_id: Mapped[int] = mapped_column(ForeignKey("tracks.id", ondelete="CASCADE"), index=True)
    # 0-100 in steps of 10 (half stars, MusicBee's scale); NULL is unrated.
    rating: Mapped[int | None] = mapped_column(SmallInteger)
    loved: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))
    play_count: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    skip_count: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    last_played: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # When rating and loved last changed, for changes sent later from offline phones (T11.4).
    rating_changed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    loved_changed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # The album's own rating, the same on each of its tracks so that it follows them when a tag
    # edit moves them to another album row (decision 167). Database only.
    album_rating: Mapped[int | None] = mapped_column(SmallInteger)
    # Play statistics stored in files are written in batches: set until the next flush (T6.5).
    file_pending: Mapped[bool] = mapped_column(Boolean, server_default=text("false"), index=True)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class SavedFilter(Base):
    """A named track query (filter, search and sort) per user (T3.7)."""

    __tablename__ = "saved_filters"
    __table_args__ = (UniqueConstraint("user_id", "name"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(120))
    query: Mapped[dict[str, Any]] = mapped_column(JSONB)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class ChangePlan(Base):
    """A stored, unapplied list of file changes that the user reviews and approves before a
    job applies it (T4.1, CLAUDE.md rule 4). Shared by batch edits, the organiser, cover art,
    MusicBrainz, health fixes, MusicBee import (M5) and AI proposals (M7)."""

    __tablename__ = "change_plans"

    id: Mapped[int] = mapped_column(primary_key=True)
    # NULL while the server has no owner: the next one takes it over (decision 223).
    user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    # batch | organiser | art | musicbrainz | health | import | assistant
    source: Mapped[str] = mapped_column(String(16))
    title: Mapped[str] = mapped_column(Text)
    # draft | applying | applied | partial | failed | rejected
    status: Mapped[str] = mapped_column(String(16), server_default="draft", index=True)
    # Source-specific settings, e.g. the organiser's pattern and empty-folder cleanup.
    options: Mapped[dict[str, Any]] = mapped_column(JSONB, server_default=text("'{}'::jsonb"))
    job_id: Mapped[int | None] = mapped_column(ForeignKey("jobs.id", ondelete="SET NULL"))
    # Counts after applying: applied, stale, failed, skipped.
    result: Mapped[dict[str, Any]] = mapped_column(JSONB, server_default=text("'{}'::jsonb"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class PlanImage(Base):
    """A cover image a plan would embed or save (uploads, folder images, Cover Art Archive)."""

    __tablename__ = "plan_images"

    id: Mapped[int] = mapped_column(primary_key=True)
    plan_id: Mapped[int] = mapped_column(
        ForeignKey("change_plans.id", ondelete="CASCADE"), index=True
    )
    mime: Mapped[str] = mapped_column(String(32))
    width: Mapped[int] = mapped_column(Integer)
    height: Mapped[int] = mapped_column(Integer)
    data: Mapped[bytes] = mapped_column(LargeBinary)


class ChangePlanItem(Base):
    """One file's change within a plan. `changes` maps a field to {"old": [...] | null,
    "new": [...] | null}: tag fields for kind "tags", "path" for "move", "art" for "art",
    the folder image name for "folder_image", personal fields for "personal"."""

    __tablename__ = "change_plan_items"
    __table_args__ = (Index("ix_change_plan_items_order", "plan_id", "position"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    plan_id: Mapped[int] = mapped_column(ForeignKey("change_plans.id", ondelete="CASCADE"))
    track_id: Mapped[int] = mapped_column(ForeignKey("tracks.id", ondelete="CASCADE"), index=True)
    position: Mapped[int] = mapped_column(Integer)
    kind: Mapped[str] = mapped_column(String(16))  # tags | move | art | folder_image | personal
    include: Mapped[bool] = mapped_column(Boolean, server_default=text("true"))
    changes: Mapped[dict[str, Any]] = mapped_column(JSONB)
    image_id: Mapped[int | None] = mapped_column(ForeignKey("plan_images.id", ondelete="SET NULL"))
    # Extra work done with a move: sidecar files [[old relative path, new relative path], ...].
    sidecars: Mapped[list[list[str]]] = mapped_column(JSONB, server_default=text("'[]'::jsonb"))
    note: Mapped[str | None] = mapped_column(Text)
    # The file as the plan saw it; applying skips the item if the file changed since.
    base_size: Mapped[int] = mapped_column(BigInteger)
    base_mtime: Mapped[float] = mapped_column(Float)
    base_hash: Mapped[str | None] = mapped_column(String(64))
    # pending | applied | stale | failed | skipped
    status: Mapped[str] = mapped_column(String(16), server_default="pending")
    error: Mapped[str | None] = mapped_column(Text)
    change_set_id: Mapped[int | None] = mapped_column(
        ForeignKey("change_sets.id", ondelete="SET NULL")
    )


class PlaylistFolder(Base):
    """A folder of playlists on the Playlists page; one level, app data only (decision 177)."""

    __tablename__ = "playlist_folders"
    __table_args__ = (UniqueConstraint("user_id", "name"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(200))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Playlist(Base):
    """A manual or smart playlist per user (PROJECT.md 6.7, T5.1, T5.2). App data: database only.

    A smart playlist stores its track query (filter, search and sort) and an optional limit and
    is evaluated live; a manual one holds ordered entries, duplicates allowed.
    """

    __tablename__ = "playlists"
    __table_args__ = (UniqueConstraint("user_id", "name"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(200))
    # manual | smart
    kind: Mapped[str] = mapped_column(String(8), server_default="manual")
    query: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    limit: Mapped[int | None] = mapped_column(Integer)
    folder_id: Mapped[int | None] = mapped_column(
        ForeignKey("playlist_folders.id", ondelete="SET NULL"), index=True
    )
    # Manual playlists: number the albums by their place in it (decision 243).
    ranked: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))
    # Where an imported playlist came from, e.g. "musicbee:<persistent id>", for re-imports.
    source: Mapped[str | None] = mapped_column(String(120))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class PlaylistEntry(Base):
    __tablename__ = "playlist_entries"
    __table_args__ = (Index("ix_playlist_entries_order", "playlist_id", "position"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    playlist_id: Mapped[int] = mapped_column(ForeignKey("playlists.id", ondelete="CASCADE"))
    track_id: Mapped[int] = mapped_column(ForeignKey("tracks.id", ondelete="CASCADE"), index=True)
    # 0-based and contiguous; rewritten on reorder.
    position: Mapped[int] = mapped_column(Integer)
    added_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class ImportRun(Base):
    """One upload of another player's library export (T5.5), analysed and imported in steps."""

    __tablename__ = "import_runs"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    source: Mapped[str] = mapped_column(String(16), server_default="musicbee")
    # Server-generated file name under the data folder; never from a client.
    file_name: Mapped[str] = mapped_column(String(80))
    # uploaded | analysing | analysed | planning | planned | finishing | finished | failed
    status: Mapped[str] = mapped_column(String(16), server_default="uploaded")
    options: Mapped[dict[str, Any]] = mapped_column(JSONB, server_default=text("'{}'::jsonb"))
    summary: Mapped[dict[str, Any]] = mapped_column(JSONB, server_default=text("'{}'::jsonb"))
    plan_id: Mapped[int | None] = mapped_column(ForeignKey("change_plans.id", ondelete="SET NULL"))
    job_id: Mapped[int | None] = mapped_column(ForeignKey("jobs.id", ondelete="SET NULL"))
    error: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class PlayEvent(Base):
    """One counted play or skip (T6.5): the play history."""

    __tablename__ = "play_events"
    __table_args__ = (Index("ix_play_events_user_at", "user_id", "at"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    track_id: Mapped[int] = mapped_column(ForeignKey("tracks.id", ondelete="CASCADE"), index=True)
    kind: Mapped[str] = mapped_column(String(8))  # play | skip
    at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    played_seconds: Mapped[float] = mapped_column(Float)
    client: Mapped[str | None] = mapped_column(String(40))


class ScrobbleAccount(Base):
    """A user's ListenBrainz or Last.fm link (T6.6). The token is never returned by the API."""

    __tablename__ = "scrobble_accounts"
    __table_args__ = (UniqueConstraint("user_id", "service"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    service: Mapped[str] = mapped_column(String(16))  # listenbrainz | lastfm
    # ListenBrainz user token or Last.fm session key.
    token: Mapped[str] = mapped_column(Text)
    username: Mapped[str | None] = mapped_column(String(120))
    enabled: Mapped[bool] = mapped_column(Boolean, server_default=text("true"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class ScrobbleItem(Base):
    """A listen waiting to be sent, kept until the service accepts it (offline-safe)."""

    __tablename__ = "scrobble_items"
    __table_args__ = (Index("ix_scrobble_items_due", "status", "next_attempt_at"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    service: Mapped[str] = mapped_column(String(16))
    track_id: Mapped[int | None] = mapped_column(ForeignKey("tracks.id", ondelete="SET NULL"))
    artist: Mapped[str] = mapped_column(Text)
    title: Mapped[str] = mapped_column(Text)
    album: Mapped[str | None] = mapped_column(Text)
    duration: Mapped[int | None] = mapped_column(Integer)
    played_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    status: Mapped[str] = mapped_column(String(16), server_default="pending")  # pending|sent|failed
    attempts: Mapped[int] = mapped_column(Integer, server_default=text("0"))
    next_attempt_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    error: Mapped[str | None] = mapped_column(Text)


class Picture(Base):
    """A picture of an artist, a record label or a playlist: uploaded by the user or, but for
    playlists, found by Krill (a local artist.jpg, fanart.tv, Deezer, Wikidata). Kept in the
    database, never in the music files."""

    __tablename__ = "pictures"
    __table_args__ = (UniqueConstraint("user_id", "kind", "name_key"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    # NULL as in ChangePlan, for pictures of artists and labels.
    user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    kind: Mapped[str] = mapped_column(String(16))  # "artist", "label" or "playlist"
    # grouping.norm(name): case- and space-folded, as artists and labels are grouped. A playlist's
    # is its ID, so a rename keeps the picture.
    name_key: Mapped[str] = mapped_column(Text)
    mime: Mapped[str] = mapped_column(String(32))
    data: Mapped[bytes] = mapped_column(LargeBinary)
    source: Mapped[str] = mapped_column(String(16))  # upload, file, fanart, deezer, wikidata
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class OnlineLookup(Base):
    """An answer of an online service, kept so it is not asked again (library/online.py). Shared by
    every profile: it describes the world, not the library."""

    __tablename__ = "online_lookups"

    kind: Mapped[str] = mapped_column(String(16), primary_key=True)  # lyrics, biography, similar
    key: Mapped[str] = mapped_column(String(64), primary_key=True)  # SHA-256 of what was asked
    data: Mapped[dict[str, Any] | None] = mapped_column(JSONB(none_as_null=True))  # NULL: nothing
    fetched_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class NewRelease(Base):
    """An album released within a month either side of today, found by the new releases job
    (PROJECT.md decision 128). Shared by every user: it describes the world, not the library."""

    __tablename__ = "new_releases"

    id: Mapped[int] = mapped_column(primary_key=True)
    # grouping.norm of the artist and the title without edition words: one row per release.
    key: Mapped[str] = mapped_column(Text, unique=True)
    title: Mapped[str] = mapped_column(Text)
    artist: Mapped[str] = mapped_column(Text)
    artist_key: Mapped[str] = mapped_column(Text, index=True)
    release_date: Mapped[date] = mapped_column(Date, index=True)
    kind: Mapped[str | None] = mapped_column(String(16))  # album, ep, single, compilation
    genre: Mapped[str | None] = mapped_column(Text)
    label: Mapped[str | None] = mapped_column(Text)
    track_count: Mapped[int | None] = mapped_column(Integer)
    cover_url: Mapped[str | None] = mapped_column(Text)
    # [{"source": "deezer" | "apple" | "musicbrainz", "url": ...}], best source first.
    sources: Mapped[list[dict[str, Any]]] = mapped_column(JSONB, server_default=text("'[]'::jsonb"))
    fetched_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
