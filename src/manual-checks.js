const CHECK_IDS = new Set(['trackers', 'banner', 'buttons', 'parity', 'disclosure', 'legalLinks', 'legalViews', 'granularity', 'withdrawal']);
const STATUSES = new Set(['pass', 'fail', 'notice', 'unknown']);

function updateScore(result) {
  if (result?.status !== 'complete' || !Array.isArray(result.checks)) return;
  result.score = result.checks.some(check => check.status === 'unknown') ? null :
    Math.round(100 * result.checks.filter(check => check.status === 'pass').length / result.checks.length);
}

function applyManualChecks(site, result) {
  if (result?.status !== 'complete' || !Array.isArray(result.checks)) return result;
  for (const check of result.checks) {
    const manual = site.manualChecks?.[check.id];
    if (!manual || !STATUSES.has(manual.status)) continue;
    if (!check.manual) {
      check.automaticStatus = check.status;
      check.automaticEvidence = check.evidence;
    }
    check.status = manual.status;
    check.evidence = `Manuelle Prüfung: ${manual.evidence}`;
    check.manual = true;
    check.reviewedAt = manual.updatedAt;
  }
  updateScore(result);
  return result;
}

function setManualCheck(site, checkId, status, evidence) {
  if (!CHECK_IDS.has(checkId) || !STATUSES.has(status)) throw new Error('Ungültiger Prüfpunkt oder Status.');
  const note = String(evidence || '').replace(/\s+/g, ' ').trim();
  if (note.length < 8 || note.length > 600) throw new Error('Bitte eine Begründung mit 8 bis 600 Zeichen eingeben.');
  if (site.result?.status !== 'complete' || !site.result.checks?.some(check => check.id === checkId)) {
    throw new Error('Für diesen Prüfpunkt liegt kein vollständiger Scan vor.');
  }
  site.manualChecks ||= {};
  site.manualChecks[checkId] = { status, evidence: note, updatedAt: new Date().toISOString() };
  applyManualChecks(site, site.result);
}

function clearManualCheck(site, checkId) {
  if (!CHECK_IDS.has(checkId) || !site.manualChecks?.[checkId]) throw new Error('Keine manuelle Korrektur für diesen Prüfpunkt vorhanden.');
  delete site.manualChecks[checkId];
  const check = site.result?.checks?.find(item => item.id === checkId);
  if (check?.manual) {
    check.status = check.automaticStatus;
    check.evidence = check.automaticEvidence;
    delete check.manual;
    delete check.reviewedAt;
    delete check.automaticStatus;
    delete check.automaticEvidence;
    updateScore(site.result);
  }
}

module.exports = { applyManualChecks, setManualCheck, clearManualCheck };
