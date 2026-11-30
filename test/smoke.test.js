const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { scanSite, browserPath } = require('../src/scanner');

test('Usercentrics-Dialog: Accept All, Deny und Privacy settings im Footer',
  { skip: !browserPath() || process.env.RUN_BROWSER_SMOKE !== '1', timeout: 120000 }, async () => {
    const page = `<!doctype html><html lang="en"><head><title>Consent example</title><style>
      body{min-height:1300px;font:16px Arial}main{min-height:650px}footer{margin-top:250px}
      #uc-center-container{position:fixed;top:20%;left:28%;width:44%;padding:24px;background:white;box-shadow:0 0 0 100vmax #0008;z-index:20}
      button{padding:12px 22px;margin:6px}
    </style></head><body><main><h1>Research products</h1><p>This page has enough visible content to verify the consent controls in the automated browser and to keep the page fully rendered during every new visit.</p></main>
      <footer><button id="reopen">Privacy settings</button><a href="/impressum">Legal notes</a> <a href="/datenschutz">Privacy Statement</a></footer>
      <div id="usercentrics-root"></div><template id="cmp-template"><style>
        #uc-center-container{position:fixed;top:20%;left:28%;width:44%;padding:24px;background:white;box-shadow:0 0 0 100vmax #0008;z-index:20}
        button{padding:12px 22px;margin:6px}
      </style><div id="uc-center-container" role="dialog"><h2>Privacy Settings</h2>
        <p>We use cookies and similar technologies. Please choose your consent preferences.</p>
        <a href="/impressum">Legal notes</a> <a href="/datenschutz">Privacy Statement</a>
        <button id="deny">Deny</button><button id="accept">Accept All</button>
      </div></template><script>
      const root=document.getElementById('usercentrics-root').attachShadow({mode:'open'});
      root.append(document.getElementById('cmp-template').content.cloneNode(true));
      const dialog=root.querySelector('#uc-center-container');
      function update(){dialog.style.display='none'}
      for(const id of ['accept','deny'])root.getElementById(id).onclick=()=>{localStorage.setItem('choice',id);update()};
      document.getElementById('reopen').onclick=()=>{dialog.style.display='block'};update();
      </script></body></html>`;
    const server = http.createServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(page); });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const result = await scanSite(`http://127.0.0.1:${server.address().port}`, { interaction: true });
      const checks = Object.fromEntries(result.checks.map(check => [check.id, check]));
      assert.equal(checks.banner.status, 'pass');
      assert.match(checks.banner.evidence, /Privacy settings/);
      assert.equal(checks.buttons.status, 'pass', checks.buttons.evidence);
      assert.equal(checks.withdrawal.status, 'pass', checks.withdrawal.evidence);
      assert.match(checks.withdrawal.evidence, /Privacy settings/);
    } finally { await new Promise(resolve => server.close(resolve)); }
  });

const html = `<!doctype html><html lang="de"><head><meta charset="utf-8"><title>Testseite</title><style>
body{min-height:2000px;font-family:Arial;margin:0;padding:30px}footer{margin-top:1200px}.cmp{position:fixed;bottom:0;left:0;width:100%;background:#fff;padding:20px;box-shadow:0 -3px 20px #888;z-index:20}.cmp button{background:#263ea1;color:white;border:0;padding:12px 20px;font-size:14px;margin:5px}.settings{display:none;position:fixed;top:25%;left:30%;background:#fff;box-shadow:0 0 0 100vmax #0007;padding:20px;z-index:30}.settings.visible{display:block}.settings label{display:block;margin:15px}
</style></head><body><h1>Testseite</h1><main><p>Dies ist ein sichtbarer längerer Testtext für die Prüfung der Rechtstexte.</p></main><footer><a href="/impressum">Impressum</a> <a href="/datenschutz">Datenschutz</a> <button id="withdraw" style="display:none">Datenschutzeinstellungen</button></footer><div class="cmp" id="cookie-banner"><strong>Cookie Consent Banner</strong><p>Wir verwenden Cookies und fragen nach Ihrer Einwilligung.</p><button id="accept">Alle akzeptieren</button><button id="reject">Alle ablehnen</button><button id="settings">Einstellungen</button><a href="/impressum">Impressum</a><a href="/datenschutz">Datenschutz</a></div><div class="settings" id="cookie-settings"><h2>Cookie Einstellungen</h2><label><input type="checkbox"> Statistik</label><label><input type="checkbox"> Marketing</label><dl><dt>demo_analytics</dt><dd>Anbieter: <a href="/datenschutz">Demo Service</a></dd></dl><button id="close">Schließen</button></div><script>
const banner=document.getElementById('cookie-banner'), panel=document.getElementById('cookie-settings'), withdraw=document.getElementById('withdraw');
function update(){const consent=localStorage.getItem('choice');if(consent)banner.remove();else banner.style.display='block';withdraw.style.display=consent?'inline-block':'none'}
document.getElementById('accept').onclick=()=>{localStorage.setItem('choice','accept');document.cookie='demo_analytics=1; Path=/; SameSite=Lax';update()};
document.getElementById('reject').onclick=()=>{localStorage.setItem('choice','reject');update()};
document.getElementById('settings').onclick=()=>panel.classList.add('visible');
document.getElementById('close').onclick=()=>panel.classList.remove('visible');
withdraw.onclick=()=>panel.classList.add('visible');update();
</script></body></html>`;

