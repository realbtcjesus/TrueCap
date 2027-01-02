// What the exchanges themselves say each ticker is (Jan 2, 2027): full name and contract address on each blockchain,
// from the public coin lists of Bitget, Gate and KuCoin. Used to check TrueCap's contract addresses (token-addresses.json)
// and to identify new coins seen trading on checked exchanges, without relying on CoinGecko's or CoinPaprika's lists.
'use strict';
const NET = (name) => {
  const n = String(name || '').toLowerCase();
  if (/^(erc20|eth|ethereum)$/.test(n)) return 'ethereum';
  if (/bep20|^bsc|bnb smart/.test(n)) return 'bsc';
  if (/^sol/.test(n)) return 'solana';
  if (/trc20|^trx|^tron/.test(n)) return 'tron';
  if (/arb/.test(n)) return 'arbitrum';
  if (/^base/.test(n)) return 'base';
  if (/matic|polygon|^pol$/.test(n)) return 'polygon';
  if (/avax.*c|c-chain|avaxc/.test(n)) return 'avalanche';
  if (/^op|optimism/.test(n)) return 'optimism';
  return null;
};
module.exports = function createExchangeAssets({ fetchImpl, log = console.log }) {
  let bySym = {}, at = 0, errors = {};
  const getJ = async (u) => { const r = await fetchImpl(u, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(60000) }); if (!r.ok) throw new Error('answered ' + r.status); return r.json(); };
  async function run() {
    if (Date.now() - at < 12 * 36e5) return;
    const out = {}, add = (ex, sym, name, chain, addr) => {
      const net = NET(chain); if (!sym) return;
      const e = ((out[sym.toUpperCase()] = out[sym.toUpperCase()] || {})[ex] = out[sym.toUpperCase()][ex] || { name: name || null, chains: {} });
      const okAddr = net && addr && (net === 'solana' ? /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(addr.trim()) : net === 'tron' ? /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(addr.trim()) : /^0x[0-9a-fA-F]{40}$/.test(addr.trim()));
      if (chain && !(addr && String(addr).trim())) e.native = true; // a network with no contract: the coin's own blockchain
      if (okAddr) e.chains[net] = net === 'solana' || net === 'tron' ? addr.trim() : addr.trim().toLowerCase();
    };
    const errs = {};
    try { const j = await getJ('https://api.bitget.com/api/v2/spot/public/coins'); for (const c of j.data || []) { add('bitget', c.coin, null, null, null); for (const ch of c.chains || []) add('bitget', c.coin, null, ch.chain, ch.contractAddress); } } catch (e) { errs.bitget = e.message; }
    try { const j = await getJ('https://api.gateio.ws/api/v4/spot/currencies'); for (const c of j || []) { if (c.delisted) continue; const sym = String(c.currency).replace(/_[A-Z]+$/, ''); add('gate', sym, c.name, null, null); for (const ch of c.chains || []) add('gate', sym, c.name, ch.name, ch.addr); } } catch (e) { errs.gate = e.message; }
    try { const j = await getJ('https://api.kucoin.com/api/v3/currencies'); for (const c of j.data || []) { add('kucoin', c.currency, c.fullName, null, null); for (const ch of c.chains || []) add('kucoin', c.currency, c.fullName, ch.chainName || ch.chainId, ch.contractAddress); } } catch (e) { errs.kucoin = e.message; }
    if (Object.keys(out).length > 1000) { bySym = out; at = Date.now(); }
    errors = errs;
  }
  // For a coin's addresses: how many exchanges confirm each, and where an exchange with the same ticker AND a matching
  // name lists a different address on the same blockchain (a likely wrong address in TrueCap's book, or a migrated token).
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  function check(symbol, name, entries, reviewed = {}) {
    const info = bySym[String(symbol || '').toUpperCase()] || {};
    let confirmed = 0; const mismatches = [];
    for (const [net, addr] of entries || []) {
      const a = net === 'solana' || net === 'tron' ? addr : String(addr).toLowerCase();
      let ok = 0;
      for (const [ex, e] of Object.entries(info)) {
        const x = e.chains[net]; if (!x) continue;
        if (x === a) ok++;
        else if ((entries || []).some(([n2, a2]) => n2 === net && (n2 === 'solana' || n2 === 'tron' ? a2 : String(a2).toLowerCase()) === x)) continue; // their address is another one TrueCap already knows
        else if (reviewed[net]) continue; // checked by hand (config addressReviewed)
        else if (!e.name || norm(e.name).includes(norm(name).slice(0, 6)) || norm(name).includes(norm(e.name).slice(0, 6))) mismatches.push({ exchange: ex, network: net, theirs: x, ours: a });
      }
      if (ok) confirmed = Math.max(confirmed, ok);
    }
    return { confirmed, mismatches };
  }
  function describe(symbol) { const info = bySym[String(symbol || '').toUpperCase()]; if (!info) return null; const names = Object.values(info).map((e) => e.name).filter(Boolean); const chains = {}; for (const e of Object.values(info)) Object.assign(chains, e.chains); return { name: names[0] || null, names, exchanges: Object.keys(info), chains, native: Object.values(info).some((e) => e.native) }; }
  return { run, check, describe, status: () => ({ at, symbols: Object.keys(bySym).length, errors }) };
};
