/**
 * ============================================================================
 * VERIFICATION SUITE: verify-startup-view-e2e.mjs
 * ============================================================================
 * End-to-end verification of the isolated `modules/startup-view/` clean-layer
 * architecture:
 *   1. Pure Domain Contract, Security Validation & Deterministic Fallback Resolver
 *   2. Feature Config Contract (`normalizeFeatureConfig`) & SQLite Persistence
 *   3. Portable Runnable ZIP Export (`buildRunnableProjectZip`) + Syntax Check
 *   4. Live Isolated Standalone Runtime Boot, HTTP Static Serving & Bootstrap API
 */

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_STARTUP_VIEW,
  buildDesignZoneTargetId,
  buildStartupViewOptions,
  describeStartupViewTarget,
  extractDesignZoneIdFromTarget,
  normalizeDesignZoneSummaries,
  normalizeStartupTargetViewId,
  normalizeStartupViewConfig,
  resolveRuntimeStartupView,
  sanitizeStartupZoneId,
} from '../modules/startup-view/domain/startupViewContract.js';
import { renderStartupViewPicker } from '../modules/startup-view/presentation/startupViewPicker.js';
import { normalizeFeatureConfig } from '../modules/_core/moduleContracts.mjs';
import { createRuntimeDb } from '../modules/_core/runtimeDb.mjs';
import { createFeatureProjectStore } from '../modules/_core/featureProjectStore.mjs';
import { buildRunnableProjectZip } from '../modules/_core/exportRuntimeZip.mjs';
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

async function waitForHealth(baseUrl, timeoutMs = 20000, getLogs = () => '') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`, { cache: 'no-store' });
      if (res.ok) {
        const json = await res.json();
        if (json?.ok && json?.status !== 'initializing') return json;
      }
    } catch {
      // Server still booting
    }
    await sleep(200);
  }
  throw new Error(`Standalone runtime at ${baseUrl} did not become healthy within ${timeoutMs}ms.\nLogs:\n${getLogs()}`);
}

async function loginStandaloneAdmin(baseUrl, projectId) {
  const res = await fetch(`${baseUrl}/api/modules/rbac-admin/auth/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: baseUrl,
      'Sec-Fetch-Site': 'same-origin',
    },
    body: JSON.stringify({
      projectId,
      username: DEFAULT_ADMIN_USER,
      password: DEFAULT_ADMIN_PASS,
    }),
  });
  const body = await res.json();
  assert.equal(res.status, 200, `Admin login failed: ${JSON.stringify(body)}`);
  const setCookie = res.headers.get('set-cookie') || '';
  const cookiePair = setCookie.split(';')[0];
  assert.ok(cookiePair && cookiePair.includes('='), 'Expected session cookie from standalone login');
  return cookiePair;
}

console.log('\n=== 1. Pure Domain Contract, Security & Resolver Tests ===');

await test('Default startupView config is auto target + left sidebar collapsed', () => {
  assert.deepEqual(normalizeStartupViewConfig(null), {
    version: 1,
    targetViewId: null,
    sidebarCollapsed: true,
  });
  assert.deepEqual(normalizeStartupViewConfig(undefined), DEFAULT_STARTUP_VIEW);
  assert.deepEqual(normalizeStartupViewConfig({}), {
    version: 1,
    targetViewId: null,
    sidebarCollapsed: true,
  });
});

await test('Canonicalizes shorthand aliases and allowlisted static views', () => {
  assert.equal(normalizeStartupTargetViewId('real-time-overview'), 'real-time-overview');
  assert.equal(normalizeStartupTargetViewId('ask-ai'), 'ask-ai');
  assert.equal(normalizeStartupTargetViewId('historian'), 'historian');
  assert.equal(normalizeStartupTargetViewId('trends'), 'trends:single');
  assert.equal(normalizeStartupTargetViewId('trends:multi'), 'trends:multi');
  assert.equal(normalizeStartupTargetViewId('design-studio'), 'design-studio:main');
  assert.equal(normalizeStartupTargetViewId('design-studio:main'), 'design-studio:main');
  assert.equal(normalizeStartupTargetViewId('auto'), null);
});

