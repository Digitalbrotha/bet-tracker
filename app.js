"use strict";

/* =========================================================================
   Bet Tracker – statisk app. Data:
     bets.json               – dina bets (redigeras här i appen via GitHub API)
     data/prices/<ticker>    – kurshistorik (skrivs av GitHub Action)
     data/events.json        – larm som har löst ut
   ========================================================================= */

const $app = document.getElementById("app");
const store = {
  bets: [],
  sha: null, // bets.json-version i GitHub (krävs för att spara)
  prices: {}, // ticker -> prisfil
  events: [],
  meta: null,
  loaded: false,
};

/* ---------- Inställningar (sparas bara i din webbläsare) ---------- */

function guessRepo() {
  const m = location.hostname.match(/^([^.]+)\.github\.io$/i);
  if (!m) return { owner: "", repo: "" };
  const seg = location.pathname.split("/").filter(Boolean)[0];
  return { owner: m[1], repo: seg || `${m[1]}.github.io` };
}
function settings() {
  let s = {};
  try { s = JSON.parse(localStorage.getItem("bt-settings") || "{}"); } catch {}
  const g = guessRepo();
  return { owner: s.owner || g.owner, repo: s.repo || g.repo, branch: s.branch || "main", token: s.token || "" };
}
function saveSettings(s) {
  try { localStorage.setItem("bt-settings", JSON.stringify(s)); } catch {}
}
const canSave = () => { const s = settings(); return !!(s.owner && s.repo && s.token); };

/* ---------- Hjälpare ---------- */

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const isNum = (v) => v !== null && v !== "" && v !== undefined && isFinite(+v);
const num = (n, d = 2) => (isNum(n) ? (+n).toLocaleString("sv-SE", { minimumFractionDigits: d, maximumFractionDigits: d }) : "–");
const price = (n) => (isNum(n) ? (+n).toLocaleString("sv-SE", { maximumFractionDigits: +n < 10 ? 3 : 2, minimumFractionDigits: 2 }) : "–");
const money = (n, cur = "SEK") => (isNum(n) ? (+n).toLocaleString("sv-SE", { maximumFractionDigits: 0 }) + " " + (cur || "") : "–");
const signed = (n, d = 1) => (isNum(n) ? (n > 0 ? "+" : n < 0 ? "−" : "±") + Math.abs(n).toLocaleString("sv-SE", { minimumFractionDigits: d, maximumFractionDigits: d }) : "–");
const pct = (n, d = 1) => (isNum(n) ? signed(n * 100, d) + " %" : "–");
const cls = (n) => (n > 0 ? "pos" : n < 0 ? "neg" : "");
const today = () => new Date().toLocaleDateString("sv-SE");
const daysBetween = (a, b) => Math.round((new Date(b) - new Date(a)) / 86400000);
const normTicker = (t) => (t || "").trim().toUpperCase();
const fileNameFor = (t) => normTicker(t).replace(/[^A-Za-z0-9._-]/g, "_") + ".json";
const uid = () => "b" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

function toast(msg, ms = 3000) {
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), ms);
}

function b64decodeUtf8(b64) {
  const bin = atob(b64.replace(/\n/g, ""));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}
function b64encodeUtf8(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/* ---------- Data ---------- */

async function fetchJson(url, fallback) {
  try {
    const r = await fetch(url + (url.includes("?") ? "&" : "?") + "t=" + Date.now(), { cache: "no-store" });
    if (!r.ok) return fallback;
    return await r.json();
  } catch {
    return fallback;
  }
}

async function ghContents(pathName) {
  const s = settings();
  const r = await fetch(`https://api.github.com/repos/${s.owner}/${s.repo}/contents/${pathName}?ref=${encodeURIComponent(s.branch)}`, {
    headers: { Authorization: `Bearer ${s.token}`, Accept: "application/vnd.github+json" },
    cache: "no-store",
  });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`GitHub svarade ${r.status}`);
  return r.json();
}

async function loadBets() {
  if (canSave()) {
    try {
      const f = await ghContents("bets.json");
      store.sha = f?.sha || null;
      store.bets = f ? JSON.parse(b64decodeUtf8(f.content)).bets || [] : [];
      return;
    } catch (e) {
      console.warn("Kunde inte läsa via GitHub API, faller tillbaka på sidans kopia", e);
    }
  }
  const j = await fetchJson("bets.json", { bets: [] });
  store.bets = j.bets || [];
}

async function loadPrices() {
  const tickers = [...new Set(store.bets.map((b) => normTicker(b.ticker)).filter(Boolean))];
  const s = settings();
  await Promise.all(
    tickers.map(async (t) => {
      let p = await fetchJson(`data/prices/${fileNameFor(t)}`, null);
      // Nytt bet som Pages inte hunnit publicera än? Prova direkt från repot.
      if (!p && s.owner && s.repo) p = await fetchJson(`https://raw.githubusercontent.com/${s.owner}/${s.repo}/${s.branch}/data/prices/${fileNameFor(t)}`, null);
      if (p) store.prices[t] = p;
    })
  );
}

async function loadAll() {
  await loadBets();
  await Promise.all([
    loadPrices(),
    fetchJson("data/events.json", []).then((e) => (store.events = e)),
    fetchJson("data/meta.json", null).then((m) => (store.meta = m)),
  ]);
  store.loaded = true;
  renderFooter();
}

