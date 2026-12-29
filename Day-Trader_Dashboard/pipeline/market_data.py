import argparse
import datetime
import json
import os
from pathlib import Path
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

DASHBOARD_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DATA_DIR = Path(os.environ.get("DAY_TRADER_DATA_DIR") or (DASHBOARD_ROOT / "data"))
DEFAULT_ALPACA_DATA_URL = "https://data.alpaca.markets/v2"
ALPACA_BATCH_SIZE = 50
NON_US_SUFFIXES = (
    ".DE", ".PA", ".MC", ".F", ".L", ".AS", ".SW", ".IL", ".MI", ".TO", ".HK",
    ".BR", ".OL", ".ST", ".SR", ".T", ".KS", ".NS", ".JK", ".AX",
    ".V", ".CO", ".HE", ".LS", ".BO", ".SI", ".TW", ".KQ", ".SS", ".SZ",
    ".SA", ".MX", ".JO", ".TA", ".NZ", ".VI", ".WA", ".PR", ".AT", ".IR",
)


def _is_non_us_suffix(symbol: str) -> bool:
    s = (symbol or "").strip().upper()
    return any(s.endswith(suf) for suf in NON_US_SUFFIXES)


def normalize_us_share_class(symbol: str) -> str:
    """Normalize US share-class symbols to dot notation for Alpaca/Twelve Data (BRK-B -> BRK.B).

    Leaves non-US Yahoo exchange suffixes (e.g. RY.TO, BMW.DE, ATCO-A.ST, VOLV-B.ST) untouched.
    """
    s = (symbol or "").strip().upper()
    if not s or _is_non_us_suffix(s):
        return s
    return s.replace("-", ".")


def to_yahoo_symbol(symbol: str) -> str:
    """Convert canonical symbol to Yahoo Finance notation (BRK.B -> BRK-B).

    Leaves non-US Yahoo exchange suffixes (e.g. RY.TO, BMW.DE, 2222.SR, ATCO-A.ST) untouched.
    """
    s = (symbol or "").strip().upper()
    if not s or _is_non_us_suffix(s):
        return s
    return s.replace(".", "-")


def _alpaca_creds():
    key = os.environ.get("ALPACA_API_KEY", "").strip()
    secret = os.environ.get("ALPACA_API_SECRET", "").strip()
    raw_url = (os.environ.get("ALPACA_DATA_URL") or DEFAULT_ALPACA_DATA_URL).strip().rstrip("/")
    parsed = urllib.parse.urlparse(raw_url)
    host = (parsed.hostname or "").lower()
    if host in ("paper-api.alpaca.markets", "api.alpaca.markets"):
        data_url = DEFAULT_ALPACA_DATA_URL
    else:
        data_url = raw_url if raw_url.endswith("/v2") else f"{raw_url}/v2"
    return key, secret, data_url


def _twelvedata_key():
    return os.environ.get("TWELVE_DATA_API_KEY", "").strip()


def alpaca_configured() -> bool:
    key, secret, _ = _alpaca_creds()
    return bool(key and secret)


def twelvedata_configured() -> bool:
    return bool(_twelvedata_key())


