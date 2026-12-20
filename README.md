# Personal Options Trader

This is the existing personal paper-trading app. **Kotak Neo** is the only enabled source for market data and new paper trades. Older imported broker records remain read-only for history; they are not active integrations. Real broker order placement is disabled.

## Current setup and deployment status

The production setup uses a **Vercel frontend, a FastAPI backend and SQLite at `/app/data/trading.db`** on persistent storage. One asynchronous application worker owns market recording.

Service availability, broker feeds and Google uploads depend on the current provider and account configuration. Automated tests and previous deployment checks do not guarantee uninterrupted service or a live broker connection. Sample trades remain separate from genuine broker-data paper trades.

Website: [Personal Options Trader](https://personal-options-trader.vercel.app/). Source: [GitHub repository](https://github.com/BOBTHETRADER1123/personal-options-trader). A `127.0.0.1` address is an isolated laptop preview, not the public cloud service.

## Start with these guides

- [Current RamNaym deployment and trial checks](docs/RAMNAYM-TRIAL.md)
- [Broker connection methods and limitations](docs/BROKERS.md)
- [Daily Excel Downloads and safe cloud cleanup](docs/DAILY-REPORTS.md)
- [Live Google Sheets and separate Google account setup](docs/GOOGLE-SHEETS-LIVE.md)
- [Google authorization and completed-trade archives](docs/GOOGLE-DRIVE-CLOUD.md)
- [Actual automated test results and pending live checks](TEST-REPORT.md)

## Current implemented workflows

- Owner authentication, secure sessions, protected APIs, independent broker prices and simulated fills.
- Buying/selling options and futures, multi-leg strategies, partial exits, strategy payoff and estimated margin/charges. No real orders.
- One-second captured P&L history with original quote times, stale/reused status, recording gaps and restart coordination. Production capture follows maintained verified exchange sessions.
- All-time strategy and broker-execution counts, responsive dashboard, option chain and strategy builder.
- Daily backend-generated XLSX, separate worksheets per broker trade, continued trade IDs across dates, large-file splitting, CSV.gz supplements and checksums.
- Durable approximately five-second Google Sheets batches, verification before cursor advancement, upload retries and explicitly confirmed daily cloud cleanup. Google OAuth must be configured and authorized before these uploads work.
- Container CPU/RAM, persistent-storage and queue monitoring. Dashboard/log alerts do not imply external email/SMS is configured.
- Read-only research views: weekly review, evidence/sample-size warnings, timestamp-based behaviour patterns, charge stress scenarios, portfolio exposure and bounded one-second replay/simulation API responses. These views never change fills, P&L or stored records; missing broker Greeks, IV history and turnover-based slippage remain explicitly unavailable.
- The Combined Analytics page also offers a bounded closed-trade CSV analysis pack. The dashboard shows upcoming contract expiries from retained Kotak contracts and an owner-verified event calendar; it never guesses holidays or release dates. The option chain labels its ATM straddle expected-move band and liquidity score as derived estimates, never as exchange or broker guarantees.
- Optional warning-only limits for maximum loss per trade, daily loss and margin-used. They never block a paper order or close a position, and broker margin remains unavailable unless a verified basket source is present.
- Optional automatic archiving at 12 GiB: fresh verification of complete older daily Google archives before bounded local snapshot cleanup, with continuity anchors, active state and retained export files preserved. SQLite freed pages are reused; this does not clear the database.
- Google account changes retain old remote files and previous synchronization metadata, then use new account-bound destinations. Google consent and live upload verification remain required.

Mocked tests are not proof of authenticated broker connectivity or a successful Google account connection. No live broker integration is marked passed until the owner's permitted credentials have actually been tested. Sample mode is explicitly synthetic and must not be mistaken for live prices.

### Roadmap status

| Area | Status | Important limitation |
| --- | --- | --- |
| Glossary, health/status views, dashboard/Today view, expiries | Implemented | Event dates are empty until an owner verifies the official source. |
| Trade plans, reviews, templates and bounded analytics | Implemented | Results describe recorded closed trades; they are not advice. |
| Payoff/risk labels, warning-only limits and option-chain derived indicators | Implemented | Greeks/IV/margin are unavailable when Kotak does not supply verified values. |
| Replay, read-only exit simulation and in-app notifications | Implemented | Replay never interpolates missing seconds or changes a trade. |
| Evidence, behaviour patterns, cost stress, portfolio exposure, CSV pack | Implemented | Slippage stress is unavailable when turnover was not stored; exposure is derived. |
| IV history, intraday OI/PCR history, P&L attribution and practice ledger | Explicitly unavailable/deferred | The current feed/journal does not contain the verified source fields required. |
| Authenticated Kotak and unattended Google acceptance | Needs owner/live verification | Automated tests use mocks and cannot prove provider connectivity. |

## Development and recovery

Use Python 3.12 and the existing virtual environment. Backend dependencies are in `backend/requirements.txt`, with supported Kotak dependencies in `backend/requirements-brokers.txt`. Frontend scripts are in `frontend/package.json`. Production packaging is in `deploy/ramnaym`; environment templates are in `.env.example`. Never commit private environment files, database copies, OAuth tokens or credentials.

The laptop workspace and older records remain separate recovery sources. [START-HERE.md](START-HERE.md), [laptop export/companion recovery](docs/EXPORTS.md) and [existing laptop Drive backups](docs/GOOGLE-DRIVE-BACKUPS.md) describe those workflows. Do not delete a database until replacement data and recovery evidence are verified.

## Latest verified update — 29 October 2026

- The Kotak feed, option-chain and responsive website are in the existing deployment. Automated checks have passed in previous releases; check [TEST-REPORT.md](TEST-REPORT.md) for the latest exact results.
- Normal contract-selection changes use incremental subscriptions. Touch-line data retains LTP, best bid/ask, OI, volume and original timestamps. Unrelated chain quotes no longer copy the entire saved ledger.
- A clearly labelled futures reference locates nearby option strikes when a fresh verified mark is available. It is not described as cash spot.
- Four genuine open paper strategies survived the backend update. Closed trades can be removed from website history and performance, then restored through **Removed trades**; original exports and records remain preserved.
- Sustained hosted live-feed CPU, recording/reconnection and complete Google backup acceptance still need checks during applicable exchange sessions. Offline tests do not guarantee uninterrupted hosting or broker availability.

## Repository contents and housekeeping

`frontend/` holds the website; `backend/` holds the API, market-data engine, migrations and automated tests. `deploy/ramnaym/` builds the source-only server upload. `scripts/` and `companion/` retain installation, export and recovery tools.

Use [the deployment guide](docs/DEPLOYMENT.md) for the current Vercel/RamNaym connection. The retired Render deployment template has been removed; earlier versions remain in Git history.

Disposable test output and caches were cleaned locally. Private `.desktop/` state, local account databases, credentials, saved reports and recovery copies remain outside Git. Keep `.venv/` and frontend dependencies on the laptop while using its installed app. Do not upload the full laptop folder as a cloud release; use the allowlisted release packager.
