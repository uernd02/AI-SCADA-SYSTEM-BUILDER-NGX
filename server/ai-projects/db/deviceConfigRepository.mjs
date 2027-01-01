// Repository & domain rules for Project Device Configurations and Custom Columns/Values.
// Reuses built-in column rules, bus validation, merge semantics, and configuration_status logic
// from AI-scada-system-builder-2 (server/device-config/domain.mjs & merge.mjs).

import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { getProjectsDb, runProjectsTransaction } from './projectsDb.mjs';

const LEGACY_RTU = 'modbus-rtu-rs485';
const SERIAL_PROTOCOLS = new Set([LEGACY_RTU, 'modbus-rtu', 'modbus-ascii', 'bacnet-mstp', 'dnp3-serial']);
const MODBUS_SERIAL_PROTOCOLS = new Set([LEGACY_RTU, 'modbus-rtu', 'modbus-ascii']);
const ALLOWED_BAUD_RATES = new Set([
  300, 600, 1200, 2400, 4800, 9600, 14400, 19200, 38400, 57600, 115200, 230400, 460800, 921600,
]);
const ALLOWED_PARITIES = new Set(['none', 'even', 'odd']);
const ALLOWED_STOP_BITS = new Set([1, 2]);
const ALLOWED_DATA_BITS = new Set([7, 8]);
const MAX_CUSTOM_COLUMNS = 50;
const SERIAL_FRAMING_FIELDS = ['baud_rate', 'parity', 'stop_bits', 'data_bits'];
const ENDPOINT_FIELDS = [
  'device_host',
  'port',
  'slave_id',
  'com_port',
  'baud_rate',
  'parity',
  'data_bits',
  'stop_bits',
];

export const DEVICE_CONFIG_FIELDS = [
  'device_name',
  'device_type',
  'brand',
  'model',
  'protocol',
  'protocol_version',
  'slave_id',
  'baud_rate',
  'parity',
  'stop_bits',
  'data_bits',
  'com_port',
  'device_host',
  'port',
  'enabled',
  'response_timeout_ms',
  'inter_request_gap_ms',
  'read_retries',
  'backoff_ms',
];

export const RESERVED_COLUMN_LABELS = [
  ...DEVICE_CONFIG_FIELDS,
  'device IP/hostname',
  'response timeout',
  'inter-request gap',
  'backoff',
  'status',
  'actions',
  'quantity',
  'configuration status',
  'tag count',
  'tags',
];

const RESERVED_KEYS = new Set(
  RESERVED_COLUMN_LABELS.map(label => label.toLowerCase().replace(/[^a-z0-9]/g, '')),
);

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

function nowIso() {
  return new Date().toISOString();
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasText(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function safeJsonParse(text, fallback) {
  if (typeof text !== 'string' || !text.trim()) return fallback;
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function canonicalProtocolId(protocol) {
  if (!hasText(protocol)) return null;
  const p = protocol.trim().toLowerCase();
  return p === LEGACY_RTU ? 'modbus-rtu' : p;
}

function isSerialProtocol(protocol) {
  return hasText(protocol) && SERIAL_PROTOCOLS.has(protocol.trim().toLowerCase());
}

function isModbusSerialProtocol(protocol) {
  return hasText(protocol) && MODBUS_SERIAL_PROTOCOLS.has(protocol.trim().toLowerCase());
}

function parseOptionalInt(value, fieldName, { min = 0, max = 2147483647 } = {}) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'boolean') {
    fail(`${fieldName}: enter an integer from ${min} to ${max} or leave unconfigured.`);
  }
  const n = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isInteger(n) || n < min || n > max) {
    fail(`${fieldName}: enter an integer from ${min} to ${max} or leave unconfigured.`);
  }
  return n;
}

function parseOptionalCatalogId(value, fieldName) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'boolean') fail(`${fieldName}: must be a positive integer or null.`);
  const n = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isSafeInteger(n) || n < 1) {
    fail(`${fieldName}: must be a positive integer or null.`);
  }
  return n;
}

function normalizeOptionalString(value, fieldName, maxLen = 160) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') fail(`${fieldName}: expected text or null.`);
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > maxLen) fail(`${fieldName}: use 1-${maxLen} characters or null.`);
  return trimmed;
}

function normalizeHost(value) {
  const host = normalizeOptionalString(value, 'device_host', 254);
  if (host === null) return null;
  const bare = host.replace(/\.$/, '');
  if (
    !isIP(host) &&
    (
      !bare ||
      bare.length > 253 ||
      /^[\d.]+$/.test(bare) ||
      !bare.split('.').every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part))
    )
  ) {
    fail('device_host: enter an IP address or hostname without a URL, path or port.');
  }
  return host;
}

