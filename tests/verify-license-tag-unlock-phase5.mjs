// Phase 5 Hardened E2E + Red-Team + Live Installer + Dynamic Tag Quota + Hot-Reload Verification Suite.
// Strictly verifies 100% DYNAMIC tag limits (NO fixed 340/360 constants!):
//   5.1 RBAC-Gated Unlock Tag Limit API (Admin/Engineer ONLY -> 403 Operator/Viewer; Offline Hybrid PQC; 409 ALREADY_USED w/ actor+timestamp; Standby LAN sync)
//   5.2 Append-Only Committed Tag Registry (`ngx_committed_tags` + DPAPI-HMAC + cryptographic verifiedTagQuota; blocks unselect/delete/register-swap 403; SQLite excess tags flagged & blocked across polling + ALL modules)
//   5.3 Multi-Device Draft Selection (dynamic split across Device 1 COM4 RTU + Device 2 TCP; cap enforcement; permanent commit confirmation; COM4/Modbus RTU session-safe hot-reload; additive SQLite schema)
//   5.4 Standalone Continue to Feature Builder (built-in features ONLY; existing assignments locked; new tags live in Historian, Alarms, Trends, Reports, Tag List, Scheduler, Recipes, Ask AI with ZERO restart)
//   + Governance untouched SHA-256 verification (exportRuntimeZip.mjs & package.json).

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { createSqliteLicenseRepository } from '../license-server/adapters/sqlite/sqliteRepository.mjs';
import { createLocalKeyVaultAdapter } from '../license-server/adapters/vault/localKeyVaultAdapter.mjs';
import { createLicenseAuthorityApp } from '../license-server/index.mjs';
import { buildRunnableProjectZip } from '../modules/_core/exportRuntimeZip.mjs';
import { createLicenseManagerModule } from '../modules/license-manager/index.mjs';
import {
  createRuntimeLicenseModule,
  PEER_SYNC_AUTH_HEADERS,
  signPeerLicenseSync,
} from '../modules/runtime-license/index.mjs';
import { loadNativeLicenseEnforcer } from '../packaging/hardened-installer/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

const ADMIN_API_TOKEN = `ngx_p5_admin_${randomBytes(24).toString('hex')}`;
const VAULT_PASSPHRASE = `ngx_p5_vault_${randomBytes(24).toString('hex')}`;
const KEY_PEPPER = `ngx_p5_pepper_${randomBytes(24).toString('hex')}`;
const CLUSTER_SECRET = `ngx_p5_cluster_secret_${randomBytes(16).toString('hex')}`;

let passed = 0;
let failed = 0;

