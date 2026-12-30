#!/usr/bin/env python3
"""Alpaca Paper Trading broker bridge for Day-Trader_Dashboard.

Runs inside GitHub Actions (or locally) to sync the Alpaca Paper account
(data/paper_account.json) and submit risk-checked Paper bracket / flatten /
cancel orders. Standard library only.

Hard safety guarantees:
- Trading host MUST be paper-api.alpaca.markets (never live api.alpaca.markets).
- config.json MUST have "paper": true and "broker": "alpaca".
- Every buy/flatten order is checked through trader-risk/check.py before POSTing.
"""

import argparse
import datetime
import importlib.util
import json
import os
from pathlib import Path
import sys
import urllib.error
import urllib.parse
import urllib.request

PIPELINE_DIR = Path(__file__).resolve().parent
DASHBOARD_ROOT = PIPELINE_DIR.parent
DEFAULT_DATA_DIR = Path(os.environ.get("DAY_TRADER_DATA_DIR") or (DASHBOARD_ROOT / "data"))
DEFAULT_PAPER_BASE_URL = "https://paper-api.alpaca.markets"
ALLOWED_PAPER_HOST = "paper-api.alpaca.markets"


def _load_mod(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, str(path))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


size_mod = _load_mod("dts_size", PIPELINE_DIR / "trader-budget" / "size.py")
check_mod = _load_mod("dts_check", PIPELINE_DIR / "trader-risk" / "check.py")
market_data_mod = _load_mod("dts_market_data", PIPELINE_DIR / "market_data.py")


class PaperBrokerError(Exception):
    pass


def _read_json(path: Path, default=None):
    if not path.is_file():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def _write_json_atomic(path: Path, payload: dict):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def _f(val):
    try:
        return float(val)
    except (TypeError, ValueError):
        return None


def _utc_iso(now_utc: datetime.datetime | None = None) -> str:
    dt = now_utc or datetime.datetime.now(datetime.timezone.utc)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=datetime.timezone.utc)
    return dt.astimezone(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def normalize_paper_base_url(raw_url: str | None) -> str:
    raw = (raw_url or DEFAULT_PAPER_BASE_URL).strip().rstrip("/")
    if raw.endswith("/v2"):
        raw = raw[:-3].rstrip("/")
    parsed = urllib.parse.urlparse(raw)
    if parsed.scheme.lower() != "https" or parsed.netloc.lower() != ALLOWED_PAPER_HOST:
        raise PaperBrokerError(
            f"Refusing non-paper Alpaca URL '{raw}'. Only https://{ALLOWED_PAPER_HOST} is allowed."
        )
    return f"https://{ALLOWED_PAPER_HOST}"


def get_paper_credentials() -> tuple[str, str, str]:
    key = os.environ.get("ALPACA_API_KEY", "").strip()
    secret = (os.environ.get("ALPACA_API_SECRET") or os.environ.get("ALPACA_SECRET_KEY") or "").strip()
    base_url = normalize_paper_base_url(os.environ.get("ALPACA_BASE_URL"))
    return key, secret, base_url


def validate_paper_config(cfg: dict):
    if not isinstance(cfg, dict):
        raise PaperBrokerError("config.json is missing or invalid.")
    if not cfg.get("paper", True):
        raise PaperBrokerError('Refusing order: config.json has "paper": false.')
    broker = str(cfg.get("broker") or "alpaca").strip().lower()
    if broker != "alpaca":
        raise PaperBrokerError(f'Refusing order: config.json broker is "{broker}", expected "alpaca".')


def alpaca_request(method: str, path: str, base_url: str, key: str, secret: str, body: dict | None = None):
    url = f"{base_url}{path}"
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {
        "APCA-API-KEY-ID": key,
        "APCA-API-SECRET-KEY": secret,
        "Accept": "application/json",
        "User-Agent": "day-trader-dashboard-paper/1.0",
    }
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method.upper())
    try:
        with urllib.request.urlopen(req, timeout=25) as resp:
            raw = resp.read().decode("utf-8").strip()
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace").strip()
        raise PaperBrokerError(f"Alpaca {method} {path} HTTP {exc.code}: {detail}") from exc
    except (urllib.error.URLError, TimeoutError, ValueError) as exc:
        raise PaperBrokerError(f"Alpaca {method} {path} failed: {exc}") from exc