function normalizeComPort(value, hostPlatform = process.platform) {
  const port = normalizeOptionalString(value, 'com_port', 200);
  if (port === null) return null;
  if (/^(?:\\\\\.\\)?COM[1-9]\d{0,3}$/i.test(port)) {
    return port.replace(/^\\\\\.\\/, '').toUpperCase();
  }
  if (/^\/dev\/(?:tty(?:USB|ACM|S)\d+|(?:cu|tty)\.[A-Za-z0-9_.-]+|serial\/by-id\/[A-Za-z0-9_.:-]+|[A-Za-z0-9_./-]+)$/.test(port) && !port.includes('..')) {
    return port;
  }
  if (hostPlatform === 'win32') {
    fail('com_port: use COM followed by a positive port number (e.g. COM3) or a /dev/ serial path.');
  }
  fail('com_port: use a /dev/ serial device path or COM port.');
}

function validateColumnLabel(label) {
  if (typeof label !== 'string' || !label.trim() || label.trim().length > 80 || /[\x00-\x1f\x7f]/.test(label)) {
    fail('Column name: use 1-80 printable characters.');
  }
  const trimmed = label.trim();
  const key = trimmed.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!key || RESERVED_KEYS.has(key)) {
    fail('Column name is reserved by a built-in field.');
  }
  return trimmed;
}

function validateCustomValues(input, validColumnIds) {
  if (input === undefined || input === null) return {};
  if (!isPlainObject(input)) fail('Custom values must be an object.');
  const entries = Object.entries(input);
  if (entries.length > MAX_CUSTOM_COLUMNS) {
    fail(`Custom values must be an object with at most ${MAX_CUSTOM_COLUMNS} columns.`);
  }
  const result = {};
  for (const [colId, val] of entries) {
    if (typeof colId !== 'string' || !colId.trim()) fail('Invalid custom column ID.');
    if (validColumnIds && !validColumnIds.has(colId)) {
      fail('Custom column does not exist in this project. Reload before editing.', 409);
    }
    if (val !== null && val !== undefined && typeof val !== 'string') {
      fail('Custom values must be text or null.');
    }
    if (typeof val === 'string' && val.length > 2000) {
      fail('Custom values must be at most 2000 characters.');
    }
    if (typeof val === 'string' && val !== '') {
      result[colId] = val;
    }
  }
  return result;
}

/**
 * Compute `'complete'` vs `'incomplete'` configuration status for a device config row.
 * Mirrors AI-scada-system-builder-2 domain rules across serial, EtherCAT, and TCP/IP protocols.
 *
 * @param {Record<string, unknown>} row
 * @returns {'complete' | 'incomplete'}
 */
export function computeConfigurationStatus(row) {
  if (!row || typeof row !== 'object') return 'incomplete';

  const hasIdentity =
    hasText(row.device_name) &&
    hasText(row.brand) &&
    hasText(row.model) &&
    hasText(row.protocol);

  if (!hasIdentity) return 'incomplete';

  const proto = String(row.protocol).trim().toLowerCase();

  if (SERIAL_PROTOCOLS.has(proto)) {
    const hasSerial =
      hasText(row.com_port) &&
      Number.isInteger(row.baud_rate) &&
      ALLOWED_BAUD_RATES.has(row.baud_rate) &&
      typeof row.parity === 'string' &&
      ALLOWED_PARITIES.has(row.parity.toLowerCase()) &&
      Number.isInteger(row.stop_bits) &&
      ALLOWED_STOP_BITS.has(row.stop_bits) &&
      Number.isInteger(row.data_bits) &&
      ALLOWED_DATA_BITS.has(row.data_bits);

    if (!hasSerial) return 'incomplete';

    if (MODBUS_SERIAL_PROTOCOLS.has(proto)) {
      if (!Number.isInteger(row.slave_id) || row.slave_id < 1 || row.slave_id > 247) {
        return 'incomplete';
      }
    }
    return 'complete';
  }

  if (proto === 'ethercat') {
    const conn = isPlainObject(row.connection)
      ? row.connection
      : safeJsonParse(row.connection_json, {});
    const hasInterface =
      hasText(row.com_port) ||
      hasText(row.device_host) ||
      Object.keys(conn).some(k => conn[k] !== null && conn[k] !== undefined && conn[k] !== '');
    return hasInterface ? 'complete' : 'incomplete';
  }

  // Ethernet / TCP / UDP / broker-based protocols (Modbus TCP, S7, OPC UA, MQTT, Raw TCP, SLMP, BACnet/IP, etc.)
  const hasNetwork =
    hasText(row.device_host) &&
    Number.isInteger(row.port) &&
    row.port >= 1 &&
    row.port <= 65535;

  return hasNetwork ? 'complete' : 'incomplete';
}

