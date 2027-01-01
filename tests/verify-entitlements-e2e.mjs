// End-to-End Security, Tamper, Feature-Wise Isolation & Zero-Restart Hot-Unlock E2E Suite
// Verifies:
//   1. Zero cross-module imports across all 8 independent feature modules (+ feature-builder)
//   2. Boot real MERGE server.mjs on ephemeral port 4796 -> /health 200 OK
//   3. Create real project + 3 exact Modbus TCP tags (Tag_A_Temp=32, Tag_B_Setpt=22 RW FC06, Tag_C_Locked=77)
//   4. Build features with strict feature-wise tag selection (enforceFeatureTags: true)
//   5. Verify feature-wise isolation & 403 TAG_NOT_ENTITLED guards in MERGE Builder server
//   6. Export standalone client runnable ZIP & verify ZERO private key leakage + RS-485 bus efficiency (Tag_C_Locked.enabled === false)
//   7. Boot extracted standalone client runtime (server/runtime-server.mjs) on port 4896 with live Modbus TCP responder & verify pre-unlock isolation
//   8. Cryptographic security & direct SQLite tampering attacks (INVALID_SIGNATURE, PROJECT_MISMATCH, direct DB hack -> tamperDetected === true & Tag_C_Locked still blocked)
//   9. Live ZERO-RESTART hot-unlock with real Ed25519 .ngxunlock token -> Tag_C_Locked live=77 GOOD across all modules + duplicate replay 409 ALREADY_APPLIED
//  10. Clean shutdown & spotless DB/filesystem cleanup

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
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { extractZipBuffer, listZipEntries } from '../modules/_core/zipBuilder.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const BUILDER_PORT = 4796;
const BUILDER_BASE = `http://127.0.0.1:${BUILDER_PORT}`;

const RUNTIME_PORT = 4896;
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

const BINARY_SCAN_SKIP_EXTS = new Set([
  '.exe',
  '.dll',
  '.node',
  '.ngxdriver',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.ico',
  '.woff',
  '.woff2',
  '.sqlite',
  '.db',
  '.glb',
]);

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
 * Local real Modbus TCP slave responder:
 *  - Holding reg 0 -> Tag_A_Temp = 32
 *  - Holding reg 1 -> Tag_B_Setpt = 22 (read-write via FC06 with spec-compliant echo)
 *  - Holding reg 2 -> Tag_C_Locked = 77
 */
