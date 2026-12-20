from datetime import datetime, timezone, timedelta

from app.research import _analysis_csv, _mistakes, _summary, _wilson


def test_evidence_interval_is_bounded_and_missing_sample_is_explicit():
    assert _wilson(0, 0) == {"lower": None, "upper": None}
    interval = _wilson(5, 10)
    assert 0 <= interval["lower"] <= interval["upper"] <= 100


def test_summary_keeps_zero_and_negative_results_separate():
    result = _summary([
        {"net_pnl": 100}, {"net_pnl": -50}, {"net_pnl": 0}, {"net_pnl": "invalid"}
    ])
    assert result["trades"] == 3
    assert result["wins"] == 1
    assert result["losses"] == 1
    assert result["breakeven"] == 1
    assert result["net_pnl"] == 50


def test_mistake_patterns_are_derived_from_timestamps_only():
    start = datetime(2026, 1, 1, 4, 0, tzinfo=timezone.utc)
    rows = [
        {"id": "loss", "net_pnl": -100, "legs": [{"entry_at": start.isoformat()}], "closed_at": (start + timedelta(minutes=10)).isoformat()},
        {"id": "reentry", "net_pnl": 20, "legs": [{"entry_at": (start + timedelta(minutes=20)).isoformat()}], "closed_at": (start + timedelta(minutes=30)).isoformat()},
    ]
    result = _mistakes(rows)
    assert result["loss_then_reentry_within_30m"] == 1
    assert result["method"].startswith("Derived")


def test_analysis_csv_is_summary_only_and_excludes_snapshot_payloads():
    payload = _analysis_csv([{
        "id": "trade-1", "broker": "kotak", "underlying": "NIFTY",
        "closed_at": "2026-01-02T10:00:00+05:30", "net_pnl": 12.5,
        "gross_pnl": 20, "charges": 7.5, "mfe": 30, "mae": -4,
        "legs": [{"entry_at": "2026-01-02T09:30:00+05:30", "exchange": "NSE"}],
        "one_second_history": [{"secret": "must not be exported"}],
    }])
    assert payload.splitlines()[0].startswith("trade_id,strategy_id,broker")
    assert "trade-1,trade-1,kotak,NSE,NIFTY" in payload
    assert "secret" not in payload
