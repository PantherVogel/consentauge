const { associateCompanyName } = require('./company-links');

function createCompanyJobs({ getState, save, id, resolveCompany, addSites, isExcluded, runs, logger = console }) {
  let active = null;
  let shuttingDown = false;
  let controller = null;

  function isRunning() { return !!active; }

  function sameHomepage(first, second) {
    try {
      const a = new URL(first), b = new URL(second);
      return a.hostname.replace(/^www\./, '') === b.hostname.replace(/^www\./, '')
        && a.pathname === '/' && b.pathname === '/' && !a.search && !b.search;
    } catch { return false; }
  }

  async function process(job) {
    if (job.status === 'resolving') {
      for (let index = job.completed; index < job.companies.length; index++) {
        if (shuttingDown || job.stopRequested) break;
        const company = job.companies[index];
        job.current = company.name;
        save();
        let outcome;
        controller = new AbortController();
        try { outcome = await resolveCompany(company, { signal: controller.signal }); }
        catch (error) {
          if (shuttingDown || job.stopRequested) break;
          outcome = { status: 'unresolved', reason: error.message || 'Suche fehlgeschlagen.', suggestions: [] };
        } finally { controller = null; }

        if (outcome.status === 'matched' && outcome.url) {
          if (isExcluded(outcome.url, getState().exclusions)) {
            job.results.push({ name: company.name, status: 'excluded', url: outcome.url });
          } else {
            const existing = getState().sites.find(item => sameHomepage(item.url, outcome.url));
            const added = existing ? { added: 0 } : addSites([{ url: outcome.url, name: company.name, companyNames: [company.name], industry: company.industry,
              size: '', revenue: '', source: outcome.source || 'Unternehmensliste' }]);
            const site = existing || getState().sites.find(item => item.url === outcome.url);
            if (site) associateCompanyName(site, company.name);
            if (site && !job.siteIds.includes(site.id)) job.siteIds.push(site.id);
            job.results.push({ name: company.name, status: added.added ? 'matched' : 'existing',
              url: outcome.url, source: outcome.source || '' });
          }
        } else {
          job.results.push({ name: company.name, status: 'unresolved', reason: outcome.reason || 'Keine eindeutige Webseite gefunden.',
            suggestions: outcome.suggestions || [] });
        }
        job.completed = index + 1;
        save();
      }
      if (shuttingDown) return;
      if (job.stopRequested) {
        job.status = 'stopped'; job.finishedAt = new Date().toISOString(); job.current = ''; save(); return;
      }
      job.status = 'scanning'; job.current = ''; save();
    }

    if (job.status === 'scanning') {
      if (!job.siteIds.length) {
        job.status = 'complete'; job.finishedAt = new Date().toISOString(); save(); return;
      }
      let scan = getState().runs.find(item => item.id === job.scanRunId);
      if (!scan) {
        if (runs.progress()) throw new Error('Ein anderer Scan läuft bereits.');
        const sites = getState().sites.filter(item => job.siteIds.includes(item.id) && !isExcluded(item.url, getState().exclusions));
        if (!sites.length) {
          job.status = 'complete'; job.finishedAt = new Date().toISOString(); save(); return;
        }
        scan = runs.start(sites, true);
        job.scanRunId = scan.id;
        save();
      }
      while (!shuttingDown && !scan.finishedAt) await new Promise(resolve => setTimeout(resolve, 500));
      if (shuttingDown) return;
      job.status = scan.status === 'complete' ? 'complete' : scan.status === 'stopped' ? 'stopped' : 'error';
      job.finishedAt = new Date().toISOString();
      save();
    }
  }

  function launch(job) {
    if (active || shuttingDown) throw new Error('Eine Unternehmensliste wird bereits verarbeitet.');
    active = job;
    Promise.resolve().then(() => process(job)).catch(error => {
      logger.error('Unternehmensliste konnte nicht verarbeitet werden:', error);
      job.status = 'error'; job.error = error.message; job.finishedAt = new Date().toISOString();
      try { save(); } catch (saveError) { logger.error('Speichern fehlgeschlagen:', saveError); }
    }).finally(() => { if (active === job) active = null; });
    return job;
  }

  function start(companies, sourceName = 'Direkte Eingabe') {
    if (active || runs.progress()) throw new Error('Bitte den laufenden Such- oder Scanvorgang abwarten.');
    if (!Array.isArray(companies) || !companies.length || companies.length > 100) throw new Error('Bitte 1 bis 100 Unternehmen angeben.');
    const job = { id: id(), startedAt: new Date().toISOString(), finishedAt: null,
      sourceName: String(sourceName).slice(0, 120),
      status: 'resolving', companies, total: companies.length, completed: 0, current: '',
      results: [], siteIds: [], scanRunId: null, stopRequested: false };
    const state = getState();
    state.companyJobs.unshift(job);
    state.companyJobs = state.companyJobs.slice(0, 10);
    save();
    return launch(job);
  }

  function resume() {
    const job = getState().companyJobs.find(item => !item.finishedAt && ['resolving', 'scanning'].includes(item.status));
    if (!job) return false;
    launch(job);
    return true;
  }

  function stop() {
    if (!active) return false;
    active.stopRequested = true;
    save();
    controller?.abort();
    if (active.status === 'scanning') runs.stop();
    return true;
  }

  async function shutdown() {
    shuttingDown = true;
    controller?.abort();
  }

  return { start, resume, stop, shutdown, isRunning };
}

module.exports = { createCompanyJobs };
