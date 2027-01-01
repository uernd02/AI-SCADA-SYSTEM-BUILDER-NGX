// Pure ISA-18.2 alarm rule validation, evaluation, hysteresis deadband, on-delay, and state machine.
// STRICTLY PURE: zero DB, zero HTTP, zero fs, zero cross-module imports.

export const VALID_OPERATORS = Object.freeze(['>', '>=', '<', '<=', '==', '!=']);
export const ORDERED_OPERATORS = Object.freeze(new Set(['>', '>=', '<', '<=']));
export const VALID_SEVERITIES = Object.freeze(['critical', 'high', 'medium', 'low']);
export const SEVERITY_PRIORITY_RANK = Object.freeze({
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
});
export const NUMERIC_DATA_TYPES = Object.freeze(
  new Set(['uint16', 'int16', 'uint32', 'int32', 'float32', 'float64', 'number'])
);

export const ALARM_STATES = Object.freeze({
  NORMAL: 'NORMAL',
  PENDING_DELAY: 'PENDING_DELAY',
  ACTIVE_UNACK: 'ACTIVE_UNACK',
  ACTIVE_ACK: 'ACTIVE_ACK',
  SHELVED: 'SHELVED',
  CLEARED: 'CLEARED',
});

export const ACTIVE_EVENT_STATES = Object.freeze([
  ALARM_STATES.ACTIVE_UNACK,
  ALARM_STATES.ACTIVE_ACK,
  ALARM_STATES.SHELVED,
]);

const OPERATOR_ALIASES = Object.freeze({
  '>': '>',
  gt: '>',
  '>=': '>=',
  gte: '>=',
  '<': '<',
  lt: '<',
  '<=': '<=',
  lte: '<=',
  '==': '==',
  '=': '==',
  eq: '==',
  '!=': '!=',
  '<>': '!=',
  neq: '!=',
});

/**
 * Normalize an operator string or alias to a canonical ISA-18.2 comparison operator.
 *
 * @param {unknown} raw
 * @returns {string | null}
 */
export function normalizeOperator(raw) {
  const key = String(raw ?? '').trim().toLowerCase();
  return OPERATOR_ALIASES[key] || null;
}

/**
 * Normalize severity/priority string into lowercase canonical ISA-18.2 level.
 *
 * @param {unknown} raw
 * @returns {'critical' | 'high' | 'medium' | 'low'}
 */
export function normalizeSeverity(raw) {
  const s = String(raw ?? 'high').trim().toLowerCase();
  if (s === 'critical' || s === 'crit') return 'critical';
  if (s === 'high') return 'high';
  if (s === 'medium' || s === 'med' || s === 'warn' || s === 'warning') return 'medium';
  if (s === 'low' || s === 'info' || s === 'diagnostic') return 'low';
  return 'high';
}

/**
 * Deterministic ISA-18.2 priority comparator for active alarm events.
 * Order: ACTIVE_UNACK -> ACTIVE_ACK -> SHELVED -> other,
 * then CRITICAL -> HIGH -> MEDIUM -> LOW, then newest raisedAtMs DESC, then id ASC.
 *
 * @param {Record<string, any>} a
 * @param {Record<string, any>} b
 * @returns {number}
 */
export function compareAlarmEventsByPriority(a, b) {
  const stateRank = (s) => {
    const up = String(s || '').toUpperCase();
    if (up === ALARM_STATES.ACTIVE_UNACK) return 0;
    if (up === ALARM_STATES.ACTIVE_ACK) return 1;
    if (up === ALARM_STATES.SHELVED) return 2;
    return 3;
  };
  const srDiff = stateRank(a?.state) - stateRank(b?.state);
  if (srDiff !== 0) return srDiff;

  const sevA = SEVERITY_PRIORITY_RANK[normalizeSeverity(a?.severity)] ?? 99;
  const sevB = SEVERITY_PRIORITY_RANK[normalizeSeverity(b?.severity)] ?? 99;
  if (sevA !== sevB) return sevA - sevB;

  const tsA = Number.isFinite(Number(a?.raisedAtMs)) ? Number(a.raisedAtMs) : 0;
  const tsB = Number.isFinite(Number(b?.raisedAtMs)) ? Number(b.raisedAtMs) : 0;
  if (tsB !== tsA) return tsB - tsA;

  return String(a?.id || '').localeCompare(String(b?.id || ''));
}

