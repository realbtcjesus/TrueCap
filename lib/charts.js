// Chart candles for every coin: 1m 5m 15m 30m 1h 4h 1d 1w.
//
// Each coin's chart uses one exchange: Binance when it trades the coin (through the Frankfurt
// helper), otherwise the busiest of Gate.io / Coinbase (or Kraken if it's the only one), kept the
// same from then on so the chart stays consistent. When a coin moves to Binance, the candles
// TrueCap already stored from before Binance's history starts are kept.
//
//   1m – 30m   fetched from that exchange when someone opens the chart (cached briefly)
//   1h, 4h, 1d stored by TrueCap (lib/history.js): filled once from the exchange as far
//              back as it goes (hourly ~14 months, 4h ~4½ years, daily full history),
//              then topped up every few minutes, and recorded live in between
//   1w         built from the daily candles
//
// Coins no tracked exchange lists have no 1m–30m charts. Their longer charts use the
// prices TrueCap records, with CoinGecko's price history filling in where TrueCap's
// own doesn't reach yet (not stored). XBT's chart is built in server.js from its own data.

const { fetchCandles, group, STEP, label } = require('./exchange-candles');

const SHORT = new Set(['1m', '5m', '15m', '30m']);
const INTERVALS = ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w'];
const GAP = { binance: 250, gate: 150, coinbase: 150, kraken: 1100 }; // pause between requests to each exchange
const DEFAULT_WINDOWS = { '1m': 1440, '5m': 1440, '15m': 1344, '30m': 1440, '1h': 10000, '4h': 10000, '1d': 0, '1w': 0 };
const DEFAULT_TTL = { '1m': 20, '5m': 60, '15m': 120, '30m': 300, '1h': 30, '4h': 60, '1d': 300, '1w': 300 };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pairName = (exchange, market) => (exchange === 'kraken' ? null : exchange === 'binance' ? String(market).replace(/USDT$/, '/USDT') : String(market).replace(/[_-]/, '/'));

