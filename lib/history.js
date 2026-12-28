// TrueCap's own price history for every coin.
//
//   fine     5-minute closes, last 8 days                   <dir>/fine.json
//   1h       hourly open/high/low/close/volume, kept forever (or `keepHourlyYears` years, if set to a number)
//                                                           <dir>/1h/<coin>/<year>.bin
//   4h       4-hour candles for periods without hourly data (older history from
//            exchanges, and hourly history older than keepHourlyYears, if that is set to a number)
//                                                           <dir>/4h/<coin>/<year>.bin
//   1d       daily candles for periods without hourly data, kept forever
//                                                           <dir>/1d/<coin>/<year>.bin
//   1m       1-minute candles for coins TrueCap prices itself (XBT), last 3 days
//                                                           <dir>/1m/<coin>/<YYYY-MM-DD>.bin
//
// The .bin files are fixed-size tables of 32-bit numbers: one row of 5 (o,h,l,c,v)
// per hour / 4 hours / day / minute, empty rows marked NaN, so one row can be
// changed without rewriting the rest. About 175 KB per coin per year of hourly
// candles. 4-hour and daily charts are built from the hourly candles where those
// exist, and from the 4h / 1d tables before that. Weekly charts are built from daily.
//
// Prices TrueCap shows are recorded as they happen; exchange candles (with volume)
// are written in by lib/charts.js and lib/backfill.js. Changes are saved every
// 10 minutes and when the server stops (server.js calls save()).

const fs = require('fs');
const path = require('path');

const MIN = 60e3, FINE = 5 * MIN, HOUR = 36e5, H4 = 4 * HOUR, DAY = 864e5;
const FINE_KEEP = 8 * DAY, MINUTE_KEEP_DAYS = 3;
const F = 5; // numbers per row: open, high, low, close, volume
const STEP = { '1h': HOUR, '4h': H4, '1d': DAY };

const yearOf = (t) => new Date(t).getUTCFullYear();
const yearStart = (y) => Date.UTC(y, 0, 1);
const dayKey = (t) => new Date(t).toISOString().slice(0, 10);
const r7 = (v) => Number(v.toPrecision(7)); // what a 32-bit number holds
const r8 = (v) => (v == null || !isFinite(v) ? v : Number(v.toPrecision(8)));
const safeId = (id) => String(id).replace(/[^a-z0-9._-]/gi, '_');