/**
 * Parse a boolean value safely.
 *
 * @param {unknown} raw
 * @returns {boolean | null}
 */
export function parseBooleanStrict(raw) {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number') {
    if (raw === 1) return true;
    if (raw === 0) return false;
    return null;
  }
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === 'true' || s === '1' || s === 'on') return true;
  if (s === 'false' || s === '0' || s === 'off') return false;
  return null;
}

/**
 * Parse a threshold value according to tag data type and operator.
 *
 * @param {unknown} rawThreshold
 * @param {string} dataType
 * @param {string} operator
 * @returns {{ ok: boolean, value?: number | boolean | string, error?: string }}
 */
export function parseThresholdValue(rawThreshold, dataType, operator) {
  if (rawThreshold === undefined || rawThreshold === null || rawThreshold === '') {
    return { ok: false, error: 'Threshold value is required.' };
  }

  const dt = String(dataType || '').trim().toLowerCase();
  const isOrdered = ORDERED_OPERATORS.has(operator);

  if (dt === 'boolean' || dt === 'bool') {
    if (isOrdered) {
      return { ok: false, error: `Ordered operator "${operator}" is not valid for boolean tag.` };
    }
    const b = parseBooleanStrict(rawThreshold);
    if (b === null) {
      return { ok: false, error: 'Boolean threshold must be true/false or 1/0.' };
    }
    return { ok: true, value: b };
  }

  if (dt === 'string' || dt === 'text') {
    if (isOrdered) {
      return { ok: false, error: `Ordered operator "${operator}" is not valid for string tag.` };
    }
    return { ok: true, value: String(rawThreshold) };
  }

  if (NUMERIC_DATA_TYPES.has(dt) || isOrdered) {
    if (typeof rawThreshold === 'boolean') {
      return { ok: false, error: 'Numeric threshold must be a finite number.' };
    }
    const n = Number(rawThreshold);
    if (!Number.isFinite(n)) {
      return { ok: false, error: `Threshold "${rawThreshold}" is not a valid finite number.` };
    }
    return { ok: true, value: n };
  }

  // Fallback for untyped tags with == / !=
  if (typeof rawThreshold === 'boolean') return { ok: true, value: rawThreshold };
  const asNum = Number(rawThreshold);
  if (typeof rawThreshold === 'number' && Number.isFinite(asNum)) {
    return { ok: true, value: asNum };
  }
  const str = String(rawThreshold).trim();
  if (str === 'true') return { ok: true, value: true };
  if (str === 'false') return { ok: true, value: false };
  if (str !== '' && Number.isFinite(asNum)) return { ok: true, value: asNum };
  return { ok: true, value: String(rawThreshold) };
}

/**
 * Validate and normalize an alarm rule input against the active project's real mappings.
 * Zero artificial rule limits.
 *
 * @param {Record<string, any>} rawInput
 * @param {any[]} projectMappings
 * @param {{ requireExistingTag?: boolean, defaultEnabled?: boolean }} [options]
 */
