// Pure browser + Node domain contracts for Live Popup Faceplate Configuration.
// STRICTLY PURE ESM (.js so both browser HTTP static servers and Node.js load it cleanly):
// zero I/O, zero database access, zero DOM, zero external dependencies, zero imports.

export const FACEPLATE_DATA_TYPES = Object.freeze([
  'BOOL',
  'INT16',
  'UINT16',
  'INT32',
  'UINT32',
  'FLOAT32',
  'STRING',
]);

export const FACEPLATE_DATA_TYPE_SET = Object.freeze(new Set(FACEPLATE_DATA_TYPES));

export const FACEPLATE_WRITE_MODES = Object.freeze(['direct', 'pulse', 'setpoint']);
export const FACEPLATE_WRITE_MODE_SET = Object.freeze(new Set(FACEPLATE_WRITE_MODES));

export const FACEPLATE_OPERATOR_ACCESS_MODES = Object.freeze(['hidden', 'readonly', 'write']);
export const FACEPLATE_OPERATOR_ACCESS_SET = Object.freeze(new Set(FACEPLATE_OPERATOR_ACCESS_MODES));

export const FACEPLATE_SLOT_STYLES = Object.freeze(['run', 'stop', 'reset', 'neutral']);
export const FACEPLATE_SLOT_STYLE_SET = Object.freeze(new Set(FACEPLATE_SLOT_STYLES));

export const FACEPLATE_KPI_KINDS = Object.freeze([
  'pv',
  'freq',
  'speed',
  'current',
  'position',
  'flow',
  'hours',
  'status',
  'aux',
]);

export const MAX_FACEPLATE_IMAGE_CHARS = 450_000;
export const MAX_FACEPLATE_AUDIT_ENTRIES = 40;
export const MAX_FACEPLATE_KPIS = 32;
export const MAX_FACEPLATE_SLOTS = 32;

const SAFE_IMAGE_DATA_URL_RE = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i;
const SAFE_RELATIVE_IMAGE_URL_RE = /^\/(?:api|assets|modules)\/[A-Za-z0-9._~/%-]+$/;

function isTagWritable(target) {
  if (typeof target === 'string') {
    const s = target.trim().toLowerCase();
    return s === 'write' || s === 'wo' || s === 'write-only' || s === 'write_only'
      || s === 'read-write' || s === 'read_write' || s === 'rw' || s === 'readwrite';
  }
  if (!target || typeof target !== 'object') return false;
  if (target.writeEnabled === true) return true;
  const s = typeof target.access === 'string' ? target.access.trim().toLowerCase() : '';
  return s === 'write' || s === 'wo' || s === 'write-only' || s === 'write_only'
    || s === 'read-write' || s === 'read_write' || s === 'rw' || s === 'readwrite';
}

