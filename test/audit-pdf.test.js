const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { createAuditPdf, buildOverview } = require('../src/audit-pdf');

const ids = ['trackers', 'banner', 'parity', 'disclosure', 'legalLinks', 'legalViews', 'granularity', 'withdrawal'];
const completeSite = {
  id: '4b49bec0-95c5-49b5-a530-fbb996bfa36b', url: 'https://beispiel.at/startseite', name: 'Beispiel GmbH', status: 'complete',
  result: { status: 'complete', checkedAt: '2026-10-22T10:30:00Z', consentMode: { evidence: 'Standardzustand und Update beobachtet.' }, checks: ids.map((id, index) => ({
    id, label: `Kriterium ${index + 1}`, status: index === 2 ? 'fail' : index === 3 ? 'notice' : index === 4 ? 'unknown' : 'pass',
    evidence: index === 0 ? `Vor Zustimmung beobachtet: ${'Google Analytics, Meta Pixel, '.repeat(55)}` : `Beobachtung ${index + 1}: Ähnlichkeit und Größe geprüft.`
  })) }
};

test('Mini-Audit erzeugt ein PDF mit acht Befunden und Consent-Mode-Information', async () => {
  const pdf = await createAuditPdf(completeSite);
  assert.equal(pdf.subarray(0, 8).toString('ascii'), '%PDF-1.3');
  assert.ok(pdf.length > 3000);
  assert.match(pdf.toString('latin1'), /\/Type \/Page\b/);
});

test('Mini-Audit akzeptiert ältere Scans mit einem bewerteten Consent-Mode-Eintrag', async () => {
  const legacy = { ...completeSite, result: { ...completeSite.result, consentMode: undefined,
    checks: [...completeSite.result.checks, { id: 'consentMode', label: 'Google Consent Mode', status: 'fail', evidence: 'Historische Beobachtung.' }] } };
  const pdf = await createAuditPdf(legacy);
  assert.ok(pdf.length > 3000);
});

test('Kurzüberblick nennt den wichtigsten Befund und kennzeichnet offene Kriterien', () => {
  const overview = buildOverview(completeSite.result.checks);
  assert.equal(overview.badge, 'AUFFÄLLIG');
  assert.match(overview.headline, /1 Kriterium ist auffällig/);
  assert.match(overview.body, /Kriterium 3/);
  assert.match(overview.body, /1 Kriterium bleibt unklar/);
});

test('Mini-Audit setzt einen vollständigen Scan voraus', () => {
  assert.throws(() => createAuditPdf({ ...completeSite, result: { status: 'error', checks: [] } }), /vollständiger Scan/);
});

test('PDF-Download liefert nur für vollständig geprüfte Webseiten ein Dokument', { timeout: 15000 }, async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'consentauge-pdf-test-'));
  const pendingId = '01234567-89ab-4cde-8f01-23456789abcd';
  const legacyId = '11234567-89ab-4cde-8f01-23456789abcd';
  const legacySite = { ...completeSite, id: legacyId, manualChecks: { consentMode: { status: 'fail' } },
    result: { ...completeSite.result, consentMode: undefined,
      checks: [...completeSite.result.checks, { id: 'consentMode', status: 'fail', evidence: 'Historischer Befund.' }],
      aiReview: { findings: [{ id: 'consentMode', status: 'fail' }], summary: 'Consent Mode fehlerhaft.' } } };
  fs.writeFileSync(path.join(temp, 'state.json'), JSON.stringify({ sites: [completeSite, legacySite,
    { id: pendingId, url: 'https://offen.at', status: 'pending', result: null }],
    exclusions: [], runs: [], companyJobs: [], companyLookupCache: {}, settings: {} }));
  const listener = net.createServer();
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  const child = spawn(process.execPath, ['src/server.js'], { cwd: path.join(__dirname, '..'), stdio: 'pipe',
    env: { ...process.env, APP_CLOUD_MODE: '0', PORT: String(port), DATA_DIR: temp } });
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
    const response = await fetch(`${base}/api/sites/${completeSite.id}/audit.pdf`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/pdf');
    assert.match(response.headers.get('content-disposition'), /attachment; filename="consentauge-mini-audit-beispiel.at.pdf"/);
    assert.ok((await response.arrayBuffer()).byteLength > 3000);
    assert.equal((await fetch(`${base}/api/sites/${pendingId}/audit.pdf`)).status, 409);
    assert.equal((await fetch(`${base}/api/sites/11111111-1111-4111-8111-111111111111/audit.pdf`)).status, 404);
    const state = await (await fetch(`${base}/api/state`)).json();
    const normalized = state.sites.find(site => site.id === legacyId);
    assert.equal(normalized.result.checks.length, 8);
    assert.equal(normalized.result.consentMode.evidence, 'Historischer Befund.');
    assert.equal(normalized.result.score, null);
    assert.equal(normalized.result.overallStatus, 'red');
    assert.deepEqual(normalized.manualChecks, {});
    assert.deepEqual(normalized.result.aiReview.findings, []);
    assert.doesNotMatch(normalized.result.aiReview.summary, /fehlerhaft/);
    const exportSites = await (await fetch(`${base}/api/export?format=json`)).json();
    assert.equal(exportSites.find(site => site.id === legacyId).result.checks.length, 8);
  } finally {
    child.kill('SIGTERM');
    await new Promise(resolve => { if (child.exitCode !== null) resolve(); else child.once('exit', resolve); });
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
