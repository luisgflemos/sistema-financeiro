"""Distribuições gerenciais e baixas múltiplas sem duplicar o fato bancário."""

from alembic import op

revision = "0021"
down_revision = "0020"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        CREATE TABLE receipt_distributions (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            organization_id uuid NOT NULL REFERENCES organizations(id),
            transaction_id uuid NOT NULL REFERENCES bank_transactions(id),
            identification_id uuid NOT NULL UNIQUE REFERENCES transaction_identifications(id),
            request_key uuid NOT NULL, payload_hash text NOT NULL,
            actor_id uuid NOT NULL REFERENCES users(id),
            created_at timestamptz NOT NULL DEFAULT now(),
            UNIQUE(organization_id,request_key)
        )
    """)
    op.execute("""
        CREATE TABLE receipt_allocations (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            distribution_id uuid NOT NULL REFERENCES receipt_distributions(id),
            position integer NOT NULL CHECK(position>0),
            entry_id uuid REFERENCES planned_entries(id),
            party_id uuid REFERENCES parties(id),
            category_id uuid NOT NULL REFERENCES categories(id),
            subcategory_id uuid NOT NULL REFERENCES subcategories(id),
            cost_center_id uuid NOT NULL REFERENCES cost_centers(id),
            amount numeric(18,2) NOT NULL CHECK(amount>0),
            discount numeric(18,2) NOT NULL DEFAULT 0 CHECK(discount>=0),
            surcharge numeric(18,2) NOT NULL DEFAULT 0 CHECK(surcharge>=0),
            finish boolean NOT NULL DEFAULT false,
            review_json jsonb NOT NULL,
            UNIQUE(distribution_id,position),
            CHECK(discount=0 OR surcharge=0),
            CHECK(amount+discount-surcharge>0)
        )
    """)
    op.execute(
        "ALTER TABLE entry_settlements ADD COLUMN allocation_id uuid UNIQUE REFERENCES receipt_allocations(id)"
    )
    op.execute("CREATE INDEX receipt_transaction ON receipt_distributions(transaction_id)")
    for table in ("receipt_distributions", "receipt_allocations"):
        op.execute(
            f"CREATE TRIGGER preserve_history BEFORE UPDATE OR DELETE ON {table} FOR EACH ROW EXECUTE FUNCTION reject_historical_write()"
        )
    op.execute("""
        CREATE VIEW managerial_identifications AS
        SELECT i.id,i.transaction_id,i.organization_id,i.version,
            CASE WHEN d.id IS NULL THEN i.party_id ELSE r.party_id END AS party_id,
            CASE WHEN d.id IS NULL THEN i.category_id ELSE r.category_id END AS category_id,
            CASE WHEN d.id IS NULL THEN i.subcategory_id ELSE r.subcategory_id END AS subcategory_id,
            CASE WHEN d.id IS NULL THEN i.cost_center_id ELSE r.cost_center_id END AS cost_center_id,
            i.movement_kind,i.notes,i.method,i.actor_id,i.created_at,
            CASE WHEN d.id IS NULL THEN i.customer_group_id ELSE NULL::uuid END AS customer_group_id,
            r.amount AS allocated_amount,r.id AS allocation_id
        FROM transaction_identifications i
        LEFT JOIN receipt_distributions d ON d.identification_id=i.id
        LEFT JOIN receipt_allocations r ON r.distribution_id=d.id
        WHERE i.version=(SELECT max(v.version) FROM transaction_identifications v WHERE v.transaction_id=i.transaction_id)
    """)


def downgrade():
    op.execute("DROP VIEW managerial_identifications")
    op.execute("ALTER TABLE entry_settlements DROP COLUMN allocation_id")
    op.drop_table("receipt_allocations")
    op.drop_table("receipt_distributions")
