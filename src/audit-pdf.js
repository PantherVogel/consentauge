const PDFDocument = require('pdfkit');
const { summarizeChecks, ratedChecks } = require('./score');

const PAGE = { width: 595.28, height: 841.89, left: 42, right: 42, bottom: 764 };
const WIDTH = PAGE.width - PAGE.left - PAGE.right;
const COLORS = {
  ink: '#17282D', muted: '#586970', line: '#DCE4E4', paper: '#F7F9F8',
  dark: '#14262C', accent: '#C7E879', white: '#FFFFFF', evidence: '#F2F6F5',
  pass: '#17805B', passBg: '#E6F4EC', fail: '#C24540', failBg: '#FBEDEB',
  notice: '#936100', noticeBg: '#FFF1CB',
  unknown: '#596970', unknownBg: '#E9EEF0'
};
const CRITERIA = [
  ['trackers', 'Drittanbieter ohne Zustimmung', 'Werden bekannte Analyse- oder Werbedienste vor der Einwilligung oder nach dem Ablehnen kontaktiert? CMP-Dienste gelten dabei nicht als kritische Drittanbieter.'],
  ['banner', 'Consent-Banner vorhanden', 'Erscheint beim Aufruf der Webseite ein sichtbarer Dialog zur Einwilligung?'],
  ['parity', 'Buttons gleichwertig gestaltet', 'Sind Größe, Schrift und optische Hervorhebung von Akzeptieren und Ablehnen vergleichbar?'],
  ['disclosure', 'Listen für Services und Cookies vorhanden', 'Zeigt die CMP Listen für Dienste sowie Cookies oder Cookie-Zwecke? Ihre Vollständigkeit wird nicht bewertet.'],
  ['legalLinks', 'Impressum und Datenschutz im Banner anklickbar', 'Sind die Links zu Impressum und Datenschutz direkt im Banner sichtbar und anklickbar?'],
  ['legalViews', 'Rechtstexte ohne Blockade lesbar', 'Lassen sich Impressum und Datenschutz öffnen und trotz des Banners lesen?'],
  ['granularity', 'Granulare Auswahl ohne Vorauswahl', 'Können optionale Kategorien oder Dienste getrennt gewählt werden, und sind sie vor der Einwilligung nicht bereits aktiviert?'],
  ['withdrawal', 'Einwilligung einfach widerrufbar', 'Lassen sich die Consent-Einstellungen später über einen dauerhaften Button oder Link wieder öffnen?']
];

function formatDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Unbekannt' : new Intl.DateTimeFormat('de-AT', {
    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Vienna'
  }).format(date);
}

function printable(value, limit = 1400) {
  const text = String(value ?? '').replace(/\r/g, '').replace(/[\u2028\u2029]/g, '\n')
    .replace(/[\u2011\u2013\u2014]/g, '-').replace(/[\u2022]/g, '•').trim();
  return text.length > limit ? `${text.slice(0, limit).trimEnd()} … (gekürzt; vollständiger Befund im Tool)` : text;
}

function drawLogo(doc, x, y) {
  doc.save();
  doc.roundedRect(x, y, 32, 25, 4).lineWidth(1).strokeColor('#90A8AE').stroke();
  doc.moveTo(x + 6, y + 12.5).bezierCurveTo(x + 11, y + 5, x + 21, y + 5, x + 26, y + 12.5)
    .bezierCurveTo(x + 21, y + 20, x + 11, y + 20, x + 6, y + 12.5)
    .lineWidth(1.5).strokeColor(COLORS.accent).stroke();
  doc.circle(x + 16, y + 12.5, 3.2).fill(COLORS.accent);
  doc.restore();
}

function drawBase(doc, first, site) {
  doc.addPage({ size: 'A4', margin: 0 });
  const headerHeight = first ? 112 : 66;
  doc.rect(0, 0, PAGE.width, PAGE.height).fill(COLORS.paper);
  doc.rect(0, 0, PAGE.width, headerHeight).fill(COLORS.dark);
  doc.rect(PAGE.left, headerHeight - 3, 86, 3).fill(COLORS.accent);
  drawLogo(doc, PAGE.left, 19);
  doc.font('Helvetica-Bold').fontSize(15).fillColor(COLORS.white)
    .text('ConsentAuge', 84, 22, { lineBreak: false });
  doc.font('Helvetica').fontSize(8).fillColor('#AFC4C8')
    .text('MINI-AUDIT  /  COOKIE-CONSENT', 337, 28, { width: 215, align: 'right', lineBreak: false });
  if (first) {
    const title = site.name || new URL(site.url).hostname.replace(/^www\./, '');
    doc.font('Helvetica-Bold').fontSize(title.length > 40 ? 20 : 25).fillColor(COLORS.white)
      .text(printable(title, 100), PAGE.left, 61, { width: WIDTH, height: 36, ellipsis: true });
  }
}

