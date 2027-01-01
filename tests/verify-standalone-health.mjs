// Independent QA, Standalone Health, Integrated Host E2E, MCP JSON-RPC & Security Audit Suite
// Covers:
//   1. Standalone independent process boots for all 3 Build Design modules:
//        - modules/component-library/standalone.mjs  (health + FTS5 search + CRUD roundtrip)
//        - modules/design-studio/standalone.mjs      (health + scene create + 2 nodes + decoupled delete)
//        - modules/plant-orchestrator/standalone.mjs (health + deterministic /plan blueprint generation)
//   2. Integrated host server.mjs booted on ephemeral PORT with isolated NGX_DATA_DIR in os.tmpdir():
//        - Health endpoints for all 3 modules + /api/mcp/health
//        - Unified MCP Bridge: GET /api/mcp/tools + POST /api/mcp/rpc (tools/list + tools/call)
//        - Design Studio UI static assets (HTTP 200 + strict MIME types)
//        - Security penetration checks:
//            * Backend .mjs source files blocked (403/404)
//            * Path traversal on /api/component-library/assets/3d/../../server.mjs blocked (400/404)
//            * x-scada-role: viewer blocked (403) on mutating routes across ALL 3 modules
//        - Full E2E flow: Project + 3 devices (Pump, Tank, Valve) & real tags -> build-and-apply ->
//          3 nodes, valid edges, bound tags -> 409 COMPONENT_IN_USE guard -> add 4th node ->
//          delete 1 node (remaining nodes & bindings intact) -> clean up scene & project
//   3. Codebase integrity & zero-dependency guard:
//        - P3 Studio 2D/3D files (js/views-eng.js, js/twin3d.js) untouched / zero studio coupling
//        - package.json has strictly the 4 original dependencies (ZERO new deps)
//
// Zero external dependencies — Node.js built-ins ONLY.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function waitForHealth(url, timeoutMs = 25_000, getErrLog = () => '') {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return res;
    } catch {
      // Server still booting
    }
    await sleep(150);
  }
  const extra = getErrLog();
  throw new Error(`Timed out waiting for ${url} after ${timeoutMs}ms.${extra ? `\nStderr:\n${extra}` : ''}`);
}

