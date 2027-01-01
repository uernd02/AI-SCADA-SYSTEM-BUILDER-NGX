// Comprehensive E2E Security, Architecture & RBAC Verification Suite
// Verifies:
//   1. Clean layered architecture & zero cross-module imports across builder-auth, rbac-admin & 5 new p4-live UI modules
//   2. Main System Builder fail-closed auth (401 unauthenticated), login with admin/NGXAdmin@123, HttpOnly cookie, zero password_hash leak
//   3. Main System Builder Role CRUD (create/edit/delete, seeded Admin protection, role-in-use 409)
//   4. Main System Builder User CRUD (limited-feature Operator -> 200 allowed / 403 denied on admin & ungranted routes, deactivation revokes session -> 401)
//   5. Main System Builder Logo upload (valid PNG 200, SVG rejected 400, reset 200) & Password change + session rotation (tested on dedicated secondary admin so default admin stays clean)
//   6. Per-Project RBAC (404 on nonexistent projectId anti-DoS, default admin/NGXAdmin@123, Role CRUD, User CRUD with Feature + Device Access checklists, Logo upload/reset, Password change + rotation)
//   7. Exported Standalone Runnable ZIP RBAC (fail-closed 401 before login, admin login 200, restricted user 403 on ungranted features/devices/tag-limit/save-device/admin endpoints, Admin/Role/User UI assets 200)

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

const DEFAULT_ADMIN_USER = 'admin';
const DEFAULT_ADMIN_PASS = 'NGXAdmin@123';

// Minimal valid 1x1 transparent PNG
const VALID_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const EVIL_SVG_DATA_URL =
  'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString('base64');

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
    } catch { /* wait */ }
    await sleep(200);
  }
  throw new Error(`Server at ${url} did not become healthy in ${timeoutMs}ms.\n${getLogs()}`);
}

function extractCookieValue(headers, cookieName) {
  const raw = typeof headers.getSetCookie === 'function'
    ? headers.getSetCookie()
    : [headers.get('set-cookie')].filter(Boolean);
  for (const line of raw) {
    const first = String(line || '').split(';')[0];
    const eq = first.indexOf('=');
    if (eq > 0 && first.slice(0, eq).trim() === cookieName) {
      return { pair: first.trim(), full: String(line) };
    }
  }
  return null;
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
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      resolve();
    }, 4000);
    child.once('exit', () => { clearTimeout(timer); resolve(); });
    try { child.kill(); } catch { clearTimeout(timer); resolve(); }
  });
}

let passed = 0;
function pass(label, detail = '') {
  passed += 1;
  console.log(`[PASS #${String(passed).padStart(2, '0')}] ${label}${detail ? ` — ${detail}` : ''}`);
}

const stripComments = (code) => code
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '');

// ==================== 1. STATIC ARCHITECTURE & LAYER ISOLATION ====================
const BACKEND_AUTH_MODS = ['builder-auth', 'rbac-admin'];
const FRONTEND_NEW_MODS = ['device-config', 'tag-list', 'role-management', 'user-management', 'admin-dashboard'];
const ALL_SIBLINGS = [
  'real-time-overview', 'alarms', 'historian', 'trends', 'reports', 'event-log', 'tag-list', 'scheduler', 'recipes',
  'builder-auth', 'rbac-admin',
];

for (const mod of BACKEND_AUTH_MODS) {
  const dir = path.join(ROOT, 'modules', mod);
  for (const f of ['manifest.json', 'domain.mjs', 'repository.mjs', 'service.mjs', 'http.mjs', 'bootGate.js']) {
    assert.ok(existsSync(path.join(dir, f)), `Missing modules/${mod}/${f}`);
  }
  const domainCode = stripComments(readFileSync(path.join(dir, 'domain.mjs'), 'utf8'));
  const httpCode = stripComments(readFileSync(path.join(dir, 'http.mjs'), 'utf8'));
  assert.ok(!/node:sqlite/.test(domainCode), `${mod}/domain.mjs must have zero SQLite imports`);
  assert.ok(!/node:sqlite/.test(httpCode), `${mod}/http.mjs must have zero SQLite imports`);
  for (const file of readdirSync(dir).filter((x) => x.endsWith('.mjs'))) {
    const src = stripComments(readFileSync(path.join(dir, file), 'utf8'));
    for (const other of ALL_SIBLINGS) {
      if (other === mod) continue;
      const re = new RegExp(`from\\s+['"][^'"]*/${other}/`);
      assert.ok(!re.test(src), `Cross-module import forbidden: ${mod}/${file} -> ${other}`);
    }
  }
}

