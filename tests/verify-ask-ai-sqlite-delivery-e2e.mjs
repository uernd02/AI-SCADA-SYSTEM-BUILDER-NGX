// Comprehensive End-to-End Verification Suite:
// Ask AI Local SQLite Default Delivery (No Admin PIN) across:
//   1. Feature Builder Contract & Persistence (`sqlite` default, switching, partial-save, presets, PG module mapping)
//   2. Dedicated `data/ask-ai.sqlite` Adapter & No-PIN Auth (WAL, 4 tables, 3 indexes, zero token file, direct save,
//      live+historian latest fallback, rollup summary, conversations/messages, clean, strict PG/SQLite isolation, mod_auth RBAC)
//   3. Live Runnable ZIP Export E2E (zero .env, zero PostgreSQL, real `server/runtime-server.mjs`, live bootstrap,
//      direct settings save with NO PIN, auto-created `data/ask-ai.sqlite`, real `clean-runtime-data.mjs --telemetry --confirm`)
//   4. Live Go/Run (Standalone Runner) E2E (`createStandaloneRunnerModule`, `saveAndRun`, `resetRuntimeDb: false` persistence,
//      `resetRuntimeDb: true` clean reset)
//   5. Hardened `.exe` Installer Packaging Pipeline E2E (`bundlePolicy`, `hardenedInstallerAdapter` secret scrubbing,
//      and real `buildHardenedWindowsInstaller` `.ngxbundle` + `.exe` + `.wxs` + NGXINST2/SHA3-256 + `/VERIFY`).

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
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
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

import { buildRunnableProjectZip } from '../modules/_core/exportRuntimeZip.mjs';
import { createFeatureProjectStore } from '../modules/_core/featureProjectStore.mjs';
import { normalizeFeatureConfig } from '../modules/_core/moduleContracts.mjs';
import { mapMergeModulesToPgModules } from '../modules/_core/pgRuntimeBridge.mjs';
import { createRuntimeDb } from '../modules/_core/runtimeDb.mjs';
import { createZipBuffer, extractZipBuffer, listZipEntries } from '../modules/_core/zipBuilder.mjs';
import { createModule as createAskAiModule } from '../modules/ask-ai/service.mjs';
import { applyPresetToConfig } from '../modules/feature-builder/domain.mjs';
import { createFeatureBuilderService } from '../modules/feature-builder/service.mjs';
import { createHardenedInstallerAdapter } from '../modules/license-manager/adapters/hardenedInstallerAdapter.mjs';
import { createStandaloneRunnerModule } from '../modules/standalone-runner/index.mjs';
import {
  buildHardenedWindowsInstaller,
  INSTALLER_TRAILER_BYTES,
  INSTALLER_TRAILER_MAGIC,
  loadNativeLicenseEnforcer,
  resolveNativeBinaries,
  validateBundleRelativePath,
} from '../packaging/hardened-installer/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const DEFAULT_ADMIN_USER = 'admin';
const DEFAULT_ADMIN_PASS = 'NGXAdmin@123';

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
  });
}

async function waitForHealth(baseUrl, timeoutMs = 25000, getLogs = () => '') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`, { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        if (data?.ok && data?.status !== 'initializing') return data;
      }
    } catch {
      // Server still booting
    }
    await sleep(200);
  }
  throw new Error(`Runtime at ${baseUrl} did not become healthy within ${timeoutMs}ms.\n${getLogs()}`);
}

async function loginStandaloneAdmin(baseUrl, projectId) {
  const res = await fetch(`${baseUrl}/api/modules/rbac-admin/auth/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: baseUrl,
      'Sec-Fetch-Site': 'same-origin',
    },
    body: JSON.stringify({
      projectId,
      username: DEFAULT_ADMIN_USER,
      password: DEFAULT_ADMIN_PASS,
    }),
  });
  const data = await res.json();
  assert.equal(res.status, 200, `Standalone rbac-admin login failed: ${JSON.stringify(data)}`);
  const cookie = String(res.headers.get('set-cookie') || '').split(';')[0];
  assert.ok(cookie && cookie.includes('='), 'Expected session cookie from standalone login');
  return cookie;
}

async function apiJson(baseUrl, method, route, body, headers = {}) {
  const reqHeaders = {
    Origin: baseUrl,
    'Sec-Fetch-Site': 'same-origin',
    ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...headers,
  };
  const res = await fetch(`${baseUrl}${route}`, {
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
    try { child.kill('SIGTERM'); } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

async function invokeAskAiHttp(
  mod,
  {
    method = 'GET',
    route = '/status',
    headers = {},
    body = undefined,
    authUser = undefined,
    remoteAddress = '127.0.0.1',
    ctx = {},
  } = {},
) {
  const fullPath = `/api/modules/ask-ai${route.startsWith('/') ? route : `/${route}`}`;
  const url = new URL(fullPath, 'http://localhost:3000');
  const rawBody = body === undefined ? null : JSON.stringify(body);
  const normHeaders = {
    host: 'localhost:3000',
    ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])),
  };
  if (method === 'POST' && normHeaders['content-type'] === undefined) {
    normHeaders['content-type'] = 'application/json';
  }
  if (rawBody !== null && normHeaders['content-length'] === undefined) {
    normHeaders['content-length'] = String(Buffer.byteLength(rawBody, 'utf8'));
  }
  const req = Readable.from(rawBody !== null ? [Buffer.from(rawBody, 'utf8')] : []);
  req.method = method;
  req.url = fullPath;
  req.headers = normHeaders;
  req.socket = { remoteAddress };
  if (authUser !== undefined) req.authUser = authUser;

  const resEmitter = new EventEmitter();
  const resHeaders = {};
  const chunks = [];
  const res = Object.assign(resEmitter, {
    statusCode: 200,
    writableEnded: false,
    destroyed: false,
    setHeader(k, v) { resHeaders[String(k).toLowerCase()] = v; },
    getHeader(k) { return resHeaders[String(k).toLowerCase()]; },
    end(chunk) {
      if (chunk !== undefined && chunk !== null) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'));
      }
      res.writableEnded = true;
      res.emit('finish');
    },
  });
  await mod.handleHttp(req, res, url.pathname.slice('/api/modules/ask-ai'.length) || '/', url, ctx);
  const text = Buffer.concat(chunks).toString('utf8');
  return { status: res.statusCode, headers: resHeaders, text, json: text ? JSON.parse(text) : null };
}

