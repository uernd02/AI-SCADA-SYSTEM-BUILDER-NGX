// Pure domain logic for the Recipes module (ISA-88 inspired setpoint management).
// STRICTLY PURE: zero I/O, zero SQLite, zero HTTP, zero cross-module imports.

export const RECIPE_STATUSES = Object.freeze(['DRAFT', 'APPROVED', 'ARCHIVED']);
export const EXECUTION_STATUSES = Object.freeze(['VERIFIED', 'PARTIAL', 'FAILED', 'BLOCKED']);
export const STEP_STATUSES = Object.freeze(['VERIFIED', 'MISMATCH', 'FAILED', 'BLOCKED', 'SKIPPED']);
export const INTERLOCK_OPERATORS = Object.freeze(['==', '!=', '<', '<=', '>', '>=']);
export const PARAM_DATA_TYPES = Object.freeze(['number', 'integer', 'boolean', 'string']);
export const ALLOWED_ROLES = Object.freeze(['viewer', 'operator', 'engineer', 'publisher', 'admin']);

const FORBIDDEN_PROTO_KEYS = Object.freeze(['__proto__', 'constructor', 'prototype']);
const PARAM_KEY_RE = /^[a-zA-Z0-9._-]{1,64}$/;
const PURE_SIGNED_NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;

const ROLE_PERMISSIONS = Object.freeze({
  read: Object.freeze(new Set(['viewer', 'operator', 'engineer', 'publisher', 'admin'])),
  download: Object.freeze(new Set(['operator', 'engineer', 'publisher', 'admin'])),
  upload: Object.freeze(new Set(['operator', 'engineer', 'publisher', 'admin'])),
  manage_templates: Object.freeze(new Set(['engineer', 'publisher', 'admin'])),
  manage_recipes: Object.freeze(new Set(['engineer', 'publisher', 'admin'])),
  approve_recipe: Object.freeze(new Set(['engineer', 'publisher', 'admin'])),
  archive_recipe: Object.freeze(new Set(['engineer', 'publisher', 'admin'])),
  delete_recipe: Object.freeze(new Set(['engineer', 'publisher', 'admin'])),
  import_recipe: Object.freeze(new Set(['engineer', 'publisher', 'admin'])),
});

const INTEGER_TAG_TYPES = Object.freeze(
  new Set(['int', 'integer', 'int8', 'uint8', 'int16', 'uint16', 'int32', 'uint32', 'sint', 'usint', 'dint', 'udint', 'word', 'dword'])
);
const BOOLEAN_TAG_TYPES = Object.freeze(new Set(['bool', 'boolean', 'bit', 'coil']));
const STRING_TAG_TYPES = Object.freeze(new Set(['string', 'str', 'text', 'char', 'ascii']));

/**
 * Check whether a value is a safe plain JavaScript object (not null, array, Date, etc.).
 *
 * @param {unknown} val
 * @returns {boolean}
 */
export function isSafePlainObject(val) {
  if (val === null || typeof val !== 'object' || Array.isArray(val)) {
    return false;
  }
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

/**
 * Recursively inspect an input value and throw if any object contains prototype-pollution keys
 * (__proto__, constructor, prototype) as own properties.
 *
 * @param {unknown} obj
 * @param {number} [maxDepth=32]
 */
export function assertNoPrototypePollution(obj, maxDepth = 32) {
  const seen = new Set();

  function walk(node, depth) {
    if (node === null || typeof node !== 'object') return;
    if (depth > maxDepth) {
      const err = new Error('Input nesting exceeds maximum allowed depth.');
      err.code = 'INPUT_TOO_DEEP';
      throw err;
    }
    if (seen.has(node)) return;
    seen.add(node);

    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        walk(node[i], depth + 1);
      }
      return;
    }

    const keys = Object.getOwnPropertyNames(node);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (FORBIDDEN_PROTO_KEYS.includes(k)) {
        const err = new Error(`Forbidden object key "${k}" rejected (prototype pollution guard).`);
        err.code = 'PROTOTYPE_POLLUTION';
        throw err;
      }
      walk(node[k], depth + 1);
    }
  }

  walk(obj, 0);
}

/**
 * Normalize a role string.
 * - Undefined, null, empty/whitespace, or unknown roles fail-closed to 'viewer'.
 * - Known roles are returned in canonical lowercase.
 *
 * @param {unknown} rawRole
 * @returns {'viewer' | 'operator' | 'engineer' | 'publisher' | 'admin'}
 */
export function normalizeRole(rawRole) {
  if (rawRole === undefined || rawRole === null) {
    return 'viewer';
  }
  const cleaned = String(rawRole).trim().toLowerCase();
  if (!cleaned) {
    return 'viewer';
  }
  if (ALLOWED_ROLES.includes(cleaned)) {
    return /** @type {'viewer' | 'operator' | 'engineer' | 'publisher' | 'admin'} */ (cleaned);
  }
  return 'viewer';
}

/**
 * Check whether the given role is permitted to execute a Recipes module action.
 * Unknown actions fail closed (false).
 *
 * @param {unknown} role
 * @param {string} action
 * @returns {boolean}
 */
export function hasPermission(role, action) {
  const normalized = normalizeRole(role);
  const allowedSet = ROLE_PERMISSIONS[action];
  if (!allowedSet) return false;
  return allowedSet.has(normalized);
}

/**
 * Determine whether a tag metadata object is writable according to project comm rules.
 *
 * @param {Record<string, any> | null | undefined} tagMeta
 * @returns {boolean}
 */
export function isTagWritable(tagMeta) {
  if (!tagMeta || typeof tagMeta !== 'object') return false;
  if (tagMeta.enabled === false) return false;
  const access = String(tagMeta.access || '').toLowerCase();
  return tagMeta.writeEnabled === true || access === 'write' || access === 'read-write';
}

/**
 * Infer a Recipes parameter dataType from a communication mapping data type.
 *
 * @param {unknown} rawTagType
 * @returns {'number' | 'integer' | 'boolean' | 'string'}
 */
export function inferParamDataType(rawTagType) {
  const t = String(rawTagType || '').trim().toLowerCase();
  if (BOOLEAN_TAG_TYPES.has(t)) return 'boolean';
  if (INTEGER_TAG_TYPES.has(t)) return 'integer';
  if (STRING_TAG_TYPES.has(t)) return 'string';
  return 'number';
}

/**
 * Strictly coerce and validate a parameter value against its declared dataType.
 * Rejects NaN, Infinity, objects, arrays, and out-of-type values.
 *
 * @param {unknown} rawValue
 * @param {string} dataType
 * @returns {{ ok: true, value: number | boolean | string } | { ok: false, error: string }}
 */
