#!/usr/bin/env node
// TrueCap's helper in Frankfurt.
//
// Binance and Bybit refuse servers in the US, where the main TrueCap site runs. This small
// service runs in Europe, reads their prices, and passes them on to the main site. It has
// no web pages and answers only the main site (every request must carry the shared key).
//
//   node relay.js        (needs RELAY_KEY set; PORT is set by the host)
//
//   GET /healthz                   "ok" (no key needed, for the host's health check)
//   GET /tickers?ex=binance,bybit  every pair on those exchanges (see lib/tickers.js), cached 30 s
//   GET /live?syms=BTC,ETH,...     live prices as Server-Sent Events: event "q" {ex: {SYM: [price, 24h volume]}}
//                                  (USDT pairs; only prices that changed, at most every 2 s)
//   GET /binance/klines?symbol=BTCUSDT&interval=1h&startTime=&endTime=&limit=1000   Binance candles (for charts)
//   GET /book?u=<order-book address>  an order book from Binance, Bybit, Ourbit, KuCoin or Bithumb (for the exchange check, lib/depth.js)
//   GET /status                    what the helper is connected to

const http = require('http');
const zlib = require('zlib');
const crypto = require('crypto');
const { EXCHANGES, fetchPairs, split } = require('./lib/tickers');
const { BOOKS } = require('./lib/depth');
// Only the order books of exchanges that refuse US servers (their address and order-book path).
const BOOK_HOSTS = new Set(Object.values(BOOKS).filter((x) => x.relay).map((x) => new URL(x.url('BTC', 'USDT')).origin));
const bookAllowed = (u) => BOOK_HOSTS.has(u.origin) && /(depth|orderbook|order_book)/i.test(u.pathname);

const KEY = process.env.RELAY_KEY || '';
const PORT = Number(process.env.PORT || 8090);
const EVERY_MS = Number(process.env.RELAY_LIVE_MS || 2000);
if (KEY.length < 16) { console.error('Set RELAY_KEY to a long random password (at least 16 characters), the same one the main site uses.'); process.exit(1); }

