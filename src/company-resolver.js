const { normalizeUrl } = require('./import');

const COUNTRY_IDS = { DE: 'Q183', AT: 'Q40', CH: 'Q39' };
const COUNTRY_TLDS = { DE: '.de', AT: '.at', CH: '.ch' };
const BLOCKED_HOSTS = /(?:^|\.)(?:wikipedia\.org|wikidata\.org|facebook\.com|instagram\.com|linkedin\.com|youtube\.com|xing\.com|northdata\.(?:de|com)|firmenabc\.at|herold\.at)$/i;
const AGENT = 'ConsentAuge/0.1 (company website matching)';
const OSM_CACHE_AGE = 30 * 24 * 60 * 60 * 1000;
let nextOsmRequestAt = 0;
let osmBlockedUntil = 0;
let nextWikidataRequestAt = 0;
let wikidataBlockedUntil = 0;

function words(value) {
  return String(value || '').normalize('NFKD').replace(/\p{M}/gu, '').replace(/ß/g, 'ss').toLowerCase()
    .replace(/[^\p{L}\d]+/gu, ' ').trim().split(/\s+/).filter(Boolean)
    .filter(word => !/^(?:gmbh|ag|kg|og|co|ltd|limited|inc|llc|gruppe|group|holding|the|der|die|das)$/.test(word));
}

function similarity(a, b) {
  const left = words(a), right = words(b);
  if (!left.length || !right.length) return 0;
  if (left.join('') === right.join('')) return 1;
  const common = left.filter(word => right.includes(word)).length;
  return common / Math.max(left.length, right.length);
}

function nameMatch(query, candidate) {
  const score = similarity(query, candidate);
  const queryWords = words(query), candidateWords = words(candidate);
  if (queryWords.length >= 2 && queryWords.every(word => candidateWords.includes(word))) return Math.max(score, .85);
  return score;
}

function hostSimilarity(name, url) {
  const host = new URL(url).hostname.replace(/^www\./, '');
  const parts = host.split('.');
  if (/^(?:com|net|org|eu|de|at|ch|info|biz)$/.test(parts.at(-1))) parts.pop();
  const hostName = parts.join(' ');
  const umlautVariant = String(name).replace(/ä/gi, 'ae').replace(/ö/gi, 'oe').replace(/ü/gi, 'ue');
  return Math.max(similarity(name, hostName), similarity(umlautVariant, hostName));
}

function siteOrigin(value) {
  const url = normalizeUrl(String(value || ''));
  if (!url) return null;
  const parsed = new URL(url);
  if (BLOCKED_HOSTS.test(parsed.hostname)) return null;
  return parsed.origin;
}

function requestSignal(signal) {
  const timeout = AbortSignal.timeout(12000);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

async function waitDelay(wait, signal) {
  if (!wait) return;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { signal?.removeEventListener('abort', aborted); resolve(); }, wait);
    const aborted = () => { clearTimeout(timer); reject(signal.reason || new Error('Suche abgebrochen.')); };
    if (signal?.aborted) return aborted();
    signal?.addEventListener('abort', aborted, { once: true });
  });
}

function retryAfterSeconds(response) {
  const raw = response.headers?.get('retry-after');
  const seconds = Number(raw);
  const value = Number.isFinite(seconds) && seconds > 0 ? seconds : raw ? (Date.parse(raw) - Date.now()) / 1000 : 60;
  return Math.min(3600, Math.max(60, Number.isFinite(value) ? value : 60));
}

async function wikidataRequest(params, signal) {
  if (Date.now() < wikidataBlockedUntil) throw new Error('Wikidata begrenzt die Suche derzeit. Bitte später erneut versuchen.');
  const now = Date.now();
  const wait = Math.max(0, nextWikidataRequestAt - now);
  nextWikidataRequestAt = Math.max(now, nextWikidataRequestAt) + 1400;
  await waitDelay(wait, signal);
  if (signal?.aborted) throw signal.reason || new Error('Suche abgebrochen.');
  params.set('maxlag', '5');
  const response = await fetch(`https://www.wikidata.org/w/api.php?${params}`, { headers: { 'User-Agent': AGENT }, signal: requestSignal(signal) });
  if (response.status === 429 || response.status === 503) {
    wikidataBlockedUntil = Date.now() + retryAfterSeconds(response) * 1000;
    nextWikidataRequestAt = Math.max(nextWikidataRequestAt, wikidataBlockedUntil);
    throw new Error('Wikidata begrenzt die Suche derzeit. Bitte später erneut versuchen.');
  }
  if (!response.ok) throw new Error(`Wikidata antwortet mit HTTP ${response.status}.`);
  return response.json();
}

