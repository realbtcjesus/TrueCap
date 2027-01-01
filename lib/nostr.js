// TrueCap's Nostr account (added Jan 1, 2027): posts XBT's daily numbers, and on the 1st of each month
// the fake volume report, to a few public relays. No dependencies: BIP-340 Schnorr signatures are done here
// with BigInt, and relays are reached with Node's built-in WebSocket (Node 22+).
// The key: the NOSTR_KEY environment variable (nsec1... or 64 hex characters) if set in Render; otherwise
// one is made on first start and kept in DATA_DIR/nostr-key.json (on the Render disk, never in GitHub).
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// ---------- secp256k1 / BIP-340 ----------
const P = 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn;
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const G = [0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n, 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n];
const mod = (a, m = P) => ((a % m) + m) % m;
function inv(a, m = P) { let [r0, r1, s0, s1] = [mod(a, m), m, 1n, 0n]; while (r1) { const q = r0 / r1; [r0, r1] = [r1, r0 - q * r1]; [s0, s1] = [s1, s0 - q * s1]; } return mod(s0, m); }
function add(p1, p2) {
  if (!p1) return p2; if (!p2) return p1;
  if (p1[0] === p2[0] && p1[1] !== p2[1]) return null;
  const l = p1[0] === p2[0] ? mod(3n * p1[0] * p1[0] * inv(2n * p1[1])) : mod((p2[1] - p1[1]) * inv(p2[0] - p1[0]));
  const x = mod(l * l - p1[0] - p2[0]);
  return [x, mod(l * (p1[0] - x) - p1[1])];
}
function mul(k, pt = G) { let r = null, a = pt; while (k > 0n) { if (k & 1n) r = add(r, a); a = add(a, a); k >>= 1n; } return r; }
const hex = (b) => Buffer.from(b).toString('hex');
const int = (b) => BigInt('0x' + hex(b));
const b32 = (n) => Buffer.from(n.toString(16).padStart(64, '0'), 'hex');
const sha = (...bs) => crypto.createHash('sha256').update(Buffer.concat(bs)).digest();
const tagged = (tag, ...bs) => { const t = sha(Buffer.from(tag)); return sha(t, t, ...bs); };
function pubkey(sk) { return b32(mul(int(sk))[0]); }
function sign(msg, sk, aux = crypto.randomBytes(32)) {
  const d0 = int(sk); if (d0 <= 0n || d0 >= N) throw new Error('bad key');
  const Pt = mul(d0), d = Pt[1] % 2n === 0n ? d0 : N - d0;
  const t = Buffer.from(b32(d).map((x, i) => x ^ tagged('BIP0340/aux', aux)[i]));
  const k0 = mod(int(tagged('BIP0340/nonce', t, b32(Pt[0]), msg)), N); if (k0 === 0n) throw new Error('bad nonce');
  const R = mul(k0), k = R[1] % 2n === 0n ? k0 : N - k0;
  const e = mod(int(tagged('BIP0340/challenge', b32(R[0]), b32(Pt[0]), msg)), N);
  return Buffer.concat([b32(R[0]), b32(mod(k + e * d, N))]);
}
function verify(msg, pk, sig) {
  const x = int(pk), y0 = (() => { const c = mod(x ** 3n + 7n); let y = 1n, b = c, e = (P + 1n) / 4n; while (e) { if (e & 1n) y = mod(y * b); b = mod(b * b); e >>= 1n; } return mod(y * y) === c ? y : null; })();
  if (y0 == null) return false;
  const Pt = [x, y0 % 2n === 0n ? y0 : P - y0], r = int(sig.subarray(0, 32)), s = int(sig.subarray(32));
  const e = mod(int(tagged('BIP0340/challenge', sig.subarray(0, 32), pk, msg)), N);
  const R = add(mul(s), mul(N - e, Pt));
  return !!R && R[1] % 2n === 0n && R[0] === r;
}

