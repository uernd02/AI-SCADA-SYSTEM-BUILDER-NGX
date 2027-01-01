// Pure domain contracts, constants, and normalization primitives for Build Design (2D/3D Studio).
// STRICTLY PURE: zero I/O, zero database access, zero external dependencies.

export const MODULE_ID = 'design-studio';
export const MODULE_NAME = 'Build Design (2D/3D Studio)';
export const MODULE_VERSION = '1.0.0';
export const DEFAULT_PORT = 4722;

/**
 * Supported ISA-101 HMI display profiles.
 */
export const ISA_PROFILES = Object.freeze([
  'isa101_high_perf',
  'industrial_color',
]);

export const ISA_PROFILE_SET = Object.freeze(new Set(ISA_PROFILES));

export const ISA_PROFILE_PRESETS = Object.freeze({
  isa101_high_perf: Object.freeze({
    id: 'isa101_high_perf',
    label: 'ISA-101 High Performance',
    canvasBackground: '#d9dde2',
    equipmentNeutral: '#8f98a3',
    equipmentRunning: '#f5f7fa',
    equipmentStopped: '#6c7580',
    alarmCritical: '#d92d20',
    alarmHigh: '#f79009',
    alarmMedium: '#eab308',
    alarmLow: '#0284c7',
    pipeDefault: '#5c6670',
  }),
  industrial_color: Object.freeze({
    id: 'industrial_color',
    label: 'Industrial Color',
    canvasBackground: '#0f172a',
    equipmentNeutral: '#475569',
    equipmentRunning: '#22c55e',
    equipmentStopped: '#64748b',
    alarmCritical: '#ef4444',
    alarmHigh: '#f97316',
    alarmMedium: '#facc15',
    alarmLow: '#38bdf8',
    pipeDefault: '#38bdf8',
  }),
});

/**
 * Supported Design Studio persisted view modes.
 */
export const VIEW_MODES = Object.freeze([
  '2d',
  '3d',
  'split',
]);

export const VIEW_MODE_SET = Object.freeze(new Set(VIEW_MODES));

/**
 * Supported Main View composition modes (Dynamic Zone Cards vs. Full Components).
 */
export const MAIN_VIEW_MODES = Object.freeze([
  'cards',
  'components',
]);

export const MAIN_VIEW_MODE_SET = Object.freeze(new Set(MAIN_VIEW_MODES));

export function normalizeMainViewMode(raw, fallback = 'cards') {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return MAIN_VIEW_MODE_SET.has(s) ? s : fallback;
}

/**
 * Domain scale safety caps for scene graphs, zones, rules, and revision history.
 */
export const MAX_NODES = 1000;
export const MAX_EDGES = 2000;
export const MAX_BINDINGS = 5000;
export const MAX_RULES_PER_NODE = 24;
export const MAX_REVISIONS_PER_SCENE = 50;
export const MAX_DEVICES_PER_NODE = 32;
export const MAX_ZONES_PER_SCENE = 64;
export const MAX_CARD_KPIS = 12;

/**
 * Supported declarative tag-to-visual/control behavior types.
 */
export const BEHAVIOR_TYPES = Object.freeze([
  'color_state',
  'alarm_blink',
  'liquid_fill',
  'rotate_rpm',
  'rotate_angle',
  'translate',
  'scale',
  'flow_animate',
  'value_badge',
  'visibility_toggle',
  'write_command',
  'logic_rule',
]);

export const BEHAVIOR_TYPE_SET = Object.freeze(new Set(BEHAVIOR_TYPES));

/**
 * Supported process/utility connection edge mediums.
 */
export const EDGE_MEDIUMS = Object.freeze([
  'fluid',
  'power',
  'air',
  'steam',
  'gas',
  'signal',
]);

export const EDGE_MEDIUM_SET = Object.freeze(new Set(EDGE_MEDIUMS));

/**
 * IEC 62443 RBAC roles.
 */
export const RBAC_ROLES = Object.freeze([
  'viewer',
  'operator',
  'engineer',
  'admin',
]);

