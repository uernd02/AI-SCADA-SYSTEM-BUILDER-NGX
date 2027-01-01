// Phase 5 Verification Suite: Standalone Design Studio Operator Runtime Module & Server Template.
// Tests:
//   1. modules/design-studio/service.mjs clean-layer imports (ZERO cross-module imports, ZERO SQLite)
//   2. builder mode lightweight no-op (returns false on handleHttp, zero DB files)
//   3. standalone mode: /status, /scene (2d | 3d | both, capabilities, enriched devices), 405 on mutations, missing/corrupt scene safety
//   4. standalone SSE /live-stream: initial snapshot, dirty-only deltas across bindings+edges+logicRules,
//      projectId filtering, keepalive : ping, 32-connection concurrency cap, zero listener leaks on disconnect & dispose()
//   5. runtimeServerTemplate.mjs: Three.js importmap in buildRuntimeHtmlSource(), designFeature in /api/runtime/bootstrap,
//      operator runtimeMode + designFeature + commScope + canUserSeeNav('design-studio'|'studio') in buildRuntimeAppJsSource(),
//      and syntax validity of generated runtime-server.mjs & runtime-app.js.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createModule } from '../modules/design-studio/service.mjs';
import { createModularRuntime } from '../modules/_core/registry.mjs';
import {
  buildRuntimeAppJsSource,
  buildRuntimeHtmlSource,
  buildRuntimeServerSource,
} from '../modules/_core/runtimeServerTemplate.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function createMockRes() {
  const headers = new Map();
  let bodyChunks = [];
  const res = new EventEmitter();
  res.statusCode = 200;
  res.writableEnded = false;
  res.destroyed = false;
  res.writableLength = 0;
  res.setHeader = (k, v) => headers.set(String(k).toLowerCase(), v);
  res.getHeader = (k) => headers.get(String(k).toLowerCase());
  res.writeHead = (code, hdrs = {}) => {
    res.statusCode = code;
    for (const [k, v] of Object.entries(hdrs)) {
      res.setHeader(k, v);
    }
  };
  res.write = (chunk) => {
    bodyChunks.push(Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk));
    return true;
  };
  res.end = (chunk) => {
    if (chunk !== undefined) res.write(chunk);
    res.writableEnded = true;
    res.emit('close');
  };
  res.destroy = () => {
    res.destroyed = true;
    res.writableEnded = true;
    res.emit('close');
  };
  res.getText = () => bodyChunks.join('');
  res.getJson = () => JSON.parse(bodyChunks.join(''));
  res.getHeadersMap = () => headers;
  return res;
}

function createMockReq(method, url) {
  const req = new EventEmitter();
  req.method = method;
  req.url = url;
  req.headers = {};
  return req;
}

function createMockTagBus(initialSnap) {
  const bus = new EventEmitter();
  let snapshot = initialSnap;
  bus.setSnapshot = (next) => {
    snapshot = next;
  };
  bus.getLiveSnapshot = (pid) => {
    if (snapshot && (!pid || snapshot.projectId === pid)) return snapshot;
    return { projectId: pid || '', tsMs: Date.now(), devices: [], tags: [] };
  };
  return bus;
}

async function testCleanLayerImports() {
  console.log('1. Checking clean-layer imports in modules/design-studio/service.mjs...');
  const src = readFileSync(path.join(ROOT, 'modules', 'design-studio', 'service.mjs'), 'utf8');
  const allowed = new Set([
    'node:fs',
    'node:path',
    '../_core/httpUtils.mjs',
    '../_core/moduleContracts.mjs',
    './domain/contracts.mjs',
    './domain/behaviorEngine.js',
  ]);

  const staticRe = /\bimport\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
  const dynamicRe = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  const found = [];
  for (const re of [staticRe, dynamicRe]) {
    let m;
    while ((m = re.exec(src)) !== null) {
      found.push(m[1]);
    }
  }
  assert.ok(found.length >= 4, `Expected imports in service.mjs, found ${found.length}`);
  for (const spec of found) {
    assert.ok(allowed.has(spec), `Forbidden import in modules/design-studio/service.mjs: "${spec}"`);
  }
  assert.ok(!src.includes('node:sqlite'), 'service.mjs must never touch node:sqlite');
  assert.ok(!src.includes('component-library'), 'service.mjs must have ZERO cross-module imports');
  assert.ok(!src.includes('plant-orchestrator'), 'service.mjs must have ZERO cross-module imports');
}

