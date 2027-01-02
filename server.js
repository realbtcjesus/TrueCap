#!/usr/bin/env node
// TrueCap — a market-cap aggregator that lists Bitcoin BLAKE2b (XBT) with its
// full on-chain supply alongside the top coins from CoinGecko.
//
//   node server.js            start the site (http://localhost:8080)
//   node server.js --check    test every data source once and print what it got
//   MOCK=1 node server.js     run offline with bundled demo data

const http = require('http');
const fs = require('fs');
const path = require('path');
const { resolveSupply } = require('./lib/supply');
const { fetchMarket, aggregate } = require('./lib/markets');

const ROOT = __dirname;
const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const MOCK = process.env.MOCK === '1';
const PORT = Number(process.env.PORT || config.port || 8080);
// Where price history and the cached logo are kept. On a cloud host, point
// DATA_DIR at a persistent disk so history survives restarts and updates.
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const HISTORY_FILE = path.join(DATA_DIR, MOCK ? 'history-mock.json' : 'history.json');
const SITE = config.siteName || 'TrueCap';
const stats = require('./lib/stats')(path.join(DATA_DIR, MOCK ? 'stats-mock.json' : 'stats.json'));
// TrueCap's own price history for every coin (see lib/history.js), and gap-filling from exchange candles.
const CHARTS = config.charts || {};
const coinHistory = require('./lib/history')(path.join(DATA_DIR, MOCK ? 'coin-history-mock' : 'coin-history'), { keepHourlyYears: CHARTS.keepHourlyYears ?? 'forever' });
coinHistory.trackMinutes(config.xbt.id); // XBT's 1-minute chart comes from TrueCap's own blended price
const backfill = require('./lib/backfill');
const { group: groupCandles } = require('./lib/exchange-candles');
const IND = config.independence || {};
let charts = null; // set up once the live price streams exist (below)
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { stats.save(); coinHistory.save(); if (charts) charts.save(); if (listed) listed.save(); process.exit(0); });

