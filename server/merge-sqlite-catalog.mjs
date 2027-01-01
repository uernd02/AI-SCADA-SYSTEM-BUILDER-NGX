// MERGE AI SCADA SYSTEM BUILDER — Unified SQLite Device Knowledge Catalog, Protocol Packages & Communication Settings
// Uses Node.js built-in node:sqlite (ZERO PostgreSQL required).
// Matches AI SCADA SYSTEM BUILDER's exact device_catalog + ngx_protocol_packages schema and auto-seeds all data on startup.

import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

import { auditSources, parseCsv, sources as csvSources, sha256 } from './device-knowledge-catalog/datasets.mjs';
import { buildKnowledgePlan } from './device-knowledge-catalog/knowledge-data.mjs';
import { nativeColumns, nativePoint, nativeSchema } from './device-knowledge-catalog/nativeImport.mjs';
import { verifyDriverArchive } from './protocol-packages/archive.mjs';
import { resolvePackage } from './protocol-packages/contract.mjs';
import { driverFormat } from './protocol-packages/pluginManifest.mjs';
import { setDriverPlugins, listDriverPlugins } from './communication/pluginRegistry.mjs';
import { nativeOpcUa, nativeOpcUaId } from './communication/nativeOpcUa.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const PACKAGES_DIR = path.join(ROOT_DIR, 'protocol-packages');
const CATALOG_SOURCES_DIR = path.join(__dirname, 'device-knowledge-catalog', 'sources');

let catalogDb = null;
let catalogDbPath = null;
let cachedVerifiedDrivers = new Map();
let lastSeedSummary = null;

function nowIso() {
  return new Date().toISOString();
}

function toCode(text) {
  return String(text || '')
    .toUpperCase()
    .replaceAll('&', ' AND ')
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
}

function nullableNumber(v) {
  return v === undefined || v === '' || v === null ? null : Number(v);
}

// ==================== CSV LAYER 2 NORMALIZER (exact parity with profiles.mjs) ====================
function reviewCsvRow(source, row, legacy, area, address, writeAllowed) {
  const issues = ['SOURCE_NOT_HARDWARE_VERIFIED'];
  if (legacy) issues.push('OFFSET_NOT_SUPPLIED', 'WORD_ORDER_NOT_SUPPLIED');
  if (writeAllowed) {
    issues.push('HARDWARE_WRITES_DISABLED');
    if (legacy && row.write_min === undefined) issues.push('WRITE_LIMITS_NOT_SUPPLIED');
    if (['code', 'word', 'bit', 'index'].includes(row.unit)) issues.push('COMMAND_SEMANTICS_REQUIRE_REVIEW');
    if (source.brandCode === 'HOLIP') issues.push('ORDERED_OPERATIONS_REQUIRE_REVIEW');
    if (source.brandCode === 'ABB' && address === 0) issues.push('ORDERED_OPERATIONS_REQUIRE_REVIEW', 'DISCRETE_COMMAND_VALUES_NOT_ENFORCED_BY_RANGE');
    if (source.brandCode === 'DELTA' && address === 0x2000) issues.push('DISCRETE_COMMAND_VALUES_NOT_ENFORCED_BY_RANGE');
  }
  let scalingStatus = 'source_defined';
  if (source.brandCode === 'KINCO' && [0x6000, 0x6004, 0x6005, 0x6006, 0x6007].includes(address)) {
    scalingStatus = 'unconfirmed';
    issues.push('MEASUREMENT_SCALING_UNCONFIRMED');
  }
  const dependent =
    (source.brandCode === 'SIEMENS' && address === 0x64) ||
    (source.brandCode === 'KINCO' && address === 0x7010) ||
    (source.brandCode === 'HOLIP' && area === 'holding_register' && address === 0x0c1b) ||
    (source.brandCode === 'ABB' && [1, 4].includes(address)) ||
    (source.brandCode === 'SINEE' && address === 0x1206);
  if (dependent) {
    scalingStatus = 'parameter_dependent';
    issues.push('ENGINEERING_CONVERSION_REQUIRES_DEVICE_PARAMETERS');
  }
  return { scalingStatus, issues };
}

function normalizeCsvRow(source, row, index) {
  const legacy = Object.hasOwn(row, 'register_name');
  const pick = (snake, camel) => row[legacy ? snake : camel];
  const readAllowed = legacy ? row.access === 'read' : row.readAllowed === 'true';
  const writeAllowed = legacy ? row.access === 'write' : row.writeAllowed === 'true';
  const readFc = legacy ? (readAllowed ? row.function_code : '') : row.functionCode;
  const writeFc = legacy ? (writeAllowed ? row.function_code : '') : row.writeFunctionCode;
  const area = [1, 2].includes(Number(readFc)) || [5, 15].includes(Number(writeFc)) ? 'coil' : 'holding_register';
  const address = parseInt(row.address, 16);
  const type = pick('data_type', 'dataType');
  const { scalingStatus, issues } = reviewCsvRow(source, row, legacy, area, address, writeAllowed);
  const scale = legacy ? 1 / Number(row.divide_raw_by) : Number(row.scale);
  if (!Number.isFinite(scale) || scale <= 0) throw new Error('Invalid source scale/divisor');
  return {
    point: {
      point_code: `MODBUS_${area.toUpperCase()}_${address.toString(16).toUpperCase().padStart(4, '0')}`,
      name: pick('register_name', 'name'),
      data_type: ({ U16: 'UINT16', S16: 'INT16' })[type] || type,
      unit: row.unit,
      scale,
      value_offset: legacy ? null : Number(row.offset),
      scaling_status: scalingStatus,
      review_issues: issues,
      source_row_number: index + 1,
      source_record: { ...row },
      notes: row.notes,
    },
    mapping: { read_allowed: readAllowed, write_allowed: writeAllowed },
    modbus: {
      memory_area: area,
      wire_address: address,
      original_address: row.address,
      original_address_format: pick('address_format', 'addressFormat'),
      original_addressing: row.addressing,
      address_format: 'hex',
      address_convention: 'zero_based',
      read_function_code: nullableNumber(readFc),
      write_function_code: nullableNumber(writeFc),
      register_count: Number(pick('register_count', 'registerCount')),
      word_order: legacy ? null : row.wordOrder,
    },
    defaults: {
      enabled_default: row.enabled === 'true',
      polling_ms: Number(pick('polling_ms', 'pollingMs')),
      write_min: nullableNumber(pick('write_min', 'writeMin')),
      write_max: nullableNumber(pick('write_max', 'writeMax')),
      confirmation_required: pick('write_requires_confirmation', 'confirmationRequired') === 'true',
      safe_test: pick('safe_test', 'safeTest') === 'true',
    },
  };
}

async function buildCsvLayer2Plan() {
  await auditSources();
  const profiles = [];
  for (const source of csvSources) {
    const bytes = await readFile(path.join(CATALOG_SOURCES_DIR, source.file));
    if (sha256(bytes) !== source.sha256) throw new Error(`${source.file}: SHA-256 mismatch`);
    const { rows } = parseCsv(bytes.toString('utf8'));
    profiles.push({
      source,
      profile: {
        profile_code: 'CSV_BASELINE',
        version: 1,
        name: `${source.brand} ${source.model} supplied CSV baseline`,
        verification_status: 'unverified',
        hardware_writes_enabled: false,
        source_file: source.file,
        source_sha256: source.sha256,
        source_row_count: source.rows,
      },
      points: rows.map((row, i) => normalizeCsvRow(source, row, i)),
    });
  }
  return { profiles, totalPoints: profiles.reduce((s, p) => s + p.points.length, 0), hardwareWritesEnabled: false };
}

