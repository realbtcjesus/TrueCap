// Every pair on an exchange, read from its public "all prices" list, in one shape:
//   [base, quote, last price (in the quote currency), 24h volume (in the base currency)]
// Used by the volume counter (lib/volume.js) and the Frankfurt helper (relay.js).
// Formats checked against each exchange's live answer on 2026-12-29.

// Quote currencies, longest first, for exchanges that write pairs as one word (BTCUSDT).
const QUOTES = ['FDUSD', 'PYUSD', 'RLUSD', 'USDT', 'USDC', 'TUSD', 'BUSD', 'USD1', 'USDE', 'USDD', 'USDS', 'USDP', 'EURI', 'EURC', 'BIDR', 'IDRT',
  'DAI', 'EUR', 'TRY', 'BRL', 'JPY', 'GBP', 'AUD', 'CAD', 'CHF', 'ZAR', 'UAH', 'PLN', 'RUB', 'ARS', 'MXN', 'COP', 'IDR', 'KRW', 'NGN', 'SGD', 'HKD',
  'THB', 'BTC', 'ETH', 'BNB', 'TRX', 'XRP', 'DOGE', 'SOL', 'USD', 'HT', 'MX', 'BGB', 'OKB', 'KCS'];
function split(sym) {
  const s = String(sym).toUpperCase();
  for (const q of QUOTES) if (s.length > q.length && s.endsWith(q)) return [s.slice(0, -q.length), q];
  return null;
}
// Some exchanges use their own short names.
const ALIAS = { XBT: 'BTC', XDG: 'DOGE', UST: 'USDT', UDC: 'USDC', TSD: 'TUSD', DSH: 'DASH', IOT: 'IOTA', QTM: 'QTUM', ALG: 'ALGO', ATO: 'ATOM', MNA: 'MANA', EUT: 'EURT' };
const name = (s) => { const u = String(s).toUpperCase(); return ALIAS[u] || u; };
const pair = (b, q, last, vol) => [name(b), name(q), Number(last), Number(vol)];
const ok = (p) => p[0] && p[1] && p[0] !== p[1] && p[2] > 0 && p[3] >= 0;

