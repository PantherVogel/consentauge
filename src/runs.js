const { applyManualChecks } = require('./manual-checks');

function createRunManager({ getState, save, id, scanSite, isExcluded, removeScreenshot, logger = console }) {
  let active = null;
  let shuttingDown = false;

  function progress() {
    if (!active) return null;
    const { record, current, abort } = active;
    return { id: record.id, total: record.siteIds.length, completed: record.completed || 0,
      current, stopRequested: !!record.stopRequested, abort };
  }

  async function process(record, control) {
    const state = getState();
    const processed = new Set(record.processedIds || []);
    record.completed = processed.size;
    for (const siteId of record.siteIds) {
      if (processed.has(siteId)) continue;
      if (shuttingDown || record.stopRequested) break;

      const site = state.sites.find(item => item.id === siteId);
      if (!site || isExcluded(site.url, state.exclusions)) {
        processed.add(siteId);
        record.processedIds = [...processed];
        record.completed = processed.size;
        record.skipped = (record.skipped || 0) + 1;
        save();
        continue;
      }

      control.current = site.url;
      const previousStatus = site.status;
      site.status = 'scanning';
      save();
      const previousResult = site.result;
      const abort = new AbortController();
      control.abort = abort;
      let nextResult;
      try {
        nextResult = await scanSite(site.url, { interaction: record.interaction, signal: abort.signal });
      } catch (error) {
        if (shuttingDown || record.stopRequested) {
          site.status = previousStatus;
          save();
          break;
        }
        nextResult = { status: 'error', checkedAt: new Date().toISOString(), error: error.message, checks: [] };
      } finally {
        control.abort = null;
      }

      site.result = applyManualChecks(site, nextResult);
      site.status = nextResult.status === 'complete' ? 'complete' : 'error';
      processed.add(siteId);
      record.processedIds = [...processed];
      record.completed = processed.size;
      save();
      if (previousResult?.screenshot && previousResult.screenshot !== nextResult.screenshot) removeScreenshot({ result: previousResult });
    }

    if (shuttingDown) return;
    record.finishedAt = new Date().toISOString();
    record.status = record.stopRequested ? 'stopped' : 'complete';
    save();
  }

  function launch(record) {
    if (active || shuttingDown) throw new Error('Ein Scan läuft bereits oder der Server wird beendet.');
    const control = { record, current: '', abort: null, promise: null };
    active = control;
    control.promise = process(record, control).catch(error => {
      logger.error('Scan konnte nicht abgeschlossen werden:', error);
      record.status = 'error';
      record.finishedAt = new Date().toISOString();
      const site = getState().sites.find(item => item.url === control.current && item.status === 'scanning');
      if (site) site.status = 'pending';
      try { save(); } catch (saveError) { logger.error('Speichern fehlgeschlagen:', saveError); }
    }).finally(() => { if (active === control) active = null; });
    return record;
  }

  function start(sites, interaction) {
    if (active || shuttingDown) throw new Error('Ein Scan läuft bereits oder der Server wird beendet.');
    const record = { id: id(), startedAt: new Date().toISOString(), finishedAt: null,
      count: sites.length, completed: 0, processedIds: [], siteIds: sites.map(site => site.id),
      interaction, stopRequested: false, status: 'running' };
    const state = getState();
    state.runs.unshift(record);
    state.runs = state.runs.slice(0, 30);
    save();
    return launch(record);
  }

  function resume() {
    const record = getState().runs.find(run => !run.finishedAt && Array.isArray(run.siteIds));
    if (!record) return false;
    if (record.stopRequested) {
      record.finishedAt = new Date().toISOString();
      record.status = 'stopped';
      save();
      return false;
    }
    launch(record);
    return true;
  }

  function stop() {
    if (!active) return false;
    active.record.stopRequested = true;
    save();
    active.abort?.abort();
    return true;
  }

  async function shutdown() {
    shuttingDown = true;
    active?.abort?.abort();
    if (active?.promise) await active.promise;
  }

  return { progress, start, resume, stop, shutdown };
}

module.exports = { createRunManager };