export const RBAC_ROLE_SET = Object.freeze(new Set(RBAC_ROLES));

export const DEFAULT_WRITE_ROLES = Object.freeze([
  'operator',
  'engineer',
  'admin',
]);

export const DEFAULT_GRID_CONFIG = Object.freeze({
  enabled: true,
  snapToGrid: true,
  size2d: 20,
  size3d: 0.5,
  unit: 'm',
  showAxes: true,
});

export const DEFAULT_POS_2D = Object.freeze({
  x: 0,
  y: 0,
  width: 120,
  height: 80,
  rotation: 0,
});

export const DEFAULT_TRANSFORM_3D = Object.freeze({
  position: Object.freeze([0, 0, 0]),
  rotation: Object.freeze([0, 0, 0]),
  scale: Object.freeze([1, 1, 1]),
});

export const DEFAULT_LAYER = Object.freeze({
  layerKey: 'floor-0',
  name: 'Ground Floor',
  elevationM: 0,
  visible: true,
  sortOrder: 0,
});

export const BOOLEAN_TYPE_NAMES = Object.freeze(
  new Set(['bool', 'boolean', 'bit', 'coil', 'discrete', 'digital'])
);

export const NUMERIC_TYPE_NAMES = Object.freeze(
  new Set([
    'number',
    'numeric',
    'int',
    'integer',
    'int8',
    'uint8',
    'int16',
    'uint16',
    'int32',
    'uint32',
    'int64',
    'uint64',
    'float',
    'float32',
    'float64',
    'double',
    'real',
    'lreal',
    'analog',
    'word',
    'dword',
  ])
);

export const STRING_TYPE_NAMES = Object.freeze(
  new Set(['string', 'str', 'text', 'ascii', 'utf8', 'char'])
);

/**
 * Normalize an RBAC role string to lowercase canonical form.
 *
 * @param {unknown} rawRole
 * @param {string} [fallback='']
 * @returns {string}
 */
export function normalizeRole(rawRole, fallback = '') {
  if (typeof rawRole !== 'string') return fallback;
  const cleaned = rawRole.trim().toLowerCase();
  return cleaned || fallback;
}

/**
 * Check whether the normalized role is a read-only viewer.
 *
 * @param {unknown} rawRole
 * @returns {boolean}
 */
export function isViewerRole(rawRole) {
  return normalizeRole(rawRole) === 'viewer';
}

/**
 * Map a protocol/engineering data type into a broad semantic family:
 * 'boolean' | 'number' | 'string' | 'unknown'.
 *
 * @param {unknown} rawType
 * @returns {'boolean' | 'number' | 'string' | 'unknown'}
 */
export function normalizeDataTypeFamily(rawType) {
  if (typeof rawType !== 'string') return 'unknown';
  const key = rawType.trim().toLowerCase();
  if (!key) return 'unknown';
  if (BOOLEAN_TYPE_NAMES.has(key)) return 'boolean';
  if (NUMERIC_TYPE_NAMES.has(key)) return 'number';
  if (STRING_TYPE_NAMES.has(key)) return 'string';
  return 'unknown';
}

/**
 * Normalize tag access mode into 'read' | 'write' | 'read-write'.
 *
 * @param {unknown} rawAccess
 * @param {boolean} [writeEnabled=false]
 * @returns {'read' | 'write' | 'read-write'}
 */
export function normalizeAccessMode(rawAccess, writeEnabled = false) {
  const s = typeof rawAccess === 'string' ? rawAccess.trim().toLowerCase() : '';
  if (s === 'write' || s === 'wo' || s === 'write-only' || s === 'write_only') {
    return 'write';
  }
  if (s === 'read-write' || s === 'read_write' || s === 'rw' || s === 'readwrite') {
    return 'read-write';
  }
  if (writeEnabled === true) {
    return 'read-write';
  }
  return 'read';
}

/**
 * Check whether an access mode / mapping allows writing.
 *
 * @param {{ access?: unknown, writeEnabled?: unknown } | string | null | undefined} target
 * @returns {boolean}
 */
