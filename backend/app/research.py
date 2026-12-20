"""Bounded, read-only research views built from the existing paper journal.

This module deliberately has no fill, quote, recorder, broker or export writes.
Every result is either derived from stored records or explicitly unavailable when
the journal does not contain the required source data.
"""
from __future__ import annotations

from collections import defaultdict
import csv
from datetime import datetime, timedelta, timezone
import io
import math
from typing import Literal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select

from .database import bounded_read, get_db
from .models import PnlSnapshot, RecordingGap, Trade
from .security import require_session

IST = ZoneInfo("Asia/Kolkata")
MAX_ROWS = 5000
MAX_POINTS = 2000

router = APIRouter(
    prefix="/api/research",
    tags=["Read-only research"],
    dependencies=[Depends(require_session)],
)


def _number(value):
    if value is None or isinstance(value, bool):
        return None
    try:
        result = float(value)
    except (TypeError, ValueError, OverflowError):
        return None
    return result if math.isfinite(result) else None


def _instant(value):
    if not isinstance(value, str):
        return None
    try:
        result = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if result.tzinfo is None:
        return None
    return result.astimezone(timezone.utc)


def _rows(db, *, status: str | None = None, demo: bool | None = None, limit=MAX_ROWS):
    statement = select(Trade.id, Trade.data)
    if status:
        statement = statement.where(Trade.status == status)
    if demo is not None:
        statement = statement.where(Trade.data["demo"].as_boolean().is_(demo))
    statement = statement.order_by(Trade.id).limit(min(MAX_ROWS, max(1, int(limit))))
    with bounded_read(db, timeout_ms=150):
        return [{"id": row.id, **(row.data or {})} for row in db.execute(statement).all()]


def _closed_rows(db, days: int, demo: bool | None = None):
    now = datetime.now(timezone.utc)
    cutoff = now.astimezone(IST).replace(hour=0, minute=0, second=0, microsecond=0)
    cutoff = (cutoff - timedelta(days=days - 1)).astimezone(timezone.utc)
    output = []
    for row in _rows(db, status="closed", demo=demo):
        closed = _instant(row.get("closed_at"))
        if closed and cutoff <= closed <= now and not row.get("history_hidden"):
            output.append(row)
    return output, cutoff, now


def _wilson(wins: int, total: int, z: float = 1.959963984540054):
    if total <= 0:
        return {"lower": None, "upper": None}
    p = wins / total
    denominator = 1 + z * z / total
    centre = (p + z * z / (2 * total)) / denominator
    spread = z * math.sqrt((p * (1 - p) + z * z / (4 * total)) / total) / denominator
    return {"lower": round(max(0, centre - spread) * 100, 2), "upper": round(min(1, centre + spread) * 100, 2)}


def _summary(rows):
    values = [_number(row.get("net_pnl")) for row in rows]
    values = [value for value in values if value is not None]
    winners = sum(value > 0 for value in values)
    losers = sum(value < 0 for value in values)
    total = len(values)
    net = sum(values)
    return {
        "trades": total,
        "wins": winners,
        "losses": losers,
        "breakeven": total - winners - losers,
        "net_pnl": round(net, 2),
        "win_rate_percent": round(winners / total * 100, 2) if total else None,
        "win_rate_interval_percent": _wilson(winners, total),
        "average_win": round(sum(value for value in values if value > 0) / winners, 2) if winners else None,
        "average_loss": round(sum(value for value in values if value < 0) / losers, 2) if losers else None,
        "expectancy": round(net / total, 2) if total else None,
    }


def _analysis_csv(rows):
    """Build a bounded, summary-only CSV without reading one-second history."""
    fields = (
        "trade_id", "strategy_id", "broker", "exchange", "underlying",
        "status", "opened_at", "closed_at", "strategy_type", "net_pnl",
        "gross_pnl", "charges", "maximum_observed_profit",
        "maximum_observed_loss", "plan_followed", "mistake_tag",
    )
    stream = io.StringIO(newline="")
    writer = csv.DictWriter(stream, fieldnames=fields, extrasaction="ignore", lineterminator="\n")
    writer.writeheader()
    for row in rows:
        legs = row.get("legs") if isinstance(row.get("legs"), list) else []
        opened = min(
            (leg.get("entry_at") for leg in legs if isinstance(leg, dict) and isinstance(leg.get("entry_at"), str)),
            default=None,
        )
        writer.writerow({
            "trade_id": row.get("id"),
            "strategy_id": row.get("strategy_id") or row.get("action_id") or row.get("id"),
            "broker": row.get("broker"),
            "exchange": row.get("exchange") or (legs[0].get("exchange") if legs and isinstance(legs[0], dict) else None),
            "underlying": row.get("underlying"),
            "status": row.get("status", "closed"),
            "opened_at": opened,
            "closed_at": row.get("closed_at"),
            "strategy_type": row.get("strategy_type") or row.get("setup_tag"),
            "net_pnl": row.get("net_pnl"),
            "gross_pnl": row.get("gross_pnl"),
            "charges": row.get("charges"),
            "maximum_observed_profit": row.get("mfe"),
            "maximum_observed_loss": row.get("mae"),
            "plan_followed": row.get("plan_followed"),
            "mistake_tag": row.get("mistake_tag"),
        })
    return stream.getvalue()


