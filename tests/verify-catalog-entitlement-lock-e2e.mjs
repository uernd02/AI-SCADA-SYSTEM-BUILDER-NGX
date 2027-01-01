// Comprehensive E2E Verification Suite for Ed25519 Catalog-Tag Lock, Anti-Bypass, Engineer Commissioning & Hot-Unlock
// Verifies:
//   1. Main Builder C6 RBAC: non-admin Builder user gets 403 on /api/feature-builder/entitlements/issue, /build, /export-zip
//   2. Real SQLite Device Catalog profile (multi-register Modbus device): select ONLY 1 register, leave remaining catalog registers locked
//   3. Mother Mode C backend exposes unselected catalog points in lockedCatalogPoints; exportRunnableZip auto-signs ephemeral base grant WITHOUT mutating Builder DB (H2)
//   4. Standalone Runtime profile-points returns real HEX/wire addresses + locked: true on unselected catalog points
//   5. Anti-Bypass Suite (Admin & Operator): save-device locked point -> 403, /communication/settings locked tag -> 403, /profile-import -> 403,
//      2-step delete-then-rebind -> 403 TAG_BINDING_LOCKED (C2), access/scale tamper -> 403 TAG_BINDING_LOCKED (C7),
//      /diagnose read bypass -> 403 (C1), Operator /entitlements/apply -> 403, Operator /status strips grants (HIGH-1)
//   6. Legitimate Engineer on-site commissioning: Engineer updates device connection settings (pollMs) via /save-device -> 200 OK (CRITICAL-1)
//   7. Mother issues signed Ed25519 catalog unlock key (with signed tagMappings); tampered tagMappings.address -> 403 INVALID_SIGNATURE;
//      Standalone Engineer applies key with ZERO restart -> locked catalog register flips Active & streams real Modbus TCP value GOOD!
//   8. Standalone Server RESTART persistence: unlocked catalog register survives restart cleanly with zero DB corruption!
//   9. Live SQLite grant-wipe defense (C4): deleting ngx_entitlement_grants rows fails CLOSED (enforced=true, tamperDetected=true, 0 tags)!

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, rmSync, rmdirSync, symlinkSync, unlinkSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { extractZipBuffer } from '../modules/_core/zipBuilder.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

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

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForHealth(url, timeoutMs = 25000, getLogs = () => '') {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {}
    await sleep(200);
  }
  throw new Error(`Server at ${url} did not become healthy.\n${getLogs()}`);
}

function extractCookie(headers, name) {
  const list = typeof headers.getSetCookie === 'function'
    ? headers.getSetCookie()
    : [headers.get('set-cookie')].filter(Boolean);
  for (const raw of list) {
    const pair = String(raw || '').split(';')[0].trim();
    if (pair.startsWith(`${name}=`)) return pair;
  }
  return '';
}

async function httpJson(base, method, route, { body, cookie } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(`${base}${route}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, ok: res.ok, headers: res.headers, json, text };
}

async function httpBuffer(base, method, route, { body, cookie } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(`${base}${route}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const ab = await res.arrayBuffer();
  return { status: res.status, ok: res.ok, headers: res.headers, buffer: Buffer.from(ab) };
}

async function stopChild(child) {
  if (!child || child.exitCode !== null || child.killed) return;
  await new Promise((resolve) => {
    const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} resolve(); }, 4000);
    child.once('exit', () => { clearTimeout(t); resolve(); });
    try { child.kill(); } catch { clearTimeout(t); resolve(); }
  });
}

