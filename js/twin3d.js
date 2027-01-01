// Persistent Lifecycle 3D PBR Factory Digital Twin (three@0.180.0 MIT + Automatic 2.5D Isometric Canvas Fallback)
// Architectural Precision: Clipped 23x14 Grid, 4 Steel H-Columns, Top-Mounted Risers + Branch Conduits,
// Rectangular CAD Corner-Bracket Reticle, Contact AO Quads, Zero-Collision Screen-Space Callout Solver,
// Full Daylight Slate 3D Palette, Real .glb/.gltf Importer (GLTFLoader), 3D Transform Gizmo (TransformControls) & Multi-Floor Selector

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { GLTFLoader } from '../vendor/three/GLTFLoader.js';
import { TransformControls } from '../vendor/three/TransformControls.js';
import { state, isAssetAllowed, getEffectiveQuality, getEffectiveSnapshot, getSiteBlueprint } from './store.js';
import { escHtml } from './utils.js';
import { createThreeViewportWalkAdapter } from '../modules/_core/walk3d/index.js';

const FLOOR_ALIASES = {
  all: 'all',
  ground: 'ground',
  mezzanine: 'mezzanine',
  mezz: 'mezzanine',
  rooftop: 'rooftop',
  roof: 'rooftop',
};
const VALID_GIZMO_MODES = new Set(['off', 'translate', 'rotate', 'scale']);

function classifyAssetFloor(id, asset) {
  if (!asset) return 'ground';
  if (asset.kind === 'solar' || /^PV-/i.test(id)) return 'rooftop';
  if (asset.kind === 'incomer' || asset.kind === 'feeder') return 'mezzanine';
  return 'ground';
}

function getDynamicPresets() {
  const isPharma = state.activeSite === 'ctg-02';
  const assets = state.assets || getSiteBlueprint().assets;
  const chl = assets[isPharma ? 'CHL-P1' : 'CHL-01'];
  const sol = assets[isPharma ? 'PV-P1' : 'PV-01'];
  const tx = assets[isPharma ? 'TX-P1' : 'TX-01'];
  const inc = assets[isPharma ? 'MTR-P1' : 'MTR-01'];

  const chlPos = chl?.pos3d || (isPharma ? [-1.2, 0, 3.0] : [3.2, 0, 2.8]);
  const solPos = sol?.pos3d || [5.6, 0, -4.4];
  const swX = tx && inc ? (tx.pos3d[0] + inc.pos3d[0]) / 2 : -4.6;
  const swZ = tx ? tx.pos3d[2] : -4.0;

  return {
    iso:        { pos: [18.8, 15.4, 20.2], target: [0.2, 0.8, -0.4] },
    top:        { pos: [0.01, 27.0, 0.5],  target: [0.2, 0, -0.4] },
    chiller:    { pos: [chlPos[0] + 4.8, 5.6, chlPos[2] + 6.8], target: [chlPos[0], 1.2, chlPos[2]] },
    switchgear: { pos: [swX - 4.6, 6.4, swZ + 7.6], target: [swX, 1.4, swZ] },
    solar:      { pos: [solPos[0] + 5.0, 6.8, solPos[2] - 6.0], target: [solPos[0], 1.4, solPos[2]] },
  };
}

