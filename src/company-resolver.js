const { normalizeUrl } = require('./import');

const COUNTRY_IDS = { DE: 'Q183', AT: 'Q40', CH: 'Q39' };
const COUNTRY_TLDS = { DE: '.de', AT: '.at', CH: '.ch' };
const BLOCKED_HOSTS = /(?:^|\.)(?:wikipedia\.org|wikidata\.org|facebook\.com|instagram\.com|linkedin\.com|youtube\.com|xing\.com|northdata\.(?:de|com)|firmenabc\.at|herold\.at)$/i;
const AGENT = 'ConsentAuge/0.1 (company website matching)';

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

function hostSimilarity(name, url) {
  const host = new URL(url).hostname.replace(/^www\./, '');
  const parts = host.split('.');
  if (/^(?:com|net|org|eu|de|at|ch|info|biz)$/.test(parts.at(-1))) parts.pop();
  return similarity(name, parts.join(' '));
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

async function wikidataCandidates(company, signal) {
  const searches = await Promise.allSettled(['de', 'en'].map(async language => {
    const params = new URLSearchParams({ action: 'wbsearchentities', search: company.name, language, format: 'json', limit: '8' });
    const response = await fetch(`https://www.wikidata.org/w/api.php?${params}`, { headers: { 'User-Agent': AGENT }, signal: requestSignal(signal) });
    if (!response.ok) throw new Error(`Wikidata antwortet mit HTTP ${response.status}.`);
    return (await response.json()).search || [];
  }));
  const successful = searches.filter(result => result.status === 'fulfilled');
  if (!successful.length) throw searches[0].reason;
  const ids = [...new Set(successful.flatMap(result => result.value).map(item => item.id).filter(id => /^Q\d+$/.test(id || '')))].slice(0, 10);
  if (!ids.length) return [];
  const params = new URLSearchParams({ action: 'wbgetentities', ids: ids.join('|'), props: 'labels|aliases|descriptions|claims', languages: 'de|en', format: 'json' });
  const response = await fetch(`https://www.wikidata.org/w/api.php?${params}`, { headers: { 'User-Agent': AGENT }, signal: requestSignal(signal) });
  if (!response.ok) throw new Error(`Wikidata-Firmendaten antworten mit HTTP ${response.status}.`);
  const entities = (await response.json()).entities || {};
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

async function resolveCompany(company, { signal, braveKey = process.env.BRAVE_SEARCH_API_KEY } = {}) {
  if (company.url) {
    const url = siteOrigin(company.url);
    return url ? { status: 'matched', url, source: 'Unternehmensliste', suggestions: [] }
      : { status: 'unresolved', reason: 'Angegebene Webseite ist ungültig oder keine Unternehmensseite.', suggestions: [] };
  }
  let wikidata = [], wikidataError = '';
  try { wikidata = await wikidataCandidates(company, signal); }
  catch (error) { if (signal?.aborted) throw error; wikidataError = error.message; }
  const fromWikidata = chooseCandidate(wikidata, 82);
  if (fromWikidata.match) return { status: 'matched', ...fromWikidata.match, suggestions: [] };
  let brave = [], braveError = '';
  try { brave = await braveCandidates(company, signal, braveKey); }
  catch (error) { if (signal?.aborted) throw error; braveError = error.message; }
  const fromBrave = chooseCandidate(brave, 78);
  const strongWikidataHosts = new Set(wikidata.filter(item => item.score >= 82).map(item => new URL(item.url).hostname.replace(/^www\./, '')));
  if (fromBrave.match && (strongWikidataHosts.size < 2 || strongWikidataHosts.has(new URL(fromBrave.match.url).hostname.replace(/^www\./, '')))) {
    return { status: 'matched', ...fromBrave.match, suggestions: [] };
  }
  const suggestions = [...new Map([...fromWikidata.suggestions, ...fromBrave.suggestions].map(item => [item.url, item])).values()].slice(0, 3);
  const reason = braveError || wikidataError || (!braveKey ? 'Kein eindeutiger Wikidata-Treffer; Websuche ohne API-Schlüssel nicht verfügbar.' : 'Keine eindeutige offizielle Webseite gefunden.');
  return { status: 'unresolved', reason, suggestions };
}

module.exports = { resolveCompany, wikidataCandidates, braveCandidates, chooseCandidate, similarity, siteOrigin };
