// The exchange check: how much real money sits in each exchange's order books, next to how much
// trading the exchange reports.
//
// Heavy real trading needs real orders behind it. An exchange that reports far more trading than its
// order books could support (compared with the other exchanges, on the same coins) is probably
// inflating its volume. So every sampleMinutes TrueCap reads the order book of a few big coins on
// each exchange and works out:
//   depth: the dollars of buy and sell orders within 2% of the middle price
//   reported: the 24h volume the exchange reports for that pair (from its price list, lib/volume.js)
//   turnover: reported / depth (how many times a day the whole nearby book would have to trade)
// One reading means little, so it keeps a day of readings and compares medians. Nothing on the site
// changes from this: it's a report (/api/exchange-check, and the private stats page).

const fs = require('fs');

const lo = (s) => String(s).toLowerCase();
// Each exchange's order-book address for a pair, and where the bids and asks are in its answer.
// quote: the quote currency TrueCap reads on that exchange.
const BOOKS = {
  binance: { quote: 'USDT', relay: true, url: (b, q) => `https://api.binance.com/api/v3/depth?symbol=${b}${q}&limit=1000` },
  bybit: { quote: 'USDT', relay: true, url: (b, q) => `https://api.bybit.com/v5/market/orderbook?category=spot&symbol=${b}${q}&limit=200`, at: (j) => j.result, bids: 'b', asks: 'a' },
  okx: { quote: 'USDT', url: (b, q) => `https://www.okx.com/api/v5/market/books?instId=${b}-${q}&sz=400`, at: (j) => j.data[0] },
  coinbase: { quote: 'USD', url: (b) => `https://api.exchange.coinbase.com/products/${b}-USD/book?level=2` },
  bitget: { quote: 'USDT', url: (b, q) => `https://api.bitget.com/api/v2/spot/market/orderbook?symbol=${b}${q}&type=step0&limit=150`, at: (j) => j.data },
  upbit: { quote: 'KRW', url: (b) => `https://api.upbit.com/v1/orderbook?markets=KRW-${b}`,
    parse: (j) => { const u = (j[0] && j[0].orderbook_units) || []; return { bids: u.map((x) => [x.bid_price, x.bid_size]), asks: u.map((x) => [x.ask_price, x.ask_size]) }; } },
  mexc: { quote: 'USDT', url: (b, q) => `https://api.mexc.com/api/v3/depth?symbol=${b}${q}&limit=1000` },
  gate: { quote: 'USDT', url: (b, q) => `https://api.gateio.ws/api/v4/spot/order_book?currency_pair=${b}_${q}&limit=200` },
  htx: { quote: 'USDT', url: (b, q) => `https://api.huobi.pro/market/depth?symbol=${lo(b)}${lo(q)}&type=step0`, at: (j) => j.tick },
  kucoin: { quote: 'USDT', relay: true, url: (b, q) => `https://api.kucoin.com/api/v1/market/orderbook/level2_100?symbol=${b}-${q}`, at: (j) => j.data },
  kraken: { quote: 'USD', url: (b) => `https://api.kraken.com/0/public/Depth?pair=${{ BTC: 'XBT', DOGE: 'XDG' }[b] || b}USD&count=500`, at: (j) => Object.values(j.result || {})[0] },
  cryptocom: { quote: 'USDT', url: (b, q) => `https://api.crypto.com/exchange/v1/public/get-book?instrument_name=${b}_${q}&depth=150`, at: (j) => j.result.data[0] },
  bitfinex: { quote: 'USD', url: (b) => `https://api-pub.bitfinex.com/v2/book/t${b.length > 3 ? b + ':' : b}USD/P1?len=250`,
    parse: (j) => ({ bids: j.filter((x) => x[2] > 0).map((x) => [x[0], x[2]]), asks: j.filter((x) => x[2] < 0).map((x) => [x[0], -x[2]]) }) },
  pionex: { quote: 'USDT', url: (b, q) => `https://api.pionex.com/api/v1/market/depth?symbol=${b}_${q}&limit=1000`, at: (j) => j.data },
  bitazza: { quote: 'USDT', url: (b, q) => `https://apexapi.bitazza.com:8443/AP/orderbook?market_pair=${b}_${q}&depth=200&level=2` },
  bullish: { quote: 'USDC', url: (b) => `https://api.exchange.bullish.com/trading-api/v1/markets/${b}USDC/orderbook/hybrid` },
  weex: { quote: 'USDT', url: (b, q) => `https://api-spot.weex.com/api/v3/market/depth?symbol=${b}${q}&limit=200`, at: (j) => j.data || j },
  biconomy: { quote: 'USDT', url: (b, q) => `https://www.biconomy.com/api/v1/depth?symbol=${b}_${q}&size=100`, at: (j) => j.data || j },
  hotcoin: { quote: 'USDT', url: (b, q) => `https://api.hotcoinfin.com/v1/depth?symbol=${lo(b)}_${lo(q)}&step=60`, at: (j) => (j.data && (j.data.depth || j.data)) || j },
  toobit: { quote: 'USDT', url: (b, q) => `https://api.toobit.com/quote/v1/depth?symbol=${b}${q}&limit=200`, bids: 'b', asks: 'a' },
  lbank: { quote: 'USDT', url: (b, q) => `https://api.lbkex.com/v2/depth.do?symbol=${lo(b)}_${lo(q)}&size=200`, at: (j) => j.data },
  digifinex: { quote: 'USDT', url: (b, q) => `https://openapi.digifinex.com/v3/order_book?symbol=${lo(b)}_${lo(q)}&limit=150` },
  ourbit: { quote: 'USDT', relay: true, url: (b, q) => `https://api.ourbit.com/api/v3/depth?symbol=${b}${q}&limit=1000` },
  whitebit: { quote: 'USDT', url: (b, q) => `https://whitebit.com/api/v4/public/orderbook/${b}_${q}?limit=100&level=0` },
  xt: { quote: 'USDT', url: (b, q) => `https://sapi.xt.com/v4/public/depth?symbol=${lo(b)}_${lo(q)}&limit=500`, at: (j) => j.result },
  bithumb: { quote: 'KRW', relay: true, url: (b) => `https://api.bithumb.com/public/orderbook/${b}_KRW?count=30`, at: (j) => j.data },
  coinw: { quote: 'USDT', url: (b, q) => `https://api.coinw.com/api/v1/public?command=returnOrderBook&symbol=${b}_${q}&size=20`, at: (j) => j.data },
  bitstamp: { quote: 'USD', url: (b) => `https://www.bitstamp.net/api/v2/order_book/${lo(b)}usd/` },
  // added 2027-01-01
  nonkyc: { quote: 'USDT', url: (b, q) => `https://api.nonkyc.io/api/v2/market/orderbook?symbol=${b}_${q}&limit=500` },
  tradeogre: { quote: 'USDT', url: (b, q) => `https://tradeogre.com/api/v1/orders/${b}-${q}`,
    parse: (j) => ({ bids: Object.entries(j.buy || {}).map(([p, a]) => [p, a]), asks: Object.entries(j.sell || {}).map(([p, a]) => [p, a]) }) },
  coinex: { quote: 'USDT', url: (b, q) => `https://api.coinex.com/v2/spot/depth?market=${b}${q}&limit=50&interval=0`, at: (j) => j.data && j.data.depth },
  bitmart: { quote: 'USDT', url: (b, q) => `https://api-cloud.bitmart.com/spot/quotation/v3/books?symbol=${b}_${q}&limit=50`, at: (j) => j.data },
  poloniex: { quote: 'USDT', url: (b, q) => `https://api.poloniex.com/markets/${b}_${q}/orderBook?limit=150`,
    // flat lists: [price, amount, price, amount, …]
    parse: (j) => { const pairs = (a) => { const o = []; for (let i = 0; i + 1 < (a || []).length; i += 2) o.push([a[i], a[i + 1]]); return o; }; return { bids: pairs(j.bids), asks: pairs(j.asks) }; } },
  ascendex: { quote: 'USDT', url: (b, q) => `https://ascendex.com/api/pro/v1/depth?symbol=${b}/${q}`, at: (j) => j.data && j.data.data },
  bitrue: { quote: 'USDT', url: (b, q) => `https://openapi.bitrue.com/api/v1/depth?symbol=${b}${q}&limit=100` },
  bitvavo: { quote: 'EUR', url: (b) => `https://api.bitvavo.com/v2/${b}-EUR/book?depth=300` },
  btcturk: { quote: 'USDT', url: (b, q) => `https://api.btcturk.com/api/v2/orderbook?pairSymbol=${b}${q}&limit=100`, at: (j) => j.data },
  coinone: { quote: 'KRW', url: (b) => `https://api.coinone.co.kr/public/v2/orderbook/KRW/${b}?size=15` },
  indodax: { quote: 'IDR', url: (b) => `https://indodax.com/api/depth/${lo(b)}idr` },
  binanceus: { quote: 'USDT', url: (b, q) => `https://api.binance.us/api/v3/depth?symbol=${b}${q}&limit=1000` },
  korbit: { quote: 'KRW', url: (b) => `https://api.korbit.co.kr/v1/orderbook?currency_pair=${lo(b)}_krw` },
  wazirx: { quote: 'USDT', url: (b, q) => `https://api.wazirx.com/sapi/v1/depth?symbol=${lo(b)}${lo(q)}&limit=200` },
  bitso: { quote: 'USD', url: (b) => `https://api.bitso.com/v3/order_book/?book=${lo(b)}_usd&aggregate=true`, at: (j) => j.payload },
  bitbank: { quote: 'JPY', url: (b) => `https://public.bitbank.cc/${lo(b)}_jpy/depth`, at: (j) => j.data },
  luno: { quote: 'ZAR', url: (b) => `https://api.luno.com/api/1/orderbook?pair=${b === 'BTC' ? 'XBT' : b}ZAR` },
  cexio: { quote: 'USD', url: (b) => `https://cex.io/api/order_book/${b}/USD/?depth=300` },
  backpack: { quote: 'USDC', url: (b) => `https://api.backpack.exchange/api/v1/depth?symbol=${b}_USDC` },
  hashkey: { quote: 'USDT', url: (b, q) => `https://api-glb.hashkey.com/quote/v1/depth?symbol=${b}${q}&limit=200`, bids: 'b', asks: 'a' },
  gemini: { quote: 'USD', url: (b) => `https://api.gemini.com/v1/book/${lo(b)}usd?limit_bids=300&limit_asks=300`,
    parse: (j) => ({ bids: (j.bids || []).map((x) => [x.price, x.amount]), asks: (j.asks || []).map((x) => [x.price, x.amount]) }) },
  bingx: { quote: 'USDT', url: (b, q) => `https://open-api.bingx.com/openApi/spot/v1/market/depth?symbol=${b}-${q}&limit=100&timestamp=${Date.now()}`, at: (j) => j.data },
};
const ALL_BOOK_HOSTS = [...new Set(Object.values(BOOKS).map((b) => new URL(b.url('BTC', 'USDT')).host))];

