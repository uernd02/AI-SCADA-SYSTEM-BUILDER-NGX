import { createProviderError } from './aiProvider.interface.mjs';
import {
  DEFAULT_OLLAMA_BASE_URL,
  DEFAULT_OLLAMA_MODEL,
  OllamaProvider,
  normalizeOllamaBaseUrl,
} from './ollama.provider.mjs';
import {
  DEFAULT_GEMINI_MODEL,
  GeminiProvider,
  clampGeminiTimeoutSeconds,
  normalizeGeminiApiKey,
} from './gemini.provider.mjs';
import {
  DEFAULT_OPENAI_MODEL,
  OpenAIProvider,
  normalizeOpenAIApiKey,
} from './openai.provider.mjs';

export const SUPPORTED_PROVIDERS = Object.freeze(['ollama', 'gemini', 'openai']);

export const DEFAULT_PROVIDER_SETTINGS = Object.freeze({
  provider: 'ollama',
  ollamaBaseUrl: DEFAULT_OLLAMA_BASE_URL,
  ollamaModel: DEFAULT_OLLAMA_MODEL,
  geminiModel: DEFAULT_GEMINI_MODEL,
  geminiTimeoutSeconds: 90,
  geminiFallback: true,
  openaiModel: DEFAULT_OPENAI_MODEL,
});

function normalizeProviderName(value, fallback = DEFAULT_PROVIDER_SETTINGS.provider) {
  const normalized = String(value ?? '').trim().toLowerCase();
  if (SUPPORTED_PROVIDERS.includes(normalized)) return normalized;
  return fallback;
}

