// CoinMarketCap: a third opinion next to CoinGecko and CoinPaprika (free Basic plan, a key in
// COINMARKETCAP_API_KEY on the hosting service).
//   - its top `limit` coins (price, volume, supply, when it added the coin) every everyMinutes
//     (2,000 coins cost 10 credits; every 2 hours that's about 3,600 of the plan's 15,000 a month)
//   - its id map with each token's contract address, once a day (free: 0 credits)
// TrueCap matches CoinMarketCap's coins to its own by contract address first (exact), then by ticker
// with a price within 3% or a market cap within 3x, the same way it matches CoinPaprika's.

function createCmc({ fetchImpl, key, cfg = {}, log = console.log }) {
  const base = (cfg.base || 'https://pro-api.coinmarketcap.com').replace(/\/$/, '');
  let list = null, error = null, map = null, mapAt = 0, credits = { used: 0, day: '' };
  const get = async (p) => {
    const r = await fetchImpl(base + p, { headers: { accept: 'application/json', 'X-CMC_PRO_API_KEY': key }, signal: AbortSignal.timeout(30000) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error('CoinMarketCap answered ' + r.status + (j.status && j.status.error_message ? ': ' + j.status.error_message : ''));
    const d = new Date().toISOString().slice(0, 10);
    if (credits.day !== d) credits = { used: 0, day: d };
    credits.used += (j.status && j.status.credit_count) || 0;
    return j;
  };
  async function run() {
    if (!key) { error = 'no key (set COINMARKETCAP_API_KEY)'; return; }
    try {
      if (!list || Date.now() - list.at >= (cfg.everyMinutes ?? 120) * 60e3 - 30e3) {
        const j = await get(`/v1/cryptocurrency/listings/latest?start=1&limit=${cfg.limit ?? 2000}&convert=USD&sort=market_cap&cryptocurrency_type=all&aux=date_added,platform,max_supply,circulating_supply,total_supply,tags`);
        list = { at: Date.now(), coins: (j.data || []).map((c) => { const q = (c.quote && c.quote.USD) || {}; return {
          id: c.id, slug: c.slug, symbol: String(c.symbol).toUpperCase(), name: c.name, rank: c.cmc_rank, price: q.price, cap: q.market_cap, volume: q.volume_24h,
          circulating: c.circulating_supply, total: c.total_supply, max: c.max_supply, added: c.date_added,
          platform: c.platform ? { name: c.platform.slug, address: c.platform.token_address } : null, tags: (c.tags || []).slice(0, 12) }; }) };
      }
      if (!map || Date.now() - mapAt > 24 * 36e5) {
        const j = await get('/v1/cryptocurrency/map?listing_status=active&limit=5000&sort=cmc_rank');
        map = new Map((j.data || []).filter((c) => c.platform && c.platform.token_address).map((c) => [c.id, { platform: c.platform.slug, address: c.platform.token_address }]));
        mapAt = Date.now();
      }
      error = null;
    } catch (e) { error = e.message; log('CoinMarketCap: ' + e.message); }
  }

  // Match TrueCap's coins (top 250) to CoinMarketCap's. addressOf: TrueCap id -> [[network, address]].
  let matched = new Map(), matchedAt = 0;
  function match(coins, addressOf = () => []) {
    if (!list) return matched;
    const bySym = {}, byAddr = new Map();
    for (const c of list.coins) {
      (bySym[c.symbol] = bySym[c.symbol] || []).push(c);
      if (c.platform && c.platform.address) byAddr.set(String(c.platform.address).toLowerCase(), c);
    }
    const out = new Map(), used = new Set();
    for (const c of coins) {
      if (c.isXbt) continue;
      let m = null;
      for (const [, addr] of addressOf(c.id) || []) { const k = byAddr.get(String(addr).toLowerCase()); if (k && !used.has(k.id)) { m = k; break; } }
      if (!m) {
        let best = Infinity;
        for (const k of bySym[String(c.origSymbol || c.symbol).toUpperCase()] || []) {
          if (used.has(k.id) || !(k.price > 0)) continue;
          const dp = c.current_price > 0 ? Math.abs(c.current_price / k.price - 1) : Infinity;
          const d = dp < 0.03 ? dp - 10 : Math.abs(Math.log((c.market_cap || 1) / (k.cap || 1)));
          if (d < best) { best = d; m = k; }
        }
        if (m && best >= 0 && best > Math.log(3)) m = null;
      }
      if (m) { out.set(c.id, m); used.add(m.id); }
    }
    matched = out; matchedAt = Date.now();
    return out;
  }
  return { run, match, get: (id) => matched.get(id) || null, list: () => (list ? list.coins : []), at: () => (list ? list.at : 0), error: () => error, credits: () => credits, hasKey: !!key, matchedCount: () => matched.size };
}

module.exports = createCmc;
