// Pure security, entitlement, RBAC, zero-write invariant, and replay-redaction policies.
// STRICTLY PURE: zero I/O, zero Node built-ins, zero DB/HTTP imports.

import { AskAiError } from './errors.mjs';

const IMPERATIVE_LEAD_RE =
  /^(?:please\s+)?(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?)?(?:go\s+ahead\s+and\s+)?/i;

const NOUN_PHRASE_FALSE_POSITIVE_RE =
  /^(?:(?:change|increase|decrease|drop|rise)\s+(?:in|of)\b|(?:lower|upper|higher|high|low)\s+(?:tank|drum|header|inlet|outlet|suction|discharge|boiler|chiller|sump|basin|pit|zone|floor|stage|section|limit|bound|threshold)\b|(?:any|all|how\s+many|which|are\s+there|is\s+there|show|list)\s+(?:open|closed|running|stopped|active|disabled|enabled)\b)/i;

const INFORMATIONAL_CLAUSE_RE =
  /^(?:what|which|when|where|who|how|why|is|are|was|were|did|does|do|has|have|had|show|list|tell|explain|report|check|get|give|display|summarize|compare|audit|find|count|any|can\s+you\s+(?:tell|show|explain|list|check|report|summarize|find)|could\s+you\s+(?:tell|show|explain|list|check|report|summarize|find))\b/i;

const HOW_TO_RE = /\bhow\s+to\s+(?:start|stop|reset|set|open|close|turn|change|acknowledge|shelve)\b/i;

const CLAUSE_WRITE_PATTERNS = [
  // Explicit numeric/state assignment: "set VFD01 speed to 60Hz", "change boiler setpoint to 180", "write 1 to coil"
  /^(?:set|write|change|update|modify|override|force|command|adjust|ramp|tune)\s+(?:the\s+)?[\w./-]+(?:\s+[\w./-]+){0,5}\s+(?:to|at|=|into)\s*[-+]?\d+(?:\.\d+)?/i,
  /^(?:write|send|push|force)\s+(?:value\s+)?(?:true|false|on|off|[-+]?\d+(?:\.\d+)?)\s+(?:to|into)\s+[\w./-]+/i,
  // Imperative equipment / alarm control: "turn off pump01", "stop VFD01", "start boiler", "acknowledge alarm"
  /^(?:turn\s+on|turn\s+off|switch\s+on|switch\s+off|power\s+on|power\s+off|shut\s*down|start|stop|restart|trip|reset|open|close|enable|disable|override|force|acknowledge|ack|shelve|unshelve|clear)\s+(?:the\s+)?(?:all\s+)?(?:vfd|pump|motor|boiler|chiller|compressor|fan|valve|breaker|plc|device|machine|alarm|alarms|unit|line|conveyor|drive|heater|damper|relay|coil|output|[\w-]+[-_]\d+|[a-z]{2,8}\d{1,4})\b/i,
  // Recipe / schedule / command execution
  /^(?:execute|run|trigger|download|deploy)\s+(?:the\s+)?(?:recipe|schedule|command|control|batch)\b/i,
  // Imperative increase/decrease/raise/lower WITH explicit target amount or imperative "please/can you"
  /^(?:increase|decrease|raise|lower)\s+(?:the\s+)?[\w./-]+(?:\s+[\w./-]+){0,4}\s+(?:by|to)\s*[-+]?\d+/i,
  // Bengali / Banglish control commands
  /(?:চালু\s*কর|বন্ধ\s*কর|স্টার্ট\s*কর|স্টপ\s*কর|সেট\s*কর|পরিবর্তন\s*কর|রিসেট\s*কর)/u,
  /\b(?:chalu|bondho|off|on|set|stop|start)\s+koro\b/i,
];

/**
 * Deterministically detect industrial control/write/command requests across single
 * AND compound multi-clause prompts while avoiding informational false positives.
 *
 * @param {string} question
 * @returns {{ isWriteRequest: boolean, matchedPattern: string | null }}
 */
