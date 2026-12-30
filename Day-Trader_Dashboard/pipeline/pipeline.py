#!/usr/bin/env python3
"""Automated daily trading pipeline for day-trader-skill. Standard library only.

Coordinates EOD Screener (pre-market daily closing-bar screen, quotes, news/8-Ks,
SEC XBRL financials, Congress PTRs) and Intraday ORB & Odds (5m Opening-Range
Breakout entry, exit plan, 10,000-run Time Machine + 200-day history backtest,
Trigger Audit bar-anatomy grader, and alerts), syncs the GitHub Pages dashboard,
commits & pushes, and sends Gmail SMTP notifications.

Commands:
  python3 pipeline.py screener [--no-push] [--no-email] [--refresh-sec]  (aliases: daily-scan, phase1)
  python3 pipeline.py orb [--now "..."] [--force] [--no-push] [--no-email]  (aliases: orb-scan, phase23)
  python3 pipeline.py alerts-only [--now "..."] [--no-email]
  python3 pipeline.py cron-tick [--now "..."] [--no-push] [--no-email]
"""

import argparse
import datetime
import fcntl
import html
import importlib.util
import json
import os
import subprocess
import sys
import time
from decimal import Decimal
from zoneinfo import ZoneInfo

DASHBOARD_DIR = os.path.dirname(os.path.abspath(__file__))
SKILL_ROOT = os.path.dirname(DASHBOARD_DIR)
if os.environ.get("DAY_TRADER_DATA_DIR"):
    TRADER_DIR = os.path.abspath(os.environ["DAY_TRADER_DATA_DIR"])
elif os.path.isdir(os.path.join(SKILL_ROOT, "trader")):
    TRADER_DIR = os.path.join(SKILL_ROOT, "trader")
else:
    TRADER_DIR = os.path.join(SKILL_ROOT, "data")

CATALOG_PATH = os.path.join(TRADER_DIR, "companies_96.json")
CONFIG_PATH = os.path.join(TRADER_DIR, "config.json")
WATCHLIST_PATH = os.path.join(TRADER_DIR, "watchlist.json")
PRICES_PATH = os.path.join(TRADER_DIR, "prices.json")
METRICS_PATH = os.path.join(TRADER_DIR, "metrics.json")
PELOSI_PATH = os.path.join(TRADER_DIR, "pelosi_index.json")
NEWS_STATE_PATH = os.path.join(TRADER_DIR, "state", "news.json")
ALERTS_RULES_PATH = os.path.join(TRADER_DIR, "alerts.json")
ALERTS_STATE_PATH = os.path.join(TRADER_DIR, "state", "alerts.json")
PHASE23_PATH = os.path.join(TRADER_DIR, "phase23_data.json")
CANDLE_PATH = os.path.join(TRADER_DIR, "candle.json")
PORTFOLIO_PATH = os.path.join(TRADER_DIR, "portfolio.json")
MARKET_DATA_PATH = os.path.join(TRADER_DIR, "market_data.json")
DASHBOARD_DATA_PATH = os.path.join(TRADER_DIR, "dashboard_data.json")
CRON_STATE_PATH = os.path.join(TRADER_DIR, "state", "cron_state.json")
CRON_LOCK_PATH = os.path.join(TRADER_DIR, "state", "cron.lock")

if os.path.isdir(os.path.join(SKILL_ROOT, "data")) and os.path.isfile(os.path.join(SKILL_ROOT, "index.html")):
    PAGES_DASHBOARD_DIR = SKILL_ROOT
    REPO_PAGES_DIR = os.path.dirname(SKILL_ROOT)
else:
    REPO_PAGES_DIR = os.path.join(os.path.dirname(SKILL_ROOT), "kashifinayat.github.io")
    PAGES_DASHBOARD_DIR = os.path.join(REPO_PAGES_DIR, "Day-Trader_Dashboard")
PAGES_DATA_DIR = os.path.join(PAGES_DASHBOARD_DIR, "data")
DASHBOARD_URL = "https://kashifinayat.github.io/Day-Trader_Dashboard/"

NON_US_SUFFIXES = (
    ".DE", ".PA", ".MC", ".F", ".L", ".AS", ".SW", ".IL", ".MI", ".TO", ".HK",
    ".BR", ".OL", ".ST", ".SR", ".T", ".KS", ".NS", ".JK", ".AX",
    ".V", ".CO", ".HE", ".LS", ".BO", ".SI", ".TW", ".KQ", ".SS", ".SZ",
    ".SA", ".MX", ".JO", ".TA", ".NZ", ".VI", ".WA", ".PR", ".AT", ".IR",
)
US_EXCHANGES = {"NMS", "NYQ", "NGM", "NCM", "PCX", "ASE", "BTS", "BATS", "NYS", "NAS", "PNK", "OQX", "OQB"}


def _load_mod(name, rel_path):
    for path in (
        os.path.join(DASHBOARD_DIR, rel_path),
        os.path.join(DASHBOARD_DIR, os.path.basename(rel_path)),
        os.path.join(SKILL_ROOT, rel_path),
    ):
        if os.path.isfile(path):
            spec = importlib.util.spec_from_file_location(name, path)
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            return mod
    raise FileNotFoundError(f"Could not locate module {rel_path}")


def _find_candle_script():
    for path in (
        os.path.join(DASHBOARD_DIR, "trader-candle", "candle.py"),
        os.path.join(SKILL_ROOT, "trader-candle", "candle.py"),
        os.path.join(SKILL_ROOT, "trader-candle", "candel.py"),
        os.path.join(DASHBOARD_DIR, "candle.py"),
        os.path.join(SKILL_ROOT, "candle.py"),
    ):
        if os.path.isfile(path):
            return path
    return None


def _run_candle_batch(now_utc):
    script = _find_candle_script()
    if not script or not os.path.isfile(WATCHLIST_PATH):
        return None
    watchlist_arg = WATCHLIST_PATH
    tmp_wl = None
    try:
        wl_doc = read_json(WATCHLIST_PATH, {}) or {}
        pf_doc = read_json(os.path.join(TRADER_DIR, "portfolio.json"), {}) or {}
        pf_holdings = pf_doc.get("holdings") or pf_doc.get("positions") or []
        hits = list(wl_doc.get("hits") or [])
        seen = {str(h.get("symbol") or "").upper() for h in hits if isinstance(h, dict)}
        added = 0
        for h in pf_holdings:
            sym = str(h.get("symbol") or h.get("ticker") or "").strip().upper()
            if not sym or sym in seen or market_data_mod._is_non_us_suffix(sym):
                continue
            hits.append({"symbol": sym, "setups": ["portfolio"]})
            seen.add(sym)
            added += 1
        if added > 0:
            tmp_wl = os.path.join(STATE_DIR, "candle_watchlist.json")
            os.makedirs(STATE_DIR, exist_ok=True)
            merged = dict(wl_doc)
            merged["hits"] = hits
            write_json(tmp_wl, merged)
            watchlist_arg = tmp_wl
    except Exception as exc:
        log(f"candle.py portfolio merge warning: {exc}")
    cmd = [
        sys.executable,
        script,
        "batch",
        "--watchlist",
        watchlist_arg,
        "--now",
        now_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "--write",
        CANDLE_PATH,
    ]
    if os.path.isfile(PHASE23_PATH):
        cmd.extend(["--phase23", PHASE23_PATH])
    res = subprocess.run(cmd, check=False, capture_output=True, text=True)
    if res.returncode != 0:
        log(f"candle.py warning: {(res.stderr or '').strip()}")
    if (
        os.path.isfile(CANDLE_PATH)
        and os.path.abspath(TRADER_DIR) != os.path.abspath(PAGES_DATA_DIR)
        and os.path.isdir(PAGES_DATA_DIR)
    ):
        dst = os.path.join(PAGES_DATA_DIR, "candle.json")
        with open(CANDLE_PATH, "rb") as rf:
            data = rf.read()
        with open(dst, "wb") as wf:
            wf.write(data)
    return read_json(CANDLE_PATH)


alerts_mod = _load_mod("dts_alerts", os.path.join("trader-alerts", "alerts.py"))
scan_mod = _load_mod("dts_scan", os.path.join("trader-scanner", "scan.py"))
news_mod = _load_mod("dts_news", os.path.join("trader-news", "news.py"))
facts_mod = _load_mod("dts_facts", os.path.join("trader-analyst", "facts.py"))
ptr_mod = _load_mod("dts_ptr", os.path.join("trader-pelosi", "ptr.py"))
entry_mod = _load_mod("dts_entry", os.path.join("trader-entry", "entry.py"))
exit_mod = _load_mod("dts_exit", os.path.join("trader-exit", "exit.py"))
tm_mod = _load_mod("dts_tm", os.path.join("trader-timemachine", "timemachine.py"))
mailer_mod = _load_mod("dts_mailer", os.path.join("dashboard", "mailer.py"))
market_data_mod = _load_mod("dts_market_data", "market_data.py")


def log(msg):
    ts = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    print(f"[{ts}] {msg}", flush=True)


def read_json(path, default=None):
    if not os.path.isfile(path):
        return default
    try:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return default


