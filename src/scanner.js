const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { randomUUID } = require('node:crypto');
const { screenshotDir } = require('./store');
const { loadConfig } = require('./config');
const { assertPublicUrl } = require('./network-policy');

const cloudMode = loadConfig().cloud;

const PROVIDERS = [
  { name: 'Google Analytics', domains: ['google-analytics.com'], labels: /google analytics|ga4/i },
  { name: 'Google Tag Manager', domains: ['googletagmanager.com'], labels: /google tag manager/i },
  { name: 'Google Ads', domains: ['doubleclick.net', 'googleadservices.com', 'googlesyndication.com'], labels: /google ads|doubleclick|google advertising/i },
  { name: 'Meta/Facebook', domains: ['facebook.net', 'facebook.com'], labels: /facebook|meta pixel|meta platforms/i },
  { name: 'Hotjar', domains: ['hotjar.com'], labels: /hotjar/i },
  { name: 'Microsoft Clarity', domains: ['clarity.ms'], labels: /clarity/i },
  { name: 'TikTok', domains: ['tiktok.com'], labels: /tiktok/i },
  { name: 'X/Twitter', domains: ['ads-twitter.com', 'twitter.com'], labels: /twitter|x pixel/i },
  { name: 'Snapchat', domains: ['snapchat.com'], labels: /snapchat/i }
];

function browserPaths() {
  const choices = [process.env.CMP_BROWSER_PATH,
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/microsoft-edge',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
  return [...new Set(choices.filter(p => p && fs.existsSync(p)))];
}

function browserPath() { return browserPaths()[0]; }

class CDP {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', event => {
      const msg = JSON.parse(event.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject, timer } = this.pending.get(msg.id);
        clearTimeout(timer); this.pending.delete(msg.id);
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result || {});
      }
      if (msg.method) for (const fn of this.listeners.get(msg.method) || []) fn(msg.params || {});
    });
    this.ws.addEventListener('close', event => {
      for (const entry of this.pending.values()) { clearTimeout(entry.timer); entry.reject(new Error(`Browser-Verbindung beendet (Code ${event.code}${event.reason ? `: ${event.reason}` : ''}).`)); }
      this.pending.clear();
    });
  }
  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }
  async send(method, params = {}, timeout = 15000, sessionId = null) {
    await this.ready;
    return new Promise((resolve, reject) => {
      const id = ++this.id;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`${method}: Zeitüberschreitung`)); }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }
  close() { this.ws.close(); }
}

