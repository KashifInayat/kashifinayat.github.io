#!/usr/bin/env python3
"""Candle Quality Filter for trader-candle. Standard library only.

Scores the completed trigger bar (from trader/entry.json or a watchlist of
triggered tickers) using objective OHLCV ratios. Does NOT replace entry.py's
close-only trigger; acts as a PASS/WARN/FAIL confirmation layer before exit.py
and size.py commit capital.

    python3 candle.py check                          # reads trader/entry.json
    python3 candle.py check TSLA --at 10:15          # single ticker, 5m bar closing 10:15 ET
    python3 candle.py check --write                  # writes trader/candle.json
    python3 candle.py batch --watchlist trader/watchlist.json --write
    python3 candle.py check --offline TSLA-5d5m.json --now "2026-10-19 10:16"
"""

import argparse
import datetime
import gzip
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

UA = "Mozilla/5.0 (compatible; day-trader-skill/2.0)"
HOSTS = ("query2", "query1")
PAUSE = 0.5
BACKOFF = 2.0
OPEN_MIN = 9 * 60 + 30
CLOSE_MIN = 16 * 60
EARLY_MIN = 13 * 60
EPOCH = datetime.datetime(1970, 1, 1)
NYSE_EARLY_CLOSE = {"2026-11-27", "2026-12-24", "2027-11-26"}

# Default quantitative thresholds (long side)
MIN_BODY_RATIO = 0.50       # (close - open) / (high - low)
MAX_UPPER_WICK = 0.30       # (high - max(open, close)) / (high - low)
MIN_CLOSE_POS = 0.70        # (close - low) / (high - low)
MAX_RANGE_ATR = 2.50        # (high - low) / ATR(14)
MIN_VOL_MULT = 1.20         # bar volume / avg opening-range volume


class CandleError(Exception):
    pass


# ---------------------------------------------------------------- time (ET)

def _nth_sunday(year, month, n):
    d = datetime.date(year, month, 1)
    d += datetime.timedelta(days=(6 - d.weekday()) % 7)
    return d + datetime.timedelta(weeks=n - 1)


def eastern_offset(utc):
    y = utc.year
    start = datetime.datetime.combine(_nth_sunday(y, 3, 2), datetime.time(7, 0))
    end = datetime.datetime.combine(_nth_sunday(y, 11, 1), datetime.time(6, 0))
    naive = utc.replace(tzinfo=None)
    return -4 if start <= naive < end else -5


def to_eastern(utc):
    return utc.replace(tzinfo=None) + datetime.timedelta(hours=eastern_offset(utc))


def utc_of(ts):
    return EPOCH + datetime.timedelta(seconds=int(ts))


def parse_now(text):
    if not text:
        return datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0, tzinfo=None)
    dt = datetime.datetime.fromisoformat(text.strip().replace("Z", "+00:00"))
    if dt.tzinfo is None:
        for off in (-4, -5):
            utc = dt - datetime.timedelta(hours=off)
            if eastern_offset(utc) == off:
                return utc
        return dt + datetime.timedelta(hours=5)
    return (dt - dt.utcoffset()).replace(tzinfo=None)


# ---------------------------------------------------------------- data

_NON_US_SUFFIXES = (
    ".DE", ".PA", ".MC", ".F", ".L", ".AS", ".SW", ".IL", ".MI", ".TO", ".HK",
    ".BR", ".OL", ".ST", ".SR", ".T", ".KS", ".NS", ".JK", ".AX",
    ".V", ".CO", ".HE", ".LS", ".BO", ".SI", ".TW", ".KQ", ".SS", ".SZ",
    ".SA", ".MX", ".JO", ".TA", ".NZ", ".VI", ".WA", ".PR", ".AT", ".IR",
)