function createHistory(dir, { keepHourlyYears = 'forever', log = console.log } = {}) {
  // A number of years (1 or more) condenses older hourly candles; anything else keeps them forever.
  const keepYears = Number(keepHourlyYears) >= 1 ? Math.floor(Number(keepHourlyYears)) : null;
  fs.mkdirSync(dir, { recursive: true });

  // ---------- binary tables ----------
  // key -> { file, arr: Float32Array, rows, t0, step, dirty: [lo, hi] | null, used }
  const tables = new Map();
  const missing = new Map(); // key -> when we last found no file (so we don't keep asking the disk)
  const CACHE_BYTES = 120 * 1024 * 1024;
  let cachedBytes = 0;

  function tableFile(kind, id, part) { return path.join(dir, kind, safeId(id), part + '.bin'); }
  function rowsFor(kind) { return kind === '1m' ? 1440 : Math.ceil((366 * DAY) / STEP[kind]); }
  function table(kind, id, t, create) {
    const part = kind === '1m' ? dayKey(t) : String(yearOf(t));
    const key = `${kind}/${id}/${part}`;
    let tb = tables.get(key);
    if (!tb) {
      if (!create && Date.now() - (missing.get(key) || 0) < 10 * 60e3) return null;
      const file = tableFile(kind, id, part), rows = rowsFor(kind);
      let arr = null;
      try {
        const buf = fs.readFileSync(file);
        arr = new Float32Array(rows * F);
        arr.set(new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + (Math.min(buf.length, rows * F * 4) & ~3))));
      } catch {
        if (!create) { missing.set(key, Date.now()); return null; }
        arr = new Float32Array(rows * F).fill(NaN);
      }
      missing.delete(key);
      const t0 = kind === '1m' ? Date.parse(part + 'T00:00:00Z') : yearStart(+part);
      tb = { key, file, arr, rows, t0, step: kind === '1m' ? MIN : STEP[kind], dirty: null, used: 0 };
      tables.set(key, tb); cachedBytes += arr.byteLength;
      evict();
    }
    tb.used = Date.now();
    return tb;
  }
  function evict() {
    if (cachedBytes <= CACHE_BYTES) return;
    const thisYear = String(yearOf(Date.now()));
    const old = [...tables.values()].filter((tb) => !tb.dirty && !(tb.key.startsWith('1h/') && tb.key.endsWith('/' + thisYear))).sort((a, b) => a.used - b.used);
    for (const tb of old) { if (cachedBytes <= CACHE_BYTES * 0.8) break; tables.delete(tb.key); cachedBytes -= tb.arr.byteLength; }
  }
  function rowIndex(tb, t) { const i = Math.floor((t - tb.t0) / tb.step); return i >= 0 && i < tb.rows ? i : -1; }
  function readRow(kind, id, t) {
    const tb = table(kind, id, t, false);
    if (!tb) return null;
    const i = rowIndex(tb, t);
    if (i < 0) return null;
    const a = tb.arr, j = i * F;
    return isNaN(a[j + 3]) ? null : { t: tb.t0 + i * tb.step, o: r7(a[j]), h: r7(a[j + 1]), l: r7(a[j + 2]), c: r7(a[j + 3]), v: isNaN(a[j + 4]) ? null : r7(a[j + 4]) };
  }
  // mode: 'merge' (a price TrueCap shows: extend the row), 'fill' (only an empty row),
  //       'replace' (an exchange's finished candle)
  function writeRow(kind, id, t, k, mode) {
    const tb = table(kind, id, t, true);
    const i = rowIndex(tb, t);
    if (i < 0) return false;
    const a = tb.arr, j = i * F, empty = isNaN(a[j + 3]);
    if (mode === 'fill' && !empty) return false;
    if (mode === 'merge' && !empty) {
      a[j + 1] = Math.max(a[j + 1], k.h); a[j + 2] = Math.min(a[j + 2], k.l); a[j + 3] = k.c;
      if (k.v != null && isFinite(k.v)) a[j + 4] = k.v;
    } else {
      a[j] = k.o; a[j + 1] = k.h; a[j + 2] = k.l; a[j + 3] = k.c;
      a[j + 4] = k.v != null && isFinite(k.v) ? k.v : (mode === 'merge' || empty ? NaN : a[j + 4]);
    }
    tb.dirty = tb.dirty ? [Math.min(tb.dirty[0], i), Math.max(tb.dirty[1], i)] : [i, i];
    return true;
  }
  function flushTables() {
    for (const tb of tables.values()) {
      if (!tb.dirty) continue;
      fs.mkdirSync(path.dirname(tb.file), { recursive: true });
      const [lo, hi] = tb.dirty;
      const bytes = Buffer.from(tb.arr.buffer, tb.arr.byteOffset, tb.arr.byteLength);
      if (!fs.existsSync(tb.file)) fs.writeFileSync(tb.file, bytes);
      else {
        const fd = fs.openSync(tb.file, 'r+');
        try { fs.writeSync(fd, bytes, lo * F * 4, (hi - lo + 1) * F * 4, lo * F * 4); } finally { fs.closeSync(fd); }
      }
      tb.dirty = null;
    }
  }

  // ---------- 5-minute closes (for 1h / 24h changes) ----------
  let fine = {};
  try { fine = JSON.parse(fs.readFileSync(path.join(dir, 'fine.json'), 'utf8')); } catch { fine = {}; }
  let fineDirty = false;
  function setFine(id, t, price, onlyIfEmpty) {
    const b = Math.floor(t / FINE);
    let f = fine[id];
    if (!f) f = fine[id] = { b0: b, v: [] };
    if (b < f.b0) {
      if (f.b0 - b > FINE_KEEP / FINE) return;
      f.v = new Array(f.b0 - b).fill(null).concat(f.v); f.b0 = b;
    }
    const i = b - f.b0;
    while (f.v.length <= i) f.v.push(null);
    if (onlyIfEmpty && f.v[i] != null) return;
    f.v[i] = r8(price); fineDirty = true;
  }
  function fineAt(id, t) {
    const f = fine[id];
    if (!f) return null;
    const i = Math.floor(t / FINE) - f.b0;
    return i >= 0 && i < f.v.length ? f.v[i] : null;
  }

  // ---------- one-time move of the older monthly JSON files ----------
  for (const f of fs.readdirSync(dir)) {
    const m = /^(\d{4}-\d{2})\.json$/.exec(f);
    if (!m) continue;
    try {
      const data = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      const t0 = Date.parse(m[1] + '-01T00:00:00Z');
      for (const [id, a] of Object.entries(data)) {
        for (let i = 0; i * 4 < a.length; i++) if (a[i * 4 + 3] != null) writeRow('1h', id, t0 + i * HOUR, { o: a[i * 4], h: a[i * 4 + 1], l: a[i * 4 + 2], c: a[i * 4 + 3] }, 'fill');
      }
      flushTables();
      fs.unlinkSync(path.join(dir, f));
      log(`Price history: moved ${f} to the new format.`);
    } catch (e) { log(`Price history: could not move ${f}: ${e.message}`); }
  }

  // ---------- writing ----------
  const minuteIds = new Set();
  function trackMinutes(id) { minuteIds.add(id); }

  // A price TrueCap is showing right now.
  function record(id, price, t = Date.now()) {
    if (!id || !(price > 0) || !isFinite(price)) return;
    const k = { o: price, h: price, l: price, c: price };
    setFine(id, t, price, false);
    writeRow('1h', id, Math.floor(t / HOUR) * HOUR, k, 'merge');
    if (minuteIds.has(id)) writeRow('1m', id, Math.floor(t / MIN) * MIN, k, 'merge');
  }
  // Candles from an exchange: [{t, o, h, l, c, v?}], t = candle start.
  // replace: finished candles overwrite what's there (the newest, unfinished one only fills).
  function putCandles(id, interval, candles, { replace = false } = {}) {
    const step = STEP[interval];
    if (!step) return 0;
    let n = 0;
    const now = Date.now();
    for (const k of candles) {
      if (!(k.c > 0) || k.t % step !== 0 || k.t > now) continue;
      const done = k.t + step <= now;
      if (writeRow(interval, id, k.t, k, replace && done ? 'replace' : 'fill')) n++;
    }
    return n;
  }
  const fillHourly = (id, candles) => putCandles(id, '1h', candles);
  function fillFine(id, candles) {
    let n = 0;
    const from = Date.now() - FINE_KEEP;
    for (const k of candles) if (k.c > 0 && k.t >= from) { setFine(id, k.t, k.c, true); n++; }
    return n;
  }

  // ---------- reading ----------
  const hourAt = (id, t) => readRow('1h', id, t);
  // The price at time t: the 5-minute close (looking back up to 30 minutes over a gap),
  // or else the close of that hour (looking back up to 3 hours).
  function priceAt(id, t) {
    for (let k = 0; k <= 6; k++) { const v = fineAt(id, t - k * FINE); if (v != null) return v; }
    for (let k = 0; k <= 3; k++) { const h = hourAt(id, t - k * HOUR); if (h) return h.c; }
    return null;
  }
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
      if (h) { prev = h.c; have++; }
      out.push(prev);
    }
    if (have < hours * 0.9) return null;
    const first = out.find((v) => v != null);
    return out.map((v) => r8(v == null ? first : v));
  }
  function range(id, ms, now = Date.now()) {
    let hi = -Infinity, lo = Infinity, have = 0;
    for (let t = Math.floor((now - ms) / HOUR) * HOUR; t <= now; t += HOUR) {
      const h = hourAt(id, t);
      if (h) { hi = Math.max(hi, h.h); lo = Math.min(lo, h.l); have++; }
    }
    return have >= (ms / HOUR) * 0.9 ? { high: hi, low: lo } : null;
  }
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
  // Years that have a table for this coin and kind (oldest first).
  function years(kind, id) {
    const ys = new Set();
    try { for (const f of fs.readdirSync(path.join(dir, kind, safeId(id)))) { const y = parseInt(f, 10); if (y > 1990) ys.add(y); } } catch { /* no folder yet */ }
    const pre = `${kind}/${id}/`;
    for (const k of tables.keys()) if (k.startsWith(pre)) { const y = parseInt(k.slice(pre.length), 10); if (y > 1990) ys.add(y); }
    return [...ys].sort((a, b) => a - b);
  }
  function rows(kind, id, from, to) { // only looks at years that have a table
    const out = [], step = STEP[kind];
    for (const y of years(kind, id)) {
      if (yearStart(y + 1) <= from || yearStart(y) > to) continue;
      const tb = table(kind, id, yearStart(y), false);
      if (!tb) continue;
      const a = tb.arr;
      const i0 = Math.max(0, Math.floor((from - tb.t0) / step)), i1 = Math.min(tb.rows - 1, Math.floor((to - tb.t0) / step));
      for (let i = i0; i <= i1; i++) {
        const j = i * F;
        if (!isNaN(a[j + 3])) out.push({ t: tb.t0 + i * step, o: a[j], h: a[j + 1], l: a[j + 2], c: a[j + 3], v: isNaN(a[j + 4]) ? null : a[j + 4] });
      }
    }
    return out;
  }
  function group(list, bucket) { // combine smaller candles into bigger ones; bucket(t) = start
    const out = [];
    for (const k of list) {
      const t = bucket(k.t), last = out[out.length - 1];
      if (last && last.t === t) {
        last.h = Math.max(last.h, k.h); last.l = Math.min(last.l, k.l); last.c = k.c;
        last.v = last.v == null && k.v == null ? null : (last.v || 0) + (k.v || 0); last.n++;
      } else out.push({ t, o: k.o, h: k.h, l: k.l, c: k.c, v: k.v, n: 1 });
    }
    return out;
  }
  // Candles for a chart: interval '1h' | '4h' | '1d', from..to (ms).
  // 4h and 1d use the hourly candles where a whole period is covered, and the 4h / 1d
  // tables where it isn't (or where they're more complete).
  const tidy = (k) => ({ t: k.t, o: r7(k.o), h: r7(k.h), l: r7(k.l), c: r7(k.c), v: k.v == null ? null : r7(k.v) });
  function series(id, interval, from, to = Date.now()) {
    if (interval === '1h') return rows('1h', id, from, to).map(tidy);
    const step = STEP[interval], perBucket = step / HOUR;
    const firstHourYear = years('1h', id)[0];
    const hourFrom = Math.max(from, firstHourYear ? yearStart(firstHourYear) : to + 1);
    const fromHours = hourFrom <= to ? group(rows('1h', id, hourFrom, to), (t) => Math.floor(t / step) * step) : [];
    const byT = new Map(fromHours.map((k) => [k.t, k]));
    const deep = rows(interval, id, from, to);
    const nowBucket = Math.floor(Date.now() / step) * step;
    for (const k of deep) {
      const h = byT.get(k.t);
      if (!h || (h.n < perBucket && k.t !== nowBucket)) byT.set(k.t, k); // the 4h/1d table is complete for that period
    }
    return [...byT.values()].sort((a, b) => a.t - b.t).map(tidy);
  }
  function minuteCandles(id, from, to = Date.now()) {
    const out = [];
    for (let t = Math.floor(from / MIN) * MIN; t <= to; t += MIN) { const k = readRow('1m', id, t); if (k) out.push(k); }
    return out;
  }
  // Oldest time with any stored candle for this coin (any kind), or null.
  function earliest(id) {
    let best = null;
    for (const kind of ['1d', '4h', '1h']) {
      const y = years(kind, id)[0];
      if (y == null) continue;
      const step = STEP[kind];
      for (let t = yearStart(y); t < yearStart(y + 1); t += step) { if (readRow(kind, id, t)) { best = best == null ? t : Math.min(best, t); break; } }
    }
    return best;
  }

  // ---------- saving and tidying ----------
  let usage = null;
  function diskUsage() {
    if (usage && Date.now() - usage.at < 36e5) return usage;
    let bytes = 0, files = 0;
    const walk = (p) => { for (const e of fs.readdirSync(p, { withFileTypes: true })) { const q = path.join(p, e.name); if (e.isDirectory()) walk(q); else { bytes += fs.statSync(q).size; files++; } } };
    try { walk(dir); } catch { /* nothing yet */ }
    usage = { at: Date.now(), megabytes: +(bytes / 1048576).toFixed(1), files };
    return usage;
  }
  // If keepHourlyYears is a number: hourly years older than that become 4h and daily candles
  // (only where those are empty). Kept forever by default.
  function condenseOldHours() {
    if (!keepYears) return;
    const cutoffYear = yearOf(Date.now()) - keepYears;
    let base;
    try { base = fs.readdirSync(path.join(dir, '1h')); } catch { return; }
    for (const coin of base) {
      for (const y of years('1h', coin).filter((yy) => yy < cutoffYear)) {
        const list = rows('1h', coin, yearStart(y), yearStart(y + 1) - 1);
        for (const k of group(list, (t) => Math.floor(t / H4) * H4)) writeRow('4h', coin, k.t, k, 'fill');
        for (const k of group(list, (t) => Math.floor(t / DAY) * DAY)) writeRow('1d', coin, k.t, k, 'fill');
        flushTables();
        tables.delete(`1h/${coin}/${y}`);
        fs.unlinkSync(tableFile('1h', coin, String(y)));
        log(`Price history: condensed ${coin} ${y} hourly candles to 4h and daily.`);
      }
    }
  }
  function tidyMinutes() {
    const keep = new Set(Array.from({ length: MINUTE_KEEP_DAYS + 1 }, (_, i) => dayKey(Date.now() - i * DAY)));
    for (const id of minuteIds) {
      try {
        for (const f of fs.readdirSync(path.join(dir, '1m', safeId(id)))) {
          const d = f.replace('.bin', '');
          if (!keep.has(d)) { fs.unlinkSync(path.join(dir, '1m', safeId(id), f)); tables.delete(`1m/${id}/${d}`); }
        }
      } catch { /* none yet */ }
    }
  }
  function trimFine() {
    const minB = Math.floor((Date.now() - FINE_KEEP) / FINE);
    for (const [id, f] of Object.entries(fine)) {
      if (f.b0 < minB) { f.v = f.v.slice(minB - f.b0); f.b0 = minB; }
      if (!f.v.some((v) => v != null)) delete fine[id];
    }
  }
  function save() {
    try {
      flushTables();
      if (fineDirty) {
        trimFine();
        const p = path.join(dir, 'fine.json');
        fs.writeFileSync(p + '.tmp', JSON.stringify(fine)); fs.renameSync(p + '.tmp', p);
        fineDirty = false;
      }
      tidyMinutes();
      condenseOldHours();
      evict();
    } catch (e) { log('Price history: could not save: ' + e.message); }
  }
  setInterval(save, 10 * 60e3).unref();

  const coinCount = () => { try { return fs.readdirSync(path.join(dir, '1h')).length; } catch { return 0; } };
  return {
    record, putCandles, fillHourly, fillFine, trackMinutes,
    priceAt, change, sparkline, range, missingHours, missingFine,
    series, minuteCandles, earliest, years, save, coinCount, diskUsage,
    candles: (id, from, to) => series(id, '1h', from, to),
  };
}

module.exports = createHistory;
Object.assign(module.exports, { MIN, HOUR, H4, DAY });
