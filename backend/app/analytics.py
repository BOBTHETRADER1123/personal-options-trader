"""Bounded read-only analytics from closed ledger summaries, never tick history.

No broker, account, quote, recorder, export or order operation is available here.
The caller must mount the router with the existing owner-session dependency.
"""
from __future__ import annotations

import asyncio
import copy
from collections import OrderedDict, defaultdict
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from threading import RLock
import time
from typing import Literal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from sqlalchemy import select
from sqlalchemy.orm import sessionmaker

from .database import bounded_read, get_db
from .models import Trade
from .trade_plans import TradePlan
from . import engine
from .option_chain import finish_read_transaction

IST = ZoneInfo('Asia/Kolkata')
PAGE_SIZE = 200
MAX_ROWS = 10000
MAX_SECONDS = 2.0
CACHE_SECONDS = 45
MAX_CACHE_KEYS = 16
MAX_CURVE_POINTS = 400
router = APIRouter(prefix='/api/analytics', tags=['Read-only analytics'])
_cache = OrderedDict()
_cache_lock = RLock()
_build_lock = None
_build_loop = None
_can_work = lambda: True
_rate_limit = None


def configure(*, can_work=None, rate_limit=None):
    global _can_work, _rate_limit
    if can_work is not None:
        _can_work = can_work
    _rate_limit = rate_limit


def clear_cache():
    with _cache_lock:
        _cache.clear()


def number(value):
    if value is None or isinstance(value, bool):
        return None
    try:
        result = Decimal(str(value))
    except (InvalidOperation, ValueError, TypeError):
        return None
    return result if result.is_finite() else None


def money(value):
    return float(value.quantize(Decimal('.01'), rounding=ROUND_HALF_UP))


def instant(value):
    if not isinstance(value, str):
        return None
    try:
        result = datetime.fromisoformat(value.replace('Z', '+00:00'))
    except ValueError:
        return None
    if result.tzinfo is None:
        return None
    return result.astimezone(timezone.utc)


def _label(value):
    return value.strip()[:60] if isinstance(value, str) and value.strip() else 'Unknown'


def _entry_labels(legs):
    if not isinstance(legs, list) or len(legs) > 128:
        return dict(entry_at=None, weekday='Unknown', entry_time='Unknown', dte='Unknown')
    entries = [value for leg in legs if isinstance(leg, dict) and (value := instant(leg.get('entry_at')))]
    earliest = min(entries) if entries else None
    if earliest is None:
        return dict(entry_at=None, weekday='Unknown', entry_time='Unknown', dte='Unknown')
    local = earliest.astimezone(IST)
    hour = local.hour
    band = '00:00–08:59' if hour < 9 else '09:00–11:59' if hour < 12 else '12:00–14:59' if hour < 15 else '15:00–17:59' if hour < 18 else '18:00–23:59'
    cash = bool(legs) and all(isinstance(leg, dict) and leg.get('option_type') == 'EQ' for leg in legs)
    expiries = {leg.get('expiry') for leg in legs if isinstance(leg, dict) and leg.get('option_type') != 'EQ'}
    dte = 'Not applicable' if cash else 'Mixed expiries' if len(expiries) > 1 else 'Unknown'
    if not cash and len(expiries) == 1:
        try:
            days = (date.fromisoformat(str(next(iter(expiries)))) - local.date()).days
            dte = 'Expired at entry' if days < 0 else '0 days' if days == 0 else '1–7 days' if days <= 7 else '8–30 days' if days <= 30 else '31+ days'
        except ValueError:
            pass
    return dict(entry_at=earliest.isoformat(), weekday=local.strftime('%A'), entry_time=band, dte=dte)


def _normalise(row):
    pnl = number(row.get('net_pnl'))
    closed = instant(row.get('closed_at'))
    if pnl is None or closed is None:
        return None
    followed = row.get('plan_followed')
    return dict(id=row['id'], strategy_id=row.get('strategy_id') or row.get('action_id') or row['id'],
                net_pnl=pnl, closed_at=closed.isoformat(), underlying=_label(row.get('underlying')),
                strategy_type=_label(row.get('strategy_type') or row.get('setup_tag')),
                plan_followed='Yes' if followed is True else 'No' if followed is False else 'Unknown',
                **_entry_labels(row.get('legs')))


