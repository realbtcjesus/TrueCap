// Spot checks of DexPaprika's pool volumes against the blockchain itself (Jan 2, 2027).
// Every couple of hours TrueCap picks a few of the busiest counted pools on Ethereum and Base (Uniswap-style
// pools), reads every Swap event of the last 24 hours straight from the chain, adds up the trading in dollars,
// and compares that with DexPaprika's figure for the same pool. Big gaps are shown on the stats page.
'use strict';
const V3 = '0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67'; // Swap(address,address,int256,int256,uint160,uint128,int24)
const V2 = '0xd78ad95fa46c994b6551d0da85fc275fe613ce37657fb8d5e3d130840159d822'; // Swap(address,uint256,uint256,uint256,uint256,address)
// Blocks per day are measured from the chain each time (Base went from 2-second to 0.2-second blocks in 2026).
const NETS = { ethereum: { rpc: 'https://ethereum-rpc.publicnode.com', step: 2000 }, base: { rpc: 'https://base-rpc.publicnode.com', step: 10000 } };

module.exports = function createDexVerify({ fetchImpl, dex, priceOf, log = console.log, cfg = {} }) {
  const results = {}; // pool -> result
  let running = false;
  const rpc = async (net, method, params) => {
    const r = await fetchImpl(NETS[net].rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(30000) });
    const j = await r.json(); if (j.error) throw new Error(j.error.message || 'rpc error'); return j.result;
  };
  const word = (hex, i) => BigInt('0x' + hex.slice(2 + i * 64, 2 + (i + 1) * 64));
  const signed = (v) => (v >= 2n ** 255n ? v - 2n ** 256n : v);
  const abs = (v) => (v < 0n ? -v : v);
  async function check(p) {
    const net = p.network, pool = p.pool.toLowerCase();
    const addr = async (sel) => '0x' + (await rpc(net, 'eth_call', [{ to: pool, data: sel }, 'latest'])).slice(-40);
    const t0 = await addr('0x0dfe1681'), t1 = await addr('0xd21220a7');
    const dec = async (t) => Number(BigInt(await rpc(net, 'eth_call', [{ to: t, data: '0x313ce567' }, 'latest'])));
    const id0 = dex.coinFor(net, t0), id1 = dex.coinFor(net, t1), p0 = priceOf(id0), p1 = priceOf(id1);
    if (!(p0 > 0) && !(p1 > 0)) throw new Error('neither token has a price');
    // Count the side TrueCap prices most reliably: a dollar coin first, then ether, then whichever has a price.
    const rank = (id, pr) => (!(pr > 0) ? 9 : /^(tether|usd-coin|dai|usds|first-digital-usd|ethena-usde|paypal-usd)$/.test(id || '') ? 0 : /^(weth|ethereum|wrapped-steth|l2-standard-bridged-weth-base)$/.test(id || '') ? 1 : 2);
    const side = rank(id0, p0) <= rank(id1, p1) ? 0 : 1, price = side === 0 ? p0 : p1, d = await dec(side === 0 ? t0 : t1);
    const counted = side === 0 ? id0 : id1;
    const bn = Number(await rpc(net, 'eth_blockNumber', [])), N = NETS[net];
    const ts = async (n) => Number((await rpc(net, 'eth_getBlockByNumber', ['0x' + n.toString(16), false])).timestamp);
    const secs = ((await ts(bn)) - (await ts(bn - 10000))) / 10000;
    if (!(secs > 0.05 && secs < 60)) throw new Error('could not measure the block time');
    const perDay = Math.round(86400 / secs);
    let usd = 0, swaps = 0, step = N.step;
    for (let from = bn - perDay + 1; from <= bn;) {
      let logs;
      try { logs = await rpc(net, 'eth_getLogs', [{ address: pool, fromBlock: '0x' + from.toString(16), toBlock: '0x' + Math.min(bn, from + step - 1).toString(16), topics: [[V3, V2]] }]); }
      catch (e) { if (step > 250) { step = Math.floor(step / 2); continue; } throw e; }
      from += step;
      for (const l of logs) {
        let amt;
        if (l.topics[0] === V3) amt = abs(signed(word(l.data, side)));
        else amt = word(l.data, side) + word(l.data, side + 2); // amountIn + amountOut of that token (one of them is 0)
        usd += (Number(amt) / 10 ** d) * price; swaps++;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    return { pool, network: net, dex: p.dex, dexpaprikaUsd: Math.round(p.volumeUsd), onchainUsd: Math.round(usd), swaps, counted, ratio: p.volumeUsd > 0 ? +(usd / p.volumeUsd).toFixed(3) : null, at: Date.now() };
  }
  async function run() {
    if (running || cfg.enabled === false) return;
    const d = dex && dex.get(); if (!d || !d.pools) return;
    running = true;
    try {
      const seen = new Set(), pools = [];
      for (const list of Object.values(d.pools)) for (const p of list) if (NETS[p.network] && /uniswap|sushi/i.test(p.dex || '') && /^0x[0-9a-f]{40}$/i.test(p.pool || '') && p.volumeUsd >= (cfg.minPoolUsd ?? 1e6) && !seen.has(p.pool)) { seen.add(p.pool); pools.push(p); }
      pools.sort((a, b) => b.volumeUsd - a.volumeUsd);
      const todo = pools.filter((p) => !results[p.pool.toLowerCase()] || Date.now() - results[p.pool.toLowerCase()].at > 864e5).slice(0, cfg.perRun ?? 4);
      for (const p of todo) {
        try { const r = await check(p); results[r.pool] = r; }
        catch (e) { results[p.pool.toLowerCase()] = { pool: p.pool.toLowerCase(), network: p.network, dex: p.dex, dexpaprikaUsd: Math.round(p.volumeUsd), error: e.message, at: Date.now() }; }
      }
    } finally { running = false; }
  }
  return { run, all: () => Object.values(results).sort((a, b) => b.at - a.at) };
};
