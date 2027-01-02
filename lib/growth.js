// Pages for finding and buying coins (added Jan 1, 2027):
//   "Where to buy" (on coin pages, from whereToBuy), /how-to-buy/<coin>, /compare/<a>-vs-<b>, /compare,
//   /volume-report (the exchange check's findings, live) and /volume-report/<yyyy-mm> (a month's summary).
// Referral links come from config.referrals and only appear when it is enabled. They are marked as
// sponsored, never change the order of anything (exchanges are always sorted by the trading TrueCap
// counts), and are never shown for an exchange the exchange check leaves out.
'use strict';
const fs = require('fs');
const path = require('path');

// Exchange home pages, used when there's no referral link.
const HOME = {
  binance: 'https://www.binance.com', bybit: 'https://www.bybit.com', okx: 'https://www.okx.com', coinbase: 'https://www.coinbase.com',
  bitget: 'https://www.bitget.com', upbit: 'https://upbit.com', mexc: 'https://www.mexc.com', gate: 'https://www.gate.com', htx: 'https://www.htx.com',
  kucoin: 'https://www.kucoin.com', kraken: 'https://www.kraken.com', cryptocom: 'https://crypto.com/exchange', bitfinex: 'https://www.bitfinex.com',
  bitstamp: 'https://www.bitstamp.net', pionex: 'https://www.pionex.com', bitazza: 'https://bitazza.com', bullish: 'https://www.bullish.com',
  weex: 'https://www.weex.com', biconomy: 'https://www.biconomy.com', hotcoin: 'https://www.hotcoin.com', toobit: 'https://www.toobit.com',
  lbank: 'https://www.lbank.com', digifinex: 'https://www.digifinex.com', ourbit: 'https://www.ourbit.com', whitebit: 'https://whitebit.com',
  xt: 'https://www.xt.com', bithumb: 'https://www.bithumb.com', coinw: 'https://www.coinw.com', nonkyc: 'https://nonkyc.io', poloniex: 'https://poloniex.com',
  bitrue: 'https://www.bitrue.com', bitvavo: 'https://bitvavo.com', btcturk: 'https://www.btcturk.com', coinone: 'https://coinone.co.kr',
  indodax: 'https://indodax.com', bitso: 'https://bitso.com', bitbank: 'https://bitbank.cc', bitkub: 'https://www.bitkub.com', luno: 'https://www.luno.com',
  cexio: 'https://cex.io', backpack: 'https://backpack.exchange', hashkey: 'https://global.hashkey.com', bingx: 'https://bingx.com',
  gemini: 'https://www.gemini.com', binanceus: 'https://www.binance.us', korbit: 'https://www.korbit.co.kr', wazirx: 'https://wazirx.com',
};
// Exchanges that only serve one country (shown so a visitor elsewhere doesn't waste time signing up).
const REGION = { upbit: 'South Korea', bithumb: 'South Korea', coinone: 'South Korea', korbit: 'South Korea', bitkub: 'Thailand', bitazza: 'Thailand',
  btcturk: 'Turkey', indodax: 'Indonesia', bitbank: 'Japan', binanceus: 'United States', wazirx: 'India', bitso: 'Latin America', luno: 'Africa and Asia', bitvavo: 'Europe' };

