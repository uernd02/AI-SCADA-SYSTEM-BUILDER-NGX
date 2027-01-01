// Comprehensive End-to-End Verification Suite for Design Studio v2 Architecture.
// Covers:
//   1. Dedicated Design Library DB & 100–200 KB Paired 2D+3D Starter Assets + SVG Allowlist XSS + Stored Metadata XSS + GLB External URI Rejection
//   2. Dedicated Editable Plant Templates DB & 100% Editability (load -> validate against real catalog -> add/connect/delete -> save custom template -> reload from SQLite)
//   3. Persisted View Modes ('2d' | '3d' | 'split') in SQLite + Revision Rollback ViewMode Restoration
//   4. Unified Scratch-Style Logic Engine (all 6 categories, node_logic_rules CRUD, 3-valued OT safety for BAD/STALE/null/NaN, alarm_blink reset, bounded AST depth/node caps)
//   5. Two-Phase Server-Authoritative SBO, Cooldown (429), Read-Only Tag Block (403), & Fail-Closed RBAC with resolveSession + Header Spoof Immunity
//   6. ReDoS Immunity (<20ms on /(a+)+$/) & Real Cross-Module plant-orchestrator -> component-library -> design-studio Integration
//
// Runs completely isolated inside os.tmpdir() with zero external npm dependencies.

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { STARTER_COMPONENTS } from '../modules/component-library/domain/starterCatalog.mjs';
import { STARTER_PLANT_TEMPLATES } from '../modules/component-library/domain/plantTemplates.mjs';
import {
  sanitizeAndInspectSvg,
  validateAndInspectGlb,
} from '../modules/component-library/domain/validators.mjs';
import { createComponentLibraryModule } from '../modules/component-library/http.mjs';

import {
  MAX_AST_DEPTH,
  MAX_AST_NODES,
  UNKNOWN,
  evaluateAst,
  evaluateNodeState,
  validateAst,
  validateLogicRule,
} from '../modules/design-studio/domain/behaviorEngine.js';
import { computeAutoBindings } from '../modules/design-studio/domain/validators.mjs';
import { createDesignStudioModule } from '../modules/design-studio/http.mjs';

import { createOrchestratorService } from '../modules/plant-orchestrator/service/orchestratorService.mjs';

let passed = 0;
let failed = 0;
const failures = [];

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed++;
    failures.push({ name, err });
    console.error(`  [FAIL] ${name}`);
    console.error('        ', err?.message || err);
  }
}

// ---------------------------------------------------------------------------
// Helpers (Pure Node Built-ins)
// ---------------------------------------------------------------------------

function buildValidGlb(gltfObj, binPayload = Buffer.from([0, 0, 0, 0])) {
  const jsonRaw = Buffer.from(JSON.stringify(gltfObj), 'utf8');
  const jsonPadLen = (4 - (jsonRaw.length % 4)) % 4;
  const jsonChunk = Buffer.concat([jsonRaw, Buffer.alloc(jsonPadLen, 0x20)]);

  const binPadLen = (4 - (binPayload.length % 4)) % 4;
  const binChunk = Buffer.concat([binPayload, Buffer.alloc(binPadLen, 0x00)]);

  const totalLength = 12 + 8 + jsonChunk.length + 8 + binChunk.length;
  const out = Buffer.alloc(totalLength);

  out.writeUInt32LE(0x46546c67, 0); // "glTF"
  out.writeUInt32LE(2, 4);          // version 2
  out.writeUInt32LE(totalLength, 8);

  out.writeUInt32LE(jsonChunk.length, 12);
  out.writeUInt32LE(0x4e4f534a, 16); // "JSON"
  jsonChunk.copy(out, 20);

  const binOffset = 20 + jsonChunk.length;
  out.writeUInt32LE(binChunk.length, binOffset);
  out.writeUInt32LE(0x004e4942, binOffset + 4); // "BIN\0"
  binChunk.copy(out, binOffset + 8);

  return out;
}

function extractGlbJson(buf) {
  const jsonLen = buf.readUInt32LE(12);
  const text = buf.subarray(20, 20 + jsonLen).toString('utf8').replace(/\0+$/g, '').trim();
  return JSON.parse(text);
}

function normalizeKeyForCompare(raw) {
  return String(raw || '')
    .trim()
    .replace(/^(part|port)[_-]/i, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function rawHttpRequest({ host = '127.0.0.1', port, method = 'GET', rawPath = '/', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const payload = body === null || body === undefined
      ? null
      : (typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));

    const reqHeaders = { ...headers };
    if (payload !== null && !reqHeaders['Content-Type'] && !reqHeaders['content-type']) {
      reqHeaders['Content-Type'] = 'application/json';
    }

    const req = http.request({ host, port, method, path: rawPath, headers: reqHeaders }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buffer = Buffer.concat(chunks);
        const text = buffer.toString('utf8');
        let json = null;
        try {
          json = text ? JSON.parse(text) : null;
        } catch {
          json = null;
        }
        resolve({
          status: res.statusCode,
          headers: res.headers,
          buffer,
          text,
          json,
        });
      });
    });
    req.on('error', reject);
    if (payload !== null) {
      req.write(payload);
    }
    req.end();
  });
}

function startMountedTestServer({ componentLibMod, designStudioMod }) {
  const server = http.createServer(async (req, res) => {
    try {
      const parsed = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = parsed.pathname || '/';

      if (
        pathname === '/api/component-library' ||
        pathname.startsWith('/api/component-library/') ||
        pathname === '/templates' ||
        pathname.startsWith('/templates/') ||
        pathname === '/components' ||
        pathname.startsWith('/components/') ||
        pathname.startsWith('/assets/')
      ) {
        const handled = await componentLibMod.handleHttp(req, res, pathname, parsed);
        if (handled) return;
      }

      if (
        pathname === '/api/design-studio' ||
        pathname.startsWith('/api/design-studio/') ||
        pathname === '/scenes' ||
        pathname.startsWith('/scenes/')
      ) {
        const handled = await designStudioMod.handleHttp(req, res, pathname, parsed);
        if (handled) return;
      }

      res.statusCode = 404;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ok: false, error: 'Route not found' }));
    } catch (err) {
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ ok: false, error: err?.message || 'Internal error' }));
      }
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        port: addr.port,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

function createMockTagBus({ devices = [], mappings = [], initialValues = {} } = {}) {
  const emitter = new EventEmitter();
  const values = new Map(Object.entries(initialValues));
  const writeCalls = [];
  const auditEvents = [];

  function buildSnapshot(projectId) {
    const now = Date.now();
    return {
      projectId,
      tsMs: now,
      devices: devices.map((d) => ({ ...d, state: 'connected', lastUpdatedMs: now })),
      tags: mappings.map((m) => ({
        mappingId: m.id || m.tag,
        tag: m.tag,
        deviceId: m.deviceId,
        deviceName: devices.find((d) => d.id === m.deviceId)?.name || m.deviceId,
        protocol: devices.find((d) => d.id === m.deviceId)?.protocol || 'modbus-tcp',
        dataType: m.type || m.dataType || 'float32',
        unit: m.unit || '',
        access: m.access || 'read',
        writeEnabled: Boolean(m.writeEnabled || m.access === 'write' || m.access === 'read-write'),
        writeMin: m.writeMin ?? null,
        writeMax: m.writeMax ?? null,
        value: values.has(m.tag) ? values.get(m.tag) : null,
        quality: values.has(m.tag) ? 'GOOD' : 'DISCONNECTED',
        timestampMs: values.has(m.tag) ? now : null,
        error: '',
      })),
    };
  }

  return {
    on: (ev, fn) => emitter.on(ev, fn),
    off: (ev, fn) => emitter.off(ev, fn),
    removeListener: (ev, fn) => emitter.removeListener(ev, fn),
    getLiveSnapshot: (projectId) => buildSnapshot(projectId),
    writeTag: async (payload) => {
      writeCalls.push(payload);
      if (payload.tagKey) values.set(payload.tagKey, payload.value);
      return { ok: true, writtenAt: Date.now(), mappingId: payload.mappingId, value: payload.value };
    },
    emitEvent: (projectId, event) => {
      auditEvents.push({ projectId, ...event });
    },
    writeCalls,
    auditEvents,
  };
}

function templateMediumToEdgeMedium(raw) {
  const m = String(raw || 'fluid').trim().toLowerCase();
  if (m === 'electrical' || m === 'electric') return 'power';
  if (m === 'thermal') return 'steam';
  if (['fluid', 'power', 'air', 'steam', 'gas', 'signal'].includes(m)) return m;
  return 'fluid';
}

function inferBehaviorForRole(roleKey) {
  const r = String(roleKey || '').toLowerCase();
  if (r.includes('alarm') || r.includes('fault') || r.includes('trip')) return 'alarm_blink';
  if (r.includes('level') || r.includes('fill')) return 'liquid_fill';
  if (r.includes('rpm') || r.includes('speed')) return 'rotate_rpm';
  if (r.includes('cmd') || r.includes('command') || r.includes('setpoint')) return 'write_command';
  if (r.includes('run') || r.includes('status') || r.includes('state') || r.includes('open') || r.includes('closed')) {
    return 'color_state';
  }
  return 'value_badge';
}

