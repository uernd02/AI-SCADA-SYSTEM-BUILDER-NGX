// End-to-End Verification Suite: Standalone 3D Digital Twin Portability & Zero-node_modules Boot.
// Proves that an exported runnable SCADA .ZIP containing 2D SVG + 3D GLB scenes runs on an isolated
// "other PC" directory outside the repository with ZERO node_modules, ZERO builder DB access,
// ZERO 404s across the entire recursive browser ESM import graph (including Three.js, geometry3d,
// walk3d, and walk3d.css), clean procedural fallback for unbundled 3D pointers, and strict path safety.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
} from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createComponentLibraryModule } from '../modules/component-library/http.mjs';
import { generateStarterGlb } from '../modules/component-library/domain/glbGenerator.mjs';
import { createDesignStudioModule } from '../modules/design-studio/http.mjs';
import { createFeatureBuilderService } from '../modules/feature-builder/service.mjs';
import { createRuntimeDb } from '../modules/_core/runtimeDb.mjs';
import { createFeatureProjectStore } from '../modules/_core/featureProjectStore.mjs';
import {
  buildRunnableProjectZip,
  unregisterRuntimeDesignServices,
} from '../modules/_core/exportRuntimeZip.mjs';
import { extractZipBuffer, listZipEntries } from '../modules/_core/zipBuilder.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const DEFAULT_ADMIN_USER = 'admin';
const DEFAULT_ADMIN_PASS = 'NGXAdmin@123';

const EXPECTED_WALK3D_FILES = [
  'index.js',
  'adapters/threeViewportWalkAdapter.js',
  'application/walkController3D.js',
  'domain/walkCollision3D.js',
  'domain/walkRaycast3D.js',
  'domain/walkSpawn3D.js',
  'presentation/walkControlsUi.js',
  'presentation/walk3d.css',
];

const EXPECTED_GEOMETRY3D_FILES = [
  'automation3d.js',
  'equipment3d.js',
  'instruments.js',
  'plant-models.js',
  'plant-oil.js',
  'plantCampus3d.js',
  'pump.js',
];

const EXPECTED_THREE_FILES = [
  'three.core.min.js',
  'three.module.min.js',
  'GLTFLoader.js',
  'TransformControls.js',
  'BufferGeometryUtils.js',
  'addons/controls/OrbitControls.js',
  'addons/environments/RoomEnvironment.js',
  'addons/renderers/CSS2DRenderer.js',
];

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed++;
    console.error(`  [FAIL] ${name}`);
    console.error(err);
    throw err;
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
  });
}

async function waitForHealth(url, timeoutMs = 30000, getLogs = () => '') {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {
      // Server still booting
    }
    await sleep(150);
  }
  throw new Error(`Server at ${url} did not become healthy within ${timeoutMs}ms.\n${getLogs()}`);
}

async function stopChild(child) {
  if (!child || child.exitCode !== null || child.killed) return;
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {}
      resolve();
    }, 5000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      child.kill('SIGINT');
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

function extractCookiePairs(headers) {
  const raw = typeof headers.getSetCookie === 'function'
    ? headers.getSetCookie()
    : [headers.get('set-cookie')].filter(Boolean);
  return raw
    .map((line) => String(line || '').split(';')[0].trim())
    .filter((pair) => pair.includes('='));
}