function sanitizeNonSecretSettings(raw = {}, base = DEFAULT_PROVIDER_SETTINGS) {
  const merged = { ...DEFAULT_PROVIDER_SETTINGS, ...base };
  const input = raw && typeof raw === 'object' ? raw : {};

  return {
    provider: input.provider !== undefined
      ? normalizeProviderName(input.provider, merged.provider)
      : merged.provider,
    ollamaBaseUrl: input.ollamaBaseUrl !== undefined
      ? normalizeOllamaBaseUrl(input.ollamaBaseUrl)
      : normalizeOllamaBaseUrl(merged.ollamaBaseUrl),
    ollamaModel: input.ollamaModel !== undefined
      ? (String(input.ollamaModel).trim() || DEFAULT_OLLAMA_MODEL)
      : (String(merged.ollamaModel).trim() || DEFAULT_OLLAMA_MODEL),
    geminiModel: input.geminiModel !== undefined
      ? (String(input.geminiModel).trim().replace(/^models\//, '') || DEFAULT_GEMINI_MODEL)
      : (String(merged.geminiModel).trim().replace(/^models\//, '') || DEFAULT_GEMINI_MODEL),
    geminiTimeoutSeconds: input.geminiTimeoutSeconds !== undefined
      ? clampGeminiTimeoutSeconds(input.geminiTimeoutSeconds, merged.geminiTimeoutSeconds)
      : clampGeminiTimeoutSeconds(merged.geminiTimeoutSeconds, 90),
    geminiFallback: input.geminiFallback !== undefined
      ? Boolean(input.geminiFallback)
      : Boolean(merged.geminiFallback),
    openaiModel: input.openaiModel !== undefined
      ? (String(input.openaiModel).trim() || DEFAULT_OPENAI_MODEL)
      : (String(merged.openaiModel).trim() || DEFAULT_OPENAI_MODEL),
  };
}

/**
 * Clean Composition / Factory managing Ollama, Gemini, and OpenAI providers.
 *
 * Security invariant:
 *  - Non-secret settings (provider selection, Ollama URL/model, Gemini/OpenAI model,
 *    timeout, fallback flag) are persisted via `saveSettings` (SQLite).
 *  - API keys (GEMINI_API_KEY, OPENAI_API_KEY) live ONLY in server memory and are
 *    NEVER persisted to SQLite or returned by `getPublicSettings()`.
 *
 * @param {Object} [options]
 * @param {() => Object} [options.loadSettings]
 * @param {(settings: Object) => void} [options.saveSettings]
 * @param {Record<string, string|undefined>} [options.env=process.env]
 */
export function createProviderManager({ loadSettings, saveSettings, env = process.env } = {}) {
  const secrets = {
    geminiApiKey: normalizeGeminiApiKey(env?.GEMINI_API_KEY || ''),
    openaiApiKey: normalizeOpenAIApiKey(env?.OPENAI_API_KEY || ''),
  };

  let initialized = false;
  let state = { ...DEFAULT_PROVIDER_SETTINGS };

  function ensureLoaded() {
    if (initialized) return;
    initialized = true;
    if (typeof loadSettings === 'function') {
      try {
        const persisted = loadSettings();
        if (persisted && typeof persisted === 'object') {
          state = sanitizeNonSecretSettings(persisted, state);
        }
      } catch {
        // Keep safe defaults if storage is unavailable during early startup.
      }
    }
  }

  function getPublicSettings() {
    ensureLoaded();
    return {
      provider: state.provider,
      ollamaBaseUrl: state.ollamaBaseUrl,
      ollamaModel: state.ollamaModel,
      geminiModel: state.geminiModel,
      geminiTimeoutSeconds: state.geminiTimeoutSeconds,
      geminiFallback: state.geminiFallback,
      openaiModel: state.openaiModel,
      geminiConfigured: secrets.geminiApiKey.length > 0,
      openaiConfigured: secrets.openaiApiKey.length > 0,
      ollamaDefault: DEFAULT_OLLAMA_BASE_URL,
    };
  }

  function updateSettings(input = {}) {
    ensureLoaded();
    const payload = input && typeof input === 'object' ? input : {};

    if (payload.provider !== undefined) {
      const candidate = String(payload.provider).trim().toLowerCase();
      if (!SUPPORTED_PROVIDERS.includes(candidate)) {
        throw createProviderError(
          `Unsupported AI provider "${payload.provider}". Expected one of: ${SUPPORTED_PROVIDERS.join(', ')}.`,
          'REQUEST',
          400,
        );
      }
    }

    // Update non-secret settings (explicitly excluding any key fields).
    state = sanitizeNonSecretSettings(payload, state);

    // Update in-memory API keys ONLY — never pass keys to saveSettings().
    if (payload.clearGeminiKey === true) {
      secrets.geminiApiKey = '';
    } else if (typeof payload.geminiApiKey === 'string') {
      const normalized = normalizeGeminiApiKey(payload.geminiApiKey);
      if (normalized) secrets.geminiApiKey = normalized;
    }

    if (payload.clearOpenaiKey === true) {
      secrets.openaiApiKey = '';
    } else if (typeof payload.openaiApiKey === 'string') {
      const normalized = normalizeOpenAIApiKey(payload.openaiApiKey);
      if (normalized) secrets.openaiApiKey = normalized;
    }

    if (typeof saveSettings === 'function') {
      // Pass a clean clone containing strictly non-secret fields.
      saveSettings({
        provider: state.provider,
        ollamaBaseUrl: state.ollamaBaseUrl,
        ollamaModel: state.ollamaModel,
        geminiModel: state.geminiModel,
        geminiTimeoutSeconds: state.geminiTimeoutSeconds,
        geminiFallback: state.geminiFallback,
        openaiModel: state.openaiModel,
      });
    }

    return getPublicSettings();
  }

  function resolveProviderName(providerOverride, overrides = {}) {
    ensureLoaded();
    const raw = providerOverride ?? overrides?.provider ?? state.provider;
    const name = String(raw ?? '').trim().toLowerCase();
    if (!SUPPORTED_PROVIDERS.includes(name)) {
      throw createProviderError(
        `Unsupported AI provider "${raw}". Expected one of: ${SUPPORTED_PROVIDERS.join(', ')}.`,
        'REQUEST',
        400,
      );
    }
    return name;
  }

  function getProvider(providerOverride, overrides = {}) {
    ensureLoaded();
    const opts = overrides && typeof overrides === 'object' ? overrides : {};
    const name = resolveProviderName(providerOverride, opts);

    if (name === 'ollama') {
      return new OllamaProvider({
        baseUrl: opts.ollamaBaseUrl !== undefined ? opts.ollamaBaseUrl : state.ollamaBaseUrl,
        defaultModel: opts.ollamaModel || opts.model || state.ollamaModel,
        maxTokens: opts.maxTokens,
        timeoutMs: opts.timeoutMs,
      });
    }

    if (name === 'gemini') {
      const overrideKey = typeof opts.geminiApiKey === 'string' ? normalizeGeminiApiKey(opts.geminiApiKey) : '';
      return new GeminiProvider({
        apiKey: overrideKey || secrets.geminiApiKey,
        defaultModel: opts.geminiModel || opts.model || state.geminiModel,
        timeoutSeconds: opts.geminiTimeoutSeconds !== undefined ? opts.geminiTimeoutSeconds : state.geminiTimeoutSeconds,
        allowFallback: opts.geminiFallback !== undefined ? opts.geminiFallback !== false : state.geminiFallback,
        maxTokens: opts.maxTokens,
      });
    }

    // name === 'openai'
    const overrideKey = typeof opts.openaiApiKey === 'string' ? normalizeOpenAIApiKey(opts.openaiApiKey) : '';
    return new OpenAIProvider({
      apiKey: overrideKey || secrets.openaiApiKey,
      defaultModel: opts.openaiModel || opts.model || state.openaiModel,
      maxTokens: opts.maxTokens,
      timeoutMs: opts.timeoutMs,
    });
  }

  async function listModels(providerName, overrides = {}) {
    const provider = getProvider(providerName, overrides);
    return provider.listModels();
  }

  async function testProvider(providerName, overrides = {}) {
    const opts = overrides && typeof overrides === 'object' ? overrides : {};
    const provider = getProvider(providerName, opts);
    const targetModel = opts.model
      || (provider.name === 'ollama' ? opts.ollamaModel : undefined)
      || (provider.name === 'gemini' ? opts.geminiModel : undefined)
      || (provider.name === 'openai' ? opts.openaiModel : undefined);
    return provider.testConnection(targetModel);
  }

  return {
    getPublicSettings,
    updateSettings,
    getProvider,
    listModels,
    testProvider,
  };
}
