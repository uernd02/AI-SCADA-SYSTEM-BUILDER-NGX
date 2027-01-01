import {
  AIProvider,
  createProviderError,
  extractJsonObject,
  redactSecrets,
} from './aiProvider.interface.mjs';

export const DEFAULT_OPENAI_MODEL = 'gpt-4.1-mini';
export const PRESET_OPENAI_MODELS = Object.freeze([
  Object.freeze({ id: 'gpt-4.1-mini', displayName: 'GPT-4.1 mini' }),
  Object.freeze({ id: 'gpt-4.1', displayName: 'GPT-4.1' }),
  Object.freeze({ id: 'gpt-4o-mini', displayName: 'GPT-4o mini' }),
  Object.freeze({ id: 'gpt-4o', displayName: 'GPT-4o' }),
]);

const OPENAI_CHAT_URL = 'https://api.openai.com/v1/chat/completions';
const OPENAI_MODELS_URL = 'https://api.openai.com/v1/models';
const DEFAULT_REQUEST_TIMEOUT_MS = 60000;

export function normalizeOpenAIApiKey(value = '') {
  let key = String(value ?? '').trim().replace(/^OPENAI_API_KEY\s*=\s*/i, '').trim();
  if ((key.startsWith('"') && key.endsWith('"')) || (key.startsWith("'") && key.endsWith("'"))) {
    key = key.slice(1, -1).trim();
  }
  return key.replace(/^Bearer\s+/i, '').trim();
}

function redactOpenAIMessage(message, apiKey = '') {
  return redactSecrets(message, apiKey ? [apiKey] : []);
}

function httpError(status, payload, apiKey) {
  const detail = redactOpenAIMessage(payload?.error?.message ?? `HTTP ${status}`, apiKey);
  let category = 'REQUEST';
  let guidance = '';
  if (status === 401 || status === 403) {
    category = 'AUTH';
    guidance = 'Check the OpenAI API key and its project permissions in AI Provider Settings or OPENAI_API_KEY.';
  } else if (status === 404 || payload?.error?.code === 'model_not_found') {
    category = 'MODEL';
    guidance = 'Choose an OpenAI model available to your API project that supports Chat Completions and JSON output.';
  } else if (status === 429) {
    category = 'QUOTA';
    guidance = 'Check OpenAI API billing, quota, and rate limits, then retry.';
  } else if (status >= 500) {
    category = 'TEMPORARY';
    guidance = 'OpenAI is temporarily unavailable. Try again shortly.';
  }
  return createProviderError(`OpenAI: ${detail}${guidance ? ` ${guidance}` : ''}`, category, status);
}

function isReasoningModel(model) {
  return /^(o[1-9]|gpt-5)/i.test(String(model || '').trim());
}

function isChatModelId(id) {
  const name = String(id || '').trim();
  if (!/^(gpt-|o[1-9]|chatgpt-)/i.test(name)) return false;
  if (/embed|whisper|tts|dall-e|moderation|realtime|audio|image|transcribe|search|instruct|codex/i.test(name)) return false;
  return true;
}

/**
 * Infrastructure Provider: OpenAIProvider
 *
 * Calls OpenAI `/v1/chat/completions` with `response_format: { type: 'json_object' }`,
 * retries once on transient 5xx / non-hard-quota 429 errors, and redacts API keys
 * across all errors and previews.
 */
export class OpenAIProvider extends AIProvider {
  constructor({
    apiKey = '',
    defaultModel = DEFAULT_OPENAI_MODEL,
    maxTokens = 4096,
    timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
  } = {}) {
    super('openai');
    this.apiKey = normalizeOpenAIApiKey(apiKey);
    this.defaultModel = String(defaultModel || DEFAULT_OPENAI_MODEL).trim() || DEFAULT_OPENAI_MODEL;
    this.maxTokens = Number.isFinite(Number(maxTokens)) && Number(maxTokens) > 0 ? Number(maxTokens) : 4096;
    this.timeoutMs = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : DEFAULT_REQUEST_TIMEOUT_MS;
  }