function rawHttpRequest({ host = '127.0.0.1', port, method = 'GET', rawPath = '/', headers = {} }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host, port, method, path: rawPath, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buffer = Buffer.concat(chunks);
        resolve({
          status: res.statusCode,
          headers: res.headers,
          buffer,
          text: buffer.toString('utf8'),
        });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

/**
 * Strip JS single-line and block comments while preserving single-quoted, double-quoted,
 * and template string literals so import/URL regexes never match commented-out code.
 */
function stripJsCommentsPreserveStrings(source) {
  const out = [];
  const len = source.length;
  let i = 0;
  let state = 'code'; // 'code' | 'sq' | 'dq' | 'tpl' | 'line' | 'block'

  while (i < len) {
    const ch = source[i];
    const next = i + 1 < len ? source[i + 1] : '';

    if (state === 'code') {
      if (ch === '/' && next === '/') {
        state = 'line';
        out.push('  ');
        i += 2;
        continue;
      }
      if (ch === '/' && next === '*') {
        state = 'block';
        out.push('  ');
        i += 2;
        continue;
      }
      if (ch === "'") {
        state = 'sq';
      } else if (ch === '"') {
        state = 'dq';
      } else if (ch === '`') {
        state = 'tpl';
      }
      out.push(ch);
      i += 1;
    } else if (state === 'line') {
      if (ch === '\n' || ch === '\r') {
        state = 'code';
        out.push(ch);
      } else {
        out.push(' ');
      }
      i += 1;
    } else if (state === 'block') {
      if (ch === '*' && next === '/') {
        state = 'code';
        out.push('  ');
        i += 2;
      } else {
        out.push(ch === '\n' ? '\n' : ' ');
        i += 1;
      }
    } else if (state === 'sq') {
      out.push(ch);
      if (ch === '\\' && i + 1 < len) {
        out.push(next);
        i += 2;
      } else {
        if (ch === "'") state = 'code';
        i += 1;
      }
    } else if (state === 'dq') {
      out.push(ch);
      if (ch === '\\' && i + 1 < len) {
        out.push(next);
        i += 2;
      } else {
        if (ch === '"') state = 'code';
        i += 1;
      }
    } else if (state === 'tpl') {
      out.push(ch);
      if (ch === '\\' && i + 1 < len) {
        out.push(next);
        i += 2;
      } else {
        if (ch === '`') state = 'code';
        i += 1;
      }
    }
  }
  return out.join('');
}

/**
 * Extract all static ESM imports/re-exports, dynamic string-literal imports,
 * and `new URL('...', import.meta.url)` asset references from a JS module.
 */
function extractModuleDependencies(jsSource) {
  const clean = stripJsCommentsPreserveStrings(jsSource);
  const specs = new Set();

  // 1. Static import ... from 'spec' and export ... from 'spec' (handles minified ESM without spaces)
  const fromRe = /(?:^|[;\n}])\s*(?:import|export)(?:\s+|(?=[{*]))[^;'"`]*?from\s*['"]([^'"]+)['"]/g;
  let m;
  while ((m = fromRe.exec(clean)) !== null) {
    specs.add(m[1]);
  }

  // 2. Side-effect import 'spec'
  const sideEffectRe = /(?:^|[;\n])\s*import\s*['"]([^'"]+)['"]/g;
  while ((m = sideEffectRe.exec(clean)) !== null) {
    specs.add(m[1]);
  }

  // 3. Dynamic import('spec') with string literal
  const dynImportRe = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  while ((m = dynImportRe.exec(clean)) !== null) {
    specs.add(m[1]);
  }

  // 4. new URL('...', import.meta.url)
  const metaUrlRe = /\bnew\s+URL\s*\(\s*['"]([^'"]+)['"]\s*,\s*import\.meta\.url\s*\)/g;
  while ((m = metaUrlRe.exec(clean)) !== null) {
    specs.add(m[1]);
  }

  return [...specs];
}

/**
 * Resolve a browser ESM specifier against the page's `<script type="importmap">`
 * and the importing module's pathname.
 */
function resolveBrowserSpecifier(specifier, importerPathname, importMapImports, origin = 'http://127.0.0.1') {
  const spec = String(specifier || '').trim();
  if (!spec) return null;

  // Relative or root-relative URL
  if (spec.startsWith('./') || spec.startsWith('../') || spec.startsWith('/')) {
    const resolved = new URL(spec, `${origin}${importerPathname}`);
    return resolved.pathname;
  }

  // Exact match in importmap
  if (Object.prototype.hasOwnProperty.call(importMapImports, spec)) {
    const mapped = importMapImports[spec];
    return new URL(mapped, origin).pathname;
  }

  // Prefix match in importmap (longest prefix ending with '/' wins)
  const prefixKeys = Object.keys(importMapImports)
    .filter((k) => k.endsWith('/'))
    .sort((a, b) => b.length - a.length);
  for (const prefix of prefixKeys) {
    if (spec.startsWith(prefix)) {
      const rest = spec.slice(prefix.length);
      const mapped = importMapImports[prefix] + rest;
      return new URL(mapped, origin).pathname;
    }
  }

  throw new Error(
    `Unresolvable bare ESM specifier "${spec}" imported from "${importerPathname}" (not found in importmap).`
  );
}

function makeSimpleSvg(title, partId) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" width="120" height="120">
  <title>${title}</title>
  <g id="${partId}" data-part="body">
    <rect x="16" y="24" width="88" height="72" rx="8" fill="#5c6c7c" stroke="#22303c" stroke-width="3"/>
    <circle id="PART_StatusLed" cx="92" cy="36" r="6" fill="#22c55e"/>
  </g>
  <circle id="PORT_inlet" cx="16" cy="60" r="4" fill="#0ea5e9"/>
  <circle id="PORT_outlet" cx="104" cy="60" r="4" fill="#0ea5e9"/>
</svg>`;
}

function findBlobFileOnDisk(assetDir, kind, sha256) {
  const dir = path.join(assetDir, kind);
  if (!existsSync(dir)) return null;
  const entries = readdirSync(dir);
  for (const name of entries) {
    if (name.toLowerCase().startsWith(sha256.toLowerCase())) {
      return path.join(dir, name);
    }
  }
  // Also check 2-char sharded subdirectories if content-addressed store uses prefix shards
  const shardDir = path.join(dir, sha256.slice(0, 2).toLowerCase());
  if (existsSync(shardDir)) {
    for (const name of readdirSync(shardDir)) {
      if (name.toLowerCase().startsWith(sha256.toLowerCase())) {
        return path.join(shardDir, name);
      }
    }
  }
  return null;
}

async function main() {
  console.log('\n======================================================================');
  console.log('  Standalone 3D Portability & Zero-node_modules Verification Suite');
  console.log('======================================================================\n');

  // Ensure the global fallback registry is NOT populated for ROOT so we prove clean DI only
  unregisterRuntimeDesignServices(ROOT);

  const builderWorkDir = mkdtempSync(path.join(os.tmpdir(), 'ngx-3d-portability-builder-'));
  const isolatedPcDir = mkdtempSync(path.join(os.tmpdir(), 'ngx-3d-portability-other-pc-'));
  const autoEnableExtractDir = mkdtempSync(path.join(os.tmpdir(), 'ngx-3d-portability-auto-'));
  const disabledExtractDir = mkdtempSync(path.join(os.tmpdir(), 'ngx-3d-portability-disabled-'));

  let componentLibrary = null;
  let designStudio = null;
  let runtimeDb = null;
  let runtimeProc = null;

  try {
    const projectId = 'proj-3d-portability-01';
    const projectMeta = {
      id: projectId,
      name: 'Portable 3D Pump Station',
      type: 'scada',
      designMode: 'modular',
    };
    const commConfig = {
      version: 1,
      devices: [
        {
          id: 'dev-plc-01',
          name: 'Main Station PLC',
          protocol: 'modbus-tcp',
          host: '192.168.50.10',
          port: 502,
          unitId: 1,
        },
      ],
      mappings: [
        { id: 'map-1', tag: 'PUMP_101.RUN', deviceId: 'dev-plc-01', type: 'bool', access: 'read-write', writeEnabled: true },
        { id: 'map-2', tag: 'TANK_201.LEVEL', deviceId: 'dev-plc-01', type: 'float32', unit: '%', access: 'read' },
        { id: 'map-3', tag: 'VALVE_301.POS', deviceId: 'dev-plc-01', type: 'float32', unit: '%', access: 'read-write', writeEnabled: true },
      ],
    };

    const clDataDir = path.join(builderWorkDir, 'cl-data');
    const dsDataDir = path.join(builderWorkDir, 'ds-data');
    const fbDataDir = path.join(builderWorkDir, 'fb-data');

    let featureProjectStore = null;
    let featureBuilder = null;
    let pumpComp = null;
    let tankComp = null;
    let brokenGlbComp = null;
    let scene = null;

    await test('1. Isolated workspace with clean DI (ComponentLibrary + DesignStudio + FeatureBuilder, zero registerRuntimeDesignServices)', async () => {
      componentLibrary = createComponentLibraryModule({ dataDir: clDataDir });
      runtimeDb = createRuntimeDb({ dataDir: fbDataDir });
      featureProjectStore = createFeatureProjectStore({ runtimeDb });
      designStudio = createDesignStudioModule({
        dataDir: dsDataDir,
        componentService: componentLibrary.service,
        getProjectComm: () => commConfig,
        getProjectMeta: () => projectMeta,
        getProjectFeatureConfig: (pid) => featureProjectStore.getProjectFeatureConfig(pid)?.config,
      });
      featureBuilder = createFeatureBuilderService({
        runtimeDb,
        featureProjectStore,
        getProjectComm: () => commConfig,
        getProjectMeta: () => projectMeta,
        designStudioService: designStudio.service,
        componentLibraryService: componentLibrary.service,
        modulesDir: path.join(ROOT, 'modules'),
      });

      assert.ok(componentLibrary.service, 'componentLibrary.service initialized');
      assert.ok(designStudio.service, 'designStudio.service initialized');
      assert.ok(featureBuilder, 'featureBuilder initialized');
    });

    await test('2. Build realistic 2D+3D scene with paired SVG+GLB starter components + broken/missing 3D pointer component', async () => {
      const pumpGlb = generateStarterGlb('centrifugal-pump');
      const tankGlb = generateStarterGlb('storage-tank');
      const valveGlb = generateStarterGlb('control-valve');
      assert.ok(pumpGlb && pumpGlb.length > 1000, 'Generated real centrifugal-pump CAD GLB');
      assert.ok(tankGlb && tankGlb.length > 1000, 'Generated real storage-tank CAD GLB');
      assert.ok(valveGlb && valveGlb.length > 1000, 'Generated real control-valve CAD GLB');

      // Paired 2D SVG + 3D GLB starter components (`cmp-centrifugal-pump`, `cmp-storage-tank`)
      pumpComp = componentLibrary.service.createComponent({
        id: 'cmp-centrifugal-pump',
        slug: 'cmp-centrifugal-pump',
        name: 'Centrifugal Pump P-101',
        categorySlug: 'rotating-equipment',
        isaRole: 'pump',
        description: 'Paired 2D SVG + 3D GLB centrifugal pump',
        svg: makeSimpleSvg('Centrifugal Pump', 'PART_PumpBody'),
      });
      pumpComp = componentLibrary.service.uploadComponentAsset(pumpComp.id, {
        kind: '3d',
        filename: 'centrifugal-pump.glb',
        contentBase64: Buffer.from(pumpGlb).toString('base64'),
      }).component;

      tankComp = componentLibrary.service.createComponent({
        id: 'cmp-storage-tank',
        slug: 'cmp-storage-tank',
        name: 'Storage Tank T-201',
        categorySlug: 'vessels-tanks',
        isaRole: 'tank',
        description: 'Paired 2D SVG + 3D GLB storage tank',
        svg: makeSimpleSvg('Storage Tank', 'PART_TankVessel'),
      });
      tankComp = componentLibrary.service.uploadComponentAsset(tankComp.id, {
        kind: '3d',
        filename: 'storage-tank.glb',
        contentBase64: Buffer.from(tankGlb).toString('base64'),
      }).component;

      // Component with a broken/missing 3D binary pointer on disk (keeps valid 2D SVG + v6 procedural metadata)
      brokenGlbComp = componentLibrary.service.createComponent({
        id: 'cmp-broken-3d-valve',
        slug: 'cmp-broken-3d-valve',
        name: 'Control Valve V-301 (Missing GLB Fallback)',
        categorySlug: 'valves-actuators',
        isaRole: 'valve',
        description: 'Component whose 3D GLB blob was lost on builder disk',
        metadata: { v6: { kind: 'valve', variant: 1, scale: [1, 1, 1] } },
        svg: makeSimpleSvg('Control Valve', 'PART_ValveBody'),
      });
      brokenGlbComp = componentLibrary.service.uploadComponentAsset(brokenGlbComp.id, {
        kind: '3d',
        filename: 'missing-control-valve.glb',
        contentBase64: Buffer.from(valveGlb).toString('base64'),
      }).component;

      assert.ok(pumpComp.assets['2d']?.sha256 && pumpComp.assets['3d']?.sha256, 'Pump has paired 2D + 3D assets');
      assert.ok(tankComp.assets['2d']?.sha256 && tankComp.assets['3d']?.sha256, 'Tank has paired 2D + 3D assets');
      assert.ok(brokenGlbComp.assets['3d']?.mountedUrl?.startsWith('/api/component-library/'), 'Broken component initially has builder mountedUrl');

      // Delete ONLY the broken component's 3D .glb blob from disk so the DB still has a dangling 3D pointer
      const brokenGlbSha = brokenGlbComp.assets['3d'].sha256;
      const assetDir = path.join(clDataDir, 'component-assets');
      const brokenDiskPath = findBlobFileOnDisk(assetDir, '3d', brokenGlbSha);
      assert.ok(brokenDiskPath && existsSync(brokenDiskPath), `Expected 3D blob on disk before simulating loss (${brokenGlbSha})`);
      unlinkSync(brokenDiskPath);
      assert.equal(existsSync(brokenDiskPath), false, 'Simulated missing 3D binary blob on builder disk');

      // Build realistic project scene referencing all 3 components
      scene = designStudio.service.createScene({
        projectId,
        name: 'Main Booster Station 3D',
        isaProfile: 'isa101_high_perf',
        viewMode: 'split',
      });

      designStudio.service.addNode(scene.id, {
        nodeId: 'node-pump-101',
        componentId: pumpComp.id,
        deviceId: 'dev-plc-01',
        label: 'P-101',
        pos2d: { x: 120, y: 200, w: 120, h: 120, rotDeg: 0 },
        transform3d: { pos: [-4, 0, 0], rot: [0, 0, 0], scale: [1, 1, 1] },
      });
      designStudio.service.addNode(scene.id, {
        nodeId: 'node-tank-201',
        componentId: tankComp.id,
        deviceId: 'dev-plc-01',
        label: 'T-201',
        pos2d: { x: 420, y: 180, w: 140, h: 140, rotDeg: 0 },
        transform3d: { pos: [4, 0, 0], rot: [0, 0, 0], scale: [1, 1, 1] },
      });
      designStudio.service.addNode(scene.id, {
        nodeId: 'node-valve-301',
        componentId: brokenGlbComp.id,
        deviceId: 'dev-plc-01',
        label: 'V-301',
        pos2d: { x: 270, y: 200, w: 100, h: 100, rotDeg: 0 },
        transform3d: { pos: [0, 0, 0], rot: [0, 0, 0], scale: [1, 1, 1] },
      });

      designStudio.service.addEdge(scene.id, {
        edgeId: 'edge-pump-to-valve',
        fromNodeId: 'node-pump-101',
        fromPortKey: 'outlet',
        toNodeId: 'node-valve-301',
        toPortKey: 'inlet',
        medium: 'fluid',
      });
      designStudio.service.addEdge(scene.id, {
        edgeId: 'edge-valve-to-tank',
        fromNodeId: 'node-valve-301',
        fromPortKey: 'outlet',
        toNodeId: 'node-tank-201',
        toPortKey: 'inlet',
        medium: 'fluid',
      });

      designStudio.service.upsertBinding(scene.id, 'node-pump-101', {
        roleKey: 'run_status',
        tagKey: 'PUMP_101.RUN',
        behaviorType: 'color_state',
      });
      designStudio.service.upsertBinding(scene.id, 'node-tank-201', {
        roleKey: 'level',
        tagKey: 'TANK_201.LEVEL',
        behaviorType: 'liquid_fill',
      });
    });

    await test('3. Export auto-enables design-studio when featureConfig did NOT explicitly enable it', async () => {
      const autoExport = await buildRunnableProjectZip({
        projectRoot: ROOT,
        project: projectMeta,
        commConfig,
        featureConfig: {
          modules: {
            'real-time-overview': true,
          },
        },
        exportMode: 'standard',
        includeCatalog: false,
        designStudioService: designStudio.service,
        componentLibraryService: componentLibrary.service,
      });

      assert.equal(autoExport.manifest.hasDesignScene, true, 'Auto-enable export bundled design scene');
      assert.ok(
        autoExport.manifest.enabledModules.includes('design-studio'),
        'design-studio must auto-enable when a populated scene exists and caller did not explicitly disable it'
      );

      extractZipBuffer(autoExport.zipBuffer, autoEnableExtractDir);
      const projJson = JSON.parse(readFileSync(path.join(autoEnableExtractDir, 'project.json'), 'utf8'));
      assert.equal(projJson.featureConfig.modules['design-studio'], true);
      assert.equal(projJson.featureConfig.designStudio.enabled, true);
      assert.equal(projJson.featureConfig.designStudio.viewMode, 'both');
      assert.ok(existsSync(path.join(autoEnableExtractDir, 'data', 'design-scene.json')));
      assert.ok(existsSync(path.join(autoEnableExtractDir, 'public', 'design-runtime', 'walk3d', 'index.js')));
    });

    await test('4. Export respects explicit disable when featureConfig.modules["design-studio"] === false', async () => {
      const disabledExport = await buildRunnableProjectZip({
        projectRoot: ROOT,
        project: projectMeta,
        commConfig,
        featureConfig: {
          modules: {
            'real-time-overview': true,
            'design-studio': false,
          },
        },
        exportMode: 'standard',
        includeCatalog: false,
        designStudioService: designStudio.service,
        componentLibraryService: componentLibrary.service,
      });

      assert.equal(
        disabledExport.manifest.enabledModules.includes('design-studio'),
        false,
        'Explicit modules["design-studio"] === false must be respected'
      );
      extractZipBuffer(disabledExport.zipBuffer, disabledExtractDir);
      const projJson = JSON.parse(readFileSync(path.join(disabledExtractDir, 'project.json'), 'utf8'));
      assert.equal(projJson.featureConfig.modules['design-studio'], false);
      assert.equal(projJson.featureConfig.designStudio.enabled, false);
    });

    let exportedZip = null;
    await test('5. Export runnable .ZIP via featureBuilderService.exportRunnableZip (clean DI) and extract to isolated PC dir', async () => {
      featureProjectStore.saveProjectFeatureConfig(projectId, {
        modules: {
          'real-time-overview': true,
          'design-studio': true,
        },
        designStudio: {
          enabled: true,
          viewMode: 'both',
        },
      });

      exportedZip = await featureBuilder.exportRunnableZip({
        projectId,
        exportMode: 'standard',
        includeCatalog: false,
        skipArchive: true,
      });

      assert.ok(Buffer.isBuffer(exportedZip.zipBuffer) && exportedZip.zipBuffer.length > 0, 'ZIP buffer generated');
      assert.equal(exportedZip.manifest.hasDesignScene, true, 'Manifest reports hasDesignScene=true');
      assert.equal(exportedZip.manifest.designSceneNodeCount, 3, 'Manifest reports 3 scene nodes');
      // 3 SVGs (pump, tank, valve) + 2 valid GLBs (pump, tank; valve GLB was missing and nulled) = 5 bundled assets
      assert.equal(exportedZip.manifest.bundledComponentAssetCount, 5, 'Expected 5 bundled assets (3 SVGs + 2 valid GLBs)');

      const zipEntryNames = listZipEntries(exportedZip.zipBuffer).map((e) => e.name);
      assert.equal(
        zipEntryNames.some((n) => n.startsWith('node_modules/')),
        false,
        'Standard ZIP must have ZERO node_modules entries'
      );

      // Extract into completely isolated folder outside repo
      extractZipBuffer(exportedZip.zipBuffer, isolatedPcDir);
      assert.equal(existsSync(path.join(isolatedPcDir, 'node_modules')), false, 'Isolated PC folder has ZERO node_modules');
    });

    let extractedSceneBundle = null;
    await test('6. Verify extracted ZIP contents: launchers, all 8 walk3d files, geometry3d, vendor/three, sanitized design-scene.json', async () => {
      // Launcher scripts: offline-safe warning fallback and NO exit after npm install failure
      const cmdPath = path.join(isolatedPcDir, 'START_RUNTIME.cmd');
      const shPath = path.join(isolatedPcDir, 'start-runtime.sh');
      assert.ok(existsSync(cmdPath), 'START_RUNTIME.cmd exists');
      assert.ok(existsSync(shPath), 'start-runtime.sh exists');

      const cmdText = readFileSync(cmdPath, 'utf8');
      const shText = readFileSync(shPath, 'utf8');

      const cmdNpmBlockMatch = cmdText.match(/call npm install[\s\S]*?\r?\n\)/);
      assert.ok(cmdNpmBlockMatch, 'START_RUNTIME.cmd contains npm install block');
      assert.equal(
        /exit\s+\/b\s+1/i.test(cmdNpmBlockMatch[0]),
        false,
        'START_RUNTIME.cmd must NOT have "exit /b 1" after npm install failure'
      );
      assert.match(cmdNpmBlockMatch[0], /\[WARN\].*offline/i, 'START_RUNTIME.cmd contains offline warning fallback');

      const shNpmBlockMatch = shText.match(/if ! npm install[\s\S]*?\n\s*fi/);
      assert.ok(shNpmBlockMatch, 'start-runtime.sh contains npm install failure block');
      assert.equal(
        /\bexit\s+1\b/.test(shNpmBlockMatch[0]),
        false,
        'start-runtime.sh must NOT have "exit 1" after npm install failure'
      );
      assert.match(shNpmBlockMatch[0], /\[WARN\].*offline/i, 'start-runtime.sh contains offline warning fallback');

      // All 8 walk3d files
      const walk3dRoot = path.join(isolatedPcDir, 'public', 'design-runtime', 'walk3d');
      for (const rel of EXPECTED_WALK3D_FILES) {
        const abs = path.join(walk3dRoot, ...rel.split('/'));
        assert.ok(existsSync(abs), `Missing walk3d file in extracted ZIP: public/design-runtime/walk3d/${rel}`);
      }

      // All geometry3d files
      const geom3dRoot = path.join(isolatedPcDir, 'public', 'design-runtime', 'geometry3d');
      for (const rel of EXPECTED_GEOMETRY3D_FILES) {
        const abs = path.join(geom3dRoot, ...rel.split('/'));
        assert.ok(existsSync(abs), `Missing geometry3d file in extracted ZIP: public/design-runtime/geometry3d/${rel}`);
      }

      // All vendor/three files including three.core.min.js
      const threeRoot = path.join(isolatedPcDir, 'public', 'vendor', 'three');
      for (const rel of EXPECTED_THREE_FILES) {
        const abs = path.join(threeRoot, ...rel.split('/'));
        assert.ok(existsSync(abs), `Missing vendor/three file in extracted ZIP: public/vendor/three/${rel}`);
      }

      // data/design-scene.json hygiene & broken 3D fallback verification
      const sceneJsonPath = path.join(isolatedPcDir, 'data', 'design-scene.json');
      assert.ok(existsSync(sceneJsonPath), 'data/design-scene.json exists');
      const rawSceneJson = readFileSync(sceneJsonPath, 'utf8');
      assert.equal(
        rawSceneJson.includes('/api/component-library/'),
        false,
        'data/design-scene.json must contain ZERO /api/component-library/ URLs'
      );

      extractedSceneBundle = JSON.parse(rawSceneJson);
      assert.equal(extractedSceneBundle.schema, 'merge-design-scene.v1');
      assert.equal(extractedSceneBundle.scene.nodes.length, 3);
      assert.equal(extractedSceneBundle.components.length, 3);
      assert.equal(extractedSceneBundle.assets.length, 5);

      for (const asset of extractedSceneBundle.assets) {
        assert.match(
          asset.runtimeUrl,
          /^\/api\/design-runtime\/assets\/(?:2d|3d|thumb)\/[a-f0-9]{64}\.(?:svg|glb|png|jpg|jpeg|webp)$/,
          `Invalid runtimeUrl format: ${asset.runtimeUrl}`
        );
        assert.ok(
          existsSync(path.join(isolatedPcDir, ...asset.zipPath.split('/'))),
          `Bundled asset missing on disk: ${asset.zipPath}`
        );
      }

      // Verify builder-only url/mountedUrl stripped on every component & broken 3D nulled cleanly
      const byId = new Map(extractedSceneBundle.components.map((c) => [c.id, c]));
      for (const comp of extractedSceneBundle.components) {
        for (const kind of ['2d', '3d', 'thumb']) {
          const ref = comp.assets?.[kind];
          if (!ref) continue;
          assert.equal('url' in ref, false, `Component ${comp.id} assets[${kind}] must not retain builder url`);
          assert.equal('mountedUrl' in ref, false, `Component ${comp.id} assets[${kind}] must not retain builder mountedUrl`);
          assert.ok(
            typeof ref.runtimeUrl === 'string' && ref.runtimeUrl.startsWith('/api/design-runtime/assets/'),
            `Component ${comp.id} assets[${kind}] must have valid runtimeUrl`
          );
        }
      }

      const exportedPump = byId.get(pumpComp.id);
      const exportedTank = byId.get(tankComp.id);
      const exportedBroken = byId.get(brokenGlbComp.id);
      assert.ok(exportedPump?.assets['2d']?.runtimeUrl && exportedPump?.assets['3d']?.runtimeUrl, 'Pump has bundled 2D + 3D runtimeUrls');
      assert.ok(exportedTank?.assets['2d']?.runtimeUrl && exportedTank?.assets['3d']?.runtimeUrl, 'Tank has bundled 2D + 3D runtimeUrls');
      assert.ok(exportedBroken?.assets['2d']?.runtimeUrl, 'Broken-3D component still has valid bundled 2D SVG runtimeUrl');
      assert.equal(
        exportedBroken?.assets['3d'],
        null,
        'Broken/missing 3D binary pointer MUST be nulled so V6 procedural fallback triggers instead of 404'
      );
    });

    // Boot extracted runtime-server.mjs on isolated PC dir with ZERO node_modules
    const runtimePort = await getFreePort();
    const runtimeBase = `http://127.0.0.1:${runtimePort}`;
    let runtimeLogs = '';
    let authCookie = '';
    let importMapImports = {};

    await test('7. Boot isolated runtime-server.mjs (ZERO node_modules) and authenticate as seeded admin', async () => {
      runtimeProc = spawn(process.execPath, ['server/runtime-server.mjs'], {
        cwd: isolatedPcDir,
        env: {
          ...process.env,
          PORT: String(runtimePort),
          HOST: '127.0.0.1',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      runtimeProc.stdout.on('data', (d) => {
        runtimeLogs += d.toString('utf8');
      });
      runtimeProc.stderr.on('data', (d) => {
        runtimeLogs += d.toString('utf8');
      });

      await waitForHealth(`${runtimeBase}/api/health`, 30000, () => runtimeLogs);

      const healthRes = await fetch(`${runtimeBase}/api/health`);
      assert.equal(healthRes.status, 200);
      const healthJson = await healthRes.json();
      assert.equal(healthJson.mode, 'standalone');
      assert.equal(healthJson.projectId, projectId);

      // Login via seeded default admin
      const loginRes = await fetch(`${runtimeBase}/api/modules/rbac-admin/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: runtimeBase,
          'Sec-Fetch-Site': 'same-origin',
        },
        body: JSON.stringify({
          projectId,
          username: DEFAULT_ADMIN_USER,
          password: DEFAULT_ADMIN_PASS,
        }),
      });
      const loginText = await loginRes.text();
      assert.equal(loginRes.status, 200, `Standalone admin login failed: ${loginText}`);
      const cookies = extractCookiePairs(loginRes.headers);
      assert.ok(cookies.length > 0, 'Expected session cookie from standalone login');
      authCookie = cookies.join('; ');
    });

    await test('8. Live HTTP: GET / returns 200 with Three.js importmap & blob/data/ws CSP; GET /api/modules/design-studio/scene returns 200 with allow3d=true', async () => {
      const rootRes = await fetch(`${runtimeBase}/`);
      assert.equal(rootRes.status, 200, `GET / returned ${rootRes.status}`);
      const csp = rootRes.headers.get('content-security-policy') || '';
      assert.ok(
        csp.includes("connect-src 'self' blob: data: ws: wss:"),
        `CSP header missing required connect-src directive. Got: ${csp}`
      );

      const html = await rootRes.text();
      const mapMatch = html.match(/<script\s+type=["']importmap["'][^>]*>([\s\S]*?)<\/script>/i);
      assert.ok(mapMatch, 'HTML response from GET / must contain <script type="importmap">');
      const parsedMap = JSON.parse(mapMatch[1]);
      assert.ok(parsedMap?.imports && typeof parsedMap.imports === 'object', 'Importmap has imports object');
      assert.equal(parsedMap.imports.three, '/vendor/three/three.module.min.js');
      assert.equal(parsedMap.imports['three/addons/'], '/vendor/three/addons/');
      importMapImports = parsedMap.imports;

      const sceneRes = await fetch(`${runtimeBase}/api/modules/design-studio/scene`, {
        headers: { Cookie: authCookie },
      });
      const sceneText = await sceneRes.text();
      assert.equal(sceneRes.status, 200, `GET /api/modules/design-studio/scene failed: ${sceneText}`);
      const sceneJson = JSON.parse(sceneText);
      assert.equal(sceneJson.ok, true);
      assert.ok(Array.isArray(sceneJson.scene?.nodes) && sceneJson.scene.nodes.length === 3, 'Scene has 3 nodes');
      assert.ok(Array.isArray(sceneJson.components) && sceneJson.components.length === 3, 'Scene returns 3 components');
      assert.ok(Array.isArray(sceneJson.assets) && sceneJson.assets.length === 5, 'Scene returns 5 bundled assets');
      assert.equal(sceneJson.designFeature?.capabilities?.allow3d, true, 'designFeature.capabilities.allow3d must be true');
    });

    await test('9. Full Recursive Browser ESM Import Crawler from /modules/design-studio/ui.js & viewport3d.js (ZERO 404s)', async () => {
      const queue = [
        '/modules/design-studio/ui.js',
        '/modules/design-studio/ui/viewport3d.js',
        '/modules/design-studio/ui/styles.css',
      ];
      const visited = new Map(); // pathname -> { status, contentType }

      while (queue.length > 0) {
        const currentPath = queue.shift();
        if (visited.has(currentPath)) continue;

        const res = await fetch(`${runtimeBase}${currentPath}`, {
          headers: { Cookie: authCookie },
        });
        const contentType = (res.headers.get('content-type') || '').toLowerCase();
        const body = await res.text();

        assert.equal(
          res.status,
          200,
          `Browser ESM crawler hit HTTP ${res.status} on ${currentPath} (body: ${body.slice(0, 200)})`
        );

        if (currentPath.endsWith('.css')) {
          assert.ok(
            contentType.includes('text/css'),
            `Expected text/css Content-Type for ${currentPath}, got "${contentType}"`
          );
        } else if (currentPath.endsWith('.js') || currentPath.endsWith('.mjs')) {
          assert.ok(
            contentType.includes('text/javascript') || contentType.includes('application/javascript'),
            `Expected JavaScript Content-Type for ${currentPath}, got "${contentType}"`
          );
        } else {
          assert.fail(`Unexpected crawled asset extension: ${currentPath} (${contentType})`);
        }

        visited.set(currentPath, { status: res.status, contentType });

        if (currentPath.endsWith('.js') || currentPath.endsWith('.mjs')) {
          const deps = extractModuleDependencies(body);
          for (const spec of deps) {
            const resolvedPath = resolveBrowserSpecifier(spec, currentPath, importMapImports, runtimeBase);
            if (resolvedPath && !visited.has(resolvedPath)) {
              queue.push(resolvedPath);
            }
          }
        }
      }

      // Assert critical 3D, walk3d, geometry3d, and Three.js core modules were actually discovered & fetched
      const mustHaveCrawled = [
        '/modules/design-studio/ui.js',
        '/modules/design-studio/ui/index.js',
        '/modules/design-studio/ui/viewport3d.js',
        '/modules/design-studio/domain/behaviorEngine.js',
        '/vendor/three/three.module.min.js',
        '/vendor/three/three.core.min.js',
        '/vendor/three/GLTFLoader.js',
        '/vendor/three/TransformControls.js',
        '/vendor/three/addons/controls/OrbitControls.js',
        '/vendor/three/addons/environments/RoomEnvironment.js',
        '/vendor/three/addons/renderers/CSS2DRenderer.js',
        '/modules/_core/geometry3d/equipment3d.js',
        '/modules/_core/walk3d/index.js',
        '/modules/_core/walk3d/adapters/threeViewportWalkAdapter.js',
        '/modules/_core/walk3d/application/walkController3D.js',
        '/modules/_core/walk3d/domain/walkCollision3D.js',
        '/modules/_core/walk3d/domain/walkRaycast3D.js',
        '/modules/_core/walk3d/domain/walkSpawn3D.js',
        '/modules/_core/walk3d/presentation/walkControlsUi.js',
        '/modules/_core/walk3d/presentation/walk3d.css',
      ];
      for (const expectedUrl of mustHaveCrawled) {
        assert.ok(
          visited.has(expectedUrl),
          `Recursive ESM crawler did not discover expected dependency: ${expectedUrl}`
        );
      }

      console.log(`         Crawled ${visited.size} unique browser ESM/CSS URLs — 100% HTTP 200 OK`);
    });

    await test('10. Fetch EVERY bundled .svg & .glb asset via /api/design-runtime/assets/... (exact MIME + nosniff)', async () => {
      let svgCount = 0;
      let glbCount = 0;

      for (const asset of extractedSceneBundle.assets) {
        const res = await fetch(`${runtimeBase}${asset.runtimeUrl}`, {
          headers: { Cookie: authCookie },
        });
        const buf = Buffer.from(await res.arrayBuffer());
        assert.equal(res.status, 200, `Asset ${asset.runtimeUrl} returned HTTP ${res.status}`);

        const ct = (res.headers.get('content-type') || '').toLowerCase();
        const nosniff = (res.headers.get('x-content-type-options') || '').toLowerCase();
        assert.equal(nosniff, 'nosniff', `Asset ${asset.runtimeUrl} missing X-Content-Type-Options: nosniff`);

        if (asset.ext === 'svg') {
          assert.ok(ct.startsWith('image/svg+xml'), `SVG ${asset.runtimeUrl} wrong Content-Type: ${ct}`);
          assert.ok(buf.toString('utf8').includes('<svg'), `SVG ${asset.runtimeUrl} body missing <svg`);
          svgCount++;
        } else if (asset.ext === 'glb') {
          assert.equal(ct, 'model/gltf-binary', `GLB ${asset.runtimeUrl} wrong Content-Type: ${ct}`);
          assert.equal(buf.readUInt32LE(0), 0x46546c67, `GLB ${asset.runtimeUrl} missing glTF magic header`);
          glbCount++;
        }
      }

      assert.equal(svgCount, 3, 'Fetched and verified all 3 bundled SVG assets');
      assert.equal(glbCount, 2, 'Fetched and verified all 2 bundled GLB assets');
    });

    await test('11. Path-traversal probe on /modules/_core/walk3d/..%2f..%2fserver/runtime-server.mjs blocked (400/403/404)', async () => {
      const probes = [
        '/modules/_core/walk3d/..%2f..%2fserver/runtime-server.mjs',
        '/modules/_core/walk3d/..%2f..%2f..%2fserver/runtime-server.mjs',
        '/modules/_core/geometry3d/..%2f..%2fproject.json',
        '/api/design-runtime/assets/3d/..%2f..%2fproject.json',
      ];
      for (const rawPath of probes) {
        const res = await rawHttpRequest({
          port: runtimePort,
          method: 'GET',
          rawPath,
          headers: { Cookie: authCookie },
        });
        assert.ok(
          [400, 403, 404].includes(res.status),
          `Path traversal probe "${rawPath}" must return 400/403/404, got ${res.status}`
        );
        assert.equal(
          res.text.includes('MERGE SCADA RUNTIME'),
          false,
          `Path traversal probe "${rawPath}" must NEVER leak runtime-server.mjs contents`
        );
        assert.equal(
          res.text.includes('merge-scada-runtime.v1'),
          false,
          `Path traversal probe "${rawPath}" must NEVER leak project.json contents`
        );
      }
    });

    console.log(`\nSUMMARY: ${passed} passed, ${failed} failed.\n`);
  } finally {
    await stopChild(runtimeProc);
    try {
      designStudio?.close?.();
    } catch {}
    try {
      componentLibrary?.close?.();
    } catch {}
    try {
      runtimeDb?.close?.();
    } catch {}
    unregisterRuntimeDesignServices(ROOT);

    for (const dir of [builderWorkDir, isolatedPcDir, autoEnableExtractDir, disabledExtractDir]) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {}
    }
  }
}

main().catch((err) => {
  console.error('\nVerification failed:', err?.stack || err);
  process.exit(1);
});
