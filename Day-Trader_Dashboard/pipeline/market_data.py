import argparse
import datetime
import json
import os
from pathlib import Path
import sys
import urllib.error
import urllib.parse
import urllib.request

DASHBOARD_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DATA_DIR = Path(os.environ.get("DAY_TRADER_DATA_DIR") or (DASHBOARD_ROOT / "data"))


def _alpaca_creds():
    key = os.environ.get("ALPACA_API_KEY", "").strip()
    secret = os.environ.get("ALPACA_API_SECRET", "").strip()
    data_url = (os.environ.get("ALPACA_DATA_URL") or "https://data.alpaca.markets/v2").strip().rstrip("/")
    if not data_url.endswith("/v2"):
        data_url = f"{data_url}/v2"
    return key, secret, data_url


def _twelvedata_key():
    return os.environ.get("TWELVE_DATA_API_KEY", "").strip()


def alpaca_configured() -> bool:
    key, secret, _ = _alpaca_creds()
    return bool(key and secret)


def twelvedata_configured() -> bool:
    return bool(_twelvedata_key())


def _http_get_json(url: str, headers: dict | None = None):
    req = urllib.request.Request(url, headers=headers or {}, method="GET")
    with urllib.request.urlopen(req, timeout=20) as resp:
        return json.loads(resp.read().decode("utf-8"))


def get_alpaca_bars(symbol: str, timeframe: str = "5Min", limit: int = 100, start: str | None = None):
    """Fetch free US intraday/historical bars from Alpaca IEX."""
    key, secret, data_url = _alpaca_creds()
    if not (key and secret):
        return []
    if start is None:
        days = 30 if timeframe in ("1Day", "1D") else 7
        start = (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=days)).strftime("%Y-%m-%dT%H:%M:%SZ")
    params = urllib.parse.urlencode({
        "symbols": symbol,
        "timeframe": timeframe,
        "limit": limit,
        "start": start,
        "feed": "iex",
        "adjustment": "split",
    })
    url = f"{data_url}/stocks/bars?{params}"
    headers = {
        "APCA-API-KEY-ID": key,
        "APCA-API-SECRET-KEY": secret,
        "Accept": "application/json",
    }
    data = _http_get_json(url, headers=headers)
    return data.get("bars", {}).get(symbol, [])


def get_alpaca_snapshots(symbols: list[str]) -> dict[str, dict]:
    """Batch-fetch latest US quotes, prev_close, OHLC, and volume via Alpaca IEX snapshots."""
    key, secret, data_url = _alpaca_creds()
    if not (key and secret):
        return {}
    us_syms = []
    seen = set()
    for raw in symbols:
        sym = (raw or "").strip().upper()
        if not sym or "." in sym or sym in seen:
            continue
        seen.add(sym)
        us_syms.append(sym)
    if not us_syms:
        return {}

    headers = {
        "APCA-API-KEY-ID": key,
        "APCA-API-SECRET-KEY": secret,
        "Accept": "application/json",
    }
    out = {}
    for i in range(0, len(us_syms), 50):
        batch = us_syms[i:i + 50]
        params = urllib.parse.urlencode({"symbols": ",".join(batch), "feed": "iex"})
        url = f"{data_url}/stocks/snapshots?{params}"
        try:
            data = _http_get_json(url, headers=headers)
        except Exception:
            continue
        if not isinstance(data, dict):
            continue
        for sym, snap in data.items():
            if not isinstance(snap, dict):
                continue
            trade = snap.get("latestTrade") or {}
            mbar = snap.get("minuteBar") or {}
            dbar = snap.get("dailyBar") or {}
            pbar = snap.get("prevDailyBar") or {}
            price = trade.get("p") or mbar.get("c") or dbar.get("c")
            if price is None:
                continue
            prev_close = pbar.get("c")
            when = trade.get("t") or mbar.get("t") or dbar.get("t") or ""
            price_f = round(float(price), 4)
            prev_f = round(float(prev_close), 4) if prev_close is not None else None
            chg_pct = round((price_f / prev_f - 1.0) * 100.0, 2) if prev_f else None
            out[sym] = {
                "symbol": sym,
                "price": price_f,
                "prev_close": prev_f,
                "change_pct": chg_pct,
                "open": dbar.get("o"),
                "high": dbar.get("h"),
                "low": dbar.get("l"),
                "volume": dbar.get("v"),
                "time": str(when),
                "source": "alpaca_iex",
            }
    return out


