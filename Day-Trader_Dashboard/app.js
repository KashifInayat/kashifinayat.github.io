let DATA = null;
let ACTIVE_TAB = "overview";
let ACTIVE_CAT = "ALL";
let SEARCH_Q = "";
let FILTER_CHIP = "all";
let NEWS_TAG = "all";
let SORT_KEY = "default";
let SORT_DIR = "desc";
let GUIDE_SEARCH = "";
let P23_FILTER = "all";
let SCANNER_VIEW = "all";
let SCANNER_SETUP = "all";
let NEWS_SEARCH = "";
let ANALYST_CAT = "ALL";
let ANALYST_SEARCH = "";
let PELOSI_VIEW = "all";
let PELOSI_SEARCH = "";

// State for the Trigger Audit (Bar Anatomy) tab
let candleData = null;
let candleFilter = "ALL"; // ALL | PASS | WARN | FAIL | EXTENDED | LIGHT_VOL
let CANDLE_SELECTED = null;

// State for My Portfolio (Trading 212 + Market Data + Alerts)
let portfolioData = null;
let marketData = null;
let alertsData = null;
let PF_FILTER = "all";
let PF_SEARCH = "";

// State for Alpaca Paper Trading (GitHub Actions workflow_dispatch)
let paperAccountData = null;
let traderConfigData = null;
const GH_PAT_KEY = "dts_gh_actions_pat";
const GH_OWNER = "KashifInayat";
const GH_REPO = "kashifinayat.github.io";
const PAPER_WORKFLOW_FILE = "paper-order.yml";
let PAPER_DRAFT = {
  symbol: "",
  orderType: "market",
  entry: "",
  limitPrice: "",
  stop: "",
  target: "",
  qty: "",
  confirm: "",
};
let PAPER_WF_STATUS = null;
let PAPER_POLL_TIMER = null;