// ==================== SCHEMA CREATION (EXACT AI SCADA SYSTEM BUILDER SCHEMA IN SQLITE) ====================
function createSchema(db) {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS catalog_schema_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    -- Layer 1: Core Device Knowledge Identity & Protocol Support
    CREATE TABLE IF NOT EXISTS device_types (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      description TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_device_types_lower_name ON device_types(LOWER(name));

    CREATE TABLE IF NOT EXISTS device_brands (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      description TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_device_brands_lower_name ON device_brands(LOWER(name));

    CREATE TABLE IF NOT EXISTS device_type_brands (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_type_id INTEGER NOT NULL REFERENCES device_types(id),
      device_brand_id INTEGER NOT NULL REFERENCES device_brands(id),
      created_at TEXT NOT NULL,
      UNIQUE(device_type_id, device_brand_id)
    );
    CREATE INDEX IF NOT EXISTS idx_device_type_brands_brand ON device_type_brands(device_brand_id);

    CREATE TABLE IF NOT EXISTS device_models (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_type_brand_id INTEGER NOT NULL REFERENCES device_type_brands(id),
      model_code TEXT NOT NULL,
      model_name TEXT NOT NULL,
      series TEXT,
      description TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(device_type_brand_id, model_code)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_device_models_brand_name ON device_models(device_type_brand_id, LOWER(model_name));

    CREATE TABLE IF NOT EXISTS protocols (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      protocol_family TEXT NOT NULL,
      description TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_protocols_lower_name ON protocols(LOWER(name));

    CREATE TABLE IF NOT EXISTS physical_interfaces (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      description TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_physical_interfaces_lower_name ON physical_interfaces(LOWER(name));

    CREATE TABLE IF NOT EXISTS device_protocol_support (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_model_id INTEGER NOT NULL REFERENCES device_models(id),
      protocol_id INTEGER NOT NULL REFERENCES protocols(id),
      physical_interface_id INTEGER NOT NULL REFERENCES physical_interfaces(id),
      support_status TEXT NOT NULL DEFAULT 'unverified',
      notes TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(device_model_id, protocol_id, physical_interface_id)
    );
    CREATE INDEX IF NOT EXISTS idx_dps_protocol ON device_protocol_support(protocol_id);
    CREATE INDEX IF NOT EXISTS idx_dps_interface ON device_protocol_support(physical_interface_id);

    -- Layer 2: Profiles, Points, Modbus Mappings & Defaults
    CREATE TABLE IF NOT EXISTS device_model_profiles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_protocol_support_id INTEGER NOT NULL REFERENCES device_protocol_support(id),
      profile_code TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      name TEXT NOT NULL,
      verification_status TEXT NOT NULL DEFAULT 'unverified',
      hardware_writes_enabled INTEGER NOT NULL DEFAULT 0,
      source_file TEXT NOT NULL,
      source_sha256 TEXT NOT NULL,
      source_row_count INTEGER NOT NULL,
      mapping_schema TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(device_protocol_support_id, profile_code, version)
    );

    CREATE TABLE IF NOT EXISTS device_profile_points (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_model_profile_id INTEGER NOT NULL REFERENCES device_model_profiles(id),
      point_code TEXT NOT NULL,
      name TEXT NOT NULL,
      data_type TEXT NOT NULL,
      unit TEXT,
      scale REAL NOT NULL DEFAULT 1,
      value_offset REAL,
      scaling_status TEXT NOT NULL DEFAULT 'source_defined',
      review_issues TEXT NOT NULL DEFAULT '[]',
      source_row_number INTEGER NOT NULL,
      source_record TEXT NOT NULL DEFAULT '{}',
      notes TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(device_model_profile_id, point_code),
      UNIQUE(device_model_profile_id, source_row_number)
    );

    CREATE TABLE IF NOT EXISTS protocol_point_mappings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_profile_point_id INTEGER NOT NULL UNIQUE REFERENCES device_profile_points(id),
      read_allowed INTEGER NOT NULL DEFAULT 1,
      write_allowed INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS modbus_point_mappings (
      protocol_point_mapping_id INTEGER PRIMARY KEY REFERENCES protocol_point_mappings(id),
      memory_area TEXT NOT NULL,
      wire_address INTEGER NOT NULL,
      original_address TEXT,
      original_address_format TEXT,
      original_addressing TEXT,
      address_format TEXT NOT NULL DEFAULT 'hex',
      address_convention TEXT NOT NULL DEFAULT 'zero_based',
      read_function_code INTEGER,
      write_function_code INTEGER,
      register_count INTEGER NOT NULL DEFAULT 1,
      word_order TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_modbus_area_addr ON modbus_point_mappings(memory_area, wire_address);

    CREATE TABLE IF NOT EXISTS device_profile_point_defaults (
      device_profile_point_id INTEGER PRIMARY KEY REFERENCES device_profile_points(id),
      enabled_default INTEGER NOT NULL DEFAULT 1,
      polling_ms INTEGER NOT NULL DEFAULT 1000,
      write_min REAL,
      write_max REAL,
      confirmation_required INTEGER NOT NULL DEFAULT 1,
      safe_test INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    -- Layer 3: Sources, Value Meanings, Commands & Steps
    CREATE TABLE IF NOT EXISTS device_profile_sources (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_model_profile_id INTEGER NOT NULL REFERENCES device_model_profiles(id),
      source_code TEXT NOT NULL,
      source_kind TEXT NOT NULL,
      title TEXT NOT NULL,
      document_identifier TEXT,
      revision TEXT,
      pages TEXT,
      url TEXT,
      evidence_filename TEXT,
      evidence_sha256 TEXT,
      evidence TEXT NOT NULL DEFAULT '[]',
      verification_status TEXT NOT NULL DEFAULT 'unverified',
      notes TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(device_model_profile_id, source_code)
    );

    CREATE TABLE IF NOT EXISTS device_point_value_definitions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_profile_point_id INTEGER NOT NULL REFERENCES device_profile_points(id),
      source_id INTEGER NOT NULL REFERENCES device_profile_sources(id),
      definition_code TEXT NOT NULL,
      definition_kind TEXT NOT NULL,
      raw_value INTEGER NOT NULL,
      bit_offset INTEGER,
      bit_width INTEGER,
      meaning TEXT NOT NULL,
      source_usage TEXT NOT NULL DEFAULT 'documented',
      source_row_number INTEGER NOT NULL,
      source_field TEXT NOT NULL,
      evidence_text TEXT NOT NULL,
      verification_status TEXT NOT NULL DEFAULT 'unverified',
      notes TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(device_profile_point_id, definition_code)
    );
    CREATE INDEX IF NOT EXISTS idx_dpvd_source ON device_point_value_definitions(source_id);

    CREATE TABLE IF NOT EXISTS device_profile_commands (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_model_profile_id INTEGER NOT NULL REFERENCES device_model_profiles(id),
      source_id INTEGER NOT NULL REFERENCES device_profile_sources(id),
      command_code TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT,
      source_completeness TEXT NOT NULL DEFAULT 'source_described',
      preconditions TEXT NOT NULL DEFAULT '[]',
      execution_enabled INTEGER NOT NULL DEFAULT 0,
      verification_status TEXT NOT NULL DEFAULT 'unverified',
      source_row_number INTEGER NOT NULL,
      source_field TEXT NOT NULL,
      evidence_text TEXT NOT NULL,
      notes TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(device_model_profile_id, command_code)
    );

    CREATE TABLE IF NOT EXISTS device_profile_command_steps (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_profile_command_id INTEGER NOT NULL REFERENCES device_profile_commands(id),
      device_profile_point_id INTEGER NOT NULL REFERENCES device_profile_points(id),
      value_definition_id INTEGER REFERENCES device_point_value_definitions(id),
      source_id INTEGER NOT NULL REFERENCES device_profile_sources(id),
      step_number INTEGER NOT NULL,
      step_kind TEXT NOT NULL,
      parameter_name TEXT,
      value_domain TEXT,
      instruction TEXT NOT NULL,
      source_row_number INTEGER NOT NULL,
      source_field TEXT NOT NULL,
      evidence_text TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(device_profile_command_id, step_number)
    );

    -- Layer 4: Protocol Import Schemas & Native Point Mappings
    CREATE TABLE IF NOT EXISTS protocol_import_schemas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      protocol_id INTEGER NOT NULL REFERENCES protocols(id),
      device_protocol_support_id INTEGER REFERENCES device_protocol_support(id),
      version INTEGER NOT NULL DEFAULT 1,
      schema_definition TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_pis_proto_ver ON protocol_import_schemas(protocol_id, version) WHERE device_protocol_support_id IS NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_pis_support_ver ON protocol_import_schemas(device_protocol_support_id, version) WHERE device_protocol_support_id IS NOT NULL;

    CREATE TABLE IF NOT EXISTS native_point_mappings (
      protocol_point_mapping_id INTEGER PRIMARY KEY REFERENCES protocol_point_mappings(id) ON DELETE CASCADE,
      device_model_profile_id INTEGER NOT NULL REFERENCES device_model_profiles(id),
      display_address TEXT NOT NULL,
      identity_key TEXT NOT NULL,
      mapping_fields TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_npm_profile_identity ON native_point_mappings(device_model_profile_id, identity_key);

    -- Protocol Packages & Signed Driver Artifacts
    CREATE TABLE IF NOT EXISTS ngx_protocol_packages (
      protocol_id INTEGER NOT NULL REFERENCES protocols(id) ON DELETE RESTRICT,
      version TEXT NOT NULL,
      adapter_id TEXT NOT NULL,
      manifest TEXT NOT NULL,
      selectable INTEGER NOT NULL DEFAULT 1,
      registered_at TEXT NOT NULL,
      PRIMARY KEY(protocol_id, version),
      UNIQUE(adapter_id, version)
    );

    CREATE TABLE IF NOT EXISTS ngx_driver_artifacts (
      adapter_id TEXT NOT NULL,
      version TEXT NOT NULL,
      archive BLOB NOT NULL,
      sha256 TEXT NOT NULL,
      public_key TEXT NOT NULL,
      PRIMARY KEY(adapter_id, version),
      FOREIGN KEY(adapter_id, version) REFERENCES ngx_protocol_packages(adapter_id, version) ON DELETE CASCADE
    );

    -- Persistent Communication Settings (per project/scope)
    CREATE TABLE IF NOT EXISTS communication_settings (
      scope TEXT PRIMARY KEY,
      config TEXT NOT NULL,
      revision TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
}

// ==================== UPSERT HELPERS ====================
function ensureRow(db, table, keyObj, dataObj = {}) {
  const keys = Object.keys(keyObj);
  const where = keys.map(k => (keyObj[k] === null ? `${k} IS NULL` : `${k} = ?`)).join(' AND ');
  const keyVals = keys.filter(k => keyObj[k] !== null).map(k => keyObj[k]);
  const existing = db.prepare(`SELECT * FROM ${table} WHERE ${where}`).get(...keyVals);
  if (existing) return existing;

  const ts = nowIso();
  const hasUpdated = table !== 'device_type_brands' && table !== 'ngx_protocol_packages' && table !== 'ngx_driver_artifacts';
  const hasCreated = table !== 'ngx_protocol_packages' && table !== 'ngx_driver_artifacts';
  const merged = { ...keyObj, ...dataObj };
  if (hasCreated && merged.created_at === undefined) merged.created_at = ts;
  if (hasUpdated && merged.updated_at === undefined) merged.updated_at = ts;

  const cols = Object.keys(merged);
  const vals = cols.map(c => {
    const v = merged[c];
    if (v === undefined) return null;
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (v !== null && typeof v === 'object' && !(v instanceof Uint8Array) && !Buffer.isBuffer(v)) {
      return JSON.stringify(v);
    }
    return v;
  });
  const placeholders = cols.map(() => '?').join(', ');
  db.prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${placeholders})`).run(...vals);
  return db.prepare(`SELECT * FROM ${table} WHERE ${where}`).get(...keyVals);
}

// ==================== STEP A: SEED ALL PROTOCOL PACKAGES & LOAD PLUGINS ====================
async function seedProtocolPackages(db) {
  const loadedPlugins = [];
  let installedCount = 0;

  // 1. Register built-in protocols first (exact ngx.protocol-package/v1 schema)
  const builtins = [
    {
      manifest: {
        format: 'ngx.protocol-package/v1',
        protocolId: 'modbus-tcp',
        displayName: 'Modbus TCP',
        version: '1.0.0',
        hostApi: 1,
        adapter: 'builtin/modbus-tcp@1',
      },
    },
    {
      manifest: {
        format: 'ngx.protocol-package/v1',
        protocolId: 'modbus-rtu',
        displayName: 'Modbus RTU',
        version: '1.0.0',
        hostApi: 1,
        adapter: 'builtin/modbus-rtu@1',
      },
    },
    {
      manifest: {
        format: 'ngx.protocol-package/v1',
        protocolId: 'siemens-s7',
        displayName: 'Siemens S7',
        version: '1.0.0',
        hostApi: 1,
        adapter: 'builtin/siemens-s7@1',
      },
    },
    {
      manifest: {
        format: 'ngx.protocol-package/v1',
        protocolId: 'mqtt',
        displayName: 'MQTT',
        version: '1.0.0',
        hostApi: 1,
        adapter: 'builtin/mqtt@1',
      },
    },
    {
      manifest: {
        format: 'ngx.protocol-package/v1',
        protocolId: 'tcp-json',
        displayName: 'NGX JSON Lines (TCP)',
        version: '1.0.0',
        hostApi: 1,
        adapter: 'builtin/tcp-json@1',
      },
    },
    {
      manifest: {
        format: 'ngx.protocol-package/v1',
        protocolId: nativeOpcUaId,
        displayName: 'OPC UA (Read / Write)',
        version: '1.0.0',
        hostApi: 1,
        adapter: 'builtin/opc-ua-native@1',
      },
    },
  ];

  const isOptionalRuntimeDepError = (err) => {
    const msg = String(err?.message || err || '');
    return /Required runtime dependency is missing|runtime dependency.*unavailable|node-opcua dependency|Cannot find package|ERR_MODULE_NOT_FOUND/i.test(msg);
  };

  for (const item of builtins) {
    let details;
    try {
      details = await resolvePackage(item.manifest);
    } catch (err) {
      if (isOptionalRuntimeDepError(err)) {
        console.warn(`[MERGE-CATALOG] Skipped builtin protocol ${item.manifest.protocolId} (optional dependency missing): ${err?.message || err}`);
        continue;
      }
      throw err;
    }
    const protoRow = ensureRow(
      db,
      'protocols',
      { code: details.code },
      { name: item.manifest.displayName, protocol_family: details.family, is_active: 1 }
    );
    ensureRow(
      db,
      'ngx_protocol_packages',
      { protocol_id: protoRow.id, version: item.manifest.version },
      {
        adapter_id: item.manifest.protocolId,
        manifest: item.manifest,
        selectable: 1,
        registered_at: nowIso(),
      }
    );
    installedCount++;
  }

  // 2. Load & verify every signed .ngxdriver archive in protocol-packages/
  if (fs.existsSync(PACKAGES_DIR)) {
    const files = (await readdir(PACKAGES_DIR)).filter(f => f.endsWith('.ngxdriver')).sort();
    for (const file of files) {
      const fullPath = path.join(PACKAGES_DIR, file);
      const archive = await readFile(fullPath);
      let verified;
      try {
        verified = await verifyDriverArchive(archive);
      } catch (err) {
        if (isOptionalRuntimeDepError(err)) {
          console.warn(`[MERGE-CATALOG] Skipped driver archive ${file} (optional dependency missing): ${err?.message || err}`);
          continue;
        }
        throw err;
      }
      const storedManifest = verified.registration ?? verified.manifest;
      const details = verified.details;
      const protoRow = ensureRow(
        db,
        'protocols',
        { code: details.code },
        { name: storedManifest.displayName.trim(), protocol_family: details.family, is_active: 1 }
      );
      ensureRow(
        db,
        'ngx_protocol_packages',
        { protocol_id: protoRow.id, version: storedManifest.version },
        {
          adapter_id: storedManifest.protocolId,
          manifest: storedManifest,
          selectable: 1,
          registered_at: nowIso(),
        }
      );
      ensureRow(
        db,
        'ngx_driver_artifacts',
        { adapter_id: storedManifest.protocolId, version: storedManifest.version },
        {
          archive: Buffer.from(verified.archive),
          sha256: verified.sha256,
          public_key: verified.publicKey,
        }
      );
      if (verified.manifest.format === driverFormat) {
        const record = { ...verified, selectable: true, catalogId: protoRow.id };
        loadedPlugins.push(record);
        cachedVerifiedDrivers.set(`${verified.manifest.protocolId}/${verified.manifest.version}`, record);
      }
      installedCount++;
    }
  }

  // 3. Also load any previously stored .ngxdriver artifacts from SQLite (in case user added more)
  const artifactRows = db.prepare(`
    SELECT v.manifest, v.selectable, v.protocol_id AS catalogId, a.archive, a.sha256, a.public_key
    FROM ngx_protocol_packages v
    JOIN ngx_driver_artifacts a ON a.adapter_id = v.adapter_id AND a.version = v.version
  `).all();

  const pluginMap = new Map(loadedPlugins.map(p => [`${p.manifest.protocolId}/${p.manifest.version}`, p]));
  for (const row of artifactRows) {
    const m = JSON.parse(row.manifest);
    if (m.format !== driverFormat) continue;
    const key = `${m.protocolId}/${m.version}`;
    if (pluginMap.has(key)) continue;
    try {
      const verified = await verifyDriverArchive(Buffer.from(row.archive), { publicKey: row.public_key });
      const rec = { ...verified, selectable: Boolean(row.selectable), catalogId: row.catalogId };
      pluginMap.set(key, rec);
      cachedVerifiedDrivers.set(key, rec);
    } catch (err) {
      console.warn(`[MERGE-CATALOG] Skipped stored driver ${key}: ${err.message}`);
    }
  }

  setDriverPlugins([...pluginMap.values()]);
  return { installedCount, pluginCount: pluginMap.size };
}

// ==================== STEP B: SEED 6 VFD CSV PROFILES (LAYERS 1, 2, 3) ====================
async function seedVfdCsvCatalog(db) {
  const layer2Plan = await buildCsvLayer2Plan();
  const layer3Plan = buildKnowledgePlan(layer2Plan);

  const vfdType = ensureRow(db, 'device_types', { code: 'VFD' }, { name: 'VFD', is_active: 1 });
  const modbusRtu = ensureRow(db, 'protocols', { code: 'MODBUS_RTU' }, { name: 'Modbus RTU (RS-485)', protocol_family: 'MODBUS', is_active: 1 });
  const rs485 = ensureRow(db, 'physical_interfaces', { code: 'RS485' }, { name: 'RS-485', is_active: 1 });

  let profileCount = 0;
  let pointCount = 0;

  for (let idx = 0; idx < layer2Plan.profiles.length; idx++) {
    const l2 = layer2Plan.profiles[idx];
    const item = layer3Plan.profiles.find(p => p.source.brandCode === l2.source.brandCode && p.source.modelCode === l2.source.modelCode) || { sources: [], definitions: [], commands: [] };
    const src = l2.source;
    const brand = ensureRow(db, 'device_brands', { code: src.brandCode }, { name: src.brand, is_active: 1 });
    const tb = ensureRow(db, 'device_type_brands', { device_type_id: vfdType.id, device_brand_id: brand.id });
    const model = ensureRow(
      db,
      'device_models',
      { device_type_brand_id: tb.id, model_code: src.modelCode },
      { model_name: src.model, series: src.series || src.model, is_active: 1 }
    );
    const support = ensureRow(
      db,
      'device_protocol_support',
      { device_model_id: model.id, protocol_id: modbusRtu.id, physical_interface_id: rs485.id },
      { support_status: 'unverified' }
    );
    const pMeta = l2.profile;
    const profile = ensureRow(
      db,
      'device_model_profiles',
      { device_protocol_support_id: support.id, profile_code: pMeta.profile_code, version: pMeta.version },
      {
        name: pMeta.name,
        verification_status: pMeta.verification_status,
        hardware_writes_enabled: 0,
        source_file: pMeta.source_file,
        source_sha256: pMeta.source_sha256,
        source_row_count: pMeta.source_row_count,
        mapping_schema: null,
      }
    );
    profileCount++;

    const pointIdByCode = new Map();
    for (const pt of l2.points) {
      const ptRow = ensureRow(
        db,
        'device_profile_points',
        { device_model_profile_id: profile.id, point_code: pt.point.point_code },
        {
          name: pt.point.name,
          data_type: pt.point.data_type,
          unit: pt.point.unit,
          scale: pt.point.scale,
          value_offset: pt.point.value_offset,
          scaling_status: pt.point.scaling_status,
          review_issues: pt.point.review_issues,
          source_row_number: pt.point.source_row_number,
          source_record: pt.point.source_record,
          notes: pt.point.notes,
        }
      );
      pointIdByCode.set(pt.point.point_code, ptRow.id);
      const mapRow = ensureRow(
        db,
        'protocol_point_mappings',
        { device_profile_point_id: ptRow.id },
        { read_allowed: pt.mapping.read_allowed ? 1 : 0, write_allowed: pt.mapping.write_allowed ? 1 : 0 }
      );
      ensureRow(db, 'modbus_point_mappings', { protocol_point_mapping_id: mapRow.id }, pt.modbus);
      ensureRow(db, 'device_profile_point_defaults', { device_profile_point_id: ptRow.id }, pt.defaults);
      pointCount++;
    }

    // Layer 3: Sources, Value Definitions, Commands & Steps
    const sourceIdByCode = new Map();
    for (const s of item.sources) {
      const { source_code, ...vals } = s;
      const sRow = ensureRow(db, 'device_profile_sources', { device_model_profile_id: profile.id, source_code }, vals);
      sourceIdByCode.set(source_code, sRow.id);
    }

    const defIdByKey = new Map();
    for (const d of item.definitions) {
      const { point_code, definition_code, source_code, ...vals } = d;
      const ptId = pointIdByCode.get(point_code);
      if (!ptId) continue;
      const dRow = ensureRow(
        db,
        'device_point_value_definitions',
        { device_profile_point_id: ptId, definition_code },
        { ...vals, source_id: sourceIdByCode.get(source_code) }
      );
      defIdByKey.set(`${point_code}/${definition_code}`, dRow.id);
    }

    for (const cmd of item.commands) {
      const { command_code, source_code, steps, ...vals } = cmd;
      const cmdRow = ensureRow(
        db,
        'device_profile_commands',
        { device_model_profile_id: profile.id, command_code },
        { ...vals, source_id: sourceIdByCode.get(source_code) }
      );
      for (const st of steps) {
        const { point_code, definition_code, source_code: stSrc, step_number, ...stVals } = st;
        ensureRow(
          db,
          'device_profile_command_steps',
          { device_profile_command_id: cmdRow.id, step_number },
          {
            ...stVals,
            device_profile_point_id: pointIdByCode.get(point_code),
            value_definition_id: definition_code ? (defIdByKey.get(`${point_code}/${definition_code}`) ?? null) : null,
            source_id: sourceIdByCode.get(stSrc),
          }
        );
      }
    }
  }

  return { profileCount, pointCount };
}

// ==================== STEP C & D: SEED INDUSTRIAL MODELS + BELIMO VAV ====================
const PORT_CODES = { 'RS-232': 'RS232', 'RS-485': 'RS485', Ethernet: 'ETHERNET', 'TTL UART': 'TTL_UART', 'MP-Bus': 'MP_BUS' };

function makeSourceRow(model, point) {
  const fields = point.mapping ?? { [model.field]: point.value };
  return {
    name: point.name,
    pointCode: point.code,
    dataType: point.dataType,
    unit: point.unit ?? '',
    scale: '1',
    access: point.access ?? 'R',
    enabled: String(point.enabled ?? false),
    notes: point.notes,
    ...Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, String(v)])),
  };
}

function seedNativeReadoutModel(db, model, provenance) {
  const { filename, digest, profileCode, profileVersion = 1, driverVersion = '1.0.0', name } = provenance;
  const identityFields = model.identityFields ?? [model.field];
  const pkgRow = db.prepare(`
    SELECT p.id, p.code, p.protocol_family, v.manifest
    FROM ngx_protocol_packages v
    JOIN protocols p ON p.id = v.protocol_id
    WHERE v.adapter_id = ? AND v.version = ? AND v.selectable = 1 AND p.is_active = 1
  `).get(model.protocol, driverVersion);

  if (!pkgRow) {
    throw new Error(`Protocol package ${model.protocol}@${driverVersion} not installed before seeding ${model.model}`);
  }
  const pkg = { ...pkgRow, manifest: JSON.parse(pkgRow.manifest) };

  const type = ensureRow(db, 'device_types', { code: toCode(model.type) }, { name: model.type, is_active: 1 });
  const brand = ensureRow(db, 'device_brands', { code: toCode(model.brand) }, { name: model.brand, is_active: 1 });
  const port = ensureRow(db, 'physical_interfaces', { code: PORT_CODES[model.port] || toCode(model.port) }, { name: model.port, is_active: 1 });
  const tb = ensureRow(db, 'device_type_brands', { device_type_id: type.id, device_brand_id: brand.id });
  const device = ensureRow(
    db,
    'device_models',
    { device_type_brand_id: tb.id, model_code: toCode(model.model) },
    { model_name: model.model, series: model.series || model.model, is_active: 1 }
  );
  const support = ensureRow(
    db,
    'device_protocol_support',
    { device_model_id: device.id, protocol_id: pkg.id, physical_interface_id: port.id },
    { support_status: 'unverified', notes: model.setup || null }
  );

  const definition = { mappingSchema: pkg.manifest.mappingSchema, identityFields, dataTypes: pkg.manifest.dataTypes };
  const regSchema = ensureRow(
    db,
    'protocol_import_schemas',
    { protocol_id: pkg.id, device_protocol_support_id: support.id, version: profileVersion },
    { schema_definition: definition }
  );
  const schema = nativeSchema(pkg, { ...regSchema, schema_definition: JSON.parse(regSchema.schema_definition) });

  const profile = ensureRow(
    db,
    'device_model_profiles',
    { device_protocol_support_id: support.id, profile_code: profileCode, version: profileVersion },
    {
      name: name ?? `${model.brand} ${model.model} readouts`,
      verification_status: 'unverified',
      hardware_writes_enabled: 0,
      source_file: filename,
      source_sha256: digest,
      source_row_count: model.points.length,
      mapping_schema: schema,
    }
  );

  const storedPoints = [];
  for (const [i, pt] of model.points.entries()) {
    const original = makeSourceRow(model, pt);
    const cols = nativeColumns(Object.keys(original), undefined, schema);
    const parsed = nativePoint(original, cols, i, schema, identityFields);
    if (parsed.errors.length) {
      throw new Error(`${model.model} ${pt.code}: ${parsed.errors.join(' ')}`);
    }
    const n = parsed.normalized;
    const { point_code, ...ptData } = n.point;
    const ptRow = ensureRow(
      db,
      'device_profile_points',
      { device_model_profile_id: profile.id, point_code },
      { ...ptData, scaling_status: 'source_defined' }
    );
    const mapRow = ensureRow(db, 'protocol_point_mappings', { device_profile_point_id: ptRow.id }, n.mapping);
    ensureRow(
      db,
      'native_point_mappings',
      { protocol_point_mapping_id: mapRow.id },
      { ...n.nativeMapping, device_model_profile_id: profile.id }
    );
    ensureRow(db, 'device_profile_point_defaults', { device_profile_point_id: ptRow.id }, n.defaults);
    storedPoints.push(ptRow);
  }

  const evidence = storedPoints.map(p => ({ row: p.source_row_number, field: 'notes', text: p.notes }));
  let lastSource = null;
  for (const [i, item] of (model.sources || []).entries()) {
    lastSource = ensureRow(
      db,
      'device_profile_sources',
      { device_model_profile_id: profile.id, source_code: `REFERENCE_${i + 1}` },
      {
        source_kind: 'manual_reference',
        title: item.name,
        url: item.url,
        evidence_filename: filename,
        evidence_sha256: digest,
        evidence,
        notes: 'References document the model and protocol. SHA-256 identifies the local UTF-8/LF seed file.',
      }
    );
  }

  for (const [i, pt] of model.points.entries()) {
    for (const flag of pt.flags ?? []) {
      if (!lastSource) continue;
      ensureRow(
        db,
        'device_point_value_definitions',
        { device_profile_point_id: storedPoints[i].id, definition_code: flag.code },
        {
          definition_kind: 'bit',
          raw_value: 1,
          bit_offset: flag.bit,
          bit_width: 1,
          meaning: flag.meaning,
          source_id: lastSource.id,
          source_row_number: i + 1,
          source_field: 'notes',
          evidence_text: flag.evidence,
          source_usage: 'documented',
        }
      );
    }
  }

  return storedPoints.length;
}

async function seedIndustrialAndBelimo(db) {
  let industrialModels = 0;
  let industrialPoints = 0;

  // 15 Industrial readout models
  const indFile = 'industrial-models.json';
  const indRaw = (await readFile(path.join(CATALOG_SOURCES_DIR, indFile), 'utf8')).replaceAll('\r\n', '\n');
  const indDigest = createHash('sha256').update(indRaw).digest('hex');
  const indList = JSON.parse(indRaw);
  for (const model of indList) {
    industrialPoints += seedNativeReadoutModel(db, model, {
      filename: indFile,
      digest: indDigest,
      profileCode: 'INDUSTRIAL_READOUT',
      profileVersion: 1,
      driverVersion: '1.0.0',
    });
    industrialModels++;
  }

  // BELIMO LMV-D3-MFT-RM (MP-Bus identity)
  const vavType = ensureRow(db, 'device_types', { code: 'VAV_CONTROLLER' }, { name: 'VAV controller', is_active: 1 });
  const belimoBrand = ensureRow(db, 'device_brands', { code: 'BELIMO' }, { name: 'BELIMO', is_active: 1 });
  const belimoTb = ensureRow(db, 'device_type_brands', { device_type_id: vavType.id, device_brand_id: belimoBrand.id });
  const lmvModel = ensureRow(
    db,
    'device_models',
    { device_type_brand_id: belimoTb.id, model_code: 'LMV-D3-MFT-RM' },
    {
      model_name: 'LMV-D3-MFT-RM',
      series: 'VAV-Compact D3',
      is_active: 1,
      description: '24 V AC/DC VAV controller with differential pressure sensor and 5 Nm damper actuator. Native digital interface is MP-Bus; use BACnet MS/TP via compatible gateway or T24-V02BAC room controller.',
    }
  );
  const mpBusProto = ensureRow(db, 'protocols', { code: 'MP_BUS' }, { name: 'MP-Bus', protocol_family: 'MP_BUS', is_active: 1 });
  const mpBusPort = ensureRow(db, 'physical_interfaces', { code: 'MP_BUS' }, { name: 'MP-Bus', is_active: 1 });
  ensureRow(
    db,
    'device_protocol_support',
    { device_model_id: lmvModel.id, protocol_id: mpBusProto.id, physical_interface_id: mpBusPort.id },
    { notes: 'UK24BAC gateway and T24-V42BAC/T24-V02BAC room controllers expose BACnet objects for connected MP-Bus actuators.' }
  );

  // BELIMO T24-V02BAC (BACnet MS/TP 30 process points)
  const belimoFile = 'belimo-t24-v02bac.json';
  const belimoRaw = (await readFile(path.join(CATALOG_SOURCES_DIR, belimoFile), 'utf8')).replaceAll('\r\n', '\n');
  const belimoDigest = createHash('sha256').update(belimoRaw).digest('hex');
  const { objects, url, source: title } = JSON.parse(belimoRaw);
  const belimoModel = {
    type: 'VAV controller',
    brand: 'BELIMO',
    model: 'T24-V02BAC',
    port: 'RS-485',
    protocol: 'bacnet-mstp',
    identityFields: ['objectType', 'objectInstance', 'propertyId'],
    sources: [{ name: title, url }],
    setup: 'T24-V02BAC room controller is the BACnet MS/TP endpoint for connected BELIMO VAV-Compact devices including LMV-D3-MFT-RM on MP-Bus.',
    points: objects.map(({ name, type, instance, unit, notes, access }) => ({
      name,
      code: name.toUpperCase(),
      dataType: [3, 5].includes(type) ? 'boolean' : 'number',
      unit,
      notes,
      access: access ?? 'R',
      enabled: true,
      mapping: { objectType: type, objectInstance: instance, propertyId: 85 },
    })),
  };
  const belimoPoints = seedNativeReadoutModel(db, belimoModel, {
    filename: belimoFile,
    digest: belimoDigest,
    name: 'BELIMO T24-V02BAC process points (v3)',
    profileCode: 'T24_BACNET_READOUT',
    profileVersion: 3,
    driverVersion: '1.1.1',
  });

  return { industrialModels, industrialPoints, belimoPoints };
}

// ==================== STEP E: SEED ALLEN-BRADLEY MICROLOGIX (ETHERNET/IP, DNP3 TCP, DNP3 RS-485) ====================
function seedMicroLogixProtocolCatalog(db) {
  const plcType = ensureRow(db, 'device_types', { code: 'PLC' }, { name: 'PLC', is_active: 1 });
  const abBrand = ensureRow(
    db,
    'device_brands',
    { code: 'ALLEN_BRADLEY' },
    {
      name: 'Allen-Bradley',
      description: 'Allen-Bradley (Rockwell Automation) industrial PLCs and automation controllers.',
      is_active: 1,
    }
  );
  const tb = ensureRow(db, 'device_type_brands', { device_type_id: plcType.id, device_brand_id: abBrand.id });
  const model = ensureRow(
    db,
    'device_models',
    { device_type_brand_id: tb.id, model_code: 'MICROLOGIX' },
    {
      model_name: 'MicroLogix',
      series: 'MicroLogix 1400',
      description: 'Allen-Bradley MicroLogix PLC supporting EtherNet/IP (CIP/PCCC), DNP3 over IP, and DNP3 Serial (RS-485) with live auto-discovery and confirmed read/write.',
      is_active: 1,
    }
  );

  const entries = [
    {
      adapterId: 'ethernet-ip',
      version: '1.0.0',
      ifaceCode: 'ETHERNET',
      ifaceName: 'Ethernet',
      identityFields: ['addressMode', 'tagName', 'pcccAddress', 'cipClass', 'cipInstance', 'cipAttribute'],
      profileName: 'Allen-Bradley MicroLogix · EtherNet/IP (Live Auto-Discovery)',
      notes: 'Connect over Ethernet TCP port 44818. Auto-discovers configured PLC tags/data tables without CSV and supports confirmed read/write.',
    },
    {
      adapterId: 'dnp3-tcp',
      version: '1.0.0',
      ifaceCode: 'ETHERNET',
      ifaceName: 'Ethernet',
      identityFields: ['pointGroup', 'pointIndex'],
      profileName: 'Allen-Bradley MicroLogix · DNP3 over IP (Live Auto-Discovery)',
      notes: 'Connect over Ethernet TCP port 20000 (IEEE 1815). Class 0 Integrity Poll auto-discovers configured BI/BO/AI/AO/CI points without CSV and supports Direct/SBO confirmed writes.',
    },
    {
      adapterId: 'dnp3-serial',
      version: '1.0.0',
      ifaceCode: 'RS485',
      ifaceName: 'RS-485',
      identityFields: ['pointGroup', 'pointIndex'],
      profileName: 'Allen-Bradley MicroLogix · DNP3 Serial RS-485 (Live Auto-Discovery)',
      notes: 'Connect over RS-485 serial (Channel 0 DNP3 Slave, 8 data bits). Class 0 Integrity Poll auto-discovers configured BI/BO/AI/AO/CI points without CSV and supports Direct/SBO confirmed writes.',
    },
  ];

  let linkedSupports = 0;
  for (const item of entries) {
    const pkgRow = db.prepare(`
      SELECT p.id, p.code, p.protocol_family, v.manifest, a.sha256
      FROM ngx_protocol_packages v
      JOIN protocols p ON p.id = v.protocol_id
      LEFT JOIN ngx_driver_artifacts a ON a.adapter_id = v.adapter_id AND a.version = v.version
      WHERE v.adapter_id = ? AND v.version = ? AND v.selectable = 1 AND p.is_active = 1
    `).get(item.adapterId, item.version);
    if (!pkgRow) continue;

    const pkg = { ...pkgRow, manifest: JSON.parse(pkgRow.manifest) };
    const iface = ensureRow(db, 'physical_interfaces', { code: item.ifaceCode }, { name: item.ifaceName, is_active: 1 });
    const support = ensureRow(
      db,
      'device_protocol_support',
      { device_model_id: model.id, protocol_id: pkg.id, physical_interface_id: iface.id },
      { support_status: 'verified', notes: item.notes }
    );
    const definition = {
      mappingSchema: pkg.manifest.mappingSchema,
      identityFields: item.identityFields,
      dataTypes: pkg.manifest.dataTypes,
    };
    const regSchema = ensureRow(
      db,
      'protocol_import_schemas',
      { protocol_id: pkg.id, device_protocol_support_id: support.id, version: 1 },
      { schema_definition: definition }
    );
    const schema = nativeSchema(pkg, { ...regSchema, schema_definition: JSON.parse(regSchema.schema_definition) });
    ensureRow(
      db,
      'device_model_profiles',
      { device_protocol_support_id: support.id, profile_code: 'LIVE_AUTO_DISCOVERY', version: 1 },
      {
        name: item.profileName,
        verification_status: 'verified',
        hardware_writes_enabled: 1,
        source_file: `protocol-packages/${item.adapterId}.ngxdriver`,
        source_sha256: pkgRow.sha256 || sha256(Buffer.from(item.adapterId)),
        source_row_count: 0,
        mapping_schema: schema,
      }
    );
    linkedSupports++;
  }

  return { microLogixModelId: model.id, linkedSupports };
}

const FULL_CATALOG_SNAPSHOT_FILE = 'full-catalog-snapshot.json.gz';
const SNAPSHOT_ALLOWED_TABLES = new Set([
  'device_types',
  'device_brands',
  'device_type_brands',
  'device_models',
  'protocols',
  'physical_interfaces',
  'device_protocol_support',
  'protocol_import_schemas',
  'device_model_profiles',
  'device_profile_points',
  'protocol_point_mappings',
  'modbus_point_mappings',
  'native_point_mappings',
  'device_profile_point_defaults',
  'device_profile_sources',
  'device_point_value_definitions',
  'device_profile_commands',
  'device_profile_command_steps',
]);

function seedFullCatalogSnapshotIfPresent(db) {
  const snapshotPath = path.join(CATALOG_SOURCES_DIR, FULL_CATALOG_SNAPSHOT_FILE);
  if (!fs.existsSync(snapshotPath)) return false;

  const rawBuf = gunzipSync(fs.readFileSync(snapshotPath));
  const snapshot = JSON.parse(rawBuf.toString('utf8'));
  if (!snapshot || snapshot.format !== 'merge-scada-catalog-snapshot-v1' || !snapshot.tables) {
    return false;
  }

  const order = Array.isArray(snapshot.tableOrder) ? snapshot.tableOrder : [...SNAPSHOT_ALLOWED_TABLES];
  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec('BEGIN IMMEDIATE;');
  try {
    for (const table of [...order].reverse()) {
      if (!SNAPSHOT_ALLOWED_TABLES.has(table)) continue;
      db.exec(`DELETE FROM ${table};`);
    }
    for (const table of order) {
      if (!SNAPSHOT_ALLOWED_TABLES.has(table)) continue;
      const entry = snapshot.tables[table];
      if (!entry || !Array.isArray(entry.columns) || !Array.isArray(entry.rows) || entry.rows.length === 0) continue;
      const validCols = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
      const colIndexes = [];
      const cols = [];
      entry.columns.forEach((c, idx) => {
        if (validCols.has(c)) {
          cols.push(c);
          colIndexes.push(idx);
        }
      });
      if (!cols.length) continue;
      const placeholders = cols.map(() => '?').join(', ');
      const stmt = db.prepare(`INSERT OR REPLACE INTO ${table} (${cols.join(', ')}) VALUES (${placeholders})`);
      for (const row of entry.rows) {
        stmt.run(...colIndexes.map((idx) => (row[idx] === undefined ? null : row[idx])));
      }
    }
    db.prepare(`
      INSERT INTO catalog_schema_meta(key, value, updated_at) VALUES ('pg_full_sync', 'true', ?)
      ON CONFLICT(key) DO UPDATE SET value = 'true', updated_at = excluded.updated_at
    `).run(nowIso());
    db.exec('COMMIT;');
  } catch (err) {
    try { db.exec('ROLLBACK;'); } catch {}
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
  return true;
}

// ==================== PUBLIC INITIALIZATION ====================
export async function initMergeCatalogDb(dataDir = path.join(ROOT_DIR, 'data')) {
  fs.mkdirSync(dataDir, { recursive: true });
  const target = path.join(dataDir, 'ngx3-state.sqlite');
  if (!catalogDb || catalogDbPath !== target) {
    if (catalogDb) {
      try { catalogDb.close(); } catch {}
    }
    catalogDb = new DatabaseSync(target);
    catalogDbPath = target;
  }

  createSchema(catalogDb);

  // If this is a fresh DB (e.g. extracted GitHub ZIP) and the compressed full catalog snapshot exists,
  // restore all 71 profiles / 46,503 points cleanly before linking protocol packages.
  const preSyncedMeta = catalogDb.prepare("SELECT value FROM catalog_schema_meta WHERE key = 'pg_full_sync'").get();
  const preExistingPoints = Number(catalogDb.prepare('SELECT COUNT(*) AS c FROM device_profile_points').get().c);
  if (!(preSyncedMeta?.value === 'true' && preExistingPoints >= 125) && preExistingPoints === 0) {
    seedFullCatalogSnapshotIfPresent(catalogDb);
  }

  // Always verify & load protocol packages + signed .ngxdriver plugins into memory
  const pkgStats = await seedProtocolPackages(catalogDb);

  // If full catalog snapshot (17 types, 28 brands, 58 models, 71 profiles, 46,503 points) is already synced in SQLite,
  // preserve it intact without re-running the 22-profile baseline seeder!
  const syncedMeta = catalogDb.prepare("SELECT value FROM catalog_schema_meta WHERE key = 'pg_full_sync'").get();
  const existingPoints = Number(catalogDb.prepare('SELECT COUNT(*) AS c FROM device_profile_points').get().c);
  let vfdStats = { profileCount: 0, pointCount: 0 };
  let indStats = { industrialModels: 0, industrialPoints: 0, belimoPoints: 0 };
  if (!(syncedMeta?.value === 'true' && existingPoints >= 125)) {
    vfdStats = await seedVfdCsvCatalog(catalogDb);
    indStats = await seedIndustrialAndBelimo(catalogDb);
  }

  // Idempotently ensure Allen-Bradley MicroLogix PLC (EtherNet/IP, DNP3 over IP, DNP3 Serial RS-485)
  // is seeded into the existing SQLite catalog without touching any existing brands/models/points.
  const microLogixStats = seedMicroLogixProtocolCatalog(catalogDb);

  const counts = getTableCounts();
  catalogDb.prepare(`
    INSERT INTO catalog_schema_meta(key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `).run('schema_version', '4', nowIso());

  lastSeedSummary = {
    ok: true,
    dbPath: target,
    schemaVersion: 4,
    ...pkgStats,
    ...vfdStats,
    ...indStats,
    ...microLogixStats,
    counts,
  };
  return lastSeedSummary;
}

export async function reloadProtocolPackages() {
  const db = getMergeCatalogDb();
  return seedProtocolPackages(db);
}

export function getMergeCatalogDb() {
  if (!catalogDb) throw new Error('Merge catalog SQLite DB not initialized. Call initMergeCatalogDb() first.');
  return catalogDb;
}

export function getTableCounts() {
  const db = getMergeCatalogDb();
  const tables = [
    'device_types', 'device_brands', 'device_type_brands', 'device_models',
    'protocols', 'physical_interfaces', 'device_protocol_support',
    'device_model_profiles', 'device_profile_points', 'protocol_point_mappings',
    'modbus_point_mappings', 'native_point_mappings', 'device_profile_point_defaults',
    'device_profile_sources', 'device_point_value_definitions',
    'device_profile_commands', 'device_profile_command_steps',
    'protocol_import_schemas', 'ngx_protocol_packages', 'ngx_driver_artifacts',
  ];
  const counts = {};
  for (const t of tables) {
    counts[t] = Number(db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get().c);
  }
  return counts;
}

// ==================== QUERY & SEARCH APIs FOR UI ====================
export function getCatalogOverview() {
  const db = getMergeCatalogDb();
  const counts = getTableCounts();

  const types = db.prepare('SELECT * FROM device_types ORDER BY name').all();
  const brands = db.prepare('SELECT * FROM device_brands ORDER BY name').all();
  const protocols = db.prepare('SELECT * FROM protocols ORDER BY name').all();
  const interfaces = db.prepare('SELECT * FROM physical_interfaces ORDER BY name').all();

  const profiles = db.prepare(`
    SELECT
      pr.id AS profileId,
      pr.profile_code AS profileCode,
      pr.version,
      pr.name AS profileName,
      pr.verification_status AS verificationStatus,
      pr.source_file AS sourceFile,
      pr.source_row_count AS sourceRowCount,
      m.id AS modelId,
      m.model_code AS modelCode,
      m.model_name AS modelName,
      m.series,
      m.description AS modelDescription,
      b.id AS brandId,
      b.code AS brandCode,
      b.name AS brandName,
      t.id AS typeId,
      t.code AS typeCode,
      t.name AS typeName,
      p.id AS protocolId,
      p.code AS protocolCode,
      p.name AS protocolName,
      p.protocol_family AS protocolFamily,
      pi.code AS interfaceCode,
      pi.name AS interfaceName,
      s.id AS supportId,
      s.support_status AS supportStatus,
      s.notes AS supportNotes,
      (SELECT COUNT(*) FROM device_profile_points pt WHERE pt.device_model_profile_id = pr.id) AS pointCount,
      (SELECT COUNT(*) FROM device_profile_sources ps WHERE ps.device_model_profile_id = pr.id) AS sourceCount,
      (SELECT COUNT(*) FROM device_profile_commands pc WHERE pc.device_model_profile_id = pr.id) AS commandCount,
      (SELECT COUNT(*) FROM device_point_value_definitions vd
         JOIN device_profile_points pt2 ON pt2.id = vd.device_profile_point_id
         WHERE pt2.device_model_profile_id = pr.id) AS valueDefCount,
      (SELECT adapter_id FROM ngx_protocol_packages pkg WHERE pkg.protocol_id = p.id ORDER BY pkg.version DESC LIMIT 1) AS adapterId,
      (SELECT version FROM ngx_protocol_packages pkg WHERE pkg.protocol_id = p.id ORDER BY pkg.version DESC LIMIT 1) AS adapterVersion
    FROM device_model_profiles pr
    JOIN device_protocol_support s ON s.id = pr.device_protocol_support_id
    JOIN device_models m ON m.id = s.device_model_id
    JOIN device_type_brands tb ON tb.id = m.device_type_brand_id
    JOIN device_brands b ON b.id = tb.device_brand_id
    JOIN device_types t ON t.id = tb.device_type_id
    JOIN protocols p ON p.id = s.protocol_id
    JOIN physical_interfaces pi ON pi.id = s.physical_interface_id
    ORDER BY b.name, m.model_name, pr.version DESC
  `).all();

  // Also include models without profiles (e.g., BELIMO LMV-D3-MFT-RM on MP-Bus)
  const modelsWithoutProfiles = db.prepare(`
    SELECT
      NULL AS profileId,
      NULL AS profileCode,
      NULL AS version,
      'Documentation / Identity Only' AS profileName,
      s.support_status AS verificationStatus,
      NULL AS sourceFile,
      0 AS sourceRowCount,
      m.id AS modelId,
      m.model_code AS modelCode,
      m.model_name AS modelName,
      m.series,
      m.description AS modelDescription,
      b.id AS brandId,
      b.code AS brandCode,
      b.name AS brandName,
      t.id AS typeId,
      t.code AS typeCode,
      t.name AS typeName,
      p.id AS protocolId,
      p.code AS protocolCode,
      p.name AS protocolName,
      p.protocol_family AS protocolFamily,
      pi.code AS interfaceCode,
      pi.name AS interfaceName,
      s.id AS supportId,
      s.support_status AS supportStatus,
      s.notes AS supportNotes,
      0 AS pointCount,
      0 AS sourceCount,
      0 AS commandCount,
      0 AS valueDefCount,
      (SELECT adapter_id FROM ngx_protocol_packages pkg WHERE pkg.protocol_id = p.id ORDER BY pkg.version DESC LIMIT 1) AS adapterId,
      (SELECT version FROM ngx_protocol_packages pkg WHERE pkg.protocol_id = p.id ORDER BY pkg.version DESC LIMIT 1) AS adapterVersion
    FROM device_protocol_support s
    JOIN device_models m ON m.id = s.device_model_id
    JOIN device_type_brands tb ON tb.id = m.device_type_brand_id
    JOIN device_brands b ON b.id = tb.device_brand_id
    JOIN device_types t ON t.id = tb.device_type_id
    JOIN protocols p ON p.id = s.protocol_id
    JOIN physical_interfaces pi ON pi.id = s.physical_interface_id
    WHERE NOT EXISTS (SELECT 1 FROM device_model_profiles pr WHERE pr.device_protocol_support_id = s.id)
    ORDER BY b.name, m.model_name
  `).all();

  return {
    ok: true,
    engine: 'node:sqlite',
    schemaVersion: 4,
    dbMounted: true,
    counts,
    summary: {
      deviceTypes: counts.device_types,
      brands: counts.device_brands,
      models: counts.device_models,
      profiles: counts.device_model_profiles,
      registerPoints: counts.device_profile_points,
      protocols: counts.protocols,
      protocolPackages: counts.ngx_protocol_packages,
      sources: counts.device_profile_sources,
      valueDefinitions: counts.device_point_value_definitions,
      commands: counts.device_profile_commands,
    },
    types,
    brands,
    protocols,
    interfaces,
    entries: [...profiles, ...modelsWithoutProfiles],
  };
}

export function searchCatalogProfiles({ q = '', protocol = '', type = '', brand = '' } = {}) {
  const overview = getCatalogOverview();
  const qLow = String(q || '').trim().toLowerCase();
  const pLow = String(protocol || '').trim().toLowerCase();
  const tLow = String(type || '').trim().toLowerCase();
  const bLow = String(brand || '').trim().toLowerCase();

  const filtered = overview.entries.filter(e => {
    if (qLow) {
      const hay = `${e.brandName} ${e.modelName} ${e.modelCode} ${e.typeName} ${e.protocolName} ${e.profileName} ${e.interfaceName}`.toLowerCase();
      if (!hay.includes(qLow)) return false;
    }
    if (pLow && pLow !== 'all') {
      if (String(e.protocolName || '').toLowerCase() !== pLow && String(e.protocolCode || '').toLowerCase() !== pLow) return false;
    }
    if (tLow && tLow !== 'all') {
      if (String(e.typeName || '').toLowerCase() !== tLow && String(e.typeCode || '').toLowerCase() !== tLow) return false;
    }
    if (bLow && bLow !== 'all') {
      if (String(e.brandName || '').toLowerCase() !== bLow && String(e.brandCode || '').toLowerCase() !== bLow) return false;
    }
    return true;
  });

  return {
    ok: true,
    total: overview.entries.length,
    matched: filtered.length,
    summary: overview.summary,
    types: overview.types,
    brands: overview.brands,
    protocols: overview.protocols,
    entries: filtered,
  };
}

export function getCatalogProfileDetail(profileId) {
  const db = getMergeCatalogDb();
  const pid = Number(profileId);
  if (!Number.isInteger(pid) || pid <= 0) return null;

  const profile = db.prepare(`
    SELECT
      pr.*,
      m.model_code, m.model_name, m.series, m.description AS model_description,
      b.code AS brand_code, b.name AS brand_name,
      t.code AS type_code, t.name AS type_name,
      p.code AS protocol_code, p.name AS protocol_name, p.protocol_family,
      pi.code AS interface_code, pi.name AS interface_name,
      s.support_status, s.notes AS support_notes,
      (SELECT adapter_id FROM ngx_protocol_packages pkg WHERE pkg.protocol_id = p.id ORDER BY pkg.version DESC LIMIT 1) AS adapter_id,
      (SELECT version FROM ngx_protocol_packages pkg WHERE pkg.protocol_id = p.id ORDER BY pkg.version DESC LIMIT 1) AS adapter_version
    FROM device_model_profiles pr
    JOIN device_protocol_support s ON s.id = pr.device_protocol_support_id
    JOIN device_models m ON m.id = s.device_model_id
    JOIN device_type_brands tb ON tb.id = m.device_type_brand_id
    JOIN device_brands b ON b.id = tb.device_brand_id
    JOIN device_types t ON t.id = tb.device_type_id
    JOIN protocols p ON p.id = s.protocol_id
    JOIN physical_interfaces pi ON pi.id = s.physical_interface_id
    WHERE pr.id = ?
  `).get(pid);
  if (!profile) return null;

  const rawPoints = db.prepare(`
    SELECT
      pt.*,
      pm.id AS ppm_id, pm.read_allowed, pm.write_allowed,
      mb.memory_area, mb.wire_address, mb.original_address, mb.original_address_format,
      mb.original_addressing, mb.address_format, mb.address_convention,
      mb.read_function_code, mb.write_function_code, mb.register_count, mb.word_order,
      nm.display_address AS native_display_address, nm.identity_key AS native_identity_key, nm.mapping_fields AS native_mapping_fields,
      df.enabled_default, df.polling_ms, df.write_min, df.write_max, df.confirmation_required, df.safe_test
    FROM device_profile_points pt
    LEFT JOIN protocol_point_mappings pm ON pm.device_profile_point_id = pt.id
    LEFT JOIN modbus_point_mappings mb ON mb.protocol_point_mapping_id = pm.id
    LEFT JOIN native_point_mappings nm ON nm.protocol_point_mapping_id = pm.id
    LEFT JOIN device_profile_point_defaults df ON df.device_profile_point_id = pt.id
    WHERE pt.device_model_profile_id = ?
    ORDER BY pt.source_row_number ASC
  `).all(pid);

  const points = rawPoints.map(r => {
    const isModbus = r.memory_area !== null && r.memory_area !== undefined;
    const displayAddress = isModbus
      ? (r.original_address || `0x${Number(r.wire_address).toString(16).toUpperCase().padStart(4, '0')} (${r.wire_address})`)
      : (r.native_display_address || '');
    return {
      id: r.id,
      pointCode: r.point_code,
      name: r.name,
      dataType: r.data_type,
      unit: r.unit || '',
      scale: r.scale,
      offset: r.value_offset ?? 0,
      scalingStatus: r.scaling_status,
      reviewIssues: JSON.parse(r.review_issues || '[]'),
      sourceRowNumber: r.source_row_number,
      sourceRecord: JSON.parse(r.source_record || '{}'),
      notes: r.notes || '',
      readAllowed: Boolean(r.read_allowed),
      writeAllowed: Boolean(r.write_allowed),
      displayAddress,
      modbus: isModbus
        ? {
            memoryArea: r.memory_area,
            wireAddress: r.wire_address,
            originalAddress: r.original_address,
            addressFormat: r.address_format,
            readFunctionCode: r.read_function_code,
            writeFunctionCode: r.write_function_code,
            registerCount: r.register_count,
            wordOrder: r.word_order || 'ABCD',
          }
        : null,
      nativeMapping: !isModbus && r.native_display_address
        ? {
            displayAddress: r.native_display_address,
            identityKey: r.native_identity_key,
            mappingFields: JSON.parse(r.native_mapping_fields || '{}'),
          }
        : null,
      defaults: {
        enabledDefault: Boolean(r.enabled_default),
        pollingMs: r.polling_ms ?? 1000,
        writeMin: r.write_min,
        writeMax: r.write_max,
        confirmationRequired: Boolean(r.confirmation_required),
        safeTest: Boolean(r.safe_test),
      },
    };
  });

  const sources = db.prepare('SELECT * FROM device_profile_sources WHERE device_model_profile_id = ? ORDER BY source_code').all(pid)
    .map(s => ({ ...s, evidence: JSON.parse(s.evidence || '[]') }));

  const values = db.prepare(`
    SELECT v.*, p.point_code, p.name AS point_name
    FROM device_point_value_definitions v
    JOIN device_profile_points p ON p.id = v.device_profile_point_id
    WHERE p.device_model_profile_id = ?
    ORDER BY p.source_row_number, v.definition_code
  `).all(pid);

  const commands = db.prepare('SELECT * FROM device_profile_commands WHERE device_model_profile_id = ? ORDER BY command_code').all(pid);
  const steps = db.prepare(`
    SELECT s.*, p.point_code, p.name AS point_name
    FROM device_profile_command_steps s
    JOIN device_profile_commands c ON c.id = s.device_profile_command_id
    JOIN device_profile_points p ON p.id = s.device_profile_point_id
    WHERE c.device_model_profile_id = ?
    ORDER BY c.command_code, s.step_number
  `).all(pid);

  return {
    ok: true,
    profile: {
      ...profile,
      mapping_schema: profile.mapping_schema ? JSON.parse(profile.mapping_schema) : null,
    },
    points,
    sources,
    values,
    commands: commands.map(c => ({
      ...c,
      preconditions: JSON.parse(c.preconditions || '[]'),
      steps: steps.filter(s => s.device_profile_command_id === c.id),
    })),
  };
}

// ==================== PROTOCOL CATALOG & DRIVER LIST ====================
export function getProtocolCatalogList() {
  const db = getMergeCatalogDb();
  const rows = db.prepare(`
    SELECT
      p.id AS catalogId,
      p.code,
      p.name,
      p.protocol_family AS family,
      v.version,
      v.adapter_id AS adapterId,
      v.manifest,
      v.selectable,
      v.registered_at AS registeredAt,
      a.sha256,
      (SELECT COUNT(*) FROM device_protocol_support s WHERE s.protocol_id = p.id) AS linkedModelsCount
    FROM ngx_protocol_packages v
    JOIN protocols p ON p.id = v.protocol_id
    LEFT JOIN ngx_driver_artifacts a ON a.adapter_id = v.adapter_id AND a.version = v.version
    ORDER BY
      CASE WHEN v.adapter_id IN ('modbus-tcp','modbus-rtu','modbus-ascii','raw-tcp','mqtt','siemens-s7','opc-ua-native','opc-ua','bacnet-mstp','dnp3-tcp','dnp3-serial','ethernet-ip','slmp-tcp','ethercat','tcp-json') THEN 0 ELSE 1 END,
      p.name ASC,
      v.version DESC
  `).all();

  const BUILTIN_META = {
    'modbus-tcp': { transport: 'tcp', operations: ['read', 'confirmed-write'], dataTypes: ['boolean', 'uint16', 'int16', 'uint32', 'int32', 'float32', 'float64'] },
    'modbus-rtu': { transport: 'serial', operations: ['read', 'confirmed-write'], dataTypes: ['boolean', 'uint16', 'int16', 'uint32', 'int32', 'float32', 'float64'] },
    'siemens-s7': { transport: 'tcp', operations: ['read', 'confirmed-write'], dataTypes: ['boolean', 'int16', 'uint16', 'int32', 'uint32', 'float32'] },
    'mqtt': { transport: 'tcp', operations: ['read', 'publish'], dataTypes: ['boolean', 'number', 'string'] },
    'tcp-json': { transport: 'tcp', operations: ['read'], dataTypes: ['boolean', 'number', 'string'] },
    'opc-ua-native': { transport: 'tcp', operations: ['read', 'confirmed-write'], dataTypes: ['boolean', 'number', 'string'] },
  };

  return rows.map(r => {
    const manifest = JSON.parse(r.manifest);
    const isPlugin = manifest.format === driverFormat;
    const bMeta = BUILTIN_META[r.adapterId] || {};
    const ops = Array.isArray(manifest.operations) ? manifest.operations : (bMeta.operations || ['read']);
    const canRead = ops.includes('read') || ops.includes('subscribe') || true;
    const canWrite =
      ops.includes('confirmed-write') ||
      ops.includes('write') ||
      ops.includes('publish') ||
      r.adapterId === 'slmp-tcp' ||
      r.adapterId === 'modbus-ascii' ||
      r.adapterId === 'opc-ua-native';
    return {
      catalogId: r.catalogId,
      code: r.code,
      name: manifest.displayName || r.name,
      family: r.family,
      protocolId: r.adapterId,
      version: r.version,
      kind: isPlugin ? 'Signed .ngxdriver Plugin' : 'Built-in Native Driver',
      transport: manifest.transport || bMeta.transport || (r.adapterId === 'ethercat' ? 'ethercat' : 'tcp'),
      operations: ops,
      canRead,
      canWrite,
      dataTypes: manifest.dataTypes || bMeta.dataTypes || [],
      selectable: Boolean(r.selectable),
      verified: Boolean(r.sha256) || !isPlugin,
      sha256: r.sha256 || null,
      publisher: manifest.publisher || 'builtin',
      linkedModelsCount: Number(r.linkedModelsCount || 0),
      connectionSchema: manifest.connectionSchema || (r.adapterId === nativeOpcUaId ? nativeOpcUa.manifest.connectionSchema : null),
      mappingSchema: manifest.mappingSchema || (r.adapterId === nativeOpcUaId ? nativeOpcUa.manifest.mappingSchema : null),
      manifest,
    };
  });
}

export function getSelectableDriverDefinitions() {
  const plugins = listDriverPlugins().map(p => ({
    manifest: p.manifest,
    details: p.details,
    selectable: p.selectable !== false,
  }));
  return [
    {
      manifest: nativeOpcUa.manifest,
      details: nativeOpcUa.details,
      selectable: true,
    },
    ...plugins,
  ];
}

// ==================== COMMUNICATION SETTINGS PERSISTENCE (SQLITE) ====================
export function getCommSettings(scope = 'default') {
  const db = getMergeCatalogDb();
  const row = db.prepare('SELECT config, revision, updated_at FROM communication_settings WHERE scope = ?').get(scope);
  if (!row) {
    const empty = { version: 1, devices: [], mappings: [] };
    return { ok: true, scope, config: empty, revision: sha256(JSON.stringify(empty)), updatedAt: null };
  }
  return {
    ok: true,
    scope,
    config: JSON.parse(row.config),
    revision: row.revision,
    updatedAt: row.updated_at,
  };
}

export function saveCommSettings(scope = 'default', config) {
  const db = getMergeCatalogDb();
  const json = JSON.stringify(config);
  const revision = sha256(json);
  const ts = nowIso();
  db.prepare(`
    INSERT INTO communication_settings(scope, config, revision, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(scope) DO UPDATE SET config = excluded.config, revision = excluded.revision, updated_at = excluded.updated_at
  `).run(scope, json, revision, ts);
  return { ok: true, scope, config, revision, updatedAt: ts };
}

export function getSeedSummary() {
  return lastSeedSummary;
}
