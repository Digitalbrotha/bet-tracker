// Hämtar kurser för alla bets i bets.json, sparar historik i data/prices/
// och skickar ntfy-notiser när en kurs passerar stop-loss, säljmål eller larm.
//
// Körs av GitHub Actions (.github/workflows/update.yml) men går också att köra lokalt:
//   node scripts/update.mjs            (NTFY_TOPIC=... för att testa notiser)

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PRICES_DIR = path.join(ROOT, "data", "prices");
const STATE_FILE = path.join(ROOT, "data", "alert-state.json");
const EVENTS_FILE = path.join(ROOT, "data", "events.json");
const META_FILE = path.join(ROOT, "data", "meta.json");

const NTFY_TOPIC = process.env.NTFY_TOPIC || "";
const NTFY_SERVER = process.env.NTFY_SERVER || "https://ntfy.sh";
const SITE_URL = process.env.SITE_URL || "";
// Ett larm som har löst ut återställs först när kursen gått tillbaka minst så här mycket,
// så att du inte får en notis var 15:e minut när kursen dansar runt gränsen.
const REARM_PCT = 0.01;

const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return fallback;
  }
}

async function writeJson(file, data) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(data, null, 2) + "\n", "utf8");
}

export function fileNameFor(ticker) {
  return ticker.replace(/[^A-Za-z0-9._-]/g, "_") + ".json";
}

function isoDate(unixSec, tz) {
  // Datum i börsens tidszon, så att en stängningskurs hamnar på rätt dag.
  return new Date(unixSec * 1000).toLocaleDateString("sv-SE", { timeZone: tz || "Europe/Stockholm" });
}

