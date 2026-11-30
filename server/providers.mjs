import {readFileSync, writeFileSync, renameSync, mkdirSync, unlinkSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {DomainError} from './database.mjs';

const MAX_PROVIDERS = 12;
const loopback = host => host === '127.0.0.1' || host === 'localhost' || host === '::1';
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(value);
const text = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';

function parseUrl(raw) {
  let url;
  try { url = new URL(String(raw ?? '').trim()); } catch { throw new DomainError('provider_invalid_url'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new DomainError('provider_invalid_url');
  if (url.username || url.password || url.search || url.hash) throw new DomainError('provider_invalid_url');
  if (url.protocol === 'http:' && !loopback(url.hostname)) throw new DomainError('provider_https_required');
  return url.href.replace(/\/+$/, '');
}

const number = (value, fallback = 0) => {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100000) throw new DomainError('provider_invalid_price');
  return parsed;
};

/** Providers are local configuration; keys never leave this file and are never returned by the API. */
export class ProviderStore {
  constructor(path, {fetcher = fetch, cloudConfigPath = null} = {}) {
    this.path = path; this.fetcher = fetcher; this.cloudConfigPath = cloudConfigPath;
    this.state = null; this.benchmarkRunning = false;
  }

  empty() { return {revision: randomUUID(), mode: 'primary', providers: [], autoBenchmarkMinutes: 10, lastBenchmarkAt: null}; }

  read() {
    if (this.state) return this.state;
    let raw;
    try { raw = JSON.parse(readFileSync(this.path, 'utf8')); }
    catch (error) {
      if (error.code !== 'ENOENT') throw new DomainError('providers_unreadable', 503);
      raw = this.migrate();
    }
    if (!raw || !Array.isArray(raw.providers) || !validId(raw.revision)) throw new DomainError('providers_unreadable', 503);
    this.state = {
      revision: raw.revision, mode: raw.mode === 'auto' ? 'auto' : 'primary',
      providers: raw.providers.filter(item => item && validId(item.id)).map(item => ({
        ...item,
        models: Array.isArray(item.models) ? item.models.filter(model => typeof model === 'string' && model) : (typeof item.model === 'string' && item.model ? [item.model] : []),
      })),
      autoBenchmarkMinutes: Number.isSafeInteger(raw.autoBenchmarkMinutes) && raw.autoBenchmarkMinutes >= 0 && raw.autoBenchmarkMinutes <= 1440 ? raw.autoBenchmarkMinutes : 10,
      lastBenchmarkAt: typeof raw.lastBenchmarkAt === 'string' ? raw.lastBenchmarkAt : null,
    };
    return this.state;
  }

  /** One-time import of the legacy single cloud configuration as the first provider. */
  migrate() {
    const state = this.empty();
    if (!this.cloudConfigPath) return state;
    try {
      const legacy = JSON.parse(readFileSync(this.cloudConfigPath, 'utf8'));
      if (typeof legacy.baseUrl === 'string' && typeof legacy.model === 'string' && typeof legacy.apiKey === 'string') {
        state.providers.push({
          id: randomUUID(), name: '主 Provider（云端）', kind: 'cloud',
          baseUrl: legacy.baseUrl, model: legacy.model, apiKey: legacy.apiKey,
          priceIn: 0, priceOut: 0, enabled: true, priority: 1, notes: '从旧版云模型配置迁移',
          metrics: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
        });
      }
    } catch { /* no legacy config is a valid empty start */ }
    return state;
  }

  writeRaw(next) {
    this.state = next;
    mkdirSync(dirname(this.path), {recursive: true});
    const temp = this.path + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(temp, JSON.stringify(this.state), {flag: 'wx', mode: 0o600});
      renameSync(temp, this.path);
    } catch {
      try { unlinkSync(temp); } catch {}
      throw new DomainError('providers_save_failed', 503);
    }
    return this.state;
  }

  write(next) {
    return this.writeRaw({...next, revision: randomUUID()});
  }

  redact(provider) {
    const {apiKey, ...rest} = provider;
    return {...rest, hasKey: typeof apiKey === 'string' && apiKey.length > 0, models: Array.isArray(provider.models) ? provider.models : (provider.model ? [provider.model] : [])};
  }

  status() {
    const state = this.read();
    return {
      mode: state.mode, revision: state.revision,
      providers: state.providers.map(provider => this.redact(provider)),
      activeId: this.active(state)?.id ?? null,
      autoBenchmarkMinutes: state.autoBenchmarkMinutes,
      lastBenchmarkAt: state.lastBenchmarkAt,
    };
  }

  find(id) { return this.read().providers.find(provider => provider.id === id) ?? null; }

  save(input) {
    const state = this.read();
    const existing = typeof input?.id === 'string' ? this.find(input.id) : null;
    if (input?.id && !existing) throw new DomainError('provider_not_found', 404);
    if (!existing && state.providers.length >= MAX_PROVIDERS) throw new DomainError('provider_limit', 409);
    const name = text(input?.name, 80);
    if (!name) throw new DomainError('provider_invalid_name');
    const kind = input?.kind === 'local' ? 'local' : 'cloud';
    const baseUrl = parseUrl(input?.baseUrl);
    const selectedModels = Array.isArray(input?.models)
      ? input.models.map(model => text(model, 200)).filter(Boolean)
      : [];
    const primaryModel = text(input?.model, 200) || selectedModels[0] || '';
    const models = [...new Set([primaryModel, ...selectedModels].filter(Boolean))].slice(0, 100);
    if (!models.length) throw new DomainError('provider_invalid_model');
    const model = models[0];
    const apiKey = input?.apiKey === undefined || input.apiKey === '' ? (existing?.apiKey ?? '') : String(input.apiKey).trim();
    if (!apiKey && kind === 'cloud' && !loopback(new URL(baseUrl).hostname)) throw new DomainError('provider_key_required');
    if (apiKey.length > 4096) throw new DomainError('provider_invalid_key');
    const priority = Number.isSafeInteger(Number(input?.priority)) && Number(input.priority) >= 1 && Number(input.priority) <= 99
      ? Number(input.priority) : (existing?.priority ?? Math.min(99, state.providers.length + 1));
    const provider = {
      id: existing?.id ?? randomUUID(), name, kind, baseUrl, model, models, apiKey,
      priceIn: number(input?.priceIn, existing?.priceIn ?? 0),
      priceOut: number(input?.priceOut, existing?.priceOut ?? 0),
      pricePerRequest: number(input?.pricePerRequest, existing?.pricePerRequest ?? 0),
      enabled: input?.enabled === undefined ? (existing?.enabled ?? true) : input.enabled === true,
      priority, notes: text(input?.notes, 300),
      metrics: existing?.metrics ?? null,
      billing: existing?.billing ?? null,
      createdAt: existing?.createdAt ?? new Date().toISOString(), updatedAt: new Date().toISOString(),
    };
    const providers = existing
      ? state.providers.map(item => item.id === provider.id ? provider : item)
      : [...state.providers, provider];
    this.write({mode: state.mode, providers, autoBenchmarkMinutes: state.autoBenchmarkMinutes, lastBenchmarkAt: state.lastBenchmarkAt});
    return this.redact(provider);
  }

  remove(id) {
    if (!validId(id)) throw new DomainError('provider_not_found', 404);
    const state = this.read();
    if (!state.providers.some(provider => provider.id === id)) throw new DomainError('provider_not_found', 404);
    this.write({mode: state.mode, providers: state.providers.filter(provider => provider.id !== id), autoBenchmarkMinutes: state.autoBenchmarkMinutes, lastBenchmarkAt: state.lastBenchmarkAt});
    return {removed: true};
  }

  setSchedule(minutes) {
    const value = Number(minutes);
    if (!Number.isSafeInteger(value) || value < 0 || value > 1440) throw new DomainError('provider_invalid_schedule');
    const state = this.read();
    this.write({mode: state.mode, providers: state.providers, autoBenchmarkMinutes: value, lastBenchmarkAt: state.lastBenchmarkAt});
    return this.status();
  }

  /** Ask an OpenAI-compatible relay for its own usage/subscription figures, when it exposes them. */
  async billing(id) {
    const provider = this.find(id);
    if (!provider) throw new DomainError('provider_not_found', 404);
    const get = async suffix => {
      const response = await this.fetcher(provider.baseUrl + suffix, {
        headers: {...(provider.apiKey ? {Authorization: 'Bearer ' + provider.apiKey} : {})},
        signal: AbortSignal.timeout(15000), redirect: 'error',
      });
      if (!response.ok) return null;
      return response.json().catch(() => null);
    };
    const usage = await get('/dashboard/billing/usage').catch(() => null);
    const subscription = await get('/dashboard/billing/subscription').catch(() => null);
    const state = this.read();
    const target = state.providers.find(item => item.id === id);
    target.billing = {
      at: new Date().toISOString(),
      usageRaw: typeof usage?.total_usage === 'number' ? usage.total_usage : null,
      hasPaymentMethod: subscription?.has_payment_method === true,
      hardLimitUsd: typeof subscription?.hard_limit_usd === 'number' ? subscription.hard_limit_usd : null,
      ok: usage !== null || subscription !== null,
    };
    target.updatedAt = new Date().toISOString();
    this.writeRaw({mode: state.mode, revision: state.revision, providers: state.providers, autoBenchmarkMinutes: state.autoBenchmarkMinutes, lastBenchmarkAt: state.lastBenchmarkAt});
    return target.billing;
  }

  setMode(mode) {
    if (!['primary', 'auto'].includes(mode)) throw new DomainError('provider_invalid_mode');
    const state = this.read();
    this.write({mode, providers: state.providers, autoBenchmarkMinutes: state.autoBenchmarkMinutes, lastBenchmarkAt: state.lastBenchmarkAt});
    return this.status();
  }

  setActive(id) {
    const state = this.read();
    const target = state.providers.find(provider => provider.id === id);
    if (!target) throw new DomainError('provider_not_found', 404);
    const providers = state.providers.map(provider => provider.id === id ? {...provider, priority: 1, updatedAt: new Date().toISOString()} : (provider.priority === 1 ? {...provider, priority: 2, updatedAt: new Date().toISOString()} : provider));
    this.write({mode: state.mode, providers, autoBenchmarkMinutes: state.autoBenchmarkMinutes, lastBenchmarkAt: state.lastBenchmarkAt});
    return this.status();
  }

  score(provider) {
    const metrics = provider.metrics;
    if (!metrics || !metrics.samples) return 100 - provider.priority;
    const success = Number(metrics.successRate ?? 0) * 60;
    const latencyPenalty = Math.min(30, Number(metrics.lastLatencyMs ?? 0) / 1000 * 2);
    const cost = Number(metrics.lastCost ?? 0);
    const costPenalty = Math.min(20, cost * 100);
    return success - latencyPenalty - costPenalty - provider.priority * 0.5;
  }

  active(state = this.read()) {
    const enabled = state.providers.filter(provider => provider.enabled).sort((a, b) => a.priority - b.priority);
    if (!enabled.length) return null;
    if (state.mode === 'primary') return enabled[0];
    return [...enabled].sort((a, b) => this.score(b) - this.score(a))[0] ?? enabled[0];
  }

  /** The active provider first, then the remaining enabled ones in priority order. */
  candidates() {
    const state = this.read();
    const active = this.active(state);
    if (!active) return [];
    const rest = state.providers.filter(provider => provider.enabled && provider.id !== active.id).sort((a, b) => a.priority - b.priority);
    return [active, ...rest];
  }

  activeConfig() {
    const provider = this.active();
    if (!provider) throw new DomainError('cloud_not_configured', 503);
    return {revision: this.read().revision, providerId: provider.id, providerName: provider.name, baseUrl: provider.baseUrl, model: provider.model, apiKey: provider.apiKey};
  }

  record(providerId, {ok, latencyMs, usage, cost}) {
    const state = this.read();
    const provider = state.providers.find(item => item.id === providerId);
    if (!provider) return;
    const previous = provider.metrics ?? {samples: 0, successes: 0};
    const samples = previous.samples + 1;
    const successes = previous.successes + (ok ? 1 : 0);
    provider.metrics = {
      samples, successes, successRate: successes / samples,
      lastLatencyMs: ok ? Math.round(latencyMs) : previous.lastLatencyMs ?? null,
      tokensPerSecond: ok && usage?.completion_tokens ? Math.round((usage.completion_tokens / (Math.max(latencyMs,1) / 1000)) * 10) / 10 : previous.tokensPerSecond ?? null,
      lastCost: ok ? Math.round(cost * 1e6) / 1e6 : previous.lastCost ?? null,
      lastTestAt: new Date().toISOString(),
    };
    provider.updatedAt = new Date().toISOString();
    // Metrics are runtime data: persist them without changing the configuration revision.
    this.writeRaw({mode: state.mode, revision: state.revision, providers: state.providers, autoBenchmarkMinutes: state.autoBenchmarkMinutes, lastBenchmarkAt: state.lastBenchmarkAt});
  }

  estimateCost(provider, usage) {
    const input = Number(usage?.prompt_tokens ?? 0);
    const output = Number(usage?.completion_tokens ?? 0);
    return (input / 1e6) * Number(provider.priceIn ?? 0) + (output / 1e6) * Number(provider.priceOut ?? 0) + Number(provider.pricePerRequest ?? 0);
  }

  /** Query an OpenAI-compatible endpoint for its model catalog. The key is never returned. */
  async discoverModels(input = {}) {
    const existing = typeof input.id === 'string' ? this.find(input.id) : null;
    const baseUrl = parseUrl(input.baseUrl ?? existing?.baseUrl);
    const apiKey = input.apiKey === undefined || input.apiKey === '' ? (existing?.apiKey ?? '') : String(input.apiKey).trim();
    if (!apiKey && !loopback(new URL(baseUrl).hostname)) throw new DomainError('provider_key_required');
    let response;
    try {
      response = await this.fetcher(baseUrl + '/models', {
        redirect: 'error',
        headers: apiKey ? {Authorization: 'Bearer ' + apiKey} : {},
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      throw new DomainError('provider_unreachable', 502);
    }
    if (!response.ok) {
      throw new DomainError(({401: 'provider_auth_failed', 403: 'provider_auth_failed', 404: 'provider_models_unavailable', 429: 'provider_rate_limited'})[response.status] ?? 'provider_models_failed', 502);
    }
    const body = await response.json().catch(() => null);
    const rows = Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : [];
    const models = [...new Set(rows.map(row => typeof row === 'string' ? row : (row?.id ?? row?.name)).filter(model => typeof model === 'string' && model.trim()).map(model => model.trim().slice(0, 200)))].slice(0, 200);
    if (!models.length) throw new DomainError('provider_models_empty', 404);
    return {baseUrl, models};
  }

  async test(id) {
    const provider = this.find(id);
    if (!provider) throw new DomainError('provider_not_found', 404);
    const payload = {model: provider.model, stream: false, max_tokens: 256, messages: [{role: 'user', content: '连接测试：请只回复 OK。'}]};
    const started = Date.now();
    try {
      const response = await this.fetcher(provider.baseUrl + '/chat/completions', {
        method: 'POST', redirect: 'error',
        headers: {'Content-Type': 'application/json', ...(provider.apiKey ? {Authorization: 'Bearer ' + provider.apiKey} : {})},
        body: JSON.stringify(payload), signal: AbortSignal.timeout(20000),
      });
      const latencyMs = Date.now() - started;
      if (!response.ok) {
        this.record(provider.id, {ok: false, latencyMs, cost: 0});
        throw new DomainError(({401: 'provider_auth_failed', 403: 'provider_auth_failed', 404: 'provider_endpoint_missing', 429: 'provider_rate_limited'})[response.status] ?? 'provider_upstream_failed', 502);
      }
      const body = await response.json().catch(() => null);
      const choice = body?.choices?.[0];
      const reply = choice?.message?.content ?? choice?.message?.reasoning_content ?? '';
      if (!Array.isArray(body?.choices) || !body.choices.length || !choice?.message) {
        this.record(provider.id, {ok: false, latencyMs, cost: 0});
        throw new DomainError('provider_invalid_response', 502);
      }
      const usage = body?.usage ?? {};
      const cost = this.estimateCost(provider, usage);
      this.record(provider.id, {ok: true, latencyMs, usage, cost});
      const updated = this.find(id)?.metrics ?? null;
      return {id: provider.id, ok: true, latencyMs, tokensPerSecond: updated?.tokensPerSecond ?? null, estimatedCost: cost, usage, reply: String(reply).slice(0, 120)};
    } catch (error) {
      if (error instanceof DomainError) throw error;
      this.record(provider.id, {ok: false, latencyMs: Date.now() - started, cost: 0});
      throw new DomainError(error.name === 'TimeoutError' ? 'provider_timeout' : 'provider_unreachable', 503);
    }
  }

  async benchmark() {
    if (this.benchmarkRunning) throw new DomainError('provider_benchmark_busy', 409);
    this.benchmarkRunning = true;
    try {
      const state = this.read();
      const results = [];
      for (const provider of state.providers.filter(item => item.enabled).sort((a, b) => a.priority - b.priority)) {
        try { results.push(await this.test(provider.id)); }
        catch (error) { results.push({id: provider.id, ok: false, code: error.code ?? 'provider_failed'}); }
      }
      const finalState = this.read();
      this.writeRaw({mode: finalState.mode, revision: finalState.revision, providers: finalState.providers, autoBenchmarkMinutes: finalState.autoBenchmarkMinutes, lastBenchmarkAt: new Date().toISOString()});
      return {mode: this.read().mode, results, status: this.status()};
    } finally { this.benchmarkRunning = false; }
  }
}
