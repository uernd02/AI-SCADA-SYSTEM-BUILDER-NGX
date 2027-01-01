// Pure domain contracts, allowlists, OPC-UA quality semantics, intent validation,
// transparent coverage builders, and compact multi-turn entity memory.
// STRICTLY PURE: zero I/O, zero Node built-ins, zero DB/HTTP imports.

import {
  AskAiError,
  DEFAULT_TIME_WINDOW_MS,
  MAX_TIME_WINDOW_MS,
  assertBoundedRange,
  text,
} from './errors.mjs';

export const OPERATIONS = Object.freeze([
  'latest',
  'history',
  'alarms',
  'devices',
  'catalog',
  'knowledge',
  'quality_audit',
]);

export const OPERATION_SET = Object.freeze(new Set(OPERATIONS));

export const SCOPE_KINDS = Object.freeze([
  'project',
  'asset',
  'device',
  'tags',
]);

export const SCOPE_KIND_SET = Object.freeze(new Set(SCOPE_KINDS));

export const HISTORY_GROUP_BY = Object.freeze([
  'tag',
  'device',
  'asset',
  'project',
]);

export const HISTORY_GROUP_BY_SET = Object.freeze(new Set(HISTORY_GROUP_BY));

export const HISTORY_ORDER_BY = Object.freeze([
  'avg_desc',
  'avg_asc',
  'max_desc',
  'max_asc',
  'min_desc',
  'min_asc',
  'sum_desc',
  'sum_asc',
  'sum_of_tag_avg_desc',
  'sum_of_tag_avg_asc',
  'sum_of_tag_last_desc',
  'sum_of_tag_last_asc',
  'samples_desc',
  'bad_desc',
  'key_asc',
  'key_desc',
]);

export const HISTORY_ORDER_BY_SET = Object.freeze(new Set(HISTORY_ORDER_BY));

export const ALARM_PRIORITIES = Object.freeze([
  'CRITICAL',
  'HIGH',
  'MEDIUM',
  'LOW',
]);

export const ALARM_PRIORITY_SET = Object.freeze(new Set(ALARM_PRIORITIES));

export const OPCUA_QUALITY = Object.freeze({
  GOOD: 'GOOD',
  UNCERTAIN: 'UNCERTAIN',
  BAD: 'BAD',
  STALE: 'STALE',
  DISCONNECTED: 'DISCONNECTED',
  UNKNOWN: 'UNKNOWN',
});

export const TIME_BOUNDS = Object.freeze({
  DEFAULT_WINDOW_MS: DEFAULT_TIME_WINDOW_MS,
  MAX_WINDOW_MS: MAX_TIME_WINDOW_MS,
  DEFAULT_STALE_MS: 30_000,
});

export const CLOUD_PROVIDERS = Object.freeze(['openai', 'gemini']);
export const ALL_PROVIDERS = Object.freeze(['openai', 'gemini', 'local']);

export const CLEAN_MODES = Object.freeze(['telemetry', 'factory']);

const MODEL_ID_RE = /^[a-zA-Z0-9._:/-]+$/;

/**
 * Classify an INT32 OPC-UA status code into GOOD / UNCERTAIN / BAD.
 *
 * @param {number | null | undefined} statusCode
 * @returns {'GOOD' | 'UNCERTAIN' | 'BAD'}
 */
export function classifyOpcUaQuality(statusCode) {
  const code = Number(statusCode ?? 0);
  if (!Number.isFinite(code) || code < 0) return OPCUA_QUALITY.BAD;
  if (code > 0) return OPCUA_QUALITY.UNCERTAIN;
  return OPCUA_QUALITY.GOOD;
}

/**
 * Normalize a string quality label (from live tagBus or SQLite) to canonical OPC-UA quality.
 *
 * @param {unknown} rawQuality
 * @returns {'GOOD' | 'UNCERTAIN' | 'BAD' | 'STALE' | 'DISCONNECTED' | 'UNKNOWN'}
 */
export function normalizeQualityLabel(rawQuality) {
  const q = String(rawQuality ?? '').trim().toUpperCase();
  if (q === 'GOOD') return OPCUA_QUALITY.GOOD;
  if (q === 'UNCERTAIN') return OPCUA_QUALITY.UNCERTAIN;
  if (q === 'BAD') return OPCUA_QUALITY.BAD;
  if (q === 'STALE' || q === 'WAITING') return OPCUA_QUALITY.STALE;
  if (q === 'DISCONNECTED') return OPCUA_QUALITY.DISCONNECTED;
  return OPCUA_QUALITY.UNKNOWN;
}

