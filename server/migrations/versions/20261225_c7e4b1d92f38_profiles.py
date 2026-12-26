"""profiles: ways to sign in, what a profile may do, biometrics (PROJECT.md decision 191)

Revision ID: c7e4b1d92f38
Revises: a81d5c60e2f7
Create Date: 2026-12-25 16:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "c7e4b1d92f38"
down_revision: str | Sequence[str] | None = "a81d5c60e2f7"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    no = sa.text("false")
    op.add_column("users", sa.Column("is_owner", sa.Boolean(), server_default=no, nullable=False))
    op.add_column("users", sa.Column("can_manage", sa.Boolean(), server_default=no, nullable=False))
    op.add_column(
        "users", sa.Column("sign_in", sa.String(16), server_default="password", nullable=False)
    )
    op.add_column(
        "users",
        sa.Column("wrong_pins", sa.Integer(), server_default=sa.text("0"), nullable=False),
    )
    op.add_column("users", sa.Column("locked_until", sa.DateTime(timezone=True)))
    # Until now there was one account: the first.
    op.execute(
        "UPDATE users SET is_owner = true, can_manage = true WHERE id = (SELECT min(id) FROM users)"
    )
    op.create_table(
        "biometric_keys",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("credential_id", sa.String(1400), nullable=False),
        sa.Column("rp_id", sa.String(255)),
        sa.Column("public_key", sa.LargeBinary(), nullable=False),
        sa.Column("name", sa.String(128), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column("last_used_at", sa.DateTime(timezone=True)),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("credential_id"),
    )
    op.create_index("ix_biometric_keys_user_id", "biometric_keys", ["user_id"])


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_index("ix_biometric_keys_user_id", table_name="biometric_keys")
    op.drop_table("biometric_keys")
    for column in ("locked_until", "wrong_pins", "sign_in", "can_manage", "is_owner"):
        op.drop_column("users", column)
