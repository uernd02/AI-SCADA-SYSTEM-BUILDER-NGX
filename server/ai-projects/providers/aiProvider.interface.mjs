/**
 * Domain Interface & Shared Utilities: AIProvider
 *
 * Clean Architecture boundary for AI providers (Local Ollama, Gemini, OpenAI).
 * Application services depend ONLY on this contract and never on provider-specific
 * transport or key-handling details.
 */

/**
 * Create a structured Error with provider classification metadata.
 * @param {string} message
 * @param {string} [category='REQUEST']
 * @param {number} [status=500]
 * @param {Object} [extra={}]
 * @returns {Error & { category: string, status: number }}
 */
export function createProviderError(message, category = 'REQUEST', status = 500, extra = {}) {
  return Object.assign(new Error(String(message ?? 'AI provider request failed.')), {
    category,
    status,
    ...extra,
  });
}

/**
 * Redact API keys, Bearer tokens, and known provider secret formats from text.
 * Never allows raw secrets (sk-*, AIza*, Bearer ..., or passed raw keys) to leak
 * into logs, UI error messages, or persisted records.
 *
 * @param {unknown} text
 * @param {string[]|string} [keys=[]]
 * @returns {string}
 */
export function redactSecrets(text, keys = []) {
  let output = String(text ?? '');
  const keyList = Array.isArray(keys) ? keys : [keys];
  const uniqueKeys = [...new Set(
    keyList
      .map((k) => String(k ?? '').trim())
      .filter((k) => k.length > 0),
  )].sort((a, b) => b.length - a.length);

  for (const key of uniqueKeys) {
    output = output.split(key).join('[redacted]');
  }

  // OpenAI keys (sk-..., sk-proj-..., etc.)
  output = output.replace(/\bsk-[A-Za-z0-9_*.-]+/g, '[redacted]');
  // Google / Gemini API keys (AIza... and AQ....)
  output = output.replace(/\bAIza[A-Za-z0-9_-]+/g, '[redacted]');
  output = output.replace(/\bAQ\.[A-Za-z0-9_.-]{16,}/g, '[redacted]');
  // Authorization Bearer tokens (preserve already-redacted placeholder)
  output = output.replace(/\bBearer\s+(?!\[redacted\])[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]');
  // Gemini x-goog-api-key header leaks
  output = output.replace(/\bx-goog-api-key\s*[:=]\s*(?!\[redacted\])[^\s,'";]+/gi, 'x-goog-api-key: [redacted]');

  return output;
}

function tryParsePlainObject(candidate) {
  if (typeof candidate !== 'string') return null;
  const trimmed = candidate.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return null;
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Scan string for balanced top-level `{ ... }` segments while ignoring braces
 * inside JSON double-quoted strings and respecting backslash escapes.
 * @param {string} source
 * @returns {string[]}
 */
function findBalancedJsonObjects(source) {
  const candidates = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }

    if (ch === '{') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === '}') {
      if (depth > 0) {
        depth -= 1;
        if (depth === 0 && start !== -1) {
          candidates.push(source.slice(start, i + 1));
          start = -1;
        }
      }
    }
  }

  return candidates;
}

/**
 * Reliably extract a JSON object from raw LLM output.
 * Handles:
 *  - `<think>...</think>` reasoning blocks (Qwen3 / DeepSeek-R1 style)
 *  - Markdown ```json ... ``` or ``` ... ``` fences
 *  - Leading/trailing explanatory prose around a JSON object
 *
 * @param {string} text
 * @returns {Record<string, unknown>}
 */
export function extractJsonObject(text) {
  if (typeof text !== 'string' || !text.trim()) {
    throw createProviderError('Model returned an empty response where a JSON object was expected.', 'JSON', 502);
  }

  // Strip <think>...</think> blocks emitted by reasoning models (DeepSeek / Qwen).
  const withoutThink = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const cleaned = withoutThink || text.trim();

  // 1. Direct JSON object parse.
  const direct = tryParsePlainObject(cleaned);
  if (direct) return direct;

  // 2. Markdown code fences (prefer explicit ```json fences first).
  const fenceRegex = /```([a-zA-Z0-9_-]*)\s*\r?\n?([\s\S]*?)```/g;
  const jsonFences = [];
  const otherFences = [];
  let match;
  while ((match = fenceRegex.exec(cleaned)) !== null) {
    const lang = (match[1] || '').trim().toLowerCase();
    const body = (match[2] || '').trim();
    if (lang === 'json') jsonFences.push(body);
    else otherFences.push(body);
  }

  for (const block of [...jsonFences, ...otherFences]) {
    const parsed = tryParsePlainObject(block);
    if (parsed) return parsed;
    for (const candidate of findBalancedJsonObjects(block)) {
      const inner = tryParsePlainObject(candidate);
      if (inner) return inner;
    }
  }

  // 3. Scan balanced `{ ... }` blocks in the cleaned text.
  for (const candidate of findBalancedJsonObjects(cleaned)) {
    const parsed = tryParsePlainObject(candidate);
    if (parsed) return parsed;
  }

  throw createProviderError(
    'Model response did not contain a valid JSON object.',
    'JSON',
    502,
    { preview: redactSecrets(cleaned.slice(0, 200)) },
  );
}

/**
 * Abstract base contract for all AI providers.
 */
export class AIProvider {
  constructor(name) {
    if (new.target === AIProvider) {
      throw new Error('AIProvider is an abstract interface and cannot be instantiated directly.');
    }
    this.name = String(name || 'unknown');
  }

  /**
   * Standard chat completion.
   * @param {Object} params
   * @param {Array<{role: string, content: string}>} params.messages
   * @param {string} [params.model]
   * @param {number} [params.maxTokens]
   * @param {AbortSignal} [params.signal]
   * @returns {Promise<{reply: string, model: string, provider: string, durationMs: number}>}
   */
  async chat(_params) {
    throw new Error(`${this.name}.chat() is not implemented.`);
  }

  /**
   * Structured JSON object chat completion.
   * @param {Object} params
   * @param {string} [params.systemPrompt]
   * @param {string} params.userPrompt
   * @param {Object} [params.schema]
   * @param {string} [params.model]
   * @param {number} [params.maxTokens]
   * @param {AbortSignal} [params.signal]
   * @returns {Promise<{ok: true, json: Object, rawReply: string, model: string, provider: string, durationMs: number}>}
   */
  async jsonChat(_params) {
    throw new Error(`${this.name}.jsonChat() is not implemented.`);
  }

  /**
   * List available models for this provider.
   * @returns {Promise<Array<{id: string, displayName: string, sizeGB?: number}>>}
   */
  async listModels() {
    throw new Error(`${this.name}.listModels() is not implemented.`);
  }

  /**
   * Lightweight readiness probe.
   * @returns {Promise<{ok: boolean, details: Object}>}
   */
  async checkHealth() {
    throw new Error(`${this.name}.checkHealth() is not implemented.`);
  }

  /**
   * Active connectivity & model test.
   * @param {string} [_model]
   * @returns {Promise<{ok: boolean, provider: string, model: string, message: string}>}
   */
  async testConnection(_model) {
    throw new Error(`${this.name}.testConnection() is not implemented.`);
  }
}
