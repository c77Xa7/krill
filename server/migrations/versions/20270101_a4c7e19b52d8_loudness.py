"""measured loudness of tracks without ReplayGain tags (PROJECT.md decision 235)

Revision ID: a4c7e19b52d8
Revises: e5b8d41f7a26
Create Date: 2027-01-01 15:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a4c7e19b52d8"
down_revision: str | Sequence[str] | None = "e5b8d41f7a26"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.add_column("tracks", sa.Column("loudness", sa.Float(), nullable=True))
    op.add_column("tracks", sa.Column("loudness_peak", sa.Float(), nullable=True))
    op.add_column("tracks", sa.Column("loudness_hash", sa.String(length=64), nullable=True))


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_column("tracks", "loudness_hash")
    op.drop_column("tracks", "loudness_peak")
    op.drop_column("tracks", "loudness")