const EXCHANGES = {
  binance: { name: 'Binance', url: 'https://api.binance.com/api/v3/ticker/24hr?type=MINI', relay: true,
    parse: (j) => j.map((t) => { const s = split(t.symbol); return s && pair(s[0], s[1], t.lastPrice, t.volume); }) },
  bybit: { name: 'Bybit', url: 'https://api.bybit.com/v5/market/tickers?category=spot', relay: true,
    parse: (j) => j.result.list.map((t) => { const s = split(t.symbol); return s && pair(s[0], s[1], t.lastPrice, t.volume24h); }) },
  okx: { name: 'OKX', url: 'https://www.okx.com/api/v5/market/tickers?instType=SPOT',
    parse: (j) => j.data.map((t) => { const [b, q] = t.instId.split('-'); return pair(b, q, t.last, t.vol24h); }) },
  coinbase: { name: 'Coinbase', url: 'https://api.coinbase.com/api/v3/brokerage/market/products?product_type=SPOT',
    // USDC books are shared with the USD ones (BTC-USDC is an alias of BTC-USD): count them once.
    parse: (j) => j.products.filter((p) => !p.alias && p.status === 'online' && !p.trading_disabled)
      .map((p) => pair(p.base_currency_id, p.quote_currency_id, p.price, p.volume_24h)) },
  bitget: { name: 'Bitget', url: 'https://api.bitget.com/api/v2/spot/market/tickers',
    parse: (j) => j.data.map((t) => { const s = split(t.symbol); return s && pair(s[0], s[1], t.lastPr, t.baseVolume); }) },
  upbit: { name: 'Upbit', url: 'https://api.upbit.com/v1/ticker/all?quote_currencies=KRW,USDT,BTC',
    parse: (j) => j.map((t) => { const [q, b] = t.market.split('-'); return pair(b, q, t.trade_price, t.acc_trade_volume_24h); }) },
  mexc: { name: 'MEXC', url: 'https://api.mexc.com/api/v3/ticker/24hr',
    parse: (j) => j.map((t) => { const s = split(t.symbol); return s && pair(s[0], s[1], t.lastPrice, t.volume); }) },
  gate: { name: 'Gate', url: 'https://api.gateio.ws/api/v4/spot/tickers',
    parse: (j) => j.map((t) => { const [b, q] = t.currency_pair.split('_'); return pair(b, q, t.last, t.base_volume); }) },
  htx: { name: 'HTX', url: 'https://api.huobi.pro/market/tickers',
    parse: (j) => j.data.map((t) => { const s = split(t.symbol); return s && pair(s[0], s[1], t.close, t.amount); }) },
  kucoin: { name: 'KuCoin', url: 'https://api.kucoin.com/api/v1/market/allTickers',
    parse: (j) => j.data.ticker.map((t) => { const [b, q] = t.symbol.split('-'); return pair(b, q, t.last, t.vol); }) },
  kraken: { name: 'Kraken', url: 'https://api.kraken.com/0/public/Ticker', pairsUrl: 'https://api.kraken.com/0/public/AssetPairs',
    // Kraken's price list uses codes like XXBTZUSD; its pair list says what each one is (XBT/USD).
    parse: (j, extra) => Object.entries(j.result).map(([k, t]) => {
      const p = extra && extra.result && extra.result[k];
      if (!p || !p.wsname) return null;
      const [b, q] = p.wsname.split('/');
      return pair(b, q, t.c[0], t.v[1]);
    }) },
  cryptocom: { name: 'Crypto.com', url: 'https://api.crypto.com/exchange/v1/public/get-tickers',
    parse: (j) => j.result.data.filter((t) => /^[A-Z0-9]+_[A-Z0-9]+$/.test(t.i)).map((t) => { const [b, q] = t.i.split('_'); return pair(b, q, t.a, t.v); }) },
  bitfinex: { name: 'Bitfinex', url: 'https://api-pub.bitfinex.com/v2/tickers?symbols=ALL',
    parse: (j) => j.filter((t) => typeof t[0] === 'string' && t[0][0] === 't').map((t) => {
      const s = t[0].slice(1), [b, q] = s.includes(':') ? s.split(':') : [s.slice(0, 3), s.slice(3)];
      return pair(b, q, t[7], t[8]);
    }) },
  // --- added 2026-12-29 (the 14 biggest exchanges in CoinGecko's top 100 that TrueCap didn't track) ---
  pionex: { name: 'Pionex', url: 'https://api.pionex.com/api/v1/market/tickers',
    parse: (j) => j.data.tickers.map((t) => { const [b, q] = t.symbol.split('_'); return pair(b, q, t.close, t.volume); }) },
  bitazza: { name: 'Bitazza', url: 'https://apexapi.bitazza.com:8443/AP/summary',
    parse: (j) => j.map((t) => { const [b, q] = String(t.trading_pairs).split('_'); return pair(b, q, t.last_price, t.base_volume); }) },
  bullish: { name: 'Bullish', url: 'https://api.exchange.bullish.com/aggregator-api/v1/tickers',
    // also lists options and perpetuals (BTC-USDC-20261229-49600-P): spot markets only
    parse: (j) => Object.entries(j).filter(([k, t]) => /^[A-Z0-9]+-[A-Z0-9]+$/.test(k) && t.spotTradingEnabled !== false)
      .map(([, t]) => pair(t.baseSymbol, t.quoteSymbol, t.last, t.baseVolume)) },
  weex: { name: 'WEEX', url: 'https://api-spot.weex.com/api/v3/market/ticker/24hr',
    parse: (j) => j.map((t) => { const s = split(t.symbol); return s && pair(s[0], s[1], t.lastPrice, t.volume); }) },
  biconomy: { name: 'Biconomy', url: 'https://www.biconomy.com/api/v1/tickers',
    parse: (j) => j.ticker.map((t) => { const [b, q] = String(t.symbol).split('_'); return pair(b, q, t.last, t.vol); }) },
  hotcoin: { name: 'Hotcoin', url: 'https://api.hotcoinfin.com/v1/market/ticker',
    parse: (j) => j.ticker.map((t) => { const [b, q] = String(t.symbol).split('_'); return pair(b, q, t.last, t.vol); }) },
  toobit: { name: 'Toobit', url: 'https://api.toobit.com/quote/v1/ticker/24hr',
    // delisted pairs keep their last day's figures: skip anything not updated in 2 days
    parse: (j) => j.filter((t) => Date.now() - Number(t.t) < 2 * 864e5).map((t) => { const s = split(t.s); return s && pair(s[0], s[1], t.c, t.v); }) },
  lbank: { name: 'LBank', url: 'https://api.lbkex.com/v2/ticker/24hr.do?symbol=all',
    parse: (j) => j.data.map((t) => { const [b, q] = String(t.symbol).split('_'); return pair(b, q, t.ticker.latest, t.ticker.vol); }) },
  digifinex: { name: 'DigiFinex', url: 'https://openapi.digifinex.com/v3/ticker',
    parse: (j) => j.ticker.map((t) => { const [b, q] = String(t.symbol).split('_'); return pair(b, q, t.last, t.vol); }) },
  ourbit: { name: 'Ourbit', url: 'https://api.ourbit.com/api/v3/ticker/24hr', relay: true, // refuses US visitors; same format as MEXC
    parse: (j) => j.map((t) => { const s = split(String(t.symbol).replace('_', '')); return s && pair(s[0], s[1], t.lastPrice, t.volume); }) },
  whitebit: { name: 'WhiteBIT', url: 'https://whitebit.com/api/v4/public/ticker',
    parse: (j) => Object.entries(j).filter(([k, t]) => !/_PERP$/.test(k) && !t.isFrozen).map(([k, t]) => { const [b, q] = k.split('_'); return pair(b, q, t.last_price, t.base_volume); }) },
  xt: { name: 'XT.COM', url: 'https://sapi.xt.com/v4/public/ticker',
    parse: (j) => j.result.map((t) => { const [b, q] = String(t.s).split('_'); return pair(b, q, t.c, t.q); }) },
  bithumb: { name: 'Bithumb', url: 'https://api.bithumb.com/public/ticker/ALL_KRW',
    parse: (j) => Object.entries(j.data).filter(([, t]) => t && typeof t === 'object').map(([b, t]) => pair(b, 'KRW', t.closing_price, t.units_traded_24H)) },
  coinw: { name: 'CoinW', url: 'https://api.coinw.com/api/v1/public?command=returnTicker',
    // "baseVolume" here is the volume in the quote currency (USDT), so divide by the price
    parse: (j) => Object.entries(j.data).filter(([, t]) => !Number(t.isFrozen)).map(([k, t]) => { const [b, q] = k.split('_'); return pair(b, q, t.last, Number(t.baseVolume) / Number(t.last)); }) },
  bitstamp: { name: 'Bitstamp', url: 'https://www.bitstamp.net/api/v2/ticker/',
    parse: (j) => j.map((t) => { const [b, q] = String(t.pair).split('/'); return pair(b, q, t.last, t.volume); }) },
  // --- added 2027-01-01: exchanges where smaller coins (many mined ones) trade, and big regional exchanges ---
  nonkyc: { name: 'NonKYC', url: 'https://api.nonkyc.io/api/v2/tickers',
    // XBT here is Bitcoin BLAKE2b (counted separately from its own markets), not bitcoin: its pairs are skipped
    parse: (j) => j.map((t) => { const [b, q] = String(t.ticker_id || '').split('_'); if (/^(XBT|BTCB2)$/i.test(b) || /^(XBT|BTCB2)$/i.test(q)) return null; return pair(b, q, t.last_price, t.base_volume); }) },
  tradeogre: { name: 'TradeOgre', url: 'https://tradeogre.com/api/v1/markets',
    // [{ "XMR-BTC": { price, volume (in the quote currency), … } }]: the side that's a common quote currency is the quote
    parse: (j) => j.flatMap((o) => Object.entries(o)).map(([k, t]) => {
      const [x, y] = k.split('-'), Q = ['USDT', 'USDC', 'BTC', 'LTC', 'XMR'];
      const [b, q] = Q.includes(y) && (!Q.includes(x) || Q.indexOf(y) <= Q.indexOf(x)) ? [x, y] : Q.includes(x) ? [y, x] : [x, y];
      const price = Number(t.price); return price > 0 ? pair(b, q, price, Number(t.volume) / price) : null;
    }) },
  coinex: { name: 'CoinEx', url: 'https://api.coinex.com/v1/market/ticker/all',
    parse: (j) => Object.entries(j.data.ticker).map(([k, t]) => { const s = split(k); return s && pair(s[0], s[1], t.last, t.vol); }) },
  bitmart: { name: 'BitMart', url: 'https://api-cloud.bitmart.com/spot/quotation/v3/tickers',
    // each row: [symbol, last, base volume, quote volume, …]
    parse: (j) => j.data.map((t) => { const [b, q] = String(t[0]).split('_'); return pair(b, q, t[1], t[2]); }) },
  poloniex: { name: 'Poloniex', url: 'https://api.poloniex.com/markets/ticker24h',
    parse: (j) => j.map((t) => { const [b, q] = String(t.symbol).split('_'); return pair(b, q, t.close, t.quantity); }) },
  ascendex: { name: 'AscendEX', url: 'https://ascendex.com/api/pro/v1/spot/ticker',
    parse: (j) => j.data.map((t) => { const [b, q] = String(t.symbol).split('/'); return pair(b, q, t.close, t.volume); }) },
  bitrue: { name: 'Bitrue', url: 'https://openapi.bitrue.com/api/v1/ticker/24hr',
    parse: (j) => j.map((t) => { const s = split(t.symbol); return s && pair(s[0], s[1], t.lastPrice, t.volume); }) },
  bitvavo: { name: 'Bitvavo', url: 'https://api.bitvavo.com/v2/ticker/24h',
    parse: (j) => j.map((t) => { const [b, q] = String(t.market).split('-'); return pair(b, q, t.last, t.volume); }) },
  btcturk: { name: 'BtcTurk', url: 'https://api.btcturk.com/api/v2/ticker',
    parse: (j) => j.data.map((t) => pair(t.numeratorSymbol || t.numerator, t.denominatorSymbol || t.denominator, t.last, t.volume)) },
  coinone: { name: 'Coinone', url: 'https://api.coinone.co.kr/public/v2/ticker_new/KRW',
    parse: (j) => j.tickers.map((t) => pair(t.target_currency, t.quote_currency, t.last, t.target_volume)) },
  // --- added 2027-01-01 (second round): regulated regional exchanges, and other large spot exchanges ---
  bitso: { name: 'Bitso', url: 'https://api.bitso.com/v3/ticker/',
    parse: (j) => j.payload.map((t) => { const [b, q] = String(t.book).split('_'); return pair(b, q, t.last, t.volume); }) },
  bitbank: { name: 'bitbank', url: 'https://public.bitbank.cc/tickers',
    parse: (j) => j.data.map((t) => { const [b, q] = String(t.pair).split('_'); return pair(b, q, t.last, t.vol); }) },
  bitkub: { name: 'Bitkub', url: 'https://api.bitkub.com/api/market/ticker',
    // keys like THB_BTC (quote first); baseVolume is in the coin
    parse: (j) => Object.entries(j).map(([k, t]) => { const [q, b] = k.split('_'); return pair(b, q, t.last, t.baseVolume); }) },
  luno: { name: 'Luno', url: 'https://api.luno.com/api/1/tickers',
    parse: (j) => j.tickers.filter((t) => t.status !== 'DISABLED').map((t) => { const s = split(t.pair); return s && pair(s[0], s[1], t.last_trade, t.rolling_24_hour_volume); }) },
  cexio: { name: 'CEX.IO', url: 'https://cex.io/api/tickers/USD/EUR/GBP/USDT/USDC/BTC',
    parse: (j) => j.data.map((t) => { const [b, q] = String(t.pair).split(':'); return pair(b, q, t.last, t.volume); }) },
  backpack: { name: 'Backpack', url: 'https://api.backpack.exchange/api/v1/tickers',
    parse: (j) => j.filter((t) => !/_PERP$/.test(t.symbol)).map((t) => { const [b, q] = String(t.symbol).split('_'); return pair(b, q, t.lastPrice, t.volume); }) },
  hashkey: { name: 'HashKey Global', url: 'https://api-glb.hashkey.com/quote/v1/ticker/24hr',
    parse: (j) => j.map((t) => { const s = split(t.s); return s && pair(s[0], s[1], t.c, t.v); }) },
  bingx: { name: 'BingX', url: () => `https://open-api.bingx.com/openApi/spot/v1/ticker/24hr?timestamp=${Date.now()}`,
    parse: (j) => j.data.map((t) => { const [b, q] = String(t.symbol).split('-'); return pair(b, q, t.lastPrice, t.volume); }) },
  binanceus: { name: 'Binance.US', url: 'https://api.binance.us/api/v3/ticker/24hr',
    parse: (j) => j.map((t) => { const s = split(t.symbol); return s && pair(s[0], s[1], t.lastPrice, t.volume); }) },
  korbit: { name: 'Korbit', url: 'https://api.korbit.co.kr/v1/ticker/detailed/all',
    parse: (j) => Object.entries(j).map(([k, t]) => { const [b, q] = k.split('_'); return pair(b, q, t.last, t.volume); }) },
  wazirx: { name: 'WazirX', url: 'https://api.wazirx.com/sapi/v1/tickers/24hr',
    parse: (j) => j.map((t) => pair(t.baseAsset, t.quoteAsset, t.lastPrice, t.volume)) },
  // Gemini has no all-markets list with volume, so each market is asked for on its own (lib/tickers.js geminiPairs):
  // about 40 markets per refresh, each refreshed every 10 minutes (Jan 1, 2027).
  gemini: { name: 'Gemini', custom: (get) => geminiPairs(get) },
  indodax: { name: 'Indodax', url: 'https://indodax.com/api/ticker_all',
    parse: (j) => Object.entries(j.tickers).map(([k, t]) => { const [b, q] = k.split('_'); return pair(b, q, t.last, t['vol_' + b]); }) },
};