async function loadOptionalJson(url) {
  try {
    const res = await fetch(url + (url.includes("?") ? "&" : "?") + "t=" + Date.now(), { cache: "no-store" });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

async function loadPortfolioExtras() {
  const [pf, md, al, pa, cfg] = await Promise.all([
    loadOptionalJson("./data/portfolio.json"),
    loadOptionalJson("./data/market_data.json"),
    loadOptionalJson("./data/alerts.json"),
    loadOptionalJson("./data/paper_account.json"),
    loadOptionalJson("./data/config.json"),
  ]);
  portfolioData = pf || DATA?.portfolio || null;
  marketData = md;
  alertsData = al;
  paperAccountData = pa;
  traderConfigData = cfg;
}

function matchPortfolioCompany(holding) {
  const companies = DATA?.companies || [];
  if (!holding || !companies.length) return null;
  const rawSym = String(holding.symbol || holding.ticker || "").trim();
  const upSym = rawSym.toUpperCase();
  const rawT212 = String(holding.t212_ticker || "").trim();
  const parts = rawT212.split("_");
  const base = parts[0] || rawSym;

  const findBySym = (target) => {
    const t = String(target || "").trim().toUpperCase();
    return t ? companies.find((c) => String(c.symbol || "").toUpperCase() === t) || null : null;
  };

  let hit = findBySym(upSym);
  if (hit) return hit;

  // Handle legacy Trading 212 suffixes (e.g. RHMd_EQ -> RHM.DE, HY9Hd_EQ -> HY9H.F, SNDK1_US_EQ -> SNDK)
  if (base.endsWith("d") && base.length > 1) {
    const stem = base.slice(0, -1).toUpperCase();
    hit = findBySym(`${stem}.DE`) || findBySym(`${stem}.F`);
    if (hit) return hit;
  }
  if (base.endsWith("l") && base.length > 1) {
    hit = findBySym(`${base.slice(0, -1).toUpperCase()}.L`);
    if (hit) return hit;
  }
  if (base.endsWith("p") && base.length > 1) {
    hit = findBySym(`${base.slice(0, -1).toUpperCase()}.PA`);
    if (hit) return hit;
  }
  if (/\d+$/.test(base) && (parts[1] || "").toUpperCase() === "US") {
    hit = findBySym(base.replace(/\d+$/, "").toUpperCase());
    if (hit) return hit;
  }
  return findBySym(base.toUpperCase());
}

function getPortfolioAlerts(sym) {
  const s = String(sym || "").toUpperCase();
  const rules = alertsData?.rules || [];
  return s ? rules.filter((r) => String(r.symbol || "").toUpperCase() === s) : [];
}

function findMarketDataQuote(sym, rawSym) {
  const quotes = marketData?.quotes || {};
  const k1 = String(sym || "").toUpperCase();
  const k2 = String(rawSym || "").toUpperCase();
  return (k1 && quotes[k1]) || (k2 && quotes[k2]) || null;
}

function fmtMoneySigned(val) {
  if (val == null || Number.isNaN(Number(val))) return "--";
  const n = Number(val);
  const sign = n > 0 ? "+" : n < 0 ? "-" : "";
  return `${sign}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtMoney(val) {
  if (val == null || Number.isNaN(Number(val))) return "--";
  return `$${Number(val).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtQty(val) {
  if (val == null || Number.isNaN(Number(val))) return "--";
  const n = Number(val);
  return n >= 10 ? n.toFixed(2) : n >= 1 ? n.toFixed(4) : n.toFixed(5);
}

function buildPortfolioRows() {
  const pf = portfolioData || DATA?.portfolio;
  const holdings = pf?.holdings || [];
  return holdings.map((h, idx) => {
    const comp = matchPortfolioCompany(h);
    const sym = comp?.symbol || h.symbol || h.ticker || "--";
    const mdQ = findMarketDataQuote(sym, h.symbol);
    const p23Item = (DATA?.phase23?.items || []).find((x) => x.symbol === sym) || null;
    const candleItem = findCandleResult(sym);
    const alerts = getPortfolioAlerts(sym);
    const qty = Number(h.quantity ?? h.shares ?? 0);
    const avg = Number(h.average_price ?? h.avg_price ?? 0);
    const cur = Number(h.current_price ?? 0);
    const value = qty * cur;
    const ppl = h.ppl != null ? Number(h.ppl) : null;
    const pplPct = avg > 0 && cur > 0 ? ((cur / avg) - 1) * 100 : null;
    const important8k = (comp?.news || []).some((n) => n.important);
    return {
      idx,
      holding: h,
      comp,
      sym,
      mdQ,
      p23Item,
      candleItem,
      alerts,
      qty,
      avg,
      cur,
      value,
      ppl,
      pplPct,
      important8k,
    };
  });
}

function renderPortfolio() {
  const pf = portfolioData || DATA?.portfolio;
  const holdings = pf?.holdings || [];
  if (!pf || !holdings.length) {
    return `<section class="card">
      <h2>My Trading 212 Portfolio</h2>
      <p class="muted">No synced portfolio data yet. Ensure <code>T212_API_KEY</code> and <code>T212_API_SECRET</code> are set in GitHub Secrets and run the Day Trader Automation workflow.</p>
    </section>`;
  }

  const allRows = buildPortfolioRows();
  const cash = pf.cash || {};
  const matchedCount = allRows.filter((r) => r.comp).length;
  const sigCount = allRows.filter((r) => (r.comp?.scanner?.setups?.length || 0) > 0 || r.p23Item).length;
  const newsCount = allRows.filter((r) => (r.comp?.news?.length || 0) > 0).length;
  const secCount = allRows.filter((r) => r.comp?.analyst?.summary).length;

  const mdCounts = marketData?.counts_by_source || {};
  const mdAlpaca = mdCounts.alpaca_iex || 0;
  const mdTwelve = mdCounts.twelvedata || 0;
  const yahooFreshCount = (DATA?.companies || []).filter((c) => c.quote?.price != null).length;
  const mdInvalid = marketData?.invalid_alpaca_symbols || [];
  const mdErrors = marketData?.errors || [];

  const q = PF_SEARCH.trim().toLowerCase();
  const rows = allRows.filter((r) => {
    if (PF_FILTER === "profit" && !(r.ppl != null && r.ppl > 0)) return false;
    if (PF_FILTER === "loss" && !(r.ppl != null && r.ppl < 0)) return false;
    if (PF_FILTER === "signals" && !((r.comp?.scanner?.setups?.length || 0) > 0 || r.p23Item)) return false;
    if (PF_FILTER === "news" && !((r.comp?.news?.length || 0) > 0)) return false;
    if (PF_FILTER === "sec" && !r.comp?.analyst?.summary) return false;
    if (q) {
      const hay = [
        r.sym,
        r.holding.symbol,
        r.holding.t212_ticker,
        r.comp?.company,
        r.comp?.yahoo_name,
        r.comp?.category,
      ].join(" ").toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const chips = [
    ["all", `All (${allRows.length})`],
    ["profit", "In Profit"],
    ["loss", "In Loss"],
    ["signals", `EOD Setup / ORB (${sigCount})`],
    ["news", `Has News (${newsCount})`],
    ["sec", `Has SEC (${secCount})`],
  ];

  const pplCls = cash.ppl == null ? "muted" : cash.ppl >= 0 ? "pos" : "neg";

  const tableRows = rows.map((r) => {
    const comp = r.comp;
    const sc = comp?.scanner || {};
    const qObj = comp?.quote || {};
    const mt = comp?.analyst?.summary;
    const chgCls = qObj.change_pct == null ? "muted" : qObj.change_pct >= 0 ? "pos" : "neg";
    const rowPplCls = r.ppl == null ? "muted" : r.ppl >= 0 ? "pos" : "neg";

    const quotePrice = r.mdQ?.price ?? qObj.price;
    const quoteSrc = r.mdQ?.source || (qObj.market_data_source ? qObj.market_data_source : (qObj.price != null ? "yahoo" : "--"));
    const srcBadgeCls = quoteSrc === "alpaca_iex" ? "b-green" : quoteSrc === "twelvedata" ? "b-purple" : "b-blue";

    let orbHtml = `<span class="muted">--</span>`;
    if (r.p23Item) {
      const st = r.p23Item.entry_status || "--";
      const tm = r.p23Item.timemachine?.mc;
      const stCls = st === "triggered" ? "b-green" : st === "waiting" ? "b-blue" : "b-cat";
      const avgR = tm?.avg_R != null ? ` · ${tm.avg_R >= 0 ? "+" : ""}${Number(tm.avg_R).toFixed(2)}R` : "";
      orbHtml = `<span class="badge ${stCls}">${esc(st.toUpperCase())}</span><div class="sub-tag">${esc(avgR || r.p23Item.entry_phase || "")}</div>`;
    }

    let candleHtml = `<span class="muted">--</span>`;
    if (r.candleItem) {
      const v = r.candleItem.verdict;
      const cCls = v === "PASS" ? "b-green" : v === "WARN" ? "b-amber" : "b-red";
      candleHtml = `<span class="badge ${cCls}">${esc(v)}</span>`;
    }

    const newsLen = (comp?.news || []).length;
    const newsHtml = newsLen
      ? `<strong>${newsLen}</strong>${r.important8k ? ` <span class="badge b-amber">! 8-K</span>` : ""}`
      : `<span class="muted">0</span>`;

    const secCcy = mt?.currency || "USD";
    const secHtml = mt
      ? `<div>${fmtCompact(mt.revenue_ttm, secCcy)}${mt.period_type === "annual" ? ' <span class="sub-tag">FY</span>' : ""}</div><div class="sub-tag ${mt.revenue_growth_yoy >= 0 ? "pos" : "neg"}">YoY ${fmtPct(mt.revenue_growth_yoy)}</div>`
      : `<span class="muted">--</span>`;

    return `<tr class="clickable" data-pf-idx="${r.idx}">
      <td>
        <div class="ticker-cell">
          <span class="sym">${esc(r.sym)}</span>
          ${comp ? `<span class="badge b-cat">${esc(comp.category)}</span>` : `<span class="badge b-amber">unmapped</span>`}
        </div>
        <div class="comp-name">${esc(comp?.company || r.holding.t212_ticker || "--")}</div>
        <div class="sub-tag">${esc(r.holding.t212_ticker || "")}</div>
      </td>
      <td class="num">${fmtQty(r.qty)}</td>
      <td class="num">${fmtPrice(r.avg, comp?.currency || "USD")}</td>
      <td class="num"><strong>${fmtPrice(r.cur, comp?.currency || "USD")}</strong></td>
      <td class="num">${fmtMoney(r.value)}</td>
      <td class="num ${rowPplCls}">
        <div><strong>${fmtMoneySigned(r.ppl)}</strong></div>
        <div class="sub-tag">${fmtPct(r.pplPct)}</div>
      </td>
      <td class="num">
        <div>${quotePrice != null ? fmtPrice(quotePrice, comp?.currency || "USD") : "--"}</div>
        <div class="sub-tag ${chgCls}">${fmtPct(qObj.change_pct)} · <span class="badge ${srcBadgeCls}">${esc(quoteSrc)}</span></div>
      </td>
      <td>
        ${renderSetupBadges(sc.setups)}
        <div class="sub-tag">RSI ${sc.rsi != null ? Number(sc.rsi).toFixed(1) : "--"}</div>
      </td>
      <td>${orbHtml}</td>
      <td>${candleHtml}</td>
      <td>${newsHtml}</td>
      <td class="num">${secHtml}</td>
      <td class="num">${r.alerts.length ? `<span class="badge b-blue">${r.alerts.length}</span>` : `<span class="muted">0</span>`}</td>
    </tr>`;
  }).join("");

  return `
    <div class="pf-compact-bar">
      <div class="pf-metrics">
        <span><span class="pf-metric-label">Value</span><strong>${fmtMoney(cash.total)}</strong></span>
        <span><span class="pf-metric-label">Cash</span><strong>${fmtMoney(cash.free)}</strong></span>
        <span class="${pplCls}"><span class="pf-metric-label">P&amp;L</span><strong>${fmtMoneySigned(cash.ppl)}</strong></span>
        <span class="muted" style="font-size:12px">${matchedCount}/${allRows.length} linked · ${sigCount} signals · ${newsCount} news</span>
      </div>
      <div class="pf-sources">
        <span class="badge b-green">Alpaca ${mdAlpaca}</span>
        <span class="badge b-purple">Twelve ${mdTwelve}</span>
        <span class="badge b-blue">Yahoo ${yahooFreshCount}</span>
        <span class="badge b-cat">Alerts ${(alertsData?.rules || []).length}</span>
      </div>
    </div>

    <div class="toolbar">
      <input class="search-input" id="pfSearchInput" type="search" placeholder="Search holdings by symbol, T212 ticker, or sector..." value="${esc(PF_SEARCH)}" />
      <label class="filter-group">
        <span class="filter-label">Filter</span>
        <select class="select-input" id="pfFilterSelect">
          ${chips.map(([k, lbl]) => `<option value="${esc(k)}" ${PF_FILTER === k ? "selected" : ""}>${esc(lbl)}</option>`).join("")}
        </select>
      </label>
      ${PF_FILTER !== "all" || PF_SEARCH.trim() ? `<button type="button" class="reset-btn" id="pfResetBtn">Reset</button>` : ""}
      <span class="count-pill">${rows.length} / ${allRows.length}</span>
    </div>

    <div class="panel">
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Holding</th>
              <th class="num">Qty</th>
              <th class="num">Avg Buy</th>
              <th class="num">T212 Price</th>
              <th class="num">Est. Value</th>
              <th class="num">Unreal. P&amp;L</th>
              <th class="num">Market Quote</th>
              <th>EOD Setup</th>
              <th>ORB &amp; Odds</th>
              <th>Trigger Audit</th>
              <th>News / 8-K</th>
              <th class="num">SEC TTM</th>
              <th class="num">Alerts</th>
            </tr>
          </thead>
          <tbody>
            ${tableRows || `<tr><td colspan="13" class="muted" style="text-align:center;padding:24px">No holdings match the active filter.</td></tr>`}
          </tbody>
        </table>
      </div>
    </div>

    <details class="collapsible-panel">
      <summary>Pipeline Data Flow &amp; Diagnostics</summary>
      <div class="collapsible-body">
        Trading 212 holdings come from <code>data/portfolio.json</code> (<code>sync_t212.py</code>).
        US live quotes &amp; fallback snapshots come from <code>data/market_data.json</code> (Alpaca IEX + Twelve Data Basic 8, capped at 6 credits/run).
        Yahoo Finance provides backup quotes, 3-month daily bar history for the <strong>EOD Screener</strong> (<code>watchlist.json</code>), intraday 5-minute charts for <strong>Intraday ORB &amp; Odds</strong> / Time Machine / <strong>Trigger Audit</strong> (<code>phase23_data.json</code>, <code>candle.json</code>), and RSS news feeds (<code>state/news.json</code>).
        SEC EDGAR provides 8-Ks and XBRL financials (<code>metrics.json</code>), and the U.S. House Clerk provides PTR disclosures (<code>pelosi_index.json</code>).
        ${mdInvalid.length ? `<div style="margin-top:6px">Alpaca skipped unsupported symbols: <code>${esc(mdInvalid.join(", "))}</code></div>` : ""}
        ${mdErrors.length ? `<div style="margin-top:4px">Market data notes (${mdErrors.length}): <code>${esc(mdErrors.slice(0, 3).join(" | "))}</code></div>` : ""}
      </div>
    </details>
  `;
}

function openPortfolioDrawer(idx, fromHistory = false) {
  const row = buildPortfolioRows().find((r) => r.idx === Number(idx));
  if (!row) return;
  const { holding: h, comp, sym, mdQ, p23Item, candleItem, alerts, qty, avg, cur, value, ppl, pplPct } = row;
  const q = comp?.quote || {};
  const sc = comp?.scanner || {};
  const mt = comp?.analyst?.summary;
  const det = comp?.analyst?.detail;
  const pplCls = ppl == null ? "muted" : ppl >= 0 ? "pos" : "neg";
  const chgCls = q.change_pct == null ? "muted" : q.change_pct >= 0 ? "pos" : "neg";

  const alertsHtml = alerts.length
    ? `<div class="panel"><div class="table-wrap"><table>
        <thead><tr><th>Type</th><th>Rule</th><th>Date</th><th>Note</th></tr></thead>
        <tbody>${alerts.map((a) => `<tr>
          <td><span class="badge b-blue">${esc(a.type)}</span></td>
          <td>${a.price != null ? `$${Number(a.price).toFixed(2)}` : esc(a.at || "--")}</td>
          <td>${esc(a.date || "daily")}</td>
          <td class="muted">${esc(a.note || a.label || "")}</td>
        </tr>`).join("")}</tbody>
      </table></div></div>`
    : `<div class="muted">No active alert rules in <code>alerts.json</code> for ${esc(sym)}.</div>`;

  const p23Html = p23Item
    ? `<div class="stat-grid">
        <div class="stat-box"><div class="k">ORB Status</div><div class="v">${esc(p23Item.entry_status || "--")}</div></div>
        <div class="stat-box"><div class="k">Entry / Stop / Target</div><div class="v" style="font-size:13px">${p23Item.plan?.entry != null ? `$${p23Item.plan.entry} / $${p23Item.plan.stop} / $${p23Item.plan.target}` : "--"}</div></div>
        <div class="stat-box"><div class="k">TM Avg R</div><div class="v">${p23Item.timemachine?.mc?.avg_R != null ? `${Number(p23Item.timemachine.mc.avg_R).toFixed(3)}R` : "--"}</div></div>
        <div class="stat-box"><div class="k">TM Verdict</div><div class="v" style="font-size:12px">${esc(p23Item.timemachine?.verdict || "--")}</div></div>
      </div>`
    : `<div class="muted">Not currently in today's US Intraday ORB watchlist.</div>`;

  const newsHtml = (comp?.news || []).length
    ? `<div class="panel"><div class="feed-list">
        ${comp.news.slice(0, 10).map((n) => `<div class="feed-item">
          <div class="feed-meta">
            <span>${esc((n.time || "").replace("T", " ").slice(0, 19))}</span>
            <span>·</span><span>${esc(n.source || "")}</span>
            ${(n.tags || []).map((t) => `<span class="badge b-blue">${esc(t)}</span>`).join("")}
            ${n.important ? `<span class="badge b-amber">! 8-K</span>` : ""}
          </div>
          <div class="feed-title"><a href="${esc(n.link)}" target="_blank" rel="noopener noreferrer">${esc(n.title)}</a></div>
        </div>`).join("")}
      </div></div>`
    : `<div class="muted">No news or 8-K items found in the last 7 days.</div>`;

  const secCcy = det?.currency || mt?.currency || "USD";
  const quartersHtml = det?.rows?.length
    ? `<div class="panel"><div class="table-wrap"><table>
        <thead><tr><th>Fiscal</th><th>Period End</th><th class="num">Revenue</th><th class="num">Rev YoY</th><th class="num">Net Inc</th><th class="num">EPS</th><th class="num">Net %</th></tr></thead>
        <tbody>${det.rows.slice(0, 6).map((qr) => `<tr>
          <td>${esc(qr.fiscal || "")}</td>
          <td>${esc(qr.end)}</td>
          <td class="num">${fmtCompact(qr.revenue, secCcy)}</td>
          <td class="num ${qr.revenue_yoy >= 0 ? "pos" : "neg"}">${fmtPct(qr.revenue_yoy)}</td>
          <td class="num">${fmtCompact(qr.net_income, secCcy)}</td>
          <td class="num">${fmtPrice(qr.eps_diluted, secCcy)}</td>
          <td class="num">${qr.net_margin != null ? qr.net_margin.toFixed(1) + "%" : "--"}</td>
        </tr>`).join("")}</tbody>
      </table></div></div>`
    : `<div class="muted">No SEC XBRL facts available for ${esc(sym)}.</div>`;

  document.getElementById("drawerBody").innerHTML = `
    <div class="drawer-head">
      <div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <span class="sym" style="font-size:20px">${esc(sym)}</span>
          <span class="badge b-blue">${esc(h.t212_ticker || "")}</span>
          ${comp ? `<span class="badge b-cat">${esc(comp.category)}</span>` : ""}
          ${comp?.exchange ? `<span class="badge b-cat">${esc(comp.exchange)} · ${esc(comp.currency || "--")}</span>` : ""}
        </div>
        <div style="font-size:16px;font-weight:600;margin-top:4px">${esc(comp?.yahoo_name || comp?.company || sym)}</div>
      </div>
      <div class="drawer-actions">
        ${p.entry != null && p.stop != null && p.target != null ? `<button type="button" class="paper-btn paper-btn-primary" data-stage-paper="${esc(it.symbol)}">Stage Paper Order →</button>` : ""}
        <button type="button" class="close-btn" id="backDrawer">← Back</button>
        <button type="button" class="close-btn" id="closeDrawer">Close ✕</button>
      </div>
    </div>

    <div class="section-title">Trading 212 Position (${esc(portfolioData?.source || "trading212")})</div>
    <div class="stat-grid">
      <div class="stat-box"><div class="k">Quantity</div><div class="v">${fmtQty(qty)}</div></div>
      <div class="stat-box"><div class="k">Avg Buy Price</div><div class="v">${fmtPrice(avg, comp?.currency || "USD")}</div></div>
      <div class="stat-box"><div class="k">T212 Current</div><div class="v">${fmtPrice(cur, comp?.currency || "USD")}</div></div>
      <div class="stat-box"><div class="k">Est. Value</div><div class="v">${fmtMoney(value)}</div></div>
      <div class="stat-box"><div class="k">Unrealized P&amp;L</div><div class="v ${pplCls}">${fmtMoneySigned(ppl)}</div></div>
      <div class="stat-box"><div class="k">Return vs Avg</div><div class="v ${pplCls}">${fmtPct(pplPct)}</div></div>
    </div>

    <div class="section-title">Multi-Source Quotes Comparison</div>
    <div class="stat-grid">
      <div class="stat-box"><div class="k">Yahoo Finance</div><div class="v">${q.price != null ? fmtPrice(q.price, comp?.currency || "USD") : "--"}</div><div class="sub-tag ${chgCls}">${fmtPct(q.change_pct)} · ${esc((q.as_of || "").slice(0, 16))}</div></div>
      <div class="stat-box"><div class="k">${esc(mdQ?.source || "Alpaca / Twelve Data")}</div><div class="v">${mdQ?.price != null ? fmtPrice(mdQ.price, comp?.currency || "USD") : "--"}</div><div class="sub-tag">${esc(mdQ?.time ? String(mdQ.time).slice(0, 19) : "not returned")}</div></div>
      <div class="stat-box"><div class="k">Scanner RSI-14</div><div class="v">${sc.rsi != null ? Number(sc.rsi).toFixed(1) : "--"}</div><div class="sub-tag">${renderSetupBadges(sc.setups)}</div></div>
      <div class="stat-box"><div class="k">${mt?.period_type === "annual" ? "SEC FY Revenue" : "SEC TTM Revenue"}</div><div class="v">${mt ? fmtCompact(mt.revenue_ttm, secCcy) : "--"}</div><div class="sub-tag">${mt ? `YoY ${fmtPct(mt.revenue_growth_yoy)}` : "n/a"}</div></div>
    </div>

    <div class="section-title">Active Alerts (alerts.json)</div>
    ${alertsHtml}

    <div class="section-title">Intraday ORB &amp; Odds (Time Machine)</div>
    ${p23Html}

    ${candleItem ? `<div class="section-title">Trigger Audit — Breakout Bar Anatomy (candle.py)</div>${renderCandleVisualCard(candleItem)}` : ""}

    <div class="section-title">News &amp; SEC 8-K Filings (7d)</div>
    ${newsHtml}

    <div class="section-title">SEC Quarterly Financials</div>
    ${quartersHtml}
  `;

  openDrawerWithHistory("portfolio:" + idx, fromHistory);
  bindDrawerHeaderActions();
}

async function loadCandleData() {
  try {
    const res = await fetch("./data/candle.json?t=" + Date.now(), { cache: "no-store" });
    candleData = res.ok ? await res.json() : null;
  } catch {
    candleData = null;
  }
}

function ratioClass(val, ok, warn = null) {
  if (val == null || Number.isNaN(val)) return "";
  if (ok) return "metric-ok";
  return warn ? "metric-warn" : "metric-fail";
}

function findCandleResult(sym) {
  if (!sym || !candleData?.results) return null;
  return candleData.results.find((r) => r.symbol === sym) || null;
}

function candleBadgeMeta(verdict) {
  if (verdict === "PASS") return { label: "PASS: STRONG BUYER CONTROL", cls: "b-green" };
  if (verdict === "WARN") return { label: "WARN: EXTENDED / OVERBOUGHT", cls: "b-amber" };
  return { label: "FAIL: SELLER REJECTION", cls: "b-red" };
}

function candleOrHigh(r) {
  if (r?.opening_range?.high != null) return Number(r.opening_range.high);
  const p23Item = (DATA?.phase23?.items || []).find((x) => x.symbol === r?.symbol);
  return p23Item?.opening_range?.high != null ? Number(p23Item.opening_range.high) : null;
}

function candleOrAvgVol(r) {
  if (r?.opening_range?.avg_volume != null) return Number(r.opening_range.avg_volume);
  const p23Item = (DATA?.phase23?.items || []).find((x) => x.symbol === r?.symbol);
  return p23Item?.opening_range?.avg_volume != null ? Number(p23Item.opening_range.avg_volume) : null;
}

function candleStickSVG(r, w = 420, h = 190) {
  const b = r?.bar;
  if (!b || b.h == null || b.l == null || b.o == null || b.c == null) {
    return `<div class="muted">No trigger bar OHLCV data available.</div>`;
  }
  const orHigh = candleOrHigh(r);
  const prices = [Number(b.l), Number(b.h), Number(b.o), Number(b.c)];
  if (orHigh != null && !Number.isNaN(orHigh)) prices.push(orHigh);
  let lo = Math.min(...prices);
  let hi = Math.max(...prices);
  const pad = (hi - lo) * 0.16 || Math.max(hi * 0.004, 0.05);
  lo -= pad;
  hi += pad;
  const span = hi - lo || 1;

  const padL = 62, padR = 94, padT = 18, padB = 22;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const yOf = (val) => padT + (1 - (val - lo) / span) * plotH;
  const cx = padL + plotW * 0.5;
  const bodyW = 48;
  const green = b.c > b.o;
  const bodyColor = green ? "#22c55e" : "#ef4444";
  const yH = yOf(b.h), yL = yOf(b.l);
  const yTop = yOf(Math.max(b.o, b.c));
  const yBot = yOf(Math.min(b.o, b.c));
  const bodyH = Math.max(3, yBot - yTop);

  const orLine = orHigh != null
    ? `<line x1="${padL}" y1="${yOf(orHigh).toFixed(1)}" x2="${w - padR}" y2="${yOf(orHigh).toFixed(1)}" stroke="#38bdf8" stroke-dasharray="5 4" stroke-width="1.4" />
       <text x="${w - padR + 6}" y="${(yOf(orHigh) + 4).toFixed(1)}" fill="#38bdf8" font-size="11" font-family="var(--mono)">ORH ${orHigh.toFixed(2)}</text>`
    : "";

  const yTicks = [hi, (hi + lo) / 2, lo]
    .map((v) => `<text x="${padL - 8}" y="${(yOf(v) + 4).toFixed(1)}" text-anchor="end" fill="#8b9bb4" font-size="11" font-family="var(--mono)">$${v.toFixed(2)}</text>`)
    .join("");

  return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" style="max-width:100%;height:auto;display:block">
    <rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="rgba(11,15,23,0.45)" stroke="#243047" />
    ${orLine}
    <line x1="${cx}" y1="${yH.toFixed(1)}" x2="${cx}" y2="${yL.toFixed(1)}" stroke="${bodyColor}" stroke-width="2.4" />
    <rect x="${(cx - bodyW / 2).toFixed(1)}" y="${yTop.toFixed(1)}" width="${bodyW}" height="${bodyH.toFixed(1)}" rx="3" fill="${bodyColor}" fill-opacity="0.88" stroke="${bodyColor}" />
    <text x="${cx + bodyW / 2 + 8}" y="${(yH + 4).toFixed(1)}" fill="#cbd5e1" font-size="10" font-family="var(--mono)">H $${Number(b.h).toFixed(2)}</text>
    <text x="${cx + bodyW / 2 + 8}" y="${(yL + 4).toFixed(1)}" fill="#cbd5e1" font-size="10" font-family="var(--mono)">L $${Number(b.l).toFixed(2)}</text>
    <text x="${(cx - bodyW / 2 - 8).toFixed(1)}" y="${(yOf(b.c) + 4).toFixed(1)}" text-anchor="end" fill="${bodyColor}" font-size="10" font-family="var(--mono)">C $${Number(b.c).toFixed(2)}</text>
    <text x="${(cx - bodyW / 2 - 8).toFixed(1)}" y="${(yOf(b.o) + 4).toFixed(1)}" text-anchor="end" fill="#94a3b8" font-size="10" font-family="var(--mono)">O $${Number(b.o).toFixed(2)}</text>
    ${yTicks}
    <text x="${cx}" y="${h - 5}" text-anchor="middle" fill="#8b9bb4" font-size="11" font-family="var(--mono)">${esc(b.start || "--")}–${esc(b.close_time || "--")} ET</text>
  </svg>`;
}

function candleVolumeSVG(r, w = 420, h = 80) {
  const b = r?.bar;
  const m = r?.metrics || {};
  const barVol = Number(b?.v ?? 0);
  const orAvg = candleOrAvgVol(r);
  const mult = m.vol_mult_or;
  const refAvg = orAvg || (mult && mult > 0 ? barVol / mult : null);
  const maxVol = Math.max(barVol, refAvg ? refAvg * 1.35 : 0, 1);

  const padL = 62, padR = 94, padT = 12, padB = 20;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const barW = Math.max(8, (barVol / maxVol) * plotW);
  const volColor = mult == null || mult >= 1.2 ? "#22c55e" : "#f59e0b";
  const cutX = refAvg ? padL + Math.min(1, (refAvg * 1.2) / maxVol) * plotW : null;
  const avgX = refAvg ? padL + Math.min(1, refAvg / maxVol) * plotW : null;

  return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" style="max-width:100%;height:auto;display:block">
    <rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="rgba(11,15,23,0.45)" stroke="#243047" />
    <text x="${padL - 8}" y="${padT + plotH / 2 + 4}" text-anchor="end" fill="#8b9bb4" font-size="11" font-family="var(--mono)">VOL</text>
    <rect x="${padL}" y="${padT + 10}" width="${barW.toFixed(1)}" height="${Math.max(10, plotH - 20)}" rx="3" fill="${volColor}" fill-opacity="0.8" />
    ${avgX != null ? `<line x1="${avgX.toFixed(1)}" y1="${padT}" x2="${avgX.toFixed(1)}" y2="${padT + plotH}" stroke="#64748b" stroke-dasharray="3 3" stroke-width="1.2" />` : ""}
    ${cutX != null ? `<line x1="${cutX.toFixed(1)}" y1="${padT}" x2="${cutX.toFixed(1)}" y2="${padT + plotH}" stroke="#38bdf8" stroke-dasharray="4 3" stroke-width="1.4" />
      <text x="${cutX.toFixed(1)}" y="${h - 4}" text-anchor="middle" fill="#38bdf8" font-size="10" font-family="var(--mono)">1.20x OR</text>` : ""}
    <text x="${w - padR + 6}" y="${padT + plotH / 2 + 4}" fill="${volColor}" font-size="11" font-family="var(--mono)">${fmtVol(barVol)}${mult != null ? ` (${mult}x)` : ""}</text>
  </svg>`;
}

function renderCandleRatioBars(r) {
  const m = r?.metrics || {};
  const specs = [
    {
      label: "Body-to-Range",
      cutoffLabel: ">= 0.50",
      val: m.body_ratio,
      max: 1.0,
      cutoff: 0.5,
      ok: m.body_ratio != null && m.body_ratio >= 0.5,
      warnOnly: false,
      fmt: (v) => v.toFixed(2),
    },
    {
      label: "Upper Wick",
      cutoffLabel: "<= 0.30",
      val: m.upper_wick_ratio,
      max: 1.0,
      cutoff: 0.3,
      ok: m.upper_wick_ratio != null && m.upper_wick_ratio <= 0.3,
      warnOnly: false,
      fmt: (v) => v.toFixed(2),
    },
    {
      label: "Close Position",
      cutoffLabel: ">= 0.70",
      val: m.close_pos,
      max: 1.0,
      cutoff: 0.7,
      ok: m.close_pos != null && m.close_pos >= 0.7,
      warnOnly: false,
      fmt: (v) => v.toFixed(2),
    },
    {
      label: "Range vs 14-bar ATR",
      cutoffLabel: "<= 2.50",
      val: m.range_atr,
      max: Math.max(3.5, (m.range_atr ?? 0) * 1.15),
      cutoff: 2.5,
      ok: m.range_atr != null && m.range_atr <= 2.5,
      warnOnly: true,
      fmt: (v) => v.toFixed(2),
    },
    {
      label: "Breakout Volume Multiple",
      cutoffLabel: ">= 1.20x OR avg",
      val: m.vol_mult_or,
      max: Math.max(2.5, (m.vol_mult_or ?? 0) * 1.15),
      cutoff: 1.2,
      ok: m.vol_mult_or == null || m.vol_mult_or >= 1.2,
      warnOnly: true,
      fmt: (v) => `${v.toFixed(2)}x`,
    },
  ];

  return `<div class="candle-ratio-list">
    ${specs.map((s) => {
      const hasVal = s.val != null && !Number.isNaN(s.val);
      const fillPct = hasVal ? Math.max(2, Math.min(100, (s.val / s.max) * 100)) : 0;
      const tickPct = Math.max(0, Math.min(100, (s.cutoff / s.max) * 100));
      const stateCls = !hasVal ? "" : s.ok ? "ok" : (s.warnOnly ? "warn" : "fail");
      const textCls = !hasVal ? "muted" : s.ok ? "metric-ok" : (s.warnOnly ? "metric-warn" : "metric-fail");
      return `<div class="candle-ratio-row">
        <div class="candle-ratio-head">
          <span><strong>${esc(s.label)}</strong> <span class="cutoff">(${esc(s.cutoffLabel)})</span></span>
          <span class="${textCls}" style="font-family:var(--mono)">${hasVal ? esc(s.fmt(s.val)) : "--"}</span>
        </div>
        <div class="candle-meter-track">
          <div class="candle-meter-fill ${stateCls}" style="width:${fillPct.toFixed(1)}%"></div>
          <div class="candle-meter-tick" style="left:${tickPct.toFixed(1)}%" title="Cutoff ${esc(s.cutoffLabel)}"></div>
        </div>
      </div>`;
    }).join("")}
  </div>`;
}

function renderCandleVisualCard(r, opts = {}) {
  if (!r) return "";
  const badge = candleBadgeMeta(r.verdict);
  const b = r.bar || {};
  const notes = [
    ...(r.reasons || []).map((x) => `<span class="metric-fail">FAIL: ${esc(x)}</span>`),
    ...(r.warnings || []).map((x) => `<span class="metric-warn">WARN: ${esc(x)}</span>`),
  ];
  return `<div class="candle-visual-card">
    <div class="candle-visual-head">
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
        <span class="sym" style="font-size:15px">${esc(r.symbol)}</span>
        <span class="badge ${badge.cls}">${esc(badge.label)}</span>
        <span class="sub-tag">${esc(r.date || "--")} · ${esc(b.close_time || b.start || "--")} ET</span>
      </div>
      ${opts.showInspectBtn ? `<button type="button" class="tab-btn" data-candle-inspect="${esc(r.symbol)}">Open Detail Drawer ↗</button>` : ""}
    </div>
    <div class="candle-visual-grid">
      <div class="candle-chart-box">
        ${candleStickSVG(r)}
        ${candleVolumeSVG(r)}
      </div>
      ${renderCandleRatioBars(r)}
    </div>
    <div class="candle-notes-list">
      ${notes.length ? notes.join("") : `<span class="metric-ok">All 5 buyer-control ratios clean — ready for exit.py / size.py</span>`}
    </div>
  </div>`;
}

function openCompanyDrawer(sym) {
  if (DATA?.phase23?.items?.some((x) => x.symbol === sym)) {
    openPhase23Drawer(sym);
    return;
  }
  if (!DATA || !DATA.companies) return;
  const idx = DATA.companies.findIndex((c) => c.symbol === sym);
  if (idx >= 0) openDrawer(idx);
}

function renderCandleTab(container) {
  const rows = candleData?.results || [];
  if (!rows.length) {
    container.innerHTML = `
      <section class="card">
        <h2>Trigger Audit (Breakout Bar Anatomy)</h2>
        <p class="muted">No trigger-bar audits yet. Fired US <strong>Intraday ORB</strong> setups are graded automatically every ~10 minutes during 09:50–15:30 ET (12:30 ET on early closes).</p>
      </section>`;
    return;
  }

  const passCnt = rows.filter(r => r.verdict === "PASS").length;
  const warnCnt = rows.filter(r => r.verdict === "WARN").length;
  const failCnt = rows.filter(r => r.verdict === "FAIL").length;

  const filtered = rows.filter(r => {
    const m = r.metrics || {};
    if (candleFilter === "PASS") return r.verdict === "PASS";
    if (candleFilter === "WARN") return r.verdict === "WARN";
    if (candleFilter === "FAIL") return r.verdict === "FAIL";
    if (candleFilter === "EXTENDED") return (m.range_atr ?? 0) > 2.5;
    if (candleFilter === "LIGHT_VOL") return m.vol_mult_or != null && m.vol_mult_or < 1.2;
    return true;
  });

  const selectedRow = filtered.find((r) => r.symbol === CANDLE_SELECTED) || filtered[0] || null;
  if (selectedRow) CANDLE_SELECTED = selectedRow.symbol;

  const candleFilterOpts = [
    ["ALL", `All (${rows.length})`],
    ["PASS", `PASS (${passCnt})`],
    ["WARN", `WARN (${warnCnt})`],
    ["FAIL", `FAIL (${failCnt})`],
    ["EXTENDED", "Extended Range (>2.5 ATR)"],
    ["LIGHT_VOL", "Light Vol (<1.2x OR)"],
  ].map(([k, label]) =>
    `<option value="${k}" ${candleFilter === k ? "selected" : ""}>${esc(label)}</option>`
  ).join("");

  const bodyRows = filtered.map(r => {
    const m = r.metrics || {};
    const b = r.bar || {};
    const cls = r.verdict === "PASS" ? "b-green" : r.verdict === "WARN" ? "b-amber" : "b-red";
    const selCls = selectedRow && selectedRow.symbol === r.symbol ? " candle-row-selected" : "";
    const notes = [
      ...(r.reasons || []).map(x => `<span class="metric-fail">FAIL: ${esc(x)}</span>`),
      ...(r.warnings || []).map(x => `<span class="metric-warn">WARN: ${esc(x)}</span>`),
    ].join("<br>") || `<span class="muted">Clean buyer control</span>`;

    return `
      <tr class="clickable-row${selCls}" data-symbol="${esc(r.symbol)}">
        <td><strong>${esc(r.symbol)}</strong></td>
        <td>${esc(r.date || "--")} · ${esc(b.close_time || b.start || "--")}</td>
        <td><span class="badge ${cls}">${esc(r.verdict)}</span></td>
        <td class="${ratioClass(m.body_ratio, m.body_ratio >= 0.5)}">${m.body_ratio ?? "--"}</td>
        <td class="${ratioClass(m.upper_wick_ratio, m.upper_wick_ratio <= 0.3)}">${m.upper_wick_ratio ?? "--"}</td>
        <td class="${ratioClass(m.close_pos, m.close_pos >= 0.7)}">${m.close_pos ?? "--"}</td>
        <td class="${ratioClass(m.range_atr, m.range_atr <= 2.5, true)}">${m.range_atr ?? "--"}</td>
        <td class="${ratioClass(m.vol_mult_or, m.vol_mult_or == null || m.vol_mult_or >= 1.2, true)}">${m.vol_mult_or != null ? esc(m.vol_mult_or + "x") : "--"}</td>
        <td>${notes}</td>
      </tr>`;
  }).join("");

  container.innerHTML = `
    <div class="candle-kpis">
      <div class="candle-kpi"><div class="label">Audited</div><div class="val">${rows.length}</div></div>
      <div class="candle-kpi"><div class="label">PASS</div><div class="val metric-ok">${passCnt}</div></div>
      <div class="candle-kpi"><div class="label">WARN</div><div class="val metric-warn">${warnCnt}</div></div>
      <div class="candle-kpi"><div class="label">FAIL</div><div class="val metric-fail">${failCnt}</div></div>
    </div>
    <div class="toolbar">
      <label class="filter-group">
        <span class="filter-label">Verdict Filter</span>
        <select class="select-input" id="candleFilterSelect">${candleFilterOpts}</select>
      </label>
      <span class="count-pill">${filtered.length} / ${rows.length}</span>
    </div>
    ${selectedRow ? renderCandleVisualCard(selectedRow, { showInspectBtn: true }) : ""}
    <div class="panel">
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Symbol</th>
              <th>Date / Bar Close</th>
              <th>Verdict</th>
              <th>Body (≥0.50)</th>
              <th>Upper Wick (≤0.30)</th>
              <th>Close Pos (≥0.70)</th>
              <th>Range/ATR (≤2.50)</th>
              <th>Vol vs OR (≥1.20x)</th>
              <th>Reasons / Warnings</th>
            </tr>
          </thead>
          <tbody>${bodyRows || `<tr><td colspan="9" class="muted" style="text-align:center;padding:24px;">No candle audits match filter.</td></tr>`}</tbody>
        </table>
      </div>
    </div>
    <p class="muted" style="margin-top:8px;">Source: <code>data/candle.json</code> · Updated: ${esc(candleData.created_at || "--")}</p>
  `;

  const cFilterEl = container.querySelector("#candleFilterSelect");
  if (cFilterEl) {
    cFilterEl.addEventListener("change", (e) => {
      candleFilter = e.target.value;
      renderCandleTab(container);
    });
  }

  container.querySelectorAll("[data-candle-inspect]").forEach(btn => {
    btn.addEventListener("click", () => openCompanyDrawer(btn.dataset.candleInspect));
  });

  container.querySelectorAll("tr[data-symbol]").forEach(tr => {
    tr.addEventListener("click", () => {
      CANDLE_SELECTED = tr.dataset.symbol;
      renderCandleTab(container);
      if (typeof openCompanyDrawer === "function") openCompanyDrawer(tr.dataset.symbol);
    });
  });
}

const SETUP_LABELS = {
  breakout_20d: { label: "20D Breakout", cls: "b-green" },
  bull_flag: { label: "Bull Flag", cls: "b-purple" },
  reclaim_ma20: { label: "Reclaim MA20", cls: "b-blue" },
  oversold: { label: "Oversold", cls: "b-red" },
  oversold_bounce: { label: "Oversold Bounce", cls: "b-amber" },
};

function esc(s) {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function fmtPrice(val, currency = "USD") {
  if (val == null || Number.isNaN(val)) return "--";
  const symMap = { USD: "$", EUR: "€", GBP: "£", JPY: "¥", CHF: "CHF ", GBp: "GBp ", CNY: "CN¥", TWD: "NT$" };
  const prefix = symMap[currency] || (currency ? currency + " " : "$");
  const decimals = Math.abs(val) < 2 ? 4 : 2;
  return `${prefix}${Number(val).toLocaleString(undefined, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}`;
}

function fmtCompact(val, currency = "USD") {
  if (val == null || Number.isNaN(val)) return "--";
  const symMap = { USD: "$", EUR: "€", GBP: "£", JPY: "¥", CHF: "CHF ", CNY: "CN¥", TWD: "NT$" };
  const prefix = symMap[currency] || (currency ? currency + " " : "$");
  const abs = Math.abs(val);
  if (abs >= 1e12) return prefix + (val / 1e12).toFixed(2) + "T";
  if (abs >= 1e9) return prefix + (val / 1e9).toFixed(2) + "B";
  if (abs >= 1e6) return prefix + (val / 1e6).toFixed(1) + "M";
  return prefix + Number(val).toLocaleString();
}

function fmtPct(val, plus = true) {
  if (val == null || Number.isNaN(val)) return "--";
  const sign = plus && val > 0 ? "+" : "";
  return `${sign}${Number(val).toFixed(2)}%`;
}

function fmtVol(v) {
  if (v == null || Number.isNaN(v)) return "--";
  if (v >= 1e6) return (v / 1e6).toFixed(2) + "M";
  if (v >= 1e3) return (v / 1e3).toFixed(1) + "K";
  return String(v);
}

function sparkSVG(points, w = 96, h = 28) {
  if (!points || points.length < 2) return `<span class="muted">--</span>`;
  const vals = points.map((p) => p.close);
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const span = max - min || 1;
  const coords = vals
    .map((v, i) => {
      const x = ((i / (vals.length - 1)) * (w - 4) + 2).toFixed(1);
      const y = (h - 3 - ((v - min) / span) * (h - 6)).toFixed(1);
      return `${x},${y}`;
    })
    .join(" ");
  const up = vals[vals.length - 1] >= vals[0];
  const stroke = up ? "#22c55e" : "#ef4444";
  return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" style="display:block">
    <polyline fill="none" stroke="${stroke}" stroke-width="1.6" points="${coords}" />
  </svg>`;
}

function renderPulseStrip() {
  const el = document.getElementById("pulseStrip");
  if (!el || !DATA?.companies?.length) return;
  const companies = DATA.companies;
  const pills = [];

  // Top gainer & top loser (live actionable company moves)
  const withChg = companies.filter((r) => r.quote?.change_pct != null && !Number.isNaN(Number(r.quote.change_pct)));
  if (withChg.length) {
    const sorted = [...withChg].sort((a, b) => Number(b.quote.change_pct) - Number(a.quote.change_pct));
    const top = sorted[0];
    const bot = sorted[sorted.length - 1];
    if (top && Number(top.quote.change_pct) > 0) {
      pills.push({
        cls: "p-up",
        tag: "Top ↑",
        sym: top.symbol,
        text: `${top.symbol} ${fmtPct(top.quote.change_pct)}`,
        title: `${top.company} — click for details`,
      });
    }
    if (bot && Number(bot.quote.change_pct) < 0) {
      pills.push({
        cls: "p-dn",
        tag: "Drop ↓",
        sym: bot.symbol,
        text: `${bot.symbol} ${fmtPct(bot.quote.change_pct)}`,
        title: `${bot.company} — click for details`,
      });
    }
  }

  // Triggered Intraday ORB names (prioritize highest Avg R)
  const triggered = (DATA.phase23?.items || [])
    .filter((it) => it.entry_status === "triggered")
    .sort((a, b) => (b.timemachine?.mc?.avg_R ?? -9) - (a.timemachine?.mc?.avg_R ?? -9));
  for (const it of triggered.slice(0, 2)) {
    const avgR = it.timemachine?.mc?.avg_R;
    const rTxt = avgR != null ? ` ${avgR >= 0 ? "+" : ""}${Number(avgR).toFixed(2)}R` : "";
    pills.push({
      cls: "p-orb",
      tag: "ORB",
      sym: it.symbol,
      text: `${it.symbol}${rTxt}`,
      title: `${it.company || it.symbol} — Intraday ORB triggered`,
    });
  }

  // Important SEC 8-K alerts
  const imp8k = companies.filter((r) => (r.news || []).some((n) => n.important));
  for (const r of imp8k.slice(0, 2)) {
    pills.push({
      cls: "p-warn",
      tag: "! 8-K",
      sym: r.symbol,
      text: r.symbol,
      title: `${r.company} — important SEC 8-K filing in last 7d`,
    });
  }

  // Most oversold company (RSI < 35)
  const oversold = companies
    .filter((r) => r.scanner?.rsi != null && r.scanner.rsi < 35)
    .sort((a, b) => a.scanner.rsi - b.scanner.rsi)[0];
  if (oversold) {
    pills.push({
      cls: "p-rsi",
      tag: "RSI",
      sym: oversold.symbol,
      text: `${oversold.symbol} ${Number(oversold.scanner.rsi).toFixed(1)}`,
      title: `${oversold.company} — oversold RSI-14`,
    });
  }

  el.innerHTML = pills
    .map(
      (p) => `<button type="button" class="pulse-pill ${p.cls}" data-pulse-sym="${esc(p.sym)}" title="${esc(p.title)}">
        <span class="pulse-tag">${esc(p.tag)}</span>
        <span>${esc(p.text)}</span>
      </button>`
    )
    .join("");

  el.querySelectorAll("[data-pulse-sym]").forEach((btn) => {
    btn.onclick = () => openCompanyDrawer(btn.dataset.pulseSym);
  });
}

function filterCompanies() {
  const q = SEARCH_Q.trim().toLowerCase();
  let list = DATA.companies.filter((r) => {
    if (ACTIVE_CAT !== "ALL" && r.category !== ACTIVE_CAT) return false;
    if (FILTER_CHIP === "hits" && !(r.scanner?.setups?.length)) return false;
    if (FILTER_CHIP === "moving" && !r.quote?.moving) return false;
    if (FILTER_CHIP === "oversold" && !(r.scanner?.rsi != null && r.scanner.rsi < 30)) return false;
    if (FILTER_CHIP === "breakout" && !(r.scanner?.setups || []).includes("breakout_20d")) return false;
    if (FILTER_CHIP === "sec" && !r.analyst?.summary) return false;
    if (FILTER_CHIP === "news" && !(r.news && r.news.length)) return false;
    if (q) {
      const hay = [
        r.company,
        r.symbol,
        r.input_ticker,
        r.yahoo_name,
        r.category,
        ...(r.news || []).map((n) => n.title),
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (SORT_KEY !== "default") {
    const dir = SORT_DIR === "asc" ? 1 : -1;
    list = [...list].sort((a, b) => {
      const getVal = (r) => {
        if (SORT_KEY === "symbol") return r.symbol || "";
        if (SORT_KEY === "price") return r.quote?.price ?? -Infinity;
        if (SORT_KEY === "change") return r.quote?.change_pct ?? -Infinity;
        if (SORT_KEY === "rsi") return r.scanner?.rsi ?? -Infinity;
        if (SORT_KEY === "rev") return r.analyst?.summary?.revenue_ttm ?? -Infinity;
        if (SORT_KEY === "rev_yoy") return r.analyst?.summary?.revenue_growth_yoy ?? -Infinity;
        if (SORT_KEY === "margin") return r.analyst?.summary?.net_margin ?? -Infinity;
        if (SORT_KEY === "news") return (r.news || []).length;
        return 0;
      };
      const va = getVal(a);
      const vb = getVal(b);
      if (typeof va === "string") return va.localeCompare(vb) * dir;
      return (va - vb) * dir;
    });
  }
  return list;
}

function renderSetupBadges(setups) {
  if (!setups || !setups.length) return `<span class="muted">--</span>`;
  return setups
    .map((s) => {
      const info = SETUP_LABELS[s] || { label: s, cls: "b-cat" };
      return `<span class="badge ${info.cls}">${esc(info.label)}</span>`;
    })
    .join("");
}

function renderOverview() {
  const cats = ["ALL", ...DATA.categories];
  const catOptions = cats
    .map((cat) => {
      const rows = cat === "ALL" ? DATA.companies : DATA.companies.filter((r) => r.category === cat);
      const chgs = rows.map((r) => r.quote?.change_pct).filter((x) => x != null);
      const avg = chgs.length ? chgs.reduce((a, b) => a + b, 0) / chgs.length : null;
      const hits = rows.filter((r) => r.scanner?.setups?.length).length;
      const name = cat === "ALL" ? "All Sectors" : cat;
      const avgTxt = avg != null ? ` · ${fmtPct(avg)}` : "";
      return `<option value="${esc(cat)}" ${ACTIVE_CAT === cat ? "selected" : ""}>${esc(name)} (${rows.length} cos · ${hits} setups${avgTxt})</option>`;
    })
    .join("");

  const chipOptions = [
    ["all", "All Companies"],
    ["hits", "Scanner Hits"],
    ["breakout", "20D Breakout"],
    ["oversold", "RSI < 30"],
    ["moving", "Moving >= 3%"],
    ["sec", "Has SEC Metrics"],
    ["news", "Has News"],
  ]
    .map(
      ([k, label]) =>
        `<option value="${k}" ${FILTER_CHIP === k ? "selected" : ""}>${esc(label)}</option>`
    )
    .join("");

  const rows = filterCompanies();
  const tableRows = rows
    .map((r, idx) => {
      const q = r.quote || {};
      const sc = r.scanner || {};
      const mt = r.analyst?.summary;
      const chgCls = q.change_pct == null ? "muted" : q.change_pct >= 0 ? "pos" : "neg";
      const rsiCls = sc.rsi == null ? "muted" : sc.rsi < 30 ? "neg" : sc.rsi > 70 ? "pos" : "";
      const tickerNote =
        r.input_ticker !== r.symbol ? `<span class="sub-tag">input: ${esc(r.input_ticker)}</span>` : "";
      const hasImportant8k = (r.news || []).some((n) => n.important);
      const newsBadge =
        r.news && r.news.length
          ? `<span class="badge b-blue">${r.news.length}</span>` +
            (hasImportant8k ? `<span class="badge b-amber">! 8-K</span>` : "")
          : `<span class="muted">0</span>`;

      return `<tr class="clickable" data-idx="${DATA.companies.indexOf(r)}">
        <td>
          <div class="ticker-cell">
            <span><span class="sym">${esc(r.symbol)}</span> <span class="sub-tag">${esc(r.exchange || "")}</span></span>
            <span class="comp-name" title="${esc(r.yahoo_name || r.company)}">${esc(r.company)}</span>
            ${tickerNote}
          </div>
        </td>
        <td><span class="badge b-cat">${esc(r.category)}</span></td>
        <td class="num">${fmtPrice(q.price, r.currency)}</td>
        <td class="num ${chgCls}">${fmtPct(q.change_pct)} ${q.moving ? '<span class="badge b-amber">MOVING</span>' : ""}</td>
        <td>${sparkSVG(sc.sparkline)}</td>
        <td class="num ${rsiCls}">${sc.rsi != null ? sc.rsi.toFixed(1) : "--"}</td>
        <td>${renderSetupBadges(sc.setups)}</td>
        <td class="num">${mt ? fmtCompact(mt.revenue_ttm, mt.currency || "USD") : "--"}${mt?.period_type === "annual" ? ' <span class="sub-tag">FY</span>' : ""}</td>
        <td class="num ${mt?.revenue_growth_yoy >= 0 ? "pos" : "neg"}">${mt?.revenue_growth_yoy != null ? fmtPct(mt.revenue_growth_yoy) : "--"}</td>
        <td class="num">${mt?.net_margin != null ? mt.net_margin.toFixed(1) + "%" : "--"}</td>
        <td class="num">${newsBadge}</td>
      </tr>`;
    })
    .join("");

  const sortVal = SORT_KEY === "default" ? "default" : `${SORT_KEY}:${SORT_DIR}`;
  const sortOptions = [
    ["default", "Default Order"],
    ["symbol:asc", "Ticker (A–Z)"],
    ["change:desc", "1D Change (High → Low)"],
    ["change:asc", "1D Change (Low → High)"],
    ["price:desc", "Price (High → Low)"],
    ["rsi:asc", "RSI-14 (Lowest First)"],
    ["rsi:desc", "RSI-14 (Highest First)"],
    ["rev:desc", "TTM Revenue (High → Low)"],
    ["rev_yoy:desc", "Rev YoY (High → Low)"],
    ["margin:desc", "Net Margin (High → Low)"],
    ["news:desc", "Most News / 8-Ks"],
  ]
    .map(([v, label]) => `<option value="${v}" ${sortVal === v ? "selected" : ""}>${esc(label)}</option>`)
    .join("");
  const hasFilters = ACTIVE_CAT !== "ALL" || FILTER_CHIP !== "all" || SEARCH_Q.trim() || SORT_KEY !== "default";

  return `
    <div class="toolbar">
      <input class="search-input" id="searchInput" type="search" placeholder="Search company, ticker, or headline..." value="${esc(SEARCH_Q)}" />
      <label class="filter-group">
        <span class="filter-label">Sector</span>
        <select class="select-input" id="catSelect">${catOptions}</select>
      </label>
      <label class="filter-group">
        <span class="filter-label">Filter</span>
        <select class="select-input" id="chipSelect">${chipOptions}</select>
      </label>
      <label class="filter-group">
        <span class="filter-label">Sort</span>
        <select class="select-input" id="sortSelect">${sortOptions}</select>
      </label>
      ${hasFilters ? `<button type="button" class="reset-btn" id="overviewResetBtn">Reset</button>` : ""}
      <span class="count-pill">${rows.length} / ${DATA.companies.length}</span>
    </div>
    <div class="panel">
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th data-sort="symbol">Company / Ticker</th>
              <th>Category</th>
              <th class="num" data-sort="price">Price</th>
              <th class="num" data-sort="change">1D Change</th>
              <th>30D Trend</th>
              <th class="num" data-sort="rsi">RSI-14</th>
              <th>EOD Setups</th>
              <th class="num" data-sort="rev">TTM Rev</th>
              <th class="num" data-sort="rev_yoy">Rev YoY</th>
              <th class="num" data-sort="margin">Net Margin</th>
              <th class="num" data-sort="news">News / 8-K</th>
            </tr>
          </thead>
          <tbody>${tableRows || `<tr><td colspan="11" class="muted" style="text-align:center;padding:24px;">No matching companies.</td></tr>`}</tbody>
        </table>
      </div>
    </div>
  `;
}

function renderScanner() {
  const allHits = DATA.companies.filter((r) => r.scanner?.setups?.length);
  const hits = allHits.filter((r) => SCANNER_SETUP === "all" || (r.scanner?.setups || []).includes(SCANNER_SETUP));
  const oversold = [...DATA.companies]
    .filter((r) => r.scanner?.rsi != null)
    .sort((a, b) => a.scanner.rsi - b.scanner.rsi)
    .slice(0, 12);
  const momentum = [...DATA.companies]
    .filter((r) => r.scanner?.run_pct != null)
    .sort((a, b) => b.scanner.run_pct - a.scanner.run_pct)
    .slice(0, 12);

  const viewOptions = [
    ["all", "All Setups & Rankings"],
    ["hits", `Setup Hits Only (${hits.length})`],
    ["rsi", "Lowest RSI-14"],
    ["momentum", "Strongest 10D Run"],
  ]
    .map(([k, lbl]) => `<option value="${k}" ${SCANNER_VIEW === k ? "selected" : ""}>${esc(lbl)}</option>`)
    .join("");

  const setupOptions = [
    ["all", `All Setups (${allHits.length})`],
    ...Object.entries(SETUP_LABELS).map(([k, info]) => {
      const cnt = allHits.filter((r) => (r.scanner?.setups || []).includes(k)).length;
      return [k, `${info.label} (${cnt})`];
    }),
  ]
    .map(([k, lbl]) => `<option value="${k}" ${SCANNER_SETUP === k ? "selected" : ""}>${esc(lbl)}</option>`)
    .join("");

  const hitRows = hits
    .map(
      (r) => `<tr class="clickable" data-idx="${DATA.companies.indexOf(r)}">
        <td><span class="sym">${esc(r.symbol)}</span> <span class="muted">${esc(r.company)}</span></td>
        <td><span class="badge b-cat">${esc(r.category)}</span></td>
        <td class="num">${fmtPrice(r.quote?.price, r.currency)}</td>
        <td class="num">${r.scanner.rsi?.toFixed(1) ?? "--"}</td>
        <td class="num">${fmtPrice(r.scanner.ma20, r.currency)}</td>
        <td class="num">${fmtPrice(r.scanner.high20, r.currency)}</td>
        <td class="num">${fmtVol(r.quote?.volume)}</td>
        <td>${renderSetupBadges(r.scanner.setups)}</td>
      </tr>`
    )
    .join("");

  const miniRow = (r, extra) => `<tr class="clickable" data-idx="${DATA.companies.indexOf(r)}">
    <td><span class="sym">${esc(r.symbol)}</span> <span class="muted">${esc(r.company)}</span></td>
    <td class="num">${fmtPrice(r.quote?.price, r.currency)}</td>
    <td class="num">${extra}</td>
  </tr>`;

  const showHits = SCANNER_VIEW === "all" || SCANNER_VIEW === "hits";
  const showRsi = SCANNER_VIEW === "all" || SCANNER_VIEW === "rsi";
  const showMom = SCANNER_VIEW === "all" || SCANNER_VIEW === "momentum";

  return `
    <div class="toolbar">
      <label class="filter-group">
        <span class="filter-label">View</span>
        <select class="select-input" id="scannerViewSelect">${viewOptions}</select>
      </label>
      ${showHits ? `<label class="filter-group">
        <span class="filter-label">Setup</span>
        <select class="select-input" id="scannerSetupSelect">${setupOptions}</select>
      </label>` : ""}
      <span class="count-pill">${hits.length} / ${allHits.length} hits</span>
    </div>
    ${showHits ? `<div class="panel" style="margin-bottom:16px">
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>EOD Screener Hits (${hits.length})</th>
              <th>Category</th>
              <th class="num">Price</th>
              <th class="num">RSI-14</th>
              <th class="num">MA-20</th>
              <th class="num">20D High</th>
              <th class="num">Volume</th>
              <th>Matched Rules</th>
            </tr>
          </thead>
          <tbody>${hitRows || `<tr><td colspan="8" class="muted" style="padding:20px;text-align:center;">No setup hits match this filter.</td></tr>`}</tbody>
        </table>
      </div>
    </div>` : ""}
    ${showRsi || showMom ? `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:14px">
      ${showRsi ? `<div class="panel">
        <table>
          <thead><tr><th>Lowest RSI-14</th><th class="num">Price</th><th class="num">RSI-14</th></tr></thead>
          <tbody>${oversold.map((r) => miniRow(r, r.scanner.rsi.toFixed(1))).join("")}</tbody>
        </table>
      </div>` : ""}
      ${showMom ? `<div class="panel">
        <table>
          <thead><tr><th>Strongest 10D Run</th><th class="num">Price</th><th class="num">10D Run %</th></tr></thead>
          <tbody>${momentum.map((r) => miniRow(r, fmtPct(r.scanner.run_pct))).join("")}</tbody>
        </table>
      </div>` : ""}
    </div>` : ""}
  `;
}

function renderNews() {
  const allItems = [];
  const seenIds = new Set();
  for (const r of DATA.companies) {
    for (const it of r.news || []) {
      const id = (it.id || it.title) + ":" + r.symbol;
      if (seenIds.has(id)) continue;
      seenIds.add(id);
      allItems.push({ ...it, _company: r.company, _symbol: r.symbol, _cat: r.category, _idx: DATA.companies.indexOf(r) });
    }
  }
  allItems.sort((a, b) => (b.time || "").localeCompare(a.time || ""));

  const tags = ["all", "8-K", "earnings", "deal", "analyst", "legal", "regulatory", "macro", "people", "risk"];
  const nq = NEWS_SEARCH.trim().toLowerCase();
  const filtered = allItems.filter((it) => {
    if (NEWS_TAG === "8-K" && !(it.kind === "filing" || it.important)) return false;
    else if (NEWS_TAG !== "all" && NEWS_TAG !== "8-K" && !(it.tags || []).includes(NEWS_TAG)) return false;
    if (nq) {
      const hay = `${it._symbol} ${it._company} ${it.title || ""} ${it.source || ""}`.toLowerCase();
      if (!hay.includes(nq)) return false;
    }
    return true;
  });

  const tagOptions = tags
    .map(
      (t) => `<option value="${t}" ${NEWS_TAG === t ? "selected" : ""}>${esc(t === "all" ? "All Tags" : t)}</option>`
    )
    .join("");

  const rows = filtered
    .slice(0, 200)
    .map((it) => {
      const badges = (it.tags || []).map((tg) => `<span class="badge b-blue">${esc(tg)}</span>`).join("");
      const imp = it.important ? `<span class="badge b-amber">! IMPORTANT 8-K</span>` : "";
      const kind = it.kind === "filing" ? `<span class="badge b-purple">${esc(it.source || "SEC")}</span>` : `<span>${esc(it.source || "")}</span>`;
      const ts = it.time ? it.time.replace("T", " ").slice(0, 19) : "--";
      return `<div class="feed-item">
        <div class="feed-meta">
          <span class="sym" style="cursor:pointer" data-open-idx="${it._idx}">${esc(it._symbol)}</span>
          <span>${esc(it._company)}</span>
          <span>·</span>
          <span>${esc(ts)}</span>
          <span>·</span>
          ${kind}
          ${imp}
          ${badges}
        </div>
        <div class="feed-title"><a href="${esc(it.link)}" target="_blank" rel="noopener noreferrer">${esc(it.title)}</a></div>
      </div>`;
    })
    .join("");

  return `
    <div class="toolbar">
      <input class="search-input" id="newsSearchInput" type="search" placeholder="Search ticker, company, or headline..." value="${esc(NEWS_SEARCH)}" />
      <label class="filter-group">
        <span class="filter-label">Tag</span>
        <select class="select-input" id="newsTagSelect">${tagOptions}</select>
      </label>
      ${NEWS_TAG !== "all" || nq ? `<button type="button" class="reset-btn" id="newsResetBtn">Reset</button>` : ""}
      <span class="count-pill">Showing ${Math.min(filtered.length, 200)} / ${filtered.length}</span>
    </div>
    <div class="panel">
      <div class="feed-list">${rows || `<div class="feed-item muted">No news items matching filter.</div>`}</div>
    </div>
  `;
}

function renderAnalyst() {
  const allRows = DATA.companies
    .filter((r) => r.analyst?.summary)
    .sort((a, b) => (b.analyst.summary.revenue_ttm || 0) - (a.analyst.summary.revenue_ttm || 0));
  const aq = ANALYST_SEARCH.trim().toLowerCase();
  const rows = allRows.filter((r) => {
    if (ANALYST_CAT !== "ALL" && r.category !== ANALYST_CAT) return false;
    if (aq) {
      const hay = `${r.symbol} ${r.company} ${r.analyst?.summary?.name || ""} ${r.category}`.toLowerCase();
      if (!hay.includes(aq)) return false;
    }
    return true;
  });
  const catOptions = ["ALL", ...DATA.categories]
    .map((cat) => `<option value="${esc(cat)}" ${ANALYST_CAT === cat ? "selected" : ""}>${esc(cat === "ALL" ? "All Sectors" : cat)}</option>`)
    .join("");

  const trs = rows
    .map((r) => {
      const m = r.analyst.summary;
      const ccy = m.currency || "USD";
      return `<tr class="clickable" data-idx="${DATA.companies.indexOf(r)}">
        <td><span class="sym">${esc(r.symbol)}</span> <span class="muted">${esc(m.name || r.company)}</span>${m.period_type === "annual" ? ' <span class="badge b-cat">20-F FY</span>' : ""}</td>
        <td><span class="badge b-cat">${esc(r.category)}</span></td>
        <td class="num">${esc(m.period_end || "--")}</td>
        <td class="num">${fmtCompact(m.revenue_ttm, ccy)}</td>
        <td class="num ${m.revenue_growth_yoy >= 0 ? "pos" : "neg"}">${fmtPct(m.revenue_growth_yoy)}</td>
        <td class="num">${fmtCompact(m.net_income_ttm, ccy)}</td>
        <td class="num">${fmtPrice(m.eps_ttm, ccy)}</td>
        <td class="num">${m.gross_margin != null ? m.gross_margin.toFixed(1) + "%" : "--"}</td>
        <td class="num">${m.operating_margin != null ? m.operating_margin.toFixed(1) + "%" : "--"}</td>
        <td class="num">${m.net_margin != null ? m.net_margin.toFixed(1) + "%" : "--"}</td>
      </tr>`;
    })
    .join("");

  return `
    <div class="toolbar">
      <input class="search-input" id="analystSearchInput" type="search" placeholder="Search company or ticker..." value="${esc(ANALYST_SEARCH)}" />
      <label class="filter-group">
        <span class="filter-label">Sector</span>
        <select class="select-input" id="analystCatSelect">${catOptions}</select>
      </label>
      ${ANALYST_CAT !== "ALL" || aq ? `<button type="button" class="reset-btn" id="analystResetBtn">Reset</button>` : ""}
      <span class="count-pill">${rows.length} / ${allRows.length}</span>
    </div>
    <div class="panel">
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Company (SEC EDGAR XBRL Filers: ${rows.length})</th>
              <th>Category</th>
              <th class="num">Period End</th>
              <th class="num">TTM Revenue</th>
              <th class="num">Rev YoY</th>
              <th class="num">TTM Net Inc</th>
              <th class="num">TTM EPS</th>
              <th class="num">Gross %</th>
              <th class="num">Op %</th>
              <th class="num">Net %</th>
            </tr>
          </thead>
          <tbody>${trs || `<tr><td colspan="10" class="muted" style="padding:20px;text-align:center;">No SEC metrics match this filter.</td></tr>`}</tbody>
        </table>
      </div>
    </div>
  `;
}

function renderPelosi() {
  const ptr = DATA.congress_ptrs || {};
  const pq = PELOSI_SEARCH.trim().toLowerCase();
  const filterPtr = (list) => !pq ? list : list.filter((f) => `${f.name || ""} ${f.first || ""} ${f.last || ""} ${f.district || ""} ${f.doc_id || ""}`.toLowerCase().includes(pq));
  const pelosi = filterPtr(ptr.pelosi_2026 || []);
  const recent = filterPtr(ptr.recent_house_ptrs_45d || []);

  const viewOptions = [
    ["all", "All PTRs"],
    ["pelosi", `Pelosi 2026 (${(ptr.pelosi_2026 || []).length})`],
    ["house", `All House 45d (${(ptr.recent_house_ptrs_45d || []).length})`],
  ]
    .map(([k, lbl]) => `<option value="${k}" ${PELOSI_VIEW === k ? "selected" : ""}>${esc(lbl)}</option>`)
    .join("");

  const renderRows = (list) =>
    list
      .map(
        (f) => `<tr>
          <td class="num">${esc(f.filed)}</td>
          <td><strong>${esc(f.name || `${f.first} ${f.last}`)}</strong></td>
          <td><span class="badge b-cat">${esc(f.district || "--")}</span></td>
          <td class="num">${esc(f.doc_id)}</td>
          <td><a href="${esc(f.url)}" target="_blank" rel="noopener noreferrer">Open House Clerk PDF ↗</a></td>
        </tr>`
      )
      .join("");

  const showPelosi = PELOSI_VIEW === "all" || PELOSI_VIEW === "pelosi";
  const showHouse = PELOSI_VIEW === "all" || PELOSI_VIEW === "house";

  return `
    <div class="disclaimer" style="margin-top:0;margin-bottom:14px">
      ${esc(ptr.note || "Public STOCK Act PTR disclosures from the U.S. House Clerk (filed up to 45 days after trades).")}
    </div>
    <div class="toolbar">
      <input class="search-input" id="pelosiSearchInput" type="search" placeholder="Search member name, district, or doc ID..." value="${esc(PELOSI_SEARCH)}" />
      <label class="filter-group">
        <span class="filter-label">Source</span>
        <select class="select-input" id="pelosiViewSelect">${viewOptions}</select>
      </label>
      ${PELOSI_VIEW !== "all" || pq ? `<button type="button" class="reset-btn" id="pelosiResetBtn">Reset</button>` : ""}
      <span class="count-pill">${(showPelosi ? pelosi.length : 0) + (showHouse ? Math.min(recent.length, 150) : 0)} shown</span>
    </div>
    ${showPelosi ? `<div class="panel" style="margin-bottom:16px">
      <div class="table-wrap">
        <table>
          <thead><tr><th class="num">Filed</th><th>Member (Pelosi 2026)</th><th>District</th><th class="num">Doc ID</th><th>PTR PDF</th></tr></thead>
          <tbody>${renderRows(pelosi) || `<tr><td colspan="5" class="muted" style="padding:18px;text-align:center;">None found.</td></tr>`}</tbody>
        </table>
      </div>
    </div>` : ""}
    ${showHouse ? `<div class="panel">
      <div class="table-wrap">
        <table>
          <thead><tr><th class="num">Filed</th><th>All House PTRs Since ${esc(ptr.since || "--")} (${recent.length})</th><th>District</th><th class="num">Doc ID</th><th>PTR PDF</th></tr></thead>
          <tbody>${renderRows(recent.slice(0, 150)) || `<tr><td colspan="5" class="muted" style="padding:18px;text-align:center;">None found.</td></tr>`}</tbody>
        </table>
      </div>
    </div>` : ""}
  `;
}

function renderFiles() {
  const files = [
    ["trader/dashboard_data.json", "./data/dashboard_data.json", "Consolidated company dataset across all engines & skills"],
    ["trader/phase23_data.json", "./data/phase23_data.json", "Intraday ORB plans, Time Machine replays & 200d backtests"],
    ["trader/candle.json", "./data/candle.json", "Trigger Audit breakout-bar anatomy grades (PASS/WARN/FAIL)"],
    ["trader/watchlist.json", "./data/watchlist.json", "EOD Screener daily closing-bar setup hits"],
    ["trader/alerts.json", "./data/alerts.json", "trader-alerts active stop, target & flat-by rules"],
    ["trader/prices.json", "./data/prices.json", "trader-alerts latest delayed quotes"],
    ["trader/market_data.json", "./data/market_data.json", "Alpaca IEX & Twelve Data market quotes"],
    ["trader/portfolio.json", "./data/portfolio.json", "Trading 212 synced portfolio holdings & cash"],
    ["trader/paper_account.json", "./data/paper_account.json", "Alpaca Paper account, positions, orders & risk status"],
    ["trader/config.json", "./data/config.json", "Risk rules, budget & Alpaca paper trading config"],
    ["trader/metrics.json", "./data/metrics.json", "trader-analyst SEC EDGAR TTM metrics"],
    ["trader/pelosi_index.json", "./data/pelosi_index.json", "trader-pelosi House Clerk PTR index"],
    ["trader/state/news.json", "./data/state/news.json", "trader-news seen state and CIK map"],
    ["trader/universe.txt", "./data/universe.txt", "trader-scanner Nasdaq Trader US stock universe"],
  ];
  return `<div class="panel">
    <table>
      <thead><tr><th>File</th><th>Description</th><th>Endpoint</th></tr></thead>
      <tbody>
        ${files
          .map(
            ([name, url, desc]) => `<tr>
              <td><span class="sym">${esc(name)}</span></td>
              <td class="muted">${esc(desc)}</td>
              <td><a href="${esc(url)}" target="_blank">${esc(url)} ↗</a></td>
            </tr>`
          )
          .join("")}
      </tbody>
    </table>
  </div>`;
}

function renderGuide() {
  const q = GUIDE_SEARCH.trim().toLowerCase();
  const match = (txt) => !q || txt.toLowerCase().includes(q);

  const pipeline = [
    ["1", "trader-scanner", "Find charts matching daily or intraday ORB rules (watchlist.json)."],
    ["2", "trader-news", "Check Yahoo headlines, >=3% moves, and SEC 8-K filings (state/news.json)."],
    ["3", "trader-analyst", "Read SEC EDGAR XBRL TTM & quarterly revenue, margins, EPS (metrics.json)."],
    ["4", "trader-entry", "Wait for a completed 5m/1m bar close above range high or level (entry.json)."],
    ["5", "trader-candle", "Score trigger bar buyer control & volume via candle.py (candle.json)."],
    ["6", "trader-exit", "Set Entry, Stop, Target (1R/2R), and Flat-By 15:55 ET BEFORE entering (plan.json)."],
    ["7", "trader-timemachine", "Run 10,000 Monte Carlo replays + 60-day history backtest (timemachine.json)."],
    ["8", "trader-budget", "Size whole shares from max loss/trade, position cap, max order, cash (orders.json)."],
    ["9", "trader-risk", "Enforce hard PASS/BLOCK limits (daily loss, trades/day, window, R:R)."],
    ["10", "trader-broker", "Paper by default; requires risk PASS + typed yes + tool approval click."],
    ["11", "trader-alerts", "Watch stop, target, and 15:55 ET flat-by reminder (prices.json, alerts.json)."],
    ["12", "trader-pelosi", "Track House Clerk STOCK Act PTR disclosures (pelosi_index.json)."],
  ];

  const sections = [
    {
      id: "g-quotes",
      title: "A. Quote, Clock & Price Terms (trader-alerts / alerts.py)",
      rows: [
        ["What alerts.py Does (Step 11)", "Checks NYSE market hours, weekends, holidays, and 13:00 ET early closes (clock), fetches delayed quotes into prices.json, registers stop / target / flat-by rules from plan.json into alerts.json, and rings each rule once (state/alerts.json) with Gmail alerts via email.env.", "Keeps you from entering outside NYSE hours and ensures stops, targets, and 15:55 ET flat-by exits are monitored automatically."],
        ["Last Price", "Latest delayed Yahoo Finance price (USD, EUR, GBP, GBp, CHF). Note: GBp on London (e.g. BA.L) is pence (100 GBp = £1.00).", "Quick reference level. Always check live bid/ask at your broker before ordering."],
        ["1D Change %", "Percent change between Last Price and prev_close (prior session close).", "Shows relative strength or weakness versus sector peers."],
        ["MOVING (>= 3%)", "Automatic flag when a ticker moves 3.0% or more up or down vs previous close.", "Signals high volatility or a catalyst. Always inspect News & 8-Ks when MOVING appears."],
        ["NYSE Clock", "New York session hours (09:30–16:00 ET), weekends, NYSE holidays, and 13:00 ET early closes.", "Day-trade entry windows (09:45–15:30 ET) and flat-by exits (15:55 ET) follow New York time."],
      ],
    },
    {
      id: "g-scanner",
      title: "B. Chart Scanner & Technical Terms (trader-scanner / scan.py)",
      rows: [
        ["What scan.py Does (Step 1)", "Downloads Nasdaq Trader symbol directories (nasdaqlisted.txt & otherlisted.txt), strips ETFs, warrants, units, rights, notes, and preferreds into US common stocks/ADRs (universe.txt), then scans daily closes (daily) or intraday 5m bars (orb) -> watchlist.json.", "Narrows thousands of tickers down to a focused watchlist of technical setups before market open or intraday."],
        ["30D Trend (Sparkline)", "Line chart of the last 30 completed daily closes (green if up over 30d, red if down).", "Visualizes trend direction and tightness before inspecting a detailed chart."],
        ["RSI-14", "Wilder's 14-day Relative Strength Index (0–100) on daily closes.", "< 30 = oversold (heavy selling, check news before touching); 30–70 = neutral; > 70 = strong momentum / extended."],
        ["20D MA (ma20)", "Simple average of the last 20 daily closing prices.", "Short-term trend baseline; price above a rising 20D MA indicates uptrend support."],
        ["20D High (high20)", "Highest daily close over the prior 20 sessions (excluding the latest close).", "Key resistance level; closing above it shows buyers absorbing prior supply."],
        ["10D Run % (run_pct)", "Price gain over the 10 sessions before the last 5 sessions (c[-6]/c[-16] - 1).", "Measures whether a stock had a >10% impulse rally before pausing."],
        ["5D Range % (range5_pct)", "(max_5d - min_5d) / last_close across the last 5 closes.", "Measures consolidation tightness (< 5% is tight, used for Bull Flag detection)."],
        ["20D Breakout (breakout_20d)", "Latest close is above every close of the prior 20 sessions.", "Flags fresh 1-month closing-high momentum."],
        ["Bull Flag (bull_flag)", "Up > 10% in the prior 10 sessions, then last 5 closes stay within a < 5% range.", "Flags strong impulse moves pausing in a tight consolidation."],
        ["Reclaim MA20 (reclaim_ma20)", "Prior close was below 20D MA; latest close finished back above it.", "Signals potential resumption of short-term uptrend."],
        ["Oversold / Oversold Bounce", "Oversold = RSI-14 < 30. Oversold Bounce = RSI-14 was < 30 yesterday and today closed higher.", "Highlights washed-out charts starting to stabilize; verify no bad 8-K first."],
        ["ORB (Opening-Range Breakout)", "Intraday setup: first 15m (09:30–09:45 ET). Triggered only when a completed 5m bar CLOSES above range high.", "Prevents false entries from mid-candle wicks."],
      ],
    },
    {
      id: "g-news",
      title: "C. News & SEC 8-K Terms (trader-news / news.py)",
      rows: [
        ["What news.py Does (Step 2)", "Pulls Yahoo Finance headline RSS and SEC EDGAR Form 8-K Atom feeds for watched/planned/held tickers, calculates today's % move, tags catalysts, flags high-impact 8-K items, and tracks seen items in state/news.json so nothing repeats.", "Surfaces breaking headlines and material SEC filings newest-first before a catalyst blindsides your trade."],
        ["Headlines (Yahoo RSS)", "Recent headlines de-duplicated and tagged by topic.", "Headlines are leads, not facts—open and read the article before acting."],
        ["Tags", "earnings, analyst, deal, legal, capital, people, risk, halt, regulatory, macro.", "Filter out dangerous catalysts like share offerings (capital), halts, or earnings gaps."],
        ["SEC Form 8-K", "Official SEC filing for material corporate events.", "Filings beat headlines: if news and an 8-K disagree, trust the 8-K."],
        ["! IMPORTANT 8-K", "High-impact 8-K item codes: 2.02 (earnings), 5.02 (CEO/CFO change), 2.06 (impairment), 3.01 (delisting), 4.02 (restatement), 1.03 (bankruptcy), 1.05 (cyber incident).", "Mandatory risk check before trading that stock."],
      ],
    },
    {
      id: "g-analyst",
      title: "D. SEC Financials / Earnings Terms (trader-analyst / facts.py)",
      rows: [
        ["What facts.py Does (Step 3)", "Maps tickers to 10-digit SEC CIKs, fetches SEC EDGAR XBRL companyfacts and recent submissions (latest 10-Q/10-K and 8-K Item 2.02 EX-99 press release), and computes quarterly & TTM revenue, margins, net income, diluted EPS, and YoY growth -> metrics.json.", "Gives audited fundamental context (growth, profitability, earnings timing) straight from SEC filings."],
        ["CIK", "SEC Central Index Key (10-digit company ID).", "Links directly to official EDGAR filings."],
        ["TTM Revenue / Net Inc / EPS", "Trailing Twelve Months (sum of the last 4 quarters).", "Shows full-year scale without seasonal skew."],
        ["Rev / Net Inc / EPS YoY %", "Growth compared against the same quarter a year earlier.", "Avoids seasonal distortion (e.g. holiday Q4 vs Q1)."],
        ["Gross / Operating / Net Margin %", "Profitability ratios over revenue. If Net Margin > Operating Margin, one-off non-operating gains are inside.", "Shows pricing power and flags non-operating accounting noise."],
        ["derived Q4", "Q4 computed as annual 10-K minus (Q1 + Q2 + Q3) because firms don't file a Q4 10-Q.", "Transparently marks estimated Q4 figures."],
        ["Foreign / FPI Filers (6-K & 20-F)", "SEC-registered foreign issuers (ARM, TSM, ASML, SAP, SHEL, BABA, TM, RACE, STM, VALE, NU) use 6-K quarterly XBRL where available or fall back to annual 20-F IFRS/US-GAAP filings (badged 20-F FY, in reporting currency).", "OTC Pink ADRs (KXIAY, SAABY, FINMY, BYDDY, MZDAY) and non-US exchange tickers do not file SEC XBRL."],
      ],
    },
    {
      id: "g-pelosi",
      title: "E. Congress PTR Terms (trader-pelosi / ptr.py)",
      rows: [
        ["What ptr.py Does (Step 12)", "Downloads the U.S. House Clerk <YEAR>FD.zip XML index (FilingType P = Periodic Transaction Report), stores new filings in pelosi_index.json / state/pelosi.json, and parses PTR PDFs (via pdftotext -layout) into owner, ticker, buy/sell, options strike/expiry, amount range, and disclosure delay.", "Tracks congressional stock disclosures accurately from primary House Clerk PDFs and flags tickers you watch or hold."],
        ["PTR (Periodic Transaction Report)", "Official U.S. House Clerk PDF disclosure under the STOCK Act (trades > $1,000).", "Primary source; more accurate than third-party trackers."],
        ["30–45 Day Delay", "Members must file within 30 days of notice and at most 45 days after the trade.", "Fast is not early: disclosures are weeks old, never inside info."],
        ["Owner & Amount Ranges", "SP = spouse, JT = joint, DC = dependent child; amounts are ranges (e.g. $1M–$5M).", "Use as a research prompt to inspect a chart, never as a blind buy signal."],
      ],
    },
    {
      id: "g-exec",
      title: "F. Execution, Simulation & Risk Pipeline (Steps 4 & 6–10)",
      rows: [
        ["What entry.py Does (Step 4)", "Watches 5m or 1m bars bar-by-bar for 15m ORB (09:30–09:45 ET) or a price --level. Fires ONLY on the first COMPLETED bar that CLOSES above range high/level (optional --min-volume-x filter), writes entry.json, long side only, never places orders.", "Prevents chasing mid-candle wicks that reverse before the bar closes."],
        ["What exit.py Does (Step 6)", "Reads entry.json (or manual price) and computes Stop (or-mid, or-low, pct:X, atr:K, price:X rounded DOWN to the cent), Target (1R/2R or price), Risk/share, Reward:Risk, and flat_by (15:55 ET, 12:55 on early closes) -> plan.json. Refuses invalid or sub-spread stops.", "Locks in your exact invalidation stop and profit target BEFORE you risk a dollar."],
        ["What timemachine.py Does (Step 7)", "Fetches 60d of 5m bars, keeps only full 78-bar NYSE sessions before the plan date, and runs 10,000 Monte Carlo replays from entry to flat_by plus a historical replay of the same ORB rule -> timemachine.json.", "Checks whether your stop + 2R target has real statistical edge vs break-even (1 / (1 + R)) before sizing."],
        ["What size.py Does (Step 8)", "Offline only. Computes whole shares = floor of min(max_loss/risk_per_share, budget*max_pos_pct/entry, max_order_usd/entry, (cash-buffer)/entry) and writes ONE Alpaca-shaped bracket order (entry + stop-loss + take-profit) to orders.json. Refuses if 1 share exceeds max loss.", "Guarantees wider stops automatically scale down share count so losses stay strictly capped."],
        ["What check.py Does (Step 9)", "Offline pre-trade gate. Checks orders.json sequentially against config.json, portfolio.json, prices.json, and state/broker.json: requires stop, max loss/trade, min R:R, daily loss limit, max trades/day, 09:45–15:30 ET entry window, blocked tickers, cash buffer -> PASS/BLOCK in state/risk.json.", "Stops emotional overtrading, oversized orders, or out-of-window entries; closing exits always bypass day limits."],
        ["What ticket.py Does (Step 10)", "Never talks to a broker directly. Shows plain-English bracket ticket, verifies exact order fingerprint passed trader-risk today, records literal word-for-word 'yes' (rejecting 'ok'/'sure'/'yes to all'), logs fills in portfolio.json, and builds flatten tickets by flat_by. Paper trading by default.", "Enforces human-in-the-loop discipline with a 2-step confirmation (typed 'yes' + tool approval click)."],
      ],
    },
    {
      id: "g-scans",
      title: "0. Core Engines Glossary — EOD Screener, Intraday ORB & Odds, Time Machine & Trigger Audit",
      rows: [
        ["EOD Screener (watchlist.json)", "Pre-market end-of-day setup screen (scan.py daily, runs once/day ≥08:45 ET). Evaluates the last 3 months of daily closes across the entire catalog to flag 20D Breakout, Bull Flag, Reclaim MA20, Oversold, and Oversold Bounce, then refreshes quotes, News/8-Ks, SEC XBRL financials, and Congress PTRs.", "Stage 1 funnel: distills the full universe down to technically active names before the NYSE opening bell."],
        ["Intraday ORB & Odds (phase23_data.json)", "Live 5-minute Opening-Range Breakout desk (entry.py + exit.py, runs every ~10m during 09:50–15:30 ET). Tracks only US-listed EOD Screener hits, maps the 15m Opening Range (09:30–09:45 ET), confirms completed bar-close breakouts above OR High, and plots Entry, Stop (or-mid), and 2R Target.", "Stage 2 funnel: converts daily watchlists into actionable intraday triggers with pre-defined risk levels."],
        ["Time Machine (timemachine.py)", "Statistical odds & historical replay engine embedded in Intraday ORB & Odds. Runs 10,000 Monte Carlo paths from entry to flat-by (15:55 ET) using 200 days of 5m bars (hybrid Yahoo 60d + Alpaca IEX) plus a historical replay of the exact same ORB rule.", "Answers one question before you risk money: does this breakout carry positive expectancy (+EV) or is it a coin flip?"],
        ["Trigger Audit (candle.json)", "Breakout-bar anatomy grader (candle.py). Dissects the exact 5-minute trigger candle across 5 buyer-control & volume ratios: Body-to-Range, Upper Wick, Close Position, Range/ATR(14), and Breakout Volume vs OR average.", "Stage 3 filter: separates clean institutional breakouts (PASS) from overextended spikes (WARN) and seller-rejection traps (FAIL)."],
      ],
    },
    {
      id: "g-phase23",
      title: "G. Intraday ORB & Odds, Time Machine Fan Chart & Automation (pipeline.py)",
      rows: [
        ["What pipeline.py Does (Cron)", "Standard-library orchestrator (cron-tick) running Mon–Fri on US Eastern Time (handling EST/EDT, NYSE holidays, early closes): ≥08:45 ET EOD Screener (daily bars, quotes, news, SEC, PTRs); 09:50–15:30 ET every ~10m runs Intraday ORB & Odds + Time Machine + Trigger Audit + alerts; 15:31–16:00 ET alerts; 16:05 ET EOD wrap. Syncs Day-Trader_Dashboard/data/ and emails via SMTP.", "Automates the entire daily research, breakout monitoring, odds simulation, bar audit, and alert loop hands-free."],
        ["Intraday ORB US Candidates", "All US-listed stocks shortlisted by the EOD Screener (non-US listings such as .DE, .PA, .L, .MC, .F, .BR, .OL, .ST, .SR, .T, .KS, .HK, .NS, .JK, .AX, .TO are logged under Excluded because they trade outside NYSE 09:30–16:00 ET).", "Automatically narrows the full company universe down to actionable US intraday ORB setups."],
        ["TRIGGERED / WAITING / EXPIRED", "TRIGGERED = completed 5m bar after 09:45 ET closed above 15m OR high; WAITING = below OR high with live distance %; EXPIRED = no trigger by 15:30 ET (12:30 on early closes).", "Confirms actual bar-close breakouts instead of chasing wicks."],
        ["Projected Plan (proj)", "While WAITING after 09:45 ET, shows projected Entry (ORH + $0.01), or-mid Stop, and 2R Target plus 200-day historical ORB backtest.", "Lets you prepare stop/target levels before the breakout fires."],
        ["Time Machine Fan Chart (SVG)", "Plots 10,000 Monte Carlo replay quantiles from entry to flat-by: outer shaded band = P5–P95 (90% range), inner band = P25–P75 (middle 50%), solid blue line = Median (P50), dashed lines = TGT / ENT / STP.", "Visualizes expected intraday price cone relative to your stop and 2R target."],
        ["TM Target / Stop / Neither / Green %", "Target First % vs Stop First % vs Neither (still open at flat-by). Green % = target first or finishing above entry at flat-by. Avg R = mean R-multiple across all 10,000 paths.", "Compares real target odds against break-even (1 / (1 + R), 33.3% at 2R) to spot +EV vs coin-flip setups."],
        ["Time Machine Verdict", "Gap between Target/(Target+Stop) and break-even: <5 pts = Close to break-even/coin flip, 5–15 pts = Leans toward target/stop, >=15 pts = Strongly toward target/stop.", "One-line edge filter so you focus on +EV setups and skip negative-expectancy charts."],
        ["200-Day Historical ORB Backtest", "Re-runs the exact 15m ORB + or-mid stop + 2R target rule across up to 200 past full 78-bar NYSE sessions (hybrid Yahoo 60d + Alpaca IEX 140d; Insufficient 5m data shown for sparse OTC tickers).", "Shows real historical hit rate, stop-outs, and average R alongside the Monte Carlo simulation."],
      ],
    },
    {
      id: "g-candle",
      title: "H. Trigger Audit — Breakout Bar Anatomy (candle.py)",
      rows: [
        ["What candle.py Does (Step 5)", "Sits between entry.py and exit.py/size.py. Pulls completed 5m (range=5d) bars in New York time (dropping incomplete current bars and out-of-hours ticks), locates each triggered US setup's exact breakout bar (close_time), computes the 15m Opening Range (ORH, ORL, OR avg volume) and 14-bar ATR (skipping overnight gaps), and scores 5 deterministic OHLCV ratios into candle.json.", "Gives an objective PASS/WARN/FAIL confirmation filter so you skip spike-and-fade traps before risking capital."],
        ["Annotated Candlestick SVG", "Cyan dashed line = 15m Opening Range High (ORH). Body (O to C) is green if close > open, red if close <= open. Thin vertical wick spans L to H with exact OHLC price labels.", "Look for a tall green body closing near H cleanly above ORH with minimal upper tail. Long upper wicks or red bodies signal overhead selling."],
        ["Breakout Volume SVG (VOL)", "Horizontal volume bar for the trigger candle compared against the gray dashed 15m OR average volume tick and cyan dashed 1.20x OR cutoff (green >= 1.20x, amber < 1.20x).", "Real institutional breakouts expand volume above the opening range average; thin volume breakouts fade more easily."],
        ["5 Quality Ratio Meter Bars", "Horizontal gauges with a white vertical tick mark at each cutoff and live values highlighted in green (pass), amber (warn), or red (hard fail).", "Lets you diagnose in one second whether buyers controlled the candle and which exact rule triggered a WARN or FAIL."],
        ["1. Body-to-Range (>= 0.50)", "(close - open) / (high - low). Hard FAIL if <= 0 (red bar) or < 0.50.", "Confirms strong directional conviction from open to close rather than an indecisive doji or reversal bar."],
        ["2. Upper Wick (<= 0.30)", "(high - max(open, close)) / (high - low). Hard FAIL if > 0.30.", "Catches topping tails where sellers rejected higher prices before the 5m bar closed."],
        ["3. Close Position (>= 0.70)", "(close - low) / (high - low). Hard FAIL if < 0.70.", "Ensures the trigger bar finished in the top 30% of its range."],
        ["4. Range / ATR(14) (<= 2.50)", "(high - low) / 14-bar ATR. Soft WARN if > 2.50.", "Flags unusually wide spike bars that force a wide stop-loss and poor R:R; wait for consolidation or reduce size."],
        ["5. Breakout Vol vs OR (>= 1.20x)", "trigger_bar_volume / avg_15m_OR_volume. Soft WARN if < 1.20x.", "Flags light-volume breakouts lacking fresh participation; pair with Time Machine Avg R before committing."],
        ["PASS / WARN / FAIL Verdicts", "PASS: STRONG BUYER CONTROL (all 5 green -> full planned size); WARN: EXTENDED / OVERBOUGHT (extended >2.50 ATR or light vol <1.20x -> reduce size or wait); FAIL: SELLER REJECTION (hard ratio breached -> skip setup).", "Clear go / caution / no-go decision gate right above the Time Machine Fan Chart inside the detail drawer."],
        ["Verdict Dropdown & Drawer Sync", "Use the Verdict Filter dropdown (All, PASS, WARN, FAIL, Extended Range >2.5 ATR, Light Vol <1.2x OR) to slice results; click any row to preview its SVGs and open the detail drawer. Hit Back or Close to return.", "Combines candle quality with Time Machine Monte Carlo odds and 200d history in one drawer."],
      ],
    },
    {
      id: "g-portfolio",
      title: "I. My Portfolio, Trading 212 Sync & Multi-Source Market Data",
      rows: [
        ["sync_t212.py (portfolio.json)", "Runs first in GitHub Actions (.github/workflows/day-trader.yml) using T212_API_KEY, T212_API_SECRET, and optional T212_ENV (defaults to live). Writes data/portfolio.json with updated_at, cash (free/total/ppl), holdings, and a compatible positions array for trader-news, trader-pelosi, and trader-alerts. Safely skips without breaking the workflow if secrets are unset or Trading 212 returns a transient error.", "Keeps your live Trading 212 holdings, cost basis, and cash balance synced alongside all dashboard pipelines."],
        ["T212 Symbol Mapping", "Preserves the exact t212_ticker (e.g. RHMd_EQ, HY9Hd_EQ, SNDK1_US_EQ) while mapping symbol against companies_96.json (RHM.DE, HY9H.F, SNDK). Legacy portfolio files are also auto-matched in the browser by matchPortfolioCompany().", "Links every Trading 212 holding to its EOD Screener setups, Intraday ORB, Trigger Audit, News/8-Ks, SEC financials, and alerts."],
        ["market_data.py (market_data.json)", "Runs after sync_t212.py using ALPACA_API_KEY, ALPACA_API_SECRET, ALPACA_DATA_URL (must be https://data.alpaca.markets/v2), and TWELVE_DATA_API_KEY. Saves counts_by_source, invalid_alpaca_symbols, errors, and quotes into data/market_data.json. pipeline.py reuses a fresh (<180s) market_data.json instead of double-querying providers in the same minute.", "Provides dedicated US quote coverage, cross-checking, and diagnostics so provider limits or bad symbols never fail silently."],
        ["Alpaca IEX Batching & Recovery", "Queries /v2/stocks/snapshots?feed=iex in batches of 50 (free Basic tier; feed=sip returns 403). Normalizes US share-class symbols (BRK-B ↔ BRK.B) while skipping Yahoo non-US suffixes (.DE, .PA, .MC, .F, .L, .AS, .SW, .IL, .MI, .TO, .HK, .BR, .OL, .ST, .SR, .T, .KS, .NS, .JK, .AX, etc.). Because Alpaca rejects an entire batch with HTTP 400 if any single ticker is invalid, _fetch_alpaca_snapshot_batch parses and strips offending symbols (or binary-splits the batch) and records them in invalid_alpaca_symbols.", "Pulls US equities cleanly without a single bad/renamed ticker knocking out the whole batch."],
        ["Twelve Data Basic 8 (6 Credits/Run)", "Batches up to --max-twelvedata 6 missing symbols into a single /quote?symbol=... call (1 credit/symbol, safely inside the 8 credits/min and 800/day free cap). Prioritizes plain US/OTC ADRs missing from Alpaca (e.g. KXIAY, SAABY, FINMY, BYDDY, MZDAY) ahead of EU Yahoo-formatted suffixes and malformed aliases. Handles per-symbol errors and HTTP/JSON 429 cleanly.", "Fills OTC ADRs and US tickers not on IEX without wasting credits on Yahoo suffixes or triggering 429 rate limits."],
        ["Where Yahoo Finance Is Used", "Primary source for 3mo/1d daily bar history (EOD Screener / watchlist.json), 60d/5m intraday charts (paired with Alpaca IEX for 200d Intraday ORB & Odds / Time Machine / Trigger Audit), European equity quotes, and RSS headlines (state/news.json). Acts as the catalog quote source in prices.json alongside Alpaca IEX / Twelve Data enrichment and fallback (and Intraday ORB & alerts fall back to Alpaca/Twelve Data if Yahoo misses a quote).", "Combines free deep history, EU coverage, and news from Yahoo with faster US quote verification and fallback from Alpaca IEX & Twelve Data."],
        ["My Portfolio Tab & Drawer", "Shows Total Value, Available Cash, Unrealized P&L, provider coverage badges (Alpaca IEX / Twelve Data / Yahoo / Alerts), filter dropdown (In Profit, In Loss, Scanner/ORB, Has News, Has SEC), and a unified holdings table. Clicking any row opens a dossier drawer comparing T212 vs Yahoo vs Alpaca/Twelve Data quotes alongside active alerts, ORB/Time Machine, Candle card, 7d News/8-Ks, and SEC quarters.", "Gives a single-screen command center for everything you actually own across every pipeline."],
        ["GitHub Secrets Checklist", "T212_API_KEY, T212_API_SECRET, optional T212_ENV (live|demo); ALPACA_API_KEY, ALPACA_API_SECRET, ALPACA_DATA_URL (plain https://data.alpaca.markets/v2), ALPACA_BASE_URL (plain https://paper-api.alpaca.markets); TWELVE_DATA_API_KEY; SMTP_USER, SMTP_TO, SMTP_PASSWORD; SEC_USER_AGENT. Store plain strings only (no Markdown brackets).", "The workflow logs set/EMPTY (and custom/default for URLs) without ever printing secret values."],
      ],
    },
  ];

  const pipeHtml = pipeline
    .filter(([n, name, desc]) => match(`${n} ${name} ${desc}`))
    .map(
      ([n, name, desc]) => `<div class="pipe-step">
        <div class="step-num">STEP ${esc(n)}</div>
        <div class="step-name">${esc(name)}</div>
        <div class="step-desc">${esc(desc)}</div>
      </div>`
    )
    .join("");

  const sectionsHtml = sections
    .map((sec) => {
      const filteredRows = sec.rows.filter(([term, def, use]) => match(`${sec.title} ${term} ${def} ${use}`));
      if (!filteredRows.length) return "";
      return `<div class="guide-card" id="${esc(sec.id)}">
        <h2>${esc(sec.title)}</h2>
        <div class="table-wrap">
          <table>
            <thead><tr><th style="width:22%">Term</th><th style="width:42%">Definition / Formula</th><th style="width:36%">How It Helps You Trade</th></tr></thead>
            <tbody>
              ${filteredRows
                .map(
                  ([term, def, use]) => `<tr>
                    <td><strong>${esc(term)}</strong></td>
                    <td>${esc(def)}</td>
                    <td class="muted">${esc(use)}</td>
                  </tr>`
                )
                .join("")}
            </tbody>
          </table>
        </div>
      </div>`;
    })
    .join("");

  return `
    <div class="toolbar">
      <input class="search-input" id="guideSearch" type="search" placeholder="Search manual terms, formulas, or skills (e.g. RSI, 8-K, ORB, 2R, TTM, Alpaca, Twelve Data, Trading 212)..." value="${esc(GUIDE_SEARCH)}" />
      <a class="tab-btn" href="./README.md" target="_blank" rel="noopener noreferrer">Open Raw README.md ↗</a>
    </div>
    <div class="guide-layout">
      <aside class="guide-toc">
        <h3>Manual Sections</h3>
        <a href="#g-scans">Core Engines Glossary</a>
        <a href="#g-pipeline">12-Skill Pipeline</a>
        <a href="#g-quotes">A. Quotes &amp; Clock</a>
        <a href="#g-scanner">B. EOD Screener &amp; Technicals</a>
        <a href="#g-news">C. News &amp; SEC 8-Ks</a>
        <a href="#g-analyst">D. SEC Financials</a>
        <a href="#g-pelosi">E. Congress PTRs</a>
        <a href="#g-exec">F. Execution &amp; Risk</a>
        <a href="#g-phase23">G. Intraday ORB &amp; Odds</a>
        <a href="#g-candle">H. Trigger Audit (Bar Anatomy)</a>
        <a href="#g-portfolio">I. Portfolio &amp; Market Data</a>
        <a href="#g-playbook">Daily Trading Playbook</a>
      </aside>
      <div class="guide-content">
        <div class="guide-card" id="g-pipeline">
          <h2>How the 12 Skills Work Together</h2>
          <p>Use the first 5 data skills in this dashboard to screen and filter stocks, then run skills 4–10 on 1–2 high-conviction names before risking a dollar. Paper trading is the default, and nothing places an order without a <code>trader-risk</code> PASS plus your explicit <code>yes</code>.</p>
          <div class="pipeline-grid">${pipeHtml || `<div class="muted">No pipeline steps match search.</div>`}</div>
        </div>
        ${sectionsHtml}
        <div class="guide-card" id="g-playbook">
          <h2>Daily Trading Playbook (Step-by-Step)</h2>
          <ol class="playbook-list">
            <li><strong>Morning Sector Scan:</strong> Open <em>Companies &amp; Screener</em> and use the <em>Sector</em> dropdown to see where strength or weakness is concentrated.</li>
            <li><strong>Review My Portfolio:</strong> Open <em>My Portfolio</em> to check your synced Trading 212 holdings, P&amp;L, Alpaca IEX / Twelve Data / Yahoo quote parity, active alerts, and any new 8-Ks or signals on stocks you already own.</li>
            <li><strong>Filter Technical Setups:</strong> Use the <em>Filter</em> dropdown (<code>Scanner Hits</code>, <code>20D Breakout</code>, or <code>Moving &gt;= 3%</code>) to narrow the watchlist down to active charts.</li>
            <li><strong>Screen Out Traps (News &amp; 8-Ks):</strong> Click a stock to open its drawer. Check for <code>! IMPORTANT 8-K</code>, upcoming <code>earnings</code>, <code>capital</code> offerings, or <code>regulatory</code> risk. Never trust a chart blind to news.</li>
            <li><strong>Check Fundamental Health:</strong> Review <code>TTM Revenue</code>, <code>Rev YoY %</code>, and margins in <em>SEC Financials</em>. Avoid holding day trades overnight into an earnings report.</li>
            <li><strong>Review Automated Intraday ORB &amp; Odds:</strong> After <code>09:50 ET</code>, open <em>Intraday ORB &amp; Odds (Time Machine)</em> (or check your Gmail trigger alerts). Filter by <code>Triggered</code> or <code>TM +EV</code> and click a row to inspect the SVG Fan Chart, <code>Avg R</code>, Verdict, and 200-day historical ORB trades.</li>
            <li><strong>Confirm with Trigger Audit:</strong> Open <em>Trigger Audit (Bar Anatomy)</em> (or inspect the Trigger Audit card inside a ticker's drawer right above the Time Machine Fan Chart). Prefer <code>PASS</code> bars (strong green body &ge;0.50, low upper wick &le;0.30, close &ge;0.70, &ge;1.20x OR vol), treat <code>WARN</code> bars cautiously (smaller size), and skip <code>FAIL</code> seller-rejection spikes.</li>
            <li><strong>Size Risk &amp; Execute Carefully:</strong> For top +EV &amp; clean-candle setups, run <code>/trader-budget</code> (whole shares capped by max dollar loss) and <code>/trader-risk</code> (PASS/BLOCK). Only execute via <code>/trader-broker</code> in paper mode after reviewing the ticket, and let <code>/trader-alerts</code> watch stop, target, and <code>15:55 ET</code> flat-by.</li>
          </ol>
        </div>
      </div>
    </div>
  `;
}

function openDrawer(idx, fromHistory = false) {
  const r = DATA.companies[idx];
  if (!r) return;
  const q = r.quote || {};
  const sc = r.scanner || {};
  const mt = r.analyst?.summary;
  const det = r.analyst?.detail;
  const chgCls = q.change_pct == null ? "muted" : q.change_pct >= 0 ? "pos" : "neg";

  const secCcy = det?.currency || mt?.currency || "USD";
  const quartersHtml = det?.rows?.length
    ? `<div class="section-title">SEC ${det.period_type === "annual" ? "Annual (20-F)" : "Quarterly"} Financials (${esc(det.entity)} · CIK ${esc(det.cik)})</div>
       <div class="panel"><div class="table-wrap"><table>
         <thead><tr><th>Fiscal</th><th>Period End</th><th class="num">Revenue</th><th class="num">Rev YoY</th><th class="num">Net Inc</th><th class="num">EPS</th><th class="num">Net %</th></tr></thead>
         <tbody>
           ${det.rows
             .slice(0, 8)
             .map(
               (row) => `<tr>
                 <td>${esc(row.fiscal || "")} ${row.derived ? '<span class="badge b-amber">derived</span>' : ""}</td>
                 <td>${esc(row.end)}</td>
                 <td class="num">${fmtCompact(row.revenue, secCcy)}</td>
                 <td class="num ${row.revenue_yoy >= 0 ? "pos" : "neg"}">${fmtPct(row.revenue_yoy)}</td>
                 <td class="num">${fmtCompact(row.net_income, secCcy)}</td>
                 <td class="num">${fmtPrice(row.eps_diluted, secCcy)}</td>
                 <td class="num">${row.net_margin != null ? row.net_margin.toFixed(1) + "%" : "--"}</td>
               </tr>`
             )
             .join("")}
         </tbody>
       </table></div></div>`
    : `<div class="section-title">SEC Fundamentals</div><div class="muted">No SEC XBRL facts available for ${esc(r.symbol)} (OTC/non-SEC issuer).</div>`;

  const newsHtml = (r.news || []).length
    ? `<div class="panel"><div class="feed-list">
        ${r.news
          .slice(0, 15)
          .map(
            (n) => `<div class="feed-item">
              <div class="feed-meta">
                <span>${esc((n.time || "").replace("T", " ").slice(0, 19))}</span>
                <span>·</span>
                <span>${esc(n.source || "")}</span>
                ${(n.tags || []).map((t) => `<span class="badge b-blue">${esc(t)}</span>`).join("")}
                ${n.important ? `<span class="badge b-amber">! 8-K</span>` : ""}
              </div>
              <div class="feed-title"><a href="${esc(n.link)}" target="_blank" rel="noopener noreferrer">${esc(n.title)}</a></div>
            </div>`
          )
          .join("")}
      </div></div>`
    : `<div class="muted">No news or 8-K items found in the last 7 days.</div>`;

  document.getElementById("drawerBody").innerHTML = `
    <div class="drawer-head">
      <div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <span class="sym" style="font-size:20px">${esc(r.symbol)}</span>
          <span class="badge b-cat">${esc(r.category)}</span>
          <span class="badge b-blue">${esc(r.exchange || "--")} · ${esc(r.currency || "--")}</span>
        </div>
        <div style="font-size:16px;font-weight:600;margin-top:4px">${esc(r.yahoo_name || r.company)}</div>
        <div class="muted" style="font-size:12px">Input: ${esc(r.company)} (${esc(r.input_ticker)})</div>
      </div>
      <div class="drawer-actions">
        ${p.entry != null && p.stop != null && p.target != null ? `<button type="button" class="paper-btn paper-btn-primary" data-stage-paper="${esc(it.symbol)}">Stage Paper Order →</button>` : ""}
        <button type="button" class="close-btn" id="backDrawer">← Back</button>
        <button type="button" class="close-btn" id="closeDrawer">Close ✕</button>
      </div>
    </div>

    <div class="stat-grid">
      <div class="stat-box"><div class="k">Last Price</div><div class="v">${fmtPrice(q.price, r.currency)}</div></div>
      <div class="stat-box"><div class="k">1D Move</div><div class="v ${chgCls}">${fmtPct(q.change_pct)}</div></div>
      <div class="stat-box"><div class="k">RSI-14</div><div class="v">${sc.rsi != null ? sc.rsi.toFixed(1) : "--"}</div></div>
      <div class="stat-box"><div class="k">20D MA</div><div class="v">${fmtPrice(sc.ma20, r.currency)}</div></div>
      <div class="stat-box"><div class="k">20D High</div><div class="v">${fmtPrice(sc.high20, r.currency)}</div></div>
      <div class="stat-box"><div class="k">10D Run</div><div class="v">${sc.run_pct != null ? fmtPct(sc.run_pct) : "--"}</div></div>
    </div>

    <div class="section-title">30-Day Close Trend &amp; EOD Screener Setups</div>
    <div class="stat-box" style="display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap">
      <div>${sparkSVG(sc.sparkline, 280, 64)}</div>
      <div>${renderSetupBadges(sc.setups)}</div>
    </div>

    ${quartersHtml}

    ${(() => {
      const p23Item = (DATA.phase23?.items || []).find((x) => x.symbol === r.symbol);
      const candleItem = findCandleResult(r.symbol);
      if (!p23Item && !candleItem) return "";
      const p = p23Item?.plan;
      const mc = p23Item?.timemachine?.mc;
      const hist = p23Item?.timemachine?.history || p23Item?.history;
      return `
        ${candleItem ? `<div class="section-title">Trigger Audit — Breakout Bar Anatomy (candle.py)</div>${renderCandleVisualCard(candleItem)}` : ""}
        ${p23Item ? `<div class="section-title">Intraday ORB &amp; Odds (${esc(p23Item.date || "--")})</div>
        <div class="stat-box">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px">
            <span>Status: <strong>${esc(p23Item.entry_status.toUpperCase())}</strong> ${p23Item.trigger?.time ? `@ ${esc(p23Item.trigger.time)}` : ""}</span>
            <button type="button" class="tab-btn" id="openP23FromDrawer">Open Time Machine Chart &amp; History ↗</button>
          </div>
          ${p ? `<div class="muted" style="font-size:12px;font-family:var(--mono)">Entry $${Number(p.entry).toFixed(2)} · Stop $${Number(p.stop).toFixed(2)} · Target $${Number(p.target).toFixed(2)} (${p.projected ? "projected" : "live 2R"})</div>` : ""}
          ${mc ? `<div style="margin-top:6px;font-size:12px">10k MC: <span class="pos">${(mc.p_target * 100).toFixed(1)}% target</span> vs <span class="neg">${(mc.p_stop * 100).toFixed(1)}% stop</span> · Avg R <strong>${mc.avg_R >= 0 ? "+" : ""}${mc.avg_R.toFixed(3)}</strong></div>` : ""}
          ${hist?.triggered ? `<div class="muted" style="margin-top:4px;font-size:12px">200d ORB History: ${hist.target}/${hist.triggered} target, ${hist.stop} stop (avg ${hist.avg_R >= 0 ? "+" : ""}${hist.avg_R.toFixed(3)}R)</div>` : ""}
        </div>` : ""}
      `;
    })()}

    <div class="section-title">Latest Headlines &amp; SEC 8-K Filings (7d)</div>
    ${newsHtml}
  `;
  openDrawerWithHistory("company:" + r.symbol, fromHistory);
  bindDrawerHeaderActions();
  const p23Btn = document.getElementById("openP23FromDrawer");
  if (p23Btn) {
    p23Btn.onclick = () => openPhase23Drawer(r.symbol);
  }
}

function tmFanChartSVG(tm, w = 680, h = 220) {
  const mc = tm?.mc;
  const p = tm?.plan;
  const bands = mc?.bands;
  const times = mc?.band_times || [];
  if (!bands || bands.length < 2 || !p) {
    return `<div class="muted">No Monte Carlo fan chart available.</div>`;
  }
  const padL = 62, padR = 74, padT = 16, padB = 26;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  let lo = Math.min(...bands.map((b) => b[0]), p.stop, p.entry);
  let hi = Math.max(...bands.map((b) => b[4]), p.target, p.entry);
  const pad = (hi - lo) * 0.06 || 0.5;
  lo -= pad;
  hi += pad;
  const span = hi - lo || 1;
  const xOf = (i) => padL + (i / (bands.length - 1)) * plotW;
  const yOf = (val) => padT + (1 - (val - lo) / span) * plotH;

  const poly = (loIdx, hiIdx) => {
    const top = bands.map((b, i) => `${xOf(i).toFixed(1)},${yOf(b[hiIdx]).toFixed(1)}`);
    const bot = [...bands].reverse().map((b, idx) => {
      const i = bands.length - 1 - idx;
      return `${xOf(i).toFixed(1)},${yOf(b[loIdx]).toFixed(1)}`;
    });
    return [...top, ...bot].join(" ");
  };
  const medPts = bands.map((b, i) => `${xOf(i).toFixed(1)},${yOf(b[2]).toFixed(1)}`).join(" ");
  const refLine = (val, color, label) => {
    const y = yOf(val).toFixed(1);
    return `<line x1="${padL}" y1="${y}" x2="${w - padR}" y2="${y}" stroke="${color}" stroke-dasharray="4 3" stroke-width="1.2" />
      <text x="${w - padR + 6}" y="${Number(y) + 4}" fill="${color}" font-size="11" font-family="var(--mono)">${label} ${Number(val).toFixed(2)}</text>`;
  };
  const tickIdxs = [0, Math.floor((bands.length - 1) / 2), bands.length - 1];
  const xLabels = tickIdxs
    .map((i) => {
      const t = times[i] || "";
      return `<text x="${xOf(i).toFixed(1)}" y="${h - 6}" text-anchor="middle" fill="#8b9bb4" font-size="11" font-family="var(--mono)">${esc(t)}</text>`;
    })
    .join("");
  const yTicks = [hi, (hi + lo) / 2, lo]
    .map((v) => `<text x="${padL - 8}" y="${yOf(v) + 4}" text-anchor="end" fill="#8b9bb4" font-size="11" font-family="var(--mono)">$${v.toFixed(2)}</text>`)
    .join("");

  return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" style="max-width:100%;height:auto;display:block">
    <rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="rgba(11,15,23,0.45)" stroke="#243047" />
    <polygon points="${poly(0, 4)}" fill="rgba(56,189,248,0.14)" />
    <polygon points="${poly(1, 3)}" fill="rgba(56,189,248,0.28)" />
    <polyline points="${medPts}" fill="none" stroke="#38bdf8" stroke-width="2" />
    ${refLine(p.target, "#22c55e", "TGT")}
    ${refLine(p.entry, "#f59e0b", "ENT")}
    ${refLine(p.stop, "#ef4444", "STP")}
    ${yTicks}
    ${xLabels}
  </svg>`;
}

function renderPhase23() {
  const p23 = DATA.phase23;
  if (!p23 || !p23.items) {
    return `<div class="panel" style="padding:24px">
      <h3>Intraday ORB &amp; Odds not generated yet</h3>
      <p class="muted">Run <code>python3 Day-Trader_Dashboard/pipeline/pipeline.py orb</code> during US market hours (09:50–15:30 ET) or let your cron job populate today's ORB setups and 10,000-replay Time Machine simulations.</p>
    </div>`;
  }
  const c = p23.counts || {};
  const items = p23.items.filter((it) => {
    if (P23_FILTER === "triggered") return it.entry_status === "triggered";
    if (P23_FILTER === "waiting") return it.entry_status === "waiting";
    if (P23_FILTER === "expired") return it.entry_status === "expired" || it.entry_status === "no-data";
    if (P23_FILTER === "positive") return ((it.timemachine?.mc?.avg_R) ?? -1) > 0;
    return true;
  });

  const p23Options = [
    ["all", `All US Hits (${p23.items.length})`],
    ["triggered", `Triggered (${c.triggered ?? 0})`],
    ["waiting", `Waiting (${c.waiting ?? 0})`],
    ["expired", `Expired / Other (${(c.expired ?? 0) + (c.no_data ?? 0)})`],
    ["positive", `TM +EV (${c.positive_edge ?? 0})`],
  ]
    .map(([k, lbl]) => `<option value="${k}" ${P23_FILTER === k ? "selected" : ""}>${esc(lbl)}</option>`)
    .join("");

  const statusBadge = (st) => {
    if (st === "triggered") return `<span class="badge b-green">TRIGGERED</span>`;
    if (st === "waiting") return `<span class="badge b-blue">WAITING</span>`;
    if (st === "expired") return `<span class="badge b-red">EXPIRED</span>`;
    return `<span class="badge b-cat">${esc((st || "no-data").toUpperCase())}</span>`;
  };

  const verdictBadge = (it) => {
    const tm = it.timemachine;
    if (!tm?.verdict) {
      if (it.error) return `<span class="badge b-amber" title="${esc(it.error)}">Insufficient 5m data</span>`;
      return `<span class="muted">--</span>`;
    }
    const v = tm.verdict;
    const cls = v.includes("Strongly toward the target") || v.includes("Leans toward the target")
      ? "b-green"
      : v.includes("Strongly toward the stop") || v.includes("Leans toward the stop")
        ? "b-red"
        : "b-amber";
    const shortText = v.split(":")[0];
    return `<span class="badge ${cls}" title="${esc(v)}">${esc(shortText)}</span>`;
  };

  const rows = items
    .map((it) => {
      const p = it.plan || {};
      const mc = it.timemachine?.mc;
      const hist = it.timemachine?.history || it.history;
      const last = it.last || {};
      const orr = it.opening_range || {};
      const trigInfo = it.trigger
        ? `${esc(it.trigger.time)} · ${fmtPrice(it.trigger.price, it.currency)}`
        : orr.high != null
          ? `ORH $${Number(orr.high).toFixed(2)} (${last.vs_level_pct != null ? fmtPct(last.vs_level_pct) : "--"})`
          : esc(it.entry_reason || "--");
      const tmOdds = mc
        ? `<span class="pos">${(mc.p_target * 100).toFixed(1)}%</span> / <span class="neg">${(mc.p_stop * 100).toFixed(1)}%</span>`
        : `<span class="muted">--</span>`;
      const avgR = mc?.avg_R != null
        ? `<span class="${mc.avg_R >= 0 ? "pos" : "neg"}">${mc.avg_R >= 0 ? "+" : ""}${mc.avg_R.toFixed(3)}R</span>`
        : `<span class="muted">--</span>`;
      const histStr = hist?.triggered
        ? `${hist.target}/${hist.triggered} (${hist.avg_R != null ? (hist.avg_R >= 0 ? "+" : "") + hist.avg_R.toFixed(2) + "R" : "--"})`
        : hist?.sessions
          ? `0/${hist.sessions}`
          : "--";
      return `<tr class="clickable" data-p23-sym="${esc(it.symbol)}">
        <td>
          <div class="ticker-cell">
            <span><span class="sym">${esc(it.symbol)}</span> <span class="sub-tag">${esc(it.category || "")}</span></span>
            <span class="comp-name">${esc(it.company || it.symbol)}</span>
          </div>
        </td>
        <td>${statusBadge(it.entry_status)}<div class="sub-tag" style="margin-top:3px">${trigInfo}</div></td>
        <td class="num">${p.entry != null ? fmtPrice(p.entry, it.currency) : "--"}${p.projected ? ' <span class="sub-tag">(proj)</span>' : ""}</td>
        <td class="num">${p.stop != null ? fmtPrice(p.stop, it.currency) : "--"}</td>
        <td class="num">${p.target != null ? fmtPrice(p.target, it.currency) : "--"}</td>
        <td class="num">${tmOdds}</td>
        <td class="num">${avgR}</td>
        <td>${verdictBadge(it)}</td>
        <td class="num">${esc(histStr)}</td>
      </tr>`;
    })
    .join("");

  const skipped = p23.skipped_non_us || [];
  const skipRows = skipped
    .map(
      (s) => `<tr>
        <td><span class="sym">${esc(s.symbol)}</span> <span class="muted">${esc(s.company || "")}</span></td>
        <td><span class="badge b-cat">${esc(s.exchange || "--")} · ${esc(s.currency || "--")}</span></td>
        <td>${renderSetupBadges(s.setups)}</td>
        <td class="muted">${esc(s.reason)}</td>
      </tr>`
    )
    .join("");

  return `
    <div class="disclaimer" style="margin-top:0;margin-bottom:14px">
      <strong>Intraday ORB &amp; Odds (${esc(p23.ny_time || p23.date)}):</strong>
      ${c.us_candidates ?? 0} US <strong>EOD Screener</strong> hits evaluated (15m ORB, <code>or-mid</code> stop, <code>2R</code> target, 10,000 Monte Carlo paths + 200-day history).
      <strong>${c.triggered ?? 0}</strong> triggered, <strong>${c.timemachine_ready ?? 0}</strong> Time Machine simulations, <strong>${c.history_ready ?? 0}</strong> 200d historical backtests. Click any row for fan chart &amp; trade history.
    </div>
    <div class="toolbar">
      <label class="filter-group">
        <span class="filter-label">Status</span>
        <select class="select-input" id="p23FilterSelect">${p23Options}</select>
      </label>
      <span class="count-pill">${items.length} / ${p23.items.length}</span>
    </div>
    <div class="panel" style="margin-bottom:16px">
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Symbol / Company</th>
              <th>Entry Status &amp; Trigger</th>
              <th class="num">Entry</th>
              <th class="num">Stop (or-mid)</th>
              <th class="num">Target (2R)</th>
              <th class="num">TM Tgt / Stp</th>
              <th class="num">TM Avg R</th>
              <th>Time Machine Verdict</th>
              <th class="num">200d ORB Hist</th>
            </tr>
          </thead>
          <tbody>${rows || `<tr><td colspan="9" class="muted" style="text-align:center;padding:24px;">No items match filter.</td></tr>`}</tbody>
        </table>
      </div>
    </div>
    ${skipped.length ? `<details class="collapsible-panel">
      <summary>Non-US EOD Screener Hits Excluded from NYSE Intraday (${skipped.length})</summary>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Company</th><th>Exchange</th><th>EOD Setups</th><th>Reason</th></tr></thead>
          <tbody>${skipRows}</tbody>
        </table>
      </div>
    </details>` : ""}
  `;
}

function openPhase23Drawer(sym, fromHistory = false) {
  const it = (DATA.phase23?.items || []).find((x) => x.symbol === sym);
  if (!it) return;
  const p = it.plan || {};
  const tm = it.timemachine;
  const mc = tm?.mc;
  const hist = tm?.history || it.history;
  const orr = it.opening_range || {};

  let mcHtml = it.error
    ? `<div class="tm-verdict-box"><strong>Time Machine Note:</strong> ${esc(it.error)}</div>`
    : `<div class="muted" style="margin-top:8px">Monte Carlo (10,000 replays) runs automatically once the 15-minute ORB entry triggers intraday.</div>`;
  if (mc) {
    const pt = (mc.p_target * 100).toFixed(1);
    const pn = (mc.p_neither * 100).toFixed(1);
    const ps = (mc.p_stop * 100).toFixed(1);
    const pg = (mc.p_green * 100).toFixed(1);
    mcHtml = `
      <div class="tm-chart-box">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;flex-wrap:wrap;gap:8px">
          <strong>Time Machine Fan Chart (${mc.replays.toLocaleString()} paths · ${mc.pool_sessions} sessions, ${esc(mc.pool_from)} to ${esc(mc.pool_to)})</strong>
          <span class="sub-tag">seed ${mc.seed} · until ${esc(mc.until)} ET</span>
        </div>
        ${tmFanChartSVG(tm)}
        <div class="tm-bar">
          <div class="tm-bar-target" style="width:${pt}%"></div>
          <div class="tm-bar-neither" style="width:${pn}%"></div>
          <div class="tm-bar-stop" style="width:${ps}%"></div>
        </div>
        <div class="tm-legend">
          <span><i class="tm-dot" style="background:var(--green)"></i>Target first ${pt}%</span>
          <span><i class="tm-dot" style="background:#64748b"></i>Neither ${pn}%</span>
          <span><i class="tm-dot" style="background:var(--red)"></i>Stop first ${ps}%</span>
          <span>Green at close: <strong>${pg}%</strong></span>
          <span>Avg R: <strong class="${mc.avg_R >= 0 ? "pos" : "neg"}">${mc.avg_R >= 0 ? "+" : ""}${mc.avg_R.toFixed(3)}R</strong></span>
        </div>
        <div class="muted" style="font-size:12px;margin-top:6px;font-family:var(--mono)">
          Price at ${esc(mc.until)} ET — P5: $${Number(mc.p5_close).toFixed(2)} · Median: $${Number(mc.median_close).toFixed(2)} · P95: $${Number(mc.p95_close).toFixed(2)}
        </div>
      </div>
      <div class="tm-verdict-box">
        <div><strong>Verdict:</strong> ${esc(tm.verdict)}</div>
        ${(tm.verdict_notes || []).map((n) => `<div class="muted" style="margin-top:4px">${esc(n)}</div>`).join("")}
      </div>
    `;
  }

  const histTrades = hist?.trades || [];
  const histHtml = hist?.sessions
    ? `<div class="section-title">200-Day Historical ORB Backtest (${hist.triggered}/${hist.sessions} sessions fired · ${hist.target} target, ${hist.stop} stop, ${hist.close} close · Avg R ${hist.avg_R != null ? (hist.avg_R >= 0 ? "+" : "") + hist.avg_R.toFixed(3) : "--"})</div>
       <div class="panel"><div class="table-wrap"><table>
         <thead><tr><th>Date</th><th>Trigger</th><th class="num">Entry</th><th class="num">Stop</th><th class="num">Target</th><th>Outcome</th><th class="num">R</th></tr></thead>
         <tbody>
           ${histTrades.slice().reverse().slice(0, 25).map((tr) => `<tr>
             <td class="num">${esc(tr.date)}</td>
             <td>${esc(tr.time)}</td>
             <td class="num">$${Number(tr.entry).toFixed(2)}</td>
             <td class="num">$${Number(tr.stop).toFixed(2)}</td>
             <td class="num">$${Number(tr.target).toFixed(2)}</td>
             <td><span class="badge ${tr.outcome === "target" ? "b-green" : tr.outcome === "stop" ? "b-red" : "b-cat"}">${esc(tr.outcome)}</span></td>
             <td class="num ${tr.R >= 0 ? "pos" : "neg"}">${tr.R >= 0 ? "+" : ""}${Number(tr.R).toFixed(2)}R</td>
           </tr>`).join("") || `<tr><td colspan="7" class="muted">Rule did not fire in past sessions.</td></tr>`}
         </tbody>
       </table></div></div>`
    : "";

  document.getElementById("drawerBody").innerHTML = `
    <div class="drawer-head">
      <div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <span class="sym" style="font-size:20px">${esc(it.symbol)}</span>
          <span class="badge b-cat">${esc(it.category || "--")}</span>
          <span class="badge ${it.entry_status === "triggered" ? "b-green" : "b-blue"}">${esc(it.entry_status.toUpperCase())}</span>
        </div>
        <div style="font-size:16px;font-weight:600;margin-top:4px">${esc(it.company || it.symbol)}</div>
        <div class="muted" style="font-size:12px">${esc(it.entry_reason || "")}</div>
      </div>
      <div class="drawer-actions">
        ${p.entry != null && p.stop != null && p.target != null ? `<button type="button" class="paper-btn paper-btn-primary" data-stage-paper="${esc(it.symbol)}">Stage Paper Order →</button>` : ""}
        <button type="button" class="close-btn" id="backDrawer">← Back</button>
        <button type="button" class="close-btn" id="closeDrawer">Close ✕</button>
      </div>
    </div>

    <div class="stat-grid">
      <div class="stat-box"><div class="k">Entry ${p.projected ? "(Proj)" : ""}</div><div class="v">${p.entry != null ? fmtPrice(p.entry, it.currency) : "--"}</div></div>
      <div class="stat-box"><div class="k">Stop (or-mid)</div><div class="v neg">${p.stop != null ? fmtPrice(p.stop, it.currency) : "--"}</div></div>
      <div class="stat-box"><div class="k">Target (2R)</div><div class="v pos">${p.target != null ? fmtPrice(p.target, it.currency) : "--"}</div></div>
      <div class="stat-box"><div class="k">Risk / Share</div><div class="v">${p.risk_per_share != null ? fmtPrice(p.risk_per_share, it.currency) : "--"}</div></div>
      <div class="stat-box"><div class="k">OR High / Low</div><div class="v" style="font-size:13px">${orr.high != null ? `$${Number(orr.high).toFixed(2)} / $${Number(orr.low).toFixed(2)}` : "--"}</div></div>
      <div class="stat-box"><div class="k">Flat By</div><div class="v">${esc(p.flat_by || "15:55")} ET</div></div>
    </div>

    ${(() => {
      const candleItem = findCandleResult(it.symbol);
      return candleItem ? `<div class="section-title">Trigger Audit — Breakout Bar Anatomy (candle.py)</div>${renderCandleVisualCard(candleItem)}` : "";
    })()}

    ${mcHtml}
    ${histHtml}
  `;
  openDrawerWithHistory("p23:" + it.symbol, fromHistory);
  bindDrawerHeaderActions();
  const stageBtn = document.querySelector("[data-stage-paper]");
  if (stageBtn) {
    stageBtn.onclick = () => stagePaperOrderFromPhase23(stageBtn.dataset.stagePaper);
  }
}

function getGhToken() {
  return (sessionStorage.getItem(GH_PAT_KEY) || "").trim();
}

async function fetchPaperAccountFresh() {
  const token = getGhToken();
  if (token) {
    try {
      const apiUrl = `https://api.github.com/repos/${GH_OWNER}/${GH_REPO}/contents/Day-Trader_Dashboard/data/paper_account.json?ref=master&t=${Date.now()}`;
      const res = await fetch(apiUrl, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github.raw+json",
        },
        cache: "no-store",
      });
      if (res.ok) {
        paperAccountData = await res.json();
        return paperAccountData;
      }
    } catch {
      // Fall back to static Pages URL below
    }
  }
  const pa = await loadOptionalJson("./data/paper_account.json");
  if (pa) paperAccountData = pa;
  return paperAccountData;
}

function stagePaperOrderFromPhase23(sym) {
  const items = DATA?.phase23?.items || [];
  const it = items.find((x) => String(x.symbol).toUpperCase() === String(sym || "").toUpperCase());
  const p = it?.plan || {};
  PAPER_DRAFT = {
    symbol: (it?.symbol || sym || "").toUpperCase(),
    orderType: "market",
    entry: p.entry != null ? Number(p.entry).toFixed(2) : "",
    limitPrice: "",
    stop: p.stop != null ? Number(p.stop).toFixed(2) : "",
    target: p.target != null ? Number(p.target).toFixed(2) : "",
    qty: "",
    confirm: "",
  };
  setDrawerOpen(false);
  selectTab("paper", true);
}

function computePaperSizing(draft, cfg, acctCash) {
  const c = cfg || {};
  const budget = Number(c.budget || 5000);
  const bufPct = Number(c.cash_buffer_pct ?? 10);
  const maxLossUsd = Number(c.max_loss_per_trade_usd ?? 50);
  const maxPosPct = Number(c.max_position_pct ?? 75);
  const maxOrderUsd = Number(c.max_order_usd ?? 4000);
  const minOrderUsd = Number(c.min_order_usd ?? 5);
  const minRR = Number(c.min_reward_risk ?? 1.0);

  const sym = String(draft.symbol || "").trim().toUpperCase();
  const entryPlan = Number(draft.entry);
  const stop = Number(draft.stop);
  const target = Number(draft.target);
  const limitVal = draft.orderType === "limit" && draft.limitPrice !== "" ? Number(draft.limitPrice) : null;
  const ref = limitVal && limitVal > 0 ? Math.round(limitVal * 100) / 100 : Math.round(entryPlan * 100) / 100;
  const stopR = Math.round(stop * 100) / 100;
  const targetR = Math.round(target * 100) / 100;

  if (!sym) return { ok: false, error: "Enter a US ticker symbol (e.g. SHOP)." };
  if (!(ref > 0) || !(stopR > 0) || !(targetR > 0)) {
    return { ok: false, error: "Enter positive Entry, Stop Loss, and Take Profit prices." };
  }
  if (stopR >= ref) return { ok: false, error: `Stop ($${stopR.toFixed(2)}) must be below Entry ($${ref.toFixed(2)}).` };
  if (targetR <= ref) return { ok: false, error: `Target ($${targetR.toFixed(2)}) must be above Entry ($${ref.toFixed(2)}).` };

  const riskC = Math.round((ref - stopR) * 100);
  const rewardC = Math.round((targetR - ref) * 100);
  const risk = riskC / 100;
  const rr = rewardC / riskC;

  const cashBuffer = Math.round(budget * bufPct) / 100;
  let available = budget - cashBuffer;
  if (acctCash != null && Number.isFinite(Number(acctCash)) && Number(acctCash) - cashBuffer < available) {
    available = Math.max(0, Number(acctCash) - cashBuffer);
  }
  const sharesFor = (usd, per) => (per > 0 ? Math.max(0, Math.floor((usd + 1e-9) / per)) : 0);
  const capUsd = Math.round(budget * maxPosPct) / 100;
  const limits = [
    { name: "max loss", shares: sharesFor(maxLossUsd, risk), detail: `$${maxLossUsd} / $${risk.toFixed(2)} risk` },
    { name: "position cap", shares: sharesFor(capUsd, ref), detail: `${maxPosPct}% of $${budget.toLocaleString()} ($${capUsd.toLocaleString()}) / $${ref.toFixed(2)}` },
    { name: "max order", shares: sharesFor(maxOrderUsd, ref), detail: `$${maxOrderUsd.toLocaleString()} / $${ref.toFixed(2)}` },
    { name: "cash buffer", shares: sharesFor(available, ref), detail: `$${available.toLocaleString()} avail / $${ref.toFixed(2)}` },
  ];
  const autoQty = Math.min(...limits.map((l) => l.shares));
  const bound = limits.find((l) => l.shares === autoQty)?.name || "max loss";
  const overrideQty = draft.qty !== "" && Number(draft.qty) > 0 ? Math.floor(Number(draft.qty)) : null;
  const qty = overrideQty ?? autoQty;
  const cost = Math.round(qty * ref * 100) / 100;
  const maxLoss = Math.round(qty * riskC) / 100;

  let error = null;
  if (qty <= 0) error = `Sized to 0 shares (bound by ${bound}). Stop is too wide for $${maxLossUsd} max loss or price exceeds order cap.`;
  else if (rr < minRR - 1e-9) error = `Reward:Risk ${rr.toFixed(2)} is below minimum ${minRR}.`;
  else if (cost < minOrderUsd) error = `Order value $${cost.toFixed(2)} is below $${minOrderUsd} minimum.`;
  else if (maxLoss > maxLossUsd + 0.005) error = `Qty override ${qty} risks $${maxLoss.toFixed(2)}, above $${maxLossUsd} max loss per trade (check.py will block).`;
  else if (cost > maxOrderUsd + 0.005) error = `Order value $${cost.toFixed(2)} exceeds $${maxOrderUsd} max order (check.py will block).`;

  return {
    ok: !error,
    error,
    sym,
    ref,
    stopR,
    targetR,
    risk,
    rr,
    limits,
    bound,
    autoQty,
    qty,
    cost,
    maxLoss,
  };
}

function renderPaperSizingHtml(sz) {
  if (!sz.limits) {
    return `<div class="muted">${esc(sz.error || "Enter order details to preview sizing.")}</div>`;
  }
  const limRows = sz.limits.map((l) => {
    const isB = l.name === sz.bound;
    return `<div class="paper-limit-row" style="${isB ? "color:#38bdf8;font-weight:700" : "color:var(--muted)"}">
      <span>${esc(l.name)}${isB ? " ← binds" : ""}</span>
      <span>${esc(l.detail)} → <b>${l.shares}</b> sh</span>
    </div>`;
  }).join("");
  const msgHtml = sz.error
    ? `<div style="margin-top:8px;color:#f87171;font-weight:600">${esc(sz.error)}</div>`
    : `<div style="margin-top:8px;color:#34d399;font-weight:600">Preview: BUY ${sz.qty} ${esc(sz.sym)} ($${sz.cost.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}) · Max Loss $${sz.maxLoss.toFixed(2)} · ${sz.rr.toFixed(2)}R</div>`;
  return `${limRows}${msgHtml}`;
}

function updatePaperSizingBox() {
  const box = document.getElementById("paperSizingBox");
  const sz = computePaperSizing(PAPER_DRAFT, traderConfigData, paperAccountData?.account?.cash);
  if (box) box.innerHTML = renderPaperSizingHtml(sz);
  const submitBtn = document.getElementById("paperSubmitBtn");
  if (submitBtn) {
    const hasTok = Boolean(getGhToken());
    const confirmed = String(PAPER_DRAFT.confirm || "").trim().toUpperCase() === "YES";
    submitBtn.disabled = !hasTok || !confirmed || !sz.sym || !(sz.ref > 0) || !(sz.stopR > 0) || !(sz.targetR > 0);
  }
}

async function dispatchPaperWorkflow(inputs) {
  const token = getGhToken();
  if (!token) {
    PAPER_WF_STATUS = { state: "error", msg: "Save your GitHub Fine-Grained Token (Actions: Read & Write) first.", runUrl: "" };
    render();
    return;
  }
  if (PAPER_POLL_TIMER) {
    clearTimeout(PAPER_POLL_TIMER);
    PAPER_POLL_TIMER = null;
  }
  const startedAt = Date.now() - 8000;
  PAPER_WF_STATUS = { state: "running", msg: `Dispatching ${inputs.action} to GitHub Actions...`, runUrl: "" };
  render();

  try {
    const dispUrl = `https://api.github.com/repos/${GH_OWNER}/${GH_REPO}/actions/workflows/${PAPER_WORKFLOW_FILE}/dispatches`;
    const res = await fetch(dispUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ ref: "master", inputs }),
    });
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`GitHub dispatch HTTP ${res.status}: ${txt.slice(0, 200)}`);
    }
    PAPER_WF_STATUS = { state: "running", msg: "Workflow queued on GitHub Actions (~20–40s)...", runUrl: `https://github.com/${GH_OWNER}/${GH_REPO}/actions/workflows/${PAPER_WORKFLOW_FILE}` };
    render();
    pollPaperWorkflowRun(startedAt, 0);
  } catch (err) {
    PAPER_WF_STATUS = { state: "error", msg: String(err.message || err), runUrl: "" };
    render();
  }
}

async function pollPaperWorkflowRun(startedAt, attempt) {
  const token = getGhToken();
  if (!token || attempt > 45) {
    if (attempt > 45) {
      PAPER_WF_STATUS = { state: "error", msg: "Timed out waiting for workflow completion. Check GitHub Actions tab.", runUrl: `https://github.com/${GH_OWNER}/${GH_REPO}/actions` };
      render();
    }
    return;
  }
  try {
    const runsUrl = `https://api.github.com/repos/${GH_OWNER}/${GH_REPO}/actions/workflows/${PAPER_WORKFLOW_FILE}/runs?event=workflow_dispatch&per_page=5&t=${Date.now()}`;
    const res = await fetch(runsUrl, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
      cache: "no-store",
    });
    if (res.ok) {
      const doc = await res.json();
      const run = (doc.workflow_runs || []).find((r) => Date.parse(r.created_at) >= startedAt);
      if (run) {
        if (run.status === "completed") {
          await fetchPaperAccountFresh();
          const ok = run.conclusion === "success";
          PAPER_WF_STATUS = {
            state: ok ? "done" : "error",
            msg: ok ? "GitHub Actions completed and synced paper_account.json." : `Workflow finished with conclusion: ${run.conclusion}`,
            runUrl: run.html_url,
          };
          PAPER_DRAFT.confirm = "";
          render();
          return;
        }
        PAPER_WF_STATUS = {
          state: "running",
          msg: `GitHub Actions status: ${run.status}...`,
          runUrl: run.html_url,
        };
        if (ACTIVE_TAB === "paper") render();
      }
    }
  } catch {
    // Retry on next poll
  }
  PAPER_POLL_TIMER = setTimeout(() => pollPaperWorkflowRun(startedAt, attempt + 1), 4000);
}

function renderPaper() {
  const pa = paperAccountData || {};
  const acct = pa.account || {};
  const positions = pa.positions || [];
  const orders = pa.orders || [];
  const risk = pa.risk_today || {};
  const last = pa.last_action;
  const hasToken = Boolean(getGhToken());

  const p23Items = (DATA?.phase23?.items || []).filter((x) => x.plan && x.plan.entry && x.plan.stop && x.plan.target);
  const setupOpts = p23Items.map((it) => {
    const avgR = it.timemachine?.mc?.avg_R;
    const cdl = findCandleResult(it.symbol)?.verdict || "--";
    const rTxt = avgR != null ? ` · avg ${avgR >= 0 ? "+" : ""}${Number(avgR).toFixed(3)}R` : "";
    return `<option value="${esc(it.symbol)}" ${PAPER_DRAFT.symbol === it.symbol ? "selected" : ""}>${esc(it.symbol)} [${esc(it.entry_status)}] Entry $${Number(it.plan.entry).toFixed(2)} · Candle ${esc(cdl)}${rTxt}</option>`;
  }).join("");

  const sz = computePaperSizing(PAPER_DRAFT, traderConfigData, acct.cash);

  let wfBanner = "";
  if (PAPER_WF_STATUS) {
    const cls = PAPER_WF_STATUS.state === "done" ? "ok" : PAPER_WF_STATUS.state === "error" ? "err" : "warn";
    wfBanner = `<div class="paper-banner ${cls}">
      <strong>Workflow:</strong> ${esc(PAPER_WF_STATUS.msg)}
      ${PAPER_WF_STATUS.runUrl ? ` · <a href="${esc(PAPER_WF_STATUS.runUrl)}" target="_blank" rel="noopener">View Run ↗</a>` : ""}
    </div>`;
  }

  let lastBanner = "";
  if (last) {
    const isOk = last.status === "placed" || last.status === "canceled";
    const cls = isOk ? "ok" : "err";
    const detail = last.reasons?.length
      ? last.reasons.join("; ")
      : last.broker_id
        ? `Broker ID ${last.broker_id} (${last.broker_status || "accepted"})${last.max_loss != null ? ` · Max Loss $${last.max_loss}` : ""}`
        : (last.canceled_ids ? `Canceled ${last.canceled_ids.length} order(s)` : "");
    lastBanner = `<div class="paper-banner ${cls}">
      <strong>Last Action (${esc((last.at || "").slice(0, 19).replace("T", " "))} UTC):</strong>
      <span class="badge ${isOk ? "b-green" : "b-red"}">${esc(String(last.status || "").toUpperCase())}</span>
      ${esc(last.action || "")} ${esc(last.symbol || "")} ${detail ? `— ${esc(detail)}` : ""}
    </div>`;
  }

  const posRows = positions.length
    ? positions.map((p) => {
        const pl = p.unrealized_pl;
        const plCls = pl == null ? "muted" : pl >= 0 ? "pos" : "neg";
        return `<tr>
          <td><b>${esc(p.symbol)}</b></td>
          <td class="num">${esc(String(p.qty ?? "--"))}</td>
          <td class="num">${fmtMoney(p.avg_entry_price)}</td>
          <td class="num">${fmtMoney(p.current_price)}</td>
          <td class="num">${fmtMoney(p.market_value)}</td>
          <td class="num ${plCls}">${fmtMoneySigned(pl)}${p.unrealized_plpc != null ? ` (${p.unrealized_plpc >= 0 ? "+" : ""}${Number(p.unrealized_plpc).toFixed(2)}%)` : ""}</td>
          <td class="num"><button type="button" class="paper-btn paper-btn-danger" data-paper-flatten="${esc(p.symbol)}" ${hasToken ? "" : "disabled"}>Flatten</button></td>
        </tr>`;
      }).join("")
    : `<tr><td colspan="7" class="muted">No open Alpaca Paper positions.</td></tr>`;

  const ordRows = orders.length
    ? orders.slice(0, 15).map((o) => {
        const legs = (o.legs || []).map((lg) => {
          if (lg.stop_price != null) return `SL $${Number(lg.stop_price).toFixed(2)} (${lg.status})`;
          if (lg.limit_price != null) return `TP $${Number(lg.limit_price).toFixed(2)} (${lg.status})`;
          return `${lg.type} (${lg.status})`;
        }).join(" · ");
        const canCancel = ["new", "accepted", "held", "partially_filled", "pending_new", "accepted_for_bidding"].includes(String(o.status || "").toLowerCase());
        return `<tr>
          <td><b>${esc(o.symbol)}</b></td>
          <td>${esc(String(o.side || "").toUpperCase())} ${esc(String(o.qty ?? ""))}</td>
          <td>${esc(o.type || "")}${o.limit_price != null ? ` @$${Number(o.limit_price).toFixed(2)}` : ""}</td>
          <td><span class="badge ${o.status === "filled" ? "b-green" : o.status === "canceled" ? "b-cat" : "b-blue"}">${esc(o.status || "")}</span></td>
          <td class="muted" style="font-size:12px">${esc(legs || (o.filled_avg_price != null ? `Filled @$${Number(o.filled_avg_price).toFixed(2)}` : "--"))}</td>
          <td class="num">${canCancel ? `<button type="button" class="paper-btn paper-btn-danger" data-paper-cancel="${esc(o.id)}" ${hasToken ? "" : "disabled"}>Cancel</button>` : "--"}</td>
        </tr>`;
      }).join("")
    : `<tr><td colspan="6" class="muted">No Alpaca Paper orders yet.</td></tr>`;

  return `
    <div class="stat-grid" style="margin-bottom:14px">
      <div class="stat-box"><div class="k">Alpaca Paper Account</div><div class="v">${esc(acct.account_number || "Not Synced")}</div><div class="sub-tag">${esc(acct.status || "--")} · Updated ${esc((pa.updated_at || "--").slice(0, 16).replace("T", " "))}</div></div>
      <div class="stat-box"><div class="k">Paper Cash</div><div class="v">${fmtMoney(acct.cash)}</div><div class="sub-tag">Buying Power ${fmtMoney(acct.buying_power)}</div></div>
      <div class="stat-box"><div class="k">Paper Equity</div><div class="v">${fmtMoney(acct.equity)}</div><div class="sub-tag">Last Equity ${fmtMoney(acct.last_equity)}</div></div>
      <div class="stat-box"><div class="k">Daily Trades (${esc(risk.date || "today")})</div><div class="v">${risk.trades_used ?? 0} / ${risk.max_trades_per_day ?? 3}</div><div class="sub-tag">Orders ${risk.orders_used ?? 0} / ${risk.max_orders_per_day ?? 10}</div></div>
      <div class="stat-box"><div class="k">Daily Risk Used</div><div class="v">${fmtMoney(risk.daily_loss_used ?? 0)} / ${fmtMoney(risk.max_daily_loss_usd ?? 150)}</div><div class="sub-tag">Budget $${Number(traderConfigData?.budget || 5000).toLocaleString()} · Max Loss $${Number(traderConfigData?.max_loss_per_trade_usd || 50)}</div></div>
    </div>

    <div class="paper-toolbar">
      <div class="paper-token-row">
        <span style="font-weight:600;font-size:12px">GitHub Actions Token (Session Only):</span>
        <input id="paperGhTokenInput" type="password" class="paper-input" style="flex:1 1 220px" placeholder="${hasToken ? "Token saved in this browser session (enter new to replace)" : "Paste fine-grained PAT (Actions: Read & Write on this repo)"}" />
        <button type="button" class="paper-btn paper-btn-primary" id="paperSaveTokenBtn">Save Token</button>
        ${hasToken ? `<button type="button" class="paper-btn" id="paperClearTokenBtn">Clear</button>` : ""}
        <span class="badge ${hasToken ? "b-green" : "b-amber"}">${hasToken ? "Session Ready" : "Token Needed"}</span>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button type="button" class="paper-btn" id="paperSyncBtn" ${hasToken ? "" : "disabled"}>Sync Alpaca Paper</button>
        <button type="button" class="paper-btn" id="paperRefreshBtn">Refresh Data</button>
      </div>
    </div>

    ${wfBanner}
    ${lastBanner}

    <div class="paper-grid">
      <section class="card">
        <h2 style="margin-top:0">Paper Bracket Order Ticket</h2>
        <p class="muted" style="font-size:12px;margin-top:-4px">Previewed locally via <code>size.py</code> rules, then verified by <code>check.py</code> inside GitHub Actions before hitting <code>paper-api.alpaca.markets</code>.</p>
        <div class="paper-form-grid">
          <div class="paper-field full">
            <label for="paperSetupSelect">Pre-fill from Today's ORB Setups</label>
            <select id="paperSetupSelect" class="paper-input">
              <option value="">-- Select a setup or enter manually --</option>
              ${setupOpts}
            </select>
          </div>
          <div class="paper-field">
            <label for="paperSymInput">Symbol (US)</label>
            <input id="paperSymInput" class="paper-input" value="${esc(PAPER_DRAFT.symbol)}" placeholder="e.g. SHOP" />
          </div>
          <div class="paper-field">
            <label for="paperTypeSelect">Order Type</label>
            <select id="paperTypeSelect" class="paper-input">
              <option value="market" ${PAPER_DRAFT.orderType === "market" ? "selected" : ""}>Market (Day Bracket)</option>
              <option value="limit" ${PAPER_DRAFT.orderType === "limit" ? "selected" : ""}>Limit (Day Bracket)</option>
            </select>
          </div>
          <div class="paper-field">
            <label for="paperEntryInput">Plan Entry ($)</label>
            <input id="paperEntryInput" type="number" step="0.01" class="paper-input" value="${esc(PAPER_DRAFT.entry)}" placeholder="179.53" />
          </div>
          <div class="paper-field">
            <label for="paperLimitInput">Limit Price (if Limit)</label>
            <input id="paperLimitInput" type="number" step="0.01" class="paper-input" value="${esc(PAPER_DRAFT.limitPrice)}" placeholder="Optional" ${PAPER_DRAFT.orderType === "limit" ? "" : "disabled"} />
          </div>
          <div class="paper-field">
            <label for="paperStopInput">Stop Loss ($)</label>
            <input id="paperStopInput" type="number" step="0.01" class="paper-input" value="${esc(PAPER_DRAFT.stop)}" placeholder="178.28" />
          </div>
          <div class="paper-field">
            <label for="paperTargetInput">Take Profit 2R ($)</label>
            <input id="paperTargetInput" type="number" step="0.01" class="paper-input" value="${esc(PAPER_DRAFT.target)}" placeholder="182.03" />
          </div>
          <div class="paper-field">
            <label for="paperQtyInput">Qty Override (blank = auto)</label>
            <input id="paperQtyInput" type="number" step="1" min="0" class="paper-input" value="${esc(PAPER_DRAFT.qty)}" placeholder="Auto (${sz.autoQty ?? "--"})" />
          </div>
          <div class="paper-field">
            <label for="paperConfirmInput">Type YES to Authorize</label>
            <input id="paperConfirmInput" class="paper-input" value="${esc(PAPER_DRAFT.confirm)}" placeholder="YES" />
          </div>
        </div>

        <div class="paper-sizing-box" id="paperSizingBox">${renderPaperSizingHtml(sz)}</div>

        <div style="margin-top:12px;display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <button type="button" class="paper-btn paper-btn-primary" id="paperSubmitBtn" ${!hasToken || String(PAPER_DRAFT.confirm || "").trim().toUpperCase() !== "YES" || !sz.sym || !(sz.ref > 0) || !(sz.stopR > 0) || !(sz.targetR > 0) ? "disabled" : ""}>Submit Paper Bracket Order</button>
          <span class="muted" style="font-size:11px">Runs server-side <code>check.py</code> (09:45–15:30 ET window, $50 max loss) in GitHub Actions.</span>
        </div>
      </section>

      <div style="display:flex;flex-direction:column;gap:16px">
        <section class="panel">
          <div style="padding:12px 16px;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;align-items:center">
            <strong>Open Alpaca Paper Positions (${positions.length})</strong>
            <span class="muted" style="font-size:12px">Flat-by ${esc(traderConfigData?.flat_by || "15:55")} ET</span>
          </div>
          <div class="table-wrap"><table>
            <thead><tr><th>Symbol</th><th class="num">Qty</th><th class="num">Avg</th><th class="num">Price</th><th class="num">Value</th><th class="num">Unrealized P&amp;L</th><th class="num">Action</th></tr></thead>
            <tbody>${posRows}</tbody>
          </table></div>
        </section>

        <section class="panel">
          <div style="padding:12px 16px;border-bottom:1px solid var(--border)">
            <strong>Recent Paper Orders (${orders.length})</strong>
          </div>
          <div class="table-wrap"><table>
            <thead><tr><th>Symbol</th><th>Side / Qty</th><th>Type</th><th>Status</th><th>Legs / Fill</th><th class="num">Action</th></tr></thead>
            <tbody>${ordRows}</tbody>
          </table></div>
        </section>
      </div>
    </div>
  `;
}

function bindSearchInput(id, onUpdate) {
  const el = document.getElementById(id);
  if (!el) return;
  el.oninput = (e) => {
    const pos = e.target.selectionStart;
    onUpdate(e.target.value);
    render();
    const again = document.getElementById(id);
    if (again) {
      again.focus();
      again.setSelectionRange(pos, pos);
    }
  };
}

function render() {
  const main = document.getElementById("mainView");
  if (ACTIVE_TAB === "overview") main.innerHTML = renderOverview();
  else if (ACTIVE_TAB === "portfolio") main.innerHTML = renderPortfolio();
  else if (ACTIVE_TAB === "paper") main.innerHTML = renderPaper();
  else if (ACTIVE_TAB === "scanner") main.innerHTML = renderScanner();
  else if (ACTIVE_TAB === "phase23") main.innerHTML = renderPhase23();
  else if (ACTIVE_TAB === "candle") {
    renderCandleTab(main);
    return;
  }
  else if (ACTIVE_TAB === "news") main.innerHTML = renderNews();
  else if (ACTIVE_TAB === "analyst") main.innerHTML = renderAnalyst();
  else if (ACTIVE_TAB === "pelosi") main.innerHTML = renderPelosi();
  else if (ACTIVE_TAB === "files") main.innerHTML = renderFiles();
  else if (ACTIVE_TAB === "guide") main.innerHTML = renderGuide();

  // Bind dynamic dropdowns & events
  const catSel = document.getElementById("catSelect");
  if (catSel) {
    catSel.onchange = (e) => {
      ACTIVE_CAT = e.target.value;
      render();
    };
  }
  const chipSel = document.getElementById("chipSelect");
  if (chipSel) {
    chipSel.onchange = (e) => {
      FILTER_CHIP = e.target.value;
      render();
    };
  }
  const sortSel = document.getElementById("sortSelect");
  if (sortSel) {
    sortSel.onchange = (e) => {
      const v = e.target.value;
      if (v === "default") {
        SORT_KEY = "default";
        SORT_DIR = "desc";
      } else {
        const [k, d] = v.split(":");
        SORT_KEY = k;
        SORT_DIR = d || "desc";
      }
      render();
    };
  }
  const overviewReset = document.getElementById("overviewResetBtn");
  if (overviewReset) {
    overviewReset.onclick = () => {
      ACTIVE_CAT = "ALL";
      FILTER_CHIP = "all";
      SEARCH_Q = "";
      SORT_KEY = "default";
      SORT_DIR = "desc";
      render();
    };
  }
  const scannerViewSel = document.getElementById("scannerViewSelect");
  if (scannerViewSel) {
    scannerViewSel.onchange = (e) => {
      SCANNER_VIEW = e.target.value;
      render();
    };
  }
  const scannerSetupSel = document.getElementById("scannerSetupSelect");
  if (scannerSetupSel) {
    scannerSetupSel.onchange = (e) => {
      SCANNER_SETUP = e.target.value;
      render();
    };
  }
  const newsTagSel = document.getElementById("newsTagSelect");
  if (newsTagSel) {
    newsTagSel.onchange = (e) => {
      NEWS_TAG = e.target.value;
      render();
    };
  }
  const newsReset = document.getElementById("newsResetBtn");
  if (newsReset) {
    newsReset.onclick = () => {
      NEWS_TAG = "all";
      NEWS_SEARCH = "";
      render();
    };
  }
  const analystCatSel = document.getElementById("analystCatSelect");
  if (analystCatSel) {
    analystCatSel.onchange = (e) => {
      ANALYST_CAT = e.target.value;
      render();
    };
  }
  const analystReset = document.getElementById("analystResetBtn");
  if (analystReset) {
    analystReset.onclick = () => {
      ANALYST_CAT = "ALL";
      ANALYST_SEARCH = "";
      render();
    };
  }
  const pelosiViewSel = document.getElementById("pelosiViewSelect");
  if (pelosiViewSel) {
    pelosiViewSel.onchange = (e) => {
      PELOSI_VIEW = e.target.value;
      render();
    };
  }
  const pelosiReset = document.getElementById("pelosiResetBtn");
  if (pelosiReset) {
    pelosiReset.onclick = () => {
      PELOSI_VIEW = "all";
      PELOSI_SEARCH = "";
      render();
    };
  }
  const p23FilterSel = document.getElementById("p23FilterSelect");
  if (p23FilterSel) {
    p23FilterSel.onchange = (e) => {
      P23_FILTER = e.target.value;
      render();
    };
  }
  main.querySelectorAll("tr.clickable[data-p23-sym]").forEach((el) => {
    el.onclick = () => openPhase23Drawer(el.dataset.p23Sym);
  });
  const pfFilterSel = document.getElementById("pfFilterSelect");
  if (pfFilterSel) {
    pfFilterSel.onchange = (e) => {
      PF_FILTER = e.target.value;
      render();
    };
  }
  const pfReset = document.getElementById("pfResetBtn");
  if (pfReset) {
    pfReset.onclick = () => {
      PF_FILTER = "all";
      PF_SEARCH = "";
      render();
    };
  }
  main.querySelectorAll("tr.clickable[data-pf-idx]").forEach((el) => {
    el.onclick = () => openPortfolioDrawer(el.dataset.pfIdx);
  });
  bindSearchInput("pfSearchInput", (v) => { PF_SEARCH = v; });
  bindSearchInput("searchInput", (v) => { SEARCH_Q = v; });
  bindSearchInput("newsSearchInput", (v) => { NEWS_SEARCH = v; });
  bindSearchInput("analystSearchInput", (v) => { ANALYST_SEARCH = v; });
  bindSearchInput("pelosiSearchInput", (v) => { PELOSI_SEARCH = v; });
  bindSearchInput("guideSearch", (v) => { GUIDE_SEARCH = v; });
  main.querySelectorAll("th[data-sort]").forEach((el) => {
    el.onclick = () => {
      const k = el.dataset.sort;
      if (SORT_KEY === k) SORT_DIR = SORT_DIR === "desc" ? "asc" : "desc";
      else {
        SORT_KEY = k;
        SORT_DIR = k === "symbol" ? "asc" : "desc";
      }
      render();
    };
  });
  main.querySelectorAll("tr.clickable[data-idx]").forEach((el) => {
    el.onclick = () => openDrawer(Number(el.dataset.idx));
  });
  main.querySelectorAll("[data-open-idx]").forEach((el) => {
    el.onclick = () => openDrawer(Number(el.dataset.openIdx));
  });

  // Alpaca Paper Trading tab bindings
  const pSaveTok = document.getElementById("paperSaveTokenBtn");
  if (pSaveTok) {
    pSaveTok.onclick = () => {
      const val = (document.getElementById("paperGhTokenInput")?.value || "").trim();
      if (val) {
        sessionStorage.setItem(GH_PAT_KEY, val);
        PAPER_WF_STATUS = { state: "done", msg: "GitHub token saved in this browser session.", runUrl: "" };
        render();
      }
    };
  }
  const pClearTok = document.getElementById("paperClearTokenBtn");
  if (pClearTok) {
    pClearTok.onclick = () => {
      sessionStorage.removeItem(GH_PAT_KEY);
      PAPER_WF_STATUS = null;
      render();
    };
  }
  const pSyncBtn = document.getElementById("paperSyncBtn");
  if (pSyncBtn) {
    pSyncBtn.onclick = () => dispatchPaperWorkflow({ action: "sync" });
  }
  const pRefreshBtn = document.getElementById("paperRefreshBtn");
  if (pRefreshBtn) {
    pRefreshBtn.onclick = async () => {
      await fetchPaperAccountFresh();
      render();
    };
  }
  const pSetupSel = document.getElementById("paperSetupSelect");
  if (pSetupSel) {
    pSetupSel.onchange = (e) => {
      const sym = e.target.value;
      if (sym) stagePaperOrderFromPhase23(sym);
    };
  }
  const bindDraftField = (id, key, upper = false) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.oninput = (e) => {
      PAPER_DRAFT[key] = upper ? e.target.value.toUpperCase() : e.target.value;
      updatePaperSizingBox();
    };
  };
  bindDraftField("paperSymInput", "symbol", true);
  bindDraftField("paperEntryInput", "entry");
  bindDraftField("paperLimitInput", "limitPrice");
  bindDraftField("paperStopInput", "stop");
  bindDraftField("paperTargetInput", "target");
  bindDraftField("paperQtyInput", "qty");
  bindDraftField("paperConfirmInput", "confirm", true);
  const pTypeSel = document.getElementById("paperTypeSelect");
  if (pTypeSel) {
    pTypeSel.onchange = (e) => {
      PAPER_DRAFT.orderType = e.target.value;
      render();
    };
  }
  const pSubmitBtn = document.getElementById("paperSubmitBtn");
  if (pSubmitBtn) {
    pSubmitBtn.onclick = () => {
      dispatchPaperWorkflow({
        action: "buy_bracket",
        symbol: PAPER_DRAFT.symbol.trim().toUpperCase(),
        entry: String(PAPER_DRAFT.entry || ""),
        stop: String(PAPER_DRAFT.stop || ""),
        target: String(PAPER_DRAFT.target || ""),
        order_type: PAPER_DRAFT.orderType || "market",
        limit_price: PAPER_DRAFT.orderType === "limit" ? String(PAPER_DRAFT.limitPrice || "") : "",
        qty: String(PAPER_DRAFT.qty || ""),
        confirm: "YES",
      });
    };
  }
  main.querySelectorAll("[data-paper-flatten]").forEach((btn) => {
    btn.onclick = () => {
      const sym = btn.dataset.paperFlatten;
      if (window.confirm(`Cancel open legs and flatten full Paper position in ${sym}?`)) {
        dispatchPaperWorkflow({ action: "flatten", symbol: sym, confirm: "YES" });
      }
    };
  });
  main.querySelectorAll("[data-paper-cancel]").forEach((btn) => {
    btn.onclick = () => {
      const oid = btn.dataset.paperCancel;
      if (window.confirm(`Cancel Paper order ${oid}?`)) {
        dispatchPaperWorkflow({ action: "cancel", order_id: oid, confirm: "YES" });
      }
    };
  });
}

