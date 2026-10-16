const { normalizeUrl } = require('./import');

const COUNTRIES = { DE: 'Q183', AT: 'Q40', CH: 'Q39' };
const EUR = 'http://www.wikidata.org/entity/Q4916';
const CURRENCIES = { Q4916: 'EUR', Q25344: 'CHF' };
const WIKIDATA_AGENT = 'ConsentAuge/0.1 (local cookie banner research)';

async function searchEntities(term, signal) {
  const results = await Promise.all(['de', 'en'].map(async language => {
    const params = new URLSearchParams({ action: 'wbsearchentities', search: term, language, format: 'json', limit: '25' });
    const response = await fetch(`https://www.wikidata.org/w/api.php?${params}`, { headers: { 'User-Agent': WIKIDATA_AGENT }, signal });
    if (!response.ok) throw new Error(`Wikidata-Suche antwortet mit HTTP ${response.status}.`);
    const data = await response.json();
    return (data.search || []).map(item => item.id).filter(id => /^Q\d+$/.test(id));
  }));
  return [...new Set(results.flat())].slice(0, 40);
}

async function queryWikidata(query, signal) {
  const response = await fetch(`https://query.wikidata.org/sparql?query=${encodeURIComponent(query)}`, {
    headers: { Accept: 'application/sparql-results+json', 'User-Agent': WIKIDATA_AGENT }, signal
  });
  if (!response.ok) throw new Error(`Wikidata-Firmensuche antwortet mit HTTP ${response.status}.`);
  return (await response.json()).results?.bindings || [];
}

async function getEntities(ids, props, signal) {
  const entities = {};
  for (let i = 0; i < ids.length; i += 50) {
    const params = new URLSearchParams({ action: 'wbgetentities', ids: ids.slice(i, i + 50).join('|'), props, languages: 'de|en', format: 'json' });
    const response = await fetch(`https://www.wikidata.org/w/api.php?${params}`, { headers: { 'User-Agent': WIKIDATA_AGENT }, signal });
    if (!response.ok) throw new Error(`Wikidata-Firmendaten antworten mit HTTP ${response.status}.`);
    Object.assign(entities, (await response.json()).entities || {});
  }
  return entities;
}

function claims(entity, property) {
  return (entity?.claims?.[property] || []).filter(statement => statement.rank !== 'deprecated' && statement.mainsnak?.datavalue?.value !== undefined);
}

function statementDate(statement) {
  return statement.qualifiers?.P585?.[0]?.datavalue?.value?.time || '';
}

function latestClaim(entity, property) {
  return claims(entity, property).sort((a, b) => statementDate(b).localeCompare(statementDate(a)) || Number(b.rank === 'preferred') - Number(a.rank === 'preferred'))[0];
}

function itemIds(entity, property) {
  return [...new Set(claims(entity, property).map(statement => statement.mainsnak.datavalue.value.id).filter(id => /^Q\d+$/.test(id || '')))];
}

function entityLabel(entity, fallback = '') {
  return entity?.labels?.de?.value || entity?.labels?.en?.value || fallback;
}

function websiteScore(url, countryId) {
  const parsed = new URL(url);
  const preferred = { Q183: '.de', Q40: '.at', Q39: '.ch' }[countryId] || '';
  const dachDomain = /\.(de|at|ch)$/i.test(parsed.hostname);
  return (preferred && parsed.hostname.endsWith(preferred) ? 20 : 0) + (dachDomain ? 4 : 0) + (parsed.protocol === 'https:' ? 2 : 0) - Math.min(parsed.pathname.split('/').filter(Boolean).length, 5);
}

