const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { randomUUID } = require('node:crypto');
const { getDomain } = require('tldts');
const KNOWN_SERVICES = require('./known-services.json').services;
const { CONSENT_STATE_SCRIPT, googleConsentSignals, evaluateGoogleConsentMode } = require('./consent-adapters');
const { INSPECT_SCRIPT, LEGAL_VISIBILITY_SCRIPT, SETTINGS_SCRIPT, DISCLOSURE_SCRIPT, WITHDRAW_SCRIPT } = require('./page-scripts');
const { summarizeChecks } = require('./score');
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
      if (msg.method) for (const fn of this.listeners.get(msg.method) || []) fn(msg.params || {}, msg.sessionId);
    });
    this.ws.addEventListener('close', event => {
      for (const entry of this.pending.values()) { clearTimeout(entry.timer); entry.reject(new Error(`Browser-Verbindung beendet (Code ${event.code}${event.reason ? `: ${event.reason}` : ''}).`)); }
      this.pending.clear();
    });
  }
  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
    return () => {
      const entries = this.listeners.get(method) || [];
      const index = entries.indexOf(fn);
      if (index >= 0) entries.splice(index, 1);
    };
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
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding', '--lang=de-DE',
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
    const version = await browserCdp.send('Browser.getVersion');
    const userAgent = String(version.userAgent || '').replace(/HeadlessChrome\//g, 'Chrome/');
    const fetchPatterns = [{ urlPattern: 'http://*', requestStage: 'Request' },
      { urlPattern: 'https://*', requestStage: 'Request' }];
    const attachFetchGuard = async (sessionId, security) => {
      const cache = new Map();
      browserCdp.on('Fetch.requestPaused', (params, eventSessionId) => {
        if (eventSessionId !== sessionId) return;
        void (async () => {
          try {
            await assertPublicUrl(params.request.url, cache);
            await browserCdp.send('Fetch.continueRequest', { requestId: params.requestId }, 15000, sessionId);
          } catch (error) {
            if (params.resourceType === 'Document') security.blockedNavigation = error.message;
            try { await browserCdp.send('Fetch.failRequest', { requestId: params.requestId, errorReason: 'BlockedByClient' }, 15000, sessionId); } catch {}
          }
        })();
      });
      await browserCdp.send('Fetch.enable', { patterns: fetchPatterns }, 15000, sessionId);
    };
    const configure = async cdp => {
      await cdp.send('Page.enable');
      await cdp.send('Page.setLifecycleEventsEnabled', { enabled: true });
      cdp.childSessions = new Map();
      cdp.on('Target.attachedToTarget', params => {
        if (params.targetInfo?.type !== 'iframe') return;
        cdp.childSessions.set(params.targetInfo.url, params.sessionId);
        if (cloudMode) void attachFetchGuard(params.sessionId, cdp.security)
          .then(() => browserCdp.send('Runtime.runIfWaitingForDebugger', {}, 15000, params.sessionId))
          .catch(error => { cdp.security.blockedNavigation = `CMP-Frame konnte nicht abgesichert werden: ${error.message}`; });
      });
      await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: cloudMode, flatten: true });
      await cdp.send('Network.enable');
      await cdp.send('Network.setUserAgentOverride', {
        userAgent, acceptLanguage: 'de-DE,de;q=0.9,en;q=0.8', platform: process.platform === 'win32' ? 'Win32' : 'Linux'
      });
      await cdp.send('Network.setExtraHTTPHeaders', { headers: { 'Accept-Language': 'de-DE,de;q=0.9,en;q=0.8' } });
      await cdp.send('Emulation.setTimezoneOverride', { timezoneId: 'Europe/Berlin' });
      await cdp.send('Emulation.setLocaleOverride', { locale: 'de-DE' });
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
      Object.defineProperty(Navigator.prototype, 'webdriver', { configurable: true, get: () => undefined });
      const original = Element.prototype.attachShadow;
      Element.prototype.attachShadow = function(init) {
        const root = original.call(this, init);
        Object.defineProperty(this, '__consentaugeShadowRoot', { configurable: true, value: root });
        return root;
      };
    })();` });
      if (cloudMode) {
        await attachFetchGuard(cdp.sessionId, cdp.security);
      }
    };
    const createContext = async () => {
      const { browserContextId } = await browserCdp.send('Target.createBrowserContext');
      try {
        const { targetId } = await browserCdp.send('Target.createTarget', { url: 'about:blank', browserContextId });
        const { sessionId } = await browserCdp.send('Target.attachToTarget', { targetId, flatten: true });
        const cdp = {
          sessionId, contextId: browserContextId, targetId,
          on: (method, fn) => browserCdp.on(method, (params, eventSessionId) => {
            if (eventSessionId === cdp.sessionId) fn(params);
          }),
          send: (method, params = {}, timeout = 15000) => browserCdp.send(method, params, timeout, cdp.sessionId),
          sendToSession: (sessionId, method, params = {}, timeout = 15000) => browserCdp.send(method, params, timeout, sessionId),
          security: { blockedNavigation: null }, errors: []
        };
        await configure(cdp);
        return cdp;
      } catch (error) {
        try { await browserCdp.send('Target.disposeBrowserContext', { browserContextId }, 3000); } catch {}
        throw error;
      }
    };
    const disposeContext = async cdp => {
      try { await browserCdp.send('Target.disposeBrowserContext', { browserContextId: cdp.contextId }, 5000); } catch {}
    };
    const cdp = await createContext();
    cdp.switchContext = async () => {
      const next = await createContext();
      const previous = { contextId: cdp.contextId };
      Object.assign(cdp, { sessionId: next.sessionId, contextId: next.contextId, targetId: next.targetId,
        security: next.security, childSessions: next.childSessions, mainFrameId: null, frameContextId: null, frameOffset: null });
      await disposeContext(previous);
    };
    return { cdp, child, profile, security: cdp.security, createContext, disposeContext, stop: cleanup };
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






function check(id, label, status, evidence) { return { id, label, status, evidence }; }
function noteScanException(cdp, stage, error) {
  const message = String(error?.message || error).replace(/https?:\/\/[^\s]+/g, '[URL]');
  cdp.errors?.push({ stage, message });
  console.warn(`[ConsentAuge] ${stage}: ${message}`);
}
function hostMatches(host, domain) { return host === domain || host.endsWith(`.${domain}`); }
function providerFor(value) {
  try { const host = new URL(value).hostname; return PROVIDERS.find(p => p.domains.some(d => hostMatches(host, d))); }
  catch { return null; }
}
function firedRequest(value) {
  try {
    const parsed = new URL(value), host = parsed.hostname, resource = parsed.pathname;
    if ((hostMatches(host, 'google-analytics.com') || host === 'analytics.google.com') && /\/((g|j)\/)?collect\b/i.test(resource)) return 'Google Analytics';
    if (/^(?:www\.)?google\.[a-z.]+$/i.test(host) && /^\/pagead\//i.test(resource)) return 'Google Ads';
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
  const base = host => getDomain(host, { allowPrivateDomains: true }) || host;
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

const TRACKING_COOKIES = [
  { pattern: /^_ga(?:_|$)|^_gid$|^_gat(?:_|$)/i, provider: 'Google Analytics' },
  { pattern: /^_gcl_|^IDE$|^__gads$|^__gpi$/i, provider: 'Google Ads' },
  { pattern: /^_fbp$|^_fbc$/i, provider: 'Meta/Facebook' },
  { pattern: /^_hj/i, provider: 'Hotjar' },
  { pattern: /^_clck$|^_clsk$/i, provider: 'Microsoft Clarity' },
  { pattern: /^_uet|^MUID$/i, provider: 'Microsoft Advertising UET' },
  { pattern: /^_ttp$|^ttwid$/i, provider: 'TikTok' }
];
function trackingCookies(cookies) {
  return (cookies || []).flatMap(cookie => {
    const known = TRACKING_COOKIES.find(entry => entry.pattern.test(cookie.name || ''));
    return known ? [{ name: cookie.name, provider: known.provider, domain: cookie.domain || '' }] : [];
  });
}
async function readCookies(cdp) {
  try { return (await cdp.send('Network.getAllCookies')).cookies || []; }
  catch (error) { noteScanException(cdp, 'Cookies lesen', error); return []; }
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
  const catalogued = KNOWN_SERVICES.find(service => service.domains.some(domain => hostMatches(host, domain)));
  if (catalogued) return { name: catalogued.name, type: catalogued.type, violation: catalogued.level === 'fail',
    notice: catalogued.level === 'notice', uncertain: catalogued.level === 'unknown' };
  const known = PROVIDERS.find(provider => provider.domains.some(domain => hostMatches(host, domain)));
  if (known) return { name: known.name, type: 'Analyse-/Werbedienst kontaktiert', violation: true, uncertain: false };
  return { name: `Unbekannter Dienst (${host})`, type: 'externe Verbindung', uncertain: true };
}

function summarizeRequests(requests, pageUrl, afterReject = false, cookies = []) {
  const tracking = trackingEndpoints(requests);
  const consentSignals = googleConsentSignals(requests);
  const scripts = trackingScriptLoads(requests);
  const ads = advertisingEndpoints(requests);
  const hosts = thirdPartyHosts(requests, pageUrl);
  const services = new Map();
  const severity = { info: 0, notice: 1, unknown: 2, fail: 3 };
  const add = (name, type, status) => {
    const previous = services.get(name);
    if (!previous || severity[status] > severity[previous.status]) services.set(name, { type, status });
  };
  for (const item of tracking) {
    const request = requests.find(value => firedRequest(value) === item.provider &&
      `${new URL(value).origin}${new URL(value).pathname}` === item.endpoint);
    const signal = googleConsentSignals(request ? [request] : [])[0];
    const denied = item.provider === 'Google Analytics' ? signal?.analyticsStorage === 'denied' :
      item.provider === 'Google Ads' && signal?.adStorage === 'denied';
    add(item.provider, denied ? 'Tracking-Anfrage vor Freigabe (gcs meldet denied; Speicherzugriff nicht belegt)' : 'Tracking-Anfrage', 'fail');
  }
  for (const item of trackingCookies(cookies)) add(item.provider, `Tracking-Cookie ${item.name}`, 'fail');
  for (const item of scripts) add(item.provider, 'Skript geladen; Event nicht belegt', 'fail');
  for (const item of ads) add(item.provider, afterReject ? 'Werbeanfrage nach Ablehnung' : 'Werbeanfrage; Consent-Signal prüfen', afterReject ? 'fail' : 'unknown');
  const measuredHosts = new Set([...tracking, ...scripts, ...ads].map(item => new URL(item.endpoint).hostname));
  for (const host of hosts) {
    if (measuredHosts.has(host)) continue;
    const service = externalService(host);
    add(service.name, service.type, service.violation ? 'fail' : service.uncertain ? 'unknown' : service.notice ? 'notice' : 'info');
  }
  return { services, tracking, scripts, ads, hosts, consentSignals, cookies: trackingCookies(cookies),
    failed: [...services.values()].some(item => item.status === 'fail'),
    unknown: [...services.values()].some(item => item.status === 'unknown'),
    noticed: [...services.values()].some(item => item.status === 'notice') };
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
  const run = async contextId => cdp.send('Runtime.evaluate', { expression: INSPECT_SCRIPT,
    returnByValue: true, awaitPromise: true, ...(contextId ? { contextId } : {}) }, 25000);
  if (cdp.frameContextId) {
    try {
      const current = await run(cdp.frameContextId);
      if (current.result?.value?.banner) return offsetFrameSnapshot(current.result.value, cdp.frameOffset);
    } catch (error) { noteScanException(cdp, 'Frame erneut prüfen', error); }
    cdp.frameContextId = null;
    cdp.frameOffset = null;
  }
  const value = await run();
  if (value.exceptionDetails || !value.result?.value) throw new Error('Seiteninhalt konnte nicht gelesen werden.');
  if (value.result.value.banner) return value.result.value;
  let frameTree;
  try { frameTree = (await cdp.send('Page.getFrameTree')).frameTree; }
  catch (error) { noteScanException(cdp, 'Frame-Baum lesen', error); return value.result.value; }
  const frames = frameTree?.childFrames || [];
  if (!frames.length) return value.result.value;
  let offsets = [];
  try {
    offsets = (await cdp.send('Runtime.evaluate', { expression: `([...document.querySelectorAll('iframe')].map(el => {
      const r=el.getBoundingClientRect(); return { x:r.x,y:r.y,width:r.width,height:r.height,src:el.src || '' };
    }))`, returnByValue: true })).result?.value || [];
  } catch (error) { noteScanException(cdp, 'Frame-Position lesen', error); }
  for (let index = 0; index < frames.length; index++) {
    const frame = frames[index].frame;
    try {
      const { executionContextId } = await cdp.send('Page.createIsolatedWorld', { frameId: frame.id, worldName: 'consentauge-audit' });
      const candidate = await run(executionContextId);
      if (!candidate.result?.value?.banner) continue;
      cdp.frameContextId = executionContextId;
      cdp.frameOffset = offsets[index] || { x: 0, y: 0 };
      return offsetFrameSnapshot(candidate.result.value, cdp.frameOffset, value.result.value);
    } catch {
      const childSessionId = cdp.childSessions?.get(frame.url);
      if (!childSessionId) continue;
      try {
        await cdp.sendToSession(childSessionId, 'Runtime.enable');
        const candidate = await cdp.sendToSession(childSessionId, 'Runtime.evaluate',
          { expression: INSPECT_SCRIPT, returnByValue: true, awaitPromise: true }, 25000);
        if (candidate.result?.value?.banner) {
          cdp.frameSessionId = childSessionId;
          cdp.frameOffset = offsets[index] || { x: 0, y: 0 };
          return offsetFrameSnapshot(candidate.result.value, cdp.frameOffset, value.result.value);
        }
      } catch {}
    }
  }
  return value.result.value;
}
function offsetFrameSnapshot(snapshot, offset, parent = null) {
  if (!offset) return snapshot;
  const shift = button => button?.rect ? { ...button, rect: { ...button.rect, x: button.rect.x + offset.x, y: button.rect.y + offset.y } } : button;
  return { ...snapshot, finalUrl: parent?.finalUrl || snapshot.finalUrl, pageTitle: parent?.pageTitle || snapshot.pageTitle,
    frameOffset: offset, accept: shift(snapshot.accept), reject: shift(snapshot.reject),
    settings: shift(snapshot.settings), settingsCandidates: snapshot.settingsCandidates?.map(shift),
    buttons: snapshot.buttons?.map(shift), legalLinks: [...(snapshot.legalLinks || []), ...(parent?.legalLinks || [])] };
}
async function evaluate(cdp, expression) {
  const value = cdp.frameSessionId ? await cdp.sendToSession(cdp.frameSessionId, 'Runtime.evaluate',
    { expression, returnByValue: true, awaitPromise: true }) :
    await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true,
      ...(cdp.frameContextId ? { contextId: cdp.frameContextId } : {}) });
  const result = value.result?.value;
  if (!cdp.frameOffset || !result || typeof result !== 'object') return result;
  const shift = rect => rect && { ...rect, x: rect.x + cdp.frameOffset.x, y: rect.y + cdp.frameOffset.y };
  return { ...result, ...(result.rect ? { rect: shift(result.rect) } : {}),
    ...(result.target?.rect ? { target: { ...result.target, rect: shift(result.target.rect) } } : {}) };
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
  for (let attempt = 0, limit = snapshot.cmpHint ? 4 : 1;
       attempt < limit && snapshot.contentReady === false && !snapshot.banner; attempt++) {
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
  cdp.frameContextId = null;
  cdp.frameSessionId = null;
  cdp.frameOffset = null;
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
  const clicked = await clickRect(cdp, control.rect, control.text);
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
async function clickRect(cdp, rect, label = '') {
  if (!rect) return false;
  if (rect.y < 0 || rect.y + rect.height > 900 || rect.x < 0 || rect.x + rect.width > 1440) {
    const localX = rect.x - (cdp.frameOffset?.x || 0), localY = rect.y - (cdp.frameOffset?.y || 0);
    const wanted = JSON.stringify(String(label || '').trim().toLowerCase());
    const scrolled = await evaluate(cdp, `(() => {
      const controls=[...document.querySelectorAll('button,a,input,[role="button"],label')];
      const matches=controls.filter(el => {
        const r=el.getBoundingClientRect();
        const text=(el.innerText||el.value||el.getAttribute('aria-label')||'').trim().toLowerCase();
        return Math.abs(r.x-${localX})<8 && Math.abs(r.y-${localY})<8 && (!${wanted} || text===${wanted});
      });
      const el=matches[0]; if(!el)return null;
      el.scrollIntoView({block:'center',inline:'center'});
      const r=el.getBoundingClientRect();return {rect:{x:r.x,y:r.y,width:r.width,height:r.height}};
    })()`);
    if (scrolled?.rect) rect = scrolled.rect;
  }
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
  const x = Math.round(button.rect.x + button.rect.width / 2 - (cdp.frameOffset?.x || 0));
  const y = Math.round(button.rect.y + button.rect.height / 2 - (cdp.frameOffset?.y || 0));
  const expected = JSON.stringify(String(button.text || '').trim().replace(/\s+/g, ' ').toLowerCase());
  return await evaluate(cdp, `(() => {
    let hit = document.elementFromPoint(${x}, ${y});
    while ((hit?.shadowRoot || hit?.__consentaugeShadowRoot)?.elementFromPoint(${x}, ${y})) hit = (hit.shadowRoot || hit.__consentaugeShadowRoot).elementFromPoint(${x}, ${y});
    const control = hit?.closest('button,a,input,[role="button"],[role="tab"]');
    const actual = (control?.innerText || control?.value || control?.getAttribute('aria-label') || '').trim().replace(/\\s+/g, ' ').toLowerCase();
    if (!control || actual !== ${expected}) return false;
    control.click(); return true;
  })()`) === true;
}
async function waitForNetworkIdle(cdp, action, signal) {
  let resolveIdle;
  const idle = new Promise(resolve => { resolveIdle = resolve; });
  let navigation;
  const earlyEvents = [];
  const matches = event => event.name === 'networkIdle' && event.frameId === cdp.mainFrameId &&
    (!navigation?.loaderId || event.loaderId === navigation.loaderId);
  const off = cdp.on('Page.lifecycleEvent', event => {
    if (!navigation) earlyEvents.push(event);
    else if (matches(event)) resolveIdle();
  });
  let timer;
  let abortHandler;
  try {
    navigation = await action();
    if (navigation?.frameId) cdp.mainFrameId = navigation.frameId;
    if (navigation?.errorText) throw new Error(navigation.errorText);
    if (earlyEvents.some(matches)) resolveIdle();
    await Promise.race([
      idle,
      new Promise((resolve, reject) => {
        timer = setTimeout(resolve, 3500);
        abortHandler = () => reject(new Error('Scan abgebrochen.'));
        signal?.addEventListener('abort', abortHandler, { once: true });
      })
    ]);
    if (signal?.aborted) throw new Error('Scan abgebrochen.');
    return navigation;
  } finally { off(); clearTimeout(timer); signal?.removeEventListener('abort', abortHandler); }
}
async function navigate(cdp, url, signal) {
  if (cdp.security) cdp.security.blockedNavigation = null;
  cdp.frameContextId = null;
  cdp.frameSessionId = null;
  cdp.frameOffset = null;
  await waitForNetworkIdle(cdp, () => cdp.send('Page.navigate', { url }), signal);
  if (cdp.security?.blockedNavigation) throw new Error(cdp.security.blockedNavigation);
}
async function resetConsent(cdp, url, signal) {
  await cdp.switchContext();
  await navigate(cdp, url, signal, 2200);
  return inspectConsentLanding(cdp, signal);
}
async function quickBannerVisible(cdp, before) {
  const id = before?.element?.id;
  if (!id || (before.element.shadow && (!before.element.shadowHostId || !before.element.shadowHostDirect))) return null;
  return evaluate(cdp, `(() => {
    ${before.element.shadow ? `const host = document.getElementById(${JSON.stringify(before.element.shadowHostId)});
    if (!(host?.shadowRoot || host?.__consentaugeShadowRoot)) return null;` : ''}
    const el = ${before.element.shadow
      ? `(host.shadowRoot || host.__consentaugeShadowRoot).getElementById(${JSON.stringify(id)})`
      : `document.getElementById(${JSON.stringify(id)})`};
    if (!el) return false;
    const rect = el.getBoundingClientRect(), style = getComputedStyle(el);
    return rect.width > 12 && rect.height > 12 && style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) > .05;
  })()`);
}
async function openViaFooter(cdp, signal) {
  const control = await evaluate(cdp, WITHDRAW_SCRIPT);
  if (!control?.clickable || !control.rect || await clickRect(cdp, control.rect, control.text) !== true) return null;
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
  const clicked = await clickRect(cdp, button.rect, button.text);
  if (clicked !== true) { recording = false; return { worked: null, reason: clicked === null ? 'Klickversuch überschritt das Zeitlimit; Funktion nicht verifiziert.' : 'Schaltfläche liegt außerhalb des sichtbaren Bereichs.' }; }
  let after = await inspectAfterDecision(cdp, signal, before);
  if (after.banner) {
    postRequests.length = 0;
    if (await clickVisibleControl(cdp, button)) after = await inspectAfterDecision(cdp, signal, before);
  }
  const dismissed = !after.banner;
  if (!dismissed) { recording = false; return { worked: false, reason: 'Banner bleibt nach Klick sichtbar.' }; }
  const cookiesAfterClick = key === 'reject' ? await readCookies(cdp) : [];
  let bannerAfterReload = false, reloadError = null;
  if (key === 'reject') {
    try {
      await waitForNetworkIdle(cdp, () => cdp.send('Page.reload', { ignoreCache: true }), signal);
      bannerAfterReload = (await inspectAfterPageInteraction(cdp, signal)).banner === true;
    } catch (error) {
      if (signal?.aborted) throw error;
      reloadError = error.message;
    }
  }
  const cookiesAfterReload = key === 'reject' && !reloadError ? await readCookies(cdp) : [];
  recording = false;
  let consentAfter = null;
  try { consentAfter = await evaluate(cdp, CONSENT_STATE_SCRIPT); } catch {}
  const recorded = !!consentBefore && !!consentAfter && (
    consentBefore.fingerprint !== consentAfter.fingerprint || consentBefore.required === true && consentAfter.required === false);
  return { worked: bannerAfterReload ? false : reloadError ? null : recorded ? true : null, dismissed: true,
    reason: bannerAfterReload ? `„${button.text}“: Banner erscheint nach dem Neuladen erneut.` :
      reloadError ? `„${button.text}“: Neuladen konnte nicht geprüft werden: ${reloadError}.` :
      recorded ? `„${button.text}“: Banner verschwindet und Consent-Entscheidung ${key === 'reject' ? 'bleibt nach Neuladen gespeichert' : 'wird gespeichert'}.` :
      `„${button.text}“: Banner verschwindet, aber eine gespeicherte Consent-Entscheidung ist nicht nachweisbar.`,
    postRequests: postRequests.slice(), postCookies: [...cookiesAfterClick, ...cookiesAfterReload],
    bannerSnapshot: before, decisionFingerprint: consentAfter?.fingerprint || null, consentBefore, consentState: consentAfter };
}
async function freshDecision(session, url, key, signal) {
  const cdp = await session.createContext();
  try {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    const result = await actionTest(cdp, url, key, signal);
    if (key === 'accept' && result.dismissed) result.withdrawal = await probeWithdrawal(cdp, signal, result.bannerSnapshot);
    result.browserWarnings = cdp.errors.slice();
    return result;
  } finally { await session.disposeContext(cdp); }
}
function decisionAfterRetry(first, retry) {
  const combined = { ...first, ...retry,
    postRequests: [...(first.postRequests || []), ...(retry.postRequests || [])],
    postCookies: [...(first.postCookies || []), ...(retry.postCookies || [])],
    browserWarnings: [...(first.browserWarnings || []), ...(retry.browserWarnings || [])] };
  if (retry.worked === true) return { ...combined, reason: `Im zweiten Versuch: ${retry.reason}` };
  if (first.worked === false && retry.worked === false) return { ...combined, worked: false, reason: `Beide Versuche: ${first.reason} ${retry.reason}` };
  return { ...combined, worked: null, reason: `Erster Versuch: ${first.reason} Zweiter Versuch: ${retry.reason}` };
}

function evaluateChecks({ snapshot, initialRequests, initialCookies = [], acceptedRequests = [], initialConsentState, rejectedRequests = [], rejectedCookies = [], settings, settingsOpenedVia, settingsProbeError, disclosureProbe, legalViews, accept, reject, withdrawal, withdrawalLink, interaction }) {
  const initial = summarizeRequests(initialRequests, snapshot.finalUrl, false, initialCookies);
  const afterReject = summarizeRequests(rejectedRequests, snapshot.finalUrl, true, rejectedCookies);
  const cmpUnobserved = !snapshot.banner && (snapshot.cmpHint || snapshot.frameHint || snapshot.scrollInteractionFailed);
  const checks = [];
  const describe = (summary, heading) => {
    const groups = [
      ['fail', `${heading} auffällig`], ['unknown', `${heading} nicht eindeutig`],
      ['notice', `${heading} Hinweis`],
      ['info', `${heading} technisch beobachtet, nicht als Auffälligkeit bewertet`]
    ];
    return groups.map(([status, label]) => {
      const items = [...summary.services].filter(([, item]) => item.status === status);
      return items.length ? `${label}:\n${items.map(([name, item]) => `• ${name} — ${item.type}`).join('\n')}` : '';
    }).filter(Boolean).join('\n');
  };
  const consentEvidence = [...initial.consentSignals.map(item => `Vor Zustimmung: Google-Signal gcs=${item.gcs || '–'}, gcd=${item.gcd || '–'}; ad_storage ${item.adStorage}, analytics_storage ${item.analyticsStorage}.`),
    ...afterReject.consentSignals.map(item => `Nach Ablehnen: Google-Signal gcs=${item.gcs || '–'}, gcd=${item.gcd || '–'}; ad_storage ${item.adStorage}, analytics_storage ${item.analyticsStorage}.`)]
    .filter((line, index, list) => list.indexOf(line) === index).slice(0, 8).join('\n');
  const trackingEvidence = [describe(initial, 'Vor Zustimmung'), describe(afterReject, 'Nach Ablehnen'), consentEvidence].filter(Boolean).join('\n') ||
    'Keine bekannten Tracking-Anfragen im Beobachtungsfenster erkannt.';
  const trackingStatus = initial.failed || afterReject.failed ? 'fail' : cmpUnobserved ? 'unknown' : initial.unknown || afterReject.unknown ? 'unknown' : initial.noticed || afterReject.noticed ? 'notice' : 'pass';
  checks.push(check('trackers', 'Drittanbieter ohne Zustimmung', trackingStatus,
    cmpUnobserved && trackingStatus !== 'fail' ? `${snapshot.scrollInteractionFailed ? 'Scrollprüfung überschritt das Zeitlimit' : 'CMP im Test-Browser nicht sichtbar'}; ${trackingEvidence} Verhalten mit sichtbarem Banner manuell prüfen.` : trackingEvidence));
  checks.push(check('banner', 'Consent-Banner vorhanden', snapshot.banner ? 'pass' : cmpUnobserved ? 'unknown' : 'fail', snapshot.banner ? `Sichtbares Banner${snapshot.triggeredByScroll ? ' nach Scrollen' : ''}${snapshot.triggeredBySettings ? ` nach Klick auf „${snapshot.triggeredBySettings}“; automatische Erstansicht nicht nachgewiesen` : ''}: ${snapshot.element.tag.toLowerCase()}${snapshot.element.id ? `#${snapshot.element.id}` : ''}.` : snapshot.scrollInteractionFailed ? 'Scrollprüfung überschritt das Zeitlimit; ein später erscheinendes Banner konnte nicht beurteilt werden.' : snapshot.cmpRuntime ? `${snapshot.cmpRuntime.provider} ist geladen, aber ihre Oberfläche erschien in dieser automatisierten Sitzung auch nach Wartezeit und Scrollen nicht. Das belegt nicht, dass Besuchende keinen Banner sehen; im normalen Browser prüfen.` : cmpUnobserved ? 'CMP-Code erkannt, aber kein sichtbares Banner im Test-Browser; manuell prüfen.' : 'Kein sichtbares Consent-Banner erkannt.'));
  let parity = 'unknown', parityEvidence = 'Beide Schaltflächen müssen sichtbar sein.';
  if (snapshot.banner && snapshot.accept && !snapshot.reject) {
    // Ablehnen muss auf derselben Ebene wie Akzeptieren angeboten werden; ein fehlender Button ist die stärkste Ungleichbehandlung.
    parity = 'fail';
    parityEvidence = `Erste Ebene: „${snapshot.accept.text}“ vorhanden, aber keine gleichwertige Ablehnen-Option erkannt. Ablehnen ist erst über weitere Schritte oder gar nicht möglich.`;
  } else if (snapshot.accept && snapshot.reject) {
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
  const granular = settings?.preselected?.length ? 'fail' : settings?.categoryCount || settings?.serviceCount ? 'pass' : 'unknown';
  checks.push(check('granularity', 'Granulare Auswahl ohne Vorauswahl', granular, settings && (settings.categoryCount || settings.serviceCount) ?
    `${settingsOpenedVia ? `Über „${settingsOpenedVia}“ erreichbar: ` : ''}${settings.categoryCount} Kategorie-Schalter und ${settings.serviceCount} Service-Schalter erkannt.${settings.preselected?.length ? ` Optionale Auswahl bereits aktiviert: ${settings.preselected.join(', ')}.` : ''}` :
    cmpUnobserved ? 'CMP-Einstellungen im Test-Browser nicht sichtbar.' : settingsProbeError ? `CMP-Einstellungen konnten technisch nicht gelesen werden: ${settingsProbeError}.` : interaction ? 'Keine granulare Auswahl in den geprüften Banner-Ansichten verifiziert; manuell prüfen.' : 'Interaktive Prüfung deaktiviert.'));
  const withdrawStatus = !interaction || !snapshot.banner ? 'unknown' : withdrawal?.worked ? 'pass' :
    withdrawal?.worked === false ? 'fail' : 'unknown';
  checks.push(check('withdrawal', 'Einwilligung einfach widerrufbar', withdrawStatus, withdrawal?.evidence || (withdrawalLink ? `Link „${withdrawalLink.text}“ ${withdrawalLink.clickable ? 'im Test-Browser anklickbar' : 'vorhanden, aber nicht frei anklickbar'}; Öffnung nach Zustimmung nicht geprüft.` : interaction ? 'Kein Einstellungslink nach Zustimmung verifiziert.' : 'Interaktive Prüfung deaktiviert.')));
  const consentMode = evaluateGoogleConsentMode({ initialState: initialConsentState, accept, initialRequests, acceptedRequests });
  checks.push(check('consentMode', 'Google Consent Mode genutzt und aktualisiert', consentMode.status, consentMode.evidence));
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
  let initialCookies = [];
  const attachNetwork = browser => {
    browser.on('Network.responseReceived', params => {
      if (params.type === 'Document' && params.frameId === browser.mainFrameId)
        documentStatus = params.response?.status || 0;
    });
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
      await cdp.switchContext();
      initialRequests.length = 0;
      acceptedRequests.length = 0;
      documentStatus = 0;
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
      await navigate(cdp, url, signal, 2800);
      snapshot = await inspectConsentLanding(cdp, signal);
    }
    phase = 'other';
    try {
      const shot = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 70, captureBeyondViewport: false });
      screenshot = `${randomUUID()}.jpg`;
      fs.writeFileSync(path.join(screenshotDir, screenshot), Buffer.from(shot.data, 'base64'));
    } catch (error) { noteScanException(cdp, 'Screenshot aufnehmen', error); }
    const challenge = challengeReason(snapshot, documentStatus);
    if (challenge) return { url, finalUrl: snapshot.finalUrl, title: snapshot.pageTitle, checkedAt: new Date().toISOString(), checks: [], screenshot, bannerText: '', status: 'blocked', error: challenge };
    initialCookies = await readCookies(cdp);
    let initialConsentState = null;
    try { initialConsentState = await evaluate(cdp, CONSENT_STATE_SCRIPT); }
    catch (error) { noteScanException(cdp, 'Consent Mode vor Entscheidung lesen', error); }
    let withdrawalLink = null;
    try { withdrawalLink = await evaluate(cdp, WITHDRAW_SCRIPT); }
    catch (error) { if (signal?.aborted) throw error; noteScanException(cdp, 'Widerrufslink finden', error); }
    let accept = null, reject = null, withdrawal = null, cookies = [];
    if (interaction && snapshot.banner) {
      stage = 'Akzeptieren testen';
      phase = 'accepted';
      try {
        accept = await actionTest(cdp, url, 'accept', signal, snapshot);
        if (accept.dismissed) {
          cookies = await readCookies(cdp);
          stage = 'Widerruf prüfen';
          withdrawal = await probeWithdrawal(cdp, signal, snapshot);
        }
      } catch (error) {
        if (signal?.aborted) throw error;
        noteScanException(cdp, 'Akzeptieren testen', error);
        accept = { worked: null, reason: `Erster Klicktest abgebrochen: ${error.message}.` };
      }
      phase = 'other';
      if (accept.worked !== true) {
        let retry;
        try { retry = await freshDecision(session, url, 'accept', signal); }
        catch (error) { if (signal?.aborted) throw error; noteScanException(cdp, 'Akzeptieren erneut testen', error); retry = { worked: null, reason: error.message }; }
        accept = decisionAfterRetry(accept, retry);
        if (retry.dismissed && retry.withdrawal) withdrawal = retry.withdrawal;
      }
      stage = 'Ablehnen testen';
      try { reject = await freshDecision(session, url, 'reject', signal); }
      catch (error) { if (signal?.aborted) throw error; noteScanException(cdp, 'Ablehnen testen', error); reject = { worked: null, reason: error.message }; }
      if (reject.worked !== true) {
        let retry;
        try { retry = await freshDecision(session, url, 'reject', signal); }
        catch (error) { if (signal?.aborted) throw error; noteScanException(cdp, 'Ablehnen erneut testen', error); retry = { worked: null, reason: error.message }; }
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
        if (label !== null && (!candidate || !await clickRect(cdp, candidate.rect, candidate.text))) continue;
        if (!current.banner) continue;
        let currentSettings = null, currentDisclosure = null;
        const probeSettings = async () => {
          for (let attempt = 0; attempt < 6; attempt++) {
            await delay(attempt ? 400 : 650, undefined, { signal });
            currentSettings = await evaluate(cdp, SETTINGS_SCRIPT);
            currentDisclosure = await evaluate(cdp, DISCLOSURE_SCRIPT);
            if (currentSettings?.categoryCount || currentSettings?.serviceCount || currentDisclosure?.target) break;
          }
          // CMP-Layer werden oft animiert eingeblendet; erst klicken, wenn das Ziel nicht mehr wandert.
          for (let attempt = 0; attempt < 5 && currentDisclosure?.target?.rect; attempt++) {
            await delay(300, undefined, { signal });
            const settled = await evaluate(cdp, DISCLOSURE_SCRIPT);
            const before = currentDisclosure.target.rect, after = settled?.target?.rect;
            currentDisclosure = settled || currentDisclosure;
            if (!after || Math.abs(before.x - after.x) < 2 && Math.abs(before.y - after.y) < 2) break;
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
          if (!await clickRect(cdp, target.rect, target.text)) break;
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
        if ((currentSettings?.categoryCount || 0) + (currentSettings?.serviceCount || 0) > (settings?.categoryCount || 0) + (settings?.serviceCount || 0) ||
            currentSettings?.preselected?.length && !settings?.preselected?.length) {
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
          noteScanException(cdp, 'CMP-Einstellungen prüfen', error);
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
      } catch (error) { noteScanException(cdp, `Rechtstext ${kind} prüfen`, error); legalViews[kind] = { status: 'unknown', evidence: `Seite konnte nicht geprüft werden: ${error.message}.` }; }
    }
    const rejectedRequests = reject?.postRequests || [];
    const checks = evaluateChecks({ snapshot, initialRequests, initialCookies, acceptedRequests, initialConsentState, rejectedRequests, rejectedCookies: reject?.postCookies || [], settings, settingsOpenedVia, settingsProbeError, disclosureProbe, legalViews, accept, reject, withdrawal, withdrawalLink, interaction });
    const summary = summarizeChecks(checks);
    return { url, finalUrl: snapshot.finalUrl, title: snapshot.pageTitle, checkedAt: new Date().toISOString(), checks,
      screenshot, bannerText: snapshot.bannerText || '', buttons: snapshot.buttons || [],
      diagnostics: { initialTrackingEndpoints: trackingEndpoints(initialRequests), initialTrackingScripts: trackingScriptLoads(initialRequests), initialAdRequests: advertisingEndpoints(initialRequests),
        thirdPartyHosts: thirdPartyHosts(initialRequests, snapshot.finalUrl),
        afterRejectTrackingEndpoints: trackingEndpoints(rejectedRequests), afterRejectAdRequests: advertisingEndpoints(rejectedRequests),
        googleConsentSignalsBefore: googleConsentSignals(initialRequests), googleConsentSignalsAfterReject: googleConsentSignals(rejectedRequests),
        afterRejectThirdPartyHosts: thirdPartyHosts(rejectedRequests, snapshot.finalUrl),
        observedProviders: [...new Set(acceptedRequests.map(providerFor).filter(Boolean).map(x => x.name))], observedCookieNames: cookies.map(x => x.name).slice(0, 80),
        initialTrackingCookies: trackingCookies(initialCookies), afterRejectTrackingCookies: trackingCookies(reject?.postCookies || []),
        browserWarnings: [...cdp.errors, ...(accept?.browserWarnings || []), ...(reject?.browserWarnings || [])], requestCount: initialRequests.length },
      score: summary.score, overallStatus: summary.overallStatus,
      status: 'complete' };
  } catch (error) {
    if (screenshot) { try { fs.unlinkSync(path.join(screenshotDir, screenshot)); } catch {} }
    throw new Error(`${stage}: ${error.message}`);
  }
  finally { await session.stop(); }
}

module.exports = { scanSite, browserPath, evaluateChecks, decisionAfterRetry, inspectAfterPageInteraction, probeWithdrawal, firedRequest, trackingEndpoints, trackingScriptLoads, advertisingEndpoints, thirdPartyHosts, trackingCookies, challengeReason, scripts: { inspect: INSPECT_SCRIPT, settings: SETTINGS_SCRIPT, disclosure: DISCLOSURE_SCRIPT, withdrawal: WITHDRAW_SCRIPT, consent: CONSENT_STATE_SCRIPT } };
