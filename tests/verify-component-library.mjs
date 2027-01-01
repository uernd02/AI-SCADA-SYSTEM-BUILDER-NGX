// Comprehensive automated verification suite for modules/component-library/.
// Runs completely isolated inside os.tmpdir() with zero external dependencies.

import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';

import {
  MAX_GLB_BYTES,
  validateAndInspectGlb,
  sanitizeAndInspectSvg,
} from '../modules/component-library/domain/validators.mjs';
import { createComponentLibraryModule } from '../modules/component-library/http.mjs';
import { startStandaloneServer } from '../modules/component-library/standalone.mjs';

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    console.error(`  [FAIL] ${name}`);
    console.error(err);
    throw err;
  }
}

/**
 * Construct a spec-compliant glTF 2.0 binary (.glb) buffer with JSON and optional BIN chunk.
 */
function buildValidGlb(gltfObj, binPayload = Buffer.from([0, 0, 0, 0])) {
  const jsonRaw = Buffer.from(JSON.stringify(gltfObj), 'utf8');
  const jsonPadLen = (4 - (jsonRaw.length % 4)) % 4;
  const jsonChunk = Buffer.concat([jsonRaw, Buffer.alloc(jsonPadLen, 0x20)]); // space-padded per glTF 2.0 spec

  const binPadLen = (4 - (binPayload.length % 4)) % 4;
  const binChunk = Buffer.concat([binPayload, Buffer.alloc(binPadLen, 0x00)]);

  const totalLength = 12 + 8 + jsonChunk.length + 8 + binChunk.length;
  const out = Buffer.alloc(totalLength);

  // Header
  out.writeUInt32LE(0x46546c67, 0); // "glTF"
  out.writeUInt32LE(2, 4);          // version 2
  out.writeUInt32LE(totalLength, 8);

  // Chunk 0: JSON
  out.writeUInt32LE(jsonChunk.length, 12);
  out.writeUInt32LE(0x4e4f534a, 16); // "JSON"
  jsonChunk.copy(out, 20);

  // Chunk 1: BIN
  const binHeaderOffset = 20 + jsonChunk.length;
  out.writeUInt32LE(binChunk.length, binHeaderOffset);
  out.writeUInt32LE(0x004e4942, binHeaderOffset + 4); // "BIN\0"
  binChunk.copy(out, binHeaderOffset + 8);

  return out;
}

/**
 * Raw HTTP request helper that does NOT pre-normalize `..` in paths (unlike WHATWG fetch).
 */
function rawHttpRequest({ host = '127.0.0.1', port, method = 'GET', rawPath = '/', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host, port, method, path: rawPath, headers }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const buffer = Buffer.concat(chunks);
        const text = buffer.toString('utf8');
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          // Non-JSON response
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
    if (body !== null && body !== undefined) {
      req.write(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
    }
    req.end();
  });
}