const allowed = (req) => {
  const a = Buffer.from(String(req.headers['x-relay-key'] || '')), b = Buffer.from(KEY);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
function send(req, res, code, body) {
  let data = typeof body === 'string' ? body : JSON.stringify(body);
  const headers = { 'content-type': typeof body === 'string' ? 'text/plain' : 'application/json', 'cache-control': 'no-store' };
  if (data.length > 2048 && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) { data = zlib.gzipSync(data); headers['content-encoding'] = 'gzip'; }
  res.writeHead(code, headers); res.end(data);
}

// ---------- full price lists (for the main site's volume count) ----------
const cache = {}; // ex -> { at, ok, pairs, error, pending }
async function pairs(key) {
  const c = cache[key] || (cache[key] = {});
  if (c.at && Date.now() - c.at < 30e3) return c;
  if (!c.pending) c.pending = fetchPairs(fetch, key)
    .then((p) => { Object.assign(c, { at: Date.now(), ok: true, pairs: p, error: null }); })
    .catch((e) => { Object.assign(c, { at: Date.now(), ok: false, pairs: null, error: e.message }); })
    .finally(() => { c.pending = null; });
  await c.pending;
  return c;
}

// ---------- live prices ----------
const latest = { Binance: {}, Bybit: {} }; // ex -> SYM -> [price, vol, t]
const status = { Binance: 'starting', Bybit: 'starting' };
const usdtOnly = (s) => { const p = split(s); return p && p[1] === 'USDT' ? p[0] : null; };

// Binance: one stream with every market's price, about once a second.
function binance() {
  let ws, last = 0, fails = 0;
  const open = () => {
    ws = new WebSocket('wss://stream.binance.com:9443/ws/!miniTicker@arr');
    ws.onopen = () => { status.Binance = 'connected'; };
    ws.onmessage = (e) => {
      last = Date.now(); fails = 0; status.Binance = 'streaming';
      let j; try { j = JSON.parse(e.data); } catch { return; }
      if (!Array.isArray(j)) return;
      for (const t of j) { const b = usdtOnly(t.s); if (b) latest.Binance[b] = [Number(t.c), Number(t.v), Date.now()]; }
    };
    ws.onclose = () => { status.Binance = 'reconnecting'; setTimeout(open, Math.min(60e3, 2000 * 2 ** Math.min(fails++, 5))); };
    ws.onerror = () => { try { ws.close(); } catch { /* reconnects */ } };
  };
  open();
  setInterval(() => { if (Date.now() - last > 60e3) { try { ws.close(); } catch { /* reconnects */ } } }, 30e3);
}
// Bybit: its full price list every 10 seconds.
async function bybit() {
  try {
    for (const [b, q, last, vol] of await fetchPairs(fetch, 'bybit')) if (q === 'USDT') latest.Bybit[b] = [last, vol, Date.now()];
    status.Bybit = 'every 10 s';
  } catch (e) { status.Bybit = 'error: ' + e.message; }
  setTimeout(bybit, 10e3);
}
binance(); bybit();

const clients = new Set(); // { res, syms: Set, sent: {ex: {SYM: price}} }
function changes(c, full) {
  const out = {};
  for (const [ex, m] of Object.entries(latest)) {
    const sent = c.sent[ex] || (c.sent[ex] = {});
    for (const s of c.syms) {
      const v = m[s];
      if (!v || Date.now() - v[2] > 5 * 60e3 || (!full && sent[s] === v[0])) continue;
      sent[s] = v[0];
      (out[ex] = out[ex] || {})[s] = [v[0], Math.round(v[1])];
    }
  }
  return out;
}
setInterval(() => {
  for (const c of clients) { const q = changes(c, false); if (Object.keys(q).length) c.res.write(`event: q\ndata: ${JSON.stringify(q)}\n\n`); }
}, EVERY_MS);
setInterval(() => { for (const c of clients) c.res.write(': keep-alive\n\n'); }, 20e3);

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/healthz') return send(req, res, 200, 'ok');
  if (!allowed(req)) return send(req, res, 401, { error: 'key required' });
  if (url.pathname === '/tickers') {
    const keys = (url.searchParams.get('ex') || '').split(',').filter((k) => EXCHANGES[k]).slice(0, 20);
    const out = {};
    await Promise.all(keys.map(async (k) => { const c = await pairs(k); out[k] = { ok: c.ok, at: c.at, pairs: c.pairs, error: c.error }; }));
    return send(req, res, 200, out);
  }
  if (url.pathname === '/binance/klines') { // Binance candles for the main site's charts
    const q = url.searchParams, sym = String(q.get('symbol') || ''), iv = String(q.get('interval') || '');
    if (!/^[A-Z0-9]{2,20}$/.test(sym) || !['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w'].includes(iv)) return send(req, res, 400, { error: 'bad request' });
    const p = new URLSearchParams({ symbol: sym, interval: iv, limit: String(Math.min(1000, Number(q.get('limit')) || 500)) });
    for (const k of ['startTime', 'endTime']) if (/^\d{10,14}$/.test(q.get(k) || '')) p.set(k, q.get(k));
    try {
      const r = await fetch('https://api.binance.com/api/v3/klines?' + p, { signal: AbortSignal.timeout(20000) });
      const body = await r.text();
      return send(req, res, r.status, r.ok ? JSON.parse(body) : { error: 'Binance answered ' + r.status, detail: body.slice(0, 200) });
    } catch (e) { return send(req, res, 502, { error: e.message }); }
  }
  if (url.pathname === '/book') {
    let u;
    try { u = new URL(String(url.searchParams.get('u') || '')); } catch { return send(req, res, 400, { error: 'bad address' }); }
    if (!bookAllowed(u)) return send(req, res, 400, { error: 'not an allowed order book' });
    try {
      const r = await fetch(u.href, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
      const body = await r.text();
      return send(req, res, r.status, r.ok ? JSON.parse(body) : { error: 'answered ' + r.status });
    } catch (e) { return send(req, res, 502, { error: e.message }); }
  }
  if (url.pathname === '/live') {
    const syms = new Set((url.searchParams.get('syms') || '').toUpperCase().split(',').filter(Boolean).slice(0, 3000));
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    const c = { res, syms, sent: {} };
    res.write(`retry: 5000\n\nevent: q\ndata: ${JSON.stringify(changes(c, true))}\n\n`);
    clients.add(c);
    req.on('close', () => clients.delete(c));
    return;
  }
  if (url.pathname === '/status') {
    return send(req, res, 200, { live: status, coins: Object.fromEntries(Object.entries(latest).map(([k, v]) => [k, Object.keys(v).length])), listeners: clients.size,
      lists: Object.fromEntries(Object.entries(cache).map(([k, c]) => [k, { ok: c.ok, pairs: c.pairs ? c.pairs.length : 0, at: c.at && new Date(c.at).toISOString(), error: c.error }])) });
  }
  send(req, res, 404, { error: 'not found' });
}).listen(PORT, () => console.log(`TrueCap helper listening on port ${PORT}`));
