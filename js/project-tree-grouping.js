// MERGE AI SCADA SYSTEM BUILDER — Project Tree Grouping Domain Module
// Pure deterministic functions only (zero DOM, zero fetch, zero side effects).
// Used by the WinCC Project Tree, Sub-SCADA Pick & Place workspace, and Standalone Runtime.

const PROTOCOL_ALIAS_MAP = Object.freeze({
  'modbus-rtu': 'modbus-rtu',
  'modbus-rtu-rs485': 'modbus-rtu',
  'modbus-rs485': 'modbus-rtu',
  'modbus_rtu': 'modbus-rtu',
  'modbus_rtu_rs485': 'modbus-rtu',
  'rtu': 'modbus-rtu',
  'rs485': 'modbus-rtu',
  'rs-485': 'modbus-rtu',
  'modbus-tcp': 'modbus-tcp',
  'modbus_tcp': 'modbus-tcp',
  'modbus-tcp-ip': 'modbus-tcp',
  'modbus-ascii': 'modbus-ascii',
  'modbus_ascii': 'modbus-ascii',
  'siemens-s7': 'siemens-s7',
  'siemens_s7': 'siemens-s7',
  's7': 'siemens-s7',
  's7-tcp': 'siemens-s7',
  'opc-ua-native': 'opc-ua-native',
  'opc-ua': 'opc-ua-native',
  'opc_ua': 'opc-ua-native',
  'opcua': 'opc-ua-native',
  'mqtt': 'mqtt',
  'mqtts': 'mqtt',
  'bacnet-mstp': 'bacnet-mstp',
  'bacnet_mstp': 'bacnet-mstp',
  'bacnet-ms-tp': 'bacnet-mstp',
  'bacnet-ip': 'bacnet-ip',
  'bacnet_ip': 'bacnet-ip',
  'dnp3-tcp': 'dnp3-tcp',
  'dnp3_tcp': 'dnp3-tcp',
  'dnp3-serial': 'dnp3-serial',
  'dnp3_serial': 'dnp3-serial',
  'ethernet-ip': 'ethernet-ip',
  'ethernet_ip': 'ethernet-ip',
  'eip': 'ethernet-ip',
  'slmp-tcp': 'slmp-tcp',
  'slmp_tcp': 'slmp-tcp',
  'slmp': 'slmp-tcp',
  'mc-protocol': 'slmp-tcp',
  'ethercat': 'ethercat',
  'ecat': 'ethercat',
  'raw-tcp': 'raw-tcp',
  'raw_tcp': 'raw-tcp',
  'tcp-json': 'tcp-json',
  'tcp_json': 'tcp-json',
});

const PROTOCOL_DISPLAY_MAP = Object.freeze({
  'modbus-rtu': 'Modbus RTU (RS485)',
  'modbus-tcp': 'Modbus TCP',
  'modbus-ascii': 'Modbus ASCII',
  'siemens-s7': 'Siemens S7',
  'opc-ua-native': 'OPC UA',
  'mqtt': 'MQTT',
  'bacnet-mstp': 'BACnet MS/TP',
  'bacnet-ip': 'BACnet/IP',
  'dnp3-tcp': 'DNP3 TCP',
  'dnp3-serial': 'DNP3 Serial',
  'ethernet-ip': 'EtherNet/IP',
  'slmp-tcp': 'SLMP TCP',
  'ethercat': 'EtherCAT',
  'raw-tcp': 'Raw TCP',
  'tcp-json': 'TCP JSON',
});