def fetch_chart(sym, interval="5m", rng="5d"):
    s = (sym or "").strip().upper()
    ysym = s if any(s.endswith(suf) for suf in _NON_US_SUFFIXES) else s.replace(".", "-")
    step = urllib.parse.quote(ysym)
    last = None
    for n, host in enumerate(HOSTS):
        if n:
            time.sleep(PAUSE)
        url = f"https://{host}.finance.yahoo.com/v8/finance/chart/{step}?range={rng}&interval={interval}"
        for attempt in (0, 1):
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
            try:
                with urllib.request.urlopen(req, timeout=20) as r:
                    return r.read().decode("utf-8", "replace")
            except urllib.error.HTTPError as e:
                last = e.code
                if e.code == 429 and attempt == 0:
                    time.sleep(BACKOFF)
                    continue
                if e.code == 429 or e.code >= 500:
                    break
                raise CandleError(f"Yahoo HTTP {e.code} for {sym.upper()}")
            except (urllib.error.URLError, OSError) as e:
                raise CandleError(f"Network error for {sym.upper()}: {e}")
    raise CandleError(f"Yahoo HTTP {last} on both hosts for {sym.upper()}")


def load_offline(path):
    opener = gzip.open if path.endswith(".gz") else open
    with opener(path, "rt", encoding="utf-8") as fh:
        return fh.read()


def parse_bars(text, now_utc, interval="5m"):
    step = 60 if interval == "1m" else 300
    data = json.loads(text)
    res = (data.get("chart") or {}).get("result")
    if not res:
        raise CandleError("No chart result in Yahoo response")
    r0 = res[0]
    meta = r0.get("meta") or {}
    rmt = meta.get("regularMarketTime")
    as_of = min(now_utc, utc_of(rmt)) if isinstance(rmt, (int, float)) else now_utc
    stamps = r0.get("timestamp") or []
    q = ((r0.get("indicators") or {}).get("quote") or [{}])[0] or {}
    cols = [q.get(k) or [] for k in ("open", "high", "low", "close", "volume")]
    bars = []
    for i, ts in enumerate(stamps):
        o, h, l, c, v = [col[i] if i < len(col) else None for col in cols]
        if ts is None or None in (o, h, l, c) or int(ts) % step != 0:
            continue
        start = utc_of(ts)
        local = to_eastern(start)
        mins = local.hour * 60 + local.minute - OPEN_MIN
        end_min = (EARLY_MIN if local.date().isoformat() in NYSE_EARLY_CLOSE else CLOSE_MIN) - OPEN_MIN
        if mins < 0 or mins >= end_min:
            continue
        if start + datetime.timedelta(seconds=step) > as_of:
            continue
        bars.append({
            "date": local.date().isoformat(),
            "start": local.strftime("%H:%M"),
            "close_time": (local + datetime.timedelta(seconds=step)).strftime("%H:%M"),
            "slot": mins // (step // 60),
            "o": float(o), "h": float(h), "l": float(l), "c": float(c), "v": float(v or 0),
        })
    return bars


# ---------------------------------------------------------------- scoring

def atr14(bars, idx):
    """14-bar ATR ending at idx (inclusive). First bar in session uses h - l."""
    trs = []
    start = max(0, idx - 13)
    for i in range(start, idx + 1):
        b = bars[i]
        if i == 0 or bars[i - 1]["date"] != b["date"]:
            trs.append(b["h"] - b["l"])
        else:
            pc = bars[i - 1]["c"]
            trs.append(max(b["h"] - b["l"], abs(b["h"] - pc), abs(b["l"] - pc)))
    return sum(trs) / len(trs) if trs else 0.0