async function testBuilderModeNoop(tmpDir) {
  console.log('2. Checking builder mode lightweight no-op...');
  const builderDir = path.join(tmpDir, 'builder-data');
  const mod = createModule({ mode: 'builder', dataDir: builderDir, projectId: 'proj-b' });
  assert.equal(mod.id, 'design-studio');
  assert.equal(mod.mountPath, '/api/modules/design-studio');
  assert.equal(typeof mod.start, 'function');
  assert.equal(typeof mod.stop, 'function');
  assert.equal(typeof mod.dispose, 'function');
  assert.equal(typeof mod.getHealth, 'function');

  mod.start();
  const req = createMockReq('GET', '/api/modules/design-studio/status');
  const res = createMockRes();
  const handled = await mod.handleHttp(req, res, '/status', new URL('http://127.0.0.1/api/modules/design-studio/status'));
  assert.equal(handled, false, 'Builder mode handleHttp must return false');
  assert.equal(res.writableEnded, false, 'Builder mode must not write response');

  const health = mod.getHealth();
  assert.equal(health.ok, true);
  assert.equal(health.mode, 'builder');
  mod.stop();
  mod.dispose();

  // Confirm no SQLite file was created
  assert.equal(readdirSync(tmpDir).some((n) => n.endsWith('.sqlite') || n.endsWith('.db')), false);
}

function makeSampleBundle(viewMode = 'split') {
  return {
    schema: 'merge-design-scene.v1',
    exportedAt: '2026-12-26T00:00:00.000Z',
    projectId: 'proj-plant-1',
    scene: {
      id: 'scene-main',
      projectId: 'proj-plant-1',
      name: 'Main Pumping Station',
      isaProfile: 'isa101_high_perf',
      viewMode,
      layers: [{ id: 'layer-0', layerKey: 'floor-0', name: 'Ground Floor', elevationM: 0, visible: true, sortOrder: 0 }],
      nodes: [
        { nodeId: 'pump-1', componentId: 'comp-pump', deviceId: 'dev-plc-1', deviceIds: ['dev-plc-1'], label: 'P-101' },
      ],
      edges: [
        { edgeId: 'edge-1', fromNodeId: 'pump-1', toNodeId: 'tank-1', medium: 'fluid', flowTagKey: 'LINE_1.FLOW' },
      ],
      bindings: [
        { bindingId: 'b-1', nodeId: 'pump-1', roleKey: 'run_status', tagKey: 'PUMP_1.RUN', behaviorType: 'color_state' },
      ],
      logicRules: [
        {
          ruleId: 'r-1',
          nodeId: 'pump-1',
          name: 'High Tank Level',
          branches: [
            {
              when: {
                kind: 'binary',
                op: '>',
                left: { kind: 'tag', tagKey: 'TANK_1.LEVEL' },
                right: { kind: 'const', value: 85 },
              },
              actions: [{ type: 'alarm_blink', partKey: 'body', color: '#ef4444' }],
            },
          ],
          actions: [],
        },
        {
          ruleId: 'r-2',
          nodeId: 'pump-1',
          name: 'Between / Clamp / Scale & ElseActions',
          when: {
            kind: 'between',
            value: { kind: 'tag', tagKey: 'PUMP_1.PRESSURE' },
            min: { kind: 'const', value: 10 },
            max: { kind: 'const', value: 80 },
          },
          actions: [
            {
              type: 'liquid_fill',
              valueExpr: {
                kind: 'clamp',
                value: { kind: 'tag', tagKey: 'PUMP_1.TEMP' },
                min: { kind: 'const', value: 0 },
                max: { kind: 'const', value: 100 },
              },
            },
            {
              type: 'rotate_rpm',
              valueExpr: {
                kind: 'scale',
                value: { kind: 'tag', tagKey: 'PUMP_1.SPEED_RAW' },
                inMin: { kind: 'const', value: 0 },
                inMax: { kind: 'const', value: 100 },
                outMin: { kind: 'const', value: 0 },
                outMax: { kind: 'const', value: 1800 },
              },
            },
          ],
          elseActions: [
            {
              type: 'value_badge',
              tagKey: 'PUMP_1.FALLBACK_TAG',
            },
          ],
        },
      ],
    },
    components: [
      { id: 'comp-pump', name: 'Centrifugal Pump', category: 'pumps' },
    ],
    assets: [],
  };
}

