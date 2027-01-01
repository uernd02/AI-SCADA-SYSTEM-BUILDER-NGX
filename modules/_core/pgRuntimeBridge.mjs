// Clean PostgreSQL 16 + TimescaleDB Runtime Bridge Adapter for MERGE AI SCADA.
// Connects `modules/_core/registry.mjs` and standalone `runtime-server.mjs` to
// `modules/runtime-pg` (`createPgRunnableRuntime`) without cross-module coupling.
//
// Features:
// - Hardened pure Node.js `.env` loader (BOM strip, prototype guard, quoted # comments, single-pass escapes)
// - Deterministic RFC 4122 UUIDv5-style project/device/grant/alarm-rule UUID mapping across restarts
// - Atomic, diff-based topology sync (`core_projects`, `core_devices` + restore-on-recreate + endpoints,
//   `core_tags` + bindings, batched UNNEST `core_feature_tag_access` with stale-row pruning,
//   `alarm_rules` sync from config + SQLite, and dynamic `Plant Default` historian policy updates)
// - Live `tagBus` frame -> `pgRuntime.ingestLiveTick` respecting historian tag scope/overrides,
//   zero synthetic timestamps on disconnected/null-ts tags, per-device `hist_quality_gaps` outage tracking,
//   and bounded periodic background rollup aggregation (`hist_rollups_1m/1h/1d`)
// - Live `tagBus` audit -> `pgRuntime.emitAudit` (`OK | DENIED | ERROR`)
// - Live ISA-18.2 alarm rule & transition sync (`syncAlarmRulesToPg`, `syncAlarmEventToPg`)
// - Blast-radius isolation & minimal safe status output (zero secret/path/version leakage)

import crypto from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { NUMERIC_DATA_TYPES, normalizeAskAiDbEngine } from './moduleContracts.mjs';
import { formatAddressDisplay } from './tagBus.mjs';

const CORE_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_MODULES_DIR = path.resolve(CORE_DIR, '..');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FORBIDDEN_ENV_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const MERGE_TO_PG_MODULE_MAP = Object.freeze({
  'real-time-overview': 'mod_realtime',
  historian: 'mod_historian',
  trends: 'mod_trends',
  alarms: 'mod_alarms',
  'event-log': 'mod_events',
  scheduler: 'mod_scheduler',
  recipes: 'mod_recipes',
  reports: 'mod_reports',
  'ask-ai': 'mod_ngx_ai',
  redundancy: 'mod_redundancy',
  'design-studio': 'mod_design',
});

const VALID_OPTIONAL_PG_MODULES = Object.freeze(new Set([
  'mod_realtime',
  'mod_historian',
  'mod_trends',
  'mod_alarms',
  'mod_events',
  'mod_auth',
  'mod_design',
  'mod_recipes',
  'mod_scheduler',
  'mod_reports',
  'mod_ngx_ai',
  'mod_integrations',
  'mod_redundancy',
]));

const SERIAL_PROTOCOLS = new Set(['modbus-rtu', 'modbus-ascii', 'bacnet-mstp', 'dnp3-serial', 'modbus-rtu-rs485']);
const BROKER_PROTOCOLS = new Set(['mqtt', 'opc-ua', 'opc-ua-native']);
const MODBUS_AREAS = new Set(['coil', 'discrete', 'input', 'holding']);
const VALID_PARITIES = new Set(['none', 'even', 'odd']);

const OPCUA_QUALITY_CODES = Object.freeze({
  GOOD: 0,
  UNCERTAIN: 1073741824,
  BAD_COMM_FAILURE: -2147483647,
  BAD_NOT_CONNECTED: -2147483644,
});

const ROLLUP_INTERVAL_MS = 60_000;

function parseDotEnvValue(rawVal) {
  const s = String(rawVal || '').trim();
  if (!s) return '';

  if (s.startsWith('"')) {
    // Parse double-quoted string respecting escaped quotes and ignoring trailing `# comment`
    let i = 1;
    let body = '';
    while (i < s.length) {
      const ch = s[i];
      if (ch === '\\' && i + 1 < s.length) {
        body += ch + s[i + 1];
        i += 2;
        continue;
      }
      if (ch === '"') {
        break;
      }
      body += ch;
      i += 1;
    }
    return body.replace(/\\([nrt"\\])/g, (_m, esc) => {
      if (esc === 'n') return '\n';
      if (esc === 'r') return '\r';
      if (esc === 't') return '\t';
      return esc;
    });
  }

  if (s.startsWith("'")) {
    const closeIdx = s.indexOf("'", 1);
    return closeIdx >= 1 ? s.slice(1, closeIdx) : s.slice(1);
  }

  // Unquoted value: strip inline ` # comment`
  const commentMatch = s.match(/\s+#/);
  return commentMatch ? s.slice(0, commentMatch.index).trim() : s;
}

/**
 * Hardened pure Node.js `.env` file parser.
 * - Strips UTF-8 BOM
 * - Blocks prototype-pollution keys (`__proto__`, `constructor`, `prototype`)
 * - Uses `Object.prototype.hasOwnProperty.call` so existing env vars are never overridden by default
 * - Properly handles quoted values followed by `# comments` and single-pass escape decoding
 *
 * @param {string} envFilePath
 * @param {{ override?: boolean, targetEnv?: Record<string, string | undefined> }} [options]
 * @returns {{ loaded: boolean, path: string, keys: string[] }}
 */
export function loadDotEnvFile(envFilePath, { override = false, targetEnv = process.env } = {}) {
  const absPath = path.resolve(String(envFilePath || '.env'));
  if (!existsSync(absPath)) {
    return { loaded: false, path: absPath, keys: [] };
  }

  let content;
  try {
    content = readFileSync(absPath, 'utf8');
  } catch {
    return { loaded: false, path: absPath, keys: [] };
  }

  if (content.charCodeAt(0) === 0xfeff) {
    content = content.slice(1);
  }

  const keys = [];
  const lines = content.split(/\r?\n/);

  for (const rawLine of lines) {
    let line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('export ')) {
      line = line.slice('export '.length).trim();
    }

    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;

    const key = line.slice(0, eqIdx).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || FORBIDDEN_ENV_KEYS.has(key)) continue;

    const value = parseDotEnvValue(line.slice(eqIdx + 1));

    const hasExisting = Object.prototype.hasOwnProperty.call(targetEnv, key);
    const existing = hasExisting ? targetEnv[key] : undefined;
    if (override || !hasExisting || existing === undefined || existing === '') {
      targetEnv[key] = value;
      keys.push(key);
    }
  }

  return { loaded: true, path: absPath, keys };
}

/**
 * Determine whether PostgreSQL runtime mode is explicitly configured.
 *
 * @param {{ pgConfig?: Record<string, any> | null, env?: Record<string, string | undefined> }} [options]
 * @returns {boolean}
 */
export function isPgRuntimeConfigured({ pgConfig = null, env = process.env } = {}) {
  if (pgConfig && typeof pgConfig === 'object' && Object.keys(pgConfig).length > 0) {
    return true;
  }
  const srcEnv = env && typeof env === 'object' ? env : process.env;
  const engine = String(srcEnv.RUNTIME_DB_ENGINE || '').trim().toLowerCase();
  if (engine === 'sqlite') return false;
  if (engine === 'postgres' || engine === 'postgresql' || engine === 'pg') {
    return true;
  }
  if (String(srcEnv.PGDATABASE || srcEnv.DB_NAME || '').trim().length > 0) {
    return true;
  }
  return false;
}

/**
 * Derive a 100% deterministic RFC 4122 UUIDv5-style identifier from any raw ID string.
 * If `rawId` is already a valid UUID, returns it lowercased unchanged.
 *
 * @param {string} rawId
 * @param {string} [namespace='merge-scada-project']
 * @returns {string}
 */
export function toDeterministicUuid(rawId, namespace = 'merge-scada-project') {
  const clean = String(rawId || '').trim();
  if (UUID_RE.test(clean)) {
    return clean.toLowerCase();
  }
  const digest = crypto
    .createHash('sha256')
    .update(`${namespace}:${clean || 'default'}`, 'utf8')
    .digest();
  const bytes = Buffer.from(digest.subarray(0, 16));
  bytes[6] = (bytes[6] & 0x0f) | 0x50; // version 5
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // RFC 4122 variant
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Map MERGE featureConfig enabled modules (+ optional enterprise flags) to `runtime-pg` module keys.
 * Uses `featureConfig.modules` as the single source of truth.
 *
 * @param {Record<string, any> | null | undefined} featureConfig
 * @param {{
 *   hasDesignScene?: boolean,
 *   extraPgModules?: string[],
 *   migrationsRoot?: string | null,
 * }} [options]
 * @returns {string[]}
 */
export function mapMergeModulesToPgModules(
  featureConfig = {},
  { hasDesignScene = false, extraPgModules = [], migrationsRoot = null } = {},
) {
  const enabledSet = new Set();
  const modFlags =
    featureConfig && typeof featureConfig === 'object' && featureConfig.modules && typeof featureConfig.modules === 'object'
      ? featureConfig.modules
      : {};

  for (const [mergeId, pgKey] of Object.entries(MERGE_TO_PG_MODULE_MAP)) {
    if (modFlags[mergeId] === true) {
      if (mergeId === 'ask-ai') {
        const askAiEngine = normalizeAskAiDbEngine(
          featureConfig?.askAi?.dbEngine ?? featureConfig?.askAi?.databaseEngine,
          'sqlite',
        );
        if (askAiEngine !== 'postgres') continue;
      }
      enabledSet.add(pgKey);
    }
  }

  if (hasDesignScene === true) {
    enabledSet.add('mod_design');
  }

  const askAiExplicitlySqlite =
    modFlags['ask-ai'] === true &&
    normalizeAskAiDbEngine(
      featureConfig?.askAi?.dbEngine ?? featureConfig?.askAi?.databaseEngine,
      'sqlite',
    ) === 'sqlite';

  const configCandidateLists = [
    featureConfig?.enterpriseModules,
    featureConfig?.pgModules,
  ];
  for (const list of configCandidateLists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const key = String(item || '').trim();
      if (key === 'mod_ngx_ai' && askAiExplicitlySqlite) continue;
      if (VALID_OPTIONAL_PG_MODULES.has(key)) {
        enabledSet.add(key);
      }
    }
  }
  if (Array.isArray(extraPgModules)) {
    for (const item of extraPgModules) {
      const key = String(item || '').trim();
      if (VALID_OPTIONAL_PG_MODULES.has(key)) {
        enabledSet.add(key);
      }
    }
  }

  let result = [...enabledSet];
  if (migrationsRoot && existsSync(migrationsRoot)) {
    result = result.filter((modKey) => existsSync(path.join(migrationsRoot, modKey)));
  }

  return result;
}

