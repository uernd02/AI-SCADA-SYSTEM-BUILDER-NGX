// Unit & Clean-Layer Architecture Verification Suite
// Covers:
//   1. Strict clean-layer import & runtime-environment boundaries for:
//      - modules/workspace-splitter/{domain,infrastructure,presentation}
//      - modules/feature-builder/{domain,application,presentation}
//      - Browser-loaded extension hygiene (.js / .css only, zero .mjs)
//   2. Functional unit tests for:
//      - splitterBounds.js
//      - splitterStorageAdapter.js
//      - featureWorkspaceLayout.js
//      - runtimePreviewHost.js
//      - exportDropdown.js (HTML & noop controller contracts)
//      - runtimePreviewFrame.js (HTML & noop controller contracts)
//   3. Packaging & Secret Hygiene checks via exportRuntimeZip.mjs & bundlePolicy.mjs

import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as workspaceSplitterFacade from '../modules/workspace-splitter/index.js';
import {
  normalizeSplitterBounds,
  resolveEffectiveBounds,
  clampSplitSize,
  resolveNextSizeFromPointer,
  resolveNextSizeFromKey,
  computeRatio,
  sizeFromRatio,
} from '../modules/workspace-splitter/domain/splitterBounds.js';
import { createSplitterStorageAdapter } from '../modules/workspace-splitter/infrastructure/splitterStorageAdapter.js';
import {
  DEFAULT_BOTTOM_PANEL_HEIGHT,
  MIN_BOTTOM_PANEL_HEIGHT,
  MIN_PREVIEW_HEIGHT,
  VALID_EXPORT_MODES,
  VALID_PREVIEW_THEMES,
  VALID_DESIGN_VIEW_MODES,
  FEATURE_PREVIEW_CATALOG,
  normalizeExportMode,
  normalizePreviewTheme,
  normalizeDesignViewMode,
  clampBottomPanelHeight,
  getBottomPanelTabs,
  resolveActiveBottomTab,
  resolvePreviewSpec,
} from '../modules/feature-builder/domain/featureWorkspaceLayout.js';
import { createRuntimePreviewHost } from '../modules/feature-builder/application/runtimePreviewHost.js';
import {
  EXPORT_DROPDOWN_STYLES,
  renderExportDropdownHtml,
  wireExportDropdown,
} from '../modules/feature-builder/presentation/exportDropdown.js';
import {
  RUNTIME_PREVIEW_FRAME_STYLES,
  renderRuntimePreviewFrameHtml,
  wireRuntimePreviewFrame,
} from '../modules/feature-builder/presentation/runtimePreviewFrame.js';
import { assertSafeExportEntries } from '../modules/_core/exportRuntimeZip.mjs';
import {
  validateBundleRelativePath,
  assertNoEmbeddedPrivateKeyContent,
} from '../packaging/hardened-installer/domain/bundlePolicy.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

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
  }
}

function readRel(relPath) {
  const abs = path.join(ROOT, relPath);
  assert.ok(existsSync(abs), `Expected file to exist: ${relPath}`);
  return readFileSync(abs, 'utf8');
}

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1');
}

function extractStaticImports(source) {
  const code = stripComments(source);
  const specs = [];
  const staticRe = /(?:^|\n)\s*import\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
  let m;
  while ((m = staticRe.exec(code)) !== null) {
    specs.push(m[1]);
  }
  const reExportRe = /(?:^|\n)\s*export\s+[\s\S]*?\s+from\s+['"]([^'"]+)['"]/g;
  while ((m = reExportRe.exec(code)) !== null) {
    specs.push(m[1]);
  }
  return specs;
}

function extractDynamicImports(source) {
  const code = stripComments(source);
  const matches = [];
  const dynRe = /\bimport\s*\(([^)]*)\)/g;
  let m;
  while ((m = dynRe.exec(code)) !== null) {
    matches.push(m[1].trim());
  }
  return matches;
}

