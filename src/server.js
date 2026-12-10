const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { timingSafeEqual } = require('node:crypto');
const { loadConfig } = require('./config');
const { getState, save, id, screenshotDir, dataDir } = require('./store');
const { parseInput, parseCompanyInput, normalizeUrl, isExcluded } = require('./import');
const { resolveCompany, freeWebCandidates, chooseCandidate, siteOrigin } = require('./company-resolver');
const { createCompanyJobs } = require('./company-jobs');
const { scanSite, browserPath } = require('./scanner');
const { createRunManager } = require('./runs');
const { csvCell } = require('./export');
const { createAuditPdf } = require('./audit-pdf');
const { summarizeChecks, ratedChecks, CRITERION_IDS } = require('./score');
const { associateCompanyName } = require('./company-links');
const { setManualCheck, clearManualCheck } = require('./manual-checks');
const { createAiService } = require('./ai');
const discovery = require('./discovery');

const config = loadConfig();
const PUBLIC = path.join(__dirname, '..', 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml' };
const RESPONSE_HEADERS = { 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer', 'Cross-Origin-Resource-Policy': 'same-origin', 'Cache-Control': 'no-store' };

function json(res, status, data) {
  res.writeHead(status, { ...RESPONSE_HEADERS, 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function sendFile(res, file) {
  fs.readFile(file, (error, content) => {
    if (error) return json(res, 404, { error: 'Datei nicht gefunden.' });
    res.writeHead(200, { ...RESPONSE_HEADERS, 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(content);
  });
}

async function body(req) {
  if (!req.headers['content-type']?.startsWith('application/json')) throw new Error('JSON erwartet.');
  const parts = []; let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > 18 * 1024 * 1024) throw new Error('Anfrage ist zu groß.');
    parts.push(part);
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8') || '{}');
}

function normalizedSite(site) {
  if (site.result?.status !== 'complete' || !Array.isArray(site.result.checks)) return site;
  const checks = ratedChecks(site.result.checks);
  const manualChecks = site.manualChecks && Object.fromEntries(
    Object.entries(site.manualChecks).filter(([criterionId]) => CRITERION_IDS.includes(criterionId))
  );
  const previousReview = site.result.aiReview;
  const historicalReview = previousReview && Array.isArray(previousReview.findings) &&
    previousReview.findings.some(finding => !CRITERION_IDS.includes(finding.id));
  const aiReview = historicalReview ? { ...previousReview,
    findings: previousReview.findings.filter(finding => CRITERION_IDS.includes(finding.id)),
    summary: 'Historische KI-Zweitprüfung mit früherem Kriterienkatalog; für eine aktuelle Einschätzung erneut scannen.'
  } : previousReview;
  const legacyConsent = site.result.checks.find(check => check.id === 'consentMode');
  const consentMode = site.result.consentMode || (legacyConsent ? {
    evidence: legacyConsent.automaticEvidence || legacyConsent.evidence || 'Historische Consent-Mode-Beobachtung ohne neue Messung.'
  } : null);
  const summary = summarizeChecks(checks);
  return { ...site, ...(manualChecks ? { manualChecks } : {}), result: {
    ...site.result, checks, consentMode, aiReview, score: summary.score, overallStatus: summary.overallStatus
  } };
}

function publicState() {
  const state = getState();
  const { companyLookupCache, ...visibleState } = state;
  const running = runs.progress();
  return { ...visibleState, companyJobs: state.companyJobs.map(({ companies, ...job }) => job),
    sites: state.sites.map(site => ({ ...normalizedSite(site), excluded: isExcluded(site.url, state.exclusions) })),
    running: running && { id: running.id, total: running.total, completed: running.completed, current: running.current,
      stopRequested: running.stopRequested, usage: running.usage },
    capabilities: { browser: !!browserPath(), brave: !!process.env.BRAVE_SEARCH_API_KEY }, ai: ai.publicConfig() };
}

function addSites(items) {
  const state = getState();
  const known = new Set(state.sites.map(s => s.url));
  let added = 0, excluded = 0;
  for (const item of items) {
    if (isExcluded(item.url, state.exclusions)) { excluded++; continue; }
    if (known.has(item.url)) continue;
    state.sites.push({ id: id(), ...item, status: 'pending', result: null, addedAt: new Date().toISOString() });
    known.add(item.url); added++;
  }
  save();
  return { added, excluded, duplicates: items.length - added - excluded };
}

function removeScreenshot(site) {
  const filename = site.result?.screenshot;
  if (/^[\da-f-]+\.jpg$/.test(filename || '')) {
    try { fs.unlinkSync(path.join(screenshotDir, filename)); } catch {}
  }
}

function eligible(site, filters) {
  if (isExcluded(site.url, getState().exclusions)) return false;
  if (filters?.industry && !(site.industry || '').toLowerCase().includes(filters.industry.toLowerCase())) return false;
  if (filters?.size && !(site.size || '').toLowerCase().includes(filters.size.toLowerCase())) return false;
  if (filters?.revenue && !(site.revenue || '').toLowerCase().includes(filters.revenue.toLowerCase())) return false;
  return true;
}

const ai = createAiService({ getState, save, dataDir, screenshotDir });
const runs = createRunManager({ getState, save, id, scanSite, isExcluded, removeScreenshot, reviewAi: ai.review });
const companyJobs = createCompanyJobs({ getState, save, id,
  resolveCompany: (company, options) => resolveCompany(company, { ...options, lookupCache: getState().companyLookupCache, saveLookupCache: save }),
  addSites, isExcluded, runs });

function authenticated(req) {
  if (!config.cloud) return true;
  const value = req.headers.authorization || '';
  if (!value.startsWith('Basic ') || value.length > 4096) return false;
  const supplied = Buffer.from(value.slice(6), 'base64');
  const expected = Buffer.from(`admin:${config.password}`);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

function denyAuthentication(res) {
  res.writeHead(401, { ...RESPONSE_HEADERS, 'WWW-Authenticate': 'Basic realm="ConsentAuge", charset="UTF-8"',
    'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ error: 'Anmeldung erforderlich.' }));
}

function exportData(res, format) {
  const sites = getState().sites.map(normalizedSite);
  if (format === 'json') {
    res.writeHead(200, { ...RESPONSE_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': 'attachment; filename="consentauge-ergebnisse.json"' });
    return res.end(JSON.stringify(sites, null, 2));
  }
  const header = ['URL', 'Unternehmen', 'Branche', 'Unternehmensgröße', 'Umsatz', 'Status', 'Geprüft am', 'Erfüllt (von 8)', ...CRITERION_IDS, 'Google Consent Mode (Information)'];
  const rows = sites.map(s => [s.url, s.companyNames?.join(', ') || s.name, s.industry, s.size, s.revenue, s.status, s.result?.checkedAt,
    s.result?.checks?.filter(c => c.status === 'pass').length || 0,
    ...CRITERION_IDS.map(k => s.result?.checks?.find(c => c.id === k)?.status || ''), s.result?.consentMode?.evidence || '']);
  res.writeHead(200, { ...RESPONSE_HEADERS, 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="consentauge-ergebnisse.csv"' });
  res.end('\uFEFF' + [header, ...rows].map(row => row.map(csvCell).join(';')).join('\r\n'));
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && req.url === '/healthz') return json(res, 200, { status: 'ok' });
    if (!config.allowedHosts.includes(req.headers.host)) return json(res, 403, { error: 'Host nicht erlaubt.' });
    if (!authenticated(req)) return denyAuthentication(res);
    const url = new URL(req.url, config.publicOrigin || `http://127.0.0.1:${config.port}`);
    if (req.method === 'GET' && url.pathname === '/api/state') return json(res, 200, publicState());
    if (req.method === 'GET' && url.pathname === '/api/ai/models') return json(res, 200, { models: await ai.listModels(url.searchParams.get('provider')) });
    if (req.method === 'GET' && url.pathname === '/api/ai/pricing') return json(res, 200, { pricing: ai.publicRate(url.searchParams.get('provider'), url.searchParams.get('model')) });
    if (req.method === 'GET' && url.pathname === '/api/export') return exportData(res, url.searchParams.get('format'));
    if (req.method === 'GET' && /^\/api\/sites\/[\da-f-]{36}\/audit\.pdf$/.test(url.pathname)) {
      const siteId = url.pathname.split('/')[3];
      const site = getState().sites.find(item => item.id === siteId);
      if (!site) return json(res, 404, { error: 'Webseite nicht gefunden.' });
      if (site.result?.status !== 'complete' || ratedChecks(site.result.checks).length < CRITERION_IDS.length) {
        return json(res, 409, { error: 'Für diese Webseite liegt kein vollständiger Scan vor.' });
      }
      const pdf = await createAuditPdf(site);
      const domain = new URL(site.url).hostname.replace(/^www\./, '').replace(/[^a-z0-9.-]/gi, '-').slice(0, 80);
      res.writeHead(200, { ...RESPONSE_HEADERS, 'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="consentauge-mini-audit-${domain}.pdf"`, 'Content-Length': pdf.length });
      return res.end(pdf);
    }
    if (req.method === 'GET' && /^\/api\/screenshots\/[\da-f-]+\.jpg$/.test(url.pathname)) return sendFile(res, path.join(screenshotDir, path.basename(url.pathname)));
    if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
      const origin = req.headers.origin;
      if (origin && !config.allowedOrigins.includes(origin)) return json(res, 403, { error: 'Fremder Ursprung nicht erlaubt.' });
      const data = await body(req);
      const state = getState();
      if (url.pathname === '/api/ai/connect') return json(res, 200, { models: await ai.connect(data.provider, data.apiKey), ai: ai.publicConfig() });
      if (url.pathname === '/api/ai/settings') return json(res, 200, { ai: await ai.configure(data) });
      if (url.pathname === '/api/ai/pricing') return json(res, 200, { pricing: ai.setRate(data.provider, data.model, data.pricing) });
      if (url.pathname === '/api/ai/disconnect') return json(res, 200, { ai: ai.disconnect(data.provider) });
      if (url.pathname === '/api/import') {
        const items = parseInput(data);
        if (!items.length) throw new Error('Keine gültigen URLs gefunden.');
        return json(res, 200, addSites(items));
      }
      if (url.pathname === '/api/company-import') {
        const companies = parseCompanyInput(data);
        if (!companies.length) throw new Error('Keine Unternehmensnamen gefunden.');
        if (data.replaceJobId) {
          const previous = state.companyJobs.find(job => job.id === data.replaceJobId);
          if (!previous || !previous.finishedAt) throw new Error('Abgeschlossene Unternehmensliste zum Ersetzen nicht gefunden.');
        }
        const job = companyJobs.start(companies, data.filename || 'Direkte Eingabe');
        if (data.replaceJobId) {
          state.companyJobs = state.companyJobs.filter(item => item.id !== data.replaceJobId);
          save();
        }
        return json(res, 202, { id: job.id, total: job.total });
      }
      if (url.pathname === '/api/company-import/retry') {
        const previous = state.companyJobs.find(job => job.id === data.id);
        if (!previous || !previous.finishedAt) throw new Error('Abgeschlossenen Firmenimport nicht gefunden.');
        const companies = previous.companies.filter((_, index) => previous.results[index]?.status === 'unresolved');
        if (!companies.length) throw new Error('Keine offenen Unternehmen zum erneuten Suchen vorhanden.');
        const job = companyJobs.start(companies);
        return json(res, 202, { id: job.id, total: job.total });
      }
      if (url.pathname === '/api/company-import/stop') {
        return json(res, 200, { stopping: companyJobs.stop() });
      }
      if (url.pathname === '/api/company-import/delete') {
        if (runs.progress() || companyJobs.isRunning()) throw new Error('Während eines Scans oder Firmenimports kann die Liste nicht gelöscht werden.');
        const previous = state.companyJobs.find(job => job.id === data.id);
        if (!previous || !previous.finishedAt) return json(res, 404, { error: 'Abgeschlossene Unternehmensliste nicht gefunden.' });
        state.companyJobs = state.companyJobs.filter(job => job.id !== data.id);
        save(); return json(res, 200, { deleted: 1 });
      }
      if (url.pathname === '/api/company-import/suggest') {
        const job = state.companyJobs.find(item => item.id === data.id);
        const index = data.index;
        if (!job?.finishedAt || !Number.isInteger(index) || index < 0 || job.results[index]?.status !== 'unresolved' || !job.companies[index]) {
          throw new Error('Offenes Unternehmen nicht gefunden.');
        }
        const candidates = await freeWebCandidates(job.companies[index], undefined, state.companyLookupCache, save);
        const proposals = chooseCandidate(candidates, Infinity).suggestions;
        const result = job.results[index];
        if (result.status !== 'unresolved') return json(res, 409, { error: 'Dieses Unternehmen wurde inzwischen bestätigt.' });
        result.suggestions = [...new Map([...(result.suggestions || []), ...proposals].map(item => [item.url, item])).values()].slice(0, 3);
        if (result.suggestions.length) result.reason = 'Mögliche Webseiten gefunden. Bitte vor dem Scan prüfen und bestätigen.';
        save(); return json(res, 200, { suggestions: result.suggestions });
      }
      if (url.pathname === '/api/company-import/confirm') {
        if (runs.progress() || companyJobs.isRunning()) throw new Error('Bitte den laufenden Such- oder Scanvorgang abwarten.');
        const job = state.companyJobs.find(item => item.id === data.id);
        const index = data.index;
        if (!job?.finishedAt || !Number.isInteger(index) || index < 0 || job.results[index]?.status !== 'unresolved' || !job.companies[index]) {
          throw new Error('Offenes Unternehmen nicht gefunden.');
        }
        const company = job.companies[index];
        const confirmedUrl = normalizeUrl(String(data.url || ''));
        if (!confirmedUrl || !siteOrigin(confirmedUrl)) throw new Error('Bitte eine gültige Unternehmenswebseite eingeben.');
        if (isExcluded(confirmedUrl, state.exclusions)) throw new Error('Diese Webseite steht auf der Negativliste.');
        const requested = new URL(confirmedUrl);
        const hostname = requested.hostname.replace(/^www\./, '');
        let site = state.sites.find(item => {
          const saved = new URL(item.url);
          return item.url === confirmedUrl || (requested.pathname === '/' && saved.pathname === '/'
            && saved.hostname.replace(/^www\./, '') === hostname);
        });
        let added = false;
        if (!site) {
          addSites([{ url: confirmedUrl, name: company.name, companyNames: [company.name], industry: company.industry,
            size: '', revenue: '', source: 'Manuell bestätigt' }]);
          site = state.sites.find(item => item.url === confirmedUrl);
          added = true;
        }
        if (!site) throw new Error('Webseite konnte nicht übernommen werden.');
        associateCompanyName(site, company.name);
        if (!job.siteIds.includes(site.id)) job.siteIds.push(site.id);
        job.results[index] = { name: company.name, status: added ? 'matched' : 'existing', url: site.url,
          source: 'Manuell bestätigt', confirmedAt: new Date().toISOString() };
        save(); return json(res, 200, { siteId: site.id, added });
      }
      if (url.pathname === '/api/exclusions') {
        const rule = String(data.rule || '').trim().toLowerCase().replace(/^https?:\/\//, '');
        if (!rule || rule.length > 300) throw new Error('Ungültige Negativlisten-Regel.');
        if (!state.exclusions.some(x => x.rule === rule)) state.exclusions.push({ id: id(), rule });
        save(); return json(res, 200, publicState());
      }
      if (url.pathname === '/api/exclusions/delete') {
        state.exclusions = state.exclusions.filter(x => x.id !== data.id);
        save(); return json(res, 200, publicState());
      }
      if (url.pathname === '/api/sites/delete') {
        if (runs.progress() || companyJobs.isRunning()) throw new Error('Während eines Scans oder Firmenimports können keine Seiten gelöscht werden.');
        const ids = Array.isArray(data.ids) ? data.ids : [data.id];
        if (!ids.length || ids.some(item => typeof item !== 'string') || ids.length > 5000) throw new Error('Bitte gültige Webseiten auswählen.');
        const toDelete = new Set(ids);
        const matched = state.sites.filter(site => toDelete.has(site.id));
        if (!matched.length) return json(res, 404, { error: 'Ausgewählte Webseiten nicht gefunden.' });
        matched.forEach(removeScreenshot);
        state.sites = state.sites.filter(site => !toDelete.has(site.id));
        for (const job of state.companyJobs) job.siteIds = (job.siteIds || []).filter(siteId => !toDelete.has(siteId));
        save(); return json(res, 200, { deleted: matched.length });
      }
      if (url.pathname === '/api/sites/manual-check') {
        if (runs.progress() || companyJobs.isRunning()) throw new Error('Während eines Scans kann kein Prüfbefund geändert werden.');
        const site = state.sites.find(item => item.id === data.siteId);
        if (!site) return json(res, 404, { error: 'Webseite nicht gefunden.' });
        if (data.clear === true) clearManualCheck(site, data.checkId);
        else setManualCheck(site, data.checkId, data.status, data.evidence);
        save(); return json(res, 200, { site });
      }
      if (url.pathname === '/api/discover') {
        if (companyJobs.isRunning()) throw new Error('Bitte den laufenden Firmenimport abwarten.');
        const provider = data.provider === 'brave' ? discovery.brave : discovery.wikidata;
        const items = await provider({ ...data, limit: Math.min(50, Math.max(1, Number(data.limit) || 30)) });
        return json(res, 200, { ...addSites(items), found: items.length });
      }
      if (url.pathname === '/api/scan') {
        if (runs.progress() || companyJobs.isRunning()) throw new Error('Ein Scan oder Firmenimport läuft bereits.');
        const selected = Array.isArray(data.ids) && data.ids.length ? state.sites.filter(s => data.ids.includes(s.id)) : state.sites.filter(s => eligible(s, data.filters));
        if (!selected.length) throw new Error('Keine Webseiten für den Scan ausgewählt.');
        if (selected.length > 100) throw new Error('Maximal 100 Webseiten pro Durchlauf.');
        const targets = selected.filter(s => !isExcluded(s.url, state.exclusions));
        if (!targets.length) throw new Error('Alle ausgewählten Webseiten stehen auf der Negativliste.');
        runs.start(targets, data.interaction !== false, data.ai === true ? ai.selectedScanConfig(true) : null);
        return json(res, 202, { started: targets.length });
      }
      if (url.pathname === '/api/scan/stop') {
        return json(res, 200, { stopping: runs.stop() });
      }
      return json(res, 404, { error: 'API-Endpunkt nicht gefunden.' });
    }
    if (req.method !== 'GET') return json(res, 405, { error: 'Methode nicht erlaubt.' });
    const pathname = url.pathname === '/' ? '/index.html' : url.pathname;
    const full = path.resolve(PUBLIC, '.' + pathname);
    if (!full.startsWith(PUBLIC + path.sep)) return json(res, 403, { error: 'Zugriff verweigert.' });
    return sendFile(res, full);
  } catch (error) { return json(res, 400, { error: error.message || 'Unbekannter Fehler.' }); }
});

server.listen(config.port, config.bindHost, () => {
  console.log(`ConsentAuge: ${config.publicOrigin || `http://127.0.0.1:${config.port}`}`);
  if (config.cloud && runs.resume()) console.log('Unterbrochener Scan wird fortgesetzt.');
  if (config.cloud && companyJobs.resume()) console.log('Unterbrochene Unternehmensliste wird fortgesetzt.');
});

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  server.close();
  await companyJobs.shutdown();
  await runs.shutdown();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());
