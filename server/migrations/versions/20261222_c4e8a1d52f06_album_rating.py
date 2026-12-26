"""album ratings (PROJECT.md decision 167)

Revision ID: c4e8a1d52f06
Revises: b3d9f1a7c284
Create Date: 2026-12-22 12:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "c4e8a1d52f06"
down_revision: str | Sequence[str] | None = "b3d9f1a7c284"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.add_column("personal_metadata", sa.Column("album_rating", sa.SmallInteger(), nullable=True))


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_column("personal_metadata", "album_rating")