function convertPlantTemplateToBlueprint(tpl) {
  const graph = tpl?.template && typeof tpl.template === 'object' ? tpl.template : tpl;
  const layers = (graph.layers || [{ id: 'process', name: 'Process Floor' }]).map((l, idx) => ({
    id: l.id || `layer_${idx + 1}`,
    layerKey: l.layerKey || l.id || `floor_${idx + 1}`,
    name: l.name || l.id || `Layer ${idx + 1}`,
    elevationM: Number(l.elevationM) || 0,
    visible: l.visible !== false,
    sortOrder: idx,
  }));
  const nodes = [];
  const bindings = [];
  for (const n of graph.nodes || []) {
    nodes.push({
      nodeId: n.id,
      componentId: n.componentId,
      layerId: n.layer || layers[0].id,
      label: n.label || n.id,
      pos2d: {
        x: Number(n.x) || 100,
        y: Number(n.y) || 100,
        width: Number(n.width) || 120,
        height: Number(n.height) || 90,
        rotation: Number(n.rotation) || 0,
      },
      transform3d: n.position3d
        ? {
          position: [Number(n.position3d.x) || 0, Number(n.position3d.y) || 0, Number(n.position3d.z) || 0],
          rotation: [0, 0, 0],
          scale: [1, 1, 1],
        }
        : { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
    });
    if (n.bindings && typeof n.bindings === 'object' && !Array.isArray(n.bindings)) {
      for (const [roleKey, tagKey] of Object.entries(n.bindings)) {
        if (!roleKey || typeof tagKey !== 'string' || !tagKey.trim()) continue;
        bindings.push({
          nodeId: n.id,
          roleKey,
          tagKey: tagKey.trim(),
          behaviorType: inferBehaviorForRole(roleKey),
          partKey: '',
          config: {},
        });
      }
    }
  }
  const edges = (graph.edges || []).map((e, idx) => ({
    edgeId: e.id || `edge_${idx + 1}`,
    fromNodeId: e.sourceNodeId,
    fromPortKey: e.sourcePortKey || 'outlet',
    toNodeId: e.targetNodeId,
    toPortKey: e.targetPortKey || 'inlet',
    medium: templateMediumToEdgeMedium(e.medium),
  }));
  return {
    name: tpl.name,
    viewMode: tpl.defaultViewMode || 'split',
    isaProfile: tpl.isaProfile || 'isa101_high_perf',
    layers,
    nodes,
    edges,
    bindings,
  };
}

// ---------------------------------------------------------------------------
// Main E2E Suite
// ---------------------------------------------------------------------------

async function run() {
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'ngx-design-studio-v2-e2e-'));
  console.log(`\n=== Design Studio v2 Comprehensive E2E Verification Suite ===`);
  console.log(`Workspace: ${tmpRoot}\n`);

  const openClosers = [];

  try {
    // =========================================================================
    // SUITE 1: Dedicated Design Library DB & 100–200 KB Paired 2D+3D Assets
    // =========================================================================
    console.log('--- 1. Dedicated Design Library DB, Paired 2D+3D Assets, SVG Allowlist XSS & GLB Security ---');

    const libDir = path.join(tmpRoot, 'suite1-lib');
    const designDir = path.join(tmpRoot, 'suite1-design');
    const libMod = createComponentLibraryModule({ dataDir: libDir });
    openClosers.push(() => libMod.close());

    const designMod = createDesignStudioModule({
      dataDir: designDir,
      componentService: libMod.service,
    });
    openClosers.push(() => designMod.close());

    const mainSrv = await startMountedTestServer({ componentLibMod: libMod, designStudioMod: designMod });
    openClosers.push(() => mainSrv.close());

    await test('1.1 Dedicated ngx-components.sqlite boots and all 10 starters have paired 2D SVG + 100-200 KB ULTRA_LIGHT GLB matching starterCatalog PART_* & PORT_*', async () => {
      assert.equal(existsSync(path.join(libDir, 'ngx-components.sqlite')), true, 'ngx-components.sqlite must exist');
      assert.equal(STARTER_COMPONENTS.length, 10, 'Expected 10 starter components');

      for (const starter of STARTER_COMPONENTS) {
        const comp = libMod.service.getComponent(starter.slug);
        assert.equal(comp.id, starter.id);
        assert.equal(comp.has2d, true, `${starter.slug}: must have 2D SVG`);
        assert.equal(comp.has3d, true, `${starter.slug}: must have 3D GLB`);

        // Stream GLB via HTTP and inspect binary + glTF JSON
        const glbRes = await rawHttpRequest({ port: mainSrv.port, rawPath: comp.assets['3d'].url });
        assert.equal(glbRes.status, 200, `${starter.slug}: GLB HTTP GET should return 200`);
        assert.equal(glbRes.headers['content-type'], 'model/gltf-binary');

        const bytes = glbRes.buffer.length;
        assert.ok(
          bytes >= 100 * 1024 && bytes <= 200 * 1024,
          `${starter.slug}: GLB size (${bytes} bytes) must be between 100 KB (102,400) and 200 KB (204,800)`
        );
        assert.equal(comp.assets['3d'].bytes, bytes, `${starter.slug}: DB byte count must match streamed GLB`);

        const inspected = validateAndInspectGlb(glbRes.buffer);
        assert.equal(inspected.valid, true);
        assert.equal(inspected.budgetTier, 'ULTRA_LIGHT', `${starter.slug}: inspected budgetTier must be ULTRA_LIGHT`);
        assert.equal(inspected.recommendedBudgetOk, true, `${starter.slug}: recommendedBudgetOk must be true`);
        assert.ok(inspected.primitiveCount <= 12, `${starter.slug}: primitiveCount (${inspected.primitiveCount}) must be <= 12`);

        const persistedMetrics = comp.metadata?.asset3dMetrics;
        assert.ok(persistedMetrics, `${starter.slug}: metadata.asset3dMetrics must be persisted`);
        assert.equal(persistedMetrics.budgetTier, 'ULTRA_LIGHT');
        assert.equal(persistedMetrics.recommendedBudgetOk, true);
        assert.ok(persistedMetrics.primitiveCount <= 12);

        // Verify GLB PART_* and PORT_* nodes match starterCatalog.mjs
        const gltfJson = extractGlbJson(glbRes.buffer);
        const rawNodeNames = new Set((gltfJson.nodes || []).map((n) => n?.name).filter(Boolean));
        const glbPartNodes = [...rawNodeNames].filter((n) => /^PART_/i.test(n));
        const glbPortNodes = [...rawNodeNames].filter((n) => /^PORT_/i.test(n));

        const expectedTargetNodes = starter.parts.map((p) => p.targetNode).sort();
        assert.deepEqual(
          [...glbPartNodes].sort(),
          expectedTargetNodes,
          `${starter.slug}: GLB PART_* nodes ${JSON.stringify(glbPartNodes)} must match starterCatalog targetNodes ${JSON.stringify(expectedTargetNodes)}`
        );

        const expectedPortKeys = starter.ports.map((p) => p.portKey).sort();
        const glbPortKeys = glbPortNodes.map((n) => normalizeKeyForCompare(n)).sort();
        assert.deepEqual(
          glbPortKeys,
          expectedPortKeys,
          `${starter.slug}: GLB PORT_* normalized keys ${JSON.stringify(glbPortKeys)} must match starterCatalog ports ${JSON.stringify(expectedPortKeys)}`
        );

        // Also check auto-extracted parts/ports from validateAndInspectGlb
        const extractedPartKeys = inspected.extracted.parts.map((p) => p.partKey);
        for (const p of starter.parts) {
          assert.ok(
            extractedPartKeys.includes(p.partKey),
            `${starter.slug}: validateAndInspectGlb must extract partKey "${p.partKey}"`
          );
        }
        const extractedPortKeys = inspected.extracted.ports.map((p) => p.portKey).sort();
        assert.deepEqual(extractedPortKeys, expectedPortKeys);
      }
    });

    await test('1.2 SVG allowlist blocks <script>, <style>, <foreignObject>, <s:script>, <svg/onload=...>, xmlns:x x:href="https://evil.test", <![CDATA[...]]>, and strips stored XSS via metadata.asset3dMetrics', async () => {
      const adversarialSvg = `<?xml version="1.0"?>
<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>
<svg/onload=alert(1) xmlns="http://www.w3.org/2000/svg" xmlns:x="http://www.w3.org/1999/xlink" viewBox="0 0 100 100">
  <script>alert('script-xss')</script>
  <style>rect { fill: url("https://evil.test/css-leak"); }</style>
  <foreignObject width="100" height="100"><div xmlns="http://www.w3.org/1999/xhtml" onload="alert('fo')">evil</div></foreignObject>
  <s:script xmlns:s="http://www.w3.org/2000/svg">alert('ns-script')</s:script>
  <![CDATA[<script>alert('cdata-xss')</script>]]>
  <g id="part-rotor" x:href="https://evil.test" onclick="alert('click')">
    <rect x="10" y="10" width="80" height="80" fill="#334155" x:href="https://evil.test/img.png" />
  </g>
  <circle data-port="inlet" cx="10" cy="50" r="4" />
</svg>`;

      const pureRes = sanitizeAndInspectSvg(adversarialSvg);
      const out = pureRes.sanitizedSvg;

      assert.ok(out.startsWith('<svg'), 'Sanitized SVG must start with <svg');
      assert.equal(/<script/i.test(out), false, 'Must block <script>');
      assert.equal(/<style/i.test(out), false, 'Must block <style>');
      assert.equal(/<foreignobject/i.test(out), false, 'Must block <foreignObject>');
      assert.equal(/<s:script/i.test(out), false, 'Must block namespace-prefixed <s:script>');
      assert.equal(/onload/i.test(out), false, 'Must block slash-separated <svg/onload=...>');
      assert.equal(/onclick/i.test(out), false, 'Must block onclick handler');
      assert.equal(/xmlns:x/i.test(out), false, 'Must block custom xmlns:x declaration');
      assert.equal(/x:href/i.test(out), false, 'Must block x:href attribute');
      assert.equal(/evil\.test/i.test(out), false, 'Must block https://evil.test URI');
      assert.equal(/<!\[CDATA\[/i.test(out), false, 'Must block <![CDATA[...]]>');
      assert.equal(/cdata-xss|ns-script|script-xss/i.test(out), false, 'Must strip payload text inside blocked subtrees');
      assert.ok(out.includes('id="part-rotor"'), 'Safe geometric SVG content should remain intact');

      // Test stored XSS stripping via metadata.asset3dMetrics / asset2dMetrics on POST & PUT /components
      const createRes = await rawHttpRequest({
        port: mainSrv.port,
        method: 'POST',
        rawPath: '/api/component-library/components',
        body: {
          name: 'XSS Metadata Probe Valve',
          slug: 'xss-metadata-probe-valve',
          categorySlug: 'valves-actuators',
          isaRole: 'valve',
          metadata: {
            vendorNote: 'legit-field',
            asset3dMetrics: {
              generator: '<img src=x onerror=alert(1)>',
              budgetTier: 'ULTRA_LIGHT',
            },
            asset2dMetrics: {
              viewBox: '"><script>alert(2)</script>',
            },
          },
        },
      });
      assert.equal(createRes.status, 201);
      assert.equal(createRes.json.component.metadata.vendorNote, 'legit-field');
      assert.equal(
        createRes.json.component.metadata.asset3dMetrics,
        undefined,
        'User-supplied metadata.asset3dMetrics MUST be stripped on POST /components'
      );
      assert.equal(
        createRes.json.component.metadata.asset2dMetrics,
        undefined,
        'User-supplied metadata.asset2dMetrics MUST be stripped on POST /components'
      );

      // Also verify PUT /components/:id strips forged asset3dMetrics
      const updateRes = await rawHttpRequest({
        port: mainSrv.port,
        method: 'PUT',
        rawPath: '/api/component-library/components/xss-metadata-probe-valve',
        body: {
          metadata: {
            vendorNote: 'updated-safe',
            asset3dMetrics: { generator: '<svg/onload=alert(9)>' },
          },
        },
      });
      assert.equal(updateRes.status, 200);
      assert.equal(updateRes.json.component.metadata.vendorNote, 'updated-safe');
      assert.equal(
        updateRes.json.component.metadata.asset3dMetrics,
        undefined,
        'User-supplied metadata.asset3dMetrics MUST be stripped on PUT /components/:id'
      );

      // Upload the adversarial SVG via HTTP and confirm streamed SVG is equally clean
      const svgUpload = await rawHttpRequest({
        port: mainSrv.port,
        method: 'POST',
        rawPath: '/api/component-library/components/xss-metadata-probe-valve/assets',
        body: {
          kind: '2d',
          filename: 'adversarial.svg',
          contentBase64: Buffer.from(adversarialSvg, 'utf8').toString('base64'),
        },
      });
      assert.equal(svgUpload.status, 200);
      const streamedSvg = await rawHttpRequest({ port: mainSrv.port, rawPath: svgUpload.json.asset.url });
      assert.equal(streamedSvg.status, 200);
      assert.equal(/evil\.test|<script|<style|<foreignobject|<s:script|onload|<!\[CDATA\[/i.test(streamedSvg.text), false);
    });

    await test('1.3 External buffers[].uri and images[].uri in GLB uploads are strictly rejected with HTTP 400', async () => {
      const glbExtBuffer = buildValidGlb({
        asset: { version: '2.0' },
        buffers: [{ byteLength: 4, uri: 'https://evil.test/payload.bin' }],
      });
      const resBuf = await rawHttpRequest({
        port: mainSrv.port,
        method: 'POST',
        rawPath: '/api/component-library/components/xss-metadata-probe-valve/assets',
        body: {
          kind: '3d',
          filename: 'ext-buffer.glb',
          contentBase64: glbExtBuffer.toString('base64'),
        },
      });
      assert.equal(resBuf.status, 400, 'External buffers[].uri must return HTTP 400');
      assert.equal(resBuf.json.code, 'INVALID_GLB_EXTERNAL_URI');

      const glbExtImage = buildValidGlb({
        asset: { version: '2.0' },
        buffers: [{ byteLength: 4 }],
        images: [{ uri: 'https://evil.test/tracker.png' }],
      });
      const resImg = await rawHttpRequest({
        port: mainSrv.port,
        method: 'POST',
        rawPath: '/api/component-library/components/xss-metadata-probe-valve/assets',
        body: {
          kind: '3d',
          filename: 'ext-image.glb',
          contentBase64: glbExtImage.toString('base64'),
        },
      });
      assert.equal(resImg.status, 400, 'External images[].uri must return HTTP 400');
      assert.equal(resImg.json.code, 'INVALID_GLB_EXTERNAL_URI');

      const glbRelImage = buildValidGlb({
        asset: { version: '2.0' },
        buffers: [{ byteLength: 4 }],
        images: [{ uri: '../../secret.png' }],
      });
      const resRel = await rawHttpRequest({
        port: mainSrv.port,
        method: 'POST',
        rawPath: '/api/component-library/components/xss-metadata-probe-valve/assets',
        body: {
          kind: '3d',
          filename: 'rel-image.glb',
          contentBase64: glbRelImage.toString('base64'),
        },
      });
      assert.equal(resRel.status, 400, 'Relative images[].uri must return HTTP 400');
      assert.equal(resRel.json.code, 'INVALID_GLB_EXTERNAL_URI');
    });

    // =========================================================================
    // SUITE 2: Dedicated Editable Plant Templates DB & Full Editability
    // =========================================================================
    console.log('\n--- 2. Dedicated Editable Plant Templates DB & Full Editability ---');

    await test('2.1 All 4 starter plant templates exist via GET /templates, load into design-studio with 0 validation errors against real component-library, are 100% editable, and custom template persists in ngx-components.sqlite', async () => {
      const listRes = await rawHttpRequest({ port: mainSrv.port, rawPath: '/api/component-library/templates' });
      assert.equal(listRes.status, 200);
      assert.equal(listRes.json.ok, true);
      const templates = listRes.json.templates || listRes.json.items;
      assert.equal(templates.length, 4, 'Expected 4 starter plant templates');
      assert.equal(STARTER_PLANT_TEMPLATES.length, 4);

      const expectedSlugs = STARTER_PLANT_TEMPLATES.map((t) => t.slug).sort();
      assert.deepEqual(templates.map((t) => t.slug).sort(), expectedSlugs);

      // Verify ALL 4 starter templates load and validate with 0 errors against real component-library
      for (const starterTpl of templates) {
        const checkSceneRes = await rawHttpRequest({
          port: mainSrv.port,
          method: 'POST',
          rawPath: '/api/design-studio/scenes',
          body: { projectId: `proj-tpl-check-${starterTpl.slug}`, name: `Check ${starterTpl.name}` },
        });
        assert.equal(checkSceneRes.status, 201);
        const checkSid = checkSceneRes.json.scene.id;
        const checkBp = convertPlantTemplateToBlueprint(starterTpl);
        const checkApply = await rawHttpRequest({
          port: mainSrv.port,
          method: 'POST',
          rawPath: `/api/design-studio/scenes/${checkSid}/apply-blueprint`,
          body: { mode: 'replace', blueprint: checkBp },
        });
        assert.equal(checkApply.status, 200, `Template ${starterTpl.slug} applyBlueprint failed: ${JSON.stringify(checkApply.json)}`);
        const checkVal = await rawHttpRequest({
          port: mainSrv.port,
          method: 'POST',
          rawPath: `/api/design-studio/scenes/${checkSid}/validate`,
        });
        assert.equal(checkVal.status, 200);
        assert.equal(
          checkVal.json.errors.length,
          0,
          `Starter template "${starterTpl.slug}" must have 0 validation errors against real component-library; got ${JSON.stringify(checkVal.json.errors)}`
        );
      }

      // Load 'water-pumping-station' template via GET /templates/:slug
      const tplRes = await rawHttpRequest({
        port: mainSrv.port,
        rawPath: '/api/component-library/templates/water-pumping-station',
      });
      assert.equal(tplRes.status, 200);
      const tpl = tplRes.json.template;
      assert.equal(tpl.slug, 'water-pumping-station');

      // Create scene in design-studio & apply template blueprint
      const sceneRes = await rawHttpRequest({
        port: mainSrv.port,
        method: 'POST',
        rawPath: '/api/design-studio/scenes',
        body: { projectId: 'proj-tpl-e2e', name: 'Template Editability Scene' },
      });
      assert.equal(sceneRes.status, 201);
      const sceneId = sceneRes.json.scene.id;

      const blueprint = convertPlantTemplateToBlueprint(tpl);
      const applyRes = await rawHttpRequest({
        port: mainSrv.port,
        method: 'POST',
        rawPath: `/api/design-studio/scenes/${sceneId}/apply-blueprint`,
        body: { mode: 'replace', blueprint, comment: 'Load starter template' },
      });
      assert.equal(applyRes.status, 200, `applyBlueprint failed: ${JSON.stringify(applyRes.json)}`);
      assert.equal(applyRes.json.scene.nodes.length, tpl.template.nodes.length);
      assert.equal(applyRes.json.scene.edges.length, tpl.template.edges.length);

      // Validate loaded template scene against REAL component-library catalog!
      const valRes = await rawHttpRequest({
        port: mainSrv.port,
        method: 'POST',
        rawPath: `/api/design-studio/scenes/${sceneId}/validate`,
      });
      assert.equal(valRes.status, 200);
      assert.equal(
        valRes.json.errors.filter((e) => e.code === 'MISSING_COMPONENT').length,
        0,
        `Template must have 0 MISSING_COMPONENT errors; got ${JSON.stringify(valRes.json.errors)}`
      );
      assert.equal(
        valRes.json.errors.length,
        0,
        `Template must have 0 validation errors against real component-library; got ${JSON.stringify(valRes.json.errors)}`
      );
      assert.equal(valRes.json.valid, true);

      // Resolve actual (scene-remapped) breaker and standby pump node IDs
      const loadedNodes = applyRes.json.scene.nodes || [];
      const breakerNode = loadedNodes.find((n) => n.componentId === 'cmp-switchgear-breaker');
      const standbyPumpNode = loadedNodes.find((n) => n.componentId === 'cmp-centrifugal-pump' && /standby|p-102/i.test(String(n.label || '')));
      assert.ok(breakerNode, 'Loaded water-pumping-station template must contain a switchgear breaker');
      assert.ok(standbyPumpNode, 'Loaded water-pumping-station template must contain a standby centrifugal pump');
      const electricalLayer = (applyRes.json.scene.layers || []).find((l) => l.layerKey === 'electrical');

      // Prove 100% editability:
      // (a) Add a new node
      const addNodeRes = await rawHttpRequest({
        port: mainSrv.port,
        method: 'POST',
        rawPath: `/api/design-studio/scenes/${sceneId}/nodes`,
        body: {
          nodeId: 'n-custom-meter',
          componentId: 'cmp-meter-panel',
          layerId: electricalLayer?.id || null,
          label: 'Added Plant Power Meter PM-901',
          pos2d: { x: 820, y: 440, width: 120, height: 120 },
        },
      });
      assert.equal(addNodeRes.status, 201);
      assert.equal(addNodeRes.json.node.nodeId, 'n-custom-meter');

      // (b) Add a new edge connecting existing template breaker -> new meter
      const addEdgeRes = await rawHttpRequest({
        port: mainSrv.port,
        method: 'POST',
        rawPath: `/api/design-studio/scenes/${sceneId}/edges`,
        body: {
          edgeId: 'e-custom-breaker-meter',
          fromNodeId: breakerNode.nodeId,
          fromPortKey: 'feeder_out',
          toNodeId: 'n-custom-meter',
          toPortKey: 'ct_input',
          medium: 'power',
        },
      });
      assert.equal(addEdgeRes.status, 201);
      assert.equal(addEdgeRes.json.edge.edgeId, 'e-custom-breaker-meter');

      // (c) Delete an existing node from the template (standby pump)
      const delNodeRes = await rawHttpRequest({
        port: mainSrv.port,
        method: 'DELETE',
        rawPath: `/api/design-studio/scenes/${sceneId}/nodes/${encodeURIComponent(standbyPumpNode.nodeId)}`,
      });
      assert.equal(delNodeRes.status, 200);
      assert.equal(delNodeRes.json.deleted, true);

      // Fetch edited scene and confirm edits applied cleanly
      const editedSceneRes = await rawHttpRequest({
        port: mainSrv.port,
        rawPath: `/api/design-studio/scenes/${sceneId}`,
      });
      assert.equal(editedSceneRes.status, 200);
      const editedScene = editedSceneRes.json.scene;
      assert.equal(editedScene.nodes.some((n) => n.nodeId === 'n-custom-meter'), true);
      assert.equal(editedScene.nodes.some((n) => n.nodeId === standbyPumpNode.nodeId), false);
      assert.equal(editedScene.edges.some((e) => e.edgeId === 'e-custom-breaker-meter'), true);
      assert.equal(
        editedScene.edges.some((e) => e.fromNodeId === standbyPumpNode.nodeId || e.toNodeId === standbyPumpNode.nodeId),
        false,
        'Edges attached to deleted node must cascade-delete'
      );

      // (d) Save edited scene as a brand new custom template via POST /templates
      const saveTplRes = await rawHttpRequest({
        port: mainSrv.port,
        method: 'POST',
        rawPath: '/api/component-library/templates',
        body: {
          name: 'Custom Water Station V2',
          slug: 'custom-water-station-v2',
          category: 'water-wastewater',
          industry: 'Municipal Water',
          description: 'Edited station with PM-901 power meter and single duty pump.',
          defaultViewMode: editedScene.viewMode,
          isaProfile: editedScene.isaProfile,
          template: {
            canvas: { width: 1000, height: 640, gridSize: 20 },
            layers: editedScene.layers.map((l) => ({ id: l.layerKey || l.id, name: l.name, visible: l.visible })),
            nodes: editedScene.nodes.map((n) => ({
              id: n.nodeId,
              componentId: n.componentId,
              label: n.label,
              x: n.pos2d.x,
              y: n.pos2d.y,
              width: n.pos2d.width,
              height: n.pos2d.height,
              layer: n.layerId || 'process',
            })),
            edges: editedScene.edges.map((e) => ({
              id: e.edgeId,
              sourceNodeId: e.fromNodeId,
              sourcePortKey: e.fromPortKey,
              targetNodeId: e.toNodeId,
              targetPortKey: e.toPortKey,
              medium: e.medium === 'power' ? 'electrical' : e.medium,
            })),
          },
        },
      });
      assert.equal(saveTplRes.status, 201, `POST /templates failed: ${JSON.stringify(saveTplRes.json)}`);
      assert.equal(saveTplRes.json.template.slug, 'custom-water-station-v2');
      assert.equal(saveTplRes.json.template.isStarter, false);

      // Verify persistence directly inside ngx-components.sqlite
      const sqlitePath = path.join(libDir, 'ngx-components.sqlite');
      const inspectDb = new DatabaseSync(sqlitePath, { readOnly: true });
      try {
        const row = inspectDb.prepare(`SELECT id, slug, name, template_json FROM plant_templates WHERE slug = ?`).get('custom-water-station-v2');
        assert.ok(row, 'Custom template must be persisted in ngx-components.sqlite plant_templates table');
        assert.equal(row.name, 'Custom Water Station V2');
        const parsedTpl = JSON.parse(row.template_json);
        assert.equal(parsedTpl.nodes.some((n) => n.id === 'n-custom-meter'), true);
        assert.equal(parsedTpl.nodes.some((n) => n.id === 'n-pump-standby'), false);
        assert.equal(parsedTpl.edges.some((e) => e.id === 'e-custom-breaker-meter'), true);
      } finally {
        inspectDb.close();
      }
    });

    // =========================================================================
    // SUITE 3: Persisted View Modes ('2d' | '3d' | 'split') + Revision Rollback
    // =========================================================================
    console.log('\n--- 3. Persisted View Modes (2D Only / 3D Only / 2D+3D Split) & Revision Rollback ---');

    await test('3.1 PUT /scenes/:id persists viewMode ("2d", "3d", "split") in ngx-designs.sqlite and revision rollback restores viewMode', async () => {
      const createRes = await rawHttpRequest({
        port: mainSrv.port,
        method: 'POST',
        rawPath: '/api/design-studio/scenes',
        body: { projectId: 'proj-viewmode', name: 'ViewMode Persistence Scene' },
      });
      assert.equal(createRes.status, 201);
      const sceneId = createRes.json.scene.id;
      assert.equal(createRes.json.scene.viewMode, 'split', 'Default viewMode should be "split"');

      const sqliteDesignPath = path.join(designDir, 'ngx-designs.sqlite');

      for (const mode of ['2d', '3d', 'split']) {
        const upd = await rawHttpRequest({
          port: mainSrv.port,
          method: 'PUT',
          rawPath: `/api/design-studio/scenes/${sceneId}`,
          body: { viewMode: mode },
        });
        assert.equal(upd.status, 200);
        assert.equal(upd.json.scene.viewMode, mode);

        // Reload via HTTP GET
        const reloaded = await rawHttpRequest({
          port: mainSrv.port,
          rawPath: `/api/design-studio/scenes/${sceneId}`,
        });
        assert.equal(reloaded.status, 200);
        assert.equal(reloaded.json.scene.viewMode, mode);

        // Verify persisted directly in SQLite column design_scenes.view_mode
        const dbCheck = new DatabaseSync(sqliteDesignPath, { readOnly: true });
        try {
          const row = dbCheck.prepare('SELECT view_mode FROM design_scenes WHERE id = ?').get(sceneId);
          assert.equal(row?.view_mode, mode, `SQLite view_mode must equal "${mode}"`);
        } finally {
          dbCheck.close();
        }
      }

      // Revision rollback restores viewMode:
      // Set to '2d' -> save revision -> switch to '3d' -> rollback -> must restore '2d'
      const set2d = await rawHttpRequest({
        port: mainSrv.port,
        method: 'PUT',
        rawPath: `/api/design-studio/scenes/${sceneId}`,
        body: { viewMode: '2d' },
      });
      assert.equal(set2d.status, 200);

      const revRes = await rawHttpRequest({
        port: mainSrv.port,
        method: 'POST',
        rawPath: `/api/design-studio/scenes/${sceneId}/revisions`,
        body: { comment: 'Snapshot in 2D Only mode' },
      });
      assert.equal(revRes.status, 201);
      const savedRevNum = revRes.json.revision.revisionNumber;

      const set3d = await rawHttpRequest({
        port: mainSrv.port,
        method: 'PUT',
        rawPath: `/api/design-studio/scenes/${sceneId}`,
        body: { viewMode: '3d' },
      });
      assert.equal(set3d.status, 200);
      assert.equal(set3d.json.scene.viewMode, '3d');

      const rollbackRes = await rawHttpRequest({
        port: mainSrv.port,
        method: 'POST',
        rawPath: `/api/design-studio/scenes/${sceneId}/revisions/${savedRevNum}/rollback`,
        body: {},
      });
      assert.equal(rollbackRes.status, 200);
      assert.equal(rollbackRes.json.rolledBackTo, savedRevNum);
      assert.equal(rollbackRes.json.scene.viewMode, '2d', 'Revision rollback MUST restore viewMode to "2d"');

      // Double check SQLite after rollback
      const dbAfter = new DatabaseSync(sqliteDesignPath, { readOnly: true });
      try {
        const row = dbAfter.prepare('SELECT view_mode FROM design_scenes WHERE id = ?').get(sceneId);
        assert.equal(row?.view_mode, '2d', 'SQLite view_mode must be restored to "2d" after rollback');
      } finally {
        dbAfter.close();
      }
    });

    // =========================================================================
    // SUITE 4: Unified Scratch-Style Logic Engine & Real-Time 3-Valued OT Safety
    // =========================================================================
    console.log('\n--- 4. Unified Scratch-Style Logic Engine (6 Categories, CRUD, 3-Valued Safety, Alarm Reset, Bounded AST) ---');

    await test('4.1 All 6 Scratch categories (variables, operators, control, events, motion, looks) evaluate via evaluateNodeState & persist via node_logic_rules CRUD', async () => {
      const now = Date.now();
      const liveMap = new Map([
        ['FLOW_IN', { value: 120, quality: 'GOOD', timestampMs: now, unit: 'm3/h' }],
        ['FLOW_OUT', { value: 90, quality: 'GOOD', timestampMs: now, unit: 'm3/h' }],
        ['PMP_RPM', { value: 1450, quality: 'GOOD', timestampMs: now, unit: 'RPM' }],
        ['VLV_POS', { value: 50, quality: 'GOOD', timestampMs: now, unit: '%' }],
        ['TANK_LVL', { value: 75, quality: 'GOOD', timestampMs: now, unit: '%' }],
        ['PMP_FAULT', { value: false, quality: 'GOOD', timestampMs: now }],
        ['PMP_RUN', { value: true, quality: 'GOOD', timestampMs: now }],
      ]);

      const allSixCategoryRules = [
        // 1. variables + 2. operators (binary -, unary abs, scale, clamp, between) + 3. control (branches + operator_control)
        {
          ruleId: 'r-vars-ops-ctrl',
          name: 'Flow Loss Derived Variable & Control',
          category: 'variables',
          triggerEvent: 'on_tag_change',
          sortOrder: 1,
          variables: [
            {
              name: 'flowLoss',
              expr: {
                kind: 'unary',
                op: 'abs',
                arg: {
                  kind: 'binary',
                  op: '-',
                  left: { kind: 'tag', tagKey: 'FLOW_IN' },
                  right: { kind: 'tag', tagKey: 'FLOW_OUT' },
                },
              },
            },
            {
              name: 'scaledLoss',
              expr: {
                kind: 'clamp',
                value: {
                  kind: 'scale',
                  value: { kind: 'var', name: 'flowLoss' },
                  inMin: 0,
                  inMax: 100,
                  outMin: 0,
                  outMax: 10,
                },
                min: 0,
                max: 10,
              },
            },
          ],
          branches: [
            {
              else: false,
              when: {
                kind: 'between',
                value: { kind: 'var', name: 'flowLoss' },
                min: 20,
                max: 50,
              },
              actions: [
                {
                  type: 'operator_control',
                  controlAction: 'stop',
                  label: 'Emergency Stop',
                  tagKey: 'PMP_CMD',
                  confirmRequired: true,
                },
                {
                  type: 'text_display',
                  partKey: 'hud_label',
                  prefix: 'Loss=',
                  suffix: ' m3/h',
                  decimals: 0,
                  valueExpr: { kind: 'var', name: 'flowLoss' },
                },
              ],
            },
            {
              else: true,
              when: null,
              actions: [
                { type: 'color_state', partKey: 'casing', color: '#22c55e' },
              ],
            },
          ],
          actions: [],
        },
        // 4. events + 5. motion (rotate_rpm, rotate_angle, translate, scale, flow_animate)
        {
          ruleId: 'r-events-motion',
          name: 'All Motion Actions',
          category: 'motion',
          triggerEvent: 'on_alarm_trigger',
          sortOrder: 2,
          branches: [],
          actions: [
            { type: 'rotate_rpm', partKey: 'impeller', tagKey: 'PMP_RPM', axis: 'z', maxRpm: 1800 },
            { type: 'rotate_angle', partKey: 'valve_disc', tagKey: 'VLV_POS', axis: 'y', min: 0, max: 100, minDeg: 0, maxDeg: 90 },
            { type: 'translate', partKey: 'actuator_stem', tagKey: 'VLV_POS', axis: 'y', min: 0, max: 100, minOffset: 0, maxOffset: 2 },
            { type: 'scale', partKey: 'pulse_ring', tagKey: 'TANK_LVL', axis: 'all', min: 0, max: 100, minScale: 0.5, maxScale: 1.5 },
            { type: 'flow_animate', partKey: 'pipe_flow', tagKey: 'PMP_RUN', speed: 2.5 },
          ],
        },
        // 6. looks (color_state, liquid_fill, visibility_toggle, value_badge)
        {
          ruleId: 'r-looks',
          name: 'All Looks Actions',
          category: 'looks',
          triggerEvent: 'on_tag_change',
          sortOrder: 3,
          branches: [],
          actions: [
            { type: 'color_state', partKey: 'casing', tagKey: 'PMP_RUN', activeColor: '#22c55e', inactiveColor: '#64748b' },
            { type: 'liquid_fill', partKey: 'liquid_level', tagKey: 'TANK_LVL', min: 0, max: 100 },
            { type: 'visibility_toggle', partKey: 'run_halo', tagKey: 'PMP_RUN' },
            { type: 'value_badge', partKey: 'rpm_badge', tagKey: 'PMP_RPM', label: 'Speed', unit: 'RPM', decimals: 0 },
          ],
        },
        // Explicit categories 'operators', 'control', 'events' validation coverage
        {
          ruleId: 'r-cat-operators',
          name: 'Operators Category Rule',
          category: 'operators',
          triggerEvent: 'on_hover',
          sortOrder: 4,
          branches: [],
          actions: [],
        },
        {
          ruleId: 'r-cat-control',
          name: 'Control Category Rule',
          category: 'control',
          triggerEvent: 'on_click',
          sortOrder: 5,
          branches: [],
          actions: [{ type: 'setpoint', label: 'Speed SP', tagKey: 'PMP_SPEED_SP', min: 0, max: 1800, unit: 'RPM' }],
        },
        {
          ruleId: 'r-cat-events',
          name: 'Events Category Rule',
          category: 'events',
          triggerEvent: 'on_click',
          sortOrder: 6,
          branches: [],
          actions: [],
        },
      ];

      for (const r of allSixCategoryRules) {
        const check = validateLogicRule(r);
        assert.equal(check.ok, true, `Rule ${r.ruleId} must validate cleanly: ${JSON.stringify(check.errors)}`);
      }

      const state = evaluateNodeState({
        node: { nodeId: 'n-pump-logic' },
        logicRules: allSixCategoryRules,
        liveMap,
        isaProfile: 'industrial_color',
        nowMs: now,
      });

      assert.equal(state.qualityState, 'GOOD');
      assert.equal(state.variables.flowLoss, 30);
      assert.equal(state.variables.scaledLoss, 3);
      assert.equal(state.partPatches.hud_label.textDisplay.text, 'Loss=30 m3/h');
      assert.equal(state.partPatches.impeller.rotateRpm.rpm, 1450);
      assert.equal(state.partPatches.valve_disc.rotateAngle.angleDeg, 45);
      assert.equal(state.partPatches.actuator_stem.translate.offset, 1);
      assert.equal(state.partPatches.pulse_ring.scale.factor, 1.25);
      assert.equal(state.partPatches.pipe_flow.flowAnimate.active, true);
      assert.equal(state.partPatches.casing.color, '#22c55e');
      assert.equal(state.partPatches.liquid_level.liquidFill.percent, 75);
      assert.equal(state.partPatches.run_halo.visible, true);
      assert.equal(state.badges.length, 1);
      assert.equal(state.badges[0].formatted, '1450 RPM');
      assert.equal(state.operatorControls.length, 2);

      // Test persisted node_logic_rules CRUD over HTTP
      const scRes = await rawHttpRequest({
        port: mainSrv.port,
        method: 'POST',
        rawPath: '/api/design-studio/scenes',
        body: { projectId: 'proj-rules-crud', name: 'Logic Rules CRUD Scene' },
      });
      const sid = scRes.json.scene.id;
      const nodeRes = await rawHttpRequest({
        port: mainSrv.port,
        method: 'POST',
        rawPath: `/api/design-studio/scenes/${sid}/nodes`,
        body: { nodeId: 'n-pump-crud', componentId: 'cmp-centrifugal-pump', label: 'Pump CRUD' },
      });
      assert.equal(nodeRes.status, 201);

      // POST create rule
      const postRule = await rawHttpRequest({
        port: mainSrv.port,
        method: 'POST',
        rawPath: `/api/design-studio/scenes/${sid}/nodes/n-pump-crud/rules`,
        body: allSixCategoryRules[0],
      });
      assert.equal(postRule.status, 201, `POST rule failed: ${JSON.stringify(postRule.json)}`);
      const ruleId = postRule.json.rule.ruleId;
      assert.equal(ruleId, 'r-vars-ops-ctrl');

      // GET list rules
      const getRules = await rawHttpRequest({
        port: mainSrv.port,
        rawPath: `/api/design-studio/scenes/${sid}/nodes/n-pump-crud/rules`,
      });
      assert.equal(getRules.status, 200);
      assert.equal(getRules.json.rules.length, 1);
      assert.equal(getRules.json.rules[0].name, 'Flow Loss Derived Variable & Control');

      // PUT update rule
      const putRule = await rawHttpRequest({
        port: mainSrv.port,
        method: 'PUT',
        rawPath: `/api/design-studio/scenes/${sid}/nodes/n-pump-crud/rules/${ruleId}`,
        body: { ...allSixCategoryRules[0], name: 'Updated Flow Loss Rule', enabled: false },
      });
      assert.equal(putRule.status, 200);
      assert.equal(putRule.json.rule.name, 'Updated Flow Loss Rule');
      assert.equal(putRule.json.rule.enabled, false);

      // Verify persisted directly in ngx-designs.sqlite node_logic_rules table
      const dDb = new DatabaseSync(path.join(designDir, 'ngx-designs.sqlite'), { readOnly: true });
      try {
        const row = dDb.prepare('SELECT rule_id, name, enabled FROM node_logic_rules WHERE scene_id = ? AND rule_id = ?').get(sid, ruleId);
        assert.ok(row, 'Logic rule must be persisted in node_logic_rules table');
        assert.equal(row.name, 'Updated Flow Loss Rule');
        assert.equal(row.enabled, 0);
      } finally {
        dDb.close();
      }

      // DELETE rule
      const delRule = await rawHttpRequest({
        port: mainSrv.port,
        method: 'DELETE',
        rawPath: `/api/design-studio/scenes/${sid}/nodes/n-pump-crud/rules/${ruleId}`,
      });
      assert.equal(delRule.status, 200);
      assert.equal(delRule.json.deleted, true);

      const getAfterDel = await rawHttpRequest({
        port: mainSrv.port,
        rawPath: `/api/design-studio/scenes/${sid}/nodes/n-pump-crud/rules`,
      });
      assert.equal(getAfterDel.json.rules.length, 0);
    });

    await test('4.2 Strict 3-valued OT safety: BAD quality, STALE (>15s), null, and NaN yield UNKNOWN (never false/0), never fall through to else, and surface qualityState BAD|STALE', async () => {
      const now = 1_700_000_000_000;
      const expr = {
        kind: 'binary',
        op: '>',
        left: { kind: 'tag', tagKey: 'TEMP_PV' },
        right: { kind: 'const', value: 80 },
      };

      const rule = {
        ruleId: 'r-safety-temp',
        name: 'High Temp Interlock',
        category: 'control',
        triggerEvent: 'on_tag_change',
        branches: [
          {
            else: false,
            when: expr,
            actions: [
              { type: 'alarm_blink', partKey: 'status_led', active: true, color: '#ef4444', fallbackColor: '#475569' },
            ],
          },
          {
            else: true,
            when: null,
            actions: [
              { type: 'color_state', partKey: 'status_led', color: '#22c55e' },
            ],
          },
        ],
      };

      const unsafeCases = [
        { label: 'BAD quality', entry: { value: 25, quality: 'BAD', timestampMs: now }, expectedQuality: 'BAD' },
        { label: 'STALE (>15s)', entry: { value: 25, quality: 'GOOD', timestampMs: now - 20_000 }, expectedQuality: 'STALE' },
        { label: 'null value', entry: { value: null, quality: 'GOOD', timestampMs: now }, expectedQuality: 'BAD' },
        { label: 'NaN value', entry: { value: Number.NaN, quality: 'GOOD', timestampMs: now }, expectedQuality: 'BAD' },
      ];

      for (const tc of unsafeCases) {
        const liveMap = { TEMP_PV: tc.entry };

        // Direct AST evaluation MUST return UNKNOWN (never false or 0)
        const astResult = evaluateAst(expr, { liveMap, nowMs: now, staleAfterMs: 15_000 });
        assert.equal(astResult, UNKNOWN, `${tc.label}: evaluateAst MUST return UNKNOWN, got ${String(astResult)}`);

        // Full node evaluation MUST NOT execute `then` OR fall through to `else`!
        const nodeState = evaluateNodeState({
          node: { nodeId: 'n-safety' },
          logicRules: [rule],
          liveMap,
          nowMs: now,
          staleAfterMs: 15_000,
        });

        assert.equal(
          nodeState.qualityState,
          tc.expectedQuality,
          `${tc.label}: qualityState MUST be ${tc.expectedQuality}, got ${nodeState.qualityState}`
        );
        assert.equal(
          nodeState.activeAlarms.length,
          0,
          `${tc.label}: UNKNOWN condition must not falsely trigger alarm branch`
        );
        assert.equal(
          nodeState.partPatches.status_led?.color,
          undefined,
          `${tc.label}: UNKNOWN condition MUST NEVER fall through to else branch (green #22c55e)`
        );
      }
    });

    await test('4.3 alarm_blink clearing emits active:false with explicit fallbackColor (never stuck red)', async () => {
      const now = Date.now();
      const faultBinding = {
        bindingId: 'b-fault',
        roleKey: 'fault',
        tagKey: 'PMP_FAULT',
        partKey: 'status_led',
        behaviorType: 'alarm_blink',
        config: { color: '#ef4444', fallbackColor: '#334155', severity: 'critical', rateHz: 2 },
      };

      // Active fault -> blinking red
      const activeState = evaluateNodeState({
        node: { nodeId: 'n-pump' },
        bindings: [faultBinding],
        liveMap: { PMP_FAULT: { value: true, quality: 'GOOD', timestampMs: now } },
        nowMs: now,
      });
      assert.equal(activeState.partPatches.status_led.alarmBlink.active, true);
      assert.equal(activeState.partPatches.status_led.alarmBlink.color, '#ef4444');
      assert.equal(activeState.activeAlarms.length, 1);

      // Fault cleared -> active: false with explicit fallbackColor '#334155'
      const clearedState = evaluateNodeState({
        node: { nodeId: 'n-pump' },
        bindings: [faultBinding],
        liveMap: { PMP_FAULT: { value: false, quality: 'GOOD', timestampMs: now } },
        nowMs: now,
      });
      assert.equal(clearedState.partPatches.status_led.alarmBlink.active, false);
      assert.equal(clearedState.partPatches.status_led.alarmBlink.color, null);
      assert.equal(clearedState.partPatches.status_led.alarmBlink.fallbackColor, '#334155');
      assert.equal(clearedState.partPatches.status_led.color, '#334155');
      assert.equal(clearedState.activeAlarms.length, 0);
    });

    await test('4.4 Bounded AST strictly rejects depth > 6 and node count > 32 (pure + HTTP 400)', async () => {
      // Build depth 7 AST (> MAX_AST_DEPTH = 6)
      let deepAst = { kind: 'tag', tagKey: 'T1' };
      for (let i = 0; i < MAX_AST_DEPTH; i++) {
        deepAst = { kind: 'unary', op: 'not', arg: deepAst };
      }
      const deepRes = validateAst(deepAst);
      assert.equal(deepRes.ok, false, 'AST with depth 7 must be rejected');
      assert.ok(deepRes.errors.some((e) => e.code === 'AST_DEPTH_EXCEEDED'));

      // Build shallow-but-wide AST with > 32 nodes (> MAX_AST_NODES = 32):
      // Complete binary tree of depth 6 has 2^6 - 1 = 63 nodes (depth 6 <= MAX_AST_DEPTH, nodes 63 > 32!)
      function buildBalancedTree(depth) {
        if (depth <= 1) return { kind: 'const', value: 1 };
        return {
          kind: 'binary',
          op: '+',
          left: buildBalancedTree(depth - 1),
          right: buildBalancedTree(depth - 1),
        };
      }
      const wideAst = buildBalancedTree(6); // depth = 6, nodes = 63 > 32
      const wideRes = validateAst(wideAst);
      assert.equal(wideRes.ok, false, `AST with > ${MAX_AST_NODES} nodes must be rejected`);
      assert.ok(wideRes.errors.some((e) => e.code === 'AST_NODE_LIMIT_EXCEEDED'));

      // Also confirm HTTP POST /rules rejects both with 400
      const scRes = await rawHttpRequest({
        port: mainSrv.port,
        method: 'POST',
        rawPath: '/api/design-studio/scenes',
        body: { projectId: 'proj-ast-cap', name: 'AST Cap Scene' },
      });
      const sid = scRes.json.scene.id;
      await rawHttpRequest({
        port: mainSrv.port,
        method: 'POST',
        rawPath: `/api/design-studio/scenes/${sid}/nodes`,
        body: { nodeId: 'n-ast', componentId: 'cmp-centrifugal-pump' },
      });

      const deepHttp = await rawHttpRequest({
        port: mainSrv.port,
        method: 'POST',
        rawPath: `/api/design-studio/scenes/${sid}/nodes/n-ast/rules`,
        body: {
          name: 'Too Deep Rule',
          category: 'control',
          branches: [{ else: false, when: deepAst, actions: [] }],
        },
      });
      assert.equal(deepHttp.status, 400);
      assert.equal(deepHttp.json.code, 'AST_DEPTH_EXCEEDED');

      const wideHttp = await rawHttpRequest({
        port: mainSrv.port,
        method: 'POST',
        rawPath: `/api/design-studio/scenes/${sid}/nodes/n-ast/rules`,
        body: {
          name: 'Too Wide Rule',
          category: 'control',
          branches: [{ else: false, when: wideAst, actions: [] }],
        },
      });
      assert.equal(wideHttp.status, 400);
      assert.equal(wideHttp.json.code, 'AST_NODE_LIMIT_EXCEEDED');
    });

    // =========================================================================
    // SUITE 5: Two-Phase Server-Authoritative SBO, Cooldown, Read-Only Tag Block & Fail-Closed RBAC
    // =========================================================================
    console.log('\n--- 5. Fail-Closed RBAC (resolveSession + Spoof Immunity), Two-Phase SBO, Cooldown (429) & Read-Only Tag Block (403) ---');

    const secLibDir = path.join(tmpRoot, 'suite5-lib');
    const secDesignDir = path.join(tmpRoot, 'suite5-design');

    let currentMockSession = { authenticated: true, role: 'engineer', actor: 'setup-eng' };

    const secDevices = [{ id: 'dev-plc-1', name: 'Pump PLC 1', protocol: 'modbus-tcp' }];
    const secMappings = [
      {
        id: 'map-cmd-sp',
        deviceId: 'dev-plc-1',
        tag: 'PMP1_SPEED_SP',
        type: 'float32',
        access: 'read-write',
        writeEnabled: true,
        writeMin: 0,
        writeMax: 1800,
        unit: 'RPM',
      },
      {
        id: 'map-ro-pv',
        deviceId: 'dev-plc-1',
        tag: 'PMP1_FLOW_PV',
        type: 'float32',
        access: 'read',
        writeEnabled: false,
        unit: 'm3/h',
      },
    ];
    const secTagBus = createMockTagBus({
      devices: secDevices,
      mappings: secMappings,
      initialValues: { PMP1_SPEED_SP: 1000, PMP1_FLOW_PV: 150 },
    });

    const secLibMod = createComponentLibraryModule({
      dataDir: secLibDir,
      resolveSession: () => currentMockSession,
    });
    openClosers.push(() => secLibMod.close());

    const secDesignMod = createDesignStudioModule({
      dataDir: secDesignDir,
      tagBus: secTagBus,
      componentService: secLibMod.service,
      getProjectComm: () => ({ devices: secDevices, mappings: secMappings }),
      resolveSession: () => currentMockSession,
    });
    openClosers.push(() => secDesignMod.close());

    const secSrv = await startMountedTestServer({ componentLibMod: secLibMod, designStudioMod: secDesignMod });
    openClosers.push(() => secSrv.close());

    // Pre-seed a scene + node + SBO/cooldown binding + read-only tag binding + rule as engineer
    const seedScene = secDesignMod.service.createScene({
      projectId: 'proj-sec',
      name: 'Protected SBO Scene',
    });
    secDesignMod.service.addNode(seedScene.id, {
      nodeId: 'n-sec-pump',
      componentId: 'cmp-centrifugal-pump',
      deviceId: 'dev-plc-1',
      label: 'Protected Pump',
    });
    const sboBinding = secDesignMod.service.upsertBinding(seedScene.id, 'n-sec-pump', {
      bindingId: 'b-sbo-sp',
      roleKey: 'speed_setpoint',
      tagKey: 'PMP1_SPEED_SP',
      partKey: 'impeller',
      behaviorType: 'write_command',
      writeGuard: {
        enabled: true,
        confirmRequired: true,
        min: 100,
        max: 1800,
        cooldownMs: 3000,
      },
    });
    const roBinding = secDesignMod.service.upsertBinding(seedScene.id, 'n-sec-pump', {
      bindingId: 'b-ro-tag',
      roleKey: 'flow_write_attempt',
      tagKey: 'PMP1_FLOW_PV',
      partKey: 'casing',
      behaviorType: 'write_command',
      writeGuard: {
        enabled: true,
        confirmRequired: false,
      },
    });
    const seedRule = secDesignMod.service.upsertLogicRule(seedScene.id, 'n-sec-pump', {
      ruleId: 'r-sec-1',
      name: 'Protected Rule',
      category: 'control',
      branches: [],
      actions: [],
    });

    await test('5.1 Fail-closed RBAC: viewer session + spoofed x-scada-role: admin header fails with 403 on ALL component, template, scene, rule, and write mutations', async () => {
      currentMockSession = { authenticated: true, role: 'viewer', actor: 'viewer-bob' };
      const spoofHeaders = {
        'x-scada-role': 'admin',
        'x-user-role': 'admin',
        'x-ngx-role': 'admin',
        'x-role': 'admin',
      };

      const mutationRequests = [
        // Component Library components
        { label: 'POST /components', method: 'POST', rawPath: '/api/component-library/components', body: { name: 'Spoof Comp', role: 'admin' } },
        { label: 'PUT /components/:id', method: 'PUT', rawPath: '/api/component-library/components/centrifugal-pump', body: { name: 'Hacked', role: 'admin' } },
        { label: 'DELETE /components/:id', method: 'DELETE', rawPath: '/api/component-library/components/centrifugal-pump' },
        // Component Library templates
        { label: 'POST /templates', method: 'POST', rawPath: '/api/component-library/templates', body: { name: 'Spoof Tpl', category: 'water', nodes: [], edges: [], role: 'admin' } },
        { label: 'PUT /templates/:id', method: 'PUT', rawPath: '/api/component-library/templates/water-pumping-station', body: { name: 'Hacked Tpl', role: 'admin' } },
        { label: 'DELETE /templates/:id', method: 'DELETE', rawPath: '/api/component-library/templates/water-pumping-station' },
        // Design Studio scenes
        { label: 'POST /scenes', method: 'POST', rawPath: '/api/design-studio/scenes', body: { projectId: 'proj-sec', name: 'Spoof Scene', role: 'admin' } },
        { label: 'PUT /scenes/:id', method: 'PUT', rawPath: `/api/design-studio/scenes/${seedScene.id}`, body: { name: 'Hacked Scene', role: 'admin' } },
        { label: 'DELETE /scenes/:id', method: 'DELETE', rawPath: `/api/design-studio/scenes/${seedScene.id}` },
        // Design Studio rules
        { label: 'POST /rules', method: 'POST', rawPath: `/api/design-studio/scenes/${seedScene.id}/nodes/n-sec-pump/rules`, body: { name: 'Spoof Rule', category: 'control', role: 'admin' } },
        { label: 'PUT /rules/:ruleId', method: 'PUT', rawPath: `/api/design-studio/scenes/${seedScene.id}/nodes/n-sec-pump/rules/${seedRule.ruleId}`, body: { name: 'Hacked Rule', category: 'control', role: 'admin' } },
        { label: 'DELETE /rules/:ruleId', method: 'DELETE', rawPath: `/api/design-studio/scenes/${seedScene.id}/nodes/n-sec-pump/rules/${seedRule.ruleId}` },
        // Design Studio protected writes
        { label: 'POST /write/select', method: 'POST', rawPath: `/api/design-studio/scenes/${seedScene.id}/write/select`, body: { bindingId: sboBinding.bindingId, value: 1200, role: 'admin' } },
        { label: 'POST /write', method: 'POST', rawPath: `/api/design-studio/scenes/${seedScene.id}/write`, body: { bindingId: sboBinding.bindingId, value: 1200, confirmed: true, role: 'admin' } },
      ];

      for (const reqSpec of mutationRequests) {
        const res = await rawHttpRequest({
          port: secSrv.port,
          method: reqSpec.method,
          rawPath: reqSpec.rawPath,
          headers: spoofHeaders,
          body: reqSpec.body ?? null,
        });
        assert.equal(
          res.status,
          403,
          `${reqSpec.label}: viewer session with spoofed x-scada-role:admin MUST fail with 403, got ${res.status} (${JSON.stringify(res.json)})`
        );
        assert.equal(res.json.code, 'FORBIDDEN', `${reqSpec.label}: expected code FORBIDDEN`);
      }

      assert.equal(secTagBus.writeCalls.length, 0, 'Viewer spoofed write attempts must NEVER reach tagBus.writeTag');

      // Also verify unauthenticated session (resolveSession returns null) fails closed with 401 UNAUTHORIZED
      currentMockSession = null;
      const unauthComp = await rawHttpRequest({
        port: secSrv.port,
        method: 'POST',
        rawPath: '/api/component-library/components',
        headers: spoofHeaders,
        body: { name: 'Unauth Comp' },
      });
      assert.equal(unauthComp.status, 401, `Unauthenticated POST /components must fail closed with 401, got ${unauthComp.status}`);

      const unauthScene = await rawHttpRequest({
        port: secSrv.port,
        method: 'POST',
        rawPath: '/api/design-studio/scenes',
        headers: spoofHeaders,
        body: { projectId: 'proj-sec', name: 'Unauth Scene' },
      });
      assert.equal(unauthScene.status, 401, `Unauthenticated POST /scenes must fail closed with 401, got ${unauthScene.status}`);
    });

    await test('5.2 Operator session: two-phase SBO required -> /write/select -> /write 200 -> token replay 403 -> cooldown 429 -> read-only tag 403', async () => {
      currentMockSession = { authenticated: true, role: 'operator', actor: 'shift-op-alice' };

      // 1. POST /write WITHOUT sboToken on confirmRequired:true binding (even with confirmed:true) -> rejected!
      const noTokenRes = await rawHttpRequest({
        port: secSrv.port,
        method: 'POST',
        rawPath: `/api/design-studio/scenes/${seedScene.id}/write`,
        body: { bindingId: sboBinding.bindingId, value: 1250, confirmed: true },
      });
      assert.equal(noTokenRes.status, 409, `Expected 409 without sboToken, got ${noTokenRes.status}`);
      assert.equal(noTokenRes.json.code, 'SBO_TOKEN_REQUIRED');
      assert.equal(noTokenRes.json.sboRequired, true);
      assert.equal(secTagBus.writeCalls.length, 0, 'Unselected write must not reach tagBus');

      // 2. Phase 1 SELECT: POST /write/select -> returns server-issued sboToken
      const selRes = await rawHttpRequest({
        port: secSrv.port,
        method: 'POST',
        rawPath: `/api/design-studio/scenes/${seedScene.id}/write/select`,
        body: { bindingId: sboBinding.bindingId, value: 1250 },
      });
      assert.equal(selRes.status, 200, `SELECT failed: ${JSON.stringify(selRes.json)}`);
      assert.equal(selRes.json.ok, true);
      assert.ok(typeof selRes.json.sboToken === 'string' && selRes.json.sboToken.length >= 32, 'Must return cryptographic sboToken');
      const token1 = selRes.json.sboToken;

      // 3. Phase 2 OPERATE: POST /write with valid sboToken -> 200 OK
      const opRes = await rawHttpRequest({
        port: secSrv.port,
        method: 'POST',
        rawPath: `/api/design-studio/scenes/${seedScene.id}/write`,
        body: { bindingId: sboBinding.bindingId, value: 1250, sboToken: token1 },
      });
      assert.equal(opRes.status, 200, `OPERATE failed: ${JSON.stringify(opRes.json)}`);
      assert.equal(opRes.json.ok, true);
      assert.equal(opRes.json.sboTokenVerified, true);
      assert.equal(opRes.json.value, 1250);
      assert.equal(secTagBus.writeCalls.length, 1);

      // 4. Replay the exact same sboToken -> rejected (403 INVALID_SBO_TOKEN)
      const replayRes = await rawHttpRequest({
        port: secSrv.port,
        method: 'POST',
        rawPath: `/api/design-studio/scenes/${seedScene.id}/write`,
        body: { bindingId: sboBinding.bindingId, value: 1250, sboToken: token1 },
      });
      assert.equal(replayRes.status, 403, `SBO replay must return 403, got ${replayRes.status}`);
      assert.equal(replayRes.json.code, 'INVALID_SBO_TOKEN');
      assert.equal(secTagBus.writeCalls.length, 1, 'Replayed token must NEVER reach tagBus');

      // 5. Obtain a fresh sboToken and write again INSIDE cooldownMs -> rejected (429 WRITE_COOLDOWN_ACTIVE)
      const sel2Res = await rawHttpRequest({
        port: secSrv.port,
        method: 'POST',
        rawPath: `/api/design-studio/scenes/${seedScene.id}/write/select`,
        body: { bindingId: sboBinding.bindingId, value: 1300 },
      });
      assert.equal(sel2Res.status, 200);
      const token2 = sel2Res.json.sboToken;

      const cooldownRes = await rawHttpRequest({
        port: secSrv.port,
        method: 'POST',
        rawPath: `/api/design-studio/scenes/${seedScene.id}/write`,
        body: { bindingId: sboBinding.bindingId, value: 1300, sboToken: token2 },
      });
      assert.equal(cooldownRes.status, 429, `Write inside cooldownMs must return 429, got ${cooldownRes.status}`);
      assert.equal(cooldownRes.json.code, 'WRITE_COOLDOWN_ACTIVE');
      assert.ok(cooldownRes.json.retryAfterMs > 0, 'retryAfterMs must be positive');
      assert.equal(secTagBus.writeCalls.length, 1, 'Cooldown-blocked write must NEVER reach tagBus');

      // 6. Writing to a read-only tag -> rejected (403 TAG_READ_ONLY)
      const roWriteRes = await rawHttpRequest({
        port: secSrv.port,
        method: 'POST',
        rawPath: `/api/design-studio/scenes/${seedScene.id}/write`,
        body: { bindingId: roBinding.bindingId, value: 999, confirmed: true },
      });
      assert.equal(roWriteRes.status, 403, `Write to read-only tag must return 403, got ${roWriteRes.status}`);
      assert.equal(roWriteRes.json.code, 'TAG_READ_ONLY');

      const roSelectRes = await rawHttpRequest({
        port: secSrv.port,
        method: 'POST',
        rawPath: `/api/design-studio/scenes/${seedScene.id}/write/select`,
        body: { bindingId: roBinding.bindingId, value: 999 },
      });
      assert.equal(roSelectRes.status, 403, `Select on read-only tag must return 403, got ${roSelectRes.status}`);
      assert.equal(roSelectRes.json.code, 'TAG_READ_ONLY');
      assert.equal(secTagBus.writeCalls.length, 1);
    });

    // =========================================================================
    // SUITE 6: ReDoS Immunity & Real Cross-Module plant-orchestrator Integration
    // =========================================================================
    console.log('\n--- 6. ReDoS Immunity & Real Cross-Module plant-orchestrator Integration ---');

    await test('6.1 Pathological pattern /(a+)+$/ completes in < 20ms (zero ReDoS)', async () => {
      const evilTarget = 'a'.repeat(45) + '!';
      const evilTargetLong = 'a'.repeat(120) + '!';

      const t0 = performance.now();
      const res = computeAutoBindings({
        node: { nodeId: 'n-redos', componentId: 'cmp-centrifugal-pump', deviceId: 'dev-1' },
        device: { id: 'dev-1', name: 'Pump 1' },
        mappings: [
          { id: 'm1', deviceId: 'dev-1', tag: evilTarget, type: 'float32', access: 'read' },
          { id: 'm2', deviceId: 'dev-1', tag: evilTargetLong, type: 'float32', access: 'read' },
        ],
        tagContracts: [
          { roleKey: 'evil_role', dataType: 'number', access: 'read', matchPatterns: ['/(a+)+$/'] },
        ],
      });
      const elapsedMs = performance.now() - t0;

      assert.ok(elapsedMs < 20, `ReDoS check failed: pattern /(a+)+$/ took ${elapsedMs.toFixed(2)}ms (limit < 20ms)`);
      assert.ok(Array.isArray(res.bindings));
    });

    await test('6.2 Real plant-orchestrator deterministic planner runs against REAL component-library starter catalog and applies cleanly into REAL design-studio with matching real portKeys and 0 validation errors', async () => {
      const realDevices = [
        { id: 'dev-tk-101', name: 'Raw Water Tank', type: 'Storage Tank', protocol: 'modbus-tcp' },
        { id: 'dev-pmp-101', name: 'Feed Centrifugal Pump', type: 'Centrifugal Pump', protocol: 'modbus-tcp' },
        { id: 'dev-vlv-101', name: 'Discharge Control Valve', type: 'Control Valve', protocol: 'modbus-tcp' },
        { id: 'dev-vfd-101', name: 'Booster VFD Motor Drive', type: 'VFD Motor Drive', protocol: 'modbus-tcp' },
        { id: 'dev-cb-101', name: 'Main Switchgear Circuit Breaker', type: 'Switchgear Circuit Breaker', protocol: 'modbus-tcp' },
        { id: 'dev-pv-101', name: 'Rooftop Solar PV Inverter', type: 'Solar PV Inverter', protocol: 'modbus-tcp' },
      ];

      // Real tags satisfying all required tagContracts of the 6 real starter components
      const realMappings = [
        // Storage Tank (required: level_pct)
        { id: 'm-tk-lvl', deviceId: 'dev-tk-101', tag: 'TK101_LEVEL_PCT', type: 'float32', unit: '%', access: 'read' },
        { id: 'm-tk-lsh', deviceId: 'dev-tk-101', tag: 'TK101_LSH_ALARM', type: 'boolean', unit: '', access: 'read' },
        // Centrifugal Pump (required: run_status)
        { id: 'm-pmp-run', deviceId: 'dev-pmp-101', tag: 'PUMP101_RUN_FB', type: 'boolean', unit: '', access: 'read' },
        { id: 'm-pmp-cmd', deviceId: 'dev-pmp-101', tag: 'PUMP101_START_CMD', type: 'boolean', unit: '', access: 'read-write', writeEnabled: true },
        { id: 'm-pmp-flw', deviceId: 'dev-pmp-101', tag: 'PUMP101_FLOW_M3H', type: 'float32', unit: 'm3/h', access: 'read' },
        // Control Valve (required: position_fb)
        { id: 'm-vlv-pos', deviceId: 'dev-vlv-101', tag: 'VLV101_POS_FB', type: 'float32', unit: '%', access: 'read' },
        { id: 'm-vlv-sp', deviceId: 'dev-vlv-101', tag: 'VLV101_POS_SP', type: 'float32', unit: '%', access: 'read-write', writeEnabled: true, writeMin: 0, writeMax: 100 },
        // VFD Motor (required: speed_hz, run_status)
        { id: 'm-vfd-hz', deviceId: 'dev-vfd-101', tag: 'VFD101_SPEED_HZ', type: 'float32', unit: 'Hz', access: 'read' },
        { id: 'm-vfd-run', deviceId: 'dev-vfd-101', tag: 'VFD101_DRIVE_RUN', type: 'boolean', unit: '', access: 'read' },
        // Switchgear Breaker (required: breaker_closed)
        { id: 'm-cb-cls', deviceId: 'dev-cb-101', tag: 'CB101_CLOSED_STS', type: 'boolean', unit: '', access: 'read' },
        { id: 'm-cb-kw', deviceId: 'dev-cb-101', tag: 'CB101_ACTIVE_POWER_KW', type: 'float32', unit: 'kW', access: 'read' },
        // Solar Inverter (required: ac_power_kw, inverter_status)
        { id: 'm-pv-kw', deviceId: 'dev-pv-101', tag: 'PV101_AC_POWER_KW', type: 'float32', unit: 'kW', access: 'read' },
        { id: 'm-pv-sts', deviceId: 'dev-pv-101', tag: 'PV101_INV_STS', type: 'string', unit: '', access: 'read' },
      ];

      const xModDesignDir = path.join(tmpRoot, 'suite6-design');
      const xModDesign = createDesignStudioModule({
        dataDir: xModDesignDir,
        componentService: libMod.service,
        getProjectComm: () => ({ devices: realDevices, mappings: realMappings }),
        getProjectMeta: (pid) => ({ id: pid, name: 'Cross-Module Real Plant' }),
      });
      openClosers.push(() => xModDesign.close());

      const orchestrator = createOrchestratorService({
        componentService: libMod.service,
        designService: xModDesign.service,
        getProjectComm: () => ({ devices: realDevices, mappings: realMappings }),
        getProjectMeta: (pid) => ({ id: pid, name: 'Cross-Module Real Plant' }),
      });

      // Run deterministic planner against REAL component-library starter catalog
      const plan = await orchestrator.planPlant({
        projectId: 'proj-xmod-real',
        strategy: 'deterministic',
        references: {
          processFlowText: 'Raw Water Tank -> Feed Centrifugal Pump -> Discharge Control Valve',
        },
      });
      assert.equal(plan.ok, true);
      assert.equal(plan.strategyUsed, 'deterministic');
      assert.equal(plan.summary.matchedCount, 6, `Expected all 6 devices matched against real starter catalog; got ${plan.summary.matchedCount}`);
      assert.ok(plan.blueprint.edges.length >= 2, 'Expected at least 2 process edges');

      // Build map of real starter components & their real portKeys
      const realStarterById = new Map();
      for (const s of STARTER_COMPONENTS) {
        realStarterById.set(s.id, libMod.service.getComponent(s.id));
      }

      const plannedNodeById = new Map(plan.blueprint.nodes.map((n) => [n.id, n]));
      for (const node of plan.blueprint.nodes) {
        assert.ok(
          realStarterById.has(node.componentId),
          `Planned node ${node.id} componentId "${node.componentId}" must be a real starter component ID`
        );
      }

      // Verify every edge's fromPort / toPort matches a REAL portKey on the corresponding starter component!
      for (const edge of plan.blueprint.edges) {
        const fromNode = plannedNodeById.get(edge.fromNodeId);
        const toNode = plannedNodeById.get(edge.toNodeId);
        const fromComp = realStarterById.get(fromNode.componentId);
        const toComp = realStarterById.get(toNode.componentId);
        const fromPortKeys = new Set(fromComp.ports.map((p) => p.portKey));
        const toPortKeys = new Set(toComp.ports.map((p) => p.portKey));
        const usedFromPort = edge.fromPortKey || edge.fromPort;
        const usedToPort = edge.toPortKey || edge.toPort;

        assert.ok(
          fromPortKeys.has(usedFromPort),
          `Edge ${edge.id} fromPort "${usedFromPort}" must match real portKey on ${fromComp.slug} (${JSON.stringify([...fromPortKeys])})`
        );
        assert.ok(
          toPortKeys.has(usedToPort),
          `Edge ${edge.id} toPort "${usedToPort}" must match real portKey on ${toComp.slug} (${JSON.stringify([...toPortKeys])})`
        );
      }

      // Apply directly into REAL design-studio via buildAndApply
      const applied = await orchestrator.buildAndApply({
        projectId: 'proj-xmod-real',
        strategy: 'deterministic',
        mode: 'replace',
        role: 'engineer',
        author: 'e2e-verifier',
        references: {
          processFlowText: 'Raw Water Tank -> Feed Centrifugal Pump -> Discharge Control Valve',
        },
      });
      assert.equal(applied.ok, true);
      assert.ok(applied.sceneId);

      // Validate persisted scene inside REAL design-studio against REAL component-library catalog!
      const validation = await xModDesign.service.validateScene(applied.sceneId);
      assert.equal(
        validation.errors.length,
        0,
        `Cross-module applied scene MUST have 0 validation errors; got: ${JSON.stringify(validation.errors, null, 2)}`
      );
      assert.equal(validation.ok, true);
    });

    console.log(`\n=============================================================`);
    console.log(`Design Studio v2 E2E Summary: ${passed} passed, ${failed} failed`);
    console.log(`=============================================================\n`);

    if (failed > 0) {
      for (const f of failures) {
        console.error(`FAILURE DETAIL [${f.name}]:`);
        console.error(f.err);
      }
      process.exitCode = 1;
    }
  } finally {
    for (let i = openClosers.length - 1; i >= 0; i--) {
      try {
        await openClosers[i]();
      } catch {
        // Ignore teardown errors
      }
    }
    try {
      rmSync(tmpRoot, { recursive: true, force: true });
    } catch {
      // Ignore Windows temp lock race
    }
  }
}

run().catch((err) => {
  console.error('\nUnhandled fatal error in verify-design-studio-v2-e2e.mjs:', err);
  process.exit(1);
});