def write_json(path, data, compact=False):
    parent = os.path.dirname(path)
    if parent:
        os.makedirs(parent, exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        if compact:
            json.dump(data, fh, separators=(",", ":"))
        else:
            json.dump(data, fh, indent=2)
            fh.write("\n")
    os.replace(tmp, path)


def is_us_symbol(sym, exchange=None):
    s = (sym or "").upper()
    if any(s.endswith(suf) for suf in NON_US_SUFFIXES):
        return False
    if exchange and exchange not in US_EXCHANGES:
        return False
    return True


def format_market_clock(now_utc):
    st = alerts_mod.market_status(now_utc)
    lines = [
        f"New York {st['now_new_york']} ({st['weekday']}): NYSE "
        f"{'OPEN' if st['open'] else 'closed'}, {st['reason']}."
    ]
    if st.get("opens"):
        ec = f" (early close: {st['early_close']})" if st.get("early_close") else ""
        lines.append(f"Today's session: {st['opens']} to {st['closes']}{ec}.")
    if not st["open"] and st.get("next_open"):
        lines.append(f"Next open: {st['next_open']} New York.")
    return "\n".join(lines)


def load_catalog():
    cat = read_json(CATALOG_PATH)
    if cat:
        return cat
    dash = read_json(DASHBOARD_DATA_PATH, {})
    companies = dash.get("companies") or []
    cat = [
        {
            "category": c["category"],
            "company": c["company"],
            "input_ticker": c["input_ticker"],
            "symbol": c["symbol"],
            "yahoo_name": c.get("yahoo_name"),
            "exchange": c.get("exchange"),
            "currency": c.get("currency"),
            "instrument_type": c.get("instrument_type"),
            "cik": c.get("cik"),
        }
        for c in companies
    ]
    if cat:
        write_json(CATALOG_PATH, cat)
    return cat


# ------------------------------------------------------------------ EOD Screener

def _build_spark_and_quotes(symbols, now_utc):
    """Fetch 3mo/1d Yahoo spark bars in batches of 20 for scanner + quote data."""
    spark_data = {}
    wanted_map = {scan_mod.to_yahoo(s): s for s in symbols}
    for i in range(0, len(symbols), 20):
        batch = symbols[i:i + 20]
        if i:
            time.sleep(0.35)
        try:
            raw = scan_mod.yahoo_get(scan_mod.spark_path(batch, "3mo", "1d"))
            spark_data.update(scan_mod.parse_spark(raw, wanted=wanted_map))
        except Exception as exc:
            log(f"spark batch {i} error: {exc}")
    return spark_data


def _exchange_tz(meta):
    """Resolve exchange timezone from Yahoo chart/spark meta, falling back to gmtoffset or ET."""
    tz_name = (meta or {}).get("exchangeTimezoneName")
    if tz_name:
        try:
            return ZoneInfo(tz_name)
        except Exception:
            pass
    gmt_off = (meta or {}).get("gmtoffset")
    if isinstance(gmt_off, (int, float)):
        return datetime.timezone(datetime.timedelta(seconds=int(gmt_off)))
    return ZoneInfo("America/New_York")


def _prev_close_from_bars(bars, meta):
    """Return the latest close strictly before regularMarketTime's local exchange date."""
    if not bars:
        return None
    tz = _exchange_tz(meta)
    by_date = {}
    for ts, c in bars:
        if ts is None or c is None:
            continue
        d = datetime.datetime.fromtimestamp(ts, datetime.timezone.utc).astimezone(tz).date()
        by_date[d] = float(c)
    if not by_date:
        return None
    mkt_t = (meta or {}).get("regularMarketTime")
    if mkt_t:
        ref_date = datetime.datetime.fromtimestamp(mkt_t, datetime.timezone.utc).astimezone(tz).date()
    else:
        ref_date = max(by_date)
    prior_dates = [d for d in by_date if d < ref_date]
    if not prior_dates:
        return None
    return by_date[max(prior_dates)]


def _resolve_prev_close(meta, bars=None, fallback_prev=None):
    """Resolve prior session close without using multi-day/3mo chartPreviousClose."""
    meta = meta or {}
    prev_close = meta.get("previousClose")
    if prev_close is None and str(meta.get("range") or "").lower() == "1d":
        prev_close = meta.get("chartPreviousClose")
    if prev_close is None and bars:
        prev_close = _prev_close_from_bars(bars, meta)
    if prev_close is None:
        prev_close = fallback_prev
    return prev_close


def _extract_quote_from_series(sym, series):
    meta = series.get("meta") or {}
    bars = [
        (ts, c)
        for ts, c in zip(series.get("t") or [], series.get("c") or [])
        if c is not None
    ]
    price = meta.get("regularMarketPrice")
    if price is None and bars:
        price = bars[-1][1]
    prev_close = _resolve_prev_close(meta, bars=bars)
    vol = meta.get("regularMarketVolume")
    if vol is None and series.get("v"):
        vols = [v for v in series["v"] if v is not None]
        if vols:
            vol = vols[-1]
    t = meta.get("regularMarketTime")
    when = (
        datetime.datetime.fromtimestamp(t, datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        if t else ""
    )
    if price is None:
        return None
    price_f = round(float(price), 4)
    prev_f = round(float(prev_close), 4) if prev_close else None
    chg_pct = round((price_f / prev_f - 1.0) * 100.0, 2) if prev_f else None
    return {
        "symbol": sym,
        "price": price_f,
        "prev_close": prev_f,
        "change_pct": chg_pct,
        "moving": (abs(chg_pct) >= 3.0) if chg_pct is not None else False,
        "volume": int(vol) if vol is not None else None,
        "as_of": when,
        "currency": meta.get("currency"),
    }


def _run_scanner_for_catalog(catalog, spark_data, now_utc):
    hits = []
    scanner_by_sym = {}
    dates = {}
    scanned = 0
    failed = 0
    for item in catalog:
        sym = item["symbol"]
        s = spark_data.get(sym)
        if not s:
            failed += 1
            continue
        bars = scan_mod.daily_closes(s, now_utc)
        if len(bars) < scan_mod.MIN_DAILY_BARS:
            failed += 1
            continue
        scanned += 1
        d_last = bars[-1][0]
        dates[d_last] = dates.get(d_last, 0) + 1
        closes = [c for _, c in bars]
        tags, nums = scan_mod.find_setups(closes)
        meta = s.get("meta") or {}
        vol = meta.get("regularMarketVolume")
        if vol is None and s.get("v"):
            vols = [v for v in s["v"] if v is not None]
            vol = vols[-1] if vols else None
        sparkline = [{"date": d.isoformat(), "close": round(c, 2)} for d, c in bars[-30:]]
        sc_obj = {
            "setups": tags,
            "rsi": round(nums["rsi"], 2) if nums.get("rsi") is not None else None,
            "rsi_prev": round(nums["rsi_prev"], 2) if nums.get("rsi_prev") is not None else None,
            "high20": round(nums["high20"], 2),
            "ma20": round(nums["ma20"], 4),
            "run_pct": round(nums["run_pct"], 2),
            "range5_pct": round(nums["range5_pct"], 2),
            "last_close": round(closes[-1], 2),
            "close_date": d_last.isoformat(),
            "volume": int(vol) if vol is not None else None,
            "sparkline": sparkline,
        }
        scanner_by_sym[sym] = sc_obj
        if tags:
            hits.append({
                "symbol": sym,
                "setups": tags,
                "price": round(closes[-1], 2),
                "close_date": d_last.isoformat(),
                "rsi": round(nums["rsi"], 1) if nums.get("rsi") is not None else None,
                "ma20": round(nums["ma20"], 2),
                "high20": round(nums["high20"], 2),
                "volume": int(vol) if vol is not None else None,
                "dollar_volume": round(closes[-1] * (vol or 0), 1) if vol is not None else None,
            })
    hits.sort(key=lambda h: (-(h["price"] * (h["volume"] or 0)), h["symbol"]))
    last_date = max(dates, key=lambda d: (dates[d], d)) if dates else None
    uni_count = 0
    uni_path = os.path.join(TRADER_DIR, "universe.txt")
    if os.path.isfile(uni_path):
        with open(uni_path, encoding="utf-8") as fh:
            uni_count = sum(1 for _ in fh)
    watchlist_doc = {
        "created_by": "trader-scanner",
        "created_at": now_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "mode": "daily",
        "as_of": f"{last_date.isoformat()} close" if last_date else "",
        "universe": uni_count or len(catalog),
        "scanned": scanned,
        "failed": failed,
        "source": "yahoo",
        "filters": {"min_price": 0.0, "min_volume": 0},
        "note": "A scan is a list of charts that match a rule, not a list of stocks to buy.",
        "hits": hits,
        "requested": len(catalog),
    }
    return watchlist_doc, scanner_by_sym


def _run_news_for_catalog(catalog, now_utc):
    """Collect 7d RSS headlines + SEC 8-K filings for all 96 companies."""
    syms = [c["symbol"] for c in catalog]
    watch = {c["symbol"]: news_mod.clean_company_name(c["company"]) for c in catalog}
    state = news_mod.load_json(NEWS_STATE_PATH) or {"seen": {}, "cik": {}}
    # Pre-seed CIKs we already know
    for c in catalog:
        if c.get("cik"):
            state.setdefault("cik", {})[c["symbol"]] = c["cik"]
    ua = news_mod.sec_user_agent(config=CONFIG_PATH)
    fetcher = news_mod.Fetcher(sec_ua=ua, offline=None)
    errors = []
    rss_items = news_mod.collect(fetcher, watch, state, sec=False, errors=errors)
    sec_items = []
    if ua:
        ciks = state.get("cik") or {}
        for c in catalog:
            sym = c["symbol"]
            cik = c.get("cik") or ciks.get(sym)
            if not cik or not is_us_symbol(sym, c.get("exchange")):
                continue
            try:
                data = fetcher.get(news_mod.SEC_FEED % (cik, "8-K", 10), f"sec-8-K-{cik}.xml", sec=True)
                sec_items += news_mod.parse_sec_atom(data, sym)
            except Exception as exc:
                errors.append(f"SEC 8-K for {sym}: {exc}")
    items = news_mod.tag(rss_items + sec_items, watch)
    items = [it for it in items if it["ticker"] or it["touches"]]
    items = news_mod.dedupe(items)
    now_aware = now_utc.replace(tzinfo=datetime.timezone.utc) if now_utc.tzinfo is None else now_utc
    selected = news_mod.select(items, state, now_aware, hours=168, show_all=True)
    news_mod.remember(items, state, now_aware)
    write_json(NEWS_STATE_PATH, state)

    by_sym = {s: [] for s in syms}
    for it in news_mod._json_ready(selected):
        t = it.get("ticker")
        targets = {t} if t in by_sym else set()
        for touch in it.get("touches") or []:
            if touch in by_sym:
                targets.add(touch)
        for sym in targets:
            by_sym[sym].append(it)
    return by_sym, errors


def _run_sec_metrics(catalog, prev_dash, refresh_sec=False):
    """Refresh SEC XBRL financials for US CIK companies (reuses <20h cache unless refresh_sec)."""
    prev_companies = {c["symbol"]: c for c in (prev_dash or {}).get("companies") or []}
    metrics_doc = read_json(METRICS_PATH, {})
    metrics_age_hours = 999.0
    if metrics_doc and metrics_doc.get("as_of"):
        try:
            d = datetime.date.fromisoformat(metrics_doc["as_of"])
            metrics_age_hours = (datetime.date.today() - d).days * 24.0
        except ValueError:
            pass

    if not refresh_sec and metrics_age_hours < 20 and prev_companies:
        return {s: c.get("analyst") for s, c in prev_companies.items() if c.get("analyst")}, metrics_doc

    ua = facts_mod.user_agent(config=CONFIG_PATH)
    fetcher = facts_mod.Fetcher(ua=ua)
    ciks_by_sym = {c["symbol"]: c["cik"] for c in catalog if c.get("cik") and is_us_symbol(c["symbol"], c.get("exchange"))}
    analyst_by_sym = {}
    metrics_rows = []
    for sym, cik in ciks_by_sym.items():
        try:
            cf = fetcher.json(
                f"https://data.sec.gov/api/xbrl/companyfacts/CIK{cik}.json",
                f"companyfacts-CIK{cik}.json",
            )
            res = facts_mod.analyse(cf, quarters=8)
            row = facts_mod.metrics_row(sym, res)
            metrics_rows.append(row)
            analyst_by_sym[sym] = {
                "summary": row,
                "detail": {
                    "entity": res.get("entity"),
                    "cik": cik,
                    "currency": res.get("currency", "USD"),
                    "period_type": res.get("period_type", "quarterly"),
                    "rows": res.get("rows") or [],
                    "ttm": res.get("ttm") or {},
                    "concepts": res.get("concepts") or {},
                },
            }
        except Exception as exc:
            log(f"SEC facts skip {sym}: {exc}")
            if sym in prev_companies and prev_companies[sym].get("analyst"):
                analyst_by_sym[sym] = prev_companies[sym]["analyst"]
                if prev_companies[sym]["analyst"].get("summary"):
                    metrics_rows.append(prev_companies[sym]["analyst"]["summary"])
    metrics_rows.sort(key=lambda r: r["ticker"])
    new_metrics = {"as_of": datetime.date.today().isoformat(), "companies": metrics_rows}
    if metrics_rows:
        write_json(METRICS_PATH, new_metrics)
    return analyst_by_sym, new_metrics


def _run_congress_ptrs(now_utc):
    year = alerts_mod.to_eastern(now_utc).year
    since = (alerts_mod.to_eastern(now_utc).date() - datetime.timedelta(days=45)).isoformat()
    try:
        rows = ptr_mod.load_index(year)
        pelosi = ptr_mod.select(rows, members=["pelosi"], kind="P")
        recent = ptr_mod.select(rows, kind="P", since=since)
        pelosi_doc = {
            "as_of": now_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "pelosi_2026": pelosi,
            "recent_house_ptrs_45d": recent,
            "since": since,
            "note": (
                "Public STOCK Act Periodic Transaction Reports from the U.S. House Clerk "
                "(disclosed within 30-45 days of trades; amounts are ranges)."
            ),
        }
        write_json(PELOSI_PATH, pelosi_doc)
        return pelosi_doc
    except Exception as exc:
        log(f"PTR fetch error (keeping previous): {exc}")
        return read_json(PELOSI_PATH, {"pelosi_2026": [], "recent_house_ptrs_45d": [], "since": since})


def _portfolio_symbols(portfolio_doc):
    syms = []
    seen = set()
    if not isinstance(portfolio_doc, dict):
        return syms
    for row in (portfolio_doc.get("holdings") or []) + (portfolio_doc.get("positions") or []):
        if not isinstance(row, dict):
            continue
        sym = str(row.get("symbol") or row.get("ticker") or "").strip().upper()
        if sym and sym not in seen:
            seen.add(sym)
            syms.append(sym)
    return syms


def _market_data_quote_for_alerts(md_q, now_utc):
    if not md_q or md_q.get("price") is None:
        return None
    return {
        "symbol": md_q["symbol"],
        "price": float(md_q["price"]),
        "prev_close": md_q.get("prev_close"),
        "open": md_q.get("open"),
        "high": md_q.get("high"),
        "low": md_q.get("low"),
        "time": md_q.get("time") or now_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "currency": "USD" if not market_data_mod._is_non_us_suffix(md_q["symbol"]) else None,
        "source": md_q.get("source") or "market_data",
    }


def _alpaca_bars_to_yahoo_chart_text(sym, bars, snap=None):
    """Wrap Alpaca IEX 5Min bars into Yahoo chart JSON shape for entry_mod.parse_chart."""
    if not bars:
        return None
    timestamps = []
    opens, highs, lows, closes, volumes = [], [], [], [], []
    for b in bars:
        t_raw = b.get("t")
        if not t_raw:
            continue
        dt = datetime.datetime.fromisoformat(t_raw.replace("Z", "+00:00"))
        timestamps.append(int(dt.timestamp()))
        opens.append(b.get("o"))
        highs.append(b.get("h"))
        lows.append(b.get("l"))
        closes.append(b.get("c"))
        volumes.append(b.get("v"))
    if not timestamps:
        return None
    meta = {
        "symbol": sym,
        "currency": "USD",
        "exchangeName": "IEX",
        "dataGranularity": "5m",
        "regularMarketPrice": (snap or {}).get("price") or closes[-1],
        "previousClose": (snap or {}).get("prev_close"),
        "regularMarketDayHigh": (snap or {}).get("high"),
        "regularMarketDayLow": (snap or {}).get("low"),
        "source": "alpaca_iex",
    }
    doc = {
        "chart": {
            "result": [{
                "meta": meta,
                "timestamp": timestamps,
                "indicators": {
                    "quote": [{
                        "open": opens,
                        "high": highs,
                        "low": lows,
                        "close": closes,
                        "volume": volumes,
                    }]
                },
            }],
            "error": None,
        }
    }
    return json.dumps(doc)


def _merge_alpaca_into_yahoo_chart_text(sym, chart_text, alp_bars):
    """Merge Alpaca 200d/5Min bars into Yahoo 60d/5m chart JSON.

    Yahoo always wins on overlapping timestamps (consolidated volume);
    Alpaca fills the older 140 days AND any missing gaps inside the newest 60 days.
    Returns (merged_chart_text, added_count).
    """
    if not chart_text or not alp_bars:
        return chart_text, 0
    doc = json.loads(chart_text)
    results = ((doc.get("chart") or {}).get("result")) or []
    if not results:
        return chart_text, 0
    res = results[0]
    y_ts = res.get("timestamp") or []
    quotes = ((res.get("indicators") or {}).get("quote")) or [{}]
    q = quotes[0]
    y_o = q.get("open") or []
    y_h = q.get("high") or []
    y_l = q.get("low") or []
    y_c = q.get("close") or []
    y_v = q.get("volume") or []

    by_ts = {}
    for i, ts in enumerate(y_ts):
        if ts is None:
            continue
        by_ts[int(ts)] = (
            y_o[i] if i < len(y_o) else None,
            y_h[i] if i < len(y_h) else None,
            y_l[i] if i < len(y_l) else None,
            y_c[i] if i < len(y_c) else None,
            y_v[i] if i < len(y_v) else None,
        )

    added = 0
    for b in alp_bars:
        t_raw = b.get("t")
        if not t_raw:
            continue
        dt = datetime.datetime.fromisoformat(t_raw.replace("Z", "+00:00"))
        ts = int(dt.timestamp())
        # Fill older 140d history AND any missing gap inside Yahoo's 60d window; never overwrite Yahoo
        if ts in by_ts:
            continue
        by_ts[ts] = (b.get("o"), b.get("h"), b.get("l"), b.get("c"), b.get("v"))
        added += 1

    if added == 0:
        return chart_text, 0

    ordered_ts = sorted(by_ts.keys())
    res["timestamp"] = ordered_ts
    res.setdefault("indicators", {})["quote"] = [{
        "open": [by_ts[t][0] for t in ordered_ts],
        "high": [by_ts[t][1] for t in ordered_ts],
        "low": [by_ts[t][2] for t in ordered_ts],
        "close": [by_ts[t][3] for t in ordered_ts],
        "volume": [by_ts[t][4] for t in ordered_ts],
    }]
    res.setdefault("meta", {})["source"] = "yahoo+alpaca_iex"
    return json.dumps(doc), added


def _load_fresh_market_data(now_utc, max_age_seconds=180):
    """Reuse market_data.json if generated recently (avoids double-burning Twelve Data 8/min quota)."""
    md_doc = read_json(MARKET_DATA_PATH)
    if not isinstance(md_doc, dict) or not md_doc.get("generated_at"):
        return None
    if (md_doc.get("count") or 0) <= 0:
        return None
    try:
        gen_str = str(md_doc["generated_at"]).strip().replace("Z", "+00:00")
        gen_dt = datetime.datetime.fromisoformat(gen_str)
        if gen_dt.tzinfo is not None:
            gen_dt = gen_dt.astimezone(datetime.timezone.utc).replace(tzinfo=None)
        ref_dt = now_utc
        if ref_dt.tzinfo is not None:
            ref_dt = ref_dt.astimezone(datetime.timezone.utc).replace(tzinfo=None)
        age = (ref_dt - gen_dt).total_seconds()
    except ValueError:
        return None
    if -30 <= age <= max_age_seconds:
        return md_doc
    return None


def run_phase1(now_utc=None, refresh_sec=False, push=True, send_mail=True):
    now_utc = now_utc or alerts_mod.parse_now(None)
    ny_now = alerts_mod.to_eastern(now_utc)
    log(f"Starting EOD Screener for {ny_now.strftime('%Y-%m-%d %H:%M ET')}")

    catalog = load_catalog()
    prev_dash = read_json(DASHBOARD_DATA_PATH, {})
    prev_companies = {c["symbol"]: c for c in prev_dash.get("companies") or []}
    symbols = [c["symbol"] for c in catalog]
    portfolio_doc = read_json(PORTFOLIO_PATH)
    portfolio_syms = _portfolio_symbols(portfolio_doc)
    all_quote_syms = list(dict.fromkeys(symbols + portfolio_syms))

    # 1. Yahoo spark (3mo/1d) for scanner + quotes, with Alpaca IEX / Twelve Data enrichment & fallback
    spark_data = _build_spark_and_quotes(symbols, now_utc)
    watchlist_doc, scanner_by_sym = _run_scanner_for_catalog(catalog, spark_data, now_utc)
    write_json(WATCHLIST_PATH, watchlist_doc)

    md_quotes = {}
    if market_data_mod.alpaca_configured() or market_data_mod.twelvedata_configured():
        try:
            md_doc = _load_fresh_market_data(now_utc, max_age_seconds=180)
            if md_doc is not None:
                md_quotes = md_doc.get("quotes") or {}
                log(
                    f"market_data.py: reusing fresh market_data.json "
                    f"({md_doc.get('count', 0)}/{md_doc.get('requested', 0)} quotes, "
                    f"sources={md_doc.get('counts_by_source')})"
                )
            else:
                md_doc = market_data_mod.collect_market_quotes(all_quote_syms, max_twelvedata=6)
                md_quotes = md_doc.get("quotes") or {}
                write_json(MARKET_DATA_PATH, md_doc)
                log(
                    f"market_data.py: collected {md_doc.get('count', 0)}/{md_doc.get('requested', 0)} quotes "
                    f"(sources={md_doc.get('counts_by_source')})"
                )
        except Exception as exc:
            log(f"market_data.py warning: {exc}")

    quotes_by_sym = {}
    prices_doc_quotes = {}
    for sym in all_quote_syms:
        s = spark_data.get(sym)
        q = _extract_quote_from_series(sym, s) if s else None
        md_q = md_quotes.get(sym)
        if q:
            prev_c = q["prev_close"]
            chg_pct = q["change_pct"]
            moving = q["moving"]
            if prev_c is None and md_q and md_q.get("prev_close"):
                prev_c = round(float(md_q["prev_close"]), 4)
                chg_pct = round((q["price"] / prev_c - 1.0) * 100.0, 2)
                moving = abs(chg_pct) >= 3.0
            quotes_by_sym[sym] = {
                "price": q["price"],
                "prev_close": prev_c,
                "change_pct": chg_pct,
                "moving": moving,
                "volume": q["volume"],
                "as_of": q["as_of"],
            }
            if md_q and md_q.get("price") is not None:
                quotes_by_sym[sym]["market_data_price"] = md_q["price"]
                quotes_by_sym[sym]["market_data_source"] = md_q.get("source")
            prices_doc_quotes[sym] = {
                "symbol": sym,
                "price": q["price"],
                "prev_close": prev_c,
                "time": q["as_of"],
                "currency": q["currency"],
                "source": "yahoo",
            }
        elif md_q and md_q.get("price") is not None:
            chg_pct = md_q.get("change_pct")
            quotes_by_sym[sym] = {
                "price": md_q["price"],
                "prev_close": md_q.get("prev_close"),
                "change_pct": chg_pct,
                "moving": (abs(chg_pct) >= 3.0) if chg_pct is not None else False,
                "volume": md_q.get("volume"),
                "as_of": md_q.get("time") or now_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
                "market_data_source": md_q.get("source"),
            }
            prices_doc_quotes[sym] = {
                "symbol": sym,
                "price": md_q["price"],
                "prev_close": md_q.get("prev_close"),
                "time": md_q.get("time") or now_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
                "currency": "USD" if not market_data_mod._is_non_us_suffix(sym) else None,
                "source": md_q.get("source") or "market_data",
            }
    if prices_doc_quotes:
        write_json(PRICES_PATH, {
            "created_by": "trader-alerts",
            "updated_at": now_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "source": "yahoo+market_data" if md_quotes else "yahoo",
            "quotes": prices_doc_quotes,
        })

    # 2. News & 8-Ks
    news_by_sym, news_errors = _run_news_for_catalog(catalog, now_utc)
    if news_errors:
        log(f"News warnings: {len(news_errors)} (first: {news_errors[0]})")

    # 3. SEC Financials
    analyst_by_sym, _ = _run_sec_metrics(catalog, prev_dash, refresh_sec=refresh_sec)

    # 4. Congress PTRs
    congress_ptrs = _run_congress_ptrs(now_utc)

    # 5. Consolidate dashboard_data.json
    categories = []
    for c in catalog:
        if c["category"] not in categories:
            categories.append(c["category"])

    phase23_doc = read_json(PHASE23_PATH)
    phase23_by_sym = {
        item["symbol"]: item
        for item in (phase23_doc or {}).get("items") or []
    }

    companies = []
    for c in catalog:
        sym = c["symbol"]
        prev = prev_companies.get(sym, {})
        comp = {
            "category": c["category"],
            "company": c["company"],
            "input_ticker": c["input_ticker"],
            "symbol": sym,
            "yahoo_name": c.get("yahoo_name") or prev.get("yahoo_name"),
            "exchange": c.get("exchange") or prev.get("exchange"),
            "currency": c.get("currency") or prev.get("currency"),
            "instrument_type": c.get("instrument_type") or prev.get("instrument_type"),
            "cik": c.get("cik") or prev.get("cik"),
            "quote": quotes_by_sym.get(sym) or prev.get("quote") or {},
            "scanner": scanner_by_sym.get(sym) or prev.get("scanner") or {},
            "news": news_by_sym.get(sym) if news_by_sym.get(sym) is not None else (prev.get("news") or []),
            "analyst": analyst_by_sym.get(sym) or prev.get("analyst"),
        }
        if sym in phase23_by_sym:
            comp["phase23"] = _compact_phase23_summary(phase23_by_sym[sym])
        companies.append(comp)

    counts = {
        "total_entries": len(companies),
        "unique_symbols": len({c["symbol"] for c in companies}),
        "with_quotes": sum(1 for c in companies if c.get("quote", {}).get("price") is not None),
        "with_scanner_signals": len(watchlist_doc["hits"]),
        "with_news_7d": sum(1 for c in companies if c.get("news")),
        "with_sec_metrics": sum(1 for c in companies if (c.get("analyst") or {}).get("summary")),
        "pelosi_2026_ptrs": len(congress_ptrs.get("pelosi_2026") or []),
        "recent_house_ptrs_45d": len(congress_ptrs.get("recent_house_ptrs_45d") or []),
        "portfolio_holdings": len((portfolio_doc or {}).get("holdings") or []),
    }

    dash = {
        "generated_at": now_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "market_clock": format_market_clock(now_utc),
        "counts": counts,
        "categories": categories,
        "companies": companies,
        "watchlist_hits": watchlist_doc["hits"],
        "congress_ptrs": congress_ptrs,
        "phase23": phase23_doc,
        "portfolio": portfolio_doc,
    }
    write_json(DASHBOARD_DATA_PATH, dash, compact=True)
    log(
        f"EOD Screener complete: {counts['with_scanner_signals']}/{counts['total_entries']} setups, "
        f"{counts['with_quotes']} quotes, {counts['with_news_7d']} news."
    )

    if push:
        sync_and_push_dashboard(f"EOD Screener update ({ny_now.strftime('%Y-%m-%d %H:%M ET')})")

    if send_mail:
        _email_phase1_summary(ny_now, watchlist_doc, companies)

    return dash


# ------------------------------------------------------------------ Intraday ORB & Odds

def _slim_tm(doc):
    """Strip sample_paths (160x75 array) so each ticker stays ~12 KB instead of ~150 KB."""
    if not doc:
        return None
    mc = {k: v for k, v in (doc.get("mc") or {}).items() if k != "sample_paths"}
    return {
        "created_at": doc.get("created_at"),
        "source": doc.get("source"),
        "data": doc.get("data"),
        "plan": doc.get("plan"),
        "mc": mc,
        "history": doc.get("history"),
        "verdict": doc.get("verdict"),
        "verdict_notes": doc.get("verdict_notes"),
        "warnings": doc.get("warnings"),
        "note": doc.get("note"),
    }


def _compact_phase23_summary(item):
    tm = item.get("timemachine") or {}
    mc = tm.get("mc") or {}
    hist = tm.get("history") or item.get("history") or {}
    return {
        "date": item.get("date"),
        "entry_status": item.get("entry_status"),
        "entry_phase": item.get("entry_phase"),
        "entry_price": (item.get("plan") or {}).get("entry"),
        "entry_time": (item.get("plan") or {}).get("entry_time"),
        "stop": (item.get("plan") or {}).get("stop"),
        "target": (item.get("plan") or {}).get("target"),
        "reward_risk": (item.get("plan") or {}).get("reward_risk"),
        "projected": bool((item.get("plan") or {}).get("projected")),
        "p_target": mc.get("p_target"),
        "p_stop": mc.get("p_stop"),
        "p_neither": mc.get("p_neither"),
        "p_green": mc.get("p_green"),
        "avg_R": mc.get("avg_R"),
        "verdict": tm.get("verdict"),
        "hist_triggered": hist.get("triggered"),
        "hist_sessions": hist.get("sessions"),
        "hist_target": hist.get("target"),
        "hist_stop": hist.get("stop"),
        "hist_avg_R": hist.get("avg_R"),
    }


def _tm_cache_key(sym, day_str, entry_bar, entry, stop, target):
    return f"{sym}|{day_str}|{entry_bar}|{entry:.2f}|{stop:.2f}|{target:.2f}"


def _build_projected_plan(sym, day_str, or_high, or_low, cfg, day_obj):
    """Build a projected ORB plan (stop=or_mid, target=2R) while waiting for a breakout."""
    if or_high is None or or_low is None or or_high <= or_low:
        return None
    or_h_d = exit_mod.cents(or_high)
    or_l_d = exit_mod.cents(or_low)
    entry_d = or_h_d + Decimal("0.01")
    try:
        comp = exit_mod.compute(entry_d, "or_mid", None, "r", Decimal("2"), float(or_h_d), float(or_l_d))
        flat_by, _ = exit_mod.resolve_flat_by(day_obj, None, cfg, None)
    except Exception:
        return None
    return {
        "created_by": "trader-exit",
        "symbol": sym,
        "side": "buy",
        "date": day_str,
        "setup": "orb",
        "projected": True,
        "entry": float(comp["entry"]),
        "entry_time": None,
        "entry_bar": None,
        "interval": "5m",
        "opening_range": {"high": float(or_h_d), "low": float(or_l_d), "minutes": 15},
        "stop": float(comp["stop"]),
        "stop_rule": "or_mid",
        "stop_label": comp["stop_label"],
        "target": float(comp["target"]),
        "target_r": 2.0,
        "target_label": comp["target_label"],
        "risk_per_share": float(comp["risk"]),
        "reward_risk": float(comp["reward_risk"]),
        "flat_by": flat_by,
    }


def _register_plan_alerts(plan, cfg):
    """Register per-symbol stop, target, and flat-by alerts in trader/alerts.json."""
    doc = alerts_mod._read(ALERTS_RULES_PATH, {"rules": []})
    doc.setdefault("rules", [])
    sym = plan["symbol"].upper()
    slug = sym.lower()
    flat_by = plan.get("flat_by") or (cfg or {}).get("flat_by") or "15:55"
    day_str = plan["date"]
    new_rules = [
        {
            "id": f"{slug}-plan-stop",
            "symbol": sym,
            "type": "stop",
            "price": float(plan["stop"]),
            "date": day_str,
            "note": f"exit plan stop ({plan['stop_label']})",
        },
        {
            "id": f"{slug}-plan-target",
            "symbol": sym,
            "type": "target",
            "price": float(plan["target"]),
            "date": day_str,
            "note": f"exit plan target ({plan.get('target_label', '2R')})",
        },
        {
            "id": f"{slug}-plan-flat",
            "symbol": sym,
            "type": "time",
            "at": flat_by,
            "before_close": True,
            "date": day_str,
            "label": f"flat by close ({sym})",
        },
    ]
    ids = {r["id"] for r in new_rules}
    # Keep existing rules unless same id or stale plan rules from an earlier date
    kept = [
        r for r in doc["rules"]
        if r.get("id") not in ids and not (
            str(r.get("id", "")).endswith(("-plan-stop", "-plan-target", "-plan-flat"))
            and r.get("date") and r.get("date") < day_str
        )
    ]
    doc["rules"] = kept + new_rules
    alerts_mod._write(ALERTS_RULES_PATH, doc)


def run_phase23(now_utc=None, force=False, push=True, send_mail=True):
    now_utc = now_utc or alerts_mod.parse_now(None)
    ny_now = alerts_mod.to_eastern(now_utc)
    day_obj = ny_now.date()
    day_str = day_obj.isoformat()
    status = alerts_mod.market_status(now_utc)

    if not force and not status["open"] and ny_now.time() < datetime.time(9, 45):
        log(f"Intraday ORB skipped: market closed ({status['reason']}) at {status['now_new_york']} ET.")
        return None

    watchlist = read_json(WATCHLIST_PATH)
    if not watchlist or not watchlist.get("hits"):
        log("Intraday ORB skipped: no EOD Screener hits found.")
        return None

    catalog = load_catalog()
    cat_by_sym = {c["symbol"]: c for c in catalog}
    cfg = read_json(CONFIG_PATH, {}) or {}
    entry_cfg = entry_mod.read_config(CONFIG_PATH)

    prev_p23 = read_json(PHASE23_PATH, {}) or {}
    prev_same_day = prev_p23.get("date") == day_str
    prev_items_by_sym = {it["symbol"]: it for it in (prev_p23.get("items") or [])} if prev_same_day else {}

    hits = watchlist["hits"]
    us_hits = []
    skipped_non_us = []
    for h in hits:
        sym = h["symbol"].upper()
        meta = cat_by_sym.get(sym, {})
        if is_us_symbol(sym, meta.get("exchange")):
            us_hits.append((h, meta))
        else:
            skipped_non_us.append({
                "symbol": sym,
                "company": meta.get("company", sym),
                "exchange": meta.get("exchange"),
                "currency": meta.get("currency"),
                "setups": h.get("setups") or [],
                "reason": "Non-US listing (outside NYSE 09:30-16:00 ET session)",
            })

    log(f"Starting Intraday ORB & Odds for {len(us_hits)} US EOD Screener hits (date {day_str}, {ny_now.strftime('%H:%M ET')})")

    items = []
    newly_triggered = []
    latest_quotes = {}
    errors = []

    us_hit_syms = [h["symbol"].upper() for h, _ in us_hits]
    alpaca_snaps = market_data_mod.get_alpaca_snapshots(us_hit_syms) if market_data_mod.alpaca_configured() else {}
    td_fallback_used = 0

    for idx, (hit, meta) in enumerate(us_hits):
        sym = hit["symbol"].upper()
        if idx:
            time.sleep(0.5)
        chart_text = None
        try:
            chart_text = tm_mod.fetch_chart(sym)
            chart_raw = json.loads(chart_text)
            if market_data_mod.alpaca_configured() and not market_data_mod._is_non_us_suffix(sym):
                try:
                    alp_bars = market_data_mod.get_alpaca_bars(sym, timeframe="5Min", limit=20000, days=200)
                    merged_text, added = _merge_alpaca_into_yahoo_chart_text(sym, chart_text, alp_bars)
                    if added > 0:
                        chart_text = merged_text
                        chart_raw = json.loads(chart_text)
                        log(f"{sym}: stitched +{added} Alpaca IEX 5m bars into Yahoo 60d chart (200d hybrid)")
                except Exception as alp_exc:
                    log(f"{sym}: Alpaca 200d stitch warning ({alp_exc})")
        except Exception as exc:
            msg = f"{sym}: Yahoo fetch error ({exc})"
            if market_data_mod.alpaca_configured() and not market_data_mod._is_non_us_suffix(sym):
                try:
                    alp_bars = market_data_mod.get_alpaca_bars(sym, timeframe="5Min", limit=20000, days=200)
                    chart_text = _alpaca_bars_to_yahoo_chart_text(sym, alp_bars, snap=alpaca_snaps.get(sym))
                    if chart_text:
                        chart_raw = json.loads(chart_text)
                        log(f"{sym}: recovered using {len(alp_bars)} Alpaca IEX 5m bars")
                except Exception as alp_exc:
                    msg += f"; Alpaca bars fallback error ({alp_exc})"
                    chart_text = None
            if not chart_text:
                errors.append(msg)
                log(msg)
                fallback_q = _market_data_quote_for_alerts(alpaca_snaps.get(sym), now_utc)
                if not fallback_q and td_fallback_used < 6:
                    td_fallback_used += 1
                    fallback_q = _market_data_quote_for_alerts(market_data_mod.get_latest_price(sym), now_utc)
                if fallback_q:
                    latest_quotes[sym] = fallback_q
                if sym in prev_items_by_sym:
                    items.append(prev_items_by_sym[sym])
                continue

        # Parse 5m chart for entry.py
        try:
            chart_parsed = entry_mod.parse_chart(chart_text, sym)
        except Exception as exc:
            msg = f"{sym}: parse_chart error ({exc})"
            errors.append(msg)
            log(msg)
            if sym in prev_items_by_sym:
                items.append(prev_items_by_sym[sym])
            continue

        # Capture latest price for alerts.py (Yahoo primary, Alpaca IEX / Twelve Data fallback)
        res_obj = ((chart_raw.get("chart") or {}).get("result") or [{}])[0]
        res_meta = res_obj.get("meta") or {}
        if res_meta.get("regularMarketPrice") is not None:
            res_ts = res_obj.get("timestamp") or []
            res_closes = (((res_obj.get("indicators") or {}).get("quote") or [{}])[0]).get("close") or []
            res_bars = [(ts, c) for ts, c in zip(res_ts, res_closes) if ts is not None and c is not None]
            alp_prev = (alpaca_snaps.get(sym) or {}).get("prev_close")
            latest_quotes[sym] = {
                "symbol": sym,
                "price": float(res_meta["regularMarketPrice"]),
                "prev_close": _resolve_prev_close(res_meta, bars=res_bars, fallback_prev=alp_prev),
                "open": None,
                "high": res_meta.get("regularMarketDayHigh"),
                "low": res_meta.get("regularMarketDayLow"),
                "time": now_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
                "currency": res_meta.get("currency"),
                "source": "yahoo",
            }
        elif sym in alpaca_snaps:
            fallback_q = _market_data_quote_for_alerts(alpaca_snaps.get(sym), now_utc)
            if fallback_q:
                latest_quotes[sym] = fallback_q
        elif td_fallback_used < 6:
            td_fallback_used += 1
            fallback_q = _market_data_quote_for_alerts(market_data_mod.get_latest_price(sym), now_utc)
            if fallback_q:
                latest_quotes[sym] = fallback_q

        eval_res = entry_mod.evaluate(
            chart_parsed, now_utc, setup="orb", or_minutes=15, interval="5m", cfg=entry_cfg
        )
        entry_pub = entry_mod.public(eval_res)
        orr = entry_pub.get("opening_range") or {}
        or_high = orr.get("high")
        or_low = orr.get("low")

        prev_it = prev_items_by_sym.get(sym, {})
        prev_tm = prev_it.get("timemachine")
        prev_hist = prev_it.get("history")

        plan_doc = None
        tm_doc = None
        history_doc = None
        tm_error = None

        if entry_pub["status"] == "triggered":
            trig = entry_pub["trigger"]
            try:
                or_h_d = exit_mod.cents(or_high)
                or_l_d = exit_mod.cents(or_low)
                comp = exit_mod.compute(trig["price"], "or_mid", None, "r", Decimal("2"), float(or_h_d), float(or_l_d))
                t_obj = exit_mod.parse_clock(trig["time"], "entry_time")
                flat_by, _ = exit_mod.resolve_flat_by(day_obj, None, cfg, t_obj)
                plan_doc = {
                    "created_by": "trader-exit",
                    "symbol": sym,
                    "side": "buy",
                    "date": day_str,
                    "setup": "orb",
                    "projected": False,
                    "entry": float(comp["entry"]),
                    "entry_time": exit_mod.ampm(t_obj),
                    "entry_bar": trig["bar_index"],
                    "interval": "5m",
                    "opening_range": {"high": float(or_h_d), "low": float(or_l_d), "minutes": 15},
                    "stop": float(comp["stop"]),
                    "stop_rule": "or_mid",
                    "stop_label": comp["stop_label"],
                    "target": float(comp["target"]),
                    "target_r": float(comp["target_r"]),
                    "target_label": comp["target_label"],
                    "risk_per_share": float(comp["risk"]),
                    "reward_risk": float(comp["reward_risk"]),
                    "flat_by": flat_by,
                }
            except Exception as exc:
                tm_error = f"exit plan error: {exc}"

            if plan_doc:
                cache_key = _tm_cache_key(
                    sym, day_str, plan_doc["entry_bar"], plan_doc["entry"], plan_doc["stop"], plan_doc["target"]
                )
                if prev_tm and prev_it.get("tm_cache_key") == cache_key:
                    tm_doc = prev_tm
                    history_doc = prev_tm.get("history")
                else:
                    try:
                        tm_norm = tm_mod.normalize_plan(plan_doc, src="pipeline")
                        full_tm = tm_mod.time_machine(
                            chart_text, tm_norm, now_utc, replays=10000, seed=19, window=2,
                            until=plan_doc["flat_by"], source="yahoo"
                        )
                        tm_doc = _slim_tm(full_tm)
                        history_doc = tm_doc.get("history")
                    except Exception as exc:
                        tm_error = f"timemachine error: {exc}"
                _register_plan_alerts(plan_doc, cfg)
                if prev_it.get("entry_status") != "triggered":
                    newly_triggered.append(sym)
        else:
            # Waiting / expired / no-data: build projected plan if OR formed & compute 60-day ORB history
            if or_high is not None and or_low is not None:
                plan_doc = _build_projected_plan(sym, day_str, or_high, or_low, cfg, day_obj)
            if prev_hist and prev_hist.get("sessions"):
                history_doc = prev_hist
            else:
                try:
                    result = tm_mod.chart_result(chart_text, sym)
                    _, bars, _ = tm_mod.parse_bars(result, now_utc)
                    days = tm_mod.split_sessions(bars)
                    sessions, _ = tm_mod.full_sessions(days, day_str)
                    if len(sessions) >= tm_mod.MIN_SESSIONS:
                        flat_hm = (cfg.get("flat_by") or "15:55")
                        end_min = tm_mod.EARLY_MIN if day_str in tm_mod.NYSE_EARLY_CLOSE else tm_mod.CLOSE_MIN
                        until_min = min(tm_mod.parse_clock(flat_hm, "flat_by"), end_min)
                        last_idx = (until_min - tm_mod.OPEN_MIN) // 5 - 1
                        rule = {"setup": "orb", "or_minutes": 15, "stop_rule": "or_mid", "target_r": 2.0}
                        history_doc = tm_mod.history_replay(sessions, rule, last_idx, side="buy")
                except Exception as exc:
                    tm_error = f"history error: {exc}"

        item = {
            "symbol": sym,
            "company": meta.get("company", sym),
            "category": meta.get("category", ""),
            "exchange": meta.get("exchange", ""),
            "currency": meta.get("currency", "USD"),
            "date": day_str,
            "scanner_setups": hit.get("setups") or [],
            "scanner_rsi": hit.get("rsi"),
            "entry_status": entry_pub["status"],
            "entry_phase": entry_pub.get("phase"),
            "entry_reason": entry_pub.get("reason"),
            "opening_range": orr,
            "trigger": entry_pub.get("trigger"),
            "last": entry_pub.get("last"),
            "plan": plan_doc,
            "timemachine": tm_doc,
            "history": history_doc,
            "tm_cache_key": (
                _tm_cache_key(sym, day_str, plan_doc["entry_bar"], plan_doc["entry"], plan_doc["stop"], plan_doc["target"])
                if (plan_doc and not plan_doc.get("projected")) else None
            ),
            "error": tm_error,
        }
        items.append(item)

    # Sort: triggered first (by avg_R desc), then waiting (closest to OR high), then expired/other
    def _sort_key(it):
        st = it["entry_status"]
        if st == "triggered":
            avg_r = ((it.get("timemachine") or {}).get("mc") or {}).get("avg_R")
            return (0, -(avg_r if avg_r is not None else -999.0), it["symbol"])
        if st == "waiting":
            vs = (it.get("last") or {}).get("vs_level_pct")
            return (1, -(vs if vs is not None else -999.0), it["symbol"])
        return (2, 0.0, it["symbol"])

    items.sort(key=_sort_key)

    # Evaluate alerts against fresh quotes
    rings = check_alerts_now(now_utc, quotes_override=latest_quotes, send_mail=send_mail)

    counts = {
        "scanner_hits": len(hits),
        "us_candidates": len(us_hits),
        "non_us_skipped": len(skipped_non_us),
        "triggered": sum(1 for it in items if it["entry_status"] == "triggered"),
        "waiting": sum(1 for it in items if it["entry_status"] == "waiting"),
        "expired": sum(1 for it in items if it["entry_status"] == "expired"),
        "no_data": sum(1 for it in items if it["entry_status"] == "no-data"),
        "timemachine_ready": sum(1 for it in items if it.get("timemachine")),
        "history_ready": sum(1 for it in items if (it.get("history") or {}).get("sessions")),
        "positive_edge": sum(
            1 for it in items
            if (((it.get("timemachine") or {}).get("mc") or {}).get("avg_R") or 0) > 0
        ),
    }

    phase23_doc = {
        "generated_at": now_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "ny_time": ny_now.strftime("%Y-%m-%d %H:%M ET"),
        "date": day_str,
        "market_open": status["open"],
        "counts": counts,
        "items": items,
        "skipped_non_us": skipped_non_us,
        "alerts_rung": rings,
        "errors": errors,
    }
    write_json(PHASE23_PATH, phase23_doc, compact=True)
    candle_doc = _run_candle_batch(now_utc)

    # Merge into dashboard_data.json
    dash = read_json(DASHBOARD_DATA_PATH)
    if dash:
        p23_map = {it["symbol"]: _compact_phase23_summary(it) for it in items}
        for c in dash.get("companies") or []:
            sym = c["symbol"]
            if sym in p23_map:
                c["phase23"] = p23_map[sym]
            else:
                c.pop("phase23", None)
            if sym in latest_quotes:
                q = latest_quotes[sym]
                prev_c = q.get("prev_close") or c.get("quote", {}).get("prev_close")
                chg = round((q["price"] / prev_c - 1.0) * 100.0, 2) if prev_c else c.get("quote", {}).get("change_pct")
                c["quote"] = {
                    "price": q["price"],
                    "prev_close": prev_c,
                    "change_pct": chg,
                    "moving": (abs(chg) >= 3.0) if chg is not None else False,
                    "volume": c.get("quote", {}).get("volume"),
                    "as_of": q["time"],
                }
        dash["generated_at"] = now_utc.strftime("%Y-%m-%dT%H:%M:%SZ")
        dash["market_clock"] = format_market_clock(now_utc)
        dash["phase23"] = phase23_doc
        portfolio_doc = read_json(PORTFOLIO_PATH)
        if portfolio_doc is not None:
            dash["portfolio"] = portfolio_doc
            if isinstance(dash.get("counts"), dict):
                dash["counts"]["portfolio_holdings"] = len(portfolio_doc.get("holdings") or [])
        write_json(DASHBOARD_DATA_PATH, dash, compact=True)

    log(
        f"Intraday ORB & Odds complete: {counts['triggered']} triggered, {counts['waiting']} waiting, "
        f"{counts['timemachine_ready']} Time Machine MC runs, {counts['history_ready']} 200d histories."
    )

    if push:
        sync_and_push_dashboard(
            f"Intraday ORB & Odds update ({ny_now.strftime('%Y-%m-%d %H:%M ET')}: "
            f"{counts['triggered']} triggered)"
        )

    if send_mail and newly_triggered:
        trig_items = [it for it in items if it["symbol"] in set(newly_triggered)]
        candle_by_sym = {
            r["symbol"]: r for r in ((candle_doc or {}).get("results") or []) if r.get("symbol")
        }
        _email_new_triggers(ny_now, trig_items, candle_by_sym=candle_by_sym)

    return phase23_doc


def check_alerts_now(now_utc=None, quotes_override=None, send_mail=True):
    """Evaluate trader/alerts.json rules and email any newly rung alerts."""
    now_utc = now_utc or alerts_mod.parse_now(None)
    doc = alerts_mod._read(ALERTS_RULES_PATH, None)
    if not doc or not doc.get("rules"):
        return []
    rules = doc["rules"]
    status = alerts_mod.market_status(now_utc)
    watched = [r for r in rules if alerts_mod.active(r, status["date"])]
    if not watched:
        return []
    syms = alerts_mod._dedupe(
        [str(r.get("symbol", "")).upper() for r in watched if r.get("type") not in alerts_mod.NO_QUOTE]
    )
    quotes = {}
    missing_syms = []
    for s in syms:
        if quotes_override and s in quotes_override:
            quotes[s] = quotes_override[s]
        else:
            missing_syms.append(s)
    if missing_syms:
        fetched, _ = alerts_mod.get_quotes(missing_syms, "yahoo", None)
        quotes.update(fetched)
        still_missing = [s for s in missing_syms if s not in quotes]
        if still_missing and (market_data_mod.alpaca_configured() or market_data_mod.twelvedata_configured()):
            snaps = market_data_mod.get_alpaca_snapshots(still_missing) if market_data_mod.alpaca_configured() else {}
            td_calls = 0
            for s in still_missing:
                md_q = snaps.get(s)
                if not md_q and td_calls < 6:
                    td_calls += 1
                    md_q = market_data_mod.get_latest_price(s)
                aq = _market_data_quote_for_alerts(md_q, now_utc)
                if aq:
                    quotes[s] = aq

    state = alerts_mod._read(ALERTS_STATE_PATH, {})
    rings, state = alerts_mod.evaluate(rules, quotes, status, state, now_utc)
    alerts_mod._write(ALERTS_STATE_PATH, state)
    if quotes:
        alerts_mod.write_prices(PRICES_PATH, quotes, now_utc, "yahoo")

    if rings:
        for r in rings:
            log(f"ALERT RUNG: {r['message']}")
        if send_mail:
            _email_alert_rings(alerts_mod.to_eastern(now_utc), rings)
    return rings


# ------------------------------------------------------------------ Git Sync

def sync_and_push_dashboard(commit_msg):
    """Copy updated JSON files into kashifinayat.github.io/Day-Trader_Dashboard/data/ and push."""
    if os.path.abspath(TRADER_DIR) == os.path.abspath(PAGES_DATA_DIR):
        log("Git sync: already writing directly to Pages data directory; skipping copy.")
        return False
    if not os.path.isdir(PAGES_DASHBOARD_DIR):
        log(f"Git sync skipped: {PAGES_DASHBOARD_DIR} not found")
        return False
    os.makedirs(os.path.join(PAGES_DATA_DIR, "state"), exist_ok=True)
    copies = [
        (DASHBOARD_DATA_PATH, os.path.join(PAGES_DATA_DIR, "dashboard_data.json")),
        (WATCHLIST_PATH, os.path.join(PAGES_DATA_DIR, "watchlist.json")),
        (PRICES_PATH, os.path.join(PAGES_DATA_DIR, "prices.json")),
        (METRICS_PATH, os.path.join(PAGES_DATA_DIR, "metrics.json")),
        (PELOSI_PATH, os.path.join(PAGES_DATA_DIR, "pelosi_index.json")),
        (PHASE23_PATH, os.path.join(PAGES_DATA_DIR, "phase23_data.json")),
        (CANDLE_PATH, os.path.join(PAGES_DATA_DIR, "candle.json")),
        (PORTFOLIO_PATH, os.path.join(PAGES_DATA_DIR, "portfolio.json")),
        (MARKET_DATA_PATH, os.path.join(PAGES_DATA_DIR, "market_data.json")),
        (ALERTS_RULES_PATH, os.path.join(PAGES_DATA_DIR, "alerts.json")),
        (NEWS_STATE_PATH, os.path.join(PAGES_DATA_DIR, "state", "news.json")),
        (os.path.join(TRADER_DIR, "universe.txt"), os.path.join(PAGES_DATA_DIR, "universe.txt")),
    ]
    for src, dst in copies:
        if os.path.isfile(src):
            with open(src, "rb") as rf:
                data = rf.read()
            with open(dst, "wb") as wf:
                wf.write(data)

    # Stage ONLY Day-Trader_Dashboard/data so unrelated local edits are untouched
    rel_data = os.path.relpath(PAGES_DATA_DIR, REPO_PAGES_DIR)
    subprocess.run(["git", "-C", REPO_PAGES_DIR, "add", rel_data], check=True)
    diff = subprocess.run(
        ["git", "-C", REPO_PAGES_DIR, "diff", "--cached", "--quiet", "--", rel_data]
    )
    if diff.returncode == 0:
        log("Git sync: no changes in Day-Trader_Dashboard/data to commit.")
        return False
    subprocess.run(
        ["git", "-C", REPO_PAGES_DIR, "commit", "-m", commit_msg, "--", rel_data],
        check=True,
    )
    res = subprocess.run(
        ["git", "-C", REPO_PAGES_DIR, "push", "origin", "master"],
        capture_output=True, text=True,
    )
    if res.returncode != 0:
        log(f"Git push error: {res.stderr.strip()}")
        return False
    log(f"Git pushed to origin master: {commit_msg}")
    return True


# ------------------------------------------------------------------ Emails

def _email_phase1_summary(ny_now, watchlist_doc, companies):
    hits = watchlist_doc.get("hits") or []
    us_hits = [h for h in hits if is_us_symbol(h["symbol"])]
    movers = sorted(
        [c for c in companies if (c.get("quote") or {}).get("moving")],
        key=lambda c: abs((c["quote"] or {}).get("change_pct") or 0),
        reverse=True,
    )
    imp_8k = []
    for c in companies:
        for n in c.get("news") or []:
            if n.get("important"):
                imp_8k.append((c["symbol"], n.get("title", ""), n.get("time", "")))

    subject = f"[Day Trader] EOD Screener Pre-Market: {len(hits)}/{len(companies)} Setups ({ny_now.strftime('%Y-%m-%d')})"
    lines = [
        f"EOD Screener ({ny_now.strftime('%Y-%m-%d %H:%M ET')})",
        f"Setups Found: {len(hits)} / {len(companies)} companies ({len(us_hits)} US-listed queued for Intraday ORB & Odds)",
        f"Dashboard: {DASHBOARD_URL}",
        "",
        "Top Scanner Hits:",
    ]
    for h in hits[:20]:
        lines.append(
            f"  - {h['symbol']:<7} ${h['price']:<8.2f} RSI {str(h.get('rsi')):<5} [{', '.join(h.get('setups') or [])}]"
        )
    if movers:
        lines += ["", f"Big Movers (>=3%): {len(movers)}"]
        for c in movers[:10]:
            q = c["quote"]
            lines.append(f"  - {c['symbol']:<7} {q.get('change_pct'):+.2f}% (${q.get('price')})")
    if imp_8k:
        lines += ["", f"Important SEC 8-K Filings (7d): {len(imp_8k)}"]
        for sym, title, ts in imp_8k[:10]:
            lines.append(f"  - {sym}: {title} ({ts[:16]})")

    rows_html = "".join(
        f"<tr><td><b>{html.escape(h['symbol'])}</b></td><td>${h['price']:.2f}</td>"
        f"<td>{h.get('rsi') if h.get('rsi') is not None else '--'}</td>"
        f"<td>{html.escape(', '.join(h.get('setups') or []))}</td></tr>"
        for h in hits[:25]
    )
    html_body = f"""
    <html><body style="font-family:Arial,sans-serif;color:#111827">
      <h2>EOD Screener — {ny_now.strftime('%Y-%m-%d %H:%M ET')}</h2>
      <p><b>{len(hits)} / {len(companies)}</b> daily bar setups ({len(us_hits)} US tickers queued for Intraday ORB &amp; Odds).</p>
      <p><a href="{DASHBOARD_URL}">Open Live Dashboard &rarr;</a></p>
      <table border="1" cellpadding="6" cellspacing="0" style="border-collapse:collapse;font-size:13px">
        <tr style="background:#f3f4f6"><th>Symbol</th><th>Price</th><th>RSI-14</th><th>Setups</th></tr>
        {rows_html}
      </table>
    </body></html>
    """
    ok, msg = mailer_mod.send_email(subject, "\n".join(lines), html_body=html_body)
    log(msg)


def _format_candle_summary(c_res):
    if not c_res:
        return None
    v = c_res.get("verdict") or "--"
    m = c_res.get("metrics") or {}
    notes = (c_res.get("reasons") or []) + (c_res.get("warnings") or [])
    if notes:
        return f"Candle: {v} ({'; '.join(notes)})"
    parts = []
    if m.get("body_ratio") is not None:
        parts.append(f"body {m['body_ratio']:.2f}")
    if m.get("upper_wick_ratio") is not None:
        parts.append(f"wick {m['upper_wick_ratio']:.2f}")
    if m.get("close_pos") is not None:
        parts.append(f"close {m['close_pos']:.2f}")
    if m.get("range_atr") is not None:
        parts.append(f"{m['range_atr']:.2f}x ATR")
    if m.get("vol_mult_or") is not None:
        parts.append(f"{m['vol_mult_or']:.2f}x OR vol")
    return f"Candle: {v}" + (f" ({', '.join(parts)})" if parts else "")


def _email_new_triggers(ny_now, trig_items, candle_by_sym=None):
    if candle_by_sym is None:
        cdoc = read_json(CANDLE_PATH) or {}
        candle_by_sym = {r["symbol"]: r for r in (cdoc.get("results") or []) if r.get("symbol")}
    syms = ", ".join(it["symbol"] for it in trig_items[:6])
    extra = f" +{len(trig_items) - 6} more" if len(trig_items) > 6 else ""
    subject = f"[Day Trader] ORB Triggered ({len(trig_items)}): {syms}{extra}"
    lines = [
        f"Intraday ORB Triggers + Time Machine + Trigger Audit ({ny_now.strftime('%Y-%m-%d %H:%M ET')})",
        f"Dashboard: {DASHBOARD_URL}",
        "",
    ]
    rows_html = []
    for it in trig_items:
        p = it.get("plan") or {}
        tm = it.get("timemachine") or {}
        mc = tm.get("mc") or {}
        hist = tm.get("history") or {}
        pt = f"{mc['p_target'] * 100:.1f}%" if mc.get("p_target") is not None else "--"
        ps = f"{mc['p_stop'] * 100:.1f}%" if mc.get("p_stop") is not None else "--"
        avgr = f"{mc['avg_R']:+.3f}R" if mc.get("avg_R") is not None else "--"
        hr = (
            f"{hist.get('target', 0)}/{hist.get('triggered', 0)} target (avg {hist['avg_R']:+.2f}R)"
            if hist.get("triggered") else "n/a"
        )
        candle_line = _format_candle_summary(candle_by_sym.get(it["symbol"]))
        lines.append(
            f"- {it['symbol']} @ ${p.get('entry')} ({p.get('entry_time')}) | "
            f"Stop ${p.get('stop')} | Target ${p.get('target')} | "
            f"TM: Target {pt} vs Stop {ps}, Avg {avgr} | Hist: {hr}"
        )
        if candle_line:
            lines.append(f"  {candle_line}")
        if tm.get("verdict"):
            lines.append(f"  Verdict: {tm['verdict']}")
        rows_html.append(
            f"<tr><td><b>{html.escape(it['symbol'])}</b></td>"
            f"<td>${p.get('entry', 0):.2f} ({html.escape(str(p.get('entry_time') or ''))})</td>"
            f"<td>${p.get('stop', 0):.2f}</td><td>${p.get('target', 0):.2f}</td>"
            f"<td>{pt} / {ps}</td><td><b>{avgr}</b></td><td>{html.escape(hr)}</td>"
            f"<td>{html.escape(candle_line or '--')}</td>"
            f"<td>{html.escape(str(tm.get('verdict') or '--'))}</td></tr>"
        )
    html_body = f"""
    <html><body style="font-family:Arial,sans-serif;color:#111827">
      <h2>New ORB Triggers &amp; Time Machine ({ny_now.strftime('%Y-%m-%d %H:%M ET')})</h2>
      <p><a href="{DASHBOARD_URL}">Open Time Machine Dashboard &rarr;</a></p>
      <table border="1" cellpadding="6" cellspacing="0" style="border-collapse:collapse;font-size:13px">
        <tr style="background:#f3f4f6">
          <th>Symbol</th><th>Entry</th><th>Stop</th><th>2R Target</th>
          <th>TM Target/Stop</th><th>TM Avg R</th><th>200d History</th><th>Candle</th><th>Verdict</th>
        </tr>
        {''.join(rows_html)}
      </table>
      <p style="font-size:12px;color:#6b7280">Education &amp; alerts only — not financial advice. Verify live quotes at your broker.</p>
    </body></html>
    """
    ok, msg = mailer_mod.send_email(subject, "\n".join(lines), html_body=html_body)
    log(msg)


def _email_alert_rings(ny_now, rings):
    subject = f"[Day Trader] ALERT: {len(rings)} price/time rule(s) hit ({ny_now.strftime('%H:%M ET')})"
    lines = [
        f"Trader Alerts ({ny_now.strftime('%Y-%m-%d %H:%M ET')})",
        f"Dashboard: {DASHBOARD_URL}",
        "",
    ] + [f"- {r['message']}" for r in rings]
    html_items = "".join(f"<li>{html.escape(r['message'])}</li>" for r in rings)
    html_body = f"""
    <html><body style="font-family:Arial,sans-serif;color:#111827">
      <h2>Trader Alerts — {ny_now.strftime('%Y-%m-%d %H:%M ET')}</h2>
      <ul>{html_items}</ul>
      <p><a href="{DASHBOARD_URL}">Open Dashboard &rarr;</a></p>
    </body></html>
    """
    ok, msg = mailer_mod.send_email(subject, "\n".join(lines), html_body=html_body)
    log(msg)


def _email_eod_summary(ny_now, phase23_doc):
    c = (phase23_doc or {}).get("counts") or {}
    items = (phase23_doc or {}).get("items") or []
    trig = [it for it in items if it.get("entry_status") == "triggered"]
    subject = f"[Day Trader] EOD Summary ({ny_now.strftime('%Y-%m-%d')}): {c.get('triggered', 0)} ORB Triggers"
    lines = [
        f"End-of-Day Summary ({ny_now.strftime('%Y-%m-%d %H:%M ET')})",
        f"Triggered: {c.get('triggered', 0)} / {c.get('us_candidates', 0)} US candidates "
        f"(Positive TM edge: {c.get('positive_edge', 0)})",
        f"Dashboard: {DASHBOARD_URL}",
        "",
    ]
    for it in trig[:20]:
        mc = ((it.get("timemachine") or {}).get("mc") or {})
        p = it.get("plan") or {}
        lines.append(
            f"- {it['symbol']}: entry ${p.get('entry')} ({p.get('entry_time')}), "
            f"TM avg_R={mc.get('avg_R')}, p_target={mc.get('p_target')}"
        )
    ok, msg = mailer_mod.send_email(subject, "\n".join(lines))
    log(msg)


# ------------------------------------------------------------------ US-ET Cron Dispatcher

def run_cron_tick(now_utc=None, push=True, send_mail=True):
    """Run from Linux cron every 5 minutes; routes work purely on US Eastern Time."""
    os.makedirs(os.path.dirname(CRON_LOCK_PATH), exist_ok=True)
    with open(CRON_LOCK_PATH, "w") as lock_fh:
        try:
            fcntl.flock(lock_fh, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            log("cron-tick: another instance is already running, skipping.")
            return 0

        now_utc = now_utc or alerts_mod.parse_now(None)
        ny_now = alerts_mod.to_eastern(now_utc)
        d = ny_now.date()
        d_str = d.isoformat()
        ok_day, why = alerts_mod.trading_day(d)
        if not ok_day:
            return 0  # Weekend or NYSE holiday

        sess = alerts_mod.session(d)
        open_t, close_t = sess
        t = ny_now.time()
        early = d_str in alerts_mod.NYSE_EARLY_CLOSE
        entry_cutoff = datetime.time(12, 30) if early else datetime.time(15, 30)
        eod_t = datetime.time(13, 5) if early else datetime.time(16, 5)

        state = read_json(CRON_STATE_PATH, {}) or {}
        changed = False

        # 1. Pre-market EOD Screener (>= 08:45 ET, once per trading day)
        if t >= datetime.time(8, 45) and state.get("phase1_date") != d_str:
            run_phase1(now_utc=now_utc, refresh_sec=False, push=push, send_mail=send_mail)
            state["phase1_date"] = d_str
            changed = True

        # 2. Intraday ORB & Odds + Time Machine + Trigger Audit (09:50 ET .. entry_cutoff, every ~10 minutes)
        if datetime.time(9, 50) <= t <= entry_cutoff:
            last_ts = float(state.get("last_phase23_ts") or 0)
            now_ts = now_utc.replace(tzinfo=datetime.timezone.utc).timestamp()
            if now_ts - last_ts >= 480:  # >= 8 min since last run (absorbs GitHub Actions cron jitter)
                run_phase23(now_utc=now_utc, force=False, push=push, send_mail=send_mail)
                state["last_phase23_ts"] = now_ts
                state["last_phase23_date"] = d_str
                changed = True

        # 3. Late-session alerts check (entry_cutoff .. close_t, catches 15:55 flat-by & stops/targets)
        elif entry_cutoff < t <= close_t:
            check_alerts_now(now_utc=now_utc, send_mail=send_mail)

        # 4. End-of-day wrap (>= eod_t, once per trading day)
        if t >= eod_t and state.get("eod_date") != d_str:
            p23 = run_phase23(now_utc=now_utc, force=True, push=push, send_mail=False)
            if send_mail and p23:
                _email_eod_summary(ny_now, p23)
            state["eod_date"] = d_str
            changed = True

        if changed:
            write_json(CRON_STATE_PATH, state)
        return 0


def main(argv=None):
    ap = argparse.ArgumentParser(description="Automated Day Trader pipeline & US-ET cron runner.")
    sub = ap.add_subparsers(dest="cmd")

    for name in ("screener", "orb", "daily-scan", "orb-scan", "phase1", "phase23", "alerts-only", "cron-tick"):
        p = sub.add_parser(name)
        p.add_argument("--now", help='Override clock ("YYYY-MM-DD HH:MM" New York or ISO Z)')
        p.add_argument("--no-push", action="store_true", help="Do not git commit/push to GitHub")
        p.add_argument("--no-email", action="store_true", help="Do not send Gmail notifications")
        if name in ("screener", "daily-scan", "phase1"):
            p.add_argument("--refresh-sec", action="store_true", help="Force refresh SEC XBRL metrics")
        if name in ("orb", "orb-scan", "phase23"):
            p.add_argument("--force", action="store_true", help="Run even when market is closed")

    a = ap.parse_args(argv)
    if not a.cmd:
        ap.print_help()
        return 1

    now_utc = alerts_mod.parse_now(a.now) if a.now else None
    push = not a.no_push
    send_mail = not a.no_email

    if a.cmd in ("screener", "daily-scan", "phase1"):
        run_phase1(now_utc=now_utc, refresh_sec=a.refresh_sec, push=push, send_mail=send_mail)
        return 0
    if a.cmd in ("orb", "orb-scan", "phase23"):
        run_phase23(now_utc=now_utc, force=a.force, push=push, send_mail=send_mail)
        return 0
    if a.cmd == "alerts-only":
        check_alerts_now(now_utc=now_utc, send_mail=send_mail)
        return 0
    if a.cmd == "cron-tick":
        return run_cron_tick(now_utc=now_utc, push=push, send_mail=send_mail)
    return 1


if __name__ == "__main__":
    sys.exit(main())
