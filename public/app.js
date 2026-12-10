const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
let state = { sites: [], exclusions: [], runs: [], companyJobs: [], capabilities: {} };
let currentView = 'overview';
let currentSource = 'wikidata';
let scanDateSort = 'desc';
let selected = new Set();
let activeDetail = null;
let busy = false;
let companyBusy = false;
let suggestionsBusy = false;
let aiSettingsInitialized = false;
let aiScanInitialized = false;
let toastTimer;

function esc(value) { return String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]); }
function host(url) { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; } }
function shortDate(value) { return value ? new Date(value).toLocaleDateString('de-AT', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '–'; }
function scanDate(value) { return value ? new Date(value).toLocaleString('de-AT', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '–'; }
function euro(value) { return new Intl.NumberFormat('de-AT', { style: 'currency', currency: 'EUR', minimumFractionDigits: 2,
  maximumFractionDigits: value > 0 && value < .005 ? 6 : 2 }).format(value); }
function tokens(value) { return new Intl.NumberFormat('de-AT').format(value); }
function toast(message, error = false) { const el = $('#toast'); el.textContent = message; el.classList.toggle('error', error); el.classList.remove('hidden'); clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.add('hidden'), 4500); }
async function api(path, data) {
  const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data || {}) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Anfrage fehlgeschlagen.');
  return result;
}
async function refresh(silent = false) {
  try { const response = await fetch('/api/state', { cache: 'no-store' }); state = await response.json(); render(); }
  catch (error) { if (!silent) toast(error.message, true); }
}
function go(view) {
  currentView = view;
  $$('.view').forEach(el => el.classList.toggle('active', el.id === `view-${view}`));
  $$('.nav-item').forEach(el => el.classList.toggle('active', el.dataset.view === view));
  $('#crumb').textContent = { overview: 'Übersicht', sites: 'Webseiten', discover: 'Webseiten finden', exclusions: 'Negativliste', ai: 'KI-Prüfung' }[view];
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
function siteStatus(site) {
  if (site.excluded) return 'excluded';
  return site.status || 'pending';
}
function statusLabel(status) { return { pending: 'Ausstehend', complete: 'Geprüft', error: 'Fehler', scanning: 'Läuft …', excluded: 'Ausgeschlossen' }[status] || status; }
const CRITERIA = ['trackers', 'banner', 'parity', 'disclosure', 'legalLinks', 'legalViews', 'granularity', 'withdrawal'];
function resultCells(site) {
  const checks = CRITERIA.map(id => {
    const check = site.result?.checks?.find(c => c.id === id);
    const status = check?.status || 'unknown';
    const symbol = status === 'pass' ? '✓' : status === 'fail' ? '×' : status === 'notice' ? '!' : '·';
    const label = status === 'notice' ? 'Hinweis' : status === 'pass' ? 'Erfüllt' : status === 'fail' ? 'Nicht erfüllt' : 'Unklar';
    return `<td class="criterion-cell"><span class="result-dot ${status}" title="${esc(check?.label || id)}: ${label}. ${esc(check?.evidence || 'Noch nicht geprüft')}" aria-label="${esc(check?.label || id)}: ${label}">${symbol}</span></td>`;
  }).join('');
  const info = site.result?.consentMode?.evidence || 'Für diesen Scan noch keine Consent-Mode-Information erfasst.';
  return `${checks}<td class="consent-info-cell" title="${esc(info)}" aria-label="Google Consent Mode: ${esc(info)}">ⓘ</td>`;
}
function currentFilters() { return { industry: $('#industryFilter').value, size: $('#sizeFilter').value, revenue: $('#revenueFilter').value }; }
function filteredSites() {
  const query = $('#siteSearch').value.toLowerCase().trim();
  const status = $('#statusFilter').value;
  const filters = currentFilters();
  return state.sites.filter(site => {
    if (query && !`${site.url} ${site.name} ${(site.companyNames || []).join(' ')} ${site.industry}`.toLowerCase().includes(query)) return false;
    if (status && siteStatus(site) !== status) return false;
    if (filters.industry && !site.industry.toLowerCase().includes(filters.industry.toLowerCase())) return false;
    if (filters.size && !site.size.toLowerCase().includes(filters.size.toLowerCase())) return false;
    if (filters.revenue && !site.revenue.toLowerCase().includes(filters.revenue.toLowerCase())) return false;
    return true;
  });
}
function sortedSitesByScanDate(sites) {
  return sites.slice().sort((a, b) => {
    const aDate = Date.parse(a.result?.checkedAt || '');
    const bDate = Date.parse(b.result?.checkedAt || '');
    const aHasDate = Number.isFinite(aDate), bHasDate = Number.isFinite(bDate);
    if (aHasDate !== bHasDate) return aHasDate ? -1 : 1;
    if (aHasDate && aDate !== bDate) return scanDateSort === 'desc' ? bDate - aDate : aDate - bDate;
    return (a.name || host(a.url)).localeCompare(b.name || host(b.url), 'de');
  });
}
function fillFilter(id, values, label) {
  const el = $(id), current = el.value;
  const items = [...new Set(values.filter(Boolean))].sort((a,b) => a.localeCompare(b, 'de'));
  el.innerHTML = `<option value="">${esc(label)}</option>${items.map(v => `<option value="${esc(v)}">${esc(v)}</option>`).join('')}`;
  el.value = current;
}
function renderTable() {
  fillFilter('#industryFilter', state.sites.map(s => s.industry), 'Alle Branchen');
  fillFilter('#sizeFilter', state.sites.map(s => s.size), 'Alle Größen');
  fillFilter('#revenueFilter', state.sites.map(s => s.revenue), 'Alle Umsätze');
  const sites = sortedSitesByScanDate(filteredSites());
  $('#scanDateHeading').setAttribute('aria-sort', scanDateSort === 'desc' ? 'descending' : 'ascending');
  $('#scanDateSort').setAttribute('aria-label', `Nach Prüfdatum sortieren: ${scanDateSort === 'desc' ? 'neueste' : 'älteste'} zuerst. Reihenfolge umkehren`);
  $('#scanDateSort').title = scanDateSort === 'desc' ? 'Neueste Scans zuerst – klicken für älteste zuerst' : 'Älteste Scans zuerst – klicken für neueste zuerst';
  $('#scanDateArrow').textContent = scanDateSort === 'desc' ? '↓' : '↑';
  const existingIds = new Set(state.sites.map(site => site.id));
  selected = new Set([...selected].filter(id => existingIds.has(id)));
  $('#resultCount').textContent = state.sites.length;
  $('#tableFooter').textContent = `${sites.length} von ${state.sites.length} Webseiten · ${selected.size} ausgewählt`;
  $('#deleteSelected').disabled = selected.size === 0 || !!state.running || ['resolving', 'scanning'].includes(state.companyJobs?.[0]?.status);
  $('#deleteSelected').textContent = selected.size ? `${selected.size} markierte löschen` : 'Markierte löschen';
  $('#tableEmpty').classList.toggle('hidden', !!sites.length);
  $('.table-wrap').classList.toggle('hidden', !sites.length);
  $('#selectAll').checked = sites.length > 0 && sites.every(s => selected.has(s.id));
  $('#sitesTable').innerHTML = sites.map(site => {
    const status = siteStatus(site);
    const name = site.name || host(site.url);
    const subtitle = [host(site.url), ...(site.companyNames || [])].join(' · ');
    return `<tr><td class="select-cell"><input type="checkbox" data-select="${esc(site.id)}" ${selected.has(site.id) ? 'checked' : ''} aria-label="${esc(name)} auswählen"></td><td><div class="site-cell"><div class="site-avatar">${esc(host(site.url).charAt(0).toUpperCase())}</div><div class="site-main"><strong>${esc(name)}</strong><span title="${esc(subtitle)}">${esc(subtitle)}</span></div></div></td><td class="industry-cell" title="${esc(site.industry || 'Unbekannt')}">${esc(site.industry || 'Unbekannt')}</td><td><span class="status-pill ${status}">${statusLabel(status)}</span>${site.result?.aiReview?.status === 'complete' ? '<span class="ai-table-badge">+ KI</span>' : ''}</td>${resultCells(site)}<td class="scan-date-cell">${scanDate(site.result?.checkedAt)}</td><td><div class="row-actions"><button class="icon-button" data-detail="${esc(site.id)}" title="Details ansehen">›</button><button class="icon-button" data-delete="${esc(site.id)}" title="Entfernen" style="font-size:15px">×</button></div></td></tr>`;
  }).join('');
}
function renderOverview() {
  const checked = state.sites.filter(s => s.status === 'complete');
  const issues = checked.filter(s => s.result?.checks?.some(c => c.status === 'fail'));
  $('#metricSites').textContent = state.sites.length;
  $('#metricScanned').textContent = checked.length;
  $('#metricIssues').textContent = issues.length;
  $('#metricPending').textContent = state.sites.filter(s => s.status === 'pending').length;
  $('#navSiteCount').textContent = state.sites.length;
  $('#lastRunLabel').textContent = state.runs[0] ? `Letzter Scan: ${shortDate(state.runs[0].startedAt)}` : 'Noch kein Scan durchgeführt';
  const recent = checked.slice().sort((a,b) => (b.result?.checkedAt || '').localeCompare(a.result?.checkedAt || '')).slice(0, 4);
  $('#recentSites').innerHTML = recent.length ? recent.map(s => { const pass = s.result?.checks?.filter(c => c.status === 'pass').length || 0; const fail = s.result?.checks?.some(c => c.status === 'fail'); const notice = s.result?.checks?.filter(c => c.status === 'notice').length || 0; const unknown = s.result?.checks?.filter(c => c.status === 'unknown').length || 0; return `<div class="recent-item" data-detail="${esc(s.id)}"><div class="site-avatar">${esc(host(s.url).charAt(0).toUpperCase())}</div><div class="recent-text"><strong>${esc(s.name || host(s.url))}</strong><span>${esc(host(s.url))} · ${shortDate(s.result?.checkedAt)}</span></div><div class="recent-score ${fail ? 'bad' : notice ? 'notice' : unknown ? 'unknown' : 'good'}">${unknown === 8 ? '8 unklar' : `${pass}/8 erfüllt${notice ? ` · ${notice} Hinweis${notice === 1 ? '' : 'e'}` : ''}${unknown ? ` · ${unknown} unklar` : ''}`}</div></div>`; }).join('') : '<div class="recent-empty"><span>—</span>Noch keine Ergebnisse. Starte deinen ersten Scan.</div>';
  const running = state.running;
  $('#progressCard').classList.toggle('hidden', !running);
  if (running) { $('#progressText').textContent = `${running.completed} / ${running.total} · ${host(running.current) || 'Vorbereitung'}`; $('#progressFill').style.width = `${running.total ? running.completed / running.total * 100 : 0}%`; }
  $('#browserStatus').textContent = state.capabilities.browser ? 'Browser gefunden' : 'Browser fehlt';
  $('#browserStatus').classList.toggle('unavailable', !state.capabilities.browser);
  const companyActive = ['resolving', 'scanning'].includes(state.companyJobs?.[0]?.status);
  $('#heroScan').disabled = !!running || companyActive || !state.sites.length;
  $('#scanSelected').disabled = !!running || companyActive || !state.sites.length;
  renderUsage();
}
function renderUsage() {
  const run = state.runs?.[0];
  const total = state.usageTotals || { totalTokens: 0, costEur: 0, unpricedScans: 0, missingUsageScans: 0 };
  $('#usageTokens').textContent = `${total.missingUsageScans ? 'Mind. ' : ''}${tokens(total.totalTokens)} Token`;
  $('#usageEuro').textContent = !total.unpricedScans && !total.missingUsageScans ? euro(total.costEur) : '— €';
  if (!run) return;
  const usage = (state.running?.id === run.id ? state.running.usage : run.usage) ||
    (!run.ai ? { totalTokens: 0, costEur: 0, unpricedScans: 0, missingUsageScans: 0 } : null);
  const progress = state.running?.id === run.id ? `${state.running.completed} / ${state.running.total} geprüft` :
    `${run.completed || 0} ${run.completed === 1 ? 'Webseite' : 'Webseiten'}`;
  const runCost = usage && !usage.unpricedScans && !usage.missingUsageScans ? euro(usage.costEur) : '— €';
  $('#usageNote').textContent = `Letzter Lauf: ${progress} · ${usage ? tokens(usage.totalTokens) : '—'} Token · ${runCost}` +
    (total.unpricedScans || total.missingUsageScans ? ' · Kosten teils unbekannt' : '');
}
function renderCompanyJob() {
  const job = state.companyJobs?.[0];
  const panel = $('#companyJob');
  panel.classList.toggle('hidden', !job);
  $('#startCompanyImport').disabled = companyBusy || suggestionsBusy || !!state.running || ['resolving', 'scanning'].includes(job?.status);
  if (!job) return;
  const active = ['resolving', 'scanning'].includes(job.status);
  const matched = job.siteIds?.length || 0;
  const unresolved = job.results?.flatMap((item, index) => item.status === 'unresolved' ? [{ ...item, index }] : []) || [];
  const withoutSuggestions = unresolved.filter(item => !item.suggestions?.length).length;
  const excluded = job.results?.filter(item => item.status === 'excluded').length || 0;
  const status = { resolving: 'Webseiten werden gesucht', scanning: 'Cookie-Banner werden geprüft', complete: 'Abgeschlossen', stopped: 'Gestoppt', interrupted: 'Unterbrochen', error: 'Fehler' }[job.status] || job.status;
  const progress = job.status === 'scanning' && state.running?.id === job.scanRunId
    ? `${state.running.completed} von ${state.running.total} Webseiten geprüft`
    : `${job.completed} von ${job.total} Unternehmen bearbeitet`;
  const percent = job.status === 'scanning' ? (state.running?.total ? state.running.completed / state.running.total * 100 : 100)
    : job.total ? job.completed / job.total * 100 : 0;
  panel.innerHTML = `<div class="company-job-head"><div><span class="company-job-kicker">LETZTER FIRMENIMPORT</span><strong>${esc(job.sourceName || 'Unternehmensliste')}</strong><small>${esc(status)} · ${esc(progress)}${job.current ? ` · ${esc(job.current)}` : ''}</small></div>${active ? '<button class="text-button danger" id="stopCompanyImport">Stoppen</button>' : unresolved.length ? `<button class="text-button" id="retryCompanyImport" ${companyBusy || suggestionsBusy ? 'disabled' : ''}>Offene erneut suchen →</button>` : ''}</div>
    <div class="company-progress"><div style="width:${Math.min(100, Math.max(0, percent))}%"></div></div>
    <div class="company-stats"><span><b>${matched}</b> Webseiten gefunden</span><span><b>${unresolved.length}</b> offen</span><span><b>${excluded}</b> ausgeschlossen</span></div>
    ${job.error ? `<div class="inline-notice error">${esc(job.error)}</div>` : ''}
    ${unresolved.length ? `<div class="company-unresolved"><div class="company-unresolved-head"><h4>Diese Unternehmen bitte prüfen</h4>${!active && withoutSuggestions ? `<button class="text-button" id="findCompanySuggestions" ${suggestionsBusy ? 'disabled' : ''}>${suggestionsBusy ? 'Suche läuft …' : `Vorschläge für ${withoutSuggestions} suchen →`}</button>` : ''}</div>${unresolved.map(item => renderUnresolvedCompany(item, active)).join('')}</div>` : ''}
    <p class="company-job-note">Öffne einen Vorschlag zuerst zur Kontrolle. Erst „Bestätigen &amp; prüfen“ übernimmt die Webseite und startet den Scan. Falls kein Vorschlag passt, kannst du eine URL selbst eingeben.</p>
    ${active ? '' : `<div class="company-list-actions"><button class="button button-secondary button-small" id="replaceCompanyList" ${companyBusy ? 'disabled' : ''}>Liste neu hochladen</button><button class="text-button danger" id="deleteCompanyList" ${companyBusy ? 'disabled' : ''}>Liste löschen</button></div><p class="company-list-note">Beim Neu-Hochladen wird diese Liste ersetzt und ein neuer Scan gestartet. Beim Löschen der Liste bleiben bereits erstellte Prüfergebnisse erhalten.</p>`}`;
}
function renderUnresolvedCompany(item, active) {
  const disabled = active || companyBusy || suggestionsBusy ? 'disabled' : '';
  const suggestions = (item.suggestions || []).map(candidate => `<div class="company-suggestion-card"><a href="${esc(candidate.url)}" target="_blank" rel="noopener noreferrer">${esc(host(candidate.url))} ↗</a><small>${esc(candidate.label || 'Mögliche Webseite')}</small><small>${esc(candidate.source || 'Unbestätigter Vorschlag')} · bitte prüfen</small><button class="company-suggestion" data-company-confirm="${item.index}" data-company-url="${esc(candidate.url)}" ${disabled}>Bestätigen &amp; prüfen</button></div>`).join('');
  const searchUrl = `https://duckduckgo.com/?q=${encodeURIComponent(`${item.name} offizielle Webseite`)}`;
  return `<div class="company-unresolved-row"><div class="company-unresolved-main"><strong>${esc(item.name)}</strong><small>${esc(item.reason)}</small><a class="company-search-link" href="${esc(searchUrl)}" target="_blank" rel="noopener noreferrer">Im Web suchen ↗</a></div><div class="company-suggestions">${suggestions}<div class="company-manual"><input type="url" data-company-url-input="${item.index}" placeholder="https://webseite-des-unternehmens.de" aria-label="Webseite für ${esc(item.name)} eingeben"><button class="company-suggestion" data-company-manual="${item.index}" ${disabled}>URL bestätigen &amp; prüfen</button></div></div></div>`;
}
function renderExclusions() {
  $('#exclusionCount').textContent = state.exclusions.length;
  $('#exclusionList').innerHTML = state.exclusions.length ? state.exclusions.map(rule => `<div class="exclusion-row"><div class="exclusion-shield">⊘</div><strong>${esc(rule.rule)}</strong><button class="text-button" data-remove-rule="${esc(rule.id)}">Entfernen</button></div>`).join('') : '<div class="exclusion-empty">Die Negativliste ist leer.</div>';
}
function renderSource() {
  $$('.source-tab').forEach(tab => tab.classList.toggle('active', tab.dataset.source === currentSource));
  const brave = currentSource === 'brave';
  $('#sourceDescription').textContent = brave ? 'Breitere Websuche über die Brave API. Ein API-Schlüssel ist erforderlich; Größe und Umsatz sind oft unbekannt.' : 'Kostenfreie Firmensuche nach Name oder Branche in Wikidata; Größe und Umsatz können fehlen.';
  $('#sourceLabel').textContent = brave ? (state.capabilities.brave ? 'API VERBUNDEN' : 'API-SCHLÜSSEL FEHLT') : 'KOSTENFREI';
  $('#sourceLabel').style.color = brave && !state.capabilities.brave ? 'var(--red)' : '';
  $('#sourceLabel').style.background = brave && !state.capabilities.brave ? 'var(--red-bg)' : '';
}
function render() {
  renderOverview(); renderTable(); renderExclusions(); renderSource(); renderCompanyJob();
  renderAiStatus();
  if (!aiSettingsInitialized && state.ai) { aiSettingsInitialized = true; initAiSettings(); }
  if (activeDetail) { const site = state.sites.find(s => s.id === activeDetail); if (site) renderDetail(site); else closeDrawer(); }
}
function aiReady() { return !!(state.ai?.provider && state.ai?.model && state.ai.connected?.[state.ai.provider]); }
function renderAiStatus() {
  const ready = aiReady();
  const toggle = $('#aiScanToggle');
  toggle.disabled = !ready;
  if (!aiScanInitialized) { toggle.checked = ready && state.ai.enabled; aiScanInitialized = true; }
  if (!ready) toggle.checked = false;
  $('#aiStateBadge').textContent = ready ? (state.ai.enabled ? 'EINSATZBEREIT / AKTIV' : 'EINSATZBEREIT / OPTIONAL') : 'NICHT EINGERICHTET';
}
function setAiNotice(message, error = false) {
  const el = $('#aiNotice');
  el.textContent = message; el.classList.remove('hidden'); el.classList.toggle('error', error);
}
function showAiModels(models, selected = '') {
  const select = $('#aiModel');
  select.innerHTML = models.length ? `<option value="">Modell auswählen</option>${models.map(item => `<option value="${esc(item.id)}">${esc(item.label)}</option>`).join('')}` : '<option value="">Erst Anbieter verbinden</option>';
  select.disabled = !models.length;
  if (models.some(item => item.id === selected)) select.value = selected;
  void loadAiPricing();
}
async function loadAiPricing() {
  const provider = $('#aiProvider').value, model = $('#aiModel').value;
  const fields = { input: '#aiPriceInput', cached: '#aiPriceCached', write: '#aiPriceWrite', output: '#aiPriceOutput' };
  if (!model) {
    for (const field of Object.values(fields)) $(field).value = '';
    $('#aiPricingNote').textContent = 'Modell auswählen, um den Preis zu sehen.';
    return;
  }
  try {
    const response = await fetch(`/api/ai/pricing?provider=${encodeURIComponent(provider)}&model=${encodeURIComponent(model)}`);
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Preis konnte nicht geladen werden.');
    if ($('#aiProvider').value !== provider || $('#aiModel').value !== model) return;
    for (const [key, field] of Object.entries(fields)) $(field).value = result.pricing?.[key] ?? '';
    $('#aiPricingNote').textContent = result.pricing ?
      `${result.pricing.kind === 'custom' ? 'Eigener Preis' : 'Hinterlegter Standardpreis'} · USD je 1 Mio. Token. Eurobetrag wird mit EZB-Kurs geschätzt.` :
      'Für dieses Modell fehlt ein Preis. Trage die vier Werte aus der Preisliste des Anbieters ein.';
  } catch (error) { $('#aiPricingNote').textContent = error.message; }
}
async function saveAiPricing(reset = false) {
  try {
    const provider = $('#aiProvider').value, model = $('#aiModel').value;
    if (!model) throw new Error('Bitte zuerst ein Modell auswählen.');
    const pricing = reset ? null : { input: $('#aiPriceInput').value, cached: $('#aiPriceCached').value,
      write: $('#aiPriceWrite').value, output: $('#aiPriceOutput').value };
    await api('/api/ai/pricing', { provider, model, pricing });
    await loadAiPricing();
    toast(reset ? 'Standardpreis wiederhergestellt.' : 'Modellpreis gespeichert.');
  } catch (error) { setAiNotice(error.message, true); }
}
async function loadAiModels(provider = $('#aiProvider').value) {
  const connected = state.ai?.connected?.[provider];
  $('#aiConnection').textContent = connected ? 'Zugang hinterlegt. Der Schlüssel wird hier nicht angezeigt.' : 'Noch kein Zugang für diesen Anbieter hinterlegt.';
  $('#aiDisconnect').disabled = !connected;
  $('#aiReloadModels').disabled = !connected;
  if (!connected) { showAiModels([]); return; }
  $('#aiModel').disabled = true;
  try {
    const response = await fetch(`/api/ai/models?provider=${encodeURIComponent(provider)}`);
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Modelle konnten nicht geladen werden.');
    if ($('#aiProvider').value !== provider) return;
    showAiModels(result.models, state.ai.provider === provider ? state.ai.model : '');
  } catch (error) { showAiModels([]); setAiNotice(error.message, true); }
}
function initAiSettings() {
  $('#aiProvider').innerHTML = state.ai.providers.map(item => `<option value="${esc(item.id)}">${esc(item.label)}</option>`).join('');
  $('#aiProvider').value = state.ai.provider || 'openai';
  $('#aiDefault').checked = !!state.ai.enabled;
  loadAiModels();
}
async function connectAi() {
  const button = $('#aiConnect'); button.disabled = true;
  try {
    const provider = $('#aiProvider').value;
    const result = await api('/api/ai/connect', { provider, apiKey: $('#aiKey').value });
    $('#aiKey').value = '';
    state.ai = result.ai;
    $('#aiScanToggle').checked = aiReady() && state.ai.enabled;
    showAiModels(result.models, state.ai.provider === provider ? state.ai.model : '');
    $('#aiConnection').textContent = 'Zugang verbunden. Wähle jetzt ein Modell und speichere die Auswahl.';
    $('#aiDisconnect').disabled = false; $('#aiReloadModels').disabled = false;
    setAiNotice('Verbindung hergestellt. Das Modell ist jetzt auswählbar.');
    renderAiStatus();
  } catch (error) { setAiNotice(error.message, true); }
  finally { button.disabled = false; }
}
async function saveAiSettings() {
  try {
    const result = await api('/api/ai/settings', { provider: $('#aiProvider').value, model: $('#aiModel').value, enabled: $('#aiDefault').checked });
    state.ai = result.ai;
    $('#aiScanToggle').checked = state.ai.enabled;
    renderAiStatus();
    setAiNotice(state.ai.enabled ? 'KI-Prüfung ist für neue Scans aktiviert.' : 'Modell gespeichert. Du kannst die KI bei einzelnen Scans zuschalten.');
    toast('KI-Einstellungen gespeichert.');
  } catch (error) { setAiNotice(error.message, true); }
}
async function disconnectAi() {
  try {
    const provider = $('#aiProvider').value;
    const result = await api('/api/ai/disconnect', { provider });
    state.ai = result.ai;
    $('#aiKey').value = '';
    $('#aiDefault').checked = !!state.ai.enabled;
    $('#aiScanToggle').checked = false;
    showAiModels([]);
    renderAiStatus();
    $('#aiConnection').textContent = 'Zugang entfernt.';
    $('#aiDisconnect').disabled = true; $('#aiReloadModels').disabled = true;
    setAiNotice('Zugang entfernt. Bestehende Prüfergebnisse bleiben erhalten.');
  } catch (error) { setAiNotice(error.message, true); }
}
function renderEvidence(check) {
  const evidence = String(check.evidence || '');
  if (check.id !== 'trackers' || !/^(?:Vor Zustimmung|Nach Ablehnen) /m.test(evidence)) return `<p>${esc(evidence)}</p>`;
  const lines = evidence.split('\n');
  return `<div class="tracking-evidence">${lines.map(line => {
    const heading = line.match(/^(Vor Zustimmung|Nach Ablehnen) (auffällig|nicht eindeutig|technisch beobachtet, nicht als Auffälligkeit bewertet):$/);
    if (heading) return `<div class="tracking-subhead ${heading[2] === 'auffällig' ? 'fail' : heading[2] === 'nicht eindeutig' ? 'unknown' : 'info'}">${esc(line.slice(0, -1))}</div>`;
    return `<div class="tracking-line">${esc(line)}</div>`;
  }).join('')}</div>`;
}
function renderAiFinding(check, review) {
  const finding = review?.status === 'complete' ? review.findings?.find(item => item.id === check.id) : null;
  if (!finding) return '';
  const label = { pass: 'Erfüllt', fail: 'Nicht erfüllt', notice: 'Hinweis', unknown: 'Unklar' }[finding.status];
  return `<div class="ai-finding ${esc(finding.status)}"><span>KI-EINSCHÄTZUNG · ${label}</span><p>${esc(finding.evidence)}</p></div>`;
}
function renderDetail(site) {
  $('#detailTitle').textContent = site.name || host(site.url);
  const result = site.result;
  const checks = result?.checks?.length ? CRITERIA.map(id => result.checks.find(check => check.id === id) || {
    id, label: id,
    status: 'unknown', evidence: 'Dieses Kriterium wurde mit der früheren Scan-Version noch nicht geprüft. Bitte erneut scannen.'
  }) : [];
  const passed = checks.filter(c => c.status === 'pass').length;
  const failed = checks.filter(c => c.status === 'fail').length;
  const notices = checks.filter(c => c.status === 'notice').length;
  const unknown = checks.filter(c => c.status === 'unknown').length;
  const overall = failed ? 'red' : unknown ? 'gray' : notices ? 'yellow' : 'green';
  const consentInfo = result?.consentMode?.evidence || 'Für diesen Scan noch keine Consent-Mode-Information erfasst. Bitte erneut scannen.';
  $('#detailBody').innerHTML = `<a class="detail-url" href="${esc(site.url)}" target="_blank" rel="noopener noreferrer">${esc(site.url)} ↗</a>
    ${(site.companyNames || []).length ? `<div class="company-link-list"><span>ZUGEORDNETE UNTERNEHMEN</span><strong>${esc(site.companyNames.join(' · '))}</strong></div>` : ''}
    <div class="detail-meta"><div><span>BRANCHE</span><strong>${esc(site.industry || 'Unbekannt')}</strong></div><div><span>MITARBEITER</span><strong>${esc(site.size || 'Unbekannt')}</strong></div><div><span>UMSATZ</span><strong>${esc(site.revenue || 'Unbekannt')}</strong></div><div><span>QUELLE</span><strong>${esc(site.source || 'Import')}</strong></div></div>
    ${result?.status === 'blocked' ? `<div class="inline-notice error" style="margin:16px 0"><strong>Automatischer Scan blockiert</strong><p>${esc(result.error)}</p><p>Die Seite kann im normalen Browser erreichbar sein. Aus diesem Scan liegen keine belastbaren Cookie-Banner-Ergebnisse vor. Die optionale KI kann den Zugriffsschutz erkennen, aber die menschliche Sicherheitsprüfung nicht zuverlässig für den Prüf-Browser abschließen.</p></div>` : result?.status === 'error' ? `<div class="inline-notice error" style="margin:16px 0">${esc(result.error)}</div>` : ''}
    ${checks.length ? `<div class="detail-score"><div class="score-circle ${failed ? 'bad' : notices ? 'notice' : unknown ? 'unknown' : ''}">${unknown === checks.length ? '?' : `${passed}/8`}</div><div><strong>${passed} erfüllt · ${failed} auffällig · ${notices} Hinweis${notices === 1 ? '' : 'e'} · ${unknown} unklar</strong><span>Geprüft am ${shortDate(result.checkedAt)}</span></div></div>${result.aiReview?.status === 'complete' ? `<div class="ai-review-head"><strong>KI-Zweitprüfung · ${esc(result.aiReview.provider)} / ${esc(result.aiReview.model)}</strong><p>${esc(result.aiReview.summary)}</p><small>Zusätzliche Einschätzung. Die technische Bewertung bleibt getrennt.</small></div>` : result.aiReview?.status === 'error' ? `<div class="inline-notice error ai-review-head">KI-Prüfung nicht abgeschlossen: ${esc(result.aiReview.error)}</div>` : ''}<h3 class="detail-heading">Kriterien im Detail</h3>${checks.map(c => `<div class="check-row"><div class="check-icon ${esc(c.status)}">${c.status === 'pass' ? '✓' : c.status === 'fail' ? '×' : c.status === 'notice' ? '!' : '·'}</div><div class="check-content"><strong>${esc(c.label)}${c.manual ? ' <span class="manual-badge">MANUELL BESTÄTIGT</span>' : ''}</strong>${c.status === 'notice' ? '<span class="check-status notice">Hinweis</span>' : ''}${renderEvidence(c)}${renderAiFinding(c, result.aiReview)}${c.manual ? `<small class="check-auto">Automatisch: ${esc(c.automaticStatus || 'unbekannt')} · ${esc(c.automaticEvidence || '')}</small>` : ''}<button class="text-button check-edit" data-manual-check="${esc(c.id)}" data-site="${esc(site.id)}">${c.manual ? 'Befund bearbeiten' : 'Befund manuell korrigieren'} →</button></div></div>`).join('')}` : '<p class="drawer-note">Diese Webseite wurde noch nicht erfolgreich geprüft.</p>'}
    ${result?.status === 'complete' ? `<section class="consent-info-panel"><strong>GOOGLE CONSENT MODE · TECHNISCHE INFORMATION</strong><p>${esc(consentInfo)}</p><small>Diese Beobachtung wird nicht bewertet und zählt nicht zur Gesamtampel.</small></section>` : ''}
    ${result?.aiReview?.usage ? `<div class="ai-usage-inline"><strong>KI-Verbrauch dieser Webseite</strong><span>${tokens(result.aiReview.usage.totalTokens)} Token · ${typeof result.aiReview.usage.costEur === 'number' ? `ca. ${euro(result.aiReview.usage.costEur)}` : 'Euro-Schätzung nicht verfügbar'}</span></div>` : ''}
    ${result?.screenshot ? `<h3 class="detail-heading">Screenshot beim Laden</h3><img class="screenshot" src="/api/screenshots/${esc(result.screenshot)}" alt="Screenshot von ${esc(host(site.url))}">` : ''}
    ${result?.bannerText ? `<h3 class="detail-heading">Erkannter Banner-Text</h3><p class="drawer-note">${esc(result.bannerText)}</p>` : ''}
    <p class="drawer-note">Automatische technische Vorprüfung. Bei ungewöhnlichen CMP-Frames und unbekannten Trackern kann eine manuelle Nachprüfung nötig sein.</p>
    <div class="detail-actions">${result?.status === 'complete' && checks.length === 8 ? `<a class="button button-primary" href="/api/sites/${esc(site.id)}/audit.pdf" download>↓ Mini-Audit PDF</a>` : ''}<button class="button button-secondary" data-rescan="${esc(site.id)}">↻ Erneut prüfen</button><button class="button button-secondary" data-delete="${esc(site.id)}">Entfernen</button></div>`;
  const scoreCircle = $('#detailBody .score-circle');
  if (scoreCircle) {
    scoreCircle.classList.remove('bad', 'notice', 'unknown');
    scoreCircle.classList.add({ red: 'bad', yellow: 'notice', gray: 'unknown', green: 'good' }[overall]);
    $('#detailBody .detail-score strong').prepend(`Gesamtampel: ${{ red: 'Rot', yellow: 'Gelb', gray: 'Grau', green: 'Grün' }[overall]} · `);
  }
}
function openDrawer(id) { activeDetail = id; const site = state.sites.find(s => s.id === id); if (!site) return; renderDetail(site); $('#drawerBackdrop').classList.remove('hidden'); $('#detailDrawer').classList.add('open'); }
function closeDrawer() { activeDetail = null; $('#drawerBackdrop').classList.add('hidden'); $('#detailDrawer').classList.remove('open'); }
function openManualCheck(siteId, checkId) {
  const site = state.sites.find(item => item.id === siteId);
  const check = site?.result?.checks?.find(item => item.id === checkId);
  if (!check) return;
  const dialog = $('#manualCheckDialog');
  dialog.dataset.siteId = siteId;
  dialog.dataset.checkId = checkId;
  $('#manualCheckTitle').textContent = check.label;
  $('#manualCheckStatus').value = check.status;
  $('#manualCheckNote').value = site.manualChecks?.[checkId]?.evidence || '';
  $('#clearManualCheck').hidden = !check.manual;
  dialog.showModal();
}
async function saveManualCheck(clear = false) {
  const dialog = $('#manualCheckDialog');
  try {
    await api('/api/sites/manual-check', { siteId: dialog.dataset.siteId, checkId: dialog.dataset.checkId,
      ...(clear ? { clear: true } : { status: $('#manualCheckStatus').value, evidence: $('#manualCheckNote').value }) });
    dialog.close();
    await refresh(true);
    toast(clear ? 'Manuelle Korrektur entfernt.' : 'Manueller Befund gespeichert.');
  } catch (error) { toast(error.message, true); }
}
async function importText() {
  const text = $('#urlInput').value.trim();
  if (!text) return toast('Bitte mindestens eine URL eingeben.', true);
  try { const result = await api('/api/import', { text }); $('#urlInput').value = ''; await refresh(true); toast(`${result.added} Webseiten hinzugefügt${result.excluded ? `, ${result.excluded} ausgeschlossen` : ''}.`); }
  catch (error) { toast(error.message, true); }
}
async function importFile(file) {
  if (!file) return;
  if (file.size > 12 * 1024 * 1024) return toast('Datei ist größer als 12 MB.', true);
  const reader = new FileReader();
  reader.onload = async () => {
    try { const content = String(reader.result).split(',')[1]; const result = await api('/api/import', { filename: file.name, content }); $('#filePicked').textContent = `${file.name}: ${result.added} hinzugefügt, ${result.duplicates} bereits vorhanden, ${result.excluded} ausgeschlossen.`; $('#filePicked').classList.remove('hidden'); await refresh(true); toast(`${result.added} Webseiten aus ${file.name} hinzugefügt.`); }
    catch (error) { toast(error.message, true); }
  };
  reader.readAsDataURL(file);
}
async function startCompanyImport(data, endpoint = '/api/company-import') {
  if (companyBusy || suggestionsBusy) return;
  companyBusy = true;
  $('#startCompanyImport').disabled = true;
  try {
    const result = await api(endpoint, data);
    $('#companyInput').value = '';
    $('#companyFileInput').value = '';
    await refresh(true);
    toast(`${result.total} Unternehmen übernommen. Die Webseiten werden jetzt gesucht und geprüft.`);
  } catch (error) { toast(error.message, true); }
  finally { companyBusy = false; $('#companyFileInput').value = ''; $('#replaceCompanyFileInput').value = ''; renderCompanyJob(); }
}
async function findCompanySuggestions() {
  if (suggestionsBusy || companyBusy) return;
  const job = state.companyJobs[0];
  const missing = job.results.flatMap((item, index) => item.status === 'unresolved' && !item.suggestions?.length ? [index] : []);
  if (!missing.length) return;
  suggestionsBusy = true;
  renderCompanyJob();
  let found = 0, failed = 0;
  for (const [position, index] of missing.entries()) {
    const button = $('#findCompanySuggestions');
    if (button) button.textContent = `Websuche ${position + 1} / ${missing.length} …`;
    try { const result = await api('/api/company-import/suggest', { id: job.id, index }); if (result.suggestions.length) found++; }
    catch { failed++; }
  }
  suggestionsBusy = false;
  await refresh(true);
  toast(`${found} Unternehmen mit Vorschlägen${failed ? ` · ${failed} Suchanfragen fehlgeschlagen` : ''}.`);
}
async function confirmCompanyUrl(index, url) {
  try {
    const result = await api('/api/company-import/confirm', { id: state.companyJobs[0].id, index, url });
    await refresh(true);
    await startScan([result.siteId]);
  } catch (error) { toast(error.message, true); }
}
async function importCompanyFile(file, replaceJobId = null) {
  if (!file) return;
  if (file.size > 12 * 1024 * 1024) {
    $('#companyFileInput').value = '';
    $('#replaceCompanyFileInput').value = '';
    return toast('Datei ist größer als 12 MB.', true);
  }
  const reader = new FileReader();
  reader.onload = () => startCompanyImport({ filename: file.name, content: String(reader.result).split(',')[1], ...(replaceJobId ? { replaceJobId } : {}) });
  reader.readAsDataURL(file);
}
async function deleteSelectedSites() {
  const ids = [...selected].filter(id => state.sites.some(site => site.id === id));
  if (!ids.length) return;
  if (!await confirmAction('Markierte Prüfergebnisse löschen?', `${ids.length} Webseiten und ihre Prüfergebnisse werden dauerhaft entfernt.`, `${ids.length} löschen`)) return;
  try {
    const result = await api('/api/sites/delete', { ids });
    selected.clear();
    await refresh(true);
    toast(`${result.deleted} Webseiten und Prüfergebnisse gelöscht.`);
  } catch (error) { toast(error.message, true); }
}
function confirmAction(title, message, label) {
  const dialog = $('#actionDialog');
  $('#actionTitle').textContent = title;
  $('#actionMessage').textContent = message;
  $('#confirmAction').textContent = label;
  dialog.returnValue = '';
  return new Promise(resolve => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm'), { once: true });
    dialog.showModal();
  });
}
async function startScan(ids = null) {
  try {
    const result = await api('/api/scan', { ids: ids || [...selected], filters: ids || selected.size ? {} : currentFilters(), interaction: $('#interactionToggle').checked, ai: $('#aiScanToggle').checked });
    selected.clear(); await refresh(true); go('overview'); toast(`Scan für ${result.started} Webseiten gestartet.`);
  } catch (error) { toast(error.message, true); }
}
async function discover() {
  if (busy) return;
  const data = { provider: currentSource, keyword: $('#discoverKeyword').value.trim(), industry: $('#discoverIndustry').value.trim(), country: $('#discoverCountry').value, limit: Number($('#discoverLimit').value), minEmployees: $('#minEmployees').value, maxEmployees: $('#maxEmployees').value, minRevenue: $('#minRevenue').value, maxRevenue: $('#maxRevenue').value, includeUnknown: $('#includeUnknown').checked };
  const button = $('#discoverButton'); busy = true; button.disabled = true; button.textContent = 'Suche läuft …';
  try { const result = await api('/api/discover', data); await refresh(true); const notice = $('#discoverNotice'); notice.classList.remove('hidden', 'error'); notice.textContent = `${result.found} passende Treffer · ${result.added} neue Webseiten hinzugefügt · ${result.excluded} ausgeschlossen · ${result.duplicates} bereits vorhanden.`; toast(`${result.added} neue Webseiten gefunden.`); }
  catch (error) { const notice = $('#discoverNotice'); notice.classList.remove('hidden'); notice.classList.add('error'); notice.textContent = error.message; toast(error.message, true); }
  finally { busy = false; button.disabled = false; button.textContent = 'Webseiten finden ↗'; }
}
document.addEventListener('click', async event => {
  const nav = event.target.closest('[data-view]'); if (nav) return go(nav.dataset.view);
  const goButton = event.target.closest('[data-go]'); if (goButton) return go(goButton.dataset.go);
  const detail = event.target.closest('[data-detail]'); if (detail) return openDrawer(detail.dataset.detail);
  const manualCheck = event.target.closest('[data-manual-check]'); if (manualCheck) return openManualCheck(manualCheck.dataset.site, manualCheck.dataset.manualCheck);
  const remove = event.target.closest('[data-delete]'); if (remove) { try { await api('/api/sites/delete', { id: remove.dataset.delete }); selected.delete(remove.dataset.delete); await refresh(true); toast('Webseite entfernt.'); } catch (error) { toast(error.message, true); } return; }
  const rule = event.target.closest('[data-remove-rule]'); if (rule) { try { await api('/api/exclusions/delete', { id: rule.dataset.removeRule }); await refresh(true); toast('Regel entfernt.'); } catch (error) { toast(error.message, true); } return; }
  const rescan = event.target.closest('[data-rescan]'); if (rescan) { closeDrawer(); return startScan([rescan.dataset.rescan]); }
  const source = event.target.closest('[data-source]'); if (source) { currentSource = source.dataset.source; return renderSource(); }
  if (event.target.closest('#stopCompanyImport')) { try { await api('/api/company-import/stop'); await refresh(true); toast('Firmenimport wird gestoppt.'); } catch (error) { toast(error.message, true); } return; }
  if (event.target.closest('#retryCompanyImport')) return startCompanyImport({ id: state.companyJobs[0].id }, '/api/company-import/retry');
  if (event.target.closest('#findCompanySuggestions')) return findCompanySuggestions();
  if (event.target.closest('#replaceCompanyList')) {
    $('#replaceCompanyFileInput').dataset.jobId = state.companyJobs[0].id;
    $('#replaceCompanyFileInput').click();
    return;
  }
  if (event.target.closest('#deleteCompanyList')) {
    const job = state.companyJobs[0];
    if (!await confirmAction('Unternehmensliste löschen?', `Die Liste „${job.sourceName || 'Unternehmensliste'}“ wird entfernt. Bereits geprüfte Webseiten bleiben erhalten.`, 'Liste löschen')) return;
    try { await api('/api/company-import/delete', { id: job.id }); await refresh(true); toast('Unternehmensliste gelöscht. Prüfergebnisse bleiben erhalten.'); }
    catch (error) { toast(error.message, true); }
    return;
  }
  const suggestion = event.target.closest('[data-company-confirm]');
  if (suggestion) return confirmCompanyUrl(Number(suggestion.dataset.companyConfirm), suggestion.dataset.companyUrl);
  const manual = event.target.closest('[data-company-manual]');
  if (manual) return confirmCompanyUrl(Number(manual.dataset.companyManual), $(`[data-company-url-input="${manual.dataset.companyManual}"]`).value.trim());
});
document.addEventListener('change', event => {
  if (event.target.matches('[data-select]')) { event.target.checked ? selected.add(event.target.dataset.select) : selected.delete(event.target.dataset.select); renderTable(); }
});
$('#selectAll').addEventListener('change', event => { for (const site of filteredSites()) event.target.checked ? selected.add(site.id) : selected.delete(site.id); renderTable(); });
$('#clearSelection').addEventListener('click', () => { selected.clear(); renderTable(); });
$('#scanDateSort').addEventListener('click', () => { scanDateSort = scanDateSort === 'desc' ? 'asc' : 'desc'; renderTable(); });
$('#deleteSelected').addEventListener('click', deleteSelectedSites);
$('#cancelAction').addEventListener('click', () => $('#actionDialog').close('cancel'));
$('#confirmAction').addEventListener('click', () => $('#actionDialog').close('confirm'));
$('#cancelManualCheck').addEventListener('click', () => $('#manualCheckDialog').close());
$('#saveManualCheck').addEventListener('click', () => saveManualCheck());
$('#clearManualCheck').addEventListener('click', () => saveManualCheck(true));
['siteSearch','industryFilter','sizeFilter','revenueFilter','statusFilter'].forEach(id => $(`#${id}`).addEventListener(id === 'siteSearch' ? 'input' : 'change', renderTable));
$('#importTop').addEventListener('click', () => { go('sites'); $('#importPanel').scrollIntoView({ behavior: 'smooth' }); });
$('#importUrls').addEventListener('click', importText);
$('#fileInput').addEventListener('change', event => importFile(event.target.files[0]));
$('#startCompanyImport').addEventListener('click', () => {
  const text = $('#companyInput').value.trim();
  if (!text) return toast('Bitte mindestens ein Unternehmen eingeben oder eine Datei auswählen.', true);
  startCompanyImport({ text });
});
$('#companyFileInput').addEventListener('change', event => importCompanyFile(event.target.files[0]));
$('#replaceCompanyFileInput').addEventListener('change', event => importCompanyFile(event.target.files[0], event.target.dataset.jobId));
$('#companyDropzone').addEventListener('dragover', event => { event.preventDefault(); event.currentTarget.classList.add('dragover'); });
$('#companyDropzone').addEventListener('dragleave', event => event.currentTarget.classList.remove('dragover'));
$('#companyDropzone').addEventListener('drop', event => { event.preventDefault(); event.currentTarget.classList.remove('dragover'); importCompanyFile(event.dataTransfer.files[0]); });
$('#dropzone').addEventListener('dragover', event => { event.preventDefault(); event.currentTarget.classList.add('dragover'); });
$('#dropzone').addEventListener('dragleave', event => event.currentTarget.classList.remove('dragover'));
$('#dropzone').addEventListener('drop', event => { event.preventDefault(); event.currentTarget.classList.remove('dragover'); importFile(event.dataTransfer.files[0]); });
$('#heroScan').addEventListener('click', () => startScan());
$('#scanSelected').addEventListener('click', () => startScan());
$('#stopScan').addEventListener('click', async () => { try { await api('/api/scan/stop'); toast('Scan wird gestoppt.'); } catch (error) { toast(error.message, true); } });
$('#discoverButton').addEventListener('click', discover);
$('#aiProvider').addEventListener('change', () => loadAiModels());
$('#aiModel').addEventListener('change', () => loadAiPricing());
$('#aiConnect').addEventListener('click', connectAi);
$('#aiReloadModels').addEventListener('click', () => loadAiModels());
$('#aiSave').addEventListener('click', saveAiSettings);
$('#aiSavePricing').addEventListener('click', () => saveAiPricing());
$('#aiResetPricing').addEventListener('click', () => saveAiPricing(true));
$('#aiDisconnect').addEventListener('click', disconnectAi);
$('#addExclusion').addEventListener('click', async () => { const input = $('#exclusionInput'); try { await api('/api/exclusions', { rule: input.value }); input.value = ''; await refresh(true); toast('Regel hinzugefügt.'); } catch (error) { toast(error.message, true); } });
$('#exclusionInput').addEventListener('keydown', event => { if (event.key === 'Enter') $('#addExclusion').click(); });
$('#exportCsv').addEventListener('click', () => location.href = '/api/export?format=csv');
$('#exportJson').addEventListener('click', () => location.href = '/api/export?format=json');
$('#closeDrawer').addEventListener('click', closeDrawer);
$('#drawerBackdrop').addEventListener('click', closeDrawer);
document.addEventListener('keydown', event => { if (event.key === 'Escape') closeDrawer(); });
refresh(); setInterval(() => { if (state.running || ['resolving', 'scanning'].includes(state.companyJobs?.[0]?.status)) refresh(true); }, 1800);
