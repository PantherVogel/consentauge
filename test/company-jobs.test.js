const test = require('node:test');
const assert = require('node:assert/strict');
const { createCompanyJobs } = require('../src/company-jobs');

async function waitUntil(predicate) {
  for (let attempt = 0; attempt < 80; attempt++) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error('Zeitüberschreitung beim Firmenimport.');
}

test('Firmenliste scannt nur eindeutige und nicht ausgeschlossene Webseiten', async () => {
  const state = { sites: [{ id: 'existing', url: 'https://alt.de', name: 'Alt' }], exclusions: [{ rule: 'gesperrt.de' }], runs: [], companyJobs: [] };
  let nextId = 0;
  const scanned = [];
  const runs = { progress: () => null, start: sites => {
    scanned.push(...sites.map(site => site.url));
    const record = { id: 'scan-1', status: 'running', finishedAt: null };
    state.runs.unshift(record);
    setImmediate(() => { record.status = 'complete'; record.finishedAt = new Date().toISOString(); });
    return record;
  }, stop: () => false };
  const jobs = createCompanyJobs({ getState: () => state, save: () => {}, id: () => `id-${++nextId}`,
    resolveCompany: async company => ({ status: company.name === 'Unklar' ? 'unresolved' : 'matched',
      url: company.url, reason: 'Mehrdeutig', suggestions: [] }),
    addSites: items => { const item = items[0]; if (state.sites.some(site => site.url === item.url)) return { added: 0 };
      state.sites.push({ id: `site-${++nextId}`, ...item }); return { added: 1 }; },
    isExcluded: (url, rules) => rules.some(rule => url.includes(rule.rule)), runs });
  const job = jobs.start([
    { name: 'Neu', url: 'https://neu.de' }, { name: 'Alt Tochter', url: 'https://www.alt.de' },
    { name: 'Gesperrt', url: 'https://gesperrt.de' }, { name: 'Unklar' }
  ]);
  await waitUntil(() => !!job.finishedAt);
  assert.equal(job.status, 'complete');
  assert.deepEqual(scanned, ['https://alt.de', 'https://neu.de']);
  assert.equal(state.sites.length, 2);
  assert.deepEqual(job.results.map(item => item.status), ['matched', 'existing', 'excluded', 'unresolved']);
  assert.deepEqual(state.sites.find(site => site.id === 'existing').companyNames, ['Alt Tochter']);
  assert.deepEqual(state.sites.find(site => site.url === 'https://neu.de').companyNames, ['Neu']);
});
