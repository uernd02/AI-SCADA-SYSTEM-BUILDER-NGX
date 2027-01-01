import dns from 'node:dns/promises';
import net from 'node:net';

import {
  AIProvider,
  createProviderError,
  extractJsonObject,
  redactSecrets,
} from './aiProvider.interface.mjs';

export const DEFAULT_OLLAMA_BASE_URL = 'http://127.0.0.1:11434';
export const DEFAULT_OLLAMA_MODEL = 'qwen2.5:3b';
const DEFAULT_CHAT_TIMEOUT_MS = 120000;
const TEST_JSON_TIMEOUT_MS = 45000;
const TAGS_TIMEOUT_MS = 3000;

function isBlockedOllamaIp(ip) {
  const clean = String(ip || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!clean) return true;
  if (clean.startsWith('::ffff:')) {
    return isBlockedOllamaIp(clean.slice(7));
  }
  const kind = net.isIP(clean);
  if (kind === 4) {
    const parts = clean.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 169 && b === 254) return true; // Cloud metadata / link-local 169.254.0.0/16
    if (a >= 224) return true; // Multicast / reserved
    // Block non-loopback unless explicitly allowed via NGX_ALLOW_REMOTE_OLLAMA=true
    if (a !== 127 && process.env.NGX_ALLOW_REMOTE_OLLAMA !== 'true') {
      return true;
    }
    return false;
  }
  if (kind === 6) {
    if (clean === '::' || /^fe[89ab][0-9a-f]:/i.test(clean) || clean.startsWith('ff')) return true;
    if (clean !== '::1' && process.env.NGX_ALLOW_REMOTE_OLLAMA !== 'true') {
      return true;
    }
    return false;
  }
  return true;
}

export function normalizeOllamaBaseUrl(value = DEFAULT_OLLAMA_BASE_URL) {
  const raw = String(value ?? '').trim();
  if (!raw) return DEFAULT_OLLAMA_BASE_URL;
  const trimmed = raw
    .replace(/\/+$/, '')
    .replace(/\/v1$/i, '')
    .replace(/\/+$/, '');
  if (!trimmed) return DEFAULT_OLLAMA_BASE_URL;

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw createProviderError('Invalid Ollama base URL format.', 'VALIDATION', 400);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw createProviderError('Ollama base URL must use http:// or https://.', 'VALIDATION', 400);
  }
  if (parsed.username || parsed.password) {
    throw createProviderError('Ollama base URL must not contain embedded credentials.', 'VALIDATION', 400);
  }
  const host = parsed.hostname.toLowerCase();
  const isLoopbackHost = host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
  if (!isLoopbackHost && process.env.NGX_ALLOW_REMOTE_OLLAMA !== 'true') {
    throw createProviderError(
      'Ollama base URL is restricted to loopback (127.0.0.1 / localhost) unless NGX_ALLOW_REMOTE_OLLAMA=true.',
      'SSRF_BLOCKED',
      403,
    );
  }
  if (net.isIP(host.replace(/^\[|\]$/g, '')) && isBlockedOllamaIp(host)) {
    throw createProviderError('Ollama base URL targets a blocked network address.', 'SSRF_BLOCKED', 403);
  }
  return `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, '')}`;
}

async function assertSafeOllamaTarget(baseUrl) {
  const parsed = new URL(baseUrl);
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (net.isIP(host)) {
    if (isBlockedOllamaIp(host)) {
      throw createProviderError('Ollama target IP is blocked by SSRF policy.', 'SSRF_BLOCKED', 403);
    }
    return;
  }
  const resolved = await dns.lookup(host, { all: true }).catch(() => []);
  if (!resolved.length) {
    throw createProviderError(`Unable to resolve Ollama host "${host}".`, 'NETWORK', 502);
  }
  for (const rec of resolved) {
    if (isBlockedOllamaIp(rec.address)) {
      throw createProviderError('Ollama hostname resolves to a blocked IP address.', 'SSRF_BLOCKED', 403);
    }
  }
}

