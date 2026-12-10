const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { evaluateChecks, decisionAfterRetry, inspectAfterPageInteraction, probeWithdrawal, firedRequest, trackingEndpoints, trackingScriptLoads, advertisingEndpoints, thirdPartyHosts, trackingCookies, challengeReason, scripts } = require('../src/scanner');

test('zweiter Ablehnungsversuch behält beobachtete Anfragen und Cookies aus beiden Versuchen', () => {
  const result = decisionAfterRetry({ worked: null, reason: 'unklar', postRequests: ['https://ads.example/a'],
    postCookies: [{ name: '_ga' }] }, { worked: true, reason: 'gespeichert', postRequests: ['https://ads.example/b'],
    postCookies: [{ name: '_fbp' }] });
  assert.equal(result.worked, true);
  assert.deepEqual(result.postRequests, ['https://ads.example/a', 'https://ads.example/b']);
  assert.deepEqual(result.postCookies.map(cookie => cookie.name), ['_ga', '_fbp']);
});
const { sameDecision, googleConsentSignals, observeGoogleConsentMode } = require('../src/consent-adapters');

test('CMP-Adapter vergleicht Entscheidungen statt wechselnder Consent-IDs', () => {
  assert.equal(sameDecision({ fingerprint: 'a', adapters: { cookiebot: { marketing: false, statistics: false } } },
    { fingerprint: 'b', adapters: { cookiebot: { marketing: false, statistics: false } } }), true);
  assert.equal(sameDecision({ fingerprint: 'a', adapters: { tcf: { 1: true, 7: true } } },
    { fingerprint: 'b', adapters: { tcf: { 1: false, 7: true } } }), false);
  assert.equal(sameDecision({ adapters: { cookiebot: { marketing: false }, googleConsentMode: { ad_storage: true } } },
    { adapters: { cookiebot: { marketing: false }, googleConsentMode: { ad_storage: false } } }), false);
  assert.deepEqual(googleConsentSignals(['https://www.google-analytics.com/g/collect?gcs=G100&gcd=11r1r1r1r5'])[0],
    { host: 'www.google-analytics.com', gcs: 'G100', gcd: '11r1r1r1r5', adStorage: 'denied', analyticsStorage: 'denied' });
  const tracker = evaluateChecks({ snapshot: { banner: true, element: { tag: 'DIV' }, finalUrl: 'https://example.de/' },
    initialRequests: ['https://www.google-analytics.com/g/collect?gcs=G100&gcd=11r1r1r1r5'], legalViews: {}, interaction: false })
    .find(check => check.id === 'trackers');
  assert.equal(tracker.status, 'fail');
  assert.match(tracker.evidence, /ad_storage denied, analytics_storage denied/);
  const gcdOnly = evaluateChecks({ snapshot: { banner: true, element: { tag: 'DIV' }, finalUrl: 'https://example.de/' },
    initialRequests: ['https://www.google-analytics.com/g/collect?gcd=11r1r1r1r5'], legalViews: {}, interaction: false })
    .find(check => check.id === 'trackers');
  assert.equal(gcdOnly.status, 'fail');
});

test('bekannte Tracking-Cookies vor Zustimmung und nach Ablehnung werden getrennt bewertet', () => {
  const snapshot = { banner: true, element: { tag: 'DIV' }, finalUrl: 'https://beispiel.de/' };
  const checks = evaluateChecks({ snapshot, initialRequests: [], initialCookies: [{ name: '_ga_ABC', domain: '.beispiel.de' }],
    rejectedRequests: [], rejectedCookies: [{ name: '_fbp', domain: '.beispiel.de' }, { name: 'CookieConsent', domain: '.beispiel.de' }],
    legalViews: {}, interaction: false });
  const tracker = checks.find(check => check.id === 'trackers');
  assert.equal(tracker.status, 'fail');
  assert.match(tracker.evidence, /Vor Zustimmung auffällig:[\s\S]*Google Analytics — Tracking-Cookie _ga_ABC/);
  assert.match(tracker.evidence, /Nach Ablehnen auffällig:[\s\S]*Meta\/Facebook — Tracking-Cookie _fbp/);
  assert.equal(trackingCookies([{ name: 'CookieConsent' }, { name: '_gid' }]).length, 1);
});

test('optionale Vorauswahl macht die granulare Auswahl auffällig', () => {
  const checks = evaluateChecks({ snapshot: { banner: true, element: { tag: 'DIV' }, finalUrl: 'https://beispiel.de/' },
    initialRequests: [], legalViews: {}, interaction: true,
    settings: { categoryCount: 2, serviceCount: 0, preselected: ['Marketing'] } });
  const selection = checks.find(check => check.id === 'granularity');
  assert.equal(selection.status, 'fail');
  assert.match(selection.evidence, /Optionale Auswahl bereits aktiviert: Marketing/);
});

test('Zeitlimit bei der Widerrufsprüfung verwirft nicht den gesamten Scan', async () => {
  const cdp = { send: async () => { throw new Error('Runtime.evaluate: Zeitüberschreitung'); } };
  const withdrawal = await probeWithdrawal(cdp);
  assert.equal(withdrawal.worked, null);
  assert.match(withdrawal.evidence, /Zeitüberschreitung/);
  await assert.rejects(probeWithdrawal(cdp, { aborted: true }), /Zeitüberschreitung/);
});

test('spät geladener Banner wird nach einem Scroll-Zeitlimit erneut erkannt', { timeout: 10000 }, async () => {
  let inspections = 0;
  const cdp = { send: async (method, params) => {
    if (method === 'Input.dispatchMouseEvent') throw new Error('Input.dispatchMouseEvent: Zeitüberschreitung');
    if (params.expression === scripts.inspect) return { result: { value: ++inspections > 3 ? { banner: true, element: { tag: 'DIV' } } : { banner: false } } };
    if (params.expression === 'document.documentElement.scrollHeight > innerHeight + 150') return { result: { value: true } };
    throw new Error(`Unerwartete Browser-Aktion: ${params.expression}`);
  } };
  const snapshot = await inspectAfterPageInteraction(cdp);
  assert.equal(snapshot.banner, true);
  assert.equal(snapshot.scrollInteractionFailed, undefined);
  assert.equal(inspections, 4);
});

test('eine zunächst leere Seite wird vor der Bannerbewertung weiter beobachtet', { timeout: 10000 }, async () => {
  let inspections = 0;
  const cdp = { send: async (_method, params) => {
    if (params.expression !== scripts.inspect) throw new Error('Die leere Seite darf noch nicht gescrollt werden.');
    inspections++;
    return { result: { value: inspections < 4 ? { banner: false, contentReady: false, pageText: '' } :
      { banner: true, element: { tag: 'DIV' } } } };
  } };
  const snapshot = await inspectAfterPageInteraction(cdp);
  assert.equal(snapshot.banner, true);
  assert.equal(inspections, 4);
  assert.match(challengeReason({ banner: false, contentReady: false, pageText: '' }, 200), /blieb.*leer/);
});

test('Browser-Skripte sind syntaktisch gültig', () => {
  for (const script of Object.values(scripts)) assert.doesNotThrow(() => new Function(script));
});

test('Data Layer liefert getrennte Consent-Mode-Standard- und Update-Befehle', async () => {
  const state = await vm.runInNewContext(scripts.consent, { window: { dataLayer: [
    ['consent', 'default', { ad_storage: 'denied', analytics_storage: 'denied' }],
    ['consent', 'update', { ad_storage: 'granted', analytics_storage: 'granted' }]
  ] }, document: { cookie: '' }, localStorage: { length: 0 }, sessionStorage: { length: 0 }, setTimeout });
  assert.equal(state.googleConsentHistory.defaultSeen, true);
  assert.equal(state.googleConsentHistory.updateSeen, true);
  assert.equal(state.googleConsentHistory.defaults.analytics_storage, false);
  assert.equal(state.googleConsentHistory.updates.analytics_storage, true);
});

test('geladene CMP ohne sichtbaren Dialog wird nicht als fehlender Banner bewertet', () => {
  const checks = evaluateChecks({ snapshot: { banner: false, cmpHint: true,
    cmpRuntime: { provider: 'Usercentrics', consentRequired: false }, finalUrl: 'https://www.miltenyibiotec.com/AT-en/' },
  initialRequests: [], legalViews: {}, interaction: false });
  const banner = checks.find(check => check.id === 'banner');
  assert.equal(banner.status, 'unknown');
  assert.match(banner.evidence, /belegt nicht, dass Besuchende keinen Banner sehen/);
  assert.equal(checks.find(check => check.id === 'trackers').status, 'unknown');
  const withAnalytics = evaluateChecks({ snapshot: { banner: false, cmpHint: true,
    finalUrl: 'https://www.miltenyibiotec.com/AT-en/' },
  initialRequests: ['https://www.google-analytics.com/g/collect?v=2'], legalViews: {}, interaction: false });
  assert.equal(withAnalytics.find(check => check.id === 'trackers').status, 'fail');
});

test('Zeitlimit in der interaktiven Prüfung macht abhängige Befunde unklar', () => {
  const button = { rect: { width: 130, height: 42 }, fontSize: 16, opacity: 1 };
  const checks = evaluateChecks({ snapshot: { banner: true, element: { tag: 'DIV' },
    accept: { ...button, text: 'Accept All' }, reject: { ...button, text: 'Deny' }, finalUrl: 'https://www.miltenyibiotec.com/AT-en/' },
  initialRequests: [], legalViews: {}, interaction: true,
  accept: { worked: null, reason: 'Zeitüberschreitung' }, reject: { worked: null, reason: 'Zeitüberschreitung' },
  settingsProbeError: 'Runtime.evaluate: Zeitüberschreitung' });
  assert.equal(checks.some(check => check.id === 'consentMode'), false);
  assert.match(checks.find(check => check.id === 'granularity').evidence, /Zeitüberschreitung/);
});

test('Tag-Manager-Laden zählt nicht als Tracking-Event, GA4 Collect schon', () => {
  assert.equal(firedRequest('https://www.googletagmanager.com/gtag/js?id=G-123'), null);
  assert.equal(firedRequest('https://www.google-analytics.com/g/collect?v=2'), 'Google Analytics');
  assert.equal(firedRequest('https://www.facebook.com/tr?id=123'), 'Meta/Facebook');
  assert.equal(firedRequest('https://www.google.de/pagead/1p-conversion/123'), 'Google Ads');
  assert.equal(firedRequest('https://analytics.tiktok.com/i18n/pixel/events.js'), null);
  assert.equal(firedRequest('https://analytics.tiktok.com/api/v2/pixel/act'), 'TikTok');
  assert.deepEqual(trackingEndpoints(['https://www.facebook.com/tr?id=123', 'https://www.facebook.com/tr?id=456']), [
    { provider: 'Meta/Facebook', endpoint: 'https://www.facebook.com/tr' }
  ]);
});

test('Google Publisher Tag Bibliotheken und Konfiguration sind keine Tracking-Anfragen', () => {
  const requests = [
    'https://securepubads.g.doubleclick.net/tag/js/gpt.js',
    'https://securepubads.g.doubleclick.net/pagead/managed/js/gpt/m202610200101/pubads_impl.js',
    'https://securepubads.g.doubleclick.net/pagead/ppub_config?ippd=www.galeria.de',
    'https://securepubads.g.doubleclick.net/pagead/managed/dict/m202610200101/gpt'
  ];
  assert.deepEqual(requests.map(firedRequest), [null, null, null, null]);
  assert.deepEqual(advertisingEndpoints(requests), []);
  const tracker = evaluateChecks({ snapshot: { banner: true, element: { tag: 'DIV' }, finalUrl: 'https://www.galeria.de/' },
    initialRequests: requests, legalViews: {}, interaction: false }).find(check => check.id === 'trackers');
  assert.equal(tracker.status, 'pass');
  assert.match(tracker.evidence, /Google Publisher Tag \(Ad Manager\) — Werbetechnik geladen/);
  assert.doesNotMatch(tracker.evidence, /Tracking-Anfrage/);
});

test('bekannte Analysedienste vor Zustimmung ergeben rot, auch wenn kein Event-Pfad erkannt wurde', () => {
  const requests = [
    'https://www.google-analytics.com/analytics.js',
    'https://www.clarity.ms/tag/example',
    'https://cdn.mouseflow.com/projects/example.js',
    'https://app.usercentrics.eu/browser-ui/latest/bundle.js'
  ];
  assert.ok(requests.every(request => firedRequest(request) === null));
  const tracker = evaluateChecks({ snapshot: { banner: true, element: { tag: 'DIV' }, finalUrl: 'https://www.schrack.at/' },
    initialRequests: requests, legalViews: {}, interaction: false }).find(check => check.id === 'trackers');
  assert.equal(tracker.status, 'fail');
  assert.match(tracker.evidence, /Google Analytics — Analyse-\/Werbedienst kontaktiert/);
  assert.match(tracker.evidence, /Microsoft Clarity — Analyse-\/Werbedienst kontaktiert/);
  assert.match(tracker.evidence, /Mouseflow — Analysedienst kontaktiert/);
  assert.match(tracker.evidence, /Usercentrics — Consent-Verwaltung/);
  assert.doesNotMatch(tracker.evidence, /manuell prüfen/);
});

test('bekannte Schrack-Dienste werden mit Namen statt als unbekannt ausgewiesen', () => {
  const hosts = ['data.my.permaleads.ch', 'cnstrc.com', 'poc-beacon.coveodemo.com', 'cdn-eu.algoliaradar.com',
    'cxppeur1rdrect01sa02cdn.blob.core.windows.net', 'image.schrackcdn.com', 'mobile.events.data.microsoft.com',
    'bzrcdn.openai.com'];
  const tracker = evaluateChecks({ snapshot: { banner: true, element: { tag: 'DIV' }, finalUrl: 'https://www.schrack.at/' },
    initialRequests: hosts.map(host => `https://${host}/resource`), legalViews: {}, interaction: false }).find(check => check.id === 'trackers');
  assert.equal(tracker.status, 'fail');
  for (const name of ['Permaleads', 'Constructor', 'Coveo', 'Algolia Radar', 'Microsoft Azure', 'Schrack-Medienserver', 'Microsoft-Telemetrie', 'OpenAI-CDN']) {
    assert.match(tracker.evidence, new RegExp(name));
  }
  assert.doesNotMatch(tracker.evidence, /Unbekannter Dienst|manuell prüfen/);
});

test('Google-Werbeanfrage bleibt unklar, Conversion-Tracking ist ein auffälliger Befund', () => {
  const adRequest = 'https://securepubads.g.doubleclick.net/gampad/ads?iu=%2F1234%2Fbeispiel';
  assert.equal(firedRequest(adRequest), null);
  assert.deepEqual(advertisingEndpoints([adRequest]), [{ provider: 'Google Ad Manager', endpoint: 'https://securepubads.g.doubleclick.net/gampad/ads' }]);
  const snapshot = { banner: true, element: { tag: 'DIV' }, finalUrl: 'https://www.galeria.de/' };
  const adCheck = evaluateChecks({ snapshot, initialRequests: [adRequest], legalViews: {}, interaction: false }).find(check => check.id === 'trackers');
  assert.equal(adCheck.status, 'unknown');
  assert.match(adCheck.evidence, /Google Ad Manager — Werbeanfrage/);
  const conversion = 'https://www.googleadservices.com/pagead/conversion/12345/';
  const conversionCheck = evaluateChecks({ snapshot, initialRequests: [conversion], legalViews: {}, interaction: false }).find(check => check.id === 'trackers');
  assert.equal(conversionCheck.status, 'fail');
  assert.match(conversionCheck.evidence, /Google Ads — Tracking-Anfrage/);
});

