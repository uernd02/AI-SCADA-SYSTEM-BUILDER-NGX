// Pure Alarm Taxonomy domain: Alarm Types, Alarm Classes (+ custom classes), and Priority normalization.
// STRICTLY PURE: zero node:* imports, zero DB, zero HTTP, zero cross-module imports.

export const ALARM_TYPES = Object.freeze(['discrete', 'analog', 'system', 'diagnostic']);

export const ALARM_TYPE_META = Object.freeze({
  discrete: Object.freeze({
    id: 'discrete',
    label: 'Discrete',
    shortLabel: 'Discrete',
    color: 'info',
    description: 'Digital, bit, coil, or discrete state alarm (e.g. == true, != 0).',
  }),
  analog: Object.freeze({
    id: 'analog',
    label: 'Analog',
    shortLabel: 'Analog',
    color: 'cyan',
    description: 'Numeric limit/threshold alarm (>, >=, <, <=) on analog process tags.',
  }),
  system: Object.freeze({
    id: 'system',
    label: 'System',
    shortLabel: 'System',
    color: 'purple',
    description: 'System, runtime, communication, or supervisory infrastructure alarm.',
  }),
  diagnostic: Object.freeze({
    id: 'diagnostic',
    label: 'Diagnostic',
    shortLabel: 'Diagnostic',
    color: 'warn',
    description: 'PLC, sensor, hardware health, or maintenance diagnostic alarm.',
  }),
});

export const ALARM_CLASS_COLORS = Object.freeze(['crit', 'warn', 'info', 'ok', 'cyan', 'purple', 'muted']);

export const BUILTIN_ALARM_CLASSES = Object.freeze([
  Object.freeze({
    id: 'error',
    name: 'Error',
    color: 'crit',
    acknowledgeRequired: true,
    builtin: true,
    description: 'Fault or critical process/equipment error requiring operator acknowledgment.',
  }),
  Object.freeze({
    id: 'warning',
    name: 'Warning',
    color: 'warn',
    acknowledgeRequired: true,
    builtin: true,
    description: 'Abnormal operating condition or pre-trip warning requiring acknowledgment.',
  }),
  Object.freeze({
    id: 'ack',
    name: 'Ack',
    color: 'info',
    acknowledgeRequired: true,
    builtin: true,
    description: 'Standard alarm class requiring explicit operator acknowledgment.',
  }),
  Object.freeze({
    id: 'unack',
    name: 'Unack',
    color: 'muted',
    acknowledgeRequired: false,
    builtin: true,
    description: 'Event/notification alarm class without mandatory acknowledgment.',
  }),
]);

export const BUILTIN_ALARM_CLASS_IDS = Object.freeze(new Set(BUILTIN_ALARM_CLASSES.map((c) => c.id)));

export const VALID_PRIORITIES = Object.freeze(['critical', 'high', 'medium', 'low']);

const ALARM_TYPE_ALIASES = Object.freeze({
  discrete: 'discrete',
  digital: 'discrete',
  bit: 'discrete',
  bool: 'discrete',
  boolean: 'discrete',
  analog: 'analog',
  numeric: 'analog',
  limit: 'analog',
  system: 'system',
  sys: 'system',
  diagnostic: 'diagnostic',
  diagnostics: 'diagnostic',
  diag: 'diagnostic',
});

/**
 * Normalize priority (with legacy severity aliases) into canonical lowercase level.
 *
 * @param {unknown} raw
 * @param {'critical' | 'high' | 'medium' | 'low'} [fallback]
 * @returns {'critical' | 'high' | 'medium' | 'low'}
 */
export function normalizePriority(raw, fallback = 'high') {
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s) return fallback;
  if (s === 'critical' || s === 'crit' || s === 'p1' || s === '1') return 'critical';
  if (s === 'high' || s === 'p2' || s === '2') return 'high';
  if (s === 'medium' || s === 'med' || s === 'warn' || s === 'warning' || s === 'p3' || s === '3') return 'medium';
  if (s === 'low' || s === 'info' || s === 'diagnostic' || s === 'p4' || s === '4') return 'low';
  return fallback;
}

/**
 * Infer a sensible default Alarm Type from a tag's data type and operator.
 *
 * @param {unknown} dataType
 * @param {unknown} operator
 * @returns {'discrete' | 'analog'}
 */
export function inferDefaultAlarmType(dataType, operator) {
  const dt = String(dataType ?? '').trim().toLowerCase();
  if (dt === 'boolean' || dt === 'bool' || dt === 'bit' || dt === 'coil') {
    return 'discrete';
  }
  const op = String(operator ?? '').trim();
  if ((op === '==' || op === '!=') && (dt === 'string' || dt === 'text')) {
    return 'discrete';
  }
  return 'analog';
}

