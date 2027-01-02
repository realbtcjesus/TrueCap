// Each coin's 24h volume on decentralized exchanges (DEXs), from DexPaprika's pool lists.
//
// DEXs have no single price list like Binance's. Trading happens in many separate pools, and anyone can
// make a token with any name, or trade a thin pool back and forth to fake its volume. So:
//   - For each blockchain, TrueCap asks DexPaprika for the busiest pools that hold at least
//     minLiquidityUsd and had at least minTxns24h trades in the last day (filtered on DexPaprika's side).
//   - A pool whose 24h volume is more than maxVolumeToLiquidity times the money in it is left out
//     (that's what fake volume usually looks like).
//   - Pools are matched to coins by their tokens' contract addresses only (never by ticker), from
//     token-addresses.json, CoinPaprika's contract lists and the wrapped versions of chain coins
//     (WETH counts as ETH, WSOL as SOL, WBNB as BNB…).
//   - A pool's volume counts for both of its coins, the same way a pair on a centralized exchange does.
// With a free DexPaprika key (DEXPAPRIKA_KEY on the hosting service) it refreshes every everyMinutes;
// without one, every keylessEveryMinutes, to stay inside the no-key allowance.

const fs = require('fs');

// CoinPaprika's platform ids -> DexPaprika's network ids (Hyperliquid's ids are HyperCore token ids, not EVM addresses, so they're left out)
const PLATFORM = {
  'eth-ethereum': 'ethereum', 'bnb-bnb': 'bsc', 'bnb-binance-coin': 'bsc', 'sol-solana': 'solana', 'arb-arbitrum': 'arbitrum',
  'base-base': 'base', 'op-optimism': 'optimism', 'trx-tron': 'tron', 'avax-avalanche': 'avalanche', 'matic-polygon': 'polygon',
  'pol-polygon-ecosystem-token': 'polygon', 'apt-aptos': 'aptos', 'sui-sui': 'sui', 'mnt-mantle': 'mantle', 'toncoin-the-open-network': 'ton',
  'zksync-zksync': 'zksync', 'celo-celo': 'celo', 'cro-cronos': 'cronos', 'linea-linea': 'linea', 'unichain-unichain': 'unichain',
  'ftm-fantom': 'fantom', 'monad-monad': 'monad', 'sei-sei': 'sei', 'robinhood-robinhood': 'robinhood',
  's-sonic': 'sonic', 'scr-scroll': 'scroll', 'bera-berachain': 'berachain', 'ron-ronin': 'ronin',
};
// The wrapped versions of chain coins, which is how those coins trade on DEXs. (WBTC and cbBTC are
// separate tokens backed by bitcoin; like CoinGecko, TrueCap doesn't count them as BTC.)
const WRAPPED = [
  ['ethereum', '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2', 'ethereum'],
  ['arbitrum', '0x82af49447d8a07e3bd95bd0d56f35241523fbab1', 'ethereum'],
  ['base', '0x4200000000000000000000000000000000000006', 'ethereum'],
  ['optimism', '0x4200000000000000000000000000000000000006', 'ethereum'],
  ['solana', 'So11111111111111111111111111111111111111112', 'solana'],
  ['bsc', '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c', 'binancecoin'],
  ['avalanche', '0xb31f66aa3c1e785363f0875a1b74e27b85fd66c7', 'avalanche-2'],
  ['polygon', '0x0d500b1d8e8ef31e21c99d1db9a6444d3adf1270', 'polygon-ecosystem-token'],
  ['tron', 'TNUC9Qb1rRpS5CbWLmNMxXBjyFoydXjWFR', 'tron'],
  ['hyperevm', '0x5555555555555555555555555555555555555555', 'hyperliquid'],
  ['sonic', '0x039e2fb66102314ce7b64ce5ce3e5183bc94ad38', 'sonic-3'],
  ['mantle', '0x78c1b0c915c4faa5fffa6cabf0219da63d7f4cb8', 'mantle'],
  ['sui', '0x2::sui::SUI', 'sui'],
  ['unichain', '0x4200000000000000000000000000000000000006', 'ethereum'],
  // Uniswap v4 and others list a chain's own coin as the "zero" address
  ['ethereum', '0x0000000000000000000000000000000000000000', 'ethereum'],
  ['base', '0x0000000000000000000000000000000000000000', 'ethereum'],
  ['arbitrum', '0x0000000000000000000000000000000000000000', 'ethereum'],
  ['optimism', '0x0000000000000000000000000000000000000000', 'ethereum'],
  ['unichain', '0x0000000000000000000000000000000000000000', 'ethereum'],
  ['bsc', '0x0000000000000000000000000000000000000000', 'binancecoin'],
  ['avalanche', '0x0000000000000000000000000000000000000000', 'avalanche-2'],
  ['polygon', '0x0000000000000000000000000000000000000000', 'polygon-ecosystem-token'],
];
const EVM = new Set(['ethereum', 'bsc', 'arbitrum', 'base', 'optimism', 'avalanche', 'polygon', 'hyperevm', 'sonic', 'mantle', 'linea', 'unichain', 'zksync', 'celo', 'cronos', 'fantom', 'monad', 'robinhood', 'scroll', 'berachain', 'ronin', 'sei', 'plasma', 'katana', 'megaeth', 'flow_evm', 'bob_network', 'x_layer', 'tempo', 'arc']);
// Sui and Aptos write addresses short or long (0x2::sui::SUI = 0x000…002::sui::SUI): always the long form.
const MOVE = new Set(['sui', 'aptos']);
const moveAddr = (a) => { const m = String(a).match(/^0x([0-9a-fA-F]+)(::.*)?$/); return m ? '0x' + m[1].toLowerCase().padStart(64, '0') + (m[2] || '') : String(a); };
const keyOf = (net, addr) => net + ':' + (EVM.has(net) ? String(addr).toLowerCase() : MOVE.has(net) ? moveAddr(addr) : String(addr));