test('bekannte Marketing-Skripte werden als Skriptabrufe und nicht als Tracking-Events ausgewiesen', () => {
  const requests = [
    'https://bat.bing.com/bat.js',
    'https://static.klaviyo.com/onsite/js/ABC/klaviyo.js',
    'https://cdn.ablyft.com/s/85183267.js',
    'https://cdn.shopify.com/shopifycloud/shop-js/client.js',
    'https://fonts.googleapis.com/css?family=Roboto'
  ];
  assert.deepEqual(requests.map(firedRequest), [null, null, null, null, null]);
  assert.deepEqual(trackingScriptLoads(requests).map(item => item.provider), ['Microsoft Advertising UET', 'Klaviyo', 'ABlyft']);
  const checks = evaluateChecks({ snapshot: { banner: true, element: { tag: 'DIV' } }, initialRequests: requests,
    legalViews: {}, interaction: false });
  const tracker = checks.find(item => item.id === 'trackers');
  assert.equal(tracker.status, 'fail');
  assert.match(tracker.evidence, /Microsoft Advertising UET — Skript geladen/);
  assert.match(tracker.evidence, /Klaviyo — Skript geladen/);
  assert.match(tracker.evidence, /ABlyft — Skript geladen/);
  assert.doesNotMatch(tracker.evidence, /https?:\/\//);
  assert.match(tracker.evidence, /Event nicht belegt/);
});

test('Google Fonts ist rot; andere CDNs ergeben Hinweise; unbekannte Hosts bleiben unklar', () => {
  const requests = ['https://www.example.de/', 'https://cdn.example.de/app.js', 'https://fonts.googleapis.com/css2?family=Roboto'];
  assert.deepEqual(thirdPartyHosts(requests, 'https://www.example.de/'), ['fonts.googleapis.com']);
  const checks = evaluateChecks({ snapshot: { banner: true, element: { tag: 'DIV' }, finalUrl: 'https://www.example.de/' },
    initialRequests: requests, legalViews: {}, interaction: false });
  const tracker = checks.find(item => item.id === 'trackers');
  assert.equal(tracker.status, 'fail');
  assert.match(tracker.evidence, /Google Fonts — Google Fonts vor Einwilligung geladen/);
  const cdn = evaluateChecks({ snapshot: { banner: true, element: { tag: 'DIV' }, finalUrl: 'https://www.example.de/' },
    initialRequests: ['https://cdn.jsdelivr.net/npm/x.js'], legalViews: {}, interaction: false }).find(item => item.id === 'trackers');
  assert.equal(cdn.status, 'notice');
  const unknown = evaluateChecks({ snapshot: { banner: true, element: { tag: 'DIV' }, finalUrl: 'https://www.example.de/' },
    initialRequests: ['https://unknown.example.net/script.js'], legalViews: {}, interaction: false }).find(item => item.id === 'trackers');
  assert.equal(unknown.status, 'unknown');
  assert.match(unknown.evidence, /Unbekannter Dienst/);
  assert.deepEqual(thirdPartyHosts(['https://static.shop.example.co.uk/a.js', 'https://other.example.co.uk/b.js'],
    'https://www.example.co.uk/'), []);
});

test('Google Maps und Calendly vor Einwilligung sind auffällig, OneTrust nicht', () => {
  const checks = evaluateChecks({ snapshot: { banner: true, element: { tag: 'DIV' }, finalUrl: 'https://www.example.de/' },
    initialRequests: [
      'https://maps.googleapis.com/maps/api/js?key=test',
      'https://assets.calendly.com/assets/external/widget.js',
      'https://cdn.cookielaw.org/consent/example.js'
    ], legalViews: {}, interaction: false });
  const tracker = checks.find(item => item.id === 'trackers');
  assert.equal(tracker.status, 'fail');
  assert.match(tracker.evidence, /Google Maps — Kartendienst vor Einwilligung geladen/);
  assert.match(tracker.evidence, /Calendly — Terminbuchungsdienst vor Einwilligung geladen/);
  assert.match(tracker.evidence, /OneTrust — Consent-Verwaltung/);
  assert.doesNotMatch(tracker.evidence.split('Vor Zustimmung technisch beobachtet')[0], /OneTrust/);
});

test('Bot-Schutz wird als blockierter Scan statt als CMP-Verstoß erkannt', () => {
  assert.match(challengeReason({ banner: false, pageTitle: 'Human Verification' }, 200), /Zugriffsschutz/);
  assert.match(challengeReason({ banner: false, pageText: 'Lassen Sie uns prüfen, ob Sie ein Mensch sind' }, 200), /CAPTCHA/);
  assert.match(challengeReason({ banner: false, pageText: 'Wir prüfen, ob Ihre Verbindung zu GALERIA.de sicher ist.' }, 200), /Zugriffsschutz/);
  assert.equal(challengeReason({ banner: true, pageTitle: 'Human Verification' }, 200), '');
});

test('acht Kriterien trennen Auffälligkeit und manuelle Nachprüfung', () => {
  const button = { rect: { width: 150, height: 40 }, fontSize: 14, opacity: 1, background: 'rgb(50, 50, 200)' };
  const checks = evaluateChecks({
    snapshot: { banner: true, element: { tag: 'DIV', id: 'cookie-banner' }, accept: button,
      reject: { ...button, background: 'rgb(255, 255, 255)' }, settings: { text: 'Einstellungen' },
      bannerLegalLinks: [{ kind: 'imprint', clickable: true }, { kind: 'privacy', clickable: false }] },
    initialRequests: ['https://www.google-analytics.com/g/collect?v=2'],
    acceptedRequests: [], cookies: [], settings: { text: '', categoryCount: 2, serviceCount: 0 },
    legalViews: { imprint: { status: 'pass', evidence: 'ok' }, privacy: { status: 'unknown', evidence: 'offen' } },
    accept: { worked: true, reason: 'ok' }, reject: { worked: true, reason: 'ok' },
    withdrawal: { worked: true, evidence: 'ok' }, interaction: true
  });
  assert.equal(checks.length, 8);
  const status = Object.fromEntries(checks.map(c => [c.id, c.status]));
  assert.equal(status.trackers, 'fail');
  assert.equal(status.consentMode, undefined);
  assert.equal(status.parity, 'notice');
  assert.match(checks.find(c => c.id === 'parity').evidence, /optisch stärker hervorgehoben/);
  assert.equal(status.legalLinks, 'fail');
  assert.equal(status.legalViews, 'unknown');
  assert.equal(status.granularity, 'pass');
});

test('Button-Farben allein sind kein Fehler; klar schlechtere Lesbarkeit oder Größe bleiben rot', () => {
  const button = { rect: { width: 150, height: 40 }, fontSize: 14, opacity: 1,
    background: 'rgb(22, 45, 115)', color: 'rgb(255, 255, 255)' };
  const parity = reject => evaluateChecks({ snapshot: { banner: true, element: { tag: 'DIV' },
    accept: button, reject: { ...button, ...reject } }, initialRequests: [], legalViews: {}, interaction: false })
    .find(check => check.id === 'parity');
  assert.equal(parity({ background: 'rgb(255, 255, 255)', color: 'rgb(20, 30, 40)' }).status, 'notice');
  assert.equal(parity({ background: 'rgb(15, 70, 95)' }).status, 'pass');
  assert.equal(parity({ background: 'rgb(255, 255, 255)', color: 'rgb(245, 245, 245)' }).status, 'fail');
  assert.match(parity({ background: 'rgb(255, 255, 255)', color: 'rgb(245, 245, 245)' }).evidence, /deutlich schlechter lesbar/);
  assert.equal(parity({ rect: { width: 70, height: 35 } }).status, 'fail');
  const shorter = parity({ rect: { width: 150, height: 24 }, background: 'rgb(255, 255, 255)', color: 'rgb(22, 45, 115)' });
  assert.equal(shorter.status, 'fail');
  assert.match(shorter.evidence, /100 % Breite, 60 % Höhe, 60 % Fläche/);
});

test('CMP-Anfragen allein bleiben grün; GA-Collect vor Zustimmung ist rot', () => {
  const base = { snapshot: { banner: true, element: { tag: 'DIV' }, finalUrl: 'https://example.de/' }, legalViews: {}, interaction: false };
  const cmp = evaluateChecks({ ...base, initialRequests: ['https://app.usercentrics.eu/browser-ui/latest/bundle.js'] });
  assert.equal(cmp.find(check => check.id === 'trackers').status, 'pass');
  const analytics = evaluateChecks({ ...base, initialRequests: [
    'https://app.usercentrics.eu/browser-ui/latest/bundle.js',
    'https://www.google-analytics.com/g/collect?v=2&gcs=G100'
  ] });
  assert.equal(analytics.find(check => check.id === 'trackers').status, 'fail');
});

test('Consent Mode dokumentiert Signale ohne Bewertungsstatus', () => {
  const before = { googleConsentHistory: { defaultSeen: true, defaults: { ad_storage: false, analytics_storage: false } } };
  const accepted = { dismissed: true, consentState: { googleConsentHistory: { defaultSeen: true, updateSeen: true,
    updates: { ad_storage: true, analytics_storage: true } } } };
  const updated = observeGoogleConsentMode({ initialState: before, accept: accepted });
  assert.match(updated.evidence, /Standardzustand und Aktualisierung/);
  assert.equal(Object.hasOwn(updated, 'status'), false);
  assert.match(observeGoogleConsentMode({ initialState: { googleConsentHistory: { ...before.googleConsentHistory,
    updateSeen: true, updates: { ad_storage: true, analytics_storage: true } } }, accept: accepted }).evidence, /nicht beobachtet/);
  const requests = ['https://www.google-analytics.com/g/collect?gcs=G100'];
  assert.match(observeGoogleConsentMode({ initialRequests: requests, acceptedRequests: [
    'https://www.google-analytics.com/g/collect?gcs=G111'], accept: { dismissed: true } }).evidence, /denied zu granted/);
  assert.match(observeGoogleConsentMode({ initialRequests: requests, accept: { dismissed: true } }).evidence, /nicht nachgewiesen/);
  assert.match(observeGoogleConsentMode({ initialRequests: [
    'https://www.google-analytics.com/g/collect?gcd=11r1r1r1r5'], accept: { dismissed: true } }).evidence, /verwertbares gcs-Signal/);
  assert.match(observeGoogleConsentMode({ initialRequests: [
    'https://www.google-analytics.com/g/collect?gcs=G111'] }).evidence, /Vor der Entscheidung/);
  assert.match(observeGoogleConsentMode({ initialRequests: ['https://app.usercentrics.eu/browser-ui/latest/bundle.js'] }).evidence, /nicht erfasst/);
});

test('Fehlender Widerrufslink nach dem Akzeptieren ist nicht erfüllt', () => {
  const checks = evaluateChecks({ snapshot: { banner: true, element: { tag: 'DIV' } }, initialRequests: [],
    legalViews: {}, accept: { worked: null, reason: 'Banner verschwindet; Speicherung nicht verifizierbar.' },
    withdrawal: { worked: false, evidence: 'Kein Widerrufslink oder Sticky-Button gefunden.' }, interaction: true });
  assert.equal(checks.find(check => check.id === 'withdrawal').status, 'fail');
});

test('Footer-Links zählen nicht als Banner-Links; vorhandene CMP-Listen hängen nicht von beobachteten Requests ab', () => {
  const checks = evaluateChecks({
    snapshot: { banner: true, element: { tag: 'DIV' }, legalLinks: [
      { kind: 'imprint', clickable: true }, { kind: 'privacy', clickable: true }
    ], bannerLegalLinks: [{ kind: 'privacy', clickable: true }] },
    initialRequests: [], settings: null, disclosureProbe: { panelFound: true, serviceCount: 3, cookieCount: 12 },
    legalViews: { imprint: { status: 'pass' }, privacy: { status: 'pass' } }, interaction: false
  });
  assert.equal(checks.find(c => c.id === 'legalLinks').status, 'fail');
  assert.equal(checks.find(c => c.id === 'disclosure').status, 'pass');
});

test('nicht geladenes CMP lässt offene Befunde unklar, eindeutige Tracking-Anfrage bleibt rot', () => {
  const checks = evaluateChecks({
    snapshot: { banner: false, cmpHint: true, frameHint: false, finalUrl: 'https://example.org', legalLinks: [
      { kind: 'imprint', clickable: true }, { kind: 'privacy', clickable: true }
    ] },
    initialRequests: ['https://analytics.tiktok.com/api/v2/pixel'], acceptedRequests: [],
    cookies: [], settings: null, accept: null, reject: null, withdrawal: null,
    withdrawalLink: { text: 'Cookie Einstellungen', clickable: true },
    legalViews: { imprint: { status: 'pass', evidence: 'geladen' }, privacy: { status: 'pass', evidence: 'geladen' } },
    interaction: true
  });
  assert.equal(checks.find(check => check.id === 'trackers').status, 'fail');
  assert.ok(checks.filter(check => check.id !== 'trackers').every(check => check.status === 'unknown'));
  assert.match(checks.find(check => check.id === 'withdrawal').evidence, /Cookie Einstellungen/);
  assert.match(checks.find(check => check.id === 'trackers').evidence, /TikTok — Tracking-Anfrage/);
});

test('Drittanbieter-Ausgabe listet alle erkannten Dienste ohne Quelladressen', () => {
  const requests = [
    'https://www.google-analytics.com/g/collect?v=2',
    'https://www.facebook.com/tr?id=123',
    'https://www.googleadservices.com/pagead/conversion/1/',
    'https://bat.bing.com/bat.js',
    'https://static.klaviyo.com/onsite/js/ABC/klaviyo.js',
    'https://cdn.ablyft.com/s/85183267.js',
    'https://collector.api.adtribute.io/client.js'
  ];
  const tracker = evaluateChecks({ snapshot: { banner: true, element: { tag: 'DIV' }, finalUrl: 'https://example.org' },
    initialRequests: requests, legalViews: {}, interaction: false }).find(check => check.id === 'trackers');
  assert.equal(tracker.status, 'fail');
  for (const name of ['Google Analytics', 'Meta/Facebook', 'Google Ads', 'Microsoft Advertising UET', 'Klaviyo', 'ABlyft', 'Adtribute']) {
    assert.ok(tracker.evidence.includes(`• ${name} —`));
  }
  assert.doesNotMatch(tracker.evidence, /https?:\/\/|\.com\//);
});

test('CMP und Tag-Manager werden ausgewiesen, aber ohne Tracking-Signal nicht rot bewertet', () => {
  const tracker = evaluateChecks({
    snapshot: { banner: true, element: { tag: 'DIV' }, finalUrl: 'https://www.bfi.wien/' },
    initialRequests: [
      'https://consent.cookiebot.com/uc.js',
      'https://consentcdn.cookiebot.com/sdk/bc.js',
      'https://www.googletagmanager.com/gtm.js?id=GTM-TEST'
    ], legalViews: {}, interaction: false
  }).find(check => check.id === 'trackers');
  assert.equal(tracker.status, 'pass');
  assert.match(tracker.evidence, /Cookiebot \(Usercentrics\) — Consent-Verwaltung/);
  assert.match(tracker.evidence, /Google Tag Manager — Tag-Manager geladen/);
  assert.equal((tracker.evidence.match(/Cookiebot \(Usercentrics\)/g) || []).length, 1);
  assert.doesNotMatch(tracker.evidence, /https?:\/\//);
});

test('CMP-Verbindungen bleiben informative Dienste; Werbeanfrage nach Ablehnen ist auffällig', () => {
  const snapshot = { banner: true, element: { tag: 'DIV' }, finalUrl: 'https://galeria.de/' };
  const initial = ['https://web.cmp.usercentrics.eu/ui.js', 'https://cdn.cookielaw.org/consent/abc.js'];
  const withoutAds = evaluateChecks({ snapshot, initialRequests: initial, rejectedRequests: [], legalViews: {}, interaction: true })
    .find(check => check.id === 'trackers');
  assert.equal(withoutAds.status, 'pass');
  assert.match(withoutAds.evidence, /Usercentrics — Consent-Verwaltung/);
  assert.match(withoutAds.evidence, /OneTrust — Consent-Verwaltung/);
  assert.match(withoutAds.evidence, /nicht als Auffälligkeit bewertet/);

  const afterReject = evaluateChecks({ snapshot, initialRequests: initial,
    rejectedRequests: ['https://securepubads.g.doubleclick.net/gampad/ads?iu=123'], legalViews: {}, interaction: true })
    .find(check => check.id === 'trackers');
  assert.equal(afterReject.status, 'fail');
  assert.match(afterReject.evidence, /Nach Ablehnen auffällig/);
  assert.match(afterReject.evidence, /Google Ad Manager — Werbeanfrage nach Ablehnung/);
  assert.doesNotMatch(afterReject.evidence, /https?:\/\//);
});

test('fehlende Ablehnen-Option auf erster Ebene ist bei den Buttons rot', () => {
  const button = { text: 'Alle akzeptieren', rect: { width: 130, height: 42 }, fontSize: 16, opacity: 1 };
  const parity = snapshot => evaluateChecks({ snapshot: { element: { tag: 'DIV' }, finalUrl: 'https://www.example.de/', ...snapshot },
    initialRequests: [], legalViews: {}, interaction: false }).find(check => check.id === 'parity');
  const missing = parity({ banner: true, accept: button, reject: null });
  assert.equal(missing.status, 'fail');
  assert.match(missing.evidence, /„Alle akzeptieren“ vorhanden, aber keine gleichwertige Ablehnen-Option/);
  assert.equal(parity({ banner: false, cmpHint: true, accept: null, reject: null }).status, 'unknown');
  assert.equal(parity({ banner: true, accept: null, reject: null }).status, 'unknown');
});

test('weitere deutsche Ablehnen-Beschriftungen werden erkannt', () => {
  const source = scripts.inspect.match(/const reject = largest\(buttonData\.filter\(b => \/(.+?)\/i\.test\(b\.text\)/)?.[1];
  assert.ok(source, 'Ablehnen-Muster im Inspect-Skript nicht gefunden');
  const rejectPattern = new RegExp(source, 'i');
  for (const label of ['Verweigern', 'Alle verweigern', 'Nicht zustimmen', 'Nicht einverstanden', 'Nur technisch notwendige', 'Weiter ohne Einwilligung']) {
    assert.ok(rejectPattern.test(label), label);
  }
});

test('Consent Mode ohne Google-Messdienste bleibt reine Beobachtung', () => {
  const consentMode = accept => observeGoogleConsentMode({
    initialRequests: ['https://fonts.googleapis.com/css2?family=Roboto'], acceptedRequests: ['https://www.example.de/app.js'],
    accept });
  const tested = consentMode({ worked: true, dismissed: true, reason: 'ok' });
  assert.equal(Object.hasOwn(tested, 'status'), false);
  assert.match(tested.evidence, /Keine Google-Messdienste/);
  assert.match(consentMode({ worked: null, reason: 'Zeitüberschreitung' }).evidence, /nicht erfasst/);
  // Usercentrics sendet nach der Zustimmung ein Update mit lauter false, obwohl keine Google-Tags eingebunden sind (emilfreydigital.ch).
  assert.match(consentMode({ worked: true, dismissed: true, reason: 'ok', consentState: { googleConsentHistory: {
    defaultSeen: false, updateSeen: true, updates: { ad_storage: false, analytics_storage: false } } } }).evidence, /Keine Google-Messdienste/);
});
