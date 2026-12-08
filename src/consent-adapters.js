'use strict';

// Every adapter reports optional consent as booleans. Identifiers and timestamps are
// deliberately omitted: they may change even when both buttons save the same choice.
const CONSENT_STATE_SCRIPT = `(async () => {
  const consentKey = /consent|cookie|privacy|cmp|(^|[_-])uc([_-]|$)|tcf|choice|optanon|didomi|borlabs|ccm/i;
  const hash = value => {
    let result = 2166136261;
    for (let index = 0; index < value.length; index++) result = Math.imul(result ^ value.charCodeAt(index), 16777619);
    return (result >>> 0).toString(16);
  };
  const entries = [];
  for (const label of ['local', 'session']) {
    try {
      const storage = label === 'local' ? localStorage : sessionStorage;
      for (let index = 0; index < Math.min(storage.length, 200); index++) {
        const key = storage.key(index);
        if (key && consentKey.test(key)) entries.push(label + ':' + key + ':' + hash(storage.getItem(key) || ''));
      }
    } catch {}
  }
  try {
    for (const cookie of document.cookie.split(';')) {
      const separator = cookie.indexOf('=');
      if (separator < 0) continue;
      const key = cookie.slice(0, separator).trim();
      if (consentKey.test(key)) entries.push('cookie:' + key + ':' + hash(cookie.slice(separator + 1)));
    }
  } catch {}
  const adapters = {};
  let googleConsentHistory = null;
  const boolMap = values => Object.fromEntries(Object.entries(values || {}).filter(([, value]) => typeof value === 'boolean').sort(([a], [b]) => a.localeCompare(b)));
  try {
    if (typeof window.__tcfapi === 'function') {
      const tc = await Promise.race([
        new Promise(resolve => {
          window.__tcfapi('addEventListener', 2, (data, success) => {
            if (success && data?.eventStatus && data.eventStatus !== 'cmpuishown') resolve(data);
            else if (!success) resolve(null);
          });
        }),
        new Promise(resolve => setTimeout(() => resolve(null), 450))
      ]);
      if (tc?.purpose?.consents) adapters.tcf = boolMap(tc.purpose.consents);
    }
  } catch {}
  try {
    const layer = Array.isArray(window.dataLayer) ? window.dataLayer : [];
    const google = {}, defaults = {}, updates = {};
    let defaultSeen = false, updateSeen = false;
    for (const item of layer) {
      if (item?.[0] === 'consent' && ['default', 'update'].includes(item[1]) && item[2]) {
        const target = item[1] === 'default' ? defaults : updates;
        if (item[1] === 'default') defaultSeen = true;
        else updateSeen = true;
        for (const key of ['ad_storage', 'analytics_storage', 'ad_user_data', 'ad_personalization'])
          if (item[2][key] === 'granted' || item[2][key] === 'denied') {
            target[key] = item[2][key] === 'granted';
            google[key] = target[key];
          }
      }
    }
    if (Object.keys(google).length) adapters.googleConsentMode = boolMap(google);
    googleConsentHistory = { defaultSeen, updateSeen, defaults: boolMap(defaults), updates: boolMap(updates) };
  } catch {}
  try {
    const api = window.__ucCmp || window.UC_UI;
    if (typeof api?.getServicesBaseInfo === 'function') {
      const services = await Promise.race([Promise.resolve(api.getServicesBaseInfo()), new Promise(resolve => setTimeout(() => resolve(null), 450))]);
      const statuses = {};
      for (const service of services || []) {
        const value = service.consent?.status ?? service.consent;
        if (typeof value === 'boolean' && !/essential|notwendig|erforderlich/i.test(service.category?.name || service.category || ''))
          statuses[service.id || service.name] = value;
      }
      if (Object.keys(statuses).length) adapters.usercentrics = boolMap(statuses);
    }
    if (!adapters.usercentrics) {
      const latest = [...(Array.isArray(window.dataLayer) ? window.dataLayer : [])].reverse().find(item => item?.event === 'consent_status');
      if (latest) {
        const statuses = Object.fromEntries(Object.entries(latest).filter(([key, value]) => typeof value === 'boolean' &&
          !/usercentrics consent management platform|essential|notwendig/i.test(key)));
        if (Object.keys(statuses).length) adapters.usercentrics = boolMap(statuses);
      }
    }
  } catch {}
  try {
    const consent = window.Cookiebot?.consent;
    if (consent) adapters.cookiebot = boolMap({ preferences: consent.preferences, statistics: consent.statistics, marketing: consent.marketing });
  } catch {}
  try {
    const groups = String(window.OnetrustActiveGroups || '').split(',').filter(Boolean).sort();
    if (groups.length) adapters.oneTrust = { groups: groups.join(',') };
  } catch {}
  try {
    const state = window.Didomi?.getCurrentUserStatus?.();
    if (state) {
      const statuses = {};
      for (const [kind, items] of [['purpose', state.purposes], ['vendor', state.vendors]])
        for (const [id, value] of Object.entries(items || {})) if (typeof value?.enabled === 'boolean') statuses[kind + ':' + id] = value.enabled;
      if (Object.keys(statuses).length) adapters.didomi = boolMap(statuses);
    }
  } catch {}
  let required = null;
  try { if (typeof window.UC_UI?.isConsentRequired === 'function') required = window.UC_UI.isConsentRequired(); } catch {}
  return { fingerprint: entries.sort().join('|'), required, adapters, googleConsentHistory };
})()`;

