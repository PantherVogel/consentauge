const test = require('node:test');
const assert = require('node:assert/strict');
const { wikidata, brave, revenueFromBinding } = require('../src/discovery');

test('Umsätze sind nur bei expliziter EUR-Einheit vergleichbar', () => {
  const row = (amount, unit) => ({ revenue: { value: amount }, revenueUnit: { value: `http://www.wikidata.org/entity/${unit}` } });
  assert.equal(revenueFromBinding(row('1250000', 'Q4916')).comparable, 1250000);
  assert.equal(revenueFromBinding(row('1250000', 'Q25344')).comparable, null);
  assert.match(revenueFromBinding(row('1250000', 'Q25344')).label, /CHF · nicht vergleichbar/);
  assert.equal(revenueFromBinding({ revenue: { value: '1250000' } }).comparable, null);
});

test('DACH-Websuche verteilt Treffer auf drei Länder und erreicht mehr als 20 Ziele', async () => {
  const previousFetch = global.fetch;
  const previousKey = process.env.BRAVE_SEARCH_API_KEY;
  process.env.BRAVE_SEARCH_API_KEY = 'test-key';
  global.fetch = async url => {
    const country = new URL(url).searchParams.get('country');
    return { ok: true, json: async () => ({ web: { results: Array.from({ length: 20 }, (_, i) => ({ url: `https://company-${country.toLowerCase()}-${i}.example` })) }, query: { more_results_available: false } }) };
  };
  try {
    const results = await brave({ keyword: 'Energie', limit: 50 });
    assert.equal(results.length, 50);
    assert.ok(results.some(result => result.url.includes('-ch-')));
    assert.ok(results.some(result => result.url.includes('-at-')));
  } finally {
    global.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.BRAVE_SEARCH_API_KEY;
    else process.env.BRAVE_SEARCH_API_KEY = previousKey;
  }
});

test('Wikidata-Filter lässt unbekannte Währungen nur auf Wunsch zu', async () => {
  const previous = global.fetch;
  const claim = (amount, unit, year) => ({ rank: 'normal', mainsnak: { datavalue: { value: { amount: String(amount), unit: `http://www.wikidata.org/entity/${unit}` } } }, qualifiers: { P585: [{ datavalue: { value: { time: `+${year}-00-00T00:00:00Z` } } }] } });
  const entities = {
    Q101: { labels: { de: { value: 'EUR Firma' } }, claims: { P2139: [claim(2000000, 'Q4916', 2020), claim(3000000, 'Q4916', 2024)], P452: [{ mainsnak: { datavalue: { value: { id: 'Q123' } } } }] } },
    Q102: { labels: { de: { value: 'CHF Firma' } }, claims: { P2139: [claim(2000000, 'Q25344', 2024)] } }
  };
  global.fetch = async url => {
    if (url.includes('/sparql?')) {
      assert.doesNotMatch(decodeURIComponent(url), /wikibase:quantityUnit|SERVICE wikibase:label/);
      return { ok: true, json: async () => ({ results: { bindings: [
        { company: { value: 'http://www.wikidata.org/entity/Q101' }, website: { value: 'https://eur-firma.de' }, country: { value: 'http://www.wikidata.org/entity/Q40' } },
        { company: { value: 'http://www.wikidata.org/entity/Q101' }, website: { value: 'https://eur-firma.at' }, country: { value: 'http://www.wikidata.org/entity/Q40' } },
        { company: { value: 'http://www.wikidata.org/entity/Q102' }, website: { value: 'https://chf-firma.ch' }, country: { value: 'http://www.wikidata.org/entity/Q39' } }
      ] } }) };
    }
    const params = new URL(url).searchParams;
    if (params.get('action') === 'wbsearchentities') return { ok: true, json: async () => ({ search: [{ id: 'Q123' }] }) };
    const ids = params.get('ids').split('|');
    return { ok: true, json: async () => ({ entities: Object.fromEntries(ids.map(id => [id, id === 'Q123' ? { labels: { de: { value: 'Einzelhandel' } } } : entities[id]])) }) };
  };
  try {
    const inclusive = await wikidata({ keyword: 'Firma', minRevenue: '2500000', includeUnknown: true });
    assert.equal(inclusive.length, 2);
    assert.match(inclusive[0].revenue, /3\.000\.000 EUR \(2024\)/);
    assert.equal(inclusive[0].url, 'https://eur-firma.at');
    const strict = await wikidata({ keyword: 'Firma', minRevenue: '2500000', includeUnknown: false });
    assert.deepEqual(strict.map(row => row.name), ['EUR Firma']);
  } finally { global.fetch = previous; }
});
