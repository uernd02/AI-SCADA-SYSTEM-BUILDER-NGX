// Comprehensive End-to-End Verification Suite:
//   1. Isolated modules/display-profile/ (Clean Layer + SQLite Persistence + IEC 62443 RBAC Security)
//   2. Dynamic Zones Backend, Blank/9-Zone Setup, Drag-Reorder Persistence & Legacy Auto-Migration
//   3. ISA-18.2 Alarm Rollup, BAD/STALE KPI Safety, ERD Inter-Zone Links & Local Origin Projection
//   4. Full Portable Offline .ZIP Export + Isolated Zero-node_modules Runtime Boot + Kiosk Launcher Check

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// --- Display Profile Module (Pure Domain + Isolated HTTP Module) ---
import {
  DEFAULT_DISPLAY_PROFILE,
  SCREEN_PRESETS,
  computeAspectRatioLabel,
  resolvePreset,
} from '../modules/display-profile/domain/screenPresets.js';
import {
  computeScaleMetrics,
  computeZoomLabelLod,
} from '../modules/display-profile/domain/viewportScaler.js';
import {
  sanitizePlainObject,
  validateDisplayProfileInput,
} from '../modules/display-profile/domain/validators.js';
import { createDisplayProfileModule } from '../modules/display-profile/http.mjs';

// --- Design Studio Module (Pure Zone Engine + HTTP/Service Module) ---
import {
  computeZoneAlarmRollup,
  deriveInterZoneLinks,
  evaluateZoneCardKpis,
  projectZoneNodesToLocalOrigin,
} from '../modules/design-studio/domain/zoneEngine.js';
import { createDesignStudioModule } from '../modules/design-studio/http.mjs';

// --- Component Library & Portable Runtime ZIP Exporter ---
import { createComponentLibraryModule } from '../modules/component-library/http.mjs';
import { generateStarterGlb } from '../modules/component-library/domain/glbGenerator.mjs';
import {
  buildRunnableProjectZip,
  unregisterRuntimeDesignServices,
} from '../modules/_core/exportRuntimeZip.mjs';
import { extractZipBuffer, listZipEntries } from '../modules/_core/zipBuilder.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const DEFAULT_ADMIN_USER = 'admin';
const DEFAULT_ADMIN_PASS = 'NGXAdmin@123';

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
    failures.push({ name, error: err });
    console.error(`  [FAIL] ${name}`);
    console.error('        ', err?.message || err);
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

