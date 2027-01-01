// Comprehensive End-to-End Verification Suite for Phase 3 (Hardened):
// Enterprise Ask AI + 64-Table PostgreSQL 16 Runtime Bridge + Tree-Shaken Runnable ZIP Exporter.
//
// Verifies:
//   1. `ask-ai` catalog registration, aligned `manifest.json`, and Feature Builder prompt parsing (no false positives)
//   2. Hardened `loadDotEnvFile` (UTF-8 BOM, prototype guard, quoted `#` comments, single-pass escapes)
//   3. Bulletproof Export Security Guard (`.env*`, `modules/runtime-pg/.env.example`, `.sqlite`, non-empty `.env.example` secrets,
//      PEM keys & live OpenAI/Gemini API keys across ALL text files, `data/private/*`, `ngx-ai.key`, `ask-ai-admin.token`)
//   4. ZIP A (`ask-ai` ENABLED) vs ZIP B (`ask-ai` DISABLED) strict tree-shaking, `server/clean-runtime-data.mjs`,
//      `CLEAN_RUNTIME_DATA.cmd` (no EnableDelayedExpansion), deterministic `.env.example`, `pg` dependency
//   5. Real extracted `server/runtime-server.mjs` in isolated `os.tmpdir()` booted against REAL ephemeral PostgreSQL 16 via `.env`:
//      - `/api/modules/runtime-db/status` -> `engine: 'postgres'`, exact 40 tables, ZERO dbPath/serverVersion/dbName leaks
//      - Auto-synced `core_devices`, `core_tags`, `core_feature_tag_access`, `alarm_rules`, `hist_storage_policies`
//      - Fail-closed `pgDataAdapter.getEntitledScope` check (0 allowed -> `[]`, NEVER fails open)
//      - Live Modbus TCP polling -> TagBus -> PG16 `hist_samples` (OPC-UA GOOD=0) + `recomputeRecentRollups()` -> `hist_rollups_1m`
//      - Live ISA-18.2 Alarm lifecycle (RAISE -> ACK -> CLEAR) landing in PG `alarm_active_state` & `alarm_events`
//      - Live Ed25519 hot-unlock (`POST /api/modules/entitlements/apply`) syncing synchronously to PG `core_feature_tag_access`
//      - On-site device delete + re-add with same ID -> ZERO `23505 core_devices_pkey` crash
//      - Ask AI full HTTP lifecycle (`admin-session`, `status`, tenant isolation `403`, `knowledge`, `settings` stripping `testOk`,
//        `POST /clean` with `mode: 'telemetry'`, and real CLI `node server/clean-runtime-data.mjs --factory --confirm`)
//   6. Clean shutdown, safe junction unlink, and ephemeral PG16 database drop.

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { MODULE_CATALOG, normalizeFeatureConfig } from '../modules/_core/moduleContracts.mjs';
import {
  initPgRuntimeBridge,
  loadDotEnvFile,
} from '../modules/_core/pgRuntimeBridge.mjs';
import { signEntitlementGrant } from '../modules/_core/entitlementCrypto.mjs';
import { parseLocalFeaturePrompt } from '../modules/feature-builder/domain.mjs';
import {
  assertSafeExportEntries,
  buildRunnableProjectZip,
} from '../modules/_core/exportRuntimeZip.mjs';
import { extractZipBuffer, listZipEntries } from '../modules/_core/zipBuilder.mjs';
import { createPgDataAdapter } from '../modules/ask-ai/adapters/pgDataAdapter.mjs';
import { EXPECTED_TABLE_COUNTS } from '../modules/runtime-pg/domain/constants.mjs';
import { createPgRunnableRuntime } from '../modules/runtime-pg/index.mjs';
import { getAdminPgConfig, withEphemeralPgDb } from '../modules/runtime-pg/tests/_pgTestHarness.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = addr && typeof addr === 'object' ? addr.port : 4899;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHealth(url, timeoutMs = 30000, getErrLog = () => '') {
  const start = Date.now();
  while (Date.now() < start + timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {
      // Server still starting
    }
    await sleep(200);
  }
  const extra = getErrLog();
  throw new Error(
    `Server at ${url} did not become healthy within ${timeoutMs}ms.${extra ? `\nStderr:\n${extra}` : ''}`,
  );
}

async function apiJson(base, method, route, body, headers = {}) {
  const reqHeaders = {
    ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...headers,
  };
  const res = await fetch(`${base}${route}`, {
    method,
    headers: reqHeaders,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, ok: res.ok, json, text };
}

function startLocalModbusTcpResponder() {
  const registers = new Uint16Array(64);
  registers[0] = 92; // PG_01.Boiler_Temp = 92 °C (> 85 alarm threshold!)
  registers[1] = 19; // PG_01.Setpt = 19 °C
  registers[2] = 75; // PG_01.Locked_Pressure = 75 bar

  const coils = new Uint8Array(64);
  coils[0] = 1; // PG_01.Pump_Run = true

  const server = net.createServer((socket) => {
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      let offset = 0;
      while (offset + 8 <= chunk.length) {
        const txId = chunk.readUInt16BE(offset);
        const protoId = chunk.readUInt16BE(offset + 2);
        const lengthField = chunk.readUInt16BE(offset + 4);
        const frameLen = 6 + lengthField;
        if (offset + frameLen > chunk.length) break;

        const unitId = chunk.readUInt8(offset + 6);
        const fc = chunk.readUInt8(offset + 7);

        if (fc === 1 && frameLen >= 12) {
          const start = chunk.readUInt16BE(offset + 8);
          const qty = chunk.readUInt16BE(offset + 10);
          const byteCount = Math.max(1, Math.ceil(qty / 8));
          const resp = Buffer.alloc(9 + byteCount);
          resp.writeUInt16BE(txId, 0);
          resp.writeUInt16BE(protoId, 2);
          resp.writeUInt16BE(3 + byteCount, 4);
          resp.writeUInt8(unitId, 6);
          resp.writeUInt8(1, 7);
          resp.writeUInt8(byteCount, 8);
          for (let i = 0; i < qty; i++) {
            if (coils[start + i]) {
              resp[9 + Math.floor(i / 8)] |= 1 << (i % 8);
            }
          }
          socket.write(resp);
        } else if (fc === 3 && frameLen >= 12) {
          const start = chunk.readUInt16BE(offset + 8);
          const qty = chunk.readUInt16BE(offset + 10);
          const byteCount = qty * 2;
          const resp = Buffer.alloc(9 + byteCount);
          resp.writeUInt16BE(txId, 0);
          resp.writeUInt16BE(protoId, 2);
          resp.writeUInt16BE(3 + byteCount, 4);
          resp.writeUInt8(unitId, 6);
          resp.writeUInt8(3, 7);
          resp.writeUInt8(byteCount, 8);
          for (let i = 0; i < qty; i++) {
            resp.writeUInt16BE(registers[start + i] ?? 0, 9 + i * 2);
          }
          socket.write(resp);
        } else if (fc === 6 && frameLen >= 12) {
          const addr = chunk.readUInt16BE(offset + 8);
          const val = chunk.readUInt16BE(offset + 10);
          registers[addr] = val;
          socket.write(chunk.subarray(offset, offset + 12));
        }

        offset += frameLen;
      }
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        server,
        port: server.address().port,
        registers,
        coils,
      });
    });
  });
}