await test('Validates dynamic Design Studio zone target IDs safely', () => {
  assert.equal(sanitizeStartupZoneId('z01-water-intake'), 'z01-water-intake');
  assert.equal(buildDesignZoneTargetId('Z02_Boiler'), 'design-studio:zone:Z02_Boiler');
  assert.equal(extractDesignZoneIdFromTarget('design-studio:zone:Z02_Boiler'), 'Z02_Boiler');
  assert.equal(normalizeStartupTargetViewId('design-studio:zone:Z02_Boiler'), 'design-studio:zone:Z02_Boiler');
});

await test('Security: rejects privileged admin views, XSS, path traversal, and prototype pollution', () => {
  assert.equal(normalizeStartupTargetViewId('admin-dashboard'), null);
  assert.equal(normalizeStartupTargetViewId('user-management'), null);
  assert.equal(normalizeStartupTargetViewId('role-management'), null);
  assert.equal(normalizeStartupTargetViewId('__proto__'), null);
  assert.equal(normalizeStartupTargetViewId('constructor'), null);
  assert.equal(normalizeStartupTargetViewId('prototype'), null);
  assert.equal(normalizeStartupTargetViewId('design-studio:zone:__proto__'), null);
  assert.equal(normalizeStartupTargetViewId('design-studio:zone:../etc/passwd'), null);
  assert.equal(normalizeStartupTargetViewId('design-studio:zone:<script>alert(1)</script>'), null);
  assert.equal(normalizeStartupTargetViewId(`design-studio:zone:${'a'.repeat(120)}`), null);
});

await test('Builder options respect enabled modules and dynamic zones', () => {
  const groups = buildStartupViewOptions({
    enabledModules: {
      'real-time-overview': true,
      historian: true,
      'ask-ai': false,
      'design-studio': true,
    },
    designZones: [
      { id: 'z02', name: 'Z02 · Boiler House', order: 2 },
      { id: 'z01', name: 'Z01 · Water Intake', order: 1 },
    ],
    designViewMode: '3d',
  });

  const flatIds = groups.flatMap((g) => g.options.map((o) => o.id));
  assert.ok(flatIds.includes('real-time-overview'));
  assert.ok(flatIds.includes('historian'));
  assert.ok(!flatIds.includes('ask-ai'), 'Disabled ask-ai must not appear in options');
  assert.ok(flatIds.includes('design-studio:main'));
  assert.ok(flatIds.includes('design-studio:zone:z01'));
  assert.ok(flatIds.includes('design-studio:zone:z02'));

  const designGroup = groups.find((g) => g.group === 'Design (2D / 3D Studio)');
  assert.ok(designGroup);
  assert.equal(designGroup.options[0].label, 'Main Plant View (3D Studio)');
  assert.equal(designGroup.options[1].id, 'design-studio:zone:z01', 'Zones must be sorted by order');
  assert.equal(describeStartupViewTarget('design-studio:zone:z02', [{ id: 'z02', name: 'Z02 · Boiler House' }]), 'Design Zone · Z02 · Boiler House');
});