export function validateAlarmRuleInput(rawInput, projectMappings = [], options = {}) {
  const { requireExistingTag = true, defaultEnabled = false } = options;
  const errors = [];

  if (!rawInput || typeof rawInput !== 'object') {
    return { ok: false, errors: ['Alarm rule payload must be an object.'], rule: null };
  }

  const tagName = String(rawInput.tagName ?? rawInput.tag ?? '').trim();
  if (!tagName) {
    errors.push('Exact registered tag name (tagName) is required.');
  }

  const mappings = Array.isArray(projectMappings) ? projectMappings : [];
  const mappingByTag = new Map();
  for (const m of mappings) {
    const key = typeof m?.tag === 'string' ? m.tag : (typeof m?.tagName === 'string' ? m.tagName : '');
    if (key) mappingByTag.set(key, m);
  }

  const matchedMapping = tagName ? mappingByTag.get(tagName) || null : null;
  if (requireExistingTag && tagName && !matchedMapping) {
    errors.push(`Tag "${tagName}" does not match any registered tag in this project.`);
  }

  const operator = normalizeOperator(rawInput.operator);
  if (!operator) {
    errors.push(`Invalid operator "${rawInput.operator}". Must be one of: ${VALID_OPERATORS.join(', ')}.`);
  }

  const tagDataType = String(matchedMapping?.dataType || matchedMapping?.type || rawInput.dataType || '').toLowerCase();
  if (operator && ORDERED_OPERATORS.has(operator) && tagDataType && !NUMERIC_DATA_TYPES.has(tagDataType)) {
    errors.push(`Operator "${operator}" cannot be used on non-numeric tag "${tagName}" (type: ${tagDataType}).`);
  }

  let threshold = null;
  if (operator) {
    const parsedThreshold = parseThresholdValue(rawInput.threshold, tagDataType, operator);
    if (!parsedThreshold.ok) {
      errors.push(parsedThreshold.error);
    } else {
      threshold = parsedThreshold.value;
    }
  }

  const rawDeadband = rawInput.deadband === undefined || rawInput.deadband === null || rawInput.deadband === ''
    ? 0
    : Number(rawInput.deadband);
  if (!Number.isFinite(rawDeadband) || rawDeadband < 0) {
    errors.push('Deadband must be a non-negative finite number.');
  }

  let delaySeconds = 0;
  if (rawInput.delaySeconds !== undefined && rawInput.delaySeconds !== null && rawInput.delaySeconds !== '') {
    delaySeconds = Number(rawInput.delaySeconds);
  } else if (rawInput.delay_seconds !== undefined && rawInput.delay_seconds !== null && rawInput.delay_seconds !== '') {
    delaySeconds = Number(rawInput.delay_seconds);
  } else if (rawInput.delayMs !== undefined && rawInput.delayMs !== null && rawInput.delayMs !== '') {
    delaySeconds = Number(rawInput.delayMs) / 1000;
  }
  if (!Number.isFinite(delaySeconds) || delaySeconds < 0) {
    errors.push('On-delay (delaySeconds) must be a non-negative finite number.');
  }

  const severity = normalizeSeverity(rawInput.priority ?? rawInput.severity ?? 'high');
  const rawAck = rawInput.acknowledgeRequired ?? rawInput.acknowledge_required;
  const acknowledgeRequired = rawAck === undefined ? true : Boolean(rawAck);

  const enabled = rawInput.enabled === undefined ? Boolean(defaultEnabled) : Boolean(rawInput.enabled);

  const rawName = String(rawInput.alarmName ?? rawInput.name ?? rawInput.message ?? '').trim();
  const name = rawName || (tagName && operator ? `${tagName} ${operator} ${String(threshold ?? '')}`.trim() : 'Alarm');

  const deviceId = String(
    rawInput.deviceId ?? rawInput.device_id ?? matchedMapping?.deviceId ?? ''
  ).trim() || null;

  if (errors.length > 0) {
    return { ok: false, errors, rule: null };
  }

  return {
    ok: true,
    errors: [],
    rule: {
      id: typeof rawInput.id === 'string' && rawInput.id.trim() ? rawInput.id.trim() : null,
      name: name.slice(0, 200),
      tagName,
      deviceId,
      operator,
      threshold,
      thresholdJson: JSON.stringify(threshold),
      severity,
      priority: severity,
      deadband: Number(rawDeadband),
      delaySeconds: Number(delaySeconds),
      acknowledgeRequired,
      enabled,
    },
  };
}

/**
 * Format a compact human-readable threshold condition string.
 *
 * @param {{ operator: string, threshold: any }} rule
 * @returns {string}
 */
export function formatThresholdText(rule) {
  if (!rule) return '';
  const op = rule.operator || '';
  const th = typeof rule.threshold === 'boolean'
    ? (rule.threshold ? 'TRUE' : 'FALSE')
    : String(rule.threshold ?? '');
  return `${op} ${th}`.trim();
}

/**
 * Format a live trigger value as concise display text.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function formatTriggerValue(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '';
    return Number.isInteger(value) ? String(value) : Number(value.toFixed(4)).toString();
  }
  return String(value);
}

/**
 * Evaluate an ISA-18.2 alarm condition with deadband clear hysteresis.
 *
 * @param {{ operator: string, threshold: any, deadband?: number }} rule
 * @param {unknown} sampleValue
 * @param {boolean} isCurrentlyActive
 * @returns {boolean}
 */
