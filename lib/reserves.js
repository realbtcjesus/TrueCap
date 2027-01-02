// Exchange reserves (added Jan 2, 2027): the coins each exchange holds in its known wallets, from DefiLlama's
// exchange-reserves data (https://defillama.com/cexs), read once every 6 hours and kept on disk.
// Used by the reserves check in server.js (volumeSkips): an exchange can't honestly trade many times
// everything it holds every day.
'use strict';
const fs = require('fs');
const path = require('path');

// TrueCap exchange key -> DefiLlama slug. An exchange missing here, or at $0 on DefiLlama, has no reserve data.
const SLUGS = {
  binance: 'binance-cex', okx: 'okx', bybit: 'bybit', bitfinex: 'bitfinex', gate: 'gate', bitget: 'bitget', gemini: 'gemini',
  htx: 'htx', bitstamp: 'bitstamp', mexc: 'mexc', kucoin: 'kucoin', cryptocom: 'crypto-com', bitkub: 'bitkub', poloniex: 'poloniex',
  bingx: 'bingx', bitvavo: 'bitvavo', indodax: 'indodax', hashkey: 'hashkey-global', korbit: 'korbit', backpack: 'backpack-exchange',
  weex: 'weex', coinw: 'coinw', ourbit: 'ourbit', pionex: 'pionex', bitrue: 'bitrue', toobit: 'toobit', biconomy: 'biconomy.com',
  hotcoin: 'hotcoin', lbank: 'lbank', nonkyc: 'nonkyc', cexio: 'cex.io', coinbase: 'coinbase', kraken: 'kraken', upbit: 'upbit',
  bithumb: 'bithumb', bitunix: 'bitunix', phemex: 'phemex',
};

module.exports = function createReserves({ DATA_DIR, MOCK, log = console.log, slugs = {} }) {
  const map = { ...SLUGS, ...slugs };
  const FILE = path.join(DATA_DIR, 'reserves.json');
  let state = { at: null, bySlug: {}, error: null };
  try { state = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { /* first run */ }
  // Demo mode: DefiLlama's figures from Jan 2, 2027 (in millions), so the checks can be tried offline.
  if (MOCK) state = { at: '2027-01-02T08:00:00Z', error: null, bySlug: Object.fromEntries(Object.entries({ 'binance-cex': 96316, okx: 23954, bybit: 11885, bitfinex: 9537, gate: 4510, bitget: 4436, gemini: 3151, htx: 3008, bitstamp: 2965, mexc: 2846, kucoin: 1792, 'crypto-com': 1540, bitkub: 969, poloniex: 934, bingx: 761, bitvavo: 546, indodax: 370, korbit: 316, 'backpack-exchange': 259, weex: 169, coinw: 145, ourbit: 90, pionex: 75, bitrue: 54, toobit: 51, 'biconomy.com': 43, hotcoin: 10, lbank: 7, 'hashkey-global': 4, nonkyc: 2 }).map(([k, m]) => [k, m * 1e6])) };
  async function refresh() {
    if (MOCK) return;
    try {
      const r = await fetch('https://api.llama.fi/protocols', { headers: { 'user-agent': 'TrueCap market data' }, signal: AbortSignal.timeout(60e3) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const list = await r.json();
      const bySlug = {};
      for (const p of list) if (p.category === 'CEX' && p.slug) bySlug[p.slug] = Math.round(p.tvl || 0);
      if (Object.keys(bySlug).length < 20) throw new Error('too few exchanges in the answer');
      state = { at: new Date().toISOString(), bySlug, error: null };
      try { fs.writeFileSync(FILE, JSON.stringify(state)); } catch { /* disk */ }
    } catch (e) { state.error = e.message; log('Reserves: ' + e.message); }
  }
  if (!MOCK) { setTimeout(refresh, 20e3); setInterval(refresh, 6 * 36e5); }
  // Reserves in dollars for an exchange key: a number, or null when DefiLlama has none.
  function get(key) { const s = map[key]; const v = s ? state.bySlug[s] : null; return v > 0 ? v : null; }
  function status() { return { at: state.at, error: state.error, exchanges: Object.keys(state.bySlug).length }; }
  return { get, status, refresh, slugs: map };
};