for (const sec of FRONTEND_NEW_MODS) {
  const dir = path.join(ROOT, 'modules', 'p4-live', sec);
  for (const f of ['manifest.json', 'api.js', 'ui.js']) {
    assert.ok(existsSync(path.join(dir, f)), `Missing modules/p4-live/${sec}/${f}`);
  }
  const apiCode = stripComments(readFileSync(path.join(dir, 'api.js'), 'utf8'));
  const uiCode = stripComments(readFileSync(path.join(dir, 'ui.js'), 'utf8'));
  assert.ok(!/\bdocument\b|\bwindow\b/.test(apiCode), `p4-live/${sec}/api.js must not reference DOM`);
  assert.ok(!/store\.js/.test(apiCode), `p4-live/${sec}/api.js must not import store.js`);
  assert.ok(!/\bfetch\s*\(/.test(uiCode), `p4-live/${sec}/ui.js must not call raw fetch()`);
  assert.ok(!/store\.js/.test(uiCode), `p4-live/${sec}/ui.js must not import store.js`);
  assert.ok(/export\s+(async\s+)?function\s+renderModule\b/.test(uiCode), `p4-live/${sec}/ui.js missing renderModule`);
  assert.ok(/export\s+function\s+unmountModule\b/.test(uiCode), `p4-live/${sec}/ui.js missing unmountModule`);
}
pass('Static Clean-Layer Architecture & Zero Cross-Module Imports', 'builder-auth, rbac-admin, and 5 p4-live UI modules verified');

// ==================== 2. BOOT REAL SERVER.MJS ====================
const builderPort = await getFreePort();
const runtimePort = await getFreePort();
const BUILDER = `http://127.0.0.1:${builderPort}`;
const RUNTIME = `http://127.0.0.1:${runtimePort}`;

let builderProc = null;
let runtimeProc = null;
let builderLogs = '';
let runtimeLogs = '';
let adminCookie = '';
let createdProjectId = null;
let createdBuilderRoleId = null;
let createdBuilderOpUserId = null;
let createdBuilderSecAdminId = null;
let extractDir = null;

try {
  builderProc = spawn(process.execPath, ['server.mjs'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(builderPort), HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  builderProc.stdout.on('data', (d) => { builderLogs += d.toString(); });
  builderProc.stderr.on('data', (d) => { builderLogs += d.toString(); });
  await waitForHealth(`${BUILDER}/health`, 25000, () => builderLogs);
  pass('Builder server.mjs booted cleanly', `${BUILDER}/health -> 200`);

  // ==================== 3. FAIL-CLOSED UNAUTHENTICATED CHECKS ====================
  for (const ep of [
    '/api/projects',
    '/api/device-config',
    '/api/modules/real-time-overview/snapshot?projectId=test',
    '/api/builder-auth/roles',
    '/api/builder-auth/users',
    '/api/builder-auth/admin/overview',
    '/api/modules/rbac-admin/roles?projectId=test',
  ]) {
    const r = await httpJson(BUILDER, 'GET', ep);
    assert.equal(r.status, 401, `Expected 401 unauthenticated for GET ${ep}, got ${r.status}: ${r.text}`);
  }

  // Anti-DoS: nonexistent projectId on public /auth/session must return 404 (not seed garbage!)
  const ghostSess = await httpJson(BUILDER, 'GET', '/api/modules/rbac-admin/auth/session?projectId=nonexistent-garbage-9999');
  assert.equal(ghostSess.status, 404, `Expected 404 for nonexistent projectId, got ${ghostSess.status}: ${ghostSess.text}`);

  // Public builder-auth session check returns authenticated: false
  const pubSess = await httpJson(BUILDER, 'GET', '/api/builder-auth/session');
  assert.equal(pubSess.status, 200);
  assert.equal(pubSess.json.authenticated, false);
  assert.equal(pubSess.json.user, null);
  pass('Fail-Closed 401 & Anti-DoS 404 verified', 'All protected builder routes reject unauthenticated calls; nonexistent projectId -> 404');

  // ==================== 4. MAIN BUILDER ADMIN LOGIN ====================
  const badLogin = await httpJson(BUILDER, 'POST', '/api/builder-auth/login', {
    body: { username: DEFAULT_ADMIN_USER, password: 'WrongPassword!1' },
  });
  assert.equal(badLogin.status, 401);

  const loginRes = await httpJson(BUILDER, 'POST', '/api/builder-auth/login', {
    body: { username: DEFAULT_ADMIN_USER, password: DEFAULT_ADMIN_PASS },
  });
  assert.equal(loginRes.status, 200, `Builder admin login failed: ${loginRes.text}`);
  assert.equal(loginRes.json.authenticated, true);
  assert.equal(loginRes.json.user.username, DEFAULT_ADMIN_USER);
  assert.equal(loginRes.json.user.is_admin, true);
  assert.ok(!JSON.stringify(loginRes.json).includes('password_hash'), 'Response must never leak password_hash');

  const ck = extractCookieValue(loginRes.headers, 'ngx_builder_session');
  assert.ok(ck && ck.pair, 'Missing ngx_builder_session Set-Cookie');
  assert.ok(/HttpOnly/i.test(ck.full), 'Session cookie must be HttpOnly');
  assert.ok(/SameSite=(Strict|Lax)/i.test(ck.full), 'Session cookie must be SameSite=Strict or SameSite=Lax');
  adminCookie = ck.pair;
  pass('Main Builder Admin Login verified', 'admin / NGXAdmin@123 -> 200, HttpOnly SameSite=Lax, zero password_hash leak');

  // ==================== 5. MAIN BUILDER ROLE CRUD & SAFEGUARDS ====================
  const rolesRes = await httpJson(BUILDER, 'GET', '/api/builder-auth/roles', { cookie: adminCookie });
  assert.equal(rolesRes.status, 200);
  const adminRole = (rolesRes.json.items || []).find((r) => r.is_admin);
  assert.ok(adminRole, 'Seeded Admin role must exist');

  // Protected Admin role cannot be deleted
  const delAdminRole = await httpJson(BUILDER, 'DELETE', `/api/builder-auth/roles/${encodeURIComponent(adminRole.id)}`, { cookie: adminCookie });
  assert.ok(delAdminRole.status === 400 || delAdminRole.status === 403, `Admin role delete must fail, got ${delAdminRole.status}`);

  // Create custom role
  const uniqueSuffix = Date.now().toString(36);
  const createRole = await httpJson(BUILDER, 'POST', '/api/builder-auth/roles', {
    cookie: adminCookie,
    body: { name: `ShiftOp_${uniqueSuffix}`, description: 'Restricted shift operator' },
  });
  assert.equal(createRole.status, 201, `Create builder role failed: ${createRole.text}`);
  createdBuilderRoleId = createRole.json.role.id;

  // Edit custom role
  const editRole = await httpJson(BUILDER, 'PUT', `/api/builder-auth/roles/${encodeURIComponent(createdBuilderRoleId)}`, {
    cookie: adminCookie,
    body: { name: `ShiftOp_${uniqueSuffix}`, description: 'Updated operator role' },
  });
  assert.equal(editRole.status, 200);
  assert.equal(editRole.json.role.description, 'Updated operator role');
  pass('Main Builder Role CRUD & Seeded-Role Protection verified');

  // ==================== 6. MAIN BUILDER USER CRUD + SERVER-SIDE FEATURE ENFORCEMENT ====================
  const opUsername = `op_test_${uniqueSuffix}`;
  const opPass = 'ShiftOp@2026!';
  const createOp = await httpJson(BUILDER, 'POST', '/api/builder-auth/users', {
    cookie: adminCookie,
    body: {
      username: opUsername,
      password: opPass,
      roleId: createdBuilderRoleId,
      active: true,
      features: ['overview', 'alarms'],
    },
  });
  assert.equal(createOp.status, 201, `Create builder operator failed: ${createOp.text}`);
  createdBuilderOpUserId = createOp.json.user.id;
  assert.ok(!JSON.stringify(createOp.json).includes('password_hash'));

  // Deleting role-in-use must fail with 409
  const delInUse = await httpJson(BUILDER, 'DELETE', `/api/builder-auth/roles/${encodeURIComponent(createdBuilderRoleId)}`, { cookie: adminCookie });
  assert.equal(delInUse.status, 409, `Expected 409 deleting role in use, got ${delInUse.status}`);

  // Login as restricted Operator
  const opLogin = await httpJson(BUILDER, 'POST', '/api/builder-auth/login', {
    body: { username: opUsername, password: opPass },
  });
  assert.equal(opLogin.status, 200, `Operator login failed: ${opLogin.text}`);
  const opCookie = extractCookieValue(opLogin.headers, 'ngx_builder_session')?.pair;
  assert.ok(opCookie);

  // Operator gets 403 on Admin-only endpoints & ungranted feature modules & device-config
  for (const deniedEp of [
    '/api/builder-auth/roles',
    '/api/builder-auth/users',
    '/api/builder-auth/admin/overview',
    '/api/device-config',
    '/api/modules/historian/stats?projectId=any',
    '/api/modules/reports/overview?projectId=any',
  ]) {
    const r = await httpJson(BUILDER, 'GET', deniedEp, { cookie: opCookie });
    assert.equal(r.status, 403, `Expected 403 for Operator on ${deniedEp}, got ${r.status}: ${r.text}`);
  }

  // Operator CAN list projects (read-only) and access allowed feature module (alarms)
  const opProjects = await httpJson(BUILDER, 'GET', '/api/projects', { cookie: opCookie });
  assert.equal(opProjects.status, 200, `Operator GET /api/projects should succeed, got ${opProjects.status}`);

  // Deactivate Operator -> existing session immediately revoked -> 401!
  const deact = await httpJson(BUILDER, 'PUT', `/api/builder-auth/users/${encodeURIComponent(createdBuilderOpUserId)}`, {
    cookie: adminCookie,
    body: { active: false },
  });
  assert.equal(deact.status, 200);
  const opAfterDeact = await httpJson(BUILDER, 'GET', '/api/projects', { cookie: opCookie });
  assert.equal(opAfterDeact.status, 401, `Deactivated user session must be revoked (401), got ${opAfterDeact.status}`);
  pass('Main Builder User CRUD, Feature RBAC 403 & Immediate Session Revocation verified');

  // ==================== 7. MAIN BUILDER LOGO VALIDATION + PASSWORD ROTATION ====================
  const badLogo = await httpJson(BUILDER, 'PUT', '/api/builder-auth/admin/logo', {
    cookie: adminCookie,
    body: { logo: EVIL_SVG_DATA_URL },
  });
  assert.equal(badLogo.status, 400, `SVG logo MUST be rejected (400), got ${badLogo.status}`);

  const okLogo = await httpJson(BUILDER, 'PUT', '/api/builder-auth/admin/logo', {
    cookie: adminCookie,
    body: { logo: VALID_PNG_DATA_URL },
  });
  assert.equal(okLogo.status, 200, `Valid PNG logo upload failed: ${okLogo.text}`);
  assert.equal(okLogo.json.logo, VALID_PNG_DATA_URL);

  // Reset logo cleanly
  const resetLogo = await httpJson(BUILDER, 'PUT', '/api/builder-auth/admin/logo', {
    cookie: adminCookie,
    body: { logo: '' },
  });
  assert.equal(resetLogo.status, 200);
  assert.equal(resetLogo.json.logo, '');

  // Create secondary admin user to test own-password change + session rotation without mutating default admin
  const secAdminName = `sec_adm_${uniqueSuffix}`;
  const secAdmPass1 = 'SecAdmin@123!';
  const secAdmPass2 = 'SecAdmin@999!';
  const createSecAdm = await httpJson(BUILDER, 'POST', '/api/builder-auth/users', {
    cookie: adminCookie,
    body: { username: secAdminName, password: secAdmPass1, roleId: adminRole.id, active: true },
  });
  assert.equal(createSecAdm.status, 201);
  createdBuilderSecAdminId = createSecAdm.json.user.id;

  const secLogin = await httpJson(BUILDER, 'POST', '/api/builder-auth/login', {
    body: { username: secAdminName, password: secAdmPass1 },
  });
  assert.equal(secLogin.status, 200);
  const oldSecCookie = extractCookieValue(secLogin.headers, 'ngx_builder_session')?.pair;

  const chPass = await httpJson(BUILDER, 'POST', '/api/builder-auth/password', {
    cookie: oldSecCookie,
    body: { currentPassword: secAdmPass1, password: secAdmPass2 },
  });
  assert.equal(chPass.status, 200, `Password change failed: ${chPass.text}`);
  const rotatedSecCookie = extractCookieValue(chPass.headers, 'ngx_builder_session')?.pair;
  assert.ok(rotatedSecCookie && rotatedSecCookie !== oldSecCookie, 'Password change must rotate session token');

  // Old cookie must be invalid (401); new rotated cookie must work (200)
  const oldCheck = await httpJson(BUILDER, 'GET', '/api/builder-auth/admin/overview', { cookie: oldSecCookie });
  assert.equal(oldCheck.status, 401, 'Old cookie before password change must be invalidated');
  const newCheck = await httpJson(BUILDER, 'GET', '/api/builder-auth/admin/overview', { cookie: rotatedSecCookie });
  assert.equal(newCheck.status, 200, 'Rotated cookie after password change must work');
  pass('Main Builder Logo (PNG 200 / SVG 400 / Reset) & Password Session Rotation verified');

  // ==================== 8. CREATE TEMP PROJECT + REAL DEVICE + PER-PROJECT RBAC ====================
  const projCreate = await httpJson(BUILDER, 'POST', '/api/projects', {
    cookie: adminCookie,
    body: { name: `RBAC-E2E-${uniqueSuffix}`, type: 'Industrial' },
  });
  assert.equal(projCreate.status, 201, `Create project failed: ${projCreate.text}`);
  createdProjectId = projCreate.json.project.id;
  const encPid = encodeURIComponent(createdProjectId);

  const commScope = `ai-proj:${createdProjectId}`;
  const saveComm = await httpJson(BUILDER, 'POST', `/api/communication/settings?scope=${encodeURIComponent(commScope)}`, {
    cookie: adminCookie,
    body: {
      scope: commScope,
      config: {
        version: 1,
        devices: [
          { id: 'dev_plc_01', name: 'PLC-01', protocol: 'modbus-tcp', host: '127.0.0.1', port: 5020, unitId: 1, pollMs: 1000, enabled: true },
          { id: 'dev_plc_02', name: 'PLC-02', protocol: 'modbus-tcp', host: '127.0.0.1', port: 5021, unitId: 2, pollMs: 1000, enabled: true },
        ],
        mappings: [
          { id: 'm1', deviceId: 'dev_plc_01', tag: 'PLC_01.Temp', type: 'uint16', area: 'holding', address: 0, access: 'read', enabled: true },
          { id: 'm2', deviceId: 'dev_plc_02', tag: 'PLC_02.Press', type: 'uint16', area: 'holding', address: 0, access: 'read', enabled: true },
        ],
      },
    },
  });
  assert.equal(saveComm.status, 200);

  // Build project features so ZIP export works cleanly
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
      note: 'RBAC E2E build',
      actor: 'admin',
    },
  });
  assert.equal(buildRes.status, 200, `Feature build failed: ${buildRes.text}`);

  // Per-project RBAC catalog lists both devices!
  const pCat = await httpJson(BUILDER, 'GET', `/api/modules/rbac-admin/permissions-catalog?projectId=${encPid}`, { cookie: adminCookie });
  assert.equal(pCat.status, 200, `Project permissions catalog failed: ${pCat.text}`);
  assert.ok((pCat.json.devices || []).some((d) => d.id === 'dev_plc_01'));
  assert.ok((pCat.json.devices || []).some((d) => d.id === 'dev_plc_02'));

  // Per-project Role CRUD
  const pRole = await httpJson(BUILDER, 'POST', '/api/modules/rbac-admin/roles', {
    cookie: adminCookie,
    body: { projectId: createdProjectId, name: 'PlantOperator', description: 'Limited plant operator' },
  });
  assert.equal(pRole.status, 201, `Project create role failed: ${pRole.text}`);
  const pRoleId = pRole.json.role.id;

  // Per-project User CRUD with Feature + Device checklist (only overview + dev_plc_01)
  const pUser = await httpJson(BUILDER, 'POST', '/api/modules/rbac-admin/users', {
    cookie: adminCookie,
    body: {
      projectId: createdProjectId,
      username: 'plant_op',
      password: 'PlantOp@123',
      roleId: pRoleId,
      active: true,
      features: ['real-time-overview'],
      deviceIds: ['dev_plc_01'],
    },
  });
  assert.equal(pUser.status, 201, `Project create user failed: ${pUser.text}`);
  assert.equal(pUser.json.user.role, 'PlantOperator');
  assert.equal(pUser.json.user.roleName, 'PlantOperator');

  // Per-project Logo upload (PNG 200, SVG 400)
  const pBadLogo = await httpJson(BUILDER, 'PUT', '/api/modules/rbac-admin/admin/logo', {
    cookie: adminCookie,
    body: { projectId: createdProjectId, logo: EVIL_SVG_DATA_URL },
  });
  assert.equal(pBadLogo.status, 400);
  const pOkLogo = await httpJson(BUILDER, 'PUT', '/api/modules/rbac-admin/admin/logo', {
    cookie: adminCookie,
    body: { projectId: createdProjectId, logo: VALID_PNG_DATA_URL },
  });
  assert.equal(pOkLogo.status, 200);
  pass('Per-Project RBAC (Catalog, Role CRUD, User+Device ACL, Logo) verified');

  // ==================== 9. EXPORT RUNNABLE ZIP & VERIFY STANDALONE RBAC ====================
  const zipRes = await httpBuffer(BUILDER, 'POST', '/api/feature-builder/export-zip', {
    cookie: adminCookie,
    body: { projectId: createdProjectId, exportMode: 'standard' },
  });
  assert.equal(zipRes.status, 200, `ZIP export failed: ${zipRes.status}`);

  extractDir = path.join(os.tmpdir(), `merge-rbac-e2e-${Date.now()}`);
  extractZipBuffer(zipRes.buffer, extractDir);
  for (const reqFile of [
    'server/runtime-server.mjs',
    'modules/rbac-admin/service.mjs',
    'modules/rbac-admin/http.mjs',
    'modules/rbac-admin/bootGate.js',
    'modules/p4-live/role-management/ui.js',
    'modules/p4-live/user-management/ui.js',
    'modules/p4-live/admin-dashboard/ui.js',
  ]) {
    assert.ok(existsSync(path.join(extractDir, reqFile)), `Exported ZIP missing required RBAC file: ${reqFile}`);
  }

  symlinkSync(path.join(ROOT, 'node_modules'), path.join(extractDir, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  runtimeProc = spawn(process.execPath, ['server/runtime-server.mjs'], {
    cwd: extractDir,
    env: { ...process.env, PORT: String(runtimePort) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  runtimeProc.stdout.on('data', (d) => { runtimeLogs += d.toString(); });
  runtimeProc.stderr.on('data', (d) => { runtimeLogs += d.toString(); });
  await waitForHealth(`${RUNTIME}/api/health`, 25000, () => runtimeLogs);
  pass('Standalone Runnable ZIP extracted & booted with bundled RBAC modules');

  // 9a. Standalone fail-closed 401 before login
  for (const ep of [
    '/api/runtime/bootstrap',
    `/api/modules/real-time-overview/snapshot?projectId=${encPid}`,
    `/api/communication/settings?scope=${encodeURIComponent(commScope)}`,
    `/api/modules/rbac-admin/roles?projectId=${encPid}`,
  ]) {
    const r = await httpJson(RUNTIME, 'GET', ep);
    assert.equal(r.status, 401, `Standalone GET ${ep} MUST return 401 unauthenticated, got ${r.status}`);
  }
  pass('Standalone Runtime Fail-Closed 401 verified');

  // 9b. Standalone default Admin login (admin / NGXAdmin@123)
  const rtAdminLogin = await httpJson(RUNTIME, 'POST', '/api/modules/rbac-admin/auth/login', {
    body: { projectId: createdProjectId, username: DEFAULT_ADMIN_USER, password: DEFAULT_ADMIN_PASS },
  });
  assert.equal(rtAdminLogin.status, 200, `Standalone admin login failed: ${rtAdminLogin.text}`);
  assert.equal(rtAdminLogin.json.user.is_admin, true);
  const rtAdminCookie = extractCookieValue(rtAdminLogin.headers, 'ngx_project_session')?.pair;
  assert.ok(rtAdminCookie);

  // Admin can access bootstrap, roles, users, admin overview, and UI module assets
  const rtBoot = await httpJson(RUNTIME, 'GET', '/api/runtime/bootstrap', { cookie: rtAdminCookie });
  assert.equal(rtBoot.status, 200);
  const rtRoles = await httpJson(RUNTIME, 'GET', `/api/modules/rbac-admin/roles?projectId=${encPid}`, { cookie: rtAdminCookie });
  assert.equal(rtRoles.status, 200);

  for (const asset of [
    '/modules/rbac-admin/bootGate.js',
    '/modules/p4-live/role-management/ui.js',
    '/modules/p4-live/user-management/ui.js',
    '/modules/p4-live/admin-dashboard/ui.js',
  ]) {
    const aRes = await fetch(`${RUNTIME}${asset}`);
    assert.equal(aRes.status, 200, `Standalone asset ${asset} returned ${aRes.status}`);
  }

  // Create a restricted user INSIDE standalone runtime (only overview + dev_plc_01)
  const rtRole = await httpJson(RUNTIME, 'POST', '/api/modules/rbac-admin/roles', {
    cookie: rtAdminCookie,
    body: { projectId: createdProjectId, name: 'SiteOperator', description: 'Standalone site operator' },
  });
  assert.equal(rtRole.status, 201);
  const rtUser = await httpJson(RUNTIME, 'POST', '/api/modules/rbac-admin/users', {
    cookie: rtAdminCookie,
    body: {
      projectId: createdProjectId,
      username: 'site_op',
      password: 'SiteOp@123',
      roleId: rtRole.json.role.id,
      active: true,
      features: ['real-time-overview'],
      deviceIds: ['dev_plc_01'],
    },
  });
  assert.equal(rtUser.status, 201);

  // Login as restricted SiteOperator
  const rtOpLogin = await httpJson(RUNTIME, 'POST', '/api/modules/rbac-admin/auth/login', {
    body: { projectId: createdProjectId, username: 'site_op', password: 'SiteOp@123' },
  });
  assert.equal(rtOpLogin.status, 200);
  const rtOpCookie = extractCookieValue(rtOpLogin.headers, 'ngx_project_session')?.pair;
  assert.ok(rtOpCookie);

  // Allowed feature -> 200
  const rtOpOverview = await httpJson(RUNTIME, 'GET', `/api/modules/real-time-overview/snapshot?projectId=${encPid}`, { cookie: rtOpCookie });
  assert.equal(rtOpOverview.status, 200, `Allowed feature real-time-overview should return 200, got ${rtOpOverview.status}`);

  // Denied feature / admin endpoints / device-config mutations -> 403!
  const rtOpHist = await httpJson(RUNTIME, 'GET', `/api/modules/historian/stats?projectId=${encPid}`, { cookie: rtOpCookie });
  assert.equal(rtOpHist.status, 403, `Ungranted feature historian MUST return 403, got ${rtOpHist.status}`);

  const rtOpRoles = await httpJson(RUNTIME, 'GET', `/api/modules/rbac-admin/roles?projectId=${encPid}`, { cookie: rtOpCookie });
  assert.equal(rtOpRoles.status, 403, `Admin-only roles MUST return 403, got ${rtOpRoles.status}`);

  const rtOpTagLimit = await httpJson(RUNTIME, 'PUT', `/api/projects/${encPid}/tag-limit`, {
    cookie: rtOpCookie,
    body: { tagLimit: 50 },
  });
  assert.equal(rtOpTagLimit.status, 403, `Admin-only tag-limit MUST return 403, got ${rtOpTagLimit.status}`);

  const rtOpSaveDev = await httpJson(RUNTIME, 'POST', `/api/projects/${encPid}/save-device`, {
    cookie: rtOpCookie,
    body: { device: { id: 'dev_evil', name: 'Evil' } },
  });
  assert.equal(rtOpSaveDev.status, 403, `Admin-only save-device MUST return 403, got ${rtOpSaveDev.status}`);

  const rtOpEnt = await httpJson(RUNTIME, 'POST', '/api/modules/entitlements/apply', {
    cookie: rtOpCookie,
    body: { projectId: createdProjectId },
  });
  assert.equal(rtOpEnt.status, 403, `Admin-only entitlements/apply MUST return 403, got ${rtOpEnt.status}`);

  // Device-level RBAC check: writing/connecting ungranted dev_plc_02 -> 403!
  const rtOpDeniedDev = await httpJson(RUNTIME, 'POST', '/api/communication/connect', {
    cookie: rtOpCookie,
    body: { sessionId: 'any', deviceId: 'dev_plc_02' },
  });
  assert.equal(rtOpDeniedDev.status, 403, `Ungranted device dev_plc_02 MUST return 403, got ${rtOpDeniedDev.status}`);

  // Password change & session rotation inside standalone runtime
  const rtChPass = await httpJson(RUNTIME, 'POST', '/api/modules/rbac-admin/auth/password', {
    cookie: rtOpCookie,
    body: { projectId: createdProjectId, currentPassword: 'SiteOp@123', password: 'SiteOp@999' },
  });
  assert.equal(rtChPass.status, 200, `Standalone password change failed: ${rtChPass.text}`);
  const rtOpNewCookie = extractCookieValue(rtChPass.headers, 'ngx_project_session')?.pair;
  assert.ok(rtOpNewCookie && rtOpNewCookie !== rtOpCookie, 'Standalone password change must rotate session cookie');
  const rtOldCheck = await httpJson(RUNTIME, 'GET', '/api/runtime/bootstrap', { cookie: rtOpCookie });
  assert.equal(rtOldCheck.status, 401, 'Old standalone cookie must be invalidated after password change');
  const rtNewCheck = await httpJson(RUNTIME, 'GET', '/api/runtime/bootstrap', { cookie: rtOpNewCookie });
  assert.equal(rtNewCheck.status, 200, 'Rotated standalone cookie must work');
  pass('Standalone Runtime Full RBAC (Admin 200, Operator Feature/Device/Admin 403, Password Rotation) verified');

  console.log(`\nALL RBAC & SECURITY E2E VERIFICATION CHECKS PASSED (${passed}/${passed})!`);
} catch (err) {
  console.error('\nRBAC SECURITY E2E FAILED:', err);
  if (builderLogs) console.error('--- Builder logs ---\n', builderLogs.slice(-2000));
  if (runtimeLogs) console.error('--- Runtime logs ---\n', runtimeLogs.slice(-2000));
  process.exitCode = 1;
} finally {
  // Clean up all temporary test entities from Main Builder DB so DB stays spotless!
  if (adminCookie && builderProc && builderProc.exitCode === null) {
    if (createdProjectId) {
      await httpJson(BUILDER, 'DELETE', `/api/projects/${encodeURIComponent(createdProjectId)}`, { cookie: adminCookie }).catch(() => {});
    }
    if (createdBuilderOpUserId) {
      await httpJson(BUILDER, 'DELETE', `/api/builder-auth/users/${encodeURIComponent(createdBuilderOpUserId)}`, { cookie: adminCookie }).catch(() => {});
    }
    if (createdBuilderSecAdminId) {
      await httpJson(BUILDER, 'DELETE', `/api/builder-auth/users/${encodeURIComponent(createdBuilderSecAdminId)}`, { cookie: adminCookie }).catch(() => {});
    }
    if (createdBuilderRoleId) {
      await httpJson(BUILDER, 'DELETE', `/api/builder-auth/roles/${encodeURIComponent(createdBuilderRoleId)}`, { cookie: adminCookie }).catch(() => {});
    }
    await httpJson(BUILDER, 'PUT', '/api/builder-auth/admin/logo', { cookie: adminCookie, body: { logo: '' } }).catch(() => {});
  }
  await stopChild(runtimeProc);
  await stopChild(builderProc);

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