const STATIC_CRED_HASH = "d926a3ee8e7ea522fffb1ea9b2f1e8eb4628f1283c7bc4c348b68e7150faddc0";
const SESSION_KEY = "dts_auth_user";

function sha256Fallback(str) {
  const bytes = new TextEncoder().encode(str);
  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(paddedLen - 4, bitLen >>> 0, false);
  dv.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  const w = new Uint32Array(64);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }
  return H.map((v) => v.toString(16).padStart(8, "0")).join("");
}

async function hashCreds(username, password) {
  const input = `${username}:${password}`;
  if (window.crypto && window.crypto.subtle) {
    const digest = await window.crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  }
  return sha256Fallback(input);
}

function setDrawerOpen(open) {
  const bd = document.getElementById("drawerBackdrop");
  bd.classList.toggle("open", open);
  document.body.classList.toggle("drawer-open", open);
}

function showLogin(errorMsg = "") {
  DATA = null;
  setNavDropdownOpen(false);
  setDrawerOpen(false);
  history.replaceState({ dts: false }, "");
  const pulseEl = document.getElementById("pulseStrip");
  if (pulseEl) pulseEl.innerHTML = "";
  document.getElementById("mainView").innerHTML = "";
  document.getElementById("dashboardView").hidden = true;
  document.getElementById("loginView").hidden = false;
  const errEl = document.getElementById("loginError");
  if (errorMsg) {
    errEl.textContent = errorMsg;
    errEl.hidden = false;
  } else {
    errEl.textContent = "";
    errEl.hidden = true;
  }
  document.getElementById("loginPass").value = "";
  document.getElementById("loginUser").focus();
}

