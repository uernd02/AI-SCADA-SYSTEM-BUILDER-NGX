// Verification Suite: Pure 2D Viewport Navigation Domain & Canvas 2D Navigation Contract
// Zero external dependencies; runs directly on Node.js ESM.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const DOMAIN_PATH = path.join(ROOT, 'modules', 'design-studio', 'domain', 'viewportNav2d.js');
const CANVAS2D_PATH = path.join(ROOT, 'modules', 'design-studio', 'ui', 'canvas2d.js');

const {
  ZOOM_MIN,
  ZOOM_MAX,
  ZOOM_STEP_FACTOR,
  PAN_STEP_PX,
  PAN_FAST_MULTIPLIER,
  PAN_DIRECTIONS,
  clampZoom,
  computeAnchoredZoom,
  computeDirectionalPan,
  resolveNavigationCommandFromKey,
} = await import(pathToFileURL(DOMAIN_PATH).href);

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  [FAIL] ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

function stripJsComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

function screenToWorld(view, screenX, screenY) {
  return {
    x: (screenX - view.x) / view.zoom,
    y: (screenY - view.y) / view.zoom,
  };
}

function assertClose(actual, expected, eps = 1e-9, label = '') {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `${label ? `${label}: ` : ''}expected ${actual} to be within ${eps} of ${expected}`
  );
}

console.log('=== MERGE AI SCADA SYSTEM BUILDER — 2D Viewport Navigation Verification ===');

