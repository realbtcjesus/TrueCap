'use strict';
// Corrections sent in by visitors ("Suggest a correction" on coin pages).
//
// Each one is kept in DATA_DIR/corrections.json (newest first, up to `max`) for the site owner to read
// on the private stats page, where it can be marked done or dismissed. Nothing a visitor sends changes
// the site by itself.
//
// Abuse limits: a few per visitor per hour (by IP address, which is kept in memory only and never
// saved), a daily total, length limits, and a hidden field that only bots fill in.
const fs = require('fs');
const crypto = require('crypto');

const TOPICS = ['Price', 'Market cap or supply', 'Volume or markets', 'Description or links', 'Decentralization score', 'Listing', 'Other'];

module.exports = function createCorrections({ file, cfg = {} }) {
  const max = cfg.keep || 2000, perHour = cfg.perIpPerHour || 5, perDay = cfg.perDay || 300;
  let items = [];
  try { items = JSON.parse(fs.readFileSync(file, 'utf8')); if (!Array.isArray(items)) items = []; } catch { /* none yet */ }
  const save = () => { try { fs.writeFileSync(file + '.tmp', JSON.stringify(items)); fs.renameSync(file + '.tmp', file); } catch (e) { console.error('Corrections: could not save:', e.message); } };
  const recent = new Map(); // ip -> [times] (memory only)
  const clean = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, n);

  // Returns { ok: true } or { ok: false, status, error }.
  function add(body, ip) {
    if (body && body.website) return { ok: true }; // hidden field: only bots fill it in (pretend it worked)
    const now = Date.now();
    const mine = (recent.get(ip) || []).filter((t) => now - t < 36e5);
    if (mine.length >= perHour) return { ok: false, status: 429, error: 'Too many corrections from here in the last hour. Please try again later.' };
    if (items.filter((x) => now - x.at < 864e5).length >= perDay) return { ok: false, status: 429, error: 'We have received a lot of corrections today. Please try again tomorrow.' };
    const text = clean(body && body.text, 2000);
    if (text.length < 10) return { ok: false, status: 400, error: 'Please describe the correction (at least a few words).' };
    const topic = TOPICS.includes(body && body.topic) ? body.topic : 'Other';
    const item = {
      id: crypto.randomBytes(6).toString('hex'), at: now, status: 'new',
      coin: clean(body && body.coin, 120), coinName: clean(body && body.coinName, 120), topic, text,
      source: clean(body && body.source, 500), contact: clean(body && body.contact, 200),
    };
    items.unshift(item);
    if (items.length > max) items.length = max;
    mine.push(now); recent.set(ip, mine);
    if (recent.size > 5000) for (const [k, v] of recent) if (!v.some((t) => now - t < 36e5)) recent.delete(k);
    save();
    console.log(`Correction received for ${item.coin || 'the site'} (${topic}).`);
    return { ok: true };
  }
  function setStatus(id, status) {
    const it = items.find((x) => x.id === id);
    if (!it || !['new', 'done', 'dismissed'].includes(status)) return false;
    it.status = status; it.updatedAt = Date.now(); save(); return true;
  }
  const list = () => items;
  const counts = () => ({ new: items.filter((x) => x.status === 'new').length, total: items.length });
  return { add, setStatus, list, counts, TOPICS };
};
module.exports.TOPICS = TOPICS;