// /stats is private. On a server, set STATS_PASSWORD; without it, only this computer can open it.
// Signing in: a password form on /stats sets a cookie for 30 days (works in every browser, including
// ones that can't show a password pop-up). The browser pop-up (Basic auth) still works too.
// The cookie holds an expiry time and a signature made with STATS_PASSWORD, so changing the
// password signs everyone out.
const STATS_COOKIE = 'tc_stats', STATS_DAYS = 30;
const statsSign = (exp) => require('crypto').createHmac('sha256', process.env.STATS_PASSWORD || '').update('stats:' + exp).digest('hex');
const sameText = (x, y) => { const a = Buffer.from(String(x)), b = Buffer.from(String(y)); return a.length === b.length && require('crypto').timingSafeEqual(a, b); };
function statsCookieOk(req) {
  const m = new RegExp('(?:^|;\\s*)' + STATS_COOKIE + '=(\\d+)\\.([0-9a-f]{64})').exec(req.headers.cookie || '');
  return !!m && Number(m[1]) > Date.now() && sameText(m[2], statsSign(m[1]));
}
function statsAllowed(req) {
  const pw = process.env.STATS_PASSWORD;
  if (pw) {
    if (statsCookieOk(req)) return true;
    const m = /^Basic\s+(.+)$/i.exec(req.headers.authorization || '');
    if (!m) return false;
    const given = Buffer.from(m[1], 'base64').toString().split(':').slice(1).join(':');
    return sameText(given, pw);
  }
  const ip = req.socket.remoteAddress || '';
  return !req.headers['x-forwarded-for'] && /^(::1|127\.0\.0\.1|::ffff:127\.0\.0\.1)$/.test(ip);
}
function statsDenied(res) {
  if (process.env.STATS_PASSWORD) {
    res.writeHead(401, { 'www-authenticate': 'Basic realm="Site stats", charset="UTF-8"', 'content-type': 'text/plain' });
    return res.end('Password required. Sign in at /stats.');
  }
  return send(res, 403, 'The stats page is turned off on this server. Set STATS_PASSWORD in your hosting settings to turn it on.', 'text/plain; charset=utf-8');
}
// The sign-in form, and at most 10 wrong passwords per address every 15 minutes.
const loginTries = new Map();
const clientIp = (req) => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
function loginPage(res, msg = '') {
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Site stats: sign in</title>
<style>body{margin:0;font:15px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;background:#f7f8fa;color:#0d1421;display:grid;place-items:center;min-height:100vh}
form{background:#fff;border:1px solid #eef0f3;border-radius:14px;padding:26px 28px;width:min(340px,90vw)}h1{font-size:19px;margin:0 0 14px}
input{width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid #d6dae1;border-radius:9px;font:inherit;margin:6px 0 14px}
button{width:100%;padding:10px;border:0;border-radius:9px;background:#0d1421;color:#fff;font:inherit;font-weight:700;cursor:pointer}.e{color:#dc2626;font-size:13px;margin:0 0 10px}</style></head>
<body><form method="post" action="/stats/login"><h1>Site stats</h1>${msg ? `<p class="e">${msg}</p>` : ''}<label for="pw">Password</label><input id="pw" name="password" type="password" autocomplete="current-password" autofocus required><button type="submit">Sign in</button></form></body></html>`;
  return send(res, msg ? 401 : 200, html, 'text/html; charset=utf-8');
}
function handleLogin(req, res) {
  if (!process.env.STATS_PASSWORD) return statsDenied(res);
  const ip = clientIp(req), now = Date.now();
  const t = (loginTries.get(ip) || []).filter((x) => now - x < 15 * 60e3);
  if (t.length >= 10) return loginPage(res, 'Too many tries. Wait 15 minutes and try again.');
  let body = '';
  req.on('data', (c) => { body += c; if (body.length > 2048) req.destroy(); });
  req.on('end', () => {
    const pw = new URLSearchParams(body).get('password') || '';
    if (!sameText(pw, process.env.STATS_PASSWORD)) { t.push(now); loginTries.set(ip, t); return loginPage(res, 'Wrong password.'); }
    loginTries.delete(ip);
    const exp = now + STATS_DAYS * 864e5;
    const secure = /^https/.test(String(req.headers['x-forwarded-proto'] || '')) ? '; Secure' : '';
    res.writeHead(303, { location: '/stats', 'set-cookie': `${STATS_COOKIE}=${exp}.${statsSign(exp)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${STATS_DAYS * 86400}${secure}`, 'cache-control': 'no-store' });
    res.end();
  });
}
if (process.env.COINGECKO_API_KEY) config.coingecko.apiKey = process.env.COINGECKO_API_KEY;

// ---------- fetch (real or mock) ----------
const fetchImpl = MOCK ? require('./lib/mockfetch')(path.join(ROOT, 'fixtures')) : globalThis.fetch;

// ---------- live prices (SPM, XMR and XBT stream in between refreshes) ----------
const LIVE = config.live || {};
const live = LIVE.enabled === false || process.argv.includes('--check') ? null : require('./lib/live')(LIVE, { fetchImpl, mock: MOCK });
const LIVE_STALE = (LIVE.staleSeconds || 900) * 1000;
function livePrice(id) {
  const p = live && live.prices[id];
  return p && Date.now() - p.t < LIVE_STALE ? p.price : null;
}

// ---------- charts (see lib/charts.js) ----------
const snapCoin = (id) => (snapshot.coins || []).find((c) => c.id === id);
// Binance candles go through the Frankfurt helper (Binance refuses US servers).
const BINANCE_KLINES = 'https://api.binance.com/api/v3/klines?';
const relayEnv = () => ({ url: process.env.RELAY_URL || '', key: process.env.RELAY_KEY || '' });
function chartsFetch(url, opts) {
  const u = String(url), r = relayEnv();
  if (!MOCK && u.startsWith(BINANCE_KLINES) && r.url && r.key) {
    return fetch(r.url.replace(/\/$/, '') + '/binance/klines?' + u.slice(BINANCE_KLINES.length), { headers: { 'x-relay-key': r.key, accept: 'application/json' }, signal: AbortSignal.timeout(30000) });
  }
  return fetchImpl(url, opts);
}
const binanceCharts = CHARTS.binance !== false && (MOCK || !!(relayEnv().url && relayEnv().key));
if (live) {
  charts = require('./lib/charts')({
    history: coinHistory, live, fetchImpl: chartsFetch, cfg: { ...CHARTS, binance: binanceCharts },
    metaFile: path.join(DATA_DIR, MOCK ? 'charts-meta-mock.json' : 'charts-meta.json'),
    usdt: () => { const t = snapCoin('tether'); return t && t.current_price > 0.9 && t.current_price < 1.1 ? t.current_price : 1; },
    currentPrice: (id) => livePrice(id) || (snapCoin(id) || {}).current_price,
    symbolOf: (id) => (snapCoin(id) || {}).symbol || '',
    // Coins no exchange trades: CoinPaprika's daily prices before TrueCap's own record starts.
    cgSeries: (id, days) => (CP.chartFallback === 'coingecko' ? coinChart(id, days) : paprikaSeries(id, days)),
  });
}

// ---------- TrueCap's own volume, the Frankfurt helper and CoinPaprika (see lib/volume.js, relay.js, lib/paprika.js) ----------
const VOL = config.volume || {};
const PAP = config.coinpaprika || {};
const paprika = PAP.enabled === false ? null : require('./lib/paprika')({ fetchImpl, cfg: PAP });
const RELAY = { url: process.env.RELAY_URL || '', key: process.env.RELAY_KEY || '' };
const volume = VOL.enabled === false ? null : require('./lib/volume')({
  fetchImpl, cfg: VOL, relay: RELAY, mock: MOCK,
  coins: () => (snapshot.coins || []).filter((c) => !c.isXbt).map((c) => ({ id: c.id, symbol: c.origSymbol || c.symbol, price: livePrice(c.id) || c.current_price })),
  known: () => (paprika ? paprika.list() : []),
  skip: () => volumeSkips(), skipPair: () => pairSkips(),
});
// Exchange reserves from DefiLlama (lib/reserves.js), for the reserves check below.
const RES = config.reserves || {};
const reserves = require('./lib/reserves')({ DATA_DIR, MOCK, slugs: RES.slugs || {} });
// The reserves check (Jan 2, 2027; it replaced the old whole-exchange order-book rule, which padded order
// books could fool and which wrongly caught Binance). An exchange can't honestly trade many times
// everything it holds every day:
//  - reserves of reserves.thinUsd ($25M) or more: reported daily trading must stay under reserves.maxTimes (1) × reserves;
//  - reserves under that (DefiLlama probably tracks only part of them, e.g. coins on chains it doesn't read):
//    under reserves.thinMaxTimes (20) × reserves;
//  - no reserve data: the traffic check, reported daily trading per monthly website visit (config.exchangeTraffic,
//    entered by hand from Similarweb) must stay under reserves.maxPerVisitUsd ($1,000). With no traffic figure
//    either, the exchange is counted and marked "reserves not published".
// { key: { reported, reserves, ratio, limit, thin, visits, perVisit, fails, unverified } }
function exchangeChecks() {
  const v = volume && volume.get(), T = config.exchangeTraffic || {}, out = {};
  const thinUsd = RES.thinUsd ?? 25e6;
  for (const e of (v && v.exchanges) || []) {
    if (!e.ok) continue;
    const rep = e.reported || 0, res = reserves.get(e.key), row = { reported: rep, reserves: res };
    if (res) { row.thin = res < thinUsd; row.limit = row.thin ? (RES.thinMaxTimes ?? 20) : (RES.maxTimes ?? 1); row.ratio = rep / res; row.fails = row.ratio > row.limit; }
    else if (T[e.key] && T[e.key].visits > 0) { row.visits = T[e.key].visits; row.perVisit = rep / row.visits; row.limit = RES.maxPerVisitUsd ?? 1000; row.fails = row.perVisit > row.limit; }
    else row.unverified = true;
    out[e.key] = row;
  }
  return out;
}
// Exchanges left out of TrueCap's volume count, and so of its prices: those listed in volume.exclude (by
// hand) and those failing the reserves check. { key: reason }
function volumeSkips() {
  const out = {};
  for (const k of VOL.exclude || []) out[k] = 'left out by hand: ' + ((VOL.excludeNotes || {})[k] || 'see volume.exclude');
  if (RES.enabled !== false) {
    const big = (n) => '$' + (n >= 1e9 ? (n / 1e9).toFixed(2) + 'B' : (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + 'M');
    const keep = new Set(RES.neverDrop || []); // e.g. NonKYC: DefiLlama can't see most of its coins, so a breach is a stats-page warning, not a removal
    for (const [k, c] of Object.entries(exchangeChecks())) {
      if (!c.fails || out[k] || keep.has(k)) continue;
      out[k] = c.reserves ? `reports ${big(c.reported)} a day against ${big(c.reserves)} in reserves (${c.ratio >= 10 ? Math.round(c.ratio) : c.ratio.toFixed(1)}×; the limit is ${c.limit}×) (reserves check)`
        : `reports ${big(c.reported)} a day with about ${(c.visits / 1e6).toFixed(c.visits < 1e6 ? 2 : 1)}M website visits a month ($${Math.round(c.perVisit).toLocaleString('en-US')} a day per monthly visit; the limit is $${c.limit.toLocaleString('en-US')}) (traffic check)`;
    }
  }
  return out;
}
// Exchanges that pass the reserves check (published reserves, under the limit): "typical" for the
// single-market check below is worked out from these only.
function trustedExchanges() {
  const skips = volumeSkips();
  return new Set(Object.entries(exchangeChecks()).filter(([k, c]) => c.reserves && !c.fails && !skips[k]).map(([k]) => k));
}
// Single markets left out (since Jan 1, 2027): an exchange can look normal overall but report one coin's
// trading far out of line with its order book for that coin (e.g. Bitrue's BTC/USDT: about 250 times its
// order book a day, against about 40 for the typical exchange). Any exchange-coin pair reporting more than
// suspectPairTurnover (default 10) times the typical exchange's turnover for that coin, with at least
// $5 million a day, is left out of the volume count; the rest of the exchange still counts.
// { exchange key: { coin symbol: reason } }
function pairSkips() {
  const out = {};
  if (VOL.excludeSuspect === false) return out;
  try {
    const r = typeof depth !== 'undefined' && depth && depth.report(trustedExchanges());
    if (!r) return out;
    for (const e of r.exchanges || []) for (const [b, row] of Object.entries(e.coins || {})) {
      const typ = r.typicalTurnover && r.typicalTurnover[b];
      if (!typ || row.turnover == null || !row.complete || !(row.reportedUsd >= 5e6)) continue;
      const x = row.turnover / typ;
      if (x > (VOL.suspectPairTurnover || 10)) (out[e.key] = out[e.key] || {})[b] = `${b} reports ${x.toFixed(1)}× the typical exchange's trading per dollar of orders`;
    }
  } catch { /* no report yet */ }
  return out;
}
const relayLive = live && !MOCK && RELAY.url && RELAY.key && VOL.helperLivePrices !== false
  ? require('./lib/relay-client')({ url: RELAY.url, key: RELAY.key, live }) : null;
// TrueCap's own circulating supply for the coins free public sources cover (see lib/own-supply.js).
const SUP = config.supply || {};
// Backups for the top 250 where TrueCap has no figure of its own: TrueCap's exchange lists (prices),
// then CoinPaprika, and only then CoinGecko (config "backups").
const BK = config.backups || {};
const paprikaOf = (c) => (BK.coinPaprika !== false && listed && listed.paprikaFor ? listed.paprikaFor(c.id) : null);
const within = (a, b, pct) => a > 0 && b > 0 && Math.abs(a / b - 1) * 100 <= pct;
const ownSupply = SUP.enabled === false ? null : require('./lib/own-supply')({ fetchImpl, cfg: SUP, heliusKey: process.env.HELIUS_API_KEY || '', file: path.join(DATA_DIR, MOCK ? 'own-supply-mock.json' : 'own-supply.json') });
// CoinMarketCap: the third referee next to CoinGecko and CoinPaprika (lib/cmc.js; COINMARKETCAP_API_KEY).
const CMC = config.coinMarketCap || {};
const cmc = CMC.enabled === false || process.argv.includes('--check') ? null : require('./lib/cmc')({ fetchImpl, key: process.env.COINMARKETCAP_API_KEY || (MOCK ? 'demo' : ''), cfg: CMC });
const cmcOf = (c) => (cmc ? cmc.get(c.id) : null);
// Each coin's contract addresses (token-addresses.json), re-read when the file changes.
let addrCache = { at: 0, coins: {} };
// Automatic token contract check (lib/token-check.js): what each token's contract lets its admin do. Daily.
const TC = config.tokenCheck || {};
const tokenCheck = TC.enabled === false || process.argv.includes('--check') ? null : require('./lib/token-check')({
  fetchImpl, getJson: (u) => getJson(u), cgBase: config.coingecko.base, heliusKey: process.env.HELIUS_API_KEY || '',
  file: path.join(DATA_DIR, MOCK ? 'token-check-mock.json' : 'token-check.json'), cfg: TC,
});
function runTokenCheck() {
  if (!tokenCheck) return;
  const d = decentralization(), skip = new Set([...Object.keys(d.coins || {}), ...Object.keys(d.tokens || {}), ...(d.ownChains || [])]);
  const coins = [...(snapshot.coins || []), ...(snapshot.listed || [])].filter((c) => !c.isXbt && !skip.has(c.id)).map((c) => ({ id: c.id, pid: c.pid }));
  if (listed && !(snapshot.listed || []).length) { setTimeout(runTokenCheck, 120e3); return; } // wait for CoinPaprika's list (coins beyond the top)
  if (coins.length) tokenCheck.run(coins).catch((e) => console.error('Token check failed:', e.message));
}
// Decentralization scores, researched by hand and kept in decentralization.json (re-read when the file changes).
let decCache = { at: 0, data: { coins: {} } };
function decentralization() {
  try { const f = path.join(ROOT, 'decentralization.json'), st = fs.statSync(f); if (st.mtimeMs !== decCache.at) decCache = { at: st.mtimeMs, data: JSON.parse(fs.readFileSync(f, 'utf8')) }; } catch { /* keep */ }
  return decCache.data;
}
function tokenAddresses() {
  try { const f = path.join(ROOT, 'token-addresses.json'), st = fs.statSync(f); if (st.mtimeMs !== addrCache.at) addrCache = { at: st.mtimeMs, coins: JSON.parse(fs.readFileSync(f, 'utf8')).coins || {} }; } catch { /* keep */ }
  return addrCache.coins;
}
// Decentralization score history: each coin's total once a day (DATA_DIR/dec-history.json, up to 800 days),
// for the ranking page's "biggest changes" and the chart on coin pages.
const DEC_HIST_FILE = path.join(DATA_DIR, MOCK ? 'dec-history-mock.json' : 'dec-history.json');
let decHist = {};
try { decHist = JSON.parse(fs.readFileSync(DEC_HIST_FILE, 'utf8')) || {}; } catch { /* first run */ }
function recordDecHistory() {
  const d = decentralizationLive(); if (!d) return;
  const day = new Date().toISOString().slice(0, 10), row = {};
  for (const [id, c] of Object.entries(d.coins || {})) row[id] = c.total;
  decHist[day] = row;
  const days = Object.keys(decHist).sort(); while (days.length > 800) delete decHist[days.shift()];
  try { fs.writeFileSync(DEC_HIST_FILE, JSON.stringify(decHist)); } catch { /* ignore */ }
}
setTimeout(recordDecHistory, 15 * 60e3).unref?.(); setInterval(recordDecHistory, 6 * 36e5).unref();
// Score changes: each coin's total now vs about `days` ago (the oldest day on record if shorter).
function decMovers(days = 30) {
  const d = decentralizationLive(); if (!d) return { since: null, changes: [] };
  const keys = Object.keys(decHist).sort(), today = new Date().toISOString().slice(0, 10);
  const target = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10);
  const base = keys.filter((k) => k < today).find((k) => k >= target) || keys.filter((k) => k < today)[0];
  if (!base) return { since: null, changes: [] };
  const seen = new Set(), changes = [];
  for (const [id, c] of Object.entries(d.coins || {})) {
    const was = decHist[base][id]; if (was == null || was === c.total) continue;
    const k = c.total + '|' + c.notes.dev; if (seen.has(k + '|' + was)) continue; seen.add(k + '|' + was);
    changes.push({ id, was, now: c.total, change: c.total - was });
  }
  changes.sort((a, b) => Math.abs(b.change) - Math.abs(a.change));
  return { since: base, changes: changes.slice(0, 30) };
}

// Accounts: sign in with a one-time email code (lib/accounts.js). Emails go through Resend (RESEND_API_KEY).
const accounts = config.accounts && config.accounts.enabled === false ? null : require('./lib/accounts')({
  file: path.join(DATA_DIR, MOCK ? 'accounts-mock.json' : 'accounts.json'), resendKey: process.env.RESEND_API_KEY || '', mock: MOCK,
  from: (config.accounts && config.accounts.from) || 'TrueCap <login@truecap.net>', siteName: config.siteName || 'TrueCap', siteUrl: (config.siteUrl || 'https://truecap.net').replace(/\/$/, ''), fetchImpl,
});
const SESSION_COOKIE = 'tc_session';
const sessionOf = (req) => { const m = String(req.headers.cookie || '').match(/(?:^|;\s*)tc_session=([A-Za-z0-9_-]+)/); return m ? m[1] : null; };
// Account requests change things, so they must come from TrueCap's own pages (custom header + JSON).
const fromOurPage = (req) => req.headers['x-tc'] === '1';
function readJsonBody(req, max, cb) {
  let body = '', over = false;
  req.on('data', (c) => { body += c; if (body.length > max) { over = true; req.destroy(); } });
  req.on('end', () => { if (over) return cb(null, 413); let j; try { j = JSON.parse(body || '{}'); } catch { return cb(null, 400); } cb(j); });
}
function serveAccountApi(req, res, url) {
  if (!accounts) return send(res, 503, { ok: false, error: 'Accounts are turned off.' });
  const p = url.pathname, tok = sessionOf(req);
  const secure = String(req.headers['x-forwarded-proto'] || '').includes('https') || SITE_URL.startsWith('https') && !/localhost|127\.0\.0\.1/.test(String(req.headers.host || ''));
  const cookie = (v, age) => `${SESSION_COOKIE}=${v}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${secure ? '; Secure' : ''}`;
  if (p === '/api/me' && req.method === 'GET') { const m = accounts.me(tok); res.setHeader('cache-control', 'no-store'); return m ? send(res, 200, m) : send(res, 401, { signedIn: false }); }
  if (req.method !== 'GET' && !fromOurPage(req)) return send(res, 403, { ok: false, error: 'Not allowed.' });
  if (p === '/api/auth/request' && req.method === 'POST') return readJsonBody(req, 2048, async (j, bad) => { if (!j) return send(res, bad, { ok: false }); const r = await accounts.request(j.email, clientIp(req)); send(res, r.ok ? 200 : r.status, r.ok ? { ok: true } : { ok: false, error: r.error }); });
  if (p === '/api/auth/verify' && req.method === 'POST') return readJsonBody(req, 2048, (j, bad) => {
    if (!j) return send(res, bad, { ok: false });
    const r = accounts.verify(j.email, j.code);
    if (!r.ok) return send(res, r.status, { ok: false, error: r.error });
    res.setHeader('set-cookie', cookie(r.token, accounts.sessionDays * 86400));
    send(res, 200, { ok: true, email: r.email, isNew: r.isNew });
  });
  if (p === '/api/auth/logout' && req.method === 'POST') { accounts.logout(tok); res.setHeader('set-cookie', cookie('', 0)); return send(res, 200, { ok: true }); }
  if (p === '/api/me/data' && req.method === 'PUT') return readJsonBody(req, 256 * 1024, (j, bad) => { if (!j) return send(res, bad, { ok: false }); const r = accounts.setData(tok, j); send(res, r.ok ? 200 : r.status, r.ok ? { ok: true } : { ok: false, error: r.error }); });
  if (p === '/api/me' && req.method === 'DELETE') { const ok = accounts.remove(tok); res.setHeader('set-cookie', cookie('', 0)); return send(res, ok ? 200 : 401, { ok }); }
  return send(res, 404, { ok: false });
}

// Corrections sent by visitors from coin pages (lib/corrections.js), read on the private stats page.
const corrections = config.corrections && config.corrections.enabled === false ? null
  : require('./lib/corrections')({ file: path.join(DATA_DIR, MOCK ? 'corrections-mock.json' : 'corrections.json'), cfg: config.corrections || {} });

// Keeps the developer counts in the decentralization scores current (lib/dec-refresh.js).
const decRefresh = config.decRefresh && config.decRefresh.enabled === false || process.argv.includes('--check') || MOCK ? null
  : require('./lib/dec-refresh')({ fetchImpl, file: path.join(DATA_DIR, 'dec-refresh.json'), token: process.env.GITHUB_TOKEN || '', coins: () => (decentralization() || {}).coins, cfg: config.decRefresh || {} });
const DEC_W = { block: 0.20, control: 0.20, funding: 0.15, dev: 0.10, launch: 0.20, node: 0.15 };
// decentralization.json with the latest automatic developer counts applied (score, total and note).
function decentralizationLive() {
  const d = decentralization();
  if (!d || !decRefresh) return d;
  const coins = {};
  for (const [id, c] of Object.entries(d.coins || {})) {
    const r = decRefresh.get(c);
    if (!r) { coins[id] = c; continue; }
    const dev = Math.round(Math.min(1, Math.log(1 + r.devs) / Math.log(151)) * 100);
    const scores = { ...c.scores, dev };
    const total = Math.round(Object.keys(DEC_W).reduce((t, k) => t + (scores[k] || 0) * DEC_W[k], 0));
    const where = c.devName || c.devRepos.map((x) => x.split('/').pop()).join(', ');
    const n = r.devs, who = n === 1 ? 'person' : 'people';
    const note = n ? `${r.capped ? 'At least' : 'About'} ${n} ${who} made changes to ${where} in the last 90 days (counted automatically on ${new Date(r.at).toISOString().slice(0, 10)}).`
      : `No public changes to ${where} in the last 90 days (checked automatically on ${new Date(r.at).toISOString().slice(0, 10)}).`;
    coins[id] = { ...c, scores, total, raw: { ...c.raw, devs: n }, notes: { ...c.notes, dev: note }, devCheckedAt: r.at };
  }
  return { ...d, coins };
}

// Total supply straight from the blockchains, for single-chain tokens (lib/chain-supply.js).
const chainSupply = config.chainSupply && config.chainSupply.enabled === false || process.argv.includes('--check') ? null
  : require('./lib/chain-supply')({ fetchImpl, heliusKey: process.env.HELIUS_API_KEY || '', addresses: tokenAddresses, cfg: config.chainSupply || {}, locks: () => supplyLocks() });
// supply-locks.json: for each token reviewed by hand, its vesting and escrow contracts (locked by code). An entry, even with
// an empty list, marks the token as reviewed, so its every-coin figure is shown (Jan 2, 2027).
let locksCache = { at: 0, data: {} };
function supplyLocks() { if (Date.now() - locksCache.at > 6e5) { try { locksCache = { at: Date.now(), data: JSON.parse(fs.readFileSync(path.join(ROOT, 'supply-locks.json'), 'utf8')).tokens || {} }; } catch { locksCache = { at: Date.now(), data: {} }; } } return locksCache.data; }

// The referees' circulating supply for a coin: CoinGecko's, CoinPaprika's (its market cap / its price) and CoinMarketCap's.
function supplyOpinions(c) {
  const t = paprikaOf(c), k = cmcOf(c);
  return [['CoinGecko', c.circulating_supply], ['CoinPaprika', t && t.price > 0 && t.cap > 0 ? t.cap / t.price : null], ['CoinMarketCap', k && k.circulating > 0 ? k.circulating : null]].filter(([, v]) => v > 0);
}
// The figure most referees agree on (within pct of each other): two or more agreeing -> their middle value;
// only one referee has a figure -> that one; none agree -> the middle of the three, marked as disputed.
function consensus(ops, pct) {
  if (!ops.length) return null;
  if (ops.length === 1) return { value: ops[0][1], agree: [ops[0][0]], alone: true };
  let best = null;
  for (const [, v] of ops) { const g = ops.filter(([, w]) => within(w, v, pct)); if (!best || g.length > best.length) best = g; }
  const mid = (a) => { const b = a.map((x) => x[1]).sort((x, y) => x - y); return b.length % 2 ? b[(b.length - 1) / 2] : (b[b.length / 2 - 1] + b[b.length / 2]) / 2; };
  if (best.length >= 2) return { value: mid(best), agree: best.map((x) => x[0]) };
  const sorted = [...ops].sort((a, b) => a[1] - b[1]), m = sorted[Math.floor(sorted.length / 2)];
  return { value: m[1], agree: [m[0]], disputed: true };
}
// Circulating supply for each top-250 coin:
//   1. TrueCap's own figure (lib/own-supply.js), unless it's more than supply.maxDiffPct from the referees'
//      figure (that usually means a different idea of "circulating"; then the referees' figure is used)
//   2. otherwise the referees' figure (two of three agreeing within backups.agreePct, default 2%)
// Then the blockchain's total supply, where TrueCap reads it and it's consistent, is used for the total and
// the fully diluted value.
function applySupply(coins) {
  for (const c of coins) {
    if (c.isXbt) continue;
    const ops = supplyOpinions(c), cs = consensus(ops, BK.agreePct ?? 2);
    c.supplyOpinions = Object.fromEntries(ops.map(([k, v]) => [k, Math.round(v)]));
    c.cgCirculating = c.circulating_supply;
    const f = ownSupply && ownSupply.get(c.id);
    let used = false;
    // supply.definition 'existing' (chosen Jan 2, 2027): TrueCap shows every coin in existence, minus coins burned and
    // coins locked by code (vesting, escrow). Native chains: lib/own-supply.js ("existing"); tokens: their total on the
    // chain minus burn addresses and supply-locks.json (lib/chain-supply.js), once reviewed. A figure still awaiting a
    // review (f.review) isn't shown yet; those coins keep the best figure available meanwhile.
    const EX = SUP.definition === 'existing';
    const chx = chainSupply && chainSupply.get(c.id);
    if (EX && chx && chx.reviewed && chx.existing > 0) {
      const ref0 = cs ? cs.value : c.circulating_supply;
      // singleChain (set by hand in supply-locks.json once checked that the token exists on no other blockchain): the
      // chain total is the whole supply, so it wins even below the outside figure (which then can't be right).
      const single = !!((supplyLocks()[c.id] || {}).singleChain);
      if (single && ref0 > 0 && chx.existing < ref0 * 0.98) c.outsideAboveExisting = { outside: Math.round(ref0), existing: Math.round(chx.existing), network: chx.network };
      if (!(ref0 > 0) || chx.existing >= ref0 * 0.98 || single) {
        c.ownSupply = chx.existing; c.ownSupplySource = `its contract on ${chx.network[0].toUpperCase() + chx.network.slice(1)}: total ${Math.round(chx.total).toLocaleString('en-US')}${chx.notMinted ? ' minus ' + Math.round(chx.notMinted).toLocaleString('en-US') + ' never created' : ''}${chx.burned >= 1 ? ' minus ' + Math.round(chx.burned).toLocaleString('en-US') + ' burned' : ''}${chx.locked >= 1 ? ' minus ' + Math.round(chx.locked).toLocaleString('en-US') + ' locked by code' : ''}`;
        c.supplyDiffPct = ref0 > 0 ? (chx.existing / ref0 - 1) * 100 : null;
        c.circulating_supply = chx.existing; c.supplySource = 'TrueCap'; c.supplyDefinition = 'existing'; used = true;
      } else c.chainExistingMismatch = { existing: Math.round(chx.existing), network: chx.network };
    }
    if (used) { /* token figure above */ }
    else if (f && EX && f.existing > 0 && !f.review) {
      const ref = cs ? cs.value : c.circulating_supply;
      c.ownSupply = f.existing; c.ownSupplySource = f.source; c.supplyDiffPct = ref > 0 ? (f.existing / ref - 1) * 100 : null;
      if (!(SUP.useCoinGecko || []).includes(c.id)) { c.circulating_supply = f.existing; c.supplySource = 'TrueCap'; c.supplyDefinition = 'existing'; used = true; }
    }
    else if (f && f.kind === 'existing') { c.ownExisting = f.existing || f.supply; c.ownExistingSource = f.source; c.supplyReview = f.review; }
    // A circulating-type source whose every-coin figure is still under review: TrueCap's circulating figure is shown meanwhile.
    else if (f) { if (EX && f.review) { c.supplyReview = f.review; c.supplyDefinition = 'circulating-pending'; }
      const ref = cs ? cs.value : c.circulating_supply;
      c.ownSupply = f.supply; c.ownSupplySource = f.source;
      c.supplyDiffPct = ref > 0 ? (f.supply / ref - 1) * 100 : null;
      const far = SUP.maxDiffPct != null && c.supplyDiffPct != null && Math.abs(c.supplyDiffPct) > SUP.maxDiffPct;
      if (!(SUP.mode === 'check' || (SUP.useCoinGecko || []).includes(c.id) || far)) { c.circulating_supply = f.supply; c.supplySource = 'TrueCap'; used = true; }
    }
    if (!used && cs) {
      c.circulating_supply = cs.value; c.supplyAgree = cs.agree;
      c.supplySource = cs.disputed ? 'Disputed' : cs.alone ? cs.agree[0] : 'Consensus';
    }
    // The blockchain's total, when it's consistent with the referees: at least the circulating figure
    // (within 2%). A total well below it usually means the listed contract is a bridged copy of a coin
    // that lives on its own chain (e.g. a token on Base standing in for Bittensor), so it's not used,
    // and the self-check report lists it. It never lowers a coin's circulating supply.
    const ch = chainSupply && chainSupply.get(c.id);
    if (ch) {
      if (!(c.circulating_supply > 0) || ch.total >= c.circulating_supply * 0.98) {
        c.chainTotal = ch.total; c.chainNetwork = ch.network;
        if (c.total_supply == null || !within(c.total_supply, ch.total, 1)) c.total_supply = Math.max(ch.total, c.circulating_supply || 0);
      } else c.chainMismatch = { total: ch.total, network: ch.network };
    }
    if (c.current_price > 0 && c.circulating_supply > 0) c.market_cap = c.current_price * c.circulating_supply;
    if (c.total_supply != null && c.total_supply < c.circulating_supply) c.total_supply = c.circulating_supply;
    if (c.current_price > 0) c.fully_diluted_valuation = c.max_supply ? c.current_price * c.max_supply : c.total_supply ? c.current_price * c.total_supply : c.fully_diluted_valuation;
  }
}
function supplyCheck() {
  if (!ownSupply) return null;
  const rows = (snapshot.coins || []).filter((c) => c.ownSupply).map((c) => ({ id: c.id, truecap: Math.round(c.ownSupply), coinGecko: Math.round(c.cgCirculating), vsRefereesPct: c.supplyDiffPct != null ? +c.supplyDiffPct.toFixed(2) : null, used: c.supplySource, source: c.ownSupplySource }));
  const errors = Object.entries(ownSupply.all()).filter(([, f]) => f.error).map(([id, f]) => ({ id, error: f.error }));
  const cs = snapshot.coins || [];
  const referees = { agreePct: BK.agreePct ?? 2, coinMarketCap: cmc ? { matched: cmc.matchedCount(), error: cmc.error() || undefined, creditsToday: cmc.credits().used } : 'turned off',
    disputed: cs.filter((c) => c.supplySource === 'Disputed').map((c) => ({ id: c.id, opinions: c.supplyOpinions, used: Math.round(c.circulating_supply) })),
    blockchainTotalBelowCirculating: cs.filter((c) => c.chainMismatch).map((c) => ({ id: c.id, blockchainTotal: Math.round(c.chainMismatch.total), network: c.chainMismatch.network, circulatingUsed: Math.round(c.circulating_supply), note: 'probably a bridged copy; not used' })) };
  const chain = chainSupply ? { read: Object.values(chainSupply.all()).filter((f) => f.total > 0).length, errors: Object.entries(chainSupply.all()).filter(([, f]) => f.error && !(f.total > 0)).map(([id, f]) => ({ id, network: f.network, error: f.error })) } : 'turned off';
  const sources = cs.reduce((m, c) => { if (!c.isXbt) { const k = c.supplySource || 'CoinGecko'; m[k] = (m[k] || 0) + 1; } return m; }, {});
  return { mode: SUP.mode || 'use', maxDiffPct: SUP.maxDiffPct ?? null, sources, referees, blockchainTotals: chain, coins: rows.length, usingTrueCap: rows.filter((r) => r.used === 'TrueCap').length,
    over2pct: rows.filter((r) => r.vsRefereesPct != null && Math.abs(r.vsRefereesPct) > 2).sort((a, b) => Math.abs(b.vsRefereesPct) - Math.abs(a.vsRefereesPct)), all: rows, errors };
}

// The listed tier: CoinPaprika's top 2,000 beyond the full-tier coins (see lib/listed.js).
const LST = config.listed || {};
const listed = paprika && LST.enabled !== false && !process.argv.includes('--check') ? require('./lib/listed')({
  paprika, fetchImpl: chartsFetch, live, cfg: { ...LST, binance: binanceCharts }, dataDir: MOCK ? path.join(DATA_DIR, 'mock-listed') : DATA_DIR,
  usdt: () => { const t = (snapshot.coins || []).find((c) => c.id === 'tether'); return t ? t.current_price : 1; },
}) : null;
// Decentralized exchanges: each coin's 24h volume from DexPaprika's pool lists (see lib/dex.js).
const DEX = config.dex || {};
const dex = DEX.enabled === false || process.argv.includes('--check') ? null : require('./lib/dex')({
  fetchImpl, cfg: DEX, file: path.join(ROOT, 'token-addresses.json'), key: process.env.DEXPAPRIKA_KEY || '',
});
// DEX volume counts once it's recent enough (a missed run or two is fine; it's a 24-hour total).
function dexVolume() {
  let d = dex && dex.get();
  const maxAge = ((dex && dex.withKey ? DEX.everyMinutes ?? 30 : DEX.keylessEveryMinutes ?? 120) * 3) * 60e3;
  if (d && !(Date.now() - Date.parse(d.at) < maxAge)) d = null;
  // Exchanges built into blockchains (THORChain, Hyperliquid spot, Osmosis), from lib/native-dex.js, added in.
  const n = nativeDex && nativeDex.get();
  if (!n || !(Date.now() - Date.parse(n.at) < 3 * 36e5)) return d;
  if (mergedDex.d === d && mergedDex.n === n) return mergedDex.out;
  const base = d || { at: n.at, coins: {}, pools: {} };
  const coins = { ...base.coins }, pools = { ...base.pools };
  for (const [id, v] of Object.entries(n.coins)) coins[id] = (coins[id] || 0) + v;
  for (const [id, rows] of Object.entries(n.pools)) pools[id] = [...(pools[id] || []), ...rows].sort((a, b) => b.volumeUsd - a.volumeUsd);
  mergedDex = { d, n, out: { ...base, coins, pools, native: n.status } };
  return mergedDex.out;
}
let mergedDex = { d: undefined, n: undefined, out: null };
const nativeDex = DEX.native && DEX.native.enabled === false || process.argv.includes('--check') ? null
  : require('./lib/native-dex')({ fetchImpl, mock: MOCK, cfg: DEX.native || {}, coins: () => (snapshot.coins || []).filter((c) => !c.isXbt).map((c) => ({ id: c.id, price: livePrice(c.id) || c.current_price })) });
// The address book: token-addresses.json, the wrapped chain coins, and CoinPaprika's contract lists
// (fetched slowly, a few coins at a time, for top-250 coins the file doesn't cover).
const contractsTried = new Map();
function dexBook() {
  if (!dex) return;
  const ids = (snapshot.coins || []).filter((c) => !c.isXbt).map((c) => c.id);
  const fromPaprika = {};
  if (listed) for (const id of ids) { const inf = listed.cachedInfo(listed.paprikaIdFor(id)); if (inf && inf.contracts) fromPaprika[id] = inf.contracts; }
  // Since Jan 1, 2027 also: CoinGecko's contract addresses for the top coins, and CoinPaprika's for the
  // listed-tier coins (as "paprika:<id>", the key the listing rules use), from the token check's daily lists.
  const extra = [];
  const bk = tokenCheck && tokenCheck.books();
  if (bk) {
    const NET = { ethereum: 'ethereum', 'binance-smart-chain': 'bsc', base: 'base', 'arbitrum-one': 'arbitrum', 'polygon-pos': 'polygon', avalanche: 'avalanche', 'optimistic-ethereum': 'optimism', tron: 'tron', sui: 'sui', solana: 'solana', 'the-open-network': 'ton', aptos: 'aptos', linea: 'linea', mantle: 'mantle', sonic: 'sonic', unichain: 'unichain', zksync: 'zksync' };
    if (bk.cg) for (const id of ids) for (const [ch, a] of Object.entries(bk.cg[id] || {})) if (a && NET[ch]) extra.push([id, NET[ch], a]);
    for (const c of snapshot.listed || []) if (!c.tokenized && c.pid) for (const [ch, a] of Object.entries(bk.paprika[c.pid] || {})) if (a && NET[ch]) extra.push(['paprika:' + c.pid, NET[ch], ch === 'sui' ? a.replace(/::([a-z0-9_]+)$/, (m, n) => '::' + n.toUpperCase()) : a]); // CoinPaprika writes Sui coin names in lower case
  }
  dex.buildBook(ids, fromPaprika, extra);
}
// Coins TrueCap barely sees (too few venues, or its own count far below the other sites'): their
// contracts get looked up directly on DexPaprika every few hours (lib/dex.js runTargets).
function dexTargets() {
  const out = [];
  for (const c of [...(snapshot.coins || []), ...(snapshot.listed || [])]) {
    if (c.isXbt || c.tokenized) continue;
    const r = c.ruleCheck; if (!r) continue;
    const ref = r.refVolume || 0;
    if (r.venueWarning || (ref >= (RULES.minVolumeUsd ?? 1e5) && r.volume < ref * 0.3)) out.push({ key: ruleKey(c), ref });
  }
  return out.sort((a, b) => b.ref - a.ref).map((x) => x.key);
}
async function fillContracts() {
  if (!dex || !listed) return;
  let n = 0;
  for (const c of snapshot.coins || []) {
    if (c.isXbt || n >= (DEX.contractLookupsPerRun ?? 4)) break;
    const pid = listed.paprikaIdFor(c.id);
    if (!pid || dex.has(c.id) || Date.now() - (contractsTried.get(c.id) || 0) < 14 * 864e5) continue;
    const inf = listed.cachedInfo(pid);
    if (inf && inf.contracts) continue;
    contractsTried.set(c.id, Date.now()); n++;
    await listed.infoFor(pid, { needContracts: true }).catch(() => null);
  }
  if (n) dexBook();
}

// The exchange check: order-book depth next to reported volume on each exchange (lib/depth.js). A report only.
const XC = config.exchangeCheck || {};
const exchangeList = () => VOL.exchanges || [];
exchangeList.names = Object.fromEntries(Object.entries(require('./lib/tickers').EXCHANGES).map(([k, e]) => [k, e.name]));
const depth = XC.enabled === false || process.argv.includes('--check') || !volume ? null : require('./lib/depth')({
  fetchImpl, relay: RELAY, cfg: XC, file: path.join(DATA_DIR, MOCK ? 'exchange-check-mock.json' : 'exchange-check.json'), volume, exchanges: exchangeList,
});
// A daily record of each coin's volume on each exchange and on DEXs (lib/volume-days.js), for the listing rules.
const volumeDays = !volume || process.argv.includes('--check') ? null : require('./lib/volume-days')({
  dir: path.join(DATA_DIR, MOCK ? 'volume-days-mock' : 'volume-days'), volume, dexVolume: () => dexVolume(),
});

// The volume shown: TrueCap's own once volume.mode is "total" or "all" (and enough exchanges answered).
function ownVolume() {
  const v = volume && volume.get();
  if (!v || !['total', 'all'].includes(VOL.mode)) return null;
  if (Date.now() - Date.parse(v.at) > 15 * 60e3 || v.exchangesOk < (VOL.minExchanges || 10)) return null;
  return v;
}

// CoinGecko has two kinds of key: free "Demo" keys (api.coingecko.com) and paid
// keys (pro-api.coingecko.com). At startup we try the key on the paid address;
// if CoinGecko accepts it there we use that, otherwise the free address.
let cgKeyType = null; // 'paid' | 'demo' | null (no key)
async function detectCoinGeckoPlan() {
  const key = config.coingecko.apiKey;
  if (!key || MOCK) return;
  try {
    const r = await fetchImpl(`${config.coingecko.proBase}/ping`, { headers: { 'x-cg-pro-api-key': key } });
    if (r.ok) { cgKeyType = 'paid'; config.coingecko.base = config.coingecko.proBase; }
    else cgKeyType = 'demo';
  } catch (e) {
    cgKeyType = 'demo';
    console.log('Could not check the CoinGecko key type (' + e.message + '); using the free Demo address.');
  }
  console.log(`CoinGecko key: ${cgKeyType === 'paid' ? 'paid plan (pro-api.coingecko.com)' : 'Demo (api.coingecko.com)'}`);
}

async function getJson(url) {
  const headers = { accept: 'application/json' };
  if (config.coingecko.apiKey && url.startsWith(config.coingecko.base)) {
    headers[cgKeyType === 'paid' ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key'] = config.coingecko.apiKey;
  }
  const res = await fetchImpl(url, { headers });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.json();
}

// ---------- history ----------
let history = [];
try { history = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8')); } catch { history = []; }
if (MOCK && !history.length) { // demo: 8 days of synthetic hourly XBT prices
  let p = 268, seed = 3;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let h = 8 * 24; h > 0; h--) { p *= 1 + (rnd() - 0.47) * 0.03; history.push({ t: Date.now() - h * 36e5, price: p, cap: p * 20.1e6 }); }
  const k = 305.4 / p; history.forEach((x) => { x.price *= k; x.cap *= k; });
}

function recordHistory(point) {
  history.push(point);
  pruneAndSave();
}

// Price log: every refresh adds a point. Points from the last 8 days are kept
// as-is; older ones are merged into hourly open/high/low/close buckets, kept
// for about 400 days. The XBT chart is built from this log.
function pruneAndSave() {
  history.sort((a, b) => a.t - b.t);
  const now = Date.now();
  const rawCutoff = now - 8 * 864e5, keepCutoff = now - 400 * 864e5;
  const buckets = new Map(), recent = [];
  for (const p of history) {
    if (p.t < keepCutoff || !(p.price > 0)) continue;
    if (p.t >= rawCutoff) { recent.push(p); continue; }
    const hr = Math.floor(p.t / 36e5) * 36e5;
    const b = buckets.get(hr);
    const o = p.o ?? p.price, h = p.h ?? p.price, l = p.l ?? p.price;
    if (!b) buckets.set(hr, { t: hr, o, h, l, price: p.price, cap: p.cap, b: 1 });
    else { b.h = Math.max(b.h, h); b.l = Math.min(b.l, l); b.price = p.price; if (p.cap) b.cap = p.cap; }
  }
  history = [...buckets.values(), ...recent];
  fs.mkdirSync(path.dirname(HISTORY_FILE), { recursive: true });
  fs.writeFileSync(HISTORY_FILE, JSON.stringify(history));
}

// NeoxEX was breached on Nov 29, 2026 and its prices became distorted: drop any
// Neoxa-sourced backfill points from then on (config.xbt.history.dropNeoxaAfter).
(function dropDistortedBackfill() {
  const after = Date.parse((config.xbt.history && config.xbt.history.dropNeoxaAfter) || '');
  if (!after) return;
  const n = history.length;
  history = history.filter((p) => !(p.src === 'neoxa' && p.t >= after));
  if (history.length !== n) console.log(`Removed ${n - history.length} distorted NeoxEX price points from the history.`);
})();

// Fill gaps in our own price history with Neoxa's candle (chart) data, so 1h/7d
// changes and the chart work right away and after the program was closed.
let lastSupply = null;
async function backfillHistory() {
  const h = config.xbt.history;
  if (!h || !h.sources || !h.sources.length || MOCK) return;
  const now = Date.now();
  for (const src of h.sources) {
    if (src.localOnly && process.env.RENDER) continue; // don't copy the live site from itself
    let added = 0;
    try {
      const j = await getJson(src.url);
      // Two formats: candle lists ({time, close}) or xbt.live-style series ({points: [[ms, price], ...]}).
      // Formats: xbt.live series ({points: [[ms, price]]}), TrueCap's own /api/xbt/history ([{t, price}]),
      // or candle lists ({time, close}).
      const list = Array.isArray(j) ? j : (j.candles || []);
      const pts = (j.points || []).map(([t, price]) => ({ t: Number(t), price: Number(price) }))
        .concat(list.map((k) => (k.t != null
          ? { t: Number(k.t), price: Number(k.price) }
          : { t: (Number(k.time) + (src.intervalSeconds || 0)) * 1000, price: Number(k.close) })));
      const until = Date.parse(src.until || '') || Infinity; // only trust data before this time
      const tol = ((src.intervalSeconds || 600) * 1000) / 2;
      for (const pt of pts) {
        const t = Math.min(now, pt.t);
        if (!(pt.price > 0) || t >= until || now - t > 400 * 864e5) continue;
        if (history.some((p) => Math.abs(p.t - t) < tol)) continue;
        history.push({ t, price: pt.price, cap: lastSupply ? pt.price * lastSupply : undefined, src: src.tag || 'backfill' });
        added++;
      }
      if (added) console.log(`Filled in ${added} past XBT prices from ${src.name || src.url}.`);
    } catch (e) {
      console.log('history backfill failed for ' + (src.name || src.url) + ': ' + e.message);
    }
  }
  pruneAndSave();
}

function priceAgo(ms) {
  // Price closest to `ms` ago, from either side. Exchanges skip periods with no
  // trades, so allow a small gap (15 min, or 10% of the window if larger).
  const target = Date.now() - ms;
  const tol = Math.max(ms * 0.1, 15 * 60e3);
  let best = null;
  for (const p of history) {
    if (!best || Math.abs(p.t - target) < Math.abs(best.t - target)) best = p;
  }
  return best && Math.abs(best.t - target) <= tol ? best.price : null;
}

// ---------- refresh ----------
let snapshot = { status: 'starting', updatedAt: null, mock: MOCK };
let cgVolume = null; // CoinGecko's total 24h volume (each trade counted once), until TrueCap has its own

// Market-wide totals, at TrueCap's own prices: total market cap = every coin on TrueCap added up
// (XBT included), dominance and the 24h change from that. Total volume: CoinGecko's figure plus XBT's markets.
function globalTotals(coins, xbtCoin) {
  const cap = (c) => (c && c.market_cap > 0 ? c.market_cap : 0);
  const totalCap = coins.reduce((s, c) => s + cap(c), 0);
  let before = 0, now = 0; // the same coins' market cap 24 hours ago, from each coin's 24h change
  for (const c of coins) {
    const p = c.price_change_percentage_24h_in_currency;
    if (cap(c) && p != null && isFinite(p) && p > -100) { now += cap(c); before += cap(c) / (1 + p / 100); }
  }
  const btc = coins.find((c) => c.id === 'bitcoin'), eth = coins.find((c) => c.id === 'ethereum');
  const xbt = xbtCoin || coins.find((c) => c.isXbt);
  return {
    totalMarketCap: totalCap,
    ...volumeTotals(xbt),
    btcDominance: btc && totalCap ? (cap(btc) / totalCap) * 100 : null,
    btcLabel: btc ? btc.symbol.toUpperCase() : 'BTC',
    ethDominance: eth && totalCap ? (cap(eth) / totalCap) * 100 : null,
    xbtDominance: xbt && totalCap ? (cap(xbt) / totalCap) * 100 : null,
    coinCount: coins.length,
    change24h: before ? (now / before - 1) * 100 : null,
  };
}
function volumeTotals(xbt) {
  const xv = (xbt && xbt.total_volume) || 0, own = ownVolume();
  if (own) {
    // DEX part: TrueCap's own filtered pool count (lib/dex.js totalUsd: each real pool of a known coin once) rather than
    // DefiLlama's total, which includes wash-traded memecoin pools (Jan 2, 2027). DefiLlama's stays as the fallback.
    const dv = dexVolume(), ownDex = dv && dv.totalUsd > 0 ? dv.totalUsd : null;
    const dexPart = ownDex != null && VOL.dexTotalFrom !== 'defillama' ? ownDex : own.dex;
    return { totalVolume: own.cex + dexPart + xv, volumeSource: 'TrueCap', volumeExchanges: own.exchangesOk, volumeDex: own.dexOk || ownDex != null, dexSource: dexPart === ownDex ? 'TrueCap (DexPaprika pools)' : 'DefiLlama',
      volumeBreakdown: { exchanges: own.exchanges.filter((e) => e.ok).map((e) => ({ name: e.name, volume: Math.round(e.volume) })), dex: Math.round(dexPart), dexDefiLlama: Math.round(own.dex || 0), xbt: Math.round(xv) } };
  }
  return { totalVolume: cgVolume ? cgVolume.total + xv : null, volumeSource: 'CoinGecko' };
}
let xbtBase = null; // the exchange rows from the last refresh, re-priced as live trades come in

// Live XBT price: the same volume-weighted blend as a full refresh, with NonKYC's
// rows swapped for its latest streamed trades and BTC/SPM quotes priced live.
function computeLiveXbt() {
  if (!live || !xbtBase || !LIVE.nonkyc) return;
  const q = { ...xbtBase.quoteUsd };
  for (const [sym, src] of Object.entries(config.xbt.quotePricing)) { const lp = livePrice(src); if (lp) q[sym] = lp; }
  const rows = xbtBase.rows.map((r) => {
    if (r.exchange !== LIVE.nonkyc.exchange || r.pausedNote) return r;
    const k = live.nonkyc[`${r.base}/${r.quote}`];
    if (!k || Date.now() - k.t > LIVE_STALE) return r;
    return { ...r, last: k.last, baseVolume: k.volume > 0 ? k.volume : r.baseVolume, changePct: Number.isFinite(k.changePct) ? k.changePct : r.changePct };
  });
  const agg = aggregate(rows, q, xbtBase.outlierPct);
  const old = live.prices[config.xbt.id];
  if (agg.price > 0 && (!old || Math.abs(agg.price / old.price - 1) > 1e-9 || Date.now() - old.t > 60e3)) {
    live.prices[config.xbt.id] = { price: agg.price, t: Date.now(), src: 'exchanges' };
    queueLive(config.xbt.id);
  }
}

// A coin with a live price: move its price, market cap and % changes to match.
function withLive(c) {
  const p = c && livePrice(c.id);
  if (!p || !(c.current_price > 0)) return c;
  const k = p / c.current_price;
  const adj = (v) => (v == null || !isFinite(v) ? v : ((1 + v / 100) * k - 1) * 100);
  return {
    ...c, current_price: p, live: live.prices[c.id].src,
    market_cap: c.market_cap != null ? c.market_cap * k : c.market_cap,
    fully_diluted_valuation: c.fully_diluted_valuation != null ? c.fully_diluted_valuation * k : c.fully_diluted_valuation,
    price_change_percentage_1h_in_currency: adj(c.price_change_percentage_1h_in_currency),
    price_change_percentage_24h_in_currency: adj(c.price_change_percentage_24h_in_currency),
    price_change_percentage_7d_in_currency: adj(c.price_change_percentage_7d_in_currency),
  };
}
function liveSnapshot() {
  const { listed: L = [], ...snap } = snapshot;
  if (snapshot.status !== 'ok') return snap;
  // Listed-tier coins come separately (/api/listed); the few ranked among the top 250 come with the snapshot.
  const extra = { listedCount: L.filter((c) => !c.tokenized && !c.unlisted).length, listedTop: L.filter((c) => !c.tokenized && !c.unlisted && c.rank != null && c.rank <= (config.topCoins || 250)).map(listedFull),
    tokenized: L.filter((c) => c.tokenized).map(listedFull) };
  extra.fx = fx ? fx.get().rates : undefined; extra.trend = trending();
  if (!live) return { ...snap, ...extra };
  const coins = snap.coins.map(withLive);
  const xbtCoin = coins.find((c) => c.isXbt) || snap.xbt.coin;
  return { ...snap, ...extra, coins, global: globalTotals([...coins, ...L].filter((c) => !c.tokenized && !c.unlisted), xbtCoin), xbt: { ...snap.xbt, coin: xbtCoin } };
}
// A listed coin as the pages use it (without the server-side extras).
const sig = (v, n = 7) => (v == null || !isFinite(v) ? null : Number(Number(v).toPrecision(n)));
// A listed-tier coin's volume: TrueCap's own count (exchanges that pass the checks plus real DEX pools) when it has
// one; CoinPaprika's otherwise, labeled as such (Jan 2, 2027: before, CoinPaprika's was always shown).
function listedVolume(c) {
  const v = volume && volume.get(), key = 'paprika:' + c.pid;
  const ex = Object.values((v && v.coinExchanges && v.coinExchanges[key]) || {}).reduce((a, b) => a + b, 0);
  const dv = dexVolume(), d = (dv && dv.coins && dv.coins[key]) || 0;
  return ex + d > 0 ? { v: ex + d, src: 'TrueCap' } : { v: c.total_volume, src: c.volumeSource || 'CoinPaprika' };
}
function listedRow(c) {
  const lv = listedVolume(c);
  return { id: c.id, pid: c.pid, tier: 'listed', volumeSource: lv.src, name: c.name, symbol: c.symbol, image: c.image, rank: c.rank,
    current_price: sig(c.current_price), market_cap: Math.round(c.market_cap), total_volume: lv.v != null ? Math.round(lv.v) : null,
    circulating_supply: sig(c.circulating_supply), total_supply: sig(c.total_supply), max_supply: sig(c.max_supply), fully_diluted_valuation: c.fully_diluted_valuation != null ? Math.round(c.fully_diluted_valuation) : null,
    price_change_percentage_1h_in_currency: sig(c.price_change_percentage_1h_in_currency, 4), price_change_percentage_24h_in_currency: sig(c.price_change_percentage_24h_in_currency, 4),
    price_change_percentage_7d_in_currency: sig(c.price_change_percentage_7d_in_currency, 4), priceSource: c.priceSource, tokenized: c.tokenized || undefined, tRank: c.tRank, unlisted: c.unlisted || undefined, unlistedReasons: c.unlistedReasons, venueWarning: c.venueWarning,
    supplySource: c.supplySource, supplyDefinition: c.supplyDefinition, ownSupplySource: c.ownSupplySource };
}
function listedFull(c) { const s = listed && listed.spark(c.id); return { ...listedRow(c), sparkline_in_7d: s ? { price: s.map((v) => sig(v, 6)) } : null }; }

// ---------- pushing live prices to visitors (Server-Sent Events at /api/live) ----------
// Each open page keeps one connection and says which coins it shows (?ids=a,b,c).
// New prices go out at most once a second:  event "p" {t, p: {id: price}}.
// Where each price comes from goes out when it changes: event "s" {id: "Kraken"}.
const sseClients = new Set(); // { res, ids: Set | null }
const pendingLive = new Set();
const sentSrc = {};
function queueLive(id) { pendingLive.add(id); }
const round = (v) => Number(v.toPrecision(8));
function liveMaps(ids) {
  const p = {}, src = {};
  for (const id of ids) { const v = livePrice(id); if (v) { p[id] = round(v); src[id] = live.prices[id].src; } }
  return { p, src };
}
function writeTo(client, event, data) {
  if (client.ids) { const f = {}; for (const k of Object.keys(data)) if (client.ids.has(k)) f[k] = data[k]; data = f; }
  if (Object.keys(data).length) client.res.write(`event: ${event}\ndata: ${JSON.stringify(event === 'p' ? { t: Date.now(), p: data } : data)}\n\n`);
}
function broadcast(event, data) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const c of sseClients) c.res.write(msg);
}
if (live) {
  live.on('price', (id) => {
    const p = livePrice(id);
    if (p) coinHistory.record(id, p);
    queueLive(id);
    if (id === 'bitcoin') computeLiveXbt();
  });
  live.on('nonkyc', computeLiveXbt);
  setInterval(() => {
    if (!pendingLive.size) return;
    const { p, src } = liveMaps(pendingLive); pendingLive.clear();
    const changed = {};
    for (const [id, s] of Object.entries(src)) if (sentSrc[id] !== s) changed[id] = sentSrc[id] = s;
    for (const c of sseClients) { writeTo(c, 's', changed); writeTo(c, 'p', p); }
  }, LIVE.throttleMs || 1000);
  setInterval(() => { for (const c of sseClients) c.res.write(': keep-alive\n\n'); }, 20e3);
}
function serveLive(req, res, params) {
  if (!live) return send(res, 404, { error: 'Live prices are turned off.' });
  if (sseClients.size >= (LIVE.maxClients || 5000)) return send(res, 503, { error: 'Too many live connections right now.' });
  const list = (params.get('ids') || '').split(',').filter(Boolean).slice(0, 300);
  const client = { res, ids: list.length ? new Set(list) : null };
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' });
  res.write('retry: 5000\n\n');
  const { p, src } = liveMaps(client.ids ? [...client.ids] : Object.keys(live.prices));
  writeTo(client, 's', src); writeTo(client, 'p', p);
  sseClients.add(client);
  req.on('close', () => sseClients.delete(client));
}

async function buildXbt(quoteUsd) {
  const x = config.xbt;
  const symbols = [x.symbol, ...(x.aliases || [])];
  const results = await Promise.allSettled(x.markets.map((m) => fetchMarket(m, fetchImpl, symbols)));
  const rows = [];
  const sourceStatus = [];
  results.forEach((r, i) => {
    const m = x.markets[i];
    if (r.status === 'fulfilled') {
      rows.push(...r.value.map((row) => (m.paused ? { ...row, pausedNote: m.pausedNote || 'Paused' } : row)));
      sourceStatus.push({ exchange: m.exchange, ok: true, pairs: r.value.length, paused: !!m.paused, note: m.paused ? m.pausedNote : undefined });
    }
    else sourceStatus.push({ exchange: m.exchange, ok: false, error: String(r.reason && r.reason.message || r.reason) });
  });

  const agg = aggregate(rows, quoteUsd, x.outlierPct);
  xbtBase = { rows, quoteUsd, outlierPct: x.outlierPct };
  const supply = await resolveSupply(x, fetchImpl);
  lastSupply = supply.supply;
  const capSupply = x.marketCapSupply === 'max' ? x.maxSupply : supply.supply;
  const price = agg.price;

  const p1h = priceAgo(36e5), p24 = priceAgo(864e5), p7d = priceAgo(7 * 864e5);
  const pct = (old) => (old && price ? (price / old - 1) * 100 : null);

  const now = Date.now();
  const spark = history.filter((p) => p.t >= now - 7 * 864e5).map((p) => p.price);

  return {
    coin: {
      id: x.id, symbol: x.symbol.toLowerCase(), name: x.name, image: x.logoUrl ? '/xbt-logo.png' : null, isXbt: true,
      current_price: price,
      market_cap: price != null ? price * capSupply : null,
      fully_diluted_valuation: price != null ? price * x.maxSupply : null,
      total_volume: agg.volume,
      circulating_supply: supply.supply,
      total_supply: supply.supply,
      max_supply: x.maxSupply,
      price_change_percentage_1h_in_currency: pct(p1h),
      price_change_percentage_24h_in_currency: pct(p24) ?? agg.change24hFromExchanges,
      price_change_percentage_7d_in_currency: pct(p7d),
      sparkline_in_7d: { price: spark },
      // The same "N of 3 checked" line every coin gets (Jan 2, 2027). XBT's price and volume come from TrueCap's own
      // reads of the exchanges that trade it; its supply from the block height and the issuance schedule.
      priceSource: 'Exchange lists', volumeSource: 'TrueCap',
      supplySource: supply.method === 'estimate' ? 'Estimate' : 'TrueCap', supplyDefinition: 'existing',
      ownSupplySource: supply.explorer ? `block height from ${supply.explorer} and the issuance schedule` : supply.method && supply.method.startsWith('node') ? 'TrueCap\'s XBT node' : 'no block explorer answered, so it is worked out from the last checked block',
    },
    detail: {
      supply: { ...supply, maxSupply: x.maxSupply, marketCapSupply: x.marketCapSupply,
        pctMined: (supply.supply / x.maxSupply) * 100, forkHeight: x.forkHeight,
        blake2bActivationHeight: x.blake2bActivationHeight },
      markets: agg.markets,
      sources: sourceStatus,
      quoteUsd,
      outlierPct: x.outlierPct,
    },
  };
}

// ---------- TrueCap's own numbers ----------
// Each coin's price comes from the live exchange streams where there is one. Its 1h/24h/7d
// changes, 7-day sparkline and 24h high/low come from TrueCap's own price history once it
// covers that period. CoinGecko's figures are the fallback, and (while checkAgainstCoinGecko
// is on) a safety check: if TrueCap's own figure is far off CoinGecko's, CoinGecko's is shown
// and the difference is listed in the private self-check report (/api/selfcheck).
const HOUR_MS = 36e5, DAY_MS = 864e5;
let selfcheck = null;
const CHANGES = [['1h', 'price_change_percentage_1h_in_currency', HOUR_MS], ['24h', 'price_change_percentage_24h_in_currency', DAY_MS], ['7d', 'price_change_percentage_7d_in_currency', 7 * DAY_MS]];
// Live prices from every tracked exchange: after each volume count, hand lib/live.js each coin's price on
// every exchange's full price list (one volume-weighted price per exchange, across its pairs). Exchanges
// whose reported volume is far out of line with their order books (the exchange check, lib/depth.js:
// reporting more than live.suspectTurnover times the typical exchange's trading per dollar of orders) are
// left out of prices, and so is any exchange in live.listExclude.
function feedListPrices() {
  if (!live || !live.setLists || LIVE.useLists === false) return;
  const v = volume && volume.get();
  if (!v || !v.markets) return;
  const suspect = new Set();
  // Exchanges left out of the volume count (by hand or by the reserves check) are left out of prices too.
  try { for (const k of Object.keys(volumeSkips())) suspect.add(exchangeList.names[k] || k); } catch { /* not ready */ }
  const minUsd = LIVE.listMinVolumeUsd ?? 10000;
  const map = {};
  for (const [id, rows] of Object.entries(v.markets)) {
    const by = {};
    for (const m of rows) {
      if (suspect.has(m.exchange) || !(m.priceUsd > 0) || !(m.volumeUsd > 0)) continue;
      const e = by[m.exchange] || (by[m.exchange] = { sum: 0, usd: 0 });
      e.sum += m.priceUsd * m.volumeUsd; e.usd += m.volumeUsd;
    }
    const list = Object.entries(by).filter(([, e]) => e.usd >= minUsd).map(([exchange, e]) => ({ exchange, price: e.sum / e.usd, volume: e.usd }));
    if (list.length) map[id] = list;
  }
  live.setLists(map, v.at ? Date.parse(v.at) : Date.now());
  liveListInfo = { at: v.at, coins: Object.keys(map).length, leftOut: [...suspect] };
}
let liveListInfo = null;

// A price for a coin no live stream covers: TrueCap's volume-weighted average across the exchanges' price
// lists (lib/volume.js, every 2 minutes), then CoinPaprika's (every 10 minutes). Each must be close to
// CoinGecko's price (a different token with the same ticker could otherwise slip in); otherwise CoinGecko's stays.
// Since Jan 2, 2027 TrueCap's own exchange price wins when it's solid (at least minListVolumeUsd of trading on
// at least 2 exchanges that pass the reserves check): CoinGecko's price then only decides whether the markets were
// matched to the right coin (within identityPct, default 50%, the same test the volume count uses) and a
// difference over maxListPriceDiffPct is listed on the stats page (priceFlags) instead of replacing TrueCap's price.
let priceFlags = [], volumeFlags = [];
function backupPrice(c) {
  if (!(c.current_price > 0) || BK.enabled === false) return null;
  const v = volume && volume.get();
  const lp = v && v.prices && v.prices[c.id];
  if (lp && lp.volume >= (BK.minListVolumeUsd || 5000)) {
    if (within(lp.price, c.current_price, BK.maxListPriceDiffPct ?? 5)) return { price: lp.price, src: 'Exchange lists' };
    if ((lp.exchanges || 1) >= 2 && within(lp.price, c.current_price, BK.identityPct ?? 50)) {
      priceFlags.push({ id: c.id, truecap: lp.price, coinGecko: c.current_price, diffPct: +((lp.price / c.current_price - 1) * 100).toFixed(1), exchanges: lp.exchanges });
      return { price: lp.price, src: 'Exchange lists' };
    }
  }
  const t = paprikaOf(c);
  if (t && within(t.price, c.current_price, BK.maxPriceDiffPct ?? 10)) return { price: t.price, src: 'CoinPaprika' };
  const k = cmcOf(c);
  if (k && within(k.price, c.current_price, BK.maxPriceDiffPct ?? 10)) return { price: k.price, src: 'CoinMarketCap' };
  return null;
}
function applyOwn(coins) {
  const now = Date.now();
  const sc = { at: new Date(now).toISOString(), coins: coins.length, livePrice: 0, own: { '1h': 0, '24h': 0, '7d': 0, sparkline: 0 }, coinGecko: { '1h': 0, '24h': 0, '7d': 0, sparkline: 0 }, mismatches: [], diffs: { '1h': [], '24h': [], '7d': [] } };
  const check = IND.checkAgainstCoinGecko !== false;
  priceFlags = [];
  for (const c of coins) {
    let lp = livePrice(c.id), lsrc = lp ? live.prices[c.id].src : null;
    if (!lp) { const bp = backupPrice(c); if (bp) { lp = bp.price; lsrc = bp.src; } }
    if (lp && c.current_price > 0) {
      const k = lp / c.current_price;
      const adj = (v) => (v == null || !isFinite(v) ? v : ((1 + v / 100) * k - 1) * 100);
      c.current_price = lp;
      if (c.market_cap != null) c.market_cap *= k;
      if (c.fully_diluted_valuation != null) c.fully_diluted_valuation *= k;
      for (const [, key] of CHANGES) c[key] = adj(c[key]); // CoinGecko's changes, moved to the same price
      c.priceSource = lsrc; if (livePrice(c.id)) sc.livePrice++; else sc.backupPrice = (sc.backupPrice || 0) + 1;
    } else c.priceSource = 'CoinGecko';
    if (!(c.current_price > 0)) continue;
    coinHistory.record(c.id, c.current_price, now);
    for (const [name, key, ms] of CHANGES) {
      const own = coinHistory.change(c.id, c.current_price, ms, now), ref = c[key];
      if (own == null) { sc.coinGecko[name]++; continue; }
      // A big difference from CoinGecko is listed in the self-check (stats page); TrueCap's own figure is still shown
      // (since Jan 2, 2027; before, CoinGecko's replaced it) unless indicators.outsideWins is true.
      if (check && ref != null && isFinite(ref) && Math.abs(own - ref) > Math.max(3, Math.abs(ref) * 0.5)) {
        sc.mismatches.push({ id: c.id, change: name, own: +own.toFixed(2), coinGecko: +ref.toFixed(2) });
        if (IND.outsideWins) { sc.coinGecko[name]++; continue; }
      }
      if (ref != null && isFinite(ref)) sc.diffs[name].push(Math.abs(own - ref));
      c[key] = own; if (name === '24h') c.price_change_percentage_24h = own;
      sc.own[name]++;
    }
    const sp = coinHistory.sparkline(c.id, 168, now);
    if (sp) { sp[sp.length - 1] = c.current_price; c.sparkline_in_7d = { price: sp }; sc.own.sparkline++; } else sc.coinGecko.sparkline++;
    const r = coinHistory.range(c.id, DAY_MS, now);
    if (r) { c.high_24h = Math.max(r.high, c.current_price); c.low_24h = Math.min(r.low, c.current_price); }
  }
  const median = (a) => { if (!a.length) return null; const b = [...a].sort((x, y) => x - y); return +b[Math.floor(b.length / 2)].toFixed(3); };
  sc.typicalDifference = Object.fromEntries(Object.entries(sc.diffs).map(([k, v]) => [k, median(v)]));
  delete sc.diffs;
  sc.mismatches = sc.mismatches.slice(0, 40);
  sc.priceFlags = priceFlags.slice(0, 40);
  selfcheck = sc;
}

// Self-check: TrueCap's own volume next to CoinGecko's.
function volumeCheck() {
  const v = volume && volume.get();
  if (!v) return { mode: VOL.mode || 'check', note: volume ? 'first count not finished yet' : 'turned off' };
  const ratios = [];
  const top = (snapshot.coins || []).filter((c) => !c.isXbt).slice(0, 30).map((c) => {
    const cg = c.cgVolume || c.total_volume, own = v.coins[c.id] || 0;
    if (cg > 0 && own > 0) ratios.push(own / cg);
    return { id: c.id, truecap: Math.round(own), coinGecko: Math.round(cg), ratio: cg > 0 ? +(own / cg).toFixed(2) : null };
  });
  ratios.sort((a, b) => a - b);
  return {
    mode: VOL.mode || 'check', shownOnSite: ownVolume() ? 'TrueCap' : 'CoinGecko', at: v.at,
    total: Math.round(v.total), exchanges: Math.round(v.cex), dex: Math.round(v.dex), dexError: v.dexError || undefined,
    coinGeckoTotal: cgVolume ? Math.round(cgVolume.total) : null, vsCoinGecko: cgVolume ? +(v.total / cgVolume.total).toFixed(3) : null,
    exchangesAnswering: `${v.exchangesOk} of ${v.exchangesTracked}`,
    byExchange: v.exchanges.map((e) => (e.ok ? { name: e.name, volume: Math.round(e.volume), pairs: e.pairs, leftOut: Math.round(e.leftOut || 0), via: e.via, warning: e.warning } : { name: e.name, error: e.error })),
    typicalCoinVsCoinGecko: ratios.length ? +ratios[Math.floor(ratios.length / 2)].toFixed(2) : null, top30: top,
    dex: dex ? (() => { const d = dex.get(); return d ? { at: d.at, withKey: d.withKey, poolsUsed: d.poolsUsed, leftOutAsFake: d.skippedFake, unmatchedPools: d.unmatched, unmatchedVolume: Math.round(d.unmatchedUsd), calls: d.calls, addressBook: d.addressBook, targeted: d.targeted,
      byNetwork: Object.fromEntries(Object.entries(d.byNetwork).map(([k, n]) => [k, { pools: n.pools, volume: Math.round(n.volume), error: n.error }])),
      topCoins: Object.entries(d.coins).sort((a, b) => b[1] - a[1]).slice(0, 25).map(([id, v]) => ({ id, dexVolume: Math.round(v) })) } : { error: dex.error() || 'first read not finished yet' }; })() : 'turned off',
    eachCoinShown: (snapshot.coins || []).reduce((m, c) => { if (!c.isXbt) m[c.volumeSource] = (m[c.volumeSource] || 0) + 1; return m; }, {}),
    eachCoinRule: `TrueCap's count (exchanges + DEX pools) when it's ${VOL.coinMinShare ?? 0.25}x to ${VOL.coinMaxShare ?? 3}x the referees' figure (the middle of CoinGecko's, CoinPaprika's and CoinMarketCap's); otherwise the referees' figure`,
    tooHigh: (snapshot.coins || []).filter((c) => c.ownVolume && c.volumeSource !== 'TrueCap' && c.ownVolume > c.total_volume * (VOL.coinMaxShare ?? 3)).map((c) => ({ id: c.id, truecap: Math.round(c.ownVolume), shown: Math.round(c.total_volume), shownFrom: c.volumeSource })).slice(0, 30),
    onlyKnownCoins: v.onlyKnownCoins, knownCoins: v.knownCoins, leftOutUnknownTokens: { pairs: v.unknownPairs, volume: Math.round(v.unknownUsd) },
    skippedPairs: v.skippedPairs, unpricedPairs: v.unpricedPairs, quoteRates: v.quoteRates,
  };
}

// Fill gaps in the price history from exchange candles: shortly after starting, then every 6 hours.
let backfilling = false;
async function runBackfill() {
  if (backfilling || !live || snapshot.status !== 'ok') return;
  backfilling = true;
  try {
    const tether = snapshot.coins.find((c) => c.id === 'tether');
    const prefer = (id) => {
      let best = null;
      for (const [s, q] of Object.entries(live.quotes[id] || {})) if (!best || q.vol > best.vol) best = { s: s.toLowerCase(), vol: q.vol };
      return best && best.s;
    };
    await backfill({ ids: snapshot.coins.filter((c) => !c.isXbt).map((c) => c.id), history: coinHistory, marketsFor: live.marketsFor, prefer, fetchImpl, usdt: tether ? tether.current_price : 1 });
  } catch (e) { console.error('Price history backfill failed:', e.message); }
  backfilling = false;
}

async function refresh() {
  const cg = config.coingecko.base;
  const vs = config.vsCurrency;
  const pages = Math.ceil(config.topCoins / 250);
  const marketReqs = [];
  for (let p = 1; p <= pages; p++) {
    marketReqs.push(getJson(`${cg}/coins/markets?vs_currency=${vs}&order=market_cap_desc&per_page=${Math.min(250, config.topCoins)}&page=${p}&sparkline=true&price_change_percentage=1h,24h,7d`));
  }
  const [marketsPages, global] = await Promise.all([
    Promise.all(marketReqs),
    // CoinGecko's total volume (each trade counted once) changes slowly: refresh every 10 min to save API credits.
    cached('cg:global', 10 * 60e3, () => getJson(`${cg}/global`)).catch(() => null),
  ]);
  let coins = marketsPages.flat().filter((c) => c.id !== config.xbt.id);
  // Display-name changes from config.json, e.g. Bitcoin -> Bitcoin SHA-256
  const renames = config.nameOverrides || {};
  const resym = config.symbolOverrides || {};
  coins.forEach((c) => {
    if (renames[c.id]) c.name = renames[c.id];
    if (resym[c.id]) { c.origSymbol = c.symbol; c.symbol = resym[c.id]; }
    // Logos are served from TrueCap (see getCoinLogo); CoinGecko's link is kept for downloading.
    if (c.image && config.ownLogos !== false) { c.imageSrc = c.image; c.image = '/logo/' + c.id; }
  });

  // Tell the live streams which coins to follow (matched by ticker, checked against CoinGecko's price).
  if (live) live.setCoins(coins.map((c) => ({ id: c.id, symbol: c.origSymbol || c.symbol, price: c.current_price })), { usdt: (coins.find((c) => c.id === 'tether') || {}).current_price });
  // TrueCap's own prices, changes and sparklines (CoinGecko's where TrueCap doesn't have them yet).
  if (IND.ownNumbers !== false) applyOwn(coins);
  applySupply(coins);
  // Each coin's volume from TrueCap's exchanges (volume.mode "all"); CoinGecko's where TrueCap has none.
  // TrueCap's count leaves out decentralized exchanges (DEXs), so a coin traded mostly there would look tiny,
  // and a far higher count than the backup usually means another token with the same ticker and price got mixed in.
  // So TrueCap's figure is shown when it's between minShare and maxShare of the backup (CoinPaprika's, else CoinGecko's);
  // otherwise the backup is shown.
  const ov = VOL.mode === 'all' && ownVolume();
  const [lo, hi] = [VOL.coinMinShare ?? 0.25, VOL.coinMaxShare ?? 3];
  volumeFlags = [];
  for (const c of coins) {
    if (c.isXbt) continue;
    c.cgVolume = c.total_volume;
    const t = paprikaOf(c), cpv = t && t.volume > 0 ? t.volume : null, k = cmcOf(c), cmv = k && k.volume > 0 ? k.volume : null;
    const dv = dexVolume(), dexv = dv ? dv.coins[c.id] || 0 : 0;
    // the referees' figure: the middle of CoinGecko's, CoinPaprika's and CoinMarketCap's
    const refs = [['CoinGecko', c.total_volume], ['CoinPaprika', cpv], ['CoinMarketCap', cmv]].filter(([n, v]) => v > 0 && (n !== 'CoinPaprika' || BK.coinPaprika !== false)).sort((a, b) => a[1] - b[1]);
    const refPick = refs.length ? refs[Math.floor((refs.length - 1) / 2)] : null, ref = refPick ? refPick[1] : 0;
    const own = ov ? (ov.coins[c.id] || 0) + dexv : 0;
    c.ownVolume = own || null; c.cpVolume = cpv; c.cmcVolume = cmv; c.dexVolume = dexv || null;
    // TrueCap's own count is used while it's in line with the referees: between lo and hi times their middle
    // figure, or (when TrueCap counts trading the others miss, such as THORChain's or Hyperliquid's built-in
    // exchanges) up to the highest referee's figure plus half again.
    const refMax = refs.length ? refs[refs.length - 1][1] : 0;
    // Since Jan 2, 2027: TrueCap's count is shown even when it's far below the referees' (they count exchanges TrueCap
    // leaves out for inflated volume); it's listed in volumeFlags. Far ABOVE them is still a warning sign that
    // another token with the same ticker got mixed in, so the referees' figure is shown then, and it's listed too.
    if (own > 0 && ref > 0 && own < ref * lo) volumeFlags.push({ id: c.id, truecap: Math.round(own), referees: Math.round(ref), note: 'TrueCap far below the referees (expected when they count left-out exchanges)' });
    if (own > 0 && ref > 0 && own > ref * hi && !(dexv > 0 && own <= refMax * 1.5)) volumeFlags.push({ id: c.id, truecap: Math.round(own), referees: Math.round(ref), note: 'TrueCap far ABOVE the referees: check for a mixed-up ticker; the referees\' figure is shown' });
    if (own > 0 && (!(ref > 0) || ((VOL.outsideWinsWhenLower ? own >= ref * lo : true) && (own <= ref * hi || (dexv > 0 && own <= refMax * 1.5))))) { c.total_volume = own; c.volumeSource = 'TrueCap'; }
    else if (refPick) { c.total_volume = refPick[1]; c.volumeSource = refPick[0]; }
    else c.volumeSource = 'CoinGecko';
  }
  if (relayLive) relayLive.update();

  // USD prices for XBT's quote currencies (SPM, XMR, USDT…): TrueCap's own live/list prices.
  // CoinGecko is only asked for a currency TrueCap doesn't list (e.g. NEOX), every 10 minutes.
  const quoteUsd = {}, missing = [];
  for (const [sym, src] of Object.entries(config.xbt.quotePricing)) {
    if (src.startsWith('$')) { quoteUsd[sym] = Number(src.slice(1)); continue; }
    const c = coins.find((k) => k.id === src);
    const p = livePrice(src) || (c && c.current_price);
    if (p > 0) quoteUsd[sym] = p; else missing.push([sym, src]);
  }
  if (missing.length) {
    const ids = [...new Set(missing.map(([, src]) => src))].sort().join(',');
    const simple = await cached('cg:simple:' + ids, 10 * 60e3, () => getJson(`${cg}/simple/price?ids=${ids}&vs_currencies=${vs}`)).catch(() => ({}));
    for (const [sym, src] of missing) if (simple[src] && simple[src][vs]) quoteUsd[sym] = simple[src][vs];
  }

  const xbt = await buildXbt(quoteUsd);
  if (xbt.coin.current_price != null) {
    coinHistory.record(xbt.coin.id, xbt.coin.current_price);
    recordHistory({ t: Date.now(), price: xbt.coin.current_price, cap: xbt.coin.market_cap, volume: xbt.coin.total_volume, height: xbt.detail.supply.height });
  }

  coins.push(xbt.coin);
  coins.sort((a, b) => (b.market_cap || 0) - (a.market_cap || 0));
  // Keep exactly `topCoins` entries, always including XBT.
  coins = coins.slice(0, config.topCoins);
  if (!coins.includes(xbt.coin)) coins[coins.length - 1] = xbt.coin;
  coins.forEach((c, i) => { c.rank = i + 1; });
  // The listed tier (CoinPaprika's top 2,000 beyond these): one list, ranked by market cap.
  const listedCoins = listed ? listed.build(coins, ((volume && volume.get()) || {}).extra) : [];
  // Tokenized funds, stocks and loans go to their own tab: not ranked with cryptocurrencies or counted in totals.
  for (const c of [...coins, ...listedCoins]) c.tokenized = !c.isXbt && isTokenized(c);
  // Listed-tier tokens checked by hand to exist on one blockchain only (supply-locks.json, singleChain): their total on
  // that chain (minus burn addresses), read through the exchanges' contract lists, replaces CoinPaprika's figure.
  let LC = null; try { LC = listedChain; } catch { /* not set up yet during the first build */ }
  if (LC) for (const c of listedCoins) {
    const lk = supplyLocks()[c.id]; if (!lk || !lk.singleChain) continue;
    const f = LC.get(c.id); if (!f || !(f.existing > 0)) continue;
    const before = c.circulating_supply;
    if (before > 0 && before > f.existing * 1.02) c.outsideAboveExisting = { outside: Math.round(before), existing: Math.round(f.existing), network: f.network };
    c.circulating_supply = f.existing; c.market_cap = (c.current_price || 0) * f.existing; c.capSource = 'TrueCap';
    c.supplySource = 'TrueCap'; c.supplyDefinition = 'existing';
    c.ownSupplySource = `its contract on ${f.network[0].toUpperCase() + f.network.slice(1)}: total ${Math.round(f.total).toLocaleString('en-US')}${f.burned >= 1 ? ' minus ' + Math.round(f.burned).toLocaleString('en-US') + ' burned' : ''}`;
  }
  applyListingRules([...coins, ...listedCoins]);
  [...coins, ...listedCoins].filter((c) => !c.tokenized && !c.unlisted).sort((a, b) => (b.market_cap || 0) - (a.market_cap || 0)).forEach((c, i) => { c.rank = i + 1; });
  [...coins, ...listedCoins].filter((c) => c.unlisted).forEach((c) => { c.rank = null; });
  [...coins, ...listedCoins].filter((c) => c.tokenized).sort((a, b) => (b.market_cap || 0) - (a.market_cap || 0)).forEach((c, i) => { c.rank = null; c.tRank = i + 1; });

  if (cmc) cmc.match(coins, (id) => tokenAddresses()[id] || []);
  // CoinGecko's total volume counts each trade once; XBT's markets are added on top.
  const g = global && global.data;
  cgVolume = g ? { total: g.total_volume[vs], at: Date.now() } : cgVolume;
  snapshot = {
    status: 'ok', mock: MOCK, siteName: SITE, updatedAt: new Date().toISOString(), vs,
    global: globalTotals([...coins, ...listedCoins].filter((c) => !c.tokenized && !c.unlisted), xbt.coin),
    coins, listed: listedCoins,
    xbt: { ...xbt.detail, rank: xbt.coin.rank, coin: xbt.coin, resources: config.xbtResources || null },
  };
  console.log(`[${new Date().toISOString()}] refreshed: ${coins.length} coins, XBT $${xbt.coin.current_price?.toFixed(2)} rank #${xbt.coin.rank}, supply ${xbt.detail.supply.supply.toLocaleString()} (${xbt.detail.supply.method})`);
}

let backfillTimer = null;
async function loop() {
  try {
    await refresh();
    if (MOCK && live) { // demo: start the made-up XBT moves from the demo exchange prices
      for (const r of xbtBase.rows) if (r.exchange === (LIVE.nonkyc || {}).exchange) live.seedNk(`${r.base}/${r.quote}`, r.last);
    }
    computeLiveXbt();
    if (sseClients.size) broadcast('snap', { updatedAt: snapshot.updatedAt });
    const chartIds = snapshot.coins.filter((c) => !c.isXbt).map((c) => c.id);
    if (charts) charts.setIds(chartIds);
    if (!backfillTimer) { // first good refresh: fill history gaps in 45 s (once the exchange market lists have loaded), then every 6 hours
      backfillTimer = setTimeout(runBackfill, 45e3);
      setInterval(runBackfill, 6 * 36e5).unref();
      // Chart history: fill each coin's stored candles from its exchange, in the background.
      if (charts) setTimeout(() => charts.start(snapshot.coins.filter((c) => !c.isXbt).map((c) => c.id)), 90e3);
      if (config.ownLogos !== false) setTimeout(prefetchLogos, 20e3);
      if (volume) { const runVol = () => volume.run().then(() => {
        feedListPrices();
        // Binance's USDT markets (with at least $100K a day) for the charts
        if (!live || !live.setMarkets || !binanceCharts) return;
        const m = {};
        for (const [b, q, last, vol] of volume.pairsOf('binance')) if (q === 'USDT' && last * vol >= (CHARTS.binanceMinVolumeUsd || 1e5)) m[b] = b + 'USDT';
        if (Object.keys(m).length) live.setMarkets('binance', m);
      }).catch((e) => console.error('Volume count failed:', e.message)); setTimeout(runVol, MOCK ? 5e3 : 45e3); setInterval(runVol, (VOL.everySeconds || 120) * 1000).unref(); }
      if (paprika) { setTimeout(paprika.run, MOCK ? 1e3 : 10e3); setInterval(paprika.run, 60e3).unref(); }
      if (nativeDex) { setTimeout(() => nativeDex.run().catch(() => {}), 30e3); setInterval(() => nativeDex.run().catch(() => {}), ((DEX.native || {}).everyMinutes || 15) * 60e3).unref(); }
      if (cmc) { setTimeout(() => cmc.run(), MOCK ? 3e3 : 15e3); setInterval(() => cmc.run(), 10 * 60e3).unref(); }
      if (chainSupply) { const runChain = () => chainSupply.run((snapshot.coins || []).filter((c) => !c.isXbt).map((c) => c.id)).catch((e) => console.error('Blockchain supply failed:', e.message)); setTimeout(runChain, MOCK ? 25e3 : 4 * 60e3); setInterval(runChain, 30 * 60e3).unref(); }
      if (depth) { const runDepth = () => depth.run().catch((e) => console.error('Exchange check failed:', e.message)); setTimeout(runDepth, MOCK ? 15e3 : 3 * 60e3); setInterval(runDepth, (XC.sampleMinutes ?? 30) * 60e3).unref(); }
      if (volumeDays) { setTimeout(() => volumeDays.sample(), MOCK ? 30e3 : 10 * 60e3); setInterval(() => volumeDays.sample(), 60 * 60e3).unref(); }
      if (dex) {
        const runDex = () => { dexBook(); return dex.run().then((r) => { dex.runTargets(dexTargets()).catch(() => {}); return r; }); };
        setTimeout(runDex, MOCK ? 8e3 : 90e3); setInterval(() => runDex().catch(() => {}), 5 * 60e3).unref();
        setInterval(() => fillContracts().catch(() => {}), (MOCK ? 1 : 30) * 60e3).unref(); setTimeout(() => fillContracts().catch(() => {}), MOCK ? 20e3 : 5 * 60e3);
      }
      if (fx) { setTimeout(() => fx.run().catch(() => {}), MOCK ? 2e3 : 15e3); setInterval(() => fx.run().catch(() => {}), 6 * 36e5).unref(); }
      setTimeout(noteFirstSeen, MOCK ? 40e3 : 15 * 60e3); setInterval(noteFirstSeen, 30 * 60e3).unref();
      if (tokenCheck) { setTimeout(runTokenCheck, MOCK ? 35e3 : 6 * 60e3); setInterval(runTokenCheck, 6 * 36e5).unref(); }
      if (decRefresh) { setTimeout(() => decRefresh.run().catch((e) => console.log('Developer count failed:', e.message)), 10 * 60e3); setInterval(() => decRefresh.run().catch(() => {}), 24 * 36e5).unref(); }
      if (ownSupply) { const runSup = () => ownSupply.run((snapshot.coins || []).map((c) => c.id)).catch((e) => console.error('Own supply failed:', e.message)); setTimeout(runSup, MOCK ? 2e3 : 20e3); setInterval(runSup, (SUP.everyMinutes || 60) * 60e3).unref(); }
    }
  } catch (e) {
    console.error('refresh failed:', e.message);
    if (snapshot.status !== 'ok') snapshot = { ...snapshot, status: 'error', error: e.message };
    else snapshot.lastError = e.message;
  }
  setTimeout(loop, config.refreshSeconds * 1000);
}

// ---------- listing-rule data (private, for choosing the rules) ----------
// For every coin: market cap, its 24h volume on each exchange and on DEXs today, the 7-day average from
// the daily record, how long it has traded (CoinPaprika's first-data date), and whether it looks like a
// tokenized fund, stock or loan (from coin-info.json's categories, or its name).
const TOKENIZED_CAT = /^(Tokenized fund|Tokenized stock|Private credit|Tokenized assets)$/i;
const TOK = (config.listing && config.listing.tokenized) || {};
// A tokenized fund, stock or loan: coin-info.json's categories for the top 250 (checked by hand), the
// name for the coins beyond them (tokenized stocks and ETFs are named that way), plus listing.tokenized.include,
// minus listing.tokenized.exclude.
function isTokenized(c) {
  const id = c.id;
  if ((TOK.exclude || []).includes(id)) return false;
  if ((TOK.include || []).includes(id)) return true;
  const cats = ((coinInfoFile() || {})[id] || {}).categories;
  if (cats) return cats.some((k) => TOKENIZED_CAT.test(k));
  return TOKENIZED_NAME.test(c.name);
}
const TOKENIZED_NAME = /\b(xStock|bStocks?|Tokenized|SSTN|SSTL|SSL|Fund|T-?Bills?|Treasur(y|ies)|Money Market|CLO|Warrants?|HELOC)\b/i;
function eligibilityData() {
  const info = coinInfoFile() || {};
  const days = volumeDays ? volumeDays.last(7) : [];
  const v = volume && volume.get(), dv = dexVolume();
  const sum = (o) => Object.values(o || {}).reduce((a, b) => a + b, 0);
  const row = (key, base) => {
    const ex = (v && v.coinExchanges && v.coinExchanges[key]) || {};
    const per = days.map((d) => d.coins[key]).filter(Boolean);
    const avg7 = per.length ? per.reduce((a, c) => a + sum(c.ex) + (c.dex || 0), 0) / per.length : null;
    // trading venues: exchanges with at least $10K a day, plus each real DEX pool (averaged over the recorded days)
    const venues7 = per.length ? per.reduce((a, c) => a + Object.values(c.ex).filter((u) => u >= 10000).length + (c.pools || 0), 0) / per.length : null;
    return { ...base, today: { exchanges: Object.fromEntries(Object.entries(ex).filter(([, u]) => u >= 1000).map(([k, u]) => [k, Math.round(u)])), dex: Math.round((dv && dv.coins[base.id]) || 0), pools: ((dv && dv.pools[base.id]) || []).length },
      avg7: avg7 != null ? Math.round(avg7) : null, venues7: venues7 != null ? +venues7.toFixed(1) : null, daysRecorded: per.length };
  };
  // CoinMarketCap's "date added" as the coin's age (CoinPaprika's list doesn't carry one); coins beyond
  // the top 250 are matched to CoinMarketCap's list by ticker with a market cap within 3x.
  const cmBySym = {};
  for (const k of cmc ? cmc.list() : []) (cmBySym[k.symbol] = cmBySym[k.symbol] || []).push(k);
  const cmFor = (sym, cap) => { let best = null, d = Infinity; for (const k of cmBySym[String(sym).toUpperCase()] || []) { const x = Math.abs(Math.log((k.cap || 1) / (cap || 1))); if (x < d) { d = x; best = k; } } return best && d < Math.log(3) ? best : null; };
  const full = (snapshot.coins || []).filter((c) => !c.isXbt).map((c) => {
    const t = paprikaOf(c), cats = (info[c.id] && info[c.id].categories) || [], k = cmcOf(c);
    return row(c.id, { id: c.id, tier: 'top', rank: c.rank, name: c.name, symbol: c.symbol, marketCap: Math.round(c.market_cap || 0), volumeShown: Math.round(c.total_volume || 0), volumeSource: c.volumeSource,
      firstData: (k && k.added) || (t && t.firstData) || null, onCmc: !!k, onPaprika: !!t, tokenized: !!c.tokenized, categories: cats });
  });
  const lst = (snapshot.listed || []).map((c) => row('paprika:' + c.pid, { id: c.id, tier: 'listed', rank: c.rank, name: c.name, symbol: c.symbol, marketCap: Math.round(c.market_cap || 0), volumeShown: Math.round(c.total_volume || 0), volumeSource: c.volumeSource,
    firstData: (cmFor(c.symbol, c.market_cap) || {}).added || c.firstData || null, onCmc: !!cmFor(c.symbol, c.market_cap), onPaprika: true, tokenized: !!c.tokenized }));
  return { at: new Date().toISOString(), daysRecorded: volumeDays ? volumeDays.daysRecorded() : 0, exchangeNames: exchangeList.names, coins: [...full, ...lst] };
}

// ---------- listing rules ----------
// A coin needs at least minVolumeUsd a day of trading (the average over the recorded days, up to 7, of
// TrueCap's own count: exchanges plus real DEX pools); the old venue rule (minVenues venues, an exchange with at least
// venueMinUsd a day, or a real DEX pool) has been off since Jan 2, 2027 (rules.venueWarning false). The "mostly on one venue"
// rule (maxShare) counts only when maxShareEnforce is true. Safeguard: TrueCap's count can miss trading (an exchange or DEX read that failed),
// so a coin only fails on volume when the referees' volume is below the minimum too.
// A coin failing the rules is removed after graceDays in a row (coins already failing when the rules were
// switched on were removed straight away). Removed coins keep their page, which says why they aren't listed.
const RULES = (config.listing && config.listing.rules) || {};
const RULES_FILE = path.join(DATA_DIR, MOCK ? 'listing-state-mock.json' : 'listing-state.json');
let rulesState = null; // { started, failingSince: { id: time } }
try { rulesState = JSON.parse(fs.readFileSync(RULES_FILE, 'utf8')); } catch { rulesState = null; }
let daysCache = { at: 0, days: [] };
// Only days with at least one hourly sample count (a fresh start has an empty "today" that must not trigger the rules).
const recordedDays = () => { if (Date.now() - daysCache.at > 10 * 60e3 && volumeDays) daysCache = { at: Date.now(), days: volumeDays.last(7).filter((d) => d && d.samples > 0) }; return daysCache.days; };
// Is TrueCap's own read of this coin incomplete right now? True when an exchange where the coin traded in the
// recorded days isn't answering, when the DEX read is failing and the coin trades on DEXs, when the volume count
// itself is short of exchanges, or when fewer than 3 days are recorded. Only then can the referees' volume
// (CoinGecko, CoinPaprika, CoinMarketCap) stand in for TrueCap's (Jan 2, 2027: before, it always could, which
// kept coins listed on the strength of exchanges TrueCap leaves out).
function ownReadIncomplete(per, days) {
  if (days.length < 3) return 'fewer than 3 days recorded';
  const v = volume && volume.get();
  if (!v || v.exchangesOk < (VOL.minExchanges || 10)) return 'the volume count is short of exchanges';
  const down = new Set(v.exchanges.filter((e) => !e.ok).map((e) => e.key));
  for (const d of per) for (const k of Object.keys(d.ex || {})) if (down.has(k)) return `${exchangeList.names[k] || k} isn't answering`;
  const dv = dexVolume();
  if ((!dv || (dex && dex.error && dex.error())) && per.some((d) => d.dex > 0)) return 'the DEX read is failing';
  return null;
}
function ruleCheck(key, refVolume) {
  const days = recordedDays();
  const minV = RULES.minVolumeUsd ?? 1e5, minN = RULES.minVenues ?? 2, venueMin = RULES.venueMinUsd ?? 1e4, maxShare = RULES.maxShare ?? 0.9;
  const per = days.map((d) => d.coins[key]).filter(Boolean);
  const skips = volumeSkips(); // past days' volume on exchanges left out today doesn't count either
  let vol = 0, ven = 0; const shares = [];
  for (const d of per) {
    const ex = Object.entries(d.ex || {}).filter(([k]) => !skips[k]).map(([, u]) => u), tot = ex.reduce((a, b) => a + b, 0) + (d.dex || 0);
    vol += tot; ven += ex.filter((u) => u >= venueMin).length + (d.pools || 0);
    if (tot > 0) shares.push(Math.max(0, ...ex, d.dex && !(d.pools > 1) ? d.dex : 0) / tot);
  }
  const volume = days.length ? vol / days.length : 0, venues = per.length ? ven / per.length : 0;
  const share = shares.length ? shares.reduce((a, b) => a + b, 0) / shares.length : null;
  const reasons = [];
  const incomplete = RULES.refereeAlways ? 'always (rules.refereeAlways)' : ownReadIncomplete(per, days);
  const refHelps = !!incomplete && refVolume >= minV;
  if (volume < minV && !refHelps) reasons.push(`trades about $${Math.round(volume).toLocaleString('en-US')} a day on the exchanges and pools ${SITE} can check (the minimum is $${minV.toLocaleString('en-US')})`);
  // Too few venues: a warning on the coin's page (venueWarning), and a reason for removal only when
  // rules.minVenuesEnforce is true (off since Jan 1, 2027: an exchange's own coin, or a coin traded where
  // TrueCap doesn't read yet, can be real and busy).
  let venueWarning;
  // The venue rule and its warning were dropped on Jan 2, 2027 (rules.venueWarning false): the venues are now exchanges
  // that pass the reserves check, and one busy checked exchange is enough (XBT itself trades mostly on one).
  if (RULES.venueWarning !== false && venues < minN) {
    const v = Math.floor(venues);
    venueWarning = v < 1 ? `TrueCap doesn't read any exchange or pool where this coin trades at least $${venueMin.toLocaleString('en-US')} a day, so its volume comes from other sites and TrueCap can't check it`
      : `Almost all of its trading is on one exchange or pool, so its volume can't be checked against other markets`;
    if (RULES.minVenuesEnforce) reasons.push(v < 1 ? `isn't traded with at least $${venueMin.toLocaleString('en-US')} a day on any exchange or DEX pool TrueCap reads (the minimum is ${minN} venues)`
      : `trades on only ${v} independent venue${v === 1 ? '' : 's'} with at least $${venueMin.toLocaleString('en-US')} a day (the minimum is ${minN})`);
  }
  const shareFail = share != null && share > maxShare;
  if (shareFail && RULES.maxShareEnforce) reasons.push(`${Math.round(share * 100)}% of its trading is on one venue (the maximum is ${Math.round(maxShare * 100)}%)`);
  return { volume: Math.round(volume), venues: +venues.toFixed(1), share: share != null ? +share.toFixed(3) : null, reasons, venueWarning, shareFail, refVolume: refVolume ? Math.round(refVolume) : null, keptByReferees: volume < minV && refHelps ? incomplete : undefined };
}
const median = (a) => { const b = a.filter((x) => x > 0).sort((x, y) => x - y); return b.length ? b[Math.floor((b.length - 1) / 2)] : null; };
const refVolumeOf = (c) => (c.tier === 'listed' ? c.total_volume : median([c.cgVolume, c.cpVolume, c.cmcVolume]));
const ruleKey = (c) => (c.tier === 'listed' ? 'paprika:' + c.pid : c.id);
// Marks c.unlisted (and the reasons) on every coin; returns how many are unlisted.
function applyListingRules(all) {
  if (!volumeDays || RULES.enforce === false || !recordedDays().length) {
    for (const c of all) c.unlisted = false;
    // nothing recorded yet: the rules start fresh once the first hourly sample is in
    if (volumeDays && rulesState && Object.keys(rulesState.failingSince || {}).length) { rulesState = null; try { fs.unlinkSync(RULES_FILE); } catch { /* fine */ } }
    return 0;
  }
  // rules.removeNowUntil (an ISO time): until then, failing coins come off straight away, no grace period (Jan 2, 2027:
  // the owner asked for the coins that fail the stricter volume rule to go at once).
  const now = Date.now(), grace = (RULES.removeNowUntil && now < Date.parse(RULES.removeNowUntil) ? 0 : (RULES.graceDays ?? 7)) * 864e5;
  if (!rulesState) rulesState = { started: new Date(now).toISOString(), failingSince: {}, version: 3 };
  if (!rulesState.seenAt) rulesState.seenAt = {};
  // Version 3 (Dec 31, 2026): earlier versions forgot the removed listed-tier coins at every restart and gave them
  // a new 7-day grace. Start the 2-hour window again once, so coins that still fail are removed again, as at switch-on.
  if (rulesState.version !== 3) {
    rulesState.version = 3; rulesState.started = new Date(now).toISOString();
    // coins put into a new grace period by the old restart bug are treated as already past it (they come off if they still fail)
    for (const id of Object.keys(rulesState.failingSince)) rulesState.failingSince[id] = Math.min(rulesState.failingSince[id], now - grace);
  }
  const seen = new Set();
  let n = 0;
  for (const c of all) {
    if (c.isXbt || c.tokenized) { c.unlisted = false; continue; }
    const r = ruleCheck(ruleKey(c), refVolumeOf(c));
    c.ruleCheck = r; seen.add(c.id); rulesState.seenAt[c.id] = now;
    if (r.reasons.length) {
      // coins failing in the first 2 hours after the rules were switched on (while every list finishes loading) are removed straight away
      if (!rulesState.failingSince[c.id]) rulesState.failingSince[c.id] = now - Date.parse(rulesState.started) < 2 * 36e5 ? now - grace : now;
      // removed at once (removeNowUntil): backdate past the normal grace so it doesn't come back when the grace returns
      if (grace === 0) rulesState.failingSince[c.id] = Math.min(rulesState.failingSince[c.id], now - (RULES.graceDays ?? 7) * 864e5);
    } else delete rulesState.failingSince[c.id];
    c.unlisted = !!rulesState.failingSince[c.id] && now - rulesState.failingSince[c.id] >= grace;
    c.unlistedReasons = c.unlisted ? r.reasons : undefined;
    c.venueWarning = r.venueWarning;
    if (c.unlisted) n++;
  }
  // A coin missing from this round (e.g. right after a restart, before CoinPaprika's list has loaded) keeps its record.
  // Records are only forgotten for coins not seen in any list for 14 days.
  for (const id of Object.keys(rulesState.failingSince)) if (!seen.has(id) && now - (rulesState.seenAt[id] ??= now) > 14 * 864e5) { delete rulesState.failingSince[id]; delete rulesState.seenAt[id]; }
  for (const id of Object.keys(rulesState.seenAt)) if (!rulesState.failingSince[id] && now - rulesState.seenAt[id] > 14 * 864e5) delete rulesState.seenAt[id];
  try { fs.writeFileSync(RULES_FILE + '.tmp', JSON.stringify(rulesState)); fs.renameSync(RULES_FILE + '.tmp', RULES_FILE); } catch { /* next time */ }
  return n;
}
function listingPreview() {
  const all = [...(snapshot.coins || []), ...(snapshot.listed || [])].filter((c) => !c.isXbt && !c.tokenized);
  const rows = all.map((c) => ({ id: c.id, name: c.name, rank: c.rank, marketCap: Math.round(c.market_cap || 0), unlisted: !!c.unlisted,
    failingSince: rulesState && rulesState.failingSince[c.id] ? new Date(rulesState.failingSince[c.id]).toISOString() : null, ...(c.ruleCheck || ruleCheck(ruleKey(c), refVolumeOf(c))) }));
  const byCap = (a, b) => b.marketCap - a.marketCap;
  return { daysRecorded: recordedDays().length, enforced: RULES.enforce !== false, rules: { minVolumeUsd: RULES.minVolumeUsd ?? 1e5, minVenues: RULES.minVenues ?? 2, venueMinUsd: RULES.venueMinUsd ?? 1e4, maxShare: RULES.maxShare ?? 0.9, maxShareCounted: !!RULES.maxShareEnforce, graceDays: RULES.graceDays ?? 7 },
    coins: rows.length, removed: rows.filter((r) => r.unlisted).sort(byCap), inGrace: rows.filter((r) => !r.unlisted && r.reasons.length).sort(byCap),
    mostlyOneVenue: rows.filter((r) => !r.unlisted && r.shareFail).sort(byCap), fewVenues: rows.filter((r) => !r.unlisted && r.venueWarning).sort(byCap) };
}

// ---------- data-source health (shown on the private stats page) ----------
// Every source TrueCap depends on, with its state. A source counts as a problem only once it has been
// broken for HEALTH_GRACE (short hiccups fix themselves and aren't worth a warning).
const HEALTH_GRACE = (Number(process.env.HEALTH_GRACE_MIN) >= 0 && process.env.HEALTH_GRACE_MIN !== undefined ? Number(process.env.HEALTH_GRACE_MIN) : 10) * 60e3, STARTED = Date.now();
const brokenSince = new Map();
// Samples every 5 minutes for the data checks (kept 3 hours, memory only).
const checkHistory = [];
setInterval(() => {
  const xc = snapshot.xbt && snapshot.xbt.coin, L = snapshot.listed || null;
  checkHistory.push({ t: Date.now(), xbt: xc && xc.current_price, top: (snapshot.coins || []).filter((c) => !c.unlisted).length, listed: L ? L.filter((c) => !c.unlisted).length : null });
  while (checkHistory.length && Date.now() - checkHistory[0].t > 3 * 36e5) checkHistory.shift();
}, 5 * 60e3).unref();
function dataChecks(now) {
  const out = [], AL = config.alarms || {};
  const add = (name, ok, detail, matters) => out.push({ name, ok, detail, matters });
  const hourAgo = checkHistory.find((h) => now - h.t <= 65 * 60e3 && now - h.t >= 55 * 60e3) || (checkHistory.length && now - checkHistory[0].t >= 55 * 60e3 ? checkHistory[0] : null);
  // 1. XBT: markets with most of the volume left out of the price
  const xm = (snapshot.xbt && snapshot.xbt.markets) || [];
  const totV = xm.reduce((t, m) => t + (m.volumeUsd > 0 ? m.volumeUsd : 0), 0), exV = xm.filter((m) => m.excluded && !/Paused|no trades/i.test(m.excluded)).reduce((t, m) => t + (m.volumeUsd > 0 ? m.volumeUsd : 0), 0);
  if (totV > 0) add("XBT's price uses its busiest markets", exV / totV <= (AL.maxExcludedShare ?? 0.5), exV / totV >= 0.01 ? `${Math.round(exV / totV * 100)}% of XBT's volume is in markets left out of its price (${xm.filter((m) => m.excluded && !/Paused|no trades/i.test(m.excluded)).map((m) => m.exchange + ' ' + m.quote).join(', ')})` : 'All busy markets are used', "XBT's price may come from small markets");
  // 2. XBT price jump in an hour
  const xc = snapshot.xbt && snapshot.xbt.coin;
  if (hourAgo && hourAgo.xbt && xc && xc.current_price) { const ch = (xc.current_price / hourAgo.xbt - 1) * 100;
    add("XBT's price didn't jump", Math.abs(ch) <= (AL.xbtJumpPct ?? 25), `${ch >= 0 ? '+' : ''}${ch.toFixed(1)}% in the last hour`, 'A wrong XBT price may be showing'); }
  // 3. Coin count changed sharply
  const L = snapshot.listed || null, nowN = (snapshot.coins || []).filter((c) => !c.unlisted).length + (L ? L.filter((c) => !c.unlisted).length : 0);
  if (hourAgo && hourAgo.listed != null && L) { const before = hourAgo.top + hourAgo.listed, ch = before ? (nowN / before - 1) * 100 : 0;
    add('The number of listed coins is steady', Math.abs(ch) <= (AL.coinCountPct ?? 10), `${nowN} now, ${before} an hour ago`, 'Coins may be wrongly added or removed'); }
  // 4. Developer counts that fell sharply from the hand count
  const d = decentralizationLive(), dropped = [];
  if (d) { const seen = new Set(); for (const [id, c] of Object.entries(d.coins || {})) { if (!c.devCheckedAt || seen.has(c.notes.dev)) continue; seen.add(c.notes.dev); const hand = (decentralization().coins[id] || {}).raw; if (hand && hand.devs >= 4 && c.raw.devs < hand.devs * 0.5) dropped.push(`${id} ${hand.devs} → ${c.raw.devs}`); } }
  add('Automatic developer counts look right', !dropped.length, dropped.length ? 'Fell by more than half from the researched count: ' + dropped.join(', ') + '. Check whether the code moved to another repository.' : 'No sharp drops', 'A coin\'s decentralization score may be too low');
  // 5. Exchanges left out of the volume count (information)
  const sk = volumeSkips(), skN = Object.keys(sk);
  add('Exchanges left out of volume and prices', true, skN.length ? skN.map((k) => `${k}: ${sk[k]}`).join('; ') : 'None', 'Information only');
  { const ps = pairSkips(), pl = Object.entries(ps).flatMap(([k, m]) => Object.values(m).map((why) => `${k}: ${why}`));
    add('Single markets left out of volume', true, pl.length ? pl.join('; ') : 'None', 'Information only'); }
  // 6. Exchanges built into blockchains
  const n = nativeDex && nativeDex.get();
  if (n) for (const [k, st] of Object.entries(n.status || {})) add('Built-in exchange volume: ' + k, st.ok, st.ok ? 'OK' : st.error, 'That exchange\'s trading is missing from volume');
  return out;
}

function health() {
  const now = Date.now(), rows = [];
  const ago = (t) => { const s = Math.round((now - t) / 1000); return s < 120 ? s + ' seconds ago' : s < 7200 ? Math.round(s / 60) + ' minutes ago' : Math.round(s / 3600) + ' hours ago'; };
  const add = (group, name, ok, detail, matters = 'Shown on the site') => rows.push({ group, name, ok: !!ok, detail, matters });
  const warmingUp = now - STARTED < 5 * 60e3;

  // The main list
  const upd = Date.parse(snapshot.updatedAt || 0);
  add('Main data', 'CoinGecko list (which coins are in the top 250)', snapshot.status === 'ok' && now - upd < Math.max(5 * 60e3, config.refreshSeconds * 5000),
    snapshot.updatedAt ? 'Last updated ' + ago(upd) + (snapshot.lastError ? '. Last error: ' + snapshot.lastError : '') : (snapshot.error || 'Not loaded yet'), 'The coin list stops updating');
  if (paprika) add('Main data', 'CoinPaprika list (backups and coins beyond the top 250)', paprika.at() && now - paprika.at() < 30 * 60e3 && !paprika.error(),
    paprika.at() ? 'Last updated ' + ago(paprika.at()) + (paprika.error() ? '. Error: ' + paprika.error() : '') : (paprika.error() || 'Not loaded yet'), 'Backups and the listed tier stop updating');

  if (cmc) add('Main data', 'CoinMarketCap list (third referee)', cmc.hasKey && cmc.at() && now - cmc.at() < 4 * 36e5 && !cmc.error() || (warmingUp && cmc.hasKey && !cmc.error()),
    !cmc.hasKey ? 'No key: add COINMARKETCAP_API_KEY in Render' : cmc.at() ? `Last updated ${ago(cmc.at())}, ${cmc.matchedCount()} of the top 250 matched${cmc.error() ? '. Error: ' + cmc.error() : ''}` : (cmc.error() || 'Not loaded yet'), 'Supply and backups use two referees instead of three');
  if (chainSupply) { const all = Object.values(chainSupply.all()), okN = all.filter((f) => f.total > 0).length, bad = all.filter((f) => f.error && !(f.total > 0));
    add('Supply', `Blockchain total supply (${okN} tokens)`, !all.length ? true : okN > 0 && bad.length <= Math.max(3, all.length * 0.2), all.length ? `${okN} read${bad.length ? `, ${bad.length} failed (${[...new Set(bad.map((f) => f.network + ': ' + f.error))].slice(0, 3).join('; ')})` : ''}` : 'First read not finished yet', 'Total supply falls back to the referees'); }
  // Live prices
  if (live) for (const [k, st] of Object.entries(live.status)) {
    const name = { nonkyc: 'NonKYC (XBT)', gate: 'Gate.io' }[k] || k[0].toUpperCase() + k.slice(1);
    const ok = /^(streaming|demo|idle)/.test(st) || (warmingUp && st === 'starting');
    add('Live prices', name, ok, st, 'Live prices fall back to the exchange lists');
  }
  if (RELAY.url && RELAY.key) add('Live prices', 'Frankfurt helper', relayLive && relayLive.status.state === 'connected' || (warmingUp && relayLive && relayLive.status.state === 'starting'),
    relayLive ? relayLive.status.state + (relayLive.status.lastError ? ' (' + relayLive.status.lastError + ')' : '') : 'not running', 'Binance and Bybit prices, volume and charts');

  // Volume
  const v = volume && volume.get();
  if (volume) {
    if (!v) add('Exchange lists', 'Volume count', warmingUp, 'First count not finished yet', 'Volume falls back to CoinPaprika and CoinGecko');
    else {
      add('Exchange lists', 'Volume count', now - Date.parse(v.at) < 10 * 60e3 && v.exchangesOk >= (VOL.minExchanges || 10), `Last counted ${ago(Date.parse(v.at))}, ${v.exchangesOk} of ${v.exchangesTracked} exchanges answered`, 'Volume falls back to CoinPaprika and CoinGecko if fewer than ' + (VOL.minExchanges || 10) + ' answer');
      for (const e of v.exchanges) add('Exchange lists', e.name, e.ok, e.ok ? `${fmtN(e.pairs)} pairs${e.via && e.via !== 'direct' ? ' (via ' + e.via + ')' : ''}${e.warning ? '. Warning: ' + e.warning : ''}` : e.error, 'Its volume and markets are missing');
      for (const k of RES.neverDrop || []) { const c = exchangeChecks()[k]; if (!c) continue; const nm = exchangeList.names[k] || k;
        add('Exchange lists', `${nm}: reserves check (kept no matter what)`, !c.fails, c.fails ? `BREAKS THE RULE: reports $${Math.round(c.reported).toLocaleString('en-US')} a day against ${c.reserves ? '$' + Math.round(c.reserves).toLocaleString('en-US') + ' in tracked reserves (' + c.ratio.toFixed(1) + '×; the limit is ' + c.limit + '×)' : 'no reserve data'}. Still counted (config reserves.neverDrop); look into it.` : c.reserves ? `Passes: ${c.ratio.toFixed(1)}× its tracked reserves (limit ${c.limit}×)` : 'No reserve data', `${nm} is counted even though it breaks the rule`); }
      { const st = reserves.status(), ch = exchangeChecks(), sk0 = volumeSkips(), none = Object.entries(ch).filter(([k, c]) => c.unverified && c.reported >= 1e6 && !sk0[k]).map(([k]) => exchangeList.names[k] || k);
        add('Exchange lists', 'Exchange reserves (DefiLlama)', MOCK || (st.at && now - Date.parse(st.at) < 30 * 36e5), `${st.at ? 'Read ' + ago(Date.parse(st.at)) + ', ' + st.exchanges + ' exchanges' : 'Not read yet'}${st.error ? '. Last error: ' + st.error : ''}. No reserves or traffic figure (counted, marked "reserves not published"): ${none.join(', ') || 'none'}. Add their monthly visits to config.exchangeTraffic.`, 'The reserves check uses the last figures it has'); }
      { const pr = Object.entries(RES.proof || {}).filter(([k]) => !k.startsWith('_')), rows = pr.map(([k, p]) => { const dl = reserves.get(k), r = dl && p.usd ? dl / p.usd : null; return { k, p, dl, r, bad: r != null && (r < 0.5 || r > 2) }; });
        if (rows.length) add('Exchange lists', 'Reserves: DefiLlama vs the exchanges\' own reports', !rows.some((x) => x.bad), rows.map((x) => `${exchangeList.names[x.k] || x.k}: own report $${(x.p.usd / 1e9).toFixed(1)}B (${x.p.date}), DefiLlama ${x.dl ? '$' + (x.dl / 1e9).toFixed(1) + 'B (' + Math.round(x.r * 100) + '%)' : 'no figure'}`).join('; ') + '. Figures from each exchange\'s own proof-of-reserves report, entered by hand (config reserves.proof).', 'DefiLlama may be counting the wrong wallets for this exchange'); }
      add('Exchange lists', 'DefiLlama (decentralized exchanges total)', v.dexOk, v.dexOk ? 'OK' : (v.dexError || 'No figure'), 'DEX volume is missing from the total');
    }
  }

  if (dex) {
    const d = dex.get(), dv = dexVolume();
    const bad = d ? Object.entries(d.byNetwork).filter(([, n]) => n.error) : [];
    add('Exchange lists', 'DexPaprika (each coin\'s decentralized-exchange volume)', dv || (warmingUp && !dex.error()) || (!d && now - STARTED < 15 * 60e3),
      d ? `Last read ${ago(Date.parse(d.at))}: ${fmtN(d.poolsUsed)} pools on ${Object.keys(d.byNetwork).length - d.networksFailed} blockchains${dex.withKey ? '' : ' (no key: every 2 hours)'}${bad.length ? '. Failed: ' + bad.map(([k, n]) => k + ' (' + n.error + ')').join(', ') : ''}${dex.error() ? '. Error: ' + dex.error() : ''}` : (dex.error() || 'First read not finished yet'),
      "Each coin's DEX volume is left out");
  }
  // Supply
  if (ownSupply) {
    const nameOf = (id) => { const c = (snapshot.coins || []).find((k) => k.id === id); return c ? c.name : id; };
    const stables = [];
    for (const [id, f] of Object.entries(ownSupply.all())) {
      if (f.stable) { stables.push(f); continue; }
      // A failed read only matters once the last good figure is too old to use (6 hours, lib/own-supply.js).
      const lastFailed = f.error && (!f.at || f.errorAt > f.at), failing = lastFailed && !(f.at && now - f.at < (ownSupply.maxAge ? ownSupply.maxAge(id) : 6 * 36e5));
      add('Supply', nameOf(id) + (f.source ? ' (' + f.source.replace(/ and its issuance schedule| \(.*\)$/g, '') + ')' : ''), !failing, failing ? f.error : 'Updated ' + ago(f.at) + (lastFailed ? ` (the latest read failed: ${f.error}; still using this figure)` : ''), "Falls back to CoinPaprika's or CoinGecko's supply");
    }
    if (stables.length) { const newest = Math.max(...stables.map((f) => f.at || 0)); add('Supply', `Stablecoins (DefiLlama, ${stables.length} coins)`, now - newest < 3 * 36e5, 'Updated ' + ago(newest), "Falls back to CoinPaprika's or CoinGecko's supply"); }
  }
  const xs = snapshot.xbt && snapshot.xbt.supply;
  if (xs) add('XBT', 'XBT block height (explorers)', xs.method !== 'estimate', xs.detail, 'XBT supply is estimated');
  for (const src of (snapshot.xbt && snapshot.xbt.sources) || []) add('XBT', 'XBT market: ' + src.exchange, src.ok || src.paused, src.ok ? `${src.pairs} pairs${src.paused ? ' (paused on purpose)' : ''}` : src.error, "XBT's price uses the other markets");

  // Data checks: numbers that look wrong even though every source answered (the kind of problem that
  // excluded NonKYC on Dec 31, 2026). Shown with the sources, so a lasting one turns the box red.
  for (const c of dataChecks(now)) add('Data checks', c.name, c.ok, c.detail, c.matters);
  { const top = (snapshot.coins || []).filter((c) => !c.isXbt), L = (snapshot.listed || []).filter((c) => !c.tokenized && !c.unlisted);
    const outsideP = ['CoinGecko', 'CoinPaprika', 'CoinMarketCap'];
    const pct = (a, f) => a.length ? Math.round(a.filter(f).length / a.length * 100) + '%' : '—';
    const lv = L.map((c) => listedVolume(c).src);
    add('Checks', "How much is TrueCap's own", true, `Top ${top.length} coins: prices ${pct(top, (c) => livePrice(c.id) || !outsideP.includes(c.priceSource))}, volumes ${pct(top, (c) => c.volumeSource === 'TrueCap')}, supply ${pct(top, (c) => c.supplySource === 'TrueCap')}. Other ${L.length} listed coins: prices ${pct(L, (c) => c.priceSource === 'TrueCap')}, volumes ${lv.length ? Math.round(lv.filter((x) => x === 'TrueCap').length / lv.length * 100) + '%' : '—'}, supply 0% (CoinPaprika's).`, 'Information only'); }
  { const top = (snapshot.coins || []).filter((c) => !c.isXbt);
    const own = top.filter((c) => c.supplySource === 'TrueCap'), ex = top.filter((c) => c.supplySource !== 'TrueCap' && c.ownExisting), none = top.filter((c) => c.supplySource !== 'TrueCap' && !c.ownExisting);
    add('Checks', "Own supply: progress", true, `${own.length} of ${top.length} top coins show TrueCap's own supply (${SUP.definition === 'existing' ? 'every coin in existence, minus burned and code-locked' : 'circulating'}). ${ex.length} more have a TrueCap figure waiting on a review (${ex.slice(0, 8).map((c) => c.symbol.toUpperCase() + (c.supplyReview ? ': ' + c.supplyReview : '')).join('; ')}). Tokens get reviewed in supply-locks.json. Still outside figures, biggest first: ${none.slice(0, 15).map((c) => c.symbol.toUpperCase()).join(', ')}${none.length > 15 ? ' and ' + (none.length - 15) + ' more' : ''}.`, 'Information only'); }
  if (ownSupply) { const sec = Object.entries(ownSupply.all()).filter(([, f]) => f.second); const far = sec.filter(([, f]) => f.second.diffPct != null && Math.abs(f.second.diffPct) > 1);
    add('Checks', 'Supply: second sources', far.length === 0, sec.length ? sec.map(([id, f]) => `${id}: ${f.second.error ? 'second source failed (' + f.second.error + ')' : (f.second.diffPct >= 0 ? '+' : '') + f.second.diffPct + '% (' + f.second.source + ')'}`).join('; ') : 'Not run yet', 'Two independent sources disagree on a supply'); }
  { const ac = addressCheck(), st = exchangeAssets && exchangeAssets.status();
    if (ac) add('Checks', 'Contract addresses checked against exchanges', ac.mismatches.length === 0, `${st.symbols ? st.symbols.toLocaleString('en-US') + ' tickers from Bitget, Gate and KuCoin' : 'Exchange coin lists not read yet'}${Object.keys(st.errors || {}).length ? ' (failed: ' + Object.entries(st.errors).map(([k, v]) => k + ': ' + v).join(', ') + ')' : ''}. Of ${ac.checked} top coins with contract addresses, ${ac.confirmed1} are confirmed by at least one exchange and ${ac.confirmed2} by two or more. Different address at an exchange with the same name: ${ac.mismatches.length ? ac.mismatches.slice(0, 10).map((r) => `${r.symbol.toUpperCase()} (${r.mismatches.map((m) => m.exchange + ' on ' + m.network).join(', ')})`).join('; ') : 'none'}.`, 'A coin\'s DEX pools or supply may be read from the wrong contract'); }
  { const lr = listedChainReport();
    if (lr) add('Checks', 'Listed coins read on their own blockchains', true, `${lr.matched} of ${lr.of} listed coins matched to a contract through the exchanges' own coin lists (same ticker and exact same name, a token on one blockchain only); ${lr.read} read so far (total minus burn addresses; first read about 20 minutes after a start, then every 12 hours). Not shown on the site until each token's locked contracts are reviewed. Worth a closer look, where CoinPaprika's circulating figure is above what TrueCap read on that one blockchain (not proof yet: a token can also have copies minted on another chain, or an old version not yet swapped): ${lr.over.length ? lr.over.slice(0, 15).map((r) => `${r.symbol.toUpperCase()} (${Math.round(r.outside).toLocaleString('en-US')} vs ${Math.round(r.existing).toLocaleString('en-US')} on ${r.network})`).join('; ') + (lr.over.length > 15 ? ' and ' + (lr.over.length - 15) + ' more' : '') : 'none'}.`, 'Shown for checking by hand before anything goes in the report'); }
  if (dexVerify) { const r = dexVerify.all(), bad = r.filter((x) => x.ratio != null && (x.ratio < 0.75 || x.ratio > 1.33));
    add('Checks', 'DEX pool volumes checked on the blockchain', bad.length === 0, r.length ? r.slice(0, 12).map((x) => `${x.dex} ${x.network} ${x.pool}: ${x.error ? 'failed (' + x.error + ')' : 'DexPaprika $' + Math.round(x.dexpaprikaUsd / 1e3).toLocaleString('en-US') + 'k, chain $' + Math.round(x.onchainUsd / 1e3).toLocaleString('en-US') + 'k (' + x.swaps + ' swaps, counted in ' + (x.counted || '?') + ', ' + Math.round(x.ratio * 100) + '%)'}`).join('; ') : 'First checks run about 15 minutes after a start.', 'DexPaprika\'s figure for a pool is far from what the blockchain shows'); }
  // TrueCap's own coin list (Jan 2, 2027): every coin that trades at least the listing minimum on the checked
  // exchanges and DEX pools, found without CoinGecko's or CoinPaprika's lists. Shown next to the outside lists until
  // it covers them; then it can replace them as the starting list.
  { const v = volume && volume.get(), dx = dexVolume(), minUsd = (RULES.minVolumeUsd ?? 1e5);
    if (v && v.prices) {
      const sum = {};
      for (const [id, p] of Object.entries(v.prices)) if (p) sum[id] = (sum[id] || 0) + (p.volume || 0);
      for (const [id, d] of Object.entries((dx && dx.coins) || {})) if (typeof d === 'number') sum[id] = (sum[id] || 0) + d;
      const own = new Set(Object.keys(sum).filter((id) => sum[id] >= minUsd));
      const listed = (snapshot.coins || []).filter((c) => !c.stable && (c.total_volume || 0) >= minUsd);
      const found = listed.filter((c) => own.has(c.id)).length, nc = (v.newCoinCandidates || []).length;
      add('Checks', 'TrueCap\'s own coin list', true, `${own.size.toLocaleString('en-US')} coins trade at least $${minUsd.toLocaleString('en-US')} a day on the exchanges and DEX pools TrueCap checks. Of the ${listed.length} top-list coins that meet the listing minimum, ${found} (${listed.length ? Math.round(found / listed.length * 100) : 0}%) were found this way; ${nc} more tickers trade on 2+ checked exchanges but aren't on the outside lists yet (see "New coins seen"). When this covers nearly all listed coins, TrueCap's own list can replace CoinGecko's and CoinPaprika's as the starting list.`); }
  }
  { const v = volume && volume.get(), nc = (v && v.newCoinCandidates) || [];
    add('Checks', 'New coins seen on checked exchanges', true, nc.length ? `${nc.length} tickers TrueCap doesn't list trade at least $100,000 a day on 2 or more checked exchanges: ${nc.slice(0, 20).map((x) => { const d = exchangeAssets && exchangeAssets.describe(x.symbol); return `${x.symbol}${d && d.name ? ' = ' + d.name : ''} ($${Math.round(x.usd / 1e3).toLocaleString('en-US')}k on ${x.exchanges.length}${d && Object.keys(d.chains).length ? '; ' + Object.entries(d.chains).slice(0, 2).map(([n, a]) => n + ' ' + a.slice(0, 10) + '…').join(', ') : ''})`; }).join(', ')}. Names and contracts come from the exchanges' own coin lists.` : 'None right now.', 'Information only'); }
  { const sc = selfcheck || {}, pf = (sc.priceFlags || []).length, mf = (sc.mismatches || []).length, vf = volumeFlags.filter((f) => /ABOVE/.test(f.note)).length, vl = volumeFlags.length - vf;
    add('Checks', 'Where TrueCap and the outside sites disagree', vf === 0, `TrueCap's own figure is shown in every case except a volume far above the referees'. Prices over 5% apart: ${pf}${pf ? ' (' + sc.priceFlags.slice(0, 5).map((f) => f.id + ' ' + (f.diffPct > 0 ? '+' : '') + f.diffPct + '%').join(', ') + ')' : ''}. Price changes far apart: ${mf}. Volumes far below the referees (usually their left-out exchanges): ${vl}. Volumes far ABOVE the referees (check for a mixed-up ticker; the referees' figure is shown): ${vf}${vf ? ' (' + volumeFlags.filter((f) => /ABOVE/.test(f.note)).slice(0, 5).map((f) => f.id).join(', ') + ')' : ''}. Details: /api/selfcheck`, 'A coin may show a wrong number'); }
  { const st = nostr.status(); add('Growth', 'Nostr posts', st.ok, st.detail, 'Daily XBT posts on Nostr are not going out'); }
  if (accounts) { const a = accounts.counts(); add('Accounts', 'Sign-in emails (Resend)', a.emailReady, a.emailReady ? `${a.accounts} account${a.accounts === 1 ? '' : 's'} (${a.new7d || 0} new in the last 7 days${a.newest ? ', newest ' + new Date(a.newest).toLocaleString('en-US', { timeZone: 'America/Chicago', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' Chicago time' : ''}), ${a.active30d} active in 30 days, ${a.weekly} want the weekly email` : 'RESEND_API_KEY is not set in Render', 'Nobody can sign in'); }

  // Track how long each has been broken
  for (const r of rows) {
    const key = r.group + '|' + r.name;
    if (r.ok) brokenSince.delete(key);
    else { if (!brokenSince.has(key)) brokenSince.set(key, now); r.since = new Date(brokenSince.get(key)).toISOString(); r.brokenFor = ago(brokenSince.get(key)).replace(' ago', ''); }
    r.problem = !r.ok && now - (brokenSince.get(key) || now) >= HEALTH_GRACE;
  }
  return { checkedAt: new Date(now).toISOString(), graceMinutes: HEALTH_GRACE / 60e3, problems: rows.filter((r) => r.problem).length, hiccups: rows.filter((r) => !r.ok && !r.problem).length, sources: rows };
}
const fmtN = (n) => Number(n || 0).toLocaleString('en-US');
// Check every 2 minutes, so "broken since" is tracked even when nobody has the stats page open.
setInterval(() => { try { health(); } catch { /* next time */ } }, 2 * 60e3).unref();

// ---------- http ----------
const TYPES = { '.txt': 'text/plain; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.ico': 'image/x-icon' };

const zlib = require('zlib');
function send(res, code, body, type = 'application/json') {
  let data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  const headers = { 'content-type': type, 'cache-control': 'no-store', 'access-control-allow-origin': '*' };
  // Compress bigger replies (charts can be 10,000 candles) for browsers that accept it.
  const accepts = res.req && /\bgzip\b/.test(res.req.headers['accept-encoding'] || '');
  if (accepts && data.length > 2048 && /json|javascript|html|css|text/.test(type)) { data = zlib.gzipSync(data); headers['content-encoding'] = 'gzip'; headers.vary = 'Accept-Encoding'; }
  res.writeHead(code, headers);
  res.end(data);
}

// ---------- the public API (/api/v1/..., documented on /developers) ----------
// Free and keyless. Each visitor address gets api.perMinute requests a minute (default 60), so one busy
// script can't slow the site for everyone else.
const API = config.api || {};
const apiHits = new Map(); // ip -> { start, n }
// Paid keys (for a commercial API later): API_KEYS on the hosting service, as key=perMinute pairs separated
// by commas (e.g. "k_abc123=600,k_def456=3000"). A request with a valid x-api-key header (or ?key=) gets its
// key's own limit instead of the free one. No keys set = everyone gets the free limit.
const API_KEYS = Object.fromEntries(String(process.env.API_KEYS || '').split(',').map((x) => x.trim().split('=')).filter((x) => x[0] && Number(x[1]) > 0).map(([k, n]) => [k, Number(n)]));
function apiLimited(req) {
  const u = new URL(req.url, 'http://x'), k = req.headers['x-api-key'] || u.searchParams.get('key');
  const keyed = k && API_KEYS[k];
  const ip = keyed ? 'key:' + k : String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  const now = Date.now(), per = keyed || (API.perMinute ?? 60);
  let h = apiHits.get(ip);
  if (!h || now - h.start > 60e3) { h = { start: now, n: 0 }; apiHits.set(ip, h); }
  if (apiHits.size > 20000) for (const [k, v] of apiHits) if (now - v.start > 60e3) apiHits.delete(k);
  return ++h.n > per;
}
const num = (v, n = 8) => (v == null || !isFinite(v) ? null : Number(Number(v).toPrecision(n)));
// One coin in the API's plain shape: every figure in US dollars, and where each number came from.
function v1Coin(c, dec) {
  const d = dec && dec.coins && dec.coins[c.id];
  return {
    id: c.isXbt ? 'xbt' : c.id, name: c.name, symbol: String(c.symbol || '').toUpperCase(), rank: c.rank ?? null,
    price_usd: num(c.current_price), market_cap_usd: c.market_cap != null ? Math.round(c.market_cap) : null,
    fully_diluted_valuation_usd: c.fully_diluted_valuation != null ? Math.round(c.fully_diluted_valuation) : null,
    volume_24h_usd: c.total_volume != null ? Math.round(c.total_volume) : null,
    change_1h_pct: num(c.price_change_percentage_1h_in_currency, 4), change_24h_pct: num(c.price_change_percentage_24h_in_currency, 4), change_7d_pct: num(c.price_change_percentage_7d_in_currency, 4),
    circulating_supply: num(c.circulating_supply, 12), total_supply: num(c.total_supply, 12), max_supply: num(c.max_supply, 12),
    decentralization_score: d ? d.total : null,
    sources: { price: c.live || c.priceSource || null, supply: c.supplySource || null, volume: c.volumeSource || null },
    url: SITE_URL + (c.isXbt ? '/xbt' : '/coin/' + c.id),
  };
}
// Every coin on the site (the top coins and the listed ones), with live prices, biggest first.
function v1Coins() {
  const snap = liveSnapshot(), dec = decentralizationLive(), seen = new Set(), out = [];
  const listedLive = (c) => { const p = livePrice(c.id); if (!p || !(c.current_price > 0)) return c; const k = p / c.current_price; return { ...c, current_price: p, live: live.prices[c.id].src, market_cap: c.market_cap != null ? c.market_cap * k : null, fully_diluted_valuation: c.fully_diluted_valuation != null ? c.fully_diluted_valuation * k : null }; };
  for (const c of [...(snap.coins || []), ...(snapshot.listed || []).filter((c) => !c.tokenized && !c.unlisted).map(listedLive)]) {
    if (!c || seen.has(c.id) || c.tokenized || c.unlisted) continue;
    seen.add(c.id); out.push(v1Coin(c, dec));
  }
  return out.sort((a, b) => (b.market_cap_usd || 0) - (a.market_cap_usd || 0));
}
function serveV1(req, res, url) {
  if (apiLimited(req)) { res.setHeader('retry-after', '60'); return send(res, 429, { error: `Too many requests: the free limit is ${API.perMinute ?? 60} a minute. Wait a minute and try again.` }); }
  if (snapshot.status !== 'ok') return send(res, 503, { error: 'TrueCap is starting up. Try again in a minute.' });
  const p = url.pathname.replace(/\/+$/, ''), q = url.searchParams;
  const wrap = (data) => ({ updated_at: new Date(snapshot.updatedAt || Date.now()).toISOString(), source: SITE_URL, data });
  if (p === '/api/v1/coins') {
    let list = v1Coins();
    const ids = (q.get('ids') || '').toLowerCase().split(',').map((x) => x.trim()).filter(Boolean);
    const syms = (q.get('symbols') || '').toUpperCase().split(',').map((x) => x.trim()).filter(Boolean);
    if (ids.length) list = list.filter((c) => ids.includes(c.id));
    if (syms.length) list = list.filter((c) => syms.includes(c.symbol));
    const limit = Math.min(1000, Math.max(1, Number(q.get('limit')) || 100)), page = Math.max(1, Number(q.get('page')) || 1);
    return send(res, 200, { ...wrap(list.slice((page - 1) * limit, page * limit)), total: list.length, page, limit });
  }
  const one = p.match(/^\/api\/v1\/coins\/([a-z0-9-]+)$/);
  if (one) { const c = v1Coins().find((x) => x.id === one[1] || (one[1] === (config.xbt && config.xbt.id) && x.id === 'xbt')); return c ? send(res, 200, wrap(c)) : send(res, 404, { error: 'No coin with that id. See /api/v1/coins for every id.' }); }
  if (p === '/api/v1/global') {
    const g = liveSnapshot().global || {};
    return send(res, 200, wrap({ total_market_cap_usd: Math.round(g.totalMarketCap || 0), total_volume_24h_usd: Math.round(g.totalVolume || 0), market_cap_change_24h_pct: num(g.change24h, 4),
      coins: v1Coins().length, dominance_pct: { [String(g.btcLabel || 'SPM').toUpperCase()]: num(g.btcDominance, 4), ETH: num(g.ethDominance, 4), XBT: num(g.xbtDominance, 4) },
      volume_by_exchange_usd: Object.fromEntries(((g.volumeBreakdown && g.volumeBreakdown.exchanges) || []).map((e) => [e.name, e.volume])), dex_volume_24h_usd: g.volumeBreakdown ? g.volumeBreakdown.dex : null }));
  }
  if (p === '/api/v1/xbt') {
    const x = liveSnapshot().xbt || {};
    return send(res, 200, wrap({ ...v1Coin({ ...(x.coin || {}), isXbt: true }, decentralizationLive()), supply_block_height: x.supply ? x.supply.height : null,
      markets: (x.markets || []).map((m) => ({ exchange: m.exchange, pair: m.pair, price_usd: num(m.priceUsd ?? m.last), volume_24h_usd: m.volumeUsd != null ? Math.round(m.volumeUsd) : null, counted_in_price: !m.excluded, url: m.url || null })) }));
  }
  if (p === '/api/v1/xbt/history') { const days = Math.min(35, Math.max(1, Number(q.get('days')) || 7)), since = Date.now() - days * 864e5; return send(res, 200, wrap(history.filter((h) => h.t >= since))); }
  if (p === '/api/v1/fx') { const f = fx ? fx.get() : {}; return send(res, 200, wrap({ base: 'USD', date: f.date || null, source: f.source || null, rates: f.rates || {} })); }
  if (p === '/api/v1/trending') return send(res, 200, wrap(trending()));
  if (p === '/api/v1/categories') return send(res, 200, wrap(CATS.map((k) => { const x = catSummary(k.slug); return { slug: k.slug, name: k.name, coins: x.count, market_cap_usd: Math.round(x.cap), change_24h_pct: num(x.change, 4), volume_24h_usd: Math.round(x.vol), url: SITE_URL + '/category/' + k.slug }; })));
  { const m = p.match(/^\/api\/v1\/categories\/([a-z0-9-]+)$/); if (m) { if (!CATS.some((k) => k.slug === m[1])) return send(res, 404, { error: 'No such category. See /api/v1/categories.' }); return send(res, 200, wrap(categoryRows(m[1]))); } }
  if (p === '/api/v1/exchanges') { const e = exchangeRows(); return send(res, 200, wrap(e.rows.map((r) => ({ id: r.key, name: r.name, volume_24h_usd: r.left ? null : Math.round(r.volume), coins: r.coins, trading_vs_order_books: r.turnover, reported_24h_usd: Math.round(r.reported || 0), reserves_usd: r.check && r.check.reserves ? r.check.reserves : null, trading_vs_reserves: r.check && r.check.reserves ? +r.check.ratio.toFixed(3) : null, reserves_limit: r.check && r.check.reserves ? r.check.limit : null, counted: !r.left, left_out_reason: r.left || null })))); }
  if (p === '/api/v1/decentralization') return send(res, 200, wrap(decentralizationLive()));
  if (p === '/api/v1/differences') return send(res, 200, wrap(differences()));
  return send(res, 404, { error: 'Unknown API address. See ' + SITE_URL + '/developers' });
}

// ---------- exchange rates (lib/fx.js): for showing prices in other currencies ----------
const fx = process.argv.includes('--check') ? null : require('./lib/fx')({ fetchImpl, mock: MOCK, file: path.join(DATA_DIR, MOCK ? 'fx-mock.json' : 'fx.json') });

// ---------- trending (home page) ----------
// Newly listed: the first time each coin appeared in TrueCap's list (DATA_DIR/first-seen.json). Coins already
// there when this started (Jan 1, 2027) are marked "before" and never shown as new.
// Trading surges: today's volume against the coin's average over the previous recorded days (at least 3).
// Most viewed: coin pages with the most different visitors today and yesterday (lib/stats.js), shown once
// enough people visit for it to mean something.
const FIRST_FILE = path.join(DATA_DIR, MOCK ? 'first-seen-mock.json' : 'first-seen.json');
let firstSeen = null;
try { firstSeen = JSON.parse(fs.readFileSync(FIRST_FILE, 'utf8')); } catch { firstSeen = null; }
function noteFirstSeen() {
  const all = [...(snapshot.coins || []), ...(snapshot.listed || [])].filter((c) => !c.isXbt && !c.tokenized && !c.unlisted);
  if (all.length < 100) return; // lists still loading
  const baseline = !firstSeen;
  if (baseline) firstSeen = { started: new Date().toISOString(), coins: {} };
  let changed = baseline;
  const now = new Date().toISOString();
  for (const c of all) if (!firstSeen.coins[c.id]) { firstSeen.coins[c.id] = baseline ? 'before' : now; changed = true; }
  if (changed) try { fs.writeFileSync(FIRST_FILE + '.tmp', JSON.stringify(firstSeen)); fs.renameSync(FIRST_FILE + '.tmp', FIRST_FILE); } catch { /* next time */ }
}
let trendCache = { at: 0, data: null };
const trendRow = (c) => ({ id: c.isXbt ? 'xbt' : c.id, name: c.name, symbol: String(c.symbol || '').toUpperCase(), image: c.image, price: num(livePrice(c.id) || c.current_price), change24h: num(c.price_change_percentage_24h_in_currency ?? c.price_change_percentage_24h, 4), path: c.isXbt ? '/xbt' : '/coin/' + c.id });
function trending() {
  if (trendCache.data && Date.now() - trendCache.at < 10 * 60e3) return trendCache.data;
  const all = [...(snapshot.coins || []), ...(snapshot.listed || [])].filter((c) => !c.tokenized && !c.unlisted);
  const byId = Object.fromEntries(all.map((c) => [c.id, c])), byKey = Object.fromEntries(all.map((c) => [ruleKey(c), c]));
  const out = { surging: [], viewed: [] };
  // (A "newly listed" list was removed on Jan 1, 2027; first-seen dates are still recorded in first-seen.json.)
  const days = volumeDays ? volumeDays.last(8).filter((d) => d && d.samples > 0) : [];
  if (days.length >= 4) {
    const vol = (d, k) => { const x = d.coins[k]; return x ? Object.values(x.ex || {}).reduce((a, b) => a + b, 0) + (x.dex || 0) : 0; };
    const rows = [];
    for (const [k, c] of Object.entries(byKey)) {
      const today = vol(days[0], k), prev = days.slice(1).map((d) => vol(d, k)).filter((v) => v > 0);
      if (today < (config.trending && config.trending.minVolumeUsd || 1e6) || prev.length < 3) continue;
      const avg = prev.reduce((a, b) => a + b, 0) / prev.length;
      if (avg > 0 && today / avg >= 2) rows.push({ ...trendRow(c), volume: Math.round(today), vsAverage: +(today / avg).toFixed(1) });
    }
    out.surging = rows.sort((a, b) => b.vsAverage - a.vsAverage).slice(0, 5);
  }
  const v = stats.pageVisitors ? stats.pageVisitors(2) : {};
  const viewed = Object.entries(v).filter(([p, n]) => /^coin-/.test(p) && n >= 3 && byId[p.slice(5)]).sort((a, b) => b[1] - a[1]);
  if (viewed.length >= 5) out.viewed = viewed.slice(0, 5).map(([p, n]) => ({ ...trendRow(byId[p.slice(5)]), visitors: n }));
  trendCache = { at: Date.now(), data: out };
  return out;
}

// ---------- pages built from public/page.html (portfolio, categories, exchanges, converter) ----------
let pageTpl = { at: 0, html: '' };
function renderPage(res, { title, description, path: p, body, script = '', head = '', jsonld, foot = '' }) {
  const fp = path.join(ROOT, 'public', 'page.html');
  try { const m = fs.statSync(fp).mtimeMs; if (m !== pageTpl.at) pageTpl = { at: m, html: fs.readFileSync(fp, 'utf8') }; } catch { return send(res, 500, 'missing page template', 'text/plain'); }
  let html = pageTpl.html.replaceAll('<!--TITLE-->', attr(title)).replaceAll('<!--DESC-->', attr(description)).replaceAll('<!--CANON-->', SITE_URL + p)
    .replace('<!--BODY-->', body).replace('<!--SCRIPT-->', script).replace('<!--FOOT-->', foot)
    .replace('<!--HEAD-->', head + (jsonld ? `<script type="application/ld+json">${JSON.stringify(jsonld).replace(/</g, '\\u003c')}</script>` : ''));
  send(res, 200, html, 'text/html; charset=utf-8');
}
const money = (v, f = 'p') => { // server-side US dollar text, repainted in the visitor's currency by site.js
  if (v == null || !isFinite(v)) return '—';
  const a = Math.abs(v);
  const t = f === 'c' ? '$' + (a >= 1e12 ? (v / 1e12).toFixed(2) + 'T' : a >= 1e9 ? (v / 1e9).toFixed(2) + 'B' : a >= 1e6 ? (v / 1e6).toFixed(2) + 'M' : a >= 1e3 ? (v / 1e3).toFixed(2) + 'K' : v.toFixed(2))
    : f === 'b' ? '$' + Math.round(v).toLocaleString('en-US') : '$' + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: a >= 1 ? 2 : a >= 0.01 ? 4 : 8 });
  return `<span data-usd="${v}" data-f="${f}">${t}</span>`;
};
const pctHtml = (v) => (v == null || !isFinite(v) ? '<span class="muted">—</span>' : `<span class="${v >= 0 ? 'up' : 'down'}">${v >= 0 ? '+' : ''}${Number(v).toFixed(2)}%</span>`);
const listedNow = () => v1Coins(); // every listed coin, live prices, biggest first (the API's shape)