// ---------- bech32 (npub / nsec) ----------
const CH = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
function polymod(v) { const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3]; let c = 1; for (const x of v) { const b = c >> 25; c = ((c & 0x1ffffff) << 5) ^ x; for (let i = 0; i < 5; i++) if ((b >> i) & 1) c ^= GEN[i]; } return c; }
const hrpExp = (h) => [...[...h].map((c) => c.charCodeAt(0) >> 5), 0, ...[...h].map((c) => c.charCodeAt(0) & 31)];
function conv(data, from, to, pad) { let acc = 0, bits = 0; const out = [], max = (1 << to) - 1; for (const v of data) { acc = (acc << from) | v; bits += from; while (bits >= to) { bits -= to; out.push((acc >> bits) & max); } } if (pad && bits) out.push((acc << (to - bits)) & max); return out; }
function bech32(hrp, bytes) { const d = conv([...bytes], 8, 5, true); const pm = polymod([...hrpExp(hrp), ...d, 0, 0, 0, 0, 0, 0]) ^ 1; const cs = [0, 1, 2, 3, 4, 5].map((i) => (pm >> (5 * (5 - i))) & 31); return hrp + '1' + [...d, ...cs].map((x) => CH[x]).join(''); }
function unbech32(s) { s = s.toLowerCase(); const i = s.lastIndexOf('1'); const hrp = s.slice(0, i), d = [...s.slice(i + 1)].map((c) => CH.indexOf(c)); if (d.some((x) => x < 0) || polymod([...hrpExp(hrp), ...d]) !== 1) throw new Error('bad bech32'); return { hrp, bytes: Buffer.from(conv(d.slice(0, -6), 5, 8, false)) }; }

// ---------- events and relays ----------
function makeEvent(sk, kind, content, tags = [], at = Math.floor(Date.now() / 1000)) {
  const pk = hex(pubkey(sk));
  const id = sha(Buffer.from(JSON.stringify([0, pk, at, kind, tags, content])));
  return { id: hex(id), pubkey: pk, created_at: at, kind, tags, content, sig: hex(sign(id, sk)) };
}
function publishTo(url, ev, timeoutMs = 12000) {
  return new Promise((resolve) => {
    let done = false, ws;
    const end = (ok, msg) => { if (done) return; done = true; try { ws.close(); } catch { /* closed */ } resolve({ relay: url, ok, msg }); };
    const timer = setTimeout(() => end(false, 'no answer'), timeoutMs);
    try { ws = new WebSocket(url); } catch (e) { clearTimeout(timer); return end(false, e.message); }
    ws.onopen = () => ws.send(JSON.stringify(['EVENT', ev]));
    ws.onmessage = (m) => { try { const a = JSON.parse(m.data); if (a[0] === 'OK' && a[1] === ev.id) { clearTimeout(timer); end(!!a[2], a[3] || ''); } } catch { /* other message */ } };
    ws.onerror = () => { clearTimeout(timer); end(false, 'could not connect'); };
  });
}