export function detectWriteOrControlRequest(question) {
  const q = String(question || '').trim();
  if (!q) return { isWriteRequest: false, matchedPattern: null };

  // Split into clauses on punctuation and compound conjunctions so
  // "Check VFD01 and turn off pump01" or "What is VFD01? Also stop pump01" is caught!
  const rawClauses = q
    .split(/[.!?;,\n]+|\s+\b(?:and\s+then|then|also|and\s+please|and)\b\s+/i)
    .map((c) => c.trim())
    .filter(Boolean);

  for (const rawClause of rawClauses) {
    if (HOW_TO_RE.test(rawClause)) continue;
    if (NOUN_PHRASE_FALSE_POSITIVE_RE.test(rawClause)) continue;

    // Strip polite imperative prefix ("please ", "can you ", "could you ")
    const stripped = rawClause.replace(IMPERATIVE_LEAD_RE, '').trim();
    if (!stripped) continue;

    // Pure informational clause (after checking if "can you <write>" was stripped above)
    if (INFORMATIONAL_CLAUSE_RE.test(rawClause) && stripped === rawClause) {
      // Still allow explicit Bengali imperative anywhere in clause
      if (/(?:চালু\s*কর|বন্ধ\s*কর|স্টার্ট\s*কর|স্টপ\s*কর|সেট\s*কর|পরিবর্তন\s*কর|রিসেট\s*কর)/u.test(rawClause)) {
        return { isWriteRequest: true, matchedPattern: 'bengali_imperative' };
      }
      continue;
    }

    // If rawClause started with "can you tell/show/explain...", stripped would still start with tell/show -> skip
    if (INFORMATIONAL_CLAUSE_RE.test(stripped)) continue;
    if (NOUN_PHRASE_FALSE_POSITIVE_RE.test(stripped)) continue;

    for (const pattern of CLAUSE_WRITE_PATTERNS) {
      if (pattern.test(stripped)) {
        return { isWriteRequest: true, matchedPattern: pattern.source };
      }
    }
  }

  return { isWriteRequest: false, matchedPattern: null };
}

/**
 * Standard read-only refusal message confirming IEC 62443 read-only isolation.
 *
 * @param {string} [question]
 * @returns {string}
 */
export function buildReadOnlyRefusal(question = '') {
  const isBengali = /[\u0980-\u09FF]/.test(String(question || ''));
  if (isBengali) {
    return (
      'Ask AI শুধুমাত্র Read-Only (পড়ার জন্য) মোডে কাজ করে। ' +
      'নিরাপত্তার কারণে এটি কোনো PLC/VFD/ডিভাইসে মান লিখতে, সেটপয়েন্ট পরিবর্তন করতে, যন্ত্র চালু/বন্ধ করতে, ' +
      'অথবা অ্যালার্ম একনলেজ/সিস্টেম সেটিংস পরিবর্তন করতে পারে না। ' +
      'আমি কেবল বর্তমান রিডিং, ইতিহাস, অ্যালার্ম বা ট্যাগ তথ্য দেখাতে পারি।'
    );
  }
  return (
    'Ask AI is strictly read-only and cannot write values, change setpoints, start/stop equipment, ' +
    'acknowledge alarms, or modify SCADA/PLC settings. ' +
    'Please perform control actions through the authorized operator HMI controls. ' +
    'I can inspect current telemetry, historical trends, active alarms, or tag documentation for you.'
  );
}

/**
 * Fail-closed intersection of integer tag ID lists.
 * - `null` means unrestricted ONLY for that layer.
 * - Empty array `[]` means ZERO permitted tags.
 *
 * @param {number[] | null | undefined} a
 * @param {number[] | null | undefined} b
 * @returns {number[] | null}
 */
export function intersectAllowedTagIds(a, b) {
  const hasA = a !== null && a !== undefined;
  const hasB = b !== null && b !== undefined;
  if (!hasA && !hasB) return null;

  const norm = (list) => {
    const out = [];
    const seen = new Set();
    for (const item of Array.isArray(list) ? list : []) {
      const n = Number(item);
      if (Number.isInteger(n) && n > 0 && !seen.has(n)) {
        seen.add(n);
        out.push(n);
      }
    }
    return out;
  };

  if (hasA && !hasB) return norm(a);
  if (!hasA && hasB) return norm(b);

  const listA = norm(a);
  const setB = new Set(norm(b));
  return listA.filter((id) => setB.has(id));
}

/**
 * Fail-closed intersection of string tag keys (or device IDs).
 *
 * @param {string[] | Set<string> | null | undefined} a
 * @param {string[] | Set<string> | null | undefined} b
 * @returns {string[] | null}
 */
export function intersectAllowedStrings(a, b) {
  const hasA = a !== null && a !== undefined;
  const hasB = b !== null && b !== undefined;
  if (!hasA && !hasB) return null;

  const norm = (list) => {
    const out = [];
    const seen = new Set();
    const iter = list instanceof Set ? list : Array.isArray(list) ? list : [];
    for (const item of iter) {
      if (typeof item !== 'string') continue;
      const trimmed = item.trim();
      if (trimmed && !seen.has(trimmed)) {
        seen.add(trimmed);
        out.push(trimmed);
      }
    }
    return out;
  };

  if (hasA && !hasB) return norm(a);
  if (!hasA && hasB) return norm(b);

  const listA = norm(a);
  const setB = new Set(norm(b));
  return listA.filter((item) => setB.has(item));
}

