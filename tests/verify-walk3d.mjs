// Comprehensive Verification Suite for Clean-Layered 3D Plant Walkthrough & Strict Obstacle Collision
// Runs directly on Node.js v24+ using MERGE's vendored Three.js r180 (0 external dependencies).

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { registerHooks } from 'node:module';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

// Map bare 'three' imports to MERGE's vendored Three.js r180 ESM module
const THREE_URL = pathToFileURL(path.join(ROOT, 'vendor', 'three', 'three.module.min.js')).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'three') {
      return { url: THREE_URL, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const THREE = await import('three');
const { getGeometryBVH, walkRaycast, queryCapsuleBVH } = await import(
  pathToFileURL(path.join(ROOT, 'modules', '_core', 'walk3d', 'domain', 'walkRaycast3D.js')).href
);
const {
  WalkGeometry,
  WalkObstacleScene,
  collectWalkMeshes,
  isBodyClear,
  resolveWalkDisplacement,
} = await import(
  pathToFileURL(path.join(ROOT, 'modules', '_core', 'walk3d', 'domain', 'walkCollision3D.js')).href
);
const {
  computePlantWalkStart,
  computeCurrentViewWalkStart,
  inferWalkEyeHeight,
} = await import(
  pathToFileURL(path.join(ROOT, 'modules', '_core', 'walk3d', 'domain', 'walkSpawn3D.js')).href
);
const { WalkController3D } = await import(
  pathToFileURL(path.join(ROOT, 'modules', '_core', 'walk3d', 'application', 'walkController3D.js')).href
);

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    console.error(`  [FAIL] ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

function makeBox(w, h, d, x, y, z, mat = null) {
  const m = new THREE.Mesh(
    new THREE.BoxGeometry(w, h, d),
    mat || new THREE.MeshStandardMaterial({ color: 0x64748b })
  );
  m.position.set(x, y, z);
  m.updateMatrixWorld(true);
  return m;
}

console.log('=== MERGE AI SCADA SYSTEM BUILDER — Walk3D Clean Architecture & Collision Verification ===');

// 1. Layer purity & zero dependency check
await test('01 Clean layer purity & zero external dependencies', () => {
  const domainFiles = ['walkRaycast3D.js', 'walkCollision3D.js', 'walkSpawn3D.js'].map((f) =>
    fs.readFileSync(path.join(ROOT, 'modules', '_core', 'walk3d', 'domain', f), 'utf8')
  );
  for (const src of domainFiles) {
    assert.equal(/\b(window|document|HTMLElement)\b/.test(src), false, 'domain/ must have zero DOM references');
    assert.equal(/ngxLiquid/.test(src), false, 'domain/ must have zero product-specific ngxLiquid flags');
    assert.equal(/design-studio|twin3d|js\/store/.test(src), false, 'domain/ must have zero app imports');
  }

  const uiSrc = fs.readFileSync(
    path.join(ROOT, 'modules', '_core', 'walk3d', 'presentation', 'walkControlsUi.js'),
    'utf8'
  );
  assert.equal(/^\s*import\s+/m.test(uiSrc), false, 'presentation/walkControlsUi.js must have zero imports');

  const adapterSrc = fs.readFileSync(
    path.join(ROOT, 'modules', '_core', 'walk3d', 'adapters', 'threeViewportWalkAdapter.js'),
    'utf8'
  );
  assert.equal(/design-studio|twin3d|js\/store/.test(adapterSrc), false, 'adapters/ must have zero app store imports');
});

// 2. Regression R2-C1: closestPointOnTriangle BC-edge scratch aliasing
await test('02 Regression R2-C1: BC-edge Voronoi closest point has zero scratch-vector aliasing', () => {
  // Single triangle placed far from origin at X=50, Z=50 so origin-aliased corruption would show huge error
  const geom = new THREE.BufferGeometry();
  const verts = new Float32Array([
    50, 0, 50,   // A
    52, 0, 50,   // B
    52, 2, 50,   // C (edge BC is x=52, y in [0,2], z=50)
  ]);
  geom.setAttribute('position', new THREE.BufferAttribute(verts, 3));
  const mesh = new THREE.Mesh(geom, new THREE.MeshBasicMaterial());
  mesh.updateMatrixWorld(true);
  const bvh = getGeometryBVH(geom);

  // Place capsule so upper endpoint p1=(52.1, 1.0, 50.15) projects strictly into edge BC Voronoi region
  const segA = new THREE.Vector3(52.1, 0.2, 50.15);
  const segB = new THREE.Vector3(52.1, 1.0, 50.15);
  const contacts = [];
  queryCapsuleBVH(mesh, bvh, segA, segB, 0.35, contacts, null);
  assert.ok(contacts.length > 0, 'Expected contact against BC edge');
  const c = contacts[0];
  assert.ok(Math.abs(c.triPt.x - 52) < 1e-4, `triPt.x corrupted: ${c.triPt.x}`);
  assert.ok(Math.abs(c.triPt.z - 50) < 1e-4, `triPt.z corrupted: ${c.triPt.z}`);
  assert.ok(c.triPt.y >= -1e-4 && c.triPt.y <= 2 + 1e-4, `triPt.y out of range: ${c.triPt.y}`);
  const expectedDist = Math.hypot(0.1, 0.15);
  assert.ok(Math.abs(c.dist - expectedDist) < 1e-3, `dist mismatch: got ${c.dist}, expected ${expectedDist}`);
});

// 3. All 6 directions blocked by solid components (Forward, Back, Left, Right, Up, Down)
await test('03 Strict obstacle blocking in all 6 directions (F/B/L/R/Up/Down)', () => {
  const root = new THREE.Group();
  root.add(makeBox(2, 2.5, 2, 0, 1.25, -3));  // front (-Z)
  root.add(makeBox(2, 2.5, 2, 0, 1.25, 3));   // back (+Z)
  root.add(makeBox(2, 2.5, 2, -3, 1.25, 0));  // left (-X)
  root.add(makeBox(2, 2.5, 2, 3, 1.25, 0));   // right (+X)
  root.add(makeBox(4, 0.2, 4, 0, 2.6, 0));    // ceiling (+Y)
  root.add(makeBox(2, 0.8, 2, 0, 0.4, 0));    // low solid equipment at origin? No, test Down separately!
  root.children.pop();
  const meshes = collectWalkMeshes([root]);
  const origin = new THREE.Vector3(0, 1.65, 0);
  const opts = { eyeHeight: 1.65, floorY: 0 };

  const f = resolveWalkDisplacement(origin, new THREE.Vector3(0, 0, -5), meshes, opts);
  assert.equal(f.blocked, true);
  assert.ok(origin.z + f.displacement.z > -2.0, 'Clipped through front component');

  const b = resolveWalkDisplacement(origin, new THREE.Vector3(0, 0, 5), meshes, opts);
  assert.equal(b.blocked, true);
  assert.ok(origin.z + b.displacement.z < 2.0, 'Clipped through back component');

  const l = resolveWalkDisplacement(origin, new THREE.Vector3(-5, 0, 0), meshes, opts);
  assert.equal(l.blocked, true);
  assert.ok(origin.x + l.displacement.x > -2.0, 'Clipped through left component');

  const r = resolveWalkDisplacement(origin, new THREE.Vector3(5, 0, 0), meshes, opts);
  assert.equal(r.blocked, true);
  assert.ok(origin.x + r.displacement.x < 2.0, 'Clipped through right component');

  const u = resolveWalkDisplacement(origin, new THREE.Vector3(0, 3, 0), meshes, opts);
  assert.equal(u.blocked, true);
  assert.ok(origin.y + u.displacement.y < 2.5, 'Clipped through overhead ceiling');

  // Down onto floor clamp & down onto elevated equipment roof
  const dFloor = resolveWalkDisplacement(origin, new THREE.Vector3(0, -3, 0), meshes, opts);
  assert.ok(origin.y + dFloor.displacement.y >= 1.65 - 1e-4, 'Sank below floorY + eyeHeight');

  const roofRoot = new THREE.Group();
  roofRoot.add(makeBox(3, 1.2, 3, 0, 0.6, 0)); // equipment top at y = 1.2
  const roofMeshes = collectWalkMeshes([roofRoot]);
  const above = new THREE.Vector3(0, 3.8, 0); // feet at 2.15
  const dEquip = resolveWalkDisplacement(above, new THREE.Vector3(0, -2.0, 0), roofMeshes, opts);
  assert.equal(dEquip.blocked, true);
  assert.ok(above.y + dEquip.displacement.y >= 1.2 + 1.65 - 0.15, 'Sank into equipment top from above');
});

// 4. Thin pipes, handrails, overhead pipes, sloped panels & 50m anti-tunneling
await test('04 Thin pipes (2.6cm wire, 4.4cm handrail, 12cm overhead pipe), sloped panel & 50m anti-tunneling', () => {
  const opts = { eyeHeight: 1.65, floorY: 0, wallSlide: false };

  // 2.6cm vertical wire offset by 0.08m
  const wire = new THREE.Mesh(new THREE.CylinderGeometry(0.013, 0.013, 3.0, 8), new THREE.MeshBasicMaterial());
  wire.position.set(0.08, 1.5, -2.0);
  wire.updateMatrixWorld(true);
  const wRes = resolveWalkDisplacement(new THREE.Vector3(0, 1.65, 0), new THREE.Vector3(0, 0, -4.0), [wire], opts);
  assert.equal(wRes.blocked, true);
  assert.ok(wRes.displacement.z > -1.9, 'Passed through 2.6cm vertical wire');

  // 4.4cm horizontal handrail at y = 1.03m
  const rail = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 4.0, 8), new THREE.MeshBasicMaterial());
  rail.rotation.z = Math.PI / 2;
  rail.position.set(0, 1.03, -2.0);
  rail.updateMatrixWorld(true);
  const rRes = resolveWalkDisplacement(new THREE.Vector3(0, 1.65, 0), new THREE.Vector3(0, 0, -4.0), [rail], opts);
  assert.equal(rRes.blocked, true);
  assert.ok(rRes.displacement.z > -1.9, 'Passed through 4.4cm horizontal handrail');

  // 12cm overhead pipe at y = 2.15m offset z = -0.14m
  const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 4.0, 8), new THREE.MeshBasicMaterial());
  pipe.rotation.z = Math.PI / 2;
  pipe.position.set(0, 2.15, -0.14);
  pipe.updateMatrixWorld(true);
  const pRes = resolveWalkDisplacement(new THREE.Vector3(0, 1.65, 0), new THREE.Vector3(0, 1.5, 0), [pipe], opts);
  assert.equal(pRes.blocked, true);
  assert.ok(1.65 + pRes.displacement.y < 2.12, 'Passed through 12cm overhead pipe on Up');

  // 50m displacement against 2cm thin wall
  const thinWall = makeBox(6, 3, 0.02, 0, 1.5, -3.0);
  const tRes = resolveWalkDisplacement(new THREE.Vector3(0, 1.65, 0), new THREE.Vector3(0, 0, -50), [thinWall], opts);
  assert.equal(tRes.blocked, true);
  assert.ok(tRes.displacement.z > -2.99, `Tunneled through 2cm wall: z=${tRes.displacement.z}`);
});

// 5. Campus 0.08m slab + 0.22m plinth step-up, step-down & spawn
await test('05 Campus 0.22m raised plinth step-up, step-down & valid spawn', () => {
  const campus = new THREE.Group();
  const mainSlab = makeBox(40, 0.08, 30, 0, 0.04, 0); // topY = 0.08
  mainSlab.name = 'main_concrete_deck';
  const plinth = makeBox(10, 0.14, 10, 0, 0.15, -6);  // y = 0.08..0.22
  plinth.name = 'plinth_deck_etp';
  const tank = makeBox(2.5, 3.0, 2.5, 0, 1.72, -8);   // tank sitting on plinth
  campus.add(mainSlab, plinth, tank);

  const meshes = collectWalkMeshes([campus]);
  // Walk from walkway (z=0, y=1.65+0.08=1.73) onto plinth (z=-3, topY=0.22)
  const stepUp = resolveWalkDisplacement(new THREE.Vector3(0, 1.73, 0), new THREE.Vector3(0, 0, -3.0), meshes, {
    eyeHeight: 1.65,
    floorY: 0,
  });
  assert.equal(stepUp.blockedHorizontal, false, '0.22m campus plinth must NOT block horizontal walking');
  assert.ok(stepUp.displacement.z < -2.9, 'Did not reach plinth');
  assert.ok(1.73 + stepUp.displacement.y >= 1.85, `Expected step-up onto 0.22m plinth, got y=${1.73 + stepUp.displacement.y}`);

  // Walking further into the tank sitting ON the plinth must still block!
  const onPlinth = new THREE.Vector3(0, 1.73 + stepUp.displacement.y, -3.0);
  const hitTank = resolveWalkDisplacement(onPlinth, new THREE.Vector3(0, 0, -6.0), meshes, {
    eyeHeight: 1.65,
    floorY: 0,
  });
  assert.equal(hitTank.blocked, true, 'Tank on plinth must block');
  assert.ok(onPlinth.z + hitTank.displacement.z > -6.75, 'Walked into tank on plinth');

  // Spawn inside campus must be clear and at realistic 1.65m eyeHeight
  const start = computePlantWalkStart({ plantRoots: [campus], obstacleRoots: [campus], floorY: 0 });
  assert.equal(start.eyeHeight, 1.65);
  assert.equal(isBodyClear(start.position, new WalkGeometry(meshes), { eyeHeight: start.eyeHeight, bodyRadius: start.bodyRadius, floorY: 0 }), true);
});

// 6. Small preferredRoot never shrinks eyeHeight & open-doorway 5-sided room allows spawn
await test('06 Small preferredRoot preserves 1.65m eyeHeight & 5-sided open-doorway room allows interior spawn', () => {
  const plant = new THREE.Group();
  const valve = makeBox(0.6, 0.8, 0.6, 0, 0.4, 0);
  const tank = makeBox(3, 4, 3, 5, 2, -4);
  plant.add(valve, tank);

  const start = computePlantWalkStart({ plantRoots: [plant], obstacleRoots: [plant], preferredRoot: valve, floorY: 0 });
  assert.equal(start.eyeHeight, 1.65, `Expected 1.65m even with small valve selected, got ${start.eyeHeight}`);

  // 5-sided open-front hangar (floor, roof, back, left, right; +Z front open)
  const hangar = new THREE.Group();
  hangar.add(makeBox(10, 0.1, 10, 0, 0.05, 0));   // floor
  hangar.add(makeBox(10, 0.1, 10, 0, 4.05, 0));   // roof
  hangar.add(makeBox(10, 4.0, 0.2, 0, 2.0, -5));  // back
  hangar.add(makeBox(0.2, 4.0, 10, -5, 2.0, 0));  // left
  hangar.add(makeBox(0.2, 4.0, 10, 5, 2.0, 0));   // right
  const hGeom = new WalkGeometry(collectWalkMeshes([hangar]));
  assert.equal(
    isBodyClear(new THREE.Vector3(0, 1.65, 0), hGeom, { eyeHeight: 1.65, bodyRadius: 0.36, floorY: 0 }),
    true,
    'Open-doorway 5-sided hangar interior must be clear (not rejected as solid)'
  );

  // Truly closed 6-sided solid tank must still be rejected as solid
  const solidTank = makeBox(6, 6, 6, 0, 3, 0);
  const tGeom = new WalkGeometry(collectWalkMeshes([solidTank]));
  assert.equal(
    isBodyClear(new THREE.Vector3(0, 1.65, 0), tGeom, { eyeHeight: 1.65, bodyRadius: 0.36, floorY: 0 }),
    false,
    'Closed 6-sided solid tank interior must be rejected'
  );
});

// 7. WalkController3D UI/input regressions: onClick fires, external dialog Escape NOT hijacked, sibling 2D pane NOT hijacked
await test('07 WalkController3D: onClick works, external dialog Escape respected, sibling 2D pane not hijacked', () => {
  const listeners = { win: [], doc: [], el: [] };
  const addMock = (arr) => (type, fn, opts) => arr.push({ type, fn, capture: Boolean(opts === true || opts?.capture) });
  const remMock = (arr) => (type, fn, opts) => {
    const cap = Boolean(opts === true || opts?.capture);
    const idx = arr.findIndex((e) => e.type === type && e.fn === fn && e.capture === cap);
    if (idx >= 0) arr.splice(idx, 1);
  };

  const mockScope = {
    contains: (node) => node === mockCanvas || node === mockScope,
  };
  const mockCanvas = {
    tabIndex: -1,
    getAttribute: () => null,
    setAttribute: () => {},
    removeAttribute: () => {},
    focus: () => {},
    addEventListener: addMock(listeners.el),
    removeEventListener: remMock(listeners.el),
  };
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  let openDialogs = [];
  globalThis.window = {
    addEventListener: addMock(listeners.win),
    removeEventListener: remMock(listeners.win),
    getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
  };
  globalThis.document = {
    activeElement: mockCanvas,
    hidden: false,
    addEventListener: addMock(listeners.doc),
    removeEventListener: remMock(listeners.doc),
    querySelectorAll: () => openDialogs,
  };

  try {
    const cam = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 100);
    let clicks = 0;
    let exits = 0;
    const ctrl = new WalkController3D({
      camera: cam,
      domElement: mockCanvas,
      scopeElement: mockScope,
      start: { position: new THREE.Vector3(0, 1.65, 5), target: new THREE.Vector3(0, 1.65, 0) },
      getObstacleRoots: () => [],
      onClick: () => { clicks += 1; },
      onExit: () => { exits += 1; },
    });

    // Simulate real browser dispatch order: window capture -> target -> window bubble
    const dispatchPointer = (type, ev) => {
      for (const l of [...listeners.win]) if (l.type === type && l.capture) l.fn(ev);
      for (const l of [...listeners.el]) if (l.type === type) l.fn(ev);
      for (const l of [...listeners.win]) if (l.type === type && !l.capture) l.fn(ev);
    };

    dispatchPointer('pointerdown', { type: 'pointerdown', button: 0, pointerId: 1, clientX: 100, clientY: 100, target: mockCanvas, preventDefault() {} });
    dispatchPointer('pointerup', { type: 'pointerup', button: 0, pointerId: 1, clientX: 101, clientY: 100, target: mockCanvas, preventDefault() {} });
    assert.equal(clicks, 1, 'onClick must fire on clean click (<5px drag)');

    // Open external dialog -> Escape must NOT exit walk
    const mockDialog = { closest: (sel) => (sel.includes('dialog') ? mockDialog : null) };
    openDialogs = [mockDialog];
    let prevented = false;
    for (const l of [...listeners.win]) {
      if (l.type === 'keydown') {
        l.fn({ code: 'Escape', target: mockDialog, preventDefault() { prevented = true; }, stopPropagation() {} });
      }
    }
    assert.equal(exits, 0, 'Escape inside open external dialog must NOT exit Walk Mode');
    assert.equal(prevented, false);

    // Sibling 2D pane pointerdown -> Delete/KeyW must NOT be stolen
    openDialogs = [];
    const mock2dNode = { tagName: 'DIV', closest: (sel) => (sel.includes('#ds2dHost') ? mock2dNode : null) };
    for (const l of [...listeners.win]) if (l.type === 'pointerdown' && l.capture) l.fn({ target: mock2dNode });
    let delPrevented = false;
    for (const l of [...listeners.win]) {
      if (l.type === 'keydown') {
        l.fn({ code: 'Delete', target: mock2dNode, preventDefault() { delPrevented = true; }, stopPropagation() {} });
      }
    }
    assert.equal(delPrevented, false, 'Delete inside sibling 2D pane must NOT be stolen by WalkController3D');

    // Focus back to 3D scope -> Escape MUST exit walk
    for (const l of [...listeners.win]) if (l.type === 'pointerdown' && l.capture) l.fn({ target: mockCanvas });
    for (const l of [...listeners.win]) {
      if (l.type === 'keydown') {
        l.fn({ code: 'Escape', target: mockCanvas, preventDefault() {}, stopPropagation() {} });
      }
    }
    assert.equal(exits, 1, 'Escape in 3D walk mode with no external dialog must exit walk');

    ctrl.dispose();
    assert.equal(listeners.win.length, 0, 'All window listeners must be removed on dispose');
    assert.equal(listeners.doc.length, 0, 'All document listeners must be removed on dispose');
    assert.equal(listeners.el.length, 0, 'All element listeners must be removed on dispose');
  } finally {
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
  }
});

// 8. Cache TTL check (no 60fps thrash)
await test('08 WalkObstacleScene caches across consecutive 60fps frames without thrashing', () => {
  let rootCalls = 0;
  const wall = makeBox(2, 2, 2, 0, 1, -4);
  const cache = new WalkObstacleScene(() => {
    rootCalls += 1;
    return [wall];
  }, 250);

  const g1 = cache.getGeometry(1000);
  const g2 = cache.getGeometry(1017); // next 60fps frame (+17ms)
  const g3 = cache.getGeometry(1034); // +34ms
  assert.equal(g1, g2, 'Should reuse WalkGeometry across 60fps frames');
  assert.equal(g2, g3);
  assert.equal(rootCalls, 1, 'Should not re-traverse scene on consecutive 60fps frames');

  cache.invalidate();
  const g4 = cache.getGeometry(1035);
  assert.notEqual(g3, g4, 'invalidate() must refresh immediately');
  assert.equal(rootCalls, 2);
});

if (process.exitCode) {
  console.error(`\nFAILED: ${passed} passed before failure.`);
  process.exit(1);
}
console.log(`\nALL ${passed} WALK3D VERIFICATION SUITES PASSED!`);
