const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { scanSite, browserPath } = require('../src/scanner');

test('CookieFirst-Kategorien und deutlich kleinerer Ablehnen-Button',
  { skip: !browserPath() || process.env.RUN_BROWSER_SMOKE !== '1', timeout: 90000 }, async () => {
    const page = `<!doctype html><html lang="de"><head><title>CookieFirst-Beispiel</title><style>
      body{min-height:1600px;font:14px Arial}.cookiefirst-root{position:fixed;inset:20% 25%;padding:20px;background:white;z-index:10;box-shadow:0 0 0 100vmax #0008}
      #preferences{display:none}button{font:14px Arial;cursor:pointer}.choice{width:130px}.accept{height:51px;color:white;background:#e30613;border:1px solid #e30613}
      .reject{height:31px;color:#e30613;background:white;border:1px solid #e30613}.customize{height:51px;background:white;color:#e30613;border:1px solid #e30613}
      [data-testid="categorySwitch"]{display:block;width:45px;height:24px;margin:12px}
    </style></head><body><main><h1>Beispielseite</h1></main><div class="cookiefirst-root" role="dialog" aria-label="Cookie Banner">
      <div id="banner"><h2>Diese Seite verwendet Cookies</h2><p>Bitte wählen Sie Ihre Cookie-Einstellungen.</p>
        <button class="choice accept" id="accept">Alle akzeptieren</button><button class="choice customize" id="settings">Nein, anpassen</button>
        <button class="choice reject" id="reject">Ablehnen</button></div>
      <div id="preferences"><h2>Cookie-Einstellungen</h2><button id="cookies-tab" role="tab" aria-selected="false">Cookies</button>
        <div id="categories"><p>Kategorien</p>
          <button data-testid="categorySwitch" role="checkbox" aria-checked="true" aria-label="Notwendig" disabled>Notwendig</button>
          <button data-testid="categorySwitch" role="checkbox" aria-checked="false" aria-label="Performance">Performance</button>
          <button data-testid="categorySwitch" role="checkbox" aria-checked="false" aria-label="Funktional">Funktional</button>
          <button data-testid="categorySwitch" role="checkbox" aria-checked="false" aria-label="Werbung">Werbung</button>
        </div><div id="cookies" hidden><h3>Cookie-Liste</h3></div>
        <button id="save">Einstellungen speichern</button></div></div><script>
      const root=document.querySelector('.cookiefirst-root'),banner=document.querySelector('#banner'),preferences=document.querySelector('#preferences');
      function update(){root.style.display=localStorage.getItem('choice')?'none':'block'}
      document.querySelector('#settings').onclick=()=>{banner.style.display='none';preferences.style.display='block'};
      document.querySelector('#cookies-tab').onclick=()=>{document.querySelector('#categories').hidden=true;document.querySelector('#cookies').hidden=false;document.querySelector('#cookies-tab').setAttribute('aria-selected','true')};
      document.querySelector('#accept').onclick=()=>{localStorage.setItem('choice','accept');update()};
      document.querySelector('#reject').onclick=()=>{localStorage.setItem('choice','reject');update()};
      document.querySelector('#save').onclick=()=>{localStorage.setItem('choice','custom');update()};update();
    </script></body></html>`;
    const server = http.createServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(page); });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const result = await scanSite(`http://127.0.0.1:${server.address().port}`, { interaction: true });
      const checks = Object.fromEntries(result.checks.map(check => [check.id, check]));
      assert.equal(checks.granularity.status, 'pass', checks.granularity.evidence);
      assert.match(checks.granularity.evidence, /3 Kategorie-Schalter/);
      assert.equal(checks.parity.status, 'fail', checks.parity.evidence);
      assert.match(checks.parity.evidence, /100 % Breite, 61 % Höhe, 61 % Fläche/);
    } finally { await new Promise(resolve => server.close(resolve)); }
  });
