// Pure domain logic for safe LIFO rollback planning after a PARTIAL or FAILED download.
// STRICTLY PURE: zero I/O, zero SQLite, zero HTTP, zero DOM, zero external imports.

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

function isWritable(tagMeta) {
  if (!tagMeta || typeof tagMeta !== 'object') return false;
  if (tagMeta.enabled === false) return false;
  const access = String(tagMeta.access || '').toLowerCase();
  return tagMeta.writeEnabled === true || access === 'write' || access === 'read-write';
}

/**
 * Build a reverse-order (LIFO) rollback plan from a PARTIAL or FAILED download execution.
 *
 * @param {Record<string, any>} template
 * @param {Record<string, any>} execution
 * @param {Map<string, any> | Record<string, any>} liveTagMap
 */
export function buildRollbackPlan(template, execution, liveTagMap) {
  const blockers = [];

  if (!template || !Array.isArray(template.parameters)) {
    return {
      ok: false,
      eligible: false,
      blockers: [{ code: 'INVALID_TEMPLATE', message: 'Valid recipe template is required for rollback.' }],
      steps: [],
    };
  }

  if (!execution || typeof execution !== 'object') {
    return {
      ok: false,
      eligible: false,
      blockers: [{ code: 'INVALID_EXECUTION', message: 'Valid execution record is required for rollback.' }],
      steps: [],
    };
  }

  const direction = String(execution.direction || '').toUpperCase();
  const status = String(execution.status || '').toUpperCase();

  if (direction !== 'DOWNLOAD') {
    return {
      ok: false,
      eligible: false,
      blockers: [
        {
          code: 'NOT_DOWNLOAD_EXECUTION',
          message: `Only DOWNLOAD executions can be rolled back (received "${direction || 'UNKNOWN'}").`,
        },
      ],
      steps: [],
    };
  }

  if (status !== 'PARTIAL' && status !== 'FAILED') {
    return {
      ok: false,
      eligible: false,
      blockers: [
        {
          code: 'STATUS_NOT_ROLLBACK_ELIGIBLE',
          message: `Only PARTIAL or FAILED download executions are eligible for rollback (current status: "${status}").`,
        },
      ],
      steps: [],
    };
  }

  const rawSteps = Array.isArray(execution.steps) ? execution.steps : [];
  const writtenSteps = rawSteps
    .filter(
      (s) =>
        s &&
        s.writtenValue !== null &&
        s.writtenValue !== undefined &&
        s.previousValue !== null &&
        s.previousValue !== undefined
    )
    .sort((a, b) => Number(b.stepOrder ?? 0) - Number(a.stepOrder ?? 0));

  if (writtenSteps.length === 0) {
    return {
      ok: false,
      eligible: false,
      blockers: [
        {
          code: 'NO_RESTORABLE_STEPS',
          message: 'No written steps have recorded previous values available to roll back.',
        },
      ],
      steps: [],
    };
  }

  const paramByKey = new Map(template.parameters.map((p) => [p.paramKey, p]));
  const paramByTag = new Map(template.parameters.map((p) => [p.tagName, p]));
  const planSteps = [];

  for (let i = 0; i < writtenSteps.length; i++) {
    const step = writtenSteps[i];
    const param = paramByKey.get(step.paramKey) || paramByTag.get(step.tagName) || null;
    const tagName = step.tagName || param?.tagName || '';
    const live = lookupTag(liveTagMap, tagName);

    if (!param) {
      blockers.push({
        code: 'PARAM_NOT_IN_TEMPLATE',
        tagName,
        message: `Parameter "${step.paramKey}" (${tagName}) is no longer defined in template "${template.name}".`,
      });
      continue;
    }

    if (!live || !isWritable(live)) {
      blockers.push({
        code: 'TAG_NOT_WRITABLE',
        tagName,
        message: `Tag "${tagName}" is not available or not writable.`,
      });
      continue;
    }

    const devState = String(live.deviceState || 'disconnected').toLowerCase();
    if (devState !== 'connected') {
      blockers.push({
        code: 'DEVICE_DISCONNECTED',
        tagName,
        message: `Device for tag "${tagName}" is "${devState}" (must be connected to roll back).`,
      });
      continue;
    }

    const restoreValue = step.previousValue;
    if (param.dataType === 'number' || param.dataType === 'integer') {
      const num = typeof restoreValue === 'boolean' || restoreValue === '' ? NaN : Number(restoreValue);
      if (!Number.isFinite(num)) {
        blockers.push({
          code: 'RESTORE_VALUE_OUT_OF_BOUNDS',
          tagName,
          message: `Previous value "${String(restoreValue)}" for "${tagName}" is not a finite number.`,
        });
        continue;
      }
      const minV = parseOptionalLimit(param.minValue);
      const maxV = parseOptionalLimit(param.maxValue);
      const wMin = parseOptionalLimit(live.writeMin);
      const wMax = parseOptionalLimit(live.writeMax);
      if (minV !== null && num < minV) {
        blockers.push({
          code: 'RESTORE_VALUE_OUT_OF_BOUNDS',
          tagName,
          message: `Restore value ${num} for "${tagName}" is below template minimum (${minV}).`,
        });
      }
      if (maxV !== null && num > maxV) {
        blockers.push({
          code: 'RESTORE_VALUE_OUT_OF_BOUNDS',
          tagName,
          message: `Restore value ${num} for "${tagName}" exceeds template maximum (${maxV}).`,
        });
      }
      if (wMin !== null && num < wMin) {
        blockers.push({
          code: 'RESTORE_VALUE_OUT_OF_BOUNDS',
          tagName,
          message: `Restore value ${num} for "${tagName}" is below tag writeMin (${wMin}).`,
        });
      }
      if (wMax !== null && num > wMax) {
        blockers.push({
          code: 'RESTORE_VALUE_OUT_OF_BOUNDS',
          tagName,
          message: `Restore value ${num} for "${tagName}" exceeds tag writeMax (${wMax}).`,
        });
      }
    }

    planSteps.push({
      stepOrder: i,
      originalStepOrder: Number(step.stepOrder ?? 0),
      paramKey: param.paramKey,
      tagName,
      mappingId: live.mappingId || param.mappingId || tagName,
      dataType: param.dataType,
      tolerance: Number(param.tolerance ?? 0),
      restoreValue,
      failedWrittenValue: step.writtenValue,
      currentLiveValue: live.value !== undefined ? live.value : null,
      access: String(live.access || 'read-write'),
    });
  }

  return {
    ok: blockers.length === 0,
    eligible: true,
    blockers,
    steps: planSteps,
  };
}