function validateAndNormalizeDevice(input, { validColumnIds } = {}) {
  if (!isPlainObject(input)) fail('Device must be an object.');

  const deviceName = normalizeOptionalString(input.device_name, 'device_name', 160);
  if (!deviceName) fail('device_name: use 1-160 characters.');

  const deviceType = normalizeOptionalString(input.device_type, 'device_type', 160);
  const brand = normalizeOptionalString(input.brand, 'brand', 160);
  const model = normalizeOptionalString(input.model, 'model', 160);
  const protocol = normalizeOptionalString(input.protocol, 'protocol', 80);
  const protocolVersion = normalizeOptionalString(input.protocol_version, 'protocol_version', 40);

  const rawConn = input.connection !== undefined
    ? input.connection
    : (typeof input.connection_json === 'string' ? safeJsonParse(input.connection_json, {}) : {});
  if (!isPlainObject(rawConn)) fail('connection: supply a driver settings object.');

  let enabled = true;
  if (input.enabled !== undefined && input.enabled !== null) {
    if (typeof input.enabled === 'boolean') enabled = input.enabled;
    else if (input.enabled === 0 || input.enabled === 1) enabled = Boolean(input.enabled);
    else fail('enabled: use true or false.');
  }

  const serial = isSerialProtocol(protocol);
  const modbusSerial = isModbusSerialProtocol(protocol);

  const baudRate = parseOptionalInt(input.baud_rate, 'baud_rate', { min: 300, max: 921600 });
  if (baudRate !== null && serial && !ALLOWED_BAUD_RATES.has(baudRate)) {
    fail('baud_rate: choose a standard baud rate (e.g. 9600, 19200, 38400, 115200) or leave unconfigured.');
  }

  let parity = normalizeOptionalString(input.parity, 'parity', 16);
  if (parity !== null) {
    parity = parity.toLowerCase();
    if (!ALLOWED_PARITIES.has(parity)) fail('parity: choose none, even or odd.');
  }

  const stopBits = parseOptionalInt(input.stop_bits, 'stop_bits', { min: 1, max: 2 });
  const dataBits = parseOptionalInt(input.data_bits, 'data_bits', { min: 7, max: 8 });
  const slaveId = parseOptionalInt(
    input.slave_id,
    'slave_id',
    modbusSerial ? { min: 1, max: 247 } : { min: 0, max: 2147483647 },
  );

  const comPort = normalizeComPort(input.com_port);
  const deviceHost = normalizeHost(input.device_host);
  const port = parseOptionalInt(input.port, 'port', { min: 1, max: 65535 });
  const responseTimeoutMs = parseOptionalInt(input.response_timeout_ms, 'response_timeout_ms');
  const interRequestGapMs = parseOptionalInt(input.inter_request_gap_ms, 'inter_request_gap_ms');
  const readRetries = parseOptionalInt(input.read_retries, 'read_retries');
  const backoffMs = parseOptionalInt(input.backoff_ms, 'backoff_ms');

  const catalogModelId = parseOptionalCatalogId(input.catalog_model_id, 'catalog_model_id');
  const catalogProfileId = parseOptionalCatalogId(input.catalog_profile_id, 'catalog_profile_id');
  const customValues = validateCustomValues(input.custom_values ?? {}, validColumnIds);

  const normalized = {
    catalog_model_id: catalogModelId,
    catalog_profile_id: catalogProfileId,
    device_name: deviceName,
    device_type: deviceType,
    brand,
    model,
    protocol,
    protocol_version: protocolVersion,
    connection: rawConn,
    connection_json: JSON.stringify(rawConn),
    slave_id: slaveId,
    baud_rate: baudRate,
    parity,
    stop_bits: stopBits,
    data_bits: dataBits,
    com_port: comPort,
    device_host: deviceHost,
    port,
    enabled,
    response_timeout_ms: responseTimeoutMs,
    inter_request_gap_ms: interRequestGapMs,
    read_retries: readRetries,
    backoff_ms: backoffMs,
    custom_values: customValues,
  };

  normalized.configuration_status = computeConfigurationStatus(normalized);
  return normalized;
}

function mergeDevicePatch(previous = {}, patch = {}) {
  if (!isPlainObject(patch)) fail('Device settings must be an object.');
  for (const key of ['connection', 'custom_values']) {
    if (Object.hasOwn(patch, key) && patch[key] !== null && !isPlainObject(patch[key])) {
      fail(`${key}: supply a settings object.`);
    }
  }

  const merged = { ...previous, ...patch };
  const switched =
    previous.protocol != null &&
    Object.hasOwn(patch, 'protocol') &&
    canonicalProtocolId(patch.protocol) !== canonicalProtocolId(previous.protocol);
  const versionChanged =
    previous.protocol_version != null &&
    Object.hasOwn(patch, 'protocol_version') &&
    patch.protocol_version !== previous.protocol_version;

  if (switched) {
    for (const field of ENDPOINT_FIELDS) {
      merged[field] = Object.hasOwn(patch, field) ? patch[field] : null;
    }
    merged.protocol_version = Object.hasOwn(patch, 'protocol_version') ? patch.protocol_version : null;
  }

  const prevConn = isPlainObject(previous.connection)
    ? previous.connection
    : safeJsonParse(previous.connection_json, {});
  const resetConn = switched || versionChanged || Object.hasOwn(patch, 'connection');
  merged.connection = {
    ...(resetConn ? {} : prevConn),
    ...(isPlainObject(patch.connection) ? patch.connection : {}),
  };

  const prevCustom = isPlainObject(previous.custom_values) ? previous.custom_values : {};
  merged.custom_values = {
    ...prevCustom,
    ...(isPlainObject(patch.custom_values) ? patch.custom_values : {}),
  };
  return merged;
}