export function coerceParameterValue(rawValue, dataType) {
  if (!PARAM_DATA_TYPES.includes(dataType)) {
    return { ok: false, error: `Unsupported parameter dataType "${String(dataType)}".` };
  }

  if (rawValue === null || rawValue === undefined) {
    return { ok: false, error: `Value is required for type "${dataType}".` };
  }

  if (typeof rawValue === 'object' || typeof rawValue === 'function' || typeof rawValue === 'symbol') {
    return { ok: false, error: `Objects and arrays are not valid "${dataType}" values.` };
  }

  if (dataType === 'boolean') {
    if (typeof rawValue === 'boolean') {
      return { ok: true, value: rawValue };
    }
    if (typeof rawValue === 'number') {
      if (rawValue === 1) return { ok: true, value: true };
      if (rawValue === 0) return { ok: true, value: false };
      return { ok: false, error: `Invalid boolean numeric value "${rawValue}". Expected 0 or 1.` };
    }
    if (typeof rawValue === 'string') {
      const s = rawValue.trim().toLowerCase();
      if (s === 'true' || s === '1') return { ok: true, value: true };
      if (s === 'false' || s === '0') return { ok: true, value: false };
      return { ok: false, error: `Invalid boolean value "${rawValue}".` };
    }
    return { ok: false, error: `Invalid boolean value.` };
  }

  if (dataType === 'number' || dataType === 'integer') {
    if (typeof rawValue === 'boolean') {
      return { ok: false, error: `Boolean value is not valid for numeric type "${dataType}".` };
    }
    if (typeof rawValue === 'string' && rawValue.trim() === '') {
      return { ok: false, error: `Empty string is not a valid "${dataType}" value.` };
    }
    const num = Number(rawValue);
    if (!Number.isFinite(num)) {
      return { ok: false, error: `Value "${String(rawValue)}" is not a finite number.` };
    }
    if (dataType === 'integer' && !Number.isSafeInteger(num)) {
      return { ok: false, error: `Value "${num}" is not a safe integer.` };
    }
    return { ok: true, value: num };
  }

  // dataType === 'string'
  const str = String(rawValue).trim();
  if (str.length > 256) {
    return { ok: false, error: `String value exceeds maximum length of 256 characters.` };
  }
  return { ok: true, value: str };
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

/**
 * Safely parse an optional numeric limit (min/max/writeMin/writeMax).
 * Returns null for undefined, null, boolean, object, or empty/whitespace strings
 * so empty strings never coerce to 0.
 *
 * @param {unknown} v
 * @returns {number | null}
 */
export function parseOptionalLimit(v) {
  if (v === undefined || v === null || typeof v === 'boolean' || typeof v === 'object') {
    return null;
  }
  if (typeof v === 'string' && v.trim() === '') {
    return null;
  }
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function parseOptionalFiniteNumber(raw, fieldLabel, errors) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'string' && raw.trim() === '') return null;
  if (typeof raw === 'boolean' || typeof raw === 'object') {
    errors.push(`${fieldLabel} must be a finite number.`);
    return null;
  }
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    errors.push(`${fieldLabel} must be a finite number.`);
    return null;
  }
  return n;
}

function parseOptionalBoolean(raw, defaultValue, fieldLabel, errors) {
  if (raw === undefined || raw === null) return defaultValue;
  if (typeof raw !== 'boolean') {
    errors.push(`${fieldLabel} must be a boolean.`);
    return defaultValue;
  }
  return raw;
}

function checkNumericBounds(val, { minValue, maxValue, writeMin, writeMax }, label) {
  const errs = [];
  const minV = parseOptionalLimit(minValue);
  const maxV = parseOptionalLimit(maxValue);
  const wMin = parseOptionalLimit(writeMin);
  const wMax = parseOptionalLimit(writeMax);
  if (minV !== null && val < minV) {
    errs.push(`${label} (${val}) is below template minimum (${minV}).`);
  }
  if (maxV !== null && val > maxV) {
    errs.push(`${label} (${val}) exceeds template maximum (${maxV}).`);
  }
  if (wMin !== null && val < wMin) {
    errs.push(`${label} (${val}) is below PLC tag write minimum (${wMin}).`);
  }
  if (wMax !== null && val > wMax) {
    errs.push(`${label} (${val}) exceeds PLC tag write maximum (${wMax}).`);
  }
  return errs;
}

/**
 * Validate a recipe template creation or update payload.
 *
 * @param {unknown} payload
 * @param {{ writableTagMap?: Map<string, any> | Record<string, any>, allTagMap?: Map<string, any> | Record<string, any> }} [context]
 * @returns {{ ok: boolean, errors: string[], normalized: Record<string, any> | null }}
 */
