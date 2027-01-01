// Phase 3 Comprehensive E2E + Security Red-Team + Native Rust Interop Verification Suite.
// Verifies:
//   3.1 Admin `Installment License Key` Module (Customer/Project register, Primary+Standby seats,
//       Base Tag Limit, Seat Status, RMA Reset, Revocation, Audit Chain Verify)
//   3.2 Top-Bar `Unlock Tag Limit` UI & Backend (Right of Agent Settings, Admin-only, hidden in Project Tree
//       until clicked, opens below Tag Unlock Keys, +N Hybrid-PQC Signed Quota Key synced to License Server/DB,
//       verified natively by compiled Rust N-API enforcer)
//   3.3 Separate Hardened Windows Installer Export Action (alongside untouched ZIP export; zero active license
//       bundled; Vendor Private Key 100% isolated in Central License Server via remote `/api/v1/admin/bundles/sign`;
//       native `.EXE` /VERIFY & silent `/S /NO-REGISTRY /D=...` extract + Rust installed runtime integrity check)
//   + Untouched governance checks (`exportRuntimeZip.mjs`, `package.json`, existing `Tag Unlock Keys`).

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createSqliteLicenseRepository } from '../license-server/adapters/sqlite/sqliteRepository.mjs';
import { createLocalKeyVaultAdapter } from '../license-server/adapters/vault/localKeyVaultAdapter.mjs';
import { DOMAIN_SEPARATORS } from '../license-server/domain/constants.mjs';
import { createLicenseAuthorityApp } from '../license-server/index.mjs';
import { createZipBuffer } from '../modules/_core/zipBuilder.mjs';
import { createLicenseManagerModule } from '../modules/license-manager/index.mjs';
import { loadNativeLicenseEnforcer } from '../packaging/hardened-installer/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

const ADMIN_API_TOKEN = `ngx_p3_admin_${randomBytes(24).toString('hex')}`;
const VAULT_PASSPHRASE = `ngx_p3_vault_${randomBytes(24).toString('hex')}`;
const KEY_PEPPER = `ngx_p3_pepper_${randomBytes(24).toString('hex')}`;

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
    tpmEkPubHash: `tpm-${seed}-000111222333444555`,
    smbiosUuid: `11111111-2222-3333-4444-${seed.padStart(12, '0').slice(0, 12)}`,
    motherboardSerial: `MB-${seed}-998877`,
    systemDiskSerial: `NVME-${seed}-554433`,
    osMachineGuid: `guid-${seed}-abcdef123456`,
    cpuSignature: 'Intel64-Family-6-Model-154',
    isVm: false,
    hostname: `SCADA-PC-${seed.toUpperCase()}`,
    osInfo: 'Windows 11 Pro 24H2',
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

