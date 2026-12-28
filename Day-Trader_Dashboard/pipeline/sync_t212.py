import argparse
import base64
import datetime
import json
import os
from pathlib import Path
import sys
import urllib.error
import urllib.request

DASHBOARD_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DATA_DIR = Path(os.environ.get("DAY_TRADER_DATA_DIR") or (DASHBOARD_ROOT / "data"))
DEFAULT_PORTFOLIO_PATH = DEFAULT_DATA_DIR / "portfolio.json"

DEFAULT_CATALOG_PATH = DEFAULT_DATA_DIR / "companies_96.json"
SUFFIX_BY_EXCHANGE = {
    "UK": "L",
    "LN": "L",
    "LSE": "L",
    "DE": "DE",
    "PA": "PA",
    "FR": "PA",
    "AS": "AS",
    "NL": "AS",
    "SW": "SW",
    "CH": "SW",
    "MC": "MC",
    "ES": "MC",
}


def get_config():
    api_key = os.environ.get("T212_API_KEY", "").strip()
    api_secret = os.environ.get("T212_API_SECRET", "").strip()
    t212_env = (os.environ.get("T212_ENV") or "live").strip().lower()
    if t212_env not in ("live", "demo"):
        t212_env = "live"
    base_url = (
        "https://demo.trading212.com/api/v0"
        if t212_env == "demo"
        else "https://live.trading212.com/api/v0"
    )
    return api_key, api_secret, t212_env, base_url


def t212_get(path: str, base_url: str, api_key: str, api_secret: str):
    token = base64.b64encode(f"{api_key}:{api_secret}".encode("utf-8")).decode("utf-8")
    req = urllib.request.Request(
        f"{base_url}{path}",
        headers={
            "Authorization": f"Basic {token}",
            "Accept": "application/json",
            "User-Agent": "trade-guru-sync/1.0",
        },
        method="GET",
    )
    with urllib.request.urlopen(req, timeout=20) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _load_catalog_symbols(catalog_path: Path = DEFAULT_CATALOG_PATH) -> set[str]:
    if not catalog_path.is_file():
        return set()
    try:
        rows = json.loads(catalog_path.read_text(encoding="utf-8"))
        return {str(r["symbol"]).strip().upper() for r in rows if isinstance(r, dict) and r.get("symbol")}
    except Exception:
        return set()


def normalize_symbol(t212_ticker: str, catalog_symbols: set[str] | None = None) -> str:
    """Convert Trading 212 ticker (e.g. AAPL_US_EQ, VUSA_UK_EQ, RHMd_EQ, SNDK1_US_EQ) to pipeline symbol."""
    raw = (t212_ticker or "").strip()
    parts = raw.split("_")
    base = parts[0]
    if len(parts) >= 2:
        suf = SUFFIX_BY_EXCHANGE.get(parts[1].upper())
        if suf:
            return f"{base}.{suf}"
    if catalog_symbols:
        up_base = base.upper()
        if up_base in catalog_symbols:
            return up_base
        # Trading 212 appends lowercase exchange markers (e.g. RHMd_EQ -> RHM.DE, HY9Hd_EQ -> HY9H.F)
        if base.endswith("d") and len(base) > 1:
            stem = base[:-1].upper()
            for ext in (".DE", ".F"):
                if f"{stem}{ext}" in catalog_symbols:
                    return f"{stem}{ext}"
        if base.endswith("l") and len(base) > 1 and f"{base[:-1].upper()}.L" in catalog_symbols:
            return f"{base[:-1].upper()}.L"
        if base.endswith("p") and len(base) > 1 and f"{base[:-1].upper()}.PA" in catalog_symbols:
            return f"{base[:-1].upper()}.PA"
        # Trading 212 occasionally appends a trailing digit for US corporate-action tickers (e.g. SNDK1_US_EQ -> SNDK)
        if len(parts) >= 2 and parts[1].upper() == "US" and len(base) > 1 and base[-1].isdigit():
            stem = base.rstrip("0123456789").upper()
            if stem in catalog_symbols:
                return stem
    return base


def _write_json_atomic(path: Path, payload: dict):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def sync_portfolio(output_path: Path = DEFAULT_PORTFOLIO_PATH, strict: bool = False) -> int:
    api_key, api_secret, t212_env, base_url = get_config()
    if not (api_key and api_secret):
        msg = "Trading 212 sync skipped: T212_API_KEY / T212_API_SECRET not configured."
        print(msg)
        return 1 if strict else 0

    try:
        positions = t212_get("/equity/portfolio", base_url, api_key, api_secret)
    except (urllib.error.HTTPError, urllib.error.URLError, TimeoutError, ValueError) as exc:
        print(f"Trading 212 sync error (/equity/portfolio): {exc}", file=sys.stderr)
        return 1 if strict else 0

    cash = {"free": None, "total": None, "ppl": None}
    try:
        summary = t212_get("/equity/account/summary", base_url, api_key, api_secret)
        cash_obj = summary.get("cash") or {}
        inv_obj = summary.get("investments") or {}
        cash = {
            "free": cash_obj.get("availableToTrade") if cash_obj.get("availableToTrade") is not None else summary.get("free"),
            "total": summary.get("totalValue") if summary.get("totalValue") is not None else summary.get("total"),
            "ppl": inv_obj.get("unrealizedProfitLoss") if inv_obj.get("unrealizedProfitLoss") is not None else summary.get("ppl"),
        }
    except urllib.error.HTTPError as e:
        if e.code != 403:
            print(f"Trading 212 account summary warning: HTTP {e.code}", file=sys.stderr)
        else:
            print("Account data scope not enabled; continuing with Portfolio holdings only.")
    except (urllib.error.URLError, TimeoutError, ValueError) as exc:
        print(f"Trading 212 account summary warning: {exc}", file=sys.stderr)

    catalog_symbols = _load_catalog_symbols()
    holdings = []
    compat_positions = []
    for p in positions or []:
        raw_ticker = p.get("ticker", "")
        sym = normalize_symbol(raw_ticker, catalog_symbols=catalog_symbols)
        qty = p.get("quantity", 0)
        avg_p = p.get("averagePrice", 0)
        cur_p = p.get("currentPrice", 0)
        ppl = p.get("ppl", 0)
        holdings.append({
            "symbol": sym,
            "t212_ticker": raw_ticker,
            "quantity": qty,
            "average_price": avg_p,
            "current_price": cur_p,
            "ppl": ppl,
        })
        # Also populate `positions` + `ticker` so trader-news / trader-pelosi / trader-alerts work natively.
        compat_positions.append({
            "ticker": sym,
            "symbol": sym,
            "t212_ticker": raw_ticker,
            "shares": qty,
            "avg_price": avg_p,
            "current_price": cur_p,
            "ppl": ppl,
        })

    payload = {
        "updated_at": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": f"trading212_{t212_env}",
        "cash": cash,
        "holdings": holdings,
        "positions": compat_positions,
    }
    _write_json_atomic(output_path, payload)
    print(f"Synced {len(holdings)} holdings to {output_path}")
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser(description="Sync Trading 212 portfolio into Day-Trader_Dashboard/data/portfolio.json.")
    ap.add_argument("--write", type=Path, default=DEFAULT_PORTFOLIO_PATH, help="Output portfolio JSON path")
    ap.add_argument("--strict", action="store_true", help="Exit non-zero if credentials are missing or API fails")
    args = ap.parse_args(argv)
    return sync_portfolio(output_path=args.write, strict=args.strict)


if __name__ == "__main__":
    sys.exit(main())
