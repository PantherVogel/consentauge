const test = require('node:test');
const assert = require('node:assert/strict');
const { summarizeChecks, updateScore } = require('../src/score');

test('Gesamtampel priorisiert Fehler, offene Punkte und Hinweise', () => {
  const checks = statuses => statuses.map(status => ({ status }));
  assert.deepEqual([['pass'], ['pass', 'notice'], ['pass', 'unknown'], ['fail', 'unknown']]
    .map(statuses => summarizeChecks(checks(statuses)).overallStatus), ['green', 'yellow', 'gray', 'red']);
  const result = { status: 'complete', checks: checks(['pass', 'notice']) };
  updateScore(result);
  assert.equal(result.score, 50);
  assert.equal(result.overallStatus, 'yellow');
  result.checks[1].status = 'fail';
  updateScore(result);
  assert.equal(result.overallStatus, 'red');
  const historical = summarizeChecks([{ id: 'trackers', status: 'pass' }, { id: 'consentMode', status: 'fail' }]);
  assert.equal(historical.overallStatus, 'green');
  assert.equal(historical.score, 100);
});
