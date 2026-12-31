// XBT exchange adapters + price aggregation.
// Each adapter returns rows: { exchange, pair, base, quote, last, baseVolume, changePct, url }

const num = (v) => (v == null || v === '' ? NaN : Number(v));
const norm = (s) => String(s).toUpperCase().replace(/[^A-Z0-9]/g, '');

function splitPair(pair, symbols) {
  const p = String(pair);
  if (/[_\-/]/.test(p)) {
    const [b, q] = p.split(/[_\-/]/);
    return [b.toUpperCase(), q.toUpperCase()];
  }
  const up = p.toUpperCase();
  for (const s of symbols) {
    if (up.startsWith(s)) return [s, up.slice(s.length)];
  }
  return [up.slice(0, 3), up.slice(3)];
}

// CoinGecko / CMC "integration standard" tickers: array of
// { ticker_id, base_currency, target_currency, last_price, base_volume, ... }
// Also tolerates NonKYC's native field names (symbol/lastPrice/volume).
function parseCgTickers(json, m, symbols) {
  const list = Array.isArray(json) ? json : (json.tickers || json.data || Object.values(json));
  const wanted = new Set(m.pairs.map(norm));
  const out = [];
  for (const t of list) {
    if (!t || typeof t !== 'object') continue;
    const id = t.ticker_id || t.pair || t.symbol || t.market || t.pair || (t.base_currency && `${t.base_currency}_${t.target_currency}`);
    if (!id || !wanted.has(norm(id))) continue;
    let [base, quote] = t.base_currency ? [t.base_currency.toUpperCase(), String(t.target_currency).toUpperCase()] : t.baseToken ? [t.baseToken.toUpperCase(), String(t.quoteToken).toUpperCase()] : splitPair(id, symbols);
    if (symbols.includes(base)) base = symbols[0]; // show aliases (e.g. BTCB2) as XBT
    out.push({
      exchange: m.exchange, pair: `${base}/${quote}`, base, quote,
      last: num(t.last_price ?? t.lastPrice ?? t.last),
      baseVolume: num(t.base_volume ?? t.baseVolume ?? t.volume24h ?? t.volume),
      changePct: num(String(t.price_change_percent_24h ?? t.changePercent24h ?? t.changePercent ?? t.change_percent ?? t.change ?? '').replace('%', '')),
      bid: num(t.bid ?? t.bestBid), ask: num(t.ask ?? t.bestAsk),
      url: m.url,
    });
  }
  return out;
}

// Peatio / OpenDAX: { "xbtusdt": { at, ticker: { last, amount (base vol), volume (quote vol), price_change_percent } } }
function parsePeatio(json, m, symbols) {
  const out = [];
  for (const key of m.pairs) {
    const entry = json[key] || json[key.toLowerCase()];
    if (!entry) continue;
    const t = entry.ticker || entry;
    let [base, quote] = splitPair(key, symbols);
    if (symbols.includes(base)) base = symbols[0];
    const last = num(t.last);
    let baseVol = num(t.amount);
    if (!Number.isFinite(baseVol)) baseVol = num(t.vol);
    if (!Number.isFinite(baseVol) && last > 0) baseVol = num(t.volume) / last;
    out.push({
      exchange: m.exchange, pair: `${base}/${quote}`, base, quote, last,
      baseVolume: baseVol,
      changePct: num(String(t.price_change_percent || '').replace('%', '')),
      bid: num(t.buy), ask: num(t.sell), url: m.url,
    });
  }
  return out;
}

const ADAPTERS = { 'cg-tickers': parseCgTickers, peatio: parsePeatio };