// Generic Modbus TCP responder answering FC03/FC04 for ANY 16-bit address (returns deterministic non-zero value = 100 + (addr % 500))
function startUniversalModbusTcpResponder() {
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
        if ((fc === 3 || fc === 4) && frameLen >= 12) {
          const start = chunk.readUInt16BE(offset + 8);
          const qty = Math.min(125, chunk.readUInt16BE(offset + 10));
          const byteCount = qty * 2;
          const resp = Buffer.alloc(9 + byteCount);
          resp.writeUInt16BE(txId, 0);
          resp.writeUInt16BE(protoId, 2);
          resp.writeUInt16BE(3 + byteCount, 4);
          resp.writeUInt8(unitId, 6);
          resp.writeUInt8(fc, 7);
          resp.writeUInt8(byteCount, 8);
          for (let i = 0; i < qty; i++) {
            resp.writeUInt16BE(100 + ((start + i) % 500), 9 + i * 2);
          }
          socket.write(resp);
        } else if (fc === 6 && frameLen >= 12) {
          socket.write(chunk.subarray(offset, offset + 12));
        }
        offset += frameLen;
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

let passed = 0;
function pass(label, detail = '') {
  passed += 1;
  console.log(`[PASS #${String(passed).padStart(2, '0')}] ${label}${detail ? ` — ${detail}` : ''}`);
}

const builderPort = await getFreePort();
const runtimePort = await getFreePort();
const BUILDER = `http://127.0.0.1:${builderPort}`;
const RUNTIME = `http://127.0.0.1:${runtimePort}`;

let builderProc = null;
let runtimeProc = null;
let modbus = null;
let builderLogs = '';
let runtimeLogs = '';
let adminCookie = '';
let createdProjectId = null;
let createdNonAdminUserId = null;
let extractDir = null;

try {
  modbus = await startUniversalModbusTcpResponder();

  builderProc = spawn(process.execPath, ['server.mjs'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(builderPort), HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  builderProc.stdout.on('data', (d) => { builderLogs += d.toString(); });
  builderProc.stderr.on('data', (d) => { builderLogs += d.toString(); });
  await waitForHealth(`${BUILDER}/health`, 25000, () => builderLogs);

  const loginRes = await httpJson(BUILDER, 'POST', '/api/builder-auth/login', {
    body: { username: 'admin', password: 'NGXAdmin@123' },
  });
  assert.equal(loginRes.status, 200);
  adminCookie = extractCookie(loginRes.headers, 'ngx_builder_session');
  assert.ok(adminCookie);
  pass('Builder server booted & Admin authenticated');

  // ==================== CHECK 1: C6 Builder Key-Minting RBAC ====================
  const bRoles = await httpJson(BUILDER, 'GET', '/api/builder-auth/roles', { cookie: adminCookie });
  const nonAdminRole = (bRoles.json.items || []).find((r) => !r.is_admin);
  assert.ok(nonAdminRole, 'Expected non-admin role in builder-auth');
  const suffix = Date.now().toString(36);
  const nonAdminName = `viewer_c6_${suffix}`;
  const nonAdminPass = 'ViewerC6@2026!';
  const createNonAdmin = await httpJson(BUILDER, 'POST', '/api/builder-auth/users', {
    cookie: adminCookie,
    body: { username: nonAdminName, password: nonAdminPass, roleId: nonAdminRole.id, active: true, features: ['overview'] },
  });
  assert.equal(createNonAdmin.status, 201);
  createdNonAdminUserId = createNonAdmin.json.user.id;

  const nonAdminLogin = await httpJson(BUILDER, 'POST', '/api/builder-auth/login', {
    body: { username: nonAdminName, password: nonAdminPass },
  });
  assert.equal(nonAdminLogin.status, 200);
  const nonAdminCookie = extractCookie(nonAdminLogin.headers, 'ngx_builder_session');

  for (const [ep, body] of [
    ['/api/feature-builder/entitlements/issue', { projectId: 'any', features: {} }],
    ['/api/feature-builder/build', { projectId: 'any', config: {} }],
    ['/api/feature-builder/export-zip', { projectId: 'any' }],
    ['/api/modules/entitlements/apply', { projectId: 'any', token: 'abc' }],
  ]) {
    const r = await httpJson(BUILDER, 'POST', ep, { cookie: nonAdminCookie, body });
    assert.equal(r.status, 403, `C6 FAILED: non-admin POST ${ep} returned ${r.status}: ${r.text}`);
  }
  pass('C6 Builder RBAC verified', 'Non-admin user blocked (403) on entitlements/issue, build, export-zip, entitlements/apply');

  // ==================== CHECK 2: Real SQLite Catalog Device with 1 Selected + Remaining Locked ====================
  const catOv = await httpJson(BUILDER, 'GET', '/api/v1/catalog/overview', { cookie: adminCookie });
  assert.equal(catOv.status, 200);
  const profiles = (catOv.json?.entries || catOv.json?.profiles || []).filter(
    (p) => /modbus/i.test(String(p.protocolName || p.protocolCode || '')) && Number(p.pointCount || 0) >= 4
  );
  let chosenProfile = null;
  let chosenPoints = [];
  for (const p of profiles) {
    const pid = p.profileId ?? p.id;
    if (!pid) continue;
    const det = await httpJson(BUILDER, 'GET', `/api/v1/catalog/profile/${encodeURIComponent(pid)}`, { cookie: adminCookie });
    const pts = (det.json?.points || []).filter((pt) => pt.modbus && pt.modbus.wireAddress !== null && pt.modbus.wireAddress !== undefined && Number.isFinite(Number(pt.modbus.wireAddress)));
    if (pts.length >= 4) {
      chosenProfile = { id: pid, detail: det.json };
      chosenPoints = pts;
      break;
    }
  }
  assert.ok(chosenProfile && chosenPoints.length >= 4, 'Expected real Modbus catalog profile with >= 4 registers');

  const projRes = await httpJson(BUILDER, 'POST', '/api/projects', {
    cookie: adminCookie,
    body: { name: `Catalog-Lock-E2E-${suffix}`, type: 'Industrial' },
  });
  assert.equal(projRes.status, 201);
  createdProjectId = projRes.json.project.id;
  const encPid = encodeURIComponent(createdProjectId);

  const devId = 'dev_meter_cat_01';
  const selectedPoint = chosenPoints[0];
  const lockedPoint1 = chosenPoints[1];
  const lockedPoint2 = chosenPoints[2];

  const saveDev = await httpJson(BUILDER, 'POST', `/api/projects/${encPid}/save-device`, {
    cookie: adminCookie,
    body: {
      device: {
        id: devId,
        name: 'DMeter-01',
        protocol: 'modbus-tcp',
        host: '127.0.0.1',
        port: modbus.port,
        unitId: 1,
        pollMs: 250,
        timeoutMs: 2000,
        staleMs: 6000,
        profileId: chosenProfile.id,
        enabled: true,
      },
      selectedPoints: [{ pointId: selectedPoint.id }],
      replaceDeviceMappings: true,
    },
  });
  assert.equal(saveDev.status, 200, `Save catalog device failed: ${saveDev.text}`);
  assert.equal(saveDev.json.config.mappings.length, 1, 'Expected ONLY 1 selected catalog tag saved');
  const licensedTag = saveDev.json.config.mappings[0].tag;
  const licensedMapping = saveDev.json.config.mappings[0];

  // Build project WITHOUT explicit enforceFeatureTags (tests H2 automatic ephemeral base grant on export!)
  const buildRes = await httpJson(BUILDER, 'POST', '/api/feature-builder/build', {
    cookie: adminCookie,
    body: {
      projectId: createdProjectId,
      config: {
        preset: 'full-scada',
        modules: {
          'real-time-overview': true, alarms: true, historian: true, trends: true,
          reports: true, 'event-log': true, 'tag-list': true, scheduler: true,
        },
      },
      note: 'Catalog lock test build',
      actor: 'admin',
    },
  });
  assert.equal(buildRes.status, 200, `Feature build failed: ${buildRes.text}`);

  const planRes = await httpJson(BUILDER, 'GET', `/api/feature-builder/plan?projectId=${encPid}`, { cookie: adminCookie });
  assert.equal(planRes.status, 200);
  const lockedCatalog = planRes.json.lockedCatalogPoints || [];
  assert.ok(lockedCatalog.length >= 3, `Expected >= 3 lockedCatalogPoints, got ${lockedCatalog.length}`);
  assert.ok(lockedCatalog.some((p) => String(p.pointId) === String(lockedPoint1.id)), 'Expected lockedPoint1 in lockedCatalogPoints');
  assert.ok(!lockedCatalog.some((p) => String(p.pointId) === String(selectedPoint.id)), 'Selected point must NOT appear in lockedCatalogPoints');
  pass('Real SQLite Catalog device saved (1 selected tag) & Mother lockedCatalogPoints verified', `profile=${chosenProfile.id}, licensed=${licensedTag}, lockedCount=${lockedCatalog.length}`);

  // ==================== CHECK 3: H2 Non-Destructive Export ZIP Auto-Enforces Entitlement ====================
  const preExportEnt = await httpJson(BUILDER, 'GET', `/api/feature-builder/entitlements/status?projectId=${encPid}`, { cookie: adminCookie });
  assert.equal(preExportEnt.json.enforced, false, 'Builder project should still be unenforced before export');

  const zipRes = await httpBuffer(BUILDER, 'POST', '/api/feature-builder/export-zip', {
    cookie: adminCookie,
    body: { projectId: createdProjectId, exportMode: 'standard' },
  });
  assert.equal(zipRes.status, 200, `Export ZIP failed: ${zipRes.status}`);

  // H2: Builder DB must NOT have been mutated by export!
  const postExportEnt = await httpJson(BUILDER, 'GET', `/api/feature-builder/entitlements/status?projectId=${encPid}`, { cookie: adminCookie });
  assert.equal(postExportEnt.json.enforced, false, 'H2 FAILED: exportRunnableZip mutated Builder SQLite entitlement DB!');

  extractDir = path.join(os.tmpdir(), `merge-catlock-e2e-${Date.now()}`);
  extractZipBuffer(zipRes.buffer, extractDir);
  symlinkSync(path.join(ROOT, 'node_modules'), path.join(extractDir, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');

  const startStandalone = async () => {
    const proc = spawn(process.execPath, ['server/runtime-server.mjs'], {
      cwd: extractDir,
      env: { ...process.env, PORT: String(runtimePort) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    proc.stdout.on('data', (d) => { runtimeLogs += d.toString(); });
    proc.stderr.on('data', (d) => { runtimeLogs += d.toString(); });
    await waitForHealth(`${RUNTIME}/api/health`, 25000, () => runtimeLogs);
    return proc;
  };

  runtimeProc = await startStandalone();
  const rtAdmLogin = await httpJson(RUNTIME, 'POST', '/api/modules/rbac-admin/auth/login', {
    body: { projectId: createdProjectId, username: 'admin', password: 'NGXAdmin@123' },
  });
  assert.equal(rtAdmLogin.status, 200);
  const rtAdminCookie = extractCookie(rtAdmLogin.headers, 'ngx_project_session');
  pass('H2 Non-destructive ZIP export & Standalone boot verified', 'Builder DB untouched; Standalone booted with auto-enforced Ed25519 base grant');

  // ==================== CHECK 4: Standalone profile-points Locked Metadata + Real Addresses ====================
  const ppRes = await httpJson(RUNTIME, 'GET', `/api/projects/${encPid}/profile-points?profileId=${chosenProfile.id}&deviceId=${devId}`, { cookie: rtAdminCookie });
  assert.equal(ppRes.status, 200, `profile-points failed: ${ppRes.text}`);
  assert.equal(ppRes.json.enforced, true, 'Standalone profile-points must report enforced=true');
  const ppSel = (ppRes.json.points || []).find((p) => String(p.pointId) === String(selectedPoint.id));
  const ppLock1 = (ppRes.json.points || []).find((p) => String(p.pointId) === String(lockedPoint1.id));
  assert.ok(ppSel && ppSel.entitled === true && ppSel.locked === false, `Selected point must be entitled: ${JSON.stringify(ppSel)}`);
  assert.ok(ppLock1 && ppLock1.entitled === false && ppLock1.locked === true, `Unselected point must be locked: ${JSON.stringify(ppLock1)}`);
  assert.ok(ppLock1.hexAddress || ppLock1.displayAddress, `Expected real register address, got: ${JSON.stringify(ppLock1)}`);
  pass('Standalone profile-points verified', `enforced=true, selected=entitled, lockedPoint1=locked (${ppLock1.displayAddress || ppLock1.hexAddress})`);

  // ==================== CHECK 5: Create Engineer & Operator + Full Anti-Bypass Attack Suite ====================
  const rtRoles = await httpJson(RUNTIME, 'GET', `/api/modules/rbac-admin/roles?projectId=${encPid}`, { cookie: rtAdminCookie });
  const engRole = (rtRoles.json.items || []).find((r) => String(r.name).toLowerCase() === 'engineer');
  const opRole = (rtRoles.json.items || []).find((r) => String(r.name).toLowerCase() === 'operator');
  assert.ok(engRole && opRole);

  await httpJson(RUNTIME, 'POST', '/api/modules/rbac-admin/users', {
    cookie: rtAdminCookie,
    body: {
      projectId: createdProjectId, username: 'eng_site', password: 'EngSite@2026!', roleId: engRole.id, active: true,
      features: ['real-time-overview', 'historian', 'trends', 'tag-list', 'communication'],
      devices: [devId],
    },
  });
  await httpJson(RUNTIME, 'POST', '/api/modules/rbac-admin/users', {
    cookie: rtAdminCookie,
    body: {
      projectId: createdProjectId, username: 'op_site', password: 'OpSite@2026!', roleId: opRole.id, active: true,
      features: ['real-time-overview', 'communication'],
      devices: [devId],
    },
  });

  const engLogin = await httpJson(RUNTIME, 'POST', '/api/modules/rbac-admin/auth/login', {
    body: { projectId: createdProjectId, username: 'eng_site', password: 'EngSite@2026!' },
  });
  assert.equal(engLogin.status, 200);
  const rtEngCookie = extractCookie(engLogin.headers, 'ngx_project_session');

  const opLogin = await httpJson(RUNTIME, 'POST', '/api/modules/rbac-admin/auth/login', {
    body: { projectId: createdProjectId, username: 'op_site', password: 'OpSite@2026!' },
  });
  assert.equal(opLogin.status, 200);
  const rtOpCookie = extractCookie(opLogin.headers, 'ngx_project_session');

  // Attack A: Admin tries ticking locked catalog point via /save-device -> 403 TAG_ENTITLEMENT_REQUIRED
  const atkSaveDev = await httpJson(RUNTIME, 'POST', `/api/projects/${encPid}/save-device`, {
    cookie: rtAdminCookie,
    body: {
      device: { id: devId, name: 'DMeter-01', protocol: 'modbus-tcp', host: '127.0.0.1', port: modbus.port, unitId: 1, profileId: chosenProfile.id },
      selectedPoints: [{ pointId: selectedPoint.id }, { pointId: lockedPoint1.id }],
      replaceDeviceMappings: true,
    },
  });
  assert.equal(atkSaveDev.status, 403, `Attack A (save-device locked point) MUST be 403, got ${atkSaveDev.status}: ${atkSaveDev.text}`);
  assert.equal(atkSaveDev.json?.code, 'TAG_ENTITLEMENT_REQUIRED');

  // Attack B: Admin tries /communication/settings injecting locked tag -> 403 TAG_ENTITLEMENT_REQUIRED
  const curComm = await httpJson(RUNTIME, 'GET', `/api/communication/settings?scope=ai-proj:${encPid}`, { cookie: rtAdminCookie });
  const atkSettings = await httpJson(RUNTIME, 'POST', `/api/communication/settings?scope=ai-proj:${encPid}`, {
    cookie: rtAdminCookie,
    body: {
      scope: `ai-proj:${createdProjectId}`,
      config: {
        version: 1,
        devices: curComm.json.config.devices,
        mappings: [...curComm.json.config.mappings, { ...licensedMapping, id: 'map_evil', tag: 'DMeter_01.EVIL_TAG', address: Number(lockedPoint1.modbus.wireAddress) }],
      },
    },
  });
  assert.equal(atkSettings.status, 403, `Attack B (settings locked tag) MUST be 403, got ${atkSettings.status}: ${atkSettings.text}`);
  assert.equal(atkSettings.json?.code, 'TAG_ENTITLEMENT_REQUIRED');

  // Attack C: Admin tries /communication/profile-import -> 403 TAG_ENTITLEMENT_REQUIRED
  const atkImport = await httpJson(RUNTIME, 'POST', '/api/communication/profile-import', {
    cookie: rtAdminCookie,
    body: { scope: `ai-proj:${createdProjectId}`, deviceId: devId, profileId: chosenProfile.id },
  });
  assert.equal(atkImport.status, 403, `Attack C (profile-import) MUST be 403, got ${atkImport.status}: ${atkImport.text}`);

  // Attack D (C2): Two-step delete-then-rebind (repoint licensedTag to lockedPoint1's address!) -> 403 TAG_BINDING_LOCKED
  const atkStep1 = await httpJson(RUNTIME, 'POST', `/api/communication/settings?scope=ai-proj:${encPid}`, {
    cookie: rtAdminCookie,
    body: { scope: `ai-proj:${createdProjectId}`, config: { version: 1, devices: curComm.json.config.devices, mappings: [] } },
  });
  const atkStep2 = await httpJson(RUNTIME, 'POST', `/api/communication/settings?scope=ai-proj:${encPid}`, {
    cookie: rtAdminCookie,
    body: {
      scope: `ai-proj:${createdProjectId}`,
      config: {
        version: 1,
        devices: curComm.json.config.devices,
        mappings: [{ ...licensedMapping, address: Number(lockedPoint1.modbus.wireAddress) + 99 }],
      },
    },
  });
  assert.equal(atkStep2.status, 403, `Attack D (C2 2-step rebind) MUST be 403, got ${atkStep2.status}: ${atkStep2.text}`);
  assert.equal(atkStep2.json?.code, 'TAG_BINDING_LOCKED');

  // Restore original licensed mapping if step1 emptied it
  if (atkStep1.status === 200) {
    const restore = await httpJson(RUNTIME, 'POST', `/api/communication/settings?scope=ai-proj:${encPid}`, {
      cookie: rtAdminCookie,
      body: { scope: `ai-proj:${createdProjectId}`, config: curComm.json.config },
    });
    assert.equal(restore.status, 200);
  }

  // Attack E (C7): Mutate scale & access on licensedTag -> 403 TAG_BINDING_LOCKED
  const atkScale = await httpJson(RUNTIME, 'POST', `/api/communication/settings?scope=ai-proj:${encPid}`, {
    cookie: rtAdminCookie,
    body: {
      scope: `ai-proj:${createdProjectId}`,
      config: {
        version: 1,
        devices: curComm.json.config.devices,
        mappings: [{ ...licensedMapping, scale: 0.0001, access: 'read-write' }],
      },
    },
  });
  assert.equal(atkScale.status, 403, `Attack E (C7 scale/access tamper) MUST be 403, got ${atkScale.status}: ${atkScale.text}`);
  assert.equal(atkScale.json?.code, 'TAG_BINDING_LOCKED');

  // Attack F (C1): /communication/diagnose test:'read' with forged mappingId -> 403
  const atkDiag = await httpJson(RUNTIME, 'POST', '/api/communication/diagnose', {
    cookie: rtAdminCookie,
    body: { test: 'read', deviceId: devId, mappingId: 'nonexistent_locked_map' },
  });
  assert.equal(atkDiag.status, 403, `Attack F (C1 diagnose read bypass) MUST be 403, got ${atkDiag.status}: ${atkDiag.text}`);

  // Attack G (HIGH-1 & Engineer-only RBAC): Operator /apply -> 403; Operator /status strips grants!
  const opApply = await httpJson(RUNTIME, 'POST', '/api/modules/entitlements/apply', {
    cookie: rtOpCookie,
    body: { projectId: createdProjectId, token: 'fake' },
  });
  assert.equal(opApply.status, 403, `Operator /entitlements/apply MUST be 403, got ${opApply.status}`);
  const opStatus = await httpJson(RUNTIME, 'GET', `/api/modules/entitlements/status?projectId=${encPid}`, { cookie: rtOpCookie });
  assert.equal(opStatus.status, 200);
  assert.deepEqual(opStatus.json.grants, [], 'HIGH-1: Operator /entitlements/status must strip grants audit metadata');
  pass('Full Anti-Bypass Attack Suite verified', 'save-device, settings, profile-import, C2 2-step rebind, C7 scale/access tamper, C1 diagnose read, Operator apply/status ALL blocked');

  // ==================== CHECK 6: CRITICAL-1 Engineer On-Site Connection Save + Live Connect ====================
  const engSaveConn = await httpJson(RUNTIME, 'POST', `/api/projects/${encPid}/save-device`, {
    cookie: rtEngCookie,
    body: {
      device: {
        ...curComm.json.config.devices[0],
        pollMs: 250,
        timeoutMs: 2200,
      },
      replaceDeviceMappings: false,
    },
  });
  assert.equal(engSaveConn.status, 200, `CRITICAL-1 FAILED: Engineer Save Connection Settings returned ${engSaveConn.status}: ${engSaveConn.text}`);

  const lease = 'catlock-live-lease';
  const cfgSess = await httpJson(RUNTIME, 'POST', '/api/communication/configure', {
    cookie: rtEngCookie,
    body: { scope: `ai-proj:${createdProjectId}`, lease },
  });
  assert.equal(cfgSess.status, 200);
  const sessId = cfgSess.json.sessionId;
  const connRes = await httpJson(RUNTIME, 'POST', '/api/communication/connect', {
    cookie: rtEngCookie,
    body: { sessionId: sessId, lease, deviceId: devId },
  });
  assert.equal(connRes.status, 200);

  // Wait until pre-unlock licensedTag streams GOOD live telemetry (proves real Modbus TCP connection is ONLINE!)
  let preUnlockGood = false;
  let lastPreStatus = null;
  const preDeadline = Date.now() + 8000;
  while (Date.now() < preDeadline) {
    lastPreStatus = await httpJson(RUNTIME, 'GET', `/api/communication/status?id=${encodeURIComponent(sessId)}&lease=${encodeURIComponent(lease)}`, { cookie: rtEngCookie });
    const snap = await httpJson(RUNTIME, 'GET', `/api/modules/real-time-overview/snapshot?projectId=${encPid}`, { cookie: rtEngCookie });
    const hit = (snap.json?.tags?.items || []).find((t) => t.tag === licensedTag && t.quality === 'GOOD');
    if (hit) {
      preUnlockGood = true;
      break;
    }
    await sleep(200);
  }
  assert.ok(preUnlockGood, `Pre-unlock licensedTag ${licensedTag} did not reach GOOD. dev=${JSON.stringify(curComm.json.config.devices[0])} status=${JSON.stringify(lastPreStatus?.json)}`);
  pass('CRITICAL-1 Engineer on-site connection settings save & live connect verified', `${licensedTag} streaming GOOD`);

  // ==================== CHECK 7: Mother Signs Catalog Unlock Key -> Tamper Fails -> Engineer Applies Zero-Restart ====================
  const issueRes = await httpJson(BUILDER, 'POST', '/api/feature-builder/entitlements/issue', {
    cookie: adminCookie,
    body: {
      projectId: createdProjectId,
      catalogPoints: [
        {
          deviceId: devId,
          pointId: lockedPoint1.id,
          features: ['real-time-overview', 'historian', 'trends', 'tag-list'],
        },
      ],
      issuedBy: 'Mother Admin',
      note: 'Unlock catalog register #2',
      applyLocally: false,
    },
  });
  assert.equal(issueRes.status, 200, `Mother catalog unlock issue failed: ${issueRes.text}`);
  assert.equal(issueRes.json.grant.payload.tagMappings?.length, 1, 'Expected 1 signed tagMapping in Ed25519 payload');
  const unlockedTagName = issueRes.json.grant.payload.tagMappings[0].tag;

  // Tamper test on tagMappings[0].address -> MUST fail 403 INVALID_SIGNATURE!
  const tamperedGrant = structuredClone(issueRes.json.grant);
  tamperedGrant.payload.tagMappings[0].address = Number(lockedPoint2.modbus.wireAddress) + 77;
  const tamperApply = await httpJson(RUNTIME, 'POST', '/api/modules/entitlements/apply', {
    cookie: rtEngCookie,
    body: { projectId: createdProjectId, grant: tamperedGrant },
  });
  assert.equal(tamperApply.status, 403, `Tampered tagMappings address MUST return 403, got ${tamperApply.status}`);
  assert.equal(tamperApply.json?.code, 'INVALID_SIGNATURE');

  // Real Engineer applies real Mother-signed token (ZERO restart!)
  const engApply = await httpJson(RUNTIME, 'POST', '/api/modules/entitlements/apply', {
    cookie: rtEngCookie,
    body: { projectId: createdProjectId, token: issueRes.json.token },
  });
  assert.equal(engApply.status, 200, `Engineer apply catalog unlock key failed: ${engApply.text}`);
  assert.ok((engApply.json.newlyEnabledTags || []).includes(unlockedTagName));

  // Verify profile-points flipped immediately to entitled: true, locked: false!
  const ppAfter = await httpJson(RUNTIME, 'GET', `/api/projects/${encPid}/profile-points?profileId=${chosenProfile.id}&deviceId=${devId}`, { cookie: rtEngCookie });
  const ppUnlocked = (ppAfter.json.points || []).find((p) => String(p.pointId) === String(lockedPoint1.id));
  assert.ok(ppUnlocked && ppUnlocked.entitled === true && ppUnlocked.locked === false && ppUnlocked.alreadySaved === true, `Unlocked point must be active: ${JSON.stringify(ppUnlocked)}`);

  // Poll until newly unlocked catalog register streams real GOOD Modbus TCP value on SAME running server!
  let liveGotUnlocked = false;
  let lastSnap = null;
  let lastCommStatus = null;
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    lastCommStatus = await httpJson(RUNTIME, 'GET', `/api/communication/status?id=${encodeURIComponent(sessId)}&lease=${encodeURIComponent(lease)}`, { cookie: rtEngCookie });
    lastSnap = await httpJson(RUNTIME, 'GET', `/api/modules/real-time-overview/snapshot?projectId=${encPid}`, { cookie: rtEngCookie });
    const items = lastSnap.json?.tags?.items || [];
    const hit = items.find((t) => t.tag === unlockedTagName && t.quality === 'GOOD');
    if (hit) {
      liveGotUnlocked = true;
      break;
    }
    await sleep(250);
  }
  assert.ok(liveGotUnlocked, `Timed out waiting for newly unlocked catalog tag ${unlockedTagName} to stream GOOD live values with zero restart.\ncommStatus=${JSON.stringify(lastCommStatus?.json)}\nrtoSnap=${JSON.stringify(lastSnap?.json?.tags?.items)}`);
  pass('Mother Ed25519 catalog key -> Tamper rejected 403 -> Engineer zero-restart live unlock verified', `unlocked=${unlockedTagName} streaming GOOD!`);

  // ==================== CHECK 8: Standalone Server RESTART Persistence ====================
  await stopChild(runtimeProc);
  runtimeProc = await startStandalone();

  const engLogin2 = await httpJson(RUNTIME, 'POST', '/api/modules/rbac-admin/auth/login', {
    body: { projectId: createdProjectId, username: 'eng_site', password: 'EngSite@2026!' },
  });
  assert.equal(engLogin2.status, 200);
  const rtEngCookie2 = extractCookie(engLogin2.headers, 'ngx_project_session');

  const ppRestart = await httpJson(RUNTIME, 'GET', `/api/projects/${encPid}/profile-points?profileId=${chosenProfile.id}&deviceId=${devId}`, { cookie: rtEngCookie2 });
  const ppUnlockedRestart = (ppRestart.json.points || []).find((p) => String(p.pointId) === String(lockedPoint1.id));
  assert.ok(ppUnlockedRestart?.entitled === true && ppUnlockedRestart?.locked === false && ppUnlockedRestart?.alreadySaved === true, 'Unlocked catalog tag MUST persist across server restart!');
  const entAfterRestart = await httpJson(RUNTIME, 'GET', `/api/modules/entitlements/status?projectId=${encPid}`, { cookie: rtEngCookie2 });
  assert.equal(entAfterRestart.json.tamperDetected, false);
  assert.ok((entAfterRestart.json.entitledTags || []).includes(unlockedTagName));
  pass('Standalone server RESTART persistence verified', `${unlockedTagName} persisted cleanly with tamperDetected=false`);

  // ==================== CHECK 9: C4 Live SQLite Grant-Wipe Fails CLOSED ====================
  const rtDbPath = path.join(extractDir, 'data', 'runtime.sqlite');
  const rtDb = new DatabaseSync(rtDbPath);
  rtDb.exec('DELETE FROM ngx_entitlement_grants; DELETE FROM ngx_feature_tag_access;');
  rtDb.close();

  const wipedStatus = await httpJson(RUNTIME, 'GET', `/api/modules/entitlements/status?projectId=${encPid}`, { cookie: rtEngCookie2 });
  assert.equal(wipedStatus.status, 200);
  assert.equal(wipedStatus.json.enforced, true, 'C4 FAILED: Wiping SQLite grants flipped enforced to false!');
  assert.equal(wipedStatus.json.tamperDetected, true, 'C4 FAILED: Wiping SQLite grants did not flag tamperDetected=true!');
  const wipedSnap = await httpJson(RUNTIME, 'GET', `/api/modules/real-time-overview/snapshot?projectId=${encPid}`, { cookie: rtEngCookie2 });
  assert.equal((wipedSnap.json?.tags?.items || []).length, 0, 'C4 FAILED: Wiped standalone DB must fail closed with 0 allowed tags!');
  pass('C4 Live SQLite Grant-Wipe Fail-Closed defense verified', 'enforced=true, tamperDetected=true, 0 tags leaked');

  console.log(`\nALL CATALOG ENTITLEMENT LOCK & ANTI-BYPASS E2E CHECKS PASSED (${passed}/${passed})!`);
} catch (err) {
  console.error('\nCATALOG ENTITLEMENT LOCK E2E FAILED:', err);
  if (builderLogs) console.error('--- Builder logs ---\n', builderLogs.slice(-2000));
  if (runtimeLogs) console.error('--- Runtime logs ---\n', runtimeLogs.slice(-2000));
  process.exitCode = 1;
} finally {
  if (adminCookie && builderProc && builderProc.exitCode === null) {
    if (createdProjectId) {
      await httpJson(BUILDER, 'DELETE', `/api/projects/${encodeURIComponent(createdProjectId)}`, { cookie: adminCookie }).catch(() => {});
    }
    if (createdNonAdminUserId) {
      await httpJson(BUILDER, 'DELETE', `/api/builder-auth/users/${encodeURIComponent(createdNonAdminUserId)}`, { cookie: adminCookie }).catch(() => {});
    }
  }
  await stopChild(runtimeProc);
  await stopChild(builderProc);
  if (modbus?.server) { try { modbus.server.close(); } catch {} }
  if (extractDir && existsSync(extractDir)) {
    const nmLink = path.join(extractDir, 'node_modules');
    if (existsSync(nmLink)) {
      try {
        if (process.platform === 'win32') rmdirSync(nmLink);
        else unlinkSync(nmLink);
      } catch {
        try { unlinkSync(nmLink); } catch {}
      }
    }
    try { rmSync(extractDir, { recursive: true, force: true }); } catch {}
  }
}
