// Comprehensive Automated Verification Suite for MERGE AI SCADA SYSTEM BUILDER:
//   1. Clean-Layer Boundary Static Check (catalog-manager & protocol-installer)
//   2. Catalog Manager — Universal Read / Write / Read-Write CSV Parser & Validator
//   3. Catalog Manager — SQLite Persistence & Full E2E Communication Mapping Roundtrip
//   4. Protocol Installer — Preview, Install, Reload, Upgrade & Security Rejections
//   5. Live HTTP Transport Tests (ephemeral 127.0.0.1:0 server — auth, CSRF, status codes)
//
// ISOLATION GUARANTEE: Uses ONLY os.tmpdir() temp directories for all SQLite DBs and
// protocol-packages writes, and cleans up every temp directory in finally blocks.
// NEVER modifies d:\MERGE AI SCADA SYSTEM BUILDER\data\ or protocol-packages\.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import {
  normalizeCatalogCsv,
  parseAccessMode,
  parseCsvText,
} from '../modules/catalog-manager/domain/csvParser.mjs';
import { CatalogValidationError } from '../modules/catalog-manager/domain/errors.mjs';
import { createCatalogManagerModule } from '../modules/catalog-manager/service.mjs';

import { PROTOCOL_INSTALL_LIMITS } from '../modules/protocol-installer/domain/contracts.mjs';
import {
  ProtocolConflictError,
  ProtocolValidationError,
  ProtocolVerificationError,
} from '../modules/protocol-installer/domain/errors.mjs';
import { createProtocolInstallerModule } from '../modules/protocol-installer/service.mjs';

import {
  getCatalogOverview,
  getCatalogProfileDetail,
  getMergeCatalogDb,
  initMergeCatalogDb,
} from '../server/merge-sqlite-catalog.mjs';
import { mapCatalogPointToMapping } from '../server/merge-comm-api.mjs';
import { validateConfig } from '../server/communication/config.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const SOURCE_PACKAGES_DIR = path.join(ROOT_DIR, 'protocol-packages');

let passedCount = 0;
let failedCount = 0;
const failures = [];

async function runTest(name, fn) {
  try {
    await fn();
    passedCount++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failedCount++;
    failures.push({ name, err });
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err?.stack || err}`);
  }
}

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function stripJsComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/[^\n\r]*/g, '$1');
}

function extractImportSpecifiers(source) {
  const cleaned = stripJsComments(source);
  const specifiers = [];
  const staticRe = /\b(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
  const dynamicRe = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  let m;
  while ((m = staticRe.exec(cleaned)) !== null) {
    specifiers.push(m[1]);
  }
  while ((m = dynamicRe.exec(cleaned)) !== null) {
    specifiers.push(m[1]);
  }
  return specifiers;
}

function collectFilesRecursive(dir, extensions) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFilesRecursive(full, extensions));
    } else if (extensions.some((ext) => entry.name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

function createFreshProtocolDb(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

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
  `);
  return db;
}

async function httpRequest(baseUrl, { method = 'GET', route = '/', headers = {}, body = undefined } = {}) {
  const reqHeaders = { ...headers };
  let payload;
  if (body !== undefined) {
    if (!Object.keys(reqHeaders).some((k) => k.toLowerCase() === 'content-type')) {
      reqHeaders['Content-Type'] = 'application/json';
    }
    payload = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers: reqHeaders,
    body: payload,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, text, json };
}

// ============================================================================
// SECTION 1: CLEAN-LAYER BOUNDARY STATIC CHECK
// ============================================================================
console.log('\n=== Section 1: Clean-Layer Boundary Static Check ===');

await runTest('1.1 Domain & Application layers have ZERO forbidden imports', () => {
  const pureDirs = [
    path.join(ROOT_DIR, 'modules', 'catalog-manager', 'domain'),
    path.join(ROOT_DIR, 'modules', 'catalog-manager', 'application'),
    path.join(ROOT_DIR, 'modules', 'protocol-installer', 'domain'),
    path.join(ROOT_DIR, 'modules', 'protocol-installer', 'application'),
  ];

  const forbiddenPatterns = [
    /^node:sqlite$/i,
    /^node:fs(\/|$)/i,
    /^node:http$/i,
    /(^|\/)infrastructure(\/|$)/i,
    /(^|\/)transport(\/|$)/i,
    /(^|\/)server(\/|$)/i,
  ];

  let totalChecked = 0;
  for (const dir of pureDirs) {
    assert.ok(fs.existsSync(dir), `Expected clean-layer directory to exist: ${dir}`);
    const files = collectFilesRecursive(dir, ['.mjs']);
    assert.ok(files.length > 0, `Expected at least one .mjs file in ${dir}`);
    for (const file of files) {
      totalChecked++;
      const src = fs.readFileSync(file, 'utf8');
      const specifiers = extractImportSpecifiers(src);
      for (const spec of specifiers) {
        for (const pat of forbiddenPatterns) {
          assert.equal(
            pat.test(spec),
            false,
            `Forbidden import "${spec}" found in clean-layer file ${path.relative(ROOT_DIR, file)}`
          );
        }
      }
    }
  }
  assert.ok(totalChecked >= 10, `Expected >=10 domain/application .mjs files checked, got ${totalChecked}`);
});

await runTest('1.2 Zero cross-imports between catalog-manager and protocol-installer', () => {
  const catDir = path.join(ROOT_DIR, 'modules', 'catalog-manager');
  const protoDir = path.join(ROOT_DIR, 'modules', 'protocol-installer');

  const catFiles = collectFilesRecursive(catDir, ['.mjs', '.js']);
  const protoFiles = collectFilesRecursive(protoDir, ['.mjs', '.js']);
  assert.ok(catFiles.length > 0 && protoFiles.length > 0);

  for (const file of catFiles) {
    const src = fs.readFileSync(file, 'utf8');
    for (const spec of extractImportSpecifiers(src)) {
      assert.equal(
        /protocol-installer/i.test(spec),
        false,
        `Cross-import to protocol-installer ("${spec}") found in ${path.relative(ROOT_DIR, file)}`
      );
    }
  }

  for (const file of protoFiles) {
    const src = fs.readFileSync(file, 'utf8');
    for (const spec of extractImportSpecifiers(src)) {
      assert.equal(
        /catalog-manager/i.test(spec),
        false,
        `Cross-import to catalog-manager ("${spec}") found in ${path.relative(ROOT_DIR, file)}`
      );
    }
  }
});

// ============================================================================
// SECTION 2: CATALOG MANAGER — UNIVERSAL READ / WRITE / READ-WRITE CSV TESTS
// ============================================================================
console.log('\n=== Section 2: Catalog Manager — Universal Read / Write / Read-Write CSV Tests ===');

await runTest('2.1 Builder 2 camelCase CSV (Read Only, Write Only, Read/Write)', () => {
  const csv = [
    '\uFEFFname,address,addressFormat,addressing,functionCode,writeFunctionCode,registerCount,dataType,wordOrder,scale,offset,unit,readAllowed,writeAllowed,enabled,pollingMs,writeMin,writeMax,confirmationRequired,safeTest,notes',
    'Output Current,0x0001,hex,zero_based,3,,1,UINT16,ABCD,0.1,0,A,true,false,true,500,,,true,false,"Measured phase current, RMS"',
    'Reset Fault Cmd,0x0002,hex,zero_based,,6,1,UINT16,ABCD,1,0,code,false,true,true,1000,0,1,true,true,Write-only command',
    'Speed Setpoint,0x0003,hex,zero_based,3,6,1,INT16,ABCD,0.01,-10,Hz,true,true,true,500,0,60,true,false,Bi-directional setpoint',
    'Total Energy,0x0010,hex,zero_based,3,,2,UINT32,CDAB,0.001,0,kWh,true,true,true,2000,0,999999,false,false,32-bit RW register',
    'Start Relay,0x0020,hex,zero_based,1,,1,BOOL,BE,1,0,,true,true,true,250,,,true,false,Coil RW',
  ].join('\r\n');

  const res = normalizeCatalogCsv({ csvText: csv, protocolCode: 'MODBUS_RTU', fileName: 'builder2.csv' });
  assert.equal(res.format, 'builder2');
  assert.equal(res.isModbus, true);
  assert.equal(res.totalPoints, 5);
  assert.equal(res.hardwareWritesEnabled, true);
  assert.deepEqual(res.accessSummary, {
    readOnly: 1,
    writeOnly: 1,
    readWrite: 3,
    writableTotal: 4,
  });

  // Row 1: Read Only
  assert.equal(res.points[0].mapping.read_allowed, true);
  assert.equal(res.points[0].mapping.write_allowed, false);
  assert.equal(res.points[0].modbus.read_function_code, 3);
  assert.equal(res.points[0].modbus.write_function_code, null);
  assert.equal(res.points[0].point.notes, 'Measured phase current, RMS');

  // Row 2: Write Only
  assert.equal(res.points[1].mapping.read_allowed, false);
  assert.equal(res.points[1].mapping.write_allowed, true);
  assert.equal(res.points[1].modbus.read_function_code, null);
  assert.equal(res.points[1].modbus.write_function_code, 6);
  assert.equal(res.points[1].defaults.safe_test, 1);

  // Row 3: Read/Write INT16
  assert.equal(res.points[2].mapping.read_allowed, true);
  assert.equal(res.points[2].mapping.write_allowed, true);
  assert.equal(res.points[2].modbus.read_function_code, 3);
  assert.equal(res.points[2].modbus.write_function_code, 6);
  assert.equal(res.points[2].point.scale, 0.01);
  assert.equal(res.points[2].point.value_offset, -10);
  assert.equal(res.points[2].defaults.write_min, 0);
  assert.equal(res.points[2].defaults.write_max, 60);

  // Row 4: Read/Write UINT32 -> auto-derived writeFc = 16, wordOrder LE_SWAP
  assert.equal(res.points[3].mapping.read_allowed, true);
  assert.equal(res.points[3].mapping.write_allowed, true);
  assert.equal(res.points[3].modbus.read_function_code, 3);
  assert.equal(res.points[3].modbus.write_function_code, 16);
  assert.equal(res.points[3].modbus.word_order, 'LE_SWAP');
  assert.equal(res.points[3].defaults.confirmation_required, 0);

  // Row 5: Read/Write Coil BOOL -> readFc = 1, writeFc = 5
  assert.equal(res.points[4].modbus.memory_area, 'coil');
  assert.equal(res.points[4].modbus.read_function_code, 1);
  assert.equal(res.points[4].modbus.write_function_code, 5);
});

