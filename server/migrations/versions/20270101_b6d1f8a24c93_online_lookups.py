"""answers of online lookups: lyrics, biographies, similar artists (PROJECT.md decisions 237, 238)

Revision ID: b6d1f8a24c93
Revises: a4c7e19b52d8
Create Date: 2027-01-01 17:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "b6d1f8a24c93"
down_revision: str | Sequence[str] | None = "a4c7e19b52d8"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        "online_lookups",
        sa.Column("kind", sa.String(length=16), nullable=False),
        sa.Column("key", sa.String(length=64), nullable=False),
        sa.Column("data", postgresql.JSONB(none_as_null=True), nullable=True),
        sa.Column("fetched_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("kind", "key"),
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_table("online_lookups")