// A price level as [price, amount], whatever shape the exchange uses.
function level(x) {
  if (Array.isArray(x)) return [Number(x[0]), Number(x[1])];
  if (x && typeof x === 'object') return [Number(x.price ?? x.p ?? x.px), Number(x.quantity ?? x.size ?? x.amount ?? x.qty ?? x.volume ?? x.q ?? x.priceLevelQuantity ?? x.s)];
  return [NaN, NaN];
}
function parseBook(key, j) {
  const spec = BOOKS[key];
  if (spec.parse) return spec.parse(j);
  const o = spec.at ? spec.at(j) : j;
  if (!o) throw new Error('no order book in the answer');
  return { bids: o[spec.bids || 'bids'] || o.buy || o.bid || [], asks: o[spec.asks || 'asks'] || o.sell || o.ask || [] };
}
// Dollars within pct of the middle price, on each side, and the spread.
function measure(book, usdPerQuote, pct = 2) {
  const bids = book.bids.map(level).filter(([p, a]) => p > 0 && a > 0).sort((a, b) => b[0] - a[0]);
  const asks = book.asks.map(level).filter(([p, a]) => p > 0 && a > 0).sort((a, b) => a[0] - b[0]);
  if (!bids.length || !asks.length) throw new Error('empty order book');
  const mid = (bids[0][0] + asks[0][0]) / 2;
  const lowP = mid * (1 - pct / 100), highP = mid * (1 + pct / 100);
  let bid = 0, ask = 0;
  for (const [p, a] of bids) { if (p < lowP) break; bid += p * a; }
  for (const [p, a] of asks) { if (p > highP) break; ask += p * a; }
  // Did the answer reach the 2% line? (Some exchanges only send the nearest 15–30 levels.)
  const reaches = bids[bids.length - 1][0] <= lowP && asks[asks.length - 1][0] >= highP;
  return { mid: mid * usdPerQuote, depthUsd: (bid + ask) * usdPerQuote, bidUsd: bid * usdPerQuote, askUsd: ask * usdPerQuote, spreadPct: ((asks[0][0] - bids[0][0]) / mid) * 100, complete: reaches };
}