async function runTest(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err?.stack || err}`);
  }
}

async function reqJson(baseUrl, method, pathname, { body = null, headers = {} } = {}) {
  const url = `${baseUrl}${pathname}`;
  const hdrs = { ...headers };
  let payload;
  if (body !== null && body !== undefined) {
    if (!hdrs['Content-Type']) hdrs['Content-Type'] = 'application/json';
    payload = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const res = await fetch(url, { method, headers: hdrs, body: payload });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, json, text };
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

async function waitForHealth(baseUrl, timeoutMs = 20000, childCtx = null) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (childCtx && childCtx.child.exitCode !== null) {
      throw new Error(`Runtime child exited early (code=${childCtx.child.exitCode}):\n${childCtx.logs.join('')}`);
    }
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return await res.json();
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  const extra = childCtx ? `\nChild logs:\n${childCtx.logs.join('')}` : '';
  throw new Error(`Timed out waiting for runtime server at ${baseUrl}${extra}`);
}

function startRuntimeChild(runtimeDir, port, extraEnv = {}) {
  const logs = [];
  const child = spawn(process.execPath, [path.join(runtimeDir, 'server', 'runtime-server.mjs')], {
    cwd: runtimeDir,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      NODE_PATH: path.join(REPO_ROOT, 'node_modules'),
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => logs.push(String(d)));
  child.stderr.on('data', (d) => logs.push(String(d)));
  return {
    child,
    logs,
    async stop() {
      if (child.exitCode !== null) return;
      child.kill('SIGTERM');
      await new Promise((resolve) => {
        const t = setTimeout(() => {
          try { child.kill('SIGKILL'); } catch {}
          resolve();
        }, 4000);
        child.once('exit', () => {
          clearTimeout(t);
          resolve();
        });
      });
    },
  };
}

function extractSessionCookie(headers) {
  const raw = headers.get('set-cookie') || '';
  const m = raw.match(/ngx_project_session=[^;]+/i);
  return m ? m[0] : '';
}

async function rbacLogin(baseUrl, projectId, username, password) {
  const res = await reqJson(baseUrl, 'POST', '/api/modules/rbac-admin/auth/login', {
    headers: { Origin: baseUrl, 'Sec-Fetch-Site': 'same-origin' },
    body: { projectId, username, password },
  });
  assert.equal(res.status, 200, `RBAC login failed for ${username}: ${res.text}`);
  const token = res.json?.token || '';
  const cookie = extractSessionCookie(res.headers);
  const authHeaders = {
    Origin: baseUrl,
    'Sec-Fetch-Site': 'same-origin',
    ...(token ? { 'X-Project-Session': token } : {}),
    ...(cookie ? { Cookie: cookie } : {}),
  };
  return { user: res.json.user, token, headers: authHeaders };
}

async function main() {
  console.log('\n=== Phase 5 Hardened E2E: Dynamic Tag Limit Unlock, Committed Tag Tamper Guard, Multi-Device Hot-Reload & Standalone Feature Builder ===\n');

  mkdirSync(path.join(REPO_ROOT, 'data'), { recursive: true });
  const tempRoot = mkdtempSync(path.join(REPO_ROOT, 'data', '.tmp-phase5-e2e-'));
  const lsDataDir = path.join(tempRoot, 'license-server');
  const motherDataDir = path.join(tempRoot, 'mother-data');
  const installDir = path.join(tempRoot, 'pc1-installed');

  // Strictly dynamic arbitrary values (NOT 340 / 360!)
  const DYNAMIC_BASE_QUOTA = 7;
  const DYNAMIC_UNLOCK_DELTA = 5;
  const DYNAMIC_NEW_QUOTA = DYNAMIC_BASE_QUOTA + DYNAMIC_UNLOCK_DELTA; // 12
  const DYNAMIC_DEV1_ADD = 3;
  const DYNAMIC_DEV2_ADD = 2;

  const uniqueSuffix = randomBytes(4).toString('hex');
  const PROJECT_ID = `dyn-plant-p5-${uniqueSuffix}`;
  const PROJECT_NAME = 'Dynamic Multi-Device Chiller SCADA';

  const enforcer = loadNativeLicenseEnforcer();
  const vaultsToClean = [];

  // 1. Start Central License Authority
  const authorityDbPath = path.join(lsDataDir, 'authority.sqlite');
  const keyVault = createLocalKeyVaultAdapter({
    vaultDir: path.join(lsDataDir, 'vault'),
    masterSecret: VAULT_PASSPHRASE,
    keyHashingPepper: KEY_PEPPER,
  });
  let licenseApp = null;
  const licenseServerPort = await getFreePort();
  let licenseServerUrl = `http://127.0.0.1:${licenseServerPort}`;

  const repo = createSqliteLicenseRepository({ dbPath: authorityDbPath });
  licenseApp = await createLicenseAuthorityApp({
    repository: repo,
    keyVault,
    adminApiToken: ADMIN_API_TOKEN,
    logger: { error: () => {}, warn: () => {}, log: () => {} },
  });
  const lsAddr = await licenseApp.listen(licenseServerPort, '127.0.0.1');
  licenseServerUrl = `http://127.0.0.1:${lsAddr.port}`;

  // 2. Start Mother System License Manager using REAL untouched `exportRuntimeZip.mjs`!
  const fakeProject = {
    id: PROJECT_ID,
    name: PROJECT_NAME,
    type: 'industrial',
    designMode: 'modular',
    tagLimit: DYNAMIC_BASE_QUOTA,
  };

  const initialDevices = [
    {
      id: 'dev-com4-rtu',
      name: 'VFD Line 1 (COM4 RTU)',
      protocol: 'modbus-rtu',
      serialPath: 'COM4',
      baudRate: 9600,
      parity: 'none',
      dataBits: 8,
      stopBits: 1,
      unitId: 1,
      enabled: true,
    },
    {
      id: 'dev-tcp-2',
      name: 'Chiller PLC 2 (Modbus TCP)',
      protocol: 'modbus-tcp',
      host: '127.0.0.1',
      port: 1502,
      unitId: 2,
      enabled: true,
    },
  ];

  // 7 initial tags = DYNAMIC_BASE_QUOTA (4 on dev-com4-rtu, 3 on dev-tcp-2)
  const initialMappings = [
    { id: 'm1', deviceId: 'dev-com4-rtu', tag: 'RTU1.Freq', area: 'holding', address: 0, type: 'uint16', unit: 'Hz', access: 'read', enabled: true },
    { id: 'm2', deviceId: 'dev-com4-rtu', tag: 'RTU1.Current', area: 'holding', address: 1, type: 'uint16', unit: 'A', access: 'read', enabled: true },
    { id: 'm3', deviceId: 'dev-com4-rtu', tag: 'RTU1.Voltage', area: 'holding', address: 2, type: 'uint16', unit: 'V', access: 'read', enabled: true },
    { id: 'm4', deviceId: 'dev-com4-rtu', tag: 'RTU1.SpeedSP', area: 'holding', address: 3, type: 'uint16', unit: 'RPM', access: 'read-write', writeEnabled: true, writeFunctionCode: 6, writeMin: 0, writeMax: 3000, enabled: true },
    { id: 'm5', deviceId: 'dev-tcp-2', tag: 'CH2.SupplyTemp', area: 'holding', address: 10, type: 'float32', unit: 'C', access: 'read', enabled: true },
    { id: 'm6', deviceId: 'dev-tcp-2', tag: 'CH2.ReturnTemp', area: 'holding', address: 12, type: 'float32', unit: 'C', access: 'read', enabled: true },
    { id: 'm7', deviceId: 'dev-tcp-2', tag: 'CH2.Setpoint', area: 'holding', address: 14, type: 'float32', unit: 'C', access: 'read-write', writeEnabled: true, writeFunctionCode: 16, writeMin: 4, writeMax: 20, enabled: true },
  ];

  const licenseManager = createLicenseManagerModule({
    dataDir: motherDataDir,
    getProjectMeta: (pid) => (pid === PROJECT_ID ? fakeProject : null),
    listLocalProjects: () => [fakeProject],
    exportRunnableZip: async ({ exportMode, includeCatalog }) =>
      buildRunnableProjectZip({
        projectRoot: REPO_ROOT,
        project: fakeProject,
        commConfig: {
          version: 1,
          devices: initialDevices,
          mappings: initialMappings,
        },
        featureConfig: {
          preset: 'batch-manufacturing',
          modules: {
            'real-time-overview': true,
            alarms: true,
            historian: true,
            trends: true,
            reports: true,
            'event-log': true,
            'tag-list': true,
            scheduler: true,
            recipes: true,
            'ask-ai': true,
            redundancy: false, // Intentionally NOT bundled so we verify 403 FEATURE_NOT_BUNDLED!
          },
          historian: {
            intervalMs: 1000,
            covDeadband: 0,
            retentionDays: 30,
            tags: ['RTU1.Freq', 'CH2.SupplyTemp'],
          },
          alarms: {
            rules: [
              { id: 'base_alm_1', name: 'High Supply Temp', tag: 'CH2.SupplyTemp', operator: '>', threshold: 25, priority: 'HIGH', enabled: true },
            ],
          },
          trends: {
            defaultRange: '1h',
            defaultTags: ['RTU1.Freq'],
          },
          featureTags: {
            historian: ['RTU1.Freq', 'CH2.SupplyTemp'],
            trends: ['RTU1.Freq'],
          },
        },
        exportMode: exportMode || 'standard',
        includeCatalog: Boolean(includeCatalog),
      }),
    resolveBuilderSession: () => ({
      authenticated: true,
      user: { id: 'admin-1', username: 'chief_admin', role: 'Admin', is_admin: true },
    }),
  });

  const motherServer = http.createServer(async (req, res) => {
    const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const handled = await licenseManager.handleHttp(req, res, parsedUrl.pathname, parsedUrl);
    if (!handled) {
      res.statusCode = 404;
      res.end('Not found');
    }
  });
  await new Promise((r) => motherServer.listen(0, '127.0.0.1', r));
  const motherBaseUrl = `http://127.0.0.1:${motherServer.address().port}`;
  const adminHeaders = { Origin: motherBaseUrl, 'Sec-Fetch-Site': 'same-origin' };

  let runtimePort = await getFreePort();
  let runtimeChild = null;
  let licenseId = '';
  let rawInstallLicenseKey = '';
  let offlineUnlockToken1 = '';
  let vendorPublicKey = null;

  try {
    // Configure Mother System & Issue Dynamic Base License (7 tags) + Offline +5 Unlock Token (7 -> 12)
    await reqJson(motherBaseUrl, 'PUT', '/api/license-manager/config', {
      headers: adminHeaders,
      body: { licenseServerUrl, adminApiToken: ADMIN_API_TOKEN },
    });
    const custRes = await reqJson(motherBaseUrl, 'POST', '/api/license-manager/customers', {
      headers: adminHeaders,
      body: { customerCode: `DYN-CUST-${uniqueSuffix}`, companyName: 'Dynamic Plant Automation Ltd' },
    });
    const customerId = custRes.json.customer.customerId;

    await reqJson(motherBaseUrl, 'POST', '/api/license-manager/projects', {
      headers: adminHeaders,
      body: { customerId, projectId: PROJECT_ID, projectName: PROJECT_NAME, defaultTagLimit: DYNAMIC_BASE_QUOTA },
    });

    const licRes = await reqJson(motherBaseUrl, 'POST', '/api/license-manager/licenses', {
      headers: adminHeaders,
      body: {
        customerId,
        projectId: PROJECT_ID,
        redundancyMode: 'primary_standby',
        maxSeats: 2,
        baseTagLimit: DYNAMIC_BASE_QUOTA,
        licenseType: 'perpetual',
        allowVm: true,
      },
    });
    assert.equal(licRes.status, 201);
    licenseId = licRes.json.license.licenseId;
    rawInstallLicenseKey = licRes.json.licenseKey;

    // Issue +5 Offline Hybrid-PQC Tag Limit Unlock Token via Mother System (dynamic 7 -> 12)
    const unlockIssueRes = await reqJson(motherBaseUrl, 'POST', `/api/license-manager/licenses/${encodeURIComponent(licenseId)}/unlock-tags`, {
      headers: adminHeaders,
      body: {
        deltaTags: DYNAMIC_UNLOCK_DELTA,
        scope: 'license_all_seats',
        poNumber: 'PO-DYN-2026-01',
        note: 'Dynamic site expansion test',
      },
    });
    assert.equal(unlockIssueRes.status, 201, `Tag unlock issuance failed: ${unlockIssueRes.text}`);
    offlineUnlockToken1 = unlockIssueRes.json.offlineQuotaToken;
    assert.equal(unlockIssueRes.json.unlock.previousTagLimit, DYNAMIC_BASE_QUOTA);
    assert.equal(unlockIssueRes.json.unlock.newTagLimit, DYNAMIC_NEW_QUOTA);

    // Build Real Hardened Windows Installer (.EXE) & Extract Silently
    const exportRes = await reqJson(motherBaseUrl, 'POST', '/api/license-manager/installer/export', {
      headers: adminHeaders,
      body: {
        projectId: PROJECT_ID,
        version: '1.0.0',
        publisher: 'MERGE AI SCADA',
        exportMode: 'standard',
        includeCatalog: false,
        includeNativeEnforcer: true,
      },
    });
    assert.equal(exportRes.status, 201, `Hardened installer export failed: ${exportRes.text}`);
    const buildId = exportRes.json.build.buildId;
    const installerExePath = path.join(motherDataDir, 'hardened-installers', buildId, exportRes.json.build.installerFilename);
    assert.ok(existsSync(installerExePath));
    execFileSync(installerExePath, ['/S', `/D=${installDir}`, '/NO-REGISTRY'], { stdio: 'pipe', timeout: 60000 });

    const policyObj = JSON.parse(readFileSync(path.join(installDir, 'config', 'runtime-license-policy.json'), 'utf8'));
    vendorPublicKey = policyObj.vendorPublicKey;

    // Boot Installed Hardened Runtime & Activate Online Once
    runtimeChild = startRuntimeChild(installDir, runtimePort);
    const baseUrl = `http://127.0.0.1:${runtimePort}`;
    const health1 = await waitForHealth(baseUrl, 20000, runtimeChild);
    assert.equal(health1.license.allowRuntimeStart, false);

    const actRes = await reqJson(baseUrl, 'POST', '/api/runtime-license/activate/online', {
      headers: { Origin: baseUrl, 'Sec-Fetch-Site': 'same-origin' },
      body: { licenseServerUrl, licenseKey: rawInstallLicenseKey, seatRole: 'primary' },
    });
    assert.equal(actRes.status, 200, `Online activation failed: ${actRes.text}`);
    assert.equal(actRes.json.allowRuntimeStart, true);
    assert.equal(actRes.json.status.seat.verifiedTagLimit, DYNAMIC_BASE_QUOTA);
    vaultsToClean.push({ vaultPath: path.join(installDir, 'data', 'license-vault.sqlite'), projectId: PROJECT_ID });

    // Shut down Central License Server PERMANENTLY — everything in Phase 5 runs 100% OFFLINE!
    await licenseApp.close();
    licenseApp = null;

    // Login with default Per-Project RBAC Admin & Create Engineer, Operator, Viewer Accounts
    const adminSess = await rbacLogin(baseUrl, PROJECT_ID, 'admin', 'NGXAdmin@123');

    const rolesRes = await reqJson(baseUrl, 'GET', `/api/modules/rbac-admin/roles?projectId=${encodeURIComponent(PROJECT_ID)}`, {
      headers: adminSess.headers,
    });
    assert.equal(rolesRes.status, 200);
    const roles = rolesRes.json.items || rolesRes.json.roles || [];

    async function ensureRoleAndUser(roleName, username, password, features) {
      let role = roles.find((r) => String(r.name || '').toLowerCase() === roleName.toLowerCase());
      if (!role) {
        const cr = await reqJson(baseUrl, 'POST', '/api/modules/rbac-admin/roles', {
          headers: adminSess.headers,
          body: { projectId: PROJECT_ID, name: roleName, description: `${roleName} role` },
        });
        assert.ok(cr.status === 200 || cr.status === 201, `Create role ${roleName} failed: ${cr.text}`);
        role = cr.json.role;
      }
      const cu = await reqJson(baseUrl, 'POST', '/api/modules/rbac-admin/users', {
        headers: adminSess.headers,
        body: { projectId: PROJECT_ID, username, password, roleId: role.id, active: true, features, devices: ['dev-com4-rtu', 'dev-tcp-2'] },
      });
      assert.ok(cu.status === 200 || cu.status === 201, `Create user ${username} failed: ${cu.text}`);
      return rbacLogin(baseUrl, PROJECT_ID, username, password);
    }

    const engSess = await ensureRoleAndUser('Engineer', 'field_eng', 'EngPassword#2026', ['communication', 'historian', 'alarms', 'trends', 'reports', 'tag-list', 'scheduler', 'recipes', 'ask-ai', 'real-time-overview']);
    const opSess = await ensureRoleAndUser('Operator', 'plant_op', 'OpPassword#2026', ['real-time-overview', 'alarms', 'trends']);
    const viewSess = await ensureRoleAndUser('Viewer', 'guest_view', 'ViewPassword#2026', ['real-time-overview']);

    const initialRuntimePid = runtimeChild.child.pid;

    // ==================== TEST 5.1a: RBAC, CSRF, Offline PQC Unlock & 409 ALREADY_USED ====================
    await runTest('5.1a RBAC-Gated Unlock Tag Limit (401/403 Operator & Viewer, CSRF, Offline Hybrid PQC 7->12, 409 ALREADY_USED w/ actor+timestamp)', async () => {
      // Unauthenticated -> 401
      const unauth = await reqJson(baseUrl, 'POST', '/api/runtime-license/unlock-tag-limit', {
        headers: { Origin: baseUrl, 'Sec-Fetch-Site': 'same-origin' },
        body: { offlineQuotaToken: offlineUnlockToken1 },
      });
      assert.equal(unauth.status, 401);

      // Operator -> 403 ENGINEER_OR_ADMIN_REQUIRED
      const opAttempt = await reqJson(baseUrl, 'POST', '/api/runtime-license/unlock-tag-limit', {
        headers: opSess.headers,
        body: { offlineQuotaToken: offlineUnlockToken1 },
      });
      assert.equal(opAttempt.status, 403);
      assert.equal(opAttempt.json.code, 'ENGINEER_OR_ADMIN_REQUIRED');

      // Viewer -> 403 ENGINEER_OR_ADMIN_REQUIRED
      const viewAttempt = await reqJson(baseUrl, 'POST', '/api/runtime-license/unlock-tag-limit', {
        headers: viewSess.headers,
        body: { offlineQuotaToken: offlineUnlockToken1 },
      });
      assert.equal(viewAttempt.status, 403);
      assert.equal(viewAttempt.json.code, 'ENGINEER_OR_ADMIN_REQUIRED');

      // Operator blocked from catalog & feature-builder too
      const opCat = await reqJson(baseUrl, 'GET', '/api/runtime-license/tag-quota/catalog', { headers: opSess.headers });
      assert.equal(opCat.status, 403);
      const viewFb = await reqJson(baseUrl, 'GET', '/api/runtime-license/feature-builder/state', { headers: viewSess.headers });
      assert.equal(viewFb.status, 403);

      // Cross-origin CSRF blocked
      const csrfAttempt = await reqJson(baseUrl, 'POST', '/api/runtime-license/unlock-tag-limit', {
        headers: { ...adminSess.headers, Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' },
        body: { offlineQuotaToken: offlineUnlockToken1 },
      });
      assert.equal(csrfAttempt.status, 403);

      // Forged token rejected
      const tamperedTok = offlineUnlockToken1.slice(0, -4) + 'AAAA';
      const forgedRes = await reqJson(baseUrl, 'POST', '/api/runtime-license/unlock-tag-limit', {
        headers: engSess.headers,
        body: { offlineQuotaToken: tamperedTok },
      });
      assert.ok(forgedRes.status === 400 || forgedRes.status === 403);

      // Engineer applies genuine Triple-Hybrid PQC token 100% OFFLINE (Central License Server is STOPPED!)
      const okRes = await reqJson(baseUrl, 'POST', '/api/runtime-license/unlock-tag-limit', {
        headers: engSess.headers,
        body: { offlineQuotaToken: offlineUnlockToken1 },
      });
      assert.equal(okRes.status, 200, `Offline tag unlock failed: ${okRes.text}`);
      assert.equal(okRes.json.receipt.previousTagLimit, DYNAMIC_BASE_QUOTA);
      assert.equal(okRes.json.receipt.deltaTags, DYNAMIC_UNLOCK_DELTA);
      assert.equal(okRes.json.receipt.newTagLimit, DYNAMIC_NEW_QUOTA);
      assert.equal(okRes.json.receipt.appliedBy, 'field_eng');
      assert.equal(okRes.json.verifiedTagLimit, DYNAMIC_NEW_QUOTA);

      // Replay SAME token -> 409 ALREADY_USED with exact actor & ISO timestamp!
      const replayRes = await reqJson(baseUrl, 'POST', '/api/runtime-license/unlock-tag-limit', {
        headers: adminSess.headers,
        body: { offlineQuotaToken: offlineUnlockToken1 },
      });
      assert.equal(replayRes.status, 409, `Expected 409 ALREADY_USED, got ${replayRes.status}: ${replayRes.text}`);
      assert.equal(replayRes.json.code, 'ALREADY_USED');
      assert.equal(replayRes.json.appliedBy, 'field_eng');
      assert.ok(replayRes.json.appliedAt && !Number.isNaN(Date.parse(replayRes.json.appliedAt)), 'appliedAt must be valid ISO timestamp');
      assert.equal(replayRes.json.grantId, okRes.json.receipt.grantId);
    });

    // ==================== TEST 5.2: Append-Only Committed Tag Registry & SQLite Tamper Guard ====================
    await runTest('5.2 Append-Only Committed Tag Registry (ngx_committed_tags + 403 unselect/delete/register-swap + SQLite excess tag tamper blocking across ALL modules)', async () => {
      const runtimeDbPath = path.join(installDir, 'data', 'runtime.sqlite');
      const dbInspect = new DatabaseSync(runtimeDbPath);
      try {
        const tbl = dbInspect.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='ngx_committed_tags'").get();
        assert.ok(tbl, 'ngx_committed_tags table must exist');
        const cnt = dbInspect.prepare('SELECT COUNT(*) AS c FROM ngx_committed_tags WHERE project_id = ?').get(PROJECT_ID).c;
        assert.equal(Number(cnt), DYNAMIC_BASE_QUOTA, `Expected ${DYNAMIC_BASE_QUOTA} initial committed tags`);
      } finally {
        dbInspect.close();
      }

      // 1. Block deleting/unselecting a committed tag -> 403 COMMITTED_TAG_IMMUTABLE
      const delTagRes = await reqJson(baseUrl, 'POST', '/api/communication/settings', {
        headers: adminSess.headers,
        body: {
          config: {
            version: 1,
            devices: initialDevices,
            mappings: initialMappings.slice(1), // dropped RTU1.Freq!
          },
        },
      });
      assert.equal(delTagRes.status, 403);
      assert.equal(delTagRes.json.code, 'COMMITTED_TAG_IMMUTABLE');

      // 2. Block disabling a committed tag -> 403 COMMITTED_TAG_IMMUTABLE
      const disableTagRes = await reqJson(baseUrl, 'POST', '/api/communication/settings', {
        headers: adminSess.headers,
        body: {
          config: {
            version: 1,
            devices: initialDevices,
            mappings: initialMappings.map((m, i) => (i === 0 ? { ...m, enabled: false } : m)),
          },
        },
      });
      assert.equal(disableTagRes.status, 403);
      assert.equal(disableTagRes.json.code, 'COMMITTED_TAG_IMMUTABLE');

      // 3. Block register-swap on a committed tag -> 403 COMMITTED_TAG_REGISTER_SWAP_BLOCKED
      const swapRes = await reqJson(baseUrl, 'POST', '/api/communication/settings', {
        headers: adminSess.headers,
        body: {
          config: {
            version: 1,
            devices: initialDevices,
            mappings: initialMappings.map((m, i) => (i === 0 ? { ...m, address: 999 } : m)),
          },
        },
      });
      assert.equal(swapRes.status, 403);
      assert.equal(swapRes.json.code, 'COMMITTED_TAG_REGISTER_SWAP_BLOCKED');

      // 4. Block deleting a device hosting committed tags -> 403 COMMITTED_DEVICE_IMMUTABLE
      const delDevRes = await reqJson(baseUrl, 'DELETE', `/api/projects/${encodeURIComponent(PROJECT_ID)}/devices/dev-com4-rtu`, {
        headers: adminSess.headers,
      });
      assert.equal(delDevRes.status, 403);
      assert.equal(delDevRes.json.code, 'COMMITTED_DEVICE_IMMUTABLE');

      // 5. Block changing protocol of a device hosting committed tags -> 403 DEVICE_PROTOCOL_LOCKED
      const protoSwapRes = await reqJson(baseUrl, 'POST', '/api/communication/settings', {
        headers: adminSess.headers,
        body: {
          config: {
            version: 1,
            devices: initialDevices.map((d) => (d.id === 'dev-com4-rtu' ? { ...d, protocol: 'modbus-tcp' } : d)),
            mappings: initialMappings,
          },
        },
      });
      assert.equal(protoSwapRes.status, 403);
      assert.equal(protoSwapRes.json.code, 'DEVICE_PROTOCOL_LOCKED');

      // 6. Direct SQLite Tamper Attack: inflate tag_limit, inject excess tags, swap register, forge ngx_committed_tags row!
      const attackerDb = new DatabaseSync(runtimeDbPath);
      const origCommRow = attackerDb.prepare('SELECT config_json FROM runtime_project_comm WHERE project_id = ?').get(PROJECT_ID);
      const origMetaRow = attackerDb.prepare('SELECT tag_limit FROM runtime_project_meta WHERE project_id = ?').get(PROJECT_ID);
      try {
        const tamperedComm = JSON.parse(origCommRow.config_json);
        tamperedComm.mappings[0].address = 777; // swap RTU1.Freq address in SQLite!
        tamperedComm.mappings.push(
          { id: 'evil-1', deviceId: 'dev-tcp-2', tag: 'EVIL.ExcessTag1', area: 'holding', address: 500, type: 'uint16', enabled: true },
          { id: 'evil-2', deviceId: 'dev-tcp-2', tag: 'EVIL.ExcessTag2', area: 'holding', address: 501, type: 'uint16', enabled: true }
        );
        attackerDb.prepare('UPDATE runtime_project_meta SET tag_limit = 9999 WHERE project_id = ?').run(PROJECT_ID);
        attackerDb.prepare('UPDATE runtime_project_comm SET config_json = ? WHERE project_id = ?').run(JSON.stringify(tamperedComm), PROJECT_ID);
        attackerDb.prepare(`
          INSERT INTO ngx_committed_tags (project_id, tag_name, device_id, mapping_id, point_id, binding_hash, mapping_json, source_grant_id, committed_by, committed_at, seq, row_mac)
          VALUES (?, 'EVIL.ForgedRow', 'dev-tcp-2', 'evil-3', NULL, 'deadbeef', '{}', 'fake', 'hacker', ?, 99, '0000000000000000000000000000000000000000000000000000000000000000')
        `).run(PROJECT_ID, new Date().toISOString());

        // Live runtime MUST flag tamper AND strip ALL excess/forged tags across comm & ALL SCADA modules!
        const sumRes = await reqJson(baseUrl, 'GET', '/api/runtime-license/tag-quota/summary', { headers: adminSess.headers });
        assert.equal(sumRes.status, 200);
        assert.equal(sumRes.json.tamperDetected, true, 'Must detect SQLite tamper immediately');
        assert.equal(sumRes.json.metaTagLimitTampered, true, 'Must detect inflated runtime_project_meta.tag_limit');
        assert.ok(sumRes.json.excessTags.includes('EVIL.ExcessTag1'));
        assert.ok(sumRes.json.excessTags.includes('EVIL.ExcessTag2'));
        assert.ok(sumRes.json.tamperedTags.includes('RTU1.Freq'));
        assert.equal(sumRes.json.verifiedTagQuota, DYNAMIC_NEW_QUOTA, 'Must enforce verified vault quota, NOT 9999!');

        // Comm settings must NOT expose excess tags AND must restore authentic address 0 for RTU1.Freq!
        const commRes = await reqJson(baseUrl, 'GET', '/api/communication/settings', { headers: adminSess.headers });
        assert.equal(commRes.status, 200);
        const returnedTags = (commRes.json.config?.mappings || []).map((m) => m.tag);
        assert.ok(!returnedTags.includes('EVIL.ExcessTag1'), 'Excess tag leaked into comm settings!');
        assert.ok(!returnedTags.includes('EVIL.ForgedRow'), 'Forged committed row leaked into comm settings!');
        const freqMap = commRes.json.config.mappings.find((m) => m.tag === 'RTU1.Freq');
        assert.equal(freqMap.address, 0, 'Tampered register address must be restored to committed address 0!');

        // Tag List & Real-Time Overview & Trends must NEVER expose excess tags!
        const tlRes = await reqJson(baseUrl, 'GET', `/api/modules/tag-list/tags?projectId=${encodeURIComponent(PROJECT_ID)}`, { headers: adminSess.headers });
        assert.equal(tlRes.status, 200);
        assert.ok(!(tlRes.json.tags || []).some((t) => String(t.tag).startsWith('EVIL.')));

        const ovRes = await reqJson(baseUrl, 'GET', `/api/modules/real-time-overview/snapshot?projectId=${encodeURIComponent(PROJECT_ID)}`, { headers: adminSess.headers });
        assert.equal(ovRes.status, 200);
        const ovTags = Array.isArray(ovRes.json.tags) ? ovRes.json.tags : (ovRes.json.tags?.items || []);
        assert.ok(!ovTags.some((t) => String(t.tag).startsWith('EVIL.')));
      } finally {
        // Restore authentic SQLite state before Step 5.3 tests
        attackerDb.prepare("DELETE FROM ngx_committed_tags WHERE project_id = ? AND tag_name = 'EVIL.ForgedRow'").run(PROJECT_ID);
        attackerDb.prepare('UPDATE runtime_project_comm SET config_json = ? WHERE project_id = ?').run(origCommRow.config_json, PROJECT_ID);
        attackerDb.prepare('UPDATE runtime_project_meta SET tag_limit = ? WHERE project_id = ?').run(origMetaRow.tag_limit, PROJECT_ID);
        attackerDb.close();
      }
    });

    // ==================== TEST 5.3: Multi-Device Draft Selection & Zero-Restart Commit ====================
    const newSelections = [
      // 3 tags on Device 1 (COM4 Modbus RTU)
      { deviceId: 'dev-com4-rtu', tagName: 'RTU1.PowerKw', mapping: { tag: 'RTU1.PowerKw', area: 'holding', address: 20, type: 'float32', unit: 'kW', access: 'read' } },
      { deviceId: 'dev-com4-rtu', tagName: 'RTU1.TorquePct', mapping: { tag: 'RTU1.TorquePct', area: 'holding', address: 22, type: 'uint16', unit: '%', access: 'read' } },
      { deviceId: 'dev-com4-rtu', tagName: 'RTU1.AccelSec', mapping: { tag: 'RTU1.AccelSec', area: 'holding', address: 23, type: 'uint16', unit: 's', access: 'read-write', writeEnabled: true, writeMin: 1, writeMax: 60 } },
      // 2 tags on Device 2 (Modbus TCP)
      { deviceId: 'dev-tcp-2', tagName: 'CH2.FlowRate', mapping: { tag: 'CH2.FlowRate', area: 'holding', address: 30, type: 'float32', unit: 'L/m', access: 'read' } },
      { deviceId: 'dev-tcp-2', tagName: 'CH2.ValveCmd', mapping: { tag: 'CH2.ValveCmd', area: 'holding', address: 32, type: 'uint16', unit: '%', access: 'read-write', writeEnabled: true, writeMin: 0, writeMax: 100 } },
    ];

    await runTest(`5.3 Multi-Device Dynamic Draft Selection (${DYNAMIC_DEV1_ADD} on COM4 RTU + ${DYNAMIC_DEV2_ADD} on TCP = ${DYNAMIC_UNLOCK_DELTA}, ${DYNAMIC_BASE_QUOTA}->${DYNAMIC_NEW_QUOTA} Cap, Permanent Commit, Zero Restart)`, async () => {
      const catRes = await reqJson(baseUrl, 'GET', '/api/runtime-license/tag-quota/catalog', { headers: engSess.headers });
      assert.equal(catRes.status, 200);
      assert.equal(catRes.json.verifiedTagQuota, DYNAMIC_NEW_QUOTA);
      assert.equal(catRes.json.committedCount, DYNAMIC_BASE_QUOTA);
      assert.equal(catRes.json.remainingSlots, DYNAMIC_UNLOCK_DELTA);
      assert.equal(catRes.json.devices.length, 2);

      // Over-quota draft (6 > 5 remaining) -> 403 LICENSE_TAG_LIMIT_EXCEEDED
      const overDraft = [
        ...newSelections,
        { deviceId: 'dev-tcp-2', tagName: 'CH2.OverCap', mapping: { tag: 'CH2.OverCap', area: 'holding', address: 35, type: 'uint16', access: 'read' } },
      ];
      const overRes = await reqJson(baseUrl, 'POST', '/api/runtime-license/tag-quota/preview', {
        headers: engSess.headers,
        body: { selections: overDraft },
      });
      assert.equal(overRes.status, 403);
      assert.equal(overRes.json.code, 'LICENSE_TAG_LIMIT_EXCEEDED');

      // Valid multi-device preview -> capReached: true (7 + 5 = 12 / 12)
      const prevRes = await reqJson(baseUrl, 'POST', '/api/runtime-license/tag-quota/preview', {
        headers: engSess.headers,
        body: { selections: newSelections },
      });
      assert.equal(prevRes.status, 200, `Preview failed: ${prevRes.text}`);
      assert.equal(prevRes.json.committedCount, DYNAMIC_BASE_QUOTA);
      assert.equal(prevRes.json.draftCount, DYNAMIC_UNLOCK_DELTA);
      assert.equal(prevRes.json.projectedTotal, DYNAMIC_NEW_QUOTA);
      assert.equal(prevRes.json.remainingAfterDraft, 0);
      assert.equal(prevRes.json.capReached, true);
      assert.equal(prevRes.json.perDeviceCounts['dev-com4-rtu'], DYNAMIC_DEV1_ADD);
      assert.equal(prevRes.json.perDeviceCounts['dev-tcp-2'], DYNAMIC_DEV2_ADD);

      // Commit without permanent confirmation -> 400 PERMANENT_COMMIT_CONFIRMATION_REQUIRED
      const noConf = await reqJson(baseUrl, 'POST', '/api/runtime-license/tag-quota/commit', {
        headers: engSess.headers,
        body: { selections: newSelections, confirmPermanentCommit: false },
      });
      assert.equal(noConf.status, 400);
      assert.equal(noConf.json.code, 'PERMANENT_COMMIT_CONFIRMATION_REQUIRED');

      // Permanent multi-device commit -> 200 OK, zero restart!
      const commitRes = await reqJson(baseUrl, 'POST', '/api/runtime-license/tag-quota/commit', {
        headers: engSess.headers,
        body: { selections: newSelections, confirmPermanentCommit: true },
      });
      assert.equal(commitRes.status, 200, `Commit failed: ${commitRes.text}`);
      assert.equal(commitRes.json.addedCount, DYNAMIC_UNLOCK_DELTA);
      assert.equal(commitRes.json.committedCount, DYNAMIC_NEW_QUOTA);
      assert.equal(commitRes.json.remainingSlots, 0);
      assert.equal(commitRes.json.hotReload.zeroRestart, true);
      assert.equal(runtimeChild.child.pid, initialRuntimePid, 'Runtime process must NOT restart on commit!');

      // Attempting to commit 1 more tag at cap -> 403 LICENSE_TAG_LIMIT_EXCEEDED
      const extraCommit = await reqJson(baseUrl, 'POST', '/api/runtime-license/tag-quota/commit', {
        headers: engSess.headers,
        body: {
          selections: [{ deviceId: 'dev-tcp-2', tagName: 'CH2.Extra13', mapping: { tag: 'CH2.Extra13', area: 'holding', address: 99, type: 'uint16' } }],
          confirmPermanentCommit: true,
        },
      });
      assert.equal(extraCommit.status, 403);
      assert.equal(extraCommit.json.code, 'LICENSE_TAG_LIMIT_EXCEEDED');

      // Newly committed tag is immediately immutable (register-swap blocked 403)
      const commNow = await reqJson(baseUrl, 'GET', '/api/communication/settings', { headers: adminSess.headers });
      const swapNew = await reqJson(baseUrl, 'POST', '/api/communication/settings', {
        headers: adminSess.headers,
        body: {
          config: {
            version: 1,
            devices: commNow.json.config.devices,
            mappings: commNow.json.config.mappings.map((m) => (m.tag === 'RTU1.PowerKw' ? { ...m, address: 888 } : m)),
          },
        },
      });
      assert.equal(swapNew.status, 403);
      assert.equal(swapNew.json.code, 'COMMITTED_TAG_REGISTER_SWAP_BLOCKED');
    });

    // ==================== TEST 5.4: Standalone Continue to Feature Builder (Zero Restart) ====================
    await runTest('5.4 Standalone Continue to Feature Builder (Built-In Only, Existing Locked, Live Across Historian/Alarms/Trends/Reports/TagList/Scheduler/Recipes/AskAI)', async () => {
      const fbState = await reqJson(baseUrl, 'GET', '/api/runtime-license/feature-builder/state', { headers: engSess.headers });
      assert.equal(fbState.status, 200, `FB state failed: ${fbState.text}`);
      assert.ok(!fbState.json.builtInModuleIds.includes('redundancy'), 'Unbundled redundancy module must NOT appear');
      assert.equal(fbState.json.newlyCommittedTags.length, DYNAMIC_UNLOCK_DELTA);
      assert.equal(fbState.json.committedTags.length, DYNAMIC_NEW_QUOTA);

      // 1. Block enabling unbundled module -> 403 FEATURE_NOT_BUNDLED
      const badMod = await reqJson(baseUrl, 'POST', '/api/runtime-license/feature-builder/apply', {
        headers: engSess.headers,
        body: { modules: { redundancy: true } },
      });
      assert.equal(badMod.status, 403);
      assert.equal(badMod.json.code, 'FEATURE_NOT_BUNDLED');

      // 2. Block disabling built-in module -> 403 BUILTIN_FEATURE_LOCKED
      const disMod = await reqJson(baseUrl, 'POST', '/api/runtime-license/feature-builder/apply', {
        headers: engSess.headers,
        body: { modules: { historian: false } },
      });
      assert.equal(disMod.status, 403);
      assert.equal(disMod.json.code, 'BUILTIN_FEATURE_LOCKED');

      // 3. Block removing existing locked Historian assignment -> 403 EXISTING_ASSIGNMENT_LOCKED
      const rmLocked = await reqJson(baseUrl, 'POST', '/api/runtime-license/feature-builder/apply', {
        headers: engSess.headers,
        body: { historian: { tags: ['RTU1.Freq'] } }, // dropped CH2.SupplyTemp!
      });
      assert.equal(rmLocked.status, 403);
      assert.equal(rmLocked.json.code, 'EXISTING_ASSIGNMENT_LOCKED');

      // 4. Block assigning uncommitted tag -> 403 TAG_NOT_COMMITTED
      const badTag = await reqJson(baseUrl, 'POST', '/api/runtime-license/feature-builder/apply', {
        headers: engSess.headers,
        body: { historian: { addTags: ['GHOST.UncommittedTag'] } },
      });
      assert.equal(badTag.status, 403);
      assert.equal(badTag.json.code, 'TAG_NOT_COMMITTED');

      // 5. Apply additive assignments for all 5 newly committed tags across built-in modules -> 200 OK, ZERO restart!
      const newTagNames = newSelections.map((s) => s.tagName);
      const applyRes = await reqJson(baseUrl, 'POST', '/api/runtime-license/feature-builder/apply', {
        headers: engSess.headers,
        body: {
          historian: { addTags: ['RTU1.PowerKw', 'CH2.FlowRate'] },
          trends: { addTags: ['RTU1.PowerKw', 'CH2.FlowRate'] },
          featureTags: {
            historian: ['RTU1.Freq', 'CH2.SupplyTemp', 'RTU1.PowerKw', 'CH2.FlowRate'],
            trends: ['RTU1.Freq', 'RTU1.PowerKw', 'CH2.FlowRate'],
            reports: [...initialMappings.map((m) => m.tag), ...newTagNames],
            'tag-list': [...initialMappings.map((m) => m.tag), ...newTagNames],
          },
          alarmsToAdd: [
            { id: 'p5_alm_power', name: 'High Motor Power', tag: 'RTU1.PowerKw', operator: '>', threshold: 45.5, priority: 'CRITICAL', enabled: true },
          ],
        },
      });
      assert.equal(applyRes.status, 200, `FB apply failed: ${applyRes.text}`);
      assert.equal(applyRes.json.zeroRestart, true);
      assert.equal(applyRes.json.liveSync.historianUpdated, true);
      assert.equal(applyRes.json.liveSync.alarmsUpserted, 1);
      assert.equal(runtimeChild.child.pid, initialRuntimePid, 'Runtime must NOT restart after Feature Builder apply!');

      // Verify newly committed tags are IMMEDIATELY live across ALL 8 built-in modules!
      // a) Historian
      const histCfg = await reqJson(baseUrl, 'GET', `/api/modules/historian/config?projectId=${encodeURIComponent(PROJECT_ID)}`, { headers: engSess.headers });
      assert.equal(histCfg.status, 200);
      assert.ok((histCfg.json.config?.tags || histCfg.json.tags || []).includes('RTU1.PowerKw'), 'Historian missing RTU1.PowerKw');
      assert.ok((histCfg.json.config?.tags || histCfg.json.tags || []).includes('CH2.FlowRate'), 'Historian missing CH2.FlowRate');

      // b) Alarms
      const almRules = await reqJson(baseUrl, 'GET', `/api/modules/alarms/rules?projectId=${encodeURIComponent(PROJECT_ID)}`, { headers: engSess.headers });
      assert.equal(almRules.status, 200);
      const rulesList = almRules.json.items || almRules.json.rules || [];
      assert.ok(rulesList.some((r) => r.tagName === 'RTU1.PowerKw' || r.tag === 'RTU1.PowerKw'), `Alarms missing new rule for RTU1.PowerKw: ${JSON.stringify(rulesList)}`);
      assert.ok(rulesList.some((r) => r.tagName === 'CH2.SupplyTemp' || r.tag === 'CH2.SupplyTemp'), 'Alarms lost existing locked rule!');

      // c) Trends
      const trendTags = await reqJson(baseUrl, 'GET', `/api/modules/trends/tags?projectId=${encodeURIComponent(PROJECT_ID)}`, { headers: engSess.headers });
      assert.equal(trendTags.status, 200);
      const flatTrendTags = (trendTags.json.devices || []).flatMap((d) => (d.tags || []).map((t) => t.tag));
      assert.ok(flatTrendTags.includes('RTU1.PowerKw'), 'Trends missing RTU1.PowerKw');
      assert.ok(flatTrendTags.includes('CH2.FlowRate'), 'Trends missing CH2.FlowRate');

      // d) Reports
      const repRes = await reqJson(baseUrl, 'GET', `/api/modules/reports/overview?projectId=${encodeURIComponent(PROJECT_ID)}&range=1h`, { headers: engSess.headers });
      assert.equal(repRes.status, 200);
      const repText = JSON.stringify(repRes.json);
      assert.ok(repText.includes('RTU1.PowerKw') && repText.includes('CH2.FlowRate'), 'Reports missing newly committed tags');

      // e) Tag List
      const tlRes = await reqJson(baseUrl, 'GET', `/api/modules/tag-list/tags?projectId=${encodeURIComponent(PROJECT_ID)}`, { headers: engSess.headers });
      assert.equal(tlRes.status, 200);
      const tlItems = tlRes.json.items || tlRes.json.tags || [];
      const tlNames = tlItems.map((t) => t.tag);
      for (const nt of newTagNames) {
        assert.ok(tlNames.includes(nt), `Tag List missing newly committed tag ${nt}`);
      }

      // f) Scheduler (must immediately list newly committed writable tags RTU1.AccelSec & CH2.ValveCmd!)
      const schRes = await reqJson(baseUrl, 'GET', `/api/modules/scheduler/writable-tags?projectId=${encodeURIComponent(PROJECT_ID)}`, { headers: engSess.headers });
      assert.equal(schRes.status, 200);
      const schNames = (schRes.json.tags || schRes.json.items || []).map((t) => t.tag);
      assert.ok(schNames.includes('RTU1.AccelSec'), 'Scheduler missing new writable tag RTU1.AccelSec');
      assert.ok(schNames.includes('CH2.ValveCmd'), 'Scheduler missing new writable tag CH2.ValveCmd');

      // g) Recipes (must immediately list newly committed writable tags!)
      const recRes = await reqJson(baseUrl, 'GET', `/api/modules/recipes/tags?projectId=${encodeURIComponent(PROJECT_ID)}`, { headers: engSess.headers });
      assert.equal(recRes.status, 200);
      const recText = JSON.stringify(recRes.json);
      assert.ok(recText.includes('RTU1.AccelSec') && recText.includes('CH2.ValveCmd'), 'Recipes missing new writable tags');

      // h) Ask AI (must be reachable & aware of project runtime without restart!)
      const aiRes = await reqJson(baseUrl, 'GET', `/api/modules/ask-ai/status?projectId=${encodeURIComponent(PROJECT_ID)}`, { headers: engSess.headers });
      assert.equal(aiRes.status, 200);
    });

    // ==================== TEST 5.1b: Standby Offline LAN Sync of +N Tag Limit Unlock ====================
    await runTest('5.1b Primary/Standby Offline LAN Sync Propagates Signed +N Tag Limit Unlock Independently', async () => {
      // Spin up a fresh in-process Primary + Standby pair using arbitrary dynamic base=15, delta=+11 -> 26!
      const pairBaseQuota = 15;
      const pairDelta = 11;
      const pairNewQuota = pairBaseQuota + pairDelta; // 26
      const pairProjId = `pair-p5-${randomBytes(4).toString('hex')}`;

      const pairRepo = createSqliteLicenseRepository({ dbPath: path.join(tempRoot, 'pair-authority.sqlite') });
      const pairAuthApp = await createLicenseAuthorityApp({
        repository: pairRepo,
        keyVault,
        adminApiToken: ADMIN_API_TOKEN,
        logger: { error: () => {}, warn: () => {}, log: () => {} },
      });

      const pubBundle = await keyVault.getActiveKeyPublicBundle();
      const cust = await pairAuthApp.useCases.customerProjects.createCustomer({ customerCode: `PAIR-${pairProjId}`, companyName: 'Pair Corp' });
      await pairAuthApp.useCases.customerProjects.registerProject({ customerId: cust.customerId, projectId: pairProjId, projectName: 'Pair HA', defaultTagLimit: pairBaseQuota });
      const issued = await pairAuthApp.useCases.issueInstallLicense({
        customerId: cust.customerId,
        projectId: pairProjId,
        redundancyMode: 'primary_standby',
        maxSeats: 2,
        baseTagLimit: pairBaseQuota,
        licenseType: 'perpetual',
        allowVm: true,
      });

      const { createNativeEnforcerAdapter } = await import('../modules/runtime-license/adapters/nativeEnforcerAdapter.mjs');
      const pairBaseEnforcer = createNativeEnforcerAdapter({ runtimeRoot: REPO_ROOT });
      const primaryHw = {
        tpmEkPubHash: `tpm-p5-prim-${uniqueSuffix}`,
        smbiosUuid: `11111111-2222-3333-4444-aaaa${uniqueSuffix}`,
        motherboardSerial: `MB-PRIM-${uniqueSuffix}`,
        systemDiskSerial: `NVME-PRIM-${uniqueSuffix}`,
        osMachineGuid: `guid-prim-${uniqueSuffix}`,
        cpuSignature: 'Intel64-Family-6-Model-154',
        isVm: false,
        hostname: 'SCADA-PRIMARY-P5',
        osInfo: 'Windows 11 Enterprise LTSC',
      };
      const standbyHw = {
        tpmEkPubHash: `tpm-p5-stby-${uniqueSuffix}`,
        smbiosUuid: `55555555-6666-7777-8888-bbbb${uniqueSuffix}`,
        motherboardSerial: `MB-STBY-${uniqueSuffix}`,
        systemDiskSerial: `NVME-STBY-${uniqueSuffix}`,
        osMachineGuid: `guid-stby-${uniqueSuffix}`,
        cpuSignature: 'Intel64-Family-6-Model-154',
        isVm: false,
        hostname: 'SCADA-STANDBY-P5',
        osInfo: 'Windows 11 Enterprise LTSC',
      };

      const actP = await pairAuthApp.useCases.activateDevice.activateOnline({
        licenseKey: issued.licenseKey,
        projectId: pairProjId,
        seatRole: 'primary',
        hardware: primaryHw,
      });
      const actS = await pairAuthApp.useCases.activateDevice.activateOnline({
        licenseKey: issued.licenseKey,
        projectId: pairProjId,
        seatRole: 'standby',
        hardware: standbyHw,
      });

      const unlockIssued = await pairAuthApp.useCases.issueTagLimitUnlock({
        licenseId: issued.license.licenseId,
        deltaTags: pairDelta,
        scope: 'license_all_seats',
        poNumber: 'PO-PAIR-SYNC',
      });
      await pairAuthApp.close(); // Central License Server permanently OFF!

      const pDir = path.join(tempRoot, 'pair-primary');
      const sDir = path.join(tempRoot, 'pair-standby');
      const pVault = path.join(pDir, 'license-vault.sqlite');
      const sVault = path.join(sDir, 'license-vault.sqlite');
      vaultsToClean.push({ vaultPath: pVault, projectId: `${pairProjId}` });
      vaultsToClean.push({ vaultPath: sVault, projectId: `${pairProjId}` });

      const policyBase = {
        schema: 'ngx.scada.runtime_license_policy.v1',
        projectId: pairProjId,
        projectName: 'Pair HA',
        requireActivation: true,
        verifyBundleIntegrityOnBoot: false,
        vendorPublicKey: pubBundle,
      };

      const sPort = await getFreePort();
      const sBaseUrl = `http://127.0.0.1:${sPort}`;
      const pPort = await getFreePort();
      const pBaseUrl = `http://127.0.0.1:${pPort}`;

      const standbyMod = createRuntimeLicenseModule({
        runtimeRoot: sDir,
        dataDir: sDir,
        vaultPath: sVault,
        policy: policyBase,
        enforcer: { ...pairBaseEnforcer, collectNativeHardware: () => standbyHw },
        useRegistryAnchor: false,
        healthCheckIntervalMs: 0,
        peerSyncIntervalMs: 0,
        getRedundancyClusterContext: () => ({
          enabled: true,
          clusterId: 'ha-p5',
          localNodeId: 'standby-1',
          clusterSecret: CLUSTER_SECRET,
          peers: [{ id: 'primary-1', baseUrl: pBaseUrl }],
          allowedBaseUrls: [pBaseUrl, sBaseUrl],
        }),
      });
      const primaryMod = createRuntimeLicenseModule({
        runtimeRoot: pDir,
        dataDir: pDir,
        vaultPath: pVault,
        policy: policyBase,
        enforcer: { ...pairBaseEnforcer, collectNativeHardware: () => primaryHw },
        useRegistryAnchor: false,
        healthCheckIntervalMs: 0,
        peerSyncIntervalMs: 0,
        getRedundancyClusterContext: () => ({
          enabled: true,
          clusterId: 'ha-p5',
          localNodeId: 'primary-1',
          clusterSecret: CLUSTER_SECRET,
          peers: [{ id: 'standby-1', baseUrl: sBaseUrl }],
          allowedBaseUrls: [pBaseUrl, sBaseUrl],
        }),
      });

      await primaryMod.initializeColdBoot();
      await standbyMod.initializeColdBoot();
      await primaryMod.service.importAirGapLicense({ certificate: actP.certificate });
      await standbyMod.service.importAirGapLicense({ certificate: actS.certificate });
      assert.equal(primaryMod.getVerifiedTagLimit(), pairBaseQuota);
      assert.equal(standbyMod.getVerifiedTagLimit(), pairBaseQuota);

      // Start Standby HTTP endpoint to receive LAN HMAC peer-sync from Primary
      const standbySrv = http.createServer(async (req, res) => {
        const u = new URL(req.url || '/', sBaseUrl);
        if (!(await standbyMod.handleHttp(req, res, u.pathname, u))) {
          res.statusCode = 404;
          res.end();
        }
      });
      await new Promise((r) => standbySrv.listen(sPort, '127.0.0.1', r));

      try {
        // Apply +11 token ONLY on Primary -> Primary automatically pushes to Standby over LAN!
        const resP = await primaryMod.applyTagLimitUnlock(
          { offlineQuotaToken: unlockIssued.offlineQuotaToken },
          { actor: 'primary_eng' }
        );
        assert.equal(resP.verifiedTagLimit, pairNewQuota);

        // Verify Standby independently verified PQC & upgraded to pairNewQuota (26) with ZERO internet!
        assert.equal(standbyMod.getVerifiedTagLimit(), pairNewQuota, 'Standby must auto-sync signed +N quota unlock over LAN!');
        const pairStatus = standbyMod.getPublicStatus().redundancyPair;
        assert.equal(pairStatus.status, 'PAIR_VERIFIED');
        assert.equal(pairStatus.peers[0].tagQuotaSyncLag, false);
      } finally {
        primaryMod.close();
        standbyMod.close();
        await new Promise((r) => standbySrv.close(r));
      }
    });

    // ==================== TEST 5.3b: Cold Offline Restart Preserves All Committed Tags & Quota ====================
    await runTest('5.3b 100% Offline Cold Restart Preserves Dynamic Quota (12), Committed Tags & Standalone Feature Config', async () => {
      await runtimeChild.stop();
      runtimeChild = startRuntimeChild(installDir, runtimePort);
      const healthAfter = await waitForHealth(baseUrl, 20000, runtimeChild);
      assert.equal(healthAfter.license.allowRuntimeStart, true);
      assert.equal(healthAfter.license.verifiedTagLimit, DYNAMIC_NEW_QUOTA);

      const postSess = await rbacLogin(baseUrl, PROJECT_ID, 'field_eng', 'EngPassword#2026');
      const sumAfter = await reqJson(baseUrl, 'GET', '/api/runtime-license/tag-quota/summary', { headers: postSess.headers });
      assert.equal(sumAfter.status, 200);
      assert.equal(sumAfter.json.verifiedTagQuota, DYNAMIC_NEW_QUOTA);
      assert.equal(sumAfter.json.committedCount, DYNAMIC_NEW_QUOTA);
      assert.equal(sumAfter.json.remainingSlots, 0);
      assert.equal(sumAfter.json.tamperDetected, false);
    });

    // ==================== TEST 5.3c: DPAPI-HMAC Registry Rollback/Deletion Tamper Guard ====================
    await runTest('5.3c Committed Tag Registry DPAPI Anchor & Row-Deletion Tamper Guard Blocks Commits Fail-Closed', async () => {
      const { createCommittedTagRegistryAdapter } = await import('../modules/runtime-license/index.mjs');
      const isoDir = path.join(tempRoot, 'iso-reg-tamper');
      mkdirSync(isoDir, { recursive: true });
      const isoDb = new DatabaseSync(path.join(isoDir, 'runtime.sqlite'));
      const reg = createCommittedTagRegistryAdapter({
        db: isoDb,
        dataDir: isoDir,
        projectId: 'iso-tamper-proj',
        enforcer,
        getVaultId: () => `vault_53c_${randomBytes(6).toString('hex')}`,
      });
      const extPaths = reg.getExternalAnchorPaths();
      try {
        const seeded = reg.seedInitialCommittedTags(
          [
            { id: 't1', deviceId: 'd1', tag: 'D1.T1', area: 'holding', address: 0, type: 'uint16', enabled: true },
            { id: 't2', deviceId: 'd1', tag: 'D1.T2', area: 'holding', address: 1, type: 'uint16', enabled: true },
          ],
          { verifiedTagQuota: 5, actor: 'seed' }
        );
        assert.equal(seeded.tampered, false);
        assert.equal(seeded.committedCount, 2);

        // Append 1 tag cleanly
        const app1 = reg.appendCommittedTags(
          [{ id: 't3', deviceId: 'd2', tag: 'D2.T3', area: 'holding', address: 10, type: 'uint16', enabled: true }],
          { sourceGrantId: 'grant-1', actor: 'eng' }
        );
        assert.equal(app1.tampered, false);
        assert.equal(app1.committedCount, 3);

        // Attacker deletes a row directly in SQLite to free a slot!
        isoDb.prepare("DELETE FROM ngx_committed_tags WHERE project_id = 'iso-tamper-proj' AND tag_name = 'D2.T3'").run();
        const afterDel = reg.verifyAndReadAll({ force: true });
        assert.equal(afterDel.tampered, true, 'Direct SQLite row deletion from ngx_committed_tags MUST be detected!');

        // Further commits MUST fail-closed with 403 COMMITTED_TAG_REGISTRY_TAMPERED!
        assert.throws(
          () => reg.appendCommittedTags(
            [{ id: 't4', deviceId: 'd2', tag: 'D2.T4', area: 'holding', address: 11, type: 'uint16', enabled: true }],
            { sourceGrantId: 'grant-2', actor: 'eng' }
          ),
          (err) => err?.code === 'COMMITTED_TAG_REGISTRY_TAMPERED' && err?.status === 403
        );
      } finally {
        isoDb.close();
        for (const p of extPaths) {
          try { rmSync(p, { force: true }); } catch {}
        }
      }
    });

    // ==================== TEST 5.6: Hardened Security & Red-Team Remediation Regression Suite ====================
    await runTest('5.6 Red-Team & Code-Review Hardening Regression (configure/browse/nodeId-write/RBAC/per-device/protocol-empty/NaN/locked-out-of-band)', async () => {
      const { validateConfig, convertValue } = await import('../server/communication/config.mjs');

      // 1. C-1: Committed custom mappings (read-only + writable with auto-derived writeFunctionCode, empty unit omitted, scale/offset/byteOrder set)
      //    MUST pass CommunicationManager validateConfig() AND convertValue() without NaN!
      const commNow = await reqJson(baseUrl, 'GET', '/api/communication/settings', { headers: adminSess.headers });
      assert.equal(commNow.status, 200);
      const validatedCfg = validateConfig(commNow.json.config);
      assert.equal(validatedCfg.mappings.length, DYNAMIC_NEW_QUOTA, 'All committed custom mappings must pass validateConfig()!');
      const sampleMap = validatedCfg.mappings.find((m) => m.tag === 'RTU1.PowerKw');
      assert.ok(sampleMap, 'RTU1.PowerKw must be present in validated config');
      assert.equal(convertValue(100, sampleMap), 100, 'convertValue must not produce NaN');
      const writableMap = validatedCfg.mappings.find((m) => m.tag === 'CH2.ValveCmd');
      assert.ok(writableMap && writableMap.writeFunctionCode === 6, `Writable holding uint16 must have writeFunctionCode=6, got ${writableMap?.writeFunctionCode}`);

      // 2. C-2 / CRIT-2: POST /api/communication/configure with uncommitted tag MUST be blocked (403 COMMIT_WORKFLOW_REQUIRED)
      const cfgUncomm = await reqJson(baseUrl, 'POST', '/api/communication/configure', {
        headers: engSess.headers,
        body: {
          sessionId: 'sess-p5-rt',
          config: {
            version: 1,
            devices: commNow.json.config.devices,
            mappings: [
              ...commNow.json.config.mappings,
              { id: 'uncomm-1', deviceId: 'dev-tcp-2', tag: 'EVIL.LiveSessionTag', area: 'holding', address: 888, type: 'uint16', enabled: true },
            ],
          },
        },
      });
      assert.equal(cfgUncomm.status, 403);
      assert.equal(cfgUncomm.json.code, 'COMMIT_WORKFLOW_REQUIRED');

      // 3. CRIT-2: Discovery/browse & profile-import MUST be blocked
      for (const blockedRoute of ['profile-import', 'opc-ua/browse', 'dnp3/browse', 'ethernet-ip/browse', 'ethercat/discover']) {
        const bRes = await reqJson(baseUrl, 'POST', `/api/communication/${blockedRoute}`, {
          headers: adminSess.headers,
          body: { deviceId: 'dev-tcp-2' },
        });
        assert.equal(bRes.status, 403, `Expected 403 on /api/communication/${blockedRoute}, got ${bRes.status}`);
        assert.equal(bRes.json.code, 'COMMIT_WORKFLOW_REQUIRED');
      }

      // 4. CRIT-2 / H-3: Discovered-node write smuggling (committed mappingId + spoofed nodeId OR mismatched deviceId) MUST be blocked!
      const committedMap = commNow.json.config.mappings[0];
      const smuggleNode = await reqJson(baseUrl, 'POST', '/api/communication/bacnet-write', {
        headers: adminSess.headers,
        body: { mappingId: committedMap.id, deviceId: committedMap.deviceId, nodeId: 'bacnet:analog-output:999', value: 1 },
      });
      assert.equal(smuggleNode.status, 403);
      assert.equal(smuggleNode.json.code, 'LICENSE_TAG_QUOTA_TAMPER_BLOCKED');

      const mismatchDev = await reqJson(baseUrl, 'POST', '/api/communication/modbus-write', {
        headers: adminSess.headers,
        body: { mappingId: committedMap.id, deviceId: 'dev-tcp-2', value: 1 },
      });
      assert.equal(mismatchDev.status, 403);
      assert.equal(mismatchDev.json.code, 'LICENSE_TAG_QUOTA_TAMPER_BLOCKED');

      // 5. HIGH-1: Operator with communication access MUST get 403 ENGINEER_OR_ADMIN_REQUIRED on POST /api/communication/settings
      const opCommSess = await ensureRoleAndUser('Operator', 'plant_op_comm', 'OpComm#2026', ['communication', 'real-time-overview']);
      const opSettingsRes = await reqJson(baseUrl, 'POST', '/api/communication/settings', {
        headers: opCommSess.headers,
        body: { config: commNow.json.config },
      });
      assert.equal(opSettingsRes.status, 403);
      assert.equal(opSettingsRes.json.code, 'ENGINEER_OR_ADMIN_REQUIRED');

      // 6. MED-5: Substring role "Non-Engineer Viewer" MUST get 403 ENGINEER_OR_ADMIN_REQUIRED!
      const trickySess = await ensureRoleAndUser('Non-Engineer Viewer', 'tricky_viewer', 'Tricky#2026', ['real-time-overview']);
      const trickyUnlock = await reqJson(baseUrl, 'POST', '/api/runtime-license/unlock-tag-limit', {
        headers: trickySess.headers,
        body: { offlineQuotaToken: offlineUnlockToken1 },
      });
      assert.equal(trickyUnlock.status, 403);
      assert.equal(trickyUnlock.json.code, 'ENGINEER_OR_ADMIN_REQUIRED');
      const trickyCat = await reqJson(baseUrl, 'GET', '/api/runtime-license/tag-quota/catalog', { headers: trickySess.headers });
      assert.equal(trickyCat.status, 403);

      // 7. HIGH-4: Per-device RBAC for non-admin Engineer assigned ONLY to dev-com4-rtu
      const rolesList = (await reqJson(baseUrl, 'GET', `/api/modules/rbac-admin/roles?projectId=${encodeURIComponent(PROJECT_ID)}`, { headers: adminSess.headers })).json.items || [];
      const engRole = rolesList.find((r) => String(r.name || '').toLowerCase() === 'engineer');
      const scopedUserRes = await reqJson(baseUrl, 'POST', '/api/modules/rbac-admin/users', {
        headers: adminSess.headers,
        body: { projectId: PROJECT_ID, username: 'eng_rtu_only', password: 'ScopedEng#2026', roleId: engRole.id, active: true, features: ['communication'], devices: ['dev-com4-rtu'] },
      });
      assert.ok(scopedUserRes.status === 200 || scopedUserRes.status === 201);
      const scopedEngSess = await rbacLogin(baseUrl, PROJECT_ID, 'eng_rtu_only', 'ScopedEng#2026');
      const scopedCat = await reqJson(baseUrl, 'GET', '/api/runtime-license/tag-quota/catalog', { headers: scopedEngSess.headers });
      assert.equal(scopedCat.status, 200);
      assert.deepEqual(scopedCat.json.devices.map((d) => d.deviceId), ['dev-com4-rtu'], 'Scoped engineer must ONLY see assigned device!');

      // 8. HIGH-3: Clearing device protocol to empty string "" MUST be blocked (403 DEVICE_PROTOCOL_LOCKED)
      const clearProto = await reqJson(baseUrl, 'POST', '/api/communication/settings', {
        headers: adminSess.headers,
        body: {
          config: {
            version: 1,
            devices: commNow.json.config.devices.map((d) => (d.id === 'dev-com4-rtu' ? { ...d, protocol: '' } : d)),
            mappings: commNow.json.config.mappings,
          },
        },
      });
      assert.equal(clearProto.status, 403);
      assert.equal(clearProto.json.code, 'DEVICE_PROTOCOL_LOCKED');

      // 9. HIGH-2 / MED-6: Feature Builder clearing implicit ALL featureTags, canonical alarm ID collision, invalid == threshold, and out-of-band locked rule DELETE
      const clearAllFt = await reqJson(baseUrl, 'POST', '/api/runtime-license/feature-builder/apply', {
        headers: engSess.headers,
        body: { featureTags: { 'real-time-overview': [] } },
      });
      assert.equal(clearAllFt.status, 403);
      assert.equal(clearAllFt.json.code, 'EXISTING_ASSIGNMENT_LOCKED');

      const canonicalCollision = await reqJson(baseUrl, 'POST', '/api/runtime-license/feature-builder/apply', {
        headers: engSess.headers,
        body: {
          alarmsToAdd: [{ id: `cfg_${PROJECT_ID}_base_alm_1`, tag: 'RTU1.PowerKw', operator: '>', threshold: 50, priority: 'HIGH' }],
        },
      });
      assert.equal(canonicalCollision.status, 403);
      assert.equal(canonicalCollision.json.code, 'EXISTING_ASSIGNMENT_LOCKED');

      const badEqThresh = await reqJson(baseUrl, 'POST', '/api/runtime-license/feature-builder/apply', {
        headers: engSess.headers,
        body: {
          alarmsToAdd: [{ id: 'alm_bad_eq', tag: 'RTU1.PowerKw', operator: '==', threshold: { evil: true }, priority: 'HIGH' }],
        },
      });
      assert.equal(badEqThresh.status, 400);
      assert.equal(badEqThresh.json.code, 'ALARM_INVALID_THRESHOLD');

      const oobDelAlarm = await reqJson(baseUrl, 'DELETE', `/api/modules/alarms/rules/${encodeURIComponent(`cfg_${PROJECT_ID}_base_alm_1`)}?projectId=${encodeURIComponent(PROJECT_ID)}`, {
        headers: engSess.headers,
      });
      assert.equal(oobDelAlarm.status, 403);
      assert.equal(oobDelAlarm.json.code, 'EXISTING_ASSIGNMENT_LOCKED');

      const oobBulkToggle = await reqJson(baseUrl, 'POST', '/api/modules/alarms/rules/bulk-toggle', {
        headers: engSess.headers,
        body: { projectId: PROJECT_ID, ruleIds: [`cfg_${PROJECT_ID}_base_alm_1`], enabled: false },
      });
      assert.equal(oobBulkToggle.status, 403);
      assert.equal(oobBulkToggle.json.code, 'EXISTING_ASSIGNMENT_LOCKED');

      const oobDisableHist = await reqJson(baseUrl, 'PUT', '/api/modules/historian/config', {
        headers: engSess.headers,
        body: { projectId: PROJECT_ID, enabled: 0 },
      });
      assert.equal(oobDisableHist.status, 403);
      assert.equal(oobDisableHist.json.code, 'BUILTIN_FEATURE_LOCKED');

      const oobDropHist = await reqJson(baseUrl, 'PUT', '/api/modules/historian/config', {
        headers: engSess.headers,
        body: { projectId: PROJECT_ID, mode: 'SELECTED', tags: ['RTU1.PowerKw'] },
      });
      assert.equal(oobDropHist.status, 403);
      assert.equal(oobDropHist.json.code, 'EXISTING_ASSIGNMENT_LOCKED');

      // 10. MED-4: PUT /api/projects/:id/tag-limit rejects NaN ("abc") -> 400 & below committedCount -> 403
      const nanLim = await reqJson(baseUrl, 'PUT', `/api/projects/${encodeURIComponent(PROJECT_ID)}/tag-limit`, {
        headers: adminSess.headers,
        body: { tagLimit: 'abc' },
      });
      assert.equal(nanLim.status, 400);
      assert.equal(nanLim.json.code, 'INVALID_TAG_LIMIT');

      const belowLim = await reqJson(baseUrl, 'PUT', `/api/projects/${encodeURIComponent(PROJECT_ID)}/tag-limit`, {
        headers: adminSess.headers,
        body: { tagLimit: 2 },
      });
      assert.equal(belowLim.status, 403);
      assert.equal(belowLim.json.code, 'COMMITTED_TAG_IMMUTABLE');
    });

    // ==================== TEST 5.7: CRIT-1 & MED-1 Dual-Tier External Shadow Anchor Wipe & Rollback Guard ====================
    await runTest('5.7 CRIT-1 & MED-1 Dual-Tier External Shadow Anchor Detects Full SQLite+Local-Anchor Wipe, Snapshot Rollback & Live Anchor Deletion', async () => {
      const { createCommittedTagRegistryAdapter } = await import('../modules/runtime-license/index.mjs');
      const isoDir = path.join(tempRoot, 'iso-crit1-shadow');
      mkdirSync(isoDir, { recursive: true });
      const isoDbPath = path.join(isoDir, 'runtime.sqlite');
      const isoDb = new DatabaseSync(isoDbPath);
      const fakeVaultId = `vault_crit1_${randomBytes(6).toString('hex')}`;
      const reg = createCommittedTagRegistryAdapter({
        db: isoDb,
        dataDir: isoDir,
        projectId: 'iso-crit1-proj',
        enforcer,
        getVaultId: () => fakeVaultId,
      });
      const extPaths = reg.getExternalAnchorPaths();
      try {
        // Seed 2 initial tags
        const s0 = reg.seedInitialCommittedTags(
          [
            { id: 'c1', deviceId: 'd1', tag: 'D1.A', area: 'holding', address: 0, type: 'uint16', scale: 1, offset: 0, byteOrder: 'ABCD', enabled: true },
            { id: 'c2', deviceId: 'd1', tag: 'D1.B', area: 'holding', address: 1, type: 'uint16', scale: 1, offset: 0, byteOrder: 'ABCD', enabled: true },
          ],
          { verifiedTagQuota: 10, actor: 'seed' }
        );
        assert.equal(s0.tampered, false);
        assert.equal(s0.committedCount, 2);

        // Snapshot backup of local anchor + SQLite rows BEFORE committing Tag 3
        const backupAnchor = readFileSync(reg.anchorPath);
        const backupMeta = isoDb.prepare("SELECT * FROM ngx_committed_tag_meta WHERE project_id = 'iso-crit1-proj'").get();

        // Commit Tag 3 (advances both local + external shadow anchors to count=3, seq=3)
        const s1 = reg.appendCommittedTags(
          [{ id: 'c3', deviceId: 'd1', tag: 'D1.C', area: 'holding', address: 2, type: 'uint16', scale: 1, offset: 0, byteOrder: 'ABCD', enabled: true }],
          { sourceGrantId: 'grant-c1', actor: 'eng' }
        );
        assert.equal(s1.tampered, false);
        assert.equal(s1.committedCount, 3);

        // MED-1: Delete local anchor on disk WITHOUT modifying SQLite -> non-forced verifyAndReadAll() MUST detect immediately (cache invalidated by statSig)!
        rmSync(reg.anchorPath, { force: true });
        const afterLocalDel = reg.verifyAndReadAll({ force: false });
        assert.equal(afterLocalDel.tampered, true, 'MED-1: Local anchor deletion without SQLite write MUST invalidate cache and flag tamper!');

        // CRIT-1a: Attacker wipes ngx_committed_tags + ngx_committed_tag_meta + local anchor -> MUST NOT silently re-seed!
        isoDb.prepare("DELETE FROM ngx_committed_tags WHERE project_id = 'iso-crit1-proj'").run();
        isoDb.prepare("DELETE FROM ngx_committed_tag_meta WHERE project_id = 'iso-crit1-proj'").run();
        assert.equal(reg.isSeeded(), true, 'CRIT-1: External shadow anchor MUST prevent isSeeded() from returning false!');
        assert.equal(reg.hasEverBeenInitialized(), true);
        const reseedAttempt = reg.seedInitialCommittedTags([], { verifiedTagQuota: 10, actor: 'attacker' });
        assert.equal(reseedAttempt.tampered, true, 'CRIT-1: Silent re-seed after full SQLite+local anchor wipe MUST be blocked!');

        // CRIT-1b: Snapshot rollback (restore 2-tag SQLite rows + 2-tag local anchor while external shadow anchor is at seq=3) -> MUST detect rollback!
        const { writeFileSync } = await import('node:fs');
        writeFileSync(reg.anchorPath, backupAnchor);
        isoDb.prepare(`
          INSERT INTO ngx_committed_tag_meta (project_id, committed_count, last_seq, registry_hash, updated_at)
          VALUES (?, ?, ?, ?, ?)
        `).run(backupMeta.project_id, backupMeta.committed_count, backupMeta.last_seq, backupMeta.registry_hash, backupMeta.updated_at);
        const afterRollback = reg.verifyAndReadAll({ force: true });
        assert.equal(afterRollback.tampered, true, 'CRIT-1: Snapshot rollback behind external shadow anchor MUST be detected!');
      } finally {
        isoDb.close();
        for (const p of extPaths) {
          try { rmSync(p, { force: true }); } catch {}
        }
      }
    });

    // ==================== TEST 5.5: Governance Untouched SHA-256 Verification ====================
    await runTest('5.5 Governance Untouched Files SHA-256 Exact Match (exportRuntimeZip.mjs & package.json)', async () => {
      const zipHash = createHash('sha256')
        .update(readFileSync(path.join(REPO_ROOT, 'modules', '_core', 'exportRuntimeZip.mjs')))
        .digest('hex')
        .toUpperCase();
      const pkgHash = createHash('sha256')
        .update(readFileSync(path.join(REPO_ROOT, 'package.json')))
        .digest('hex')
        .toUpperCase();
      assert.equal(zipHash, '1954068FAB499544859CB53993C32E70424F6326E2E270BF85C9E0E76715551F');
      assert.equal(pkgHash, 'C0D05B3A874757946DB6C0FFE572393C051847206A6500A4E428B3E18E2B287C');
    });
  } finally {
    if (runtimeChild) await runtimeChild.stop();
    if (licenseApp) await licenseApp.close().catch(() => {});
    await new Promise((r) => motherServer.close(r));
    licenseManager.close();
    for (const v of vaultsToClean) {
      try {
        if (existsSync(v.vaultPath)) enforcer.vaultCleanupAnchor(v.vaultPath, v.projectId);
      } catch {}
    }
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        rmSync(tempRoot, { recursive: true, force: true });
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 250));
      }
    }
  }

  console.log(`\nPhase 5 Summary: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
