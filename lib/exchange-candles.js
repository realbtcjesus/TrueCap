// Candles from exchanges, for charts and for TrueCap's stored history.
//
//   Gate.io   1m 5m 15m 30m 1h 4h 1d     up to 1,000 per request, at most 10,000 back
//   Coinbase  1m 5m 15m 1h 6h 1d         up to 300 per request, full history
//             (30m is built from 15m, 4h from 1h)
//   Kraken    1m 5m 15m 30m 1h 4h 1d     only the latest 720
//   Binance   1m 5m 15m 30m 1h 4h 1d     up to 1,000 per request, full history (since 2017 or the coin's
//             listing). Binance refuses US servers: the main site reads it through the Frankfurt helper.
//
// Weekly candles are always built from daily ones, starting Monday 00:00 UTC.
// Every candle is { t (start, ms), o, h, l, c, v (volume in the coin) }, oldest first.

const MIN = 60e3, HOUR = 36e5, DAY = 864e5;
const STEP = { '1m': MIN, '5m': 5 * MIN, '15m': 15 * MIN, '30m': 30 * MIN, '1h': HOUR, '4h': 4 * HOUR, '1d': DAY, '1w': 7 * DAY };

const weekStart = (t) => { const d = Math.floor(t / DAY); return (d - ((d + 3) % 7)) * DAY; }; // Monday 00:00 UTC
const bucketFn = (interval) => (interval === '1w' ? weekStart : (t) => Math.floor(t / STEP[interval]) * STEP[interval]);

// Combine smaller candles into bigger ones.
function group(list, interval) {
  const bucket = bucketFn(interval), out = [];
  for (const k of list) {
    const t = bucket(k.t), last = out[out.length - 1];
    if (last && last.t === t) {
      last.h = Math.max(last.h, k.h); last.l = Math.min(last.l, k.l); last.c = k.c;
      last.v = last.v == null && k.v == null ? null : (last.v || 0) + (k.v || 0);
    } else out.push({ t, o: k.o, h: k.h, l: k.l, c: k.c, v: k.v == null ? null : k.v });
  }
  return out;
}
function tidy(list) { // sort, drop duplicates and bad rows
  const by = new Map();
  for (const k of list) if (k.c > 0 && k.h >= k.l && isFinite(k.t)) by.set(k.t, k);
  return [...by.values()].sort((a, b) => a.t - b.t);
}

