"""assistant pictures, and pinned conversations (PROJECT.md decision 190)

Revision ID: a81d5c60e2f7
Revises: f3a7c2e91b54
Create Date: 2026-12-25 13:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a81d5c60e2f7"
down_revision: str | Sequence[str] | None = "f3a7c2e91b54"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        "assistant_images",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("message_id", sa.Integer(), nullable=False),
        sa.Column("data", sa.LargeBinary(), nullable=False),
        sa.ForeignKeyConstraint(["message_id"], ["assistant_messages.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_assistant_images_message_id", "assistant_images", ["message_id"])
    op.add_column(
        "assistant_conversations",
        sa.Column("pinned", sa.Boolean(), server_default=sa.text("false"), nullable=False),
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_column("assistant_conversations", "pinned")
    op.drop_index("ix_assistant_images_message_id", table_name="assistant_images")
    op.drop_table("assistant_images")
