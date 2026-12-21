# Day Trader Skill — Dashboard & Trading Manual

A complete reference to every term, metric, setup rule, and skill output shown in the **Day Trader Skill Dashboard**, plus how to use this information responsibly in a structured trading workflow.

> **Important Notice:** This toolkit is educational software that reads public market, SEC, and congressional data and performs arithmetic. **It is not financial advice.** Most people who day trade lose money. Nothing here predicts future prices or guarantees a profit. Paper trading (`"paper": true`) is the default.

---

## Launching the Dashboard

From the repository root, start the standard-library HTTP server:

```bash
python3 dashboard/server.py
```

Then open **http://127.0.0.1:8080** in your browser (press `Ctrl+C` to stop).

Optional flags:
- `--host` — bind address (default: `127.0.0.1`)
- `--port` — bind port (default: `8080`)

Example on a custom port:

```bash
python3 dashboard/server.py --port 8888
```

---

## 1. How the 12 Skills Fit Together

The system is built as a step-by-step pipeline where each skill produces data for the next step:

```text
1. trader-scanner      (Find charts matching technical rules -> watchlist.json)
        ↓
2. trader-news         (Check headlines, % moves, and SEC 8-K filings -> state/news.json)
        ↓
3. trader-analyst      (Check SEC quarterly financials, margins, and earnings context -> metrics.json)
        ↓
4. trader-entry        (Wait for a completed bar to confirm the breakout -> entry.json)
        ↓
5. trader-candle       (Score trigger bar buyer control & volume via candle.py -> candle.json)
        ↓
6. trader-exit         (Set entry, stop-loss, target, and flat-by time BEFORE entering -> plan.json)
        ↓
7. trader-timemachine  (Replay 10,000 simulated days + 60-day history -> timemachine.json)
        ↓
8. trader-budget       (Calculate whole shares inside max-loss and cash limits -> orders.json)
        ↓
9. trader-risk         (Enforce daily loss, R:R, and time-window rules: PASS or BLOCK -> state/risk.json)
        ↓
10. trader-broker      (Show order ticket; requires explicit "yes" + broker approval -> state/broker.json)
        ↓
11. trader-alerts      (Watch stop, target, and 15:55 ET flat-by exit -> prices.json, alerts.json)

Supporting intelligence:
12. trader-pelosi      (Track House Clerk STOCK Act Periodic Transaction Reports -> pelosi_index.json)
```

Your dashboard currently aggregates the **5 data-gathering skills** (`trader-scanner`, `trader-alerts`, `trader-news`, `trader-analyst`, and `trader-pelosi`) across your 96 tracked company entries.

---

## 2. Dashboard Glossary: Every Term Explained

### A. Quote & Price Terms (`trader-alerts` / `alerts.py`)

