// High-Scale Three.js 0.180 3D Digital Twin Viewport (Phase 3B Hardened)
// Leak-free shared GLB template caching, monotonic rebuildSeq race guard, zero idle GPU burn,
// live 60fps bi-directional 2D<->3D sync, real physical GLB proportions, exact PORT_* 3D piping,
// animated 3D flow chevrons, 3D-Only Connect Pipe mode, and unified behaviorEngine.js rendering.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';

import { resolveAssetUrl } from './api.js';
import { MAX_CANVAS_BADGES } from '../domain/behaviorEngine.js';
import {
  formatPrimaryBadgeText,
  selectPrimaryComponentBadge,
} from '../domain/primaryBadgeSelector.js';
import { projectZoneNodesToLocalOrigin } from '../domain/zoneEngine.js';
import { formatTelemetryValue, isTagTruthy } from './livePatcher.js';
import {
  studioFinishes,
  equipmentSpec,
  createDetailedEquipment,
  buildSkidKit,
  skidAligned,
  buildPlantCampus3D,
} from '../../_core/geometry3d/equipment3d.js';
import { createThreeViewportWalkAdapter } from '../../_core/walk3d/index.js';
import {
  EDGE_MEDIUM_COLORS,
  getNodeDeviceIds,
  normalizePortMediumToEdgeMedium,
  pos2dTo3dPosition,
  pos3dTo2dOrigin,
  snapVal,
  sync3dTo2d,
} from './store.js';

const TEXTURE_SLOTS = [
  'map',
  'normalMap',
  'roughnessMap',
  'metalnessMap',
  'emissiveMap',
  'aoMap',
  'alphaMap',
  'bumpMap',
  'clearcoatMap',
  'clearcoatNormalMap',
  'clearcoatRoughnessMap',
];

const ISA101_EDGE_COLORS = Object.freeze({
  fluid: '#64889E',
  power: '#A08956',
  steam: '#A36A6A',
  air: '#7E8A98',
  gas: '#9D935C',
  signal: '#7B85A8',
});

const MAX_GLTF_CACHE = 64;
const gltfTemplateCache = new Map(); // url -> Promise<THREE.Group | null>
const activeGlbUrlProviders = new Set(); // Set<() => Iterable<string>>
const sharedLoader = new GLTFLoader();

function disposeEvictedTemplateTree(root) {
  if (!root) return;
  const disposedGeos = new Set();
  const disposedMats = new Set();
  const disposedTexs = new Set();
  root.traverse((child) => {
    if (child.geometry && !disposedGeos.has(child.geometry)) {
      disposedGeos.add(child.geometry);
      child.geometry.dispose?.();
    }
    if (child.material) {
      const mats = Array.isArray(child.material) ? child.material : [child.material];
      for (const m of mats) {
        if (!m || disposedMats.has(m)) continue;
        disposedMats.add(m);
        for (const slot of TEXTURE_SLOTS) {
          const tex = m[slot];
          if (tex && !disposedTexs.has(tex)) {
            disposedTexs.add(tex);
            tex.dispose?.();
          }
        }
        m.dispose?.();
      }
    }
  });
}

function evictGltfCacheIfNeeded(keepUrl) {
  if (gltfTemplateCache.size < MAX_GLTF_CACHE) return;
  const activeUrls = new Set();
  if (keepUrl) activeUrls.add(keepUrl);
  for (const provider of activeGlbUrlProviders) {
    try {
      for (const u of provider()) {
        if (u) activeUrls.add(u);
      }
    } catch {
      // ignore provider errors
    }
  }
  for (const [key, promise] of Array.from(gltfTemplateCache.entries())) {
    if (gltfTemplateCache.size < MAX_GLTF_CACHE) break;
    if (activeUrls.has(key)) continue;
    gltfTemplateCache.delete(key);
    Promise.resolve(promise)
      .then((tplScene) => {
        // Re-check it wasn't re-inserted while promise was settling
        if (tplScene && !gltfTemplateCache.has(key)) {
          disposeEvictedTemplateTree(tplScene);
        }
      })
      .catch(() => {});
  }
}

function markSharedTemplateResources(root) {
  if (!root) return;
  root.traverse((child) => {
    if (child.geometry) {
      child.geometry.userData = child.geometry.userData || {};
      child.geometry.userData._sharedTemplateGeometry = true;
    }
    if (child.material) {
      const mats = Array.isArray(child.material) ? child.material : [child.material];
      for (const m of mats) {
        if (!m) continue;
        m.userData = m.userData || {};
        m.userData._sharedTemplateMaterial = true;
        for (const slot of TEXTURE_SLOTS) {
          const tex = m[slot];
          if (tex) {
            tex.userData = tex.userData || {};
            tex.userData._sharedTemplateTexture = true;
          }
        }
      }
    }
  });
}

function loadGlbTemplate(url) {
  if (!url) return Promise.resolve(null);
  if (gltfTemplateCache.has(url)) {
    // Refresh LRU recency on cache hit
    const cached = gltfTemplateCache.get(url);
    gltfTemplateCache.delete(url);
    gltfTemplateCache.set(url, cached);
    return cached;
  }
  evictGltfCacheIfNeeded(url);
  const p = new Promise((resolve) => {
    sharedLoader.load(
      url,
      (gltf) => {
        const scene = gltf?.scene || null;
        if (!scene) {
          gltfTemplateCache.delete(url);
          resolve(null);
          return;
        }
        markSharedTemplateResources(scene);
        resolve(scene);
      },
      undefined,
      () => {
        gltfTemplateCache.delete(url);
        resolve(null);
      }
    );
  });
  gltfTemplateCache.set(url, p);
  return p;
}

function disposeMaterialSafe(mat) {
  if (!mat) return;
  // NEVER dispose shared template materials that belong to gltfTemplateCache
  if (mat.userData?._sharedTemplateMaterial && !mat.userData?._instanceClonedMaterial) {
    return;
  }
  for (const slot of TEXTURE_SLOTS) {
    const tex = mat[slot];
    if (tex && !tex.userData?._sharedTemplateTexture && typeof tex.dispose === 'function') {
      tex.dispose();
    }
  }
  if (typeof mat.dispose === 'function') {
    mat.dispose();
  }
}

function disposeObjectTree(obj) {
  if (!obj) return;
  obj.traverse((child) => {
    if (child.isInstancedMesh) {
      child.dispose?.();
    }
    // NEVER dispose shared BufferGeometries owned by gltfTemplateCache!
    if (child.geometry && !child.geometry.userData?._sharedTemplateGeometry) {
      child.geometry.dispose?.();
    }
    if (child.material) {
      if (Array.isArray(child.material)) {
        child.material.forEach((m) => disposeMaterialSafe(m));
      } else {
        disposeMaterialSafe(child.material);
      }
    }
  });
}

function snapshotOrigMaterialProps(mat) {
  if (!mat) return;
  mat.userData = mat.userData || {};
  if (mat.userData._origColorSnap) return;
  mat.userData._origColorSnap = true;
  if (mat.color) mat.userData._origColor = mat.color.clone();
  if (mat.emissive) mat.userData._origEmissive = mat.emissive.clone();
  if (mat.emissiveIntensity !== undefined) mat.userData._origEmissiveIntensity = mat.emissiveIntensity;
}

function ensureInstanceMaterial(mesh) {
  if (!mesh || !mesh.isMesh || !mesh.material) return [];
  const cloneOne = (m) => {
    if (!m) return m;
    if (m.userData?._sharedTemplateMaterial && !m.userData?._instanceClonedMaterial) {
      const cloned = m.clone();
      cloned.userData = { ...(m.userData || {}), _sharedTemplateMaterial: false, _instanceClonedMaterial: true };
      snapshotOrigMaterialProps(cloned);
      return cloned;
    }
    snapshotOrigMaterialProps(m);
    return m;
  };
  if (Array.isArray(mesh.material)) {
    mesh.material = mesh.material.map(cloneOne);
    return mesh.material;
  }
  mesh.material = cloneOne(mesh.material);
  return [mesh.material];
}

function applyMaterialColor(obj, hexColor, emissiveIntensity = null, { skipLedAndCanvas = false } = {}) {
  if (!obj) return;
  obj.traverse((m) => {
    if (!m.isMesh || !m.material) return;
    if (skipLedAndCanvas && String(m.name || '').toLowerCase() === 'part_status_led') return;
    const rawMats = Array.isArray(m.material) ? m.material : [m.material];
    if (
      skipLedAndCanvas &&
      rawMats.some((rm) => rm?.map && !rm.map.userData?._sharedTemplateTexture)
    ) {
      return;
    }
    const mats = ensureInstanceMaterial(m);
    for (const mat of mats) {
      if (!mat) continue;
      if (hexColor && mat.color) {
        mat.color.set(hexColor);
      }
      if (mat.emissive) {
        if (emissiveIntensity !== null && emissiveIntensity > 0 && hexColor) {
          mat.emissive.set(hexColor);
          mat.emissiveIntensity = emissiveIntensity;
        } else if (emissiveIntensity === 0) {
          mat.emissive.setHex(0x000000);
          mat.emissiveIntensity = 0;
        }
      }
    }
  });
}

function restoreBaseMaterial(obj, fallbackColor = null) {
  if (!obj) return;
  if (fallbackColor) {
    applyMaterialColor(obj, fallbackColor, 0);
    return;
  }
  obj.traverse((m) => {
    if (!m.isMesh || !m.material) return;
    const mats = Array.isArray(m.material) ? m.material : [m.material];
    for (const mat of mats) {
      if (!mat || !mat.userData?._origColorSnap) continue;
      if (mat.color && mat.userData._origColor) {
        mat.color.copy(mat.userData._origColor);
      }
      if (mat.emissive && mat.userData._origEmissive) {
        mat.emissive.copy(mat.userData._origEmissive);
      }
      if (mat.emissiveIntensity !== undefined && mat.userData._origEmissiveIntensity !== undefined) {
        mat.emissiveIntensity = mat.userData._origEmissiveIntensity;
      }
    }
  });
}

function cacheBasePartTransform(obj) {
  if (!obj) return;
  obj.userData = obj.userData || {};
  if (!obj.userData._basePosition) {
    obj.userData._basePosition = obj.position.clone();
    obj.userData._baseRotation = obj.rotation.clone();
    obj.userData._baseScale = obj.scale.clone();
  }
  if (!obj.userData._baseBox) {
    // Compute local bounding box relative to obj's own local space (stable across scale changes)
    let box = null;
    if (obj.isMesh && obj.geometry) {
      obj.geometry.computeBoundingBox();
      if (obj.geometry.boundingBox) {
        box = obj.geometry.boundingBox.clone();
      }
    }
    if (!box) {
      const tempBox = new THREE.Box3();
      obj.traverse((child) => {
        if (child.isMesh && child.geometry) {
          child.geometry.computeBoundingBox();
          if (child.geometry.boundingBox) {
            tempBox.union(child.geometry.boundingBox);
          }
        }
      });
      if (!tempBox.isEmpty()) {
        box = tempBox;
      }
    }
    if (box) {
      const size = new THREE.Vector3();
      box.getSize(size);
      obj.userData._baseBox = box;
      obj.userData._baseLocalHeight = Math.max(0.01, size.y);
      obj.userData._baseLocalMinY = box.min.y;
    }
  }
}

function applyLiquidFill3D(partObj, liquidFill) {
  if (!partObj || !liquidFill) return;
  cacheBasePartTransform(partObj);

  const ratio = liquidFill.ratio;
  const isBadOrStale = liquidFill.quality === 'BAD' || liquidFill.quality === 'STALE';

  if (ratio !== null && Number.isFinite(ratio)) {
    const clamped = Math.max(0.02, Math.min(1, ratio));
    const baseScale = partObj.userData._baseScale || new THREE.Vector3(1, 1, 1);
    const basePos = partObj.userData._basePosition || new THREE.Vector3(0, 0, 0);

    partObj.scale.y = baseScale.y * clamped;
    if (partObj.userData.baseHeight !== undefined && partObj.userData.baseBottomY !== undefined) {
      // Procedural tank liquid mesh
      partObj.position.y = partObj.userData.baseBottomY + (partObj.userData.baseHeight * clamped) / 2;
    } else if (partObj.userData._baseBox) {
      // Loaded GLB PART_LiquidLevel: keep bottom face pinned at exact original bottom anchor!
      const minY = partObj.userData._baseLocalMinY;
      // Local point minY moves from basePos.y + minY * baseScale.y to pos.y + minY * (baseScale.y * clamped)
      partObj.position.y = basePos.y + minY * baseScale.y * (1 - clamped);
    }
  }

  if (isBadOrStale) {
    applyMaterialColor(partObj, liquidFill.quality === 'BAD' ? '#a855f7' : '#f59e0b', 0.35);
  } else if (liquidFill.color) {
    applyMaterialColor(partObj, liquidFill.color, 0.28);
  }
}

function createProceduralIndustrialMesh(comp, isLight) {
  const group = new THREE.Group();
  const role = String(comp?.isaRole || comp?.categorySlug || 'generic').toLowerCase();

  const bodyColor = isLight ? 0x5f7085 : 0x3b485b;
  const darkColor = isLight ? 0x334155 : 0x1e2633;
  const accentColor = 0x22c3e6;

  const baseMat = new THREE.MeshStandardMaterial({ color: darkColor, metalness: 0.55, roughness: 0.45 });
  const casingMat = new THREE.MeshStandardMaterial({ color: bodyColor, metalness: 0.6, roughness: 0.35 });
  const rotorMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.75, roughness: 0.25 });
  const ledMat = new THREE.MeshStandardMaterial({ color: 0x10b981, emissive: 0x10b981, emissiveIntensity: 0.45, roughness: 0.2 });

  const plinth = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.16, 1.3), baseMat);
  plinth.position.y = 0.08;
  plinth.receiveShadow = true;
  plinth.castShadow = true;
  group.add(plinth);

  if (role.includes('pump') || role.includes('rotat') || role.includes('motor') || role.includes('compressor')) {
    const volute = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 0.45, 24), casingMat);
    volute.name = 'part_casing';
    volute.rotation.z = Math.PI / 2;
    volute.position.set(0.25, 0.62, 0);
    volute.castShadow = true;
    group.add(volute);

    const motorBody = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.8, 20), baseMat);
    motorBody.rotation.z = Math.PI / 2;
    motorBody.position.set(-0.35, 0.55, 0);
    motorBody.castShadow = true;
    group.add(motorBody);

    const rotor = new THREE.Group();
    rotor.name = 'part_rotor';
    rotor.userData.spinAxis = 'x';
    rotor.position.set(0.5, 0.62, 0);
    for (let i = 0; i < 4; i++) {
      const blade = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.56, 0.1), rotorMat);
      blade.rotation.x = (i * Math.PI) / 4;
      rotor.add(blade);
    }
    group.add(rotor);

    const discharge = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.55, 16), rotorMat);
    discharge.position.set(0.25, 1.1, 0);
    group.add(discharge);

    const portIn = new THREE.Object3D();
    portIn.name = 'PORT_in';
    portIn.position.set(-0.78, 0.55, 0);
    group.add(portIn);
    const portOut = new THREE.Object3D();
    portOut.name = 'PORT_out';
    portOut.position.set(0.25, 1.38, 0);
    group.add(portOut);
  } else if (role.includes('tank') || role.includes('vessel') || role.includes('silo')) {
    const shellMat = new THREE.MeshStandardMaterial({
      color: bodyColor,
      metalness: 0.45,
      roughness: 0.35,
      transparent: true,
      opacity: 0.52,
    });
    const shell = new THREE.Mesh(new THREE.CylinderGeometry(0.72, 0.72, 1.85, 28), shellMat);
    shell.name = 'part_casing';
    shell.position.y = 1.08;
    shell.castShadow = true;
    group.add(shell);

    const topCap = new THREE.Mesh(new THREE.SphereGeometry(0.72, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), casingMat);
    topCap.position.y = 2.0;
    group.add(topCap);

    const liquidMat = new THREE.MeshStandardMaterial({
      color: accentColor,
      emissive: 0x0c4a6e,
      emissiveIntensity: 0.35,
      roughness: 0.2,
      metalness: 0.1,
    });
    const liquid = new THREE.Mesh(new THREE.CylinderGeometry(0.64, 0.64, 1.65, 24), liquidMat);
    liquid.name = 'part_liquid';
    liquid.position.y = 1.02;
    liquid.userData.baseHeight = 1.65;
    liquid.userData.baseBottomY = 0.2;
    group.add(liquid);

    const portIn = new THREE.Object3D();
    portIn.name = 'PORT_in';
    portIn.position.set(-0.74, 1.7, 0);
    group.add(portIn);
    const portOut = new THREE.Object3D();
    portOut.name = 'PORT_out';
    portOut.position.set(0.74, 0.45, 0);
    group.add(portOut);
  } else if (role.includes('valve') || role.includes('actuator')) {
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 1.2, 18), casingMat);
    body.name = 'part_casing';
    body.rotation.z = Math.PI / 2;
    body.position.y = 0.55;
    group.add(body);

    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.65, 14), rotorMat);
    stem.name = 'part_stem';
    stem.position.y = 0.9;
    group.add(stem);

    const wheelGroup = new THREE.Group();
    wheelGroup.name = 'part_rotor';
    wheelGroup.userData.spinAxis = 'y';
    wheelGroup.position.y = 1.25;
    const wheelMat = new THREE.MeshStandardMaterial({ color: 0xe5a00d, metalness: 0.4, roughness: 0.35 });
    const wheel = new THREE.Mesh(new THREE.TorusGeometry(0.26, 0.05, 10, 20), wheelMat);
    wheel.rotation.x = Math.PI / 2;
    wheelGroup.add(wheel);
    for (let i = 0; i < 2; i++) {
      const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.04, 0.04), wheelMat);
      spoke.rotation.y = (i * Math.PI) / 2;
      wheelGroup.add(spoke);
    }
    group.add(wheelGroup);

    const portIn = new THREE.Object3D();
    portIn.name = 'PORT_in';
    portIn.position.set(-0.62, 0.55, 0);
    group.add(portIn);
    const portOut = new THREE.Object3D();
    portOut.name = 'PORT_out';
    portOut.position.set(0.62, 0.55, 0);
    group.add(portOut);
  } else if (role.includes('electrical') || role.includes('switchgear') || role.includes('breaker') || role.includes('transformer')) {
    const cabinet = new THREE.Mesh(new THREE.BoxGeometry(1.35, 1.9, 0.95), casingMat);
    cabinet.name = 'part_casing';
    cabinet.position.y = 1.11;
    cabinet.castShadow = true;
    group.add(cabinet);

    const bus = new THREE.Mesh(
      new THREE.BoxGeometry(1.1, 0.08, 0.25),
      new THREE.MeshStandardMaterial({ color: 0xd97706, metalness: 0.85, roughness: 0.2 })
    );
    bus.position.set(0, 2.1, 0);
    group.add(bus);
  } else if (role.includes('solar') || role.includes('pv') || role.includes('renewable') || role.includes('inverter')) {
    const panel = new THREE.Mesh(
      new THREE.BoxGeometry(1.75, 0.08, 1.15),
      new THREE.MeshStandardMaterial({ color: 0x1d4ed8, metalness: 0.7, roughness: 0.18 })
    );
    panel.name = 'part_casing';
    panel.position.set(0, 0.95, 0);
    panel.rotation.x = -0.35;
    panel.castShadow = true;
    group.add(panel);

    const stand = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.14, 0.85, 14), baseMat);
    stand.position.y = 0.5;
    group.add(stand);
  } else if (role.includes('hvac') || role.includes('chiller') || role.includes('thermal') || role.includes('cooling')) {
    const box = new THREE.Mesh(new THREE.BoxGeometry(1.7, 1.15, 1.15), casingMat);
    box.name = 'part_casing';
    box.position.y = 0.74;
    box.castShadow = true;
    group.add(box);

    const fan = new THREE.Group();
    fan.name = 'part_rotor';
    fan.userData.spinAxis = 'y';
    fan.position.set(0, 1.36, 0);
    for (let i = 0; i < 4; i++) {
      const b = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.04, 0.12), rotorMat);
      b.rotation.y = (i * Math.PI) / 4;
      fan.add(b);
    }
    group.add(fan);
  } else {
    const unit = new THREE.Mesh(new THREE.BoxGeometry(1.1, 1.05, 0.9), casingMat);
    unit.name = 'part_casing';
    unit.position.y = 0.68;
    unit.castShadow = true;
    group.add(unit);
  }

  // Universal ISA-101 Status Beacon LED
  const led = new THREE.Mesh(new THREE.SphereGeometry(0.11, 14, 14), ledMat);
  led.name = 'part_status_led';
  led.position.set(0.62, 0.28, 0.52);
  group.add(led);

  return group;
}

