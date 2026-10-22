const zlib = require('node:zlib');

function decodeXml(s) {
  return s.replace(/&(?:amp|lt|gt|quot|apos|#(\d+)|#x([\da-f]+));/gi, (m, dec, hex) => {
    if (dec) return String.fromCodePoint(Number(dec));
    if (hex) return String.fromCodePoint(parseInt(hex, 16));
    return { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'" }[m] || m;
  });
}

function zipEntries(buffer) {
  const files = new Map();
  let end = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) throw new Error('Ungültige Office-Datei.');
  let pos = buffer.readUInt32LE(end + 16);
  const count = buffer.readUInt16LE(end + 10);
  if (count > 500) throw new Error('Office-Datei enthält zu viele Einträge.');
  let expandedTotal = 0;
  for (let n = 0; n < count; n++) {
    if (pos < 0 || pos + 46 > buffer.length) throw new Error('Ungültiges ZIP-Verzeichnis.');
    if (buffer.readUInt32LE(pos) !== 0x02014b50) throw new Error('Ungültiges ZIP-Verzeichnis.');
    const method = buffer.readUInt16LE(pos + 10);
    const size = buffer.readUInt32LE(pos + 20);
    const expandedSize = buffer.readUInt32LE(pos + 24);
    const nameLength = buffer.readUInt16LE(pos + 28);
    const extraLength = buffer.readUInt16LE(pos + 30);
    const commentLength = buffer.readUInt16LE(pos + 32);
    const offset = buffer.readUInt32LE(pos + 42);
    if (offset + 30 > buffer.length) throw new Error('Ungültiger ZIP-Eintrag.');
    const name = buffer.subarray(pos + 46, pos + 46 + nameLength).toString('utf8');
    const start = offset + 30 + buffer.readUInt16LE(offset + 26) + buffer.readUInt16LE(offset + 28);
    if (size > 30 * 1024 * 1024 || expandedSize > 30 * 1024 * 1024) throw new Error('Dateiinhalt ist zu groß.');
    expandedTotal += expandedSize;
    if (expandedTotal > 60 * 1024 * 1024 || start + size > buffer.length) throw new Error('Office-Datei ist entpackt zu groß oder beschädigt.');
    const content = buffer.subarray(start, start + size);
    if (method === 0) files.set(name, content.toString('utf8'));
    else if (method === 8) files.set(name, zlib.inflateRawSync(content, { maxOutputLength: 30 * 1024 * 1024 }).toString('utf8'));
    pos += 46 + nameLength + extraLength + commentLength;
  }
  return files;
}

function parseDelimited(text, delimiter) {
  const rows = []; let row = []; let cell = ''; let quote = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quote && text[i + 1] === '"') { cell += '"'; i++; }
      else quote = !quote;
    } else if (c === delimiter && !quote) { row.push(cell); cell = ''; }
    else if ((c === '\n' || c === '\r') && !quote) {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  row.push(cell); if (row.some(x => x.trim())) rows.push(row);
  return rows;
}

function xlsxRows(buffer) {
  const files = zipEntries(buffer);
  const shared = [...(files.get('xl/sharedStrings.xml') || '').matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)]
    .map(m => [...m[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(x => decodeXml(x[1])).join(''));
  const rows = [];
  for (const [name, xml] of files) {
    if (!/^xl\/worksheets\/sheet\d+\.xml$/.test(name)) continue;
    for (const rm of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells = [];
      for (const cm of rm[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
        const ref = /\br="([A-Z]+)\d+"/.exec(cm[1])?.[1];
        let col = 0;
        if (ref) for (const char of ref) col = col * 26 + char.charCodeAt(0) - 64;
        else col = cells.length + 1;
        const raw = /<v>([\s\S]*?)<\/v>/.exec(cm[2])?.[1] ?? [...cm[2].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(m => m[1]).join('');
        cells[col - 1] = /\bt="s"/.test(cm[1]) ? shared[Number(raw)] || '' : decodeXml(raw);
      }
      rows.push(cells.map(x => x || ''));
    }
  }
  return rows;
}

function docxText(buffer) {
  const files = zipEntries(buffer);
  const xml = files.get('word/document.xml') || '';
  const rels = files.get('word/_rels/document.xml.rels') || '';
  const text = [...xml.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)].map(m => decodeXml(m[1])).join(' ');
  const links = [...rels.matchAll(/\bTarget="(https?:[^\"]+)"/g)].map(m => decodeXml(m[1]));
  return `${text}\n${links.join('\n')}`;
}

function docxLines(buffer) {
  const xml = zipEntries(buffer).get('word/document.xml') || '';
  return [...xml.matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g)]
    .map(paragraph => [...paragraph[1].matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)].map(part => decodeXml(part[1])).join('').trim())
    .filter(Boolean);
}