function serveAccountPage(res) {
  fs.readFile(path.join(ROOT, 'public', 'tpl', 'account.html'), 'utf8', (err, t) => {
    if (err) return send(res, 404, 'not found', 'text/plain');
    const [body, script] = t.split('<!--SPLIT-->');
    renderPage(res, { title: 'Sign in | TrueCap', description: 'Sign in to TrueCap with a one-time code sent to your email. No password.', path: '/account', body, script, head: '<meta name="robots" content="noindex">' });
  });
}
function servePortfolio(res) {
  fs.readFile(path.join(ROOT, 'public', 'tpl', 'portfolio.html'), 'utf8', (err, t) => {
    if (err) return send(res, 404, 'not found', 'text/plain');
    const [body, script] = t.split('<!--SPLIT-->');
    renderPage(res, { title: 'Crypto portfolio tracker, free and private | TrueCap', description: 'Track your crypto holdings, profit and loss, and set price alerts at TrueCap\'s prices. No account: everything stays in your browser.', path: '/portfolio', body, script });
  });
}

// Categories
const { CATS, buildCategories } = require('./lib/categories');
let catCache = { at: 0, map: null, info: null };
// Rebuilt every 10 minutes: coin-info.json's labels, plus coins with their own blockchain (decentralization
// scores), stablecoins (DefiLlama's list, through the supply check) and each token's main chain (contract check).
function categoryMap() {
  const info = coinInfoFile();
  if (catCache.map && catCache.info === info && Date.now() - catCache.at < 10 * 60e3) return catCache.map;
  const dec = decentralization(), home = {}, stable = [];
  if (tokenCheck) for (const [id, r] of Object.entries(tokenCheck.all())) if (r.chain) home[id] = r.chain;
  if (ownSupply) for (const [id, f] of Object.entries(ownSupply.all())) if (f.stable) stable.push(id);
  catCache = { info, at: Date.now(), map: buildCategories(info, { ownChain: Object.keys((dec && dec.coins) || {}), stable, home }) };
  return catCache.map;
}
function categoryRows(slug) {
  const ids = categoryMap().get(slug) || new Set();
  return listedNow().filter((c) => ids.has(c.id) || (c.id === 'xbt' && ids.has((config.xbt && config.xbt.id) || 'bitcoin-blake2b')));
}
function catSummary(slug) {
  const rows = categoryRows(slug), cap = rows.reduce((t, c) => t + (c.market_cap_usd || 0), 0);
  const prev = rows.reduce((t, c) => t + (c.market_cap_usd && c.change_24h_pct != null ? c.market_cap_usd / (1 + c.change_24h_pct / 100) : c.market_cap_usd || 0), 0);
  return { count: rows.length, cap, change: prev ? ((cap - prev) / prev) * 100 : null, vol: rows.reduce((t, c) => t + (c.volume_24h_usd || 0), 0), top: rows.slice(0, 3) };
}
const coinTable = (rows) => `<div class="tw"><table><thead><tr><th>#</th><th class="l">Coin</th><th>Price</th><th>24h</th><th>7d</th><th>Market cap</th><th>Volume (24h)</th><th title="TrueCap decentralization score">Decentr.</th></tr></thead><tbody>${rows.map((c, i) => `<tr><td>${i + 1}</td><td class="l"><a href="${attr(c.url.replace(SITE_URL, ''))}"><b>${attr(c.name)}</b> <small>${attr(c.symbol)}</small></a></td><td>${money(c.price_usd)}</td><td>${pctHtml(c.change_24h_pct)}</td><td>${pctHtml(c.change_7d_pct)}</td><td>${money(c.market_cap_usd, 'c')}</td><td>${money(c.volume_24h_usd, 'c')}</td><td>${c.decentralization_score ?? '<span class="muted">—</span>'}</td></tr>`).join('')}</tbody></table></div>`;
function serveCategories(res) {
  const list = CATS.map((k) => ({ k, s: catSummary(k.slug) })).filter((x) => x.s.count >= 3).sort((a, b) => b.s.cap - a.s.cap);
  const body = `<h1>Crypto categories</h1><p class="lead">Coins grouped by what they do, with each group's total market cap. A coin can be in more than one group. Groups come from TrueCap's own description of each coin.</p>
  <div class="tw"><table><thead><tr><th class="l">Category</th><th>Coins</th><th>Market cap</th><th>24h</th><th>Volume (24h)</th><th class="l">Biggest</th></tr></thead><tbody>${list.map(({ k, s }) => `<tr><td class="l"><a href="/category/${k.slug}"><b>${attr(k.name)}</b></a></td><td>${s.count}</td><td>${money(s.cap, 'c')}</td><td>${pctHtml(s.change)}</td><td>${money(s.vol, 'c')}</td><td class="l src">${s.top.map((c) => attr(c.name)).join(', ')}</td></tr>`).join('')}</tbody></table></div>`;
  renderPage(res, { title: 'Crypto categories by market cap: DeFi, AI, meme coins and more | TrueCap', description: `${list.length} crypto categories ranked by market cap, including DeFi, Layer 1s, stablecoins, AI and meme coins, at TrueCap's prices.`, path: '/categories', body });
}
function serveCategory(res, slug) {
  const k = CATS.find((c) => c.slug === slug);
  if (!k) return send(res, 404, 'No such category', 'text/plain');
  const rows = categoryRows(slug), s = catSummary(slug);
  const body = `<p class="muted" style="margin-top:24px"><a href="/categories">Categories</a> ›</p><h1 style="margin-top:4px">${attr(k.name)}</h1><p class="lead">${attr(k.about)}</p>
  <div><div class="card"><span class="muted">Market cap</span><b>${money(s.cap, 'c')}</b></div><div class="card"><span class="muted">24h</span><b>${pctHtml(s.change)}</b></div><div class="card"><span class="muted">Coins</span><b>${s.count}</b></div></div>
  ${coinTable(rows)}<p class="muted" style="font-size:13px">See something in the wrong group? Use "Suggest a correction" on the coin's page.</p>`;
  renderPage(res, { title: `${k.name}: prices and market caps | TrueCap`, description: `${s.count} ${k.name.toLowerCase()} coins by market cap. ${k.about}`, path: '/category/' + slug, body,
    jsonld: { '@context': 'https://schema.org', '@type': 'ItemList', name: k.name, itemListElement: rows.slice(0, 50).map((c, i) => ({ '@type': 'ListItem', position: i + 1, name: c.name, url: c.url })) } });
}