async function wikidataCandidates(company, signal, cache, saveCache) {
  const key = `wd|${company.name.toLocaleLowerCase('de')}|${company.country || ''}`;
  const cached = cache?.[key];
  if (cached && Date.now() - cached.fetchedAt < OSM_CACHE_AGE && Array.isArray(cached.candidates)) return cached.candidates;
  const searches = [];
  for (const language of ['de', 'en']) {
    const params = new URLSearchParams({ action: 'wbsearchentities', search: company.name, language, format: 'json', limit: '8' });
    try { searches.push({ status: 'fulfilled', value: (await wikidataRequest(params, signal)).search || [] }); }
    catch (error) { if (signal?.aborted) throw error; searches.push({ status: 'rejected', reason: error }); }
  }
  const successful = searches.filter(result => result.status === 'fulfilled');
  if (!successful.length) throw searches[0].reason;
  const ids = [...new Set(successful.flatMap(result => result.value).map(item => item.id).filter(id => /^Q\d+$/.test(id || '')))].slice(0, 10);
  if (!ids.length) {
    if (cache && typeof cache === 'object') { cache[key] = { fetchedAt: Date.now(), candidates: [] }; saveCache?.(); }
    return [];
  }
  const params = new URLSearchParams({ action: 'wbgetentities', ids: ids.join('|'), props: 'labels|aliases|descriptions|claims', languages: 'de|en', format: 'json' });
  const entities = (await wikidataRequest(params, signal)).entities || {};
  const candidates = [];
  for (const id of ids) {
    const entity = entities[id];
    if (!entity || entity.missing) continue;
    const labels = [entity.labels?.de?.value, entity.labels?.en?.value,
      ...(entity.aliases?.de || []).map(item => item.value), ...(entity.aliases?.en || []).map(item => item.value)].filter(Boolean);
    const nameMatch = Math.max(0, ...labels.map(label => similarity(company.name, label)));
    if (nameMatch < .5) continue;
    const countries = (entity.claims?.P17 || []).map(claim => claim.mainsnak?.datavalue?.value?.id).filter(Boolean);
    if (company.country && countries.length && !countries.includes(COUNTRY_IDS[company.country])) continue;
    for (const claim of entity.claims?.P856 || []) {
      if (claim.rank === 'deprecated') continue;
      const url = siteOrigin(claim.mainsnak?.datavalue?.value);
      if (!url) continue;
      const hostMatch = hostSimilarity(company.name, url);
      const countryMatch = company.country && new URL(url).hostname.endsWith(COUNTRY_TLDS[company.country]) ? 6 : 0;
      const cityMatch = company.city && labels.some(label => similarity(company.city, label) > 0) ? 3 : 0;
      const score = Math.round(nameMatch * 80 + hostMatch * 10 + countryMatch + cityMatch + 10);
      candidates.push({ url, score, source: 'Wikidata', sourceUrl: `https://www.wikidata.org/wiki/${id}`, label: labels[0] || company.name });
    }
  }
  if (cache && typeof cache === 'object') { cache[key] = { fetchedAt: Date.now(), candidates }; saveCache?.(); }
  return candidates;
}

async function waitForOsmSlot(signal) {
  const now = Date.now();
  const wait = Math.max(0, nextOsmRequestAt - now);
  nextOsmRequestAt = Math.max(now, nextOsmRequestAt) + 1100;
  await waitDelay(wait, signal);
}