await test('Resolver opens configured static view, main plant view, and single zone cleanly', () => {
  const mods = [{ id: 'real-time-overview' }, { id: 'historian' }, { id: 'ask-ai' }, { id: 'design-studio' }];
  const zones = normalizeDesignZoneSummaries([
    { id: 'z01', name: 'Zone 1', order: 1 },
    { id: 'z02', name: 'Zone 2', order: 2 },
  ]);

  const rAuto = resolveRuntimeStartupView({ startupView: null, enabledModules: mods, designZones: zones });
  assert.equal(rAuto.viewId, 'real-time-overview');
  assert.equal(rAuto.sidebarCollapsed, true);
  assert.equal(rAuto.fallbackUsed, false);

  const rAskAi = resolveRuntimeStartupView({
    startupView: { targetViewId: 'ask-ai', sidebarCollapsed: true },
    enabledModules: mods,
    designZones: zones,
  });
  assert.equal(rAskAi.viewId, 'ask-ai');
  assert.equal(rAskAi.sidebarCollapsed, true);
  assert.equal(rAskAi.fallbackUsed, false);

  const rZone = resolveRuntimeStartupView({
    startupView: { targetViewId: 'design-studio:zone:z02', sidebarCollapsed: true },
    enabledModules: mods,
    designZones: zones,
  });
  assert.equal(rZone.viewId, 'design-studio:zone:z02');
  assert.equal(rZone.reason, 'configured-design-zone');
  assert.equal(rZone.fallbackUsed, false);

  const rExpanded = resolveRuntimeStartupView({
    startupView: { targetViewId: 'historian', sidebarCollapsed: false },
    enabledModules: mods,
    designZones: zones,
  });
  assert.equal(rExpanded.viewId, 'historian');
  assert.equal(rExpanded.sidebarCollapsed, false);
});

await test('Resolver falls back deterministically for deleted zone, disabled module, and RBAC denial', () => {
  const mods = [{ id: 'real-time-overview' }, { id: 'historian' }, { id: 'design-studio' }];
  const zones = [{ id: 'z01', name: 'Zone 1', order: 1 }];

  // Deleted zone -> degrades cleanly to Design Studio Main Plant View
  const rMissingZone = resolveRuntimeStartupView({
    startupView: { targetViewId: 'design-studio:zone:z99-deleted' },
    enabledModules: mods,
    designZones: zones,
  });
  assert.equal(rMissingZone.viewId, 'design-studio:main');
  assert.equal(rMissingZone.fallbackUsed, true);
  assert.equal(rMissingZone.reason, 'zone-missing-fallback-main-plant');

  // Disabled module -> falls back to first enabled visible module
  const rDisabled = resolveRuntimeStartupView({
    startupView: { targetViewId: 'ask-ai' },
    enabledModules: mods,
    designZones: zones,
  });
  assert.equal(rDisabled.viewId, 'real-time-overview');
  assert.equal(rDisabled.fallbackUsed, true);
  assert.equal(rDisabled.reason, 'module-disabled-fallback');

  // RBAC unauthorized -> falls back to first authorized module
  const rUnauthorized = resolveRuntimeStartupView({
    startupView: { targetViewId: 'historian' },
    enabledModules: mods,
    designZones: zones,
    canUserSeeNav: (id) => id === 'real-time-overview',
  });
  assert.equal(rUnauthorized.viewId, 'real-time-overview');
  assert.equal(rUnauthorized.fallbackUsed, true);
  assert.equal(rUnauthorized.reason, 'unauthorized-fallback');
});

console.log('\n=== 2. Feature Config Contract & SQLite Persistence Tests ===');

