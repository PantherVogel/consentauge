const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn, spawnSync } = require('node:child_process');
const { loadConfig } = require('../src/config');
const { blockedAddress, assertPublicUrl } = require('../src/network-policy');
const { csvCell } = require('../src/export');
const { createRunManager } = require('../src/runs');

function stateWithSites() {
  return { sites: [
    { id: 'a', url: 'https://example.com', status: 'pending', result: null },
    { id: 'b', url: 'https://example.org', status: 'pending', result: null }
  ], exclusions: [], runs: [] };
}

function manager(state, scanSite) {
  return createRunManager({ getState: () => state, save: () => {}, id: () => 'run-1', scanSite,
    isExcluded: (url, exclusions) => exclusions.includes(url), removeScreenshot: () => {} });
}

async function untilIdle(runManager) {
  for (let i = 0; i < 100 && runManager.progress(); i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(runManager.progress(), null);
}

test('Cloud-Konfiguration verlangt Passwort und HTTPS; lokaler Modus bleibt an Loopback gebunden', () => {
  assert.throws(() => loadConfig({ APP_CLOUD_MODE: '1', PORT: '4387' }), /APP_PASSWORD/);
  assert.throws(() => loadConfig({ APP_CLOUD_MODE: '1', PORT: '4387', APP_PASSWORD: '0123456789abcdef', PUBLIC_ORIGIN: 'http://example.com' }), /HTTPS/);
  assert.throws(() => loadConfig({ BIND_HOST: '0.0.0.0' }), /lokale Schnittstelle/);
  const config = loadConfig({ APP_CLOUD_MODE: '1', PORT: '4387', APP_PASSWORD: '0123456789abcdef', PUBLIC_ORIGIN: 'https://scanner.example.com' });
  assert.equal(config.bindHost, '0.0.0.0');
  assert.deepEqual(config.allowedHosts, ['scanner.example.com']);
});

test('Cloud-Scans sperren private und lokale Zieladressen', async () => {
  for (const address of ['127.0.0.1', '10.1.2.3', '192.168.1.1', '169.254.169.254', '::1', 'fc00::1']) assert.equal(blockedAddress(address), true);
  assert.equal(blockedAddress('8.8.8.8'), false);
  await assert.rejects(assertPublicUrl('http://127.0.0.1/'), /Private Zieladresse/);
  await assert.rejects(assertPublicUrl('https://intranet.local/'), /Interner Host/);
  await assert.doesNotReject(assertPublicUrl('https://8.8.8.8/'));
});

test('CSV-Zellen verhindern Formelausführung beim Öffnen in Tabellenprogrammen', () => {
  assert.equal(csvCell('=HYPERLINK("https://example.com")'), '"\'=HYPERLINK(""https://example.com"")"');
  assert.equal(csvCell('  +1+2'), '"\'  +1+2"');
  assert.equal(csvCell('Normale Firma'), '"Normale Firma"');
});

test('Beschädigte Zustandsdatei wird nicht durch einen leeren Zustand ersetzt', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'consentauge-state-test-'));
  const file = path.join(temp, 'state.json');
  fs.writeFileSync(file, '{kaputt');
  try {
    const result = spawnSync(process.execPath, ['-e', "require('./src/store')"], {
      cwd: path.join(__dirname, '..'), encoding: 'utf8',
      env: { ...process.env, APP_CLOUD_MODE: '0', DATA_DIR: temp }
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Zustandsdatei/);
    assert.equal(fs.readFileSync(file, 'utf8'), '{kaputt');
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});

test('Cloud-Scan setzt nach Neustart nur offene Ziele fort', async () => {
  const state = stateWithSites();
  state.sites[0].status = 'complete';
  state.runs.push({ id: 'run-1', startedAt: new Date().toISOString(), finishedAt: null,
    siteIds: ['a', 'b'], processedIds: ['a'], completed: 1, interaction: true, stopRequested: false });
  const visited = [];
  const runManager = manager(state, async url => { visited.push(url); return { status: 'complete', screenshot: null }; });
  assert.equal(runManager.resume(), true);
  await untilIdle(runManager);
  assert.deepEqual(visited, ['https://example.org']);
  assert.equal(state.runs[0].completed, 2);
  assert.equal(state.runs[0].status, 'complete');
  assert.equal(state.sites[1].status, 'complete');
});

test('Während eines laufenden Scans neu ausgeschlossene Ziele werden übersprungen', async () => {
  const state = stateWithSites();
  const runManager = manager(state, async url => {
    state.exclusions.push('https://example.org');
    return { status: 'complete', url };
  });
  runManager.start(state.sites, true);
  await untilIdle(runManager);
  assert.equal(state.sites[0].status, 'complete');
  assert.equal(state.sites[1].status, 'pending');
  assert.equal(state.runs[0].skipped, 1);
});

test('Manuelles Stoppen beendet den Auftrag; Server-Shutdown lässt ihn für einen Neustart offen', async () => {
  const abortable = (_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('abgebrochen')), { once: true });
  });
  const stopped = stateWithSites();
  const first = manager(stopped, abortable);
  first.start([stopped.sites[0]], true);
  assert.equal(first.stop(), true);
  await untilIdle(first);
  assert.equal(stopped.runs[0].status, 'stopped');
  assert.equal(stopped.runs[0].completed, 0);
  assert.equal(stopped.sites[0].status, 'pending');

  const interrupted = stateWithSites();
  const second = manager(interrupted, abortable);
  second.start([interrupted.sites[0]], true);
  await second.shutdown();
  assert.equal(interrupted.runs[0].finishedAt, null);
  assert.equal(interrupted.sites[0].status, 'pending');
  const resumed = manager(interrupted, async () => ({ status: 'complete' }));
  assert.equal(resumed.resume(), true);
  await untilIdle(resumed);
  assert.equal(interrupted.runs[0].status, 'complete');
});

test('Cloud-HTTP schützt Oberfläche, Daten und Schreibzugriffe mit einem Passwort', { timeout: 15000 }, async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'consentauge-cloud-test-'));
  const listener = net.createServer();
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  const password = 'ein-langes-test-passwort-123';
  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: path.join(__dirname, '..'), stdio: 'pipe',
    env: { ...process.env, APP_CLOUD_MODE: '1', APP_PASSWORD: password,
      PUBLIC_ORIGIN: `http://127.0.0.1:${port}`, BIND_HOST: '127.0.0.1', PORT: String(port), DATA_DIR: temp }
  });
  let logs = '';
  child.stderr.on('data', chunk => { logs += chunk; });
  try {
    const base = `http://127.0.0.1:${port}`;
    let ready = false;
    for (let i = 0; i < 80 && !ready; i++) {
      try { ready = (await fetch(`${base}/healthz`)).ok; } catch { await new Promise(resolve => setTimeout(resolve, 50)); }
      if (child.exitCode !== null) break;
    }
    assert.equal(ready, true, logs || 'Server startete nicht.');
    assert.equal((await fetch(`${base}/`)).status, 401);
    assert.equal((await fetch(`${base}/api/state`, { headers: { Authorization: 'Basic ' + Buffer.from('admin:falsch').toString('base64') } })).status, 401);
    const authorization = 'Basic ' + Buffer.from(`admin:${password}`).toString('base64');
    assert.equal((await fetch(`${base}/api/state`, { headers: { Authorization: authorization } })).status, 200);
    assert.equal((await fetch(`${base}/api/import`, { method: 'POST', headers: { Authorization: authorization, Origin: 'https://fremd.example', 'Content-Type': 'application/json' }, body: '{}' })).status, 403);
    const headers = { Authorization: authorization, 'Content-Type': 'application/json' };
    assert.equal((await fetch(`${base}/api/import`, { method: 'POST', headers, body: JSON.stringify({ text: 'https://example.com/karriere\nhttps://example.com/' }) })).status, 200);
    assert.equal((await fetch(`${base}/api/exclusions`, { method: 'POST', headers, body: JSON.stringify({ rule: 'example.com/karriere' }) })).status, 200);
    const current = await (await fetch(`${base}/api/state`, { headers: { Authorization: authorization } })).json();
    assert.equal(current.sites.find(site => site.url.includes('/karriere')).excluded, true);
    assert.equal(current.sites.find(site => !site.url.includes('/karriere')).excluded, false);
  } finally {
    child.kill('SIGTERM');
    await new Promise(resolve => { if (child.exitCode !== null) resolve(); else child.once('exit', resolve); });
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