// PyBLØCK Exchange (a swap desk). Its own site calls XBT "BTC" and the SHA-256
// chain "SPM", but its API uses xbt (XBT) and btc (SPM). Last price = the most
// recent swap (which includes its 1.5% fee); volume = XBT swapped in 24h.
async function fetchPyblock(m, fetchImpl) {
  const get = async (a) => {
    const r = await fetchImpl(`${m.endpoint}?a=${a}`, { headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0 (TrueCap price tracker)' } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  };
  const [recent, stats] = await Promise.all([get('recent'), get('stats')]);
  const last = (recent.swaps || [])[0];
  if (!last || !(last.price > 0)) return [];
  return [{
    exchange: m.exchange, pair: `XBT/${m.quote || 'SPM'}`, base: 'XBT', quote: m.quote || 'SPM',
    last: Number(last.price), baseVolume: Number(stats.xbt_sats_24h || 0) / 1e8,
    changePct: NaN, lastTradeAt: last.t ? last.t * 1000 : null, url: m.url,
  }];
}

const getJ = async (fetchImpl, url) => {
  const r = await fetchImpl(url, { headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0 (TrueCap price tracker)' } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
};
const DAY = 864e5;

// Kiloexchange (exchange.kilombino.com): a Lightning swap pool (x·y = k) between
// XBT and SPM. Its site calls XBT "BTC". Price = the pool's price after the last swap.
async function fetchKiloexchange(m, fetchImpl) {
  const [pool, tr] = await Promise.all([getJ(fetchImpl, `${m.endpoint}/pool`), getJ(fetchImpl, `${m.endpoint}/trades?limit=1`).catch(() => ({}))]);
  if (!(pool.price > 0)) return [];
  const last = (tr.trades || [])[0];
  return [{
    exchange: m.exchange, pair: 'XBT/SPM', base: 'XBT', quote: 'SPM', last: Number(pool.price),
    baseVolume: Number(((pool.stats || {}).volume_24h || {}).btc || 0) / 1e8,
    changePct: pool.price_24h_ago > 0 ? (pool.price / pool.price_24h_ago - 1) * 100 : NaN,
    lastTradeAt: last && last.ts ? Number(last.ts) : null, idle: pool.enabled === false, url: m.url,
  }];
}

// LazSwap (swap.lazarus-xbt.xyz): peer-to-peer atomic swaps. Its own "market price"
// comes from TrueCap, so it is NOT used. Instead: the XBT/SPM swaps its network has
// seen (status "seen"). Last = the latest swap; volume = XBT swapped in 24h.
async function fetchLazswap(m, fetchImpl) {
  const j = await getJ(fetchImpl, m.endpoint);
  const fills = ((((j.network || {}).pairs || {}).btc || {}).fills || [])
    .filter((f) => f.status === 'seen' && Number(f.xbt) > 0 && Number(f.quote) > 0)
    .sort((a, b) => a.at - b.at);
  if (!fills.length) return [];
  const last = fills[fills.length - 1], since = (Date.now() - DAY) / 1000;
  return [{
    exchange: m.exchange, pair: 'XBT/SPM', base: 'XBT', quote: 'SPM', last: Number(last.quote) / Number(last.xbt),
    baseVolume: fills.filter((f) => f.at >= since).reduce((s, f) => s + Number(f.xbt), 0) / 1e8,
    changePct: NaN, lastTradeAt: last.at * 1000, url: m.url,
  }];
}

// Paperclip Lightning bridge: converts between XBT and SPM Lightning payments.
// Its rate is NonKYC's XBT/BTC price, so it's shown but not counted (that would count NonKYC twice).
async function fetchPaperclip(m, fetchImpl) {
  const j = await getJ(fetchImpl, `${m.endpoint}?direction=toSHA256`);
  if (!(j.rate > 0)) return [];
  return [{
    exchange: m.exchange, pair: 'XBT/SPM', base: 'XBT', quote: 'SPM', last: Number(j.rate),
    baseVolume: NaN, changePct: NaN, reference: m.referenceNote || 'its rate follows NonKYC', idle: j.open === false, url: m.url,
  }];
}

// AlphaSwap (swap.alphapool.tech): an order-book exchange. It lists XBT as
// "BTC_KNOTS" and SPM as "BTC". Prices and amounts are whole units (decimals in the reply).
async function fetchAlphaswap(m, fetchImpl) {
  return Promise.all(m.pairs.map(async (p) => {
    const [mk, cd] = await Promise.all([
      getJ(fetchImpl, `${m.endpoint}/${p.market}`),
      getJ(fetchImpl, `${m.endpoint}/${p.market}/candles?period=3600&limit=25`),
    ]);
    const qd = Number(cd.quote_decimals ?? 8), bd = Number(cd.base_decimals ?? 8);
    const since = Date.now() - DAY;
    const real = (c) => (Number(c.trades) || 0) - (Number(c.operator_test_trades) || 0) > 0; // leave out the operator's test trades
    const recent = (cd.candles || []).filter((c) => c.time * 1000 >= since && real(c));
    const lastC = recent[recent.length - 1];
    return {
      exchange: m.exchange, pair: `XBT/${p.quote}`, base: 'XBT', quote: p.quote,
      last: mk.last_trade != null ? Number(mk.last_trade) / 10 ** qd : NaN,
      baseVolume: recent.reduce((s, c) => s + Number(c.volume) - Number(c.operator_test_volume || 0), 0) / 10 ** bd,
      changePct: NaN, lastTradeAt: lastC ? (lastC.time + 3600) * 1000 : null, idle: !recent.length || mk.trading === false, url: m.url,
    };
  }));
}

const CUSTOM = { pyblock: fetchPyblock, kiloexchange: fetchKiloexchange, lazswap: fetchLazswap, paperclip: fetchPaperclip, alphaswap: fetchAlphaswap };

// Markets with "everySeconds" are fetched at most that often (the last result is reused in between).
const lastFetch = new Map();
async function fetchMarket(m, fetchImpl, symbols) {
  const hit = m.everySeconds && lastFetch.get(m.exchange);
  if (hit && Date.now() - hit.at < m.everySeconds * 1000) return hit.rows;
  const rows = await fetchMarketNow(m, fetchImpl, symbols);
  if (m.everySeconds) lastFetch.set(m.exchange, { at: Date.now(), rows });
  return rows;
}

async function fetchMarketNow(m, fetchImpl, symbols) {
  if (CUSTOM[m.type]) return CUSTOM[m.type](m, fetchImpl);
  const res = await fetchImpl(m.endpoint, { headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0 (TrueCap price tracker)' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = await res.json();
  const parse = ADAPTERS[m.type];
  if (!parse) throw new Error('unknown adapter type ' + m.type);
  return parse(json, m, symbols);
}

function median(a) {
  const s = [...a].sort((x, y) => x - y);
  const i = Math.floor(s.length / 2);
  return s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2;
}

function weightedMedian(rows) {
  const total = rows.reduce((t, r) => t + (r.volumeUsd > 0 ? r.volumeUsd : 0), 0);
  if (!(total > 0)) return median(rows.map((r) => r.priceUsd));
  const s = [...rows].sort((x, y) => x.priceUsd - y.priceUsd);
  let acc = 0;
  for (const r of s) { acc += r.volumeUsd > 0 ? r.volumeUsd : 0; if (acc >= total / 2) return r.priceUsd; }
  return s[s.length - 1].priceUsd;
}

// quoteUsd: { USDT: 1.0002, BTC: 80000, ... }
function aggregate(rows, quoteUsd, outlierPct) {
  const priced = [];
  for (const r of rows) {
    // Shown in the table, never used for the price: paused exchanges, quotes copied
    // from another market, and markets with no trades in the last 24 hours.
    const idle = r.idle || (r.lastTradeAt && Date.now() - r.lastTradeAt > 864e5);
    const skip = r.pausedNote ? [r.pausedNote, 'Paused'] : r.reference ? [r.reference, 'Not counted'] : idle ? ['no trades in 24h', 'Not counted'] : null;
    if (skip) {
      const pu = r.last > 0 && quoteUsd[r.quote] ? r.last * quoteUsd[r.quote] : null;
      priced.push({ ...r, priceUsd: pu, volumeUsd: pu && r.baseVolume > 0 ? r.baseVolume * pu : 0, excluded: skip[0], skipLabel: skip[1] }); continue;
    }
    const q = quoteUsd[r.quote];
    if (!(r.last > 0)) { priced.push({ ...r, priceUsd: null, volumeUsd: 0, excluded: 'no trades yet', skipLabel: 'Not counted' }); continue; }
    if (!q) { priced.push({ ...r, priceUsd: null, volumeUsd: 0, excluded: 'no USD rate for quote' }); continue; }
    const priceUsd = r.last * q;
    priced.push({ ...r, priceUsd, volumeUsd: (r.baseVolume > 0 ? r.baseVolume : 0) * priceUsd });
  }
  const valid = priced.filter((r) => r.priceUsd != null && !r.skipLabel);
  if (!valid.length) return { price: null, volume: 0, markets: priced };
  // The middle price is weighted by volume, so markets that barely trade can't outvote the ones where
  // most XBT changes hands (a plain median let three tiny markets exclude NonKYC on Dec 31, 2026).
  // With no volume anywhere, a plain median.
  const med = weightedMedian(valid);
  for (const r of valid) {
    if (Math.abs(r.priceUsd / med - 1) * 100 > outlierPct) r.excluded = `>${outlierPct}% from the volume-weighted middle price`;
  }
  const used = valid.filter((r) => !r.excluded);
  const vol = used.reduce((s, r) => s + r.volumeUsd, 0);
  const price = vol > 0
    ? used.reduce((s, r) => s + r.priceUsd * r.volumeUsd, 0) / vol
    : median(used.map((r) => r.priceUsd));
  const chg = used.filter((r) => Number.isFinite(r.changePct));
  const chgVol = chg.reduce((s, r) => s + r.volumeUsd, 0);
  const change24h = chg.length ? (chgVol > 0 ? chg.reduce((s, r) => s + r.changePct * r.volumeUsd, 0) / chgVol : median(chg.map((r) => r.changePct))) : null;
  priced.sort((a, b) => b.volumeUsd - a.volumeUsd);
  for (const r of priced) r.share = vol > 0 && !r.excluded && r.priceUsd != null ? r.volumeUsd / vol : 0;
  return { price, volume: vol, change24hFromExchanges: change24h, markets: priced };
}

module.exports = { fetchMarket, aggregate, parseCgTickers, parsePeatio, splitPair };