def _mistakes(rows):
    entries = []
    by_day = defaultdict(int)
    for row in rows:
        entry = _instant((row.get("legs") or [{}])[0].get("entry_at")) if row.get("legs") else None
        closed = _instant(row.get("closed_at"))
        if entry:
            by_day[entry.astimezone(IST).date().isoformat()] += 1
        if entry and closed:
            entries.append((entry, closed, _number(row.get("net_pnl")) or 0.0, row.get("id")))
    entries.sort()
    quick_reentries = 0
    for previous, current in zip(entries, entries[1:]):
        if previous[2] < 0 and current[0] - previous[1] <= timedelta(minutes=30):
            quick_reentries += 1
    loser_holds = [closed - entry for entry, closed, pnl, _ in entries if pnl < 0]
    winner_holds = [closed - entry for entry, closed, pnl, _ in entries if pnl > 0]
    return {
        "entries_per_ist_day": dict(sorted(by_day.items())),
        "days_over_three_entries": sum(value > 3 for value in by_day.values()),
        "loss_then_reentry_within_30m": quick_reentries,
        "average_loser_hold_minutes": round(sum((value.total_seconds() for value in loser_holds), 0) / len(loser_holds) / 60, 2) if loser_holds else None,
        "average_winner_hold_minutes": round(sum((value.total_seconds() for value in winner_holds), 0) / len(winner_holds) / 60, 2) if winner_holds else None,
        "method": "Derived from stored entry and close timestamps; not a recommendation.",
    }


class ExitSimulationInput(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    stop_loss: float | None = Field(default=None, gt=0, le=1e12)
    target: float | None = Field(default=None, gt=0, le=1e12)


@router.get("/weekly")
def weekly_review(days: int = Query(7, ge=1, le=3650), db=Depends(get_db)):
    rows, cutoff, now = _closed_rows(db, days)
    result = _summary(rows)
    result.update({"date_from_ist": cutoff.astimezone(IST).date().isoformat(), "date_to_ist": now.astimezone(IST).date().isoformat(), "scope": "closed_visible_trades", "derived": True})
    return result


@router.get("/evidence")
def evidence_meter(days: int = Query(3650, ge=1, le=3650), db=Depends(get_db)):
    rows, _, _ = _closed_rows(db, days)
    result = _summary(rows)
    sample = result["trades"]
    result.update({
        "sample_size_warning": "Very small sample; do not generalize." if sample < 30 else ("Moderate sample; continue collecting evidence." if sample < 100 else "Sample size is more useful, but still not a guarantee."),
        "graduation_scorecard": {"minimum_trades": 30, "minimum_expectancy_after_costs": 0, "maximum_drawdown_review_required": True, "rule_adherence_required": True},
        "derived": True,
    })
    return result


@router.get("/csv-pack", response_class=PlainTextResponse)
def analysis_csv_pack(days: int = Query(3650, ge=1, le=3650), db=Depends(get_db)):
    """Download a bounded closed-trade analysis pack; detailed snapshots stay in exports."""
    rows, cutoff, now = _closed_rows(db, days)
    payload = _analysis_csv(rows)
    return PlainTextResponse(
        payload,
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": "attachment; filename=personal-options-trader-analysis.csv",
            "X-Analysis-Scope": "closed-visible-trades-summary-only",
            "X-Date-From-IST": cutoff.astimezone(IST).date().isoformat(),
            "X-Date-To-IST": now.astimezone(IST).date().isoformat(),
        },
    )


@router.get("/mistake-patterns")
def mistake_patterns(days: int = Query(3650, ge=1, le=3650), db=Depends(get_db)):
    rows, cutoff, now = _closed_rows(db, days)
    return {"patterns": _mistakes(rows), "date_from_ist": cutoff.astimezone(IST).date().isoformat(), "date_to_ist": now.astimezone(IST).date().isoformat(), "derived": True}