| Term | Meaning | How It Helps You Trade |
| --- | --- | --- |
| **What `alerts.py` Does (Step 11)** | Checks NYSE market hours, weekends, holidays, and `13:00` ET early closes (`clock`), pulls delayed quotes into `prices.json`, builds stop/target/`flat-by` rules from `plan.json` (`alerts.json`), and rings each rule once (`state/alerts.json`) + sends Gmail alerts via `email.env`. | Keeps you from entering outside NYSE hours and ensures stops, targets, and `15:55` ET flat-by exits are monitored automatically. |
| **Last Price** | Latest delayed price reported by Yahoo Finance (`USD`, `EUR`, `GBP`, `GBp`, `CHF`). | Gives a quick reference level for the stock. **Note:** Yahoo quotes are free, unofficial, and delayed—always verify live bid/ask on your broker before placing an order. |
| **1D Change %** | Percentage difference between `Last Price` and `prev_close` (the prior session's close). | Shows today's relative strength or weakness compared to peers in the same sector. |
| **MOVING (`>= 3%`)** | Automatic flag applied when a stock moves **3.0% or more** up or down from its previous close. | High-momentum moves carry both opportunity and elevated risk (wider spreads, sudden reversals). Check **News & 8-Ks** immediately whenever a ticker is `MOVING`—especially if it is moving with no obvious headline. |
| **Exchange / Currency** | Listing exchange (e.g., `NMS` Nasdaq, `NYQ` NYSE, `GER` Xetra, `PAR` Paris, `LSE` London, `EBS` Swiss) and quote currency. Note: `GBp` on London (`BA.L`) is **pence** (100 GBp = £1.00). | Prevents currency or exchange-hours confusion. The scanner's intraday ORB and `trader-risk` session rules follow **NYSE New York time (ET)**. |
| **NYSE Clock** | Current New York market status (`OPEN` or `closed`, session hours `09:30–16:00` ET, early closes at `13:00` ET, and NYSE holidays). | Ensures you only plan day-trade entries during liquid market hours and flatten positions before the close. |

---

### B. Chart Scanner Terms (`trader-scanner` / `scan.py`)

The scanner reads daily closing prices from the last ~3 months and computes technical indicators. **A matched rule means a chart fits a mathematical pattern—not that the stock is a "buy" or a "winner."**

| Term | Formula / Definition | How It Helps You Trade |
| --- | --- | --- |
| **What `scan.py` Does (Step 1)** | Downloads Nasdaq Trader symbol directories (`nasdaqlisted.txt` and `otherlisted.txt`), filters out ETFs, warrants, units, rights, notes, and preferreds into US common stocks/ADRs (`universe.txt`), then runs `daily` close scans or intraday 5m `orb` batches into `watchlist.json`. | Narrows thousands of tickers down to a focused watchlist of technical setups before market open or intraday. |
| **30D Trend (Sparkline)** | Line chart of the last 30 completed daily closing prices (green if latest close >= 30 days ago, red if lower). | Lets you spot uptrends, downtrends, or sideways consolidations at a glance before inspecting individual charts. |
| **RSI-14** | **Wilder's 14-day Relative Strength Index** (`0` to `100`), computed on daily closes. | Measures momentum and short-term stretch:<br>• **`< 30` (Oversold):** Stock has dropped sharply relative to recent sessions (potential bounce watch, or falling knife—check news first).<br>• **`30–70` (Neutral):** Normal trading range.<br>• **`> 70` (Strong / Overbought):** Strong uptrend, but may be extended for chasing late entries. |
| **20D MA (`ma20`)** | Simple average of the last 20 daily closing prices. | Widely watched short-term trend baseline. Stocks trading above a rising 20D MA are generally in short-term uptrends. |
| **20D High (`high20`)** | Highest daily closing price over the 20 sessions *prior* to the latest close. | Key resistance reference. Breaking above `high20` shows buyers absorbing prior supply. |
| **10D Run % (`run_pct`)** | Percentage price change over the 10 sessions immediately preceding the last 5 sessions (`close[-6] / close[-16] - 1`). | Identifies stocks that recently had a strong impulse rally (`> +10%`) before pausing. |
| **5D Range % (`range5_pct`)** | `(max_5d - min_5d) / last_close` across the last 5 closes. | Measures how tightly price is coiling. Tight ranges (`< 5%`) after a strong run can precede a continuation move. |

#### The 5 Daily Scanner Setup Tags

1. **`20D Breakout` (`breakout_20d`)** — The latest daily close is higher than every close in the prior 20 sessions.
   *Use:* Identifies stocks making 1-month closing highs (momentum continuation watch).
2. **`Bull Flag` (`bull_flag`)** — Price gained `> 10%` during the prior 10-day impulse (`run_pct > 10%`) and then consolidated within a tight `< 5%` band over the last 5 closes (`range5_pct < 5%`).
   *Use:* Classic momentum-pause setup; traders look for a breakout above the 5-day consolidation.
3. **`Reclaim MA20` (`reclaim_ma20`)** — Yesterday's close was below the 20-day moving average, and the latest close finished back above it.
   *Use:* Signals a potential shift from pullback back to short-term trend support.
4. **`Oversold` (`oversold`)** — `RSI-14 < 30`.
   *Use:* Highlights heavily beaten-down names. Never assume "oversold means cheap"—check SEC 8-Ks and earnings news first to make sure there is no structural impairment.
5. **`Oversold Bounce` (`oversold_bounce`)** — `RSI-14` was below `30` yesterday, and today's session closed higher than yesterday.
   *Use:* Early sign that selling pressure may be easing after an oversold stretch.

#### Intraday Concept: Opening-Range Breakout (ORB)
When running `trader-scanner` (`orb`) or `trader-entry` during live US market hours:
- **Opening Range (`OR`):** High and low of the first 15 minutes (`09:30`, `09:35`, and `09:40` 5-minute bars).
- **Trigger Rule:** Only a **completed** bar that *closes* above the opening-range high triggers an entry. A mid-bar price spike (wick) does **not** count until the bar closes.

---

### C. News & SEC 8-K Terms (`trader-news` / `news.py`)

A chart can look textbook and still gap against you on an earnings announcement, secondary offering, or regulatory headline.

| Term | Meaning | How It Helps You Trade |
| --- | --- | --- |
| **What `news.py` Does (Step 2)** | Pulls Yahoo Finance headline RSS and SEC EDGAR Form 8-K Atom feeds for watched/planned/held tickers, calculates today's `%` move, tags catalysts, flags high-impact 8-K item codes, and tracks seen items in `state/news.json` so nothing repeats. | Surfaces breaking headlines and material SEC filings newest-first before a catalyst blindsides your trade. |
| **Headlines (Yahoo RSS)** | Recent financial news articles linked to the ticker, timestamped and de-duplicated. | Remember: **headlines are leads, not facts.** Always open and read the source link before acting. |
| **News Tags** | Auto-classified keywords:<br>`earnings`, `analyst`, `deal`, `legal`, `capital`, `people`, `risk`, `halt`, `regulatory`, `macro`. | Lets you filter immediately for catalyst types. Watch out especially for **`earnings`**, **`halt`**, **`capital`** (share offerings/dilution), **`legal`**, and **`regulatory`**. |
| **SEC Form 8-K** | Official current report filed with the SEC when a material event occurs. | **Filings beat headlines.** If a news headline and an 8-K disagree, the 8-K is what the company legally reported. |
| **`! IMPORTANT 8-K`** | Marks high-impact SEC 8-K item codes:<br>• `2.02`: Results of Operations (Earnings)<br>• `5.02`: Officer / Director change (CEO/CFO)<br>• `2.06`: Material impairment<br>• `3.01`: Delisting notice<br>• `4.02`: Prior financials no longer reliable (restatement)<br>• `1.03`: Bankruptcy<br>• `1.05`: Cybersecurity incident | Mandatory red/yellow-flag review before taking any trade in that ticker. |

---

### D. SEC Financials / Earnings Analyst Terms (`trader-analyst` / `facts.py`)

Reads official **SEC EDGAR XBRL** (`CIK`) facts from `10-Q` (quarterly) and `10-K` (annual) filings.

| Term | Meaning | How It Helps You Trade |
| --- | --- | --- |
| **What `facts.py` Does (Step 3)** | Maps tickers to 10-digit SEC CIKs (`company_tickers.json`), fetches SEC EDGAR XBRL `companyfacts` and submissions (`10-Q`/`10-K` + latest `8-K` Item `2.02` `EX-99` press release), and computes quarterly & TTM revenue, margins, net income, diluted EPS, and YoY growth into `metrics.json`. | Gives audited fundamental context (growth, profitability, earnings timing) straight from SEC filings. |
| **CIK** | Central Index Key — the company's unique 10-digit SEC identifier. | Links directly to official US regulatory filings. |
| **TTM Revenue / Net Income / EPS** | **Trailing Twelve Months** — sum of the last 4 reported quarters. | Shows actual scale and profitability over a full annual cycle without seasonal distortion. |
| **Rev YoY / Net Inc YoY / EPS YoY** | Year-over-Year percentage change compared against the **same quarter a year earlier** (not just last quarter). | Prevents misreading seasonal businesses (e.g., Q4 retail spikes vs Q1). Accelerating YoY revenue and EPS growth supports strong momentum setups. |
| **Gross Margin %** | `(Revenue - Cost of Goods Sold) / Revenue`. | Measures pricing power and product profitability. Sudden margin compression often explains why a stock sells off after an earnings beat. |
| **Operating Margin %** | `Operating Income / Revenue`. | Core business profitability after R&D and SG&A expenses. |
| **Net Margin %** | `Net Income / Revenue`. | Bottom-line profitability. **Watch out:** if `Net Margin > Operating Margin`, one-off non-operating gains (e.g., investment markups or tax items) boosted net income. |
| **`derived` Quarter (Q4)** | Companies file an annual `10-K` instead of a Q4 `10-Q`, so Q4 is computed as `10-K minus (Q1 + Q2 + Q3)`. | Marks Q4 figures transparently as derived (and derived EPS is approximate). |
| **Foreign / IFRS Issuers** | Non-US companies filing Form `20-F` under IFRS (e.g., `TSM`, `ASML`, `SAP`, `SHEL`, `BABA`, `TM`, `RACE`, `STM`) or newly listed companies may show `--` for SEC XBRL metrics. | Signals that you should inspect their annual/semi-annual IR releases or `20-F` filings rather than assuming missing SEC US-GAAP tags means missing revenue. |

**Why fundamentals matter for day traders:** Knowing whether a company reports earnings this week protects you from holding through an overnight gap that can jump right past a stop-loss order.

---

### E. Congress PTR Terms (`trader-pelosi` / `ptr.py`)

Tracks **Periodic Transaction Reports (PTRs)** filed publicly with the U.S. House Clerk under the **STOCK Act**.

| Term | Meaning | How It Helps You Trade |
| --- | --- | --- |
| **What `ptr.py` Does (Step 12)** | Downloads the U.S. House Clerk `<YEAR>FD.zip` XML index (`FilingType P`), caches new PTRs in `pelosi_index.json` / `state/pelosi.json`, and parses PTR PDFs (`pdftotext -layout`) into owner, ticker, buy/sell, options strike/expiry, amount range, and disclosure lag days. | Tracks congressional stock disclosures accurately from primary House Clerk PDFs and flags tickers you watch or hold. |
| **PTR (`Doc ID`)** | Official House Clerk filing PDF for trades over `$1,000`. | Primary source document—far more reliable than third-party social trackers, which sometimes shift trade dates. |
| **Disclosure Delay (30–45 Days)** | Lawmakers have up to 30 days after learning of a trade (and at most 45 days after the trade date) to file. | **Fast is not early.** A PTR tells you what a member (or spouse `SP` / joint `JT` / child `DC`) traded weeks ago. Treat it as a prompt to inspect the chart today—not a signal to blindly copy. |
| **Amount Ranges** | Disclosed in bands (e.g., `$1,000,001 - $5,000,000`), never exact dollar amounts. | Gives rough conviction scale without over-interpreting exact share counts. |

---

### F. Trade Execution, Simulation & Risk Pipes (Steps 4 & 6–10)

When you pick one stock from the dashboard and decide to plan an actual trade with the agent, each pipe performs one focused job:

| Term | Meaning | Why It Exists |
| --- | --- | --- |
| **What `entry.py` Does (Step 4)** | Watches 5m or 1m bars bar-by-bar for 15m ORB (`09:30–09:45` ET) or a price `--level`. Triggers **only** on the first completed bar that **closes** above range high/level (optional `--min-volume-x`), writes `entry.json`, long side only, never places orders. | Stops impulsive chasing mid-candle on temporary wicks. |
| **What `exit.py` Does (Step 6)** | Reads `entry.json` (or manual price) and computes Stop (`or-mid`, `or-low`, `pct:X`, `atr:K`, `price:X` rounded **down** to the cent), Target (`1R`/`2R`/price), `Risk/share`, `Reward:Risk`, and `flat_by` (`15:55` ET) into `plan.json`. Refuses invalid or sub-spread stops. | **Defined before entry.** Locks in invalidation and profit target before risking capital. |
| **What `timemachine.py` Does (Step 7)** | Pulls 60 days of 5m bars, keeps only full 78-bar NYSE sessions before the plan date, and runs 10,000 Monte Carlo replays from entry to `flat_by` plus a historical replay of the same rule into `timemachine.json`. | Reality-checks whether your stop + `2R` target beats break-even (`1 / (1 + R)`) or is just a coin flip. |
| **What `size.py` Does (Step 8)** | Offline only. Computes whole shares = floor of min(`max_loss/risk`, `budget*max_pos_pct/entry`, `max_order/entry`, `(cash-buffer)/entry`) and writes **one** Alpaca-shaped bracket order (`entry`, `stop_loss`, `take_profit`) to `orders.json`. | Guarantees wider stops automatically reduce share count so losses stay capped. |
| **What `check.py` Does (Step 9)** | Offline pre-trade gate. Checks `orders.json` sequentially against `config.json`, `portfolio.json`, `prices.json`, and `state/broker.json`: stop required, max loss/trade, min R:R, daily loss limit, max trades/day, `09:45–15:30` ET window, blocked tickers, cash buffer -> `PASS`/`BLOCK` in `state/risk.json`. | Protects against overtrading, oversized positions, and out-of-window entries (closing exits bypass day limits). |
| **What `ticket.py` Does (Step 10)** | Never talks to a broker directly. Shows plain-English bracket ticket, verifies the exact order fingerprint passed `trader-risk` today, records literal word-for-word `yes` (refusing `"ok"`/`"sure"`/`"yes to all"`), logs fills in `portfolio.json`, and builds `flatten` sell tickets by `flat_by`. Paper trading by default. | Enforces strict human-in-the-loop approval (typed `yes` + final tool confirmation click). |

### G. Phase 2/3 Tab, Time Machine Fan Chart & Automated Pipeline

| Term | Meaning | How It Helps You Trade |
| --- | --- | --- |
| **Phase 2/3 US Candidates (`phase23_data.json`)** | All US-listed stocks selected by Phase 1 `Scanner Hits`. Non-US listings (`.DE`, `.PA`, `.L`, `.MC`, `.F`, etc.) are listed under *Excluded* because they trade outside NYSE `09:30–16:00` ET. | Automatically narrows the 96-company catalog down to actionable US intraday ORB setups. |
| **`TRIGGERED` / `WAITING` / `EXPIRED`** | `TRIGGERED` = completed 5m bar after `09:45` ET closed above the 15m OR high; `WAITING` = below OR high with live distance %; `EXPIRED` = no trigger by `15:30` ET (`12:30` on early closes). | Confirms actual bar-close breakouts instead of chasing wicks. |
| **Projected Plan (`proj`)** | While `WAITING` after `09:45` ET, displays projected Entry (`ORH + $0.01`), `or-mid` Stop, `2R` Target, and 60-day historical ORB backtest. | Lets you review risk/reward levels before a breakout fires. |
| **Time Machine Fan Chart (SVG)** | Plots 10,000 Monte Carlo replay quantiles from entry to `flat_by`: outer shaded band = `P5–P95` (90% range), inner band = `P25–P75` (middle 50%), solid blue line = Median (`P50`), dashed lines = `TGT` / `ENT` / `STP`. | Visualizes the expected intraday price cone relative to your stop and 2R target. |
| **Outcome Breakdown & `Avg R`** | `Target First %` vs `Stop First %` vs `Neither %` (still open at `flat_by`), `Green %` (target first or above entry at `flat_by`), and mean `Avg R` across all 10,000 paths. | Compares real target odds against break-even (`1 / (1 + R)`, `33.3%` at `2R`) to filter out negative-expectancy setups. |
| **Time Machine Verdict** | Gap between `Target / (Target + Stop)` and break-even: `< 5 pts` = Close to break-even/coin flip, `5–15 pts` = Leans toward target/stop, `>= 15 pts` = Strongly toward target/stop. | One-line edge indicator (`TM +EV` filter chip highlights positive `Avg R` setups). |
| **60-Day Historical ORB Backtest** | Re-runs the exact 15m ORB + `or-mid` stop + `2R` target rule across up to 60 full 78-bar NYSE sessions (`Insufficient 5m data` appears for sparse OTC tickers with `< 20` full sessions). | Grounds the Monte Carlo simulation in real recent session outcomes. |
| **Automated US-ET Cron & Gmail Alerts** | `dashboard/pipeline.py cron-tick` runs Mon–Fri on US Eastern Time (handling EST/EDT, NYSE holidays, and 1:00 p.m. early closes): `08:45 ET` Phase 1, `09:50–15:30 ET` Phase 2/3 every ~10 min, `15:31–16:00 ET` stop/target/`15:55` flat-by checks, `16:05 ET` EOD wrap. | Syncs & pushes `Day-Trader_Dashboard/data/` to GitHub Pages and emails Phase 1 summaries, new ORB triggers with Time Machine odds & `Candle:` summary, and stop/target/flat-by alerts via `~/.config/day-trader-skill/email.env`. |

### H. Candle Quality Gate — What `candle.py` Does & How to Read It

| Term | Meaning | How It Helps You Trade |
| --- | --- | --- |
| **What `candle.py` Does (Step 5)** | Sits between `entry.py` and `exit.py` / `size.py`. Pulls completed `5m` (`range=5d`) bars in New York time (dropping incomplete bars and out-of-hours ticks), locates each triggered US setup's exact breakout bar (`close_time`), computes the 15m Opening Range (`ORH`, `ORL`, `OR avg volume`) and 14-bar ATR (skipping overnight gaps), and scores 5 OHLCV ratios into `candle.json`. | Gives an objective `PASS` / `WARN` / `FAIL` confirmation filter so you skip spike-and-fade traps before risking capital. |
| **Annotated Candlestick SVG** | Cyan dashed line = 15m Opening Range High (`ORH`). Body (`O` to `C`) is green if `close > open`, red if `close <= open`. Vertical wick spans `L` to `H` with exact OHLC price labels. | Look for a tall green body closing near `H` cleanly above `ORH` with minimal upper tail. Long upper wicks or red bodies signal overhead selling. |
| **Breakout Volume SVG (`VOL`)** | Horizontal volume bar for the trigger candle compared against the gray dashed 15m OR average volume tick and cyan dashed `1.20x OR` cutoff (`green >= 1.20x`, `amber < 1.20x`). | Real institutional breakouts expand volume above the opening range average; thin volume breakouts fade more easily. |
| **5 Quality Ratio Meter Bars** | Horizontal gauges with a white vertical tick mark at each cutoff and live values highlighted in green (`PASS`), amber (`WARN`), or red (`FAIL`). | Lets you diagnose in one second whether buyers controlled the candle and which rule triggered a `WARN` or `FAIL`. |
| **1. Body-to-Range (`>= 0.50`)** | `(close - open) / (high - low)`. **FAIL** if `<= 0` (red bar) or `< 0.50`. | Confirms buyers held control from open to close instead of leaving an indecisive doji or red candle. |
| **2. Upper Wick (`<= 0.30`)** | `(high - max(open, close)) / (high - low)`. **FAIL** if `> 0.30`. | Catches topping tails where sellers rejected higher prices before the 5m bar closed. |
| **3. Close Position (`>= 0.70`)** | `(close - low) / (high - low)`. **FAIL** if `< 0.70`. | Verifies the trigger bar finished in the top 30% of its range. |
| **4. Range / ATR(14) (`<= 2.50`)** | `(high - low) / 14-bar ATR`. **WARN** if `> 2.50`. | Warns when an overextended spike candle forces a wide stop-loss and poor R:R; wait for consolidation or reduce size. |
| **5. Breakout Vol vs OR (`>= 1.20x`)** | `trigger_bar_volume / avg_15m_OR_volume`. **WARN** if `< 1.20x`. | Flags light-volume breakouts lacking fresh participation; pair with Time Machine `Avg R` before committing. |
| **`PASS` / `WARN` / `FAIL` Verdicts** | `PASS: STRONG BUYER CONTROL` (all 5 green -> full planned size); `WARN: EXTENDED / OVERBOUGHT` (`> 2.50 ATR` or `< 1.20x OR vol` -> cut size or wait); `FAIL: SELLER REJECTION` (hard ratio breached -> skip setup). | Clear go / caution / no-go decision gate right above the Time Machine Fan Chart inside the detail drawer. |

---

## 3. Daily Trading Playbook: How to Use This Dashboard

### Step 1: Pre-Market & Morning Scan (10–15 minutes)
1. Open the **Companies & Screener** tab and scan the **Category Cards** (`CPU_GPU`, `Memories`, `Semicon`, `EDA`, `Automobile`, `Software`, `Malls/Pumps`) to see which sectors are leading or lagging today.
2. Click the **`Scanner Hits`** or **`20D Breakout`** filter chips (or open the **Scanner Setups** tab) to see which tickers triggered technical setups (`breakout_20d`, `bull_flag`, `reclaim_ma20`, `oversold_bounce`).
3. Sort by **1D Change** or filter **`Moving >= 3%`** to spot unusual momentum.

### Step 2: Filter Out Traps with News & SEC Fundamentals
1. Click any candidate row to open its **Company Detail Drawer** (or check the **News & 8-Ks** tab).
2. Look for **`! IMPORTANT 8-K`** badges or **`earnings` / `capital` / `halt` / `regulatory`** tags:
   - Is the company reporting earnings today or this week? (Avoid holding overnight across earnings.)
   - Did a stock jump or drop on an M&A deal, secondary offering, or guidance cut?
3. Check the **SEC Financials** section in the drawer (or the **SEC Financials** tab):
   - Are `TTM Revenue` and `Rev YoY` growing?
   - Are `Gross %`, `Operating %`, and `Net %` margins healthy and positive?
4. Optionally check **Congress PTRs** (`trader-pelosi`) to see recent House Clerk disclosures (remembering the 30–45 day reporting lag).

### Step 3: Plan One Trade Through the Agent (Never Skip Risk Checks)
Once you narrow your watchlist down to **1–2 clean setups**, confirm the candle quality and run the execution pipeline on that ticker:
1. `/trader-entry TICKER` — Wait for a completed 5-minute bar close above the opening range (after `09:45` ET).
2. **Candle Quality Gate (`candle.py`)** — Check the **Candle Quality** tab (or the Candle card inside the ticker's drawer): take `PASS` setups, size down or wait on `WARN` (`> 2.50 ATR` or `< 1.20x OR` volume), and skip `FAIL` seller-rejection spikes.
3. `/trader-exit` — Set stop (`or-mid` or `or-low`), target (`1R` or `2R`), and `flat_by` (`15:55` ET).
4. `/trader-timemachine` — Run 10,000 replays + 60-day history check; skip setups that look like coin flips or worse.
5. `/trader-budget` — Size whole shares strictly to your max dollar risk per trade.
6. `/trader-risk` — Confirm **PASS** against your daily limits.
7. `/trader-broker` — Review the paper-account bracket ticket and explicitly type `yes` only if you want to place it.
8. `/trader-alerts` — Monitor stop, target, and the `15:55` ET flat-by reminder.

---

## 4. Safety Checklist

- **Paper first:** Keep `"paper": true` in `trader/config.json` and paper API keys in Alpaca until you have verified the workflow end-to-end.
- **No automatic trading:** Nothing in this pack can submit an order without a fresh `trader-risk` PASS, your explicit typed `yes` in chat, and your final tool-approval click.
- **Respect the clock:** No new day-trade entries before `09:45` ET or after `15:30` ET; flatten open day trades by `15:55` ET (`12:55` ET on early closes).
- **Verify live prices at your broker:** Free Yahoo quotes can lag and are not tick-by-tick execution prices.
