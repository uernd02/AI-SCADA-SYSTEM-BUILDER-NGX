// MERGE AI SCADA SYSTEM BUILDER — Communication Device Picker Domain Model
// Pure deterministic ES module: zero external dependencies, zero side effects, zero presentation coupling.

const GENERIC_TYPE_NAMES = new Set([
  '',
  'device',
  'devices',
  'unknown',
  'other',
  'other device',
  'other devices',
  'general',
  'generic',
  'unassigned',
  'none',
  'n/a',
  '-',
  '—',
]);

const FALLBACK_TYPE_RULES = Object.freeze([
  { label: 'Energy Meter', icon: 'device-meter', re: /\b(?:energy[\s_-]*meter|power[\s_-]*meter|multimeter|power[\s_-]*analyzer|kwh[\s_-]*meter|meter)\b/i },
  { label: 'Servo', icon: 'device-vfd', re: /\b(?:servo(?:\s*drive|\s*motor)?|stepper|motion[\s_-]*controller)\b/i },
  { label: 'VFD', icon: 'device-vfd', re: /\b(?:vfd|vsd|inverter|ac[\s_-]*drive|variable[\s_-]*frequency)\b/i },
  { label: 'HMI', icon: 'device-plc', re: /\b(?:hmi|touch[\s_-]*panel|operator[\s_-]*panel)\b/i },
  { label: 'PLC', icon: 'device-plc', re: /\b(?:plc|pac|s7[\s_-]*\d+|fx\d\w*|compactlogix|controllogix|micrologix)\b/i },
  { label: 'Sensor', icon: 'device-sensor', re: /\b(?:sensor|transmitter|rtd|thermocouple|transducer)\b/i },
  { label: 'Pump', icon: 'device-vfd', re: /\b(?:pump|booster|blower|compressor|fan)\b/i },
]);

const FALLBACK_ICON_BY_TYPE = Object.freeze({
  'Energy Meter': 'device-meter',
  Servo: 'device-vfd',
  VFD: 'device-vfd',
  Pump: 'device-vfd',
  Chiller: 'device-vfd',
  HMI: 'device-plc',
  PLC: 'device-plc',
  'Remote I/O': 'device-plc',
  'VAV Controller': 'device-plc',
  Sensor: 'device-sensor',
  'Temperature Controller': 'device-sensor',
  Generator: 'device-meter',
  UPS: 'device-meter',
  'Protection Relay': 'device-meter',
});

function naturalCompare(a, b) {
  return String(a ?? '').localeCompare(String(b ?? ''), undefined, {
    numeric: true,
    sensitivity: 'base',
  });
}