def fetch_paper_snapshot(base_url: str, key: str, secret: str) -> tuple[dict, list[dict], list[dict]]:
    acct = alpaca_request("GET", "/v2/account", base_url, key, secret)
    positions = alpaca_request("GET", "/v2/positions", base_url, key, secret)
    orders = alpaca_request("GET", "/v2/orders?status=all&limit=30&nested=true", base_url, key, secret)
    if not isinstance(positions, list):
        positions = []
    if not isinstance(orders, list):
        orders = []
    return acct, positions, orders


def _format_account(acct: dict) -> dict:
    return {
        "account_number": acct.get("account_number"),
        "status": acct.get("status"),
        "currency": acct.get("currency", "USD"),
        "cash": _f(acct.get("cash")),
        "equity": _f(acct.get("equity")),
        "portfolio_value": _f(acct.get("portfolio_value")),
        "buying_power": _f(acct.get("buying_power")),
        "non_marginable_buying_power": _f(acct.get("non_marginable_buying_power")),
        "daytrade_count": acct.get("daytrade_count"),
        "pattern_day_trader": bool(acct.get("pattern_day_trader")),
        "trading_blocked": bool(acct.get("trading_blocked")),
        "last_equity": _f(acct.get("last_equity")),
    }


def _format_position(pos: dict) -> dict:
    return {
        "symbol": str(pos.get("symbol") or "").upper(),
        "qty": _f(pos.get("qty")),
        "side": pos.get("side"),
        "avg_entry_price": _f(pos.get("avg_entry_price")),
        "current_price": _f(pos.get("current_price")),
        "market_value": _f(pos.get("market_value")),
        "cost_basis": _f(pos.get("cost_basis")),
        "unrealized_pl": _f(pos.get("unrealized_pl")),
        "unrealized_plpc": (_f(pos.get("unrealized_plpc")) or 0.0) * 100.0 if _f(pos.get("unrealized_plpc")) is not None else None,
        "change_today": (_f(pos.get("change_today")) or 0.0) * 100.0 if _f(pos.get("change_today")) is not None else None,
    }


def _format_order(o: dict) -> dict:
    legs_out = []
    for lg in o.get("legs") or []:
        legs_out.append({
            "id": lg.get("id"),
            "side": lg.get("side"),
            "type": lg.get("type"),
            "status": lg.get("status"),
            "limit_price": _f(lg.get("limit_price")),
            "stop_price": _f(lg.get("stop_price")),
            "filled_avg_price": _f(lg.get("filled_avg_price")),
        })
    return {
        "id": o.get("id"),
        "client_order_id": o.get("client_order_id"),
        "symbol": str(o.get("symbol") or "").upper(),
        "side": o.get("side"),
        "qty": _f(o.get("qty")),
        "filled_qty": _f(o.get("filled_qty")),
        "filled_avg_price": _f(o.get("filled_avg_price")),
        "type": o.get("type"),
        "time_in_force": o.get("time_in_force"),
        "order_class": o.get("order_class"),
        "limit_price": _f(o.get("limit_price")),
        "stop_price": _f(o.get("stop_price")),
        "status": o.get("status"),
        "created_at": o.get("created_at"),
        "filled_at": o.get("filled_at"),
        "legs": legs_out,
    }


def _build_portfolio_for_check(acct: dict, positions: list[dict]) -> dict:
    return {
        "cash": _f(acct.get("cash")) or 0.0,
        "positions": [
            {"ticker": str(p.get("symbol") or "").upper(), "shares": _f(p.get("qty")) or 0.0}
            for p in positions
            if (_f(p.get("qty")) or 0.0) > 0
        ],
    }