def score_candle(bars, idx, or_minutes=15, interval="5m", thresholds=None):
    th = thresholds or {
        "min_body_ratio": MIN_BODY_RATIO,
        "max_upper_wick": MAX_UPPER_WICK,
        "min_close_pos": MIN_CLOSE_POS,
        "max_range_atr": MAX_RANGE_ATR,
        "min_vol_mult": MIN_VOL_MULT,
    }
    b = bars[idx]
    rng = b["h"] - b["l"]
    if rng <= 0:
        return {"verdict": "FAIL", "reasons": ["zero-range bar"], "metrics": {}, "bar": b}

    body = b["c"] - b["o"]
    body_ratio = body / rng
    upper_wick = (b["h"] - max(b["o"], b["c"])) / rng
    lower_wick = (min(b["o"], b["c"]) - b["l"]) / rng
    close_pos = (b["c"] - b["l"]) / rng
    atr = atr14(bars, idx)
    range_atr = (rng / atr) if atr > 0 else 0.0

    # Opening-range high, low, and average volume for the same session
    n_or = or_minutes // (1 if interval == "1m" else 5)
    or_bars = [x for x in bars if x["date"] == b["date"] and x["slot"] < n_or]
    or_vols = [x["v"] for x in or_bars]
    or_high = max((x["h"] for x in or_bars), default=None)
    or_low = min((x["l"] for x in or_bars), default=None)
    avg_or_vol = sum(or_vols) / len(or_vols) if or_vols else 0.0
    vol_mult = (b["v"] / avg_or_vol) if avg_or_vol > 0 else None

    fails, warns = [], []
    if body <= 0:
        fails.append("red trigger bar (close <= open)")
    elif body_ratio < th["min_body_ratio"]:
        fails.append(f"body_ratio {body_ratio:.2f} < {th['min_body_ratio']:.2f}")
    if upper_wick > th["max_upper_wick"]:
        fails.append(f"upper_wick {upper_wick:.2f} > {th['max_upper_wick']:.2f}")
    if close_pos < th["min_close_pos"]:
        fails.append(f"close_pos {close_pos:.2f} < {th['min_close_pos']:.2f}")
    if range_atr > th["max_range_atr"]:
        warns.append(f"extended range_atr {range_atr:.2f} > {th['max_range_atr']:.2f}")
    if vol_mult is not None and vol_mult < th["min_vol_mult"]:
        warns.append(f"light volume {vol_mult:.2f}x < {th['min_vol_mult']:.2f}x OR avg")

    verdict = "FAIL" if fails else ("WARN" if warns else "PASS")
    return {
        "verdict": verdict,
        "bar": b,
        "opening_range": {
            "high": round(or_high, 4) if or_high is not None else None,
            "low": round(or_low, 4) if or_low is not None else None,
            "avg_volume": round(avg_or_vol, 1) if or_vols else None,
            "minutes": or_minutes,
        },
        "metrics": {
            "body_ratio": round(body_ratio, 3),
            "upper_wick_ratio": round(upper_wick, 3),
            "lower_wick_ratio": round(lower_wick, 3),
            "close_pos": round(close_pos, 3),
            "atr14": round(atr, 4),
            "range_atr": round(range_atr, 3),
            "vol_mult_or": round(vol_mult, 3) if vol_mult is not None else None,
        },
        "reasons": fails,
        "warnings": warns,
    }


def evaluate_symbol(sym, now_utc, date_str=None, close_time=None, or_minutes=15, interval="5m", offline=None):
    text = load_offline(offline) if offline else fetch_chart(sym, interval=interval)
    bars = parse_bars(text, now_utc, interval=interval)
    if not bars:
        raise CandleError(f"No complete {interval} bars for {sym}")
    target_date = date_str or bars[-1]["date"]
    day_idxs = [i for i, b in enumerate(bars) if b["date"] == target_date]
    if not day_idxs:
        raise CandleError(f"No {interval} bars for {sym} on {target_date}")
    if close_time:
        ct = close_time[:5]
        matches = [i for i in day_idxs if bars[i]["close_time"] == ct]
        if not matches:
            matches = [i for i in day_idxs if bars[i]["start"] == ct]
        if not matches:
            raise CandleError(f"Bar {ct} not found for {sym} on {target_date}")
        idx = matches[-1]
    else:
        idx = day_idxs[-1]
    res = score_candle(bars, idx, or_minutes=or_minutes, interval=interval)
    res["symbol"] = sym.upper()
    res["date"] = target_date
    return res


def _write(path, doc):
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(doc, fh, indent=2)
        fh.write("\n")