/**
 * Convert MERGE TagBus quality labels to PostgreSQL INT32-safe OPC-UA status codes.
 *
 * @param {string | null | undefined} quality
 * @returns {number}
 */
export function qualityToOpcUaStatusCode(quality) {
  const q = String(quality || '').trim().toUpperCase();
  if (q === 'GOOD') return OPCUA_QUALITY_CODES.GOOD;
  if (q === 'UNCERTAIN' || q === 'STALE') return OPCUA_QUALITY_CODES.UNCERTAIN;
  if (q === 'DISCONNECTED') return OPCUA_QUALITY_CODES.BAD_NOT_CONNECTED;
  return OPCUA_QUALITY_CODES.BAD_COMM_FAILURE;
}

function clampInt(raw, min, max, fallback) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  const i = Math.trunc(n);
  if (i < min) return min;
  if (i > max) return max;
  return i;
}

function normalizeAccessMode(mapping) {
  const raw = String(mapping?.access || '').trim().toLowerCase();
  if (raw === 'read-write' || raw === 'read_write' || raw === 'readwrite') return 'read_write';
  if (raw === 'write') return 'write';
  if (mapping?.writeEnabled === true) return 'read_write';
  return 'read';
}

function normalizeAuditResult(raw) {
  const s = String(raw || 'OK').trim().toUpperCase();
  if (s === 'OK' || s === 'SUCCESS' || s === 'PASSED') return 'OK';
  if (s === 'DENIED' || s === 'REFUSED' || s === 'FORBIDDEN' || s === 'UNAUTHORIZED') return 'DENIED';
  return 'ERROR';
}

function normalizeAlarmOperator(rawOp) {
  const s = String(rawOp || '>').trim().toLowerCase();
  if (s === '>' || s === 'gt') return 'gt';
  if (s === '>=' || s === 'gte') return 'gte';
  if (s === '<' || s === 'lt') return 'lt';
  if (s === '<=' || s === 'lte') return 'lte';
  if (s === '==' || s === '=' || s === 'eq') return 'eq';
  if (s === '!=' || s === '<>' || s === 'neq') return 'neq';
  return 'gt';
}

function normalizeAlarmPriority(raw) {
  const s = String(raw || 'MEDIUM').trim().toUpperCase();
  if (s === 'CRITICAL' || s === 'CRIT') return 'CRITICAL';
  if (s === 'HIGH') return 'HIGH';
  if (s === 'LOW' || s === 'DIAGNOSTIC') return 'LOW';
  return 'MEDIUM';
}

function normalizeDeviceForPg(pgProjectId, dev) {
  const rawDevId = String(dev?.id || dev?.name || 'device').trim();
  const pgDeviceId = toDeterministicUuid(`${pgProjectId}:device:${rawDevId}`, 'merge-scada-device');
  const protocolCode = String(dev?.protocol || 'modbus-tcp').trim() || 'modbus-tcp';
  const protoLower = protocolCode.toLowerCase();
  const displayName = String(dev?.name || rawDevId).trim().slice(0, 160) || rawDevId;
  const deviceKey = rawDevId.slice(0, 100);

  let transportKind = 'tcp';
  let endpoint = null;
  let configStatus = 'incomplete';

  if (SERIAL_PROTOCOLS.has(protoLower)) {
    transportKind = 'serial';
    const comPort = String(dev?.serialPath || dev?.comPort || '').trim();
    const baudRate = clampInt(dev?.baudRate, 300, 4000000, 9600);
    const dataBits = Number(dev?.dataBits) === 7 ? 7 : 8;
    const rawParity = String(dev?.parity || 'none').trim().toLowerCase();
    const parity = VALID_PARITIES.has(rawParity) ? rawParity : 'none';
    const stopBits = Number(dev?.stopBits) === 2 ? 2 : 1;
    const slaveId = clampInt(dev?.unitId ?? dev?.slaveId, 1, 247, 1);
    const interRequestGapMs = clampInt(dev?.interRequestGapMs, 0, 60000, 20);
    configStatus = comPort ? 'complete' : 'incomplete';
    endpoint = {
      comPort: comPort || 'COM1',
      baudRate,
      dataBits,
      parity,
      stopBits,
      slaveId,
      interRequestGapMs,
    };
  } else if (BROKER_PROTOCOLS.has(protoLower)) {
    transportKind = 'broker';
    const defaultPort = protoLower === 'mqtt' ? 1883 : 4840;
    const scheme = protoLower === 'mqtt' ? 'mqtt' : 'opc.tcp';
    const explicitUrl = String(dev?.brokerUrl || dev?.endpointUrl || '').trim();
    const rawHost = String(dev?.host || '').trim();
    const endpointUrl =
      explicitUrl ||
      (rawHost ? `${scheme}://${rawHost}:${clampInt(dev?.port, 1, 65535, defaultPort)}` : '');
    configStatus = endpointUrl ? 'complete' : 'incomplete';
    endpoint = {
      endpointUrl: endpointUrl || `${scheme}://127.0.0.1:${defaultPort}`,
      authMode: String(dev?.authMode || 'anonymous').trim().slice(0, 30) || 'anonymous',
      clientId: dev?.clientId ? String(dev.clientId).trim().slice(0, 120) : null,
      transportOptionsJson: {},
    };
  } else if (protoLower === 'ethercat') {
    transportKind = 'native';
    configStatus = 'complete';
    endpoint = null;
  } else {
    transportKind = 'tcp';
    const host = String(dev?.host || '').trim();
    const port = clampInt(dev?.port, 1, 65535, 502);
    const unitId = Number.isInteger(Number(dev?.unitId)) ? Number(dev.unitId) : null;
    const timeoutMs = clampInt(dev?.timeoutMs, 100, 120000, 2000);
    const retries = clampInt(dev?.retries, 0, 20, 2);
    const backoffMs = clampInt(dev?.backoffMs, 0, 60000, 250);
    configStatus = host ? 'complete' : 'incomplete';
    endpoint = {
      host: host || '127.0.0.1',
      port,
      unitId,
      timeoutMs,
      retries,
      backoffMs,
    };
  }

  return {
    rawDevId,
    pgDeviceId,
    payload: {
      id: pgDeviceId,
      projectId: pgProjectId,
      deviceKey,
      displayName,
      deviceType: dev?.deviceType ? String(dev.deviceType).trim().slice(0, 60) : null,
      brand: dev?.brand ? String(dev.brand).trim().slice(0, 100) : null,
      model: dev?.model ? String(dev.model).trim().slice(0, 120) : null,
      protocolCode: protocolCode.slice(0, 60),
      transportKind,
      enabled: dev?.enabled !== false,
      configStatus,
      endpoint,
    },
  };
}

function deviceEqualsExisting(existing, target) {
  if (!existing || existing.deletedAtMs !== null) return false;
  if (
    existing.deviceKey !== target.deviceKey ||
    existing.displayName !== target.displayName ||
    (existing.deviceType ?? null) !== (target.deviceType ?? null) ||
    (existing.brand ?? null) !== (target.brand ?? null) ||
    (existing.model ?? null) !== (target.model ?? null) ||
    existing.protocolCode !== target.protocolCode ||
    existing.transportKind !== target.transportKind ||
    Boolean(existing.enabled) !== Boolean(target.enabled) ||
    existing.configStatus !== target.configStatus
  ) {
    return false;
  }
  const exEp = existing.endpoint || null;
  const tgEp = target.endpoint || null;
  if (!exEp && !tgEp) return true;
  if (!exEp || !tgEp) return false;
  if (target.transportKind === 'tcp') {
    return (
      exEp.host === tgEp.host &&
      Number(exEp.port) === Number(tgEp.port) &&
      (exEp.unitId ?? null) === (tgEp.unitId ?? null) &&
      Number(exEp.timeoutMs) === Number(tgEp.timeoutMs) &&
      Number(exEp.retries) === Number(tgEp.retries) &&
      Number(exEp.backoffMs) === Number(tgEp.backoffMs)
    );
  }
  if (target.transportKind === 'serial') {
    return (
      exEp.comPort === tgEp.comPort &&
      Number(exEp.baudRate) === Number(tgEp.baudRate) &&
      Number(exEp.dataBits) === Number(tgEp.dataBits) &&
      exEp.parity === tgEp.parity &&
      Number(exEp.stopBits) === Number(tgEp.stopBits) &&
      Number(exEp.slaveId) === Number(tgEp.slaveId) &&
      Number(exEp.interRequestGapMs) === Number(tgEp.interRequestGapMs)
    );
  }
  if (target.transportKind === 'broker') {
    return (
      exEp.endpointUrl === tgEp.endpointUrl &&
      exEp.authMode === tgEp.authMode &&
      (exEp.clientId ?? null) === (tgEp.clientId ?? null)
    );
  }
  return true;
}

