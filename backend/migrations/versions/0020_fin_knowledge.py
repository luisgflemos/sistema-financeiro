"""Ensinamentos de negócio confirmados pelo operador."""

from alembic import op

revision = "0020"
down_revision = "0019"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        CREATE TABLE fin_knowledge (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            organization_id uuid NOT NULL REFERENCES organizations(id),
            payload jsonb NOT NULL,
            enabled boolean NOT NULL DEFAULT true,
            version integer NOT NULL DEFAULT 1 CHECK(version > 0),
            request_key uuid NOT NULL,
            payload_hash text NOT NULL,
            actor_id uuid NOT NULL REFERENCES users(id),
            created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            UNIQUE(organization_id,request_key)
        );
        CREATE INDEX fin_knowledge_org ON fin_knowledge(organization_id,enabled);
    """)


def downgrade():
    op.execute("DROP TABLE fin_knowledge")
