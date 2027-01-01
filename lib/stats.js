// Private, cookie-free visit counting.
//
// The website sends a small "hit" for each page view. A visitor is counted once
// per day using a one-way hash of (a secret that changes every day + their IP
// address + their browser). The daily secret is never saved, so visitors can't
// be followed from one day to the next, and no IP address is stored.
// Totals are kept in DATA_DIR/stats.json for about 400 days.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const BOT = /bot|crawl|spider|slurp|preview|monitor|uptime|curl|wget|python|node-fetch|axios|headless|lighthouse|render/i;
const day = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);

module.exports = function createStats(file) {
  let data = { days: {} };
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* new file */ }
  let today = { date: day(), salt: crypto.randomBytes(16).toString('hex'), seen: new Set() };
  const live = new Map(); // visitor hash -> last seen (memory only)
  let dirty = false;

  function bucket(d) {
    return (data.days[d] = data.days[d] || { views: 0, visitors: 0, pages: {}, refs: {}, devices: {} });
  }
  function bump(obj, key, n = 1) { obj[key] = (obj[key] || 0) + n; }
  function trimMap(obj, max) { // keep the busiest keys only
    const keys = Object.keys(obj);
    if (keys.length <= max) return;
    keys.sort((a, b) => obj[b] - obj[a]).slice(max).forEach((k) => delete obj[k]);
  }

  function hit({ ip, ua, page, ref, ownHost, mobile }) {
    if (!ua || BOT.test(ua)) return false;
    const d = day();
    if (today.date !== d) today = { date: d, salt: crypto.randomBytes(16).toString('hex'), seen: new Set() };
    const id = crypto.createHash('sha256').update(today.salt + '|' + ip + '|' + ua).digest('hex').slice(0, 16);
    const b = bucket(d);
    b.views++;
    if (!today.seen.has(id)) { today.seen.add(id); b.visitors++; bump(b.devices, mobile ? 'Phone' : 'Computer'); }
    bump(b.pages, String(page || 'home').slice(0, 80));
    // different visitors per page (for "most viewed"): one count per visitor per page per day
    const pk = String(page || 'home').slice(0, 80), seenKey = id + '|' + pk;
    if (!today.seenPages) today.seenPages = new Set();
    if (!today.seenPages.has(seenKey)) { today.seenPages.add(seenKey); b.pageVisitors = b.pageVisitors || {}; bump(b.pageVisitors, pk); trimMap(b.pageVisitors, 300); }
    let src = 'Direct';
    if (ref) {
      try {
        const h = new URL(ref).hostname.replace(/^www\./, '');
        if (h && h !== ownHost && h !== 'www.' + ownHost) src = h;
        else src = null; // moving around inside the site
      } catch { src = String(ref).slice(0, 60); }
    }
    if (src) bump(b.refs, src);
    trimMap(b.pages, 200); trimMap(b.refs, 200);
    live.set(id, Date.now());
    dirty = true;
    return true;
  }

  // Different visitors per page over the last `days` days (today included).
  function pageVisitors(days = 2) {
    const out = {};
    for (let i = 0; i < days; i++) { const b = data.days[day(Date.now() - i * 864e5)]; if (b && b.pageVisitors) for (const k in b.pageVisitors) bump(out, k, b.pageVisitors[k]); }
    return out;
  }
  function summary(days = 30) {
    const out = { days: [], totals: { views: 0, visitors: 0 }, pages: {}, refs: {}, devices: {} };
    for (let i = days - 1; i >= 0; i--) {
      const d = day(Date.now() - i * 864e5), b = data.days[d];
      out.days.push({ date: d, views: b ? b.views : 0, visitors: b ? b.visitors : 0 });
      if (!b) continue;
      out.totals.views += b.views; out.totals.visitors += b.visitors;
      for (const k in b.pages) bump(out.pages, k, b.pages[k]);
      for (const k in b.refs) bump(out.refs, k, b.refs[k]);
      for (const k in b.devices) bump(out.devices, k, b.devices[k]);
    }
    const top = (o, n) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, n);
    const now = Date.now();
    for (const [k, t] of live) if (now - t > 30 * 60e3) live.delete(k);
    return {
      range: days, totals: out.totals, daily: out.days,
      pages: top(out.pages, 25), refs: top(out.refs, 25), devices: top(out.devices, 5),
      today: data.days[day()] ? { views: data.days[day()].views, visitors: data.days[day()].visitors } : { views: 0, visitors: 0 },
      activeNow: [...live.values()].filter((t) => now - t < 5 * 60e3).length,
      since: Object.keys(data.days).sort()[0] || null,
    };
  }

  function save() {
    if (!dirty) return;
    const cutoff = day(Date.now() - 400 * 864e5);
    for (const d of Object.keys(data.days)) if (d < cutoff) delete data.days[d];
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(data));
      dirty = false;
    } catch (e) { console.log('Could not save visit stats: ' + e.message); }
  }
  setInterval(save, 60e3).unref();
  // server.js saves this when the server stops (together with the price history).

  return { hit, summary, save, pageVisitors };
};
