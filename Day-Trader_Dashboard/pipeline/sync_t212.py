import base64
import json
import os
from pathlib import Path
import urllib.request
import urllib.error

T212_API_KEY = os.environ["T212_API_KEY"]
T212_API_SECRET = os.environ["T212_API_SECRET"]
T212_ENV = os.environ.get("T212_ENV", "live").strip().lower()

BASE_URL = (
    "https://demo.trading212.com/api/v0"
    if T212_ENV == "demo"
    else "https://live.trading212.com/api/v0"
)
PORTFOLIO_PATH = Path("data/portfolio.json")


def t212_get(path: str):
    token = base64.b64encode(f"{T212_API_KEY}:{T212_API_SECRET}".encode("utf-8")).decode("utf-8")
    req = urllib.request.Request(
        f"{BASE_URL}{path}",
        headers={
            "Authorization": f"Basic {token}",
            "Accept": "application/json",
            "User-Agent": "trade-guru-sync/1.0",
        },
        method="GET",
    )
    with urllib.request.urlopen(req, timeout=20) as resp:
        return json.loads(resp.read().decode("utf-8"))


def normalize_symbol(t212_ticker: str) -> str:
    # Converts e.g. "AAPL_US_EQ" -> "AAPL", "VUSA_UK_EQ" -> "VUSA.L"
    parts = t212_ticker.split("_")
    base = parts[0]
    if len(parts) >= 2 and parts[1] in ("UK", "LN", "LSE"):
        return f"{base}.L"
    return base


def main():
    positions = t212_get("/equity/portfolio")
    cash = {"free": None, "total": None, "ppl": None}
    try:
        summary = t212_get("/equity/account/summary")
        cash = {
            "free": summary.get("cash", {}).get("availableToTrade") or summary.get("free"),
            "total": summary.get("totalValue") or summary.get("total"),
            "ppl": summary.get("investments", {}).get("unrealizedProfitLoss") or summary.get("ppl"),
        }
    except urllib.error.HTTPError as e:
        if e.code != 403:
            raise
        print("Account data scope not enabled; continuing with Portfolio holdings only.")

    holdings = []
    for p in positions:
        raw_ticker = p.get("ticker", "")
        holdings.append({
            "symbol": normalize_symbol(raw_ticker),
            "t212_ticker": raw_ticker,
            "quantity": p.get("quantity", 0),
            "average_price": p.get("averagePrice", 0),
            "current_price": p.get("currentPrice", 0),
            "ppl": p.get("ppl", 0),
        })

    payload = {
        "source": f"trading212_{T212_ENV}",
        "cash": cash,
        "holdings": holdings,
    }
    PORTFOLIO_PATH.parent.mkdir(parents=True, exist_ok=True)
    PORTFOLIO_PATH.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    print(f"Synced {len(holdings)} holdings to {PORTFOLIO_PATH}")


if __name__ == "__main__":
    main()
