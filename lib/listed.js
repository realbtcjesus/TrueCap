// The listed tier: CoinPaprika's top 2,000 coins beyond the ones TrueCap lists in full
// (those worth at least minMarketCapUsd, $1M by default).
//
// Each refresh, CoinPaprika's list (lib/paprika.js) is matched against TrueCap's full-tier coins
// (same ticker, market cap within 3x, or the same name), and every coin left over becomes a
// listed coin with:
//   - price: TrueCap's own, a volume-weighted average of its pairs on the exchanges TrueCap reads
//     for volume (lib/volume.js, every 2 minutes), when they trade it for at least minVolumeUsd;
//     otherwise CoinPaprika's (every 10 minutes)
//   - market cap: price x supply (supply = CoinPaprika's market cap / its price)
//   - volume, total and max supply: CoinPaprika's
//   - 1h / 24h / 7d change and the 7-day sparkline: from a small price record TrueCap keeps for
//     these coins (every 5 minutes for 3 hours, hourly for 8 days); CoinPaprika's change until
//     the record covers the period
// Coin pages fetch CoinPaprika's description and links once, and its last year of daily prices
// once, and keep them on disk. Those on-demand requests are capped (callsPerDay) so the free
// plan's 20,000 requests a month can't run out.

const fs = require('fs');
const path = require('path');
const { fetchCandles, group, STEP } = require('./exchange-candles');

const H = 36e5, M5 = 5 * 6e4;

