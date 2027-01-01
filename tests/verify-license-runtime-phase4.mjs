// Phase 4 Comprehensive E2E + Red-Team + Native Rust + Live Runtime Verification Suite.
// Verifies:
//   4.1 First-Run / Install Activation Gate & UI Wizard:
//       - Real Hardened Windows Installer (.EXE) build & silent extract with modules/runtime-license/
//       - Fail-closed boot BEFORE drivers/HMI run (all SCADA APIs return 403 LICENSE_ACTIVATION_REQUIRED)
//       - Online activation via Central License Server (with Hybrid-KEM sealed cert + nonce check)
//       - Live runtime unlock after activation + Post-activation Admin/Engineer RBAC guard
//       - Air-gapped Hybrid-KEM encrypted .req export -> portal signing -> offline .ngxlic import
//       - PC-3 blocked (403 SEAT_LIMIT_EXCEEDED) & tampered .ngxlic rejected
//   4.2 Fixed-Offline Runtime Enforcer & Redundant Pair Sync:
//       - 100% offline cold-boot forever AFTER Central License Server is completely shut down!
//       - Primary/Standby LAN HMAC-SHA256 + anti-replay mutual Triple-Hybrid PQC cert verification
//       - LAN duplicate-seat / cloned-cert detection -> IEC 62443 Safety-First Grace Alarm
//       - Runtime clock-tamper anomaly -> Safety-First Grace (NEVER hard-kills running PLC I/O!)
//       - Cold-boot tamper/expiry -> fail-closed COLD_BOOT_BLOCKED
//   + Governance untouched SHA-256 verification (exportRuntimeZip.mjs & package.json).

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createSqliteLicenseRepository } from '../license-server/adapters/sqlite/sqliteRepository.mjs';
import { createLocalKeyVaultAdapter } from '../license-server/adapters/vault/localKeyVaultAdapter.mjs';
import { createLicenseAuthorityApp } from '../license-server/index.mjs';
import { buildRunnableProjectZip } from '../modules/_core/exportRuntimeZip.mjs';
import { createLicenseManagerModule } from '../modules/license-manager/index.mjs';
import {
  createRuntimeLicenseModule,
  PEER_SYNC_AUTH_HEADERS,
  REDUNDANT_PEER_SYNC_SCHEMA,
  signPeerLicenseSync,
} from '../modules/runtime-license/index.mjs';
import { loadNativeLicenseEnforcer } from '../packaging/hardened-installer/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

const ADMIN_API_TOKEN = `ngx_p4_admin_${randomBytes(24).toString('hex')}`;
const VAULT_PASSPHRASE = `ngx_p4_vault_${randomBytes(24).toString('hex')}`;
const KEY_PEPPER = `ngx_p4_pepper_${randomBytes(24).toString('hex')}`;
const CLUSTER_SECRET = `ngx_p4_cluster_secret_${randomBytes(16).toString('hex')}`;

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

