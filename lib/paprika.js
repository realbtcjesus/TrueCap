// CoinPaprika (free plan, no key): a second opinion on TrueCap's numbers.
// Its list of the top 2,000 coins every 10 minutes, and its market-wide totals every 30.
// About 5,800 of the free plan's 20,000 requests a month.
// Used for the listed tier (lib/listed.js), as the backup for the top 250's prices, supply and volume
// where TrueCap has no figure of its own (CoinGecko only after that), and in the self-check report.

function createPaprika({ fetchImpl, cfg = {}, log = console.log }) {
  const base = (cfg.base || 'https://api.coinpaprika.com/v1').replace(/\/$/, '');
  let tickers = null, global = null, error = null;
  const get = async (p) => {
    const r = await fetchImpl(base + p, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw new Error('CoinPaprika answered ' + r.status);
    return r.json();
  };
  async function run() {
    try {
      if (!tickers || Date.now() - tickers.at >= (cfg.everySeconds || 600) * 1000 - 5e3) {
        const list = await get('/tickers');
        tickers = { at: Date.now(), list: list.filter((t) => t.quotes && t.quotes.USD).map((t) => { const q = t.quotes.USD; return { id: t.id, symbol: String(t.symbol).toUpperCase(), name: t.name, rank: t.rank,
          price: q.price, cap: q.market_cap, volume: q.volume_24h, totalSupply: t.total_supply || null, maxSupply: t.max_supply || null,
          ch1h: q.percent_change_1h, ch24h: q.percent_change_24h, ch7d: q.percent_change_7d, ch30d: q.percent_change_30d, ch1y: q.percent_change_1y,
          ath: q.ath_price, athDate: q.ath_date, firstData: t.first_data_at }; }) };
      }
      if (!global || Date.now() - global.at >= (cfg.globalEverySeconds || 1800) * 1000 - 5e3) {
        const g = await get('/global');
        global = { at: Date.now(), cap: g.market_cap_usd, volume: g.volume_24h_usd, coins: g.cryptocurrencies_number };
      }
      error = null;
    } catch (e) { error = e.message; }
  }

  // Compare TrueCap's coins with CoinPaprika's (matched by ticker; the closest market cap wins).
  function compare(coins, totals) {
    if (!tickers) return { error: error || 'not loaded yet' };
    const bySym = {};
    for (const t of tickers.list) (bySym[t.symbol] = bySym[t.symbol] || []).push(t);
    const diffs = [], far = [], volRatios = [];
    let matched = 0;
    for (const c of coins) {
      if (c.isXbt || !(c.current_price > 0)) continue;
      const cands = bySym[String(c.origSymbol || c.symbol).toUpperCase()] || [];
      let t = null, best = Infinity;
      for (const k of cands) { const d = Math.abs(Math.log((k.cap || 1) / (c.market_cap || 1))); if (d < best) { best = d; t = k; } }
      if (!t || !(t.price > 0) || best > Math.log(3)) continue;
      matched++;
      const d = (c.current_price / t.price - 1) * 100;
      diffs.push(Math.abs(d));
      if (Math.abs(d) > 5) far.push({ id: c.id, truecap: +c.current_price.toPrecision(6), coinPaprika: +t.price.toPrecision(6), diffPct: +d.toFixed(1) });
      if (t.volume > 0 && c.total_volume > 0) volRatios.push(c.total_volume / t.volume);
    }
    const median = (a) => { if (!a.length) return null; const b = [...a].sort((x, y) => x - y); return b[Math.floor(b.length / 2)]; };
    return {
      at: new Date(tickers.at).toISOString(), error: error || undefined, coinsMatched: matched,
      typicalPriceDiffPct: median(diffs) != null ? +median(diffs).toFixed(3) : null,
      pricesOver5pct: far.sort((a, b) => Math.abs(b.diffPct) - Math.abs(a.diffPct)).slice(0, 25),
      typicalCoinVolumeVsCoinPaprika: median(volRatios) != null ? +median(volRatios).toFixed(2) : null,
      global: global && { at: new Date(global.at).toISOString(), totalMarketCap: global.cap, totalVolume: global.volume, coins: global.coins,
        truecapMarketCapVsCoinPaprika: totals && totals.totalMarketCap && global.cap ? +(totals.totalMarketCap / global.cap).toFixed(3) : null },
    };
  }
  let byIdAt = 0, byId = new Map();
  const item = (id) => { if (!tickers) return null; if (byIdAt !== tickers.at) { byId = new Map(tickers.list.map((t) => [t.id, t])); byIdAt = tickers.at; } return byId.get(id) || null; };
  return { run, compare, get, item, error: () => error, list: () => (tickers ? tickers.list : []), at: () => (tickers ? tickers.at : 0) };
}

module.exports = createPaprika;
