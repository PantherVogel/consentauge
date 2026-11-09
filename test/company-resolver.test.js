const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveCompany, wikidataCandidates, osmCandidates, freeSearchResults } = require('../src/company-resolver');

const response = data => ({ ok: true, json: async () => data });

test('offizielle Wikidata-Webseite wird bei eindeutiger Firmenzuordnung gewählt', async () => {
  const previous = global.fetch;
  const cache = {};
  let requests = 0;
  global.fetch = async url => {
    requests++;
    const parsed = new URL(url);
    if (parsed.searchParams.get('action') === 'wbsearchentities') return response({ search: [{ id: 'Q123' }] });
    return response({ entities: { Q123: { labels: { de: { value: 'Siemens AG' } }, aliases: {}, claims: {
      P17: [{ mainsnak: { datavalue: { value: { id: 'Q183' } } } }],
      P856: [{ mainsnak: { datavalue: { value: 'https://www.siemens.com/de/de.html' } } }]
    } } } });
  };
  try {
    const options = { braveKey: '', lookupCache: cache };
    const result = await resolveCompany({ name: 'Siemens AG', country: 'DE' }, options);
    await resolveCompany({ name: 'Siemens AG', country: 'DE' }, options);
    assert.equal(result.status, 'matched');
    assert.equal(result.url, 'https://www.siemens.com');
    assert.equal(result.source, 'Wikidata');
    assert.equal(requests, 3);
  } finally { global.fetch = previous; }
});

test('mehrdeutige Firmen bleiben offen und erhalten Vorschläge', async () => {
  const previous = global.fetch;
  global.fetch = async url => {
    const parsed = new URL(url);
    if (parsed.hostname === 'nominatim.openstreetmap.org') return response([]);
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
    if (String(url).includes('nominatim.openstreetmap.org')) return response([]);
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

test('OpenStreetMap ergänzt eine fehlende Wikidata-Webseite ohne API-Schlüssel und cached den Treffer', async () => {
  const previous = global.fetch;
  let osmCalls = 0, cacheSaves = 0;
  const cache = {};
  global.fetch = async url => {
    if (String(url).includes('nominatim.openstreetmap.org')) {
      osmCalls++;
      return response([{ name: 'BFI Wien (BAZ 2)', display_name: 'BFI Wien (BAZ 2), Wien, Österreich',
        osm_type: 'way', osm_id: 38991607, extratags: { website: 'https://www.bfi.wien/service/standorte/innstrasse/' },
        address: { country_code: 'at', city: 'Wien' }, namedetails: { name: 'BFI Wien (BAZ 2)' } }]);
    }
    return response({ search: [] });
  };
  try {
    const company = { name: 'BFI Wien', country: 'AT', city: 'Wien' };
    const options = { braveKey: '', lookupCache: cache, saveLookupCache: () => { cacheSaves++; } };
    const first = await resolveCompany(company, options);
    const second = await resolveCompany(company, options);
    assert.equal(first.status, 'matched');
    assert.equal(first.url, 'https://www.bfi.wien');
    assert.equal(first.source, 'OpenStreetMap-Mitwirkende');
    assert.equal(second.url, first.url);
    assert.equal(osmCalls, 1);
    assert.equal(cacheSaves, 2);
  } finally { global.fetch = previous; }
});

test('Umlaut-Domains werden beim Firmenabgleich berücksichtigt', async () => {
  const previous = global.fetch;
  global.fetch = async () => response([{ name: 'ÖAMTC', osm_type: 'node', osm_id: 1,
    extratags: { website: 'https://www.oeamtc.at' }, namedetails: { name: 'ÖAMTC' } }]);
  try {
    const matches = await osmCandidates({ name: 'ÖAMTC' }, undefined, {});
    assert.equal(matches[0].url, 'https://www.oeamtc.at');
    assert.ok(matches[0].score >= 90);
  } finally { global.fetch = previous; }
});

test('Verzeichnisse und soziale Netzwerke werden nicht als Firmenwebseite übernommen', async () => {
  const result = await resolveCompany({ name: 'Firma', url: 'https://www.linkedin.com/company/firma' });
  assert.equal(result.status, 'unresolved');
});

test('Wikidata-Sperre verhindert weitere Anfragen nach HTTP 429', async () => {
  const previous = global.fetch;
  let calls = 0;
  global.fetch = async () => { calls++; return { ok: false, status: 429, headers: { get: () => '60' } }; };
  try {
    await assert.rejects(wikidataCandidates({ name: 'Firma A' }), /begrenzt/);
    await assert.rejects(wikidataCandidates({ name: 'Firma B' }), /begrenzt/);
    assert.equal(calls, 1);
  } finally { global.fetch = previous; }
});

test('freie Websuche liefert nur manuell zu bestätigende Firmenvorschläge', async () => {
  const previous = global.fetch;
  const company = { name: 'Simplicity Networks GmbH' };
  const html = `<a rel="nofollow" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.simplicity.ag%2Fkontakt%2F&amp;rut=test" class='result-link'>Kontakt - Simplicity Networks</a>
    <a rel="nofollow" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.linkedin.com%2Fcompany%2Fsimplicity&amp;rut=test" class='result-link'>Simplicity Networks | LinkedIn</a>`;
  assert.deepEqual(freeSearchResults(html, company).map(item => item.url), ['https://www.simplicity.ag']);
  global.fetch = async url => String(url).includes('lite.duckduckgo.com')
    ? { ok: true, text: async () => html }
    : String(url).includes('nominatim.openstreetmap.org') ? response([]) : response({ search: [] });
  try {
    const result = await resolveCompany(company, { braveKey: '', lookupCache: {} });
    assert.equal(result.status, 'unresolved');
    assert.equal(result.suggestions[0].url, 'https://www.simplicity.ag');
  } finally { global.fetch = previous; }
});
