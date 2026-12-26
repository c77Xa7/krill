"""Radio, mixes and vocabularies (PROJECT.md 6.14). App data: database only, per user.

Genre, mood and style names live in one vocabulary per user (`vocab_terms`). Stations and mixes
point at its terms; music genres stay in the files and only show up in the genre list.
"""

from datetime import date, datetime

from sqlalchemy import (
    BigInteger,
    Boolean,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.models import Base

KINDS = ("genre", "mood", "style")


class VocabTerm(Base):
    __tablename__ = "vocab_terms"
    __table_args__ = (UniqueConstraint("user_id", "kind", "name_key"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    # genre | mood | style
    kind: Mapped[str] = mapped_column(String(8))
    name: Mapped[str] = mapped_column(String(100))
    # Folded name: one term per spelling regardless of case and spacing.
    name_key: Mapped[str] = mapped_column(String(100))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class RadioStation(Base):
    __tablename__ = "radio_stations"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(200))
    stream_url: Mapped[str] = mapped_column(String(2000))
    homepage: Mapped[str | None] = mapped_column(String(2000))
    image_url: Mapped[str | None] = mapped_column(String(2000))
    country_code: Mapped[str | None] = mapped_column(String(2))
    language: Mapped[str | None] = mapped_column(String(60))
    latitude: Mapped[float | None] = mapped_column(Float)
    longitude: Mapped[float | None] = mapped_column(Float)
    bitrate: Mapped[int | None] = mapped_column(Integer)
    codec: Mapped[str | None] = mapped_column(String(20))
    description: Mapped[str | None] = mapped_column(Text)
    favourite: Mapped[bool] = mapped_column(Boolean, server_default="false")
    mood_id: Mapped[int | None] = mapped_column(ForeignKey("vocab_terms.id", ondelete="SET NULL"))
    style_id: Mapped[int | None] = mapped_column(ForeignKey("vocab_terms.id", ondelete="SET NULL"))
    # Broadcast hours as "HH:MM" in `time_zone`; always_live overrides them.
    live_from: Mapped[str | None] = mapped_column(String(5))
    live_to: Mapped[str | None] = mapped_column(String(5))
    always_live: Mapped[bool] = mapped_column(Boolean, server_default="false")
    time_zone: Mapped[str | None] = mapped_column(String(64))
    radio_browser_uuid: Mapped[str | None] = mapped_column(String(36))
    # Radio Browser's click count when the station was added (popularity tier).
    click_count: Mapped[int | None] = mapped_column(Integer)
    # Last ICY StreamTitle seen by the stream relay.
    now_playing: Mapped[str | None] = mapped_column(String(500))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class StationGenre(Base):
    __tablename__ = "radio_station_genres"

    station_id: Mapped[int] = mapped_column(
        ForeignKey("radio_stations.id", ondelete="CASCADE"), primary_key=True
    )
    term_id: Mapped[int] = mapped_column(
        ForeignKey("vocab_terms.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    position: Mapped[int] = mapped_column(Integer, server_default="0")


class Mix(Base):
    __tablename__ = "mixes"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    url: Mapped[str] = mapped_column(String(2000))
    # soundcloud | mixcloud | youtube | other
    source: Mapped[str] = mapped_column(String(16))
    title: Mapped[str] = mapped_column(String(300))
    artist: Mapped[str | None] = mapped_column(String(200))
    # The radio show or event it came from.
    show: Mapped[str | None] = mapped_column(String(200))
    image_url: Mapped[str | None] = mapped_column(String(2000))
    released: Mapped[date | None] = mapped_column(Date)
    description: Mapped[str | None] = mapped_column(Text)
    favourite: Mapped[bool] = mapped_column(Boolean, server_default="false")
    mood_id: Mapped[int | None] = mapped_column(ForeignKey("vocab_terms.id", ondelete="SET NULL"))
    style_id: Mapped[int | None] = mapped_column(ForeignKey("vocab_terms.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class MixGenre(Base):
    __tablename__ = "mix_genres"

    mix_id: Mapped[int] = mapped_column(
        ForeignKey("mixes.id", ondelete="CASCADE"), primary_key=True
    )
    term_id: Mapped[int] = mapped_column(
        ForeignKey("vocab_terms.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    position: Mapped[int] = mapped_column(Integer, server_default="0")


class MixTrack(Base):
    """One tracklist row; the timestamp is optional."""

    __tablename__ = "mix_tracks"

    id: Mapped[int] = mapped_column(primary_key=True)
    mix_id: Mapped[int] = mapped_column(ForeignKey("mixes.id", ondelete="CASCADE"), index=True)
    position: Mapped[int] = mapped_column(Integer)
    artist: Mapped[str | None] = mapped_column(String(300))
    title: Mapped[str | None] = mapped_column(String(300))
    at_seconds: Mapped[int | None] = mapped_column(Integer)


# --- SoundCloud feed (the Mixes tab's Feed view) ------------------------------------------------


class SoundCloudConfig(Base):
    """A user's SoundCloud app credentials. The secret and the cached tokens are stored only
    encrypted and never leave the server."""

    __tablename__ = "soundcloud_configs"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), unique=True)
    client_id: Mapped[str] = mapped_column(String(200))
    client_secret_enc: Mapped[str] = mapped_column(Text)
    secret_last4: Mapped[str] = mapped_column(String(4))
    access_token_enc: Mapped[str | None] = mapped_column(Text)
    refresh_token_enc: Mapped[str | None] = mapped_column(Text)
    token_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # The last feed refresh: when it ended and what it wants the user to know.
    refreshed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    notes: Mapped[list[str]] = mapped_column(JSONB, server_default=text("'[]'::jsonb"))
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class SoundCloudFollow(Base):
    """A SoundCloud account whose uploads the feed shows."""

    __tablename__ = "soundcloud_follows"
    __table_args__ = (UniqueConstraint("user_id", "sc_urn"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    # SoundCloud's user URN, "soundcloud:users:123".
    sc_urn: Mapped[str] = mapped_column(String(100))
    username: Mapped[str] = mapped_column(String(200))
    permalink_url: Mapped[str | None] = mapped_column(String(2000))
    avatar_url: Mapped[str | None] = mapped_column(String(2000))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class SoundCloudUpload(Base):
    """One upload of a followed account, as the last feed refresh saw it."""

    __tablename__ = "soundcloud_uploads"
    __table_args__ = (UniqueConstraint("user_id", "sc_urn"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    # Deleting the follow (unfollowing) deletes its uploads.
    follow_id: Mapped[int] = mapped_column(
        ForeignKey("soundcloud_follows.id", ondelete="CASCADE"), index=True
    )
    # SoundCloud's track URN, "soundcloud:tracks:123".
    sc_urn: Mapped[str] = mapped_column(String(100))
    title: Mapped[str] = mapped_column(String(500))
    permalink_url: Mapped[str] = mapped_column(String(2000))
    artwork_url: Mapped[str | None] = mapped_column(String(2000))
    uploaded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), index=True)
    duration_ms: Mapped[int | None] = mapped_column(BigInteger)
    genre: Mapped[str | None] = mapped_column(String(200))
    tag_list: Mapped[str | None] = mapped_column(Text)
    description: Mapped[str | None] = mapped_column(Text)
    playback_count: Mapped[int | None] = mapped_column(BigInteger)
    likes_count: Mapped[int | None] = mapped_column(BigInteger)
    fetched_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )
