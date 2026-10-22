const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');

test('Firmenlisten-Upload läuft im Hintergrund und zeigt ungeklärte Treffer', { timeout: 15000 }, async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'consentauge-company-test-'));
  const listener = net.createServer();
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  const child = spawn(process.execPath, ['src/server.js'], { cwd: path.join(__dirname, '..'), stdio: 'pipe',
    env: { ...process.env, APP_CLOUD_MODE: '0', PORT: String(port), DATA_DIR: temp, BRAVE_SEARCH_API_KEY: '' } });
  let logs = '';
  child.stderr.on('data', chunk => { logs += chunk; });
  try {
    const base = `http://127.0.0.1:${port}`;
    let ready = false;
    for (let attempt = 0; attempt < 80 && !ready; attempt++) {
      try { ready = (await fetch(`${base}/healthz`)).ok; } catch { await new Promise(resolve => setTimeout(resolve, 50)); }
      if (child.exitCode !== null) break;
    }
    assert.equal(ready, true, logs || 'Server startete nicht.');
    const content = Buffer.from(JSON.stringify([{ name: 'Testfirma', url: 'https://www.linkedin.com/company/testfirma' }])).toString('base64');
    const response = await fetch(`${base}/api/company-import`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: 'firmen.json', content }) });
    assert.equal(response.status, 202);
    for (let attempt = 0; attempt < 80; attempt++) {
      const state = await (await fetch(`${base}/api/state`)).json();
      if (state.companyJobs[0]?.finishedAt) {
        assert.equal(state.companyJobs[0].status, 'complete');
        assert.equal(state.companyJobs[0].results[0].status, 'unresolved');
        assert.equal(state.companyJobs[0].companies, undefined);
        assert.equal(state.sites.length, 0);
        const retry = await fetch(`${base}/api/company-import/retry`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: state.companyJobs[0].id }) });
        assert.equal(retry.status, 202);
        assert.equal((await retry.json()).total, 1);
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.fail('Firmenimport wurde nicht abgeschlossen.');
  } finally {
    child.kill('SIGTERM');
    await new Promise(resolve => { if (child.exitCode !== null) resolve(); else child.once('exit', resolve); });
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