def _daily_risk_summary(broker_state: dict, cfg: dict, today_ny: str) -> dict:
    done = check_mod.placed_today(broker_state, today_ny)
    entries = [r for r in done if check_mod.rec_is_entry(r)]
    loss_used = sum(_f(r.get("max_loss")) or 0.0 for r in entries)
    return {
        "date": today_ny,
        "trades_used": len(entries),
        "max_trades_per_day": int(cfg.get("max_trades_per_day") or 3),
        "orders_used": len(done),
        "max_orders_per_day": int(cfg.get("max_orders_per_day") or 10),
        "daily_loss_used": round(loss_used, 2),
        "max_daily_loss_usd": _f(cfg.get("max_daily_loss_usd")) or 150.0,
    }


def _parse_iso_naive_utc(raw: str | None) -> datetime.datetime | None:
    if not raw:
        return None
    s = str(raw).strip()
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        dt = datetime.datetime.fromisoformat(s)
    except ValueError:
        return None
    if dt.tzinfo is not None:
        dt = dt.astimezone(datetime.timezone.utc).replace(tzinfo=None)
    return dt


def _fetch_live_quote(symbol: str, data_dir: Path, now_utc_naive: datetime.datetime) -> tuple[float | None, datetime.datetime | None, str]:
    sym = market_data_mod.normalize_us_share_class(symbol)
    if market_data_mod.alpaca_configured():
        try:
            snaps = market_data_mod.get_alpaca_snapshots([sym])
            q = snaps.get(sym) or snaps.get(symbol.upper())
            if q and _f(q.get("price")):
                return float(q["price"]), _parse_iso_naive_utc(q.get("time")) or now_utc_naive, "alpaca_iex"
        except Exception:
            pass
    if market_data_mod.twelvedata_configured():
        try:
            q = market_data_mod.get_latest_price(sym)
            if q and _f(q.get("price")):
                return float(q["price"]), _parse_iso_naive_utc(q.get("time")) or now_utc_naive, "twelvedata"
        except Exception:
            pass
    prices_doc = _read_json(data_dir / "prices.json", {}) or {}
    p = _f((prices_doc.get("prices") or {}).get(symbol.upper()))
    if p:
        det = (prices_doc.get("detail") or {}).get(symbol.upper()) or {}
        t = _parse_iso_naive_utc(det.get("fetched") or det.get("time") or prices_doc.get("as_of"))
        return p, t, str(prices_doc.get("source") or "prices.json")
    return None, None, "none"


def _to_alpaca_rest_order(order: dict) -> dict:
    payload = {
        "symbol": str(order["symbol"]).upper(),
        "side": str(order["side"]).lower(),
        "qty": str(order["qty"]),
        "type": str(order.get("type") or "market").lower(),
        "time_in_force": str(order.get("time_in_force") or "day").lower(),
    }
    if payload["type"] == "limit" and order.get("limit_price") is not None:
        payload["limit_price"] = str(order["limit_price"])
    if str(order.get("order_class") or "").lower() == "bracket":
        payload["order_class"] = "bracket"
        if order.get("take_profit_limit_price") is not None:
            payload["take_profit"] = {"limit_price": str(order["take_profit_limit_price"])}
        if order.get("stop_loss_stop_price") is not None:
            sl = {"stop_price": str(order["stop_loss_stop_price"])}
            if order.get("stop_loss_limit_price") is not None:
                sl["limit_price"] = str(order["stop_loss_limit_price"])
            payload["stop_loss"] = sl
    return payload


def _save_paper_account(
    data_dir: Path,
    acct: dict,
    positions: list[dict],
    orders: list[dict],
    broker_state: dict,
    cfg: dict,
    now_utc: datetime.datetime,
    last_action: dict | None = None,
):
    out_path = data_dir / "paper_account.json"
    existing = _read_json(out_path, {}) or {}
    now_naive = now_utc.replace(tzinfo=None)
    today_ny = check_mod.to_eastern(now_naive).date().isoformat()
    doc = {
        "updated_at": _utc_iso(now_utc),
        "broker": "alpaca",
        "paper": True,
        "account": _format_account(acct),
        "positions": [_format_position(p) for p in positions],
        "orders": [_format_order(o) for o in orders],
        "risk_today": _daily_risk_summary(broker_state, cfg, today_ny),
        "last_action": last_action if last_action is not None else existing.get("last_action"),
    }
    _write_json_atomic(out_path, doc)
    return doc


