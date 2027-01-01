// Hardened HTTP Model Adapter implementing ModelPort (OpenAI + Gemini REST JSON mode + optional allowlisted local endpoint).
// Zero third-party SDK dependencies — uses built-in fetch + AbortController + streaming byte-capped reader.
// Fixed HTTPS provider hosts + redirect:'error' prevent SSRF & credential forwarding.

import { AskAiError } from '../domain/errors.mjs';

const OPENAI_MODELS_URL = 'https://api.openai.com/v1/models';
const OPENAI_CHAT_URL = 'https://api.openai.com/v1/chat/completions';
const GEMINI_MODELS_URL = 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=200';
const GEMINI_GENERATE_BASE = 'https://generativelanguage.googleapis.com/v1beta/models/';

const DEFAULT_LIST_TIMEOUT_MS = 15_000;
const DEFAULT_JSON_TIMEOUT_MS = 25_000;
const MAX_LIST_RESPONSE_BYTES = 2_000_000;
const MAX_JSON_RESPONSE_BYTES = 350_000;

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const MODEL_ID_RE = /^[a-zA-Z0-9._:/-]+$/;

const geminiStable = (id) => (/(^|[-.])(exp|experimental|preview|alpha|beta)($|[-.])/i.test(id) ? 1 : 0);
const geminiFamily = (id) => (/-(flash|pro)($|-)/i.test(id) ? 0 : 1);
const geminiVersion = (id) => parseFloat(id.match(/^gemini-(\d+(?:\.\d+)?)/i)?.[1] || '0');

function sortGeminiModels(a, b) {
  return (
    geminiStable(a.id) - geminiStable(b.id) ||
    geminiFamily(a.id) - geminiFamily(b.id) ||
    geminiVersion(b.id) - geminiVersion(a.id) ||
    b.id.localeCompare(a.id, undefined, { numeric: true })
  );
}

/**
 * Validate an optional server-configured on-prem OpenAI-compatible endpoint URL.
 * Rejects arbitrary external URLs or userinfo; allows loopback or explicitly allowlisted HTTPS hosts.
 *
 * @param {string | null | undefined} rawEndpoint
 * @param {string[] | null | undefined} hostAllowlist
 * @returns {string | null}
 */
export function resolveValidatedLocalEndpoint(rawEndpoint, hostAllowlist = []) {
  if (typeof rawEndpoint !== 'string' || !rawEndpoint.trim()) return null;
  let parsed;
  try {
    parsed = new URL(rawEndpoint.trim());
  } catch {
    throw new AskAiError('INVALID_LOCAL_ENDPOINT', 'Configured local AI endpoint URL is invalid.', 500);
  }
  if (parsed.username || parsed.password) {
    throw new AskAiError('INVALID_LOCAL_ENDPOINT', 'Local AI endpoint must not embed credentials in URL.', 500);
  }

  const host = parsed.hostname.toLowerCase();
  const isLoopback = LOOPBACK_HOSTS.has(host);
  const allowSet = new Set(
    (Array.isArray(hostAllowlist) ? hostAllowlist : [])
      .map((h) => String(h || '').trim().toLowerCase())
      .filter(Boolean),
  );
  const isAllowlisted = allowSet.has(host);

  if (parsed.protocol === 'http:') {
    if (!isLoopback) {
      throw new AskAiError(
        'INVALID_LOCAL_ENDPOINT',
        'Plain HTTP local AI endpoint is permitted ONLY on loopback (localhost/127.0.0.1/::1). Use HTTPS for allowlisted hosts.',
        500,
      );
    }
  } else if (parsed.protocol === 'https:') {
    if (!isLoopback && !isAllowlisted) {
      throw new AskAiError(
        'INVALID_LOCAL_ENDPOINT',
        `Local AI endpoint host "${host}" is not in ASK_AI_LOCAL_HOST_ALLOWLIST.`,
        500,
      );
    }
  } else {
    throw new AskAiError('INVALID_LOCAL_ENDPOINT', 'Local AI endpoint must use http (loopback) or https.', 500);
  }

  return parsed.origin + parsed.pathname.replace(/\/+$/, '');
}

/**
 * H2: Streaming byte-capped response body reader that aborts immediately if a malicious
 * or misbehaving upstream sends more than `maxBytes`, preventing memory OOM.
 * Falls back to `response.text()` only for minimal test mocks lacking `response.body.getReader()`.
 *
 * @param {Response} response
 * @param {number} maxBytes
 * @returns {Promise<string>}
 */
