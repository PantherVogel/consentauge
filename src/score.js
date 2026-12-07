'use strict';

function summarizeChecks(checks) {
  const counts = { pass: 0, fail: 0, notice: 0, unknown: 0 };
  for (const check of checks || []) if (check.status in counts) counts[check.status]++;
  const total = (checks || []).length;
  return {
    ...counts,
    score: total && counts.unknown === 0 ? Math.round(100 * counts.pass / total) : null,
    overallStatus: !total ? 'gray' : counts.fail ? 'red' : counts.unknown ? 'gray' : counts.notice ? 'yellow' : 'green'
  };
}

function updateScore(result) {
  if (result?.status !== 'complete' || !Array.isArray(result.checks)) return result;
  const summary = summarizeChecks(result.checks);
  result.score = summary.score;
  result.overallStatus = summary.overallStatus;
  return result;
}

module.exports = { summarizeChecks, updateScore };