def _statistics(rows):
    values = [row['net_pnl'] for row in rows]
    winners = [value for value in values if value > 0]
    losers = [value for value in values if value < 0]
    total = sum(values, Decimal(0))
    return dict(trades=len(values), winners=len(winners), losers=len(losers), breakeven=len(values)-len(winners)-len(losers),
                net_pnl=money(total), win_rate=money(Decimal(len(winners))*100/len(values)) if values else None,
                average_win=money(sum(winners, Decimal(0))/len(winners)) if winners else None,
                average_loss=money(sum(losers, Decimal(0))/len(losers)) if losers else None,
                expectancy=money(total/len(values)) if values else None)


def aggregate(headers, *, cutoff, now, count_definition='executions'):
    """Pure calculation; maximum input size is enforced by the page service."""
    rows = []
    invalid = outside = 0
    for header in headers:
        row = _normalise(header)
        if row is None:
            invalid += 1
        elif not cutoff <= instant(row['closed_at']) <= now:
            outside += 1
        else:
            rows.append(row)
    executions = len(rows)
    if count_definition == 'strategies':
        groups = defaultdict(list)
        for row in rows:
            groups[row['strategy_id']].append(row)
        combined = []
        for key, group in groups.items():
            latest = max(group, key=lambda row: row['closed_at'])
            merged = {**latest, 'id': key, 'net_pnl': sum((row['net_pnl'] for row in group), Decimal(0))}
            entries = [row['entry_at'] for row in group if row['entry_at']]
            merged['entry_at'] = min(entries) if entries else None
            for field in ('underlying', 'strategy_type', 'plan_followed', 'weekday', 'entry_time', 'dte'):
                labels = {row[field] for row in group}
                merged[field] = next(iter(labels)) if len(labels) == 1 else 'Mixed'
            combined.append(merged)
        rows = combined
    rows.sort(key=lambda row: (row['closed_at'], row['id']))
    summary = _statistics(rows)
    balance = peak = drawdown = Decimal(0)
    curve = [{'timestamp': cutoff.isoformat(), 'net_pnl': 0.0}]
    for row in rows:
        balance += row['net_pnl']
        peak = max(peak, balance)
        drawdown = max(drawdown, peak-balance)
        curve.append({'timestamp': row['closed_at'], 'net_pnl': money(balance)})
    summary['max_drawdown'] = money(drawdown) if rows else None
    curve_total = len(curve)
    if curve_total > MAX_CURVE_POINTS:
        indices = sorted({round(i*(curve_total-1)/(MAX_CURVE_POINTS-1)) for i in range(MAX_CURVE_POINTS)})
        curve = [curve[index] for index in indices]
    slices = {}
    for field in ('strategy_type', 'underlying', 'weekday', 'entry_time', 'dte', 'plan_followed'):
        grouped = defaultdict(list)
        for row in rows:
            grouped[row[field]].append(row)
        slices[field] = [{'label': label, **_statistics(grouped[label])} for label in sorted(grouped)]
    return dict(summary=summary, curve=curve, slices=slices,
                coverage={'included_executions': executions, 'included_counted_trades': len(rows),
                          'invalid_summary_rows': invalid, 'outside_date_range': outside,
                          'unknown_entry_timestamps': sum(row['entry_at'] is None for row in rows),
                          'curve_points_before_display_sampling': curve_total,
                          'curve_display_sampled': curve_total > MAX_CURVE_POINTS},
                count_definition=count_definition,
                scope='closed_trade_net_results_only',
                notices=['Closed-trade equity curve and drawdown; not intraday mark-to-market drawdown.',
                         'Only closed, visible records from the selected sample or genuine workspace are included.',
                         'Strategy counts group only the included closed broker executions, adding their net results.',
                         'Unknown entry timestamps and unsupplied plan metadata remain Unknown; dates are Asia/Kolkata.',
                         'Closed records without a valid timezone-aware close timestamp cannot belong to a dated result.',
                         'Entry time bands are descriptive clock ranges, not exchange-session definitions.'])


_FIELDS = ('net_pnl', 'closed_at', 'strategy_id', 'action_id', 'underlying', 'legs')


def _read_page(factory, after, *, demo, cutoff, now, limit=PAGE_SIZE):
    with factory() as db, bounded_read(db, timeout_ms=150):
        statement = select(Trade.id, *[Trade.data[field].label(field) for field in _FIELDS],
                           Trade.data['demo'].label('demo'), Trade.data['history_hidden'].label('history_hidden'),
                           TradePlan.setup_tag, TradePlan.strategy_type, TradePlan.plan_followed).outerjoin(
                               TradePlan, TradePlan.trade_id == Trade.id).where(
                                   Trade.status == 'closed',
                                   Trade.data['demo'].as_boolean().is_(bool(demo)),
                                   Trade.data['history_hidden'].as_boolean().is_not(True),
                                   Trade.data['closed_at'].as_string() >= (cutoff-timedelta(days=1)).date().isoformat(),
                                   Trade.data['closed_at'].as_string() < (now+timedelta(days=2)).date().isoformat())
        if after is not None:
            statement = statement.where(Trade.id > after)
        result = db.execute(statement.order_by(Trade.id).limit(min(PAGE_SIZE, limit))).mappings().all()
        return [dict(row) for row in result]