function startLocalModbusTcpResponder() {
  const registers = new Uint16Array(64);
  registers[0] = 32; // Tag_A_Temp
  registers[1] = 22; // Tag_B_Setpt
  registers[2] = 77; // Tag_C_Locked

  const writeEvents = [];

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

        if (fc === 3 && frameLen >= 12) {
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
          // FC06 Write Single Register (update + 12-byte echo)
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

function walkFilesRecursively(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFilesRecursively(abs, out);
    } else if (entry.isFile()) {
      out.push(abs);
    }
  }
  return out;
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
let extractDir = null;
let xlsxInspectDir = null;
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
  // CHECK 2: Start Real MERGE server.mjs on ephemeral port 4796
  // =========================================================================
  builderProc = spawn(process.execPath, ['server.mjs'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(BUILDER_PORT) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  builderProc.stderr.on('data', (d) => { builderStderr += d.toString(); });

  await waitForHealth(`${BUILDER_BASE}/health`, 30000, () => builderStderr);
  const bLogin = await apiJson(BUILDER_BASE, 'POST', '/api/builder-auth/login', {
    username: 'admin',
    password: 'NGXAdmin@123',
  });
  assert.equal(bLogin.status, 200, `Builder admin login failed: ${bLogin.text}`);
  pass('Real MERGE server.mjs booted & authenticated cleanly', `${BUILDER_BASE}/health -> 200 OK`);

  // =========================================================================
  // CHECK 3: Create Real Project + 3 Exact Modbus TCP Tags
  // =========================================================================
  modbus = await startLocalModbusTcpResponder();

  const projRes = await apiJson(BUILDER_BASE, 'POST', '/api/projects', {
    name: 'E2E Entitlements Plant Test',
    type: 'Industrial',
  });
  assert.equal(projRes.status, 201, `Create project failed: ${projRes.text}`);
  createdProjectId = projRes.json?.project?.id;
  assert.ok(createdProjectId, 'Expected created project id');

  const commScope = `ai-proj:${createdProjectId}`;
  const commConfigPayload = {
    version: 1,
    devices: [
      {
        id: 'dev_plc_01',
        name: 'PLC-01',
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
        id: 'map_tag_a_temp',
        deviceId: 'dev_plc_01',
        tag: 'Tag_A_Temp',
        displayName: 'Process Temperature A',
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
        id: 'map_tag_b_setpt',
        deviceId: 'dev_plc_01',
        tag: 'Tag_B_Setpt',
        displayName: 'Temperature Setpoint B',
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
        id: 'map_tag_c_locked',
        deviceId: 'dev_plc_01',
        tag: 'Tag_C_Locked',
        displayName: 'Phase-2 Pressure C',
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

  const saveCommRes = await apiJson(
    BUILDER_BASE,
    'POST',
    `/api/communication/settings?scope=${encodeURIComponent(commScope)}`,
    { scope: commScope, config: commConfigPayload }
  );
  assert.equal(saveCommRes.status, 200, `Save comm settings failed: ${saveCommRes.text}`);
  assert.equal(saveCommRes.json.config.devices.length, 1);
  assert.equal(saveCommRes.json.config.mappings.length, 3);
  pass('Project & 3 exact Modbus TCP tags saved', `projectId=${createdProjectId}, 127.0.0.1:${modbus.port} (Tag_A_Temp=32, Tag_B_Setpt=22 RW, Tag_C_Locked=77)`);

  // =========================================================================
  // CHECK 4: Build Features with Strict Feature-Wise Tag Selection
  // =========================================================================
  const buildConfig = {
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
      rules: [],
    },
    trends: {
      defaultRange: '1h',
      defaultTags: ['Tag_A_Temp'],
    },
    reports: {
      dailyEnabled: true,
      timezone: 'Asia/Dhaka',
    },
    scheduler: {
      enabled: true,
    },
    featureTags: {
      'real-time-overview': ['Tag_A_Temp', 'Tag_B_Setpt'],
      alarms: ['Tag_A_Temp'],
      historian: ['Tag_A_Temp'],
      trends: ['Tag_A_Temp'],
      reports: ['Tag_A_Temp'],
      'tag-list': ['Tag_A_Temp', 'Tag_B_Setpt'],
      scheduler: [],
    },
  };

  const buildRes = await apiJson(BUILDER_BASE, 'POST', '/api/feature-builder/build', {
    projectId: createdProjectId,
    config: buildConfig,
    enforceFeatureTags: true,
    note: 'E2E strict feature-wise entitlement build',
    actor: 'qa-engineer',
  });
  assert.equal(buildRes.status, 200, `Feature build failed: ${buildRes.text}`);
  assert.equal(buildRes.json?.ok, true);
  assert.equal(buildRes.json?.entitlementStatus?.enforced, true, `Expected entitlementStatus.enforced === true: ${buildRes.text}`);
  assert.ok(
    Array.isArray(buildRes.json?.entitlementStatus?.allDisabledTags) &&
    buildRes.json.entitlementStatus.allDisabledTags.includes('Tag_C_Locked'),
    `Expected Tag_C_Locked in entitlementStatus.allDisabledTags: ${JSON.stringify(buildRes.json?.entitlementStatus?.allDisabledTags)}`
  );
  pass('Strict feature-wise build succeeded with signed base grant', `enforced=true, allDisabledTags=${JSON.stringify(buildRes.json.entitlementStatus.allDisabledTags)}`);

  // =========================================================================
  // CHECK 5: Verify Feature-Wise Isolation in MERGE Builder Server (:4796)
  // =========================================================================
  // 5a. real-time-overview -> ONLY Tag_A_Temp & Tag_B_Setpt
  const bRtoRes = await apiJson(
    BUILDER_BASE,
    'GET',
    `/api/modules/real-time-overview/snapshot?projectId=${encodeURIComponent(createdProjectId)}`
  );
  assert.equal(bRtoRes.status, 200, `Builder overview snapshot failed: ${bRtoRes.text}`);
  const bRtoTagNames = (bRtoRes.json?.tags?.items || []).map((t) => t.tag).sort();
  assert.deepEqual(
    bRtoTagNames,
    ['Tag_A_Temp', 'Tag_B_Setpt'],
    `Builder real-time-overview must show ONLY Tag_A_Temp & Tag_B_Setpt, got ${JSON.stringify(bRtoTagNames)}`
  );

  // 5b. alarms -> ONLY Tag_A_Temp, and POST /rules for Tag_C_Locked -> 403 TAG_NOT_ENTITLED
  const bAlmTagsRes = await apiJson(
    BUILDER_BASE,
    'GET',
    `/api/modules/alarms/tags?projectId=${encodeURIComponent(createdProjectId)}`
  );
  assert.equal(bAlmTagsRes.status, 200, `Builder alarms /tags failed: ${bAlmTagsRes.text}`);
  const bAlmTagNames = (bAlmTagsRes.json?.tags || []).map((t) => t.tag).sort();
  assert.deepEqual(
    bAlmTagNames,
    ['Tag_A_Temp'],
    `Builder alarms /tags must show ONLY Tag_A_Temp, got ${JSON.stringify(bAlmTagNames)}`
  );

  const bAlmBlockRes = await apiJson(BUILDER_BASE, 'POST', '/api/modules/alarms/rules', {
    projectId: createdProjectId,
    name: 'Unauthorized Locked Tag Alarm',
    tagName: 'Tag_C_Locked',
    operator: '>',
    threshold: 50,
    severity: 'high',
    enabled: false,
  });
  assert.equal(bAlmBlockRes.status, 403, `Expected 403 for unentitled alarms rule, got ${bAlmBlockRes.status}: ${bAlmBlockRes.text}`);
  assert.equal(bAlmBlockRes.json?.code, 'TAG_NOT_ENTITLED', `Expected TAG_NOT_ENTITLED, got ${bAlmBlockRes.text}`);

  // 5c. tag-list -> ONLY Tag_A_Temp & Tag_B_Setpt, and PUT /notes for Tag_C_Locked -> 403 TAG_NOT_ENTITLED
  const bTlRes = await apiJson(
    BUILDER_BASE,
    'GET',
    `/api/modules/tag-list/tags?projectId=${encodeURIComponent(createdProjectId)}`
  );
  assert.equal(bTlRes.status, 200, `Builder tag-list /tags failed: ${bTlRes.text}`);
  const bTlTagNames = (bTlRes.json?.items || []).map((t) => t.tag).sort();
  assert.deepEqual(
    bTlTagNames,
    ['Tag_A_Temp', 'Tag_B_Setpt'],
    `Builder tag-list /tags must show ONLY Tag_A_Temp & Tag_B_Setpt, got ${JSON.stringify(bTlTagNames)}`
  );

  const bTlBlockRes = await apiJson(BUILDER_BASE, 'PUT', '/api/modules/tag-list/notes', {
    projectId: createdProjectId,
    tagName: 'Tag_C_Locked',
    groupLabel: 'Locked',
    description: 'Should be blocked by entitlement',
  });
  assert.equal(bTlBlockRes.status, 403, `Expected 403 for unentitled tag-list note, got ${bTlBlockRes.status}: ${bTlBlockRes.text}`);
  assert.equal(bTlBlockRes.json?.code, 'TAG_NOT_ENTITLED', `Expected TAG_NOT_ENTITLED, got ${bTlBlockRes.text}`);

  // 5d. scheduler -> 0 writable tags, and POST /schedules for Tag_B_Setpt -> 403 TAG_NOT_ENTITLED
  const bSchedTagsRes = await apiJson(
    BUILDER_BASE,
    'GET',
    `/api/modules/scheduler/writable-tags?projectId=${encodeURIComponent(createdProjectId)}`
  );
  assert.equal(bSchedTagsRes.status, 200, `Builder scheduler /writable-tags failed: ${bSchedTagsRes.text}`);
  assert.equal(
    (bSchedTagsRes.json?.tags || []).length,
    0,
    `Builder scheduler /writable-tags must return 0 tags, got ${JSON.stringify(bSchedTagsRes.json?.tags)}`
  );

  const bSchedBlockRes = await apiJson(BUILDER_BASE, 'POST', '/api/modules/scheduler/schedules', {
    projectId: createdProjectId,
    name: 'Unauthorized Setpoint Schedule',
    deviceId: 'dev_plc_01',
    mappingId: 'map_tag_b_setpt',
    tagName: 'Tag_B_Setpt',
    writeValue: 24,
    recurrenceType: 'daily',
    timeHhmm: '08:00',
    timezone: 'Asia/Dhaka',
    enabled: false,
  });
  assert.equal(bSchedBlockRes.status, 403, `Expected 403 for unentitled scheduler tag, got ${bSchedBlockRes.status}: ${bSchedBlockRes.text}`);
  assert.equal(bSchedBlockRes.json?.code, 'TAG_NOT_ENTITLED', `Expected TAG_NOT_ENTITLED, got ${bSchedBlockRes.text}`);

  pass('Builder server feature-wise isolation & 403 TAG_NOT_ENTITLED verified', 'overview, alarms, tag-list, scheduler strictly isolated');

  // =========================================================================
  // CHECK 6: Export Standalone Client Runnable ZIP & Verify Security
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

  const zipEntries = listZipEntries(zipExportRes.buffer);
  assert.ok(zipEntries.length >= 20, `Expected >= 20 entries in exported ZIP, got ${zipEntries.length}`);
  for (const entry of zipEntries) {
    assert.ok(
      !entry.name.toLowerCase().includes('vendor-ed25519.key'),
      `SECURITY VIOLATION: ZIP entry contains vendor-ed25519.key: ${entry.name}`
    );
  }

  extractDir = path.join(os.tmpdir(), `merge-e2e-entitlements-${Date.now()}`);
  const extracted = extractZipBuffer(zipExportRes.buffer, extractDir);
  assert.ok(extracted.fileCount >= 20, `Expected >= 20 extracted files, got ${extracted.fileCount}`);

  // Scan ALL extracted non-binary files for ANY private key leakage
  const allExtractedFiles = walkFilesRecursively(extractDir);
  for (const absFile of allExtractedFiles) {
    const relName = path.relative(extractDir, absFile).replace(/\\/g, '/');
    assert.ok(
      !relName.toLowerCase().includes('vendor-ed25519.key'),
      `SECURITY VIOLATION: Extracted file contains vendor-ed25519.key: ${relName}`
    );
    const ext = path.extname(absFile).toLowerCase();
    if (BINARY_SCAN_SKIP_EXTS.has(ext)) continue;
    const text = readFileSync(absFile, 'utf8');
    assert.ok(
      !/PRIVATE KEY/.test(text),
      `SECURITY VIOLATION: Found "PRIVATE KEY" inside exported ZIP file "${relName}"`
    );
  }

  // Verify project.json entitlement structure & RS-485 bus efficiency
  const projectJsonPath = path.join(extractDir, 'project.json');
  assert.ok(existsSync(projectJsonPath), 'Missing project.json in extracted ZIP');
  const projectBundle = JSON.parse(readFileSync(projectJsonPath, 'utf8'));
  assert.ok(
    typeof projectBundle?.entitlement?.publicKeyPem === 'string' &&
    projectBundle.entitlement.publicKeyPem.includes('BEGIN PUBLIC KEY'),
    'project.json must contain entitlement.publicKeyPem'
  );
  assert.ok(
    Array.isArray(projectBundle?.entitlement?.grants) && projectBundle.entitlement.grants.length >= 1,
    'project.json must contain entitlement.grants.length >= 1'
  );

  const exportedMappingsByTag = new Map(
    (projectBundle?.communication?.mappings || []).map((m) => [m.tag, m])
  );
  assert.notEqual(exportedMappingsByTag.get('Tag_A_Temp')?.enabled, false, 'Tag_A_Temp must have enabled !== false in project.json');
  assert.notEqual(exportedMappingsByTag.get('Tag_B_Setpt')?.enabled, false, 'Tag_B_Setpt must have enabled !== false in project.json');
  assert.equal(exportedMappingsByTag.get('Tag_C_Locked')?.enabled, false, 'Tag_C_Locked must have enabled === false in project.json (RS-485 bus efficiency)');

  pass('Standalone ZIP security & RS-485 bus efficiency verified', `${extracted.fileCount} files scanned, 0 private keys, Tag_C_Locked.enabled=false`);

  // =========================================================================
  // CHECK 7: Boot Extracted Standalone Client Runtime (:4896) with Live Modbus TCP
  // =========================================================================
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
  const rtLogin = await apiJson(RUNTIME_BASE, 'POST', '/api/modules/rbac-admin/auth/login', {
    projectId: createdProjectId,
    username: 'admin',
    password: 'NGXAdmin@123',
  });
  assert.equal(rtLogin.status, 200, `Standalone admin login failed: ${rtLogin.text}`);
  pass('Standalone client runtime-server.mjs booted & authenticated cleanly', `${RUNTIME_BASE}/api/health -> 200 OK`);

  // Connect real Modbus TCP device on standalone runtime
  const runtimeLease = 'e2e-entitlement-lease';
  const rtCfgRes = await apiJson(RUNTIME_BASE, 'POST', '/api/communication/configure', {
    scope: commScope,
    lease: runtimeLease,
  });
  assert.equal(rtCfgRes.status, 200, `Standalone /api/communication/configure failed: ${rtCfgRes.text}`);
  const runtimeSessionId = rtCfgRes.json?.sessionId;
  assert.ok(runtimeSessionId, 'Expected standalone comm sessionId');

  const rtConnRes = await apiJson(RUNTIME_BASE, 'POST', '/api/communication/connect', {
    sessionId: runtimeSessionId,
    lease: runtimeLease,
    deviceId: 'dev_plc_01',
  });
  assert.equal(rtConnRes.status, 200, `Standalone /api/communication/connect failed: ${rtConnRes.text}`);

  const touchRuntimeLease = () => apiJson(
    RUNTIME_BASE,
    'GET',
    `/api/communication/status?id=${encodeURIComponent(runtimeSessionId)}&lease=${encodeURIComponent(runtimeLease)}`
  );

  // Wait for live polling to report GOOD telemetry for Tag_A_Temp & Tag_B_Setpt
  let preUnlockLiveSnap = null;
  const liveDeadline = Date.now() + 8000;
  while (Date.now() < liveDeadline) {
    await touchRuntimeLease();
    const snapRes = await apiJson(
      RUNTIME_BASE,
      'GET',
      `/api/modules/real-time-overview/snapshot?projectId=${encodeURIComponent(createdProjectId)}`
    );
    const items = snapRes.json?.tags?.items || [];
    const tagA = items.find((t) => t.tag === 'Tag_A_Temp');
    const tagB = items.find((t) => t.tag === 'Tag_B_Setpt');
    if (
      snapRes.json?.kpis?.devicesOnline === 1 &&
      tagA?.quality === 'GOOD' && tagA?.value === 32 &&
      tagB?.quality === 'GOOD' && tagB?.value === 22
    ) {
      preUnlockLiveSnap = snapRes.json;
      break;
    }
    await sleep(250);
  }
  assert.ok(preUnlockLiveSnap, 'Timed out waiting for standalone runtime live Modbus TCP telemetry');

  // Wait ~2.2s for additional polls + Historian 1s WAL flush
  await sleep(2200);
  await touchRuntimeLease();

  // --- Pre-Unlock Assertions on Standalone Runtime (:4896) ---
  // 7a. real-time-overview
  const preRto = await apiJson(
    RUNTIME_BASE,
    'GET',
    `/api/modules/real-time-overview/snapshot?projectId=${encodeURIComponent(createdProjectId)}`
  );
  assert.equal(preRto.status, 200);
  const preRtoMap = new Map((preRto.json?.tags?.items || []).map((t) => [t.tag, t]));
  assert.equal(preRtoMap.get('Tag_A_Temp')?.value, 32);
  assert.equal(preRtoMap.get('Tag_A_Temp')?.quality, 'GOOD');
  assert.equal(preRtoMap.get('Tag_B_Setpt')?.value, 22);
  assert.equal(preRtoMap.get('Tag_B_Setpt')?.quality, 'GOOD');
  assert.equal(preRtoMap.has('Tag_C_Locked'), false, 'BEFORE unlock: Tag_C_Locked must be ABSENT in standalone real-time-overview');

  // 7b. historian
  const preHistA = await apiJson(
    RUNTIME_BASE,
    'GET',
    `/api/modules/historian/samples?projectId=${encodeURIComponent(createdProjectId)}&tag=Tag_A_Temp&limit=100`
  );
  assert.equal(preHistA.status, 200, `Pre-unlock historian Tag_A_Temp query failed: ${preHistA.text}`);
  const preUnlockTagAHistorianCount = Number(preHistA.json?.total || 0);
  assert.ok(preUnlockTagAHistorianCount >= 1, `Expected Tag_A_Temp historian rows >= 1 in data/runtime.sqlite, got ${preUnlockTagAHistorianCount}`);

  const preHistC = await apiJson(
    RUNTIME_BASE,
    'GET',
    `/api/modules/historian/samples?projectId=${encodeURIComponent(createdProjectId)}&tag=Tag_C_Locked&limit=100`
  );
  assert.equal(preHistC.status, 200);
  assert.equal(Number(preHistC.json?.total || 0), 0, `BEFORE unlock: Tag_C_Locked must have 0 historian rows, got ${preHistC.json?.total}`);

  // Also check raw SQLite to confirm Tag_C_Locked truly has 0 recorded samples on disk
  const runtimeSqlitePath = path.join(extractDir, 'data', 'runtime.sqlite');
  assert.ok(existsSync(runtimeSqlitePath), 'Expected dedicated client data/runtime.sqlite to exist');
  {
    const verifyDb = new DatabaseSync(runtimeSqlitePath);
    try {
      const rowC = verifyDb
        .prepare(`
          SELECT COUNT(*) AS cnt
          FROM ngx_mod_historian_samples s
          JOIN ngx_tag_registry r ON r.id = s.tag_id
          WHERE s.project_id = ? AND r.tag_name = ?
        `)
        .get(createdProjectId, 'Tag_C_Locked');
      assert.equal(Number(rowC?.cnt || 0), 0, 'BEFORE unlock: SQLite historian table must have 0 rows for Tag_C_Locked');
    } finally {
      verifyDb.close();
    }
  }

  // 7c. trends
  const preTrends = await apiJson(
    RUNTIME_BASE,
    'GET',
    `/api/modules/trends/series?projectId=${encodeURIComponent(createdProjectId)}&tags=Tag_A_Temp,Tag_C_Locked&range=1h`
  );
  assert.equal(preTrends.status, 200, `Pre-unlock trends failed: ${preTrends.text}`);
  const preTrendTags = (preTrends.json?.series || []).map((s) => s.tag);
  assert.ok(preTrendTags.includes('Tag_A_Temp'), `Expected Tag_A_Temp in pre-unlock trends series: ${preTrends.text}`);
  assert.ok(!preTrendTags.includes('Tag_C_Locked'), `BEFORE unlock: Tag_C_Locked must be stripped from trends series: ${preTrends.text}`);

  // 7d. reports
  const preReports = await apiJson(
    RUNTIME_BASE,
    'GET',
    `/api/modules/reports/overview?projectId=${encodeURIComponent(createdProjectId)}`
  );
  assert.equal(preReports.status, 200, `Pre-unlock reports overview failed: ${preReports.text}`);
  const preReportAvail = preReports.json?.availableTags || [];
  const preReportMetricTags = (preReports.json?.tagMetrics || []).map((m) => m.tag);
  assert.deepEqual(preReportAvail, ['Tag_A_Temp'], `BEFORE unlock: reports availableTags must be ONLY ['Tag_A_Temp'], got ${JSON.stringify(preReportAvail)}`);
  assert.ok(!preReportMetricTags.includes('Tag_C_Locked'), `BEFORE unlock: Tag_C_Locked must be excluded from reports tagMetrics: ${JSON.stringify(preReportMetricTags)}`);

  pass(
    'Pre-unlock live telemetry & strict isolation verified on standalone client runtime',
    `Tag_A_Temp=32 GOOD (${preUnlockTagAHistorianCount} historian rows), Tag_B_Setpt=22 GOOD, Tag_C_Locked blocked across overview/historian/trends/reports`
  );

  // =========================================================================
  // CHECK 8: Cryptographic Security & Direct SQLite Tamper Tests (:4896)
  // =========================================================================
  await touchRuntimeLease();

  // 8a. Forged Ed25519 signature -> 403 INVALID_SIGNATURE
  const baseGrantCopy = JSON.parse(JSON.stringify(projectBundle.entitlement.grants[0]));
  const forgedSigGrant = {
    payload: {
      ...baseGrantCopy.payload,
      grantId: 'gr_forged_sig_attack_01',
      grantType: 'unlock',
      features: { 'real-time-overview': { enable: ['Tag_C_Locked'], disable: [] } },
    },
    signature: Buffer.from('0'.repeat(64)).toString('base64'),
  };
  const forgedSigRes = await apiJson(RUNTIME_BASE, 'POST', '/api/modules/entitlements/apply', {
    projectId: createdProjectId,
    grant: forgedSigGrant,
    actor: 'attacker',
  });
  assert.equal(forgedSigRes.status, 403, `Expected 403 on forged signature, got ${forgedSigRes.status}: ${forgedSigRes.text}`);
  assert.equal(forgedSigRes.json?.code, 'INVALID_SIGNATURE', `Expected INVALID_SIGNATURE, got ${forgedSigRes.text}`);

  // 8b. Wrong projectId -> 403 PROJECT_MISMATCH (or INVALID_SIGNATURE)
  const wrongProjGrant = {
    payload: {
      ...baseGrantCopy.payload,
      grantId: 'gr_wrong_project_attack_02',
      projectId: 'proj_completely_different_999',
      grantType: 'unlock',
    },
    signature: baseGrantCopy.signature,
  };
  const wrongProjRes = await apiJson(RUNTIME_BASE, 'POST', '/api/modules/entitlements/apply', {
    projectId: createdProjectId,
    grant: wrongProjGrant,
    actor: 'attacker',
  });
  assert.equal(wrongProjRes.status, 403, `Expected 403 on wrong projectId grant, got ${wrongProjRes.status}: ${wrongProjRes.text}`);
  assert.ok(
    wrongProjRes.json?.code === 'PROJECT_MISMATCH' || wrongProjRes.json?.code === 'INVALID_SIGNATURE',
    `Expected PROJECT_MISMATCH or INVALID_SIGNATURE, got ${wrongProjRes.text}`
  );

  // 8c. Direct SQLite Tampering Attack on client's live data/runtime.sqlite
  {
    const tamperDb = new DatabaseSync(runtimeSqlitePath);
    try {
      tamperDb
        .prepare(`
          INSERT OR REPLACE INTO ngx_feature_tag_access (
            project_id, feature_id, tag_name, enabled, grant_id, updated_at
          ) VALUES (?, 'real-time-overview', 'Tag_C_Locked', 1, 'forged_manual_db_hack', ?)
        `)
        .run(createdProjectId, new Date().toISOString());
    } finally {
      tamperDb.close();
    }
  }

  const tamperStatusRes = await apiJson(
    RUNTIME_BASE,
    'GET',
    `/api/modules/entitlements/status?projectId=${encodeURIComponent(createdProjectId)}`
  );
  assert.equal(tamperStatusRes.status, 200, `Entitlement status failed after tamper: ${tamperStatusRes.text}`);
  assert.equal(
    tamperStatusRes.json?.tamperDetected,
    true,
    `Expected tamperDetected === true after direct SQLite hack, got ${tamperStatusRes.text}`
  );
  assert.ok(
    Number(tamperStatusRes.json?.tamperedCount || 0) >= 1,
    `Expected tamperedCount >= 1 after direct SQLite hack, got ${tamperStatusRes.text}`
  );

  const postTamperRto = await apiJson(
    RUNTIME_BASE,
    'GET',
    `/api/modules/real-time-overview/snapshot?projectId=${encodeURIComponent(createdProjectId)}`
  );
  assert.equal(postTamperRto.status, 200);
  const postTamperTags = (postTamperRto.json?.tags?.items || []).map((t) => t.tag);
  assert.ok(
    !postTamperTags.includes('Tag_C_Locked'),
    `SECURITY VIOLATION: Direct SQLite tamper unlocked Tag_C_Locked! Visible tags: ${JSON.stringify(postTamperTags)}`
  );

  pass(
    'Cryptographic security & direct SQLite tamper defense verified',
    `forged sig -> 403 INVALID_SIGNATURE, wrong projectId -> 403 ${wrongProjRes.json.code}, direct SQLite hack -> tamperDetected=true & Tag_C_Locked STILL BLOCKED`
  );

  // =========================================================================
  // CHECK 9: Live Zero-Restart Hot-Unlock with Real Ed25519 .ngxunlock Key
  // =========================================================================
  await touchRuntimeLease();

  // 9a. Issue real Ed25519 .ngxunlock token on MERGE Builder (:4796)
  const issueRes = await apiJson(BUILDER_BASE, 'POST', '/api/feature-builder/entitlements/issue', {
    projectId: createdProjectId,
    features: {
      'real-time-overview': ['Tag_C_Locked'],
      historian: ['Tag_C_Locked'],
      trends: ['Tag_C_Locked'],
      alarms: ['Tag_C_Locked'],
      reports: ['Tag_C_Locked'],
      'tag-list': ['Tag_C_Locked'],
      scheduler: ['Tag_B_Setpt'],
    },
    issuedBy: 'NGX Lead Engineer',
    note: 'Client PO #901 Phase-2 Unlock',
    applyLocally: false,
  });
  assert.equal(issueRes.status, 200, `Issue unlock key failed: ${issueRes.text}`);
  assert.equal(issueRes.json?.ok, true);
  assert.equal(issueRes.json?.appliedLocally, false);
  const unlockToken = issueRes.json?.token;
  const issuedGrantId = issueRes.json?.grant?.payload?.grantId;
  assert.ok(typeof unlockToken === 'string' && unlockToken.length > 40, 'Expected non-empty signed .ngxunlock token');
  assert.ok(issuedGrantId, 'Expected grantId in issued unlock payload');

  // 9b. Apply signed .ngxunlock token to ALREADY-RUNNING standalone runtime (:4896)
  //     DO NOT RESTART THE CLIENT SERVER AND DO NOT RE-CONNECT THE DEVICE!
  //     Create & log in as a real standalone Engineer account so immutable session actor = unlockActor!
  const unlockActor = 'site-commissioning-eng';
  const rtRolesRes = await apiJson(
    RUNTIME_BASE,
    'GET',
    `/api/modules/rbac-admin/roles?projectId=${encodeURIComponent(createdProjectId)}`
  );
  const engRole = (rtRolesRes.json?.items || []).find((r) => String(r.name || '').toLowerCase() === 'engineer');
  assert.ok(engRole, `Expected seeded Engineer role on standalone runtime: ${rtRolesRes.text}`);
  const engCreate = await apiJson(RUNTIME_BASE, 'POST', '/api/modules/rbac-admin/users', {
    projectId: createdProjectId,
    username: unlockActor,
    password: 'EngUser@2026!',
    roleId: engRole.id,
    active: true,
    features: ['real-time-overview', 'alarms', 'historian', 'trends', 'reports', 'event-log', 'tag-list', 'scheduler', 'communication'],
    devices: ['dev_plc_01'],
  });
  assert.equal(engCreate.status, 201, `Create standalone Engineer failed: ${engCreate.text}`);

  const savedAdminCookie = COOKIE_JAR.get(RUNTIME_BASE);
  const engLogin = await apiJson(RUNTIME_BASE, 'POST', '/api/modules/rbac-admin/auth/login', {
    projectId: createdProjectId,
    username: unlockActor,
    password: 'EngUser@2026!',
  });
  assert.equal(engLogin.status, 200, `Standalone Engineer login failed: ${engLogin.text}`);

  const applyRes = await apiJson(RUNTIME_BASE, 'POST', '/api/modules/entitlements/apply', {
    projectId: createdProjectId,
    token: unlockToken,
    actor: 'spoofed-should-be-ignored',
  });
  // Restore Admin cookie for subsequent full-suite assertions
  if (savedAdminCookie) COOKIE_JAR.set(RUNTIME_BASE, savedAdminCookie);
  assert.equal(applyRes.status, 200, `Apply .ngxunlock token failed: ${applyRes.text}`);
  assert.equal(applyRes.json?.ok, true);
  assert.equal(applyRes.json?.grantId, issuedGrantId);
  assert.ok(
    (applyRes.json?.newlyEnabledTags || []).includes('Tag_C_Locked'),
    `Expected Tag_C_Locked in newlyEnabledTags: ${applyRes.text}`
  );
  assert.ok(
    (applyRes.json?.newlyEnabledTags || []).includes('Tag_B_Setpt'),
    `Expected Tag_B_Setpt in newlyEnabledTags: ${applyRes.text}`
  );
  assert.equal(
    applyRes.json?.status?.tamperDetected,
    false,
    `Expected tamperDetected === false after authorized unlock reconciled access table: ${applyRes.text}`
  );

  // 9c. Duplicate replay of same .ngxunlock token -> 409 ALREADY_APPLIED
  const replayRes = await apiJson(RUNTIME_BASE, 'POST', '/api/modules/entitlements/apply', {
    projectId: createdProjectId,
    token: unlockToken,
    actor: unlockActor,
  });
  assert.equal(replayRes.status, 409, `Expected 409 on duplicate unlock replay, got ${replayRes.status}: ${replayRes.text}`);
  assert.equal(replayRes.json?.code, 'ALREADY_APPLIED', `Expected ALREADY_APPLIED, got ${replayRes.text}`);

  // 9d. Wait for next live poll cycle + Historian 1s flush on the SAME running runtime (:4896)
  let unlockedRto = null;
  const unlockPollDeadline = Date.now() + 8000;
  while (Date.now() < unlockPollDeadline) {
    await touchRuntimeLease();
    const snapTry = await apiJson(
      RUNTIME_BASE,
      'GET',
      `/api/modules/real-time-overview/snapshot?projectId=${encodeURIComponent(createdProjectId)}`
    );
    const items = snapTry.json?.tags?.items || [];
    const tagC = items.find((t) => t.tag === 'Tag_C_Locked');
    if (tagC?.quality === 'GOOD' && tagC?.value === 77) {
      unlockedRto = snapTry.json;
      break;
    }
    await sleep(250);
  }
  assert.ok(unlockedRto, 'Timed out waiting for zero-restart hot-unlocked Tag_C_Locked to report value=77 GOOD');

  // Give Historian 1s flush + Trends ring buffer ~2.2s to persist Tag_C_Locked rows cleanly
  await sleep(2200);
  await touchRuntimeLease();

  // --- Post-Unlock Assertions on SAME Running Client Server (:4896) ---
  // 1. real-time-overview: Tag_C_Locked === 77 GOOD (plus Tag_A_Temp & Tag_B_Setpt intact)
  const postRto = await apiJson(
    RUNTIME_BASE,
    'GET',
    `/api/modules/real-time-overview/snapshot?projectId=${encodeURIComponent(createdProjectId)}`
  );
  assert.equal(postRto.status, 200);
  const postRtoMap = new Map((postRto.json?.tags?.items || []).map((t) => [t.tag, t]));
  assert.equal(postRtoMap.get('Tag_A_Temp')?.value, 32);
  assert.equal(postRtoMap.get('Tag_A_Temp')?.quality, 'GOOD');
  assert.equal(postRtoMap.get('Tag_B_Setpt')?.value, 22);
  assert.equal(postRtoMap.get('Tag_B_Setpt')?.quality, 'GOOD');
  assert.equal(postRtoMap.get('Tag_C_Locked')?.value, 77, `Expected Tag_C_Locked === 77 after hot-unlock: ${postRto.text}`);
  assert.equal(postRtoMap.get('Tag_C_Locked')?.quality, 'GOOD', `Expected Tag_C_Locked quality === GOOD after hot-unlock: ${postRto.text}`);

  // 2. historian: Tag_C_Locked now has recorded rows AND previous Tag_A_Temp rows intact (zero data loss!)
  const postHistC = await apiJson(
    RUNTIME_BASE,
    'GET',
    `/api/modules/historian/samples?projectId=${encodeURIComponent(createdProjectId)}&tag=Tag_C_Locked&limit=100`
  );
  assert.equal(postHistC.status, 200, `Post-unlock historian Tag_C_Locked query failed: ${postHistC.text}`);
  const postHistCCount = Number(postHistC.json?.total || 0);
  assert.ok(postHistCCount >= 1, `Expected Tag_C_Locked historian rows >= 1 after hot-unlock, got ${postHistCCount}`);

  const postHistA = await apiJson(
    RUNTIME_BASE,
    'GET',
    `/api/modules/historian/samples?projectId=${encodeURIComponent(createdProjectId)}&tag=Tag_A_Temp&limit=100`
  );
  assert.equal(postHistA.status, 200);
  const postHistACount = Number(postHistA.json?.total || 0);
  assert.ok(
    postHistACount >= preUnlockTagAHistorianCount,
    `Historian lost Tag_A_Temp samples across unlock! before=${preUnlockTagAHistorianCount}, after=${postHistACount}`
  );

  // 3. trends: /series?tags=Tag_C_Locked returns live+historical points with value 77
  const postTrendsC = await apiJson(
    RUNTIME_BASE,
    'GET',
    `/api/modules/trends/series?projectId=${encodeURIComponent(createdProjectId)}&tags=Tag_C_Locked&range=1h`
  );
  assert.equal(postTrendsC.status, 200, `Post-unlock trends failed: ${postTrendsC.text}`);
  const trendSeriesC = (postTrendsC.json?.series || []).find((s) => s.tag === 'Tag_C_Locked');
  assert.ok(trendSeriesC, `Expected Tag_C_Locked series in post-unlock trends: ${postTrendsC.text}`);
  assert.ok((trendSeriesC.points || []).length >= 1, 'Expected >= 1 live+historical trend point for Tag_C_Locked');
  assert.equal(trendSeriesC.stats?.max, 77, `Expected Tag_C_Locked trend max === 77, got ${JSON.stringify(trendSeriesC.stats)}`);

  // 4. alarms: /tags now includes Tag_C_Locked
  const postAlarmsTags = await apiJson(
    RUNTIME_BASE,
    'GET',
    `/api/modules/alarms/tags?projectId=${encodeURIComponent(createdProjectId)}`
  );
  assert.equal(postAlarmsTags.status, 200, `Post-unlock alarms /tags failed: ${postAlarmsTags.text}`);
  assert.ok(
    (postAlarmsTags.json?.tags || []).some((t) => t.tag === 'Tag_C_Locked'),
    `Expected Tag_C_Locked in post-unlock alarms /tags: ${postAlarmsTags.text}`
  );

  // 5. reports: /overview & /download?format=xlsx now include Tag_C_Locked
  const postReportsOv = await apiJson(
    RUNTIME_BASE,
    'GET',
    `/api/modules/reports/overview?projectId=${encodeURIComponent(createdProjectId)}`
  );
  assert.equal(postReportsOv.status, 200, `Post-unlock reports /overview failed: ${postReportsOv.text}`);
  assert.ok(
    (postReportsOv.json?.availableTags || []).includes('Tag_C_Locked'),
    `Expected Tag_C_Locked in post-unlock reports /overview availableTags: ${postReportsOv.text}`
  );
  assert.ok(
    (postReportsOv.json?.tagMetrics || []).some((m) => m.tag === 'Tag_C_Locked'),
    `Expected Tag_C_Locked in post-unlock reports /overview tagMetrics: ${postReportsOv.text}`
  );

  const postReportsXlsx = await apiBuffer(
    RUNTIME_BASE,
    'GET',
    `/api/modules/reports/download?projectId=${encodeURIComponent(createdProjectId)}&format=xlsx`
  );
  assert.equal(postReportsXlsx.status, 200, `Post-unlock reports XLSX failed with status ${postReportsXlsx.status}`);
  assert.equal(postReportsXlsx.buffer[0], 0x50);
  assert.equal(postReportsXlsx.buffer[1], 0x4b);
  assert.equal(postReportsXlsx.buffer[2], 0x03);
  assert.equal(postReportsXlsx.buffer[3], 0x04);
  xlsxInspectDir = path.join(os.tmpdir(), `merge-e2e-xlsx-${Date.now()}`);
  extractZipBuffer(postReportsXlsx.buffer, xlsxInspectDir);
  const xlsxXmlContents = walkFilesRecursively(xlsxInspectDir)
    .filter((f) => f.endsWith('.xml'))
    .map((f) => readFileSync(f, 'utf8'))
    .join('\n');
  assert.ok(
    xlsxXmlContents.includes('Tag_C_Locked'),
    'Post-unlock reports .xlsx XML payload must contain Tag_C_Locked'
  );

  // 6. tag-list: /tags now includes Tag_C_Locked
  const postTagList = await apiJson(
    RUNTIME_BASE,
    'GET',
    `/api/modules/tag-list/tags?projectId=${encodeURIComponent(createdProjectId)}`
  );
  assert.equal(postTagList.status, 200, `Post-unlock tag-list /tags failed: ${postTagList.text}`);
  assert.ok(
    (postTagList.json?.items || []).some((t) => t.tag === 'Tag_C_Locked'),
    `Expected Tag_C_Locked in post-unlock tag-list /tags: ${postTagList.text}`
  );

  // 7. scheduler: /writable-tags now includes Tag_B_Setpt
  const postSchedTags = await apiJson(
    RUNTIME_BASE,
    'GET',
    `/api/modules/scheduler/writable-tags?projectId=${encodeURIComponent(createdProjectId)}`
  );
  assert.equal(postSchedTags.status, 200, `Post-unlock scheduler /writable-tags failed: ${postSchedTags.text}`);
  assert.ok(
    (postSchedTags.json?.tags || []).some((t) => t.tag === 'Tag_B_Setpt'),
    `Expected Tag_B_Setpt in post-unlock scheduler /writable-tags: ${postSchedTags.text}`
  );

  // 8. event-log: /events?category=ENTITLEMENT recorded immutable ENTITLEMENT_UNLOCK event with grantId & actor
  const postEvLog = await apiJson(
    RUNTIME_BASE,
    'GET',
    `/api/modules/event-log/events?projectId=${encodeURIComponent(createdProjectId)}&category=ENTITLEMENT&limit=50`
  );
  assert.equal(postEvLog.status, 200, `Post-unlock event-log query failed: ${postEvLog.text}`);
  const unlockAuditEvent = (postEvLog.json?.items || []).find(
    (e) =>
      e.category === 'ENTITLEMENT' &&
      e.action === 'ENTITLEMENT_UNLOCK' &&
      (e.target === issuedGrantId || e.metadata?.grantId === issuedGrantId) &&
      e.actor === unlockActor
  );
  assert.ok(
    unlockAuditEvent,
    `Expected immutable ENTITLEMENT_UNLOCK event for grantId=${issuedGrantId} & actor=${unlockActor}: ${postEvLog.text}`
  );

  pass(
    'Live ZERO-RESTART hot-unlock verified across ALL 8 modules + duplicate replay blocked (409 ALREADY_APPLIED)',
    `Tag_C_Locked=77 GOOD (historian=${postHistCCount} rows, Tag_A_Temp preserved=${postHistACount} rows), scheduler unlocked Tag_B_Setpt, XLSX + ENTITLEMENT_UNLOCK audit verified`
  );

  // =========================================================================
  // CHECK 10: Clean Shutdown & Spotless Cleanup
  // =========================================================================
  const delRes = await apiJson(BUILDER_BASE, 'DELETE', `/api/projects/${encodeURIComponent(createdProjectId)}`);
  assert.equal(delRes.status, 200, `Cleanup project delete failed: ${delRes.text}`);
  createdProjectId = null;
  pass('Temporary test project deleted cleanly from ngx-projects.sqlite');

  console.log(`\nALL ENTITLEMENT SECURITY, TAMPER, ISOLATION & ZERO-RESTART HOT-UNLOCK E2E CHECKS PASSED (${passedChecks}/${passedChecks})!`);
} catch (err) {
  console.error('\nENTITLEMENTS E2E VERIFICATION FAILED:', err);
  if (builderStderr) console.error('\n--- Builder server.mjs stderr ---\n', builderStderr);
  if (runtimeStderr) console.error('\n--- Standalone runtime-server.mjs stderr ---\n', runtimeStderr);
  process.exitCode = 1;
} finally {
  // Best-effort cleanup of temporary project if test aborted mid-run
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

  if (xlsxInspectDir && existsSync(xlsxInspectDir)) {
    try { rmSync(xlsxInspectDir, { recursive: true, force: true }); } catch {}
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
