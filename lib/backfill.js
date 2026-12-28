// Fills gaps in TrueCap's price history from exchange candles, so % changes and
// sparklines work right away (and after the server has been down for a while).
//
//   hourly:   Kraken 30 days, Gate.io 41 days, Coinbase 12 days
//   5-minute: Kraken 60 hours, Gate.io 3 days, Coinbase 25 hours
//
// It only asks for coins with missing hours, never overwrites a price TrueCap
// recorded itself, and paces its requests (Kraken about 1 a second, the others 5 a second).

const HOUR = 36e5, FINE = 5 * 60e3;

const SOURCES = {
  kraken: {
    gapMs: 1100,
    async get(fetchImpl, key, minutes) {
      const j = await getJ(fetchImpl, `https://api.kraken.com/0/public/OHLC?pair=${encodeURIComponent(key)}&interval=${minutes}`);
      const rows = Object.entries(j.result || {}).find(([k]) => k !== 'last');
      return rows ? rows[1].map((r) => ({ t: r[0] * 1000, o: +r[1], h: +r[2], l: +r[3], c: +r[4] })) : [];
    },
  },
  coinbase: {
    gapMs: 200,
    async get(fetchImpl, product, minutes) {
      const j = await getJ(fetchImpl, `https://api.exchange.coinbase.com/products/${encodeURIComponent(product)}/candles?granularity=${minutes * 60}`);
      return (Array.isArray(j) ? j : []).map((r) => ({ t: r[0] * 1000, l: +r[1], h: +r[2], o: +r[3], c: +r[4] })).reverse();
    },
  },
  gate: {
    gapMs: 200,
    usd: true, // USDT prices: converted with the Tether price
    async get(fetchImpl, pair, minutes) {
      const limit = minutes === 60 ? 1000 : 864;
      const j = await getJ(fetchImpl, `https://api.gateio.ws/api/v4/spot/candlesticks?currency_pair=${encodeURIComponent(pair)}&interval=${minutes === 60 ? '1h' : '5m'}&limit=${limit}`);
      // [time, quote volume, close, high, low, open, base volume, closed]
      return (Array.isArray(j) ? j : []).map((r) => ({ t: r[0] * 1000, c: +r[2], h: +r[3], l: +r[4], o: +r[5] }));
    },
  },
};

async function getJ(fetchImpl, url) {
  const r = await fetchImpl(url, { headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0 (TrueCap price history)' } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ids: coin ids to check. marketsFor(id) -> { kraken: key, coinbase: product, gate: pair }.
// prefer(id) -> the exchange name whose live price the coin uses (tried first).
async function backfill({ ids, history, marketsFor, prefer = () => null, fetchImpl, usdt = 1, log = console.log }) {
  const queues = { kraken: [], coinbase: [], gate: [] };
  let checked = 0;
  for (const id of ids) {
    const needH = history.missingHours(id, 24 * 8) > 2;  // last 8 days of hours
    const needF = history.missingFine(id, 12 * 24) > 12; // last 24 hours of 5-minute slots
    if (!needH && !needF) continue;
    const m = marketsFor(id) || {};
    const order = [prefer(id), 'kraken', 'gate', 'coinbase'].filter((s, i, a) => s && SOURCES[s] && m[s] && a.indexOf(s) === i);
    if (!order.length) continue;
    queues[order[0]].push({ id, market: m[order[0]], needH, needF, fallbacks: order.slice(1).map((s) => [s, m[s]]) });
    checked++;
  }
  if (!checked) return { coins: 0 };
  log(`Price history: filling gaps for ${checked} coins from exchange candles…`);
  const done = { coins: 0, hours: 0, fine: 0, failed: 0 };

  async function run(name) {
    const src = SOURCES[name];
    while (queues[name].length) {
      const job = queues[name].shift();
      try {
        const k = src.usd ? usdt : 1;
        const fix = (list) => list.map((c) => ({ t: c.t, o: c.o * k, h: c.h * k, l: c.l * k, c: c.c * k }));
        if (job.needH) { done.hours += history.fillHourly(job.id, fix(await src.get(fetchImpl, job.market, 60))); await sleep(src.gapMs); }
        if (job.needF) { done.fine += history.fillFine(job.id, fix(await src.get(fetchImpl, job.market, 5))); await sleep(src.gapMs); }
        done.coins++;
      } catch (e) {
        // Try the coin's next exchange, if it has one.
        const next = job.fallbacks.shift();
        if (next) queues[next[0]].push({ ...job, market: next[1] }); else done.failed++;
        await sleep(src.gapMs);
      }
    }
  }
  // The three exchanges work at the same time; a coin passed on to another exchange is picked up there.
  let busy = true;
  while (busy) {
    await Promise.all(Object.keys(queues).map(run));
    busy = Object.values(queues).some((q) => q.length);
  }
  history.save();
  log(`Price history: filled ${done.hours} hours and ${done.fine} 5-minute prices for ${done.coins} coins${done.failed ? ` (${done.failed} could not be filled)` : ''}.`);
  return done;
}

module.exports = backfill;