async function launchWithExecutable(executable, signal, forceHeadless = false) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'consentauge-'));
  const headed = process.platform === 'win32' && process.env.CMP_BROWSER_HEADLESS !== '1' && !forceHeadless;
  const child = spawn(executable, [
    ...(headed ? ['--start-minimized', '--window-position=-32000,-32000'] : ['--headless=new']),
    ...(process.env.CMP_BROWSER_NO_SANDBOX === '1' ? ['--no-sandbox'] : []),
    '--remote-debugging-port=0', '--remote-allow-origins=*',
    `--user-data-dir=${profile}`, '--window-size=1440,900', 'about:blank'
  ], { stdio: 'ignore', windowsHide: true });
  const stop = () => child.kill();
  signal?.addEventListener('abort', stop, { once: true });
  let browserCdp;
  let spawnError;
  child.on('error', error => { spawnError = error; });
  const cleanup = async () => {
    if (browserCdp) {
      try { await browserCdp.send('Browser.close', {}, 2000); } catch {}
      try { browserCdp.close(); } catch {}
    }
    stop();
    signal?.removeEventListener('abort', stop);
    for (let i = 0; i < 6; i++) {
      await delay(150);
      try { fs.rmSync(profile, { recursive: true, force: true }); break; } catch {}
    }
  };
  try {
    let port, activeContents;
    const activeFile = path.join(profile, 'DevToolsActivePort');
    for (let i = 0; i < 100; i++) {
      if (signal?.aborted) throw new Error('Scan abgebrochen.');
      if (spawnError) throw spawnError;
      if (child.exitCode !== null) throw new Error(`Browser wurde mit Exit-Code ${child.exitCode} beendet.`);
      if (fs.existsSync(activeFile)) {
        try {
          activeContents = fs.readFileSync(activeFile, 'utf8');
          port = Number(activeContents.split(/\r?\n/)[0]);
          if (port && activeContents.split(/\r?\n/)[1]) break;
        } catch (error) { if (error.code !== 'EBUSY' && error.code !== 'EPERM') throw error; }
      }
      await delay(100, undefined, { signal });
    }
    if (!port) throw new Error('Browser konnte nicht gestartet werden. CMP_BROWSER_PATH prüfen.');
    browserCdp = new CDP(`ws://127.0.0.1:${port}${activeContents.split(/\r?\n/)[1]}`);
    await browserCdp.ready;
    const created = await browserCdp.send('Target.createTarget', { url: 'about:blank' });
    const attached = await browserCdp.send('Target.attachToTarget', { targetId: created.targetId, flatten: true });
    const cdp = {
      on: (method, fn) => browserCdp.on(method, fn),
      send: (method, params = {}, timeout = 15000) => browserCdp.send(method, params, timeout, attached.sessionId)
    };
    const security = { blockedNavigation: null };
    cdp.security = security;
    if (cloudMode) {
      const cache = new Map();
      cdp.on('Fetch.requestPaused', params => {
        void (async () => {
          try {
            await assertPublicUrl(params.request.url, cache);
            await cdp.send('Fetch.continueRequest', { requestId: params.requestId });
          } catch (error) {
            if (params.resourceType === 'Document') security.blockedNavigation = error.message;
            try { await cdp.send('Fetch.failRequest', { requestId: params.requestId, errorReason: 'BlockedByClient' }); } catch {}
          }
        })();
      });
      await cdp.send('Fetch.enable', { patterns: [{ urlPattern: 'http://*', requestStage: 'Request' }, { urlPattern: 'https://*', requestStage: 'Request' }] });
    }
    return { cdp, child, profile, security, stop: cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

async function launch(signal, { headless = false } = {}) {
  const choices = browserPaths();
  if (!choices.length) throw new Error('Kein Edge oder Chrome gefunden. Browserpfad über CMP_BROWSER_PATH setzen.');
  const failures = [];
  for (const executable of choices) {
    if (signal?.aborted) throw new Error('Scan abgebrochen.');
    try { return await launchWithExecutable(executable, signal, headless); }
    catch (error) {
      if (signal?.aborted) throw error;
      failures.push(`${path.basename(executable)}: ${error.message}`);
    }
  }
  throw new Error(`Kein Prüf-Browser konnte gestartet werden. ${failures.join(' | ')}`);
}

const INSPECT_SCRIPT = `(() => {
  const consentWords = /cookie|consent|einwilligung|privac|datenschutz|zustimmung/i;
  const known = /cookie|consent|cmp|onetrust|usercentrics|didomi|borlabs|iubenda|cookiebot|trustarc|quantcast/i;
  const consentAction = /akzept|annehm|accept|agree|zustimm|ablehn|reject|decline|deny|einstellungen|settings|preferences|auswahl/i;
  function all(root, depth = 0) {
    let items = [...root.querySelectorAll('*')];
    if (depth < 2) for (const el of items) if (el.shadowRoot) items.push(...all(el.shadowRoot, depth + 1));
    return items;
  }
  function visible(el, minHeight = 12, inViewport = true) {
    const r = el.getBoundingClientRect(), s = getComputedStyle(el);
    return r.width > 12 && r.height > minHeight && (!inViewport || r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth) &&
      s.display !== 'none' && s.visibility !== 'hidden' && Number(s.opacity) > .05 && !el.closest('[inert],[aria-hidden="true"]');
  }
  function deepHit(x, y) {
    let hit = document.elementFromPoint(x, y);
    while (hit?.shadowRoot?.elementFromPoint(x, y)) hit = hit.shadowRoot.elementFromPoint(x, y);
    return hit;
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
    const score = (style.position === 'fixed' ? 5 : 0) + (/cookie|consent|cmp|onetrust|usercentrics|didomi|borlabs|iubenda|cookiebot/i.test(el.id + ' ' + el.className) ? 4 : 0) + (el.getAttribute('role') === 'dialog' ? 4 : 0) + (el.matches('.brlbs-cmpnt-dialog') ? 12 : 0) + (hasDecisionButtons ? 8 : 0) + Math.min(actions.length, 5) - Math.min(text.length / 1500, 3) - (r.width * r.height > innerWidth * innerHeight * .9 ? 6 : 0);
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
  const accept = largest(buttonData.filter(b => (/alle akzeptieren|alles akzeptieren|akzeptiere alle|akzeptieren|annehmen|accept all|accept|allow all|agree to all|alle zulassen|zustimmen|i agree|accepter tout|geht klar|alles klar|einverstanden/i.test(b.text) || /^ok(?:ay)?$/i.test(b.text) || consentLabel?.toLocaleLowerCase() === b.text.toLocaleLowerCase()) && !/nicht|ablehnen|reject|decline|ohne|nur|only|notwendig|erforderlich|essenziel|essential|necessary/i.test(b.text)));
  const reject = largest(buttonData.filter(b => /alle ablehnen|alles ablehnen|ablehnen|reject all|reject|\\bdeny\\b|decline|nur notwendige|nur erforderliche|nur essenzielle|only necessary|only essential|continue without|ohne zustimmung|refuse all|tout refuser/i.test(b.text)));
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

const LEGAL_VISIBILITY_SCRIPT = `(() => {
  const root = document.querySelector('main,[role="main"],article') || document.body;
  const text = [...root.querySelectorAll('h1,h2,h3,p,li')].filter(el => {
    const r = el.getBoundingClientRect(), s = getComputedStyle(el);
    return (el.innerText || '').trim().length > 20 && r.width > 50 && r.height > 8 && r.bottom > 80 && r.top < innerHeight - 30 && s.visibility !== 'hidden';
  }).slice(0, 14);
  let blocked = 0, sampled = 0;
  for (const el of text) {
    const r = el.getBoundingClientRect();
    const x = Math.max(2, Math.min(innerWidth - 2, r.x + Math.min(r.width / 2, 300)));
    const y = Math.max(80, Math.min(innerHeight - 30, r.y + Math.min(r.height / 2, 20)));
    if (y < r.top || y > r.bottom) continue;
    sampled++;
    let hit = document.elementFromPoint(x, y);
    while (hit?.shadowRoot?.elementFromPoint(x, y)) hit = hit.shadowRoot.elementFromPoint(x, y);
    if (hit === el || el.contains(hit)) continue;
    for (let node = hit; node; node = node.parentNode || node.getRootNode()?.host) {
      if (node.nodeType !== 1) continue;
      if (/usercentrics|cookiebot|onetrust|didomi|borlabs|consent|cookie|cmp|overlay/i.test(String(node.id || '') + ' ' + String(node.className || ''))) { blocked++; break; }
    }
  }
  return { sampled, blocked };
})()`;

const SETTINGS_SCRIPT = `(() => {
  const oneTrust = document.querySelector('#onetrust-pc-sdk');
  if (oneTrust) {
    const panelRect = oneTrust.getBoundingClientRect();
    const panelStyle = getComputedStyle(oneTrust);
    if (panelRect.width > 5 && panelRect.height > 5 && panelStyle.display !== 'none' && panelStyle.visibility !== 'hidden') {
      const toggles = [...oneTrust.querySelectorAll('input.category-switch-handler')].filter(el => {
        if (el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
        const label = oneTrust.querySelector('label[for="' + el.id + '"]');
        const rect = label?.getBoundingClientRect();
        const group = el.getAttribute('data-optanongroupid');
        const tab = group && oneTrust.querySelector('[role="tab"][aria-controls="ot-desc-id-' + group + '"]');
        const tabRect = tab?.getBoundingClientRect();
        return (rect?.width > 5 && rect?.height > 5 && getComputedStyle(label).visibility !== 'hidden') ||
          (tabRect?.width > 5 && tabRect?.height > 5 && getComputedStyle(tab).visibility !== 'hidden');
      });
      const exposed = toggles.some(el => {
        const label = oneTrust.querySelector('label[for="' + el.id + '"]');
        const rect = label?.getBoundingClientRect();
        return rect?.width > 5 && rect?.height > 5;
      });
      if (exposed) return {
        text: (oneTrust.innerText || '').slice(0, 20000),
        controls: toggles.map(el => oneTrust.querySelector('label[for="' + el.id + '"]')?.innerText?.trim() || el.id),
        categoryCount: toggles.length, serviceCount: 0
      };
    }
  }
  const cookieFirst = [...document.querySelectorAll('.cookiefirst-root')].find(el => {
    const rect = el.getBoundingClientRect(), style = getComputedStyle(el);
    return rect.width > 5 && rect.height > 5 && style.display !== 'none' && style.visibility !== 'hidden';
  });
  if (cookieFirst) {
    const categorySwitches = [...cookieFirst.querySelectorAll('[data-testid="categorySwitch"][role="checkbox"]')].filter(el => {
      const rect = el.getBoundingClientRect(), style = getComputedStyle(el);
      return !el.disabled && el.getAttribute('aria-disabled') !== 'true' &&
        rect.width > 5 && rect.height > 5 && style.display !== 'none' && style.visibility !== 'hidden';
    });
    if (categorySwitches.length) return {
      text: (cookieFirst.innerText || '').slice(0, 20000),
      controls: categorySwitches.map(el => (el.getAttribute('aria-label') || '').trim()).filter(Boolean),
      categoryCount: categorySwitches.length, serviceCount: 0
    };
  }
  function all(root, depth = 0) {
    const items = [...root.querySelectorAll('*')];
    if (depth < 2) for (const el of items) if (el.shadowRoot) items.push(...all(el.shadowRoot, depth + 1));
    return items;
  }
  const usercentricsRoot = document.querySelector('#usercentrics-root');
  const nodes = usercentricsRoot?.children.length ? [usercentricsRoot, ...all(usercentricsRoot)] : all(document);
  const visible = el => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return r.width > 5 && r.height > 5 && s.display !== 'none' && s.visibility !== 'hidden' && !el.closest('[inert],[aria-hidden="true"]'); };
  const detailFields = nodes.filter(el => el.matches('fieldset') && visible(el) && el.querySelector('legend') &&
    [...el.querySelectorAll('button')].some(button => visible(button) && /^(?:details(?: anzeigen| verbergen)?|show details|hide details|view details)$/i.test((button.innerText || '').trim())));
  if (detailFields.length) {
    const categories = detailFields.filter(field => [...field.querySelectorAll('input[type="checkbox"],[role="switch"]')]
      .some(input => !input.disabled && input.getAttribute('aria-disabled') !== 'true' && visible(input.closest('label') || input)));
    if (categories.length) return { text: detailFields.map(field => (field.innerText || '').trim()).join(' | ').slice(0, 20000),
      controls: categories.map(field => (field.querySelector('legend')?.innerText || '').trim()),
      categoryCount: categories.length, serviceCount: 0 };
  }
  const groupedCmp = nodes.find(el => el.id === 'cmp-settings' && visible(el));
  if (groupedCmp) {
    const categories = all(groupedCmp).filter(el => el.matches('input[type="checkbox"][id^="cookie-group-"]') && !el.disabled);
    const services = all(groupedCmp).filter(el => el.matches('input[type="checkbox"][id^="app-"]') && !el.disabled && visible(el));
    return { text: (groupedCmp.innerText || '').slice(0, 20000),
      controls: [...categories, ...services].map(el => el.getAttribute('aria-label') || el.id),
      categoryCount: categories.length, serviceCount: services.length };
  }
  const panels = nodes.filter(el => !el.matches('html,body') && el.matches('[role="dialog"],dialog,[id*="consent" i],[id*="cookie" i],[class*="consent" i],[class*="cookie" i],[id*="uc-" i],[class*="cmp" i],#ccm-control-panel')).filter(visible).sort((a,b) => {
    const toggles = el => el.querySelectorAll('input[type="checkbox"], [role="switch"], [aria-checked]').length;
    return toggles(b) - toggles(a) || (a.innerText || '').length - (b.innerText || '').length;
  });
  const panel = panels[0];
  const panelNodes = panel ? all(panel) : nodes;
  const selectedView = label => panelNodes.some(el => el.matches('button') && (el.innerText || '').trim() === label && (/selected/i.test(String(el.className)) || el.getAttribute('aria-pressed') === 'true'));
  const purposeView = selectedView('Nach Zweck anzeigen'), partnerView = selectedView('Nach Partner anzeigen');
  const controls = panelNodes.filter(el => el.matches('input[type="checkbox"], [role="switch"], button[aria-pressed], [aria-checked]')).filter(el => (visible(el) || (el.matches('input[type="checkbox"]') && ([...(el.labels || [])].some(visible) || (el.closest('.ccm-control-panel--purpose') && visible(el.closest('.ccm-control-panel--purpose'))) || (el.closest('label') && visible(el.closest('label')))))) && !el.disabled && el.getAttribute('aria-disabled') !== 'true' && el.getAttribute('aria-readonly') !== 'true').map(el => {
    const labelledBy = (el.getAttribute('aria-labelledby') || '').split(/\\s+/).map(id => el.getRootNode().getElementById?.(id)?.innerText || '').join(' ');
    const associatedLabels = el.labels ? [...el.labels].map(label => label.innerText || '').join(' ') : '';
    const text = [el.getAttribute('aria-label'), labelledBy, associatedLabels, el.closest('label')?.innerText, el.parentElement?.innerText, el.parentElement?.parentElement?.innerText].map(x => (x || '').trim().replace(/\\s+/g, ' ')).find(Boolean)?.slice(0, 220) || '';
    return { text, category: !!el.closest('.cf3-cat,.ccm-control-panel--purpose,#cn-selects,[id*="categor" i],[class*="categor" i]') || /categoryconsent/i.test(el.getAttribute('data-action-type') || '') };
  }).filter(x => x.text);
  const text = (panels.find(x => (x.innerText || '').length < 20000 && (x.innerText || '').length > 30)?.innerText || document.body.innerText || '').slice(0, 20000);
  const optional = controls.filter(x => !/notwendig|essential|strictly necessary|erforderlich/i.test(x.text));
  const categories = optional.filter(x => purposeView || x.category || /marketing|werbung|advertising|statistik|statistic|analyse|analytics|funktional|functional|performance|präferenz|preferences|externe medien/i.test(x.text));
  const services = optional.filter(x => partnerView || /google|facebook|meta|hotjar|tiktok|youtube|microsoft|amazon|linkedin|matomo|pinterest|snapchat/i.test(x.text));
  return { text, controls: controls.slice(0, 60).map(x => x.text), categoryCount: categories.length, serviceCount: services.length };
})()`;

const DISCLOSURE_SCRIPT = `(() => {
  const visible = el => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return r.width > 5 && r.height > 5 && s.display !== 'none' && s.visibility !== 'hidden' && !el.closest('[inert],[aria-hidden="true"]'); };
  const oneTrust = document.querySelector('#onetrust-pc-sdk');
  if (oneTrust && visible(oneTrust)) {
    const tabs = [...oneTrust.querySelectorAll('.category-menu-switch-handler[role="tab"][aria-controls^="ot-desc-id-"]')]
      .filter(el => visible(el) && !/notwendig|erforderlich|necessary|essential/i.test(el.innerText || ''));
    const target = tabs.some(el => el.getAttribute('aria-selected') === 'true') ? null : tabs[0];
    target?.scrollIntoView({ block: 'center', inline: 'nearest' });
    const rect = target?.getBoundingClientRect();
    return { serviceCount: 0, cookieCount: tabs.length, cookieKind: 'Cookie-Kategorien', panelFound: true,
      target: rect ? { text: (target.innerText || '').trim().slice(0, 80), rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } } : null };
  }
  function all(root, depth = 0) {
    const items = [...root.querySelectorAll('*')];
    if (depth < 2) for (const el of items) if (el.shadowRoot) items.push(...all(el.shadowRoot, depth + 1));
    return items;
  }
  const usercentricsRoot = document.querySelector('#usercentrics-root');
  const nodes = usercentricsRoot?.children.length ? [usercentricsRoot, ...all(usercentricsRoot)] : all(document);
  const detailFields = nodes.filter(el => el.matches('fieldset') && visible(el) && el.querySelector('legend') &&
    [...el.querySelectorAll('button')].some(button => visible(button) && /^(?:details(?: anzeigen| verbergen)?|show details|hide details|view details)$/i.test((button.innerText || '').trim())));
  if (detailFields.length) {
    const names = detailFields.flatMap(field => [...field.querySelectorAll('ul li')].filter(visible).map(item => {
      const parts = [...item.querySelectorAll('p,dt,dd')].map(part => (part.innerText || '').trim());
      const nameIndex = parts.findIndex(part => /^name:?$/i.test(part));
      return nameIndex >= 0 ? parts[nameIndex + 1] || '' : '';
    })).filter(Boolean);
    const targetField = detailFields.find(field => [...field.querySelectorAll('button')]
      .some(button => visible(button) && /^(?:details(?: anzeigen)?|show details|view details)$/i.test((button.innerText || '').trim())));
    const target = targetField && [...targetField.querySelectorAll('button')]
      .find(button => visible(button) && /^(?:details(?: anzeigen)?|show details|view details)$/i.test((button.innerText || '').trim()));
    target?.scrollIntoView({ block: 'center', inline: 'nearest' });
    const rect = target?.getBoundingClientRect();
    return { serviceCount: new Set(names).size, cookieCount: detailFields.length,
      serviceKind: 'Services', cookieKind: 'Cookie-Kategorien', panelFound: true,
      target: rect ? { text: (target.innerText || '').trim(), key: (targetField.querySelector('legend')?.innerText || '').trim(),
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } } : null };
  }
  const groupedCmp = nodes.find(el => el.id === 'cmp-settings' && visible(el));
  if (groupedCmp) {
    const items = all(groupedCmp);
    const categories = items.filter(el => el.matches('input[type="checkbox"][id^="cookie-group-"]') && !el.disabled);
    const services = items.filter(el => el.matches('input[type="checkbox"][id^="app-"]') && !el.disabled && visible(el));
    const target = items.find(el => el.matches('button[id^="cookie-group-toggle-"]') && visible(el) && el.getAttribute('aria-expanded') !== 'true');
    target?.scrollIntoView({ block: 'center', inline: 'nearest' });
    const rect = target?.getBoundingClientRect();
    return { serviceCount: services.length, cookieCount: categories.length,
      serviceKind: 'Services', cookieKind: 'Cookie-Kategorien', panelFound: true,
      target: rect ? { text: (target.getAttribute('aria-label') || target.innerText || target.id).trim().slice(0, 80), rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } } : null };
  }
  const consentManager = nodes.find(el => el.matches('.wt-consent-manager') && visible(el));
  if (consentManager) {
    const items = all(consentManager);
    const categories = items.filter(el => el.matches('button.consent-type-button') && visible(el));
    const services = items.filter(el => el.matches('input[name^="wt-consent-party-"]') && visible(el.closest('label') || el))
      .map(el => (el.closest('label')?.innerText || '').trim()).filter(Boolean);
    const target = categories.find(el => !el.classList.contains('active') && !/required|necessary|essential|notwendig/i.test(el.innerText || ''));
    target?.scrollIntoView({ block: 'center', inline: 'nearest' });
    const rect = target?.getBoundingClientRect();
    return { serviceCount: new Set(services).size, cookieCount: categories.length,
      serviceKind: 'Services', cookieKind: 'Cookie-Kategorien', panelFound: true,
      target: rect ? { text: (target.innerText || '').trim().slice(0, 80), rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } } : null };
  }
  const usercentricsTabList = nodes.find(el => el.id === 'uc-tab-list' && visible(el));
  if (usercentricsTabList) {
    const listCount = panelId => {
      const panel = nodes.find(el => el.id === panelId && visible(el));
      return panel ? new Set([...panel.querySelectorAll('[data-testid="uc-expandable-card"] [role="heading"]')]
        .filter(visible).map(el => (el.innerText || '').trim()).filter(Boolean)).size : 0;
    };
    const serviceCount = listCount('uc-panel-services');
    const cookieCount = listCount('uc-panel-categories');
    const tab = controls => nodes.find(el => el.matches('[role="tab"]') && el.getAttribute('aria-controls') === controls && visible(el) && el.getAttribute('aria-selected') !== 'true');
    const target = !serviceCount ? tab('uc-panel-services') : !cookieCount ? tab('uc-panel-categories') : null;
    target?.scrollIntoView({ block: 'center', inline: 'nearest' });
    const rect = target?.getBoundingClientRect();
    return { serviceCount, cookieCount, serviceKind: 'Services', cookieKind: 'Cookie-Kategorien', panelFound: true,
      target: rect ? { text: (target.innerText || '').trim().slice(0, 80), rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } } : null };
  }
  const usercentricsTabs = nodes.find(el => el.id === 'uc-tabs-header' && visible(el));
  if (usercentricsTabs) {
    const categoryTab = nodes.find(el => el.id === 'categories-tab-button' && visible(el));
    const serviceTab = nodes.find(el => el.id === 'services-tab-button' && visible(el));
    if (categoryTab && serviceTab) {
      const titles = () => new Set(nodes.filter(el => el.matches('.uc-expandable-card') && visible(el))
        .map(el => (el.querySelector('.uc-card-title,.list-item-header-title')?.innerText || '').trim()).filter(Boolean)).size;
      const categoryView = categoryTab.classList.contains('active');
      const serviceView = serviceTab.classList.contains('active');
      const cookieCount = categoryView ? titles() : 0;
      const serviceCount = serviceView ? titles() : 0;
      const target = categoryView ? serviceTab : serviceView ? categoryTab : null;
      target?.scrollIntoView({ block: 'center', inline: 'nearest' });
      const rect = target?.getBoundingClientRect();
      return { serviceCount, cookieCount, serviceKind: 'Services', cookieKind: 'Cookie-Kategorien', panelFound: true,
        target: rect ? { text: (target.innerText || '').trim().slice(0, 80), rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } } : null };
    }
    const listedNames = selector => new Set(nodes.filter(el => el.matches(selector) && visible(el))
      .map(el => (el.querySelector('.uc-card-title,.list-item-header-title')?.innerText || '').trim())
      .filter(Boolean)).size;
    const serviceCount = listedNames('[id^="iab-vendor-"].uc-expandable-card,[id^="non-iab-vendor-"].uc-expandable-card');
    const cookieCount = listedNames('[id^="purpose-"].uc-expandable-card,[id^="special-purpose-"].uc-expandable-card');
    const target = !serviceCount ? nodes.find(el => el.id === 'vendors-tab-button' && visible(el) && el.getAttribute('aria-selected') !== 'true') :
      !cookieCount ? nodes.find(el => el.id === 'purposes-tab-button' && visible(el) && el.getAttribute('aria-selected') !== 'true') : null;
    target?.scrollIntoView({ block: 'center', inline: 'nearest' });
    const rect = target?.getBoundingClientRect();
    return { serviceCount, cookieCount, serviceKind: 'Anbieter/Services', cookieKind: 'Cookie-Zwecke', panelFound: true,
      target: rect ? { text: (target.innerText || '').trim().slice(0, 80), rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } } : null };
  }
  const cookiebot = nodes.find(el => el.id === 'CybotCookiebotDialog' && visible(el));
  if (cookiebot) {
    const categories = all(cookiebot).filter(el => el.matches('.CybotCookiebotDialogDetailBodyContentCookieContainerButton') && visible(el));
    const providers = all(cookiebot).filter(el => el.matches('.CybotCookiebotDialogDetailBodyContentCookieProvider') && visible(el));
    const cookieNames = all(cookiebot).filter(el => el.matches('.CybotCookiebotDialogDetailBodyContentCookieInfoTitle') && visible(el));
    const target = categories.find(el => el.getAttribute('aria-expanded') !== 'true' && /[1-9]/.test(el.innerText || ''));
    target?.scrollIntoView({ block: 'center', inline: 'nearest' });
    const rect = target?.getBoundingClientRect();
    return { serviceCount: new Set(providers.map(el => (el.innerText || '').replace(/\\d+\\s*$/, '').trim()).filter(Boolean)).size,
      cookieCount: cookieNames.length || categories.length,
      serviceKind: 'Services', cookieKind: cookieNames.length ? 'Cookie-Namen' : 'Cookie-Kategorien',
      panelFound: categories.length > 0,
      target: rect ? { text: (target.innerText || '').trim().slice(0, 80), rect: { x:rect.x, y:rect.y, width:rect.width, height:rect.height } } : null };
  }
  const cookieYes = nodes.find(el => el.matches('.cky-modal-open') && visible(el));
  if (cookieYes) {
    const categories = all(cookieYes).filter(el => el.matches('.cky-accordion-btn') && visible(el));
    const cookies = all(cookieYes).filter(el => el.matches('.cky-cookie-des-table') && visible(el))
      .map(el => [...el.querySelectorAll('li')].find(li => /^cookie$/i.test((li.firstElementChild?.innerText || '').trim()))?.lastElementChild?.innerText?.trim())
      .filter(Boolean);
    const target = categories.find(el => el.getAttribute('aria-expanded') !== 'true');
    target?.scrollIntoView({ block: 'center', inline: 'nearest' });
    const r = target?.getBoundingClientRect();
    return { serviceCount: categories.length, cookieCount: new Set(cookies).size,
      serviceKind: 'Kategorien/Zwecke', cookieKind: 'Cookie-Namen', panelFound: true,
      target: r ? { text: (target.innerText || '').trim().slice(0, 80), rect: { x:r.x, y:r.y, width:r.width, height:r.height } } : null };
  }
  const borlabs = nodes.find(el => el.matches('.brlbs-cmpnt-dialog-details') && visible(el));
  if (borlabs) {
    const items = all(borlabs), servicesTab = items.find(el => el.matches('.brlbs-cmpnt-tab') && (el.innerText || '').trim() === 'Services');
    const onServicesTab = servicesTab && /brlbs-cmpnt-tab-active/.test(String(servicesTab.className));
    const services = onServicesTab ? items.filter(el => el.matches('article[data-borlabs-service-id]') && visible(el)) : [];
    const cookieNames = items.filter(el => el.matches('dt') && visible(el) && /^name:?$/i.test((el.innerText || '').trim()))
      .map(el => (el.nextElementSibling?.innerText || '').trim()).filter(Boolean);
    const info = services.find(el => el.querySelector('.brlbs-cmpnt-accordion-toggle') && /informationen anzeigen/i.test(el.querySelector('.brlbs-cmpnt-accordion-toggle').innerText || ''))?.querySelector('.brlbs-cmpnt-accordion-toggle');
    const target = !onServicesTab ? servicesTab : !cookieNames.length ? info : null;
    target?.scrollIntoView({ block: 'center', inline: 'nearest' });
    const r = target?.getBoundingClientRect();
    return { serviceCount: services.length, cookieCount: new Set(cookieNames).size,
      serviceKind: 'Services', cookieKind: 'Cookie-Namen', panelFound: true,
      target: r ? { text: (target.innerText || '').trim().slice(0, 80), rect: { x:r.x, y:r.y, width:r.width, height:r.height } } : null };
  }
  const roots = nodes.filter(el => !el.matches('html,body') && el.matches('dialog[open],[role="dialog"],[id*="cookie" i],[class*="cookie" i],[id*="consent" i],[class*="consent" i],#ccm-control-panel,#ccm-details'))
    .filter(el => visible(el) && (/cookie|consent|datenschutz|privacy|einwilligung/i.test((el.innerText || '').slice(0, 2000)) || el.matches('#ccm-control-panel,#ccm-details')))
    .sort((a,b) => {
      const score = el => (el.matches('dialog[open],[role="dialog"]') ? 20 : 0) + Math.min(30, el.querySelectorAll('input[type="checkbox"],[role="switch"]').length) + el.querySelectorAll('dt,tbody tr,[role="listitem"]').length;
      return score(b) - score(a);
    });
  const root = roots[0];
  if (!root) return { serviceCount: 0, cookieCount: 0, target: null, panelFound: false };
  const items = all(root), shown = items.filter(visible);
  const terms = shown.filter(el => el.matches('dt') && (el.innerText || '').trim().length > 1);
  const rows = shown.filter(el => el.matches('tbody tr,[role="row"]'));
  const cookieRows = rows.filter(el => /cookie|domain|anbieter|provider|expiry|ablauf|typ|type/i.test(el.closest('table,[role="table"]')?.innerText?.slice(0, 400) || '') && (el.innerText || '').trim().length > 2);
  const selectedView = label => shown.some(el => el.matches('button') && (el.innerText || '').trim() === label && (/selected/i.test(String(el.className)) || el.getAttribute('aria-pressed') === 'true'));
  const purposeView = selectedView('Nach Zweck anzeigen'), partnerView = selectedView('Nach Partner anzeigen');
  const labelFor = el => (el.closest('label')?.previousElementSibling?.innerText || (el.labels ? [...el.labels].map(x => x.innerText || '').join(' ') : '') || '').trim().replace(/\\s+/g, ' ');
  const purposeNames = purposeView ? items.filter(el => el.matches('input[type="checkbox"]') && !el.disabled && visible(el.closest('label') || el)).map(labelFor).filter(Boolean) : [];
  const ccmPurposes = shown.filter(el => el.matches('#ccm-details a[href^="#ccm-purpose-details-"]') && (el.innerText || '').trim().length > 1);
  const cookieCount = terms.length || cookieRows.length || (purposeNames.length >= 2 ? new Set(purposeNames).size : 0) || (ccmPurposes.length >= 2 ? ccmPurposes.length : 0);
  const cookieKind = terms.length || cookieRows.length ? 'Cookie-Namen' : purposeNames.length >= 2 || ccmPurposes.length >= 2 ? 'Cookie-Zwecke' : '';
  const providerLinks = shown.filter(el => el.matches('dd a,tbody a,[role="row"] a,#ccm-details a[href^="#ccm-cookie-details-"]') && (el.innerText || '').trim().length > 1);
  const providerCells = shown.filter(el => el.matches('td,[role="cell"]') && /anbieter|provider|dienst|service/i.test(el.previousElementSibling?.innerText || ''));
  const partnerNames = partnerView ? items.filter(el => el.matches('input[type="checkbox"]') && visible(el.closest('label') || el)).map(labelFor).filter(Boolean) : [];
  const serviceCount = Math.max(new Set([...providerLinks, ...providerCells].map(el => (el.innerText || '').trim()).filter(Boolean)).size, new Set(partnerNames).size);
  const serviceKind = partnerNames.length ? 'Partner' : serviceCount ? 'Anbieter/Services' : '';
  const target = shown.filter(el => el.matches('button,[role="tab"],summary,[role="button"]'))
    .filter(el => /^(cookies|cookie[- ]?liste|verwendete cookies(?: anzeigen)?|cookie details|cookie details anzeigen|nach partner anzeigen|details zu .+)$/i.test((el.getAttribute('aria-label') || el.title || el.innerText || '').trim()))
    .find(el => el.getAttribute('aria-selected') !== 'true' && el.getAttribute('aria-expanded') !== 'true' && !/selected/i.test(String(el.className)));
  target?.scrollIntoView({ block: 'center', inline: 'nearest' });
  const r = target?.getBoundingClientRect();
  return { serviceCount, cookieCount, serviceKind, cookieKind, panelFound: true,
    target: r ? { text: (target.innerText || target.getAttribute('aria-label') || '').trim().slice(0, 80), rect: { x:r.x, y:r.y, width:r.width, height:r.height } } : null };
})()`;

const WITHDRAW_SCRIPT = `(() => {
  const pattern = /cookie.{0,25}(einstellung|settings|preferences|auswahl)|manage\\s+(?:your\\s+|my\\s+)?cookies?|consent.{0,25}(settings|widerruf)|privacy.{0,20}(settings|preferences)|einwilligung.{0,25}(widerrufen|ändern|einstellung)|datenschutz.{0,15}einstellung/i;
  function all(root, depth = 0) {
    const controls = [...root.querySelectorAll('a,button,[role="button"],.ot-sdk-show-settings')];
    if (depth < 2) for (const el of root.querySelectorAll('*')) if (el.shadowRoot) controls.push(...all(el.shadowRoot, depth + 1));
    return controls;
  }
  function deepHit(x, y) {
    let hit = document.elementFromPoint(x, y);
    while (hit?.shadowRoot?.elementFromPoint(x, y)) hit = hit.shadowRoot.elementFromPoint(x, y);
    return hit;
  }
  const visible = el => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return r.width > 8 && r.height > 8 && s.display !== 'none' && s.visibility !== 'hidden' && !el.closest('[inert],[aria-hidden="true"]'); };
  const candidates = all(document).map(el => ({ el, text: (el.getAttribute('aria-label') || el.textContent || el.title || '').trim().replace(/\\s+/g, ' ').slice(0, 140) })).filter(x => pattern.test(x.text) || x.el.matches('a[href*="CCM.openWidget" i],.ot-sdk-show-settings') ||
    /^cookies?$/i.test(x.text) && !!x.el.closest('footer,[role="contentinfo"],#footer,.footer')).filter(x => visible(x.el))
    .sort((a, b) => Number(!!b.el.closest('footer,[role="contentinfo"],#footer,.footer')) - Number(!!a.el.closest('footer,[role="contentinfo"],#footer,.footer'))).slice(0, 30);
  if (!candidates.length) return null;
  let fallback = null;
  for (const target of candidates) {
    target.el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    const r = target.el.getBoundingClientRect();
    const hit = deepHit(r.x + r.width/2, r.y + r.height/2);
    const clickable = target.el === hit || target.el.contains(hit);
    let obstructionClose = null;
    if (!clickable && hit) for (let cover = hit; cover && cover !== document.body; cover = cover.parentElement) {
      const style = getComputedStyle(cover);
      if (!['fixed', 'sticky'].includes(style.position) && !/sticky|overlay|modal/i.test(String(cover.className))) continue;
      const close = [...cover.querySelectorAll('button,[role="button"]')].find(el => visible(el) &&
        /close|schlie[ßs]en|dismiss|^(?:×|✕|x)$/i.test(((el.getAttribute('aria-label') || el.title || el.innerText || '') + ' ' + el.id).trim()));
      if (!close) continue;
      const closeRect = close.getBoundingClientRect();
      obstructionClose = { x: closeRect.x, y: closeRect.y, width: closeRect.width, height: closeRect.height };
      break;
    }
    const found = { text: target.text, clickable, rect: { x:r.x, y:r.y, width:r.width, height:r.height }, obstructionClose };
    if (found.clickable) return found;
    fallback ||= found;
  }
  return fallback;
})()`;

const CONSENT_STATE_SCRIPT = `(() => {
  const consentKey = /consent|cookie|privacy|cmp|(^|[_-])uc([_-]|$)|tcf|choice|optanon|didomi|borlabs|ccm/i;
  const hash = value => {
    let result = 2166136261;
    for (let index = 0; index < value.length; index++) result = Math.imul(result ^ value.charCodeAt(index), 16777619);
    return (result >>> 0).toString(16);
  };
  const entries = [];
  for (const label of ['local', 'session']) {
    try {
      const storage = label === 'local' ? window.localStorage : window.sessionStorage;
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
  let required = null;
  try { if (typeof window.UC_UI?.isConsentRequired === 'function') required = window.UC_UI.isConsentRequired(); } catch {}
  return { fingerprint: entries.sort().join('|'), required };
})()`;

function check(id, label, status, evidence) { return { id, label, status, evidence }; }
function hostMatches(host, domain) { return host === domain || host.endsWith(`.${domain}`); }
function providerFor(value) {
  try { const host = new URL(value).hostname; return PROVIDERS.find(p => p.domains.some(d => hostMatches(host, d))); }
  catch { return null; }
}
function firedRequest(value) {
  try {
    const parsed = new URL(value), host = parsed.hostname, resource = parsed.pathname;
    if (hostMatches(host, 'google-analytics.com') && /\/((g|j)\/)?collect\b/i.test(resource)) return 'Google Analytics';
    if (hostMatches(host, 'facebook.com') && /\/tr\/?$/i.test(resource)) return 'Meta/Facebook';
    if ((hostMatches(host, 'doubleclick.net') || hostMatches(host, 'googleadservices.com')) &&
      /\/(?:activityi|conversion|pagead\/(?:conversion|viewthroughconversion|1p-conversion|1p-user-list))(?:\/|$)/i.test(resource)) return 'Google Ads';
    if (hostMatches(host, 'clarity.ms') && /\/collect/i.test(resource)) return 'Microsoft Clarity';
    if (hostMatches(host, 'hotjar.com') && /\/(api|track|events)/i.test(resource)) return 'Hotjar';
    if (hostMatches(host, 'tiktok.com') && /\/api\/v\d+\/pixel(?:\/|$)/i.test(resource)) return 'TikTok';
    if (hostMatches(host, 'snapchat.com') && /\/(p|pixel)/i.test(resource)) return 'Snapchat';
    return null;
  } catch { return null; }
}

function advertisingEndpoints(requests) {
  const seen = new Set();
  return requests.map(request => {
    try {
      const parsed = new URL(request), host = parsed.hostname, resource = parsed.pathname;
      let provider = null;
      if (['securepubads.g.doubleclick.net', 'pubads.g.doubleclick.net'].includes(host) && /^\/gampad\/(?:live\/)?ads(?:\/|$)/i.test(resource)) provider = 'Google Ad Manager';
      else if (host === 'googleads.g.doubleclick.net' && /^\/pagead\/ads(?:\/|$)/i.test(resource)) provider = 'Google Ads';
      if (!provider) return null;
      const endpoint = `${parsed.origin}${resource}`;
      if (seen.has(endpoint)) return null;
      seen.add(endpoint);
      return { provider, endpoint };
    } catch { return null; }
  }).filter(Boolean);
}

function trackingEndpoints(requests) {
  const seen = new Set();
  return requests.map(request => {
    const provider = firedRequest(request);
    if (!provider) return null;
    try {
      const parsed = new URL(request);
      const endpoint = `${parsed.origin}${parsed.pathname}`;
      const key = `${provider}|${endpoint}`;
      if (seen.has(key)) return null;
      seen.add(key);
      return { provider, endpoint };
    } catch { return null; }
  }).filter(Boolean);
}

function trackingScriptLoads(requests) {
  const seen = new Set();
  return requests.map(request => {
    try {
      const parsed = new URL(request), host = parsed.hostname, resource = parsed.pathname;
      let provider = null;
      if (hostMatches(host, 'bat.bing.com') && /\/bat\.js$/i.test(resource)) provider = 'Microsoft Advertising UET';
      else if ((hostMatches(host, 'static.klaviyo.com') && /\/onsite\/js\//i.test(resource)) || (hostMatches(host, 'a.klaviyo.com') && /\/media\/js\/onsite\//i.test(resource))) provider = 'Klaviyo';
      else if (hostMatches(host, 'cdn.ablyft.com') && /\/s\/[^/]+\.js$/i.test(resource)) provider = 'ABlyft';
      else if (/\/tracifyv2\.js$/i.test(resource)) provider = 'Tracify';
      else if (hostMatches(host, 'collector.api.adtribute.io') && /\/client\.js$/i.test(resource)) provider = 'Adtribute';
      if (!provider) return null;
      const endpoint = `${parsed.origin}${parsed.pathname}`, key = `${provider}|${endpoint}`;
      if (seen.has(key)) return null;
      seen.add(key);
      return { provider, endpoint };
    } catch { return null; }
  }).filter(Boolean);
}

function thirdPartyHosts(requests, pageUrl) {
  let pageHost;
  try { pageHost = new URL(pageUrl).hostname.toLowerCase(); } catch { return []; }
  const suffixes = new Set(['co.uk', 'org.uk', 'com.au', 'co.at', 'com.ch']);
  const base = host => {
    const parts = host.split('.');
    const length = suffixes.has(parts.slice(-2).join('.')) ? 3 : 2;
    return parts.slice(-length).join('.');
  };
  const pageBase = base(pageHost);
  const found = new Set();
  for (const request of requests) {
    try {
      const parsed = new URL(request);
      if (!['http:', 'https:'].includes(parsed.protocol)) continue;
      const host = parsed.hostname.toLowerCase();
      if (host !== pageHost && base(host) !== pageBase) found.add(host);
    } catch {}
  }
  return [...found];
}

function externalService(host) {
  if (hostMatches(host, 'cookiebot.com')) return { name: 'Cookiebot (Usercentrics)', type: 'Consent-Verwaltung', uncertain: false };
  if (hostMatches(host, 'usercentrics.eu') || hostMatches(host, 'usercentrics.com')) return { name: 'Usercentrics', type: 'Consent-Verwaltung', uncertain: false };
  const cmp = [
    [/onetrust|cookielaw|cookiepro/i, 'OneTrust'], [/didomi/i, 'Didomi'], [/borlabs/i, 'Borlabs Cookie'],
    [/iubenda/i, 'iubenda'], [/trustarc/i, 'TrustArc'], [/quantcast/i, 'Quantcast Choice'],
    [/consentmanager/i, 'consentmanager'], [/sourcepoint/i, 'Sourcepoint'], [/cookieyes/i, 'CookieYes'],
    [/osano/i, 'Osano'], [/cookiefirst/i, 'CookieFirst']
  ].find(([pattern]) => pattern.test(host));
  if (cmp) return { name: cmp[1], type: 'Consent-Verwaltung', uncertain: false };
  if (hostMatches(host, 'googletagmanager.com')) return { name: 'Google Tag Manager', type: 'Tag-Manager geladen; kein Tracking-Event belegt', uncertain: false };
  if (hostMatches(host, 'calendly.com')) return { name: 'Calendly', type: 'Terminbuchungsdienst vor Einwilligung geladen', violation: true, uncertain: false };
  if (hostMatches(host, 'maps.googleapis.com') || hostMatches(host, 'maps.gstatic.com') || hostMatches(host, 'maps.google.com')) return { name: 'Google Maps', type: 'Kartendienst vor Einwilligung geladen', violation: true, uncertain: false };
  if (host === 'securepubads.g.doubleclick.net') return { name: 'Google Publisher Tag (Ad Manager)', type: 'Werbetechnik geladen; noch kein Werbeaufruf belegt', uncertain: false };
  if (hostMatches(host, 'youtube-nocookie.com') || hostMatches(host, 'youtube.com')) return { name: 'YouTube', type: 'Videoverbindung', uncertain: false };
  if (hostMatches(host, 'static.cloudflareinsights.com')) return { name: 'Cloudflare Web Analytics', type: 'Analysedienst kontaktiert', violation: true, uncertain: false };
  if (hostMatches(host, 'mouseflow.com')) return { name: 'Mouseflow', type: 'Analysedienst kontaktiert', violation: true, uncertain: false };
  if (hostMatches(host, 'permaleads.ch')) return { name: 'Permaleads', type: 'Lead-Analyse kontaktiert', violation: true, uncertain: false };
  if (hostMatches(host, 'coveodemo.com')) return { name: 'Coveo', type: 'Analyse-/Suchdienst kontaktiert', violation: true, uncertain: false };
  if (hostMatches(host, 'cnstrc.com')) return { name: 'Constructor', type: 'Produktsuche geladen', uncertain: false };
  if (hostMatches(host, 'algoliaradar.com')) return { name: 'Algolia Radar', type: 'Suchdienst geladen', uncertain: false };
  if (hostMatches(host, 'blob.core.windows.net')) return { name: 'Microsoft Azure', type: 'Medien-/Dateispeicher', uncertain: false };
  if (hostMatches(host, 'schrackcdn.com') || hostMatches(host, 'schrack.com')) return { name: 'Schrack-Medienserver', type: 'Medien geladen', uncertain: false };
  if (hostMatches(host, 'bzrcdn.openai.com')) return { name: 'OpenAI-CDN', type: 'externer Dienst geladen', uncertain: false };
  if (hostMatches(host, 'mobile.events.data.microsoft.com')) return { name: 'Microsoft-Telemetrie', type: 'Plattformverbindung', uncertain: false };
  const known = PROVIDERS.find(provider => provider.domains.some(domain => hostMatches(host, domain)));
  if (known) return { name: known.name, type: 'Analyse-/Werbedienst kontaktiert', violation: true, uncertain: false };
  return { name: `Unbekannter Dienst (${host})`, type: 'externe Verbindung', uncertain: true };
}

function summarizeRequests(requests, pageUrl, afterReject = false) {
  const tracking = trackingEndpoints(requests);
  const scripts = trackingScriptLoads(requests);
  const ads = advertisingEndpoints(requests);
  const hosts = thirdPartyHosts(requests, pageUrl);
  const services = new Map();
  const severity = { info: 0, unknown: 1, fail: 2 };
  const add = (name, type, status) => {
    const previous = services.get(name);
    if (!previous || severity[status] > severity[previous.status]) services.set(name, { type, status });
  };
  for (const item of tracking) add(item.provider, 'Tracking-Anfrage', 'fail');
  for (const item of scripts) add(item.provider, 'Skript geladen; Event nicht belegt', 'fail');
  for (const item of ads) add(item.provider, afterReject ? 'Werbeanfrage nach Ablehnung' : 'Werbeanfrage; Consent-Signal prüfen', afterReject ? 'fail' : 'unknown');
  const measuredHosts = new Set([...tracking, ...scripts, ...ads].map(item => new URL(item.endpoint).hostname));
  for (const host of hosts) {
    if (measuredHosts.has(host)) continue;
    const service = externalService(host);
    add(service.name, service.type, service.violation ? 'fail' : service.uncertain ? 'unknown' : 'info');
  }
  return { services, tracking, scripts, ads, hosts,
    failed: [...services.values()].some(item => item.status === 'fail'),
    unknown: [...services.values()].some(item => item.status === 'unknown') };
}

function rgbColor(value) {
  const match = String(value || '').match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i);
  if (!match) return null;
  return { channels: match.slice(1, 4).map(Number), alpha: match[4] === undefined ? 1 : Number(match[4]) };
}

function relativeLuminance(channels) {
  const [red, green, blue] = channels.map(value => {
    const channel = value / 255;
    return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
  });
  return .2126 * red + .7152 * green + .0722 * blue;
}

function textContrast(button) {
  const text = rgbColor(button.color);
  const ownBackground = rgbColor(button.background);
  const background = ownBackground?.alpha >= .99 ? ownBackground : rgbColor(button.surface);
  if (!text || text.alpha < .99 || !background || background.alpha < .99) return null;
  const light = Math.max(relativeLuminance(text.channels), relativeLuminance(background.channels));
  const dark = Math.min(relativeLuminance(text.channels), relativeLuminance(background.channels));
  return (light + .05) / (dark + .05);
}

function colorDistance(first, second) {
  if (!first || !second) return null;
  return Math.hypot(...first.channels.map((channel, index) => channel - second.channels[index]));
}

function fillProminence(button) {
  const fill = rgbColor(button.background), surface = rgbColor(button.surface);
  if (!fill || !surface || surface.alpha < .99) return null;
  return fill.alpha < .5 ? 0 : colorDistance(fill, surface);
}

function visibleOutline(button) {
  const border = rgbColor(button.borderColor), surface = rgbColor(button.surface);
  return Number(button.borderWidth) >= 1 && colorDistance(border, surface) > 55 ||
    !!button.boxShadow && button.boxShadow !== 'none';
}

function buttonParity(accept, reject) {
  const width = reject.rect.width / Math.max(1, accept.rect.width);
  const height = reject.rect.height / Math.max(1, accept.rect.height);
  const area = reject.rect.width * reject.rect.height / Math.max(1, accept.rect.width * accept.rect.height);
  const font = reject.fontSize / Math.max(1, accept.fontSize);
  const opacity = reject.opacity / Math.max(.01, accept.opacity);
  if (![width, height, area, font, opacity].every(Number.isFinite) || width <= 0 || height <= 0 || area <= 0 || font <= 0 || opacity <= 0) {
    return { status: 'unknown', evidence: 'Größe, Schrift oder Sichtbarkeit der beiden Buttons konnte nicht zuverlässig gemessen werden.' };
  }
  const acceptTone = rgbColor(accept.background), rejectTone = rgbColor(reject.background);
  const acceptLightness = acceptTone && relativeLuminance(acceptTone.channels);
  const rejectLightness = rejectTone && relativeLuminance(rejectTone.channels);
  const strongFillDifference = acceptTone && rejectTone && (
    (acceptTone.alpha > .9 && acceptLightness < .7 &&
      (rejectTone.alpha < .2 || (rejectTone.alpha > .9 && rejectLightness > .9))) ||
    (acceptTone.alpha > .9 && rejectTone.alpha > .9 && Math.abs(acceptLightness - rejectLightness) > .45)
  );
  const acceptContrast = textContrast(accept), rejectContrast = textContrast(reject);
  const poorReadability = rejectContrast !== null && rejectContrast < 3 &&
    (acceptContrast === null || acceptContrast >= 3);
  const acceptProminence = fillProminence(accept), rejectProminence = fillProminence(reject);
  const blendedReject = acceptProminence !== null && rejectProminence !== null &&
    acceptProminence >= 75 && rejectProminence <= 25 && !visibleOutline(reject);
  const clearDisadvantage = area < .55 || (area < .7 && strongFillDifference) || font < .8 || opacity < .65 || poorReadability || blendedReject;
  const moderateDisadvantage = area < .85 || font < .95 || opacity < .9 || strongFillDifference ||
    (rejectContrast !== null && acceptContrast !== null && rejectContrast < acceptContrast * .65);
  const status = clearDisadvantage ? 'fail' : moderateDisadvantage ? 'notice' : 'pass';
  const styling = poorReadability ? 'Der Ablehnen-Text hat zu wenig Kontrast und ist deutlich schlechter lesbar.' :
    blendedReject ? 'Akzeptieren hebt sich als gefüllter Button deutlich vom Banner ab; Ablehnen verschmilzt ohne sichtbare Umrandung mit dem Hintergrund.' :
    clearDisadvantage ? 'Ablehnen ist deutlich kleiner oder weniger sichtbar.' :
    strongFillDifference ? 'Akzeptieren ist optisch stärker hervorgehoben; Gestaltungshinweis zur Sichtbarkeit von Ablehnen.' :
    status === 'notice' ? 'Leichter Unterschied in Größe, Schrift oder Sichtbarkeit; Gestaltungshinweis.' :
    accept.background === reject.background ? 'Beide Optionen sind gleich gefüllt und ausreichend gut sichtbar.' :
      'Beide Optionen sind ausreichend gut sichtbar; gleiche Farben sind nicht erforderlich.';
  return { status, evidence: `Ablehnen gegenüber Akzeptieren: ${Math.round(width * 100)} % Breite, ${Math.round(height * 100)} % Höhe, ${Math.round(area * 100)} % Fläche, ${Math.round(font * 100)} % Schriftgröße. ${styling}` };
}

function challengeReason(snapshot, documentStatus) {
  if (snapshot.banner) return '';
  const title = snapshot.pageTitle || '';
  const body = snapshot.pageText || '';
  if (/human verification|just a moment|attention required|access denied|security check|bot detection|captcha|mensch.*(prüf|verifiz)|sicherheitsüberprüfung/i.test(title)) return `Der Prüf-Browser erhielt einen Zugriffsschutz statt der Zielseite: ${title}.`;
  if (/lassen sie uns prüfen, ob sie ein mensch sind|wir prüfen, ob ihre verbindung.{0,60}sicher ist|verify you are human|checking your browser|captcha|ungewöhnliche aktivität/i.test(body)) return 'Der Prüf-Browser erhielt einen Zugriffsschutz/CAPTCHA statt der Zielseite.';
  if (documentStatus === 403 || documentStatus === 429 || documentStatus === 503) return `Zielseite antwortet mit HTTP ${documentStatus}; Bannerprüfung nicht möglich.`;
  if (snapshot.contentReady === false && body.trim().length < 30) return 'Zielseite blieb im Prüf-Browser leer; Banner und Buttons konnten nicht beurteilt werden.';
  return '';
}

async function inspect(cdp) {
  const value = await cdp.send('Runtime.evaluate', { expression: INSPECT_SCRIPT, returnByValue: true, awaitPromise: true }, 25000);
  if (value.exceptionDetails || !value.result?.value) throw new Error('Seiteninhalt konnte nicht gelesen werden.');
  return value.result.value;
}
async function evaluate(cdp, expression) {
  const value = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  return value.result?.value;
}
async function inspectAfterPageInteraction(cdp, signal) {
  let snapshot;
  let scrollInteractionFailed = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    snapshot = await inspect(cdp);
    if (snapshot.banner) return snapshot;
    await delay(800, undefined, { signal });
  }
  // Some client-rendered pages show an empty viewport well after navigation finishes.
  for (let attempt = 0; attempt < 12 && snapshot.contentReady === false && !snapshot.banner; attempt++) {
    await delay(1500, undefined, { signal });
    snapshot = await inspect(cdp);
    if (snapshot.banner) return snapshot;
  }
  const scrollable = await evaluate(cdp, 'document.documentElement.scrollHeight > innerHeight + 150');
  if (scrollable) {
    for (let step = 0; step < 3; step++) {
      try { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 900, y: 600, deltaX: 0, deltaY: 550 }, 6000); }
      catch (error) {
        if (/Input\.dispatchMouseEvent: Zeitüberschreitung/.test(error.message)) {
          scrollInteractionFailed = true;
          snapshot = await inspect(cdp);
          if (snapshot.banner) return snapshot;
          await evaluate(cdp, 'window.scrollBy(0, Math.round(innerHeight * 0.7))');
          await delay(950, undefined, { signal });
          snapshot = await inspect(cdp);
          if (snapshot.banner) return { ...snapshot, triggeredByScroll: true };
          break;
        }
        throw error;
      }
      await delay(950, undefined, { signal });
      snapshot = await inspect(cdp);
      if (snapshot.banner) {
        await delay(350, undefined, { signal });
        return { ...await inspect(cdp), triggeredByScroll: true };
      }
    }
  }
  if (snapshot.cmpHint || snapshot.frameHint) for (let attempt = 0; attempt < 4 && !snapshot.banner; attempt++) {
    await delay(1100, undefined, { signal });
    snapshot = await inspect(cdp);
  }
  return scrollInteractionFailed ? { ...snapshot, scrollInteractionFailed: true } : snapshot;
}
async function reopenConsent(cdp, signal, bannerSnapshot) {
  let control = await evaluate(cdp, WITHDRAW_SCRIPT);
  if (!control) {
    await evaluate(cdp, 'window.scrollTo(0, 0)');
    try { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 900, y: 600, deltaX: 0, deltaY: 4000 }, 4000); }
    catch { await evaluate(cdp, 'window.scrollTo(0, document.documentElement.scrollHeight)'); }
    await delay(750, undefined, { signal });
    control = await evaluate(cdp, WITHDRAW_SCRIPT);
  }
  if (!control) return { worked: false, evidence: 'Kein Widerrufslink oder Sticky-Button gefunden.' };
  if (!control.clickable && control.obstructionClose && await clickRect(cdp, control.obstructionClose)) {
    await delay(300, undefined, { signal });
    control = await evaluate(cdp, WITHDRAW_SCRIPT) || control;
  }
  if (!control.clickable) return { worked: null, evidence: `„${control.text}“ ist im Test-Browser nicht frei anklickbar.` };
  const clicked = await clickRect(cdp, control.rect);
  if (clicked !== true) return { worked: null, evidence: `„${control.text}“ konnte im Test-Browser nicht geöffnet werden.` };
  let worked = false;
  for (let attempt = 0; attempt < 5 && !worked; attempt++) {
    await delay(attempt ? 450 : 750, undefined, { signal });
    const quick = await quickBannerVisible(cdp, bannerSnapshot);
    if (quick === true) { worked = true; break; }
    if (attempt === 4) {
      const reopened = await inspect(cdp);
      const openedSettings = reopened.banner ? null : await evaluate(cdp, SETTINGS_SCRIPT);
      worked = reopened.banner || (openedSettings?.controls?.length || 0) > 0;
    }
  }
  if (!worked && await clickVisibleControl(cdp, control)) {
    await delay(650, undefined, { signal });
    const quick = await quickBannerVisible(cdp, bannerSnapshot);
    if (quick === true) worked = true;
    else {
      const reopened = await inspect(cdp);
      const openedSettings = reopened.banner ? null : await evaluate(cdp, SETTINGS_SCRIPT);
      worked = reopened.banner || (openedSettings?.controls?.length || 0) > 0;
    }
  }
  return { worked, evidence: `Nach Zustimmung: „${control.text}“ ${worked ? 'öffnet die Consent-Einstellungen erneut.' : 'öffnet keine erkennbaren Consent-Einstellungen.'}` };
}
async function probeWithdrawal(cdp, signal, bannerSnapshot) {
  try { return await reopenConsent(cdp, signal, bannerSnapshot); }
  catch (error) {
    if (signal?.aborted) throw error;
    return { worked: null, evidence: /Zeitüberschreitung/.test(error.message) ?
      'Widerruf konnte wegen einer Zeitüberschreitung im Test-Browser nicht verifiziert werden.' :
      `Widerruf konnte im Test-Browser nicht verifiziert werden: ${error.message}.` };
  }
}
async function clickRect(cdp, rect) {
  if (!rect) return false;
  const x = Math.round(rect.x + rect.width / 2), y = Math.round(rect.y + rect.height / 2);
  if (x < 0 || y < 0 || x > 1440 || y > 900) return false;
  try {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' }, 6000);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }, 6000);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }, 6000);
    return true;
  } catch (error) {
    if (/Input\.dispatchMouseEvent: Zeitüberschreitung/.test(error.message)) return null;
    throw error;
  }
}
async function clickVisibleControl(cdp, button) {
  if (!button?.rect) return false;
  const x = Math.round(button.rect.x + button.rect.width / 2), y = Math.round(button.rect.y + button.rect.height / 2);
  const expected = JSON.stringify(String(button.text || '').trim().replace(/\s+/g, ' ').toLowerCase());
  const result = await cdp.send('Runtime.evaluate', { expression: `(() => {
    let hit = document.elementFromPoint(${x}, ${y});
    while (hit?.shadowRoot?.elementFromPoint(${x}, ${y})) hit = hit.shadowRoot.elementFromPoint(${x}, ${y});
    const control = hit?.closest('button,a,input,[role="button"]');
    const actual = (control?.innerText || control?.value || control?.getAttribute('aria-label') || '').trim().replace(/\\s+/g, ' ').toLowerCase();
    if (!control || actual !== ${expected}) return false;
    control.click(); return true;
  })()`, returnByValue: true });
  return result.result?.value === true;
}
async function navigate(cdp, url, signal, wait = 1600) {
  if (cdp.security) cdp.security.blockedNavigation = null;
  const result = await cdp.send('Page.navigate', { url });
  if (result.errorText) throw new Error(result.errorText);
  await delay(wait, undefined, { signal });
  if (cdp.security?.blockedNavigation) throw new Error(cdp.security.blockedNavigation);
}
async function resetConsent(cdp, url, signal) {
  await navigate(cdp, 'about:blank', signal, 150);
  try { await cdp.send('Network.clearBrowserCookies'); } catch {}
  try { await cdp.send('Storage.clearDataForOrigin', { origin: new URL(url).origin, storageTypes: 'all' }); } catch {}
  await navigate(cdp, url, signal, 2200);
  return inspectConsentLanding(cdp, signal);
}
async function quickBannerVisible(cdp, before) {
  const id = before?.element?.id;
  if (!id || (before.element.shadow && (!before.element.shadowHostId || !before.element.shadowHostDirect))) return null;
  return evaluate(cdp, `(() => {
    ${before.element.shadow ? `const host = document.getElementById(${JSON.stringify(before.element.shadowHostId)});
    if (!host?.shadowRoot) return null;` : ''}
    const el = ${before.element.shadow
      ? `host.shadowRoot.getElementById(${JSON.stringify(id)})`
      : `document.getElementById(${JSON.stringify(id)})`};
    if (!el) return false;
    const rect = el.getBoundingClientRect(), style = getComputedStyle(el);
    return rect.width > 12 && rect.height > 12 && style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) > .05;
  })()`);
}
async function openViaFooter(cdp, signal) {
  const control = await evaluate(cdp, WITHDRAW_SCRIPT);
  if (!control?.clickable || !control.rect || await clickRect(cdp, control.rect) !== true) return null;
  const checkOpened = async () => {
    for (let attempt = 0; attempt < 4; attempt++) {
      await delay(attempt ? 500 : 900, undefined, { signal });
      const opened = await inspect(cdp);
      if (opened.banner) return { ...opened, triggeredBySettings: control.text };
    }
    return null;
  };
  const opened = await checkOpened();
  if (opened) return opened;
  if (await clickVisibleControl(cdp, control)) return checkOpened();
  return null;
}
async function inspectConsentLanding(cdp, signal) {
  const first = await inspect(cdp);
  if (first.banner) return first;
  if (first.cmpHint) {
    try {
      const opened = await openViaFooter(cdp, signal);
      if (opened) {
        await delay(550, undefined, { signal });
        const settled = await inspect(cdp);
        return settled.banner ? { ...settled, triggeredBySettings: opened.triggeredBySettings } : opened;
      }
      const stalled = await evaluate(cdp, `(() => {
        const root = document.querySelector('#cmp-root');
        if (!root) return false;
        const panels = [...root.querySelectorAll('#cmp-banner,#cmp-settings')];
        return panels.length > 0 && panels.every(el => Number(getComputedStyle(el).opacity) < .05);
      })()`);
      if (stalled) return first;
      await evaluate(cdp, 'window.scrollTo(0, 0)');
    } catch (error) { if (signal?.aborted) throw error; }
  }
  try { return await inspectAfterPageInteraction(cdp, signal); }
  catch (error) {
    if (first.cmpHint && /Zeitüberschreitung/.test(error.message)) return { ...first, scrollInteractionFailed: true };
    throw error;
  }
}
async function inspectAfterDecision(cdp, signal, before) {
  let snapshot;
  for (let attempt = 0; attempt < 8; attempt++) {
    await delay(attempt ? 500 : 1100, undefined, { signal });
    const visible = await quickBannerVisible(cdp, before);
    snapshot = visible === null ? await inspect(cdp) : { banner: visible };
    if (!snapshot.banner) break;
  }
  return snapshot;
}
async function actionTest(cdp, url, key, signal, initialSnapshot = null) {
  const postRequests = [];
  let recording = false;
  if (key === 'reject') cdp.on('Network.requestWillBeSent', params => {
    if (recording && params.request?.url) postRequests.push(params.request.url);
  });
  let before = initialSnapshot;
  if (!before) {
    await navigate(cdp, url, signal, 2800);
    before = await inspectConsentLanding(cdp, signal);
  }
  if (!before.banner) {
    before = await resetConsent(cdp, url, signal);
  }
  const button = before[key];
  if (!button) return { worked: before.banner ? false : null, reason: before.banner ? `Schaltfläche „${key === 'accept' ? 'Akzeptieren' : 'Ablehnen'}“ fehlt.` : 'CMP-Banner in dieser Testsitzung nicht geladen.' };
  let consentBefore = null;
  try { consentBefore = await evaluate(cdp, CONSENT_STATE_SCRIPT); } catch {}
  recording = key === 'reject';
  const clicked = await clickRect(cdp, button.rect);
  if (clicked !== true) { recording = false; return { worked: null, reason: clicked === null ? 'Klickversuch überschritt das Zeitlimit; Funktion nicht verifiziert.' : 'Schaltfläche liegt außerhalb des sichtbaren Bereichs.' }; }
  let after = await inspectAfterDecision(cdp, signal, before);
  if (after.banner) {
    postRequests.length = 0;
    if (await clickVisibleControl(cdp, button)) after = await inspectAfterDecision(cdp, signal, before);
  }
  recording = false;
  const dismissed = !after.banner;
  if (!dismissed) return { worked: false, reason: 'Banner bleibt nach Klick sichtbar.' };
  let consentAfter = null;
  try { consentAfter = await evaluate(cdp, CONSENT_STATE_SCRIPT); } catch {}
  const recorded = !!consentBefore && !!consentAfter && (
    consentBefore.fingerprint !== consentAfter.fingerprint || consentBefore.required === true && consentAfter.required === false);
  return { worked: recorded ? true : null, dismissed: true,
    reason: recorded ? `„${button.text}“: Banner verschwindet und Consent-Entscheidung wird gespeichert.` :
      `„${button.text}“: Banner verschwindet, aber eine gespeicherte Consent-Entscheidung ist nicht nachweisbar.`,
    postRequests: postRequests.slice(), bannerSnapshot: before, decisionFingerprint: consentAfter?.fingerprint || null };
}
async function freshDecision(url, key, signal, { headless = false } = {}) {
  const session = await launch(signal, { headless });
  try {
    await session.cdp.send('Network.enable');
    await session.cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    const result = await actionTest(session.cdp, url, key, signal);
    if (key === 'accept' && result.dismissed) result.withdrawal = await probeWithdrawal(session.cdp, signal, result.bannerSnapshot);
    return result;
  } finally { await session.stop(); }
}
function decisionAfterRetry(first, retry) {
  if (retry.worked === true) return { ...retry, reason: `Im zweiten Versuch: ${retry.reason}` };
  if (first.worked === false && retry.worked === false) return { worked: false, reason: `Beide Versuche: ${first.reason} ${retry.reason}` };
  return { worked: null, reason: `Erster Versuch: ${first.reason} Zweiter Versuch: ${retry.reason}` };
}

function evaluateChecks({ snapshot, initialRequests, rejectedRequests = [], settings, settingsOpenedVia, settingsProbeError, disclosureProbe, legalViews, accept, reject, withdrawal, withdrawalLink, interaction }) {
  const initial = summarizeRequests(initialRequests, snapshot.finalUrl);
  const afterReject = summarizeRequests(rejectedRequests, snapshot.finalUrl, true);
  const cmpUnobserved = !snapshot.banner && (snapshot.cmpHint || snapshot.frameHint || snapshot.scrollInteractionFailed);
  const checks = [];
  const describe = (summary, heading) => {
    const groups = [
      ['fail', `${heading} auffällig`], ['unknown', `${heading} nicht eindeutig`],
      ['info', `${heading} technisch beobachtet, nicht als Auffälligkeit bewertet`]
    ];
    return groups.map(([status, label]) => {
      const items = [...summary.services].filter(([, item]) => item.status === status);
      return items.length ? `${label}:\n${items.map(([name, item]) => `• ${name} — ${item.type}`).join('\n')}` : '';
    }).filter(Boolean).join('\n');
  };
  const trackingEvidence = [describe(initial, 'Vor Zustimmung'), describe(afterReject, 'Nach Ablehnen')].filter(Boolean).join('\n') ||
    'Keine bekannten Tracking-Anfragen im Beobachtungsfenster erkannt.';
  const trackingStatus = cmpUnobserved ? 'unknown' : initial.failed || afterReject.failed ? 'fail' : initial.unknown || afterReject.unknown ? 'unknown' : 'pass';
  checks.push(check('trackers', 'Drittanbieter ohne Zustimmung', trackingStatus,
    cmpUnobserved ? `${snapshot.scrollInteractionFailed ? 'Scrollprüfung überschritt das Zeitlimit' : 'CMP im Test-Browser nicht sichtbar'}; ${trackingEvidence} Verhalten mit sichtbarem Banner manuell prüfen.` : trackingEvidence));
  checks.push(check('banner', 'Consent-Banner vorhanden', snapshot.banner ? 'pass' : cmpUnobserved ? 'unknown' : 'fail', snapshot.banner ? `Sichtbares Banner${snapshot.triggeredByScroll ? ' nach Scrollen' : ''}${snapshot.triggeredBySettings ? ` nach Klick auf „${snapshot.triggeredBySettings}“; automatische Erstansicht nicht nachgewiesen` : ''}: ${snapshot.element.tag.toLowerCase()}${snapshot.element.id ? `#${snapshot.element.id}` : ''}.` : snapshot.scrollInteractionFailed ? 'Scrollprüfung überschritt das Zeitlimit; ein später erscheinendes Banner konnte nicht beurteilt werden.' : snapshot.cmpRuntime ? `${snapshot.cmpRuntime.provider} ist geladen, aber ihre Oberfläche erschien in dieser automatisierten Sitzung auch nach Wartezeit und Scrollen nicht. Das belegt nicht, dass Besuchende keinen Banner sehen; im normalen Browser prüfen.` : cmpUnobserved ? 'CMP-Code erkannt, aber kein sichtbares Banner im Test-Browser; manuell prüfen.' : 'Kein sichtbares Consent-Banner erkannt.'));
  let buttonsStatus = 'unknown', buttonsEvidence = 'Interaktive Prüfung deaktiviert.';
  if (!snapshot.banner || !snapshot.accept || !snapshot.reject) {
    buttonsStatus = cmpUnobserved ? 'unknown' : 'fail';
    buttonsEvidence = cmpUnobserved ? 'CMP-Banner im Test-Browser nicht sichtbar; Schaltflächen nicht prüfbar.' : `Erste Ebene: Annahme-Button ${snapshot.accept ? `„${snapshot.accept.text}“ vorhanden` : 'fehlt'}, Ablehnen ${snapshot.reject ? `„${snapshot.reject.text}“ vorhanden` : 'fehlt'}.`;
  } else if (interaction) {
    const sameDecision = accept?.worked === true && reject?.worked === true &&
      accept.decisionFingerprint && accept.decisionFingerprint === reject.decisionFingerprint;
    buttonsStatus = sameDecision || accept?.worked === null || reject?.worked === null ? 'unknown' :
      accept?.worked === true && reject?.worked === true ? 'pass' : 'fail';
    buttonsEvidence = `Akzeptieren: ${accept?.reason || 'nicht geprüft'} Ablehnen: ${reject?.reason || 'nicht geprüft'}` +
      (sameDecision ? ' Beide Klicks führten zum gleichen gespeicherten Consent-Zustand; Wirkung der Entscheidungen nicht eindeutig getrennt.' : '');
  }
  checks.push(check('buttons', 'Akzeptieren und Ablehnen funktionieren', buttonsStatus, buttonsEvidence));
  let parity = 'unknown', parityEvidence = 'Beide Schaltflächen müssen sichtbar sein.';
  if (snapshot.accept && snapshot.reject) {
    const result = buttonParity(snapshot.accept, snapshot.reject);
    parity = result.status;
    parityEvidence = result.evidence;
  }
  checks.push(check('parity', 'Buttons gleichwertig gestaltet', parity, parityEvidence));
  const disclosed = disclosureProbe?.serviceCount > 0 && disclosureProbe?.cookieCount > 0;
  checks.push(check('disclosure', 'Listen für Services und Cookies vorhanden', disclosed ? 'pass' : 'unknown',
    disclosed ? `CMP zeigt eine Liste für ${disclosureProbe.cookieKind || 'Cookies/Zwecke'} mit ${disclosureProbe.cookieCount} ${disclosureProbe.cookieCount === 1 ? 'Eintrag' : 'Einträgen'} und eine Liste für ${disclosureProbe.serviceKind || 'Anbieter/Services'} mit ${disclosureProbe.serviceCount} ${disclosureProbe.serviceCount === 1 ? 'Eintrag' : 'Einträgen'}. Die Vollständigkeit wird nicht bewertet.` :
      disclosureProbe?.panelFound ? `Geöffnete CMP-Details: ${disclosureProbe?.serviceCount || 0} Anbieter-/Service-Einträge und ${disclosureProbe?.cookieCount || 0} Cookie-/Zweck-Einträge erkannt; fehlende Liste manuell prüfen.` : settingsProbeError ? `CMP-Details konnten technisch nicht gelesen werden: ${settingsProbeError}.` : 'CMP-Details konnten nicht geöffnet oder gelesen werden.'));
  const links = snapshot.bannerLegalLinks || [];
  const legal = ['imprint', 'privacy'].map(kind => links.find(x => x.kind === kind && x.clickable));
  const legalLinksStatus = cmpUnobserved ? 'unknown' : legal.every(Boolean) ? 'pass' : 'fail';
  checks.push(check('legalLinks', 'Impressum und Datenschutz im Banner anklickbar', legalLinksStatus, `Direkt im Banner: Impressum ${legal[0] ? 'anklickbar' : 'fehlt oder nicht anklickbar'}; Datenschutz ${legal[1] ? 'anklickbar' : 'fehlt oder nicht anklickbar'}${cmpUnobserved ? '; CMP-Banner war nicht sichtbar' : ''}.`));
  const viewValues = ['imprint', 'privacy'].map(kind => legalViews[kind]);
  const viewStatus = cmpUnobserved ? 'unknown' : viewValues.some(x => x?.status === 'fail') ? 'fail' : viewValues.every(x => x?.status === 'pass') ? 'pass' : 'unknown';
  checks.push(check('legalViews', 'Rechtstexte ohne Blockade lesbar', viewStatus, `Impressum: ${legalViews.imprint?.evidence || 'nicht prüfbar'} Datenschutz: ${legalViews.privacy?.evidence || 'nicht prüfbar'}${cmpUnobserved ? ' CMP-Banner war im Test-Browser nicht sichtbar; Blockade daher nicht verifiziert.' : ''}`));
  const granular = settings?.categoryCount || settings?.serviceCount ? 'pass' : 'unknown';
  checks.push(check('granularity', 'Granulare Auswahl möglich', granular, settings && (settings.categoryCount || settings.serviceCount) ?
    `${settingsOpenedVia ? `Über „${settingsOpenedVia}“ erreichbar: ` : ''}${settings.categoryCount} Kategorie-Schalter und ${settings.serviceCount} Service-Schalter erkannt.` :
    cmpUnobserved ? 'CMP-Einstellungen im Test-Browser nicht sichtbar.' : settingsProbeError ? `CMP-Einstellungen konnten technisch nicht gelesen werden: ${settingsProbeError}.` : interaction ? 'Keine granulare Auswahl in den geprüften Banner-Ansichten verifiziert; manuell prüfen.' : 'Interaktive Prüfung deaktiviert.'));
  const withdrawStatus = !interaction || !snapshot.banner ? 'unknown' : withdrawal?.worked ? 'pass' :
    withdrawal?.worked === false ? 'fail' : 'unknown';
  checks.push(check('withdrawal', 'Einwilligung einfach widerrufbar', withdrawStatus, withdrawal?.evidence || (withdrawalLink ? `Link „${withdrawalLink.text}“ ${withdrawalLink.clickable ? 'im Test-Browser anklickbar' : 'vorhanden, aber nicht frei anklickbar'}; Öffnung nach Zustimmung nicht geprüft.` : interaction ? 'Kein Einstellungslink nach Zustimmung verifiziert.' : 'Interaktive Prüfung deaktiviert.')));
  return checks;
}

async function scanSite(url, { interaction = true, signal } = {}) {
  if (cloudMode) await assertPublicUrl(url);
  let useHeadless = process.platform !== 'win32' || process.env.CMP_BROWSER_HEADLESS === '1';
  let session = await launch(signal, { headless: useHeadless });
  let { cdp } = session;
  let stage = 'Browser vorbereiten';
  let phase = 'initial';
  let documentStatus = 0;
  let screenshot = null;
  const initialRequests = [], acceptedRequests = [];
  const attachNetwork = browser => {
    browser.on('Network.responseReceived', params => { if (params.type === 'Document') documentStatus = params.response?.status || 0; });
    browser.on('Network.requestWillBeSent', params => {
      const request = params.request?.url;
      if (!request) return;
      if (phase === 'initial') initialRequests.push(request);
      if (phase === 'accepted') acceptedRequests.push(request);
    });
  };
  attachNetwork(cdp);
  try {
    stage = 'Network.enable';
    await cdp.send('Network.enable');
    stage = 'Viewport setzen';
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    stage = 'Startseite laden';
    await navigate(cdp, url, signal, 2800);
    stage = 'Banner erkennen';
    let snapshot;
    try { snapshot = await inspectConsentLanding(cdp, signal); }
    catch (error) {
      if (signal?.aborted || useHeadless || !/Zeitüberschreitung/.test(error.message)) throw error;
      snapshot = { banner: false, cmpHint: true, contentReady: false, inspectionError: error.message };
    }
    for (let retry = 0; retry < 2 && !snapshot.banner && (snapshot.cmpHint || snapshot.contentReady === false); retry++) {
      await session.stop();
      useHeadless = true;
      session = await launch(signal, { headless: useHeadless });
      cdp = session.cdp;
      initialRequests.length = 0;
      acceptedRequests.length = 0;
      documentStatus = 0;
      attachNetwork(cdp);
      await cdp.send('Network.enable');
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
      await navigate(cdp, url, signal, 2800);
      snapshot = await inspectConsentLanding(cdp, signal);
    }
    phase = 'other';
    try {
      const shot = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 70, captureBeyondViewport: false });
      screenshot = `${randomUUID()}.jpg`;
      fs.writeFileSync(path.join(screenshotDir, screenshot), Buffer.from(shot.data, 'base64'));
    } catch {}
    const challenge = challengeReason(snapshot, documentStatus);
    if (challenge) return { url, finalUrl: snapshot.finalUrl, title: snapshot.pageTitle, checkedAt: new Date().toISOString(), checks: [], screenshot, bannerText: '', status: 'blocked', error: challenge };
    let withdrawalLink = null;
    try { withdrawalLink = await evaluate(cdp, WITHDRAW_SCRIPT); }
    catch (error) { if (signal?.aborted) throw error; }
    let accept = null, reject = null, withdrawal = null, cookies = [];
    if (interaction && snapshot.banner) {
      stage = 'Akzeptieren testen';
      phase = 'accepted';
      try {
        accept = await actionTest(cdp, url, 'accept', signal, snapshot);
        if (accept.dismissed) {
          try { cookies = (await cdp.send('Network.getAllCookies')).cookies || []; } catch {}
          stage = 'Widerruf prüfen';
          withdrawal = await probeWithdrawal(cdp, signal, snapshot);
        }
      } catch (error) {
        if (signal?.aborted) throw error;
        accept = { worked: null, reason: `Erster Klicktest abgebrochen: ${error.message}.` };
      }
      phase = 'other';
      if (accept.worked !== true) {
        let retry;
        try { retry = await freshDecision(url, 'accept', signal, { headless: useHeadless }); }
        catch (error) { if (signal?.aborted) throw error; retry = { worked: null, reason: error.message }; }
        accept = decisionAfterRetry(accept, retry);
        if (retry.dismissed && retry.withdrawal) withdrawal = retry.withdrawal;
      }
      stage = 'Ablehnen testen';
      try { reject = await freshDecision(url, 'reject', signal, { headless: useHeadless }); }
      catch (error) { if (signal?.aborted) throw error; reject = { worked: null, reason: error.message }; }
      if (reject.worked !== true) {
        let retry;
        try { retry = await freshDecision(url, 'reject', signal, { headless: useHeadless }); }
        catch (error) { if (signal?.aborted) throw error; retry = { worked: null, reason: error.message }; }
        reject = decisionAfterRetry(reject, retry);
      }
    }
    let settings = null, disclosureProbe = null, settingsOpenedVia = null, settingsProbeError = null;
    if (interaction && snapshot.banner) {
      stage = 'Einstellungen prüfen';
      const candidateLabels = [...(snapshot.triggeredBySettings ? [null] : []),
        ...new Set((snapshot.settingsCandidates?.length ? snapshot.settingsCandidates : snapshot.settings ? [snapshot.settings] : []).map(button => button.text))];
      for (let index = 0; index < candidateLabels.length; index++) {
        try {
        let current = await resetConsent(cdp, url, signal);
        const label = candidateLabels[index];
        const candidate = label === null ? null : current.settingsCandidates?.find(button => button.text === label) ||
          (current.settings?.text === label ? current.settings : null);
        if (label !== null && (!candidate || !await clickRect(cdp, candidate.rect))) continue;
        if (!current.banner) continue;
        let currentSettings = null, currentDisclosure = null;
        const probeSettings = async () => {
          for (let attempt = 0; attempt < 6; attempt++) {
            await delay(attempt ? 400 : 650, undefined, { signal });
            currentSettings = await evaluate(cdp, SETTINGS_SCRIPT);
            currentDisclosure = await evaluate(cdp, DISCLOSURE_SCRIPT);
            if (currentSettings?.categoryCount || currentSettings?.serviceCount || currentDisclosure?.target) break;
          }
        };
        await probeSettings();
        if (candidate) {
          const afterClick = await inspect(cdp);
          if (afterClick.banner && afterClick.bannerText === current.bannerText && await clickVisibleControl(cdp, candidate)) {
            await probeSettings();
          }
        }
        const openedTargets = new Set();
        for (let opened = 0; opened < 8 && currentDisclosure?.target && (!currentDisclosure.cookieCount || !currentDisclosure.serviceCount || !(currentSettings?.categoryCount || currentSettings?.serviceCount)); opened++) {
          const target = currentDisclosure.target;
          const targetKey = target.key || target.text;
          if (openedTargets.has(targetKey)) break;
          openedTargets.add(targetKey);
          if (!await clickRect(cdp, target.rect)) break;
          await delay(450, undefined, { signal });
          const openedSettings = await evaluate(cdp, SETTINGS_SCRIPT);
          if ((openedSettings?.categoryCount || 0) + (openedSettings?.serviceCount || 0) >
              (currentSettings?.categoryCount || 0) + (currentSettings?.serviceCount || 0)) currentSettings = openedSettings;
          let openedList = await evaluate(cdp, DISCLOSURE_SCRIPT);
          if ((openedList?.target?.key || openedList?.target?.text) === targetKey &&
              (openedList?.cookieCount || 0) <= (currentDisclosure.cookieCount || 0) &&
              (openedList?.serviceCount || 0) <= (currentDisclosure.serviceCount || 0) &&
              await clickVisibleControl(cdp, target)) {
            await delay(450, undefined, { signal });
            openedList = await evaluate(cdp, DISCLOSURE_SCRIPT);
          }
          currentDisclosure = { ...openedList,
            cookieCount: Math.max(currentDisclosure.cookieCount || 0, openedList?.cookieCount || 0),
            serviceCount: Math.max(currentDisclosure.serviceCount || 0, openedList?.serviceCount || 0),
            cookieKind: currentDisclosure.cookieKind || openedList?.cookieKind,
            serviceKind: currentDisclosure.serviceKind || openedList?.serviceKind };
        }
        if ((currentSettings?.categoryCount || 0) + (currentSettings?.serviceCount || 0) > (settings?.categoryCount || 0) + (settings?.serviceCount || 0)) {
          settings = currentSettings;
          settingsOpenedVia = candidate?.text || current.triggeredBySettings;
        }
        if (currentDisclosure?.panelFound) disclosureProbe = {
          ...currentDisclosure,
          cookieCount: Math.max(disclosureProbe?.cookieCount || 0, currentDisclosure.cookieCount || 0),
          serviceCount: Math.max(disclosureProbe?.serviceCount || 0, currentDisclosure.serviceCount || 0),
          cookieKind: currentDisclosure.cookieKind || disclosureProbe?.cookieKind,
          serviceKind: currentDisclosure.serviceKind || disclosureProbe?.serviceKind
        };
        if (settings?.categoryCount && disclosureProbe?.serviceCount && disclosureProbe?.cookieCount) break;
        } catch (error) {
          if (signal?.aborted) throw error;
          settingsProbeError = error.message;
          if (/Zeitüberschreitung/.test(error.message)) {
            try { await cdp.send('Runtime.terminateExecution', {}, 2500); } catch {}
          }
          break;
        }
      }
    }
    const legalViews = {};
    stage = 'Rechtstexte prüfen';
    for (const kind of ['imprint', 'privacy']) {
      const link = snapshot.legalLinks?.filter(x => x.kind === kind && x.href && !/^https?:\/\/[^/]+\/?#$/i.test(x.href))
        .sort((a, b) => Number(b.clickable) - Number(a.clickable))[0];
      if (!link) {
        legalViews[kind] = { status: 'fail', evidence: `Kein ${kind === 'imprint' ? 'Impressums' : 'Datenschutz'}-Link auf der geprüften Seite gefunden; Rechtstext nicht erreichbar.` };
        continue;
      }
      try {
        await resetConsent(cdp, url, signal);
        documentStatus = 0;
        await navigate(cdp, link.href, signal, 2500);
        const legalPage = await inspectAfterPageInteraction(cdp, signal);
        const readability = await evaluate(cdp, LEGAL_VISIBILITY_SCRIPT);
        const legalChallenge = challengeReason(legalPage, documentStatus);
        const blocked = readability?.blocked > 0 || legalPage.banner && (
          /\bwall\b|\bmodal\b/i.test(legalPage.element?.className || '') || legalPage.bannerCoverage > .42 ||
          legalPage.scrollLocked && legalPage.bannerCoverage > .25 || legalPage.blockingOverlayCoverage > .6);
        const invalid = documentStatus >= 400;
        legalViews[kind] = legalChallenge ? { status: 'unknown', evidence: legalChallenge } : {
          status: blocked || invalid ? 'fail' : readability?.sampled ? 'pass' : 'unknown',
          evidence: invalid ? `Seite antwortet mit HTTP ${documentStatus}.` : blocked ? 'Consent-Dialog oder Overlay blockiert den Rechtstext.' :
            readability?.sampled ? 'Rechtstext sichtbar und ohne blockierendes Overlay lesbar.' : 'Rechtstext konnte im Test-Browser nicht sichtbar verifiziert werden.'
        };
      } catch (error) { legalViews[kind] = { status: 'unknown', evidence: `Seite konnte nicht geprüft werden: ${error.message}.` }; }
    }
    const rejectedRequests = reject?.postRequests || [];
    const checks = evaluateChecks({ snapshot, initialRequests, rejectedRequests, settings, settingsOpenedVia, settingsProbeError, disclosureProbe, legalViews, accept, reject, withdrawal, withdrawalLink, interaction });
    return { url, finalUrl: snapshot.finalUrl, title: snapshot.pageTitle, checkedAt: new Date().toISOString(), checks,
      screenshot, bannerText: snapshot.bannerText || '', buttons: snapshot.buttons || [],
      diagnostics: { initialTrackingEndpoints: trackingEndpoints(initialRequests), initialTrackingScripts: trackingScriptLoads(initialRequests), initialAdRequests: advertisingEndpoints(initialRequests),
        thirdPartyHosts: thirdPartyHosts(initialRequests, snapshot.finalUrl),
        afterRejectTrackingEndpoints: trackingEndpoints(rejectedRequests), afterRejectAdRequests: advertisingEndpoints(rejectedRequests),
        afterRejectThirdPartyHosts: thirdPartyHosts(rejectedRequests, snapshot.finalUrl),
        observedProviders: [...new Set(acceptedRequests.map(providerFor).filter(Boolean).map(x => x.name))], observedCookieNames: cookies.map(x => x.name).slice(0, 80), requestCount: initialRequests.length },
      score: checks.every(c => c.status !== 'unknown') ? Math.round(100 * checks.filter(c => c.status === 'pass').length / checks.length) : null,
      status: 'complete' };
  } catch (error) {
    if (screenshot) { try { fs.unlinkSync(path.join(screenshotDir, screenshot)); } catch {} }
    throw new Error(`${stage}: ${error.message}`);
  }
  finally { await session.stop(); }
}

module.exports = { scanSite, browserPath, evaluateChecks, inspectAfterPageInteraction, probeWithdrawal, firedRequest, trackingEndpoints, trackingScriptLoads, advertisingEndpoints, thirdPartyHosts, challengeReason, scripts: { inspect: INSPECT_SCRIPT, settings: SETTINGS_SCRIPT, disclosure: DISCLOSURE_SCRIPT, withdrawal: WITHDRAW_SCRIPT } };
