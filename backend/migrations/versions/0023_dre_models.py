"""Modelos de DRE definidos pelo usuário."""

from alembic import op

revision = "0023"
down_revision = "0022"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        CREATE TABLE dre_models (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            organization_id uuid NOT NULL REFERENCES organizations(id),
            name text NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 100),
            config jsonb NOT NULL,
            version integer NOT NULL DEFAULT 1 CHECK(version>0),
            actor_id uuid NOT NULL REFERENCES users(id),
            created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
        );
        CREATE UNIQUE INDEX dre_model_name ON dre_models(organization_id,lower(name));
    """)


def downgrade():
    op.execute("DROP TABLE dre_models")
