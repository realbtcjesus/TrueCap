// Every pair on an exchange, read from its public "all prices" list, in one shape:
//   [base, quote, last price (in the quote currency), 24h volume (in the base currency)]
// Used by the volume counter (lib/volume.js) and the Frankfurt helper (relay.js).
// Formats checked against each exchange's live answer on 2026-12-29.

// Quote currencies, longest first, for exchanges that write pairs as one word (BTCUSDT).
const QUOTES = ['FDUSD', 'PYUSD', 'RLUSD', 'USDT', 'USDC', 'TUSD', 'BUSD', 'USD1', 'USDE', 'USDD', 'USDS', 'USDP', 'EURI', 'EURC', 'BIDR', 'IDRT',
  'DAI', 'EUR', 'TRY', 'BRL', 'JPY', 'GBP', 'AUD', 'CAD', 'CHF', 'ZAR', 'UAH', 'PLN', 'RUB', 'ARS', 'MXN', 'COP', 'IDR', 'KRW', 'NGN', 'SGD', 'HKD',
  'BTC', 'ETH', 'BNB', 'TRX', 'XRP', 'DOGE', 'SOL', 'USD', 'HT', 'MX', 'BGB', 'OKB', 'KCS'];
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
  bitstamp: { name: 'Bitstamp', url: 'https://www.bitstamp.net/api/v2/ticker/',
    parse: (j) => j.map((t) => { const [b, q] = String(t.pair).split('/'); return pair(b, q, t.last, t.volume); }) },
};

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
  const list = ex.parse(await get(ex.url), extra).filter((p) => p && ok(p));
  if (!list.length) throw new Error(`${ex.name} returned no pairs`);
  return list;
}

module.exports = { EXCHANGES, fetchPairs, split, name };
