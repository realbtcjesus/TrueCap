// Live prices: keeps open connections to exchange price streams and reports
// every new trade price as it happens.
//
//   Kraken   (wss://ws.kraken.com/v2)              every listed coin with a USD market
//   Coinbase (wss://ws-feed.exchange.coinbase.com)  every listed coin with a USD market
//   Gate.io  (wss://api.gateio.ws/ws/v4/)           every listed coin with a USDT market
//                                                   (converted to USD; thinly traded pairs ignored)
//   NonKYC   (wss://ws.nonkyc.io)                   XBT/USDT and XBT/BTC (blended in server.js)
//
// Coins are matched to exchange markets by ticker. Because different coins can
// share a ticker, a stream is only used while its price stays within maxDiffPct
// of CoinGecko's price. When both exchanges list a coin, the one with more 24h
// trading volume is used. Stablecoins are skipped (their price barely moves).
//
// If this computer's Node.js has no built-in WebSocket (Node 21 and older), or a
// stream keeps failing, Kraken prices are checked every few seconds instead.
// In demo mode (MOCK=1) it makes up small price moves so you can see it work.

const EventEmitter = require('events');

function createLive(cfg, { fetchImpl, mock, log = console.log }) {
  const em = new EventEmitter();
  em.setMaxListeners(50);
  const prices = {};   // coin id -> { price, t, src }  (the price shown)
  const quotes = {};   // coin id -> { Kraken: {price, vol, t}, Coinbase: {...} }
  const nonkyc = {};   // 'XBT/USDT' -> { last, volume, changePct, t }
  const status = { kraken: 'starting', coinbase: 'starting', gate: 'starting', nonkyc: 'starting' };
  const pollMs = (cfg.pollSeconds || 5) * 1000;
  const staleMs = (cfg.staleSeconds || 900) * 1000;
  const maxDiff = cfg.maxDiffPct || 10;
  const UA = { accept: 'application/json', 'user-agent': 'Mozilla/5.0 (TrueCap price tracker)' };

  let coins = new Map();  // coin id -> { sym, ref } (ref = CoinGecko price)
  const bySym = {};       // per exchange: ticker -> [coin ids]
  const krPairs = {};     // ticker -> { ws: 'ETH/USD', key: 'XETHZUSD' }
  const cbProducts = {};  // ticker -> 'ETH-USD'
  const gatePairs = {};   // ticker -> 'ETH_USDT'
  let usdt = 1;           // USD per USDT (from CoinGecko's Tether price)
  const symIndex = {};    // ticker -> [coin ids] (for prices passed in from outside: the Frankfurt helper)
  const warned = new Set();

  function setPrice(id, price, src) {
    if (!id || !(price > 0)) return;
    const old = prices[id];
    prices[id] = { price, t: Date.now(), src };
    if (!old || old.price !== price || old.src !== src) em.emit('price', id);
  }

  // A new price for coin `id` from exchange `src` (in USD).
  function onQuote(src, id, price, baseVol) {
    const c = coins.get(id);
    if (!c || !(price > 0)) return;
    const min = (cfg[src.toLowerCase()] || {}).minVolumeUsd || 0;
    if (min && !(baseVol * price >= min)) { if (quotes[id]) delete quotes[id][src]; return pick(id); } // too thinly traded to trust
    if (c.ref > 0 && Math.abs(price / c.ref - 1) * 100 > maxDiff) {
      if (quotes[id]) delete quotes[id][src];
      if (!warned.has(id + src)) { warned.add(id + src); log(`Live prices: not using ${src} for ${id}: its price (${price}) is more than ${maxDiff}% from CoinGecko's (${c.ref}). It may be a different coin with the same ticker.`); }
      return pick(id);
    }
    (quotes[id] = quotes[id] || {})[src] = { price, vol: (baseVol > 0 ? baseVol : 0) * price, t: Date.now() };
    pick(id);
  }
  // The price shown: a blend of every exchange with a recent price for the coin, weighted by how much
  // each one trades.
  //   - Streamed exchanges (Kraken, Coinbase, Gate.io, Binance, Bybit): their price from the last blendSeconds.
  //   - Every other tracked exchange: its price from the exchanges' full price lists (lib/volume.js, read
  //     every couple of minutes), counted while it's under listFreshSeconds old. An exchange that's also
  //     streamed counts once, with its streamed price.
  // An exchange more than outlierPct away from the volume-weighted middle price is left out (listOutlierPct
  // for list prices, which are a little older), so one exchange's odd trade can't move it. With three or
  // more exchanges, none counts for more than maxSharePct of the weight, so one exchange reporting inflated
  // volume can't decide the price. With no recent prices, the latest from the exchange with the most
  // volume (within staleSeconds).
  // The source reads e.g. "Binance+Coinbase+OKX +12 more" for a blend.
  const blendMs = (cfg.blendSeconds || 120) * 1000, outlier = (cfg.outlierPct || 1) / 100;
  const listMs = (cfg.listFreshSeconds || 360) * 1000, listOutlier = (cfg.listOutlierPct || 2) / 100;
  const maxShare = (cfg.maxSharePct || 40) / 100;
  const lists = {}; // coin id -> { 'OKX': {price, vol, t, list: true}, ... }
  function pick(id) {
    const now = Date.now();
    const streamed = Object.entries(quotes[id] || {}).filter(([, q]) => now - q.t < staleMs);
    const listed = cfg.useLists === false ? [] : Object.entries(lists[id] || {}).filter(([src, q]) => now - q.t < staleMs && !(quotes[id] && quotes[id][src] && now - quotes[id][src].t < staleMs));
    const all = [...streamed, ...listed];
    if (!all.length) { if (prices[id] && prices[id].src !== 'exchanges') { delete prices[id]; em.emit('price', id); } return; }
    const fresh = cfg.blend === false ? [] : all.filter(([, q]) => now - q.t < (q.list ? listMs : blendMs));
    if (fresh.length < 2) { // nothing to blend: the exchange with the most volume (as before)
      let best = all[0];
      for (const e of all) if (e[1].vol > best[1].vol) best = e;
      return setPrice(id, best[1].price, best[0]);
    }
    const w0 = (q) => (q.vol > 0 ? q.vol : 1);
    // volume-weighted middle price
    const sorted = [...fresh].sort((a, b) => a[1].price - b[1].price);
    const total = sorted.reduce((s, [, q]) => s + w0(q), 0);
    let acc = 0, mid = sorted[0][1].price;
    for (const [, q] of sorted) { acc += w0(q); if (acc >= total / 2) { mid = q.price; break; } }
    const used = fresh.filter(([, q]) => Math.abs(q.price / mid - 1) <= (q.list ? listOutlier : outlier));
    if (!used.length) return setPrice(id, mid, sorted[0][0]);
    // Cap each exchange's share of the weight (only when there are enough exchanges for a cap to make sense).
    const wt = new Map(used.map(([s, q]) => [s, w0(q)]));
    if (used.length >= 3) for (let k = 0; k < 4; k++) {
      const sum = [...wt.values()].reduce((a, b) => a + b, 0), cap = sum * maxShare;
      let changed = false;
      for (const [s, v] of wt) if (v > cap * 1.0001) { wt.set(s, cap); changed = true; }
      if (!changed) break;
    }
    const sumW = [...wt.values()].reduce((a, b) => a + b, 0);
    const price = used.reduce((s, [src, q]) => s + q.price * wt.get(src), 0) / sumW;
    const names = used.sort((a, b) => wt.get(b[0]) - wt.get(a[0])).map(([s]) => s);
    const src = names.length > 4 ? names.slice(0, 3).join('+') + ` +${names.length - 3} more` : names.join('+');
    setPrice(id, Number(price.toPrecision(10)), src);
  }

  // Prices from the exchanges' full price lists, passed in by the server after each volume count:
  // { coinId: [{ exchange, price, volume }] } (US dollars). Replaces the previous set.
  function setLists(map, at = Date.now()) {
    const ids = new Set([...Object.keys(lists), ...Object.keys(map || {})]);
    for (const k of Object.keys(lists)) delete lists[k];
    for (const [id, rows] of Object.entries(map || {})) {
      const c = coins.get(id);
      if (!c) continue;
      const o = {};
      for (const r of rows) {
        if (!(r.price > 0) || (cfg.listExclude || []).includes(r.exchange)) continue;
        if (c.ref > 0 && Math.abs(r.price / c.ref - 1) * 100 > maxDiff) continue; // probably a different coin
        o[r.exchange] = { price: r.price, vol: r.volume > 0 ? r.volume : 0, t: at, list: true };
      }
      if (Object.keys(o).length) lists[id] = o;
    }
    for (const id of ids) if (coins.has(id)) pick(id);
  }

  // Called by the server after each refresh with the current coin list.
  // Skips stablecoins and anything in cfg.exclude; drops live prices that
  // have drifted too far from CoinGecko's (they'd be the wrong coin).
  function setCoins(list, opts = {}) {
    if (opts.usdt > 0.9 && opts.usdt < 1.1) usdt = opts.usdt;
    const next = new Map();
    for (const c of list) {
      if (!c.id || !c.symbol || (cfg.exclude || []).includes(c.id)) continue;
      if (cfg.skipStablecoins !== false && c.price > 0 && Math.abs(c.price - 1) < 0.03) continue;
      next.set(c.id, { sym: String(c.symbol).toUpperCase(), ref: c.price });
    }
    coins = next;
    for (const k of Object.keys(symIndex)) delete symIndex[k];
    for (const [id, c] of coins) (symIndex[c.sym] = symIndex[c.sym] || []).push(id);
    warned.clear();
    for (const id of Object.keys(quotes)) {
      if (!coins.has(id)) { delete quotes[id]; delete prices[id]; continue; }
      const ref = coins.get(id).ref;
      for (const [s, q] of Object.entries(quotes[id])) if (ref > 0 && Math.abs(q.price / ref - 1) * 100 > maxDiff) delete quotes[id][s];
      pick(id);
    }
    if (mock) return seedDemo();
    resubscribe();
  }

  // Which markets to follow on each exchange, given the coin list.
  function wanted(markets) {
    const map = {};
    for (const [id, c] of coins) if (markets[c.sym]) (map[c.sym] = map[c.sym] || []).push(id);
    return map;
  }

  // ---------- demo mode ----------
  function seedDemo() {
    let n = 0;
    for (const [id, c] of coins) {
      if (n++ >= 60) break;
      if (!prices[id] && c.ref > 0) setPrice(id, c.ref, n % 2 ? 'Coinbase' : 'Kraken');
    }
  }
  if (mock) {
    const seedNk = (sym, last) => { if (!nonkyc[sym] && last > 0) nonkyc[sym] = { last, t: Date.now() }; };
    const jiggle = () => {
      const ids = Object.keys(prices).filter((id) => coins.has(id));
      for (let k = 0; k < 4 && ids.length; k++) {
        const id = ids[Math.floor(Math.random() * ids.length)];
        setPrice(id, prices[id].price * (1 + (Math.random() - 0.5) * 0.0012), prices[id].src);
      }
      const syms = Object.keys(nonkyc);
      if (syms.length && Math.random() < 0.35) {
        const k = syms[Math.floor(Math.random() * syms.length)];
        nonkyc[k] = { ...nonkyc[k], last: nonkyc[k].last * (1 + (Math.random() - 0.5) * 0.004), t: Date.now() };
        em.emit('nonkyc', k);
      }
      setTimeout(jiggle, 300 + Math.random() * 900);
    };
    setTimeout(jiggle, 1500);
    status.kraken = status.coinbase = status.gate = status.nonkyc = 'demo';
    // Demo: pretend the seeded coins trade on Gate.io, so the history backfill has something to fill from.
    const ext = {}; // demo Binance markets, from the demo volume count
    const extFor = (sym) => Object.fromEntries(Object.entries(ext).map(([ex, m]) => [ex, m[sym]]));
    const marketsFor = (id) => (prices[id] && coins.get(id) ? { gate: coins.get(id).sym + '_USDT', ...extFor(coins.get(id).sym) } : {});
    const marketsForSymbol = (sym) => extFor(String(sym).toUpperCase());
    const setMarkets = (ex, map) => { ext[ex] = map || {}; };
    return { prices, quotes, nonkyc, status, setCoins, setLists, lists, seedNk, marketsFor, marketsForSymbol, setMarkets, isReady: () => true, on: em.on.bind(em) };
  }

  const hasWs = typeof globalThis.WebSocket === 'function';
  if (!hasWs) log('Live prices: this Node.js has no built-in WebSocket, so Kraken prices are checked every ' + pollMs / 1000 + 's instead. (Node 22 or newer streams them instantly.)');

  // ---------- a stream that reconnects by itself ----------
  // If it can't stay connected, it falls back to `poll` (if there is one) until it works again.
  function stream({ name, url, subscribe, onMessage, poll, enabled = () => true }) {
    let ws = null, lastMsg = 0, failures = 0, pollTimer = null, timer = null;
    const startPolling = () => {
      if (pollTimer || !poll) return;
      status[name] = 'checking every ' + pollMs / 1000 + 's';
      const tick = async () => { try { await poll(); } catch { /* try again next time */ } };
      tick(); pollTimer = setInterval(tick, pollMs);
    };
    const stopPolling = () => { if (pollTimer) { clearInterval(pollTimer); pollTimer = null; } };
    const connect = () => {
      timer = null;
      if (!enabled()) { status[name] = 'idle'; return; }
      if (!hasWs) return startPolling();
      try { ws = new WebSocket(url); } catch { return retry(); }
      const me = ws;
      me.onopen = () => { lastMsg = Date.now(); subscribe(me); };
      me.onmessage = (e) => {
        lastMsg = Date.now();
        let j; try { j = JSON.parse(e.data); } catch { return; }
        if (onMessage(j)) { // got a price: the stream works
          if (failures >= 3) log(`Live prices: ${name} stream connected.`);
          failures = 0; stopPolling(); status[name] = 'streaming';
        }
      };
      me.onclose = () => { if (ws === me) { ws = null; retry(); } };
      me.onerror = () => { try { me.close(); } catch { /* closing anyway */ } };
    };
    const retry = () => {
      if (timer) return;
      failures++;
      if (failures === 3) { log(`Live prices: ${name} stream keeps dropping${poll ? `; checking prices every ${pollMs / 1000}s until it's back` : ''}.`); startPolling(); }
      timer = setTimeout(connect, Math.min(60e3, 1000 * 2 ** Math.min(failures, 6)));
    };
    // Watchdog: if nothing arrives for 90 s, reconnect.
    setInterval(() => { if (ws && Date.now() - lastMsg > 90e3) { try { ws.close(); } catch { /* reconnects */ } } }, 30e3);
    connect();
    return {
      // The list of markets changed: reconnect right away with the new list.
      restart() {
        if (!hasWs) { if (enabled()) startPolling(); return; }
        if (timer) { clearTimeout(timer); timer = null; }
        const old = ws; ws = null;
        if (old) { old.onclose = null; try { old.close(); } catch { /* replaced */ } }
        connect();
      },
    };
  }

  // ---------- Kraken ----------
  const K = cfg.kraken;
  let krSubs = '', krStream = null;
  const krWanted = () => wanted(krPairs);
  if (K) krStream = stream({
    name: 'kraken', url: K.url,
    enabled: () => Object.keys(krWanted()).length > 0,
    subscribe: (ws) => {
      const syms = Object.keys(krWanted()).map((s) => krPairs[s].ws);
      for (let i = 0; i < syms.length; i += 50) ws.send(JSON.stringify({ method: 'subscribe', params: { channel: 'ticker', symbol: syms.slice(i, i + 50) } }));
    },
    onMessage: (j) => {
      if (j.channel !== 'ticker' || !Array.isArray(j.data)) return false;
      for (const d of j.data) {
        const sym = String(d.symbol || '').split('/')[0];
        for (const id of bySym.kraken[sym] || []) onQuote('Kraken', id, Number(d.last), Number(d.volume));
      }
      return true;
    },
    poll: async () => {
      const w = krWanted(), keys = Object.keys(w).map((s) => krPairs[s].key);
      const keyToSym = Object.fromEntries(Object.keys(w).map((s) => [krPairs[s].key, s]));
      for (let i = 0; i < keys.length; i += 40) {
        const r = await fetchImpl(`${K.ticker}?pair=${keys.slice(i, i + 40).join(',')}`, { headers: UA });
        const j = await r.json();
        for (const [key, t] of Object.entries(j.result || {})) {
          for (const id of w[keyToSym[key]] || []) onQuote('Kraken', id, Number(t.c && t.c[0]), Number(t.v && t.v[1]));
        }
      }
    },
  });

  // ---------- Coinbase ----------
  const C = cfg.coinbase;
  let cbSubs = '', cbStream = null;
  const cbWanted = () => wanted(cbProducts);
  if (C) cbStream = stream({
    name: 'coinbase', url: C.url,
    enabled: () => Object.keys(cbWanted()).length > 0,
    subscribe: (ws) => ws.send(JSON.stringify({ type: 'subscribe', product_ids: Object.keys(cbWanted()).map((s) => cbProducts[s]), channels: ['ticker'] })),
    onMessage: (j) => {
      if (j.type !== 'ticker' || !j.product_id) return false;
      const sym = j.product_id.split('-')[0];
      for (const id of bySym.coinbase[sym] || []) onQuote('Coinbase', id, Number(j.price), Number(j.volume_24h));
      return true;
    },
  });

  // ---------- Gate.io ----------
  // Only pairs Gate lists as tradable are requested: one unknown pair fails the whole request.
  const G = cfg.gate;
  let gateSubs = '', gateStream = null;
  const gateWanted = () => wanted(gatePairs);
  const gateTick = (t) => {
    const sym = String(t.currency_pair || '').replace(/_USDT$/, '');
    for (const id of bySym.gate[sym] || []) onQuote('Gate', id, Number(t.last) * usdt, Number(t.base_volume));
  };
  if (G) gateStream = stream({
    name: 'gate', url: G.url,
    enabled: () => Object.keys(gateWanted()).length > 0,
    subscribe: (ws) => {
      const pairs = Object.keys(gateWanted()).map((s) => gatePairs[s]);
      for (let i = 0; i < pairs.length; i += 50) ws.send(JSON.stringify({ time: Math.floor(Date.now() / 1000), channel: 'spot.tickers', event: 'subscribe', payload: pairs.slice(i, i + 50) }));
    },
    onMessage: (j) => {
      if (j.channel !== 'spot.tickers' || j.event !== 'update' || !j.result) return false;
      gateTick(j.result);
      return true;
    },
    poll: async () => { // all of Gate's prices in one request (about 500 KB), so not every few seconds
      if (Date.now() - (gateStream.lastPoll || 0) < 15e3) return;
      gateStream.lastPoll = Date.now();
      const list = await (await fetchImpl(G.tickers, { headers: UA })).json();
      for (const t of list) if (/_USDT$/.test(t.currency_pair)) gateTick(t);
    },
  });

  // Follow new markets when the coin list or the exchanges' market lists change.
  function resubscribe() {
    bySym.kraken = krWanted(); bySym.coinbase = cbWanted(); bySym.gate = gateWanted();
    const k = Object.keys(bySym.kraken).sort().join(','), c = Object.keys(bySym.coinbase).sort().join(','), g = Object.keys(bySym.gate).sort().join(',');
    if (krStream && k !== krSubs) { krSubs = k; krStream.restart(); }
    if (cbStream && c !== cbSubs) { cbSubs = c; cbStream.restart(); }
    if (gateStream && g !== gateSubs) { gateSubs = g; gateStream.restart(); }
  }
  bySym.kraken = {}; bySym.coinbase = {}; bySym.gate = {};

  // The exchanges' USD markets, reloaded every 6 hours (new listings, delistings).
  let marketsLoaded = false;
  async function loadMarkets() {
    let ok = true;
    if (K) try {
      const j = await (await fetchImpl(K.assetPairs, { headers: UA })).json();
      for (const k of Object.keys(krPairs)) delete krPairs[k];
      for (const [key, p] of Object.entries(j.result || {})) {
        if (!p.wsname || !p.wsname.endsWith('/USD') || (p.status && p.status !== 'online')) continue;
        const ws = p.wsname.replace(/^XBT\//, 'BTC/').replace(/^XDG\//, 'DOGE/'); // Kraken's v2 stream uses BTC and DOGE
        krPairs[ws.split('/')[0]] = { ws, key };
      }
    } catch (e) { ok = false; log('Live prices: could not load Kraken markets: ' + e.message); }
    if (C) try {
      const list = await (await fetchImpl(C.products, { headers: UA })).json();
      for (const k of Object.keys(cbProducts)) delete cbProducts[k];
      for (const p of list) if (p.quote_currency === 'USD' && p.status === 'online' && !p.trading_disabled) cbProducts[p.base_currency] = p.id;
    } catch (e) { ok = false; log('Live prices: could not load Coinbase markets: ' + e.message); }
    if (G) try {
      const list = await (await fetchImpl(G.pairs, { headers: UA })).json();
      for (const k of Object.keys(gatePairs)) delete gatePairs[k];
      for (const p of list) if (p.quote === 'USDT' && p.trade_status === 'tradable') gatePairs[p.base] = p.id;
    } catch (e) { ok = false; log('Live prices: could not load Gate.io markets: ' + e.message); }
    resubscribe();
    marketsLoaded = true;
    setTimeout(loadMarkets, ok ? 6 * 36e5 : 60e3);
  }
  loadMarkets();

  // ---------- NonKYC: XBT ----------
  const N = cfg.nonkyc;
  const nkSet = (sym, p) => {
    const last = Number(p.lastPrice);
    if (!(last > 0)) return false;
    nonkyc[sym] = { last, volume: Number(p.volume), changePct: Number(p.changePercent), t: Date.now() };
    em.emit('nonkyc', sym);
    return true;
  };
  // Trades on NonKYC's XBT/USDT market, added up per minute (volume in XBT), for the 1-minute chart's volume.
  // Kept for 2 days in memory. { minute start (ms): XBT traded }
  const nkMinutes = {}, nkSeen = new Set();
  const nkTrades = (list) => {
    for (const x of list || []) {
      if (!x || nkSeen.has(x.id)) continue;
      nkSeen.add(x.id); if (nkSeen.size > 5000) nkSeen.delete(nkSeen.values().next().value);
      const t = Number(x.timestampms) || Date.parse(x.timestamp), q = Number(x.quantity);
      if (!(t > 0) || !(q > 0)) continue;
      const m = Math.floor(t / 6e4) * 6e4; nkMinutes[m] = (nkMinutes[m] || 0) + q;
    }
    const cut = Date.now() - 2 * 864e5; for (const k in nkMinutes) if (+k < cut) delete nkMinutes[k];
    return true;
  };
  if (N) stream({
    name: 'nonkyc', url: N.url,
    subscribe: (ws) => {
      N.symbols.forEach((s, i) => ws.send(JSON.stringify({ method: 'subscribeTicker', params: { symbol: s }, id: i + 1 })));
      ws.send(JSON.stringify({ method: 'subscribeTrades', params: { symbol: N.tradesSymbol || 'XBT/USDT' }, id: 99 }));
    },
    onMessage: (j) => {
      if ((j.method === 'snapshotTrades' || j.method === 'updateTrades') && j.params && j.params.symbol === (N.tradesSymbol || 'XBT/USDT')) return nkTrades(j.params.data);
      return j.method === 'ticker' && j.params && N.symbols.includes(j.params.symbol) ? nkSet(j.params.symbol, j.params) : false;
    },
    poll: async () => {
      await Promise.all(N.symbols.map(async (s) => {
        const r = await fetchImpl(N.rest + s.replace('/', '_'), { headers: UA });
        if (r.ok) nkSet(s, await r.json());
      }));
    },
  });

  // Prices passed in from elsewhere (Binance and Bybit, through the Frankfurt helper), in USDT.
  function feed(src, sym, priceUsdt, baseVol) {
    for (const id of symIndex[String(sym).toUpperCase()] || []) onQuote(src, id, priceUsdt * usdt, baseVol);
  }

  // Which exchange market each coin trades on (used to backfill price history from candles).
  // Markets on exchanges whose lists come from elsewhere (Binance's, from the volume count): { SYM: market }
  const extMarkets = {};
  function setMarkets(exchange, map) { extMarkets[exchange] = map || {}; }
  const ext = (sym) => Object.fromEntries(Object.entries(extMarkets).map(([ex, m]) => [ex, m[sym]]));
  function marketsFor(id) {
    const c = coins.get(id);
    if (!c) return {};
    return { kraken: krPairs[c.sym] && krPairs[c.sym].key, coinbase: cbProducts[c.sym], gate: gatePairs[c.sym], ...ext(c.sym) };
  }

  // The same for any ticker (coins TrueCap lists from CoinPaprika, which have no live stream).
  function marketsForSymbol(sym) {
    const s = String(sym).toUpperCase();
    return { kraken: krPairs[s] && krPairs[s].key, coinbase: cbProducts[s], gate: gatePairs[s], ...ext(s) };
  }

  return { prices, quotes, nonkyc, nkMinutes: () => nkMinutes, status, setCoins, setLists, lists, marketsFor, marketsForSymbol, setMarkets, feed, symbols: () => Object.keys(symIndex), isReady: () => marketsLoaded, on: em.on.bind(em) };
}

module.exports = createLive;