def _http_get_json_status(url: str, headers: dict | None = None) -> tuple[int, dict | list | None, str]:
    """Perform GET and return (http_status, parsed_json_or_none, raw_body_text)."""
    req = urllib.request.Request(url, headers=headers or {}, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            text = resp.read().decode("utf-8", "replace")
            try:
                return resp.status, json.loads(text), text
            except ValueError:
                return resp.status, None, text
    except urllib.error.HTTPError as exc:
        try:
            text = exc.read().decode("utf-8", "replace")
        except Exception:
            text = ""
        finally:
            try:
                exc.close()
            except Exception:
                pass
        try:
            parsed = json.loads(text) if text else None
        except ValueError:
            parsed = None
        return exc.code, parsed, text


def _http_get_json(url: str, headers: dict | None = None):
    status, data, text = _http_get_json_status(url, headers=headers)
    if status >= 400:
        raise RuntimeError(f"HTTP {status}: {text[:240]}")
    return data if data is not None else {}


def _extract_invalid_alpaca_symbols(data, raw_text: str) -> list[str]:
    """Extract offending ticker(s) from Alpaca HTTP 400 'invalid symbol(s): ...' payload."""
    msg = ""
    if isinstance(data, dict):
        msg = str(data.get("message") or "")
    if not msg:
        msg = raw_text or ""
    found = []
    for match in re.findall(r"invalid symbols?:\s*([^\"}\n]+)", msg, flags=re.IGNORECASE):
        for part in match.split(","):
            sym = part.strip().strip("[]'\" ").upper()
            if sym and sym not in found:
                found.append(sym)
    return found


def _parse_alpaca_snapshot(sym: str, snap: dict) -> dict | None:
    if not isinstance(snap, dict):
        return None
    trade = snap.get("latestTrade") or {}
    mbar = snap.get("minuteBar") or {}
    dbar = snap.get("dailyBar") or {}
    pbar = snap.get("prevDailyBar") or {}
    price = trade.get("p") or mbar.get("c") or dbar.get("c")
    if price is None:
        return None
    prev_close = pbar.get("c")
    when = trade.get("t") or mbar.get("t") or dbar.get("t") or ""
    price_f = round(float(price), 4)
    prev_f = round(float(prev_close), 4) if prev_close is not None else None
    chg_pct = round((price_f / prev_f - 1.0) * 100.0, 2) if prev_f else None
    return {
        "symbol": sym.upper(),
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


def _fetch_alpaca_snapshot_batch(
    batch: list[str],
    data_url: str,
    headers: dict,
    out: dict[str, dict],
    invalid_symbols: list[str],
    errors: list[str],
) -> bool:
    """Fetch a batch from /v2/stocks/snapshots; handles Alpaca's all-or-nothing HTTP 400.

    Returns False if a fatal auth/permission error (401/403) occurs so caller stops retrying.
    """
    if not batch:
        return True
    params = urllib.parse.urlencode({"symbols": ",".join(batch), "feed": "iex"})
    url = f"{data_url}/stocks/snapshots?{params}"
    try:
        status, data, raw_text = _http_get_json_status(url, headers=headers)
    except Exception as exc:
        errors.append(f"alpaca request error ({len(batch)} syms): {exc}")
        return True

    if status == 200 and isinstance(data, dict):
        for sym, snap in data.items():
            parsed = _parse_alpaca_snapshot(sym, snap)
            if parsed:
                out[parsed["symbol"]] = parsed
        return True

    if status in (401, 403):
        detail = data.get("message") if isinstance(data, dict) else raw_text
        errors.append(f"alpaca HTTP {status}: {str(detail)[:200]}")
        return False

    if status == 429:
        detail = data.get("message") if isinstance(data, dict) else raw_text
        errors.append(f"alpaca HTTP 429 rate limit: {str(detail)[:200]}")
        return False

    if status in (400, 404, 422):
        # Alpaca rejects the entire batch if even one ticker is invalid/unsupported on IEX.
        bad = _extract_invalid_alpaca_symbols(data, raw_text)
        if bad:
            bad_set = set(bad)
            remaining = [s for s in batch if s not in bad_set]
            for s in bad:
                if s not in invalid_symbols:
                    invalid_symbols.append(s)
            if len(remaining) < len(batch):
                return _fetch_alpaca_snapshot_batch(remaining, data_url, headers, out, invalid_symbols, errors)
        if len(batch) > 1:
            mid = len(batch) // 2
            ok_left = _fetch_alpaca_snapshot_batch(batch[:mid], data_url, headers, out, invalid_symbols, errors)
            if not ok_left:
                return False
            return _fetch_alpaca_snapshot_batch(batch[mid:], data_url, headers, out, invalid_symbols, errors)
        if batch[0] not in invalid_symbols:
            invalid_symbols.append(batch[0])
        return True

    detail = data.get("message") if isinstance(data, dict) else raw_text
    errors.append(f"alpaca HTTP {status}: {str(detail)[:200]}")
    return True


def get_alpaca_bars(
    symbol: str,
    timeframe: str = "5Min",
    limit: int = 20000,
    start: str | None = None,
    end: str | None = None,
    days: int = 200,
):
    """Fetch free US intraday/historical bars from Alpaca IEX (supports 200+ days with pagination)."""
    key, secret, data_url = _alpaca_creds()
    if not (key and secret):
        return []
    if start is None:
        start = (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=days)).strftime("%Y-%m-%dT%H:%M:%SZ")
    sym = normalize_us_share_class(symbol)
    if _is_non_us_suffix(sym):
        return []
    headers = {
        "APCA-API-KEY-ID": key,
        "APCA-API-SECRET-KEY": secret,
        "Accept": "application/json",
    }
    bars = []
    page_token = None
    max_pages = 20
    for _ in range(max_pages):
        remaining = limit - len(bars)
        if remaining <= 0:
            break
        query = {
            "symbols": sym,
            "timeframe": timeframe,
            "limit": min(remaining, 1000),
            "start": start,
            "feed": "iex",
            "adjustment": "split",
        }
        if end:
            query["end"] = end
        if page_token:
            query["page_token"] = page_token
        url = f"{data_url}/stocks/bars?{urllib.parse.urlencode(query)}"
        data = _http_get_json(url, headers=headers)
        chunk = (data.get("bars") or {}).get(sym) or []
        bars.extend(chunk)
        page_token = data.get("next_page_token")
        if not page_token or not chunk:
            break
    return bars


def get_alpaca_snapshots(symbols: list[str], diagnostics: dict | None = None) -> dict[str, dict]:
    """Batch-fetch latest US quotes, prev_close, OHLC, and volume via Alpaca IEX snapshots."""
    key, secret, data_url = _alpaca_creds()
    if not (key and secret):
        return {}
    raw_env_url = os.environ.get("ALPACA_DATA_URL", "").strip()
    if raw_env_url and ("paper-api.alpaca.markets" in raw_env_url or "://api.alpaca.markets" in raw_env_url):
        print(
            f"market_data warning: ALPACA_DATA_URL pointed to Trading API host; using {DEFAULT_ALPACA_DATA_URL} instead.",
            file=sys.stderr,
        )

    us_syms = []
    seen = set()
    for raw in symbols:
        sym = normalize_us_share_class(raw)
        # Allow US share-class dots like BRK.B / BF.B (normalized from BRK-B); exclude Yahoo non-US suffixes.
        if not sym or _is_non_us_suffix(sym) or sym in seen:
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
    out: dict[str, dict] = {}
    invalid_symbols: list[str] = []
    errors: list[str] = []

    for i in range(0, len(us_syms), ALPACA_BATCH_SIZE):
        batch = us_syms[i:i + ALPACA_BATCH_SIZE]
        ok = _fetch_alpaca_snapshot_batch(batch, data_url, headers, out, invalid_symbols, errors)
        if not ok:
            break

    if diagnostics is not None:
        diagnostics.setdefault("invalid_alpaca_symbols", []).extend(
            s for s in invalid_symbols if s not in diagnostics.setdefault("invalid_alpaca_symbols", [])
        )
        diagnostics.setdefault("errors", []).extend(errors)

    for err in errors:
        print(f"market_data alpaca warning: {err}", file=sys.stderr)
    return out


def _parse_twelvedata_item(sym_hint: str, item: dict) -> dict | None:
    if not isinstance(item, dict):
        return None
    if item.get("status") == "error" or item.get("code") in (400, 401, 403, 404, 429):
        return None
    price_raw = item.get("close")
    if price_raw is None:
        return None
    try:
        price_f = round(float(price_raw), 4)
    except (TypeError, ValueError):
        return None
    prev_raw = item.get("previous_close")
    chg_raw = item.get("percent_change")
    vol_raw = item.get("volume")
    return {
        "symbol": (item.get("symbol") or sym_hint).upper(),
        "price": price_f,
        "prev_close": round(float(prev_raw), 4) if prev_raw not in (None, "") else None,
        "change_pct": round(float(chg_raw), 2) if chg_raw not in (None, "") else None,
        "open": float(item["open"]) if item.get("open") not in (None, "") else None,
        "high": float(item["high"]) if item.get("high") not in (None, "") else None,
        "low": float(item["low"]) if item.get("low") not in (None, "") else None,
        "volume": int(float(vol_raw)) if vol_raw not in (None, "") else None,
        "time": str(item.get("datetime") or ""),
        "source": "twelvedata",
    }


def get_twelvedata_quotes(symbols: list[str], diagnostics: dict | None = None) -> dict[str, dict]:
    """Batch-fetch quotes via Twelve Data /quote (1 API credit per symbol; Basic 8 = 8/min, 800/day)."""
    td_key = _twelvedata_key()
    if not td_key:
        return {}
    ordered = []
    seen = set()
    for raw in symbols:
        sym = normalize_us_share_class(raw)
        if sym and sym not in seen:
            seen.add(sym)
            ordered.append(sym)
    if not ordered:
        return {}

    errors: list[str] = []
    params = urllib.parse.urlencode({
        "symbol": ",".join(ordered),
        "apikey": td_key,
    })
    url = f"https://api.twelvedata.com/quote?{params}"
    try:
        status, data, raw_text = _http_get_json_status(url)
    except Exception as exc:
        err = f"twelvedata request error: {exc}"
        errors.append(err)
        if diagnostics is not None:
            diagnostics.setdefault("errors", []).extend(errors)
        print(f"market_data {err}", file=sys.stderr)
        return {}

    if status == 429 or (isinstance(data, dict) and data.get("code") == 429):
        msg = data.get("message") if isinstance(data, dict) else raw_text
        err = f"twelvedata rate limit (429): {str(msg)[:200]}"
        errors.append(err)
        if diagnostics is not None:
            diagnostics.setdefault("errors", []).extend(errors)
        print(f"market_data {err}", file=sys.stderr)
        return {}

    if status >= 400 or not isinstance(data, dict):
        msg = data.get("message") if isinstance(data, dict) else raw_text
        err = f"twelvedata HTTP {status}: {str(msg)[:200]}"
        errors.append(err)
        if diagnostics is not None:
            diagnostics.setdefault("errors", []).extend(errors)
        print(f"market_data {err}", file=sys.stderr)
        return {}

    if data.get("status") == "error" and "close" not in data:
        err = f"twelvedata error: {str(data.get('message') or '')[:200]}"
        errors.append(err)
        if diagnostics is not None:
            diagnostics.setdefault("errors", []).extend(errors)
        print(f"market_data {err}", file=sys.stderr)
        return {}

    out: dict[str, dict] = {}
    if len(ordered) == 1 and ("close" in data or "symbol" in data):
        parsed = _parse_twelvedata_item(ordered[0], data)
        if parsed:
            out[ordered[0]] = parsed
        elif data.get("status") == "error":
            errors.append(f"twelvedata {ordered[0]}: {str(data.get('message') or '')[:160]}")
    else:
        for sym in ordered:
            item = data.get(sym)
            if not isinstance(item, dict):
                continue
            parsed = _parse_twelvedata_item(sym, item)
            if parsed:
                out[sym] = parsed
            elif item.get("status") == "error":
                errors.append(f"twelvedata {sym}: {str(item.get('message') or '')[:160]}")

    if diagnostics is not None and errors:
        diagnostics.setdefault("errors", []).extend(errors)
    for err in errors:
        print(f"market_data {err}", file=sys.stderr)
    return out


def get_twelvedata_quote(symbol: str):
    """Single-symbol quote lookup via Twelve Data Basic 8 (1 credit)."""
    sym = normalize_us_share_class(symbol)
    if not sym:
        return None
    return get_twelvedata_quotes([sym]).get(sym)


def get_latest_price(symbol: str, allow_twelvedata: bool = True):
    """Unified price lookup: Alpaca IEX -> Twelve Data -> None (caller falls back to Yahoo)."""
    sym = normalize_us_share_class(symbol)
    if not sym:
        return None
    if not _is_non_us_suffix(sym) and alpaca_configured():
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
    """Collect quotes from Alpaca IEX (batch, resilient to bad tickers) + Twelve Data (1 batch call capped to Basic 8)."""
    ordered = []
    seen = set()
    for raw in symbols:
        sym = normalize_us_share_class(raw)
        if sym and sym not in seen:
            seen.add(sym)
            ordered.append(sym)

    diagnostics: dict = {"invalid_alpaca_symbols": [], "errors": []}
    ordered = [normalize_us_share_class(s) for s in ordered]
    dedup = []
    seen_o = set()
    for s in ordered:
        if s and s not in seen_o:
            seen_o.add(s)
            dedup.append(s)
    ordered = dedup
    quotes = get_alpaca_snapshots(ordered, diagnostics=diagnostics) if alpaca_configured() else {}

    if twelvedata_configured() and max_twelvedata > 0:
        missing = [sym for sym in ordered if sym not in quotes]
        # Prioritize plain US/OTC symbols (e.g. KXIAY, SAABY, FINMY, BYDDY, MZDAY) so Basic 8 credits
        # aren't burned on Yahoo-formatted European suffixes (.DE, .F, .IL, .MC) or malformed aliases.
        invalid_set = set(diagnostics["invalid_alpaca_symbols"])
        plain_us_missing = [
            sym for sym in missing
            if not _is_non_us_suffix(sym) and sym not in invalid_set
        ]
        other_us_missing = [
            sym for sym in missing
            if not _is_non_us_suffix(sym) and sym in invalid_set
        ]
        eu_missing = [sym for sym in missing if _is_non_us_suffix(sym)]
        td_candidates = plain_us_missing + other_us_missing + eu_missing
        if td_candidates:
            td_batch = td_candidates[:max_twelvedata]
            td_quotes = get_twelvedata_quotes(td_batch, diagnostics=diagnostics)
            quotes.update(td_quotes)

    counts_by_source: dict[str, int] = {}
    for q in quotes.values():
        src = q.get("source") or "unknown"
        counts_by_source[src] = counts_by_source.get(src, 0) + 1

    return {
        "generated_at": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "providers": {
            "alpaca_iex": alpaca_configured(),
            "twelvedata": twelvedata_configured(),
        },
        "requested": len(ordered),
        "count": len(quotes),
        "counts_by_source": counts_by_source,
        "invalid_alpaca_symbols": diagnostics["invalid_alpaca_symbols"],
        "errors": diagnostics["errors"],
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
    ap.add_argument("--max-twelvedata", type=int, default=6, help="Cap Twelve Data credits per run (Basic 8 = 8/min)")
    ap.add_argument("--write", type=Path, default=DEFAULT_DATA_DIR / "market_data.json")
    args = ap.parse_args(argv)

    if not (alpaca_configured() or twelvedata_configured()):
        print("Market data sync skipped: ALPACA_API_KEY/SECRET and TWELVE_DATA_API_KEY not configured.")
        return 0

    syms = _load_symbols_from_args(args)
    doc = collect_market_quotes(syms, max_twelvedata=args.max_twelvedata)
    _write_json_atomic(args.write, doc)
    print(
        f"Collected {doc['count']}/{doc['requested']} market_data quotes "
        f"(sources: {doc['counts_by_source']}, invalid_alpaca: {len(doc['invalid_alpaca_symbols'])}, "
        f"errors: {len(doc['errors'])}) -> {args.write}"
    )
    if doc["invalid_alpaca_symbols"]:
        print(f"Skipped invalid/unsupported Alpaca IEX symbols: {', '.join(doc['invalid_alpaca_symbols'])}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