async function apiJson(base, method, route, { body, headers = {} } = {}) {
  const reqHeaders = {
    Accept: 'application/json',
    ...headers,
  };
  if (body !== undefined) {
    reqHeaders['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${base}${route}`, {
    method,
    headers: reqHeaders,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, ok: res.ok, headers: res.headers, json, text };
}

function rawHttpGet(port, rawPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method: 'GET',
        path: rawPath,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

async function stopChild(child) {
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
    try {
      child.kill();
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'ngx-standalone-qa-'));
const spawnedChildren = [];
let passedChecks = 0;

function pass(label, detail = '') {
  passedChecks += 1;
  console.log(`  [PASS #${String(passedChecks).padStart(2, '0')}] ${label}${detail ? ` — ${detail}` : ''}`);
}

function spawnNodeProcess(args, env = {}) {
  let stderr = '';
  const child = spawn(process.execPath, args, {
    cwd: ROOT,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', (d) => {
    stderr += d.toString();
  });
  spawnedChildren.push(child);
  return { child, getStderr: () => stderr };
}

try {
  console.log(`\n=== Independent QA, Standalone Health & Security Audit Suite ===`);
  console.log(`Isolated temp workspace: ${tmpRoot}\n`);

  // =========================================================================
  // SECTION 1: Standalone Module A — component-library
  // =========================================================================
  const compPort = await getFreePort();
  const compDataDir = path.join(tmpRoot, 'standalone-comp-lib');
  const compBase = `http://127.0.0.1:${compPort}`;
  const compProc = spawnNodeProcess([
    'modules/component-library/standalone.mjs',
    '--port', String(compPort),
    '--host', '127.0.0.1',
    '--data-dir', compDataDir,
  ]);
  await waitForHealth(`${compBase}/health`, 20_000, compProc.getStderr);

  const compH1 = await apiJson(compBase, 'GET', '/health');
  assert.equal(compH1.status, 200);
  assert.equal(compH1.json?.ok, true);
  assert.equal(compH1.json?.status, 'running');
  assert.equal(compH1.json?.module, 'component-library');

  const compH2 = await apiJson(compBase, 'GET', '/api/component-library/health');
  assert.equal(compH2.status, 200);
  assert.equal(compH2.json?.ok, true);
  assert.equal(compH2.json?.status, 'running');
  assert.equal(compH2.json?.module, 'component-library');

  // Search + CRUD roundtrip
  const compSearch = await apiJson(compBase, 'GET', '/search?q=pump');
  assert.equal(compSearch.status, 200);
  assert.ok((compSearch.json?.items || compSearch.json?.components || []).length >= 1, 'Expected starter pump in FTS5 search');

  const compCreate = await apiJson(compBase, 'POST', '/components', {
    body: {
      name: 'QA Booster Pump',
      categorySlug: 'rotating-equipment',
      isaRole: 'pump',
      keywords: ['qa', 'booster', 'centrifugal'],
      tagContracts: [{ role: 'run_status', dataType: 'boolean', access: 'read' }],
    },
  });
  assert.equal(compCreate.status, 201, `Create component failed: ${compCreate.text}`);
  const createdCompId = compCreate.json.component.id;
  assert.ok(createdCompId);

  const compGet = await apiJson(compBase, 'GET', `/components/${encodeURIComponent(createdCompId)}`);
  assert.equal(compGet.status, 200);
  assert.equal(compGet.json.component.name, 'QA Booster Pump');

  const compUpd = await apiJson(compBase, 'PUT', `/components/${encodeURIComponent(createdCompId)}`, {
    body: { description: 'Updated via QA CRUD roundtrip' },
  });
  assert.equal(compUpd.status, 200);
  assert.equal(compUpd.json.component.description, 'Updated via QA CRUD roundtrip');

  const compDel = await apiJson(compBase, 'DELETE', `/components/${encodeURIComponent(createdCompId)}`);
  assert.equal(compDel.status, 200);
  assert.equal(compDel.json.ok, true);

  const compGone = await apiJson(compBase, 'GET', `/components/${encodeURIComponent(createdCompId)}`);
  assert.equal(compGone.status, 404);

  await stopChild(compProc.child);
  pass('Standalone Module A (component-library) verified', `port=${compPort}, /health + /api/component-library/health + FTS5 search + CRUD roundtrip`);

  // =========================================================================
  // SECTION 2: Standalone Module B — design-studio
  // =========================================================================
  const dsPort = await getFreePort();
  const dsDataDir = path.join(tmpRoot, 'standalone-design-studio');
  const dsBase = `http://127.0.0.1:${dsPort}`;
  const dsProc = spawnNodeProcess([
    'modules/design-studio/standalone.mjs',
    '--port', String(dsPort),
    '--host', '127.0.0.1',
    '--data-dir', dsDataDir,
  ]);
  await waitForHealth(`${dsBase}/health`, 20_000, dsProc.getStderr);

  const dsH1 = await apiJson(dsBase, 'GET', '/health');
  assert.equal(dsH1.status, 200);
  assert.equal(dsH1.json?.ok, true);
  assert.equal(dsH1.json?.status, 'running');
  assert.equal(dsH1.json?.module, 'design-studio');

  const dsH2 = await apiJson(dsBase, 'GET', '/api/design-studio/health');
  assert.equal(dsH2.status, 200);
  assert.equal(dsH2.json?.ok, true);
  assert.equal(dsH2.json?.status, 'running');
  assert.equal(dsH2.json?.module, 'design-studio');

  // Scene create -> add 2 nodes + bindings + edge -> delete 1 node -> verify decoupled remaining node intact
  const dsCreate = await apiJson(dsBase, 'POST', '/scenes', {
    body: { projectId: 'qa-standalone-proj', name: 'QA Standalone Scene' },
  });
  assert.equal(dsCreate.status, 201, `Create scene failed: ${dsCreate.text}`);
  const dsSceneId = dsCreate.json.scene.id;

  const dsN1 = await apiJson(dsBase, 'POST', `/scenes/${encodeURIComponent(dsSceneId)}/nodes`, {
    body: { nodeId: 'qa_node_1', componentId: 'cmp-centrifugal-pump', label: 'Pump 1', pos2d: { x: 100, y: 100, width: 120, height: 90 } },
  });
  assert.equal(dsN1.status, 201);

  const dsN2 = await apiJson(dsBase, 'POST', `/scenes/${encodeURIComponent(dsSceneId)}/nodes`, {
    body: { nodeId: 'qa_node_2', componentId: 'cmp-storage-tank', label: 'Tank 1', pos2d: { x: 350, y: 100, width: 140, height: 120 } },
  });
  assert.equal(dsN2.status, 201);

  const dsBind1 = await apiJson(dsBase, 'POST', `/scenes/${encodeURIComponent(dsSceneId)}/nodes/qa_node_1/bindings`, {
    body: { roleKey: 'run_status', tagKey: 'P1.Run', behaviorType: 'color_state' },
  });
  assert.equal(dsBind1.status, 201);

  const dsBind2 = await apiJson(dsBase, 'POST', `/scenes/${encodeURIComponent(dsSceneId)}/nodes/qa_node_2/bindings`, {
    body: { roleKey: 'level_pct', tagKey: 'T1.Level', behaviorType: 'liquid_fill' },
  });
  assert.equal(dsBind2.status, 201);

  const dsEdge = await apiJson(dsBase, 'POST', `/scenes/${encodeURIComponent(dsSceneId)}/edges`, {
    body: { fromNodeId: 'qa_node_1', fromPortKey: 'out', toNodeId: 'qa_node_2', toPortKey: 'in', medium: 'fluid' },
  });
  assert.equal(dsEdge.status, 201);

  const dsDelN1 = await apiJson(dsBase, 'DELETE', `/scenes/${encodeURIComponent(dsSceneId)}/nodes/qa_node_1`);
  assert.equal(dsDelN1.status, 200);
  assert.equal(dsDelN1.json.remainingNodes, 1);
  assert.equal(dsDelN1.json.remainingEdges, 0);
  assert.equal(dsDelN1.json.remainingBindings, 1);

  const dsAfter = await apiJson(dsBase, 'GET', `/scenes/${encodeURIComponent(dsSceneId)}`);
  assert.equal(dsAfter.status, 200);
  assert.equal(dsAfter.json.scene.nodes.length, 1);
  assert.equal(dsAfter.json.scene.nodes[0].nodeId, 'qa_node_2');
  assert.equal(dsAfter.json.scene.nodes[0].label, 'Tank 1');
  assert.equal(dsAfter.json.scene.bindings.length, 1);
  assert.equal(dsAfter.json.scene.bindings[0].tagKey, 'T1.Level');

  await stopChild(dsProc.child);
  pass('Standalone Module B (design-studio) verified', `port=${dsPort}, /health + /api/design-studio/health + decoupled 2-node delete`);

  // =========================================================================
  // SECTION 3: Standalone Module C — plant-orchestrator
  // =========================================================================
  const poPort = await getFreePort();
  const poBase = `http://127.0.0.1:${poPort}`;
  const poProc = spawnNodeProcess([
    'modules/plant-orchestrator/standalone.mjs',
    '--port', String(poPort),
    '--host', '127.0.0.1',
  ]);
  await waitForHealth(`${poBase}/health`, 20_000, poProc.getStderr);

  const poH1 = await apiJson(poBase, 'GET', '/health');
  assert.equal(poH1.status, 200);
  assert.equal(poH1.json?.ok, true);
  assert.equal(poH1.json?.status, 'running');
  assert.equal(poH1.json?.module, 'plant-orchestrator');

  const poH2 = await apiJson(poBase, 'GET', '/api/plant-orchestrator/health');
  assert.equal(poH2.status, 200);
  assert.equal(poH2.json?.ok, true);
  assert.equal(poH2.json?.status, 'running');
  assert.equal(poH2.json?.module, 'plant-orchestrator');

  const poPlan = await apiJson(poBase, 'POST', '/plan', {
    body: {
      projectId: 'qa-orch-standalone',
      projectName: 'QA Standalone Water Plant',
      strategy: 'deterministic',
      devices: [
        { id: 'dev_tank', name: 'Raw Water Tank TK-01', type: 'tank', protocol: 'modbus-tcp' },
        { id: 'dev_pump', name: 'Feed Pump P-01', type: 'pump', protocol: 'modbus-tcp' },
        { id: 'dev_valve', name: 'Outlet Valve CV-01', type: 'valve', protocol: 'modbus-tcp' },
      ],
      mappings: [
        { id: 'm1', deviceId: 'dev_tank', tag: 'TK01.Level_Pct', type: 'float', unit: '%', access: 'read' },
        { id: 'm2', deviceId: 'dev_pump', tag: 'P01.Run_Status', type: 'boolean', access: 'read' },
        { id: 'm3', deviceId: 'dev_valve', tag: 'CV01.Position_Pct', type: 'float', unit: '%', access: 'read-write', writeEnabled: true },
      ],
      components: [
        {
          id: 'cmp-storage-tank',
          slug: 'storage-tank',
          name: 'Vertical Storage Tank',
          isaRole: 'vessel',
          keywords: ['tank', 'vessel', 'storage', 'water'],
          ports: [{ portKey: 'inlet', direction: 'in', medium: 'fluid' }, { portKey: 'outlet', direction: 'out', medium: 'fluid' }],
          tagContracts: [{ role: 'level_pct', dataType: 'float', access: 'read', matchPatterns: ['level', 'lvl'] }],
        },
        {
          id: 'cmp-centrifugal-pump',
          slug: 'centrifugal-pump',
          name: 'Centrifugal Pump',
          isaRole: 'pump',
          keywords: ['pump', 'centrifugal', 'feed'],
          ports: [{ portKey: 'suction', direction: 'in', medium: 'fluid' }, { portKey: 'discharge', direction: 'out', medium: 'fluid' }],
          tagContracts: [{ role: 'run_status', dataType: 'boolean', access: 'read', matchPatterns: ['run', 'running', 'status'] }],
        },
        {
          id: 'cmp-control-valve',
          slug: 'control-valve',
          name: 'Motorized Control Valve',
          isaRole: 'valve',
          keywords: ['valve', 'control', 'cv'],
          ports: [{ portKey: 'inlet', direction: 'in', medium: 'fluid' }, { portKey: 'outlet', direction: 'out', medium: 'fluid' }],
          tagContracts: [{ role: 'position_pct', dataType: 'float', access: 'read-write', matchPatterns: ['pos', 'position', 'open'] }],
        },
      ],
      references: {
        processFlowText: 'Raw Water Tank TK-01 -> Feed Pump P-01 -> Outlet Valve CV-01',
      },
    },
  });
  assert.equal(poPlan.status, 200, `Standalone /plan failed: ${poPlan.text}`);
  assert.equal(poPlan.json?.ok, true);
  assert.equal(poPlan.json?.strategyUsed, 'deterministic');
  assert.equal(poPlan.json?.blueprint?.nodes?.length, 3);
  assert.ok((poPlan.json?.blueprint?.edges?.length || 0) >= 2, 'Expected >= 2 deterministic edges');
  assert.ok((poPlan.json?.blueprint?.bindings?.length || 0) >= 3, 'Expected >= 3 deterministic tag bindings');

  await stopChild(poProc.child);
  pass('Standalone Module C (plant-orchestrator) verified', `port=${poPort}, /health + /api/plant-orchestrator/health + deterministic /plan`);

  // =========================================================================
  // SECTION 4: Integrated Host server.mjs Boot (Ephemeral PORT + Isolated NGX_DATA_DIR)
  // =========================================================================
  const hostPort = await getFreePort();
  const hostDataDir = path.join(tmpRoot, 'integrated-host-data');
  const hostBase = `http://127.0.0.1:${hostPort}`;
  const hostProc = spawnNodeProcess(['server.mjs'], {
    PORT: String(hostPort),
    NGX_DATA_DIR: hostDataDir,
  });
  await waitForHealth(`${hostBase}/health`, 30_000, hostProc.getStderr);
  pass('Integrated host server.mjs booted cleanly', `port=${hostPort}, isolated NGX_DATA_DIR`);

  // =========================================================================
  // SECTION 5: Integrated Health Endpoints (All 3 Modules + MCP Bridge)
  // =========================================================================
  for (const [route, expectedModule] of [
    ['/api/component-library/health', 'component-library'],
    ['/api/design-studio/health', 'design-studio'],
    ['/api/plant-orchestrator/health', 'plant-orchestrator'],
  ]) {
    const res = await apiJson(hostBase, 'GET', route);
    assert.equal(res.status, 200, `${route} failed: ${res.text}`);
    assert.equal(res.json?.ok, true);
    assert.equal(res.json?.status, 'running');
    assert.equal(res.json?.module, expectedModule);
  }
  const mcpHealth = await apiJson(hostBase, 'GET', '/api/mcp/health');
  assert.equal(mcpHealth.status, 200, `/api/mcp/health failed: ${mcpHealth.text}`);
  assert.equal(mcpHealth.json?.ok, true);
  assert.equal(mcpHealth.json?.status, 'running');
  assert.ok(mcpHealth.json?.toolCount >= 20, `Expected >= 20 registered MCP tools, got ${mcpHealth.json?.toolCount}`);
  pass('Integrated health endpoints verified', `component-library, design-studio, plant-orchestrator, mcp (${mcpHealth.json.toolCount} tools)`);

  // =========================================================================
  // SECTION 6: Unified MCP Bridge (/api/mcp/tools + /api/mcp/rpc JSON-RPC 2.0)
  // =========================================================================
  const mcpToolsRes = await apiJson(hostBase, 'GET', '/api/mcp/tools');
  assert.equal(mcpToolsRes.status, 200);
  assert.equal(mcpToolsRes.json?.ok, true);
  const toolNames = (mcpToolsRes.json?.tools || []).map((t) => t.name);
  const compTools = toolNames.filter((n) => n.startsWith('component_'));
  const designTools = toolNames.filter((n) => n.startsWith('design_'));
  const plantTools = toolNames.filter((n) => n.startsWith('plant_'));
  assert.ok(compTools.length >= 6, `Expected >= 6 component_* tools, got ${compTools.length}`);
  assert.ok(designTools.length >= 11, `Expected >= 11 design_* tools, got ${designTools.length}`);
  assert.ok(plantTools.length >= 3, `Expected >= 3 plant_* tools, got ${plantTools.length}`);

  const rpcList = await apiJson(hostBase, 'POST', '/api/mcp/rpc', {
    body: { jsonrpc: '2.0', id: 101, method: 'tools/list', params: {} },
  });
  assert.equal(rpcList.status, 200);
  assert.equal(rpcList.json?.jsonrpc, '2.0');
  assert.equal(rpcList.json?.id, 101);
  assert.ok(Array.isArray(rpcList.json?.result?.tools));
  assert.ok(rpcList.json.result.tools.some((t) => t.name === 'component_search'));
  assert.ok(rpcList.json.result.tools.some((t) => t.name === 'design_get_or_create_scene'));
  assert.ok(rpcList.json.result.tools.some((t) => t.name === 'plant_plan_from_project'));

  const rpcCall = await apiJson(hostBase, 'POST', '/api/mcp/rpc', {
    body: {
      jsonrpc: '2.0',
      id: 102,
      method: 'tools/call',
      params: { name: 'component_search', arguments: { q: 'pump' } },
    },
  });
  assert.equal(rpcCall.status, 200);
  assert.equal(rpcCall.json?.jsonrpc, '2.0');
  assert.equal(rpcCall.json?.id, 102);
  assert.equal(rpcCall.json?.result?.isError, false);
  const foundPumps = rpcCall.json?.result?.structuredContent?.items
    || rpcCall.json?.result?.structuredContent?.components
    || [];
  assert.ok(foundPumps.length >= 1, 'Expected component_search via JSON-RPC to return pump matches');
  pass('Unified MCP Bridge verified', `${compTools.length} component_* + ${designTools.length} design_* + ${plantTools.length} plant_* tools + JSON-RPC 2.0 tools/list & tools/call`);

  // =========================================================================
  // SECTION 7: UI Static Assets & Strict MIME Types
  // =========================================================================
  const uiAssets = [
    ['/modules/design-studio/ui.js', 'text/javascript'],
    ['/modules/design-studio/ui/index.js', 'text/javascript'],
    ['/modules/design-studio/ui/styles.css', 'text/css'],
    ['/modules/design-studio/ui/canvas2d.js', 'text/javascript'],
    ['/modules/design-studio/ui/viewport3d.js', 'text/javascript'],
    ['/modules/design-studio/ui/libraryPanel.js', 'text/javascript'],
    ['/modules/design-studio/ui/inspectorPanel.js', 'text/javascript'],
    ['/modules/design-studio/ui/autoBuildModal.js', 'text/javascript'],
    ['/modules/design-studio/ui/livePatcher.js', 'text/javascript'],
    ['/modules/design-studio/ui/store.js', 'text/javascript'],
    ['/modules/design-studio/ui/api.js', 'text/javascript'],
  ];

  for (const [assetPath, expectedMime] of uiAssets) {
    const res = await fetch(`${hostBase}${assetPath}`);
    assert.equal(res.status, 200, `Expected 200 for UI asset ${assetPath}, got ${res.status}`);
    const ct = String(res.headers.get('content-type') || '').toLowerCase();
    assert.ok(ct.includes(expectedMime), `Expected Content-Type containing "${expectedMime}" for ${assetPath}, got "${ct}"`);
    const body = await res.text();
    assert.ok(body.length > 40, `Expected non-empty asset body for ${assetPath}`);
  }
  pass('All 11 Design Studio UI static assets verified', 'HTTP 200 + strict MIME types');

  // =========================================================================
  // SECTION 8: Security Penetration Checks
  // =========================================================================
  // 8a. Backend .mjs source files MUST be blocked (403/404)
  for (const blockedPath of [
    '/modules/design-studio/http.mjs',
    '/modules/component-library/repository/componentDb.mjs',
    '/modules/plant-orchestrator/http.mjs',
    '/server.mjs',
  ]) {
    const res = await fetch(`${hostBase}${blockedPath}`);
    assert.ok(
      res.status === 403 || res.status === 404,
      `SECURITY FAILURE: ${blockedPath} must be blocked (403/404), got ${res.status}`
    );
  }

  // 8b. Path traversal MUST be blocked (400/404) — both raw wire and percent-encoded
  const travRaw = await rawHttpGet(hostPort, '/api/component-library/assets/3d/../../server.mjs');
  assert.ok(
    travRaw.status === 400 || travRaw.status === 404,
    `SECURITY FAILURE: raw path traversal returned ${travRaw.status}`
  );
  assert.ok(!travRaw.text.includes('createServer'), 'SECURITY FAILURE: server.mjs source leaked!');

  const travEnc = await fetch(`${hostBase}/api/component-library/assets/3d/%2e%2e/%2e%2e/server.mjs`);
  assert.ok(
    travEnc.status === 400 || travEnc.status === 404,
    `SECURITY FAILURE: encoded path traversal returned ${travEnc.status}`
  );

  // 8c. x-scada-role: viewer MUST be blocked with 403 on mutating routes across ALL 3 modules
  const rbacA = await apiJson(hostBase, 'POST', '/api/component-library/components', {
    headers: { 'x-scada-role': 'viewer' },
    body: { name: 'Forbidden Viewer Component' },
  });
  assert.equal(rbacA.status, 403, `SECURITY FAILURE: component-library allowed viewer POST (${rbacA.status})`);

  const rbacB = await apiJson(hostBase, 'POST', '/api/design-studio/scenes', {
    headers: { 'x-scada-role': 'viewer' },
    body: { projectId: 'qa-sec-proj', name: 'Forbidden Viewer Scene' },
  });
  assert.equal(rbacB.status, 403, `SECURITY FAILURE: design-studio allowed viewer POST (${rbacB.status})`);

  const rbacC = await apiJson(hostBase, 'POST', '/api/plant-orchestrator/build-and-apply', {
    headers: { 'x-scada-role': 'viewer' },
    body: { projectId: 'qa-sec-proj' },
  });
  assert.equal(rbacC.status, 403, `SECURITY FAILURE: plant-orchestrator allowed viewer POST (${rbacC.status})`);

  pass('Security penetration checks verified', '.mjs blocked (404), path traversal blocked (400), x-scada-role: viewer blocked (403) across all 3 modules');

  // =========================================================================
  // SECTION 9: Full End-to-End Integrated Plant Auto-Build Flow
  // =========================================================================
  const projCreate = await apiJson(hostBase, 'POST', '/api/projects', {
    body: { name: 'QA Integrated 3-Device Plant', type: 'Industrial' },
  });
  assert.equal(projCreate.status, 201, `Create project failed: ${projCreate.text}`);
  const projectId = projCreate.json.project.id;
  assert.ok(projectId);

  const commScope = `ai-proj:${projectId}`;
  const commSave = await apiJson(hostBase, 'POST', `/api/communication/settings?scope=${encodeURIComponent(commScope)}`, {
    body: {
      scope: commScope,
      config: {
        version: 1,
        devices: [
          { id: 'dev_tank_01', name: 'Storage Tank TK-101', type: 'tank', protocol: 'modbus-tcp', host: '127.0.0.1', port: 502, unitId: 1, enabled: true },
          { id: 'dev_pump_01', name: 'Feed Pump P-101', type: 'pump', protocol: 'modbus-tcp', host: '127.0.0.1', port: 502, unitId: 2, enabled: true },
          { id: 'dev_valve_01', name: 'Discharge Control Valve CV-101', type: 'valve', protocol: 'modbus-tcp', host: '127.0.0.1', port: 502, unitId: 3, enabled: true },
        ],
        mappings: [
          { id: 'map_tk_lvl', deviceId: 'dev_tank_01', tag: 'TK101.Level_Pct', type: 'float32', byteOrder: 'ABCD', unit: '%', area: 'holding', address: 0, scale: 1, offset: 0, access: 'read', enabled: true },
          { id: 'map_p_run', deviceId: 'dev_pump_01', tag: 'P101.Run_Status', type: 'boolean', area: 'coil', address: 0, access: 'read', enabled: true },
          { id: 'map_p_rpm', deviceId: 'dev_pump_01', tag: 'P101.Speed_RPM', type: 'uint16', byteOrder: 'ABCD', unit: 'RPM', area: 'holding', address: 2, scale: 1, offset: 0, access: 'read', enabled: true },
          { id: 'map_cv_pos', deviceId: 'dev_valve_01', tag: 'CV101.Position_Pct', type: 'uint16', byteOrder: 'ABCD', unit: '%', area: 'holding', address: 4, scale: 1, offset: 0, access: 'read-write', writeEnabled: true, writeMin: 0, writeMax: 100, writeFunctionCode: 6, enabled: true },
        ],
      },
    },
  });
  assert.equal(commSave.status, 200, `Save comm config failed: ${commSave.text}`);

  const buildRes = await apiJson(hostBase, 'POST', '/api/plant-orchestrator/build-and-apply', {
    headers: { 'x-scada-role': 'engineer' },
    body: {
      projectId,
      strategy: 'deterministic',
      mode: 'replace',
      references: {
        processFlowText: 'Storage Tank TK-101 -> Feed Pump P-101 -> Discharge Control Valve CV-101',
      },
    },
  });
  assert.equal(buildRes.status, 200, `build-and-apply failed: ${buildRes.text}`);
  assert.equal(buildRes.json?.ok, true);
  const sceneId = buildRes.json.sceneId || buildRes.json.scene?.id;
  assert.ok(sceneId, 'Expected sceneId from build-and-apply');

  const scene = buildRes.json.scene;
  assert.equal(scene.nodes.length, 3, `Expected 3 nodes, got ${scene.nodes.length}`);
  assert.ok(scene.edges.length >= 2, `Expected >= 2 valid edges, got ${scene.edges.length}`);
  assert.ok(scene.bindings.length >= 3, `Expected >= 3 real tag bindings, got ${scene.bindings.length}`);

  const realTagSet = new Set(['TK101.Level_Pct', 'P101.Run_Status', 'P101.Speed_RPM', 'CV101.Position_Pct']);
  for (const b of scene.bindings) {
    assert.ok(realTagSet.has(b.tagKey), `Hallucinated tag binding detected: ${b.tagKey}`);
  }

  // Validate applied blueprint through Design Studio's own scene validator (0 errors!)
  const valRes = await apiJson(hostBase, 'POST', `/api/design-studio/scenes/${encodeURIComponent(sceneId)}/validate`, {
    headers: { 'x-scada-role': 'engineer' },
    body: {},
  });
  assert.equal(valRes.status, 200, `Scene validate failed: ${valRes.text}`);
  assert.equal(valRes.json?.valid, true, `Auto-built scene failed validation: ${JSON.stringify(valRes.json?.errors)}`);
  assert.equal((valRes.json?.errors || []).length, 0);

  // Verify DELETE /api/component-library/components/:usedId returns 409 COMPONENT_IN_USE
  const usedComponentId = scene.nodes[0].componentId;
  const delInUse = await apiJson(hostBase, 'DELETE', `/api/component-library/components/${encodeURIComponent(usedComponentId)}`, {
    headers: { 'x-scada-role': 'engineer' },
  });
  assert.equal(delInUse.status, 409, `Expected 409 COMPONENT_IN_USE for ${usedComponentId}, got ${delInUse.status}: ${delInUse.text}`);
  assert.equal(delInUse.json?.code, 'COMPONENT_IN_USE');

  // Add a 4th node manually
  const add4 = await apiJson(hostBase, 'POST', `/api/design-studio/scenes/${encodeURIComponent(sceneId)}/nodes`, {
    headers: { 'x-scada-role': 'engineer' },
    body: {
      nodeId: 'qa_manual_node_4',
      componentId: usedComponentId,
      label: 'Manual Auxiliary Node 4',
      pos2d: { x: 820, y: 240, width: 120, height: 90 },
    },
  });
  assert.equal(add4.status, 201, `Add 4th node failed: ${add4.text}`);

  const afterAdd4 = await apiJson(hostBase, 'GET', `/api/design-studio/scenes/${encodeURIComponent(sceneId)}`);
  assert.equal(afterAdd4.status, 200);
  assert.equal(afterAdd4.json.scene.nodes.length, 4);

  // Delete 1 node (the 3rd original node) and verify remaining 3 nodes & their bindings stay 100% intact
  const nodeToDelete = scene.nodes[2].nodeId;
  const expectedSurvivingNodeIds = [scene.nodes[0].nodeId, scene.nodes[1].nodeId, 'qa_manual_node_4'].sort();
  const expectedSurvivingBindings = scene.bindings
    .filter((b) => b.nodeId !== nodeToDelete)
    .map((b) => `${b.nodeId}:${b.tagKey}`)
    .sort();

  const delNodeRes = await apiJson(
    hostBase,
    'DELETE',
    `/api/design-studio/scenes/${encodeURIComponent(sceneId)}/nodes/${encodeURIComponent(nodeToDelete)}`,
    { headers: { 'x-scada-role': 'engineer' } }
  );
  assert.equal(delNodeRes.status, 200, `Delete node failed: ${delNodeRes.text}`);
  assert.equal(delNodeRes.json.remainingNodes, 3);

  const afterDel = await apiJson(hostBase, 'GET', `/api/design-studio/scenes/${encodeURIComponent(sceneId)}`);
  assert.equal(afterDel.status, 200);
  assert.deepEqual(
    afterDel.json.scene.nodes.map((n) => n.nodeId).sort(),
    expectedSurvivingNodeIds,
    'Remaining nodes must be 100% intact after deleting 1 node'
  );
  assert.deepEqual(
    afterDel.json.scene.bindings.map((b) => `${b.nodeId}:${b.tagKey}`).sort(),
    expectedSurvivingBindings,
    'Remaining node tag bindings must be 100% intact after deleting 1 node'
  );

  // Clean up test scene & test project
  const delSceneRes = await apiJson(hostBase, 'DELETE', `/api/design-studio/scenes/${encodeURIComponent(sceneId)}`, {
    headers: { 'x-scada-role': 'engineer' },
  });
  assert.equal(delSceneRes.status, 200);

  const delProjRes = await apiJson(hostBase, 'DELETE', `/api/projects/${encodeURIComponent(projectId)}`);
  assert.equal(delProjRes.status, 200);

  pass('Full Integrated E2E flow verified', '3 devices + real tags -> build-and-apply -> 409 COMPONENT_IN_USE -> add 4th node -> decoupled delete -> cleanup');

  // =========================================================================
  // SECTION 10: Codebase Integrity & Zero New Dependencies Guard
  // =========================================================================
  const viewsEngPath = path.join(ROOT, 'js', 'views-eng.js');
  const twin3dPath = path.join(ROOT, 'js', 'twin3d.js');
  assert.ok(existsSync(viewsEngPath), 'js/views-eng.js must exist');
  assert.ok(existsSync(twin3dPath), 'js/twin3d.js must exist');
  const viewsEngSrc = readFileSync(viewsEngPath, 'utf8');
  const twin3dSrc = readFileSync(twin3dPath, 'utf8');
  for (const forbidden of ['design-studio', 'component-library', 'plant-orchestrator']) {
    assert.ok(!viewsEngSrc.includes(forbidden), `js/views-eng.js must remain untouched (found "${forbidden}")`);
    assert.ok(!twin3dSrc.includes(forbidden), `js/twin3d.js must remain untouched (found "${forbidden}")`);
  }

  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const depKeys = Object.keys(pkg.dependencies || {}).sort();
  assert.deepEqual(
    depKeys,
    ['modbus-serial', 'mqtt', 'node-opcua', 'serialport'],
    `package.json must have ZERO new dependencies, found: ${depKeys.join(', ')}`
  );
  assert.equal(Object.keys(pkg.devDependencies || {}).length, 0, 'package.json must have zero devDependencies');

  pass('Codebase integrity & zero-dependency guard verified', 'js/views-eng.js & js/twin3d.js untouched; package.json has strictly 4 original deps');

  await stopChild(hostProc.child);

  console.log(`\nALL STANDALONE HEALTH, INTEGRATED E2E, MCP & SECURITY CHECKS PASSED (${passedChecks}/${passedChecks})!\n`);
} catch (err) {
  console.error('\nSTANDALONE HEALTH & SECURITY AUDIT FAILED:', err);
  process.exitCode = 1;
} finally {
  for (const child of spawnedChildren) {
    await stopChild(child);
  }
  try {
    rmSync(tmpRoot, { recursive: true, force: true });
  } catch {
    // Best-effort temp dir cleanup on Windows
  }
}
