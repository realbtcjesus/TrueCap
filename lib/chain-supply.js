// Total supply read straight from the blockchains, for tokens that live on one chain.
//
// For each top-250 token whose contract is on a single blockchain (token-addresses.json), TrueCap asks
// that chain's own public connection for the token's totalSupply() and decimals(), every everyHours.
// That figure is exact: it's what the contract itself says exists. It's used to:
//   - show the verified total supply (and the fully diluted value from it, when there's no maximum),
//     when it's consistent with the referees' circulating figure (server.js applySupply). A total well
//     below circulating usually means the listed contract is a bridged copy, so it isn't used.
// "Circulating" itself still involves a judgment about team and treasury wallets, so it isn't read here.
// Tokens on several chains (bridged copies) are skipped: adding the copies up double-counts.
// Solana tokens are read through Helius (HELIUS_API_KEY); without a key they're skipped.

const RPC = {
  ethereum: 'https://ethereum-rpc.publicnode.com',
  bsc: 'https://bsc-dataseed.bnbchain.org',
  base: 'https://mainnet.base.org',
  arbitrum: 'https://arb1.arbitrum.io/rpc',
  polygon: 'https://polygon-rpc.com',
  avalanche: 'https://api.avax.network/ext/bc/C/rpc',
  optimism: 'https://mainnet.optimism.io',
};

function createChainSupply({ fetchImpl, heliusKey = '', addresses, cfg = {}, log = console.log }) {
  const figures = {}; // id -> { total, network, address, at } or { error }
  let running = false, lastRun = 0;
  const rpc = async (url, method, params) => {
    const r = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error('answered ' + r.status);
    const j = await r.json();
    if (j.error) throw new Error(j.error.message || 'error');
    return j.result;
  };
  const big = (hex) => (hex && hex !== '0x' ? BigInt(hex) : null);
  async function evmTotal(net, addr) {
    const [ts, dec] = await Promise.all([rpc(RPC[net], 'eth_call', [{ to: addr, data: '0x18160ddd' }, 'latest']), rpc(RPC[net], 'eth_call', [{ to: addr, data: '0x313ce567' }, 'latest'])]);
    const t = big(ts), d = big(dec);
    if (t == null || d == null || d > 36n) throw new Error('not a standard token');
    return Number(t) / 10 ** Number(d);
  }
  async function solTotal(mint) {
    const v = await rpc(`https://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(heliusKey)}`, 'getTokenSupply', [mint]);
    return Number(v.value.uiAmountString);
  }
  async function run(ids) {
    if (running || Date.now() - lastRun < (cfg.everyHours ?? 6) * 36e5 - 60e3) return;
    running = true; lastRun = Date.now();
    try {
      const book = addresses() || {};
      for (const id of ids) {
        const list = book[id] || [];
        const nets = new Set(list.map(([n]) => n));
        if (nets.size !== 1) continue; // several chains: skip (bridged copies)
        const [net, addr] = list[0];
        if (!RPC[net] && !(net === 'solana' && heliusKey)) continue;
        try {
          const total = net === 'solana' ? await solTotal(addr) : await evmTotal(net, addr);
          if (!(total > 0) || !isFinite(total)) throw new Error('no figure');
          figures[id] = { total, network: net, address: addr, at: Date.now() };
        } catch (e) { figures[id] = { ...(figures[id] || {}), network: net, address: addr, error: e.message, errorAt: Date.now() }; }
        await new Promise((r) => setTimeout(r, 300));
      }
    } finally { running = false; }
  }
  const get = (id) => { const f = figures[id]; return f && f.total > 0 && Date.now() - f.at < 2 * (cfg.everyHours ?? 6) * 36e5 ? f : null; };
  return { run, get, all: () => figures, RPC };
}

module.exports = createChainSupply;
module.exports.RPC = RPC;
