// Pure domain error & input validation helpers for Ask AI.
// STRICTLY PURE: zero I/O, zero Node built-ins, zero DB/HTTP imports.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const DEFAULT_TIME_WINDOW_MS = 24 * 60 * 60 * 1000;
export const MAX_TIME_WINDOW_MS = 366 * 24 * 60 * 60 * 1000;

export class AskAiError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {number} [status=400]
   * @param {Record<string, unknown> | null} [details=null]
   */
  constructor(code, message, status = 400, details = null) {
    super(String(message || 'Ask AI request failed.'));
    this.name = 'AskAiError';
    this.code = String(code || 'ASK_AI_ERROR');
    this.status = Number.isInteger(status) && status >= 400 && status <= 599 ? status : 400;
    this.details = details;
  }
}

/**
 * Strip secret-looking tokens (API keys, bearer tokens) from diagnostic text.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function redactSecrets(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_KEY]')
    .replace(/\bAIza[A-Za-z0-9_-]{16,}\b/g, '[REDACTED_KEY]')
    .replace(/(api[_-]?key|secret|token|password)\s*[:=]\s*["']?[^\s"',;}{]+["']?/gi, '$1=[REDACTED]');
}

/**
 * Convert any internal error into a safe public response without leaking SQL,
 * credentials, provider response bodies, or stack traces.
 *
 * @param {any} error
 * @returns {{ status: number, code: string, message: string }}
 */
export function publicError(error) {
  if (error instanceof AskAiError) {
    return {
      status: error.status,
      code: error.code,
      message: redactSecrets(error.message),
    };
  }

  if (error?.name === 'ValidationError') {
    return {
      status: 400,
      code: String(error.code || 'INVALID_INPUT'),
      message: redactSecrets(error.message || 'Invalid request parameters.'),
    };
  }

  const code = String(error?.code || '');
  if (code === '25006') {
    return {
      status: 403,
      code: 'READ_ONLY_ENFORCED',
      message: 'Ask AI is strictly read-only and cannot modify SCADA state.',
    };
  }
  if (code === '42501') {
    return {
      status: 503,
      code: 'DATABASE_PERMISSION',
      message: 'The runtime database account lacks permission for Ask AI storage. Contact the system administrator.',
    };
  }
  if (code === '42P01' || code === '42703') {
    return {
      status: 503,
      code: 'DATABASE_SCHEMA',
      message: 'Required runtime database tables are unavailable. Complete runtime database setup and retry.',
    };
  }
  if (code.startsWith('28')) {
    return {
      status: 503,
      code: 'DATABASE_AUTH',
      message: 'Runtime database authentication failed. Check PostgreSQL credentials.',
    };
  }
  if (
    code.startsWith('08') ||
    code.startsWith('57') ||
    code === '57014' ||
    ['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'ETIMEDOUT'].includes(code) ||
    /statement timeout|connection terminated|timeout expired/i.test(String(error?.message || ''))
  ) {
    return {
      status: 503,
      code: 'DATABASE_UNAVAILABLE',
      message: 'Project database is temporarily unavailable or timed out. Retry shortly.',
    };
  }

  return {
    status: 500,
    code: 'REQUEST_FAILED',
    message: 'Ask AI could not complete this request. Retry or contact the runtime administrator.',
  };
}

/**
 * Validate a required non-empty bounded string.
 *
 * @param {unknown} value
 * @param {number} max
 * @param {string} label
 * @returns {string}
 */
export function text(value, max, label) {
  if (typeof value !== 'string') {
    throw new AskAiError('INVALID_INPUT', `${label} is required (maximum ${max} characters).`, 400);
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) {
    throw new AskAiError('INVALID_INPUT', `${label} is required (maximum ${max} characters).`, 400);
  }
  return trimmed;
}

/**
 * Validate an optional bounded string (null/undefined -> '').
 *
 * @param {unknown} value
 * @param {number} max
 * @param {string} label
 * @returns {string}
 */
export function optionalText(value, max, label) {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') {
    throw new AskAiError('INVALID_INPUT', `${label} must be a string (maximum ${max} characters).`, 400);
  }
  const trimmed = value.trim();
  if (trimmed.length > max) {
    throw new AskAiError('INVALID_INPUT', `${label} must be at most ${max} characters.`, 400);
  }
  return trimmed;
}

/**
 * Check if a value is a valid RFC UUID string.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isUuid(value) {
  return typeof value === 'string' && UUID_RE.test(value.trim());
}

/**
 * Assert and return a normalized UUID string.
 *
 * @param {unknown} value
 * @param {string} [label='ID']
 * @returns {string}
 */
export function assertUuid(value, label = 'ID') {
  if (!isUuid(value)) {
    throw new AskAiError('INVALID_UUID', `${label} must be a valid UUID.`, 400);
  }
  return String(value).trim();
}

/**
 * Validate and bound an epoch-millisecond time range `[fromMs, toMs]`.
 * Defaults to `[nowMs - defaultSpanMs, nowMs]` (24h) when omitted and not required,
 * preventing unbounded all-time database scans.
 *
 * @param {unknown} rawFromMs
 * @param {unknown} rawToMs
 * @param {{
 *   maxSpanMs?: number,
 *   defaultSpanMs?: number,
 *   nowMs?: number,
 *   required?: boolean,
 * }} [options]
 * @returns {{ fromMs: number, toMs: number, defaulted: boolean }}
 */
export function assertBoundedRange(
  rawFromMs,
  rawToMs,
  {
    maxSpanMs = MAX_TIME_WINDOW_MS,
    defaultSpanMs = DEFAULT_TIME_WINDOW_MS,
    nowMs = Date.now(),
    required = false,
  } = {},
) {
  const refNow = Number.isFinite(Number(nowMs)) ? Math.trunc(Number(nowMs)) : Date.now();
  const hasFrom = rawFromMs !== null && rawFromMs !== undefined && rawFromMs !== '';
  const hasTo = rawToMs !== null && rawToMs !== undefined && rawToMs !== '';

  if (!hasFrom && !hasTo) {
    if (required) {
      throw new AskAiError(
        'TIME_RANGE',
        'Specify a valid time range (fromMs and toMs) of at most 366 days.',
        422,
      );
    }
    const fromMs = Math.max(0, refNow - defaultSpanMs);
    return { fromMs, toMs: refNow, defaulted: true };
  }

  let fromMs;
  let toMs;

  if (hasFrom && !hasTo) {
    fromMs = Math.trunc(Number(rawFromMs));
    toMs = refNow;
  } else if (!hasFrom && hasTo) {
    toMs = Math.trunc(Number(rawToMs));
    fromMs = Math.max(0, toMs - defaultSpanMs);
  } else {
    fromMs = Math.trunc(Number(rawFromMs));
    toMs = Math.trunc(Number(rawToMs));
  }

  if (
    !Number.isSafeInteger(fromMs) ||
    !Number.isSafeInteger(toMs) ||
    fromMs < 0 ||
    toMs <= fromMs ||
    toMs - fromMs > maxSpanMs
  ) {
    throw new AskAiError(
      'TIME_RANGE',
      'Specify a valid time range where 0 <= fromMs < toMs and span is at most 366 days.',
      422,
    );
  }

  return { fromMs, toMs, defaulted: false };
}