async function getJ(fetchImpl, url) {
  const r = await fetchImpl(url, { headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0 (TrueCap charts)' } });
  const body = await r.json().catch(() => null);
  if (!r.ok) { const e = new Error(`HTTP ${r.status}${body && (body.message || body.label) ? ': ' + (body.message || body.label) : ''}`); e.status = r.status; throw e; }
  return body;
}

const EX = {
  gate: {
    label: 'Gate.io', perReq: 1000, maxBack: 9990, quote: 'USDT',
    native: { '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1h', '4h': '4h', '1d': '1d' },
    async page(fetchImpl, market, native, step, from, to) {
      const j = await getJ(fetchImpl, `https://api.gateio.ws/api/v4/spot/candlesticks?currency_pair=${encodeURIComponent(market)}&interval=${native}&from=${Math.floor(from / 1000)}&to=${Math.floor(to / 1000)}`);
      // [time, quote volume, close, high, low, open, base volume, finished]
      return (Array.isArray(j) ? j : []).map((r) => ({ t: r[0] * 1000, o: +r[5], h: +r[3], l: +r[4], c: +r[2], v: +r[6] }));
    },
  },
  coinbase: {
    label: 'Coinbase', perReq: 300, maxBack: Infinity, quote: 'USD',
    native: { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '1d': 86400 },
    build: { '30m': '15m', '4h': '1h' },
    async page(fetchImpl, market, native, step, from, to) {
      const iso = (t) => new Date(t).toISOString();
      const j = await getJ(fetchImpl, `https://api.exchange.coinbase.com/products/${encodeURIComponent(market)}/candles?granularity=${native}&start=${iso(from)}&end=${iso(to)}`);
      // [time, low, high, open, close, volume], newest first
      return (Array.isArray(j) ? j : []).map((r) => ({ t: r[0] * 1000, l: +r[1], h: +r[2], o: +r[3], c: +r[4], v: +r[5] }));
    },
  },
  binance: {
    label: 'Binance', perReq: 1000, maxBack: Infinity, quote: 'USDT',
    native: { '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1h', '4h': '4h', '1d': '1d' },
    async page(fetchImpl, market, native, step, from, to) {
      const j = await getJ(fetchImpl, `https://api.binance.com/api/v3/klines?symbol=${encodeURIComponent(market)}&interval=${native}&startTime=${from}&endTime=${to}&limit=1000`);
      // [open time, open, high, low, close, volume, close time, quote volume, trades, ...]
      return (Array.isArray(j) ? j : []).map((r) => ({ t: r[0], o: +r[1], h: +r[2], l: +r[3], c: +r[4], v: +r[5] }));
    },
  },
  kraken: {
    label: 'Kraken', perReq: 720, maxBack: 720, latestOnly: true, quote: 'USD',
    native: { '1m': 1, '5m': 5, '15m': 15, '30m': 30, '1h': 60, '4h': 240, '1d': 1440 },
    async page(fetchImpl, market, native) {
      const j = await getJ(fetchImpl, `https://api.kraken.com/0/public/OHLC?pair=${encodeURIComponent(market)}&interval=${native}`);
      if (j.error && j.error.length) throw new Error(j.error.join(', '));
      const rows = Object.entries(j.result || {}).find(([k]) => k !== 'last');
      // [time, open, high, low, close, vwap, volume, count]
      return rows ? rows[1].map((r) => ({ t: r[0] * 1000, o: +r[1], h: +r[2], l: +r[3], c: +r[4], v: +r[6] })) : [];
    },
  },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The latest `count` candles of `interval` (or as many as the exchange has, back to `since`).
// opts: { usdt: USD per USDT (Gate.io prices), since: oldest time wanted (ms), gapMs: pause between requests }
async function fetchCandles(fetchImpl, exchange, market, interval, count, opts = {}) {
  const ex = EX[exchange];
  if (!ex) throw new Error('unknown exchange ' + exchange);
  if (interval === '1w') { // from daily candles
    const days = await fetchCandles(fetchImpl, exchange, market, '1d', count ? count * 7 + 7 : 0, opts);
    const weeks = group(days, '1w');
    return count ? weeks.slice(-count) : weeks;
  }
  if (!ex.native[interval] && ex.build && ex.build[interval]) { // e.g. Coinbase 30m from 15m
    const small = ex.build[interval], k = STEP[interval] / STEP[small];
    const list = group(await fetchCandles(fetchImpl, exchange, market, small, count ? count * k + k : 0, opts), interval);
    return count ? list.slice(-count) : list;
  }
  const native = ex.native[interval];
  if (native == null) throw new Error(`${ex.label} has no ${interval} candles`);
  const step = STEP[interval], now = Date.now();
  let out = [];
  if (ex.latestOnly) out = await ex.page(fetchImpl, market, native, step);
  else {
    const want = count || Infinity, limitBack = Math.min(ex.maxBack, want);
    const floor = Math.max(opts.since || 0, now - limitBack * step);
    let to = now;
    while (out.length < want && to > floor) {
      const from = Math.max(floor, to - (ex.perReq - 1) * step);
      let page;
      try { page = await ex.page(fetchImpl, market, native, step, from, to); }
      catch (e) { if (out.length && (e.status === 400 || e.status === 404)) break; throw e; } // reached the exchange's limit
      if (!page.length) break;
      out = out.concat(page);
      to = from - step;
      if (opts.gapMs) await sleep(opts.gapMs);
    }
  }
  out = tidy(out);
  if (opts.since) out = out.filter((k) => k.t >= opts.since);
  if (ex.quote === 'USDT' && opts.usdt && opts.usdt !== 1) out = out.map((k) => ({ ...k, o: k.o * opts.usdt, h: k.h * opts.usdt, l: k.l * opts.usdt, c: k.c * opts.usdt }));
  return count ? out.slice(-count) : out;
}

// How far back an exchange can go for an interval, in candles (Infinity = full history).
const depth = (exchange, interval) => {
  const ex = EX[exchange];
  if (!ex) return 0;
  if (interval === '1w') return depth(exchange, '1d') / 7;
  if (!ex.native[interval] && ex.build && ex.build[interval]) return depth(exchange, ex.build[interval]) * (STEP[ex.build[interval]] / STEP[interval]);
  return ex.maxBack;
};

module.exports = { fetchCandles, group, weekStart, STEP, EX, depth, label: (e) => (EX[e] ? EX[e].label : e) };
