// Pure domain logic for WinCC Professional PLC Coordination / Handshake tags
// (DataRecordNumber / JobTrigger / Ack / Error bits).
// STRICTLY PURE: zero I/O, zero SQLite, zero HTTP, zero DOM, zero external imports.

const FORBIDDEN_PROTO_KEYS = Object.freeze(['__proto__', 'constructor', 'prototype']);

export const DEFAULT_HANDSHAKE_CONFIG = Object.freeze({
  enabled: false,
  dataRecordNumberTag: '',
  jobTriggerTag: '',
  jobTriggerValue: 1,
  ackTag: '',
  ackExpectedValue: 1,
  errorTag: '',
  errorActiveMode: 'nonzero',
  timeoutMs: 5000,
  pollIntervalMs: 200,
  resetTriggerAfterAck: true,
});

function isSafePlainObject(val) {
  if (val === null || typeof val !== 'object' || Array.isArray(val)) {
    return false;
  }
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function hasForbiddenKeys(node, maxDepth = 16) {
  const seen = new Set();
  function walk(cur, depth) {
    if (cur === null || typeof cur !== 'object') return null;
    if (depth > maxDepth) return 'Input nesting exceeds maximum allowed depth.';
    if (seen.has(cur)) return null;
    seen.add(cur);
    if (Array.isArray(cur)) {
      for (let i = 0; i < cur.length; i++) {
        const hit = walk(cur[i], depth + 1);
        if (hit) return hit;
      }
      return null;
    }
    const keys = Object.getOwnPropertyNames(cur);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (FORBIDDEN_PROTO_KEYS.includes(k)) {
        return `Forbidden object key "${k}" rejected (prototype pollution guard).`;
      }
      const hit = walk(cur[k], depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  return walk(node, 0);
}

function lookupTag(tagMap, tagName) {
  if (!tagMap || !tagName) return null;
  if (tagMap instanceof Map) {
    return tagMap.get(tagName) || null;
  }
  if (typeof tagMap === 'object' && Object.prototype.hasOwnProperty.call(tagMap, tagName)) {
    return tagMap[tagName] || null;
  }
  return null;
}

function isWritable(tagMeta) {
  if (!tagMeta || typeof tagMeta !== 'object') return false;
  if (tagMeta.enabled === false) return false;
  const access = String(tagMeta.access || '').toLowerCase();
  return tagMeta.writeEnabled === true || access === 'write' || access === 'read-write';
}

function isReadable(tagMeta) {
  if (!tagMeta || typeof tagMeta !== 'object') return false;
  if (tagMeta.enabled === false) return false;
  return String(tagMeta.access || '').toLowerCase() !== 'write';
}

function isBooleanLike(v) {
  if (typeof v === 'boolean') return true;
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase();
    return s === 'true' || s === 'false';
  }
  return false;
}

function tryCoerceBool(v) {
  if (typeof v === 'boolean') return { ok: true, value: v };
  if (v === 1) return { ok: true, value: true };
  if (v === 0) return { ok: true, value: false };
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase();
    if (s === 'true' || s === '1') return { ok: true, value: true };
    if (s === 'false' || s === '0') return { ok: true, value: false };
  }
  return { ok: false, value: false };
}

function tryCoerceNumber(v) {
  if (typeof v === 'boolean' || v === null || v === undefined || typeof v === 'object') {
    return { ok: false, value: NaN };
  }
  if (typeof v === 'string' && v.trim() === '') return { ok: false, value: NaN };
  const n = Number(v);
  return Number.isFinite(n) ? { ok: true, value: n } : { ok: false, value: NaN };
}

function valuesMatch(actual, expected) {
  if (actual === null || actual === undefined || expected === null || expected === undefined) {
    return false;
  }
  if (isBooleanLike(expected) || isBooleanLike(actual)) {
    const ba = tryCoerceBool(actual);
    const be = tryCoerceBool(expected);
    return ba.ok && be.ok && ba.value === be.value;
  }
  const na = tryCoerceNumber(actual);
  const ne = tryCoerceNumber(expected);
  if (na.ok && ne.ok) {
    return na.value === ne.value;
  }
  return String(actual).trim() === String(expected).trim();
}

function normalizeTriggerValue(raw, fallback) {
  if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) {
    return { ok: true, value: fallback };
  }
  if (typeof raw === 'boolean') return { ok: true, value: raw };
  if (typeof raw === 'number') {
    return Number.isFinite(raw)
      ? { ok: true, value: raw }
      : { ok: false, error: 'jobTriggerValue must be a finite number or boolean.' };
  }
  if (typeof raw === 'string') {
    const s = raw.trim().toLowerCase();
    if (s === 'true') return { ok: true, value: true };
    if (s === 'false') return { ok: true, value: false };
    const n = Number(raw.trim());
    if (Number.isFinite(n)) return { ok: true, value: n };
  }
  return { ok: false, error: 'jobTriggerValue must be a finite number or boolean.' };
}