await runTest('2.2 Legacy VFD snake_case CSV with read, write, read/write, rw, R/W, read-write, both', () => {
  const csv = [
    'register_name,address,address_format,addressing,function_code,register_count,data_type,divide_raw_by,unit,access,enabled,polling_ms,write_min,write_max,write_requires_confirmation,notes',
    'Motor Freq,0x1000,hex,zero_based,3,1,U16,100,Hz,read,true,500,,,true,Read only telemetry',
    'Control Word,0x2000,hex,zero_based,6,1,U16,1,code,write,true,500,0,7,true,Write only command',
    'Freq Reference,0x2001,hex,zero_based,3,1,U16,100,Hz,read/write,true,500,0,50,true,FC3+RW U16 -> writeFc 6',
    'Torque Limit 32,0x2002,hex,zero_based,3,2,U32,10,%,rw,true,500,0,200,true,FC3+rw U32 -> writeFc 16',
    'Bias Trim,0x2004,hex,zero_based,3,1,S16,10,Hz,R/W,true,500,-10,10,true,FC3+R/W S16 -> writeFc 6',
    'PID Gain,0x2006,hex,zero_based,3,2,F32,1,,read-write,true,1000,0,100,false,FC3+read-write F32 -> writeFc 16',
    'Jog Enable,0x0001,hex,zero_based,1,1,BOOL,1,,both,true,250,,,true,FC1+both BOOL -> coil writeFc 5',
  ].join('\n');

  const res = normalizeCatalogCsv({ csvText: csv, protocolCode: 'MODBUS_RTU', fileName: 'legacy_vfd.csv' });
  assert.equal(res.format, 'legacy_vfd');
  assert.equal(res.isModbus, true);
  assert.equal(res.hardwareWritesEnabled, true);
  assert.deepEqual(res.accessSummary, {
    readOnly: 1,
    writeOnly: 1,
    readWrite: 5,
    writableTotal: 6,
  });

  const byName = new Map(res.points.map((p) => [p.point.name, p]));

  // access = read
  assert.deepEqual(byName.get('Motor Freq').mapping, { read_allowed: true, write_allowed: false });
  assert.equal(byName.get('Motor Freq').modbus.read_function_code, 3);
  assert.equal(byName.get('Motor Freq').modbus.write_function_code, null);
  assert.equal(byName.get('Motor Freq').point.scale, 0.01);

  // access = write
  assert.deepEqual(byName.get('Control Word').mapping, { read_allowed: false, write_allowed: true });
  assert.equal(byName.get('Control Word').modbus.read_function_code, null);
  assert.equal(byName.get('Control Word').modbus.write_function_code, 6);

  // access = read/write (FC3 + U16 -> readFc=3, writeFc=6)
  assert.deepEqual(byName.get('Freq Reference').mapping, { read_allowed: true, write_allowed: true });
  assert.equal(byName.get('Freq Reference').modbus.read_function_code, 3);
  assert.equal(byName.get('Freq Reference').modbus.write_function_code, 6);

  // access = rw (FC3 + U32 -> readFc=3, writeFc=16)
  assert.deepEqual(byName.get('Torque Limit 32').mapping, { read_allowed: true, write_allowed: true });
  assert.equal(byName.get('Torque Limit 32').modbus.read_function_code, 3);
  assert.equal(byName.get('Torque Limit 32').modbus.write_function_code, 16);
  assert.equal(byName.get('Torque Limit 32').modbus.register_count, 2);

  // access = R/W (FC3 + S16 -> readFc=3, writeFc=6)
  assert.deepEqual(byName.get('Bias Trim').mapping, { read_allowed: true, write_allowed: true });
  assert.equal(byName.get('Bias Trim').modbus.read_function_code, 3);
  assert.equal(byName.get('Bias Trim').modbus.write_function_code, 6);

  // access = read-write (FC3 + F32 -> readFc=3, writeFc=16)
  assert.deepEqual(byName.get('PID Gain').mapping, { read_allowed: true, write_allowed: true });
  assert.equal(byName.get('PID Gain').modbus.read_function_code, 3);
  assert.equal(byName.get('PID Gain').modbus.write_function_code, 16);

  // access = both (FC1 + BOOL -> coil, readFc=1, writeFc=5)
  assert.deepEqual(byName.get('Jog Enable').mapping, { read_allowed: true, write_allowed: true });
  assert.equal(byName.get('Jog Enable').modbus.memory_area, 'coil');
  assert.equal(byName.get('Jog Enable').modbus.read_function_code, 1);
  assert.equal(byName.get('Jog Enable').modbus.write_function_code, 5);

  // Direct parseAccessMode checks
  assert.deepEqual(parseAccessMode({ access: 'RO' }, true, 1), { readAllowed: true, writeAllowed: false });
  assert.deepEqual(parseAccessMode({ access: 'WO' }, true, 2), { readAllowed: false, writeAllowed: true });
  assert.deepEqual(parseAccessMode({ access: 'r/w' }, true, 3), { readAllowed: true, writeAllowed: true });
  assert.deepEqual(parseAccessMode({ function_code: '6' }, true, 4), { readAllowed: false, writeAllowed: true });
  assert.deepEqual(parseAccessMode({ function_code: '3', write_function_code: '16' }, true, 5), {
    readAllowed: true,
    writeAllowed: true,
  });
});