async function fetchYahoo(ticker, fromDate) {
  const p1 = Math.floor(new Date(fromDate).getTime() / 1000);
  const p2 = Math.floor(Date.now() / 1000) + 86400;
  const qs = `period1=${p1}&period2=${p2}&interval=1d&events=div%2Csplit&includePrePost=false`;
  let lastErr;
  for (const host of ["query1.finance.yahoo.com", "query2.finance.yahoo.com"]) {
    try {
      const res = await fetch(`https://${host}/v8/finance/chart/${encodeURIComponent(ticker)}?${qs}`, {
        headers: { "User-Agent": UA, Accept: "application/json" },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      const result = json?.chart?.result?.[0];
      if (!result) throw new Error(json?.chart?.error?.description || "tomt svar");
      return result;
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

function toHistory(result) {
  const meta = result.meta || {};
  const tz = meta.exchangeTimezoneName;
  const ts = result.timestamp || [];
  const closes = result.indicators?.quote?.[0]?.close || [];
  const byDate = new Map();
  ts.forEach((t, i) => {
    const c = closes[i];
    if (c == null || !isFinite(c)) return;
    byDate.set(isoDate(t, tz), +c.toFixed(4));
  });
  // Lägg till senaste kurs (intradag) som dagens punkt.
  if (meta.regularMarketPrice != null && meta.regularMarketTime) {
    byDate.set(isoDate(meta.regularMarketTime, tz), +(+meta.regularMarketPrice).toFixed(4));
  }
  const history = [...byDate.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  return {
    currency: meta.currency || null,
    name: meta.longName || meta.shortName || null,
    exchange: meta.fullExchangeName || meta.exchangeName || null,
    last: history.length
      ? { price: history[history.length - 1][1], date: history[history.length - 1][0], time: meta.regularMarketTime ? new Date(meta.regularMarketTime * 1000).toISOString() : null }
      : null,
    history,
  };
}

// Alla gränser för ett bet: stop-loss, säljmål och egna larm.
export function levelsFor(bet) {
  const levels = [];
  if (isNum(bet.stopLoss)) levels.push({ kind: "stop", direction: "below", price: +bet.stopLoss, note: bet.stopNote || "Stop-loss" });
  (bet.targets || []).forEach((t, i) => {
    if (isNum(t.price)) levels.push({ kind: `target${i + 1}`, direction: "above", price: +t.price, note: t.note || `Säljmål ${i + 1}` });
  });
  (bet.alerts || []).forEach((a, i) => {
    if (isNum(a.price)) levels.push({ kind: `alert${i + 1}`, direction: a.direction === "below" ? "below" : "above", price: +a.price, note: a.note || "Larm" });
  });
  return levels.map((l) => ({ ...l, key: `${bet.id}|${l.kind}|${l.direction}|${l.price}` }));
}

function isNum(v) {
  return v !== null && v !== "" && v !== undefined && isFinite(+v);
}

async function notify({ title, message, tags, priority, click }) {
  if (!NTFY_TOPIC) {
    console.log(`(ingen NTFY_TOPIC) ${title}: ${message}`);
    return;
  }
  const res = await fetch(`${NTFY_SERVER}/${encodeURIComponent(NTFY_TOPIC)}`, {
    method: "POST",
    body: message,
    headers: {
      // ntfy kräver ASCII i headers, så titeln skickas RFC 2047-kodad.
      Title: `=?UTF-8?B?${Buffer.from(title, "utf8").toString("base64")}?=`,
      Tags: tags,
      Priority: String(priority),
      ...(click ? { Click: click } : {}),
    },
  });
  if (!res.ok) console.error(`ntfy misslyckades: HTTP ${res.status} ${await res.text()}`);
}

function fmt(n) {
  return (+n).toLocaleString("sv-SE", { maximumFractionDigits: 2 });
}

async function main() {
  const { bets = [] } = await readJson(path.join(ROOT, "bets.json"), { bets: [] });
  const state = await readJson(STATE_FILE, {});
  const events = await readJson(EVENTS_FILE, []);
  await mkdir(PRICES_DIR, { recursive: true });

  // Hämta från tidigaste köpdatum (minus 90 dagar för sammanhang) per ticker.
  const fromByTicker = new Map();
  for (const b of bets) {
    if (!b.ticker) continue;
    const t = b.ticker.trim().toUpperCase();
    const d = new Date(b.buyDate || Date.now());
    d.setDate(d.getDate() - 90);
    const prev = fromByTicker.get(t);
    if (!prev || d < prev) fromByTicker.set(t, d);
  }

  const prices = {};
  const errors = [];
  for (const [ticker, from] of fromByTicker) {
    try {
      const data = toHistory(await fetchYahoo(ticker, from.toISOString().slice(0, 10)));
      prices[ticker] = data;
      await writeJson(path.join(PRICES_DIR, fileNameFor(ticker)), { ticker, updated: new Date().toISOString(), ...data });
      console.log(`${ticker}: ${data.last?.price} ${data.currency} (${data.history.length} dagar)`);
    } catch (e) {
      errors.push(`${ticker}: ${e.message}`);
      console.error(`Kunde inte hämta ${ticker}: ${e.message}`);
      const old = await readJson(path.join(PRICES_DIR, fileNameFor(ticker)), null);
      if (old) prices[ticker] = old;
    }
  }

  // Kolla gränser för öppna bets.
  const activeKeys = new Set();
  for (const bet of bets) {
    if (bet.status === "closed") continue;
    const p = prices[(bet.ticker || "").trim().toUpperCase()];
    const price = p?.last?.price;
    if (price == null) continue;

    for (const lvl of levelsFor(bet)) {
      activeKeys.add(lvl.key);
      const crossed = lvl.direction === "above" ? price >= lvl.price : price <= lvl.price;
      const rearm = lvl.direction === "above" ? price < lvl.price * (1 - REARM_PCT) : price > lvl.price * (1 + REARM_PCT);
      const prev = state[lvl.key] || "armed";

      if (prev === "armed" && crossed) {
        state[lvl.key] = "triggered";
        const isStop = lvl.kind === "stop";
        const pct = bet.buyPrice ? ((price / bet.buyPrice - 1) * 100).toFixed(1) : null;
        const title = `${isStop ? "STOP" : lvl.kind.startsWith("target") ? "Säljmål" : "Larm"}: ${bet.name || bet.ticker}`;
        const message =
          `${bet.ticker} ${lvl.direction === "above" ? "över" : "under"} ${fmt(lvl.price)} - nu ${fmt(price)} ${p.currency || ""}` +
          (pct != null ? ` (${pct > 0 ? "+" : ""}${pct}% sedan köp)` : "") +
          `\nPlan: ${lvl.note}`;
        await notify({
          title,
          message,
          tags: isStop ? "rotating_light,chart_with_downwards_trend" : "chart_with_upwards_trend",
          priority: isStop ? 5 : 4,
          click: SITE_URL ? `${SITE_URL.replace(/\/$/, "")}/#bet/${bet.id}` : undefined,
        });
        events.unshift({ time: new Date().toISOString(), betId: bet.id, ticker: bet.ticker, kind: lvl.kind, direction: lvl.direction, level: lvl.price, price, note: lvl.note });
      } else if (prev === "triggered" && rearm) {
        state[lvl.key] = "armed";
      }
    }
  }
  // Rensa state för gränser som inte längre finns (ändrade/borttagna bets).
  for (const k of Object.keys(state)) if (!activeKeys.has(k)) delete state[k];

  await writeJson(STATE_FILE, state);
  await writeJson(EVENTS_FILE, events.slice(0, 300));
  await writeJson(META_FILE, { updated: new Date().toISOString(), errors });

  if (errors.length && errors.length === fromByTicker.size) process.exitCode = 1;
}

if (!existsSync(path.join(ROOT, "bets.json"))) {
  console.error("Hittar inte bets.json");
  process.exit(1);
}
main();