function validateBus(devices) {
  const ids = new Set();
  const names = new Set();
  const buses = new Map();

  for (const d of devices) {
    if (d.id) {
      if (ids.has(d.id)) fail(`Duplicate device identifier: ${d.id}`, 409);
      ids.add(d.id);
    }
    if (d.device_name) {
      const lower = d.device_name.toLowerCase();
      if (names.has(lower)) fail(`Duplicate device name: ${d.device_name}`, 409);
      names.add(lower);
    }
    if (!d.com_port || !isModbusSerialProtocol(d.protocol)) continue;
    const busKey = d.com_port.toUpperCase();
    const bus = buses.get(busKey) || { slaves: new Set(), settings: {} };
    if (d.slave_id !== null && d.slave_id !== undefined) {
      if (bus.slaves.has(d.slave_id)) {
        fail(`Duplicate slave ID ${d.slave_id} on ${d.com_port}.`, 409);
      }
      bus.slaves.add(d.slave_id);
    }
    for (const k of SERIAL_FRAMING_FIELDS) {
      if (d[k] !== null && d[k] !== undefined) {
        if (bus.settings[k] !== undefined && bus.settings[k] !== d[k]) {
          fail(`Conflicting ${k} on ${d.com_port}.`, 409);
        }
        bus.settings[k] = d[k];
      }
    }
    buses.set(busKey, bus);
  }
}

function requireProjectExists(db, projectId) {
  if (typeof projectId !== 'string' || !projectId.trim()) {
    fail('Project ID is required.', 400);
  }
  const exists = db.prepare('SELECT 1 FROM ngx_builder_projects WHERE id = ?').get(projectId);
  if (!exists) fail('Project not found.', 404);
}

function readCommTagMaps(db, projectId) {
  const row = db
    .prepare('SELECT config_json FROM ngx_project_communication WHERE project_id = ?')
    .get(projectId);
  const config = safeJsonParse(row?.config_json, { version: 1, devices: [], mappings: [] });
  const countsByDeviceId = new Map();
  const commIdByLowerName = new Map();

  if (Array.isArray(config.devices)) {
    for (const dev of config.devices) {
      if (hasText(dev?.name) && hasText(dev?.id)) {
        commIdByLowerName.set(dev.name.trim().toLowerCase(), dev.id);
      }
    }
  }

  if (Array.isArray(config.mappings)) {
    for (const m of config.mappings) {
      if (hasText(m?.deviceId)) {
        countsByDeviceId.set(m.deviceId, (countsByDeviceId.get(m.deviceId) || 0) + 1);
      }
    }
  }

  return { countsByDeviceId, commIdByLowerName };
}

function hydrateDeviceRow(row, customValuesMap, commTagMaps) {
  const connection = safeJsonParse(row.connection_json, {});
  const customValues = customValuesMap.get(row.id) || {};

  let tagCount = commTagMaps.countsByDeviceId.get(row.id) || 0;
  if (tagCount === 0 && hasText(row.device_name)) {
    const altId = commTagMaps.commIdByLowerName.get(row.device_name.trim().toLowerCase());
    if (altId) tagCount = commTagMaps.countsByDeviceId.get(altId) || 0;
  }

  return {
    id: row.id,
    project_id: row.project_id,
    catalog_model_id: row.catalog_model_id ?? null,
    catalog_profile_id: row.catalog_profile_id ?? null,
    device_name: row.device_name,
    device_type: row.device_type ?? null,
    brand: row.brand ?? null,
    model: row.model ?? null,
    protocol: row.protocol ?? null,
    protocol_version: row.protocol_version ?? null,
    connection,
    slave_id: row.slave_id ?? null,
    baud_rate: row.baud_rate ?? null,
    parity: row.parity ?? null,
    stop_bits: row.stop_bits ?? null,
    data_bits: row.data_bits ?? null,
    com_port: row.com_port ?? null,
    device_host: row.device_host ?? null,
    port: row.port ?? null,
    enabled: Boolean(row.enabled),
    response_timeout_ms: row.response_timeout_ms ?? null,
    inter_request_gap_ms: row.inter_request_gap_ms ?? null,
    read_retries: row.read_retries ?? null,
    backoff_ms: row.backoff_ms ?? null,
    configuration_status: row.configuration_status,
    revision: row.revision,
    created_at: row.created_at,
    updated_at: row.updated_at,
    custom_values: customValues,
    tag_count: tagCount,
  };
}