function createDepth({ fetchImpl, relay, cfg = {}, file, volume, exchanges, log = console.log }) {
  const coins = cfg.coins || ['BTC', 'ETH', 'SOL', 'XRP', 'DOGE'];
  const keep = Math.round(((cfg.keepHours ?? 24) * 60) / (cfg.sampleMinutes ?? 30));
  let data = {}; // exchange -> coin -> [{ t, depthUsd, reportedUsd, spreadPct, complete }]
  let errors = {}; // exchange -> coin -> message
  let lastRun = null, running = false;
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')).data || {}; } catch { data = {}; }
  const save = () => { try { fs.writeFileSync(file + '.tmp', JSON.stringify({ data })); fs.renameSync(file + '.tmp', file); } catch { /* next time */ } };

  async function getBook(key, b) {
    const spec = BOOKS[key], u = spec.url(b, spec.quote);
    let r;
    if (spec.relay) {
      if (!relay || !relay.url || !relay.key) throw new Error('needs the Frankfurt helper');
      r = await fetchImpl(relay.url.replace(/\/$/, '') + '/book?u=' + encodeURIComponent(u), { headers: { 'x-relay-key': relay.key, accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
    } else r = await fetchImpl(u, { headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0 (TrueCap market data)' }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error('answered ' + r.status);
    return parseBook(key, await r.json());
  }
  // USD per unit of the quote currency, and the exchange's reported 24h volume for the pair (in USD).
  function reported(key, b, q) {
    const v = volume && volume.get(), rates = (v && v.quoteRates) || {};
    const usdPer = ['USD', 'USDT', 'USDC'].includes(q) ? 1 : rates[q];
    let usd = null;
    for (const [pb, pq, last, bv] of (volume && volume.pairsOf(key)) || []) if (pb === b && pq === q) usd = last * bv * (usdPer || 0);
    return { usdPer, usd };
  }
  async function run() {
    if (running) return;
    running = true;
    const t = Date.now();
    try {
      for (const key of exchanges().filter((k) => BOOKS[k])) {
        for (const b of coins) {
          try {
            const q = BOOKS[key].quote, rp = reported(key, b, q);
            if (!rp.usdPer) throw new Error('no ' + q + ' rate yet');
            if (rp.usd == null) { (errors[key] = errors[key] || {})[b] = 'not listed'; continue; }
            const m = measure(await getBook(key, b), rp.usdPer);
            const list = ((data[key] = data[key] || {})[b] = data[key][b] || []);
            list.push({ t, depthUsd: Math.round(m.depthUsd), reportedUsd: Math.round(rp.usd), spreadPct: +m.spreadPct.toFixed(4), complete: m.complete });
            while (list.length > keep) list.shift();
            if (errors[key]) delete errors[key][b];
          } catch (e) { (errors[key] = errors[key] || {})[b] = e.message; }
          await new Promise((r) => setTimeout(r, 250));
        }
      }
      lastRun = new Date().toISOString(); save();
    } finally { running = false; }
  }

  // The report: for each exchange and coin, median depth and turnover over the kept readings, and how
  // that turnover compares with the typical exchange's (the median across exchanges) for the same coin.
  // trusted (optional): a set of exchange keys; "typical" is then worked out from those exchanges only (the ones
  // that pass the reserves check), so exchanges with padded order books can't drag it down (Jan 2, 2027).
  function report(trusted) {
    const med = (a) => { const b = a.filter((x) => x != null && isFinite(x)).sort((x, y) => x - y); return b.length ? b[Math.floor(b.length / 2)] : null; };
    const rows = {};
    const turnoverByCoin = {}, trustedByCoin = {};
    for (const [key, byCoin] of Object.entries(data)) {
      for (const [b, list] of Object.entries(byCoin)) {
        if (!list.length) continue;
        const depth = med(list.map((x) => x.depthUsd)), rep = med(list.map((x) => x.reportedUsd));
        const turnover = depth > 0 ? rep / depth : null;
        ((rows[key] = rows[key] || {})[b] = { readings: list.length, depthUsd: depth, reportedUsd: rep, turnover: turnover != null ? +turnover.toFixed(1) : null, spreadPct: med(list.map((x) => x.spreadPct)), complete: list.every((x) => x.complete) });
        if (turnover != null && list.every((x) => x.complete)) { (turnoverByCoin[b] = turnoverByCoin[b] || []).push(turnover); if (trusted && trusted.has(key)) (trustedByCoin[b] = trustedByCoin[b] || []).push(turnover); }
      }
    }
    // Typical = the median across trusted exchanges when at least 3 of them read the coin; otherwise across all.
    const typical = Object.fromEntries(Object.entries(turnoverByCoin).map(([b, a]) => [b, med(trusted && (trustedByCoin[b] || []).length >= 3 ? trustedByCoin[b] : a)]));
    const exchangesOut = Object.entries(rows).map(([key, byCoin]) => {
      const vsTypical = Object.entries(byCoin).filter(([b, r]) => r.turnover != null && r.complete && typical[b]).map(([b, r]) => r.turnover / typical[b]);
      const x = med(vsTypical);
      return { key, name: exchanges.names ? exchanges.names[key] : key, coins: byCoin, turnoverVsTypical: x != null ? +x.toFixed(2) : null,
        totalDepthUsd: Object.values(byCoin).reduce((s, r) => s + (r.depthUsd || 0), 0), errors: errors[key] || {} };
    }).sort((a, b) => (b.turnoverVsTypical ?? -1) - (a.turnoverVsTypical ?? -1));
    const failing = Object.entries(errors).filter(([k, e]) => Object.values(e).some((m) => m !== 'not listed') && !rows[k]).map(([k, e]) => ({ key: k, errors: e }));
    return { lastRun, readingsKept: keep, coins, typicalTurnover: typical, exchanges: exchangesOut, notReadable: failing,
      note: 'turnover = reported 24h volume ÷ dollars of orders within 2% of the price. turnoverVsTypical: 1 = like the typical exchange; 5 = reports 5 times more trading per dollar of orders than the typical exchange on the same coins.' };
  }
  return { run, report, BOOKS };
}

module.exports = createDepth;
module.exports.BOOKS = BOOKS;
module.exports.ALL_BOOK_HOSTS = ALL_BOOK_HOSTS;
module.exports.measure = measure;
module.exports.parseBook = parseBook;