const DEVICE_TYPE_RULES = Object.freeze([
  { label: 'Energy Meter', icon: 'device-meter', re: /\b(?:energy[\s_-]*meter|power[\s_-]*meter|multimeter|power[\s_-]*analyzer|energy[\s_-]*analyzer|kwh[\s_-]*meter|sentron|pac\s*\d+|pm\s*\d+|em[\s_-]*\d+|meter)\b/i },
  { label: 'VAV Controller', icon: 'device-plc', re: /\b(?:vav(?:\s*controller|\s*box)?)\b/i },
  { label: 'Temperature Controller', icon: 'device-sensor', re: /\b(?:temp(?:erature)?[\s_-]*controller|pid[\s_-]*controller|thermostat|dtc[\s_-]*\d*)\b/i },
  { label: 'Protection Relay', icon: 'device-meter', re: /\b(?:protection[\s_-]*relay|protective[\s_-]*relay|overcurrent[\s_-]*relay|relay|breaker|acb|vcb|mccb|switchgear)\b/i },
  { label: 'Remote I/O', icon: 'device-plc', re: /\b(?:remote[\s_-]*i\/?o|i\/?o[\s_-]*module|et\s*200|rio[\s_-]*\d*)\b/i },
  { label: 'Servo', icon: 'device-vfd', re: /\b(?:servo(?:\s*drive|\s*motor)?|stepper|motion[\s_-]*controller)\b/i },
  { label: 'VFD', icon: 'device-vfd', re: /\b(?:vfd|vsd|inverter|ac[\s_-]*drive|freq(?:uency)?[\s_-]*drive|variable[\s_-]*frequency|drive)\b/i },
  { label: 'HMI', icon: 'device-plc', re: /\b(?:hmi|touch[\s_-]*panel|operator[\s_-]*panel|dop[\s_-]*\w+|ktp[\s_-]*\d+|tp\s*\d{3,4})\b/i },
  { label: 'PLC', icon: 'device-plc', re: /\b(?:plc|pac|s7[\s_-]*\d+|fx\d\w*|dvp[\s_-]*\w*|compactlogix|controllogix|micrologix|cpu[\s_-]*\d+)\b/i },
  { label: 'Chiller', icon: 'device-vfd', re: /\b(?:chiller|ahu|hvac|cooling[\s_-]*tower)\b/i },
  { label: 'Pump', icon: 'device-vfd', re: /\b(?:pump|booster|blower|compressor|fan)\b/i },
  { label: 'Generator', icon: 'device-meter', re: /\b(?:generator|genset|dg[\s_-]*\d*|diesel[\s_-]*gen)\b/i },
  { label: 'UPS', icon: 'device-meter', re: /\b(?:ups|uninterruptible)\b/i },
  { label: 'Sensor', icon: 'device-sensor', re: /\b(?:sensor|transmitter|rtd|thermocouple|pt100|flow[\s_-]*sensor|pressure|level|humidity|ph[\s_-]*sensor|transducer)\b/i },
]);

const DEVICE_ICON_BY_LABEL = Object.freeze({
  VFD: 'device-vfd',
  Servo: 'device-vfd',
  Chiller: 'device-vfd',
  Pump: 'device-vfd',
  PLC: 'device-plc',
  HMI: 'device-plc',
  'VAV Controller': 'device-plc',
  'Remote I/O': 'device-plc',
  'Energy Meter': 'device-meter',
  Generator: 'device-meter',
  UPS: 'device-meter',
  'Protection Relay': 'device-meter',
  Sensor: 'device-sensor',
  'Temperature Controller': 'device-sensor',
});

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

function matchCanonicalDeviceType(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  for (const rule of DEVICE_TYPE_RULES) {
    if (rule.re.test(raw)) return rule.label;
  }
  return null;
}

/**
 * Canonicalize raw protocol strings (including legacy aliases like 'modbus-rtu-rs485' or 'MODBUS_RTU')
 * to the canonical driver protocol ID used by the communication subsystem.
 * @param {string|null|undefined} protoId
 * @returns {string} Canonical driver ID or '' when empty/unassigned
 */
export function canonicalizeDriverProtocolId(protoId) {
  if (protoId === null || protoId === undefined) return '';
  let raw = String(protoId).trim();
  if (!raw) return '';
  const atIdx = raw.indexOf('@');
  if (atIdx > 0) raw = raw.slice(0, atIdx).trim();
  const lowered = raw.toLowerCase();
  if (lowered === 'unassigned' || lowered === 'none' || lowered === 'unset' || lowered === 'null') {
    return '';
  }
  const normalized = lowered.replace(/[\s/]+/g, '-').replace(/_+/g, '-').replace(/-+/g, '-');
  if (PROTOCOL_ALIAS_MAP[normalized]) return PROTOCOL_ALIAS_MAP[normalized];
  if (PROTOCOL_ALIAS_MAP[lowered]) return PROTOCOL_ALIAS_MAP[lowered];
  if (/modbus.*(?:rtu|485)/i.test(lowered)) return 'modbus-rtu';
  if (/modbus.*tcp/i.test(lowered)) return 'modbus-tcp';
  if (/modbus.*ascii/i.test(lowered)) return 'modbus-ascii';
  if (/opc[\s_-]*ua/i.test(lowered)) return 'opc-ua-native';
  if (/siemens[\s_-]*s7|\bs7\b/i.test(lowered)) return 'siemens-s7';
  if (/bacnet.*ms/i.test(lowered)) return 'bacnet-mstp';
  if (/dnp3.*tcp/i.test(lowered)) return 'dnp3-tcp';
  if (/dnp3.*serial/i.test(lowered)) return 'dnp3-serial';
  if (/ether[\s_-]*net[\s/_-]*ip/i.test(lowered)) return 'ethernet-ip';
  if (/slmp/i.test(lowered)) return 'slmp-tcp';
  if (/ether[\s_-]*cat/i.test(lowered)) return 'ethercat';
  if (/raw[\s_-]*tcp/i.test(lowered)) return 'raw-tcp';
  if (/tcp[\s_-]*json/i.test(lowered)) return 'tcp-json';
  if (/mqtt/i.test(lowered)) return 'mqtt';
  return normalized;
}

