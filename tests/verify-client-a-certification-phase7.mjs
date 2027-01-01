// Phase 7.3: Final End-to-End SCADA Certification — Full Client A Lifecycle E2E Suite
// Certifies the complete enterprise lifecycle end-to-end with zero mocks on the critical path:
//   Stage 1: Mother System + Central License Authority provisioning (Client A, 340 initial tags across 2 devices, Primary+Standby HA 2 seats) + Hardened Installer (.exe)
//   Stage 2: Primary (PC-1) + Standby (PC-2) silent install, Fail-Closed Pre-Activation Gate, Online Activation (Seat 1), Air-Gap Hybrid-KEM Activation (Seat 2), PC-3 Blocked (403 SEAT_LIMIT_EXCEEDED) + Cross-PC Clone Blocked + Audit Hash-Chain Verified
//   Stage 3: 100% Fixed-Offline Forever Cold Reboot (Central License Server permanently shut down) + Primary<->Standby Mutual PQC LAN Pair Sync + Duplicate-Seat IEC 62443 Safety Grace
//   Stage 4: Year-1 +20 Triple-Hybrid PQC Tag Limit Unlock (340 -> 360) 100% Offline on Primary + Standby LAN Auto-Sync (Zero Restart)
//   Stage 5: Multi-Device 12+8 Dynamic Tag Selection (12 on COM4 RTU + 8 on Modbus TCP = 20, 340 -> 360 Cap) & Permanent Commit (Zero Restart)
//   Stage 6: Standalone Continue to Feature Builder Live Across All 8 Built-In Modules (Historian, Alarms, Trends, Reports, Tag List, Scheduler, Recipes, Ask AI) + Post-Upgrade Offline Cold Reboot
//   Stage 7: Replay (409 ALREADY_USED / 401 REPLAY_DETECTED), Immutability/Register-Swap, Direct SQLite Tamper, Runtime File Tamper Fail-Closed & Governance SHA-256 Exact Match

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { createSqliteLicenseRepository } from '../license-server/adapters/sqlite/sqliteRepository.mjs';
import { createLocalKeyVaultAdapter } from '../license-server/adapters/vault/localKeyVaultAdapter.mjs';
import { createLicenseAuthorityApp } from '../license-server/index.mjs';
import { buildRunnableProjectZip } from '../modules/_core/exportRuntimeZip.mjs';
import { createLicenseManagerModule } from '../modules/license-manager/index.mjs';
import {
  createCommittedTagRegistryAdapter,
  createRuntimeLicenseModule,
  PEER_SYNC_AUTH_HEADERS,
  REDUNDANT_PEER_SYNC_SCHEMA,
  signPeerLicenseSync,
} from '../modules/runtime-license/index.mjs';
import { loadNativeLicenseEnforcer } from '../packaging/hardened-installer/index.mjs';
import { validateConfig } from '../server/communication/config.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

const ADMIN_API_TOKEN = `ngx_p7_cert_admin_${randomBytes(24).toString('hex')}`;
const VAULT_PASSPHRASE = `ngx_p7_cert_vault_${randomBytes(24).toString('hex')}`;
const KEY_PEPPER = `ngx_p7_cert_pepper_${randomBytes(24).toString('hex')}`;
const CLUSTER_SECRET = `ngx_p7_cert_cluster_${randomBytes(16).toString('hex')}`;

let passed = 0;
let failed = 0;

async function runStage(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    passed += 1;
    console.log(`  [PASS] ${name} (${Date.now() - t0}ms)`);
  } catch (err) {
    failed += 1;
    console.error(`  [FAIL] ${name} (${Date.now() - t0}ms)`);
    console.error(`         ${err?.stack || err}`);
  }
}

