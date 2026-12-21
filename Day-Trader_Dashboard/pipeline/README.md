# Day Trader Pipeline (GitHub Actions)

Self-contained Python standard-library automation runner for `Day-Trader_Dashboard`, executed by [`.github/workflows/day-trader.yml`](../../.github/workflows/day-trader.yml).

## Directory Layout

- `pipeline.py` — US-ET cron dispatcher (`cron-tick`), Phase 1 scan, Phase 2/3 ORB + Time Machine + 60-day backtest, and alert evaluator. Writes directly to `../data/`.
- `mailer.py` — Gmail SMTP SSL/TLS alert sender driven by `SMTP_*` environment variables.
- `trader-*/` — Standard-library skill modules (`alerts.py`, `facts.py`, `candle.py`, `entry.py`, `exit.py`, `news.py`, `ptr.py`, `scan.py`, `timemachine.py`).

## Required GitHub Repository Secrets

In GitHub: **Settings → Secrets and variables → Actions → New repository secret**:

- `SMTP_USER`: Gmail address sending alerts
- `SMTP_TO`: Recipient email address
- `SMTP_PASSWORD`: 16-character Google App Password (with 2-Step Verification enabled)
- `SEC_USER_AGENT` *(optional)*: `"Your Name your@email.com"` for SEC EDGAR requests (defaults to `"DayTraderDashboard <SMTP_USER>"` when `SMTP_USER` is set)

## Schedule & Manual Runs

- **Automatic schedule**: `*/10 12-22 * * 1-5` (UTC Mon–Fri), covering `08:45–16:15 ET` year-round across EST/EDT. `pipeline.py` skips NYSE weekends and holidays automatically.
- **Manual run**: **Actions → Day Trader Automation → Run workflow** (`cron-tick`, `phase1`, `phase23`, or `alerts-only`).
