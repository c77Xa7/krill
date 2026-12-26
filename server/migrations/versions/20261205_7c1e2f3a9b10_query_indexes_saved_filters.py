"""query indexes and saved filters (T3.4, T3.7)

Revision ID: 7c1e2f3a9b10
Revises: 20e85d27a6f1
Create Date: 2026-12-05 00:30:00

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "7c1e2f3a9b10"
down_revision: str | Sequence[str] | None = "20e85d27a6f1"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TRGM = ("title", "artist", "album", "album_artist")
# Sort keys exactly as app/library/query.py builds them, with id as the tiebreak.
SORT_INDEXES = {
    "ix_tracks_sort_default": "lower(coalesce(artist, '')), lower(coalesce(album, '')), "
    "coalesce(disc_no, -1), coalesce(track_no, -1), id",
    "ix_tracks_sort_title": "lower(coalesce(title, '')), id",
    "ix_tracks_sort_album": "lower(coalesce(album, '')), id",
    "ix_tracks_sort_album_artist": "lower(coalesce(album_artist, '')), id",
    "ix_tracks_sort_year": "coalesce(year, -1), id",
    "ix_tracks_sort_added": "created_at, id",
}


def upgrade() -> None:
    op.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm")
    for col in TRGM:
        op.create_index(
            f"ix_tracks_trgm_{col}",
            "tracks",
            [col],
            postgresql_using="gin",
            postgresql_ops={col: "gin_trgm_ops"},
        )
    for name, cols in SORT_INDEXES.items():
        op.execute(f"CREATE INDEX {name} ON tracks ({cols})")
    op.create_table(
        "saved_filters",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("query", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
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
        sa.UniqueConstraint("user_id", "name"),
    )
    op.create_index("ix_saved_filters_user_id", "saved_filters", ["user_id"])


def downgrade() -> None:
    op.drop_index("ix_saved_filters_user_id", table_name="saved_filters")
    op.drop_table("saved_filters")
    for name in SORT_INDEXES:
        op.execute(f"DROP INDEX IF EXISTS {name}")
    for col in TRGM:
        op.drop_index(f"ix_tracks_trgm_{col}", table_name="tracks")
    # pg_trgm stays installed: other objects may use it.
