const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { scanSite, browserPath } = require('../src/scanner');

test('Kategorie-Schalter und Services hinter Details anzeigen werden erkannt',
  { skip: !browserPath() || process.env.RUN_BROWSER_SMOKE !== '1', timeout: 120000 }, async () => {
    const page = `<!doctype html><html lang="de"><head><title>Chrono24-CMP-Beispiel</title><style>
      body{min-height:1800px;font:14px Arial;margin:0}main{padding:30px}footer{position:absolute;top:1700px}
      #consent-widget{position:fixed;bottom:20px;right:20px;width:460px;background:white;padding:22px;z-index:10}
      #consent-widget button{padding:12px;margin:5px}
      #preferences{display:none;position:fixed;inset:15% 25%;padding:25px;background:white;z-index:20}
      #preferences fieldset{margin:12px 0;padding:12px}#preferences ul{display:none}
    </style></head><body><main><h1>Chrono24</h1><p>Beispielinhalt</p></main>
      <footer><a href="/impressum">Impressum</a><a href="/datenschutz">Datenschutz</a></footer>
      <div id="consent-widget"><p>Wir verwenden Cookies und ähnliche Technologien.</p>
        <button id="accept">Alle akzeptieren</button><button id="reject">Nur notwendige Cookies</button>
        <button id="settings">Einstellungen</button></div>
      <div id="preferences"><h2>INDIVIDUELLE EINSTELLUNGEN</h2><p>Sie können bestimmte Cookies ablehnen.</p>
        <fieldset><legend>Erforderlich</legend><label><input type="checkbox" checked disabled> Erforderlich</label></fieldset>
        <fieldset><legend>Marketing</legend><p>Personalisierte Inhalte und Anzeigen.</p>
          <button type="button" class="details">Details anzeigen</button>
          <label><input id="cookie-marketing" type="checkbox"> Marketing</label>
          <ul><li><p>Name</p><p>Google Ads</p><p>Anbieter</p><p>Google</p></li></ul></fieldset>
        <fieldset><legend>Statistik</legend><p>Wir messen die Nutzung.</p>
          <button type="button" class="details">Details anzeigen</button>
          <label><input id="cookie-analytics" type="checkbox"> Statistik</label>
          <ul><li><p>Name</p><p>Google Analytics</p><p>Anbieter</p><p>Google</p></li></ul></fieldset>
      </div><script>
        const banner=document.querySelector('#consent-widget'),preferences=document.querySelector('#preferences');
        function update(){banner.style.display=localStorage.getItem('choice')?'none':'block'}
        for(const [id,choice] of [['accept','accept'],['reject','reject']])
          document.querySelector('#'+id).onclick=()=>{localStorage.setItem('choice',choice);update()};
        document.querySelector('#settings').onclick=()=>{banner.style.display='none';preferences.style.display='block'};
        for(const button of document.querySelectorAll('.details'))button.onclick=()=>{
          const list=button.parentElement.querySelector('ul'),open=list.style.display==='block';
          list.style.display=open?'none':'block';button.textContent=open?'Details anzeigen':'Details verbergen';
        };update();
      </script></body></html>`;
    const legal = '<!doctype html><html><body><main><h1>Rechtstext</h1><p>Hier stehen die rechtlichen Informationen des Unternehmens und die Angaben zum Datenschutz. Der Text ist sichtbar.</p></main></body></html>';
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(req.url === '/' ? page : legal);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const result = await scanSite(`http://127.0.0.1:${server.address().port}/`, { interaction: true });
      const checks = Object.fromEntries(result.checks.map(check => [check.id, check]));
      assert.equal(checks.granularity.status, 'pass', checks.granularity.evidence);
      assert.match(checks.granularity.evidence, /2 Kategorie-Schalter/);
      assert.equal(checks.disclosure.status, 'pass', checks.disclosure.evidence);
      assert.match(checks.disclosure.evidence, /Cookie-Kategorien.*Services/);
    } finally { await new Promise(resolve => server.close(resolve)); }
  });
