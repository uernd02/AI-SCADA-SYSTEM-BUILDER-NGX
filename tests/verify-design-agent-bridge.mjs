// End-to-end & Security Regression Verification Test for the Thin Node.js SCADA Bridge (`modules/design-agent-bridge/`).
// Covers core SCADA bridge functionality PLUS all Security & Architecture Review findings:
// - HIGH-1: Proxy injects server-only `x-design-agent-bridge-token` + enforces `checkBrowserCsrf(req)` on session mutations (exempting M2M bridge token)
// - HIGH-3: Snake_case & camelCase asset keys stripped & uploaded + blueprint faceplate normalization (`profileId -> profile`, `confirm -> confirmRequired`)
// - MED-1: Secret redaction (`AIza...`, `gsk_...`, `AQ....`, `x-design-agent-bridge-token`) including `err.details`
// - MED-3: Asset filename sanitization (`path.basename` + allowlist) & pre-create validation (zero orphan DB rows)
// - MED-4: RBAC enforced BEFORE `readJsonBody()` on mutating bridge routes
// - MED-5: Proxy max body guard (413), connect/header timeout (504), and unbuffered SSE backpressure pass-through
// - MED-6: Sidecar allowlisted env, single in-flight `start()`, and 64KB `/health` response cap
// - LOW-2, LOW-3, LOW-7: No internal URLs in `/health`, punctuation-only catalog queries return empty, strict `mode` validation

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  initMergeCatalogDb,
  searchCatalogProfiles,
  getCatalogProfileDetail,
} from '../server/merge-sqlite-catalog.mjs';
import { createDesignStudioService } from '../modules/design-studio/service/designService.mjs';
import { createComponentLibraryModule } from '../modules/component-library/http.mjs';
import { createDesignAgentBridgeService } from '../modules/design-agent-bridge/scadaTools.mjs';
import { createDesignAgentBridgeHttpHandler } from '../modules/design-agent-bridge/http.mjs';
import {
  buildAllowlistedSidecarEnv,
  createDesignAgentSidecar,
} from '../modules/design-agent-bridge/sidecarManager.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT_DIR, 'data');

const BRIDGE_TOKEN = 'test-bridge-secret-token-9f8e7d6c5b4a';

// Valid 1x1 transparent PNG (67 bytes)
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

const SAMPLE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 80">
  <g id="PART_BODY">
    <rect x="10" y="10" width="100" height="60" rx="6" fill="#6c7580" stroke="#222" stroke-width="2" />
  </g>
  <circle id="PORT_INLET" cx="10" cy="40" r="4" fill="#0284c7" />
  <circle id="PORT_OUTLET" cx="110" cy="40" r="4" fill="#0284c7" />
