// Offline fetch used when MOCK=1. Serves demo fixtures so the site can be
// previewed without network access. Demo numbers are illustrative only.
const fs = require('fs');
const path = require('path');

// Demo: an exchange's full price list. Every 2nd demo coin trades on each exchange against USDT
// (and BTC on some, EUR on Kraken and Bitstamp, KRW on Upbit), with volume a share of the coin's CoinGecko volume.
function mockExchange(u, markets) {
  const ex = [['api.binance.com', 0.30], ['api.bybit.com', 0.08], ['okx.com', 0.07], ['api.coinbase.com', 0.06], ['api.bitget.com', 0.05], ['api.upbit.com', 0.04], ['api.mexc.com', 0.05],
    ['api.gateio.ws/api/v4/spot/tickers', 0.04], ['api.huobi.pro', 0.03], ['api.kucoin.com', 0.03], ['api.kraken.com/0/public/', 0.02], ['api.crypto.com', 0.03], ['bitfinex.com', 0.01], ['bitstamp.net/api/v2/ticker', 0.01],
    ['api.pionex.com', 0.03], ['bitazza.com', 0.03], ['bullish.com', 0.02], ['weex.com', 0.02], ['biconomy.com', 0.02], ['hotcoinfin.com', 0.02], ['toobit.com', 0.02],
    ['lbkex.com', 0.015], ['digifinex.com', 0.015], ['ourbit.com', 0.015], ['whitebit.com', 0.012], ['xt.com', 0.012], ['bithumb.com', 0.012], ['coinw.com', 0.01]];
  const hit = ex.findIndex(([k]) => u.includes(k));
  if (hit < 0 || u.includes('candles') || u.includes('OHLC') || u.includes('klines')) return null;
  const [host, share] = ex[hit];
  const btc = markets.find((c) => c.id === 'bitcoin').current_price, EUR = 1.08, KRW = 1 / 1380;
  const rows = []; // [base, quote, last, baseVol]
  markets.forEach((c, i) => {
    if ((i + hit) % 2 && c.id !== 'bitcoin' && c.id !== 'ethereum') return;
    const S = c.symbol.toUpperCase(), p = c.current_price * (1 + (((i + hit) % 5) - 2) * 0.0005), v = (c.total_volume * share) / p;
    if (S !== 'USDT') rows.push([S, 'USDT', p, v * 0.7]);
    if (S !== 'BTC' && i % 3 === 0) rows.push([S, 'BTC', p / btc, v * 0.1]);
    if (host.includes('kraken') || host.includes('bitstamp')) rows.push([S, 'EUR', p / EUR, v * 0.2]);
    if (host.includes('upbit') || host.includes('bithumb')) rows.push([S, 'KRW', p / KRW, v * 0.2]);
    if (host.includes('bitazza')) rows.push([S, 'THB', p * 34, v * 0.2]);
  });
  const f = (x) => String(+x.toPrecision(8));
  if (host.includes('kraken')) {
    const k = (b, q) => 'X' + b + 'Z' + q;
    if (u.includes('AssetPairs')) return { error: [], result: Object.fromEntries(rows.map(([b, q]) => [k(b, q), { wsname: b + '/' + q }])) };
    return { error: [], result: Object.fromEntries(rows.map(([b, q, l, v]) => [k(b, q), { c: [f(l), '1'], v: [f(v / 2), f(v)] }])) };
  }
  if (host.includes('binance') || host.includes('mexc')) return rows.map(([b, q, l, v]) => ({ symbol: b + q, lastPrice: f(l), volume: f(v) }));
  if (host.includes('bybit')) return { result: { list: rows.map(([b, q, l, v]) => ({ symbol: b + q, lastPrice: f(l), volume24h: f(v) })) } };
  if (host.includes('okx')) return { data: rows.map(([b, q, l, v]) => ({ instId: b + '-' + q, last: f(l), vol24h: f(v) })) };
  if (host.includes('coinbase')) return { products: rows.map(([b, q, l, v]) => ({ base_currency_id: b, quote_currency_id: q, price: f(l), volume_24h: f(v), alias: '', status: 'online', trading_disabled: false })) };
  if (host.includes('bitget')) return { data: rows.map(([b, q, l, v]) => ({ symbol: b + q, lastPr: f(l), baseVolume: f(v) })) };
  if (host.includes('upbit')) return rows.map(([b, q, l, v]) => ({ market: q + '-' + b, trade_price: +f(l), acc_trade_volume_24h: +f(v) }));
  if (host.includes('gateio')) return rows.map(([b, q, l, v]) => ({ currency_pair: b + '_' + q, last: f(l), base_volume: f(v) }));
  if (host.includes('huobi')) return { data: rows.map(([b, q, l, v]) => ({ symbol: (b + q).toLowerCase(), close: +f(l), amount: +f(v) })) };
  if (host.includes('kucoin')) return { data: { ticker: rows.map(([b, q, l, v]) => ({ symbol: b + '-' + q, last: f(l), vol: f(v) })) } };
  if (host.includes('crypto.com')) return { result: { data: rows.map(([b, q, l, v]) => ({ i: b + '_' + q, a: f(l), v: f(v) })) } };
  if (host.includes('bitfinex')) return rows.map(([b, q, l, v]) => ['t' + (b.length === 3 && q.length <= 4 ? b + (q === 'USDT' ? 'UST' : q) : b + ':' + (q === 'USDT' ? 'UST' : q)), 0, 0, 0, 0, 0, 0, +f(l), +f(v), 0, 0]);
  const us = (b, q) => b + '_' + q, now = Date.now();
  if (host.includes('pionex')) return { data: { tickers: rows.map(([b, q, l, v]) => ({ symbol: us(b, q), close: f(l), volume: f(v) })) } };
  if (host.includes('bitazza')) return rows.map(([b, q, l, v]) => ({ trading_pairs: us(b, q), last_price: +f(l), base_volume: +f(v) }));
  if (host.includes('bullish')) return Object.fromEntries([...rows.map(([b, q, l, v]) => [b + '-' + q, { baseSymbol: b, quoteSymbol: q, last: f(l), baseVolume: f(v), spotTradingEnabled: true }]), ['BTC-USDC-20261229-49600-P', { baseSymbol: 'BTC', quoteSymbol: 'USDC', last: '1', baseVolume: '999999' }]]);
  if (host.includes('weex') || host.includes('ourbit')) return rows.map(([b, q, l, v]) => ({ symbol: b + q, lastPrice: f(l), volume: f(v) }));
  if (host.includes('biconomy') || host.includes('hotcoin')) return { ticker: rows.map(([b, q, l, v]) => ({ symbol: host.includes('hotcoin') ? us(b, q).toLowerCase() : us(b, q), last: f(l), vol: f(v) })) };
  if (host.includes('toobit')) return [...rows.map(([b, q, l, v]) => ({ s: b + q, c: f(l), v: f(v), t: now })), { s: 'OLDUSDT', c: '1', v: '1e12', t: now - 9e9 }];
  if (host.includes('lbkex')) return { data: rows.map(([b, q, l, v]) => ({ symbol: us(b, q).toLowerCase(), ticker: { latest: f(l), vol: f(v) } })) };
  if (host.includes('digifinex')) return { ticker: rows.map(([b, q, l, v]) => ({ symbol: us(b, q).toLowerCase(), last: +f(l), vol: +f(v) })) };
  if (host.includes('whitebit')) return Object.fromEntries([...rows.map(([b, q, l, v]) => [us(b, q), { last_price: f(l), base_volume: f(v), isFrozen: false }]), ['BTC_PERP', { last_price: '1', base_volume: '9e12' }]]);
  if (host.includes('xt.com')) return { result: rows.map(([b, q, l, v]) => ({ s: us(b, q).toLowerCase(), c: f(l), q: f(v) })) };
  if (host.includes('bithumb')) return { status: '0000', data: { ...Object.fromEntries(rows.filter((r) => r[1] === 'KRW').map(([b, , l, v]) => [b, { closing_price: f(l), units_traded_24H: f(v) }])), date: String(now) } };
  if (host.includes('coinw')) return { data: Object.fromEntries(rows.map(([b, q, l, v]) => [us(b, q), { last: f(l), baseVolume: f(v * l), isFrozen: 0 }])) };
  if (host.includes('bitstamp')) return rows.map(([b, q, l, v]) => ({ pair: b + '/' + q, last: f(l), volume: f(v) }));
  return null;
}