def main(argv=None):
    ap = argparse.ArgumentParser(description="Candle Quality Filter (trader-candle).")
    sub = ap.add_subparsers(dest="cmd")

    p_chk = sub.add_parser("check", help="score one ticker or trader/entry.json")
    p_chk.add_argument("symbol", nargs="?")
    p_chk.add_argument("--entry", default="trader/entry.json")
    p_chk.add_argument("--at", help="bar close time HH:MM ET")
    p_chk.add_argument("--interval", default="5m", choices=["1m", "5m"])
    p_chk.add_argument("--or-minutes", type=int, default=15)
    p_chk.add_argument("--offline")
    p_chk.add_argument("--now")
    p_chk.add_argument("--write", nargs="?", const="trader/candle.json")

    p_bat = sub.add_parser("batch", help="score triggered US setups in watchlist/phase23")
    p_bat.add_argument("--watchlist", default="trader/watchlist.json")
    p_bat.add_argument("--phase23", help="optional phase23_data.json to score only triggered US candidates")
    p_bat.add_argument("--or-minutes", type=int, default=15)
    p_bat.add_argument("--now")
    p_bat.add_argument("--write", nargs="?", const="trader/candle.json")

    a = ap.parse_args(argv)
    if not a.cmd:
        ap.print_help()
        return 1
    now_utc = parse_now(a.now)
    try:
        if a.cmd == "check":
            if a.symbol:
                res = evaluate_symbol(a.symbol, now_utc, close_time=a.at, or_minutes=a.or_minutes,
                                      interval=a.interval, offline=a.offline)
            else:
                with open(a.entry, encoding="utf-8") as fh:
                    ent = json.load(fh)
                if ent.get("status") != "triggered":
                    raise CandleError("entry.json is not triggered yet")
                res = evaluate_symbol(
                    ent["symbol"], now_utc,
                    date_str=ent.get("date"),
                    close_time=ent.get("time"),
                    or_minutes=(ent.get("opening_range") or {}).get("minutes", a.or_minutes),
                    interval=ent.get("interval", "5m"),
                    offline=a.offline,
                )
            doc = {"created_by": "trader-candle", "created_at": now_utc.strftime("%Y-%m-%dT%H:%M:%SZ"), "results": [res]}
        else:
            results = []
            if a.phase23 and os.path.isfile(a.phase23):
                with open(a.phase23, encoding="utf-8") as fh:
                    p23 = json.load(fh)
                for it in p23.get("items") or []:
                    if it.get("entry_status") != "triggered":
                        continue
                    trig = it.get("trigger") or {}
                    orr = it.get("opening_range") or {}
                    time.sleep(PAUSE)
                    try:
                        scored = evaluate_symbol(
                            it["symbol"],
                            now_utc,
                            date_str=it.get("date"),
                            close_time=trig.get("close_time") or trig.get("bar_start"),
                            or_minutes=orr.get("minutes", a.or_minutes),
                        )
                        if orr.get("high") is not None:
                            scored["opening_range"] = {
                                "high": orr.get("high"),
                                "low": orr.get("low"),
                                "avg_volume": orr.get("avg_volume"),
                                "minutes": orr.get("minutes", a.or_minutes),
                            }
                        results.append(scored)
                    except CandleError as err:
                        print(f"candle.py: skipping {it.get('symbol')}: {err}", file=sys.stderr)
            else:
                with open(a.watchlist, encoding="utf-8") as fh:
                    wl = json.load(fh)
                for h in wl.get("hits") or []:
                    time.sleep(PAUSE)
                    try:
                        results.append(evaluate_symbol(h["symbol"], now_utc, close_time=h.get("at"), or_minutes=a.or_minutes))
                    except CandleError as err:
                        print(f"candle.py: skipping {h.get('symbol')}: {err}", file=sys.stderr)
            doc = {"created_by": "trader-candle", "created_at": now_utc.strftime("%Y-%m-%dT%H:%M:%SZ"), "results": results}

        if a.write:
            _write(a.write, doc)
        print(json.dumps(doc, indent=2))
        return 0
    except (CandleError, OSError, ValueError) as e:
        print(f"candle.py: {e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
