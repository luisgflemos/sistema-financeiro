"""Versioned allocation criteria and immutable distribution snapshots."""

from alembic import op

revision = "0024"
down_revision = "0023"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        CREATE TABLE allocation_rules (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            organization_id uuid NOT NULL REFERENCES organizations(id),
            category_id uuid NOT NULL REFERENCES categories(id),
            subcategory_id uuid REFERENCES subcategories(id),
            source_center_id uuid NOT NULL REFERENCES cost_centers(id),
            active boolean NOT NULL DEFAULT true,
            version integer NOT NULL CHECK(version>0),
            config jsonb NOT NULL,
            updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
        );
        CREATE UNIQUE INDEX allocation_rule_scope ON allocation_rules
            (organization_id,category_id,coalesce(subcategory_id,'00000000-0000-0000-0000-000000000000'::uuid),source_center_id) WHERE active;
        CREATE TABLE allocation_rule_versions (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            rule_id uuid NOT NULL REFERENCES allocation_rules(id),
            version integer NOT NULL, config jsonb NOT NULL,
            actor_id uuid NOT NULL REFERENCES users(id),
            created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            UNIQUE(rule_id,version)
        );
        CREATE TABLE allocation_batches (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            organization_id uuid NOT NULL REFERENCES organizations(id),
            request_key uuid NOT NULL, payload_hash text NOT NULL,
            count integer NOT NULL, actor_id uuid NOT NULL REFERENCES users(id),
            created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            UNIQUE(organization_id,request_key)
        );
        CREATE TABLE allocation_applications (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sequence bigserial UNIQUE,
            organization_id uuid NOT NULL REFERENCES organizations(id),
            identification_id uuid NOT NULL REFERENCES transaction_identifications(id),
            source_allocation_id uuid REFERENCES receipt_allocations(id),
            rule_version_id uuid NOT NULL REFERENCES allocation_rule_versions(id),
            batch_id uuid REFERENCES allocation_batches(id),
            amount numeric(18,2) NOT NULL CHECK(amount>0),
            snapshot jsonb NOT NULL, shares jsonb NOT NULL CHECK(jsonb_typeof(shares)='array' AND jsonb_array_length(shares)>0),
            actor_id uuid NOT NULL REFERENCES users(id),
            created_at timestamptz NOT NULL DEFAULT clock_timestamp()
        );
        CREATE INDEX allocation_source ON allocation_applications(identification_id,source_allocation_id,sequence DESC);
        CREATE TABLE allocation_reversals (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            application_id uuid NOT NULL UNIQUE REFERENCES allocation_applications(id),
            organization_id uuid NOT NULL REFERENCES organizations(id),
            reason text NOT NULL CHECK(length(trim(reason))>0),
            actor_id uuid NOT NULL REFERENCES users(id),
            created_at timestamptz NOT NULL DEFAULT clock_timestamp()
        );
        ALTER VIEW managerial_identifications RENAME TO base_managerial_identifications;
        CREATE VIEW managerial_identifications AS
        SELECT i.id,i.transaction_id,i.organization_id,i.version,i.party_id,i.category_id,i.subcategory_id,
            CASE WHEN r.application_id IS NOT NULL OR a.id IS NULL THEN i.cost_center_id ELSE s.center_id END AS cost_center_id,
            i.movement_kind,i.notes,i.method,i.actor_id,i.created_at,i.customer_group_id,
            CASE WHEN r.application_id IS NOT NULL OR a.id IS NULL THEN i.allocated_amount ELSE s.amount END AS allocated_amount,
            CASE WHEN r.application_id IS NOT NULL OR a.id IS NULL THEN i.allocation_id ELSE s.id END AS allocation_id,
            CASE WHEN r.application_id IS NULL THEN a.id ELSE NULL::uuid END AS rateio_application_id
        FROM base_managerial_identifications i
        LEFT JOIN LATERAL (
            SELECT x.* FROM allocation_applications x WHERE x.identification_id=i.id
            AND x.source_allocation_id IS NOT DISTINCT FROM i.allocation_id ORDER BY x.sequence DESC LIMIT 1
        ) a ON true
        LEFT JOIN allocation_reversals r ON r.application_id=a.id
        LEFT JOIN LATERAL jsonb_to_recordset(CASE WHEN r.application_id IS NULL THEN a.shares ELSE NULL END)
            AS s(id uuid,center_id uuid,amount numeric) ON true;
        CREATE FUNCTION validate_allocation_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
        DECLARE original numeric; total numeric; part record;
        BEGIN
            SELECT coalesce(i.allocated_amount,t.amount) INTO original
            FROM base_managerial_identifications i JOIN active_bank_transactions t ON t.id=i.transaction_id
            WHERE i.id=NEW.identification_id AND i.organization_id=NEW.organization_id
            AND i.allocation_id IS NOT DISTINCT FROM NEW.source_allocation_id AND i.movement_kind='NORMAL';
            IF original IS NULL OR original<>NEW.amount THEN RAISE EXCEPTION 'Origem ou valor de rateio inválido'; END IF;
            SELECT sum((x->>'amount')::numeric) INTO total FROM jsonb_array_elements(NEW.shares) x;
            IF total<>original THEN RAISE EXCEPTION 'Rateio deve fechar o valor original'; END IF;
            FOR part IN SELECT * FROM jsonb_to_recordset(NEW.shares) AS s(id uuid,center_id uuid,amount numeric) LOOP
                IF part.id IS NULL OR part.amount<=0 OR part.amount<>round(part.amount,2) OR NOT EXISTS
                    (SELECT 1 FROM cost_centers c WHERE c.id=part.center_id AND c.organization_id=NEW.organization_id)
                THEN RAISE EXCEPTION 'Parcela de rateio inválida'; END IF;
            END LOOP;
            IF NOT EXISTS (SELECT 1 FROM allocation_rule_versions v JOIN allocation_rules q ON q.id=v.rule_id
                WHERE v.id=NEW.rule_version_id AND q.organization_id=NEW.organization_id)
            THEN RAISE EXCEPTION 'Regra de outra organização'; END IF;
            RETURN NEW;
        END $$;
        CREATE TRIGGER validate_snapshot BEFORE INSERT ON allocation_applications FOR EACH ROW EXECUTE FUNCTION validate_allocation_snapshot();
    """)
    for table in (
        "allocation_rule_versions",
        "allocation_batches",
        "allocation_applications",
        "allocation_reversals",
    ):
        op.execute(
            f"CREATE TRIGGER preserve_history BEFORE UPDATE OR DELETE ON {table} FOR EACH ROW EXECUTE FUNCTION reject_historical_write()"
        )


def downgrade():
    op.execute("DROP VIEW managerial_identifications")
    op.execute("ALTER VIEW base_managerial_identifications RENAME TO managerial_identifications")
    op.execute(
        "DROP TABLE allocation_reversals,allocation_applications,allocation_batches,allocation_rule_versions,allocation_rules"
    )
    op.execute("DROP FUNCTION validate_allocation_snapshot()")