await test('normalizeFeatureConfig + featureProjectStore persist startupView without schema changes', () => {
  const legacy = normalizeFeatureConfig({ modules: { 'real-time-overview': true } });
  assert.deepEqual(legacy.startupView, {
    version: 1,
    targetViewId: null,
    sidebarCollapsed: true,
  });

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'ngx-sv-store-'));
  try {
    const runtimeDb = createRuntimeDb({ dataDir: tmpDir });
    const store = createFeatureProjectStore({ runtimeDb });
    store.saveProjectFeatureConfig(
      'proj-sv-1',
      {
        modules: {
          'real-time-overview': true,
          historian: true,
          'ask-ai': true,
          'design-studio': true,
        },
        startupView: {
          targetViewId: 'design-studio:zone:z02-boiler',
          sidebarCollapsed: true,
        },
      },
      'Configure Boiler Zone as default startup screen',
    );
    const reloaded = store.getProjectFeatureConfig('proj-sv-1');
    assert.equal(reloaded.configured, true);
    assert.deepEqual(reloaded.config.startupView, {
      version: 1,
      targetViewId: 'design-studio:zone:z02-boiler',
      sidebarCollapsed: true,
    });
    runtimeDb.close?.();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

console.log('\n=== 3. Portable ZIP Export + Live Isolated Standalone Runtime Boot E2E ===');

await test('Runnable ZIP bundles startup-view domain, starts collapsed by default, and serves live bootstrap config', async () => {
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'ngx-sv-rt-'));
  let child = null;

  try {
    const projectId = 'proj-startup-view-e2e';
    const sampleScene = {
      id: 'scene-sv-e2e',
      projectId,
      name: 'Startup View Plant',
      viewMode: '3d',
      mainViewMode: 'cards',
      nodes: [
        {
          id: 'node-pump-1',
          name: 'Feed Pump 1',
          type: 'pump',
          zoneId: 'z02-boiler',
          x: 100,
          y: 100,
          position: [0, 0, 0],
        },
      ],
      edges: [],
      bindings: [],
      zones: [
        { id: 'z01-intake', name: 'Z01 · Water Intake', order: 1 },
        { id: 'z02-boiler', name: 'Z02 · Steam Boiler House', order: 2 },
      ],
      interlinks: [],
    };

    const zipResult = await buildRunnableProjectZip({
      projectRoot: ROOT,
      project: { id: projectId, name: 'Client Startup View Plant', type: 'industrial' },
      commConfig: {
        version: 1,
        devices: [
          { id: 'plc-1', name: 'PLC-Boiler', protocol: 'modbus-tcp', host: '127.0.0.1', port: 502 },
        ],
        mappings: [
          { tag: 'BOILER_TEMP', deviceId: 'plc-1', type: 'float32', address: 40001, enabled: true },
        ],
      },
      featureConfig: {
        modules: {
          'real-time-overview': true,
          alarms: true,
          historian: true,
          'design-studio': true,
        },
        designStudio: { enabled: true, viewMode: '3d' },
        startupView: {
          targetViewId: 'design-studio:zone:z02-boiler',
          sidebarCollapsed: true,
        },
      },
      designScene: sampleScene,
      exportMode: 'standard',
      includeCatalog: false,
    });

    const entryNames = listZipEntries(zipResult.zipBuffer).map((e) => e.name);
    assert.ok(entryNames.includes('modules/startup-view/domain/startupViewContract.js'), 'ZIP must bundle Node startup-view domain');
    assert.ok(entryNames.includes('public/startup-view/domain/startupViewContract.js'), 'ZIP must bundle browser startup-view domain');

    const extractDir = path.join(tmpRoot, 'runtime');
    extractZipBuffer(zipResult.zipBuffer, extractDir);

    // 1. Static syntax check on generated standalone server/runtime-server.mjs and public/js/runtime-app.js
    for (const rel of ['server/runtime-server.mjs', 'public/js/runtime-app.js', 'public/startup-view/domain/startupViewContract.js']) {
      const check = spawnSync(process.execPath, ['--check', path.join(extractDir, rel)], { encoding: 'utf8' });
      assert.equal(check.status, 0, `Syntax check failed for ${rel}:\n${check.stderr}`);
    }

    // 2. Verify initial HTML starts with left sidebar collapsed & buttons inactive (zero initial flash)
    const html = readFileSync(path.join(extractDir, 'public/index.html'), 'utf8');
    assert.ok(html.includes('<aside class="tia-sidebar collapsed" id="rtSidebar"'), 'Initial HTML sidebar must start collapsed');
    assert.ok(!html.includes('class="tia-tb-btn active" id="rtSidebarToggleBtn"'), 'Toolbar Project Tree button must not start active');
    assert.ok(!html.includes('class="tia-rail-tab active" id="rtRailTreeBtn"'), 'Left rail Project Tree tab must not start active');

    // 2b. Verify default chromeless Fullscreen flags in START_RUNTIME.cmd, start-runtime.sh, and runtime-app.js
    const startCmd = readFileSync(path.join(extractDir, 'START_RUNTIME.cmd'), 'utf8');
    assert.ok(startCmd.includes('--app="%RUNTIME_URL%" --start-maximized --start-fullscreen'), 'START_RUNTIME.cmd must launch chromeless fullscreen app mode');
    const startSh = readFileSync(path.join(extractDir, 'start-runtime.sh'), 'utf8');
    assert.ok(startSh.includes('--app="${RUNTIME_URL}" --start-maximized --start-fullscreen'), 'start-runtime.sh must launch chromeless fullscreen app mode');
    const runtimeAppJs = readFileSync(path.join(extractDir, 'public/js/runtime-app.js'), 'utf8');
    assert.ok(runtimeAppJs.includes('enterRuntimeFullscreen'), 'runtime-app.js must include enterRuntimeFullscreen controller');
    assert.ok(runtimeAppJs.includes('handleFirstUserGestureForFullscreen'), 'runtime-app.js must arm first user gesture fullscreen fallback');
    assert.ok(runtimeAppJs.includes("evt.key === 'Escape'"), 'runtime-app.js must respect ESC and never re-hijack fullscreen');

    // 3. Verify project.json carries normalized startupView cleanly
    const projectJson = JSON.parse(readFileSync(path.join(extractDir, 'project.json'), 'utf8'));
    assert.deepEqual(projectJson.featureConfig.startupView, {
      version: 1,
      targetViewId: 'design-studio:zone:z02-boiler',
      sidebarCollapsed: true,
    });

    // 4. Boot the actual isolated standalone server/runtime-server.mjs (ZERO node_modules) and verify live endpoints
    const port = await getFreePort();
    const baseUrl = `http://127.0.0.1:${port}`;

    let stdoutLog = '';
    let stderrLog = '';
    child = spawn(process.execPath, ['server/runtime-server.mjs'], {
      cwd: extractDir,
      env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    child.stdout.on('data', (chunk) => { stdoutLog += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk) => { stderrLog += chunk.toString('utf8'); });

    await waitForHealth(baseUrl, 15000, () => `STDOUT:\n${stdoutLog}\nSTDERR:\n${stderrLog}`);

    // Verify static serving of startup-view domain contract & initial collapsed HTML
    const contractRes = await fetch(`${baseUrl}/startup-view/domain/startupViewContract.js`);
    assert.equal(contractRes.status, 200, 'Expected HTTP 200 for /startup-view/domain/startupViewContract.js');
    const contractJs = await contractRes.text();
    assert.ok(contractJs.includes('resolveRuntimeStartupView'), 'Served JS must export resolveRuntimeStartupView');

    const rootHtmlRes = await fetch(`${baseUrl}/`);
    assert.equal(rootHtmlRes.status, 200);
    const rootHtml = await rootHtmlRes.text();
    assert.ok(rootHtml.includes('class="tia-sidebar collapsed" id="rtSidebar"'), 'Live served index.html must have collapsed sidebar');

    // Authenticate and verify /api/runtime/bootstrap + /api/modules/design-studio/zones
    const cookie = await loginStandaloneAdmin(baseUrl, projectId);
    const bootRes = await fetch(`${baseUrl}/api/runtime/bootstrap`, {
      headers: { Cookie: cookie },
    });
    assert.equal(bootRes.status, 200);
    const bootData = await bootRes.json();
    assert.equal(bootData.ok, true);
    assert.deepEqual(bootData.startupView, {
      version: 1,
      targetViewId: 'design-studio:zone:z02-boiler',
      sidebarCollapsed: true,
    });

    const zonesRes = await fetch(`${baseUrl}/api/modules/design-studio/zones`, {
      headers: { Cookie: cookie },
    });
    assert.equal(zonesRes.status, 200);
    const zonesData = await zonesRes.json();
    const liveZones = Array.isArray(zonesData?.zones) ? zonesData.zones : [];
    assert.ok(liveZones.some((z) => (z.id || z.zoneId) === 'z02-boiler'), 'Live runtime must serve bundled z02-boiler zone');

    // Run exact pure resolver against live bootstrap + live zones payload
    const liveResolution = resolveRuntimeStartupView({
      startupView: bootData.startupView,
      enabledModules: bootData.enabledModules,
      designZones: liveZones,
      canUserSeeNav: () => true,
      isAdmin: true,
    });
    assert.equal(liveResolution.viewId, 'design-studio:zone:z02-boiler');
    assert.equal(liveResolution.sidebarCollapsed, true);
    assert.equal(liveResolution.fallbackUsed, false);

    assert.equal(stderrLog.includes('SyntaxError'), false, `Unexpected runtime stderr: ${stderrLog}`);
  } finally {
    if (child && !child.killed) {
      child.kill('SIGTERM');
      await sleep(300);
      if (!child.killed) child.kill('SIGKILL');
    }
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

console.log('\n=== 4. Presentation Layer & Zero Cross-Module Dependency Audit ===');

await test('Zero cross-module imports inside modules/startup-view/ and modules/feature-builder/service.mjs', () => {
  const domainSrc = readFileSync(path.join(ROOT, 'modules/startup-view/domain/startupViewContract.js'), 'utf8');
  assert.equal(/^\s*import\s+/m.test(domainSrc), false, 'Pure startup-view domain must have ZERO imports');

  const pickerSrc = readFileSync(path.join(ROOT, 'modules/startup-view/presentation/startupViewPicker.js'), 'utf8');
  const pickerImports = [...pickerSrc.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
  assert.deepEqual(pickerImports, ['../domain/startupViewContract.js'], 'Picker may ONLY import its own domain layer');

  const fbServiceSrc = readFileSync(path.join(ROOT, 'modules/feature-builder/service.mjs'), 'utf8');
  const fbSiblingImports = [...fbServiceSrc.matchAll(/from\s+['"]\.\.\/(?!_core\/)([^'"]+)['"]/g)];
  assert.equal(fbSiblingImports.length, 0, 'feature-builder/service.mjs must have ZERO sibling-module imports');
});

await test('Presentation picker escapes HTML/XSS cleanly, defaults sidebar collapsed, and warns on stale selection', () => {
  const listeners = new Map();
  const mockContainer = {
    innerHTML: '',
    querySelector(sel) {
      return {
        value: sel === '[data-sv-target-select]' ? 'historian' : 'collapsed',
        addEventListener(ev, fn) { listeners.set(`${sel}:${ev}`, fn); },
      };
    },
  };

  let emitted = null;
  renderStartupViewPicker(mockContainer, {
    startupView: { targetViewId: 'ask-ai', sidebarCollapsed: true },
    enabledModules: { 'real-time-overview': true, historian: true, 'design-studio': true, 'ask-ai': false },
    designZones: [{ id: 'z01', name: 'Zone <script>alert(1)</script>', order: 1 }],
    designViewMode: '3d',
    onChange: (next) => { emitted = next; },
  });

  assert.ok(mockContainer.innerHTML.includes('FALLBACK WARNING'), 'Must warn when saved target module is disabled');
  assert.ok(!mockContainer.innerHTML.includes('<script>alert(1)</script>'), 'Must HTML-escape zone names against XSS');
  assert.ok(mockContainer.innerHTML.includes('Zone &lt;script&gt;alert(1)&lt;/script&gt;'), 'Escaped zone label must render safely');
  assert.ok(mockContainer.innerHTML.includes('value="collapsed" selected'), 'Collapsed sidebar option must be selected by default');

  // Trigger simulated change event and verify normalized payload emission
  listeners.get('[data-sv-target-select]:change')?.();
  assert.deepEqual(emitted, { version: 1, targetViewId: 'historian', sidebarCollapsed: true });
});

console.log(`\nSummary: ${passed} passed, ${failed} failed.`);
if (failed > 0) {
  process.exitCode = 1;
}
