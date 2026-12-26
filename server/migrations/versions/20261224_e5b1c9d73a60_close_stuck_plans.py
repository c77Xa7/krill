"""close plans whose job failed before it could (PROJECT.md decision 182)

Revision ID: e5b1c9d73a60
Revises: d7a2f4b81c39
Create Date: 2026-12-24 12:00:00.000000

"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "e5b1c9d73a60"
down_revision: str | Sequence[str] | None = "d7a2f4b81c39"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """A drive error used to end the job and leave its plan "applying" for good."""
    op.execute(
        """
        UPDATE change_plans p SET status = CASE WHEN EXISTS (
            SELECT 1 FROM change_plan_items i WHERE i.plan_id = p.id AND i.status = 'applied'
        ) THEN 'partial' ELSE 'failed' END
        FROM jobs j
        WHERE j.id = p.job_id AND p.status = 'applying' AND j.status IN ('failed', 'cancelled')
        """
    )


def downgrade() -> None:
    """Nothing to take back: the plans were over either way."""
