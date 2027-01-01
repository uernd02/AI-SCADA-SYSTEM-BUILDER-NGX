// End-to-End Verification Suite for MERGE AI SCADA SYSTEM BUILDER Modular Features & Standalone ZIP Runtime
// Verifies:
//   1. Zero cross-module imports across all 8 independent feature modules (and feature-builder)
//   2. Boot real server.mjs on ephemeral port -> /health 200 OK
//   3. Process 1 & Process 2 E2E over real HTTP (project creation, Modbus TCP device + 3 exact tags, zero dummy data, plan, propose-diff anti-hallucination, build rev 1, summary)
//   4. Live Modbus TCP device telemetry -> untouched CommunicationManager -> TagBus -> all 8 modules
//   5. Zero history data loss across Config Revision 2
//   6. Runnable ZIP export, ngx_builder_builds archive + download, extractZipBuffer, standalone runtime-server.mjs boot + on-site device editing + persistence
//   7. Clean shutdown and DB/filesystem cleanup

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
} from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { extractZipBuffer } from '../modules/_core/zipBuilder.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const BUILDER_PORT = 4795;
const BUILDER_BASE = `http://127.0.0.1:${BUILDER_PORT}`;

const RUNTIME_PORT = 4895;
const RUNTIME_BASE = `http://127.0.0.1:${RUNTIME_PORT}`;

const FEATURE_MODULE_IDS = [
  'real-time-overview',
  'alarms',
  'historian',
  'trends',
  'reports',
  'event-log',
  'tag-list',
  'scheduler',
];

const LEGACY_DUMMY_PATTERNS = ['TX-01', 'MTR-01', 'CHL-01'];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForHealth(url, timeoutMs = 30000, getErrLog = () => '') {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {
      // Server still starting
    }
    await sleep(200);
  }
  const extra = getErrLog();
  throw new Error(`Server at ${url} did not become healthy within ${timeoutMs}ms.${extra ? `\nStderr:\n${extra}` : ''}`);
}

const COOKIE_JAR = new Map();

function captureCookieForBase(base, headers) {
  const list = typeof headers.getSetCookie === 'function'
    ? headers.getSetCookie()
    : [headers.get('set-cookie')].filter(Boolean);
  for (const raw of list) {
    const pair = String(raw || '').split(';')[0].trim();
    if (pair && pair.includes('=')) {
      COOKIE_JAR.set(base, pair);
    }
  }
}

async function apiJson(base, method, route, body) {
  const headers = body !== undefined ? { 'Content-Type': 'application/json' } : {};
  const cookie = COOKIE_JAR.get(base);
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(`${base}${route}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  captureCookieForBase(base, res.headers);
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, ok: res.ok, headers: res.headers, json, text };
}

async function apiBuffer(base, method, route, body) {
  const headers = body !== undefined ? { 'Content-Type': 'application/json' } : {};
  const cookie = COOKIE_JAR.get(base);
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(`${base}${route}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  captureCookieForBase(base, res.headers);
  const ab = await res.arrayBuffer();
  return {
    status: res.status,
    ok: res.ok,
    headers: res.headers,
    buffer: Buffer.from(ab),
  };
}

/**
 * Minimal real Modbus TCP slave answering:
 *  - FC01 Read Coils (coil 0 -> Fan_Run = true)
 *  - FC03 Read Holding Registers (reg 0 -> Supply_Temp = 28, reg 1 -> Rm_Setpt = 22)
 *  - FC06 Write Single Register (updates register and echoes 12-byte request per Modbus TCP spec)
 */
function startLocalModbusTcpResponder() {
  const registers = new Uint16Array(64);
  registers[0] = 28; // AHU_01.Supply_Temp = 28 °C
  registers[1] = 22; // AHU_01.Rm_Setpt = 22 °C

  const coils = new Uint8Array(64);
  coils[0] = 1; // AHU_01.Fan_Run = true

  const writeEvents = [];

  const server = net.createServer((socket) => {
    socket.on('data', (chunk) => {
      // Handle single or concatenated Modbus TCP ADUs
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
          // FC01 Read Coils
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
              resp[9 + Math.floor(i / 8)] |= (1 << (i % 8));
            }
          }
          socket.write(resp);
        } else if (fc === 3 && frameLen >= 12) {
          // FC03 Read Holding Registers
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
          // FC06 Write Single Register
          const addr = chunk.readUInt16BE(offset + 8);
          const val = chunk.readUInt16BE(offset + 10);
          registers[addr] = val;
          writeEvents.push({ fc: 6, addr, val, tsMs: Date.now() });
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
        writeEvents,
      });
    });
  });
}