// Exchanges: TrueCap's own volume count per exchange, with the exchange check's verdict. Referral links
// (config.referrals) are off until switched on; when on, they're marked as sponsored links.
const REF = config.referrals || {};
function exchangeRows() {
  const v = volume && volume.get(), rep = depth && depth.report(trustedExchanges()), skips = volumeSkips(), chks = exchangeChecks();
  const chk = Object.fromEntries(((rep && rep.exchanges) || []).map((e) => [e.key, e]));
  const coinsOn = {};
  for (const m of Object.values((v && v.coinExchanges) || {})) for (const [k, usd] of Object.entries(m)) if (usd >= 1000) coinsOn[k] = (coinsOn[k] || 0) + 1;
  const rows = ((v && v.exchanges) || []).map((e) => ({ key: e.key, name: e.name, ok: e.ok, volume: e.volume || 0, coins: coinsOn[e.key] || 0, turnover: chk[e.key] ? chk[e.key].turnoverVsTypical : null, left: skips[e.key] || e.leftOutOfCount || null, reported: e.reported || 0, check: chks[e.key] || null }));
  const total = rows.reduce((t, r) => t + (r.left ? 0 : r.volume), 0);
  return { rows: rows.sort((a, b) => (a.left || !a.ok ? 1 : 0) - (b.left || !b.ok ? 1 : 0) || b.volume - a.volume), total, at: v && v.at };
}
function serveExchanges(res) {
  const { rows, total } = exchangeRows();
  const link = (r) => { const f = !r.left && growth.referral(r.key, 'exchanges'); return f ? `<a href="${attr(f.url)}" rel="sponsored noopener" target="_blank"><b>${attr(r.name)}</b></a> <small class="muted">(referral link)</small>${f.perk ? `<br><small>${attr(f.perk)}</small>` : ''}` : `<b>${attr(r.name)}</b>`; }; // never for an exchange the check leaves out
  const ps = pairSkips();
  const ratio = (c) => !c ? '—' : c.reserves ? `${c.ratio >= 10 ? Math.round(c.ratio) : c.ratio.toFixed(2)}×` : c.visits ? `<span class="muted" title="Reported daily trading per monthly website visit">$${Math.round(c.perVisit).toLocaleString('en-US')}/visit</span>` : '—';
  const verdict0 = (r) => {
    const c = r.check;
    if (!r.ok) return '<span class="muted">Data not loading right now</span>';
    if (r.left) return `<span class="down">Left out</span> <small class="muted">${attr(String(r.left).replace(/^left out by hand: /, '').replace(/ \((reserves|traffic) check\)$/, ''))}</small>`;
    if (!c) return '<span class="muted">Not checked yet</span>';
    if (c.reserves) return `<span class="up">Passes the reserves check</span>${c.thin ? ' <small class="muted">(reserves barely tracked)</small>' : ''}`;
    if (c.visits) return '<span>Reserves not published</span> <small class="muted">traffic looks normal</small>';
    return '<span class="muted">Reserves not published</span>';
  };
  const verdict = (r) => (ps[r.key] && !r.left ? `<small class="down">${Object.keys(ps[r.key]).join(', ')} left out (inflated)</small> ` : '') + verdict0(r);
  const body = `<h1>Crypto exchanges ranked by real volume</h1><p class="lead">The exchanges TrueCap reads, ranked by the trading TrueCap counts on them in the last 24 hours. An exchange can't honestly trade many times everything it holds every day, so TrueCap compares each exchange's reported trading with its reserves (the coins in its known wallets). One that reports more than its reserves every day is left out of TrueCap's volume and prices. Every 30 minutes TrueCap also compares each coin's trading with the orders waiting on each exchange's books: a single market far out of line (for example one exchange's BTC/USDT) is left out on its own, and the rest of that exchange still counts.</p><div class="box"><b>Not your keys, not your coins.</b> Every exchange here holds your coins for you (it's custodial), including ones that don't ask for ID. Use them to buy and sell, then withdraw to a wallet where you control the keys as soon as you can.</div>
  <div class="tw"><table><thead><tr><th>#</th><th class="l">Exchange</th><th>Volume counted (24h)</th><th>Share</th><th>Coins traded</th><th title="The coins in the exchange's known wallets, from DefiLlama">Reserves</th><th title="Reported daily trading divided by reserves (1× = trades everything it holds once a day)">Trading ÷ reserves</th><th class="l">Verdict</th></tr></thead><tbody>${rows.map((r, i) => `<tr><td>${i + 1}</td><td class="l">${link(r)}</td><td>${r.left ? `<span class="muted">not counted</span>${r.reported ? `<br><small class="muted">reports ${money(r.reported, 'c')}</small>` : ''}` : money(r.volume, 'c')}</td><td>${!r.left && total ? ((r.volume / total) * 100).toFixed(1) + '%' : '—'}</td><td>${r.coins || '—'}</td><td>${r.check && r.check.reserves ? money(r.check.reserves, 'c') : '<span class="muted">not published</span>'}</td><td>${ratio(r.check)}</td><td class="l src">${verdict(r)}</td></tr>`).join('')}</tbody></table></div>
  <h2>How to read this</h2><ul><li><b>Volume counted</b> is TrueCap's own count from each exchange's full price list, in US dollars, for the coins TrueCap lists.</li><li><b>Reserves</b> are the coins in each exchange's known wallets, from <a href="https://defillama.com/cexs" rel="noopener" target="_blank">DefiLlama</a>, updated every 6 hours.</li><li><b>Trading ÷ reserves</b>: how many times over an exchange would trade everything it holds in a day. The biggest, best-known exchanges are well under 0.5×. The limit is ${RES.maxTimes ?? 1}×. Where DefiLlama tracks less than $${((RES.thinUsd ?? 25e6) / 1e6).toFixed(0)}M, its figure is probably incomplete (for example coins on blockchains it doesn't read), so the limit there is ${RES.thinMaxTimes ?? 20}×.</li><li><b>Reserves not published</b>: TrueCap compares reported trading with the exchange's website traffic instead. One reporting more than $${(RES.maxPerVisitUsd ?? 1000).toLocaleString('en-US')} a day per monthly visit is left out.</li><li>Decentralized exchanges (Uniswap, THORChain, Hyperliquid and others) are counted separately, pool by pool. See <a href="/how-it-works">how it works</a> and the <a href="/volume-report">fake volume report</a>.</li></ul>`;
  renderPage(res, { title: 'Crypto exchanges ranked by real trading volume | TrueCap', description: 'Crypto exchanges ranked by the trading volume TrueCap can verify, with each exchange\'s reported trading checked against its reserves.', path: '/exchanges', body,
    foot: REF.enabled ? ' · Some exchange links are referral links: TrueCap may earn a fee if you sign up. They never affect rankings or data, and exchanges the check leaves out never get one.' : '' });
}