await runTest('2.3 Simple/Generic CSV for Modbus AND Non-Modbus (S7, OPC UA, BACnet MS/TP, DNP3, EtherNet/IP)', () => {
  // 1) Modbus generic CSV (including hex, decimal, Modicon 400001)
  const modbusGeneric = [
    'name,address,dataType,access,unit',
    'Temp PV,400001,UINT16,read,C',
    'Valve Cmd,0x0010,BOOL,write,',
    'Flow Setpoint,20,FLOAT32,read/write,L/min',
  ].join('\n');
  const mbRes = normalizeCatalogCsv({ csvText: modbusGeneric, protocolCode: 'MODBUS_TCP' });
  assert.equal(mbRes.format, 'generic');
  assert.equal(mbRes.isModbus, true);
  assert.equal(mbRes.points[0].modbus.wire_address, 0); // 400001 -> 0
  assert.equal(mbRes.points[0].modbus.memory_area, 'holding_register');
  assert.equal(mbRes.points[1].modbus.wire_address, 16);
  assert.equal(mbRes.points[1].modbus.memory_area, 'coil');
  assert.equal(mbRes.points[1].modbus.write_function_code, 5);
  assert.equal(mbRes.points[2].modbus.wire_address, 20);
  assert.equal(mbRes.points[2].modbus.register_count, 2);
  assert.equal(mbRes.points[2].modbus.write_function_code, 16);

  // 2) Read-only CSV has hardwareWritesEnabled === false
  const readOnlyCsv = ['name,address,dataType,access,unit', 'Sensor A,0,UINT16,read,bar'].join('\n');
  const roRes = normalizeCatalogCsv({ csvText: readOnlyCsv, protocolCode: 'MODBUS_TCP' });
  assert.equal(roRes.hardwareWritesEnabled, false);
  assert.deepEqual(roRes.accessSummary, { readOnly: 1, writeOnly: 0, readWrite: 0, writableTotal: 0 });

  // 3) Siemens S7
  const s7Csv = [
    'name,address,dataType,access,unit',
    'Limit Switch,I0.0,BOOL,read,',
    'Target Speed,DB1.DBW0,INT16,read/write,RPM',
    'Batch Trigger,DB1.DBD4,FLOAT32,write,kg',
  ].join('\n');
  const s7Res = normalizeCatalogCsv({ csvText: s7Csv, protocolCode: 'Siemens S7' });
  assert.equal(s7Res.isModbus, false);
  assert.equal(s7Res.protocolCode, 'SIEMENS_S7');
  assert.equal(s7Res.hardwareWritesEnabled, true);
  assert.deepEqual(s7Res.accessSummary, { readOnly: 1, writeOnly: 1, readWrite: 1, writableTotal: 2 });
  assert.equal(s7Res.points[0].native.display_address, 'I0.0');
  assert.equal(s7Res.points[1].native.display_address, 'DB1.DBW0');
  assert.equal(s7Res.points[2].native.display_address, 'DB1.DBD4');

  // 4) OPC UA
  const opcCsv = [
    'name,address,dataType,access,unit',
    'Reactor Temp,ns=2;s=Reactor.Temp,FLOAT32,read,C',
    'Reactor Setpoint,ns=2;s=Reactor.SP,FLOAT32,read/write,C',
    'Emergency Stop,ns=2;s=Reactor.EStop,BOOL,write,',
  ].join('\n');
  const opcRes = normalizeCatalogCsv({ csvText: opcCsv, protocolCode: 'OPC_UA_NATIVE' });
  assert.equal(opcRes.isModbus, false);
  assert.equal(opcRes.protocolCode, 'OPC_UA_NATIVE');
  assert.equal(opcRes.points[0].native.display_address, 'ns=2;s=Reactor.Temp');
  assert.equal(opcRes.points[1].mapping.read_allowed, true);
  assert.equal(opcRes.points[1].mapping.write_allowed, true);
  assert.equal(opcRes.points[2].mapping.read_allowed, false);
  assert.equal(opcRes.points[2].mapping.write_allowed, true);

  // 5) BACnet MS/TP (both generic address & objectType/objectInstance/propertyId)
  const bacCsv = [
    'name,address,dataType,access,unit',
    'Zone Temp,analog-input:1,FLOAT32,read,C',
    'Damper Pos,analog-output:2,FLOAT32,read/write,%',
    'Fan Override,binary-output:3,BOOL,write,',
  ].join('\n');
  const bacRes = normalizeCatalogCsv({ csvText: bacCsv, protocolCode: 'BACNET_MSTP' });
  assert.equal(bacRes.isModbus, false);
  assert.equal(bacRes.protocolCode, 'BACNET_MSTP');
  assert.equal(bacRes.totalPoints, 3);
  assert.deepEqual(bacRes.accessSummary, { readOnly: 1, writeOnly: 1, readWrite: 1, writableTotal: 2 });

  const bacStructCsv = [
    'name,objectType,objectInstance,propertyId,dataType,access,unit',
    'Supply Temp,analog-input,10,85,FLOAT32,read,C',
    'Supply SP,analog-value,11,85,FLOAT32,read/write,C',
  ].join('\n');
  const bacStructRes = normalizeCatalogCsv({ csvText: bacStructCsv, protocolCode: 'BACNET_MSTP' });
  assert.equal(bacStructRes.points[0].native.display_address, 'analog-input:10.85');
  assert.equal(bacStructRes.points[1].native.mapping_fields.objectType, 'analog-value');
  assert.equal(bacStructRes.points[1].native.mapping_fields.propertyId, '85');

  // 6) DNP3
  const dnpCsv = [
    'name,address,dataType,access,unit',
    'Line Voltage,AI:0,FLOAT32,read,kV',
    'Tap Setpoint,AO:1,FLOAT32,read/write,step',
    'Breaker Trip,BO:0,BOOL,write,',
  ].join('\n');
  const dnpRes = normalizeCatalogCsv({ csvText: dnpCsv, protocolCode: 'DNP3_TCP' });
  assert.equal(dnpRes.isModbus, false);
  assert.equal(dnpRes.protocolCode, 'DNP3_TCP');
  assert.deepEqual(dnpRes.accessSummary, { readOnly: 1, writeOnly: 1, readWrite: 1, writableTotal: 2 });

  // 7) EtherNet/IP
  const eipCsv = [
    'name,address,dataType,access,unit',
    'Tank Level,Tank1.Level,FLOAT32,read,%',
    'Tank SP,Tank1.Setpoint,FLOAT32,read/write,%',
    'Drain Cmd,Tank1.DrainCmd,BOOL,write,',
  ].join('\n');
  const eipRes = normalizeCatalogCsv({ csvText: eipCsv, protocolCode: 'ETHERNET_IP' });
  assert.equal(eipRes.isModbus, false);
  assert.equal(eipRes.protocolCode, 'ETHERNET_IP');
  assert.deepEqual(eipRes.accessSummary, { readOnly: 1, writeOnly: 1, readWrite: 1, writableTotal: 2 });
});

await runTest('2.4 Validation error cases (empty, invalid access, duplicates, input_register write, bad addresses)', () => {
  // Empty CSV
  assert.throws(
    () => normalizeCatalogCsv({ csvText: '   \n  ', protocolCode: 'MODBUS_TCP' }),
    (err) => err instanceof CatalogValidationError && err.code === 'EMPTY_CSV'
  );

  // Headers only, no data rows
  assert.throws(
    () => normalizeCatalogCsv({ csvText: 'name,address,dataType,access\n', protocolCode: 'MODBUS_TCP' }),
    (err) => err instanceof CatalogValidationError && err.code === 'NO_CSV_DATA_ROWS'
  );

  // Invalid access token
  assert.throws(
    () =>
      normalizeCatalogCsv({
        csvText: 'name,address,dataType,access\nTemp,0,UINT16,superuser',
        protocolCode: 'MODBUS_TCP',
      }),
    (err) => err instanceof CatalogValidationError && err.code === 'INVALID_ACCESS_MODE'
  );

  // readAllowed=false & writeAllowed=false
  assert.throws(
    () =>
      normalizeCatalogCsv({
        csvText: 'name,address,dataType,readAllowed,writeAllowed\nTemp,0,UINT16,false,false',
        protocolCode: 'MODBUS_TCP',
      }),
    (err) => err instanceof CatalogValidationError && err.code === 'INVALID_ACCESS_MODE'
  );

  // Duplicate Modbus address (decimal 16 and hex 0x0010 collide!)
  assert.throws(
    () =>
      normalizeCatalogCsv({
        csvText: 'name,address,dataType,access\nPoint A,16,UINT16,read\nPoint B,0x0010,UINT16,read/write',
        protocolCode: 'MODBUS_TCP',
      }),
    (err) => err instanceof CatalogValidationError && err.code === 'DUPLICATE_MODBUS_ADDRESS'
  );

  // Write to explicit input_register
  assert.throws(
    () =>
      normalizeCatalogCsv({
        csvText: 'name,address,area,dataType,access\nAnalog In,0,input_register,UINT16,write',
        protocolCode: 'MODBUS_TCP',
      }),
    (err) => err instanceof CatalogValidationError && err.code === 'NON_WRITABLE_AREA'
  );

  // Write to explicit discrete_input
  assert.throws(
    () =>
      normalizeCatalogCsv({
        csvText: 'name,address,area,dataType,access\nDigital In,0,discrete_input,BOOL,read/write',
        protocolCode: 'MODBUS_TCP',
      }),
    (err) => err instanceof CatalogValidationError && err.code === 'NON_WRITABLE_AREA'
  );

  // Invalid hex address
  assert.throws(
    () =>
      normalizeCatalogCsv({
        csvText: 'name,address,address_format,dataType,access\nBadHex,0xGGGG,hex,UINT16,read',
        protocolCode: 'MODBUS_TCP',
      }),
    (err) => err instanceof CatalogValidationError && err.code === 'INVALID_ADDRESS'
  );

  // Invalid decimal address
  assert.throws(
    () =>
      normalizeCatalogCsv({
        csvText: 'name,address,address_format,dataType,access\nBadDec,12XYZ,dec,UINT16,read',
        protocolCode: 'MODBUS_TCP',
      }),
    (err) => err instanceof CatalogValidationError && err.code === 'INVALID_ADDRESS'
  );

  // Out-of-range zero-based address
  assert.throws(
    () =>
      normalizeCatalogCsv({
        csvText: 'name,address,addressing,dataType,access\nTooBig,70000,zero_based,UINT16,read',
        protocolCode: 'MODBUS_TCP',
      }),
    (err) => err instanceof CatalogValidationError && err.code === 'ADDRESS_OUT_OF_RANGE'
  );

  // Unclosed quote in CSV
  assert.throws(
    () => parseCsvText('name,address\n"Unclosed,10'),
    (err) => err instanceof CatalogValidationError && err.code === 'UNCLOSED_CSV_QUOTE'
  );

  // Duplicate native address
  assert.throws(
    () =>
      normalizeCatalogCsv({
        csvText: 'name,address,dataType,access\nA,ns=2;s=Dup,FLOAT32,read\nB,ns=2;s=Dup,FLOAT32,read',
        protocolCode: 'OPC_UA_NATIVE',
      }),
    (err) => err instanceof CatalogValidationError && err.code === 'DUPLICATE_NATIVE_ADDRESS'
  );

  // Zero scale & inverted writeMin/writeMax
  assert.throws(
    () =>
      normalizeCatalogCsv({
        csvText: 'name,address,dataType,access,scale\nZeroScale,0,UINT16,read,0',
        protocolCode: 'MODBUS_TCP',
      }),
    (err) => err instanceof CatalogValidationError && err.code === 'INVALID_SCALE'
  );
  assert.throws(
    () =>
      normalizeCatalogCsv({
        csvText: 'name,address,dataType,access,writeMin,writeMax\nBadRange,0,UINT16,write,100,10',
        protocolCode: 'MODBUS_TCP',
      }),
    (err) => err instanceof CatalogValidationError && err.code === 'INVALID_WRITE_RANGE'
  );
});

// ============================================================================
// SECTION 3: CATALOG MANAGER — SQLITE PERSISTENCE & E2E COMM MAPPING ROUNDTRIP
// ============================================================================
console.log('\n=== Section 3: Catalog Manager — SQLite Persistence & E2E Comm Mapping Roundtrip ===');