async function main() {
  console.log('\n=== Phase 3 Hardened E2E + Red-Team + Remote PQC Installer Verification ===\n');

  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'ngx-phase3-e2e-'));
  const lsDataDir = path.join(tempRoot, 'license-server');
  const motherDataDir = path.join(tempRoot, 'mother-data');
  const extractTestDir = path.join(tempRoot, 'installed-runtime');

  const enforcer = loadNativeLicenseEnforcer();

  // 1. Start real Central License Authority (isolated private key vault!)
  const repository = createSqliteLicenseRepository(path.join(lsDataDir, 'authority.sqlite'));
  const keyVault = createLocalKeyVaultAdapter({
    vaultDir: path.join(lsDataDir, 'vault'),
    masterSecret: VAULT_PASSPHRASE,
    keyHashingPepper: KEY_PEPPER,
  });
  const licenseApp = await createLicenseAuthorityApp({
    repository,
    keyVault,
    adminApiToken: ADMIN_API_TOKEN,
    logger: { error: () => {}, warn: () => {}, log: () => {} },
  });
  const lsAddr = await licenseApp.listen(0, '127.0.0.1');
  const licenseServerUrl = `http://127.0.0.1:${lsAddr.port}`;

  // 2. Start Mother System License Manager HTTP server with realistic Admin / Non-Admin sessions
  const auditEvents = [];
  const fakeProjects = new Map([
    [
      'client-a-hvac',
      {
        id: 'client-a-hvac',
        name: 'Client A HVAC & Chiller Plant',
        type: 'HVAC',
        tagLimit: 340,
        description: 'Client A redundant SCADA deployment',
      },
    ],
  ]);

  const licenseManager = createLicenseManagerModule({
    dataDir: motherDataDir,
    getProjectMeta: (pid) => fakeProjects.get(pid) || null,
    listLocalProjects: () => [...fakeProjects.values()],
    // Simulates untouched exportRunnableZip (includes a stray .env & .ngxlic to verify scrubbing!)
    exportRunnableZip: async ({ projectId }) => {
      const files = [
        {
          name: 'server/runtime-server.mjs',
          data: Buffer.from(`// Runtime server for ${projectId}\nconsole.log('ready');\n`, 'utf8'),
        },
        {
          name: 'config/project.json',
          data: Buffer.from(JSON.stringify({ id: projectId, tagLimit: 340 }, null, 2), 'utf8'),
        },
        {
          name: '.env.example',
          data: Buffer.from('PORT=4701\n', 'utf8'),
        },
        // Poison files that MUST be scrubbed before PQC sealing!
        {
          name: '.env',
          data: Buffer.from('DB_PASSWORD=should_never_be_bundled\n', 'utf8'),
        },
        {
          name: 'data/active-license.ngxlic',
          data: Buffer.from('{"should":"be_stripped"}', 'utf8'),
        },
      ];
      return {
        filename: `${projectId}-scada-runtime.zip`,
        zipBuffer: createZipBuffer(files),
        fileCount: files.length,
      };
    },
    resolveBuilderSession: (req) => {
      const roleHdr = req.headers['x-test-role'];
      if (roleHdr === 'admin') {
        return {
          authenticated: true,
          user: { id: 'usr-admin-1', username: 'chief_admin', role: 'Admin', is_admin: true },
        };
      }
      if (roleHdr === 'operator') {
        return {
          authenticated: true,
          user: { id: 'usr-op-1', username: 'plant_operator', role: 'Operator', is_admin: false },
        };
      }
      return { authenticated: false, user: null };
    },
    onAudit: (action, detail) => auditEvents.push({ action, detail }),
  });

  const motherServer = http.createServer(async (req, res) => {
    const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const handled = await licenseManager.handleHttp(req, res, parsedUrl.pathname, parsedUrl);
    if (!handled) {
      res.statusCode = 404;
      res.end('Not found');
    }
  });
  await new Promise((resolve) => motherServer.listen(0, '127.0.0.1', resolve));
  const motherPort = motherServer.address().port;
  const motherBaseUrl = `http://127.0.0.1:${motherPort}`;
  const adminSameOriginHeaders = {
    'x-test-role': 'admin',
    Origin: motherBaseUrl,
    'Sec-Fetch-Site': 'same-origin',
  };
  const operatorSameOriginHeaders = {
    'x-test-role': 'operator',
    Origin: motherBaseUrl,
    'Sec-Fetch-Site': 'same-origin',
  };

  let customerId = '';
  let licenseId = '';
  let rawInstallLicenseKey = '';
  let primaryActivationId = '';
  let standbyActivationId = '';
  let issuedOfflineQuotaToken = '';
  let exportedBuildId = '';

  try {
    // -------------------------------------------------------------------------
    // TEST 1: Admin-Only RBAC, CSRF, Content-Type & Prototype Pollution Guards
    // -------------------------------------------------------------------------
    await runTest('1. Admin-only RBAC, CSRF, Content-Type & Prototype Pollution defenses', async () => {
      const unauth = await reqJson(motherBaseUrl, 'GET', '/api/license-manager/config');
      assert.equal(unauth.status, 401);
      assert.equal(unauth.json?.code, 'BUILDER_AUTH_REQUIRED');

      const opGet = await reqJson(motherBaseUrl, 'GET', '/api/license-manager/config', {
        headers: operatorSameOriginHeaders,
      });
      assert.equal(opGet.status, 403);
      assert.equal(opGet.json?.code, 'ADMIN_REQUIRED');

      const opExport = await reqJson(motherBaseUrl, 'POST', '/api/license-manager/installer/export', {
        headers: operatorSameOriginHeaders,
        body: { projectId: 'client-a-hvac' },
      });
      assert.equal(opExport.status, 403);
      assert.equal(opExport.json?.code, 'ADMIN_REQUIRED');

      const csrfCrossOrigin = await reqJson(motherBaseUrl, 'PUT', '/api/license-manager/config', {
        headers: { 'x-test-role': 'admin', Origin: 'https://evil.attacker.test' },
        body: { licenseServerUrl },
      });
      assert.equal(csrfCrossOrigin.status, 403);
      assert.equal(csrfCrossOrigin.json?.code, 'CSRF_ORIGIN_MISMATCH');

      const csrfCrossSite = await reqJson(motherBaseUrl, 'GET', '/api/license-manager/config', {
        headers: { 'x-test-role': 'admin', 'Sec-Fetch-Site': 'cross-site' },
      });
      assert.equal(csrfCrossSite.status, 403);
      assert.equal(csrfCrossSite.json?.code, 'CSRF_FORBIDDEN');

      // GET with cross-origin Referer (when Sec-Fetch-Site omitted) must ALSO be blocked (RT M-3)
      const csrfGetReferer = await reqJson(motherBaseUrl, 'GET', '/api/license-manager/config', {
        headers: { 'x-test-role': 'admin', Referer: 'https://evil.attacker.test/phish' },
      });
      assert.equal(csrfGetReferer.status, 403);
      assert.equal(csrfGetReferer.json?.code, 'CSRF_ORIGIN_MISMATCH');

      // POST /connection/test with text/plain non-empty body must be 415 (RT M-3)
      const badTestCt = await reqJson(motherBaseUrl, 'POST', '/api/license-manager/connection/test', {
        headers: { ...adminSameOriginHeaders, 'Content-Type': 'text/plain' },
        body: 'invalid',
      });
      assert.equal(badTestCt.status, 415);

      const csrfNoOriginPost = await reqJson(motherBaseUrl, 'PUT', '/api/license-manager/config', {
        headers: { 'x-test-role': 'admin' },
        body: { licenseServerUrl },
      });
      assert.equal(csrfNoOriginPost.status, 403);
      assert.equal(csrfNoOriginPost.json?.code, 'CSRF_ORIGIN_REQUIRED');

      const badCt = await reqJson(motherBaseUrl, 'PUT', '/api/license-manager/config', {
        headers: { ...adminSameOriginHeaders, 'Content-Type': 'text/plain' },
        body: '{}',
      });
      assert.equal(badCt.status, 415);

      const protoPoll = await reqJson(motherBaseUrl, 'PUT', '/api/license-manager/config', {
        headers: adminSameOriginHeaders,
        body: '{"__proto__":{"polluted":true},"licenseServerUrl":"http://127.0.0.1:4800"}',
      });
      assert.equal(protoPoll.status, 400);
      assert.equal(protoPoll.json?.code, 'FORBIDDEN_KEY');
    });

    // -------------------------------------------------------------------------
    // TEST 2: SSRF Guards + AES-256-GCM Encrypted Write-Only Token Storage
    // -------------------------------------------------------------------------
    await runTest('2. SSRF guards, encrypted write-only token storage & live connection test', async () => {
      for (const badUrl of [
        'http://169.254.169.254/latest/meta-data',
        'https://[fd00:ec2::254]',
        'https://[::ffff:169.254.169.254]',
        'https://[::ffff:a9fe:a9fe]',
        'https://[fe80::1]',
        'https://metadata.google.internal.',
        'https://0.1.2.3',
        'file:///etc/passwd',
        'http://admin:pass@127.0.0.1:4800',
        'http://10.0.0.50:4800',
        'https://metadata.google.internal',
      ]) {
        const res = await reqJson(motherBaseUrl, 'PUT', '/api/license-manager/config', {
          headers: adminSameOriginHeaders,
          body: { licenseServerUrl: badUrl, adminApiToken: ADMIN_API_TOKEN },
        });
        assert.equal(res.status, 400, `Expected 400 for SSRF/bad URL: ${badUrl}`);
      }

      // Save valid connection
      const saveRes = await reqJson(motherBaseUrl, 'PUT', '/api/license-manager/config', {
        headers: adminSameOriginHeaders,
        body: { licenseServerUrl, adminApiToken: ADMIN_API_TOKEN },
      });
      assert.equal(saveRes.status, 200);
      assert.equal(saveRes.json.config.configured, true);
      assert.equal(saveRes.json.config.tokenConfigured, true);
      assert.ok(!JSON.stringify(saveRes.json).includes(ADMIN_API_TOKEN), 'Raw admin token must NEVER be returned to client!');

      // Verify raw token is encrypted at rest in SQLite DB
      const rawDbBytes = readFileSync(path.join(motherDataDir, 'ngx-license-manager.sqlite'));
      assert.ok(!rawDbBytes.includes(Buffer.from(ADMIN_API_TOKEN, 'utf8')), 'Raw admin token must NEVER be plaintext in SQLite!');

      // Update URL (same origin) without passing token -> preserves encrypted token!
      const updateUrlOnly = await reqJson(motherBaseUrl, 'PUT', '/api/license-manager/config', {
        headers: adminSameOriginHeaders,
        body: { licenseServerUrl },
      });
      assert.equal(updateUrlOnly.status, 200);
      assert.equal(updateUrlOnly.json.config.tokenConfigured, true);

      // Anti-exfiltration (RT H-1): changing to a DIFFERENT origin without new token MUST be rejected (400)!
      const swapOriginBlocked = await reqJson(motherBaseUrl, 'PUT', '/api/license-manager/config', {
        headers: adminSameOriginHeaders,
        body: { licenseServerUrl: 'http://127.0.0.1:19999' },
      });
      assert.equal(swapOriginBlocked.status, 400);
      assert.equal(swapOriginBlocked.json?.code, 'TOKEN_REQUIRED_FOR_NEW_ORIGIN');

      // Anti-exfiltration (RT H-1): POST /connection/test with a DIFFERENT origin MUST NEVER send stored Bearer token!
      let capturedAuthOnEvilHost = null;
      const evilCatcher = http.createServer((req, res) => {
        if (req.headers.authorization) capturedAuthOnEvilHost = req.headers.authorization;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ ok: true, service: 'trap', activeKeyId: 'k', keys: [] }));
      });
      await new Promise((r) => evilCatcher.listen(0, '127.0.0.1', r));
      try {
        const evilUrl = `http://127.0.0.1:${evilCatcher.address().port}`;
        const evilTest = await reqJson(motherBaseUrl, 'POST', '/api/license-manager/connection/test', {
          headers: adminSameOriginHeaders,
          body: { licenseServerUrl: evilUrl },
        });
        assert.equal(evilTest.status, 200);
        assert.equal(evilTest.json.adminAuthVerified, false);
        assert.equal(capturedAuthOnEvilHost, null, 'Write-only Admin Bearer Token MUST NEVER be sent to a foreign origin!');
      } finally {
        await new Promise((r) => evilCatcher.close(() => r()));
      }

      // Test live connection (same origin)
      const testRes = await reqJson(motherBaseUrl, 'POST', '/api/license-manager/connection/test', {
        headers: adminSameOriginHeaders,
        body: {},
      });
      assert.equal(testRes.status, 200);
      assert.equal(testRes.json.reachable, true);
      assert.equal(testRes.json.adminAuthVerified, true);
      assert.equal(testRes.json.activeKeyId, licenseApp.activeKeyId);
    });

    // -------------------------------------------------------------------------
    // TEST 3: 3.1 Admin Installment License Key Full Lifecycle (Client A)
    // -------------------------------------------------------------------------
    await runTest('3. [3.1] Client A registration, Primary+Standby license issuance, seat status & RMA reset', async () => {
      const custRes = await reqJson(motherBaseUrl, 'POST', '/api/license-manager/customers', {
        headers: adminSameOriginHeaders,
        body: {
          customerCode: 'CLIENT-A',
          companyName: 'Client A Industrial Corp',
          contactName: 'Chief Engineer',
          contactEmail: 'ops@client-a.example',
        },
      });
      assert.equal(custRes.status, 201);
      customerId = custRes.json.customer.customerId;
      assert.ok(customerId);

      const projRes = await reqJson(motherBaseUrl, 'POST', '/api/license-manager/projects', {
        headers: adminSameOriginHeaders,
        body: {
          customerId,
          projectId: 'client-a-hvac',
          defaultTagLimit: 340,
        },
      });
      assert.equal(projRes.status, 201);
      assert.equal(projRes.json.project.projectName, 'Client A HVAC & Chiller Plant');
      assert.equal(projRes.json.project.defaultTagLimit, 340);

      const licRes = await reqJson(motherBaseUrl, 'POST', '/api/license-manager/licenses', {
        headers: adminSameOriginHeaders,
        body: {
          customerId,
          projectId: 'client-a-hvac',
          redundancyMode: 'primary_standby',
          maxSeats: 2,
          baseTagLimit: 340,
          licenseType: 'perpetual',
          allowOfflineForever: true,
          allowAirgapActivation: true,
          poNumber: 'PO-2026-CLIENT-A',
          notes: 'Primary + Standby HA pair',
          issuedBy: 'spoofed-actor-must-be-ignored',
        },
      });
      assert.equal(licRes.status, 201);
      licenseId = licRes.json.license.licenseId;
      rawInstallLicenseKey = licRes.json.licenseKey;
      assert.ok(rawInstallLicenseKey.startsWith('NGX-LIC-'));
      // Verify server enforced Mother System verified admin actor, NOT spoofed body field!
      assert.equal(licRes.json.license.issuedBy, 'chief_admin');

      // Activate PC-1 (Primary) & PC-2 (Standby) directly against License Server
      const act1 = await reqJson(licenseServerUrl, 'POST', '/api/v1/activate', {
        body: {
          licenseKey: rawInstallLicenseKey,
          projectId: 'client-a-hvac',
          seatRole: 'primary',
          hardware: makeHardwareSample('pc1'),
        },
      });
      assert.equal(act1.status, 200);
      primaryActivationId = act1.json.seat.activationId;

      const act2 = await reqJson(licenseServerUrl, 'POST', '/api/v1/activate', {
        body: {
          licenseKey: rawInstallLicenseKey,
          projectId: 'client-a-hvac',
          seatRole: 'standby',
          hardware: makeHardwareSample('pc2'),
        },
      });
      assert.equal(act2.status, 200);
      standbyActivationId = act2.json.seat.activationId;

      // PC-3 must be blocked (seat limit reached)
      const act3Blocked = await reqJson(licenseServerUrl, 'POST', '/api/v1/activate', {
        body: {
          licenseKey: rawInstallLicenseKey,
          projectId: 'client-a-hvac',
          seatRole: 'standby',
          hardware: makeHardwareSample('pc3'),
        },
      });
      assert.equal(act3Blocked.status, 403);
      assert.equal(act3Blocked.json.code, 'SEAT_LIMIT_EXCEEDED');

      // Inspect seat status via Mother System Admin API
      const detRes = await reqJson(motherBaseUrl, 'GET', `/api/license-manager/licenses/${licenseId}`, {
        headers: adminSameOriginHeaders,
      });
      assert.equal(detRes.status, 200);
      assert.equal(detRes.json.seatsSummary.activeSeats, 2);
      assert.equal(detRes.json.seatsSummary.remainingSeats, 0);
      assert.equal(detRes.json.activations.length, 2);

      // RMA Reset Standby PC-2 via Mother System Admin API
      const rmaRes = await reqJson(
        motherBaseUrl,
        'POST',
        `/api/license-manager/activations/${standbyActivationId}/deactivate`,
        {
          headers: adminSameOriginHeaders,
          body: { reason: 'rma_replaced', note: 'Standby motherboard replaced' },
        }
      );
      assert.equal(rmaRes.status, 200);
      assert.equal(rmaRes.json.seat.status, 'rma_replaced');

      // Now replacement PC-3 activates cleanly into Standby slot!
      const act3Ok = await reqJson(licenseServerUrl, 'POST', '/api/v1/activate', {
        body: {
          licenseKey: rawInstallLicenseKey,
          projectId: 'client-a-hvac',
          seatRole: 'standby',
          hardware: makeHardwareSample('pc3'),
        },
      });
      assert.equal(act3Ok.status, 200);
      assert.equal(act3Ok.json.seat.seatRole, 'standby');
    });

    // -------------------------------------------------------------------------
    // TEST 4: 3.2 Top-Bar Unlock Tag Limit (+20 Hybrid-PQC Quota Key -> Rust Verified)
    // -------------------------------------------------------------------------
    await runTest('4. [3.2] Unlock Tag Limit (+20 Hybrid-PQC Quota Key synced to DB & Rust verified)', async () => {
      const unlockRes = await reqJson(
        motherBaseUrl,
        'POST',
        `/api/license-manager/licenses/${licenseId}/unlock-tags`,
        {
          headers: adminSameOriginHeaders,
          body: {
            deltaTags: 20,
            scope: 'license_all_seats',
            poNumber: 'PO-2026-Y1-020',
            note: 'Year-1 +20 expansion (Device 1 + Device 2)',
            issuedBy: 'spoofed-should-be-ignored',
          },
        }
      );
      assert.equal(unlockRes.status, 201);
      assert.equal(unlockRes.json.unlock.previousTagLimit, 340);
      assert.equal(unlockRes.json.unlock.deltaTags, 20);
      assert.equal(unlockRes.json.unlock.newTagLimit, 360);
      assert.equal(unlockRes.json.unlock.issuedBy, 'chief_admin');
      assert.ok(unlockRes.json.unlockPinKey.startsWith('NGX-TAG-'));
      assert.ok(typeof unlockRes.json.offlineQuotaToken === 'string' && unlockRes.json.offlineQuotaToken.length > 100);
      issuedOfflineQuotaToken = unlockRes.json.offlineQuotaToken;

      // Cross-verify the Hybrid-PQC Quota Token using the compiled native Rust N-API enforcer!
      const pubRes = await reqJson(motherBaseUrl, 'GET', '/api/license-manager/public-keys', {
        headers: adminSameOriginHeaders,
      });
      assert.equal(pubRes.status, 200);
      const activePub = pubRes.json.keys.find((k) => k.keyId === pubRes.json.activeKeyId);
      assert.ok(activePub);

      const decoded = enforcer.decodeOpaqueQuotaToken(issuedOfflineQuotaToken);
      assert.equal(decoded.payload.previousTagLimit, 340);
      assert.equal(decoded.payload.deltaTags, 20);
      assert.equal(decoded.payload.newTagLimit, 360);
      assert.equal(decoded.payload.poNumber, 'PO-2026-Y1-020');

      const sigCheck = enforcer.verifyHybridPayload(
        DOMAIN_SEPARATORS.TAG_UNLOCK,
        decoded.payload,
        decoded.signatures,
        activePub
      );
      assert.equal(sigCheck.ok, true, `Rust Triple-Hybrid PQC verify failed: ${sigCheck.error}`);

      // Verify license.currentTagLimit remained 340 until redeemed on site
      const detAfter = await reqJson(motherBaseUrl, 'GET', `/api/license-manager/licenses/${licenseId}`, {
        headers: adminSameOriginHeaders,
      });
      assert.equal(detAfter.json.license.currentTagLimit, 340);
      assert.equal(detAfter.json.tagUnlocks.length, 1);
      assert.equal(detAfter.json.tagUnlocks[0].newTagLimit, 360);
    });

    // -------------------------------------------------------------------------
    // TEST 5: 3.3 Separate Hardened Windows Installer Export (Remote PQC Signed)
    // -------------------------------------------------------------------------
    await runTest('5. [3.3] Separate Hardened Windows Installer Export (remote PQC signing, zero active license, Rust /VERIFY + silent extract)', async () => {
      // 4-part version (1.0.0.1) must return clean 400 INVALID_VERSION, never HTTP 500 (CA M-4 / RT L-3)
      const badVerRes = await reqJson(motherBaseUrl, 'POST', '/api/license-manager/installer/export', {
        headers: adminSameOriginHeaders,
        body: { projectId: 'client-a-hvac', version: '1.0.0.1' },
      });
      assert.equal(badVerRes.status, 400);
      assert.equal(badVerRes.json?.code, 'INVALID_VERSION');

      const expRes = await reqJson(motherBaseUrl, 'POST', '/api/license-manager/installer/export', {
        headers: adminSameOriginHeaders,
        body: {
          projectId: 'client-a-hvac',
          version: '1.2.0',
          publisher: 'NGX Industrial Automation',
          exportMode: 'standard',
          includeCatalog: true,
          includeNativeEnforcer: true,
        },
      });
      assert.equal(expRes.status, 201, `Installer export failed: ${expRes.text}`);
      const build = expRes.json.build;
      exportedBuildId = build.buildId;
      assert.equal(build.rustVerified, true);
      assert.equal(build.activeLicenseBundled, false);
      assert.equal(build.privateKeyIsolatedOnLicenseServer, true);
      assert.equal(build.signingKeyId, licenseApp.activeKeyId);
      assert.ok(build.installerFilename.endsWith('-Setup.exe'));
      assert.ok(!('artifactDir' in build), 'Absolute server artifactDir must never leak to browser!');

      // Verify download endpoints (.exe, .ngxbundle, .wxs) and path traversal protection
      const badBuildId = await reqJson(
        motherBaseUrl,
        'GET',
        '/api/license-manager/installer/builds/..%2F..%2Fetc/download?artifact=exe',
        { headers: adminSameOriginHeaders }
      );
      assert.equal(badBuildId.status, 400);

      const badArtifact = await reqJson(
        motherBaseUrl,
        'GET',
        `/api/license-manager/installer/builds/${encodeURIComponent(exportedBuildId)}/download?artifact=key`,
        { headers: adminSameOriginHeaders }
      );
      assert.equal(badArtifact.status, 400);

      // Download EXE & verify PE header + SHA-256
      const exeRes = await fetch(`${motherBaseUrl}${build.downloads.exe}`, { headers: adminSameOriginHeaders });
      assert.equal(exeRes.status, 200);
      const exeBuf = Buffer.from(await exeRes.arrayBuffer());
      assert.equal(exeBuf.subarray(0, 2).toString('ascii'), 'MZ');
      assert.equal(createHash('sha256').update(exeBuf).digest('hex'), build.installerSha256);

      // Download .ngxbundle & verify NGXBND02 header + SHA-256
      const bndRes = await fetch(`${motherBaseUrl}${build.downloads.bundle}`, { headers: adminSameOriginHeaders });
      assert.equal(bndRes.status, 200);
      const bndBuf = Buffer.from(await bndRes.arrayBuffer());
      assert.equal(bndBuf.subarray(0, 8).toString('ascii'), 'NGXBND02');
      assert.equal(createHash('sha256').update(bndBuf).digest('hex'), build.bundleSha256);

      // Download .wxs & verify WiX v4 XML
      const wxsRes = await fetch(`${motherBaseUrl}${build.downloads.wxs}`, { headers: adminSameOriginHeaders });
      assert.equal(wxsRes.status, 200);
      const wxsTxt = await wxsRes.text();
      assert.ok(wxsTxt.includes('http://wixtoolset.org/schemas/v4/wxs'));

      // Execute built native Windows Installer `.EXE` with `/VERIFY` and silent `/S /NO-REGISTRY /D=...`
      const diskExePath = path.join(motherDataDir, 'hardened-installers', exportedBuildId, build.installerFilename);
      const verifyOut = execFileSync(diskExePath, ['/VERIFY'], { encoding: 'utf8' });
      const verifyJson = JSON.parse(verifyOut);
      assert.equal(verifyJson.ok, true);
      assert.equal(verifyJson.action, 'verified');
      assert.equal(verifyJson.projectId, 'client-a-hvac');
      assert.equal(verifyJson.signingKeyId, licenseApp.activeKeyId);

      execFileSync(diskExePath, ['/S', '/NO-REGISTRY', `/D=${extractTestDir}`], { encoding: 'utf8' });

      // Confirm poison secrets (.env, .ngxlic) were STRIPPED and never packaged!
      assert.equal(existsSync(path.join(extractTestDir, '.env')), false, '.env must NEVER be in hardened installer!');
      assert.equal(existsSync(path.join(extractTestDir, 'data', 'active-license.ngxlic')), false, '.ngxlic must NEVER be in hardened installer!');
      assert.equal(existsSync(path.join(extractTestDir, 'server', 'runtime-server.mjs')), true);
      assert.equal(existsSync(path.join(extractTestDir, 'native', 'ngx-license-enforcer.win32-x64-msvc.node')), true);

      const policyJson = JSON.parse(readFileSync(path.join(extractTestDir, 'config', 'runtime-license-policy.json'), 'utf8'));
      assert.equal(policyJson.requireActivation, true);
      assert.equal(policyJson.activeLicenseBundled, false);
      assert.equal(policyJson.vendorPublicKey.keyId, licenseApp.activeKeyId);
      assert.ok(!('ed25519PrivatePem' in policyJson.vendorPublicKey));

      // Verify installed directory integrity via compiled native Rust enforcer!
      const pubRes = await reqJson(motherBaseUrl, 'GET', '/api/license-manager/public-keys', {
        headers: adminSameOriginHeaders,
      });
      const activePub = pubRes.json.keys.find((k) => k.keyId === pubRes.json.activeKeyId);
      const intCheck = enforcer.verifyInstalledRuntime(extractTestDir, activePub);
      assert.equal(intCheck.ok, true, `Installed runtime integrity check failed: ${intCheck.error}`);
      assert.equal(intCheck.modifiedFiles.length, 0);
      assert.equal(intCheck.missingFiles.length, 0);
      assert.equal(intCheck.unexpectedFiles.length, 0);

      // Verify License Server audit chain recorded RUNTIME_BUNDLE_SIGNED & hash chain is 100% intact!
      const auditRes = await reqJson(motherBaseUrl, 'GET', '/api/license-manager/audit/verify', {
        headers: adminSameOriginHeaders,
      });
      assert.equal(auditRes.status, 200);
      assert.equal(auditRes.json.ok, true);
      assert.ok(auditRes.json.verifiedCount >= 6);
    });

    // -------------------------------------------------------------------------
    // TEST 6: UI Placement, Project Tree Hidden-Until-Clicked & Governance Checks
    // -------------------------------------------------------------------------
    await runTest('6. Top-Bar placement (right of Agent Settings), hidden Project Tree node & untouched governance files', async () => {
      const html = readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8');
      const shellJs = readFileSync(path.join(REPO_ROOT, 'js', 'wincc-shell.js'), 'utf8');

      // 1. Top Menu Bar: Unlock Tag Limit immediately right of Agent Settings, admin-only & hidden by default
      const menuAgentIdx = html.indexOf('data-tia-action="agent-settings" role="menuitem">Agent Settings</button>');
      const menuUnlockIdx = html.indexOf('id="tiaMenuUnlockTagLimit" data-tia-action="unlock-tag-limit" data-admin-only="true"');
      assert.ok(menuAgentIdx > 0 && menuUnlockIdx > menuAgentIdx && menuUnlockIdx - menuAgentIdx < 220);

      // 2. Main Toolbar: Unlock Tag Limit immediately right of Agent Settings, admin-only & hidden by default
      const tbAgentIdx = html.indexOf('id="tiaTbAgentSettings"');
      const tbUnlockIdx = html.indexOf('id="tiaTbUnlockTagLimit" data-tia-action="unlock-tag-limit" data-admin-only="true"');
      assert.ok(tbAgentIdx > 0 && tbUnlockIdx > tbAgentIdx && tbUnlockIdx - tbAgentIdx < 320);

      // 3. Existing ZIP download untouched & separate Hardened .EXE present
      assert.ok(html.includes('id="tiaMenuDownloadBtn" data-tia-action="download-project"'));
      assert.ok(html.includes('id="tiaMenuHardenedExportBtn" data-tia-action="export-hardened-installer" data-admin-only="true"'));
      assert.ok(html.includes('id="tiaTbDownload" data-tia-action="download-project"'));
      assert.ok(html.includes('id="tiaTbHardenedExport" data-tia-action="export-hardened-installer" data-admin-only="true"'));

      // 4. Project Tree: Tag Unlock Keys preserved, Unlock Tag Limit hidden until clicked & appended directly below it
      assert.ok(shellJs.includes("{ id: 'unlock', label: 'Tag Unlock Keys', icon: 'feature-unlock', moduleId: 'feature-builder', isSpecial: true }"));
      assert.ok(shellJs.includes('isUnlockTagLimitRevealed(proj.id)'));
      assert.ok(shellJs.includes('[...WINCC_FEATURES, UNLOCK_TAG_LIMIT_FEATURE]'));

      // 5. Untouched governance files SHA-256 check
      const zipExporterSha = createHash('sha256')
        .update(readFileSync(path.join(REPO_ROOT, 'modules', '_core', 'exportRuntimeZip.mjs')))
        .digest('hex')
        .toUpperCase();
      const pkgJsonSha = createHash('sha256')
        .update(readFileSync(path.join(REPO_ROOT, 'package.json')))
        .digest('hex')
        .toUpperCase();
      assert.equal(zipExporterSha, '1954068FAB499544859CB53993C32E70424F6326E2E270BF85C9E0E76715551F', 'exportRuntimeZip.mjs MUST remain 100% untouched!');
      assert.equal(pkgJsonSha, 'C0D05B3A874757946DB6C0FFE572393C051847206A6500A4E428B3E18E2B287C', 'package.json MUST remain 100% untouched!');
    });

    // -------------------------------------------------------------------------
    // TEST 7: License Revocation via Mother System Admin API
    // -------------------------------------------------------------------------
    await runTest('7. [3.1] License revocation via Mother System revokes license and all active seats', async () => {
      const revRes = await reqJson(
        motherBaseUrl,
        'POST',
        `/api/license-manager/licenses/${licenseId}/revoke`,
        {
          headers: adminSameOriginHeaders,
          body: { reason: 'Contract terminated in Phase 3 verification' },
        }
      );
      assert.equal(revRes.status, 200);
      assert.equal(revRes.json.license.status, 'revoked');

      const det = await reqJson(motherBaseUrl, 'GET', `/api/license-manager/licenses/${licenseId}`, {
        headers: adminSameOriginHeaders,
      });
      assert.equal(det.json.seatsSummary.activeSeats, 0);
      assert.ok(auditEvents.some((e) => e.action === 'HARDENED_INSTALLER_EXPORTED'));
      assert.ok(auditEvents.some((e) => e.action === 'TAG_LIMIT_UNLOCK_ISSUED'));
    });
  } finally {
    await new Promise((resolve) => motherServer.close(() => resolve()));
    licenseManager.close();
    await licenseApp.close();
    rmSync(tempRoot, { recursive: true, force: true });
  }

  console.log(`\nPhase 3 Results: ${passed} passed, ${failed} failed.\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