function normalizeExpectedValue(raw, fallback) {
  if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) {
    return { ok: true, value: fallback };
  }
  if (typeof raw === 'boolean') return { ok: true, value: raw };
  if (typeof raw === 'number') {
    return Number.isFinite(raw)
      ? { ok: true, value: raw }
      : { ok: false, error: 'ackExpectedValue must be a finite number, boolean, or non-empty string.' };
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > 64) {
      return { ok: false, error: 'ackExpectedValue string must be 1 to 64 characters.' };
    }
    return { ok: true, value: trimmed };
  }
  return { ok: false, error: 'ackExpectedValue must be a finite number, boolean, or non-empty string.' };
}

/**
 * Validate a template's PLC handshake / coordination area configuration.
 *
 * @param {unknown} payload
 * @param {{ writableTagMap?: Map<string, any> | Record<string, any>, allTagMap?: Map<string, any> | Record<string, any> }} [context]
 */
export function validateHandshakeConfig(payload, { writableTagMap = null, allTagMap = null } = {}) {
  const errors = [];

  if (!isSafePlainObject(payload)) {
    return { ok: false, errors: ['Handshake config must be a plain object.'], normalized: null };
  }
  const protoErr = hasForbiddenKeys(payload);
  if (protoErr) {
    return { ok: false, errors: [protoErr], normalized: null };
  }

  const enabled = payload.enabled === true;
  const dataRecordNumberTag = typeof payload.dataRecordNumberTag === 'string'
    ? payload.dataRecordNumberTag.trim()
    : '';
  const jobTriggerTag = typeof payload.jobTriggerTag === 'string'
    ? payload.jobTriggerTag.trim()
    : '';
  const ackTag = typeof payload.ackTag === 'string'
    ? payload.ackTag.trim()
    : '';
  const errorTag = typeof payload.errorTag === 'string'
    ? payload.errorTag.trim()
    : '';
  const errorActiveMode = typeof payload.errorActiveMode === 'string' && payload.errorActiveMode.trim()
    ? payload.errorActiveMode.trim().toLowerCase()
    : 'nonzero';
  const resetTriggerAfterAck = payload.resetTriggerAfterAck === undefined
    ? true
    : Boolean(payload.resetTriggerAfterAck);

  const rawTimeout = payload.timeoutMs === undefined || payload.timeoutMs === null || payload.timeoutMs === ''
    ? DEFAULT_HANDSHAKE_CONFIG.timeoutMs
    : Number(payload.timeoutMs);
  const rawPoll = payload.pollIntervalMs === undefined || payload.pollIntervalMs === null || payload.pollIntervalMs === ''
    ? DEFAULT_HANDSHAKE_CONFIG.pollIntervalMs
    : Number(payload.pollIntervalMs);

  let timeoutMs = DEFAULT_HANDSHAKE_CONFIG.timeoutMs;
  if (!Number.isInteger(rawTimeout) || rawTimeout < 500 || rawTimeout > 60000) {
    errors.push('timeoutMs must be an integer between 500 and 60000.');
  } else {
    timeoutMs = rawTimeout;
  }

  let pollIntervalMs = DEFAULT_HANDSHAKE_CONFIG.pollIntervalMs;
  if (!Number.isInteger(rawPoll) || rawPoll < 100 || rawPoll > 2000) {
    errors.push('pollIntervalMs must be an integer between 100 and 2000.');
  } else {
    pollIntervalMs = rawPoll;
  }

  const trigValCheck = normalizeTriggerValue(payload.jobTriggerValue, DEFAULT_HANDSHAKE_CONFIG.jobTriggerValue);
  if (!trigValCheck.ok) errors.push(trigValCheck.error);

  const ackValCheck = normalizeExpectedValue(payload.ackExpectedValue, DEFAULT_HANDSHAKE_CONFIG.ackExpectedValue);
  if (!ackValCheck.ok) errors.push(ackValCheck.error);

  if (enabled) {
    if (!jobTriggerTag) {
      errors.push('jobTriggerTag is required when PLC handshake is enabled.');
    } else {
      const meta = lookupTag(writableTagMap, jobTriggerTag);
      if (!meta || !isWritable(meta)) {
        errors.push(`jobTriggerTag "${jobTriggerTag}" must be a registered writable project tag.`);
      }
    }

    if (!ackTag) {
      errors.push('ackTag is required when PLC handshake is enabled.');
    } else {
      const meta = lookupTag(allTagMap, ackTag);
      if (!meta || !isReadable(meta)) {
        errors.push(`ackTag "${ackTag}" must be a registered readable project tag.`);
      }
    }

    if (dataRecordNumberTag) {
      const meta = lookupTag(writableTagMap, dataRecordNumberTag);
      if (!meta || !isWritable(meta)) {
        errors.push(`dataRecordNumberTag "${dataRecordNumberTag}" must be a registered writable project tag.`);
      }
    }

    if (errorTag) {
      const meta = lookupTag(allTagMap, errorTag);
      if (!meta || !isReadable(meta)) {
        errors.push(`errorTag "${errorTag}" must be a registered readable project tag.`);
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors, normalized: null };
  }

  return {
    ok: true,
    errors: [],
    normalized: {
      enabled,
      dataRecordNumberTag,
      jobTriggerTag,
      jobTriggerValue: trigValCheck.value,
      ackTag,
      ackExpectedValue: ackValCheck.value,
      errorTag,
      errorActiveMode,
      timeoutMs,
      pollIntervalMs,
      resetTriggerAfterAck,
    },
  };
}

/**
 * Evaluate a single poll snapshot of PLC handshake Ack and Error tags.
 * Fail-closed on missing or non-GOOD tag quality.
 *
 * @param {{
 *   config: Record<string, any>,
 *   ackTagLive: Record<string, any> | null,
 *   errorTagLive?: Record<string, any> | null,
 * }} params
 * @returns {{ state: 'ACKED' | 'PENDING' | 'PLC_ERROR' | 'BAD_QUALITY', reason?: string, ackValue?: any, errorValue?: any }}
 */
export function evaluateHandshakePoll({ config, ackTagLive, errorTagLive = null } = {}) {
  if (!config || typeof config !== 'object') {
    return { state: 'BAD_QUALITY', reason: 'Missing handshake configuration.' };
  }

  const ackQuality = String(ackTagLive?.quality || 'DISCONNECTED').toUpperCase();
  if (!ackTagLive || ackQuality !== 'GOOD') {
    return {
      state: 'BAD_QUALITY',
      reason: `Ack tag "${config.ackTag}" quality is ${ackQuality} (must be GOOD).`,
    };
  }

  if (config.errorTag) {
    const errQuality = String(errorTagLive?.quality || 'DISCONNECTED').toUpperCase();
    if (!errorTagLive || errQuality !== 'GOOD') {
      return {
        state: 'BAD_QUALITY',
        reason: `Error tag "${config.errorTag}" quality is ${errQuality} (must be GOOD).`,
      };
    }

    const ev = errorTagLive.value;
    const isErrActive =
      ev === true ||
      (typeof ev === 'string' && ev.trim().toLowerCase() === 'true') ||
      (typeof ev !== 'boolean' && ev !== null && ev !== undefined && String(ev).trim() !== '' && Number.isFinite(Number(ev)) && Number(ev) !== 0);

    if (isErrActive) {
      return {
        state: 'PLC_ERROR',
        errorValue: ev,
        reason: `PLC reported handshake error on tag "${config.errorTag}" (value=${String(ev)}).`,
      };
    }
  }

  if (valuesMatch(ackTagLive.value, config.ackExpectedValue)) {
    return { state: 'ACKED', ackValue: ackTagLive.value };
  }

  return { state: 'PENDING', ackValue: ackTagLive.value };
}