const tmpCatDir = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-cat-proto-test-cat-'));
try {
  await initMergeCatalogDb(tmpCatDir);
  const catalogAuditEvents = [];
  const catalogMod = createCatalogManagerModule({
    getCatalogDb: getMergeCatalogDb,
    onAudit: (ev) => catalogAuditEvents.push(ev),
  });

  let modbusProfileId = null;
  let s7ProfileId = null;
  let opcUaProfileId = null;
  let eipProfileId = null;

  await runTest('3.1 Add brand-new Modbus RTU device + CSV (Read, Write, Read/Write) & verify overview/detail', async () => {
    const csvText = [
      'register_name,address,address_format,addressing,function_code,register_count,data_type,divide_raw_by,unit,access,enabled,polling_ms,write_min,write_max,write_requires_confirmation,notes',
      'Flow Rate,0x0000,hex,zero_based,3,1,U16,10,L/min,read,true,500,,,true,Read only flow',
      'Totalizer Reset,0x0001,hex,zero_based,6,1,U16,1,code,write,true,1000,0,1,true,Write only reset',
      'Batch Setpoint,0x0002,hex,zero_based,3,1,U16,10,L/min,read/write,true,500,0,500,true,RW U16 setpoint',
      'Cumulative Volume,0x0010,hex,zero_based,3,2,U32,100,m3,rw,true,1000,0,100000,true,RW U32 volume',
      'Valve Interlock,0x0020,hex,zero_based,1,1,BOOL,1,,both,true,250,,,true,RW coil interlock',
    ].join('\n');

    const result = await catalogMod.useCases.addDeviceCatalog(
      {
        deviceType: 'Ultrasonic Flow Meter',
        brand: 'NovaFlow Instruments',
        model: 'NF-9000',
        protocol: 'Modbus RTU',
        csvText,
        fileName: 'novaflow-nf9000.csv',
        notes: 'QA automated test profile',
      },
      { actor: 'qa-engineer' }
    );

    assert.equal(result.ok, true);
    assert.ok(result.created.profileId > 0);
    assert.equal(result.created.profileVersion, 1);
    assert.equal(result.created.pointCount, 5);
    assert.equal(result.created.hardwareWritesEnabled, true);
    assert.deepEqual(result.created.accessSummary, {
      readOnly: 1,
      writeOnly: 1,
      readWrite: 3,
      writableTotal: 4,
    });
    modbusProfileId = result.created.profileId;

    const overview = getCatalogOverview();
    const match = overview.entries.find(
      (e) => e.brandName === 'NovaFlow Instruments' && e.modelName === 'NF-9000' && e.profileId === modbusProfileId
    );
    assert.ok(match, 'New device must appear in getCatalogOverview()');
    assert.equal(match.pointCount, 5);

    const detail = getCatalogProfileDetail(modbusProfileId);
    assert.ok(detail && detail.ok);
    assert.equal(detail.profile.hardware_writes_enabled, 1);
    assert.equal(detail.points.length, 5);

    const byName = new Map(detail.points.map((p) => [p.name, p]));
    assert.equal(byName.get('Flow Rate').readAllowed, true);
    assert.equal(byName.get('Flow Rate').writeAllowed, false);
    assert.equal(byName.get('Totalizer Reset').readAllowed, false);
    assert.equal(byName.get('Totalizer Reset').writeAllowed, true);
    assert.equal(byName.get('Batch Setpoint').readAllowed, true);
    assert.equal(byName.get('Batch Setpoint').writeAllowed, true);
    assert.equal(byName.get('Cumulative Volume').readAllowed, true);
    assert.equal(byName.get('Cumulative Volume').writeAllowed, true);
    assert.equal(byName.get('Valve Interlock').readAllowed, true);
    assert.equal(byName.get('Valve Interlock').writeAllowed, true);

    assert.ok(
      catalogAuditEvents.some((e) => e.action === 'CATALOG_DEVICE_ADDED' && e.actor === 'qa-engineer'),
      'Audit hook must record CATALOG_DEVICE_ADDED'
    );
  });

  await runTest('3.2 Re-uploading CSV for same device auto-increments profile version to v2', async () => {
    const csvV2 = [
      'name,address,dataType,access,unit',
      'Flow Rate,0,UINT16,read,L/min',
      'Batch Setpoint,2,UINT16,read/write,L/min',
    ].join('\n');

    const res2 = await catalogMod.useCases.addDeviceCatalog({
      deviceType: 'Ultrasonic Flow Meter',
      brand: 'NovaFlow Instruments',
      model: 'NF-9000',
      protocol: 'Modbus RTU',
      csvText: csvV2,
      fileName: 'novaflow-nf9000-v2.csv',
    });

    assert.equal(res2.ok, true);
    assert.equal(res2.created.profileVersion, 2);
    assert.notEqual(res2.created.profileId, modbusProfileId);
    assert.equal(res2.created.pointCount, 2);
  });

  await runTest('3.3 Adding a device WITHOUT CSV succeeds cleanly (profileId: null, appears in overview)', async () => {
    const resDoc = await catalogMod.useCases.addDeviceCatalog({
      deviceType: 'Motorized Butterfly Valve',
      brand: 'HydroCore Valves',
      model: 'HC-DocOnly-100',
      protocol: 'Modbus TCP',
      notes: 'Documentation-only identity entry',
    });

    assert.equal(resDoc.ok, true);
    assert.equal(resDoc.created.profileId, null);
    assert.equal(resDoc.created.profileVersion, null);
    assert.equal(resDoc.created.pointCount, 0);
    assert.equal(resDoc.created.hardwareWritesEnabled, false);

    const overview = getCatalogOverview();
    const docEntry = overview.entries.find(
      (e) => e.brandName === 'HydroCore Valves' && e.modelName === 'HC-DocOnly-100'
    );
    assert.ok(docEntry, 'Device without CSV must appear in getCatalogOverview()');
    assert.equal(docEntry.profileId, null);
    assert.equal(docEntry.pointCount, 0);
  });

  await runTest('3.4 Add Non-Modbus devices + CSVs (Siemens S7, OPC UA, EtherNet/IP) & verify detail', async () => {
    // Siemens S7
    const s7Res = await catalogMod.useCases.addDeviceCatalog({
      deviceType: 'Safety Controller',
      brand: 'AeroPLC',
      model: 'S7-Custom-500',
      protocol: 'Siemens S7',
      csvText: [
        'name,address,dataType,access,unit,writeMin,writeMax',
        'Gate Sensor,I0.0,BOOL,read,,,',
        'Speed Setpoint,DB1.DBW0,INT16,read/write,RPM,0,3000',
        'Torque Override,DB1.DBD4,FLOAT32,write,Nm,0,500',
      ].join('\n'),
    });
    assert.equal(s7Res.ok, true);
    assert.equal(s7Res.created.hardwareWritesEnabled, true);
    s7ProfileId = s7Res.created.profileId;
    const s7Detail = getCatalogProfileDetail(s7ProfileId);
    assert.equal(s7Detail.profile.hardware_writes_enabled, 1);
    assert.equal(s7Detail.points[0].readAllowed, true);
    assert.equal(s7Detail.points[0].writeAllowed, false);
    assert.equal(s7Detail.points[1].readAllowed, true);
    assert.equal(s7Detail.points[1].writeAllowed, true);
    assert.equal(s7Detail.points[2].readAllowed, false);
    assert.equal(s7Detail.points[2].writeAllowed, true);

    // OPC UA (Read / Write)
    const opcRes = await catalogMod.useCases.addDeviceCatalog({
      deviceType: 'Edge Analyzer',
      brand: 'OptiSense',
      model: 'OS-UA1',
      protocol: 'OPC UA (Read / Write)',
      protocolCode: 'OPC_UA_NATIVE',
      csvText: [
        'name,address,dataType,access,unit',
        'Measured pH,ns=2;s=Analyzer.pH,FLOAT32,read,pH',
        'Target pH,ns=2;s=Analyzer.pHSetpoint,FLOAT32,read/write,pH',
        'Calibrate Trigger,ns=2;s=Analyzer.CalCmd,BOOL,write,',
      ].join('\n'),
    });
    assert.equal(opcRes.ok, true);
    assert.equal(opcRes.created.hardwareWritesEnabled, true);
    opcUaProfileId = opcRes.created.profileId;
    const opcDetail = getCatalogProfileDetail(opcUaProfileId);
    assert.equal(opcDetail.profile.hardware_writes_enabled, 1);
    assert.equal(opcDetail.points[0].readAllowed, true);
    assert.equal(opcDetail.points[0].writeAllowed, false);
    assert.equal(opcDetail.points[1].readAllowed, true);
    assert.equal(opcDetail.points[1].writeAllowed, true);
    assert.equal(opcDetail.points[2].readAllowed, false);
    assert.equal(opcDetail.points[2].writeAllowed, true);

    // EtherNet/IP
    const eipRes = await catalogMod.useCases.addDeviceCatalog({
      deviceType: 'Batch Controller',
      brand: 'RockControl',
      model: 'RC-EIP200',
      protocol: 'EtherNet/IP',
      csvText: [
        'name,address,dataType,access,unit,writeMin,writeMax',
        'Tank Level,Tank1.Level,FLOAT32,read,%,,',
        'Discharge Valve,Tank1.ValveCmd,BOOL,write,,,',
        'Level Setpoint,Tank1.Setpoint,FLOAT32,read/write,%,0,100',
      ].join('\n'),
    });
    assert.equal(eipRes.ok, true);
    assert.equal(eipRes.created.hardwareWritesEnabled, true);
    eipProfileId = eipRes.created.profileId;
    const eipDetail = getCatalogProfileDetail(eipProfileId);
    assert.equal(eipDetail.profile.hardware_writes_enabled, 1);
    assert.equal(eipDetail.points[0].readAllowed, true);
    assert.equal(eipDetail.points[0].writeAllowed, false);
    assert.equal(eipDetail.points[1].readAllowed, false);
    assert.equal(eipDetail.points[1].writeAllowed, true);
    assert.equal(eipDetail.points[2].readAllowed, true);
    assert.equal(eipDetail.points[2].writeAllowed, true);
  });

  await runTest('3.5 Full E2E Roundtrip: CSV -> SQLite -> mapCatalogPointToMapping -> validateConfig (Read, Write, Read/Write)', () => {
    // 1) Modbus RTU roundtrip — verifies Read Only, Write Only, Read/Write U16/U32/Coil ALL survive intact!
    const mbDetail = getCatalogProfileDetail(modbusProfileId);
    const mbDevice = {
      id: 'dev_mb_rtu_1',
      name: 'NovaFlow_1',
      protocol: 'modbus-rtu',
      serialPath: 'COM3',
      baudRate: 9600,
      parity: 'none',
      dataBits: 8,
      stopBits: 1,
      unitId: 1,
      pollMs: 500,
      timeoutMs: 2000,
      staleMs: 5000,
    };
    const mbTags = new Set();
    const mbMappings = mbDetail.points.map((pt, idx) => mapCatalogPointToMapping(mbDevice, pt, mbTags, idx));
    const mbValidated = validateConfig({ version: 1, devices: [mbDevice], mappings: mbMappings });
    assert.equal(mbValidated.mappings.length, 5);

    const mbByDisplay = new Map(mbValidated.mappings.map((m) => [m.displayName, m]));
    assert.equal(mbByDisplay.get('Flow Rate').access, 'read');
    assert.equal(mbByDisplay.get('Flow Rate').writeEnabled, undefined);

    assert.equal(mbByDisplay.get('Totalizer Reset').access, 'write');
    assert.equal(mbByDisplay.get('Totalizer Reset').writeEnabled, true);
    assert.equal(mbByDisplay.get('Totalizer Reset').writeFunctionCode, 6);

    assert.equal(mbByDisplay.get('Batch Setpoint').access, 'read-write');
    assert.equal(mbByDisplay.get('Batch Setpoint').writeEnabled, true);
    assert.equal(mbByDisplay.get('Batch Setpoint').writeFunctionCode, 6);

    assert.equal(mbByDisplay.get('Cumulative Volume').access, 'read-write');
    assert.equal(mbByDisplay.get('Cumulative Volume').writeEnabled, true);
    assert.equal(mbByDisplay.get('Cumulative Volume').writeFunctionCode, 16);

    assert.equal(mbByDisplay.get('Valve Interlock').access, 'read-write');
    assert.equal(mbByDisplay.get('Valve Interlock').writeEnabled, true);
    assert.equal(mbByDisplay.get('Valve Interlock').writeFunctionCode, 5);

    // 2) EtherNet/IP roundtrip — verifies Read Only, Write Only, Read/Write ALL survive intact!
    const eipDetail = getCatalogProfileDetail(eipProfileId);
    const eipDevice = {
      id: 'dev_eip_1',
      name: 'RockControl_1',
      protocol: 'ethernet-ip',
      protocolVersion: '1.0.0',
      host: '192.168.10.50',
      port: 44818,
      pollMs: 500,
      timeoutMs: 3000,
      staleMs: 10000,
      driverConfig: { slot: 0, deviceFamily: 'auto' },
    };
    const eipTags = new Set();
    const eipMappings = eipDetail.points.map((pt, idx) => mapCatalogPointToMapping(eipDevice, pt, eipTags, idx));
    const eipValidated = validateConfig({ version: 1, devices: [eipDevice], mappings: eipMappings });
    assert.equal(eipValidated.mappings.length, 3);

    const eipByDisplay = new Map(eipValidated.mappings.map((m) => [m.displayName, m]));
    assert.equal(eipByDisplay.get('Tank Level').access, 'read');
    assert.equal(eipByDisplay.get('Tank Level').driverFields.tagName, 'Tank1.Level');

    assert.equal(eipByDisplay.get('Discharge Valve').access, 'write');
    assert.equal(eipByDisplay.get('Discharge Valve').writeEnabled, true);
    assert.equal(eipByDisplay.get('Discharge Valve').driverFields.tagName, 'Tank1.ValveCmd');

    assert.equal(eipByDisplay.get('Level Setpoint').access, 'read-write');
    assert.equal(eipByDisplay.get('Level Setpoint').writeEnabled, true);
    assert.equal(eipByDisplay.get('Level Setpoint').driverFields.tagName, 'Tank1.Setpoint');

    // 3) Siemens S7 roundtrip — validates I0.0 (read) and DB1 points (read-write) through validateConfig
    const s7Detail = getCatalogProfileDetail(s7ProfileId);
    const s7Device = {
      id: 'dev_s7_1',
      name: 'AeroPLC_1',
      protocol: 'siemens-s7',
      host: '192.168.10.60',
      port: 102,
      rack: 0,
      slot: 1,
      pollMs: 500,
      timeoutMs: 3000,
      staleMs: 10000,
    };
    const s7Tags = new Set();
    const s7Mappings = s7Detail.points.map((pt, idx) => mapCatalogPointToMapping(s7Device, pt, s7Tags, idx));
    const s7Validated = validateConfig({ version: 1, devices: [s7Device], mappings: s7Mappings });
    assert.equal(s7Validated.mappings.length, 3);
    const s7ByDisplay = new Map(s7Validated.mappings.map((m) => [m.displayName, m]));
    assert.equal(s7ByDisplay.get('Gate Sensor').access, 'read');
    assert.equal(s7ByDisplay.get('Gate Sensor').s7Area, 'I');
    assert.equal(s7ByDisplay.get('Speed Setpoint').access, 'read-write');
    assert.equal(s7ByDisplay.get('Speed Setpoint').dbNumber, 1);
    assert.equal(s7ByDisplay.get('Torque Override').access, 'read-write');
    assert.equal(s7ByDisplay.get('Torque Override').dbNumber, 1);

    // 4) OPC UA Native roundtrip — validates nodeId extraction + read / read-write through validateConfig
    const opcDetail = getCatalogProfileDetail(opcUaProfileId);
    const opcDevice = {
      id: 'dev_opcua_1',
      name: 'OptiSense_1',
      protocol: 'opc-ua-native',
      protocolVersion: '1.0.0',
      host: '192.168.10.70',
      port: 4840,
      pollMs: 500,
      timeoutMs: 3000,
      staleMs: 10000,
    };
    const opcTags = new Set();
    const opcMappings = opcDetail.points.map((pt, idx) => mapCatalogPointToMapping(opcDevice, pt, opcTags, idx));
    const opcValidated = validateConfig({ version: 1, devices: [opcDevice], mappings: opcMappings });
    assert.equal(opcValidated.mappings.length, 3);
    const opcByDisplay = new Map(opcValidated.mappings.map((m) => [m.displayName, m]));
    assert.equal(opcByDisplay.get('Measured pH').access, 'read');
    assert.equal(opcByDisplay.get('Measured pH').driverFields.nodeId, 'ns=2;s=Analyzer.pH');
    assert.equal(opcByDisplay.get('Target pH').access, 'read-write');
    assert.equal(opcByDisplay.get('Target pH').driverFields.nodeId, 'ns=2;s=Analyzer.pHSetpoint');
    assert.equal(opcByDisplay.get('Calibrate Trigger').access, 'read-write');
    assert.equal(opcByDisplay.get('Calibrate Trigger').driverFields.nodeId, 'ns=2;s=Analyzer.CalCmd');
  });
} finally {
  try {
    getMergeCatalogDb().close();
  } catch {
    // ignore if already closed
  }
  fs.rmSync(tmpCatDir, { recursive: true, force: true });
}