// Converter: /convert (pick any two) and /convert/<coin>-to-<currency> pages for search engines.
function convFind(slug) {
  const all = listedNow();
  return all.find((c) => c.id === slug) || all.find((c) => c.symbol.toLowerCase() === slug) || null;
}
function serveConvert(res, pair) {
  const fxs = fx ? fx.get().rates : {};
  let coin = null, cur = 'USD', amount = 1;
  if (pair) {
    const m = pair.toLowerCase().match(/^([a-z0-9-]+?)-to-([a-z]{3})$/);
    if (!m) return send(res, 404, 'Use /convert/<coin>-to-<currency>, for example /convert/xbt-to-usd', 'text/plain');
    coin = convFind(m[1]); cur = m[2].toUpperCase();
    if (!coin || (cur !== 'USD' && !fxs[cur])) return send(res, 404, 'Unknown coin or currency', 'text/plain');
  }
  const rate = cur === 'USD' ? 1 : fxs[cur];
  const coins = listedNow().slice(0, 1000);
  const answer = coin ? `<p class="big" style="font-size:22px;margin:6px 0 18px"><b>1 ${attr(coin.symbol)} = ${(coin.price_usd * rate).toLocaleString('en-US', { minimumFractionDigits: coin.price_usd * rate >= 1 ? 2 : 0, maximumFractionDigits: coin.price_usd * rate >= 1 ? 2 : 8 })} ${cur}</b> <span class="muted" style="font-size:14px">(${pctHtml(coin.change_24h_pct)} in 24h)</span></p>` : '';
  const title = coin ? `${coin.symbol} to ${cur}: convert ${coin.name} to ${cur} | TrueCap` : 'Crypto converter: convert any coin to dollars, euros and more | TrueCap';
  const curOpts = ['USD', ...Object.keys(fxs).sort()];
  const body = `<h1>${coin ? `Convert ${attr(coin.name)} (${attr(coin.symbol)}) to ${cur}` : 'Crypto converter'}</h1>${answer}
  <div class="box" id="conv"><div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center">
    <input class="f" id="c-amt" type="number" step="any" value="${amount}" style="width:140px">
    <select class="f" id="c-from">${coins.map((c) => `<option value="${attr(c.id)}"${coin && c.id === coin.id ? ' selected' : ''}>${attr(c.name)} (${attr(c.symbol)})</option>`).join('')}</select>
    <button class="btn" id="c-swap" type="button" title="Swap">⇄</button>
    <select class="f" id="c-to"><optgroup label="Currencies">${curOpts.map((c) => `<option value="fiat:${c}"${c === cur ? ' selected' : ''}>${c}</option>`).join('')}</optgroup><optgroup label="Coins">${coins.slice(0, 300).map((c) => `<option value="${attr(c.id)}">${attr(c.name)} (${attr(c.symbol)})</option>`).join('')}</optgroup></select>
  </div><p id="c-out" style="font-size:20px;margin:14px 0 0"></p><p class="muted" style="font-size:13px;margin:6px 0 0">Coin prices: TrueCap's live prices. Currency rates: the European Central Bank's daily reference rates${fx && fx.get().date ? ` (${fx.get().date})` : ''}.</p></div>
  ${coin ? `<h2>${attr(coin.symbol)} to ${cur} at a glance</h2><div class="tw"><table><thead><tr><th class="l">${attr(coin.symbol)}</th><th>${cur}</th></tr></thead><tbody>${[0.01, 0.1, 1, 5, 10, 50, 100, 1000].map((n) => `<tr><td class="l">${n} ${attr(coin.symbol)}</td><td>${(n * coin.price_usd * rate).toLocaleString('en-US', { minimumFractionDigits: n * coin.price_usd * rate >= 1 ? 2 : 0, maximumFractionDigits: n * coin.price_usd * rate >= 1 ? 2 : 8 })} ${cur}</td></tr>`).join('')}</tbody></table></div><p><a href="${attr(coin.url.replace(SITE_URL, ''))}">${attr(coin.name)} price, chart and details →</a></p>` : ''}
  <h2>Popular conversions</h2><p>${['xbt', 'ethereum', 'monero', 'solana', 'ripple', 'dogecoin', 'litecoin', 'cardano'].map((id) => coins.find((c) => c.id === id)).filter(Boolean).flatMap((c) => ['usd', 'eur'].map((k) => `<a href="/convert/${c.id}-to-${k}">${attr(c.symbol)} to ${k.toUpperCase()}</a>`)).join(' · ')}</p>`;
  const script = `<script>(function(){const P=${JSON.stringify(Object.fromEntries(coins.map((c) => [c.id, [c.symbol, c.price_usd]])))};const F=${JSON.stringify({ USD: 1, ...fxs })};const $=(s)=>document.querySelector(s);
  function val(v){if(v.startsWith('fiat:')){const k=v.slice(5);return [k,1/F[k]]}const c=P[v];return c?[c[0],c[1]]:[v,null]}
  function calc(){const a=Number($('#c-amt').value)||0,f=val($('#c-from').value),t=val($('#c-to').value);if(!f[1]||!t[1]){$('#c-out').textContent='';return}const r=a*f[1]/t[1];$('#c-out').innerHTML='<b>'+a.toLocaleString('en-US')+' '+f[0]+' = '+r.toLocaleString('en-US',{maximumFractionDigits:r>=1?4:10})+' '+t[0]+'</b>'}
  ['#c-amt','#c-from','#c-to'].forEach((s)=>$(s).addEventListener('input',calc));
  $('#c-swap').onclick=()=>{const f=$('#c-from'),t=$('#c-to');const fv=f.value,tv=t.value;if(tv.startsWith('fiat:')){const o=[...f.options].find((x)=>x.value===tv);if(!o)f.insertAdjacentHTML('beforeend','<option value="'+tv+'">'+tv.slice(5)+'</option>')}if(![...t.options].some((x)=>x.value===fv))t.insertAdjacentHTML('beforeend','<option value="'+fv+'">'+P[fv][0]+'</option>');f.value=tv;t.value=fv;calc()};calc()})();</script>`;
  renderPage(res, { title, description: coin ? `Convert ${coin.name} (${coin.symbol}) to ${cur} at TrueCap's live price: 1 ${coin.symbol} = ${(coin.price_usd * rate).toLocaleString('en-US', { maximumFractionDigits: 8 })} ${cur}.` : 'Convert any cryptocurrency to US dollars, euros, pounds and 20 other currencies, or to another coin, at TrueCap\'s live prices.', path: pair ? '/convert/' + pair.toLowerCase() : '/convert', body, script });
}