function createCharts({ history, live, fetchImpl, usdt = () => 1, currentPrice = () => null, symbolOf = () => '', cgSeries = null, metaFile, cfg = {}, log = console.log }) {
  const fs = require('fs');
  const windows = { ...DEFAULT_WINDOWS, ...(cfg.windows || {}) };
  const ttl = { ...DEFAULT_TTL, ...(cfg.cacheSeconds || {}) };
  let meta = {};
  try { meta = JSON.parse(fs.readFileSync(metaFile, 'utf8')); } catch { meta = {}; }
  let metaDirty = false;
  const saveMeta = () => { if (!metaDirty) return; try { fs.writeFileSync(metaFile + '.tmp', JSON.stringify(meta)); fs.renameSync(metaFile + '.tmp', metaFile); metaDirty = false; } catch (e) { log('Charts: could not save ' + e.message); } };
  setInterval(saveMeta, 60e3).unref();

  // ---------- which exchange a coin's chart uses ----------
  function prefer(id) {
    let best = null;
    for (const [s, q] of Object.entries((live && live.quotes && live.quotes[id]) || {})) if (!best || q.vol > best.vol) best = { s: s.toLowerCase(), vol: q.vol };
    return best && best.s;
  }
  function chartExchange(id) {
    const m = (live && live.marketsFor(id)) || {};
    if (!Object.values(m).some(Boolean)) return meta[id] && meta[id].exchange ? meta[id] : null; // market lists not loaded yet: keep what we had
    const cur = meta[id];
    const useBinance = cfg.binance !== false && m.binance;
    if (cur && cur.exchange && m[cur.exchange] === cur.market && (cur.exchange === 'binance' || !useBinance)) return cur;
    const p = prefer(id);
    const order = [useBinance ? 'binance' : null, p === 'gate' || p === 'coinbase' ? p : null, 'gate', 'coinbase', 'kraken'].filter((e, i, a) => e && m[e] && a.indexOf(e) === i);
    if (!order.length) return null;
    // A coin moving to Binance keeps what was stored before; Binance's candles replace the years it covers.
    meta[id] = { exchange: order[0], market: m[order[0]], deep: null, top: 0, before: cur && cur.exchange !== order[0] ? cur.exchange : (cur && cur.before) || undefined };
    metaDirty = true;
    return meta[id];
  }

  // ---------- filling stored history from the exchange ----------
  const queues = { binance: [], gate: [], coinbase: [], kraken: [] };
  const waiting = new Map(); // id -> [resolve]
  const running = { binance: false, gate: false, coinbase: false, kraken: false };
  async function deepFill(id) {
    const ce = chartExchange(id);
    if (!ce) return;
    const o = { usdt: usdt(), gapMs: GAP[ce.exchange] };
    const h1 = await fetchCandles(fetchImpl, ce.exchange, ce.market, '1h', windows['1h'] || 10000, o);
    history.putCandles(id, '1h', h1, { replace: true });
    if (ce.exchange !== 'coinbase') { // Coinbase has no 4h candles; its 4h chart is built from hourly
      const h4 = await fetchCandles(fetchImpl, ce.exchange, ce.market, '4h', windows['4h'] || 10000, o);
      history.putCandles(id, '4h', h4, { replace: true });
    }
    const d1 = await fetchCandles(fetchImpl, ce.exchange, ce.market, '1d', 0, o);
    history.putCandles(id, '1d', d1, { replace: true });
    ce.deep = { at: Date.now(), hours: h1.length, days: d1.length }; ce.top = Date.now(); metaDirty = true;
  }
  async function work(ex) {
    if (running[ex]) return;
    running[ex] = true;
    let n = 0;
    while (queues[ex].length) {
      const id = queues[ex].shift();
      try { await deepFill(id); } catch (e) { log(`Charts: could not fill ${id} history from ${label(ex)}: ${e.message}`); }
      if (++n % 10 === 0) { history.save(); saveMeta(); } // write as we go, so memory stays low on the first fill
      for (const r of waiting.get(id) || []) r();
      waiting.delete(id);
      await sleep(GAP[ex]);
    }
    running[ex] = false;
    saveMeta(); history.save();
  }
  function enqueue(id, first) {
    const ce = chartExchange(id);
    if (!ce || (ce.deep && ce.deep.at)) return Promise.resolve();
    const q = queues[ce.exchange];
    const i = q.indexOf(id);
    if (i >= 0) { if (first) { q.splice(i, 1); q.unshift(id); } }
    else first ? q.unshift(id) : q.push(id);
    const p = new Promise((r) => waiting.set(id, [...(waiting.get(id) || []), r]));
    work(ce.exchange);
    return p;
  }
  // Recent hourly candles (with volume) since the last top-up.
  async function topUp(id) {
    const ce = chartExchange(id);
    if (!ce || !ce.deep) return;
    const hours = Math.min(1000, Math.ceil((Date.now() - (ce.top || 0)) / 36e5) + 2);
    const h1 = await fetchCandles(fetchImpl, ce.exchange, ce.market, '1h', hours, { usdt: usdt(), gapMs: GAP[ce.exchange] });
    history.putCandles(id, '1h', h1, { replace: true });
    ce.top = Date.now(); metaDirty = true;
  }
  let toppingUp = false;
  async function topUpAll(ids) {
    if (toppingUp) return;
    toppingUp = true;
    const by = { binance: [], gate: [], coinbase: [], kraken: [] };
    for (const id of ids) { const ce = chartExchange(id); if (ce && ce.deep) by[ce.exchange].push(id); }
    await Promise.all(Object.entries(by).map(async ([ex, list]) => {
      for (const id of list) { try { await topUp(id); } catch { /* next time */ } await sleep(GAP[ex]); }
    }));
    toppingUp = false;
  }
  // Called by the server with the current coin list: fill what's missing, keep topping up.
  let ids = [];
  function start(list) {
    ids = list;
    for (const id of ids) enqueue(id, false);
  }
  setInterval(() => topUpAll(ids), (cfg.topUpMinutes || 15) * 60e3).unref();
  setInterval(() => { for (const id of ids) enqueue(id, false); }, 6 * 36e5).unref(); // new coins, changed exchanges

  // ---------- serving a chart ----------
  const cache = new Map();
  async function cached(key, seconds, fn) {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < seconds * 1000) return hit.data;
    if (hit && hit.pending) return hit.pending;
    const pending = fn().then((data) => { cache.set(key, { at: Date.now(), data }); return data; }, (e) => { cache.delete(key); if (hit && hit.data) return hit.data; throw e; });
    cache.set(key, { ...(hit || {}), pending });
    return pending;
  }
  // The newest candle follows the price TrueCap is showing right now.
  function withNow(id, list, interval) {
    const p = currentPrice(id);
    if (!(p > 0) || !list.length) return list;
    const step = STEP[interval], now = Date.now(), last = list[list.length - 1];
    const bucket = interval === '1w' ? group([{ t: now, o: p, h: p, l: p, c: p }], '1w')[0].t : Math.floor(now / step) * step;
    const out = list.slice();
    if (last.t === bucket) out[out.length - 1] = { ...last, h: Math.max(last.h, p), l: Math.min(last.l, p), c: p };
    else if (last.t < bucket) out.push({ t: bucket, o: last.c, h: Math.max(last.c, p), l: Math.min(last.c, p), c: p, v: null });
    return out;
  }
  function fromCoinGecko(id, interval) { // closing prices only, so these candles are flat lines
    if (!cgSeries) return Promise.resolve([]);
    const days = interval === '1h' || interval === '4h' ? 90 : 'max';
    return cached(`cg:${id}:${days}`, 3600, () => cgSeries(id, days)).then((pts) => group((pts || []).map((p) => ({ t: p.t, o: p.price, h: p.price, l: p.price, c: p.price, v: null })), interval), () => []);
  }

  // -> { candles, source: { exchange, pair, volumeUnit } | null, note, unavailable? }
  async function chart(id, interval) {
    if (!INTERVALS.includes(interval)) interval = '1h';
    // Just after starting, give the exchanges' market lists a moment to load.
    for (let i = 0; i < 40 && live && live.isReady && !live.isReady(); i++) await sleep(250);
    const ce = chartExchange(id);
    const source = ce ? { exchange: label(ce.exchange), pair: pairName(ce.exchange, ce.market), volumeUnit: (symbolOf(id) || '').toUpperCase() } : null;
    if (SHORT.has(interval)) {
      if (!ce) return { candles: [], source: null, unavailable: 'No minute candles for this coin: none of the exchanges TrueCap follows trades it.' };
      const list = await cached(`${id}:${interval}`, ttl[interval], () => fetchCandles(fetchImpl, ce.exchange, ce.market, interval, windows[interval], { usdt: usdt(), gapMs: 60 }));
      return { candles: withNow(id, list, interval), source };
    }
    if (ce && !(ce.deep && ce.deep.at)) {
      await Promise.race([enqueue(id, true), sleep(25e3)]); // first time: fill this coin's history now
    }
    const list = await cached(`${id}:${interval}`, ttl[interval], async () => {
      const win = windows[interval];
      let out;
      if (interval === '1w') out = group(history.series(id, '1d', 0), '1w');
      else out = history.series(id, interval, win ? Date.now() - win * STEP[interval] : 0);
      if (!ce) { // no exchange: CoinGecko's price history where TrueCap's own doesn't reach
        const cg = await fromCoinGecko(id, interval);
        if (cg.length) {
          const mine = new Map(out.map((k) => [k.t, k]));
          const firstMine = out.length ? out[0].t : Infinity;
          out = [...cg.filter((k) => k.t < firstMine && !mine.has(k.t)), ...out];
          if (win) out = out.slice(-win);
        }
      }
      return out;
    });
    return { candles: withNow(id, list, interval), source, note: !ce ? (cfg.fallbackNote || 'From prices TrueCap records, with CoinPaprika\'s daily prices before that.') : undefined };
  }

  function status() {
    const all = Object.values(meta);
    const byExchange = {};
    for (const m of all) if (m.exchange) byExchange[m.exchange] = (byExchange[m.exchange] || 0) + 1;
    return { coins: all.length, filled: all.filter((m) => m.deep && m.deep.at).length, byExchange, queued: Object.fromEntries(Object.entries(queues).map(([k, q]) => [k, q.length])) };
  }

  const setIds = (list) => { ids = list; };
  return { chart, start, setIds, status, chartExchange, topUpAll, INTERVALS, save: saveMeta };
}

module.exports = createCharts;
module.exports.INTERVALS = INTERVALS;