async function osmCandidates(company, signal, cache, saveCache) {
  const key = `osm|${company.name.toLocaleLowerCase('de')}|${company.city?.toLocaleLowerCase('de') || ''}|${company.country || ''}`;
  const cached = cache?.[key];
  if (cached && Date.now() - cached.fetchedAt < OSM_CACHE_AGE && Array.isArray(cached.candidates)) return cached.candidates;
  if (Date.now() < osmBlockedUntil) throw new Error('OpenStreetMap begrenzt die Suche derzeit. Bitte später erneut versuchen.');
  await waitForOsmSlot(signal);
  if (signal?.aborted) throw signal.reason || new Error('Suche abgebrochen.');
  const params = new URLSearchParams({ q: [company.name, company.city].filter(Boolean).join(', '), format: 'jsonv2',
    extratags: '1', namedetails: '1', addressdetails: '1', limit: '5', countrycodes: (company.country || 'AT,DE,CH').toLowerCase() });
  const response = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, {
    headers: { 'User-Agent': AGENT, Accept: 'application/json' }, signal: requestSignal(signal)
  });
  if (response.status === 429) {
    osmBlockedUntil = Date.now() + retryAfterSeconds(response) * 1000;
    nextOsmRequestAt = Math.max(nextOsmRequestAt, osmBlockedUntil);
    throw new Error('OpenStreetMap begrenzt die Suche derzeit. Bitte später erneut versuchen.');
  }
  if (!response.ok) throw new Error(`OpenStreetMap antwortet mit HTTP ${response.status}.`);
  const places = await response.json();
  if (!Array.isArray(places)) throw new Error('OpenStreetMap lieferte keine gültige Ergebnisliste.');
  const candidates = places.map(place => {
    const tags = place.extratags || {};
    const url = siteOrigin(tags.website || tags['contact:website'] || tags.url || '');
    if (!url) return null;
    if (company.country && place.address?.country_code?.toUpperCase() && place.address.country_code.toUpperCase() !== company.country) return null;
    const names = [place.name, ...Object.values(place.namedetails || {}), tags.operator, tags.brand, tags.official_name].filter(value => typeof value === 'string');
    const identity = Math.max(0, ...names.map(value => nameMatch(company.name, value)));
    if (identity < .55) return null;
    const host = hostSimilarity(company.name, url);
    const country = company.country && place.address?.country_code?.toUpperCase() === company.country ? 6 : 0;
    const city = company.city && `${place.address?.city || ''} ${place.display_name || ''}`.toLocaleLowerCase('de').includes(company.city.toLocaleLowerCase('de')) ? 4 : 0;
    const score = Math.round(identity * 70 + host * 20 + country + city + 5);
    const type = ['node', 'way', 'relation'].includes(place.osm_type) ? place.osm_type : '';
    const sourceUrl = type && /^\d+$/.test(String(place.osm_id || '')) ? `https://www.openstreetmap.org/${type}/${place.osm_id}` : 'https://www.openstreetmap.org/copyright';
    return { url, score, source: 'OpenStreetMap-Mitwirkende', sourceUrl, label: place.name || company.name };
  }).filter(Boolean);
  if (cache && typeof cache === 'object') {
    for (const [oldKey, value] of Object.entries(cache)) {
      if (!value || Date.now() - value.fetchedAt > OSM_CACHE_AGE) delete cache[oldKey];
    }
    cache[key] = { fetchedAt: Date.now(), candidates };
    saveCache?.();
  }
  return candidates;
}

