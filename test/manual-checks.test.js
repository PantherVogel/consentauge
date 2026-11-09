const test = require('node:test');
const assert = require('node:assert/strict');
const { applyManualChecks, setManualCheck, clearManualCheck } = require('../src/manual-checks');

function site() {
  return { result: { status: 'complete', checks: [
    { id: 'legalViews', status: 'unknown', evidence: 'Sicherheitsprüfung verhindert den Aufruf.' },
    { id: 'disclosure', status: 'pass', evidence: '3 Kategorien, 53 Services.' }
  ] } };
}

test('manueller Befund bleibt bei erneutem Scan erhalten und ist erkennbar', () => {
  const item = site();
  setManualCheck(item, 'legalViews', 'fail', 'Banner verdeckt Impressum und Datenschutz.');
  const check = item.result.checks[0];
  assert.equal(check.status, 'fail');
  assert.equal(check.automaticStatus, 'unknown');
  assert.match(check.evidence, /^Manuelle Prüfung:/);
  const next = { status: 'complete', checks: [{ id: 'legalViews', status: 'pass', evidence: 'Automatisch lesbar.' }] };
  applyManualChecks(item, next);
  assert.equal(next.checks[0].status, 'fail');
  assert.equal(next.checks[0].automaticStatus, 'pass');
  assert.equal(next.checks[0].manual, true);
});

test('Entfernen stellt den automatischen Befund wieder her', () => {
  const item = site();
  setManualCheck(item, 'legalViews', 'fail', 'Banner verdeckt beide Seiten.');
  clearManualCheck(item, 'legalViews');
  assert.equal(item.result.checks[0].status, 'unknown');
  assert.equal(item.result.checks[0].evidence, 'Sicherheitsprüfung verhindert den Aufruf.');
  assert.equal(item.result.checks[0].manual, undefined);
  assert.deepEqual(item.manualChecks, {});
});

test('Befund erfordert gültigen Prüfpunkt und Begründung', () => {
  const item = site();
  assert.throws(() => setManualCheck(item, 'wrong', 'fail', 'Banner verdeckt beide Seiten.'));
  assert.throws(() => setManualCheck(item, 'legalViews', 'fail', 'kurz'));
});
