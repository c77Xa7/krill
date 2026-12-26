"""share links: download the album as a ZIP, with a limit (docs/share-links.md)

Revision ID: 8e4b7d2c6f10
Revises: 5cd75c57019d
Create Date: 2026-12-21 20:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "8e4b7d2c6f10"
down_revision: str | Sequence[str] | None = "5cd75c57019d"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    # Links made before this had no ZIP, so they get 0 (never), not NULL (no limit).
    op.add_column(
        "share_links", sa.Column("max_zips", sa.Integer(), server_default="0", nullable=True)
    )
    op.alter_column("share_links", "max_zips", server_default=None)
    op.add_column(
        "share_links", sa.Column("zips", sa.Integer(), server_default="0", nullable=False)
    )
    op.add_column(
        "share_link_uses", sa.Column("zip", sa.Boolean(), server_default="false", nullable=False)
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_column("share_link_uses", "zip")
    op.drop_column("share_links", "zips")
    op.drop_column("share_links", "max_zips")
