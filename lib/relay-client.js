// Live Binance and Bybit prices from TrueCap's Frankfurt helper (relay.js), passed into the
// live price streams (lib/live.js) like any other exchange. Reconnects by itself, and
// reconnects with the new list when the coins on TrueCap change.

function connectRelay({ url, key, live, log = console.log }) {
  const status = { state: 'starting', since: null, updates: 0, lastError: null };
  let ctrl = null, syms = '', fails = 0, timer = null;

  async function run() {
    timer = null;
    const list = live.symbols().sort();
    if (!list.length) { timer = setTimeout(run, 10e3); return; }
    syms = list.join(',');
    ctrl = new AbortController();
    try {
      const r = await fetch(`${url.replace(/\/$/, '')}/live?syms=${encodeURIComponent(syms)}`, { headers: { 'x-relay-key': key, accept: 'text/event-stream' }, signal: ctrl.signal });
      if (!r.ok) throw new Error('helper answered ' + r.status);
      status.state = 'connected'; status.since = new Date().toISOString();
      if (fails >= 3) log('Frankfurt helper: live prices connected again.');
      fails = 0;
      const dec = new TextDecoder();
      let buf = '', last = Date.now();
      const watchdog = setInterval(() => { if (Date.now() - last > 90e3) ctrl.abort(); }, 30e3);
      try {
        for await (const chunk of r.body) {
          last = Date.now();
          buf += dec.decode(chunk, { stream: true });
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const msg = buf.slice(0, i); buf = buf.slice(i + 2);
            const ev = /^event: (.+)$/m.exec(msg), data = /^data: (.+)$/m.exec(msg);
            if (!ev || ev[1] !== 'q' || !data) continue;
            let q; try { q = JSON.parse(data[1]); } catch { continue; }
            for (const [ex, m] of Object.entries(q)) {
              live.status[ex.toLowerCase()] = 'streaming (Frankfurt helper)';
              for (const [sym, [price, vol]] of Object.entries(m)) live.feed(ex, sym, price, vol);
            }
            status.updates++;
          }
        }
      } finally { clearInterval(watchdog); }
      throw new Error('stream ended');
    } catch (e) {
      if (ctrl.signal.aborted && ctrl.restarting) { ctrl.restarting = false; return run(); }
      status.state = 'reconnecting'; status.lastError = e.message;
      if (++fails === 3) log('Frankfurt helper: live prices keep dropping (' + e.message + '). Trying again.');
      timer = setTimeout(run, Math.min(60e3, 2000 * 2 ** Math.min(fails, 5)));
    }
  }
  run();
  return {
    status,
    // Call after each refresh: reconnect if the list of coins changed.
    update() {
      const now = live.symbols().sort().join(',');
      if (now === syms || !ctrl) return;
      ctrl.restarting = true; ctrl.abort();
    },
  };
}

module.exports = connectRelay;
