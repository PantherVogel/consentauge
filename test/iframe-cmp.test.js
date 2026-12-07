const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { scanSite, browserPath } = require('../src/scanner');

test('CMP-Banner im iframe wird erkannt und beide Entscheidungen bleiben gespeichert',
  { skip: !browserPath() || process.env.RUN_BROWSER_SMOKE !== '1', timeout: 120000 }, async () => {
    const root = path.join(__dirname, '..', 'public');
    const server = http.createServer((req, res) => {
      const file = path.join(root, path.basename(new URL(req.url, 'http://localhost').pathname));
      if (!fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(fs.readFileSync(file));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const result = await scanSite(`http://127.0.0.1:${server.address().port}/demo-cmp-iframe.html`);
      const checks = Object.fromEntries(result.checks.map(check => [check.id, check]));
      assert.equal(checks.banner.status, 'pass', checks.banner.evidence);
      assert.equal(checks.buttons.status, 'pass', checks.buttons.evidence);
    } finally { await new Promise(resolve => server.close(resolve)); }
  });
