"""Add recoverable strategy definitions, separate from orders and quotes."""
from alembic import op
from app.strategy_templates import StrategyTemplate
revision = '0008_strategy_templates'
down_revision = '0007_trade_plans'
branch_labels = None
depends_on = None


def upgrade():
    StrategyTemplate.__table__.create(op.get_bind(), checkfirst=True)


def downgrade():
    raise RuntimeError('Saved strategy definitions are preserved; use a verified recovery plan.')
