// TrueCap's own circulating supply figures, from free public sources (no sign-ups).
// Checked against each source's live answer on 2026-12-30.
//
//   Fixed issuance schedules (exact, from the current block number):
//     Bitcoin (SPM)  block height from mempool.space x Bitcoin's issuance schedule
//     Dogecoin       block height (Blockchair) x 10,000 DOGE per block since block 600,000
//   What the blockchain reports:
//     Ethereum, Bitcoin Cash, Litecoin, Monero, Dash, eCash, Groestlcoin   Blockchair's circulation figure
//     Kaspa          the Kaspa network's public API
//     Ethereum Classic   Blockscout's coin supply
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
// Litecoin: 50 LTC per block, halving every 840,000 blocks.
function ltcSupply(height) { let total = 0, h = height + 1, era = 0; while (h > 0 && era < 64) { const n = Math.min(h, 840000); total += n * Math.floor((50 * SAT) / 2 ** era); h -= n; era++; } return total / SAT; }
// Dogecoin: about 98 billion by block 600,000, then 10,000 per block.
const dogeSupply = (height) => 98e9 + Math.max(0, height - 600000) * 10000;

function createOwnSupply({ fetchImpl, cfg = {}, heliusKey = '', log = console.log, file = null, fs = require('fs') }) {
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
    // Added Jan 2, 2027 (each checked against the live answer that day):
    dash: { source: 'Blockchair', get: async () => (await blockchair('dash')).circulation / SAT },
    ecash: { source: 'Blockchair', get: async () => (await blockchair('ecash')).circulation / 100 }, // 1 XEC = 100 satoshis
    groestlcoin: { source: 'Blockchair', get: async () => (await blockchair('groestlcoin')).circulation / SAT },
    kaspa: { source: 'Kaspa public API (api.kaspa.org)', get: async () => Number((await getJ('https://api.kaspa.org/info/coinsupply')).circulatingSupply) / 1e8 },
    'ethereum-classic': { source: 'Blockscout (Ethereum Classic explorer)', get: async () => Number((await getJ('https://etc.blockscout.com/api?module=stats&action=coinsupply')).result) },
    tezos: { source: 'TzKT (Tezos explorer)', get: async () => { const j = await getJ('https://api.tzkt.io/v1/statistics/current'); return { supply: Number(j.circulatingSupply) / 1e6, existing: Number(j.totalSupply) / 1e6 }; } },
    // kind 'existing': every coin that exists on the chain (nothing subtracted for foundation or team wallets). Shown
    // only when supply.definition is 'existing'; otherwise recorded and compared on the stats page.
    cosmos: { kind: 'existing', source: 'Cosmos Hub (bank module total supply, via PublicNode)', get: async () => Number((await getJ('https://cosmos-rest.publicnode.com/cosmos/bank/v1beta1/supply/by_denom?denom=uatom')).amount.amount) / 1e6 },
    celestia: { kind: 'existing', review: 'coins in vesting and staking lockups enforced by the chain still need subtracting', source: 'Celestia (bank module total supply, via PublicNode)', get: async () => Number((await getJ('https://celestia-rest.publicnode.com/cosmos/bank/v1beta1/supply/by_denom?denom=utia')).amount.amount) / 1e6 },
    'injective-protocol': { kind: 'existing', source: 'Injective (bank module total supply)', get: async () => Number((await getJ('https://sentry.lcd.injective.network/cosmos/bank/v1beta1/supply/by_denom?denom=inj')).amount.amount) / 1e18 },
    aptos: { kind: 'existing', review: 'coins in vesting and staking lockups enforced by the chain still need subtracting', source: 'Aptos network (coin supply)', get: async () => Number((await post('https://api.mainnet.aptoslabs.com/v1/view', { function: '0x1::coin::supply', type_arguments: ['0x1::aptos_coin::AptosCoin'], arguments: [] }))[0].vec[0]) / 1e8 },
    // Avalanche (reviewed Jan 2, 2027): Ava Labs' data service, computed from the chain: total supply after burns on all
    // three chains, minus coins in P-Chain locked outputs (vesting the chain enforces: 25.97 million on Jan 2, 2027).
    // Cross-checked against the P-Chain's own getCurrentSupply minus burns (within 0.2%).
    'avalanche-2': { kind: 'existing', source: 'Avalanche data API (Ava Labs): total after burns, minus chain-locked coins', get: async () => {
      const j = await getJ('https://data-api.avax.network/v1/avax/supply');
      const tot = Number(j.totalSupply), lock = Number(j.totalLocked || 0);
      const p = Number((await post('https://api.avax.network/ext/bc/P', { jsonrpc: '2.0', id: 1, method: 'platform.getCurrentSupply', params: {} })).result.supply) / 1e9;
      const burned = Number(j.totalPBurned || 0) + Number(j.totalCBurned || 0) + Number(j.totalXBurned || 0);
      if (!(tot > 3e8 && tot <= 7.2e8) || !(lock >= 0) || Math.abs((p - burned) / tot - 1) > 0.02) throw new Error('unexpected answer');
      return tot - lock; } },
    algorand: { kind: 'existing', source: 'Algorand network (total money, via AlgoNode)', get: async () => Number((await getJ('https://mainnet-api.algonode.cloud/v2/ledger/supply'))['total-money']) / 1e6 },
    // XRP: every XRP on the ledger (fees burned are already gone from it) minus the XRP in Ripple's escrows, which the
    // ledger releases on a schedule (locked by code). Ripple lists its escrow accounts in its xrp-ledger.toml. Ripple's
    // other holdings can move, so they count. Checked Jan 2, 2027: 99.99 billion on the ledger, 30.5 billion in escrow.
    ripple: { source: 'XRP Ledger: all XRP minus Ripple\'s escrows (accounts from ripple.com/.well-known/xrp-ledger.toml)', get: async () => {
      const x = (body) => post('https://xrplcluster.com/', body);
      const L = await x({ method: 'ledger', params: [{ ledger_index: 'validated' }] });
      const total = Number(L.result.ledger.total_coins) / 1e6; if (!(total > 9e10)) throw new Error('no ledger total');
      const r = await fetchImpl('https://ripple.com/.well-known/xrp-ledger.toml', { signal: AbortSignal.timeout(20000) }); const toml = await r.text();
      const accts = toml.split('[[ACCOUNTS]]').slice(1).map((b) => ({ address: (b.match(/address\s*=\s*"([^"]+)"/) || [])[1], desc: (b.match(/desc\s*=\s*"([^"]+)"/) || [])[1] || '' })).filter((a) => a.address && /escrow/i.test(a.desc));
      if (accts.length < 5) throw new Error('Ripple\'s escrow list not found');
      let escrow = 0;
      for (const a of accts) { let marker; do { const o = await x({ method: 'account_objects', params: [{ account: a.address, type: 'escrow', limit: 400, marker }] }); for (const e of o.result.account_objects || []) if (e.Account === a.address) escrow += Number(e.Amount) / 1e6; marker = o.result.marker; } while (marker); }
      return { supply: total - escrow, existing: total - escrow }; } },
    decred: { source: 'dcrdata (Decred explorer): mined supply', get: async () => Number((await getJ('https://dcrdata.decred.org/api/supply')).supply_mined) / 1e8 },
    blockstack: { source: 'Hiro (Stacks API): total STX, all unlocked', get: async () => Number((await getJ('https://api.hiro.so/extended/v1/stx_supply')).total_stx) },
    'akash-network': { kind: 'existing', source: 'Akash (bank module total supply, via PublicNode)', get: async () => Number((await getJ('https://akash-rest.publicnode.com/cosmos/bank/v1beta1/supply/by_denom?denom=uakt')).amount.amount) / 1e6 },
    'theta-token': { source: 'Theta explorer API (total supply; all of it circulates)', get: async () => Number((await getJ('https://explorer-api.thetatoken.org/api/supply/theta')).total_supply) },
    // Sui: all 10 billion SUI minus the stake subsidy fund, which the protocol pays out over time (locked by code).
    sui: { source: 'Sui network GraphQL (total supply minus the stake subsidy fund)', get: async () => {
      // Sui switched off its old JSON-RPC in late 2026; the public GraphQL service answers instead (checked Jan 2, 2027:
      // 10 billion SUI minus about 208 million still in the stake subsidy fund).
      const q = async (query) => (await post('https://graphql.mainnet.sui.io/graphql', { query })).data;
      const tot = Number((await q('{ coinMetadata(coinType:"0x2::sui::SUI"){ supply } }')).coinMetadata.supply) / 1e9;
      const st = (await q('{ epoch { systemState { json } } }')).epoch.systemState.json;
      const sub = Number(st && st.stake_subsidy && st.stake_subsidy.balance) / 1e9;
      if (!(tot > 9e9) || !(sub >= 0) || !(tot - sub > 4e9)) throw new Error('unexpected answer');
      return { supply: tot - sub, existing: tot - sub }; } },
    // BNB: Binance issues BNB and publishes the figure after each burn (checked Jan 2, 2027: 131.5 million).
    // No team or foundation lockups remain, so every BNB that hasn't been burned exists and counts.
    binancecoin: { kind: 'existing', source: 'Binance (BNB\'s issuer): supply after burns', get: async () => {
      const j = await getJ('https://www.binance.com/bapi/asset/v2/public/asset-service/product/get-products?includeEtf=false');
      const p = (j.data || []).find((x) => x.b === 'BNB' && x.q === 'USDT'); const v = Number(p && p.cs);
      if (!(v > 1e8 && v < 2.1e8)) throw new Error('unexpected answer'); return v; } },
    // TRON: TronScan's total TRX (issued minus burned). TRON DAO wallets count (Option 2). Not testable from a browser
    // (TronScan blocks browser requests); the range check rejects anything odd.
    tron: { kind: 'existing', source: 'TronScan (TRON explorer): total TRX after burns', get: async () => {
      const j = await getJ('https://apilist.tronscanapi.com/api/funds'); const v = Number(j.totalTurnOver);
      if (!(v > 7e10 && v < 1.2e11)) throw new Error('unexpected answer'); return v; } },
    // Added Jan 2, 2027 (5 a.m.), each checked against the live answer:
    // Zcash: the node's own count of every ZEC in every pool (transparent and shielded), minus the dev-fund lockbox,
    // which the protocol holds until a future upgrade releases it (locked by code). Checked: 17,129,231 - 86,810.
    zcash: { kind: 'existing', source: 'Zcash node via zcashexplorer.app: every pool, minus the protocol lockbox', get: async () => {
      const j = await getJ('https://mainnet.zcashexplorer.app/api/v1/blockchain-info');
      const all = Number(j.chainSupply && j.chainSupply.chainValue), lock = Number(((j.valuePools || []).find((p) => p.id === 'lockbox') || {}).chainValue || 0);
      if (!(all > 1.5e7 && all < 2.1e7)) throw new Error('unexpected answer'); return all - lock; } },
    // Bitcoin SV keeps Bitcoin's issuance schedule, so its supply follows from its block height.
    'bitcoin-cash-sv': { kind: 'existing', source: 'WhatsOnChain block height and the issuance schedule', get: async () => btcSupply(Number((await getJ('https://api.whatsonchain.com/v1/bsv/main/chain/info')).blocks)) },
    // Kaia: the chain's own total (everything minted minus everything burned). Checked: 6.50 billion.
    kaia: { kind: 'existing', source: 'Kaia network (kaia_getTotalSupply: minted minus burned)', get: async () => {
      const r = (await post('https://public-en.node.kaia.io', { jsonrpc: '2.0', id: 1, method: 'kaia_getTotalSupply', params: ['latest'] })).result;
      const v = Number(BigInt(r.totalSupply)) / 1e18; if (!(v > 1e9 && v < 2e10)) throw new Error('unexpected answer'); return v; } },
    // Conflux: total CFX issued, from the network itself. Checked: 5.84 billion.
    'conflux-token': { kind: 'existing', source: 'Conflux network (cfx_getSupplyInfo: total issued)', get: async () => {
      const r = (await post('https://main.confluxrpc.com', { jsonrpc: '2.0', id: 1, method: 'cfx_getSupplyInfo', params: [] })).result;
      const v = Number(BigInt(r.totalIssued)) / 1e18; if (!(v > 4e9 && v < 1e10)) throw new Error('unexpected answer'); return v; } },
    // Flare: total FLR from the Flare explorer. Flare Foundation wallets count. Checked: 86.3 billion.
    'flare-networks': { kind: 'existing', source: 'Flare explorer (total supply)', get: async () => {
      const v = Number((await getJ('https://flare-explorer.flare.network/api?module=stats&action=coinsupply')).result);
      if (!(v > 5e10 && v < 1.5e11)) throw new Error('unexpected answer'); return v; } },
    // Terra Classic: the bank module's total; burned LUNC leaves the total (the burn address holds 0). Checked: 6.43 trillion.
    'terra-luna': { kind: 'existing', source: 'Terra Classic (bank module total supply, via PublicNode)', get: async () => Number((await getJ('https://terra-classic-lcd.publicnode.com/cosmos/bank/v1beta1/supply/by_denom?denom=uluna')).amount.amount) / 1e6 },
    // IOTA (since the 2025 rebase): total supply from the network. Investor and foundation coins sit in on-chain
    // timelocks, which still need subtracting, so this waits for a review. Checked: 5.07 billion.
    iota: { kind: 'existing', review: 'coins held in on-chain timelocks (locked by code) still need subtracting', source: 'IOTA network (total supply)', get: async () => Number((await post('https://api.mainnet.iota.cafe', { jsonrpc: '2.0', id: 1, method: 'iotax_getTotalSupply', params: ['0x2::iota::IOTA'] })).result.value) / 1e9 },
    // Added Jan 2, 2027 (5 a.m., second batch), each checked against the live answer:
    // NEO: the NEO native contract's own total (indivisible; all 100 million were created at genesis). NEO
    // Foundation holdings can move, so they count.
    neo: { kind: 'existing', source: 'NEO network (NEO contract totalSupply, via COZ)', get: async () => {
      const r = (await post('https://mainnet1.neo.coz.io:443', { jsonrpc: '2.0', id: 1, method: 'invokefunction', params: ['0xef4073a0f2b305a38ec4050e4d3d28bc40ea63f5', 'totalSupply', []] })).result;
      const v = Number(r && r.stack && r.stack[0] && r.stack[0].value); if (!(v > 5e7 && v <= 1e8)) throw new Error('unexpected answer'); return v; } },
    // Beldex: everything ever emitted minus what was burned, from the Beldex explorer. Checked: 9.95 billion - 12.9 million.
    beldex: { kind: 'existing', source: 'Beldex explorer (emission minus burned)', get: async () => {
      const d = (await getJ('https://explorer.beldex.io/api/emission')).data; const v = (Number(d.emission) - Number(d.burn || 0)) / 1e9;
      if (!(v > 5e9 && v < 2e10)) throw new Error('unexpected answer'); return v; } },
    // Sei: the bank module's total. Investor and team coins sit in vesting accounts enforced by the chain. Checked: 9.27 billion.
    'sei-network': { kind: 'existing', review: 'coins in vesting accounts enforced by the chain still need subtracting', source: 'Sei (bank module total supply, via PublicNode)', get: async () => Number((await getJ('https://sei-rest.publicnode.com/cosmos/bank/v1beta1/supply/usei')).amount.amount) / 1e6 },
    // Cronos (CRO): the Crypto.org chain's bank total, including the 70 billion re-issued in 2025 into a reserve that
    // vests over five years. Whether that vesting is enforced by the chain needs checking. Checked: 99.1 billion.
    'crypto-com-chain': { kind: 'existing', review: 'the 70 billion CRO re-issued in 2025 vests over five years; whether the chain enforces it still needs checking', source: 'Crypto.org chain (bank module total supply)', get: async () => Number((await getJ('https://rest.mainnet.crypto.org/cosmos/bank/v1beta1/supply/by_denom?denom=basecro')).amount.amount) / 1e8 },
    // Pi: every Pi on the ledger (all 100 billion were created up front), minus the fee pool. Much of it sits in
    // Core Team and escrow accounts; which of those are locked by code still needs checking.
    'pi-network': { kind: 'existing', review: 'Core Team and mining-escrow accounts need checking for code locks', source: 'Pi Network ledger (total coins minus the fee pool)', get: async () => {
      const l = (await getJ('https://api.mainnet.minepi.com/ledgers?order=desc&limit=1'))._embedded.records[0];
      return Number(l.total_coins) - Number(l.fee_pool || 0); } },
    // Bittensor: the Subtensor module's TotalIssuance (every TAO, staked or not; no premine or locks). The storage key
    // is twox128("SubtensorModule") + twox128("TotalIssuance"). Checked: 11.90 million.
    bittensor: { kind: 'existing', source: 'Bittensor network (Subtensor total issuance)', get: async () => {
      const j = await post('https://entrypoint-finney.opentensor.ai', { jsonrpc: '2.0', id: 1, method: 'state_getStorage', params: ['0x658faa385070e074c85bf6b568cf055557c875e4cff74148e4628f264b974c80'] });
      const h = String(j.result || '').replace(/^0x/, ''); if (h.length < 16) throw new Error('no issuance in the answer');
      let v = 0n; for (let i = h.length - 2; i >= 0; i -= 2) v = (v << 8n) + BigInt(parseInt(h.substr(i, 2), 16)); // little-endian u64, in rao
      const tao = Number(v) / 1e9; if (!(tao > 7e6 && tao <= 2.1e7)) throw new Error('unexpected answer'); return tao; } },
    // Added Jan 2, 2027 (night), each checked against the live answer:
    polkadot: { source: 'Polkadot Asset Hub (total issuance; balances moved there from the relay chain in 2025)', get: async () => {
      const j = await post('https://polkadot-asset-hub-rpc.polkadot.io', { jsonrpc: '2.0', id: 1, method: 'state_getStorage', params: ['0xc2261276cc9d1f8598ea4b6a74b15c2f57c875e4cff74148e4628f264b974c80'] });
      const h = String(j.result || '').replace(/^0x/, ''); if (h.length < 16) throw new Error('no issuance in the answer');
      let v = 0n; for (let i = h.length - 2; i >= 0; i -= 2) v = (v << 8n) + BigInt(parseInt(h.substr(i, 2), 16)); // little-endian u128
      return Number(v) / 1e10; } },
    'internet-computer': { source: 'Internet Computer ledger API (total supply)', get: async () => Number((await getJ('https://ledger-api.internetcomputer.org/supply/total/latest'))[1]) / 1e8 },
    // Filecoin's protocol figure already subtracts burned FIL and FIL locked by the protocol (miner pledges, vesting multisigs).
    filecoin: { source: 'Filfox (Filecoin explorer): released FIL minus burned and protocol-locked', get: async () => Number((await getJ('https://filfox.info/api/v1/overview')).circulatingSupply) / 1e18 },
    dogecoin: { source: 'Dogecoin block height (Blockchair) and its issuance schedule', get: async () => dogeSupply(Number((await blockchair('dogecoin')).best_block_height)) },
    cardano: { source: 'Koios (Cardano community API)', get: async () => { const t = (await getJ('https://api.koios.rest/api/v1/totals?limit=1'))[0]; return (Number(t.circulation) + Number(t.reward)) / 1e6; } },
    // Stellar: every lumen minus the upgrade reserve and the fee pool (both held by the network, unspendable); the
    // Foundation's own lumens count. If the dashboard doesn't give those parts, the figure stays under review.
    stellar: { existingIsCirculating: false, review: 'the Stellar Development Foundation\'s holdings (not locked by code) need adding for the every-coin figure', source: 'Stellar Development Foundation dashboard', get: async () => {
      const j = await getJ('https://dashboard.stellar.org/api/v2/lumens'); const n = (x) => (x == null ? null : Number(x));
      const tot = n(j.totalSupply), up = n(j.upgradeReserve), fee = n(j.feePool);
      return { supply: Number(j.circulatingSupply), existing: tot > 0 && up != null && fee != null ? tot - up - fee : null }; } },
    near: { source: 'NEAR network (total supply)', get: async () => Number((await post('https://rpc.mainnet.near.org', { jsonrpc: '2.0', id: 'tc', method: 'block', params: { finality: 'final' } })).result.header.total_supply) / 1e24 },
    'hedera-hashgraph': { source: 'Hedera mirror node (released supply; all 50 billion HBAR exist)', get: async () => { const j = await getJ('https://mainnet-public.mirrornode.hedera.com/api/v1/network/supply'); return { supply: Number(j.released_supply) / 1e8, existing: Number(j.total_supply) / 1e8 }; } },
    // Hyperliquid: its total minus future emissions (not issued yet), the HyperEVM system address (the same tokens counted on
    // HyperEVM), burn addresses and the core contributors' locked tokens, which is what its API calls circulating.
    hyperliquid: { source: 'Hyperliquid API (total minus future emissions, locked contributor tokens, the HyperEVM mirror and burned)', get: async () => Number((await post('https://api.hyperliquid.xyz/info', { type: 'tokenDetails', tokenId: '0x0d01dc56dcaaca66ad901c959b4011ec' })).circulatingSupply) },
  };
  // Second, independent sources (Jan 2, 2027): checked against the main figure; a gap over 1% is shown on the stats page.
  const txt = async (u) => (await (await fetchImpl(u, { signal: AbortSignal.timeout(20000) })).text()).trim();
  const height = (v) => { const n = Number(v); if (!(n > 100000) || !Number.isInteger(n)) throw new Error('no block height in the answer'); return n; };
  const SECOND = {
    bitcoin: { source: 'Blockstream block height and the issuance schedule', get: async () => btcSupply(height(await txt('https://blockstream.info/api/blocks/tip/height'))) },
    litecoin: { source: 'litecoinspace.org block height and the issuance schedule', get: async () => ltcSupply(height(await txt('https://litecoinspace.org/api/blocks/tip/height'))) },
    dogecoin: { source: 'BlockCypher block height and the issuance schedule', get: async () => dogeSupply(height((await getJ('https://api.blockcypher.com/v1/doge/main')).height)) },
  };
  const skip = new Set(cfg.skip || []);
  let figures = {}; // id -> { supply, source, at } | { error, at }
  // Kept on disk (DATA_DIR/own-supply.json) so a restart or a new version doesn't forget the last good figures.
  if (file) try { figures = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { /* first run */ }
  const persist = () => { if (file) try { fs.writeFileSync(file + '.tmp', JSON.stringify(figures)); fs.renameSync(file + '.tmp', file); } catch { /* next time */ } };
  let running = false;

  // Solana: the network's own circulating figure (it publishes which accounts don't circulate), through Helius.
  // Solana's supply answer is slow (it adds up every account), so each try gets 2 minutes. Helius is asked
  // first; if it fails, Solana's own public endpoint. (PublicNode refuses this question with 403.) Both errors
  // are kept, so the stats page shows what went wrong where.
  const solSupply = async (url) => { const j = await post(url, { jsonrpc: '2.0', id: 1, method: 'getSupply', params: [{ excludeNonCirculatingAccountsList: true }] }, 120000); if (j.error) throw new Error(j.error.message || 'error'); return Number(j.result.value.circulating) / 1e9; };
  // Solana's non-circulating list is mostly stake accounts under lockups the network enforces, but it also holds some
  // Foundation accounts that can move; until those are separated, the every-coin figure stays under review.
  if (heliusKey) SOURCES.solana = { existingIsCirculating: false, review: 'Solana\'s non-circulating list mixes locked stake accounts with some Foundation accounts that can move; they need separating', source: 'Solana network (getSupply, through Helius or Solana\'s public endpoint)', maxAgeHours: 24,
    get: async () => {
      try { return await solSupply(`https://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(heliusKey)}`); }
      catch (e1) {
        try { return await solSupply('https://api.mainnet-beta.solana.com'); }
        catch (e2) { throw new Error(`Helius: ${e1.message}; Solana's public endpoint: ${e2.message}`); }
      }
    } };
  async function run(coinIds = []) {
    if (running) return figures;
    running = true;
    try {
      for (const [id, s] of Object.entries(SOURCES)) {
        if (skip.has(id)) continue;
        try {
          const r = await s.get(), v = typeof r === 'object' && r ? r.supply : r, ex = typeof r === 'object' && r ? r.existing : (s.kind === 'existing' ? r : null);
          if (!(v > 0) || !isFinite(v)) throw new Error('no figure');
          // existing: every coin in existence (minus burned/code-locked), for supply.definition 'existing'. Sources whose
          // figure is already that (the mined coins of Bitcoin-family chains, stablecoins…) use their circulating figure.
          figures[id] = { supply: v, existing: ex > 0 ? ex : (s.kind === 'existing' ? v : s.existingIsCirculating === false ? null : v), source: s.source, at: Date.now(), kind: s.kind || 'circulating', review: s.review || undefined };
        }
        catch (e) { figures[id] = { ...(figures[id] || {}), source: s.source, error: e.message, errorAt: Date.now() }; }
        await new Promise((r) => setTimeout(r, 500)); // gentle with the free services
      }
      for (const [id, s2] of Object.entries(SECOND)) {
        if (!figures[id] || !(figures[id].supply > 0)) continue;
        try { const v = await s2.get(); if (v > 0) figures[id].second = { value: v, source: s2.source, diffPct: +((v / figures[id].supply - 1) * 100).toFixed(3), at: Date.now() }; }
        catch (e) { figures[id].second = { source: s2.source, error: e.message, at: Date.now() }; }
      }
      // Stablecoins: one list for all of them (US-dollar ones only).
      try {
        const j = await getJ('https://stablecoins.llama.fi/stablecoins?includePrices=false');
        const want = new Set(coinIds);
        for (const a of j.peggedAssets || []) {
          if (!a.gecko_id || !want.has(a.gecko_id) || skip.has(a.gecko_id) || SOURCES[a.gecko_id]) continue;
          // Any peg (peggedUSD, peggedEUR, peggedGOLD…): DefiLlama counts tokens in the peg's unit, one per token (Jan 2, 2027: euro and other pegs added).
          const circ = a.circulating || {}, v = circ.peggedUSD > 0 ? circ.peggedUSD : Object.values(circ).find((x) => x > 0);
          if (v > 0) figures[a.gecko_id] = { supply: v, existing: v, source: 'DefiLlama (stablecoins in circulation on every chain)', at: Date.now(), stable: true, kind: 'circulating' };
        }
      } catch (e) { log('Own supply: DefiLlama stablecoins unavailable: ' + e.message); }
    } finally { running = false; persist(); }
    return figures;
  }
  // A coin's figure, if it's recent (within 6 hours).
  // (Solana: within 24 hours. Its supply grows only about 0.01% a day, and its answer is often slow.)
  const maxAge = (id) => ((SOURCES[id] && SOURCES[id].maxAgeHours) || 6) * 36e5;
  // Figures saved by an older version have no "existing" yet: fill it in from the source's description.
  const get = (id) => {
    const f = figures[id]; if (!(f && f.supply > 0 && Date.now() - f.at < maxAge(id))) return null;
    if (f.existing === undefined) { const src = SOURCES[id] || {}; return { ...f, existing: src.existingIsCirculating === false ? null : f.supply, review: src.review, kind: src.kind || f.kind || 'circulating' }; }
    return f;
  };
  return { run, get, all: () => figures, covered: () => Object.keys(SOURCES), maxAge };
}

module.exports = createOwnSupply;
module.exports.btcSupply = btcSupply;
module.exports.dogeSupply = dogeSupply;