def cmd_sync(data_dir: Path, soft: bool = False, now_utc: datetime.datetime | None = None) -> int:
    key, secret, base_url = get_paper_credentials()
    if not (key and secret):
        msg = "Alpaca Paper sync skipped: ALPACA_API_KEY / ALPACA_API_SECRET not configured."
        print(msg)
        return 0 if soft else 1
    cfg = _read_json(data_dir / "config.json", {}) or {}
    validate_paper_config(cfg)
    now_utc = now_utc or datetime.datetime.now(datetime.timezone.utc)
    acct, positions, orders = fetch_paper_snapshot(base_url, key, secret)
    broker_state = _read_json(data_dir / "state" / "paper_broker.json", {"orders": []}) or {"orders": []}
    doc = _save_paper_account(data_dir, acct, positions, orders, broker_state, cfg, now_utc)
    print(
        f"Synced Alpaca Paper {doc['account'].get('account_number')}: "
        f"cash=${doc['account'].get('cash')}, positions={len(doc['positions'])}, orders={len(doc['orders'])}"
    )
    return 0


def _fail_action(
    data_dir: Path,
    acct: dict,
    positions: list[dict],
    orders: list[dict],
    broker_state: dict,
    cfg: dict,
    now_utc: datetime.datetime,
    action_name: str,
    symbol: str,
    status: str,
    reasons: list[str],
    warnings: list[str] | None = None,
    order_payload: dict | None = None,
    record_blocks: bool = False,
) -> int:
    action = {
        "at": _utc_iso(now_utc),
        "action": action_name,
        "symbol": symbol,
        "status": status,
        "reasons": reasons,
        "warnings": warnings or [],
        "order": order_payload,
    }
    _save_paper_account(data_dir, acct, positions, orders, broker_state, cfg, now_utc, last_action=action)
    print(f"{status.upper()} {action_name} {symbol}: {'; '.join(reasons)}")
    return 0 if record_blocks else 1