// ---------- per-coin detail (fetched from CoinGecko only when a coin page is opened) ----------
const cache = new Map(); // key -> { at, ttl, data }
async function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.data;
  try {
    const data = await fn();
    cache.set(key, { at: Date.now(), data });
    return data;
  } catch (e) {
    if (hit) return hit.data; // CoinGecko busy: fall back to the last copy we had
    throw e;
  }
}

async function coinDetail(id) {
  const cg = config.coingecko.base;
  return cached('coin:' + id, 10 * 60e3, async () => {
    const d = await getJson(`${cg}/coins/${encodeURIComponent(id)}?localization=false&tickers=true&market_data=true&community_data=false&developer_data=false&sparkline=false`);
    const md = d.market_data || {};
    const vs = config.vsCurrency;
    const tickers = (d.tickers || [])
      .filter((t) => !t.is_stale && !t.is_anomaly && t.converted_last && t.converted_volume)
      .map((t) => ({
        exchange: t.market && t.market.name, pair: `${t.base}/${t.target}`,
        priceUsd: t.converted_last.usd, volumeUsd: t.converted_volume.usd,
        trust: t.trust_score, url: t.trade_url,
      }))
      .sort((a, b) => b.volumeUsd - a.volumeUsd)
      .slice(0, 25);
    return {
      id: d.id, name: (config.nameOverrides || {})[d.id] || d.name, symbol: (config.symbolOverrides || {})[d.id] || d.symbol,
      description: (config.descriptionOverrides || {})[d.id] || ((d.description && d.description.en) || '').replace(/<[^>]+>/g, '').trim(),
      homepage: ((d.links && d.links.homepage) || []).filter(Boolean)[0] || null,
      explorers: ((d.links && d.links.blockchain_site) || []).filter(Boolean).slice(0, 3),
      categories: (d.categories || []).filter(Boolean).slice(0, 4),
      genesis: d.genesis_date || null,
      ath: md.ath && md.ath[vs], athDate: md.ath_date && md.ath_date[vs], athChange: md.ath_change_percentage && md.ath_change_percentage[vs],
      atl: md.atl && md.atl[vs], atlDate: md.atl_date && md.atl_date[vs], atlChange: md.atl_change_percentage && md.atl_change_percentage[vs],
      high24: md.high_24h && md.high_24h[vs], low24: md.low_24h && md.low_24h[vs],
      change30d: md.price_change_percentage_30d, change1y: md.price_change_percentage_1y,
      tickers,
    };
  });
}

async function coinChart(id, days) {
  const cg = config.coingecko.base;
  return cached(`chart:${id}:${days}`, days <= 1 ? 5 * 60e3 : 15 * 60e3, async () => {
    const d = await getJson(`${cg}/coins/${encodeURIComponent(id)}/market_chart?vs_currency=${config.vsCurrency}&days=${days}`);
    const caps = d.market_caps || [];
    return (d.prices || []).map(([t, price], i) => ({ t, price, cap: caps[i] ? caps[i][1] : undefined }));
  });
}

// ---------- candles (OHLC) for the advanced chart ----------
// XBT candles. Intraday candles (5m to 4h) are built from TrueCap's own price
// log, which follows the live, volume-weighted price across the active exchanges.
// Daily candles come from xbt.live's daily reference price (config.xbt.candles.dailyUrl),
// with today's candle from the price log.
const IV = { '1m': 6e4, '5m': 3e5, '15m': 9e5, '30m': 18e5, '1h': 36e5, '4h': 4 * 36e5, '1d': 864e5 };
function candlesFromHistory(ms, since = 0) {
  const out = [];
  for (const p of history) {
    if (p.t < since || !(p.price > 0)) continue;
    const t = Math.floor(p.t / ms) * ms;
    const o = p.o ?? p.price, h = p.h ?? p.price, l = p.l ?? p.price, c = p.price;
    const last = out[out.length - 1];
    if (last && last.t === t) { last.h = Math.max(last.h, h); last.l = Math.min(last.l, l); last.c = c; }
    else out.push({ t, o, h, l, c });
  }
  return out;
}

async function xbtDaily() {
  const url = config.xbt.candles && config.xbt.candles.dailyUrl;
  let ref = [];
  if (url && !MOCK) {
    try {
      ref = await cached('xbt:daily', 60 * 60e3, async () => {
        const j = await getJson(url);
        return (j.data || []).map((d) => ({
          t: Date.parse(d.date + 'T00:00:00Z'), o: d.open_usd, h: d.high_usd, l: d.low_usd, c: d.close_usd, v: d.volume_usd,
        })).filter((k) => k.c > 0);
      });
    } catch (e) { console.log('xbt.live daily prices unavailable: ' + e.message); }
  }
  const lastRef = ref.length ? ref[ref.length - 1].t : 0;
  const own = candlesFromHistory(864e5, lastRef + 864e5);
  return [...ref, ...own].sort((a, b) => a.t - b.t);
}

async function xbtCandles(interval) {
  const id = config.xbt.id, now = Date.now();
  if (interval === '1w') return groupCandles(await xbtDaily(), '1w');
  if (interval === '1d') return xbtDaily();
  if (interval === '1m') return coinHistory.minuteCandles(id, now - 1440 * 6e4); // recorded since this version started
  const ms = IV[interval] || 36e5;
  // 5m–30m from the detailed last 8 days of the log; older entries are hourly.
  if (ms < 36e5) return candlesFromHistory(ms, now - 8 * 864e5);
  // 1h / 4h: TrueCap's stored hourly candles, with the older log before they start.
  const win = (CHARTS.windows || {})[interval] || 10000;
  const own = coinHistory.series(id, interval, now - win * ms);
  const first = own.length ? own[0].t : Infinity;
  return [...candlesFromHistory(ms, now - win * ms).filter((k) => k.t < first), ...own];
}
// Volume for XBT's intraday candles (since Jan 1, 2027): NonKYC's XBT/USDT market, in XBT. 5m to 4h from
// NonKYC's own candles (its last 2,000 of each size); 1m from the trades TrueCap receives live from NonKYC
// (since the server started). NonKYC is where most XBT trading happens, so this is its volume, not all markets'.
const NK_RES = { '5m': 5, '15m': 15, '30m': 30, '1h': 60, '4h': 240 };
async function nkVolumes(interval) {
  if (interval === '1m') return (live && live.nkMinutes && live.nkMinutes()) || {};
  const res = NK_RES[interval]; if (!res || MOCK) return {};
  try {
    return await cached('nkvol:' + interval, 60e3, async () => {
      const j = await getJson(`https://api.nonkyc.io/api/v2/market/candles?symbol=XBT%2FUSDT&resolution=${res}&countBack=2000&firstDataRequest=1`);
      return Object.fromEntries((j.bars || []).filter((b) => b.time > 0).map((b) => [b.time, Number(b.volume) || 0]));
    });
  } catch (e) { return {}; }
}
// XBT chart in the same shape as other coins' (/api/candles/<id>).
async function xbtChart(interval) {
  let list = await xbtCandles(interval);
  const nkv = interval === '1d' || interval === '1w' ? null : await nkVolumes(interval);
  const withNk = nkv && Object.keys(nkv).length > 0;
  if (withNk) list = list.map((k) => (nkv[k.t] != null ? { ...k, v: nkv[k.t] } : interval === '1m' && k.t >= Math.min(...Object.keys(nkv).map(Number)) ? { ...k, v: 0 } : k));
  const p = livePrice(config.xbt.id) || (snapshot.xbt && snapshot.xbt.coin && snapshot.xbt.coin.current_price);
  if (p > 0 && list.length) { // the newest candle follows the live blended price
    const step = interval === '1w' ? 7 * 864e5 : IV[interval];
    const last = list[list.length - 1], bucket = interval === '1w' ? groupCandles([{ t: Date.now(), o: p, h: p, l: p, c: p }], '1w')[0].t : Math.floor(Date.now() / step) * step;
    if (last.t === bucket) list[list.length - 1] = { ...last, h: Math.max(last.h, p), l: Math.min(last.l, p), c: p };
    else if (last.t < bucket) list.push({ t: bucket, o: last.c, h: Math.max(last.c, p), l: Math.min(last.c, p), c: p });
  }
  const daily = interval === '1d' || interval === '1w';
  return {
    candles: list,
    source: { exchange: daily ? 'TrueCap' : withNk ? 'NonKYC' : 'TrueCap', pair: 'XBT blended price', volumeUnit: daily ? 'USD' : withNk ? 'XBT' : '' },
    note: (daily ? 'Daily candles from xbt.live\'s reference price, with volume across XBT markets.' : interval === '1m' ? 'Built from TrueCap\'s live blended price, recorded since this version started.' : 'Built from TrueCap\'s blended price across the XBT markets.') + (withNk ? ' Volume: NonKYC\'s XBT/USDT market (where most XBT trades), in XBT.' : ''),
  };
}
const CHART_INTERVALS = ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w'];
async function candlesFor(id, interval) {
  if (!CHART_INTERVALS.includes(interval)) interval = '1h';
  const isXbt = id === config.xbt.id || id === 'xbt';
  const lc = !isXbt && listed && listed.get(id);
  const r = isXbt ? await xbtChart(interval) : lc ? await listed.candles(id, interval) : charts ? await charts.chart(id, interval) : { candles: [], unavailable: 'Charts are off.' };
  const hasExchange = isXbt || (!lc && charts && charts.chartExchange(id));
  // Candles go out as plain lists [time, open, high, low, close, volume] to keep the download small.
  const sig = (v, n) => (v == null || !isFinite(v) ? null : Number(v.toPrecision(n)));
  return {
    interval, ...r,
    candles: r.candles.map((k) => [k.t, sig(k.o, 8), sig(k.h, 8), sig(k.l, 8), sig(k.c, 8), sig(k.v, 5)]),
    format: ['t', 'o', 'h', 'l', 'c', 'v'],
    hasVolume: r.candles.some((k) => k.v != null && k.v > 0),
    available: r.available || (hasExchange ? CHART_INTERVALS : ['1h', '4h', '1d', '1w']),
  };
}

async function coinOhlc(id, days) {
  const cg = config.coingecko.base;
  return cached(`ohlc:${id}:${days}`, 10 * 60e3, async () => {
    const d = await getJson(`${cg}/coins/${encodeURIComponent(id)}/ohlc?vs_currency=${config.vsCurrency}&days=${days}`);
    return (Array.isArray(d) ? d : []).map(([t, o, h, l, c]) => ({ t, o, h, l, c }));
  });
}

// All-time high/low and the 30-day / 1-year change from TrueCap's own price history:
// hourly closes where TrueCap has them, daily closes before that (closes, not candle wicks,
// so a momentary spike on one exchange can't become an all-time high).
// Used when that history reaches back past CoinGecko's all-time high/low date (or TrueCap
// has at least two years and CoinGecko has none); otherwise CoinGecko's values stay.
function longStats(id, price) {
  const DAY = 864e5, now = Date.now();
  const daily = coinHistory.series(id, '1d', 0);
  if (daily.length < 30 || !(price > 0)) return null;
  const hourly = coinHistory.series(id, '1h', 0);
  const firstHour = hourly.length ? hourly[0].t : Infinity;
  let hi = { v: price, t: now }, lo = { v: price, t: now };
  const see = (v, t) => { if (!(v > 0)) return; if (v > hi.v) hi = { v, t }; if (v < lo.v) lo = { v, t }; };
  for (const k of daily) if (k.t + DAY <= firstHour) see(k.c, k.t);
  for (const k of hourly) see(k.c, k.t);
  const closeAt = (t) => { let best = null; for (const k of daily) { if (k.t > t) break; best = k; } return best && t - best.t < 3 * DAY ? best.c : null; };
  const c30 = closeAt(now - 30 * DAY), c1y = closeAt(now - 365 * DAY);
  return {
    since: daily[0].t,
    ath: hi.v, athDate: new Date(hi.t).toISOString(), athChange: (price / hi.v - 1) * 100,
    atl: lo.v, atlDate: new Date(lo.t).toISOString(), atlChange: (price / lo.v - 1) * 100,
    change30d: c30 ? (price / c30 - 1) * 100 : null, change1y: c1y ? (price / c1y - 1) * 100 : null,
  };
}
function withOwnStats(id, d) {
  const c = (snapshot.coins || []).find((k) => k.id === id);
  const price = livePrice(id) || (c && c.current_price);
  const own = longStats(id, price);
  const out = { ...d };
  if (c) { out.high24 = c.high_24h ?? d.high24; out.low24 = c.low_24h ?? d.low24; }
  if (!own) return { ...out, statsSource: 'CoinGecko' };
  const covers = (iso) => (iso ? own.since <= Date.parse(iso) : own.since <= Date.now() - 2 * 365 * 864e5);
  let used = 0;
  if (covers(d.athDate)) { Object.assign(out, { ath: own.ath, athDate: own.athDate, athChange: own.athChange }); used++; }
  if (covers(d.atlDate)) { Object.assign(out, { atl: own.atl, atlDate: own.atlDate, atlChange: own.atlChange }); used++; }
  if (own.change30d != null) { out.change30d = own.change30d; used++; }
  if (own.change1y != null) { out.change1y = own.change1y; used++; }
  return { ...out, statsSource: used ? 'TrueCap' : 'CoinGecko', historySince: new Date(own.since).toISOString() };
}

// ---------- coin pages (the full-tier coins), from TrueCap's own sources (config.coinPages) ----------
//   About: TrueCap's own short descriptions and checked links (coin-info.json); for coins not in it,
//          CoinPaprika's; for coins CoinPaprika doesn't have, CoinGecko's while TrueCap uses it.
//   Markets: the coin's biggest pairs on the exchanges TrueCap reads for volume.
//   All-time high / low and 30-day / 1-year change: TrueCap's price history; where it doesn't reach,
//          CoinPaprika's all-time high and change, and the lowest price since TrueCap's history starts.
const CP = config.coinPages || {};
let infoFile = null, infoAt = 0;
function coinInfoFile() {
  const fp = path.join(ROOT, 'coin-info.json');
  try { const m = fs.statSync(fp).mtimeMs; if (!infoFile || m !== infoAt) { infoFile = JSON.parse(fs.readFileSync(fp, 'utf8')); infoAt = m; } } catch { infoFile = infoFile || { coins: {} }; }
  return infoFile.coins || {};
}
async function paprikaSeries(id, days) {
  if (days !== 'max' || !listed) return []; // daily prices only
  const d = await listed.dailyFor(listed.paprikaIdFor(id));
  return d.map(([t, price]) => ({ t, price }));
}
async function coinPage(id) {
  const c = (snapshot.coins || []).find((k) => k.id === id);
  if (!c) throw new Error('unknown coin');
  const pid = listed ? listed.paprikaIdFor(id) : null;
  const pt = pid && paprika ? paprika.list().find((t) => t.id === pid) : null;
  const out = { id, name: c.name, symbol: c.symbol, pid, description: '', homepage: null, explorers: [], categories: [], genesis: null, links: [] };
  // About
  const mine = coinInfoFile()[id];
  if (mine) {
    Object.assign(out, { description: mine.about || '', homepage: mine.website || null, explorers: mine.explorers || [], categories: mine.categories || [], genesis: mine.launched || null, links: mine.links || [],
      aboutSource: 'TrueCap', aboutChecked: mine.checked || null, aboutFrom: mine.from || null });
  } else {
    const inf = pid ? await listed.infoFor(pid).catch(() => null) : null;
    if (inf && inf.description) Object.assign(out, { description: inf.description, homepage: inf.homepage, explorers: inf.explorers || [], categories: inf.categories || [], genesis: inf.genesis, links: inf.links || [], aboutSource: 'CoinPaprika' });
    else if (CP.coinGeckoFallback !== false) {
      try { const d = await coinDetail(id); Object.assign(out, { description: d.description, homepage: d.homepage, explorers: d.explorers, categories: d.categories, genesis: d.genesis, aboutSource: 'CoinGecko' }); } catch { /* none */ }
    }
  }
  // Descriptions set in config.json (e.g. Spamcoin's) always come first.
  const ovr = (config.descriptionOverrides || {})[id];
  if (ovr) { out.description = ovr; out.aboutSource = 'TrueCap'; out.aboutChecked = null; }
  // Markets
  const v = volume && volume.get();
  out.tickers = (v && v.markets && v.markets[id]) || [];
  const dv = dexVolume();
  if (dv && dv.pools[id]) {
    const symOf = (cid) => { const k = (snapshot.coins || []).find((x) => x.id === cid); return k ? k.symbol.toUpperCase() : '?'; };
    const NET = { bsc: 'BNB Chain', hyperevm: 'HyperEVM', zksync: 'zkSync', ton: 'TON' };
    const netName = (n) => NET[n] || n[0].toUpperCase() + n.slice(1);
    const NATIVE = { thorchain: 1, hyperliquid: 1, osmosis: 1 };
    const dexRows = dv.pools[id].map((p) => ({ exchange: NATIVE[p.network] ? p.dex : `${p.dex} (${netName(p.network)})`, pair: NATIVE[p.network] ? `${symOf(id)} (${p.pool})` : p.tokens.map((t) => (t ? symOf(t) : 'other')).join('/'), priceUsd: null, volumeUsd: p.volumeUsd, liquidityUsd: p.liquidityUsd, dex: true }));
    out.tickers = [...out.tickers, ...dexRows].sort((a, b) => b.volumeUsd - a.volumeUsd);
    out.dexIncluded = true;
  }
  out.marketsSource = 'TrueCap';
  // Long-range stats
  const price = livePrice(id) || c.current_price;
  const own = longStats(id, price);
  out.high24 = c.high_24h ?? null; out.low24 = c.low_24h ?? null;
  const notes = [];
  if (own) {
    const firstData = pt && pt.firstData ? Date.parse(pt.firstData) : null;
    const athDate = pt && pt.athDate ? Date.parse(pt.athDate) : null;
    // All-time high: TrueCap's history if it covers the date of the high (or saw a higher price).
    if (!pt || !pt.ath || (athDate && own.since <= athDate) || own.ath >= pt.ath) Object.assign(out, { ath: own.ath, athDate: own.athDate, athChange: own.athChange });
    else { Object.assign(out, { ath: pt.ath, athDate: pt.athDate, athChange: (price / pt.ath - 1) * 100 }); notes.push('all-time high from CoinPaprika'); }
    // Low: a true all-time low only if TrueCap's history starts within a month of the coin's first trading data.
    Object.assign(out, { atl: own.atl, atlDate: own.atlDate, atlChange: own.atlChange });
    if (!firstData || own.since > firstData + 30 * 864e5) out.atlSince = new Date(own.since).toISOString();
    out.change30d = own.change30d ?? (pt ? pt.ch30d : null);
    out.change1y = own.change1y ?? (pt ? pt.ch1y : null);
    if (own.change1y == null && pt && pt.ch1y != null) notes.push('1-year change from CoinPaprika');
    out.historySince = new Date(own.since).toISOString();
  } else if (pt) {
    Object.assign(out, { ath: pt.ath, athDate: pt.athDate, athChange: pt.ath ? (price / pt.ath - 1) * 100 : null, change30d: pt.ch30d, change1y: pt.ch1y });
    notes.push('all-time high and 30-day / 1-year change from CoinPaprika');
  }
  out.statsSource = 'TrueCap';
  out.statsNote = `Figures come from ${SITE}'s price history${own ? ` (closing prices since ${new Date(own.since).toISOString().slice(0, 10)})` : ''}${notes.length ? ', with the ' + notes.join(' and ') : ''}.`;
  return out;
}

