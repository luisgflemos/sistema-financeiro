"""Premissas de projeção revisadas pelo usuário, com eventos imutáveis."""

from alembic import op

revision = "0019"
down_revision = "0018"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        CREATE TABLE cash_projection_rules (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            organization_id uuid NOT NULL REFERENCES organizations(id),
            scenario text NOT NULL CHECK(scenario IN ('base','conservative','optimistic')),
            payload jsonb NOT NULL,
            request_key uuid NOT NULL,
            payload_hash text NOT NULL,
            actor_id uuid NOT NULL REFERENCES users(id),
            created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            UNIQUE(organization_id,request_key)
        );
        CREATE INDEX cash_rules_org ON cash_projection_rules(organization_id,scenario,created_at);
        CREATE TRIGGER preserve_cash_rules BEFORE UPDATE OR DELETE ON cash_projection_rules
        FOR EACH ROW EXECUTE FUNCTION reject_historical_write();
    """)


def downgrade():
    op.execute("DROP TABLE cash_projection_rules")