def get_twelvedata_quote(symbol: str):
    """Cross-check quote via Twelve Data Basic 8 (8 credits/min limit)."""
    td_key = _twelvedata_key()
    if not td_key:
        return None
    params = urllib.parse.urlencode({
        "symbol": symbol,
        "apikey": td_key,
    })
    url = f"https://api.twelvedata.com/quote?{params}"
    data = _http_get_json(url)
    if not isinstance(data, dict) or data.get("status") == "error":
        return None
    price_raw = data.get("close")
    if price_raw is None:
        return None
    prev_raw = data.get("previous_close")
    chg_raw = data.get("percent_change")
    vol_raw = data.get("volume")
    return {
        "symbol": (data.get("symbol") or symbol).upper(),
        "price": round(float(price_raw), 4),
        "prev_close": round(float(prev_raw), 4) if prev_raw else None,
        "change_pct": round(float(chg_raw), 2) if chg_raw else None,
        "open": float(data["open"]) if data.get("open") else None,
        "high": float(data["high"]) if data.get("high") else None,
        "low": float(data["low"]) if data.get("low") else None,
        "volume": int(float(vol_raw)) if vol_raw else None,
        "time": str(data.get("datetime") or ""),
        "source": "twelvedata",
    }


def get_latest_price(symbol: str, allow_twelvedata: bool = True):
    """Unified price lookup: Alpaca IEX -> Twelve Data -> None (caller falls back to Yahoo)."""
    sym = (symbol or "").strip().upper()
    if not sym:
        return None
    if "." not in sym and alpaca_configured():
        snaps = get_alpaca_snapshots([sym])
        if sym in snaps:
            return snaps[sym]
        try:
            bars = get_alpaca_bars(sym, timeframe="1Min", limit=1)
            if bars:
                return {
                    "symbol": sym,
                    "price": round(float(bars[-1]["c"]), 4),
                    "time": str(bars[-1].get("t") or ""),
                    "source": "alpaca_iex",
                }
        except Exception:
            pass
    if allow_twelvedata and twelvedata_configured():
        try:
            td = get_twelvedata_quote(sym)
            if td and td.get("price") is not None:
                return td
        except Exception:
            pass
    return None


def collect_market_quotes(symbols: list[str], max_twelvedata: int = 6) -> dict:
    """Collect quotes from Alpaca IEX (batch) and Twelve Data (capped for Basic 8 rate limit)."""
    ordered = []
    seen = set()
    for raw in symbols:
        sym = (raw or "").strip().upper()
        if sym and sym not in seen:
            seen.add(sym)
            ordered.append(sym)

    quotes = get_alpaca_snapshots(ordered) if alpaca_configured() else {}

    td_calls = 0
    if twelvedata_configured() and max_twelvedata > 0:
        for sym in ordered:
            if sym in quotes:
                continue
            if td_calls >= max_twelvedata:
                break
            td_calls += 1
            try:
                td = get_twelvedata_quote(sym)
                if td and td.get("price") is not None:
                    quotes[sym] = td
            except Exception:
                continue

    return {
        "generated_at": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "providers": {
            "alpaca_iex": alpaca_configured(),
            "twelvedata": twelvedata_configured(),
        },
        "requested": len(ordered),
        "count": len(quotes),
        "quotes": quotes,
    }


def _load_symbols_from_args(args) -> list[str]:
    syms = list(args.symbols or [])
    if args.catalog and args.catalog.is_file():
        try:
            cat = json.loads(args.catalog.read_text(encoding="utf-8"))
            syms.extend(c["symbol"] for c in cat if isinstance(c, dict) and c.get("symbol"))
        except Exception:
            pass
    if args.portfolio and args.portfolio.is_file():
        try:
            pf = json.loads(args.portfolio.read_text(encoding="utf-8"))
            for row in (pf.get("holdings") or []) + (pf.get("positions") or []):
                s = row.get("symbol") or row.get("ticker")
                if s:
                    syms.append(s)
        except Exception:
            pass
    return syms


def _write_json_atomic(path: Path, payload: dict):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def main(argv=None):
    ap = argparse.ArgumentParser(description="Fetch Alpaca IEX and Twelve Data quotes into market_data.json.")
    ap.add_argument("--symbols", nargs="*", default=[], help="Explicit ticker symbols")
    ap.add_argument("--catalog", type=Path, default=DEFAULT_DATA_DIR / "companies_96.json")
    ap.add_argument("--portfolio", type=Path, default=DEFAULT_DATA_DIR / "portfolio.json")
    ap.add_argument("--max-twelvedata", type=int, default=6, help="Cap Twelve Data lookups per run (Basic 8 = 8/min)")
    ap.add_argument("--write", type=Path, default=DEFAULT_DATA_DIR / "market_data.json")
    args = ap.parse_args(argv)

    if not (alpaca_configured() or twelvedata_configured()):
        print("Market data sync skipped: ALPACA_API_KEY/SECRET and TWELVE_DATA_API_KEY not configured.")
        return 0

    syms = _load_symbols_from_args(args)
    doc = collect_market_quotes(syms, max_twelvedata=args.max_twelvedata)
    _write_json_atomic(args.write, doc)
    print(f"Collected {doc['count']}/{doc['requested']} market_data quotes -> {args.write}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
