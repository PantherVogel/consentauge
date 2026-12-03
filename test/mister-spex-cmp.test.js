const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { scanSite, browserPath } = require('../src/scanner');

test('sinngemäße Zustimmung, unterschiedliche Sichtbarkeit und Footer-Widerruf',
  { skip: !browserPath() || process.env.RUN_BROWSER_SMOKE !== '1', timeout: 120000 }, async () => {
    const page = `<!doctype html><html lang="de"><head><title>Consent-Beispiel</title><style>
      body{min-height:1800px;font:14px Arial;margin:0}main{padding:30px}footer{position:absolute;top:1700px}
      #cookie-banner{position:fixed;bottom:0;left:0;right:0;background:#363434;color:#fff;padding:24px;z-index:10}
      #cookie-banner button{width:230px;height:40px;color:#fff;border:0;margin:6px;cursor:pointer}
      #reject{background:#363434}#accept{background:#12872f;border-radius:20px}
      #cookie-settings{display:none;position:fixed;inset:20% 25%;background:white;padding:25px;z-index:20}
    </style></head><body><main><h1>Testseite</h1><p>Inhalt der Seite.</p></main>
      <footer><button id="privacy-settings">Datenschutzeinstellungen</button><a href="/impressum">Impressum</a><a href="/datenschutz">Datenschutz</a></footer>
      <div id="cookie-banner" role="dialog"><h2>Deine Privatsphäre ist uns wichtig!</h2>
        <p>Wir verwenden Cookies. Mit Klick auf „Geht klar“ willigst du in die Verarbeitung deiner Daten ein.</p>
        <button id="reject">Nur Notwendige</button><button id="manage">Datenschutzeinstellungen</button><button id="accept">Geht klar</button>
      </div><div id="cookie-settings" role="dialog"><h2>Cookie-Einstellungen</h2>
        <label><input type="checkbox"> Marketing</label><label><input type="checkbox"> Analyse</label>
        <button id="close">Schließen</button></div><script>
        const banner=document.querySelector('#cookie-banner'),settings=document.querySelector('#cookie-settings');
        function update(){banner.style.display=localStorage.getItem('choice')?'none':'block'}
        document.querySelector('#accept').onclick=()=>{localStorage.setItem('choice','accept');update()};
        document.querySelector('#reject').onclick=()=>{localStorage.setItem('choice','reject');update()};
        document.querySelector('#manage').onclick=()=>{settings.style.display='block'};
        document.querySelector('#privacy-settings').onclick=()=>{settings.style.display='block'};
        document.querySelector('#close').onclick=()=>{settings.style.display='none'};update();
      </script></body></html>`;
    const legal = '<!doctype html><html><body><main><h1>Rechtstext</h1><p>Informationen zur Verarbeitung personenbezogener Daten und zum Unternehmen. Dieser Text ist ohne Einschränkungen lesbar.</p></main></body></html>';
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(req.url === '/' ? page : legal);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const result = await scanSite(`http://127.0.0.1:${server.address().port}/`, { interaction: true });
      const checks = Object.fromEntries(result.checks.map(check => [check.id, check]));
      assert.equal(checks.buttons.status, 'pass', checks.buttons.evidence);
      assert.match(checks.buttons.evidence, /Geht klar.*gespeichert.*Nur Notwendige.*gespeichert/s);
      assert.equal(checks.parity.status, 'fail', checks.parity.evidence);
      assert.match(checks.parity.evidence, /verschmilzt/);
      assert.equal(checks.withdrawal.status, 'pass', checks.withdrawal.evidence);
      assert.match(checks.withdrawal.evidence, /Nach Zustimmung.*Datenschutzeinstellungen/);
    } finally { await new Promise(resolve => server.close(resolve)); }
  });