function createListed({ paprika, fetchImpl, dataDir, live, usdt = () => 1, cfg = {}, log = console.log }) {
  const dir = path.join(dataDir, 'listed');
  const recFile = path.join(dataDir, 'listed-prices.json');
  const minVol = cfg.minVolumeUsd || 5000;
  let entries = new Map(); // id -> listed coin
  let byPid = new Map();   // CoinPaprika id -> TrueCap id (both tiers), for redirects and watchlists
  let pidOf = new Map();   // TrueCap id -> CoinPaprika id (both tiers)
  let rec = {};            // id -> [[t, price], ...]
  try { rec = JSON.parse(fs.readFileSync(recFile, 'utf8')); } catch { rec = {}; }
  let recDirty = false;

  // ---------- the price record ----------
  function record(id, price, t = Date.now()) {
    if (!(price > 0)) return;
    const a = rec[id] || (rec[id] = []);
    const last = a[a.length - 1];
    if (last && t - last[0] < M5) { last[1] = price; return; } // same 5-minute slot: keep the newest price
    a.push([t, price]);
    // Older than 3 hours: keep one point per hour. Older than 8 days: drop.
    const cut = t - 3 * H;
    const out = [];
    for (const p of a) {
      if (p[0] < t - 8 * 24 * H) continue;
      if (p[0] < cut && out.length && Math.floor(out[out.length - 1][0] / H) === Math.floor(p[0] / H)) { out[out.length - 1] = p; continue; }
      out.push(p);
    }
    rec[id] = out; recDirty = true;
  }
  function priceAgo(id, ms, slack) {
    const a = rec[id]; if (!a || !a.length) return null;
    const want = Date.now() - ms;
    let best = null;
    for (const p of a) if (Math.abs(p[0] - want) <= slack && (!best || Math.abs(p[0] - want) < Math.abs(best[0] - want))) best = p;
    return best ? best[1] : null;
  }
  const change = (id, price, ms, slack) => { const old = priceAgo(id, ms, slack); return old ? (price / old - 1) * 100 : null; };
  function spark(id, points = 168) {
    const a = rec[id]; if (!a || a.length < 2 || a[a.length - 1][0] - a[0][0] < 6 * H) return null;
    // hourly closes over the last 7 days
    const out = [], end = Date.now(), start = end - 7 * 24 * H;
    let j = 0, lastP = null;
    for (let t = Math.ceil(start / H) * H; t <= end; t += H) {
      while (j < a.length && a[j][0] <= t) { lastP = a[j][1]; j++; }
      if (lastP != null) out.push(lastP);
    }
    out.push(a[a.length - 1][1]); // and the latest price
    return out.length > points ? out.slice(-points) : out;
  }
  function saveRecord() {
    if (!recDirty) return;
    try { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(recFile + '.tmp', JSON.stringify(rec)); fs.renameSync(recFile + '.tmp', recFile); recDirty = false; }
    catch (e) { log('Listed coins: could not save the price record: ' + e.message); }
  }
  setInterval(saveRecord, 15 * 60e3).unref();

  // ---------- building the list ----------
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  // Wrapped, staked and bridged versions of other coins (stETH, WBTC, WETH, sUSDS…). CoinGecko leaves
  // these out of its rankings so the same money isn't counted twice; TrueCap does the same.
  const WRAPPED_NAME = /\b(wrapped|staked|restaked|bridged|binance-peg|pegged|liquidity provider)\b/i;
  const WRAPPED_STABLE = /^(S|ST|W|SYRUP)(USD|DAI|GHO|FRAX)/i;
  let skippedWrapped = [];
  function isWrapped(t, underlying, fullBySym) {
    if (cfg.skipWrapped === false) return false;
    if (WRAPPED_NAME.test(t.name) || WRAPPED_STABLE.test(t.symbol) || /\.[A-Z]$/i.test(t.symbol)) return true;
    // a second token with a full-tier coin's ticker at the same price (e.g. "Zcash Token", a bridged ZEC)
    if ((fullBySym[t.symbol] || []).some((c) => c.current_price > 0 && Math.abs(c.current_price / t.price - 1) < 0.03)) return true;
    // e.g. mETH, tBTC, JitoSOL: the ticker contains a big coin's ticker, at about its price
    const sym = t.symbol.toUpperCase().replace(/[^A-Z0-9]/g, '');
    return underlying.some((u) => sym !== u.sym && sym.includes(u.sym) && Math.abs(t.price / u.price - 1) < 0.25);
  }
  // full: TrueCap's full-tier coins; own: lib/volume.js result .extra (CoinPaprika id -> { price, volume, markets })
  function build(full, own = {}) {
    const list = paprika.list();
    if (!list.length) return [...entries.values()];
    const fullBySym = {}, fullByName = {}, fullIds = new Set(full.map((c) => c.id));
    for (const c of full) {
      if (c.isXbt) continue;
      (fullBySym[String(c.origSymbol || c.symbol).toUpperCase()] = fullBySym[String(c.origSymbol || c.symbol).toUpperCase()] || []).push(c);
      fullByName[norm(c.name)] = c;
    }
    const used = new Set(), next = new Map(), pidMap = new Map();
    const maxRank = cfg.maxRank || 2000;
    const underlying = full.filter((c) => !c.isXbt && c.current_price > 2 && c.market_cap > 1e9)
      .map((c) => ({ sym: String(c.origSymbol || c.symbol).toUpperCase(), price: c.current_price })).filter((u) => u.sym.length >= 3);
    skippedWrapped = [];
    for (const t of list) {
      if (!(t.price > 0) || !(t.cap > 0) || !(t.rank > 0) || t.rank > maxRank) continue;
      // Already on TrueCap in full? Same ticker at the same price (within 3%), or the same ticker
      // with a market cap within 3x, or exactly the same name.
      let match = null, best = Infinity;
      for (const c of fullBySym[t.symbol] || []) {
        if (used.has(c.id)) continue;
        const dp = c.current_price > 0 ? Math.abs(c.current_price / t.price - 1) : Infinity;
        const d = dp < 0.03 ? dp - 10 : Math.abs(Math.log((c.market_cap || 1) / t.cap)); // a price match beats a market-cap match
        if (d < best) { best = d; match = c; }
      }
      if (match && best >= 0 && best > Math.log(3)) match = null;
      if (!match) { const n = fullByName[norm(t.name)]; match = n && !used.has(n.id) ? n : null; }
      if (match) { used.add(match.id); pidMap.set(t.id, match.id); continue; }
      if (isWrapped(t, underlying, fullBySym)) { skippedWrapped.push(t.name); continue; }
      // Too small: under minMarketCapUsd (a coin already listed stays until it's 20% below, so it doesn't flicker on and off).
      const floor = cfg.minMarketCapUsd || 0, wasListed = entries.has(fullIds.has(t.id) ? 'p-' + t.id : t.id);
      if (t.cap < (wasListed ? floor * 0.8 : floor)) continue;
      const id = fullIds.has(t.id) ? 'p-' + t.id : t.id;
      pidMap.set(t.id, id);
      const supply = t.cap / t.price;
      const o = own[t.id];
      const ownOk = o && o.volume >= minVol && o.price > 0 && Math.abs(o.price / t.price - 1) < 0.25;
      const price = ownOk ? o.price : t.price;
      record(id, price);
      const ch = (ms, slack, fallback) => { const v = change(id, price, ms, slack); return v != null ? v : fallback; };
      next.set(id, {
        id, pid: t.id, tier: 'listed', symbol: t.symbol.toLowerCase(), name: t.name,
        image: '/logo/' + id, imageSrc: `https://static.coinpaprika.com/coin/${t.id}/logo.png`,
        current_price: price, priceSource: ownOk ? 'TrueCap' : 'CoinPaprika', market_cap: price * supply, capSource: 'CoinPaprika',
        total_volume: t.volume, volumeSource: 'CoinPaprika',
        circulating_supply: supply, total_supply: t.totalSupply, max_supply: t.maxSupply,
        fully_diluted_valuation: t.maxSupply ? price * t.maxSupply : t.totalSupply ? price * t.totalSupply : null,
        price_change_percentage_1h_in_currency: ch(H, 15 * 6e4, t.ch1h),
        price_change_percentage_24h_in_currency: ch(24 * H, 90 * 6e4, t.ch24h),
        price_change_percentage_7d_in_currency: ch(7 * 24 * H, 3 * H, t.ch7d),
        ath: t.ath, athDate: t.athDate, ch30d: t.ch30d, ch1y: t.ch1y, firstData: t.firstData,
        markets: ownOk ? o.markets : (o && o.markets) || [],
      });
    }
    entries = next; byPid = pidMap;
    pidOf = new Map([...pidMap].map(([pid, id]) => [id, pid]));
    return [...entries.values()];
  }

  // ---------- on-demand CoinPaprika requests (capped per day) ----------
  let day = '', calls = 0, hourKey = 0, hourCalls = 0;
  async function paprikaGet(p) {
    const today = new Date().toISOString().slice(0, 10);
    if (today !== day) { day = today; calls = 0; }
    if (calls >= (cfg.callsPerDay || 350)) throw new Error('daily limit reached');
    // CoinPaprika blocks an address for an hour after 60 requests in an hour, and the list and totals
    // already use about 8 an hour, so these extra requests stay under callsPerHour (default 25).
    const hour = Math.floor(Date.now() / 36e5);
    if (hour !== hourKey) { hourKey = hour; hourCalls = 0; }
    if (hourCalls >= (cfg.callsPerHour || 25)) throw new Error('hourly limit reached');
    hourCalls++; calls++;
    return paprika.get(p);
  }
  const fileFor = (pid) => path.join(dir, pid.replace(/[^a-z0-9._-]/gi, '_') + '.json');
  const readFile = (pid) => { try { return JSON.parse(fs.readFileSync(fileFor(pid), 'utf8')); } catch { return {}; } };
  const writeFile = (pid, d) => { try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(fileFor(pid), JSON.stringify(d)); } catch { /* next time */ } };
  const pending = new Map();
  function once(key, fn) { if (!pending.has(key)) pending.set(key, fn().finally(() => pending.delete(key))); return pending.get(key); }

  // Description, links and categories (refreshed every 14 days).
  async function info(c) {
    const f = readFile(c.pid);
    if (f.info && Date.now() - f.infoAt < 14 * 864e5 && (!c.needContracts || f.info.contracts)) return f.info;
    try {
      const d = await once('info:' + c.pid, () => paprikaGet('/coins/' + encodeURIComponent(c.pid)));
      const L = d.links || {}, ext = d.links_extended || [];
      const first = (a) => (Array.isArray(a) && a.length ? a[0] : null);
      const inf = {
        description: d.description || '', homepage: first(L.website), explorers: (L.explorer || []).slice(0, 3),
        categories: (d.tags || []).map((t) => t.name).slice(0, 6), genesis: d.started_at || null, type: d.type || null,
        links: ext.filter((l) => ['twitter', 'reddit', 'source_code', 'telegram', 'discord'].includes(l.type)).slice(0, 5).map((l) => ({ type: l.type, url: l.url })),
        contracts: (d.contracts || []).map((k) => ({ platform: k.platform, contract: k.contract })),
      };
      writeFile(c.pid, { ...readFile(c.pid), info: inf, infoAt: Date.now() });
      return inf;
    } catch (e) { return f.info || null; }
  }
  // CoinPaprika's last year of daily prices (refreshed every 14 days); TrueCap's record adds the recent days.
  async function daily(c) {
    const f = readFile(c.pid);
    let days = f.daily || [];
    if (!f.dailyAt || Date.now() - f.dailyAt > 14 * 864e5) {
      try {
        const start = new Date(Date.now() - 364 * 864e5).toISOString().slice(0, 10);
        const d = await once('daily:' + c.pid, () => paprikaGet(`/tickers/${encodeURIComponent(c.pid)}/historical?start=${start}&interval=1d`));
        days = (Array.isArray(d) ? d : []).map((k) => [Date.parse(k.timestamp), k.price, k.volume_24h]).filter((k) => k[1] > 0);
        writeFile(c.pid, { ...readFile(c.pid), daily: days, dailyAt: Date.now() });
      } catch { /* keep what we have */ }
    }
    return days;
  }

  // ---------- coin page ----------
  async function detail(id) {
    const c = entries.get(id);
    if (!c) return null;
    const inf = await info(c);
    const a = rec[id] || [], dayAgo = Date.now() - 24 * H;
    const last24 = a.filter((p) => p[0] >= dayAgo).map((p) => p[1]);
    return {
      id, name: c.name, tier: 'listed', pid: c.pid,
      description: inf ? inf.description : '', homepage: inf ? inf.homepage : null, explorers: inf ? inf.explorers : [], categories: inf ? inf.categories : [],
      genesis: inf ? inf.genesis : null, links: inf ? inf.links : [],
      ath: c.ath, athDate: c.athDate, athChange: c.ath ? (c.current_price / c.ath - 1) * 100 : null, atl: null, atlDate: null, atlChange: null,
      high24: last24.length > 6 ? Math.max(...last24) : null, low24: last24.length > 6 ? Math.min(...last24) : null,
      change30d: c.ch30d, change1y: c.ch1y, statsSource: 'CoinPaprika',
      tickers: c.markets, marketsSource: 'TrueCap', priceSource: c.priceSource,
      infoUnavailable: !inf,
    };
  }

  // ---------- charts ----------
  const chartCache = new Map();
  const WIN = { '1m': 1440, '5m': 1440, '15m': 1344, '30m': 1440, '1h': 1000, '4h': 1000, '1d': 1000, '1w': 0 };
  // The exchange whose candles to show: Binance (through the Frankfurt helper), Coinbase, Gate.io, then Kraken, if its price matches.
  async function chartExchange(c) {
    if (!live || !live.marketsForSymbol) return null;
    if (c.chartEx !== undefined && Date.now() - c.chartExAt < 6 * H) return c.chartEx;
    const m = live.marketsForSymbol(c.symbol);
    let found = null;
    for (const ex of [cfg.binance ? 'binance' : null, 'coinbase', 'gate', 'kraken'].filter(Boolean)) {
      if (!m[ex]) continue;
      try {
        const k = await fetchCandles(fetchImpl, ex, m[ex], '1h', 3, { usdt: usdt() });
        const last = k[k.length - 1];
        if (last && Math.abs(last.c / c.current_price - 1) < 0.25) { found = { exchange: ex, market: m[ex] }; break; }
      } catch { /* try the next one */ }
    }
    c.chartEx = found; c.chartExAt = Date.now();
    return found;
  }
  const LABEL = { binance: 'Binance', coinbase: 'Coinbase', gate: 'Gate.io', kraken: 'Kraken' };
  async function candles(id, interval) {
    const c = entries.get(id);
    if (!c) return null;
    const key = id + ':' + interval, hit = chartCache.get(key);
    const ttl = ['1m', '5m', '15m', '30m'].includes(interval) ? 60e3 : 10 * 60e3;
    if (hit && Date.now() - hit.at < ttl) return hit.data;
    let data;
    const ce = await chartExchange(c);
    if (ce) {
      const list = await fetchCandles(fetchImpl, ce.exchange, ce.market, interval, WIN[interval] || 300, { usdt: usdt(), gapMs: 60 });
      data = { candles: list, source: { exchange: LABEL[ce.exchange] || ce.exchange, pair: ce.exchange === 'binance' ? ce.market.replace(/USDT$/, '/USDT') : ce.market.replace('_', '/').replace('-', '/'), volumeUnit: c.symbol.toUpperCase() }, available: ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w'] };
    } else {
      // No exchange TrueCap reads candles from: CoinPaprika's daily prices, and TrueCap's own hourly record.
      const available = ['1h', '4h', '1d', '1w'];
      if (!available.includes(interval)) interval = '1d';
      let pts;
      if (interval === '1h' || interval === '4h') pts = (rec[id] || []).map(([t, p]) => ({ t, p }));
      else {
        const d = await daily(c);
        pts = d.map(([t, p, v]) => ({ t, p, v }));
        const lastDay = pts.length ? pts[pts.length - 1].t : 0;
        for (const [t, p] of rec[id] || []) if (t > lastDay + 864e5) pts.push({ t, p });
      }
      const step = interval === '1w' ? 864e5 : STEP[interval];
      const buckets = new Map();
      for (const q of pts) {
        const t = Math.floor(q.t / step) * step, b = buckets.get(t);
        if (!b) buckets.set(t, { t, o: q.p, h: q.p, l: q.p, c: q.p, v: q.v });
        else { b.h = Math.max(b.h, q.p); b.l = Math.min(b.l, q.p); b.c = q.p; if (q.v != null) b.v = q.v; }
      }
      let list = [...buckets.values()].sort((a, b) => a.t - b.t);
      // Single prices: open each bar at the previous close, so the chart reads as a line of moves.
      for (let i = 1; i < list.length; i++) { const k = list[i]; k.o = list[i - 1].c; k.h = Math.max(k.h, k.o); k.l = Math.min(k.l, k.o); }
      if (interval === '1w') list = group(list, '1w');
      data = { candles: list, interval, source: { exchange: interval === '1h' || interval === '4h' ? 'TrueCap' : 'CoinPaprika', pair: 'USD price', volumeUnit: 'USD' }, available,
        note: interval === '1h' || interval === '4h' ? 'From prices TrueCap has recorded for this coin (up to 8 days).' : 'Daily prices from CoinPaprika (the last year), with TrueCap\'s own since.' };
    }
    chartCache.set(key, { at: Date.now(), data });
    if (chartCache.size > 400) chartCache.delete(chartCache.keys().next().value);
    return data;
  }

  return {
    build, detail, candles, spark, save: saveRecord,
    get: (id) => entries.get(id), all: () => [...entries.values()], size: () => entries.size,
    idForPaprika: (pid) => byPid.get(pid), callsToday: () => calls, skipped: () => skippedWrapped,
    // For the full-tier coins' pages: CoinPaprika's id, description/links, and daily prices.
    paprikaIdFor: (id) => pidOf.get(id) || null,
    // CoinPaprika's list entry for a coin (from the last build's matching), for the top 250's backup figures
    paprikaFor: (id) => { const pid = pidOf.get(id); return pid ? paprika.item(pid) : null; },
    cachedInfo: (pid) => (pid ? readFile(pid).info || null : null), // what's on disk, no request
    infoFor: (pid, opts = {}) => (pid ? info({ pid, ...opts }) : Promise.resolve(null)),
    dailyFor: (pid) => (pid ? daily({ pid }) : Promise.resolve([])),
  };
}

module.exports = createListed;