export function isWritableAccess(target) {
  if (typeof target === 'string') {
    const norm = normalizeAccessMode(target, false);
    return norm === 'write' || norm === 'read-write';
  }
  if (!target || typeof target !== 'object') return false;
  if (target.writeEnabled === true) return true;
  const norm = normalizeAccessMode(target.access, false);
  return norm === 'write' || norm === 'read-write';
}

/**
 * Check whether an access mode / mapping allows reading.
 *
 * @param {{ access?: unknown, writeEnabled?: unknown } | string | null | undefined} target
 * @returns {boolean}
 */
export function isReadableAccess(target) {
  if (typeof target === 'string') {
    const norm = normalizeAccessMode(target, false);
    return norm === 'read' || norm === 'read-write';
  }
  if (!target || typeof target !== 'object') return true;
  const norm = normalizeAccessMode(target.access, Boolean(target.writeEnabled));
  return norm === 'read' || norm === 'read-write';
}

/**
 * Clone default grid config merged with optional overrides.
 *
 * @param {Record<string, any> | null | undefined} raw
 */
export function normalizeGridConfig(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    enabled: src.enabled !== undefined ? Boolean(src.enabled) : DEFAULT_GRID_CONFIG.enabled,
    snapToGrid: src.snapToGrid !== undefined ? Boolean(src.snapToGrid) : DEFAULT_GRID_CONFIG.snapToGrid,
    size2d: Number.isFinite(Number(src.size2d)) && Number(src.size2d) > 0
      ? Number(src.size2d)
      : DEFAULT_GRID_CONFIG.size2d,
    size3d: Number.isFinite(Number(src.size3d)) && Number(src.size3d) > 0
      ? Number(src.size3d)
      : DEFAULT_GRID_CONFIG.size3d,
    unit: typeof src.unit === 'string' && src.unit.trim() ? src.unit.trim() : DEFAULT_GRID_CONFIG.unit,
    showAxes: src.showAxes !== undefined ? Boolean(src.showAxes) : DEFAULT_GRID_CONFIG.showAxes,
  };
}

/**
 * Normalize a project-level Design Studio feature view mode ('2d' | '3d' | 'both').
 *
 * @param {unknown} raw
 * @param {'2d' | '3d' | 'both'} [fallback='both']
 * @returns {'2d' | '3d' | 'both'}
 */
export function normalizeFeatureViewMode(raw, fallback = 'both') {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (s === '2d') return '2d';
  if (s === '3d') return '3d';
  if (s === 'both' || s === 'split' || s === '2d+3d' || s === '2d_3d') return 'both';
  return fallback;
}

/**
 * Resolve allowed Design Studio view modes and default scene mode from the project feature view mode.
 *
 * @param {unknown} featureViewMode
 * @returns {{
 *   featureViewMode: '2d' | '3d' | 'both',
 *   allow2d: boolean,
 *   allow3d: boolean,
 *   allowSplit: boolean,
 *   defaultSceneMode: '2d' | '3d' | 'split',
 * }}
 */
export function resolveAllowedStudioViewModes(featureViewMode) {
  const mode = normalizeFeatureViewMode(featureViewMode, 'both');
  if (mode === '2d') {
    return Object.freeze({
      featureViewMode: '2d',
      allow2d: true,
      allow3d: false,
      allowSplit: false,
      defaultSceneMode: '2d',
    });
  }
  if (mode === '3d') {
    return Object.freeze({
      featureViewMode: '3d',
      allow2d: false,
      allow3d: true,
      allowSplit: false,
      defaultSceneMode: '3d',
    });
  }
  return Object.freeze({
    featureViewMode: 'both',
    allow2d: true,
    allow3d: true,
    allowSplit: true,
    defaultSceneMode: 'split',
  });
}