function normalizeTagForPg(pgProjectId, pgDeviceId, device, mapping) {
  const tagKey = String(mapping?.tag || '').trim().slice(0, 160);
  const displayName = String(mapping?.displayName || mapping?.name || tagKey).trim().slice(0, 180) || tagKey;
  const dataType = String(mapping?.type || mapping?.dataType || 'float64').trim().toLowerCase().slice(0, 24) || 'float64';
  const unit = mapping?.unit !== undefined && mapping?.unit !== null && String(mapping.unit).trim()
    ? String(mapping.unit).trim().slice(0, 40)
    : null;
  const accessMode = normalizeAccessMode(mapping);
  const scale = Number.isFinite(Number(mapping?.scale)) ? Number(mapping.scale) : 1.0;
  const offsetVal = Number.isFinite(Number(mapping?.offset)) ? Number(mapping.offset) : 0.0;

  let writeMin =
    mapping?.writeMin !== undefined && mapping?.writeMin !== null && mapping?.writeMin !== '' && Number.isFinite(Number(mapping.writeMin))
      ? Number(mapping.writeMin)
      : null;
  let writeMax =
    mapping?.writeMax !== undefined && mapping?.writeMax !== null && mapping?.writeMax !== '' && Number.isFinite(Number(mapping.writeMax))
      ? Number(mapping.writeMax)
      : null;
  if (writeMin !== null && writeMax !== null && writeMin > writeMax) {
    writeMin = null;
    writeMax = null;
  }

  const pollMs = clampInt(mapping?.pollMs ?? device?.pollMs, 100, 3600000, 1000);
  const enabled = mapping?.enabled !== false;

  const protocolCode = String(device?.protocol || 'generic').trim().slice(0, 60) || 'generic';
  const rawAddrExpr = formatAddressDisplay(device, mapping) || String(mapping?.address ?? mapping?.path ?? tagKey);
  const addressExpr = String(rawAddrExpr).trim().slice(0, 240) || tagKey;
  const rawByteOrder = String(mapping?.byteOrder || 'big_endian').trim().slice(0, 20) || 'big_endian';
  const wordSwap = rawByteOrder.toUpperCase() === 'CDAB' || rawByteOrder.toUpperCase() === 'DCBA';
  const driverFieldsJson =
    mapping?.driverFields && typeof mapping.driverFields === 'object' && !Array.isArray(mapping.driverFields)
      ? mapping.driverFields
      : {};

  let modbusBinding = null;
  if (protocolCode.toLowerCase().startsWith('modbus')) {
    const rawArea = String(mapping?.area || driverFieldsJson.area || 'holding').trim().toLowerCase();
    const rawWire = mapping?.address ?? driverFieldsJson.address;
    const wireAddr = Number(rawWire);
    if (MODBUS_AREAS.has(rawArea) && Number.isInteger(wireAddr) && wireAddr >= 0) {
      const bitOffsetRaw = mapping?.bitOffset ?? driverFieldsJson.bitOffset;
      const bitOffset =
        bitOffsetRaw !== undefined && bitOffsetRaw !== null && Number.isInteger(Number(bitOffsetRaw)) && Number(bitOffsetRaw) >= 0 && Number(bitOffsetRaw) <= 15
          ? Number(bitOffsetRaw)
          : null;
      modbusBinding = {
        memoryArea: rawArea,
        wireAddress: wireAddr,
        readFc: Number.isInteger(Number(mapping?.readFunctionCode)) ? Number(mapping.readFunctionCode) : null,
        writeFc: Number.isInteger(Number(mapping?.writeFunctionCode)) ? Number(mapping.writeFunctionCode) : null,
        bitOffset,
      };
    }
  }

  return {
    projectId: pgProjectId,
    deviceId: pgDeviceId,
    tagKey,
    displayName,
    dataType,
    unit,
    accessMode,
    scale,
    offsetVal,
    writeMin,
    writeMax,
    pollMs,
    enabled,
    protocolBinding: {
      protocolCode,
      addressExpr,
      byteOrder: rawByteOrder,
      wordSwap,
      driverFieldsJson,
    },
    ...(modbusBinding ? { modbusBinding } : {}),
  };
}

function tagEqualsExisting(existing, target) {
  if (!existing || existing.deletedAtMs !== null) return false;
  if (
    existing.deviceId !== target.deviceId ||
    existing.tagKey !== target.tagKey ||
    existing.displayName !== target.displayName ||
    existing.dataType !== target.dataType ||
    (existing.unit ?? null) !== (target.unit ?? null) ||
    existing.accessMode !== target.accessMode ||
    Number(existing.scale) !== Number(target.scale) ||
    Number(existing.offsetVal) !== Number(target.offsetVal) ||
    (existing.writeMin ?? null) !== (target.writeMin ?? null) ||
    (existing.writeMax ?? null) !== (target.writeMax ?? null) ||
    Number(existing.pollMs) !== Number(target.pollMs) ||
    Boolean(existing.enabled) !== Boolean(target.enabled)
  ) {
    return false;
  }
  const exPb = existing.protocolBinding;
  const tgPb = target.protocolBinding;
  if (!exPb || !tgPb) return false;
  if (
    exPb.protocolCode !== tgPb.protocolCode ||
    exPb.addressExpr !== tgPb.addressExpr ||
    exPb.byteOrder !== tgPb.byteOrder ||
    Boolean(exPb.wordSwap) !== Boolean(tgPb.wordSwap)
  ) {
    return false;
  }
  const exMb = existing.modbusBinding || null;
  const tgMb = target.modbusBinding || null;
  if (!exMb && !tgMb) return true;
  if (!exMb || !tgMb) return false;
  return (
    exMb.memoryArea === tgMb.memoryArea &&
    Number(exMb.wireAddress) === Number(tgMb.wireAddress) &&
    (exMb.readFc ?? null) === (tgMb.readFc ?? null) &&
    (exMb.writeFc ?? null) === (tgMb.writeFc ?? null) &&
    (exMb.bitOffset ?? null) === (tgMb.bitOffset ?? null)
  );
}

function toValueParts(val) {
  if (val === null || val === undefined) {
    return { valueNum: null, valueText: null };
  }
  if (typeof val === 'boolean') {
    return { valueNum: val ? 1 : 0, valueText: val ? 'true' : 'false' };
  }
  if (typeof val === 'number') {
    return { valueNum: Number.isFinite(val) ? val : null, valueText: String(val) };
  }
  const str = String(val);
  const parsed = str.trim() !== '' ? Number(str) : NaN;
  return {
    valueNum: Number.isFinite(parsed) ? parsed : null,
    valueText: str,
  };
}

function readSqliteAlarmRules(runtimeDb, rawProjectId) {
  const db = runtimeDb?.db;
  if (!db) return [];
  try {
    const tbl = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'ngx_mod_alarm_rules'")
      .get();
    if (!tbl) return [];
    const rows = db
      .prepare('SELECT * FROM ngx_mod_alarm_rules WHERE project_id = ?')
      .all(rawProjectId);
    return rows.map((r) => {
      let threshold = null;
      try {
        threshold = JSON.parse(r.threshold_json);
      } catch {
        threshold = r.threshold_json;
      }
      return {
        id: String(r.id),
        name: String(r.name),
        tag: String(r.tag_name),
        tagName: String(r.tag_name),
        operator: String(r.operator || '>'),
        threshold,
        priority: String(r.severity || 'MEDIUM').toUpperCase(),
        deadband: Number(r.deadband || 0),
        delayMs: Math.round(Number(r.delay_seconds || 0) * 1000),
        acknowledgeRequired: r.acknowledge_required !== 0,
        enabled: r.enabled === 1,
      };
    });
  } catch {
    return [];
  }
}

/**
 * Initialize the PostgreSQL 16 + TimescaleDB runtime bridge if PG is configured.
 * Returns `null` cleanly when PG is not configured (or on graceful fallback).
 */