const NAV_GROUPS = [
  {
    label: "Overview",
    items: [
      { value: "overview", text: "Companies & Screener" },
      { value: "portfolio", text: "My Portfolio" },
      { value: "paper", text: "Alpaca Paper Trading" },
    ],
  },
  {
    label: "Scans & Signals",
    items: [
      { value: "scanner", text: "EOD Screener (Daily Setups)" },
      { value: "phase23", text: "Intraday ORB & Odds (Time Machine)" },
      { value: "candle", text: "Trigger Audit (Bar Anatomy)" },
    ],
  },
  {
    label: "Research & Filings",
    items: [
      { value: "news", text: "News & 8-Ks" },
      { value: "analyst", text: "SEC Financials" },
      { value: "pelosi", text: "Congress PTRs" },
    ],
  },
  {
    label: "System & Help",
    items: [
      { value: "files", text: "Skill JSON Files" },
      { value: "guide", text: "Manual Guide" },
    ],
  },
];

function setNavDropdownOpen(open) {
  const wrap = document.getElementById("navDropdown");
  const trig = document.getElementById("navDdTrigger");
  const menu = document.getElementById("navDdMenu");
  if (!wrap || !trig || !menu) return;
  wrap.classList.toggle("open", open);
  trig.setAttribute("aria-expanded", open ? "true" : "false");
  menu.hidden = !open;
}