/**
 * Normalize and deduplicate a list of device IDs linked to a single scene node.
 * Caps result at MAX_DEVICES_PER_NODE and ensures fallbackDeviceId (if non-empty) is included
 * (at index 0 when deviceIds was not explicitly provided as an array).
 *
 * @param {unknown} deviceIds
 * @param {unknown} [fallbackDeviceId=null]
 * @returns {string[]}
 */
export function normalizeDeviceIds(deviceIds, fallbackDeviceId = null) {
  const out = [];
  const seen = new Set();
  const isExplicitArray = Array.isArray(deviceIds);

  const pushUnique = (val) => {
    if (out.length >= MAX_DEVICES_PER_NODE) return;
    if (typeof val !== 'string' && typeof val !== 'number') return;
    const trimmed = String(val).trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    out.push(trimmed);
  };

  if (!isExplicitArray && fallbackDeviceId !== null && fallbackDeviceId !== undefined) {
    pushUnique(fallbackDeviceId);
  }

  if (isExplicitArray) {
    for (const item of deviceIds) {
      pushUnique(item);
      if (out.length >= MAX_DEVICES_PER_NODE) break;
    }
    if (fallbackDeviceId !== null && fallbackDeviceId !== undefined) {
      pushUnique(fallbackDeviceId);
    }
  }

  return out;
}

/**
 * Determine whether a communication device has a complete connection configuration
 * (protocol + required endpoint/host/port or serial COM port).
 *
 * @param {Record<string, any> | null | undefined} device
 * @returns {boolean}
 */
export function isDeviceConnectionComplete(device) {
  if (!device || typeof device !== 'object') return false;
  const proto = typeof device.protocol === 'string' ? device.protocol.trim().toLowerCase() : '';
  if (!proto) return false;

  const endpointUrl = String(
    device.endpointUrl ?? device.endpoint ?? device.brokerUrl ?? device.url ?? ''
  ).trim();
  const host = String(device.host ?? device.ip ?? device.address ?? '').trim();
  const comPort = String(
    device.comPort ?? device.serialPath ?? device.serialPort ?? device.path ?? ''
  ).trim();

  const hasExplicitPort = device.port !== undefined && device.port !== null && device.port !== '';
  const portNum = hasExplicitPort ? Number(device.port) : null;
  const isPortValid = !hasExplicitPort || (Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535);

  if (
    proto.includes('rtu') ||
    proto.includes('serial') ||
    proto.includes('ascii') ||
    proto.includes('rs485') ||
    proto.includes('rs232') ||
    proto === 'df1'
  ) {
    return Boolean(comPort);
  }

  if (proto.includes('opcua') || proto.includes('opc-ua') || proto.includes('opc_ua')) {
    if (!endpointUrl && !host) return false;
    return isPortValid;
  }

  // TCP/IP and other networked protocols
  if (!host && !endpointUrl) return false;
  if (!isPortValid) return false;
  return true;
}

// ==================== LIVE POPUP FACEPLATE CONFIGURATION CONTRACTS ====================
// Re-exported from pure browser+Node `.js` domain module so browser UI never imports `.mjs`.
export {
  FACEPLATE_DATA_TYPES,
  FACEPLATE_DATA_TYPE_SET,
  FACEPLATE_WRITE_MODES,
  FACEPLATE_WRITE_MODE_SET,
  FACEPLATE_OPERATOR_ACCESS_MODES,
  FACEPLATE_OPERATOR_ACCESS_SET,
  FACEPLATE_SLOT_STYLES,
  FACEPLATE_SLOT_STYLE_SET,
  FACEPLATE_KPI_KINDS,
  MAX_FACEPLATE_IMAGE_CHARS,
  MAX_FACEPLATE_AUDIT_ENTRIES,
  MAX_FACEPLATE_KPIS,
  MAX_FACEPLATE_SLOTS,
  FACEPLATE_PROFILES,
  FACEPLATE_PROFILE_IDS,
  createDynamicKpiRow,
  createDynamicCommandSlot,
  createDynamicSetpointSlot,
  inferDefaultFaceplateProfile,
  normalizeFaceplateConfig,
  coerceFaceplateSlotWriteValue,
} from './faceplateContracts.js';
