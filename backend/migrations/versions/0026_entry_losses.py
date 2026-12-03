"""Audited non-cash loss of a receivable balance."""

from alembic import op

revision = "0026"
down_revision = "0025"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        ALTER TABLE planned_entries
          ADD COLUMN loss_amount numeric(18,2) NOT NULL DEFAULT 0,
          ADD COLUMN loss_reason text,
          ADD COLUMN loss_on timestamptz,
          ADD CONSTRAINT planned_entry_loss_valid CHECK (
            (loss_amount=0 AND loss_reason IS NULL AND loss_on IS NULL)
            OR (loss_amount>0 AND direction='CREDIT' AND loss_reason IS NOT NULL
                AND length(trim(loss_reason))>=3 AND loss_on IS NOT NULL)
          );
    """)


def downgrade():
    op.execute("""ALTER TABLE planned_entries DROP CONSTRAINT planned_entry_loss_valid,
        DROP COLUMN loss_amount, DROP COLUMN loss_reason, DROP COLUMN loss_on""")
