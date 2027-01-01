// TrueCap's categories (sectors), built from the categories written into coin-info.json.
//
// coin-info.json uses many small labels ("Lending", "Yield-bearing", "AI agents"…). These group them into a
// short, stable list of pages. A coin can be in several. Tokenized funds, stocks and loans have their own tab
// and aren't put in categories.
const CATS = [
  ['defi', 'DeFi', 'Decentralized finance: lending, trading, yield and other financial apps that run on blockchains.', ['DeFi', 'Lending', 'Yield', 'Yield-bearing', 'Decentralized exchange', 'Derivatives exchange', 'Staking', 'Restaking', 'Liquid staking', 'Asset management', 'Prediction markets', 'Exchange', 'Trading', 'Trading bot', 'Launchpad']],
  ['layer-1', 'Layer 1 blockchains', 'Blockchains with their own network and security, such as Ethereum, Solana and Cardano.', ['Layer 1', 'Smart contract platform']],
  ['layer-2', 'Layer 2 networks', 'Networks that run on top of another blockchain (mostly Ethereum) to make transactions cheaper and faster.', ['Layer 2', 'Ethereum scaling', 'Rollup']],
  ['stablecoins', 'Stablecoins', 'Tokens meant to hold a steady value, usually one US dollar, one euro or a set amount of gold.', ['Stablecoin', 'Stablecoins', 'US dollar', 'Euro', 'Tokenized gold']],
  ['meme', 'Meme coins', 'Coins driven by jokes, internet culture and attention rather than a product or cash flow.', ['Meme']],
  ['ai', 'AI', 'Projects that build, run, or pay for artificial intelligence, including AI agents.', ['AI', 'Artificial intelligence', 'AI agents', 'Machine learning']],
  ['gaming', 'Gaming', 'Games, game platforms and virtual worlds that use tokens.', ['Gaming', 'Metaverse', 'Play to earn']],
  ['rwa', 'Real-world assets', 'Tokens tied to things outside crypto, such as loans, property, commodities or insurance. (Tokenized funds and shares have their own tab.)', ['Real-world assets', 'Private credit', 'Real estate', 'Commodities']],
  ['payments', 'Payments', 'Coins and networks built mainly for sending money and paying for things.', ['Payments', 'Remittance']],
  ['infrastructure', 'Infrastructure', 'The plumbing other apps use: oracles, bridges, data, indexing and developer tools.', ['Infrastructure', 'Oracle', 'Interoperability', 'Bridge', 'Data', 'Indexing', 'Analytics', 'Developer tools', 'Security']],
  ['depin', 'DePIN', 'Networks of real-world machines (wireless hotspots, GPUs, storage, sensors) run by the public and paid in tokens.', ['DePIN', 'Wireless', 'Computing', 'Storage', 'Mobility', 'Internet of Things', 'Telecom', 'Energy']],
  ['privacy', 'Privacy coins', 'Coins and networks that hide who sent what to whom.', ['Privacy']],
  ['exchange-tokens', 'Exchange tokens', 'Tokens issued by crypto exchanges, usually for fee discounts and perks.', ['Exchange token']],
  ['proof-of-work', 'Proof of work', 'Coins secured by mining, like Bitcoin and XBT.', ['Proof of work']],
  ['bitcoin-ecosystem', 'Bitcoin ecosystem', 'Projects built on or around Bitcoin: layer 2s, Bitcoin DeFi, Ordinals and Bitcoin forks.', ['Bitcoin', 'Bitcoin fork', 'Ordinals']],
  ['zero-knowledge', 'Zero-knowledge', 'Projects that use zero-knowledge proofs to prove things without revealing the data behind them.', ['Zero-knowledge']],
  ['nft', 'NFTs and collectibles', 'Tokens for NFT collections, NFT marketplaces and tokenized collectibles.', ['NFT', 'Collectibles']],
  ['identity', 'Identity', 'Projects for proving who (or what) is behind a wallet.', ['Identity', 'Reputation']],
  ['sports', 'Sports and fan tokens', 'Fan tokens of sports clubs, and sports apps.', ['Sports', 'Fan tokens', 'Fan token']],
  ['social', 'Social', 'Social networks and creator apps that use tokens.', ['Social', 'Music', 'Entertainment', 'Creators', 'Film']],
  ['wallets', 'Wallets', 'Tokens of crypto wallet apps.', ['Wallet']],
  ['solana', 'Solana ecosystem', 'Tokens that live on Solana.', ['Solana']],
  ['bnb-chain', 'BNB Chain ecosystem', 'Tokens that live on BNB Chain.', ['BNB Chain']],
  ['base', 'Base ecosystem', "Tokens that live on Base, Coinbase's layer 2.", ['Base']],
  ['sui', 'Sui ecosystem', 'Tokens that live on Sui.', ['Sui']],
  ['ton', 'TON ecosystem', 'Tokens that live on TON.', ['TON']],
  ['tron', 'TRON ecosystem', 'Tokens that live on TRON.', ['TRON']],
  ['ethereum', 'Ethereum ecosystem', 'Tokens whose main home is Ethereum.', ['Ethereum']],
].map(([slug, name, about, labels]) => ({ slug, name, about, labels: new Set(labels.map((l) => l.toLowerCase())) }));

