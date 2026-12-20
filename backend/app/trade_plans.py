"""Owner notes only; never inputs to fills, accounting, recording or exports."""
from __future__ import annotations

import asyncio
from typing import Annotated
from fastapi import APIRouter, Depends, HTTPException, Path, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import ForeignKey, Integer, String, Text, Float, Boolean, select, update
from sqlalchemy.orm import Mapped, mapped_column
from .database import Base, bounded_read, get_db, iso_now
from .models import Trade
from .security import require_session, rate_limit


class TradePlan(Base):
    __tablename__ = 'trade_plans'
    trade_id: Mapped[str] = mapped_column(String(60), ForeignKey('trades.id', ondelete='RESTRICT'), primary_key=True)
    thesis: Mapped[str | None] = mapped_column(Text, nullable=True)
    setup_tag: Mapped[str | None] = mapped_column(String(80), nullable=True)
    strategy_type: Mapped[str | None] = mapped_column(String(80), nullable=True)
    planned_target: Mapped[float | None] = mapped_column(Float, nullable=True)
    planned_stop: Mapped[float | None] = mapped_column(Float, nullable=True)
    planned_max_loss: Mapped[float | None] = mapped_column(Float, nullable=True)
    confidence: Mapped[int | None] = mapped_column(Integer, nullable=True)
    plan_followed: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    mistake_tag: Mapped[str | None] = mapped_column(String(80), nullable=True)
    lesson: Mapped[str | None] = mapped_column(Text, nullable=True)
    revision: Mapped[int] = mapped_column(Integer, default=1)
    created_at: Mapped[str] = mapped_column(String(50), default=iso_now)
    updated_at: Mapped[str] = mapped_column(String(50), default=iso_now)


class PlanInput(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True, allow_inf_nan=False)
    revision: int = Field(ge=0, le=2**31-1)
    thesis: str | None = Field(default=None, max_length=4000)
    setup_tag: str | None = Field(default=None, max_length=80)
    strategy_type: str | None = Field(default=None, max_length=80)
    planned_target: float | None = Field(default=None, gt=0, le=1e12)
    planned_stop: float | None = Field(default=None, gt=0, le=1e12)
    planned_max_loss: float | None = Field(default=None, gt=0, le=1e12)
    confidence: int | None = Field(default=None, ge=1, le=5)
    plan_followed: bool | None = None
    mistake_tag: str | None = Field(default=None, max_length=80)
    lesson: str | None = Field(default=None, max_length=1000)

    @field_validator('thesis', 'setup_tag', 'strategy_type', 'mistake_tag', 'lesson')
    @classmethod
    def clean_text(cls, value):
        if value is None:
            return None
        if any(ord(char) < 32 and char != '\n' for char in value) or '\x7f' in value:
            raise ValueError('Use plain text without control characters.')
        return value.strip() or None


PLAN_FIELDS = tuple(name for name in PlanInput.model_fields if name != 'revision')
_FIELDS = PLAN_FIELDS
_NOTICE = ('Planning notes only. Target, stop and maximum loss are positive INR P&L amounts, '
           'not price triggers, broker margin, guaranteed limits or automatic exit instructions.')
router = APIRouter(prefix='/api/trades', tags=['private trade plans'], dependencies=[Depends(require_session)])
_write_lock = None


def configure(write_lock):
    global _write_lock
    _write_lock = write_lock


def _view(row, trade_id):
    return {'trade_id': trade_id, 'revision': row.revision if row else 0,
            **{key: getattr(row, key) if row else None for key in _FIELDS},
            'created_at': row.created_at if row else None,
            'updated_at': row.updated_at if row else None,
            'units': 'INR_PNL', 'planning_only': True, 'notice': _NOTICE}


def _require_trade(db, trade_id):
    row = db.execute(select(Trade.id, Trade.broker).where(Trade.id == trade_id)).first()
    if row is None:
        raise HTTPException(404, 'Trade not found. No planning record was saved.')
    return row.broker


def read_plan(db, trade_id):
    with bounded_read(db):
        _require_trade(db, trade_id)
        return _view(db.get(TradePlan, trade_id), trade_id)


def save_plan(db, trade_id, payload):
    """Single short transaction; the application writer lock is held by caller."""
    try:
        if _require_trade(db, trade_id) != 'kotak':
            raise HTTPException(409, 'This broker is retired. Historical records remain read-only.')
        row = db.get(TradePlan, trade_id)
        current = row.revision if row else 0
        if payload.revision != current:
            raise HTTPException(409, 'This plan changed on another device. Reload before saving.')
        values = payload.model_dump(exclude={'revision'})
        stamp = iso_now()
        if row is None:
            row = TradePlan(trade_id=trade_id, revision=1, created_at=stamp, updated_at=stamp, **values)
            db.add(row)
        else:
            changed = db.execute(update(TradePlan).where(TradePlan.trade_id == trade_id,
                                 TradePlan.revision == payload.revision).values(
                                     **values, revision=payload.revision + 1, updated_at=stamp))
            if changed.rowcount != 1:
                raise HTTPException(409, 'This plan changed on another device. Reload before saving.')
        db.commit()
        db.expire_all()
        return _view(db.get(TradePlan, trade_id), trade_id)
    except Exception:
        db.rollback()
        raise


TradeId = Annotated[str, Path(min_length=1, max_length=60, pattern=r'^[A-Za-z0-9_-]+$')]


@router.get('/{trade_id}/plan')
async def get_plan(trade_id: TradeId, db=Depends(get_db)):
    return await asyncio.to_thread(read_plan, db, trade_id)


@router.put('/{trade_id}/plan')
async def put_plan(trade_id: TradeId, payload: PlanInput, request: Request, db=Depends(get_db)):
    rate_limit(request, 'trade-plan-edit', limit=30, seconds=60)
    if _write_lock is None:
        raise HTTPException(503, 'Planning notes are not ready. No trading records were changed.')
    async with _write_lock:
        return await asyncio.to_thread(save_plan, db, trade_id, payload)
