const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { scanSite, browserPath } = require('../src/scanner');

test('OneTrust-Kategorieschalter und Footer-Span für Cookie-Einstellungen',
  { skip: !browserPath() || process.env.RUN_BROWSER_SMOKE !== '1', timeout: 90000 }, async () => {
    const page = `<!doctype html><html lang="de"><head><title>OneTrust-Beispiel</title><style>
      body{min-height:2300px;font:16px Arial}footer{position:absolute;top:2200px}
      #onetrust-banner-sdk{position:fixed;bottom:0;left:0;width:100%;box-sizing:border-box;padding:20px;background:#fff;z-index:10;box-shadow:0 0 0 100vmax #0005}
      #onetrust-pc-sdk{display:none;position:fixed;top:15%;left:25%;width:50%;padding:20px;background:#fff;z-index:20;box-shadow:0 0 0 100vmax #0008}
      button{padding:12px;margin:5px}.ot-switch{display:inline-block;padding:10px;background:#ddd;cursor:pointer}.category-switch-handler{position:absolute;opacity:0;width:0;height:0}
      .ot-sdk-show-settings{cursor:pointer;text-decoration:underline}.ot-cat-item{display:none}.category-menu-switch-handler{padding:8px;cursor:pointer}
    </style></head><body><main><h1>Beispielseite</h1></main><footer><a href="/impressum">Impressum</a> <a href="/datenschutz">Datenschutz</a>
      <span class="ot-sdk-show-settings" title="Link to Cookies settings pop-up">Cookie-Settings</span></footer>
    <div id="onetrust-banner-sdk" role="dialog"><h2>Einsatz von Cookies</h2><p>Bitte entscheiden Sie über Cookies und Dienste.</p>
      <button id="onetrust-accept-btn-handler">Akzeptieren und weiter</button><button id="onetrust-reject-all-handler">Alle ablehnen</button>
      <button id="onetrust-pc-btn-handler">Cookie-Einstellungen</button><a href="/impressum">Impressum</a><a href="/datenschutz">Datenschutz</a></div>
    <div id="onetrust-pc-sdk"><h2>Datenschutz-Präferenz-Center</h2>
      <div role="tab" class="category-menu-switch-handler" aria-controls="ot-desc-id-C0002" aria-selected="false">Leistungs-Cookies</div>
      <div role="tab" class="category-menu-switch-handler" aria-controls="ot-desc-id-C0003" aria-selected="false">Funktionelle Cookies</div>
      <div role="tab" class="category-menu-switch-handler" aria-controls="ot-desc-id-C0004" aria-selected="false">Marketing-Cookies</div>
      <div class="ot-cat-item" id="ot-desc-id-C0002"><input type="checkbox" class="category-switch-handler" data-optanongroupid="C0002" id="ot-group-id-C0002"><label class="ot-switch" for="ot-group-id-C0002">Leistungs-Cookies</label></div>
      <div class="ot-cat-item" id="ot-desc-id-C0003"><input type="checkbox" class="category-switch-handler" data-optanongroupid="C0003" id="ot-group-id-C0003"><label class="ot-switch" for="ot-group-id-C0003">Funktionelle Cookies</label></div>
      <div class="ot-cat-item" id="ot-desc-id-C0004"><input type="checkbox" class="category-switch-handler" data-optanongroupid="C0004" id="ot-group-id-C0004"><label class="ot-switch" for="ot-group-id-C0004">Marketing-Cookies</label></div>
      <button id="save">Meine Auswahl bestätigen</button></div><script>
      const banner=document.querySelector('#onetrust-banner-sdk'),panel=document.querySelector('#onetrust-pc-sdk');
      function update(){banner.style.display=localStorage.getItem('choice')?'none':'block';panel.style.display='none'}
      document.querySelector('#onetrust-pc-btn-handler').onclick=()=>panel.style.display='block';
      document.querySelector('.ot-sdk-show-settings').onclick=()=>panel.style.display='block';
      for(const tab of document.querySelectorAll('.category-menu-switch-handler'))tab.onclick=()=>{
        for(const other of document.querySelectorAll('.category-menu-switch-handler'))other.setAttribute('aria-selected','false');
        for(const detail of document.querySelectorAll('.ot-cat-item'))detail.style.display='none';
        tab.setAttribute('aria-selected','true');document.getElementById(tab.getAttribute('aria-controls')).style.display='block';
      };
      for(const [id,choice] of [['onetrust-accept-btn-handler','accept'],['onetrust-reject-all-handler','reject']])
        document.getElementById(id).onclick=()=>{localStorage.setItem('choice',choice);update()};
      document.querySelector('#save').onclick=()=>{localStorage.setItem('choice','custom');update()};update();
    </script></body></html>`;
    const server = http.createServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(page); });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const result = await scanSite(`http://127.0.0.1:${server.address().port}`, { interaction: true });
      const checks = Object.fromEntries(result.checks.map(check => [check.id, check]));
      assert.equal(checks.granularity.status, 'pass', checks.granularity.evidence);
      assert.match(checks.granularity.evidence, /3 Kategorie-Schalter/);
      assert.equal(checks.withdrawal.status, 'pass', checks.withdrawal.evidence);
      assert.match(checks.withdrawal.evidence, /Cookie-Settings/);
    } finally { await new Promise(resolve => server.close(resolve)); }
  });