// Coins mined with proof of work (or where mining is a main part of consensus), checked by hand, because
// coin-info.json's short labels name each coin's main purpose and often leave consensus out. TrueCap ids
// (the top coins use CoinGecko's ids, the others CoinPaprika-style ones).
const POW = ['bitcoin', 'bitcoin-blake2b', 'litecoin', 'dogecoin', 'monero', 'zcash', 'bitcoin-cash', 'bitcoin-cash-sv', 'ethereum-classic', 'kaspa', 'dash', 'decred',
  'ecash', 'conflux-token', 'qu-qubic', 'zano-zano', 'dgb-digibyte', 'rvn-ravencoin', 'firo-firo', 'ethw-ethereum-pow', 'alph-alephium', 'ckb-nervos-network', 'zel-zelcash',
  'xvg-verge', 'sc-siacoin', 'mimblewimblecoin', 'quantum-resistant-ledger', 'txc-texitcoin', 'xcb-core-coin', 'clo-callisto-network', 'pearl-2',
  'ctxc-cortex', 'ela-elastos' /* merge-mined with Bitcoin */, 'arrr-pirate', 'epic-epic-cash', 'nexa-nexa', 'grin-grin', 'mona-monacoin', 'dingo-dingocoin',
  'clore-clore-blockchain', 'btcv-bitcoin-vault', 'bel-bellscoin', 'fb-fractal-bitcoin', 'yec-ycash', 'pepecoin-pepecoin'];
// Coins with no coin-info.json entry of their own, or whose labels miss something basic.
const EXTRA = {
  bitcoin: ['proof-of-work', 'layer-1', 'payments', 'bitcoin-ecosystem'],
  'bitcoin-blake2b': ['proof-of-work', 'layer-1', 'payments', 'bitcoin-ecosystem'],
  'bitcoin-cash': ['layer-1'], 'bitcoin-cash-sv': ['layer-1'], ecash: ['layer-1'], litecoin: ['layer-1'], dogecoin: ['layer-1'], dash: ['layer-1', 'payments'],
};
// Each blockchain's tokens go in its ecosystem page (extras.home: token id -> main chain, from the contract check).
const HOME = { solana: 'solana', 'binance-smart-chain': 'bnb-chain', bsc: 'bnb-chain', base: 'base', sui: 'sui', 'the-open-network': 'ton', ton: 'ton', tron: 'tron', ethereum: 'ethereum' };

// coinInfo: id -> { categories }; extras: { ownChain: [ids with their own blockchain], stable: [stablecoin ids],
// home: { token id: main chain } }  ->  slug -> Set of ids
function buildCategories(coinInfo, extras = {}) {
  const out = new Map(CATS.map((c) => [c.slug, new Set()]));
  const add = (slug, id) => { const s = out.get(slug); if (s) s.add(id); };
  for (const id of POW) add('proof-of-work', id);
  for (const [id, list] of Object.entries(EXTRA)) for (const slug of list) add(slug, id);
  for (const id of extras.stable || []) add('stablecoins', id);
  for (const [id, chain] of Object.entries(extras.home || {})) if (HOME[chain]) add(HOME[chain], id);
  for (const id of extras.ownChain || []) {
    const labels = ((coinInfo[id] || {}).categories || []).map((l) => String(l).toLowerCase());
    if (!labels.includes('layer 2') && !labels.includes('stablecoin')) add('layer-1', id);
  }
  for (const [id, inf] of Object.entries(coinInfo || {})) {
    const labels = (inf.categories || []).map((l) => String(l).toLowerCase());
    if (labels.some((l) => /^tokenized (stock|fund|etf|loan)/.test(l))) continue;
    for (const c of CATS) if (labels.some((l) => c.labels.has(l))) out.get(c.slug).add(id);
  }
  // Labeled layer 1 in coin-info.json but built on top of another chain: Aurora (runs on NEAR), Onyx (a layer 3 on Base).
  for (const id of ['aurora-aurora', 'chain-2']) out.get('layer-1').delete(id);
  return out;
}
module.exports = { CATS, buildCategories, POW };
