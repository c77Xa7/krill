"""profiles: read only, read and edit, or read, edit and delete (PROJECT.md decision 192)

Revision ID: d92f6a30c5e1
Revises: c7e4b1d92f38
Create Date: 2026-12-25 18:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "d92f6a30c5e1"
down_revision: str | Sequence[str] | None = "c7e4b1d92f38"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.add_column(
        "users", sa.Column("access", sa.String(16), server_default="read", nullable=False)
    )
    op.execute("UPDATE users SET access = 'delete' WHERE can_manage")
    op.drop_column("users", "can_manage")


def downgrade() -> None:
    """Downgrade schema."""
    op.add_column(
        "users",
        sa.Column("can_manage", sa.Boolean(), server_default=sa.text("false"), nullable=False),
    )
    op.execute("UPDATE users SET can_manage = true WHERE access = 'delete'")
    op.drop_column("users", "access")
