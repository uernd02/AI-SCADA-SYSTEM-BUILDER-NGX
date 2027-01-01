import {
  AIProvider,
  createProviderError,
  extractJsonObject,
  redactSecrets,
} from './aiProvider.interface.mjs';

// Bounded Gemini REST transport reused from AI-scada-system-builder-2/server/geminiTransport.mjs
// API reference: https://ai.google.dev/api/models
const BASE = 'https://generativelanguage.googleapis.com/v1beta';

export const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';
export const GEMINI_DEFAULTS = Object.freeze({
  timeoutMs: 90000,
  totalTimeoutMs: 180000,
  maxAttempts: 4,
});

const finite = (n, fallback, min, max) => (
  Number.isFinite(Number(n)) && Number(n) > 0
    ? Math.max(min, Math.min(max, Number(n)))
    : fallback
);

export function normalizeGeminiApiKey(value = '') {
  let key = String(value ?? '').trim();
  // Normalize harmless wrappers users sometimes paste from .env or curl examples.
  key = key.replace(/^GEMINI_API_KEY\s*=\s*/i, '').trim();
  key = key.replace(/^Bearer\s+/i, '').trim();
  if ((key.startsWith('"') && key.endsWith('"')) || (key.startsWith("'") && key.endsWith("'"))) {
    key = key.slice(1, -1).trim();
  }
  return key;
}

export function clampGeminiTimeoutSeconds(value, fallback = 90) {
  return Math.round(finite(value, fallback, 15, 180));
}

export function geminiRequestOptions(input = {}, defaults = {}) {
  return {
    timeoutMs: finite(
      input.geminiTimeoutSeconds === undefined ? defaults.timeoutMs : Number(input.geminiTimeoutSeconds) * 1000,
      GEMINI_DEFAULTS.timeoutMs,
      15000,
      180000,
    ),
    totalTimeoutMs: finite(defaults.totalTimeoutMs, GEMINI_DEFAULTS.totalTimeoutMs, 15000, 300000),
    allowFallback: input.geminiFallback !== false,
    signal: input.signal,
    deadline: input.deadline,
  };
}

export function redactGeminiMessage(message, apiKey = '') {
  return redactSecrets(message, apiKey ? [apiKey] : []);
}

export function classifyGeminiError(error = {}) {
  if (error.category) return error.category;
  const status = Number(error.status || 0);
  const text = String(error.message || '').toLowerCase();
  if (status === 499) return 'CANCELLED';
  if ([401, 403].includes(status) || /api key|authentication|permission|unauth/.test(text)) return 'AUTH';
  if (status === 429 || /quota|rate limit|resource_exhausted/.test(text)) return 'QUOTA';
  if ([408, 504].includes(status) || /timed out|timeout|deadline/.test(text)) return 'TIMEOUT';
  if (/fetch failed|network|dns|econn|enotfound|socket/.test(text)) return 'NETWORK';
  if (status >= 500 || /high demand|temporarily unavailable|service unavailable|overloaded/.test(text) || error.geminiStatus === 'UNAVAILABLE') return 'TEMPORARY';
  if (status === 404 || /model.*not found|not supported.*generatecontent/.test(text)) return 'MODEL';
  if (/blocked|no candidates|no text|json|unexpected response/.test(text)) return 'RESPONSE';
  return 'REQUEST';
}

export function isTemporaryGeminiError(error) {
  return ['TIMEOUT', 'NETWORK', 'TEMPORARY', 'QUOTA'].includes(classifyGeminiError(error)) && !error?.hardQuota;
}

function retryAfter(response, payload) {
  const header = response.headers?.get?.('retry-after');
  const seconds = Number(header);
  const fromHeader = header ? (Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now()) : 0;
  const info = payload?.error?.details?.find((d) => d['@type']?.endsWith('google.rpc.RetryInfo'));
  const fromBody = typeof info?.retryDelay === 'string'
    ? parseFloat(info.retryDelay) * 1000
    : Number(info?.retryDelay?.seconds || 0) * 1000;
  return Math.max(0, Number.isFinite(fromHeader) ? fromHeader : 0, Number.isFinite(fromBody) ? fromBody : 0);
}