export const FACEPLATE_PROFILES = Object.freeze({
  vfd: Object.freeze({
    id: 'vfd',
    label: 'VFD Drive (Standard)',
    shortLabel: 'VFD',
    defaultKpis: Object.freeze([
      Object.freeze({ id: 'kpi_1', label: 'Actual Freq', unit: 'Hz', dataType: 'INT16', scale: 0.01, decimals: 1, kind: 'freq' }),
      Object.freeze({ id: 'kpi_2', label: 'Motor Current', unit: 'A', dataType: 'INT16', scale: 0.1, decimals: 1, kind: 'current' }),
      Object.freeze({ id: 'kpi_3', label: 'Fault State', unit: '', dataType: 'UINT16', scale: 1, decimals: 0, kind: 'status' }),
    ]),
    slots: Object.freeze([
      Object.freeze({
        slotId: 'run',
        kind: 'command',
        style: 'run',
        defaultLabel: 'RUN',
        defaultDataType: 'UINT16',
        defaultWriteValue: '0x047F',
        defaultWriteMode: 'direct',
        defaultPulseMs: 500,
        defaultReleaseValue: '0x047E',
        defaultConfirm: false,
        operatorVisible: true,
        defaultOperatorAccess: 'write',
      }),
      Object.freeze({
        slotId: 'stop',
        kind: 'command',
        style: 'stop',
        defaultLabel: 'STOP',
        defaultDataType: 'UINT16',
        defaultWriteValue: '0x047E',
        defaultWriteMode: 'direct',
        defaultPulseMs: 500,
        defaultReleaseValue: '0x047E',
        defaultConfirm: true,
        operatorVisible: true,
        defaultOperatorAccess: 'write',
      }),
      Object.freeze({
        slotId: 'reset',
        kind: 'command',
        style: 'reset',
        defaultLabel: 'RESET',
        defaultDataType: 'UINT16',
        defaultWriteValue: '0x04FE',
        defaultWriteMode: 'pulse',
        defaultPulseMs: 500,
        defaultReleaseValue: '0x047E',
        defaultConfirm: false,
        operatorVisible: true,
        defaultOperatorAccess: 'write',
      }),
      Object.freeze({
        slotId: 'freq',
        kind: 'setpoint',
        style: 'setpoint',
        defaultLabel: 'FREQ (Hz)',
        defaultDataType: 'INT16',
        defaultWriteValue: '50',
        defaultWriteMode: 'setpoint',
        defaultUnit: 'Hz',
        defaultMin: 0,
        defaultMax: 50,
        defaultRawMin: 0,
        defaultRawMax: 16384,
        defaultUseScaling: false,
        defaultConfirm: false,
        operatorVisible: false,
        defaultOperatorAccess: 'readonly',
      }),
    ]),
  }),
  servo: Object.freeze({
    id: 'servo',
    label: 'Servo Drive (Speed)',
    shortLabel: 'SERVO',
    defaultKpis: Object.freeze([
      Object.freeze({ id: 'kpi_1', label: 'Actual Speed', unit: 'RPM', dataType: 'INT32', scale: 1, decimals: 0, kind: 'speed' }),
      Object.freeze({ id: 'kpi_2', label: 'Torque / Current', unit: 'A', dataType: 'FLOAT32', scale: 1, decimals: 1, kind: 'current' }),
      Object.freeze({ id: 'kpi_3', label: 'Fault State', unit: '', dataType: 'UINT16', scale: 1, decimals: 0, kind: 'status' }),
    ]),
    slots: Object.freeze([
      Object.freeze({
        slotId: 'run',
        kind: 'command',
        style: 'run',
        defaultLabel: 'RUN',
        defaultDataType: 'BOOL',
        defaultWriteValue: '1',
        defaultWriteMode: 'direct',
        defaultPulseMs: 500,
        defaultReleaseValue: '0',
        defaultConfirm: false,
        operatorVisible: true,
        defaultOperatorAccess: 'write',
      }),
      Object.freeze({
        slotId: 'stop',
        kind: 'command',
        style: 'stop',
        defaultLabel: 'STOP',
        defaultDataType: 'BOOL',
        defaultWriteValue: '0',
        defaultWriteMode: 'direct',
        defaultPulseMs: 500,
        defaultReleaseValue: '0',
        defaultConfirm: true,
        operatorVisible: true,
        defaultOperatorAccess: 'write',
      }),
      Object.freeze({
        slotId: 'reset',
        kind: 'command',
        style: 'reset',
        defaultLabel: 'RESET',
        defaultDataType: 'BOOL',
        defaultWriteValue: '1',
        defaultWriteMode: 'pulse',
        defaultPulseMs: 500,
        defaultReleaseValue: '0',
        defaultConfirm: false,
        operatorVisible: true,
        defaultOperatorAccess: 'write',
      }),
      Object.freeze({
        slotId: 'speed',
        kind: 'setpoint',
        style: 'setpoint',
        defaultLabel: 'SPEED (RPM)',
        defaultDataType: 'INT32',
        defaultWriteValue: '1500',
        defaultWriteMode: 'setpoint',
        defaultUnit: 'RPM',
        defaultMin: 0,
        defaultMax: 3000,
        defaultRawMin: 0,
        defaultRawMax: 3000,
        defaultUseScaling: false,
        defaultConfirm: false,
        operatorVisible: false,
        defaultOperatorAccess: 'readonly',
      }),
    ]),
  }),
  motor: Object.freeze({
    id: 'motor',
    label: 'DOL Motor / Pump',
    shortLabel: 'MOTOR',
    defaultKpis: Object.freeze([
      Object.freeze({ id: 'kpi_1', label: 'Motor Current', unit: 'A', dataType: 'FLOAT32', scale: 1, decimals: 1, kind: 'current' }),
      Object.freeze({ id: 'kpi_2', label: 'Run Hours', unit: 'h', dataType: 'UINT32', scale: 1, decimals: 0, kind: 'hours' }),
      Object.freeze({ id: 'kpi_3', label: 'Fault State', unit: '', dataType: 'BOOL', scale: 1, decimals: 0, kind: 'status' }),
    ]),
    slots: Object.freeze([
      Object.freeze({
        slotId: 'run',
        kind: 'command',
        style: 'run',
        defaultLabel: 'RUN',
        defaultDataType: 'BOOL',
        defaultWriteValue: '1',
        defaultWriteMode: 'direct',
        defaultPulseMs: 500,
        defaultReleaseValue: '0',
        defaultConfirm: false,
        operatorVisible: true,
        defaultOperatorAccess: 'write',
      }),
      Object.freeze({
        slotId: 'stop',
        kind: 'command',
        style: 'stop',
        defaultLabel: 'STOP',
        defaultDataType: 'BOOL',
        defaultWriteValue: '0',
        defaultWriteMode: 'direct',
        defaultPulseMs: 500,
        defaultReleaseValue: '0',
        defaultConfirm: true,
        operatorVisible: true,
        defaultOperatorAccess: 'write',
      }),
      Object.freeze({
        slotId: 'reset',
        kind: 'command',
        style: 'reset',
        defaultLabel: 'RESET',
        defaultDataType: 'BOOL',
        defaultWriteValue: '1',
        defaultWriteMode: 'pulse',
        defaultPulseMs: 500,
        defaultReleaseValue: '0',
        defaultConfirm: false,
        operatorVisible: true,
        defaultOperatorAccess: 'write',
      }),
    ]),
  }),
  valve: Object.freeze({
    id: 'valve',
    label: 'Motorized / Control Valve',
    shortLabel: 'VALVE',
    defaultKpis: Object.freeze([
      Object.freeze({ id: 'kpi_1', label: 'Position PV', unit: '%', dataType: 'FLOAT32', scale: 1, decimals: 1, kind: 'position' }),
      Object.freeze({ id: 'kpi_2', label: 'Flow Rate', unit: 'm3/h', dataType: 'FLOAT32', scale: 1, decimals: 1, kind: 'flow' }),
      Object.freeze({ id: 'kpi_3', label: 'Valve Fault', unit: '', dataType: 'BOOL', scale: 1, decimals: 0, kind: 'status' }),
    ]),
    slots: Object.freeze([
      Object.freeze({
        slotId: 'open',
        kind: 'command',
        style: 'run',
        defaultLabel: 'OPEN',
        defaultDataType: 'BOOL',
        defaultWriteValue: '1',
        defaultWriteMode: 'direct',
        defaultPulseMs: 500,
        defaultReleaseValue: '0',
        defaultConfirm: false,
        operatorVisible: true,
        defaultOperatorAccess: 'write',
      }),
      Object.freeze({
        slotId: 'close',
        kind: 'command',
        style: 'stop',
        defaultLabel: 'CLOSE',
        defaultDataType: 'BOOL',
        defaultWriteValue: '0',
        defaultWriteMode: 'direct',
        defaultPulseMs: 500,
        defaultReleaseValue: '0',
        defaultConfirm: true,
        operatorVisible: true,
        defaultOperatorAccess: 'write',
      }),
      Object.freeze({
        slotId: 'reset',
        kind: 'command',
        style: 'reset',
        defaultLabel: 'RESET',
        defaultDataType: 'BOOL',
        defaultWriteValue: '1',
        defaultWriteMode: 'pulse',
        defaultPulseMs: 500,
        defaultReleaseValue: '0',
        defaultConfirm: false,
        operatorVisible: true,
        defaultOperatorAccess: 'write',
      }),
      Object.freeze({
        slotId: 'position',
        kind: 'setpoint',
        style: 'setpoint',
        defaultLabel: 'POSITION (%)',
        defaultDataType: 'FLOAT32',
        defaultWriteValue: '50',
        defaultWriteMode: 'setpoint',
        defaultUnit: '%',
        defaultMin: 0,
        defaultMax: 100,
        defaultRawMin: 0,
        defaultRawMax: 100,
        defaultUseScaling: false,
        defaultConfirm: false,
        operatorVisible: false,
        defaultOperatorAccess: 'readonly',
      }),
    ]),
  }),
  pid: Object.freeze({
    id: 'pid',
    label: 'PID Process Loop',
    shortLabel: 'PID',
    defaultKpis: Object.freeze([
      Object.freeze({ id: 'kpi_1', label: 'Process Value', unit: '', dataType: 'FLOAT32', scale: 1, decimals: 1, kind: 'pv' }),
      Object.freeze({ id: 'kpi_2', label: 'Output CV', unit: '%', dataType: 'FLOAT32', scale: 1, decimals: 1, kind: 'cv' }),
      Object.freeze({ id: 'kpi_3', label: 'Alarm State', unit: '', dataType: 'BOOL', scale: 1, decimals: 0, kind: 'status' }),
    ]),
    slots: Object.freeze([
      Object.freeze({
        slotId: 'run',
        kind: 'command',
        style: 'run',
        defaultLabel: 'AUTO',
        defaultDataType: 'BOOL',
        defaultWriteValue: '1',
        defaultWriteMode: 'direct',
        defaultPulseMs: 500,
        defaultReleaseValue: '0',
        defaultConfirm: false,
        operatorVisible: true,
        defaultOperatorAccess: 'write',
      }),
      Object.freeze({
        slotId: 'stop',
        kind: 'command',
        style: 'stop',
        defaultLabel: 'STOP',
        defaultDataType: 'BOOL',
        defaultWriteValue: '0',
        defaultWriteMode: 'direct',
        defaultPulseMs: 500,
        defaultReleaseValue: '0',
        defaultConfirm: true,
        operatorVisible: true,
        defaultOperatorAccess: 'write',
      }),
      Object.freeze({
        slotId: 'reset',
        kind: 'command',
        style: 'reset',
        defaultLabel: 'RESET',
        defaultDataType: 'BOOL',
        defaultWriteValue: '1',
        defaultWriteMode: 'pulse',
        defaultPulseMs: 500,
        defaultReleaseValue: '0',
        defaultConfirm: false,
        operatorVisible: true,
        defaultOperatorAccess: 'write',
      }),
      Object.freeze({
        slotId: 'setpoint',
        kind: 'setpoint',
        style: 'setpoint',
        defaultLabel: 'SETPOINT',
        defaultDataType: 'FLOAT32',
        defaultWriteValue: '50',
        defaultWriteMode: 'setpoint',
        defaultUnit: '',
        defaultMin: 0,
        defaultMax: 100,
        defaultRawMin: 0,
        defaultRawMax: 100,
        defaultUseScaling: false,
        defaultConfirm: false,
        operatorVisible: false,
        defaultOperatorAccess: 'readonly',
      }),
    ]),
  }),
  monitor: Object.freeze({
    id: 'monitor',
    label: 'Monitor-Only (Sensor)',
    shortLabel: 'SENSOR',
    defaultKpis: Object.freeze([
      Object.freeze({ id: 'kpi_1', label: 'Primary Value', unit: '', dataType: 'FLOAT32', scale: 1, decimals: 2, kind: 'pv' }),
      Object.freeze({ id: 'kpi_2', label: 'Secondary Value', unit: '', dataType: 'FLOAT32', scale: 1, decimals: 2, kind: 'aux' }),
      Object.freeze({ id: 'kpi_3', label: 'Health State', unit: '', dataType: 'BOOL', scale: 1, decimals: 0, kind: 'status' }),
    ]),
    slots: Object.freeze([]),
  }),
});