async function saveBets(message) {
  if (!canSave()) {
    toast("Lägg in GitHub-token under Inställningar först.");
    location.hash = "#/settings";
    throw new Error("ingen token");
  }
  const s = settings();
  const body = {
    message,
    content: b64encodeUtf8(JSON.stringify({ bets: store.bets }, null, 2) + "\n"),
    branch: s.branch,
    ...(store.sha ? { sha: store.sha } : {}),
  };
  const r = await fetch(`https://api.github.com/repos/${s.owner}/${s.repo}/contents/bets.json`, {
    method: "PUT",
    headers: { Authorization: `Bearer ${s.token}`, Accept: "application/vnd.github+json", "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (r.status === 409 || r.status === 422) {
    throw new Error("bets.json har ändrats någon annanstans. Ladda om sidan och försök igen.");
  }
  if (!r.ok) throw new Error(`Kunde inte spara (GitHub ${r.status})`);
  const j = await r.json();
  store.sha = j.content.sha;
}

/* ---------- Beräkningar per bet ---------- */

function calc(bet) {
  const p = store.prices[normTicker(bet.ticker)];
  const cur = p?.currency || bet.currency || "SEK";
  const qty = +bet.quantity || 0;
  const buy = +bet.buyPrice || 0;
  const sales = bet.sales || [];
  const soldQty = sales.reduce((a, s) => a + (+s.quantity || 0), 0);
  const remaining = Math.max(0, qty - soldQty);
  const fees = (+bet.fee || 0) + sales.reduce((a, s) => a + (+s.fee || 0), 0);
  const last = p?.last?.price ?? null;
  const cost = qty * buy;
  const realized = sales.reduce((a, s) => a + (+s.quantity || 0) * ((+s.price || 0) - buy), 0);
  const unrealized = last != null && bet.status !== "closed" ? remaining * (last - buy) : 0;
  const total = realized + unrealized - fees;
  const avgSell = soldQty ? sales.reduce((a, s) => a + (+s.quantity || 0) * (+s.price || 0), 0) / soldQty : null;
  const refPrice = bet.status === "closed" ? avgSell ?? last : last;
  const change = refPrice != null && buy ? refPrice / buy - 1 : null;
  const endDate = bet.status === "closed" ? sales.map((s) => s.date).sort().pop() || today() : today();
  const held = bet.buyDate ? daysBetween(bet.buyDate, endDate) : null;

  const targets = (bet.targets || []).filter((t) => isNum(t.price)).map((t) => ({ ...t, price: +t.price })).sort((a, b) => a.price - b.price);
  const nextTarget = last != null ? targets.find((t) => t.price > last) : targets[0];
  const reached = last != null ? targets.filter((t) => t.price <= last) : [];
  const stop = isNum(bet.stopLoss) ? +bet.stopLoss : null;

  let status = { label: "Enligt plan", color: "var(--series-1)" };
  if (bet.status === "closed") status = { label: "Stängd", color: "var(--muted)" };
  else if (last == null) status = { label: "Väntar på kurs", color: "var(--muted)" };
  else if (stop != null && last <= stop) status = { label: "⚠ Under stop-loss", color: "var(--critical)" };
  else if (reached.length) status = { label: `✓ Mål ${reached.length} nått`, color: "var(--good)" };
  else if (stop != null && last <= stop * 1.03) status = { label: "! Nära stop-loss", color: "var(--warning)" };

  return { p, cur, qty, buy, sales, soldQty, remaining, fees, last, cost, realized, unrealized, total, change, held, targets, nextTarget, reached, stop, status, value: last != null ? remaining * last : null };
}

/* ---------- Små visualiseringar ---------- */

function sparkline(bet, c) {
  const hist = (c.p?.history || []).filter(([d]) => d >= (bet.buyDate || "0"));
  if (hist.length < 2) return `<svg class="spark" viewBox="0 0 128 40" aria-hidden="true"></svg>`;
  const vals = hist.map((h) => h[1]);
  const lo = Math.min(...vals, c.buy), hi = Math.max(...vals, c.buy);
  const y = (v) => 36 - ((v - lo) / (hi - lo || 1)) * 32;
  const x = (i) => (i / (hist.length - 1)) * 124 + 2;
  const d = hist.map((h, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(h[1]).toFixed(1)}`).join("");
  return `<svg class="spark" viewBox="0 0 128 40" role="img" aria-label="Kurs sedan köp">
    <line x1="2" x2="126" y1="${y(c.buy)}" y2="${y(c.buy)}" stroke="var(--buy)" stroke-width="1" stroke-dasharray="3 3"/>
    <path d="${d}" fill="none" stroke="var(--series-1)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
    <circle cx="${x(hist.length - 1)}" cy="${y(vals[vals.length - 1])}" r="3" fill="var(--series-1)" stroke="var(--surface)" stroke-width="2"/>
  </svg>`;
}

// Var befinner sig kursen i planen? stop ── köp ── mål
function planMeter(c) {
  if (c.last == null) return "";
  const pts = [c.buy, c.last];
  if (c.stop != null) pts.push(c.stop);
  const tgt = c.nextTarget || c.targets[c.targets.length - 1];
  if (tgt) pts.push(tgt.price);
  let lo = Math.min(...pts), hi = Math.max(...pts);
  const pad = (hi - lo || c.buy * 0.1) * 0.06;
  lo -= pad; hi += pad;
  const pos = (v) => Math.max(0, Math.min(100, ((v - lo) / (hi - lo)) * 100));
  const ticks = [];
  const labels = [];
  if (c.stop != null) {
    ticks.push(`<span class="tick" style="left:${pos(c.stop)}%;background:var(--critical)" title="Stop-loss"></span>`);
    labels.push({ at: pos(c.stop), html: `Stop: ${price(c.stop)} <span class="muted">(${pct(c.stop / c.buy - 1, 0)})</span>` });
  }
  ticks.push(`<span class="tick" style="left:${pos(c.buy)}%;background:var(--buy)" title="Köp"></span>`);
  if (tgt) {
    const idx = c.targets.indexOf(tgt) + 1;
    ticks.push(`<span class="tick" style="left:${pos(tgt.price)}%;background:var(--good)" title="Säljmål"></span>`);
    labels.push({ at: pos(tgt.price), html: `Mål ${idx}: ${price(tgt.price)} <span class="muted">(${pct(tgt.price / c.buy - 1, 0)})</span>` });
  }
  const lbl = labels
    .map((l) => `<span class="lbl ${l.at < 20 ? "l" : l.at > 80 ? "r" : ""}" style="left:${l.at}%">${l.html}</span>`)
    .join("");
  return `<div class="meter" aria-label="Kursens läge i planen">
    <span class="track"></span>${ticks.join("")}
    <span class="now" style="left:${pos(c.last)}%" title="Nu ${price(c.last)}"></span>${lbl}
  </div>`;
}

/* ---------- Vyer ---------- */

function viewList() {
  if (!store.bets.length) {
    $app.innerHTML = `<div class="card empty">
      <h1>Inga bets än</h1>
      <p class="muted">Lägg upp ditt första bet: köp, stop-loss och plan för när du ska börja sälja.</p>
      <a class="btn primary" href="#/new">+ Nytt bet</a>
      ${canSave() ? "" : `<p class="small muted" style="margin-top:20px">Tips: koppla appen till ditt repo under <a href="#/settings">Inställningar</a> så sparas allt direkt.</p>`}
    </div>`;
    return;
  }
  const open = store.bets.filter((b) => b.status !== "closed");
  const closed = store.bets.filter((b) => b.status === "closed");
  const calcs = new Map(store.bets.map((b) => [b.id, calc(b)]));

  // Summering per valuta (blanda inte SEK och USD).
  const byCur = {};
  for (const b of store.bets) {
    const c = calcs.get(b.id);
    const t = (byCur[c.cur] ||= { invested: 0, value: 0, unreal: 0, real: 0 });
    if (b.status !== "closed") {
      t.invested += c.remaining * c.buy;
      t.value += c.value ?? c.remaining * c.buy;
      t.unreal += c.unrealized;
    }
    t.real += c.realized - c.fees;
  }
  const tiles = Object.entries(byCur)
    .map(([cur, t]) => {
      const up = t.invested ? t.unreal / t.invested : null;
      return `
      <div class="card tile"><div class="label">Marknadsvärde (${esc(cur)})</div><div class="value">${money(t.value, cur)}</div><div class="sub">investerat ${money(t.invested, cur)}</div></div>
      <div class="card tile"><div class="label">Orealiserat</div><div class="value ${cls(t.unreal)}">${signed(t.unreal, 0)} ${esc(cur)}</div><div class="sub ${cls(up)}">${pct(up)}</div></div>
      <div class="card tile"><div class="label">Realiserat (efter avgifter)</div><div class="value ${cls(t.real)}">${signed(t.real, 0)} ${esc(cur)}</div><div class="sub">${closed.length} stängda bets</div></div>`;
    })
    .join("");

  const warn = open.filter((b) => calcs.get(b.id).status.label.includes("stop")).length;

  const row = (b) => {
    const c = calcs.get(b.id);
    return `<a class="card bet" href="#/bet/${esc(b.id)}">
      <div>
        <div class="name">${esc(b.name || b.ticker)}</div>
        <div class="meta">${esc(normTicker(b.ticker))} · köpt ${esc(b.buyDate || "?")} · ${c.held ?? "?"} dagar</div>
        <div style="margin-top:6px"><span class="chip"><span class="dot" style="background:${c.status.color}"></span>${esc(c.status.label)}</span></div>
      </div>
      <div class="spark-wrap">${sparkline(b, c)}</div>
      <div class="meter-wrap">${b.status === "closed" ? `<span class="muted small">Snittsälj ${price(c.sales.length ? c.realized / c.soldQty + c.buy : null)} · ${c.soldQty} st</span>` : planMeter(c)}</div>
      <div class="perf">
        <div class="big ${cls(c.change)}">${pct(c.change)}</div>
        <div class="small muted">${price(b.status === "closed" ? null : c.last)} ${b.status === "closed" ? "" : esc(c.cur)}</div>
        <div class="small ${cls(c.total)}">${signed(c.total, 0)} ${esc(c.cur)}</div>
      </div>
    </a>`;
  };

  $app.innerHTML = `
    ${warn ? `<div class="notice err">⚠ ${warn} bet ligger under eller nära stop-loss.</div>` : ""}
    <div class="tiles">${tiles}</div>
    <h2>Öppna bets <span class="muted small">(${open.length})</span></h2>
    <div class="bets">${open.map(row).join("") || `<p class="muted">Inga öppna bets.</p>`}</div>
    ${closed.length ? `<h2>Stängda bets <span class="muted small">(${closed.length})</span></h2><div class="bets">${closed.map(row).join("")}</div>` : ""}
  `;
}

let chart = null;
function viewBet(id) {
  const bet = store.bets.find((b) => b.id === id);
  if (!bet) {
    $app.innerHTML = `<p>Hittar inte bettet. <a href="#/">Tillbaka</a></p>`;
    return;
  }
  const c = calc(bet);
  const events = store.events.filter((e) => e.betId === id);
  const levelRows = [];
  if (c.stop != null) levelRows.push({ name: "Stop-loss", color: "var(--critical)", price: c.stop, note: bet.stopNote, dir: "under" });
  c.targets.forEach((t, i) => levelRows.push({ name: `Säljmål ${i + 1}`, color: "var(--good)", price: t.price, note: t.note, dir: "över" }));
  (bet.alerts || []).filter((a) => isNum(a.price)).forEach((a) => levelRows.push({ name: "Larm", color: "var(--warning)", price: +a.price, note: a.note, dir: a.direction === "below" ? "under" : "över" }));

  $app.innerHTML = `
    <p class="small"><a href="#/">← Alla bets</a></p>
    <div class="detail-head">
      <div>
        <h1>${esc(bet.name || bet.ticker)}</h1>
        <div class="muted">${esc(normTicker(bet.ticker))}${c.p?.exchange ? " · " + esc(c.p.exchange) : ""} · ${esc(bet.type || "")}
          · <span class="chip"><span class="dot" style="background:${c.status.color}"></span>${esc(c.status.label)}</span></div>
      </div>
      <div class="actions">
        ${bet.status !== "closed" ? `<button class="btn" id="sell">Registrera försäljning</button>` : ""}
        <a class="btn" href="#/edit/${esc(bet.id)}">Redigera</a>
      </div>
    </div>

    <div class="tiles">
      <div class="card tile"><div class="label">Senaste kurs</div><div class="value">${price(c.last)} <span class="small muted">${esc(c.cur)}</span></div><div class="sub">${c.p?.last?.date ? "per " + esc(c.p.last.date) : "ingen kurs än"}</div></div>
      <div class="card tile"><div class="label">Köpkurs</div><div class="value">${price(c.buy)}</div><div class="sub">${esc(bet.buyDate || "")} · ${c.qty} st</div></div>
      <div class="card tile"><div class="label">Utveckling sedan köp</div><div class="value ${cls(c.change)}">${pct(c.change)}</div><div class="sub">${c.held ?? "?"} dagar</div></div>
      <div class="card tile"><div class="label">Resultat totalt</div><div class="value ${cls(c.total)}">${signed(c.total, 0)} ${esc(c.cur)}</div><div class="sub">varav realiserat ${signed(c.realized, 0)}</div></div>
    </div>

    <h2>Kursutveckling</h2>
    <div class="card chart-card">
      <div class="chart-toolbar">
        <div class="legend" id="legend"></div>
        <div class="seg" id="range">
          <button data-r="since" class="on">Sedan köp</button><button data-r="1m">1 mån</button><button data-r="3m">3 mån</button><button data-r="all">Allt</button>
        </div>
      </div>
      <div id="chart"></div>
      <div class="keys">
        <span><i style="border-color:var(--series-1)"></i>Kurs</span>
        <span><i class="dash" style="border-color:var(--buy)"></i>Köpkurs</span>
        ${c.stop != null ? `<span><i style="border-color:var(--critical)"></i>Stop-loss</span>` : ""}
        ${c.targets.length ? `<span><i style="border-color:var(--good)"></i>Säljmål</span>` : ""}
        ${(bet.alerts || []).length ? `<span><i class="dash" style="border-color:var(--warning)"></i>Larm</span>` : ""}
      </div>
    </div>

    <div class="grid2">
      <div>
        <h2>Planen</h2>
        <div class="card">
          <h3>Tes – varför köpte jag?</h3>
          <p class="thesis">${esc(bet.thesis) || '<span class="muted">Ingen tes nedskriven.</span>'}</p>
          <table style="margin-top:14px">
            <thead><tr><th>Gräns</th><th class="num">Kurs</th><th class="num">Från köp</th><th class="num">Från nu</th><th>Vad gör jag?</th></tr></thead>
            <tbody>${
              levelRows
                .map(
                  (l) => `<tr><td><span class="chip"><span class="dot" style="background:${l.color}"></span>${esc(l.name)}</span><div class="small muted">${l.dir}</div></td>
                  <td class="num">${price(l.price)}</td><td class="num">${pct(l.price / c.buy - 1)}</td><td class="num">${c.last ? pct(l.price / c.last - 1) : "–"}</td><td>${esc(l.note || "")}</td></tr>`
                )
                .join("") || `<tr><td colspan="5" class="muted">Inga gränser satta. <a href="#/edit/${esc(bet.id)}">Lägg till stop-loss och mål</a>.</td></tr>`
            }</tbody>
          </table>
          ${bet.notes ? `<h3 style="margin-top:14px">Anteckningar</h3><p class="thesis">${esc(bet.notes)}</p>` : ""}
        </div>
      </div>
      <div>
        <h2>Transaktioner</h2>
        <div class="card">
          <table>
            <thead><tr><th>Datum</th><th>Typ</th><th class="num">Antal</th><th class="num">Kurs</th><th class="num">Resultat</th></tr></thead>
            <tbody>
              <tr><td>${esc(bet.buyDate || "")}</td><td>Köp</td><td class="num">${c.qty}</td><td class="num">${price(c.buy)}</td><td class="num muted">${bet.fee ? "avg. " + num(bet.fee, 0) : ""}</td></tr>
              ${c.sales
                .map(
                  (s) => `<tr><td>${esc(s.date)}</td><td>Sälj${s.note ? `<div class="small muted">${esc(s.note)}</div>` : ""}</td><td class="num">${s.quantity}</td><td class="num">${price(s.price)}</td>
                  <td class="num ${cls(s.price - c.buy)}">${signed((s.price - c.buy) * s.quantity, 0)}</td></tr>`
                )
                .join("")}
            </tbody>
          </table>
          <p class="small muted" style="margin:10px 0 0">Kvar: ${c.remaining} st${c.value != null && bet.status !== "closed" ? ` · värde ${money(c.value, c.cur)}` : ""}</p>
        </div>
        <h2>Larmhistorik</h2>
        <div class="card">
          ${
            events.length
              ? `<table><tbody>${events
                  .map((e) => `<tr><td class="small">${new Date(e.time).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" })}</td><td>${esc(e.note)}</td><td class="num">${price(e.price)}</td></tr>`)
                  .join("")}</tbody></table>`
              : `<p class="muted small" style="margin:0">Inga larm har löst ut för det här bettet än.</p>`
          }
        </div>
      </div>
    </div>
    <div id="sell-dialog"></div>
  `;

  drawChart(bet, c);
  document.getElementById("sell")?.addEventListener("click", () => sellForm(bet, c));
}

function drawChart(bet, c) {
  const el = document.getElementById("chart");
  const legend = document.getElementById("legend");
  const hist = c.p?.history || [];
  if (chart) { chart.remove(); chart = null; }
  if (!hist.length) {
    el.innerHTML = `<div class="empty muted">Ingen kurshistorik än. Den hämtas av GitHub Action inom några minuter efter att bettet sparats.<br><span class="small">Kontrollera att tickern <b>${esc(normTicker(bet.ticker))}</b> finns på finance.yahoo.com.</span></div>`;
    return;
  }
  if (!window.LightweightCharts) {
    el.innerHTML = `<p class="muted">Kunde inte ladda grafbiblioteket.</p>`;
    return;
  }
  const LC = window.LightweightCharts;
  chart = LC.createChart(el, {
    autoSize: true,
    layout: { background: { color: "transparent" }, textColor: cssVar("--text-2"), fontFamily: getComputedStyle(document.body).fontFamily },
    grid: { vertLines: { visible: false }, horzLines: { color: cssVar("--border") } },
    rightPriceScale: { borderVisible: false },
    timeScale: { borderVisible: false },
    crosshair: { mode: LC.CrosshairMode.Magnet },
    localization: { locale: "sv-SE", priceFormatter: (v) => price(v) },
  });
  const series = chart.addAreaSeries({
    lineColor: cssVar("--series-1"),
    topColor: cssVar("--series-1") + "33",
    bottomColor: cssVar("--series-1") + "00",
    lineWidth: 2,
    priceLineVisible: false,
    // Se till att stop-loss, mål och larm alltid syns i grafen.
    autoscaleInfoProvider: (orig) => {
      const r = orig();
      if (!r) return r;
      const lv = [c.buy, c.stop, ...c.targets.map((t) => t.price), ...(bet.alerts || []).filter((a) => isNum(a.price)).map((a) => +a.price)].filter((v) => v != null);
      r.priceRange.minValue = Math.min(r.priceRange.minValue, ...lv);
      r.priceRange.maxValue = Math.max(r.priceRange.maxValue, ...lv);
      return r;
    },
  });
  series.setData(hist.map(([time, value]) => ({ time, value })));

  const line = (p, color, title, style = LC.LineStyle.Solid) =>
    series.createPriceLine({ price: p, color, lineWidth: 1, lineStyle: style, axisLabelVisible: true, title });
  line(c.buy, cssVar("--buy"), "Köp", LC.LineStyle.Dashed);
  if (c.stop != null) line(c.stop, cssVar("--critical"), "Stop");
  c.targets.forEach((t, i) => line(t.price, cssVar("--good"), `Mål ${i + 1}`));
  (bet.alerts || []).filter((a) => isNum(a.price)).forEach((a) => line(+a.price, cssVar("--warning"), "Larm", LC.LineStyle.Dotted));

  // Markörer måste ligga på en handelsdag som finns i serien.
  const snap = (d) => (hist.find(([t]) => t >= d) || hist[hist.length - 1])[0];
  const markers = [];
  if (bet.buyDate) markers.push({ time: snap(bet.buyDate), position: "belowBar", color: cssVar("--series-1"), shape: "arrowUp", text: `Köp ${price(c.buy)}` });
  c.sales.forEach((s) => s.date && markers.push({ time: snap(s.date), position: "aboveBar", color: cssVar("--text-2"), shape: "arrowDown", text: `Sälj ${s.quantity} st` }));
  markers.sort((a, b) => (a.time < b.time ? -1 : 1));
  series.setMarkers(markers);

  const setLegend = (time, value) => {
    const ch = value / c.buy - 1;
    legend.innerHTML = `<b>${price(value)} ${esc(c.cur)}</b> · ${esc(time)} · <span class="${cls(ch)}">${pct(ch)} mot köp</span>`;
  };
  const lastPt = hist[hist.length - 1];
  setLegend(lastPt[0], lastPt[1]);
  chart.subscribeCrosshairMove((param) => {
    const d = param.seriesData?.get(series);
    if (!param.time || !d) setLegend(lastPt[0], lastPt[1]);
    else setLegend(param.time, d.value);
  });

  const setRange = (r) => {
    const end = lastPt[0];
    const back = (days) => { const d = new Date(end); d.setDate(d.getDate() - days); return d.toLocaleDateString("sv-SE"); };
    let from;
    if (r === "all") return chart.timeScale().fitContent();
    if (r === "1m") from = back(31);
    else if (r === "3m") from = back(92);
    else {
      // Från lite innan köpet, så att du ser vad som hände runt köpdagen.
      const span = Math.max(14, daysBetween(bet.buyDate || end, end));
      const d = new Date(bet.buyDate || end); d.setDate(d.getDate() - Math.round(span * 0.15) - 3);
      from = d.toLocaleDateString("sv-SE");
    }
    chart.timeScale().setVisibleRange({ from: from < hist[0][0] ? hist[0][0] : from, to: end });
  };
  setRange("since");
  document.getElementById("range").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    document.querySelectorAll("#range button").forEach((x) => x.classList.toggle("on", x === b));
    setRange(b.dataset.r);
  });
}

function sellForm(bet, c) {
  const box = document.getElementById("sell-dialog");
  box.innerHTML = `<h2>Registrera försäljning</h2>
    <form class="card" id="sf">
      <div class="row">
        <label>Datum<input type="date" name="date" value="${today()}" required></label>
        <label>Antal <span class="hint">kvar: ${c.remaining}</span><input type="number" step="any" min="0" name="quantity" value="${c.remaining}" required></label>
        <label>Kurs<input type="number" step="any" min="0" name="price" value="${c.last ?? ""}" required></label>
        <label>Courtage<input type="number" step="any" min="0" name="fee" value="0"></label>
      </div>
      <label>Kommentar <span class="hint">t.ex. "Mål 1 nått – sålde 1/3"</span><input name="note"></label>
      <div class="form-actions"><button type="button" class="btn ghost" id="sf-cancel">Avbryt</button><button class="btn primary">Spara försäljning</button></div>
    </form>`;
  box.scrollIntoView({ behavior: "smooth" });
  document.getElementById("sf-cancel").onclick = () => (box.innerHTML = "");
  document.getElementById("sf").onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const sale = { date: f.get("date"), quantity: +f.get("quantity"), price: +f.get("price"), fee: +f.get("fee") || 0, note: f.get("note") || "" };
    const prev = JSON.parse(JSON.stringify(bet));
    bet.sales = [...(bet.sales || []), sale];
    if (sale.quantity >= c.remaining) bet.status = "closed";
    try {
      e.submitter && (e.submitter.disabled = true);
      await saveBets(`Sälj ${sale.quantity} ${bet.name || bet.ticker}`);
      toast(bet.status === "closed" ? "Försäljning sparad – bettet är stängt." : "Försäljning sparad.");
      viewBet(bet.id);
    } catch (err) {
      Object.assign(bet, prev);
      if (err.message !== "ingen token") toast(err.message, 5000);
      e.submitter && (e.submitter.disabled = false);
    }
  };
}

function viewForm(id) {
  const existing = id ? store.bets.find((b) => b.id === id) : null;
  if (id && !existing) { $app.innerHTML = `<p>Hittar inte bettet. <a href="#/">Tillbaka</a></p>`; return; }
  const b = existing || { type: "aktie", status: "open", buyDate: today(), targets: [{}], alerts: [] };

  const targetRow = (t = {}) => `<div class="list-row target">
      <input type="number" step="any" min="0" placeholder="Kurs" data-f="price" value="${esc(t.price ?? "")}">
      <input placeholder="Vad gör jag då? t.ex. Sälj 1/3" data-f="note" value="${esc(t.note ?? "")}">
      <button type="button" class="btn small ghost" data-del>✕</button></div>`;
  const alertRow = (a = {}) => `<div class="list-row alert">
      <select data-f="direction"><option value="above"${a.direction !== "below" ? " selected" : ""}>Över</option><option value="below"${a.direction === "below" ? " selected" : ""}>Under</option></select>
      <input type="number" step="any" min="0" placeholder="Kurs" data-f="price" value="${esc(a.price ?? "")}">
      <input placeholder="Notering" data-f="note" value="${esc(a.note ?? "")}">
      <button type="button" class="btn small ghost" data-del>✕</button></div>`;
  const saleRow = (s = {}) => `<div class="list-row sale">
      <input type="date" data-f="date" value="${esc(s.date ?? "")}">
      <input type="number" step="any" min="0" placeholder="Antal" data-f="quantity" value="${esc(s.quantity ?? "")}">
      <input type="number" step="any" min="0" placeholder="Kurs" data-f="price" value="${esc(s.price ?? "")}">
      <input placeholder="Kommentar" data-f="note" value="${esc(s.note ?? "")}">
      <input type="hidden" data-f="fee" value="${esc(s.fee ?? 0)}">
      <button type="button" class="btn small ghost" data-del>✕</button></div>`;

  $app.innerHTML = `
    <p class="small"><a href="${existing ? "#/bet/" + esc(existing.id) : "#/"}">← Tillbaka</a></p>
    <h1 style="margin-bottom:16px">${existing ? "Redigera bet" : "Nytt bet"}</h1>
    ${canSave() ? "" : `<div class="notice">Appen är inte kopplad till GitHub än – <a href="#/settings">lägg in token</a> för att kunna spara.</div>`}
    <form id="bf">
      <fieldset><legend>Köpet</legend>
        <div class="row">
          <label>Ticker (Yahoo Finance) <span class="hint">t.ex. VOLV-B.ST, INVE-B.ST, AAPL</span><input name="ticker" required value="${esc(b.ticker ?? "")}" autocomplete="off"></label>
          <label>Namn<input name="name" value="${esc(b.name ?? "")}" placeholder="Volvo B"></label>
          <label>Typ<select name="type">${["aktie", "fond", "etf", "certifikat", "annat"].map((t) => `<option${b.type === t ? " selected" : ""}>${t}</option>`).join("")}</select></label>
        </div>
        <div class="row">
          <label>Köpdatum<input type="date" name="buyDate" required value="${esc(b.buyDate ?? "")}"></label>
          <label>Köpkurs<input type="number" step="any" min="0" name="buyPrice" required value="${esc(b.buyPrice ?? "")}"></label>
          <label>Antal<input type="number" step="any" min="0" name="quantity" required value="${esc(b.quantity ?? "")}"></label>
          <label>Courtage/avgift<input type="number" step="any" min="0" name="fee" value="${esc(b.fee ?? "")}"></label>
        </div>
        <label>Tes – varför köper jag? <textarea name="thesis" placeholder="Vad ska hända för att det här ska gå upp? Vad skulle bevisa att jag hade fel?">${esc(b.thesis ?? "")}</textarea></label>
      </fieldset>

      <fieldset><legend>Exit-plan om det inte går som tänkt</legend>
        <div class="row">
          <label>Stop-loss (kurs) <span class="hint" id="stop-hint"></span><input type="number" step="any" min="0" name="stopLoss" value="${esc(b.stopLoss ?? "")}"></label>
          <label style="grid-column: span 2">Vad gör jag då?<input name="stopNote" value="${esc(b.stopNote ?? "")}" placeholder="Sälj allt, utan att tveka"></label>
        </div>
      </fieldset>

      <fieldset><legend>Plan för att sälja av</legend>
        <p class="hint" style="margin:0 0 8px">Du får en notis när kursen går över respektive mål.</p>
        <div id="targets">${(b.targets?.length ? b.targets : [{}]).map(targetRow).join("")}</div>
        <button type="button" class="btn small" id="add-target">+ Lägg till säljmål</button>
      </fieldset>

      <fieldset><legend>Egna larm</legend>
        <p class="hint" style="margin:0 0 8px">Extra kursgränser du vill få notis om, t.ex. "över 280 – flytta upp stop-loss".</p>
        <div id="alerts">${(b.alerts || []).map(alertRow).join("")}</div>
        <button type="button" class="btn small" id="add-alert">+ Lägg till larm</button>
      </fieldset>

      ${existing ? `<fieldset><legend>Försäljningar</legend>
        <div id="sales">${(b.sales || []).map(saleRow).join("")}</div>
        <button type="button" class="btn small" id="add-sale">+ Lägg till försäljning</button>
        <div class="row" style="margin-top:12px"><label>Status<select name="status"><option value="open"${b.status !== "closed" ? " selected" : ""}>Öppen</option><option value="closed"${b.status === "closed" ? " selected" : ""}>Stängd</option></select></label></div>
      </fieldset>` : ""}

      <label>Anteckningar<textarea name="notes">${esc(b.notes ?? "")}</textarea></label>

      <div class="form-actions">
        ${existing ? `<button type="button" class="btn danger" id="del" style="margin-right:auto">Ta bort</button>` : ""}
        <a class="btn ghost" href="${existing ? "#/bet/" + esc(existing.id) : "#/"}">Avbryt</a>
        <button class="btn primary" type="submit">Spara</button>
      </div>
    </form>`;

  const form = document.getElementById("bf");
  const add = (containerId, html) => document.getElementById(containerId).insertAdjacentHTML("beforeend", html);
  document.getElementById("add-target").onclick = () => add("targets", targetRow());
  document.getElementById("add-alert").onclick = () => add("alerts", alertRow());
  document.getElementById("add-sale")?.addEventListener("click", () => add("sales", saleRow({ date: today() })));
  form.addEventListener("click", (e) => { if (e.target.matches("[data-del]")) e.target.closest(".list-row").remove(); });

  const stopHint = () => {
    const bp = +form.buyPrice.value, sl = +form.stopLoss.value;
    document.getElementById("stop-hint").textContent = bp && sl ? `${pct(sl / bp - 1)} från köp` : "";
  };
  form.buyPrice.addEventListener("input", stopHint);
  form.stopLoss.addEventListener("input", stopHint);
  stopHint();

  const readRows = (cid) =>
    [...document.querySelectorAll(`#${cid} .list-row`)]
      .map((r) => Object.fromEntries([...r.querySelectorAll("[data-f]")].map((i) => [i.dataset.f, i.type === "number" ? (i.value === "" ? null : +i.value) : i.value.trim()])))
      .filter((o) => isNum(o.price));

  form.onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    const optNum = (k) => (f.get(k) === "" || f.get(k) == null ? null : +f.get(k));
    const bet = {
      ...(existing || {}),
      id: existing?.id || uid(),
      ticker: normTicker(f.get("ticker")),
      name: f.get("name").trim(),
      type: f.get("type"),
      status: f.get("status") || existing?.status || "open",
      buyDate: f.get("buyDate"),
      buyPrice: +f.get("buyPrice"),
      quantity: +f.get("quantity"),
      fee: optNum("fee"),
      thesis: f.get("thesis").trim(),
      stopLoss: optNum("stopLoss"),
      stopNote: f.get("stopNote").trim(),
      targets: readRows("targets").map(({ price, note }) => ({ price, note })),
      alerts: readRows("alerts").map(({ price, direction, note }) => ({ price, direction, note })),
      sales: existing ? readRows("sales").map((s) => ({ ...s, fee: +s.fee || 0 })) : [],
      notes: f.get("notes").trim(),
    };
    if (bet.stopLoss != null && bet.stopLoss >= bet.buyPrice && !confirm("Stop-loss ligger över köpkursen (trailing stop?). Spara ändå?")) return;

    const before = store.bets.slice();
    if (existing) store.bets = store.bets.map((x) => (x.id === bet.id ? bet : x));
    else store.bets = [...store.bets, bet];
    const btn = form.querySelector('[type="submit"]');
    btn.disabled = true;
    try {
      await saveBets(`${existing ? "Uppdatera" : "Nytt"} bet: ${bet.name || bet.ticker}`);
      toast(existing ? "Sparat." : "Sparat! Kurshistorik hämtas inom någon minut.");
      location.hash = `#/bet/${bet.id}`;
      if (!store.prices[bet.ticker]) setTimeout(() => refreshPricesFor(bet), 60000);
    } catch (err) {
      store.bets = before;
      btn.disabled = false;
      if (err.message !== "ingen token") toast(err.message, 5000);
    }
  };

  document.getElementById("del")?.addEventListener("click", async () => {
    if (!confirm(`Ta bort ${existing.name || existing.ticker}? Det går inte att ångra (förutom via git-historiken).`)) return;
    const before = store.bets.slice();
    store.bets = store.bets.filter((x) => x.id !== existing.id);
    try {
      await saveBets(`Ta bort bet: ${existing.name || existing.ticker}`);
      toast("Borttaget.");
      location.hash = "#/";
    } catch (err) {
      store.bets = before;
      if (err.message !== "ingen token") toast(err.message, 5000);
    }
  });
}