function makeHardwareSample(seed) {
  return {
    tpmEkHash: `tpm-cert-${seed}-aabbccddeeff00112233`,
    motherboardUuid: `77777777-8888-4444-9999-${seed.replace(/[^a-f0-9]/gi, '').padStart(12, '0').slice(0, 12)}`,
    motherboardSerial: `MB-CERT-${seed}-998877`,
    systemDiskSerial: `NVME-CERT-${seed}-445566`,
    osMachineGuid: `guid-cert-${seed}-112233445566`,
    cpuSignature: 'Intel64-Family-6-Model-154',
    isVm: false,
    hostname: `CLIENT-A-${seed.toUpperCase()}`,
    osInfo: 'Windows 11 Enterprise LTSC 2024',
  };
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

async function waitForHealth(baseUrl, timeoutMs = 25000, childCtx = null) {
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

function buildClientAInitialMappings() {
  const mappings = [];
  // 200 tags on Device 1 (COM4 Modbus RTU)
  for (let i = 1; i <= 200; i += 1) {
    const pad = String(i).padStart(3, '0');
    const writable = i % 25 === 0;
    mappings.push({
      id: `ca_rtu_${pad}`,
      deviceId: 'dev-com4-rtu',
      tag: `RTU1.Tag${pad}`,
      area: 'holding',
      address: i - 1,
      type: 'uint16',
      unit: writable ? 'RPM' : 'Hz',
      access: writable ? 'read-write' : 'read',
      ...(writable ? { writeEnabled: true, writeFunctionCode: 6, writeMin: 0, writeMax: 3000 } : {}),
      enabled: true,
    });
  }
  // 140 tags on Device 2 (Modbus TCP)
  for (let i = 1; i <= 140; i += 1) {
    const pad = String(i).padStart(3, '0');
    const writable = i % 20 === 0;
    mappings.push({
      id: `ca_tcp_${pad}`,
      deviceId: 'dev-plc2-tcp',
      tag: `PLC2.Tag${pad}`,
      area: 'holding',
      address: i - 1,
      type: 'uint16',
      unit: writable ? '%' : 'C',
      access: writable ? 'read-write' : 'read',
      ...(writable ? { writeEnabled: true, writeFunctionCode: 6, writeMin: 0, writeMax: 100 } : {}),
      enabled: true,
    });
  }
  assert.equal(mappings.length, 340);
  return mappings;
}

function buildYear1ExpansionSelections() {
  const selections = [];
  // 12 new tags on Device 1 (COM4 Modbus RTU)
  for (let i = 1; i <= 12; i += 1) {
    const pad = String(i).padStart(2, '0');
    const writable = i >= 11; // RTU1.Y1_Exp11 & RTU1.Y1_Exp12 writable
    const tagName = `RTU1.Y1_Exp${pad}`;
    selections.push({
      deviceId: 'dev-com4-rtu',
      tagName,
      mapping: {
        tag: tagName,
        area: 'holding',
        address: 500 + i,
        type: 'uint16',
        unit: writable ? 'RPM' : 'kW',
        access: writable ? 'read-write' : 'read',
        ...(writable ? { writeEnabled: true, writeMin: 0, writeMax: 3600 } : {}),
      },
    });
  }
  // 8 new tags on Device 2 (Modbus TCP)
  for (let i = 1; i <= 8; i += 1) {
    const pad = String(i).padStart(2, '0');
    const writable = i >= 7; // PLC2.Y1_Exp07 & PLC2.Y1_Exp08 writable
    const tagName = `PLC2.Y1_Exp${pad}`;
    selections.push({
      deviceId: 'dev-plc2-tcp',
      tagName,
      mapping: {
        tag: tagName,
        area: 'holding',
        address: 600 + i,
        type: 'uint16',
        unit: writable ? '%' : 'bar',
        access: writable ? 'read-write' : 'read',
        ...(writable ? { writeEnabled: true, writeMin: 0, writeMax: 100 } : {}),
      },
    });
  }
  assert.equal(selections.length, 20);
  return selections;
}

async function main() {
  console.log('\n=== Phase 7.3 Final End-to-End SCADA Certification: Full Client A Lifecycle (340 -> +20 -> 360) ===\n');

  mkdirSync(path.join(REPO_ROOT, 'data'), { recursive: true });
  const tempRoot = mkdtempSync(path.join(REPO_ROOT, 'data', '.tmp-phase7-cert-'));
  const lsDataDir = path.join(tempRoot, 'license-server');
  const motherDataDir = path.join(tempRoot, 'mother-data');
  const pc1InstallDir = path.join(tempRoot, 'pc1-primary-installed');
  const pc2InstallDir = path.join(tempRoot, 'pc2-standby-installed');

  const uniqueSuffix = randomBytes(4).toString('hex');
  const PROJECT_ID = `client-a-scada-${uniqueSuffix}`;
  const PROJECT_NAME = 'Client A Chiller & VFD Plant SCADA';

  const BASE_QUOTA = 340;
  const YEAR1_DELTA = 20;
  const FINAL_QUOTA = BASE_QUOTA + YEAR1_DELTA; // 360

  const enforcer = loadNativeLicenseEnforcer();
  const vaultsToClean = [];
  const externalCommittedAnchorsToClean = new Set();

  // 1. Setup Central License Authority
  const authorityDbPath = path.join(lsDataDir, 'authority.sqlite');
  const keyVault = createLocalKeyVaultAdapter({
    vaultDir: path.join(lsDataDir, 'vault'),
    masterSecret: VAULT_PASSPHRASE,
    keyHashingPepper: KEY_PEPPER,
  });
  let licenseApp = null;
  const licenseServerPort = await getFreePort();
  let licenseServerUrl = `http://127.0.0.1:${licenseServerPort}`;

  const authRepo = createSqliteLicenseRepository({ dbPath: authorityDbPath });
  licenseApp = await createLicenseAuthorityApp({
    repository: authRepo,
    keyVault,
    adminApiToken: ADMIN_API_TOKEN,
    logger: { error: () => {}, warn: () => {}, log: () => {} },
  });
  const lsAddr = await licenseApp.listen(licenseServerPort, '127.0.0.1');
  licenseServerUrl = `http://127.0.0.1:${lsAddr.port}`;

  // 2. Setup Mother System License Manager with REAL untouched exportRuntimeZip.mjs
  const initialDevices = [
    {
      id: 'dev-com4-rtu',
      name: 'VFD Panel 1 (COM4 Modbus RTU)',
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
      id: 'dev-plc2-tcp',
      name: 'Chiller PLC 2 (Modbus TCP)',
      protocol: 'modbus-tcp',
      host: '127.0.0.1',
      port: 1502,
      unitId: 2,
      enabled: true,
    },
  ];
  const initialMappings = buildClientAInitialMappings();
  const clientAProject = {
    id: PROJECT_ID,
    name: PROJECT_NAME,
    type: 'industrial',
    designMode: 'modular',
    tagLimit: BASE_QUOTA,
  };

  const licenseManager = createLicenseManagerModule({
    dataDir: motherDataDir,
    getProjectMeta: (pid) => (pid === PROJECT_ID ? clientAProject : null),
    listLocalProjects: () => [clientAProject],
    exportRunnableZip: async ({ exportMode, includeCatalog }) =>
      buildRunnableProjectZip({
        projectRoot: REPO_ROOT,
        project: clientAProject,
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
            redundancy: false, // Intentionally unbundled to prove 403 FEATURE_NOT_BUNDLED
          },
          historian: {
            intervalMs: 1000,
            covDeadband: 0,
            retentionDays: 30,
            tags: ['RTU1.Tag001', 'PLC2.Tag001'],
          },
          alarms: {
            rules: [
              { id: 'ca_base_alm_1', name: 'Baseline Chiller High Temp', tag: 'PLC2.Tag001', operator: '>', threshold: 30, priority: 'HIGH', enabled: true },
            ],
          },
          trends: {
            defaultRange: '1h',
            defaultTags: ['RTU1.Tag001'],
          },
          featureTags: {
            historian: ['RTU1.Tag001', 'PLC2.Tag001'],
            trends: ['RTU1.Tag001'],
          },
        },
        exportMode: exportMode || 'standard',
        includeCatalog: Boolean(includeCatalog),
      }),
    resolveBuilderSession: () => ({
      authenticated: true,
      user: { id: 'admin-cert', username: 'ngx_chief_admin', role: 'Admin', is_admin: true },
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
  const motherAdminHeaders = { Origin: motherBaseUrl, 'Sec-Fetch-Site': 'same-origin' };

  let licenseId = '';
  let rawInstallLicenseKey = '';
  let year1OfflineQuotaToken = '';
  let installerExePath = '';
  let vendorPublicKey = null;
  let pc1Port = await getFreePort();
  let pc1BaseUrl = `http://127.0.0.1:${pc1Port}`;
  let pc1Child = null;
  let pc1VaultId = '';

  let adminSess = null;
  let engSess = null;
  let opSess = null;
  let viewSess = null;

  const year1Selections = buildYear1ExpansionSelections();

  try {
    // =========================================================================
    // STAGE 1: Provision Client A (340 tags, Primary+Standby HA) & Build Hardened Installer (.exe)
    // =========================================================================
    await runStage('Stage 1: Mother System + Central License Authority provision Client A (340 tags, Primary+Standby) & build Hardened .exe', async () => {
      const cfg = await reqJson(motherBaseUrl, 'PUT', '/api/license-manager/config', {
        headers: motherAdminHeaders,
        body: { licenseServerUrl, adminApiToken: ADMIN_API_TOKEN },
      });
      assert.equal(cfg.status, 200);

      const custRes = await reqJson(motherBaseUrl, 'POST', '/api/license-manager/customers', {
        headers: motherAdminHeaders,
        body: { customerCode: `CLIENT-A-${uniqueSuffix}`, companyName: 'Client A Industrial Manufacturing Ltd' },
      });
      assert.equal(custRes.status, 201);
      const customerId = custRes.json.customer.customerId;

      const projRes = await reqJson(motherBaseUrl, 'POST', '/api/license-manager/projects', {
        headers: motherAdminHeaders,
        body: { customerId, projectId: PROJECT_ID, projectName: PROJECT_NAME, defaultTagLimit: BASE_QUOTA },
      });
      assert.equal(projRes.status, 201);

      const licRes = await reqJson(motherBaseUrl, 'POST', '/api/license-manager/licenses', {
        headers: motherAdminHeaders,
        body: {
          customerId,
          projectId: PROJECT_ID,
          redundancyMode: 'primary_standby',
          maxSeats: 2,
          baseTagLimit: BASE_QUOTA,
          licenseType: 'perpetual',
          allowOfflineForever: true,
          allowAirgapActivation: true,
          allowVm: true,
          poNumber: 'PO-CLIENT-A-INITIAL-340',
        },
      });
      assert.equal(licRes.status, 201, `License issuance failed: ${licRes.text}`);
      licenseId = licRes.json.license.licenseId;
      rawInstallLicenseKey = licRes.json.licenseKey;
      assert.ok(rawInstallLicenseKey.startsWith('NGX-LIC-'));

      // Export real compiled Hardened Windows Installer (.exe)
      const exportRes = await reqJson(motherBaseUrl, 'POST', '/api/license-manager/installer/export', {
        headers: motherAdminHeaders,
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
      const build = exportRes.json.build;
      installerExePath = path.join(motherDataDir, 'hardened-installers', build.buildId, build.installerFilename);
      assert.equal(existsSync(installerExePath), true, 'Compiled Setup.exe must exist on disk');

      const pubRes = await reqJson(motherBaseUrl, 'GET', '/api/license-manager/public-keys', { headers: motherAdminHeaders });
      vendorPublicKey = pubRes.json.keys.find((k) => k.keyId === pubRes.json.activeKeyId);
      assert.ok(vendorPublicKey && vendorPublicKey.ed25519PublicPem && vendorPublicKey.mlDsa65PublicPem && vendorPublicKey.slhDsaPublicPem);
    });

    // =========================================================================
    // STAGE 2: Primary (PC-1) + Standby (PC-2) Install, Fail-Closed Gate, Activation & PC-3 Blocked
    // =========================================================================
    await runStage('Stage 2: Primary (PC-1) + Standby (PC-2) install, Pre-Activation Gate, Seat 1 Online + Seat 2 Air-Gap KEM, PC-3 Blocked & Audit Chain', async () => {
      // Silently extract the SAME signed installer onto PC-1 Primary and PC-2 Standby
      execFileSync(installerExePath, ['/S', `/D=${pc1InstallDir}`, '/NO-REGISTRY'], { stdio: 'pipe', timeout: 60000 });
      execFileSync(installerExePath, ['/S', `/D=${pc2InstallDir}`, '/NO-REGISTRY'], { stdio: 'pipe', timeout: 60000 });

      // Compiled Rust Triple-Hybrid PQC runtime integrity verification on both installs
      const int1 = enforcer.verifyInstalledRuntime(pc1InstallDir, vendorPublicKey);
      const int2 = enforcer.verifyInstalledRuntime(pc2InstallDir, vendorPublicKey);
      assert.equal(int1.ok, true, `PC-1 runtime integrity failed: ${int1.error}`);
      assert.equal(int2.ok, true, `PC-2 runtime integrity failed: ${int2.error}`);

      // Zero secrets bundled check
      assert.equal(existsSync(path.join(pc1InstallDir, '.env')), false);
      assert.equal(existsSync(path.join(pc1InstallDir, 'data', 'license-vault.sqlite')), false);
      assert.equal(existsSync(path.join(pc1InstallDir, 'data', 'vendor-ed25519.key')), false);

      // Boot live PC-1 Primary BEFORE activation -> MUST be fail-closed UNACTIVATED_GATE
      pc1Child = startRuntimeChild(pc1InstallDir, pc1Port);
      const preHealth = await waitForHealth(pc1BaseUrl, 25000, pc1Child);
      assert.equal(preHealth.license.enforced, true);
      assert.equal(preHealth.license.activated, false);
      assert.equal(preHealth.license.allowRuntimeStart, false);
      assert.equal(preHealth.license.mode, 'UNACTIVATED_GATE');
      assert.deepEqual(preHealth.loadedModules, [], 'ZERO SCADA modules may start before activation');

      for (const blocked of ['/api/runtime/bootstrap', '/api/communication/settings', '/api/projects']) {
        const bRes = await reqJson(pc1BaseUrl, 'GET', blocked);
        assert.equal(bRes.status, 403, `Expected 403 on ${blocked} before activation`);
        assert.equal(bRes.json?.code, 'LICENSE_ACTIVATION_REQUIRED');
      }

      // Activate PC-1 Primary (Seat 1) online via Central License Authority
      const act1 = await reqJson(pc1BaseUrl, 'POST', '/api/runtime-license/activate/online', {
        headers: { Origin: pc1BaseUrl, 'Sec-Fetch-Site': 'same-origin' },
        body: { licenseServerUrl, licenseKey: rawInstallLicenseKey, seatRole: 'primary' },
      });
      assert.equal(act1.status, 200, `PC-1 online activation failed: ${act1.text}`);
      assert.equal(act1.json.allowRuntimeStart, true);
      assert.equal(act1.json.status.mode, 'ACTIVE_OFFLINE');
      assert.equal(act1.json.status.seat.seatNumber, 1);
      assert.equal(act1.json.status.seat.seatRole, 'primary');
      assert.equal(act1.json.status.seat.verifiedTagLimit, BASE_QUOTA);

      const pc1VaultPath = path.join(pc1InstallDir, 'data', 'license-vault.sqlite');
      vaultsToClean.push({ vaultPath: pc1VaultPath, projectId: PROJECT_ID });
      const vStatus = enforcer.vaultStatus({
        vaultPath: pc1VaultPath,
        projectId: PROJECT_ID,
        vendorPublicKey,
        useRegistryAnchor: false,
        nowMs: Date.now(),
      });
      pc1VaultId = vStatus?.vaultId || '';

      // Confirm modules unlocked LIVE without restart & all 340 initial tags seeded into ngx_committed_tags!
      const postHealth = await reqJson(pc1BaseUrl, 'GET', '/api/health');
      assert.equal(postHealth.json.license.activated, true);
      assert.ok(postHealth.json.loadedModules.includes('alarms'));
      assert.ok(postHealth.json.loadedModules.includes('historian'));

      const pc1Db = new DatabaseSync(path.join(pc1InstallDir, 'data', 'runtime.sqlite'));
      try {
        const seededCount = Number(pc1Db.prepare('SELECT COUNT(*) AS c FROM ngx_committed_tags WHERE project_id = ?').get(PROJECT_ID).c);
        assert.equal(seededCount, BASE_QUOTA, `All ${BASE_QUOTA} initial tags must be seeded into ngx_committed_tags`);
      } finally {
        pc1Db.close();
      }

      // Activate PC-2 Standby (Seat 2) via Air-Gap Hybrid-KEM `.req` -> Portal -> `.ngxlic` sealedEnvelope
      const { createNativeEnforcerAdapter } = await import('../modules/runtime-license/adapters/nativeEnforcerAdapter.mjs');
      const baseEnforcerAdapter = createNativeEnforcerAdapter({ runtimeRoot: REPO_ROOT });
      const pc2Hw = makeHardwareSample('pc2standby');
      const pc3Hw = makeHardwareSample('pc3rogue');
      const pc2Policy = JSON.parse(readFileSync(path.join(pc2InstallDir, 'config', 'runtime-license-policy.json'), 'utf8'));

      const pc2Mod = createRuntimeLicenseModule({
        runtimeRoot: pc2InstallDir,
        dataDir: path.join(pc2InstallDir, 'data'),
        policy: pc2Policy,
        enforcer: { ...baseEnforcerAdapter, collectNativeHardware: () => pc2Hw },
        useRegistryAnchor: false,
        healthCheckIntervalMs: 0,
        peerSyncIntervalMs: 0,
      });
      vaultsToClean.push({ vaultPath: path.join(pc2InstallDir, 'data', 'license-vault.sqlite'), projectId: PROJECT_ID });

      const pc2Boot = await pc2Mod.initializeColdBoot();
      assert.equal(pc2Boot.mode, 'UNACTIVATED_GATE');

      const reqOut = pc2Mod.service.generateAirGapRequest({ licenseKey: rawInstallLicenseKey, seatRole: 'standby' });
      assert.equal(reqOut.ok, true);
      assert.equal(reqOut.encrypted, true);
      assert.equal(reqOut.requestDocument.format, 'ngxreq.v2');
      assert.ok(!JSON.stringify(reqOut.requestDocument).includes(rawInstallLicenseKey), '.req must never contain plaintext license key');

      const portalRes = await reqJson(licenseServerUrl, 'POST', '/api/v1/activate/airgap', { body: reqOut.requestDocument });
      assert.equal(portalRes.status, 200, `PC-2 air-gap portal failed: ${portalRes.text}`);
      assert.equal(portalRes.json.seat.seatNumber, 2);
      assert.equal(portalRes.json.seat.seatRole, 'standby');
      assert.ok(portalRes.json.sealedEnvelope);

      // PC-3 Rogue Machine tries to activate with Client A's key -> BLOCKED 403 SEAT_LIMIT_EXCEEDED!
      const pc3Blocked = await reqJson(licenseServerUrl, 'POST', '/api/v1/activate', {
        body: { licenseKey: rawInstallLicenseKey, projectId: PROJECT_ID, seatRole: 'standby', hardware: pc3Hw },
      });
      assert.equal(pc3Blocked.status, 403, `Expected PC-3 403 SEAT_LIMIT_EXCEEDED, got ${pc3Blocked.status}`);
      assert.equal(pc3Blocked.json.code, 'SEAT_LIMIT_EXCEEDED');

      // PC-3 tries to clone PC-2's certificate offline -> BLOCKED 403 HARDWARE_BINDING_MISMATCH!
      const pc3CloneMod = createRuntimeLicenseModule({
        runtimeRoot: tempRoot,
        dataDir: path.join(tempRoot, 'pc3-clone-data'),
        policy: { ...pc2Policy, verifyBundleIntegrityOnBoot: false },
        enforcer: { ...baseEnforcerAdapter, collectNativeHardware: () => pc3Hw },
        useRegistryAnchor: false,
        healthCheckIntervalMs: 0,
        peerSyncIntervalMs: 0,
      });
      await pc3CloneMod.initializeColdBoot();
      await assert.rejects(
        () => pc3CloneMod.service.importAirGapLicense({ licenseDocument: portalRes.json.certificate }),
        (err) => err.status === 403 && err.code === 'HARDWARE_BINDING_MISMATCH'
      );
      pc3CloneMod.close();

      // PC-2 imports its authentic Hybrid-KEM sealed `.ngxlic` offline -> ACTIVE_OFFLINE Seat 2!
      const pc2Imp = await pc2Mod.service.importAirGapLicense({
        licenseContent: JSON.stringify({ sealedEnvelope: portalRes.json.sealedEnvelope }),
      });
      assert.equal(pc2Imp.ok, true);
      assert.equal(pc2Imp.status.mode, 'ACTIVE_OFFLINE');
      assert.equal(pc2Imp.status.seat.seatNumber, 2);
      assert.equal(pc2Imp.status.seat.verifiedTagLimit, BASE_QUOTA);
      pc2Mod.close();

      // Mother System Admin issues Year-1 +20 Tag Limit Unlock (340 -> 360) for offline site delivery
      const y1UnlockRes = await reqJson(motherBaseUrl, 'POST', `/api/license-manager/licenses/${encodeURIComponent(licenseId)}/unlock-tags`, {
        headers: motherAdminHeaders,
        body: {
          deltaTags: YEAR1_DELTA,
          scope: 'license_all_seats',
          poNumber: 'PO-CLIENT-A-YEAR1-PLUS20',
          note: 'Year-1 plant expansion: 12 COM4 RTU + 8 Modbus TCP tags',
        },
      });
      assert.equal(y1UnlockRes.status, 201, `Year-1 +20 unlock issue failed: ${y1UnlockRes.text}`);
      assert.equal(y1UnlockRes.json.unlock.previousTagLimit, BASE_QUOTA);
      assert.equal(y1UnlockRes.json.unlock.newTagLimit, FINAL_QUOTA);
      year1OfflineQuotaToken = y1UnlockRes.json.offlineQuotaToken;
      assert.ok(year1OfflineQuotaToken.startsWith('NGX-PQC-QUOTA-V2.'));

      // Verify Central License Authority hash-chained audit log integrity (including PC-3 denial!)
      const auditVerify = await reqJson(motherBaseUrl, 'GET', '/api/license-manager/audit/verify', { headers: motherAdminHeaders });
      assert.equal(auditVerify.status, 200);
      assert.equal(auditVerify.json.ok, true, 'Central License Authority hash-chained audit log MUST verify valid');
      assert.ok(auditVerify.json.verifiedCount >= 5);
    });

    // =========================================================================
    // STAGE 3: 100% Fixed-Offline Forever Cold Reboot + Primary<->Standby LAN Pair Sync
    // =========================================================================
    await runStage('Stage 3: Central License Server permanently OFF -> PC-1 Cold Reboot 100% Offline + Primary<->Standby LAN PQC Sync & Duplicate-Seat Grace', async () => {
      // PERMANENTLY shut down Central License Authority!
      await licenseApp.close();
      licenseApp = null;

      // Cold-reboot PC-1 Primary with ZERO license server / ZERO internet
      await pc1Child.stop();
      pc1Child = startRuntimeChild(pc1InstallDir, pc1Port);
      const rebootHealth = await waitForHealth(pc1BaseUrl, 25000, pc1Child);
      assert.equal(rebootHealth.ok, true);
      assert.equal(rebootHealth.license.activated, true);
      assert.equal(rebootHealth.license.allowRuntimeStart, true);
      assert.equal(rebootHealth.license.mode, 'ACTIVE_OFFLINE');
      assert.equal(rebootHealth.license.verifiedTagLimit, BASE_QUOTA);
      assert.ok(rebootHealth.loadedModules.includes('historian') && rebootHealth.loadedModules.includes('alarms'));

      // Unauthenticated post-activation /status must remain minimal (zero seat/HW leakage)
      const pubSt = await reqJson(pc1BaseUrl, 'GET', '/api/runtime-license/status');
      assert.equal(pubSt.status, 200);
      assert.equal(pubSt.json.mode, 'ACTIVE_OFFLINE');
      assert.equal(pubSt.json.seat, undefined);

      // Login RBAC Admin & create Engineer, Operator, Viewer users on live offline PC-1
      adminSess = await rbacLogin(pc1BaseUrl, PROJECT_ID, 'admin', 'NGXAdmin@123');
      const rolesRes = await reqJson(pc1BaseUrl, 'GET', `/api/modules/rbac-admin/roles?projectId=${encodeURIComponent(PROJECT_ID)}`, {
        headers: adminSess.headers,
      });
      const roles = rolesRes.json.items || rolesRes.json.roles || [];

      async function createUserForRole(roleName, username, password, features) {
        let role = roles.find((r) => String(r.name || '').toLowerCase() === roleName.toLowerCase());
        if (!role) {
          const cr = await reqJson(pc1BaseUrl, 'POST', '/api/modules/rbac-admin/roles', {
            headers: adminSess.headers,
            body: { projectId: PROJECT_ID, name: roleName, description: `${roleName} role` },
          });
          role = cr.json.role;
        }
        const cu = await reqJson(pc1BaseUrl, 'POST', '/api/modules/rbac-admin/users', {
          headers: adminSess.headers,
          body: { projectId: PROJECT_ID, username, password, roleId: role.id, active: true, features, devices: ['dev-com4-rtu', 'dev-plc2-tcp'] },
        });
        assert.ok(cu.status === 200 || cu.status === 201, `Create user ${username} failed: ${cu.text}`);
        return rbacLogin(pc1BaseUrl, PROJECT_ID, username, password);
      }

      engSess = await createUserForRole('Engineer', 'client_a_eng', 'ClientAEng#2026', [
        'communication', 'historian', 'alarms', 'trends', 'reports', 'tag-list', 'scheduler', 'recipes', 'ask-ai', 'real-time-overview',
      ]);
      opSess = await createUserForRole('Operator', 'client_a_op', 'ClientAOp#2026', ['real-time-overview', 'alarms', 'trends']);
      viewSess = await createUserForRole('Viewer', 'client_a_view', 'ClientAView#2026', ['real-time-overview', 'trends']);

      const sumPre = await reqJson(pc1BaseUrl, 'GET', '/api/runtime-license/tag-quota/summary', { headers: engSess.headers });
      assert.equal(sumPre.status, 200);
      assert.equal(sumPre.json.verifiedTagQuota, BASE_QUOTA);
      assert.equal(sumPre.json.committedCount, BASE_QUOTA);
      assert.equal(sumPre.json.remainingSlots, 0);
      assert.equal(sumPre.json.tamperDetected, false);
    });

    // =========================================================================
    // STAGE 4: Year-1 +20 Offline PQC Unlock (340 -> 360) + Standby LAN Auto-Sync (Zero Restart)
    // =========================================================================
    let pidBeforeYear1 = pc1Child.child.pid;
    let appliedYear1GrantId = '';

    await runStage('Stage 4: Year-1 +20 Triple-Hybrid PQC Unlock (340 -> 360) 100% Offline + RBAC + Standby LAN Auto-Sync (Zero Restart)', async () => {
      pidBeforeYear1 = pc1Child.child.pid;

      // RBAC guard: Operator & Viewer blocked (403 ENGINEER_OR_ADMIN_REQUIRED)
      for (const blockedSess of [opSess, viewSess]) {
        const res = await reqJson(pc1BaseUrl, 'POST', '/api/runtime-license/unlock-tag-limit', {
          headers: blockedSess.headers,
          body: { offlineQuotaToken: year1OfflineQuotaToken },
        });
        assert.equal(res.status, 403);
        assert.equal(res.json.code, 'ENGINEER_OR_ADMIN_REQUIRED');
      }

      // Engineer applies Year-1 +20 token 100% OFFLINE on live PC-1 Primary
      const applyRes = await reqJson(pc1BaseUrl, 'POST', '/api/runtime-license/unlock-tag-limit', {
        headers: engSess.headers,
        body: { offlineQuotaToken: year1OfflineQuotaToken },
      });
      assert.equal(applyRes.status, 200, `Year-1 offline unlock failed: ${applyRes.text}`);
      assert.equal(applyRes.json.receipt.previousTagLimit, BASE_QUOTA);
      assert.equal(applyRes.json.receipt.deltaTags, YEAR1_DELTA);
      assert.equal(applyRes.json.receipt.newTagLimit, FINAL_QUOTA);
      assert.equal(applyRes.json.receipt.appliedBy, 'client_a_eng');
      assert.equal(applyRes.json.verifiedTagLimit, FINAL_QUOTA);
      appliedYear1GrantId = applyRes.json.receipt.grantId;
      assert.equal(pc1Child.child.pid, pidBeforeYear1, 'PC-1 Primary must NOT restart on Year-1 unlock');

      // Verify Standby LAN Auto-Sync + Mutual PQC Pair Verification + Replay + Duplicate-Seat Grace
      const pairRepo = createSqliteLicenseRepository({ dbPath: path.join(tempRoot, 'pair-cert-auth.sqlite') });
      const pairAuth = await createLicenseAuthorityApp({
        repository: pairRepo,
        keyVault,
        adminApiToken: ADMIN_API_TOKEN,
        logger: { error: () => {}, warn: () => {}, log: () => {} },
      });
      const pairProjId = `client-a-ha-${uniqueSuffix}`;
      const pubBundle = await keyVault.getActiveKeyPublicBundle();
      const c2 = await pairAuth.useCases.customerProjects.createCustomer({ customerCode: `CA-HA-${uniqueSuffix}`, companyName: 'Client A HA Pair' });
      await pairAuth.useCases.customerProjects.registerProject({ customerId: c2.customerId, projectId: pairProjId, projectName: 'Client A HA', defaultTagLimit: BASE_QUOTA });
      const l2 = await pairAuth.useCases.issueInstallLicense({
        customerId: c2.customerId,
        projectId: pairProjId,
        redundancyMode: 'primary_standby',
        maxSeats: 2,
        baseTagLimit: BASE_QUOTA,
        licenseType: 'perpetual',
        allowVm: true,
      });
      const pHw = makeHardwareSample('haprimary1');
      const sHw = makeHardwareSample('hastandby2');
      const aP = await pairAuth.useCases.activateDevice.activateOnline({ licenseKey: l2.licenseKey, projectId: pairProjId, seatRole: 'primary', hardware: pHw });
      const aS = await pairAuth.useCases.activateDevice.activateOnline({ licenseKey: l2.licenseKey, projectId: pairProjId, seatRole: 'standby', hardware: sHw });
      const u20 = await pairAuth.useCases.issueTagLimitUnlock({
        licenseId: l2.license.licenseId,
        deltaTags: YEAR1_DELTA,
        scope: 'license_all_seats',
        poNumber: 'PO-CLIENT-A-HA-Y1',
      });
      await pairAuth.close(); // Central License Authority permanently OFF!

      const { createNativeEnforcerAdapter } = await import('../modules/runtime-license/adapters/nativeEnforcerAdapter.mjs');
      const pairBaseEnf = createNativeEnforcerAdapter({ runtimeRoot: REPO_ROOT });
      const pDir = path.join(tempRoot, 'ha-primary');
      const sDir = path.join(tempRoot, 'ha-standby');
      const pPort = await getFreePort();
      const sPort = await getFreePort();
      const pUrl = `http://127.0.0.1:${pPort}`;
      const sUrl = `http://127.0.0.1:${sPort}`;
      const pairPolicy = {
        schema: 'ngx.scada.runtime_license_policy.v1',
        projectId: pairProjId,
        projectName: 'Client A HA',
        requireActivation: true,
        verifyBundleIntegrityOnBoot: false,
        vendorPublicKey: pubBundle,
      };
      vaultsToClean.push({ vaultPath: path.join(pDir, 'license-vault.sqlite'), projectId: pairProjId });
      vaultsToClean.push({ vaultPath: path.join(sDir, 'license-vault.sqlite'), projectId: pairProjId });

      const pMod = createRuntimeLicenseModule({
        runtimeRoot: pDir,
        dataDir: pDir,
        policy: pairPolicy,
        enforcer: { ...pairBaseEnf, collectNativeHardware: () => pHw },
        useRegistryAnchor: false,
        healthCheckIntervalMs: 0,
        peerSyncIntervalMs: 0,
        getRedundancyClusterContext: () => ({
          enabled: true,
          clusterId: 'client-a-ha',
          localNodeId: 'ca-primary',
          clusterSecret: CLUSTER_SECRET,
          peers: [{ id: 'ca-standby', baseUrl: sUrl }],
          allowedBaseUrls: [pUrl, sUrl],
        }),
      });
      const sMod = createRuntimeLicenseModule({
        runtimeRoot: sDir,
        dataDir: sDir,
        policy: pairPolicy,
        enforcer: { ...pairBaseEnf, collectNativeHardware: () => sHw },
        useRegistryAnchor: false,
        healthCheckIntervalMs: 0,
        peerSyncIntervalMs: 0,
        getRedundancyClusterContext: () => ({
          enabled: true,
          clusterId: 'client-a-ha',
          localNodeId: 'ca-standby',
          clusterSecret: CLUSTER_SECRET,
          peers: [{ id: 'ca-primary', baseUrl: pUrl }],
          allowedBaseUrls: [pUrl, sUrl],
        }),
      });
      await pMod.initializeColdBoot();
      await sMod.initializeColdBoot();
      await pMod.service.importAirGapLicense({ certificate: aP.certificate });
      await sMod.service.importAirGapLicense({ certificate: aS.certificate });

      const sSrv = http.createServer(async (req, res) => {
        const u = new URL(req.url || '/', sUrl);
        if (!(await sMod.handleHttp(req, res, u.pathname, u))) {
          res.statusCode = 404;
          res.end();
        }
      });
      await new Promise((r) => sSrv.listen(sPort, '127.0.0.1', r));

      try {
        // Apply +20 ONLY on Primary -> auto-syncs over LAN to Standby -> both advance 340 -> 360 offline!
        const rP = await pMod.applyTagLimitUnlock({ offlineQuotaToken: u20.offlineQuotaToken }, { actor: 'client_a_eng' });
        assert.equal(rP.verifiedTagLimit, FINAL_QUOTA);
        assert.equal(sMod.getVerifiedTagLimit(), FINAL_QUOTA, 'Standby must auto-sync Year-1 +20 unlock over LAN');
        assert.equal(sMod.getPublicStatus().redundancyPair.status, 'PAIR_VERIFIED');

        // Peer-sync replay nonce attack -> 401 REPLAY_DETECTED
        const repBody = JSON.stringify({
          schema: REDUNDANT_PEER_SYNC_SCHEMA,
          projectId: pairProjId,
          nodeId: 'ca-primary',
          timestampMs: Date.now(),
          certificate: aP.certificate,
          verifiedTagLimit: FINAL_QUOTA,
          highestUnlockSeq: 1,
        });
        const tsMs = Date.now();
        const nonce = randomBytes(16).toString('hex');
        const sig = signPeerLicenseSync({
          secret: CLUSTER_SECRET,
          nodeId: 'ca-primary',
          method: 'POST',
          path: '/api/runtime-license/peer-sync',
          body: repBody,
          timestampMs: tsMs,
          nonce,
          clusterId: 'client-a-ha',
          targetNodeId: 'ca-standby',
        });
        const hdrs = {
          'Content-Type': 'application/json',
          [PEER_SYNC_AUTH_HEADERS.nodeId]: 'ca-primary',
          [PEER_SYNC_AUTH_HEADERS.timestamp]: String(tsMs),
          [PEER_SYNC_AUTH_HEADERS.nonce]: nonce,
          [PEER_SYNC_AUTH_HEADERS.signature]: sig,
          [PEER_SYNC_AUTH_HEADERS.clusterId]: 'client-a-ha',
          [PEER_SYNC_AUTH_HEADERS.targetNodeId]: 'ca-standby',
        };
        const firstSync = await reqJson(sUrl, 'POST', '/api/runtime-license/peer-sync', { headers: hdrs, body: repBody });
        assert.equal(firstSync.status, 200);
        const replaySync = await reqJson(sUrl, 'POST', '/api/runtime-license/peer-sync', { headers: hdrs, body: repBody });
        assert.equal(replaySync.status, 401);
        assert.equal(replaySync.json?.code, 'REPLAY_DETECTED');

        // Duplicate-seat LAN attack -> IEC 62443 Safety-First Grace (NEVER kills PLC I/O!)
        const dupBody = JSON.stringify({
          schema: REDUNDANT_PEER_SYNC_SCHEMA,
          projectId: pairProjId,
          nodeId: 'ca-primary',
          timestampMs: Date.now(),
          certificate: aS.certificate, // Cloned Seat 2 presented by Primary!
          verifiedTagLimit: FINAL_QUOTA,
          highestUnlockSeq: 1,
        });
        const dupTs = Date.now();
        const dupNonce = randomBytes(16).toString('hex');
        const dupSig = signPeerLicenseSync({
          secret: CLUSTER_SECRET,
          nodeId: 'ca-primary',
          method: 'POST',
          path: '/api/runtime-license/peer-sync',
          body: dupBody,
          timestampMs: dupTs,
          nonce: dupNonce,
          clusterId: 'client-a-ha',
          targetNodeId: 'ca-standby',
        });
        const dupRes = await reqJson(sUrl, 'POST', '/api/runtime-license/peer-sync', {
          headers: {
            'Content-Type': 'application/json',
            [PEER_SYNC_AUTH_HEADERS.nodeId]: 'ca-primary',
            [PEER_SYNC_AUTH_HEADERS.timestamp]: String(dupTs),
            [PEER_SYNC_AUTH_HEADERS.nonce]: dupNonce,
            [PEER_SYNC_AUTH_HEADERS.signature]: dupSig,
            [PEER_SYNC_AUTH_HEADERS.clusterId]: 'client-a-ha',
            [PEER_SYNC_AUTH_HEADERS.targetNodeId]: 'ca-standby',
          },
          body: dupBody,
        });
        assert.equal(dupRes.status, 200);
        assert.equal(dupRes.json.evaluation.duplicateSeatDetected, true);
        const sGrace = sMod.getPublicStatus();
        assert.equal(sGrace.mode, 'SAFETY_GRACE_ALARM');
        assert.equal(sGrace.grace.killPlcIo, false);
        assert.equal(sGrace.grace.keepDriversRunning, true);
      } finally {
        pMod.close();
        sMod.close();
        await new Promise((r) => sSrv.close(r));
      }
    });

    // =========================================================================
    // STAGE 5: Multi-Device 12+8 Tag Selection (340 -> 360) & Permanent Commit (Zero Restart)
    // =========================================================================
    await runStage('Stage 5: Multi-Device 12+8 Selection (12 COM4 RTU + 8 Modbus TCP = 20, 340 -> 360 Cap) & Permanent Commit (Zero Restart)', async () => {
      const cat = await reqJson(pc1BaseUrl, 'GET', '/api/runtime-license/tag-quota/catalog', { headers: engSess.headers });
      assert.equal(cat.status, 200);
      assert.equal(cat.json.verifiedTagQuota, FINAL_QUOTA);
      assert.equal(cat.json.committedCount, BASE_QUOTA);
      assert.equal(cat.json.remainingSlots, YEAR1_DELTA);
      assert.equal(cat.json.devices.length, 2);

      // Over-quota (21 > 20) MUST be rejected with 403 LICENSE_TAG_LIMIT_EXCEEDED
      const over21 = [
        ...year1Selections,
        { deviceId: 'dev-plc2-tcp', tagName: 'PLC2.Over361', mapping: { tag: 'PLC2.Over361', area: 'holding', address: 700, type: 'uint16', access: 'read' } },
      ];
      const overRes = await reqJson(pc1BaseUrl, 'POST', '/api/runtime-license/tag-quota/preview', {
        headers: engSess.headers,
        body: { selections: over21 },
      });
      assert.equal(overRes.status, 403);
      assert.equal(overRes.json.code, 'LICENSE_TAG_LIMIT_EXCEEDED');

      // Exact 12 + 8 preview -> 360 / 360, capReached: true
      const prev = await reqJson(pc1BaseUrl, 'POST', '/api/runtime-license/tag-quota/preview', {
        headers: engSess.headers,
        body: { selections: year1Selections },
      });
      assert.equal(prev.status, 200, `12+8 preview failed: ${prev.text}`);
      assert.equal(prev.json.committedCount, BASE_QUOTA);
      assert.equal(prev.json.draftCount, YEAR1_DELTA);
      assert.equal(prev.json.projectedTotal, FINAL_QUOTA);
      assert.equal(prev.json.remainingAfterDraft, 0);
      assert.equal(prev.json.capReached, true);
      assert.equal(prev.json.perDeviceCounts['dev-com4-rtu'], 12);
      assert.equal(prev.json.perDeviceCounts['dev-plc2-tcp'], 8);

      // Missing permanent confirmation -> 400
      const noConf = await reqJson(pc1BaseUrl, 'POST', '/api/runtime-license/tag-quota/commit', {
        headers: engSess.headers,
        body: { selections: year1Selections, confirmPermanentCommit: false },
      });
      assert.equal(noConf.status, 400);
      assert.equal(noConf.json.code, 'PERMANENT_COMMIT_CONFIRMATION_REQUIRED');

      // Permanent Commit (12 + 8 = 20 -> 360 total) with ZERO RESTART
      const commit = await reqJson(pc1BaseUrl, 'POST', '/api/runtime-license/tag-quota/commit', {
        headers: engSess.headers,
        body: { selections: year1Selections, confirmPermanentCommit: true },
      });
      assert.equal(commit.status, 200, `12+8 commit failed: ${commit.text}`);
      assert.equal(commit.json.addedCount, YEAR1_DELTA);
      assert.equal(commit.json.committedCount, FINAL_QUOTA);
      assert.equal(commit.json.remainingSlots, 0);
      assert.equal(commit.json.hotReload.zeroRestart, true);
      assert.equal(pc1Child.child.pid, pidBeforeYear1, 'Runtime must NOT restart on 12+8 commit');

      // Tag #361 blocked
      const extra361 = await reqJson(pc1BaseUrl, 'POST', '/api/runtime-license/tag-quota/commit', {
        headers: engSess.headers,
        body: {
          selections: [{ deviceId: 'dev-plc2-tcp', tagName: 'PLC2.Tag361', mapping: { tag: 'PLC2.Tag361', area: 'holding', address: 799, type: 'uint16' } }],
          confirmPermanentCommit: true,
        },
      });
      assert.equal(extra361.status, 403);
      assert.equal(extra361.json.code, 'LICENSE_TAG_LIMIT_EXCEEDED');

      // Validate all 360 live mappings pass CommunicationManager validateConfig()
      const commNow = await reqJson(pc1BaseUrl, 'GET', '/api/communication/settings', { headers: adminSess.headers });
      assert.equal(commNow.status, 200);
      const validated = validateConfig(commNow.json.config);
      assert.equal(validated.mappings.length, FINAL_QUOTA);
    });

    // =========================================================================
    // STAGE 6: Standalone Continue to Feature Builder Live Across All 8 Bundled Modules + Offline Reboot
    // =========================================================================
    await runStage('Stage 6: Standalone Feature Builder Live Across All 8 Built-In Modules (Zero Restart) + Post-Upgrade Offline Reboot', async () => {
      const fbState = await reqJson(pc1BaseUrl, 'GET', '/api/runtime-license/feature-builder/state', { headers: engSess.headers });
      assert.equal(fbState.status, 200);
      assert.ok(!fbState.json.builtInModuleIds.includes('redundancy'));
      assert.equal(fbState.json.committedTags.length, FINAL_QUOTA);
      assert.equal(fbState.json.newlyCommittedTags.length, YEAR1_DELTA);

      // Guard checks
      const unbundled = await reqJson(pc1BaseUrl, 'POST', '/api/runtime-license/feature-builder/apply', {
        headers: engSess.headers,
        body: { modules: { redundancy: true } },
      });
      assert.equal(unbundled.status, 403);
      assert.equal(unbundled.json.code, 'FEATURE_NOT_BUNDLED');

      const disableBuiltIn = await reqJson(pc1BaseUrl, 'POST', '/api/runtime-license/feature-builder/apply', {
        headers: engSess.headers,
        body: { modules: { historian: false } },
      });
      assert.equal(disableBuiltIn.status, 403);
      assert.equal(disableBuiltIn.json.code, 'BUILTIN_FEATURE_LOCKED');

      const dropLocked = await reqJson(pc1BaseUrl, 'POST', '/api/runtime-license/feature-builder/apply', {
        headers: engSess.headers,
        body: { historian: { tags: ['RTU1.Tag001'] } },
      });
      assert.equal(dropLocked.status, 403);
      assert.equal(dropLocked.json.code, 'EXISTING_ASSIGNMENT_LOCKED');

      const uncommitted = await reqJson(pc1BaseUrl, 'POST', '/api/runtime-license/feature-builder/apply', {
        headers: engSess.headers,
        body: { historian: { addTags: ['GHOST.Tag999'] } },
      });
      assert.equal(uncommitted.status, 403);
      assert.equal(uncommitted.json.code, 'TAG_NOT_COMMITTED');

      // Apply additive Feature Builder assignments for the 12+8 tags -> ZERO RESTART
      const allNewTagNames = year1Selections.map((s) => s.tagName);
      const applyFb = await reqJson(pc1BaseUrl, 'POST', '/api/runtime-license/feature-builder/apply', {
        headers: engSess.headers,
        body: {
          historian: { addTags: ['RTU1.Y1_Exp01', 'PLC2.Y1_Exp01'] },
          trends: { addTags: ['RTU1.Y1_Exp01', 'PLC2.Y1_Exp01'] },
          featureTags: {
            historian: ['RTU1.Tag001', 'PLC2.Tag001', 'RTU1.Y1_Exp01', 'PLC2.Y1_Exp01'],
            trends: ['RTU1.Tag001', 'RTU1.Y1_Exp01', 'PLC2.Y1_Exp01'],
            reports: [...initialMappings.map((m) => m.tag), ...allNewTagNames],
            'tag-list': [...initialMappings.map((m) => m.tag), ...allNewTagNames],
          },
          alarmsToAdd: [
            { id: 'ca_y1_alm_rtu', name: 'Year-1 VFD Overload', tag: 'RTU1.Y1_Exp01', operator: '>', threshold: 90, priority: 'CRITICAL', enabled: true },
            { id: 'ca_y1_alm_plc', name: 'Year-1 Chiller High Pressure', tag: 'PLC2.Y1_Exp01', operator: '>', threshold: 18, priority: 'HIGH', enabled: true },
          ],
        },
      });
      assert.equal(applyFb.status, 200, `Feature Builder apply failed: ${applyFb.text}`);
      assert.equal(applyFb.json.zeroRestart, true);
      assert.equal(applyFb.json.liveSync.historianUpdated, true);
      assert.equal(applyFb.json.liveSync.alarmsUpserted, 2);
      assert.equal(pc1Child.child.pid, pidBeforeYear1, 'Runtime must NOT restart on Feature Builder apply');

      // Verify ALL 8 built-in modules immediately reflect the new 12+8 tags
      const histCfg = await reqJson(pc1BaseUrl, 'GET', `/api/modules/historian/config?projectId=${encodeURIComponent(PROJECT_ID)}`, { headers: engSess.headers });
      assert.ok((histCfg.json.config?.tags || histCfg.json.tags || []).includes('RTU1.Y1_Exp01'));
      assert.ok((histCfg.json.config?.tags || histCfg.json.tags || []).includes('PLC2.Y1_Exp01'));

      const almRules = await reqJson(pc1BaseUrl, 'GET', `/api/modules/alarms/rules?projectId=${encodeURIComponent(PROJECT_ID)}`, { headers: engSess.headers });
      const rulesList = almRules.json.items || almRules.json.rules || [];
      assert.ok(rulesList.some((r) => (r.tagName || r.tag) === 'RTU1.Y1_Exp01'));
      assert.ok(rulesList.some((r) => (r.tagName || r.tag) === 'PLC2.Y1_Exp01'));
      assert.ok(rulesList.some((r) => (r.tagName || r.tag) === 'PLC2.Tag001'), 'Locked baseline alarm rule preserved');

      const trendTags = await reqJson(pc1BaseUrl, 'GET', `/api/modules/trends/tags?projectId=${encodeURIComponent(PROJECT_ID)}`, { headers: engSess.headers });
      const flatTrends = (trendTags.json.devices || []).flatMap((d) => (d.tags || []).map((t) => t.tag));
      assert.ok(flatTrends.includes('RTU1.Y1_Exp01') && flatTrends.includes('PLC2.Y1_Exp01'));

      const repRes = await reqJson(pc1BaseUrl, 'GET', `/api/modules/reports/overview?projectId=${encodeURIComponent(PROJECT_ID)}&range=1h`, { headers: engSess.headers });
      assert.equal(repRes.status, 200);
      assert.ok(JSON.stringify(repRes.json).includes('RTU1.Y1_Exp01') && JSON.stringify(repRes.json).includes('PLC2.Y1_Exp01'));

      const tlRes = await reqJson(pc1BaseUrl, 'GET', `/api/modules/tag-list/tags?projectId=${encodeURIComponent(PROJECT_ID)}&limit=500`, { headers: engSess.headers });
      const tlNames = (tlRes.json.items || tlRes.json.tags || []).map((t) => t.tag);
      assert.equal(tlNames.length, FINAL_QUOTA);
      assert.ok(tlNames.includes('RTU1.Y1_Exp12') && tlNames.includes('PLC2.Y1_Exp08'));

      const schRes = await reqJson(pc1BaseUrl, 'GET', `/api/modules/scheduler/writable-tags?projectId=${encodeURIComponent(PROJECT_ID)}`, { headers: engSess.headers });
      const schNames = (schRes.json.tags || schRes.json.items || []).map((t) => t.tag);
      assert.ok(schNames.includes('RTU1.Y1_Exp11') && schNames.includes('PLC2.Y1_Exp08'));

      const recRes = await reqJson(pc1BaseUrl, 'GET', `/api/modules/recipes/tags?projectId=${encodeURIComponent(PROJECT_ID)}`, { headers: engSess.headers });
      assert.ok(JSON.stringify(recRes.json).includes('RTU1.Y1_Exp12') && JSON.stringify(recRes.json).includes('PLC2.Y1_Exp07'));

      const aiRes = await reqJson(pc1BaseUrl, 'GET', `/api/modules/ask-ai/status?projectId=${encodeURIComponent(PROJECT_ID)}`, { headers: engSess.headers });
      assert.equal(aiRes.status, 200);

      // Post-upgrade 100% offline cold reboot preserves all 360 committed tags & quota cleanly
      await pc1Child.stop();
      pc1Child = startRuntimeChild(pc1InstallDir, pc1Port);
      const reboot2 = await waitForHealth(pc1BaseUrl, 25000, pc1Child);
      assert.equal(reboot2.license.allowRuntimeStart, true);
      assert.equal(reboot2.license.verifiedTagLimit, FINAL_QUOTA);

      engSess = await rbacLogin(pc1BaseUrl, PROJECT_ID, 'client_a_eng', 'ClientAEng#2026');
      adminSess = await rbacLogin(pc1BaseUrl, PROJECT_ID, 'admin', 'NGXAdmin@123');
      const sumAfterReboot = await reqJson(pc1BaseUrl, 'GET', '/api/runtime-license/tag-quota/summary', { headers: engSess.headers });
      assert.equal(sumAfterReboot.json.verifiedTagQuota, FINAL_QUOTA);
      assert.equal(sumAfterReboot.json.committedCount, FINAL_QUOTA);
      assert.equal(sumAfterReboot.json.remainingSlots, 0);
      assert.equal(sumAfterReboot.json.tamperDetected, false);
    });

    // =========================================================================
    // STAGE 7: Replay, Immutability, SQLite Tamper, Runtime File Tamper & Governance SHA-256 Sign-Off
    // =========================================================================
    await runStage('Stage 7: Replay Blocked (409), Immutability/Register-Swap, SQLite Tamper, Runtime File Tamper & Governance SHA-256', async () => {
      // 7.1 Year-1 +20 Token Replay -> 409 ALREADY_USED with exact actor, grantId & ISO timestamp
      const replayTok = await reqJson(pc1BaseUrl, 'POST', '/api/runtime-license/unlock-tag-limit', {
        headers: adminSess.headers,
        body: { offlineQuotaToken: year1OfflineQuotaToken },
      });
      assert.equal(replayTok.status, 409, `Expected 409 ALREADY_USED, got ${replayTok.status}: ${replayTok.text}`);
      assert.equal(replayTok.json.code, 'ALREADY_USED');
      assert.equal(replayTok.json.grantId, appliedYear1GrantId);
      assert.equal(replayTok.json.appliedBy, 'client_a_eng');
      assert.ok(replayTok.json.appliedAt && !Number.isNaN(Date.parse(replayTok.json.appliedAt)));

      // 7.1b: Phase 7.1 L-2 — Viewer blocked from POST /api/modules/trends/views (403) & Scheduler export.html has strict CSP
      const viewTrendCreate = await reqJson(pc1BaseUrl, 'POST', '/api/modules/trends/views', {
        headers: viewSess.headers,
        body: { projectId: PROJECT_ID, name: 'ViewerUnauthorizedView', mode: 'single', tags: ['RTU1.Tag001'] },
      });
      assert.equal(viewTrendCreate.status, 403, `Expected Viewer 403 on trends POST /views, got ${viewTrendCreate.status}`);
      assert.equal(viewTrendCreate.json?.code, 'OPERATOR_OR_ABOVE_REQUIRED');

      const schExport = await fetch(`${pc1BaseUrl}/api/modules/scheduler/runs/export.html?projectId=${encodeURIComponent(PROJECT_ID)}`, {
        headers: engSess.headers,
      });
      assert.equal(schExport.status, 200);
      const schCsp = schExport.headers.get('content-security-policy') || '';
      assert.ok(schCsp.includes("default-src 'none'") && schCsp.includes("frame-ancestors 'none'"), `Expected strict CSP on scheduler HTML export, got: ${schCsp}`);

      // 7.1c: Phase 7.1 M-2 — Windows DPAPI-sealed ngx-license-manager.key.dpapi & runtime-meta.key.dpapi (zero plaintext .key!)
      if (process.platform === 'win32') {
        assert.equal(existsSync(path.join(motherDataDir, 'private', 'ngx-license-manager.key.dpapi')), true, 'Mother License Manager key must be DPAPI-sealed');
        assert.equal(existsSync(path.join(motherDataDir, 'private', 'ngx-license-manager.key')), false, 'Plaintext ngx-license-manager.key must not exist');
        assert.equal(existsSync(path.join(pc1InstallDir, 'data', 'private', 'runtime-meta.key.dpapi')), true, 'Runtime meta HMAC key must be DPAPI-sealed');
        assert.equal(existsSync(path.join(pc1InstallDir, 'data', 'private', 'runtime-meta.key')), false, 'Plaintext runtime-meta.key must not exist');
      }

      // 7.1d: Phase 7.2 M-2 — Zero hardcoded 340 fallback when registering a project without defaultTagLimit
      const noTagLimRes = await reqJson(motherBaseUrl, 'POST', '/api/license-manager/projects', {
        headers: motherAdminHeaders,
        body: { customerId: '00000000-0000-4000-8000-000000000001', projectId: `no-lim-${uniqueSuffix}`, projectName: 'No Limit Test' },
      });
      assert.equal(noTagLimRes.status, 400);
      assert.equal(noTagLimRes.json?.code, 'DEFAULT_TAG_LIMIT_REQUIRED');

      // 7.1e: Phase 7.1/7.2 H-1 — Online redeemTagLimitUnlock embeds localHostAnchor & enforces allowVm/droppedAnchors parity
      const h1Repo = createSqliteLicenseRepository({ dbPath: path.join(tempRoot, 'h1-redeem-auth.sqlite') });
      const h1App = await createLicenseAuthorityApp({
        repository: h1Repo,
        keyVault,
        adminApiToken: ADMIN_API_TOKEN,
        logger: { error: () => {}, warn: () => {}, log: () => {} },
      });
      try {
        const h1Proj = `h1-proj-${uniqueSuffix}`;
        const h1Cust = await h1App.useCases.customerProjects.createCustomer({ customerCode: `H1-${uniqueSuffix}`, companyName: 'H1 Corp' });
        await h1App.useCases.customerProjects.registerProject({ customerId: h1Cust.customerId, projectId: h1Proj, projectName: 'H1 Plant', defaultTagLimit: 50 });
        const h1Lic = await h1App.useCases.issueInstallLicense({
          customerId: h1Cust.customerId,
          projectId: h1Proj,
          redundancyMode: 'single',
          maxSeats: 1,
          baseTagLimit: 50,
          licenseType: 'perpetual',
          allowVm: false,
        });
        const h1Hw = makeHardwareSample('h1baremetal');
        const h1Act = await h1App.useCases.activateDevice.activateOnline({
          licenseKey: h1Lic.licenseKey,
          projectId: h1Proj,
          seatRole: 'single',
          hardware: h1Hw,
        });
        const h1Unl = await h1App.useCases.issueTagLimitUnlock({
          licenseId: h1Lic.license.licenseId,
          deltaTags: 10,
          scope: 'license_all_seats',
          poNumber: 'PO-H1-TEST',
        });

        // VM redemption attempt on allowVm:false seat MUST be blocked (403 VM_NOT_ALLOWED)
        await assert.rejects(
          () => h1App.useCases.redeemTagLimitUnlock({
            unlockKey: h1Unl.unlockPinKey,
            projectId: h1Proj,
            activationId: h1Act.seat.activationId,
            hardware: { ...h1Hw, isVm: true },
          }),
          (err) => err.status === 403 && err.code === 'VM_NOT_ALLOWED'
        );

        // Dropped high-weight anchor (missing TPM) MUST be blocked (403 HARDWARE_MISMATCH)
        const { tpmEkHash: _droppedTpm, ...hwDroppedAnchor } = h1Hw;
        await assert.rejects(
          () => h1App.useCases.redeemTagLimitUnlock({
            unlockKey: h1Unl.unlockPinKey,
            projectId: h1Proj,
            activationId: h1Act.seat.activationId,
            hardware: hwDroppedAnchor,
          }),
          (err) => err.status === 403 && err.code === 'HARDWARE_MISMATCH'
        );

        // Authentic bare-metal redemption MUST embed 64-hex localHostAnchor matching initial activation!
        const h1Redeem = await h1App.useCases.redeemTagLimitUnlock({
          unlockKey: h1Unl.unlockPinKey,
          projectId: h1Proj,
          activationId: h1Act.seat.activationId,
          hardware: h1Hw,
        });
        assert.ok(
          /^[0-9a-f]{64}$/.test(h1Redeem.updatedCertificate?.payload?.localHostAnchor || ''),
          'H-1: updatedCertificate MUST embed 64-hex localHostAnchor!'
        );
        assert.equal(
          h1Redeem.updatedCertificate.payload.localHostAnchor,
          h1Act.certificate.payload.localHostAnchor,
          'H-1: updatedCertificate localHostAnchor must match initial activation localHostAnchor'
        );
      } finally {
        await h1App.close();
      }

      // 7.2 Committed Tag Immutability & Register-Swap Blocked
      const commNow = await reqJson(pc1BaseUrl, 'GET', '/api/communication/settings', { headers: adminSess.headers });
      const currentMappings = commNow.json.config.mappings;
      assert.equal(currentMappings.length, FINAL_QUOTA);

      const delTag = await reqJson(pc1BaseUrl, 'POST', '/api/communication/settings', {
        headers: adminSess.headers,
        body: { config: { version: 1, devices: initialDevices, mappings: currentMappings.slice(1) } },
      });
      assert.equal(delTag.status, 403);
      assert.equal(delTag.json.code, 'COMMITTED_TAG_IMMUTABLE');

      const swapTag = await reqJson(pc1BaseUrl, 'POST', '/api/communication/settings', {
        headers: adminSess.headers,
        body: {
          config: {
            version: 1,
            devices: initialDevices,
            mappings: currentMappings.map((m) => (m.tag === 'RTU1.Y1_Exp01' ? { ...m, address: 999 } : m)),
          },
        },
      });
      assert.equal(swapTag.status, 403);
      assert.equal(swapTag.json.code, 'COMMITTED_TAG_REGISTER_SWAP_BLOCKED');

      const delDev = await reqJson(pc1BaseUrl, 'DELETE', `/api/projects/${encodeURIComponent(PROJECT_ID)}/devices/dev-com4-rtu`, {
        headers: adminSess.headers,
      });
      assert.equal(delDev.status, 403);
      assert.equal(delDev.json.code, 'COMMITTED_DEVICE_IMMUTABLE');

      // 7.3 Direct SQLite Tamper (inflate tag_limit=9999, inject excess tag #361, swap register, forge committed row)
      const runtimeDbPath = path.join(pc1InstallDir, 'data', 'runtime.sqlite');
      const attackerDb = new DatabaseSync(runtimeDbPath);
      const origComm = attackerDb.prepare('SELECT config_json FROM runtime_project_comm WHERE project_id = ?').get(PROJECT_ID);
      const origMeta = attackerDb.prepare('SELECT tag_limit FROM runtime_project_meta WHERE project_id = ?').get(PROJECT_ID);
      try {
        const tampered = JSON.parse(origComm.config_json);
        tampered.mappings[0].address = 888; // Swap RTU1.Tag001
        tampered.mappings.push({ id: 'evil-361', deviceId: 'dev-plc2-tcp', tag: 'EVIL.Sneak361', area: 'holding', address: 901, type: 'uint16', enabled: true });
        attackerDb.prepare('UPDATE runtime_project_meta SET tag_limit = 9999 WHERE project_id = ?').run(PROJECT_ID);
        attackerDb.prepare('UPDATE runtime_project_comm SET config_json = ? WHERE project_id = ?').run(JSON.stringify(tampered), PROJECT_ID);
        attackerDb.prepare(`
          INSERT INTO ngx_committed_tags (project_id, tag_name, device_id, mapping_id, point_id, binding_hash, mapping_json, source_grant_id, committed_by, committed_at, seq, row_mac)
          VALUES (?, 'EVIL.Forged362', 'dev-plc2-tcp', 'evil-362', NULL, 'deadbeef', '{}', 'fake', 'hacker', ?, 999, '0000000000000000000000000000000000000000000000000000000000000000')
        `).run(PROJECT_ID, new Date().toISOString());

        const sumTamper = await reqJson(pc1BaseUrl, 'GET', '/api/runtime-license/tag-quota/summary', { headers: adminSess.headers });
        assert.equal(sumTamper.status, 200);
        assert.equal(sumTamper.json.tamperDetected, true);
        assert.equal(sumTamper.json.metaTagLimitTampered, true);
        assert.equal(sumTamper.json.verifiedTagQuota, FINAL_QUOTA);
        assert.ok(sumTamper.json.excessTags.includes('EVIL.Sneak361'));
        assert.ok(sumTamper.json.tamperedTags.includes('RTU1.Tag001'));

        const commTamper = await reqJson(pc1BaseUrl, 'GET', '/api/communication/settings', { headers: adminSess.headers });
        const strippedTags = (commTamper.json.config?.mappings || []).map((m) => m.tag);
        assert.ok(!strippedTags.includes('EVIL.Sneak361'));
        assert.ok(!strippedTags.includes('EVIL.Forged362'));
        assert.equal(commTamper.json.config.mappings.find((m) => m.tag === 'RTU1.Tag001').address, 0);
      } finally {
        attackerDb.prepare("DELETE FROM ngx_committed_tags WHERE project_id = ? AND tag_name = 'EVIL.Forged362'").run(PROJECT_ID);
        attackerDb.prepare('UPDATE runtime_project_comm SET config_json = ? WHERE project_id = ?').run(origComm.config_json, PROJECT_ID);
        attackerDb.prepare('UPDATE runtime_project_meta SET tag_limit = ? WHERE project_id = ?').run(origMeta.tag_limit, PROJECT_ID);
        attackerDb.close();
      }

      // 7.4 Installed Runtime File Tamper -> Rust integrity check catches it & Cold Boot Fails Closed!
      await pc1Child.stop();
      pc1Child = null;
      const targetScript = path.join(pc1InstallDir, 'server', 'runtime-server.mjs');
      appendFileSync(targetScript, '\n// malicious tamper injection\n', 'utf8');

      const intAfterTamper = enforcer.verifyInstalledRuntime(pc1InstallDir, vendorPublicKey);
      assert.equal(intAfterTamper.ok, false, 'Compiled Rust enforcer MUST reject tampered runtime-server.mjs');

      pc1Child = startRuntimeChild(pc1InstallDir, pc1Port);
      const blockedHealth = await waitForHealth(pc1BaseUrl, 25000, pc1Child);
      assert.equal(blockedHealth.license.allowRuntimeStart, false, 'Tampered runtime MUST fail closed on cold boot!');
      assert.equal(blockedHealth.license.mode, 'COLD_BOOT_BLOCKED');
      assert.deepEqual(blockedHealth.loadedModules, []);
      await pc1Child.stop();
      pc1Child = null;

      // 7.5 Governance Untouched SHA-256 Exact Match (exportRuntimeZip.mjs & package.json)
      const zipSha = createHash('sha256')
        .update(readFileSync(path.join(REPO_ROOT, 'modules', '_core', 'exportRuntimeZip.mjs')))
        .digest('hex')
        .toUpperCase();
      const pkgSha = createHash('sha256')
        .update(readFileSync(path.join(REPO_ROOT, 'package.json')))
        .digest('hex')
        .toUpperCase();
      assert.equal(zipSha, '1954068FAB499544859CB53993C32E70424F6326E2E270BF85C9E0E76715551F');
      assert.equal(pkgSha, 'C0D05B3A874757946DB6C0FFE572393C051847206A6500A4E428B3E18E2B287C');
    });
  } finally {
    if (pc1Child) await pc1Child.stop();
    if (licenseApp) await licenseApp.close().catch(() => {});
    await new Promise((r) => motherServer.close(r));
    licenseManager.close();

    // Clean up external committed-tag shadow anchors for PC-1 cleanly
    try {
      const pc1DbPath = path.join(pc1InstallDir, 'data', 'runtime.sqlite');
      if (existsSync(pc1DbPath)) {
        const tmpDb = new DatabaseSync(pc1DbPath);
        try {
          const tmpReg = createCommittedTagRegistryAdapter({
            db: tmpDb,
            dataDir: path.join(pc1InstallDir, 'data'),
            projectId: PROJECT_ID,
            enforcer,
            getVaultId: () => pc1VaultId || null,
          });
          for (const p of tmpReg.getExternalAnchorPaths()) externalCommittedAnchorsToClean.add(p);
          const tmpRegFallback = createCommittedTagRegistryAdapter({
            db: tmpDb,
            dataDir: path.join(pc1InstallDir, 'data'),
            projectId: PROJECT_ID,
            enforcer,
            getVaultId: () => null,
          });
          for (const p of tmpRegFallback.getExternalAnchorPaths()) externalCommittedAnchorsToClean.add(p);
        } finally {
          tmpDb.close();
        }
      }
    } catch {}
    for (const p of externalCommittedAnchorsToClean) {
      try { rmSync(p, { force: true }); } catch {}
    }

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

  console.log(`\nPhase 7.3 Full Client A Certification Summary: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
