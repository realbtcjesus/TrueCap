// Exchange rates for showing prices in other currencies (EUR, GBP, JPY…).
//
// From the European Central Bank's daily reference rates, through Frankfurter (free, no key), refreshed
// every few hours. Rates are US dollars -> each currency. The ECB publishes once each working day, so
// these are good for showing prices, not for trading. If Frankfurter can't be reached, the last rates are
// kept (and saved to disk so a restart doesn't lose them).
const fs = require('fs');

const CURRENCIES = ['EUR', 'GBP', 'JPY', 'CAD', 'AUD', 'CHF', 'CNY', 'KRW', 'INR', 'BRL', 'MXN', 'TRY', 'SGD', 'HKD', 'SEK', 'PLN', 'ZAR', 'NZD', 'THB', 'IDR', 'PHP'];
const MOCK_RATES = { EUR: 0.92, GBP: 0.79, JPY: 152, CAD: 1.37, AUD: 1.52, CHF: 0.88, CNY: 7.2, KRW: 1380, INR: 84, BRL: 5.6, MXN: 18.5, TRY: 35, SGD: 1.34, HKD: 7.8, SEK: 10.6, PLN: 3.95, ZAR: 18.2, NZD: 1.66, THB: 34, IDR: 15800, PHP: 57 };

function createFx({ fetchImpl, file, mock = false, log = console.log }) {
  let state = { at: null, rates: {}, date: null, source: 'European Central Bank (via Frankfurter)' };
  try { state = { ...state, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch { /* first run */ }
  let error = null;
  async function run() {
    if (mock) { state = { ...state, at: new Date().toISOString(), date: new Date().toISOString().slice(0, 10), rates: MOCK_RATES }; return state; }
    for (const url of ['https://api.frankfurter.dev/v1/latest?base=USD', 'https://api.frankfurter.app/latest?from=USD']) {
      try {
        const r = await fetchImpl(url, { signal: AbortSignal.timeout(20000), headers: { accept: 'application/json' } });
        if (!r.ok) throw new Error('answered ' + r.status);
        const j = await r.json();
        const rates = {};
        for (const c of CURRENCIES) if (j.rates && j.rates[c] > 0) rates[c] = j.rates[c];
        if (Object.keys(rates).length < 10) throw new Error('too few rates');
        state = { ...state, at: new Date().toISOString(), date: j.date || null, rates };
        try { fs.writeFileSync(file + '.tmp', JSON.stringify(state)); fs.renameSync(file + '.tmp', file); } catch { /* next time */ }
        error = null;
        return state;
      } catch (e) { error = e.message; }
    }
    log('Exchange rates unavailable: ' + error);
    return state;
  }
  return { run, get: () => state, error: () => error, currencies: CURRENCIES };
}
module.exports = createFx;
module.exports.CURRENCIES = CURRENCIES;