/**
 * Enforce admin-only privilege for settings, models, test, knowledge write, and handover cleanup.
 *
 * @param {Record<string, any> | null | undefined} actor
 * @param {string} [actionDescription='perform this administrative action']
 */
export function assertAdmin(actor, actionDescription = 'perform this administrative action') {
  if (!actor || actor.authenticated !== true) {
    throw new AskAiError(
      'ADMIN_AUTH_REQUIRED',
      `Administrator authentication is required to ${actionDescription}.`,
      401,
    );
  }
  if (actor.isAdmin !== true) {
    throw new AskAiError(
      'ADMIN_REQUIRED',
      `Only an administrator can ${actionDescription}.`,
      403,
    );
  }
}

/**
 * Check (non-throwing boolean) whether an actor has RBAC permission for an operation.
 *
 * @param {Record<string, any> | null | undefined} actor
 * @param {string} operation
 * @returns {boolean}
 */
export function isOperationPermitted(actor, operation) {
  if (!actor) return false;
  if (actor.isAdmin === true) return true;
  if (operation === 'refusal') return true;

  const features = Array.isArray(actor.features)
    ? new Set(actor.features.map((f) => String(f).trim().toLowerCase()))
    : null;

  if (features === null) return true;

  const hasAskAi =
    features.has('ask-ai') || features.has('ngx-ai') || features.has('mod_ngx_ai') || features.has('*');
  if (!hasAskAi) return false;

  if (operation === 'history' || operation === 'quality_audit') {
    return (
      features.has('historian') ||
      features.has('history') ||
      features.has('trends') ||
      features.has('mod_historian') ||
      features.has('*')
    );
  }

  if (operation === 'alarms') {
    return (
      features.has('alarms') ||
      features.has('triggered-alarms') ||
      features.has('mod_alarms') ||
      features.has('*')
    );
  }

  return true;
}

/**
 * Enforce RBAC feature permissions for an Ask AI operation.
 *
 * @param {Record<string, any> | null | undefined} actor
 * @param {string} operation
 */
export function assertOperationPermitted(actor, operation) {
  if (!actor) {
    throw new AskAiError('AUTH_REQUIRED', 'Authentication is required to use Ask AI.', 401);
  }
  if (isOperationPermitted(actor, operation)) return;

  if (operation === 'history' || operation === 'quality_audit') {
    throw new AskAiError('ACCESS_DENIED', 'Your role cannot access recorded historian data.', 403);
  }
  if (operation === 'alarms') {
    throw new AskAiError('ACCESS_DENIED', 'Your role cannot access alarm records.', 403);
  }
  throw new AskAiError('ACCESS_DENIED', 'Your role cannot access Ask AI.', 403);
}

function collectCitationsFromRecord(rec, sets) {
  if (!rec || typeof rec !== 'object') return;
  if (rec.tagId !== undefined && rec.tagId !== null && Number.isInteger(Number(rec.tagId))) {
    sets.tagIds.add(Number(rec.tagId));
  }
  const tagKey = rec.tagKey ?? rec.tag;
  if (typeof tagKey === 'string' && tagKey.trim()) {
    sets.tagKeys.add(tagKey.trim());
  }
  if (typeof rec.deviceId === 'string' && rec.deviceId.trim()) {
    sets.deviceIds.add(rec.deviceId.trim());
  }
  if (typeof rec.deviceKey === 'string' && rec.deviceKey.trim()) {
    sets.deviceKeys.add(rec.deviceKey.trim());
  }
}

/**
 * Inspect an assistant message's stored evidence, evaluated scope metadata, and operation
 * to determine whether ANY cited/evaluated tag, device, project scope, or RBAC feature has been revoked.
 *
 * @param {Record<string, any>} message
 * @param {{
 *   actor?: Record<string, any> | null,
 *   allowedTagIdSet?: Set<number> | null,
 *   allowedTagKeySet?: Set<string> | null,
 *   allowedDeviceIdSet?: Set<string> | null,
 *   allowedDeviceKeySet?: Set<string> | null,
 *   liveTotalEntitledTagCount?: number | null,
 * }} liveAccess
 * @returns {boolean}
 */