async function geminiPairs(get) {
  const c = extraCache.gemini || (extraCache.gemini = { symsAt: 0, syms: null, t: {} });
  if (!c.syms || Date.now() - c.symsAt > 6 * 36e5) { c.syms = await get('https://api.gemini.com/v1/symbols'); c.symsAt = Date.now(); }
  const QS = ['rlusd', 'gusd', 'usdc', 'usdt', 'usd', 'btc'];
  const want = c.syms.map((sym) => { const q = QS.find((x) => sym.endsWith(x)); return q && q !== 'gusd' && q !== 'rlusd' && sym.length > q.length ? [sym, sym.slice(0, -q.length), q] : null; }).filter(Boolean);
  const age = (sym) => (c.t[sym] ? c.t[sym].at : 0);
  const stale = want.filter(([sym]) => Date.now() - age(sym) > 10 * 60e3).sort((a, b) => age(a[0]) - age(b[0])).slice(0, 40);
  for (let i = 0; i < stale.length; i += 5) {
    await Promise.all(stale.slice(i, i + 5).map(async ([sym]) => { try { c.t[sym] = { at: Date.now(), j: await get('https://api.gemini.com/v1/pubticker/' + sym) }; } catch { /* try again next time */ } }));
  }
  return want.map(([sym, b, q]) => { const e = c.t[sym]; if (!e || Date.now() - e.at > 30 * 60e3) return null; return pair(b, q, e.j.last, e.j.volume && e.j.volume[b.toUpperCase()]); }).filter(Boolean);
}