function sameDecision(accept, reject) {
  if (!accept || !reject) return false;
  let compared = 0;
  for (const name of Object.keys(accept.adapters || {})) {
    const left = accept.adapters[name], right = reject.adapters?.[name];
    if (!right) continue;
    const keys = Object.keys(left).filter(key => key in right);
    if (!keys.length) continue;
    compared++;
    if (keys.some(key => left[key] !== right[key])) return false;
  }
  if (compared) return true;
  const hasAdapter = Object.keys(accept.adapters || {}).length && Object.keys(reject.adapters || {}).length;
  return !hasAdapter && !!accept.fingerprint && accept.fingerprint === reject.fingerprint;
}

function googleConsentSignals(requests) {
  const found = [];
  for (const request of requests || []) {
    try {
      const url = new URL(request);
      if (!/google|doubleclick/i.test(url.hostname)) continue;
      const gcs = url.searchParams.get('gcs'), gcd = url.searchParams.get('gcd');
      if (gcs || gcd) found.push({ host: url.hostname, gcs: gcs || null, gcd: gcd || null,
        adStorage: /^G1[01][01]$/.test(gcs || '') ? gcs[2] === '1' ? 'granted' : 'denied' : 'unknown',
        analyticsStorage: /^G1[01][01]$/.test(gcs || '') ? gcs[3] === '1' ? 'granted' : 'denied' : 'unknown' });
    } catch {}
  }
  return found;
}

function evaluateGoogleConsentMode({ initialState, accept, initialRequests = [], acceptedRequests = [] } = {}) {
  const before = accept?.consentBefore?.googleConsentHistory || initialState?.googleConsentHistory;
  const initial = initialState?.googleConsentHistory;
  const after = accept?.consentState?.googleConsentHistory;
  const beforeSignals = googleConsentSignals(initialRequests).filter(item => item.gcs && item.adStorage !== 'unknown');
  const afterSignals = googleConsentSignals(acceptedRequests).filter(item => item.gcs && item.adStorage !== 'unknown');
  if ([...Object.values(initial?.defaults || {}), ...Object.values(before?.defaults || {})].some(value => value === true) || beforeSignals.some(item =>
    item.adStorage === 'granted' || item.analyticsStorage === 'granted')) return {
    status: 'fail', evidence: 'Google Consent Mode meldet bereits vor einer Entscheidung einen gewährten optionalen Consent-Zustand.' };
  const changedByCommand = after?.updateSeen && Object.keys(after.updates || {}).some(key =>
    before?.defaults?.[key] === false && before?.updates?.[key] !== true && after.updates[key] === true);
  const changedOnWire = beforeSignals.some(first => afterSignals.some(last =>
    first.adStorage === 'denied' && last.adStorage === 'granted' ||
    first.analyticsStorage === 'denied' && last.analyticsStorage === 'granted'));
  if (changedByCommand && (before?.defaultSeen || after?.defaultSeen)) return {
    status: 'pass', evidence: 'Google Consent Mode: Standardzustand und Aktualisierung nach Zustimmung in der Data Layer beobachtet.' };
  if (changedOnWire) return { status: 'pass', evidence: 'Google Consent Mode: Einwilligungssignal in Google-Anfragen wechselte nach Zustimmung von denied zu granted.' };
  const googleMeasurement = [...initialRequests, ...acceptedRequests].some(request => {
    try { const url = new URL(request); return /(^|\.)(google-analytics\.com|analytics\.google\.com|googleadservices\.com|doubleclick\.net)$/.test(url.hostname) ||
      /(^|\.)(googletagmanager\.com)$/.test(url.hostname) && /\/gtag\/js/.test(url.pathname); } catch { return false; }
  });
  // Manche CMPs (z. B. Usercentrics) senden ein Consent-Update auch ohne Google-Dienste; erst ein Standardzustand deutet auf eingebundene Google-Tags.
  const defaultSeen = [initial, before, after].some(history => history?.defaultSeen);
  if (!googleMeasurement && !defaultSeen && accept?.dismissed) return { status: 'pass', evidence: 'Keine Google-Messdienste vor oder nach der Zustimmung beobachtet; Google Consent Mode ist hier nicht erforderlich.' };
  if (!googleMeasurement && accept?.dismissed) return { status: 'unknown', evidence: 'Ein Consent-Mode-Standardzustand ist gesetzt, aber vor und nach der Zustimmung wurden keine Google-Messdienste beobachtet.' };
  if (!googleMeasurement) return { status: 'unknown', evidence: 'Keine Google-Messdienste vor der Entscheidung beobachtet; ob sie nach einer Zustimmung geladen werden, wurde nicht getestet.' };
  if (!accept?.dismissed) return { status: 'unknown', evidence: 'Google-Messdienste beobachtet; eine Zustimmung und anschließende Aktualisierung konnten nicht zuverlässig getestet werden.' };
  if (!before?.defaultSeen && !after?.defaultSeen && !beforeSignals.length && !afterSignals.length) return {
    status: 'fail', evidence: 'Google-Messdienste beobachtet, aber weder ein Consent-Mode-Standardzustand noch ein verwertbares gcs-Signal gefunden.' };
  return { status: 'unknown', evidence: 'Google Consent Mode erkennbar, aber eine Aktualisierung nach Zustimmung wurde weder in der Data Layer noch in vergleichbaren Google-Anfragen nachgewiesen.' };
}

module.exports = { CONSENT_STATE_SCRIPT, sameDecision, googleConsentSignals, evaluateGoogleConsentMode };