function createContactAoTexture() {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d');
  const grad = ctx.createRadialGradient(64, 64, 18, 64, 64, 62);
  grad.addColorStop(0, 'rgba(0,0,0,0.52)');
  grad.addColorStop(0.65, 'rgba(0,0,0,0.22)');
  grad.addColorStop(1, 'rgba(0,0,0,0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

function buildClippedGridGeometry(width = 23, depth = 14, step = 1) {
  const verts = [];
  const halfW = width / 2;
  const halfD = depth / 2;
  for (let x = -halfW; x <= halfW + 1e-4; x += step) {
    verts.push(x, 0, -halfD, x, 0, halfD);
  }
  for (let z = -halfD; z <= halfD + 1e-4; z += step) {
    verts.push(-halfW, 0, z, halfW, 0, z);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  return geo;
}

function buildCornerBracketReticle(halfW = 1.72, halfD = 1.42, arm = 0.42, thick = 0.065) {
  const grp = new THREE.Group();
  grp.userData.walkIgnore = true;
  const mat = new THREE.MeshBasicMaterial({ color: 0x22c3e6, transparent: true, opacity: 0.0, side: THREE.DoubleSide });
  const corners = [
    [-1, -1], [1, -1], [-1, 1], [1, 1],
  ];
  corners.forEach(([sx, sz]) => {
    const hBar = new THREE.Mesh(new THREE.PlaneGeometry(arm, thick), mat);
    hBar.rotation.x = -Math.PI / 2;
    hBar.position.set(sx * (halfW - arm / 2), 0.045, sz * halfD);
    grp.add(hBar);

    const vBar = new THREE.Mesh(new THREE.PlaneGeometry(thick, arm), mat);
    vBar.rotation.x = -Math.PI / 2;
    vBar.position.set(sx * halfW, 0.045, sz * (halfD - arm / 2));
    grp.add(vBar);
  });
  return { group: grp, mat };
}

// Built-in minimal valid glTF 2.0 binary (.glb) industrial machine generator (100% offline, parsed via real GLTFLoader.parse)
function appendBoxToGeometryArrays(positions, normals, indices, cx, cy, cz, sx, sy, sz) {
  const hx = sx / 2;
  const hy = sy / 2;
  const hz = sz / 2;
  const faces = [
    { n: [0, 0, 1],  v: [[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]] },
    { n: [0, 0, -1], v: [[hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz]] },
    { n: [0, 1, 0],  v: [[-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz], [-hx, hy, -hz]] },
    { n: [0, -1, 0], v: [[-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz]] },
    { n: [1, 0, 0],  v: [[hx, -hy, hz], [hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz]] },
    { n: [-1, 0, 0], v: [[-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz]] },
  ];
  for (const f of faces) {
    const base = positions.length / 3;
    for (const [vx, vy, vz] of f.v) {
      positions.push(cx + vx, cy + vy, cz + vz);
      normals.push(f.n[0], f.n[1], f.n[2]);
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
}

export function buildMinimalSampleGlb(name = 'NGX-Turbine-Skid') {
  const positions = [];
  const normals = [];
  const indices = [];

  // Industrial skid base + main cabinet body + side motor housing + top manifold (4 fused boxes)
  appendBoxToGeometryArrays(positions, normals, indices, 0, 0.14, 0, 2.2, 0.28, 1.6);
  appendBoxToGeometryArrays(positions, normals, indices, -0.1, 0.92, 0, 1.65, 1.28, 1.25);
  appendBoxToGeometryArrays(positions, normals, indices, 0.72, 0.72, 0, 0.65, 0.88, 0.92);
  appendBoxToGeometryArrays(positions, normals, indices, -0.1, 1.72, 0, 1.1, 0.34, 0.82);

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    if (positions[i] < minX) minX = positions[i];
    if (positions[i] > maxX) maxX = positions[i];
    if (positions[i + 1] < minY) minY = positions[i + 1];
    if (positions[i + 1] > maxY) maxY = positions[i + 1];
    if (positions[i + 2] < minZ) minZ = positions[i + 2];
    if (positions[i + 2] > maxZ) maxZ = positions[i + 2];
  }

  const posArr = new Float32Array(positions);
  const normArr = new Float32Array(normals);
  const idxArr = new Uint16Array(indices);
  const vertCount = posArr.length / 3;

  const posBytes = posArr.byteLength;
  const normBytes = normArr.byteLength;
  const idxBytes = idxArr.byteLength;
  const rawBinLen = posBytes + normBytes + idxBytes;
  const paddedBinLen = Math.ceil(rawBinLen / 4) * 4;

  const binBuf = new Uint8Array(paddedBinLen);
  binBuf.set(new Uint8Array(posArr.buffer), 0);
  binBuf.set(new Uint8Array(normArr.buffer), posBytes);
  binBuf.set(new Uint8Array(idxArr.buffer), posBytes + normBytes);

  const lower = String(name || '').toLowerCase();
  const baseColor = lower.includes('solar') || lower.includes('pv')
    ? [0.09, 0.68, 0.48, 1.0]
    : lower.includes('switch') || lower.includes('mcc')
      ? [0.32, 0.44, 0.58, 1.0]
      : [0.16, 0.64, 0.78, 1.0];

  const gltfJson = {
    asset: { version: '2.0', generator: 'NGX-SCADA-Twin3D-GLB-Builder' },
    scene: 0,
    scenes: [{ name: 'NGXSampleScene', nodes: [0] }],
    nodes: [{ name: String(name || 'NGX-Sample-Unit'), mesh: 0 }],
    meshes: [{
      name: `${String(name || 'NGX-Sample-Unit')}_Mesh`,
      primitives: [{
        attributes: { POSITION: 0, NORMAL: 1 },
        indices: 2,
        material: 0,
      }],
    }],
    materials: [{
      name: 'NGXIndustrialPBR',
      pbrMetallicRoughness: {
        baseColorFactor: baseColor,
        metallicFactor: 0.55,
        roughnessFactor: 0.36,
      },
    }],
    buffers: [{ byteLength: rawBinLen }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posBytes, target: 34962 },
      { buffer: 0, byteOffset: posBytes, byteLength: normBytes, target: 34962 },
      { buffer: 0, byteOffset: posBytes + normBytes, byteLength: idxBytes, target: 34963 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: vertCount, type: 'VEC3', min: [minX, minY, minZ], max: [maxX, maxY, maxZ] },
      { bufferView: 1, componentType: 5126, count: vertCount, type: 'VEC3' },
      { bufferView: 2, componentType: 5123, count: idxArr.length, type: 'SCALAR' },
    ],
  };

  const jsonBytes = new TextEncoder().encode(JSON.stringify(gltfJson));
  const paddedJsonLen = Math.ceil(jsonBytes.length / 4) * 4;
  const totalLen = 12 + 8 + paddedJsonLen + 8 + paddedBinLen;

  const glb = new ArrayBuffer(totalLen);
  const dv = new DataView(glb);
  const out = new Uint8Array(glb);

  // GLB Header (12 bytes)
  dv.setUint32(0, 0x46546c67, true); // 'glTF'
  dv.setUint32(4, 2, true);          // version 2
  dv.setUint32(8, totalLen, true);   // total file length

  // Chunk 0: JSON
  dv.setUint32(12, paddedJsonLen, true);
  dv.setUint32(16, 0x4e4f534a, true); // 'JSON'
  out.set(jsonBytes, 20);
  for (let i = jsonBytes.length; i < paddedJsonLen; i++) out[20 + i] = 0x20;

  // Chunk 1: BIN
  const binChunkOffset = 20 + paddedJsonLen;
  dv.setUint32(binChunkOffset, paddedBinLen, true);
  dv.setUint32(binChunkOffset + 4, 0x004e4942, true); // 'BIN\0'
  out.set(binBuf, binChunkOffset + 8);

  return glb;
}

function disposeObject3DTree(root) {
  if (!root) return;
  root.traverse((obj) => {
    if (obj.geometry) obj.geometry.dispose();
    if (obj.material) {
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      mats.forEach((m) => {
        if (m.map && m.map.dispose) m.map.dispose();
        if (m.normalMap && m.normalMap.dispose) m.normalMap.dispose();
        if (m.roughnessMap && m.roughnessMap.dispose) m.roughnessMap.dispose();
        if (m.metalnessMap && m.metalnessMap.dispose) m.metalnessMap.dispose();
        if (m.emissiveMap && m.emissiveMap.dispose) m.emissiveMap.dispose();
        m.dispose();
      });
    }
  });
}

class Twin3DController {
  constructor() {
    this.host = null;
    this.onSelect = null;
    this.mode = 'none'; // 'webgl' | 'canvas25d'
    this.paused = true;
    this.rafId = null;

    // Multi-floor, Gizmo & Imported GLB state
    this.activeFloor = 'all'; // 'all' | 'ground' | 'mezzanine' | 'rooftop'
    this.gizmoMode = 'off';   // 'off' | 'translate' | 'rotate' | 'scale'
    this.gizmoDragging = false;
    this.transformControls = null;
    this.transformHelper = null;
    this.gltfLoader = null;
    this.importedGroup = null;
    this.importedModels = new Map();
    this.importedSeq = 0;
    this.selectedGlbId = null;

    // WebGL members
    this.renderer = null;
    this.labelRenderer = null;
    this.scene = null;
    this.camera = null;
    this.controls = null;
    this.siteGroup = null;
    this.floorMat = null;
    this.gridMat = null;
    this.borderMat = null;
    this.busMat = null;
    this.steelMat = null;
    this.rooftopSlabMat = null;
    this.rooftopEdgeMat = null;
    this.mezzDeckMat = null;
    this.mezzEdgeMat = null;
    this.hemiLight = null;
    this.aoTex = null;
    this.assetMeshes = new Map();
    this.plinthMats = [];
    this.flowParticles = [];
    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();
    this.camLerp = null;
    this.resizeObs = null;
    this.lastTheme = null;
    this.walkAdapter = null;
    this._lastFrameTs = 0;

    // 2.5D fallback members
    this.fbCanvas = null;
    this.fbCtx = null;
    this.fbHitBoxes = [];
    this.fbAngle = 0;
    this.fbPanX = 0;
    this.fbPanY = 0;
    this.fbZoom = 1.0;
    this.fbTargetPanX = 0;
    this.fbTargetPanY = 0;
    this.fbTargetZoom = 1.0;
  }

  mount(hostEl, onSelect) {
    if (!hostEl) return;
    if (this.host === hostEl && this.mode !== 'none') {
      this.resize();
      this.resume();
      return;
    }
    if (this.host && this.host !== hostEl) {
      this.dispose();
    }
    this.host = hostEl;
    this.onSelect = onSelect;
    hostEl.innerHTML = '';

    try {
      const testCanvas = document.createElement('canvas');
      const gl = testCanvas.getContext('webgl2') || testCanvas.getContext('webgl');
      if (!gl) throw new Error('WebGL unavailable');
      this._initWebGL(hostEl);
      this.mode = 'webgl';
      state.twinBackend = 'Three.js 0.180.0 PBR WebGL';
    } catch {
      this._initCanvas25D(hostEl);
      this.mode = 'canvas25d';
      state.twinBackend = '2.5D Isometric Canvas Fallback';
    }

    this.resizeObs = new ResizeObserver(() => this.resize());
    this.resizeObs.observe(hostEl);
    this.rebuildSite();
    this.resize();
    this.resume();
  }

  _initWebGL(hostEl) {
    const w = Math.max(320, hostEl.clientWidth || 640);
    const h = Math.max(300, hostEl.clientHeight || 410);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    hostEl.appendChild(this.renderer.domElement);

    this.labelRenderer = new CSS2DRenderer();
    this.labelRenderer.setSize(w, h);
    this.labelRenderer.domElement.className = 'twin-3d-label-layer';
    this.labelRenderer.domElement.style.position = 'absolute';
    this.labelRenderer.domElement.style.top = '0';
    this.labelRenderer.domElement.style.left = '0';
    this.labelRenderer.domElement.style.zIndex = '2';
    this.labelRenderer.domElement.style.pointerEvents = 'none';
    this.labelRenderer.domElement.style.overflow = 'hidden';
    hostEl.appendChild(this.labelRenderer.domElement);

    this.scene = new THREE.Scene();

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    this.aoTex = createContactAoTexture();
    this.gltfLoader = new GLTFLoader();

    this.camera = new THREE.PerspectiveCamera(42, w / h, 0.2, 140);
    this.camera.position.set(18.8, 15.4, 20.2);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI / 2.08;
    this.controls.minDistance = 5;
    this.controls.maxDistance = 46;
    this.controls.target.set(0.2, 0.8, -0.4);

    // 3D TransformControls Gizmo (Three.js r180 getHelper() API)
    this.transformControls = new TransformControls(this.camera, this.renderer.domElement);
    this.transformControls.setSize(0.76);
    this.transformHelper = typeof this.transformControls.getHelper === 'function'
      ? this.transformControls.getHelper()
      : this.transformControls;
    this.transformHelper.visible = false;
    this.scene.add(this.transformHelper);

    this.transformControls.addEventListener('dragging-changed', (event) => {
      this.gizmoDragging = !!event.value;
      if (this.controls) this.controls.enabled = !event.value && !this.isWalking();
    });
    this.transformControls.addEventListener('objectChange', () => {
      this._onGizmoObjectChange();
    });

    // Calibrated industrial 3-point lighting
    this.hemiLight = new THREE.HemisphereLight(0xdce8f8, 0x1b2029, 0.72);
    this.scene.add(this.hemiLight);

    const dir = new THREE.DirectionalLight(0xffffff, 1.38);
    dir.position.set(12, 18, 10);
    dir.castShadow = true;
    dir.shadow.mapSize.set(1024, 1024);
    dir.shadow.camera.near = 2;
    dir.shadow.camera.far = 48;
    dir.shadow.camera.left = -16;
    dir.shadow.camera.right = 16;
    dir.shadow.camera.top = 14;
    dir.shadow.camera.bottom = -14;
    this.scene.add(dir);

    const fill = new THREE.DirectionalLight(0x22c3e6, 0.32);
    fill.position.set(-14, 8, -10);
    this.scene.add(fill);

    // Architectural Factory Floor Slab (24 x 15)
    this.floorMat = new THREE.MeshStandardMaterial({ color: 0x181d24, roughness: 0.86, metalness: 0.10, transparent: false, opacity: 1.0 });
    const floor = new THREE.Mesh(new THREE.BoxGeometry(24, 0.35, 15), this.floorMat);
    floor.position.set(0, -0.175, 0);
    floor.receiveShadow = true;
    floor.userData.walkIgnore = true;
    this.scene.add(floor);

    // Clipped Procedural Rectangular 23x14 Grid (ZERO overhang into void!)
    this.gridMat = new THREE.LineBasicMaterial({ color: 0x2a3342, transparent: true, opacity: 0.65 });
    const clippedGrid = new THREE.LineSegments(buildClippedGridGeometry(23, 14, 1), this.gridMat);
    clippedGrid.position.y = 0.012;
    clippedGrid.userData.walkIgnore = true;
    this.scene.add(clippedGrid);

    // Perimeter Safety Line
    const borderGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(23.5, 0.03, 14.5));
    this.borderMat = new THREE.LineBasicMaterial({ color: 0x22c3e6, transparent: true, opacity: 0.42 });
    const borderLine = new THREE.LineSegments(borderGeo, this.borderMat);
    borderLine.position.y = 0.025;
    borderLine.userData.walkIgnore = true;
    this.scene.add(borderLine);

    this.siteGroup = new THREE.Group();
    this.scene.add(this.siteGroup);

    this.importedGroup = new THREE.Group();
    this.scene.add(this.importedGroup);

    this._syncThemePalette();

    this.walkAdapter?.dispose?.();
    this.walkAdapter = createThreeViewportWalkAdapter({
      hostEl,
      scopeEl: hostEl.closest('.twin-3d-wrap') || hostEl,
      wrapEl: hostEl.closest('.twin-3d-wrap') || hostEl.parentElement,
      labelEl: this.labelRenderer.domElement,
      canvasEl: this.renderer.domElement,
      camera: this.camera,
      controls: this.controls,
      transformControls: this.transformControls,
      getPlantRoots: () => [this.siteGroup, this.importedGroup].filter((r) => r && r.visible !== false),
      getObstacleRoots: () => [this.siteGroup, this.importedGroup].filter(Boolean),
      getPreferredRoot: () => {
        if (this.selectedGlbId && this.importedModels.has(this.selectedGlbId)) {
          return this.importedModels.get(this.selectedGlbId).group;
        }
        if (state.selectedAsset && this.assetMeshes.has(state.selectedAsset)) {
          return this.assetMeshes.get(state.selectedAsset).group;
        }
        return null;
      },
      getFloorY: () => 0,
      onEnterWalk: () => {
        this.camLerp = null;
        if (this.transformHelper) this.transformHelper.visible = false;
        this._emitWalkState(true);
      },
      onExitWalk: () => {
        this.camLerp = null;
        this.resize();
        this._syncGizmoAttachment();
        this._emitWalkState(false);
      },
      onClickInWalk: (e) => {
        this._pickAssetAtEvent(e);
      },
    });

    // Raycast selection (click vs drag, gizmo-safe & walk-safe)
    let downPt = { x: 0, y: 0 };
    this.renderer.domElement.addEventListener('pointerdown', (e) => {
      if (this.isWalking()) return;
      downPt = { x: e.clientX, y: e.clientY };
    });
    this.renderer.domElement.addEventListener('pointerup', (e) => {
      if (this.isWalking()) return;
      if (this.gizmoDragging || this.transformControls?.axis !== null) return;
      if (Math.hypot(e.clientX - downPt.x, e.clientY - downPt.y) > 6) return;
      this._pickAssetAtEvent(e);
    });
  }

  _pickAssetAtEvent(e) {
    if (!this.renderer || !this.camera) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    this.pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const targets = [];
    this.assetMeshes.forEach((entry) => targets.push(...entry.hitMeshes));
    this.importedModels.forEach((entry) => targets.push(...entry.hitMeshes));
    const hits = this.raycaster.intersectObjects(targets, false);
    if (hits.length > 0 && hits[0].object.userData.assetId) {
      const hitId = hits[0].object.userData.assetId;
      if (hits[0].object.userData.isImportedGlb) {
        this.selectedGlbId = hitId;
        this._syncGizmoAttachment();
        this._syncImportedReticles();
      } else {
        this.selectedGlbId = null;
        this.onSelect?.(hitId);
        this._syncGizmoAttachment();
        this._syncImportedReticles();
      }
    }
  }

  _onGizmoObjectChange() {
    const obj = this.transformControls?.object;
    if (!obj) return;
    if (this.gizmoMode === 'translate') {
      obj.position.x = Math.max(-10.8, Math.min(10.8, obj.position.x));
      obj.position.y = Math.max(0, Math.min(6.0, obj.position.y));
      obj.position.z = Math.max(-6.4, Math.min(6.4, obj.position.z));
    } else if (this.gizmoMode === 'scale') {
      obj.scale.x = Math.max(0.25, Math.min(4.0, obj.scale.x));
      obj.scale.y = Math.max(0.25, Math.min(4.0, obj.scale.y));
      obj.scale.z = Math.max(0.25, Math.min(4.0, obj.scale.z));
    }

    const id = obj.userData?.assetId;
    if (!id) return;
    if (this.assetMeshes.has(id)) {
      const entry = this.assetMeshes.get(id);
      entry.pos.set(obj.position.x, obj.position.y + 1.2, obj.position.z);
      if (state.assets[id]) {
        state.assets[id].pos3d = [
          +obj.position.x.toFixed(2),
          +obj.position.y.toFixed(2),
          +obj.position.z.toFixed(2),
        ];
      }
    } else if (this.importedModels.has(id)) {
      const glbEntry = this.importedModels.get(id);
      glbEntry.pos.copy(obj.position);
    }
  }

  _resolveGizmoTarget() {
    if (this.selectedGlbId && this.importedModels.has(this.selectedGlbId)) {
      return { id: this.selectedGlbId, group: this.importedModels.get(this.selectedGlbId).group };
    }
    if (state.selectedAsset && this.assetMeshes.has(state.selectedAsset)) {
      return { id: state.selectedAsset, group: this.assetMeshes.get(state.selectedAsset).group };
    }
    const firstAsset = this.assetMeshes.values().next().value;
    if (firstAsset) return { id: firstAsset.id, group: firstAsset.group };
    const firstGlb = this.importedModels.values().next().value;
    if (firstGlb) return { id: firstGlb.id, group: firstGlb.group };
    return null;
  }

  _syncGizmoAttachment() {
    if (!this.transformControls || !this.transformHelper) return;
    if (this.isWalking() || this.gizmoMode === 'off') {
      this.transformControls.detach();
      this.transformHelper.visible = false;
      return;
    }
    const target = this._resolveGizmoTarget();
    if (!target) {
      this.transformControls.detach();
      this.transformHelper.visible = false;
      return;
    }
    this.transformControls.setMode(this.gizmoMode);
    this.transformControls.attach(target.group);
    this.transformHelper.visible = true;
  }

  _syncImportedReticles() {
    const isLight = state.theme === 'light';
    const selCol = isLight ? 0x0284c7 : 0x22c3e6;
    this.importedModels.forEach((entry, id) => {
      const isSel = this.selectedGlbId === id;
      if (entry.reticleMat) {
        entry.reticleMat.color.setHex(selCol);
        entry.reticleMat.opacity = isSel ? 0.95 : 0.25;
      }
      if (entry.calloutEl) {
        entry.calloutEl.classList.toggle('selected', isSel);
      }
    });
  }

  setFloor(floor = 'all') {
    const key = String(floor || 'all').toLowerCase();
    const next = FLOOR_ALIASES[key] || 'all';
    this.activeFloor = next;
    state.twinFloor = FLOOR_ALIASES[key] ? floor : 'all';
    this.assetMeshes.forEach((entry) => {
      const floorMatch = next === 'all' || entry.floor === next;
      if (entry.group) {
        entry.group.userData.walkIgnore = !floorMatch;
      }
      if (Array.isArray(entry.conduitMeshes)) {
        const conduitVisible = next === 'all' || next === 'mezzanine' || entry.floor === next;
        entry.conduitMeshes.forEach((m) => {
          if (m) m.userData.walkIgnore = !conduitVisible;
        });
      }
    });
    if (this.busBar) {
      this.busBar.userData.walkIgnore = !(next === 'all' || next === 'mezzanine');
    }
    if (Array.isArray(this.steelColumns)) {
      const colsVisible = next === 'all' || next === 'ground' || next === 'mezzanine';
      this.steelColumns.forEach((col) => {
        if (col) col.userData.walkIgnore = !colsVisible;
      });
    }
    if (this.isWalking()) {
      this.walkAdapter.notifySceneChanged();
    }
    this.update(getEffectiveSnapshot());
    return next;
  }

  setGizmoMode(mode = 'off') {
    const next = VALID_GIZMO_MODES.has(mode) ? mode : 'off';
    this.gizmoMode = next;
    state.twinGizmoMode = next;
    if (this.mode === 'webgl') {
      this._syncGizmoAttachment();
    }
    const target = this._resolveGizmoTarget();
    return { ok: true, mode: next, targetId: target?.id || null };
  }

  async importGlbBuffer(arrayBuffer, filename = 'imported-model.glb') {
    const cleanName = String(filename || 'imported-model.glb').replace(/[^\w.\-\s]/g, '').slice(0, 42) || 'imported-model.glb';
    const shortLabel = cleanName.replace(/\.(glb|gltf)$/i, '').slice(0, 18);

    // Normalize input into ArrayBuffer or JSON string for GLTFLoader.parse
    let parseInput = arrayBuffer;
    let sizeBytes = 0;
    if (arrayBuffer instanceof ArrayBuffer) {
      sizeBytes = arrayBuffer.byteLength;
    } else if (ArrayBuffer.isView(arrayBuffer)) {
      sizeBytes = arrayBuffer.byteLength;
      parseInput = arrayBuffer.buffer.slice(arrayBuffer.byteOffset, arrayBuffer.byteOffset + arrayBuffer.byteLength);
    } else if (typeof arrayBuffer === 'string') {
      sizeBytes = arrayBuffer.length;
    } else {
      return { ok: false, error: 'Unsupported GLB/GLTF buffer input.' };
    }

    if (sizeBytes < 12) {
      return { ok: false, error: 'Empty or truncated .glb/.gltf file.' };
    }

    // If a UTF-8 .gltf JSON file was passed as ArrayBuffer, decode it for GLTFLoader.parse
    if (parseInput instanceof ArrayBuffer) {
      const head = new Uint8Array(parseInput, 0, Math.min(4, parseInput.byteLength));
      const isGlbMagic = head[0] === 0x67 && head[1] === 0x6c && head[2] === 0x54 && head[3] === 0x46;
      if (!isGlbMagic) {
        const text = new TextDecoder().decode(parseInput).trim();
        if (text.startsWith('{')) {
          parseInput = text;
        } else {
          return { ok: false, error: 'Invalid binary .glb header (expected "glTF" magic or .gltf JSON).' };
        }
      }
    }

    this.importedSeq += 1;
    const glbId = `GLB-${String(this.importedSeq).padStart(2, '0')}`;

    // 2.5D fallback path when WebGL is unavailable
    if (this.mode !== 'webgl' || !this.scene || !this.gltfLoader) {
      const slotIdx = this.importedModels.size;
      const pos3d = [Math.max(-8, Math.min(8, -1.5 + slotIdx * 2.6)), 0, 0.8];
      this.importedModels.set(glbId, {
        id: glbId,
        filename: cleanName,
        label: shortLabel,
        floor: 'ground',
        pos: new THREE.Vector3(...pos3d),
        pos3d,
        meshCount: 1,
        sizeBytes,
        hitMeshes: [],
      });
      this.selectedGlbId = glbId;
      this.setGizmoMode('translate');
      return { ok: true, id: glbId, filename: cleanName, meshCount: 1, sizeBytes, fallback: true };
    }

    return new Promise((resolve) => {
      try {
        this.gltfLoader.parse(
          parseInput,
          '',
          (gltf) => {
            const rootScene = gltf?.scene || (gltf?.scenes && gltf.scenes[0]);
            if (!rootScene) {
              resolve({ ok: false, error: 'Parsed glTF contains no scene.' });
              return;
            }

            const wrapper = new THREE.Group();
            wrapper.userData.assetId = glbId;
            wrapper.userData.isImportedGlb = true;

            // Normalize scale & center on factory floor slab
            rootScene.updateMatrixWorld(true);
            const rawBox = new THREE.Box3().setFromObject(rootScene);
            const rawSize = new THREE.Vector3();
            const rawCenter = new THREE.Vector3();
            rawBox.getSize(rawSize);
            rawBox.getCenter(rawCenter);
            const maxDim = Math.max(rawSize.x, rawSize.y, rawSize.z);
            if (Number.isFinite(maxDim) && maxDim > 1e-4) {
              const normScale = 2.3 / maxDim;
              rootScene.scale.multiplyScalar(normScale);
            }

            rootScene.updateMatrixWorld(true);
            const scaledBox = new THREE.Box3().setFromObject(rootScene);
            const scaledCenter = new THREE.Vector3();
            const scaledSize = new THREE.Vector3();
            scaledBox.getCenter(scaledCenter);
            scaledBox.getSize(scaledSize);

            rootScene.position.x -= scaledCenter.x;
            rootScene.position.z -= scaledCenter.z;
            rootScene.position.y -= scaledBox.min.y - 0.02;

            const hitMeshes = [];
            const mats = [];
            rootScene.traverse((obj) => {
              if (obj.isMesh) {
                obj.castShadow = true;
                obj.receiveShadow = true;
                obj.userData.assetId = glbId;
                obj.userData.isImportedGlb = true;
                hitMeshes.push(obj);
                if (obj.material) {
                  const mList = Array.isArray(obj.material) ? obj.material : [obj.material];
                  mList.forEach(m => mats.push(m));
                }
              }
            });

            if (hitMeshes.length === 0) {
              resolve({ ok: false, error: 'Parsed .glb/.gltf contains 0 renderable meshes.' });
              return;
            }

            wrapper.add(rootScene);

            // Contact AO shadow quad
            const halfW = Math.max(1.1, Math.min(2.6, (scaledSize.x || 2) * 0.62));
            const halfD = Math.max(1.0, Math.min(2.4, (scaledSize.z || 1.6) * 0.62));
            const aoMesh = new THREE.Mesh(
              new THREE.PlaneGeometry(halfW * 2.2, halfD * 2.2),
              new THREE.MeshBasicMaterial({ map: this.aoTex, transparent: true, opacity: 0.55, depthWrite: false })
            );
            aoMesh.rotation.x = -Math.PI / 2;
            aoMesh.position.set(0, 0.015, 0);
            aoMesh.userData.walkIgnore = true;
            wrapper.add(aoMesh);

            // Rectangular CAD Corner-Bracket Reticle
            const reticle = buildCornerBracketReticle(halfW + 0.16, halfD + 0.16, 0.38, 0.065);
            reticle.mat.opacity = 0.95;
            wrapper.add(reticle.group);

            // CSS2D Callout Plate
            const topY = Math.max(1.6, (scaledSize.y || 1.8) + 0.65);
            const calloutEl = document.createElement('div');
            calloutEl.className = 'twin-callout selected';
            calloutEl.innerHTML = `<span class="c-led nom"></span><strong>${escHtml(glbId)}</strong><span class="c-val">${escHtml(shortLabel)}</span><span class="c-q">GLB</span>`;
            calloutEl.addEventListener('click', (e) => {
              e.stopPropagation();
              this.selectedGlbId = glbId;
              this._syncGizmoAttachment();
              this._syncImportedReticles();
            });
            const calloutObj = new CSS2DObject(calloutEl);
            calloutObj.position.set(0, topY, 0);
            wrapper.add(calloutObj);

            // Free floor placement slot
            const slotIdx = this.importedModels.size;
            const px = Math.max(-8.5, Math.min(8.5, -1.0 + (slotIdx % 4) * 2.8));
            const pz = 0.4 + Math.floor(slotIdx / 4) * 2.4;
            wrapper.position.set(px, 0, Math.min(5.2, pz));

            this.importedGroup.add(wrapper);
            this.importedModels.set(glbId, {
              id: glbId,
              filename: cleanName,
              label: shortLabel,
              floor: 'ground',
              group: wrapper,
              hitMeshes,
              mats,
              reticleMat: reticle.mat,
              calloutObj,
              calloutEl,
              pos: wrapper.position.clone(),
              meshCount: hitMeshes.length,
              sizeBytes,
            });

            this.selectedGlbId = glbId;
            this.setGizmoMode('translate');
            this._syncImportedReticles();

            // Frame imported model smoothly (skip camera lerp while walking)
            if (this.isWalking()) {
              this.walkAdapter.notifySceneChanged();
            } else if (this.camera && this.controls) {
              this.camLerp = {
                toPos: new THREE.Vector3(px + 5.8, 5.2, wrapper.position.z + 6.8),
                toTarget: new THREE.Vector3(px, 1.0, wrapper.position.z),
                alpha: 0,
              };
            }

            resolve({ ok: true, id: glbId, filename: cleanName, meshCount: hitMeshes.length, sizeBytes });
          },
          (err) => {
            resolve({ ok: false, error: `GLTFLoader parse failed: ${err?.message || String(err)}` });
          }
        );
      } catch (syncErr) {
        resolve({ ok: false, error: `GLTFLoader sync error: ${syncErr?.message || String(syncErr)}` });
      }
    });
  }

  importSampleGlb(name = 'NGX-Turbine-Skid.glb') {
    const cleanFilename = /\.glb$/i.test(String(name || '')) ? String(name) : `${name || 'NGX-Turbine-Skid'}.glb`;
    const buf = buildMinimalSampleGlb(cleanFilename.replace(/\.glb$/i, ''));
    return this.importGlbBuffer(buf, cleanFilename);
  }

  removeImportedGlb(glbId) {
    const entry = this.importedModels.get(glbId);
    if (!entry) return false;
    if (this.transformControls?.object === entry.group) {
      this.transformControls.detach();
      if (this.transformHelper) this.transformHelper.visible = false;
    }
    if (entry.calloutObj && entry.calloutObj.parent) entry.calloutObj.parent.remove(entry.calloutObj);
    if (entry.calloutEl && entry.calloutEl.parentNode) entry.calloutEl.parentNode.removeChild(entry.calloutEl);
    if (entry.group) {
      disposeObject3DTree(entry.group);
      this.importedGroup?.remove(entry.group);
    }
    this.importedModels.delete(glbId);
    if (this.selectedGlbId === glbId) this.selectedGlbId = null;
    this._syncGizmoAttachment();
    if (this.isWalking()) {
      this.walkAdapter.notifySceneChanged();
    }
    return true;
  }

  clearImportedModels() {
    Array.from(this.importedModels.keys()).forEach((id) => this.removeImportedGlb(id));
  }

  _syncThemePalette() {
    if (!this.scene) return;
    const isLight = state.theme === 'light';
    const bgHex = isLight ? 0xdbe1e9 : 0x0b0e12;
    this.scene.background = new THREE.Color(bgHex);
    this.scene.fog = new THREE.Fog(bgHex, 28, 66);
    this.scene.environmentIntensity = isLight ? 0.78 : 0.42;

    if (this.floorMat) this.floorMat.color.setHex(isLight ? 0xd2dae5 : 0x181d24);
    if (this.gridMat) {
      this.gridMat.color.setHex(isLight ? 0xb8c3d4 : 0x2a3342);
      this.gridMat.opacity = isLight ? 0.85 : 0.65;
    }
    if (this.borderMat) {
      this.borderMat.color.setHex(isLight ? 0x0284c7 : 0x22c3e6);
      this.borderMat.opacity = isLight ? 0.65 : 0.38;
    }
    if (this.hemiLight) {
      this.hemiLight.color.setHex(isLight ? 0xffffff : 0xdce8f8);
      this.hemiLight.groundColor.setHex(isLight ? 0xb8c3d4 : 0x1b2029);
      this.hemiLight.intensity = isLight ? 1.05 : 0.72;
    }
    this.plinthMats.forEach(m => m.color.setHex(isLight ? 0xbcc6d4 : 0x252b34));
    if (this.busMat) this.busMat.color.setHex(isLight ? 0x6b7c93 : (state.activeSite === 'ctg-02' ? 0x2b4a5c : 0x263240));
    if (this.steelMat) this.steelMat.color.setHex(isLight ? 0x8593a6 : 0x3b4452);
    if (this.rooftopSlabMat) this.rooftopSlabMat.color.setHex(isLight ? 0x94b8c8 : 0x14333d);
    if (this.rooftopEdgeMat) this.rooftopEdgeMat.color.setHex(isLight ? 0x059669 : 0x10b981);
    if (this.mezzDeckMat) this.mezzDeckMat.color.setHex(isLight ? 0x8fa8c4 : 0x1a2c40);
    if (this.mezzEdgeMat) this.mezzEdgeMat.color.setHex(isLight ? 0x0284c7 : 0x22c3e6);
    this._syncImportedReticles();
    this.lastTheme = state.theme;
  }

  rebuildSite() {
    if (this.mode === 'canvas25d') return;
    if (!this.siteGroup) return;
    if (this.isWalking()) {
      this.walkAdapter.exitWalk(false);
    }

    // Detach gizmo cleanly before disposing siteGroup meshes
    if (this.transformControls?.object && !this.transformControls.object.userData?.isImportedGlb) {
      this.transformControls.detach();
      if (this.transformHelper) this.transformHelper.visible = false;
    }

    this.assetMeshes.forEach((e) => {
      if (e.calloutObj && e.calloutObj.parent) e.calloutObj.parent.remove(e.calloutObj);
      if (e.calloutEl && e.calloutEl.parentNode) e.calloutEl.parentNode.removeChild(e.calloutEl);
    });
    disposeObject3DTree(this.siteGroup);
    while (this.siteGroup.children.length > 0) {
      this.siteGroup.remove(this.siteGroup.children[0]);
    }
    this.assetMeshes.clear();
    this.plinthMats = [];
    this.flowParticles = [];

    const bp = getSiteBlueprint();
    const isPharma = bp.id === 'ctg-02';
    const isLight = state.theme === 'light';
    const busZ = -0.6;
    const busY = 3.55;

    // Overhead main busway conduit (Mezzanine layer)
    const busMat = new THREE.MeshStandardMaterial({ color: isLight ? 0x6b7c93 : (isPharma ? 0x2b4a5c : 0x263240), metalness: 0.56, roughness: 0.38, transparent: false, opacity: 1.0 });
    this.busMat = busMat;
    const busBar = new THREE.Mesh(new THREE.BoxGeometry(19.6, 0.22, 0.36), busMat);
    busBar.position.set(0, busY, busZ);
    busBar.castShadow = true;
    this.busBar = busBar;
    this.siteGroup.add(busBar);

    // Subtle Mezzanine Switchgear Deck Highlight (visible when floor === 'mezzanine')
    this.mezzDeckMat = new THREE.MeshBasicMaterial({ color: isLight ? 0x8fa8c4 : 0x1a2c40, transparent: true, opacity: 0.0, depthWrite: false, side: THREE.DoubleSide });
    const mezzDeck = new THREE.Mesh(new THREE.PlaneGeometry(18.8, 3.2), this.mezzDeckMat);
    mezzDeck.rotation.x = -Math.PI / 2;
    mezzDeck.position.set(-1.0, 3.36, busZ);
    mezzDeck.userData.walkIgnore = true;
    this.siteGroup.add(mezzDeck);

    this.mezzEdgeMat = new THREE.LineBasicMaterial({ color: isLight ? 0x0284c7 : 0x22c3e6, transparent: true, opacity: 0.0 });
    const mezzEdge = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(18.8, 0.06, 3.2)), this.mezzEdgeMat);
    mezzEdge.position.set(-1.0, 3.38, busZ);
    mezzEdge.userData.walkIgnore = true;
    this.siteGroup.add(mezzEdge);

    // Architectural Rooftop Solar Deck Slab under PV-01 / PV-P1 (highlights cleanly when floor === 'rooftop')
    const solAsset = state.assets[isPharma ? 'PV-P1' : 'PV-01'];
    const solX = solAsset?.pos3d?.[0] ?? 5.6;
    const solZ = solAsset?.pos3d?.[2] ?? -4.4;
    this.rooftopSlabMat = new THREE.MeshStandardMaterial({ color: isLight ? 0x94b8c8 : 0x14333d, roughness: 0.6, metalness: 0.2, transparent: true, opacity: 0.0, depthWrite: false });
    const rooftopSlab = new THREE.Mesh(new THREE.BoxGeometry(6.8, 0.14, 4.4), this.rooftopSlabMat);
    rooftopSlab.position.set(solX, 0.08, solZ);
    rooftopSlab.userData.walkIgnore = true;
    this.siteGroup.add(rooftopSlab);

    this.rooftopEdgeMat = new THREE.LineBasicMaterial({ color: isLight ? 0x059669 : 0x10b981, transparent: true, opacity: 0.0 });
    const rooftopEdge = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(6.9, 0.16, 4.5)), this.rooftopEdgeMat);
    rooftopEdge.position.set(solX, 0.09, solZ);
    rooftopEdge.userData.walkIgnore = true;
    this.siteGroup.add(rooftopEdge);

    // 4 Grounded Steel H-Columns supporting overhead busway (Ground layer)
    const steelMat = new THREE.MeshStandardMaterial({ color: isLight ? 0x8593a6 : 0x3b4452, metalness: 0.64, roughness: 0.36, transparent: false, opacity: 1.0 });
    this.steelMat = steelMat;
    this.steelColumns = [];
    [-8.6, -2.9, 2.9, 8.6].forEach((cx) => {
      const colGrp = new THREE.Group();
      colGrp.position.set(cx, 0, busZ);
      const flange1 = new THREE.Mesh(new THREE.BoxGeometry(0.24, busY, 0.05), steelMat);
      flange1.position.set(0, busY / 2, -0.09);
      const flange2 = new THREE.Mesh(new THREE.BoxGeometry(0.24, busY, 0.05), steelMat);
      flange2.position.set(0, busY / 2, 0.09);
      const web = new THREE.Mesh(new THREE.BoxGeometry(0.06, busY, 0.16), steelMat);
      web.position.set(0, busY / 2, 0);
      const foot = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.06, 0.42), steelMat);
      foot.position.set(0, 0.03, 0);
      [flange1, flange2, web, foot].forEach(m => { m.castShadow = true; m.receiveShadow = true; colGrp.add(m); });
      this.steelColumns.push(colGrp);
      this.siteGroup.add(colGrp);
    });

    const assetEntries = Object.entries(state.assets);
    assetEntries.forEach(([id, a], idx) => {
      const entry = this._buildAssetMesh(id, a, isPharma, idx);
      this.siteGroup.add(entry.group);
      this.assetMeshes.set(id, entry);

      // Riser starts cleanly from equipment top / rear terminal box (NEVER skewering solar panel or chiller fans!)
      const [px, , pz] = a.pos3d;
      let rx = px;
      let rz = pz;
      let topY = 2.32;
      if (a.kind === 'transformer') { topY = 2.40; }
      else if (a.kind === 'incomer') { topY = 2.72; }
      else if (a.kind === 'chiller') { rx = px - 1.22; rz = pz - 0.72; topY = 1.72; }
      else if (a.kind === 'pump') { rx = px - 0.40; rz = pz; topY = 1.45; }
      else if (a.kind === 'solar') { rx = px; rz = pz - 0.88; topY = 1.38; }

      const riserH = Math.max(0.4, busY - topY);
      const conduitMat = new THREE.MeshStandardMaterial({
        color: a.kind === 'solar' ? 0x10b981 : 0x22c3e6,
        emissive: a.kind === 'solar' ? 0x063b2a : 0x0a3b48,
        metalness: 0.55, roughness: 0.32,
        transparent: false, opacity: 1.0,
      });
      entry.conduitMat = conduitMat;

      const conduitMeshes = [];
      const riser = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, riserH, 8), conduitMat);
      riser.position.set(rx, topY + riserH / 2, rz);
      this.siteGroup.add(riser);
      conduitMeshes.push(riser);

      // Horizontal branch conduit from riser top to main busway
      const branchLen = Math.abs(rz - busZ);
      if (branchLen > 0.1) {
        const branch = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, branchLen, 8), conduitMat);
        branch.rotation.x = Math.PI / 2;
        branch.position.set(rx, busY, (rz + busZ) / 2);
        this.siteGroup.add(branch);
        conduitMeshes.push(branch);
      }

      // Junction elbow joint at riser top
      const elbow = new THREE.Mesh(new THREE.SphereGeometry(0.085, 8, 8), conduitMat);
      elbow.position.set(rx, busY, rz);
      this.siteGroup.add(elbow);
      conduitMeshes.push(elbow);
      entry.conduitMeshes = conduitMeshes;

      // Animated power flow orb traveling strictly along the real horizontal branch conduit
      const orb = new THREE.Mesh(
        new THREE.SphereGeometry(0.105, 10, 10),
        new THREE.MeshBasicMaterial({ color: a.kind === 'solar' ? 0x10b981 : 0x22c3e6 })
      );
      orb.userData.walkIgnore = true;
      this.siteGroup.add(orb);
      this.flowParticles.push({
        assetId: id,
        floor: entry.floor,
        mesh: orb,
        start: new THREE.Vector3(rx, busY, rz),
        end: new THREE.Vector3(rx, busY, busZ),
        t: (idx * 0.17) % 1,
        reverse: a.kind === 'solar' || a.kind === 'transformer' || a.kind === 'incomer',
      });
    });

    const presets = getDynamicPresets();
    if (this.camera && this.controls) {
      this.camLerp = null;
      state.twinPreset = 'iso';
      this.camera.position.set(...presets.iso.pos);
      this.controls.target.set(...presets.iso.target);
      this.controls.update();
    }
    this._syncGizmoAttachment();
    this.update(getEffectiveSnapshot());
  }

  _buildAssetMesh(id, asset, isPharma, idx) {
    const group = new THREE.Group();
    const [px, py, pz] = asset.pos3d;
    group.position.set(px, py, pz);
    group.userData.assetId = id;

    const hitMeshes = [];
    const bodyMats = [];
    const auxMats = [];
    const fans = [];
    let impeller = null;

    const addPart = (geo, mat, pos, rot = null) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(pos[0], pos[1], pos[2]);
      if (rot) m.rotation.set(rot[0], rot[1], rot[2]);
      m.castShadow = true;
      m.receiveShadow = true;
      m.userData.assetId = id;
      group.add(m);
      hitMeshes.push(m);
      return m;
    };

    const isLight = state.theme === 'light';
    const darkBase = isPharma ? 0x3b4858 : 0x343d4a;
    const housingMat = new THREE.MeshStandardMaterial({ color: isLight ? 0x5a677a : darkBase, metalness: 0.48, roughness: 0.42 });
    housingMat.userData = { darkColor: darkBase, lightColor: 0x5a677a, baseEmissive: 0x000000, isHousing: true };
    const metalMat = new THREE.MeshStandardMaterial({ color: 0x627082, metalness: 0.72, roughness: 0.28 });
    bodyMats.push(housingMat);
    auxMats.push(metalMat);

    // Grounded Contact AO Shadow Quad under plinth
    const aoMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(3.75, 3.05),
      new THREE.MeshBasicMaterial({ map: this.aoTex, transparent: true, opacity: 0.65, depthWrite: false })
    );
    aoMesh.rotation.x = -Math.PI / 2;
    aoMesh.position.set(0, 0.016, 0);
    aoMesh.userData.walkIgnore = true;
    group.add(aoMesh);

    // Concrete equipment plinth
    const plinthMat = new THREE.MeshStandardMaterial({ color: isLight ? 0xbcc6d4 : 0x252b34, roughness: 0.9 });
    this.plinthMats.push(plinthMat);
    auxMats.push(plinthMat);
    addPart(new THREE.BoxGeometry(3.1, 0.22, 2.5), plinthMat, [0, 0.11, 0]);

    let equipTopY = 2.2;
    if (asset.kind === 'transformer') {
      addPart(new THREE.BoxGeometry(2.1, 2.0, 1.5), housingMat, [0, 1.22, 0]);
      for (let i = -3; i <= 3; i++) {
        addPart(new THREE.BoxGeometry(0.08, 1.6, 1.85), metalMat, [i * 0.28, 1.2, 0]);
      }
      const bushMat = new THREE.MeshStandardMaterial({ color: 0x8a5b44, roughness: 0.3 });
      auxMats.push(bushMat);
      for (let b = -1; b <= 1; b++) {
        addPart(new THREE.CylinderGeometry(0.1, 0.14, 0.75, 10), bushMat, [b * 0.55, 2.55, 0]);
      }
      equipTopY = 2.85;
    } else if (asset.kind === 'incomer' || asset.kind === 'feeder') {
      const h = asset.kind === 'incomer' ? 2.5 : 2.1;
      addPart(new THREE.BoxGeometry(2.2, h, 1.3), housingMat, [0, 0.22 + h / 2, 0]);
      const bezel = new THREE.MeshStandardMaterial({ color: 0x101c26, emissive: 0x124d63, emissiveIntensity: 0.7, roughness: 0.2 });
      bezel.userData = { darkColor: 0x101c26, lightColor: 0x1a2c3d, baseEmissive: 0x124d63, isHousing: false };
      addPart(new THREE.BoxGeometry(0.95, 0.55, 0.08), bezel, [0, h - 0.35, 0.66]);
      bodyMats.push(bezel);
      equipTopY = 0.22 + h;
    } else if (asset.kind === 'chiller') {
      addPart(new THREE.BoxGeometry(2.8, 1.5, 1.8), housingMat, [0, 0.97, 0]);
      addPart(new THREE.CylinderGeometry(0.42, 0.42, 2.3, 16), metalMat, [0, 0.85, 0.55], [0, 0, Math.PI / 2]);
      const bladeMat = new THREE.MeshStandardMaterial({ color: 0x9aa4b2, metalness: 0.6 });
      auxMats.push(bladeMat);
      for (const fx of [-0.75, 0.75]) {
        for (const fz of [-0.42, 0.42]) {
          addPart(new THREE.CylinderGeometry(0.36, 0.36, 0.18, 14), metalMat, [fx, 1.82, fz]);
          const bladeGroup = new THREE.Group();
          bladeGroup.position.set(fx, 1.92, fz);
          const b1 = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.03, 0.1), bladeMat);
          const b2 = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.03, 0.62), bladeMat);
          bladeGroup.add(b1, b2);
          group.add(bladeGroup);
          fans.push(bladeGroup);
        }
      }
      equipTopY = 2.0;
    } else if (asset.kind === 'pump') {
      addPart(new THREE.CylinderGeometry(0.55, 0.55, 1.35, 18), housingMat, [-0.4, 0.9, 0], [0, 0, Math.PI / 2]);
      addPart(new THREE.CylinderGeometry(0.68, 0.68, 0.5, 18), metalMat, [0.75, 0.9, 0], [Math.PI / 2, 0, 0]);
      const pipeMat = new THREE.MeshStandardMaterial({ color: 0x22c3e6, metalness: 0.5, roughness: 0.3 });
      auxMats.push(pipeMat);
      addPart(new THREE.CylinderGeometry(0.16, 0.16, 1.2, 12), pipeMat, [0.75, 1.85, 0]);
      const impGroup = new THREE.Group();
      impGroup.position.set(0.75, 0.9, 0.28);
      const impMat = new THREE.MeshStandardMaterial({ color: 0x22c3e6, emissive: 0x104f60 });
      auxMats.push(impMat);
      const v1 = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.12, 0.06), impMat);
      const v2 = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.95, 0.06), impMat);
      impGroup.add(v1, v2);
      group.add(impGroup);
      impeller = impGroup;
      equipTopY = 2.15;
    } else if (asset.kind === 'solar') {
      const pvMat = new THREE.MeshStandardMaterial({ color: 0x102840, emissive: 0x062c22, metalness: 0.78, roughness: 0.18 });
      pvMat.userData = { darkColor: 0x102840, lightColor: 0x1e3f5c, baseEmissive: 0x062c22, isHousing: false };
      bodyMats.push(pvMat);
      addPart(new THREE.BoxGeometry(0.14, 1.4, 0.14), metalMat, [-1.0, 0.9, 0]);
      addPart(new THREE.BoxGeometry(0.14, 1.4, 0.14), metalMat, [1.0, 0.9, 0]);
      addPart(new THREE.BoxGeometry(2.9, 0.1, 1.9), pvMat, [0, 1.75, 0], [0.32, 0, 0]);
      equipTopY = 2.15;
    }

    // Status beacon bar on front of plinth
    const statusMat = new THREE.MeshStandardMaterial({ color: 0x10b981, emissive: 0x10b981, emissiveIntensity: 0.95, roughness: 0.2 });
    const statusMesh = addPart(new THREE.BoxGeometry(2.7, 0.12, 0.18), statusMat, [0, 0.28, 1.15]);

    // Precision Rectangular CAD Corner-Bracket Reticle (replaces circular selRing!)
    const reticle = buildCornerBracketReticle(1.74, 1.44, 0.44, 0.07);
    group.add(reticle.group);

    // Staggered callout height + vertical hairline 3D leader pin
    const staggerY = equipTopY + 0.65 + (idx % 3) * 0.34;
    const pinH = Math.max(0.35, staggerY - equipTopY);
    const leaderPin = new THREE.Mesh(
      new THREE.CylinderGeometry(0.012, 0.012, pinH, 6),
      new THREE.MeshBasicMaterial({ color: 0x727b8c, transparent: true, opacity: 0.65 })
    );
    leaderPin.position.set(0, equipTopY + pinH / 2, 0);
    leaderPin.userData.walkIgnore = true;
    group.add(leaderPin);

    // CSS2D Callout Plate
    const calloutEl = document.createElement('div');
    calloutEl.className = 'twin-callout';
    calloutEl.addEventListener('click', (e) => {
      e.stopPropagation();
      this.selectedGlbId = null;
      this.onSelect?.(id);
      this._syncGizmoAttachment();
      this._syncImportedReticles();
    });
    const calloutObj = new CSS2DObject(calloutEl);
    calloutObj.position.set(0, staggerY, 0);
    group.add(calloutObj);

    return {
      id,
      floor: classifyAssetFloor(id, asset),
      floorAlpha: 1.0,
      group,
      hitMeshes,
      statusMesh,
      reticleMat: reticle.mat,
      leaderPin,
      aoMesh,
      bodyMats,
      auxMats,
      conduitMat: null,
      fans,
      impeller,
      calloutObj,
      calloutEl,
      pos: new THREE.Vector3(px, 1.2, pz),
    };
  }

  _applyMaterialAlpha(mat, alpha, isXray = false) {
    if (!mat) return;
    const finalAlpha = isXray ? Math.min(alpha, 0.38) * (alpha < 0.5 ? 0.55 : 1.0) : alpha;
    const wantTrans = finalAlpha < 0.98 || isXray;
    if (mat.transparent !== wantTrans) {
      mat.transparent = wantTrans;
      mat.depthWrite = !wantTrans;
      mat.needsUpdate = true;
    }
    mat.opacity = finalAlpha;
  }

  update(snap) {
    if (!snap) return;
    const isLight = state.theme === 'light';
    if (this.mode === 'webgl') this._syncThemePalette();
    const showPlates = !!state.cadLayers.callouts;
    const overlay = state.twinOverlay;
    const fl = this.activeFloor || 'all';

    if (this.mode === 'webgl') {
      this.assetMeshes.forEach((entry, id) => {
        const a = snap.assets[id];
        if (!a) return;
        const allowed = isAssetAllowed(id);
        const effQ = getEffectiveQuality(id, snap);
        const hasCrit = allowed && snap.alarms.some(al => al.asset === id && al.status === 'ACTIVE');
        const isSel = state.selectedAsset === id;
        const floorMatch = fl === 'all' || entry.floor === fl;

        // Status beacon color
        let beaconHex = 0x10b981;
        if (!allowed) beaconHex = 0x525a66;
        else if (hasCrit) beaconHex = 0xef4444;
        else if (effQ !== 'GOOD') beaconHex = 0xe5a00d;
        else if (a.kind === 'solar') beaconHex = 0x10b981;
        else beaconHex = isLight ? 0x0284c7 : 0x22c3e6;

        entry.statusMesh.material.color.setHex(beaconHex);
        entry.statusMesh.material.emissive.setHex(beaconHex);
        entry.reticleMat.color.setHex(isLight ? 0x0284c7 : 0x22c3e6);
        entry.reticleMat.opacity = isSel ? (floorMatch ? 0.95 : 0.35) : 0.0;
        entry.leaderPin.visible = showPlates && floorMatch;
        entry.leaderPin.material.color.setHex(hasCrit ? 0xef4444 : isSel ? (isLight ? 0x0284c7 : 0x22c3e6) : 0x727b8c);

        entry.bodyMats.forEach((mat) => {
          mat.wireframe = overlay === 'xray';
          if (!allowed) {
            mat.color.setHex(isLight ? 0x9aa4b2 : 0x282d36);
            mat.emissive.setHex(0x000000);
          } else if (overlay === 'thermal') {
            const heat = a.temp ? Math.min(1, Math.max(0, (a.temp - 5) / 11)) : Math.min(1, Math.abs(a.kw || 0) / 420);
            const col = new THREE.Color().setHSL(0.62 - heat * 0.62, 0.82, 0.44);
            mat.color.copy(col);
            mat.emissive.copy(col).multiplyScalar(0.32);
          } else if (overlay === 'power') {
            mat.color.setHex(0x1b2634);
            mat.emissive.setHex(a.kind === 'solar' ? 0x0a4f38 : 0x0a3b4e);
          } else {
            const bc = isLight ? (mat.userData?.lightColor ?? 0x5a677a) : (mat.userData?.darkColor ?? 0x343d4a);
            const be = mat.userData?.baseEmissive ?? 0x000000;
            mat.color.setHex(bc);
            mat.emissive.setHex(hasCrit && mat.userData?.isHousing ? 0x451212 : be);
          }
        });

        // Compact unselected callouts (LED + ID + kW), expanded on selected/alarm/stale
        entry.calloutObj.visible = showPlates;
        entry.calloutEl.style.opacity = floorMatch ? '1' : '0.24';
        const ledCls = !allowed ? 'masked' : hasCrit ? 'crit' : effQ !== 'GOOD' ? 'warn' : a.kind === 'solar' ? 'ok' : 'nom';
        const expanded = isSel || hasCrit || effQ !== 'GOOD';
        entry.calloutEl.className = `twin-callout ${!allowed ? 'masked' : hasCrit ? 'crit' : effQ !== 'GOOD' ? 'warn' : ''} ${isSel ? 'selected' : ''} ${expanded ? 'expanded' : ''}`;
        if (!allowed) {
          entry.calloutEl.innerHTML = `<span class="c-led masked"></span><strong>${escHtml(id)}</strong><span class="c-val">ACL</span>`;
        } else if (expanded) {
          const extra = a.temp !== undefined ? ` ${a.temp.toFixed(1)}°C` : a.flow !== undefined ? ` ${a.flow.toFixed(0)}m³` : '';
          entry.calloutEl.innerHTML = `<span class="c-led ${ledCls}"></span><strong>${escHtml(id)}</strong><span class="c-val">${a.kw.toFixed(0)}kW${extra}</span><span class="c-q">${escHtml(effQ)}</span>`;
        } else {
          entry.calloutEl.innerHTML = `<span class="c-led ${ledCls}"></span><strong>${escHtml(id)}</strong><span class="c-val">${a.kw.toFixed(0)}kW</span>`;
        }
      });

      this.importedModels.forEach((entry) => {
        if (entry.calloutObj) entry.calloutObj.visible = showPlates;
      });
      this._syncImportedReticles();

      const showFlow = !!state.cadLayers.flow && (overlay === 'isa101' || overlay === 'power');
      this.flowParticles.forEach(p => {
        const floorVisible = fl === 'all' || fl === 'mezzanine' || p.floor === fl;
        p.mesh.visible = showFlow && floorVisible;
      });
    }
  }

  // Lightweight screen-space de-overlap & safe-bounds clamp solver (guarantees oob=0 & collisions=0!)
  _deoverlapCallouts() {
    if (!this.host || !state.cadLayers.callouts) return;
    const hostRect = this.host.getBoundingClientRect();
    const w = hostRect.width;
    const h = hostRect.height;
    if (w < 60 || h < 60) return;

    const topSafe = 44;
    const botSafe = h - 30;
    const padX = 6;

    const items = [];
    const pushItem = (entry, id) => {
      if (!entry.calloutObj?.visible) return;
      const el = entry.calloutEl;
      if (!el || el.style.display === 'none') return;
      el.style.marginLeft = '0px';
      el.style.marginTop = '0px';
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) return;
      items.push({
        id,
        el,
        w: r.width,
        h: r.height,
        bx: r.left - hostRect.left,
        by: r.top - hostRect.top,
        x: r.left - hostRect.left,
        y: r.top - hostRect.top,
        priority: state.selectedAsset === id ? 2 : el.classList.contains('crit') ? 1 : 0,
      });
    };

    this.assetMeshes.forEach((entry, id) => pushItem(entry, id));
    this.importedModels.forEach((entry, id) => pushItem(entry, id));

    if (!items.length) return;

    // Initial edge clamp
    for (const it of items) {
      it.x = Math.max(padX, Math.min(w - it.w - padX, it.x));
      it.y = Math.max(topSafe, Math.min(botSafe - it.h, it.y));
    }

    // Sort top-to-bottom, left-to-right for deterministic separation
    items.sort((a, b) => (a.y - b.y) || (a.x - b.x));

    const gapX = 5;
    const gapY = 4;
    for (let pass = 0; pass < 10; pass++) {
      let moved = false;
      for (let i = 0; i < items.length; i++) {
        for (let j = i + 1; j < items.length; j++) {
          const a = items[i];
          const b = items[j];
          const ox = Math.min(a.x + a.w + gapX, b.x + b.w + gapX) - Math.max(a.x, b.x);
          const oy = Math.min(a.y + a.h + gapY, b.y + b.h + gapY) - Math.max(a.y, b.y);
          if (ox > 0 && oy > 0) {
            moved = true;
            if (oy <= ox * 0.85) {
              const pushY = oy / 2 + 1;
              if (a.y <= b.y) { a.y -= pushY; b.y += pushY; }
              else { a.y += pushY; b.y -= pushY; }
            } else {
              const pushX = ox / 2 + 1;
              if (a.x <= b.x) { a.x -= pushX; b.x += pushX; }
              else { a.x += pushX; b.x -= pushX; }
            }
            a.x = Math.max(padX, Math.min(w - a.w - padX, a.x));
            a.y = Math.max(topSafe, Math.min(botSafe - a.h, a.y));
            b.x = Math.max(padX, Math.min(w - b.w - padX, b.x));
            b.y = Math.max(topSafe, Math.min(botSafe - b.h, b.y));
          }
        }
      }
      if (!moved) break;
    }

    for (const it of items) {
      const dx = Math.round(it.x - it.bx);
      const dy = Math.round(it.y - it.by);
      it.el.style.marginLeft = `${dx}px`;
      it.el.style.marginTop = `${dy}px`;
    }
  }

  flyToAsset(assetId) {
    if (this.isWalking()) {
      this.walkAdapter.exitWalk(false);
    }
    if (this.importedModels.has(assetId)) {
      const glb = this.importedModels.get(assetId);
      this.selectedGlbId = assetId;
      this._syncGizmoAttachment();
      this._syncImportedReticles();
      if (this.mode === 'webgl' && this.camera && this.controls) {
        const p = glb.group.position;
        this.camLerp = {
          toPos: new THREE.Vector3(p.x + 5.2, 4.8, p.z + 6.2),
          toTarget: new THREE.Vector3(p.x, 1.0, p.z),
          alpha: 0,
        };
      }
      return;
    }

    const a = state.assets[assetId] || getSiteBlueprint().assets[assetId];
    if (!a || !a.pos3d) return;
    this.selectedGlbId = null;
    state.selectedAsset = assetId;
    this._syncGizmoAttachment();
    this._syncImportedReticles();
    if (this.mode === 'webgl' && this.camera && this.controls) {
      const [x, , z] = a.pos3d;
      this.camLerp = {
        toPos: new THREE.Vector3(x + 5.2, 4.8, z + 6.2),
        toTarget: new THREE.Vector3(x, 1.2, z),
        alpha: 0,
      };
    } else if (this.mode === 'canvas25d') {
      const [px, , pz] = a.pos3d;
      this.fbTargetPanX = Math.max(-95, Math.min(95, -(px - pz) * 7.5));
      this.fbTargetPanY = Math.max(-55, Math.min(55, -(px + pz) * 4.0));
      this.fbTargetZoom = 1.14;
    }
  }

  setPreset(presetName) {
    if (this.isWalking()) {
      this.walkAdapter.exitWalk(false);
    }
    state.twinPreset = presetName;
    const presets = getDynamicPresets();
    const p = presets[presetName] || presets.iso;
    if (this.mode === 'webgl' && this.camera && this.controls) {
      this.camLerp = {
        toPos: new THREE.Vector3(...p.pos),
        toTarget: new THREE.Vector3(...p.target),
        alpha: 0,
      };
    } else if (this.mode === 'canvas25d') {
      if (presetName === 'iso' || presetName === 'top') {
        this.fbTargetPanX = 0; this.fbTargetPanY = 0; this.fbTargetZoom = presetName === 'top' ? 0.92 : 1.0;
      } else {
        const tx = p.target[0], tz = p.target[2];
        this.fbTargetPanX = Math.max(-90, Math.min(90, -(tx - tz) * 7));
        this.fbTargetPanY = Math.max(-50, Math.min(50, -(tx + tz) * 3.8));
        this.fbTargetZoom = 1.14;
      }
    }
  }

  setOverlay(mode) {
    state.twinOverlay = mode;
    this.update(getEffectiveSnapshot());
  }

  resize() {
    if (!this.host) return;
    const w = this.host.clientWidth;
    const h = this.host.clientHeight;
    if (w < 10 || h < 10) return;
    if (this.mode === 'webgl' && this.renderer && this.camera) {
      const aspect = w / h;
      this.camera.aspect = aspect;
      if (!this.isWalking()) {
        this.camera.fov = aspect < 1.15 ? 49 : aspect < 1.35 ? 45 : 42;
      }
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h);
      this.labelRenderer.setSize(w, h);
    } else if (this.mode === 'canvas25d' && this.fbCanvas) {
      this.fbCanvas.width = w;
      this.fbCanvas.height = h;
    }
  }

  _emitWalkState(walking) {
    if (!this.host || typeof CustomEvent === 'undefined') return;
    this.host.dispatchEvent(new CustomEvent('twin3d-walk-change', { detail: { walking: Boolean(walking) } }));
  }

  enterPlant() {
    if (this.mode !== 'webgl' || !this.walkAdapter) {
      return { ok: false, reason: 'fallback' };
    }
    this.walkAdapter.enterPlant();
    return { ok: true, walking: this.isWalking() };
  }

  toggleWalk() {
    if (this.mode !== 'webgl' || !this.walkAdapter) {
      return { ok: false, reason: 'fallback' };
    }
    this.walkAdapter.toggleWalk();
    return { ok: true, walking: this.isWalking() };
  }

  exitWalk(restoreCamera = true) {
    return Boolean(this.walkAdapter?.exitWalk?.(restoreCamera));
  }

  isWalking() {
    return Boolean(this.walkAdapter?.isWalking?.());
  }

  pause() {
    if (this.isWalking()) {
      this.walkAdapter.exitWalk(true);
    }
    this.paused = true;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  dispose() {
    this.pause();
    this.resizeObs?.disconnect?.();
    this.resizeObs = null;
    this.walkAdapter?.dispose?.();
    this.walkAdapter = null;
    if (this.transformControls) {
      try { this.transformControls.detach?.(); } catch {}
      this.transformControls.dispose?.();
    }
    this.transformControls = null;
    this.transformHelper = null;
    this.controls?.dispose?.();
    this.controls = null;
    this.assetMeshes.forEach((e) => {
      if (e.calloutObj?.parent) e.calloutObj.parent.remove(e.calloutObj);
      if (e.calloutEl?.parentNode) e.calloutEl.parentNode.removeChild(e.calloutEl);
    });
    this.importedModels.forEach((e) => {
      if (e.calloutObj?.parent) e.calloutObj.parent.remove(e.calloutObj);
      if (e.calloutEl?.parentNode) e.calloutEl.parentNode.removeChild(e.calloutEl);
    });
    if (this.siteGroup) disposeObject3DTree(this.siteGroup);
    if (this.importedGroup) disposeObject3DTree(this.importedGroup);
    this.assetMeshes.clear();
    this.importedModels.clear();
    this.plinthMats = [];
    this.flowParticles = [];
    this.aoTex?.dispose?.();
    this.aoTex = null;
    if (this.scene?.environment) {
      this.scene.environment.dispose?.();
      this.scene.environment = null;
    }
    this.renderer?.dispose?.();
    this.renderer = null;
    this.labelRenderer = null;
    this.scene = null;
    this.camera = null;
    this.siteGroup = null;
    this.importedGroup = null;
    this.fbCanvas = null;
    this.fbCtx = null;
    this.fbHitBoxes = [];
    this.camLerp = null;
    if (this.host) {
      this.host.innerHTML = '';
      this.host = null;
    }
    this.mode = 'none';
  }

  resume() {
    if (!this.paused || this.mode === 'none') return;
    this.paused = false;
    this._lastFrameTs = performance.now();
    const loop = () => {
      if (this.paused) return;
      this.rafId = requestAnimationFrame(loop);
      if (this.mode === 'webgl') this._renderWebGLFrame();
      else if (this.mode === 'canvas25d') this._render25DFrame();
    };
    this.rafId = requestAnimationFrame(loop);
  }

  _renderWebGLFrame() {
    if (!this.renderer || !this.scene || !this.camera) return;
    const now = performance.now();
    const dt = this._lastFrameTs ? Math.min(0.1, Math.max(0.001, (now - this._lastFrameTs) / 1000)) : (1 / 60);
    this._lastFrameTs = now;
    const snap = getEffectiveSnapshot();
    const spinSpeed = snap.connectionDegraded ? 0.01 : 0.14;
    const fl = this.activeFloor || 'all';
    const isXray = state.twinOverlay === 'xray';

    // Smoothly lerp multi-floor layer visibility & architectural decks
    this.assetMeshes.forEach((entry, id) => {
      const allowed = isAssetAllowed(id);
      const q = getEffectiveQuality(id, snap);
      const mult = (!allowed || q !== 'GOOD') ? 0.02 : spinSpeed;
      entry.fans.forEach(f => { f.rotation.y += mult; });
      if (entry.impeller) entry.impeller.rotation.z -= mult * 1.4;

      const floorMatch = fl === 'all' || entry.floor === fl;
      if (entry.group) {
        entry.group.userData.walkIgnore = !floorMatch;
      }
      const targetAlpha = floorMatch ? 1.0 : 0.16;
      entry.floorAlpha += (targetAlpha - entry.floorAlpha) * 0.14;
      if (Math.abs(targetAlpha - entry.floorAlpha) < 0.004) entry.floorAlpha = targetAlpha;

      entry.bodyMats.forEach(m => this._applyMaterialAlpha(m, entry.floorAlpha, isXray));
      entry.auxMats.forEach(m => this._applyMaterialAlpha(m, entry.floorAlpha, false));
      this._applyMaterialAlpha(entry.statusMesh.material, entry.floorAlpha, false);
      if (entry.conduitMat) {
        const cTarget = (fl === 'all' || fl === 'mezzanine' || entry.floor === fl) ? 1.0 : 0.14;
        this._applyMaterialAlpha(entry.conduitMat, cTarget, false);
      }
      if (entry.aoMesh?.material) {
        entry.aoMesh.material.opacity = 0.65 * entry.floorAlpha;
      }
    });

    // Lerp structural layers (busbar, columns, rooftop slab, mezzanine deck)
    if (this.busMat) {
      const tBus = (fl === 'all' || fl === 'mezzanine') ? 1.0 : 0.18;
      this._applyMaterialAlpha(this.busMat, this.busMat.opacity + (tBus - this.busMat.opacity) * 0.14, false);
    }
    if (this.steelMat) {
      const tSteel = (fl === 'all' || fl === 'ground' || fl === 'mezzanine') ? 1.0 : 0.22;
      this._applyMaterialAlpha(this.steelMat, this.steelMat.opacity + (tSteel - this.steelMat.opacity) * 0.14, false);
    }
    if (this.floorMat) {
      const tFloor = (fl === 'all' || fl === 'ground') ? 1.0 : 0.36;
      this._applyMaterialAlpha(this.floorMat, this.floorMat.opacity + (tFloor - this.floorMat.opacity) * 0.14, false);
    }
    if (this.rooftopSlabMat && this.rooftopEdgeMat) {
      const tRoof = fl === 'rooftop' ? 0.52 : 0.0;
      const tRoofEdge = fl === 'rooftop' ? 0.92 : 0.0;
      this.rooftopSlabMat.opacity += (tRoof - this.rooftopSlabMat.opacity) * 0.14;
      this.rooftopEdgeMat.opacity += (tRoofEdge - this.rooftopEdgeMat.opacity) * 0.14;
    }
    if (this.mezzDeckMat && this.mezzEdgeMat) {
      const tMezz = fl === 'mezzanine' ? 0.26 : 0.0;
      const tMezzEdge = fl === 'mezzanine' ? 0.85 : 0.0;
      this.mezzDeckMat.opacity += (tMezz - this.mezzDeckMat.opacity) * 0.14;
      this.mezzEdgeMat.opacity += (tMezzEdge - this.mezzEdgeMat.opacity) * 0.14;
    }

    this.flowParticles.forEach((p) => {
      if (!p.mesh.visible) return;
      p.t = (p.t + 0.012) % 1;
      const frac = p.reverse ? p.t : 1 - p.t;
      p.mesh.position.lerpVectors(p.start, p.end, frac);
    });

    if (this.isWalking()) {
      this.walkAdapter.step(dt);
    } else {
      if (this.camLerp) {
        this.camLerp.alpha += 0.07;
        this.camera.position.lerp(this.camLerp.toPos, 0.12);
        this.controls.target.lerp(this.camLerp.toTarget, 0.12);
        if (this.camLerp.alpha >= 1.2) this.camLerp = null;
      }
      this.controls.update();
    }
    this.renderer.render(this.scene, this.camera);
    this.labelRenderer.render(this.scene, this.camera);
    this._deoverlapCallouts();
  }

  // ==================== AUTOMATIC 2.5D ISOMETRIC CANVAS FALLBACK (WITH FLY-TO, PRESETS, FLOORS, GLB & DE-OVERLAP) ====================
  _initCanvas25D(hostEl) {
    const c = document.createElement('canvas');
    c.style.width = '100%';
    c.style.height = '100%';
    c.style.display = 'block';
    c.style.cursor = 'pointer';
    hostEl.appendChild(c);
    this.fbCanvas = c;
    this.fbCtx = c.getContext('2d');

    c.addEventListener('click', (e) => {
      const rect = c.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      for (const box of this.fbHitBoxes) {
        if (mx >= box.x && mx <= box.x + box.w && my >= box.y && my <= box.y + box.h) {
          this.onSelect?.(box.id);
          break;
        }
      }
    });
  }

  _render25DFrame() {
    const c = this.fbCanvas;
    const ctx = this.fbCtx;
    if (!c || !ctx || c.width < 10) return;
    this.fbAngle += 0.09;
    this.fbPanX += (this.fbTargetPanX - this.fbPanX) * 0.14;
    this.fbPanY += (this.fbTargetPanY - this.fbPanY) * 0.14;
    this.fbZoom += (this.fbTargetZoom - this.fbZoom) * 0.14;

    const w = c.width, h = c.height;
    const isLight = state.theme === 'light';
    const fl = this.activeFloor || 'all';
    ctx.fillStyle = isLight ? '#DBE1E9' : '#0B0E12';
    ctx.fillRect(0, 0, w, h);

    const scaleX = Math.max(9.5, Math.min(18, (w - 118) / 22)) * this.fbZoom;
    const scaleY = Math.max(5.5, Math.min(9.5, (h - 170) / 22)) * this.fbZoom;
    const cx = w / 2 + this.fbPanX;
    const cy = h / 2 + 16 + this.fbPanY;

    // Draw clipped isometric floor slab
    const corners = [[-12, -7.5], [12, -7.5], [12, 7.5], [-12, 7.5]].map(([x, z]) => [cx + (x - z) * scaleX, cy + (x + z) * scaleY]);
    ctx.fillStyle = isLight ? '#D2DAE5' : '#181D24';
    ctx.strokeStyle = isLight ? '#0284C7' : '#22C3E6';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    corners.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    const b1 = [cx + (-9.8 + 0.6) * scaleX, cy + (-9.8 - 0.6) * scaleY - 18];
    const b2 = [cx + (9.8 + 0.6) * scaleX, cy + (9.8 - 0.6) * scaleY - 18];
    ctx.save();
    ctx.globalAlpha = (fl === 'all' || fl === 'mezzanine') ? 1.0 : 0.25;
    ctx.strokeStyle = isLight ? '#0284C7' : '#22C3E6';
    ctx.lineWidth = 2.4;
    ctx.beginPath(); ctx.moveTo(b1[0], b1[1]); ctx.lineTo(b2[0], b2[1]); ctx.stroke();
    ctx.restore();

    const snap = getEffectiveSnapshot();
    this.fbHitBoxes = [];
    const showPlates = !!state.cadLayers.callouts;
    const plateRects = [];

    Object.entries(snap.assets).forEach(([id, a]) => {
      if (!a.pos3d) return;
      const [px, , pz] = a.pos3d;
      const sx = cx + (px - pz) * scaleX;
      const sy = cy + (px + pz) * scaleY;
      const allowed = isAssetAllowed(id);
      const effQ = getEffectiveQuality(id, snap);
      const hasCrit = allowed && snap.alarms.some(al => al.asset === id && al.status === 'ACTIVE');
      const isSel = state.selectedAsset === id;
      const floorMatch = fl === 'all' || classifyAssetFloor(id, a) === fl;

      const bw = Math.max(30, Math.min(44, Math.round(scaleX * 2.4)));
      const bh = Math.max(20, Math.min(28, Math.round(scaleY * 2.7)));
      ctx.save();
      ctx.globalAlpha = floorMatch ? 1.0 : 0.22;
      ctx.fillStyle = !allowed ? (isLight ? '#9AA4B2' : '#2A2F38') : hasCrit ? '#7F1D1D' : effQ !== 'GOOD' ? '#784E0A' : (isLight ? '#5A677A' : '#253040');
      ctx.strokeStyle = isSel ? (isLight ? '#0284C7' : '#22C3E6') : hasCrit ? '#EF4444' : '#586475';
      ctx.lineWidth = isSel ? 2.2 : 1;
      ctx.beginPath();
      ctx.rect(sx - bw / 2, sy - bh, bw, bh);
      ctx.fill();
      ctx.stroke();

      if (a.kind === 'chiller' || a.kind === 'pump') {
        ctx.strokeStyle = isLight ? '#0284C7' : '#22C3E6';
        ctx.beginPath();
        ctx.moveTo(sx + Math.cos(this.fbAngle) * 7, sy - bh / 2 + Math.sin(this.fbAngle) * 7);
        ctx.lineTo(sx - Math.cos(this.fbAngle) * 7, sy - bh / 2 - Math.sin(this.fbAngle) * 7);
        ctx.stroke();
      }
      ctx.restore();

      if (showPlates) {
        const label = allowed ? `${id} ${a.kw.toFixed(0)}kW` : `${id} ACL`;
        ctx.font = '600 9px Consolas, monospace';
        const tw = ctx.measureText(label).width + 10;
        const bx = Math.max(6, Math.min(w - tw - 6, sx - tw / 2));
        const by = Math.max(46, Math.min(h - 46, sy - bh - 18));
        plateRects.push({ id, label, x: bx, y: by, w: tw, h: 15, hasCrit, isSel, dimmed: !floorMatch });
      }
      this.fbHitBoxes.push({ id, x: sx - bw / 2 - 10, y: sy - bh - 20, w: bw + 20, h: bh + 26 });
    });

    // Draw imported GLB blocks in 2.5D fallback
    this.importedModels.forEach((m, id) => {
      const [px, , pz] = m.pos3d || [m.pos.x, 0, m.pos.z];
      const sx = cx + (px - pz) * scaleX;
      const sy = cy + (px + pz) * scaleY;
      ctx.fillStyle = isLight ? '#0284C7' : '#164E63';
      ctx.strokeStyle = '#22C3E6';
      ctx.lineWidth = 1.8;
      ctx.fillRect(sx - 18, sy - 24, 36, 24);
      ctx.strokeRect(sx - 18, sy - 24, 36, 24);
      if (showPlates) {
        const label = `${id} GLB`;
        ctx.font = '600 9px Consolas, monospace';
        const tw = ctx.measureText(label).width + 10;
        plateRects.push({ id, label, x: Math.max(6, Math.min(w - tw - 6, sx - tw / 2)), y: Math.max(46, sy - 42), w: tw, h: 15, hasCrit: false, isSel: state.selectedAsset === id, dimmed: false });
      }
    });

    // De-overlap 2.5D fallback callouts
    for (let pass = 0; pass < 6; pass++) {
      for (let i = 0; i < plateRects.length; i++) {
        for (let j = i + 1; j < plateRects.length; j++) {
          const a = plateRects[i], b = plateRects[j];
          const ox = Math.min(a.x + a.w + 4, b.x + b.w + 4) - Math.max(a.x, b.x);
          const oy = Math.min(a.y + a.h + 3, b.y + b.h + 3) - Math.max(a.y, b.y);
          if (ox > 0 && oy > 0) {
            b.y = Math.min(h - 46, b.y + oy + 1);
          }
        }
      }
    }
    for (const p of plateRects) {
      ctx.save();
      ctx.globalAlpha = p.dimmed ? 0.3 : 1.0;
      ctx.fillStyle = p.hasCrit ? (isLight ? '#FEF2F2' : 'rgba(45,14,16,0.92)') : (isLight ? 'rgba(255,255,255,0.94)' : 'rgba(15,19,26,0.92)');
      ctx.fillRect(p.x, p.y, p.w, p.h);
      ctx.strokeStyle = p.hasCrit ? '#DC2626' : p.isSel ? (isLight ? '#0284C7' : '#22C3E6') : '#64748B';
      ctx.strokeRect(p.x, p.y, p.w, p.h);
      ctx.fillStyle = p.hasCrit ? (isLight ? '#991B1B' : '#FEE2E2') : (isLight ? '#12161D' : '#ECEFF4');
      ctx.textAlign = 'center';
      ctx.fillText(p.label, p.x + p.w / 2, p.y + 10.5);
      ctx.restore();
    }
  }
}

export const twin3D = new Twin3DController();
