// Phase 6: Full-System Security Hardening (Mother System + Runnable Runtime, IEC 62443 Sweep) E2E Suite
// Verifies all Phase 6.1 & 6.2 controls end-to-end against live Mother System and live Standalone Runtime.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import {
  ensureVendorKeypair,
  signEntitlementGrant,
  verifyEntitlementGrant,
} from '../modules/_core/entitlementCrypto.mjs';
import { checkBrowserCsrf } from '../modules/_core/httpUtils.mjs';
import { createMcpBridge } from '../modules/_core/mcpBridge.mjs';
import { buildRuntimeServerSource } from '../modules/_core/runtimeServerTemplate.mjs';
import { extractZipBuffer } from '../modules/_core/zipBuilder.mjs';
import { validatePeerUrl } from '../modules/lan-sync/domain/securityPolicy.mjs';
import { CLUSTER_AUTH_HEADERS, createReplayGuard, signClusterMessage } from '../modules/redundancy/domain/security.mjs';
import { auditCommConfigAgainstRegistry } from '../modules/runtime-license/domain/tagQuotaDomain.mjs';
import {
  assertNoEmbeddedPrivateKeyContent,
  validateBundleRelativePath,
} from '../packaging/hardened-installer/domain/bundlePolicy.mjs';
import { buildXlsxWorkbook } from '../server-xlsx.mjs';
import { normalizeOllamaBaseUrl } from '../server/ai-projects/providers/ollama.provider.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const BUILDER_PORT = 4798;
const BUILDER_BASE = `http://127.0.0.1:${BUILDER_PORT}`;
const RUNTIME_PORT = 4898;
const RUNTIME_BASE = `http://127.0.0.1:${RUNTIME_PORT}`;

const RESULTS = [];

async function runTest(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    const ms = Date.now() - t0;
    RESULTS.push({ name, ok: true, ms });
    console.log(`  [PASS] ${name} (${ms}ms)`);
  } catch (err) {
    const ms = Date.now() - t0;
    RESULTS.push({ name, ok: false, ms, error: err?.stack || String(err) });
    console.error(`  [FAIL] ${name} (${ms}ms): ${err?.message || err}`);
    throw err;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForHealth(url, timeoutMs = 25_000, getLogs = () => '') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {
      // still booting
    }
    await sleep(200);
  }
  throw new Error(`Timed out waiting for ${url}.\nLogs:\n${getLogs()}`);
}

function extractCookiePair(headers) {
  const list = typeof headers.getSetCookie === 'function'
    ? headers.getSetCookie()
    : [headers.get('set-cookie')].filter(Boolean);
  for (const raw of list) {
    const pair = String(raw || '').split(';')[0].trim();
    if (pair && pair.includes('=')) return { pair, raw: String(raw) };
  }
  return { pair: '', raw: '' };
}