function renderNavDropdown() {
  const menu = document.getElementById("navDdMenu");
  const catEl = document.getElementById("navDdCat");
  const curEl = document.getElementById("navDdCurrent");
  if (!menu) return;

  let activeCat = "Overview";
  let activeText = "Companies & Screener";
  const html = NAV_GROUPS.map((g) => {
    const opts = g.items.map((it) => {
      const isAct = it.value === ACTIVE_TAB;
      if (isAct) {
        activeCat = g.label;
        activeText = it.text;
      }
      return `<button type="button" class="nav-dd-opt${isAct ? " active" : ""}" role="option" aria-selected="${isAct ? "true" : "false"}" data-nav-val="${esc(it.value)}">
        <span>${esc(it.text)}</span>
        ${isAct ? `<span class="nav-dd-opt-check" aria-hidden="true">✓</span>` : ""}
      </button>`;
    }).join("");
    return `<div class="nav-dd-group" role="group" aria-label="${esc(g.label)}">
      <div class="nav-dd-group-head">${esc(g.label)}</div>
      ${opts}
    </div>`;
  }).join("");

  menu.innerHTML = html;
  if (catEl) catEl.textContent = activeCat;
  if (curEl) curEl.textContent = activeText;
  menu.querySelectorAll("[data-nav-val]").forEach((btn) => {
    btn.onclick = () => {
      const v = btn.dataset.navVal;
      setNavDropdownOpen(false);
      if (v && v !== ACTIVE_TAB) selectTab(v, true);
    };
  });
}

