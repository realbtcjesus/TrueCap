// TrueCap's own circulating supply figures, from free public sources (no sign-ups).
// Checked against each source's live answer on 2026-12-30.
//
//   Fixed issuance schedules (exact, from the current block number):
//     Bitcoin (SPM)  block height from mempool.space x Bitcoin's issuance schedule
//     Dogecoin       block height (Blockchair) x 10,000 DOGE per block since block 600,000
//   What the blockchain reports:
//     Ethereum, Bitcoin Cash, Litecoin, Monero   Blockchair's circulation figure
//     Cardano        Koios (community API): circulation + unclaimed staking rewards
//     Stellar        the Stellar Development Foundation's supply dashboard
//     NEAR           the NEAR network's total supply (all of it circulates)
//     Hedera         Hedera's public mirror node: released supply
//     Hyperliquid    Hyperliquid's own API: circulating supply
//   Stablecoins (USDT, USDC, USDS, DAI…): DefiLlama's count of tokens in circulation on every chain
//
//   Solana         the Solana network's own circulating figure (getSupply), through Helius when HELIUS_API_KEY is set
//
// Not covered (each would need a sign-up, or a judgment about which wallets count as
// circulating): XRP, BNB, TRON, Zcash, and tokens like LINK, UNI, AAVE, SHIB.

const SAT = 1e8;
// Bitcoin: 50 BTC per block, halving every 210,000 blocks (whole satoshis).
function btcSupply(height) {
  let total = 0, h = height + 1, era = 0;
  while (h > 0 && era < 64) {
    const n = Math.min(h, 210000);
    total += n * Math.floor((50 * SAT) / 2 ** era);
    h -= n; era++;
  }
  return total / SAT;
}
// Dogecoin: about 98 billion by block 600,000, then 10,000 per block.
const dogeSupply = (height) => 98e9 + Math.max(0, height - 600000) * 10000;

function createOwnSupply({ fetchImpl, cfg = {}, heliusKey = '', log = console.log }) {
  const getJ = async (url, opts = {}) => {
    const r = await fetchImpl(url, { ...opts, headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0 (TrueCap supply)', ...(opts.headers || {}) }, signal: AbortSignal.timeout(opts.timeoutMs || 20000) });
    if (!r.ok) throw new Error(`answered ${r.status}`);
    return r.json();
  };
  const post = (url, body, timeoutMs) => getJ(url, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' }, timeoutMs });
  const blockchair = (chain) => getJ(`https://api.blockchair.com/${chain}/stats`).then((j) => j.data);

  const SOURCES = {
    bitcoin: { source: 'Bitcoin block height (mempool.space) and its issuance schedule',
      get: async () => btcSupply(Number(await (await fetchImpl('https://mempool.space/api/blocks/tip/height', { signal: AbortSignal.timeout(20000) })).text())) },
    ethereum: { source: 'Blockchair', get: async () => Number((await blockchair('ethereum')).circulation_approximate) / 1e18 },
    'bitcoin-cash': { source: 'Blockchair', get: async () => (await blockchair('bitcoin-cash')).circulation / SAT },
    litecoin: { source: 'Blockchair', get: async () => (await blockchair('litecoin')).circulation / SAT },
    monero: { source: 'Blockchair', get: async () => (await blockchair('monero')).circulation / 1e12 },
    dogecoin: { source: 'Dogecoin block height (Blockchair) and its issuance schedule', get: async () => dogeSupply(Number((await blockchair('dogecoin')).best_block_height)) },
    cardano: { source: 'Koios (Cardano community API)', get: async () => { const t = (await getJ('https://api.koios.rest/api/v1/totals?limit=1'))[0]; return (Number(t.circulation) + Number(t.reward)) / 1e6; } },
    stellar: { source: 'Stellar Development Foundation dashboard', get: async () => Number((await getJ('https://dashboard.stellar.org/api/v2/lumens')).circulatingSupply) },
    near: { source: 'NEAR network (total supply)', get: async () => Number((await post('https://rpc.mainnet.near.org', { jsonrpc: '2.0', id: 'tc', method: 'block', params: { finality: 'final' } })).result.header.total_supply) / 1e24 },
    'hedera-hashgraph': { source: 'Hedera mirror node (released supply)', get: async () => Number((await getJ('https://mainnet-public.mirrornode.hedera.com/api/v1/network/supply')).released_supply) / SAT },
    hyperliquid: { source: 'Hyperliquid API', get: async () => Number((await post('https://api.hyperliquid.xyz/info', { type: 'tokenDetails', tokenId: '0x0d01dc56dcaaca66ad901c959b4011ec' })).circulatingSupply) },
  };
  const skip = new Set(cfg.skip || []);
  const figures = {}; // id -> { supply, source, at } | { error, at }
  let running = false;

  // Solana: the network's own circulating figure (it publishes which accounts don't circulate), through Helius.
  // Solana's supply answer is slow (it adds up every account), so each try gets 90 seconds, and if Helius
  // times out the public Solana node (PublicNode) is asked the same question.
  const solSupply = async (url) => { const j = await post(url, { jsonrpc: '2.0', id: 1, method: 'getSupply', params: [{ excludeNonCirculatingAccountsList: true }] }, 90000); return Number(j.result.value.circulating) / 1e9; };
  if (heliusKey) SOURCES.solana = { source: 'Solana network (getSupply, through Helius or PublicNode)',
    get: async () => { try { return await solSupply(`https://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(heliusKey)}`); } catch (e) { log('Own supply: Solana through Helius failed (' + e.message + '), trying PublicNode'); return solSupply('https://solana-rpc.publicnode.com'); } } };
  async function run(coinIds = []) {
    if (running) return figures;
    running = true;
    try {
      for (const [id, s] of Object.entries(SOURCES)) {
        if (skip.has(id)) continue;
        try { const v = await s.get(); if (!(v > 0) || !isFinite(v)) throw new Error('no figure'); figures[id] = { supply: v, source: s.source, at: Date.now() }; }
        catch (e) { figures[id] = { ...(figures[id] || {}), source: s.source, error: e.message, errorAt: Date.now() }; }
        await new Promise((r) => setTimeout(r, 500)); // gentle with the free services
      }
      // Stablecoins: one list for all of them (US-dollar ones only).
      try {
        const j = await getJ('https://stablecoins.llama.fi/stablecoins?includePrices=false');
        const want = new Set(coinIds);
        for (const a of j.peggedAssets || []) {
          if (!a.gecko_id || !want.has(a.gecko_id) || skip.has(a.gecko_id) || SOURCES[a.gecko_id]) continue;
          const v = a.circulating && a.circulating.peggedUSD;
          if (v > 0) figures[a.gecko_id] = { supply: v, source: 'DefiLlama (stablecoins in circulation on every chain)', at: Date.now(), stable: true };
        }
      } catch (e) { log('Own supply: DefiLlama stablecoins unavailable: ' + e.message); }
    } finally { running = false; }
    return figures;
  }
  // A coin's figure, if it's recent (within 6 hours).
  const get = (id) => { const f = figures[id]; return f && f.supply > 0 && Date.now() - f.at < 6 * 36e5 ? f : null; };
  return { run, get, all: () => figures, covered: () => Object.keys(SOURCES) };
}

module.exports = createOwnSupply;
module.exports.btcSupply = btcSupply;
module.exports.dogeSupply = dogeSupply;
