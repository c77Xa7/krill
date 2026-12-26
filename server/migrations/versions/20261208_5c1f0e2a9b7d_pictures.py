"""pictures: label images become pictures for artists and labels

Revision ID: 5c1f0e2a9b7d
Revises: 414ee531f53a
Create Date: 2026-12-08 10:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "5c1f0e2a9b7d"
down_revision: str | Sequence[str] | None = "414ee531f53a"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.rename_table("label_images", "pictures")
    op.execute("ALTER SEQUENCE label_images_id_seq RENAME TO pictures_id_seq")
    op.execute("ALTER INDEX label_images_pkey RENAME TO pictures_pkey")
    op.execute(
        "ALTER TABLE pictures RENAME CONSTRAINT label_images_user_id_fkey TO pictures_user_id_fkey"
    )
    op.drop_constraint("label_images_user_id_name_key_key", "pictures", type_="unique")
    op.add_column(
        "pictures", sa.Column("kind", sa.String(length=16), server_default="label", nullable=False)
    )
    op.add_column(
        "pictures",
        sa.Column("source", sa.String(length=16), server_default="upload", nullable=False),
    )
    op.alter_column("pictures", "kind", server_default=None)
    op.alter_column("pictures", "source", server_default=None)
    op.create_unique_constraint(
        "pictures_user_id_kind_name_key_key", "pictures", ["user_id", "kind", "name_key"]
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.execute("DELETE FROM pictures WHERE kind <> 'label'")
    op.drop_constraint("pictures_user_id_kind_name_key_key", "pictures", type_="unique")
    op.drop_column("pictures", "source")
    op.drop_column("pictures", "kind")
    op.create_unique_constraint(
        "label_images_user_id_name_key_key", "pictures", ["user_id", "name_key"]
    )
    op.execute(
        "ALTER TABLE pictures RENAME CONSTRAINT pictures_user_id_fkey TO label_images_user_id_fkey"
    )
    op.execute("ALTER INDEX pictures_pkey RENAME TO label_images_pkey")
    op.execute("ALTER SEQUENCE pictures_id_seq RENAME TO label_images_id_seq")
    op.rename_table("pictures", "label_images")
