"""share links: album share links under /s/ (docs/share-links.md)

Revision ID: 5cd75c57019d
Revises: 3a6c2f8e1d47
Create Date: 2026-12-11 07:54:34.759064

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "5cd75c57019d"
down_revision: str | Sequence[str] | None = "3a6c2f8e1d47"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        "share_links",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("album_id", sa.Integer(), nullable=False),
        sa.Column("token_hash", sa.String(length=64), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("max_plays", sa.Integer(), nullable=True),
        sa.Column("plays", sa.Integer(), server_default="0", nullable=False),
        sa.Column("transcode", sa.String(length=16), nullable=True),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_used_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(["album_id"], ["albums.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("token_hash"),
    )
    op.create_index(op.f("ix_share_links_album_id"), "share_links", ["album_id"], unique=False)
    op.create_index(op.f("ix_share_links_user_id"), "share_links", ["user_id"], unique=False)
    op.create_table(
        "share_link_uses",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("link_id", sa.Integer(), nullable=False),
        sa.Column(
            "at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False
        ),
        sa.Column("ip", sa.String(length=64), nullable=False),
        sa.Column("track_id", sa.Integer(), nullable=True),
        sa.ForeignKeyConstraint(["link_id"], ["share_links.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        op.f("ix_share_link_uses_link_id"), "share_link_uses", ["link_id"], unique=False
    )


def downgrade() -> None:
    """Downgrade schema. Also the way to take the feature out (docs/share-links.md)."""
    op.execute("DELETE FROM settings WHERE user_id IS NULL AND key LIKE 'share.%'")
    op.drop_index(op.f("ix_share_link_uses_link_id"), table_name="share_link_uses")
    op.drop_table("share_link_uses")
    op.drop_index(op.f("ix_share_links_user_id"), table_name="share_links")
    op.drop_index(op.f("ix_share_links_album_id"), table_name="share_links")
    op.drop_table("share_links")