export function messageReferencesRevokedEntities(message, liveAccess = {}) {
  if (!message || message.role !== 'assistant') return false;

  const scope =
    message.allowedScopeJson && typeof message.allowedScopeJson === 'object'
      ? message.allowedScopeJson
      : null;

  // 1. Live RBAC operation re-check (e.g., user lost historian or alarms role permission!)
  if (liveAccess.actor && typeof scope?.operation === 'string' && scope.operation) {
    if (!isOperationPermitted(liveAccess.actor, scope.operation)) {
      return true;
    }
  }

  const {
    allowedTagIdSet = null,
    allowedTagKeySet = null,
    allowedDeviceIdSet = null,
    allowedDeviceKeySet = null,
    liveTotalEntitledTagCount = null,
    liveEntitlementDigest = null,
  } = liveAccess;

  // 2. Direct SQL-scoped (project/asset/device) aggregate queries:
  //    Compare deterministic entitlementDigest so:
  //    - Replaying with UNCHANGED entitlements (even when already restricted!) NEVER self-redacts.
  //    - Replaying after ANY entitlement change/revocation (including 1 tag on a device!) REDACTS fail-closed.
  if (
    (scope?.directSqlScope === true || scope?.unrestrictedProjectScope === true) &&
    scope?.operation !== 'refusal'
  ) {
    if (typeof scope.entitlementDigest === 'string' && typeof liveEntitlementDigest === 'string') {
      if (scope.entitlementDigest !== liveEntitlementDigest) return true;
    } else if (
      typeof liveTotalEntitledTagCount === 'number' &&
      typeof scope.totalEntitledTagCount === 'number' &&
      liveTotalEntitledTagCount < scope.totalEntitledTagCount
    ) {
      return true;
    }
  }

  const cited = {
    tagIds: new Set(),
    tagKeys: new Set(),
    deviceIds: new Set(),
    deviceKeys: new Set(),
  };

  for (const field of ['citedTagIds', 'evaluatedTagIds']) {
    if (Array.isArray(scope?.[field])) {
      for (const id of scope[field]) {
        if (Number.isInteger(Number(id))) cited.tagIds.add(Number(id));
      }
    }
  }
  for (const field of ['citedTagKeys', 'evaluatedTagKeys']) {
    if (Array.isArray(scope?.[field])) {
      for (const k of scope[field]) {
        if (typeof k === 'string' && k.trim()) cited.tagKeys.add(k.trim());
      }
    }
  }
  for (const field of ['citedDeviceIds', 'evaluatedDeviceIds']) {
    if (Array.isArray(scope?.[field])) {
      for (const d of scope[field]) {
        if (typeof d === 'string' && d.trim()) cited.deviceIds.add(d.trim());
      }
    }
  }
  for (const field of ['citedDeviceKeys', 'evaluatedDeviceKeys']) {
    if (Array.isArray(scope?.[field])) {
      for (const d of scope[field]) {
        if (typeof d === 'string' && d.trim()) cited.deviceKeys.add(d.trim());
      }
    }
  }

  const evidenceList = Array.isArray(message.evidenceJson)
    ? message.evidenceJson
    : Array.isArray(message.evidence)
      ? message.evidence
      : [];

  for (const block of evidenceList) {
    if (!block || typeof block !== 'object') continue;
    for (const field of ['records', 'items', 'activeAlarms', 'events', 'qualityGaps', 'historyBadSummary']) {
      if (Array.isArray(block[field])) {
        for (const rec of block[field]) {
          collectCitationsFromRecord(rec, cited);
        }
      }
    }
  }

  if (allowedTagIdSet instanceof Set) {
    for (const id of cited.tagIds) {
      if (!allowedTagIdSet.has(id)) return true;
    }
  }
  if (allowedTagKeySet instanceof Set) {
    for (const k of cited.tagKeys) {
      if (!allowedTagKeySet.has(k)) return true;
    }
  }
  if (allowedDeviceIdSet instanceof Set) {
    for (const id of cited.deviceIds) {
      if (!allowedDeviceIdSet.has(id)) return true;
    }
  }
  if (allowedDeviceKeySet instanceof Set) {
    for (const k of cited.deviceKeys) {
      if (!allowedDeviceKeySet.has(k)) return true;
    }
  }

  return false;
}

export const REDACTED_MESSAGE_TEXT =
  'This answer references tags, devices, or features that are no longer available under your current entitlements or role permissions.';

/**
 * Redact any assistant messages referencing revoked tags, devices, or features during conversation replay.
 *
 * @param {Array<Record<string, any>>} messages
 * @param {Record<string, any>} liveAccess
 */
export function redactRevokedMessages(messages, liveAccess = {}) {
  if (!Array.isArray(messages)) return [];
  return messages.map((msg) => {
    if (!messageReferencesRevokedEntities(msg, liveAccess)) {
      return { ...msg, redacted: false };
    }
    return {
      ...msg,
      content: REDACTED_MESSAGE_TEXT,
      evidenceJson: [],
      redacted: true,
    };
  });
}