function buildOverview(checks) {
  const summary = summarizeChecks(checks);
  const selected = status => checks.filter(check => check.status === status).map(check => check.label ||
    CRITERIA.find(([id]) => id === check.id)?.[1] || check.id);
  const briefList = items => `${items.slice(0, 2).join(' · ')}${items.length > 2 ? ` und ${items.length - 2} weitere` : ''}`;
  if (summary.fail) return {
    status: 'fail', badge: 'AUFFÄLLIG', headline: `${summary.fail} ${summary.fail === 1 ? 'Kriterium ist' : 'Kriterien sind'} auffällig.`,
    body: `${briefList(selected('fail'))}.${summary.unknown ? ` ${summary.unknown} ${summary.unknown === 1 ? 'Kriterium bleibt' : 'Kriterien bleiben'} unklar.` : ''}`
  };
  if (summary.unknown) return {
    status: 'unknown', badge: 'NOCH OFFEN', headline: 'Die Gesamtbewertung ist noch nicht eindeutig.',
    body: `${summary.unknown} ${summary.unknown === 1 ? 'Kriterium bleibt' : 'Kriterien bleiben'} unklar: ${briefList(selected('unknown'))}.`
  };
  if (summary.notice) return {
    status: 'notice', badge: 'HINWEISE', headline: 'Keine roten Befunde, aber Hinweise vorhanden.',
    body: `${briefList(selected('notice'))}. Die Details stehen bei den Prüfkriterien.`
  };
  return { status: 'pass', badge: 'UNAUFFÄLLIG', headline: 'Alle acht Kriterien sind technisch erfüllt.',
    body: 'Im beobachteten Scan gab es keine auffälligen oder ungeklärten Kriterien.' };
}

function drawSummary(doc, site, checks) {
  const counts = summarizeChecks(checks);
  doc.font('Helvetica-Bold').fontSize(7.5).fillColor(COLORS.muted).text('GEPRÜFTE WEBSEITE', PAGE.left, 126);
  doc.font('Helvetica').fontSize(9.2).fillColor(COLORS.ink)
    .text(printable(site.url, 190), PAGE.left, 139, { width: 343, height: 24, ellipsis: true, link: site.url, underline: true });
  doc.font('Helvetica-Bold').fontSize(7.5).fillColor(COLORS.muted).text('SCAN VOM', 418, 126);
  doc.font('Helvetica').fontSize(9.2).fillColor(COLORS.ink).text(formatDate(site.result.checkedAt), 418, 139, { width: 135 });

  const cards = [
    ['ERFÜLLT', counts.pass, COLORS.pass, COLORS.passBg],
    ['AUFFÄLLIG', counts.fail, COLORS.fail, COLORS.failBg],
    ['HINWEIS', counts.notice, COLORS.notice, COLORS.noticeBg],
    ['UNKLAR', counts.unknown, COLORS.unknown, COLORS.unknownBg]
  ];
  const gap = 8, cardWidth = (WIDTH - gap * 3) / 4;
  cards.forEach(([label, count, color, background], index) => {
    const x = PAGE.left + index * (cardWidth + gap);
    doc.roundedRect(x, 167, cardWidth, 58, 5).fill(background);
    doc.font('Helvetica-Bold').fontSize(22).fillColor(color).text(String(count).padStart(2, '0'), x + 11, 179);
    doc.font('Helvetica-Bold').fontSize(7).fillColor(color).text(label, x + 53, 193);
  });
  const overview = buildOverview(checks);
  const overviewY = 236, overviewHeight = 82;
  doc.roundedRect(PAGE.left, overviewY, WIDTH, overviewHeight, 5).fill(COLORS.white);
  doc.roundedRect(PAGE.left, overviewY, WIDTH, overviewHeight, 5).lineWidth(0.7).strokeColor(COLORS.line).stroke();
  doc.rect(PAGE.left, overviewY + 6, 3, overviewHeight - 12).fill(COLORS[overview.status]);
  doc.font('Helvetica-Bold').fontSize(7.5).fillColor(COLORS.muted).text('KURZÜBERBLICK', PAGE.left + 13, overviewY + 11);
  doc.roundedRect(439, overviewY + 9, 98, 18, 3).fill(COLORS[`${overview.status}Bg`]);
  doc.font('Helvetica-Bold').fontSize(7).fillColor(COLORS[overview.status])
    .text(overview.badge, 439, overviewY + 14, { width: 98, align: 'center', lineBreak: false });
  doc.font('Helvetica-Bold').fontSize(10).fillColor(COLORS.ink)
    .text(overview.headline, PAGE.left + 13, overviewY + 33, { width: WIDTH - 28, height: 15, ellipsis: true });
  doc.font('Helvetica').fontSize(8.5).fillColor(COLORS.muted)
    .text(overview.body, PAGE.left + 13, overviewY + 52, { width: WIDTH - 28, height: 25, ellipsis: true, lineGap: 1 });
  doc.font('Helvetica-Bold').fontSize(11).fillColor(COLORS.ink).text('Die acht Prüfkriterien', PAGE.left, 337);
  doc.font('Helvetica').fontSize(8.2).fillColor(COLORS.muted)
    .text('Befund und Beobachtung aus dem letzten Scan', 316, 339, { width: 237, align: 'right' });
  doc.moveTo(PAGE.left, 356).lineTo(PAGE.left + WIDTH, 356).lineWidth(0.7).strokeColor(COLORS.line).stroke();
  return 363;
}