/**
 * Infer clean canonical device-type folder label from a device record.
 * @param {object|null|undefined} dev
 * @returns {string}
 */
export function normalizeDeviceTypeLabel(dev) {
  if (!dev || typeof dev !== 'object') return 'Other Devices';
  const rawType = String(dev.deviceType || dev.device_type || dev.type || '').trim();
  const rawName = String(dev.name || dev.device_name || dev.label || '').trim();
  const rawModel = String(dev.model || '').trim();

  // 1. Check explicit deviceType against canonical industrial labels
  const fromType = matchCanonicalDeviceType(rawType);
  if (fromType) return fromType;

  // 2. If explicit deviceType is a meaningful custom label, preserve it cleanly
  if (rawType && !GENERIC_TYPE_NAMES.has(rawType.toLowerCase())) {
    return rawType.replace(/\s+/g, ' ');
  }

  // 3. Infer from device name or model
  const fromName = matchCanonicalDeviceType(rawName);
  if (fromName) return fromName;

  const fromModel = matchCanonicalDeviceType(rawModel);
  if (fromModel) return fromModel;

  return 'Other Devices';
}

/**
 * Map protocol IDs (built-in, plugin, or legacy aliases) to readable WinCC display labels.
 * @param {string|null|undefined} protoId
 * @returns {string}
 */
export function normalizeProtocolLabel(protoId) {
  if (protoId === null || protoId === undefined) return 'Unassigned';
  const trimmed = String(protoId).trim();
  if (!trimmed) return 'Unassigned';
  const canonical = canonicalizeDriverProtocolId(trimmed);
  if (!canonical) return 'Unassigned';
  if (PROTOCOL_DISPLAY_MAP[canonical]) return PROTOCOL_DISPLAY_MAP[canonical];
  const withoutVersion = trimmed.includes('@') ? trimmed.slice(0, trimmed.indexOf('@')).trim() : trimmed;
  return withoutVersion || 'Unassigned';
}

/**
 * Group an array of devices deterministically for WinCC Project Tree and Pick & Place views.
 * @param {Array<object>} devices
 * @param {'device'|'protocol'} [mode='device']
 * @returns {Array<{ key: string, label: string, icon: string, count: number, devices: Array<object> }>}
 */
export function groupDevicesForTree(devices, mode = 'device') {
  const list = Array.isArray(devices) ? devices.filter((d) => d && typeof d === 'object') : [];
  const normalizedMode = mode === 'protocol' ? 'protocol' : 'device';
  const buckets = new Map();

  for (const dev of list) {
    const label = normalizedMode === 'protocol'
      ? normalizeProtocolLabel(dev.protocol || dev.driver || '')
      : normalizeDeviceTypeLabel(dev);
    const key = slugKey(label);
    let bucket = buckets.get(key);
    if (!bucket) {
      const icon = normalizedMode === 'protocol'
        ? (label === 'Unassigned' ? 'info' : 'protocol')
        : (DEVICE_ICON_BY_LABEL[label] || 'devices');
      bucket = { key, label, icon, devices: [] };
      buckets.set(key, bucket);
    }
    bucket.devices.push(dev);
  }

  const groups = Array.from(buckets.values()).map((b) => {
    const sortedDevices = [...b.devices].sort((a, c) =>
      naturalCompare(a.name || a.device_name || a.id, c.name || c.device_name || c.id)
      || naturalCompare(a.id, c.id),
    );
    return {
      key: b.key,
      label: b.label,
      icon: b.icon,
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