async function readResponseTextBounded(response, maxBytes) {
  const declared = Number(response?.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel?.().catch(() => {});
    throw new Error('oversized_response');
  }

  if (response?.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          const buf = Buffer.isBuffer(value) ? value : Buffer.from(value);
          totalBytes += buf.byteLength;
          if (totalBytes > maxBytes) {
            await reader.cancel('Response exceeded maximum byte limit').catch(() => {});
            throw new Error('oversized_response');
          }
          chunks.push(buf);
        }
      }
      return Buffer.concat(chunks, totalBytes).toString('utf8');
    } finally {
      reader.releaseLock?.();
    }
  }

  const raw = await response.text();
  if (Buffer.byteLength(raw, 'utf8') > maxBytes) {
    throw new Error('oversized_response');
  }
  return raw;
}

function parseJsonObjectFromContent(content) {
  if (typeof content !== 'string' || !content.trim()) {
    throw new Error('empty_content');
  }
  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch {
    const trimmed = content.trim();
    const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
    if (fenced) {
      parsed = JSON.parse(fenced[1]);
    } else {
      const start = trimmed.indexOf('{');
      const end = trimmed.lastIndexOf('}');
      if (start === -1 || end <= start) throw new Error('invalid_json');
      parsed = JSON.parse(trimmed.slice(start, end + 1));
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('non_object_json');
  }
  return parsed;
}

function createTimeoutSignal(callerSignal, timeoutMs) {
  const controller = new AbortController();
  const onCallerAbort = () => controller.abort(callerSignal?.reason);

  if (callerSignal) {
    if (callerSignal.aborted) {
      controller.abort(callerSignal.reason);
      return { signal: controller.signal, cleanup() {} };
    }
    callerSignal.addEventListener('abort', onCallerAbort, { once: true });
  }

  const timer = setTimeout(() => {
    controller.abort(new Error('Request timed out'));
  }, timeoutMs);

  return {
    signal: controller.signal,
    cleanup() {
      clearTimeout(timer);
      if (callerSignal) {
        callerSignal.removeEventListener('abort', onCallerAbort);
      }
    },
  };
}

/**
 * Create a hardened ModelPort HTTP adapter.
 *
 * @param {{
 *   fetcher?: typeof fetch,
 *   localEndpoint?: string | null,
 *   localHostAllowlist?: string[] | null,
 *   listTimeoutMs?: number,
 *   jsonTimeoutMs?: number,
 * }} [options]
 */
export function createModelHttpAdapter({
  fetcher = fetch,
  localEndpoint = process.env.ASK_AI_LOCAL_ENDPOINT || null,
  localHostAllowlist = (process.env.ASK_AI_LOCAL_HOST_ALLOWLIST || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  listTimeoutMs = DEFAULT_LIST_TIMEOUT_MS,
  jsonTimeoutMs = DEFAULT_JSON_TIMEOUT_MS,
} = {}) {
  const validatedLocalBase = resolveValidatedLocalEndpoint(localEndpoint, localHostAllowlist);

  function resolveProviderUrls(provider, modelId = '') {
    if (provider === 'openai') {
      return {
        modelsUrl: OPENAI_MODELS_URL,
        chatUrl: OPENAI_CHAT_URL,
        kind: 'openai',
      };
    }
    if (provider === 'gemini') {
      const cleanModel = String(modelId || '').replace(/^models\//i, '').trim();
      return {
        modelsUrl: GEMINI_MODELS_URL,
        chatUrl: `${GEMINI_GENERATE_BASE}${encodeURIComponent(cleanModel)}:generateContent`,
        kind: 'gemini',
      };
    }
    if (provider === 'local') {
      if (!validatedLocalBase) {
        throw new AskAiError(
          'INVALID_PROVIDER',
          'Local OpenAI-compatible provider is not enabled on this server.',
          400,
        );
      }
      return {
        modelsUrl: `${validatedLocalBase}/models`,
        chatUrl: `${validatedLocalBase}/chat/completions`,
        kind: 'openai',
      };
    }
    throw new AskAiError('INVALID_PROVIDER', 'Unsupported AI provider.', 400);
  }

  async function listModels(settings, signal) {
    const provider = typeof settings?.provider === 'string' ? settings.provider.trim().toLowerCase() : '';
    const urls = resolveProviderUrls(provider);
    const apiKey = typeof settings?.apiKey === 'string' ? settings.apiKey.trim() : '';

    if (provider !== 'local' && !apiKey) {
      throw new AskAiError(
        'KEY_REQUIRED',
        'Enter an API key for the selected provider before loading models.',
        400,
      );
    }

    const { signal: combined, cleanup } = createTimeoutSignal(signal, listTimeoutMs);
    const isGemini = urls.kind === 'gemini';
    const headers = isGemini
      ? { 'x-goog-api-key': apiKey }
      : apiKey
        ? { Authorization: `Bearer ${apiKey}` }
        : {};

    try {
      const response = await fetcher(urls.modelsUrl, {
        method: 'GET',
        redirect: 'error',
        signal: combined,
        headers,
      });

      if (!response.ok) {
        const status = response.status;
        await response.body?.cancel?.().catch(() => {});
        if (status === 401 || status === 403) {
          throw new AskAiError(
            'PROVIDER_AUTH',
            'Provider rejected the API key or model access. Check Agent Settings.',
            502,
          );
        }
        if (status === 429) {
          throw new AskAiError(
            'PROVIDER_LIMIT',
            'Provider quota or request limit reached. Check your account and retry later.',
            502,
          );
        }
        throw new AskAiError(
          'PROVIDER_ERROR',
          'Could not load models from provider. Check the API key and network, or enter a model ID manually.',
          502,
        );
      }

      const raw = await readResponseTextBounded(response, MAX_LIST_RESPONSE_BYTES);
      const data = JSON.parse(raw);
      const seen = new Map();

      if (isGemini) {
        for (const m of Array.isArray(data?.models) ? data.models : []) {
          if (!m?.supportedGenerationMethods?.includes('generateContent')) continue;
          const id = String(m.name || '').replace(/^models\//i, '').trim();
          if (
            !/^gemini-[a-z0-9._-]+$/i.test(id) ||
            /image|audio|tts|live|robotics|embedding|aqa|vision/i.test(id)
          ) {
            continue;
          }
          if (!seen.has(id)) {
            seen.set(id, { id, displayName: m.displayName || id });
          }
        }
        return [...seen.values()].sort(sortGeminiModels);
      }

      const entries = [];
      for (const m of Array.isArray(data?.data) ? data.data : []) {
        const id = String(m?.id || '').trim();
        if (!id) continue;
        if (provider === 'openai') {
          if (
            !/^(gpt-|o[1-9]|chatgpt-)/i.test(id) ||
            /audio|realtime|transcribe|tts|image|search|embedding|moderation|instruct/i.test(id)
          ) {
            continue;
          }
        }
        if (!seen.has(id)) {
          seen.set(id, true);
          entries.push({ id, displayName: id, created: Number(m?.created) || 0 });
        }
      }
      entries.sort((a, b) => b.created - a.created || a.id.localeCompare(b.id, undefined, { numeric: true }));
      return entries.map(({ id, displayName }) => ({ id, displayName }));
    } catch (error) {
      if (error instanceof AskAiError) throw error;
      if (combined.aborted) {
        throw new AskAiError(
          'PROVIDER_TIMEOUT',
          'Model list request timed out or was cancelled. Retry or enter a model ID manually.',
          504,
        );
      }
      throw new AskAiError(
        'PROVIDER_ERROR',
        'Could not load models from provider. Check the API key and network, or enter a model ID manually.',
        502,
      );
    } finally {
      cleanup();
    }
  }

  async function json(settings, system, payload, signal) {
    const provider = typeof settings?.provider === 'string' ? settings.provider.trim().toLowerCase() : '';
    const apiKey = typeof settings?.apiKey === 'string' ? settings.apiKey.trim() : '';
    if (provider !== 'local' && !apiKey) {
      throw new AskAiError(
        'NOT_CONFIGURED',
        'Open Agent Settings, save an API key and test the connection.',
        409,
      );
    }

    const modelId =
      provider === 'gemini'
        ? String(settings?.model || '').replace(/^models\//i, '').trim()
        : String(settings?.model || '').trim();
    // L2: Strict modelId validation preventing path traversal / malformed segments
    if (!modelId || modelId.length > 80 || !MODEL_ID_RE.test(modelId) || modelId.includes('..')) {
      throw new AskAiError('INVALID_MODEL', 'A valid provider model ID is required.', 400);
    }

    const urls = resolveProviderUrls(provider, modelId);
    const isGemini = urls.kind === 'gemini';
    const { signal: combined, cleanup } = createTimeoutSignal(signal, jsonTimeoutMs);
    const startedAt = Date.now();

    const headers = {
      'Content-Type': 'application/json',
      ...(isGemini
        ? { 'x-goog-api-key': apiKey }
        : apiKey
          ? { Authorization: `Bearer ${apiKey}` }
          : {}),
    };

    // M7(3): OpenAI uses `max_completion_tokens`, while OpenAI-compatible local servers (Ollama/vLLM) expect `max_tokens`.
    const tokenLimitField =
      provider === 'local' ? { max_tokens: 4096 } : { max_completion_tokens: 4096 };

    const requestBody = isGemini
      ? {
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: 'user', parts: [{ text: JSON.stringify(payload) }] }],
          generationConfig: { responseMimeType: 'application/json', maxOutputTokens: 4096 },
        }
      : {
          model: modelId,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: JSON.stringify(payload) },
          ],
          response_format: { type: 'json_object' },
          ...tokenLimitField,
        };

    try {
      const response = await fetcher(urls.chatUrl, {
        method: 'POST',
        redirect: 'error',
        signal: combined,
        headers,
        body: JSON.stringify(requestBody),
      });

      if (!response.ok) {
        const status = response.status;
        const errMsg = await readResponseTextBounded(response, 8192).catch(() => '');

        if (status === 401 || status === 403) {
          throw new AskAiError(
            'PROVIDER_AUTH',
            'Provider rejected the API key or model access. Check Agent Settings.',
            502,
          );
        }
        if (status === 429) {
          throw new AskAiError(
            'PROVIDER_LIMIT',
            'Provider quota or request limit reached. Check your account and retry later.',
            502,
          );
        }
        if (status === 404 || /not found|not supported for generatecontent|does not exist/i.test(errMsg)) {
          throw new AskAiError(
            'PROVIDER_MODEL',
            `Model "${modelId}" is not available for this provider/API key. Open Agent Settings, load models, and select a supported model.`,
            502,
          );
        }
        if (status === 400 && /json|response_format|responsemimetype|structured/i.test(errMsg)) {
          throw new AskAiError(
            'PROVIDER_JSON',
            `Model "${modelId}" does not support JSON output mode. Choose a JSON-capable model in Agent Settings.`,
            502,
          );
        }
        if (status >= 500) {
          throw new AskAiError(
            'PROVIDER_UNAVAILABLE',
            'Provider service is temporarily unavailable. Retry shortly.',
            502,
          );
        }
        throw new AskAiError(
          'PROVIDER_ERROR',
          `Provider could not use model "${modelId}". Check the model ID and JSON-output support in Agent Settings.`,
          502,
        );
      }

      const raw = await readResponseTextBounded(response, MAX_JSON_RESPONSE_BYTES);
      const envelope = JSON.parse(raw);
      const content = isGemini
        ? envelope?.candidates?.[0]?.content?.parts?.map((p) => p?.text || '').join('')
        : envelope?.choices?.[0]?.message?.content;

      const parsed = parseJsonObjectFromContent(content);
      const latencyMs = Math.max(0, Date.now() - startedAt);

      const promptTokens = isGemini
        ? Number(envelope?.usageMetadata?.promptTokenCount ?? 0) || 0
        : Number(envelope?.usage?.prompt_tokens ?? 0) || 0;
      const completionTokens = isGemini
        ? Number(envelope?.usageMetadata?.candidatesTokenCount ?? 0) || 0
        : Number(envelope?.usage?.completion_tokens ?? 0) || 0;
      const totalTokens = isGemini
        ? Number(envelope?.usageMetadata?.totalTokenCount ?? promptTokens + completionTokens) ||
          promptTokens + completionTokens
        : Number(envelope?.usage?.total_tokens ?? promptTokens + completionTokens) ||
          promptTokens + completionTokens;

      return {
        data: parsed,
        usage: {
          promptTokens,
          completionTokens,
          totalTokens,
        },
        latencyMs,
        modelUsed: typeof envelope?.model === 'string' && envelope.model ? envelope.model : modelId,
      };
    } catch (error) {
      if (error instanceof AskAiError) throw error;
      if (combined.aborted) {
        throw new AskAiError(
          'PROVIDER_TIMEOUT',
          'AI request timed out or was cancelled. Retry when the service is available.',
          504,
        );
      }
      throw new AskAiError(
        'PROVIDER_RESPONSE',
        'AI service could not return a valid structured JSON response. Check the network or try another supported model.',
        502,
      );
    } finally {
      cleanup();
    }
  }

  return {
    listModels,
    json,
    allowLocalProvider: Boolean(validatedLocalBase),
  };
}
