// Shared by TrueCap's pages: the currency picker, prices in the chosen currency, and price alerts.
//
// Everything here is kept in the visitor's own browser (localStorage). Nothing is sent to TrueCap except
// requests for prices. Keys: truecap.cur (currency code), truecap.alerts (the alerts list).
(function () {
  const LS = { get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } } };
  const SYM = { USD: '$', EUR: '€', GBP: '£', JPY: '¥', CNY: 'CN¥', KRW: '₩', INR: '₹', BRL: 'R$', MXN: 'MX$', CAD: 'CA$', AUD: 'A$', NZD: 'NZ$', HKD: 'HK$', SGD: 'S$', CHF: 'CHF ', SEK: 'SEK ', PLN: 'zł ', TRY: '₺', ZAR: 'R ', THB: '฿', IDR: 'Rp ', PHP: '₱' };
  const TC = window.TC = { LS, SYM, fx: null, cur: LS.get('truecap.cur', 'USD') };
  // Rates: US dollars -> each currency (European Central Bank, daily). Cached for an hour.
  TC.loadFx = function () {
    if (TC.fx) return Promise.resolve(TC.fx);
    const c = LS.get('truecap.fxcache', null);
    if (c && Date.now() - c.t < 36e5) { TC.fx = c.fx; return Promise.resolve(TC.fx); }
    return fetch('/api/v1/fx').then((r) => r.json()).then((j) => { TC.fx = { USD: 1, ...(j.data && j.data.rates) }; LS.set('truecap.fxcache', { t: Date.now(), fx: TC.fx }); return TC.fx; }).catch(() => (TC.fx = { USD: 1 }));
  };
  TC.rate = () => (TC.fx && TC.fx[TC.cur]) || 1;
  TC.code = () => (TC.fx && TC.fx[TC.cur] ? TC.cur : 'USD');
  function compact(v) {
    const a = Math.abs(v);
    if (a >= 1e12) return (v / 1e12).toFixed(2) + 'T';
    if (a >= 1e9) return (v / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return (v / 1e6).toFixed(2) + 'M';
    if (a >= 1e3) return (v / 1e3).toFixed(2) + 'K';
    return v.toFixed(2);
  }
  // f: 'p' price, 'c' compact (1.23B), 'b' whole number
  TC.money = function (usd, f = 'p') {
    if (usd == null || !isFinite(usd)) return '—';
    const v = usd * TC.rate(), s = SYM[TC.code()] || TC.code() + ' ', a = Math.abs(v);
    if (f === 'c') return s + compact(v);
    if (f === 'b') return s + Math.round(v).toLocaleString('en-US');
    const d = a >= 1 ? 2 : a >= 0.01 ? 4 : 8;
    return s + v.toLocaleString('en-US', { minimumFractionDigits: Math.min(d, 2), maximumFractionDigits: d });
  };
  TC.paint = function (root = document) {
    root.querySelectorAll('[data-usd]').forEach((el) => { el.textContent = TC.money(Number(el.dataset.usd), el.dataset.f || 'p'); });
  };
  TC.setCur = function (c) { TC.cur = c; LS.set('truecap.cur', c); TC.paint(); document.dispatchEvent(new CustomEvent('tc:cur')); };
  TC.fillPicker = function (sel) {
    if (!sel) return;
    const list = ['USD', ...Object.keys(TC.fx || {}).filter((k) => k !== 'USD').sort()];
    sel.innerHTML = list.map((c) => `<option value="${c}"${c === TC.code() ? ' selected' : ''}>${c}</option>`).join('');
    sel.onchange = () => TC.setCur(sel.value);
  };
  TC.loadFx().then(() => { if (!window.TC_NO_PICKER) TC.fillPicker(document.getElementById('cur')); TC.paint(); });

  // The current page's link in the header.
  if (!window.TC_NO_PICKER) document.querySelectorAll('header nav a').forEach((a) => { const p = a.getAttribute('href'); if (p !== '/' && location.pathname.startsWith(p)) a.classList.add('on'); });

  // ---------- account (optional): keeps the portfolio and alerts on TrueCap's server ----------
  // Signed out: everything stays in this browser only. Signed in: the portfolio, alerts and settings are
  // saved to the account (watched addresses only if the person ticks "Save watched addresses too").
  TC.me = null;
  const api = (method, url, body) => fetch(url, { method, credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-tc': '1' }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ ok: r.ok, status: r.status, j: await r.json().catch(() => ({})) }));
  TC.api = api;
  const key = (kind, x) => kind === 'addresses' ? x.chain + ':' + x.address : JSON.stringify(x);
  const union = (kind, a, b) => { const seen = new Set((a || []).map((x) => key(kind, x))); return [...(a || []), ...(b || []).filter((x) => x && !seen.has(key(kind, x)))]; };
  let pushTimer = null;
  TC.push = function () {
    if (!TC.me) return;
    clearTimeout(pushTimer);
    pushTimer = setTimeout(() => {
      const prefs = TC.me.prefs || {};
      const data = { portfolio: LS.get('truecap.portfolio', []), alerts: LS.get('truecap.alerts', []) };
      if (prefs.syncAddresses) data.addresses = LS.get('truecap.addresses', []);
      api('PUT', '/api/me/data', { data, prefs });
    }, 800);
  };
  TC.setPrefs = function (p) { if (!TC.me) return; TC.me.prefs = { ...(TC.me.prefs || {}), ...p }; TC.push(); };
  TC.signOut = () => api('POST', '/api/auth/logout').then(() => { TC.me = null; location.href = '/account'; });
  TC.loadMe = function () {
    return fetch('/api/me', { credentials: 'same-origin' }).then((r) => (r.ok ? r.json() : null)).catch(() => null).then((me) => {
      TC.me = me;
      if (me) {
        // Combine what's on the account with anything added in this browser while signed out.
        const d = me.data || {};
        const p = union('portfolio', d.portfolio, LS.get('truecap.portfolio', []));
        const a = union('alerts', d.alerts, LS.get('truecap.alerts', []));
        LS.set('truecap.portfolio', p); LS.set('truecap.alerts', a);
        if (me.prefs && me.prefs.syncAddresses) LS.set('truecap.addresses', union('addresses', d.addresses, LS.get('truecap.addresses', [])));
        if (p.length !== (d.portfolio || []).length || a.length !== (d.alerts || []).length) TC.push();
      }
      document.querySelectorAll('[data-account-link]').forEach((el) => { el.textContent = me ? 'Account' : 'Sign in'; el.title = me ? me.email : 'Sign in to keep your portfolio and alerts on any device'; });
      document.dispatchEvent(new CustomEvent('tc:account'));
      return me;
    });
  };
  TC.ready = TC.loadMe();

  // ---------- price alerts ----------
  // Each alert: { id, name, symbol, dir: 'above'|'below', price (US dollars), made }.
  // Checked every minute while any TrueCap page is open. A browser notification if allowed, otherwise a
  // banner on the page. An alert that fires is switched off (kept in the list, marked when).
  TC.alerts = () => LS.get('truecap.alerts', []);
  TC.saveAlerts = (a) => { LS.set('truecap.alerts', a); TC.push(); };
  function banner(text) {
    let b = document.getElementById('tc-alert-banner');
    if (!b) { b = document.createElement('div'); b.id = 'tc-alert-banner'; b.style.cssText = 'position:fixed;left:50%;bottom:18px;transform:translateX(-50%);z-index:9999;background:#111827;color:#fff;padding:12px 16px;border-radius:12px;font:14px/1.4 system-ui,sans-serif;box-shadow:0 8px 30px rgba(0,0,0,.3);max-width:92vw'; document.body.appendChild(b); }
    b.innerHTML = text + ' <a href="/portfolio#alerts" style="color:#f7b500;margin-left:8px">Alerts</a> <button style="margin-left:8px;background:none;border:0;color:#fff;cursor:pointer;font-size:16px" aria-label="Close">×</button>';
    b.querySelector('button').onclick = () => b.remove();
  }
  async function checkAlerts() {
    const list = TC.alerts(), live = list.filter((a) => !a.fired);
    if (!live.length) return;
    try {
      const ids = [...new Set(live.map((a) => a.id))].slice(0, 100).join(',');
      const j = await fetch('/api/v1/coins?limit=100&ids=' + encodeURIComponent(ids)).then((r) => r.json());
      const px = Object.fromEntries((j.data || []).map((c) => [c.id, c.price_usd]));
      let changed = false;
      for (const a of list) {
        const p = px[a.id];
        if (a.fired || !(p > 0)) continue;
        if ((a.dir === 'above' && p >= a.price) || (a.dir === 'below' && p <= a.price)) {
          a.fired = Date.now(); a.firedAt = p; changed = true;
          const msg = `${a.name} is ${a.dir} ${TC.money(a.price)}: now ${TC.money(p)}`;
          if ('Notification' in window && Notification.permission === 'granted') { try { new Notification('TrueCap price alert', { body: msg, icon: '/logo/' + a.id }); } catch { banner(msg); } }
          banner('🔔 ' + msg);
        }
      }
      if (changed) { TC.saveAlerts(list); document.dispatchEvent(new CustomEvent('tc:alerts')); }
    } catch { /* try again next minute */ }
  }
  TC.checkAlerts = checkAlerts;
  setTimeout(checkAlerts, 4000);
  setInterval(checkAlerts, 60e3);
})();
