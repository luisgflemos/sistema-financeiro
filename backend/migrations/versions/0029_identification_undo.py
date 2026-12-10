"""Desfazimentos explícitos, sem apagar classificações anteriores."""

from alembic import op

revision = "0029"
down_revision = "0028"
branch_labels = None
depends_on = None


def upgrade():
    op.execute(
        "ALTER TABLE transaction_identifications DROP CONSTRAINT transaction_identifications_method_check"
    )
    op.execute(
        "ALTER TABLE transaction_identifications ADD CONSTRAINT transaction_identifications_method_check CHECK(method IN ('OPERATOR','AI_CONFIRMED','PATTERN','UNDONE'))"
    )
    op.execute(
        "CREATE INDEX ix_identification_operator_recent ON transaction_identifications(organization_id,actor_id,created_at DESC,id DESC) WHERE method IN ('OPERATOR','AI_CONFIRMED')"
    )
    # Views are layered; replacing the base leaves the allocation view intact.
    op.execute("""CREATE OR REPLACE VIEW base_managerial_identifications AS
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
        WHERE i.method<>'UNDONE' AND i.version=(SELECT max(v.version) FROM transaction_identifications v WHERE v.transaction_id=i.transaction_id)
    """)


def downgrade():
    # A downgrade must also preserve append-only history.
    op.execute("DROP INDEX ix_identification_operator_recent")
    op.execute(
        "ALTER TABLE transaction_identifications DROP CONSTRAINT transaction_identifications_method_check"
    )
    op.execute(
        "ALTER TABLE transaction_identifications ADD CONSTRAINT transaction_identifications_method_check CHECK(method IN ('OPERATOR','AI_CONFIRMED','PATTERN')) NOT VALID"
    )