export function evaluateCondition(rule, sampleValue, isCurrentlyActive = false) {
  if (sampleValue === null || sampleValue === undefined) return false;

  const op = normalizeOperator(rule?.operator);
  if (!op) return false;
  const threshold = rule.threshold;
  const deadband = Number.isFinite(Number(rule.deadband)) && Number(rule.deadband) > 0
    ? Number(rule.deadband)
    : 0;

  if (ORDERED_OPERATORS.has(op)) {
    if (typeof sampleValue === 'boolean' || typeof threshold === 'boolean') return false;
    const numVal = Number(sampleValue);
    const numTh = Number(threshold);
    if (!Number.isFinite(numVal) || !Number.isFinite(numTh)) return false;

    if (!isCurrentlyActive || deadband === 0) {
      if (op === '>') return numVal > numTh;
      if (op === '>=') return numVal >= numTh;
      if (op === '<') return numVal < numTh;
      if (op === '<=') return numVal <= numTh;
      return false;
    }

    // Active state clear hysteresis: alarm remains active until value crosses back past deadband
    if (op === '>') return numVal > (numTh - deadband);
    if (op === '>=') return numVal >= (numTh - deadband);
    if (op === '<') return numVal < (numTh + deadband);
    if (op === '<=') return numVal <= (numTh + deadband);
    return false;
  }

  // Equality / inequality operators (==, !=) supporting boolean, number, and string
  let isEqual = false;
  if (typeof threshold === 'boolean') {
    const bVal = parseBooleanStrict(sampleValue);
    isEqual = bVal !== null && bVal === threshold;
  } else if (typeof threshold === 'number') {
    const nVal = typeof sampleValue === 'boolean' ? NaN : Number(sampleValue);
    isEqual = Number.isFinite(nVal) && nVal === threshold;
  } else {
    isEqual = String(sampleValue) === String(threshold);
  }

  return op === '==' ? isEqual : !isEqual;
}

/**
 * Pure ISA-18.2 single-tick state machine step for one enabled rule.
 *
 * States:
 *   NORMAL -> PENDING_DELAY -> ACTIVE_UNACK -> ACTIVE_ACK / SHELVED -> CLEARED
 *
 * Guarantees:
 * - Never invents/raises alarms when tag quality is DISCONNECTED / BAD / STALE.
 * - Auto-unshelves SHELVED events as soon as shelvedUntilMs <= nowMs.
 * - Applies deadband hysteresis before clearing an active alarm.
 * - Enforces continuous on-delay (delaySeconds) before raising a new alarm.
 *
 * @param {{
 *   rule: Record<string, any>,
 *   runtimeState?: { pendingSinceMs: number | null },
 *   activeEvent?: Record<string, any> | null,
 *   sample?: { value: any, quality: string, deviceName?: string, unit?: string } | null,
 *   nowMs: number,
 * }} input
 */