function checkCancelled(signal) {
  if (signal?.aborted) throw createProviderError('Gemini request cancelled.', 'CANCELLED', 499);
}

async function pause(ms, signal) {
  checkCancelled(signal);
  if (!ms) return;
  await new Promise((resolve, reject) => {
    const cancel = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      reject(createProviderError('Gemini request cancelled.', 'CANCELLED', 499));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', cancel);
      resolve();
    }, ms);
    signal?.addEventListener('abort', cancel, { once: true });
  });
}

async function requestJson(url, { apiKey, body, timeoutMs, signal, model }) {
  checkCancelled(signal);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(cancel, Math.max(1, timeoutMs));
  try {
    const response = await fetch(url, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: controller.signal,
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      const message = redactGeminiMessage(payload?.error?.message || `Gemini HTTP ${response.status}`, apiKey);
      const error = createProviderError(message, '', response.status, {
        model,
        geminiStatus: payload?.error?.status,
        retryAfterMs: retryAfter(response, payload),
      });
      error.category = classifyGeminiError(error);
      error.hardQuota = response.status === 429 && (
        /per.?day|daily|billing|payment|limit:\s*0\b/.test(message.toLowerCase())
        || payload?.error?.details?.some((d) => d.violations?.some((v) => /per.?day/i.test(v.quotaId || '')))
      );
      throw error;
    }
    if (!payload || typeof payload !== 'object') {
      throw createProviderError('Gemini returned an invalid JSON response.', 'RESPONSE', 502, { model });
    }
    return payload;
  } catch (error) {
    checkCancelled(signal);
    if (controller.signal.aborted || ['AbortError', 'TimeoutError'].includes(error?.name)) {
      throw createProviderError(`Gemini request timed out after ${Math.round(timeoutMs / 1000)} seconds.`, 'TIMEOUT', 504, { model });
    }
    error.message = redactGeminiMessage(error.message, apiKey);
    error.category ||= classifyGeminiError(error);
    if (error.category === 'NETWORK') error.status = 502;
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

const modelId = (value) => String(value || '').trim().replace(/^models\//, '');
const textModel = (m) => /^gemini-[a-z0-9._-]+$/i.test(m.id) && !/image|audio|tts|live|robotics|embedding/i.test(m.id);

export async function listGeminiModels({ apiKey, signal, timeoutMs = 8000, maxAttempts = 1 } = {}) {
  const normalizedKey = normalizeGeminiApiKey(apiKey);
  if (!normalizedKey) {
    throw createProviderError('Gemini API key is required. Add it in AI Provider Settings or GEMINI_API_KEY.', 'AUTH', 400);
  }
  const deadline = Date.now() + timeoutMs;
  const models = [];
  const seen = new Set();
  let pageToken;

  do {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw createProviderError('Gemini model discovery timed out. You can still enter a model ID manually.', 'TIMEOUT', 504);
    }
    const query = new URLSearchParams({ pageSize: '1000', ...(pageToken ? { pageToken } : {}) });
    let data;
    for (let attempt = 1; ; attempt += 1) {
      const budget = deadline - Date.now();
      if (budget <= 0) throw createProviderError('Gemini model discovery timed out.', 'TIMEOUT', 504);
      try {
        data = await requestJson(`${BASE}/models?${query}`, { apiKey: normalizedKey, signal, timeoutMs: budget });
        break;
      } catch (error) {
        const delay = Math.max(error.retryAfterMs || 0, 1000 * 2 ** (attempt - 1) + Math.floor(Math.random() * 250));
        if (!isTemporaryGeminiError(error) || attempt >= Math.min(4, maxAttempts) || Date.now() + delay >= deadline) {
          throw error;
        }
        await pause(delay, signal);
      }
    }
    if (!Array.isArray(data.models)) {
      throw createProviderError('Gemini model discovery returned no model list.', 'MODEL', 502);
    }
    for (const m of data.models) {
      const id = modelId(m.name);
      const entry = { id, displayName: m.displayName || id };
      if (m.supportedGenerationMethods?.includes('generateContent') && textModel(entry) && !models.some((x) => x.id === entry.id)) {
        models.push(entry);
      }
    }
    pageToken = data.nextPageToken;
    if (pageToken && seen.has(pageToken)) {
      throw createProviderError('Gemini model discovery repeated a page.', 'RESPONSE', 502);
    }
    if (pageToken) seen.add(pageToken);
    if (seen.size > 10) {
      throw createProviderError('Gemini model discovery exceeded its page limit.', 'RESPONSE', 502);
    }
  } while (pageToken);

  return models;
}

function configForModel(model, config = {}) {
  const result = { ...config };
  // Gemini 3+ uses provider-default sampling; strip deprecated sampling fields.
  if (/^gemini-[3-9](?:[.-]|$)/.test(model)) {
    delete result.temperature;
    delete result.topP;
    delete result.topK;
  }
  return result;
}

export async function postGeminiWithFallback({
  apiKey,
  model,
  contents,
  systemInstruction,
  generationConfig,
  timeoutMs = GEMINI_DEFAULTS.timeoutMs,
  totalTimeoutMs = GEMINI_DEFAULTS.totalTimeoutMs,
  maxAttempts = GEMINI_DEFAULTS.maxAttempts,
  allowFallback = true,
  fallbackToAnyTextModel = false,
  signal,
  deadline: outerDeadline,
}) {
  const normalizedKey = normalizeGeminiApiKey(apiKey);
  if (!normalizedKey) {
    throw createProviderError('Gemini API key is required. Add it in AI Provider Settings or GEMINI_API_KEY.', 'AUTH', 400);
  }
  const requestedModel = modelId(model);
  if (!/^[a-z0-9._-]+$/i.test(requestedModel)) {
    throw createProviderError('Enter a valid Gemini model ID in AI Provider Settings.', 'MODEL', 400);
  }

  const deadline = Math.min(Date.now() + totalTimeoutMs, outerDeadline ?? Infinity);
  const attempts = [];
  const queue = [requestedModel];
  const unavailable = new Set();
  let discovered = false;
  let discoveryWarning;
  let lastError;
  let delay = 0;

  while (attempts.length < maxAttempts && queue.length) {
    checkCancelled(signal);
    if (Date.now() + delay >= deadline) break;
    await pause(delay, signal);
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;

    const candidate = queue.shift();
    const started = Date.now();
    try {
      const body = {
        contents,
        generationConfig: configForModel(candidate, generationConfig),
      };
      if (systemInstruction) {
        body.systemInstruction = systemInstruction;
      }
      const payload = await requestJson(`${BASE}/models/${encodeURIComponent(candidate)}:generateContent`, {
        apiKey: normalizedKey,
        model: candidate,
        signal,
        timeoutMs: Math.min(timeoutMs, remaining),
        body,
      });
      return {
        payload,
        selectedModel: requestedModel,
        usedModel: candidate,
        fallbackUsed: candidate !== requestedModel,
        attempts,
        discoveryWarning,
      };
    } catch (error) {
      error.category ||= classifyGeminiError(error);
      attempts.push({
        model: candidate,
        retry: attempts.filter((a) => a.model === candidate).length + 1,
        temporary: isTemporaryGeminiError(error),
        status: error.status,
        category: error.category,
        message: redactGeminiMessage(error.message, normalizedKey),
        elapsedMs: Date.now() - started,
      });
      lastError = error;
      if (!isTemporaryGeminiError(error) && error.category !== 'MODEL') {
        error.attempts = attempts;
        throw error;
      }
      if (error.category === 'MODEL') unavailable.add(candidate);

      if (allowFallback && !discovered && Date.now() < deadline) {
        discovered = true;
        try {
          const available = await listGeminiModels({
            apiKey: normalizedKey,
            signal,
            timeoutMs: Math.min(8000, deadline - Date.now()),
          });
          const alternatives = available
            .map((m) => m.id)
            .filter((id) => id !== requestedModel && (fallbackToAnyTextModel || /flash/i.test(id)))
            .sort((a, b) => (
              Number(/preview|exp/i.test(a)) - Number(/preview|exp/i.test(b))
              || Number(!/lite/i.test(a)) - Number(!/lite/i.test(b))
              || b.localeCompare(a, undefined, { numeric: true })
            ));
          queue.push(...alternatives.slice(0, fallbackToAnyTextModel ? Math.max(0, maxAttempts - attempts.length) : 2));
        } catch (discoveryError) {
          if (['AUTH', 'CANCELLED'].includes(discoveryError.category)) {
            discoveryError.attempts = attempts;
            throw discoveryError;
          }
          discoveryWarning = redactGeminiMessage(discoveryError.message, normalizedKey);
        }
      }
      if (!queue.length && !unavailable.has(requestedModel)) queue.push(requestedModel);
      delay = Math.max(
        error.retryAfterMs || 0,
        Math.min(8000, 1000 * 2 ** (attempts.length - 1)) + Math.floor(Math.random() * 250),
      );
    }
  }

  const category = lastError?.category || 'TIMEOUT';
  const guidance = {
    TIMEOUT: 'The response exceeded the request time limit. Check connectivity or increase Request timeout in AI Provider Settings.',
    TEMPORARY: 'Google reported temporary service unavailability. Retry later, or switch provider.',
    QUOTA: 'The Gemini rate/quota limit was reached. Wait for reset or check API project quota.',
    NETWORK: 'The app server could not reach Gemini reliably. Check network, proxy, and firewall.',
    MODEL: 'The model is unavailable for generateContent. Load available models in AI Provider Settings.',
  }[category] || 'Check AI Provider Settings and retry.';

  const tried = [...new Set(attempts.map((a) => a.model))];
  throw createProviderError(
    redactGeminiMessage(
      `Gemini ${category.toLowerCase()}: ${guidance} Tried ${tried.join(' -> ') || requestedModel} (${attempts.length} attempts). Last error: ${lastError?.message || 'Total request time limit reached.'}`,
      normalizedKey,
    ),
    category,
    lastError?.status || 504,
    { attempts, geminiStatus: lastError?.geminiStatus, discoveryWarning },
  );
}

function messagesToGeminiPayload(messages = []) {
  const systemParts = [];
  const contents = [];

  for (const msg of messages) {
    if (!msg || typeof msg.content !== 'string') continue;
    const role = String(msg.role || 'user').toLowerCase();
    if (role === 'system') {
      systemParts.push({ text: msg.content });
    } else {
      contents.push({
        role: role === 'assistant' || role === 'model' ? 'model' : 'user',
        parts: [{ text: msg.content }],
      });
    }
  }

  if (contents.length === 0) {
    contents.push({ role: 'user', parts: [{ text: '' }] });
  }

  return {
    systemInstruction: systemParts.length ? { parts: systemParts } : undefined,
    contents,
  };
}

function extractGeminiReply(payload, model) {
  const candidates = Array.isArray(payload?.candidates) ? payload.candidates : [];
  if (candidates.length === 0) {
    const blocked = payload?.promptFeedback?.blockReason;
    if (blocked) {
      throw createProviderError(`Gemini blocked this request (${blocked}).`, 'RESPONSE', 400, { model });
    }
    throw createProviderError('Gemini returned no candidates.', 'RESPONSE', 502, { model });
  }
  const text = candidates[0]?.content?.parts
    ?.map((part) => (typeof part?.text === 'string' ? part.text : ''))
    .join('')
    .trim() || '';
  if (!text) {
    const finish = candidates[0]?.finishReason;
    throw createProviderError(
      `Gemini returned no text content${finish ? ` (finishReason: ${finish})` : ''}.`,
      'RESPONSE',
      502,
      { model },
    );
  }
  return text;
}

/**
 * Infrastructure Provider: GeminiProvider
 *
 * Uses Google Generative Language REST API with Flash fallback, Gemini 3+
 * sampling-field stripping, bounded timeout (15..180s), and key redaction.
 */
export class GeminiProvider extends AIProvider {
  constructor({
    apiKey = '',
    defaultModel = DEFAULT_GEMINI_MODEL,
    timeoutSeconds = 90,
    allowFallback = true,
    maxTokens = 4096,
  } = {}) {
    super('gemini');
    this.apiKey = normalizeGeminiApiKey(apiKey);
    this.defaultModel = modelId(defaultModel || DEFAULT_GEMINI_MODEL) || DEFAULT_GEMINI_MODEL;
    this.timeoutSeconds = clampGeminiTimeoutSeconds(timeoutSeconds, 90);
    this.allowFallback = allowFallback !== false;
    this.maxTokens = Number.isFinite(Number(maxTokens)) && Number(maxTokens) > 0 ? Number(maxTokens) : 4096;
  }

  async chat({
    messages,
    model,
    maxTokens,
    temperature,
    responseMimeType,
    responseSchema,
    signal,
    timeoutSeconds,
    allowFallback,
  } = {}) {
    const start = Date.now();
    const targetModel = modelId(model || this.defaultModel) || this.defaultModel;
    const { systemInstruction, contents } = messagesToGeminiPayload(messages);
    const effectiveTimeoutSec = clampGeminiTimeoutSeconds(timeoutSeconds ?? this.timeoutSeconds, this.timeoutSeconds);
    const timeoutMs = effectiveTimeoutSec * 1000;

    const generationConfig = {
      maxOutputTokens: maxTokens || this.maxTokens,
    };
    if (typeof temperature === 'number' && Number.isFinite(temperature)) {
      generationConfig.temperature = temperature;
    }
    if (responseMimeType) {
      generationConfig.responseMimeType = responseMimeType;
    }
    if (responseSchema && typeof responseSchema === 'object') {
      generationConfig.responseSchema = responseSchema;
    }

    const res = await postGeminiWithFallback({
      apiKey: this.apiKey,
      model: targetModel,
      contents,
      systemInstruction,
      generationConfig,
      timeoutMs,
      totalTimeoutMs: Math.max(timeoutMs, Math.min(300000, timeoutMs * 2)),
      allowFallback: allowFallback === undefined ? this.allowFallback : allowFallback !== false,
      signal,
    });

    const reply = extractGeminiReply(res.payload, res.usedModel);
    return {
      reply,
      model: res.usedModel,
      selectedModel: res.selectedModel,
      usedModel: res.usedModel,
      fallbackUsed: res.fallbackUsed,
      attempts: res.attempts,
      provider: this.name,
      durationMs: Date.now() - start,
    };
  }

  async jsonChat({ systemPrompt, userPrompt, schema, model, maxTokens, signal, timeoutSeconds, allowFallback } = {}) {
    const start = Date.now();
    const messages = [];
    if (systemPrompt) {
      messages.push({ role: 'system', content: String(systemPrompt) });
    }
    messages.push({ role: 'user', content: String(userPrompt ?? '') });

    const completion = await this.chat({
      messages,
      model,
      maxTokens,
      temperature: 0.1,
      responseMimeType: 'application/json',
      responseSchema: schema,
      signal,
      timeoutSeconds,
      allowFallback,
    });

    const json = extractJsonObject(completion.reply);
    return {
      ok: true,
      json,
      rawReply: completion.reply,
      model: completion.usedModel,
      selectedModel: completion.selectedModel,
      usedModel: completion.usedModel,
      fallbackUsed: completion.fallbackUsed,
      provider: this.name,
      durationMs: Date.now() - start,
    };
  }

  async listModels({ signal, timeoutMs = 8000 } = {}) {
    return listGeminiModels({ apiKey: this.apiKey, signal, timeoutMs });
  }

  async checkHealth() {
    if (!this.apiKey) {
      return {
        ok: false,
        details: {
          configured: false,
          defaultModel: this.defaultModel,
          message: 'Gemini API key is not configured.',
        },
      };
    }
    try {
      const models = await this.listModels({ timeoutMs: 8000 });
      return {
        ok: models.length > 0,
        details: {
          configured: true,
          defaultModel: this.defaultModel,
          modelCount: models.length,
          message: `Gemini API reachable (${models.length} text models available).`,
        },
      };
    } catch (error) {
      return {
        ok: false,
        details: {
          configured: true,
          defaultModel: this.defaultModel,
          category: error?.category || 'REQUEST',
          message: redactGeminiMessage(error?.message || error, this.apiKey),
        },
      };
    }
  }

  async testConnection(model) {
    const start = Date.now();
    const targetModel = modelId(model || this.defaultModel) || this.defaultModel;

    if (!this.apiKey) {
      const message = 'Gemini API key is required. Add it in AI Provider Settings or set GEMINI_API_KEY.';
      return {
        ok: false,
        provider: this.name,
        model: targetModel,
        durationMs: Date.now() - start,
        category: 'AUTH',
        status: 400,
        error: message,
        message,
      };
    }

    try {
      const res = await postGeminiWithFallback({
        apiKey: this.apiKey,
        model: targetModel,
        contents: [{ role: 'user', parts: [{ text: 'Return a short acknowledgement that the connection is working.' }] }],
        generationConfig: { temperature: 0, maxOutputTokens: 128 },
        timeoutMs: Math.min(this.timeoutSeconds * 1000, 45000),
        totalTimeoutMs: Math.min(this.timeoutSeconds * 1000, 60000),
        allowFallback: this.allowFallback,
      });

      const candidates = Array.isArray(res.payload?.candidates) ? res.payload.candidates : [];
      if (candidates.length === 0) {
        const blocked = res.payload?.promptFeedback?.blockReason;
        const message = blocked
          ? `Gemini request was accepted but blocked (${blocked}).`
          : 'Gemini returned no candidate.';
        return {
          ok: false,
          provider: this.name,
          model: targetModel,
          selectedModel: res.selectedModel,
          usedModel: res.usedModel,
          durationMs: Date.now() - start,
          category: 'RESPONSE',
          status: 502,
          error: message,
          message,
        };
      }

      const preview = redactGeminiMessage(
        (candidates[0]?.content?.parts?.map((p) => p?.text || '').join('') || '').trim().slice(0, 160),
        this.apiKey,
      );
      const fallbackNote = res.fallbackUsed ? ` (fallback from ${res.selectedModel})` : '';

      return {
        ok: true,
        provider: this.name,
        model: targetModel,
        selectedModel: res.selectedModel,
        usedModel: res.usedModel,
        fallbackUsed: res.fallbackUsed,
        durationMs: Date.now() - start,
        responsePreview: preview,
        message: `Gemini connection OK (${res.usedModel}${fallbackNote}).`,
      };
    } catch (error) {
      const message = redactGeminiMessage(error?.message || 'Gemini connection test failed.', this.apiKey);
      return {
        ok: false,
        provider: this.name,
        model: targetModel,
        durationMs: Date.now() - start,
        category: error?.category || classifyGeminiError(error),
        status: error?.status || 500,
        attempts: error?.attempts,
        error: message,
        message,
      };
    }
  }
}