module.exports = function createNostr({ config, DATA_DIR, MOCK, log = console.log, dailyText, monthlyText, siteUrl }) {
  const C = config.nostr || {};
  const relays = C.relays || ['wss://relay.damus.io', 'wss://nos.lol', 'wss://relay.primal.net', 'wss://relay.nostr.band'];
  const KEY_FILE = path.join(DATA_DIR, 'nostr-key.json'), STATE_FILE = path.join(DATA_DIR, MOCK ? 'nostr-state-mock.json' : 'nostr-state.json');
  let sk = null;
  try {
    const env = (process.env.NOSTR_KEY || '').trim();
    if (env) sk = env.startsWith('nsec') ? unbech32(env).bytes : Buffer.from(env, 'hex');
    else if (!MOCK) {
      try { sk = Buffer.from(JSON.parse(fs.readFileSync(KEY_FILE, 'utf8')).hex, 'hex'); } catch {
        sk = crypto.randomBytes(32); fs.writeFileSync(KEY_FILE, JSON.stringify({ hex: hex(sk), note: 'TrueCap\'s Nostr key. Keep this file private; anyone with it can post as TrueCap.' }), { mode: 0o600 });
      }
    }
    if (sk && sk.length !== 32) sk = null;
  } catch (e) { log('Nostr: key problem: ' + e.message); sk = null; }
  let state = {}; try { state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { state = {}; }
  const save = () => { try { fs.writeFileSync(STATE_FILE, JSON.stringify(state)); } catch { /* disk */ } };
  const npub = sk ? bech32('npub', pubkey(sk)) : null;

  async function post(kind, content, tags = []) {
    const ev = makeEvent(sk, kind, content, tags);
    const res = await Promise.all(relays.map((r) => publishTo(r, ev)));
    const ok = res.filter((r) => r.ok).length;
    return { ok: ok > 0, relays: res, id: ev.id };
  }
  async function tick() {
    if (!sk || C.enabled === false || MOCK) return;
    const now = new Date(), day = now.toISOString().slice(0, 10), hour = C.hourUtc ?? 15;
    try {
      if (state.profileFor !== npub + (C.profileVersion || 1)) {
        const p = await post(0, JSON.stringify({ name: config.siteName || 'TrueCap', display_name: config.siteName || 'TrueCap', about: C.about || 'Crypto prices and market caps without the nonsense: full on-chain supply, volume checked against order books, decentralization scores. Home of XBT (Bitcoin BLAKE2b) data.', website: siteUrl, picture: siteUrl + '/og-image.png' }));
        if (p.ok) { state.profileFor = npub + (C.profileVersion || 1); save(); }
      }
      if (now.getUTCHours() >= hour && state.lastDaily !== day) {
        const t = dailyText && dailyText();
        if (t) { const p = await post(1, t, [['t', 'xbt'], ['t', 'bitcoin']]); state.lastDaily = day; state.lastResult = { at: now.toISOString(), what: 'daily', ok: p.ok, relays: p.relays.map((r) => `${r.relay.replace('wss://', '')}: ${r.ok ? 'ok' : r.msg}`) }; save(); }
      }
      const month = day.slice(0, 7);
      if (now.getUTCDate() === 1 && now.getUTCHours() >= hour + 1 && state.lastMonthly !== month) {
        const t = monthlyText && monthlyText();
        if (t) { const p = await post(1, t, [['t', 'crypto']]); state.lastMonthly = month; state.lastResult = { at: now.toISOString(), what: 'monthly', ok: p.ok, relays: p.relays.map((r) => `${r.relay.replace('wss://', '')}: ${r.ok ? 'ok' : r.msg}`) }; save(); }
      }
    } catch (e) { state.lastResult = { at: now.toISOString(), ok: false, error: e.message }; save(); }
  }
  if (sk && !MOCK && C.enabled !== false) { setTimeout(tick, 60e3); setInterval(tick, 10 * 60e3); }
  function status() {
    if (C.enabled === false) return { ok: true, detail: 'Turned off (config nostr.enabled)' };
    if (!sk) return { ok: !!MOCK, detail: MOCK ? 'Not used in demo mode' : 'No key' };
    const r = state.lastResult;
    return { ok: !r || r.ok, npub, detail: `Account ${npub} · ` + (r ? `last post ${r.at.slice(0, 16).replace('T', ' ')} UTC (${r.what || 'post'}): ${r.ok ? 'sent' : 'failed'}${r.relays ? ' — ' + r.relays.join(', ') : r.error ? ' — ' + r.error : ''}` : 'no posts yet (the first goes out at ' + (C.hourUtc ?? 15) + ':00 UTC)') };
  }
  return { status, npub, tick };
};
module.exports._test = { sign, verify, pubkey, bech32, unbech32, makeEvent };