async function braveCandidates(company, signal, key) {
  if (!key) return [];
  const query = [company.name, company.city, company.country, 'offizielle Webseite'].filter(Boolean).join(' ');
  const params = new URLSearchParams({ q: query, count: '8', search_lang: 'de' });
  if (company.country) params.set('country', company.country);
  const response = await fetch(`https://api.search.brave.com/res/v1/web/search?${params}`, {
    headers: { 'X-Subscription-Token': key, Accept: 'application/json' }, signal: requestSignal(signal)
  });
  if (!response.ok) throw new Error(`Websuche antwortet mit HTTP ${response.status}.`);
  const results = (await response.json()).web?.results || [];
  return results.slice(0, 8).map((item, index) => {
    const url = siteOrigin(item.url);
    if (!url) return null;
    const hostMatch = hostSimilarity(company.name, url);
    const titleMatch = similarity(company.name, item.title || '');
    const countryMatch = company.country && new URL(url).hostname.endsWith(COUNTRY_TLDS[company.country]) ? 8 : 0;
    const score = Math.round(hostMatch * 72 + titleMatch * 18 + countryMatch + (/offiziell|official/i.test(`${item.title || ''} ${item.description || ''}`) ? 5 : 0) - index * 2);
    return { url, score, source: 'Brave Websuche', sourceUrl: item.url, label: item.title || url };
  }).filter(Boolean);
}

function chooseCandidate(candidates, threshold) {
  const byHost = new Map();
  for (const candidate of candidates) {
    const host = new URL(candidate.url).hostname.replace(/^www\./, '');
    if (!byHost.has(host) || candidate.score > byHost.get(host).score) byHost.set(host, candidate);
  }
  const ranked = [...byHost.values()].sort((a, b) => b.score - a.score);
  const first = ranked[0], second = ranked[1];
  return { match: first && first.score >= threshold && (!second || first.score - second.score >= 12) ? first : null,
    suggestions: ranked.slice(0, 3).map(item => ({ url: item.url, label: item.label, source: item.source })) };
}

async function resolveCompany(company, { signal, braveKey = process.env.BRAVE_SEARCH_API_KEY, lookupCache, saveLookupCache } = {}) {
  if (company.url) {
    const url = siteOrigin(company.url);
    return url ? { status: 'matched', url, source: 'Unternehmensliste', suggestions: [] }
      : { status: 'unresolved', reason: 'Angegebene Webseite ist ungültig oder keine Unternehmensseite.', suggestions: [] };
  }
  let wikidata = [], wikidataError = '';
  try { wikidata = await wikidataCandidates(company, signal, lookupCache, saveLookupCache); }
  catch (error) { if (signal?.aborted) throw error; wikidataError = error.message; }
  const fromWikidata = chooseCandidate(wikidata, 82);
  if (fromWikidata.match) return { status: 'matched', ...fromWikidata.match, suggestions: [] };
  const strongWikidataHosts = new Set(wikidata.filter(item => item.score >= 82).map(item => new URL(item.url).hostname.replace(/^www\./, '')));
  let osm = [], osmError = '';
  try { osm = await osmCandidates(company, signal, lookupCache, saveLookupCache); }
  catch (error) { if (signal?.aborted) throw error; osmError = error.message; }
  const fromOsm = chooseCandidate(osm, 78);
  if (fromOsm.match && (strongWikidataHosts.size < 2 || strongWikidataHosts.has(new URL(fromOsm.match.url).hostname.replace(/^www\./, '')))) {
    return { status: 'matched', ...fromOsm.match, suggestions: [] };
  }
  let brave = [], braveError = '';
  try { brave = await braveCandidates(company, signal, braveKey); }
  catch (error) { if (signal?.aborted) throw error; braveError = error.message; }
  const fromBrave = chooseCandidate(brave, 78);
  if (fromBrave.match && (strongWikidataHosts.size < 2 || strongWikidataHosts.has(new URL(fromBrave.match.url).hostname.replace(/^www\./, '')))) {
    return { status: 'matched', ...fromBrave.match, suggestions: [] };
  }
  const suggestions = [...new Map([...fromWikidata.suggestions, ...fromOsm.suggestions, ...fromBrave.suggestions].map(item => [item.url, item])).values()].slice(0, 3);
  const reason = braveError || osmError || wikidataError || (!braveKey ? 'Kein eindeutiger Treffer in Wikidata oder OpenStreetMap. Eine allgemeine Websuche benötigt einen Suchdienst.' : 'Keine eindeutige offizielle Webseite gefunden.');
  return { status: 'unresolved', reason, suggestions };
}

module.exports = { resolveCompany, wikidataCandidates, osmCandidates, braveCandidates, chooseCandidate, similarity, siteOrigin };