function combineSignalWithTimeout(signal, timeoutMs) {
  const controller = new AbortController();
  const onAbort = () => controller.abort(signal.reason);
  if (signal) {
    if (signal.aborted) {
      controller.abort(signal.reason);
    } else {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  }
  const timer = timeoutMs > 0
    ? setTimeout(() => controller.abort(createProviderError(`Ollama request timed out after ${Math.round(timeoutMs / 1000)}s.`, 'TIMEOUT', 504)), timeoutMs)
    : null;

  return {
    signal: controller.signal,
    cleanup() {
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    },
  };
}

function isModelInstalled(installedModels, targetModel) {
  const wanted = String(targetModel || '').trim().toLowerCase();
  if (!wanted) return false;
  return installedModels.some((entry) => {
    const id = String(entry.id || '').trim().toLowerCase();
    if (id === wanted) return true;
    // Match implicit :latest tag if caller omitted tag (e.g. "qwen2.5" vs "qwen2.5:latest")
    if (!wanted.includes(':') && id === `${wanted}:latest`) return true;
    return false;
  });
}

function isResponseFormatRejection(status, detail) {
  if (status !== 400 && status !== 422) return false;
  const lower = String(detail || '').toLowerCase();
  return /response_format|format|unsupported|unknown field|invalid/.test(lower);
}

/**
 * Infrastructure Provider: OllamaProvider
 *
 * Speaks the OpenAI-compatible `/v1/chat/completions` protocol and `/api/tags`
 * discovery endpoint directly against a local Ollama daemon (100% offline, zero keys).
 */
export class OllamaProvider extends AIProvider {
  constructor({
    baseUrl = DEFAULT_OLLAMA_BASE_URL,
    defaultModel = DEFAULT_OLLAMA_MODEL,
    maxTokens = 4096,
    timeoutMs = DEFAULT_CHAT_TIMEOUT_MS,
  } = {}) {
    super('ollama');
    this.baseUrl = normalizeOllamaBaseUrl(baseUrl);
    this.defaultModel = String(defaultModel || DEFAULT_OLLAMA_MODEL).trim() || DEFAULT_OLLAMA_MODEL;
    this.maxTokens = Number.isFinite(Number(maxTokens)) && Number(maxTokens) > 0 ? Number(maxTokens) : 4096;
    this.timeoutMs = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : DEFAULT_CHAT_TIMEOUT_MS;
  }

  async _postCompletions({ messages, model, maxTokens, temperature, responseFormat, signal, timeoutMs }) {
    const start = Date.now();
    const targetModel = String(model || this.defaultModel).trim() || this.defaultModel;
    const effectiveTimeout = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : this.timeoutMs;
    const { signal: combinedSignal, cleanup } = combineSignalWithTimeout(signal, effectiveTimeout);

    const body = {
      model: targetModel,
      messages,
      max_tokens: maxTokens || this.maxTokens,
      stream: false,
    };
    if (typeof temperature === 'number' && Number.isFinite(temperature)) {
      body.temperature = temperature;
    }
    if (responseFormat) {
      body.response_format = responseFormat;
    }

    try {
      await assertSafeOllamaTarget(this.baseUrl);
      const response = await fetch(`${this.baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ollama',
        },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: combinedSignal,
      });

      if (!response.ok) {
        const errText = redactSecrets(await response.text().catch(() => '')).slice(0, 240);
        const category = response.status === 404 || /model.*not found/i.test(errText)
          ? 'MODEL'
          : response.status >= 500
            ? 'TEMPORARY'
            : 'REQUEST';
        throw createProviderError(
          `Ollama API error (${response.status}).`,
          category,
          response.status,
          { model: targetModel },
        );
      }

      const data = await response.json();
      const reply = data?.choices?.[0]?.message?.content ?? '';

      return {
        reply,
        model: data?.model || targetModel,
        provider: this.name,
        durationMs: Date.now() - start,
      };
    } catch (error) {
      if (signal?.aborted) {
        throw createProviderError('Ollama request cancelled.', 'CANCELLED', 499, { model: targetModel });
      }
      if (error?.category) throw error;
      if (combinedSignal.aborted || error?.name === 'AbortError' || error?.name === 'TimeoutError') {
        throw createProviderError(
          `Ollama request timed out after ${Math.round(effectiveTimeout / 1000)}s for model "${targetModel}".`,
          'TIMEOUT',
          504,
          { model: targetModel },
        );
      }
      throw createProviderError(
        `Ollama network error at ${this.baseUrl}: ${redactSecrets(error?.message || error)}`,
        'NETWORK',
        502,
        { model: targetModel },
      );
    } finally {
      cleanup();
    }
  }

  async chat({ messages, model, maxTokens, temperature, signal, timeoutMs } = {}) {
    return this._postCompletions({
      messages,
      model,
      maxTokens,
      temperature,
      signal,
      timeoutMs,
    });
  }

  async jsonChat({ systemPrompt, userPrompt, schema, model, maxTokens, signal, timeoutMs } = {}) {
    const start = Date.now();
    const targetModel = String(model || this.defaultModel).trim() || this.defaultModel;
    const baseSystem = String(systemPrompt || 'You are a precise SCADA engineering assistant. Respond ONLY with a valid JSON object.').trim();
    const schemaNote = schema && typeof schema === 'object'
      ? `\n\nReturn a single valid JSON object matching this schema:\n${JSON.stringify(schema)}`
      : '';
    const messages = [
      { role: 'system', content: `${baseSystem}${schemaNote}` },
      { role: 'user', content: String(userPrompt ?? '') },
    ];

    let completion;
    try {
      completion = await this._postCompletions({
        messages,
        model: targetModel,
        maxTokens,
        temperature: 0.1,
        responseFormat: { type: 'json_object' },
        signal,
        timeoutMs,
      });
    } catch (error) {
      // Older Ollama builds may reject `response_format`; retry once without it.
      if (isResponseFormatRejection(error?.status, error?.rawError || error?.message)) {
        completion = await this._postCompletions({
          messages,
          model: targetModel,
          maxTokens,
          temperature: 0.1,
          signal,
          timeoutMs,
        });
      } else {
        throw error;
      }
    }

    const json = extractJsonObject(completion.reply);
    return {
      ok: true,
      json,
      rawReply: completion.reply,
      model: completion.model,
      provider: this.name,
      durationMs: Date.now() - start,
    };
  }

  async _fetchTags(timeoutMs = TAGS_TIMEOUT_MS) {
    await assertSafeOllamaTarget(this.baseUrl);
    const res = await fetch(`${this.baseUrl}/api/tags`, {
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      throw createProviderError(
        `Ollama /api/tags returned HTTP ${res.status}.`,
        'NETWORK',
        res.status,
      );
    }
    const data = await res.json();
    return (Array.isArray(data?.models) ? data.models : []).map((m) => {
      const id = String(m?.name || '').trim();
      const sizeBytes = Number(m?.size || 0);
      const sizeGB = Number.isFinite(sizeBytes) ? Number((sizeBytes / 1e9).toFixed(2)) : 0;
      return {
        id,
        displayName: id,
        sizeGB,
      };
    }).filter((m) => m.id.length > 0);
  }

  async listModels() {
    try {
      return await this._fetchTags(TAGS_TIMEOUT_MS);
    } catch {
      return [];
    }
  }

  async checkHealth() {
    try {
      const installedModels = await this._fetchTags(TAGS_TIMEOUT_MS);
      const modelInstalled = isModelInstalled(installedModels, this.defaultModel);
      return {
        ok: installedModels.length > 0,
        details: {
          reachable: true,
          baseUrl: this.baseUrl,
          defaultModel: this.defaultModel,
          modelInstalled,
          installedModels,
          message: installedModels.length > 0
            ? `Ollama reachable at ${this.baseUrl} (${installedModels.length} model${installedModels.length === 1 ? '' : 's'} installed).`
            : `Ollama reachable at ${this.baseUrl}, but no models are installed yet.`,
        },
      };
    } catch (error) {
      return {
        ok: false,
        details: {
          reachable: false,
          baseUrl: this.baseUrl,
          defaultModel: this.defaultModel,
          modelInstalled: false,
          installedModels: [],
          message: `Ollama unreachable at ${this.baseUrl}: ${redactSecrets(error?.message || error)}`,
        },
      };
    }
  }

  async testConnection(model) {
    const start = Date.now();
    const targetModel = String(model || this.defaultModel).trim() || this.defaultModel;

    let installedModels;
    try {
      installedModels = await this._fetchTags(TAGS_TIMEOUT_MS);
    } catch (error) {
      const message = `Cannot reach local Ollama server at ${this.baseUrl}. Start Ollama and verify the URL. (${redactSecrets(error?.message || error)})`;
      return {
        ok: false,
        provider: this.name,
        baseUrl: this.baseUrl,
        model: targetModel,
        reachable: false,
        modelInstalled: false,
        installedModels: [],
        durationMs: Date.now() - start,
        category: 'NETWORK',
        error: message,
        message,
      };
    }

    const installed = isModelInstalled(installedModels, targetModel);
    if (!installed) {
      const availableNote = installedModels.length
        ? ` Installed models: ${installedModels.map((m) => m.id).join(', ')}.`
        : ' No models are currently pulled in Ollama.';
      const message = `Ollama is reachable at ${this.baseUrl}, but model "${targetModel}" is not installed. Run "ollama pull ${targetModel}".${availableNote}`;
      return {
        ok: false,
        provider: this.name,
        baseUrl: this.baseUrl,
        model: targetModel,
        reachable: true,
        modelInstalled: false,
        installedModels,
        durationMs: Date.now() - start,
        category: 'MODEL',
        error: message,
        message,
      };
    }

    try {
      const check = await this.jsonChat({
        systemPrompt: 'You are a health check endpoint. Reply ONLY with the exact JSON object {"ok": true}.',
        userPrompt: 'Return {"ok": true}',
        model: targetModel,
        maxTokens: 64,
        timeoutMs: TEST_JSON_TIMEOUT_MS,
      });
      return {
        ok: true,
        provider: this.name,
        baseUrl: this.baseUrl,
        model: targetModel,
        usedModel: check.model,
        reachable: true,
        modelInstalled: true,
        installedModels,
        durationMs: Date.now() - start,
        json: check.json,
        message: `Ollama connection OK (${check.model} returned valid JSON in ${check.durationMs}ms).`,
      };
    } catch (error) {
      const message = redactSecrets(error?.message || 'Ollama JSON check failed.');
      return {
        ok: false,
        provider: this.name,
        baseUrl: this.baseUrl,
        model: targetModel,
        reachable: true,
        modelInstalled: true,
        installedModels,
        durationMs: Date.now() - start,
        category: error?.category || 'REQUEST',
        status: error?.status || 500,
        error: message,
        message,
      };
    }
  }
}