async function apiCoin(res, id, sub, params) {
  try {
    if (sub === 'ohlc') {
      const days = [1, 7, 30, 90, 365].includes(Number(params.get('days'))) ? Number(params.get('days')) : 30;
      return send(res, 200, await coinOhlc(id, days));
    }
    if (sub === 'chart') {
      const days = [1, 7, 30, 365].includes(Number(params.get('days'))) ? Number(params.get('days')) : 7;
      return send(res, 200, await coinChart(id, days));
    }
    if (listed && listed.get(id)) {
      const d = await listed.detail(id);
      // TrueCap's own About text (coin-info.json, by the listed coin's id) comes before CoinPaprika's.
      const mine = d && coinInfoFile()[id];
      if (mine) Object.assign(d, { description: mine.about || '', homepage: mine.website || d.homepage, explorers: mine.explorers || d.explorers, categories: mine.categories || d.categories,
        genesis: mine.launched || d.genesis, links: mine.links || d.links, aboutSource: 'TrueCap', aboutChecked: mine.checked || null, aboutFrom: mine.from || null });
      else if (d && d.description) d.aboutSource = 'CoinPaprika';
      return send(res, 200, d);
    }
    if (CP.source !== 'coingecko') return send(res, 200, await coinPage(id));
    return send(res, 200, withOwnStats(id, await coinDetail(id)));
  } catch (e) {
    const busy = /^429/.test(e.message);
    return send(res, busy ? 429 : 502, { error: busy ? 'CoinGecko is busy. Try again in a minute.' : 'Could not load details: ' + e.message });
  }
}

// XBT logo: downloaded once from config.xbt.logoUrl (Neoxa) and kept in data/.
// ---------- coin logos, kept on TrueCap (/logo/<coin id>) ----------
// Each logo is downloaded once from the link CoinGecko gives, saved to the data disk, and served
// from truecap.net, so pages don't depend on CoinGecko's image servers. Refreshed weekly, or when
// the link changes. If a download fails, the page is sent to the original link instead.
const LOGOS_DIR = path.join(DATA_DIR, MOCK ? 'logos-mock' : 'logos');
const LOGO_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg' };
let logoIndex = {};
try { logoIndex = JSON.parse(fs.readFileSync(path.join(LOGOS_DIR, 'index.json'), 'utf8')); } catch { logoIndex = {}; }
const logoJobs = new Map();
const saveLogoIndex = () => { try { fs.mkdirSync(LOGOS_DIR, { recursive: true }); fs.writeFileSync(path.join(LOGOS_DIR, 'index.json'), JSON.stringify(logoIndex)); } catch { /* next time */ } };
function getCoinLogo(id) {
  const c = (snapshot.coins || []).find((k) => k.id === id) || (listed && listed.get(id));
  const src = c && c.imageSrc, m = logoIndex[id];
  const file = m && path.join(LOGOS_DIR, m.file);
  const have = m && fs.existsSync(file);
  if (have && (!src || (m.src === src && Date.now() - m.at < 7 * 864e5))) return Promise.resolve(m);
  if (!src) return Promise.resolve(null);
  if (logoJobs.has(id)) return logoJobs.get(id);
  const job = (async () => {
    try {
      const r = await fetchImpl(src, { headers: { 'user-agent': 'Mozilla/5.0 (TrueCap logos)' } });
      const type = (r.headers && r.headers.get && r.headers.get('content-type') || '').split(';')[0].trim();
      if (!r.ok || !LOGO_TYPES[type]) throw new Error('not an image');
      const buf = Buffer.from(await r.arrayBuffer());
      if (!buf.length || buf.length > 1024 * 1024) throw new Error('bad size');
      fs.mkdirSync(LOGOS_DIR, { recursive: true });
      const name = id.replace(/[^a-z0-9._-]/gi, '_') + '.' + LOGO_TYPES[type];
      fs.writeFileSync(path.join(LOGOS_DIR, name), buf);
      if (m && m.file !== name) { try { fs.unlinkSync(path.join(LOGOS_DIR, m.file)); } catch { /* gone */ } }
      logoIndex[id] = { file: name, type, src, at: Date.now() };
      saveLogoIndex();
      return logoIndex[id];
    } catch { return have ? m : null; } // keep the older copy if there is one
    finally { logoJobs.delete(id); }
  })();
  logoJobs.set(id, job);
  return job;
}
async function serveCoinLogo(res, id) {
  const m = await getCoinLogo(id);
  if (m) {
    try {
      const buf = fs.readFileSync(path.join(LOGOS_DIR, m.file));
      res.writeHead(200, { 'content-type': m.type, 'cache-control': 'public, max-age=86400', 'access-control-allow-origin': '*' });
      return res.end(buf);
    } catch { /* fall through */ }
  }
  const c = (snapshot.coins || []).find((k) => k.id === id) || (listed && listed.get(id));
  if (c && c.imageSrc) { res.writeHead(302, { location: c.imageSrc, 'cache-control': 'no-store' }); return res.end(); }
  return send(res, 404, { error: 'No logo for this coin.' });
}
// After the first refresh: fetch every logo in the background, one at a time.
let logosPrefetched = false;
async function prefetchLogos() {
  if (logosPrefetched) return;
  logosPrefetched = true;
  for (const c of snapshot.coins || []) {
    if (!c.imageSrc) continue;
    await getCoinLogo(c.id);
    await new Promise((r) => setTimeout(r, 250));
  }
}

const LOGO_FILE = path.join(DATA_DIR, 'xbt-logo.png');
async function serveLogo(res) {
  try {
    if (!fs.existsSync(LOGO_FILE)) {
      if (MOCK) throw new Error('no logo in demo mode');
      const r = await fetch(config.xbt.logoUrl, { headers: { 'user-agent': 'Mozilla/5.0 (TrueCap)' } });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      fs.mkdirSync(path.dirname(LOGO_FILE), { recursive: true });
      fs.writeFileSync(LOGO_FILE, Buffer.from(await r.arrayBuffer()));
    }
    res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'max-age=86400' });
    res.end(fs.readFileSync(LOGO_FILE));
  } catch (e) {
    send(res, 404, 'logo unavailable: ' + e.message, 'text/plain');
  }
}