def cmd_buy_bracket(args, data_dir: Path) -> int:
    if str(args.confirm or "").strip().upper() != "YES":
        raise PaperBrokerError('Confirmation required: pass --confirm YES to place a Paper order.')
    key, secret, base_url = get_paper_credentials()
    if not (key and secret):
        raise PaperBrokerError("ALPACA_API_KEY and ALPACA_API_SECRET are required.")
    cfg = _read_json(data_dir / "config.json", {}) or {}
    validate_paper_config(cfg)

    now_utc = check_mod.parse_now(args.now).replace(tzinfo=datetime.timezone.utc)
    now_naive = now_utc.replace(tzinfo=None)
    today_ny = check_mod.to_eastern(now_naive).date().isoformat()
    sym = market_data_mod.normalize_us_share_class(args.symbol)

    acct, positions, orders = fetch_paper_snapshot(base_url, key, secret)
    broker_state = _read_json(data_dir / "state" / "paper_broker.json", {"orders": []}) or {"orders": []}

    live_price, live_time, quote_src = _fetch_live_quote(sym, data_dir, now_naive)
    fresh_price = None
    if live_price and live_time:
        age_sec = (now_naive - live_time).total_seconds()
        if -60 <= age_sec <= size_mod.FRESH_MINUTES * 60:
            fresh_price = live_price

    plan = {
        "symbol": sym,
        "side": "buy",
        "date": today_ny,
        "setup": args.setup or "orb",
        "entry": float(args.entry),
        "stop": float(args.stop),
        "target": float(args.target),
        "flat_by": cfg.get("flat_by", "15:55"),
    }
    limit_val = float(args.limit_price or args.entry) if args.order_type == "limit" else None

    try:
        sizing = size_mod.size_trade(
            plan,
            cfg,
            limit=limit_val,
            price=fresh_price,
            cash=_f(acct.get("cash")),
            today=today_ny,
        )
    except size_mod.SizeError as exc:
        return _fail_action(
            data_dir, acct, positions, orders, broker_state, cfg, now_utc,
            "buy_bracket", sym, "blocked", [str(exc)], record_blocks=args.record_blocks,
        )

    if sizing.get("refusal") or int(sizing.get("qty") or 0) <= 0:
        return _fail_action(
            data_dir, acct, positions, orders, broker_state, cfg, now_utc,
            "buy_bracket", sym, "blocked", [sizing.get("refusal") or "Position size is 0 shares."],
            record_blocks=args.record_blocks,
        )

    order = size_mod.bracket_order(sizing)
    if args.qty and int(args.qty) > 0 and int(args.qty) != int(sizing["qty"]):
        order["qty"] = str(int(args.qty))
        risk_c = int(round((sizing["entry"] - sizing["stop"]) * 100))
        order["plan"]["max_loss"] = round(int(args.qty) * risk_c / 100.0, 2)

    pf_check = _build_portfolio_for_check(acct, positions)
    prices_map = {sym: live_price} if live_price else {}
    price_times = {sym: live_time} if (live_price and live_time) else {}
    risk = check_mod.check(
        [order],
        cfg,
        portfolio=pf_check,
        prices=prices_map,
        state=broker_state,
        today=today_ny,
        now=now_naive,
        price_times=price_times,
    )
    rv = risk["results"][0]
    if rv["verdict"] != "PASS":
        return _fail_action(
            data_dir, acct, positions, orders, broker_state, cfg, now_utc,
            "buy_bracket", sym, "blocked", rv["reasons"],
            warnings=rv.get("warnings") or [],
            order_payload=_to_alpaca_rest_order(order),
            record_blocks=args.record_blocks,
        )

    rest_payload = _to_alpaca_rest_order(order)
    created = alpaca_request("POST", "/v2/orders", base_url, key, secret, body=rest_payload)

    fp = check_mod.fingerprint(order)
    ny_iso = check_mod.to_eastern(now_naive).isoformat(timespec="seconds")
    broker_state.setdefault("orders", []).append({
        "at": ny_iso,
        "date": today_ny,
        "fingerprint": fp,
        "symbol": sym,
        "side": "buy",
        "qty": str(order["qty"]),
        "kind": "entry",
        "max_loss": rv.get("max_loss"),
        "stop": rv.get("stop"),
        "status": "placed",
        "broker_id": created.get("id"),
        "paper": True,
        "broker": "alpaca",
        "source": "dashboard-workflow",
        "quote_source": quote_src,
    })
    _write_json_atomic(data_dir / "state" / "paper_broker.json", broker_state)

    acct2, positions2, orders2 = fetch_paper_snapshot(base_url, key, secret)
    action = {
        "at": _utc_iso(now_utc),
        "action": "buy_bracket",
        "symbol": sym,
        "status": "placed",
        "broker_id": created.get("id"),
        "broker_status": created.get("status"),
        "fingerprint": fp,
        "quote_source": quote_src,
        "quote_price": live_price,
        "max_loss": rv.get("max_loss"),
        "reward_risk": rv.get("reward_risk"),
        "reasons": [],
        "warnings": rv.get("warnings") or [],
        "order": rest_payload,
    }
    _save_paper_account(data_dir, acct2, positions2, orders2, broker_state, cfg, now_utc, last_action=action)
    print(f"PLACED Paper bracket order {created.get('id')} for {order['qty']} {sym} ({created.get('status')})")
    return 0