function slugKey(label) {
  const clean = String(label || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return clean || 'other';
}

function matchFallbackDeviceType(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  for (const rule of FALLBACK_TYPE_RULES) {
    if (rule.re.test(raw)) return rule.label;
  }
  return null;
}

function fallbackNormalizeDeviceType(dev) {
  if (!dev || typeof dev !== 'object') return 'Other Devices';
  const rawType = String(dev.deviceType || dev.device_type || dev.type || '').trim();
  if (rawType && !GENERIC_TYPE_NAMES.has(rawType.toLowerCase())) {
    const canonical = matchFallbackDeviceType(rawType);
    return canonical || rawType.replace(/\s+/g, ' ');
  }
  const rawName = String(dev.name || dev.device_name || dev.label || '').trim();
  const fromName = matchFallbackDeviceType(rawName);
  if (fromName) return fromName;

  const rawModel = String(dev.model || '').trim();
  const fromModel = matchFallbackDeviceType(rawModel);
  if (fromModel) return fromModel;

  return 'Other Devices';
}

function fallbackNormalizeProtocol(protoId) {
  if (protoId === null || protoId === undefined) return 'Unassigned';
  const trimmed = String(protoId).trim();
  if (!trimmed) return 'Unassigned';
  const lowered = trimmed.toLowerCase();
  if (lowered === 'unassigned' || lowered === 'none' || lowered === 'unset' || lowered === 'null') {
    return 'Unassigned';
  }
  return trimmed;
}

function readRawProtocol(dev) {
  if (!dev || typeof dev !== 'object') return '';
  return String(dev.protocol || dev.driver || '').trim();
}

function fallbackGroupDevices(list, mode, resolveDeviceType, resolveProtocol) {
  const normalizedMode = mode === 'protocol' ? 'protocol' : 'device';
  const buckets = new Map();

  for (const dev of list) {
    const label = normalizedMode === 'protocol'
      ? resolveProtocol(readRawProtocol(dev))
      : resolveDeviceType(dev);
    const key = slugKey(label);
    let bucket = buckets.get(key);
    if (!bucket) {
      const icon = normalizedMode === 'protocol'
        ? (label === 'Unassigned' ? 'info' : 'protocol')
        : (FALLBACK_ICON_BY_TYPE[label] || 'devices');
      bucket = { key, label, icon, devices: [] };
      buckets.set(key, bucket);
    }
    bucket.devices.push(dev);
  }

  const groups = Array.from(buckets.values()).map((bucket) => {
    const sortedDevices = [...bucket.devices].sort((a, b) =>
      naturalCompare(a.name || a.device_name || a.id, b.name || b.device_name || b.id)
      || naturalCompare(a.id, b.id),
    );
    return {
      key: bucket.key,
      label: bucket.label,
      icon: bucket.icon,
      count: sortedDevices.length,
      devices: sortedDevices,
    };
  });

  groups.sort((a, b) => {
    const aLast = normalizedMode === 'protocol' ? a.label === 'Unassigned' : a.label === 'Other Devices';
    const bLast = normalizedMode === 'protocol' ? b.label === 'Unassigned' : b.label === 'Other Devices';
    if (aLast && !bLast) return 1;
    if (!aLast && bLast) return -1;
    return naturalCompare(a.label, b.label);
  });

  return groups;
}

function normalizeId(value) {
  if (value === null || value === undefined) return null;
  const str = String(value);
  return str === '' ? null : str;
}

function buildModeModel({
  list,
  mode,
  normalizedSelectedId,
  groupDevices,
  getDeviceTagCount,
  pickDeviceIcon,
  normalizeDeviceType,
  normalizeProtocol,
}) {
  const resolveDeviceType = typeof normalizeDeviceType === 'function'
    ? (dev) => String(normalizeDeviceType(dev) || 'Other Devices')
    : fallbackNormalizeDeviceType;

  const resolveProtocol = typeof normalizeProtocol === 'function'
    ? (proto) => String(normalizeProtocol(proto) || 'Unassigned')
    : fallbackNormalizeProtocol;

  const rawGroups = typeof groupDevices === 'function'
    ? groupDevices(list, mode)
    : fallbackGroupDevices(list, mode, resolveDeviceType, resolveProtocol);

  const safeRawGroups = Array.isArray(rawGroups) ? rawGroups : [];

  const groups = safeRawGroups
    .filter((group) => group && typeof group === 'object')
    .map((group) => {
      const groupLabel = String(
        group.label || (mode === 'protocol' ? 'Unassigned' : 'Other Devices'),
      );
      const groupKey = String(group.key || slugKey(groupLabel));
      const groupIcon = String(
        group.icon || (mode === 'protocol' ? 'protocol' : 'devices'),
      );
      const rawGroupDevices = Array.isArray(group.devices)
        ? group.devices.filter((d) => d && typeof d === 'object' && !Array.isArray(d))
        : [];

      const mappedDevices = rawGroupDevices.map((dev) => {
        const id = dev.id !== null && dev.id !== undefined ? String(dev.id) : '';
        const rawName = dev.name ?? dev.device_name ?? dev.label;
        const name = rawName !== null && rawName !== undefined && String(rawName) !== ''
          ? String(rawName)
          : (id || 'Unnamed Device');

        const protocol = readRawProtocol(dev);
        const isDraft = !protocol || dev.configured === false;

        const protocolLabel = typeof normalizeProtocol === 'function'
          ? resolveProtocol(protocol)
          : (mode === 'protocol' ? groupLabel : fallbackNormalizeProtocol(protocol));

        const deviceTypeLabel = typeof normalizeDeviceType === 'function'
          ? resolveDeviceType(dev)
          : (mode === 'device' ? groupLabel : fallbackNormalizeDeviceType(dev));

        const brand = dev.brand !== null && dev.brand !== undefined
          ? String(dev.brand).trim()
          : (dev.manufacturer !== null && dev.manufacturer !== undefined ? String(dev.manufacturer).trim() : '');
        const model = dev.model !== null && dev.model !== undefined
          ? String(dev.model).trim()
          : '';

        const rawTagCount = typeof getDeviceTagCount === 'function'
          ? getDeviceTagCount(dev)
          : (dev.tagCount ?? 0);
        const tagCount = Math.max(0, Number(rawTagCount) || 0);

        const icon = typeof pickDeviceIcon === 'function'
          ? String(pickDeviceIcon(dev) || groupIcon || 'devices')
          : (FALLBACK_ICON_BY_TYPE[deviceTypeLabel] || groupIcon || 'devices');

        const tagCountLabel = tagCount === 1 ? '1 tag' : `${tagCount} tags`;
        const subMeta = mode === 'protocol'
          ? (isDraft
            ? 'draft · ' + (deviceTypeLabel || 'unconfigured')
            : (deviceTypeLabel || 'Device') + ' · ' + tagCountLabel)
          : (isDraft
            ? 'draft · ' + (deviceTypeLabel || 'unconfigured')
            : (protocol || 'unassigned') + ' · ' + tagCountLabel);

        const isSelected = normalizedSelectedId !== null && id === normalizedSelectedId;

        const searchHaystack = [
          name,
          id,
          deviceTypeLabel,
          protocol,
          protocolLabel,
          brand,
          model,
          groupLabel,
        ]
          .filter((part) => part !== null && part !== undefined && String(part) !== '')
          .join(' ')
          .toLowerCase();

        return {
          id,
          name,
          protocol,
          protocolLabel,
          deviceTypeLabel,
          brand,
          model,
          tagCount,
          isDraft,
          icon,
          subMeta,
          isSelected,
          searchHaystack,
        };
      });

      const hasSelected = mappedDevices.some((d) => d.isSelected);

      return {
        key: groupKey,
        label: groupLabel,
        icon: groupIcon,
        count: mappedDevices.length,
        totalCount: mappedDevices.length,
        hasSelected,
        devices: mappedDevices,
      };
    });

  return {
    mode,
    totalDevices: list.length,
    groupCount: groups.length,
    groups,
  };
}

/**
 * Build the normalized dual-mode (device category & protocol) picker model.
 * @param {object} [options]
 * @returns {{ totalDevices: number, selectedDeviceId: string|null, deviceMode: object, protocolMode: object }}
 */
export function buildDevicePickerModel(options = {}) {
  const {
    devices = [],
    selectedDeviceId = null,
    groupDevices = null,
    getDeviceTagCount = null,
    pickDeviceIcon = null,
    normalizeDeviceType = null,
    normalizeProtocol = null,
  } = options && typeof options === 'object' ? options : {};

  const list = Array.isArray(devices)
    ? devices.filter((d) => d && typeof d === 'object' && !Array.isArray(d))
    : [];

  const normalizedSelectedId = normalizeId(selectedDeviceId);

  const deviceMode = buildModeModel({
    list,
    mode: 'device',
    normalizedSelectedId,
    groupDevices,
    getDeviceTagCount,
    pickDeviceIcon,
    normalizeDeviceType,
    normalizeProtocol,
  });

  const protocolMode = buildModeModel({
    list,
    mode: 'protocol',
    normalizedSelectedId,
    groupDevices,
    getDeviceTagCount,
    pickDeviceIcon,
    normalizeDeviceType,
    normalizeProtocol,
  });

  return {
    totalDevices: list.length,
    selectedDeviceId: normalizedSelectedId,
    deviceMode,
    protocolMode,
  };
}

/**
 * Filter picker groups using whitespace-separated case-insensitive tokens.
 * @param {Array<object>} groups
 * @param {string} [query='']
 * @returns {{ query: string, isFiltered: boolean, totalMatches: number, groups: Array<object> }}
 */
export function filterPickerGroups(groups, query = '') {
  const safeGroups = Array.isArray(groups)
    ? (groups.every((g) => g && typeof g === 'object')
      ? groups
      : groups.filter((g) => g && typeof g === 'object'))
    : [];

  const trimmed = String(query ?? '').trim();

  if (!trimmed) {
    let totalMatches = 0;
    for (const group of safeGroups) {
      totalMatches += Array.isArray(group.devices) ? group.devices.length : 0;
    }
    return {
      query: '',
      isFiltered: false,
      totalMatches,
      groups: safeGroups,
    };
  }

  const tokens = trimmed.toLowerCase().split(/\s+/).filter(Boolean);
  const filteredGroups = [];
  let totalMatches = 0;

  for (const group of safeGroups) {
    const groupDevices = Array.isArray(group.devices) ? group.devices : [];
    const groupLabelLower = String(group.label || '').toLowerCase();
    const labelMatchesAll = tokens.every((token) => groupLabelLower.includes(token));

    const matchedDevices = labelMatchesAll
      ? groupDevices
      : groupDevices.filter((dev) => {
        const haystack = String(dev?.searchHaystack || '').toLowerCase();
        return tokens.every((token) => haystack.includes(token));
      });

    if (matchedDevices.length === 0) continue;

    const totalCount = typeof group.totalCount === 'number'
      ? group.totalCount
      : groupDevices.length;

    filteredGroups.push({
      ...group,
      count: matchedDevices.length,
      totalCount,
      hasSelected: matchedDevices.some((dev) => Boolean(dev && dev.isSelected)),
      devices: matchedDevices,
    });
    totalMatches += matchedDevices.length;
  }

  return {
    query: trimmed,
    isFiltered: true,
    totalMatches,
    groups: filteredGroups,
  };
}

/**
 * Resolve which group key should be active given preference, selection, and available groups.
 * Precedence: preferredKey -> group containing selectedDeviceId -> first group -> null.
 * @param {Array<object>} groups
 * @param {string|null} [selectedDeviceId=null]
 * @param {string|null} [preferredKey=null]
 * @returns {string|null}
 */
export function resolveActiveGroupKey(groups, selectedDeviceId = null, preferredKey = null) {
  const safeGroups = Array.isArray(groups)
    ? groups.filter((g) => g && typeof g === 'object')
    : [];

  if (safeGroups.length === 0) return null;

  const pref = normalizeId(preferredKey);
  if (pref !== null && safeGroups.some((g) => g.key === pref)) {
    return pref;
  }

  const selId = normalizeId(selectedDeviceId);
  if (selId !== null) {
    const match = safeGroups.find(
      (g) => Array.isArray(g.devices) && g.devices.some((d) => d && String(d.id) === selId),
    );
    if (match) return match.key;
  }

  return safeGroups[0].key ?? null;
}
