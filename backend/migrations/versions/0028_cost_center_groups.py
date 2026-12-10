"""Agrupamentos de centros e títulos sem centro específico."""

from alembic import op

revision = "0028"
down_revision = "0027"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""CREATE TABLE cost_center_groups (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id uuid NOT NULL REFERENCES organizations(id),
        code text NOT NULL, name text NOT NULL CHECK(length(trim(name))>0),
        active boolean NOT NULL DEFAULT true,
        UNIQUE(organization_id,code), UNIQUE(id,organization_id))""")
    op.execute(
        "CREATE UNIQUE INDEX uq_cost_center_group_name ON cost_center_groups(organization_id,lower(trim(name)))"
    )
    for table in ("cost_centers", "planned_entries"):
        op.execute(f"ALTER TABLE {table} ADD COLUMN cost_center_group_id uuid")
        op.execute(
            f"ALTER TABLE {table} ADD CONSTRAINT fk_{table}_cc_group FOREIGN KEY(cost_center_group_id,organization_id) REFERENCES cost_center_groups(id,organization_id)"
        )
        op.execute(
            f"CREATE INDEX ix_{table}_cc_group ON {table}(organization_id,cost_center_group_id)"
        )


def downgrade():
    op.execute("ALTER TABLE planned_entries DROP COLUMN cost_center_group_id")
    op.execute("ALTER TABLE cost_centers DROP COLUMN cost_center_group_id")
    op.drop_table("cost_center_groups")
