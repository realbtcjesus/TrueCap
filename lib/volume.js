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
// Only real coins are counted: TrueCap's own list plus CoinPaprika's top 2,000. A pair whose price
// is far from the coin's price is left out (usually a different coin with the same ticker, or a
// broken market), and so are tokens neither list knows, such as an exchange's own tokenized stocks
// (Bitget reports well over $100B a day on those) and tiny tokens.
//
// Binance and Bybit refuse US servers, so they're read through TrueCap's helper in Frankfurt
// (relay.js) when RELAY_URL and RELAY_KEY are set. Any other exchange that refuses is retried
// through the helper too.

const { EXCHANGES, fetchPairs } = require('./tickers');

// Tokenized shares and funds, by name (e.g. "SPDR S&P 500 Tokenized Stock (Reality)", "Tesla xStock").
const STOCK = /tokeni[sz]ed (stock|etf|equity|fund)|\bxstock\b|\bstock token\b/i;
const STABLE = ['USDT', 'USDC', 'FDUSD', 'DAI', 'TUSD', 'BUSD', 'USD1', 'USDE', 'PYUSD', 'USDD', 'USDS', 'USDP', 'RLUSD'];

function createVolume({ fetchImpl, cfg = {}, relay = {}, coins, known = () => [], skip = () => ({}), skipPair = () => ({}), log = console.log, mock = false }) {
  // (an exchange named in config.json that this version of lib/tickers.js doesn't know is skipped, not fatal)
  const list = (cfg.exchanges || Object.keys(EXCHANGES)).filter((k) => { if (EXCHANGES[k]) return true; log(`Volume: unknown exchange "${k}" in config.json, skipped (is lib/tickers.js up to date?)`); return false; });
  const maxDiff = (cfg.maxDiffPct || 25) / 100;
  const maxPairUsd = cfg.maxPairUsd || 20e9; // one pair over this is bad data (Binance's BTC/USDT is about $1-2B a day)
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
    // Other real coins TrueCap doesn't list (CoinPaprika's top 2,000): counted in the total, price-checked too.
    // (Not tokenized stocks and ETFs: CoinPaprika lists exchanges' own, such as Bitget's "Reality" stocks.)
    const extra = known().filter((k) => k.price > 0 && !STOCK.test(k.name || '')).map((k) => ({ id: 'x:' + k.id, symbol: k.symbol, price: k.price, extra: true }));
    const onlyKnown = cfg.onlyKnownCoins !== false && extra.length > 0;
    const bySym = {};
    for (const c of [...coinList, ...extra]) if (c.price > 0) (bySym[c.symbol.toUpperCase()] = bySym[c.symbol.toUpperCase()] || []).push(c);
    // The coin a pair is about: the one with this ticker whose price matches (within maxDiff).
    const coinFor = (sym, usdPrice) => {
      const cands = bySym[sym];
      if (!cands) return undefined; // not a listed coin
      let best = null, bestD = Infinity;
      // TrueCap's own coins first; CoinPaprika's only when none of TrueCap's matches the price.
      for (const c of cands) { const d = Math.abs(usdPrice / c.price - 1) + (c.extra ? 1 : 0); if (d < bestD) { bestD = d; best = c; } }
      if (best && best.extra) bestD -= 1;
      return bestD <= maxDiff ? best : null; // null: listed ticker but the wrong price
    };
    const rate = { USD: 1 };
    for (const s of STABLE) { const c = (bySym[s] || [])[0]; rate[s] = c && c.price > 0.9 && c.price < 1.1 ? c.price : 1; }
    for (const [sym, cands] of Object.entries(bySym)) if (rate[sym] == null) rate[sym] = cands[0].price;
    // Other quote currencies (EUR, KRW…): the median of what the exchanges' pairs imply.
    // Exchanges left out of the count (and so of prices): by hand (cfg.exclude) or because the exchange
    // check found their reported volume far out of line with their order books. { key: reason }
    const out = skip() || {};
    const outPairs = skipPair() || {}; // single exchange-coin markets left out (exchange key -> { coin symbol: reason })
    const live = list.filter((k) => !out[k] && state[k] && state[k].ok && state[k].pairs);
    const est = {};
    for (const k of live) for (const [b, q, last] of state[k].pairs) {
      if (rate[q] != null || rate[b] == null || !bySym[b] && !STABLE.includes(b)) continue;
      (est[q] = est[q] || []).push(rate[b] / last);
    }
    for (const [q, v] of Object.entries(est)) { v.sort((a, b) => a - b); rate[q] = v[Math.floor(v.length / 2)]; }

    const perCoin = {}, exchanges = [];
    let cex = 0, skipped = 0, unpriced = 0, unknownPairs = 0, unknownUsd = 0;
    const extraStats = {}; // CoinPaprika coins TrueCap doesn't list in full: a volume-weighted price and their markets
    const coinMarkets = {}; // TrueCap's own coins: every market they're the base of (for coin pages)
    const coinEx = {}; // every coin (both tiers): its base-side volume on each exchange (for the listing rules)
    const unknownSyms = {}; // tickers TrueCap doesn't know at all: volume by exchange (new-coin discovery, Jan 2, 2027)
    for (const k of list) {
      const s = state[k] || {}, ex = EXCHANGES[k];
      if (!s.ok || !s.pairs) { exchanges.push({ key: k, name: ex.name, ok: false, error: s.error || 'not loaded yet' }); continue; }
      // What the exchange reports in coins TrueCap knows (and stablecoins), whether or not it's counted, including
      // markets left out on their own: the figure the reserves check compares with the exchange's reserves.
      let reported = 0;
      for (const [b, q, last, bv] of s.pairs) {
        const r = rate[q]; if (r == null) continue;
        const px = last * r, usd = bv * px; if (!(usd >= 0) || usd > maxPairUsd) continue;
        const base = coinFor(b, px); if (base === null || (!base && onlyKnown && !STABLE.includes(b))) continue;
        reported += usd;
      }
      if (out[k]) { exchanges.push({ key: k, name: ex.name, ok: true, leftOutOfCount: out[k], volume: 0, pairs: 0, reported }); continue; }
      let vol = 0, n = 0, left = 0;
      for (const [b, q, last, bv] of s.pairs) {
        const r = rate[q];
        if (r == null) { unpriced++; continue; }
        const px = last * r, usd = bv * px;
        if (!(usd >= 0) || usd > maxPairUsd) { skipped++; continue; }
        const base = coinFor(b, px);
        if (base === null) { skipped++; continue; } // a known ticker at the wrong price
        if (outPairs[k] && outPairs[k][b]) { left += usd; continue; } // this coin's market here looks inflated
        // Not a known coin (e.g. an exchange's own tokenized stocks, or tiny tokens): left out.
        if (!base && onlyKnown && !STABLE.includes(b)) { unknownPairs++; unknownUsd += usd; left += usd; if (base === undefined) { const u = unknownSyms[b] || (unknownSyms[b] = {}); u[k] = (u[k] || 0) + usd; } continue; }
        if (!base && STABLE.includes(b) && Math.abs(px - 1) > 0.1) { skipped++; continue; }
        vol += usd; n++;
        if (base) { const cid = base.extra ? 'paprika:' + base.id.slice(2) : base.id; const m = coinEx[cid] || (coinEx[cid] = {}); m[k] = (m[k] || 0) + usd; }
        if (base && !base.extra) {
          perCoin[base.id] = (perCoin[base.id] || 0) + usd;
          (coinMarkets[base.id] = coinMarkets[base.id] || []).push({ exchange: ex.name, pair: b + '/' + q, priceUsd: px, volumeUsd: usd });
        }
        if (base && base.extra) {
          const e = extraStats[base.id] || (extraStats[base.id] = { sum: 0, usd: 0, markets: [] });
          e.sum += px * usd; e.usd += usd; e.markets.push({ exchange: ex.name, pair: b + '/' + q, priceUsd: px, volumeUsd: usd });
        }
        const quote = (bySym[q] || []).find((c) => !c.extra && Math.abs(r / c.price - 1) <= maxDiff);
        if (quote && quote !== base) perCoin[quote.id] = (perCoin[quote.id] || 0) + usd;
      }
      cex += vol;
      exchanges.push({ key: k, name: ex.name, ok: true, volume: vol, pairs: n, leftOut: left, reported, via: s.via, at: new Date(s.at).toISOString(), warning: s.error || undefined });
    }
    const extraOut = {};
    for (const [id, e] of Object.entries(extraStats)) {
      if (!(e.usd > 0)) continue;
      extraOut[id.slice(2)] = { price: e.sum / e.usd, volume: e.usd, markets: e.markets.sort((a, b) => b.volumeUsd - a.volumeUsd).slice(0, 60) };
    }
    const dexTotal = dex && dex.total > 0 ? dex.total : 0;
    const okCount = exchanges.filter((e) => e.ok).length;
    result = {
      at: new Date().toISOString(), total: cex + dexTotal, cex, dex: dexTotal, dexOk: dexTotal > 0, dexError: dex && dex.error,
      exchangesOk: okCount, exchangesTracked: list.length, exchanges: exchanges.sort((a, b) => (b.volume || 0) - (a.volume || 0)),
      coins: perCoin, extra: extraOut, coinExchanges: coinEx,
      // TrueCap's own coins: a volume-weighted price across the exchanges' lists (base side only), for coins no live stream covers.
      prices: Object.fromEntries(Object.entries(coinMarkets).map(([id, l]) => { let sum = 0, usd = 0; for (const m of l) { sum += m.priceUsd * m.volumeUsd; usd += m.volumeUsd; } return [id, usd > 0 ? { price: sum / usd, volume: usd, exchanges: new Set(l.map((m) => m.exchange)).size } : null]; }).filter(([, v]) => v)),
      markets: Object.fromEntries(Object.entries(coinMarkets).map(([id, l]) => [id, l.sort((a, b) => b.volumeUsd - a.volumeUsd).slice(0, 200)])),
      // Tickers no list knows, traded on 2+ counted exchanges with at least $100,000 a day: candidates to add.
      newCoinCandidates: Object.entries(unknownSyms).map(([sym, m]) => ({ symbol: sym, usd: Math.round(Object.values(m).reduce((a, b) => a + b, 0)), exchanges: Object.keys(m).sort((a, b) => m[b] - m[a]) })).filter((x) => x.exchanges.length >= 2 && x.usd >= 1e5).sort((a, b) => b.usd - a.usd).slice(0, 60),
      skippedPairs: skipped, unpricedPairs: unpriced, onlyKnownCoins: onlyKnown, knownCoins: bySym ? coinList.length + extra.length : 0, unknownPairs, unknownUsd,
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
  return { run, compute, get: () => result, relayOn, pairsOf: (key) => (state[key] && state[key].ok && state[key].pairs) || [] };
}

module.exports = createVolume;
module.exports.STABLE = STABLE;
module.exports.STOCK = STOCK;
