"""Datas previstas de caixa separadas dos vencimentos originais."""

from alembic import op

revision = "0018"
down_revision = "0017"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        CREATE TABLE cash_entry_dates (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            organization_id uuid NOT NULL REFERENCES organizations(id),
            entry_id uuid NOT NULL REFERENCES planned_entries(id),
            expected_on date NOT NULL,
            reason text NOT NULL CHECK(length(trim(reason)) >= 3),
            request_key uuid NOT NULL,
            payload_hash text NOT NULL,
            actor_id uuid NOT NULL REFERENCES users(id),
            created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            UNIQUE(organization_id,request_key,entry_id)
        );
        CREATE INDEX cash_dates_latest ON cash_entry_dates(organization_id,entry_id,created_at DESC);
        CREATE TRIGGER preserve_cash_dates BEFORE UPDATE OR DELETE ON cash_entry_dates
        FOR EACH ROW EXECUTE FUNCTION reject_historical_write();
    """)


def downgrade():
    op.execute("DROP TABLE cash_entry_dates")