// Demo: 150 made-up smaller coins for the listed tier (CoinPaprika's list beyond the top coins).
function mockListed() {
  const syl = ['ka', 'lo', 'mi', 'zu', 're', 'tan', 'vo', 'qui', 'pex', 'dor', 'nim', 'sol', 'bri', 'cho', 'fen'];
  return Array.from({ length: 150 }, (_, i) => {
    const name = syl[i % 15][0].toUpperCase() + syl[i % 15].slice(1) + syl[(i * 7 + 3) % 15] + (i > 14 ? ' ' + ['Chain', 'Swap', 'Fi', 'Net', 'Labs'][i % 5] : '');
    const symbol = ('Q' + syl[i % 15].slice(0, 2) + syl[(i * 7 + 3) % 15][0] + (i > 14 ? String.fromCharCode(65 + (i % 26)) : '')).toUpperCase();
    const cap = 9e8 / Math.pow(1 + i, 0.9), price = Math.exp(Math.sin(i * 1.7) * 4);
    return { id: symbol.toLowerCase() + '-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), symbol, name, rank: i + 1, price, cap, volume: cap * (0.02 + (i % 5) * 0.01) };
  });
}

module.exports = function mockFetch(dir) {
  const load = (f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
  let tick = 0;
  const wobble = () => 1 + Math.sin(tick++ / 3) * 0.004;
  const reply = (obj, status = 200) => ({ ok: status < 400, status, json: async () => obj, text: async () => JSON.stringify(obj) });

  return async function self(url, opts = {}) {
    const u = String(url);
    if (/depth|order_?book|\/book|get-book/i.test(u) && !/paprika|coingecko|kline|candle/i.test(u)) { // demo order book around 100
      const lv = (side) => Array.from({ length: 60 }, (_, i) => [String(100 + (side === 'a' ? 1 : -1) * (0.05 + i * 0.05)), String(5 + (i % 7))]);
      const book = { bids: lv('b'), asks: lv('a') };
      return reply({ ...book, result: { ...book, b: book.bids, a: book.asks, data: [book] }, tick: book, data: [book] });
    }
    // demo supply sources (lib/own-supply.js): figures a little off CoinGecko's demo ones
    if (u.includes('mempool.space/api/blocks/tip/height')) return { ok: true, status: 200, text: async () => '982285', json: async () => 982285 };
    if (u.includes('api.blockchair.com/')) {
      const ch = u.split('api.blockchair.com/')[1].split('/')[0];
      const D = { ethereum: { circulation_approximate: '120750000000000000000000000' }, 'bitcoin-cash': { circulation: 1975e12 }, litecoin: { circulation: 7.45e15 }, monero: { circulation: 1.845e19 }, dogecoin: { best_block_height: 6519830 } };
      return D[ch] ? reply({ data: D[ch] }) : reply({}, 404);
    }
    if (u.includes('stablecoins.llama.fi')) return reply({ peggedAssets: [{ gecko_id: 'tether', circulating: { peggedUSD: 184.1e9 } }, { gecko_id: 'usd-coin', circulating: { peggedUSD: 60e9 } }] });
    if (u.includes('api.koios.rest') || u.includes('dashboard.stellar.org') || u.includes('rpc.mainnet.near.org') || u.includes('mirrornode.hedera.com') || u.includes('api.hyperliquid.xyz')) return reply({}, 503);
    if (u.includes('api.binance.com/api/v3/klines')) { // demo Binance candles: the demo Gate.io ones, in Binance's format
      const q = new URL(u).searchParams, sym = (q.get('symbol') || '').replace(/USDT$/, '');
      const g = await self(`https://api.gateio.ws/api/v4/spot/candlesticks?currency_pair=${sym}_USDT&interval=${q.get('interval')}&from=${Math.floor(+q.get('startTime') / 1000)}&to=${Math.floor(+q.get('endTime') / 1000)}`);
      if (!g.ok) return reply({ code: -1121, msg: 'Invalid symbol.' }, 400);
      const rows = await g.json();
      return reply(rows.map((r) => [r[0] * 1000, r[5], r[3], r[4], r[2], r[6], r[0] * 1000 + 59999, '0', 1, '0', '0', '0']));
    }
    if (u.includes('/coins/list')) { // demo contract addresses (for the token check)
      return reply([{ id: 'tether', symbol: 'usdt', name: 'Tether', platforms: { ethereum: '0xdac17f958d2ee523a2206206994597c13d831ec7', tron: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t' } },
        { id: 'usd-coin', symbol: 'usdc', name: 'USDC', platforms: { ethereum: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48' } },
        { id: 'chainlink', symbol: 'link', name: 'Chainlink', platforms: { ethereum: '0x514910771af9ca656af840dff83e8264ecf986ca' } },
        { id: 'binancecoin', symbol: 'bnb', name: 'BNB', platforms: { ethereum: '0xb8c77482e45f1f44de1745f52c74426c631bdd52' } }]);
    }
    if (u.includes('/coins/markets')) { // demo: give each coin a logo link (answered below)
      return reply(load('cg-markets.json').map((c) => ({ ...c, image: c.image || `https://coin-images.coingecko.com/coins/images/demo/large/${c.id}.png` })));
    }
    if (u.includes('coin-images.coingecko.com') || u.includes('static.coinpaprika.com')) { // demo logo: a tiny coloured square (PNG)
      const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000' + '1f15c4890000000d49444154789c63f8cfc0f01f0005000201a1ac6a6e0000000049454e44ae426082', 'hex');
      return { ok: true, status: 200, headers: { get: (h) => (h.toLowerCase() === 'content-type' ? 'image/png' : null) }, arrayBuffer: async () => png.buffer.slice(png.byteOffset, png.byteOffset + png.length) };
    }
    // Demo candles: a random walk ending at the coin's current price.
    const mkCandles = (n, stepMs, last, seedStr) => {
      let seed = [...seedStr].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) % 2147483647, 7) || 7;
      const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
      const out = []; let p = last;
      const t0 = Math.floor(Date.now() / stepMs) * stepMs;
      for (let i = 0; i < n; i++) {
        const c = p, o = c * (1 + (rnd() - 0.5) * 0.02);
        const h = Math.max(o, c) * (1 + rnd() * 0.008), l = Math.min(o, c) * (1 - rnd() * 0.008);
        out.push({ t: t0 - i * stepMs, o, h, l, c, v: 5 + rnd() * 60 });
        p = o;
      }
      return out.reverse();
    };
    const nc = u.match(/\/candles\/[^?]+\?interval=(\w+)/);
    if (nc) {
      const step = { '1m': 6e4, '5m': 3e5, '15m': 9e5, '1h': 36e5, '1d': 864e5 }[nc[1]] || 36e5;
      return reply({ success: true, candles: mkCandles(400, step, 233, nc[1]).map((k) => ({ time: k.t / 1000, open: k.o, high: k.h, low: k.l, close: k.c, volume: k.v })) });
    }
    const oh = u.match(/\/coins\/([^/?]+)\/ohlc\?.*days=(\d+)/);
    if (oh) {
      const c = load('cg-markets.json').find((k) => k.id === oh[1]);
      const d = Number(oh[2]), step = d <= 2 ? 18e5 : d <= 30 ? 144e5 : 3456e5;
      return reply(mkCandles(Math.round((d * 864e5) / step), step, c.current_price, oh[1] + d).map((k) => [k.t, k.o, k.h, k.l, k.c]));
    }
    const chart = u.match(/\/coins\/([^/?]+)\/market_chart\?.*days=(\d+|max)/);
    if (chart) {
      const c = load('cg-markets.json').find((k) => k.id === chart[1]);
      const days = chart[2] === 'max' ? 1095 : Number(chart[2]), n = days <= 1 ? 288 : days <= 30 ? days * 24 : days;
      let p = c.current_price * (1 - Math.min(0.5, days / 400)), out = [];
      for (let i = 0; i < n; i++) { p *= 1 + Math.sin(i / 7) * 0.003 + 0.0005; out.push([Date.now() - (n - i) * (days * 864e5 / n), p]); }
      out.push([Date.now(), c.current_price]);
      return reply({ prices: out, market_caps: out.map(([t, v]) => [t, v * c.circulating_supply]) });
    }
    const detail = u.match(/\/coins\/([^/?]+)\?/);
    if (detail) {
      const c = load('cg-markets.json').find((k) => k.id === detail[1]);
      const ex = ['Binance', 'Coinbase Exchange', 'Kraken', 'OKX', 'Bybit'];
      return reply({ id: c.id, name: c.name, symbol: c.symbol, genesis_date: null, categories: ['Demo category'],
        description: { en: `${c.name} demo description. In live mode this text comes from CoinGecko.` },
        links: { homepage: ['https://example.com'], blockchain_site: ['https://example.com/explorer'] },
        market_data: { ath: { usd: c.current_price * 1.4 }, ath_date: { usd: '2025-10-06T00:00:00Z' }, ath_change_percentage: { usd: -28.6 },
          atl: { usd: c.current_price * 0.01 }, atl_date: { usd: '2015-01-14T00:00:00Z' }, atl_change_percentage: { usd: 9900 },
          high_24h: { usd: c.current_price * 1.02 }, low_24h: { usd: c.current_price * 0.97 }, price_change_percentage_30d: 4.2, price_change_percentage_1y: 31.5 },
        tickers: ex.map((e, i) => ({ base: c.symbol.toUpperCase(), target: i % 2 ? 'USD' : 'USDT', market: { name: e }, trust_score: i < 4 ? 'green' : 'yellow',
          converted_last: { usd: c.current_price * (1 + (i - 2) * 0.0004) }, converted_volume: { usd: c.total_volume / (i + 2) }, trade_url: 'https://example.com' })) });
    }
    // Demo exchange price lists (TrueCap's own volume): each demo coin on a few exchanges, in each exchange's own format.
    // the demo listed coins trade on the demo exchanges too (every 3rd one)
    const exMock = mockExchange(u, [...load('cg-markets.json'), ...mockListed().filter((_, i) => i % 3 === 0).map((c) => ({ id: c.id, symbol: c.symbol.toLowerCase(), current_price: c.price, total_volume: c.volume * 3 }))]);
    if (exMock) return reply(exMock);
    if (u.includes('api.llama.fi')) return reply({ total24h: 6.1e9, change_1d: 3.2, protocols: new Array(1700).fill(0) });
    if (u.includes('pro-api.coinmarketcap.com')) { // demo CoinMarketCap: CoinGecko's demo list, a little off
      const m = load('cg-markets.json');
      if (u.includes('/map')) return reply({ status: { credit_count: 0 }, data: [] });
      return reply({ status: { credit_count: 10 }, data: m.map((c, i) => ({ id: 1000 + i, slug: c.id, symbol: c.symbol.toUpperCase(), name: c.name, cmc_rank: i + 1, date_added: '2020-01-01T00:00:00.000Z',
        circulating_supply: c.circulating_supply * (i % 9 === 4 ? 1.4 : 1.0005), total_supply: c.total_supply, max_supply: c.max_supply, platform: null, tags: [],
        quote: { USD: { price: c.current_price * 1.001, market_cap: c.market_cap, volume_24h: c.total_volume * 0.9 } } })) });
    }
    if (u.includes('helius-rpc.com') || u.includes('solana-rpc.publicnode.com')) {
      const body = JSON.parse((opts && opts.body) || '{}');
      if (body.method === 'getAccountInfo') return reply({ jsonrpc: '2.0', id: 1, result: { value: { owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', data: { parsed: { info: { mintAuthority: body.params[0] === 'DemoMint0' ? null : 'Auth111', freezeAuthority: null } } } } } });
    }
    if (/publicnode|bnbchain\.org|mainnet\.base\.org|arbitrum\.io|polygon-rpc|avax\.network|optimism\.io/.test(u)) { // demo blockchain: every token has 1 billion (18 decimals)
      const body = JSON.parse((opts && opts.body) || '{}'), data = body.params && body.params[0] && body.params[0].data, to = String((body.params && body.params[0] && (body.params[0].to || body.params[0])) || '');
      // demo token contracts: 0x1111… has a mint and a pause function and an owner; 0x2222… renounced its owner; 0x3333… is an upgradeable proxy; others plain
      if (body.method === 'eth_getCode') return reply({ jsonrpc: '2.0', id: 1, result: to.startsWith('0x1111') || to.startsWith('0xdac17f') ? '0x6080' + '6340c10f19' + '638456cb59' + (to.startsWith('0xdac17f') ? '630ecb93c063f3bdc228' : '') + '00' : '0x608060405200' });
      if (body.method === 'eth_getStorageAt') return reply({ jsonrpc: '2.0', id: 1, result: to.startsWith('0x3333') && body.params[1].startsWith('0x3608') ? '0x' + '0'.repeat(24) + '9'.repeat(40) : '0x' + '0'.repeat(64) });
      if (data === '0x8da5cb5b') return reply({ jsonrpc: '2.0', id: 1, result: to.startsWith('0x2222') ? '0x' + '0'.repeat(64) : '0x' + '0'.repeat(24) + 'ab'.repeat(20) });
      return reply({ jsonrpc: '2.0', id: 1, result: data === '0x313ce567' ? '0x12' : '0x' + (10n ** 27n).toString(16) });
    }
    if (u.includes('api.dexpaprika.com')) { // demo DEX pools: WETH/USDC and WSOL/USDC
      const net = (u.match(/networks\/([^/]+)/) || [])[1];
      const pools = {
        ethereum: [{ id: '0xdemo1', dex_id: 'uniswap_v3', dex_name: 'Uniswap V3', volume_usd_24h: 2.4e8, liquidity_usd: 1.2e8, transactions_24h: 40000, tokens: [{ id: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2' }, { id: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48' }] },
          { id: '0xfake', dex_id: 'uniswap_v2', dex_name: 'Uniswap V2', volume_usd_24h: 9e8, liquidity_usd: 1.5e5, transactions_24h: 900, tokens: [{ id: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2' }, { id: '0xjunk' }] }],
        solana: [{ id: 'demoSol', dex_id: 'orca', dex_name: 'Orca', volume_usd_24h: 7.2e7, liquidity_usd: 1.5e7, transactions_24h: 90000, tokens: [{ id: 'So11111111111111111111111111111111111111112' }, { id: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' }] }],
      }[net] || [];
      return reply({ results: pools, has_next_page: false, next_cursor: '' });
    }
    if (u.includes('api.coinpaprika.com')) {
      const m = load('cg-markets.json');
      if (u.endsWith('/global')) return reply({ market_cap_usd: m.reduce((s, c) => s + (c.market_cap || 0), 0) * 1.03, volume_24h_usd: 1.1e11, cryptocurrencies_number: 2000 });
      const L = mockListed();
      if (u.includes('/v1/contracts/')) return reply(u.endsWith('/eth-ethereum') ? L.slice(0, 4).map((c, i) => ({ address: '0x' + String(i + 1).repeat(40), type: 'ERC20', id: c.id, active: true })) : u.endsWith('/sol-solana') ? L.slice(4, 6).map((c, i) => ({ address: 'DemoMint' + i, type: 'SPL', id: c.id, active: true })) : []);
      const dm = u.match(/\/coins\/([^/?]+)$/);
      if (dm) { const c = L.find((k) => k.id === dm[1]); return c ? reply({ id: c.id, name: c.name, symbol: c.symbol, description: `${c.name} is a demo coin made up for TrueCap's demo mode. It shows how a coin from the listed tier looks.`, links: { website: ['https://example.com/' + c.symbol.toLowerCase()], explorer: ['https://explorer.example.com/' + c.symbol.toLowerCase()] }, links_extended: [{ type: 'twitter', url: 'https://x.com/example' }], tags: [{ name: 'Demo' }, { name: 'Payments' }], started_at: '2021-04-01T00:00:00Z' }) : reply({ error: 'id not found' }, 404); }
      const hm = u.match(/\/tickers\/([^/?]+)\/historical/);
      if (hm) { const c = L.find((k) => k.id === hm[1]); if (!c) return reply({ error: 'id not found' }, 404); const out = []; for (let d = 364; d >= 1; d--) out.push({ timestamp: new Date(Math.floor(Date.now() / 864e5 - d) * 864e5).toISOString(), price: c.price * (1 + 0.3 * Math.sin(d / 20 + c.rank)) * Math.exp(d / 900), volume_24h: c.volume * (0.8 + 0.4 * Math.abs(Math.sin(d))), market_cap: c.cap }); return reply(out); }
      const fromCg = m.map((c, i) => ({ id: c.symbol + '-' + c.id, symbol: c.symbol.toUpperCase(), name: c.name, rank: i + 1, total_supply: c.total_supply, max_supply: c.max_supply,
        quotes: { USD: { price: c.current_price * (1 + ((i % 7) - 3) * 0.001), market_cap: c.market_cap, volume_24h: c.total_volume * 0.8, percent_change_1h: 0.1, percent_change_24h: 1, percent_change_7d: 2 } } }));
      return reply([...fromCg, ...L.map((c) => ({ id: c.id, symbol: c.symbol, name: c.name, rank: fromCg.length + c.rank, total_supply: c.cap / c.price * 1.2, max_supply: c.rank % 2 ? c.cap / c.price * 2 : null,
        quotes: { USD: { price: c.price, market_cap: c.cap, volume_24h: c.volume, percent_change_1h: ((c.rank % 9) - 4) * 0.3, percent_change_24h: ((c.rank % 13) - 6) * 1.1, percent_change_7d: ((c.rank % 17) - 8) * 2.3, percent_change_30d: 12, percent_change_1y: -40, ath_price: c.price * 4, ath_date: '2024-03-14T00:00:00Z' } } }))]);
    }
    if (u.includes('/global')) return reply(load('cg-global.json'));
    if (u.includes('/simple/price')) return reply(load('cg-simple.json'));
    if (u.includes('nonkyc')) {
      const w = wobble();
      return reply(load('nonkyc-tickers.json').map((t) => ({ ...t, last_price: String(Number(t.last_price) * w) })));
    }
    if (u.includes('pyblock')) { // demo: pretend the last swap was 20 minutes ago
      const f = load('pyblock.json');
      if (f.recent.swaps[0]) f.recent.swaps[0].t = Math.floor(Date.now() / 1000) - 1200;
      return reply(u.includes('a=stats') ? f.stats : f.recent);
    }
    if (u.includes('safe.trade') || u.includes('safetrade.com')) return reply(load('safetrade-tickers.json'));
    if (u.includes('neoxa')) return reply(load('neoxa-tickers.json'));
    if (u.includes('/spot/candlesticks')) { // demo Gate.io candles: end at the demo coin's price, match its 1h/24h/7d changes,
      // honour from/to, refuse more than 10,000 candles back, and start 3 years ago (the demo "listing")
      const q = new URL(u).searchParams;
      const sym = (q.get('currency_pair') || '').replace(/_USDT$/, '');
      const c = load('cg-markets.json').find((k) => k.symbol.toUpperCase() === sym);
      if (!c) return { ok: false, status: 400, json: async () => ({ label: 'INVALID_CURRENCY_PAIR' }) };
      const STEPS = { '1m': 6e4, '5m': 3e5, '15m': 9e5, '30m': 18e5, '1h': 36e5, '4h': 144e5, '1d': 864e5 };
      const step = STEPS[q.get('interval')] || 36e5, now = Date.now(), p = c.current_price;
      const end = Math.floor((q.get('to') ? q.get('to') * 1000 : now) / step) * step;
      const start = q.get('from') ? Math.ceil(q.get('from') * 1000 / step) * step : end - ((+q.get('limit') || 100) - 1) * step;
      if (start < now - 10000 * step) return { ok: false, status: 400, json: async () => ({ label: 'INVALID_PARAM_VALUE', message: 'Candlestick too long ago. Maximum 10000 points ago are allowed' }) };
      const listed = now - 3 * 365 * 864e5;
      const at = [[now - 7 * 864e5, p / (1 + (c.price_change_percentage_7d_in_currency || 0) / 100)], [now - 864e5, p / (1 + (c.price_change_percentage_24h_in_currency || 0) / 100)], [now - 36e5, p / (1 + (c.price_change_percentage_1h_in_currency || 0) / 100)], [now, p]];
      const priceAt = (t) => {
        if (t <= at[0][0]) { const yrs = (at[0][0] - t) / (365 * 864e5); return at[0][1] * Math.exp(-0.45 * yrs) * (1 + 0.08 * Math.sin(t / (9 * 864e5))); }
        for (let i = 1; i < at.length; i++) if (t <= at[i][0]) { const f = (t - at[i - 1][0]) / (at[i][0] - at[i - 1][0]); return at[i - 1][1] + f * (at[i][1] - at[i - 1][1]); }
        return p;
      };
      const rows = [];
      for (let t = Math.max(start, Math.ceil(listed / step) * step); t <= end && rows.length < 1000; t += step) {
        const o = priceAt(t), cl = priceAt(t + step), w = Math.abs(cl - o) * 0.6 + o * 0.002;
        rows.push([String(t / 1000), '0', String(cl), String(Math.max(o, cl) + w), String(Math.min(o, cl) - w), String(o), String((1 + Math.abs(Math.sin(t / 7e6))) * 1e6 / p), 'true']);
      }
      return reply(rows);
    }
    if (u.includes('exchange.kilombino.com')) { // demo: the last swap was 30 minutes ago
      const f = load('xbt-swaps.json').kiloexchange;
      if (f.trades.trades[0]) f.trades.trades[0].ts = Date.now() - 30 * 60e3;
      return reply(u.includes('/trades') ? f.trades : f.pool);
    }
    if (u.includes('lazarus-xbt')) { // demo: move the swaps so the newest is 15 minutes old
      const f = load('xbt-swaps.json').lazswap, fills = f.network.pairs.btc.fills;
      const shift = Math.floor(Date.now() / 1000) - 900 - Math.max(...fills.map((x) => x.at));
      fills.forEach((x) => { x.at += shift; });
      return reply(f);
    }
    if (u.includes('paperclip-xbt')) return reply(load('xbt-swaps.json').paperclip);
    if (u.includes('alphapool')) {
      const f = load('xbt-swaps.json').alphaswap, k = Object.keys(f).find((m) => u.includes(m));
      return k ? reply(u.includes('/candles') ? f[k].candles : f[k].market) : { ok: false, status: 404, json: async () => ({}) };
    }
    if (opts.method === 'POST') return { ok: false, status: 503, json: async () => ({ error: { message: 'no node in mock' } }) };
    return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
  };
};