function revenueFromBinding(row) {
  const raw = row.revenue?.value;
  const amount = raw === undefined ? null : Number(raw);
  if (amount === null || !Number.isFinite(amount)) return { label: '', comparable: null };
  const unit = row.revenueUnit?.value || '';
  const currency = CURRENCIES[unit.split('/').pop()] || '';
  const formatted = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 0 }).format(amount);
  const year = /^\+?(\d{4})/.exec(row.revenueDate?.value || '')?.[1];
  return {
    label: `${formatted}${currency ? ` ${currency}` : ' · Währung unbekannt'}${year ? ` (${year})` : ''}${unit === EUR ? '' : ' · nicht vergleichbar'}`,
    comparable: unit === EUR ? amount : null
  };
}

async function wikidata({ country = 'DACH', keyword = '', industry = '', minEmployees = '', maxEmployees = '', minRevenue = '', maxRevenue = '', includeUnknown = true, limit = 30 }) {
  keyword = keyword.trim(); industry = industry.trim();
  if (!keyword && !industry) throw new Error('Bitte Suchbegriff oder Branche eingeben.');
  const countries = country === 'DACH' ? Object.values(COUNTRIES) : [COUNTRIES[country] || COUNTRIES.DE];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const [keywordIds, industryIds] = await Promise.all([
      keyword ? searchEntities(keyword, controller.signal) : [],
      industry ? searchEntities(industry, controller.signal) : []
    ]);
    if (keyword && !keywordIds.length || industry && !industryIds.length) return [];
    const values = ids => ids.map(id => `wd:${id}`).join(' ');
    const findRows = (ids, byCompany) => queryWikidata(`SELECT DISTINCT ?company ?website ?country WHERE {
      VALUES ?country { ${values(countries)} }
      ${byCompany ? `VALUES ?company { ${values(ids)} }` : `VALUES ?searchSector { ${values(ids)} } ?company wdt:P452 ?searchSector.`}
      ?company wdt:P17 ?country; wdt:P856 ?website.
    } LIMIT 400`, controller.signal);
    const [nameRows, keywordSectorRows, industryRows] = await Promise.all([
      keyword ? findRows(keywordIds, true) : [],
      keyword ? findRows(keywordIds, false) : [],
      industry ? findRows(industryIds, false) : []
    ]);
    const industryCompanies = new Set(industryRows.map(row => row.company?.value));
    const rows = keyword ? [...nameRows, ...keywordSectorRows].filter(row => !industry || industryCompanies.has(row.company?.value)) : industryRows;
    const byCompany = new Map();
    for (const row of rows) {
      const id = row.company?.value?.split('/').pop();
      const url = normalizeUrl(row.website?.value || '');
      if (!/^Q\d+$/.test(id || '') || !url) continue;
      const score = websiteScore(url, row.country?.value?.split('/').pop());
      if (!byCompany.has(id) || score > byCompany.get(id).score) byCompany.set(id, { id, url, score });
    }
    const selected = [...byCompany.values()].slice(0, Math.max(60, limit * 3));
    if (!selected.length) return [];
    const entities = await getEntities(selected.map(x => x.id), 'labels|claims', controller.signal);
    const sectorIds = [...new Set(selected.flatMap(x => itemIds(entities[x.id], 'P452')))];
    const sectors = sectorIds.length ? await getEntities(sectorIds, 'labels', controller.signal) : {};
    const candidates = [], seenSites = new Set();
    for (const selection of selected) {
      const entity = entities[selection.id];
      if (!entity || entity.missing) continue;
      const employeeClaim = latestClaim(entity, 'P1128');
      const employeeAmount = employeeClaim?.mainsnak?.datavalue?.value?.amount;
      const employeeNumber = employeeAmount === undefined ? NaN : Number(employeeAmount);
      const employees = Number.isFinite(employeeNumber) ? employeeNumber : null;
      const revenueClaim = latestClaim(entity, 'P2139');
      const quantity = revenueClaim?.mainsnak?.datavalue?.value;
      const revenue = quantity ? revenueFromBinding({ revenue: { value: quantity.amount }, revenueUnit: { value: quantity.unit }, revenueDate: { value: statementDate(revenueClaim) } }) : { label: '', comparable: null };
      const item = { url: selection.url, name: entityLabel(entity, selection.id), industry: itemIds(entity, 'P452').map(id => entityLabel(sectors[id], '')).filter(Boolean).slice(0, 3).join(', '), size: employees === null ? '' : String(employees), revenue: revenue.label, source: 'Wikidata', sourceUrl: `https://www.wikidata.org/wiki/${selection.id}` };
      if (minEmployees && (employees === null ? !includeUnknown : employees < Number(minEmployees))) continue;
      if (maxEmployees && (employees === null ? !includeUnknown : employees > Number(maxEmployees))) continue;
      if (minRevenue && (revenue.comparable === null ? !includeUnknown : revenue.comparable < Number(minRevenue))) continue;
      if (maxRevenue && (revenue.comparable === null ? !includeUnknown : revenue.comparable > Number(maxRevenue))) continue;
      const site = new URL(item.url).origin;
      if (seenSites.has(site)) continue;
      seenSites.add(site);
      candidates.push(item);
      if (candidates.length >= limit) break;
    }
    return candidates;
  } finally { clearTimeout(timer); }
}