export const FACEPLATE_PROFILE_IDS = Object.freeze(Object.keys(FACEPLATE_PROFILES));

function normalizeFaceplateDataType(raw, fallback = 'INT16') {
  const s = String(raw || '').trim().toUpperCase();
  if (FACEPLATE_DATA_TYPE_SET.has(s)) return s;
  if (s === 'BOOLEAN' || s === 'BIT' || s === 'COIL' || s === 'DIGITAL') return 'BOOL';
  if (s === 'INT' || s === 'INTEGER' || s === 'SHORT') return 'INT16';
  if (s === 'WORD' || s === 'USHORT' || s === 'UINT') return 'UINT16';
  if (s === 'DINT' || s === 'LONG') return 'INT32';
  if (s === 'DWORD' || s === 'UDINT' || s === 'ULONG') return 'UINT32';
  if (s === 'FLOAT' || s === 'REAL' || s === 'LREAL' || s === 'DOUBLE' || s === 'FLOAT64' || s === 'NUMBER') return 'FLOAT32';
  if (s === 'STR' || s === 'TEXT' || s === 'ASCII') return 'STRING';
  return FACEPLATE_DATA_TYPE_SET.has(fallback) ? fallback : 'INT16';
}

function sanitizeFaceplateImageUrl(raw) {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s || s.length > MAX_FACEPLATE_IMAGE_CHARS) return '';
  if (SAFE_IMAGE_DATA_URL_RE.test(s) || SAFE_RELATIVE_IMAGE_URL_RE.test(s)) {
    return s;
  }
  return '';
}