async function httpReq(base, method, route, { headers = {}, body = undefined, rawBody = undefined } = {}) {
  const reqHeaders = { ...headers };
  let payload;
  if (rawBody !== undefined) {
    payload = rawBody;
  } else if (body !== undefined) {
    if (!Object.keys(reqHeaders).some((k) => k.toLowerCase() === 'content-type')) {
      reqHeaders['Content-Type'] = 'application/json';
    }
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${base}${route}`, {
    method,
    headers: reqHeaders,
    body: payload,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return {
    status: res.status,
    ok: res.ok,
    headers: res.headers,
    json,
    text,
    cookie: extractCookiePair(res.headers),
  };
}

function sendRawHttpPacket(port, rawHttp) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host: '127.0.0.1', port });
    let data = '';
    const timer = setTimeout(() => {
      sock.destroy();
      resolve(data);
    }, 3000);
    sock.on('connect', () => {
      sock.write(rawHttp);
    });
    sock.on('data', (chunk) => {
      data += chunk.toString('utf8');
      if (data.includes('\r\n\r\n')) {
        clearTimeout(timer);
        sock.end();
        resolve(data);
      }
    });
    sock.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function stopChild(child) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null) return resolve();
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    child.once('exit', finish);
    try { child.kill('SIGTERM'); } catch {}
    setTimeout(() => {
      if (!done) {
        try { child.kill('SIGKILL'); } catch {}
        finish();
      }
    }, 4000).unref?.();
  });
}

async function main() {
  console.log('\n=== Phase 6: Full-System IEC 62443 Security Hardening E2E Verification ===\n');

  const tmpRoot = mkdtempSync(path.join(ROOT, 'data', '.tmp-phase6-sec-'));
  let builderProc = null;
  let runtimeProc = null;
  const builderLogs = [];
  const runtimeLogs = [];

  try {
    // ── 1. Phase 6.1a: Vendor Ed25519 Key Isolation, DPAPI Sealing & Auto-Migration ──
    await runTest('6.1a Vendor Ed25519 key isolation, DPAPI sealing, legacy shred & bundle scanner', async () => {
      const keyDataDir = path.join(tmpRoot, 'vendor-key-test');
      mkdirSync(keyDataDir, { recursive: true });

      // Seed a legacy plaintext data/vendor-ed25519.key
      const legacyPair = crypto.generateKeyPairSync('ed25519', {
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      });
      const legacyPrivPath = path.join(keyDataDir, 'vendor-ed25519.key');
      writeFileSync(legacyPrivPath, legacyPair.privateKey, 'utf8');

      // Ensure migration isolates & shreds legacy plaintext file
      const migrated = ensureVendorKeypair(keyDataDir);
      assert.equal(existsSync(legacyPrivPath), false, 'Legacy plaintext data/vendor-ed25519.key MUST be shredded and removed');
      assert.equal(existsSync(path.join(keyDataDir, 'vendor-ed25519.pub.pem')), true, 'Public key PEM must remain in dataDir');
      assert.equal(migrated.publicKeyPem.trim(), legacyPair.publicKey.trim(), 'Migrated keypair must preserve exact public key');
      if (process.platform === 'win32') {
        assert.equal(migrated.keyIsolationMode, 'isolated-dpapi', 'Windows build must seal vendor key with native DPAPI');
        assert.ok(migrated.privateKeyPath.endsWith('vendor-ed25519.key.dpapi'));
        assert.equal(existsSync(path.join(keyDataDir, 'private', 'vendor-keys', 'vendor-ed25519.key')), false);
      }

      // Second call unseals identically and signs/verifies grant
      const reloaded = ensureVendorKeypair(keyDataDir);
      assert.equal(reloaded.keyFingerprint, migrated.keyFingerprint);
      const signed = signEntitlementGrant({ projectId: 'proj_p6', features: { alarms: { enable: ['T1'] } } }, reloaded.privateKeyPem);
      const verified = verifyEntitlementGrant(signed.token, reloaded.publicKeyPem, 'proj_p6');
      assert.equal(verified.ok, true, 'Unsealed vendor key must sign & verify entitlement grants');

      // Hardened bundle scanner catches .dpapi, runtime.sqlite, new JSON key markers, and >4MiB embedded keys
      assert.throws(() => validateBundleRelativePath('data/private/vendor-keys/vendor-ed25519.key.dpapi'), /forbidden/i);
      assert.throws(() => validateBundleRelativePath('data/runtime.sqlite'), /forbidden/i);
      assert.throws(() => validateBundleRelativePath('config/secret.dpapi'), /forbidden/i);
      assert.throws(
        () => assertNoEmbeddedPrivateKeyContent('config/leak.json', Buffer.from('{"ed25519PrivatePem":"secret"}')),
        /private key material/i
      );
      const bigBuf = Buffer.concat([Buffer.alloc(4_600_000, 0x41), Buffer.from('-----BEGIN PRIVATE KEY-----')]);
      assert.throws(
        () => assertNoEmbeddedPrivateKeyContent('assets/big.bin', bigBuf),
        /private key material/i,
        'Scanner MUST inspect files > 4 MiB in chunks'
      );
    });

    // ── 2. Phase 6.1b: Safe Read-Only SQL, Legacy PIN Leak/Rate-Limit, Backup Secret Scrub & XLSX Formula Escaping ──
    await runTest('6.1b Safe SQL ACL/pragma bypass blocked, PIN leak removed + rate-limited, backup scrubbed, XLSX formula neutralized', async () => {
      const dbMod = await import('../server-db.mjs');
      dbMod.initDatabase();

      // Quoted schema & CRIT-A single-quote-in-quoted-identifier / comma-join / derived-table bypasses MUST be blocked
      for (const badSql of [
        'SELECT * FROM "main"."assets"',
        'SELECT * FROM [main].[assets]',
        'SELECT * FROM `main`.`assets`',
        'SELECT 1 AS "\'", (SELECT value FROM crypto_keys LIMIT 1) AS "\'" FROM assets',
        'SELECT * FROM assets, crypto_keys',
        'SELECT * FROM assets JOIN alarms ON 1=1, communication_settings',
        'SELECT * FROM assets NOT INDEXED, communication_settings',
        'SELECT * FROM (assets)',
        'SELECT * FROM pragma_database_list',
        'SELECT * FROM pragma_table_list',
        'SELECT zeroblob(10000000)',
        'WITH RECURSIVE cnt(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM cnt) SELECT x FROM cnt',
        'SELECT * FROM crypto_keys',
      ]) {
        const res = dbMod.runReadOnlySql(badSql, { role: 'viewer', acl: ['MTR-01'] });
        assert.equal(res.ok, false, `SQL MUST be blocked: ${badSql}`);
        assert.equal(res.statusCode, 403, `Expected 403 for SQL: ${badSql}, got ${res.statusCode}: ${res.error}`);
      }

      // Legacy PIN error must NOT leak demo PINs and MUST rate-limit
      const fakeIp = `10.99.99.${Math.floor(Math.random() * 200) + 10}`;
      let lastRes = null;
      for (let i = 0; i < 10; i++) {
        lastRes = dbMod.authenticateUser({ userId: 'u1', pin: '9999', clientIp: fakeIp });
        assert.equal(lastRes.ok, false);
        assert.ok(!String(lastRes.error || '').includes('2027'), '401 error MUST NOT leak demo PIN 2027');
        assert.ok(!String(lastRes.error || '').includes('1234'), '401 error MUST NOT leak demo PIN 1234');
      }
      assert.equal(lastRes.statusCode, 429, 'Repeated failed legacy PIN attempts MUST be rate-limited (429)');

      // Backup MUST NOT contain crypto_keys or sessions
      const bkp = dbMod.createSqliteBackup('PHASE6_TEST');
      assert.equal(bkp.ok, true, `Backup failed: ${bkp.error}`);
      const bkpDbPath = path.join(dbMod.DATA_DIR, 'backups', bkp.backupId, dbMod.DB_FILENAME);
      const bkpHandle = new DatabaseSync(bkpDbPath, { readOnly: true });
      try {
        const keyCnt = bkpHandle.prepare('SELECT COUNT(*) AS c FROM crypto_keys').get().c;
        const sessCnt = bkpHandle.prepare('SELECT COUNT(*) AS c FROM sessions').get().c;
        assert.equal(keyCnt, 0, 'Backup SQLite DB MUST have 0 rows in crypto_keys');
        assert.equal(sessCnt, 0, 'Backup SQLite DB MUST have 0 rows in sessions');
      } finally {
        bkpHandle.close();
        try { rmSync(path.join(dbMod.DATA_DIR, 'backups', bkp.backupId), { recursive: true, force: true }); } catch {}
      }

      // XLSX formula neutralization (including leading-space formulas)
      const xlsxBuf = buildXlsxWorkbook({ rows: [['Name'], ["=CMD|' /C calc'!A0"], ['+1+1'], [' =HYPERLINK("http://evil")']] });
      const xlsxOutDir = path.join(tmpRoot, 'xlsx-out');
      extractZipBuffer(xlsxBuf, xlsxOutDir);
      const sheet1 = readFileSync(path.join(xlsxOutDir, 'xl', 'worksheets', 'sheet1.xml'), 'utf8');
      assert.ok(sheet1.includes('&apos;=CMD|') || sheet1.includes("'=CMD|"), `XLSX builder must prefix leading = formula: ${sheet1}`);
      assert.ok(sheet1.includes('&apos;+1+1') || sheet1.includes("'+1+1"), `XLSX builder must prefix leading + formula: ${sheet1}`);
      assert.ok(sheet1.includes('&apos; =HYPERLINK') || sheet1.includes("' =HYPERLINK"), `XLSX builder must prefix leading-space = formula: ${sheet1}`);
    });

    // ── 3. Phase 6.2c: Domain Controls (Ollama SSRF, Redundancy Replay Downgrade, MCP Bridge, TagQuota NULL Tamper) ──
    await runTest('6.2c Ollama SSRF guard, Redundancy header-omission block, MCP role allowlist & batch cap, TagQuota NULL tamper', async () => {
      // Ollama SSRF blocked
      assert.throws(() => normalizeOllamaBaseUrl('http://169.254.169.254/latest/meta-data'), /restricted|blocked/i);
      assert.throws(() => normalizeOllamaBaseUrl('http://10.0.0.5:11434'), /restricted|blocked/i);
      assert.throws(() => normalizeOllamaBaseUrl('file:///etc/passwd'), /http:\/\/ or https:\/\//i);
      assert.equal(normalizeOllamaBaseUrl('http://127.0.0.1:11434/v1'), 'http://127.0.0.1:11434');

      // Redundancy Replay Guard rejects omitted x-ngx-cluster-id / x-ngx-cluster-target
      const guard = createReplayGuard({ windowMs: 30_000 });
      const secret = 'phase6-super-secret-cluster-key-32bytes';
      const now = Date.now();
      const bodyStr = '{"ping":true}';
      const sig = signClusterMessage({
        secret,
        nodeId: 'node-1',
        timestampMs: now,
        nonce: 'nonce-phase6-0001',
        method: 'POST',
        path: '/api/modules/redundancy/peer/heartbeat',
        body: bodyStr,
      });
      const omittedCluster = guard.verify({
        secret,
        expectedNodeIds: ['node-1'],
        expectedClusterId: 'cluster-alpha',
        expectedTargetNodeId: 'node-2',
        method: 'POST',
        path: '/api/modules/redundancy/peer/heartbeat',
        body: bodyStr,
        headers: {
          [CLUSTER_AUTH_HEADERS.nodeId]: 'node-1',
          [CLUSTER_AUTH_HEADERS.timestamp]: String(now),
          [CLUSTER_AUTH_HEADERS.nonce]: 'nonce-phase6-0001',
          [CLUSTER_AUTH_HEADERS.signature]: sig,
        },
        nowMs: now,
      });
      assert.equal(omittedCluster.ok, false);
      assert.equal(omittedCluster.code, 'CLUSTER_ID_MISMATCH');

      // MCP Bridge blocks unknown custom role on mutating tool
      const bridge = createMcpBridge();
      bridge.registerTools([{
        name: 'test.mutate',
        description: 'Mutating test tool',
        readOnly: false,
        execute: async () => ({ mutated: true }),
      }]);
      await assert.rejects(
        () => bridge.callTool('test.mutate', {}, { authenticated: true, transport: 'http', role: 'security_auditor' }),
        (err) => err?.status === 403
      );
      const engOk = await bridge.callTool('test.mutate', {}, { authenticated: true, transport: 'http', role: 'engineer' });
      assert.equal(engOk.mutated, true);
      // Code Reviewer MED-2: Custom Admin role name with is_admin=true MUST succeed
      const customAdminOk = await bridge.callTool('test.mutate', {}, {
        authenticated: true,
        transport: 'http',
        role: 'plant director',
        user: { role: 'plant director', is_admin: true },
      });
      assert.equal(customAdminOk.mutated, true);

      // Red-Team MED-A: Cross-scheme Sec-Fetch-Site: same-site MUST fail when allowedOrigins is []
      const csrfCrossScheme = checkBrowserCsrf(
        {
          method: 'POST',
          headers: {
            host: '127.0.0.1:4898',
            origin: 'https://127.0.0.1:4898',
            'sec-fetch-site': 'same-site',
            'content-type': 'application/json',
          },
        },
        { allowedOrigins: [] }
      );
      assert.equal(csrfCrossScheme.ok, false);
      assert.equal(csrfCrossScheme.code, 'CSRF_FORBIDDEN');

      // Red-Team MED-D: LAN Sync MUST block 169.254.169.254 cloud metadata address
      assert.equal(validatePeerUrl('http://169.254.169.254:4799').ok, false);

      // Phase 6.1 (H-7): TagQuota NULL meta_tag_limit tamper detection
      const auditNull = auditCommConfigAgainstRegistry({
        verifiedTagQuota: 10,
        committedRows: [],
        rawCommConfig: { devices: [], mappings: [] },
        projectMetaTagLimit: null,
      });
      assert.equal(auditNull.tamperDetected, true, 'NULL runtime_project_meta.tag_limit MUST trigger metaTagLimitTampered');
      assert.equal(auditNull.metaTagLimitTampered, true);
    });

    // ── 4. Phase 6.2a: Live Mother System (`server.mjs`) Security Sweep ──
    await runTest('6.2a Live Mother System: Auth, RBAC, CSRF, SSRF, Static Files, Path Leak & Security Headers', async () => {
      builderProc = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], {
        cwd: ROOT,
        env: { ...process.env, PORT: String(BUILDER_PORT), HOST: '127.0.0.1' },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      builderProc.stdout.on('data', (d) => builderLogs.push(d.toString()));
      builderProc.stderr.on('data', (d) => builderLogs.push(d.toString()));
      await waitForHealth(`${BUILDER_BASE}/health`, 30_000, () => builderLogs.join(''));

      // 1. Security headers + no filesystem path leaks
      const health = await httpReq(BUILDER_BASE, 'GET', '/health');
      assert.equal(health.status, 200);
      assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(health.headers.get('x-frame-options'), 'DENY');
      assert.equal(health.headers.get('referrer-policy'), 'no-referrer');
      assert.equal(health.json.dataDir, undefined, '/health MUST NOT expose absolute dataDir');

      const qual = await httpReq(BUILDER_BASE, 'GET', '/api/v1/qualification/status');
      assert.equal(qual.status, 200);
      assert.equal(qual.json.dataDir, undefined, '/api/v1/qualification/status MUST NOT expose absolute dataDir');

      const catOv = await httpReq(BUILDER_BASE, 'GET', '/api/v1/catalog/overview');
      assert.equal(catOv.status, 200);
      assert.equal(catOv.json.dbPath, undefined, '/api/v1/catalog/overview MUST NOT expose absolute dbPath');

      const homeHtml = await httpReq(BUILDER_BASE, 'GET', '/index.html');
      assert.equal(homeHtml.status, 200);
      assert.equal(homeHtml.headers.get('x-frame-options'), 'DENY');
      assert.ok((homeHtml.headers.get('content-security-policy') || '').includes("frame-ancestors 'none'"));

      // 2. Static file hardening (404 on metadata/scripts/docs/node_modules/secrets/NTFS ADS)
      for (const secretPath of [
        '/package.json',
        '/package.json::$DATA',
        '/server.mjs::$DATA',
        '/package-lock.json',
        '/START-MERGE-SCADA.cmd',
        '/docs/SCADA_LICENSE_AND_TAG_QUOTA_WORKFLOW.md',
        '/node_modules/modbus-serial/package.json',
        '/data/private/vendor-keys/vendor-ed25519.key.dpapi',
        '/data/vendor-ed25519.key',
      ]) {
        const stRes = await httpReq(BUILDER_BASE, 'GET', secretPath);
        assert.equal(stRes.status, 404, `Static path ${secretPath} MUST return 404, got ${stRes.status}`);
      }

      // 3. Unauthenticated access blocked (CRIT-01, CRIT-02A, HIGH-01, HIGH-B, MED-F)
      const unauthAiProj = await httpReq(BUILDER_BASE, 'POST', '/api/ai-project/create-from-prompt', {
        body: { prompt: 'Build substation' },
      });
      assert.equal(unauthAiProj.status, 401, 'POST /api/ai-project/create-from-prompt MUST require auth');

      const unauthLocalParse = await httpReq(BUILDER_BASE, 'POST', '/api/v1/ai/local-parse', {
        body: { endpointUrl: 'http://127.0.0.1:4798/health', enableLocalOllama: true },
      });
      assert.equal(unauthLocalParse.status, 401, 'POST /api/v1/ai/local-parse MUST require auth');

      const unauthCommVal = await httpReq(BUILDER_BASE, 'POST', '/api/v1/comm/validate', {
        body: { protocol: 'fins' },
      });
      assert.equal(unauthCommVal.status, 401, 'POST /api/v1/comm/validate MUST require auth');

      for (const p of ['/api/v1/state', '/api/v1/stream', '/api/v1/export/json', '/api/v1/builder/projects', '/api/v1/trends?projectId=x']) {
        const r = await httpReq(BUILDER_BASE, 'GET', p);
        assert.equal(r.status, 401, `Unauthenticated GET ${p} MUST return 401, got ${r.status}`);
      }

      // 4. Admin login + cookie attributes (SameSite=Strict)
      const adminLogin = await httpReq(BUILDER_BASE, 'POST', '/api/builder-auth/login', {
        body: { username: 'admin', password: process.env.NGX_BOOTSTRAP_ADMIN_PASSWORD || 'NGXAdmin@123' },
      });
      assert.equal(adminLogin.status, 200, `Builder admin login failed: ${adminLogin.text}`);
      assert.ok(adminLogin.cookie.raw.includes('SameSite=Strict'), 'Builder session cookie must use SameSite=Strict');
      const adminCookie = adminLogin.cookie.pair;

      // 5. CSRF & Content-Type guards on mutating endpoints (HIGH-02)
      const csrfCrossOrigin = await httpReq(BUILDER_BASE, 'POST', '/api/projects', {
        headers: { Cookie: adminCookie, Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' },
        body: { name: 'CSRF Evil' },
      });
      assert.equal(csrfCrossOrigin.status, 403, 'Cross-origin POST MUST be blocked by CSRF policy');

      const csrfCrossPort = await httpReq(BUILDER_BASE, 'POST', '/api/projects', {
        headers: { Cookie: adminCookie, Origin: 'http://127.0.0.1:4800', 'Sec-Fetch-Site': 'same-site' },
        body: { name: 'CrossPort Evil' },
      });
      assert.equal(csrfCrossPort.status, 403, 'Cross-port same-site POST MUST be blocked by CSRF policy');

      const csrfTextPlain = await httpReq(BUILDER_BASE, 'POST', '/api/projects', {
        headers: { Cookie: adminCookie, 'Content-Type': 'text/plain' },
        rawBody: JSON.stringify({ name: 'TextPlain CSRF' }),
      });
      assert.equal(csrfTextPlain.status, 415, 'text/plain simple-request JSON mutation MUST return 415');

      // 6. SSRF blocked for authenticated Admin on /api/v1/ai/local-parse & /api/agent-settings/test (CRIT-02)
      const ssrfLocalPort = await httpReq(BUILDER_BASE, 'POST', '/api/v1/ai/local-parse', {
        headers: { Cookie: adminCookie },
        body: { endpointUrl: `http://127.0.0.1:${BUILDER_PORT}/api/v1/state`, enableLocalOllama: true },
      });
      assert.equal(ssrfLocalPort.status, 403, 'Loopback SSRF to non-Ollama port/path MUST return 403');
      assert.equal(ssrfLocalPort.json.code, 'SSRF_PORT_OR_PATH_BLOCKED');

      const ssrfOllamaMeta = await httpReq(BUILDER_BASE, 'POST', '/api/agent-settings/test', {
        headers: { Cookie: adminCookie },
        body: { provider: 'ollama', ollamaBaseUrl: 'http://169.254.169.254/latest/meta-data' },
      });
      assert.ok(ssrfOllamaMeta.status === 400 || ssrfOllamaMeta.status === 403, `Ollama metadata SSRF MUST be rejected, got ${ssrfOllamaMeta.status}: ${ssrfOllamaMeta.text}`);

      // 7. RBAC: create temporary Viewer account and confirm all high-privilege endpoints deny 403 (HIGH-03)
      const rolesRes = await httpReq(BUILDER_BASE, 'GET', '/api/builder-auth/roles', {
        headers: { Cookie: adminCookie },
      });
      const viewerRole = (rolesRes.json?.roles || rolesRes.json?.items || []).find((r) => String(r.name || '').toLowerCase() === 'viewer');
      assert.ok(viewerRole, 'Viewer role must exist in builder-auth');

      const viewerUser = `p6_viewer_${crypto.randomBytes(3).toString('hex')}`;
      const createViewer = await httpReq(BUILDER_BASE, 'POST', '/api/builder-auth/users', {
        headers: { Cookie: adminCookie },
        body: { username: viewerUser, displayName: 'P6 Viewer', password: 'Viewer#2026!', roleId: viewerRole.id },
      });
      assert.equal(createViewer.status, 201, `Create viewer failed: ${createViewer.text}`);
      const viewerId = createViewer.json.user.id;

      try {
        const viewerLogin = await httpReq(BUILDER_BASE, 'POST', '/api/builder-auth/login', {
          body: { username: viewerUser, password: 'Viewer#2026!' },
        });
        assert.equal(viewerLogin.status, 200);
        const viewerCookie = viewerLogin.cookie.pair;

        const vAgentPut = await httpReq(BUILDER_BASE, 'PUT', '/api/agent-settings', {
          headers: { Cookie: viewerCookie },
          body: { provider: 'ollama', ollamaBaseUrl: 'http://127.0.0.1:11434' },
        });
        assert.equal(vAgentPut.status, 403, 'Viewer MUST get 403 on PUT /api/agent-settings');

        const vAiCreate = await httpReq(BUILDER_BASE, 'POST', '/api/ai-project/create-from-prompt', {
          headers: { Cookie: viewerCookie },
          body: { prompt: 'Test' },
        });
        assert.equal(vAiCreate.status, 403, 'Viewer MUST get 403 on POST /api/ai-project/create-from-prompt');

        const vProjCreate = await httpReq(BUILDER_BASE, 'POST', '/api/projects', {
          headers: { Cookie: viewerCookie },
          body: { name: 'Rogue Project' },
        });
        assert.equal(vProjCreate.status, 403, 'Viewer MUST get 403 on POST /api/projects');

        const vLanSync = await httpReq(BUILDER_BASE, 'POST', '/api/lan-sync/peers', {
          headers: { Cookie: viewerCookie },
          body: { peerUrl: 'http://127.0.0.1:4799' },
        });
        assert.equal(vLanSync.status, 403, 'Viewer MUST get 403 on POST /api/lan-sync/peers');

        const vPlcWrite = await httpReq(BUILDER_BASE, 'POST', '/api/communication/modbus-write', {
          headers: { Cookie: viewerCookie },
          body: { sessionId: 's1', mappingId: 'm1', value: 1, confirmed: true },
        });
        assert.equal(vPlcWrite.status, 403, 'Viewer MUST get 403 on POST /api/communication/modbus-write');
      } finally {
        await httpReq(BUILDER_BASE, 'DELETE', `/api/builder-auth/users/${encodeURIComponent(viewerId)}`, {
          headers: { Cookie: adminCookie },
        });
      }
    });

    // ── 5. Phase 6.2b: Live Standalone Runtime (`runtime-server.mjs`) Security Sweep ──
    await runTest('6.2b Live Standalone Runtime: C-1 Crash Guard, Signed tag_limit, CSRF, Comm SSRF/Wipe, Scheduler/Alarms/Historian/Trends RBAC', async () => {
      const rtDir = path.join(tmpRoot, 'standalone-rt');
      mkdirSync(path.join(rtDir, 'server'), { recursive: true });
      mkdirSync(path.join(rtDir, 'public', 'js'), { recursive: true });
      mkdirSync(path.join(rtDir, 'css'), { recursive: true });
      mkdirSync(path.join(rtDir, 'data'), { recursive: true });

      // Stage lightweight symlink/copy to repo modules & server helpers
      const { cpSync } = await import('node:fs');
      cpSync(path.join(ROOT, 'modules'), path.join(rtDir, 'modules'), { recursive: true });
      cpSync(path.join(ROOT, 'server'), path.join(rtDir, 'server'), { recursive: true });
      cpSync(path.join(ROOT, 'css'), path.join(rtDir, 'css'), { recursive: true });
      writeFileSync(path.join(rtDir, 'server', 'runtime-server.mjs'), buildRuntimeServerSource(), 'utf8');
      writeFileSync(path.join(rtDir, 'public', 'index.html'), '<!doctype html><html><body>Phase6 RT</body></html>', 'utf8');

      const projectId = 'proj_phase6_rt';
      const bundle = {
        schema: 'merge-scada-runtime-project.v1',
        project: { id: projectId, name: 'Phase6 Runtime', type: 'industrial', designMode: 'modular', tagLimit: 5 },
        communication: {
          version: 1,
          devices: [
            { id: 'dev_a', name: 'PLC A', protocol: 'modbus-tcp', host: '127.0.0.1', port: 15020, unitId: 1, enabled: true },
            { id: 'dev_b', name: 'PLC B', protocol: 'modbus-tcp', host: '127.0.0.1', port: 15021, unitId: 1, enabled: true },
          ],
          mappings: [
            { id: 'm_a1', deviceId: 'dev_a', tag: 'DevA.Temp', area: 'holding', address: 0, type: 'uint16', access: 'read-write', writeEnabled: true, enabled: true },
            { id: 'm_b1', deviceId: 'dev_b', tag: 'DevB.Press', area: 'holding', address: 1, type: 'uint16', access: 'read-write', writeEnabled: true, enabled: true },
          ],
        },
        featureConfig: {
          preset: 'enterprise',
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
          historian: { enabled: true, mode: 'ALL', tags: [], sampleIntervalMs: 5000, retentionDays: 30 },
          alarms: { rules: [] },
        },
      };
      writeFileSync(path.join(rtDir, 'project.json'), JSON.stringify(bundle, null, 2), 'utf8');

      runtimeProc = spawn(process.execPath, [path.join(rtDir, 'server', 'runtime-server.mjs')], {
        cwd: rtDir,
        env: { ...process.env, PORT: String(RUNTIME_PORT), HOST: '127.0.0.1', NODE_PATH: path.join(ROOT, 'node_modules') },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      runtimeProc.stdout.on('data', (d) => runtimeLogs.push(d.toString()));
      runtimeProc.stderr.on('data', (d) => runtimeLogs.push(d.toString()));
      await waitForHealth(`${RUNTIME_BASE}/api/health`, 30_000, () => runtimeLogs.join(''));

      // 1. C-1: Malformed Host header MUST NOT crash the runtime process!
      const rawResp = await sendRawHttpPacket(RUNTIME_PORT, 'GET /api/health HTTP/1.1\r\nHost: bad:port:invalid\r\nConnection: close\r\n\r\n');
      assert.ok(rawResp.startsWith('HTTP/1.1 '), 'Runtime must respond cleanly to malformed Host header');
      const healthAfter = await httpReq(RUNTIME_BASE, 'GET', '/api/health');
      assert.equal(healthAfter.status, 200, 'Runtime MUST remain alive after malformed Host header');
      assert.equal(healthAfter.headers.get('x-frame-options'), 'DENY');
      assert.ok((healthAfter.headers.get('content-security-policy') || '').includes("frame-ancestors 'none'"));

      // 2. Admin login + M-6 no raw sessionToken in single-node JSON + SameSite=Strict
      const rtAdminLogin = await httpReq(RUNTIME_BASE, 'POST', '/api/modules/rbac-admin/auth/login', {
        body: { projectId, username: 'admin', password: process.env.NGX_BOOTSTRAP_ADMIN_PASSWORD || 'NGXAdmin@123' },
      });
      assert.equal(rtAdminLogin.status, 200, `Runtime admin login failed: ${rtAdminLogin.text}`);
      assert.equal(rtAdminLogin.json.sessionToken, undefined, 'Single-node login MUST NOT echo raw HttpOnly sessionToken in JSON');
      assert.ok(rtAdminLogin.cookie.raw.includes('SameSite=Strict'), 'Runtime session cookie must use SameSite=Strict');
      const rtAdminCookie = rtAdminLogin.cookie.pair;

      // 3. H-3: Runtime CSRF protection on mutations
      const rtCsrf = await httpReq(RUNTIME_BASE, 'PUT', `/api/projects/${projectId}/tag-limit`, {
        headers: { Cookie: rtAdminCookie, Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' },
        body: { tagLimit: 3 },
      });
      assert.equal(rtCsrf.status, 403, 'Cross-origin runtime mutation MUST be blocked by CSRF policy');

      const rtTextPlain = await httpReq(RUNTIME_BASE, 'PUT', `/api/projects/${projectId}/tag-limit`, {
        headers: { Cookie: rtAdminCookie, 'Content-Type': 'text/plain' },
        rawBody: JSON.stringify({ tagLimit: 3 }),
      });
      assert.equal(rtTextPlain.status, 415, 'text/plain runtime mutation MUST return 415');

      // 4. Phase 6.1 (H-7): Unsigned runtime_project_meta.tag_limit tamper detection & clamp
      const raiseLim = await httpReq(RUNTIME_BASE, 'PUT', `/api/projects/${projectId}/tag-limit`, {
        headers: { Cookie: rtAdminCookie },
        body: { tagLimit: 999 },
      });
      assert.equal(raiseLim.status, 403, 'Cannot raise standalone tagLimit above bundled limit');
      assert.equal(raiseLim.json.code, 'TAG_LIMIT_LOCKED_TO_BUNDLE');

      // Direct SQLite tamper: set tag_limit = 99999 & NULL
      const rtDb = new DatabaseSync(path.join(rtDir, 'data', 'runtime.sqlite'));
      try {
        rtDb.prepare('UPDATE runtime_project_meta SET tag_limit = 99999 WHERE project_id = ?').run(projectId);
        const afterInflate = await httpReq(RUNTIME_BASE, 'GET', `/api/projects/${projectId}/tag-limit`, {
          headers: { Cookie: rtAdminCookie },
        });
        assert.equal(afterInflate.status, 200);
        assert.equal(afterInflate.json.tagLimitTampered, true, 'Inflated SQLite tag_limit MUST be flagged as tampered');
        assert.equal(afterInflate.json.tagLimit, 5, 'Inflated SQLite tag_limit MUST clamp fail-closed to 5');

        rtDb.prepare('UPDATE runtime_project_meta SET tag_limit = NULL WHERE project_id = ?').run(projectId);
        const afterNull = await httpReq(RUNTIME_BASE, 'GET', `/api/projects/${projectId}/tag-limit`, {
          headers: { Cookie: rtAdminCookie },
        });
        assert.equal(afterNull.json.tagLimitTampered, true, 'NULL SQLite tag_limit MUST be flagged as tampered');
        assert.equal(afterNull.json.tagLimit, 5, 'NULL SQLite tag_limit MUST clamp fail-closed to 5');
      } finally {
        rtDb.close();
      }

      // 5. L-1: /modules/*.json blocked
      const modJson = await httpReq(RUNTIME_BASE, 'GET', '/modules/alarms/manifest.json');
      assert.equal(modJson.status, 403, '/modules/*.json MUST be blocked (403)');

      // 6. M-7: Standalone projectId pinning on /api/modules/project/:id/summary
      const wrongProj = await httpReq(RUNTIME_BASE, 'GET', '/api/modules/project/other_project/summary', {
        headers: { Cookie: rtAdminCookie },
      });
      assert.equal(wrongProj.status, 403, 'Mismatched projectId summary MUST return 403');
      assert.equal(wrongProj.json.code, 'PROJECT_SCOPE_MISMATCH');

      // 7. Create a device-scoped Operator (assigned ONLY to dev_a) and verify H-1, H-2, H-4, H-6, L-3
      const rtRoles = await httpReq(RUNTIME_BASE, 'GET', `/api/modules/rbac-admin/roles?projectId=${projectId}`, {
        headers: { Cookie: rtAdminCookie },
      });
      const opRole = (rtRoles.json?.items || rtRoles.json?.roles || []).find((r) => String(r.name || '').toLowerCase() === 'operator');
      assert.ok(opRole, 'Operator role must exist in standalone runtime');

      const opCreate = await httpReq(RUNTIME_BASE, 'POST', '/api/modules/rbac-admin/users', {
        headers: { Cookie: rtAdminCookie },
        body: {
          projectId,
          username: 'op_deva',
          displayName: 'DevA Operator',
          password: 'Operator#2026!',
          roleId: opRole.id,
          features: ['real-time-overview', 'communication', 'alarms', 'historian', 'trends', 'scheduler'],
          devices: ['dev_a'],
        },
      });
      assert.equal(opCreate.status, 201, `Create runtime operator failed: ${opCreate.text}`);

      const opLogin = await httpReq(RUNTIME_BASE, 'POST', '/api/modules/rbac-admin/auth/login', {
        body: { projectId, username: 'op_deva', password: 'Operator#2026!' },
      });
      assert.equal(opLogin.status, 200);
      const opCookie = opLogin.cookie.pair;

      // H-2: Non-admin operator cannot overwrite communication settings or SSRF diagnose
      const opWipe = await httpReq(RUNTIME_BASE, 'POST', '/api/communication/settings', {
        headers: { Cookie: opCookie },
        body: { config: { devices: [{ id: 'dev_a', name: 'PLC A', protocol: 'modbus-tcp', host: '127.0.0.1', port: 15020 }], mappings: [] } },
      });
      assert.equal(opWipe.status, 403, 'Operator MUST get 403 on POST /api/communication/settings');

      const opSsrfDiag = await httpReq(RUNTIME_BASE, 'POST', '/api/communication/diagnose', {
        headers: { Cookie: opCookie },
        body: {
          deviceId: 'evil_ssrf_dev',
          test: 'port',
          config: { devices: [{ id: 'evil_ssrf_dev', protocol: 'modbus-tcp', host: '169.254.169.254', port: 80 }], mappings: [] },
        },
      });
      assert.ok(opSsrfDiag.status === 403 || opSsrfDiag.status === 404, `Inline SSRF diagnose MUST be blocked, got ${opSsrfDiag.status}`);

      // H-1: Scheduler per-device RBAC & role check
      const opSchedTags = await httpReq(RUNTIME_BASE, 'GET', `/api/modules/scheduler/writable-tags?projectId=${projectId}`, {
        headers: { Cookie: opCookie },
      });
      assert.equal(opSchedTags.status, 200);
      assert.ok(opSchedTags.json.tags.every((t) => t.deviceId === 'dev_a'), 'Operator MUST only see writable tags for dev_a');

      const opSchedCreate = await httpReq(RUNTIME_BASE, 'POST', '/api/modules/scheduler/schedules', {
        headers: { Cookie: opCookie },
        body: { projectId, name: 'Evil', deviceId: 'dev_b', tagName: 'DevB.Press', writeValue: 1, recurrenceType: 'interval', intervalMinutes: 5 },
      });
      assert.equal(opSchedCreate.status, 403, 'Operator MUST get 403 creating schedules');

      // H-4: Alarms per-device RBAC & Engineer/Admin rule mutation check
      const opAlarmTags = await httpReq(RUNTIME_BASE, 'GET', `/api/modules/alarms/tags?projectId=${projectId}`, {
        headers: { Cookie: opCookie },
      });
      assert.equal(opAlarmTags.status, 200);
      assert.ok(opAlarmTags.json.tags.every((t) => t.deviceId === 'dev_a'), 'Operator MUST only see alarm tags for dev_a');

      const opAlarmRule = await httpReq(RUNTIME_BASE, 'POST', '/api/modules/alarms/rules', {
        headers: { Cookie: opCookie },
        body: { projectId, name: 'Rogue', tagName: 'DevA.Temp', operator: 'GT', threshold: 10, severity: 'high' },
      });
      assert.equal(opAlarmRule.status, 403, 'Operator MUST get 403 creating alarm rules');

      // H-6: Historian config & prune RBAC
      const opHistCfg = await httpReq(RUNTIME_BASE, 'PUT', '/api/modules/historian/config', {
        headers: { Cookie: opCookie },
        body: { projectId, enabled: false },
      });
      assert.equal(opHistCfg.status, 403, 'Operator MUST get 403 modifying historian config');

      const opHistPrune = await httpReq(RUNTIME_BASE, 'POST', '/api/modules/historian/prune', {
        headers: { Cookie: opCookie },
        body: { projectId, retentionDays: 1 },
      });
      assert.equal(opHistPrune.status, 403, 'Operator MUST get 403 pruning historian');

      // L-3: Trends view delete RBAC
      const opTrendDel = await httpReq(RUNTIME_BASE, 'DELETE', `/api/modules/trends/views/v_nonexistent?projectId=${projectId}`, {
        headers: { Cookie: opCookie },
      });
      assert.equal(opTrendDel.status, 403, 'Operator MUST get 403 deleting saved trend views');

      // HIGH-C / HIGH-D / HIGH-F: Device-scoped Engineer cannot wipe unassigned devices, retarget alarm rules, delete unassigned devices, or browse unregistered inline devices
      const engRole = (rtRoles.json?.items || rtRoles.json?.roles || []).find((r) => String(r.name || '').toLowerCase() === 'engineer');
      const viewRoleRt = (rtRoles.json?.items || rtRoles.json?.roles || []).find((r) => String(r.name || '').toLowerCase() === 'viewer');
      assert.ok(engRole && viewRoleRt, 'Engineer and Viewer roles must exist in standalone runtime');

      const engCreate = await httpReq(RUNTIME_BASE, 'POST', '/api/modules/rbac-admin/users', {
        headers: { Cookie: rtAdminCookie },
        body: {
          projectId,
          username: 'eng_deva',
          displayName: 'DevA Engineer',
          password: 'Engineer#2026!',
          roleId: engRole.id,
          features: ['real-time-overview', 'communication', 'device-config', 'alarms', 'historian', 'trends', 'scheduler'],
          devices: ['dev_a'],
        },
      });
      assert.equal(engCreate.status, 201);
      const engLogin = await httpReq(RUNTIME_BASE, 'POST', '/api/modules/rbac-admin/auth/login', {
        body: { projectId, username: 'eng_deva', password: 'Engineer#2026!' },
      });
      const engCookie = engLogin.cookie.pair;

      // HIGH-C: Omitting devices array in POST /api/communication/settings MUST be denied 403
      const engOmitDevs = await httpReq(RUNTIME_BASE, 'POST', '/api/communication/settings', {
        headers: { Cookie: engCookie },
        body: { config: { mappings: [] } },
      });
      assert.equal(engOmitDevs.status, 403, 'Engineer omitting config.devices MUST get 403 DEVICE_FORBIDDEN');

      // HIGH-F: Deleting unassigned dev_b or browsing inline unregistered device MUST be denied
      const engDelDevB = await httpReq(RUNTIME_BASE, 'DELETE', `/api/projects/${projectId}/devices/dev_b`, {
        headers: { Cookie: engCookie },
      });
      assert.equal(engDelDevB.status, 403, 'Engineer MUST get 403 deleting unassigned dev_b');

      const engInlineBrowse = await httpReq(RUNTIME_BASE, 'POST', '/api/communication/opc-ua/browse', {
        headers: { Cookie: engCookie },
        body: { device: { id: 'evil_opc', protocol: 'opc-ua', endpointUrl: 'opc.tcp://169.254.169.254:4840' } },
      });
      assert.ok(
        engInlineBrowse.status === 403 || engInlineBrowse.status === 404,
        `Inline unregistered browse MUST be blocked, got ${engInlineBrowse.status}`
      );

      // HIGH-D / MED-1: Create alarm rule on dev_a, then attempt to retarget it onto unassigned dev_b -> 403
      const ruleCreate = await httpReq(RUNTIME_BASE, 'POST', '/api/modules/alarms/rules', {
        headers: { Cookie: engCookie },
        body: { projectId, name: 'DevA Hi', tagName: 'DevA.Temp', operator: 'GT', threshold: 50, severity: 'high' },
      });
      assert.equal(ruleCreate.status, 201, `Create DevA rule failed: ${ruleCreate.text}`);
      const ruleId = ruleCreate.json.rule?.id || ruleCreate.json.rules?.[0]?.id;
      const ruleRetarget = await httpReq(RUNTIME_BASE, 'PUT', `/api/modules/alarms/rules/${encodeURIComponent(ruleId)}`, {
        headers: { Cookie: engCookie },
        body: { projectId, tagName: 'DevB.Press', deviceId: 'dev_b' },
      });
      assert.equal(ruleRetarget.status, 403, 'Retargeting alarm rule to unassigned dev_b MUST return 403');

      // HIGH-E: Viewer blocked on scheduler run-now and alarm ack-bulk
      const vwCreate = await httpReq(RUNTIME_BASE, 'POST', '/api/modules/rbac-admin/users', {
        headers: { Cookie: rtAdminCookie },
        body: {
          projectId,
          username: 'vw_deva',
          displayName: 'DevA Viewer',
          password: 'Viewer#2026!',
          roleId: viewRoleRt.id,
          features: ['real-time-overview', 'alarms', 'scheduler'],
          devices: ['dev_a'],
        },
      });
      assert.equal(vwCreate.status, 201);
      const vwLogin = await httpReq(RUNTIME_BASE, 'POST', '/api/modules/rbac-admin/auth/login', {
        body: { projectId, username: 'vw_deva', password: 'Viewer#2026!' },
      });
      const vwCookie = vwLogin.cookie.pair;

      const vwRunNow = await httpReq(RUNTIME_BASE, 'POST', '/api/modules/scheduler/schedules/fake-id/run-now', {
        headers: { Cookie: vwCookie },
        body: { projectId },
      });
      assert.equal(vwRunNow.status, 403, 'Viewer MUST get 403 on scheduler run-now');

      const vwAckBulk = await httpReq(RUNTIME_BASE, 'POST', '/api/modules/alarms/events/ack-bulk', {
        headers: { Cookie: vwCookie },
        body: { projectId, eventIds: ['ev1'], comment: 'viewer try' },
      });
      assert.equal(vwAckBulk.status, 403, 'Viewer MUST get 403 on alarm ack-bulk');
    });

    console.log(`\n=== PHASE 6 E2E SUMMARY: ${RESULTS.filter((r) => r.ok).length}/${RESULTS.length} PASSED ===\n`);
  } finally {
    await stopChild(runtimeProc);
    await stopChild(builderProc);
    try { rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
  }
}

main().catch((err) => {
  console.error('\nPhase 6 E2E suite FAILED:', err);
  process.exit(1);
});
