// Live prices: keeps open connections to exchange price streams and reports
// every new trade price as it happens.
//
//   Kraken  (wss://ws.kraken.com/v2)  -> SPM (BTC/USD) and XMR (XMR/USD)
//   NonKYC  (wss://ws.nonkyc.io)      -> XBT/USDT and XBT/BTC
//
// If this computer's Node.js has no built-in WebSocket (Node 21 and older), or a
// stream keeps failing, it checks the same exchanges every few seconds instead.
// In demo mode (MOCK=1) it makes up small price moves so you can see it work.

const EventEmitter = require('events');

function createLive(cfg, { fetchImpl, mock, log = console.log }) {
  const em = new EventEmitter();
  em.setMaxListeners(50);
  const prices = {};   // coin id -> { price, t, src }
  const nonkyc = {};   // 'XBT/USDT' -> { last, volume, changePct, t }
  const status = { kraken: 'starting', nonkyc: 'starting' };
  const pollMs = (cfg.pollSeconds || 5) * 1000;

  function setPrice(id, price, src) {
    if (!id || !(price > 0)) return;
    prices[id] = { price, t: Date.now(), src };
    em.emit('price', id);
  }

  // ---------- demo mode ----------
  // Starts from the demo list's own prices (see seed), then makes small random moves.
  if (mock) {
    const seed = (id, p) => { if (!prices[id] && p > 0) setPrice(id, p, 'demo'); };
    const seedNk = (sym, last) => { if (!nonkyc[sym] && last > 0) nonkyc[sym] = { last, t: Date.now() }; };
    const jiggle = () => {
      const ids = Object.keys(prices).filter((id) => prices[id].src === 'demo');
      if (ids.length) {
        const id = ids[Math.floor(Math.random() * ids.length)];
        setPrice(id, prices[id].price * (1 + (Math.random() - 0.5) * 0.0012), 'demo');
      }
      const syms = Object.keys(nonkyc);
      if (syms.length && Math.random() < 0.35) {
        const k = syms[Math.floor(Math.random() * syms.length)];
        nonkyc[k] = { ...nonkyc[k], last: nonkyc[k].last * (1 + (Math.random() - 0.5) * 0.004), t: Date.now() };
        em.emit('nonkyc', k);
      }
      setTimeout(jiggle, 500 + Math.random() * 1500);
    };
    setTimeout(jiggle, 1500);
    status.kraken = status.nonkyc = 'demo';
    return { prices, nonkyc, status, seed, seedNk, on: em.on.bind(em) };
  }

  const hasWs = typeof globalThis.WebSocket === 'function';
  if (!hasWs) log('Live prices: this Node.js has no built-in WebSocket, so prices are checked every ' + pollMs / 1000 + 's instead. (Node 22 or newer streams them instantly.)');

  // ---------- a stream that reconnects by itself ----------
  // If it can't stay connected, it falls back to `poll` until the stream works again.
  function stream({ name, url, subscribe, onMessage, poll }) {
    let ws = null, lastMsg = 0, failures = 0, pollTimer = null;
    const startPolling = () => {
      if (pollTimer || !poll) return;
      status[name] = 'checking every ' + pollMs / 1000 + 's';
      const tick = async () => { try { await poll(); } catch (e) { /* try again next time */ } };
      tick(); pollTimer = setInterval(tick, pollMs);
    };
    const stopPolling = () => { if (pollTimer) { clearInterval(pollTimer); pollTimer = null; } };
    if (!hasWs) return startPolling();

    const connect = () => {
      try { ws = new WebSocket(url); } catch (e) { return retry(); }
      ws.onopen = () => { lastMsg = Date.now(); subscribe(ws); };
      ws.onmessage = (e) => {
        lastMsg = Date.now();
        let j; try { j = JSON.parse(e.data); } catch { return; }
        if (onMessage(j)) { // got a price: the stream works
          if (failures || pollTimer) log(`Live prices: ${name} stream connected.`);
          failures = 0; stopPolling(); status[name] = 'streaming';
        }
      };
      ws.onclose = () => { ws = null; retry(); };
      ws.onerror = () => { try { ws && ws.close(); } catch { /* closing anyway */ } };
    };
    const retry = () => {
      failures++;
      if (failures === 3) { log(`Live prices: ${name} stream keeps dropping; checking prices every ${pollMs / 1000}s until it's back.`); startPolling(); }
      const wait = Math.min(60e3, 1000 * 2 ** Math.min(failures, 6));
      setTimeout(connect, wait);
    };
    // Watchdog: if nothing arrives for 90 s (not even a heartbeat), reconnect.
    setInterval(() => { if (ws && Date.now() - lastMsg > 90e3) { try { ws.close(); } catch { /* reconnects */ } } }, 30e3);
    connect();
  }

  // ---------- Kraken: SPM and XMR ----------
  const K = cfg.kraken;
  if (K) stream({
    name: 'kraken', url: K.url,
    subscribe: (ws) => ws.send(JSON.stringify({ method: 'subscribe', params: { channel: 'ticker', symbol: Object.keys(K.symbols) } })),
    onMessage: (j) => {
      if (j.channel !== 'ticker' || !Array.isArray(j.data)) return false;
      for (const d of j.data) setPrice(K.symbols[d.symbol], Number(d.last), 'Kraken');
      return true;
    },
    poll: async () => {
      const r = await fetchImpl(K.rest, { headers: { accept: 'application/json' } });
      const j = await r.json();
      for (const [key, t] of Object.entries(j.result || {})) setPrice(K.restKeys[key], Number(t.c && t.c[0]), 'Kraken');
    },
  });

  // ---------- NonKYC: XBT ----------
  const N = cfg.nonkyc;
  const nkSet = (sym, p) => {
    const last = Number(p.lastPrice);
    if (!(last > 0)) return false;
    nonkyc[sym] = { last, volume: Number(p.volume), changePct: Number(p.changePercent), t: Date.now() };
    em.emit('nonkyc', sym);
    return true;
  };
  if (N) stream({
    name: 'nonkyc', url: N.url,
    subscribe: (ws) => N.symbols.forEach((s, i) => ws.send(JSON.stringify({ method: 'subscribeTicker', params: { symbol: s }, id: i + 1 }))),
    onMessage: (j) => (j.method === 'ticker' && j.params && N.symbols.includes(j.params.symbol) ? nkSet(j.params.symbol, j.params) : false),
    poll: async () => {
      await Promise.all(N.symbols.map(async (s) => {
        const r = await fetchImpl(N.rest + s.replace('/', '_'), { headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0 (TrueCap price tracker)' } });
        if (r.ok) nkSet(s, await r.json());
      }));
    },
  });

  return { prices, nonkyc, status, on: em.on.bind(em) };
}

module.exports = createLive;