export function validateTemplatePayload(payload, { writableTagMap = null, allTagMap = null } = {}) {
  const errors = [];

  if (!isSafePlainObject(payload)) {
    return { ok: false, errors: ['Template payload must be a plain object.'], normalized: null };
  }

  try {
    assertNoPrototypePollution(payload);
  } catch (err) {
    return { ok: false, errors: [err.message], normalized: null };
  }

  const name = typeof payload.name === 'string' ? payload.name.trim() : '';
  if (name.length < 1 || name.length > 120) {
    errors.push('Template name is required and must be 1 to 120 characters.');
  }

  const description = payload.description === undefined || payload.description === null
    ? ''
    : String(payload.description).trim();
  if (description.length > 500) {
    errors.push('Template description must be at most 500 characters.');
  }

  const equipmentArea = payload.equipmentArea === undefined || payload.equipmentArea === null
    ? ''
    : String(payload.equipmentArea).trim();
  if (equipmentArea.length > 120) {
    errors.push('Equipment area must be at most 120 characters.');
  }

  const blockOnCriticalAlarms = parseOptionalBoolean(payload.blockOnCriticalAlarms, true, 'blockOnCriticalAlarms', errors);
  const requireApproved = parseOptionalBoolean(payload.requireApproved, true, 'requireApproved', errors);
  const stopOnError = parseOptionalBoolean(payload.stopOnError, true, 'stopOnError', errors);
  const verifyReadback = parseOptionalBoolean(payload.verifyReadback, true, 'verifyReadback', errors);

  const interlockTag = payload.interlockTag === undefined || payload.interlockTag === null
    ? ''
    : String(payload.interlockTag).trim();
  let interlockOperator = null;
  let interlockExpectedValue = null;

  if (interlockTag.length > 128) {
    errors.push('Interlock tag name must be at most 128 characters.');
  } else if (interlockTag.length > 0) {
    const tagPool = allTagMap || writableTagMap;
    const ilMeta = lookupTag(tagPool, interlockTag);
    if (!ilMeta) {
      errors.push(`Interlock tag "${interlockTag}" does not exist in project tags.`);
    }

    const rawOp = payload.interlockOperator === undefined || payload.interlockOperator === null || payload.interlockOperator === ''
      ? '=='
      : String(payload.interlockOperator).trim();
    if (!INTERLOCK_OPERATORS.includes(rawOp)) {
      errors.push(`Invalid interlockOperator "${rawOp}". Allowed: ${INTERLOCK_OPERATORS.join(', ')}.`);
    } else {
      interlockOperator = rawOp;
    }

    const rawExpected = payload.interlockExpectedValue;
    if (
      rawExpected === undefined ||
      rawExpected === null ||
      (typeof rawExpected === 'string' && rawExpected.trim() === '')
    ) {
      errors.push('interlockExpectedValue is required when interlockTag is configured.');
    } else if (typeof rawExpected === 'number') {
      if (!Number.isFinite(rawExpected)) {
        errors.push('interlockExpectedValue must be a finite number.');
      } else {
        interlockExpectedValue = rawExpected;
      }
    } else if (typeof rawExpected === 'boolean') {
      interlockExpectedValue = rawExpected;
    } else if (typeof rawExpected === 'string') {
      const trimmed = rawExpected.trim();
      if (trimmed.length > 128) {
        errors.push('interlockExpectedValue string must be at most 128 characters.');
      } else {
        interlockExpectedValue = trimmed;
      }
    } else {
      errors.push('interlockExpectedValue must be a number, boolean, or string.');
    }
  }

  const rawParams = payload.parameters;
  const normalizedParams = [];
  if (!Array.isArray(rawParams) || rawParams.length < 1) {
    errors.push('Template must define at least 1 parameter.');
  } else if (rawParams.length > 200) {
    errors.push('Template cannot exceed 200 parameters.');
  } else {
    const seenKeys = new Set();
    const seenTags = new Set();

    for (let i = 0; i < rawParams.length; i++) {
      const p = rawParams[i];
      const prefix = `Parameter[${i}]`;
      if (!isSafePlainObject(p)) {
        errors.push(`${prefix} must be a plain object.`);
        continue;
      }

      const paramKey = String(p.paramKey ?? p.key ?? '').trim();
      if (!PARAM_KEY_RE.test(paramKey)) {
        errors.push(`${prefix} key "${paramKey}" must be 1..64 alphanumeric/._- characters.`);
      } else if (FORBIDDEN_PROTO_KEYS.includes(paramKey)) {
        errors.push(`${prefix} key "${paramKey}" is a reserved JavaScript property name and is forbidden.`);
      } else if (seenKeys.has(paramKey)) {
        errors.push(`Duplicate parameter key "${paramKey}" in template.`);
      } else {
        seenKeys.add(paramKey);
      }

      const label = String(p.label ?? '').trim();
      if (label.length < 1 || label.length > 120) {
        errors.push(`${prefix} (${paramKey || i}) label is required and must be 1..120 characters.`);
      }

      const tagName = String(p.tagName ?? p.tag ?? '').trim();
      let tagMeta = null;
      if (!tagName) {
        errors.push(`${prefix} (${paramKey || i}) tagName is required.`);
      } else {
        if (seenTags.has(tagName)) {
          errors.push(`Duplicate PLC tag "${tagName}" in template (each PLC tag may only be bound once per template).`);
        } else {
          seenTags.add(tagName);
        }

        tagMeta = lookupTag(writableTagMap, tagName);
        if (!tagMeta || !isTagWritable(tagMeta)) {
          errors.push(`${prefix} (${paramKey || i}) tag "${tagName}" is not a registered writable project tag.`);
        }
      }

      const rawType = p.dataType !== undefined && p.dataType !== null && String(p.dataType).trim() !== ''
        ? String(p.dataType).trim().toLowerCase()
        : inferParamDataType(tagMeta?.dataType);
      if (!PARAM_DATA_TYPES.includes(rawType)) {
        errors.push(`${prefix} (${paramKey || i}) invalid dataType "${rawType}". Allowed: ${PARAM_DATA_TYPES.join(', ')}.`);
        continue;
      }

      const unit = String(p.unit ?? tagMeta?.unit ?? '').trim();
      if (unit.length > 32) {
        errors.push(`${prefix} (${paramKey || i}) unit must be at most 32 characters.`);
      }

      let minValue = null;
      let maxValue = null;
      const tagWriteMin = parseOptionalLimit(tagMeta?.writeMin);
      const tagWriteMax = parseOptionalLimit(tagMeta?.writeMax);

      if (rawType === 'number' || rawType === 'integer') {
        minValue = parseOptionalFiniteNumber(p.minValue, `${prefix} (${paramKey}) minValue`, errors);
        maxValue = parseOptionalFiniteNumber(p.maxValue, `${prefix} (${paramKey}) maxValue`, errors);

        if (minValue !== null && tagWriteMin !== null && minValue < tagWriteMin) {
          errors.push(`${prefix} (${paramKey}) minValue (${minValue}) cannot be below tag writeMin (${tagWriteMin}).`);
        }
        if (maxValue !== null && tagWriteMax !== null && maxValue > tagWriteMax) {
          errors.push(`${prefix} (${paramKey}) maxValue (${maxValue}) cannot exceed tag writeMax (${tagWriteMax}).`);
        }
        if (minValue !== null && maxValue !== null && minValue > maxValue) {
          errors.push(`${prefix} (${paramKey}) minValue (${minValue}) cannot exceed maxValue (${maxValue}).`);
        }
      }

      let tolerance = 0;
      if (p.tolerance !== undefined && p.tolerance !== null && !(typeof p.tolerance === 'string' && p.tolerance.trim() === '')) {
        const parsedTol = parseOptionalFiniteNumber(p.tolerance, `${prefix} (${paramKey}) tolerance`, errors);
        if (parsedTol !== null) {
          if (parsedTol < 0) {
            errors.push(`${prefix} (${paramKey}) tolerance must be non-negative.`);
          } else {
            tolerance = parsedTol;
          }
        }
      }

      const coercedDefault = coerceParameterValue(p.defaultValue, rawType);
      if (!coercedDefault.ok) {
        errors.push(`${prefix} (${paramKey}) defaultValue: ${coercedDefault.error}`);
      } else if (rawType === 'number' || rawType === 'integer') {
        const bErrs = checkNumericBounds(
          /** @type {number} */ (coercedDefault.value),
          { minValue, maxValue, writeMin: tagWriteMin, writeMax: tagWriteMax },
          `${prefix} (${paramKey}) defaultValue`
        );
        errors.push(...bErrs);
      }

      let sortOrder = i;
      if (p.sortOrder !== undefined && p.sortOrder !== null && p.sortOrder !== '') {
        const so = Number(p.sortOrder);
        if (!Number.isSafeInteger(so)) {
          errors.push(`${prefix} (${paramKey}) sortOrder must be an integer.`);
        } else {
          sortOrder = so;
        }
      }

      const mappingId = String(tagMeta?.mappingId || p.mappingId || tagName).trim();

      normalizedParams.push({
        paramKey,
        label,
        tagName,
        mappingId,
        dataType: rawType,
        unit,
        minValue,
        maxValue,
        tolerance,
        defaultValue: coercedDefault.ok ? coercedDefault.value : null,
        sortOrder,
        _origIdx: i,
      });
    }
  }

  normalizedParams.sort((a, b) => a.sortOrder - b.sortOrder || a._origIdx - b._origIdx);
  const finalParams = normalizedParams.map(({ _origIdx, ...rest }) => rest);

  if (errors.length > 0) {
    return { ok: false, errors, normalized: null };
  }

  return {
    ok: true,
    errors: [],
    normalized: {
      name,
      description,
      equipmentArea,
      blockOnCriticalAlarms,
      requireApproved,
      stopOnError,
      verifyReadback,
      interlockTag,
      interlockOperator,
      interlockExpectedValue,
      parameters: finalParams,
    },
  };
}