function createDex({ fetchImpl, cfg = {}, file, key = '', log = console.log }) {
  const base = (cfg.base || 'https://api.dexpaprika.com').replace(/\/$/, '');
  const networks = cfg.networks || ['ethereum', 'solana', 'bsc', 'base', 'arbitrum', 'polygon', 'avalanche', 'optimism', 'tron', 'sui', 'hyperevm', 'sonic', 'aptos', 'ton', 'mantle', 'unichain', 'linea', 'zksync'];
  const minLiq = cfg.minLiquidityUsd ?? 100000, minTx = cfg.minTxns24h ?? 500, maxRatio = cfg.maxVolumeToLiquidity ?? 50;
  // Without a key, fewer pages per blockchain, so a day's runs stay inside the no-key allowance (about 10,000 requests a month).
  const minPoolVol = cfg.minPoolVolumeUsd ?? 25000, maxPages = key ? cfg.maxPagesPerNetwork ?? 5 : cfg.keylessMaxPages ?? 2;
  const gapMs = key ? (cfg.gapMsWithKey ?? 2500) : (cfg.gapMsKeyless ?? 7000);
  let book = new Map();    // network:address -> coin id
  let addrsOf = new Map(); // coin id -> [network:address] (its own token contracts, not wrapped chain coins)
  // Targeted lookups (since Jan 1, 2027): the busiest-pools scan only sees pools with at least minTxns24h
  // trades, which misses stablecoin pools (few, large trades) and small tokens' pools. For coins the
  // listing check says TrueCap barely sees (targets()), each of their contracts is looked up directly, with
  // the same liquidity and fake-volume filters and a lower trade minimum (targetMinTxns24h).
  let targetPools = new Map(); // pool id -> { ids, row, at }
  let targetsRunning = false, lastTargets = 0, targetStats = null;
  let fromFile = 0, fromPaprika = 0;
  let result = null, running = false, lastRun = 0, error = null;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ---------- the address book ----------
  let fileCache = { at: 0, data: {} };
  function readFile() {
    try { const st = fs.statSync(file); if (st.mtimeMs !== fileCache.at) fileCache = { at: st.mtimeMs, data: JSON.parse(fs.readFileSync(file, 'utf8')).coins || {} }; }
    catch { fileCache = { at: 0, data: {} }; }
    return fileCache.data;
  }
  // ids: the coins TrueCap lists in full; paprikaContracts: id -> [{ platform, contract }] (from CoinPaprika)
  // extra: [[id, network, address]] added as they are (e.g. listed-tier coins as "paprika:<id>").
  function buildBook(ids, paprikaContracts = {}, extra = []) {
    const want = new Set([...ids, ...extra.map((x) => x[0])]), b = new Map();
    for (const [net, addr, id] of WRAPPED) if (want.has(id)) b.set(keyOf(net, addr), id);
    const f = readFile(); fromFile = 0; fromPaprika = 0;
    for (const [id, list] of Object.entries(f)) {
      if (!want.has(id)) continue;
      for (const [net, addr] of list) { const k = keyOf(net, addr); if (!b.has(k)) { b.set(k, id); fromFile++; } }
    }
    for (const [id, list] of Object.entries(paprikaContracts)) {
      if (!want.has(id)) continue;
      for (const c of list || []) {
        const net = PLATFORM[c.platform]; if (!net || !c.contract) continue;
        if (EVM.has(net) && !/^0x[0-9a-fA-F]{40}$/.test(c.contract)) continue; // e.g. a HyperCore id, not a contract address
        const k = keyOf(net, c.contract); if (!b.has(k)) { b.set(k, id); fromPaprika++; }
      }
    }
    for (const [id, net, addr] of extra) {
      if (!net || !addr || !networks.includes(net)) continue;
      if (EVM.has(net) && !/^0x[0-9a-fA-F]{40}$/.test(addr)) continue;
      const k = keyOf(net, addr); if (!b.has(k)) { b.set(k, id); fromPaprika++; }
    }
    const wrapped = new Set(WRAPPED.map(([n, a]) => keyOf(n, a))), r = new Map();
    for (const [k, id] of b) if (!wrapped.has(k)) (r.get(id) || r.set(id, []).get(id)).push(k);
    book = b; addrsOf = r;
  }

  // ---------- reading the pools ----------
  async function get(p) {
    const headers = { accept: 'application/json' };
    if (key) headers.authorization = key;
    const r = await fetchImpl(base + p, { headers, signal: AbortSignal.timeout(30000) });
    if (r.status === 429) throw new Error('rate limited');
    if (!r.ok) throw new Error('DexPaprika answered ' + r.status);
    return r.json();
  }
  async function run() {
    if (running) return result;
    const every = (key ? cfg.everyMinutes ?? 30 : cfg.keylessEveryMinutes ?? 120) * 60e3;
    if (result && Date.now() - lastRun < every - 30e3) return result;
    running = true; lastRun = Date.now();
    const coins = {}, top = {}, byNetwork = {};
    let used = 0, skippedFake = 0, unmatched = 0, unmatchedUsd = 0, calls = 0, failed = 0, matchedUsd = 0;
    try {
      for (const net of networks) {
        const st = byNetwork[net] = { pools: 0, volume: 0, pages: 0 };
        let cursor = null;
        try {
          for (let page = 0; page < maxPages; page++) {
            const q = `/networks/${net}/pools/search?limit=100&order_by=volume_usd_24h&sort=desc&liquidity_usd_min=${minLiq}&txns_24h_min=${minTx}${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`;
            const d = await get(q); calls++; st.pages++;
            const rows = d.results || [];
            let lowest = Infinity;
            for (const p of rows) {
              const v = Number(p.volume_usd_24h) || 0, liq = Number(p.liquidity_usd) || 0;
              lowest = Math.min(lowest, v);
              if (!(v > 0)) continue;
              if (liq > 0 && v > liq * maxRatio) { skippedFake++; continue; }
              const ids = [...new Set((p.tokens || []).map((t) => book.get(keyOf(net, t.id))).filter(Boolean))];
              if (!ids.length) { unmatched++; unmatchedUsd += v; continue; }
              used++; st.pools++; st.volume += v; matchedUsd += v;
              for (const id of ids) {
                coins[id] = (coins[id] || 0) + v;
                (top[id] = top[id] || []).push({ dex: p.dex_name || p.dex_id, network: net, volumeUsd: v, liquidityUsd: liq, pool: p.id, tokens: (p.tokens || []).map((t) => book.get(keyOf(net, t.id)) || null) });
              }
            }
            if (!d.has_next_page || !d.next_cursor || lowest < minPoolVol) break;
            cursor = d.next_cursor;
            await sleep(gapMs);
          }
        } catch (e) { st.error = e.message; failed++; }
        await sleep(gapMs);
      }
      // Pools found by the targeted lookups and not already counted by the scan above.
      const seenPools = new Set(Object.values(top).flat().map((p) => p.pool));
      const maxAge = (cfg.targetEveryMinutes ?? 180) * 3 * 60e3;
      for (const [pid, t] of targetPools) {
        if (Date.now() - t.at > maxAge) { targetPools.delete(pid); continue; }
        if (seenPools.has(pid)) continue;
        seenPools.add(pid); used++; matchedUsd += t.row.volumeUsd;
        for (const id of t.ids) { coins[id] = (coins[id] || 0) + t.row.volumeUsd; (top[id] = top[id] || []).push({ ...t.row, tokens: t.tokens.map((a) => book.get(keyOf(t.row.network, a)) || null), targeted: true }); }
      }
      for (const id of Object.keys(top)) top[id] = top[id].sort((a, b) => b.volumeUsd - a.volumeUsd).slice(0, 25);
      if (failed === networks.length) throw new Error('every network failed (' + Object.values(byNetwork).map((n) => n.error).filter(Boolean)[0] + ')');
      // totalUsd: every counted pool once (pools of known coins that pass the liquidity and fake-volume filters),
      // TrueCap's own DEX total for the headline volume (Jan 2, 2027; DefiLlama's unfiltered total before).
      result = { at: new Date().toISOString(), coins, pools: top, byNetwork, poolsUsed: used, totalUsd: Math.round(matchedUsd), skippedFake, unmatched, unmatchedUsd, calls, networksFailed: failed,
        addressBook: { entries: book.size, fromFile, fromPaprika, wrapped: WRAPPED.length }, withKey: !!key, targeted: targetStats };
      error = null;
    } catch (e) { error = e.message; log('DEX volume failed: ' + e.message); }
    finally { running = false; }
    return result;
  }
  // Look up the pools of each target coin's contracts directly (ids: coins TrueCap barely sees).
  async function runTargets(ids) {
    if (targetsRunning || !ids || !ids.length) return;
    if (Date.now() - lastTargets < (cfg.targetEveryMinutes ?? 180) * 60e3 - 30e3) return;
    targetsRunning = true; lastTargets = Date.now();
    const maxT = key ? cfg.maxTargets ?? 80 : cfg.keylessMaxTargets ?? 20, minTxT = cfg.targetMinTxns24h ?? 50;
    const st = { at: null, coins: 0, lookups: 0, pools: 0, failed: 0 };
    try {
      for (const id of ids.slice(0, maxT)) {
        const keys = (addrsOf.get(id) || []).slice(0, cfg.targetMaxContracts ?? 3);
        if (keys.length) st.coins++;
        for (const k of keys) {
          const i = k.indexOf(':'), net = k.slice(0, i), addr = k.slice(i + 1);
          try {
            const d = await get(`/networks/${net}/pools/search?token_address=${encodeURIComponent(addr)}&limit=20&order_by=volume_usd_24h&sort=desc&liquidity_usd_min=${minLiq}&txns_24h_min=${minTxT}`);
            st.lookups++;
            for (const p of d.results || []) {
              const v = Number(p.volume_usd_24h) || 0, liq = Number(p.liquidity_usd) || 0;
              if (!(v >= (cfg.targetMinPoolVolumeUsd ?? 5000)) || (liq > 0 && v > liq * maxRatio)) continue;
              const tokens = (p.tokens || []).map((t) => t.id);
              const pids = [...new Set(tokens.map((a) => book.get(keyOf(net, a))).filter(Boolean))];
              if (!pids.length) continue;
              targetPools.set(p.id, { ids: pids, tokens, at: Date.now(), row: { dex: p.dex_name || p.dex_id, network: net, volumeUsd: v, liquidityUsd: liq, pool: p.id } });
              st.pools++;
            }
          } catch (e) { st.failed++; if (/rate limited/.test(e.message)) { await sleep(60e3); } }
          await sleep(gapMs);
        }
      }
      st.at = new Date().toISOString(); targetStats = st;
      log(`DEX targeted lookups: ${st.coins} coins, ${st.lookups} lookups, ${st.pools} pools found${st.failed ? ', ' + st.failed + ' failed' : ''}`);
    } finally { targetsRunning = false; }
  }
  return { run, runTargets, buildBook, get: () => result, error: () => error, withKey: !!key, bookSize: () => book.size, has: (id) => [...book.values()].includes(id), coinFor: (net, addr) => book.get(keyOf(net, addr)) || null };
}

module.exports = createDex;
module.exports.PLATFORM = PLATFORM;
module.exports.WRAPPED = WRAPPED;
module.exports.keyOf = keyOf;
