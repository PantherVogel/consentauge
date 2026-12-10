const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { scanSite, browserPath } = require('../src/scanner');

// Nachbau des Usercentrics-v3-Layouts (aside#usercentrics-cmp-ui mit Shadow Root), wie auf emilfreydigital.ch beobachtet:
// Registerkarten #categoriesPanel/#servicesPanel mit je einem Schalter pro Eintrag, animiert eingeblendeter Layer
// und Sticky-Button #uc-privacy-button („Privatsphäre-Einstellungen“) nach der Entscheidung.
test('Usercentrics v3: Dienste-Liste, Kategorien und Sticky-Button werden erkannt',
  { skip: !browserPath() || process.env.RUN_BROWSER_SMOKE !== '1', timeout: 120000 }, async () => {
    const page = `<!doctype html><html lang="de"><head><title>Usercentrics-v3-Beispiel</title><style>body{min-height:1600px;font:14px Arial}</style></head>
    <body><main><h1>Beispielseite</h1><p>Inhalt der Seite mit ausreichend Text für die Prüfung.</p></main>
    <footer><a href="/impressum">Impressum</a> <a href="/datenschutz">Datenschutzerklärung</a></footer>
    <aside id="usercentrics-cmp-ui"></aside><script>
      const host = document.getElementById('usercentrics-cmp-ui');
      const root = host.attachShadow({ mode: 'open' });
      root.innerHTML = \`<style>
        .layer{position:fixed;left:400px;width:620px;top:120px;background:#fff;padding:24px;border:1px solid #ccc;z-index:10;transition:top .6s}
        .layer.enter{top:340px} button,[role=tab]{font:14px Arial;cursor:pointer} .tabs{display:flex}.tabs div{flex:1;padding:8px;border-bottom:2px solid #ddd}
        .tabs div.active{border-color:#000} [role=tabpanel]{display:none}[role=tabpanel].active{display:block}
        .uc-switch{display:inline-block;width:40px;height:22px} #deny,#accept{width:200px;height:43px}
        #uc-privacy-button{position:fixed;left:40px;bottom:40px;width:64px;height:64px;display:none}
      </style>
      <div class="layer" id="first"><span role="heading">Cookie-Richtlinie</span>
        <p>Wir verwenden Cookies und ähnliche Technologien. Ihre Einwilligung können Sie jederzeit widerrufen.
        <a href="/datenschutz">Datenschutzerklärung</a> <a href="/impressum">Impressum</a></p>
        <a id="uc-more-link" role="button" href="#">Cookie-Einstellungen</a>
        <button id="deny">Alle ablehnen</button><button id="accept">Alle Cookies akzeptieren</button></div>
      <div class="layer" id="second" style="display:none"><span role="heading">Datenschutz-Einstellungen</span>
        <div class="tabs"><div id="categories-tab-button" role="tab" aria-controls="categoriesPanel" aria-selected="true" class="active">Kategorien</div>
          <div id="services-tab-button" role="tab" aria-controls="servicesPanel" aria-selected="false">Dienste</div></div>
        <div id="categoriesPanel" role="tabpanel" class="active">
          <p>Funktionell <button id="uc-category-functional-toggle" role="switch" aria-checked="false" class="uc-switch" aria-label="Funktionell"></button></p>
          <p>Essenziell <button id="uc-category-essential-toggle" role="switch" aria-checked="true" class="uc-switch" disabled aria-label="Essenziell"></button></p></div>
        <div id="servicesPanel" role="tabpanel">
          <p>Usercentrics Consent Management Platform <button id="uc-service-a-toggle" role="switch" aria-checked="true" class="uc-switch" disabled></button></p>
          <p>Google Fonts <button id="uc-service-b-toggle" role="switch" aria-checked="false" class="uc-switch"></button></p></div>
        <button id="save">Einstellungen speichern</button><button id="deny2">Alle ablehnen</button></div>
      <button id="uc-privacy-button" aria-label="Privatsphäre-Einstellungen" class="fingerprint"></button>\`;
      const $ = id => root.getElementById(id);
      const decide = value => { localStorage.setItem('uc_settings', value + ':' + Date.now()); render(); };
      function render() {
        const decided = !!localStorage.getItem('uc_settings');
        $('first').style.display = decided ? 'none' : 'block'; $('second').style.display = 'none';
        $('uc-privacy-button').style.display = decided ? 'block' : 'none';
      }
      function openSecond() {
        $('first').style.display = 'none'; const second = $('second'); second.style.display = 'block';
        second.classList.remove('enter'); requestAnimationFrame(() => requestAnimationFrame(() => second.classList.add('enter')));
      }
      $('uc-more-link').onclick = event => { event.preventDefault(); openSecond(); };
      $('uc-privacy-button').onclick = openSecond;
      for (const [tab, panel] of [['categories-tab-button', 'categoriesPanel'], ['services-tab-button', 'servicesPanel']]) $(tab).onclick = () => {
        for (const other of ['categories-tab-button', 'services-tab-button']) { $(other).classList.toggle('active', other === tab); $(other).setAttribute('aria-selected', String(other === tab)); }
        for (const other of ['categoriesPanel', 'servicesPanel']) $(other).classList.toggle('active', other === panel);
      };
      $('accept').onclick = () => decide('all'); $('deny').onclick = () => decide('none');
      $('deny2').onclick = () => decide('none'); $('save').onclick = () => decide('custom');
      render();
    </script></body></html>`;
    const legal = '<!doctype html><html lang="de"><head><title>Rechtstext</title></head><body><main><h1>Rechtstext</h1><p>Dies ist ein ausreichend langer Rechtstext für die Sichtprüfung.</p></main></body></html>';
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(req.url === '/' ? page : legal);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const result = await scanSite(`http://127.0.0.1:${server.address().port}/`, { interaction: true });
      const checks = Object.fromEntries(result.checks.map(check => [check.id, check]));
      assert.equal(checks.disclosure.status, 'pass', checks.disclosure.evidence);
      assert.match(checks.disclosure.evidence, /Services mit 2 Einträgen/);
      assert.equal(checks.granularity.status, 'pass', checks.granularity.evidence);
      assert.equal(checks.withdrawal.status, 'pass', checks.withdrawal.evidence);
      assert.match(checks.withdrawal.evidence, /Privatsphäre-Einstellungen/);
    } finally { await new Promise(resolve => server.close(resolve)); }
  });