async function startHttpServer(handler) {
  const server = http.createServer((req, res) => {
    Promise.resolve(handler(req, res)).catch((err) => {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: err?.message || 'Internal error' }));
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    server,
    port: addr.port,
    baseUrl,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

async function httpJson(baseUrl, reqPath, { method = 'GET', body, headers = {} } = {}) {
  const init = {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
  };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
  }
  const res = await fetch(`${baseUrl}${reqPath}`, init);
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = { rawText: text };
  }
  return { status: res.status, headers: res.headers, data, text };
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

async function waitForHealth(url, timeoutMs = 30000, getLogs = () => '') {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {
      // Still booting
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

function createMockTagBus({ devices = [], mappings = [], initialEntries = {} } = {}) {
  const emitter = new EventEmitter();
  const entries = new Map(Object.entries(initialEntries));

  function buildSnapshot(projectId) {
    const now = Date.now();
    return {
      projectId,
      tsMs: now,
      devices: devices.map((d) => ({ ...d, state: 'connected', lastUpdatedMs: now })),
      tags: mappings.map((m) => {
        const entry = entries.get(m.tag);
        return {
          mappingId: m.id,
          tag: m.tag,
          deviceId: m.deviceId,
          deviceName: devices.find((d) => d.id === m.deviceId)?.name || m.deviceId,
          protocol: devices.find((d) => d.id === m.deviceId)?.protocol || 'modbus-tcp',
          dataType: m.type || 'float32',
          unit: m.unit || '',
          access: m.access || 'read',
          writeEnabled: Boolean(m.writeEnabled || m.access === 'write' || m.access === 'read-write'),
          value: entry ? entry.value : null,
          quality: entry ? entry.quality : 'DISCONNECTED',
          timestampMs: entry && entry.timestampMs !== undefined ? entry.timestampMs : (entry ? now : null),
          error: entry?.error || '',
        };
      }),
    };
  }

  return {
    on: (ev, fn) => emitter.on(ev, fn),
    off: (ev, fn) => emitter.off(ev, fn),
    removeListener: (ev, fn) => emitter.removeListener(ev, fn),
    getLiveSnapshot: (projectId) => buildSnapshot(projectId),
    setTagEntry: (tag, entry) => {
      entries.set(tag, entry);
    },
    emitEvent: () => {},
  };
}

async function main() {
  console.log('\n==========================================================================');
  console.log('  Display Profile & Dynamic Zones End-to-End Verification Suite');
  console.log('==========================================================================\n');

  unregisterRuntimeDesignServices(ROOT);

  const workDir = mkdtempSync(path.join(os.tmpdir(), 'ngx-dp-zones-e2e-'));
  const isolatedZipDir = mkdtempSync(path.join(os.tmpdir(), 'ngx-dp-zones-runtime-'));

  let dpMod1 = null;
  let dpMod2 = null;
  let dpServer1 = null;
  let dpServer2 = null;

  let dsMod = null;
  let dsModReload = null;
  let dsServer = null;
  let clMod = null;
  let exportDpMod = null;
  let runtimeProc = null;

  try {
    // =========================================================================
    // SECTION 1: Isolated modules/display-profile/ (Clean Layer + Persistence + Security)
    // =========================================================================
    console.log('[Section 1] Isolated modules/display-profile/ (Domain + Persistence + RBAC)');

    await test('1.1 Pure screenPresets.js: 8 presets, 1920x1080 default, 1280x800->16:10, 1366x768->16:9', async () => {
      assert.equal(SCREEN_PRESETS.length, 8, `Expected 8 screen presets, got ${SCREEN_PRESETS.length}`);
      assert.equal(DEFAULT_DISPLAY_PROFILE.presetId, 'fhd_1080');
      assert.equal(DEFAULT_DISPLAY_PROFILE.width, 1920);
      assert.equal(DEFAULT_DISPLAY_PROFILE.height, 1080);
      assert.equal(DEFAULT_DISPLAY_PROFILE.aspectRatio, '16:9');
      assert.equal(DEFAULT_DISPLAY_PROFILE.fitMode, 'contain');
      assert.equal(DEFAULT_DISPLAY_PROFILE.inputProfile, 'desktop');

      assert.equal(computeAspectRatioLabel(1280, 800), '16:10', '1280x800 must resolve to 16:10');
      assert.equal(computeAspectRatioLabel(1366, 768), '16:9', '1366x768 must snap to 16:9');
      assert.equal(computeAspectRatioLabel(1280, 1024), '5:4', '1280x1024 must resolve to 5:4');
      assert.equal(computeAspectRatioLabel(1024, 768), '4:3', '1024x768 must resolve to 4:3');

      assert.equal(resolvePreset('fhd_1080')?.width, 1920);
      assert.equal(resolvePreset('hd_1366')?.width, 1366);
      assert.equal(resolvePreset('unknown_preset'), null);
    });

    await test('1.2 Pure viewportScaler.js: 1920x1080, 1366x768, 1280x1024, 1024x768, 4K, touch 40px, FOV & LOD', async () => {
      const fhdTarget = { ...DEFAULT_DISPLAY_PROFILE, width: 1920, height: 1080, inputProfile: 'desktop' };

      // 1920x1080 native
      const m1080 = computeScaleMetrics({ targetProfile: fhdTarget, viewportWidth: 1920, viewportHeight: 1080 });
      assert.equal(m1080.scale, 1);
      assert.equal(m1080.letterboxX, 0);
      assert.equal(m1080.letterboxY, 0);
      assert.equal(m1080.density, 'standard');
      assert.equal(m1080.sidebarCollapsed, false);
      assert.equal(m1080.cameraFovCompensation, 0);

      // 1366x768 laptop
      const m1366 = computeScaleMetrics({ targetProfile: fhdTarget, viewportWidth: 1366, viewportHeight: 768 });
      assert.ok(m1366.scale > 0.7 && m1366.scale < 0.72, `Expected ~0.7111 scale on 1366x768, got ${m1366.scale}`);
      assert.ok(m1366.fontScale >= 0.88 && m1366.fontScale <= 1.0);
      assert.equal(m1366.sidebarCollapsed, false);

      // 1280x1024 (5:4 classic HMI) -> narrower aspect than 16:9 -> positive FOV compensation & vertical letterboxing
      const m1280 = computeScaleMetrics({ targetProfile: fhdTarget, viewportWidth: 1280, viewportHeight: 1024 });
      assert.ok(m1280.letterboxY > 0, '5:4 viewport showing 16:9 target must letterbox vertically');
      assert.ok(m1280.cameraFovCompensation > 0, `Expected positive FOV compensation on 1280x1024, got ${m1280.cameraFovCompensation}`);

      // 1024x768 (4:3 compact floor HMI) -> compact density, collapsed sidebar, positive FOV compensation
      const m1024 = computeScaleMetrics({ targetProfile: fhdTarget, viewportWidth: 1024, viewportHeight: 768 });
      assert.equal(m1024.density, 'compact');
      assert.equal(m1024.controlHeightPx, 26);
      assert.equal(m1024.sidebarCollapsed, true);
      assert.ok(m1024.cameraFovCompensation > 0, '4:3 viewport must widen 3D vertical FOV');

      // 4K (3840x2160) -> 2x scale, bounded fontScale <= 1.28, zero FOV compensation
      const m4k = computeScaleMetrics({ targetProfile: fhdTarget, viewportWidth: 3840, viewportHeight: 2160, devicePixelRatio: 2 });
      assert.equal(m4k.scale, 2);
      assert.ok(m4k.fontScale > 1.0 && m4k.fontScale <= 1.28, `Expected bounded 4K fontScale, got ${m4k.fontScale}`);
      assert.equal(m4k.cameraFovCompensation, 0);

      // Touch profile MUST enforce controlHeightPx === 40 even on compact 1024x768 viewport
      const touchTarget = { ...fhdTarget, inputProfile: 'touch' };
      const mTouch = computeScaleMetrics({ targetProfile: touchTarget, viewportWidth: 1024, viewportHeight: 768 });
      assert.equal(mTouch.density, 'touch');
      assert.equal(mTouch.controlHeightPx, 40, 'Touch inputProfile must enforce >= 40px hit targets');

      // computeZoomLabelLod tiers + font floor/ceiling
      const lodMin = computeZoomLabelLod({ zoom: 0.4, minReadableFontPx: 11, baseFontPx: 12 });
      assert.equal(lodMin.tier, 'minimal');
      assert.equal(lodMin.showPrimaryValue, false);
      assert.equal(lodMin.showSecondaryDetails, false);
      assert.equal(lodMin.effectiveFontPx, 11, 'Font must not drop below minReadableFontPx');

      const lodCompact = computeZoomLabelLod({ zoom: 0.75, minReadableFontPx: 11, baseFontPx: 12 });
      assert.equal(lodCompact.tier, 'compact');
      assert.equal(lodCompact.showPrimaryValue, true);
      assert.equal(lodCompact.showSecondaryDetails, false);

      const lodFull = computeZoomLabelLod({ zoom: 3.5, minReadableFontPx: 11, baseFontPx: 12 });
      assert.equal(lodFull.tier, 'full');
      assert.equal(lodFull.showPrimaryValue, true);
      assert.equal(lodFull.showSecondaryDetails, true);
      assert.equal(lodFull.effectiveFontPx, 28, 'Font must cap at 28px when zoomed far in');
    });

    await test('1.3 Pure validators.js: out-of-range rejection + prototype-pollution stripping', async () => {
      // Out-of-range dimensions & invalid fields
      const badSmall = validateDisplayProfileInput({ presetId: 'custom', width: 320, height: 240 });
      assert.equal(badSmall.ok, false);
      assert.ok(badSmall.errors.length >= 2);

      const badHuge = validateDisplayProfileInput({ presetId: 'custom', width: 99999, height: 50000 });
      assert.equal(badHuge.ok, false);

      const badPreset = validateDisplayProfileInput({ presetId: 'bogus_preset' });
      assert.equal(badPreset.ok, false);

      const badFont = validateDisplayProfileInput({ presetId: 'fhd_1080', minReadableFontPx: 4 });
      assert.equal(badFont.ok, false);

      const badBool = validateDisplayProfileInput({ presetId: 'fhd_1080', showSafeFrame: 'true' });
      assert.equal(badBool.ok, false, 'Non-boolean showSafeFrame must be rejected');

      // Prototype-pollution stripping
      const maliciousPayload = JSON.parse(
        '{"__proto__":{"pollutedDp":true},"constructor":{"prototype":{"pollutedDp2":true}},"prototype":{"x":1},"presetId":"hd_1366","inputProfile":"touch","fitMode":"contain"}'
      );
      const cleanObj = sanitizePlainObject(maliciousPayload);
      assert.equal(Object.prototype.hasOwnProperty.call(cleanObj, '__proto__'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(cleanObj, 'constructor'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(cleanObj, 'prototype'), false);

      const valRes = validateDisplayProfileInput(maliciousPayload);
      assert.equal(valRes.ok, true);
      assert.equal(valRes.profile.width, 1366);
      assert.equal(valRes.profile.height, 768);
      assert.equal(valRes.profile.aspectRatio, '16:9');
      assert.equal(({}).pollutedDp, undefined, 'Object.prototype must never be polluted');
      assert.equal(({}).pollutedDp2, undefined, 'Object.prototype must never be polluted via constructor');
    });

    await test('1.4 Display Profile HTTP module: 401 unauth, 403 viewer (spoofed header ignored), 200 engineer + SQLite persistence across restart', async () => {
      const dpDataDir = path.join(workDir, 'dp-sqlite');

      // Mock verified server session resolver keyed strictly on x-test-session (ignores x-scada-role!)
      const mockResolveSession = (req) => {
        const token = req.headers['x-test-session'];
        if (token === 'viewer-tok') return { role: 'viewer', actor: 'readonly-bob' };
        if (token === 'engineer-tok') return { role: 'engineer', actor: 'lead-eng-alice' };
        return null;
      };

      dpMod1 = createDisplayProfileModule({
        dataDir: dpDataDir,
        resolveSession: mockResolveSession,
      });
      dpServer1 = await startHttpServer((req, res) => dpMod1.handleHttp(req, res));

      // Unauthenticated GET & PUT -> 401
      const unauthGet = await httpJson(dpServer1.baseUrl, '/api/display-profile/projects/proj-dp-1');
      assert.equal(unauthGet.status, 401, `Expected 401 on unauth GET, got ${unauthGet.status}`);

      const unauthPut = await httpJson(dpServer1.baseUrl, '/api/display-profile/projects/proj-dp-1', {
        method: 'PUT',
        body: { presetId: 'sxga_1280', width: 1280, height: 1024, inputProfile: 'touch', fitMode: 'contain' },
      });
      assert.equal(unauthPut.status, 401, `Expected 401 on unauth PUT, got ${unauthPut.status}`);

      // Viewer PUT with spoofed x-scada-role: admin -> MUST be 403
      const viewerPut = await httpJson(dpServer1.baseUrl, '/api/display-profile/projects/proj-dp-1', {
        method: 'PUT',
        headers: {
          'x-test-session': 'viewer-tok',
          'x-scada-role': 'admin',
          'x-user-role': 'admin',
        },
        body: { presetId: 'sxga_1280', width: 1280, height: 1024, inputProfile: 'touch', fitMode: 'contain' },
      });
      assert.equal(viewerPut.status, 403, `Expected 403 for viewer PUT even with spoofed header, got ${viewerPut.status}`);
      assert.equal(viewerPut.data.code, 'FORBIDDEN');

      // Engineer PUT -> 200
      const engPut = await httpJson(dpServer1.baseUrl, '/api/display-profile/projects/proj-dp-1', {
        method: 'PUT',
        headers: { 'x-test-session': 'engineer-tok' },
        body: {
          presetId: 'sxga_1280',
          width: 1280,
          height: 1024,
          inputProfile: 'touch',
          fitMode: 'contain',
        },
      });
      assert.equal(engPut.status, 200, `Expected 200 for engineer PUT, got ${engPut.status}: ${engPut.text}`);
      assert.equal(engPut.data.configured, true);
      assert.equal(engPut.data.profile.width, 1280);
      assert.equal(engPut.data.profile.height, 1024);
      assert.equal(engPut.data.profile.aspectRatio, '5:4');
      assert.equal(engPut.data.profile.inputProfile, 'touch');
      assert.equal(engPut.data.profile.fitMode, 'contain');
      assert.equal(engPut.data.updatedBy, 'lead-eng-alice');

      // Tear down & restart fresh Display Profile module on same dataDir to verify SQLite persistence
      await dpServer1.close();
      dpServer1 = null;
      dpMod1.close();
      dpMod1 = null;

      dpMod2 = createDisplayProfileModule({
        dataDir: dpDataDir,
        resolveSession: mockResolveSession,
      });
      dpServer2 = await startHttpServer((req, res) => dpMod2.handleHttp(req, res));

      const afterRestartGet = await httpJson(dpServer2.baseUrl, '/api/display-profile/projects/proj-dp-1', {
        headers: { 'x-test-session': 'viewer-tok' },
      });
      assert.equal(afterRestartGet.status, 200);
      assert.equal(afterRestartGet.data.configured, true, 'Persisted profile must report configured: true after restart');
      assert.equal(afterRestartGet.data.profile.presetId, 'sxga_1280');
      assert.equal(afterRestartGet.data.profile.width, 1280);
      assert.equal(afterRestartGet.data.profile.height, 1024);
      assert.equal(afterRestartGet.data.profile.inputProfile, 'touch');
      assert.equal(afterRestartGet.data.profile.fitMode, 'contain');
    });

    // =========================================================================
    // SECTION 2: Dynamic Zones Backend, Auto-Migration & Single Source of Truth
    // =========================================================================
    console.log('\n[Section 2] Dynamic Zones Backend, Auto-Migration & Single Source of Truth');

    const dsDataDir = path.join(workDir, 'ds-sqlite');
    const clDataDir = path.join(workDir, 'cl-sqlite');

    const COMM_DEVICES = [
      { id: 'dev-wtp-plc', name: 'WTP Intake PLC', protocol: 'modbus-tcp', host: '192.168.10.11', port: 502, unitId: 1 },
      { id: 'dev-dist-plc', name: 'Distribution PLC', protocol: 'modbus-tcp', host: '192.168.10.12', port: 502, unitId: 1 },
    ];
    const COMM_MAPPINGS = [
      { id: 'm-wtp-flow', deviceId: 'dev-wtp-plc', tag: 'WTP_FLOW_M3H', type: 'float32', unit: 'm3/h', access: 'read' },
      { id: 'm-wtp-fault', deviceId: 'dev-wtp-plc', tag: 'WTP_CRIT_FAULT', type: 'bool', access: 'read' },
      { id: 'm-wtp-lvl', deviceId: 'dev-wtp-plc', tag: 'WTP_TANK_LVL', type: 'float32', unit: '%', access: 'read' },
      { id: 'm-dist-press', deviceId: 'dev-dist-plc', tag: 'DIST_PRESS_BAR', type: 'float32', unit: 'bar', access: 'read' },
      { id: 'm-bad-tag', deviceId: 'dev-wtp-plc', tag: 'WTP_BAD_SENSOR', type: 'float32', unit: 'bar', access: 'read' },
      { id: 'm-stale-tag', deviceId: 'dev-wtp-plc', tag: 'WTP_STALE_TEMP', type: 'float32', unit: 'C', access: 'read' },
    ];

    const nowTs = Date.now();
    const mockTagBus = createMockTagBus({
      devices: COMM_DEVICES,
      mappings: COMM_MAPPINGS,
      initialEntries: {
        WTP_FLOW_M3H: { value: 142.8, quality: 'GOOD', timestampMs: nowTs },
        WTP_CRIT_FAULT: { value: true, quality: 'GOOD', timestampMs: nowTs },
        WTP_TANK_LVL: { value: 78.4, quality: 'GOOD', timestampMs: nowTs },
        DIST_PRESS_BAR: { value: 4.65, quality: 'GOOD', timestampMs: nowTs },
        WTP_BAD_SENSOR: { value: 0, quality: 'BAD', timestampMs: nowTs },
        WTP_STALE_TEMP: { value: 36.2, quality: 'GOOD', timestampMs: nowTs - 25_000 },
      },
    });

    clMod = createComponentLibraryModule({ dataDir: clDataDir });
    const pumpGlb = generateStarterGlb('centrifugal-pump');
    const tankGlb = generateStarterGlb('storage-tank');

    const pumpComp = clMod.service.uploadComponentAsset(
      clMod.service.createComponent({
        id: 'cmp-zone-pump',
        slug: 'cmp-zone-pump',
        name: 'Zone Intake Pump',
        categorySlug: 'rotating-equipment',
        isaRole: 'pump',
        svg: makeSimpleSvg('Zone Intake Pump', 'PART_PumpBody'),
      }).id,
      {
        kind: '3d',
        filename: 'zone-pump.glb',
        contentBase64: Buffer.from(pumpGlb).toString('base64'),
      }
    ).component;

    const tankComp = clMod.service.uploadComponentAsset(
      clMod.service.createComponent({
        id: 'cmp-zone-tank',
        slug: 'cmp-zone-tank',
        name: 'Zone Storage Tank',
        categorySlug: 'vessels-tanks',
        isaRole: 'tank',
        svg: makeSimpleSvg('Zone Storage Tank', 'PART_TankVessel'),
      }).id,
      {
        kind: '3d',
        filename: 'zone-tank.glb',
        contentBase64: Buffer.from(tankGlb).toString('base64'),
      }
    ).component;

    const dsResolveSession = (req) => {
      const roleHeader = req.headers['x-test-role'];
      if (!roleHeader) return { role: 'engineer', actor: 'test-engineer' };
      if (roleHeader === 'unauth') return null;
      return { role: String(roleHeader), actor: `test-${roleHeader}` };
    };

    dsMod = createDesignStudioModule({
      dataDir: dsDataDir,
      tagBus: mockTagBus,
      componentService: clMod.service,
      getProjectComm: () => ({ version: 1, devices: COMM_DEVICES, mappings: COMM_MAPPINGS }),
      getProjectMeta: (pid) => ({ id: pid, name: 'Multi-Zone Industrial Plant' }),
      resolveSession: dsResolveSession,
    });
    dsServer = await startHttpServer((req, res) => dsMod.handleHttp(req, res));

    await test('2.1 Blank Project (zoneCount = 0): stays single Main Canvas with 0 sub-zones', async () => {
      const createRes = await httpJson(dsServer.baseUrl, '/api/design-studio/scenes', {
        method: 'POST',
        body: { projectId: 'proj-blank-canvas', name: 'Blank Single Canvas' },
      });
      assert.equal(createRes.status, 201);
      const blankSceneId = createRes.data.scene.id;
      assert.equal(createRes.data.scene.zones.length, 0);

      const setupRes = await httpJson(dsServer.baseUrl, `/api/design-studio/scenes/${blankSceneId}/zones/setup`, {
        method: 'POST',
        body: { zoneCount: 0 },
      });
      assert.equal(setupRes.status, 200);
      assert.equal(setupRes.data.zones.length, 0, 'zoneCount=0 must keep 0 sub-zones');

      const reloaded = await httpJson(dsServer.baseUrl, `/api/design-studio/scenes/${blankSceneId}`);
      assert.equal(reloaded.status, 200);
      assert.equal(reloaded.data.scene.zones.length, 0, 'Reloaded blank scene must remain at 0 sub-zones');
    });

    let multiZoneSceneId = null;
    let zone1 = null;
    let zone4 = null;

    await test('2.2 Dynamic Setup (zoneCount = 9), rename Zone 1, publish Zone 1 & Zone 4, drag-reorder layout & reload from SQLite', async () => {
      const createRes = await httpJson(dsServer.baseUrl, '/api/design-studio/scenes', {
        method: 'POST',
        body: { projectId: 'proj-multizone-9', name: '9-Zone Plant Campus', viewMode: 'split' },
      });
      assert.equal(createRes.status, 201);
      multiZoneSceneId = createRes.data.scene.id;

      // Setup 9 empty zones + linked layers
      const setupRes = await httpJson(dsServer.baseUrl, `/api/design-studio/scenes/${multiZoneSceneId}/zones/setup`, {
        method: 'POST',
        body: { zoneCount: 9, mainViewMode: 'cards' },
      });
      assert.equal(setupRes.status, 200, `zones/setup failed: ${setupRes.text}`);
      assert.equal(setupRes.data.zones.length, 9, 'Expected exactly 9 zones created');
      assert.equal(setupRes.data.mainViewMode, 'cards');

      for (let i = 0; i < 9; i++) {
        assert.equal(setupRes.data.zones[i].name, `Zone ${i + 1}`);
        assert.ok(setupRes.data.zones[i].layerId, `Zone ${i + 1} must have a linked layerId`);
        assert.equal(setupRes.data.zones[i].publishedToMain, false, 'New empty zones start unpublished');
      }

      zone1 = setupRes.data.zones[0];
      zone4 = setupRes.data.zones[3];

      // Rename Zone 1 -> "Water Intake & WTP"
      const renameRes = await httpJson(dsServer.baseUrl, `/api/design-studio/scenes/${multiZoneSceneId}/zones/${zone1.zoneId}`, {
        method: 'PUT',
        body: {
          name: 'Water Intake & WTP',
          cardConfig: {
            kpis: [
              { id: 'kpi-flow', label: 'Intake Flow', tagKey: 'WTP_FLOW_M3H', unit: 'm3/h', decimals: 1 },
              { id: 'kpi-bad', label: 'Faulty Sensor', tagKey: 'WTP_BAD_SENSOR', unit: 'bar' },
              { id: 'kpi-stale', label: 'Stale Temp', tagKey: 'WTP_STALE_TEMP', unit: 'C' },
            ],
          },
        },
      });
      assert.equal(renameRes.status, 200, `Zone rename failed: ${renameRes.text}`);
      assert.equal(renameRes.data.zone.name, 'Water Intake & WTP');

      // Publish Zone 1 & Zone 4 to Main View
      const pub1 = await httpJson(dsServer.baseUrl, `/api/design-studio/scenes/${multiZoneSceneId}/zones/${zone1.zoneId}/publish`, {
        method: 'POST',
        body: { published: true },
      });
      assert.equal(pub1.status, 200);
      assert.equal(pub1.data.zone.publishedToMain, true);

      const pub4 = await httpJson(dsServer.baseUrl, `/api/design-studio/scenes/${multiZoneSceneId}/zones/${zone4.zoneId}/publish`, {
        method: 'POST',
        body: { published: true },
      });
      assert.equal(pub4.status, 200);
      assert.equal(pub4.data.zone.publishedToMain, true);

      // Drag-reorder via PUT /scenes/:id/zones/layout: put Zone 4 directly next to Zone 1
      const layoutRes = await httpJson(dsServer.baseUrl, `/api/design-studio/scenes/${multiZoneSceneId}/zones/layout`, {
        method: 'PUT',
        body: {
          layouts: [
            {
              zoneId: zone1.zoneId,
              zoneOrder: 0,
              mainPos2d: { x: 100, y: 120, width: 320, height: 220 },
              mainTransform3d: { position: [-10, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
            },
            {
              zoneId: zone4.zoneId,
              zoneOrder: 1,
              mainPos2d: { x: 456, y: 120, width: 320, height: 220 },
              mainTransform3d: { position: [10, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
            },
          ],
        },
      });
      assert.equal(layoutRes.status, 200, `zones/layout failed: ${layoutRes.text}`);

      // Reload directly from a brand-new SQLite connection to prove exact persistence on disk
      dsModReload = createDesignStudioModule({
        dataDir: dsDataDir,
        tagBus: mockTagBus,
        componentService: clMod.service,
      });
      const reloadedScene = dsModReload.service.getScene(multiZoneSceneId);
      assert.equal(reloadedScene.zones.length, 9);
      const rZ1 = reloadedScene.zones.find((z) => z.zoneId === zone1.zoneId);
      const rZ4 = reloadedScene.zones.find((z) => z.zoneId === zone4.zoneId);

      assert.equal(rZ1.name, 'Water Intake & WTP', 'Renamed zone persisted in SQLite');
      assert.equal(rZ1.publishedToMain, true);
      assert.equal(rZ1.mainPos2d.x, 100);
      assert.equal(rZ1.mainPos2d.y, 120);
      assert.equal(rZ1.mainPos2d.width, 320);

      assert.equal(rZ4.publishedToMain, true);
      assert.equal(rZ4.zoneOrder, 1);
      assert.equal(rZ4.mainPos2d.x, 456, 'Zone 4 dragged X coordinate persisted next to Zone 1');
      assert.equal(rZ4.mainPos2d.y, 120, 'Zone 4 dragged Y coordinate persisted next to Zone 1');

      const linkedLayer1 = reloadedScene.layers.find((l) => l.id === rZ1.layerId);
      assert.equal(linkedLayer1?.name, 'Water Intake & WTP', 'Linked layer name stays synchronized with zone name');

      dsModReload.close();
      dsModReload = null;
    });

    await test('2.3 Backward-Compatible Auto-Migration: Legacy 8-layer populated scene -> 8 published design_zones with ZERO duplicated nodes', async () => {
      const legacyScene = dsMod.service.createScene({
        projectId: 'proj-legacy-dec21',
        name: 'December Twenty one test',
        isaProfile: 'isa101_high_perf',
        viewMode: 'split',
      });

      const isa95Layers = [
        { layerKey: 'area-intake', name: 'Area 01 — Raw Intake', tagKey: 'WTP_FLOW_M3H' },
        { layerKey: 'area-clarifier', name: 'Area 02 — Clarifier', tagKey: 'WTP_TANK_LVL' },
        { layerKey: 'area-filtration', name: 'Area 03 — Sand Filtration', tagKey: 'DIST_PRESS_BAR' },
        { layerKey: 'area-ro', name: 'Area 04 — RO Membranes', tagKey: 'WTP_FLOW_M3H' },
        { layerKey: 'area-chemical', name: 'Area 05 — Chemical Dosing', tagKey: 'WTP_TANK_LVL' },
        { layerKey: 'area-storage', name: 'Area 06 — Clearwell Storage', tagKey: 'WTP_TANK_LVL' },
        { layerKey: 'area-booster', name: 'Area 07 — Booster Pumps', tagKey: 'DIST_PRESS_BAR' },
        { layerKey: 'area-utilities', name: 'Area 08 — Power & Utilities', tagKey: 'WTP_FLOW_M3H' },
      ];

      // Create 8 populated ISA-95 layers with 2 nodes each (16 total nodes) and bindings, leaving design_zones EMPTY
      let totalNodesAdded = 0;
      for (let i = 0; i < isa95Layers.length; i++) {
        const spec = isa95Layers[i];
        const layer = dsMod.service.upsertLayer(legacyScene.id, {
          layerKey: spec.layerKey,
          name: spec.name,
          elevationM: i * 4,
          visible: true,
          sortOrder: i,
        });
        const n1 = dsMod.service.addNode(legacyScene.id, {
          nodeId: `leg-node-${i + 1}-a`,
          componentId: pumpComp.id,
          layerId: layer.id,
          label: `P-${i + 1}01`,
          pos2d: { x: 100 + i * 200, y: 120, width: 100, height: 100 },
          transform3d: { position: [i * 6, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
        });
        dsMod.service.addNode(legacyScene.id, {
          nodeId: `leg-node-${i + 1}-b`,
          componentId: tankComp.id,
          layerId: layer.id,
          label: `T-${i + 1}01`,
          pos2d: { x: 240 + i * 200, y: 120, width: 120, height: 120 },
          transform3d: { position: [i * 6 + 3, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
        });
        totalNodesAdded += 2;
        dsMod.service.upsertBinding(legacyScene.id, n1.nodeId, {
          roleKey: 'process_pv',
          tagKey: spec.tagKey,
          behaviorType: 'value_badge',
        });
      }

      // Confirm 0 rows in design_zones BEFORE getScene()
      assert.equal(dsMod.service.repo.listZones(legacyScene.id).length, 0, 'Precondition: 0 design_zones rows before migration');

      // Load via getScene() -> triggers idempotent auto-migration
      const migrated = dsMod.service.getScene(legacyScene.id);
      assert.equal(migrated.zones.length, 8, `Expected 8 auto-migrated zones, got ${migrated.zones.length}`);
      assert.equal(migrated.nodes.length, totalNodesAdded, 'Auto-migration must NOT duplicate a single node (16 nodes intact)');

      const seenCoords = new Set();
      for (let i = 0; i < 8; i++) {
        const z = migrated.zones[i];
        assert.equal(z.publishedToMain, true, `Migrated zone ${z.name} must be publishedToMain=true`);
        assert.ok(Number.isFinite(z.mainPos2d?.x) && Number.isFinite(z.mainPos2d?.y), 'Migrated zone must have auto-grid mainPos2d');
        assert.ok(Array.isArray(z.mainTransform3d?.position) && z.mainTransform3d.position.length === 3, 'Migrated zone must have campus mainTransform3d');
        assert.ok(Array.isArray(z.cardConfig?.kpis) && z.cardConfig.kpis.length >= 1, `Migrated zone ${z.name} must auto-populate real KPI tags`);
        const coordKey = `${z.mainPos2d.x},${z.mainPos2d.y}`;
        assert.equal(seenCoords.has(coordKey), false, `Auto-grid 2D coordinates must not overlap (${coordKey})`);
        seenCoords.add(coordKey);
      }

      // Idempotency check: second getScene() call returns identical 8 zones and 16 nodes
      const migratedAgain = dsMod.service.getScene(legacyScene.id);
      assert.equal(migratedAgain.zones.length, 8);
      assert.equal(migratedAgain.nodes.length, totalNodesAdded);
    });

    // =========================================================================
    // SECTION 3: ISA-18.2 Alarm Rollup, BAD/STALE KPI Safety, ERD Links & Origin Projection
    // =========================================================================
    console.log('\n[Section 3] ISA-18.2 Alarm Rollup, BAD/STALE KPI Safety & ERD Inter-Zone Links');

    await test('3.1 evaluateZoneCardKpis: missing/BAD/null/NaN -> "--- BAD" (never 0000.0), stale >15s -> "--- STALE"', async () => {
      const refNow = 1_700_000_000_000;
      const liveMap = new Map([
        ['TAG_BAD_Q', { value: 0, quality: 'BAD', timestampMs: refNow }],
        ['TAG_NULL', { value: null, quality: 'GOOD', timestampMs: refNow }],
        ['TAG_NAN', { value: Number.NaN, quality: 'GOOD', timestampMs: refNow }],
        ['TAG_STALE', { value: 88.8, quality: 'GOOD', timestampMs: refNow - 16_500 }],
        ['TAG_GOOD', { value: 42.56, quality: 'GOOD', timestampMs: refNow - 1_000 }],
      ]);

      const results = evaluateZoneCardKpis({
        cardConfig: {
          kpis: [
            { id: 'k1', label: 'Missing', tagKey: 'TAG_DOES_NOT_EXIST', unit: 'bar' },
            { id: 'k2', label: 'Bad Quality', tagKey: 'TAG_BAD_Q', unit: 'bar' },
            { id: 'k3', label: 'Null Val', tagKey: 'TAG_NULL', unit: '%' },
            { id: 'k4', label: 'NaN Val', tagKey: 'TAG_NAN', unit: 'C' },
            { id: 'k5', label: 'Stale Val', tagKey: 'TAG_STALE', unit: 'm3/h' },
            { id: 'k6', label: 'Good Val', tagKey: 'TAG_GOOD', unit: 'bar', decimals: 1 },
          ],
        },
        liveMap,
        nowMs: refNow,
      });

      const byId = Object.fromEntries(results.map((r) => [r.id, r]));
      for (const badId of ['k1', 'k2', 'k3', 'k4']) {
        assert.equal(byId[badId].quality, 'BAD', `${badId} must be BAD`);
        assert.equal(byId[badId].formatted, '--- BAD', `${badId} must format as "--- BAD", never "0000.0"`);
        assert.equal(byId[badId].value, null, `${badId} value must be null`);
      }

      assert.equal(byId.k5.quality, 'STALE');
      assert.equal(byId.k5.formatted, '--- STALE');
      assert.equal(byId.k5.value, null);

      assert.equal(byId.k6.quality, 'GOOD');
      assert.equal(byId.k6.formatted, '42.6 bar');
      assert.equal(byId.k6.value, 42.56);
    });

    let activeAlarmKey = null;

    await test('3.2 computeZoneAlarmRollup + GET /zones/summary + POST /alarms/ack (viewer 403 -> operator 200 -> solid)', async () => {
      // Populate Zone 1 & Zone 4 with real nodes, an active critical alarm on Zone 1, and an inter-zone pipe edge
      const nodeZ1 = dsMod.service.addNode(multiZoneSceneId, {
        nodeId: 'node-z1-pump',
        componentId: pumpComp.id,
        deviceId: 'dev-wtp-plc',
        layerId: zone1.layerId,
        label: 'WTP Intake Pump P-101',
        pos2d: { x: 180, y: 200, width: 120, height: 120 },
        transform3d: { position: [-6, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
      });

      const nodeZ4 = dsMod.service.addNode(multiZoneSceneId, {
        nodeId: 'node-z4-tank',
        componentId: tankComp.id,
        deviceId: 'dev-dist-plc',
        layerId: zone4.layerId,
        label: 'Zone 4 Header Tank T-401',
        pos2d: { x: 520, y: 200, width: 140, height: 140 },
        transform3d: { position: [6, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
      });

      const critBinding = dsMod.service.upsertBinding(multiZoneSceneId, nodeZ1.nodeId, {
        roleKey: 'fault_trip',
        tagKey: 'WTP_CRIT_FAULT',
        partKey: 'status_led',
        behaviorType: 'alarm_blink',
        config: { severity: 'critical', message: 'WTP Intake Pump Critical Trip' },
      });
      dsMod.service.upsertBinding(multiZoneSceneId, nodeZ4.nodeId, {
        roleKey: 'pressure',
        tagKey: 'DIST_PRESS_BAR',
        behaviorType: 'value_badge',
      });

      // Connect Zone 1 pump -> Zone 4 tank with a fluid pipe edge
      dsMod.service.addEdge(multiZoneSceneId, {
        edgeId: 'edge-z1-to-z4',
        fromNodeId: nodeZ1.nodeId,
        fromPortKey: 'outlet',
        toNodeId: nodeZ4.nodeId,
        toPortKey: 'inlet',
        medium: 'fluid',
        flowTagKey: 'WTP_FLOW_M3H',
      });

      // Pure unit check on computeZoneAlarmRollup (unacked -> blink, ▲ CRIT: 1)
      const pureUnacked = computeZoneAlarmRollup({
        zone: zone1,
        zoneNodes: [nodeZ1],
        bindings: [critBinding],
        liveMap: new Map([['WTP_CRIT_FAULT', { value: true, quality: 'GOOD', timestampMs: Date.now() }]]),
      });
      assert.equal(pureUnacked.criticalCount, 1);
      assert.equal(pureUnacked.unackedCount, 1);
      assert.equal(pureUnacked.blinkState, 'blink');
      assert.equal(pureUnacked.colorBlindLabel, '▲ CRIT: 1');

      // HTTP GET /scenes/:id/zones/summary before ACK
      const sumBefore = await httpJson(dsServer.baseUrl, `/api/design-studio/scenes/${multiZoneSceneId}/zones/summary`);
      assert.equal(sumBefore.status, 200, `zones/summary failed: ${sumBefore.text}`);
      const z1SumBefore = sumBefore.data.zones.find((z) => z.zoneId === zone1.zoneId);
      assert.ok(z1SumBefore, 'Zone 1 summary present');
      assert.equal(z1SumBefore.alarmRollup.blinkState, 'blink');
      assert.equal(z1SumBefore.alarmRollup.colorBlindLabel, '▲ CRIT: 1');
      assert.equal(z1SumBefore.alarmRollup.criticalCount, 1);
      assert.equal(z1SumBefore.alarmRollup.unackedCount, 1);
      assert.ok(z1SumBefore.alarmRollup.activeAlarms.length === 1);
      activeAlarmKey = z1SumBefore.alarmRollup.activeAlarms[0].alarmKey;

      // Also verify KPI BAD/STALE safety live in HTTP summary
      const kpiById = Object.fromEntries(z1SumBefore.kpis.map((k) => [k.id, k]));
      assert.equal(kpiById['kpi-flow'].formatted, '142.8 m3/h');
      assert.equal(kpiById['kpi-bad'].formatted, '--- BAD');
      assert.equal(kpiById['kpi-stale'].formatted, '--- STALE');

      // Viewer trying POST /alarms/ack -> 403 FORBIDDEN
      const viewerAck = await httpJson(dsServer.baseUrl, `/api/design-studio/scenes/${multiZoneSceneId}/alarms/ack`, {
        method: 'POST',
        headers: { 'x-test-role': 'viewer' },
        body: { alarmKey: activeAlarmKey },
      });
      assert.equal(viewerAck.status, 403, `Viewer alarm ack must return 403, got ${viewerAck.status}`);
      assert.equal(viewerAck.data.code, 'FORBIDDEN');

      // Operator calling POST /alarms/ack -> 200
      const opAck = await httpJson(dsServer.baseUrl, `/api/design-studio/scenes/${multiZoneSceneId}/alarms/ack`, {
        method: 'POST',
        headers: { 'x-test-role': 'operator' },
        body: { alarmKey: activeAlarmKey },
      });
      assert.equal(opAck.status, 200, `Operator alarm ack failed: ${opAck.text}`);
      assert.equal(opAck.data.ok, true);
      assert.equal(opAck.data.ack.alarmKey, activeAlarmKey);

      // Re-fetch GET /zones/summary -> blinkState flips to 'solid' while alarm stays active!
      const sumAfter = await httpJson(dsServer.baseUrl, `/api/design-studio/scenes/${multiZoneSceneId}/zones/summary`);
      assert.equal(sumAfter.status, 200);
      const z1SumAfter = sumAfter.data.zones.find((z) => z.zoneId === zone1.zoneId);
      assert.equal(z1SumAfter.alarmRollup.totalActive, 1, 'Alarm must remain active after ack');
      assert.equal(z1SumAfter.alarmRollup.ackedCount, 1);
      assert.equal(z1SumAfter.alarmRollup.unackedCount, 0);
      assert.equal(z1SumAfter.alarmRollup.blinkState, 'solid', 'Acknowledged active alarm must flip to solid');
      assert.equal(z1SumAfter.alarmRollup.colorBlindLabel, '▲ CRIT: 1');
    });

    await test('3.3 deriveInterZoneLinks: edge Zone 1 -> Zone 4 auto-derives ERD link, unaffected when Zone 4 card is dragged', async () => {
      const sceneBeforeDrag = dsMod.service.getScene(multiZoneSceneId);
      const linksBefore = deriveInterZoneLinks({
        zones: sceneBeforeDrag.zones,
        nodes: sceneBeforeDrag.nodes,
        edges: sceneBeforeDrag.edges,
        explicitInterlinks: sceneBeforeDrag.interlinks,
      });

      const trunkBefore = linksBefore.find(
        (l) => l.fromZoneId === zone1.zoneId && l.toZoneId === zone4.zoneId && l.medium === 'fluid'
      );
      assert.ok(trunkBefore, 'Expected auto-derived ERD link Zone 1 -> Zone 4 (fluid)');
      assert.equal(trunkBefore.derived, true);
      assert.equal(trunkBefore.count, 1);
      assert.deepEqual(trunkBefore.edgeIds, ['edge-z1-to-z4']);

      // Drag Zone 4 card far away to (1320, 640)
      const dragRes = await httpJson(dsServer.baseUrl, `/api/design-studio/scenes/${multiZoneSceneId}/zones/layout`, {
        method: 'PUT',
        body: {
          layouts: [
            { zoneId: zone4.zoneId, mainPos2d: { x: 1320, y: 640, width: 320, height: 220 } },
          ],
        },
      });
      assert.equal(dragRes.status, 200);

      // Re-check derived ERD links via HTTP summary
      const sumAfterDrag = await httpJson(dsServer.baseUrl, `/api/design-studio/scenes/${multiZoneSceneId}/zones/summary`);
      assert.equal(sumAfterDrag.status, 200);
      const trunkAfter = sumAfterDrag.data.interlinks.find(
        (l) => l.fromZoneId === zone1.zoneId && l.toZoneId === zone4.zoneId && l.medium === 'fluid'
      );
      assert.ok(trunkAfter, 'ERD link Zone 1 -> Zone 4 must remain intact after dragging Zone 4 card');
      assert.equal(trunkAfter.count, 1);
      assert.equal(trunkAfter.linkId, trunkBefore.linkId);

      // Also persist an explicit interlink so design-scene.json carries explicit interlinks too
      const explicitRes = await httpJson(dsServer.baseUrl, `/api/design-studio/scenes/${multiZoneSceneId}/interlinks`, {
        method: 'POST',
        body: {
          fromZoneId: zone1.zoneId,
          toZoneId: zone4.zoneId,
          medium: 'fluid',
          label: 'DN300 Main Transfer Header',
        },
      });
      assert.equal(explicitRes.status, 201, `Explicit interlink create failed: ${explicitRes.text}`);
    });

    await test('3.4 projectZoneNodesToLocalOrigin: non-mutating shift to (80, 80) / (0, y, 0)', async () => {
      const origNodes = [
        {
          nodeId: 'nA',
          pos2d: { x: 520, y: 340, width: 100, height: 80 },
          transform3d: { position: [25, 3.5, -14], rotation: [0, 0, 0], scale: [1, 1, 1] },
        },
        {
          nodeId: 'nB',
          pos2d: { x: 700, y: 460, width: 120, height: 90 },
          transform3d: { position: [33, 5.2, -6], rotation: [0, 1.57, 0], scale: [1, 1, 1] },
        },
      ];
      const origEdges = [
        {
          edgeId: 'eAB',
          fromNodeId: 'nA',
          toNodeId: 'nB',
          waypoints2d: [[600, 380], [650, 420]],
          waypoints3d: [[29, 4, -10]],
        },
      ];
      const snapshotBefore = JSON.stringify({ origNodes, origEdges });

      const projected = projectZoneNodesToLocalOrigin(origNodes, origEdges);

      // Verify zero mutation of inputs
      assert.equal(JSON.stringify({ origNodes, origEdges }), snapshotBefore, 'projectZoneNodesToLocalOrigin must NEVER mutate inputs');

      // Verify 2D shift to (80, 80)
      assert.equal(projected.nodes[0].pos2d.x, 80);
      assert.equal(projected.nodes[0].pos2d.y, 80);
      assert.equal(projected.nodes[1].pos2d.x, 260);
      assert.equal(projected.nodes[1].pos2d.y, 200);
      assert.deepEqual(projected.edges[0].waypoints2d, [[160, 120], [210, 160]]);

      // Verify 3D shift to (0, y, 0) preserving original Y elevations
      assert.deepEqual(projected.nodes[0].transform3d.position, [0, 3.5, 0]);
      assert.deepEqual(projected.nodes[1].transform3d.position, [8, 5.2, 8]);
      assert.deepEqual(projected.edges[0].waypoints3d, [[4, 4, 4]]);
    });

    // =========================================================================
    // SECTION 4: Full Portable Offline .ZIP Export + Isolated Zero-node_modules Boot + Kiosk Launcher Check
    // =========================================================================
    console.log('\n[Section 4] Portable .ZIP Export + Zero-node_modules Boot + Kiosk Launcher Check');

    const exportProjectId = 'proj-multizone-9';

    await test('4.1 Export real .ZIP with multi-zone scene + displayProfile (1366x768, touch) & extract outside repo', async () => {
      exportDpMod = createDisplayProfileModule({
        dataDir: path.join(workDir, 'dp-export-sqlite'),
      });
      exportDpMod.service.saveProfile(
        exportProjectId,
        {
          presetId: 'hd_1366',
          width: 1366,
          height: 768,
          inputProfile: 'touch',
          fitMode: 'contain',
        },
        { role: 'engineer', actor: 'release-engineer' }
      );

      const exported = await buildRunnableProjectZip({
        projectRoot: ROOT,
        project: {
          id: exportProjectId,
          name: 'Multi-Zone Portable Plant',
          type: 'scada',
          designMode: 'modular',
        },
        commConfig: {
          version: 1,
          devices: COMM_DEVICES,
          mappings: COMM_MAPPINGS,
        },
        featureConfig: {
          modules: {
            'real-time-overview': true,
            'design-studio': true,
          },
          designStudio: {
            enabled: true,
            viewMode: 'both',
          },
        },
        exportMode: 'standard',
        includeCatalog: false,
        designStudioService: dsMod.service,
        componentLibraryService: clMod.service,
        displayProfileService: exportDpMod.service,
      });

      assert.ok(Buffer.isBuffer(exported.zipBuffer) && exported.zipBuffer.length > 0);
      assert.equal(exported.manifest.hasDesignScene, true);
      assert.equal(
        listZipEntries(exported.zipBuffer).some((e) => e.name.startsWith('node_modules/')),
        false,
        'Standard portable ZIP must contain ZERO node_modules entries'
      );

      extractZipBuffer(exported.zipBuffer, isolatedZipDir);
      assert.equal(existsSync(path.join(isolatedZipDir, 'node_modules')), false, 'Isolated folder has ZERO node_modules');
    });

    await test('4.2 Verify extracted files: project.json displayProfile, design-scene.json zones/interlinks/alarmAcks, display-profile assets & START_RUNTIME.cmd kiosk launcher', async () => {
      // 1. project.json displayProfile
      const projectJson = JSON.parse(readFileSync(path.join(isolatedZipDir, 'project.json'), 'utf8'));
      assert.ok(projectJson.displayProfile, 'project.json must include displayProfile');
      assert.equal(projectJson.displayProfile.presetId, 'hd_1366');
      assert.equal(projectJson.displayProfile.width, 1366);
      assert.equal(projectJson.displayProfile.height, 768);
      assert.equal(projectJson.displayProfile.aspectRatio, '16:9');
      assert.equal(projectJson.displayProfile.inputProfile, 'touch');

      // 2. data/design-scene.json zones, interlinks, mainViewMode, alarmAcks
      const designBundle = JSON.parse(readFileSync(path.join(isolatedZipDir, 'data', 'design-scene.json'), 'utf8'));
      assert.equal(designBundle.scene.mainViewMode, 'cards');
      assert.equal(designBundle.scene.zones.length, 9, 'Exported design-scene.json must contain all 9 zones');
      assert.ok(Array.isArray(designBundle.scene.interlinks) && designBundle.scene.interlinks.length >= 1, 'Exported design-scene.json must include interlinks');
      assert.ok(Array.isArray(designBundle.scene.alarmAcks) && designBundle.scene.alarmAcks.length >= 1, 'Exported design-scene.json must include alarmAcks');
      const exportedZ1 = designBundle.scene.zones.find((z) => z.zoneId === zone1.zoneId);
      assert.equal(exportedZ1?.name, 'Water Intake & WTP');

      // 3. public/display-profile/{domain,presentation}/*
      const expectedDpFiles = [
        'public/display-profile/domain/screenPresets.js',
        'public/display-profile/domain/viewportScaler.js',
        'public/display-profile/domain/validators.js',
        'public/display-profile/presentation/styles.css',
        'public/display-profile/presentation/runtimeAutoFit.js',
        'public/display-profile/presentation/displayRatioModal.js',
        'public/display-profile/presentation/screenFrameOverlay.js',
      ];
      for (const rel of expectedDpFiles) {
        assert.ok(existsSync(path.join(isolatedZipDir, ...rel.split('/'))), `Missing exported file: ${rel}`);
      }

      // 4. START_RUNTIME.cmd kiosk launch (--app= + --start-maximized) + safe fallback
      const cmdText = readFileSync(path.join(isolatedZipDir, 'START_RUNTIME.cmd'), 'utf8');
      assert.ok(cmdText.includes('--app='), 'START_RUNTIME.cmd must include --app= kiosk launch flag');
      assert.ok(cmdText.includes('--start-maximized'), 'START_RUNTIME.cmd must include --start-maximized kiosk launch flag');
      assert.match(cmdText, /goto\s+:?run_server/i, 'START_RUNTIME.cmd must safely fall back to :run_server when no kiosk browser is installed');
      assert.ok(cmdText.includes('start "" "%RUNTIME_URL%"'), 'START_RUNTIME.cmd must fall back to default system browser when Edge/Chrome is absent');
      const npmBlock = cmdText.match(/call npm install[\s\S]*?\r?\n\)/);
      assert.ok(npmBlock, 'START_RUNTIME.cmd contains npm install block');
      assert.equal(/exit\s+\/b\s+1/i.test(npmBlock[0]), false, 'START_RUNTIME.cmd must not abort on offline npm install failure');
    });

    const runtimePort = await getFreePort();
    const runtimeBase = `http://127.0.0.1:${runtimePort}`;
    let runtimeLogs = '';
    let authCookie = '';

    await test('4.3 Boot isolated server/runtime-server.mjs (ZERO node_modules) & authenticate as seeded admin', async () => {
      runtimeProc = spawn(process.execPath, ['server/runtime-server.mjs'], {
        cwd: isolatedZipDir,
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

      const loginRes = await fetch(`${runtimeBase}/api/modules/rbac-admin/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: runtimeBase,
          'Sec-Fetch-Site': 'same-origin',
        },
        body: JSON.stringify({
          projectId: exportProjectId,
          username: DEFAULT_ADMIN_USER,
          password: DEFAULT_ADMIN_PASS,
        }),
      });
      const loginBody = await loginRes.text();
      assert.equal(loginRes.status, 200, `Admin login failed (${loginRes.status}): ${loginBody}`);
      const cookies = extractCookiePairs(loginRes.headers);
      assert.ok(cookies.length > 0, 'Expected session cookie from standalone login');
      authCookie = cookies.join('; ');
    });

    await test('4.4 Live isolated HTTP verification: bootstrap, /zones GET/POST, static display-profile & zone assets, path-traversal block', async () => {
      // 1. GET /api/runtime/bootstrap -> displayProfile (1366x768, touch)
      const bootRes = await httpJson(runtimeBase, '/api/runtime/bootstrap', {
        headers: { Cookie: authCookie },
      });
      assert.equal(bootRes.status, 200, `bootstrap failed: ${bootRes.text}`);
      assert.equal(bootRes.data.ok, true);
      assert.equal(bootRes.data.displayProfile?.width, 1366);
      assert.equal(bootRes.data.displayProfile?.height, 768);
      assert.equal(bootRes.data.displayProfile?.inputProfile, 'touch');

      // 2. GET /api/modules/design-studio/zones -> 200 with all 9 zones & mainViewMode: 'cards'
      const zonesGet = await httpJson(runtimeBase, '/api/modules/design-studio/zones', {
        headers: { Cookie: authCookie },
      });
      assert.equal(zonesGet.status, 200, `GET /zones failed: ${zonesGet.text}`);
      assert.equal(zonesGet.data.ok, true);
      assert.equal(zonesGet.data.mainViewMode, 'cards');
      assert.equal(zonesGet.data.zones.length, 9);
      assert.ok(Array.isArray(zonesGet.data.interlinks) && zonesGet.data.interlinks.length >= 1);
      assert.ok(Array.isArray(zonesGet.data.alarmAcks) && zonesGet.data.alarmAcks.length >= 1);

      // 3. POST /api/modules/design-studio/zones -> 405 (read-only standalone)
      const zonesPost = await httpJson(runtimeBase, '/api/modules/design-studio/zones', {
        method: 'POST',
        headers: {
          Cookie: authCookie,
          Origin: runtimeBase,
          'Sec-Fetch-Site': 'same-origin',
        },
        body: { name: 'Injected Zone' },
      });
      assert.equal(zonesPost.status, 405, `Expected 405 on POST /zones in standalone runtime, got ${zonesPost.status}`);

      // 4. Static assets MUST all return 200
      const requiredStaticPaths = [
        { p: '/display-profile/presentation/styles.css', typeHint: 'text/css' },
        { p: '/display-profile/presentation/runtimeAutoFit.js', typeHint: 'javascript' },
        { p: '/modules/design-studio/ui/zoneCardsView.js', typeHint: 'javascript' },
        { p: '/modules/design-studio/domain/zoneEngine.js', typeHint: 'javascript' },
      ];
      for (const { p, typeHint } of requiredStaticPaths) {
        const res = await fetch(`${runtimeBase}${p}`, {
          headers: { Cookie: authCookie },
        });
        const body = await res.text();
        assert.equal(res.status, 200, `Expected 200 on ${p}, got ${res.status} (${body.slice(0, 160)})`);
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        assert.ok(ct.includes(typeHint), `Expected Content-Type containing "${typeHint}" for ${p}, got "${ct}"`);
      }

      // 5. Path-traversal probe /display-profile/..%2f..%2fproject.json MUST be blocked (400/403/404)
      const traversalRes = await rawHttpRequest({
        port: runtimePort,
        method: 'GET',
        rawPath: '/display-profile/..%2f..%2fproject.json',
        headers: { Cookie: authCookie },
      });
      assert.ok(
        traversalRes.status === 400 || traversalRes.status === 403 || traversalRes.status === 404,
        `Path traversal probe must return 400/403/404, got ${traversalRes.status}`
      );
      assert.equal(
        traversalRes.text.includes('merge-scada-runtime.v1'),
        false,
        'Path traversal response must NEVER leak project.json content'
      );
    });
  } finally {
    await stopChild(runtimeProc);
    if (dpServer1) await dpServer1.close();
    if (dpServer2) await dpServer2.close();
    if (dsServer) await dsServer.close();
    try { dpMod1?.close(); } catch {}
    try { dpMod2?.close(); } catch {}
    try { exportDpMod?.close(); } catch {}
    try { dsMod?.close(); } catch {}
    try { dsModReload?.close(); } catch {}
    try { clMod?.close(); } catch {}
    unregisterRuntimeDesignServices(ROOT);
    rmSync(workDir, { recursive: true, force: true });
    rmSync(isolatedZipDir, { recursive: true, force: true });
  }

  console.log('\n==========================================================================');
  console.log(`  RESULT: ${passed} passed, ${failed} failed`);
  console.log('==========================================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('\nUNHANDLED E2E SUITE ERROR:', err);
  process.exit(1);
});