function readCustomValuesMap(db, projectId) {
  const rows = db
    .prepare(`
      SELECT device_id, column_id, value
      FROM ngx_device_custom_values
      WHERE project_id = ? AND value IS NOT NULL
    `)
    .all(projectId);

  const map = new Map();
  for (const row of rows) {
    let entry = map.get(row.device_id);
    if (!entry) {
      entry = {};
      map.set(row.device_id, entry);
    }
    entry[row.column_id] = row.value;
  }
  return map;
}

function readCustomColumns(db, projectId) {
  return db
    .prepare(`
      SELECT project_id, id, label, revision, created_at
      FROM ngx_device_custom_columns
      WHERE project_id = ?
      ORDER BY created_at ASC, id ASC
    `)
    .all(projectId);
}

function readDeviceList(db, projectId) {
  const rows = db
    .prepare(`
      SELECT *
      FROM ngx_project_device_configs
      WHERE project_id = ?
      ORDER BY created_at ASC, id ASC
    `)
    .all(projectId);

  const customValuesMap = readCustomValuesMap(db, projectId);
  const commTagMaps = readCommTagMaps(db, projectId);
  return rows.map(row => hydrateDeviceRow(row, customValuesMap, commTagMaps));
}

function insertDeviceRow(db, device) {
  db.prepare(`
    INSERT INTO ngx_project_device_configs (
      id,
      project_id,
      catalog_model_id,
      catalog_profile_id,
      device_name,
      device_type,
      brand,
      model,
      protocol,
      protocol_version,
      connection_json,
      slave_id,
      baud_rate,
      parity,
      stop_bits,
      data_bits,
      com_port,
      device_host,
      port,
      enabled,
      response_timeout_ms,
      inter_request_gap_ms,
      read_retries,
      backoff_ms,
      configuration_status,
      revision,
      created_at,
      updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    device.id,
    device.project_id,
    device.catalog_model_id ?? null,
    device.catalog_profile_id ?? null,
    device.device_name,
    device.device_type ?? null,
    device.brand ?? null,
    device.model ?? null,
    device.protocol ?? null,
    device.protocol_version ?? null,
    device.connection_json ?? JSON.stringify(device.connection ?? {}),
    device.slave_id ?? null,
    device.baud_rate ?? null,
    device.parity ?? null,
    device.stop_bits ?? null,
    device.data_bits ?? null,
    device.com_port ?? null,
    device.device_host ?? null,
    device.port ?? null,
    device.enabled ? 1 : 0,
    device.response_timeout_ms ?? null,
    device.inter_request_gap_ms ?? null,
    device.read_retries ?? null,
    device.backoff_ms ?? null,
    device.configuration_status,
    device.revision,
    device.created_at,
    device.updated_at,
  );
}

function extractChangeValues(change) {
  if (isPlainObject(change.values)) return change.values;
  const copy = { ...change };
  delete copy.action;
  delete copy.id;
  delete copy.revision;
  return copy;
}

/**
 * List all device configurations and custom columns for a project,
 * hydrating `custom_values` and `tag_count` from `ngx_project_communication`.
 *
 * @param {string} projectId
 */
export function listDeviceConfigs(projectId) {
  const db = getProjectsDb();
  requireProjectExists(db, projectId);
  const devices = readDeviceList(db, projectId);
  const custom_columns = readCustomColumns(db, projectId);
  return {
    project_id: projectId,
    devices,
    custom_columns,
  };
}

/**
 * Apply atomic batch changes to project device configurations and custom columns.
 * Supports:
 * - `column_changes`: `{ action: 'create', id?, label }` (max 50 columns, rejects reserved/duplicate labels),
 *                     `{ action: 'delete', id, revision? }`
 * - `changes`: `{ action: 'create', id?, values }`,
 *              `{ action: 'update', id, revision?, values }`,
 *              `{ action: 'delete', id, revision? }`
 *
 * @param {string} projectId
 * @param {{ changes?: Array, column_changes?: Array }} [payload]
 */
export function applyDeviceConfigChanges(projectId, { changes = [], column_changes = [] } = {}) {
  if (!Array.isArray(changes)) fail('changes must be an array.');
  if (!Array.isArray(column_changes)) fail('column_changes must be an array.');
  if (column_changes.length > MAX_CUSTOM_COLUMNS) {
    fail(`Use up to ${MAX_CUSTOM_COLUMNS} custom column changes.`);
  }

  return runProjectsTransaction(db => {
    requireProjectExists(db, projectId);
    const now = nowIso();

    // 1. Apply custom column changes first
    const touchedColumnIds = new Set();
    for (const change of column_changes) {
      if (!isPlainObject(change)) fail('Each column change must be an object.');
      const colId = change.action === 'create'
        ? (hasText(change.id) ? change.id.trim() : randomUUID())
        : (hasText(change.id) ? change.id.trim() : null);

      if (!colId || touchedColumnIds.has(colId)) {
        fail('Invalid or duplicate custom column ID.');
      }
      touchedColumnIds.add(colId);

      if (change.action === 'create') {
        const label = validateColumnLabel(change.label);
        try {
          db.prepare(`
            INSERT INTO ngx_device_custom_columns (project_id, id, label, revision, created_at)
            VALUES (?, ?, ?, 1, ?)
          `).run(projectId, colId, label, now);
        } catch (err) {
          if (String(err?.message || '').includes('UNIQUE constraint failed')) {
            fail(`Custom column "${label}" already exists in this project.`, 409);
          }
          throw err;
        }
      } else if (change.action === 'delete') {
        let result;
        if (change.revision !== undefined && change.revision !== null) {
          result = db
            .prepare('DELETE FROM ngx_device_custom_columns WHERE project_id = ? AND id = ? AND revision = ?')
            .run(projectId, colId, Number(change.revision));
        } else {
          result = db
            .prepare('DELETE FROM ngx_device_custom_columns WHERE project_id = ? AND id = ?')
            .run(projectId, colId);
        }
        if (!result.changes) {
          fail('Column changed or no longer exists. Reload before deleting.', 409);
        }
      } else {
        fail('Unknown custom column action. Use create or delete.');
      }
    }

    const customColumns = readCustomColumns(db, projectId);
    if (customColumns.length > MAX_CUSTOM_COLUMNS) {
      fail(`A project can contain at most ${MAX_CUSTOM_COLUMNS} custom columns.`);
    }
    const validColumnIds = new Set(customColumns.map(c => c.id));

    // 2. Plan device changes in memory
    const existingDevices = readDeviceList(db, projectId);
    const planned = new Map(existingDevices.map(d => [d.id, d]));
    const touchedDeviceIds = new Set();

    for (const change of changes) {
      if (!isPlainObject(change)) fail('Each device change must be an object.');
      if (!['create', 'update', 'delete'].includes(change.action)) {
        fail('Unknown configuration action. Use create, update or delete.');
      }

      const id = change.action === 'create'
        ? (hasText(change.id) ? change.id.trim() : randomUUID())
        : (hasText(change.id) ? change.id.trim() : null);

      if (!id) fail('Device ID is required for update or delete.');
      if (touchedDeviceIds.has(id)) {
        fail('A device cannot be changed twice in one operation.');
      }
      touchedDeviceIds.add(id);

      const old = planned.get(id);

      if (change.action === 'create') {
        if (old) fail('Duplicate device ID.', 409);
        const values = extractChangeValues(change);
        const normalized = validateAndNormalizeDevice(values, { validColumnIds });
        planned.set(id, {
          ...normalized,
          id,
          project_id: projectId,
          revision: 1,
          created_at: now,
          updated_at: now,
        });
      } else if (change.action === 'delete') {
        if (!old) fail('Device is missing or changed elsewhere. Reload before deleting.', 409);
        if (change.revision !== undefined && change.revision !== null && Number(change.revision) !== old.revision) {
          fail('Device is missing or changed elsewhere. Reload before deleting.', 409);
        }
        planned.delete(id);
      } else if (change.action === 'update') {
        if (!old) fail('Device is missing or changed elsewhere. Reload before editing.', 409);
        if (change.revision !== undefined && change.revision !== null && Number(change.revision) !== old.revision) {
          fail('Device is missing or changed elsewhere. Reload before editing.', 409);
        }
        const patch = extractChangeValues(change);
        const merged = mergeDevicePatch(old, patch);
        const normalized = validateAndNormalizeDevice(merged, { validColumnIds });
        planned.set(id, {
          ...old,
          ...normalized,
          id,
          project_id: projectId,
          revision: old.revision + 1,
          created_at: old.created_at,
          updated_at: now,
        });
      }
    }

    // 3. Validate bus & uniqueness across the complete post-change device set
    validateBus([...planned.values()]);

    // 4. Delete touched devices first to permit atomic name/address swaps, then re-insert
    const deleteDeviceStmt = db.prepare('DELETE FROM ngx_project_device_configs WHERE project_id = ? AND id = ?');
    for (const id of touchedDeviceIds) {
      deleteDeviceStmt.run(projectId, id);
    }

    const insertCustomValStmt = db.prepare(`
      INSERT INTO ngx_device_custom_values (project_id, device_id, column_id, value)
      VALUES (?, ?, ?, ?)
    `);

    for (const id of touchedDeviceIds) {
      const device = planned.get(id);
      if (!device) continue;
      insertDeviceRow(db, device);
      for (const [colId, value] of Object.entries(device.custom_values || {})) {
        insertCustomValStmt.run(projectId, id, colId, value);
      }
    }

    if (touchedDeviceIds.size > 0 || touchedColumnIds.size > 0) {
      db.prepare('UPDATE ngx_builder_projects SET updated_at = ? WHERE id = ?').run(now, projectId);
    }

    const savedDevices = readDeviceList(db, projectId);
    return {
      project_id: projectId,
      devices: savedDevices,
      custom_columns: customColumns,
      incomplete: savedDevices.filter(d => d.configuration_status === 'incomplete').length,
    };
  });
}

function extractConnectionExtrasFromComm(commDevice, baseConnection = {}) {
  const extra = { ...baseConnection };
  if (isPlainObject(commDevice.connection)) {
    Object.assign(extra, commDevice.connection);
  }
  if (isPlainObject(commDevice.driverConfig)) {
    extra.driverConfig = commDevice.driverConfig;
  }
  const extraKeys = [
    'pollMs',
    'staleMs',
    'rack',
    'slot',
    'topic',
    'qos',
    'tls',
    'username',
    'passwordEnv',
    'rawListenAddress',
    'connectionId',
    'catalogProtocolId',
  ];
  for (const key of extraKeys) {
    if (commDevice[key] !== undefined) {
      extra[key] = commDevice[key];
    }
  }
  return extra;
}

/**
 * Insert or update the matching `ngx_project_device_configs` row by `id` (or case-insensitive `device_name`)
 * whenever a device is saved in `P2 · Connectivity / Tags`. Computes `configuration_status` accurately.
 *
 * @param {string} projectId
 * @param {Record<string, unknown>} commDevice
 * @param {Record<string, unknown>} [catalogMeta]
 */
export function upsertDeviceConfigFromComm(projectId, commDevice, catalogMeta = {}) {
  if (!isPlainObject(commDevice)) {
    fail('Communication device payload must be an object.');
  }
  const meta = isPlainObject(catalogMeta) ? catalogMeta : {};

  return runProjectsTransaction(db => {
    requireProjectExists(db, projectId);

    const candidateId = hasText(commDevice.id) ? commDevice.id.trim() : null;
    const candidateName = normalizeOptionalString(
      commDevice.name ?? commDevice.device_name,
      'device_name',
      160,
    );
    if (!candidateName) {
      fail('Communication device requires a device name.');
    }

    let existingRow = null;
    if (candidateId) {
      existingRow = db
        .prepare('SELECT * FROM ngx_project_device_configs WHERE project_id = ? AND id = ?')
        .get(projectId, candidateId);
    }
    if (!existingRow) {
      existingRow = db
        .prepare('SELECT * FROM ngx_project_device_configs WHERE project_id = ? AND lower(device_name) = lower(?)')
        .get(projectId, candidateName);
    }

    const customValuesMap = readCustomValuesMap(db, projectId);
    const commTagMaps = readCommTagMaps(db, projectId);
    const existing = existingRow ? hydrateDeviceRow(existingRow, customValuesMap, commTagMaps) : null;

    const nextProtocol = commDevice.protocol !== undefined
      ? commDevice.protocol
      : (existing?.protocol ?? null);
    const sameProto =
      !existing ||
      existing.protocol === null ||
      canonicalProtocolId(existing.protocol) === canonicalProtocolId(nextProtocol);

    const keepIfSameProto = (incoming, prev) =>
      incoming !== undefined ? incoming : (sameProto ? prev : null);

    const catalogModelId =
      meta.catalogModelId ??
      meta.catalog_model_id ??
      meta.modelId ??
      commDevice.catalog_model_id ??
      commDevice.modelId ??
      existing?.catalog_model_id ??
      null;

    const catalogProfileId =
      meta.catalogProfileId ??
      meta.catalog_profile_id ??
      meta.profileId ??
      commDevice.catalog_profile_id ??
      commDevice.profileId ??
      existing?.catalog_profile_id ??
      null;

    const rawInput = {
      catalog_model_id: catalogModelId,
      catalog_profile_id: catalogProfileId,
      device_name: candidateName,
      device_type:
        meta.deviceType ??
        meta.device_type ??
        commDevice.deviceType ??
        commDevice.device_type ??
        existing?.device_type ??
        null,
      brand:
        meta.brand ??
        meta.brandName ??
        commDevice.brand ??
        existing?.brand ??
        null,
      model:
        meta.model ??
        meta.modelName ??
        commDevice.model ??
        existing?.model ??
        null,
      protocol: nextProtocol,
      protocol_version:
        commDevice.protocolVersion ??
        commDevice.protocol_version ??
        (sameProto ? existing?.protocol_version : null) ??
        null,
      connection: extractConnectionExtrasFromComm(commDevice, sameProto ? (existing?.connection ?? {}) : {}),
      slave_id: keepIfSameProto(commDevice.unitId ?? commDevice.slave_id, existing?.slave_id ?? null),
      baud_rate: keepIfSameProto(commDevice.baudRate ?? commDevice.baud_rate, existing?.baud_rate ?? null),
      parity: keepIfSameProto(commDevice.parity, existing?.parity ?? null),
      stop_bits: keepIfSameProto(commDevice.stopBits ?? commDevice.stop_bits, existing?.stop_bits ?? null),
      data_bits: keepIfSameProto(commDevice.dataBits ?? commDevice.data_bits, existing?.data_bits ?? null),
      com_port: keepIfSameProto(commDevice.serialPath ?? commDevice.com_port, existing?.com_port ?? null),
      device_host: keepIfSameProto(commDevice.host ?? commDevice.device_host, existing?.device_host ?? null),
      port: keepIfSameProto(commDevice.port, existing?.port ?? null),
      enabled: commDevice.enabled !== undefined ? Boolean(commDevice.enabled) : (existing ? existing.enabled : true),
      response_timeout_ms:
        commDevice.timeoutMs ??
        commDevice.response_timeout_ms ??
        existing?.response_timeout_ms ??
        null,
      inter_request_gap_ms:
        commDevice.interRequestGapMs ??
        commDevice.inter_request_gap_ms ??
        existing?.inter_request_gap_ms ??
        null,
      read_retries:
        commDevice.readRetries ??
        commDevice.read_retries ??
        existing?.read_retries ??
        null,
      backoff_ms:
        commDevice.backoffMs ??
        commDevice.backoff_ms ??
        existing?.backoff_ms ??
        null,
      custom_values: existing?.custom_values ?? {},
    };

    const validColumnIds = new Set(readCustomColumns(db, projectId).map(c => c.id));
    const normalized = validateAndNormalizeDevice(rawInput, { validColumnIds });

    const targetId = existing?.id || candidateId || randomUUID();
    const now = nowIso();
    const nextRevision = (existing?.revision || 0) + 1;

    // Validate bus consistency against sibling devices
    const siblings = readDeviceList(db, projectId).filter(d => d.id !== targetId);
    const plannedRecord = {
      ...normalized,
      id: targetId,
      project_id: projectId,
      revision: nextRevision,
      created_at: existing?.created_at || now,
      updated_at: now,
    };
    validateBus([...siblings, plannedRecord]);

    try {
      if (existing) {
        db.prepare(`
          UPDATE ngx_project_device_configs
          SET
            catalog_model_id = ?,
            catalog_profile_id = ?,
            device_name = ?,
            device_type = ?,
            brand = ?,
            model = ?,
            protocol = ?,
            protocol_version = ?,
            connection_json = ?,
            slave_id = ?,
            baud_rate = ?,
            parity = ?,
            stop_bits = ?,
            data_bits = ?,
            com_port = ?,
            device_host = ?,
            port = ?,
            enabled = ?,
            response_timeout_ms = ?,
            inter_request_gap_ms = ?,
            read_retries = ?,
            backoff_ms = ?,
            configuration_status = ?,
            revision = ?,
            updated_at = ?
          WHERE project_id = ? AND id = ?
        `).run(
          plannedRecord.catalog_model_id,
          plannedRecord.catalog_profile_id,
          plannedRecord.device_name,
          plannedRecord.device_type,
          plannedRecord.brand,
          plannedRecord.model,
          plannedRecord.protocol,
          plannedRecord.protocol_version,
          plannedRecord.connection_json,
          plannedRecord.slave_id,
          plannedRecord.baud_rate,
          plannedRecord.parity,
          plannedRecord.stop_bits,
          plannedRecord.data_bits,
          plannedRecord.com_port,
          plannedRecord.device_host,
          plannedRecord.port,
          plannedRecord.enabled ? 1 : 0,
          plannedRecord.response_timeout_ms,
          plannedRecord.inter_request_gap_ms,
          plannedRecord.read_retries,
          plannedRecord.backoff_ms,
          plannedRecord.configuration_status,
          plannedRecord.revision,
          plannedRecord.updated_at,
          projectId,
          targetId,
        );
      } else {
        insertDeviceRow(db, plannedRecord);
      }
    } catch (err) {
      if (String(err?.message || '').includes('UNIQUE constraint failed')) {
        fail(`Duplicate device name "${plannedRecord.device_name}" in this project.`, 409);
      }
      throw err;
    }

    db.prepare('UPDATE ngx_builder_projects SET updated_at = ? WHERE id = ?').run(now, projectId);

    const savedRow = db
      .prepare('SELECT * FROM ngx_project_device_configs WHERE project_id = ? AND id = ?')
      .get(projectId, targetId);
    const updatedCustomValuesMap = readCustomValuesMap(db, projectId);
    const updatedCommTagMaps = readCommTagMaps(db, projectId);
    return hydrateDeviceRow(savedRow, updatedCustomValuesMap, updatedCommTagMaps);
  });
}

/**
 * Delete a single device configuration row by ID (cascades to custom values).
 *
 * @param {string} projectId
 * @param {string} deviceId
 */
export function deleteDeviceConfigById(projectId, deviceId) {
  if (typeof deviceId !== 'string' || !deviceId.trim()) {
    fail('Device ID is required.', 400);
  }

  return runProjectsTransaction(db => {
    requireProjectExists(db, projectId);
    const result = db
      .prepare('DELETE FROM ngx_project_device_configs WHERE project_id = ? AND id = ?')
      .run(projectId, deviceId.trim());

    if (result.changes > 0) {
      db.prepare('UPDATE ngx_builder_projects SET updated_at = ? WHERE id = ?').run(nowIso(), projectId);
    }

    return {
      ok: true,
      deleted: result.changes > 0,
      id: deviceId.trim(),
    };
  });
}
