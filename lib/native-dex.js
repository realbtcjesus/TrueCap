'use strict';
// Trading on exchanges built into a blockchain itself, which DexPaprika's pool lists don't cover:
//
//   THORChain   every swap goes through RUNE pools. From THORChain's own data service (Midgard): the
//               total swap volume over the last 24 hours (24 hourly buckets). Each pool trade counts,
//               so a BTC -> ETH swap, which trades BTC for RUNE and then RUNE for ETH, counts as two RUNE
//               trades, the same way two trades on any exchange would. Counted for RUNE.
//   Hyperliquid its built-in spot exchange (HyperCore), from Hyperliquid's own API: each token's 24h traded
//               value across its markets. Only tokens matched by their HyperCore token number in
//               config (never by ticker, since anyone can make a token with any name), and only while
//               the price there is close to the coin's price. Bridged copies of other coins (UBTC, UETH…)
//               aren't counted for the original coin, the same as wrapped tokens elsewhere.
//   Osmosis     the main Cosmos exchange, from Numia's public Osmosis data: each token's 24h volume,
//               for coins that are native to Cosmos chains (listed in config) and matched by the
//               CoinGecko id Osmosis's own token registry gives them. Bridged copies of BTC, ETH or
//               stablecoins aren't counted.
//
// The result has the same shape as lib/dex.js's ({ coins: { id: usd }, pools: { id: [rows] } }) and is
// added to it, so coin pages list these markets and the coin's own volume includes them.

module.exports = function createNativeDex({ fetchImpl, cfg = {}, coins, log = console.log, mock = false }) {
  let result = null, running = false;
  const UA = { accept: 'application/json', 'user-agent': 'TrueCap (truecap.net)' };
  const getJson = async (url, opts = {}) => {
    const r = await fetchImpl(url, { ...opts, headers: { ...UA, ...(opts.headers || {}) }, signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw new Error(`${r.status} from ${new URL(url).host}`);
    return r.json();
  };
  const near = (a, b, pct) => a > 0 && b > 0 && Math.abs(a / b - 1) * 100 <= pct;

  async function thorchain(out, status) {
    const T = cfg.thorchain || {};
    if (T.enabled === false) return;
    const j = await getJson(T.url || 'https://gateway.liquify.com/chain/thorchain_midgard/v2/history/swaps?interval=hour&count=24');
    const iv = j.intervals || [];
    if (iv.length < 20) throw new Error('THORChain sent too few hours');
    const usd = iv.reduce((t, i) => t + (Number(i.totalVolumeUSD) || 0), 0) / 100; // Midgard's USD figures are in cents
    const id = T.coin || 'thorchain';
    if (!(usd > 0)) throw new Error('THORChain sent no volume');
    add(out, id, { dex: 'THORChain', network: 'thorchain', volumeUsd: usd, liquidityUsd: null, pool: 'all pools', tokens: [id, null] });
    status.thorchain = { ok: true, volumeUsd: usd };
  }

  async function hyperliquid(out, status) {
    const H = cfg.hyperliquid || {};
    if (H.enabled === false) return;
    const map = H.tokens || { 150: 'hyperliquid' }; // HyperCore token number -> coin id
    const [meta, ctx] = await getJson(H.url || 'https://api.hyperliquid.xyz/info', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'spotMetaAndAssetCtxs' }) });
    const uni = {}; for (const u of meta.universe || []) uni[u.name] = u;
    const byCoin = {};
    for (const c of ctx || []) {
      const u = uni[c.coin]; if (!u) continue;
      const id = map[u.tokens[0]]; if (!id) continue;
      const v = Number(c.dayNtlVlm) || 0, px = Number(c.markPx) || 0;
      const e = byCoin[id] || (byCoin[id] = { v: 0, px: 0, best: 0 });
      e.v += v; if (v >= e.best) { e.best = v; e.px = px; }
    }
    const list = coins();
    let n = 0;
    for (const [id, e] of Object.entries(byCoin)) {
      const c = list.find((k) => k.id === id);
      if (!c || !(e.v > 0) || !near(e.px, c.price, H.maxDiffPct || 10)) continue; // wrong price: not trusted
      add(out, id, { dex: 'Hyperliquid spot', network: 'hyperliquid', volumeUsd: e.v, liquidityUsd: null, pool: 'all markets', tokens: [id, null] }); n++;
    }
    status.hyperliquid = { ok: true, coins: n };
  }

  async function osmosis(out, status) {
    const O = cfg.osmosis || {};
    if (O.enabled === false) return;
    const allow = new Set(O.coins || ['osmosis', 'cosmos', 'celestia', 'injective-protocol', 'akash-network', 'dydx-chain', 'stride', 'juno-network', 'stargaze', 'secret', 'kujira', 'persistence', 'axelar', 'sei-network', 'neutron-3', 'saga-2']);
    const rows = await getJson(O.url || 'https://public-osmosis-api.numia.xyz/tokens/v2/all');
    const list = coins();
    let n = 0;
    const seen = {};
    for (const t of rows || []) {
      const id = t.coingecko_id;
      if (!id || !allow.has(id) || !(t.volume_24h > 0)) continue;
      const c = list.find((k) => k.id === id);
      if (!c || !near(Number(t.price), c.price, O.maxDiffPct || 10)) continue;
      if (seen[id]) continue; // one entry per coin (the busiest)
      seen[id] = true;
      add(out, id, { dex: 'Osmosis', network: 'osmosis', volumeUsd: t.volume_24h, liquidityUsd: t.liquidity || null, pool: 'all pools', tokens: [id, null] }); n++;
    }
    status.osmosis = { ok: true, coins: n };
  }

  function add(out, id, row) { out.coins[id] = (out.coins[id] || 0) + row.volumeUsd; (out.pools[id] = out.pools[id] || []).push(row); }

  async function run() {
    if (running || mock) return; running = true;
    const out = { coins: {}, pools: {} }, status = {};
    for (const [name, fn] of [['thorchain', thorchain], ['hyperliquid', hyperliquid], ['osmosis', osmosis]]) {
      try { await fn(out, status); } catch (e) {
        status[name] = { ok: false, error: e.message };
        // keep the last good figure for that exchange for up to 3 hours
        const prev = result && result.parts && result.parts[name];
        if (prev && Date.now() - Date.parse(result.at) < 3 * 36e5) for (const [id, rows] of Object.entries(prev)) for (const r of rows) add(out, id, r);
        log(`Built-in exchange volume: ${name} failed (${e.message}).`);
      }
    }
    // remember each exchange's rows, for the fallback above
    const parts = {};
    for (const [id, rows] of Object.entries(out.pools)) for (const r of rows) { const k = r.network; ((parts[k] = parts[k] || {})[id] = parts[k][id] || []).push(r); }
    result = { at: new Date().toISOString(), coins: out.coins, pools: out.pools, status, parts };
    running = false;
  }
  return { run, get: () => result };
};