/**
 * Normalize an Alarm Type string (supports aliases). Returns null if strict=true and unrecognized.
 *
 * @param {unknown} raw
 * @param {{ fallback?: 'discrete' | 'analog' | 'system' | 'diagnostic' | null, strict?: boolean }} [options]
 * @returns {'discrete' | 'analog' | 'system' | 'diagnostic' | null}
 */
export function normalizeAlarmType(raw, { fallback = 'analog', strict = false } = {}) {
  const key = String(raw ?? '').trim().toLowerCase();
  if (!key || key === 'all') {
    return strict ? null : fallback;
  }
  const mapped = ALARM_TYPE_ALIASES[key] || null;
  if (mapped) return mapped;
  return strict ? null : fallback;
}

/**
 * Normalize a class color token.
 *
 * @param {unknown} raw
 * @param {string} [fallback]
 * @returns {string}
 */
export function normalizeAlarmClassColor(raw, fallback = 'info') {
  const key = String(raw ?? '').trim().toLowerCase();
  if (ALARM_CLASS_COLORS.includes(key)) return key;
  if (key === 'red' || key === 'error' || key === 'danger' || key === 'critical') return 'crit';
  if (key === 'amber' || key === 'orange' || key === 'yellow' || key === 'warning') return 'warn';
  if (key === 'blue' || key === 'primary') return 'info';
  if (key === 'green' || key === 'success') return 'ok';
  if (key === 'gray' || key === 'grey' || key === 'neutral') return 'muted';
  return fallback;
}

/**
 * Build a deterministic, safe slug ID for a custom Alarm Class name.
 *
 * @param {string} name
 * @returns {string}
 */
export function slugifyAlarmClassName(name) {
  const slug = String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
  return slug ? `custom_${slug}` : '';
}

/**
 * Merge built-in alarm classes with project custom alarm classes (built-ins always first).
 *
 * @param {Array<Record<string, any>>} customClasses
 * @returns {Array<{ id: string, name: string, color: string, acknowledgeRequired: boolean, builtin: boolean, description: string }>}
 */
export function mergeAlarmClasses(customClasses = []) {
  const out = BUILTIN_ALARM_CLASSES.map((c) => ({ ...c }));
  const seenIds = new Set(out.map((c) => c.id));
  const list = Array.isArray(customClasses) ? customClasses : [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const id = String(raw.id || '').trim().toLowerCase();
    const name = String(raw.name || '').trim();
    if (!id || !name || seenIds.has(id)) continue;
    seenIds.add(id);
    out.push({
      id,
      name,
      color: normalizeAlarmClassColor(raw.color, 'info'),
      acknowledgeRequired: raw.acknowledgeRequired === undefined ? true : Boolean(raw.acknowledgeRequired),
      builtin: false,
      description: String(raw.description || '').trim(),
    });
  }
  return out;
}

/**
 * Resolve an Alarm Class metadata object by ID or name (case-insensitive).
 *
 * @param {unknown} rawClass
 * @param {Array<Record<string, any>>} [availableClasses]
 * @param {{ fallbackId?: string | null, allowUnknown?: boolean }} [options]
 */
export function resolveAlarmClassMeta(
  rawClass,
  availableClasses = BUILTIN_ALARM_CLASSES,
  { fallbackId = 'error', allowUnknown = false } = {}
) {
  const list = Array.isArray(availableClasses) && availableClasses.length > 0
    ? availableClasses
    : BUILTIN_ALARM_CLASSES;
  const key = String(rawClass ?? '').trim().toLowerCase();

  if (key && key !== 'all') {
    const exactId = list.find((c) => String(c.id || '').toLowerCase() === key);
    if (exactId) return { ...exactId };
    const exactName = list.find((c) => String(c.name || '').trim().toLowerCase() === key);
    if (exactName) return { ...exactName };
    if (allowUnknown) {
      return {
        id: key,
        name: String(rawClass).trim(),
        color: 'info',
        acknowledgeRequired: true,
        builtin: false,
        description: '',
      };
    }
  }

  if (fallbackId === null) return null;
  const fb = list.find((c) => c.id === fallbackId) || BUILTIN_ALARM_CLASSES[0];
  return { ...fb };
}