function normalizeUrl(value) {
  if (typeof value !== 'string') return null;
  const raw = value.trim().replace(/^[<(["']+|[>)\],;"']+$/g, '');
  if (!raw || /^(mailto:|javascript:|file:)/i.test(raw)) return null;
  let candidate = raw;
  if (!/^https?:\/\//i.test(candidate)) {
    if (!/^(?:[\p{L}\d-]+\.)+[\p{L}]{2,}(?::\d+)?(?:\/|$)/u.test(candidate)) return null;
    candidate = `https://${candidate}`;
  }
  try {
    const url = new URL(candidate);
    if (!['http:', 'https:'].includes(url.protocol) || !url.hostname.includes('.') || url.username || url.password) return null;
    url.hash = '';
    return url.href.replace(/\/$/, '');
  } catch { return null; }
}

function rowObjects(rows) {
  if (!rows.length) return [];
  const headers = rows[0].map(x => String(x || '').trim().toLowerCase());
  const index = (...names) => headers.findIndex(x => names.some(n => x === n || x.includes(n)));
  const urlIndex = index('url', 'website', 'webseite', 'domain', 'homepage', 'link');
  const industryIndex = index('branche', 'industry', 'sector');
  const sizeIndex = index('größe', 'groesse', 'size', 'employees', 'mitarbeiter');
  const revenueIndex = index('umsatz', 'revenue', 'turnover');
  const nameIndex = index('unternehmen', 'company', 'firma', 'name');
  const start = urlIndex >= 0 ? 1 : 0;
  return rows.slice(start).map(row => ({
    url: row[urlIndex >= 0 ? urlIndex : 0],
    name: nameIndex >= 0 ? row[nameIndex] : '',
    industry: industryIndex >= 0 ? row[industryIndex] : '',
    size: sizeIndex >= 0 ? row[sizeIndex] : '',
    revenue: revenueIndex >= 0 ? row[revenueIndex] : ''
  }));
}

function textObjects(text) {
  const lines = text.split(/\r?\n/).filter(Boolean);
  const separator = lines[0]?.includes('\t') ? '\t' : lines[0]?.includes(';') ? ';' : ',';
  if (lines.length && lines[0].includes(separator) && /url|website|domain|webseite/i.test(lines[0])) return rowObjects(parseDelimited(text, separator));
  return (text.match(/https?:\/\/[^\s<>"']+|(?:[\p{L}\d-]+\.)+[\p{L}]{2,}(?:\/[^\s<>"']*)?/gu) || []).map(url => ({ url }));
}

function parseInput({ filename = '', content = '', text = '' }) {
  const ext = filename.toLowerCase().split('.').pop();
  let objects;
  if (content) {
    const buffer = Buffer.from(content, 'base64');
    if (buffer.length > 12 * 1024 * 1024) throw new Error('Datei ist größer als 12 MB.');
    if (ext === 'xlsx') objects = rowObjects(xlsxRows(buffer));
    else if (ext === 'docx') objects = textObjects(docxText(buffer));
    else if (ext === 'json') {
      const value = JSON.parse(buffer.toString('utf8'));
      objects = (Array.isArray(value) ? value : value.sites || value.urls || []).map(v => typeof v === 'string' ? { url: v } : v);
    } else if (['csv', 'tsv'].includes(ext)) objects = rowObjects(parseDelimited(buffer.toString('utf8').replace(/^\uFEFF/, ''), ext === 'tsv' ? '\t' : (buffer.toString('utf8').split(/\r?\n/, 1)[0].includes(';') ? ';' : ',')));
    else objects = textObjects(buffer.toString('utf8'));
  } else objects = textObjects(text);
  const seen = new Set();
  return objects.map(o => ({
    url: normalizeUrl(String(o.url || o.website || o.domain || '')),
    name: String(o.name || o.company || o.unternehmen || '').trim(),
    industry: String(o.industry || o.branche || '').trim(),
    size: String(o.size || o.unternehmensgroesse || o['unternehmensgröße'] || '').trim(),
    revenue: String(o.revenue || o.umsatz || '').trim()
  })).filter(o => o.url && !seen.has(o.url) && seen.add(o.url));
}

function companyRowObjects(rows) {
  if (!rows.length) return [];
  const headers = rows[0].map(value => String(value || '').trim().toLowerCase());
  const index = (...names) => headers.findIndex(header => names.some(name => header === name));
  const nameIndex = index('unternehmen', 'firma', 'firmenname', 'company', 'company name', 'name');
  const urlIndex = index('url', 'website', 'webseite', 'domain', 'homepage', 'link');
  const countryIndex = index('land', 'country', 'staat');
  const cityIndex = index('ort', 'stadt', 'city', 'sitz');
  const industryIndex = index('branche', 'industry', 'sector');
  const hasHeader = [nameIndex, urlIndex, countryIndex, cityIndex, industryIndex].some(position => position >= 0);
  return rows.slice(hasHeader ? 1 : 0).map(row => ({
    name: row[nameIndex >= 0 ? nameIndex : 0] || '',
    url: urlIndex >= 0 ? row[urlIndex] || '' : '',
    country: countryIndex >= 0 ? row[countryIndex] || '' : '',
    city: cityIndex >= 0 ? row[cityIndex] || '' : '',
    industry: industryIndex >= 0 ? row[industryIndex] || '' : ''
  }));
}

function parseCompanyInput({ filename = '', content = '', text = '' }) {
  const ext = filename.toLowerCase().split('.').pop();
  let objects;
  if (content) {
    const buffer = Buffer.from(content, 'base64');
    if (buffer.length > 12 * 1024 * 1024) throw new Error('Datei ist größer als 12 MB.');
    if (ext === 'xlsx') objects = companyRowObjects(xlsxRows(buffer));
    else if (ext === 'docx') objects = docxLines(buffer).map(name => ({ name }));
    else if (ext === 'json') {
      const value = JSON.parse(buffer.toString('utf8'));
      const list = Array.isArray(value) ? value : value.companies || value.unternehmen || value.sites || [];
      if (!Array.isArray(list)) throw new Error('JSON muss eine Liste von Unternehmen enthalten.');
      objects = list.map(item => typeof item === 'string' ? { name: item } : item);
    } else if (['csv', 'tsv'].includes(ext)) {
      const raw = buffer.toString('utf8').replace(/^\uFEFF/, '');
      const delimiter = ext === 'tsv' ? '\t' : raw.split(/\r?\n/, 1)[0].includes(';') ? ';' : ',';
      objects = companyRowObjects(parseDelimited(raw, delimiter));
    } else objects = buffer.toString('utf8').split(/\r?\n/).map(name => ({ name }));
  } else objects = String(text).split(/\r?\n/).map(name => ({ name }));
  const seen = new Set();
  const companies = objects.map(item => {
    const value = typeof item === 'object' && item !== null ? item : {};
    const rawName = String(value.name || value.companyName || value.company || value.unternehmen || value.firmenname || value.firma || '').trim();
    const url = normalizeUrl(String(value.url || value.website || value.webseite || value.domain || '')) || normalizeUrl(rawName);
    const name = (url && (!rawName || normalizeUrl(rawName)) ? new URL(url).hostname : rawName).replace(/\s+/g, ' ').slice(0, 160);
    const countryRaw = String(value.country || value.land || '').trim().toLowerCase();
    const country = /^(at|österreich|austria)$/.test(countryRaw) ? 'AT' : /^(de|deutschland|germany)$/.test(countryRaw) ? 'DE' : /^(ch|schweiz|switzerland|suisse)$/.test(countryRaw) ? 'CH' : '';
    return { name, url, country, city: String(value.city || value.ort || value.stadt || '').trim().slice(0, 100),
      industry: String(value.industry || value.branche || '').trim().slice(0, 120) };
  }).filter(item => item.name.length >= 2 && !/^(?:unternehmen|firma|company|name)$/i.test(item.name))
    .filter(item => { const key = `${item.name.toLocaleLowerCase('de')}|${item.country}`; if (seen.has(key)) return false; seen.add(key); return true; });
  if (companies.length > 100) throw new Error('Maximal 100 Unternehmen pro Import.');
  return companies;
}

function isExcluded(url, rules) {
  let parsed;
  try { parsed = new URL(url); } catch { return false; }
  const host = parsed.hostname.toLowerCase();
  return rules.some(item => {
    const rule = String(item.rule || item).trim().toLowerCase().replace(/^https?:\/\//, '');
    if (!rule) return false;
    if (rule.startsWith('*.')) return host.endsWith(rule.slice(1));
    if (rule.includes('/')) {
      const slash = rule.indexOf('/');
      const ruleHost = rule.slice(0, slash), rulePath = rule.slice(slash);
      return (host === ruleHost || host.endsWith(`.${ruleHost}`)) && `${parsed.pathname}${parsed.search}`.toLowerCase().startsWith(rulePath);
    }
    return host === rule || host.endsWith(`.${rule}`);
  });
}

module.exports = { parseInput, parseCompanyInput, normalizeUrl, isExcluded, parseDelimited };