module.exports = function createGrowth(d) {
  const { config, SITE_URL, DATA_DIR, MOCK, renderPage, send, money, pctHtml, attr } = d;
  const REF = config.referrals || {};
  const SITE = config.siteName || 'TrueCap';
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

  // A referral link (and the perk it gives) for an exchange, or null. Accepts "url" or { url, perk }.
  function referral(keyOrName, campaign) {
    if (!REF.enabled) return null;
    const ex = REF.exchanges || {};
    const r = ex[keyOrName] || ex[norm(keyOrName)];
    if (!r) return null;
    if (typeof r === 'string') return { url: r, perk: null };
    if (!r.url) return null;
    let url = r.url;
    if (r.tag && campaign) url += (url.includes('?') ? '&' : '?') + 'source=truecap&campaign=' + encodeURIComponent(campaign);
    return { url, perk: r.perk || null };
  }

  // ---------- Where to buy ----------
  // The coin's markets on exchanges that pass the exchange check, biggest first, grouped by exchange.
  function whereToBuy(id, campaign = 'where-to-buy') {
    const out = { exchanges: [], dex: [] };
    if (id === 'xbt') {
      const x = d.xbtSnapshot() || {};
      const by = {};
      for (const m of x.markets || []) {
        if (m.skipLabel === 'Paused' || m.paused) continue; // a paused market (e.g. an exchange breach) isn't a place to buy
        const e = by[m.exchange] || (by[m.exchange] = { key: norm(m.exchange), name: m.exchange, volume: 0, pairs: [], home: m.url || null });
        e.volume += m.volumeUsd || 0; if (!e.pairs.includes(m.pair)) e.pairs.push(m.pair);
      }
      out.exchanges = Object.values(by).sort((a, b) => b.volume - a.volume);
    } else {
      const c = d.findCoin(id);
      if (!c) return out;
      const v = d.volume();
      const key = d.ruleKey(c), sym = String(c.origSymbol || c.symbol || '').toUpperCase();
      const skips = d.volumeSkips(), ps = d.pairSkips(), names = d.exchangeNames();
      const mk = (v && v.markets && v.markets[c.id]) || [];
      for (const [k, usd] of Object.entries((v && v.coinExchanges && v.coinExchanges[key]) || {})) {
        if (skips[k] || (ps[k] && ps[k][sym]) || usd < 1000) continue;
        const name = names[k] || k;
        const pairs = mk.filter((m) => m.exchange === name).sort((a, b) => b.volumeUsd - a.volumeUsd).map((m) => m.pair);
        out.exchanges.push({ key: k, name, volume: usd, pairs: pairs.slice(0, 4), home: HOME[k] || null, region: REGION[k] || null });
      }
      out.exchanges.sort((a, b) => b.volume - a.volume);
      const dv = d.dexVolume();
      const seen = {};
      for (const p of (dv && dv.pools && dv.pools[c.id]) || []) { const n = p.dex; if (!n) continue; seen[n] = (seen[n] || 0) + (p.volumeUsd || 0); }
      out.dex = Object.entries(seen).map(([name, volume]) => ({ name, volume })).sort((a, b) => b.volume - a.volume).slice(0, 5);
    }
    const noId = new Set(((config.exchangeNotes || {}).noId || []).map(norm));
    for (const e of out.exchanges) if (noId.has(e.key) || noId.has(norm(e.name))) e.noId = true;
    out.custody = CUSTODY;
    { const r = id === 'xbt' ? rowOf('xbt') : rowOf(id); if (r) { const n = noAccount(r); out.noAccount = n.p2p.length + n.swaps.length > 0 || id === 'xbt'; } }
    for (const e of out.exchanges) { const r = referral(e.key, campaign) || referral(e.name, campaign); if (r) { e.url = r.url; e.perk = r.perk; e.sponsored = true; } else e.url = e.home; }
    out.disclosure = out.exchanges.some((e) => e.sponsored) ? `Some links are referral links: ${SITE} may earn a fee if you sign up${out.exchanges.some((e) => e.perk) ? ', and some give you a discount' : ''}. They never change the order, which is by real trading volume.` : null;
    return out;
  }

  // Shown wherever exchanges are listed (asked for on Jan 1, 2027).
  const CUSTODY = 'Exchanges hold your coins for you, including ones that don\'t ask for ID. Withdraw to a wallet where you control the keys as soon as you can. Not your keys, not your coins.';

  // ---------- helpers ----------
  const rowOf = (slug) => d.convFind(String(slug || '').toLowerCase());
  const slugOf = (r) => { const s = String(r.symbol || '').toLowerCase(); const all = d.listedNow(); return s && all.filter((k) => String(k.symbol || '').toLowerCase() === s).length === 1 ? s : r.id; };
  const coinUrl = (r) => (r.id === 'xbt' ? '/xbt' : '/coin/' + r.id);
  const decKey = (r) => (r.id === 'xbt' ? (config.xbt && config.xbt.id) || 'bitcoin-blake2b' : r.id);
  const esc = attr;
  const num = (v, dp = 0) => (v == null || !isFinite(v) ? '—' : Number(v).toLocaleString('en-US', { maximumFractionDigits: dp }));

  // ---------- Buy without an exchange account (config.noAccount) ----------
  function noAccount(r) {
    const N = config.noAccount || {}, id = r.id;
    const isPow = id === 'xbt' || d.isPow(decKey(r));
    const fits = (x) => Array.isArray(x.coins) ? x.coins.includes(id) : x.coins === 'many' && id !== 'xbt' && !d.isStable(id) && ((r.rank || 1e9) <= (N.swapsMaxRank || 150) || isPow);
    return { p2p: (N.p2p || []).filter(fits), swaps: (N.swaps || []).filter(fits) };
  }
  function noAccountHtml(r, sym, w) {
    const n = noAccount(r), isX = r.id === 'xbt';
    const item = (x) => `<li><a href="${esc(x.ref || x.url)}" target="_blank" rel="${x.ref ? 'sponsored ' : ''}noopener"><b>${esc(x.name)}</b></a>${x.ref ? ' <small class="muted">(referral link)</small>' : ''}: ${esc(x.how)}${x.notUS ? ' <i>Not available in the US.</i>' : ''}${x.caution ? ` <b>${esc(x.caution)}</b>` : ''}</li>`;
    let inner = '';
    if (n.p2p.length) inner += `<h3>From another person (you keep your own coins)</h3><p>A marketplace connects you with a seller, and the coins wait in escrow until they confirm your payment. You never hand your coins to a company, and there's no ID check. It takes longer than an exchange, and prices are usually a little higher.</p><ul>${n.p2p.map(item).join('')}</ul>`;
    if (isX) {
      const sw = w.exchanges.filter((e) => !/nonkyc|safetrade/i.test(e.name));
      if (sw.length) inner += `<h3>Swap services for XBT</h3><p>Send another coin (such as SPM) and get XBT back to your own wallet, with no account: ${sw.map((e) => `<a href="${esc(e.url || e.home || '#')}" target="_blank" rel="${e.sponsored ? 'sponsored ' : ''}noopener"><b>${esc(e.name)}</b></a>`).join(', ')}. The big general swap services don't list XBT yet.</p>`;
    } else if (n.swaps.length) inner += `<h3>Instant swap services</h3><p>Already own another coin? Send it to a swap service and get ${esc(sym)} back to your own wallet in minutes, with no account. These services list hundreds of coins, so they very likely have ${esc(sym)}, but check before you send. They hold your coins for the few minutes a swap takes, and occasionally stop a swap for checks, so start with a small amount.</p><ul>${n.swaps.map(item).join('')}</ul>`;
    if (!inner) return '';
    return `<h2 id="no-account">Buy without an exchange account</h2>${inner}<p class="muted" style="font-size:13px">${SITE} doesn't count trading on these services, and listing one isn't an endorsement: they're independent, and things change. Check recent news before using one. Whichever way you buy, make sure the coins end up in a wallet where you control the keys.</p>`;
  }

  // ---------- /how-to-buy/<coin> ----------
  function serveHowToBuy(res, slug) {
    const r = rowOf(slug);
    if (!r) return send(res, 404, 'Coin not found. Try /how-to-buy/xbt', 'text/plain');
    const canon = slugOf(r);
    if (canon !== String(slug).toLowerCase()) { res.writeHead(301, { location: '/how-to-buy/' + canon }); return res.end(); }
    const w = whereToBuy(r.id === 'xbt' ? 'xbt' : r.id, 'how-to-buy'), sym = String(r.symbol).toUpperCase(), isX = r.id === 'xbt';
    const top = w.exchanges.slice(0, 12).concat(w.exchanges.slice(12).filter((e) => e.noId)); // no-ID exchanges always listed, after the top 12
    const link = (e) => e.url ? `<a href="${esc(e.url)}" target="_blank" rel="${e.sponsored ? 'sponsored ' : ''}noopener"><b>${esc(e.name)}</b></a>${e.sponsored ? ' <small class="muted">(referral link)</small>' : ''}` : `<b>${esc(e.name)}</b>`;
    const table = top.length ? `<div class="tw"><table><thead><tr><th>#</th><th class="l">Exchange</th><th class="l">Pairs</th><th>Trading (24h)</th><th class="l">Notes</th></tr></thead><tbody>${top.map((e) => `<tr><td>${w.exchanges.indexOf(e) + 1}</td><td class="l">${link(e)}</td><td class="l">${esc(e.pairs.join(', ') || '—')}</td><td>${money(e.volume, 'c')}</td><td class="l" style="white-space:normal">${[e.noId ? '<b>No ID needed</b>' : '', e.perk ? `<b>Perk:</b> ${esc(e.perk)}` : '', e.region ? `Serves ${esc(e.region)}` : ''].filter(Boolean).join(' · ') || '<span class="muted">—</span>'}</td></tr>`).join('')}</tbody></table></div>`
      : `<p class="box">${SITE} doesn't see ${esc(sym)} trading on any of the exchanges it reads right now.</p>`;
    const dex = w.dex.length ? `<h2>On decentralized exchanges</h2><p>You can also swap for ${esc(sym)} from your own wallet, without an account, on ${w.dex.map((x) => `<b>${esc(x.name)}</b> (${money(x.volume, 'c')} in 24h)`).join(', ')}. Check the token's contract address on the <a href="${coinUrl(r)}">${esc(r.name)} page</a> before swapping: look-alike tokens are common.</p>` : '';
    let wallets = '';
    if (isX) {
      const res0 = (d.xbtSnapshot() || {}).resources || {};
      const ws = ((res0.sections || []).find((s) => /wallet/i.test(s.title)) || {}).items || [];
      wallets = `<h2>Get an XBT wallet first</h2>${ws.length ? `<ul>${ws.slice(0, 6).map((x) => `<li><a href="${esc(x.url)}" target="_blank" rel="noopener"><b>${esc(x.name)}</b></a>${x.note || x.desc ? ': ' + esc(x.note || x.desc) : ''}</li>`).join('')}</ul>` : ''}${(res0.safety || []).length ? `<div class="box"><b>Before you start</b><ul>${res0.safety.map((s) => `<li>${esc(s)}</li>`).join('')}</ul></div>` : ''}
        <p>Already hold SPM (the SHA-256 chain, which some sites call BTC)? Swap services on the list above, such as Kiloexchange and LazSwap, trade XBT for SPM directly.</p>`;
    }
    const steps = `<h2>Step by step</h2><ol>
      <li><b>Pick an exchange</b> from the list above. It's sorted by real trading volume: a busier market usually means a fairer price. Check the exchange serves your country.</li>
      <li><b>Open an account</b>. Most exchanges ask for ID (KYC) before you can deposit money${isX ? '; NonKYC does not' : ''}.</li>
      <li><b>Deposit</b> money or a coin you already own (most markets are against USDT, a dollar stablecoin).</li>
      <li><b>Buy ${esc(sym)}</b> on the ${esc((top[0] && top[0].pairs[0]) || sym + '/USDT')} market. A limit order lets you choose your price.</li>
      <li><b>Withdraw it to your own wallet right away</b>, one where you hold the keys (the recovery words). Until you do, the exchange holds your coins, and they can be lost if it's hacked, freezes withdrawals or shuts down. Not your keys, not your coins.</li></ol>`;
    const p = r.price_usd;
    const faq = [
      [`Where is the best place to buy ${sym}?`, top.length ? `By real trading volume, the biggest ${sym} markets are on ${top.slice(0, 3).map((e) => e.name).join(', ')}. ${SITE} leaves out exchanges whose reported trading is far higher than their order books could support.` : `${SITE} doesn't see ${sym} trading on the exchanges it reads right now.`],
      [`How much is ${sym} today?`, `${r.name} (${sym}) is about $${num(p, p >= 1 ? 2 : 6)} right now, with a market cap of $${num(r.market_cap_usd)}.`],
      [`Can I buy ${sym} without ID?`, top.some((e) => e.noId) ? `Yes: ${top.filter((e) => e.noId).map((e) => e.name).join(' and ')} ${top.filter((e) => e.noId).length > 1 ? 'don\'t' : 'doesn\'t'} ask for ID${isX ? ', and neither do the XBT swap services' : ''}. ${w.dex.length ? 'Decentralized exchanges, listed above, don\'t either. ' : ''}Exchanges without ID checks still hold your coins for you, so withdraw to your own wallet.` : (w.dex.length ? 'Decentralized exchanges, listed above, don\'t ask for ID: you swap from your own wallet. Most other exchanges do.' : 'Most exchanges ask for ID before you can deposit money.')],
      ['Is it safe to keep it on the exchange?', 'It\'s safer not to. An exchange holds your coins for you, and if it\'s hacked, freezes withdrawals or shuts down, they can be lost. Withdraw to a wallet where you control the keys. Not your keys, not your coins.'],
    ];
    const body = `<h1>How to buy ${esc(r.name)} (${esc(sym)})</h1>
      <p class="lead">${esc(r.name)} is ${money(p)} (${pctHtml(r.change_24h_pct)} in 24h). Here's where it really trades, ranked by the trading ${SITE} can verify, and how to buy it safely.</p>
      ${wallets}
      <h2>Where to buy ${esc(sym)}</h2>${table}
      <div class="box"><b>Not your keys, not your coins.</b> Every exchange on this list holds your coins for you (it's custodial), including ones that don't ask for ID. If it's hacked, freezes withdrawals or shuts down, coins left there can be lost. Withdraw to a wallet where you control the keys as soon as your purchase goes through.</div>
      ${w.disclosure ? `<p class="muted" style="font-size:13px">${esc(w.disclosure)}</p>` : ''}
      <p class="muted" style="font-size:13px">Exchanges ${SITE}'s exchange check leaves out for inflated volume aren't listed here. <a href="/volume-report">See which and why</a>.</p>
      ${dex}${noAccountHtml(r, sym, w)}${steps}
      <h2>Questions</h2>${faq.map(([q, a]) => `<h3>${esc(q)}</h3><p>${esc(a)}</p>`).join('')}
      <p><a href="${coinUrl(r)}">${esc(r.name)} price, chart and details</a> · <a href="/compare">Compare ${esc(sym)} with another coin</a> · <a href="/convert/${esc(slugOf(r))}-to-usd">${esc(sym)} to USD</a></p>
      <p class="muted" style="font-size:13px">Not financial advice.</p>`;
    renderPage(res, { title: `How to buy ${r.name} (${sym}): where it really trades | ${SITE}`, description: `Where to buy ${r.name} (${sym}), ranked by real trading volume${top.length ? `: ${top.slice(0, 3).map((e) => e.name).join(', ')}` : ''}. Step by step, with the exchanges that inflate volume left out.`,
      path: '/how-to-buy/' + canon, body, foot: w.disclosure ? ' · ' + w.disclosure : '',
      jsonld: { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: faq.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })) } });
  }

  // ---------- /compare/<a>-vs-<b> ----------
  function compareRow(r) {
    const dc = (d.decentralization().coins || {})[decKey(r)] || null;
    const info = d.coinInfo(decKey(r)) || {};
    return { r, dc, launched: info.launched || null, cats: d.coinCats(decKey(r)) };
  }
  function serveCompare(res, pair) {
    if (!pair) return serveCompareIndex(res);
    const m = String(pair).toLowerCase().match(/^([a-z0-9._-]+?)-vs-([a-z0-9._-]+)$/);
    const a = m && rowOf(m[1]), b = m && rowOf(m[2]);
    if (!a || !b || a.id === b.id) return send(res, 404, 'Use /compare/<coin>-vs-<coin>, for example /compare/xbt-vs-spm', 'text/plain');
    // One address per pair: XBT first, otherwise the bigger coin first.
    const [x, y] = a.id === 'xbt' || (b.id !== 'xbt' && (a.rank || 1e9) <= (b.rank || 1e9)) ? [a, b] : [b, a];
    const canon = `${slugOf(x)}-vs-${slugOf(y)}`;
    if (canon !== String(pair).toLowerCase()) { res.writeHead(301, { location: '/compare/' + canon }); return res.end(); }
    const A = compareRow(x), B = compareRow(y), sx = String(x.symbol).toUpperCase(), sy = String(y.symbol).toUpperCase();
    const decW = d.decentralization().labels || {};
    const rows = [
      ['Price', money(x.price_usd), money(y.price_usd)],
      ['Change (24h)', pctHtml(x.change_24h_pct), pctHtml(y.change_24h_pct)],
      ['Change (7d)', pctHtml(x.change_7d_pct), pctHtml(y.change_7d_pct)],
      ['Market cap', money(x.market_cap_usd, 'c'), money(y.market_cap_usd, 'c')],
      ['Rank', '#' + (x.rank || '—'), '#' + (y.rank || '—')],
      ['Trading (24h)', money(x.volume_24h_usd, 'c'), money(y.volume_24h_usd, 'c')],
      ['Circulating supply', num(x.circulating_supply) + ' ' + esc(sx), num(y.circulating_supply) + ' ' + esc(sy)],
      ['Maximum supply', x.max_supply ? num(x.max_supply) : 'No limit', y.max_supply ? num(y.max_supply) : 'No limit'],
      ['Mined or issued so far', x.max_supply ? num(x.circulating_supply / x.max_supply * 100, 1) + '%' : '—', y.max_supply ? num(y.circulating_supply / y.max_supply * 100, 1) + '%' : '—'],
      ...(A.launched || B.launched ? [['Launched', esc(A.launched || '—'), esc(B.launched || '—')]] : []),
      ['Categories', esc(A.cats.slice(0, 4).join(', ') || '—'), esc(B.cats.slice(0, 4).join(', ') || '—')],
      ['<b>Decentralization score</b>', A.dc ? `<b>${A.dc.total}/100</b>` : '<span class="muted">Not scored</span>', B.dc ? `<b>${B.dc.total}/100</b>` : '<span class="muted">Not scored</span>'],
    ];
    const parts = Object.keys((A.dc && A.dc.scores) || (B.dc && B.dc.scores) || {});
    for (const k of parts) rows.push([`&nbsp;&nbsp;${esc(decW[k] || k)}`, A.dc ? A.dc.scores[k] : '—', B.dc ? B.dc.scores[k] : '—']);
    const ratio = x.market_cap_usd && y.market_cap_usd ? x.market_cap_usd / y.market_cap_usd : null;
    const lines = [];
    if (ratio) lines.push(`${x.name}'s market cap is ${ratio >= 1 ? num(ratio, ratio < 10 ? 1 : 0) + ' times' : num(1 / ratio, 1 / ratio < 10 ? 1 : 0) + ' times smaller than'} ${ratio >= 1 ? y.name + "'s" : y.name + "'s"}.`);
    if (ratio && y.circulating_supply) lines.push(`At ${x.name}'s market cap, ${sy} would be about $${num(x.market_cap_usd / y.circulating_supply, 2)} each.`);
    if (A.dc && B.dc) lines.push(A.dc.total === B.dc.total ? 'Both have the same decentralization score.' : `${A.dc.total > B.dc.total ? x.name : y.name} scores higher on decentralization (${Math.max(A.dc.total, B.dc.total)} against ${Math.min(A.dc.total, B.dc.total)}).`);
    const noteRows = (R, name) => R.dc ? `<h3>${esc(name)}</h3><ul>${Object.entries(R.dc.notes || {}).map(([k, t]) => `<li><b>${esc(decW[k] || k)} (${R.dc.scores[k]}):</b> ${esc(t)}</li>`).join('')}</ul>` : '';
    const body = `<h1>${esc(x.name)} (${esc(sx)}) vs ${esc(y.name)} (${esc(sy)})</h1>
      <p class="lead">Price, market cap, supply, trading and decentralization side by side, updated live.</p>
      ${lines.length ? `<div class="box">${lines.map((l) => esc(l)).join(' ')}</div>` : ''}
      <div class="tw"><table style="table-layout:fixed"><thead><tr><th class="l" style="width:34%"></th><th><a href="${coinUrl(x)}">${esc(x.name)}</a></th><th><a href="${coinUrl(y)}">${esc(y.name)}</a></th></tr></thead><tbody>${rows.map(([l, p, q]) => `<tr><td class="l" style="white-space:normal">${l}</td><td style="white-space:normal">${p}</td><td style="white-space:normal">${q}</td></tr>`).join('')}</tbody></table></div>
      <p class="muted" style="font-size:13px">Market caps use each coin's full on-chain supply. Trading is ${SITE}'s own count, with inflated exchanges left out. <a href="/how-it-works">How it works</a></p>
      ${A.dc || B.dc ? `<h2>Decentralization, in detail</h2>${noteRows(A, x.name)}${noteRows(B, y.name)}<p><a href="/decentralization">How the score works, and all scored coins</a></p>` : ''}
      <h2>Buy either</h2><p><a href="/how-to-buy/${esc(slugOf(x))}">How to buy ${esc(sx)}</a> · <a href="/how-to-buy/${esc(slugOf(y))}">How to buy ${esc(sy)}</a> · <a href="/convert/${esc(slugOf(x))}-to-usd">${esc(sx)} to USD</a></p>
      <h2>More comparisons</h2><p>${popularPairs().filter((p) => p.includes(slugOf(x)) && p !== canon).slice(0, 8).map((p) => `<a href="/compare/${esc(p)}">${esc(p.replace('-vs-', ' vs ').toUpperCase())}</a>`).join(' · ')} · <a href="/compare">Compare any two</a></p>`;
    renderPage(res, { title: `${x.name} vs ${y.name} (${sx} vs ${sy}): market cap, supply, decentralization | ${SITE}`,
      description: `${x.name} (${sx}) vs ${y.name} (${sy}) compared: price, market cap, supply, real trading volume and decentralization score, updated live.`, path: '/compare/' + canon, body });
  }
  function popularPairs() {
    const all = d.listedNow().filter((r) => !d.isStable(r.id)), xbt = all.find((r) => r.id === 'xbt');
    const pow = all.filter((r) => r.id === 'xbt' || d.isPow(decKey(r))).slice(0, 14);
    const top = all.slice(0, 12);
    const out = new Set(), add = (a, b) => { if (!a || !b || a.id === b.id) return; const [x, y] = a.id === 'xbt' || (b.id !== 'xbt' && (a.rank || 1e9) <= (b.rank || 1e9)) ? [a, b] : [b, a]; out.add(`${slugOf(x)}-vs-${slugOf(y)}`); };
    for (const r of [...pow, ...top]) add(xbt, r);
    for (let i = 0; i < top.length; i++) for (let j = i + 1; j < top.length; j++) add(top[i], top[j]);
    for (let i = 0; i < pow.length; i++) for (let j = i + 1; j < pow.length; j++) add(pow[i], pow[j]);
    return [...out];
  }
  function serveCompareIndex(res) {
    const all = d.listedNow();
    const opts = all.slice(0, 400).map((r) => `<option value="${esc(slugOf(r))}">${esc(r.name)} (${esc(String(r.symbol).toUpperCase())})</option>`).join('');
    const body = `<h1>Compare two cryptocurrencies</h1><p class="lead">Price, market cap, supply, real trading volume and decentralization side by side.</p>
      <p><select class="f" id="ca">${opts}</select> vs <select class="f" id="cb">${opts}</select> <button class="btn pri" id="cgo" type="button">Compare</button></p>
      <h2>Popular comparisons</h2><p>${popularPairs().slice(0, 60).map((p) => `<a href="/compare/${esc(p)}">${esc(p.replace('-vs-', ' vs ').toUpperCase())}</a>`).join(' · ')}</p>`;
    const script = `<script>(function(){var a=document.getElementById('ca'),b=document.getElementById('cb');a.value='xbt';b.value='spm';if(!b.value)b.selectedIndex=1;document.getElementById('cgo').onclick=function(){if(a.value===b.value)return;location.href='/compare/'+a.value+'-vs-'+b.value;};})();</script>`;
    renderPage(res, { title: `Compare cryptocurrencies side by side | ${SITE}`, description: 'Compare any two cryptocurrencies: price, market cap, supply, real trading volume and decentralization score.', path: '/compare', body, script });
  }

  // ---------- volume report ----------
  const REP_FILE = path.join(DATA_DIR, MOCK ? 'volume-report-mock.json' : 'volume-report.json');
  let repStore = null;
  try { repStore = JSON.parse(fs.readFileSync(REP_FILE, 'utf8')); } catch { repStore = { days: {} }; }
  function volumeReport() {
    const rep = d.depthReport(d.trusted ? d.trusted() : undefined), v = d.volume(), skips = d.volumeSkips(), ps = d.pairSkips(), names = d.exchangeNames();
    if (!rep || !v) return null;
    const byKey = Object.fromEntries((v.exchanges || []).map((e) => [e.key, e]));
    const chks = d.exchangeChecks ? d.exchangeChecks() : {};
    const exchanges = Object.entries(skips).map(([k, why]) => {
      const c = chks[k] || {};
      return { key: k, name: names[k] || k, reportedUsd: c.reported || (byKey[k] && byKey[k].reported) || null, reservesUsd: c.reserves || null, ratio: c.reserves && c.ratio != null ? +c.ratio.toFixed(c.ratio >= 10 ? 0 : 1) : null, limit: c.limit ?? null,
        visits: c.visits || null, perVisit: c.perVisit != null ? Math.round(c.perVisit) : null, byHand: /^left out by hand/.test(why), why: why.replace(/^left out by hand: /, '').replace(/ \((reserves|traffic) check\)$/, '') };
    }).sort((a, b) => (b.ratio || 0) - (a.ratio || 0) || (b.reportedUsd || 0) - (a.reportedUsd || 0));
    const markets = [];
    for (const [k, m] of Object.entries(ps)) {
      const e = (rep.exchanges || []).find((x) => x.key === k) || {};
      for (const sym of Object.keys(m)) {
        const row = (e.coins || {})[sym] || {}, typ = rep.typicalTurnover && rep.typicalTurnover[sym];
        markets.push({ key: k, exchange: names[k] || k, coin: sym, reportedUsd: row.reportedUsd || null, depthUsd: row.depthUsd || null, multiple: typ && row.turnover ? +(row.turnover / typ).toFixed(1) : null });
      }
    }
    markets.sort((a, b) => (b.multiple || 0) - (a.multiple || 0));
    const counted = (v.exchanges || []).reduce((t, e) => t + (skips[e.key] ? 0 : e.volume || 0), 0);
    const leftEx = exchanges.reduce((t, e) => t + (e.reportedUsd || 0), 0), leftMk = markets.reduce((t, m) => t + (m.reportedUsd || 0), 0);
    const out = { at: new Date().toISOString(), checked: (rep.exchanges || []).length, exchanges, markets, countedUsd: counted, leftExchangesUsd: leftEx, leftMarketsUsd: leftMk };
    // Keep one summary a day (the last of the day) for the monthly pages.
    const day = out.at.slice(0, 10);
    if (exchanges.length || markets.length) {
      repStore.days[day] = { exchanges: exchanges.map((e) => ({ key: e.key, name: e.name, ratio: e.ratio, reservesUsd: e.reservesUsd, reportedUsd: e.reportedUsd, byHand: e.byHand })), markets: markets.map((m) => ({ key: m.key, exchange: m.exchange, coin: m.coin, multiple: m.multiple, reportedUsd: m.reportedUsd })), countedUsd: counted, leftUsd: leftEx + leftMk };
      const keys = Object.keys(repStore.days).sort(); while (keys.length > 800) delete repStore.days[keys.shift()];
      if (!repStore.savedAt || Date.now() - repStore.savedAt > 30 * 60e3) { repStore.savedAt = Date.now(); try { fs.writeFileSync(REP_FILE, JSON.stringify(repStore)); } catch { /* disk */ } }
    }
    return out;
  }
  const months = () => [...new Set(Object.keys(repStore.days).map((k) => k.slice(0, 7)))].sort().reverse();
  const monthName = (ym) => new Date(ym + '-15T00:00:00Z').toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  function monthSummary(ym) {
    const days = Object.entries(repStore.days).filter(([k]) => k.startsWith(ym)).map(([, v]) => v);
    if (!days.length) return null;
    const med = (a) => { const b = a.filter((x) => x != null).sort((p, q) => p - q); return b.length ? b[Math.floor(b.length / 2)] : null; };
    const ex = {}, mk = {};
    for (const dd of days) {
      for (const e of dd.exchanges) { const r = ex[e.key] || (ex[e.key] = { name: e.name, days: 0, mult: [], rep: [], res: [], byHand: e.byHand }); r.days++; r.mult.push(e.ratio ?? null); r.rep.push(e.reportedUsd); r.res.push(e.reservesUsd ?? null); }
      for (const m of dd.markets) { const k = m.key + '|' + m.coin; const r = mk[k] || (mk[k] = { exchange: m.exchange, coin: m.coin, days: 0, mult: [], rep: [] }); r.days++; r.mult.push(m.multiple); r.rep.push(m.reportedUsd); }
    }
    const fin = (o) => Object.values(o).map((r) => ({ ...r, multiple: med(r.mult), reportedUsd: med(r.rep), reservesUsd: r.res ? med(r.res) : null })).sort((a, b) => b.days - a.days || (b.multiple || 0) - (a.multiple || 0));
    return { days: days.length, exchanges: fin(ex), markets: fin(mk), leftUsd: med(days.map((x) => x.leftUsd)), countedUsd: med(days.map((x) => x.countedUsd)) };
  }
  function serveVolumeReport(res, ym) {
    const x = (d.xLabel || 'times');
    if (ym) {
      const s = monthSummary(ym);
      if (!s) return send(res, 404, 'No report for that month yet.', 'text/plain');
      const body = `<h1>Fake volume report: ${esc(monthName(ym))}</h1>
        <p class="lead">Which exchanges reported far more trading than their order books could support, how often, and by how much. From ${SITE}'s exchange check, recorded on ${s.days} day${s.days === 1 ? '' : 's'} this month.</p>
        <div><div class="card"><span class="muted">Typical day: trading counted</span><b>${money(s.countedUsd, 'c')}</b></div><div class="card"><span class="muted">Typical day: reported trading left out</span><b>${money(s.leftUsd, 'c')}</b></div></div>
        <h2>Exchanges left out</h2>${s.exchanges.length ? `<div class="tw"><table><thead><tr><th class="l">Exchange</th><th>Days left out</th><th>Reported trading (typical day)</th><th>Reserves</th><th>Trading ÷ reserves</th></tr></thead><tbody>${s.exchanges.map((e) => `<tr><td class="l"><b>${esc(e.name)}</b>${e.byHand ? ' <small>(by hand)</small>' : ''}</td><td>${e.days} of ${s.days}</td><td>${money(e.reportedUsd, 'c')}</td><td>${e.reservesUsd ? money(e.reservesUsd, 'c') : '—'}</td><td>${e.multiple != null && !e.byHand ? e.multiple + '×' : '—'}</td></tr>`).join('')}</tbody></table></div>` : '<p>None.</p>'}
        <h2>Single markets left out</h2><p class="muted" style="font-size:14px">Exchanges that look normal overall but report one coin's trading far out of line with its order book.</p>${s.markets.length ? `<div class="tw"><table><thead><tr><th class="l">Exchange</th><th class="l">Coin</th><th>Days left out</th><th>Trading vs order books</th><th>Reported trading (typical day)</th></tr></thead><tbody>${s.markets.map((m) => `<tr><td class="l"><b>${esc(m.exchange)}</b></td><td class="l">${esc(m.coin)}</td><td>${m.days} of ${s.days}</td><td>${m.multiple != null ? m.multiple + '×' : '—'}</td><td>${money(m.reportedUsd, 'c')}</td></tr>`).join('')}</tbody></table></div>` : '<p>None.</p>'}
        ${method()}<p><a href="/volume-report">Today's report</a>${months().filter((k) => k !== ym).map((k) => ` · <a href="/volume-report/${k}">${esc(monthName(k))}</a>`).join('')}</p>`;
      return renderPage(res, { title: `Fake crypto volume report, ${monthName(ym)} | ${SITE}`, description: `Which crypto exchanges reported far more trading than their order books could support in ${monthName(ym)}, and by how much.`, path: '/volume-report/' + ym, body });
    }
    const r = volumeReport();
    if (!r) return renderPage(res, { title: `Fake crypto volume report | ${SITE}`, description: 'Which crypto exchanges report more trading than their order books could support.', path: '/volume-report', body: '<h1>Fake volume report</h1><p>The exchange check hasn\'t run yet since the last restart. Try again in half an hour.</p>' });
    const body = `<h1>Fake volume report</h1>
      <p class="lead">Many exchanges report trading that can't be real. ${SITE} checks every exchange it reads in two ways: its reported trading against its reserves (an exchange can't honestly trade many times everything it holds every day), and each coin's trading against the orders waiting on its books. Exchanges and markets that fail are left out of ${SITE}'s prices and volume. Here's what the checks find right now.</p>
      <div><div class="card"><span class="muted">Trading counted (24h)</span><b>${money(r.countedUsd, 'c')}</b></div><div class="card"><span class="muted">Reported trading left out</span><b>${money(r.leftExchangesUsd + r.leftMarketsUsd, 'c')}</b></div><div class="card"><span class="muted">Exchanges checked</span><b>${r.checked}</b></div></div>
      <h2>Exchanges left out (${r.exchanges.length})</h2><p class="muted" style="font-size:14px">An exchange can't honestly trade many times everything it holds every day. These report more daily trading than their reserves allow (over ${config.reserves && config.reserves.maxTimes || 1}× their reserves; ${config.reserves && config.reserves.thinMaxTimes || 20}× where DefiLlama tracks under $${((config.reserves && config.reserves.thinUsd) || 25e6) / 1e6}M, since that figure is probably incomplete), or, with no published reserves, far more trading than their website traffic could explain.</p>${r.exchanges.length ? `<div class="tw"><table><thead><tr><th class="l">Exchange</th><th>Reported trading (24h)</th><th title="The coins in its known wallets, from DefiLlama">Reserves</th><th>Trading ÷ reserves</th><th class="l">Why</th></tr></thead><tbody>${r.exchanges.map((e) => `<tr><td class="l"><b>${esc(e.name)}</b>${e.byHand ? ' <small>(by hand)</small>' : ''}</td><td>${money(e.reportedUsd, 'c')}</td><td>${e.reservesUsd ? money(e.reservesUsd, 'c') : '<span class="muted">not published</span>'}</td><td>${e.ratio != null ? `<b class="down">${e.ratio}×</b> <small class="muted">(limit ${e.limit}×)</small>` : '—'}</td><td class="l" style="white-space:normal"><small>${e.ratio != null ? (e.ratio > e.limit * 10 ? 'Far beyond its reserves' : 'Over its reserves limit') : esc(e.why)}</small></td></tr>`).join('')}</tbody></table></div>` : '<p>None right now.</p>'}
      <h2>Single markets left out (${r.markets.length})</h2><p class="muted" style="font-size:14px">Exchanges that look normal overall but report one coin's trading far out of line with its order book: more than ${config.volume && config.volume.suspectPairTurnover || 10} times the typical exchange for that coin, with at least $5 million a day. The rest of the exchange still counts.</p>${r.markets.length ? `<div class="tw"><table><thead><tr><th class="l">Exchange</th><th class="l">Coin</th><th>Trading vs order books</th><th>Reported trading (24h)</th><th>Orders near the price</th></tr></thead><tbody>${r.markets.map((m) => `<tr><td class="l"><b>${esc(m.exchange)}</b></td><td class="l">${esc(m.coin)}</td><td>${m.multiple != null ? `<b class="down">${m.multiple}×</b>` : '—'}</td><td>${money(m.reportedUsd, 'c')}</td><td>${money(m.depthUsd, 'c')}</td></tr>`).join('')}</tbody></table></div>` : '<p>None right now.</p>'}
      ${method()}
      ${months().length ? `<h2>Monthly reports</h2><p>${months().map((k) => `<a href="/volume-report/${k}">${esc(monthName(k))}</a>`).join(' · ')}</p>` : ''}
      <p><a href="/exchanges">All exchanges ranked by real volume</a></p>`;
    renderPage(res, { title: `Fake crypto volume report: exchanges inflating their trading | ${SITE}`, description: `Which crypto exchanges report far more trading than their reserves or order books could support, updated every 30 minutes. ${r.exchanges.length} exchanges and ${r.markets.length} single markets left out right now.`, path: '/volume-report', body,
      jsonld: { '@context': 'https://schema.org', '@type': 'Dataset', name: 'Fake crypto volume report', description: 'Crypto exchanges whose reported trading is far higher than their reserves or order books could support.', url: SITE_URL + '/volume-report', creator: { '@type': 'Organization', name: SITE, url: SITE_URL }, dateModified: r.at } });
  }
  const method = () => `<h2>How the checks work</h2><ul><li><b>Reserves check (whole exchanges):</b> ${SITE} reads each exchange's reserves (the coins in its known wallets) from <a href="https://defillama.com/cexs" rel="noopener" target="_blank">DefiLlama</a> every 6 hours and divides the exchange's reported 24-hour trading by them. The biggest, best-known exchanges trade well under half their reserves a day. More than ${config.reserves && config.reserves.maxTimes || 1}× is left out (${config.reserves && config.reserves.thinMaxTimes || 20}× where DefiLlama tracks less than $${((config.reserves && config.reserves.thinUsd) || 25e6) / 1e6}M, since that figure is probably incomplete).</li><li><b>Traffic check,</b> for exchanges that don't publish reserves: reported daily trading per monthly website visit (estimates from Similarweb). More than $${((config.reserves && config.reserves.maxPerVisitUsd) || 1000).toLocaleString('en-US')} is left out.</li><li><b>Order-book check (single markets):</b> for each exchange and coin, reported trading divided by the orders waiting within 2% of the price, compared with the typical exchange that passes the reserves check. A market more than ${config.volume && config.volume.suspectPairTurnover || 10} times typical, with at least $5 million a day, is left out on its own.</li><li>The data is free to use with a link: <a href="/api/v1/exchanges">/api/v1/exchanges</a>.</li></ul>`;

  // Text for the "Ready to post" list and the monthly Nostr post.
  function reportPost() {
    const r = volumeReport(); if (!r) return null;
    const site = SITE_URL.replace(/^https?:\/\//, '');
    const top = [...r.exchanges.filter((e) => e.ratio != null && !e.byHand).map((e) => `${e.name}: trades ${e.ratio}× its reserves a day`), ...r.markets.slice(0, 3).map((m) => `${m.exchange} ${m.coin}: ${m.multiple}×`)].slice(0, 5);
    return `Fake volume check: ${r.exchanges.length} exchanges report far more trading than their reserves could support, and ${r.markets.length} single markets far more than their order books.\n${top.map((t) => '• ' + t).join('\n')}\nThat's about $${(((r.leftExchangesUsd + r.leftMarketsUsd) || 0) / 1e9).toFixed(1)}B a day ${SITE} leaves out. Full report: ${site}/volume-report`;
  }

  return { whereToBuy, serveHowToBuy, serveCompare, serveVolumeReport, popularPairs, months, reportPost, slugOf, referral };
};
