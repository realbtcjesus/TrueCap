// Automatic token contract check: what the token's own contract lets its admin do.
//
// For every listed token (a coin that lives on another coin's blockchain), TrueCap reads the token's
// contract straight from the blockchain, once a day:
//   - Ethereum and other EVM chains: the contract's code. It looks for the standard functions that let an
//     admin create new tokens (mint), freeze or blacklist wallets, pause all transfers, or swap the code
//     (an upgradeable "proxy", found from the standard storage slots). It also asks the contract for its
//     owner(): an owner of 0x000… means ownership was given up ("renounced").
//   - Solana: the token's mint account, which says outright whether anyone can still mint or freeze, plus
//     Token-2022 extensions (a "permanent delegate" can move tokens out of any wallet; pausable tokens).
// Where the contract addresses come from: CoinGecko's coin list (top coins) and CoinPaprika's contract
// lists (coins beyond the top). A token on several chains is checked on its main chain (Ethereum first).
// Limits, said on every coin page: functions with unusual names can be missed, and copies of the token on
// other blockchains may have different controls.

const RPC = {
  ethereum: 'https://ethereum-rpc.publicnode.com',
  'binance-smart-chain': 'https://bsc-dataseed.bnbchain.org',
  base: 'https://mainnet.base.org',
  'arbitrum-one': 'https://arb1.arbitrum.io/rpc',
  'polygon-pos': 'https://polygon-rpc.com',
  avalanche: 'https://api.avax.network/ext/bc/C/rpc',
  'optimistic-ethereum': 'https://mainnet.optimism.io',
  tron: 'https://api.trongrid.io/jsonrpc', // Tron's Ethereum-style interface (addresses converted from T… to hex)
};
const CHAIN_ORDER = ['ethereum', 'solana', 'binance-smart-chain', 'base', 'arbitrum-one', 'polygon-pos', 'avalanche', 'optimistic-ethereum', 'tron'];
const CHAIN_NAMES = { ethereum: 'Ethereum', solana: 'Solana', 'binance-smart-chain': 'BNB Chain', base: 'Base', 'arbitrum-one': 'Arbitrum', 'polygon-pos': 'Polygon', avalanche: 'Avalanche', 'optimistic-ethereum': 'OP Mainnet', tron: 'Tron', sui: 'Sui', 'the-open-network': 'TON', 'near-protocol': 'NEAR', hyperliquid: 'Hyperliquid', hyperevm: 'HyperEVM' };
// CoinPaprika's contract lists, by chain
const PAPRIKA = { ethereum: 'eth-ethereum', solana: 'sol-solana', 'binance-smart-chain': 'bnb-binance-coin', base: 'base-base', 'arbitrum-one': 'arb-arbitrum', 'polygon-pos': 'matic-polygon', avalanche: 'avax-avalanche', 'optimistic-ethereum': 'op-optimism', tron: 'trx-tron' };

// 4-byte function selectors (Keccak-256 of the signature), as they appear after PUSH4 (0x63) in contract code
const SEL = {
  mint: ['40c10f19' /* mint(address,uint256) */, 'a0712d68' /* mint(uint256) */, '449a52f8' /* mintTo(address,uint256) */, 'cc872b66' /* issue(uint256) */, '4e44d956' /* configureMinter(address,uint256) */, '94d008ef' /* mint(address,uint256,bytes) */],
  freeze: ['f9f92be4' /* blacklist(address) */, '0ecb93c0' /* addBlackList(address) */, '8d1fdf2f' /* freeze(address) */, '44337ea1' /* addToBlacklist(address) */, 'e724529c' /* freezeAccount(address,bool) */, 'f26c159f' /* freezeAccount(address) */, '7c0a893d' /* blockAccount(address) */, 'c83fae91' /* addToBlocklist(address) */, '153b0d1e' /* setBlacklist(address,bool) */, 'f3290d75' /* blacklistAddress(address) */, '9cfe42da' /* addBlacklist(address) */, '9155e083' /* updateBlacklist(address,bool) */, '97c3ccd8' /* ban(address) */],
  seize: ['f3bdc228' /* destroyBlackFunds(address) */, 'e2f72f03' /* wipeFrozenAddress(address) */],
  pause: ['8456cb59' /* pause() */],
  upgradeFn: ['3659cfe6' /* upgradeTo(address) */, '4f1ef286' /* upgradeToAndCall(address,bytes) */],
  roles: ['91d14854' /* hasRole(bytes32,address) */],
};
// storage slots that hold a proxy's implementation (EIP-1967, its beacon, and the older ZeppelinOS slot USDC uses)
const SLOTS = {
  impl: '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc',
  beacon: '0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50',
  zos: '0x7050c9e0f4ca769c69bd3a8ef740bc37934f8e2c036e5a723fd8ee048ed3f8c3',
};