function drawContinuation(doc) {
  doc.font('Helvetica-Bold').fontSize(11).fillColor(COLORS.ink).text('Weitere Prüfkriterien', PAGE.left, 86);
  doc.moveTo(PAGE.left, 105).lineTo(PAGE.left + WIDTH, 105).lineWidth(0.7).strokeColor(COLORS.line).stroke();
  return 113;
}

function drawCheck(doc, check, index, y) {
  const status = ['pass', 'fail', 'notice'].includes(check.status) ? check.status : 'unknown';
  const label = printable(check.label || CRITERIA[index][1], 150);
  const explanation = CRITERIA[index][2];
  const evidence = printable(check.evidence || 'Keine Beobachtung dokumentiert.') || 'Keine Beobachtung dokumentiert.';
  const detailX = 96, detailWidth = 434;
  doc.font('Helvetica-Bold').fontSize(9.5);
  const titleHeight = doc.heightOfString(label, { width: 354, lineGap: 1 });
  doc.font('Helvetica').fontSize(8.7);
  const explanationHeight = doc.heightOfString(explanation, { width: detailWidth, lineGap: 1.4 });
  doc.font('Helvetica').fontSize(8.3);
  const evidenceHeight = doc.heightOfString(evidence, { width: detailWidth - 20, lineGap: 1.6 });
  const explanationY = y + 12 + titleHeight + 6;
  const observationY = explanationY + explanationHeight + 10;
  const evidenceY = observationY + 22;
  const height = Math.ceil(evidenceY - y + evidenceHeight + 19);
  if (y + height > PAGE.bottom) return { fits: false, height };

  doc.roundedRect(PAGE.left, y, WIDTH, height - 7, 5).fill(COLORS.white);
  doc.roundedRect(PAGE.left, y, WIDTH, height - 7, 5).lineWidth(0.6).strokeColor(COLORS.line).stroke();
  doc.rect(PAGE.left, y + 6, 3, height - 19).fill(COLORS[status]);
  doc.roundedRect(PAGE.left + 13, y + 11, 28, 25, 4).fill(COLORS.paper);
  doc.font('Helvetica-Bold').fontSize(9).fillColor(COLORS.muted)
    .text(String(index + 1).padStart(2, '0'), PAGE.left + 13, y + 19, { width: 28, align: 'center', lineBreak: false });
  doc.font('Helvetica-Bold').fontSize(9.5).fillColor(COLORS.ink)
    .text(label, detailX, y + 12, { width: 354, lineGap: 1 });
  const color = COLORS[status], bg = COLORS[`${status}Bg`];
  const tag = { pass: 'ERFÜLLT', fail: 'AUFFÄLLIG', notice: 'HINWEIS', unknown: 'UNKLAR' }[status];
  doc.roundedRect(466, y + 10, 74, 18, 3).fill(bg);
  doc.font('Helvetica-Bold').fontSize(7.1).fillColor(color)
    .text(tag, 466, y + 15, { width: 74, align: 'center', lineBreak: false });
  doc.font('Helvetica').fontSize(8.7).fillColor(COLORS.ink)
    .text(explanation, detailX, explanationY, { width: detailWidth, lineGap: 1.4 });
  const observationHeight = evidenceHeight + 28;
  doc.roundedRect(detailX - 2, observationY, detailWidth + 4, observationHeight, 4).fill(COLORS.evidence);
  doc.font('Helvetica-Bold').fontSize(7).fillColor(COLORS.muted)
    .text('BEOBACHTUNG IM SCAN', detailX + 9, observationY + 7, { width: detailWidth - 20, lineBreak: false });
  doc.font('Helvetica').fontSize(8.3).fillColor(COLORS.muted)
    .text(evidence, detailX + 9, evidenceY, { width: detailWidth - 20, lineGap: 1.6 });
  return { fits: true, height };
}