function asFpFiniteNum(val, fallback) {
  if (val === null || val === undefined || val === '' || typeof val === 'boolean') return fallback;
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Infer a smart default Faceplate Profile from node metadata, attached devices, and tags.
 */
export function inferDefaultFaceplateProfile(node = null, devices = [], tags = []) {
  const haystack = [
    node?.label,
    node?.name,
    node?.componentId,
    ...(Array.isArray(devices) ? devices.flatMap((d) => [d?.name, d?.brand, d?.model, d?.type]) : []),
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  if (/\b(servo|v90|s120|s210|sinamics[\s_-]*s)\b/.test(haystack)) {
    return 'servo';
  }
  if (/\b(vfd|v20|g120|acs\d+|inverter|drive|freq|pump|fan|blower|compressor)\b/.test(haystack)) {
    return 'vfd';
  }
  if (/\b(valve|damper|actuator|solenoid)\b/.test(haystack)) {
    return 'valve';
  }
  if (/\b(pid|boiler|heater|dryer|stenter|kiln|temp[\s_-]*ctrl)\b/.test(haystack)) {
    return 'pid';
  }
  if (/\b(sensor|transmitter|meter|gauge|analyzer|flowmeter|level|tank)\b/.test(haystack)) {
    const hasWritable = Array.isArray(tags) && tags.some((t) => isTagWritable(t));
    if (!hasWritable) return 'monitor';
  }
  return 'vfd';
}

function pickAutoTag(tags, keywords, { writableOnly = false, exclude = new Set() } = {}) {
  if (!Array.isArray(tags) || tags.length === 0) return '';
  const candidates = tags.filter((t) => {
    const name = String(t?.tag ?? t?.tagKey ?? t?.name ?? '').trim();
    if (!name || exclude.has(name)) return false;
    if (writableOnly && !isTagWritable(t)) return false;
    return true;
  });
  for (const kw of keywords) {
    const hit = candidates.find((t) => {
      const hay = `${t?.tag || t?.tagKey || ''} ${t?.address || ''} ${t?.description || ''} ${t?.unit || ''}`.toLowerCase();
      return hay.includes(kw);
    });
    if (hit) return String(hit.tag ?? hit.tagKey ?? hit.name).trim();
  }
  return '';
}

function sanitizeSlotId(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
}

function sanitizeKpiId(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
}

function deduplicateId(baseId, usedSet, maxLen = 32) {
  const cleanBase = String(baseId || '').slice(0, maxLen);
  if (!usedSet.has(cleanBase)) {
    usedSet.add(cleanBase);
    return cleanBase;
  }
  let suffix = 2;
  while (true) {
    const tag = `_${suffix}`;
    const candidate = `${cleanBase.slice(0, Math.max(1, maxLen - tag.length))}${tag}`;
    if (!usedSet.has(candidate)) {
      usedSet.add(candidate);
      return candidate;
    }
    suffix += 1;
  }
}

function nextPrefixedId(prefix, usedSet, maxLen = 32) {
  let n = 1;
  while (true) {
    const candidate = `${prefix}${n}`.slice(0, maxLen);
    if (!usedSet.has(candidate)) {
      usedSet.add(candidate);
      return candidate;
    }
    n += 1;
  }
}

/**
 * Pure factory for creating a new dynamic KPI row with a guaranteed unique `id`.
 *
 * @param {Array<Record<string, any>>} [existingKpis=[]]
 * @param {Record<string, any>} [overrides={}]
 */
export function createDynamicKpiRow(existingKpis = [], overrides = {}) {
  const safeOverrides = overrides && typeof overrides === 'object' && !Array.isArray(overrides) ? overrides : {};
  const usedIds = new Set();
  if (Array.isArray(existingKpis)) {
    for (const item of existingKpis) {
      const sanitized = sanitizeKpiId(item?.id);
      if (sanitized) usedIds.add(sanitized);
      const raw = typeof item?.id === 'string' ? item.id.trim() : '';
      if (raw) usedIds.add(raw);
    }
  }
  const requestedId = sanitizeKpiId(safeOverrides.id);
  const id = requestedId
    ? deduplicateId(requestedId, usedIds, 32)
    : nextPrefixedId('kpi_', usedIds, 32);

  return {
    id,
    label: 'New KPI',
    tagKey: '',
    dataType: 'FLOAT32',
    scale: 1,
    decimals: 1,
    unit: '',
    kind: 'pv',
    ...safeOverrides,
    id,
  };
}

/**
 * Pure factory for creating a new dynamic Command button slot with a guaranteed unique `slotId`.
 *
 * @param {Array<Record<string, any>>} [existingSlots=[]]
 * @param {Record<string, any>} [overrides={}]
 */
export function createDynamicCommandSlot(existingSlots = [], overrides = {}) {
  const safeOverrides = overrides && typeof overrides === 'object' && !Array.isArray(overrides) ? overrides : {};
  const usedSlotIds = new Set();
  if (Array.isArray(existingSlots)) {
    for (const item of existingSlots) {
      const sanitized = sanitizeSlotId(item?.slotId ?? item?.id);
      if (sanitized) usedSlotIds.add(sanitized);
    }
  }
  const requestedId = sanitizeSlotId(safeOverrides.slotId ?? safeOverrides.id);
  const slotId = requestedId
    ? deduplicateId(requestedId, usedSlotIds, 32)
    : nextPrefixedId('cmd_', usedSlotIds, 32);

  return {
    slotId,
    kind: 'command',
    style: 'neutral',
    label: 'CMD',
    tagKey: '',
    dataType: 'BOOL',
    writeValue: '1',
    writeMode: 'direct',
    pulseMs: 500,
    releaseValue: '0',
    confirmRequired: false,
    operatorVisible: true,
    operatorAccess: 'write',
    ...safeOverrides,
    slotId,
  };
}

/**
 * Pure factory for creating a new dynamic Setpoint slot with a guaranteed unique `slotId`.
 *
 * @param {Array<Record<string, any>>} [existingSlots=[]]
 * @param {Record<string, any>} [overrides={}]
 */
export function createDynamicSetpointSlot(existingSlots = [], overrides = {}) {
  const safeOverrides = overrides && typeof overrides === 'object' && !Array.isArray(overrides) ? overrides : {};
  const usedSlotIds = new Set();
  if (Array.isArray(existingSlots)) {
    for (const item of existingSlots) {
      const sanitized = sanitizeSlotId(item?.slotId ?? item?.id);
      if (sanitized) usedSlotIds.add(sanitized);
    }
  }
  const requestedId = sanitizeSlotId(safeOverrides.slotId ?? safeOverrides.id);
  const slotId = requestedId
    ? deduplicateId(requestedId, usedSlotIds, 32)
    : nextPrefixedId('sp_', usedSlotIds, 32);

  return {
    slotId,
    kind: 'setpoint',
    style: 'setpoint',
    label: 'SETPOINT',
    tagKey: '',
    dataType: 'FLOAT32',
    writeValue: '0',
    writeMode: 'setpoint',
    unit: '',
    min: 0,
    max: 100,
    rawMin: 0,
    rawMax: 100,
    useScaling: false,
    confirmRequired: false,
    operatorVisible: false,
    operatorAccess: 'readonly',
    ...safeOverrides,
    slotId,
  };
}

/**
 * Normalize & strictly sanitize a component's Live Popup Faceplate configuration.
 * Supports starter profile templates when `slots`/`kpis` are omitted and preserves
 * dynamic user-authored KPIs, command buttons, and setpoints (0..32) when provided.
 *
 * @param {unknown} rawConfig
 * @param {{ node?: Record<string, any> | null, devices?: Array<any>, tags?: Array<any> }} [context]
 */
export function normalizeFaceplateConfig(rawConfig, { node = null, devices = [], tags = [] } = {}) {
  const src = rawConfig && typeof rawConfig === 'object' && !Array.isArray(rawConfig) ? rawConfig : {};
  const inferredProfile = inferDefaultFaceplateProfile(node, devices, tags);
  const rawProfile = typeof src.profile === 'string' ? src.profile.trim().toLowerCase() : '';
  const profileId = Object.prototype.hasOwnProperty.call(FACEPLATE_PROFILES, rawProfile)
    ? rawProfile
    : inferredProfile;
  const profileDef = FACEPLATE_PROFILES[profileId];

  const profileSlotById = new Map();
  for (const def of profileDef.slots) {
    profileSlotById.set(def.slotId, def);
  }

  const hasExplicitSlots = Array.isArray(src.slots);
  let slots;

  if (!hasExplicitSlots) {
    // Unconfigured node or profile-template reset: build starter slots from profile with auto-tag matching
    const autoCmdTag = pickAutoTag(tags, ['stw', 'ctrl', 'control', 'cmd', 'command', 'run', 'start'], { writableOnly: true })
      || pickAutoTag(tags, ['40100', '99', 'holding'], { writableOnly: true });
    const autoSpTag = pickAutoTag(tags, ['hsw', 'freq', 'speed', 'rpm', 'setpoint', 'sp', 'pos'], {
      writableOnly: true,
      exclude: autoCmdTag ? new Set([autoCmdTag]) : new Set(),
    }) || autoCmdTag;

    slots = profileDef.slots.map((def) => {
      const operatorAccess = def.defaultOperatorAccess || (def.operatorVisible ? 'write' : 'readonly');
      const normalized = {
        slotId: def.slotId,
        kind: def.kind,
        style: def.style,
        label: def.defaultLabel,
        tagKey: def.kind === 'setpoint' ? autoSpTag : autoCmdTag,
        dataType: normalizeFaceplateDataType(def.defaultDataType, def.kind === 'setpoint' ? 'FLOAT32' : 'BOOL'),
        writeValue: def.defaultWriteValue,
        writeMode: def.kind === 'setpoint' ? 'setpoint' : def.defaultWriteMode,
        pulseMs: Math.max(100, Math.min(10000, Math.round(asFpFiniteNum(def.defaultPulseMs, 500)))),
        releaseValue: def.defaultReleaseValue ?? '0',
        confirmRequired: Boolean(def.defaultConfirm),
        operatorVisible: def.kind === 'setpoint' ? operatorAccess === 'write' : Boolean(def.operatorVisible),
        operatorAccess,
      };

      if (def.kind === 'setpoint') {
        const min = asFpFiniteNum(def.defaultMin, 0);
        const max = asFpFiniteNum(def.defaultMax, 100);
        const rawMin = asFpFiniteNum(def.defaultRawMin, min);
        const rawMax = asFpFiniteNum(def.defaultRawMax, max);
        normalized.unit = def.defaultUnit || '';
        normalized.min = min <= max ? min : max;
        normalized.max = max >= min ? max : min;
        normalized.rawMin = rawMin;
        normalized.rawMax = rawMax;
        normalized.useScaling = Boolean(def.defaultUseScaling);
      }

      return normalized;
    });
  } else {
    // Explicit slots array (including [] when user deleted all buttons/setpoints): preserve exact order & count up to MAX_FACEPLATE_SLOTS
    const usedSlotIds = new Set();
    const rawSlots = src.slots
      .filter((s) => s && typeof s === 'object')
      .slice(0, MAX_FACEPLATE_SLOTS);

    slots = rawSlots.map((raw) => {
      const baseSlotId = sanitizeSlotId(raw.slotId ?? raw.id);
      const def = baseSlotId ? (profileSlotById.get(baseSlotId) || null) : null;

      const rawKind = String(raw.kind || '').trim().toLowerCase();
      const rawMode = String(raw.writeMode || '').trim().toLowerCase();
      const kind = (rawKind === 'setpoint' || rawMode === 'setpoint' || def?.kind === 'setpoint')
        ? 'setpoint'
        : 'command';

      const slotId = baseSlotId
        ? deduplicateId(baseSlotId, usedSlotIds, 32)
        : nextPrefixedId(kind === 'setpoint' ? 'sp_' : 'cmd_', usedSlotIds, 32);

      const rawStyle = typeof raw.style === 'string' ? raw.style.trim().toLowerCase() : '';
      const style = kind === 'setpoint'
        ? 'setpoint'
        : (FACEPLATE_SLOT_STYLE_SET.has(rawStyle)
          ? rawStyle
          : (def?.style && FACEPLATE_SLOT_STYLE_SET.has(def.style) ? def.style : 'neutral'));

      const label = typeof raw.label === 'string' && raw.label.trim()
        ? raw.label.trim().slice(0, 32)
        : (def?.defaultLabel || slotId.toUpperCase().slice(0, 32));
      const tagKey = typeof raw.tagKey === 'string'
        ? raw.tagKey.trim().slice(0, 180)
        : '';
      const dataType = normalizeFaceplateDataType(
        raw.dataType,
        def?.defaultDataType || (kind === 'setpoint' ? 'FLOAT32' : 'BOOL')
      );
      const writeMode = kind === 'setpoint'
        ? 'setpoint'
        : (FACEPLATE_WRITE_MODE_SET.has(rawMode) && rawMode !== 'setpoint'
          ? rawMode
          : (def?.defaultWriteMode || 'direct'));
      const writeValue = raw.writeValue !== undefined && raw.writeValue !== null
        ? String(raw.writeValue).trim().slice(0, 64)
        : (def?.defaultWriteValue ?? (kind === 'setpoint' ? '0' : '1'));
      const pulseMs = Math.max(100, Math.min(10000, Math.round(asFpFiniteNum(raw.pulseMs, def?.defaultPulseMs ?? 500))));
      const releaseValue = raw.releaseValue !== undefined && raw.releaseValue !== null
        ? String(raw.releaseValue).trim().slice(0, 64)
        : (def?.defaultReleaseValue ?? '0');
      const confirmRequired = raw.confirmRequired !== undefined
        ? Boolean(raw.confirmRequired)
        : Boolean(def?.defaultConfirm);
      const rawOpAccess = typeof raw.operatorAccess === 'string' ? raw.operatorAccess.trim().toLowerCase() : '';
      const operatorAccess = FACEPLATE_OPERATOR_ACCESS_SET.has(rawOpAccess)
        ? rawOpAccess
        : (def?.defaultOperatorAccess || (kind === 'setpoint' ? 'readonly' : 'write'));

      const normalized = {
        slotId,
        kind,
        style,
        label,
        tagKey,
        dataType,
        writeValue,
        writeMode,
        pulseMs,
        releaseValue,
        confirmRequired,
        operatorVisible: kind === 'setpoint' ? operatorAccess === 'write' : true,
        operatorAccess,
      };

      if (kind === 'setpoint') {
        const min = asFpFiniteNum(raw.min, def?.defaultMin ?? 0);
        const max = asFpFiniteNum(raw.max, def?.defaultMax ?? 100);
        const rawMin = asFpFiniteNum(raw.rawMin, def?.defaultRawMin ?? min);
        const rawMax = asFpFiniteNum(raw.rawMax, def?.defaultRawMax ?? max);
        normalized.unit = typeof raw.unit === 'string' ? raw.unit.trim().slice(0, 16) : (def?.defaultUnit || '');
        normalized.min = min <= max ? min : max;
        normalized.max = max >= min ? max : min;
        normalized.rawMin = rawMin;
        normalized.rawMax = rawMax;
        normalized.useScaling = raw.useScaling !== undefined
          ? Boolean(raw.useScaling)
          : Boolean(def?.defaultUseScaling);
      }

      return normalized;
    });
  }

  // Normalize KPIs (up to MAX_FACEPLATE_KPIS)
  const hasExplicitKpis = Array.isArray(src.kpis);
  let kpis;

  if (!hasExplicitKpis) {
    const usedKpiTags = new Set();
    const kwMap = {
      freq: ['act_freq', 'freq', 'hz', 'output_freq'],
      speed: ['act_speed', 'speed', 'rpm'],
      current: ['curr', 'amp', 'current', 'torque'],
      status: ['zsw', 'status', 'fault', 'alarm', 'state', 'run'],
      position: ['pos', 'feedback', 'open'],
      flow: ['flow', 'm3', 'lpm'],
      pv: ['pv', 'temp', 'press', 'level', 'val'],
      cv: ['cv', 'out'],
    };
    kpis = profileDef.defaultKpis.map((defKpi) => {
      const tagKey = pickAutoTag(tags, kwMap[defKpi.kind] || [], { exclude: usedKpiTags });
      if (tagKey) usedKpiTags.add(tagKey);
      return {
        id: defKpi.id,
        label: defKpi.label,
        tagKey,
        dataType: normalizeFaceplateDataType(defKpi.dataType, 'FLOAT32'),
        scale: asFpFiniteNum(defKpi.scale, 1) || 1,
        decimals: Math.max(0, Math.min(4, Math.round(asFpFiniteNum(defKpi.decimals, 1)))),
        unit: defKpi.unit || '',
        kind: defKpi.kind || 'pv',
      };
    });
  } else {
    const profileKpiById = new Map();
    for (const def of profileDef.defaultKpis) {
      profileKpiById.set(def.id, def);
    }
    const usedKpiIds = new Set();
    const rawKpis = src.kpis
      .filter((k) => k && typeof k === 'object')
      .slice(0, MAX_FACEPLATE_KPIS);

    kpis = rawKpis.map((item, idx) => {
      const baseKpiId = sanitizeKpiId(item.id);
      const defKpi = baseKpiId ? (profileKpiById.get(baseKpiId) || null) : null;
      const id = baseKpiId
        ? deduplicateId(baseKpiId, usedKpiIds, 32)
        : nextPrefixedId('kpi_', usedKpiIds, 32);
      const rawScale = asFpFiniteNum(item.scale, defKpi?.scale ?? 1);
      const scale = rawScale !== 0 ? rawScale : 1;

      return {
        id,
        label: typeof item.label === 'string' && item.label.trim()
          ? item.label.trim().slice(0, 32)
          : (defKpi?.label || `KPI ${idx + 1}`),
        tagKey: typeof item.tagKey === 'string' ? item.tagKey.trim().slice(0, 180) : '',
        dataType: normalizeFaceplateDataType(item.dataType, defKpi?.dataType || 'FLOAT32'),
        scale,
        decimals: Math.max(0, Math.min(4, Math.round(asFpFiniteNum(item.decimals, defKpi?.decimals ?? 1)))),
        unit: typeof item.unit === 'string' ? item.unit.trim().slice(0, 16) : (defKpi?.unit || ''),
        kind: typeof item.kind === 'string' && item.kind.trim()
          ? item.kind.trim().slice(0, 20)
          : (defKpi?.kind || 'pv'),
      };
    });
  }

  const auditTrail = Array.isArray(src.auditTrail)
    ? src.auditTrail
        .filter((e) => e && typeof e === 'object')
        .slice(-MAX_FACEPLATE_AUDIT_ENTRIES)
        .map((e) => ({
          ts: typeof e.ts === 'string' ? e.ts.slice(0, 40) : '',
          actor: typeof e.actor === 'string' ? e.actor.slice(0, 64) : 'system',
          role: typeof e.role === 'string' ? e.role.slice(0, 32) : '',
          action: typeof e.action === 'string' ? e.action.slice(0, 48) : 'UPDATE',
          summary: typeof e.summary === 'string' ? e.summary.slice(0, 240) : '',
        }))
    : [];

  return {
    version: 1,
    profile: profileId,
    showImage: Boolean(src.showImage),
    imageDataUrl: sanitizeFaceplateImageUrl(src.imageDataUrl),
    imageCaption: typeof src.imageCaption === 'string' ? src.imageCaption.trim().slice(0, 80) : '',
    disableWhenOffline: src.disableWhenOffline !== undefined ? Boolean(src.disableWhenOffline) : true,
    showOperatorKpis: src.showOperatorKpis !== undefined ? Boolean(src.showOperatorKpis) : true,
    kpis,
    slots,
    auditTrail,
    updatedAt: typeof src.updatedAt === 'string' ? src.updatedAt : '',
    updatedBy: typeof src.updatedBy === 'string' ? src.updatedBy.slice(0, 64) : '',
  };
}

/**
 * Parse and coerce a faceplate slot write value according to its configured Data Type,
 * Min/Max bounds (for setpoints), and optional engineering-to-raw scaling.
 * Supports decimal and hexadecimal (0x....) literals.
 *
 * @param {Record<string, any>} slot
 * @param {unknown} [overrideRawInput]
 * @returns {{ ok: true, value: boolean | number | string, engineeringValue?: number, displayText: string } | { ok: false, error: string }}
 */
export function coerceFaceplateSlotWriteValue(slot, overrideRawInput) {
  if (!slot || typeof slot !== 'object') {
    return { ok: false, error: 'Control slot configuration is missing.' };
  }
  const rawInput = overrideRawInput !== undefined ? overrideRawInput : slot.writeValue;
  if (rawInput === null || rawInput === undefined || String(rawInput).trim() === '') {
    return { ok: false, error: `Enter a value for "${slot.label || slot.slotId}".` };
  }

  const dt = normalizeFaceplateDataType(slot.dataType, 'INT16');
  const trimmed = typeof rawInput === 'string' ? rawInput.trim() : rawInput;

  if (dt === 'BOOL') {
    if (typeof trimmed === 'boolean') {
      return { ok: true, value: trimmed, displayText: trimmed ? 'TRUE (1)' : 'FALSE (0)' };
    }
    const s = String(trimmed).trim().toLowerCase();
    if (s === 'true' || s === '1' || s === 'on' || s === '0x1' || s === '0x01') {
      return { ok: true, value: true, displayText: 'TRUE (1)' };
    }
    if (s === 'false' || s === '0' || s === 'off' || s === '0x0' || s === '0x00') {
      return { ok: true, value: false, displayText: 'FALSE (0)' };
    }
    return { ok: false, error: 'BOOL data type requires true/false, 1/0, or on/off.' };
  }

  if (dt === 'STRING') {
    const str = String(rawInput);
    return { ok: true, value: str, displayText: str };
  }

  // Numeric types: INT16, UINT16, INT32, UINT32, FLOAT32 (support 0xHEX literals cleanly)
  let num;
  if (typeof trimmed === 'number') {
    num = trimmed;
  } else {
    const s = String(trimmed).trim();
    if (/^0x[0-9a-f]+$/i.test(s)) {
      num = Number.parseInt(s, 16);
    } else {
      num = Number(s);
    }
  }

  if (!Number.isFinite(num)) {
    return { ok: false, error: `Invalid numeric value "${rawInput}" for ${dt}.` };
  }

  let engineeringValue = num;
  let finalNum = num;

  if (slot.kind === 'setpoint') {
    const min = asFpFiniteNum(slot.min, null);
    const max = asFpFiniteNum(slot.max, null);
    if (min !== null && num < min) {
      return { ok: false, error: `Value ${num} is below minimum (${min}${slot.unit ? ` ${slot.unit}` : ''}).` };
    }
    if (max !== null && num > max) {
      return { ok: false, error: `Value ${num} exceeds maximum (${max}${slot.unit ? ` ${slot.unit}` : ''}).` };
    }
    if (slot.useScaling && min !== null && max !== null && max > min) {
      const rawMin = asFpFiniteNum(slot.rawMin, min);
      const rawMax = asFpFiniteNum(slot.rawMax, max);
      const ratio = (num - min) / (max - min);
      finalNum = rawMin + ratio * (rawMax - rawMin);
    }
  }

  if (dt === 'INT16' || dt === 'UINT16' || dt === 'INT32' || dt === 'UINT32') {
    finalNum = Math.round(finalNum);
    const bounds = {
      INT16: [-32768, 32767],
      UINT16: [0, 65535],
      INT32: [-2147483648, 2147483647],
      UINT32: [0, 4294967295],
    }[dt];
    if (finalNum < bounds[0] || finalNum > bounds[1]) {
      return { ok: false, error: `Value ${finalNum} out of range for ${dt} (${bounds[0]}..${bounds[1]}).` };
    }
  }

  const unitSuffix = slot.kind === 'setpoint' && slot.unit ? ` ${slot.unit}` : '';
  const displayText = slot.kind === 'setpoint' && slot.useScaling && finalNum !== engineeringValue
    ? `${engineeringValue}${unitSuffix} (raw ${finalNum})`
    : `${engineeringValue}${unitSuffix}`;

  return {
    ok: true,
    value: finalNum,
    engineeringValue,
    displayText,
  };
}