function syncTabSelect() {
  const sel = document.getElementById("tabSelect");
  if (sel && sel.value !== ACTIVE_TAB) sel.value = ACTIVE_TAB;
  renderNavDropdown();
}

function bindDrawerHeaderActions() {
  const backBtn = document.getElementById("backDrawer");
  if (backBtn) backBtn.onclick = () => backDrawerWithHistory();
  const closeBtn = document.getElementById("closeDrawer");
  if (closeBtn) closeBtn.onclick = () => closeDrawerWithHistory();
}

function openDrawerWithHistory(key, fromHistory = false) {
  setDrawerOpen(true);
  const drawerEl = document.getElementById("drawerBody");
  if (drawerEl) drawerEl.scrollTop = 0;
  if (fromHistory) return;
  const cur = history.state;
  if (cur && cur.dts && cur.drawer && cur.key === key) return;
  const prevDepth = cur && cur.dts && cur.drawer ? Number(cur.drawerDepth || 1) : 0;
  history.pushState(
    { dts: true, tab: ACTIVE_TAB, drawer: true, key, drawerDepth: prevDepth + 1 },
    ""
  );
}

function backDrawerWithHistory() {
  if (!document.getElementById("drawerBackdrop").classList.contains("open")) return;
  if (history.state && history.state.dts && history.state.drawer) {
    history.back();
  } else {
    setDrawerOpen(false);
  }
}

