"""Add separate planning notes without changing the trading ledger."""
from alembic import op
from app.trade_plans import TradePlan
revision = '0007_trade_plans'
down_revision = '0006_private_broker_auth'
branch_labels = None
depends_on = None


def upgrade():
    TradePlan.__table__.create(op.get_bind(), checkfirst=True)


def downgrade():
    raise RuntimeError('Planning notes are preserved; use a verified recovery plan.')
