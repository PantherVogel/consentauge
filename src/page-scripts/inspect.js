'use strict';
const DOM_PRELUDE = require('./prelude');
module.exports = `(() => {
  const consentWords = /cookie|consent|einwilligung|privac|datenschutz|zustimmung/i;
  const known = /cookie|consent|cmp[-_](?:banner|cookie|consent|dialog|settings|ui)|onetrust|usercentrics|didomi|borlabs|iubenda|cookiebot|trustarc|quantcast/i;
  const consentAction = /akzept|annehm|accept|allow|agree|zustimm|ablehn|reject|decline|deny|notwendige|essential|einstellungen|settings|preferences|auswahl/i;
  ${DOM_PRELUDE}
  function visible(el, minHeight = 12, inViewport = true) {
    const r = el.getBoundingClientRect(), s = getComputedStyle(el);
    return r.width > 12 && r.height > minHeight && (!inViewport || r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth) &&
      s.display !== 'none' && s.visibility !== 'hidden' && Number(s.opacity) > .05 && !el.closest('[inert],[aria-hidden="true"]');
  }
  const legalLinks = [];
  const scrollXBefore = scrollX, scrollYBefore = scrollY;
  for (const el of all(document).filter(x => x.tagName === 'A' && /^https?:/i.test(x.href || ''))) {
    const label = ((el.innerText || '') + ' ' + (el.getAttribute('aria-label') || '')).trim();
    const kind = /impressum|imprint|legal (?:notice|notes?)|anbieterkennzeichnung/i.test(label + ' ' + el.href) ? 'imprint' : /datenschutz|privacy policy|privacy notice|privacy statement/i.test(label + ' ' + el.href) ? 'privacy' : null;
    if (!kind || !visible(el, 8, false)) continue;
    el.scrollIntoView({ block: 'center', inline: 'nearest' });
    const r = el.getBoundingClientRect(), x = Math.max(1, Math.min(innerWidth - 1, r.x + r.width / 2)), y = Math.max(1, Math.min(innerHeight - 1, r.y + r.height / 2));
    const hit = deepHit(x, y);
    legalLinks.push({ kind, text: label.slice(0, 100), href: el.href, clickable: el === hit || el.contains(hit) });
  }
  scrollTo(scrollXBefore, scrollYBefore);
  const candidates = all(document).filter(el => {
    if (el.id === 'cmp-root' && el.querySelector('#cmp-banner,#cmp-settings')) return false;
    const id = (el.id || '') + ' ' + (typeof el.className === 'string' ? el.className : '');
    const role = el.getAttribute('role') || '';
    const identified = known.test(id) || role === 'dialog' || el.tagName === 'DIALOG';
    if (el.matches('html,body') || !identified && !el.matches('div,aside,section,article')) return false;
    const style = getComputedStyle(el);
    if (!identified && !['fixed', 'sticky'].includes(style.position)) return false;
    if (['HEADER', 'NAV', 'MAIN', 'FOOTER'].includes(el.tagName) && !identified) return false;
    if (el.closest('main,article,[role="main"]') && !['fixed', 'sticky'].includes(style.position) && role !== 'dialog' && el.tagName !== 'DIALOG') return false;
    if (!visible(el)) return false;
    const text = (el.innerText || '').slice(0, 3500);
    if (!consentWords.test(text)) return false;
    const actions = all(el).filter(x => /^(BUTTON|A|INPUT)$/.test(x.tagName) || x.getAttribute('role') === 'button').filter(visible);
    const actionText = actions.map(x => (x.innerText || x.value || x.getAttribute('aria-label') || '').trim()).join(' ');
    // Embedded-media placeholders often mention cookies but offer no site-wide consent choice.
    return (identified || ['fixed', 'sticky'].includes(style.position)) && consentAction.test(actionText);
  });
  const ranked = candidates.map(el => {
    const r = el.getBoundingClientRect(), style = getComputedStyle(el);
    const text = (el.innerText || '').trim();
    const actions = all(el).filter(x => /^(BUTTON|A|INPUT)$/.test(x.tagName) || x.getAttribute('role') === 'button').filter(visible);
    const actionText = actions.map(x => (x.innerText || x.value || x.getAttribute('aria-label') || '').trim()).join(' ');
    const hasDecisionButtons = /akzeptier|annehm|accept|zustimm|geht klar|alles klar|einverstanden/i.test(actionText) && /ablehn|reject|deny|notwendig|erforderlich|essenziel|essential|necessary/i.test(actionText);
    const score = (style.position === 'fixed' ? 5 : 0) + (known.test(el.id + ' ' + el.className) ? 4 : 0) + (el.getAttribute('role') === 'dialog' ? 4 : 0) + (el.matches('.brlbs-cmpnt-dialog') ? 12 : 0) + (hasDecisionButtons ? 8 : 0) + Math.min(actions.length, 5) - Math.min(text.length / 1500, 3) - (r.width * r.height > innerWidth * innerHeight * .9 ? 6 : 0);
    return { el, text, actions, score };
  }).filter(x => x.actions.length && x.text.length > 20).sort((a,b) => b.score - a.score);
  const best = ranked[0];
  if (!best) {
    const cmpPattern = /usercentrics|onetrust|cookiebot|didomi|borlabs|iubenda|trustarc|quantcast|consent[-_]?manager|consent[-_]?banner|cookie[-_]?consent|cookie[-_]?banner|cmp[-_](ui|frame)/i;
    const frames = [...document.querySelectorAll('iframe')].filter(x => cmpPattern.test((x.src || '') + ' ' + x.id + ' ' + x.className));
    let cmpRuntime = null;
    try {
      if (window.UC_UI?.isInitialized?.()) cmpRuntime = { provider: 'Usercentrics', consentRequired: window.UC_UI.isConsentRequired?.() };
    } catch {}
    const cmpHint = !!cmpRuntime || frames.length > 0 || [...document.querySelectorAll('script,aside,[id],[class]')].some(x => cmpPattern.test((x.src || '') + ' ' + x.id + ' ' + (typeof x.className === 'string' ? x.className : ''))) || [...document.querySelectorAll('a,button,[role="button"]')].some(x => /cookie.{0,25}(einstellung|settings)|consent.{0,25}(settings|widerruf)/i.test((x.getAttribute('aria-label') || '') + ' ' + (x.title || '') + ' ' + (x.textContent || '').slice(0, 100)));
    const bodyText = (document.body?.innerText || '').trim();
    const main = document.querySelector('main,[role="main"]');
    const mainText = (main?.innerText || '').trim();
    return { banner: false, cmpHint, cmpRuntime, frameHint: frames.some(visible), pageTitle: document.title,
      pageText: bodyText.slice(0, 1800), contentReady: main ? mainText.length >= 80 : bodyText.length >= 80,
      finalUrl: location.href, legalLinks };
  }
  const buttonData = best.actions.map(el => {
    const text = (el.innerText || el.value || el.getAttribute('aria-label') || el.title || '').trim().replace(/\\s+/g, ' ').slice(0, 120);
    const r = el.getBoundingClientRect(), s = getComputedStyle(el);
    let surface = null;
    for (let parent = el.parentElement; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      const color = style.backgroundColor.match(/^rgba?\\(([^)]+)\\)$/i)?.[1].split(',').map(Number);
      if (color && (color.length < 4 || color[3] >= .99)) { surface = style.backgroundColor; break; }
    }
    return { text, rect: { x: r.x, y: r.y, width: r.width, height: r.height }, background: s.backgroundColor, surface, color: s.color,
      borderColor: s.borderTopColor, borderWidth: parseFloat(s.borderTopWidth), boxShadow: s.boxShadow,
      fontSize: parseFloat(s.fontSize), opacity: Number(s.opacity), el };
  }).filter(x => x.text);
  function find(regex) { return buttonData.find(b => regex.test(b.text)); }
  const largest = candidates => candidates.sort((a, b) => b.rect.width * b.rect.height - a.rect.width * a.rect.height)[0];
  const consentLabel = best.text.match(/(?:mit|durch)\s+(?:einen?\s+)?klick\s+auf\s*[„"']([^“"']{2,60})[“"']\s*(?:willigst|stimmst|akzeptierst)/i)?.[1]?.trim();
  const accept = largest(buttonData.filter(b => (/alle akzeptieren|alles akzeptieren|akzeptiere alle|akzeptieren|annehmen|accept all|accept cookies|accept|allow all|agree to all|alle zulassen|alle zustimmen|zustimmen|i agree|accepter tout|geht klar|alles klar|einverstanden/i.test(b.text) || /^ok(?:ay)?$/i.test(b.text) || consentLabel?.toLocaleLowerCase() === b.text.toLocaleLowerCase()) && !/nicht|ablehnen|reject|decline|ohne|nur|only|notwendig|erforderlich|essenziel|essential|necessary/i.test(b.text)));
  const reject = largest(buttonData.filter(b => /alle ablehnen|alles ablehnen|ablehnen|reject all|reject optional|reject non-essential|reject|\\bdeny\\b|decline|nur (?:technisch |unbedingt )?(?:notwendige|erforderliche|essenzielle)|nur funktionale|verweigern|nicht zustimmen|nicht einverstanden|ohne einwilligung|keine optionalen|only necessary|only essential|continue without|ohne zustimmung|ohne optionale|refuse all|tout refuser/i.test(b.text)));
  const settingsPattern = /einstellungen|settings|preferences|präferenzen|anpassen|customi[sz]e|optionen|manage|verwalten|auswahl|konfigurieren/i;
  const settings = find(settingsPattern);
  const viewportArea = innerWidth * innerHeight;
  const blockingOverlayCoverage = Math.max(0, ...all(document).filter(el => {
    if (el === best.el || el.contains(best.el) || !visible(el)) return false;
    const style = getComputedStyle(el), rect = el.getBoundingClientRect();
    return style.position === 'fixed' && style.pointerEvents !== 'none' && rect.width * rect.height > viewportArea * .6;
  }).map(el => {
    const rect = el.getBoundingClientRect();
    return Math.min(1, rect.width * rect.height / viewportArea);
  }));
  const bannerLegalLinks = all(best.el).filter(x => x.tagName === 'A' && /^https?:/i.test(x.href || '') && visible(x, 8)).map(el => {
    const text = ((el.innerText || '') + ' ' + (el.getAttribute('aria-label') || '')).trim();
    const kind = /impressum|imprint|legal (?:notice|notes?)|anbieterkennzeichnung/i.test(text + ' ' + el.href) ? 'imprint' : /datenschutz|privacy policy|privacy notice|privacy statement/i.test(text + ' ' + el.href) ? 'privacy' : null;
    const r = el.getBoundingClientRect(), hit = deepHit(r.x + r.width / 2, r.y + r.height / 2);
    return { kind, text: text.slice(0, 100), href: el.href, clickable: el === hit || el.contains(hit) };
  }).filter(x => x.kind);
  if (reject) reject.el.setAttribute('data-consentauge-reject', '1');
  const plain = b => b && ({ text: b.text, rect: b.rect, background: b.background, surface: b.surface, color: b.color,
    borderColor: b.borderColor, borderWidth: b.borderWidth, boxShadow: b.boxShadow, fontSize: b.fontSize, opacity: b.opacity });
  const settingsCandidates = buttonData.filter(b => b !== accept && b !== reject &&
    !/^ok(?:ay)?$/i.test(b.text) &&
    !/^[„“"']?alle\s+(?:akzeptieren|ablehnen)[„“"']?$/i.test(b.text) &&
    !/^sprache (?:auswählen|wechseln)$/i.test(b.text) &&
    !/einwilligung speichern|auswahl speichern|save (?:my )?(?:choice|consent)/i.test(b.text) &&
    !/^(?:on|off)$/i.test(b.text) &&
    !(b.el.tagName === 'A' && /impressum|imprint|datenschutz|privacy|agb|terms/i.test(b.text)) &&
    !(b.el.tagName === 'A' && b.el.href && /^https?:/i.test(b.el.href) && new URL(b.el.href, location.href).pathname !== location.pathname))
    .sort((a, b) => Number(settingsPattern.test(b.text)) - Number(settingsPattern.test(a.text)))
    .map(plain);
  return { banner: true, pageTitle: document.title, finalUrl: location.href,
    bannerText: best.text.slice(0, 650), accept: plain(accept), reject: plain(reject), settings: plain(settings), settingsCandidates,
    legalLinks, bannerLegalLinks,
    bannerCoverage: Math.min(1, best.el.getBoundingClientRect().width * best.el.getBoundingClientRect().height / (innerWidth * innerHeight)),
    blockingOverlayCoverage,
    scrollLocked: ['hidden', 'clip'].includes(getComputedStyle(document.body).overflow) || ['hidden', 'clip'].includes(getComputedStyle(document.documentElement).overflow),
    buttons: buttonData.slice(0, 12).map(plain), element: { tag: best.el.tagName, id: best.el.id,
      shadow: best.el.getRootNode() !== document, shadowHostId: best.el.getRootNode().host?.id || '',
      shadowHostDirect: best.el.getRootNode().host?.getRootNode() === document,
      className: String(best.el.className).slice(0, 160) } };
})()`;