function removeNodeModulesLinkIfPresent(dir) {
  const nmLink = path.join(dir, 'node_modules');
  if (existsSync(nmLink)) {
    try {
      if (process.platform === 'win32') rmdirSync(nmLink);
      else unlinkSync(nmLink);
    } catch {
      try { unlinkSync(nmLink); } catch {}
    }
  }
}

let passed = 0;
let failed = 0;
const failures = [];

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed += 1;
    failures.push({ name, error: err });
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err?.message || err}`);
  }
}

const SAMPLE_COMM = {
  version: 1,
  devices: [
    { id: 'dev-plc-01', name: 'Boiler PLC 01', protocol: 'modbus-tcp', host: '127.0.0.1', port: 5020, enabled: false },
  ],
  mappings: [
    { id: 'm1', deviceId: 'dev-plc-01', tag: 'EM01_KW_TOTAL', displayName: 'Incomer Power', type: 'float32', unit: 'kW', access: 'read', enabled: true },
    { id: 'm2', deviceId: 'dev-plc-01', tag: 'BOILER_TEMP', displayName: 'Boiler Outlet Temp', type: 'float32', unit: '°C', access: 'read', enabled: true },
  ],
};

// =============================================================================
// SECTION 1: Feature Builder Contract & Persistence
// =============================================================================
const keepAliveTimer = setInterval(() => {}, 60_000);
try {
console.log('\n=== 1. Feature Builder Contract & Persistence ===');

await test('Default askAi.dbEngine is sqlite; switching sqlite <-> postgres, partial-save, presets & PG module mapping work', async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'ngx-askai-fb-'));
  const runtimeDb = createRuntimeDb({ dataDir: tmpDir });
  try {
    const projectId = 'proj-fb-askai-01';
    const featureProjectStore = createFeatureProjectStore({ runtimeDb });
    const fbService = createFeatureBuilderService({
      runtimeDb,
      featureProjectStore,
      getProjectMeta: (pid) => ({ id: pid, name: 'Feature Builder Ask AI Plant', type: 'industrial' }),
      getProjectComm: () => SAMPLE_COMM,
    });

    // Default contract
    const defNorm = normalizeFeatureConfig({ modules: { 'ask-ai': true } });
    assert.equal(defNorm.askAi.enabled, true);
    assert.equal(defNorm.askAi.dbEngine, 'sqlite', 'Default askAi.dbEngine MUST be sqlite');

    // Save initial SQLite config
    const save1 = await fbService.buildAndSaveFeatures({
      projectId,
      config: {
        preset: 'custom',
        modules: { 'real-time-overview': true, historian: true, alarms: true, 'ask-ai': true },
      },
      note: 'Enable Ask AI default SQLite',
    });
    assert.equal(save1.ok, true);
    assert.deepEqual(save1.featureState.config.askAi, { enabled: true, dbEngine: 'sqlite' });

    // Switch sqlite -> postgres
    const save2 = await fbService.buildAndSaveFeatures({
      projectId,
      config: {
        preset: 'custom',
        modules: { 'real-time-overview': true, historian: true, alarms: true, 'ask-ai': true },
        askAi: { enabled: true, dbEngine: 'postgres' },
      },
      note: 'Switch to PostgreSQL',
    });
    assert.equal(save2.ok, true);
    assert.deepEqual(save2.featureState.config.askAi, { enabled: true, dbEngine: 'postgres' });

    // Partial-save preservation: omitting askAi.dbEngine preserves previously saved 'postgres'
    const save3 = await fbService.buildAndSaveFeatures({
      projectId,
      config: {
        preset: 'custom',
        modules: { 'real-time-overview': true, historian: true, alarms: true, trends: true, 'ask-ai': true },
      },
      note: 'Partial update adding trends without askAi.dbEngine',
    });
    assert.equal(save3.ok, true);
    assert.equal(save3.featureState.config.askAi.dbEngine, 'postgres', 'Partial save MUST preserve existing askAi.dbEngine');

    // Preset preservation: applyPresetToConfig preserves askAi.dbEngine
    const afterPreset = applyPresetToConfig(save3.featureState.config, 'full-scada');
    assert.equal(afterPreset.askAi.dbEngine, 'postgres', 'Preset switch MUST preserve askAi.dbEngine');

    // Switch back postgres -> sqlite
    const save4 = await fbService.buildAndSaveFeatures({
      projectId,
      config: {
        preset: 'custom',
        modules: { 'real-time-overview': true, historian: true, alarms: true, 'ask-ai': true },
        askAi: { enabled: true, dbEngine: 'sqlite' },
      },
      note: 'Switch back to SQLite',
    });
    assert.equal(save4.ok, true);
    assert.deepEqual(save4.featureState.config.askAi, { enabled: true, dbEngine: 'sqlite' });

    // mapMergeModulesToPgModules strict engine isolation
    const pgModsForSqlite = mapMergeModulesToPgModules({
      modules: { 'real-time-overview': true, historian: true, 'ask-ai': true },
      askAi: { enabled: true, dbEngine: 'sqlite' },
    });
    assert.equal(pgModsForSqlite.includes('mod_ngx_ai'), false, 'mapMergeModulesToPgModules MUST exclude mod_ngx_ai for sqlite');

    const pgModsForPg = mapMergeModulesToPgModules({
      modules: { 'real-time-overview': true, historian: true, 'ask-ai': true },
      askAi: { enabled: true, dbEngine: 'postgres' },
    });
    assert.equal(pgModsForPg.includes('mod_ngx_ai'), true, 'mapMergeModulesToPgModules MUST include mod_ngx_ai for postgres');
  } finally {
    runtimeDb.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

// =============================================================================
// SECTION 2: Dedicated data/ask-ai.sqlite Adapter & No-PIN Auth
// =============================================================================
console.log('\n=== 2. Dedicated data/ask-ai.sqlite Adapter & No-PIN Auth ===');

await test('Auto-creates data/ask-ai.sqlite (WAL, 4 tables, 3 indexes), zero token file, direct save, live+historian+rollup+chat+clean & strict PG isolation', async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'ngx-askai-sqlite-'));
  const runtimeDb = createRuntimeDb({ dataDir: tmpDir });
  const projectId = 'proj-askai-adapter-01';
  const nowMs = Date.now();

  // Seed historian samples + 1m rollup table in runtime.sqlite (separate DB!)
  runtimeDb.db.exec(`
    CREATE TABLE IF NOT EXISTS ngx_mod_historian_samples (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id TEXT NOT NULL,
      tag_name TEXT NOT NULL,
      device_id TEXT,
      ts_ms INTEGER NOT NULL,
      value_num REAL,
      value_text TEXT,
      quality TEXT NOT NULL DEFAULT 'GOOD',
      unit TEXT
    );
    CREATE TABLE IF NOT EXISTS ngx_mod_historian_rollups_1m (
      project_id TEXT NOT NULL,
      tag_id INTEGER NOT NULL,
      tag_name TEXT NOT NULL,
      bucket_ms INTEGER NOT NULL,
      sample_count INTEGER NOT NULL,
      min_val REAL,
      max_val REAL,
      sum_val REAL,
      avg_val REAL,
      last_val REAL,
      bad_count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (project_id, tag_id, bucket_ms)
    );
  `);
  // Seed BOILER_TEMP only in historian (proves historian fallback when not on live bus)
  runtimeDb.db
    .prepare(`INSERT INTO ngx_mod_historian_samples (project_id, tag_name, device_id, ts_ms, value_num, value_text, quality, unit) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(projectId, 'BOILER_TEMP', 'dev-plc-01', nowMs - 10_000, 182.5, '182.5', 'GOOD', '°C');
  runtimeDb.db
    .prepare(`INSERT INTO ngx_mod_historian_samples (project_id, tag_name, device_id, ts_ms, value_num, value_text, quality, unit) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(projectId, 'EM01_KW_TOTAL', 'dev-plc-01', nowMs - 120_000, 110.0, '110.0', 'GOOD', 'kW');
  runtimeDb.db
    .prepare(`INSERT INTO ngx_mod_historian_rollups_1m (project_id, tag_id, tag_name, bucket_ms, sample_count, min_val, max_val, sum_val, avg_val, last_val, bad_count) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(projectId, 1, 'EM01_KW_TOTAL', Math.floor((nowMs - 300_000) / 60_000) * 60_000, 6, 100, 120, 660, 110, 115, 0);

  const mockTagBus = {
    getLiveSnapshot() {
      return {
        devices: [{ id: 'dev-plc-01', name: 'Boiler PLC 01', protocol: 'modbus-tcp', state: 'connected' }],
        tags: [
          { tag: 'EM01_KW_TOTAL', deviceId: 'dev-plc-01', deviceName: 'Boiler PLC 01', value: 125.4, unit: 'kW', quality: 'GOOD', timestampMs: nowMs },
        ],
      };
    },
    emitEvent() {},
  };

  // Poison fake pgRuntime + PG env to prove strict SQLite isolation: dbEngine='sqlite' MUST NEVER touch PG!
  let pgTouched = false;
  const fakePgRuntime = {
    projectId: '00000000-0000-5000-8000-000000000001',
    db: { query() { pgTouched = true; throw new Error('PG MUST NOT BE TOUCHED WHEN dbEngine=sqlite'); } },
    emitAudit() { pgTouched = true; throw new Error('PG AUDIT MUST NOT BE TOUCHED WHEN dbEngine=sqlite'); },
  };
  const prevPgDbEnv = process.env.PGDATABASE;
  process.env.PGDATABASE = 'should_be_ignored_in_sqlite_mode';

  const mockFetcher = async (_url, opts) => {
    const body = JSON.parse(opts.body);
    const payload = JSON.parse(body.messages[1].content);
    const reply = payload.evidence
      ? { answer: `Grounded SQLite answer (${payload.operation}).` }
      : { operation: 'latest', scopeKind: 'project', search: '', groupBy: 'tag' };
    return {
      ok: true,
      status: 200,
      async text() {
        return JSON.stringify({
          model: 'gpt-4o-mini',
          choices: [{ message: { content: JSON.stringify(reply) } }],
          usage: { prompt_tokens: 30, completion_tokens: 15, total_tokens: 45 },
        });
      },
    };
  };

  const mod = createAskAiModule({
    runtimeDb,
    pgRuntime: fakePgRuntime,
    dbEngine: 'sqlite',
    tagBus: mockTagBus,
    getProjectComm: () => SAMPLE_COMM,
    dataDir: tmpDir,
    runtimeProjectId: projectId,
    fetcher: mockFetcher,
  });

  try {
    // 2a. Strict isolation check
    assert.equal(mod.dataMode, 'sqlite', 'dbEngine=sqlite MUST stay on sqlite even when pgRuntime & PGDATABASE env are present');
    assert.equal(mod.configuredDbEngine, 'sqlite');
    assert.equal(pgTouched, false, 'PG runtime MUST NEVER be touched when dbEngine=sqlite');

    // 2b. Verify dedicated ask-ai.sqlite file (separate from runtime.sqlite), WAL mode, 4 tables & 3 indexes
    const askAiDbPath = path.join(tmpDir, 'ask-ai.sqlite');
    assert.equal(existsSync(askAiDbPath), true, 'data/ask-ai.sqlite must be auto-created');
    assert.notEqual(path.resolve(askAiDbPath), path.resolve(runtimeDb.dbPath), 'ask-ai.sqlite must be separate from runtime.sqlite');
    assert.equal(existsSync(path.join(tmpDir, 'ask-ai-admin.token')), false, 'Zero ask-ai-admin.token on disk');
    assert.equal(existsSync(path.join(tmpDir, 'private', 'ask-ai-admin.token')), false, 'Zero private/ask-ai-admin.token on disk');

    const inspectDb = new DatabaseSync(askAiDbPath);
    try {
      const jm = String(inspectDb.prepare('PRAGMA journal_mode').get()?.journal_mode || '').toLowerCase();
      assert.equal(jm, 'wal', `ask-ai.sqlite must be in WAL mode, got ${jm}`);

      const tables = inspectDb
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'ngx_mod_ask_ai_%' ORDER BY name`)
        .all()
        .map((r) => r.name);
      assert.deepEqual(tables, [
        'ngx_mod_ask_ai_conversations',
        'ngx_mod_ask_ai_knowledge',
        'ngx_mod_ask_ai_messages',
        'ngx_mod_ask_ai_settings',
      ]);

      const indexes = inspectDb
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_ngx_mod_ask_ai_%' ORDER BY name`)
        .all()
        .map((r) => r.name);
      assert.deepEqual(indexes, [
        'idx_ngx_mod_ask_ai_conv_proj',
        'idx_ngx_mod_ask_ai_conv_proj_owner',
        'idx_ngx_mod_ask_ai_msg_conv',
      ]);
    } finally {
      inspectDb.close();
    }

    // 2c. No-PIN status & direct API key save (zero X-Ask-AI-Admin-Token)
    const st = await invokeAskAiHttp(mod, { method: 'GET', route: '/status' });
    assert.equal(st.status, 200);
    assert.equal(st.json.storageBackend, 'sqlite');
    assert.equal(st.json.authMode, 'standalone_open');
    assert.equal(st.json.admin, true);
    assert.equal(st.json.pinRequired, false);

    const saved = await invokeAskAiHttp(mod, {
      method: 'POST',
      route: '/settings',
      body: { provider: 'openai', model: 'gpt-4o-mini', apiKey: 'sk-sqlite-direct-save-123456' },
    });
    assert.equal(saved.status, 200, `Direct POST /settings with NO PIN failed: ${saved.text}`);
    assert.equal(saved.json.settings.hasKey, true);

    // 2d. Save tag knowledge directly with NO PIN
    const knSave = await invokeAskAiHttp(mod, {
      method: 'POST',
      route: '/knowledge',
      body: { tagKey: 'BOILER_TEMP', engineeringNotes: 'Primary steam header outlet sensor', operationalContext: 'Normal 160-190 C' },
    });
    assert.equal(knSave.status, 200);

    // 2e. Query live + historian latest fallback & rollup history summary
    const latest = await mod.ports.dataPort.queryLatestValues(projectId, {});
    const liveRec = latest.items.find((r) => r.tagKey === 'EM01_KW_TOTAL');
    const histFallbackRec = latest.items.find((r) => r.tagKey === 'BOILER_TEMP');
    assert.equal(liveRec?.source, 'live_bus');
    assert.equal(liveRec?.valueNum, 125.4);
    assert.equal(histFallbackRec?.source, 'historian_last_stored');
    assert.equal(histFallbackRec?.valueNum, 182.5);

    const histSummary = await mod.ports.dataPort.queryHistorySummary(projectId, {
      fromMs: nowMs - 86_400_000,
      toMs: nowMs,
      groupBy: 'tag',
    });
    assert.ok(Array.isArray(histSummary.items) && histSummary.items.length >= 1, 'queryHistorySummary must return rollup/sample summary items');

    // Query window covered ONLY by ngx_mod_historian_rollups_1m (raw sample is at nowMs - 120s, rollup bucket is at nowMs - 300s)
    const rollupBucketMs = Math.floor((nowMs - 300_000) / 60_000) * 60_000;
    const rollupOnly = await mod.ports.dataPort.queryHistorySummary(projectId, {
      fromMs: rollupBucketMs - 60_000,
      toMs: rollupBucketMs + 30_000,
      groupBy: 'tag',
    });
    assert.equal(rollupOnly.sourceTable, 'ngx_mod_historian_rollups_1m', 'Must fall back to 1m rollups table when no raw samples exist in window');
    assert.ok(rollupOnly.items.length === 1 && rollupOnly.items[0].avgVal === 110, 'Rollup summary avgVal must equal 110');

    // 2f. Conversations & messages via /chat -> /conversations -> /messages
    const chatRes = await invokeAskAiHttp(mod, {
      method: 'POST',
      route: '/chat',
      body: { question: 'Show current readings' },
    });
    assert.equal(chatRes.status, 200);
    const convId = chatRes.json.conversationId;
    assert.ok(convId);

    const convsRes = await invokeAskAiHttp(mod, { method: 'GET', route: '/conversations' });
    assert.equal(convsRes.status, 200);
    assert.ok(convsRes.json.conversations.some((c) => c.id === convId));

    const msgsRes = await invokeAskAiHttp(mod, { method: 'GET', route: `/messages?id=${encodeURIComponent(convId)}` });
    assert.equal(msgsRes.status, 200);
    assert.equal(msgsRes.json.messages.length, 2);

    // 2g. Telemetry clean preserves settings + knowledge, clears conversations/messages
    const telClean = await invokeAskAiHttp(mod, {
      method: 'POST',
      route: '/clean',
      body: { mode: 'telemetry', confirm: true },
    });
    assert.equal(telClean.status, 200);
    assert.equal(telClean.json.cleared.conversations, 1);
    assert.equal(telClean.json.cleared.messages, 2);
    assert.equal(telClean.json.cleared.settings, 0);

    // 2h. Factory clean wipes settings + knowledge + ngx-ai.key
    const facClean = await invokeAskAiHttp(mod, {
      method: 'POST',
      route: '/clean',
      body: { mode: 'factory', confirm: true },
    });
    assert.equal(facClean.status, 200);
    assert.equal(facClean.json.cleared.settings, 1);
    assert.equal(facClean.json.cleared.tagKnowledge, 1);
    assert.equal(facClean.json.cleared.secretKeyRemoved, true);
    assert.equal(pgTouched, false, 'PG runtime MUST still have zero touches after full SQLite lifecycle');
  } finally {
    if (prevPgDbEnv === undefined) delete process.env.PGDATABASE;
    else process.env.PGDATABASE = prevPgDbEnv;
    await mod.stop();
    runtimeDb.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

// =============================================================================
// SECTION 3: Live Runnable ZIP Export E2E (Zero .env, Zero PG, Real Server + CLI)
// =============================================================================
console.log('\n=== 3. Live Runnable ZIP Export E2E ===');

let exportedSqliteZip = null;
const ZIP_PROJECT_ID = 'proj-zip-askai-sqlite-01';

await test('Exports SQLite Ask AI runnable ZIP, boots with ZERO .env / ZERO PG, saves API key with NO PIN, creates ask-ai.sqlite, runs clean-runtime-data CLI', async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'ngx-askai-zip-e2e-'));
  let child = null;
  let stdoutLog = '';
  let stderrLog = '';

  try {
    exportedSqliteZip = await buildRunnableProjectZip({
      projectRoot: ROOT,
      project: { id: ZIP_PROJECT_ID, name: 'SQLite Ask AI Delivery Plant', type: 'industrial' },
      commConfig: SAMPLE_COMM,
      featureConfig: {
        preset: 'custom',
        modules: {
          'real-time-overview': true,
          alarms: true,
          historian: true,
          trends: true,
          'tag-list': true,
          'ask-ai': true,
        },
        askAi: { enabled: true, dbEngine: 'sqlite' },
      },
      exportMode: 'standard',
      includeCatalog: false,
      designScene: false,
    });

    const entries = listZipEntries(exportedSqliteZip.zipBuffer).map((e) => e.name);
    assert.ok(entries.includes('modules/ask-ai/service.mjs'), 'ZIP must bundle modules/ask-ai/service.mjs');
    assert.ok(entries.includes('server/clean-runtime-data.mjs'), 'ZIP must bundle server/clean-runtime-data.mjs');
    assert.ok(!entries.some((n) => n.startsWith('modules/runtime-pg/migrations/mod_ngx_ai/')), 'SQLite Ask AI ZIP must NOT bundle mod_ngx_ai PG migrations');

    extractZipBuffer(exportedSqliteZip.zipBuffer, tmpDir);

    // Inspect generated templates
    const envExample = readFileSync(path.join(tmpDir, '.env.example'), 'utf8');
    assert.equal(/ASK_AI_ADMIN_TOKEN/i.test(envExample), false, '.env.example must have NO ASK_AI_ADMIN_TOKEN');
    assert.ok(/^#\s*PGDATABASE=/m.test(envExample), '.env.example must have PGDATABASE commented out for SQLite Ask AI');
    assert.equal(/^PGDATABASE=/m.test(envExample), false, '.env.example must NOT have uncommented PGDATABASE for SQLite Ask AI');

    const startCmd = readFileSync(path.join(tmpDir, 'START_RUNTIME.cmd'), 'utf8');
    assert.equal(/node_modules\\pg/i.test(startCmd), false, 'START_RUNTIME.cmd must NOT require node_modules\\pg for SQLite Ask AI');
    const startSh = readFileSync(path.join(tmpDir, 'start-runtime.sh'), 'utf8');
    assert.equal(/node_modules\/pg/i.test(startSh), false, 'start-runtime.sh must NOT require node_modules/pg for SQLite Ask AI');

    const projectJson = JSON.parse(readFileSync(path.join(tmpDir, 'project.json'), 'utf8'));
    assert.deepEqual(projectJson.featureConfig.askAi, { enabled: true, dbEngine: 'sqlite' });

    // Confirm ZERO .env file exists
    assert.equal(existsSync(path.join(tmpDir, '.env')), false);

    // Boot real server/runtime-server.mjs with ZERO .env and ZERO PG env vars!
    const port = await getFreePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const cleanEnv = { ...process.env, PORT: String(port), HOST: '127.0.0.1' };
    for (const k of [
      'PGHOST', 'PGPORT', 'PGUSER', 'PGPASSWORD', 'PGDATABASE', 'PGSSLMODE',
      'DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD', 'DB_NAME',
      'RUNTIME_DB_ENGINE', 'RUNTIME_PG_REQUIRED', 'ASK_AI_ADMIN_TOKEN',
    ]) {
      delete cleanEnv[k];
    }

    child = spawn(process.execPath, ['server/runtime-server.mjs'], {
      cwd: tmpDir,
      env: cleanEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    child.stdout.on('data', (d) => { stdoutLog += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderrLog += d.toString('utf8'); });

    await waitForHealth(baseUrl, 25000, () => `STDOUT:\n${stdoutLog}\nSTDERR:\n${stderrLog}`);

    const cookie = await loginStandaloneAdmin(baseUrl, ZIP_PROJECT_ID);

    // Verify GET /api/runtime/bootstrap includes askAi: { enabled: true, dbEngine: 'sqlite' }
    const bootRes = await apiJson(baseUrl, 'GET', '/api/runtime/bootstrap', undefined, { Cookie: cookie });
    assert.equal(bootRes.status, 200, `bootstrap failed: ${bootRes.text}`);
    assert.deepEqual(bootRes.json?.askAi, { enabled: true, dbEngine: 'sqlite' });

    // Verify GET /api/modules/ask-ai/status
    const statusRes = await apiJson(baseUrl, 'GET', '/api/modules/ask-ai/status', undefined, { Cookie: cookie });
    assert.equal(statusRes.status, 200, `ask-ai/status failed: ${statusRes.text}`);
    assert.equal(statusRes.json?.storageBackend, 'sqlite');
    assert.equal(statusRes.json?.admin, true);
    assert.equal(statusRes.json?.pinRequired, false);

    // Save provider API key with NO PIN and NO X-Ask-AI-Admin-Token!
    const saveRes = await apiJson(
      baseUrl,
      'POST',
      '/api/modules/ask-ai/settings',
      { provider: 'openai', model: 'gpt-4o-mini', apiKey: 'sk-zip-e2e-secret-987654321' },
      { Cookie: cookie },
    );
    assert.equal(saveRes.status, 200, `POST /ask-ai/settings failed: ${saveRes.text}`);
    assert.equal(saveRes.json?.settings?.hasKey, true);

    // Confirm data/ask-ai.sqlite was auto-created on disk and zero ask-ai-admin.token exists
    assert.equal(existsSync(path.join(tmpDir, 'data', 'ask-ai.sqlite')), true, 'data/ask-ai.sqlite must be auto-created on disk');
    assert.equal(existsSync(path.join(tmpDir, 'data', 'ask-ai-admin.token')), false, 'Zero ask-ai-admin.token on disk');
    assert.equal(existsSync(path.join(tmpDir, 'data', 'private', 'ask-ai-admin.token')), false, 'Zero data/private/ask-ai-admin.token on disk');

    // Execute real `node server/clean-runtime-data.mjs --telemetry --confirm` against live runtime server with NO PIN!
    let cliOut = '';
    try {
      cliOut = execFileSync(
        process.execPath,
        ['server/clean-runtime-data.mjs', '--telemetry', '--confirm', `--url=${baseUrl}`],
        { cwd: tmpDir, env: cleanEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
      );
    } catch (cliErr) {
      throw new Error(
        `Real CLI "node server/clean-runtime-data.mjs --telemetry --confirm --url=${baseUrl}" failed with exit code ${cliErr?.status}:\nSTDOUT: ${cliErr?.stdout || ''}\nSTDERR: ${cliErr?.stderr || ''}`,
      );
    }
    assert.ok(cliOut.includes('[OK] Ask AI telemetry cleanup completed'), `Unexpected CLI output: ${cliOut}`);
  } finally {
    await stopChildProcess(child);
    removeNodeModulesLinkIfPresent(tmpDir);
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

// =============================================================================
// SECTION 4: Live Go/Run (Standalone Runner) E2E
// =============================================================================
console.log('\n=== 4. Live Go/Run (Standalone Runner) E2E ===');

await test('Standalone Runner saveAndRun boots Ask AI SQLite with NO PIN, persists data/ask-ai.sqlite on resetRuntimeDb:false, and resets cleanly on resetRuntimeDb:true', async () => {
  const runnerDataDir = mkdtempSync(path.join(os.tmpdir(), 'ngx-askai-runner-'));
  const projectId = 'proj-runner-askai-01';
  const runnerPort = await getFreePort();
  const builderPort = await getFreePort();

  const runnerMod = createStandaloneRunnerModule({
    dataDir: runnerDataDir,
    rootDir: ROOT,
    builderPort,
    getProjectMeta: (pid) => (pid === projectId ? { id: projectId, name: 'Runner Ask AI SQLite Plant' } : null),
    exportRunnableZip: async () =>
      buildRunnableProjectZip({
        projectRoot: ROOT,
        project: { id: projectId, name: 'Runner Ask AI SQLite Plant', type: 'industrial' },
        commConfig: SAMPLE_COMM,
        featureConfig: {
          preset: 'custom',
          modules: { 'real-time-overview': true, historian: true, alarms: true, 'ask-ai': true },
          askAi: { enabled: true, dbEngine: 'sqlite' },
        },
        exportMode: 'standard',
        includeCatalog: false,
        designScene: false,
      }),
  });

  try {
    // 4a. First launch (resetRuntimeDb: true)
    const run1 = await runnerMod.service.saveAndRun({
      projectId,
      env: { PORT: String(runnerPort), HOST: '127.0.0.1', RUNTIME_DB_ENGINE: 'sqlite' },
      resetRuntimeDb: true,
      actor: 'qa-admin',
    });
    assert.equal(run1.ok, true);
    const baseUrl = `http://127.0.0.1:${runnerPort}`;
    const cookie1 = await loginStandaloneAdmin(baseUrl, projectId);

    const st1 = await apiJson(baseUrl, 'GET', '/api/modules/ask-ai/status', undefined, { Cookie: cookie1 });
    assert.equal(st1.status, 200);
    assert.equal(st1.json?.storageBackend, 'sqlite');
    assert.equal(st1.json?.admin, true);
    assert.equal(st1.json?.pinRequired, false);

    // Save provider settings + knowledge with NO PIN
    const saveSet1 = await apiJson(
      baseUrl,
      'POST',
      '/api/modules/ask-ai/settings',
      { provider: 'openai', model: 'gpt-4o-mini', apiKey: 'sk-runner-persist-secret-123456' },
      { Cookie: cookie1 },
    );
    assert.equal(saveSet1.status, 200, `Runner POST /settings failed: ${saveSet1.text}`);

    const saveKn1 = await apiJson(
      baseUrl,
      'POST',
      '/api/modules/ask-ai/knowledge',
      { tagKey: 'EM01_KW_TOTAL', engineeringNotes: 'Main feeder active power meter', operationalContext: 'Rated 250 kW' },
      { Cookie: cookie1 },
    );
    assert.equal(saveKn1.status, 200, `Runner POST /knowledge failed: ${saveKn1.text}`);

    // Confirm data/ask-ai.sqlite exists inside staging dir
    const stageRunsRoot = path.join(runnerDataDir, 'standalone-runs');
    const stageEntry = readdirSync(stageRunsRoot).find((d) => d.startsWith(projectId));
    assert.ok(stageEntry, `Expected staging dir starting with ${projectId} in ${stageRunsRoot}`);
    const stageDbPath = path.join(stageRunsRoot, stageEntry, 'data', 'ask-ai.sqlite');
    assert.equal(existsSync(stageDbPath), true, `Expected ${stageDbPath} to exist in runner staging dir`);

    // 4b. Stop & relaunch with resetRuntimeDb: false -> settings & knowledge MUST PERSIST!
    await runnerMod.service.stop({ actor: 'qa-admin' });
    const run2 = await runnerMod.service.saveAndRun({
      projectId,
      resetRuntimeDb: false,
      actor: 'qa-admin',
    });
    assert.equal(run2.ok, true);
    const cookie2 = await loginStandaloneAdmin(baseUrl, projectId);

    const st2 = await apiJson(baseUrl, 'GET', '/api/modules/ask-ai/status', undefined, { Cookie: cookie2 });
    assert.equal(st2.status, 200);
    assert.equal(st2.json?.settings?.provider, 'openai', 'Settings provider MUST persist across resetRuntimeDb: false');
    assert.equal(st2.json?.settings?.model, 'gpt-4o-mini', 'Settings model MUST persist across resetRuntimeDb: false');
    assert.equal(st2.json?.settings?.hasKey, true, 'Encrypted API key MUST persist across resetRuntimeDb: false');

    const kn2 = await apiJson(baseUrl, 'GET', '/api/modules/ask-ai/knowledge?search=EM01_KW_TOTAL', undefined, { Cookie: cookie2 });
    assert.equal(kn2.status, 200);
    const persistedTag = (kn2.json?.items || []).find((t) => t.tagKey === 'EM01_KW_TOTAL');
    assert.equal(persistedTag?.engineeringNotes, 'Main feeder active power meter', 'Tag knowledge MUST persist across resetRuntimeDb: false');

    // 4c. Relaunch with resetRuntimeDb: true -> ask-ai.sqlite MUST reset cleanly!
    const run3 = await runnerMod.service.saveAndRun({
      projectId,
      resetRuntimeDb: true,
      actor: 'qa-admin',
    });
    assert.equal(run3.ok, true);
    const cookie3 = await loginStandaloneAdmin(baseUrl, projectId);

    const st3 = await apiJson(baseUrl, 'GET', '/api/modules/ask-ai/status', undefined, { Cookie: cookie3 });
    assert.equal(st3.status, 200);
    assert.equal(st3.json?.settings, null, 'Settings MUST be wiped cleanly on resetRuntimeDb: true');

    const kn3 = await apiJson(baseUrl, 'GET', '/api/modules/ask-ai/knowledge?search=EM01_KW_TOTAL', undefined, { Cookie: cookie3 });
    assert.equal(kn3.status, 200);
    const resetTag = (kn3.json?.items || []).find((t) => t.tagKey === 'EM01_KW_TOTAL');
    assert.equal(resetTag?.engineeringNotes || '', '', 'Tag knowledge MUST be wiped cleanly on resetRuntimeDb: true');

    await runnerMod.service.stop({ actor: 'qa-admin' });
  } finally {
    await runnerMod.close();
    const nmLink = path.join(runnerDataDir, 'standalone-runs', 'node_modules');
    if (existsSync(nmLink)) {
      try {
        if (process.platform === 'win32') rmdirSync(nmLink);
        else unlinkSync(nmLink);
      } catch {
        try { unlinkSync(nmLink); } catch {}
      }
    }
    rmSync(runnerDataDir, { recursive: true, force: true });
  }
});

// =============================================================================
// SECTION 5: Hardened .exe Installer Packaging Pipeline E2E
// =============================================================================
console.log('\n=== 5. Hardened .exe Installer Packaging Pipeline E2E ===');

await test('bundlePolicy rejects ask-ai.sqlite*, hardenedInstallerAdapter scrubs stray ask-ai.sqlite* keeping project.json, and buildHardenedWindowsInstaller produces verified .ngxbundle + .exe + .wxs', async () => {
  // 5a. bundlePolicy.validateBundleRelativePath rejects ask-ai.sqlite, -wal, -shm
  for (const forbidden of [
    'data/ask-ai.sqlite',
    'data/ask-ai.sqlite-wal',
    'data/ask-ai.sqlite-shm',
    'ask-ai.sqlite',
  ]) {
    assert.throws(
      () => validateBundleRelativePath(forbidden),
      /Security policy violation/i,
      `bundlePolicy MUST reject "${forbidden}"`,
    );
  }
  assert.equal(validateBundleRelativePath('project.json'), 'project.json');

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'ngx-askai-hardened-'));
  try {
    const binaries = resolveNativeBinaries();
    const hasNativeStub = Boolean(binaries.installerStubPath && existsSync(binaries.installerStubPath));
    const hasNativeAddon = Boolean(binaries.addonPath && existsSync(binaries.addonPath));

    if (!hasNativeStub || !hasNativeAddon) {
      console.log('         [INFO] Native stub or Rust addon not present on host; skipping binary .exe build verification.');
      return;
    }

    const enforcer = loadNativeLicenseEnforcer();
    const rustKeys = enforcer.generateHybridKeyBundle('ngx_key_askai_e2e_v2');

    // 5b. Test hardenedInstallerAdapter.buildHardenedInstallerFromZip (stripForbiddenSecretsFromDir)
    // Inject stray ask-ai.sqlite* files into a ZIP alongside real project.json (askAi.dbEngine: 'sqlite')!
    const projectJsonPayload = JSON.stringify({
      schema: 'merge-scada-runtime.v1',
      project: { id: 'prj_askai_hardened', name: 'Hardened Ask AI Plant' },
      featureConfig: normalizeFeatureConfig({
        modules: { 'real-time-overview': true, 'ask-ai': true },
        askAi: { enabled: true, dbEngine: 'sqlite' },
      }),
    }, null, 2);

    const dirtyZipBuf = createZipBuffer([
      { name: 'project.json', data: projectJsonPayload },
      { name: 'package.json', data: JSON.stringify({ name: 'hardened-askai', version: '1.0.0', type: 'module' }) },
      { name: 'server/runtime-server.mjs', data: 'export const OK = true;\n' },
      { name: 'data/ask-ai.sqlite', data: Buffer.from('SQLite format 3\0stray') },
      { name: 'data/ask-ai.sqlite-wal', data: Buffer.from('wal-stray') },
      { name: 'data/ask-ai.sqlite-shm', data: Buffer.from('shm-stray') },
    ]);

    const adapterDataDir = path.join(tmpDir, 'adapter-data');
    const adapter = createHardenedInstallerAdapter({ dataDir: adapterDataDir });
    let capturedManifestFiles = [];

    const remoteRes = await adapter.buildHardenedInstallerFromZip({
      projectId: 'prj_askai_hardened',
      projectName: 'Hardened Ask AI Plant',
      version: '1.2.3',
      publisher: 'MERGE QA',
      includeNativeEnforcer: true,
      zipBuffer: dirtyZipBuf,
      runtimePolicy: { projectId: 'prj_askai_hardened', vendorPublicKey: rustKeys.publicBundle },
      signManifestRemote: async (unsignedPayload) => {
        capturedManifestFiles = unsignedPayload.files.map((f) => f.path);
        const payloadWithKeyId = { ...unsignedPayload, signingKeyId: rustKeys.publicBundle.keyId };
        const signatures = enforcer.signHybridPayload('NGX-SCADA-BUNDLE-V2\0', payloadWithKeyId, rustKeys.privateBundle);
        return {
          signedManifest: { payload: payloadWithKeyId, signatures },
          vendorPublicKey: rustKeys.publicBundle,
        };
      },
    });
    assert.equal(remoteRes.ok, true);
    assert.ok(capturedManifestFiles.includes('project.json'), 'project.json MUST be preserved after secret stripping');
    assert.equal(
      capturedManifestFiles.some((p) => p.toLowerCase().includes('ask-ai.sqlite')),
      false,
      'stripForbiddenSecretsFromDir MUST strip all stray ask-ai.sqlite* files before bundling',
    );

    // 5c. Full buildHardenedWindowsInstaller with Ask AI SQLite project files + trailer/SHA3-256 + Setup.exe /VERIFY
    const outDir = path.join(tmpDir, 'direct-installer-out');
    const buildRes = buildHardenedWindowsInstaller({
      projectId: 'prj_askai_sqlite_exe',
      projectName: 'SQLite Ask AI Setup',
      version: '1.0.0',
      publisher: 'MERGE AI SCADA',
      outputDir: outDir,
      files: {
        'project.json': projectJsonPayload,
        'package.json': JSON.stringify({ name: 'sqlite-askai-runtime', version: '1.0.0', type: 'module' }),
        'server/runtime-server.mjs': 'export const ASK_AI_SQLITE = true;\n',
        '.env.example': '# Ask AI local SQLite WAL\nRUNTIME_ENCRYPTION_MASTER_KEY=\n',
      },
      vendorPrivateKey: rustKeys.privateBundle,
      vendorPublicKey: rustKeys.publicBundle,
      includeNativeEnforcer: true,
    });

    assert.equal(buildRes.ok, true);
    assert.equal(existsSync(buildRes.bundlePath), true, '.ngxbundle must be produced');
    assert.equal(existsSync(buildRes.installerExePath), true, '.exe installer must be produced');
    assert.equal(existsSync(buildRes.wxsPath), true, '.wxs WiX v4 recipe must be produced');

    // Verify 72-byte NGXINST2 trailer and SHA3-256 digest directly on produced .exe bytes
    const exeBytes = readFileSync(buildRes.installerExePath);
    assert.ok(exeBytes.length > INSTALLER_TRAILER_BYTES);
    const trailer = exeBytes.subarray(exeBytes.length - INSTALLER_TRAILER_BYTES);
    const magic = trailer.subarray(64, 72).toString('ascii');
    assert.equal(magic, INSTALLER_TRAILER_MAGIC, 'Installer trailer magic must be NGXINST2');

    const bundleOffset = Number(trailer.readBigUInt64LE(0));
    const bundleLen = Number(trailer.readBigUInt64LE(8));
    const metaOffset = Number(trailer.readBigUInt64LE(16));
    const metaLen = Number(trailer.readBigUInt64LE(24));
    const expectedSha3 = trailer.subarray(32, 64).toString('hex');

    const bundleSlice = exeBytes.subarray(bundleOffset, bundleOffset + bundleLen);
    const metaSlice = exeBytes.subarray(metaOffset, metaOffset + metaLen);
    const computedSha3 = crypto.createHash('sha3-256').update(bundleSlice).update(metaSlice).digest('hex');
    assert.equal(computedSha3, expectedSha3, 'Installer trailer SHA3-256 MUST match bundle + metadata bytes');

    // Verify authentic native Setup.exe /VERIFY
    const verifyOut = JSON.parse(
      execFileSync(buildRes.installerExePath, ['/VERIFY'], { encoding: 'utf8' }),
    );
    assert.equal(verifyOut.ok, true);
    assert.equal(verifyOut.action, 'verified');
    assert.equal(verifyOut.projectId, 'prj_askai_sqlite_exe');
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

// =============================================================================
// SUMMARY
// =============================================================================
} finally {
  clearInterval(keepAliveTimer);
}
console.log(`\nSummary: ${passed} passed, ${failed} failed (total ${passed + failed}).`);
if (failed > 0) {
  for (const f of failures) {
    console.error(`\n--- FAILURE: ${f.name} ---\n`, f.error);
  }
  process.exit(1);
}