@router.get("/cost-stress")
def cost_stress(charge_multiplier: float = Query(1.5, ge=1, le=10), days: int = Query(3650, ge=1, le=3650), db=Depends(get_db)):
    rows, cutoff, now = _closed_rows(db, days)
    stressed = []
    unavailable_slippage = 0
    for row in rows:
        gross = _number(row.get("gross_pnl"))
        charges = _number(row.get("charges"))
        if gross is None or charges is None:
            continue
        turnover = _number(row.get("turnover"))
        if turnover is None:
            unavailable_slippage += 1
        stressed_charges = charges * charge_multiplier
        stressed_slippage = 0.0
        stressed.append(gross - stressed_charges - stressed_slippage)
    return {
        "charge_multiplier": charge_multiplier,
        "original_net_pnl": round(sum((_number(row.get("net_pnl")) or 0 for row in rows), 0), 2),
        "stressed_net_pnl": round(sum(stressed), 2),
        "records_with_charge_data": len(stressed),
        "slippage_stress": "unavailable",
        "slippage_unavailable_records": unavailable_slippage,
        "note": "This is a separate derived calculation. Stored fills, P&L and charges were not changed.",
        "date_from_ist": cutoff.astimezone(IST).date().isoformat(),
        "date_to_ist": now.astimezone(IST).date().isoformat(),
    }


@router.get("/portfolio")
def portfolio_view(db=Depends(get_db)):
    active = [row for row in _rows(db, status="open") if not row.get("history_hidden")]
    groups = defaultdict(lambda: {"trades": 0, "net_pnl": 0.0, "exposure": 0.0})
    for trade in active:
        group = groups[str(trade.get("underlying") or "Unknown")]
        group["trades"] += 1
        group["net_pnl"] += _number(trade.get("net_pnl")) or 0.0
        for leg in trade.get("legs") or []:
            quantity = (_number(leg.get("open_lots")) or 0) * (_number(leg.get("lot_size")) or 0) * (_number(leg.get("price_multiplier")) or 1)
            mark = _number(leg.get("current_price")) or _number(leg.get("entry_price")) or 0
            group["exposure"] += abs(quantity * mark)
    return {
        "underlyings": [{"underlying": key, **{name: round(value, 2) for name, value in value.items()}} for key, value in sorted(groups.items())],
        "greeks": None,
        "greeks_status": "unavailable",
        "greeks_reason": "Kotak Neo does not provide verified Greeks in the current feed payload; no values were invented.",
        "open_trade_count": len(active),
    }


@router.get("/replay/{trade_id}")
def trade_replay(trade_id: str, limit: int = Query(500, ge=1, le=MAX_POINTS), db=Depends(get_db)):
    if db.get(Trade, trade_id) is None:
        raise HTTPException(404, "Trade not found.")
    with bounded_read(db, timeout_ms=150):
        snapshots = list(db.scalars(select(PnlSnapshot).where(PnlSnapshot.trade_id == trade_id).order_by(PnlSnapshot.snapshot_second).limit(limit)))
        gaps = list(db.scalars(select(RecordingGap).where(RecordingGap.trade_id == trade_id).order_by(RecordingGap.start_second).limit(100)))
    return {"trade_id": trade_id, "points": [row.data for row in snapshots], "gaps": [{"start_second": row.start_second, "end_second": row.end_second, "reason": row.reason} for row in gaps], "complete": not gaps, "source": "durable one-second snapshots; no interpolation"}


@router.post("/exit-simulator/{trade_id}")
def exit_simulator(trade_id: str, payload: ExitSimulationInput, db=Depends(get_db)):
    if payload.stop_loss is None and payload.target is None:
        raise HTTPException(422, "Provide a stop loss or target for the read-only simulation.")
    replay = trade_replay(trade_id, MAX_POINTS, db)
    for point in replay["points"]:
        pnl = _number(point.get("net_pnl"))
        if pnl is None:
            continue
        if payload.stop_loss is not None and pnl <= -payload.stop_loss:
            return {"triggered": True, "reason": "stop_loss", "point": point, "stored_results_unchanged": True}
        if payload.target is not None and pnl >= payload.target:
            return {"triggered": True, "reason": "target", "point": point, "stored_results_unchanged": True}
    return {"triggered": False, "reason": "not_reached", "points_checked": len(replay["points"]), "gaps": replay["gaps"], "stored_results_unchanged": True}


@router.get("/iv-snapshots")
def iv_snapshots():
    return {"status": "unavailable", "snapshots": [], "reason": "The current Kotak feed does not provide a verified IV history source. No synthetic IV snapshots are stored."}