async function brave({ keyword = '', industry = '', country = 'DACH', limit = 20, minEmployees = '', maxEmployees = '', minRevenue = '', maxRevenue = '', includeUnknown = true }) {
  const key = process.env.BRAVE_SEARCH_API_KEY;
  if (!key) throw new Error('BRAVE_SEARCH_API_KEY ist nicht gesetzt. Die freie Wikidata-Suche ist ohne Schlüssel nutzbar.');
  if (!includeUnknown && (minEmployees || maxEmployees || minRevenue || maxRevenue)) return [];
  const q = [keyword, industry, 'Unternehmen offizielle Webseite'].filter(Boolean).join(' ');
  if (!keyword && !industry) throw new Error('Bitte Suchbegriff oder Branche eingeben.');
  const codes = country === 'DACH' ? ['DE', 'AT', 'CH'] : [COUNTRIES[country] ? country : 'DE'];
  const pageSize = Math.min(20, limit);
  const fetchPage = async (code, offset) => {
    const params = new URLSearchParams({ q, count: String(pageSize), offset: String(offset), search_lang: 'de', country: code });
    const response = await fetch(`https://api.search.brave.com/res/v1/web/search?${params}`, {
      headers: { 'X-Subscription-Token': key, Accept: 'application/json' }, signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) throw new Error(`Websuche antwortet mit HTTP ${response.status}.`);
    return response.json();
  };
  const seen = new Set();
  const candidates = [];
  const add = item => {
    const url = normalizeUrl(item.url || '');
    if (!url) return;
    const parsed = new URL(url);
    if (/wikipedia|wikidata|facebook|instagram|linkedin|youtube|xing|gelbeseiten|northdata/i.test(parsed.hostname)) return;
    const site = `${parsed.protocol}//${parsed.hostname}`;
    if (seen.has(site)) return;
    seen.add(site);
    candidates.push({ url: site, name: item.title || parsed.hostname, industry: industry || '', size: '', revenue: '', source: 'Brave Websuche', sourceUrl: item.url });
  };
  let pages = await Promise.all(codes.map(code => fetchPage(code, 0)));
  for (let offset = 0; offset < 10 && candidates.length < limit; offset++) {
    const max = Math.max(...pages.map(page => page.web?.results?.length || 0));
    for (let i = 0; i < max && candidates.length < limit; i++) {
      for (const page of pages) if (page.web?.results?.[i] && candidates.length < limit) add(page.web.results[i]);
    }
    if (candidates.length >= limit || !pages.some(page => page.query?.more_results_available)) break;
    pages = await Promise.all(codes.map((code, i) => pages[i].query?.more_results_available ? fetchPage(code, offset + 1) : { web: { results: [] }, query: { more_results_available: false } }));
  }
  return candidates;
}

module.exports = { wikidata, brave, revenueFromBinding };