// ---------- real page addresses (/coin/<id>, /xbt) ----------
// Every page is the same app (public/index.html), but each address gets its own title, description
// and a short summary in the page itself, so search engines and link previews see what it's about.
const SITE_URL = (config.siteUrl || 'https://truecap.net').replace(/\/$/, '');
let indexTpl = null, indexAt = 0;
function indexHtml() {
  const fp = path.join(ROOT, 'public', 'index.html');
  try { const m = fs.statSync(fp).mtimeMs; if (!indexTpl || m !== indexAt) { indexTpl = fs.readFileSync(fp, 'utf8'); indexAt = m; } } catch { /* keep the last copy */ }
  return indexTpl || '';
}
const attr = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function fmtUsd(v) {
  if (v == null || !isFinite(v)) return '—';
  if (v >= 1e12) return '$' + (v / 1e12).toFixed(2) + 'T';
  if (v >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
  if (v >= 1e6) return '$' + (v / 1e6).toFixed(2) + 'M';
  if (v >= 1) return '$' + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return '$' + Number(v.toPrecision(4));
}
function pageMeta(p) { // { title, description, path, body }
  let html = indexHtml();
  const set = (re, val) => { html = html.replace(re, (m, a, b) => a + attr(val) + b); };
  html = html.replace(/<title>[^<]*<\/title>/, `<title>${attr(p.title)}</title>`);
  set(/(<meta name="description" content=")[^"]*(")/, p.description);
  set(/(<link rel="canonical" href=")[^"]*(")/, SITE_URL + p.path);
  set(/(<meta property="og:url" content=")[^"]*(")/, SITE_URL + p.path);
  set(/(<meta property="og:title" content=")[^"]*(")/, p.title);
  set(/(<meta property="og:description" content=")[^"]*(")/, p.description);
  set(/(<meta name="twitter:title" content=")[^"]*(")/, p.title);
  set(/(<meta name="twitter:description" content=")[^"]*(")/, p.description);
  if (p.body) html = html.replace(/(<main class="wrap" id="app">)[\s\S]*?(<\/main>)/, (m, a, b) => a + p.body + b);
  if (p.jsonld) html = html.replace('</head>', `<script type="application/ld+json">${JSON.stringify(p.jsonld).replace(/</g, '\\u003c')}</script>\n</head>`);
  return html;
}
const allListedCoins = () => [...(snapshot.coins || []), ...(snapshot.listed || [])];
function findAnyCoin(id) { return (snapshot.coins || []).find((c) => c.id === id) || (listed && listed.get(id)) || null; }
// A coin's decentralization result in words, for search engines and link previews.
function decSummary(c) {
  const d = decentralizationLive && decentralizationLive();
  if (!d) return null;
  const e = (d.coins || {})[c.id];
  if (e) {
    const all = Object.values(d.coins).map((x) => x.total).sort((a, b) => b - a);
    const place = all.indexOf(e.total) + 1;
    const lab = d.labels || {};
    return { score: e.total, short: `Decentralization score ${e.total}/100 (#${place} of ${all.length} scored).`,
      html: `<h2>Is ${attr(c.name)} decentralized?</h2><p>TrueCap's decentralization score: ${e.total} out of 100, #${place} of ${all.length} coins scored.</p><ul>${Object.keys(e.scores).map((k) => `<li>${attr(lab[k] || k)}: ${e.scores[k]}. ${attr(e.notes[k])}</li>`).join('')}</ul>` };
  }
  const t = (d.tokens || {})[c.id];
  const a = !t && tokenCheck && tokenCheck.all()[c.id];
  if (t) return { score: null, short: `Who controls it: ${t.control}.`, html: `<h2>Who controls ${attr(c.name)}?</h2><p>${attr(t.control)}. ${attr(t.note || '')}</p>` };
  if (a && !a.error && !a.unsupported) {
    const can = [a.mint && !a.mintByContract && 'create new tokens', a.freeze && 'freeze wallets', a.seize && 'take tokens from wallets', a.pause && 'pause transfers', a.upgradeable && "replace the contract's code"].filter(Boolean);
    const txt = (can.length ? `An admin can ${can.join(', ')}` : a.mintByContract ? 'New tokens can be created only by a contract, under its own rules' : a.owner === 'renounced' || a.owner === '0x0000000000000000000000000000000000000000' ? 'Its owner has given up control of the contract' : 'No admin controls were found in its contract') + (can.length && a.mintByContract ? '; new tokens can be created by a contract, under its own rules' : '');
    return { score: null, short: `Who controls it: ${txt.toLowerCase()} (read from its contract).`, html: `<h2>Who controls ${attr(c.name)}?</h2><p>${attr(txt)}, according to its contract on ${attr(a.chainName || 'its blockchain')}.</p>` };
  }
  return null;
}

// "Where the big sites differ": coins whose supply or volume on CoinGecko / CoinMarketCap differs most from
// TrueCap's own figures (supply read from the blockchain or the issuer; volume counted from 47 exchanges'
// price lists plus decentralized exchanges). Public, for /differences.
let diffCache = { at: 0, data: null };
function differences() {
  if (diffCache.data && Date.now() - diffCache.at < 5 * 60e3) return diffCache.data;
  const coins = (snapshot.coins || []).filter((c) => !c.isXbt && !c.tokenized && !c.unlisted && c.current_price > 0);
  const DF = config.differences || {};
  const minSupplyPct = DF.minSupplyPct ?? 1, minVolumeRatio = DF.minVolumeRatio ?? 1.5, minVolumeUsd = DF.minVolumeUsd ?? 1e6;
  const supply = [];
  for (const c of coins) {
    if (c.supplySource !== 'TrueCap' || !(c.ownSupply > 0)) continue;
    const op = c.supplyOpinions || {};
    const others = ['CoinGecko', 'CoinMarketCap', 'CoinPaprika'].map((n) => [n, op[n]]).filter(([, v]) => v > 0)
      .map(([n, v]) => ({ site: n, supply: v, diffPct: (v / c.ownSupply - 1) * 100, capGapUsd: (v - c.ownSupply) * c.current_price }));
    const worst = others.reduce((m, o) => (!m || Math.abs(o.diffPct) > Math.abs(m.diffPct) ? o : m), null);
    if (worst && Math.abs(worst.diffPct) >= minSupplyPct) supply.push({ id: c.id, name: c.name, symbol: String(c.symbol).toUpperCase(), rank: c.rank, price: c.current_price,
      supply: c.ownSupply, source: c.ownSupplySource, others, worstPct: worst.diffPct, worstGapUsd: Math.abs(worst.capGapUsd) });
  }
  supply.sort((a, b) => b.worstGapUsd - a.worstGapUsd);
  const volume = [];
  for (const c of coins) {
    if (c.volumeSource !== 'TrueCap' || !(c.ownVolume > minVolumeUsd)) continue;
    const others = [['CoinGecko', c.cgVolume], ['CoinMarketCap', c.cmcVolume], ['CoinPaprika', c.cpVolume]].filter(([, v]) => v > 0).map(([site, v]) => ({ site, volume: v, ratio: v / c.ownVolume }));
    const hi = others.reduce((m, o) => (!m || o.ratio > m.ratio ? o : m), null);
    if (hi && hi.ratio >= minVolumeRatio) volume.push({ id: c.id, name: c.name, symbol: String(c.symbol).toUpperCase(), rank: c.rank, volume: c.ownVolume, dex: c.dexVolume || 0, others, worstRatio: hi.ratio });
  }
  volume.sort((a, b) => b.worstRatio - a.worstRatio);
  // Totals across every coin both TrueCap and the other site count.
  const tot = (key) => coins.filter((c) => c.volumeSource === 'TrueCap' && c[key] > 0).reduce((t, c) => ({ ours: t.ours + c.ownVolume, theirs: t.theirs + c[key] }), { ours: 0, theirs: 0 });
  const x = snapshot.xbt && snapshot.xbt.coin;
  diffCache = { at: Date.now(), data: { at: new Date().toISOString(), coinsChecked: coins.length, ownSupplyCoins: coins.filter((c) => c.supplySource === 'TrueCap').length,
    disputed: coins.filter((c) => c.supplySource === 'Disputed').map((c) => ({ id: c.id, name: c.name, symbol: String(c.symbol).toUpperCase(), opinions: c.supplyOpinions })).slice(0, 40),
    supply: supply.slice(0, 60), volume: volume.slice(0, 60),
    volumeTotals: { CoinGecko: tot('cgVolume'), CoinMarketCap: tot('cmcVolume'), CoinPaprika: tot('cpVolume') },
    xbt: x ? { supply: x.circulating_supply, price: x.current_price } : null,
    thresholds: { minSupplyPct, minVolumeRatio, minVolumeUsd } } };
  return diffCache.data;
}

// The decentralization ranking page: public/decentralization.html, with the ranking written into the page
// as plain HTML (so search engines and link previews see it); the page's script then adds sorting.
function serveDecPage(res) {
  fs.readFile(path.join(ROOT, 'public', 'decentralization.html'), 'utf8', (err, html) => {
    if (err) return send(res, 404, 'not found');
    const d = decentralizationLive() || { coins: {} };
    const byName = {}; for (const c of [...(snapshot.coins || []), ...(snapshot.listed || [])]) byName[c.id] = c;
    const seen = new Set(), rows = [];
    for (const [id, e] of Object.entries(d.coins)) { const c = byName[id]; if (!c || seen.has(c.name)) continue; seen.add(c.name); rows.push({ id, c, e }); }
    rows.sort((a, b) => b.e.total - a.e.total);
    const L = d.labels || {};
    const keys = ['block', 'control', 'funding', 'dev', 'launch', 'node'];
    const table = `<table id="rank"><thead><tr><th>#</th><th class="l">Coin</th><th data-k="total">Score</th>${keys.map((k) => `<th data-k="${k}">${attr(L[k] || k)}</th>`).join('')}</tr></thead><tbody>${rows.map((r, i) => `<tr data-id="${attr(r.id)}"><td>${i + 1}</td><td class="l"><a href="/coin/${attr(r.id)}"><b>${attr(r.c.name)}</b></a> <small>${attr(String(r.c.symbol).toUpperCase())}</small></td><td><b>${r.e.total}</b></td>${keys.map((k) => `<td>${r.e.scores[k]}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
    const top = rows.slice(0, 5).map((r) => `${r.c.name} (${r.e.total})`).join(', ');
    const out = html.replace('<!--RANKING-->', table).replaceAll('<!--COUNT-->', String(rows.length)).replaceAll('<!--TOP-->', attr(top))
      .replace('</head>', `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'ItemList', name: 'Most decentralized cryptocurrencies (TrueCap decentralization score)', itemListElement: rows.slice(0, 50).map((r, i) => ({ '@type': 'ListItem', position: i + 1, url: SITE_URL + '/coin/' + r.id, name: r.c.name })) }).replace(/</g, '\\u003c')}</script>\n</head>`);
    send(res, 200, out, 'text/html; charset=utf-8');
  });
}

// Embeddable badge: "TrueCap decentralization | 71/100" (shields-style SVG) for any scored coin; tokens and
// unscored coins get a link-style badge. Anyone can paste it into a site or a GitHub README.
function badgeSvg(id) {
  const d = decentralizationLive(), e = d && d.coins[id];
  const x = (t) => String(t).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  const left = 'TrueCap decentralization', right = e ? `${e.total}/100` : (d && d.tokens && d.tokens[id]) || (tokenCheck && tokenCheck.all()[id]) ? 'token: see who controls it' : 'not scored yet';
  const color = !e ? '#6b7280' : e.total >= 65 ? '#15803d' : e.total >= 45 ? '#a16207' : '#b91c1c';
  const w = (t) => Math.round(t.length * 6.6 + 14), lw = w(left), rw = w(right);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${lw + rw}" height="20" role="img" aria-label="${x(left)}: ${x(right)}"><title>${x(left)}: ${x(right)}</title>
<linearGradient id="g" x2="0" y2="100%"><stop offset="0" stop-color="#bbb" stop-opacity=".1"/><stop offset="1" stop-opacity=".1"/></linearGradient>
<clipPath id="r"><rect width="${lw + rw}" height="20" rx="3" fill="#fff"/></clipPath>
<g clip-path="url(#r)"><rect width="${lw}" height="20" fill="#111827"/><rect x="${lw}" width="${rw}" height="20" fill="${color}"/><rect width="${lw + rw}" height="20" fill="url(#g)"/></g>
<g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11"><text x="${lw / 2}" y="14">${x(left)}</text><text x="${lw + rw / 2}" y="14" font-weight="bold">${x(right)}</text></g></svg>`;
}

// Embeddable price widget (for an iframe): price, 24h change, circulating supply and a link back.
function widgetHtml(id, theme) {
  const c = findAnyCoin(id); const site = config.siteName || 'TrueCap';
  const dark = theme === 'dark';
  const x = (t) => String(t ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  if (!c) return `<!doctype html><meta charset="utf-8"><p style="font:13px sans-serif">Coin not found. <a href="${SITE_URL}" target="_blank">${x(site)}</a></p>`;
  const isX = c.isXbt || id === ((config.xbt && config.xbt.id) || 'bitcoin-blake2b');
  const link = SITE_URL + (isX ? '/xbt' : '/coin/' + c.id);
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${x(c.name)} price | ${x(site)}</title>
<style>body{margin:0;font:14px/1.35 -apple-system,Segoe UI,Roboto,sans-serif;background:${dark ? '#0b0f17' : '#fff'};color:${dark ? '#e5e7eb' : '#111827'}}
a{color:inherit;text-decoration:none}.w{display:block;border:1px solid ${dark ? '#1f2937' : '#e5e7eb'};border-radius:12px;padding:12px 14px;max-width:340px}
.t{display:flex;align-items:center;gap:8px;font-weight:700}.t img{width:22px;height:22px;border-radius:50%}.p{font-size:24px;font-weight:800;margin:6px 0 2px}
.s{color:${dark ? '#9ca3af' : '#6b7280'};font-size:12.5px}.up{color:#16a34a}.dn{color:#dc2626}.f{margin-top:8px;font-size:11.5px;color:${dark ? '#9ca3af' : '#6b7280'}}</style></head>
<body><a class="w" href="${link}" target="_blank" rel="noopener"><div class="t">${c.image ? `<img src="${x(c.image)}" alt="">` : ''}${x(c.name)} <span class="s">${x(String(c.symbol).toUpperCase())}</span></div>
<div class="p" id="p">…</div><div class="s"><span id="c"></span> · <span id="sup"></span></div><div class="f">Live from ${x(site)} · checked supply and volume</div></a>
<script>
const id=${JSON.stringify(c.id)},isX=${isX};
const fmt=(n)=>n>=1?n.toLocaleString('en-US',{maximumFractionDigits:2}):n.toPrecision(4);
const big=(n)=>n>=1e9?(n/1e9).toFixed(2)+'B':n>=1e6?(n/1e6).toFixed(2)+'M':Math.round(n).toLocaleString('en-US');
async function load(){try{const s=await fetch('/api/snapshot').then(r=>r.json());let k=(s.coins||[]).find(x=>x.id===id)||(isX&&s.xbt&&s.xbt.coin);
if(!k){const l=await fetch('/api/listed').then(r=>r.json());k=(l.coins||[]).find(x=>x.id===id);}if(!k)return;
document.getElementById('p').textContent='$'+fmt(k.current_price);const ch=k.price_change_percentage_24h_in_currency??k.price_change_percentage_24h;
const c=document.getElementById('c');if(ch!=null){c.textContent=(ch>=0?'+':'')+ch.toFixed(2)+'% (24h)';c.className=ch>=0?'up':'dn';}
if(k.circulating_supply)document.getElementById('sup').textContent=big(k.circulating_supply)+' '+${JSON.stringify(String(c.symbol).toUpperCase())}+' in circulation';}catch(e){}}
load();setInterval(load,60000);
</script></body></html>`;
}

// Ready-to-post text for an X account (shown on the private stats page; posted by hand).
function suggestedPosts() {
  const out = [], site = SITE_URL.replace(/^https?:\/\//, '');
  const xc = snapshot.xbt && snapshot.xbt.coin;
  if (xc) { const ch = xc.price_change_percentage_24h_in_currency ?? xc.price_change_percentage_24h;
    out.push({ kind: 'Daily XBT update', text: `XBT (Bitcoin BLAKE2b) today: $${Number(xc.current_price).toLocaleString('en-US', { maximumFractionDigits: 2 })}${ch != null ? ` (${ch >= 0 ? '+' : ''}${ch.toFixed(1)}% in 24h)` : ''}, ${Math.round(xc.circulating_supply).toLocaleString('en-US')} XBT in circulation. Price from every XBT market, weighted by real volume: ${site}/xbt` }); }
  const mv = decMovers(30);
  for (const c of (mv.changes || []).slice(0, 3)) { const k = findAnyCoin(c.id); if (!k) continue;
    out.push({ kind: 'Decentralization change', text: `${k.name}'s decentralization score went from ${c.was} to ${c.now} this month. Who makes the blocks, who pays the developers, how fair the launch was, and more, with sources: ${site}/coin/${c.id}` }); }
  const d = decentralizationLive();
  if (d) { const seen = new Set(), rows = []; for (const [id, e] of Object.entries(d.coins)) { const k = findAnyCoin(id); if (!k || seen.has(k.name)) continue; seen.add(k.name); rows.push([k.name, e.total]); }
    rows.sort((a, b) => b[1] - a[1]);
    out.push({ kind: 'Ranking', text: `The most decentralized cryptocurrencies, scored on 6 measures with sources:\n${rows.slice(0, 5).map((r, i) => `${i + 1}. ${r[0]} ${r[1]}/100`).join('\n')}\nFull ranking of ${rows.length} coins: ${site}/decentralization` }); }
  const df = differences();
  const s0 = (df.supply || [])[0];
  if (s0) { const o = s0.others.reduce((m, q) => (!m || Math.abs(q.diffPct) > Math.abs(m.diffPct) ? q : m), null);
    out.push({ kind: 'Supply difference', text: `${o.site} shows ${Math.abs(o.diffPct).toFixed(1)}% ${o.diffPct > 0 ? 'more' : 'less'} ${s0.name} (${s0.symbol}) in circulation than ${config.siteName || 'TrueCap'} reads from ${s0.source || 'the blockchain'}. That moves its market cap by about $${(s0.worstGapUsd / 1e6).toFixed(0)}M. More: ${site}/differences` }); }
  { const t = growth.reportPost(); if (t) out.push({ kind: 'Fake volume report', text: t }); }
  const vt = df.volumeTotals || {};
  if (vt.CoinMarketCap && vt.CoinMarketCap.ours > 0) out.push({ kind: 'Volume', text: `For the same coins, CoinMarketCap reports ${(vt.CoinMarketCap.theirs / vt.CoinMarketCap.ours).toFixed(1)}× the trading volume ${config.siteName || 'TrueCap'} counts. We leave out exchanges whose reported volume doesn't match their order books. ${site}/differences` });
  return out;
}

function servePage(res, pathname) {
  const site = SITE;
  if (pathname === '/xbt') {
    const x = snapshot.xbt && snapshot.xbt.coin;
    const d = x ? `XBT (Bitcoin BLAKE2b) price today: ${fmtUsd(x.current_price)}, market cap ${fmtUsd(x.market_cap)} at its full on-chain supply, rank #${x.rank}. Markets, chart, wallets and places to spend XBT.` : 'XBT (Bitcoin BLAKE2b) at its full on-chain supply: price, markets, chart, wallets and places to spend it.';
    return send(res, 200, pageMeta({ title: `XBT price, market cap & chart: Bitcoin BLAKE2b at full supply | ${site}`, description: d, path: '/xbt',
      body: `<h1>XBT (Bitcoin BLAKE2b)</h1><p>${attr(d)}</p><p><a href="/">All cryptocurrencies</a></p>` }), 'text/html; charset=utf-8');
  }
  const m = pathname.match(/^\/coin\/([a-z0-9._-]+)\/?$/i);
  if (m) {
    const id = m[1].toLowerCase();
    if (id === config.xbt.id) { res.writeHead(301, { location: '/xbt' }); return res.end(); }
    const c = findAnyCoin(id);
    if (!c) {
      const moved = listed && listed.idForPaprika(id); // an older address that used CoinPaprika's id
      if (moved && moved !== id) { res.writeHead(301, { location: moved === config.xbt.id ? '/xbt' : '/coin/' + moved }); return res.end(); }
      if (snapshot.status !== 'ok') return send(res, 200, pageMeta({ title: site, description: 'Loading…', path: pathname }), 'text/html; charset=utf-8'); // just started
      return send(res, 404, pageMeta({ title: `Coin not found | ${site}`, description: 'This coin is not on ' + site + '.', path: pathname,
        body: '<h1>Coin not found</h1><p><a href="/">See all cryptocurrencies</a></p>' }), 'text/html; charset=utf-8');
    }
    const price = livePrice(c.id) || c.current_price, sym = String(c.symbol).toUpperCase();
    const ds = decSummary(c);
    const d = `${c.name} (${sym}) price today: ${fmtUsd(price)}, market cap ${fmtUsd(c.market_cap)}, ${c.rank ? 'rank #' + c.rank : c.unlisted ? 'not listed' : 'tokenized asset'}.${ds ? ' ' + ds.short : ''} Live chart, markets and checked supply on ${site}.`;
    const about = (coinInfoFile()[c.id] || {}).about;
    const title = ds && ds.score != null ? `${c.name} (${sym}) price, supply & decentralization score | ${site}` : ds ? `${c.name} (${sym}) price, supply & who controls it | ${site}` : `${c.name} (${sym}) price, market cap & chart | ${site}`;
    const url = SITE_URL + '/coin/' + c.id;
    return send(res, 200, pageMeta({ title, description: d, path: '/coin/' + c.id,
      jsonld: { '@context': 'https://schema.org', '@graph': [
        { '@type': 'WebPage', '@id': url, url, name: title, description: d, inLanguage: 'en', isPartOf: { '@type': 'WebSite', name: site, url: SITE_URL },
          about: { '@type': 'Thing', name: c.name, alternateName: sym, description: about || undefined }, dateModified: new Date().toISOString() },
        { '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: 'Cryptocurrencies', item: SITE_URL + '/' }, { '@type': 'ListItem', position: 2, name: c.name, item: url }] },
      ] },
      body: `<div class="crumb"><a href="/">Cryptocurrencies</a> › ${attr(c.name)}</div><h1>${attr(c.name)} (${attr(sym)})</h1><p>${attr(d)}</p>${about ? `<h2>About ${attr(c.name)}</h2><p>${attr(about)}</p>` : ''}${c.circulating_supply ? `<p>Circulating supply: ${Math.round(c.circulating_supply).toLocaleString('en-US')} ${attr(sym)}.</p>` : ''}${ds ? ds.html : ''}` }), 'text/html; charset=utf-8');
  }
  // the list
  const top = allListedCoins().filter((c) => c.rank).sort((a, b) => a.rank - b.rank).slice(0, 100);
  const n = allListedCoins().length;
  const d = `Crypto prices and market caps for ${n ? n.toLocaleString('en-US') + ' coins' : 'the top coins'}, with XBT at its full on-chain supply. Live prices, advanced charts, top movers, and XBT wallets and places to spend it.`;
  return send(res, 200, pageMeta({ title: `${site}: crypto prices & market caps, with XBT at full supply`, description: d, path: '/',
    body: `<h1>Today's Cryptocurrency Prices by Market Cap</h1><p>${attr(d)}</p><ol>${top.map((c) => `<li><a href="${c.isXbt ? '/xbt' : '/coin/' + attr(c.id)}">${attr(c.name)} (${attr(String(c.symbol).toUpperCase())})</a>: ${fmtUsd(c.current_price)}</li>`).join('')}</ol>` }), 'text/html; charset=utf-8');
}
// Every page address for search engines: the list, XBT, and every coin.
// Converter pages for search engines: the top 100 coins (and XBT) to USD, EUR and GBP.
function convertPaths() { return listedNow().slice(0, 100).flatMap((c) => ['usd', 'eur', 'gbp'].map((k) => `/convert/${c.id}-to-${k}`)); }
// Where to buy, how-to-buy pages, comparisons and the fake volume report (lib/growth.js).
const growth = require('./lib/growth')({ config, SITE_URL, DATA_DIR, MOCK, renderPage, send, money, pctHtml, attr: (v) => attr(v),
  xbtSnapshot: () => liveSnapshot().xbt, findCoin: (id) => findAnyCoin(id), volume: () => volume && volume.get(), ruleKey: (c) => ruleKey(c),
  volumeSkips: () => volumeSkips(), pairSkips: () => pairSkips(), exchangeNames: () => exchangeList.names, dexVolume: () => dexVolume(),
  convFind: (s) => convFind(s), listedNow: () => listedNow(), decentralization: () => decentralization(), coinInfo: (id) => coinInfoFile()[id],
  coinCats: (id) => CATS.filter((k) => (categoryMap().get(k.slug) || new Set()).has(id)).map((k) => k.name),
  isStable: (id) => (categoryMap().get('stablecoins') || new Set()).has(id), isPow: (id) => (categoryMap().get('proof-of-work') || new Set()).has(id),
  depthReport: (t) => depth && depth.report(t), trusted: () => trustedExchanges(), exchangeChecks: () => exchangeChecks() });

// Nostr account: XBT's daily numbers and the monthly fake volume report (lib/nostr.js).
const nostr = require('./lib/nostr')({ config, DATA_DIR, MOCK, siteUrl: SITE_URL,
  dailyText: () => { const p = suggestedPosts().find((x) => x.kind === 'Daily XBT update'); return p && p.text; },
  monthlyText: () => growth.reportPost() });

// /verified-supply: how TrueCap counts supply, the tokens reviewed so far (supply-locks.json), and how projects can
// submit the contracts that lock their tokens (Jan 2, 2027).
function serveVerifiedSupply(res) {
  const L = supplyLocks(), rows = Object.entries(L);
  const name = (id) => { const c = (snapshot.coins || []).find((k) => k.id === id); return c ? `${c.name} (${String(c.symbol).toUpperCase()})` : id; };
  const mail = config.contactEmail || 'contact@truecap.net';
  const body = `<h1>Verified supply</h1>
  <p class="lead">${SITE} counts a coin's supply as every coin that exists, minus coins that are burned and coins locked by code. It's a number anyone can check on the blockchain, instead of a project's own list of "not circulating" wallets.</p>
  <h2>How it's counted</h2><ul>
  <li><b>Counted:</b> every coin in existence, including coins held by the project's foundation, team, treasury or investors. They can be sold at any time, so they're part of the supply.</li>
  <li><b>Not counted:</b> coins sent to burn addresses (which nobody can spend from), and coins held by contracts that lock them by code, such as vesting contracts that release tokens on a schedule, escrow and time locks.</li>
  <li><b>Network coins</b> (Bitcoin, Kaspa, Algorand and others) are read from each network's own data. <b>Tokens</b> are read from their contract on their home blockchain.</li></ul>
  <h2>Projects: get your supply verified</h2>
  <p>If tokens of yours are locked by code, send us the contracts so ${SITE} can subtract them. Email <a href="mailto:${attr(mail)}?subject=Verified%20supply">${attr(mail)}</a> with:</p>
  <ol><li>The token's name and its contract address (and blockchain).</li><li>Each locking contract's address and blockchain, and what it does (vesting, escrow, time lock).</li><li>A link to each contract's verified source code, or an audit that covers it.</li></ol>
  <p>${SITE} reads each contract's code and its balance on the blockchain before adding it. Wallets that can move tokens at will (a multisig or a team wallet) don't qualify. There's no fee, and submitting doesn't affect rankings in any other way.</p>
  <h2>Tokens reviewed so far (${rows.length})</h2>
  ${rows.length ? `<div class="tw"><table><thead><tr><th class="l">Token</th><th class="l">Locked by code</th><th class="l">Notes</th><th>Reviewed</th></tr></thead><tbody>${rows.map(([id, r]) => `<tr><td class="l"><a href="/coin/${attr(id)}">${attr(name(id))}</a></td><td class="l">${(r.locked || []).length ? r.locked.map((l) => `${attr(l.label || 'contract')} <small class="muted">${attr(l.network)}: ${attr(l.address)}</small>`).join('<br>') : 'None found'}</td><td class="l" style="white-space:normal">${attr(r.note || '')}</td><td>${attr(r.reviewed || '')}</td></tr>`).join('')}</tbody></table></div>` : '<p>None yet.</p>'}
  <p><a href="/how-it-works">How TrueCap works</a></p>`;
  renderPage(res, { title: `Verified supply: how ${SITE} counts coins | ${SITE}`, description: `${SITE} counts every coin in existence minus burned and code-locked coins, checked on the blockchain. Projects can submit their locked contracts.`, path: '/verified-supply', body });
}

// What the exchanges say each ticker is (lib/exchange-assets.js) and on-chain spot checks of DEX pool volumes
// (lib/dex-verify.js), Jan 2, 2027.
const exchangeAssets = MOCK || process.argv.includes('--check') ? null : require('./lib/exchange-assets')({ fetchImpl });
function tokenPrice(id) {
  if (!id) return null;
  if (id.startsWith('paprika:')) { const c = (snapshot.listed || []).find((k) => k.pid === id.slice(8)); return c && c.current_price > 0 ? c.current_price : null; }
  const c = (snapshot.coins || []).find((k) => k.id === id); return livePrice(id) || (c && c.current_price > 0 ? c.current_price : null);
}
const dexVerify = !dex || MOCK || process.argv.includes('--check') ? null : require('./lib/dex-verify')({ fetchImpl, dex, priceOf: tokenPrice, cfg: config.dexVerify || {} });
if (exchangeAssets) { setTimeout(() => exchangeAssets.run().catch(() => {}), 90e3); setInterval(() => exchangeAssets.run().catch(() => {}), 36e5); }
if (dexVerify) { setTimeout(() => dexVerify.run().catch(() => {}), 15 * 60e3); setInterval(() => dexVerify.run().catch(() => {}), 2 * 36e5); }
// Listed-tier tokens read on their own blockchains (Jan 2, 2027). Contract addresses come from the exchanges' own coin
// lists (lib/exchange-assets.js), matched by ticker AND name, not from CoinPaprika. TrueCap reads each token's total
// minus burn addresses. These figures aren't shown on the site yet (a token needs its locked contracts reviewed first);
// they're used to catch outside figures that claim more coins in circulation than exist at all.
const normName = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9]/g, '');
function listedBook() {
  const out = {};
  if (!exchangeAssets) return out;
  for (const c of snapshot.listed || []) {
    if (c.isXbt || !c.symbol) continue;
    const d = exchangeAssets.describe(c.symbol); if (!d || !d.name || d.native) continue; // coins with their own blockchain aren't tokens
    const b = normName(c.name); if (!b || !d.names.some((n) => normName(n) === b)) continue; // the exact same name at an exchange
    const e = Object.entries(d.chains);
    if (e.length === 1 && ['ethereum', 'bsc', 'base', 'arbitrum', 'polygon', 'solana'].includes(e[0][0])) out[c.id] = e; // one blockchain only: no bridged copies
  }
  return out;
}
const listedChain = !exchangeAssets || !chainSupply ? null
  : require('./lib/chain-supply')({ fetchImpl, heliusKey: process.env.HELIUS_API_KEY || '', addresses: listedBook, cfg: { ...(config.chainSupply || {}), everyHours: 12 }, locks: () => ({}) });
if (listedChain) { const runL = () => listedChain.run((snapshot.listed || []).map((c) => c.id)).catch((e) => console.error('Listed chain supply failed:', e.message)); setTimeout(runL, 20 * 60e3); setInterval(runL, 60 * 60e3).unref(); }
function listedChainReport() {
  if (!listedChain) return null;
  const rows = [];
  for (const c of snapshot.listed || []) {
    const f = listedChain.get(c.id); if (!f || !(f.existing > 0)) continue;
    const out = c.circulating_supply;
    rows.push({ id: c.id, symbol: c.symbol, existing: f.existing, network: f.network, outside: out, over: out > 0 && out > f.existing * 1.02 });
  }
  return { read: rows.length, of: (snapshot.listed || []).length, matched: Object.keys(listedBook()).length, over: rows.filter((r) => r.over).sort((a, b) => b.outside / b.existing - a.outside / a.existing) };
}

function addressCheck() {
  if (!exchangeAssets) return null;
  const book = tokenAddresses(), rows = [];
  for (const c of snapshot.coins || []) { const e = book[c.id]; if (!e || !e.length) continue; rows.push({ id: c.id, symbol: c.symbol, ...exchangeAssets.check(c.symbol, c.name, e, (config.addressReviewed || {})[c.id] || {}) }); }
  return { checked: rows.length, confirmed1: rows.filter((r) => r.confirmed >= 1).length, confirmed2: rows.filter((r) => r.confirmed >= 2).length, mismatches: rows.filter((r) => r.mismatches.length) };
}

// Evidence for the planned report on outside sites' data (Jan 2, 2027): once a day, what TrueCap's checks found
// that CoinGecko, CoinPaprika and CoinMarketCap count anyway. Kept in DATA_DIR/evidence/<date>.json; /api/evidence (private).
function evidenceToday() {
  const v = volume && volume.get(), dv = dexVolume(), ch = exchangeChecks(), sk = volumeSkips();
  const coins = snapshot.coins || [];
  return { date: new Date().toISOString().slice(0, 10), at: new Date().toISOString(),
    exchangesLeftOut: Object.entries(sk).map(([k, why]) => ({ key: k, name: exchangeList.names[k] || k, why, reportedUsd: ch[k] ? Math.round(ch[k].reported) : null, reservesUsd: ch[k] ? ch[k].reserves : null, ratio: ch[k] && ch[k].ratio != null ? +ch[k].ratio.toFixed(2) : null })),
    singleMarketsLeftOut: pairSkips(),
    coinVolumeFarBelowReferees: volumeFlags.filter((f) => !/ABOVE/.test(f.note)),
    outsideSupplyAboveEverythingThatExists: coins.concat(snapshot.listed || []).filter((c) => c.outsideAboveExisting).map((c) => ({ id: c.id, ...c.outsideAboveExisting, outsideSources: c.supplyOpinions || null })),
    supplyDifferences: coins.filter((c) => c.ownSupply && c.supplyOpinions).map((c) => ({ id: c.id, truecap: Math.round(c.ownSupply), source: c.ownSupplySource, outside: c.supplyOpinions })).filter((r) => Object.values(r.outside).some((x) => x > 0 && Math.abs(x / r.truecap - 1) > 0.02)),
    dex: { defillamaTotal: v ? Math.round(v.dex || 0) : null, truecapFiltered: dv && dv.totalUsd ? dv.totalUsd : null, poolsLeftOutAsFake: dv ? dv.skippedFake : null },
    delisted: coins.concat(snapshot.listed || []).filter((c) => c.unlisted).length,
    listedSupplyAboveOneChainUnverified: ((listedChainReport() || {}).over || []).map((r) => ({ id: r.id, coinpaprika: Math.round(r.outside), onChain: Math.round(r.existing), network: r.network })),
    dexSpotChecks: dexVerify ? dexVerify.all() : [] };
}
let evidenceSavedFor = null;
function saveEvidence() {
  try {
    const e = evidenceToday(); // rewritten every hour, so each day's file holds that day's latest state (a restart no longer freezes an early one)
    const dir = path.join(DATA_DIR, MOCK ? 'evidence-mock' : 'evidence'); fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, e.date + '.json'), JSON.stringify(e)); evidenceSavedFor = e.date;
  } catch { /* next hour */ }
}
setInterval(saveEvidence, 36e5); setTimeout(saveEvidence, 20 * 60e3);

function sitemap() {
  const day = new Date().toISOString().slice(0, 10);
  const urls = ['/', '/xbt', '/how-it-works', '/differences', '/decentralization', '/developers', '/portfolio', '/categories', '/exchanges', '/convert', '/compare', '/volume-report', '/verified-supply', ...growth.months().map((k) => '/volume-report/' + k), ...growth.popularPairs().map((p) => '/compare/' + p), '/how-to-buy/xbt', ...listedNow().filter((r) => r.id !== 'xbt' && (r.rank || 1e9) <= 300).map((r) => '/how-to-buy/' + growth.slugOf(r)), ...CATS.map((k) => '/category/' + k.slug), ...convertPaths(), ...allListedCoins().filter((c) => !c.isXbt).map((c) => '/coin/' + c.id)];
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `<url><loc>${SITE_URL}${attr(u)}</loc><lastmod>${day}</lastmod><changefreq>${u === '/' ? 'hourly' : 'daily'}</changefreq></url>`).join('\n')}\n</urlset>\n`;
}

function serve() {
  http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/' || url.pathname === '/index.html' || url.pathname === '/xbt' || url.pathname.startsWith('/coin/')) return servePage(res, url.pathname === '/index.html' ? '/' : url.pathname);
    if (url.pathname === '/how-it-works') return fs.readFile(path.join(ROOT, 'public', 'how-it-works.html'), (err, buf) => send(res, err ? 404 : 200, err ? 'not found' : buf, 'text/html; charset=utf-8'));
    { const m = url.pathname.match(/^\/api\/coin-categories\/([a-z0-9._-]+)$/i); if (m) { const out = []; for (const k of CATS) if ((categoryMap().get(k.slug) || new Set()).has(m[1])) out.push({ slug: k.slug, name: k.name }); return send(res, 200, out); } }
    if (url.pathname === '/portfolio') return servePortfolio(res);
    if (url.pathname === '/categories') return serveCategories(res);
    { const m = url.pathname.match(/^\/category\/([a-z0-9-]+)\/?$/); if (m) return serveCategory(res, m[1]); }
    if (url.pathname === '/exchanges') return serveExchanges(res);
    { const m = url.pathname.match(/^\/how-to-buy\/([a-z0-9._-]+)\/?$/i); if (m) return growth.serveHowToBuy(res, m[1]); }
    if (url.pathname === '/verified-supply') return serveVerifiedSupply(res);
    if (url.pathname === '/compare' || url.pathname === '/compare/') return growth.serveCompare(res, null);
    { const m = url.pathname.match(/^\/compare\/([a-z0-9._-]+)\/?$/i); if (m) return growth.serveCompare(res, m[1]); }
    if (url.pathname === '/volume-report' || url.pathname === '/volume-report/') return growth.serveVolumeReport(res, null);
    { const m = url.pathname.match(/^\/volume-report\/(\d{4}-\d{2})\/?$/); if (m) return growth.serveVolumeReport(res, m[1]); }
    { const m = url.pathname.match(/^\/api\/where-to-buy\/([a-z0-9._-]+)$/i); if (m) return send(res, 200, growth.whereToBuy(m[1])); }
    if (url.pathname === '/convert' || url.pathname === '/convert/') return serveConvert(res, null);
    { const m = url.pathname.match(/^\/convert\/([a-z0-9-]+)\/?$/i); if (m) return serveConvert(res, m[1]); }
    if (url.pathname === '/developers') return fs.readFile(path.join(ROOT, 'public', 'developers.html'), (err, buf) => send(res, err ? 404 : 200, err ? 'not found' : buf, 'text/html; charset=utf-8'));
    if (url.pathname === '/differences') return fs.readFile(path.join(ROOT, 'public', 'differences.html'), (err, buf) => send(res, err ? 404 : 200, err ? 'not found' : buf, 'text/html; charset=utf-8'));
    if (url.pathname === '/api/differences') return send(res, 200, differences());
    { const m = url.pathname.match(/^\/badge\/([a-z0-9-]+)\.svg$/); if (m) return send(res, 200, badgeSvg(m[1]), 'image/svg+xml; charset=utf-8'); }
    { const m = url.pathname.match(/^\/widget\/([a-z0-9-]+)$/); if (m) return send(res, 200, widgetHtml(m[1] === 'xbt' ? (config.xbt && config.xbt.id) || 'bitcoin-blake2b' : m[1], url.searchParams.get('theme')), 'text/html; charset=utf-8'); }
    if (url.pathname === '/api/posts') { if (!statsAllowed(req)) return statsDenied(res); return send(res, 200, { posts: suggestedPosts() }); }
    if (url.pathname === '/api/decentralization/movers') return send(res, 200, decMovers(Math.min(365, Math.max(1, Number(url.searchParams.get('days')) || 30))));
    if (url.pathname === '/api/decentralization/history') { const id = url.searchParams.get('id') || ''; return send(res, 200, { id, points: Object.keys(decHist).sort().filter((k) => decHist[k][id] != null).map((k) => [k, decHist[k][id]]) }); }
    if (url.pathname === '/decentralization') return serveDecPage(res);
    if (url.pathname === '/sitemap.xml') return send(res, 200, sitemap(), 'application/xml; charset=utf-8');
    if (url.pathname === '/api/me' || url.pathname === '/api/me/data' || url.pathname.startsWith('/api/auth/')) return serveAccountApi(req, res, url);
    if (url.pathname === '/account') return serveAccountPage(res);
    if (url.pathname === '/api/hit' && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => { body += c; if (body.length > 2048) req.destroy(); });
      req.on('end', () => {
        try {
          const j = JSON.parse(body || '{}');
          const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
          stats.hit({ ip, ua: req.headers['user-agent'] || '', page: j.p, ref: j.r, mobile: !!j.m, ownHost: String(req.headers.host || '').split(':')[0].replace(/^www\./, '') });
        } catch { /* ignore bad hits */ }
        res.writeHead(204); res.end();
      });
      return;
    }
    if (url.pathname === '/api/corrections' && req.method === 'POST') { // public: a visitor's suggested correction
      if (!corrections) return send(res, 503, { ok: false, error: 'Corrections are turned off.' });
      let body = '';
      req.on('data', (c) => { body += c; if (body.length > 8192) req.destroy(); });
      req.on('end', () => {
        let j; try { j = JSON.parse(body || '{}'); } catch { return send(res, 400, { ok: false, error: 'Bad request.' }); }
        const r = corrections.add(j, clientIp(req));
        send(res, r.ok ? 200 : r.status, r.ok ? { ok: true } : { ok: false, error: r.error });
      });
      return;
    }
    if (url.pathname === '/api/corrections' || url.pathname === '/api/corrections/status') { // private: read them, mark them done
      if (!statsAllowed(req)) return statsDenied(res);
      if (!corrections) return send(res, 200, { items: [], off: true });
      if (req.method === 'POST') {
        let body = '';
        req.on('data', (c) => { body += c; if (body.length > 1024) req.destroy(); });
        req.on('end', () => { let j = {}; try { j = JSON.parse(body || '{}'); } catch { /* bad */ } send(res, corrections.setStatus(j.id, j.status) ? 200 : 400, { ok: true }); });
        return;
      }
      return send(res, 200, { items: corrections.list(), counts: corrections.counts() });
    }
    if (url.pathname === '/stats/login' && req.method === 'POST') return handleLogin(req, res);
    if (url.pathname === '/stats/logout') { res.writeHead(303, { location: '/stats', 'set-cookie': `${STATS_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`, 'cache-control': 'no-store' }); return res.end(); }
    if (url.pathname === '/stats' && !statsAllowed(req) && process.env.STATS_PASSWORD) return loginPage(res);
    if (url.pathname === '/stats' || url.pathname === '/api/stats') {
      if (!statsAllowed(req)) return statsDenied(res);
      if (url.pathname === '/api/stats') {
        const d = [7, 30, 90, 365].includes(Number(url.searchParams.get('days'))) ? Number(url.searchParams.get('days')) : 30;
        return send(res, 200, stats.summary(d));
      }
      return fs.readFile(path.join(ROOT, 'lib', 'stats.html'), (err, buf) => send(res, err ? 500 : 200, err ? 'missing stats page' : buf, 'text/html; charset=utf-8'));
    }
    if (url.pathname === '/api/exchange-check') { // private: order-book depth vs reported volume on each exchange
      if (!statsAllowed(req)) return statsDenied(res);
      return send(res, 200, depth ? depth.report() : { error: 'turned off' });
    }
    if (url.pathname === '/api/evidence') { // private: today's evidence for the report, and the days saved
      if (!statsAllowed(req)) return statsDenied(res);
      let days = []; try { days = fs.readdirSync(path.join(DATA_DIR, MOCK ? 'evidence-mock' : 'evidence')).sort(); } catch { /* none yet */ }
      return send(res, 200, { today: evidenceToday(), daysSaved: days });
    }
    if (url.pathname === '/api/listing-preview') { // private: which coins the listing rules would remove
      if (!statsAllowed(req)) return statsDenied(res);
      return send(res, 200, listingPreview());
    }
    if (url.pathname === '/api/eligibility') { // private: what each coin would need for the listing rules
      if (!statsAllowed(req)) return statsDenied(res);
      return send(res, 200, eligibilityData());
    }
    if (url.pathname === '/api/decentralization') { // public: TrueCap's decentralization scores (decentralization.json) and the automatic token check
      const auto = {};
      if (tokenCheck) for (const [id, r] of Object.entries(tokenCheck.all())) auto[id] = r.unsupported ? { chain: r.chainName, unsupported: true } : r.error ? { chain: r.chainName, error: true }
        : { chain: r.chainName, address: r.address, mint: r.mint, freeze: r.freeze, seize: r.seize, pause: r.pause, upgradeable: r.upgradeable, roles: r.roles, owner: r.owner, mintByContract: r.mintByContract, otherChains: r.otherChains, at: r.at };
      return send(res, 200, { ...decentralizationLive(), auto, autoAt: tokenCheck ? tokenCheck.at() : null });
    }
    if (url.pathname === '/api/health') { // private: the state of every data source (stats page)
      if (!statsAllowed(req)) return statsDenied(res);
      return send(res, 200, health());
    }
    if (url.pathname === '/api/selfcheck') { // private: how TrueCap's own numbers compare with CoinGecko's
      if (!statsAllowed(req)) return statsDenied(res);
      return send(res, 200, { ...selfcheck, volumeFlags: volumeFlags.slice(0, 60), volume: volumeCheck(), coinPaprika: paprika && snapshot.coins ? paprika.compare(snapshot.coins, snapshot.global) : null,
        supply: supplyCheck(),
        listed: listed ? { coins: listed.size(), withTrueCapPrice: listed.all().filter((c) => c.priceSource === 'TrueCap').length, coinPaprikaRequestsToday: listed.callsToday(),
          leftOutWrapped: listed.skipped().length, leftOutExamples: listed.skipped().slice(0, 40) } : null,
        frankfurtHelper: { configured: !!(RELAY.url && RELAY.key), livePrices: relayLive ? relayLive.status : null },
        historyCoins: coinHistory.coinCount(), historyDisk: coinHistory.diskUsage(), charts: charts ? charts.status() : null, streams: live ? live.status : null, listPrices: liveListInfo, backfilling });
    }
    if (url.pathname === '/api/snapshot') return send(res, 200, liveSnapshot());
    if (url.pathname === '/api/listed') { // every listed-tier coin, without sparklines
      return send(res, 200, { updatedAt: snapshot.updatedAt, coins: (snapshot.listed || []).map(listedRow) });
    }
    if (url.pathname === '/api/sparks') { // 7-day sparklines for listed coins (?ids=a,b,c)
      const ids = String(url.searchParams.get('ids') || '').split(',').filter(Boolean).slice(0, 150), out = {};
      for (const id of ids) { const s = listed && listed.get(id) && listed.spark(id); if (s) out[id] = s.map((v) => sig(v, 6)); }
      return send(res, 200, out);
    }
    if (url.pathname === '/api/paprika-id') { // CoinPaprika id -> TrueCap id (old links and watchlists)
      const id = listed && listed.idForPaprika(String(url.searchParams.get('id') || ''));
      return send(res, id ? 200 : 404, id ? { id } : { error: 'unknown' });
    }
    if (url.pathname === '/api/live') return serveLive(req, res, url.searchParams);
    if (url.pathname === '/healthz') return send(res, snapshot.status === 'error' ? 503 : 200, { status: snapshot.status, updatedAt: snapshot.updatedAt });
    if (url.pathname === '/api/xbt') return send(res, 200, liveSnapshot().xbt || {});
    if (url.pathname === '/api/xbt/history') {
      const days = Math.min(35, Number(url.searchParams.get('days') || 7));
      const since = Date.now() - days * 864e5;
      return send(res, 200, history.filter((p) => p.t >= since));
    }
    // Simple, CoinGecko-shaped endpoints so other tools can consume XBT data.
    if (url.pathname === '/xbt-logo.png') return serveLogo(res);
    const lg = url.pathname.match(/^\/logo\/([a-z0-9._-]+)$/i);
    if (lg) return serveCoinLogo(res, lg[1]);
    if (url.pathname === '/api/xbt/candles') { // older endpoint: XBT candles as a plain list
      const iv = CHART_INTERVALS.includes(url.searchParams.get('interval')) ? url.searchParams.get('interval') : '1h';
      return xbtChart(iv).then((d) => send(res, 200, d.candles), (e) => send(res, 502, { error: 'Could not load XBT candles: ' + e.message }));
    }
    const cc = url.pathname.match(/^\/api\/candles\/([a-z0-9-]+)$/);
    if (cc) return candlesFor(cc[1], url.searchParams.get('interval')).then((d) => send(res, 200, d), (e) => send(res, 502, { error: 'Could not load the chart: ' + e.message }));
    const cm = url.pathname.match(/^\/api\/coin\/([a-z0-9-]+)(?:\/(chart|ohlc))?$/);
    if (cm) return apiCoin(res, cm[1], cm[2], url.searchParams);
    if (url.pathname === '/api/v1/supply/xbt') return send(res, 200, String(snapshot.xbt?.supply?.supply ?? ''), 'text/plain');
    if (url.pathname === '/api/v1/coins/markets') return send(res, 200, liveSnapshot().coins || []);
    if (url.pathname.startsWith('/api/v1/')) return serveV1(req, res, url);

    let file = url.pathname === '/' ? '/index.html' : url.pathname;
    const fp = path.join(ROOT, 'public', path.normalize(file).replace(/^(\.\.[/\\])+/, ''));
    if (!fp.startsWith(path.join(ROOT, 'public'))) return send(res, 403, 'forbidden', 'text/plain');
    fs.readFile(fp, (err, buf) => {
      if (err) return send(res, 404, 'not found', 'text/plain');
      send(res, 200, buf, TYPES[path.extname(fp)] || 'application/octet-stream');
    });
  }).listen(PORT, () => {
    const url = `http://localhost:${PORT}`;
    console.log(`${SITE} running at ${url}${MOCK ? '  (MOCK demo data)' : ''}`);
    console.log(`Keep this window open while you use the site. Close it to stop ${SITE}.`);
    if (process.env.OPEN === '1') {
      const cmd = process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
      setTimeout(() => require('child_process').exec(cmd), 2500); // give the first data load a moment
    }
  }).on('error', (e) => {
    if (e.code === 'EADDRINUSE') console.log(`\n${SITE} is already running. Open http://localhost:${PORT} in your browser.\n`);
    else console.log('Could not start: ' + e.message);
  });
}

// ---------- --check ----------
async function check() {
  const x = config.xbt;
  const symbols = [x.symbol, ...(x.aliases || [])];
  console.log('Checking data sources…\n');
  try { const m = await getJson(`${config.coingecko.base}/coins/markets?vs_currency=usd&per_page=5&page=1`); console.log(`✔ CoinGecko markets: ${m.map((c) => c.symbol).join(', ')}`); }
  catch (e) { console.log(`✘ CoinGecko: ${e.message}`); }
  for (const m of x.markets) {
    try {
      const rows = await fetchMarket(m, fetchImpl, symbols);
      if (!rows.length) console.log(`⚠ ${m.exchange}: reached ${m.endpoint} but found no XBT market in the response`);
      for (const r of rows) {
        const note = r.reference ? ` (shown, not counted: ${r.reference})` : r.idle || (r.lastTradeAt && Date.now() - r.lastTradeAt > 864e5) ? ' (no trades in 24h: shown, not counted)' : '';
        console.log(`✔ ${m.exchange} ${r.pair}: last ${r.last}, 24h base vol ${r.baseVolume}${note}`);
      }
    } catch (e) { console.log(`✘ ${m.exchange}: ${e.message}  (${m.endpoint})`); }
  }
  const { EXCHANGES, fetchPairs } = require('./lib/tickers');
  for (const k of (VOL.exchanges || Object.keys(EXCHANGES))) {
    try { const p = await fetchPairs(fetchImpl, k); console.log(`✔ ${EXCHANGES[k].name}: ${p.length} pairs`); }
    catch (e) { console.log(`${EXCHANGES[k].relay ? '–' : '✘'} ${EXCHANGES[k].name}: ${e.message}${EXCHANGES[k].relay || e.status === 451 || e.status === 403 ? ' (read through the Frankfurt helper on the live site)' : ''}`); }
  }
  try {
    const s = await resolveSupply(x, fetchImpl);
    console.log(`✔ Supply: ${s.supply.toLocaleString()} XBT at height ${s.height} via ${s.method}${s.exact ? '' : ' (ESTIMATE)'}`);
  } catch (e) { console.log(`✘ Supply: ${e.message}`); }
}

if (process.argv.includes('--check')) check();
else {
  serve();
  detectCoinGeckoPlan().finally(() => backfillHistory().finally(loop));
  setInterval(backfillHistory, 3 * 36e5);
}