async function refreshPricesFor(bet) {
  await loadPrices();
  if (location.hash === `#/bet/${bet.id}` && store.prices[normTicker(bet.ticker)]) viewBet(bet.id);
}

function viewSettings() {
  const s = settings();
  $app.innerHTML = `
    <p class="small"><a href="#/">← Tillbaka</a></p>
    <h1 style="margin-bottom:16px">Inställningar</h1>
    <form class="card" id="setf">
      <p class="small muted" style="margin-top:0">För att spara bets skriver appen direkt till <code>bets.json</code> i ditt repo.
      Skapa en <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">fine-grained token</a>
      med åtkomst <b>bara till det här repot</b> och behörigheten <b>Contents: Read and write</b>.
      Tokenen sparas bara i den här webbläsaren (localStorage) och skickas bara till api.github.com.</p>
      <div class="row">
        <label>GitHub-användare<input name="owner" value="${esc(s.owner)}" required></label>
        <label>Repo<input name="repo" value="${esc(s.repo)}" required></label>
        <label>Branch<input name="branch" value="${esc(s.branch)}" required></label>
      </div>
      <label>Token<input name="token" type="password" value="${esc(s.token)}" placeholder="github_pat_…" autocomplete="off"></label>
      <div class="form-actions">
        <button type="button" class="btn ghost" id="forget">Glöm token</button>
        <button class="btn primary">Spara & testa</button>
      </div>
    </form>
    <h2>Notiser</h2>
    <div class="card small">
      Notiser skickas av GitHub Action via <a href="https://ntfy.sh" target="_blank" rel="noopener">ntfy.sh</a>.
      Installera ntfy-appen, prenumerera på ditt hemliga ämnesnamn och lägg samma namn som repo-secret <code>NTFY_TOPIC</code>.
      ${store.meta ? `<p class="muted">Kurser senast uppdaterade ${new Date(store.meta.updated).toLocaleString("sv-SE")}.${store.meta.errors?.length ? " Fel: " + esc(store.meta.errors.join("; ")) : ""}</p>` : ""}
    </div>`;
  const f = document.getElementById("setf");
  document.getElementById("forget").onclick = () => { saveSettings({ ...settings(), token: "" }); f.token.value = ""; toast("Token borttagen från webbläsaren."); };
  f.onsubmit = async (e) => {
    e.preventDefault();
    saveSettings({ owner: f.owner.value.trim(), repo: f.repo.value.trim(), branch: f.branch.value.trim() || "main", token: f.token.value.trim() });
    try {
      const file = await ghContents("bets.json");
      store.sha = file?.sha || null;
      if (file) store.bets = JSON.parse(b64decodeUtf8(file.content)).bets || [];
      toast(file ? "Kopplat! ✓" : "Kopplat, men bets.json saknas – den skapas när du sparar.");
      await loadPrices();
    } catch (err) {
      toast("Fungerar inte: " + err.message + ". Kolla repo-namn och token.", 6000);
    }
  };
}

function renderFooter() {
  const m = store.meta;
  document.getElementById("foot").innerHTML = m
    ? `Kurser från Yahoo Finance, uppdaterade ${new Date(m.updated).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" })}. Kan vara fördröjda.`
    : "Inga kurser hämtade än.";
}

/* ---------- Router ---------- */

let loading = null;
async function route() {
  if (!store.loaded) await (loading ||= loadAll());
  if (chart && !location.hash.startsWith("#/bet/")) { chart.remove(); chart = null; }
  const [, view, id] = (location.hash || "#/").split("/");
  window.scrollTo(0, 0);
  if (view === "bet") viewBet(decodeURIComponent(id));
  else if (view === "new") viewForm(null);
  else if (view === "edit") viewForm(decodeURIComponent(id));
  else if (view === "settings") viewSettings();
  else viewList();
}
window.addEventListener("hashchange", route);
// ntfy-länkar använder #bet/<id> (utan snedstreck) – normalisera.
if (/^#bet\//.test(location.hash)) location.replace("#/" + location.hash.slice(1));
else route();