function find3dPart(root, partKey, comp) {
  if (!root) return null;
  const candidates = [];
  if (partKey) {
    const compPart = comp?.parts?.find(
      (p) => p.partKey === partKey || p.targetNode === partKey || p.svgElementId === partKey
    );
    if (compPart?.targetNode) candidates.push(compPart.targetNode.toLowerCase());
    const low = partKey.toLowerCase();
    candidates.push(low, `part_${low}`, `part-${low}`, low.replace(/-/g, '_'));
  }
  let exactMatch = null;
  let partialMatch = null;
  root.traverse((child) => {
    if (exactMatch || !child.name || child.userData?.equipmentLabel) return;
    const n = child.name.toLowerCase();
    for (const c of candidates) {
      if (n === c) {
        exactMatch = child;
        return;
      }
      if (!partialMatch && n.includes(c)) {
        partialMatch = child;
      }
    }
  });
  return exactMatch || partialMatch;
}

function isAnimatedPartSubtree(obj, comp) {
  const partTargetNames = new Set(
    (comp?.parts || [])
      .flatMap((p) => [p.targetNode, p.partKey, `part_${p.partKey}`])
      .filter(Boolean)
      .map((s) => String(s).toLowerCase())
  );
  let cur = obj;
  while (cur) {
    const n = String(cur.name || '').toLowerCase();
    if (n.startsWith('part_') || n.startsWith('part-') || partTargetNames.has(n)) {
      return true;
    }
    cur = cur.parent;
  }
  return false;
}

function defaultRotationAxisForComponent(comp, explicitAxis, partObj = null) {
  const rawExplicit = String(explicitAxis || '').trim().toLowerCase();
  const partSpinAxis = String(partObj?.userData?.spinAxis || '').trim().toLowerCase();
  if (rawExplicit && ['x', 'y', 'z'].includes(rawExplicit)) {
    return rawExplicit;
  }
  if (partSpinAxis && ['x', 'y', 'z'].includes(partSpinAxis)) {
    return partSpinAxis;
  }
  // For imported GLBs without authored spinAxis, infer disc normal from bounding box when flat
  if (partObj) {
    try {
      const box = new THREE.Box3().setFromObject(partObj);
      const sz = new THREE.Vector3();
      box.getSize(sz);
      const dims = [
        { axis: 'x', val: sz.x },
        { axis: 'y', val: sz.y },
        { axis: 'z', val: sz.z },
      ].sort((a, b) => a.val - b.val);
      if (dims[2].val > 0.001 && dims[0].val < dims[1].val * 0.45 && dims[1].val > dims[2].val * 0.65) {
        return dims[0].axis;
      }
    } catch {
      // ignore bbox errors
    }
  }
  const role = String(comp?.isaRole || comp?.categorySlug || '').toLowerCase();
  if (role.includes('servo')) return 'z';
  if (role.includes('fan') || role.includes('ahu')) return 'z';
  if (role.includes('hvac') || role.includes('chiller') || role.includes('cooling')) {
    return 'y';
  }
  return 'x';
}

function pickBestCompatiblePorts(fromComp, toComp) {
  const fromPorts = fromComp?.ports?.length
    ? fromComp.ports
    : [{ portKey: 'out', direction: 'out', medium: 'fluid' }];
  const toPorts = toComp?.ports?.length
    ? toComp.ports
    : [{ portKey: 'in', direction: 'in', medium: 'fluid' }];

  const fromCandidates = fromPorts.filter(
    (p) => p.direction === 'out' || p.direction === 'io' || p.direction === 'bidirectional'
  );
  const toCandidates = toPorts.filter(
    (p) => p.direction === 'in' || p.direction === 'io' || p.direction === 'bidirectional'
  );
  const fList = fromCandidates.length ? fromCandidates : fromPorts;
  const tList = toCandidates.length ? toCandidates : toPorts;

  // Prefer exact matching normalized medium
  for (const fp of fList) {
    const fm = normalizePortMediumToEdgeMedium(fp.medium);
    for (const tp of tList) {
      if (normalizePortMediumToEdgeMedium(tp.medium) === fm) {
        return { fromPortKey: fp.portKey, toPortKey: tp.portKey, medium: fm };
      }
    }
  }
  const fp = fList[0];
  const tp = tList[0];
  return {
    fromPortKey: fp?.portKey || 'out',
    toPortKey: tp?.portKey || 'in',
    medium: normalizePortMediumToEdgeMedium(fp?.medium || tp?.medium),
  };
}