test('lokaler Browser-Scan prüft Interaktion und Rechtstexte', { skip: !browserPath() || process.env.RUN_BROWSER_SMOKE !== '1', timeout: 90000 }, async () => {
  const server = http.createServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(html); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const result = await scanSite(`http://127.0.0.1:${server.address().port}`, { interaction: true });
    if (process.env.CMP_DEBUG) console.log(JSON.stringify(result.checks, null, 2));
    const status = Object.fromEntries(result.checks.map(c => [c.id, c.status]));
    assert.equal(result.checks.length, 9);
    assert.equal(status.banner, 'pass');
    assert.equal(status.buttons, 'pass');
    assert.equal(status.disclosure, 'pass');
    assert.equal(status.legalLinks, 'pass');
    assert.equal(status.legalViews, 'pass');
    assert.equal(status.granularity, 'pass');
    assert.equal(status.withdrawal, 'pass');
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('nach Zustimmung öffnet ein Footer-Link Cookies die CMP', { skip: !browserPath() || process.env.RUN_BROWSER_SMOKE !== '1', timeout: 90000 }, async () => {
  const page = `<!doctype html><html lang="de"><head><title>Footer Cookies</title><style>
    body{min-height:2400px;font:14px Arial}footer{position:absolute;top:2300px}
    #cookie-banner{position:fixed;inset:20% 25%;background:#fff;padding:24px;z-index:10;box-shadow:0 0 0 100vmax #0008}
    button{padding:12px;margin:8px}
  </style></head><body><main><h1>Beispiel</h1></main><footer id="site-footer"><a id="withdraw" href="#cookie-banner">Cookies</a></footer>
    <div id="cookie-banner" role="dialog"><h2>Cookie-Einwilligung</h2><p>Bitte entscheide über Cookies und Dienste.</p>
      <button id="accept">Alle akzeptieren</button><button id="reject">Alle ablehnen</button></div><script>
    const banner=document.querySelector('#cookie-banner');
    function update(){banner.style.display=localStorage.getItem('choice')?'none':'block'}
    document.querySelector('#accept').onclick=()=>{localStorage.setItem('choice','accept');update()};
    document.querySelector('#reject').onclick=()=>{localStorage.setItem('choice','reject');update()};
    document.querySelector('#withdraw').onclick=event=>{event.preventDefault();banner.style.display='block'};update();
  </script></body></html>`;
  const server = http.createServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(page); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const result = await scanSite(`http://127.0.0.1:${server.address().port}`, { interaction: true });
    const withdrawal = result.checks.find(check => check.id === 'withdrawal');
    assert.equal(withdrawal.status, 'pass', withdrawal.evidence);
    assert.match(withdrawal.evidence, /Cookies.*öffnet die Consent-Einstellungen/);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('Designvergleich verwendet die großen Entscheidungsbuttons statt gleichnamiger Textlinks', { skip: !browserPath() || process.env.RUN_BROWSER_SMOKE !== '1', timeout: 45000 }, async () => {
  const page = `<!doctype html><html lang="de"><head><title>Button-Auswahl</title><style>
    .cookie-banner{position:fixed;inset:15% 25%;background:#f3f3f3;padding:24px}
    .choice{display:block;width:100%;height:48px;margin-top:12px;border:0;font-size:16px;color:#fff}
    #accept{background:#244ca7}#reject{background:#b0b0b0}
  </style></head><body><div class="cookie-banner" role="dialog"><h2>Cookie-Einwilligung</h2><p>Bitte entscheiden Sie über die Cookies.</p>
    <a href="#accept">Alle akzeptieren</a> <a href="#reject">Alle ablehnen</a>
    <button class="choice" id="accept">Alle akzeptieren</button><button class="choice" id="reject">Alle ablehnen</button>
  </div></body></html>`;
  const server = http.createServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(page); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const result = await scanSite(`http://127.0.0.1:${server.address().port}`, { interaction: false });
    const parity = result.checks.find(check => check.id === 'parity');
    assert.equal(parity.status, 'fail', parity.evidence);
    assert.match(parity.evidence, /100 % Fläche/);
    assert.match(parity.evidence, /schlechter lesbar/);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('Settings zeigt Kategorien und Services; Manage Cookies öffnet CMP trotz schließbarer Leiste', { skip: !browserPath() || process.env.RUN_BROWSER_SMOKE !== '1', timeout: 90000 }, async () => {
  const page = `<!doctype html><html lang="en"><head><title>Custom Consent Manager</title><style>
    body{height:3000px;margin:0;font:14px Arial}footer{position:absolute;top:2930px;left:25px}
    #cookie-banner{position:fixed;top:20%;left:30%;width:40%;padding:20px;background:#fff;box-shadow:0 0 0 100vmax #0008;z-index:20}
    #cookie-banner button{padding:12px;margin:4px}#manager{display:none;position:fixed;inset:15% 28%;padding:20px;background:#fff;z-index:25}
    #manager button{padding:10px}.optional{display:none}#overlay{display:none;position:fixed;bottom:0;left:0;right:0;height:220px;background:#eee;z-index:10}
    #sticky-close{position:absolute;right:15px;top:15px;width:40px;height:40px}
  </style></head><body><main><h1>Example</h1></main>
    <footer><a href="/legal-details">Legal Details</a> <button id="manage">Manage Cookies</button></footer>
    <div id="cookie-banner" role="dialog"><h2>Cookie Consent</h2><p>We use cookies and ask for your choice.</p>
      <a href="/datenschutz">Data Privacy Policy</a><button id="accept">OK</button><button id="reject">Only necessary cookies</button><button id="settings">Settings</button></div>
    <div id="manager" class="wt-consent-manager"><h2>Cookie Settings</h2>
      <button id="required-tab" class="consent-type-button active">Required</button><button id="analytics-tab" class="consent-type-button">Analytics</button>
      <div id="required"><label><input type="checkbox" name="wt-consent-party-0" disabled> Example Service</label></div>
      <div class="optional" id="analytics"><label><input type="checkbox" name="wt-check-all-1"> Activate all</label>
        <label><input type="checkbox" name="wt-consent-party-1"> Google Analytics</label></div><button>Save settings</button></div>
    <div id="overlay"><p>A language hint covers the footer.</p><button id="sticky-close" aria-label="Close">×</button></div><script>
      const banner=document.querySelector('#cookie-banner'),manager=document.querySelector('#manager'),overlay=document.querySelector('#overlay');
      function update(){const chosen=!!localStorage.getItem('choice');banner.style.display=chosen?'none':'block';manager.style.display='none';overlay.style.display=chosen?'block':'none'}
      document.querySelector('#accept').onclick=()=>{localStorage.setItem('choice','accept');update()};
      document.querySelector('#reject').onclick=()=>{localStorage.setItem('choice','reject');update()};
      document.querySelector('#settings').onclick=()=>manager.style.display='block';
      document.querySelector('#analytics-tab').onclick=()=>{document.querySelector('#required-tab').classList.remove('active');document.querySelector('#analytics-tab').classList.add('active');document.querySelector('#required').style.display='none';document.querySelector('#analytics').style.display='block'};
      document.querySelector('#sticky-close').onclick=()=>overlay.style.display='none';
      document.querySelector('#manage').onclick=()=>{overlay.style.display='none';banner.style.display='block'};update();
    </script></body></html>`;
  const server = http.createServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(page); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const result = await scanSite(`http://127.0.0.1:${server.address().port}`, { interaction: true });
    const checks = Object.fromEntries(result.checks.map(check => [check.id, check]));
    assert.equal(checks.buttons.status, 'pass', checks.buttons.evidence);
    assert.equal(checks.disclosure.status, 'pass', checks.disclosure.evidence);
    assert.equal(checks.granularity.status, 'pass', checks.granularity.evidence);
    assert.equal(checks.withdrawal.status, 'pass', checks.withdrawal.evidence);
    assert.match(checks.legalLinks.evidence, /Impressum fehlt oder nicht anklickbar; Datenschutz anklickbar/);
    assert.equal(checks.legalViews.status, 'fail', checks.legalViews.evidence);
    assert.match(checks.legalViews.evidence, /Kein Impressums-Link auf der geprüften Seite gefunden/);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('eine Navigation mit Datenschutz- und Tracking-Text ist kein Cookie-Banner', { skip: !browserPath() || process.env.RUN_BROWSER_SMOKE !== '1', timeout: 45000 }, async () => {
  const navigationHtml = `<!doctype html><html lang="de"><head><title>Normale Navigation</title><style>header{position:sticky;top:0;background:white}header button{padding:18px}body{min-height:1300px}</style></head><body><header id="site-header"><button>Kompetenzen</button><button>Leistungen</button><a href="/datenschutz">Datenschutz</a><p>Conversion Tracking und Marketing Intelligence sind unsere Leistungen.</p></header><main><h1>Startseite</h1></main></body></html>`;
  const server = http.createServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(navigationHtml); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const result = await scanSite(`http://127.0.0.1:${server.address().port}`, { interaction: false });
    assert.equal(result.checks.find(check => check.id === 'banner').status, 'fail');
    assert.equal(result.bannerText, '');
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('Banner erscheint erst nach Scrollen und der vollständige Dialog wird geprüft', { skip: !browserPath() || process.env.RUN_BROWSER_SMOKE !== '1', timeout: 90000 }, async () => {
  const page = `<!doctype html><html lang="de"><head><title>Scroll-Banner</title><style>
    body{min-height:2400px}.brlbs-cmpnt-dialog{display:none;position:fixed;top:12%;left:30%;width:40%;padding:20px;background:white;z-index:20;box-shadow:0 0 0 100vmax #0008}
    .brlbs-cmpnt-dialog button{padding:10px;margin:5px}.brlbs-cmpnt-consent-list{margin:20px 0}
  </style></head><body><main><h1>Inhalt</h1></main><div class="brlbs-cmpnt-dialog"><h2>Datenschutz-Präferenz</h2><p>Wir verwenden Cookies und bitten um Ihre Einwilligung.</p>
    <ul class="brlbs-cmpnt-consent-list"><li>Statistiken <button>on</button></li><li>Marketing <button>on</button></li></ul>
    <button id="accept">Ich akzeptiere alle</button><button id="reject">Nur essenzielle Cookies akzeptieren</button>
    <a href="/impressum">Impressum</a><a href="/datenschutz">Datenschutz</a></div>
  <script>const dialog=document.querySelector('.brlbs-cmpnt-dialog');function update(){dialog.style.display=scrollY>350&&!localStorage.getItem('choice')?'block':'none'}
    addEventListener('scroll',update);document.querySelector('#accept').onclick=()=>{localStorage.setItem('choice','accept');update()};
    document.querySelector('#reject').onclick=()=>{localStorage.setItem('choice','reject');update()};update();</script></body></html>`;
  const server = http.createServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(page); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const result = await scanSite(`http://127.0.0.1:${server.address().port}`, { interaction: true });
    const checks = Object.fromEntries(result.checks.map(check => [check.id, check]));
    assert.equal(checks.banner.status, 'pass');
    assert.match(checks.banner.evidence, /nach Scrollen/);
    assert.equal(checks.buttons.status, 'pass');
    assert.equal(checks.parity.status, 'pass');
    assert.equal(checks.legalLinks.status, 'pass');
    assert.match(result.bannerText, /Datenschutz-Präferenz/);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('Borlabs-Service-Tab und aufklappbare Cookie-Details werden erkannt', { skip: !browserPath() || process.env.RUN_BROWSER_SMOKE !== '1', timeout: 90000 }, async () => {
  const page = `<!doctype html><html lang="de"><head><title>Borlabs-Listen</title><style>
    body{min-height:1500px}.brlbs-cmpnt-dialog{position:fixed;inset:10% 25%;background:white;padding:20px;z-index:20}.brlbs-cmpnt-dialog-details,.services,.service-info{display:none}
    .brlbs-cmpnt-dialog-details.open,.services.open,.service-info.open{display:block}.brlbs-cmpnt-dialog button,.brlbs-cmpnt-dialog a[role="button"]{padding:12px}
  </style></head><body><div class="brlbs-cmpnt-dialog"><h2>Datenschutz-Präferenz</h2><p>Wir verwenden Cookies und bitten um Ihre Einwilligung.</p>
    <button id="accept">Ich akzeptiere alle</button><button id="reject">Nur essenzielle Cookies akzeptieren</button>
    <button id="preferences">Individuelle Datenschutz-Präferenzen</button>
    <div class="brlbs-cmpnt-dialog-details"><h3>Datenschutz-Präferenz</h3><div class="brlbs-cmpnt-tab-bar">
      <button class="brlbs-cmpnt-tab brlbs-cmpnt-tab-active">Service-Gruppen</button><button id="services-tab" class="brlbs-cmpnt-tab brlbs-cmpnt-tab-inactive">Services</button>
    </div><div class="services"><article data-borlabs-service-id="example"><h2>Beispiel Service</h2><a class="brlbs-cmpnt-accordion-toggle" role="button" tabindex="0">Informationen anzeigen</a>
      <div class="service-info"><dl><div><dt>Name:</dt><dd>example_cookie</dd></div></dl></div></article></div></div>
  </div><script>
    document.querySelector('#preferences').onclick=()=>document.querySelector('.brlbs-cmpnt-dialog-details').classList.add('open');
    document.querySelector('#services-tab').onclick=()=>{document.querySelector('#services-tab').classList.replace('brlbs-cmpnt-tab-inactive','brlbs-cmpnt-tab-active');document.querySelector('.services').classList.add('open')};
    document.querySelector('.brlbs-cmpnt-accordion-toggle').onclick=()=>{document.querySelector('.service-info').classList.add('open');document.querySelector('.brlbs-cmpnt-accordion-toggle').textContent='Informationen ausblenden'};
    document.querySelector('#accept').onclick=()=>{localStorage.setItem('choice','accept');document.querySelector('.brlbs-cmpnt-dialog').remove()};
    document.querySelector('#reject').onclick=()=>{localStorage.setItem('choice','reject');document.querySelector('.brlbs-cmpnt-dialog').remove()};
  </script></body></html>`;
  const server = http.createServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(page); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const result = await scanSite(`http://127.0.0.1:${server.address().port}`, { interaction: true });
    const disclosure = result.checks.find(check => check.id === 'disclosure');
    assert.equal(disclosure.status, 'pass');
    assert.match(disclosure.evidence, /Cookie-Namen mit 1 Eintrag.*Services mit 1 Eintrag/);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('TCF-Anbieterliste und Zweckliste in getrennten Usercentrics-Ansichten werden erkannt', { skip: !browserPath() || process.env.RUN_BROWSER_SMOKE !== '1', timeout: 90000 }, async () => {
  const page = `<!doctype html><html lang="de"><head><title>TCF-Listen</title><style>
    body{font-family:Arial}.cmp{position:fixed;inset:12% 28%;background:#fff;padding:24px;box-shadow:0 0 0 100vmax #0008}
    button,[role="tab"]{padding:12px;cursor:pointer}.uc-expandable-card{padding:10px;margin:8px}
  </style></head><body><main>Testseite</main><div id="cmp-host"></div><script>
    const root=document.querySelector('#cmp-host').attachShadow({mode:'open'});
    root.innerHTML='<div class="cmp" role="dialog"><h2>Privatsphäre-Informationen</h2><p>Wir verwenden Cookies und bitten um Einwilligung.</p><button id="accept">Alle akzeptieren</button><button id="reject">Alle ablehnen</button><button id="open">Anbieterliste</button><div id="details" hidden><div id="uc-tabs-header" role="tablist"><div id="vendors-tab-button" role="tab" aria-selected="true">Anbieter</div><div id="purposes-tab-button" role="tab" aria-selected="false">Verarbeitungszwecke</div></div><div id="vendorsPanel"><div id="iab-vendor-1" class="uc-expandable-card"><div class="uc-card-title">Testanbieter A</div></div><div id="non-iab-vendor-2" class="uc-expandable-card"><div class="uc-card-title">Testanbieter B</div></div></div><div id="purposesPanel" hidden><div id="purpose-1" class="uc-expandable-card"><div class="uc-card-title">Zugriff auf Endgerät</div></div><div id="special-purpose-2" class="uc-expandable-card"><div class="uc-card-title">Sicherheit</div></div></div></div></div>';
    if(localStorage.getItem('choice'))root.querySelector('.cmp').remove();
    for(const id of ['accept','reject'])root.querySelector('#'+id)?.addEventListener('click',()=>{localStorage.setItem('choice',id);root.querySelector('.cmp').remove()});
    root.querySelector('#open')?.addEventListener('click',()=>{root.querySelector('#details').hidden=false});
    for(const [tab,panel,otherTab,otherPanel] of [['purposes-tab-button','purposesPanel','vendors-tab-button','vendorsPanel'],['vendors-tab-button','vendorsPanel','purposes-tab-button','purposesPanel']])root.querySelector('#'+tab)?.addEventListener('click',()=>{root.querySelector('#'+panel).hidden=false;root.querySelector('#'+otherPanel).hidden=true;root.querySelector('#'+tab).setAttribute('aria-selected','true');root.querySelector('#'+otherTab).setAttribute('aria-selected','false')});
  </script></body></html>`;
  const server = http.createServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(page); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const result = await scanSite(`http://127.0.0.1:${server.address().port}`, { interaction: true });
    const disclosure = result.checks.find(check => check.id === 'disclosure');
    assert.equal(disclosure.status, 'pass', disclosure.evidence);
    assert.match(disclosure.evidence, /Cookie-Zwecke mit 2 Einträgen.*Anbieter\/Services mit 2 Einträgen/);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('Usercentrics-Kategorien und Services in getrennten Registerkarten werden erkannt', { skip: !browserPath() || process.env.RUN_BROWSER_SMOKE !== '1', timeout: 90000 }, async () => {
  const page = `<!doctype html><html lang="de"><head><title>Consent-Listen</title></head><body><main>Testseite</main><div id="cmp-host"></div><script>
    const root=document.querySelector('#cmp-host').attachShadow({mode:'open'});
    root.innerHTML='<div role="dialog"><h2>Privatsphäre-Einstellungen</h2><p>Wir verwenden Cookies und bitten um Einwilligung.</p><button id="accept">Alle akzeptieren</button><button id="reject">Deny</button><button id="open">Einstellungen</button><div id="details" hidden><div id="uc-tab-list" role="tablist"><button role="tab" aria-controls="uc-panel-categories" aria-selected="true">Kategorien</button><button role="tab" aria-controls="uc-panel-services" aria-selected="false">Services</button></div><div id="uc-panel-categories" role="tabpanel"><div data-testid="uc-expandable-card"><div role="heading">Marketing</div></div><div data-testid="uc-expandable-card"><div role="heading">Statistik</div></div></div><div id="uc-panel-services" role="tabpanel" hidden><div data-testid="uc-expandable-card"><div role="heading">Google Analytics</div></div><div data-testid="uc-expandable-card"><div role="heading">Microsoft Clarity</div></div></div></div></div>';
    if(localStorage.getItem('choice'))root.querySelector('[role="dialog"]').remove();
    for(const id of ['accept','reject'])root.querySelector('#'+id)?.addEventListener('click',()=>{localStorage.setItem('choice',id);root.querySelector('[role="dialog"]').remove()});
    root.querySelector('#open')?.addEventListener('click',()=>root.querySelector('#details').hidden=false);
    for(const tab of root.querySelectorAll('[role="tab"]'))tab.addEventListener('click',()=>{for(const other of root.querySelectorAll('[role="tab"]')){const selected=other===tab;other.setAttribute('aria-selected',String(selected));root.querySelector('#'+other.getAttribute('aria-controls')).hidden=!selected}});
  </script></body></html>`;
  const server = http.createServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(page); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const result = await scanSite(`http://127.0.0.1:${server.address().port}`, { interaction: true });
    const disclosure = result.checks.find(check => check.id === 'disclosure');
    assert.equal(disclosure.status, 'pass', disclosure.evidence);
    assert.match(disclosure.evidence, /Cookie-Kategorien mit 2 Einträgen.*Services mit 2 Einträgen/);
    const buttons = result.checks.find(check => check.id === 'buttons');
    assert.equal(buttons.status, 'pass', buttons.evidence);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('Banner und Rechtstext-Links im Shadow-DOM werden erkannt', { skip: !browserPath() || process.env.RUN_BROWSER_SMOKE !== '1', timeout: 90000 }, async () => {
  const shadowHtml = `<!doctype html><html lang="de"><head><title>Shadow CMP</title><style>body{min-height:1200px}footer{margin-top:1000px}</style></head><body><header><a href="/impressum" style="display:none">Impressum</a></header><main><h1>Rechtliche Informationen</h1><p>Diese Testseite enthält einen sichtbaren Rechtstext mit ausreichender Länge für die Lesbarkeitsprüfung.</p></main><footer><a href="/impressum">Impressum</a><a href="/datenschutz">Datenschutz</a></footer><aside id="usercentrics-cmp-ui"></aside><script>
const root=document.querySelector('aside').attachShadow({mode:'open'});
root.innerHTML='<style>.cmp{position:fixed;z-index:20;left:25%;top:20%;width:50%;padding:25px;background:#123;color:white}.cmp a{display:inline-block;font-size:12px;line-height:12px}.cmp button{display:block;width:100%;margin:8px 0;padding:15px}.details{display:none}.details.open{display:block}</style><div class="cmp" id="uc-main-dialog" role="dialog"><h2>Deine Privacy Einstellungen</h2><p>Wir verwenden Cookies und bitten um Consent.</p><a href="/impressum">Impressum</a> <a href="/datenschutz">Datenschutz</a><button id="accept">Alle akzeptieren</button><button id="deny">Nur notwendige verwenden</button><button id="settings">Individuell anpassen</button><div class="details"><label><input type="checkbox"> Statistik</label><label><input type="checkbox"> Marketing</label></div></div>';
const cmp=root.querySelector('.cmp');function update(){cmp.style.display=localStorage.getItem('choice')?'none':'block'}
root.querySelector('#accept').onclick=()=>{localStorage.setItem('choice','accept');update()};
root.querySelector('#deny').onclick=()=>{localStorage.setItem('choice','deny');update()};
root.querySelector('#settings').onclick=()=>root.querySelector('.details').classList.add('open');update();
</script></body></html>`;
  const server = http.createServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(shadowHtml); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const result = await scanSite(`http://127.0.0.1:${server.address().port}`, { interaction: true });
    const status = Object.fromEntries(result.checks.map(c => [c.id, c.status]));
    assert.equal(status.banner, 'pass');
    assert.equal(status.buttons, 'pass');
    assert.equal(status.legalLinks, 'pass');
    assert.equal(status.legalViews, 'pass');
    assert.equal(status.granularity, 'pass');
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('zweiter Layer mit versteckten Checkboxen und Sticky-Widerruf', { skip: !browserPath() || process.env.RUN_BROWSER_SMOKE !== '1', timeout: 90000 }, async () => {
  const layeredHtml = `<!doctype html><html lang="de"><head><title>Layer-CMP</title><style>
  body{min-height:1300px}.cmp{position:fixed;bottom:0;left:0;right:0;background:white;padding:20px;z-index:20;box-shadow:0 0 0 100vmax #0008}.cmp button{padding:14px;margin:5px}.settings{display:none;position:fixed;top:15%;left:25%;width:50%;background:white;padding:25px;z-index:30;box-shadow:0 0 0 100vmax #0008}.settings label{display:block;padding:10px}.settings input{position:absolute;width:0;height:0;opacity:0}.settings label span{display:inline-block;width:26px;height:20px;background:#ccc}#reopen{display:none;position:fixed;bottom:15px;left:15px;width:45px;height:45px;z-index:5}
  </style></head><body><main>Inhalt</main><footer><a href="/impressum">Impressum</a><a href="/datenschutz">Datenschutz</a></footer><div class="cmp" id="cookie-banner"><h2>Wir verwenden Cookies</h2><p>Consent für Statistik und Marketing.</p><button id="accept">Alle akzeptieren</button><button id="reject">Alle ablehnen</button><button id="customize">Anpassen</button></div><div class="settings" id="cookie-settings"><h2>Cookie-Einstellungen</h2><div class="cf3-cat"><label>Statistik <input type="checkbox" aria-label="Statistik"><span></span></label></div><div class="cf3-cat"><label>Marketing <input type="checkbox" aria-label="Marketing"><span></span></label></div><div class="cf3-cat"><label>Externe Medien <input type="checkbox" aria-label="Externe Medien"><span></span></label></div><button id="save">Auswahl speichern</button></div><button id="reopen" aria-label="Cookie-Einstellungen öffnen" title="Cookie-Einstellungen öffnen">⚙</button><script>
  const banner=document.querySelector('.cmp'),settings=document.querySelector('.settings'),reopen=document.querySelector('#reopen');
  function update(){const chosen=!!localStorage.getItem('choice');banner.style.display=chosen?'none':'block';settings.style.display='none';reopen.style.display=chosen?'block':'none'}
  document.querySelector('#accept').onclick=()=>{localStorage.setItem('choice','accept');update()};document.querySelector('#reject').onclick=()=>{localStorage.setItem('choice','reject');update()};document.querySelector('#customize').onclick=()=>{banner.style.display='none';settings.style.display='block'};document.querySelector('#save').onclick=()=>{localStorage.setItem('choice','custom');update()};reopen.onclick=()=>{settings.style.display='block'};update();
  </script></body></html>`;
  const server = http.createServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(layeredHtml); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const result = await scanSite(`http://127.0.0.1:${server.address().port}`, { interaction: true });
    const status = Object.fromEntries(result.checks.map(c => [c.id, c.status]));
    if (process.env.CMP_DEBUG) console.log(JSON.stringify(result.checks, null, 2));
    assert.equal(status.buttons, 'pass');
    assert.equal(status.granularity, 'pass');
    assert.equal(status.withdrawal, 'pass');
    assert.match(result.checks.find(c => c.id === 'granularity').evidence, /3 Kategorie-Schalter/);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('zweiter Layer mit Zweck- und Partnerliste', { skip: !browserPath() || process.env.RUN_BROWSER_SMOKE !== '1', timeout: 90000 }, async () => {
  const page = `<!doctype html><html lang="de"><head><title>Zweck und Partner</title><style>
  body{min-height:1200px}.cmp,.settings{position:fixed;background:white;padding:25px;z-index:20;box-shadow:0 0 0 100vmax #0008}.cmp{bottom:0;left:0;right:0}.settings{display:none;top:15%;left:25%;width:50%;height:60%;overflow:auto;z-index:30}.settings label{display:block;padding:12px}.partners{display:none}
  </style></head><body><main>Inhalt</main><div class="cmp" id="cookie-banner"><h2>Wir verwenden Cookies</h2><p>Bitte triff eine Consent-Entscheidung.</p><button id="accept">Alle akzeptieren</button><button id="reject">Alle ablehnen</button><button id="customize">Cookie Einstellungen</button></div><section class="settings" id="cookie-settings" role="dialog"><h2>Cookie Einstellungen</h2><button id="purposes" class="selected">Nach Zweck anzeigen</button><button id="partners">Nach Partner anzeigen</button><div class="purposes"><label>Statistik <input type="checkbox"></label><label>Marketing <input type="checkbox"></label><label>Funktional <input type="checkbox"></label></div><div class="partners"><label>Google Analytics <input type="checkbox"></label><label>Beispiel Partner <input type="checkbox"></label></div></section><script>
  const banner=document.querySelector('.cmp'),panel=document.querySelector('.settings');
  function update(){banner.style.display=localStorage.getItem('consent')?'none':'block'}
  document.querySelector('#accept').onclick=()=>{localStorage.setItem('consent','accept');update()};
  document.querySelector('#reject').onclick=()=>{localStorage.setItem('consent','reject');update()};
  document.querySelector('#customize').onclick=()=>panel.style.display='block';
  document.querySelector('#partners').onclick=()=>{document.querySelector('#purposes').classList.remove('selected');document.querySelector('#partners').classList.add('selected');document.querySelector('.purposes').style.display='none';document.querySelector('.partners').style.display='block'};
  update();</script></body></html>`;
  const server = http.createServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(page); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const result = await scanSite(`http://127.0.0.1:${server.address().port}`, { interaction: true });
    const status = Object.fromEntries(result.checks.map(c => [c.id, c.status]));
    assert.equal(status.granularity, 'pass');
    assert.equal(status.disclosure, 'pass');
    assert.match(result.checks.find(c => c.id === 'disclosure').evidence, /Cookie-Zwecke.*Partner/);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('CookieYes-Kategorien werden bis zu einer sichtbaren Cookie-Liste aufgeklappt', { skip: !browserPath() || process.env.RUN_BROWSER_SMOKE !== '1', timeout: 90000 }, async () => {
  const page = `<!doctype html><html lang="de"><head><title>CookieYes-Dialog</title><style>
    .cookie-banner{position:fixed;bottom:0;left:0;right:0;background:white;padding:20px;z-index:10}.cookie-banner button{padding:12px;margin:5px}
    .cky-modal{display:none;position:fixed;inset:12% 24%;background:white;padding:24px;z-index:20;overflow:auto}.cky-modal-open{display:block}
    .cky-accordion-body{display:none}.cky-accordion-btn[aria-expanded="true"]~.cky-accordion-body{display:block}
    .cky-cookie-des-table{display:block}
  </style></head><body><div class="cookie-banner"><h2>Cookie Einwilligung</h2><p>Bitte treffen Sie eine Entscheidung.</p><button id="accept">Alle akzeptieren</button><button id="reject">Alle ablehnen</button><button id="manage">Anpassen</button></div>
  <div class="cky-modal"><div class="cky-preference-center"><h2>Einwilligungseinstellungen</h2>
    <div class="cky-accordion"><button class="cky-accordion-btn" aria-expanded="false">Necessary</button><div class="cky-accordion-body"><p>Keine Cookies zum Anzeigen.</p></div></div>
    <div class="cky-accordion"><button class="cky-accordion-btn" aria-expanded="false">Analytics</button><div class="cky-accordion-body"><ul class="cky-cookie-des-table"><li><div>Cookie</div><div>_fbp</div></li><li><div>Dauer</div><div>3 months</div></li></ul></div></div>
    <div class="cky-accordion"><button class="cky-accordion-btn" aria-expanded="false">Marketing</button><div class="cky-accordion-body"><p>Keine Cookies zum Anzeigen.</p></div></div>
  </div></div><script>
    document.querySelector('#manage').onclick=()=>document.querySelector('.cky-modal').classList.add('cky-modal-open');
    document.querySelectorAll('.cky-accordion-btn').forEach(button=>button.onclick=()=>button.setAttribute('aria-expanded','true'));
    document.querySelector('#accept').onclick=()=>document.querySelector('.cookie-banner').remove();
    document.querySelector('#reject').onclick=()=>document.querySelector('.cookie-banner').remove();
  </script></body></html>`;
  const server = http.createServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(page); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const result = await scanSite(`http://127.0.0.1:${server.address().port}`, { interaction: true });
    const disclosure = result.checks.find(check => check.id === 'disclosure');
    assert.equal(disclosure.status, 'pass');
    assert.match(disclosure.evidence, /Cookie-Namen.*Kategorien\/Zwecke/);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('prüft auch allgemein beschriftete Banner-Buttons und erkennt Kategorieauswahl im zweiten Layer', { skip: !browserPath() || process.env.RUN_BROWSER_SMOKE !== '1', timeout: 90000 }, async () => {
  const page = `<!doctype html><html lang="de"><head><style>
  .cookie-banner{position:fixed;inset:20% 25%;background:white;z-index:20;padding:25px}.cookie-banner button{padding:12px}.cookie-details{display:none;position:fixed;inset:15% 20%;background:white;z-index:30;padding:25px}
  </style></head><body><main>Inhalt</main><div class="cookie-banner"><h2>Wir verwenden Cookies</h2><p>Bitte entscheiden Sie über die Nutzung.</p><button id="accept">Alle akzeptieren</button><button id="reject">Alle ablehnen</button><button id="help">Hilfe</button><button id="details">Mehr</button></div><section class="cookie-details" role="dialog"><h2>Cookie-Details</h2><label><input type="checkbox"> Statistik</label><label><input type="checkbox"> Marketing</label></section><script>
  const banner=document.querySelector('.cookie-banner'),details=document.querySelector('.cookie-details');
  function update(){banner.style.display=localStorage.getItem('choice')?'none':'block'}
  document.querySelector('#accept').onclick=()=>{localStorage.setItem('choice','accept');update()};
  document.querySelector('#reject').onclick=()=>{localStorage.setItem('choice','reject');update()};
  document.querySelector('#details').onclick=()=>{details.style.display='block'};
  update();</script></body></html>`;
  const server = http.createServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(page); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const result = await scanSite(`http://127.0.0.1:${server.address().port}`, { interaction: true });
    const granular = result.checks.find(check => check.id === 'granularity');
    assert.equal(granular.status, 'pass');
    assert.match(granular.evidence, /Über „Mehr“ erreichbar: 2 Kategorie-Schalter/);
    assert.equal(result.checks.find(check => check.id === 'disclosure').status, 'unknown');
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('Cookiebot-Details, Rechtstext-Overlay und Sticky-Widerruf werden gemeinsam geprüft', { skip: !browserPath() || process.env.RUN_BROWSER_SMOKE !== '1', timeout: 90000 }, async () => {
  const page = `<!doctype html><html lang="de"><head><title>Cookiebot Beispiel</title><style>
    body{min-height:1800px;font-family:Arial}.cookie-alert{margin-top:900px;padding:20px}.cookie-alert button{padding:12px}
    #CybotCookiebotDialogBodyUnderlay{display:none;position:fixed;inset:0;background:#0009;z-index:20}
    #CybotCookiebotDialog{display:none;position:fixed;left:30%;top:25%;width:40%;height:45%;overflow:auto;background:#fff;padding:20px;z-index:21}
    #CybotCookiebotDialog button{padding:12px;margin:4px}.cy-details,.cy-providers{display:none}.cy-details.open,.cy-providers.open{display:block}
    #CookiebotWidget{display:none;position:fixed;left:10px;bottom:10px;z-index:30;background:white}
    #CookiebotWidget button{padding:12px}.widget-panel{display:none}.widget-panel.open{display:block}
  </style></head><body><main><h1>Rechtstext oder Startseite</h1><p>Lesbarer Inhalt</p></main>
    <footer><a href="/impressum">Impressum</a><a href="/datenschutz">Datenschutz</a></footer>
    <div class="cookie-alert disabled"><p>Wir möchten Sie auf Cookies bei eingebetteten Videos hinweisen.</p><button>Youtube Videos erlauben</button></div>
    <div id="CybotCookiebotDialogBodyUnderlay"></div>
    <div id="CybotCookiebotDialog" role="dialog"><h2>Cookie-Einwilligung</h2><p>Wir verwenden Cookies.</p>
      <button id="accept">Alle zulassen</button><button id="reject">Ablehnen</button><button id="details">Details</button>
      <div class="cy-details"><h3>Details zu Cookies</h3><label>Statistik <input type="checkbox"></label><label>Marketing <input type="checkbox"></label>
        <button class="CybotCookiebotDialogDetailBodyContentCookieContainerButton" aria-expanded="false">Statistik 2</button>
        <div class="cy-providers"><a class="CybotCookiebotDialogDetailBodyContentCookieProvider" role="button">Google 2</a></div>
        <button class="CybotCookiebotDialogDetailBodyContentCookieContainerButton" aria-expanded="false">Marketing 1</button>
      </div>
    </div>
    <div id="CookiebotWidget"><button id="reopen" aria-label="Widget für Cookie-Einstellungen öffnen">⚙</button>
      <div class="widget-panel" role="dialog"><h3>Cookie-Einstellungen</h3><button>Einstellungen</button><button>Einwilligung widerrufen</button></div>
    </div><script>
      const dialog=document.querySelector('#CybotCookiebotDialog'),underlay=document.querySelector('#CybotCookiebotDialogBodyUnderlay'),widget=document.querySelector('#CookiebotWidget');
      function update(){const decided=!!localStorage.getItem('consentChoice');dialog.style.display=decided?'none':'block';underlay.style.display=decided?'none':'block';widget.style.display=decided?'block':'none'}
      document.querySelector('#accept').onclick=()=>{localStorage.setItem('consentChoice','accepted');update()};
      document.querySelector('#reject').onclick=()=>{localStorage.setItem('consentChoice','rejected');update()};
      document.querySelector('#details').onclick=()=>document.querySelector('.cy-details').classList.add('open');
      document.querySelector('.CybotCookiebotDialogDetailBodyContentCookieContainerButton').onclick=e=>{e.target.setAttribute('aria-expanded','true');document.querySelector('.cy-providers').classList.add('open')};
      document.querySelector('#reopen').onclick=()=>document.querySelector('.widget-panel').classList.add('open');update();
    </script></body></html>`;
  const server = http.createServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(page); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const result = await scanSite(`http://127.0.0.1:${server.address().port}`, { interaction: true });
    const checks = Object.fromEntries(result.checks.map(check => [check.id, check]));
    assert.equal(checks.buttons.status, 'pass');
    assert.equal(checks.disclosure.status, 'pass');
    assert.match(checks.disclosure.evidence, /Cookie-Kategorien.*Services/);
    assert.equal(checks.legalViews.status, 'fail');
    assert.match(checks.legalViews.evidence, /Overlay blockiert/);
    assert.equal(checks.withdrawal.status, 'pass');
  } finally { await new Promise(resolve => server.close(resolve)); }
});