// 1. Pure domain import & zero-dependency purity check
await test('01 Pure domain import & zero-dependency purity check on viewportNav2d.js', () => {
  const rawSrc = fs.readFileSync(DOMAIN_PATH, 'utf8');
  const codeOnly = stripJsComments(rawSrc);

  // Zero static/dynamic imports or CommonJS require
  assert.equal(/^\s*import\s+/m.test(codeOnly), false, 'viewportNav2d.js must have zero import statements');
  assert.equal(/\bimport\s*\(/.test(codeOnly), false, 'viewportNav2d.js must have zero dynamic imports');
  assert.equal(/\brequire\s*\(/.test(codeOnly), false, 'viewportNav2d.js must have zero require() calls');
  assert.equal(/['"]node:/.test(codeOnly), false, 'viewportNav2d.js must have zero Node built-in references');

  // Zero DOM / Browser / Node / Three.js globals
  assert.equal(
    /\b(window|document|HTMLElement|SVGElement|localStorage|sessionStorage|fetch|navigator|performance|requestAnimationFrame|process|Buffer|THREE)\b/.test(codeOnly),
    false,
    'viewportNav2d.js must have zero DOM, browser, Node, or Three.js references'
  );

  // Zero unsafe dynamic code execution
  assert.equal(/\b(eval|Function)\s*\(/.test(codeOnly), false, 'viewportNav2d.js must never use eval/Function');

  // Verify exported constants and functions
  assert.equal(typeof ZOOM_MIN, 'number');
  assert.equal(typeof ZOOM_MAX, 'number');
  assert.ok(ZOOM_MIN > 0 && ZOOM_MAX > ZOOM_MIN, 'ZOOM_MIN < ZOOM_MAX and both positive');
  assert.ok(ZOOM_STEP_FACTOR > 1, 'ZOOM_STEP_FACTOR must be > 1');
  assert.ok(PAN_STEP_PX > 0, 'PAN_STEP_PX must be > 0');
  assert.ok(PAN_FAST_MULTIPLIER > 1, 'PAN_FAST_MULTIPLIER must be > 1');
  assert.deepEqual([...PAN_DIRECTIONS], ['up', 'down', 'left', 'right']);
  assert.equal(Object.isFrozen(PAN_DIRECTIONS), true, 'PAN_DIRECTIONS should be frozen');
  assert.equal(typeof clampZoom, 'function');
  assert.equal(typeof computeAnchoredZoom, 'function');
  assert.equal(typeof computeDirectionalPan, 'function');
  assert.equal(typeof resolveNavigationCommandFromKey, 'function');
});

// 2. Center-anchored zoom math invariance, bounds clamping & immutability
await test('02 Center-anchored zoom invariance around (960, 540), [ZOOM_MIN, ZOOM_MAX] clamp & immutability', () => {
  const anchorX = 960;
  const anchorY = 540;
  const initialView = Object.freeze({ x: -180, y: 120, zoom: 1.0 });
  const initialWorldCenter = screenToWorld(initialView, anchorX, anchorY);

  // Zoom in around viewport center
  const zoomedIn = computeAnchoredZoom(initialView, {
    factor: ZOOM_STEP_FACTOR,
    anchorX,
    anchorY,
  });

  assert.notEqual(zoomedIn, initialView, 'computeAnchoredZoom must return a new view object');
  assertClose(zoomedIn.zoom, initialView.zoom * ZOOM_STEP_FACTOR, 1e-9, 'zoomed-in scale');

  // Verify exact center world coordinate remains pinned
  const worldAfterIn = screenToWorld(zoomedIn, anchorX, anchorY);
  assertClose(worldAfterIn.x, initialWorldCenter.x, 1e-9, 'worldCenter.x pinned on zoom-in');
  assertClose(worldAfterIn.y, initialWorldCenter.y, 1e-9, 'worldCenter.y pinned on zoom-in');

  // Prove anchor math differs from naive top-left zoom (which would leave x/y unchanged)
  assert.notEqual(zoomedIn.x, initialView.x, 'center-anchored zoom must adjust view.x');
  assert.notEqual(zoomedIn.y, initialView.y, 'center-anchored zoom must adjust view.y');

  // Zoom out by reciprocal factor around the same viewport center -> returns to original view
  const zoomedBack = computeAnchoredZoom(zoomedIn, {
    factor: 1 / ZOOM_STEP_FACTOR,
    anchorX,
    anchorY,
  });
  const worldAfterOut = screenToWorld(zoomedBack, anchorX, anchorY);
  assertClose(worldAfterOut.x, initialWorldCenter.x, 1e-9, 'worldCenter.x pinned on zoom-out');
  assertClose(worldAfterOut.y, initialWorldCenter.y, 1e-9, 'worldCenter.y pinned on zoom-out');
  assertClose(zoomedBack.x, initialView.x, 1e-9, 'round-trip view.x restored');
  assertClose(zoomedBack.y, initialView.y, 1e-9, 'round-trip view.y restored');
  assertClose(zoomedBack.zoom, initialView.zoom, 1e-9, 'round-trip view.zoom restored');

  // Repeated zoom-in clamps cleanly at ZOOM_MAX with pinned center and zero boundary drift
  let cur = { ...initialView };
  for (let i = 0; i < 40; i += 1) {
    cur = computeAnchoredZoom(cur, { factor: ZOOM_STEP_FACTOR, anchorX, anchorY });
  }
  assert.equal(cur.zoom, ZOOM_MAX, 'zoom must clamp cleanly at ZOOM_MAX');
  const worldAtMax = screenToWorld(cur, anchorX, anchorY);
  assertClose(worldAtMax.x, initialWorldCenter.x, 1e-6, 'worldCenter.x pinned at ZOOM_MAX');
  assertClose(worldAtMax.y, initialWorldCenter.y, 1e-6, 'worldCenter.y pinned at ZOOM_MAX');

  const curAtMaxAgain = computeAnchoredZoom(cur, { factor: ZOOM_STEP_FACTOR, anchorX, anchorY });
  assert.deepEqual(curAtMaxAgain, cur, 'repeated zoom-in at ZOOM_MAX must not drift x/y');

  // Repeated zoom-out clamps cleanly at ZOOM_MIN with pinned center and zero boundary drift
  for (let i = 0; i < 60; i += 1) {
    cur = computeAnchoredZoom(cur, { factor: 1 / ZOOM_STEP_FACTOR, anchorX, anchorY });
  }
  assert.equal(cur.zoom, ZOOM_MIN, 'zoom must clamp cleanly at ZOOM_MIN');
  const worldAtMin = screenToWorld(cur, anchorX, anchorY);
  assertClose(worldAtMin.x, initialWorldCenter.x, 1e-6, 'worldCenter.x pinned at ZOOM_MIN');
  assertClose(worldAtMin.y, initialWorldCenter.y, 1e-6, 'worldCenter.y pinned at ZOOM_MIN');

  const curAtMinAgain = computeAnchoredZoom(cur, { factor: 1 / ZOOM_STEP_FACTOR, anchorX, anchorY });
  assert.deepEqual(curAtMinAgain, cur, 'repeated zoom-out at ZOOM_MIN must not drift x/y');

  // Direct clampZoom defensive behavior
  assert.equal(clampZoom(0.01), ZOOM_MIN);
  assert.equal(clampZoom(99), ZOOM_MAX);
  assert.equal(clampZoom(NaN), 1);
  assert.equal(clampZoom(null), 1);
  assert.equal(clampZoom(''), 1);
  assert.equal(clampZoom(true), 1);
  assert.equal(clampZoom(1.5, 3.0, 0.5), 1.5, 'inverted bounds normalize safely');

  // Input view remained completely untouched
  assert.deepEqual(initialView, { x: -180, y: 120, zoom: 1.0 });
});

// 3. Directional pan updates view.x / view.y only, supports fast mode, unknown direction is no-op
await test('03 Directional pan (up/down/left/right, fast:true) updates camera only; unknown dir is no-op', () => {
  const baseView = Object.freeze({ x: 100, y: -50, zoom: 1.25 });
  const mockNodes = Object.freeze([
    Object.freeze({ nodeId: 'P-101', pos2d: Object.freeze({ x: 240, y: 180, width: 120, height: 90 }) }),
    Object.freeze({ nodeId: 'V-202', pos2d: Object.freeze({ x: 560, y: 320, width: 90, height: 70 }) }),
  ]);
  const nodeSnapshotBefore = JSON.stringify(mockNodes);

  // Standard step pans
  assert.deepEqual(computeDirectionalPan(baseView, 'up'), { x: 100, y: -50 + PAN_STEP_PX, zoom: 1.25 });
  assert.deepEqual(computeDirectionalPan(baseView, 'down'), { x: 100, y: -50 - PAN_STEP_PX, zoom: 1.25 });
  assert.deepEqual(computeDirectionalPan(baseView, 'left'), { x: 100 + PAN_STEP_PX, y: -50, zoom: 1.25 });
  assert.deepEqual(computeDirectionalPan(baseView, 'right'), { x: 100 - PAN_STEP_PX, y: -50, zoom: 1.25 });

  // Fast pans (Shift+Arrow)
  const fastStep = PAN_STEP_PX * PAN_FAST_MULTIPLIER;
  assert.deepEqual(computeDirectionalPan(baseView, 'up', { fast: true }), { x: 100, y: -50 + fastStep, zoom: 1.25 });
  assert.deepEqual(computeDirectionalPan(baseView, 'down', { fast: true }), { x: 100, y: -50 - fastStep, zoom: 1.25 });
  assert.deepEqual(computeDirectionalPan(baseView, 'left', { fast: true }), { x: 100 + fastStep, y: -50, zoom: 1.25 });
  assert.deepEqual(computeDirectionalPan(baseView, 'right', { fast: true }), { x: 100 - fastStep, y: -50, zoom: 1.25 });

  // Custom stepPx (e.g. smooth press-and-hold RAF pan)
  assert.deepEqual(computeDirectionalPan(baseView, 'right', { stepPx: 14 }), { x: 86, y: -50, zoom: 1.25 });

  // Unknown / malformed directions are clean immutable no-ops
  for (const badDir of ['diagonal', 'north', '', '   ', null, undefined, 42]) {
    const res = computeDirectionalPan(baseView, badDir);
    assert.notEqual(res, baseView, 'no-op pan should still return a new object');
    assert.deepEqual(res, { x: 100, y: -50, zoom: 1.25 }, `unknown direction ${String(badDir)} must be a no-op`);
  }

  // Verify baseView and mock scene nodes remain completely untouched
  assert.deepEqual(baseView, { x: 100, y: -50, zoom: 1.25 });
  assert.equal(JSON.stringify(mockNodes), nodeSnapshotBefore, 'panning must never mutate any node coordinates');
});

// 4. resolveNavigationCommandFromKey full matrix & strict guard suppression
await test('04 resolveNavigationCommandFromKey full key matrix & strict context guard suppression', () => {
  // Cardinal arrows (normal + Shift fast)
  const arrowCases = [
    ['ArrowUp', 'up'],
    ['ArrowDown', 'down'],
    ['ArrowLeft', 'left'],
    ['ArrowRight', 'right'],
  ];
  for (const [key, direction] of arrowCases) {
    assert.deepEqual(
      resolveNavigationCommandFromKey({ key, code: key }),
      { type: 'pan', direction, fast: false },
      `bare ${key} should pan ${direction}`
    );
    assert.deepEqual(
      resolveNavigationCommandFromKey({ key, code: key, shiftKey: true }),
      { type: 'pan', direction, fast: true },
      `Shift+${key} should fast-pan ${direction}`
    );
    assert.equal(
      resolveNavigationCommandFromKey({ key, code: key, ctrlKey: true }),
      null,
      `Ctrl+${key} must not hijack browser/app shortcut`
    );
    assert.equal(
      resolveNavigationCommandFromKey({ key, code: key, metaKey: true }),
      null,
      `Meta+${key} must not hijack OS/app shortcut`
    );
  }

  // Zoom in: +, =, NumpadAdd (standalone and Ctrl/Meta chord)
  for (const evt of [
    { key: '+' },
    { key: '=' },
    { key: '+', code: 'NumpadAdd' },
    { key: '', code: 'NumpadAdd' },
    { key: 'NumpadAdd' },
    { key: '+', ctrlKey: true },
    { key: '=', metaKey: true },
  ]) {
    assert.deepEqual(
      resolveNavigationCommandFromKey(evt),
      { type: 'zoom', direction: 'in' },
      `zoom-in expected for ${JSON.stringify(evt)}`
    );
  }

  // Zoom out: -, _, NumpadSubtract (standalone and Ctrl/Meta chord)
  for (const evt of [
    { key: '-' },
    { key: '_' },
    { key: '-', code: 'NumpadSubtract' },
    { key: '', code: 'NumpadSubtract' },
    { key: 'NumpadSubtract' },
    { key: '-', ctrlKey: true },
    { key: '_', metaKey: true },
  ]) {
    assert.deepEqual(
      resolveNavigationCommandFromKey(evt),
      { type: 'zoom', direction: 'out' },
      `zoom-out expected for ${JSON.stringify(evt)}`
    );
  }

  // Fit: Ctrl+0, Meta+0, Ctrl+Numpad0, Meta+Numpad0; bare 0 must be null
  for (const evt of [
    { key: '0', ctrlKey: true },
    { key: '0', metaKey: true },
    { key: '0', code: 'Numpad0', ctrlKey: true },
    { key: '', code: 'Numpad0', ctrlKey: true },
    { key: '', code: 'Numpad0', metaKey: true },
  ]) {
    assert.deepEqual(
      resolveNavigationCommandFromKey(evt),
      { type: 'fit' },
      `fit expected for ${JSON.stringify(evt)}`
    );
  }
  assert.equal(resolveNavigationCommandFromKey({ key: '0', code: 'Digit0' }), null, 'bare 0 must return null');
  assert.equal(resolveNavigationCommandFromKey({ key: '0', code: 'Numpad0' }), null, 'bare Numpad0 must return null');

  // Strict null suppression when any blocking guard is active
  const sampleValidEvents = [
    { key: 'ArrowUp', code: 'ArrowUp' },
    { key: 'ArrowDown', code: 'ArrowDown', shiftKey: true },
    { key: 'ArrowLeft', code: 'ArrowLeft' },
    { key: 'ArrowRight', code: 'ArrowRight' },
    { key: '+' },
    { key: '=' },
    { code: 'NumpadAdd' },
    { key: '-' },
    { key: '_' },
    { code: 'NumpadSubtract' },
    { key: '0', ctrlKey: true },
    { key: '0', metaKey: true },
    { code: 'Numpad0', ctrlKey: true },
  ];

  const blockingGuards = [
    { label: 'isEditableTarget', overrides: { isEditableTarget: true } },
    { label: 'isModalOpen', overrides: { isModalOpen: true } },
    { label: 'isWalk3dActive', overrides: { isWalk3dActive: true } },
    { label: '!is2dActive', overrides: { is2dActive: false } },
    { label: 'altKey', overrides: { altKey: true } },
  ];

  for (const guard of blockingGuards) {
    for (const baseEvt of sampleValidEvents) {
      const cmd = resolveNavigationCommandFromKey({ ...baseEvt, ...guard.overrides });
      assert.equal(
        cmd,
        null,
        `expected strict null suppression when ${guard.label} is active for ${JSON.stringify(baseEvt)}`
      );
    }
  }

  // Unrecognized / empty inputs return null cleanly
  assert.equal(resolveNavigationCommandFromKey(), null);
  assert.equal(resolveNavigationCommandFromKey(null), null);
  assert.equal(resolveNavigationCommandFromKey({ key: 'a', code: 'KeyA' }), null);
  assert.equal(resolveNavigationCommandFromKey({ key: 'Escape', code: 'Escape' }), null);
});

// 5. Static/contract check on modules/design-studio/ui/canvas2d.js
await test('05 canvas2d.js imports viewportNav2d.js, renders #ds2dNavPad D-pad & calls stopHoldPan in dispose()', () => {
  const src = fs.readFileSync(CANVAS2D_PATH, 'utf8');

  // Imports domain module & key helpers
  assert.match(
    src,
    /import\s*\{[\s\S]*?computeAnchoredZoom[\s\S]*?computeDirectionalPan[\s\S]*?resolveNavigationCommandFromKey[\s\S]*?\}\s*from\s*['"]\.\.\/domain\/viewportNav2d\.js['"]/,
    'canvas2d.js must import computeAnchoredZoom, computeDirectionalPan, and resolveNavigationCommandFromKey from ../domain/viewportNav2d.js'
  );

  // Renders #ds2dNavPad container with all 4 directional buttons + fit button
  assert.match(src, /id="ds2dNavPad"/, 'canvas2d.js must render #ds2dNavPad');
  for (const dir of ['up', 'down', 'left', 'right']) {
    assert.match(
      src,
      new RegExp(`data-nav-dir="${dir}"`),
      `canvas2d.js #ds2dNavPad must include data-nav-dir="${dir}" button`
    );
  }
  assert.match(
    src,
    /data-nav-act="fit"/,
    'canvas2d.js #ds2dNavPad must include data-nav-act="fit" button'
  );

  // Uses center-anchored zoom helper for toolbar +/- and keyboard +/-
  assert.match(src, /function\s+zoomAtCenter\s*\(/, 'canvas2d.js must define zoomAtCenter()');
  assert.match(src, /anchorX\s*=\s*rect\.width\s*\/\s*2/, 'zoomAtCenter must anchor horizontally at rect.width / 2');
  assert.match(src, /anchorY\s*=\s*rect\.height\s*\/\s*2/, 'zoomAtCenter must anchor vertically at rect.height / 2');

  // Calls stopHoldPan() inside dispose() and removes window hold-pan listeners
  const disposeMatch = src.match(/dispose\s*\(\)\s*\{([\s\S]*?)\n\s*\},?\s*\n\s*\};/);
  assert.ok(disposeMatch, 'canvas2d.js must return a dispose() method');
  const disposeBody = disposeMatch[1];
  assert.match(disposeBody, /\bstopHoldPan\s*\(\s*\)/, 'dispose() must call stopHoldPan()');
  assert.match(disposeBody, /removeEventListener\(\s*['"]blur['"]\s*,\s*(?:onWindowBlur|stopHoldPan)\s*\)/, 'dispose() must remove blur handler');
  assert.match(src, /\.walk3d-active,\s*\.walk3d-bar,\s*\.walk3d-pad/, 'canvas2d.js must guard real Walk3D active classes');
  assert.match(src, /\.ds-fp-window/, 'canvas2d.js must guard floating Live Faceplate dialog');
  assert.match(src, /ev\.detail\s*!==\s*0/, 'D-pad click must ignore pointer clicks to prevent touch double-pan');
  assert.equal(clampZoom('   '), 1, 'whitespace-only zoom must fall back to 1');
  assert.match(disposeBody, /removeEventListener\(\s*['"]pointerup['"]\s*,\s*stopHoldPan\s*\)/, 'dispose() must remove pointerup stopHoldPan listener');
  assert.match(disposeBody, /removeEventListener\(\s*['"]pointercancel['"]\s*,\s*stopHoldPan\s*\)/, 'dispose() must remove pointercancel stopHoldPan listener');
});

console.log(`\nSummary: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  process.exit(1);
}