export function createViewport3D(container, store, actions) {
  let disposed = false;
  let rafId = 0;
  let rebuildSeq = 0;
  let gizmoDragging = false;
  let gizmoOrigState = null;
  let localConnectMode3d = false;
  let connect3dSourceNodeId = null;
  let labelMode = 'tags';

  container.innerHTML = `
    <div class="ds-viewport-head">
      <span class="ds-viewport-label">
        <span>3D Digital Twin</span>
        <span class="ds-badge b3d" id="ds3dNodeCount">0 assets</span>
        <span class="ds-badge b-dev" id="ds3dDeviceCount" style="display:none;"></span>
      </span>
      <div class="ds-tb-group" id="ds3dGizmoBar">
        <button type="button" class="ds-btn xs active" data-gizmo="translate" title="Move 3D Node (Translate)">Move</button>
        <button type="button" class="ds-btn xs" data-gizmo="rotate" title="Rotate 3D Node">Rotate</button>
        <button type="button" class="ds-btn xs" data-gizmo="scale" title="Scale 3D Node">Scale</button>
        <button type="button" class="ds-btn xs" data-gizmo="off" title="Disable Transform Gizmo">Off</button>
        <button type="button" class="ds-btn xs" id="ds3dConnectBtn" title="Connect Pipe Between Two 3D Equipment Nodes">Connect Pipe</button>
        <button type="button" class="ds-btn xs" id="ds3dResetCamBtn" title="Frame Entire 3D Plant">Frame</button>
        <button type="button" class="ds-btn xs" id="ds3dEnterPlantBtn" title="Enter Inside 3D Plant (First-Person Walk with Obstacle Collision)">Enter Plant</button>
        <button type="button" class="ds-btn xs" id="ds3dWalkBtn" title="Toggle First-Person Walk Mode (WASD / Arrows / Q / E / Esc)">Walk</button>
        <span class="ds-3d-label-mode-bar" id="ds3dLabelModeBar" role="group" aria-label="3D Label Mode">
          <button type="button" class="ds-btn xs active" data-label-mode="tags" title="Compact Asset Tags (Hover/Click for Proof Note)">Tags</button>
          <button type="button" class="ds-btn xs" data-label-mode="proof" title="Show Device &amp; Protocol Proof Notes">Proof</button>
          <button type="button" class="ds-btn xs" data-label-mode="off" title="Hide Idle Labels (Hover/Click to Inspect)">Off</button>
        </span>
      </div>
    </div>
    <div class="ds-viewport-body">
      <div class="ds-connect-banner" id="ds3dConnectBanner" style="display:none;">
        <span id="ds3dConnectText">3D Pipe Wiring: click source equipment…</span>
        <button type="button" class="ds-btn xs" id="ds3dCancelConnectBtn">Done (Esc)</button>
      </div>
      <div class="ds-3d-host" id="ds3dHost"></div>
    </div>
  `;

  const host = container.querySelector('#ds3dHost');
  host.dataset.labelMode = labelMode;
  const countBadge = container.querySelector('#ds3dNodeCount');
  const deviceCountBadge = container.querySelector('#ds3dDeviceCount');
  const gizmoBar = container.querySelector('#ds3dGizmoBar');
  const labelModeBar = container.querySelector('#ds3dLabelModeBar');
  const connectBtn = container.querySelector('#ds3dConnectBtn');
  const enterPlantBtn = container.querySelector('#ds3dEnterPlantBtn');
  const walkBtn = container.querySelector('#ds3dWalkBtn');
  const connectBanner = container.querySelector('#ds3dConnectBanner');
  const connectText = container.querySelector('#ds3dConnectText');
  const cancelConnectBtn = container.querySelector('#ds3dCancelConnectBtn');

  const isLightTheme = () => document.documentElement.getAttribute('data-theme') !== 'dark';
  const getIsaProfile = () =>
    store.state.scene?.isaProfile === 'industrial_color' ? 'industrial_color' : 'isa101_high_perf';
  const isConnectMode3d = () =>
    store.state.edgeConnectMode3d !== undefined ? Boolean(store.state.edgeConnectMode3d) : localConnectMode3d;

  function setConnectMode3d(flag) {
    const next = Boolean(flag) && store.state.studioMode !== 'live';
    localConnectMode3d = next;
    if (!next) connect3dSourceNodeId = null;
    if (typeof store.setEdgeConnectMode3d === 'function') {
      store.setEdgeConnectMode3d(next);
    } else {
      updateConnect3dUi();
    }
  }

  function getEdgeHex(medium) {
    const pal = hasV6ModelsInScene
      ? EDGE_MEDIUM_COLORS
      : (getIsaProfile() === 'isa101_high_perf' ? ISA101_EDGE_COLORS : EDGE_MEDIUM_COLORS);
    return pal[medium] || pal.fluid;
  }

  // ==================== THREE.JS ENGINE ====================
  const threeScene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.035, 400);
  camera.position.set(14, 12, 16);

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.domElement.style.display = 'block';
  renderer.domElement.style.width = '100%';
  renderer.domElement.style.height = '100%';
  host.appendChild(renderer.domElement);

  const labelRenderer = new CSS2DRenderer();
  labelRenderer.domElement.className = 'ds-3d-label-layer';
  host.appendChild(labelRenderer.domElement);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.maxPolarAngle = Math.PI / 2 - 0.03;
  controls.minDistance = 0.09;
  controls.maxDistance = 300;
  controls.zoomToCursor = true;
  controls.target.set(0, 1, 0);

  // TransformControls gizmo (Three 0.180 compatible)
  const transformControls = new TransformControls(camera, renderer.domElement);
  transformControls.setSize(0.75);
  const transformHelper = typeof transformControls.getHelper === 'function'
    ? transformControls.getHelper()
    : transformControls;
  threeScene.add(transformHelper);

  // Lighting (matches V2 RoomEnvironment IBL + warm key / cool fill studio rig for V6 PBR metals)
  const hemiLight = new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 1.15);
  threeScene.add(hemiLight);

  const keyLight = new THREE.DirectionalLight(0xffffff, 1.45);
  keyLight.position.set(18, 28, 16);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(2048, 2048);
  keyLight.shadow.normalBias = 0.008;
  keyLight.shadow.bias = -0.00016;
  keyLight.shadow.camera.near = 2;
  keyLight.shadow.camera.far = 90;
  keyLight.shadow.camera.left = -28;
  keyLight.shadow.camera.right = 28;
  keyLight.shadow.camera.top = 28;
  keyLight.shadow.camera.bottom = -28;
  threeScene.add(keyLight, keyLight.target);

  const fillLight = new THREE.DirectionalLight(0x38bdf8, 0.45);
  fillLight.position.set(-16, 12, -14);
  threeScene.add(fillLight);

  // Ground grid & floor slab
  const floorMat = new THREE.MeshStandardMaterial({ color: 0x0e131a, roughness: 0.9, metalness: 0.1 });
  const floorPlane = new THREE.Mesh(new THREE.PlaneGeometry(600, 600), floorMat);
  floorPlane.rotation.x = -Math.PI / 2;
  floorPlane.position.y = -0.01;
  floorPlane.receiveShadow = true;
  floorPlane.userData.walkIgnore = true;
  threeScene.add(floorPlane);

  let gridHelper = new THREE.GridHelper(60, 60, 0x2a3648, 0x19212c);
  gridHelper.userData.walkIgnore = true;
  threeScene.add(gridHelper);

  const elevationGroup = new THREE.Group();
  elevationGroup.userData.walkIgnore = true;
  const nodesGroup = new THREE.Group();
  const edgesGroup = new THREE.Group();
  threeScene.add(elevationGroup);
  threeScene.add(nodesGroup);
  threeScene.add(edgesGroup);

  // Shared procedural PBR finishes + RoomEnvironment IBL for V2 detailed 3D equipment (disposed once in dispose())
  const v6Finishes = studioFinishes();
  const V6_VESSEL_KINDS = new Set(['tank', 'mixer', 'filter', 'boiler', 'separator']);
  const V6_MOVER_KINDS = new Set(['fan', 'ahu', 'conveyor', 'filler', 'camera', 'roller']);
  let v6Environment = null;
  let hasV6ModelsInScene = false;
  let activeSkidKit = null;
  let activeCampusPlatform = null;
  let activeCampusSpec = null;
  let activeCampusOffset = { dx: 0, dz: 0 };

  function shiftCampusSpecOffset(spec, dx, dz) {
    if (!spec || typeof spec !== 'object') return spec;
    const ox = Number(dx) || 0;
    const oz = Number(dz) || 0;
    if (Math.abs(ox) < 0.0001 && Math.abs(oz) < 0.0001) return spec;
    const round2 = (v) => Math.round(Number(v) * 100) / 100;
    const shiftRect = (r) => {
      if (!r || typeof r !== 'object') return r;
      const next = { ...r };
      if (Number.isFinite(next.x)) next.x = round2(next.x + ox);
      if (Number.isFinite(next.z)) next.z = round2(next.z + oz);
      if (Number.isFinite(next.minX)) next.minX = round2(next.minX + ox);
      if (Number.isFinite(next.maxX)) next.maxX = round2(next.maxX + ox);
      if (Number.isFinite(next.minZ)) next.minZ = round2(next.minZ + oz);
      if (Number.isFinite(next.maxZ)) next.maxZ = round2(next.maxZ + oz);
      if (Array.isArray(next.center) && next.center.length >= 2) {
        next.center = [round2((Number(next.center[0]) || 0) + ox), round2((Number(next.center[1]) || 0) + oz)];
      }
      return next;
    };
    return {
      ...spec,
      ...(spec.mainSlab ? { mainSlab: shiftRect(spec.mainSlab) } : {}),
      ...(Array.isArray(spec.walkways) ? { walkways: spec.walkways.map(shiftRect) } : {}),
      ...(Array.isArray(spec.zones) ? { zones: spec.zones.map(shiftRect) } : {}),
    };
  }

  function resolveCampusSpecForView(visibleNodes, isZonePage, zoneByLayerId, campusGroups) {
    if (isZonePage) {
      let fallbackSiteCampus = null;
      for (const n of visibleNodes) {
        const zc = n?.styleOverrides?.zoneCampus;
        if (zc && typeof zc === 'object') return zc;
        if (!fallbackSiteCampus && n?.styleOverrides?.siteCampus && typeof n.styleOverrides.siteCampus === 'object') {
          fallbackSiteCampus = n.styleOverrides.siteCampus;
        }
      }
      return fallbackSiteCampus;
    }

    // Main Plant View: prefer any full multi-zone siteCampus (preserves exact campus slab + walkways)
    for (const n of visibleNodes) {
      const sc = n?.styleOverrides?.siteCampus;
      if (sc && typeof sc === 'object' && Array.isArray(sc.zones) && sc.zones.length > 1) {
        return sc;
      }
    }

    // Otherwise collect per-zone single-zone campus specs and compose a clean combined campus platform
    const collected = [];
    const seenKeys = new Set();
    for (const n of visibleNodes) {
      const rawSpec = (n?.styleOverrides?.siteCampus && typeof n.styleOverrides.siteCampus === 'object')
        ? n.styleOverrides.siteCampus
        : (n?.styleOverrides?.zoneCampus && typeof n.styleOverrides.zoneCampus === 'object'
          ? n.styleOverrides.zoneCampus
          : null);
      if (!rawSpec) continue;
      const dedupeKey = `${n.layerId || ''}::${rawSpec.id || ''}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);
      const matchedZone = n.layerId ? zoneByLayerId.get(n.layerId) : null;
      const zGroup = matchedZone ? campusGroups.get(matchedZone.zoneId) : null;
      const gx = zGroup ? Number(zGroup.position.x) || 0 : 0;
      const gz = zGroup ? Number(zGroup.position.z) || 0 : 0;
      collected.push(shiftCampusSpecOffset(rawSpec, gx, gz));
    }

    if (collected.length === 0) return null;
    if (collected.length === 1) return collected[0];

    const mergedZones = [];
    const mergedWalkways = [];
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const spec of collected) {
      if (Array.isArray(spec.walkways)) mergedWalkways.push(...spec.walkways);
      const zList = Array.isArray(spec.zones) ? spec.zones : [];
      for (const z of zList) {
        mergedZones.push(z);
        const cx = Number(z.x) || 0;
        const cz = Number(z.z) || 0;
        const hw = (Number(z.width) || 14) * 0.5;
        const hd = (Number(z.depth) || 10) * 0.5;
        minX = Math.min(minX, cx - hw);
        maxX = Math.max(maxX, cx + hw);
        minZ = Math.min(minZ, cz - hd);
        maxZ = Math.max(maxZ, cz + hd);
      }
    }
    const pad = 2.0;
    const slabW = Number.isFinite(minX) ? Math.max(12, Math.round((maxX - minX + pad * 2) * 100) / 100) : 40;
    const slabD = Number.isFinite(minZ) ? Math.max(10, Math.round((maxZ - minZ + pad * 2) * 100) / 100) : 24;
    const slabX = Number.isFinite(minX) ? Math.round(((minX + maxX) * 0.5) * 100) / 100 : 0;
    const slabZ = Number.isFinite(minZ) ? Math.round(((minZ + maxZ) * 0.5) * 100) / 100 : 0;
    return {
      id: 'composed-multi-zone-campus',
      mainSlab: {
        x: slabX,
        z: slabZ,
        width: slabW,
        depth: slabD,
        topY: collected[0]?.mainSlab?.topY ?? 0.08,
        thickness: collected[0]?.mainSlab?.thickness ?? 0.26,
      },
      walkways: mergedWalkways,
      zones: mergedZones,
      pipeRacks: [],
    };
  }

  function disposeCampusPlatform() {
    if (!activeCampusPlatform) return;
    if (activeCampusPlatform.root) {
      activeCampusPlatform.root.removeFromParent();
      if (typeof activeCampusPlatform.dispose === 'function') {
        activeCampusPlatform.dispose();
      } else {
        disposeObjectTree(activeCampusPlatform.root);
      }
    } else if (typeof activeCampusPlatform.dispose === 'function') {
      activeCampusPlatform.dispose();
    }
    activeCampusPlatform = null;
  }

  function applyCampusShadowBounds() {
    if (activeCampusPlatform) {
      const slab = activeCampusSpec?.mainSlab || {};
      const cx = (Number(slab.x) || 0) + (Number(activeCampusOffset.dx) || 0);
      const cz = (Number(slab.z) || 0) + (Number(activeCampusOffset.dz) || 0);
      const span = Math.max(
        24,
        Math.ceil(Math.max(Number(slab.width) || 40, Number(slab.depth) || 40) * 0.65)
      );
      Object.assign(keyLight.shadow.camera, {
        left: -span,
        right: span,
        top: span,
        bottom: -span,
        near: 2,
        far: Math.max(120, span * 3.2),
      });
      keyLight.shadow.camera.updateProjectionMatrix();
      keyLight.target.position.set(cx, 0, cz);
      keyLight.position.set(cx + 28, 42, cz + 24);
    } else {
      Object.assign(keyLight.shadow.camera, {
        left: -28,
        right: 28,
        top: 28,
        bottom: -28,
        near: 2,
        far: 90,
      });
      keyLight.shadow.camera.updateProjectionMatrix();
      keyLight.target.position.set(0, 0, 0);
      keyLight.position.set(18, 28, 16);
    }
    renderer.shadowMap.needsUpdate = true;
  }

  function mountCampusPlatform(campusSpec, { offsetX = 0, offsetZ = 0 } = {}) {
    disposeCampusPlatform();
    activeCampusSpec = campusSpec && typeof campusSpec === 'object' ? campusSpec : null;
    activeCampusOffset = { dx: Number(offsetX) || 0, dz: Number(offsetZ) || 0 };
    if (activeCampusSpec && typeof buildPlantCampus3D === 'function') {
      const built = buildPlantCampus3D(activeCampusSpec, { isLight: isLightTheme() });
      if (built?.root) {
        built.root.position.set(activeCampusOffset.dx, 0, activeCampusOffset.dz);
        activeCampusPlatform = built;
        threeScene.add(activeCampusPlatform.root);
      }
    }
    if (gridHelper) {
      gridHelper.visible = !activeCampusPlatform && store.state.showGrid;
    }
    applyCampusShadowBounds();
  }

  function setStudioLighting(hasModels) {
    hasV6ModelsInScene = Boolean(hasModels);
    if (hasV6ModelsInScene && !v6Environment && renderer.extensions.has('EXT_color_buffer_float')) {
      const pmrem = new THREE.PMREMGenerator(renderer);
      const room = new RoomEnvironment();
      try {
        v6Environment = pmrem.fromScene(room, 0.025);
      } finally {
        room.dispose();
        pmrem.dispose();
      }
    }
    threeScene.environment = hasV6ModelsInScene ? (v6Environment?.texture || null) : null;
    threeScene.environmentIntensity = 0.61;
    floorMat.envMapIntensity = 0.2;
    renderer.toneMapping = hasV6ModelsInScene ? THREE.ACESFilmicToneMapping : THREE.NoToneMapping;
    renderer.toneMappingExposure = hasV6ModelsInScene ? 0.79 : 1;
    keyLight.intensity = hasV6ModelsInScene ? 2.9 : 1.45;
    keyLight.color.setHex(hasV6ModelsInScene ? 0xfff1dd : 0xffffff);
    fillLight.position.set(hasV6ModelsInScene ? 7 : -16, 12, -14);
    fillLight.color.setHex(hasV6ModelsInScene ? 0xcce5ff : 0x38bdf8);
    fillLight.intensity = hasV6ModelsInScene ? 1.45 : 0.45;
    renderer.shadowMap.needsUpdate = true;
  }

  function aimShadows(center, span) {
    if (activeCampusPlatform) {
      const effSpan = Math.max(42, span);
      Object.assign(keyLight.shadow.camera, {
        left: -effSpan,
        right: effSpan,
        bottom: -effSpan,
        top: effSpan,
        near: 2,
        far: Math.max(120, effSpan * 4),
      });
      keyLight.shadow.camera.updateProjectionMatrix();
      keyLight.shadow.normalBias = THREE.MathUtils.clamp(effSpan / 2200, 0.0012, 0.01);
      keyLight.target.position.copy(center);
      keyLight.position.set(center.x + 28, Math.max(42, center.y + 42), center.z + 24);
      renderer.shadowMap.needsUpdate = true;
      return;
    }
    Object.assign(keyLight.shadow.camera, {
      left: -span,
      right: span,
      bottom: -span,
      top: span,
      near: 0.1,
      far: span * 5,
    });
    keyLight.shadow.camera.updateProjectionMatrix();
    keyLight.shadow.normalBias = THREE.MathUtils.clamp(span / 2200, 0.0012, 0.01);
    keyLight.target.position.copy(center);
    keyLight.position.copy(center).addScaledVector(new THREE.Vector3(-0.62, 1, 0.72), span * 1.7);
    renderer.shadowMap.needsUpdate = true;
  }

  function syncSkidVisibility() {
    if (activeSkidKit?.base) {
      const wasVisible = activeSkidKit.base.visible;
      activeSkidKit.base.visible = skidAligned(activeSkidKit, nodeEntries);
      if (wasVisible !== activeSkidKit.base.visible) {
        rebuildEdges3D();
      }
    }
  }

  // Shared procedural cone geometry for 3D flow chevrons (disposed once in dispose())
  const flowChevronGeo = new THREE.ConeGeometry(0.085, 0.22, 8);
  flowChevronGeo.rotateX(Math.PI / 2); // align cone tip with +Z so lookAt() points tip along tangent
  flowChevronGeo.userData._sharedTemplateGeometry = true;

  // Node & Edge registries
  const nodeEntries = new Map(); // nodeId -> { nodeId, root, modelWrap, ring, badgeEl, badgeQEl, badgeDevCountEl, badgeWarnDotEl, badgeQualEl, badgeValEl, badgeLinesEl, badgeMoreEl, labelObj, comp, glbUrl, rotators: Map, blinkers: Map, flowActive, localBoxSize, _declutterCompact, _declutterOffsetY }
  const edgeEntries = new Map(); // edgeId -> { group, tubeMesh, curve, beads: [{ mesh, offset }], edge, active, speed, reverse }
  const zoneCampusGroups = new Map(); // zoneId -> THREE.Group campus container on Main View
  let activeZoneOffset3d = { dx: 0, dz: 0 }; // Non-mutating (0, 0, 0) local origin shift for individual Zone Pages
  // Latch the local XZ origin shift per (sceneId, activeZoneId) so dragging a solo or boundary 3D node
  // inside a Zone Page never recomputes minX/minZ on drop and rubber-bands back to (0, 0, 0).
  let latchedZoneOriginId3d = null;
  let latchedZoneSceneId3d = null;
  let latchedZoneHadNodes3d = false;
  let latchedZoneOffset3d = { dx: 0, dz: 0 };
  const patchedPartsByNode = new Map(); // nodeId -> Set<partKey>
  const patchedPartObjsByNode = new Map(); // nodeId -> Map<partKey, THREE.Object3D>
  const getActiveGlbUrls = () => {
    const urls = [];
    for (const entry of nodeEntries.values()) {
      if (entry.glbUrl) urls.push(entry.glbUrl);
    }
    return urls;
  };
  activeGlbUrlProviders.add(getActiveGlbUrls);
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  let pointerDownPos = null;
  let hoveredBadgeNodeId = null;
  let hoveredMeshNodeId = null;
  let lastHoverRayMs = 0;

  // Camera-distance LOD & 2D screen-space declutter state (throttled ~9Hz, zero per-frame DOM thrash)
  const LOD_COMPACT_DISTANCE = 18;
  const DECLUTTER_INTERVAL_MS = 110;
  const DECLUTTER_OFFSETS = [-22, 22, -38, 38, -56, 56, -78, 78];
  const declutterAnchor = new THREE.Vector3();
  const declutterProj = new THREE.Vector3();
  const lastDeclutterCamPos = new THREE.Vector3(NaN, NaN, NaN);
  const lastDeclutterCamQuat = new THREE.Quaternion(0, 0, 0, 0);
  let lastDeclutterW = 0;
  let lastDeclutterH = 0;
  let lastDeclutterMs = 0;
  let declutterDirty = true;
  let declutterImmediate = true;

  function markDeclutterDirty(immediate = false) {
    declutterDirty = true;
    if (immediate) declutterImmediate = true;
  }

  function findProjectDevice(devId) {
    const key = String(devId ?? '').trim();
    if (!key) return null;
    const devices = store.state.projectDevices || [];
    return (
      devices.find(
        (d) =>
          String(d?.id || '') === key ||
          String(d?.deviceId || '') === key ||
          String(d?.name || '') === key
      ) || null
    );
  }

  function updateHeaderDeviceCount() {
    if (!deviceCountBadge) return;
    const visibleNodes = store.getVisibleNodes();
    const uniqueBoundIds = new Set();
    for (const node of visibleNodes) {
      for (const devId of getNodeDeviceIds(node)) {
        uniqueBoundIds.add(devId);
      }
    }
    const boundCount = uniqueBoundIds.size;
    const totalProjectDevs = Array.isArray(store.state.projectDevices) ? store.state.projectDevices.length : 0;
    if (boundCount > 0) {
      deviceCountBadge.textContent = totalProjectDevs > 0
        ? `${boundCount}/${totalProjectDevs} DB DEVICES`
        : `${boundCount} DB DEVICES`;
      deviceCountBadge.title = `${boundCount} unique database devices bound across ${visibleNodes.length} field asset${visibleNodes.length === 1 ? '' : 's'}`;
      deviceCountBadge.style.display = '';
    } else {
      deviceCountBadge.textContent = '';
      deviceCountBadge.title = '';
      deviceCountBadge.style.display = 'none';
    }
  }

  function syncNodeDeviceBadge(entry, node = null) {
    if (!entry) return;
    const targetNode = node || store.getNode(entry.nodeId);
    const assignedIds = getNodeDeviceIds(targetNode);
    const devCount = assignedIds.length;
    const proof = targetNode?.styleOverrides && typeof targetNode.styleOverrides === 'object'
      ? targetNode.styleOverrides.proofNote
      : null;
    const isPassive = Boolean(entry.badgeIsPassive || proof?.passive === true);

    let hasNeedsConn = false;
    const warnNames = [];
    if (!isPassive) {
      for (const devId of assignedIds) {
        const dev = findProjectDevice(devId);
        if (dev && (dev.needsConnectionSetup === true || dev.configurationStatus === 'incomplete')) {
          hasNeedsConn = true;
          warnNames.push(dev.name || devId);
        }
      }
    }

    const hasConns = Boolean(Array.isArray(proof?.connections) && proof.connections.length > 0);
    const hasProofNote = Boolean(
      entry.badgeHasProofNote ||
      (proof && (isPassive || hasConns || proof.deviceName || proof.deviceId || proof.protocolLabel || proof.protocol))
    );
    // Keep 3D component headers clean: never show device/tag count chips on top of 3D assets
    const showDevPill = false;
    if (entry.badgeDevCountEl) {
      entry.badgeDevCountEl.textContent = '';
      entry.badgeDevCountEl.title = '';
      entry.badgeDevCountEl.classList.remove('ds-3d-badge-devcount--single');
      entry.badgeDevCountEl.style.display = 'none';
    }

    if (entry.badgeWarnDotEl) {
      if (hasNeedsConn) {
        entry.badgeWarnDotEl.style.display = 'inline-block';
        entry.badgeWarnDotEl.title = warnNames.length
          ? `Needs Connection Setup: ${warnNames.join(', ')}`
          : 'Needs Connection Setup';
      } else {
        entry.badgeWarnDotEl.style.display = 'none';
        entry.badgeWarnDotEl.title = '';
      }
    }

    if (entry.badgeHasDevPill !== showDevPill || entry.badgeHasWarnDot !== hasNeedsConn) {
      entry.badgeHasDevPill = showDevPill;
      entry.badgeHasWarnDot = hasNeedsConn;
      markDeclutterDirty(false);
    }
  }

  function refreshAllBadgeDeviceIndicators() {
    if (disposed) return;
    updateHeaderDeviceCount();
    for (const entry of nodeEntries.values()) {
      syncNodeDeviceBadge(entry);
    }
  }

  function applyThemePalette({ skipCampusRebuild = false } = {}) {
    const light = isLightTheme();
    const isHighPerf = getIsaProfile() === 'isa101_high_perf' && !hasV6ModelsInScene;

    if (isHighPerf) {
      // ISA-101 High-Performance crisp neutral industrial backdrop
      threeScene.background = new THREE.Color(light ? 0xdde3eb : 0x161b22);
      floorMat.color.setHex(light ? 0xd2dae4 : 0x1a2029);
      hemiLight.color.setHex(light ? 0xf8fafc : 0xe2e8f0);
      hemiLight.groundColor.setHex(light ? 0x94a3b8 : 0x2b3441);
      hemiLight.intensity = light ? 1.5 : 1.3;
      fillLight.color.setHex(0xcbd5e1);
      fillLight.intensity = 0.32;
    } else {
      // Exact V2 Industrial Studio backdrop
      threeScene.background = new THREE.Color(light ? 0xe5ebf2 : 0x0b0e13);
      floorMat.color.setHex(light ? 0xd9e1eb : 0x0e131a);
      hemiLight.color.setHex(light ? 0xffffff : 0xdbeafe);
      hemiLight.groundColor.setHex(light ? 0x94a3b8 : 0x1e293b);
      hemiLight.intensity = light ? 1.45 : 1.15;
      if (!hasV6ModelsInScene) {
        fillLight.color.setHex(0x38bdf8);
        fillLight.intensity = 0.5;
      }
    }

    threeScene.remove(gridHelper);
    gridHelper.geometry?.dispose?.();
    if (Array.isArray(gridHelper.material)) gridHelper.material.forEach((m) => m?.dispose?.());
    else gridHelper.material?.dispose?.();
    gridHelper = new THREE.GridHelper(
      60,
      60,
      light ? 0x94a3b8 : isHighPerf ? 0x374151 : 0x2d3848,
      light ? 0xcbd5e1 : isHighPerf ? 0x222934 : 0x19202b
    );
    gridHelper.userData.walkIgnore = true;
    gridHelper.visible = !activeCampusPlatform && store.state.showGrid;
    threeScene.add(gridHelper);

    if (!skipCampusRebuild && activeCampusSpec && typeof buildPlantCampus3D === 'function') {
      disposeCampusPlatform();
      const built = buildPlantCampus3D(activeCampusSpec, { isLight: light });
      if (built?.root) {
        built.root.position.set(activeCampusOffset.dx, 0, activeCampusOffset.dz);
        activeCampusPlatform = built;
        threeScene.add(activeCampusPlatform.root);
        gridHelper.visible = false;
      }
      applyCampusShadowBounds();
    }
  }

  function updateConnect3dUi() {
    const walking = Boolean(walkAdapter?.isWalking?.());
    const active = isConnectMode3d() && store.state.studioMode !== 'live' && !walking;
    if (connectBtn) {
      connectBtn.classList.toggle('active', active);
      connectBtn.disabled = store.state.studioMode === 'live' || walking;
    }
    if (connectBanner) {
      connectBanner.style.display = active ? 'flex' : 'none';
      if (active) {
        if (connect3dSourceNodeId) {
          const srcNode = store.getNode(connect3dSourceNodeId);
          connectText.textContent = `3D Pipe Wiring from "${srcNode?.label || connect3dSourceNodeId}" — click destination 3D equipment`;
        } else {
          connectText.textContent = '3D Pipe Wiring active — click source 3D equipment, then destination';
        }
      }
    }
    // Highlight source node ring if connecting
    for (const [id, entry] of nodeEntries.entries()) {
      const isSrc = active && connect3dSourceNodeId === id;
      const isSel = store.state.selectedNodeId === id;
      if (entry.ring?.material) {
        entry.ring.material.color.setHex(isSrc ? 0xf59e0b : 0x22c3e6);
        entry.ring.material.opacity = isSrc ? 0.95 : isSel ? 0.9 : 0;
      }
    }
    syncGizmoAttachment();
  }

  function rebuildElevationPlanes() {
    while (elevationGroup.children.length > 0) {
      const c = elevationGroup.children.pop();
      disposeObjectTree(c);
    }
    const layers = store.state.scene?.layers || [];
    for (const layer of layers) {
      const elev = Number(layer.elevationM) || 0;
      if (elev <= 0.05 || layer.visible === false) continue;
      if (store.state.activeLayerId !== 'all' && store.state.activeLayerId !== layer.id) continue;
      const slabMat = new THREE.MeshStandardMaterial({
        color: isLightTheme() ? 0x94a3b8 : 0x1e293b,
        transparent: true,
        opacity: 0.16,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const slab = new THREE.Mesh(new THREE.PlaneGeometry(36, 26), slabMat);
      slab.rotation.x = -Math.PI / 2;
      slab.position.y = elev - 0.02;
      elevationGroup.add(slab);

      const border = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.BoxGeometry(36, 0.04, 26)),
        new THREE.LineBasicMaterial({ color: 0x22c3e6, transparent: true, opacity: 0.35 })
      );
      border.position.y = elev - 0.02;
      elevationGroup.add(border);
    }
  }

  // ==================== REAL 3D PORT RESOLUTION & PIPING ====================
  function resolvePortWorldPos3D(entry, portKey) {
    nodesGroup.updateMatrixWorld(true);
    entry.root.updateMatrixWorld(true);
    const keyLow = String(portKey || '').trim().toLowerCase();

    // 1. Exact PORT_<portKey> child node inside loaded GLB or procedural model
    if (keyLow) {
      const portNames = new Set([`port_${keyLow}`, `port-${keyLow}`, `port${keyLow}`]);
      let foundObj = null;
      entry.modelWrap.traverse((child) => {
        if (foundObj || !child.name) return;
        if (portNames.has(child.name.toLowerCase())) {
          foundObj = child;
        }
      });
      if (foundObj) {
        const out = new THREE.Vector3();
        foundObj.getWorldPosition(out);
        return out;
      }
    }

    // 2. Fallback to comp.ports[].position3d transformed by node matrixWorld
    const compPorts = entry.comp?.ports || [];
    const matchedPort = compPorts.find((p) => String(p.portKey || '').toLowerCase() === keyLow) || compPorts[0];
    if (matchedPort?.position3d) {
      let lx = 0, ly = 0.6, lz = 0;
      if (Array.isArray(matchedPort.position3d) && matchedPort.position3d.length >= 3) {
        lx = Number(matchedPort.position3d[0]) || 0;
        ly = Number(matchedPort.position3d[1]) || 0;
        lz = Number(matchedPort.position3d[2]) || 0;
      } else if (typeof matchedPort.position3d === 'object') {
        lx = Number(matchedPort.position3d.x) || 0;
        ly = Number(matchedPort.position3d.y) || 0;
        lz = Number(matchedPort.position3d.z) || 0;
      }
      if (entry.v6Model && (keyLow === 'in' || keyLow === 'out') && !activeSkidKit?.byNode.has(entry.v6Spec?.nodeId)) {
        // Exact nozzle heights of V6 procedural models including mounting base plate
        const kind = entry.v6Kind;
        const sy = entry.v6Model.scale?.y || 1;
        if (kind === 'valve' || kind === 'meter' || kind === 'transmitter') {
          ly = (0.89 + 0.096) * sy;
        } else if (kind === 'pump') {
          ly = ((keyLow === 'in' ? 0.673 : 1.3) + 0.096) * sy;
        }
      }
      return new THREE.Vector3(lx, ly, lz).applyMatrix4(entry.root.matrixWorld);
    }

    // 3. Fallback to bounding box face anchor in node local space
    const sz = entry.localBoxSize || new THREE.Vector3(1.5, 1.6, 1.2);
    const halfX = sz.x * 0.5;
    const midY = Math.max(0.35, sz.y * 0.5);
    let localAnchor;
    const dir = String(matchedPort?.direction || '').toLowerCase();
    if (dir === 'in' || keyLow.includes('in') || keyLow.includes('suction')) {
      localAnchor = new THREE.Vector3(-halfX, midY, 0);
    } else if (dir === 'out' || keyLow.includes('out') || keyLow.includes('discharge')) {
      localAnchor = new THREE.Vector3(halfX, midY, 0);
    } else if (keyLow.includes('top') || keyLow.includes('vent')) {
      localAnchor = new THREE.Vector3(0, sz.y, 0);
    } else {
      localAnchor = new THREE.Vector3(0, midY, 0);
    }
    return localAnchor.applyMatrix4(entry.root.matrixWorld);
  }

  function build3dPipeCurve(p1, p2, waypoints3d = []) {
    const pts = [p1.clone()];
    if (Array.isArray(waypoints3d) && waypoints3d.length > 0) {
      for (const wp of waypoints3d) {
        if (Array.isArray(wp) && wp.length >= 3) {
          pts.push(new THREE.Vector3(Number(wp[0]) || 0, Number(wp[1]) || 0, Number(wp[2]) || 0));
        } else if (wp && typeof wp === 'object' && wp.x !== undefined) {
          pts.push(new THREE.Vector3(Number(wp.x) || 0, Number(wp.y) || 0, Number(wp.z) || 0));
        }
      }
    } else {
      // Clean industrial orthogonal pipe routing with horizontal run + vertical riser + horizontal run
      const midX = (p1.x + p2.x) * 0.5;
      const elbow1 = new THREE.Vector3(midX, p1.y, p1.z);
      const elbow2 = new THREE.Vector3(midX, p2.y, p1.z);
      const elbow3 = new THREE.Vector3(midX, p2.y, p2.z);
      pts.push(elbow1, elbow2, elbow3);
    }
    pts.push(p2.clone());

    // Deduplicate adjacent nearly-identical points to prevent degenerate TubeGeometry frames
    const cleanPts = [pts[0]];
    for (let i = 1; i < pts.length; i++) {
      if (pts[i].distanceTo(cleanPts[cleanPts.length - 1]) > 0.04) {
        cleanPts.push(pts[i]);
      }
    }
    if (cleanPts.length < 2) return null;

    const path = new THREE.CurvePath();
    for (let i = 0; i < cleanPts.length - 1; i++) {
      path.add(new THREE.LineCurve3(cleanPts[i], cleanPts[i + 1]));
    }
    return path;
  }

  function isEdgeFlowActive3D(edge) {
    const srcEntry = nodeEntries.get(edge.fromNodeId);
    if (srcEntry?.flowActive) return true;
    if (edge.flowTagKey) {
      const live = store.state.liveValues.get(edge.flowTagKey);
      return Boolean(live && isTagTruthy(live.value));
    }
    return false;
  }

  function buildSingleEdge3D(edge, { ignoreWaypoints = false } = {}) {
    const fromEntry = nodeEntries.get(edge.fromNodeId);
    const toEntry = nodeEntries.get(edge.toNodeId);
    if (!fromEntry || !toEntry) return null;

    const isSelected = store.state.selectedEdgeId === edge.edgeId;
    // Suppress abstract tubes for engineered skid manifold links while skid is aligned & visible (selecting edge still reveals it)
    if (
      !isSelected &&
      activeSkidKit?.base?.visible &&
      activeSkidKit.byNode.has(edge.fromNodeId) &&
      activeSkidKit.byNode.has(edge.toNodeId) &&
      !edge.waypoints3d?.length &&
      fromEntry.v6Spec?.assetId &&
      toEntry.v6Spec?.assetId &&
      activeSkidKit.links.has(`${fromEntry.v6Spec.assetId}/${toEntry.v6Spec.assetId}/${edge.medium}`)
    ) {
      return null;
    }

    const p1 = resolvePortWorldPos3D(fromEntry, edge.fromPortKey);
    const p2 = resolvePortWorldPos3D(toEntry, edge.toPortKey);
    if (p1.distanceTo(p2) < 0.05) return null;

    // Shift stored 3D intermediate waypoints into the same display coordinate frame as p1/p2:
    // - Zone Page: shift XZ by the latched local (0, 0, 0) zone projection offset.
    // - Main View: if both endpoints belong to the same displaced zoneCampusGroups container, shift by (cx, cy, cz).
    let effectiveWaypoints = [];
    if (!ignoreWaypoints && Array.isArray(edge.waypoints3d) && edge.waypoints3d.length > 0) {
      const isZonePage = Boolean(store.state.activeZoneId && store.state.activeZoneId !== 'main');
      let wpDx = 0;
      let wpDy = 0;
      let wpDz = 0;

      if (isZonePage) {
        wpDx = Number(activeZoneOffset3d.dx) || 0;
        wpDz = Number(activeZoneOffset3d.dz) || 0;
      } else {
        const fromZoneId = fromEntry.campusZoneId || fromEntry.root?.parent?.userData?.zoneId || null;
        const toZoneId = toEntry.campusZoneId || toEntry.root?.parent?.userData?.zoneId || null;
        if (fromZoneId && fromZoneId === toZoneId) {
          const zGroup = zoneCampusGroups.get(fromZoneId);
          if (zGroup?.position) {
            wpDx = Number(zGroup.position.x) || 0;
            wpDy = Number(zGroup.position.y) || 0;
            wpDz = Number(zGroup.position.z) || 0;
          }
        }
      }

      if (Math.abs(wpDx) > 1e-6 || Math.abs(wpDy) > 1e-6 || Math.abs(wpDz) > 1e-6) {
        effectiveWaypoints = edge.waypoints3d.map((wp) => {
          if (Array.isArray(wp) && wp.length >= 3) {
            return [(Number(wp[0]) || 0) + wpDx, (Number(wp[1]) || 0) + wpDy, (Number(wp[2]) || 0) + wpDz];
          }
          if (wp && typeof wp === 'object' && wp.x !== undefined) {
            return {
              ...wp,
              x: (Number(wp.x) || 0) + wpDx,
              y: (Number(wp.y) || 0) + wpDy,
              z: (Number(wp.z) || 0) + wpDz,
            };
          }
          return wp;
        });
      } else {
        effectiveWaypoints = edge.waypoints3d;
      }
    }

    const curve = build3dPipeCurve(p1, p2, effectiveWaypoints);
    if (!curve) return null;

    const hex = hasV6ModelsInScene ? (EDGE_MEDIUM_COLORS[edge.medium] || EDGE_MEDIUM_COLORS.fluid) : getEdgeHex(edge.medium);
    const edgeGroup = new THREE.Group();
    edgeGroup.userData.edgeId = edge.edgeId;

    const baseRadius = edge.medium === 'signal' ? 0.013 : edge.medium === 'power' ? 0.026 : 0.06;
    const radius = isSelected ? baseRadius * 1.45 : baseRadius;
    const tubularSegs = Math.min(64, Math.max(24, Math.ceil(curve.getLength() * 7)));
    const tubeGeo = new THREE.TubeGeometry(curve, tubularSegs, radius, 12, false);
    const tubeMat = new THREE.MeshStandardMaterial({
      color: isSelected ? 0xffffff : new THREE.Color(hex),
      emissive: isSelected ? new THREE.Color(hex) : new THREE.Color(0x000000),
      emissiveIntensity: isSelected ? 0.6 : 0,
      metalness: 0.45,
      roughness: 0.35,
    });
    const tubeMesh = new THREE.Mesh(tubeGeo, tubeMat);
    tubeMesh.userData.edgeId = edge.edgeId;
    edgeGroup.add(tubeMesh);

    // 3D Flow Direction Chevrons moving along the pipe curve
    const active = isEdgeFlowActive3D(edge);
    const beadCount = Math.min(6, Math.max(2, Math.floor(curve.getLength() / 1.4)));
    const beadMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: new THREE.Color(hex),
      emissiveIntensity: 0.95,
      roughness: 0.2,
      metalness: 0.1,
    });
    const beads = [];
    for (let i = 0; i < beadCount; i++) {
      const m = new THREE.Mesh(flowChevronGeo, beadMat);
      m.visible = active;
      m.userData.edgeId = edge.edgeId;
      m.userData.walkIgnore = true;
      edgeGroup.add(m);
      beads.push({ mesh: m, offset: i / beadCount });
    }

    edgesGroup.add(edgeGroup);
    const record = {
      group: edgeGroup,
      tubeMesh,
      curve,
      beads,
      edge,
      active,
      speed: 0.28,
      reverse: false,
    };
    edgeEntries.set(edge.edgeId, record);
    return record;
  }

  function rebuildEdges3D() {
    while (edgesGroup.children.length > 0) {
      const c = edgesGroup.children.pop();
      disposeObjectTree(c);
    }
    edgeEntries.clear();
    const visibleIds = new Set(store.getVisibleNodes().map((n) => n.nodeId));
    for (const edge of store.state.scene?.edges || []) {
      if (!visibleIds.has(edge.fromNodeId) || !visibleIds.has(edge.toNodeId)) continue;
      buildSingleEdge3D(edge);
    }
  }

  function updateConnectedEdges3D(nodeId, { ignoreWaypoints = true } = {}) {
    for (const edge of store.state.scene?.edges || []) {
      if (edge.fromNodeId !== nodeId && edge.toNodeId !== nodeId) continue;
      const existing = edgeEntries.get(edge.edgeId);
      if (existing) {
        edgesGroup.remove(existing.group);
        disposeObjectTree(existing.group);
        edgeEntries.delete(edge.edgeId);
      }
      buildSingleEdge3D(edge, { ignoreWaypoints });
    }
  }

  function syncEdgeFlowStates() {
    for (const rec of edgeEntries.values()) {
      const active = isEdgeFlowActive3D(rec.edge);
      rec.active = active;
      for (const b of rec.beads) {
        b.mesh.visible = active;
      }
    }
  }

  function syncGizmoAttachment() {
    const walking = Boolean(walkAdapter?.isWalking?.());
    gizmoBar.querySelectorAll('[data-gizmo]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.gizmo === store.state.gizmoMode);
      btn.disabled = store.state.studioMode === 'live' || walking;
    });
    if (connectBtn) {
      connectBtn.disabled = store.state.studioMode === 'live' || walking;
    }
    if (walking) {
      transformControls.detach();
      return;
    }
    const canEdit =
      store.state.studioMode === 'edit' &&
      store.state.gizmoMode !== 'off' &&
      !isConnectMode3d();
    const selId = store.state.selectedNodeId;
    const entry = selId ? nodeEntries.get(selId) : null;
    const node = selId ? store.getNode(selId) : null;

    if (canEdit && entry && node && !node.locked) {
      transformControls.setMode(store.state.gizmoMode);
      transformControls.attach(entry.root);
    } else {
      transformControls.detach();
    }
  }

  function clearAllNodes3D() {
    rebuildSeq += 1;
    hoveredBadgeNodeId = null;
    hoveredMeshNodeId = null;
    transformControls.detach();
    if (activeSkidKit?.base) {
      activeSkidKit.base.removeFromParent();
      disposeObjectTree(activeSkidKit.base);
      activeSkidKit = null;
    }
    for (const entry of nodeEntries.values()) {
      if (entry.labelObj && entry.root) {
        entry.root.remove(entry.labelObj);
      }
      if (entry.badgeEl?.parentNode) {
        entry.badgeEl.parentNode.removeChild(entry.badgeEl);
      }
      disposeObjectTree(entry.root);
      entry.root.removeFromParent();
    }
    for (const zGroup of zoneCampusGroups.values()) {
      zGroup.removeFromParent();
    }
    zoneCampusGroups.clear();
    activeZoneOffset3d = { dx: 0, dz: 0 };
    nodeEntries.clear();
    patchedPartsByNode.clear();
    patchedPartObjsByNode.clear();
    markDeclutterDirty(true);
  }

  function createBadgeDom(node, comp, isSelected) {
    const badgeEl = document.createElement('div');
    badgeEl.className = `ds-3d-badge${isSelected ? ' selected' : ''}`;
    badgeEl.dataset.nodeId = node.nodeId;

    const headRow = document.createElement('div');
    headRow.className = 'ds-3d-badge-head';

    const badgeQEl = document.createElement('span');
    badgeQEl.className = 'ds-3d-badge-q';
    headRow.appendChild(badgeQEl);

    const fullLabel = String(node.label || comp?.name || node.nodeId);
    const shortLabel = fullLabel.slice(0, 22);
    const nameEl = document.createElement('span');
    nameEl.className = 'ds-3d-badge-name';
    nameEl.textContent = shortLabel;
    nameEl.title = fullLabel;
    headRow.appendChild(nameEl);

    const badgeDevCountEl = document.createElement('span');
    badgeDevCountEl.className = 'ds-3d-badge-devcount';
    badgeDevCountEl.style.display = 'none';
    headRow.appendChild(badgeDevCountEl);

    const badgeWarnDotEl = document.createElement('span');
    badgeWarnDotEl.className = 'ds-3d-badge-warn-dot';
    badgeWarnDotEl.style.display = 'none';
    headRow.appendChild(badgeWarnDotEl);

    const badgeQualEl = document.createElement('span');
    badgeQualEl.className = 'ds-3d-badge-qual';
    badgeQualEl.style.display = 'none';
    badgeQualEl.style.marginLeft = '4px';
    badgeQualEl.style.padding = '0 4px';
    badgeQualEl.style.borderRadius = '2px';
    badgeQualEl.style.fontSize = '8.5px';
    badgeQualEl.style.fontWeight = '800';
    headRow.appendChild(badgeQualEl);

    const badgeValEl = document.createElement('span');
    badgeValEl.className = 'ds-3d-badge-val';
    headRow.appendChild(badgeValEl);

    const badgeLinesEl = document.createElement('div');
    badgeLinesEl.className = 'ds-3d-badge-lines';
    badgeLinesEl.style.display = 'none';

    const badgeMoreEl = document.createElement('button');
    badgeMoreEl.type = 'button';
    badgeMoreEl.className = 'ds-3d-badge-more';
    badgeMoreEl.style.display = 'none';
    badgeMoreEl.addEventListener('pointerdown', (ev) => {
      ev.stopPropagation();
    });
    badgeMoreEl.addEventListener('click', (ev) => {
      ev.stopPropagation();
      ev.preventDefault();
      store.setSelection({
        nodeId: node.nodeId,
        tab: store.state.studioMode === 'live' ? 'faceplate' : 'bindings',
      });
    });

    badgeEl.addEventListener('mouseenter', () => {
      if (hoveredMeshNodeId && hoveredMeshNodeId !== node.nodeId) setHoveredMeshNode(null);
      if (hoveredBadgeNodeId !== node.nodeId) {
        hoveredBadgeNodeId = node.nodeId;
        badgeEl.classList.add('ds-3d-badge--hovered');
        markDeclutterDirty(true);
        scheduleRender();
      }
    });
    badgeEl.addEventListener('mouseleave', () => {
      lastHoverRayMs = 0;
      if (hoveredMeshNodeId !== node.nodeId) {
        badgeEl.classList.remove('ds-3d-badge--hovered');
      }
      if (hoveredBadgeNodeId === node.nodeId) {
        hoveredBadgeNodeId = null;
        markDeclutterDirty(true);
        scheduleRender();
      }
    });
    badgeEl.addEventListener('click', (ev) => {
      if (ev.target.closest('.ds-3d-badge-more')) return;
      ev.stopPropagation();
      if (isConnectMode3d() && store.state.studioMode !== 'live') {
        handleConnect3dNodeClick(node.nodeId);
        return;
      }
      store.setSelection({
        nodeId: node.nodeId,
        tab: store.state.studioMode === 'live' ? 'faceplate' : undefined,
      });
    });

    const proof = node?.styleOverrides?.proofNote && typeof node.styleOverrides.proofNote === 'object'
      ? node.styleOverrides.proofNote
      : null;
    const isPassive = Boolean(proof?.passive === true);
    const conns = Array.isArray(proof?.connections) && proof.connections.length > 0
      ? proof.connections.filter((c) => c && typeof c === 'object')
      : null;
    const hasConns = Boolean(conns && conns.length > 0);
    const roleTitle = proof ? String(proof.title || proof.role || '').trim() : '';
    const hasProofNote = Boolean(
      proof && (
        isPassive ||
        hasConns ||
        roleTitle ||
        proof.deviceName ||
        proof.deviceId ||
        proof.protocolLabel ||
        proof.protocol ||
        proof.endpoint
      )
    );

    if (isPassive) {
      badgeQEl.className = 'ds-3d-badge-q PASSIVE';
      badgeEl.classList.add('ds-3d-badge--passive');
    }

    let badgeMultiDotEl = null;
    if (hasConns && conns.length > 1) {
      badgeMultiDotEl = document.createElement('span');
      badgeMultiDotEl.className = 'ds-3d-badge-multi-dot';
      badgeMultiDotEl.textContent = String(conns.length);
      const multiSummary = conns
        .slice(0, 4)
        .map((c) => [String(c.roleLabel || '').trim(), String(c.deviceName || c.deviceId || '').trim()].filter(Boolean).join(': '))
        .filter(Boolean)
        .join(' | ');
      badgeMultiDotEl.title = multiSummary
        ? `${conns.length} co-bound devices — ${multiSummary}`
        : `${conns.length} co-bound devices`;
      headRow.insertBefore(badgeMultiDotEl, badgeDevCountEl);
    }

    if (roleTitle) {
      nameEl.title = `${fullLabel} · ${roleTitle}`;
    }
    badgeEl.classList.toggle('ds-3d-badge--has-proof', hasProofNote);

    let badgeProofEl = null;
    if (hasProofNote) {
      badgeProofEl = document.createElement('div');
      badgeProofEl.className = 'ds-3d-badge-proof';

      if (isPassive) {
        // Case A — Passive Field Asset (no fake PLC/HMI)
        const passiveSummary = String(proof.passiveSummary || 'Passive Field Asset').trim() || 'Passive Field Asset';
        const tooltipParts = [];
        if (roleTitle) tooltipParts.push(roleTitle);
        tooltipParts.push(passiveSummary);
        const proofTooltip = tooltipParts.join(' | ');
        if (proofTooltip) badgeProofEl.title = proofTooltip;

        if (roleTitle) {
          const titleEl = document.createElement('div');
          titleEl.className = 'ds-3d-badge-proof-title';
          titleEl.textContent = roleTitle;
          titleEl.title = roleTitle;
          badgeProofEl.appendChild(titleEl);
        }

        const passiveEl = document.createElement('div');
        passiveEl.className = 'ds-3d-badge-proof-passive';
        passiveEl.textContent = `☀ ${passiveSummary}`;
        passiveEl.title = passiveSummary;
        badgeProofEl.appendChild(passiveEl);
      } else if (hasConns) {
        // Case B — Role-Explicit Multi-Device / Single-Device Connections (up to 4)
        const shownConns = conns.slice(0, 4);
        const tooltipParts = [];
        if (roleTitle) tooltipParts.push(roleTitle);
        for (const c of shownConns) {
          const rLbl = String(c.roleLabel || '').trim();
          const dLbl = String(c.deviceName || c.deviceId || '').trim();
          const pLbl = String(c.protocolLabel || c.protocol || '').trim();
          const epLbl = String(c.endpoint || '').trim();
          const segs = [];
          if (rLbl) segs.push(rLbl);
          if (dLbl) segs.push(dLbl);
          if (pLbl || epLbl) segs.push([pLbl, epLbl].filter(Boolean).join(' '));
          if (segs.length) tooltipParts.push(segs.join(': '));
        }
        const proofTooltip = tooltipParts.join(' | ');
        if (proofTooltip) badgeProofEl.title = proofTooltip;

        if (roleTitle) {
          const titleEl = document.createElement('div');
          titleEl.className = 'ds-3d-badge-proof-title';
          titleEl.textContent = roleTitle;
          titleEl.title = roleTitle;
          badgeProofEl.appendChild(titleEl);
        }

        for (const c of shownConns) {
          const connRow = document.createElement('div');
          connRow.className = 'ds-3d-badge-conn-row';

          const rLbl = String(c.roleLabel || '').trim();
          const dLbl = String(c.deviceName || c.deviceId || '').trim();
          const pLbl = String(c.protocolLabel || c.protocol || '').trim();
          const epLbl = String(c.endpoint || '').trim();
          const roleKindText = `${rLbl} ${String(c.roleKey || c.kind || '')}`;
          const isHmi = /\bhmi\b|operator\s+panel|local\s+hmi/i.test(roleKindText);
          const isDrive = !isHmi && /\bvfd\b|\bservo\b|\bdrive\b|motion/i.test(roleKindText);
          const isMeter = !isHmi && !isDrive && /\bmeter\b|energy|power\s+meter/i.test(roleKindText);

          const rowTooltip = [rLbl, dLbl, pLbl, epLbl].filter(Boolean).join(' · ');
          if (rowTooltip) connRow.title = rowTooltip;

          if (rLbl) {
            const roleTag = document.createElement('span');
            roleTag.className = `ds-3d-badge-role-tag${isHmi ? ' is-hmi' : isDrive ? ' is-drive' : isMeter ? ' is-meter' : ' is-plc'}`;
            roleTag.textContent = rLbl;
            roleTag.title = rLbl;
            connRow.appendChild(roleTag);
          }

          if (dLbl) {
            const devEl = document.createElement('div');
            devEl.className = 'ds-3d-badge-proof-dev';
            devEl.textContent = dLbl;
            if (rowTooltip) devEl.title = rowTooltip;
            connRow.appendChild(devEl);
          }

          if (pLbl || epLbl) {
            const commEl = document.createElement('div');
            commEl.className = 'ds-3d-badge-proof-comm';
            if (pLbl) {
              const protoPill = document.createElement('span');
              protoPill.className = 'ds-3d-badge-proto-pill';
              protoPill.textContent = pLbl;
              commEl.appendChild(protoPill);
            }
            if (epLbl) {
              const epEl = document.createElement('span');
              epEl.className = 'ds-3d-badge-proof-ep';
              epEl.textContent = epLbl;
              epEl.title = epLbl;
              commEl.appendChild(epEl);
            }
            connRow.appendChild(commEl);
          }

          badgeProofEl.appendChild(connRow);
        }
      } else {
        // Case C — Legacy single-device proofNote (backward-compatible)
        const devLabel = String(proof.deviceName || proof.deviceId || '').trim();
        const brandModel = [proof.brand, proof.model]
          .map((s) => String(s || '').trim())
          .filter(Boolean)
          .join(' ');
        const protoText = String(proof.protocolLabel || proof.protocol || '').trim();
        const endpointText = String(proof.endpoint || '').trim();

        const tooltipParts = [];
        if (roleTitle) {
          tooltipParts.push(roleTitle);
        }
        if (devLabel) {
          tooltipParts.push(`Connected Device: ${devLabel}${brandModel ? ` (${brandModel})` : ''}`);
        }
        if (protoText) {
          tooltipParts.push(`Protocol: ${protoText}`);
        }
        if (endpointText) {
          tooltipParts.push(`Endpoint: ${endpointText}`);
        }
        const proofTooltip = tooltipParts.join(' | ');
        if (proofTooltip) badgeProofEl.title = proofTooltip;

        if (roleTitle) {
          const titleEl = document.createElement('div');
          titleEl.className = 'ds-3d-badge-proof-title';
          titleEl.textContent = roleTitle;
          titleEl.title = roleTitle;
          badgeProofEl.appendChild(titleEl);
        }

        if (devLabel) {
          const devEl = document.createElement('div');
          devEl.className = 'ds-3d-badge-proof-dev';
          devEl.textContent = `🔗 ${devLabel}`;
          if (proofTooltip) devEl.title = proofTooltip;
          badgeProofEl.appendChild(devEl);
        }

        if (protoText || endpointText) {
          const commEl = document.createElement('div');
          commEl.className = 'ds-3d-badge-proof-comm';
          if (protoText) {
            const protoPill = document.createElement('span');
            protoPill.className = 'ds-3d-badge-proto-pill';
            protoPill.textContent = protoText;
            commEl.appendChild(protoPill);
          }
          if (endpointText) {
            const epEl = document.createElement('span');
            epEl.className = 'ds-3d-badge-proof-ep';
            epEl.textContent = endpointText;
            epEl.title = endpointText;
            commEl.appendChild(epEl);
          }
          badgeProofEl.appendChild(commEl);
        }
      }
    }

    const badgeStemEl = document.createElement('span');
    badgeStemEl.className = 'ds-3d-badge-stem';
    badgeStemEl.setAttribute('aria-hidden', 'true');

    badgeEl.appendChild(headRow);
    if (badgeProofEl) badgeEl.appendChild(badgeProofEl);
    badgeEl.appendChild(badgeLinesEl);
    badgeEl.appendChild(badgeMoreEl);
    badgeEl.appendChild(badgeStemEl);

    const badgeProofRowCount = hasConns
      ? Math.min(4, conns.length)
      : (hasProofNote ? 1 : 0);

    return {
      badgeEl,
      badgeQEl,
      badgeMultiDotEl,
      badgeDevCountEl,
      badgeWarnDotEl,
      badgeQualEl,
      badgeValEl,
      badgeProofEl,
      badgeStemEl,
      badgeIsPassive: isPassive,
      badgeMultiConnCount: hasConns ? conns.length : 0,
      badgeProofRowCount,
      badgeHasProofNote: hasProofNote,
      badgeHasProofTitle: Boolean(roleTitle),
      badgeLinesEl,
      badgeMoreEl,
      badgeNameLen: shortLabel.length,
    };
  }

  function rebuildScene3D() {
    if (disposed) return;
    disposeCampusPlatform();
    activeCampusSpec = null;
    activeCampusOffset = { dx: 0, dz: 0 };
    applyThemePalette({ skipCampusRebuild: true });
    clearAllNodes3D();
    const mySeq = rebuildSeq;
    rebuildElevationPlanes();

    const visibleNodes = store.getVisibleNodes();
    countBadge.textContent = `${visibleNodes.length} asset${visibleNodes.length === 1 ? '' : 's'}`;
    updateHeaderDeviceCount();

    const activeZoneId = store.state.activeZoneId || 'main';
    const sceneId = store.state.scene?.id || null;
    const isZonePage = Boolean(activeZoneId && activeZoneId !== 'main');
    const zones = store.getZones?.() || [];
    const zoneByLayerId = new Map();
    const zoneById = new Map();
    for (const z of zones) {
      if (z?.zoneId) zoneById.set(z.zoneId, z);
      if (z?.layerId) zoneByLayerId.set(z.layerId, z);
    }

    // Clear latched 3D zone origin when returning to Main View or loading a different scene
    if (!isZonePage || latchedZoneSceneId3d !== sceneId) {
      latchedZoneOriginId3d = null;
      latchedZoneSceneId3d = sceneId;
      latchedZoneHadNodes3d = false;
      latchedZoneOffset3d = { dx: 0, dz: 0 };
    }

    // Individual Zone Page: latch non-mutating (0, 0, 0) local XZ origin shift per zone so
    // dragging a solo/boundary 3D node never recomputes minX/minZ and rubber-bands back to origin.
    if (isZonePage) {
      if (visibleNodes.length === 0) {
        latchedZoneOriginId3d = activeZoneId;
        latchedZoneHadNodes3d = false;
        latchedZoneOffset3d = { dx: 0, dz: 0 };
        activeZoneOffset3d = { dx: 0, dz: 0 };
      } else {
        if (latchedZoneOriginId3d !== activeZoneId || !latchedZoneHadNodes3d) {
          const projected = projectZoneNodesToLocalOrigin(visibleNodes, []);
          latchedZoneOriginId3d = activeZoneId;
          latchedZoneHadNodes3d = true;
          latchedZoneOffset3d = projected.offset3d
            ? { dx: Number(projected.offset3d.dx) || 0, dz: Number(projected.offset3d.dz) || 0 }
            : { dx: 0, dz: 0 };
        }
        activeZoneOffset3d = { dx: latchedZoneOffset3d.dx, dz: latchedZoneOffset3d.dz };
      }
    } else {
      activeZoneOffset3d = { dx: 0, dz: 0 };
    }

    // Main View: build per-zone THREE.Group campus containers (only applying explicit non-zero mainTransform3d offset)
    if (!isZonePage && zones.length > 0) {
      // Detect whether nodes across different zones already occupy distinct world XZ space (calibrated legacy/v6 layouts)
      // so we never double-displace already spaced scenes while cleanly separating locally-authored zones.
      const zoneCenters = [];
      for (const z of zones) {
        const zNodes = store.getZoneNodes?.(z.zoneId) || [];
        if (zNodes.length === 0) continue;
        let sx = 0, sz = 0;
        for (const zn of zNodes) {
          const p = Array.isArray(zn.transform3d?.position) ? zn.transform3d.position : [0, 0, 0];
          sx += Number(p[0]) || 0;
          sz += Number(p[2]) || 0;
        }
        zoneCenters.push({ zoneId: z.zoneId, cx: sx / zNodes.length, cz: sz / zNodes.length });
      }
      let zonesAlreadySeparated = false;
      if (zoneCenters.length >= 2) {
        let minPairDist = Infinity;
        for (let i = 0; i < zoneCenters.length; i++) {
          for (let j = i + 1; j < zoneCenters.length; j++) {
            const d = Math.hypot(zoneCenters[i].cx - zoneCenters[j].cx, zoneCenters[i].cz - zoneCenters[j].cz);
            if (d < minPairDist) minPairDist = d;
          }
        }
        zonesAlreadySeparated = minPairDist > 6;
      }

      for (const z of zones) {
        const zGroup = new THREE.Group();
        zGroup.name = `zone_campus_${z.zoneId}`;
        zGroup.userData.zoneId = z.zoneId;
        const mt = z.mainTransform3d;
        const hasNonZeroPos = Array.isArray(mt?.position) && mt.position.length === 3
          && (Math.abs(Number(mt.position[0]) || 0) > 0.001
            || Math.abs(Number(mt.position[1]) || 0) > 0.001
            || Math.abs(Number(mt.position[2]) || 0) > 0.001);
        const hasNonZeroRot = Array.isArray(mt?.rotation) && mt.rotation.length === 3
          && mt.rotation.some((v) => Math.abs(Number(v) || 0) > 0.001);
        if (hasNonZeroPos && (!zonesAlreadySeparated || mt?.applyOffset === true)) {
          zGroup.position.set(
            Number(mt.position[0]) || 0,
            Number(mt.position[1]) || 0,
            Number(mt.position[2]) || 0
          );
        }
        if (hasNonZeroRot && (!zonesAlreadySeparated || mt?.applyOffset === true)) {
          zGroup.rotation.set(
            Number(mt.rotation[0]) || 0,
            Number(mt.rotation[1]) || 0,
            Number(mt.rotation[2]) || 0
          );
        }
        nodesGroup.add(zGroup);
        zoneCampusGroups.set(z.zoneId, zGroup);
      }
    }

    const v6SpecsByNodeId = new Map();
    for (const n of visibleNodes) {
      const c = store.getComponent(n.componentId);
      if (resolveAssetUrl(c?.assets?.['3d'])) continue;
      const sp = equipmentSpec(n, c);
      if (sp) v6SpecsByNodeId.set(n.nodeId, sp);
    }
    const campusSpec = resolveCampusSpecForView(visibleNodes, isZonePage, zoneByLayerId, zoneCampusGroups);
    const hadV6 = hasV6ModelsInScene;
    setStudioLighting(v6SpecsByNodeId.size > 0);
    if (hadV6 !== hasV6ModelsInScene) {
      applyThemePalette({ skipCampusRebuild: true });
    }
    mountCampusPlatform(campusSpec, {
      offsetX: isZonePage ? activeZoneOffset3d.dx : 0,
      offsetZ: isZonePage ? activeZoneOffset3d.dz : 0,
    });

    activeSkidKit = v6SpecsByNodeId.size > 0 ? buildSkidKit([...v6SpecsByNodeId.values()]) : null;
    if (activeSkidKit?.base) {
      threeScene.add(activeSkidKit.base);
    }

    for (const node of visibleNodes) {
      const comp = store.getComponent(node.componentId);
      const layer = store.getLayer(node.layerId);
      const root = new THREE.Group();
      root.userData.nodeId = node.nodeId;

      const t3 = node.transform3d || {};
      const pos = Array.isArray(t3.position) && t3.position.length === 3
        ? t3.position
        : pos2dTo3dPosition(node.pos2d, layer?.elevationM ?? 0);
      const rot = Array.isArray(t3.rotation) && t3.rotation.length === 3 ? t3.rotation : [0, 0, 0];
      const scl = Array.isArray(t3.scale) && t3.scale.length === 3 ? t3.scale : [1, 1, 1];

      root.position.set(
        (Number(pos[0]) || 0) + activeZoneOffset3d.dx,
        Number(pos[1]) || 0,
        (Number(pos[2]) || 0) + activeZoneOffset3d.dz
      );
      root.rotation.set(Number(rot[0]) || 0, Number(rot[1]) || 0, Number(rot[2]) || 0);
      root.scale.set(
        Math.max(0.1, Number(scl[0]) || 1),
        Math.max(0.1, Number(scl[1]) || 1),
        Math.max(0.1, Number(scl[2]) || 1)
      );

      // Selection ring
      const isSelected = store.state.selectedNodeId === node.nodeId;
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(0.95, 1.08, 32),
        new THREE.MeshBasicMaterial({
          color: 0x22c3e6,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: isSelected ? 0.9 : 0,
        })
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.02;
      ring.userData.walkIgnore = true;
      root.add(ring);

      const modelWrap = new THREE.Group();
      const url3d = resolveAssetUrl(comp?.assets?.['3d']);
      const v6Spec = !url3d ? v6SpecsByNodeId.get(node.nodeId) || null : null;
      const v6Detailed = v6Spec ? createDetailedEquipment(v6Spec, activeSkidKit) : null;
      if (v6Detailed) {
        v6Finishes.apply(v6Detailed);
      }
      const procMesh = v6Detailed || createProceduralIndustrialMesh(comp, isLightTheme());
      modelWrap.add(procMesh);
      root.add(modelWrap);

      const procBox = new THREE.Box3().setFromObject(procMesh);
      const procSize = new THREE.Vector3();
      procBox.getSize(procSize);

      // CSS2D live telemetry callout badge (safe DOM construction, zero raw innerHTML)
      const badgeParts = createBadgeDom(node, comp, isSelected);
      const labelObj = new CSS2DObject(badgeParts.badgeEl);
      labelObj.position.set(0, v6Detailed ? procBox.max.y + 0.25 : Math.max(1.8, procSize.y + 0.4), 0);
      root.add(labelObj);

      // Attach inside zone campus group on Main View (if matched), else directly under nodesGroup
      const matchedZone = !isZonePage
        ? ((node.zoneId && zoneById.get(node.zoneId)) || (node.layerId && zoneByLayerId.get(node.layerId)) || null)
        : null;
      const parentContainer = (matchedZone && zoneCampusGroups.get(matchedZone.zoneId)) || nodesGroup;
      parentContainer.add(root);
      const entry = {
        nodeId: node.nodeId,
        campusZoneId: matchedZone?.zoneId || null,
        root,
        modelWrap,
        ring,
        ...badgeParts,
        labelObj,
        comp,
        glbUrl: url3d || null,
        v6Model: v6Detailed || null,
        v6Spec: v6Spec || null,
        v6Kind: v6Spec?.kind || '',
        v6MoverRpm: 0,
        rotators: new Map(),
        blinkers: new Map(),
        flowActive: false,
        localBoxSize: procSize.lengthSq() > 0 ? procSize : new THREE.Vector3(1.5, 1.6, 1.2),
        badgeLineCount: 0,
        badgeHasMoreChip: false,
        badgeHasDevPill: false,
        badgeHasWarnDot: false,
        badgeHasQualPill: false,
        badgeCompactValLen: 0,
        _declutterCompact: false,
        _declutterMicro: false,
        _declutterExpanded: false,
        _declutterHidden: false,
        _declutterOffsetY: 0,
      };
      syncNodeDeviceBadge(entry, node);
      nodeEntries.set(node.nodeId, entry);

      // Load real user GLB if component has 3D asset (guarded by monotonic rebuildSeq)
      if (url3d) {
        loadGlbTemplate(url3d).then((tplScene) => {
          if (disposed || mySeq !== rebuildSeq || !tplScene) return;
          const currentEntry = nodeEntries.get(node.nodeId);
          if (!currentEntry || currentEntry !== entry) return;

          const clone = tplScene.clone(true);

          // Preserve real physical GLB proportions! Only gently clamp extreme outliers (<0.25m or >12m)
          const box = new THREE.Box3().setFromObject(clone);
          const size = new THREE.Vector3();
          const center = new THREE.Vector3();
          box.getSize(size);
          box.getCenter(center);
          const maxDim = Math.max(size.x, size.y, size.z, 0.001);
          let normScale = 1.0;
          if (maxDim < 0.25) {
            normScale = 0.45 / maxDim;
          } else if (maxDim > 12.0) {
            normScale = 8.0 / maxDim;
          }
          clone.scale.multiplyScalar(normScale);
          clone.position.set(-center.x * normScale, -box.min.y * normScale, -center.z * normScale);

          // Clone materials ONLY for PART_* meshes so static geometry shares GPU materials & textures!
          clone.traverse((m) => {
            if (m.isMesh) {
              m.castShadow = true;
              m.receiveShadow = true;
              if (m.material && isAnimatedPartSubtree(m, comp)) {
                ensureInstanceMaterial(m);
              }
            }
          });

          while (modelWrap.children.length > 0) {
            disposeObjectTree(modelWrap.children.pop());
          }
          modelWrap.add(clone);
          patchedPartsByNode.delete(node.nodeId);
          patchedPartObjsByNode.delete(node.nodeId);

          // Update bounding size, selection ring radius, and label height to match real GLB dimensions
          const scaledSize = size.clone().multiplyScalar(normScale);
          entry.localBoxSize = scaledSize;
          const footprintRadius = Math.max(0.55, Math.max(scaledSize.x, scaledSize.z) * 0.58);
          ring.scale.set(footprintRadius, footprintRadius, 1);
          labelObj.position.set(0, Math.max(1.1, scaledSize.y + 0.45), 0);
          markDeclutterDirty(false);

          // Re-anchor connected 3D pipes to exact PORT_* anchors on the loaded GLB!
          updateConnectedEdges3D(node.nodeId, { ignoreWaypoints: false });

          const evalState = store.state.evaluatedNodes?.get?.(node.nodeId);
          if (evalState) {
            patchSingleEvaluatedNode3D(node.nodeId, evalState);
          } else {
            patchNode3DFallback(node.nodeId);
          }
          if (walkAdapter?.isWalking?.()) {
            walkAdapter.notifySceneChanged();
          }
        });
      }
    }

    if (activeSkidKit?.base) {
      activeSkidKit.base.visible = skidAligned(activeSkidKit, nodeEntries);
    }
    rebuildEdges3D();
    updateConnect3dUi();
    if (store.state.evaluatedNodes instanceof Map && store.state.evaluatedNodes.size > 0) {
      patchEvaluatedNodes(store.state.evaluatedNodes);
    } else {
      patchLiveTags(store.state.liveValues);
    }
    markDeclutterDirty(true);
    if (host.clientWidth > 4 && host.clientHeight > 4) {
      updateBadgeDeclutter(performance.now());
    } else {
      const selId = store.state.selectedNodeId || null;
      for (const [id, entry] of nodeEntries.entries()) {
        const isSel = id === selId;
        if (labelMode === 'off') {
          applyDeclutterState(entry, !isSel, 0, { micro: !isSel, expanded: isSel, hidden: !isSel });
        } else {
          applyDeclutterState(entry, !isSel, 0, { micro: !isSel, expanded: isSel, hidden: false });
        }
      }
    }
    if (walkAdapter?.isWalking?.()) {
      walkAdapter.notifySceneChanged();
    }
    scheduleRender();
  }

  // ==================== UNIFIED BEHAVIOR ENGINE RENDERER ====================
  function updateBadge3D(entry, evalStateOrBadges, qualityStateArg, hasActiveAlarmArg) {
    const isEvalObj = Boolean(evalStateOrBadges && !Array.isArray(evalStateOrBadges) && typeof evalStateOrBadges === 'object');
    const rawBadges = isEvalObj
      ? (Array.isArray(evalStateOrBadges.canvasBadges)
          ? evalStateOrBadges.canvasBadges
          : Array.isArray(evalStateOrBadges.badges)
            ? evalStateOrBadges.badges
            : [])
      : Array.isArray(evalStateOrBadges)
        ? evalStateOrBadges
        : [];
    const overflowBadgeCount = isEvalObj ? Math.max(0, Number(evalStateOrBadges.overflowBadgeCount) || 0) : 0;
    const hiddenTagCount = isEvalObj ? Math.max(0, Number(evalStateOrBadges.hiddenTagCount) || 0) : 0;
    const totalBoundTagCount = isEvalObj ? Math.max(0, Number(evalStateOrBadges.totalBoundTagCount) || 0) : rawBadges.length;
    const qualityState = qualityStateArg !== undefined ? qualityStateArg : (isEvalObj ? evalStateOrBadges.qualityState : 'GOOD');
    const hasActiveAlarm = hasActiveAlarmArg !== undefined
      ? Boolean(hasActiveAlarmArg)
      : Boolean(isEvalObj && Array.isArray(evalStateOrBadges.activeAlarms) && evalStateOrBadges.activeAlarms.length > 0);

    // Render ONLY the single most important telemetry tag on top of the 3D component;
    // never expand multi-tag stacks or show "+N tags" count chips on the 3D header.
    const primaryBadge = selectPrimaryComponentBadge(evalStateOrBadges);
    const shownBadges = primaryBadge ? [primaryBadge] : [];

    const q = String(qualityState || 'GOOD').toUpperCase();
    const isBad = q === 'BAD';
    const isStale = q === 'STALE';
    const hasQualPill = isBad || isStale;

    entry.badgeEl.classList.toggle('alarm', hasActiveAlarm);
    entry.badgeEl.classList.toggle('quality-BAD', isBad);
    entry.badgeEl.classList.toggle('quality-STALE', isStale);

    if (hasQualPill) {
      const color = isBad ? '#a855f7' : '#f59e0b';
      entry.badgeEl.style.borderColor = color;
      entry.badgeQualEl.style.display = 'none';
      entry.badgeQualEl.textContent = '';
      entry.badgeQEl.className = `ds-3d-badge-q ${isBad ? 'BAD' : 'STALE'}`;
    } else {
      entry.badgeEl.style.borderColor = '';
      entry.badgeQualEl.style.display = 'none';
      entry.badgeQualEl.textContent = '';
      entry.badgeQEl.className = shownBadges.length > 0 || totalBoundTagCount > 0
        ? 'ds-3d-badge-q GOOD'
        : (entry.badgeIsPassive ? 'ds-3d-badge-q PASSIVE' : 'ds-3d-badge-q');
    }

    syncNodeDeviceBadge(entry);

    const applyBadgeValQuality = (el, quality, fallbackColor) => {
      const qUp = String(quality || 'GOOD').toUpperCase();
      const isQBad = qUp === 'BAD';
      const isQStale = qUp === 'STALE';
      el.classList.toggle('ds-3d-val--bad', isQBad);
      el.classList.toggle('ds-3d-val--stale', isQStale);
      el.style.color = isQBad || isQStale ? '' : (fallbackColor || '');
    };

    entry.badgeLinesEl.replaceChildren();
    entry.badgeLinesEl.style.display = 'none';
    entry.badgeEl.classList.remove('ds-3d-badge--multi');

    let compactValText = '';
    if (!primaryBadge) {
      entry.badgeValEl.textContent = '';
      applyBadgeValQuality(entry.badgeValEl, 'GOOD', '');
    } else {
      compactValText = formatPrimaryBadgeText(primaryBadge, { includeLabel: true, maxLabelChars: 8 });
      entry.badgeValEl.textContent = compactValText;
      applyBadgeValQuality(entry.badgeValEl, primaryBadge.quality, primaryBadge.color || '');
    }

    const hasMoreChip = false;
    if (entry.badgeMoreEl) {
      entry.badgeMoreEl.textContent = '';
      entry.badgeMoreEl.title = '';
      entry.badgeMoreEl.style.display = 'none';
    }

    const nextLineCount = 0;
    const nextCompactValLen = compactValText.length;
    if (
      entry.badgeLineCount !== nextLineCount ||
      entry.badgeHasMoreChip !== hasMoreChip ||
      entry.badgeHasQualPill !== hasQualPill ||
      Math.abs((entry.badgeCompactValLen || 0) - nextCompactValLen) >= 4
    ) {
      entry.badgeLineCount = nextLineCount;
      entry.badgeHasMoreChip = hasMoreChip;
      entry.badgeHasQualPill = hasQualPill;
      entry.badgeCompactValLen = nextCompactValLen;
      markDeclutterDirty(false);
    }
  }

  function resetPartToBase3D(entry, partKey, prevObj = null) {
    const key = partKey || '__node__';
    entry.rotators.delete(key);
    entry.blinkers.delete(key);
    if (!partKey || partKey === '__node__' || partKey === 'rotor') {
      entry.v6MoverRpm = 0;
    }
    const partObj =
      prevObj ||
      (partKey && partKey !== '__node__' ? find3dPart(entry.modelWrap, partKey, entry.comp) : null) ||
      find3dPart(entry.modelWrap, 'casing', entry.comp) ||
      entry.modelWrap;
    if (!partObj) return;
    if (partObj.userData?._basePosition) partObj.position.copy(partObj.userData._basePosition);
    if (partObj.userData?._baseRotation) partObj.rotation.copy(partObj.userData._baseRotation);
    if (partObj.userData?._baseScale) partObj.scale.copy(partObj.userData._baseScale);
    partObj.visible = true;
    restoreBaseMaterial(partObj);
  }

  function applyPartPatch3D(entry, partKey, patch) {
    if (!patch || typeof patch !== 'object') return { flowActive: false, partObj: null };
    const hasAlarmBlink = patch.alarmBlink != null && (patch.alarmBlink.active === true || patch.alarmBlink.severity != null);
    const fallbackPartName = patch.rotateRpm
      ? 'rotor'
      : patch.liquidFill
        ? 'liquid'
        : hasAlarmBlink
          ? 'status_led'
          : 'casing';
    const partObj =
      (partKey && partKey !== '__node__' ? find3dPart(entry.modelWrap, partKey, entry.comp) : null) ||
      find3dPart(entry.modelWrap, fallbackPartName, entry.comp) ||
      entry.modelWrap;
    if (!partObj) return { flowActive: Boolean(patch.flowAnimate?.active), partObj: null };

    cacheBasePartTransform(partObj);

    // 1. Visibility toggle (restore visible if not explicitly hidden)
    if (patch.visible !== undefined) {
      partObj.visible = patch.visible !== false;
    } else if (!partObj.visible) {
      partObj.visible = true;
    }

    // 2. Color state (on V6 fallback modelWrap, preserve part_status_led & CanvasTexture LCD/tag plates)
    if (patch.color) {
      const ei = patch.emissiveIntensity !== undefined ? Number(patch.emissiveIntensity) : 0.25;
      const skipLedAndCanvas = Boolean(entry.v6Model && partObj === entry.modelWrap);
      applyMaterialColor(partObj, patch.color, ei, { skipLedAndCanvas });
    }

    // 3. Alarm blink (defense-in-depth: only apply when alarmBlink is explicitly active or explicitly cleared with severity)
    if (hasAlarmBlink) {
      if (patch.alarmBlink.active === true) {
        entry.blinkers.set(partKey || '__node__', {
          obj: partObj,
          color: new THREE.Color(patch.alarmBlink.color || '#ef4444'),
          rateHz: Number(patch.alarmBlink.rateHz) || 2,
        });
      } else {
        entry.blinkers.delete(partKey || '__node__');
        if (patch.color) {
          applyMaterialColor(partObj, patch.color, patch.emissiveIntensity ?? 0.2);
        } else if (patch.alarmBlink.fallbackColor) {
          applyMaterialColor(partObj, patch.alarmBlink.fallbackColor, 0);
        } else {
          restoreBaseMaterial(partObj);
        }
      }
    }

    // 4. Liquid fill (bottom-anchored Y scale, or V6 vessel sight-glass move hook; never squash whole modelWrap)
    if (patch.liquidFill) {
      const explicitLiquid = find3dPart(entry.modelWrap, 'liquid', entry.comp);
      if (explicitLiquid) {
        applyLiquidFill3D(explicitLiquid, patch.liquidFill);
      } else if (V6_VESSEL_KINDS.has(entry.v6Kind) && typeof entry.v6Model?.userData?.move === 'function') {
        const ratio = Math.max(0, Math.min(1, Number(patch.liquidFill.ratio) || 0));
        entry.v6Model.userData.move(1, 0, ratio);
      } else if (!entry.v6Model && partObj !== entry.modelWrap) {
        applyLiquidFill3D(partObj, patch.liquidFill);
      }
    }

    // 5. Translate (offset from cached _basePosition along axis)
    if (patch.translate) {
      const axis = String(patch.translate.axis || 'y').toLowerCase();
      const offset = Number(patch.translate.offset) || 0;
      const basePos = partObj.userData._basePosition;
      partObj.position.copy(basePos);
      if (axis === 'x' || axis === 'y' || axis === 'z') {
        partObj.position[axis] = basePos[axis] + offset;
      }
    }

    // 6. Scale (from cached _baseScale)
    if (patch.scale && !patch.liquidFill) {
      const axis = String(patch.scale.axis || 'all').toLowerCase();
      const factor = Math.max(0.05, Math.min(5, Number(patch.scale.factor) || 1));
      const baseScale = partObj.userData._baseScale;
      partObj.scale.copy(baseScale);
      if (axis === 'all') {
        partObj.scale.multiplyScalar(factor);
      } else if (axis === 'x' || axis === 'y' || axis === 'z') {
        partObj.scale[axis] = baseScale[axis] * factor;
      }
    }

    // 7. Rotate angle (exact Euler angle from _baseRotation)
    if (patch.rotateAngle) {
      const axis = String(patch.rotateAngle.axis || 'z').toLowerCase();
      const rad = ((Number(patch.rotateAngle.angleDeg) || 0) * Math.PI) / 180;
      const baseRot = partObj.userData._baseRotation;
      partObj.rotation.copy(baseRot);
      if (axis === 'x' || axis === 'y' || axis === 'z') {
        partObj.rotation[axis] = baseRot[axis] + rad;
      }
    }

    // 8. Continuous rotate_rpm (explicit rotor part, or V6 mover hook; never tumble whole modelWrap)
    if (patch.rotateRpm) {
      const rpm = Number(patch.rotateRpm.rpm) || 0;
      const explicitRotor =
        (partKey && partKey !== '__node__' ? find3dPart(entry.modelWrap, partKey, entry.comp) : null) ||
        find3dPart(entry.modelWrap, 'rotor', entry.comp);
      if (explicitRotor) {
        if (Math.abs(rpm) > 0.01) {
          const axis = defaultRotationAxisForComponent(entry.comp, patch.rotateRpm.axis, explicitRotor);
          entry.rotators.set(partKey || '__node__', {
            obj: explicitRotor,
            axis,
            rpm: Math.sign(rpm) * Math.min(360, Math.max(20, Math.abs(rpm))),
          });
        } else {
          entry.rotators.delete(partKey || '__node__');
        }
      }
      const isFanOrAhu = entry.v6Kind === 'fan' || entry.v6Kind === 'ahu';
      if ((!explicitRotor || !isFanOrAhu) && V6_MOVER_KINDS.has(entry.v6Kind) && typeof entry.v6Model?.userData?.move === 'function') {
        entry.v6MoverRpm = Math.abs(rpm) > 0.01 ? rpm : 0;
      }
    }

    return { flowActive: Boolean(patch.flowAnimate?.active), partObj };
  }

  function patchSingleEvaluatedNode3D(nodeId, evalState) {
    const entry = nodeEntries.get(nodeId);
    if (!entry || !evalState) return;

    // Clear previous active rotators/blinkers; restore previously blinking objects cleanly first
    for (const bl of entry.blinkers.values()) {
      restoreBaseMaterial(bl.obj);
    }
    entry.rotators.clear();
    entry.blinkers.clear();
    entry.v6MoverRpm = 0;

    const prevPatchedParts = patchedPartsByNode.get(nodeId);
    const prevPartObjs = patchedPartObjsByNode.get(nodeId);
    const nextPatchedParts = new Set();
    const nextPartObjs = new Map();

    let flowActive = false;
    const ns = evalState.nodeStyle || {};
    const hasNodeAlarmBlink = ns.alarmBlink != null && (ns.alarmBlink.active === true || ns.alarmBlink.severity != null);
    if (
      ns.color ||
      hasNodeAlarmBlink ||
      ns.liquidFill ||
      ns.rotateRpm ||
      ns.rotateAngle ||
      ns.translate ||
      ns.scale ||
      ns.flowAnimate ||
      ns.visible === false
    ) {
      nextPatchedParts.add('__node__');
      const res = applyPartPatch3D(entry, '__node__', ns);
      if (res.partObj) nextPartObjs.set('__node__', res.partObj);
      if (res.flowActive) flowActive = true;
    }

    for (const [partKey, patch] of Object.entries(evalState.partPatches || {})) {
      nextPatchedParts.add(partKey);
      const res = applyPartPatch3D(entry, partKey, patch);
      if (res.partObj) nextPartObjs.set(partKey, res.partObj);
      if (res.flowActive) flowActive = true;
    }

    // Restore base transform, visibility & material for any previously-patched part absent from this tick
    if (prevPatchedParts && prevPatchedParts.size > 0) {
      for (const oldPartKey of prevPatchedParts) {
        if (!nextPatchedParts.has(oldPartKey)) {
          resetPartToBase3D(entry, oldPartKey, prevPartObjs?.get(oldPartKey) || null);
        }
      }
    }
    if (nextPatchedParts.size > 0) {
      patchedPartsByNode.set(nodeId, nextPatchedParts);
      patchedPartObjsByNode.set(nodeId, nextPartObjs);
    } else {
      patchedPartsByNode.delete(nodeId);
      patchedPartObjsByNode.delete(nodeId);
    }

    entry.flowActive = flowActive;
    const hasActiveAlarm = Array.isArray(evalState.activeAlarms) && evalState.activeAlarms.length > 0;
    updateBadge3D(entry, evalState, evalState.qualityState, hasActiveAlarm);
  }

  function patchEvaluatedNodes(evaluatedMap) {
    if (disposed || !evaluatedMap) return;
    const iter = evaluatedMap instanceof Map
      ? evaluatedMap.entries()
      : Object.entries(evaluatedMap);
    for (const [nodeId, evalState] of iter) {
      patchSingleEvaluatedNode3D(nodeId, evalState);
    }
    syncEdgeFlowStates();
  }

  // Fallback direct binding patcher if evaluatedNodes isn't populated yet
  function patchNode3DFallback(nodeId) {
    const entry = nodeEntries.get(nodeId);
    if (!entry) return;
    const bindings = store.getNodeBindings(nodeId);
    for (const bl of entry.blinkers.values()) {
      restoreBaseMaterial(bl.obj);
    }
    entry.rotators.clear();
    entry.blinkers.clear();
    entry.v6MoverRpm = 0;

    const badges = [];
    const boundTagKeys = new Set();
    let alarmActive = false;
    let worstQual = 'GOOD';

    for (const b of bindings) {
      if (b.tagKey) boundTagKeys.add(b.tagKey);
      const live = store.state.liveValues.get(b.tagKey);
      if (!live) continue;
      const qual = String(live.quality || 'DISCONNECTED').toUpperCase();
      if (qual === 'BAD') worstQual = 'BAD';
      else if ((qual === 'STALE' || qual === 'UNCERTAIN') && worstQual !== 'BAD') worstQual = 'STALE';

      if (b.behaviorType === 'value_badge' || (badges.length === 0 && b.behaviorType !== 'write_command')) {
        badges.push({
          tagKey: b.tagKey,
          label: b.config?.label || b.roleKey || b.tagKey,
          formatted: formatTelemetryValue(live),
          quality: qual,
          pinToCanvas: Boolean(b.config?.pinToCanvas === true),
        });
      }

      const explicitPart =
        find3dPart(entry.modelWrap, b.partKey, entry.comp) ||
        find3dPart(
          entry.modelWrap,
          b.behaviorType === 'rotate_rpm'
            ? 'rotor'
            : b.behaviorType === 'liquid_fill'
              ? 'liquid'
              : b.behaviorType === 'alarm_blink'
                ? 'status_led'
                : 'casing',
          entry.comp
        );
      const partObj = explicitPart || (b.behaviorType === 'color_state' || b.behaviorType === 'visibility_toggle' ? entry.modelWrap : null);

      switch (b.behaviorType) {
        case 'rotate_rpm': {
          const val = typeof live.value === 'boolean' ? (live.value ? 60 : 0) : (Number(live.value) || 0);
          if (explicitPart && Math.abs(val) > 0.01) {
            entry.rotators.set(b.bindingId, {
              obj: explicitPart,
              axis: defaultRotationAxisForComponent(entry.comp, b.config?.axis, explicitPart),
              rpm: Math.sign(val) * Math.min(360, Math.max(25, Math.abs(val))),
            });
          }
          const isFanOrAhu = entry.v6Kind === 'fan' || entry.v6Kind === 'ahu';
          if ((!explicitPart || !isFanOrAhu) && V6_MOVER_KINDS.has(entry.v6Kind) && typeof entry.v6Model?.userData?.move === 'function') {
            entry.v6MoverRpm = Math.abs(val) > 0.01 ? val : 0;
          }
          break;
        }
        case 'liquid_fill': {
          const min = Number(b.config?.min ?? 0);
          const max = Number(b.config?.max ?? 100);
          const ratio = Math.max(0.02, Math.min(1, ((Number(live.value) || 0) - min) / Math.max(0.001, max - min)));
          if (explicitPart) {
            applyLiquidFill3D(explicitPart, { ratio, color: b.config?.color || null, quality: qual });
          } else if (V6_VESSEL_KINDS.has(entry.v6Kind) && typeof entry.v6Model?.userData?.move === 'function') {
            entry.v6Model.userData.move(1, 0, ratio);
          }
          break;
        }
        case 'color_state': {
          if (!partObj) break;
          const active = isTagTruthy(live.value);
          const hex = qual === 'BAD'
            ? '#a855f7'
            : active
              ? (b.config?.onColor || '#10B981')
              : (b.config?.offColor || '#64748B');
          const skipLedAndCanvas = Boolean(entry.v6Model && partObj === entry.modelWrap);
          applyMaterialColor(partObj, hex, active ? 0.35 : 0, { skipLedAndCanvas });
          break;
        }
        case 'alarm_blink': {
          if (!partObj) break;
          if (isTagTruthy(live.value)) {
            alarmActive = true;
            entry.blinkers.set(b.bindingId, {
              obj: partObj,
              color: new THREE.Color(b.config?.color || '#ef4444'),
              rateHz: Number(b.config?.rateHz) || 2,
            });
          } else {
            restoreBaseMaterial(partObj, b.config?.fallbackColor || null);
          }
          break;
        }
        case 'visibility_toggle': {
          if (partObj) partObj.visible = isTagTruthy(live.value);
          break;
        }
        default:
          break;
      }
    }

    const prioritized = [...badges].sort((a, b) => (a.pinToCanvas === b.pinToCanvas ? 0 : a.pinToCanvas ? -1 : 1));
    const canvasBadges = prioritized.slice(0, MAX_CANVAS_BADGES);
    const overflowBadgeCount = Math.max(0, prioritized.length - canvasBadges.length);
    const totalBoundTagCount = boundTagKeys.size;
    updateBadge3D(
      entry,
      {
        badges: canvasBadges,
        canvasBadges,
        overflowBadgeCount,
        hiddenTagCount: Math.max(overflowBadgeCount, Math.max(0, totalBoundTagCount - canvasBadges.length)),
        totalBoundTagCount,
      },
      worstQual,
      alarmActive
    );
  }

  function patchLiveTags(dirtyMap) {
    if (disposed || !store.state.scene) return;
    const dirtyKeys = dirtyMap instanceof Map ? new Set(dirtyMap.keys()) : null;
    const evaluatedMap = store.state.evaluatedNodes;
    const touched = new Set();
    for (const b of store.state.scene.bindings || []) {
      if (!dirtyKeys || dirtyKeys.has(b.tagKey)) {
        if (!evaluatedMap || !evaluatedMap.has(b.nodeId)) {
          touched.add(b.nodeId);
        }
      }
    }
    for (const nodeId of touched) {
      patchNode3DFallback(nodeId);
    }
    syncEdgeFlowStates();
  }

  function framePlant(opts = {}) {
    if (opts && opts.resetZoneOrigin === true && store.state.activeZoneId && store.state.activeZoneId !== 'main') {
      latchedZoneOriginId3d = null;
      latchedZoneHadNodes3d = false;
      rebuildScene3D();
    }
    if (walkAdapter?.isWalking?.()) {
      walkAdapter.exitWalk(false);
    }
    if (nodeEntries.size === 0) {
      camera.position.set(12, 10, 14);
      controls.target.set(0, 1, 0);
      controls.update();
      return;
    }
    const box = new THREE.Box3();
    for (const e of nodeEntries.values()) {
      box.expandByObject(e.root);
    }
    if (activeSkidKit?.base?.visible) {
      box.expandByObject(activeSkidKit.base);
    }
    const center = new THREE.Vector3();
    const size = new THREE.Vector3();
    box.getCenter(center);
    box.getSize(size);
    const radius = Math.max(size.length() * 0.65, 5);
    const span = Math.max(size.length() * 0.72, 6);
    controls.target.copy(center);
    if (activeSkidKit?.base?.visible || hasV6ModelsInScene) {
      const dir = new THREE.Vector3(...(activeSkidKit?.base?.visible ? [-0.24, 0.315, 1] : [0.62, 0.63, 1])).normalize();
      const up = new THREE.Vector3(0, 1, 0);
      const right = new THREE.Vector3().crossVectors(up, dir).normalize();
      const camUp = new THREE.Vector3().crossVectors(dir, right).normalize();
      const aspect = Math.max(0.4, (host.clientWidth || 16) / Math.max(1, host.clientHeight || 9));
      const tanHalfV = Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));
      const tanHalfH = tanHalfV * aspect;
      let dist = Math.max(radius * 1.15, 5);
      const corners = [
        [box.min.x, box.min.y, box.min.z], [box.min.x, box.min.y, box.max.z],
        [box.min.x, box.max.y, box.min.z], [box.min.x, box.max.y, box.max.z],
        [box.max.x, box.min.y, box.min.z], [box.max.x, box.min.y, box.max.z],
        [box.max.x, box.max.y, box.min.z], [box.max.x, box.max.y, box.max.z],
      ];
      for (const [cx, cy, cz] of corners) {
        const rel = new THREE.Vector3(cx - center.x, cy - center.y, cz - center.z);
        const depth = rel.dot(dir);
        const needH = Math.abs(rel.dot(right)) / tanHalfH;
        const needV = Math.abs(rel.dot(camUp)) / tanHalfV;
        dist = Math.max(dist, depth + Math.max(needH, needV) * 1.07);
      }
      camera.position.copy(center).addScaledVector(dir, dist);
    } else {
      camera.position.set(center.x + radius * 0.95, Math.max(4, center.y + radius * 0.75), center.z + radius * 0.95);
    }
    aimShadows(center, span);
    controls.update();
    markDeclutterDirty(true);
  }

  // ==================== GIZMO & RAYCAST INTERACTIONS ====================
  function readTransform3dFromRoot(root, snapPos = false) {
    const step3d = store.state.scene?.gridConfig?.size3d || 0.5;
    const visX = snapPos ? snapVal(root.position.x, step3d, store.state.snapToGrid) : Math.round(root.position.x * 100) / 100;
    const visY = Math.max(0, Math.round(root.position.y * 100) / 100);
    const visZ = snapPos ? snapVal(root.position.z, step3d, store.state.snapToGrid) : Math.round(root.position.z * 100) / 100;
    // Invert individual-zone (0, 0, 0) local projection offset so persisted coordinates stay exact
    const pos = [
      Math.round((visX - activeZoneOffset3d.dx) * 100) / 100,
      visY,
      Math.round((visZ - activeZoneOffset3d.dz) * 100) / 100,
    ];
    const rot = [
      Math.round(root.rotation.x * 1000) / 1000,
      Math.round(root.rotation.y * 1000) / 1000,
      Math.round(root.rotation.z * 1000) / 1000,
    ];
    const scale = [
      Math.max(0.1, Math.round(root.scale.x * 100) / 100),
      Math.max(0.1, Math.round(root.scale.y * 100) / 100),
      Math.max(0.1, Math.round(root.scale.z * 100) / 100),
    ];
    return { position: pos, rotation: rot, scale };
  }

  transformControls.addEventListener('dragging-changed', (ev) => {
    controls.enabled = !ev.value && !walkAdapter?.isWalking?.();
    gizmoDragging = ev.value;
    const selId = store.state.selectedNodeId;
    const node = selId ? store.getNode(selId) : null;
    const entry = selId ? nodeEntries.get(selId) : null;
    if (!node || !entry) return;

    if (ev.value) {
      gizmoOrigState = {
        pos2d: JSON.parse(JSON.stringify(node.pos2d || { x: 0, y: 0, width: 120, height: 90, rotation: 0 })),
        transform3d: JSON.parse(JSON.stringify(node.transform3d || { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] })),
      };
    } else if (gizmoOrigState) {
      const nextTransform3d = readTransform3dFromRoot(entry.root, true);
      entry.root.position.set(
        nextTransform3d.position[0] + activeZoneOffset3d.dx,
        nextTransform3d.position[1],
        nextTransform3d.position[2] + activeZoneOffset3d.dz
      );

      const nextPos2d = store.state.autoSync2d3d !== false
        ? (typeof sync3dTo2d === 'function'
            ? sync3dTo2d(nextTransform3d, gizmoOrigState.pos2d, entry.comp)
            : {
                ...gizmoOrigState.pos2d,
                ...pos3dTo2dOrigin(nextTransform3d.position, gizmoOrigState.pos2d.width, gizmoOrigState.pos2d.height),
              })
        : gizmoOrigState.pos2d;

      const orig = gizmoOrigState;
      gizmoOrigState = null;

      updateConnectedEdges3D(selId, { ignoreWaypoints: true });
    syncSkidVisibility();
    markDeclutterDirty(false);
      actions.moveNode(selId, orig, { pos2d: nextPos2d, transform3d: nextTransform3d });
    }
  });

  transformControls.addEventListener('objectChange', () => {
    if (!gizmoDragging || !gizmoOrigState) return;
    const selId = store.state.selectedNodeId;
    const entry = selId ? nodeEntries.get(selId) : null;
    if (!entry) return;

    updateConnectedEdges3D(selId, { ignoreWaypoints: true });
    syncSkidVisibility();
    markDeclutterDirty(false);

    const draftTransform3d = readTransform3dFromRoot(entry.root, false);
    const draftPos2d = store.state.autoSync2d3d !== false && typeof sync3dTo2d === 'function'
      ? sync3dTo2d(draftTransform3d, gizmoOrigState.pos2d, entry.comp)
      : gizmoOrigState.pos2d;

    store.emitNodePreviewTransform?.({
      nodeId: selId,
      source: '3d',
      pos2d: draftPos2d,
      transform3d: draftTransform3d,
    });
  });

  function handleConnect3dNodeClick(clickedNodeId) {
    if (!connect3dSourceNodeId) {
      connect3dSourceNodeId = clickedNodeId;
      updateConnect3dUi();
      return;
    }
    if (connect3dSourceNodeId === clickedNodeId) {
      connect3dSourceNodeId = null;
      updateConnect3dUi();
      return;
    }
    const fromNode = store.getNode(connect3dSourceNodeId);
    const toNode = store.getNode(clickedNodeId);
    const fromComp = fromNode ? store.getComponent(fromNode.componentId) : null;
    const toComp = toNode ? store.getComponent(toNode.componentId) : null;
    const best = pickBestCompatiblePorts(fromComp, toComp);
    const fromId = connect3dSourceNodeId;
    connect3dSourceNodeId = null;
    updateConnect3dUi();
    actions.addEdge({
      fromNodeId: fromId,
      fromPortKey: best.fromPortKey,
      toNodeId: clickedNodeId,
      toPortKey: best.toPortKey,
      medium: best.medium,
    });
  }

  function setHoveredMeshNode(nextId) {
    if (hoveredMeshNodeId === nextId) return;
    if (hoveredMeshNodeId) {
      const prevEntry = nodeEntries.get(hoveredMeshNodeId);
      if (prevEntry && hoveredBadgeNodeId !== hoveredMeshNodeId) {
        prevEntry.badgeEl.classList.remove('ds-3d-badge--hovered');
      }
    }
    hoveredMeshNodeId = nextId;
    if (nextId) {
      const nextEntry = nodeEntries.get(nextId);
      if (nextEntry) {
        nextEntry.badgeEl.classList.add('ds-3d-badge--hovered');
      }
    }
    markDeclutterDirty(true);
    scheduleRender();
  }

  function onPointerMove(ev) {
    if (disposed || gizmoDragging || walkAdapter?.isWalking?.() || ev.buttons !== 0 || nodeEntries.size === 0) return;
    const now = performance.now();
    if (now - lastHoverRayMs < 55) return;
    lastHoverRayMs = now;

    const rect = renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);

    const hits = raycaster.intersectObjects(nodesGroup.children, true);
    let hitNodeId = null;
    if (hits.length > 0) {
      let obj = hits[0].object;
      while (obj && !obj.userData?.nodeId) {
        obj = obj.parent;
      }
      hitNodeId = obj?.userData?.nodeId || null;
    }
    setHoveredMeshNode(hitNodeId);
  }

  function onHostPointerLeave() {
    if (hoveredBadgeNodeId) {
      const prevEntry = nodeEntries.get(hoveredBadgeNodeId);
      prevEntry?.badgeEl?.classList.remove('ds-3d-badge--hovered');
      hoveredBadgeNodeId = null;
      markDeclutterDirty(true);
      scheduleRender();
    }
    setHoveredMeshNode(null);
  }

  function onPointerDown(ev) {
    if (ev.button !== 0 || walkAdapter?.isWalking?.()) return;
    pointerDownPos = { x: ev.clientX, y: ev.clientY };
  }

  function onPointerUp(ev) {
    if (ev.button !== 0 || !pointerDownPos || gizmoDragging || walkAdapter?.isWalking?.()) return;
    const dist = Math.hypot(ev.clientX - pointerDownPos.x, ev.clientY - pointerDownPos.y);
    pointerDownPos = null;
    if (dist > 6) return;

    const rect = renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);

    const hits = raycaster.intersectObjects(nodesGroup.children, true);
    if (hits.length > 0) {
      let obj = hits[0].object;
      while (obj && !obj.userData?.nodeId) {
        obj = obj.parent;
      }
      const clickedNodeId = obj?.userData?.nodeId;
      if (clickedNodeId) {
        // 3D-Only Connect Pipe mode
        if (isConnectMode3d() && store.state.studioMode !== 'live') {
          handleConnect3dNodeClick(clickedNodeId);
          return;
        }

        store.setSelection({
          nodeId: clickedNodeId,
          tab: store.state.studioMode === 'live' ? 'faceplate' : undefined,
        });
        return;
      }
    }

    const edgeHits = raycaster.intersectObjects(edgesGroup.children, true);
    if (edgeHits.length > 0) {
      let eo = edgeHits[0].object;
      while (eo && !eo.userData?.edgeId) eo = eo.parent;
      if (eo?.userData?.edgeId) {
        store.setSelection({ edgeId: eo.userData.edgeId });
        return;
      }
    }

    if (isConnectMode3d()) {
      connect3dSourceNodeId = null;
      updateConnect3dUi();
      return;
    }

    store.setSelection({ nodeId: null, edgeId: null });
  }

  // Drag-and-drop from Component Library directly onto 3D floor (with raycast miss fallback!)
  function onDragOver(ev) {
    if (store.state.studioMode === 'live' || walkAdapter?.isWalking?.()) return;
    ev.preventDefault();
    ev.dataTransfer.dropEffect = 'copy';
  }

  function onDrop(ev) {
    ev.preventDefault();
    if (store.state.studioMode === 'live' || walkAdapter?.isWalking?.()) return;
    const compId = ev.dataTransfer.getData('application/x-ds-component') || ev.dataTransfer.getData('text/plain');
    if (!compId) return;
    const comp = store.getComponent(compId);
    const rect = renderer.domElement.getBoundingClientRect();
    pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);

    const activeZone = store.getActiveZone?.() || null;
    const targetLayerId = activeZone?.layerId
      || (store.state.activeLayerId !== 'all' ? store.state.activeLayerId : null);
    const activeLayer = store.getLayer(targetLayerId);
    const elev = Number(activeLayer?.elevationM) || 0;
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -elev);
    const hitPt = new THREE.Vector3();
    const hit = raycaster.ray.intersectPlane(plane, hitPt);
    if (!hit) {
      // Ray missed ground plane (e.g. aimed above horizon) -> project safely onto camera target ground point
      hitPt.set(controls.target.x, elev, controls.target.z);
    }

    // On Main View, if the target layer maps to a displaced zone campus container, convert world
    // hitPt into that zone's local coordinate frame so the newly dropped 3D asset lands right under the cursor.
    let campusDx = 0;
    let campusDz = 0;
    const isMainView = !store.state.activeZoneId || store.state.activeZoneId === 'main';
    if (isMainView && activeLayer?.id) {
      const zones = store.getZones?.() || [];
      const targetZone = zones.find((z) => z?.layerId === activeLayer.id) || null;
      const zGroup = targetZone?.zoneId ? zoneCampusGroups.get(targetZone.zoneId) : null;
      if (zGroup?.position) {
        const cx = Number(zGroup.position.x) || 0;
        const cz = Number(zGroup.position.z) || 0;
        if (Math.abs(cx) > 0.001 || Math.abs(cz) > 0.001) {
          campusDx = cx;
          campusDz = cz;
        }
      }
    }

    const step3d = store.state.scene?.gridConfig?.size3d || 0.5;
    const visX = snapVal(hitPt.x - campusDx, step3d, store.state.snapToGrid);
    const visZ = snapVal(hitPt.z - campusDz, step3d, store.state.snapToGrid);
    const pos3d = [
      Math.round((visX - activeZoneOffset3d.dx) * 100) / 100,
      elev,
      Math.round((visZ - activeZoneOffset3d.dz) * 100) / 100,
    ];
    const w = Number(comp?.defaultWidth) || 120;
    const h = Number(comp?.defaultHeight) || 90;
    const transform3d = { position: pos3d, rotation: [0, 0, 0], scale: [1, 1, 1] };
    const pos2d = typeof sync3dTo2d === 'function'
      ? sync3dTo2d(transform3d, { x: 0, y: 0, width: w, height: h, rotation: 0 }, comp)
      : { ...pos3dTo2dOrigin(pos3d, w, h), width: w, height: h, rotation: 0 };

    actions.addNode({
      componentId: comp?.id || compId,
      layerId: activeLayer?.id || null,
      label: comp?.name || 'Equipment',
      pos2d,
      transform3d,
    });
  }

  function onKeyDown(ev) {
    if (ev.key === 'Escape' && isConnectMode3d()) {
      setConnectMode3d(false);
    }
  }

  // ==================== CAMERA-DISTANCE LOD & 2D OVERLAP DECLUTTERING ====================
  const PROOF_MODE_MAX_DIST = 26;
  const PROOF_MODE_MAX_EXPANDED = 14;
  const MICRO_DECLUTTER_OFFSETS = [-14, 14, -24, 24];

  function applyDeclutterState(entry, compact, offsetY, { micro = false, expanded = false, hidden = false } = {}) {
    if (entry._declutterCompact !== compact) {
      entry._declutterCompact = compact;
      entry.badgeEl.classList.toggle('ds-3d-badge--compact', compact);
    }
    if (entry._declutterMicro !== micro) {
      entry._declutterMicro = micro;
      entry.badgeEl.classList.toggle('ds-3d-badge--micro', micro);
    }
    if (entry._declutterExpanded !== expanded) {
      entry._declutterExpanded = expanded;
      entry.badgeEl.classList.toggle('ds-3d-badge--expanded', expanded);
    }
    if (entry._declutterHidden !== hidden) {
      entry._declutterHidden = hidden;
      entry.badgeEl.classList.toggle('ds-3d-badge--hidden', hidden);
    }
    if (entry._declutterOffsetY !== offsetY) {
      entry._declutterOffsetY = offsetY;
      if (offsetY === 0) {
        entry.badgeEl.style.removeProperty('--ds-declutter-y');
      } else {
        entry.badgeEl.style.setProperty('--ds-declutter-y', `${offsetY}px`);
      }
    }
  }

  function updateBadgeDeclutter(now = performance.now()) {
    const viewW = host.clientWidth;
    const viewH = host.clientHeight;
    lastDeclutterCamPos.copy(camera.position);
    lastDeclutterCamQuat.copy(camera.quaternion);
    lastDeclutterW = viewW;
    lastDeclutterH = viewH;
    lastDeclutterMs = now;
    declutterDirty = false;
    declutterImmediate = false;

    if (viewW <= 4 || viewH <= 4 || nodeEntries.size === 0) return;

    const selectedId = store.state.selectedNodeId || null;
    const hoveredId = hoveredBadgeNodeId || hoveredMeshNodeId || null;

    nodesGroup.updateMatrixWorld(false);
    camera.updateMatrixWorld(false);

    const items = [];
    for (const [nodeId, entry] of nodeEntries.entries()) {
      if (!entry.labelObj || !entry.badgeEl || !entry.root?.visible) continue;
      entry.labelObj.getWorldPosition(declutterAnchor);
      const dist = camera.position.distanceTo(declutterAnchor);
      declutterProj.copy(declutterAnchor).project(camera);

      const isSelected = nodeId === selectedId;
      const isBadgeHovered = nodeId === hoveredBadgeNodeId;
      const isHovered = nodeId === hoveredId;
      const isFocused = isSelected || isHovered;

      if (
        declutterProj.z > 1 ||
        declutterProj.z < -1 ||
        Math.abs(declutterProj.x) > 1.35 ||
        Math.abs(declutterProj.y) > 1.35
      ) {
        if (labelMode === 'off' && !isFocused) {
          applyDeclutterState(entry, true, 0, { micro: true, expanded: false, hidden: true });
        } else if (isFocused) {
          applyDeclutterState(entry, false, 0, { micro: false, expanded: true, hidden: false });
        } else {
          applyDeclutterState(entry, true, 0, { micro: true, expanded: false, hidden: false });
        }
        continue;
      }

      const sx = (declutterProj.x * 0.5 + 0.5) * viewW;
      const sy = (-declutterProj.y * 0.5 + 0.5) * viewH;

      // Cached/estimated badge screen rects (zero getBoundingClientRect() layout thrashing)
      const nameLen = entry.badgeNameLen || 6;
      const microW = Math.min(98, Math.max(46, nameLen * 5.8 + 18 + (entry.badgeMultiConnCount > 1 ? 16 : 0)));
      const microH = 18;

      const extraHeadW =
        (entry.badgeMultiConnCount > 1 ? 18 : 0) +
        (entry.badgeHasDevPill ? 38 : 0) +
        (entry.badgeHasWarnDot ? 12 : 0) +
        (entry.badgeHasQualPill ? 36 : 0) +
        (entry.badgeCompactValLen > 0 ? Math.min(72, entry.badgeCompactValLen * 6.2 + 8) : 0);
      const compactW = Math.min(220, Math.max(82, nameLen * 6.4 + 26 + extraHeadW));
      const compactH = 22;

      const lineCount = entry.badgeLineCount || 0;
      const hasMore = Boolean(entry.badgeHasMoreChip);
      const hasProof = Boolean(entry.badgeHasProofNote);
      const proofRows = Math.max(0, Number(entry.badgeProofRowCount) || (hasProof ? 1 : 0));
      const proofExtraH = hasProof
        ? (entry.badgeHasProofTitle ? 16 : 4) + (entry.badgeIsPassive ? 22 : proofRows * 34)
        : 0;
      const expandedW = hasProof
        ? Math.max(compactW, proofRows > 1 ? 214 : 196)
        : (lineCount >= 2 ? Math.max(compactW, 158) : compactW);
      const expandedH =
        (lineCount >= 2
          ? 24 + lineCount * 15 + 4 + (hasMore ? 19 : 0)
          : 24 + (hasMore ? 19 : 0)) + proofExtraH;

      items.push({
        entry,
        isSelected,
        isHovered,
        isBadgeHovered,
        isFocused,
        dist,
        sx,
        sy,
        microW,
        microH,
        compactW,
        compactH,
        expandedW,
        expandedH,
      });
    }

    // Priority: selected -> hovered -> closest camera distance
    items.sort((a, b) => {
      if (a.isSelected !== b.isSelected) return a.isSelected ? -1 : 1;
      if (a.isHovered !== b.isHovered) return a.isHovered ? -1 : 1;
      return a.dist - b.dist;
    });

    const placed = [];
    const padX = 3;
    const padY = 2;

    const makeRect = (sx, sy, w, h, dy) => ({
      left: sx - w * 0.5 - padX,
      right: sx + w * 0.5 + padX,
      top: sy + dy - h * 0.5 - padY,
      bottom: sy + dy + h * 0.5 + padY,
    });

    const computeOverlapArea = (rect) => {
      let area = 0;
      for (let i = 0; i < placed.length; i++) {
        const p = placed[i];
        const ox = Math.min(rect.right, p.right) - Math.max(rect.left, p.left);
        if (ox <= 0) continue;
        const oy = Math.min(rect.bottom, p.bottom) - Math.max(rect.top, p.top);
        if (oy <= 0) continue;
        area += ox * oy;
      }
      return area;
    };

    const placeMicroTag = (it) => {
      const w = it.microW;
      const h = it.microH;
      let bestOffset = 0;
      let bestRect = makeRect(it.sx, it.sy, w, h, 0);
      let bestArea = computeOverlapArea(bestRect);
      if (bestArea > 0) {
        for (let k = 0; k < MICRO_DECLUTTER_OFFSETS.length; k++) {
          const dy = MICRO_DECLUTTER_OFFSETS[k];
          const candRect = makeRect(it.sx, it.sy, w, h, dy);
          const area = computeOverlapArea(candRect);
          if (area === 0) {
            bestOffset = dy;
            bestRect = candRect;
            bestArea = 0;
            break;
          }
          if (area < bestArea) {
            bestArea = area;
            bestOffset = dy;
            bestRect = candRect;
          }
        }
      }
      // Hide distant overlapping non-focused micro-tags only when severe screen collision persists
      if (bestArea > w * h * 0.45) {
        applyDeclutterState(it.entry, true, 0, { micro: true, expanded: false, hidden: true });
        return;
      }
      placed.push(bestRect);
      applyDeclutterState(it.entry, true, bestOffset, { micro: true, expanded: false, hidden: false });
    };

    let expandedCount = 0;

    for (let i = 0; i < items.length; i++) {
      const it = items[i];

      // Mode 3: 'off' — only focused (hovered/selected) badge shows expanded Proof-Note Callout
      if (labelMode === 'off') {
        if (it.isFocused) {
          const offsetY = it.isBadgeHovered ? (it.entry._declutterOffsetY || 0) : 0;
          placed.push(makeRect(it.sx, it.sy, it.expandedW, it.expandedH, offsetY));
          applyDeclutterState(it.entry, false, offsetY, { micro: false, expanded: true, hidden: false });
        } else {
          applyDeclutterState(it.entry, true, 0, { micro: true, expanded: false, hidden: true });
        }
        continue;
      }

      // Focused node always expands into full Proof-Note Callout in both 'tags' and 'proof' modes
      if (it.isFocused) {
        const offsetY = it.isBadgeHovered ? (it.entry._declutterOffsetY || 0) : 0;
        placed.push(makeRect(it.sx, it.sy, it.expandedW, it.expandedH, offsetY));
        expandedCount += 1;
        applyDeclutterState(it.entry, false, offsetY, { micro: false, expanded: true, hidden: false });
        continue;
      }

      // Mode 1: 'tags' (default) — all non-focused nodes render as ultra-compact micro-tag pills
      if (labelMode === 'tags') {
        placeMicroTag(it);
        continue;
      }

      // Mode 2: 'proof' — nearest unobstructed nodes (<=26m, max 14) show full Proof-Note Callout; rest fall back to micro-tag pill
      if (it.dist <= PROOF_MODE_MAX_DIST && expandedCount < PROOF_MODE_MAX_EXPANDED) {
        let expOffset = 0;
        let expRect = makeRect(it.sx, it.sy, it.expandedW, it.expandedH, 0);
        let expOverlap = computeOverlapArea(expRect);
        if (expOverlap > 0) {
          for (let k = 0; k < DECLUTTER_OFFSETS.length; k++) {
            const dy = DECLUTTER_OFFSETS[k];
            const candRect = makeRect(it.sx, it.sy, it.expandedW, it.expandedH, dy);
            if (computeOverlapArea(candRect) === 0) {
              expOffset = dy;
              expRect = candRect;
              expOverlap = 0;
              break;
            }
          }
        }
        if (expOverlap === 0) {
          placed.push(expRect);
          expandedCount += 1;
          applyDeclutterState(it.entry, false, expOffset, { micro: false, expanded: true, hidden: false });
          continue;
        }
      }

      placeMicroTag(it);
    }
  }

  // ==================== ZERO IDLE GPU BURN RENDER LOOP ====================
  function shouldRunLoop() {
    return (
      !disposed &&
      store.state.viewMode !== '2d' &&
      !document.hidden &&
      host.clientWidth > 4 &&
      host.clientHeight > 4
    );
  }

  let lastTs = performance.now();
  const tmpPt = new THREE.Vector3();
  const tmpTan = new THREE.Vector3();
  const tmpLook = new THREE.Vector3();

  function animate(now) {
    rafId = 0;
    if (!shouldRunLoop()) return;
    rafId = requestAnimationFrame(animate);

    const dt = Math.min(0.1, (now - lastTs) / 1000);
    lastTs = now;

    // 1. Live mechanical & alarm animations
    for (const entry of nodeEntries.values()) {
      if (entry.v6MoverRpm && V6_MOVER_KINDS.has(entry.v6Kind) && typeof entry.v6Model?.userData?.move === 'function') {
        entry.v6Model.userData.move(entry.v6MoverRpm, now * 0.001);
      }
      for (const rot of entry.rotators.values()) {
        const deltaRad = (rot.rpm * 0.08) * dt;
        const axis = rot.axis || 'x';
        rot.obj.rotation[axis] += deltaRad;
      }
      for (const bl of entry.blinkers.values()) {
        const pulse = 0.5 + 0.5 * Math.sin(now * 0.006283 * (bl.rateHz || 2));
        bl.obj.traverse((m) => {
          if (!m.isMesh || !m.material) return;
          const mats = ensureInstanceMaterial(m);
          for (const mat of mats) {
            if (mat?.emissive) {
              mat.emissive.copy(bl.color);
              mat.emissiveIntensity = 0.25 + pulse * 1.15;
            }
          }
        });
      }
    }

    // 2. 3D Pipe Flow Chevron Animation
    for (const rec of edgeEntries.values()) {
      if (!rec.active || !rec.curve) continue;
      for (const b of rec.beads) {
        b.offset = (b.offset + (rec.reverse ? -1 : 1) * rec.speed * dt + 1) % 1;
        rec.curve.getPointAt(b.offset, tmpPt);
        rec.curve.getTangentAt(b.offset, tmpTan);
        b.mesh.position.copy(tmpPt);
        tmpLook.copy(tmpPt).add(rec.reverse ? tmpTan.negate() : tmpTan);
        b.mesh.lookAt(tmpLook);
      }
    }

    if (walkAdapter.isWalking()) {
      walkAdapter.step(dt);
    } else {
      controls.update();
    }

    // 3. Throttled camera-distance LOD & 2D screen-space badge decluttering (~9Hz on camera/node changes)
    const camMoved =
      camera.position.distanceToSquared(lastDeclutterCamPos) > 1e-5 ||
      Math.abs(camera.quaternion.dot(lastDeclutterCamQuat)) < 0.999998 ||
      host.clientWidth !== lastDeclutterW ||
      host.clientHeight !== lastDeclutterH;
    if (camMoved) {
      declutterDirty = true;
    }
    if (declutterDirty && (declutterImmediate || now - lastDeclutterMs >= DECLUTTER_INTERVAL_MS)) {
      updateBadgeDeclutter(now);
    }

    renderer.render(threeScene, camera);
    labelRenderer.render(threeScene, camera);
  }

  function syncLoopState() {
    if (shouldRunLoop()) {
      if (!rafId) {
        lastTs = performance.now();
        rafId = requestAnimationFrame(animate);
      }
    } else if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  }

  function scheduleRender() {
    if (disposed) return;
    syncLoopState();
    if (!rafId && host.clientWidth > 4 && host.clientHeight > 4 && store.state.viewMode !== '2d') {
      if (declutterDirty) updateBadgeDeclutter(performance.now());
      renderer.render(threeScene, camera);
      labelRenderer.render(threeScene, camera);
    }
  }

  function setLabelMode(nextMode) {
    const valid = nextMode === 'tags' || nextMode === 'proof' || nextMode === 'off' ? nextMode : 'tags';
    if (labelMode === valid && host.dataset.labelMode === valid) return;
    labelMode = valid;
    host.dataset.labelMode = labelMode;
    labelModeBar?.querySelectorAll('[data-label-mode]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.labelMode === labelMode);
    });
    refreshAllBadgeDeviceIndicators();
    markDeclutterDirty(true);
    updateBadgeDeclutter(performance.now());
    scheduleRender();
  }

  function computeAspectSafeFov(viewportW, viewportH) {
    const baseFov = 45;
    const dp = store.state.displayProfile;
    const targetW = Number(dp?.width) > 0 ? Number(dp.width) : 1920;
    const targetH = Number(dp?.height) > 0 ? Number(dp.height) : 1080;
    const targetAspect = targetW / targetH;
    const viewAspect = Math.max(0.35, viewportW / Math.max(1, viewportH));
    // Widen vertical FOV gently on 4:3, 5:4, or narrow split viewports so the 3D plant is never horizontally clipped
    if (viewAspect < targetAspect) {
      const baseHalfRad = THREE.MathUtils.degToRad(baseFov * 0.5);
      const ratio = Math.min(1.65, targetAspect / viewAspect);
      const adjHalfRad = Math.atan(Math.tan(baseHalfRad) * ratio);
      return THREE.MathUtils.clamp(THREE.MathUtils.radToDeg(adjHalfRad * 2), baseFov, 72);
    }
    return baseFov;
  }

  function resize() {
    if (disposed) return;
    const w = host.clientWidth;
    const h = host.clientHeight;
    if (w > 4 && h > 4) {
      const dpr = window.devicePixelRatio || 1;
      renderer.setPixelRatio(Math.min(2, Math.max(1.4, dpr), Math.sqrt(3_500_000 / (w * h))));
      camera.aspect = w / h;
      camera.fov = computeAspectSafeFov(w, h);
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
      labelRenderer.setSize(w, h);
      markDeclutterDirty(true);
    }
    syncLoopState();
  }

  function onVisibilityChange() {
    syncLoopState();
  }

  const resizeObs = new ResizeObserver(resize);
  resizeObs.observe(host);

  const themeObs = new MutationObserver(() => {
    applyThemePalette();
    rebuildElevationPlanes();
  });
  themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  const walkAdapter = createThreeViewportWalkAdapter({
    hostEl: host,
    scopeEl: container,
    labelEl: labelRenderer.domElement,
    canvasEl: renderer.domElement,
    camera,
    controls,
    transformControls,
    getPlantRoots: () => [
      nodesGroup,
      edgesGroup,
      activeSkidKit?.base,
      activeCampusPlatform?.root,
    ].filter((r) => r && r.visible !== false),
    getObstacleRoots: () => [
      nodesGroup,
      edgesGroup,
      activeSkidKit?.base,
      activeCampusPlatform?.root,
    ].filter(Boolean),
    getPreferredRoot: () => {
      const selId = store.state.selectedNodeId;
      return selId ? (nodeEntries.get(selId)?.modelWrap || null) : null;
    },
    getFloorY: () => {
      if (store.state.activeLayerId && store.state.activeLayerId !== 'all') {
        const layer = store.getLayer(store.state.activeLayerId);
        return Number(layer?.elevationM) || 0;
      }
      return 0;
    },
    onEnterWalk: () => {
      if (walkBtn) {
        walkBtn.textContent = 'Exit Walk';
        walkBtn.classList.add('active');
      }
      enterPlantBtn?.blur?.();
      walkBtn?.blur?.();
      if (isConnectMode3d()) setConnectMode3d(false);
      syncGizmoAttachment();
      updateConnect3dUi();
      syncLoopState();
      markDeclutterDirty(true);
      scheduleRender();
    },
    onExitWalk: () => {
      if (walkBtn) {
        walkBtn.textContent = 'Walk';
        walkBtn.classList.remove('active');
      }
      syncGizmoAttachment();
      updateConnect3dUi();
      markDeclutterDirty(true);
      scheduleRender();
    },
    onCameraMoved: () => {
      markDeclutterDirty(true);
      scheduleRender();
    },
    onClickInWalk: (ev) => {
      if (store.state.studioMode !== 'live') return;
      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(nodesGroup.children, true);
      if (hits.length > 0) {
        let obj = hits[0].object;
        while (obj && !obj.userData?.nodeId) {
          obj = obj.parent;
        }
        const clickedNodeId = obj?.userData?.nodeId;
        if (clickedNodeId) {
          store.setSelection({ nodeId: clickedNodeId, tab: 'faceplate' });
        }
      }
    },
  });

  gizmoBar.addEventListener('click', (ev) => {
    const labelBtn = ev.target.closest('[data-label-mode]');
    if (labelBtn) {
      setLabelMode(labelBtn.dataset.labelMode);
      return;
    }
    const btn = ev.target.closest('[data-gizmo]');
    if (!btn || btn.disabled || walkAdapter.isWalking()) return;
    if (isConnectMode3d()) setConnectMode3d(false);
    store.setGizmoMode(btn.dataset.gizmo);
  });
  connectBtn.addEventListener('click', () => {
    if (connectBtn.disabled || walkAdapter.isWalking()) return;
    setConnectMode3d(!isConnectMode3d());
  });
  cancelConnectBtn.addEventListener('click', () => {
    setConnectMode3d(false);
  });
  container.querySelector('#ds3dResetCamBtn').addEventListener('click', () => framePlant({ resetZoneOrigin: true }));
  enterPlantBtn?.addEventListener('click', (ev) => {
    ev.currentTarget?.blur?.();
    walkAdapter.enterPlant();
  });
  walkBtn?.addEventListener('click', (ev) => {
    ev.currentTarget?.blur?.();
    walkAdapter.toggleWalk();
  });
  renderer.domElement.addEventListener('pointermove', onPointerMove);
  renderer.domElement.addEventListener('pointerdown', onPointerDown);
  renderer.domElement.addEventListener('pointerup', onPointerUp);
  renderer.domElement.addEventListener('dragover', onDragOver);
  renderer.domElement.addEventListener('drop', onDrop);
  host.addEventListener('pointerleave', onHostPointerLeave);
  window.addEventListener('keydown', onKeyDown);
  document.addEventListener('visibilitychange', onVisibilityChange);

  const unsubs = [
    store.on('scene', rebuildScene3D),
    store.on('components', rebuildScene3D),
    store.on('comm', refreshAllBadgeDeviceIndicators),
    store.on('project', refreshAllBadgeDeviceIndicators),
    store.on('selection', () => {
      for (const [id, entry] of nodeEntries.entries()) {
        const sel = store.state.selectedNodeId === id;
        const isConnectSrc = isConnectMode3d() && connect3dSourceNodeId === id;
        if (entry.ring?.material) {
          entry.ring.material.color.setHex(isConnectSrc ? 0xf59e0b : 0x22c3e6);
          entry.ring.material.opacity = isConnectSrc ? 0.95 : sel ? 0.9 : 0;
        }
        entry.badgeEl.classList.toggle('selected', sel);
      }
      // If Oil A01 skid is active, rebuild edges so selecting a suppressed skid link reveals it (and deselecting hides it)
      if (activeSkidKit?.base?.visible) {
        rebuildEdges3D();
      } else {
        // Update edge selection styling directly without rebuilding all geometries
        for (const [edgeId, rec] of edgeEntries.entries()) {
          const isSel = store.state.selectedEdgeId === edgeId;
          const hex = getEdgeHex(rec.edge.medium);
          const mat = rec.tubeMesh?.material;
          if (mat) {
            mat.color.set(isSel ? '#ffffff' : hex);
            if (mat.emissive) {
              mat.emissive.set(isSel ? hex : '#000000');
              mat.emissiveIntensity = isSel ? 0.6 : 0;
            }
          }
        }
      }
      syncGizmoAttachment();
      markDeclutterDirty(true);
      scheduleRender();
    }),
    store.on('studioMode', () => {
      if (store.state.studioMode === 'live' && isConnectMode3d()) {
        setConnectMode3d(false);
      }
      updateConnect3dUi();
    }),
    store.on('gizmoMode', syncGizmoAttachment),
    store.on('connectMode3d', () => {
      if (!isConnectMode3d()) connect3dSourceNodeId = null;
      updateConnect3dUi();
    }),
    store.on('edgeConnectMode3d', () => {
      if (!isConnectMode3d()) connect3dSourceNodeId = null;
      updateConnect3dUi();
    }),
    store.on('layerFilter', rebuildScene3D),
    store.on('zoneChange', () => {
      rebuildScene3D();
      setTimeout(() => {
        if (!disposed) {
          resize();
          if (!walkAdapter.isWalking()) framePlant();
        }
      }, 45);
    }),
    store.on('displayProfile', () => {
      resize();
      scheduleRender();
    }),
    store.on('grid', () => {
      if (gridHelper) gridHelper.visible = !activeCampusPlatform && store.state.showGrid;
    }),
    store.on('viewMode', () => {
      if (store.state.viewMode === '2d' && walkAdapter.isWalking()) {
        walkAdapter.exitWalk(true);
      }
      syncLoopState();
      if (store.state.viewMode !== '2d') {
        setTimeout(resize, 30);
      }
    }),
    store.on('nodePreviewTransform', (payload) => {
      if (disposed || !payload || payload.source !== '2d' || !payload.transform3d) return;
      const entry = nodeEntries.get(payload.nodeId);
      if (!entry) return;
      const t3 = payload.transform3d;
      if (Array.isArray(t3.position) && t3.position.length === 3) {
        entry.root.position.set(
          (Number(t3.position[0]) || 0) + activeZoneOffset3d.dx,
          Number(t3.position[1]) || 0,
          (Number(t3.position[2]) || 0) + activeZoneOffset3d.dz
        );
      }
      if (Array.isArray(t3.rotation) && t3.rotation.length === 3) {
        entry.root.rotation.set(Number(t3.rotation[0]) || 0, Number(t3.rotation[1]) || 0, Number(t3.rotation[2]) || 0);
      }
      if (Array.isArray(t3.scale) && t3.scale.length === 3) {
        entry.root.scale.set(
          Math.max(0.1, Number(t3.scale[0]) || 1),
          Math.max(0.1, Number(t3.scale[1]) || 1),
          Math.max(0.1, Number(t3.scale[2]) || 1)
        );
      }
      updateConnectedEdges3D(payload.nodeId, { ignoreWaypoints: true });
      syncSkidVisibility();
      if (walkAdapter.isWalking()) {
        walkAdapter.notifySceneChanged();
      }
      markDeclutterDirty(false);
    }),
  ];

  applyThemePalette();
  resize();
  syncLoopState();

  return {
    render: rebuildScene3D,
    resize,
    framePlant,
    patchLiveTags,
    patchEvaluatedNodes,
    enterPlant: () => walkAdapter.enterPlant(),
    exitWalk: () => walkAdapter.exitWalk(true),
    isWalking: () => walkAdapter.isWalking(),
    dispose() {
      disposed = true;
      walkAdapter.dispose();
      activeGlbUrlProviders.delete(getActiveGlbUrls);
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      unsubs.forEach((u) => u());
      resizeObs.disconnect();
      themeObs.disconnect();
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      host.removeEventListener('pointerleave', onHostPointerLeave);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('dragover', onDragOver);
      renderer.domElement.removeEventListener('drop', onDrop);
      disposeCampusPlatform();
      activeCampusSpec = null;
      activeCampusOffset = { dx: 0, dz: 0 };
      clearAllNodes3D();
      v6Environment?.dispose?.();
      v6Environment = null;
      v6Finishes.dispose();
      keyLight.shadow?.dispose?.();
      while (edgesGroup.children.length > 0) disposeObjectTree(edgesGroup.children.pop());
      edgeEntries.clear();
      while (elevationGroup.children.length > 0) disposeObjectTree(elevationGroup.children.pop());
      flowChevronGeo.userData._sharedTemplateGeometry = false;
      flowChevronGeo.dispose();
      transformControls.dispose();
      controls.dispose();
      floorPlane.geometry?.dispose?.();
      floorMat.dispose();
      gridHelper.geometry?.dispose?.();
      if (Array.isArray(gridHelper.material)) gridHelper.material.forEach((m) => m?.dispose?.());
      else gridHelper.material?.dispose?.();
      renderer.dispose();
      if (renderer.domElement.parentNode) renderer.domElement.parentNode.removeChild(renderer.domElement);
      if (labelRenderer.domElement.parentNode) labelRenderer.domElement.parentNode.removeChild(labelRenderer.domElement);
    },
  };
}