</svg>`;

function listenServer(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve(addr.port);
    });
  });
}

function closeServer(server) {
  return new Promise((resolve) => {
    if (!server) return resolve();
    server.close(() => resolve());
  });
}

async function httpRequest(baseUrl, reqPath, { method = 'GET', headers = {}, body = null, rawBody = null } = {}) {
  const sendBody = rawBody !== null ? rawBody : (body !== null ? JSON.stringify(body) : undefined);
  const res = await fetch(`${baseUrl}${reqPath}`, {
    method,
    headers: {
      ...(body !== null && rawBody === null ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: sendBody,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  return { status: res.status, headers: res.headers, json, text };
}

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-design-agent-bridge-test-'));
const auditLog = [];

let upstreamAgentServer = null;
let hugeHealthServer = null;
let bridgeServer = null;
let designService = null;
let componentLibrary = null;

try {
  console.log('1. Initializing real SQLite Device Knowledge Catalog + Design Studio + Component Library...');
  const seed = await initMergeCatalogDb(DATA_DIR);
  assert.equal(seed.ok, true, 'SQLite catalog must initialize cleanly');

  const manifest = JSON.parse(
    fs.readFileSync(path.join(ROOT_DIR, 'modules', 'design-agent-bridge', 'manifest.json'), 'utf8')
  );
  assert.equal(manifest.id, 'design-agent-bridge');
  assert.equal(manifest.version, '1.0.0');

  componentLibrary = createComponentLibraryModule({
    dataDir: path.join(tempRoot, 'component-library'),
    seedStarters: true,
  });

  const sampleProjectComm = {
    version: 1,
    devices: [
      { id: 'dev-v20-1', name: 'Siemens V20 Main Pump VFD', brand: 'Siemens', model: 'SINAMICS V20', protocol: 'modbus-rtu' },
    ],
    mappings: [
      { id: 'm1', tag: 'pump1_stw', deviceId: 'dev-v20-1', access: 'write', writeEnabled: true, dataType: 'UINT16', address: '0x0063' },
      { id: 'm2', tag: 'pump1_freq_act', deviceId: 'dev-v20-1', access: 'read', writeEnabled: false, dataType: 'INT16', unit: 'Hz', address: '0x006F' },
    ],
  };

  designService = createDesignStudioService({
    dataDir: path.join(tempRoot, 'design-studio'),
    getProjectComm: (pid) => (pid === 'proj-vfd-1' ? sampleProjectComm : { devices: [], mappings: [] }),
    componentService: componentLibrary.service,
  });

  const bridgeService = createDesignAgentBridgeService({
    catalogApi: { searchCatalogProfiles, getCatalogProfileDetail },
    getProjectComm: (pid) => (pid === 'proj-vfd-1' ? sampleProjectComm : { devices: [], mappings: [] }),
    designService,
    componentService: componentLibrary.service,
    templateService: componentLibrary.templateService,
    onAudit: (action, detail, meta) => {
      auditLog.push({ action, detail, meta });
    },
  });

  // Mock upstream Python Design Agent server (for reverse proxy JSON, CSRF, timeout, & SSE streaming tests)
  upstreamAgentServer = http.createServer((req, res) => {
    const parsed = new URL(req.url || '/', 'http://127.0.0.1');
    if (parsed.pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, service: 'mock-design-agent' }));
      return;
    }
    if (parsed.pathname === '/echo-identity') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: true,
            method: req.method,
            role: req.headers['x-user-role'] || '',
            actor: req.headers['x-user-actor'] || '',
            isAdmin: req.headers['x-user-is-admin'] || '',
            hadUserAdminHeader: Boolean(req.headers['x-user-admin']),
            bridgeTokenHeader: req.headers['x-design-agent-bridge-token'] || '',
            hadCookie: Boolean(req.headers['cookie']),
          })
        );
      });
      return;
    }
    if (parsed.pathname === '/hang-headers') {
      // Intentionally never responds to test MED-5 proxy header timeout
      return;
    }
    if (parsed.pathname === '/stream-test') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write(`event: step\ndata: ${JSON.stringify({ seq: 1, role: req.headers['x-user-role'] })}\n\n`);
      setTimeout(() => {
        res.write(`event: step\ndata: ${JSON.stringify({ seq: 2, msg: 'live-chunk' })}\n\n`);
      }, 40);
      setTimeout(() => {
        res.write(`event: done\ndata: ${JSON.stringify({ seq: 3, done: true })}\n\n`);
        res.end();
      }, 80);
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'not found' }));
  });
  const upstreamPort = await listenServer(upstreamAgentServer);
  const agentBaseUrl = `http://127.0.0.1:${upstreamPort}`;

  // Oversized /health server to test MED-6 64KB cap
  hugeHealthServer = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('x'.repeat(80 * 1024));
  });
  const hugeHealthPort = await listenServer(hugeHealthServer);

  // Mock session resolver (simulates MERGE SCADA builderAuthService.resolveSessionFromRequest)
  const resolveSession = (req) => {
    const cookie = String(req.headers['cookie'] || '');
    if (cookie.includes('session=engineer_cookie')) {
      return {
        authenticated: true,
        user: { id: 'u-eng', username: 'eng_alice', role: 'engineer', is_admin: false },
      };
    }
    if (cookie.includes('session=viewer_cookie')) {
      return {
        authenticated: true,
        user: { id: 'u-view', username: 'viewer_bob', role: 'viewer', is_admin: false },
      };
    }
    if (cookie.includes('session=admin_cookie')) {
      return {
        authenticated: true,
        user: { id: 'u-adm', username: 'admin_root', role: 'admin', is_admin: true, features: ['monitor'] },
      };
    }
    if (cookie.includes('session=no_studio_cookie')) {
      return {
        authenticated: true,
        user: { id: 'u-nostudio', username: 'ops_nostudio', role: 'engineer', is_admin: false, features: ['monitor', 'alarms'] },
      };
    }
    if (cookie.includes('session=with_studio_cookie')) {
      return {
        authenticated: true,
        user: { id: 'u-studio', username: 'eng_studio', role: 'engineer', is_admin: false, features: ['monitor', 'studio'] },
      };
    }
    return null;
  };

  const handleBridgeHttp = createDesignAgentBridgeHttpHandler({
    bridgeService,
    agentBaseUrl,
    bridgeToken: BRIDGE_TOKEN,
    resolveSession,
    maxProxyBodyBytes: 2048,
    proxyHeaderTimeoutMs: 350,
  });

  bridgeServer = http.createServer(async (req, res) => {
    const handled = await handleBridgeHttp(req, res);
    if (!handled && !res.writableEnded) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Route not handled' }));
    }
  });
  const bridgePort = await listenServer(bridgeServer);
  const bridgeUrl = `http://127.0.0.1:${bridgePort}`;

  // -------------------------------------------------------------------------
  // TEST 1: LOW-2 Unauthenticated /health strips internal URLs + 401 fail-closed
  // -------------------------------------------------------------------------
  console.log('2. Testing LOW-2 (/health hygiene) & fail-closed 401 authentication...');
  {
    const healthRes = await httpRequest(bridgeUrl, '/api/design-agent-bridge/health');
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.json.ok, true);
    assert.equal(healthRes.json.agentBaseUrl, undefined, 'LOW-2: /health must NOT leak internal agentBaseUrl');

    const unauthContracts = await httpRequest(bridgeUrl, '/api/design-agent-bridge/faceplate-contracts');
    assert.equal(unauthContracts.status, 401, 'Unauthenticated GET /faceplate-contracts must return 401');

    const badToken = await httpRequest(bridgeUrl, '/api/design-agent-bridge/catalog/registers?device=Siemens%20V20', {
      headers: { 'x-design-agent-bridge-token': 'wrong-token-value' },
    });
    assert.equal(badToken.status, 401, 'Invalid bridge token must return 401');

    const unauthApply = await httpRequest(bridgeUrl, '/api/design-agent-bridge/apply-blueprint', {
      method: 'POST',
      body: { projectId: 'proj-vfd-1', blueprint: { nodes: [] } },
    });
    assert.equal(unauthApply.status, 401, 'Unauthenticated POST /apply-blueprint must return 401');

    const unauthProxy = await httpRequest(bridgeUrl, '/api/design-agent/echo-identity');
    assert.equal(unauthProxy.status, 401, 'Unauthenticated /api/design-agent/* proxy must return 401');

    // HIGH-5: Non-admin session lacking 'studio' feature must get 403 FEATURE_FORBIDDEN on bridge & proxy,
    // while admin sessions and sessions WITH 'studio' succeed!
    const noStudioBridge = await httpRequest(bridgeUrl, '/api/design-agent-bridge/faceplate-contracts', {
      headers: { Cookie: 'session=no_studio_cookie' },
    });
    assert.equal(noStudioBridge.status, 403, 'HIGH-5: Session without "studio" feature must get 403 on bridge');
    assert.equal(noStudioBridge.json.code, 'FEATURE_FORBIDDEN');

    const noStudioProxy = await httpRequest(bridgeUrl, '/api/design-agent/echo-identity', {
      headers: { Cookie: 'session=no_studio_cookie' },
    });
    assert.equal(noStudioProxy.status, 403, 'HIGH-5: Session without "studio" feature must get 403 on proxy');
    assert.equal(noStudioProxy.json.code, 'FEATURE_FORBIDDEN');

    const adminNoStudioList = await httpRequest(bridgeUrl, '/api/design-agent-bridge/faceplate-contracts', {
      headers: { Cookie: 'session=admin_cookie' },
    });
    assert.equal(adminNoStudioList.status, 200, 'HIGH-5: Admin bypasses studio feature list check');

    const withStudioBridge = await httpRequest(bridgeUrl, '/api/design-agent-bridge/faceplate-contracts', {
      headers: { Cookie: 'session=with_studio_cookie' },
    });
    assert.equal(withStudioBridge.status, 200, 'HIGH-5: Non-admin with "studio" feature succeeds');
  }

  // -------------------------------------------------------------------------
  // TEST 2: Real SQLite Device Knowledge Catalog + LOW-3 punctuation-only rejection
  // -------------------------------------------------------------------------
  console.log('3. Testing real SQLite Device Knowledge Catalog ("Siemens V20", "ABB ACS380", "Delta VFD-L") & LOW-3...');
  {
    // LOW-3: Punctuation-only queries must return empty, NOT match everything
    const punctSearch = await httpRequest(bridgeUrl, '/api/design-agent-bridge/catalog/devices?q=!!!---', {
      headers: { Cookie: 'session=viewer_cookie' },
    });
    assert.equal(punctSearch.status, 200);
    assert.equal(punctSearch.json.matched, 0, 'LOW-3: Punctuation-only search must match 0 devices');
    assert.equal(punctSearch.json.devices.length, 0);

    const punctRegs = await httpRequest(bridgeUrl, '/api/design-agent-bridge/catalog/registers?device=---!!!', {
      headers: { Cookie: 'session=viewer_cookie' },
    });
    assert.equal(punctRegs.status, 200);
    assert.equal(punctRegs.json.found, false, 'LOW-3: Punctuation-only device query must return found: false');
    assert.equal(punctRegs.json.registers.length, 0);

    const searchRes = await httpRequest(bridgeUrl, '/api/design-agent-bridge/catalog/devices?q=Siemens%20V20&limit=10', {
      headers: { 'x-design-agent-bridge-token': BRIDGE_TOKEN, 'x-user-role': 'viewer' },
    });
    assert.equal(searchRes.status, 200);
    assert.equal(searchRes.json.ok, true);
    assert.ok(searchRes.json.devices.length >= 1, 'Expected at least 1 match for "Siemens V20"');

    const regRes = await httpRequest(bridgeUrl, '/api/design-agent-bridge/catalog/registers?device=Siemens%20V20', {
      headers: { 'x-design-agent-bridge-token': BRIDGE_TOKEN, 'x-user-role': 'viewer' },
    });
    assert.equal(regRes.status, 200);
    assert.equal(regRes.json.ok, true);
    assert.equal(regRes.json.found, true, 'Must resolve real Siemens V20 profile');
    assert.match(`${regRes.json.profile.brandName} ${regRes.json.profile.modelName}`, /siemens.*v20/i);

    const regs = regRes.json.registers;
    assert.ok(Array.isArray(regs) && regs.length >= 5, `Expected real Siemens V20 registers, got ${regs.length}`);

    const writableRegs = regs.filter((r) => r.writeAllowed === true);
    const readOnlyRegs = regs.filter((r) => r.readAllowed === true && r.writeAllowed === false);
    assert.ok(writableRegs.length >= 1, 'Siemens V20 must include real writable registers');
    assert.ok(readOnlyRegs.length >= 1, 'Siemens V20 must include real read-only registers');

    const requiredKeys = [
      'name', 'tagKey', 'address', 'area', 'functionCode', 'dataType',
      'readAllowed', 'writeAllowed', 'access', 'unit', 'scale', 'writeMin', 'writeMax', 'description',
    ];
    for (const r of regs) {
      for (const k of requiredKeys) {
        assert.ok(Object.prototype.hasOwnProperty.call(r, k), `Register missing required field "${k}"`);
      }
      assert.ok(['R', 'W', 'RW'].includes(r.access), `Unexpected access value: ${r.access}`);
    }
    console.log(
      `   Siemens V20 resolved: ${regs.length} registers (${writableRegs.length} writable, ${readOnlyRegs.length} read-only)`
    );

    for (const query of ['ABB ACS380', 'Delta VFD-L']) {
      const r = await httpRequest(
        bridgeUrl,
        `/api/design-agent-bridge/catalog/registers?device=${encodeURIComponent(query)}`,
        { headers: { Cookie: 'session=viewer_cookie' } }
      );
      assert.equal(r.status, 200);
      assert.equal(r.json.found, true, `Expected real catalog match for "${query}"`);
      assert.ok(r.json.registers.length >= 1);
      console.log(`   ${query} resolved: ${r.json.profile.brandName} ${r.json.profile.modelName} (${r.json.registers.length} registers)`);
    }
  }

  // -------------------------------------------------------------------------
  // TEST 3: Faceplate Contracts + Project Comm + Read-Only Scene
  // -------------------------------------------------------------------------
  console.log('4. Testing faceplate contracts, project comm, and read-only scene inspection...');
  {
    const fpRes = await httpRequest(bridgeUrl, '/api/design-agent-bridge/faceplate-contracts', {
      headers: { Cookie: 'session=viewer_cookie' },
    });
    assert.equal(fpRes.status, 200);
    assert.equal(fpRes.json.ok, true);
    assert.deepEqual(
      fpRes.json.profiles.vfd.slots.map((s) => s.slotId),
      ['run', 'stop', 'reset', 'freq'],
      'VFD profile slots must be run, stop, reset, freq'
    );

    const commRes = await httpRequest(bridgeUrl, '/api/design-agent-bridge/projects/proj-vfd-1/comm', {
      headers: { 'x-design-agent-bridge-token': BRIDGE_TOKEN, 'x-user-role': 'viewer' },
    });
    assert.equal(commRes.status, 200);
    assert.equal(commRes.json.devices.length, 1);
    assert.equal(commRes.json.mappings.length, 2);

    const sceneBefore = await httpRequest(bridgeUrl, '/api/design-agent-bridge/scene?projectId=proj-vfd-1', {
      headers: { Cookie: 'session=viewer_cookie' },
    });
    assert.equal(sceneBefore.status, 200);
    assert.equal(sceneBefore.json.found, false);
    assert.equal(sceneBefore.json.scene, null);
  }

  // -------------------------------------------------------------------------
  // TEST 4: HIGH-1 Browser CSRF + MED-4 RBAC-Before-Body-Read + Viewer 403
  // -------------------------------------------------------------------------
  console.log('5. Testing HIGH-1 CSRF guard, MED-4 RBAC before body read, and viewer 403...');
  const validBlueprintWithFaceplate = {
    name: 'VFD Pump Skid',
    isaProfile: 'isa101_high_perf',
    viewMode: 'split',
    nodes: [
      {
        nodeId: 'node_vfd_1',
        componentId: 'pump-centrifugal',
        deviceId: 'dev-v20-1',
        label: 'Main Pump V20',
        pos2d: { x: 200, y: 180, width: 120, height: 90, rotation: 0 },
        faceplate: {
          profileId: 'vfd',
          slots: [
            { slotId: 'run', label: 'START V20', tagKey: 'pump1_stw', confirm: true },
            { slotId: 'stop', label: 'STOP V20', tagKey: 'pump1_stw', confirm: true },
          ],
        },
      },
    ],
    edges: [],
    bindings: [
      {
        nodeId: 'node_vfd_1',
        roleKey: 'frequency',
        tagKey: 'pump1_freq_act',
        partKey: 'PART_BODY',
        behaviorType: 'value_badge',
      },
    ],
  };

  {
    // HIGH-1: Cross-origin session POST on bridge must be blocked by checkBrowserCsrf (403 CSRF_*)
    const csrfBridgeBlocked = await httpRequest(bridgeUrl, '/api/design-agent-bridge/apply-blueprint', {
      method: 'POST',
      headers: {
        Cookie: 'session=engineer_cookie',
        Origin: 'http://evil.attacker.example',
        'Sec-Fetch-Site': 'cross-site',
      },
      body: { projectId: 'proj-vfd-1', blueprint: validBlueprintWithFaceplate, mode: 'merge' },
    });
    assert.equal(csrfBridgeBlocked.status, 403, 'HIGH-1: Cross-origin session POST to bridge must get 403');
    assert.match(String(csrfBridgeBlocked.json.code || ''), /^CSRF_/);

    // HIGH-1: Cross-origin session POST on /api/design-agent/* proxy must also be blocked by checkBrowserCsrf
    const csrfProxyBlocked = await httpRequest(bridgeUrl, '/api/design-agent/echo-identity', {
      method: 'POST',
      headers: {
        Cookie: 'session=engineer_cookie',
        Origin: 'http://evil.attacker.example',
        'Sec-Fetch-Site': 'cross-site',
      },
      body: { hello: 'world' },
    });
    assert.equal(csrfProxyBlocked.status, 403, 'HIGH-1: Cross-origin session POST to proxy must get 403');
    assert.match(String(csrfProxyBlocked.json.code || ''), /^CSRF_/);

    // MED-4: Viewer sending broken/invalid JSON MUST get 403 FORBIDDEN (NOT 400 INVALID_JSON) because RBAC runs BEFORE readJsonBody!
    const viewerBadJson = await httpRequest(bridgeUrl, '/api/design-agent-bridge/apply-blueprint', {
      method: 'POST',
      headers: {
        Cookie: 'session=viewer_cookie',
        'Content-Type': 'application/json',
        'x-user-role': 'admin',
      },
      rawBody: '{not-valid-json!!!',
    });
    assert.equal(viewerBadJson.status, 403, 'MED-4: Viewer must get 403 BEFORE body parse even with malformed JSON');
    assert.equal(viewerBadJson.json.code, 'FORBIDDEN');

    const viewerCompBadJson = await httpRequest(bridgeUrl, '/api/design-agent-bridge/library/save-component', {
      method: 'POST',
      headers: {
        'x-design-agent-bridge-token': BRIDGE_TOKEN,
        'x-user-role': 'viewer',
        'Content-Type': 'application/json',
      },
      rawBody: '{not-valid-json!!!',
    });
    assert.equal(viewerCompBadJson.status, 403, 'MED-4: Viewer via bridge token must get 403 BEFORE reading component body');

    // Viewer on save-template
    const viewerSaveTpl = await httpRequest(bridgeUrl, '/api/design-agent-bridge/library/save-template', {
      method: 'POST',
      headers: { 'x-design-agent-bridge-token': BRIDGE_TOKEN, 'x-user-role': 'viewer' },
      body: { name: 'Blocked Tpl', category: 'water-utilities' },
    });
    assert.equal(viewerSaveTpl.status, 403);
  }

  // -------------------------------------------------------------------------
  // TEST 5: HIGH-3 (Faceplate Schema + Snake_Case Assets), MED-3 (Filename Sanitize + Pre-Validate), LOW-7 (Strict Mode)
  // -------------------------------------------------------------------------
  console.log('6. Testing HIGH-3 faceplate/asset alignment, MED-3 pre-create validation & filename sanitization, LOW-7 mode validation...');
  {
    // LOW-7: Invalid mode must fail with 400 INVALID_BLUEPRINT_MODE without creating scene/revisions
    const badModeRes = await httpRequest(bridgeUrl, '/api/design-agent-bridge/apply-blueprint', {
      method: 'POST',
      headers: { Cookie: 'session=engineer_cookie' },
      body: {
        projectId: 'proj-vfd-1',
        blueprint: validBlueprintWithFaceplate,
        mode: 'append_all',
      },
    });
    assert.equal(badModeRes.status, 400, 'LOW-7: Invalid applyBlueprint mode must return 400');
    assert.equal(badModeRes.json.code, 'INVALID_BLUEPRINT_MODE');
    assert.equal(designService.listScenes({ projectId: 'proj-vfd-1' }).length, 0, 'LOW-7: Invalid mode must not create scene');

    // Engineer applies blueprint with Python-style `faceplate: { profileId: 'vfd', slots: [{ slotId: 'run', confirm: true }] }`
    const applyRes = await httpRequest(bridgeUrl, '/api/design-agent-bridge/apply-blueprint', {
      method: 'POST',
      headers: { Cookie: 'session=engineer_cookie' },
      body: {
        projectId: 'proj-vfd-1',
        blueprint: validBlueprintWithFaceplate,
        mode: 'merge',
        comment: 'Apply AI VFD Pump Skid',
      },
    });
    assert.equal(applyRes.status, 200, `Expected 200 on engineer apply-blueprint, got ${applyRes.status}: ${applyRes.text}`);
    assert.equal(applyRes.json.ok, true);
    assert.ok(Number.isInteger(applyRes.json.backupRevision));
    assert.ok(applyRes.json.activeRevision > applyRes.json.backupRevision);

    // HIGH-3b: Verify persisted node has normalized styleOverrides.faceplateConfig honoring confirm: true!
    const persistedNode = applyRes.json.scene.nodes.find((n) => n.nodeId === 'node_vfd_1');
    assert.ok(persistedNode, 'Persisted node must exist');
    const fpCfg = persistedNode.styleOverrides?.faceplateConfig;
    assert.ok(fpCfg, 'HIGH-3b: Normalized faceplateConfig must be persisted in node.styleOverrides.faceplateConfig');
    assert.equal(fpCfg.profile, 'vfd', 'HIGH-3b: profileId must map to profile');
    const runSlot = fpCfg.slots.find((s) => s.slotId === 'run');
    assert.equal(runSlot?.confirmRequired, true, 'HIGH-3b: slot.confirm: true must map to confirmRequired: true');
    assert.equal(runSlot?.label, 'START V20');

    // MED-3: Invalid asset base64 MUST fail BEFORE createComponent (zero orphan component in SQLite!)
    const badAssetSlug = 'orphan-must-not-exist';
    const badAssetRes = await httpRequest(bridgeUrl, '/api/design-agent-bridge/library/save-component', {
      method: 'POST',
      headers: {
        'x-design-agent-bridge-token': BRIDGE_TOKEN,
        'x-user-role': 'engineer',
        'x-user-actor': 'eng_alice',
      },
      body: {
        name: 'Broken Asset Component',
        slug: badAssetSlug,
        category: 'rotating-equipment',
        thumbnail_png_base64: '!!!NOT-BASE64!!!',
      },
    });
    assert.equal(badAssetRes.status, 400, 'MED-3: Invalid base64 asset must fail with 400');
    assert.equal(badAssetRes.json.code, 'INVALID_ASSET_BASE64');
    const orphanCheck = componentLibrary.service.searchComponents({ q: badAssetSlug });
    assert.equal(
      (orphanCheck.items || []).some((c) => c.slug === badAssetSlug),
      false,
      'MED-3: Failed asset validation must NOT leave an orphan component in SQLite'
    );

    // HIGH-3a + MED-3: Snake_case asset keys (svg_markup + thumbnail_png_base64) + traversal filename sanitization
    // Also tests HIGH-1 M2M exemption: valid bridge token with cross-site Origin header still succeeds!
    const snakeCompRes = await httpRequest(bridgeUrl, '/api/design-agent-bridge/library/save-component', {
      method: 'POST',
      headers: {
        'x-design-agent-bridge-token': BRIDGE_TOKEN,
        'x-user-role': 'engineer',
        'x-user-actor': 'eng_alice',
        Origin: 'http://127.0.0.1:8787',
        'Sec-Fetch-Site': 'cross-site',
      },
      body: {
        name: 'AI SnakeCase VFD Pump',
        slug: 'ai-snakecase-vfd-pump',
        category: 'rotating-equipment',
        isaRole: 'pump',
        svg_markup: SAMPLE_SVG,
        svg_filename: '..\\..\\bad/path/my$pump!.svg',
        thumbnail_png_base64: TINY_PNG_BASE64,
        thumb_filename: '../../../evil:thumb.png',
      },
    });
    assert.equal(snakeCompRes.status, 201, `Expected 201 on snake_case save-component, got ${snakeCompRes.status}: ${snakeCompRes.text}`);
    assert.equal(snakeCompRes.json.assets.length, 2, 'HIGH-3a: Both svg_markup and thumbnail_png_base64 must upload');
    for (const a of snakeCompRes.json.assets) {
      assert.ok(!a.filename.includes('..') && !a.filename.includes('/') && !a.filename.includes('\\'), `MED-3: Filename must be sanitized: ${a.filename}`);
      assert.match(a.filename, /^[a-zA-Z0-9._-]+$/, `MED-3: Filename must match strict allowlist: ${a.filename}`);
    }

    // Save plant template via engineer session
    const saveTplRes = await httpRequest(bridgeUrl, '/api/design-agent-bridge/library/save-template', {
      method: 'POST',
      headers: { Cookie: 'session=engineer_cookie' },
      body: {
        name: 'AI VFD Booster Skid Template',
        slug: 'ai-vfd-booster-skid-template',
        category: 'water-utilities',
        industry: 'Water & Wastewater',
        description: 'Reusable Siemens V20 booster pump skid template',
        nodes: [
          {
            nodeId: 'tpl_node_1',
            componentId: 'pump-centrifugal',
            label: 'Booster Pump 1',
            pos2d: { x: 180, y: 160, width: 120, height: 90, rotation: 0 },
          },
        ],
        edges: [],
      },
    });
    assert.equal(saveTplRes.status, 201);
    assert.equal(saveTplRes.json.template.slug, 'ai-vfd-booster-skid-template');

    assert.ok(auditLog.some((a) => a.action === 'DESIGN_AGENT_BLUEPRINT_APPLIED'));
    assert.ok(auditLog.some((a) => a.action === 'DESIGN_AGENT_COMPONENT_SAVED'));
    assert.ok(auditLog.some((a) => a.action === 'DESIGN_AGENT_TEMPLATE_SAVED'));
  }

  // -------------------------------------------------------------------------
  // TEST 6: MED-1 Secret Redaction (AIza, gsk_, AQ., bridgeToken, err.details)
  // -------------------------------------------------------------------------
  console.log('7. Testing MED-1 secret redaction across error messages & err.details...');
  {
    const leakingBridgeHandler = createDesignAgentBridgeHttpHandler({
      bridgeService: {
        ...bridgeService,
        searchCatalogDevices: () => {
          const err = new Error(
            `Upstream failure with AIzaSyB1234567890abcd gsk_1234567890abcdef AQ.Ab8RN61234567890xyz x-design-agent-bridge-token=${BRIDGE_TOKEN}`
          );
          err.status = 400;
          err.code = 'LEAK_TEST';
          err.details = [
            { msg: `leaked AIzaSyB1234567890abcd and ${BRIDGE_TOKEN}` },
            'gsk_abcdef1234567890 and AQ.Ab8RN61234567890xyz',
          ];
          throw err;
        },
      },
      agentBaseUrl,
      bridgeToken: BRIDGE_TOKEN,
      resolveSession,
    });
    const leakServer = http.createServer(async (req, res) => {
      await leakingBridgeHandler(req, res);
    });
    const leakPort = await listenServer(leakServer);
    try {
      const leakRes = await httpRequest(`http://127.0.0.1:${leakPort}`, '/api/design-agent-bridge/catalog/devices?q=test', {
        headers: { Cookie: 'session=viewer_cookie' },
      });
      assert.equal(leakRes.status, 400);
      const serialized = JSON.stringify(leakRes.json);
      assert.ok(!serialized.includes('AIzaSyB1234567890abcd'), 'MED-1: Must redact AIza key');
      assert.ok(!serialized.includes('gsk_1234567890abcdef'), 'MED-1: Must redact gsk_ key');
      assert.ok(!serialized.includes('gsk_abcdef1234567890'), 'MED-1: Must redact gsk_ key in details');
      assert.ok(!serialized.includes('AQ.Ab8RN61234567890xyz'), 'MED-1: Must redact AQ. key');
      assert.ok(!serialized.includes(BRIDGE_TOKEN), 'MED-1: Must redact bridge token in error and details');
    } finally {
      await closeServer(leakServer);
    }
  }

  // -------------------------------------------------------------------------
  // TEST 7: HIGH-1 Proxy Trust Token Injection + MED-5 Body Cap, Header Timeout & Unbuffered SSE
  // -------------------------------------------------------------------------
  console.log('8. Testing HIGH-1 proxy token injection & MED-5 body cap (413), header timeout (504), & unbuffered SSE...');
  {
    const proxyIdentity = await httpRequest(bridgeUrl, '/api/design-agent/echo-identity', {
      headers: {
        Cookie: 'session=viewer_cookie',
        'x-user-role': 'admin',
        'x-user-actor': 'spoofed_root',
        'x-user-is-admin': 'true',
        'x-user-admin': 'true',
        'x-design-agent-bridge-token': 'spoofed-client-token',
      },
    });
    assert.equal(proxyIdentity.status, 200);
    assert.equal(proxyIdentity.json.role, 'viewer', 'Proxy must overwrite spoofed x-user-role with verified session role');
    assert.equal(proxyIdentity.json.actor, 'viewer_bob');
    assert.equal(proxyIdentity.json.isAdmin, 'false');
    assert.equal(proxyIdentity.json.hadUserAdminHeader, false, 'HIGH-5: Proxy must strip client-spoofed x-user-admin header');
    assert.equal(
      proxyIdentity.json.bridgeTokenHeader,
      BRIDGE_TOKEN,
      'HIGH-1: Proxy must inject server-only shared bridgeToken (overwriting any client-spoofed token)'
    );
    assert.equal(proxyIdentity.json.hadCookie, false, 'Proxy must never forward session cookies to sidecar');

    // MED-5: Proxy max body size guard (maxProxyBodyBytes = 2048)
    const oversizedProxy = await httpRequest(bridgeUrl, '/api/design-agent/echo-identity', {
      method: 'POST',
      headers: { Cookie: 'session=engineer_cookie' },
      body: { payload: 'A'.repeat(4096) },
    });
    assert.equal(oversizedProxy.status, 413, 'MED-5: Oversized proxied body must return 413');
    assert.equal(oversizedProxy.json.code, 'PAYLOAD_TOO_LARGE');

    // MED-5: Proxy connect/header timeout (proxyHeaderTimeoutMs = 350)
    const timeoutProxy = await httpRequest(bridgeUrl, '/api/design-agent/hang-headers', {
      headers: { Cookie: 'session=engineer_cookie' },
    });
    assert.equal(timeoutProxy.status, 504, 'MED-5: Hung upstream response headers must return 504');
    assert.equal(timeoutProxy.json.code, 'DESIGN_AGENT_TIMEOUT');

    // Unbuffered SSE streaming pass-through
    const sseRes = await fetch(`${bridgeUrl}/api/design-agent/stream-test`, {
      headers: { Cookie: 'session=engineer_cookie', Accept: 'text/event-stream' },
    });
    assert.equal(sseRes.status, 200);
    assert.match(String(sseRes.headers.get('content-type') || ''), /text\/event-stream/i);
    assert.equal(sseRes.headers.get('x-accel-buffering'), 'no');

    const reader = sseRes.body.getReader();
    const decoder = new TextDecoder();
    const arrivalTimes = [];
    let fullSse = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      arrivalTimes.push(Date.now());
      fullSse += decoder.decode(value, { stream: true });
    }
    assert.ok(fullSse.includes('"seq":1') && fullSse.includes('"role":"engineer"'));
    assert.ok(fullSse.includes('"seq":2') && fullSse.includes('live-chunk'));
    assert.ok(fullSse.includes('"seq":3') && fullSse.includes('"done":true'));
    assert.ok(arrivalTimes.length >= 2, `Expected incremental unbuffered SSE chunks, got ${arrivalTimes.length} read(s)`);
  }

  // -------------------------------------------------------------------------
  // TEST 8: MED-6 Sidecar Hardening (Allowlisted Env, Concurrent start(), 64KB Health Cap)
  // -------------------------------------------------------------------------
  console.log('9. Testing MED-6 sidecar hardening (allowlisted env, concurrent start(), 64KB health cap)...');
  {
    const envOut = buildAllowlistedSidecarEnv(
      {
        PATH: 'C:\\Windows\\System32',
        SystemRoot: 'C:\\Windows',
        TEMP: 'C:\\Temp',
        GEMINI_API_KEY: 'AIzaTestKey1234567890',
        OLLAMA_BASE_URL: 'http://127.0.0.1:11434',
        DESIGN_AGENT_LOG_LEVEL: 'info',
        SUPER_SECRET_HOST_DB_PASS: 'do-not-leak-me',
        SESSION_SIGNING_SECRET: 'do-not-leak-session-secret',
      },
      { host: '127.0.0.1', agentPort: 8787, mergePort: 4700, bridgeToken: BRIDGE_TOKEN }
    );
    assert.equal(envOut.PATH, 'C:\\Windows\\System32');
    assert.equal(envOut.GEMINI_API_KEY, 'AIzaTestKey1234567890');
    assert.equal(envOut.OLLAMA_BASE_URL, 'http://127.0.0.1:11434');
    assert.equal(envOut.DESIGN_AGENT_LOG_LEVEL, 'info');
    assert.equal(envOut.MERGE_SCADA_URL, 'http://127.0.0.1:4700');
    assert.equal(envOut.DESIGN_AGENT_BRIDGE_TOKEN, BRIDGE_TOKEN);
    assert.equal(envOut.SUPER_SECRET_HOST_DB_PASS, undefined, 'MED-6: Unrelated host secrets must NOT be passed to sidecar');
    assert.equal(envOut.SESSION_SIGNING_SECRET, undefined, 'MED-6: Session secrets must NOT be passed to sidecar');

    const sidecar = createDesignAgentSidecar({
      rootDir: ROOT_DIR,
      agentPort: upstreamPort,
      mergePort: bridgePort,
      bridgeToken: BRIDGE_TOKEN,
    });
    const health = await sidecar.checkHealth();
    assert.equal(health.ok, true);

    // Concurrent start() calls share single in-flight promise
    const [s1, s2] = await Promise.all([sidecar.start(), sidecar.start()]);
    assert.equal(s1.ok, true);
    assert.equal(s2.ok, true);
    assert.equal(s1.alreadyRunning, true);
    await sidecar.stop();

    // 64KB health probe cap
    const hugeSidecar = createDesignAgentSidecar({
      rootDir: ROOT_DIR,
      agentPort: hugeHealthPort,
      mergePort: bridgePort,
    });
    const hugeHealth = await hugeSidecar.checkHealth();
    assert.equal(hugeHealth.ok, false, 'MED-6: Oversized (>64KB) /health response must be rejected');
    assert.match(String(hugeHealth.error || ''), /65536|limit/i);
  }

  // -------------------------------------------------------------------------
  // TEST 9: Design Library V2 Components & Plant Templates Read-Only Inspection + styleOverrides.v6 & Medium Normalization
  // -------------------------------------------------------------------------
  console.log('10. Testing Design Library V2 components & plant templates endpoints, styleOverrides.v6, & canonical mediums...');
  {
    // Auth & feature-gate checks on new read-only endpoints
    const unauthComp = await httpRequest(bridgeUrl, '/api/design-agent-bridge/components/v6-robot-01');
    assert.equal(unauthComp.status, 401, 'Unauthenticated GET /components/:idOrSlug must return 401');

    const unauthTpls = await httpRequest(bridgeUrl, '/api/design-agent-bridge/templates?q=water');
    assert.equal(unauthTpls.status, 401, 'Unauthenticated GET /templates must return 401');

    const noStudioTpls = await httpRequest(bridgeUrl, '/api/design-agent-bridge/templates?q=water', {
      headers: { Cookie: 'session=no_studio_cookie' },
    });
    assert.equal(noStudioTpls.status, 403, 'Session without "studio" feature must get 403 on GET /templates');
    assert.equal(noStudioTpls.json.code, 'FEATURE_FORBIDDEN');

    // GET /api/design-agent-bridge/components?q=siemens -> ca-vfd-siemens-sinamics-v20 with exact V2 schema
    const siemensRes = await httpRequest(bridgeUrl, '/api/design-agent-bridge/components?q=siemens&limit=50', {
      headers: { 'x-design-agent-bridge-token': BRIDGE_TOKEN, 'x-user-role': 'viewer' },
    });
    assert.equal(siemensRes.status, 200);
    assert.equal(siemensRes.json.ok, true);
    assert.ok(Array.isArray(siemensRes.json.items) && siemensRes.json.items.length >= 1, 'Expected Siemens components');

    const v20 = siemensRes.json.items.find((c) => c.id === 'ca-vfd-siemens-sinamics-v20' || c.slug === 'ca-vfd-siemens-sinamics-v20');
    assert.ok(v20, 'Expected ca-vfd-siemens-sinamics-v20 in ?q=siemens search results');
    assert.equal(v20.defaultWidth, 148, 'ca-vfd-siemens-sinamics-v20 defaultWidth must be 148');
    assert.equal(v20.defaultHeight, 122, 'ca-vfd-siemens-sinamics-v20 defaultHeight must be 122');
    assert.ok(Number.isFinite(v20.defaultDepth), 'Expected finite defaultDepth');
    assert.ok(Array.isArray(v20.ports) && v20.ports.length >= 1, 'ca-vfd-siemens-sinamics-v20 must include ports');
    assert.ok(Array.isArray(v20.parts) && v20.parts.length >= 1, 'ca-vfd-siemens-sinamics-v20 must include parts');
    assert.ok(Array.isArray(v20.tagContracts), 'ca-vfd-siemens-sinamics-v20 must include tagContracts');
    assert.ok(v20.metadata && typeof v20.metadata === 'object', 'ca-vfd-siemens-sinamics-v20 must include metadata');
    assert.ok(typeof v20.asset2dUrl === 'string' && v20.asset2dUrl.includes('/assets/2d/'), `Expected valid asset2dUrl, got ${v20.asset2dUrl}`);
    assert.ok(Object.prototype.hasOwnProperty.call(v20, 'asset3dUrl'), 'Must expose asset3dUrl');
    assert.ok(Object.prototype.hasOwnProperty.call(v20, 'thumbUrl'), 'Must expose thumbUrl');
    assert.equal(v20.manufacturer, 'Siemens');
    console.log(`   Found ${v20.id} (${v20.defaultWidth}x${v20.defaultHeight}, ${v20.ports.length} ports, ${v20.parts.length} parts, 2D=${v20.asset2dUrl})`);

    // GET /api/design-agent-bridge/components?isaRole=robot
    const robotSearch = await httpRequest(bridgeUrl, '/api/design-agent-bridge/components?isaRole=robot&limit=10', {
      headers: { Cookie: 'session=viewer_cookie' },
    });
    assert.equal(robotSearch.status, 200);
    assert.ok(robotSearch.json.items.some((c) => c.id === 'v6-robot-01'), 'Expected v6-robot-01 when filtering by isaRole=robot');

    // GET /api/design-agent-bridge/components/v6-robot-01 -> real V2 robot component details
    const robotRes = await httpRequest(bridgeUrl, '/api/design-agent-bridge/components/v6-robot-01', {
      headers: { 'x-design-agent-bridge-token': BRIDGE_TOKEN, 'x-user-role': 'viewer' },
    });
    assert.equal(robotRes.status, 200);
    assert.equal(robotRes.json.ok, true);
    const robot = robotRes.json.component;
    assert.equal(robot.id, 'v6-robot-01');
    assert.equal(robot.slug, 'v6-robot-01');
    assert.equal(robot.isaRole, 'robot');
    assert.equal(robot.defaultWidth, 148);
    assert.equal(robot.defaultHeight, 122);
    assert.ok(Array.isArray(robot.ports) && robot.ports.length >= 1, 'v6-robot-01 must expose ports');
    assert.ok(Array.isArray(robot.parts) && robot.parts.length >= 1, 'v6-robot-01 must expose parts');
    assert.ok(robot.metadata?.v6?.kind === 'robot', 'v6-robot-01 must expose metadata.v6.kind === "robot"');
    assert.ok(typeof robot.asset2dUrl === 'string' && robot.asset2dUrl.includes('/assets/2d/'));
    console.log(`   Inspected ${robot.id}: "${robot.name}" (v6.kind=${robot.metadata.v6.kind})`);

    // 404 on unknown component
    const missingComp = await httpRequest(bridgeUrl, '/api/design-agent-bridge/components/non-existent-component-xyz', {
      headers: { Cookie: 'session=viewer_cookie' },
    });
    assert.equal(missingComp.status, 404);
    assert.equal(missingComp.json.code, 'COMPONENT_NOT_FOUND');

    // GET /api/design-agent-bridge/templates?q=water -> real V2 plant templates
    const waterTplsRes = await httpRequest(bridgeUrl, '/api/design-agent-bridge/templates?q=water&limit=20', {
      headers: { 'x-design-agent-bridge-token': BRIDGE_TOKEN, 'x-user-role': 'viewer' },
    });
    assert.equal(waterTplsRes.status, 200);
    assert.equal(waterTplsRes.json.ok, true);
    assert.ok(waterTplsRes.json.total >= 1, 'Expected real V2 water plant templates');
    assert.ok(Array.isArray(waterTplsRes.json.templates) && waterTplsRes.json.templates.length >= 1);

    const sampleWaterSummary = waterTplsRes.json.templates.find((t) => t.nodeCount > 0 && t.edgeCount > 0) || waterTplsRes.json.templates[0];
    assert.ok(sampleWaterSummary.id && sampleWaterSummary.slug && sampleWaterSummary.name);
    assert.ok(typeof sampleWaterSummary.category === 'string');
    assert.ok(typeof sampleWaterSummary.industry === 'string');
    assert.ok(typeof sampleWaterSummary.description === 'string');
    assert.ok(typeof sampleWaterSummary.defaultViewMode === 'string');
    assert.ok(typeof sampleWaterSummary.isaProfile === 'string');
    assert.ok(Number.isInteger(sampleWaterSummary.nodeCount) && sampleWaterSummary.nodeCount >= 1);
    assert.ok(Number.isInteger(sampleWaterSummary.edgeCount));
    assert.ok(Array.isArray(sampleWaterSummary.componentIds) && sampleWaterSummary.componentIds.length >= 1, 'Template summary must include unique componentIds');
    assert.equal(new Set(sampleWaterSummary.componentIds).size, sampleWaterSummary.componentIds.length, 'componentIds must be unique');

    // GET /api/design-agent-bridge/templates/:slug -> full canonical template JSON
    const fullTplRes = await httpRequest(
      bridgeUrl,
      `/api/design-agent-bridge/templates/${encodeURIComponent(sampleWaterSummary.slug)}`,
      { headers: { Cookie: 'session=with_studio_cookie' } }
    );
    assert.equal(fullTplRes.status, 200);
    assert.equal(fullTplRes.json.ok, true);
    const fullTpl = fullTplRes.json.template;
    assert.equal(fullTpl.slug, sampleWaterSummary.slug);
    assert.ok(Array.isArray(fullTpl.nodes) && fullTpl.nodes.length === sampleWaterSummary.nodeCount, 'Full template must include canonical nodes');
    assert.ok(Array.isArray(fullTpl.edges) && fullTpl.edges.length === sampleWaterSummary.edgeCount, 'Full template must include canonical edges');
    assert.ok(Array.isArray(fullTpl.layers) && fullTpl.layers.length >= 1, 'Full template must include canonical layers');
    assert.ok(fullTpl.defaultBindings !== undefined, 'Full template must include defaultBindings');
    assert.ok(Array.isArray(fullTpl.defaultLogicRules), 'Full template must include defaultLogicRules');
    console.log(
      `   Inspected V2 template "${fullTpl.slug}" (${fullTpl.nodes.length} nodes, ${fullTpl.edges.length} edges, ${fullTpl.layers.length} layers)`
    );

    // 404 on unknown template
    const missingTpl = await httpRequest(bridgeUrl, '/api/design-agent-bridge/templates/non-existent-template-xyz', {
      headers: { Cookie: 'session=viewer_cookie' },
    });
    assert.equal(missingTpl.status, 404);
    assert.equal(missingTpl.json.code, 'TEMPLATE_NOT_FOUND');

    // Verify styleOverrides.v6 preservation & medium normalization in applyBlueprint and save-template
    const v6Blueprint = {
      name: 'V6 Robot & VFD Line',
      isaProfile: 'isa101_high_perf',
      viewMode: 'split',
      nodes: [
        {
          nodeId: 'n_vfd_1',
          componentId: 'ca-vfd-siemens-sinamics-v20',
          label: 'Siemens V20 Drive',
          pos2d: { x: 120, y: 180, width: 148, height: 122, rotation: 0 },
          styleOverrides: { v6: { kind: 'vfd', variant: 1, scale: [1, 1, 1] } },
        },
        {
          nodeId: 'n_robot_1',
          componentId: 'v6-robot-01',
          label: 'Handling Robot 1',
          pos2d: { x: 360, y: 180, width: 148, height: 122, rotation: 0 },
          styleOverrides: { v6: { kind: 'robot', variant: 1, scale: [1, 1, 1] } },
        },
      ],
      edges: [
        {
          edgeId: 'e_pwr_1',
          fromNodeId: 'n_vfd_1',
          fromPortKey: 'out',
          toNodeId: 'n_robot_1',
          toPortKey: 'in',
          medium: 'electrical',
        },
        {
          edgeId: 'e_water_1',
          fromNodeId: 'n_vfd_1',
          fromPortKey: 'out',
          toNodeId: 'n_robot_1',
          toPortKey: 'in',
          medium: 'water',
        },
      ],
    };

    const applyV6Res = await httpRequest(bridgeUrl, '/api/design-agent-bridge/apply-blueprint', {
      method: 'POST',
      headers: { Cookie: 'session=engineer_cookie' },
      body: { projectId: 'proj-v6-test', blueprint: v6Blueprint, mode: 'replace' },
    });
    assert.equal(applyV6Res.status, 200, `Expected 200 applying V6 blueprint, got ${applyV6Res.status}: ${applyV6Res.text}`);
    const appliedRobotNode = applyV6Res.json.scene.nodes.find((n) => n.nodeId === 'n_robot_1');
    assert.deepEqual(appliedRobotNode?.styleOverrides?.v6, { kind: 'robot', variant: 1, scale: [1, 1, 1] }, 'applyBlueprint must preserve styleOverrides.v6');
    const appliedPwrEdge = applyV6Res.json.scene.edges.find((e) => e.edgeId === 'e_pwr_1');
    const appliedWaterEdge = applyV6Res.json.scene.edges.find((e) => e.edgeId === 'e_water_1');
    assert.equal(appliedPwrEdge?.medium, 'power', 'applyBlueprint must normalize electrical -> power for Design Studio scene');
    assert.equal(appliedWaterEdge?.medium, 'fluid', 'applyBlueprint must normalize water -> fluid for Design Studio scene');

    // Save template via blueprint with water -> fluid, power -> electrical, mechanical/thermal/air/signal/generic preserved + styleOverrides.v6 preserved
    const saveV6TplRes = await httpRequest(bridgeUrl, '/api/design-agent-bridge/library/save-template', {
      method: 'POST',
      headers: { Cookie: 'session=engineer_cookie' },
      body: {
        name: 'AI V6 Canonical Line Template',
        slug: 'ai-v6-canonical-line-template',
        category: 'manufacturing',
        industry: 'Robotics',
        blueprint: {
          ...v6Blueprint,
          edges: [
            { edgeId: 'e1', fromNodeId: 'n_vfd_1', fromPortKey: 'out', toNodeId: 'n_robot_1', toPortKey: 'in', medium: 'water' },
            { edgeId: 'e2', fromNodeId: 'n_vfd_1', fromPortKey: 'out', toNodeId: 'n_robot_1', toPortKey: 'in', medium: 'power' },
            { edgeId: 'e3', fromNodeId: 'n_vfd_1', fromPortKey: 'out', toNodeId: 'n_robot_1', toPortKey: 'in', medium: 'mechanical' },
            { edgeId: 'e4', fromNodeId: 'n_vfd_1', fromPortKey: 'out', toNodeId: 'n_robot_1', toPortKey: 'in', medium: 'thermal' },
            { edgeId: 'e5', fromNodeId: 'n_vfd_1', fromPortKey: 'out', toNodeId: 'n_robot_1', toPortKey: 'in', medium: 'air' },
            { edgeId: 'e6', fromNodeId: 'n_vfd_1', fromPortKey: 'out', toNodeId: 'n_robot_1', toPortKey: 'in', medium: 'signal' },
            { edgeId: 'e7', fromNodeId: 'n_vfd_1', fromPortKey: 'out', toNodeId: 'n_robot_1', toPortKey: 'in', medium: 'generic' },
          ],
        },
      },
    });
    assert.equal(saveV6TplRes.status, 201, `Expected 201 saving V6 template, got ${saveV6TplRes.status}: ${saveV6TplRes.text}`);
    const savedTpl = saveV6TplRes.json.template;
    const savedRobotNode = savedTpl.nodes.find((n) => n.id === 'n_robot_1');
    assert.deepEqual(savedRobotNode?.styleOverrides?.v6, { kind: 'robot', variant: 1, scale: [1, 1, 1] }, 'normalizeTemplatePayload must preserve styleOverrides.v6');
    const savedMediums = savedTpl.edges.map((e) => e.medium);
    assert.deepEqual(
      savedMediums,
      ['fluid', 'electrical', 'mechanical', 'thermal', 'air', 'signal', 'generic'],
      'normalizeTemplatePayload must normalize water->fluid, power->electrical and preserve canonical mediums'
    );

    // V2 Parity Review: 0 coordinates preserved, v6-cabinet-01 fallback, 148x122 default dimensions, out/in default ports
    const zeroCoordTplRes = await httpRequest(bridgeUrl, '/api/design-agent-bridge/library/save-template', {
      method: 'POST',
      headers: { Cookie: 'session=engineer_cookie' },
      body: {
        name: 'AI V2 Defaults & Origin Coords Template',
        slug: 'ai-v2-defaults-origin-coords',
        category: 'electrical',
        blueprint: {
          nodes: [
            { nodeId: 'origin_node', label: 'Origin Cabinet', pos2d: { x: 0, y: 0 } },
            { nodeId: 'second_node', componentId: 'v6-robot-01', label: 'Robot', pos2d: { x: 240, y: 0 } },
          ],
          edges: [
            { edgeId: 'e_def_ports', fromNodeId: 'origin_node', toNodeId: 'second_node', medium: 'power' },
          ],
        },
      },
    });
    assert.equal(zeroCoordTplRes.status, 201, `Expected 201 on V2 defaults template, got ${zeroCoordTplRes.status}: ${zeroCoordTplRes.text}`);
    const originNode = zeroCoordTplRes.json.template.nodes.find((n) => n.id === 'origin_node');
    assert.equal(originNode.componentId, 'v6-cabinet-01', 'Missing componentId must fall back to v6-cabinet-01');
    assert.equal(originNode.x, 0, 'Valid x=0 coordinate must NOT be clobbered');
    assert.equal(originNode.y, 0, 'Valid y=0 coordinate must NOT be clobbered');
    assert.equal(originNode.width, 148, 'Default node width must be V2 148');
    assert.equal(originNode.height, 122, 'Default node height must be V2 122');
    const defPortsEdge = zeroCoordTplRes.json.template.edges[0];
    assert.equal(defPortsEdge.sourcePortKey, 'out', 'Default sourcePortKey must be canonical "out"');
    assert.equal(defPortsEdge.targetPortKey, 'in', 'Default targetPortKey must be canonical "in"');
    assert.equal(defPortsEdge.medium, 'electrical');

    // V2 Parity Review: templateJson string normalization preserves styleOverrides.v6 & canonical mediums
    const tplJsonRes = await httpRequest(bridgeUrl, '/api/design-agent-bridge/library/save-template', {
      method: 'POST',
      headers: { Cookie: 'session=engineer_cookie' },
      body: {
        name: 'AI TemplateJson Normalized',
        slug: 'ai-templatejson-normalized',
        category: 'water-utilities',
        templateJson: JSON.stringify({
          nodes: [
            { id: 'tj_1', componentId: 'v6-robot-01', x: 0, y: 0, styleOverrides: { v6: { kind: 'robot', variant: 1 } } },
            { id: 'tj_2', x: 200, y: 40 },
          ],
          edges: [
            { id: 'tj_e1', sourceNodeId: 'tj_1', targetNodeId: 'tj_2', medium: 'water' },
            { id: 'tj_e2', sourceNodeId: 'tj_1', targetNodeId: 'tj_2', medium: 'power' },
          ],
        }),
      },
    });
    assert.equal(tplJsonRes.status, 201, `Expected 201 on templateJson save, got ${tplJsonRes.status}: ${tplJsonRes.text}`);
    const tjNode1 = tplJsonRes.json.template.nodes.find((n) => n.id === 'tj_1');
    const tjNode2 = tplJsonRes.json.template.nodes.find((n) => n.id === 'tj_2');
    assert.deepEqual(tjNode1?.styleOverrides?.v6, { kind: 'robot', variant: 1 });
    assert.equal(tjNode1.width, 148);
    assert.equal(tjNode1.height, 122);
    assert.equal(tjNode2.componentId, 'v6-cabinet-01');
    assert.deepEqual(
      tplJsonRes.json.template.edges.map((e) => e.medium),
      ['fluid', 'electrical'],
      'templateJson string edges must normalize water->fluid and power->electrical'
    );
    assert.equal(tplJsonRes.json.template.edges[0].sourcePortKey, 'out');
    assert.equal(tplJsonRes.json.template.edges[0].targetPortKey, 'in');

    // V2 Parity Review: saveToDesignLibrary defaults dimensions to V2 148x122x100 when omitted
    const defaultDimCompRes = await httpRequest(bridgeUrl, '/api/design-agent-bridge/library/save-component', {
      method: 'POST',
      headers: { Cookie: 'session=engineer_cookie' },
      body: {
        name: 'AI V2 Default Dimensions Component',
        slug: 'ai-v2-default-dims-comp',
        category: 'instrumentation',
        svg_markup: SAMPLE_SVG,
      },
    });
    assert.equal(defaultDimCompRes.status, 201);
    assert.equal(defaultDimCompRes.json.component.defaultWidth, 148, 'Omitted defaultWidth must store V2 148');
    assert.equal(defaultDimCompRes.json.component.defaultHeight, 122, 'Omitted defaultHeight must store V2 122');
    assert.equal(defaultDimCompRes.json.component.defaultDepth, 100, 'Omitted defaultDepth must store V2 100');

    // V2 Parity Review: Orphan component rollback if uploadComponentAsset throws AFTER createComponent
    const rollbackSlug = 'rollback-on-upload-error-comp';
    const badThumbPayloadRes = await httpRequest(bridgeUrl, '/api/design-agent-bridge/library/save-component', {
      method: 'POST',
      headers: { Cookie: 'session=engineer_cookie' },
      body: {
        name: 'Rollback Component On Bad PNG Header',
        slug: rollbackSlug,
        category: 'instrumentation',
        // Valid base64 ("not-a-png-header"), passes pre-check, rejected by uploadComponentAsset validateThumbAsset
        thumbnail_png_base64: Buffer.from('not-a-valid-png-binary', 'utf8').toString('base64'),
      },
    });
    assert.equal(badThumbPayloadRes.status, 400, 'Invalid PNG magic header must fail uploadComponentAsset with 400');
    const rollbackCheck = componentLibrary.service.searchComponents({ q: rollbackSlug });
    assert.equal(
      (rollbackCheck.items || []).some((c) => c.slug === rollbackSlug),
      false,
      'Failed uploadComponentAsset after createComponent must clean up component row (zero orphan)'
    );
  }

  console.log('\nALL DESIGN AGENT BRIDGE + SECURITY REGRESSION TESTS PASSED (100%).');
} finally {
  await closeServer(bridgeServer);
  await closeServer(upstreamAgentServer);
  await closeServer(hugeHealthServer);
  designService?.close?.();
  componentLibrary?.close?.();
  try {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  } catch {
    // Ignore Windows temp file lock cleanup warning
  }
}