function assertZeroCrossModuleImports() {
  const allScanDirs = [...FEATURE_MODULE_IDS, 'feature-builder'];
  const importRegex = /(?:^|\s)(?:import\s+(?:[\s\S]*?\s+from\s+)?|export\s+[\s\S]*?\s+from\s+|import\s*\()\s*['"]([^'"]+)['"]/gm;
  const violations = [];
  let scannedFiles = 0;

  for (const modId of allScanDirs) {
    const modDir = path.join(ROOT, 'modules', modId);
    assert.ok(existsSync(modDir), `Expected module directory to exist: ${modDir}`);
    const files = readdirSync(modDir).filter((f) => f.endsWith('.mjs'));
    for (const file of files) {
      scannedFiles += 1;
      const fullPath = path.join(modDir, file);
      const source = readFileSync(fullPath, 'utf8');
      let match;
      importRegex.lastIndex = 0;
      while ((match = importRegex.exec(source)) !== null) {
        const spec = match[1];
        for (const otherId of FEATURE_MODULE_IDS) {
          if (otherId === modId) continue;
          const pattern = new RegExp(`(^|[/\\\\])${otherId}([/\\\\]|$)`);
          if (pattern.test(spec)) {
            violations.push(`${modId}/${file} imports "${spec}" (cross-module reference to "${otherId}")`);
          }
        }
      }
    }
  }

  assert.equal(
    violations.length,
    0,
    `Cross-module import isolation violated:\n${violations.join('\n')}`
  );
  return scannedFiles;
}

function assertZeroLegacyDummyTags(snapshot, contextLabel) {
  const deviceText = JSON.stringify(snapshot.devices || []);
  const tagText = JSON.stringify(snapshot.tags || []);
  for (const dummy of LEGACY_DUMMY_PATTERNS) {
    assert.ok(!deviceText.includes(dummy), `[${contextLabel}] Found legacy dummy device token "${dummy}"`);
    assert.ok(!tagText.includes(dummy), `[${contextLabel}] Found legacy dummy tag token "${dummy}"`);
  }
}

async function stopChildProcess(child) {
  if (!child || child.exitCode !== null || child.killed) return;
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      resolve();
    }, 4000);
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

let builderProc = null;
let runtimeProc = null;
let modbus = null;
let createdProjectId = null;
let commSessionId = null;
let extractDir = null;
let builderStderr = '';
let runtimeStderr = '';
let passedChecks = 0;

function pass(label, detail = '') {
  passedChecks += 1;
  console.log(`[PASS #${String(passedChecks).padStart(2, '0')}] ${label}${detail ? ` — ${detail}` : ''}`);
}

