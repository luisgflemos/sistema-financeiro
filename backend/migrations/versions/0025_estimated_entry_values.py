"""Explicit operator flag for approximate planned values."""

from alembic import op

revision = "0025"
down_revision = "0024"
branch_labels = None
depends_on = None


def upgrade():
    op.execute(
        "ALTER TABLE planned_entries ADD COLUMN estimated_value boolean NOT NULL DEFAULT false"
    )


def downgrade():
    op.execute("ALTER TABLE planned_entries DROP COLUMN estimated_value")