class AnalyticsService:
    def __init__(self, factory, *, clock=None, can_work=None, max_rows=MAX_ROWS, max_seconds=MAX_SECONDS):
        self.factory = factory
        self.clock = clock or time.monotonic
        self.can_work = can_work or (lambda: True)
        self.max_rows = min(MAX_ROWS, max_rows)
        self.max_seconds = max_seconds

    async def build(self, *, demo, days, count_definition, now=None):
        now = now or datetime.now(timezone.utc)
        cutoff = (now.astimezone(IST).replace(hour=0, minute=0, second=0, microsecond=0)-timedelta(days=days-1)).astimezone(timezone.utc)
        started = self.clock()
        headers = []
        after = None
        read_count = pages = 0
        complete = False
        reason = None
        while read_count < self.max_rows:
            if self.clock()-started >= self.max_seconds:
                reason = 'time_budget'
                break
            if not self.can_work():
                await asyncio.sleep(.025)
                continue
            remaining = self.max_rows-read_count
            page_limit = min(PAGE_SIZE, remaining)
            page = await asyncio.to_thread(_read_page, self.factory, after, demo=demo, cutoff=cutoff, now=now, limit=page_limit)
            pages += 1
            read_count += len(page)
            for row in page:
                if bool(row.get('demo')) == bool(demo) and not bool(row.get('history_hidden')):
                    headers.append(row)
            if len(page) < page_limit:
                complete = True
                break
            after = page[-1]['id']
            await asyncio.sleep(0)
        if not complete and reason is None:
            reason = 'row_limit'
        result = await asyncio.to_thread(aggregate, headers, cutoff=cutoff, now=now, count_definition=count_definition)
        result.update(as_of=now.isoformat(), date_from_ist=cutoff.astimezone(IST).date().isoformat(),
                      date_to_ist=now.astimezone(IST).date().isoformat(), workspace='sample' if demo else 'genuine',
                      days=days, truncated=not complete, truncation_reason=reason,
                      performance={'source_rows_read': read_count, 'source_pages_read': pages,
                                   'page_limit': PAGE_SIZE, 'row_limit': self.max_rows,
                                   'elapsed_ms': round((self.clock()-started)*1000, 2)},
                      cache={'hit': False, 'age_seconds': 0, 'ttl_seconds': CACHE_SECONDS})
        if not complete:
            result['notices'].insert(0, 'Partial analytics: a work limit was reached. Totals describe only the processed sample; narrow the period or retry later.')
        return result


@router.get('')
async def get_analytics(request: Request, days: int = Query(default=365, ge=1, le=3650),
                        count_definition: Literal['executions', 'strategies'] = 'executions',
                        refresh: bool = False, db=Depends(get_db)):
    global _build_lock, _build_loop
    if _rate_limit:
        _rate_limit(request, 'analytics', limit=12, seconds=60)
    settings = engine.get_settings(db)
    binding = db.get_bind()
    factory = sessionmaker(binding, expire_on_commit=False)
    key = (binding, bool(settings['demo_mode']), days, count_definition)
    finish_read_transaction(db)
    started = time.monotonic()
    with _cache_lock:
        cached = _cache.get(key)
        if cached and not refresh and started-cached[0] < CACHE_SECONDS:
            _cache.move_to_end(key)
            result = copy.deepcopy(cached[1])
            result['cache'].update(hit=True, age_seconds=round(started-cached[0], 2))
            return result
    loop = asyncio.get_running_loop()
    if _build_loop is not loop:
        _build_lock, _build_loop = asyncio.Lock(), loop
    try:
        await asyncio.wait_for(_build_lock.acquire(), timeout=.05)
    except TimeoutError:
        raise HTTPException(503, 'Analytics is already being calculated. Try again shortly; recording takes priority.') from None
    try:
        result = await AnalyticsService(factory, can_work=_can_work).build(
            demo=bool(settings['demo_mode']), days=days, count_definition=count_definition)
        with _cache_lock:
            _cache[key] = (time.monotonic(), copy.deepcopy(result))
            _cache.move_to_end(key)
            while len(_cache) > MAX_CACHE_KEYS:
                _cache.popitem(last=False)
        return result
    finally:
        _build_lock.release()