async function testStandaloneSceneAndModes(tmpDir) {
  console.log('3. Checking standalone /status, /scene (2d | 3d | both), enriched devices, and 405 enforcement...');
  const dataDir = path.join(tmpDir, 'standalone-scene');
  writeFileSync(path.join(tmpDir, 'placeholder.txt'), 'ok', 'utf8');
  const fsDir = mkdtempSync(path.join(tmpDir, 'sd-'));
  writeFileSync(path.join(fsDir, 'design-scene.json'), JSON.stringify(makeSampleBundle('split')), 'utf8');

  const commPayload = {
    devices: [
      {
        id: 'dev-plc-1',
        name: 'PLC-1',
        protocol: 'modbus-tcp',
        host: '192.168.1.10',
        port: 502,
        password: 'super-secret-password',
        token: 'bearer-secret-token',
        secret: 'shared-hmac-secret',
        auth: {
          password: 'nested-password',
          api_key: 'nested-api-key',
          username: 'opcuser',
        },
      },
      { id: 'dev-plc-2', name: 'PLC-2 (Unconfigured)', protocol: 'modbus-tcp', host: '', port: 502 },
    ],
    mappings: [
      { id: 'm1', tag: 'PUMP_1.RUN', deviceId: 'dev-plc-1', type: 'bool', access: 'read-write' },
      { id: 'm2', tag: 'LINE_1.FLOW', deviceId: 'dev-plc-1', type: 'float32', access: 'read' },
      { id: 'm3', tag: 'TANK_1.LEVEL', deviceId: 'dev-plc-1', type: 'float32', access: 'read' },
    ],
  };

  const cases = [
    { viewMode: '2d', allow2d: true, allow3d: false, allowSplit: false, defaultSceneMode: '2d' },
    { viewMode: '3d', allow2d: false, allow3d: true, allowSplit: false, defaultSceneMode: '3d' },
    { viewMode: 'both', allow2d: true, allow3d: true, allowSplit: true, defaultSceneMode: 'split' },
  ];

  for (const c of cases) {
    const mod = createModule({
      mode: 'standalone',
      dataDir: fsDir,
      projectId: 'proj-plant-1',
      getProjectComm: () => commPayload,
      getProjectMeta: () => ({ id: 'proj-plant-1', name: 'Plant One' }),
      featureConfig: { designStudio: { enabled: true, viewMode: c.viewMode } },
    });

    // GET /status
    const statusRes = createMockRes();
    const statusHandled = await mod.handleHttp(createMockReq('GET', '/status'), statusRes, '/status');
    assert.equal(statusHandled, true);
    assert.equal(statusRes.statusCode, 200);
    const stJson = statusRes.getJson();
    assert.equal(stJson.ok, true);
    assert.equal(stJson.id, 'design-studio');
    assert.equal(stJson.mode, 'standalone');
    assert.equal(stJson.hasScene, true);
    assert.equal(stJson.viewMode, c.viewMode);
    assert.equal(stJson.capabilities.allow2d, c.allow2d);
    assert.equal(stJson.capabilities.allow3d, c.allow3d);
    assert.equal(stJson.capabilities.allowSplit, c.allowSplit);
    assert.equal(stJson.capabilities.defaultSceneMode, c.defaultSceneMode);

    // GET /scene
    const sceneRes = createMockRes();
    const sceneHandled = await mod.handleHttp(createMockReq('GET', '/scene'), sceneRes, '/scene');
    assert.equal(sceneHandled, true);
    assert.equal(sceneRes.statusCode, 200);
    const scJson = sceneRes.getJson();
    assert.equal(scJson.ok, true);
    assert.equal(scJson.scene.id, 'scene-main');
    assert.equal(scJson.components.length, 1);
    assert.equal(scJson.mappings.length, 3);
    assert.equal(scJson.designFeature.configured, true);
    assert.equal(scJson.designFeature.enabled, true);
    assert.equal(scJson.designFeature.viewMode, c.viewMode);
    assert.deepEqual(scJson.designFeature.capabilities, stJson.capabilities);

    const dev1 = scJson.devices.find((d) => d.id === 'dev-plc-1');
    const dev2 = scJson.devices.find((d) => d.id === 'dev-plc-2');
    assert.equal(dev1.needsConnectionSetup, false);
    assert.equal(dev1.configurationStatus, 'complete');
    assert.equal(dev1.password, undefined, 'password must be stripped from /scene devices');
    assert.equal(dev1.token, undefined, 'token must be stripped from /scene devices');
    assert.equal(dev1.secret, undefined, 'secret must be stripped from /scene devices');
    assert.equal(dev1.auth?.password, undefined, 'nested password must be stripped from /scene devices');
    assert.equal(dev1.auth?.api_key, undefined, 'nested api_key must be stripped from /scene devices');
    assert.equal(dev1.auth?.username, 'opcuser', 'non-secret fields must be preserved');
    assert.equal(dev2.needsConnectionSetup, true);
    assert.equal(dev2.configurationStatus, 'incomplete');

    // Non-GET/HEAD -> 405 METHOD_NOT_ALLOWED + Allow: GET, HEAD
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const mRes = createMockRes();
      const mHandled = await mod.handleHttp(createMockReq(method, '/scene'), mRes, '/scene');
      assert.equal(mHandled, true);
      assert.equal(mRes.statusCode, 405, `Expected 405 on ${method}`);
      assert.equal(mRes.getHeader('allow'), 'GET, HEAD', `Expected Allow: GET, HEAD on ${method} 405`);
      assert.equal(mRes.getJson().code, 'METHOD_NOT_ALLOWED');
    }

    mod.dispose();
  }

  // Fallback to featureProjectStore when featureConfig is omitted (matching registry.mjs call shape)
  const modFromStore = createModule({
    mode: 'standalone',
    dataDir: fsDir,
    runtimeProjectId: 'proj-plant-1',
    featureProjectStore: {
      getProjectFeatureConfig: () => ({ configured: true, config: { designStudio: { enabled: true, viewMode: '3d' } } }),
    },
  });
  const stRes = createMockRes();
  await modFromStore.handleHttp(createMockReq('GET', '/status'), stRes, '/status');
  assert.equal(stRes.getJson().viewMode, '3d');
  assert.equal(stRes.getJson().capabilities.allow3d, true);
  assert.equal(stRes.getJson().capabilities.allow2d, false);
  modFromStore.dispose();

  // Missing / corrupt design-scene.json safety
  const emptyDir = mkdtempSync(path.join(tmpDir, 'empty-'));
  const modMissing = createModule({ mode: 'standalone', dataDir: emptyDir, projectId: 'proj-none' });
  const missRes = createMockRes();
  await modMissing.handleHttp(createMockReq('GET', '/status'), missRes, '/status');
  assert.equal(missRes.getJson().hasScene, false);
  modMissing.dispose();

  writeFileSync(path.join(emptyDir, 'design-scene.json'), '{not valid json', 'utf8');
  const modCorrupt = createModule({ mode: 'standalone', dataDir: emptyDir, projectId: 'proj-corrupt' });
  const corrRes = createMockRes();
  await modCorrupt.handleHttp(createMockReq('GET', '/scene'), corrRes, '/scene');
  assert.equal(corrRes.statusCode, 200);
  assert.equal(corrRes.getJson().scene, null);
  modCorrupt.dispose();

  return fsDir;
}

