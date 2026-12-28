// TrueCap's own price history for every coin.
//
//   fine    5-minute closes for the last 8 days      -> <dir>/fine.json
//   hourly  hourly open/high/low/close, one file per month (UTC)  -> <dir>/2026-12.json
//
// Every refresh and every live trade price is recorded. Gaps (for example while the
// server restarts) are filled from exchange candles by lib/backfill.js, which never
// overwrites a price TrueCap recorded itself. The current files are saved every
// 10 minutes and when the server stops. Month files older than `keepMonths` are deleted.

const fs = require('fs');
const path = require('path');

const FINE = 5 * 60e3, HOUR = 36e5, DAY = 864e5;
const FINE_KEEP = 8 * DAY;

const r8 = (v) => (v == null ? v : Number(v.toPrecision(8))); // 8 significant digits is plenty
const monthKey = (t) => new Date(t).toISOString().slice(0, 7);
const monthStart = (key) => Date.parse(key + '-01T00:00:00Z');
const hoursIn = (key) => { const s = monthStart(key); const d = new Date(s); d.setUTCMonth(d.getUTCMonth() + 1); return Math.round((d - s) / HOUR); };

function createHistory(dir, { keepMonths = 14, log = console.log } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  let fine = {};          // id -> { b0: first 5-min bucket number, v: [close | null, ...] }
  const months = {};      // 'YYYY-MM' -> { id -> [o,h,l,c, o,h,l,c, ...] (null when unknown) }
  const dirty = new Set();

  const readJson = (f, dflt) => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { return dflt; } };
  const writeJson = (f, data) => {
    const p = path.join(dir, f), tmp = p + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data));
    fs.renameSync(tmp, p);
  };
  function month(key, create) {
    if (!months[key]) {
      const loaded = readJson(key + '.json', null);
      if (!loaded && !create) return null;
      months[key] = loaded || {};
    }
    return months[key];
  }
  fine = readJson('fine.json', {});
  const now0 = Date.now();
  month(monthKey(now0), true);
  month(monthKey(now0 - 8 * DAY), false); // last week can reach into last month

  // ---------- writing ----------
  function setFine(id, t, price, onlyIfEmpty) {
    const b = Math.floor(t / FINE);
    let f = fine[id];
    if (!f) f = fine[id] = { b0: b, v: [] };
    if (b < f.b0) { // older than what we have: grow at the front (backfill)
      if (f.b0 - b > FINE_KEEP / FINE) return;
      f.v = new Array(f.b0 - b).fill(null).concat(f.v); f.b0 = b;
    }
    const i = b - f.b0;
    while (f.v.length <= i) f.v.push(null);
    if (onlyIfEmpty && f.v[i] != null) return;
    f.v[i] = r8(price);
  }
  function setHour(id, t, o, h, l, c, onlyIfEmpty) {
    o = r8(o); h = r8(h); l = r8(l); c = r8(c);
    const key = monthKey(t), m = month(key, true);
    let a = m[id];
    if (!a) a = m[id] = new Array(hoursIn(key) * 4).fill(null);
    const i = Math.floor((t - monthStart(key)) / HOUR) * 4;
    if (a[i + 3] != null) {
      if (onlyIfEmpty) return;
      a[i + 1] = Math.max(a[i + 1], h); a[i + 2] = Math.min(a[i + 2], l); a[i + 3] = c;
    } else { a[i] = o; a[i + 1] = h; a[i + 2] = l; a[i + 3] = c; }
    dirty.add(key);
  }

  // A price TrueCap is showing right now.
  function record(id, price, t = Date.now()) {
    if (!id || !(price > 0) || !isFinite(price)) return;
    setFine(id, t, price, false);
    setHour(id, t, price, price, price, price, false);
    dirty.add('fine');
  }
  // Candles from an exchange: [{t, o, h, l, c}], t = candle start. Only fills gaps.
  function fillHourly(id, candles) {
    let n = 0;
    for (const k of candles) if (k.c > 0 && k.t % HOUR === 0 && k.t + HOUR <= Date.now() + HOUR) { setHour(id, k.t, k.o, k.h, k.l, k.c, true); n++; }
    return n;
  }
  function fillFine(id, candles) { // 5-minute candles; the close is what's kept
    let n = 0;
    const from = Date.now() - FINE_KEEP;
    for (const k of candles) if (k.c > 0 && k.t >= from) { setFine(id, k.t, k.c, true); n++; }
    if (n) dirty.add('fine');
    return n;
  }

  // ---------- reading ----------
  function hourAt(id, t) { // [o,h,l,c] of the hour containing t, or null
    const key = monthKey(t), m = month(key, false);
    const a = m && m[id];
    if (!a) return null;
    const i = Math.floor((t - monthStart(key)) / HOUR) * 4;
    return a[i + 3] != null ? a.slice(i, i + 4) : null;
  }
  function fineAt(id, t) {
    const f = fine[id];
    if (!f) return null;
    const i = Math.floor(t / FINE) - f.b0;
    return i >= 0 && i < f.v.length ? f.v[i] : null;
  }
  // The price at time t: the 5-minute close (looking back up to 30 minutes for a gap),
  // or else the close of that hour (looking back up to 3 hours).
  function priceAt(id, t) {
    for (let k = 0; k <= 6; k++) { const v = fineAt(id, t - k * FINE); if (v != null) return v; }
    for (let k = 0; k <= 3; k++) { const h = hourAt(id, t - k * HOUR); if (h) return h[3]; }
    return null;
  }
  // % change from `ms` ago to `price` now, or null if TrueCap has no price from then.
  function change(id, price, ms, now = Date.now()) {
    const p0 = priceAt(id, now - ms);
    return p0 > 0 && price > 0 ? (price / p0 - 1) * 100 : null;
  }
  // Hourly closes for the last `hours` hours (gaps filled with the previous close),
  // or null if more than 10% of the hours are missing.
  function sparkline(id, hours = 168, now = Date.now()) {
    const start = Math.floor(now / HOUR) * HOUR - (hours - 1) * HOUR;
    const out = []; let have = 0, prev = null;
    for (let i = 0; i < hours; i++) {
      const h = hourAt(id, start + i * HOUR);
      if (h) { prev = h[3]; have++; }
      out.push(prev);
    }
    if (have < hours * 0.9) return null;
    const first = out.find((v) => v != null);
    return out.map((v) => (v == null ? first : v));
  }
  // Highest and lowest price over the last `ms` (from the hourly candles).
  function range(id, ms, now = Date.now()) {
    let hi = -Infinity, lo = Infinity, have = 0;
    for (let t = Math.floor((now - ms) / HOUR) * HOUR; t <= now; t += HOUR) {
      const h = hourAt(id, t);
      if (h) { hi = Math.max(hi, h[1]); lo = Math.min(lo, h[2]); have++; }
    }
    return have >= ms / HOUR * 0.9 ? { high: hi, low: lo } : null;
  }
  // How many of the last `hours` hours / `n5` 5-minute slots have no price (for backfill).
  function missingHours(id, hours, now = Date.now()) {
    let miss = 0;
    const end = Math.floor(now / HOUR) * HOUR;
    for (let t = end - hours * HOUR; t < end; t += HOUR) if (!hourAt(id, t)) miss++;
    return miss;
  }
  function missingFine(id, n5, now = Date.now()) {
    let miss = 0;
    const end = Math.floor(now / FINE) * FINE;
    for (let t = end - n5 * FINE; t < end; t += FINE) if (fineAt(id, t) == null) miss++;
    return miss;
  }
  // Hourly candles between two times (for charts): [{t, o, h, l, c}]
  function candles(id, from, to = Date.now()) {
    const out = [];
    for (let t = Math.floor(from / HOUR) * HOUR; t <= to; t += HOUR) {
      const h = hourAt(id, t);
      if (h) out.push({ t, o: h[0], h: h[1], l: h[2], c: h[3] });
    }
    return out;
  }

  // ---------- saving ----------
  function trimFine() {
    const minB = Math.floor((Date.now() - FINE_KEEP) / FINE);
    for (const [id, f] of Object.entries(fine)) {
      if (f.b0 < minB) { f.v = f.v.slice(minB - f.b0); f.b0 = minB; }
      if (!f.v.some((v) => v != null)) delete fine[id];
    }
  }
  function save() {
    try {
      if (dirty.has('fine')) { trimFine(); writeJson('fine.json', fine); }
      for (const key of dirty) if (key !== 'fine') writeJson(key + '.json', months[key]);
      dirty.clear();
      // Forget months we no longer need in memory, and delete files past keepMonths.
      const keepMem = new Set([monthKey(Date.now()), monthKey(Date.now() - 8 * DAY)]);
      for (const key of Object.keys(months)) if (!keepMem.has(key)) delete months[key];
      const oldest = new Date(); oldest.setUTCMonth(oldest.getUTCMonth() - keepMonths);
      for (const f of fs.readdirSync(dir)) {
        const m = /^(\d{4}-\d{2})\.json$/.exec(f);
        if (m && monthStart(m[1]) < oldest.getTime()) fs.unlinkSync(path.join(dir, f));
      }
    } catch (e) { log('Price history: could not save: ' + e.message); }
  }
  setInterval(save, 10 * 60e3).unref();
  // server.js calls save() when the server stops.

  const coinCount = () => Object.keys(months[monthKey(Date.now())] || {}).length;
  return { record, fillHourly, fillFine, priceAt, change, sparkline, range, missingHours, missingFine, candles, save, coinCount };
}

module.exports = createHistory;
module.exports.HOUR = HOUR;
module.exports.FINE = FINE;
