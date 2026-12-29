// TrueCap's own 24h trading volume.
//
// Every few minutes it reads the full price list of each tracked exchange (lib/tickers.js),
// turns every pair's 24h volume into US dollars, and adds them up:
//   - total: each trade counted once (a BTC/USDT trade counts once, not once for BTC and once for USDT)
//   - per coin: every pair the coin is on, on either side (the usual way a coin's volume is shown)
// plus DefiLlama's total for decentralized exchanges (DEXs).
//
// Dollar values: stablecoins and coins at TrueCap's own prices; other quote currencies (EUR, KRW,
// TRY…) are worked out from the exchanges' own pairs (e.g. BTC/EUR against BTC's dollar price).
// A pair whose price is far from the coin's TrueCap price is left out: it's usually a different
// coin with the same ticker, or a broken market.
//
// Binance and Bybit refuse US servers, so they're read through TrueCap's helper in Frankfurt
// (relay.js) when RELAY_URL and RELAY_KEY are set. Any other exchange that refuses is retried
// through the helper too.

const { EXCHANGES, fetchPairs } = require('./tickers');

const STABLE = ['USDT', 'USDC', 'FDUSD', 'DAI', 'TUSD', 'BUSD', 'USD1', 'USDE', 'PYUSD', 'USDD', 'USDS', 'USDP', 'RLUSD'];