/**
 * Validate provider settings input while STRICTLY STRIPPING any client-supplied
 * `testOk`, `testedAt`, `testMessage`, or `revision` fields.
 *
 * @param {Record<string, any>} input
 * @param {{ allowLocalProvider?: boolean }} [options]
 * @returns {{ provider: string, model: string, apiKey: string | null }}
 */
export function validateProviderSettingsInput(input, { allowLocalProvider = false } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new AskAiError('INVALID_INPUT', 'Provider settings payload must be a JSON object.', 400);
  }

  const allowedProviders = allowLocalProvider ? ALL_PROVIDERS : CLOUD_PROVIDERS;
  const provider = typeof input.provider === 'string' ? input.provider.trim().toLowerCase() : '';
  if (!allowedProviders.includes(provider)) {
    throw new AskAiError(
      'INVALID_PROVIDER',
      allowLocalProvider
        ? 'Choose OpenAI, Gemini, or configured Local provider.'
        : 'Choose OpenAI or Gemini.',
      400,
    );
  }

  let model = text(input.model, 80, 'Model');
  if (provider === 'gemini') {
    model = model.replace(/^models\//i, '').trim();
  }
  if (!model || model.length > 80 || !MODEL_ID_RE.test(model)) {
    throw new AskAiError('INVALID_MODEL', 'Enter a valid provider model ID.', 400);
  }

  let apiKey = null;
  if (input.apiKey !== undefined && input.apiKey !== null && String(input.apiKey).trim() !== '') {
    apiKey = text(input.apiKey, 2000, 'API key');
  }

  // Explicitly return ONLY validated settings fields — never client testOk/revision!
  return { provider, model, apiKey };
}

/**
 * Validate and normalize the LLM Step-1 intent & scope plan.
 * Always enforces bounded time windows on `history`, `alarms` (when not activeOnly),
 * and `quality_audit` so PostgreSQL never performs an unbounded all-time scan.
 *
 * @param {Record<string, any>} raw
 * @param {{ nowMs?: number }} [options]
 */
export function validateIntentPlan(raw, { nowMs = Date.now() } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AskAiError(
      'PLAN_INVALID',
      'AI could not interpret this question. Please name a tag, device, asset, or time period.',
      422,
    );
  }

  const isWriteRequest = raw.isWriteRequest === true;
  const rawOp = typeof raw.operation === 'string' ? raw.operation.trim().toLowerCase() : '';
  const operation = OPERATION_SET.has(rawOp) ? rawOp : (isWriteRequest ? 'knowledge' : '');
  if (!operation) {
    throw new AskAiError(
      'PLAN_INVALID',
      'AI could not interpret this question. Please specify what data or equipment you want to inspect.',
      422,
    );
  }

  const rawScope = typeof raw.scopeKind === 'string' ? raw.scopeKind.trim().toLowerCase() : '';
  const scopeKind = SCOPE_KIND_SET.has(rawScope) ? rawScope : 'tags';

  const scopeQuery =
    typeof raw.scopeQuery === 'string' ? raw.scopeQuery.trim().slice(0, 300) : '';
  const search =
    typeof raw.search === 'string' ? raw.search.trim().slice(0, 1000) : '';

  const rawGroupBy = typeof raw.groupBy === 'string' ? raw.groupBy.trim().toLowerCase() : 'tag';
  const groupBy = HISTORY_GROUP_BY_SET.has(rawGroupBy) ? rawGroupBy : 'tag';

  const rawOrderBy = typeof raw.orderBy === 'string' ? raw.orderBy.trim().toLowerCase() : '';
  const orderBy = HISTORY_ORDER_BY_SET.has(rawOrderBy) ? rawOrderBy : null;

  const rawLimit = Number(raw.limit);
  const limit =
    Number.isInteger(rawLimit) && rawLimit >= 1 ? Math.min(rawLimit, 500) : 100;

  const activeOnly = raw.activeOnly === true;

  const rawPriority = typeof raw.priority === 'string' ? raw.priority.trim().toUpperCase() : '';
  const priority = ALARM_PRIORITY_SET.has(rawPriority) ? rawPriority : null;

  let fromMs = null;
  let toMs = null;
  let timeRangeDefaulted = false;

  const rawFrom = raw.fromMs !== undefined ? raw.fromMs : raw.from;
  const rawTo = raw.toMs !== undefined ? raw.toMs : raw.to;

  if (operation === 'history' || operation === 'quality_audit') {
    const bounded = assertBoundedRange(rawFrom, rawTo, {
      nowMs,
      defaultSpanMs: TIME_BOUNDS.DEFAULT_WINDOW_MS,
      maxSpanMs: TIME_BOUNDS.MAX_WINDOW_MS,
      required: false,
    });
    fromMs = bounded.fromMs;
    toMs = bounded.toMs;
    timeRangeDefaulted = bounded.defaulted;
  } else if (operation === 'alarms') {
    if (!activeOnly || (rawFrom !== null && rawFrom !== undefined) || (rawTo !== null && rawTo !== undefined)) {
      const bounded = assertBoundedRange(rawFrom, rawTo, {
        nowMs,
        defaultSpanMs: TIME_BOUNDS.DEFAULT_WINDOW_MS,
        maxSpanMs: TIME_BOUNDS.MAX_WINDOW_MS,
        required: false,
      });
      fromMs = bounded.fromMs;
      toMs = bounded.toMs;
      timeRangeDefaulted = bounded.defaulted;
    }
  }

  return {
    operation,
    scopeKind,
    scopeQuery,
    search,
    groupBy,
    orderBy,
    limit,
    fromMs,
    toMs,
    timeRangeDefaulted,
    activeOnly,
    priority,
    isWriteRequest,
  };
}