function createTokenCheck({ fetchImpl, getJson, cgBase, heliusKey = '', file, cfg = {}, fs = require('fs'), log = console.log }) {
  let state = { at: 0, results: {} };
  try { state = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* first run */ }
  let book = { cg: null, cgAt: 0, paprika: {}, paprikaAt: 0 };
  let running = false;

  const rpc = async (url, method, params) => {
    const r = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(25000) });
    if (!r.ok) throw new Error('answered ' + r.status);
    const j = await r.json();
    if (j.error) throw new Error(j.error.message || 'error');
    return j.result;
  };
  const addrFromSlot = (v) => (v && /^0x0*$/.test(v) ? null : v && v.length >= 42 ? '0x' + v.slice(-40) : null);
  const has = (code, list) => list.some((s) => code.includes('63' + s));

  // Tron addresses (T…, base58check) -> the 20-byte hex form Tron's Ethereum-style interface expects.
  function tronHex(a) {
    const A = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
    let n = 0n; for (const ch of a) { const i = A.indexOf(ch); if (i < 0) throw new Error('bad Tron address'); n = n * 58n + BigInt(i); }
    let h = n.toString(16); if (h.length % 2) h = '0' + h;
    if (!h.startsWith('41') || h.length !== 50) throw new Error('bad Tron address');
    return '0x' + h.slice(2, 42);
  }
  async function evm(net, addr) {
    const url = RPC[net];
    if (net === 'tron' && /^T/.test(addr)) addr = tronHex(addr);
    const code = (await rpc(url, 'eth_getCode', [addr, 'latest']) || '').toLowerCase();
    if (!code || code === '0x') throw new Error('no contract at this address');
    const [impl, beacon, zos] = await Promise.all(Object.values(SLOTS).map((s) => rpc(url, 'eth_getStorageAt', [addr, s, 'latest']).catch(() => null)));
    let implAddr = addrFromSlot(impl) || addrFromSlot(zos), upgradeable = !!(implAddr || addrFromSlot(beacon));
    if (!implAddr && addrFromSlot(beacon)) { // beacon proxy: ask the beacon for its implementation()
      const r = await rpc(url, 'eth_call', [{ to: addrFromSlot(beacon), data: '0x5c60da1b' }, 'latest']).catch(() => null);
      implAddr = addrFromSlot(r);
    }
    let all = code;
    if (implAddr) all += ((await rpc(url, 'eth_getCode', [implAddr, 'latest']).catch(() => '')) || '').toLowerCase();
    let owner = null;
    const o = await rpc(url, 'eth_call', [{ to: addr, data: '0x8da5cb5b' }, 'latest']).catch(() => null);
    if (o && o.length >= 66) owner = /^0x0*$/.test(o) ? 'renounced' : 'active';
    if (has(all, SEL.upgradeFn)) upgradeable = true;
    return { mint: has(all, SEL.mint), freeze: has(all, SEL.freeze), seize: has(all, SEL.seize), pause: has(all, SEL.pause), upgradeable, roles: has(all, SEL.roles), owner };
  }

  async function sol(mint) {
    const url = heliusKey ? `https://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(heliusKey)}` : 'https://solana-rpc.publicnode.com';
    const v = await rpc(url, 'getAccountInfo', [mint, { encoding: 'jsonParsed' }]);
    const info = v && v.value && v.value.data && v.value.data.parsed && v.value.data.parsed.info;
    if (!info) throw new Error('not a token mint');
    const ext = (info.extensions || []).map((e) => e.extension);
    return { mint: !!info.mintAuthority, freeze: !!info.freezeAuthority, seize: ext.includes('permanentDelegate'), pause: ext.includes('pausableConfig'), upgradeable: false, roles: false, owner: !info.mintAuthority && !info.freezeAuthority && !ext.includes('permanentDelegate') ? 'renounced' : 'active', token2022: v.value.owner === 'TokenzQdBNbLqP5VEhdkAS6EN5ygbRrgjdhjvrRCvfzeW' };
  }

  // Contract addresses: CoinGecko's coin list (by CoinGecko id) and CoinPaprika's contract lists (by CoinPaprika id).
  async function loadBook() {
    const day = 24 * 36e5;
    if (!book.cg || Date.now() - book.cgAt > day) {
      try {
        const list = await getJson(`${cgBase}/coins/list?include_platform=true`);
        book.cg = Object.fromEntries(list.filter((c) => c.platforms && Object.values(c.platforms).some(Boolean)).map((c) => [c.id, c.platforms]));
        book.cgAt = Date.now();
      } catch (e) { log('Token check: CoinGecko coin list failed: ' + e.message); }
    }
    if (Date.now() - book.paprikaAt > day) {
      const next = {};
      for (const [net, p] of Object.entries(PAPRIKA)) {
        try {
          const r = await fetchImpl(`https://api.coinpaprika.com/v1/contracts/${p}`, { signal: AbortSignal.timeout(60000) });
          if (!r.ok) throw new Error('answered ' + r.status);
          for (const k of await r.json()) if (k.active !== false && k.id && k.address) (next[k.id] = next[k.id] || {})[net] = (next[k.id][net] || k.address);
        } catch (e) { log(`Token check: CoinPaprika contracts (${p}) failed: ${e.message}`); }
        await new Promise((r) => setTimeout(r, 1500));
      }
      if (Object.keys(next).length) { book.paprika = next; book.paprikaAt = Date.now(); }
    }
  }
  function contractsOf(c) {
    const p = (book.cg && book.cg[c.id]) || (c.pid && book.paprika[c.pid]) || null;
    if (!p) return null;
    const nets = Object.keys(p).filter((k) => p[k]);
    const home = CHAIN_ORDER.find((n) => nets.includes(n));
    return { home, address: home ? p[home] : null, chains: nets };
  }

  // coins: [{ id, pid }] to check (tokens only: the caller leaves out coins with their own blockchain).
  async function run(coins) {
    if (running) return;
    if (Date.now() - (state.at || 0) < (cfg.everyHours ?? 24) * 36e5 - 60e3 && Object.keys(state.results).length) return;
    running = true;
    try {
      await loadBook();
      const results = {};
      for (const c of coins) {
        const k = contractsOf(c);
        if (!k) continue;
        const base = { chain: k.home || k.chains[0], chainName: CHAIN_NAMES[k.home || k.chains[0]] || k.chains[0], address: k.address || (book.cg && book.cg[c.id] || book.paprika[c.pid] || {})[k.chains[0]], otherChains: k.chains.length - 1 };
        if (!k.home || (k.home !== 'solana' && !RPC[k.home])) { results[c.id] = { ...base, unsupported: true, at: Date.now() }; continue; }
        try {
          const f = k.home === 'solana' ? await sol(k.address) : await evm(k.home, k.address);
          results[c.id] = { ...base, ...f, at: Date.now() };
        } catch (e) {
          const prev = state.results[c.id];
          results[c.id] = prev && !prev.error ? prev : { ...base, error: e.message, at: Date.now() };
        }
        await new Promise((r) => setTimeout(r, cfg.pauseMs ?? 250));
      }
      state = { at: Date.now(), results };
      try { fs.writeFileSync(file + '.tmp', JSON.stringify(state)); fs.renameSync(file + '.tmp', file); } catch { /* next time */ }
      log(`Token check: ${Object.values(results).filter((r) => !r.error && !r.unsupported).length} token contracts read, ${Object.values(results).filter((r) => r.unsupported).length} on chains not checked, ${Object.values(results).filter((r) => r.error).length} failed`);
    } finally { running = false; }
  }
  return { run, all: () => state.results, at: () => state.at };
}

module.exports = createTokenCheck;
module.exports.SEL = SEL;