export function stepAlarmStateMachine({
  rule,
  runtimeState = { pendingSinceMs: null },
  activeEvent = null,
  sample = null,
  nowMs,
}) {
  const ts = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const prevPending = typeof runtimeState?.pendingSinceMs === 'number' && Number.isFinite(runtimeState.pendingSinceMs)
    ? runtimeState.pendingSinceMs
    : null;

  // Check shelve expiration regardless of current tag sample
  let effectiveEvent = activeEvent || null;
  let autoUnshelved = false;
  let restoredState = null;

  if (
    effectiveEvent &&
    effectiveEvent.state === ALARM_STATES.SHELVED &&
    typeof effectiveEvent.shelvedUntilMs === 'number' &&
    effectiveEvent.shelvedUntilMs > 0 &&
    ts >= effectiveEvent.shelvedUntilMs
  ) {
    autoUnshelved = true;
    restoredState = effectiveEvent.ackAtMs ? ALARM_STATES.ACTIVE_ACK : ALARM_STATES.ACTIVE_UNACK;
    effectiveEvent = {
      ...effectiveEvent,
      state: restoredState,
      shelvedUntilMs: null,
      shelveComment: null,
    };
  }

  const quality = String(sample?.quality || 'DISCONNECTED').toUpperCase();
  if (!sample || quality !== 'GOOD') {
    // Honest industrial telemetry: never fabricate alarms on bad/stale/disconnected data,
    // and reset any pending on-delay window since condition is not continuously verified GOOD.
    return {
      action: autoUnshelved ? 'AUTO_UNSHELVE' : 'NONE',
      autoUnshelved,
      restoredState,
      nextRuntimeState: { pendingSinceMs: null },
      machineState: effectiveEvent ? effectiveEvent.state : ALARM_STATES.NORMAL,
    };
  }

  const isCurrentlyActive = Boolean(effectiveEvent);
  const conditionTrue = evaluateCondition(rule, sample.value, isCurrentlyActive);

  if (!isCurrentlyActive) {
    if (!conditionTrue) {
      return {
        action: 'NONE',
        autoUnshelved: false,
        restoredState: null,
        nextRuntimeState: { pendingSinceMs: null },
        machineState: ALARM_STATES.NORMAL,
      };
    }

    const delayMs = Math.max(0, Number(rule.delaySeconds || 0) * 1000);
    if (delayMs > 0) {
      const startedAt = prevPending ?? ts;
      if ((ts - startedAt) < delayMs) {
        return {
          action: 'PENDING',
          autoUnshelved: false,
          restoredState: null,
          nextRuntimeState: { pendingSinceMs: startedAt },
          machineState: ALARM_STATES.PENDING_DELAY,
        };
      }
    }

    const raisedState = rule.acknowledgeRequired === false
      ? ALARM_STATES.ACTIVE_ACK
      : ALARM_STATES.ACTIVE_UNACK;

    return {
      action: 'RAISE',
      autoUnshelved: false,
      restoredState: null,
      nextState: raisedState,
      triggerValue: formatTriggerValue(sample.value),
      thresholdText: formatThresholdText(rule),
      raisedAtMs: ts,
      nextRuntimeState: { pendingSinceMs: null },
      machineState: raisedState,
    };
  }

  // Currently active event exists
  if (!conditionTrue) {
    return {
      action: 'CLEAR',
      autoUnshelved,
      restoredState,
      clearedAtMs: ts,
      nextRuntimeState: { pendingSinceMs: null },
      machineState: ALARM_STATES.CLEARED,
    };
  }

  return {
    action: autoUnshelved ? 'AUTO_UNSHELVE' : 'HOLD',
    autoUnshelved,
    restoredState,
    nextRuntimeState: { pendingSinceMs: null },
    machineState: effectiveEvent.state,
  };
}

/**
 * Pure formula-safe CSV cell encoder.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function csvEscapeCell(value) {
  if (value === null || value === undefined) return '""';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? `"${String(value)}"` : '""';
  }
  let text = String(value);
  const trimmed = text.trimStart();
  const isPureSignedNumber = /^[+-]?\d+(?:\.\d+)?$/.test(trimmed);
  if (!isPureSignedNumber && (/^[=+\-@\t\r]/.test(text) || /^[=+\-@]/.test(trimmed))) {
    text = `'${text}`;
  }
  return `"${text.replace(/"/g, '""')}"`;
}

/**
 * Format alarm events into a formula-safe RFC-4180 CSV export.
 *
 * @param {any[]} events
 * @returns {{ csv: string, rowCount: number }}
 */
export function buildAlarmEventsCsv(events) {
  const rows = Array.isArray(events) ? events : [];
  const header = [
    'EventId',
    'Priority',
    'AlarmType',
    'AlarmClass',
    'State',
    'AlarmName',
    'TagName',
    'Device',
    'TriggerValue',
    'Condition',
    'RaisedAtUTC',
    'ClearedAtUTC',
    'AckAtUTC',
    'AckBy',
    'AckComment',
    'ShelvedUntilUTC',
    'ShelveComment',
  ].map(csvEscapeCell).join(',');

  const lines = [header];
  const iso = (ms) => (typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : '');

  for (const ev of rows) {
    lines.push([
      ev.id,
      String(ev.priority || ev.severity || '').toUpperCase(),
      ev.alarmType || 'analog',
      ev.alarmClassName || ev.alarmClass || 'Error',
      ev.state || '',
      ev.alarmName || ev.ruleName || '',
      ev.tagName || '',
      ev.deviceName || '',
      ev.triggerValue ?? '',
      ev.thresholdText || '',
      iso(ev.raisedAtMs),
      iso(ev.clearedAtMs),
      iso(ev.ackAtMs),
      ev.ackBy || '',
      ev.ackComment || '',
      iso(ev.shelvedUntilMs),
      ev.shelveComment || '',
    ].map(csvEscapeCell).join(','));
  }

  return {
    csv: `${lines.join('\r\n')}\r\n`,
    rowCount: rows.length,
  };
}