try {
  // =========================================================================
  // CHECK 1: Zero cross-module JS imports across all 8 feature modules
  // =========================================================================
  const scannedCount = assertZeroCrossModuleImports();
  pass('Zero cross-module JS imports verified', `${scannedCount} .mjs files scanned across 8 feature modules + feature-builder`);

  // =========================================================================
  // CHECK 2: Boot real server.mjs on ephemeral port 4795
  // =========================================================================
  builderProc = spawn(process.execPath, ['server.mjs'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(BUILDER_PORT) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  builderProc.stderr.on('data', (d) => { builderStderr += d.toString(); });

  await waitForHealth(`${BUILDER_BASE}/health`, 30000, () => builderStderr);
  pass('Real server.mjs booted cleanly', `${BUILDER_BASE}/health -> 200 OK`);

  // Authenticate to Main System Builder (fail-closed RBAC)
  const unauthBuilder = await apiJson(BUILDER_BASE, 'GET', '/api/projects');
  assert.equal(unauthBuilder.status, 401, `Expected 401 unauthenticated /api/projects, got ${unauthBuilder.status}`);
  const builderLogin = await apiJson(BUILDER_BASE, 'POST', '/api/builder-auth/login', {
    username: 'admin',
    password: 'NGXAdmin@123',
  });
  assert.equal(builderLogin.status, 200, `Builder admin login failed: ${builderLogin.text}`);
  pass('Main Builder authenticated as Admin', 'unauthenticated -> 401, login -> 200');

  // =========================================================================
  // CHECK 3: Create AI Project & save real Modbus TCP device + 3 exact tags
  // =========================================================================
  modbus = await startLocalModbusTcpResponder();

  const projRes = await apiJson(BUILDER_BASE, 'POST', '/api/projects', {
    name: 'E2E Modular Plant Test',
    type: 'Industrial',
  });
  assert.equal(projRes.status, 201, `Create project failed: ${projRes.text}`);
  createdProjectId = projRes.json.project.id;
  assert.ok(createdProjectId, 'Expected created project id');
  pass('AI Project created', `id=${createdProjectId}, name="${projRes.json.project.name}"`);

  const commScope = `ai-proj:${createdProjectId}`;
  const commConfigPayload = {
    version: 1,
    devices: [
      {
        id: 'dev_ahu_01',
        name: 'AHU-01',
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
        id: 'map_supply_temp',
        deviceId: 'dev_ahu_01',
        tag: 'AHU_01.Supply_Temp',
        displayName: 'Supply Air Temperature',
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
        id: 'map_rm_setpt',
        deviceId: 'dev_ahu_01',
        tag: 'AHU_01.Rm_Setpt',
        displayName: 'Room Setpoint',
        unit: '°C',
        type: 'uint16',
        area: 'holding',
        address: 1,
        byteOrder: 'ABCD',
        scale: 1,
        offset: 0,
        access: 'read-write',
        writeEnabled: true,
        writeMin: 16,
        writeMax: 30,
        writeFunctionCode: 6,
        enabled: true,
      },
      {
        id: 'map_fan_run',
        deviceId: 'dev_ahu_01',
        tag: 'AHU_01.Fan_Run',
        displayName: 'Supply Fan Run Status',
        type: 'boolean',
        area: 'coil',
        address: 0,
        access: 'read',
        writeEnabled: false,
        enabled: true,
      },
    ],
  };

  const saveCommRes = await apiJson(
    BUILDER_BASE,
    'POST',
    `/api/communication/settings?scope=${encodeURIComponent(commScope)}`,
    { scope: commScope, config: commConfigPayload }
  );
  assert.equal(saveCommRes.status, 200, `Save comm settings failed: ${saveCommRes.text}`);
  assert.equal(saveCommRes.json.config.devices.length, 1);
  assert.equal(saveCommRes.json.config.mappings.length, 3);
  pass('Saved real Modbus TCP device AHU-01 + 3 exact registered tags', `127.0.0.1:${modbus.port}`);

  // =========================================================================
  // CHECK 4: Zero Dummy Data BEFORE connecting
  // =========================================================================
  const preSnapRes = await apiJson(
    BUILDER_BASE,
    'GET',
    `/api/modules/real-time-overview/snapshot?projectId=${encodeURIComponent(createdProjectId)}`
  );
  assert.equal(preSnapRes.status, 200, `Pre-connect snapshot failed: ${preSnapRes.text}`);
  assertZeroLegacyDummyTags(preSnapRes.json, 'pre-connect overview');
  const preTags = preSnapRes.json.tags?.items || [];
  assert.equal(preTags.length, 3, `Expected exactly 3 tags before connect, got ${preTags.length}`);
  assert.deepEqual(
    preTags.map((t) => t.tag).sort(),
    ['AHU_01.Fan_Run', 'AHU_01.Rm_Setpt', 'AHU_01.Supply_Temp']
  );
  for (const t of preTags) {
    assert.equal(t.quality, 'DISCONNECTED', `Expected DISCONNECTED before connect for ${t.tag}, got ${t.quality}`);
  }
  pass('Zero dummy data verified before connect', '3 exact tags, all DISCONNECTED, 0 legacy TX-01/MTR-01/CHL-01');

  // =========================================================================
  // CHECK 5: GET /api/feature-builder/plan & POST /propose-diff anti-hallucination
  // =========================================================================
  const planRes = await apiJson(
    BUILDER_BASE,
    'GET',
    `/api/feature-builder/plan?projectId=${encodeURIComponent(createdProjectId)}`
  );
  assert.equal(planRes.status, 200, `GET plan failed: ${planRes.text}`);
  assert.equal(planRes.json.devices.length, 1);
  assert.equal(planRes.json.devices[0].name, 'AHU-01');
  assert.equal(planRes.json.mappings.length, 3);
  pass('Feature Builder /plan returned exact devices & 3 tags');

  const diffRes = await apiJson(BUILDER_BASE, 'POST', '/api/feature-builder/propose-diff', {
    projectId: createdProjectId,
    mode: 'local',
    prompt: 'Enable alarms and historian. Raise critical alarm when AHU_01.Supply_Temp > 25 and Fake_Tag > 99.',
  });
  assert.equal(diffRes.status, 200, `propose-diff failed: ${diffRes.text}`);
  const proposedAlarms = diffRes.json.diff?.alarmsToAdd || [];
  assert.ok(
    proposedAlarms.some((r) => r.tag === 'AHU_01.Supply_Temp' && r.operator === '>' && r.threshold === 25),
    `Expected real tag AHU_01.Supply_Temp > 25 in proposed alarms: ${JSON.stringify(proposedAlarms)}`
  );
  assert.ok(
    !proposedAlarms.some((r) => String(r.tag).includes('Fake_Tag')),
    `Hallucinated Fake_Tag must NEVER be invented: ${JSON.stringify(proposedAlarms)}`
  );
  assert.ok(
    !(diffRes.json.previewConfig?.alarms?.rules || []).some((r) => String(r.tag).includes('Fake_Tag')),
    'Fake_Tag must NEVER appear in previewConfig.alarms.rules'
  );
  pass('Feature Builder /propose-diff accepted real tag & rejected Fake_Tag');

  // =========================================================================
  // CHECK 6: POST /api/feature-builder/build (Revision 1) & GET /summary
  // =========================================================================
  const buildConfigRev1 = {
    preset: 'full-scada',
    modules: {
      'real-time-overview': true,
      alarms: true,
      historian: true,
      trends: true,
      reports: true,
      'event-log': true,
      'tag-list': true,
      scheduler: true,
    },
    historian: {
      intervalMs: 1000,
      mode: 'ALL',
      tags: 'ALL',
      covDeadband: 0,
      retentionDays: 90,
    },
    alarms: {
      rules: [
        {
          id: 'alm_supply_temp_high',
          name: 'Supply Air High Temp',
          tag: 'AHU_01.Supply_Temp',
          operator: '>',
          threshold: 25,
          deadband: 0.5,
          delayMs: 0,
          priority: 'CRITICAL',
          severity: 'critical',
          enabled: true,
        },
      ],
    },
    trends: {
      defaultRange: '1h',
      defaultTags: ['AHU_01.Supply_Temp', 'AHU_01.Rm_Setpt'],
    },
    reports: {
      dailyEnabled: true,
      timezone: 'Asia/Dhaka',
    },
    scheduler: {
      enabled: true,
    },
  };

  const build1Res = await apiJson(BUILDER_BASE, 'POST', '/api/feature-builder/build', {
    projectId: createdProjectId,
    config: buildConfigRev1,
    note: 'E2E initial build rev 1',
    actor: 'qa-engineer',
  });
  assert.equal(build1Res.status, 200, `Build rev 1 failed: ${build1Res.text}`);
  assert.equal(build1Res.json.ok, true);
  assert.equal(build1Res.json.featureState.configRevision, 1);
  pass('Feature Builder /build (rev 1) succeeded with all 8 modules');

  const summaryRes = await apiJson(
    BUILDER_BASE,
    'GET',
    `/api/modules/project/${encodeURIComponent(createdProjectId)}/summary`
  );
  assert.equal(summaryRes.status, 200, `Project summary failed: ${summaryRes.text}`);
  assert.equal(summaryRes.json.configured, true);
  assert.equal(summaryRes.json.configRevision, 1);
  assert.equal(summaryRes.json.enabledModules.length, 8);
  assert.deepEqual(
    summaryRes.json.enabledModules.map((m) => m.id).sort(),
    [...FEATURE_MODULE_IDS].sort()
  );
  pass('Process 2 sidebar summary API verified', 'configured=true, 8 enabled modules');

  // =========================================================================
  // CHECK 7: Real Live Modbus TCP Connect -> TagBus -> All 8 Modules
  // =========================================================================
  const lease = 'e2e-modular-lease';
  const cfgSessRes = await apiJson(BUILDER_BASE, 'POST', '/api/communication/configure', {
    scope: commScope,
    lease,
  });
  assert.equal(cfgSessRes.status, 200, `Comm configure failed: ${cfgSessRes.text}`);
  commSessionId = cfgSessRes.json.sessionId;
  assert.ok(commSessionId, 'Expected live communication sessionId');

  const connRes = await apiJson(BUILDER_BASE, 'POST', '/api/communication/connect', {
    sessionId: commSessionId,
    lease,
    deviceId: 'dev_ahu_01',
  });
  assert.equal(connRes.status, 200, `Comm connect failed: ${connRes.text}`);

  // Wait for real Modbus polling + TagBus observer + Historian 1s flush + Alarm evaluation
  let liveSnap = null;
  const pollDeadline = Date.now() + 8000;
  while (Date.now() < pollDeadline) {
    // Keep lease fresh
    await apiJson(
      BUILDER_BASE,
      'GET',
      `/api/communication/status?id=${encodeURIComponent(commSessionId)}&lease=${encodeURIComponent(lease)}`
    );
    const snapTry = await apiJson(
      BUILDER_BASE,
      'GET',
      `/api/modules/real-time-overview/snapshot?projectId=${encodeURIComponent(createdProjectId)}`
    );
    const items = snapTry.json?.tags?.items || [];
    const supply = items.find((t) => t.tag === 'AHU_01.Supply_Temp');
    if (snapTry.json?.kpis?.devicesOnline === 1 && supply?.quality === 'GOOD' && supply?.value === 28) {
      liveSnap = snapTry.json;
      break;
    }
    await sleep(250);
  }
  assert.ok(liveSnap, 'Timed out waiting for live Modbus TCP device to report GOOD telemetry via TagBus');

  // Give TagBus + Historian 1s flush + Alarm state machine ~2.5s to persist & evaluate cleanly
  await sleep(2500);
  // Touch lease again so session remains live during scheduler write
  await apiJson(
    BUILDER_BASE,
    'GET',
    `/api/communication/status?id=${encodeURIComponent(commSessionId)}&lease=${encodeURIComponent(lease)}`
  );

  // --- Module 1: real-time-overview ---
  const rtoRes = await apiJson(
    BUILDER_BASE,
    'GET',
    `/api/modules/real-time-overview/snapshot?projectId=${encodeURIComponent(createdProjectId)}`
  );
  assert.equal(rtoRes.status, 200);
  assertZeroLegacyDummyTags(rtoRes.json, 'live overview');
  assert.equal(rtoRes.json.kpis.devicesOnline, 1, 'Expected devicesOnline === 1');
  const rtoTags = new Map((rtoRes.json.tags?.items || []).map((t) => [t.tag, t]));
  assert.equal(rtoTags.get('AHU_01.Supply_Temp')?.value, 28);
  assert.equal(rtoTags.get('AHU_01.Supply_Temp')?.quality, 'GOOD');
  assert.equal(rtoTags.get('AHU_01.Rm_Setpt')?.value, 22);
  assert.equal(rtoTags.get('AHU_01.Rm_Setpt')?.quality, 'GOOD');
  assert.equal(rtoTags.get('AHU_01.Fan_Run')?.value, true);
  assert.equal(rtoTags.get('AHU_01.Fan_Run')?.quality, 'GOOD');
  pass('Module 1 (real-time-overview) live telemetry verified', 'Supply_Temp=28 GOOD, Rm_Setpt=22 GOOD, Fan_Run=true GOOD, devicesOnline=1');

  // --- Module 2: alarms (ISA-18.2) ---
  const almSummary = await apiJson(
    BUILDER_BASE,
    'GET',
    `/api/modules/alarms/summary?projectId=${encodeURIComponent(createdProjectId)}`
  );
  assert.equal(almSummary.status, 200);
  assert.equal(almSummary.json.rulesTotal, 1, `Expected exactly 1 alarm rule (no duplicates), got ${almSummary.json.rulesTotal}`);

  const almEventsRes = await apiJson(
    BUILDER_BASE,
    'GET',
    `/api/modules/alarms/events?projectId=${encodeURIComponent(createdProjectId)}&state=active`
  );
  assert.equal(almEventsRes.status, 200, `Alarms events failed: ${almEventsRes.text}`);
  const activeAlarms = almEventsRes.json.items || [];
  assert.equal(activeAlarms.length, 1, `Expected 1 active alarm event, got ${activeAlarms.length}`);
  const supplyAlarm = activeAlarms[0];
  assert.equal(supplyAlarm.tagName, 'AHU_01.Supply_Temp');
  assert.equal(supplyAlarm.severity, 'critical');
  assert.equal(supplyAlarm.state, 'ACTIVE_UNACK');

  // Reject empty comment with 400
  const ackEmptyRes = await apiJson(
    BUILDER_BASE,
    'POST',
    `/api/modules/alarms/events/${encodeURIComponent(supplyAlarm.id)}/ack`,
    { projectId: createdProjectId, comment: '   ', actor: 'qa-engineer' }
  );
  assert.equal(ackEmptyRes.status, 400, `Expected 400 on empty ack comment, got ${ackEmptyRes.status}`);

  // Succeed with real audit comment
  const ackOkRes = await apiJson(
    BUILDER_BASE,
    'POST',
    `/api/modules/alarms/events/${encodeURIComponent(supplyAlarm.id)}/ack`,
    { projectId: createdProjectId, comment: 'Verified high supply temp during commissioning', actor: 'qa-engineer' }
  );
  assert.equal(ackOkRes.status, 200, `Ack alarm failed: ${ackOkRes.text}`);
  assert.equal(ackOkRes.json.event.state, 'ACTIVE_ACK');
  pass('Module 2 (alarms) ISA-18.2 verified', 'Critical alarm raised (0 duplicates), empty ack rejected 400, valid ack 200 -> ACTIVE_ACK');

  // --- Module 3: historian ---
  const histSamplesRes = await apiJson(
    BUILDER_BASE,
    'GET',
    `/api/modules/historian/samples?projectId=${encodeURIComponent(createdProjectId)}&limit=100`
  );
  assert.equal(histSamplesRes.status, 200, `Historian samples failed: ${histSamplesRes.text}`);
  const initialHistorianTotal = Number(histSamplesRes.json.total || 0);
  assert.ok(initialHistorianTotal >= 1, `Expected persisted historian samples >= 1, got ${initialHistorianTotal}`);

  const histCsvRes = await apiBuffer(
    BUILDER_BASE,
    'GET',
    `/api/modules/historian/export.csv?projectId=${encodeURIComponent(createdProjectId)}`
  );
  assert.equal(histCsvRes.status, 200);
  const histCsvText = histCsvRes.buffer.toString('utf8');
  assert.ok(histCsvText.includes('AHU_01.Supply_Temp'), 'Historian CSV export must contain real AHU_01.Supply_Temp rows');
  pass('Module 3 (historian) verified', `persisted samples=${initialHistorianTotal}, CSV export contains real rows`);

  // --- Module 4: trends ---
  const trendsRes = await apiJson(
    BUILDER_BASE,
    'GET',
    `/api/modules/trends/series?projectId=${encodeURIComponent(createdProjectId)}&tags=${encodeURIComponent('AHU_01.Supply_Temp')}&range=1h`
  );
  assert.equal(trendsRes.status, 200, `Trends series failed: ${trendsRes.text}`);
  const supplySeries = (trendsRes.json.series || []).find((s) => s.tag === 'AHU_01.Supply_Temp');
  assert.ok(supplySeries, `Expected AHU_01.Supply_Temp series in trends response: ${trendsRes.text}`);
  assert.ok((supplySeries.points || []).length >= 1, 'Expected >= 1 live+historical trend point');
  assert.equal(supplySeries.stats?.max, 28);
  assert.equal(supplySeries.stats?.min, 28);
  pass('Module 4 (trends) verified', `points=${supplySeries.points.length}, stats min/max/avg=${supplySeries.stats.avg}`);

  // --- Module 5: reports (.xlsx + .csv + .html) ---
  const rptXlsx = await apiBuffer(
    BUILDER_BASE,
    'GET',
    `/api/modules/reports/download?projectId=${encodeURIComponent(createdProjectId)}&format=xlsx`
  );
  assert.equal(rptXlsx.status, 200, 'Reports XLSX download must return 200');
  assert.ok(rptXlsx.buffer.length > 100, 'Reports XLSX buffer must be non-empty');
  assert.equal(rptXlsx.buffer[0], 0x50, 'XLSX must begin with PKZIP magic P');
  assert.equal(rptXlsx.buffer[1], 0x4b, 'XLSX must begin with PKZIP magic K');
  assert.equal(rptXlsx.buffer[2], 0x03, 'XLSX must begin with PKZIP magic 0x03');
  assert.equal(rptXlsx.buffer[3], 0x04, 'XLSX must begin with PKZIP magic 0x04');

  const rptCsv = await apiBuffer(
    BUILDER_BASE,
    'GET',
    `/api/modules/reports/download?projectId=${encodeURIComponent(createdProjectId)}&format=csv`
  );
  assert.equal(rptCsv.status, 200);
  assert.ok(rptCsv.buffer.toString('utf8').includes('AHU_01.Supply_Temp'), 'Report CSV must contain real tag AHU_01.Supply_Temp');

  const rptHtml = await apiBuffer(
    BUILDER_BASE,
    'GET',
    `/api/modules/reports/download?projectId=${encodeURIComponent(createdProjectId)}&format=html`
  );
  assert.equal(rptHtml.status, 200);
  const rptHtmlText = rptHtml.buffer.toString('utf8');
  assert.ok(rptHtmlText.includes('<html') || rptHtmlText.includes('<!DOCTYPE html'), 'Report HTML must be valid HTML');
  assert.ok(rptHtmlText.includes('AHU_01.Supply_Temp'), 'Report HTML must contain real tag AHU_01.Supply_Temp');
  pass('Module 5 (reports) verified', `XLSX=${rptXlsx.buffer.length}B (valid PKZIP), CSV & HTML verified`);

  // --- Module 6: event-log ---
  const evLogRes = await apiJson(
    BUILDER_BASE,
    'GET',
    `/api/modules/event-log/events?projectId=${encodeURIComponent(createdProjectId)}&limit=200`
  );
  assert.equal(evLogRes.status, 200, `Event log failed: ${evLogRes.text}`);
  const categories = new Set((evLogRes.json.items || []).map((e) => e.category));
  for (const requiredCat of ['COMM', 'CONFIG', 'ALARM', 'REPORT']) {
    assert.ok(
      categories.has(requiredCat),
      `Expected Event Log to capture "${requiredCat}" event; found categories: ${[...categories].join(', ')}`
    );
  }
  pass('Module 6 (event-log) verified', `captured categories: ${[...categories].sort().join(', ')}`);

  // --- Module 7: tag-list ---
  const tagListRes = await apiJson(
    BUILDER_BASE,
    'GET',
    `/api/modules/tag-list/tags?projectId=${encodeURIComponent(createdProjectId)}`
  );
  assert.equal(tagListRes.status, 200, `Tag list failed: ${tagListRes.text}`);
  const tlItems = tagListRes.json.items || [];
  assert.equal(tlItems.length, 3, `Expected exactly 3 tags in tag-list, got ${tlItems.length}`);

  const noteSaveRes = await apiJson(BUILDER_BASE, 'PUT', '/api/modules/tag-list/notes', {
    projectId: createdProjectId,
    tagName: 'AHU_01.Supply_Temp',
    groupLabel: 'HVAC Supply',
    description: 'Primary AHU supply duct RTD sensor',
  });
  assert.equal(noteSaveRes.status, 200, `Save tag note failed: ${noteSaveRes.text}`);
  const tagListReload = await apiJson(
    BUILDER_BASE,
    'GET',
    `/api/modules/tag-list/tags?projectId=${encodeURIComponent(createdProjectId)}`
  );
  const notedTag = (tagListReload.json.items || []).find((t) => t.tag === 'AHU_01.Supply_Temp');
  assert.equal(notedTag?.groupLabel, 'HVAC Supply');
  assert.equal(notedTag?.description, 'Primary AHU supply duct RTD sensor');
  pass('Module 7 (tag-list) verified', 'exact 3 tags listed + PUT /notes persisted cleanly');

  // --- Module 8: scheduler ---
  const writablesRes = await apiJson(
    BUILDER_BASE,
    'GET',
    `/api/modules/scheduler/writable-tags?projectId=${encodeURIComponent(createdProjectId)}`
  );
  assert.equal(writablesRes.status, 200, `Writable tags failed: ${writablesRes.text}`);
  const writableTags = writablesRes.json.tags || [];
  assert.equal(writableTags.length, 1, `Expected ONLY 1 writable tag, got ${writableTags.length}`);
  assert.equal(writableTags[0].tag, 'AHU_01.Rm_Setpt');

  const createSchedRes = await apiJson(BUILDER_BASE, 'POST', '/api/modules/scheduler/schedules', {
    projectId: createdProjectId,
    name: 'Morning Room Setpoint',
    deviceId: 'dev_ahu_01',
    mappingId: 'map_rm_setpt',
    tagName: 'AHU_01.Rm_Setpt',
    writeValue: 24,
    recurrenceType: 'daily',
    timeHhmm: '08:00',
    timezone: 'Asia/Dhaka',
    enabled: false,
  });
  assert.equal(createSchedRes.status, 201, `Create schedule failed: ${createSchedRes.text}`);
  const scheduleId = createSchedRes.json.schedule.id;

  const runNowRes = await apiJson(
    BUILDER_BASE,
    'POST',
    `/api/modules/scheduler/schedules/${encodeURIComponent(scheduleId)}/run-now`,
    { projectId: createdProjectId }
  );
  assert.equal(runNowRes.status, 200, `Scheduler run-now failed: ${runNowRes.text}`);
  assert.equal(runNowRes.json.run.status, 'SUCCESS', `Expected SUCCESS run status: ${runNowRes.text}`);
  assert.equal(modbus.registers[1], 24, `Expected real Modbus register 1 to be written to 24, got ${modbus.registers[1]}`);

  const runsRes = await apiJson(
    BUILDER_BASE,
    'GET',
    `/api/modules/scheduler/runs?projectId=${encodeURIComponent(createdProjectId)}`
  );
  assert.equal(runsRes.status, 200);
  assert.ok(
    (runsRes.json.items || []).some((r) => r.scheduleId === scheduleId && r.status === 'SUCCESS'),
    'Expected SUCCESS run logged in ngx_mod_schedule_runs'
  );
  pass('Module 8 (scheduler) verified', 'ONLY AHU_01.Rm_Setpt writable, run-now wrote real value 24 via Modbus FC06 -> SUCCESS logged');

  // =========================================================================
  // CHECK 8: Zero Data Loss across Config Revision 2
  // =========================================================================
  const buildConfigRev2 = {
    ...buildConfigRev1,
    historian: {
      ...buildConfigRev1.historian,
      retentionDays: 120,
    },
  };
  const build2Res = await apiJson(BUILDER_BASE, 'POST', '/api/feature-builder/build', {
    projectId: createdProjectId,
    config: buildConfigRev2,
    note: 'E2E update retention to 120d (rev 2)',
    actor: 'qa-engineer',
  });
  assert.equal(build2Res.status, 200, `Build rev 2 failed: ${build2Res.text}`);
  assert.equal(build2Res.json.featureState.configRevision, 2);

  const histAfterRev2 = await apiJson(
    BUILDER_BASE,
    'GET',
    `/api/modules/historian/samples?projectId=${encodeURIComponent(createdProjectId)}&limit=100`
  );
  assert.equal(histAfterRev2.status, 200);
  assert.ok(
    Number(histAfterRev2.json.total) >= initialHistorianTotal,
    `Historian lost samples across rev 2! before=${initialHistorianTotal}, after=${histAfterRev2.json.total}`
  );
  pass('Zero data loss verified across Config Revision 2', `samples preserved (${initialHistorianTotal} -> ${histAfterRev2.json.total})`);

  // Disconnect live session cleanly before ZIP export & standalone runtime test
  await apiJson(BUILDER_BASE, 'POST', '/api/communication/disconnect', {
    sessionId: commSessionId,
    lease,
    deviceId: 'dev_ahu_01',
  });
  commSessionId = null;

  // =========================================================================
  // CHECK 9: Runnable ZIP Export, Archive in ngx_builder_builds & Download
  // =========================================================================
  const zipExportRes = await apiBuffer(BUILDER_BASE, 'POST', '/api/feature-builder/export-zip', {
    projectId: createdProjectId,
    exportMode: 'standard',
  });
  assert.equal(zipExportRes.status, 200, `export-zip failed with status ${zipExportRes.status}`);
  assert.ok(
    String(zipExportRes.headers.get('content-type') || '').includes('application/zip'),
    `Expected application/zip content-type, got ${zipExportRes.headers.get('content-type')}`
  );
  assert.equal(zipExportRes.buffer[0], 0x50);
  assert.equal(zipExportRes.buffer[1], 0x4b);
  assert.equal(zipExportRes.buffer[2], 0x03);
  assert.equal(zipExportRes.buffer[3], 0x04);
  const archivedBuildId = zipExportRes.headers.get('x-build-id');
  assert.ok(archivedBuildId, 'Expected X-Build-Id header from archived build');
  pass('Runnable ZIP exported cleanly', `${zipExportRes.buffer.length} bytes, valid PKZIP, buildId=${archivedBuildId}`);

  const buildsListRes = await apiJson(
    BUILDER_BASE,
    'GET',
    `/api/projects/${encodeURIComponent(createdProjectId)}/builds`
  );
  assert.equal(buildsListRes.status, 200, `List builds failed: ${buildsListRes.text}`);
  const archivedEntry = (buildsListRes.json.builds || []).find((b) => String(b.id) === String(archivedBuildId));
  assert.ok(archivedEntry, `Archived build ${archivedBuildId} not found in /api/projects/:id/builds`);

  const dlBuildRes = await apiBuffer(
    BUILDER_BASE,
    'GET',
    `/api/feature-builder/builds/${encodeURIComponent(archivedBuildId)}/download?projectId=${encodeURIComponent(createdProjectId)}`
  );
  assert.equal(dlBuildRes.status, 200, `Download archived build failed: status ${dlBuildRes.status}`);
  assert.equal(
    Buffer.compare(zipExportRes.buffer, dlBuildRes.buffer),
    0,
    'Downloaded archived build ZIP must match exported ZIP byte-for-byte'
  );
  pass('Archived build verified in ngx_builder_builds & download matches byte-for-byte');

  // =========================================================================
  // CHECK 10: Extract ZIP, Link node_modules Junction, Boot Standalone Runtime
  // =========================================================================
  extractDir = path.join(os.tmpdir(), `merge-e2e-runtime-${Date.now()}`);
  const extracted = extractZipBuffer(zipExportRes.buffer, extractDir);
  assert.ok(extracted.fileCount >= 20, `Expected >= 20 extracted runtime files, got ${extracted.fileCount}`);
  assert.ok(existsSync(path.join(extractDir, 'server', 'runtime-server.mjs')), 'Missing server/runtime-server.mjs in extracted ZIP');
  assert.ok(existsSync(path.join(extractDir, 'project.json')), 'Missing project.json in extracted ZIP');

  // Link workspace node_modules via directory junction (zero internet npm install needed in CI/local)
  const nmTarget = path.join(ROOT, 'node_modules');
  const nmLink = path.join(extractDir, 'node_modules');
  assert.ok(existsSync(nmTarget), 'Workspace node_modules must exist');
  symlinkSync(nmTarget, nmLink, process.platform === 'win32' ? 'junction' : 'dir');

  runtimeProc = spawn(process.execPath, ['server/runtime-server.mjs'], {
    cwd: extractDir,
    env: { ...process.env, PORT: String(RUNTIME_PORT) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  runtimeProc.stderr.on('data', (d) => { runtimeStderr += d.toString(); });

  await waitForHealth(`${RUNTIME_BASE}/api/health`, 30000, () => runtimeStderr);
  pass('Standalone extracted runtime-server.mjs booted cleanly', `${RUNTIME_BASE}/api/health -> 200 OK`);

  // Verify standalone APIs (fail-closed 401 before login, then authenticate as default project admin)
  const rtHealth = await apiJson(RUNTIME_BASE, 'GET', '/api/health');
  assert.equal(rtHealth.status, 200);
  assert.equal(rtHealth.json.mode, 'standalone');
  assert.equal(rtHealth.json.projectId, createdProjectId);

  const rtUnauthBoot = await apiJson(RUNTIME_BASE, 'GET', '/api/runtime/bootstrap');
  assert.equal(rtUnauthBoot.status, 401, `Standalone /api/runtime/bootstrap must require auth (401), got ${rtUnauthBoot.status}`);
  const rtLogin = await apiJson(RUNTIME_BASE, 'POST', '/api/modules/rbac-admin/auth/login', {
    projectId: createdProjectId,
    username: 'admin',
    password: 'NGXAdmin@123',
  });
  assert.equal(rtLogin.status, 200, `Standalone admin login failed: ${rtLogin.text}`);
  pass('Standalone runtime fail-closed auth & default admin login verified', '401 unauthenticated -> 200 authenticated');

  for (const assetPath of [
    '/',
    '/css/tokens.css',
    '/css/workstation.css',
    '/js/runtime-app.js',
    '/js/store.js',
    '/js/i18n.js',
    '/js/utils.js',
    '/js/raw-tcp-layout.js',
    '/js/view-merge-comm.js',
    '/js/view-device-config.js',
  ]) {
    const assetRes = await fetch(`${RUNTIME_BASE}${assetPath}`);
    assert.equal(assetRes.status, 200, `Standalone UI asset ${assetPath} returned ${assetRes.status}`);
  }
  pass('Standalone UI shell & ES module assets served (200 OK)', 'Includes /js/i18n.js + /js/utils.js + /js/runtime-app.js');

  const rtBoot = await apiJson(RUNTIME_BASE, 'GET', '/api/runtime/bootstrap');
  assert.equal(rtBoot.status, 200, `Standalone bootstrap failed: ${rtBoot.text}`);
  assert.equal(rtBoot.json.project.name, 'E2E Modular Plant Test');
  assert.deepEqual(
    (rtBoot.json.enabledModules || []).map((m) => m.id).sort(),
    [...FEATURE_MODULE_IDS].sort()
  );

  const rtOverview = await apiJson(
    RUNTIME_BASE,
    'GET',
    `/api/modules/real-time-overview/snapshot?projectId=${encodeURIComponent(createdProjectId)}`
  );
  assert.equal(rtOverview.status, 200, `Standalone overview failed: ${rtOverview.text}`);
  assertZeroLegacyDummyTags(rtOverview.json, 'standalone overview');
  assert.deepEqual(
    (rtOverview.json.tags?.items || []).map((t) => t.tag).sort(),
    ['AHU_01.Fan_Run', 'AHU_01.Rm_Setpt', 'AHU_01.Supply_Temp']
  );

  const rtCommGet = await apiJson(
    RUNTIME_BASE,
    'GET',
    `/api/communication/settings?scope=${encodeURIComponent(commScope)}`
  );
  assert.equal(rtCommGet.status, 200, `Standalone comm settings GET failed: ${rtCommGet.text}`);
  assert.equal(rtCommGet.json.config.devices.length, 1);
  assert.equal(rtCommGet.json.config.devices[0].name, 'AHU-01');
  assert.equal(rtCommGet.json.config.mappings.length, 3);

  // Add a 2nd real device (Meter-Site-02) directly on the standalone runtime PC and verify persistence
  const updatedStandaloneComm = {
    version: 1,
    devices: [
      ...rtCommGet.json.config.devices,
      {
        id: 'dev_meter_02',
        name: 'Meter-Site-02',
        protocol: 'modbus-tcp',
        host: '192.168.10.22',
        port: 502,
        unitId: 2,
        pollMs: 1000,
        timeoutMs: 3000,
        staleMs: 10000,
        enabled: true,
      },
    ],
    mappings: rtCommGet.json.config.mappings,
  };
  const rtCommSave = await apiJson(
    RUNTIME_BASE,
    'POST',
    `/api/communication/settings?scope=${encodeURIComponent(commScope)}`,
    { scope: commScope, config: updatedStandaloneComm }
  );
  assert.equal(rtCommSave.status, 200, `Standalone comm settings POST failed: ${rtCommSave.text}`);
  assert.equal(rtCommSave.json.config.devices.length, 2);

  const rtCommReload = await apiJson(
    RUNTIME_BASE,
    'GET',
    `/api/communication/settings?scope=${encodeURIComponent(commScope)}`
  );
  assert.equal(rtCommReload.status, 200);
  assert.equal(rtCommReload.json.config.devices.length, 2);
  assert.ok(
    rtCommReload.json.config.devices.some((d) => d.name === 'Meter-Site-02' && d.host === '192.168.10.22'),
    'Standalone on-site added device Meter-Site-02 must persist on reload'
  );

  const rtHtmlRes = await apiBuffer(RUNTIME_BASE, 'GET', '/');
  assert.equal(rtHtmlRes.status, 200);
  const rtHtml = rtHtmlRes.buffer.toString('utf8');
  assert.ok(rtHtml.includes('MERGE') && rtHtml.includes('E2E Modular Plant Test'), 'Standalone GET / must serve MERGE Workstation HTML shell');
  pass('Standalone runtime APIs, editable on-site device config (Meter-Site-02), and Workstation UI verified');

  // =========================================================================
  // CHECK 11: Clean up temporary test project on builder server
  // =========================================================================
  const delRes = await apiJson(BUILDER_BASE, 'DELETE', `/api/projects/${encodeURIComponent(createdProjectId)}`);
  assert.equal(delRes.status, 200, `Cleanup project delete failed: ${delRes.text}`);
  createdProjectId = null;
  pass('Test project deleted cleanly from ngx-projects.sqlite');

  console.log(`\nALL MODULAR FEATURES & STANDALONE RUNTIME E2E CHECKS PASSED (${passedChecks}/${passedChecks})!`);
} catch (err) {
  console.error('\nMODULAR FEATURES E2E VERIFICATION FAILED:', err);
  if (builderStderr) console.error('\n--- Builder server.mjs stderr ---\n', builderStderr);
  if (runtimeStderr) console.error('\n--- Standalone runtime-server.mjs stderr ---\n', runtimeStderr);
  process.exitCode = 1;
} finally {
  // Best-effort cleanup of test project if test failed mid-run
  if (createdProjectId && builderProc && builderProc.exitCode === null) {
    try {
      await apiJson(BUILDER_BASE, 'DELETE', `/api/projects/${encodeURIComponent(createdProjectId)}`);
    } catch {}
  }

  await stopChildProcess(runtimeProc);
  await stopChildProcess(builderProc);

  if (modbus?.server) {
    try { modbus.server.close(); } catch {}
  }

  // Safely unlink junction BEFORE removing temp extract directory (never touch workspace node_modules!)
  if (extractDir && existsSync(extractDir)) {
    const nmLink = path.join(extractDir, 'node_modules');
    if (existsSync(nmLink)) {
      try {
        if (process.platform === 'win32') {
          rmdirSync(nmLink);
        } else {
          unlinkSync(nmLink);
        }
      } catch {
        try { unlinkSync(nmLink); } catch {}
      }
    }
    try {
      rmSync(extractDir, { recursive: true, force: true });
    } catch {}
  }
}