/**
 * Validate a recipe creation or update payload against its template and live writable tags.
 *
 * @param {unknown} payload
 * @param {Record<string, any>} template
 * @param {{ writableTagMap?: Map<string, any> | Record<string, any>, useDefaults?: boolean, rejectUnknownParams?: boolean }} [options]
 * @returns {{ ok: boolean, errors: string[], normalized: Record<string, any> | null }}
 */
export function validateRecipePayload(
  payload,
  template,
  { writableTagMap = null, useDefaults = false, rejectUnknownParams = false } = {}
) {
  const errors = [];

  if (!isSafePlainObject(payload)) {
    return { ok: false, errors: ['Recipe payload must be a plain object.'], normalized: null };
  }

  try {
    assertNoPrototypePollution(payload);
  } catch (err) {
    return { ok: false, errors: [err.message], normalized: null };
  }

  if (!template || !Array.isArray(template.parameters) || template.parameters.length === 0) {
    return { ok: false, errors: ['Valid recipe template with parameters is required.'], normalized: null };
  }

  const name = typeof payload.name === 'string' ? payload.name.trim() : '';
  if (name.length < 1 || name.length > 120) {
    errors.push('Recipe name is required and must be 1 to 120 characters.');
  }

  const code = payload.code === undefined || payload.code === null ? '' : String(payload.code).trim();
  if (code.length > 64) {
    errors.push('Recipe code must be at most 64 characters.');
  }

  const description = payload.description === undefined || payload.description === null
    ? ''
    : String(payload.description).trim();
  if (description.length > 500) {
    errors.push('Recipe description must be at most 500 characters.');
  }

  const notes = payload.notes === undefined || payload.notes === null ? '' : String(payload.notes).trim();
  if (notes.length > 1000) {
    errors.push('Recipe notes must be at most 1000 characters.');
  }

  const allowDefaults = useDefaults === true || payload.useDefaults === true;
  const rawValues = payload.values;
  const inputByKey = new Map();
  const inputByTag = new Map();
  const validParamKeys = new Set(template.parameters.map((p) => p.paramKey));
  const validTagNames = new Set(template.parameters.map((p) => p.tagName));

  if (Array.isArray(rawValues)) {
    for (let i = 0; i < rawValues.length; i++) {
      const entry = rawValues[i];
      if (!isSafePlainObject(entry)) {
        errors.push(`values[${i}] must be a plain object.`);
        continue;
      }
      const k = String(entry.paramKey ?? entry.key ?? '').trim();
      const t = String(entry.tagName ?? entry.tag ?? '').trim();
      if (k) {
        if (inputByKey.has(k)) {
          errors.push(`Duplicate parameter key "${k}" in recipe values.`);
        } else {
          inputByKey.set(k, entry.value);
        }
        if (rejectUnknownParams && !validParamKeys.has(k)) {
          errors.push(`Unknown parameter key "${k}" is not defined in template "${template.name}".`);
        }
      }
      if (t) {
        if (inputByTag.has(t)) {
          errors.push(`Duplicate tagName "${t}" in recipe values.`);
        } else {
          inputByTag.set(t, entry.value);
        }
        if (rejectUnknownParams && !k && !validTagNames.has(t)) {
          errors.push(`Unknown parameter tag "${t}" is not defined in template "${template.name}".`);
        }
      }
    }
  } else if (isSafePlainObject(rawValues)) {
    for (const [k, v] of Object.entries(rawValues)) {
      if (rejectUnknownParams && !validParamKeys.has(k) && !validTagNames.has(k)) {
        errors.push(`Unknown parameter key "${k}" is not defined in template "${template.name}".`);
      }
      inputByKey.set(k, v);
      inputByTag.set(k, v);
    }
  } else if (rawValues !== undefined && rawValues !== null) {
    errors.push('Recipe values must be an array or key-value object.');
  }

  const normalizedValues = [];

  for (let i = 0; i < template.parameters.length; i++) {
    const param = template.parameters[i];
    let hasValue = false;
    let rawVal;

    if (inputByKey.has(param.paramKey)) {
      hasValue = true;
      rawVal = inputByKey.get(param.paramKey);
    } else if (inputByTag.has(param.tagName)) {
      hasValue = true;
      rawVal = inputByTag.get(param.tagName);
    } else if (allowDefaults) {
      hasValue = true;
      rawVal = param.defaultValue;
    }

    if (!hasValue) {
      errors.push(`Missing value for parameter "${param.paramKey}" (${param.tagName}).`);
      continue;
    }

    const coerced = coerceParameterValue(rawVal, param.dataType);
    if (!coerced.ok) {
      errors.push(`Parameter "${param.paramKey}": ${coerced.error}`);
      continue;
    }

    if (param.dataType === 'number' || param.dataType === 'integer') {
      const tagMeta = lookupTag(writableTagMap, param.tagName);
      const bErrs = checkNumericBounds(
        /** @type {number} */ (coerced.value),
        {
          minValue: param.minValue,
          maxValue: param.maxValue,
          writeMin: tagMeta?.writeMin,
          writeMax: tagMeta?.writeMax,
        },
        `Parameter "${param.paramKey}"`
      );
      errors.push(...bErrs);
    }

    normalizedValues.push({
      paramKey: param.paramKey,
      tagName: param.tagName,
      value: coerced.value,
    });
  }

  if (errors.length > 0) {
    return { ok: false, errors, normalized: null };
  }

  return {
    ok: true,
    errors: [],
    normalized: {
      name,
      code,
      description,
      notes,
      values: normalizedValues,
    },
  };
}

/**
 * Determine if a recipe status allows in-place edits.
 * Only DRAFT recipes are mutable; APPROVED and ARCHIVED recipes are immutable.
 *
 * @param {string} status
 * @returns {boolean}
 */
export function isRecipeMutable(status) {
  return String(status || '').toUpperCase() === 'DRAFT';
}

/**
 * Validate lifecycle status transitions for a recipe.
 * Allowed transitions:
 *   DRAFT -> APPROVED
 *   DRAFT -> ARCHIVED
 *   APPROVED -> ARCHIVED
 * In-place APPROVED -> DRAFT or ARCHIVED -> * transitions are forbidden (must clone to new DRAFT version).
 *
 * @param {string} currentStatus
 * @param {string} targetStatus
 * @returns {{ ok: boolean, error?: string }}
 */