const UA = { accept: 'application/json', 'user-agent': 'Mozilla/5.0 (TrueCap market data)' };
const extraCache = {}; // Kraken's pair list, reloaded every 6 hours

// Fetch one exchange's pairs directly. Throws with .status set when the exchange refuses (e.g. 451 / 403).
async function fetchPairs(fetchImpl, key, { timeoutMs = 20000 } = {}) {
  const ex = EXCHANGES[key];
  if (!ex) throw new Error('unknown exchange ' + key);
  const get = async (url) => {
    const r = await fetchImpl(url, { headers: UA, signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) { const e = new Error(`${ex.name} answered ${r.status}`); e.status = r.status; throw e; }
    return r.json();
  };
  let extra = null;
  if (ex.pairsUrl) {
    const c = extraCache[key];
    if (c && Date.now() - c.at < 6 * 36e5) extra = c.data;
    else { extra = await get(ex.pairsUrl); extraCache[key] = { at: Date.now(), data: extra }; }
  }
  const list = (ex.custom ? await ex.custom(get) : ex.parse(await get(typeof ex.url === 'function' ? ex.url() : ex.url), extra)).filter((p) => p && ok(p));
  if (!list.length) throw new Error(`${ex.name} returned no pairs`);
  return list;
}

module.exports = { EXCHANGES, fetchPairs, split, name };