export async function initPgRuntimeBridge({
  pgRuntime: injectedPgRuntime = null,
  pgConfig = null,
  envFilePath = null,
  env = process.env,
  runtimeDb = null,
  runtimeProjectId = null,
  projectMeta = null,
  featureConfig = null,
  commConfig = null,
  getProjectComm = null,
  entitlementStore = null,
  tagBus = null,
  hasDesignScene = false,
  extraPgModules = [],
  pgRequired = undefined,
  modulesDir = null,
  flushIntervalMs = 500,
  auditFlushIntervalMs = 150,
  rollupIntervalMs = ROLLUP_INTERVAL_MS,
} = {}) {
  const targetEnv = env && typeof env === 'object' ? env : process.env;
  if (envFilePath) {
    loadDotEnvFile(envFilePath, { override: false, targetEnv });
  }

  const required =
    pgRequired === true ||
    String(targetEnv.RUNTIME_PG_REQUIRED || '').trim().toLowerCase() === 'true';

  if (!injectedPgRuntime && !isPgRuntimeConfigured({ pgConfig, env: targetEnv })) {
    return null;
  }

  const resolvedModulesDir = modulesDir ? path.resolve(modulesDir) : DEFAULT_MODULES_DIR;
  const runtimePgEntry = path.join(resolvedModulesDir, 'runtime-pg', 'index.mjs');
  const migrationsRoot = path.join(resolvedModulesDir, 'runtime-pg', 'migrations');

  const rawProjectId = String(
    runtimeProjectId || projectMeta?.id || injectedPgRuntime?.projectId || 'runtime-project',
  ).trim();
  const pgProjectId = injectedPgRuntime?.projectId || toDeterministicUuid(rawProjectId, 'merge-scada-project');
  const projectName = String(projectMeta?.name || 'MERGE Runnable Project').trim().slice(0, 160) || 'MERGE Runnable Project';
  const projectSlug = String(projectMeta?.slug || rawProjectId)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 72) || pgProjectId.slice(0, 32);
  const timezone = String(featureConfig?.reports?.timezone || projectMeta?.timezone || 'UTC').trim() || 'UTC';

  const enabledPgModules = mapMergeModulesToPgModules(featureConfig, {
    hasDesignScene,
    extraPgModules,
    migrationsRoot: existsSync(migrationsRoot) ? migrationsRoot : null,
  });

  let pgRuntime = injectedPgRuntime;
  let ownsRuntime = false;

  if (!pgRuntime) {
    if (!existsSync(runtimePgEntry)) {
      const msg = `PostgreSQL runtime requested, but ${runtimePgEntry} is not installed.`;
      if (required) throw new Error(msg);
      console.warn(`[PG RUNTIME BRIDGE] ${msg} Falling back to SQLite runtimeDb.`);
      return null;
    }

    try {
      const pgMod = await import(pathToFileURL(runtimePgEntry).href);
      const effectivePgConfig = pgConfig
        ? { ...pgConfig, env: targetEnv }
        : { env: targetEnv };

      pgRuntime = await pgMod.createPgRunnableRuntime({
        pgConfig: effectivePgConfig,
        projectId: pgProjectId,
        projectSlug,
        projectName,
        timezone,
        enabledModules: enabledPgModules,
        flushIntervalMs,
        auditFlushIntervalMs,
        ...(existsSync(migrationsRoot) ? { migrationsRoot } : {}),
      });
      ownsRuntime = true;
    } catch (err) {
      const reason = String(err?.message || err || 'Unknown PostgreSQL error');
      if (required) {
        throw err;
      }
      console.warn(
        `[PG RUNTIME BRIDGE] PostgreSQL initialization failed (${reason}). Falling back to SQLite runtimeDb. Set RUNTIME_PG_REQUIRED=true to fail fast.`,
      );
      return null;
    }
  }

  /** @type {Map<string, string>} raw MERGE device id -> PG UUID (swapped atomically) */
  let deviceUuidByMergeId = new Map();
  /** @type {Map<string, number>} tagKey -> PG numeric tag_id (swapped atomically) */
  let tagIdByTagKey = new Map();
  /** @type {Map<string, { tagId: number, enabled: boolean, accessMode: string, dataType: string }>} */
  let tagMetaByKey = new Map();
  /** @type {Map<string, string>} MERGE rule id -> PG UUID */
  const alarmRuleUuidByKey = new Map();
  /** @type {Map<string, number>} tagKey -> last ingested sourceTsMs for stale dedup */
  const lastStaleTsByTag = new Map();
  /** @type {Map<string, boolean>} rawDeviceId -> whether device is currently in an open COMM_LOST gap */
  const openGapByDeviceId = new Map();

  let activeFeatureConfig = featureConfig || {};
  let syncQueue = Promise.resolve();
  let closed = false;
  let rollupTimer = null;
  let rollupInProgress = false;
  let redundancyPolicy = null;

  function setRedundancyPolicy(policy) {
    redundancyPolicy = policy || null;
  }

  function isStandbyBackgroundSuppressed(projectId = rawProjectId) {
    return Boolean(
      redundancyPolicy &&
      redundancyPolicy.isEnabled?.() &&
      typeof redundancyPolicy.shouldRunBackgroundTasks === 'function' &&
      !redundancyPolicy.shouldRunBackgroundTasks(projectId),
    );
  }

  function isDeviceOwnedForPg(projectId = rawProjectId, deviceId = null) {
    if (!redundancyPolicy || !redundancyPolicy.isEnabled?.()) return true;
    if (deviceId && typeof redundancyPolicy.isDeviceOwned === 'function') {
      return Boolean(redundancyPolicy.isDeviceOwned(projectId, deviceId));
    }
    return !isStandbyBackgroundSuppressed(projectId);
  }

  function spoolFailedPgRecord(record) {
    if (
      redundancyPolicy &&
      (redundancyPolicy.isEnabled === undefined || redundancyPolicy.isEnabled?.()) &&
      typeof redundancyPolicy.enqueueSpoolRecord === 'function'
    ) {
      Promise.resolve(redundancyPolicy.enqueueSpoolRecord(record)).catch(() => {});
    }
  }

  function enqueueSync(fn) {
    const next = syncQueue.then(fn, fn);
    syncQueue = next.catch(() => {});
    return next;
  }

  function resolveCurrentComm(overrideComm = null) {
    if (overrideComm && typeof overrideComm === 'object') {
      return {
        devices: Array.isArray(overrideComm.devices) ? overrideComm.devices : [],
        mappings: Array.isArray(overrideComm.mappings) ? overrideComm.mappings : [],
      };
    }
    if (typeof getProjectComm === 'function') {
      try {
        const res = getProjectComm(rawProjectId);
        const inner = res?.config && typeof res.config === 'object' ? res.config : res;
        if (inner && typeof inner === 'object') {
          return {
            devices: Array.isArray(inner.devices) ? inner.devices : [],
            mappings: Array.isArray(inner.mappings) ? inner.mappings : [],
          };
        }
      } catch {
        // Fall through to initial commConfig
      }
    }
    return {
      devices: Array.isArray(commConfig?.devices) ? commConfig.devices : [],
      mappings: Array.isArray(commConfig?.mappings) ? commConfig.mappings : [],
    };
  }

  function shouldRecordTagInHistorian(tagKey, meta) {
    if (!meta || meta.enabled === false || meta.accessMode === 'write') {
      return false;
    }
    const histCfg = activeFeatureConfig?.historian || {};
    const overrides = histCfg.tagOverrides && typeof histCfg.tagOverrides === 'object' ? histCfg.tagOverrides : null;
    if (overrides && Object.prototype.hasOwnProperty.call(overrides, tagKey)) {
      if (overrides[tagKey]?.enabled === false) return false;
      if (overrides[tagKey]?.enabled === true) return true;
    }
    const scope = histCfg.tags;
    if (Array.isArray(scope)) {
      return scope.includes(tagKey);
    }
    if (scope === 'ALL_NUMERIC') {
      return NUMERIC_DATA_TYPES.has(String(meta.dataType || '').toLowerCase());
    }
    return true;
  }

  /**
   * Synchronize alarm rules into PG `alarm_rules` (creates new, updates changed, disables removed).
   */
  async function syncAlarmRulesInternal(rawRulesList, tagMap, nowMs = Date.now()) {
    if (!pgRuntime.repos.alarms) return { synced: 0, updated: 0, disabled: 0 };

    const existingRules = await pgRuntime.repos.alarms.listRules(pgProjectId);
    const existingById = new Map(existingRules.map((r) => [r.id, r]));
    const seenRuleUuids = new Set();

    let createdCount = 0;
    let updatedCount = 0;
    let disabledCount = 0;

    for (const rule of Array.isArray(rawRulesList) ? rawRulesList : []) {
      if (!rule || typeof rule !== 'object') continue;
      const tagName = String(rule.tagName ?? rule.tag ?? '').trim();
      if (!tagName) continue;
      const tagId = tagMap.get(tagName);
      if (!tagId) continue;

      const ruleKey = String(rule.id || `${tagName}:${rule.operator}:${rule.threshold}`);
      const ruleUuid = toDeterministicUuid(`${pgProjectId}:alarm:${ruleKey}`, 'merge-scada-alarm-rule');
      alarmRuleUuidByKey.set(ruleKey, ruleUuid);
      seenRuleUuids.add(ruleUuid);

      const isNum = typeof rule.threshold === 'number' && Number.isFinite(rule.threshold);
      const op = normalizeAlarmOperator(rule.operator);
      const limitType = op === 'gt' || op === 'gte' ? 'HI' : (op === 'lt' || op === 'lte' ? 'LO' : 'STATE');
      const ruleName = String(rule.name || `${tagName} Alarm`).slice(0, 160);
      const thresholdNum = isNum ? rule.threshold : null;
      const thresholdText = isNum
        ? null
        : (rule.threshold !== null && rule.threshold !== undefined ? String(rule.threshold) : null);
      const deadband = Number.isFinite(Number(rule.deadband)) && Number(rule.deadband) >= 0 ? Number(rule.deadband) : 0;
      const onDelayMs = clampInt(
        rule.delayMs !== undefined ? rule.delayMs : Math.round(Number(rule.delaySeconds || 0) * 1000),
        0,
        86400000,
        0,
      );
      const priority = normalizeAlarmPriority(rule.priority || rule.severity);
      const ackRequired = rule.acknowledgeRequired !== false;
      const latching = rule.latching === true;
      const enabled = rule.enabled !== false;

      const existing = existingById.get(ruleUuid);
      if (!existing) {
        await pgRuntime.repos.alarms.createRule({
          id: ruleUuid,
          projectId: pgProjectId,
          tagId,
          ruleName,
          alarmClass: 'Process',
          alarmGroup: 'general',
          limitType,
          operator: op,
          thresholdNum,
          thresholdText,
          deadband,
          onDelayMs,
          priority,
          ackRequired,
          latching,
          enabled,
          updatedAtMs: nowMs,
        });
        createdCount += 1;
      } else {
        const changed =
          Number(existing.tagId) !== Number(tagId) ||
          existing.ruleName !== ruleName ||
          existing.operator !== op ||
          existing.limitType !== limitType ||
          (existing.thresholdNum ?? null) !== (thresholdNum ?? null) ||
          (existing.thresholdText ?? null) !== (thresholdText ?? null) ||
          Number(existing.deadband) !== Number(deadband) ||
          Number(existing.onDelayMs) !== Number(onDelayMs) ||
          existing.priority !== priority ||
          Boolean(existing.ackRequired) !== Boolean(ackRequired) ||
          Boolean(existing.latching) !== Boolean(latching) ||
          Boolean(existing.enabled) !== Boolean(enabled);
        if (changed) {
          await pgRuntime.repos.alarms.updateRule(pgProjectId, ruleUuid, {
            tagId,
            ruleName,
            limitType,
            operator: op,
            thresholdNum,
            thresholdText,
            deadband,
            onDelayMs,
            priority,
            ackRequired,
            latching,
            enabled,
            updatedAtMs: nowMs,
          });
          updatedCount += 1;
        }
      }
    }

    // Clear any active alarm state and disable PG rules that were removed from active SQLite/config rule set
    for (const oldRule of existingRules) {
      if (!seenRuleUuids.has(oldRule.id)) {
        const curState = oldRule.activeState?.state || 'NORMAL';
        if (curState === 'UNACK_ACTIVE' || curState === 'ACK_ACTIVE') {
          const cleared = await pgRuntime.repos.alarms.clearAlarm({
            projectId: pgProjectId,
            ruleId: oldRule.id,
            clearedAtMs: nowMs,
          });
          if (cleared?.activeState?.state === 'UNACK_RTN') {
            await pgRuntime.repos.alarms.acknowledgeAlarm({
              projectId: pgProjectId,
              ruleId: oldRule.id,
              ackNote: 'Alarm rule removed from configuration',
              ackedAtMs: nowMs,
            });
          }
        } else if (curState === 'UNACK_RTN') {
          await pgRuntime.repos.alarms.acknowledgeAlarm({
            projectId: pgProjectId,
            ruleId: oldRule.id,
            ackNote: 'Alarm rule removed from configuration',
            ackedAtMs: nowMs,
          });
        }
        if (oldRule.enabled) {
          await pgRuntime.repos.alarms.updateRule(pgProjectId, oldRule.id, {
            enabled: false,
            updatedAtMs: nowMs,
          });
          disabledCount += 1;
        }
      }
    }

    return { synced: createdCount, updated: updatedCount, disabled: disabledCount };
  }

  /**
   * Public serialized alarm rules sync callable from `modules/alarms/service.mjs`.
   */
  async function syncAlarmRulesToPg({ rules = null } = {}) {
    if (closed || !pgRuntime.repos.alarms) return { synced: 0, updated: 0, disabled: 0 };
    return enqueueSync(async () => {
      if (closed) return { synced: 0, updated: 0, disabled: 0 };
      const list = Array.isArray(rules) ? rules : readSqliteAlarmRules(runtimeDb, rawProjectId);
      return syncAlarmRulesInternal(list, tagIdByTagKey, Date.now());
    });
  }

  /**
   * Idempotently synchronize project metadata, devices + endpoints, tags + protocol bindings,
   * verified Ed25519 entitlements (batched UNNEST + stale pruning), alarm rules, and
   * Historian policy into PostgreSQL. Swaps in-memory lookup maps atomically on success.
   */
  async function syncProjectTopology({
    commConfig: overrideComm = null,
    entitlementStore: overrideEnt = entitlementStore,
    featureConfig: overrideFeat = null,
    projectMeta: overrideMeta = projectMeta,
  } = {}) {
    if (closed) return { synced: false, reason: 'closed' };

    return enqueueSync(async () => {
      if (closed) return { synced: false, reason: 'closed' };

      const nowMs = Date.now();
      const comm = resolveCurrentComm(overrideComm);
      const meta = overrideMeta || projectMeta || {};
      const feat = overrideFeat || activeFeatureConfig || {};
      activeFeatureConfig = feat;

      // 1. Upsert project metadata
      await pgRuntime.repos.core.projects.upsertProject({
        id: pgProjectId,
        projectSlug,
        name: String(meta.name || projectName).trim().slice(0, 160) || projectName,
        projectType: String(meta.type || 'industrial').trim().slice(0, 40) || 'industrial',
        timezone: String(feat?.reports?.timezone || meta.timezone || timezone).trim().slice(0, 64) || 'UTC',
        tagLimit: Number.isInteger(Number(meta.tagLimit)) && Number(meta.tagLimit) > 0 ? Number(meta.tagLimit) : null,
        updatedAtMs: nowMs,
      });

      // 2. Sync devices + transport endpoints (including restoring previously soft-deleted devices!)
      const allExistingDevices = await pgRuntime.repos.core.devices.listDevices(pgProjectId, {
        includeDeleted: true,
      });
      const existingDevById = new Map(allExistingDevices.map((d) => [d.id, d]));
      const existingDevByKey = new Map(
        allExistingDevices
          .filter((d) => d.deletedAtMs === null)
          .map((d) => [d.deviceKey.toLowerCase(), d]),
      );

      const nextDeviceUuidByMergeId = new Map();
      const activePgDeviceIds = new Set();
      const commDeviceById = new Map();

      for (const dev of comm.devices) {
        if (!dev || typeof dev !== 'object') continue;
        const normalized = normalizeDeviceForPg(pgProjectId, dev);
        commDeviceById.set(normalized.rawDevId, dev);

        const existing =
          existingDevById.get(normalized.pgDeviceId) ||
          existingDevByKey.get(normalized.payload.deviceKey.toLowerCase()) ||
          null;

        let savedDev = existing;
        if (existing) {
          if (existing.deletedAtMs !== null && pgRuntime.db && typeof pgRuntime.db.query === 'function') {
            // Restore soft-deleted device row BEFORE updating so PK never collides with 23505
            await pgRuntime.db.query(
              `UPDATE core_devices SET deleted_at_ms = NULL, updated_at_ms = $3 WHERE project_id = $1 AND id = $2`,
              [pgProjectId, existing.id, nowMs],
            );
            existing.deletedAtMs = null;
          }
          if (!deviceEqualsExisting(existing, normalized.payload)) {
            savedDev = await pgRuntime.repos.core.devices.updateDeviceWithEndpoint(
              pgProjectId,
              existing.id,
              {
                deviceKey: normalized.payload.deviceKey,
                displayName: normalized.payload.displayName,
                deviceType: normalized.payload.deviceType,
                brand: normalized.payload.brand,
                model: normalized.payload.model,
                protocolCode: normalized.payload.protocolCode,
                transportKind: normalized.payload.transportKind,
                enabled: normalized.payload.enabled,
                configStatus: normalized.payload.configStatus,
                endpoint: normalized.payload.endpoint,
                updatedAtMs: nowMs,
              },
            );
          }
        } else {
          savedDev = await pgRuntime.repos.core.devices.createDeviceWithEndpoint({
            ...normalized.payload,
            updatedAtMs: nowMs,
          });
        }

        if (savedDev) {
          nextDeviceUuidByMergeId.set(normalized.rawDevId, savedDev.id);
          activePgDeviceIds.add(savedDev.id);
        }
      }

      for (const oldDev of allExistingDevices) {
        if (oldDev.deletedAtMs === null && !activePgDeviceIds.has(oldDev.id)) {
          await pgRuntime.repos.core.devices.softDeleteDevice(pgProjectId, oldDev.id, nowMs);
        }
      }

      // 3. Sync tags + protocol bindings (diff-based; NEVER re-parent orphan tags to an unrelated PLC!)
      const existingTags = await pgRuntime.repos.core.tags.listTags(pgProjectId);
      const existingTagByKey = new Map(existingTags.map((t) => [t.tagKey.toLowerCase(), t]));
      const activeTagIds = new Set();

      const nextTagIdByTagKey = new Map();
      const nextTagMetaByKey = new Map();

      for (const mapping of comm.mappings) {
        if (!mapping || typeof mapping !== 'object') continue;
        const tagKey = typeof mapping.tag === 'string' ? mapping.tag.trim() : '';
        if (!tagKey) continue;

        const rawDevId = String(mapping.deviceId || '').trim();
        const pgDeviceId = nextDeviceUuidByMergeId.get(rawDevId) || null;
        const device = commDeviceById.get(rawDevId) || null;

        if (!pgDeviceId) {
          console.warn(
            `[PG RUNTIME BRIDGE] Skipping orphan tag "${tagKey}": referenced deviceId "${rawDevId || '(empty)'}" is not registered.`,
          );
          continue;
        }

        const tagInput = normalizeTagForPg(pgProjectId, pgDeviceId, device, mapping);
        const existingTag = existingTagByKey.get(tagKey.toLowerCase()) || null;

        let savedTag = existingTag;
        if (existingTag) {
          if (!tagEqualsExisting(existingTag, tagInput)) {
            savedTag = await pgRuntime.repos.core.tags.updateTagWithRevision(
              pgProjectId,
              existingTag.tagId,
              {
                ...tagInput,
                changedAtMs: nowMs,
              },
            );
          }
        } else {
          savedTag = await pgRuntime.repos.core.tags.createTagWithBinding({
            ...tagInput,
            validFromMs: nowMs,
          });
        }

        if (savedTag) {
          nextTagIdByTagKey.set(savedTag.tagKey, savedTag.tagId);
          nextTagMetaByKey.set(savedTag.tagKey, {
            tagId: savedTag.tagId,
            enabled: Boolean(tagInput.enabled),
            accessMode: tagInput.accessMode,
            dataType: tagInput.dataType,
          });
          activeTagIds.add(savedTag.tagId);
        }
      }

      for (const oldTag of existingTags) {
        if (!activeTagIds.has(oldTag.tagId)) {
          await pgRuntime.repos.core.tags.softDeleteTag(pgProjectId, oldTag.tagId, nowMs);
        }
      }

      // 4. Sync verified entitlements into core_entitlement_grants & core_feature_tag_access (batched UNNEST + stale prune)
      let syncedAccessRows = 0;
      if (overrideEnt && typeof overrideEnt.hasEntitlements === 'function') {
        try {
          if (overrideEnt.hasEntitlements(rawProjectId)) {
            const entStatus = overrideEnt.getProjectEntitlementStatus(rawProjectId, comm);
            const exported = typeof overrideEnt.exportBundleForProject === 'function'
              ? overrideEnt.exportBundleForProject(rawProjectId)
              : null;

            let latestGrantUuid = null;
            if (Array.isArray(exported?.grants)) {
              for (const g of exported.grants) {
                if (!g?.payload?.grantId || !g?.signature) continue;
                const grantUuid = toDeterministicUuid(g.payload.grantId, 'merge-scada-grant');
                const issuedAtMs = Number.isFinite(Date.parse(g.payload.issuedAt))
                  ? Date.parse(g.payload.issuedAt)
                  : nowMs;
                const expiresAtMs = g.payload.expiresAt && Number.isFinite(Date.parse(g.payload.expiresAt))
                  ? Date.parse(g.payload.expiresAt)
                  : null;
                await pgRuntime.repos.core.entitlements.saveGrant({
                  grantId: grantUuid,
                  projectId: pgProjectId,
                  grantType: g.payload.grantType === 'unlock' ? 'unlock' : 'base',
                  payloadJson: JSON.stringify(g.payload),
                  signatureEd25519: String(g.signature),
                  issuedAtMs,
                  expiresAtMs,
                });
                latestGrantUuid = grantUuid;
              }
            }

            if (entStatus?.enforced && entStatus.features && typeof entStatus.features === 'object') {
              // Deduplicate (moduleKey, tagId) fail-closed (false wins on conflict) so UNNEST never hits PG 21000
              const dedupedAccess = new Map();
              for (const [mergeFid, featInfo] of Object.entries(entStatus.features)) {
                const moduleKey = MERGE_TO_PG_MODULE_MAP[mergeFid] || mergeFid;
                const enabledSet = new Set(Array.isArray(featInfo?.enabled) ? featInfo.enabled : []);
                for (const [tagKey, tagId] of nextTagIdByTagKey.entries()) {
                  const pairKey = `${moduleKey}:${tagId}`;
                  const allowed = enabledSet.has(tagKey);
                  const existingPair = dedupedAccess.get(pairKey);
                  if (existingPair) {
                    existingPair.allowed = existingPair.allowed && allowed;
                  } else {
                    dedupedAccess.set(pairKey, {
                      projectId: pgProjectId,
                      moduleKey,
                      tagId,
                      allowed,
                      sourceGrantId: latestGrantUuid,
                    });
                  }
                }
              }

              const pIds = [];
              const mKeys = [];
              const tIds = [];
              const allowedArr = [];
              const grantArr = [];
              for (const row of dedupedAccess.values()) {
                pIds.push(row.projectId);
                mKeys.push(row.moduleKey);
                tIds.push(row.tagId);
                allowedArr.push(row.allowed);
                grantArr.push(row.sourceGrantId);
              }

              if (pgRuntime.db && typeof pgRuntime.db.withTx === 'function') {
                await pgRuntime.db.withTx(async (tx) => {
                  await tx.query(
                    `DELETE FROM core_feature_tag_access WHERE project_id = $1`,
                    [pgProjectId],
                  );
                  if (pIds.length > 0) {
                    await tx.query(
                      `
                      INSERT INTO core_feature_tag_access (
                        project_id, module_key, tag_id, allowed, source_grant_id
                      )
                      SELECT * FROM UNNEST(
                        $1::uuid[],
                        $2::text[],
                        $3::bigint[],
                        $4::boolean[],
                        $5::uuid[]
                      )
                      ON CONFLICT (project_id, module_key, tag_id) DO UPDATE SET
                        allowed = EXCLUDED.allowed,
                        source_grant_id = EXCLUDED.source_grant_id
                      `,
                      [pIds, mKeys, tIds, allowedArr, grantArr],
                    );
                  }
                });
              } else if (pIds.length > 0) {
                const batch = pIds.map((pid, idx) => ({
                  projectId: pid,
                  moduleKey: mKeys[idx],
                  tagId: tIds[idx],
                  allowed: allowedArr[idx],
                  sourceGrantId: grantArr[idx],
                }));
                await pgRuntime.repos.core.entitlements.upsertFeatureTagAccess(batch);
              }
              syncedAccessRows = pIds.length;
            }
          }
        } catch (err) {
          console.warn(
            `[PG RUNTIME BRIDGE] Failed to synchronize entitlements into PostgreSQL: ${err?.message || err}`,
          );
        }
      }

      // 5. Sync alarm rules (merge SQLite ngx_mod_alarm_rules + canonicalized featureConfig.alarms.rules)
      if (pgRuntime.repos.alarms) {
        try {
          const sqliteRules = readSqliteAlarmRules(runtimeDb, rawProjectId);
          const cfgRules = Array.isArray(feat?.alarms?.rules)
            ? feat.alarms.rules.map((r) => {
                if (!r || typeof r !== 'object') return r;
                const rawId = typeof r.id === 'string' ? r.id.trim() : '';
                const canonicalId = rawId
                  ? (rawId.startsWith(`cfg_${rawProjectId}_`) ? rawId : `cfg_${rawProjectId}_${rawId}`)
                  : rawId;
                return canonicalId ? { ...r, id: canonicalId } : r;
              })
            : [];
          const combinedRules = sqliteRules.length > 0 ? sqliteRules : cfgRules;
          await syncAlarmRulesInternal(combinedRules, nextTagIdByTagKey, nowMs);
        } catch (err) {
          console.warn(
            `[PG RUNTIME BRIDGE] Failed to synchronize alarm rules into PostgreSQL: ${err?.message || err}`,
          );
        }
      }

      // 6. Ensure & dynamically update 'Plant Default' Historian policy when mod_historian is enabled
      if (pgRuntime.repos.historian) {
        const histCfg = feat?.historian && typeof feat.historian === 'object' ? feat.historian : {};
        const desiredIntervalMs = clampInt(histCfg.intervalMs, 100, 31622400000, 1000);
        const desiredDeadband =
          Number.isFinite(Number(histCfg.covDeadband)) && Number(histCfg.covDeadband) >= 0
            ? Number(histCfg.covDeadband)
            : 0;
        const desiredRetentionDays = clampInt(histCfg.retentionDays, 1, 36500, 90);
        const desiredStorageMode = desiredDeadband > 0 ? 'cov_with_heartbeat' : 'periodic';

        const policies = await pgRuntime.repos.historian.listPolicies(pgProjectId);
        if (policies.length === 0) {
          const defaultPolicy = await pgRuntime.repos.historian.createPolicy({
            projectId: pgProjectId,
            policyName: 'Plant Default',
            storageMode: desiredStorageMode,
            intervalMs: desiredIntervalMs,
            covDeadband: desiredDeadband,
            sampleStrategy: 'instant_snapshot',
            retentionDays: desiredRetentionDays,
            rollup1mEnabled: true,
            rollup1hEnabled: true,
            rollup1dEnabled: true,
            isActive: true,
            updatedAtMs: nowMs,
          });
          await pgRuntime.repos.historian.assignPolicy({
            targetType: 'project',
            targetId: pgProjectId,
            policyId: defaultPolicy.id,
            assignedAtMs: nowMs,
          });
        } else {
          const plantDefault = policies.find((p) => p.policyName === 'Plant Default');
          if (
            plantDefault &&
            typeof pgRuntime.repos.historian.updatePolicy === 'function' &&
            (Number(plantDefault.intervalMs) !== desiredIntervalMs ||
              Number(plantDefault.covDeadband) !== desiredDeadband ||
              Number(plantDefault.retentionDays) !== desiredRetentionDays ||
              plantDefault.storageMode !== desiredStorageMode)
          ) {
            await pgRuntime.repos.historian.updatePolicy(pgProjectId, plantDefault.id, {
              storageMode: desiredStorageMode,
              intervalMs: desiredIntervalMs,
              covDeadband: desiredDeadband,
              retentionDays: desiredRetentionDays,
              updatedAtMs: nowMs,
            });
          }
        }
        await pgRuntime.reloadHistorianPolicies();
      }

      // Atomic swap ONLY after all PG topology upserts succeed!
      deviceUuidByMergeId = nextDeviceUuidByMergeId;
      tagIdByTagKey = nextTagIdByTagKey;
      tagMetaByKey = nextTagMetaByKey;

      return {
        synced: true,
        pgProjectId,
        deviceCount: deviceUuidByMergeId.size,
        tagCount: tagIdByTagKey.size,
        syncedAccessRows,
      };
    });
  }

  /**
   * Synchronize an ISA-18.2 alarm transition into PG (`alarm_rules`, `alarm_active_state`,
   * `alarm_events`, and `alarm_suppression_log`). Serialized via `enqueueSync` so rule creation
   * and state transitions never race with topology sync or each other.
   */
  async function syncAlarmEventToPg({
    ruleId,
    ruleName,
    tagName,
    operator = '>',
    threshold = null,
    priority = 'MEDIUM',
    ackRequired = true,
    transition = 'RAISE',
    value = null,
    actor = 'system',
    comment = '',
    expiresAtMs = null,
    tsMs = Date.now(),
  } = {}) {
    if (closed || !pgRuntime.repos.alarms || !tagName) return null;

    return enqueueSync(async () => {
      if (closed || !pgRuntime.repos.alarms || !tagName) return null;
      const tagId = tagIdByTagKey.get(String(tagName).trim());
      if (!tagId) return null;

      const key = String(ruleId || `${tagName}:${operator}:${threshold}`);
      const ruleUuid = alarmRuleUuidByKey.get(key) || toDeterministicUuid(`${pgProjectId}:alarm:${key}`, 'merge-scada-alarm-rule');
      alarmRuleUuidByKey.set(key, ruleUuid);

      const existing = await pgRuntime.repos.alarms.getRuleById(pgProjectId, ruleUuid);
      if (!existing) {
        const isNum = typeof threshold === 'number' && Number.isFinite(threshold);
        const op = normalizeAlarmOperator(operator);
        const limitType = op === 'gt' || op === 'gte' ? 'HI' : (op === 'lt' || op === 'lte' ? 'LO' : 'STATE');
        await pgRuntime.repos.alarms.createRule({
          id: ruleUuid,
          projectId: pgProjectId,
          tagId,
          ruleName: String(ruleName || `${tagName} Alarm`).slice(0, 160),
          limitType,
          operator: op,
          thresholdNum: isNum ? threshold : null,
          thresholdText: isNum ? null : (threshold !== null && threshold !== undefined ? String(threshold) : null),
          priority: normalizeAlarmPriority(priority),
          ackRequired: ackRequired !== false,
          enabled: true,
          updatedAtMs: tsMs,
        });
      }

      const kind = String(transition || 'RAISE').trim().toUpperCase();
      if (kind === 'RAISE' || kind === 'ACTIVE' || kind === 'ACTIVE_UNACK') {
        return pgRuntime.repos.alarms.raiseAlarm({
          projectId: pgProjectId,
          ruleId: ruleUuid,
          triggerValue: value === null || value === undefined ? null : String(value),
          raisedAtMs: tsMs,
          source: 'runtime-bridge',
        });
      }
      if (kind === 'ACK' || kind === 'ACTIVE_ACK') {
        return pgRuntime.repos.alarms.acknowledgeAlarm({
          projectId: pgProjectId,
          ruleId: ruleUuid,
          ackedAtMs: tsMs,
          ackNote: String(comment || `Acknowledged by ${actor}`).slice(0, 500),
        });
      }
      if (kind === 'CLEAR' || kind === 'RTN' || kind === 'NORMAL') {
        return pgRuntime.repos.alarms.clearAlarm({
          projectId: pgProjectId,
          ruleId: ruleUuid,
          clearedAtMs: tsMs,
        });
      }
      if (kind === 'SHELVE' && typeof pgRuntime.repos.alarms.suppressAlarm === 'function') {
        return pgRuntime.repos.alarms.suppressAlarm({
          projectId: pgProjectId,
          ruleId: ruleUuid,
          actionType: 'SHELVE',
          actorNameSnapshot: String(actor || 'operator').slice(0, 120),
          reasonCode: 'OPERATOR_SHELVE',
          reasonText: String(comment || 'Shelved by operator').slice(0, 500),
          expiresAtMs: Number.isFinite(Number(expiresAtMs)) ? Math.trunc(Number(expiresAtMs)) : null,
          nowMs: tsMs,
        });
      }
      if ((kind === 'UNSHELVE' || kind === 'AUTO_UNSHELVE') && typeof pgRuntime.repos.alarms.suppressAlarm === 'function') {
        return pgRuntime.repos.alarms.suppressAlarm({
          projectId: pgProjectId,
          ruleId: ruleUuid,
          actionType: 'UNSHELVE',
          actorNameSnapshot: String(actor || 'system').slice(0, 120),
          reasonCode: kind === 'AUTO_UNSHELVE' ? 'SHELVE_EXPIRED' : 'OPERATOR_UNSHELVE',
          reasonText: String(comment || 'Unshelved').slice(0, 500),
          nowMs: tsMs,
        });
      }
      return null;
    });
  }

  /**
   * Recompute recent Historian rollups with strict bucket alignment and hierarchical cascade:
   *   - `hist_rollups_1m` aggregated from raw `hist_samples` (bucket-aligned `[from1m, to1m)`)
   *   - `hist_rollups_1h` cascaded from `hist_rollups_1m` (weighted averages, zero raw scan!)
   *   - `hist_rollups_1d` cascaded from `hist_rollups_1h` (weighted averages, zero raw scan!)
   * Counts all non-GOOD (`status_code <> 0`) samples in `bad_count` and guards against re-entrancy.
   */
  async function recomputeRecentRollups({
    nowMs = Date.now(),
    lookback1mMs = 15 * 60_000,
    lookback1hMs = 4 * 3600_000,
    lookback1dMs = 3 * 86400_000,
  } = {}) {
    if (closed || !pgRuntime.repos.historian || !pgRuntime.db || typeof pgRuntime.db.query !== 'function') {
      return { ok: false, skipped: true };
    }
    if (isStandbyBackgroundSuppressed(rawProjectId)) {
      return { ok: true, skipped: true, reason: 'standby_node' };
    }
    if (rollupInProgress) {
      return { ok: true, skipped: true, reason: 'already_running' };
    }

    rollupInProgress = true;
    try {
      // Flush open buffered samples before computing rollups so recent data is visible
      if (typeof pgRuntime.historianWriter?.flush === 'function') {
        await pgRuntime.historianWriter.flush().catch(() => {});
      }

      const safeNowMs = Math.trunc(Number(nowMs));

      // 1. Raw hist_samples -> hist_rollups_1m (bucket-aligned [from1m, to1m))
      const bucket1m = 60_000;
      const from1m = Math.floor(Math.max(0, safeNowMs - lookback1mMs) / bucket1m) * bucket1m;
      const to1m = Math.floor(safeNowMs / bucket1m) * bucket1m + bucket1m;

      const res1m = await pgRuntime.db.query(
        `
        INSERT INTO hist_rollups_1m (
          tag_id, bucket_ms, sample_count, min_val, max_val, avg_val, last_val, bad_count
        )
        SELECT
          s.tag_id,
          (s.source_ts_ms / $2::bigint) * $2::bigint AS bucket_ms,
          COUNT(*)::int AS sample_count,
          MIN(s.value_num) FILTER (WHERE s.status_code = 0 AND s.value_num IS NOT NULL) AS min_val,
          MAX(s.value_num) FILTER (WHERE s.status_code = 0 AND s.value_num IS NOT NULL) AS max_val,
          AVG(s.value_num) FILTER (WHERE s.status_code = 0 AND s.value_num IS NOT NULL) AS avg_val,
          (ARRAY_AGG(s.value_num ORDER BY s.source_ts_ms DESC) FILTER (WHERE s.status_code = 0 AND s.value_num IS NOT NULL))[1] AS last_val,
          COUNT(*) FILTER (WHERE s.status_code <> 0)::int AS bad_count
        FROM hist_samples s
        INNER JOIN core_tags t ON t.tag_id = s.tag_id
        WHERE t.project_id = $1
          AND s.source_ts_ms >= $3
          AND s.source_ts_ms < $4
        GROUP BY s.tag_id, (s.source_ts_ms / $2::bigint) * $2::bigint
        ON CONFLICT (tag_id, bucket_ms) DO UPDATE SET
          sample_count = EXCLUDED.sample_count,
          min_val = EXCLUDED.min_val,
          max_val = EXCLUDED.max_val,
          avg_val = EXCLUDED.avg_val,
          last_val = EXCLUDED.last_val,
          bad_count = EXCLUDED.bad_count
        `,
        [pgProjectId, bucket1m, from1m, to1m],
      );

      // 2. Cascade hist_rollups_1m -> hist_rollups_1h (bucket-aligned [from1h, to1h))
      const bucket1h = 3_600_000;
      const from1h = Math.floor(Math.max(0, safeNowMs - lookback1hMs) / bucket1h) * bucket1h;
      const to1h = Math.floor(safeNowMs / bucket1h) * bucket1h + bucket1h;

      const res1h = await pgRuntime.db.query(
        `
        INSERT INTO hist_rollups_1h (
          tag_id, bucket_ms, sample_count, min_val, max_val, avg_val, last_val, bad_count
        )
        SELECT
          r.tag_id,
          (r.bucket_ms / $2::bigint) * $2::bigint AS bucket_ms,
          SUM(r.sample_count)::int AS sample_count,
          MIN(r.min_val) AS min_val,
          MAX(r.max_val) AS max_val,
          SUM(CASE WHEN r.avg_val IS NOT NULL THEN r.avg_val * GREATEST(r.sample_count - r.bad_count, 0) ELSE 0 END)
            / NULLIF(SUM(CASE WHEN r.avg_val IS NOT NULL THEN GREATEST(r.sample_count - r.bad_count, 0) ELSE 0 END), 0) AS avg_val,
          (ARRAY_AGG(r.last_val ORDER BY r.bucket_ms DESC) FILTER (WHERE r.last_val IS NOT NULL))[1] AS last_val,
          SUM(r.bad_count)::int AS bad_count
        FROM hist_rollups_1m r
        INNER JOIN core_tags t ON t.tag_id = r.tag_id
        WHERE t.project_id = $1
          AND r.bucket_ms >= $3
          AND r.bucket_ms < $4
        GROUP BY r.tag_id, (r.bucket_ms / $2::bigint) * $2::bigint
        ON CONFLICT (tag_id, bucket_ms) DO UPDATE SET
          sample_count = EXCLUDED.sample_count,
          min_val = EXCLUDED.min_val,
          max_val = EXCLUDED.max_val,
          avg_val = EXCLUDED.avg_val,
          last_val = EXCLUDED.last_val,
          bad_count = EXCLUDED.bad_count
        `,
        [pgProjectId, bucket1h, from1h, to1h],
      );

      // 3. Cascade hist_rollups_1h -> hist_rollups_1d (bucket-aligned [from1d, to1d))
      const bucket1d = 86_400_000;
      const from1d = Math.floor(Math.max(0, safeNowMs - lookback1dMs) / bucket1d) * bucket1d;
      const to1d = Math.floor(safeNowMs / bucket1d) * bucket1d + bucket1d;

      const res1d = await pgRuntime.db.query(
        `
        INSERT INTO hist_rollups_1d (
          tag_id, bucket_ms, sample_count, min_val, max_val, avg_val, last_val, bad_count
        )
        SELECT
          r.tag_id,
          (r.bucket_ms / $2::bigint) * $2::bigint AS bucket_ms,
          SUM(r.sample_count)::int AS sample_count,
          MIN(r.min_val) AS min_val,
          MAX(r.max_val) AS max_val,
          SUM(CASE WHEN r.avg_val IS NOT NULL THEN r.avg_val * GREATEST(r.sample_count - r.bad_count, 0) ELSE 0 END)
            / NULLIF(SUM(CASE WHEN r.avg_val IS NOT NULL THEN GREATEST(r.sample_count - r.bad_count, 0) ELSE 0 END), 0) AS avg_val,
          (ARRAY_AGG(r.last_val ORDER BY r.bucket_ms DESC) FILTER (WHERE r.last_val IS NOT NULL))[1] AS last_val,
          SUM(r.bad_count)::int AS bad_count
        FROM hist_rollups_1h r
        INNER JOIN core_tags t ON t.tag_id = r.tag_id
        WHERE t.project_id = $1
          AND r.bucket_ms >= $3
          AND r.bucket_ms < $4
        GROUP BY r.tag_id, (r.bucket_ms / $2::bigint) * $2::bigint
        ON CONFLICT (tag_id, bucket_ms) DO UPDATE SET
          sample_count = EXCLUDED.sample_count,
          min_val = EXCLUDED.min_val,
          max_val = EXCLUDED.max_val,
          avg_val = EXCLUDED.avg_val,
          last_val = EXCLUDED.last_val,
          bad_count = EXCLUDED.bad_count
        `,
        [pgProjectId, bucket1d, from1d, to1d],
      );

      return {
        ok: true,
        hist_rollups_1m: Number(res1m.rowCount || 0),
        hist_rollups_1h: Number(res1h.rowCount || 0),
        hist_rollups_1d: Number(res1d.rowCount || 0),
      };
    } finally {
      rollupInProgress = false;
    }
  }

  function recordDeviceGapTransition(rawDevId, isOffline, tsMs) {
    if (!pgRuntime.repos.historian || !pgRuntime.db || typeof pgRuntime.db.query !== 'function') return;
    const pgDevId = deviceUuidByMergeId.get(rawDevId);
    if (!pgDevId) return;

    const wasOffline = openGapByDeviceId.get(rawDevId) === true;
    if (isOffline && !wasOffline) {
      openGapByDeviceId.set(rawDevId, true);
      pgRuntime.db
        .query(
          `INSERT INTO hist_quality_gaps (project_id, device_id, gap_start_ms, gap_end_ms, reason_code)
           VALUES ($1, $2, $3, NULL, 'COMM_LOST')`,
          [pgProjectId, pgDevId, Math.trunc(tsMs)],
        )
        .catch(() => {});
    } else if (!isOffline && wasOffline) {
      openGapByDeviceId.set(rawDevId, false);
      pgRuntime.db
        .query(
          `UPDATE hist_quality_gaps
           SET gap_end_ms = $3
           WHERE project_id = $1 AND device_id = $2 AND gap_end_ms IS NULL`,
          [pgProjectId, pgDevId, Math.trunc(tsMs)],
        )
        .catch(() => {});
    }
  }

  // Subscribe to live TagBus telemetry frames & audit events
  const onFrame = ({ projectId, frame } = {}) => {
    if (closed || !frame) return;
    const pid = String(projectId || frame.projectId || '').trim();
    if (pid && pid !== rawProjectId && pid !== pgProjectId) return;
    if (frame.source === 'replicated') return;

    const effectivePid = pid || rawProjectId;
    const ingestedTsMs = Date.now();

    // Track per-device outage transitions once (hist_quality_gaps) instead of flooding synthetic ticks
    if (Array.isArray(frame.devices)) {
      for (const dev of frame.devices) {
        if (!dev?.id) continue;
        if (dev.source === 'replicated' || !isDeviceOwnedForPg(effectivePid, dev.id)) continue;
        const st = String(dev.state || 'disconnected').toLowerCase();
        if (st === 'connected') {
          recordDeviceGapTransition(dev.id, false, ingestedTsMs);
        } else if (st === 'error' || st === 'disconnected') {
          recordDeviceGapTransition(dev.id, true, ingestedTsMs);
        }
      }
    }

    if (!Array.isArray(frame.tags)) return;

    for (const tag of frame.tags) {
      if (!tag || typeof tag.tag !== 'string') continue;
      if (tag.source === 'replicated' || !isDeviceOwnedForPg(effectivePid, tag.deviceId || null)) continue;
      const meta = tagMetaByKey.get(tag.tag);
      if (!meta || !shouldRecordTagInHistorian(tag.tag, meta)) continue;

      const qUpper = String(tag.quality || 'DISCONNECTED').trim().toUpperCase();
      const rawTs = tag.timestampMs;
      const hasRealTs = rawTs !== null && rawTs !== undefined && Number.isFinite(Number(rawTs));

      // Never write synthetic repeating ticks on DISCONNECTED or null-timestamp tags
      // (device outages are tracked cleanly in hist_quality_gaps once per transition).
      if (qUpper === 'DISCONNECTED' || !hasRealTs) continue;
      const sourceTsMs = Math.trunc(Number(rawTs));

      // Deduplicate unchanged STALE samples so stale tags don't flood the historian
      if (qUpper === 'STALE') {
        if (lastStaleTsByTag.get(tag.tag) === sourceTsMs) continue;
        lastStaleTsByTag.set(tag.tag, sourceTsMs);
      } else {
        lastStaleTsByTag.delete(tag.tag);
      }

      const statusCode = qualityToOpcUaStatusCode(qUpper);
      const { valueNum, valueText } = toValueParts(tag.value);

      const tickPayload = {
        projectId: pgProjectId,
        tagId: meta.tagId,
        deviceId: deviceUuidByMergeId.get(tag.deviceId) || null,
        sourceTsMs,
        ingestedTsMs,
        valueNum,
        valueText,
        statusCode,
      };
      const onTickFailure = () => {
        spoolFailedPgRecord({
          kind: 'pg_historian_sample',
          idempotencyKey: `pg_hist:${pgProjectId}:${meta.tagId}:${sourceTsMs}`,
          sourceTimestampMs: sourceTsMs,
          payload: {
            ...tickPayload,
            tagName: tag.tag,
            rawProjectId: effectivePid,
            rawDeviceId: tag.deviceId || null,
          },
        });
      };

      try {
        const res = pgRuntime.ingestLiveTick(tickPayload);
        if (res && typeof res.catch === 'function') {
          res.catch(onTickFailure);
        }
      } catch {
        onTickFailure();
      }
    }
  };

  const onAudit = (evt) => {
    if (closed || !evt || typeof evt !== 'object') return;
    if (evt.source === 'ask-ai') return; // ask-ai already emits directly to PG auditPort
    const pid = String(evt.projectId || '').trim();
    if (pid && pid !== rawProjectId && pid !== pgProjectId) return;

    const rawSource = String(evt.source || 'core').trim().toLowerCase();
    const moduleKey =
      MERGE_TO_PG_MODULE_MAP[rawSource] ||
      (rawSource.startsWith('mod_') ? rawSource : 'mod_events');

    const payload = {
      projectId: pgProjectId,
      tsMs: Number.isFinite(Number(evt.tsMs)) ? Math.trunc(Number(evt.tsMs)) : Date.now(),
      moduleKey,
      category: String(evt.category || 'SYSTEM').trim().slice(0, 60) || 'SYSTEM',
      action: String(evt.action || 'EVENT').trim().slice(0, 80) || 'EVENT',
      actorNameSnapshot: String(evt.actor || 'system').trim().slice(0, 120) || 'system',
      targetType: evt.targetType ? String(evt.targetType).slice(0, 60) : null,
      targetId: evt.target ? String(evt.target).slice(0, 120) : null,
      result: normalizeAuditResult(evt.result || 'OK'),
      reasonText: evt.detail ? String(evt.detail).slice(0, 500) : null,
      afterJson: evt.metadata && typeof evt.metadata === 'object' ? evt.metadata : null,
    };

    Promise.resolve(pgRuntime.emitAudit(payload)).catch(() => {
      // Never allow audit forwarding failures to disrupt runtime execution.
    });
  };

  const onEntitlementUpdated = (evt) => {
    if (closed) return;
    const pid = String(evt?.projectId || '').trim();
    if (pid && pid !== rawProjectId && pid !== pgProjectId) return;
    syncProjectTopology().catch(() => {});
  };

  if (tagBus && typeof tagBus.on === 'function') {
    tagBus.on('frame', onFrame);
    tagBus.on('audit', onAudit);
    tagBus.on('entitlement-updated', onEntitlementUpdated);
  }

  if (pgRuntime.repos.historian && Number.isFinite(Number(rollupIntervalMs)) && Number(rollupIntervalMs) >= 1000) {
    rollupTimer = setInterval(() => {
      if (closed || isStandbyBackgroundSuppressed(rawProjectId)) return;
      recomputeRecentRollups().catch(() => {});
    }, Math.trunc(Number(rollupIntervalMs)));
    rollupTimer.unref?.();
  }

  /**
   * Minimal safe status output — never exposes serverVersion, db name, file paths, or raw DB errors.
   */
  async function getStatus() {
    const health = await pgRuntime.health();
    const capMode = health?.capabilities?.timescaledb ? 'timescaledb' : 'plain_pg16';
    return {
      ok: Boolean(health.ok),
      engine: 'postgres',
      connected: Boolean(health.ok),
      projectId: pgProjectId,
      enabledPgModules: [...(health.enabledModules || enabledPgModules)],
      tableCount: Number(health.tableCount || 0),
      capabilities: { mode: capMode },
      ...(health.ok ? {} : { error: 'PostgreSQL health check failed.' }),
    };
  }

  async function close() {
    if (closed) return;
    closed = true;

    if (rollupTimer) {
      clearInterval(rollupTimer);
      rollupTimer = null;
    }

    if (tagBus && typeof tagBus.off === 'function') {
      tagBus.off('frame', onFrame);
      tagBus.off('audit', onAudit);
      tagBus.off('entitlement-updated', onEntitlementUpdated);
    }

    try {
      await syncQueue;
    } catch {
      // Ignore pending sync errors on shutdown.
    }

    if (ownsRuntime && typeof pgRuntime.shutdown === 'function') {
      await pgRuntime.shutdown();
    }
  }

  return {
    pgRuntime,
    pgProjectId,
    rawProjectId,
    enabledPgModules: [...(pgRuntime.enabledModules || enabledPgModules)],
    setRedundancyPolicy,
    syncProjectTopology,
    syncAlarmRulesToPg,
    syncAlarmEventToPg,
    recomputeRecentRollups,
    getTagIdByKey: (tagKey) => tagIdByTagKey.get(String(tagKey || '').trim()) ?? null,
    getDeviceUuidByMergeId: (devId) => deviceUuidByMergeId.get(String(devId || '').trim()) ?? null,
    getStatus,
    close,
  };
}