function closeDrawerWithHistory() {
  if (!document.getElementById("drawerBackdrop").classList.contains("open")) return;
  const cur = history.state;
  if (cur && cur.dts && cur.drawer) {
    const depth = Math.max(1, Number(cur.drawerDepth || 1));
    history.go(-depth);
  } else {
    setDrawerOpen(false);
  }
}

function restoreDrawerFromKey(key) {
  if (!key || !DATA) return false;
  const sep = key.indexOf(":");
  if (sep < 0) return false;
  const kind = key.slice(0, sep);
  const val = key.slice(sep + 1);
  if (kind === "company") {
    const idx = DATA.companies.findIndex((c) => c.symbol === val);
    if (idx >= 0) {
      openDrawer(idx, true);
      return true;
    }
  } else if (kind === "p23") {
    if (DATA.phase23?.items?.some((x) => x.symbol === val)) {
      openPhase23Drawer(val, true);
      return true;
    }
  } else if (kind === "portfolio") {
    openPortfolioDrawer(Number(val), true);
    return true;
  }
  return false;
}

function selectTab(tab, pushHist = true) {
  ACTIVE_TAB = tab;
  syncTabSelect();
  if (pushHist) {
    const cur = history.state;
    if (!(cur && cur.dts && !cur.drawer && cur.tab === ACTIVE_TAB)) {
      history.pushState({ dts: true, tab: ACTIVE_TAB, drawer: false, drawerDepth: 0 }, "");
    }
  }
  if (ACTIVE_TAB === "candle" && !candleData) {
    loadCandleData().then(() => {
      if (ACTIVE_TAB === "candle" && DATA) render();
    });
  }
  if (DATA) render();
}

