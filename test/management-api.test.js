const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');

test('Markierte Webseiten löschen und Unternehmensliste entfernen oder ersetzen', { timeout: 15000 }, async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'consentauge-management-'));
  const screenshots = path.join(temp, 'screenshots');
  fs.mkdirSync(screenshots);
  const screenshot = '12345678-1234-1234-1234-123456789abc.jpg';
  fs.writeFileSync(path.join(screenshots, screenshot), 'test image');
  const finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(temp, 'state.json'), JSON.stringify({
    sites: [
      { id: 'site-a', url: 'https://a.example', status: 'complete', result: { screenshot } },
      { id: 'site-b', url: 'https://b.example', status: 'pending', result: null },
      { id: 'site-c', url: 'https://c.example', status: 'pending', result: null }
    ],
    exclusions: [], runs: [], companyLookupCache: {}, settings: {},
    companyJobs: [
      { id: 'old-list', sourceName: 'alt.csv', companies: [{ name: 'Alt' }], total: 1,
        completed: 1, status: 'complete', finishedAt, siteIds: ['site-a', 'site-c'],
        results: [{ name: 'Alt', status: 'unresolved', suggestions: [] }] },
      { id: 'other-list', sourceName: 'andere.csv', companies: [{ name: 'Andere' }], total: 1,
        completed: 1, status: 'complete', finishedAt, siteIds: ['site-b'], results: [] }
    ]
  }));
  const listener = net.createServer();
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  const child = spawn(process.execPath, ['src/server.js'], { cwd: path.join(__dirname, '..'), stdio: 'pipe',
    env: { ...process.env, APP_CLOUD_MODE: '0', PORT: String(port), DATA_DIR: temp, BRAVE_SEARCH_API_KEY: '' } });
  let logs = '';
  child.stderr.on('data', chunk => { logs += chunk; });
  const base = `http://127.0.0.1:${port}`;
  const post = (endpoint, data) => fetch(`${base}${endpoint}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  const read = async () => (await fetch(`${base}/api/state`)).json();
  try {
    let ready = false;
    for (let attempt = 0; attempt < 80 && !ready; attempt++) {
      try { ready = (await fetch(`${base}/healthz`)).ok; } catch { await new Promise(resolve => setTimeout(resolve, 50)); }
      if (child.exitCode !== null) break;
    }
    assert.equal(ready, true, logs || 'Server startete nicht.');

    const empty = await post('/api/sites/delete', { ids: [] });
    assert.equal(empty.status, 400);
    assert.equal((await read()).sites.length, 3);
    const deleted = await post('/api/sites/delete', { ids: ['site-a', 'site-b'] });
    assert.equal(deleted.status, 200);
    assert.equal((await deleted.json()).deleted, 2);
    let state = await read();
    assert.deepEqual(state.sites.map(site => site.id), ['site-c']);
    assert.deepEqual(state.companyJobs[0].siteIds, ['site-c']);
    assert.equal(fs.existsSync(path.join(screenshots, screenshot)), false);

    const removedList = await post('/api/company-import/delete', { id: 'other-list' });
    assert.equal(removedList.status, 200);
    state = await read();
    assert.deepEqual(state.companyJobs.map(job => job.id), ['old-list']);
    assert.deepEqual(state.sites.map(site => site.id), ['site-c']);

    const blocked = await post('/api/company-import/confirm', { id: 'old-list', index: 0, url: 'https://www.linkedin.com/company/alt' });
    assert.equal(blocked.status, 400);
    const confirmed = await post('/api/company-import/confirm', { id: 'old-list', index: 0, url: 'https://confirmed.example/kontakt' });
    assert.equal(confirmed.status, 200);
    state = await read();
    assert.equal(state.sites.find(site => site.url === 'https://confirmed.example/kontakt')?.name, 'Alt');
    assert.deepEqual(state.sites.find(site => site.url === 'https://confirmed.example/kontakt')?.companyNames, ['Alt']);
    assert.equal(state.companyJobs[0].results[0].status, 'matched');

    const invalidReplacement = await post('/api/company-import', { replaceJobId: 'missing-list', text: 'Neue Firma' });
    assert.equal(invalidReplacement.status, 400);
    assert.equal((await read()).companyJobs[0].id, 'old-list');

    const content = Buffer.from(JSON.stringify([{ name: 'Neue Firma', url: 'https://www.linkedin.com/company/neue-firma' }])).toString('base64');
    const replaced = await post('/api/company-import', { replaceJobId: 'old-list', filename: 'neu.json', content });
    assert.equal(replaced.status, 202);
    state = await read();
    assert.equal(state.companyJobs.length, 1);
    assert.equal(state.companyJobs[0].sourceName, 'neu.json');
    assert.equal(state.sites.length, 2);
  } finally {
    child.kill('SIGTERM');
    await new Promise(resolve => { if (child.exitCode !== null) resolve(); else child.once('exit', resolve); });
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
