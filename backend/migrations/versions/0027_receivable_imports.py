"""Carteiras externas preservadas sem fabricar movimentos bancários."""

from alembic import op

revision = "0027"
down_revision = "0026"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""CREATE TABLE receivable_import_batches (
        id uuid PRIMARY KEY, organization_id uuid NOT NULL REFERENCES organizations(id),
        source text NOT NULL, file_name text NOT NULL, file_hash text NOT NULL,
        payload_hash text NOT NULL, actor_id uuid NOT NULL REFERENCES users(id),
        summary_json jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE(organization_id,source,payload_hash))""")
    op.execute("""CREATE TABLE receivable_import_rows (
        entry_id uuid PRIMARY KEY REFERENCES planned_entries(id),
        batch_id uuid NOT NULL REFERENCES receivable_import_batches(id),
        organization_id uuid NOT NULL REFERENCES organizations(id),
        source text NOT NULL, source_key text NOT NULL, source_hash text NOT NULL,
        source_row integer NOT NULL, source_status text NOT NULL,
        original_amount numeric(18,2) NOT NULL CHECK(original_amount>0),
        received_amount numeric(18,2) NOT NULL CHECK(received_amount>=0),
        outstanding_amount numeric(18,2) NOT NULL CHECK(outstanding_amount>=0),
        applied_discount numeric(18,2) NOT NULL CHECK(applied_discount>=0),
        applied_surcharge numeric(18,2) NOT NULL CHECK(applied_surcharge>=0),
        finished boolean NOT NULL, competence_on date NOT NULL,
        received_on date, snapshot_json jsonb NOT NULL,
        UNIQUE(organization_id,source,source_key))""")
    for table in ("receivable_import_batches", "receivable_import_rows"):
        op.execute(
            f"CREATE TRIGGER preserve_history BEFORE UPDATE OR DELETE ON {table} FOR EACH ROW EXECUTE FUNCTION reject_historical_write()"
        )


def downgrade():
    op.execute("DROP TABLE receivable_import_rows")
    op.execute("DROP TABLE receivable_import_batches")
