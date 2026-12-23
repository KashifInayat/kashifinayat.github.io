import json
import os
import urllib.parse
import urllib.request
import urllib.error

ALPACA_KEY = os.environ.get("ALPACA_API_KEY", "")
ALPACA_SECRET = os.environ.get("ALPACA_API_SECRET", "")
ALPACA_DATA_URL = os.environ.get("ALPACA_DATA_URL", "https://data.alpaca.markets/v2").rstrip("/")
TWELVE_DATA_KEY = os.environ.get("TWELVE_DATA_API_KEY", "")


def _http_get_json(url: str, headers: dict | None = None):
    req = urllib.request.Request(url, headers=headers or {}, method="GET")
    with urllib.request.urlopen(req, timeout=20) as resp:
        return json.loads(resp.read().decode("utf-8"))


def get_alpaca_bars(symbol: str, timeframe: str = "5Min", limit: int = 100):
    """Fetch free US intraday/historical bars from Alpaca IEX."""
    if not (ALPACA_KEY and ALPACA_SECRET):
        return []
    params = urllib.parse.urlencode({
        "symbols": symbol,
        "timeframe": timeframe,
        "limit": limit,
        "feed": "iex",
        "adjustment": "split",
    })
    url = f"{ALPACA_DATA_URL}/stocks/bars?{params}"
    headers = {
        "APCA-API-KEY-ID": ALPACA_KEY,
        "APCA-API-SECRET-KEY": ALPACA_SECRET,
        "Accept": "application/json",
    }
    data = _http_get_json(url, headers=headers)
    return data.get("bars", {}).get(symbol, [])


def get_twelvedata_quote(symbol: str):
    """Cross-check quote via Twelve Data Basic 8 (8 credits/min limit)."""
    if not TWELVE_DATA_KEY:
        return None
    params = urllib.parse.urlencode({
        "symbol": symbol,
        "apikey": TWELVE_DATA_KEY,
    })
    url = f"https://api.twelvedata.com/quote?{params}"
    data = _http_get_json(url)
    if data.get("status") == "error":
        return None
    return {
        "symbol": data.get("symbol"),
        "price": float(data["close"]) if data.get("close") else None,
        "change_pct": float(data["percent_change"]) if data.get("percent_change") else None,
        "source": "twelvedata",
    }


def get_latest_price(symbol: str):
    """Unified price lookup: Alpaca IEX -> Twelve Data -> None (caller falls back to yfinance)."""
    if "." not in symbol:  # US ticker
        try:
            bars = get_alpaca_bars(symbol, timeframe="1Min", limit=1)
            if bars:
                return {"symbol": symbol, "price": bars[-1]["c"], "source": "alpaca_iex"}
        except Exception:
            pass
    try:
        td = get_twelvedata_quote(symbol)
        if td and td.get("price") is not None:
            return td
    except Exception:
        pass
    return None