/**
 * Validate a new custom Alarm Class payload.
 *
 * @param {Record<string, any>} rawInput
 * @param {Array<Record<string, any>>} [existingClasses]
 * @returns {{ ok: boolean, errors: string[], alarmClass: Record<string, any> | null }}
 */
export function validateCustomAlarmClassInput(rawInput, existingClasses = []) {
  const errors = [];
  if (!rawInput || typeof rawInput !== 'object') {
    return { ok: false, errors: ['Alarm class payload must be an object.'], alarmClass: null };
  }

  const name = String(rawInput.name ?? '')
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!name) {
    errors.push('Alarm class name is required.');
  } else if (name.length > 40) {
    errors.push('Alarm class name must be 40 characters or fewer.');
  }

  const allExisting = mergeAlarmClasses(existingClasses);
  const nameLower = name.toLowerCase();
  if (name && allExisting.some((c) => String(c.name || '').trim().toLowerCase() === nameLower)) {
    errors.push(`An alarm class named "${name}" already exists.`);
  }

  const id = slugifyAlarmClassName(name);
  if (name && !id) {
    errors.push('Alarm class name must include at least one letter or digit.');
  } else if (id && allExisting.some((c) => String(c.id || '').toLowerCase() === id)) {
    errors.push(`An alarm class with identifier "${id}" already exists.`);
  }

  const color = normalizeAlarmClassColor(rawInput.color, 'info');
  const rawAck = rawInput.acknowledgeRequired ?? rawInput.ackRequired ?? rawInput.acknowledge_required;
  const acknowledgeRequired = rawAck === undefined ? true : Boolean(rawAck);

  const description = String(rawInput.description ?? '')
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);

  if (errors.length > 0) {
    return { ok: false, errors, alarmClass: null };
  }

  return {
    ok: true,
    errors: [],
    alarmClass: {
      id,
      name,
      color,
      acknowledgeRequired,
      builtin: false,
      description,
    },
  };
}

/**
 * Validate and resolve Alarm Type + Alarm Class for a rule create/update payload.
 *
 * @param {Record<string, any>} rawInput
 * @param {{ dataType?: string, operator?: string, availableClasses?: any[], existingMeta?: { alarmType?: string, alarmClass?: string } | null }} [options]
 * @returns {{ ok: boolean, errors: string[], meta: { alarmType: string, alarmClass: string, alarmClassName: string, alarmClassColor: string, defaultAckRequired: boolean } | null }}
 */
export function resolveRuleTaxonomyInput(
  rawInput,
  { dataType = '', operator = '', availableClasses = BUILTIN_ALARM_CLASSES, existingMeta = null } = {}
) {
  const errors = [];
  const rawType = rawInput?.alarmType ?? rawInput?.alarm_type ?? rawInput?.type;
  let alarmType;

  if (rawType !== undefined && rawType !== null && String(rawType).trim() !== '') {
    alarmType = normalizeAlarmType(rawType, { strict: true });
    if (!alarmType) {
      errors.push(`Invalid alarmType "${rawType}". Must be one of: ${ALARM_TYPES.join(', ')}.`);
    }
  } else if (existingMeta?.alarmType) {
    alarmType = normalizeAlarmType(existingMeta.alarmType, { fallback: 'analog' });
  } else {
    alarmType = inferDefaultAlarmType(dataType, operator);
  }

  const rawClass = rawInput?.alarmClass ?? rawInput?.alarm_class ?? rawInput?.classId;
  let classMeta;
  if (rawClass !== undefined && rawClass !== null && String(rawClass).trim() !== '') {
    classMeta = resolveAlarmClassMeta(rawClass, availableClasses, { fallbackId: null });
    if (!classMeta) {
      errors.push(`Unknown alarmClass "${rawClass}". Select a built-in or created custom alarm class.`);
    }
  } else if (existingMeta?.alarmClass) {
    classMeta = resolveAlarmClassMeta(existingMeta.alarmClass, availableClasses, { fallbackId: 'error' });
  } else {
    const prio = normalizePriority(rawInput?.priority ?? rawInput?.severity, 'high');
    const defaultClassId = (prio === 'medium' || prio === 'low') ? 'warning' : 'error';
    classMeta = resolveAlarmClassMeta(defaultClassId, availableClasses, { fallbackId: 'error' });
  }

  if (errors.length > 0) {
    return { ok: false, errors, meta: null };
  }

  return {
    ok: true,
    errors: [],
    meta: {
      alarmType,
      alarmClass: classMeta.id,
      alarmClassName: classMeta.name,
      alarmClassColor: classMeta.color,
      defaultAckRequired: classMeta.acknowledgeRequired !== false,
    },
  };
}