// ============================================================================
// SECTION 4: PROTOCOL INSTALLER — PREVIEW, INSTALL, RELOAD & SECURITY TESTS
// ============================================================================
console.log('\n=== Section 4: Protocol Installer — Preview, Install, Reload & Security Tests ===');

const rawTcp100Bytes = fs.readFileSync(path.join(SOURCE_PACKAGES_DIR, 'raw-tcp.ngxdriver'));
const rawTcp110Bytes = fs.readFileSync(path.join(SOURCE_PACKAGES_DIR, 'raw-tcp-1.1.0.ngxdriver'));
const scpiTcpBytes = fs.readFileSync(path.join(SOURCE_PACKAGES_DIR, 'scpi-tcp.ngxdriver'));

const rawTcp100B64 = rawTcp100Bytes.toString('base64');
const rawTcp110B64 = rawTcp110Bytes.toString('base64');
const scpiTcpB64 = scpiTcpBytes.toString('base64');

const tmpProtoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-cat-proto-test-proto-'));
const tmpProtoPackagesDir = path.join(tmpProtoDir, 'packages');
let tmpProtoDb = null;

try {
  tmpProtoDb = createFreshProtocolDb(path.join(tmpProtoDir, 'proto-fresh.sqlite'));
  let reloadCalls = 0;
  const protoAuditEvents = [];

  const protoMod = createProtocolInstallerModule({
    getCatalogDb: () => tmpProtoDb,
    packagesDir: tmpProtoPackagesDir,
    onReloadProtocols: async () => {
      reloadCalls++;
    },
    onAudit: (action, detail, ev) => {
      protoAuditEvents.push({ action, detail, ev });
    },
  });

  let rawTcp100Sha = null;

  await runTest('4.1 Preview real signed .ngxdriver on fresh DB (verified, new, canRead/canWrite, NO project keys)', async () => {
    const res = await protoMod.useCases.previewProtocolInstaller({
      fileName: 'raw-tcp.ngxdriver',
      archiveBase64: rawTcp100B64,
    });

    assert.equal(res.ok, true);
    assert.ok(res.preview);
    assert.equal(res.preview.protocolId, 'raw-tcp');
    assert.equal(res.preview.version, '1.0.0');
    assert.equal(res.preview.signatureStatus, 'verified');
    assert.equal(res.preview.installStatus, 'new');
    assert.equal(typeof res.preview.canRead, 'boolean');
    assert.equal(typeof res.preview.canWrite, 'boolean');
    assert.equal(res.preview.canRead, true);
    assert.equal(res.preview.sha256, sha256Hex(rawTcp100Bytes));
    rawTcp100Sha = res.preview.sha256;

    // Strictly assert NO project-related keys leak into preview payload
    for (const forbiddenKey of ['projects', 'connectedProjects', 'projectLinks']) {
      assert.equal(Object.hasOwn(res, forbiddenKey), false, `Top-level preview response must not have "${forbiddenKey}"`);
      assert.equal(
        Object.hasOwn(res.preview, forbiddenKey),
        false,
        `preview payload must not have "${forbiddenKey}"`
      );
    }

    // Preview must NOT write files or DB rows
    assert.equal(fs.existsSync(tmpProtoPackagesDir), false, 'Preview must not create packagesDir');
    const pkgCount = Number(tmpProtoDb.prepare('SELECT COUNT(*) AS c FROM ngx_protocol_packages').get().c);
    assert.equal(pkgCount, 0, 'Preview must not insert into ngx_protocol_packages');

    // Also preview WASM driver scpi-tcp.ngxdriver
    const scpiPreview = await protoMod.useCases.previewProtocolInstaller({
      fileName: 'scpi-tcp.ngxdriver',
      archiveBase64: scpiTcpB64,
    });
    assert.equal(scpiPreview.ok, true);
    assert.equal(scpiPreview.preview.protocolId, 'scpi-tcp');
    assert.equal(scpiPreview.preview.signatureStatus, 'verified');
    assert.equal(scpiPreview.preview.installStatus, 'new');
    assert.equal(scpiPreview.preview.kind, 'wasm-driver');
    assert.equal(typeof scpiPreview.preview.canRead, 'boolean');
    assert.equal(typeof scpiPreview.preview.canWrite, 'boolean');
    for (const forbiddenKey of ['projects', 'connectedProjects', 'projectLinks']) {
      assert.equal(Object.hasOwn(scpiPreview.preview, forbiddenKey), false);
    }
  });

  await runTest('4.2 Install raw-tcp v1.0.0 -> writes disk, persists 3 SQLite tables, triggers onReloadProtocols', async () => {
    const res = await protoMod.useCases.installProtocolPackage({
      fileName: 'raw-tcp.ngxdriver',
      archiveBase64: rawTcp100B64,
      expectedSha256: rawTcp100Sha,
      actor: { username: 'qa-installer', role: 'admin' },
    });

    assert.equal(res.ok, true);
    assert.equal(res.installed, true);
    assert.equal(res.installStatus, 'new');
    assert.equal(res.savedFileName, 'raw-tcp-1.0.0.ngxdriver');
    assert.equal(reloadCalls, 1);

    // Check file on disk in isolated temp packagesDir
    const writtenPath = path.join(tmpProtoPackagesDir, res.savedFileName);
    assert.equal(fs.existsSync(writtenPath), true);
    assert.equal(sha256Hex(fs.readFileSync(writtenPath)), rawTcp100Sha);

    // Check SQLite rows in protocols, ngx_protocol_packages, ngx_driver_artifacts
    const protoRow = tmpProtoDb.prepare('SELECT * FROM protocols WHERE code = ?').get(res.protocol.code);
    assert.ok(protoRow, 'protocols table row must exist');
    assert.equal(protoRow.is_active, 1);

    const pkgRow = tmpProtoDb
      .prepare('SELECT * FROM ngx_protocol_packages WHERE adapter_id = ? AND version = ?')
      .get('raw-tcp', '1.0.0');
    assert.ok(pkgRow, 'ngx_protocol_packages row must exist');
    assert.equal(pkgRow.protocol_id, protoRow.id);
    assert.equal(pkgRow.selectable, 1);

    const artRow = tmpProtoDb
      .prepare('SELECT adapter_id, version, sha256, public_key, length(archive) AS len FROM ngx_driver_artifacts WHERE adapter_id = ? AND version = ?')
      .get('raw-tcp', '1.0.0');
    assert.ok(artRow, 'ngx_driver_artifacts row must exist');
    assert.equal(artRow.sha256, rawTcp100Sha);
    assert.equal(artRow.len, rawTcp100Bytes.length);
    assert.ok(String(artRow.public_key).startsWith('-----BEGIN PUBLIC KEY-----'));

    assert.equal(protoAuditEvents.length, 1);
    assert.equal(protoAuditEvents[0].action, 'PROTOCOL_PACKAGE_INSTALLED');
  });

  await runTest('4.3 Re-installing identical package reports already_installed; raw-tcp-1.1.0 reports upgrade; scpi-tcp installs cleanly', async () => {
    // Re-preview & re-install identical raw-tcp 1.0.0
    const prevAgain = await protoMod.useCases.previewProtocolInstaller({
      fileName: 'raw-tcp.ngxdriver',
      archiveBase64: rawTcp100B64,
    });
    assert.equal(prevAgain.preview.installStatus, 'already_installed');

    const reinst = await protoMod.useCases.installProtocolPackage({
      fileName: 'raw-tcp.ngxdriver',
      archiveBase64: rawTcp100B64,
      expectedSha256: rawTcp100Sha,
    });
    assert.equal(reinst.ok, true);
    assert.equal(reinst.installStatus, 'already_installed');
    assert.equal(reloadCalls, 2);

    // Upgrade to raw-tcp-1.1.0.ngxdriver
    const prev110 = await protoMod.useCases.previewProtocolInstaller({
      fileName: 'raw-tcp-1.1.0.ngxdriver',
      archiveBase64: rawTcp110B64,
    });
    assert.equal(prev110.ok, true);
    assert.equal(prev110.preview.version, '1.1.0');
    assert.equal(prev110.preview.installStatus, 'upgrade');
    assert.equal(prev110.preview.signatureStatus, 'verified');
    assert.equal(prev110.preview.canRead, true);
    assert.equal(prev110.preview.canWrite, true);

    const upg = await protoMod.useCases.installProtocolPackage({
      fileName: 'raw-tcp-1.1.0.ngxdriver',
      archiveBase64: rawTcp110B64,
      expectedSha256: prev110.preview.sha256,
    });
    assert.equal(upg.ok, true);
    assert.equal(upg.installStatus, 'upgrade');
    assert.equal(upg.savedFileName, 'raw-tcp-1.1.0.ngxdriver');
    assert.equal(fs.existsSync(path.join(tmpProtoPackagesDir, 'raw-tcp-1.1.0.ngxdriver')), true);
    assert.equal(reloadCalls, 3);

    const rawTcpVersions = tmpProtoDb
      .prepare('SELECT version FROM ngx_protocol_packages WHERE adapter_id = ? ORDER BY version')
      .all('raw-tcp')
      .map((r) => r.version);
    assert.deepEqual(rawTcpVersions, ['1.0.0', '1.1.0']);

    // Install WASM scpi-tcp.ngxdriver
    const scpiInst = await protoMod.useCases.installProtocolPackage({
      fileName: 'scpi-tcp.ngxdriver',
      archiveBase64: scpiTcpB64,
    });
    assert.equal(scpiInst.ok, true);
    assert.equal(scpiInst.installStatus, 'new');
    assert.equal(scpiInst.protocol.kind, 'wasm-driver');
    assert.equal(fs.existsSync(path.join(tmpProtoPackagesDir, scpiInst.savedFileName)), true);
    assert.equal(reloadCalls, 4);
  });

  await runTest('4.4 Security rejections: tampered bytes (400), wrong expectedSha256 (409), bad extension (400), traversal (400), oversized (400)', async () => {
    // 1) Tampered archive bytes (400)
    const tampered = Buffer.from(rawTcp100Bytes);
    tampered[Math.floor(tampered.length / 2)] ^= 0xff;
    await assert.rejects(
      () =>
        protoMod.useCases.previewProtocolInstaller({
          fileName: 'raw-tcp.ngxdriver',
          archiveBase64: tampered.toString('base64'),
        }),
      (err) => err instanceof ProtocolVerificationError && err.status === 400
    );

    // 2) Non-ZIP / unsigned garbage bytes (400)
    await assert.rejects(
      () =>
        protoMod.useCases.installProtocolPackage({
          fileName: 'fake.ngxdriver',
          archiveBase64: Buffer.from('unsigned-garbage-payload').toString('base64'),
        }),
      (err) => err instanceof ProtocolVerificationError && err.status === 400
    );

    // 3) Wrong expectedSha256 (409)
    await assert.rejects(
      () =>
        protoMod.useCases.installProtocolPackage({
          fileName: 'raw-tcp.ngxdriver',
          archiveBase64: rawTcp100B64,
          expectedSha256: 'a'.repeat(64),
        }),
      (err) => err instanceof ProtocolConflictError && err.status === 409 && err.code === 'PROTOCOL_PREVIEW_MISMATCH'
    );

    // 4) Non-.ngxdriver extension (400)
    await assert.rejects(
      () =>
        protoMod.useCases.previewProtocolInstaller({
          fileName: 'raw-tcp.zip',
          archiveBase64: rawTcp100B64,
        }),
      (err) => err instanceof ProtocolValidationError && err.status === 400 && err.code === 'INVALID_EXTENSION'
    );

    // 5) Path traversal filenames (400)
    for (const evilName of ['../evil.ngxdriver', '..\\evil.ngxdriver', 'sub/evil.ngxdriver']) {
      await assert.rejects(
        () =>
          protoMod.useCases.previewProtocolInstaller({
            fileName: evilName,
            archiveBase64: rawTcp100B64,
          }),
        (err) => err instanceof ProtocolValidationError && err.status === 400 && err.code === 'UNSAFE_FILENAME'
      );
    }

    // 6) Oversized base64 (400)
    const oversizedB64 = 'A'.repeat(PROTOCOL_INSTALL_LIMITS.MAX_BASE64_CHARS + 16);
    await assert.rejects(
      () =>
        protoMod.useCases.previewProtocolInstaller({
          fileName: 'huge.ngxdriver',
          archiveBase64: oversizedB64,
        }),
      (err) => err instanceof ProtocolValidationError && err.status === 400 && err.code === 'ARCHIVE_TOO_LARGE'
    );
  });
} finally {
  try {
    tmpProtoDb?.close();
  } catch {
    // ignore
  }
  fs.rmSync(tmpProtoDir, { recursive: true, force: true });
}

