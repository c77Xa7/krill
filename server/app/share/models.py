"""Share link tables. Only a hash of each link's token is stored, never the token itself."""

from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, String, func
from sqlalchemy.orm import Mapped, mapped_column

from app.models import Base


class ShareLink(Base):
    __tablename__ = "share_links"

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    album_id: Mapped[int] = mapped_column(ForeignKey("albums.id", ondelete="CASCADE"), index=True)
    # SHA-256 of the URL token, hex.
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    # Track plays allowed (a stream from the start counts as one); None for no limit.
    max_plays: Mapped[int | None] = mapped_column(Integer)
    plays: Mapped[int] = mapped_column(Integer, server_default="0")
    # Visits allowed (see VIEW_LASTS in router.py); None for no limit.
    max_views: Mapped[int | None] = mapped_column(Integer)
    views: Mapped[int] = mapped_column(Integer, server_default="0")
    # Times the album may be downloaded as a ZIP: 0 for never, None for no limit. No server default
    # here: SQLAlchemy would then store that instead of an explicit None.
    max_zips: Mapped[int | None] = mapped_column(Integer)
    zips: Mapped[int] = mapped_column(Integer, server_default="0")
    # A transcode target such as "mp3-192" (app/transcode/policy.py Target.variant), or None.
    transcode: Mapped[str | None] = mapped_column(String(16))
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class ShareLinkUse(Base):
    """One use of a link: a view (track_id None), a track started, or the ZIP (`zip`)."""

    __tablename__ = "share_link_uses"

    id: Mapped[int] = mapped_column(primary_key=True)
    link_id: Mapped[int] = mapped_column(
        ForeignKey("share_links.id", ondelete="CASCADE"), index=True
    )
    at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    ip: Mapped[str] = mapped_column(String(64))
    track_id: Mapped[int | None] = mapped_column(Integer)
    zip: Mapped[bool] = mapped_column(Boolean, server_default="false")
