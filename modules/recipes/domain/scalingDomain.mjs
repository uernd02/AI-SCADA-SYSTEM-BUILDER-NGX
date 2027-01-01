// Pure domain logic for proportional batch/formula scaling of recipe setpoints.
// STRICTLY PURE: zero I/O, zero SQLite, zero HTTP, zero DOM, zero external imports.

const FORBIDDEN_PROTO_KEYS = Object.freeze(['__proto__', 'constructor', 'prototype']);
const MAX_SCALE_FACTOR = 10000;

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

function buildValueLookup(recipe) {
  const byKey = new Map();
  const byTag = new Map();
  const vals = recipe?.values;
  if (Array.isArray(vals)) {
    for (let i = 0; i < vals.length; i++) {
      const entry = vals[i];
      if (!entry || typeof entry !== 'object') continue;
      if (entry.paramKey) byKey.set(entry.paramKey, entry.value);
      if (entry.tagName) byTag.set(entry.tagName, entry.value);
    }
  }
  if (isSafePlainObject(recipe?.valuesMap)) {
    for (const [k, v] of Object.entries(recipe.valuesMap)) {
      if (!byKey.has(k)) byKey.set(k, v);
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
 * Validate a batch/formula scaling request.
 * Supports either { baseBatchSize, targetBatchSize } OR explicit { scaleFactor }.
 *
 * @param {unknown} raw
 * @returns {{
 *   ok: boolean,
 *   errors: string[],
 *   normalized: {
 *     baseBatchSize: number | null,
 *     targetBatchSize: number | null,
 *     scaleFactor: number,
 *     scalableParamKeys: string[],
 *   } | null
 * }}
 */
export function validateScalingRequest(raw) {
  const errors = [];
  if (!isSafePlainObject(raw)) {
    return { ok: false, errors: ['Scaling request must be a plain object.'], normalized: null };
  }
  const protoErr = hasForbiddenKeys(raw);
  if (protoErr) {
    return { ok: false, errors: [protoErr], normalized: null };
  }

  const rawBase = raw.baseBatchSize;
  const rawTarget = raw.targetBatchSize;
  const rawFactor = raw.scaleFactor;

  const hasBase = rawBase !== undefined && rawBase !== null && !(typeof rawBase === 'string' && rawBase.trim() === '');
  const hasTarget = rawTarget !== undefined && rawTarget !== null && !(typeof rawTarget === 'string' && rawTarget.trim() === '');
  const hasFactor = rawFactor !== undefined && rawFactor !== null && !(typeof rawFactor === 'string' && rawFactor.trim() === '');

  let baseBatchSize = null;
  let targetBatchSize = null;
  let scaleFactor = NaN;

  if (hasBase || hasTarget) {
    if (!hasBase || !hasTarget) {
      errors.push('Both baseBatchSize and targetBatchSize are required when scaling by batch size.');
    } else {
      const b = typeof rawBase === 'boolean' ? NaN : Number(rawBase);
      const t = typeof rawTarget === 'boolean' ? NaN : Number(rawTarget);
      if (!Number.isFinite(b) || b <= 0) {
        errors.push('baseBatchSize must be a finite number greater than 0.');
      } else {
        baseBatchSize = b;
      }
      if (!Number.isFinite(t) || t <= 0) {
        errors.push('targetBatchSize must be a finite number greater than 0.');
      } else {
        targetBatchSize = t;
      }
      if (baseBatchSize !== null && targetBatchSize !== null) {
        scaleFactor = targetBatchSize / baseBatchSize;
      }
    }
  } else if (hasFactor) {
    const f = typeof rawFactor === 'boolean' ? NaN : Number(rawFactor);
    if (!Number.isFinite(f) || f <= 0) {
      errors.push('scaleFactor must be a finite number greater than 0.');
    } else {
      scaleFactor = f;
    }
  } else {
    errors.push('Provide either baseBatchSize & targetBatchSize, or a positive scaleFactor.');
  }

  if (Number.isFinite(scaleFactor)) {
    if (scaleFactor <= 0) {
      errors.push('Computed scaleFactor must be greater than 0.');
    } else if (scaleFactor > MAX_SCALE_FACTOR) {
      errors.push(`Computed scaleFactor (${scaleFactor}) exceeds maximum allowed limit (${MAX_SCALE_FACTOR}).`);
    }
  }

  const scalableParamKeys = [];
  if (raw.scalableParamKeys !== undefined && raw.scalableParamKeys !== null) {
    if (!Array.isArray(raw.scalableParamKeys)) {
      errors.push('scalableParamKeys must be an array of parameter key strings.');
    } else {
      const seen = new Set();
      for (let i = 0; i < raw.scalableParamKeys.length; i++) {
        const entry = raw.scalableParamKeys[i];
        if (typeof entry !== 'string') {
          errors.push(`scalableParamKeys[${i}] must be a string.`);
          continue;
        }
        const cleaned = entry.trim();
        if (!cleaned) continue;
        if (FORBIDDEN_PROTO_KEYS.includes(cleaned)) {
          errors.push(`Forbidden parameter key "${cleaned}" in scalableParamKeys.`);
          continue;
        }
        if (!seen.has(cleaned)) {
          seen.add(cleaned);
          scalableParamKeys.push(cleaned);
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
      baseBatchSize,
      targetBatchSize,
      scaleFactor: Number(scaleFactor.toFixed(8)),
      scalableParamKeys,
    },
  };
}

/**
 * Compute proportionally scaled recipe parameter values and verify bounds.
 *
 * @param {{
 *   template: Record<string, any>,
 *   recipe: Record<string, any>,
 *   scaling: Record<string, any>,
 *   writableTagMap?: Map<string, any> | Record<string, any> | null,
 * }} params
 */
export function computeScaledRecipeValues({ template, recipe, scaling, writableTagMap = null } = {}) {
  const reqCheck = validateScalingRequest(scaling);
  if (!reqCheck.ok) {
    return {
      ok: false,
      scaleFactor: null,
      baseBatchSize: null,
      targetBatchSize: null,
      items: [],
      values: [],
      errors: reqCheck.errors,
    };
  }

  if (!template || !Array.isArray(template.parameters) || template.parameters.length === 0) {
    return {
      ok: false,
      scaleFactor: reqCheck.normalized.scaleFactor,
      baseBatchSize: reqCheck.normalized.baseBatchSize,
      targetBatchSize: reqCheck.normalized.targetBatchSize,
      items: [],
      values: [],
      errors: ['Valid recipe template with parameters is required.'],
    };
  }

  if (!recipe || typeof recipe !== 'object') {
    return {
      ok: false,
      scaleFactor: reqCheck.normalized.scaleFactor,
      baseBatchSize: reqCheck.normalized.baseBatchSize,
      targetBatchSize: reqCheck.normalized.targetBatchSize,
      items: [],
      values: [],
      errors: ['Valid source recipe is required.'],
    };
  }

  const { baseBatchSize, targetBatchSize, scaleFactor, scalableParamKeys } = reqCheck.normalized;
  const allowAllNumeric = scalableParamKeys.length === 0;
  const scalableSet = new Set(scalableParamKeys);
  const { byKey, byTag } = buildValueLookup(recipe);

  const items = [];
  const values = [];
  const errors = [];

  for (let i = 0; i < template.parameters.length; i++) {
    const param = template.parameters[i];
    const hasOriginal = byKey.has(param.paramKey) || byTag.has(param.tagName);
    const originalValue = byKey.has(param.paramKey)
      ? byKey.get(param.paramKey)
      : (byTag.has(param.tagName) ? byTag.get(param.tagName) : param.defaultValue);

    const tagMeta = lookupTag(writableTagMap, param.tagName);
    const minValue = parseOptionalLimit(param.minValue);
    const maxValue = parseOptionalLimit(param.maxValue);
    const writeMin = parseOptionalLimit(tagMeta?.writeMin);
    const writeMax = parseOptionalLimit(tagMeta?.writeMax);

    const isNumeric = param.dataType === 'number' || param.dataType === 'integer';
    const shouldScale = isNumeric && (allowAllNumeric || scalableSet.has(param.paramKey));

    let scaledValue = originalValue;
    let outOfBounds = false;
    let error = '';

    if (!hasOriginal && (originalValue === null || originalValue === undefined)) {
      outOfBounds = true;
      error = `Missing value for parameter "${param.paramKey}".`;
      errors.push(error);
    } else if (shouldScale) {
      const origNum = typeof originalValue === 'boolean' || originalValue === null || originalValue === ''
        ? NaN
        : Number(originalValue);
      if (!Number.isFinite(origNum)) {
        outOfBounds = true;
        error = `Parameter "${param.paramKey}" original value is not a finite number.`;
        errors.push(error);
      } else {
        const rawScaled = origNum * scaleFactor;
        if (!Number.isFinite(rawScaled)) {
          outOfBounds = true;
          error = `Parameter "${param.paramKey}" scaled value overflowed.`;
          errors.push(error);
        } else {
          scaledValue = param.dataType === 'integer'
            ? Math.round(rawScaled)
            : Number(rawScaled.toFixed(6));

          if (param.dataType === 'integer' && !Number.isSafeInteger(scaledValue)) {
            outOfBounds = true;
            error = `Parameter "${param.paramKey}" scaled integer value (${scaledValue}) is out of safe range.`;
            errors.push(error);
          } else {
            const boundMsgs = [];
            if (minValue !== null && scaledValue < minValue) {
              boundMsgs.push(`below template min (${minValue})`);
            }
            if (maxValue !== null && scaledValue > maxValue) {
              boundMsgs.push(`above template max (${maxValue})`);
            }
            if (writeMin !== null && scaledValue < writeMin) {
              boundMsgs.push(`below tag writeMin (${writeMin})`);
            }
            if (writeMax !== null && scaledValue > writeMax) {
              boundMsgs.push(`above tag writeMax (${writeMax})`);
            }
            if (boundMsgs.length > 0) {
              outOfBounds = true;
              error = `Parameter "${param.paramKey}" (${param.tagName}) scaled value ${scaledValue} is ${boundMsgs.join(', ')}.`;
              errors.push(error);
            }
          }
        }
      }
    }

    items.push({
      paramKey: param.paramKey,
      label: param.label,
      tagName: param.tagName,
      unit: param.unit || '',
      dataType: param.dataType,
      scaled: shouldScale,
      originalValue,
      scaledValue,
      minValue,
      maxValue,
      writeMin,
      writeMax,
      outOfBounds,
      error,
    });

    values.push({
      paramKey: param.paramKey,
      tagName: param.tagName,
      value: scaledValue,
    });
  }

  return {
    ok: errors.length === 0,
    scaleFactor,
    baseBatchSize,
    targetBatchSize,
    items,
    values,
    errors,
  };
}