// ============================================================================
// SECTION 5: LIVE HTTP TRANSPORT TESTS (REAL node:http EPHEMERAL SERVER :0)
// ============================================================================
console.log('\n=== Section 5: Live HTTP Transport Tests (127.0.0.1:0) ===');

const tmpHttpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-cat-proto-test-http-'));
const tmpHttpDataDir = path.join(tmpHttpDir, 'data');
const tmpHttpPackagesDir = path.join(tmpHttpDir, 'packages');
let httpProtoDb = null;
let server = null;

try {
  await initMergeCatalogDb(tmpHttpDataDir);
  httpProtoDb = createFreshProtocolDb(path.join(tmpHttpDir, 'http-proto.sqlite'));

  const AUTH_TOKEN = 'qa-secret-session-token';
  const requireAuth = (req) => {
    const authHeader = String(req.headers.authorization || '');
    if (authHeader === `Bearer ${AUTH_TOKEN}`) {
      return { ok: true, username: 'qa-http-admin', role: 'admin' };
    }
    return null;
  };

  let httpReloadCount = 0;
  const catHttpMod = createCatalogManagerModule({
    getCatalogDb: getMergeCatalogDb,
    requireAuth,
  });
  const protoHttpMod = createProtocolInstallerModule({
    getCatalogDb: () => httpProtoDb,
    packagesDir: tmpHttpPackagesDir,
    onReloadProtocols: async () => {
      httpReloadCount++;
    },
    requireAuth,
  });

  server = http.createServer(async (req, res) => {
    const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const decodedPath = decodeURIComponent(parsedUrl.pathname);
    if (await catHttpMod.handleHttp(req, res, decodedPath, parsedUrl)) return;
    if (await protoHttpMod.handleHttp(req, res, decodedPath, parsedUrl)) return;
    res.statusCode = 404;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ ok: false, error: 'Not found' }));
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const authHeaders = { Authorization: `Bearer ${AUTH_TOKEN}` };

  await runTest('5.1 GET /api/v1/catalog/options (200) & method guard (405)', async () => {
    const res = await httpRequest(baseUrl, { method: 'GET', route: '/api/v1/catalog/options' });
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.ok(Array.isArray(res.json.types) && res.json.types.length > 0);
    assert.ok(Array.isArray(res.json.brands) && res.json.brands.length > 0);
    assert.ok(Array.isArray(res.json.protocols) && res.json.protocols.length > 0);
    assert.ok(Array.isArray(res.json.interfaces) && res.json.interfaces.length > 0);

    const badMethod = await httpRequest(baseUrl, { method: 'POST', route: '/api/v1/catalog/options', body: {} });
    assert.equal(badMethod.status, 405);
  });

  await runTest('5.2 POST /api/v1/catalog/csv/preview (401 unauth, 403 CSRF, 200 authed, 400 invalid CSV)', async () => {
    const validBody = {
      protocol: 'Modbus TCP',
      fileName: 'http-preview.csv',
      csvText: 'name,address,dataType,access,unit\nPressure,0,UINT16,read,bar\nValveSP,1,UINT16,read/write,%',
    };

    // 401 Unauthenticated
    const unauth = await httpRequest(baseUrl, {
      method: 'POST',
      route: '/api/v1/catalog/csv/preview',
      body: validBody,
    });
    assert.equal(unauth.status, 401);
    assert.equal(unauth.json.ok, false);

    // 403 Cross-site CSRF
    const csrf = await httpRequest(baseUrl, {
      method: 'POST',
      route: '/api/v1/catalog/csv/preview',
      headers: { ...authHeaders, 'Sec-Fetch-Site': 'cross-site', Origin: 'https://attacker.example' },
      body: validBody,
    });
    assert.equal(csrf.status, 403);
    assert.equal(csrf.json.ok, false);

    // 200 Authenticated
    const ok = await httpRequest(baseUrl, {
      method: 'POST',
      route: '/api/v1/catalog/csv/preview',
      headers: authHeaders,
      body: validBody,
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.ok, true);
    assert.equal(ok.json.totalPoints, 2);
    assert.equal(ok.json.hardwareWritesEnabled, true);
    assert.deepEqual(ok.json.accessSummary, { readOnly: 1, writeOnly: 0, readWrite: 1, writableTotal: 1 });

    // 400 Invalid CSV
    const bad = await httpRequest(baseUrl, {
      method: 'POST',
      route: '/api/v1/catalog/csv/preview',
      headers: authHeaders,
      body: { protocol: 'Modbus TCP', csvText: 'name,address,access\nX,0,invalid_mode' },
    });
    assert.equal(bad.status, 400);
    assert.equal(bad.json.ok, false);
    assert.equal(bad.json.code, 'INVALID_ACCESS_MODE');
  });

  await runTest('5.3 POST /api/v1/catalog/devices (401 unauth, 403 CSRF, 201 authed, 400 missing fields)', async () => {
    const payload = {
      deviceType: 'HTTP Test Sensor',
      brand: 'QA Automation Corp',
      model: 'QA-HTTP-1',
      protocol: 'Modbus TCP',
      csvText: 'name,address,dataType,access,unit\nTemp,0,FLOAT32,read,C\nSetpt,2,FLOAT32,read/write,C\nReset,4,UINT16,write,code',
      fileName: 'qa-http-1.csv',
    };

    const unauth = await httpRequest(baseUrl, {
      method: 'POST',
      route: '/api/v1/catalog/devices',
      body: payload,
    });
    assert.equal(unauth.status, 401);

    const csrf = await httpRequest(baseUrl, {
      method: 'POST',
      route: '/api/v1/catalog/devices',
      headers: { ...authHeaders, Origin: 'https://evil.invalid' },
      body: payload,
    });
    assert.equal(csrf.status, 403);

    const created = await httpRequest(baseUrl, {
      method: 'POST',
      route: '/api/v1/catalog/devices',
      headers: authHeaders,
      body: payload,
    });
    assert.equal(created.status, 201);
    assert.equal(created.json.ok, true);
    assert.ok(created.json.created.profileId > 0);
    assert.equal(created.json.created.pointCount, 3);
    assert.deepEqual(created.json.created.accessSummary, {
      readOnly: 1,
      writeOnly: 1,
      readWrite: 1,
      writableTotal: 2,
    });

    const missing = await httpRequest(baseUrl, {
      method: 'POST',
      route: '/api/v1/catalog/devices',
      headers: authHeaders,
      body: { deviceType: 'Only Type' },
    });
    assert.equal(missing.status, 400);
    assert.equal(missing.json.ok, false);
  });

  await runTest('5.4 POST /api/v1/protocols/preview (401 unauth, 403 CSRF, 405 GET, 200 authed, 400 tampered/traversal)', async () => {
    const body = { fileName: 'raw-tcp.ngxdriver', archiveBase64: rawTcp100B64 };

    // 405 GET
    const getRes = await httpRequest(baseUrl, { method: 'GET', route: '/api/v1/protocols/preview' });
    assert.equal(getRes.status, 405);

    // 401 Unauthenticated
    const unauth = await httpRequest(baseUrl, {
      method: 'POST',
      route: '/api/v1/protocols/preview',
      body,
    });
    assert.equal(unauth.status, 401);

    // 403 Cross-site CSRF
    const csrf = await httpRequest(baseUrl, {
      method: 'POST',
      route: '/api/v1/protocols/preview',
      headers: { ...authHeaders, 'Sec-Fetch-Site': 'cross-site' },
      body,
    });
    assert.equal(csrf.status, 403);

    // 200 Authenticated
    const ok = await httpRequest(baseUrl, {
      method: 'POST',
      route: '/api/v1/protocols/preview',
      headers: authHeaders,
      body,
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.ok, true);
    assert.equal(ok.json.preview.signatureStatus, 'verified');
    assert.equal(ok.json.preview.installStatus, 'new');
    assert.equal(Object.hasOwn(ok.json.preview, 'projects'), false);
    assert.equal(Object.hasOwn(ok.json.preview, 'connectedProjects'), false);
    assert.equal(Object.hasOwn(ok.json.preview, 'projectLinks'), false);

    // 400 Traversal filename
    const badPath = await httpRequest(baseUrl, {
      method: 'POST',
      route: '/api/v1/protocols/preview',
      headers: authHeaders,
      body: { fileName: '../evil.ngxdriver', archiveBase64: rawTcp100B64 },
    });
    assert.equal(badPath.status, 400);
    assert.equal(badPath.json.code, 'UNSAFE_FILENAME');

    // 400 Tampered archive
    const tampered = Buffer.from(rawTcp100Bytes);
    tampered[20] ^= 0x55;
    const badSig = await httpRequest(baseUrl, {
      method: 'POST',
      route: '/api/v1/protocols/preview',
      headers: authHeaders,
      body: { fileName: 'raw-tcp.ngxdriver', archiveBase64: tampered.toString('base64') },
    });
    assert.equal(badSig.status, 400);
  });

  await runTest('5.5 POST /api/v1/protocols/install (401 unauth, 403 CSRF, 409 sha mismatch, 200 authed new/reinstall/upgrade)', async () => {
    const sha100 = sha256Hex(rawTcp100Bytes);
    const sha110 = sha256Hex(rawTcp110Bytes);

    // 401 Unauthenticated
    const unauth = await httpRequest(baseUrl, {
      method: 'POST',
      route: '/api/v1/protocols/install',
      body: { fileName: 'raw-tcp.ngxdriver', archiveBase64: rawTcp100B64, expectedSha256: sha100 },
    });
    assert.equal(unauth.status, 401);

    // 403 Cross-site CSRF
    const csrf = await httpRequest(baseUrl, {
      method: 'POST',
      route: '/api/v1/protocols/install',
      headers: { ...authHeaders, Origin: 'https://cross-site.example' },
      body: { fileName: 'raw-tcp.ngxdriver', archiveBase64: rawTcp100B64, expectedSha256: sha100 },
    });
    assert.equal(csrf.status, 403);

    // 409 SHA-256 mismatch
    const mismatch = await httpRequest(baseUrl, {
      method: 'POST',
      route: '/api/v1/protocols/install',
      headers: authHeaders,
      body: { fileName: 'raw-tcp.ngxdriver', archiveBase64: rawTcp100B64, expectedSha256: 'f'.repeat(64) },
    });
    assert.equal(mismatch.status, 409);
    assert.equal(mismatch.json.code, 'PROTOCOL_PREVIEW_MISMATCH');

    // 200 Authenticated new install
    const inst = await httpRequest(baseUrl, {
      method: 'POST',
      route: '/api/v1/protocols/install',
      headers: authHeaders,
      body: { fileName: 'raw-tcp.ngxdriver', archiveBase64: rawTcp100B64, expectedSha256: sha100 },
    });
    assert.equal(inst.status, 200);
    assert.equal(inst.json.ok, true);
    assert.equal(inst.json.installed, true);
    assert.equal(inst.json.installStatus, 'new');
    assert.equal(httpReloadCount, 1);
    assert.equal(fs.existsSync(path.join(tmpHttpPackagesDir, inst.json.savedFileName)), true);

    // 200 Authenticated identical re-install
    const reinst = await httpRequest(baseUrl, {
      method: 'POST',
      route: '/api/v1/protocols/install',
      headers: authHeaders,
      body: { fileName: 'raw-tcp.ngxdriver', archiveBase64: rawTcp100B64, expectedSha256: sha100 },
    });
    assert.equal(reinst.status, 200);
    assert.equal(reinst.json.installStatus, 'already_installed');

    // 200 Authenticated upgrade to 1.1.0
    const upg = await httpRequest(baseUrl, {
      method: 'POST',
      route: '/api/v1/protocols/install',
      headers: authHeaders,
      body: { fileName: 'raw-tcp-1.1.0.ngxdriver', archiveBase64: rawTcp110B64, expectedSha256: sha110 },
    });
    assert.equal(upg.status, 200);
    assert.equal(upg.json.installStatus, 'upgrade');
    assert.equal(upg.json.savedFileName, 'raw-tcp-1.1.0.ngxdriver');
    assert.equal(fs.existsSync(path.join(tmpHttpPackagesDir, 'raw-tcp-1.1.0.ngxdriver')), true);
  });
} finally {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  try {
    getMergeCatalogDb().close();
  } catch {
    // ignore
  }
  try {
    httpProtoDb?.close();
  } catch {
    // ignore
  }
  fs.rmSync(tmpHttpDir, { recursive: true, force: true });
}

// ============================================================================
// SECTION 6: HARDENING REGRESSION TESTS (SPACED ACCESS, EIP/DNP3, NO-DUP DISK)
// ============================================================================
console.log('\n=== Section 6: Phase 5 Hardening Regression Tests ===');

await runTest('6.1 Spaced "Read / Write", "R / W", "Read & Write", and one_based 40001 sample CSV', () => {
  const csv = [
    'name,address,addressing,data_type,unit,access,scale',
    'Speed FB,40001,one_based,uint16,RPM,Read Only,1',
    'Speed SP,40010,one_based,uint16,Hz,Read / Write,0.01',
    'Torque SP,40011,one_based,uint16,%,R / W,0.1',
    'Mode SP,40012,one_based,uint16,,Read & Write,1',
    'Cmd Word,40020,one_based,uint16,,Write Only,1',
  ].join('\n');
  const res = normalizeCatalogCsv({ csvText: csv, protocolCode: 'MODBUS_RTU', fileName: 'spaced-rw.csv' });
  assert.deepEqual(res.accessSummary, { readOnly: 1, writeOnly: 1, readWrite: 3, writableTotal: 4 });
  assert.equal(res.points[0].modbus.wire_address, 0);
  assert.equal(res.points[1].modbus.wire_address, 9);
  assert.equal(res.points[1].modbus.read_function_code, 3);
  assert.equal(res.points[1].modbus.write_function_code, 6);
  assert.equal(res.points[4].modbus.wire_address, 19);
  assert.equal(res.points[4].modbus.read_function_code, null);
  assert.equal(res.points[4].modbus.write_function_code, 6);
});

await runTest('6.2 Structured EtherNet/IP (tagName / pcccAddress) & DNP3 (pointGroup / pointIndex) CSVs', () => {
  const eipCsv = [
    'name,addressMode,tagName,pcccAddress,dataType,access',
    'Pump Running,symbolic,Pump1_Run,,BOOL,Read Only',
    'Target Speed,symbolic,Pump1_SpeedSP,,FLOAT32,Read / Write',
    'Legacy Register,pccc,,N7:0,INT16,Write Only',
  ].join('\n');
  const eipRes = normalizeCatalogCsv({ csvText: eipCsv, protocolCode: 'ETHERNET_IP', fileName: 'eip-native.csv' });
  assert.equal(eipRes.totalPoints, 3);
  assert.deepEqual(eipRes.accessSummary, { readOnly: 1, writeOnly: 1, readWrite: 1, writableTotal: 2 });
  assert.equal(eipRes.points[0].native.display_address, 'Pump1_Run');
  assert.equal(eipRes.points[0].native.mapping_fields.tagName, 'Pump1_Run');
  assert.equal(eipRes.points[1].native.display_address, 'Pump1_SpeedSP');
  assert.equal(eipRes.points[1].native.mapping_fields.tagName, 'Pump1_SpeedSP');
  assert.equal(eipRes.points[2].native.display_address, 'N7:0');

  const dnp3Csv = [
    'name,pointGroup,pointIndex,dataType,access',
    'Feeder Volts,AI,0,FLOAT32,Read Only',
    'Breaker Trip,BO,1,BOOL,Write Only',
    'Tap Setpoint,AO,2,INT16,Read / Write',
  ].join('\n');
  const dnp3Res = normalizeCatalogCsv({ csvText: dnp3Csv, protocolCode: 'DNP3_TCP', fileName: 'dnp3-native.csv' });
  assert.equal(dnp3Res.totalPoints, 3);
  assert.deepEqual(dnp3Res.accessSummary, { readOnly: 1, writeOnly: 1, readWrite: 1, writableTotal: 2 });
  assert.equal(dnp3Res.points[0].native.display_address, 'AI:0');
  assert.equal(dnp3Res.points[1].native.display_address, 'BO:1');
  assert.equal(dnp3Res.points[2].native.display_address, 'AO:2');
});

await runTest('6.3 Re-installing identical shipped .ngxdriver does not create duplicate disk files', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-cat-proto-test-nodup-'));
  let db = null;
  try {
    const tmpPkgDir = path.join(tmpDir, 'packages');
    fs.mkdirSync(tmpPkgDir, { recursive: true });
    const rawBuf = fs.readFileSync(path.join(ROOT_DIR, 'protocol-packages', 'raw-tcp.ngxdriver'));
    // Pre-populate shipped filename (without version suffix)
    fs.writeFileSync(path.join(tmpPkgDir, 'raw-tcp.ngxdriver'), rawBuf);
    db = createFreshProtocolDb(path.join(tmpDir, 'proto.sqlite'));
    const mod = createProtocolInstallerModule({
      getCatalogDb: () => db,
      packagesDir: tmpPkgDir,
    });
    const res = await mod.useCases.installProtocolPackage({
      fileName: 'raw-tcp.ngxdriver',
      archiveBase64: rawBuf.toString('base64'),
    });
    assert.equal(res.ok, true);
    const filesOnDisk = fs.readdirSync(tmpPkgDir).filter((f) => f.endsWith('.ngxdriver'));
    assert.deepEqual(filesOnDisk, ['raw-tcp.ngxdriver'], 'Should reuse existing identical archive on disk');
  } finally {
    try { db?.close(); } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// SUMMARY
// ============================================================================
console.log(`\n============================================================`);
console.log(`Catalog Manager & Protocol Installer Test Summary: ${passedCount} passed, ${failedCount} failed`);
console.log(`============================================================`);
if (failedCount > 0) {
  for (const f of failures) {
    console.error(`FAIL -> ${f.name}: ${f.err?.message || f.err}`);
  }
  process.exit(1);
}
console.log('PASS: All Catalog Manager & Protocol Installer tests passed!');
