"""playlists that number their albums (PROJECT.md decision 243)

Revision ID: c8e2a5d37f16
Revises: b6d1f8a24c93
Create Date: 2027-01-01 21:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "c8e2a5d37f16"
down_revision: str | Sequence[str] | None = "b6d1f8a24c93"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.add_column(
        "playlists",
        sa.Column("ranked", sa.Boolean(), server_default=sa.text("false"), nullable=False),
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_column("playlists", "ranked")
