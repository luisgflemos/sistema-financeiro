"""Diário de cobrança e vencimento original imutável."""

from alembic import op

revision = "0022"
down_revision = "0021"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        LOCK TABLE planned_entries IN ACCESS EXCLUSIVE MODE;
        ALTER TABLE cash_entry_dates
            ADD COLUMN title text NOT NULL DEFAULT 'Revisão de Fluxo de Caixa',
            ADD COLUMN source text NOT NULL DEFAULT 'CASH_FLOW'
                CHECK(source IN ('MANUAL','CASH_FLOW','BULK','LEGACY'));

        -- Recover revisions made before the original due date became immutable.
        INSERT INTO cash_entry_dates(organization_id,entry_id,expected_on,reason,
            request_key,payload_hash,actor_id,created_at,title,source)
        SELECT a.organization_id,a.entity_id,(a.new_json->>'due_on')::date,
            'Revisão de Fluxo de Caixa',
            CASE WHEN a.action='reschedule_due_date' THEN (a.new_json->>'batch')::uuid ELSE a.id END,
            'legacy-audit:' || a.id::text,a.actor_id,a.created_at,
            'Revisão de Fluxo de Caixa','LEGACY'
        FROM audit_events a JOIN planned_entries e
            ON e.id=a.entity_id AND e.organization_id=a.organization_id
        WHERE a.entity_type='planned_entries' AND a.actor_id IS NOT NULL
            AND a.action IN ('edit','reschedule_due_date')
            AND a.old_json->>'due_on' IS NOT NULL AND a.new_json->>'due_on' IS NOT NULL
            AND a.old_json->>'due_on' <> a.new_json->>'due_on'
        ON CONFLICT(organization_id,request_key,entry_id) DO NOTHING;

        WITH originals AS (
            SELECT DISTINCT ON(a.entity_id) a.entity_id,(a.old_json->>'due_on')::date AS due_on
            FROM audit_events a JOIN planned_entries e
                ON e.id=a.entity_id AND e.organization_id=a.organization_id
            WHERE a.entity_type='planned_entries' AND a.action IN ('edit','reschedule_due_date')
                AND a.old_json->>'due_on' IS NOT NULL AND a.new_json->>'due_on' IS NOT NULL
                AND a.old_json->>'due_on' <> a.new_json->>'due_on'
            ORDER BY a.entity_id,(a.old_json->>'version')::integer NULLS LAST,a.created_at,a.id
        ) UPDATE planned_entries e SET due_on=o.due_on FROM originals o WHERE e.id=o.entity_id;

        CREATE FUNCTION preserve_original_due_date() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            IF NEW.due_on IS DISTINCT FROM OLD.due_on THEN
                RAISE EXCEPTION 'Vencimento Original é imutável. Registre uma Data Revisada no Diário de Cobrança.';
            END IF;
            RETURN NEW;
        END $$;
        CREATE TRIGGER immutable_original_due_date BEFORE UPDATE ON planned_entries
            FOR EACH ROW EXECUTE FUNCTION preserve_original_due_date();
    """)


def downgrade():
    op.execute("""
        DROP TRIGGER immutable_original_due_date ON planned_entries;
        DROP FUNCTION preserve_original_due_date();
        ALTER TABLE cash_entry_dates DROP COLUMN source, DROP COLUMN title;
    """)
