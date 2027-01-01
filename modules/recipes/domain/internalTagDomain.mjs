// Pure domain logic for Recipe <Internal tag> memory tags (WinCC-inspired, zero-PLC ready).
// STRICTLY PURE: zero I/O, zero SQLite, zero HTTP, zero DOM, zero external imports.

export const INTERNAL_TAG_TYPES = Object.freeze(['integer', 'number', 'boolean', 'string']);
export const INTERNAL_DEVICE_ID = '__internal__';
export const INTERNAL_DEVICE_LABEL = '<Internal tag>';

const FORBIDDEN_PROTO_KEYS = Object.freeze(['__proto__', 'constructor', 'prototype']);
const TAG_NAME_RE = /^[a-zA-Z0-9._ -]{1,96}$/;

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

function parseOptionalLimit(v) {
  if (v === undefined || v === null || typeof v === 'boolean' || typeof v === 'object') {
    return null;
  }
  if (typeof v === 'string' && v.trim() === '') {
    return null;
  }
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function defaultForType(dataType) {
  if (dataType === 'boolean') return false;
  if (dataType === 'string') return '';
  return 0;
}

function coerceByType(rawValue, dataType) {
  if (!INTERNAL_TAG_TYPES.includes(dataType)) {
    return { ok: false, value: null, error: `Unsupported internal tag dataType "${String(dataType)}".` };
  }
  if (rawValue === null || rawValue === undefined) {
    return { ok: true, value: defaultForType(dataType) };
  }
  if (typeof rawValue === 'object' || typeof rawValue === 'function' || typeof rawValue === 'symbol') {
    return { ok: false, value: null, error: `Objects and arrays are not valid "${dataType}" values.` };
  }

  if (dataType === 'boolean') {
    if (typeof rawValue === 'boolean') return { ok: true, value: rawValue };
    if (rawValue === 1) return { ok: true, value: true };
    if (rawValue === 0) return { ok: true, value: false };
    if (typeof rawValue === 'string') {
      const s = rawValue.trim().toLowerCase();
      if (s === '' || s === 'false' || s === '0') return { ok: true, value: false };
      if (s === 'true' || s === '1') return { ok: true, value: true };
    }
    return { ok: false, value: null, error: `Invalid boolean value "${String(rawValue)}".` };
  }

  if (dataType === 'integer' || dataType === 'number') {
    if (typeof rawValue === 'boolean') {
      return { ok: false, value: null, error: `Boolean value is not valid for numeric type "${dataType}".` };
    }
    if (typeof rawValue === 'string' && rawValue.trim() === '') {
      return { ok: true, value: 0 };
    }
    const n = Number(rawValue);
    if (!Number.isFinite(n)) {
      return { ok: false, value: null, error: `Value "${String(rawValue)}" is not a finite number.` };
    }
    if (dataType === 'integer' && !Number.isSafeInteger(n)) {
      return { ok: false, value: null, error: `Value "${n}" is not a safe integer.` };
    }
    return { ok: true, value: n };
  }

  const str = String(rawValue).trim();
  if (str.length > 256) {
    return { ok: false, value: null, error: 'String value exceeds maximum length of 256 characters.' };
  }
  return { ok: true, value: str };
}

/**
 * Validate creation/update payload for a recipe <Internal tag>.
 *
 * @param {unknown} payload
 */
export function validateInternalTagPayload(payload) {
  const errors = [];

  if (!isSafePlainObject(payload)) {
    return { ok: false, errors: ['Internal tag payload must be a plain object.'], normalized: null };
  }
  const protoErr = hasForbiddenKeys(payload);
  if (protoErr) {
    return { ok: false, errors: [protoErr], normalized: null };
  }

  const rawName = payload.tagName ?? payload.name ?? '';
  const tagName = typeof rawName === 'string' ? rawName.trim() : '';
  if (!TAG_NAME_RE.test(tagName)) {
    errors.push('tagName is required and must be 1 to 96 characters (letters, digits, spaces, ., _, -).');
  } else if (FORBIDDEN_PROTO_KEYS.includes(tagName)) {
    errors.push(`tagName "${tagName}" is a reserved JavaScript property name and is forbidden.`);
  }

  const rawType = payload.dataType !== undefined && payload.dataType !== null && String(payload.dataType).trim() !== ''
    ? String(payload.dataType).trim().toLowerCase()
    : 'integer';
  const dataType = INTERNAL_TAG_TYPES.includes(rawType) ? rawType : '';
  if (!dataType) {
    errors.push(`Invalid dataType "${rawType}". Allowed: ${INTERNAL_TAG_TYPES.join(', ')}.`);
  }

  const unit = payload.unit === undefined || payload.unit === null ? '' : String(payload.unit).trim();
  if (unit.length > 32) {
    errors.push('unit must be at most 32 characters.');
  }

  const description = payload.description === undefined || payload.description === null
    ? ''
    : String(payload.description).trim();
  if (description.length > 256) {
    errors.push('description must be at most 256 characters.');
  }

  let minValue = null;
  let maxValue = null;
  if (dataType === 'integer' || dataType === 'number') {
    const rawMin = payload.minValue;
    const rawMax = payload.maxValue;
    if (rawMin !== undefined && rawMin !== null && !(typeof rawMin === 'string' && rawMin.trim() === '')) {
      const parsedMin = parseOptionalLimit(rawMin);
      if (parsedMin === null) errors.push('minValue must be a finite number.');
      else minValue = parsedMin;
    }
    if (rawMax !== undefined && rawMax !== null && !(typeof rawMax === 'string' && rawMax.trim() === '')) {
      const parsedMax = parseOptionalLimit(rawMax);
      if (parsedMax === null) errors.push('maxValue must be a finite number.');
      else maxValue = parsedMax;
    }
    if (minValue !== null && maxValue !== null && minValue > maxValue) {
      errors.push(`minValue (${minValue}) cannot exceed maxValue (${maxValue}).`);
    }
  }

  let currentValue = dataType ? defaultForType(dataType) : 0;
  if (dataType) {
    const rawInitial = payload.currentValue !== undefined
      ? payload.currentValue
      : (payload.initialValue !== undefined ? payload.initialValue : payload.defaultValue);
    const coerced = coerceByType(rawInitial, dataType);
    if (!coerced.ok) {
      errors.push(`currentValue: ${coerced.error}`);
    } else {
      currentValue = coerced.value;
      if (dataType === 'integer' || dataType === 'number') {
        if (minValue !== null && currentValue < minValue) {
          errors.push(`currentValue (${currentValue}) is below minValue (${minValue}).`);
        }
        if (maxValue !== null && currentValue > maxValue) {
          errors.push(`currentValue (${currentValue}) exceeds maxValue (${maxValue}).`);
        }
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
      tagName,
      dataType,
      unit,
      description,
      minValue,
      maxValue,
      currentValue,
    },
  };
}

/**
 * Coerce and bounds-check a runtime write value for an existing <Internal tag> record.
 *
 * @param {unknown} rawValue
 * @param {Record<string, any>} tagRecord
 */
export function coerceInternalTagWriteValue(rawValue, tagRecord) {
  if (!tagRecord || typeof tagRecord !== 'object') {
    return { ok: false, value: null, error: 'Internal tag record is required.' };
  }
  const dataType = String(tagRecord.dataType || 'integer').toLowerCase();
  const coerced = coerceByType(rawValue, dataType);
  if (!coerced.ok) {
    return { ok: false, value: null, error: coerced.error };
  }
  if (dataType === 'integer' || dataType === 'number') {
    const minV = parseOptionalLimit(tagRecord.minValue);
    const maxV = parseOptionalLimit(tagRecord.maxValue);
    if (minV !== null && coerced.value < minV) {
      return {
        ok: false,
        value: null,
        error: `Value ${coerced.value} for internal tag "${tagRecord.tagName}" is below minValue (${minV}).`,
      };
    }
    if (maxV !== null && coerced.value > maxV) {
      return {
        ok: false,
        value: null,
        error: `Value ${coerced.value} for internal tag "${tagRecord.tagName}" exceeds maxValue (${maxV}).`,
      };
    }
  }
  return { ok: true, value: coerced.value };
}