function makeHardwareSample(seed) {
  return {
    tpmEkPubHash: `tpm-${seed}-aabbccddeeff0011223344`,
    smbiosUuid: `22222222-3333-4444-5555-${seed.padStart(12, '0').slice(0, 12)}`,
    motherboardSerial: `MB-${seed}-776655`,
    systemDiskSerial: `NVME-${seed}-332211`,
    osMachineGuid: `guid-${seed}-fedcba654321`,
    cpuSignature: 'Intel64-Family-6-Model-154',
    isVm: false,
    hostname: `SCADA-NODE-${seed.toUpperCase()}`,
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

async function waitForHealth(baseUrl, timeoutMs = 15000, childCtx = null) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (childCtx && childCtx.child.exitCode !== null) {
      throw new Error(`Runtime child exited early (code=${childCtx.child.exitCode}):\n${childCtx.logs.join('')}`);
    }
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return await res.json();
    } catch {
      // Wait for server bind
    }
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

async function main() {
  console.log('\n=== Phase 4 Hardened E2E: First-Run Activation Gate + Fixed-Offline Enforcer + Redundant Pair Sync ===\n');

  mkdirSync(path.join(REPO_ROOT, 'data'), { recursive: true });
  const tempRoot = mkdtempSync(path.join(REPO_ROOT, 'data', '.tmp-phase4-e2e-'));
  const lsDataDir = path.join(tempRoot, 'license-server');
  const motherDataDir = path.join(tempRoot, 'mother-data');
  const primaryInstallDir = path.join(tempRoot, 'pc1-primary-installed');

  const uniqueSuffix = randomBytes(4).toString('hex');
  const PROJECT_ID = `client-a-p4-${uniqueSuffix}`;
  const PROJECT_NAME = 'Client A Redundant Chiller SCADA';

  const enforcer = loadNativeLicenseEnforcer();
  const vaultsToClean = [];

  // 1. Start Central License Authority (reusable across offline stop/restart tests!)
  const authorityDbPath = path.join(lsDataDir, 'authority.sqlite');
  const keyVault = createLocalKeyVaultAdapter({
    vaultDir: path.join(lsDataDir, 'vault'),
    masterSecret: VAULT_PASSPHRASE,
    keyHashingPepper: KEY_PEPPER,
  });
  let licenseApp = null;
  let licenseServerPort = await getFreePort();
  let licenseServerUrl = `http://127.0.0.1:${licenseServerPort}`;
  let licenseAppClosed = true;

  async function startLicenseServer() {
    if (!licenseAppClosed && licenseApp) return;
    const repo = createSqliteLicenseRepository({ dbPath: authorityDbPath });
    licenseApp = await createLicenseAuthorityApp({
      repository: repo,
      keyVault,
      adminApiToken: ADMIN_API_TOKEN,
      logger: { error: () => {}, warn: () => {}, log: () => {} },
    });
    const addr = await licenseApp.listen(licenseServerPort, '127.0.0.1');
    licenseServerUrl = `http://127.0.0.1:${addr.port}`;
    licenseAppClosed = false;
  }

  async function stopLicenseServer() {
    if (!licenseAppClosed && licenseApp) {
      await licenseApp.close();
      licenseApp = null;
      licenseAppClosed = true;
    }
  }

  await startLicenseServer();

  // 2. Start Mother System License Manager using REAL untouched `exportRuntimeZip.mjs`!
  const fakeProject = {
    id: PROJECT_ID,
    name: PROJECT_NAME,
    type: 'industrial',
    designMode: 'modular',
    tagLimit: 340,
  };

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
          devices: [
            { id: 'dev-1', name: 'Chiller PLC 1', protocol: 'modbus-tcp', host: '127.0.0.1', port: 1502, unitId: 1, enabled: true },
          ],
          mappings: [
            { id: 'map-1', deviceId: 'dev-1', tag: 'CH1.SupplyTemp', area: 'holding', address: 0, type: 'int16', enabled: true },
          ],
        },
        featureConfig: {
          modules: {
            alarms: true,
            historian: true,
            redundancy: false,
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

  let rawInstallLicenseKey = '';
  let vendorPublicKey = null;
  let primaryRuntimePort = await getFreePort();
  let primaryChild = null;

  try {
    // Setup Client A + Project + Primary+Standby License (2 seats, 340 tags) + Hardened Installer
    const cfgSave = await reqJson(motherBaseUrl, 'PUT', '/api/license-manager/config', {
      headers: adminHeaders,
      body: { licenseServerUrl, adminApiToken: ADMIN_API_TOKEN },
    });
    assert.equal(cfgSave.status, 200);

    const custRes = await reqJson(motherBaseUrl, 'POST', '/api/license-manager/customers', {
      headers: adminHeaders,
      body: { customerCode: `CLIENT-A-${uniqueSuffix}`, companyName: 'Client A Industrial Corp' },
    });
    assert.equal(custRes.status, 201);
    const customerId = custRes.json.customer.customerId;

    const projRes = await reqJson(motherBaseUrl, 'POST', '/api/license-manager/projects', {
      headers: adminHeaders,
      body: { customerId, projectId: PROJECT_ID, projectName: PROJECT_NAME, defaultTagLimit: 340 },
    });
    assert.equal(projRes.status, 201);

    const licRes = await reqJson(motherBaseUrl, 'POST', '/api/license-manager/licenses', {
      headers: adminHeaders,
      body: {
        customerId,
        projectId: PROJECT_ID,
        redundancyMode: 'primary_standby',
        maxSeats: 2,
        baseTagLimit: 340,
        licenseType: 'perpetual',
        allowOfflineForever: true,
        allowAirgapActivation: true,
        poNumber: 'PO-P4-001',
      },
    });
    assert.equal(licRes.status, 201);
    rawInstallLicenseKey = licRes.json.licenseKey;

    const pubRes = await reqJson(motherBaseUrl, 'GET', '/api/license-manager/public-keys', { headers: adminHeaders });
    vendorPublicKey = pubRes.json.keys.find((k) => k.keyId === pubRes.json.activeKeyId);
    assert.ok(vendorPublicKey);

    // -------------------------------------------------------------------------
    // TEST 1: Hardened Installer Build + Silent Extract + First-Run Fail-Closed Gate
    // -------------------------------------------------------------------------
    await runTest('1. [4.1] Hardened Installer stages runtime-license & live unactivated runtime blocks all SCADA APIs', async () => {
      const expRes = await reqJson(motherBaseUrl, 'POST', '/api/license-manager/installer/export', {
        headers: adminHeaders,
        body: {
          projectId: PROJECT_ID,
          version: '2.0.0',
          publisher: 'NGX Automation',
          exportMode: 'standard',
          includeCatalog: false,
          includeNativeEnforcer: true,
        },
      });
      assert.equal(expRes.status, 201, `Installer export failed: ${expRes.text}`);
      const build = expRes.json.build;
      const diskExePath = path.join(motherDataDir, 'hardened-installers', build.buildId, build.installerFilename);

      // Extract native Windows installer silently
      execFileSync(diskExePath, ['/S', '/NO-REGISTRY', `/D=${primaryInstallDir}`], { encoding: 'utf8' });

      // Confirm Phase 4 module & policy & native Rust enforcer are all present and integrity-verified!
      assert.equal(existsSync(path.join(primaryInstallDir, 'modules', 'runtime-license', 'index.mjs')), true);
      assert.equal(existsSync(path.join(primaryInstallDir, 'modules', 'runtime-license', 'ui', 'activationGate.js')), true);
      assert.equal(existsSync(path.join(primaryInstallDir, 'config', 'runtime-license-policy.json')), true);
      assert.equal(existsSync(path.join(primaryInstallDir, 'native', 'ngx-license-enforcer.win32-x64-msvc.node')), true);

      const intCheck = enforcer.verifyInstalledRuntime(primaryInstallDir, vendorPublicKey);
      assert.equal(intCheck.ok, true, `Installed runtime integrity failed: ${intCheck.error}`);

      // Boot extracted runnable server BEFORE activation!
      primaryChild = startRuntimeChild(primaryInstallDir, primaryRuntimePort);
      const primaryUrl = `http://127.0.0.1:${primaryRuntimePort}`;
      const health = await waitForHealth(primaryUrl, 15000, primaryChild);

      assert.equal(health.ok, true);
      assert.equal(health.license.enforced, true);
      assert.equal(health.license.activated, false);
      assert.equal(health.license.allowRuntimeStart, false);
      assert.equal(health.license.mode, 'UNACTIVATED_GATE');
      assert.deepEqual(health.loadedModules, [], 'ZERO SCADA modules/drivers may start before activation!');

      // Verify ALL protected SCADA APIs are fail-closed with 403 LICENSE_ACTIVATION_REQUIRED
      for (const blockedPath of [
        '/api/runtime/bootstrap',
        '/api/communication/settings',
        '/api/projects',
        '/api/device-config',
        '/api/modules/rbac-admin/auth/session',
      ]) {
        const res = await reqJson(primaryUrl, 'GET', blockedPath);
        assert.equal(res.status, 403, `Expected 403 on ${blockedPath} before activation, got ${res.status}`);
        assert.equal(res.json?.code, 'LICENSE_ACTIVATION_REQUIRED');
      }

      // Verify First-Run Activation Gate UI static assets & status API ARE reachable
      const stRes = await reqJson(primaryUrl, 'GET', '/api/runtime-license/status');
      assert.equal(stRes.status, 200);
      assert.equal(stRes.json.mode, 'UNACTIVATED_GATE');
      assert.equal(stRes.json.activated, false);
      assert.equal(stRes.json.hardwareSummary.collected, true);

      const uiRes = await fetch(`${primaryUrl}/modules/runtime-license/ui/activationGate.js`);
      assert.equal(uiRes.status, 200);
      const uiJs = await uiRes.text();
      assert.ok(uiJs.includes('runRuntimeActivationGate'));

      // Verify backend .mjs files inside modules/runtime-license/ are NEVER statically served!
      const mjsRes = await fetch(`${primaryUrl}/modules/runtime-license/index.mjs`);
      assert.equal(mjsRes.status, 403);

      // Verify percent-encoded path traversal escaping runtime-license/ui/ is blocked pre-activation (RT M-1)!
      const travRes = await fetch(`${primaryUrl}/modules/runtime-license/ui/%2e%2e/%2e%2e/rbac-admin/bootGate.js`);
      assert.equal(travRes.status, 403);

      // Verify HEAD request does not return a body (RT L-3)
      const headRes = await fetch(`${primaryUrl}/modules/runtime-license/ui/activationGate.js`, { method: 'HEAD' });
      assert.equal(headRes.status, 200);
      assert.equal((await headRes.text()).length, 0);

      vaultsToClean.push({
        vaultPath: path.join(primaryInstallDir, 'data', 'license-vault.sqlite'),
        projectId: PROJECT_ID,
      });
    });

    // -------------------------------------------------------------------------
    // TEST 2: Online Activation Security Guards + Live Activation + Post-Activation RBAC
    // -------------------------------------------------------------------------
    await runTest('2. [4.1] Online activation CSRF/SSRF/validation guards, live seat activation & post-activation RBAC', async () => {
      const primaryUrl = `http://127.0.0.1:${primaryRuntimePort}`;
      const sameOriginHdrs = { Origin: primaryUrl, 'Sec-Fetch-Site': 'same-origin' };

      // CSRF missing Origin blocked (403)
      const noOrigin = await reqJson(primaryUrl, 'POST', '/api/runtime-license/activate/online', {
        body: { licenseKey: rawInstallLicenseKey },
      });
      assert.equal(noOrigin.status, 403);
      assert.equal(noOrigin.json?.code, 'CSRF_ORIGIN_REQUIRED');

      // Cross-origin blocked (403)
      const crossOrig = await reqJson(primaryUrl, 'POST', '/api/runtime-license/activate/online', {
        headers: { Origin: 'https://evil.example' },
        body: { licenseKey: rawInstallLicenseKey },
      });
      assert.equal(crossOrig.status, 403);

      // Non-JSON Content-Type & prefix spoof blocked (415, RT M-5)
      const badCt = await reqJson(primaryUrl, 'POST', '/api/runtime-license/activate/online', {
        headers: { ...sameOriginHdrs, 'Content-Type': 'text/plain' },
        body: '{}',
      });
      assert.equal(badCt.status, 415);

      const spoofCt = await reqJson(primaryUrl, 'POST', '/api/runtime-license/activate/online', {
        headers: { ...sameOriginHdrs, 'Content-Type': 'application/json-evil' },
        body: '{}',
      });
      assert.equal(spoofCt.status, 415);

      // Prototype pollution blocked (400)
      const protoRes = await reqJson(primaryUrl, 'POST', '/api/runtime-license/activate/online', {
        headers: sameOriginHdrs,
        body: '{"__proto__":{"pwned":1},"licenseKey":"NGX-LIC-AAAA-BBBB-CCCC-DDDD"}',
      });
      assert.equal(protoRes.status, 400);
      assert.equal(protoRes.json?.code, 'FORBIDDEN_KEY');

      // SSRF cloud metadata + IPv6 + foreign authority origin + allowInsecureHttp override blocked (C-3 / CA-H2)
      for (const badServerUrl of [
        'http://169.254.169.254/latest/meta-data',
        'http://100.100.100.200/latest/meta-data',
        'https://[fe81::1]/api',
        'https://[::ffff:169.254.169.254]/api',
        'http://evil.external.test:4800',
      ]) {
        const ssrfRes = await reqJson(primaryUrl, 'POST', '/api/runtime-license/activate/online', {
          headers: sameOriginHdrs,
          body: {
            licenseKey: rawInstallLicenseKey,
            licenseServerUrl: badServerUrl,
            allowInsecureHttp: true,
          },
        });
        assert.ok(ssrfRes.status === 400 || ssrfRes.status === 403, `Expected 400/403 for ${badServerUrl}, got ${ssrfRes.status}`);
      }

      // Genuine First-Run Online Activation (Primary Seat 1)!
      const actRes = await reqJson(primaryUrl, 'POST', '/api/runtime-license/activate/online', {
        headers: sameOriginHdrs,
        body: {
          licenseKey: rawInstallLicenseKey,
          seatRole: 'primary',
          licenseServerUrl,
        },
      });
      assert.equal(actRes.status, 200, `Online activation failed: ${actRes.text}`);
      assert.equal(actRes.json.ok, true);
      assert.equal(actRes.json.activated, true);
      assert.equal(actRes.json.allowRuntimeStart, true);
      assert.equal(actRes.json.status.mode, 'ACTIVE_OFFLINE');
      assert.equal(actRes.json.status.seat.seatNumber, 1);
      assert.equal(actRes.json.status.seat.seatRole, 'primary');
      assert.equal(actRes.json.status.seat.verifiedTagLimit, 340);

      // Verify runtime unlocked LIVE (modules started without restart!)
      const healthAfter = await reqJson(primaryUrl, 'GET', '/api/health');
      assert.equal(healthAfter.status, 200);
      assert.equal(healthAfter.json.license.activated, true);
      assert.equal(healthAfter.json.license.allowRuntimeStart, true);
      assert.equal(healthAfter.json.license.mode, 'ACTIVE_OFFLINE');
      assert.ok(healthAfter.json.loadedModules.includes('alarms'), 'SCADA modules should now be running live!');

      // Verify post-activation RBAC lock: unauthenticated re-activation / import / check-now MUST return 401!
      for (const postActPath of [
        '/api/runtime-license/activate/online',
        '/api/runtime-license/airgap/request',
        '/api/runtime-license/airgap/import',
        '/api/runtime-license/check-now',
      ]) {
        const res = await reqJson(primaryUrl, 'POST', postActPath, {
          headers: sameOriginHdrs,
          body: {},
        });
        assert.equal(res.status, 401, `Expected 401 on ${postActPath} after activation, got ${res.status}`);
      }
    });

    // -------------------------------------------------------------------------
    // TEST 3: 100% Fixed-Offline Forever Cold Reboot (Central License Server KILLED!)
    // -------------------------------------------------------------------------
    await runTest('3. [4.2] Activated runtime cold-boots 100% OFFLINE forever after License Server is shut down', async () => {
      await primaryChild.stop();
      await stopLicenseServer();

      // Restart Primary runtime while Central License Server is COMPLETELY DEAD!
      primaryChild = startRuntimeChild(primaryInstallDir, primaryRuntimePort);
      const primaryUrl = `http://127.0.0.1:${primaryRuntimePort}`;
      const health = await waitForHealth(primaryUrl, 15000, primaryChild);

      assert.equal(health.ok, true);
      assert.equal(health.license.activated, true);
      assert.equal(health.license.allowRuntimeStart, true);
      assert.equal(health.license.mode, 'ACTIVE_OFFLINE');
      assert.equal(health.license.verifiedTagLimit, 340);
      assert.ok(health.loadedModules.includes('alarms'));

      // Verify post-activation unauthenticated GET /status returns MINIMAL readiness only (RT M-6)!
      const status = await reqJson(primaryUrl, 'GET', '/api/runtime-license/status');
      assert.equal(status.status, 200);
      assert.equal(status.json.mode, 'ACTIVE_OFFLINE');
      assert.equal(status.json.activated, true);
      assert.equal(status.json.seat, undefined, 'Unauthenticated post-activation /status must NOT expose seat/infra metadata!');
      assert.equal(status.json.hardwareSummary, undefined, 'Unauthenticated post-activation /status must NOT expose hardwareSummary!');

      await primaryChild.stop();
      primaryChild = null;
    });

    // -------------------------------------------------------------------------
    // TEST 4: Air-Gapped Hybrid-KEM Encrypted `.req` -> Portal -> Offline `.ngxlic` Import
    // -------------------------------------------------------------------------
    await runTest('4. [4.1] Air-gapped encrypted .req export -> portal signing -> offline .ngxlic import (Seat 2) & PC-3 blocked', async () => {
      // Restart Central License Authority briefly for the external air-gap portal step
      await startLicenseServer();

      const pc2DataDir = path.join(tempRoot, 'pc2-standby-data');
      mkdirSync(pc2DataDir, { recursive: true });
      const pc2Hw = makeHardwareSample('pc2-standby');

      // Wrap native enforcer with distinct PC-2 hardware signals (keeps real Rust PQC, KEM, DPAPI, SQLite Vault!)
      const pc2Enforcer = {
        ...enforcer,
        generateClientKemKeypair: undefined,
        collectNativeHardware: () => pc2Hw,
      };
      // Inherit real generateClientKemKeypair from nativeEnforcerAdapter
      const { createNativeEnforcerAdapter } = await import('../modules/runtime-license/adapters/nativeEnforcerAdapter.mjs');
      const baseAdapter = createNativeEnforcerAdapter({ runtimeRoot: REPO_ROOT });
      pc2Enforcer.generateClientKemKeypair = baseAdapter.generateClientKemKeypair;

      const policy = {
        schema: 'ngx.scada.runtime_license_policy.v1',
        projectId: PROJECT_ID,
        projectName: PROJECT_NAME,
        requireActivation: true,
        verifyBundleIntegrityOnBoot: false,
        vendorPublicKey,
      };

      const pc2Mod = createRuntimeLicenseModule({
        runtimeRoot: tempRoot,
        dataDir: pc2DataDir,
        policy,
        enforcer: pc2Enforcer,
        useRegistryAnchor: false,
        healthCheckIntervalMs: 0,
        peerSyncIntervalMs: 0,
      });

      const bootStatus = await pc2Mod.initializeColdBoot();
      assert.equal(bootStatus.mode, 'UNACTIVATED_GATE');
      assert.equal(bootStatus.allowRuntimeStart, false);

      // Step A: Generate encrypted `.req` file offline on PC-2 (encryptToVendor:false MUST be ignored -> always encrypted! RT H-3)
      const reqOut = pc2Mod.service.generateAirGapRequest({
        licenseKey: rawInstallLicenseKey,
        seatRole: 'standby',
        encryptToVendor: false,
      });
      assert.equal(reqOut.ok, true);
      assert.equal(reqOut.encrypted, true);
      assert.ok(reqOut.filename.endsWith('.req'));
      assert.equal(reqOut.requestDocument.format, 'ngxreq.v2');
      // Verify raw license key is NOT exposed in plaintext inside the USB `.req` file!
      assert.ok(
        !JSON.stringify(reqOut.requestDocument).includes(rawInstallLicenseKey),
        'Encrypted .req file must NEVER contain plaintext license key!'
      );

      // Step B: Submit encrypted `.req` to Central License Authority Air-Gap Portal (`POST /api/v1/activate/airgap`)
      const portalRes = await reqJson(licenseServerUrl, 'POST', '/api/v1/activate/airgap', {
        body: reqOut.requestDocument,
      });
      assert.equal(portalRes.status, 200, `Air-gap portal failed: ${portalRes.text}`);
      assert.equal(portalRes.json.seat.seatNumber, 2);
      assert.equal(portalRes.json.seat.seatRole, 'standby');
      assert.ok(portalRes.json.sealedEnvelope, 'Portal should return Hybrid-KEM sealedEnvelope for PC-2!');

      // Verify PC-3 is now BLOCKED (all 2 seats occupied: Seat 1 Primary + Seat 2 Standby!)
      const pc3Blocked = await reqJson(licenseServerUrl, 'POST', '/api/v1/activate', {
        body: {
          licenseKey: rawInstallLicenseKey,
          projectId: PROJECT_ID,
          seatRole: 'standby',
          hardware: makeHardwareSample('pc3-rogue'),
        },
      });
      assert.equal(pc3Blocked.status, 403);
      assert.equal(pc3Blocked.json.code, 'SEAT_LIMIT_EXCEEDED');

      // Kill Central License Server so Step C happens 100% OFFLINE!
      await stopLicenseServer();

      // Verify downgrade to plaintext cert while pending KEM session exists is blocked (RT H-3)!
      await assert.rejects(
        () => pc2Mod.service.importAirGapLicense({ licenseDocument: portalRes.json.certificate }),
        (err) => err.status === 403 && err.code === 'SEALED_ENVELOPE_REQUIRED'
      );

      // Verify cross-PC offline `.ngxlic` cloning is STRICTLY BLOCKED (RT C-1)!
      const pc3Mod = createRuntimeLicenseModule({
        runtimeRoot: tempRoot,
        dataDir: path.join(tempRoot, 'pc3-clone-attempt-data'),
        policy,
        enforcer: { ...pc2Enforcer, collectNativeHardware: () => makeHardwareSample('pc3-rogue') },
        useRegistryAnchor: false,
        healthCheckIntervalMs: 0,
        peerSyncIntervalMs: 0,
      });
      await pc3Mod.initializeColdBoot();
      await assert.rejects(
        () => pc3Mod.service.importAirGapLicense({ licenseDocument: portalRes.json.certificate }),
        (err) => err.status === 403 && err.code === 'HARDWARE_BINDING_MISMATCH'
      );
      pc3Mod.close();

      // Verify tampered `.ngxlic` is rejected offline!
      const tamperedCert = structuredClone(portalRes.json.certificate);
      tamperedCert.payload.effectiveTagLimit = 999999;
      await assert.rejects(
        () => pc2Mod.service.importAirGapLicense({ licenseDocument: tamperedCert }),
        (err) => err.status === 403 || err.status === 400
      );

      // Step C: Import genuine encrypted `sealedEnvelope` `.ngxlic` completely OFFLINE on PC-2!
      const impRes = await pc2Mod.service.importAirGapLicense({
        licenseContent: JSON.stringify({ sealedEnvelope: portalRes.json.sealedEnvelope }),
      });
      assert.equal(impRes.ok, true);
      assert.equal(impRes.activated, true);
      assert.equal(impRes.allowRuntimeStart, true);
      assert.equal(impRes.status.mode, 'ACTIVE_OFFLINE');
      assert.equal(impRes.status.seat.seatNumber, 2);
      assert.equal(impRes.status.seat.seatRole, 'standby');
      assert.equal(impRes.status.seat.verifiedTagLimit, 340);

      pc2Mod.close();
    });

    // -------------------------------------------------------------------------
    // TEST 5: Primary/Standby Redundant Pair Sync + LAN Duplicate-Seat Alarm + IEC 62443 Safety Grace
    // -------------------------------------------------------------------------
    await runTest('5. [4.2] Primary/Standby mutual PQC pair sync, HMAC anti-replay, LAN duplicate-seat alarm & recovery', async () => {
      // Restart Central License Authority briefly to issue a fresh 2-seat pair license
      await startLicenseServer();

      // Issue a fresh pair license for clean deterministic 2-node cluster test
      const cust2 = await reqJson(motherBaseUrl, 'POST', '/api/license-manager/customers', {
        headers: adminHeaders,
        body: { customerCode: `PAIR-${uniqueSuffix}`, companyName: 'Redundant Pair Test Plant' },
      });
      const pairProjectId = `pair-proj-${uniqueSuffix}`;
      await reqJson(motherBaseUrl, 'POST', '/api/license-manager/projects', {
        headers: adminHeaders,
        body: { customerId: cust2.json.customer.customerId, projectId: pairProjectId, projectName: 'Pair Plant', defaultTagLimit: 340 },
      });
      const pairLic = await reqJson(motherBaseUrl, 'POST', '/api/license-manager/licenses', {
        headers: adminHeaders,
        body: {
          customerId: cust2.json.customer.customerId,
          projectId: pairProjectId,
          redundancyMode: 'primary_standby',
          maxSeats: 2,
          baseTagLimit: 340,
        },
      });
      const pairKey = pairLic.json.licenseKey;

      const seat1Res = await reqJson(licenseServerUrl, 'POST', '/api/v1/activate', {
        body: { licenseKey: pairKey, projectId: pairProjectId, seatRole: 'primary', hardware: makeHardwareSample('pair-p1') },
      });
      const seat2Res = await reqJson(licenseServerUrl, 'POST', '/api/v1/activate', {
        body: { licenseKey: pairKey, projectId: pairProjectId, seatRole: 'standby', hardware: makeHardwareSample('pair-s2') },
      });
      assert.equal(seat1Res.status, 200);
      assert.equal(seat2Res.status, 200);

      // Kill Central License Server — ALL pair sync happens 100% LAN-offline!
      await stopLicenseServer();

      const pairPolicy = {
        schema: 'ngx.scada.runtime_license_policy.v1',
        projectId: pairProjectId,
        projectName: 'Pair Plant',
        requireActivation: true,
        verifyBundleIntegrityOnBoot: false,
        vendorPublicKey,
      };

      const node1Port = await getFreePort();
      const node2Port = await getFreePort();
      const node1Url = `http://127.0.0.1:${node1Port}`;
      const node2Url = `http://127.0.0.1:${node2Port}`;

      const node1Events = [];
      const node1Hw = makeHardwareSample('pair-p1');
      const node2Hw = makeHardwareSample('pair-s2');
      const { createNativeEnforcerAdapter } = await import('../modules/runtime-license/adapters/nativeEnforcerAdapter.mjs');
      const pairBaseEnforcer = createNativeEnforcerAdapter({ runtimeRoot: REPO_ROOT });

      const node1Mod = createRuntimeLicenseModule({
        runtimeRoot: tempRoot,
        dataDir: path.join(tempRoot, 'pair-node1-data'),
        policy: pairPolicy,
        enforcer: { ...pairBaseEnforcer, collectNativeHardware: () => node1Hw },
        useRegistryAnchor: false,
        healthCheckIntervalMs: 0,
        peerSyncIntervalMs: 0,
        alarmSink: { emitLicenseEvent: (e) => node1Events.push(e) },
        getRedundancyClusterContext: () => ({
          enabled: true,
          clusterId: 'plant-ha-01',
          localNodeId: 'node-primary',
          clusterSecret: CLUSTER_SECRET,
          peers: [{ id: 'node-standby', baseUrl: node2Url }],
          allowedBaseUrls: [node1Url, node2Url],
        }),
      });

      const node2Mod = createRuntimeLicenseModule({
        runtimeRoot: tempRoot,
        dataDir: path.join(tempRoot, 'pair-node2-data'),
        policy: pairPolicy,
        enforcer: { ...pairBaseEnforcer, collectNativeHardware: () => node2Hw },
        useRegistryAnchor: false,
        healthCheckIntervalMs: 0,
        peerSyncIntervalMs: 0,
        getRedundancyClusterContext: () => ({
          enabled: true,
          clusterId: 'plant-ha-01',
          localNodeId: 'node-standby',
          clusterSecret: CLUSTER_SECRET,
          peers: [{ id: 'node-primary', baseUrl: node1Url }],
          allowedBaseUrls: [node1Url, node2Url],
        }),
      });

      await node1Mod.initializeColdBoot();
      await node2Mod.initializeColdBoot();
      await node1Mod.service.importAirGapLicense({ licenseDocument: seat1Res.json.certificate });
      await node2Mod.service.importAirGapLicense({ licenseDocument: seat2Res.json.certificate });

      const srv1 = http.createServer(async (req, res) => {
        const u = new URL(req.url || '/', node1Url);
        if (await node1Mod.handleHttp(req, res, u.pathname, u)) return;
        res.statusCode = 404;
        res.end();
      });
      const srv2 = http.createServer(async (req, res) => {
        const u = new URL(req.url || '/', node2Url);
        if (await node2Mod.handleHttp(req, res, u.pathname, u)) return;
        res.statusCode = 404;
        res.end();
      });
      await new Promise((r) => srv1.listen(node1Port, '127.0.0.1', r));
      await new Promise((r) => srv2.listen(node2Port, '127.0.0.1', r));

      try {
        // 5a. Unauthenticated / forged HMAC peer sync MUST be 401
        const unauthPeer = await reqJson(node1Url, 'POST', '/api/runtime-license/peer-sync', {
          body: { schema: REDUNDANT_PEER_SYNC_SCHEMA },
        });
        assert.equal(unauthPeer.status, 401);

        // 5b. Genuine Primary (Seat 1) <-> Standby (Seat 2) mutual PQC pair sync!
        const syncRes = await node1Mod.runPeerSyncCycle();
        assert.equal(syncRes.ok, true);
        assert.equal(syncRes.peers[0].reachable, true);
        assert.equal(syncRes.peers[0].evaluation.verified, true);
        assert.equal(syncRes.peers[0].evaluation.status, 'PAIR_VERIFIED');

        const st1 = node1Mod.getPublicStatus();
        const st2 = node2Mod.getPublicStatus();
        assert.equal(st1.mode, 'ACTIVE_OFFLINE');
        assert.equal(st1.redundancyPair.status, 'PAIR_VERIFIED');
        assert.equal(st1.redundancyPair.duplicateSeatDetected, false);
        assert.equal(st2.redundancyPair.status, 'PAIR_VERIFIED');

        // 5c. Replay attack test (re-send identical signed nonce -> MUST return 401 REPLAY_DETECTED!)
        const replayBody = JSON.stringify({
          schema: REDUNDANT_PEER_SYNC_SCHEMA,
          projectId: pairProjectId,
          nodeId: 'node-standby',
          timestampMs: Date.now(),
          certificate: seat2Res.json.certificate,
          verifiedTagLimit: 340,
          highestUnlockSeq: 0,
        });
        const tsMs = Date.now();
        const nonce = randomBytes(16).toString('hex');
        const sig = signPeerLicenseSync({
          secret: CLUSTER_SECRET,
          nodeId: 'node-standby',
          method: 'POST',
          path: '/api/runtime-license/peer-sync',
          body: replayBody,
          timestampMs: tsMs,
          nonce,
          clusterId: 'plant-ha-01',
          targetNodeId: 'node-primary',
        });
        const signedHdrs = {
          'Content-Type': 'application/json',
          [PEER_SYNC_AUTH_HEADERS.nodeId]: 'node-standby',
          [PEER_SYNC_AUTH_HEADERS.timestamp]: String(tsMs),
          [PEER_SYNC_AUTH_HEADERS.nonce]: nonce,
          [PEER_SYNC_AUTH_HEADERS.signature]: sig,
          [PEER_SYNC_AUTH_HEADERS.clusterId]: 'plant-ha-01',
          [PEER_SYNC_AUTH_HEADERS.targetNodeId]: 'node-primary',
        };
        const firstSend = await reqJson(node1Url, 'POST', '/api/runtime-license/peer-sync', { headers: signedHdrs, body: replayBody });
        assert.equal(firstSend.status, 200);
        const replaySend = await reqJson(node1Url, 'POST', '/api/runtime-license/peer-sync', { headers: signedHdrs, body: replayBody });
        assert.equal(replaySend.status, 401);
        assert.equal(replaySend.json?.code, 'REPLAY_DETECTED');

        // 5d. LAN Duplicate-Seat Attack (Standby presents cloned Primary Seat 1 cert!)
        const dupBody = JSON.stringify({
          schema: REDUNDANT_PEER_SYNC_SCHEMA,
          projectId: pairProjectId,
          nodeId: 'node-standby',
          timestampMs: Date.now(),
          certificate: seat1Res.json.certificate, // CLONED SEAT 1!
          verifiedTagLimit: 340,
          highestUnlockSeq: 0,
        });
        const dupTs = Date.now();
        const dupNonce = randomBytes(16).toString('hex');
        const dupSig = signPeerLicenseSync({
          secret: CLUSTER_SECRET,
          nodeId: 'node-standby',
          method: 'POST',
          path: '/api/runtime-license/peer-sync',
          body: dupBody,
          timestampMs: dupTs,
          nonce: dupNonce,
          clusterId: 'plant-ha-01',
          targetNodeId: 'node-primary',
        });
        const dupSend = await reqJson(node1Url, 'POST', '/api/runtime-license/peer-sync', {
          headers: {
            'Content-Type': 'application/json',
            [PEER_SYNC_AUTH_HEADERS.nodeId]: 'node-standby',
            [PEER_SYNC_AUTH_HEADERS.timestamp]: String(dupTs),
            [PEER_SYNC_AUTH_HEADERS.nonce]: dupNonce,
            [PEER_SYNC_AUTH_HEADERS.signature]: dupSig,
            [PEER_SYNC_AUTH_HEADERS.clusterId]: 'plant-ha-01',
            [PEER_SYNC_AUTH_HEADERS.targetNodeId]: 'node-primary',
          },
          body: dupBody,
        });
        assert.equal(dupSend.status, 200);
        assert.equal(dupSend.json.evaluation.duplicateSeatDetected, true);
        assert.equal(dupSend.json.evaluation.status, 'DUPLICATE_SEAT_DETECTED');

        // Verify IEC 62443 Safety-First Grace Behavior on Primary!
        const dupStatus = node1Mod.getPublicStatus();
        assert.equal(dupStatus.mode, 'SAFETY_GRACE_ALARM');
        assert.equal(dupStatus.grace.active, true);
        assert.equal(dupStatus.grace.killPlcIo, false, 'IEC 62443: NEVER hard-kill running PLC I/O!');
        assert.equal(dupStatus.grace.keepDriversRunning, true);
        assert.equal(dupStatus.grace.allowConfigMutations, false);
        assert.ok(dupStatus.grace.alarms.some((a) => a.code === 'LICENSE_DUPLICATE_SEAT_DETECTED'));
        assert.ok(node1Events.some((e) => e.action === 'LICENSE_DUPLICATE_SEAT_DETECTED'));

        // 5e. Recover cleanly once genuine Standby Seat 2 syncs back!
        const recoverRes = await node1Mod.runPeerSyncCycle();
        assert.equal(recoverRes.peers[0].evaluation.status, 'PAIR_VERIFIED');
        const recStatus = node1Mod.getPublicStatus();
        assert.equal(recStatus.mode, 'ACTIVE_OFFLINE');
        assert.equal(recStatus.grace.active, false);
        assert.ok(node1Events.some((e) => e.action === 'LICENSE_SAFETY_GRACE_RECOVERED'));
      } finally {
        await new Promise((r) => srv1.close(() => r()));
        await new Promise((r) => srv2.close(() => r()));
        node1Mod.close();
        node2Mod.close();
      }
    });

    // -------------------------------------------------------------------------
    // TEST 6: Runtime Clock Tamper Safety-First Grace vs Cold-Boot Fail-Closed
    // -------------------------------------------------------------------------
    await runTest('6. [4.2] Runtime clock-tamper enters IEC 62443 safety grace (no PLC kill); cold boot blocks tampered state', async () => {
      const graceDataDir = path.join(tempRoot, 'grace-test-data');
      const graceProjectId = `grace-proj-${uniqueSuffix}`;

      // Issue a valid cert for graceProjectId
      await startLicenseServer();

      const cust = await reqJson(motherBaseUrl, 'POST', '/api/license-manager/customers', {
        headers: adminHeaders,
        body: { customerCode: `GRACE-${uniqueSuffix}`, companyName: 'Safety Grace Plant' },
      });
      await reqJson(motherBaseUrl, 'POST', '/api/license-manager/projects', {
        headers: adminHeaders,
        body: { customerId: cust.json.customer.customerId, projectId: graceProjectId, projectName: 'Grace Plant', defaultTagLimit: 340 },
      });
      const lic = await reqJson(motherBaseUrl, 'POST', '/api/license-manager/licenses', {
        headers: adminHeaders,
        body: {
          customerId: cust.json.customer.customerId,
          projectId: graceProjectId,
          redundancyMode: 'single',
          maxSeats: 1,
          baseTagLimit: 340,
        },
      });
      const act = await reqJson(licenseServerUrl, 'POST', '/api/v1/activate', {
        body: { licenseKey: lic.json.licenseKey, projectId: graceProjectId, seatRole: 'single', hardware: makeHardwareSample('grace-1') },
      });
      await stopLicenseServer();

      const baseMs = Date.now();
      const graceHw = makeHardwareSample('grace-1');
      const { createNativeEnforcerAdapter: createGraceEnf } = await import('../modules/runtime-license/adapters/nativeEnforcerAdapter.mjs');
      const graceBaseEnf = createGraceEnf({ runtimeRoot: REPO_ROOT });
      const graceEnforcer = { ...graceBaseEnf, collectNativeHardware: () => graceHw };

      const graceMod = createRuntimeLicenseModule({
        runtimeRoot: tempRoot,
        dataDir: graceDataDir,
        policy: {
          schema: 'ngx.scada.runtime_license_policy.v1',
          projectId: graceProjectId,
          projectName: 'Grace Plant',
          requireActivation: true,
          verifyBundleIntegrityOnBoot: false,
          vendorPublicKey,
        },
        enforcer: graceEnforcer,
        useRegistryAnchor: false,
        healthCheckIntervalMs: 0,
        peerSyncIntervalMs: 0,
      });

      await graceMod.initializeColdBoot({ nowMs: baseMs });
      await graceMod.service.importAirGapLicense({ licenseDocument: act.json.certificate }, { nowMs: baseMs + 5000 });
      assert.equal(graceMod.getPublicStatus().mode, 'ACTIVE_OFFLINE');

      // Simulate clock jumped backward by 2 hours WHILE RUNNING -> IEC 62443 Safety-First Grace (NO PLC kill!)
      const runtimeAnomaly = graceMod.runOfflineHealthCheck({ nowMs: baseMs - 2 * 60 * 60 * 1000 });
      assert.equal(runtimeAnomaly.mode, 'SAFETY_GRACE_ALARM');
      assert.equal(runtimeAnomaly.grace.active, true);
      assert.equal(runtimeAnomaly.grace.killPlcIo, false);
      assert.equal(runtimeAnomaly.grace.keepDriversRunning, true);
      assert.equal(graceMod.isConfigMutationAllowed(), false);
      assert.ok(runtimeAnomaly.grace.alarms.some((a) => a.code === 'LICENSE_CLOCK_TAMPER_DETECTED'));
      graceMod.close();

      // Now simulate COLD BOOT into that same clock-tampered state -> MUST fail closed BEFORE drivers start!
      const coldMod = createRuntimeLicenseModule({
        runtimeRoot: tempRoot,
        dataDir: graceDataDir,
        policy: {
          schema: 'ngx.scada.runtime_license_policy.v1',
          projectId: graceProjectId,
          projectName: 'Grace Plant',
          requireActivation: true,
          verifyBundleIntegrityOnBoot: false,
          vendorPublicKey,
        },
        enforcer: graceEnforcer,
        useRegistryAnchor: false,
        healthCheckIntervalMs: 0,
        peerSyncIntervalMs: 0,
      });
      const coldRes = await coldMod.initializeColdBoot({ nowMs: baseMs - 2 * 60 * 60 * 1000 });
      assert.equal(coldRes.allowRuntimeStart, false);
      assert.equal(coldRes.mode, 'COLD_BOOT_BLOCKED');
      assert.equal(coldRes.blockingCode, 'CLOCK_TAMPER_DETECTED');
      coldMod.close();
    });

    // -------------------------------------------------------------------------
    // TEST 7: Fail-Closed Integrity Bypass Defense, Falsy Policy, VAULT_ERROR Grace & Unsigned Peer Response Rejection
    // -------------------------------------------------------------------------
    await runTest('7. [Red-Team Hardening] Deleted manifest fail-closed, falsy policy rejected, VAULT_ERROR grace & unsigned peer response rejected', async () => {
      // 7a. Falsy policy JSON (`null`) MUST throw (fail-closed, RT C-2 / CA C1)
      const falsyDir = path.join(tempRoot, 'falsy-policy-test');
      mkdirSync(path.join(falsyDir, 'config'), { recursive: true });
      writeFileSync(path.join(falsyDir, 'config', 'runtime-license-policy.json'), 'null', 'utf8');
      assert.throws(
        () => createRuntimeLicenseModule({ runtimeRoot: falsyDir, dataDir: path.join(falsyDir, 'data') }),
        /non-null JSON object|Invalid runtime license policy/i
      );

      // 7b. Deleted `.ngx-runtime-integrity.json` with verifyBundleIntegrityOnBoot MUST fail closed (RT C-2)
      const missingManDir = path.join(tempRoot, 'missing-manifest-test');
      mkdirSync(path.join(missingManDir, 'data'), { recursive: true });
      const missingManMod = createRuntimeLicenseModule({
        runtimeRoot: missingManDir,
        dataDir: path.join(missingManDir, 'data'),
        policy: {
          schema: 'ngx.scada.runtime_license_policy.v1',
          projectId: PROJECT_ID,
          projectName: PROJECT_NAME,
          buildId: 'inst-test-001',
          requireActivation: false, // Even attempting requireActivation: false MUST NOT bypass integrity check!
          verifyBundleIntegrityOnBoot: true,
          vendorPublicKey,
        },
        useRegistryAnchor: false,
        healthCheckIntervalMs: 0,
        peerSyncIntervalMs: 0,
      });
      const manBoot = await missingManMod.initializeColdBoot();
      assert.equal(manBoot.allowRuntimeStart, false);
      assert.equal(manBoot.mode, 'COLD_BOOT_BLOCKED');
      assert.equal(manBoot.blockingCode, 'RUNTIME_INTEGRITY_FAILED');
      missingManMod.close();

      // 7c. Unsigned/forged peer-sync HTTP 200 response MUST be rejected by httpPeerLicenseSyncAdapter (RT H-4)
      const { createHttpPeerLicenseSyncAdapter } = await import('../modules/runtime-license/adapters/httpPeerLicenseSyncAdapter.mjs');
      const mitmSrv = http.createServer((req, res) => {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ ok: true, localPeerSync: { certificate: { forged: true } } }));
      });
      await new Promise((r) => mitmSrv.listen(0, '127.0.0.1', r));
      try {
        const mitmUrl = `http://127.0.0.1:${mitmSrv.address().port}`;
        const peerAdapter = createHttpPeerLicenseSyncAdapter();
        const mitmRes = await peerAdapter.sendPeerSync({
          peer: { id: 'node-standby', baseUrl: mitmUrl },
          allowedBaseUrls: [mitmUrl],
          payload: { schema: REDUNDANT_PEER_SYNC_SCHEMA, projectId: PROJECT_ID, nodeId: 'node-primary', timestampMs: Date.now() },
          clusterSecret: CLUSTER_SECRET,
          localNodeId: 'node-primary',
          clusterId: 'plant-ha-01',
        });
        assert.equal(mitmRes.ok, false);
        assert.equal(mitmRes.code, 'MISSING_RESPONSE_AUTH_HEADERS');
      } finally {
        await new Promise((r) => mitmSrv.close(() => r()));
      }

      // 7d. Generic VAULT_ERROR while running MUST trigger SAFETY_GRACE_ALARM (CA H3)
      const { evaluateRunningState, evaluateColdBootGate } = await import('../modules/runtime-license/domain/policies.mjs');
      const syntheticErr = { ok: false, state: 'VAULT_ERROR', activated: false, rollbackDetected: false, clockTamperDetected: false, expired: false, tamperReason: 'SQLITE_CORRUPT' };
      const coldVaultErr = evaluateColdBootGate({ policy: { requireActivation: true, failClosedOnColdBootTamper: true }, vaultStatus: syntheticErr });
      assert.equal(coldVaultErr.allowRuntimeStart, false);
      assert.equal(coldVaultErr.mode, 'COLD_BOOT_BLOCKED');
      assert.equal(coldVaultErr.blockingCode, 'VAULT_ERROR');

      const runVaultErr = evaluateRunningState({ vaultStatus: syntheticErr });
      assert.equal(runVaultErr.mode, 'SAFETY_GRACE_ALARM');
      assert.equal(runVaultErr.killPlcIo, false);
      assert.equal(runVaultErr.allowConfigMutations, false);
      assert.ok(runVaultErr.alarms.some((a) => a.code === 'LICENSE_VAULT_CHECK_ERROR'));
    });

    // -------------------------------------------------------------------------
    // TEST 8: Governance Untouched SHA-256 Verification
    // -------------------------------------------------------------------------
    await runTest('8. Governance untouched SHA-256 verification (exportRuntimeZip.mjs & package.json)', async () => {
      const zipExporterSha = createHash('sha256')
        .update(readFileSync(path.join(REPO_ROOT, 'modules', '_core', 'exportRuntimeZip.mjs')))
        .digest('hex')
        .toUpperCase();
      const pkgJsonSha = createHash('sha256')
        .update(readFileSync(path.join(REPO_ROOT, 'package.json')))
        .digest('hex')
        .toUpperCase();
      assert.equal(zipExporterSha, '1954068FAB499544859CB53993C32E70424F6326E2E270BF85C9E0E76715551F');
      assert.equal(pkgJsonSha, 'C0D05B3A874757946DB6C0FFE572393C051847206A6500A4E428B3E18E2B287C');
    });
  } finally {
    if (primaryChild) {
      await primaryChild.stop();
    }
    for (const v of vaultsToClean) {
      try {
        if (existsSync(v.vaultPath)) {
          enforcer.vaultCleanupAnchor(v.vaultPath, v.projectId);
        }
      } catch {}
    }
    await new Promise((r) => motherServer.close(() => r()));
    licenseManager.close();
    await stopLicenseServer();
    rmSync(tempRoot, { recursive: true, force: true });
  }

  console.log(`\nPhase 4 Results: ${passed} passed, ${failed} failed.\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