async function loadDashboard(username) {
  document.getElementById("userBadge").textContent = username || "kinayat";
  document.getElementById("loginView").hidden = true;
  document.getElementById("dashboardView").hidden = false;

  const res = await fetch(`./data/dashboard_data.json?t=${Date.now()}`, { cache: "no-store" });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  DATA = await res.json();
  await Promise.all([loadCandleData(), loadPortfolioExtras()]);
  document.getElementById("subtitle").textContent = `Generated ${DATA.generated_at} · ${DATA.counts.total_entries} companies across ${DATA.categories.length} sectors`;
  document.getElementById("marketClock").textContent = DATA.market_clock || "NYSE Clock";
  syncTabSelect();
  history.replaceState({ dts: true, tab: ACTIVE_TAB, drawer: false, drawerDepth: 0 }, "");
  renderPulseStrip();
  render();
}

async function boot() {
  const tabSel = document.getElementById("tabSelect");
  if (tabSel) {
    tabSel.onchange = (e) => selectTab(e.target.value, true);
  }
  const navTrig = document.getElementById("navDdTrigger");
  const navWrap = document.getElementById("navDropdown");
  const navMenu = document.getElementById("navDdMenu");
  if (navTrig && navWrap && navMenu) {
    renderNavDropdown();
    navTrig.onclick = () => {
      const open = navMenu.hidden;
      setNavDropdownOpen(open);
      if (open) {
        const cur = navMenu.querySelector(".nav-dd-opt.active") || navMenu.querySelector(".nav-dd-opt");
        if (cur) cur.focus();
      }
    };
    navMenu.addEventListener("keydown", (e) => {
      const opts = Array.from(navMenu.querySelectorAll(".nav-dd-opt"));
      const idx = opts.indexOf(document.activeElement);
      if (e.key === "ArrowDown") {
        e.preventDefault();
        opts[(idx + 1) % opts.length]?.focus();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        opts[(idx - 1 + opts.length) % opts.length]?.focus();
      } else if (e.key === "Home") {
        e.preventDefault();
        opts[0]?.focus();
      } else if (e.key === "End") {
        e.preventDefault();
        opts[opts.length - 1]?.focus();
      }
    });
    document.addEventListener("click", (e) => {
      if (!navWrap.contains(e.target)) setNavDropdownOpen(false);
    });
  }
  document.getElementById("drawerBackdrop").onclick = (e) => {
    if (e.target.id === "drawerBackdrop") closeDrawerWithHistory();
  };
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (navMenu && !navMenu.hidden) {
        setNavDropdownOpen(false);
        if (navTrig) navTrig.focus();
        return;
      }
      closeDrawerWithHistory();
    }
  });
  window.addEventListener("popstate", (e) => {
    if (!DATA) return;
    const st = e.state;
    if (st && st.dts && st.tab && st.tab !== ACTIVE_TAB) {
      selectTab(st.tab, false);
    }
    if (st && st.dts && st.drawer && st.key) {
      restoreDrawerFromKey(st.key);
    } else {
      setDrawerOpen(false);
    }
  });

  document.getElementById("loginForm").onsubmit = async (e) => {
    e.preventDefault();
    const btn = document.getElementById("loginSubmit");
    const errEl = document.getElementById("loginError");
    const username = document.getElementById("loginUser").value.trim();
    const password = document.getElementById("loginPass").value;
    errEl.hidden = true;
    btn.disabled = true;
    try {
      const digest = await hashCreds(username, password);
      if (digest !== STATIC_CRED_HASH) {
        errEl.textContent = "Invalid username or password";
        errEl.hidden = false;
        document.getElementById("loginPass").value = "";
        document.getElementById("loginPass").focus();
        return;
      }
      sessionStorage.setItem(SESSION_KEY, username);
      await loadDashboard(username);
    } catch (err) {
      errEl.textContent = `Unable to sign in: ${err.message || err}`;
      errEl.hidden = false;
    } finally {
      btn.disabled = false;
    }
  };

  document.getElementById("logoutBtn").onclick = () => {
    sessionStorage.removeItem(SESSION_KEY);
    sessionStorage.removeItem(GH_PAT_KEY);
    showLogin();
  };

  const savedUser = sessionStorage.getItem(SESSION_KEY);
  if (savedUser === "kinayat") {
    await loadDashboard(savedUser);
  } else {
    showLogin();
  }
}

boot().catch((err) => {
  document.getElementById("dashboardView").hidden = false;
  document.getElementById("loginView").hidden = true;
  document.getElementById("mainView").innerHTML = `<div class="panel" style="padding:20px;color:#ef4444;">Failed to load dashboard data: ${esc(err)}</div>`;
});
