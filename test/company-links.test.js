const test = require('node:test');
const assert = require('node:assert/strict');
const { associateCompanyName, restoreCompanyLinks } = require('../src/company-links');

test('Firmennamen bleiben bei gemeinsam genutzter URL auch ohne Importliste erhalten', () => {
  const state = {
    sites: [{ url: 'https://example.at/', name: 'Marke', source: 'Websuche' }],
    companyJobs: [{ results: [
      { name: 'Firma A GmbH', status: 'matched', url: 'https://www.example.at/' },
      { name: 'Firma B AG', status: 'existing', url: 'https://example.at/' },
      { name: 'Falscher Treffer', status: 'unresolved', url: 'https://example.at/' }
    ] }]
  };
  assert.equal(restoreCompanyLinks(state), true);
  assert.deepEqual(state.sites[0].companyNames, ['Firma A GmbH', 'Firma B AG']);
  state.companyJobs = [];
  assert.equal(associateCompanyName(state.sites[0], 'firma a gmbh'), false);
  assert.deepEqual(state.sites[0].companyNames, ['Firma A GmbH', 'Firma B AG']);
});
