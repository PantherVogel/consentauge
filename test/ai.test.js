const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAiService, CHECK_IDS } = require('../src/ai');
const { createRunManager } = require('../src/runs');
const { createPricingService, tokenUsage, parseEcbRate } = require('../src/pricing');

test('OpenAI-Fehlercode unterscheidet fehlendes Guthaben von einem Anfragelimit', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'consentauge-ai-error-'));
  let code = 'credit_balance_exhausted';
  const fakeFetch = async url => url.endsWith('/v1/models')
    ? Response.json({ data: [{ id: 'gpt-6.2-sol' }] })
    : Response.json({ error: { type: 'insufficient_quota', code } }, { status: 429 });
  const service = createAiService({ getState: () => ({ settings: {} }), save: () => {}, dataDir,
    screenshotDir: dataDir, fetchImpl: fakeFetch });
  try {
    await service.connect('openai', 'test-key');
    await assert.rejects(service.review({ url: 'https://example.com', checks: [], diagnostics: {} },
      { provider: 'openai', model: 'gpt-6.2-sol' }), /API-Guthaben.*credit_balance_exhausted/);
    code = 'rate_limit_exceeded';
    await assert.rejects(service.review({ url: 'https://example.com', checks: [], diagnostics: {} },
      { provider: 'openai', model: 'gpt-6.2-sol' }), /Zu viele API-Anfragen.*rate_limit_exceeded/);
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('KI-Verbrauch und Euro-Schätzung nutzen Anbieter-Token und EZB-Kurs', async () => {
  const state = { settings: {} };
  const fx = "<Cube time='2026-11-27'><Cube currency='USD' rate='1.1000'/></Cube>";
  let calls = 0;
  const pricing = createPricingService({ getState: () => state, save: () => {}, fetchImpl: async () => { calls++; return new Response(fx); } });
  assert.equal(parseEcbRate(fx).usdPerEur, 1.1);
  const openai = await pricing.estimate('openai', 'gpt-6.2-sol', { usage: {
    input_tokens: 1000, output_tokens: 200, input_tokens_details: { cached_tokens: 100, cache_write_tokens: 50 } } });
  assert.deepEqual([openai.inputTokens, openai.cachedInputTokens, openai.cacheWriteTokens, openai.outputTokens, openai.totalTokens], [1000, 100, 50, 200, 1200]);
  assert.ok(Math.abs(openai.costUsd - .003835) < 1e-10);
  assert.ok(Math.abs(openai.costEur - .003835 / 1.1) < 1e-10);
  const claude = await pricing.estimate('anthropic', 'claude-sonnet-4-6', { usage: {
    input_tokens: 800, cache_read_input_tokens: 100, cache_creation_input_tokens: 100, output_tokens: 200 } });
  assert.equal(claude.totalTokens, 1200);
  const gemini = tokenUsage('gemini', { usageMetadata: { promptTokenCount: 1000, cachedContentTokenCount: 100,
    candidatesTokenCount: 150, thoughtsTokenCount: 50 } });
  assert.equal(gemini.totalTokens, 1200);
  assert.equal(calls, 1, 'EZB-Kurs wird für weitere Scans zwischengespeichert');
  const unpriced = await pricing.estimate('openai', 'gpt-6.2-unknown', { usage: { input_tokens: 10, output_tokens: 5 } });
  assert.equal(unpriced.costEur, null);
  pricing.setRate('openai', 'gpt-6.2-unknown', { input: 1, cached: 0.1, write: 1.25, output: 5 });
  assert.equal((await pricing.estimate('openai', 'gpt-6.2-unknown', { usage: { input_tokens: 10, output_tokens: 5 } })).costEur > 0, true);
});

test('mehrere KI-Scans werden je Prüflauf summiert, auch bei fehlerhafter KI-Antwort', async () => {
  const sites = ['a', 'b'].map(id => ({ id, url: `https://${id}.example`, status: 'pending', result: null }));
  const state = { sites, exclusions: [], runs: [], settings: { ai: { enabled: true, provider: 'openai', model: 'gpt-6.2-sol' } } };
  let calls = 0;
  const manager = createRunManager({ getState: () => state, save: () => {}, id: () => 'run-1',
    scanSite: async () => ({ status: 'complete', checks: [{ id: 'banner', status: 'pass' }] }),
    reviewAi: async () => {
      calls++;
      const usage = { inputTokens: 100, cachedInputTokens: 0, cacheWriteTokens: 0, outputTokens: 20, totalTokens: 120, costEur: .001 };
      if (calls === 2) throw Object.assign(new Error('Ungültige KI-Antwort'), { usage });
      return { status: 'complete', usage };
    },
    isExcluded: () => false, removeScreenshot: () => {} });
  manager.start(sites, true);
  for (let i = 0; i < 100 && manager.progress(); i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.runs[0].usage.totalTokens, 240);
  assert.equal(state.runs[0].usage.costEur, .002);
  assert.equal(state.runs[0].usage.pricedScans, 2);
  assert.equal(state.usageTotals.totalTokens, 240);
  assert.equal(state.usageTotals.costEur, .002);
  assert.equal(sites[1].result.aiReview.usage.totalTokens, 120);
  manager.start([sites[0]], true);
  for (let i = 0; i < 100 && manager.progress(); i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.runs[0].usage.totalTokens, 120);
  assert.equal(state.usageTotals.totalTokens, 360);
  assert.equal(state.usageTotals.costEur, .003);
});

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
      assert.equal(result.findings.length, 8);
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
