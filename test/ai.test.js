const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAiService, CHECK_IDS } = require('../src/ai');
const { createRunManager } = require('../src/runs');

test('KI-Zugang bleibt serverseitig; Modellwahl und Zweitprüfung funktionieren für drei Anbieter', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'consentauge-ai-'));
  const screenshotDir = path.join(dataDir, 'screenshots');
  fs.mkdirSync(screenshotDir);
  fs.writeFileSync(path.join(screenshotDir, '1234abcd.jpg'), 'jpg');
  const calls = [];
  const findings = CHECK_IDS.map(id => ({ id, status: 'unknown', evidence: `Beleg für ${id} fehlt.` }));
  const review = JSON.stringify({ summary: 'Zusätzliche Sichtprüfung.', findings });
  const fakeFetch = async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith('/v1/models')) return Response.json({ data: [{ id: 'gpt-6.2', name: 'GPT 6.2' }, { id: 'text-embedding-3-small' }] });
    if (url.includes('anthropic.com/v1/models')) return Response.json({ data: [{ id: 'claude-sonnet-4-6', display_name: 'Claude Sonnet' }] });
    if (url.includes('googleapis.com/v1beta/models?')) return Response.json({ models: [{ name: 'models/gemini-2.5-flash', displayName: 'Gemini Flash', supportedGenerationMethods: ['generateContent'] }] });
    if (url.endsWith('/v1/responses')) return Response.json({ output: [{ content: [{ type: 'output_text', text: review }] }] });
    if (url.endsWith('/v1/messages')) return Response.json({ content: [{ type: 'text', text: review }] });
    if (url.endsWith(':generateContent')) return Response.json({ candidates: [{ content: { parts: [{ text: review }] } }] });
    throw new Error(`Unerwartete URL: ${url}`);
  };
  const state = { settings: {} };
  const service = createAiService({ getState: () => state, save: () => {}, dataDir, screenshotDir, fetchImpl: fakeFetch });
  const models = { openai: 'gpt-6.2', anthropic: 'claude-sonnet-4-6', gemini: 'models/gemini-2.5-flash' };
  try {
    for (const [provider, model] of Object.entries(models)) {
      assert.deepEqual((await service.connect(provider, 'secret-' + provider)).map(item => item.id), [model]);
      await service.configure({ enabled: false, provider, model });
      assert.equal(service.publicConfig().connected[provider], true);
      assert.equal(JSON.stringify(state).includes('secret-'), false);
      const result = await service.review({ url: 'https://example.com', screenshot: '1234abcd.jpg', checks: [], diagnostics: {} }, { provider, model });
      assert.equal(result.status, 'complete');
      assert.equal(result.findings.length, 9);
      assert.equal(result.findings[0].id, 'trackers');
    }
    assert.equal(fs.readFileSync(path.join(dataDir, 'ai-secrets.json'), 'utf8').includes('secret-openai'), true);
    const openaiCall = calls.find(call => call.url.endsWith('/v1/responses'));
    assert.match(openaiCall.options.body, /data:image\/jpeg;base64/);
    assert.equal(service.selectedScanConfig(), null);
    assert.deepEqual(service.selectedScanConfig(true), { provider: 'gemini', model: models.gemini });
    service.disconnect('gemini');
    assert.equal(service.publicConfig().connected.gemini, false);
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('KI-Fehler lässt den technischen Scan vollständig erhalten', async () => {
  const site = { id: 'a', url: 'https://example.com', status: 'pending', result: null };
  const state = { sites: [site], exclusions: [], runs: [], settings: { ai: { enabled: true, provider: 'openai', model: 'gpt-6.2' } } };
  const manager = createRunManager({ getState: () => state, save: () => {}, id: () => 'run-1',
    scanSite: async () => ({ status: 'complete', checks: [{ id: 'banner', status: 'pass' }] }),
    reviewAi: async () => { throw new Error('Kontingent erreicht'); },
    isExcluded: () => false, removeScreenshot: () => {} });
  manager.start([site], true);
  for (let i = 0; i < 100 && manager.progress(); i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(site.status, 'complete');
  assert.equal(site.result.checks[0].status, 'pass');
  assert.equal(site.result.aiReview.status, 'error');
  assert.match(site.result.aiReview.error, /Kontingent/);
});