function hasRequireCall(source) {
  const code = stripComments(source);
  return /\brequire\s*\(/.test(code);
}

function walkFiles(dirAbs) {
  const out = [];
  if (!existsSync(dirAbs)) return out;
  for (const entry of readdirSync(dirAbs)) {
    const full = path.join(dirAbs, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...walkFiles(full));
    } else if (st.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
    _map: map,
  };
}

console.log('=== Feature Workspace Split UI & Workspace Splitter Verification ===');

// ---------------------------------------------------------------------------
// 1. Clean-Layer Architecture & Import Boundary Tests
// ---------------------------------------------------------------------------

await runTest('Arch 1.1: workspace-splitter/domain/splitterBounds.js has ZERO imports & ZERO DOM/window/localStorage refs', () => {
  const src = readRel('modules/workspace-splitter/domain/splitterBounds.js');
  const code = stripComments(src);

  assert.deepEqual(extractStaticImports(src), [], 'splitterBounds.js must have ZERO static imports');
  assert.deepEqual(extractDynamicImports(src), [], 'splitterBounds.js must have ZERO dynamic imports');
  assert.equal(hasRequireCall(src), false, 'splitterBounds.js must not call require()');

  for (const forbidden of ['document', 'window', 'localStorage', 'sessionStorage', 'HTMLElement', 'ResizeObserver', 'fetch']) {
    const re = new RegExp(`\\b${forbidden}\\b`);
    assert.equal(re.test(code), false, `splitterBounds.js must not reference "${forbidden}"`);
  }
});

await runTest('Arch 1.2: workspace-splitter/infrastructure/splitterStorageAdapter.js has ZERO DOM/domain imports', () => {
  const src = readRel('modules/workspace-splitter/infrastructure/splitterStorageAdapter.js');
  const code = stripComments(src);

  assert.deepEqual(extractStaticImports(src), [], 'splitterStorageAdapter.js must have ZERO static imports');
  assert.deepEqual(extractDynamicImports(src), [], 'splitterStorageAdapter.js must have ZERO dynamic imports');
  assert.equal(hasRequireCall(src), false, 'splitterStorageAdapter.js must not call require()');

  for (const forbidden of ['document', 'HTMLElement', 'querySelector', 'splitterBounds']) {
    const re = new RegExp(`\\b${forbidden}\\b`);
    assert.equal(re.test(code), false, `splitterStorageAdapter.js must not reference "${forbidden}"`);
  }
});

await runTest('Arch 1.3: workspace-splitter/presentation/splitterController.js imports ONLY ../domain/splitterBounds.js', () => {
  const src = readRel('modules/workspace-splitter/presentation/splitterController.js');
  const code = stripComments(src);

  assert.deepEqual(
    extractStaticImports(src),
    ['../domain/splitterBounds.js'],
    'splitterController.js must import ONLY ../domain/splitterBounds.js'
  );
  assert.deepEqual(extractDynamicImports(src), [], 'splitterController.js must have ZERO dynamic imports');
  assert.equal(hasRequireCall(src), false, 'splitterController.js must not call require()');
  assert.equal(/\blocalStorage\b/.test(code), false, 'splitterController.js must not access localStorage directly');
});

await runTest('Arch 1.4: feature-builder/domain/featureWorkspaceLayout.js has ZERO imports & ZERO DOM/window/fetch refs', () => {
  const src = readRel('modules/feature-builder/domain/featureWorkspaceLayout.js');
  const code = stripComments(src);

  assert.deepEqual(extractStaticImports(src), [], 'featureWorkspaceLayout.js must have ZERO static imports');
  assert.deepEqual(extractDynamicImports(src), [], 'featureWorkspaceLayout.js must have ZERO dynamic imports');
  assert.equal(hasRequireCall(src), false, 'featureWorkspaceLayout.js must not call require()');

  for (const forbidden of ['document', 'window', 'fetch', 'localStorage', 'sessionStorage', 'setTimeout', 'setInterval']) {
    const re = new RegExp(`\\b${forbidden}\\b`);
    assert.equal(re.test(code), false, `featureWorkspaceLayout.js must not reference "${forbidden}"`);
  }
});

await runTest('Arch 1.5: feature-builder/application/runtimePreviewHost.js imports ONLY ../domain/featureWorkspaceLayout.js (ZERO sibling static imports)', () => {
  const src = readRel('modules/feature-builder/application/runtimePreviewHost.js');
  const staticImports = extractStaticImports(src);

  assert.deepEqual(
    staticImports,
    ['../domain/featureWorkspaceLayout.js'],
    'runtimePreviewHost.js must have ONLY ../domain/featureWorkspaceLayout.js as static import'
  );
  assert.equal(hasRequireCall(src), false, 'runtimePreviewHost.js must not call require()');

  // Dynamic runtime URL loader is allowed, must NOT statically import sibling feature modules
  const dynImports = extractDynamicImports(src);
  assert.equal(dynImports.length, 1, 'runtimePreviewHost.js should have a single dynamic moduleUrl loader');
  assert.equal(dynImports[0], 'moduleUrl', 'Dynamic import must load via moduleUrl variable');
});

await runTest('Arch 1.6: feature-builder/presentation/runtimePreviewFrame.js & exportDropdown.js import ONLY layout domain + wincc-icons', () => {
  const allowed = new Set([
    '../domain/featureWorkspaceLayout.js',
    '../../../js/wincc-icons.js',
  ]);

  for (const rel of [
    'modules/feature-builder/presentation/runtimePreviewFrame.js',
    'modules/feature-builder/presentation/exportDropdown.js',
  ]) {
    const src = readRel(rel);
    const imports = extractStaticImports(src);
    assert.ok(imports.length >= 2, `${rel} should import layout domain and wincc-icons`);
    for (const spec of imports) {
      assert.ok(allowed.has(spec), `${rel} has disallowed import "${spec}"`);
    }
    assert.deepEqual(extractDynamicImports(src), [], `${rel} must have ZERO dynamic imports`);
    assert.equal(hasRequireCall(src), false, `${rel} must not call require()`);
  }
});

await runTest('Arch 1.7: All browser-loaded files under workspace-splitter/ and feature-builder/{domain,application,presentation}/ use .js/.css (zero .mjs)', () => {
  const dirsToCheck = [
    'modules/workspace-splitter/domain',
    'modules/workspace-splitter/infrastructure',
    'modules/workspace-splitter/presentation',
    'modules/feature-builder/domain',
    'modules/feature-builder/application',
    'modules/feature-builder/presentation',
  ];

  let checkedCount = 0;
  for (const relDir of dirsToCheck) {
    const files = walkFiles(path.join(ROOT, relDir));
    assert.ok(files.length > 0, `Expected files under ${relDir}`);
    for (const f of files) {
      checkedCount += 1;
      const ext = path.extname(f).toLowerCase();
      assert.notEqual(ext, '.mjs', `Browser-loaded file must NOT use .mjs: ${path.relative(ROOT, f)}`);
      assert.ok(
        ext === '.js' || ext === '.css',
        `Expected .js or .css under ${relDir}, got "${ext}" for ${path.relative(ROOT, f)}`
      );
    }
  }
  // Also verify no .mjs anywhere under modules/workspace-splitter/
  for (const f of walkFiles(path.join(ROOT, 'modules/workspace-splitter'))) {
    assert.notEqual(path.extname(f).toLowerCase(), '.mjs', `No .mjs allowed under modules/workspace-splitter/: ${f}`);
  }
  assert.ok(checkedCount >= 8, `Expected at least 8 clean-layer browser files, found ${checkedCount}`);
});

await runTest('Arch 1.8: workspace-splitter/index.js public facade exports & zero internal imports from wincc-shell.js and feature-builder/ui.js', () => {
  const expectedExports = [
    'attachSplitter',
    'attachVerticalSplitter',
    'attachHorizontalSplitter',
    'createSplitterStorageAdapter',
    'normalizeSplitterBounds',
    'resolveEffectiveBounds',
    'clampSplitSize',
    'resolveNextSizeFromPointer',
    'resolveNextSizeFromKey',
    'computeRatio',
    'sizeFromRatio',
  ];
  for (const name of expectedExports) {
    assert.equal(
      typeof workspaceSplitterFacade[name],
      'function',
      `workspace-splitter/index.js must export function "${name}"`
    );
  }

  const consumerFiles = [
    { rel: 'js/wincc-shell.js', expectedFacade: '../modules/workspace-splitter/index.js' },
    { rel: 'modules/feature-builder/ui.js', expectedFacade: '../workspace-splitter/index.js' },
  ];
  for (const { rel, expectedFacade } of consumerFiles) {
    const src = readRel(rel);
    const imports = extractStaticImports(src);
    assert.ok(
      imports.includes(expectedFacade),
      `${rel} must import from public facade "${expectedFacade}"`
    );
    for (const spec of imports) {
      assert.equal(
        /workspace-splitter\/(?:domain|infrastructure|presentation)\//.test(spec),
        false,
        `${rel} must NOT import internal workspace-splitter layer "${spec}"`
      );
    }
  }
});

// ---------------------------------------------------------------------------
// 2. Functional Unit Tests
// ---------------------------------------------------------------------------

await runTest('Unit 2.1: splitterBounds.js — normalize, resolveEffectiveBounds, clampSplitSize', () => {
  // Defaults
  const def = normalizeSplitterBounds();
  assert.equal(def.min, 120);
  assert.equal(def.max, Number.POSITIVE_INFINITY);
  assert.equal(def.defaultSize, 120);
  assert.equal(def.step, 16);

  // Normalization & clamping max >= min and defaultSize in [min, max]
  const norm = normalizeSplitterBounds({ min: 199.6, max: 150, defaultSize: 500, step: 23.7 });
  assert.equal(norm.min, 200);
  assert.equal(norm.max, 200);
  assert.equal(norm.defaultSize, 200);
  assert.equal(norm.step, 24);

  // Effective bounds with containerSize, maxRatio, minOtherPane
  const eff1 = resolveEffectiveBounds({
    min: 150,
    max: 600,
    containerSize: 800,
    maxRatio: 0.5,
    minOtherPane: 300,
  });
  assert.deepEqual(eff1, { min: 150, max: 400 });

  // Viewport shrink smaller than min + minOtherPane still produces valid min <= max
  const effShrink = resolveEffectiveBounds({
    min: 200,
    max: 600,
    containerSize: 300,
    maxRatio: 0.8,
    minOtherPane: 200,
  });
  assert.equal(effShrink.max, 100);
  assert.equal(effShrink.min, 100);
  assert.ok(effShrink.min <= effShrink.max);

  // clampSplitSize
  assert.equal(clampSplitSize(250, { min: 150, max: 400 }), 250);
  assert.equal(clampSplitSize(50, { min: 150, max: 400 }), 150);
  assert.equal(clampSplitSize(999, { min: 150, max: 400 }), 400);
  assert.equal(clampSplitSize(Number.NaN, { min: 150, max: 400, defaultSize: 270 }), 270);
  assert.equal(clampSplitSize(undefined, { min: 150, max: 400 }), 150);
});

await runTest('Unit 2.2: splitterBounds.js — pointer drag, keyboard navigation, and ratio conversions', () => {
  const bounds = { min: 150, max: 500, containerSize: 1000, maxRatio: 0.7, minOtherPane: 200 };

  // Pointer drag vertical normal & inverted
  assert.equal(
    resolveNextSizeFromPointer({
      orientation: 'vertical',
      startClientPos: { clientX: 300, clientY: 100 },
      currentClientPos: { clientX: 360, clientY: 250 },
      startSize: 240,
      bounds,
    }),
    300
  );
  assert.equal(
    resolveNextSizeFromPointer({
      orientation: 'horizontal',
      startClientPos: { clientY: 500 },
      currentClientPos: { clientY: 420 },
      startSize: 270,
      invertDelta: true,
      bounds,
    }),
    350
  );
  // NaN pointer fallback returns clamped startSize
  assert.equal(
    resolveNextSizeFromPointer({
      orientation: 'vertical',
      startClientPos: Number.NaN,
      currentClientPos: 300,
      startSize: 600,
      bounds,
    }),
    500
  );

  // Keyboard navigation vertical
  assert.equal(resolveNextSizeFromKey(250, 'ArrowRight', { orientation: 'vertical', step: 16, bounds }), 266);
  assert.equal(resolveNextSizeFromKey(250, 'ArrowLeft', { orientation: 'vertical', step: 16, bounds }), 234);
  assert.equal(resolveNextSizeFromKey(250, 'ArrowRight', { orientation: 'vertical', step: 16, shiftKey: true, bounds }), 298);
  assert.equal(resolveNextSizeFromKey(250, 'Home', { orientation: 'vertical', bounds }), 150);
  assert.equal(resolveNextSizeFromKey(250, 'End', { orientation: 'vertical', bounds }), 500);
  assert.equal(resolveNextSizeFromKey(250, 'PageUp', { orientation: 'vertical', step: 16, bounds }), 298);
  assert.equal(resolveNextSizeFromKey(250, 'Escape', { orientation: 'vertical', bounds }), 250);

  // Keyboard navigation horizontal inverted (bottom drawer grows on ArrowUp)
  assert.equal(resolveNextSizeFromKey(270, 'ArrowUp', { orientation: 'horizontal', invertDelta: true, step: 20, bounds }), 290);
  assert.equal(resolveNextSizeFromKey(270, 'ArrowDown', { orientation: 'horizontal', invertDelta: true, step: 20, bounds }), 250);

  // Ratio conversion
  assert.equal(computeRatio(250, 1000), 0.25);
  assert.equal(computeRatio(1500, 1000), 1);
  assert.equal(computeRatio(-50, 1000), 0);
  assert.equal(computeRatio(250, 0), 0);
  assert.equal(sizeFromRatio(0.3, 1000, { min: 150, max: 500 }), 300);
  assert.equal(sizeFromRatio(0.05, 1000, { min: 150, max: 500 }), 150);
  assert.equal(sizeFromRatio(Number.NaN, 1000, { min: 150, max: 500, defaultSize: 270 }), 270);
});

await runTest('Unit 2.3: splitterStorageAdapter.js — read/write/clear & defensive error handling', () => {
  const store = createMemoryStorage();
  const adapter = createSplitterStorageAdapter('ngx.test.splitter.height', store);

  assert.equal(adapter.readNumber(), null);
  assert.equal(adapter.writeNumber(280), true);
  assert.equal(adapter.readNumber(), 280);

  // Invalid numeric writes rejected
  assert.equal(adapter.writeNumber(Number.NaN), false);
  assert.equal(adapter.writeNumber(Number.POSITIVE_INFINITY), false);
  assert.equal(adapter.writeNumber('280'), false);

  // Corrupted stored string returns null
  store.setItem('ngx.test.splitter.height', 'not-a-number');
  assert.equal(adapter.readNumber(), null);

  // Clear removes item
  assert.equal(adapter.clear(), true);
  assert.equal(store.getItem('ngx.test.splitter.height'), null);

  // Null storage & empty key never throw
  const nullAdapter = createSplitterStorageAdapter('ngx.test.null', null);
  assert.equal(nullAdapter.readNumber(), null);
  assert.equal(nullAdapter.writeNumber(200), false);
  assert.equal(nullAdapter.clear(), false);

  const emptyKeyAdapter = createSplitterStorageAdapter('   ', store);
  assert.equal(emptyKeyAdapter.readNumber(), null);
  assert.equal(emptyKeyAdapter.writeNumber(200), false);
  assert.equal(emptyKeyAdapter.clear(), false);

  // Throwing storage (QuotaExceeded / SecurityError) never throws
  const throwingStore = {
    getItem() { throw new Error('SecurityError'); },
    setItem() { throw new Error('QuotaExceededError'); },
    removeItem() { throw new Error('SecurityError'); },
  };
  const safeAdapter = createSplitterStorageAdapter('ngx.test.throw', throwingStore);
  assert.equal(safeAdapter.readNumber(), null);
  assert.equal(safeAdapter.writeNumber(300), false);
  assert.equal(safeAdapter.clear(), false);
});

await runTest('Unit 2.4: featureWorkspaceLayout.js — normalizers, clamping, tabs, and preview catalog specs', () => {
  assert.equal(DEFAULT_BOTTOM_PANEL_HEIGHT, 270);
  assert.equal(MIN_BOTTOM_PANEL_HEIGHT, 150);
  assert.equal(MIN_PREVIEW_HEIGHT, 180);
  assert.deepEqual(VALID_EXPORT_MODES, ['standard', 'offline-bundle']);
  assert.deepEqual(VALID_PREVIEW_THEMES, ['light', 'dark']);
  assert.deepEqual(VALID_DESIGN_VIEW_MODES, ['2d', '3d', 'both']);

  // Normalizers
  assert.equal(normalizeExportMode('offline-bundle'), 'offline-bundle');
  assert.equal(normalizeExportMode('  OFFLINE-BUNDLE  '), 'offline-bundle');
  assert.equal(normalizeExportMode('anything-else'), 'standard');
  assert.equal(normalizePreviewTheme('DARK'), 'dark');
  assert.equal(normalizePreviewTheme('invalid'), 'light');
  assert.equal(normalizeDesignViewMode('2d'), '2d');
  assert.equal(normalizeDesignViewMode('3D'), '3d');
  assert.equal(normalizeDesignViewMode('split'), 'both');
  assert.equal(normalizeDesignViewMode('unknown'), 'both');

  // clampBottomPanelHeight
  assert.equal(clampBottomPanelHeight(270, 700), 270);
  assert.equal(clampBottomPanelHeight(50, 700), MIN_BOTTOM_PANEL_HEIGHT);
  assert.equal(clampBottomPanelHeight(650, 700), 700 - MIN_PREVIEW_HEIGHT);
  assert.equal(clampBottomPanelHeight(Number.NaN, 700), DEFAULT_BOTTOM_PANEL_HEIGHT);
  assert.equal(clampBottomPanelHeight(270, 250), MIN_BOTTOM_PANEL_HEIGHT);

  // Bottom tabs & active tab resolution
  assert.deepEqual(getBottomPanelTabs('historian').map((t) => t.id), ['tags', 'policy']);
  assert.deepEqual(getBottomPanelTabs('alarms').map((t) => t.id), ['tags', 'policy']);
  assert.deepEqual(getBottomPanelTabs('trends').map((t) => t.id), ['tags']);
  assert.deepEqual(getBottomPanelTabs('design-studio').map((t) => t.id), ['config']);
  assert.deepEqual(getBottomPanelTabs('redundancy').map((t) => t.id), ['config']);
  assert.deepEqual(getBottomPanelTabs('event-log').map((t) => t.id), ['config']);

  assert.equal(resolveActiveBottomTab('historian', 'policy'), 'policy');
  assert.equal(resolveActiveBottomTab('historian', 'nonexistent'), 'tags');
  assert.equal(resolveActiveBottomTab('design-studio', 'tags'), 'config');

  // Catalog completeness (all 12 features)
  const expectedFeatures = [
    'real-time-overview',
    'tag-list',
    'alarms',
    'historian',
    'trends',
    'reports',
    'event-log',
    'scheduler',
    'recipes',
    'ask-ai',
    'redundancy',
    'design-studio',
  ];
  assert.equal(Object.keys(FEATURE_PREVIEW_CATALOG).length, expectedFeatures.length);
  for (const id of expectedFeatures) {
    const spec = resolvePreviewSpec(id, { isEnabled: true, selectedTagCount: 3, eligibleTagCount: 10 });
    assert.equal(spec.supportsLivePreview, true, `${id} must support live preview`);
    assert.equal(spec.statusTone, 'ok');
    assert.equal(spec.statusLabel, 'LIVE PREVIEW');
    assert.equal(spec.runtimeModuleId, id);
  }

  // Disabled feature framing
  const disabledSpec = resolvePreviewSpec('alarms', { isEnabled: false });
  assert.equal(disabledSpec.statusTone, 'muted');
  assert.equal(disabledSpec.statusLabel, 'PREVIEW (FEATURE OFF)');
  assert.match(disabledSpec.hint, /currently disabled/i);

  // Design studio mode hints
  const ds2d = resolvePreviewSpec('design-studio', { isEnabled: true, designViewMode: '2d' });
  assert.match(ds2d.hint, /2D Only/i);
  const ds3d = resolvePreviewSpec('design-studio', { isEnabled: true, designViewMode: '3d' });
  assert.match(ds3d.hint, /3D Only/i);

  // Unknown feature fallback
  const unknown = resolvePreviewSpec('does-not-exist');
  assert.equal(unknown.supportsLivePreview, false);
  assert.equal(unknown.statusLabel, 'PREVIEW UNAVAILABLE');
});

await runTest('Unit 2.5: runtimePreviewHost.js — lifecycle state transitions, error handling & design-studio guard', async () => {
  const host = createRuntimePreviewHost();
  assert.deepEqual(host.getState(), {
    status: 'idle',
    featureId: '',
    runtimeModuleId: '',
    errorMessage: '',
  });

  // reload() when idle is a safe no-op
  await host.reload();
  assert.equal(host.getState().status, 'idle');

  // Missing containerEl transitions cleanly to error
  const seenStates = [];
  await host.mount({
    containerEl: null,
    featureId: 'alarms',
    onStateChange: (s) => seenStates.push(s),
  });
  assert.equal(host.getState().status, 'error');
  assert.equal(seenStates.length, 1);
  assert.match(seenStates[0].errorMessage, /container/i);

  // Unsupported feature transitions cleanly to error
  const fakeContainer = { innerHTML: '' };
  await host.mount({
    containerEl: fakeContainer,
    featureId: 'non-existent-feature',
    onStateChange: (s) => seenStates.push(s),
  });
  assert.equal(host.getState().status, 'error');
  assert.match(host.getState().errorMessage, /not available/i);

  // unmount() resets to idle
  host.unmount();
  assert.equal(host.getState().status, 'idle');
  assert.equal(host.getState().featureId, '');

  // Verify critical design-studio operator isolation guard & reload(overrideFeatureConfig) in source
  const src = readRel('modules/feature-builder/application/runtimePreviewHost.js');
  assert.match(src, /runtimeMode:\s*'operator'/, 'Preview host must force runtimeMode: operator');
  assert.match(src, /mode:\s*isDesignStudio\s*\?\s*'builder'\s*:\s*'standalone'/, 'Design Studio preview must keep builder mode for API hydration');
  assert.match(src, /const\s+seq\s*=\s*\+\+mountSeq/, 'Preview host must guard async races with monotonic mountSeq');
  assert.match(src, /function\s+reload\s*\(\s*overrideFeatureConfig\s*=\s*null\s*\)/, 'Preview host reload() must accept overrideFeatureConfig');

  // Behavioral check for runtimePreviewHost.reload(overrideConfig)
  const reloadStates = [];
  const previewContainer = { innerHTML: '' };
  await host.mount({
    containerEl: previewContainer,
    featureId: 'design-studio',
    featureConfig: {
      modules: { 'design-studio': true },
      designStudio: { enabled: true, viewMode: '2d' },
    },
    onStateChange: (s) => reloadStates.push(s),
  });
  // In Node without HTTP static server, dynamic import(/modules/...) fails after emitting loading -> error,
  // while keeping lastMountParams intact for reload(overrideConfig).
  assert.equal(reloadStates.length, 2);
  assert.equal(reloadStates[0].status, 'loading');
  assert.equal(reloadStates[0].runtimeModuleId, 'design-studio');
  assert.equal(reloadStates[1].status, 'error');

  await host.reload({
    modules: { 'design-studio': true },
    designStudio: { enabled: true, viewMode: '3d' },
    designViewMode: '3d',
  });
  assert.equal(reloadStates.length, 4, 'reload(overrideConfig) must re-run mount lifecycle');
  assert.equal(reloadStates[2].status, 'loading');
  assert.equal(reloadStates[2].featureId, 'design-studio');
  assert.equal(reloadStates[3].status, 'error');

  host.unmount();
  const countBeforeIdleReload = reloadStates.length;
  await host.reload({ designStudio: { viewMode: 'both' } });
  assert.equal(reloadStates.length, countBeforeIdleReload, 'reload(overrideConfig) after unmount() must be a no-op');
});

await runTest('Unit 2.6: exportDropdown.js — HTML contract, escaping & noop wiring', () => {
  assert.ok(EXPORT_DROPDOWN_STYLES.includes('.fb-export-dd'));
  assert.ok(EXPORT_DROPDOWN_STYLES.includes('.fb-export-popover'));

  const htmlDefault = renderExportDropdownHtml();
  assert.ok(htmlDefault.includes('data-fb-export-dropdown'));
  assert.ok(htmlDefault.includes('data-fb-export-toggle'));
  assert.ok(htmlDefault.includes('aria-haspopup="dialog"'));
  assert.ok(htmlDefault.includes('aria-expanded="false"'));
  assert.ok(htmlDefault.includes('data-fb-export-popover'));
  assert.ok(htmlDefault.includes('role="dialog"'));
  assert.ok(htmlDefault.includes('value="standard"'));
  assert.ok(htmlDefault.includes('value="offline-bundle"'));
  assert.ok(htmlDefault.includes('data-fb-include-catalog'));
  assert.ok(htmlDefault.includes('data-fb-export-zip'));
  assert.ok(htmlDefault.includes('<svg '), 'WinCC SVG icons must be rendered');
  assert.ok(htmlDefault.includes('Download Runnable Project (.ZIP)'));

  const htmlBusy = renderExportDropdownHtml({
    exportMode: 'offline-bundle',
    includeCatalog: false,
    exporting: true,
  });
  assert.ok(htmlBusy.includes('Packaging ZIP...'));
  assert.match(htmlBusy, /data-fb-export-zip[\s\S]*?disabled/);
  assert.match(htmlBusy, /value="offline-bundle"[\s\S]*?checked/);

  // Noop wiring when rootEl is null
  const handle = wireExportDropdown(null);
  assert.equal(handle.isOpen(), false);
  handle.open();
  handle.toggle();
  handle.close();
  handle.destroy();
});

await runTest('Unit 2.7: runtimePreviewFrame.js — HTML contract, XSS escaping & noop wiring', () => {
  assert.ok(RUNTIME_PREVIEW_FRAME_STYLES.includes('.fb-preview-frame'));
  assert.ok(RUNTIME_PREVIEW_FRAME_STYLES.includes('.fb-preview-viewport'));

  // Enabled + light theme
  const htmlEnabled = renderRuntimePreviewFrameHtml({
    featureId: 'historian',
    isEnabled: true,
    theme: 'light',
    status: 'ready',
  });
  assert.ok(htmlEnabled.includes('data-fb-preview-frame'));
  assert.ok(htmlEnabled.includes('data-fb-feature="historian"'));
  assert.ok(htmlEnabled.includes('fb-preview-status-badge is-ok'));
  assert.ok(htmlEnabled.includes('LIVE PREVIEW'));
  assert.ok(htmlEnabled.includes('data-fb-preview-disabled-strip hidden'));
  assert.ok(htmlEnabled.includes('data-fb-preview-viewport'));
  assert.ok(htmlEnabled.includes('data-theme="light"'));
  assert.ok(htmlEnabled.includes('data-fb-preview-refresh'));
  assert.ok(htmlEnabled.includes('<svg '), 'WinCC SVG icons must be rendered');

  // Disabled + dark theme + error with XSS payload
  const htmlError = renderRuntimePreviewFrameHtml({
    featureId: 'alarms',
    isEnabled: false,
    theme: 'dark',
    status: 'error',
    errorMessage: '<script>alert("xss")</script>',
  });
  assert.ok(htmlError.includes('PREVIEW (FEATURE OFF)'));
  assert.ok(!htmlError.includes('data-fb-preview-disabled-strip hidden'));
  assert.ok(htmlError.includes('data-theme="dark"'));
  assert.ok(htmlError.includes('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;'));
  assert.ok(!htmlError.includes('<script>alert("xss")</script>'));
  assert.ok(htmlError.includes('data-fb-preview-retry'));

  // Loading state
  const htmlLoading = renderRuntimePreviewFrameHtml({
    featureId: 'trends',
    isEnabled: true,
    status: 'loading',
  });
  assert.ok(!htmlLoading.includes('data-fb-preview-loading hidden'));
  assert.ok(htmlLoading.includes('data-fb-preview-error hidden'));

  // Noop wiring when rootEl is null
  const handle = wireRuntimePreviewFrame(null);
  assert.equal(handle.getViewportEl(), null);
  handle.setTheme('dark');
  handle.updateState({ status: 'ready' });
  handle.destroy();
});

function createFakeDomElement(getRect) {
  const attrs = new Map();
  const classes = new Set();
  const listeners = new Map();
  const styleProps = new Map();
  const style = {
    width: '',
    height: '',
    setProperty(k, v) {
      styleProps.set(k, String(v));
    },
    getPropertyValue(k) {
      return styleProps.get(k) || '';
    },
  };
  return {
    style,
    parentElement: null,
    classList: {
      add(...names) { names.forEach((n) => classes.add(n)); },
      remove(...names) { names.forEach((n) => classes.delete(n)); },
      contains(name) { return classes.has(name); },
    },
    hasAttribute(k) { return attrs.has(k); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    removeAttribute(k) { attrs.delete(k); },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type, eventObj) {
      for (const fn of [...(listeners.get(type) || [])]) {
        fn(eventObj);
      }
    },
    getBoundingClientRect() {
      return typeof getRect === 'function' ? getRect() : { width: 0, height: 0 };
    },
  };
}

await runTest('Unit 2.8: splitterController — preferredSize restore on reClamp() & PageUp/PageDown keyboard shortcuts', () => {
  // 1) Vertical splitter: preferredSize preserved across narrow viewport shrink + re-expansion
  let containerWidth = 1000;
  let disabled = false;
  const store = createMemoryStorage();
  const adapter = workspaceSplitterFacade.createSplitterStorageAdapter('ngx.test.vsplit', store);
  adapter.writeNumber(360);

  const containerEl = createFakeDomElement(() => ({ width: containerWidth, height: 700 }));
  const targetEl = createFakeDomElement(() => ({
    width: Number.parseFloat(targetEl.style.width) || 0,
    height: 700,
  }));
  const handleEl = createFakeDomElement(() => ({ width: 6, height: 700 }));
  targetEl.parentElement = containerEl;

  const vCtrl = workspaceSplitterFacade.attachVerticalSplitter({
    handleEl,
    targetEl,
    containerEl,
    min: 160,
    max: 480,
    minOtherPane: 200,
    maxRatio: 0.72,
    defaultSize: 260,
    step: 16,
    storage: adapter,
    isDisabled: () => disabled,
  });

  assert.equal(vCtrl.getSize(), 360);
  assert.equal(targetEl.style.width, '360px');

  // Shrink viewport so effectiveMax drops to 220 (420 - 200)
  containerWidth = 420;
  assert.equal(vCtrl.reClamp(), 220);
  assert.equal(targetEl.style.width, '220px');

  // Expand viewport back to 1000 -> user's preferredSize (360) must be restored
  containerWidth = 1000;
  assert.equal(vCtrl.reClamp(), 360);
  assert.equal(targetEl.style.width, '360px');

  // PageUp / PageDown keyboard shortcuts on vertical splitter (largeStep = step * 3 = 48)
  let prevented = 0;
  handleEl.dispatch('keydown', { key: 'PageUp', shiftKey: false, preventDefault() { prevented += 1; } });
  assert.equal(prevented, 1);
  assert.equal(vCtrl.getSize(), 408);
  assert.equal(adapter.readNumber(), 408);

  handleEl.dispatch('keydown', { key: 'PageDown', shiftKey: false, preventDefault() { prevented += 1; } });
  assert.equal(prevented, 2);
  assert.equal(vCtrl.getSize(), 360);
  assert.equal(adapter.readNumber(), 360);

  vCtrl.destroy();

  // 2) Horizontal bottom-drawer splitter (invertDelta: true): disabled-on-load reClamp + PageUp/PageDown
  let containerHeight = 800;
  let hDisabled = true;
  const hStore = createMemoryStorage();
  const hAdapter = workspaceSplitterFacade.createSplitterStorageAdapter('ngx.test.hsplit', hStore);
  hAdapter.writeNumber(320);

  const hContainer = createFakeDomElement(() => ({ width: 1000, height: containerHeight }));
  const hTarget = createFakeDomElement(() => ({
    width: 1000,
    height: Number.parseFloat(hTarget.style.height) || 0,
  }));
  const hHandle = createFakeDomElement(() => ({ width: 1000, height: 6 }));
  hTarget.parentElement = hContainer;

  const hCtrl = workspaceSplitterFacade.attachHorizontalSplitter({
    handleEl: hHandle,
    targetEl: hTarget,
    containerEl: hContainer,
    invertDelta: true,
    min: 150,
    max: 620,
    minOtherPane: 180,
    maxRatio: 0.72,
    defaultSize: 270,
    step: 16,
    storage: hAdapter,
    isDisabled: () => hDisabled,
  });

  // Disabled on mount -> should not have written inline height yet
  assert.equal(hTarget.style.height, '');
  // Once re-enabled, reClamp() must apply preferredSize (320)
  hDisabled = false;
  assert.equal(hCtrl.reClamp(), 320);
  assert.equal(hTarget.style.height, '320px');

  // With invertDelta: true, PageUp grows bottom drawer (+48) and PageDown shrinks it (-48)
  let hPrevented = 0;
  hHandle.dispatch('keydown', { key: 'PageUp', shiftKey: false, preventDefault() { hPrevented += 1; } });
  assert.equal(hPrevented, 1);
  assert.equal(hCtrl.getSize(), 368);
  assert.equal(hAdapter.readNumber(), 368);

  hHandle.dispatch('keydown', { key: 'PageDown', shiftKey: false, preventDefault() { hPrevented += 1; } });
  assert.equal(hPrevented, 2);
  assert.equal(hCtrl.getSize(), 320);
  assert.equal(hAdapter.readNumber(), 320);

  hCtrl.destroy();
});

await runTest('Unit 2.9: feature-builder/ui.js Mode A in-place updates & design-studio embeddedPreview guard contract', () => {
  const fbSrc = readRel('modules/feature-builder/ui.js');
  assert.match(fbSrc, /function\s+buildPreviewFeatureConfig\s*\(/, 'feature-builder/ui.js must define buildPreviewFeatureConfig()');
  assert.match(fbSrc, /function\s+refreshModeABanners\s*\(/, 'feature-builder/ui.js must define refreshModeABanners()');
  assert.match(fbSrc, /data-fb-banner-slot/, 'Mode A must wrap banners in data-fb-banner-slot');
  assert.match(fbSrc, /data-fb-dep-banner-slot/, 'Mode A must wrap Trends dependency banner in data-fb-dep-banner-slot');
  assert.match(fbSrc, /previewHost\.reload\(\s*buildPreviewFeatureConfig\(/, 'Preview refresh & Design Studio mode switch must pass buildPreviewFeatureConfig() to reload()');

  const dsSrc = readRel('modules/design-studio/ui/index.js');
  assert.match(
    dsSrc,
    /ctx\?\.embeddedPreview\s*&&\s*ctx\?\.designFeature/,
    'design-studio/ui/index.js must honor ctx.embeddedPreview && ctx.designFeature override'
  );
  assert.match(
    dsSrc,
    /capabilities:\s*undefined/,
    'design-studio/ui/index.js embeddedPreview override must clear stale capabilities so viewMode recalculates cleanly'
  );
  assert.match(
    dsSrc,
    /ctx\?\.embeddedPreview\s*&&\s*ctx\?\.designFeature\?\.viewMode/,
    'design-studio/ui/index.js must apply embeddedPreview viewMode immediately after enforceViewModeForCapabilities()'
  );
});

// ---------------------------------------------------------------------------
// 3. Packaging & Secret Hygiene Verification
// ---------------------------------------------------------------------------

await runTest('Hygiene 3.1: All split-UI, splitter, shell & design-studio embeddedPreview files pass exportRuntimeZip + hardened bundlePolicy + secret scan', () => {
  const filesToAudit = [
    ...walkFiles(path.join(ROOT, 'modules/workspace-splitter')),
    ...walkFiles(path.join(ROOT, 'modules/feature-builder/domain')),
    ...walkFiles(path.join(ROOT, 'modules/feature-builder/application')),
    ...walkFiles(path.join(ROOT, 'modules/feature-builder/presentation')),
    path.join(ROOT, 'modules/feature-builder/ui.js'),
    path.join(ROOT, 'modules/design-studio/ui/index.js'),
    path.join(ROOT, 'js/wincc-shell.js'),
  ];
  assert.ok(filesToAudit.length >= 12, `Expected >= 12 audited files, got ${filesToAudit.length}`);

  const secretPatterns = [
    /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/,
    /\bsk-(?:proj-|live-)?[A-Za-z0-9_-]{20,}\b/,
    /\bAIza[0-9A-Za-z\-_]{35}\b/,
    /\bghp_[A-Za-z0-9]{36}\b/,
    /\bAKIA[0-9A-Z]{16}\b/,
  ];

  const exportEntries = [];
  for (const absPath of filesToAudit) {
    const relPath = path.relative(ROOT, absPath).replace(/\\/g, '/');
    const buf = readFileSync(absPath);
    const text = buf.toString('utf8');

    // Hardened installer bundlePolicy checks
    assert.equal(validateBundleRelativePath(relPath), relPath);
    assertNoEmbeddedPrivateKeyContent(relPath, buf);

    // Direct secret/key regex scan
    for (const re of secretPatterns) {
      assert.equal(re.test(text), false, `Potential secret pattern ${re} matched in ${relPath}`);
    }

    exportEntries.push({ name: relPath, data: buf });
  }

  // Runtime ZIP export guard check
  assertSafeExportEntries(exportEntries, JSON.stringify({ projectName: 'SplitUIHygieneCheck' }));

  // Negative sanity assertions to ensure guards actively block leaks
  assert.throws(
    () => assertSafeExportEntries([{ name: '.env', data: 'SECRET=1' }]),
    /Security violation/
  );
  assert.throws(
    () => validateBundleRelativePath('../secret.key'),
    /Path traversal/
  );
  assert.throws(
    () => assertNoEmbeddedPrivateKeyContent('fake.js', Buffer.from('-----BEGIN PRIVATE KEY-----\nabc')),
    /Security policy violation/
  );
});

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------

const passed = RESULTS.filter((r) => r.ok).length;
const failed = RESULTS.filter((r) => !r.ok).length;
console.log(`\nSummary: ${passed} passed, ${failed} failed (total ${RESULTS.length})`);

if (failed > 0) {
  for (const r of RESULTS.filter((x) => !x.ok)) {
    console.error(`\n--- FAILURE: ${r.name} ---\n${r.error}`);
  }
  process.exit(1);
}
