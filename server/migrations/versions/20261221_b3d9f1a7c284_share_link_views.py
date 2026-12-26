"""share links: a limit on views (docs/share-links.md)

Revision ID: b3d9f1a7c284
Revises: 8e4b7d2c6f10
Create Date: 2026-12-21 22:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "b3d9f1a7c284"
down_revision: str | Sequence[str] | None = "8e4b7d2c6f10"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.add_column("share_links", sa.Column("max_views", sa.Integer(), nullable=True))
    op.add_column(
        "share_links", sa.Column("views", sa.Integer(), server_default="0", nullable=False)
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_column("share_links", "views")
    op.drop_column("share_links", "max_views")