async function run() {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'ngx-component-lib-test-'));
  console.log(`\nRunning Component Library Verification Suite in ${tempRoot}\n`);

  const inUseIds = new Set();
  let serverInstance = null;

  try {
    // 1. Starter catalog seeded once & stays deleted across restarts
    await test('Starter catalog seeds 10 ISA-101 components once & deleted starter never returns on restart', async () => {
      const dataDir = path.join(tempRoot, 'seed-test');
      const mod1 = createComponentLibraryModule({ dataDir });
      try {
        assert.equal(mod1.seedResult.seeded, true);
        assert.equal(mod1.seedResult.count, 10);

        const health1 = mod1.service.health();
        assert.equal(health1.componentCount, 10);
        assert.equal(health1.categoryCount, 7);

        // Verify all 10 expected starter slugs exist with 2D SVG assets on disk
        const expectedSlugs = [
          'centrifugal-pump',
          'storage-tank',
          'control-valve',
          'vfd-motor',
          'switchgear-breaker',
          'transformer-unit',
          'solar-inverter',
          'hvac-chiller',
          'process-sensor',
          'meter-panel',
        ];
        for (const slug of expectedSlugs) {
          const cmp = mod1.service.getComponent(slug);
          assert.equal(cmp.slug, slug);
          assert.equal(cmp.has2d, true, `Starter ${slug} should have 2D SVG asset`);
          assert.equal(cmp.has3d, true, `Starter ${slug} should have 3D GLB asset`);
          assert.ok(cmp.ports.length >= 2, `Starter ${slug} should have ports`);
          assert.ok(cmp.parts.length >= 3, `Starter ${slug} should have animatable parts`);
          assert.ok(cmp.tagContracts.length >= 4, `Starter ${slug} should have UDT tag contracts`);
          assert.ok(
            mod1.assetStore.existsBlob('2d', cmp.assets['2d'].sha256, 'svg'),
            `Starter ${slug} SVG blob must exist on disk`
          );
          assert.ok(
            mod1.assetStore.existsBlob('3d', cmp.assets['3d'].sha256, 'glb'),
            `Starter ${slug} GLB blob must exist on disk`
          );
          assert.ok(
            cmp.assets['3d'].bytes >= 110 * 1024 && cmp.assets['3d'].bytes <= 200 * 1024,
            `Starter ${slug} GLB (${cmp.assets['3d'].bytes} bytes) must fit 110-200 KB lightweight industrial budget`
          );
          const m3d = cmp.metadata?.asset3dMetrics;
          assert.ok(m3d, `Starter ${slug} should persist metadata.asset3dMetrics`);
          assert.equal(m3d.budgetTier, 'ULTRA_LIGHT', `Starter ${slug} GLB must be ULTRA_LIGHT`);
          assert.equal(m3d.recommendedBudgetOk, true, `Starter ${slug} GLB must pass recommended budget`);
          assert.ok(m3d.primitiveCount <= 12, `Starter ${slug} GLB primitives <= 12`);
          assert.ok(m3d.triangleEstimate <= 10000, `Starter ${slug} GLB triangles <= 10000`);
        }

        // Delete one starter component
        const deleted = await mod1.service.deleteComponent('meter-panel');
        assert.equal(deleted.deleted, true);
        assert.equal(mod1.service.health().componentCount, 9);
      } finally {
        mod1.close();
      }

      // Re-open on the exact same dataDir: deleted starter MUST NOT come back
      const mod2 = createComponentLibraryModule({ dataDir });
      try {
        assert.equal(mod2.seedResult.seeded, false);
        assert.equal(mod2.seedResult.reason, 'already-seeded');
        assert.equal(mod2.service.health().componentCount, 9);
        assert.throws(() => mod2.service.getComponent('meter-panel'), (err) => err?.status === 404);
      } finally {
        mod2.close();
      }

      // Simulate legacy pre-GLB database backfill (starter-catalog-v1 present, starter-catalog-glb-v2 absent, asset_3d_sha256 NULL)
      const mod3 = createComponentLibraryModule({ dataDir });
      try {
        mod3.db.db.prepare(`UPDATE components SET asset_3d_sha256 = NULL, asset_3d_filename = NULL, asset_3d_bytes = NULL WHERE is_starter = 1`).run();
        mod3.db.db.prepare(`DELETE FROM seed_state WHERE seed_key = 'starter-catalog-glb-v2'`).run();
      } finally {
        mod3.close();
      }

      const mod4 = createComponentLibraryModule({ dataDir });
      try {
        assert.equal(mod4.seedResult.seeded, false);
        assert.equal(mod4.seedResult.glbBackfill?.backfilled, true);
        assert.equal(mod4.seedResult.glbBackfill?.count, 9, 'Backfill must only populate existing 9 starters (never resurrect deleted meter-panel)');
        assert.equal(mod4.service.health().componentCount, 9);
        const pumpAfterBackfill = mod4.service.getComponent('centrifugal-pump');
        assert.equal(pumpAfterBackfill.has3d, true);
        assert.equal(pumpAfterBackfill.metadata?.asset3dMetrics?.budgetTier, 'ULTRA_LIGHT');
      } finally {
        mod4.close();
      }

      // Re-opening again must be an idempotent no-op
      const mod5 = createComponentLibraryModule({ dataDir });
      try {
        assert.equal(mod5.seedResult.glbBackfill?.backfilled, false);
        assert.equal(mod5.seedResult.glbBackfill?.reason, 'already-backfilled');
      } finally {
        mod5.close();
      }
    });

    // Boot standalone server on ephemeral port for HTTP + E2E tests
    const serverDataDir = path.join(tempRoot, 'server-test');
    serverInstance = await startStandaloneServer({
      port: 0,
      host: '127.0.0.1',
      dataDir: serverDataDir,
      checkComponentUsage: (componentId) => {
        if (inUseIds.has(componentId)) {
          return [{ projectId: 'proj-plant-1', screenId: 'scr-main', instanceId: 'inst-42' }];
        }
        return [];
      },
    });
    const { port, module: libMod } = serverInstance;

    // 2. Standalone server boots on ephemeral port & health endpoints return 200
    await test('Standalone server boots on ephemeral port and GET /health & /api/component-library/health return 200 running', async () => {
      assert.ok(port > 0, 'Ephemeral port should be assigned');

      const res1 = await rawHttpRequest({ port, rawPath: '/health' });
      assert.equal(res1.status, 200);
      assert.equal(res1.json.ok, true);
      assert.equal(res1.json.status, 'running');
      assert.equal(res1.json.module, 'component-library');
      assert.equal(res1.json.version, '1.0.0');
      assert.equal(res1.json.db, 'ok');
      assert.equal(res1.json.componentCount, 10);
      assert.equal(res1.json.categoryCount, 7);

      // Mounted path compatibility check
      const res2 = await rawHttpRequest({ port, rawPath: '/api/component-library/health' });
      assert.equal(res2.status, 200);
      assert.equal(res2.json.ok, true);
      assert.equal(res2.json.status, 'running');

      const catRes = await rawHttpRequest({ port, rawPath: '/api/component-library/categories' });
      assert.equal(catRes.status, 200);
      assert.equal(catRes.json.categories.length, 7);
    });

    // 3. FTS5 Agent search relevance
    await test('FTS5 Agent search returns top-ranked relevant components for pump, tank, vfd, solar, and category filter', async () => {
      const queries = [
        { q: 'pump', expectedTop: 'centrifugal-pump' },
        { q: 'tank', expectedTop: 'storage-tank' },
        { q: 'vfd', expectedTop: 'vfd-motor' },
        { q: 'solar', expectedTop: 'solar-inverter' },
      ];

      for (const { q, expectedTop } of queries) {
        const res = await rawHttpRequest({ port, rawPath: `/search?q=${encodeURIComponent(q)}` });
        assert.equal(res.status, 200);
        assert.equal(res.json.ok, true);
        assert.ok(res.json.items.length >= 1, `Expected results for query "${q}"`);
        assert.equal(
          res.json.items[0].slug,
          expectedTop,
          `Expected "${expectedTop}" to rank #1 for "${q}", got "${res.json.items[0].slug}"`
        );
      }

      // Category filter
      const elecRes = await rawHttpRequest({ port, rawPath: '/search?category=electrical-power' });
      assert.equal(elecRes.status, 200);
      assert.equal(elecRes.json.total, 2);
      const elecSlugs = elecRes.json.items.map((c) => c.slug).sort();
      assert.deepEqual(elecSlugs, ['switchgear-breaker', 'transformer-unit']);

      // has2d / has3d filters: all 10 starters ship with BOTH 2D SVG and realistic <= 200 KB 3D GLB assets
      const has3dAll = await rawHttpRequest({ port, rawPath: '/search?has3d=true' });
      assert.equal(has3dAll.status, 200);
      assert.equal(has3dAll.json.total, 10);

      for (const item of has3dAll.json.items) {
        assert.equal(item.has3d, true, `${item.slug} must have 3D GLB`);
        assert.ok(item.assets?.['3d']?.url, `${item.slug} must expose 3D asset URL`);
        const glbStream = await rawHttpRequest({ port, rawPath: item.assets['3d'].url });
        assert.equal(glbStream.status, 200, `Streaming 3D GLB for ${item.slug} must return HTTP 200`);
        assert.equal(glbStream.headers['content-type'], 'model/gltf-binary');
        assert.ok(
          glbStream.buffer.length >= 110 * 1024 && glbStream.buffer.length <= 200 * 1024,
          `${item.slug} streamed GLB (${glbStream.buffer.length} bytes) must fit 110-200 KB budget`
        );
        const inspected = validateAndInspectGlb(glbStream.buffer);
        assert.equal(inspected.valid, true);
        assert.equal(inspected.recommendedBudgetOk, true);
        assert.equal(inspected.budgetTier, 'ULTRA_LIGHT');
        assert.ok(inspected.primitiveCount <= 12);
        assert.ok(inspected.triangleEstimate <= 10000);
      }

      const has2dAll = await rawHttpRequest({ port, rawPath: '/search?has2d=true' });
      assert.equal(has2dAll.status, 200);
      assert.equal(has2dAll.json.total, 10);
    });

    // 4. Valid .glb binary construction + upload + automatic PART_* & PORT_* extraction + asset streaming
    await test('Valid .glb upload validates binary, auto-extracts PART_* & PORT_* nodes, and streams with immutable caching', async () => {
      // Create a fresh custom component
      const createRes = await rawHttpRequest({
        port,
        method: 'POST',
        rawPath: '/components',
        headers: { 'Content-Type': 'application/json' },
        body: {
          name: 'High Pressure Booster Pump',
          slug: 'hp-booster-pump',
          categorySlug: 'rotating-equipment',
          isaRole: 'pump',
          description: 'Custom 3D booster pump for verification testing.',
          keywords: ['booster', 'high-pressure', '3d'],
        },
      });
      assert.equal(createRes.status, 201);
      const compId = createRes.json.component.id;

      const glbBuffer = buildValidGlb({
        asset: { version: '2.0', generator: 'NGX-Test-GLB' },
        scene: 0,
        scenes: [{ nodes: [0, 1, 2, 3, 4] }],
        nodes: [
          { name: 'PART_Impeller', translation: [0, 0.5, 0] },
          { name: 'PART_StatusLed', translation: [0.4, 0.8, 0.2] },
          { name: 'RotorShaft', translation: [0, 0.5, -0.3] },
          { name: 'PORT_Suction', translation: [-1.2, 0.5, 0] },
          { name: 'PORT_Discharge', translation: [0, 1.4, 0] },
        ],
        accessors: [
          { count: 900, componentType: 5123, type: 'SCALAR' },
          { count: 300, componentType: 5126, type: 'VEC3' },
        ],
        meshes: [{ name: 'PumpMesh', primitives: [{ indices: 0, attributes: { POSITION: 1 }, mode: 4 }] }],
        materials: [{ name: 'SteelPBR' }],
      });

      const uploadRes = await rawHttpRequest({
        port,
        method: 'POST',
        rawPath: `/components/${compId}/assets`,
        headers: { 'Content-Type': 'application/json' },
        body: {
          kind: '3d',
          filename: 'hp-booster-pump.glb',
          contentBase64: glbBuffer.toString('base64'),
          autoExtract: true,
        },
      });
      assert.equal(uploadRes.status, 200);
      assert.equal(uploadRes.json.ok, true);
      assert.equal(uploadRes.json.component.has3d, true);

      // Verify 3D GLB performance telemetry persisted in metadata.asset3dMetrics
      const metrics3d = uploadRes.json.component.metadata?.asset3dMetrics;
      assert.ok(metrics3d, 'component.metadata.asset3dMetrics must be persisted on GLB upload');
      assert.equal(metrics3d.nodeCount, 5);
      assert.equal(metrics3d.meshCount, 1);
      assert.equal(metrics3d.primitiveCount, 1);
      assert.equal(metrics3d.materialCount, 1);
      assert.equal(metrics3d.triangleEstimate, 300);
      assert.equal(metrics3d.performanceTier, 'LIGHT');

      // Pure unit check on MEDIUM and HEAVY performanceTier thresholds
      const mediumGlb = buildValidGlb({
        asset: { version: '2.0' },
        accessors: [{ count: 45000, componentType: 5125, type: 'SCALAR' }],
        meshes: [{ name: 'MedMesh', primitives: [{ indices: 0, mode: 4 }] }],
      });
      const medInspect = validateAndInspectGlb(mediumGlb);
      assert.equal(medInspect.triangleEstimate, 15000);
      assert.equal(medInspect.performanceTier, 'MEDIUM');

      const heavyGlb = buildValidGlb({
        asset: { version: '2.0' },
        accessors: [{ count: 180000, componentType: 5125, type: 'SCALAR' }],
        meshes: [{ name: 'HeavyMesh', primitives: [{ indices: 0, mode: 4 }] }],
      });
      const heavyInspect = validateAndInspectGlb(heavyGlb);
      assert.equal(heavyInspect.triangleEstimate, 60000);
      assert.equal(heavyInspect.performanceTier, 'HEAVY');

      // Verify extracted parts & ports
      const partKeys = uploadRes.json.extracted.parts.map((p) => p.partKey).sort();
      assert.deepEqual(partKeys, ['impeller', 'rotor_shaft', 'status_led']);
      const impellerPart = uploadRes.json.extracted.parts.find((p) => p.partKey === 'impeller');
      assert.equal(impellerPart.animationType, 'rotate');
      assert.equal(impellerPart.targetNode, 'PART_Impeller');

      const portKeys = uploadRes.json.extracted.ports.map((p) => p.portKey).sort();
      assert.deepEqual(portKeys, ['discharge', 'suction']);
      const suctionPort = uploadRes.json.extracted.ports.find((p) => p.portKey === 'suction');
      assert.equal(suctionPort.direction, 'in');
      assert.equal(suctionPort.medium, 'fluid');
      assert.deepEqual(suctionPort.position3d, [-1.2, 0.5, 0]);

      // Verify persisted on component
      assert.equal(uploadRes.json.component.parts.length, 3);
      assert.equal(uploadRes.json.component.ports.length, 2);

      // Fetch binary asset via HTTP & check headers + ETag 304
      const sha = uploadRes.json.asset.sha256;
      const getAssetRes = await rawHttpRequest({ port, rawPath: `/assets/3d/${sha}` });
      assert.equal(getAssetRes.status, 200);
      assert.equal(getAssetRes.headers['content-type'], 'model/gltf-binary');
      assert.equal(getAssetRes.headers['etag'], `"${sha}"`);
      assert.equal(getAssetRes.headers['cache-control'], 'public, max-age=31536000, immutable');
      assert.equal(getAssetRes.headers['x-content-type-options'], 'nosniff');
      assert.equal(Buffer.compare(getAssetRes.buffer, glbBuffer), 0);

      const notModifiedRes = await rawHttpRequest({
        port,
        rawPath: `/assets/3d/${sha}`,
        headers: { 'If-None-Match': `"${sha}"` },
      });
      assert.equal(notModifiedRes.status, 304);
    });

    // 5. Malformed .glb rejected (400)
    await test('Malformed or oversized .glb uploads are strictly rejected with 400', async () => {
      // 5a. Wrong magic bytes
      const badMagic = Buffer.from('NOT_A_GLB_FILE_AT_ALL_1234567890');
      const resMagic = await rawHttpRequest({
        port,
        method: 'POST',
        rawPath: '/components/centrifugal-pump/assets',
        headers: { 'Content-Type': 'application/json' },
        body: { kind: '3d', filename: 'fake.glb', contentBase64: badMagic.toString('base64') },
      });
      assert.equal(resMagic.status, 400);
      assert.equal(resMagic.json.code, 'INVALID_GLB_MAGIC');

      // 5b. Wrong glTF version (1)
      const wrongVer = buildValidGlb({ asset: { version: '2.0' } });
      wrongVer.writeUInt32LE(1, 4);
      const resVer = await rawHttpRequest({
        port,
        method: 'POST',
        rawPath: '/components/centrifugal-pump/assets',
        headers: { 'Content-Type': 'application/json' },
        body: { kind: '3d', filename: 'v1.glb', contentBase64: wrongVer.toString('base64') },
      });
      assert.equal(resVer.status, 400);
      assert.equal(resVer.json.code, 'INVALID_GLB_VERSION');

      // 5c. Length mismatch
      const badLen = buildValidGlb({ asset: { version: '2.0' } });
      badLen.writeUInt32LE(badLen.length + 100, 8);
      const resLen = await rawHttpRequest({
        port,
        method: 'POST',
        rawPath: '/components/centrifugal-pump/assets',
        headers: { 'Content-Type': 'application/json' },
        body: { kind: '3d', filename: 'trunc.glb', contentBase64: badLen.toString('base64') },
      });
      assert.equal(resLen.status, 400);
      assert.equal(resLen.json.code, 'INVALID_GLB_LENGTH');

      // 5d. Corrupt JSON chunk
      const badJsonBuf = Buffer.alloc(28);
      badJsonBuf.writeUInt32LE(0x46546c67, 0);
      badJsonBuf.writeUInt32LE(2, 4);
      badJsonBuf.writeUInt32LE(28, 8);
      badJsonBuf.writeUInt32LE(8, 12);
      badJsonBuf.writeUInt32LE(0x4e4f534a, 16);
      badJsonBuf.write('{broken!', 20, 'utf8');
      const resJson = await rawHttpRequest({
        port,
        method: 'POST',
        rawPath: '/components/centrifugal-pump/assets',
        headers: { 'Content-Type': 'application/json' },
        body: { kind: '3d', filename: 'corrupt.glb', contentBase64: badJsonBuf.toString('base64') },
      });
      assert.equal(resJson.status, 400);
      assert.equal(resJson.json.code, 'INVALID_GLB_JSON');

      // 5e. Oversized (>25MB) rejected by domain validator
      const oversized = Buffer.alloc(MAX_GLB_BYTES + 4);
      assert.throws(
        () => validateAndInspectGlb(oversized),
        (err) => err?.status === 400 && err?.code === 'ASSET_TOO_LARGE'
      );
    });

    // 6. .svg upload with XSS payloads gets strictly sanitized + extracts parts/ports + serves with CSP
    await test('SVG upload strips XSS payloads (<script>, onload=, javascript:, foreignObject, external hrefs) and extracts parts/ports', async () => {
      const maliciousSvg = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE svg [ <!ENTITY xxe "boom"> ]>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 120 120" onload="alert('xss-root')">
  <script>alert(1)</script>
  <scr<script>ipt>alert('nested')</script>
  <foreignObject width="100" height="100"><body onload="alert(2)">hack</body></foreignObject>
  <iframe src="https://evil.example/frame"></iframe>
  <object data="data:text/html,<script>alert(3)</script>"></object>
  <embed src="javascript:alert(4)"/>
  <g id="part-rotor" onclick="alert(5)" onmouseover="steal()">
    <circle cx="60" cy="60" r="24" fill="#334155"/>
  </g>
  <a href="javascript:alert(6)" xlink:href="https://evil.example/phish">
    <rect id="part-status-led" x="10" y="10" width="12" height="12" fill="#22c55e" style="background:url(https://evil.example/a.png); fill:#22c55e"/>
  </a>
  <image href="https://evil.example/tracker.png" x="0" y="0" width="10" height="10"/>
  <circle data-port="inlet" data-port-dir="in" data-port-medium="fluid" cx="8" cy="60" r="5"/>
  <circle data-port="outlet" data-port-dir="out" data-port-medium="fluid" cx="112" cy="60" r="5"/>
</svg>`;

      const uploadRes = await rawHttpRequest({
        port,
        method: 'POST',
        rawPath: '/components/hp-booster-pump/assets',
        headers: { 'Content-Type': 'application/json' },
        body: {
          kind: '2d',
          filename: 'xss-test.svg',
          contentBase64: Buffer.from(maliciousSvg, 'utf8').toString('base64'),
          autoExtract: true,
        },
      });
      assert.equal(uploadRes.status, 200);
      assert.equal(uploadRes.json.ok, true);

      const sha = uploadRes.json.asset.sha256;
      const getSvgRes = await rawHttpRequest({ port, rawPath: `/assets/2d/${sha}` });
      assert.equal(getSvgRes.status, 200);
      assert.equal(getSvgRes.headers['content-type'], 'image/svg+xml; charset=utf-8');
      assert.equal(getSvgRes.headers['x-content-type-options'], 'nosniff');
      assert.equal(getSvgRes.headers['content-security-policy'], "default-src 'none'; style-src 'unsafe-inline'");

      const servedSvg = getSvgRes.text;
      assert.ok(servedSvg.startsWith('<svg'), 'Sanitized output must start with <svg');
      assert.equal(/<script/i.test(servedSvg), false, 'No <script> tag may remain');
      assert.equal(/<foreignobject/i.test(servedSvg), false, 'No <foreignObject> tag may remain');
      assert.equal(/<iframe/i.test(servedSvg), false, 'No <iframe> tag may remain');
      assert.equal(/<object/i.test(servedSvg), false, 'No <object> tag may remain');
      assert.equal(/<embed/i.test(servedSvg), false, 'No <embed> tag may remain');
      assert.equal(/\bon[a-z]+\s*=/i.test(servedSvg), false, 'No on*= event handlers may remain');
      assert.equal(/javascript:/i.test(servedSvg), false, 'No javascript: URI may remain');
      assert.equal(/data:text\/html/i.test(servedSvg), false, 'No data:text/html URI may remain');
      assert.equal(/https:\/\/evil\.example/i.test(servedSvg), false, 'No external https:// hrefs may remain');

      // Safe elements & extracted parts/ports preserved
      assert.ok(servedSvg.includes('id="part-rotor"'));
      assert.ok(servedSvg.includes('data-port="inlet"'));
      const svgExtractedPartKeys = uploadRes.json.extracted.parts.map((p) => p.partKey).sort();
      assert.deepEqual(svgExtractedPartKeys, ['rotor', 'status_led']);
      const svgExtractedPortKeys = uploadRes.json.extracted.ports.map((p) => p.portKey).sort();
      assert.deepEqual(svgExtractedPortKeys, ['inlet', 'outlet']);

      // Verify 2D/3D part merge: status_led has BOTH targetNode (from GLB) and svgElementId (from SVG)
      const mergedStatusLed = uploadRes.json.component.parts.find((p) => p.partKey === 'status_led');
      assert.equal(mergedStatusLed.targetNode, 'PART_StatusLed');
      assert.equal(mergedStatusLed.svgElementId, 'part-status-led');

      // Verify asset2dMetrics & preserved asset3dMetrics inside metadata
      const metrics2d = uploadRes.json.component.metadata?.asset2dMetrics;
      assert.ok(metrics2d, 'component.metadata.asset2dMetrics must be persisted on SVG upload');
      assert.equal(metrics2d.viewBox, '0 0 120 120');
      assert.equal(metrics2d.partCount, 2);
      assert.equal(metrics2d.portCount, 2);
      assert.equal(metrics2d.isa101Ready, true);
      assert.equal(uploadRes.json.component.metadata?.asset3dMetrics?.performanceTier, 'LIGHT');

      // Pure unit check: non-svg rejected
      assert.throws(() => sanitizeAndInspectSvg('<div>not svg</div>'), (err) => err?.status === 400);
    });

    // 7. Path traversal on /assets/3d/../../secret rejected (400)
    await test('Path traversal and invalid SHA-256 on /assets/* are strictly rejected with 400', async () => {
      const traversalPaths = [
        '/assets/3d/../../secret',
        '/api/component-library/assets/3d/../../secret',
        '/assets/3d/%2e%2e/%2e%2e/secret',
        '/assets/3d/not-a-valid-sha256',
        '/assets/invalidkind/' + 'a'.repeat(64),
      ];

      for (const rawPath of traversalPaths) {
        const res = await rawHttpRequest({ port, rawPath });
        assert.equal(res.status, 400, `Expected 400 for "${rawPath}", got ${res.status}`);
        assert.equal(res.json.ok, false);
      }
    });

    // 8. RBAC viewer role guard
    await test('RBAC guard blocks viewer role on POST/PUT/DELETE with 403 FORBIDDEN while allowing GET', async () => {
      const getRes = await rawHttpRequest({
        port,
        rawPath: '/components',
        headers: { 'x-scada-role': 'viewer' },
      });
      assert.equal(getRes.status, 200);

      const postRes = await rawHttpRequest({
        port,
        method: 'POST',
        rawPath: '/components',
        headers: { 'Content-Type': 'application/json', 'x-scada-role': 'viewer' },
        body: { name: 'Forbidden Tank' },
      });
      assert.equal(postRes.status, 403);
      assert.equal(postRes.json.code, 'FORBIDDEN');

      const putRes = await rawHttpRequest({
        port,
        method: 'PUT',
        rawPath: '/components/centrifugal-pump',
        headers: { 'Content-Type': 'application/json', 'x-scada-role': 'viewer' },
        body: { name: 'Renamed' },
      });
      assert.equal(putRes.status, 403);

      const delRes = await rawHttpRequest({
        port,
        method: 'DELETE',
        rawPath: '/components/centrifugal-pump',
        headers: { 'x-scada-role': 'viewer' },
      });
      assert.equal(delRes.status, 403);
    });

    // 9. Usage guard (409 COMPONENT_IN_USE) + deduplicated refcounting + orphan disk cleanup on delete
    await test('Usage guard returns 409 COMPONENT_IN_USE and unreferenced delete removes DB rows, FTS5 entry, and orphaned disk blobs', async () => {
      const booster = libMod.service.getComponent('hp-booster-pump');
      const glbSha = booster.assets['3d'].sha256;
      const svgSha = booster.assets['2d'].sha256;
      const glbPath = libMod.assetStore.resolveBlobPath('3d', glbSha, 'glb');
      const svgPath = libMod.assetStore.resolveBlobPath('2d', svgSha, 'svg');
      assert.equal(existsSync(glbPath), true);
      assert.equal(existsSync(svgPath), true);

      // Check GET /components/:id/usage while unused
      const usageUnusedRes = await rawHttpRequest({
        port,
        rawPath: `/components/${booster.id}/usage`,
      });
      assert.equal(usageUnusedRes.status, 200);
      assert.equal(usageUnusedRes.json.ok, true);
      assert.equal(usageUnusedRes.json.componentId, booster.id);
      assert.equal(usageUnusedRes.json.slug, booster.slug);
      assert.equal(usageUnusedRes.json.inUse, false);
      assert.equal(usageUnusedRes.json.referenceCount, 0);
      assert.deepEqual(usageUnusedRes.json.references, []);

      // Mark component as in-use -> GET /api/component-library/components/:id/usage reports inUse=true & DELETE returns 409 COMPONENT_IN_USE
      inUseIds.add(booster.id);
      const usageInUseRes = await rawHttpRequest({
        port,
        rawPath: `/api/component-library/components/${booster.slug}/usage`,
      });
      assert.equal(usageInUseRes.status, 200);
      assert.equal(usageInUseRes.json.ok, true);
      assert.equal(usageInUseRes.json.componentId, booster.id);
      assert.equal(usageInUseRes.json.inUse, true);
      assert.equal(usageInUseRes.json.referenceCount, 1);
      assert.equal(usageInUseRes.json.references[0].projectId, 'proj-plant-1');

      // Unknown component usage must return 404
      const usageMissingRes = await rawHttpRequest({
        port,
        rawPath: '/components/does-not-exist-xyz/usage',
      });
      assert.equal(usageMissingRes.status, 404);

      const blockedRes = await rawHttpRequest({
        port,
        method: 'DELETE',
        rawPath: `/components/${booster.id}`,
      });
      assert.equal(blockedRes.status, 409);
      assert.equal(blockedRes.json.code, 'COMPONENT_IN_USE');
      assert.ok(Array.isArray(blockedRes.json.references) && blockedRes.json.references.length === 1);
      assert.equal(existsSync(glbPath), true, 'Disk blob must still exist after blocked delete');

      // Create a second component sharing the exact same GLB (tests SHA-256 deduplication + refcount = 2)
      const sharedGlbBuf = libMod.assetStore.readBlob('3d', glbSha, 'glb').buffer;
      const cloneComp = libMod.service.createComponent({
        name: 'Booster Pump Clone',
        slug: 'hp-booster-clone',
        categorySlug: 'rotating-equipment',
        isaRole: 'pump',
      });
      const cloneUpload = libMod.service.uploadComponentAsset(cloneComp.id, {
        kind: '3d',
        filename: 'shared.glb',
        contentBase64: sharedGlbBuf.toString('base64'),
      });
      assert.equal(cloneUpload.asset.sha256, glbSha);
      assert.equal(cloneUpload.asset.deduplicated, true);

      // Unmark in-use & delete first component: its unique SVG should be unlinked, shared GLB must stay!
      inUseIds.delete(booster.id);
      const del1Res = await rawHttpRequest({
        port,
        method: 'DELETE',
        rawPath: `/components/${booster.id}`,
      });
      assert.equal(del1Res.status, 200);
      assert.equal(del1Res.json.deleted, true);
      assert.equal(existsSync(svgPath), false, 'Orphaned SVG blob must be removed from disk');
      assert.equal(existsSync(glbPath), true, 'Shared GLB blob must remain on disk while ref_count > 0');

      // Verify FTS5 no longer returns deleted component
      const ftsCheck = libMod.service.searchComponents({ q: 'hp-booster-pump' });
      assert.equal(ftsCheck.items.some((c) => c.id === booster.id), false);

      // Delete second component: now shared GLB refcount drops to 0 and MUST be unlinked from disk!
      const del2Res = await rawHttpRequest({
        port,
        method: 'DELETE',
        rawPath: `/components/${cloneComp.id}`,
      });
      assert.equal(del2Res.status, 200);
      assert.equal(existsSync(glbPath), false, 'Last-referenced GLB blob must be removed from disk on delete');
    });

    // 10. MCP tools end-to-end verification
    await test('MCP tools (component_search, component_get, component_list_categories, component_register, component_upload_asset, component_delete) execute cleanly', async () => {
      const toolsByName = new Map(libMod.mcpTools.map((t) => [t.name, t]));
      for (const expected of [
        'component_search',
        'component_get',
        'component_list_categories',
        'component_register',
        'component_upload_asset',
        'component_delete',
      ]) {
        const tool = toolsByName.get(expected);
        assert.ok(tool, `MCP tool "${expected}" must be exported`);
        assert.equal(typeof tool.description, 'string');
        assert.equal(typeof tool.inputSchema, 'object');
        assert.equal(typeof tool.execute, 'function');
      }

      const searchOut = await toolsByName.get('component_search').execute({ q: 'chiller', limit: 5 });
      assert.equal(searchOut.ok, true);
      assert.equal(searchOut.items[0].slug, 'hvac-chiller');

      const getOut = await toolsByName.get('component_get').execute({ idOrSlug: 'vfd-motor' });
      assert.equal(getOut.ok, true);
      assert.equal(getOut.component.slug, 'vfd-motor');
      assert.ok(getOut.component.tagContracts.some((t) => t.role === 'speed_hz'));

      const catOut = await toolsByName.get('component_list_categories').execute();
      assert.equal(catOut.ok, true);
      assert.equal(catOut.categories.length, 7);

      const regOut = await toolsByName.get('component_register').execute({
        name: 'MCP Test Flow Valve',
        categorySlug: 'valves-actuators',
        isaRole: 'valve',
        keywords: ['mcp', 'flow-valve'],
      });
      assert.equal(regOut.ok, true);
      const mcpCompId = regOut.component.id;

      const svgUploadOut = await toolsByName.get('component_upload_asset').execute({
        idOrSlug: mcpCompId,
        kind: '2d',
        filename: 'mcp-valve.svg',
        contentBase64: Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle id="part-valve-disc" cx="32" cy="32" r="14"/><circle data-port="in" cx="4" cy="32" r="3"/></svg>',
          'utf8'
        ).toString('base64'),
      });
      assert.equal(svgUploadOut.ok, true);
      assert.equal(svgUploadOut.component.has2d, true);

      const delOut = await toolsByName.get('component_delete').execute({ idOrSlug: mcpCompId });
      assert.equal(delOut.ok, true);
      assert.equal(delOut.deleted, true);
    });

    console.log(`\nALL ${passed} VERIFICATION TESTS PASSED!\n`);
  } finally {
    if (serverInstance) {
      await serverInstance.close();
    }
    try {
      rmSync(tempRoot, { recursive: true, force: true });
    } catch {
      // Ignore Windows temp handle cleanup race.
    }
  }
}

run().catch((err) => {
  console.error('\nComponent Library verification FAILED:', err?.message || err);
  process.exit(1);
});