  async _requestChat({ messages, model, maxTokens, temperature, responseFormat, signal, timeoutMs, maxAttempts = 2 }) {
    const start = Date.now();
    const apiKey = this.apiKey;
    if (!apiKey) {
      throw createProviderError('OpenAI API key is required. Add it in AI Provider Settings or set OPENAI_API_KEY.', 'AUTH', 400);
    }

    const targetModel = String(model || this.defaultModel).trim() || this.defaultModel;
    const effectiveTimeout = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : this.timeoutMs;
    const tokenLimit = maxTokens || this.maxTokens;

    const body = {
      model: targetModel,
      messages,
      ...(isReasoningModel(targetModel)
        ? { max_completion_tokens: tokenLimit }
        : { max_tokens: tokenLimit }),
    };

    if (!isReasoningModel(targetModel) && typeof temperature === 'number' && Number.isFinite(temperature)) {
      body.temperature = temperature;
    }
    if (responseFormat) {
      body.response_format = responseFormat;
    }

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if (signal?.aborted) {
        throw createProviderError('OpenAI request cancelled.', 'CANCELLED', 499);
      }

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), effectiveTimeout);
      try {
        const response = await fetch(OPENAI_CHAT_URL, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(body),
          signal: signal ? AbortSignal.any([controller.signal, signal]) : controller.signal,
        });

        const payload = await response.json().catch(() => null);
        if (!response.ok) {
          const retryable = response.status >= 500
            || (response.status === 429 && !['insufficient_quota', 'billing_hard_limit_reached'].includes(payload?.error?.code));
          if (attempt + 1 < maxAttempts && retryable) {
            clearTimeout(timeout);
            await new Promise((resolve) => setTimeout(resolve, 800));
            continue;
          }
          throw httpError(response.status, payload, apiKey);
        }

        const choice = payload?.choices?.[0];
        const refusal = choice?.message?.refusal;
        if (refusal) {
          throw createProviderError(`OpenAI declined this request: ${redactOpenAIMessage(refusal, apiKey)}`, 'RESPONSE', 400);
        }
        const reply = typeof choice?.message?.content === 'string' ? choice.message.content.trim() : '';
        if (!reply) {
          throw createProviderError('OpenAI returned no usable text content.', 'RESPONSE', 502);
        }

        return {
          reply,
          model: payload?.model || targetModel,
          selectedModel: targetModel,
          finishReason: choice?.finish_reason || 'stop',
          provider: this.name,
          durationMs: Date.now() - start,
        };
      } catch (error) {
        if (signal?.aborted) {
          throw createProviderError('OpenAI request cancelled.', 'CANCELLED', 499);
        }
        if (controller.signal.aborted || error?.name === 'AbortError' || error?.name === 'TimeoutError') {
          throw createProviderError(
            `OpenAI request timed out after ${Math.round(effectiveTimeout / 1000)} seconds. Try again.`,
            'TIMEOUT',
            504,
          );
        }
        if (error?.category) {
          error.message = redactOpenAIMessage(error.message, apiKey);
          throw error;
        }
        throw createProviderError(
          `OpenAI network request failed: ${redactOpenAIMessage(error?.message ?? error, apiKey)}`,
          'NETWORK',
          502,
        );
      } finally {
        clearTimeout(timeout);
      }
    }

    throw createProviderError('OpenAI request failed after retries.', 'TEMPORARY', 503);
  }

  async chat({ messages, model, maxTokens, temperature, signal, timeoutMs } = {}) {
    return this._requestChat({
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
    const baseSystem = String(systemPrompt || 'You are a precise SCADA engineering assistant. Respond ONLY with a valid JSON object.').trim();
    const schemaNote = schema && typeof schema === 'object'
      ? `\n\nReturn a single valid JSON object matching this schema:\n${JSON.stringify(schema)}`
      : '';
    // OpenAI json_object mode requires the word "JSON" to appear in messages.
    const systemContent = /json/i.test(baseSystem)
      ? `${baseSystem}${schemaNote}`
      : `${baseSystem}\nRespond ONLY with a valid JSON object.${schemaNote}`;

    const completion = await this._requestChat({
      messages: [
        { role: 'system', content: systemContent },
        { role: 'user', content: String(userPrompt ?? '') },
      ],
      model,
      maxTokens,
      temperature: 0.1,
      responseFormat: { type: 'json_object' },
      signal,
      timeoutMs,
    });

    const json = extractJsonObject(completion.reply);
    return {
      ok: true,
      json,
      rawReply: completion.reply,
      model: completion.model,
      selectedModel: completion.selectedModel,
      provider: this.name,
      durationMs: Date.now() - start,
    };
  }

  async listModels({ signal, timeoutMs = 8000 } = {}) {
    const presets = PRESET_OPENAI_MODELS.map((m) => ({ ...m }));
    if (!this.apiKey) {
      return presets;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(OPENAI_MODELS_URL, {
        method: 'GET',
        headers: { Authorization: `Bearer ${this.apiKey}` },
        signal: signal ? AbortSignal.any([controller.signal, signal]) : controller.signal,
      });
      if (!response.ok) {
        return presets;
      }
      const payload = await response.json().catch(() => null);
      const raw = Array.isArray(payload?.data) ? payload.data : [];
      const discovered = raw
        .map((m) => String(m?.id || '').trim())
        .filter((id) => isChatModelId(id));

      if (discovered.length === 0) return presets;

      const byId = new Map();
      // Keep preferred preset ordering at the top when present in the account.
      for (const preset of presets) {
        if (discovered.includes(preset.id)) {
          byId.set(preset.id, preset);
        }
      }
      for (const id of discovered.sort((a, b) => a.localeCompare(b))) {
        if (!byId.has(id)) {
          byId.set(id, { id, displayName: id });
        }
      }
      return [...byId.values()];
    } catch {
      return presets;
    } finally {
      clearTimeout(timer);
    }
  }

  async checkHealth() {
    if (!this.apiKey) {
      return {
        ok: false,
        details: {
          configured: false,
          defaultModel: this.defaultModel,
          message: 'OpenAI API key is not configured.',
        },
      };
    }
    return {
      ok: true,
      details: {
        configured: true,
        defaultModel: this.defaultModel,
        message: 'OpenAI API key is configured.',
      },
    };
  }

  async testConnection(model) {
    const start = Date.now();
    const targetModel = String(model || this.defaultModel).trim() || this.defaultModel;

    if (!this.apiKey) {
      const message = 'OpenAI API key is required. Add it in AI Provider Settings or set OPENAI_API_KEY.';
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
      const result = await this._requestChat({
        messages: [
          { role: 'system', content: 'Reply ONLY with a compact JSON object: {"ok": true}.' },
          { role: 'user', content: 'Confirm connection with {"ok": true}.' },
        ],
        model: targetModel,
        maxTokens: 64,
        temperature: 0,
        responseFormat: { type: 'json_object' },
        timeoutMs: Math.min(this.timeoutMs, 30000),
      });

      const preview = redactOpenAIMessage(result.reply.slice(0, 160), this.apiKey);
      return {
        ok: true,
        provider: this.name,
        model: targetModel,
        selectedModel: targetModel,
        usedModel: result.model,
        finishReason: result.finishReason,
        durationMs: Date.now() - start,
        responsePreview: preview,
        message: `OpenAI connection OK (${result.model}).`,
      };
    } catch (error) {
      const message = redactOpenAIMessage(error?.message || 'OpenAI connection test failed.', this.apiKey);
      return {
        ok: false,
        provider: this.name,
        model: targetModel,
        durationMs: Date.now() - start,
        category: error?.category || 'REQUEST',
        status: error?.status || 500,
        error: message,
        message,
      };
    }
  }
}
