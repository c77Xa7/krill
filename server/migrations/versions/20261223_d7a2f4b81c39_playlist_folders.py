"""playlist folders (PROJECT.md decision 177)

Revision ID: d7a2f4b81c39
Revises: c4e8a1d52f06
Create Date: 2026-12-23 16:30:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "d7a2f4b81c39"
down_revision: str | Sequence[str] | None = "c4e8a1d52f06"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        "playlist_folders",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("name", sa.String(length=200), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_id", "name"),
    )
    op.create_index("ix_playlist_folders_user_id", "playlist_folders", ["user_id"])
    op.add_column("playlists", sa.Column("folder_id", sa.Integer(), nullable=True))
    op.create_index("ix_playlists_folder_id", "playlists", ["folder_id"])
    op.create_foreign_key(
        "playlists_folder_id_fkey",
        "playlists",
        "playlist_folders",
        ["folder_id"],
        ["id"],
        ondelete="SET NULL",
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_constraint("playlists_folder_id_fkey", "playlists", type_="foreignkey")
    op.drop_index("ix_playlists_folder_id", table_name="playlists")
    op.drop_column("playlists", "folder_id")
    op.drop_table("playlist_folders")
