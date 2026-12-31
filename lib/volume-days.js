// A daily record of each coin's trading, for the listing rules (e.g. "at least $100K a day, averaged
// over 7 days, on at least 2 exchanges"). Every hour it takes each coin's 24h volume on every exchange
// TrueCap reads, and on DEX pools, and keeps the day's average in DATA_DIR/volume-days/<date>.json.
// Coins beyond the top 250 are recorded by their CoinPaprika id ("paprika:<id>"). Kept for keepDays.

const fs = require('fs');
const path = require('path');

function createVolumeDays({ dir, volume, dexVolume, keepDays = 120, minExchangeUsd = 1000 }) {
  fs.mkdirSync(dir, { recursive: true });
  const dayOf = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);
  const fileOf = (d) => path.join(dir, d + '.json');
  let today = { date: dayOf(), samples: 0, coins: {} };
  try { const f = JSON.parse(fs.readFileSync(fileOf(today.date), 'utf8')); if (f.date === today.date) today = f; } catch { /* new day */ }

  function sample() {
    const v = volume && volume.get();
    if (!v || !v.coinExchanges) return;
    const d = dayOf();
    if (d !== today.date) today = { date: d, samples: 0, coins: {} };
    const n = today.samples;
    const avg = (old, x) => ((old || 0) * n + x) / (n + 1); // running average over the day's samples
    const dx = dexVolume && dexVolume();
    const ids = new Set([...Object.keys(v.coinExchanges), ...Object.keys((dx && dx.coins) || {})]);
    for (const id of ids) {
      const ex = v.coinExchanges[id] || {}, c = today.coins[id] || (today.coins[id] = { ex: {}, dex: 0, pools: 0 });
      for (const k of new Set([...Object.keys(ex), ...Object.keys(c.ex)])) {
        const x = avg(c.ex[k], ex[k] || 0);
        if (x >= minExchangeUsd || ex[k] >= minExchangeUsd) c.ex[k] = Math.round(x); else delete c.ex[k];
      }
      c.dex = Math.round(avg(c.dex, (dx && dx.coins[id]) || 0));
      c.pools = Math.max(c.pools || 0, ((dx && dx.pools[id]) || []).length);
    }
    today.samples = n + 1; today.at = new Date().toISOString();
    try { fs.writeFileSync(fileOf(d) + '.tmp', JSON.stringify(today)); fs.renameSync(fileOf(d) + '.tmp', fileOf(d)); } catch { /* next hour */ }
    // drop old days
    try { for (const f of fs.readdirSync(dir)) if (/^\d{4}-\d{2}-\d{2}\.json$/.test(f) && Date.now() - Date.parse(f.slice(0, 10)) > keepDays * 864e5) fs.unlinkSync(path.join(dir, f)); } catch { /* fine */ }
  }
  // The last `days` days (newest first), each { date, samples, coins }.
  function last(days = 7) {
    const out = [];
    for (let i = 0; i < days; i++) {
      const d = dayOf(Date.now() - i * 864e5);
      if (d === today.date) { out.push(today); continue; }
      try { out.push(JSON.parse(fs.readFileSync(fileOf(d), 'utf8'))); } catch { /* not recorded */ }
    }
    return out;
  }
  const daysRecorded = () => { try { return fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).length; } catch { return 0; } };
  return { sample, last, daysRecorded };
}

module.exports = createVolumeDays;