export function validateStatusTransition(currentStatus, targetStatus) {
  const cur = String(currentStatus || '').toUpperCase();
  const next = String(targetStatus || '').toUpperCase();

  if (!RECIPE_STATUSES.includes(cur)) {
    return { ok: false, error: `Invalid current status "${cur}".` };
  }
  if (!RECIPE_STATUSES.includes(next)) {
    return { ok: false, error: `Invalid target status "${next}".` };
  }
  if (cur === next) {
    return { ok: false, error: `Recipe is already in "${cur}" status.` };
  }

  if (cur === 'DRAFT' && (next === 'APPROVED' || next === 'ARCHIVED')) {
    return { ok: true };
  }
  if (cur === 'APPROVED' && next === 'ARCHIVED') {
    return { ok: true };
  }
  if (cur === 'APPROVED' && next === 'DRAFT') {
    return {
      ok: false,
      error: 'Approved recipes are immutable in-place. Clone the recipe to create a new DRAFT version.',
    };
  }
  return {
    ok: false,
    error: `Cannot transition recipe from "${cur}" to "${next}". Clone to create a new DRAFT version.`,
  };
}

function isBooleanLikeOperand(v) {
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

/**
 * Evaluate a single interlock condition against a live tag value.
 * Fails closed (returns false) on invalid operators or incomparable types.
 *
 * @param {unknown} liveValue
 * @param {string} operator
 * @param {unknown} expectedValue
 * @returns {boolean}
 */
export function compareInterlock(liveValue, operator, expectedValue) {
  if (!INTERLOCK_OPERATORS.includes(operator)) return false;
  if (liveValue === null || liveValue === undefined || expectedValue === null || expectedValue === undefined) {
    return false;
  }

  if (operator === '<' || operator === '<=' || operator === '>' || operator === '>=') {
    const a = tryCoerceNumber(liveValue);
    const b = tryCoerceNumber(expectedValue);
    if (!a.ok || !b.ok) return false;
    if (operator === '<') return a.value < b.value;
    if (operator === '<=') return a.value <= b.value;
    if (operator === '>') return a.value > b.value;
    return a.value >= b.value;
  }

  // == or !=
  let equal = false;
  if (isBooleanLikeOperand(expectedValue) || isBooleanLikeOperand(liveValue)) {
    const ba = tryCoerceBool(liveValue);
    const bb = tryCoerceBool(expectedValue);
    if (!ba.ok || !bb.ok) return false;
    equal = ba.value === bb.value;
  } else {
    const na = tryCoerceNumber(liveValue);
    const nb = tryCoerceNumber(expectedValue);
    if (na.ok && nb.ok) {
      equal = na.value === nb.value;
    } else {
      equal = String(liveValue).trim() === String(expectedValue).trim();
    }
  }

  return operator === '==' ? equal : !equal;
}

function buildRecipeValueLookup(recipe) {
  const byKey = new Map();
  const byTag = new Map();
  const vals = recipe?.values;
  if (Array.isArray(vals)) {
    for (let i = 0; i < vals.length; i++) {
      const item = vals[i];
      if (!item) continue;
      if (item.paramKey) byKey.set(item.paramKey, item.value);
      if (item.tagName) byTag.set(item.tagName, item.value);
    }
  } else if (isSafePlainObject(vals)) {
    for (const [k, v] of Object.entries(vals)) {
      byKey.set(k, v);
      byTag.set(k, v);
    }
  }
  return { byKey, byTag };
}

/**
 * Pure industrial safety pre-check evaluated before any PLC download.
 * Fail-closed on bad interlock quality, active critical alarms, unavailable alarm subsystem,
 * unapproved/archived status, unentitled tags, disconnected devices, read-only tags,
 * bad parameter tag quality, or out-of-bounds values.
 *
 * @param {{
 *   template: Record<string, any>,
 *   recipe: Record<string, any>,
 *   liveTagMap: Map<string, any> | Record<string, any>,
 *   criticalAlarmCount?: number | null,
 *   alarmCheck?: { available: boolean, count: number | null, error?: string } | null,
 *   entitledTagSet?: Set<string> | null,
 *   entitlementsEnforced?: boolean,
 * }} params
 * @returns {{
 *   allowed: boolean,
 *   blockers: Array<{ code: string, message: string, tagName?: string }>,
 *   warnings: Array<{ code: string, message: string, tagName?: string }>,
 * }}
 */
export function evaluateInterlocks({
  template,
  recipe,
  liveTagMap,
  criticalAlarmCount,
  alarmCheck = null,
  entitledTagSet = null,
  entitlementsEnforced = false,
}) {
  const blockers = [];
  const warnings = [];

  if (!template || !recipe) {
    blockers.push({ code: 'INVALID_CONTEXT', message: 'Template and recipe are required for interlock evaluation.' });
    return { allowed: false, blockers, warnings };
  }

  // 1. Recipe lifecycle status check
  const status = String(recipe.status || '').toUpperCase();
  if (status === 'ARCHIVED') {
    blockers.push({
      code: 'RECIPE_ARCHIVED',
      message: `Recipe "${recipe.name}" (v${recipe.version}) is ARCHIVED and cannot be downloaded to PLC.`,
    });
  } else if (template.requireApproved && status !== 'APPROVED') {
    blockers.push({
      code: 'RECIPE_NOT_APPROVED',
      message: `Template "${template.name}" requires APPROVED recipes, but "${recipe.name}" is ${status}.`,
    });
  }

  // 2. Active critical alarm interlock (fail-closed when alarm subsystem is unavailable)
  if (template.blockOnCriticalAlarms) {
    let resolvedAlarmCheck;
    if (alarmCheck && typeof alarmCheck === 'object') {
      resolvedAlarmCheck = {
        available: alarmCheck.available === true,
        count: alarmCheck.available === true ? Number(alarmCheck.count) : null,
        error: alarmCheck.error ? String(alarmCheck.error) : '',
      };
    } else if (criticalAlarmCount === null || criticalAlarmCount === undefined) {
      resolvedAlarmCheck = {
        available: false,
        count: null,
        error: 'Critical alarm status unavailable.',
      };
    } else {
      const n = Number(criticalAlarmCount);
      if (typeof criticalAlarmCount === 'boolean' || !Number.isFinite(n) || n < 0) {
        resolvedAlarmCheck = {
          available: false,
          count: null,
          error: 'Invalid critical alarm count.',
        };
      } else {
        resolvedAlarmCheck = { available: true, count: n, error: '' };
      }
    }

    if (!resolvedAlarmCheck.available || !Number.isFinite(resolvedAlarmCheck.count)) {
      blockers.push({
        code: 'ALARM_SUBSYSTEM_UNAVAILABLE',
        message: `Download blocked: alarm subsystem is unavailable (${resolvedAlarmCheck.error || 'cannot verify active critical alarms'}).`,
      });
    } else if (resolvedAlarmCheck.count > 0) {
      blockers.push({
        code: 'CRITICAL_ALARM_ACTIVE',
        message: `Download blocked: ${resolvedAlarmCheck.count} active CRITICAL alarm(s) present on this project.`,
      });
    }
  }

  // 3. Hardware/process interlock tag condition (fail-closed)
  const ilTag = String(template.interlockTag || '').trim();
  if (ilTag) {
    const liveIl = lookupTag(liveTagMap, ilTag);
    const quality = String(liveIl?.quality || 'DISCONNECTED').toUpperCase();
    if (!liveIl || quality !== 'GOOD') {
      blockers.push({
        code: 'INTERLOCK_TAG_BAD_QUALITY',
        tagName: ilTag,
        message: `Interlock tag "${ilTag}" quality is ${quality} (must be GOOD to permit download).`,
      });
    } else if (!compareInterlock(liveIl.value, template.interlockOperator, template.interlockExpectedValue)) {
      blockers.push({
        code: 'INTERLOCK_CONDITION_FAILED',
        tagName: ilTag,
        message: `Interlock condition failed: ${ilTag} (${String(liveIl.value)}) does not satisfy "${template.interlockOperator} ${String(template.interlockExpectedValue)}".`,
      });
    }
  }

  // 4. Per-parameter writability, entitlement, device connection, quality, and bounds checks
  const params = Array.isArray(template.parameters) ? template.parameters : [];
  if (params.length === 0) {
    blockers.push({
      code: 'NO_PARAMETERS',
      message: `Template "${template.name}" has no parameters configured.`,
    });
  }

  const { byKey, byTag } = buildRecipeValueLookup(recipe);

  for (let i = 0; i < params.length; i++) {
    const param = params[i];
    const tagName = param.tagName;

    const live = lookupTag(liveTagMap, tagName);
    if (!live || !isTagWritable(live)) {
      blockers.push({
        code: 'TAG_NOT_WRITABLE',
        tagName,
        message: `Tag "${tagName}" is not available or not writable in current project communication mappings.`,
      });
    } else {
      if (entitlementsEnforced && entitledTagSet && !entitledTagSet.has(tagName)) {
        blockers.push({
          code: 'TAG_NOT_ENTITLED',
          tagName,
          message: `Tag "${tagName}" is disabled for Recipes by project entitlement.`,
        });
      }

      const devState = String(live.deviceState || 'disconnected').toLowerCase();
      if (devState !== 'connected') {
        blockers.push({
          code: 'DEVICE_DISCONNECTED',
          tagName,
          message: `Device for tag "${tagName}" is "${devState}" (must be connected).`,
        });
      } else {
        const access = String(live.access || '').toLowerCase();
        const quality = String(live.quality || 'DISCONNECTED').toUpperCase();
        if (access !== 'write' && quality !== 'GOOD') {
          blockers.push({
            code: 'TAG_BAD_QUALITY',
            tagName,
            message: `Tag "${tagName}" quality is ${quality} (must be GOOD to permit download).`,
          });
        }
      }
    }

    const hasVal = byKey.has(param.paramKey) || byTag.has(tagName);
    const rawTarget = byKey.has(param.paramKey) ? byKey.get(param.paramKey) : byTag.get(tagName);
    if (!hasVal) {
      blockers.push({
        code: 'VALUE_OUT_OF_BOUNDS',
        tagName,
        message: `Missing recipe value for parameter "${param.paramKey}" (${tagName}).`,
      });
      continue;
    }

    const coerced = coerceParameterValue(rawTarget, param.dataType);
    if (!coerced.ok) {
      blockers.push({
        code: 'VALUE_OUT_OF_BOUNDS',
        tagName,
        message: `Invalid value for "${param.paramKey}" (${tagName}): ${coerced.error}`,
      });
      continue;
    }

    if (param.dataType === 'number' || param.dataType === 'integer') {
      const bErrs = checkNumericBounds(
        /** @type {number} */ (coerced.value),
        {
          minValue: param.minValue,
          maxValue: param.maxValue,
          writeMin: live?.writeMin,
          writeMax: live?.writeMax,
        },
        `Parameter "${param.paramKey}" (${tagName})`
      );
      for (let j = 0; j < bErrs.length; j++) {
        blockers.push({
          code: 'VALUE_OUT_OF_BOUNDS',
          tagName,
          message: bErrs[j],
        });
      }
    }
  }

  return {
    allowed: blockers.length === 0,
    blockers,
    warnings,
  };
}

/**
 * Verify a PLC readback value against a recipe target value and tolerance.
 *
 * @param {{ targetValue: unknown, actualValue: unknown, dataType: string, tolerance?: number }} params
 * @returns {{ verified: boolean, deviation: number | null }}
 */
export function verifyReadbackValue({ targetValue, actualValue, dataType, tolerance = 0 }) {
  if (
    targetValue === null ||
    targetValue === undefined ||
    actualValue === null ||
    actualValue === undefined
  ) {
    return { verified: false, deviation: null };
  }

  if (dataType === 'boolean') {
    const t = tryCoerceBool(targetValue);
    const a = tryCoerceBool(actualValue);
    if (!t.ok || !a.ok) return { verified: false, deviation: null };
    const verified = a.value === t.value;
    return { verified, deviation: verified ? 0 : 1 };
  }

  if (dataType === 'number' || dataType === 'integer') {
    const t = tryCoerceNumber(targetValue);
    const a = tryCoerceNumber(actualValue);
    if (!t.ok || !a.ok) {
      return { verified: false, deviation: null };
    }
    const tolParsed = tryCoerceNumber(tolerance);
    const tol = tolParsed.ok && tolParsed.value >= 0 ? tolParsed.value : 0;
    const deviation = Math.abs(a.value - t.value);
    if (dataType === 'number') {
      const eps = Math.max(1e-9, Math.abs(t.value) * 1e-12);
      return {
        verified: deviation <= tol + eps,
        deviation,
      };
    }
    return {
      verified: deviation <= tol,
      deviation,
    };
  }

  // string
  const verified = String(actualValue).trim() === String(targetValue).trim();
  return { verified, deviation: null };
}

/**
 * Compute side-by-side comparison between a recipe's target setpoints and current live PLC values.
 *
 * @param {Record<string, any>} template
 * @param {Record<string, any>} recipe
 * @param {Map<string, any> | Record<string, any>} liveTagMap
 * @returns {{
 *   items: Array<Record<string, any>>,
 *   summary: { totalParams: number, inSyncCount: number, outOfSyncCount: number, badQualityCount: number }
 * }}
 */
export function computeRecipeDiff(template, recipe, liveTagMap) {
  const params = Array.isArray(template?.parameters) ? template.parameters : [];
  const { byKey, byTag } = buildRecipeValueLookup(recipe);

  const items = [];
  let inSyncCount = 0;
  let outOfSyncCount = 0;
  let badQualityCount = 0;

  for (let i = 0; i < params.length; i++) {
    const param = params[i];
    const targetValue = byKey.has(param.paramKey)
      ? byKey.get(param.paramKey)
      : (byTag.has(param.tagName) ? byTag.get(param.tagName) : null);

    const live = lookupTag(liveTagMap, param.tagName);
    const liveValue = live && live.value !== undefined ? live.value : null;
    const liveQuality = String(live?.quality || 'DISCONNECTED').toUpperCase();

    let inSync = false;
    let delta = null;

    if (liveQuality !== 'GOOD') {
      badQualityCount++;
      outOfSyncCount++;
    } else {
      const check = verifyReadbackValue({
        targetValue,
        actualValue: liveValue,
        dataType: param.dataType,
        tolerance: param.tolerance,
      });
      inSync = check.verified;
      if (inSync) inSyncCount++;
      else outOfSyncCount++;

      if (param.dataType === 'number' || param.dataType === 'integer') {
        const t = tryCoerceNumber(targetValue);
        const a = tryCoerceNumber(liveValue);
        if (t.ok && a.ok) {
          delta = Number((a.value - t.value).toFixed(6));
        }
      }
    }

    items.push({
      paramKey: param.paramKey,
      label: param.label,
      tagName: param.tagName,
      unit: param.unit || '',
      dataType: param.dataType,
      targetValue,
      liveValue,
      liveQuality,
      minValue: param.minValue ?? null,
      maxValue: param.maxValue ?? null,
      tolerance: Number(param.tolerance || 0),
      inSync,
      delta,
    });
  }

  return {
    items,
    summary: {
      totalParams: params.length,
      inSyncCount,
      outOfSyncCount,
      badQualityCount,
    },
  };
}

function escapeCsvCell(value) {
  if (value === null || value === undefined) return '""';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? `"${String(value)}"` : '""';
  }
  if (typeof value === 'boolean') {
    return `"${value ? 'true' : 'false'}"`;
  }
  let str = String(value);
  const trimmed = str.trimStart();
  if (!PURE_SIGNED_NUMBER_RE.test(trimmed) && (/^[=+\-@\t\r\n]/.test(str) || /^[=+\-@]/.test(trimmed))) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

/**
 * Format recipe executions into a spreadsheet-safe (formula-injection protected) CSV string.
 *
 * @param {Array<Record<string, any>>} executions
 * @returns {string}
 */
export function formatExecutionsCsv(executions) {
  const headers = [
    'Execution ID',
    'Started At',
    'Finished At',
    'Duration (ms)',
    'Direction',
    'Template',
    'Recipe',
    'Version',
    'Batch Code',
    'Status',
    'Actor',
    'Role',
    'Total Steps',
    'Verified Steps',
    'Failed Steps',
    'Blocked Reason',
  ];

  const rows = [headers.map(escapeCsvCell).join(',')];
  const list = Array.isArray(executions) ? executions : [];

  for (let i = 0; i < list.length; i++) {
    const ex = list[i] || {};
    rows.push(
      [
        ex.id ?? '',
        ex.startedAt ?? '',
        ex.finishedAt ?? '',
        ex.durationMs ?? 0,
        ex.direction ?? 'DOWNLOAD',
        ex.templateName ?? '',
        ex.recipeName ?? '',
        ex.recipeVersion ?? '',
        ex.batchCode ?? '',
        ex.status ?? '',
        ex.actor ?? '',
        ex.role ?? '',
        ex.totalSteps ?? 0,
        ex.verifiedSteps ?? 0,
        ex.failedSteps ?? 0,
        ex.blockedReason ?? '',
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  }

  return `${rows.join('\r\n')}\r\n`;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Format recipe executions into a self-contained, XSS-safe printable HTML batch audit report.
 *
 * @param {Array<Record<string, any>>} executions
 * @param {{ projectId?: string, projectName?: string, generatedAt?: string, total?: number, truncated?: boolean }} [meta]
 * @returns {string}
 */
export function formatExecutionsHtml(executions, meta = {}) {
  const list = Array.isArray(executions) ? executions : [];
  const projectLabel = meta.projectName || meta.projectId || 'SCADA Project';
  const generatedAt = meta.generatedAt || new Date().toISOString();
  const isTruncated = meta.truncated === true;
  const totalMatching = Number.isFinite(Number(meta.total)) ? Number(meta.total) : list.length;

  let verifiedCount = 0;
  let partialCount = 0;
  let failedCount = 0;
  let blockedCount = 0;

  for (let i = 0; i < list.length; i++) {
    const st = String(list[i]?.status || '').toUpperCase();
    if (st === 'VERIFIED') verifiedCount++;
    else if (st === 'PARTIAL') partialCount++;
    else if (st === 'FAILED') failedCount++;
    else if (st === 'BLOCKED') blockedCount++;
  }

  const truncationBannerHtml = isTruncated
    ? `<div class="banner-warn" role="alert"><strong>Export Truncated:</strong> Showing ${escapeHtml(list.length)} of ${escapeHtml(totalMatching)} matching execution records. Narrow your filter criteria to export the complete dataset.</div>`
    : '';

  const rowsHtml = list.length === 0
    ? `<tr><td colspan="11" style="text-align:center;color:#64748b;padding:24px;">No recipe execution records match the selected filters.</td></tr>`
    : list
        .map((ex) => {
          const st = String(ex.status || '').toUpperCase();
          const badgeClass =
            st === 'VERIFIED' ? 'badge-ok' :
            st === 'PARTIAL' ? 'badge-warn' :
            st === 'BLOCKED' ? 'badge-blocked' : 'badge-fail';
          return `<tr>
  <td>${escapeHtml(ex.startedAt)}</td>
  <td>${escapeHtml(ex.direction || 'DOWNLOAD')}</td>
  <td>${escapeHtml(ex.templateName)}</td>
  <td>${escapeHtml(ex.recipeName)}</td>
  <td>v${escapeHtml(ex.recipeVersion)}</td>
  <td>${escapeHtml(ex.batchCode || '—')}</td>
  <td><span class="badge ${badgeClass}">${escapeHtml(st)}</span></td>
  <td>${escapeHtml(ex.actor)} (${escapeHtml(ex.role || '—')})</td>
  <td>${escapeHtml(ex.verifiedSteps ?? 0)} / ${escapeHtml(ex.totalSteps ?? 0)}</td>
  <td>${escapeHtml(ex.durationMs ?? 0)} ms</td>
  <td>${escapeHtml(ex.blockedReason || '—')}</td>
</tr>`;
        })
        .join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Recipe Execution Audit Report — ${escapeHtml(projectLabel)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #0f172a; margin: 24px; background: #ffffff; }
  h1 { font-size: 20px; margin: 0 0 4px 0; }
  .meta { font-size: 12px; color: #475569; margin-bottom: 18px; }
  .banner-warn { border: 1px solid #f59e0b; background: #fffbeb; color: #92400e; border-radius: 8px; padding: 10px 14px; margin-bottom: 16px; font-size: 13px; }
  .kpis { display: flex; gap: 12px; flex-wrap: wrap; margin-bottom: 18px; }
  .kpi { border: 1px solid #e2e8f0; border-radius: 8px; padding: 10px 14px; min-width: 110px; background: #f8fafc; }
  .kpi-label { font-size: 11px; text-transform: uppercase; color: #64748b; }
  .kpi-val { font-size: 18px; font-weight: 700; margin-top: 2px; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; }
  th, td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: left; vertical-align: top; }
  th { background: #f1f5f9; font-weight: 600; color: #1e293b; }
  tr:nth-child(even) td { background: #fafafa; }
  .badge { display: inline-block; padding: 2px 7px; border-radius: 999px; font-size: 11px; font-weight: 600; }
  .badge-ok { background: #dcfce7; color: #166534; }
  .badge-warn { background: #fef9c3; color: #854d0e; }
  .badge-fail { background: #fee2e2; color: #991b1b; }
  .badge-blocked { background: #ede9fe; color: #5b21b6; }
  @media print { body { margin: 12px; } }
</style>
</head>
<body>
  <h1>ISA-88 Recipe Execution Audit Report</h1>
  <div class="meta">Project: <strong>${escapeHtml(projectLabel)}</strong> &bull; Generated: ${escapeHtml(generatedAt)} &bull; Exported Records: ${escapeHtml(list.length)}${isTruncated ? ` of ${escapeHtml(totalMatching)}` : ''}</div>
  ${truncationBannerHtml}
  <div class="kpis">
    <div class="kpi"><div class="kpi-label">Total</div><div class="kpi-val">${escapeHtml(list.length)}</div></div>
    <div class="kpi"><div class="kpi-label">Verified</div><div class="kpi-val">${escapeHtml(verifiedCount)}</div></div>
    <div class="kpi"><div class="kpi-label">Partial</div><div class="kpi-val">${escapeHtml(partialCount)}</div></div>
    <div class="kpi"><div class="kpi-label">Failed</div><div class="kpi-val">${escapeHtml(failedCount)}</div></div>
    <div class="kpi"><div class="kpi-label">Blocked</div><div class="kpi-val">${escapeHtml(blockedCount)}</div></div>
  </div>
  <table>
    <thead>
      <tr>
        <th>Started At</th>
        <th>Direction</th>
        <th>Template</th>
        <th>Recipe</th>
        <th>Ver</th>
        <th>Batch Code</th>
        <th>Status</th>
        <th>Actor</th>
        <th>Verified / Total</th>
        <th>Duration</th>
        <th>Blocked Reason</th>
      </tr>
    </thead>
    <tbody>
      ${rowsHtml}
    </tbody>
  </table>
</body>
</html>`;
}

/**
 * Sanitize and validate an imported recipe JSON payload without prototype pollution.
 * Supports either an export envelope ({ templateId, templateName, recipe: { ... } })
 * or a direct recipe object ({ templateId, templateName, name, code, description, notes, values }).
 *
 * @param {unknown} rawJson
 * @returns {{ ok: boolean, errors: string[], normalized: Record<string, any> | null }}
 */
export function sanitizeRecipeImportPayload(rawJson) {
  const errors = [];

  if (!isSafePlainObject(rawJson)) {
    return { ok: false, errors: ['Imported recipe payload must be a JSON object.'], normalized: null };
  }

  try {
    assertNoPrototypePollution(rawJson);
  } catch (err) {
    return { ok: false, errors: [err.message], normalized: null };
  }

  const envelopeRecipe = isSafePlainObject(rawJson.recipe) ? rawJson.recipe : rawJson;

  const templateId = String(rawJson.templateId ?? envelopeRecipe.templateId ?? '').trim();
  const templateName = String(rawJson.templateName ?? envelopeRecipe.templateName ?? '').trim();
  if (!templateId && !templateName) {
    errors.push('Import payload must specify templateId or templateName.');
  }

  const name = typeof envelopeRecipe.name === 'string' ? envelopeRecipe.name.trim() : '';
  if (name.length < 1 || name.length > 120) {
    errors.push('Imported recipe name is required and must be 1 to 120 characters.');
  }

  const code = envelopeRecipe.code === undefined || envelopeRecipe.code === null
    ? ''
    : String(envelopeRecipe.code).trim();
  if (code.length > 64) {
    errors.push('Imported recipe code must be at most 64 characters.');
  }

  const description = envelopeRecipe.description === undefined || envelopeRecipe.description === null
    ? ''
    : String(envelopeRecipe.description).trim();
  if (description.length > 500) {
    errors.push('Imported recipe description must be at most 500 characters.');
  }

  const notes = envelopeRecipe.notes === undefined || envelopeRecipe.notes === null
    ? ''
    : String(envelopeRecipe.notes).trim();
  if (notes.length > 1000) {
    errors.push('Imported recipe notes must be at most 1000 characters.');
  }

  const rawValues = envelopeRecipe.values;
  let cleanValues = null;

  if (Array.isArray(rawValues)) {
    if (rawValues.length > 200) {
      errors.push('Imported recipe values cannot exceed 200 entries.');
    } else {
      cleanValues = [];
      const seenKeys = new Set();
      const seenTags = new Set();
      for (let i = 0; i < rawValues.length; i++) {
        const entry = rawValues[i];
        if (!isSafePlainObject(entry)) {
          errors.push(`Imported values[${i}] must be a plain object.`);
          continue;
        }
        const paramKey = String(entry.paramKey ?? entry.key ?? '').trim();
        const tagName = String(entry.tagName ?? entry.tag ?? '').trim();
        if (!paramKey && !tagName) {
          errors.push(`Imported values[${i}] must include paramKey or tagName.`);
          continue;
        }
        if (paramKey && FORBIDDEN_PROTO_KEYS.includes(paramKey)) {
          errors.push(`Forbidden key "${paramKey}" in imported values.`);
          continue;
        }
        if (paramKey) {
          if (seenKeys.has(paramKey)) {
            errors.push(`Duplicate parameter key "${paramKey}" in imported values.`);
            continue;
          }
          seenKeys.add(paramKey);
        }
        if (tagName) {
          if (seenTags.has(tagName)) {
            errors.push(`Duplicate tagName "${tagName}" in imported values.`);
            continue;
          }
          seenTags.add(tagName);
        }
        cleanValues.push({ paramKey, tagName, value: entry.value });
      }
    }
  } else if (isSafePlainObject(rawValues)) {
    const entries = Object.entries(rawValues);
    if (entries.length > 200) {
      errors.push('Imported recipe values cannot exceed 200 entries.');
    } else {
      cleanValues = Object.create(null);
      for (let i = 0; i < entries.length; i++) {
        const [k, v] = entries[i];
        if (FORBIDDEN_PROTO_KEYS.includes(k)) {
          errors.push(`Forbidden key "${k}" in imported values.`);
          continue;
        }
        cleanValues[k] = v;
      }
    }
  } else {
    errors.push('Imported recipe must include a values object or array.');
  }

  if (errors.length > 0) {
    return { ok: false, errors, normalized: null };
  }

  return {
    ok: true,
    errors: [],
    normalized: {
      templateId,
      templateName,
      name,
      code,
      description,
      notes,
      values: cleanValues,
    },
  };
}
