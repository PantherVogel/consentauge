const ECB_URL = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml';
const DEFAULT_RATES = Object.freeze({
  openai: {
    'gpt-6.2-sol': { input: 2, cached: 0.1, write: 2.5, output: 10, source: 'https://developers.openai.com/api/docs/models/gpt-6.2-sol' },
    'gpt-6.2-astra': { input: 8, cached: 0.4, write: 10, output: 40, source: 'https://developers.openai.com/api/docs/pricing' },
    'gpt-6.1-sol': { input: 2, cached: 0.1, write: 2.5, output: 10, source: 'https://developers.openai.com/api/docs/pricing' },
    'gpt-6.1-terra': { input: 1, cached: 0.05, write: 1.25, output: 5, source: 'https://developers.openai.com/api/docs/pricing' }
  },
  anthropic: {
    'claude-sonnet-4-6': { input: 3, cached: 0.3, write: 3.75, output: 15, source: 'https://platform.claude.com/docs/en/about-claude/pricing' }
  },
  gemini: {
    'models/gemini-2.5-flash': { input: 0.3, cached: 0.03, write: 0.3, output: 2.5, source: 'https://ai.google.dev/gemini-api/docs/pricing', validUntil: '2026-11-30' }
  }
});

function finiteTokens(value) { return Number.isSafeInteger(value) && value >= 0 ? value : null; }
function tokenUsage(provider, payload) {
  const usage = provider === 'openai' ? payload.usage : provider === 'anthropic' ? payload.usage : payload.usageMetadata;
  if (!usage) return null;
  let input, output, cached, write;
  if (provider === 'openai') {
    input = finiteTokens(usage.input_tokens);
    output = finiteTokens(usage.output_tokens);
    cached = finiteTokens(usage.input_tokens_details?.cached_tokens) ?? 0;
    write = finiteTokens(usage.input_tokens_details?.cache_write_tokens) ?? 0;
  } else if (provider === 'anthropic') {
    input = finiteTokens(usage.input_tokens);
    output = finiteTokens(usage.output_tokens);
    cached = finiteTokens(usage.cache_read_input_tokens) ?? 0;
    write = finiteTokens(usage.cache_creation_input_tokens) ?? 0;
    input = input === null ? null : input + cached + write;
  } else {
    input = finiteTokens(usage.promptTokenCount);
    output = finiteTokens(usage.candidatesTokenCount);
    const thoughts = finiteTokens(usage.thoughtsTokenCount) ?? 0;
    output = output === null ? null : output + thoughts;
    cached = finiteTokens(usage.cachedContentTokenCount) ?? 0;
    write = 0;
  }
  if (input === null || output === null || cached + write > input) return null;
  return { inputTokens: input, cachedInputTokens: cached, cacheWriteTokens: write,
    outputTokens: output, totalTokens: input + output };
}

function validateRates(value) {
  const rates = {};
  for (const key of ['input', 'cached', 'write', 'output']) {
    const number = Number(value?.[key]);
    if (value?.[key] === '' || value?.[key] === null || value?.[key] === undefined || !Number.isFinite(number) || number < 0 || number > 10000)
      throw new Error('Bitte alle vier Preise als Zahlen zwischen 0 und 10.000 USD eingeben.');
    rates[key] = number;
  }
  return rates;
}

function parseEcbRate(xml) {
  const date = xml.match(/<Cube\b[^>]*\btime=['"](\d{4}-\d{2}-\d{2})['"]/i)?.[1];
  const usd = xml.match(/<Cube\b[^>]*\bcurrency=['"]USD['"][^>]*\brate=['"]([\d.]+)['"]/i)?.[1];
  const usdPerEur = Number(usd);
  if (!date || !Number.isFinite(usdPerEur) || usdPerEur < 0.5 || usdPerEur > 2) throw new Error('EZB-Wechselkurs konnte nicht gelesen werden.');
  return { usdPerEur, date, fetchedAt: new Date().toISOString() };
}

function createPricingService({ getState, save, fetchImpl = fetch }) {
  function rateFor(provider, model) {
    const custom = getState().settings?.pricing?.[provider]?.[model];
    if (custom) return { ...custom, kind: 'custom' };
    const standard = DEFAULT_RATES[provider]?.[model];
    if (standard && (!standard.validUntil || new Date().toISOString().slice(0, 10) <= standard.validUntil))
      return { ...standard, kind: 'standard' };
    return null;
  }
  function publicRate(provider, model) { return rateFor(provider, model); }
  function setRate(provider, model, value) {
    if (!['openai', 'anthropic', 'gemini'].includes(provider) || typeof model !== 'string' || model.length > 120)
      throw new Error('Anbieter oder Modell ist ungültig.');
    getState().settings ||= {};
    getState().settings.pricing ||= {};
    getState().settings.pricing[provider] ||= {};
    if (value === null) delete getState().settings.pricing[provider][model];
    else getState().settings.pricing[provider][model] = validateRates(value);
    save();
    return publicRate(provider, model);
  }
  async function exchangeRate() {
    const cached = getState().settings?.exchangeRate;
    if (cached?.usdPerEur && Date.now() - Date.parse(cached.fetchedAt) < 12 * 60 * 60 * 1000) return cached;
    try {
      const response = await fetchImpl(ECB_URL, { signal: AbortSignal.timeout(6000) });
      if (!response.ok) throw new Error(`EZB HTTP ${response.status}`);
      const rate = parseEcbRate(await response.text());
      getState().settings ||= {};
      getState().settings.exchangeRate = rate;
      save();
      return rate;
    } catch { return cached?.usdPerEur ? cached : null; }
  }
  async function estimate(provider, model, payload) {
    const tokens = tokenUsage(provider, payload);
    if (!tokens) return null;
    const rates = rateFor(provider, model);
    if (!rates) return { ...tokens, costEur: null, reason: 'Für dieses Modell ist noch kein Tokenpreis hinterlegt.' };
    const plainInput = tokens.inputTokens - tokens.cachedInputTokens - tokens.cacheWriteTokens;
    const costUsd = (plainInput * rates.input + tokens.cachedInputTokens * rates.cached +
      tokens.cacheWriteTokens * rates.write + tokens.outputTokens * rates.output) / 1_000_000;
    const fx = await exchangeRate();
    if (!fx) return { ...tokens, costUsd, costEur: null, reason: 'EZB-Wechselkurs derzeit nicht verfügbar.', rates };
    return { ...tokens, costUsd, costEur: costUsd / fx.usdPerEur, usdPerEur: fx.usdPerEur,
      rateDate: fx.date, rates };
  }
  return { publicRate, setRate, estimate };
}

module.exports = { createPricingService, tokenUsage, parseEcbRate, validateRates };
