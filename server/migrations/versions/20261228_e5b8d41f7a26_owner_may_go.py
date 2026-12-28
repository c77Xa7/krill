"""the owner may delete their profile: plans and pictures wait for the next (PROJECT.md decision 223)

Revision ID: e5b8d41f7a26
Revises: d92f6a30c5e1
Create Date: 2026-12-28 14:00:00.000000

"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "e5b8d41f7a26"
down_revision: str | Sequence[str] | None = "d92f6a30c5e1"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.alter_column("change_plans", "user_id", nullable=True)
    op.alter_column("pictures", "user_id", nullable=True)


def downgrade() -> None:
    """Downgrade schema."""
    op.execute("DELETE FROM change_plans WHERE user_id IS NULL")
    op.execute("DELETE FROM pictures WHERE user_id IS NULL")
    op.alter_column("change_plans", "user_id", nullable=False)
    op.alter_column("pictures", "user_id", nullable=False)
