"""new releases: albums released within a month of today, from MusicBrainz, Deezer and Apple

Revision ID: 7d3b9e41c2a8
Revises: 5c1f0e2a9b7d
Create Date: 2026-12-10 12:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "7d3b9e41c2a8"
down_revision: str | Sequence[str] | None = "5c1f0e2a9b7d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        "new_releases",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("key", sa.Text(), nullable=False),
        sa.Column("title", sa.Text(), nullable=False),
        sa.Column("artist", sa.Text(), nullable=False),
        sa.Column("artist_key", sa.Text(), nullable=False),
        sa.Column("release_date", sa.Date(), nullable=False),
        sa.Column("kind", sa.String(length=16), nullable=True),
        sa.Column("genre", sa.Text(), nullable=True),
        sa.Column("label", sa.Text(), nullable=True),
        sa.Column("track_count", sa.Integer(), nullable=True),
        sa.Column("cover_url", sa.Text(), nullable=True),
        sa.Column(
            "sources",
            postgresql.JSONB(astext_type=sa.Text()),
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
        sa.Column(
            "fetched_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("key"),
    )
    op.create_index("ix_new_releases_artist_key", "new_releases", ["artist_key"])
    op.create_index("ix_new_releases_release_date", "new_releases", ["release_date"])


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_index("ix_new_releases_release_date", table_name="new_releases")
    op.drop_index("ix_new_releases_artist_key", table_name="new_releases")
    op.drop_table("new_releases")