async function stopChildProcess(child) {
  if (!child || child.exitCode !== null || child.killed) return;
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      resolve();
    }, 5000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    try { child.kill(); } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

let passedChecks = 0;
function pass(label, detail = '') {
  passedChecks += 1;
  console.log(`[PASS #${String(passedChecks).padStart(2, '0')}] ${label}${detail ? ` — ${detail}` : ''}`);
}

let modbus = null;
let runtimeProc = null;
let extractDirA = null;
let dotEnvTmpDir = null;
let runtimeStderr = '';

try {
  // =========================================================================
  // CHECK 1: `ask-ai` catalog registration, aligned manifest & prompt parsing
  // =========================================================================
  const askAiCat = MODULE_CATALOG.find((m) => m.id === 'ask-ai');
  assert.ok(askAiCat, 'MODULE_CATALOG must register ask-ai');
  assert.equal(askAiCat.order, 100);
  assert.equal(askAiCat.defaultOn, false);
  assert.equal(askAiCat.group, 'Intelligence');

  const askAiManifest = JSON.parse(readFileSync(path.join(ROOT, 'modules', 'ask-ai', 'manifest.json'), 'utf8'));
  assert.equal(askAiManifest.order, 100, 'manifest.json order must match moduleContracts');
  assert.equal(askAiManifest.defaultEnabled, false, 'manifest.json defaultEnabled must match moduleContracts');

  const normDefault = normalizeFeatureConfig({ preset: 'full-scada' });
  assert.equal(normDefault.modules['ask-ai'], false, 'full-scada preset must keep ask-ai disabled by default');
  assert.equal(normDefault.askAi.enabled, false);

  // modules['ask-ai'] is single source of truth
  const normConflict = normalizeFeatureConfig({ modules: { 'ask-ai': false }, askAi: { enabled: true } });
  assert.equal(normConflict.askAi.enabled, false, 'modules["ask-ai"] must be single source of truth');

  for (const phrase of ['Enable Ask AI and historian', 'Add ngx ai copilot with ai rag', 'Turn on AI assistant']) {
    const diff = parseLocalFeaturePrompt(phrase, { devices: [], mappings: [] }, normDefault);
    assert.equal(diff.modules['ask-ai'], true, `Prompt "${phrase}" must enable ask-ai`);
  }
  const dragDiff = parseLocalFeaturePrompt('Enable alarms for drag conveyor', { devices: [], mappings: [] }, normDefault);
  assert.notEqual(dragDiff.modules['ask-ai'], true, 'Unrelated word "drag" must NOT enable ask-ai');
  pass('ask-ai module contract, manifest alignment & prompt parsing verified');

  // =========================================================================
  // CHECK 2: Hardened `loadDotEnvFile` (BOM, __proto__, quoted #, single-pass escape)
  // =========================================================================
  dotEnvTmpDir = path.join(ROOT, `.tmp-dotenv-test-${Date.now()}`);
  mkdirSync(dotEnvTmpDir, { recursive: true });
  const envTestFile = path.join(dotEnvTmpDir, 'hardened.env');
  writeFileSync(
    envTestFile,
    '\uFEFF' + [
      'BOM_KEY=loaded_with_bom',
      '__proto__=polluted',
      'constructor=polluted',
      'prototype=polluted',
      'QUOTED_HASH="keep # inside" # strip outside',
      "SINGLE_HASH='keep # single' # strip outside",
      'LITERAL_BACKSLASH="line1\\\\nnot_newline\\nreal_newline"',
      'UNQUOTED_HASH=plain_val # inline comment',
      'EXISTING_VAR=should_not_override',
    ].join('\n') + '\n',
    'utf8',
  );
  const envTarget = { EXISTING_VAR: 'keep_existing' };
  const envLoadRes = loadDotEnvFile(envTestFile, { override: false, targetEnv: envTarget });
  assert.equal(envLoadRes.loaded, true);
  assert.equal(envTarget.BOM_KEY, 'loaded_with_bom', 'UTF-8 BOM must be stripped cleanly');
  assert.equal(Object.prototype.hasOwnProperty.call(envTarget, '__proto__'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(envTarget, 'constructor'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(envTarget, 'prototype'), false);
  assert.equal(({}).polluted, undefined);
  assert.equal(envTarget.QUOTED_HASH, 'keep # inside');
  assert.equal(envTarget.SINGLE_HASH, 'keep # single');
  assert.equal(envTarget.LITERAL_BACKSLASH, 'line1\\nnot_newline\nreal_newline', 'Single-pass escape must preserve \\\\n');
  assert.equal(envTarget.UNQUOTED_HASH, 'plain_val');
  assert.equal(envTarget.EXISTING_VAR, 'keep_existing');
  pass('Hardened loadDotEnvFile (BOM, prototype guard, quoted #, single-pass escape) verified');

  // =========================================================================
  // CHECK 3: Bulletproof Export Security Guard unit assertions
  // =========================================================================
  assert.doesNotThrow(
    () => assertSafeExportEntries([
      { name: '.env.example', data: 'PGPASSWORD=\nRUNTIME_ENCRYPTION_MASTER_KEY=\nASK_AI_ADMIN_TOKEN=\n' },
      { name: 'server/device-knowledge-catalog/sources/seed.sqlite', data: Buffer.from([1, 2, 3]) },
    ], '{}'),
    'Root .env.example (empty secrets) and catalog seed must be allowed',
  );

  const forbiddenCases = [
    { label: 'exact .env', entries: [{ name: '.env', data: 'PGPASSWORD=secret' }], proj: '{}' },
    { label: '.env.local', entries: [{ name: '.env.local', data: 'PGPASSWORD=secret' }], proj: '{}' },
    { label: 'nested .env.example', entries: [{ name: 'modules/runtime-pg/.env.example', data: 'PGPASSWORD=change_me' }], proj: '{}' },
    { label: 'non-empty PGPASSWORD in root .env.example', entries: [{ name: '.env.example', data: 'PGPASSWORD=leaked\n' }], proj: '{}' },
    { label: 'ngx-ai.key', entries: [{ name: 'data/ngx-ai.key', data: 'deadbeef' }], proj: '{}' },
    { label: 'ask-ai-admin.token', entries: [{ name: 'ask-ai-admin.token', data: 'abc' }], proj: '{}' },
    { label: 'data/private/*', entries: [{ name: 'data/private/anything.txt', data: 'abc' }], proj: '{}' },
    { label: 'vendor-ed25519.key', entries: [{ name: 'data/vendor-ed25519.key', data: 'abc' }], proj: '{}' },
    { label: 'runtime .sqlite file', entries: [{ name: 'data/runtime.sqlite', data: Buffer.from('SQLite') }], proj: '{}' },
    { label: 'runtime .sqlite-wal file', entries: [{ name: 'data/runtime.sqlite-wal', data: Buffer.from('wal') }], proj: '{}' },
    {
      label: 'PEM private key in arbitrary .js file',
      entries: [{ name: 'public/js/leak.js', data: 'const k = "-----BEGIN PRIVATE KEY-----\\nAAA";' }],
      proj: '{}',
    },
    {
      label: 'OpenAI live key in non-project.json script',
      entries: [{ name: 'server/leak.mjs', data: 'const k = "sk-proj-abcdefghijklmnopqrstuvwxyz123456";' }],
      proj: '{}',
    },
    {
      label: 'Gemini live key in arbitrary config file',
      entries: [{ name: 'config.json', data: '{"key":"AIzaSyD-1234567890abcdefghijklmnopqrstuv"}' }],
      proj: '{}',
    },
  ];

  for (const tc of forbiddenCases) {
    assert.throws(
      () => assertSafeExportEntries(tc.entries, tc.proj),
      /Security violation/i,
      `Export Security Guard must reject ${tc.label}`,
    );
  }
  pass(`Bulletproof Export Security Guard rejected all ${forbiddenCases.length} leak vectors`);

  // =========================================================================
  // CHECK 4: Build ZIP A (`ask-ai` ENABLED + Ed25519 entitlements) & ZIP B (`ask-ai` DISABLED)
  // =========================================================================
  modbus = await startLocalModbusTcpResponder();

  const rawProjectId = 'proj_e2e_pg_ask_ai_01';
  const expectedDbSuffix = crypto.createHash('sha256').update(rawProjectId, 'utf8').digest('hex').slice(0, 16);
  const expectedDefaultDbName = `ngx_runtime_${expectedDbSuffix}`;

  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

  // Base grant enables 3 tags and locks PG_01.Locked_Pressure across all features!
  const baseGrant = signEntitlementGrant(
    {
      grantId: 'gr_base_pg_e2e_01',
      projectId: rawProjectId,
      grantType: 'base',
      issuedBy: 'E2E Vendor',
      issuedAt: new Date().toISOString(),
      features: {
        'real-time-overview': { enable: ['PG_01.Boiler_Temp', 'PG_01.Setpt', 'PG_01.Pump_Run'], disable: ['PG_01.Locked_Pressure'] },
        alarms: { enable: ['PG_01.Boiler_Temp', 'PG_01.Setpt', 'PG_01.Pump_Run'], disable: ['PG_01.Locked_Pressure'] },
        historian: { enable: ['PG_01.Boiler_Temp', 'PG_01.Setpt', 'PG_01.Pump_Run'], disable: ['PG_01.Locked_Pressure'] },
        trends: { enable: ['PG_01.Boiler_Temp', 'PG_01.Setpt', 'PG_01.Pump_Run'], disable: ['PG_01.Locked_Pressure'] },
        reports: { enable: ['PG_01.Boiler_Temp', 'PG_01.Setpt', 'PG_01.Pump_Run'], disable: ['PG_01.Locked_Pressure'] },
        'tag-list': { enable: ['PG_01.Boiler_Temp', 'PG_01.Setpt', 'PG_01.Pump_Run'], disable: ['PG_01.Locked_Pressure'] },
        'ask-ai': { enable: ['PG_01.Boiler_Temp', 'PG_01.Setpt', 'PG_01.Pump_Run'], disable: ['PG_01.Locked_Pressure'] },
      },
    },
    privateKeyPem,
  );

  const projectMeta = {
    id: rawProjectId,
    name: 'Boiler Plant PG16 E2E',
    type: 'Industrial',
    designMode: 'modular',
  };

  const commConfig = {
    version: 1,
    devices: [
      {
        id: 'dev_plc_pg_01',
        name: 'PLC-PG-01',
        protocol: 'modbus-tcp',
        host: '127.0.0.1',
        port: modbus.port,
        unitId: 1,
        pollMs: 250,
        timeoutMs: 2000,
        staleMs: 6000,
        enabled: true,
      },
    ],
    mappings: [
      {
        id: 'map_boiler_temp',
        deviceId: 'dev_plc_pg_01',
        tag: 'PG_01.Boiler_Temp',
        displayName: 'Boiler Outlet Temperature',
        unit: '°C',
        type: 'uint16',
        area: 'holding',
        address: 0,
        byteOrder: 'ABCD',
        scale: 1,
        offset: 0,
        access: 'read',
        writeEnabled: false,
        enabled: true,
      },
      {
        id: 'map_setpt',
        deviceId: 'dev_plc_pg_01',
        tag: 'PG_01.Setpt',
        displayName: 'Boiler Temperature Setpoint',
        unit: '°C',
        type: 'uint16',
        area: 'holding',
        address: 1,
        byteOrder: 'ABCD',
        scale: 1,
        offset: 0,
        access: 'read-write',
        writeEnabled: true,
        writeMin: 10,
        writeMax: 95,
        writeFunctionCode: 6,
        enabled: true,
      },
      {
        id: 'map_pump_run',
        deviceId: 'dev_plc_pg_01',
        tag: 'PG_01.Pump_Run',
        displayName: 'Feed Pump Run Status',
        type: 'boolean',
        area: 'coil',
        address: 0,
        access: 'read',
        writeEnabled: false,
        enabled: true,
      },
      {
        id: 'map_locked_pressure',
        deviceId: 'dev_plc_pg_01',
        tag: 'PG_01.Locked_Pressure',
        displayName: 'Phase-2 Steam Pressure',
        unit: 'bar',
        type: 'uint16',
        area: 'holding',
        address: 2,
        byteOrder: 'ABCD',
        scale: 1,
        offset: 0,
        access: 'read',
        writeEnabled: false,
        enabled: true,
      },
    ],
  };

  const featureConfigA = {
    preset: 'custom',
    modules: {
      'real-time-overview': true,
      alarms: true,
      historian: true,
      trends: true,
      reports: true,
      'event-log': true,
      'tag-list': true,
      scheduler: false,
      recipes: false,
      'ask-ai': true,
    },
    askAi: {
      enabled: true,
      dbEngine: 'postgres',
    },
    historian: {
      intervalMs: 250,
      covDeadband: 0,
      retentionDays: 90,
      tags: 'ALL',
    },
    alarms: {
      rules: [
        {
          id: 'alm_boiler_hi',
          name: 'Boiler High Temp',
          tag: 'PG_01.Boiler_Temp',
          operator: '>',
          threshold: 85,
          deadband: 1,
          delayMs: 0,
          priority: 'HIGH',
          enabled: true,
        },
      ],
    },
    reports: { dailyEnabled: true, timezone: 'UTC' },
  };

  const zipA = await buildRunnableProjectZip({
    projectRoot: ROOT,
    project: projectMeta,
    commConfig,
    featureConfig: featureConfigA,
    entitlementBundle: { publicKeyPem, grants: [baseGrant] },
    exportMode: 'standard',
    designScene: false,
  });

  const entriesA = listZipEntries(zipA.zipBuffer).map((e) => e.name);
  assert.ok(entriesA.includes('modules/ask-ai/service.mjs'), 'ZIP A must include modules/ask-ai/service.mjs');
  assert.ok(entriesA.includes('modules/ask-ai/ui.js'), 'ZIP A must include modules/ask-ai/ui.js');
  assert.ok(entriesA.includes('CLEAN_RUNTIME_DATA.cmd'), 'ZIP A must include CLEAN_RUNTIME_DATA.cmd');
  assert.ok(entriesA.includes('server/clean-runtime-data.mjs'), 'ZIP A must include server/clean-runtime-data.mjs');
  assert.ok(entriesA.includes('.env.example'), 'ZIP A must include root .env.example');
  assert.ok(!entriesA.includes('modules/runtime-pg/.env.example'), 'ZIP A must NOT bundle modules/runtime-pg/.env.example');
  assert.ok(entriesA.some((n) => n.startsWith('modules/runtime-pg/migrations/core/')));
  assert.ok(entriesA.some((n) => n.startsWith('modules/runtime-pg/migrations/mod_ngx_ai/')));
  assert.ok(entriesA.some((n) => n.startsWith('modules/runtime-pg/migrations/mod_historian/')));
  assert.ok(!entriesA.some((n) => n.startsWith('modules/runtime-pg/migrations/mod_recipes/')));
  assert.ok(!entriesA.some((n) => n.startsWith('modules/runtime-pg/migrations/mod_scheduler/')));
  assert.ok(!entriesA.some((n) => n.startsWith('modules/runtime-pg/tests/')));
  assert.ok(!entriesA.some((n) => /(?:^|\/)\.env$/i.test(n)));
  assert.ok(!entriesA.some((n) => n.toLowerCase().includes('ngx-ai.key')));
  assert.ok(!entriesA.some((n) => n.toLowerCase().includes('ask-ai-admin.token')));
  assert.ok(!entriesA.some((n) => n.toLowerCase().includes('vendor-ed25519.key')));
  assert.ok(!entriesA.some((n) => n.toLowerCase().startsWith('data/private/')));
  pass('ZIP A (ask-ai ENABLED) structure, clean-runtime-data CLI & zero-secret checks passed', `${entriesA.length} entries`);

  // Build ZIP B (`ask-ai` DISABLED) — strict tree-shaking proof
  const zipB = await buildRunnableProjectZip({
    projectRoot: ROOT,
    project: { ...projectMeta, id: 'proj_e2e_no_ask_ai_02' },
    commConfig,
    featureConfig: {
      preset: 'custom',
      modules: {
        'real-time-overview': true,
        alarms: false,
        historian: true,
        trends: false,
        reports: false,
        'event-log': false,
        'tag-list': true,
        scheduler: false,
        recipes: false,
        'ask-ai': false,
      },
    },
    exportMode: 'standard',
    designScene: false,
  });

  const entriesB = listZipEntries(zipB.zipBuffer).map((e) => e.name);
  assert.ok(!entriesB.some((n) => n.startsWith('modules/ask-ai/')));
  assert.ok(!entriesB.some((n) => n.startsWith('modules/runtime-pg/migrations/mod_ngx_ai/')));
  assert.ok(!entriesB.includes('CLEAN_RUNTIME_DATA.cmd'));
  assert.ok(!entriesB.includes('server/clean-runtime-data.mjs'));
  assert.ok(!entriesB.some((n) => n.startsWith('modules/runtime-pg/migrations/mod_alarms/')));
  assert.ok(entriesB.some((n) => n.startsWith('modules/runtime-pg/migrations/core/')));
  assert.ok(entriesB.some((n) => n.startsWith('modules/runtime-pg/migrations/mod_historian/')));
  pass('ZIP B (ask-ai DISABLED) strict tree-shaking verified', '0 ask-ai files, 0 mod_ngx_ai migrations, 0 cleanup CLI');

  // =========================================================================
  // CHECK 5: Extract ZIP A to isolated os.tmpdir() & boot on REAL PG16!
  // =========================================================================
  extractDirA = path.join(os.tmpdir(), `merge-e2e-pg-ask-ai-${Date.now()}`);
  extractZipBuffer(zipA.zipBuffer, extractDirA);

  const cleanCmdText = readFileSync(path.join(extractDirA, 'CLEAN_RUNTIME_DATA.cmd'), 'utf8');
  assert.ok(!/EnableDelayedExpansion/i.test(cleanCmdText), 'CLEAN_RUNTIME_DATA.cmd must NOT enable EnableDelayedExpansion');
  assert.ok(cleanCmdText.includes('node server/clean-runtime-data.mjs'), 'CLEAN_RUNTIME_DATA.cmd must invoke clean-runtime-data.mjs');

  const envExampleText = readFileSync(path.join(extractDirA, '.env.example'), 'utf8');
  assert.ok(envExampleText.includes(`PGDATABASE=${expectedDefaultDbName}`));
  assert.ok(/^PGPASSWORD=$/m.test(envExampleText));
  assert.ok(/^RUNTIME_ENCRYPTION_MASTER_KEY=$/m.test(envExampleText));
  assert.equal(/ASK_AI_ADMIN_TOKEN/i.test(envExampleText), false, '.env.example must NOT contain legacy ASK_AI_ADMIN_TOKEN');

  const pkgJson = JSON.parse(readFileSync(path.join(extractDirA, 'package.json'), 'utf8'));
  assert.ok(pkgJson?.dependencies?.pg, 'Generated runtime package.json must include pg dependency');

  // Link workspace node_modules explicitly via junction/symlink in isolated tmpdir
  const nmTarget = path.join(ROOT, 'node_modules');
  const nmLink = path.join(extractDirA, 'node_modules');
  symlinkSync(nmTarget, nmLink, process.platform === 'win32' ? 'junction' : 'dir');
  pass('Extracted ZIP A to isolated os.tmpdir() with explicit node_modules link');

  const expectedTableCount =
    EXPECTED_TABLE_COUNTS.core +
    EXPECTED_TABLE_COUNTS.mod_realtime +
    EXPECTED_TABLE_COUNTS.mod_historian +
    EXPECTED_TABLE_COUNTS.mod_trends +
    EXPECTED_TABLE_COUNTS.mod_alarms +
    EXPECTED_TABLE_COUNTS.mod_events +
    EXPECTED_TABLE_COUNTS.mod_reports +
    EXPECTED_TABLE_COUNTS.mod_ngx_ai;

  await withEphemeralPgDb('e2e_ask_ai', async ({ db, dbName }) => {
    const adminPg = getAdminPgConfig();
    const masterKey = crypto.randomBytes(32).toString('hex');

    writeFileSync(
      path.join(extractDirA, '.env'),
      [
        'RUNTIME_DB_ENGINE=postgres',
        'RUNTIME_PG_REQUIRED=true',
        `PGHOST=${adminPg.host}`,
        `PGPORT=${adminPg.port}`,
        `PGUSER=${adminPg.user}`,
        `PGPASSWORD=${adminPg.password}`,
        `PGDATABASE=${dbName}`,
        'PGSSLMODE=disable',
        `RUNTIME_ENCRYPTION_MASTER_KEY=${masterKey}`,
      ].join('\n') + '\n',
      'utf8',
    );

    const runtimePort = await getFreePort();
    const runtimeBase = `http://127.0.0.1:${runtimePort}`;

    const cleanChildEnv = { ...process.env, PORT: String(runtimePort) };
    for (const k of [
      'PGHOST', 'PGPORT', 'PGUSER', 'PGPASSWORD', 'PGDATABASE', 'PGSSLMODE',
      'DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD', 'DB_NAME',
      'RUNTIME_DB_ENGINE', 'RUNTIME_PG_REQUIRED',
      'RUNTIME_ENCRYPTION_MASTER_KEY', 'ASK_AI_ADMIN_TOKEN',
    ]) {
      delete cleanChildEnv[k];
    }

    runtimeProc = spawn(process.execPath, ['server/runtime-server.mjs'], {
      cwd: extractDirA,
      env: cleanChildEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    runtimeProc.stderr.on('data', (d) => { runtimeStderr += d.toString(); });

    await waitForHealth(`${runtimeBase}/api/health`, 30000, () => runtimeStderr);
    pass('Extracted standalone runtime-server.mjs booted cleanly with .env -> PG16', `port=${runtimePort}, db=${dbName}`);

    // 5a. Verify minimal safe /api/modules/runtime-db/status (H3 + L3)
    const dbStatusRes = await apiJson(runtimeBase, 'GET', '/api/modules/runtime-db/status');
    assert.equal(dbStatusRes.status, 200, `runtime-db/status failed: ${dbStatusRes.text}`);
    assert.equal(dbStatusRes.json?.engine, 'postgres');
    assert.equal(dbStatusRes.json?.connected, true);
    assert.equal(dbStatusRes.json?.tableCount, expectedTableCount);
    assert.equal(dbStatusRes.json?.dbPath, undefined, 'runtime-db/status must NOT expose dbPath');
    assert.equal(dbStatusRes.json?.db, undefined, 'runtime-db/status must NOT expose raw db serverVersion/database');
    assert.equal(dbStatusRes.json?.sqliteFallbackActive, undefined, 'runtime-db/status must NOT report sqliteFallbackActive');
    const pgProjectId = dbStatusRes.json.projectId;
    assert.ok(pgProjectId, 'Expected deterministic UUID pgProjectId');
    pass('GET /api/modules/runtime-db/status verified minimal & safe', `engine=postgres, tableCount=${expectedTableCount}`);

    // 5b. Verify PG16 topology + entitlements + Plant Default policy
    const devRows = await db.query('SELECT id, device_key, display_name FROM core_devices WHERE project_id = $1 AND deleted_at_ms IS NULL', [pgProjectId]);
    assert.equal(devRows.rows.length, 1);
    assert.equal(devRows.rows[0].display_name, 'PLC-PG-01');

    const tagRows = await db.query('SELECT tag_id, tag_key, access_mode FROM core_tags WHERE project_id = $1 AND deleted_at_ms IS NULL ORDER BY tag_key ASC', [pgProjectId]);
    assert.deepEqual(
      tagRows.rows.map((r) => r.tag_key),
      ['PG_01.Boiler_Temp', 'PG_01.Locked_Pressure', 'PG_01.Pump_Run', 'PG_01.Setpt'],
    );

    const policyRows = await db.query('SELECT policy_name FROM hist_storage_policies WHERE project_id = $1', [pgProjectId]);
    assert.ok(policyRows.rows.some((r) => r.policy_name === 'Plant Default'));

    // 5c. Connect real Modbus TCP -> verify live PG hist_samples + ISA-18.2 alarm RAISE -> ACK -> CLEAR!
    const commScope = `ai-proj:${rawProjectId}`;
    const lease = 'e2e-pg-lease';
    const cfgRes = await apiJson(runtimeBase, 'POST', '/api/communication/configure', { scope: commScope, lease });
    assert.equal(cfgRes.status, 200);
    const sessionId = cfgRes.json.sessionId;
    const connRes = await apiJson(runtimeBase, 'POST', '/api/communication/connect', {
      sessionId,
      lease,
      deviceId: 'dev_plc_pg_01',
    });
    assert.equal(connRes.status, 200);

    let pgSampleCount = 0;
    let activePgAlarms = [];
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      await apiJson(runtimeBase, 'GET', `/api/communication/status?id=${encodeURIComponent(sessionId)}&lease=${encodeURIComponent(lease)}`);
      const cntRes = await db.query('SELECT COUNT(*)::int AS cnt FROM hist_samples WHERE status_code = 0 AND value_num = 92');
      pgSampleCount = Number(cntRes.rows[0]?.cnt || 0);
      const almRes = await db.query(
        `SELECT s.state, e.id AS event_id, e.trigger_value
         FROM alarm_active_state s
         INNER JOIN alarm_rules r ON r.id = s.rule_id
         LEFT JOIN alarm_events e ON e.id = s.active_event_id
         WHERE r.project_id = $1 AND s.state = 'UNACK_ACTIVE'`,
        [pgProjectId],
      );
      activePgAlarms = almRes.rows;
      if (pgSampleCount >= 1 && activePgAlarms.length >= 1) break;
      await sleep(300);
    }
    assert.ok(pgSampleCount >= 1, `Expected GOOD Boiler_Temp=92 samples in PG hist_samples, got ${pgSampleCount}`);
    assert.ok(activePgAlarms.length >= 1, 'Expected live ISA-18.2 UNACK_ACTIVE alarm synced into PG alarm_active_state & alarm_events!');

    // ACK via SQLite/REST alarms module -> verify PG alarm_active_state becomes ACK_ACTIVE!
    const restActiveAlarms = await apiJson(runtimeBase, 'GET', `/api/modules/alarms/events?projectId=${encodeURIComponent(rawProjectId)}&state=active`);
    assert.equal(restActiveAlarms.status, 200);
    const alarmEvId = restActiveAlarms.json?.items?.[0]?.id;
    assert.ok(alarmEvId, 'Expected active alarm event ID from /api/modules/alarms/events');

    const ackRes = await apiJson(runtimeBase, 'POST', `/api/modules/alarms/events/${encodeURIComponent(alarmEvId)}/ack`, {
      projectId: rawProjectId,
      actor: 'plant-operator',
      comment: 'Verified high boiler temp in PG16 E2E',
    });
    assert.equal(ackRes.status, 200);

    // Lower Boiler_Temp to 40 (< 85) -> verify CLEAR transitions PG alarm_active_state to NORMAL & sets cleared_at_ms!
    modbus.registers[0] = 40;
    let pgClearedOk = false;
    const clearDeadline = Date.now() + 8000;
    while (Date.now() < clearDeadline) {
      await apiJson(runtimeBase, 'GET', `/api/communication/status?id=${encodeURIComponent(sessionId)}&lease=${encodeURIComponent(lease)}`);
      const clrCheck = await db.query(
        `SELECT s.state, e.acked_at_ms, e.cleared_at_ms
         FROM alarm_active_state s
         INNER JOIN alarm_rules r ON r.id = s.rule_id
         INNER JOIN alarm_events e ON e.rule_id = r.id
         WHERE r.project_id = $1
         ORDER BY e.raised_at_ms DESC LIMIT 1`,
        [pgProjectId],
      );
      const row = clrCheck.rows[0];
      if (row && row.state === 'NORMAL' && row.acked_at_ms !== null && row.cleared_at_ms !== null) {
        pgClearedOk = true;
        break;
      }
      await sleep(300);
    }
    assert.ok(pgClearedOk, 'Expected PG alarm_active_state=NORMAL with acked_at_ms & cleared_at_ms populated after ACK + CLEAR');
    pass('Live Modbus TCP -> PG16 hist_samples + ISA-18.2 Alarm RAISE -> ACK -> CLEAR verified');

    // 5d. Verify `recomputeRecentRollups()` bucket alignment, UNCERTAIN bad_count (`status_code <> 0`),
    //     non-truncation on partial lookback, and hierarchical 1m -> 1h -> 1d cascade!
    const boilerTagRow = tagRows.rows.find((r) => r.tag_key === 'PG_01.Boiler_Temp');
    assert.ok(boilerTagRow, 'Expected PG_01.Boiler_Temp tag row');
    const boilerTagId = Number(boilerTagRow.tag_id);

    // Seed deterministic minute bucket with 2 GOOD samples + 1 UNCERTAIN (1073741824) sample
    const nowBucketStart = Math.floor(Date.now() / 60_000) * 60_000;
    const prevBucketStart = nowBucketStart - 60_000;
    await db.query(
      `INSERT INTO hist_samples (tag_id, source_ts_ms, ingested_ts_ms, value_num, value_text, status_code, source_code)
       VALUES
         ($1, $2, $2, 60, '60', 0, 1),
         ($1, $3, $3, 80, '80', 0, 1),
         ($1, $4, $4, 70, '70', 1073741824, 1)
       ON CONFLICT DO NOTHING`,
      [boilerTagId, prevBucketStart + 5_000, prevBucketStart + 35_000, prevBucketStart + 50_000],
    );

    const rollupRuntime = await createPgRunnableRuntime({
      db,
      projectId: pgProjectId,
      projectSlug: rawProjectId,
      projectName: projectMeta.name,
      enabledModules: ['mod_realtime', 'mod_historian', 'mod_trends', 'mod_alarms', 'mod_events', 'mod_reports', 'mod_ngx_ai'],
    });
    const rollupBridge = await initPgRuntimeBridge({ pgRuntime: rollupRuntime, runtimeProjectId: rawProjectId });
    const rollupRes = await rollupBridge.recomputeRecentRollups({ nowMs: nowBucketStart + 30_000 });
    assert.equal(rollupRes.ok, true);

    const prev1mRes = await db.query(
      'SELECT sample_count, bad_count, min_val, max_val, avg_val FROM hist_rollups_1m WHERE tag_id = $1 AND bucket_ms = $2',
      [boilerTagId, prevBucketStart],
    );
    assert.equal(prev1mRes.rows.length, 1, 'Expected exact aligned 1m bucket for prevBucketStart');
    const prev1mBefore = prev1mRes.rows[0];
    assert.ok(Number(prev1mBefore.bad_count) >= 1, 'UNCERTAIN (status_code=1073741824) must be counted in bad_count (status_code <> 0)');

    // Re-run with a mid-minute lookback that cuts across prevBucketStart -> aligned boundary MUST NOT truncate prev1m!
    await rollupBridge.recomputeRecentRollups({
      nowMs: prevBucketStart + 90_000,
      lookback1mMs: 65_000, // unaligned raw start would be prevBucketStart + 25_000 (missing +5_000 sample!)
    });
    const prev1mAfterRes = await db.query(
      'SELECT sample_count, bad_count, min_val, max_val FROM hist_rollups_1m WHERE tag_id = $1 AND bucket_ms = $2',
      [boilerTagId, prevBucketStart],
    );
    assert.equal(
      Number(prev1mAfterRes.rows[0].sample_count),
      Number(prev1mBefore.sample_count),
      'Bucket-aligned recomputeRecentRollups must NEVER truncate an existing complete 1m bucket',
    );

    // Verify hierarchical cascade populated hist_rollups_1h AND hist_rollups_1d
    const r1hRows = await db.query('SELECT COUNT(*)::int AS cnt, SUM(bad_count)::int AS bad_sum FROM hist_rollups_1h WHERE tag_id = $1', [boilerTagId]);
    const r1dRows = await db.query('SELECT COUNT(*)::int AS cnt, SUM(bad_count)::int AS bad_sum FROM hist_rollups_1d WHERE tag_id = $1', [boilerTagId]);
    assert.ok(Number(r1hRows.rows[0]?.cnt || 0) >= 1, 'Expected cascaded hist_rollups_1h row');
    assert.ok(Number(r1hRows.rows[0]?.bad_sum || 0) >= 1, 'Expected cascaded hist_rollups_1h bad_count >= 1');
    assert.ok(Number(r1dRows.rows[0]?.cnt || 0) >= 1, 'Expected cascaded hist_rollups_1d row');
    assert.ok(Number(r1dRows.rows[0]?.bad_sum || 0) >= 1, 'Expected cascaded hist_rollups_1d bad_count >= 1');
    await rollupBridge.close();
    await rollupRuntime.shutdown();
    pass('PG16 Historian aligned 1m -> 1h -> 1d cascaded rollups & UNCERTAIN bad_count verified', `1h=${r1hRows.rows[0].cnt}, 1d=${r1dRows.rows[0].cnt}`);

    // 5d-2. Verify deleting an ACTIVE alarm rule clears PG alarm_active_state (0 ghost active alarms!)
    const ghostRuleRes = await apiJson(runtimeBase, 'POST', '/api/modules/alarms/rules', {
      projectId: rawProjectId,
      name: 'Temp Delete-Active Rule',
      tagName: 'PG_01.Boiler_Temp',
      operator: '>',
      threshold: 30, // current Boiler_Temp = 40 > 30 -> raises immediately!
      severity: 'high',
      enabled: true,
    });
    assert.equal(ghostRuleRes.status, 201, `Create temp active rule failed: ${ghostRuleRes.text}`);
    const ghostRuleId = ghostRuleRes.json?.rule?.id;
    assert.ok(ghostRuleId, 'Expected created temp alarm rule id');

    let ghostRaised = false;
    const ghostRaiseDeadline = Date.now() + 8000;
    while (Date.now() < ghostRaiseDeadline) {
      await apiJson(runtimeBase, 'GET', `/api/communication/status?id=${encodeURIComponent(sessionId)}&lease=${encodeURIComponent(lease)}`);
      const gCheck = await db.query(
        `SELECT s.state FROM alarm_active_state s
         INNER JOIN alarm_rules r ON r.id = s.rule_id
         WHERE r.project_id = $1 AND r.rule_name = 'Temp Delete-Active Rule' AND s.state <> 'NORMAL'`,
        [pgProjectId],
      );
      if (gCheck.rows.length >= 1) {
        ghostRaised = true;
        break;
      }
      await sleep(300);
    }
    assert.ok(ghostRaised, 'Expected Temp Delete-Active Rule to raise in PG before deletion');

    const delRuleRes = await apiJson(
      runtimeBase,
      'DELETE',
      `/api/modules/alarms/rules/${encodeURIComponent(ghostRuleId)}?projectId=${encodeURIComponent(rawProjectId)}`,
    );
    assert.equal(delRuleRes.status, 200, `Delete active rule failed: ${delRuleRes.text}`);

    let ghostCleared = false;
    const ghostClearDeadline = Date.now() + 5000;
    while (Date.now() < ghostClearDeadline) {
      const remainingActive = await db.query(
        `SELECT s.state, r.enabled FROM alarm_active_state s
         INNER JOIN alarm_rules r ON r.id = s.rule_id
         WHERE r.project_id = $1 AND r.rule_name = 'Temp Delete-Active Rule'`,
        [pgProjectId],
      );
      if (
        remainingActive.rows.length > 0 &&
        remainingActive.rows.every((row) => row.state === 'NORMAL' && row.enabled === false)
      ) {
        ghostCleared = true;
        break;
      }
      await sleep(200);
    }
    assert.ok(ghostCleared, 'Deleting an active alarm rule MUST clear PG alarm_active_state to NORMAL with enabled=false (0 ghost alarms)');
    pass('Deleting active alarm rule clears PG alarm_active_state to NORMAL (0 ghost alarms)');

    // 5e. Ask AI no-PIN standalone open mode, pre-unlock entitlement isolation (3 tags), live Ed25519 hot-unlock (4 tags!), & fail-closed 0-allowed check
    const statusPre = await apiJson(runtimeBase, 'GET', '/api/modules/ask-ai/status');
    assert.equal(statusPre.status, 200);
    assert.equal(statusPre.json?.mode, 'pg');
    assert.equal(statusPre.json?.storageBackend, 'postgres');
    assert.equal(statusPre.json?.authMode, 'standalone_open');
    assert.equal(statusPre.json?.admin, true);
    assert.equal(statusPre.json?.pinRequired, false);
    assert.equal(statusPre.json?.entitledTagCount, 3, 'Before unlock: PG_01.Locked_Pressure must be blocked (3 entitled tags)');

    // Foreign tenant must be 403 PROJECT_FORBIDDEN
    const foreignRes = await apiJson(runtimeBase, 'GET', '/api/modules/ask-ai/status?projectId=foreign_proj_999');
    assert.equal(foreignRes.status, 403);
    assert.equal(foreignRes.json?.code, 'PROJECT_FORBIDDEN');

    // Live Ed25519 hot-unlock -> synchronously updates PG core_feature_tag_access BEFORE 200 OK!
    const unlockGrant = signEntitlementGrant(
      {
        grantId: 'gr_unlock_pg_e2e_02',
        projectId: rawProjectId,
        grantType: 'unlock',
        issuedBy: 'E2E Vendor',
        issuedAt: new Date().toISOString(),
        features: {
          'ask-ai': { enable: ['PG_01.Locked_Pressure'], disable: [] },
          'real-time-overview': { enable: ['PG_01.Locked_Pressure'], disable: [] },
        },
      },
      privateKeyPem,
    );
    const applyUnlockRes = await apiJson(runtimeBase, 'POST', '/api/modules/entitlements/apply', {
      projectId: rawProjectId,
      grant: unlockGrant,
      actor: 'e2e-engineer',
    });
    assert.equal(applyUnlockRes.status, 200, `apply unlock failed: ${applyUnlockRes.text}`);

    // IMMEDIATELY query Ask AI knowledge (no sleep!, NO PIN!) — proves synchronous PG entitlement sync!
    const knowPost = await apiJson(runtimeBase, 'GET', '/api/modules/ask-ai/knowledge');
    assert.equal(knowPost.status, 200);
    assert.deepEqual(
      (knowPost.json?.items || []).map((t) => t.tagKey).sort(),
      ['PG_01.Boiler_Temp', 'PG_01.Locked_Pressure', 'PG_01.Pump_Run', 'PG_01.Setpt'],
    );

    // Direct fail-closed check on pgDataAdapter.getEntitledScope when ALL tags are denied (allowed=false)
    await db.query(`UPDATE core_feature_tag_access SET allowed = false WHERE project_id = $1 AND module_key = 'mod_ngx_ai'`, [pgProjectId]);
    const fcAdapter = createPgDataAdapter({ pgPool: db });
    const fcScope = await fcAdapter.getEntitledScope(pgProjectId, { isAdmin: false });
    assert.equal(fcScope.totalEntitledTagCount, 0, 'CRITICAL: pgDataAdapter MUST fail closed (0 tags) when all tags have allowed=false');
    assert.deepEqual(fcScope.allowedTagIds, []);
    // Restore allowed flags for remaining tests
    await db.query(`UPDATE core_feature_tag_access SET allowed = true WHERE project_id = $1 AND module_key = 'mod_ngx_ai'`, [pgProjectId]);
    pass('Ed25519 synchronous hot-unlock to PG & fail-closed 0-allowed scope verified');

    // 5f. On-site device delete & re-add with SAME ID -> ZERO `23505 core_devices_pkey` crash!
    const delDevComm = { version: 1, devices: [], mappings: [] };
    const delDevRes = await apiJson(runtimeBase, 'POST', `/api/communication/settings?scope=${encodeURIComponent(commScope)}`, {
      scope: commScope,
      config: delDevComm,
    });
    assert.equal(delDevRes.status, 200);
    await sleep(400);
    const softDelCheck = await db.query('SELECT deleted_at_ms FROM core_devices WHERE project_id = $1', [pgProjectId]);
    assert.ok(softDelCheck.rows[0]?.deleted_at_ms !== null, 'Device should be soft-deleted in PG');

    // Re-add the EXACT SAME device ID & mappings!
    const reAddRes = await apiJson(runtimeBase, 'POST', `/api/communication/settings?scope=${encodeURIComponent(commScope)}`, {
      scope: commScope,
      config: commConfig,
    });
    assert.equal(reAddRes.status, 200);
    await sleep(500);
    const restoredCheck = await db.query('SELECT deleted_at_ms, display_name FROM core_devices WHERE project_id = $1 AND deleted_at_ms IS NULL', [pgProjectId]);
    assert.equal(restoredCheck.rows.length, 1, 'Re-added device must restore cleanly without 23505 core_devices_pkey error');
    assert.equal(restoredCheck.rows[0].display_name, 'PLC-PG-01');
    pass('On-site device delete & re-add with same ID restored cleanly in PG16 (zero 23505 crash)');

    // 5g. Ask AI Settings (testOk stripped + AES-256-GCM, NO PIN!) -> `mode: 'telemetry'` clean -> CLI `--factory --confirm` clean (NO PIN!)!
    const fakeKey = 'sk-e2e-encryption-verify-secret-99999999';
    const saveSettingsRes = await apiJson(
      runtimeBase,
      'POST',
      '/api/modules/ask-ai/settings',
      { provider: 'openai', model: 'gpt-4o-mini', apiKey: fakeKey, testOk: true },
    );
    assert.equal(saveSettingsRes.status, 200);
    assert.equal(saveSettingsRes.json?.settings?.testOk, null, 'Client-supplied testOk: true MUST be stripped');
    assert.equal(saveSettingsRes.json?.settings?.hasKey, true);

    const rawSettingsRow = await db.query('SELECT encrypted_secret, test_ok FROM ai_provider_settings WHERE project_id = $1', [pgProjectId]);
    assert.equal(rawSettingsRow.rows.length, 1);
    assert.ok(!String(rawSettingsRow.rows[0].encrypted_secret || '').includes(fakeKey));

    // Telemetry clean: preserves settings, clears test telemetry/alarms
    const telCleanRes = await apiJson(
      runtimeBase,
      'POST',
      '/api/modules/ask-ai/clean',
      { mode: 'telemetry', confirm: true },
    );
    assert.equal(telCleanRes.status, 200, `POST /ask-ai/clean (telemetry) failed: ${telCleanRes.text}`);
    assert.equal(telCleanRes.json?.mode, 'telemetry');

    const postTelSettings = await db.query('SELECT COUNT(*)::int AS cnt FROM ai_provider_settings WHERE project_id = $1', [pgProjectId]);
    assert.equal(Number(postTelSettings.rows[0]?.cnt || 0), 1, 'Telemetry clean must preserve provider settings');

    // Execute REAL shipped CLI `server/clean-runtime-data.mjs --factory --confirm` with NO PIN!
    const cliOut = execFileSync(
      process.execPath,
      [
        'server/clean-runtime-data.mjs',
        '--factory',
        '--confirm',
        `--url=${runtimeBase}`,
      ],
      { cwd: extractDirA, encoding: 'utf8' },
    );
    assert.ok(cliOut.includes('[OK] Ask AI factory cleanup completed'), `Unexpected CLI output: ${cliOut}`);

    const postFactorySettings = await db.query('SELECT COUNT(*)::int AS cnt FROM ai_provider_settings WHERE project_id = $1', [pgProjectId]);
    assert.equal(Number(postFactorySettings.rows[0]?.cnt || 0), 0, 'Factory clean CLI must remove ai_provider_settings');

    const postFactoryStatus = await apiJson(runtimeBase, 'GET', '/api/modules/ask-ai/status');
    assert.equal(postFactoryStatus.status, 200);
    assert.equal(postFactoryStatus.json?.authMode, 'standalone_open');
    assert.equal(postFactoryStatus.json?.admin, true);
    assert.equal(postFactoryStatus.json?.pinRequired, false);
    assert.equal(postFactoryStatus.json?.settings, null);
    pass('Ask AI settings + telemetry clean + real CLI clean-runtime-data.mjs --factory verified');

    await stopChildProcess(runtimeProc);
    runtimeProc = null;
  });

  pass('Clean runtime shutdown & ephemeral PG16 database dropped');
  console.log(`\nALL HARDENED RUNNABLE PG16 + ASK AI E2E CHECKS PASSED (${passedChecks}/${passedChecks})!`);
} catch (err) {
  console.error('\nRUNNABLE PG16 + ASK AI E2E VERIFICATION FAILED:', err);
  if (runtimeStderr) console.error('\n--- Standalone runtime-server.mjs stderr ---\n', runtimeStderr);
  process.exitCode = 1;
} finally {
  await stopChildProcess(runtimeProc);
  if (modbus?.server) {
    try { modbus.server.close(); } catch {}
  }
  if (dotEnvTmpDir && existsSync(dotEnvTmpDir)) {
    try { rmSync(dotEnvTmpDir, { recursive: true, force: true }); } catch {}
  }
  if (extractDirA && existsSync(extractDirA)) {
    const nmLink = path.join(extractDirA, 'node_modules');
    if (existsSync(nmLink)) {
      try {
        if (process.platform === 'win32') rmdirSync(nmLink);
        else unlinkSync(nmLink);
      } catch {
        try { unlinkSync(nmLink); } catch {}
      }
    }
    try { rmSync(extractDirA, { recursive: true, force: true }); } catch {}
  }
}