def cmd_flatten(args, data_dir: Path) -> int:
    if str(args.confirm or "").strip().upper() != "YES":
        raise PaperBrokerError('Confirmation required: pass --confirm YES to flatten a Paper position.')
    key, secret, base_url = get_paper_credentials()
    if not (key and secret):
        raise PaperBrokerError("ALPACA_API_KEY and ALPACA_API_SECRET are required.")
    cfg = _read_json(data_dir / "config.json", {}) or {}
    validate_paper_config(cfg)

    now_utc = check_mod.parse_now(args.now).replace(tzinfo=datetime.timezone.utc)
    now_naive = now_utc.replace(tzinfo=None)
    today_ny = check_mod.to_eastern(now_naive).date().isoformat()
    sym = market_data_mod.normalize_us_share_class(args.symbol)

    acct, positions, orders = fetch_paper_snapshot(base_url, key, secret)
    broker_state = _read_json(data_dir / "state" / "paper_broker.json", {"orders": []}) or {"orders": []}

    held = sum(_f(p.get("qty")) or 0.0 for p in positions if str(p.get("symbol") or "").upper() == sym)
    if held <= 0:
        return _fail_action(
            data_dir, acct, positions, orders, broker_state, cfg, now_utc,
            "flatten", sym, "blocked", [f"No open Alpaca Paper position in {sym}."],
            record_blocks=args.record_blocks,
        )

    sell_qty = float(args.qty) if (args.qty and float(args.qty) > 0) else held
    qty_str = str(int(sell_qty)) if sell_qty == int(sell_qty) else str(sell_qty)
    order = {"symbol": sym, "side": "sell", "qty": qty_str, "type": "market", "time_in_force": "day"}

    pf_check = _build_portfolio_for_check(acct, positions)
    live_price, live_time, _ = _fetch_live_quote(sym, data_dir, now_naive)
    risk = check_mod.check(
        [order],
        cfg,
        portfolio=pf_check,
        prices={sym: live_price} if live_price else {},
        state=broker_state,
        today=today_ny,
        now=now_naive,
        price_times={sym: live_time} if (live_price and live_time) else {},
    )
    rv = risk["results"][0]
    if rv["verdict"] != "PASS":
        return _fail_action(
            data_dir, acct, positions, orders, broker_state, cfg, now_utc,
            "flatten", sym, "blocked", rv["reasons"], warnings=rv.get("warnings") or [],
            order_payload=order, record_blocks=args.record_blocks,
        )

    # Cancel any open orders holding shares of sym (e.g., bracket stop/target legs)
    canceled_ids = []
    for o in orders:
        if str(o.get("symbol") or "").upper() == sym and str(o.get("status") or "").lower() in (
            "new", "accepted", "held", "partially_filled", "pending_new", "accepted_for_bidding"
        ):
            try:
                alpaca_request("DELETE", f"/v2/orders/{o['id']}", base_url, key, secret)
                canceled_ids.append(o["id"])
            except PaperBrokerError:
                pass

    created = alpaca_request("POST", "/v2/orders", base_url, key, secret, body=order)
    fp = check_mod.fingerprint(order)
    ny_iso = check_mod.to_eastern(now_naive).isoformat(timespec="seconds")
    broker_state.setdefault("orders", []).append({
        "at": ny_iso,
        "date": today_ny,
        "fingerprint": fp,
        "symbol": sym,
        "side": "sell",
        "qty": qty_str,
        "kind": "exit",
        "status": "placed",
        "broker_id": created.get("id"),
        "paper": True,
        "broker": "alpaca",
        "source": "dashboard-workflow",
    })
    _write_json_atomic(data_dir / "state" / "paper_broker.json", broker_state)

    acct2, positions2, orders2 = fetch_paper_snapshot(base_url, key, secret)
    action = {
        "at": _utc_iso(now_utc),
        "action": "flatten",
        "symbol": sym,
        "status": "placed",
        "broker_id": created.get("id"),
        "broker_status": created.get("status"),
        "canceled_open_orders": canceled_ids,
        "reasons": [],
        "warnings": rv.get("warnings") or [],
        "order": order,
    }
    _save_paper_account(data_dir, acct2, positions2, orders2, broker_state, cfg, now_utc, last_action=action)
    print(f"PLACED Paper flatten sell {created.get('id')} for {qty_str} {sym} (canceled {len(canceled_ids)} legs)")
    return 0


