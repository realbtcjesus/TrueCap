'use strict';
// TrueCap accounts: sign in with a one-time code sent by email (no passwords).
//
// What an account keeps: the email address, the portfolio, price alerts, settings, and (only if the person
// chooses) watched addresses. Kept in DATA_DIR/accounts.json on the server's disk.
//
// How sign-in works:
//   1. POST /api/auth/request { email }: a 6-digit code is emailed (through Resend), valid for 10 minutes.
//   2. POST /api/auth/verify { email, code }: if it matches, a session cookie (tc_session) is set for
//      180 days. Five wrong tries and the code stops working.
// Codes and session tokens are stored only as keyed hashes, so a copy of the file can't be used to sign in.
// Limits: a few codes per address and per visitor per hour, to stop anyone flooding an inbox.
const fs = require('fs');
const crypto = require('crypto');

const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]{1,64}@[a-z0-9.-]{1,253}\.[a-z]{2,24}$/i;
const CODE_MIN = 10, SESSION_DAYS = 180, MAX_TRIES = 5, MAX_DATA = 200 * 1024;

module.exports = function createAccounts({ file, resendKey = '', from = 'TrueCap <login@truecap.net>', siteName = 'TrueCap', siteUrl = '', mock = false, fetchImpl = globalThis.fetch, log = console.log }) {
  let db = { secret: null, users: {}, sessions: {} };
  try { db = { ...db, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch { /* first run */ }
  if (!db.secret) db.secret = crypto.randomBytes(32).toString('hex');
  let saveTimer = null;
  const save = () => { clearTimeout(saveTimer); saveTimer = setTimeout(() => { try { fs.writeFileSync(file + '.tmp', JSON.stringify(db)); fs.renameSync(file + '.tmp', file); } catch (e) { log('Accounts: could not save: ' + e.message); } }, 300); };
  save();
  const hash = (s) => crypto.createHmac('sha256', db.secret).update(String(s)).digest('hex');
  const norm = (e) => String(e || '').trim().toLowerCase();
  const codes = new Map(); // email -> { h, exp, tries }  (memory only)
  const sent = new Map();  // 'e:' + email / 'ip:' + ip -> [times]  (memory only)
  const recent = (k, ms) => (sent.get(k) || []).filter((t) => Date.now() - t < ms);

  async function sendCode(email, code) {
    if (!resendKey) {
      if (mock) { log(`Accounts (demo): sign-in code for ${email} is ${code}`); return; }
      throw new Error('Email sending is not set up (RESEND_API_KEY)');
    }
    const text = `Your ${siteName} sign-in code is ${code}\n\nIt works for ${CODE_MIN} minutes. If you didn't ask for it, you can ignore this email: nobody can sign in without the code.\n\n${siteUrl}`;
    const html = `<div style="font-family:system-ui,sans-serif;font-size:16px;line-height:1.5;color:#111"><p>Your ${siteName} sign-in code is</p><p style="font-size:32px;font-weight:800;letter-spacing:6px;margin:8px 0">${code}</p><p style="color:#555">It works for ${CODE_MIN} minutes. If you didn't ask for it, you can ignore this email: nobody can sign in without the code.</p><p style="color:#888;font-size:13px">${siteUrl}</p></div>`;
    const r = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST', headers: { authorization: 'Bearer ' + resendKey, 'content-type': 'application/json' },
      body: JSON.stringify({ from, to: [email], subject: `${code} is your ${siteName} sign-in code`, text, html }), signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) throw new Error('Resend answered ' + r.status + ': ' + (await r.text()).slice(0, 200));
  }

  // { ok } or { ok:false, status, error }
  async function request(emailIn, ip) {
    const email = norm(emailIn);
    if (!EMAIL_RE.test(email)) return { ok: false, status: 400, error: "That doesn't look like an email address." };
    if (recent('e:' + email, 36e5).length >= 4 || recent('ip:' + ip, 36e5).length >= 8) return { ok: false, status: 429, error: 'Too many codes requested. Please wait a while and try again.' };
    const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
    codes.set(email, { h: hash(email + ':' + code), exp: Date.now() + CODE_MIN * 60e3, tries: 0 });
    for (const k of ['e:' + email, 'ip:' + ip]) { const l = recent(k, 36e5); l.push(Date.now()); sent.set(k, l); }
    try { await sendCode(email, code); } catch (e) { log('Accounts: sending a code failed: ' + e.message); return { ok: false, status: 502, error: "We couldn't send the email just now. Please try again in a minute." }; }
    return { ok: true };
  }
  // { ok, token, email } or { ok:false, status, error }
  function verify(emailIn, codeIn) {
    const email = norm(emailIn), code = String(codeIn || '').replace(/\D/g, ''), c = codes.get(email);
    if (!c || Date.now() > c.exp) return { ok: false, status: 400, error: 'That code has expired. Ask for a new one.' };
    if (++c.tries > MAX_TRIES) { codes.delete(email); return { ok: false, status: 429, error: 'Too many wrong tries. Ask for a new code.' }; }
    if (!crypto.timingSafeEqual(Buffer.from(c.h), Buffer.from(hash(email + ':' + code)))) return { ok: false, status: 400, error: "That code isn't right." };
    codes.delete(email);
    const isNew = !db.users[email];
    if (isNew) db.users[email] = { created: Date.now(), data: {}, prefs: {} };
    db.users[email].lastSeen = Date.now();
    const token = crypto.randomBytes(32).toString('base64url');
    db.sessions[hash(token)] = { email, exp: Date.now() + SESSION_DAYS * 864e5 };
    for (const [k, s] of Object.entries(db.sessions)) if (s.exp < Date.now()) delete db.sessions[k];
    save();
    return { ok: true, token, email, isNew };
  }
  function userOf(token) {
    if (!token) return null;
    const s = db.sessions[hash(token)];
    if (!s || s.exp < Date.now() || !db.users[s.email]) return null;
    return { email: s.email, user: db.users[s.email] };
  }
  function logout(token) { if (token) { delete db.sessions[hash(token)]; save(); } }
  function me(token) {
    const u = userOf(token); if (!u) return null;
    u.user.lastSeen = Date.now(); save();
    return { email: u.email, created: u.user.created, data: u.user.data || {}, prefs: u.user.prefs || {} };
  }
  // Save what the browser sends: { data: { portfolio, alerts, addresses }, prefs: { … } }
  function setData(token, body) {
    const u = userOf(token); if (!u) return { ok: false, status: 401 };
    const size = JSON.stringify(body || {}).length;
    if (size > MAX_DATA) return { ok: false, status: 413, error: 'Too much data.' };
    const d = (body && body.data) || {}, p = (body && body.prefs) || {};
    const arr = (x, n) => (Array.isArray(x) ? x.slice(0, n) : undefined);
    const data = { ...u.user.data };
    if (d.portfolio !== undefined) data.portfolio = arr(d.portfolio, 2000) || [];
    if (d.alerts !== undefined) data.alerts = arr(d.alerts, 500) || [];
    if (d.addresses !== undefined) data.addresses = arr(d.addresses, 200) || [];
    u.user.data = data;
    u.user.prefs = { ...u.user.prefs, ...(typeof p === 'object' ? { syncAddresses: !!p.syncAddresses, weekly: !!p.weekly } : {}) };
    if (!u.user.prefs.syncAddresses) delete u.user.data.addresses;
    u.user.updated = Date.now(); save();
    return { ok: true };
  }
  function remove(token) {
    const u = userOf(token); if (!u) return false;
    delete db.users[u.email];
    for (const [k, s] of Object.entries(db.sessions)) if (s.email === u.email) delete db.sessions[k];
    save(); return true;
  }
  const counts = () => {
    const users = Object.values(db.users), now = Date.now();
    return { accounts: users.length, active30d: users.filter((u) => now - (u.lastSeen || 0) < 30 * 864e5).length, weekly: users.filter((u) => u.prefs && u.prefs.weekly).length, new7d: users.filter((u) => now - (u.created || 0) < 7 * 864e5).length, newest: users.reduce((m, u) => Math.max(m, u.created || 0), 0) || null, emailReady: !!resendKey };
  };
  // For the weekly email later: addresses that asked for it.
  const weeklyList = () => Object.entries(db.users).filter(([, u]) => u.prefs && u.prefs.weekly).map(([e]) => e);
  return { request, verify, me, setData, logout, remove, counts, weeklyList, sessionDays: SESSION_DAYS };
};