function drawConsentInformation(doc, site, y) {
  const legacy = site.result.checks.find(check => check.id === 'consentMode');
  const evidence = printable(site.result.consentMode?.evidence || legacy?.automaticEvidence || legacy?.evidence ||
    'Für diesen Scan wurde noch keine Consent-Mode-Information erfasst. Bitte erneut scannen.', 800);
  doc.font('Helvetica').fontSize(8.5);
  const textHeight = doc.heightOfString(evidence, { width: WIDTH - 28, lineGap: 1.4 });
  const height = Math.ceil(59 + textHeight);
  if (y + height > PAGE.bottom) { drawBase(doc, false, site); y = 86; }
  doc.roundedRect(PAGE.left, y, WIDTH, height, 5).fill(COLORS.evidence);
  doc.roundedRect(PAGE.left, y, WIDTH, height, 5).lineWidth(0.6).strokeColor(COLORS.line).stroke();
  doc.font('Helvetica-Bold').fontSize(9).fillColor(COLORS.ink)
    .text('GOOGLE CONSENT MODE · TECHNISCHE INFORMATION', PAGE.left + 13, y + 12);
  doc.font('Helvetica').fontSize(8.5).fillColor(COLORS.ink)
    .text(evidence, PAGE.left + 13, y + 29, { width: WIDTH - 28, lineGap: 1.4 });
  doc.font('Helvetica').fontSize(7.5).fillColor(COLORS.muted)
    .text('Ohne Bewertung und ohne Einfluss auf die Gesamtampel.', PAGE.left + 13, y + height - 19);
}

function createAuditPdf(site) {
  if (site?.result?.status !== 'complete' || !Array.isArray(site.result.checks) || ratedChecks(site.result.checks).length < CRITERIA.length) {
    throw new Error('Für diese Webseite liegt kein vollständiger Scan vor.');
  }
  const checks = CRITERIA.map(([id, label]) => site.result.checks.find(check => check.id === id) || { id, label, status: 'unknown', evidence: 'Nicht geprüft.' });
  const doc = new PDFDocument({ autoFirstPage: false, bufferPages: true, compress: true,
    info: { Title: `ConsentAuge Mini-Audit: ${site.name || site.url}`, Author: 'ConsentAuge', Subject: 'Technische Vorprüfung eines Cookie-Banners' } });
  const chunks = [];
  const ready = new Promise((resolve, reject) => {
    doc.on('data', chunk => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  try {
    drawBase(doc, true, site);
    let y = drawSummary(doc, site, checks);
    checks.forEach((check, index) => {
      let row = drawCheck(doc, check, index, y);
      if (!row.fits) {
        drawBase(doc, false, site);
        y = drawContinuation(doc);
        row = drawCheck(doc, check, index, y);
        if (!row.fits) throw new Error(`Befund ${index + 1} ist für das PDF zu lang.`);
      }
      y += row.height;
    });
    drawConsentInformation(doc, site, y + 9);
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      doc.moveTo(PAGE.left, 777).lineTo(PAGE.left + WIDTH, 777).lineWidth(0.7).strokeColor(COLORS.line).stroke();
      doc.font('Helvetica').fontSize(7.3).fillColor(COLORS.muted)
        .text('Automatische technische Vorprüfung · Keine rechtliche Bewertung · Unklare Befunde manuell prüfen.', PAGE.left, 789, { width: 441 });
      doc.font('Helvetica-Bold').fontSize(7.3).fillColor(COLORS.ink)
        .text(`${i + 1} / ${range.count}`, 490, 789, { width: 63, align: 'right' });
    }
    doc.end();
  } catch (error) {
    doc.destroy(error);
  }
  return ready;
}

module.exports = { createAuditPdf, buildOverview };