def cmd_cancel(args, data_dir: Path) -> int:
    if str(args.confirm or "").strip().upper() != "YES":
        raise PaperBrokerError('Confirmation required: pass --confirm YES to cancel Paper order(s).')
    key, secret, base_url = get_paper_credentials()
    if not (key and secret):
        raise PaperBrokerError("ALPACA_API_KEY and ALPACA_API_SECRET are required.")
    cfg = _read_json(data_dir / "config.json", {}) or {}
    validate_paper_config(cfg)

    now_utc = datetime.datetime.now(datetime.timezone.utc)
    acct, positions, orders = fetch_paper_snapshot(base_url, key, secret)
    broker_state = _read_json(data_dir / "state" / "paper_broker.json", {"orders": []}) or {"orders": []}

    canceled = []
    target_id = (args.order_id or "").strip()
    target_sym = market_data_mod.normalize_us_share_class(args.symbol) if args.symbol else ""
    if target_id:
        alpaca_request("DELETE", f"/v2/orders/{target_id}", base_url, key, secret)
        canceled.append(target_id)
    elif target_sym:
        for o in orders:
            if str(o.get("symbol") or "").upper() == target_sym and str(o.get("status") or "").lower() in (
                "new", "accepted", "held", "partially_filled", "pending_new"
            ):
                alpaca_request("DELETE", f"/v2/orders/{o['id']}", base_url, key, secret)
                canceled.append(o["id"])
    else:
        raise PaperBrokerError("Specify --order-id or --symbol to cancel.")

    acct2, positions2, orders2 = fetch_paper_snapshot(base_url, key, secret)
    action = {
        "at": _utc_iso(now_utc),
        "action": "cancel",
        "symbol": target_sym or None,
        "status": "canceled",
        "canceled_ids": canceled,
        "reasons": [],
        "warnings": [],
    }
    _save_paper_account(data_dir, acct2, positions2, orders2, broker_state, cfg, now_utc, last_action=action)
    print(f"Canceled {len(canceled)} Paper order(s).")
    return 0


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Alpaca Paper broker bridge for Day-Trader_Dashboard.")
    ap.add_argument("--data-dir", default=str(DEFAULT_DATA_DIR), help="Dashboard data directory")
    sub = ap.add_subparsers(dest="cmd", required=True)

    p_sync = sub.add_parser("sync", help="Sync Alpaca Paper account, positions, and orders")
    p_sync.add_argument("--soft", action="store_true", help="Exit 0 when ALPACA keys are unset")
    p_sync.add_argument("--now", help="Override clock for testing")

    p_buy = sub.add_parser("buy-bracket", help="Size, risk-check, and submit a Paper bracket buy")
    p_buy.add_argument("--symbol", required=True)
    p_buy.add_argument("--entry", required=True, type=float)
    p_buy.add_argument("--stop", required=True, type=float)
    p_buy.add_argument("--target", required=True, type=float)
    p_buy.add_argument("--order-type", choices=["market", "limit"], default="market")
    p_buy.add_argument("--limit-price", type=float)
    p_buy.add_argument("--qty", type=int, default=0, help="Optional share override (still risk-checked)")
    p_buy.add_argument("--setup", default="orb")
    p_buy.add_argument("--confirm", default="")
    p_buy.add_argument("--now", help="Override clock (New York or ISO Z)")
    p_buy.add_argument("--record-blocks", action="store_true", help="Write blocked verdict to paper_account.json and exit 0")

    p_flat = sub.add_parser("flatten", help="Cancel open legs and market-sell an open Paper position")
    p_flat.add_argument("--symbol", required=True)
    p_flat.add_argument("--qty", type=float, default=0)
    p_flat.add_argument("--confirm", default="")
    p_flat.add_argument("--now", help="Override clock (New York or ISO Z)")
    p_flat.add_argument("--record-blocks", action="store_true")

    p_can = sub.add_parser("cancel", help="Cancel open Paper order(s)")
    p_can.add_argument("--order-id", default="")
    p_can.add_argument("--symbol", default="")
    p_can.add_argument("--confirm", default="")

    args = ap.parse_args(argv)
    data_dir = Path(args.data_dir)
    try:
        if args.cmd == "sync":
            now_utc = check_mod.parse_now(args.now).replace(tzinfo=datetime.timezone.utc) if args.now else None
            return cmd_sync(data_dir, soft=args.soft, now_utc=now_utc)
        if args.cmd == "buy-bracket":
            return cmd_buy_bracket(args, data_dir)
        if args.cmd == "flatten":
            return cmd_flatten(args, data_dir)
        if args.cmd == "cancel":
            return cmd_cancel(args, data_dir)
    except PaperBrokerError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
