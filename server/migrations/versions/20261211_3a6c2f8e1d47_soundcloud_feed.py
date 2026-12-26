"""soundcloud feed: per-user SoundCloud credentials, followed accounts and their uploads

Revision ID: 3a6c2f8e1d47
Revises: 7d3b9e41c2a8
Create Date: 2026-12-11 12:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "3a6c2f8e1d47"
down_revision: str | Sequence[str] | None = "7d3b9e41c2a8"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        "soundcloud_configs",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("client_id", sa.String(length=200), nullable=False),
        sa.Column("client_secret_enc", sa.Text(), nullable=False),
        sa.Column("secret_last4", sa.String(length=4), nullable=False),
        sa.Column("access_token_enc", sa.Text(), nullable=True),
        sa.Column("refresh_token_enc", sa.Text(), nullable=True),
        sa.Column("token_expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("refreshed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "notes",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_id"),
    )
    op.create_table(
        "soundcloud_follows",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("sc_urn", sa.String(length=100), nullable=False),
        sa.Column("username", sa.String(length=200), nullable=False),
        sa.Column("permalink_url", sa.String(length=2000), nullable=True),
        sa.Column("avatar_url", sa.String(length=2000), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_id", "sc_urn"),
    )
    op.create_index("ix_soundcloud_follows_user_id", "soundcloud_follows", ["user_id"])
    op.create_table(
        "soundcloud_uploads",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("follow_id", sa.Integer(), nullable=False),
        sa.Column("sc_urn", sa.String(length=100), nullable=False),
        sa.Column("title", sa.String(length=500), nullable=False),
        sa.Column("permalink_url", sa.String(length=2000), nullable=False),
        sa.Column("artwork_url", sa.String(length=2000), nullable=True),
        sa.Column("uploaded_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("duration_ms", sa.BigInteger(), nullable=True),
        sa.Column("genre", sa.String(length=200), nullable=True),
        sa.Column("tag_list", sa.Text(), nullable=True),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("playback_count", sa.BigInteger(), nullable=True),
        sa.Column("likes_count", sa.BigInteger(), nullable=True),
        sa.Column(
            "fetched_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(["follow_id"], ["soundcloud_follows.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_id", "sc_urn"),
    )
    op.create_index("ix_soundcloud_uploads_user_id", "soundcloud_uploads", ["user_id"])
    op.create_index("ix_soundcloud_uploads_follow_id", "soundcloud_uploads", ["follow_id"])
    op.create_index("ix_soundcloud_uploads_uploaded_at", "soundcloud_uploads", ["uploaded_at"])


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_index("ix_soundcloud_uploads_uploaded_at", table_name="soundcloud_uploads")
    op.drop_index("ix_soundcloud_uploads_follow_id", table_name="soundcloud_uploads")
    op.drop_index("ix_soundcloud_uploads_user_id", table_name="soundcloud_uploads")
    op.drop_table("soundcloud_uploads")
    op.drop_index("ix_soundcloud_follows_user_id", table_name="soundcloud_follows")
    op.drop_table("soundcloud_follows")
    op.drop_table("soundcloud_configs")
