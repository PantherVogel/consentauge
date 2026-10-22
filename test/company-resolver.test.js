const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveCompany } = require('../src/company-resolver');

const response = data => ({ ok: true, json: async () => data });

test('offizielle Wikidata-Webseite wird bei eindeutiger Firmenzuordnung gewählt', async () => {
  const previous = global.fetch;
  global.fetch = async url => {
    const parsed = new URL(url);
    if (parsed.searchParams.get('action') === 'wbsearchentities') return response({ search: [{ id: 'Q123' }] });
    return response({ entities: { Q123: { labels: { de: { value: 'Siemens AG' } }, aliases: {}, claims: {
      P17: [{ mainsnak: { datavalue: { value: { id: 'Q183' } } } }],
      P856: [{ mainsnak: { datavalue: { value: 'https://www.siemens.com/de/de.html' } } }]
    } } } });
  };
  try {
    const result = await resolveCompany({ name: 'Siemens AG', country: 'DE' }, { braveKey: '' });
    assert.equal(result.status, 'matched');
    assert.equal(result.url, 'https://www.siemens.com');
    assert.equal(result.source, 'Wikidata');
  } finally { global.fetch = previous; }
});

test('mehrdeutige Firmen bleiben offen und erhalten Vorschläge', async () => {
  const previous = global.fetch;
  global.fetch = async url => {
    const parsed = new URL(url);
    if (parsed.searchParams.get('action') === 'wbsearchentities') return response({ search: [{ id: 'Q1' }, { id: 'Q2' }] });
    return response({ entities: Object.fromEntries(['Q1', 'Q2'].map((id, index) => [id, {
      labels: { de: { value: 'Muster GmbH' } }, claims: { P856: [{ mainsnak: { datavalue: { value: `https://muster${index + 1}.de` } } }] }
    }])) });
  };
  try {
    const result = await resolveCompany({ name: 'Muster GmbH' }, { braveKey: '' });
    assert.equal(result.status, 'unresolved');
    assert.equal(result.suggestions.length, 2);
  } finally { global.fetch = previous; }
});

test('Brave-Suche wird nur bei fehlendem Wikidata-Treffer genutzt', async () => {
  const previous = global.fetch;
  let braveCalls = 0;
  global.fetch = async url => {
    if (String(url).includes('api.search.brave.com')) {
      braveCalls++;
      return response({ web: { results: [{ url: 'https://alpenblick.at/kontakt', title: 'Alpenblick GmbH – offizielle Webseite' }] } });
    }
    return response({ search: [] });
  };
  try {
    const result = await resolveCompany({ name: 'Alpenblick GmbH', country: 'AT' }, { braveKey: 'test-key' });
    assert.equal(braveCalls, 1);
    assert.equal(result.status, 'matched');
    assert.equal(result.url, 'https://alpenblick.at');
  } finally { global.fetch = previous; }
});

test('Verzeichnisse und soziale Netzwerke werden nicht als Firmenwebseite übernommen', async () => {
  const result = await resolveCompany({ name: 'Firma', url: 'https://www.linkedin.com/company/firma' });
  assert.equal(result.status, 'unresolved');
});