function parseSseChunks(rawText) {
  const events = [];
  const blocks = rawText.split('\n\n').filter((b) => b.trim().length > 0);
  for (const block of blocks) {
    if (block.trim().startsWith(':')) {
      events.push({ comment: block.trim() });
      continue;
    }
    let eventName = 'message';
    let dataLine = '';
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) eventName = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLine += line.slice(5).trim();
    }
    events.push({ event: eventName, data: dataLine ? JSON.parse(dataLine) : null });
  }
  return events;
}

async function testStandaloneSseLiveStream(fsDir) {
  console.log('4. Checking standalone SSE /live-stream (snapshot, dirty deltas, ping, 32-cap, 0 listener leaks)...');
  const tagBus = createMockTagBus({
    projectId: 'proj-plant-1',
    tsMs: 1700000000000,
    devices: [{ id: 'dev-plc-1', state: 'connected' }],
    tags: [
      { tag: 'PUMP_1.RUN', value: true, quality: 'GOOD', timestampMs: 1700000000000, deviceId: 'dev-plc-1' },
      { tag: 'LINE_1.FLOW', value: 42.5, quality: 'GOOD', timestampMs: 1700000000000, unit: 'm3/h', deviceId: 'dev-plc-1' },
      { tag: 'TANK_1.LEVEL', value: 60.0, quality: 'GOOD', timestampMs: 1700000000000, unit: '%', deviceId: 'dev-plc-1' },
      { tag: 'PUMP_1.PRESSURE', value: 40.0, quality: 'GOOD', timestampMs: 1700000000000, unit: 'bar', deviceId: 'dev-plc-1' },
      { tag: 'PUMP_1.TEMP', value: 50.0, quality: 'GOOD', timestampMs: 1700000000000, unit: 'C', deviceId: 'dev-plc-1' },
      { tag: 'PUMP_1.SPEED_RAW', value: 30.0, quality: 'GOOD', timestampMs: 1700000000000, unit: '%', deviceId: 'dev-plc-1' },
      { tag: 'PUMP_1.FALLBACK_TAG', value: 1, quality: 'GOOD', timestampMs: 1700000000000, deviceId: 'dev-plc-1' },
      { tag: 'UNRELATED.TAG', value: 999, quality: 'GOOD', timestampMs: 1700000000000, deviceId: 'dev-plc-1' },
    ],
  });

  const mod = createModule({
    mode: 'standalone',
    dataDir: fsDir,
    projectId: 'proj-plant-1',
    tagBus,
    keepaliveMs: 120,
  });

  // Real HTTP loopback server for genuine SSE stream test
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const handled = mod.handleHttp(req, res, url.pathname, url);
    if (!handled && !res.writableEnded) {
      res.statusCode = 404;
      res.end();
    }
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address();

  try {
    let rawStream = '';
    const sseReq = http.get(`http://127.0.0.1:${port}/api/modules/design-studio/live-stream`);
    const sseRes = await new Promise((resolve, reject) => {
      sseReq.on('response', resolve);
      sseReq.on('error', reject);
    });
    assert.equal(sseRes.statusCode, 200);
    assert.ok(String(sseRes.headers['content-type']).includes('text/event-stream'));

    sseRes.on('data', (chunk) => {
      rawStream += chunk.toString('utf8');
    });

    await sleep(60);
    assert.equal(tagBus.listenerCount('frame'), 1, 'Expected exactly 1 tagBus frame listener');

    // Emit unchanged frame -> must produce ZERO delta
    tagBus.emit('frame', {
      projectId: 'proj-plant-1',
      frame: {
        projectId: 'proj-plant-1',
        tsMs: 1700000001000,
        devices: [{ id: 'dev-plc-1', state: 'connected' }],
        tags: [
          { tag: 'PUMP_1.RUN', value: true, quality: 'GOOD', timestampMs: 1700000001000, deviceId: 'dev-plc-1' },
          { tag: 'LINE_1.FLOW', value: 42.5, quality: 'GOOD', timestampMs: 1700000001000, unit: 'm3/h', deviceId: 'dev-plc-1' },
          { tag: 'TANK_1.LEVEL', value: 60.0, quality: 'GOOD', timestampMs: 1700000001000, unit: '%', deviceId: 'dev-plc-1' },
          { tag: 'PUMP_1.PRESSURE', value: 40.0, quality: 'GOOD', timestampMs: 1700000001000, unit: 'bar', deviceId: 'dev-plc-1' },
          { tag: 'PUMP_1.TEMP', value: 50.0, quality: 'GOOD', timestampMs: 1700000001000, unit: 'C', deviceId: 'dev-plc-1' },
          { tag: 'PUMP_1.SPEED_RAW', value: 30.0, quality: 'GOOD', timestampMs: 1700000001000, unit: '%', deviceId: 'dev-plc-1' },
          { tag: 'PUMP_1.FALLBACK_TAG', value: 1, quality: 'GOOD', timestampMs: 1700000001000, deviceId: 'dev-plc-1' },
          { tag: 'UNRELATED.TAG', value: 1234, quality: 'GOOD', timestampMs: 1700000001000, deviceId: 'dev-plc-1' },
        ],
      },
    });

    // Emit frame for another project -> must be ignored
    tagBus.emit('frame', {
      projectId: 'other-project',
      frame: {
        projectId: 'other-project',
        tsMs: 1700000001500,
        tags: [{ tag: 'TANK_1.LEVEL', value: 99.9, quality: 'GOOD' }],
      },
    });

    // Emit changed frame for TANK_1.LEVEL (logicRule tag), LINE_1.FLOW (edge flowTagKey),
    // and between/clamp/scale AST value tags + elseActions tag
    tagBus.emit('frame', {
      projectId: 'proj-plant-1',
      frame: {
        projectId: 'proj-plant-1',
        tsMs: 1700000002000,
        devices: [{ id: 'dev-plc-1', state: 'connected' }],
        tags: [
          { tag: 'PUMP_1.RUN', value: true, quality: 'GOOD', timestampMs: 1700000002000, deviceId: 'dev-plc-1' },
          { tag: 'LINE_1.FLOW', value: 55.2, quality: 'GOOD', timestampMs: 1700000002000, unit: 'm3/h', deviceId: 'dev-plc-1' },
          { tag: 'TANK_1.LEVEL', value: 88.5, quality: 'GOOD', timestampMs: 1700000002000, unit: '%', deviceId: 'dev-plc-1' },
          { tag: 'PUMP_1.PRESSURE', value: 65.0, quality: 'GOOD', timestampMs: 1700000002000, unit: 'bar', deviceId: 'dev-plc-1' },
          { tag: 'PUMP_1.TEMP', value: 72.5, quality: 'GOOD', timestampMs: 1700000002000, unit: 'C', deviceId: 'dev-plc-1' },
          { tag: 'PUMP_1.SPEED_RAW', value: 85.0, quality: 'GOOD', timestampMs: 1700000002000, unit: '%', deviceId: 'dev-plc-1' },
          { tag: 'PUMP_1.FALLBACK_TAG', value: 2, quality: 'GOOD', timestampMs: 1700000002000, deviceId: 'dev-plc-1' },
          { tag: 'UNRELATED.TAG', value: 5555, quality: 'GOOD', timestampMs: 1700000002000, deviceId: 'dev-plc-1' },
        ],
      },
    });

    // Wait enough time for keepalive ping too
    await sleep(200);

    const events = parseSseChunks(rawStream);
    const snapEvt = events.find((e) => e.event === 'snapshot');
    assert.ok(snapEvt, 'Missing initial SSE event: snapshot');
    assert.equal(snapEvt.data.sceneId, 'scene-main');
    assert.equal(snapEvt.data.projectId, 'proj-plant-1');
    assert.equal(snapEvt.data.tags['PUMP_1.RUN'].value, true);
    assert.equal(snapEvt.data.tags['LINE_1.FLOW'].value, 42.5);
    assert.equal(snapEvt.data.tags['TANK_1.LEVEL'].value, 60.0);
    assert.equal(snapEvt.data.tags['PUMP_1.PRESSURE'].value, 40.0);
    assert.equal(snapEvt.data.tags['PUMP_1.TEMP'].value, 50.0);
    assert.equal(snapEvt.data.tags['PUMP_1.SPEED_RAW'].value, 30.0);
    assert.equal(snapEvt.data.tags['PUMP_1.FALLBACK_TAG'].value, 1);
    assert.equal(snapEvt.data.tags['UNRELATED.TAG'], undefined, 'Unreferenced tag must not leak into snapshot');

    const deltaEvts = events.filter((e) => e.event === 'delta');
    assert.equal(deltaEvts.length, 1, `Expected exactly 1 dirty delta event, got ${deltaEvts.length}`);
    assert.deepEqual(
      Object.keys(deltaEvts[0].data.tags).sort(),
      ['LINE_1.FLOW', 'PUMP_1.FALLBACK_TAG', 'PUMP_1.PRESSURE', 'PUMP_1.SPEED_RAW', 'PUMP_1.TEMP', 'TANK_1.LEVEL']
    );
    assert.equal(deltaEvts[0].data.tags['TANK_1.LEVEL'].value, 88.5);
    assert.equal(deltaEvts[0].data.tags['LINE_1.FLOW'].value, 55.2);
    assert.equal(deltaEvts[0].data.tags['PUMP_1.PRESSURE'].value, 65.0);
    assert.equal(deltaEvts[0].data.tags['PUMP_1.TEMP'].value, 72.5);
    assert.equal(deltaEvts[0].data.tags['PUMP_1.SPEED_RAW'].value, 85.0);
    assert.equal(deltaEvts[0].data.tags['PUMP_1.FALLBACK_TAG'].value, 2);
    assert.equal(deltaEvts[0].data.tags['PUMP_1.RUN'], undefined, 'Unchanged tag must not be emitted in dirty delta');

    const pingEvt = events.find((e) => e.comment && e.comment.startsWith(': ping'));
    assert.ok(pingEvt, 'Expected SSE : ping keepalive comment');

    // Disconnect client and verify zero listener leaks
    sseReq.destroy();
    await sleep(80);
    assert.equal(tagBus.listenerCount('frame'), 0, 'tagBus frame listener leaked after client disconnect!');
    assert.equal(mod.getHealth().activeSseConnections, 0, 'activeSseConnections should be 0 after disconnect');

    // Verify writeHead throw cleans up SSE slot & tagBus listener immediately
    const throwReq = createMockReq('GET', '/live-stream');
    const throwRes = createMockRes();
    throwRes.writeHead = () => {
      throw new Error('simulated writeHead failure');
    };
    mod.handleHttp(throwReq, throwRes, '/live-stream');
    assert.equal(mod.getHealth().activeSseConnections, 0, 'SSE slot leaked after writeHead throw!');
    assert.equal(tagBus.listenerCount('frame'), 0, 'tagBus frame listener leaked after writeHead throw!');
    assert.equal(throwReq.listenerCount('error'), 0, 'req error listener leaked after writeHead throw!');
    assert.equal(throwRes.listenerCount('error'), 0, 'res error listener leaked after writeHead throw!');

    // Test concurrency cap (32) + dispose() cleanup
    const opened = [];
    for (let i = 0; i < 32; i++) {
      const rReq = createMockReq('GET', '/live-stream');
      const rRes = createMockRes();
      mod.handleHttp(rReq, rRes, '/live-stream');
      assert.equal(rRes.statusCode, 200, `Connection #${i + 1} should succeed`);
      opened.push({ rReq, rRes });
    }
    assert.equal(mod.getHealth().activeSseConnections, 32);
    assert.equal(tagBus.listenerCount('frame'), 1, 'Shared bus fanout must keep exactly 1 tagBus listener for 32 SSE clients');

    // 33rd connection must be rejected with 503 SSE_CAPACITY_EXCEEDED
    const overRes = createMockRes();
    mod.handleHttp(createMockReq('GET', '/live-stream'), overRes, '/live-stream');
    assert.equal(overRes.statusCode, 503);
    assert.equal(overRes.getJson().code, 'SSE_CAPACITY_EXCEEDED');

    // Dispose must cleanly close all 32 open streams & remove all listeners
    mod.dispose();
    assert.equal(mod.getHealth().activeSseConnections, 0);
    assert.equal(tagBus.listenerCount('frame'), 0, 'tagBus frame listeners leaked after dispose()!');
    assert.ok(opened.every(({ rRes }) => rRes.writableEnded), 'All open SSE responses must be ended on dispose()');
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
}

async function testRuntimeServerTemplate(tmpDir) {
  console.log('5. Checking runtimeServerTemplate.mjs HTML importmap, bootstrap designFeature, operator ctx & syntax...');

  // 5a. HTML importmap
  const html = buildRuntimeHtmlSource({ project: { id: 'p1', name: 'Demo Plant' } });
  assert.ok(html.includes('<script type="importmap">'), 'buildRuntimeHtmlSource() missing Three.js importmap');
  assert.ok(html.includes('"three": "/vendor/three/three.module.min.js"'), 'importmap missing three entry');
  assert.ok(html.includes('"three/addons/": "/vendor/three/addons/"'), 'importmap missing three/addons/ entry');
  assert.ok(html.includes('"three/addons/loaders/GLTFLoader.js": "/vendor/three/GLTFLoader.js"'), 'importmap missing GLTFLoader entry');
  assert.ok(html.includes('"three/addons/controls/TransformControls.js": "/vendor/three/TransformControls.js"'), 'importmap missing TransformControls entry');
  assert.ok(html.includes('"three/addons/utils/BufferGeometryUtils.js": "/vendor/three/BufferGeometryUtils.js"'), 'importmap missing BufferGeometryUtils entry');

  // Verify importmap JSON inside <script type="importmap"> parses cleanly
  const mapMatch = html.match(/<script type="importmap">([\s\S]*?)<\/script>/);
  assert.ok(mapMatch, 'Could not extract importmap block');
  const parsedMap = JSON.parse(mapMatch[1]);
  assert.equal(parsedMap.imports.three, '/vendor/three/three.module.min.js');

  // 5b. Runtime server source
  const serverSrc = buildRuntimeServerSource();
  assert.ok(
    serverSrc.includes("designFeature: currentFeatureConfig?.designStudio || { enabled: false, viewMode: 'both' }"),
    'runtime-server.mjs /api/runtime/bootstrap missing designFeature payload'
  );
  assert.ok(
    serverSrc.includes("RUNTIME_MODULE_UI_EXTS = new Set(['.js', '.css', '.svg'])"),
    'runtime-server.mjs missing RUNTIME_MODULE_UI_EXTS for .js/.css/.svg'
  );
  assert.ok(
    serverSrc.includes("pathname.startsWith('/modules/')"),
    'runtime-server.mjs missing /modules/ static route'
  );
  assert.ok(
    serverSrc.includes("serveFileFromBase(res, PUBLIC_DIR, pathname.slice(1), RUNTIME_STATIC_WEB_EXTS, isHead)"),
    'runtime-server.mjs missing PUBLIC_DIR static serving for /vendor/three/*'
  );

  // Verify /api/design-runtime/scene and /api/design-runtime/assets/ are feature-gated with design-studio
  const sceneRouteIdx = serverSrc.indexOf("if (pathname === '/api/design-runtime/scene')");
  const assetsRouteIdx = serverSrc.indexOf("if (pathname.startsWith('/api/design-runtime/assets/'))");
  assert.ok(sceneRouteIdx !== -1 && assetsRouteIdx !== -1, 'Missing /api/design-runtime routes');
  const sceneRouteBlock = serverSrc.slice(sceneRouteIdx, assetsRouteIdx);
  const assetsRouteBlock = serverSrc.slice(assetsRouteIdx, assetsRouteIdx + 600);
  assert.ok(
    sceneRouteBlock.includes("if (!enforceStandaloneFeature('design-studio')) return;"),
    '/api/design-runtime/scene must gate with enforceStandaloneFeature(\'design-studio\')'
  );
  assert.ok(
    assetsRouteBlock.includes("if (!enforceStandaloneFeature('design-studio')) return;"),
    '/api/design-runtime/assets/* must gate with enforceStandaloneFeature(\'design-studio\')'
  );

  // Verify /api/communication/configure forces authoritative commCfg for non-Engineer/Admin while settings stays Engineer/Admin-only
  assert.ok(
    serverSrc.includes("if (commRoute === 'settings') {\n          if (!enforceStandaloneEngineerOrAdmin('modify communication settings')) return;"),
    '/api/communication/settings must remain restricted to Engineer/Admin'
  );
  assert.ok(
    serverSrc.includes("} else if (commRoute === 'configure') {\n          if (!isUserEngineerOrAdmin(rbacSession.user)) {") &&
      serverSrc.includes('nextBody.config = commCfg;'),
    '/api/communication/configure must force authoritative commCfg for non-Engineer/Admin users'
  );

  // 5c. Runtime app.js source
  const appSrc = buildRuntimeAppJsSource();
  assert.ok(appSrc.includes('app.designFeature = data.designFeature || null;'), 'runtime-app.js missing app.designFeature hydration');
  assert.ok(appSrc.includes("baseId === 'design-studio'"), 'runtime-app.js canUserSeeNav missing design-studio branch');
  assert.ok(appSrc.includes("u.features.includes('studio')"), 'runtime-app.js canUserSeeNav missing studio alias');
  assert.ok(appSrc.includes("moduleId === 'design-studio'"), 'runtime-app.js buildViewContext missing design-studio ctx check');
  assert.ok(appSrc.includes("runtimeMode: 'operator'"), 'runtime-app.js missing runtimeMode: operator');
  assert.ok(appSrc.includes('allowOperatorCommWrite: true'), 'runtime-app.js missing allowOperatorCommWrite: true for design-studio');
  assert.ok(appSrc.includes('designFeature: app.designFeature || null'), 'runtime-app.js missing designFeature ctx field');
  assert.ok(appSrc.includes("commScope: app.project?.id ? 'ai-proj:' + app.project.id : 'default'"), 'runtime-app.js missing commScope ctx field');

  // 5d. Verify generated runtime-server.mjs & runtime-app.js pass node --check
  const genServerPath = path.join(tmpDir, 'gen-runtime-server.mjs');
  const genAppPath = path.join(tmpDir, 'gen-runtime-app.mjs');
  writeFileSync(genServerPath, serverSrc, 'utf8');
  writeFileSync(genAppPath, appSrc, 'utf8');
  execFileSync(process.execPath, ['--check', genServerPath], { stdio: 'pipe' });
  execFileSync(process.execPath, ['--check', genAppPath], { stdio: 'pipe' });
}

async function testStandaloneRegistryNoDesignSqlite(tmpDir) {
  console.log('6. Checking registry.mjs in standalone mode does NOT instantiate Builder SQLite handlers...');
  const regDir = mkdtempSync(path.join(tmpDir, 'standalone-reg-'));
  const rt = await createModularRuntime({
    mode: 'standalone',
    dataDir: regDir,
    runtimeProjectId: 'proj-standalone-audit',
    pollMs: 60000,
    enablePgRuntime: false,
  });
  try {
    const files = readdirSync(regDir);
    assert.equal(files.includes('ngx-designs.sqlite'), false, 'Standalone mode must NOT create ngx-designs.sqlite');
    assert.equal(files.includes('ngx-components.sqlite'), false, 'Standalone mode must NOT create ngx-components.sqlite');

    const req = createMockReq('GET', '/api/design-studio/scenes');
    const res = createMockRes();
    await rt.handle(req, res, '/api/design-studio/scenes', new URL('http://127.0.0.1/api/design-studio/scenes'));
    assert.equal(res.statusCode, 404);
    assert.equal(res.getJson().code, 'DESIGN_STUDIO_UNAVAILABLE');
  } finally {
    await rt.close();
  }
}

async function main() {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'merge-design-p5-'));
  try {
    await testCleanLayerImports();
    await testBuilderModeNoop(tmpDir);
    const fsDir = await testStandaloneSceneAndModes(tmpDir);
    await testStandaloneSseLiveStream(fsDir);
    await testRuntimeServerTemplate(tmpDir);
    await testStandaloneRegistryNoDesignSqlite(tmpDir);
    console.log('PASS: All Phase 5 Standalone Design Operator Runtime checks passed!');
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('FAIL:', err);
  process.exit(1);
});
