function associateCompanyName(site, value) {
  const name = String(value || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!name) return false;
  if (!Array.isArray(site.companyNames)) site.companyNames = [];
  if (site.companyNames.some(existing => existing.toLocaleLowerCase('de') === name.toLocaleLowerCase('de'))) return false;
  site.companyNames.push(name);
  return true;
}

function sameSiteUrl(first, second) {
  try {
    const a = new URL(first), b = new URL(second);
    return a.href === b.href || (a.hostname.replace(/^www\./, '') === b.hostname.replace(/^www\./, '')
      && a.pathname === '/' && b.pathname === '/' && !a.search && !b.search);
  } catch { return false; }
}

function restoreCompanyLinks(state) {
  let changed = false;
  for (const site of state.sites) {
    if (/^(?:Unternehmensliste|Manuell bestätigt)$/.test(site.source || '')) {
      changed = associateCompanyName(site, site.name) || changed;
    }
  }
  for (const job of state.companyJobs) {
    for (const result of job.results || []) {
      if (!['matched', 'existing'].includes(result.status) || !result.url) continue;
      const site = state.sites.find(item => sameSiteUrl(item.url, result.url));
      if (site) changed = associateCompanyName(site, result.name) || changed;
    }
  }
  return changed;
}

module.exports = { associateCompanyName, restoreCompanyLinks };