/**
 * Extract compact multi-turn entity memory from prior conversation messages:
 * ONLY the last N user questions + resolved entity/scope keys.
 * NEVER feeds prior numeric telemetry values back as live truth!
 *
 * @param {Array<Record<string, any>>} previousMessages
 * @param {{ maxTurns?: number }} [options]
 * @returns {Array<{ question: string, operation: string | null, scopeKind: string | null, entityKeys: string[] }>}
 */
export function formatMultiTurnEntityMemory(previousMessages, { maxTurns = 4 } = {}) {
  if (!Array.isArray(previousMessages) || previousMessages.length === 0) return [];
  const turns = [];

  for (let i = 0; i < previousMessages.length; i += 1) {
    const msg = previousMessages[i];
    if (!msg || msg.role !== 'user') continue;
    const questionText = typeof msg.content === 'string' ? msg.content.trim().slice(0, 400) : '';
    if (!questionText) continue;

    // Pair with immediately following assistant message's entity scope metadata (keys only, zero telemetry values!)
    const next = previousMessages[i + 1];
    const scopeMeta =
      next && next.role === 'assistant' && next.allowedScopeJson && typeof next.allowedScopeJson === 'object'
        ? next.allowedScopeJson
        : null;

    const entityKeys = [];
    if (Array.isArray(scopeMeta?.entityKeys)) {
      for (const k of scopeMeta.entityKeys) {
        if (typeof k === 'string' && k.trim()) {
          entityKeys.push(k.trim().slice(0, 120));
          if (entityKeys.length >= 16) break;
        }
      }
    }

    turns.push({
      question: questionText,
      operation: typeof scopeMeta?.operation === 'string' ? scopeMeta.operation : null,
      scopeKind: typeof scopeMeta?.scopeKind === 'string' ? scopeMeta.scopeKind : null,
      entityKeys,
    });
  }

  return turns.slice(-Math.max(1, Math.min(maxTurns, 8)));
}

/**
 * Build transparent coverage metadata attached to every Ask AI answer.
 *
 * @param {Record<string, any>} input
 */
export function buildCoverageMetadata(input = {}) {
  const evaluatedTagCount = Math.max(0, Number(input.evaluatedTagCount ?? 0) || 0);
  const totalEntitledTagCount = Math.max(0, Number(input.totalEntitledTagCount ?? 0) || 0);
  const missingTagCount = Math.max(0, Number(input.missingTagCount ?? 0) || 0);
  const badTagCount = Math.max(0, Number(input.badTagCount ?? 0) || 0);
  const uncertainTagCount = Math.max(0, Number(input.uncertainTagCount ?? 0) || 0);
  const staleTagCount = Math.max(0, Number(input.staleTagCount ?? 0) || 0);
  const hasMixedUnits = Boolean(input.hasMixedUnits);
  const unitsPresent = Array.isArray(input.unitsPresent)
    ? [...new Set(input.unitsPresent.map((u) => String(u)).filter(Boolean))]
    : [];
  const qualityGaps = Array.isArray(input.qualityGaps) ? input.qualityGaps : [];

  return {
    evaluatedTagCount,
    totalEntitledTagCount,
    missingTagCount,
    badTagCount,
    uncertainTagCount,
    staleTagCount,
    hasMixedUnits,
    unitsPresent,
    qualityGapCount: qualityGaps.length,
    qualityGaps,
    resolution: input.resolution ?? null,
    sourceTable: input.sourceTable ?? null,
    timeRangeDefaulted: Boolean(input.timeRangeDefaulted),
    totalGroups: input.totalGroups !== undefined ? Number(input.totalGroups) : null,
    returnedGroups: input.returnedGroups !== undefined ? Number(input.returnedGroups) : null,
    truncated: Boolean(input.truncated),
  };
}
