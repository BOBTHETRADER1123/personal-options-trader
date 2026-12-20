"""Bounded reusable definitions, not orders or stored market prices."""
from __future__ import annotations

import asyncio
import uuid
from typing import Annotated, Literal
from fastapi import APIRouter, Depends, HTTPException, Path, Query, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import Boolean, Integer, JSON, String, func, select, update
from sqlalchemy.orm import Mapped, mapped_column
from .database import Base, bounded_read, get_db, iso_now
from .security import require_session, rate_limit

MAX_TEMPLATES = 100  # Includes recoverable removed definitions, bounding persistent growth.


class StrategyTemplate(Base):
    __tablename__ = 'saved_strategy_templates'
    id: Mapped[str] = mapped_column(String(60), primary_key=True)
    name: Mapped[str] = mapped_column(String(80))
    definition: Mapped[dict] = mapped_column(JSON)
    revision: Mapped[int] = mapped_column(Integer, default=1)
    is_deleted: Mapped[bool] = mapped_column(Boolean, default=False, index=True)
    created_at: Mapped[str] = mapped_column(String(50), default=iso_now)
    updated_at: Mapped[str] = mapped_column(String(50), default=iso_now)


class StrictInput(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True, allow_inf_nan=False)


class TemplateLeg(StrictInput):
    side: Literal['BUY', 'SELL']
    option_type: Literal['CE', 'PE', 'FUT']
    strike_offset: int = Field(ge=-100, le=100)
    lots: int = Field(ge=1, le=1000)


class TemplateDefinition(StrictInput):
    legs: list[TemplateLeg] = Field(min_length=1, max_length=20)
    expiry_policy: Literal['nearest', 'selected'] = 'selected'


class TemplateCreate(StrictInput):
    name: str = Field(min_length=1, max_length=80)
    definition: TemplateDefinition

    @field_validator('name')
    @classmethod
    def clean_name(cls, value):
        if any(ord(char) < 32 for char in value) or '\x7f' in value or not value.strip():
            raise ValueError('Use a nonempty template name without control characters.')
        return value.strip()


class TemplateUpdate(TemplateCreate):
    revision: int = Field(ge=1, le=2**31-1)


class RevisionInput(StrictInput):
    revision: int = Field(ge=1, le=2**31-1)


router = APIRouter(prefix='/api/strategy-templates', tags=['private strategy templates'], dependencies=[Depends(require_session)])
_write_lock = None


def configure(write_lock):
    global _write_lock
    _write_lock = write_lock


def _view(row):
    return {'id': row.id, 'name': row.name, 'definition': row.definition,
            'revision': row.revision, 'is_deleted': row.is_deleted,
            'created_at': row.created_at, 'updated_at': row.updated_at,
            'notice': 'Definition only. Resolve current contracts and review fresh quotes before any paper trade.'}


def list_templates(db, *, limit=25, offset=0, include_deleted=False):
    with bounded_read(db):
        query = select(StrategyTemplate)
        if not include_deleted:
            query = query.where(StrategyTemplate.is_deleted.is_(False))
        rows = list(db.scalars(query.order_by(StrategyTemplate.created_at, StrategyTemplate.id).offset(offset).limit(limit + 1)))
        count = select(func.count()).select_from(StrategyTemplate)
        if not include_deleted:
            count = count.where(StrategyTemplate.is_deleted.is_(False))
        return {'templates': [_view(row) for row in rows[:limit]], 'total': db.scalar(count),
                'next_offset': offset + limit if len(rows) > limit else None,
                'limit': limit, 'maximum_saved': MAX_TEMPLATES,
                'limit_includes_removed': True}


def mutate_template(db, action, *, payload=None, template_id=None, revision=None):
    try:
        stamp = iso_now()
        if action == 'create':
            if db.scalar(select(func.count()).select_from(StrategyTemplate)) >= MAX_TEMPLATES:
                raise HTTPException(409, 'The saved-template limit includes removed definitions. Restore and edit a removed template instead.')
            row = StrategyTemplate(id='template_' + uuid.uuid4().hex, name=payload.name,
                                   definition=payload.definition.model_dump(), revision=1,
                                   is_deleted=False, created_at=stamp, updated_at=stamp)
            db.add(row)
        else:
            row = db.get(StrategyTemplate, template_id)
            if row is None:
                raise HTTPException(404, 'Saved template not found.')
            expected = payload.revision if action == 'update' else revision
            if row.revision != expected:
                raise HTTPException(409, 'This template changed on another device. Reload before saving.')
            if action == 'update':
                if row.is_deleted:
                    raise HTTPException(409, 'Restore this removed template before editing it.')
                changes = {'name': payload.name, 'definition': payload.definition.model_dump()}
            elif action in ('delete', 'restore'):
                changes = {'is_deleted': action == 'delete'}
            else:
                raise ValueError('Unknown template action.')
            changed = db.execute(update(StrategyTemplate).where(StrategyTemplate.id == template_id,
                                 StrategyTemplate.revision == expected).values(
                                     **changes, revision=expected + 1, updated_at=stamp))
            if changed.rowcount != 1:
                raise HTTPException(409, 'This template changed on another device. Reload before saving.')
        db.commit()
        db.expire_all()
        return _view(db.get(StrategyTemplate, row.id))
    except Exception:
        db.rollback()
        raise


async def _mutate(db, request, *args, **kwargs):
    rate_limit(request, 'strategy-template-edit', limit=30, seconds=60)
    if _write_lock is None:
        raise HTTPException(503, 'Saved templates are not ready. No trading records were changed.')
    async with _write_lock:
        return await asyncio.to_thread(mutate_template, db, *args, **kwargs)


TemplateId = Annotated[str, Path(min_length=1, max_length=60, pattern=r'^[A-Za-z0-9_-]+$')]


@router.get('')
async def get_templates(limit: int = Query(25, ge=1, le=50), offset: int = Query(0, ge=0, le=MAX_TEMPLATES),
                        include_deleted: bool = False, db=Depends(get_db)):
    return await asyncio.to_thread(list_templates, db, limit=limit, offset=offset, include_deleted=include_deleted)


@router.post('', status_code=201)
async def post_template(payload: TemplateCreate, request: Request, db=Depends(get_db)):
    return await _mutate(db, request, 'create', payload=payload)


@router.patch('/{template_id}')
async def patch_template(template_id: TemplateId, payload: TemplateUpdate, request: Request, db=Depends(get_db)):
    return await _mutate(db, request, 'update', payload=payload, template_id=template_id)


@router.delete('/{template_id}')
async def delete_template(template_id: TemplateId, request: Request, revision: int = Query(ge=1, le=2**31-1), db=Depends(get_db)):
    return await _mutate(db, request, 'delete', template_id=template_id, revision=revision)


@router.post('/{template_id}/restore')
async def restore_template(template_id: TemplateId, payload: RevisionInput, request: Request, db=Depends(get_db)):
    return await _mutate(db, request, 'restore', template_id=template_id, revision=payload.revision)