function createVolume({ fetchImpl, cfg = {}, relay = {}, coins, log = console.log, mock = false }) {
  const list = cfg.exchanges || Object.keys(EXCHANGES);
  const maxDiff = (cfg.maxDiffPct || 25) / 100;
  const maxPairUsd = cfg.maxPairUsd || 30e9; // one pair over this is bad data
  const state = {}; // exchange key -> { ok, at, pairs, via, error, relayUntil }
  let dex = null, result = null, running = false;

  const relayOn = () => !!(relay.url && relay.key);
  async function viaRelay(key) {
    const r = await fetchImpl(`${relay.url.replace(/\/$/, '')}/tickers?ex=${key}`, { headers: { 'x-relay-key': relay.key, accept: 'application/json' }, signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw new Error(`helper answered ${r.status}`);
    const j = await r.json(), e = j[key];
    if (!e || !e.ok) throw new Error('helper: ' + ((e && e.error) || 'no answer'));
    return e.pairs;
  }
  async function load(key) {
    const ex = EXCHANGES[key], s = state[key] || (state[key] = {});
    const useRelay = !mock && (ex.relay || (s.relayUntil && Date.now() < s.relayUntil));
    try {
      if (useRelay) {
        if (!relayOn()) throw new Error('needs the Frankfurt helper (RELAY_URL and RELAY_KEY are not set)');
        s.pairs = await viaRelay(key); s.via = 'Frankfurt helper';
      } else {
        try { s.pairs = await fetchPairs(fetchImpl, key); s.via = 'direct'; }
        catch (e) { // refused from here (blocked country) or unreachable: try the helper
          if (!relayOn() || mock) throw e;
          s.pairs = await viaRelay(key); s.via = 'Frankfurt helper'; s.relayUntil = Date.now() + 6 * 36e5;
          log(`Volume: ${ex.name} refused TrueCap's server (${e.message}); reading it through the Frankfurt helper for the next 6 hours.`);
        }
      }
      s.ok = true; s.at = Date.now(); s.error = null;
    } catch (e) {
      // Keep the last good list for up to 15 minutes, so a hiccup doesn't make the total jump.
      s.error = e.message;
      if (!(s.at && Date.now() - s.at < 15 * 60e3)) { s.ok = false; s.pairs = null; }
    }
  }
  async function loadDex() {
    if (!cfg.defillama || (dex && Date.now() - dex.at < (cfg.dexEverySeconds || 900) * 1000)) return;
    try {
      const r = await fetchImpl(cfg.defillama, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(30000) });
      if (!r.ok) throw new Error('DefiLlama answered ' + r.status);
      const j = await r.json();
      if (!(j.total24h > 0)) throw new Error('DefiLlama sent no total');
      dex = { at: Date.now(), total: j.total24h, protocols: (j.protocols || []).length };
    } catch (e) { if (!dex || Date.now() - dex.at > 3 * 36e5) dex = { at: Date.now(), error: e.message }; }
  }

  // Work out the totals from the latest pair lists.
  function compute() {
    const coinList = coins(); // [{ id, symbol, price }] (highest market cap first)
    const bySym = {};
    for (const c of coinList) if (c.price > 0) (bySym[c.symbol.toUpperCase()] = bySym[c.symbol.toUpperCase()] || []).push(c);
    // The coin a pair is about: the one with this ticker whose price matches (within maxDiff).
    const coinFor = (sym, usdPrice) => {
      const cands = bySym[sym];
      if (!cands) return undefined; // not a listed coin
      let best = null, bestD = Infinity;
      for (const c of cands) { const d = Math.abs(usdPrice / c.price - 1); if (d < bestD) { bestD = d; best = c; } }
      return bestD <= maxDiff ? best : null; // null: listed ticker but the wrong price
    };
    const rate = { USD: 1 };
    for (const s of STABLE) { const c = (bySym[s] || [])[0]; rate[s] = c && c.price > 0.9 && c.price < 1.1 ? c.price : 1; }
    for (const [sym, cands] of Object.entries(bySym)) if (rate[sym] == null) rate[sym] = cands[0].price;
    // Other quote currencies (EUR, KRW…): the median of what the exchanges' pairs imply.
    const live = list.filter((k) => state[k] && state[k].ok && state[k].pairs);
    const est = {};
    for (const k of live) for (const [b, q, last] of state[k].pairs) {
      if (rate[q] != null || rate[b] == null || !bySym[b] && !STABLE.includes(b)) continue;
      (est[q] = est[q] || []).push(rate[b] / last);
    }
    for (const [q, v] of Object.entries(est)) { v.sort((a, b) => a - b); rate[q] = v[Math.floor(v.length / 2)]; }

    const perCoin = {}, exchanges = [];
    let cex = 0, skipped = 0, unpriced = 0;
    for (const k of list) {
      const s = state[k] || {}, ex = EXCHANGES[k];
      if (!s.ok || !s.pairs) { exchanges.push({ key: k, name: ex.name, ok: false, error: s.error || 'not loaded yet' }); continue; }
      let vol = 0, n = 0;
      for (const [b, q, last, bv] of s.pairs) {
        const r = rate[q];
        if (r == null) { unpriced++; continue; }
        const px = last * r, usd = bv * px;
        if (!(usd >= 0) || usd > maxPairUsd) { skipped++; continue; }
        const base = coinFor(b, px);
        if (base === null) { skipped++; continue; } // a listed ticker at the wrong price
        if (!base && STABLE.includes(b) && Math.abs(px - 1) > 0.1) { skipped++; continue; }
        vol += usd; n++;
        if (base) perCoin[base.id] = (perCoin[base.id] || 0) + usd;
        const quote = (bySym[q] || []).find((c) => Math.abs(r / c.price - 1) <= maxDiff);
        if (quote && quote !== base) perCoin[quote.id] = (perCoin[quote.id] || 0) + usd;
      }
      cex += vol;
      exchanges.push({ key: k, name: ex.name, ok: true, volume: vol, pairs: n, via: s.via, at: new Date(s.at).toISOString(), warning: s.error || undefined });
    }
    const dexTotal = dex && dex.total > 0 ? dex.total : 0;
    const okCount = exchanges.filter((e) => e.ok).length;
    result = {
      at: new Date().toISOString(), total: cex + dexTotal, cex, dex: dexTotal, dexOk: dexTotal > 0, dexError: dex && dex.error,
      exchangesOk: okCount, exchangesTracked: list.length, exchanges: exchanges.sort((a, b) => (b.volume || 0) - (a.volume || 0)),
      coins: perCoin, skippedPairs: skipped, unpricedPairs: unpriced,
      quoteRates: Object.fromEntries(Object.keys(est).sort().map((q) => [q, Number(rate[q].toPrecision(6))])),
    };
    return result;
  }

  async function run() {
    if (running) return result;
    running = true;
    try { await Promise.all([...list.map(load), loadDex()]); compute(); }
    finally { running = false; }
    return result;
  }
  return { run, compute, get: () => result, relayOn };
}

module.exports = createVolume;
module.exports.STABLE = STABLE;
