import * as THREE from 'three';
import {
  getGeometryBVH,
  hasActiveMorphTargets,
  queryCapsuleBVH,
  transformAABB,
  walkRaycast,
} from './walkRaycast3D.js';

const SUPPORT_OFFSETS = Object.freeze([
  [0, 0],
  [0.55, 0.55],
  [-0.55, 0.55],
  [0.55, -0.55],
  [-0.55, -0.55],
]);

const CARDINAL_DIRS_6 = Object.freeze([
  new THREE.Vector3(1, 0, 0),
  new THREE.Vector3(-1, 0, 0),
  new THREE.Vector3(0, 1, 0),
  new THREE.Vector3(0, -1, 0),
  new THREE.Vector3(0, 0, 1),
  new THREE.Vector3(0, 0, -1),
]);

const DOWN_DIR = new THREE.Vector3(0, -1, 0);
const DOUBLE_SIDED_MATERIAL = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });

const _tmpBox = new THREE.Box3();
const _tmpBox2 = new THREE.Box3();
const _tmpAABB = new Float32Array(6);
const _tmpMat4 = new THREE.Matrix4();
const _tmpWorldMat4 = new THREE.Matrix4();
const _tmpNormalMat3 = new THREE.Matrix3();
const _tmpDir = new THREE.Vector3();
const _tmpHitPt = new THREE.Vector3();
const _tmpOrigin = new THREE.Vector3();
const _segA = new THREE.Vector3();
const _segB = new THREE.Vector3();
const _testPos = new THREE.Vector3();
const _torsoPt = new THREE.Vector3();
const _headPt = new THREE.Vector3();

/**
 * Verifies that an object and its entire ancestor chain have `visible === true`.
 * @param {THREE.Object3D | null | undefined} object
 * @returns {boolean}
 */
export function isWalkVisible(object) {
  if (!object) return false;
  for (let cur = object; cur; cur = cur.parent) {
    if (cur.visible === false) return false;
  }
  return true;
}

/**
 * Checks whether a single Three.js material represents visible solid surface.
 * @param {THREE.Material | null | undefined} mat
 * @returns {boolean}
 */
function isSolidMaterial(mat) {
  if (!mat) return false;
  if (mat.visible === false) return false;
  if (mat.transparent && typeof mat.opacity === 'number' && mat.opacity <= 0.02) {
    return false;
  }
  return true;
}

/**
 * Builds a per-material-index boolean solidity mask for multi-material meshes.
 * Returns null if all material slots are solid (fast path) or mesh has walkSolid === true.
 * @param {THREE.Mesh} mesh
 * @returns {Array<boolean> | null}
 */
function buildSolidMaterialMask(mesh) {
  if (mesh.userData?.walkSolid === true) return null;
  const mat = mesh.material;
  if (!Array.isArray(mat) || mat.length === 0) return null;

  let allSolid = true;
  const mask = new Array(mat.length);
  for (let i = 0; i < mat.length; i++) {
    const solid = isSolidMaterial(mat[i]);
    mask[i] = solid;
    if (!solid) allSolid = false;
  }
  return allSolid ? null : mask;
}

/**
 * Determines whether a Three.js mesh is a real solid walkable obstacle.
 * Excludes hidden hierarchies, `userData.walkIgnore === true`, non-mesh primitives,
 * invisible/near-zero-opacity materials (unless `userData.walkSolid === true`), and empty geometries.
 * @param {THREE.Object3D | null | undefined} mesh
 * @returns {boolean}
 */
export function isWalkObstacleMesh(mesh) {
  if (!mesh || !mesh.isMesh) return false;
  if (mesh.isLine || mesh.isPoints || mesh.isSprite) return false;

  for (let cur = mesh; cur; cur = cur.parent) {
    if (cur.visible === false) return false;
    if (cur.userData?.walkIgnore === true) return false;
  }

  const geom = mesh.geometry;
  if (!geom) return false;
  const posAttr = geom.getAttribute?.('position');
  if (!posAttr || posAttr.count < 3) return false;
  if (geom.index && geom.index.count < 3) return false;
  if (geom.drawRange && Number.isFinite(geom.drawRange.count) && geom.drawRange.count < 3) {
    return false;
  }
  if (mesh.isInstancedMesh && (!mesh.count || mesh.count <= 0)) return false;

  if (mesh.userData?.walkSolid !== true) {
    const mat = mesh.material;
    if (!mat) return false;
    if (Array.isArray(mat)) {
      if (mat.length === 0) return false;
      let anySolid = false;
      for (let i = 0; i < mat.length; i++) {
        if (isSolidMaterial(mat[i])) {
          anySolid = true;
          break;
        }
      }
      if (!anySolid) return false;
    } else if (!isSolidMaterial(mat)) {
      return false;
    }
  }

  return true;
}

/**
 * Updates world matrices and collects a deduplicated array of obstacle meshes from one or more roots.
 * @param {THREE.Object3D | Iterable<THREE.Object3D> | null | undefined} roots
 * @returns {Array<THREE.Mesh>}
 */
export function collectWalkMeshes(roots) {
  if (!roots) return [];
  const rootList = Array.isArray(roots)
    ? roots
    : typeof roots[Symbol.iterator] === 'function'
      ? Array.from(roots)
      : [roots];

  const seen = new Set();
  const result = [];

  for (let i = 0; i < rootList.length; i++) {
    const root = rootList[i];
    if (!root || typeof root.traverse !== 'function') continue;
    root.updateWorldMatrix(true, true);

    root.traverse((obj) => {
      if (!obj.isMesh || seen.has(obj)) return;
      if (isWalkObstacleMesh(obj)) {
        seen.add(obj);
        result.push(obj);
      }
    });
  }

  return result;
}

/**
 * Lazily creates a read-only double-sided proxy ONLY when required by SkinnedMesh/morph raycasts.
 * Never mutates original mesh materials or geometry.
 * @param {THREE.Mesh} mesh
 */
function createDoubleSidedProxy(mesh) {
  if (mesh.isSkinnedMesh) {
    const proxy = Object.create(THREE.SkinnedMesh.prototype);
    proxy.isObject3D = true;
    proxy.isMesh = true;
    proxy.isSkinnedMesh = true;
    proxy.geometry = mesh.geometry;
    proxy.material = DOUBLE_SIDED_MATERIAL;
    proxy.matrixWorld = mesh.matrixWorld;
    proxy.skeleton = mesh.skeleton;
    proxy.bindMatrix = mesh.bindMatrix;
    proxy.bindMatrixInverse = mesh.bindMatrixInverse;
    proxy.boundingBox = mesh.boundingBox;
    proxy.boundingSphere = mesh.boundingSphere;
    proxy.morphTargetInfluences = mesh.morphTargetInfluences;
    proxy.morphTargetDictionary = mesh.morphTargetDictionary;
    return proxy;
  }
  if (mesh.isInstancedMesh) {
    const proxy = Object.create(THREE.InstancedMesh.prototype);
    proxy.isObject3D = true;
    proxy.isMesh = true;
    proxy.isInstancedMesh = true;
    proxy.geometry = mesh.geometry;
    proxy.material = DOUBLE_SIDED_MATERIAL;
    proxy.matrixWorld = mesh.matrixWorld;
    proxy.instanceMatrix = mesh.instanceMatrix;
    proxy.count = mesh.count;
    proxy.boundingBox = mesh.boundingBox;
    proxy.boundingSphere = mesh.boundingSphere;
    proxy.morphTargetInfluences = mesh.morphTargetInfluences;
    proxy.morphTargetDictionary = mesh.morphTargetDictionary;
    return proxy;
  }
  const proxy = Object.create(THREE.Mesh.prototype);
  proxy.isObject3D = true;
  proxy.isMesh = true;
  proxy.geometry = mesh.geometry;
  proxy.material = DOUBLE_SIDED_MATERIAL;
  proxy.matrixWorld = mesh.matrixWorld;
  proxy.morphTargetInfluences = mesh.morphTargetInfluences;
  proxy.morphTargetDictionary = mesh.morphTargetDictionary;
  return proxy;
}

function getEntryProxy(entry) {
  if (!entry._proxy) {
    entry._proxy = createDoubleSidedProxy(entry.mesh);
  }
  return entry._proxy;
}

function isBoxValid(box) {
  return (
    !box.isEmpty() &&
    Number.isFinite(box.min.x) && Number.isFinite(box.min.y) && Number.isFinite(box.min.z) &&
    Number.isFinite(box.max.x) && Number.isFinite(box.max.y) && Number.isFinite(box.max.z)
  );
}

/**
 * Computes an exact, version-synced world-space Box3 for a mesh from its BVH rootBounds
 * (or posed bounding box for SkinnedMesh / active morph targets).
 * Never mutates the original mesh or its materials.
 */
function computeMeshWorldBox(mesh, bvh, entryHolder, outBox) {
  outBox.makeEmpty();
  const geom = mesh.geometry;
  if (!geom) return false;

  // Dynamic vertex deformation: use lazy proxy posed bounding box
  if (mesh.isSkinnedMesh || hasActiveMorphTargets(mesh)) {
    const proxy = getEntryProxy(entryHolder);
    proxy.boundingBox = null;
    if (typeof proxy.computeBoundingBox === 'function') {
      proxy.computeBoundingBox();
      if (proxy.boundingBox && isBoxValid(proxy.boundingBox)) {
        outBox.copy(proxy.boundingBox).applyMatrix4(mesh.matrixWorld);
        if (isBoxValid(outBox)) return true;
      }
    }
  }

  const rb = bvh?.rootBounds;
  if (!rb) return false;

  if (mesh.isInstancedMesh) {
    const count = mesh.count ?? 0;
    for (let i = 0; i < count; i++) {
      mesh.getMatrixAt(i, _tmpMat4);
      _tmpWorldMat4.multiplyMatrices(mesh.matrixWorld, _tmpMat4);
      transformAABB(rb[0], rb[1], rb[2], rb[3], rb[4], rb[5], _tmpWorldMat4, _tmpAABB);
      _tmpBox2.min.set(_tmpAABB[0], _tmpAABB[1], _tmpAABB[2]);
      _tmpBox2.max.set(_tmpAABB[3], _tmpAABB[4], _tmpAABB[5]);
      if (isBoxValid(_tmpBox2)) {
        outBox.union(_tmpBox2);
      }
    }
    return isBoxValid(outBox);
  }

  transformAABB(rb[0], rb[1], rb[2], rb[3], rb[4], rb[5], mesh.matrixWorld, _tmpAABB);
  outBox.min.set(_tmpAABB[0], _tmpAABB[1], _tmpAABB[2]);
  outBox.max.set(_tmpAABB[3], _tmpAABB[4], _tmpAABB[5]);
  return isBoxValid(outBox);
}

function rayIntersectsBoxWithin(ray, box, far) {
  if (box.containsPoint(ray.origin)) return true;
  const hitPt = ray.intersectBox(box, _tmpHitPt);
  if (!hitPt) return false;
  return ray.origin.distanceToSquared(hitPt) <= far * far + 1e-6;
}

function isBackSideOnlyMesh(mesh) {
  const mat = mesh.material;
  if (!mat) return false;
  if (Array.isArray(mat)) {
    return mat.length > 0 && mat.every((m) => m && m.side === THREE.BackSide);
  }
  return mat.side === THREE.BackSide;
}

/**
 * Computes the human body capsule spine endpoints `(outA, outB)` for eye-level position `eyePos`.
 * Bottom hemisphere clears walkable slabs/plinths up to `maxStepHeight` (`<= 0.28m`),
 * while top hemisphere extends to `eyePos.y + eyeHeight * 0.08`.
 */
export function computeBodyCapsule(eyePos, eyeHeight, radius, maxStepHeight, outA, outB) {
  const feetY = eyePos.y - eyeHeight;
  const headTopY = eyePos.y + eyeHeight * 0.08;
  let lowY = feetY + maxStepHeight + radius;
  let highY = headTopY - radius;
  if (highY < lowY) {
    const midY = (feetY + maxStepHeight + headTopY) * 0.5;
    lowY = midY;
    highY = midY;
  }
  outA.set(eyePos.x, lowY, eyePos.z);
  outB.set(eyePos.x, highY, eyePos.z);
}

/**
 * Spatial container over solid obstacle meshes with version-synced BVH world AABBs,
 * per-material solidity masks, lazy double-sided proxies, ray queries, and capsule queries.
 * Never mutates original Three.js materials or scene objects.
 */
export class WalkGeometry {
  /**
   * @param {Array<THREE.Mesh>} [meshes=[]]
   * @param {THREE.Box3 | null} [filterBox=null] Optional broad-phase culling box
   */
  constructor(meshes = [], filterBox = null) {
    /** @type {Array<{ mesh: THREE.Mesh, bvh: object | null, solidMatMask: Array<boolean> | null, box: THREE.Box3, _proxy: object | null }>} */
    this.entries = [];
    /** @type {Array<THREE.Mesh>} */
    this.meshes = [];
    /** @type {THREE.Box3} */
    this.bounds = new THREE.Box3();
    this._raycaster = new THREE.Raycaster();
    this._raycaster.near = 0;

    for (let i = 0; i < meshes.length; i++) {
      const mesh = meshes[i];
      if (!mesh || !mesh.isMesh || !mesh.geometry) continue;
      const bvh = getGeometryBVH(mesh.geometry);
      if (!bvh && !mesh.isSkinnedMesh && !hasActiveMorphTargets(mesh)) continue;

      const entryHolder = {
        mesh,
        bvh,
        solidMatMask: buildSolidMaterialMask(mesh),
        box: null,
        _proxy: null,
      };
      if (!computeMeshWorldBox(mesh, bvh, entryHolder, _tmpBox)) continue;
      if (filterBox && !filterBox.intersectsBox(_tmpBox)) continue;

      entryHolder.box = _tmpBox.clone();
      this.entries.push(entryHolder);
      this.meshes.push(mesh);
      this.bounds.union(entryHolder.box);
    }
  }

  /**
   * Convenience builder collecting obstacle meshes from one or more roots.
   * @param {THREE.Object3D | Iterable<THREE.Object3D>} roots
   * @returns {WalkGeometry}
   */
  static fromRoots(roots) {
    return new WalkGeometry(collectWalkMeshes(roots));
  }

  get size() {
    return this.entries.length;
  }

  /**
   * Returns all double-sided ray intersections within [0, far], sorted by ascending distance.
   */
  hits(origin, direction, far = Infinity) {
    const results = [];
    if (this.entries.length === 0 || far <= 0) return results;

    _tmpDir.copy(direction);
    const lenSq = _tmpDir.lengthSq();
    if (lenSq < 1e-16) return results;
    _tmpDir.multiplyScalar(1 / Math.sqrt(lenSq));

    const rc = this._raycaster;
    rc.ray.origin.copy(origin);
    rc.ray.direction.copy(_tmpDir);
    rc.near = 0;
    rc.far = far;

    if (!rayIntersectsBoxWithin(rc.ray, this.bounds, far)) return results;

    for (let i = 0; i < this.entries.length; i++) {
      const entry = this.entries[i];
      if (!rayIntersectsBoxWithin(rc.ray, entry.box, far)) continue;
      const proxy = (entry.mesh.isSkinnedMesh || hasActiveMorphTargets(entry.mesh)) ? getEntryProxy(entry) : null;
      walkRaycast(entry.mesh, proxy, rc, results, false, entry.solidMatMask);
    }

    if (results.length > 1) {
      results.sort((a, b) => a.distance - b.distance);
    }
    return results;
  }

  /**
   * Returns the closest intersection object within [0, far], or null if no hit.
   */
  closestHit(origin, direction, far = Infinity, entriesOverride = null) {
    const entries = entriesOverride || this.entries;
    if (entries.length === 0 || far <= 0) return null;

    _tmpDir.copy(direction);
    const lenSq = _tmpDir.lengthSq();
    if (lenSq < 1e-16) return null;
    _tmpDir.multiplyScalar(1 / Math.sqrt(lenSq));

    const rc = this._raycaster;
    rc.ray.origin.copy(origin);
    rc.ray.direction.copy(_tmpDir);
    rc.near = 0;
    rc.far = far;

    if (!entriesOverride && !rayIntersectsBoxWithin(rc.ray, this.bounds, far)) return null;

    let bestHit = null;
    let bestDist = far;
    const scratch = [];

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (!rayIntersectsBoxWithin(rc.ray, entry.box, bestDist)) continue;
      rc.far = bestDist;
      scratch.length = 0;
      const proxy = (entry.mesh.isSkinnedMesh || hasActiveMorphTargets(entry.mesh)) ? getEntryProxy(entry) : null;
      walkRaycast(entry.mesh, proxy, rc, scratch, true, entry.solidMatMask);
      for (let j = 0; j < scratch.length; j++) {
        const h = scratch[j];
        if (h.distance < bestDist) {
          bestDist = h.distance;
          bestHit = h;
        }
      }
    }

    return bestHit;
  }

  /**
   * Returns distance to closest obstacle within [0, far], or Infinity if clear.
   */
  distance(origin, direction, far = Infinity) {
    const hit = this.closestHit(origin, direction, far);
    return hit ? hit.distance : Infinity;
  }

  /**
   * Queries exact capsule-vs-triangle contacts across all obstacle entries (or a pruned subset).
   * @param {THREE.Vector3} segAWorld
   * @param {THREE.Vector3} segBWorld
   * @param {number} radius
   * @param {Array<object>} [outContacts=[]]
   * @param {Array<object> | null} [entriesOverride=null]
   * @returns {Array<object>}
   */
  capsuleContacts(segAWorld, segBWorld, radius, outContacts = [], entriesOverride = null) {
    const entries = entriesOverride || this.entries;
    if (entries.length === 0 || radius <= 0) return outContacts;

    const minX = Math.min(segAWorld.x, segBWorld.x) - radius;
    const minY = Math.min(segAWorld.y, segBWorld.y) - radius;
    const minZ = Math.min(segAWorld.z, segBWorld.z) - radius;
    const maxX = Math.max(segAWorld.x, segBWorld.x) + radius;
    const maxY = Math.max(segAWorld.y, segBWorld.y) + radius;
    const maxZ = Math.max(segAWorld.z, segBWorld.z) + radius;

    if (
      !entriesOverride &&
      (this.bounds.max.x < minX || this.bounds.min.x > maxX ||
        this.bounds.max.y < minY || this.bounds.min.y > maxY ||
        this.bounds.max.z < minZ || this.bounds.min.z > maxZ)
    ) {
      return outContacts;
    }

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const b = entry.box;
      if (
        b.max.x < minX || b.min.x > maxX ||
        b.max.y < minY || b.min.y > maxY ||
        b.max.z < minZ || b.min.z > maxZ
      ) {
        continue;
      }
      queryCapsuleBVH(entry.mesh, entry.bvh, segAWorld, segBWorld, radius, outContacts, entry.solidMatMask);
    }

    return outContacts;
  }

  /**
   * Computes world-space unit normal for a raycast hit (supports InstancedMesh & negative-det scales).
   */
  normal(hit, rayDirection = null) {
    const out = new THREE.Vector3(0, 1, 0);
    if (!hit) return out;

    const mesh = hit.object;
    const faceNormal = hit.face?.normal;

    if (mesh && faceNormal) {
      if (mesh.isInstancedMesh && hit.instanceId !== undefined && hit.instanceId !== null) {
        mesh.getMatrixAt(hit.instanceId, _tmpMat4);
        _tmpWorldMat4.multiplyMatrices(mesh.matrixWorld, _tmpMat4);
      } else {
        _tmpWorldMat4.copy(mesh.matrixWorld);
      }

      const det = _tmpWorldMat4.determinant();
      if (Math.abs(det) > 1e-18) {
        _tmpNormalMat3.getNormalMatrix(_tmpWorldMat4);
        out.copy(faceNormal).applyMatrix3(_tmpNormalMat3);
        const lenSq = out.lengthSq();
        if (lenSq > 1e-18) {
          out.multiplyScalar(1 / Math.sqrt(lenSq));
        } else if (rayDirection && rayDirection.lengthSq() > 1e-12) {
          out.copy(rayDirection).normalize().negate();
        } else {
          out.set(0, 1, 0);
        }
      } else if (rayDirection && rayDirection.lengthSq() > 1e-12) {
        out.copy(rayDirection).normalize().negate();
      }
    } else if (rayDirection && rayDirection.lengthSq() > 1e-12) {
      out.copy(rayDirection).normalize().negate();
    }

    if (rayDirection && out.dot(rayDirection) > 0) {
      out.negate();
    }
    return out;
  }

  /**
   * Detects if a point is strictly enclosed inside a closed single-shell solid mesh.
   * Casts 6 cardinal rays (+/-X, +/-Y, +/-Z) and requires >= 5 odd-parity backface votes
   * so 3-walled open bays and open-entrance buildings are NEVER falsely rejected.
   * @param {THREE.Vector3} point
   * @returns {boolean}
   */
  isPointInsideSolid(point) {
    if (this.entries.length === 0 || !this.bounds.containsPoint(point)) return false;

    const rc = this._raycaster;
    rc.near = 1e-4;
    rc.far = Infinity;
    const scratch = [];

    for (let i = 0; i < this.entries.length; i++) {
      const entry = this.entries[i];
      if (!entry.box.containsPoint(point)) continue;
      if (isBackSideOnlyMesh(entry.mesh)) continue;
      if (entry.box.max.y - entry.box.min.y < 0.08) continue;

      const proxy = (entry.mesh.isSkinnedMesh || hasActiveMorphTargets(entry.mesh)) ? getEntryProxy(entry) : null;
      let insideVotes = 0;

      for (let d = 0; d < CARDINAL_DIRS_6.length; d++) {
        const dir = CARDINAL_DIRS_6[d];
        rc.ray.origin.copy(point);
        rc.ray.direction.copy(dir);
        scratch.length = 0;
        walkRaycast(entry.mesh, proxy, rc, scratch, false, entry.solidMatMask);
        if (scratch.length === 0) continue;

        if (scratch.length > 1) {
          scratch.sort((a, b) => a.distance - b.distance);
        }
        let uniqueHits = 1;
        let prevDist = scratch[0].distance;
        for (let k = 1; k < scratch.length; k++) {
          if (scratch[k].distance - prevDist > 1e-3) {
            uniqueHits++;
            prevDist = scratch[k].distance;
          }
        }

        if (uniqueHits % 2 === 1) {
          const outwardNormal = this.normal(scratch[0], null);
          if (outwardNormal.dot(dir) > 0.01) {
            insideVotes++;
          }
        }
      }

      if (insideVotes === 6) {
        return true;
      }
    }

    return false;
  }
}

/**
 * Lightweight frame-reusable obstacle geometry cache.
 * Prevents rebuilding world matrices and WalkGeometry 240 times/sec during Move-drag or wheel bursts.
 */
export class WalkObstacleScene {
  /**
   * @param {() => (THREE.Object3D | Iterable<THREE.Object3D>)} getRoots
   * @param {number} [ttlMs=16]
   */
  constructor(getRoots, ttlMs = 16) {
    this._getRoots = getRoots;
    this._ttlMs = Math.max(0, ttlMs);
    /** @type {WalkGeometry | null} */
    this._geometry = null;
    this._lastRefreshMs = -Infinity;
  }

  /**
   * Returns a cached WalkGeometry, refreshing if older than `ttlMs` or invalidated.
   * @param {number} [nowMs]
   * @returns {WalkGeometry}
   */
  getGeometry(nowMs = Date.now()) {
    if (!this._geometry || nowMs - this._lastRefreshMs >= this._ttlMs) {
      const roots = typeof this._getRoots === 'function' ? this._getRoots() : [];
      this._geometry = WalkGeometry.fromRoots(roots);
      this._lastRefreshMs = nowMs;
    }
    return this._geometry;
  }

  invalidate() {
    this._geometry = null;
    this._lastRefreshMs = -Infinity;
  }
}

/**
 * Checks whether a human-sized capsule centered at eye-level `position` has full obstacle clearance.
 * Uses exact BVH capsule-vs-triangle overlap testing plus 6-axis solid-mesh containment checks
 * at both torso and head elevations.
 *
 * @param {THREE.Vector3} position
 * @param {WalkGeometry | null | undefined} geometry
 * @param {{ eyeHeight?: number, bodyRadius?: number, floorY?: number, maxStepHeight?: number }} [options={}]
 * @returns {boolean}
 */
export function isBodyClear(position, geometry, options = {}) {
  const eyeHeight = options.eyeHeight ?? 1.65;
  const floorY = options.floorY ?? 0;
  const radius = options.bodyRadius ?? Math.max(0.16, eyeHeight * 0.22);
  const maxStepHeight = options.maxStepHeight ?? Math.min(0.28, eyeHeight * 0.17);

  if (!position || !Number.isFinite(position.x) || !Number.isFinite(position.y) || !Number.isFinite(position.z)) {
    return false;
  }
  if (position.y < floorY + eyeHeight - 1e-4) {
    return false;
  }
  if (!geometry || geometry.entries.length === 0) {
    return true;
  }

  // 1. Exact capsule-vs-BVH clearance check across body spine
  computeBodyCapsule(position, eyeHeight, radius, maxStepHeight, _segA, _segB);
  const contacts = geometry.capsuleContacts(_segA, _segB, radius * 0.96, []);
  if (contacts.length > 0) {
    return false;
  }

  // 2. 6-ray solid-mesh containment check at both torso and head
  _torsoPt.set(position.x, position.y - 0.45 * eyeHeight, position.z);
  if (geometry.isPointInsideSolid(_torsoPt)) {
    return false;
  }
  _headPt.set(position.x, position.y, position.z);
  if (geometry.isPointInsideSolid(_headPt)) {
    return false;
  }

  return true;
}

/**
 * Queries the minimum contact distance of the body capsule at `eyePos`, returning Infinity if clear.
 */
function minCapsuleContactDist(eyePos, eyeHeight, radius, maxStepHeight, geometry, nearbyEntries, scratchContacts) {
  computeBodyCapsule(eyePos, eyeHeight, radius, maxStepHeight, _segA, _segB);
  scratchContacts.length = 0;
  geometry.capsuleContacts(_segA, _segB, radius, scratchContacts, nearbyEntries);
  let minD = Infinity;
  for (let i = 0; i < scratchContacts.length; i++) {
    if (scratchContacts[i].dist < minD) minD = scratchContacts[i].dist;
  }
  return minD;
}

/**
 * Resolves a desired 3D eye-level displacement using exact BVH capsule-vs-triangle collision,
 * anti-tunneling sub-stepping, smooth wall sliding, walkable campus plinth step-up,
 * ceiling/equipment-top vertical stops, and post-substep anti-wedge verification.
 *
 * @param {THREE.Vector3} position Current eye-level position
 * @param {THREE.Vector3} delta Desired displacement vector
 * @param {Array<THREE.Mesh> | WalkGeometry} meshes Obstacle meshes or pre-built WalkGeometry
 * @param {{ eyeHeight?: number, floorY?: number, bodyRadius?: number, wallSlide?: boolean, maxStepHeight?: number }} [options={}]
 * @returns {{ displacement: THREE.Vector3, blocked: boolean, blockedHorizontal: boolean, blockedVertical: boolean, hitNormal: THREE.Vector3 | null }}
 */
export function resolveWalkDisplacement(position, delta, meshes, options = {}) {
  const eyeHeight = options.eyeHeight ?? 1.65;
  const floorY = options.floorY ?? 0;
  const radius = options.bodyRadius ?? Math.max(0.16, eyeHeight * 0.22);
  const wallSlide = options.wallSlide !== false;
  const maxStepHeight = options.maxStepHeight ?? Math.min(0.28, eyeHeight * 0.17);

  const minFloorEyeY = floorY + eyeHeight;

  if (!delta || delta.lengthSq() < 1e-14) {
    return {
      displacement: new THREE.Vector3(0, 0, 0),
      blocked: false,
      blockedHorizontal: false,
      blockedVertical: false,
      hitNormal: null,
    };
  }

  // Sub-stepping with hard upper clamp so tunneling is mathematically impossible even on huge synthetic deltas
  const maxStep = Math.max(radius * 0.45, 0.04);
  const maxTotalDisp = 64 * maxStep;
  const rawLen = delta.length();
  const clampedDelta = delta.clone();
  if (rawLen > maxTotalDisp) {
    clampedDelta.multiplyScalar(maxTotalDisp / rawLen);
  }
  const clampedLen = Math.min(rawLen, maxTotalDisp);
  const substeps = Math.min(64, Math.max(1, Math.ceil(clampedLen / maxStep)));

  // Broad-phase prune once over the entire swept displacement + body height + generous margin
  const horizPad = radius * 3;
  const sweptBox = new THREE.Box3(
    new THREE.Vector3(
      Math.min(position.x, position.x + clampedDelta.x) - horizPad,
      Math.min(position.y, position.y + clampedDelta.y) - eyeHeight - maxStepHeight - radius,
      Math.min(position.z, position.z + clampedDelta.z) - horizPad
    ),
    new THREE.Vector3(
      Math.max(position.x, position.x + clampedDelta.x) + horizPad,
      Math.max(position.y, position.y + clampedDelta.y) + eyeHeight * 0.25 + maxStepHeight + radius,
      Math.max(position.z, position.z + clampedDelta.z) + horizPad
    )
  );

  const geometry =
    meshes instanceof WalkGeometry
      ? meshes
      : new WalkGeometry(Array.isArray(meshes) ? meshes : [], sweptBox);

  // Prune entries once from pre-built WalkGeometry as well
  const nearbyEntries = [];
  for (let i = 0; i < geometry.entries.length; i++) {
    if (sweptBox.intersectsBox(geometry.entries[i].box)) {
      nearbyEntries.push(geometry.entries[i]);
    }
  }

  // Fast path when no obstacle meshes intersect the swept volume
  if (nearbyEntries.length === 0) {
    const disp = clampedDelta.clone();
    let blockedVertical = false;
    let hitNormal = null;
    if (disp.y < 0 && position.y + disp.y < minFloorEyeY) {
      disp.y = position.y > minFloorEyeY ? minFloorEyeY - position.y : 0;
      blockedVertical = true;
      hitNormal = new THREE.Vector3(0, 1, 0);
    }
    return {
      displacement: disp,
      blocked: blockedVertical,
      blockedHorizontal: false,
      blockedVertical,
      hitNormal,
    };
  }

  const stepDx = clampedDelta.x / substeps;
  const stepDy = clampedDelta.y / substeps;
  const stepDz = clampedDelta.z / substeps;
  const hasHorizStep = Math.hypot(stepDx, stepDz) > 1e-8;

  const currentPos = position.clone();
  const prevPos = new THREE.Vector3();
  const cand = new THREE.Vector3();
  const contacts = [];
  const safetyContacts = [];

  let blockedHorizontal = false;
  let blockedVertical = false;
  /** @type {THREE.Vector3 | null} */
  let lastHitNormal = null;

  for (let s = 0; s < substeps; s++) {
    prevPos.copy(currentPos);
    cand.set(currentPos.x + stepDx, currentPos.y + stepDy, currentPos.z + stepDz);

    let subBlockedH = false;
    let subBlockedV = false;
    let stopNoSlideH = false;

    // ------------------------------------------------------------------
    // 1. Exact BVH Capsule-vs-Triangle Depenetration (up to 6 iterations)
    // ------------------------------------------------------------------
    for (let iter = 0; iter < 6; iter++) {
      computeBodyCapsule(cand, eyeHeight, radius, maxStepHeight, _segA, _segB);
      contacts.length = 0;
      geometry.capsuleContacts(_segA, _segB, radius, contacts, nearbyEntries);
      if (contacts.length === 0) break;

      let deepestWall = null;
      let deepestWallPen = 0;
      let deepestCeil = null;
      let deepestCeilPen = 0;
      let deepestTop = null;
      let deepestTopPen = 0;

      for (let i = 0; i < contacts.length; i++) {
        const c = contacts[i];
        const pen = radius - c.dist;
        if (pen <= 1e-6) continue;
        const ny = c.normal.y;
        if (Math.abs(ny) < 0.72) {
          if (pen > deepestWallPen) {
            deepestWallPen = pen;
            deepestWall = c;
          }
        } else if (ny <= -0.72) {
          if (pen > deepestCeilPen) {
            deepestCeilPen = pen;
            deepestCeil = c;
          }
        } else {
          if (pen > deepestTopPen) {
            deepestTopPen = pen;
            deepestTop = c;
          }
        }
      }

      if (!deepestWall && !deepestCeil && !deepestTop) break;

      // Resolve horizontal wall contact
      if (deepestWall) {
        if (!hasHorizStep && stepDy > 1e-7 && deepestWall.normal.y < -0.1) {
          // Pure upward movement grazing the side of an overhead pipe/overhang: block upward, do not shunt sideways
          subBlockedV = true;
          lastHitNormal = deepestWall.normal;
          cand.y = prevPos.y;
        } else if (!hasHorizStep && stepDy < -1e-7 && deepestWall.normal.y > 0.1) {
          // Pure downward movement grazing the edge of equipment below: stop downward, do not shunt sideways
          subBlockedV = true;
          lastHitNormal = deepestWall.normal;
          cand.y = prevPos.y;
        } else {
          subBlockedH = true;
          lastHitNormal = deepestWall.normal;

          if (!wallSlide && hasHorizStep && !stopNoSlideH) {
            // Binary search exact horizontal stopping point right at contact surface
            let lo = 0;
            let hi = 1;
            for (let b = 0; b < 5; b++) {
              const mid = 0.5 * (lo + hi);
              _testPos.set(prevPos.x + stepDx * mid, cand.y, prevPos.z + stepDz * mid);
              const dMin = minCapsuleContactDist(_testPos, eyeHeight, radius, maxStepHeight, geometry, nearbyEntries, safetyContacts);
              if (dMin < radius - 1e-4) {
                hi = mid;
              } else {
                lo = mid;
              }
            }
            cand.x = prevPos.x + stepDx * lo;
            cand.z = prevPos.z + stepDz * lo;
            stopNoSlideH = true;
          } else {
            const hLen = Math.hypot(deepestWall.normal.x, deepestWall.normal.z);
            if (hLen > 1e-5) {
              const push = deepestWallPen + 1e-4;
              cand.x += (deepestWall.normal.x / hLen) * push;
              cand.z += (deepestWall.normal.z / hLen) * push;
            } else {
              cand.x = prevPos.x;
              cand.z = prevPos.z;
            }
          }
        }
      }

      // Resolve ceiling / overhead beam / sloped underside contact (n.y <= -0.72)
      if (deepestCeil) {
        lastHitNormal = deepestCeil.normal;
        const push = deepestCeilPen + 1e-4;
        const n = deepestCeil.normal;
        if (stepDy > 1e-7) {
          subBlockedV = true;
          // Stop vertically under overhead pipe/ceiling without shunting horizontally past it
          cand.y = Math.max(prevPos.y, cand.y - push / Math.max(0.72, -n.y));
          if (!hasHorizStep) {
            cand.x = prevPos.x;
            cand.z = prevPos.z;
          }
        } else {
          // Walking horizontally into a low overhang/sloped underside: push horizontally if pushing down would hit floor
          const nextY = cand.y + n.y * push;
          if (nextY >= minFloorEyeY) {
            subBlockedV = true;
            cand.addScaledVector(n, push);
          } else {
            subBlockedH = true;
            const hLen = Math.hypot(n.x, n.z);
            if (hLen > 0.08 && wallSlide) {
              cand.x += (n.x / hLen) * (push / Math.max(0.25, hLen));
              cand.z += (n.z / hLen) * (push / Math.max(0.25, hLen));
            } else {
              cand.x = prevPos.x;
              cand.z = prevPos.z;
            }
          }
        }
      }

      // Resolve floor / equipment-top / sloped solar panel top contact (n.y >= 0.72)
      if (deepestTop) {
        lastHitNormal = deepestTop.normal;
        const push = deepestTopPen + 1e-4;
        const n = deepestTop.normal;
        if (stepDy < -1e-7) {
          subBlockedV = true;
          cand.y += push / Math.max(0.72, n.y);
        } else {
          const hLen = Math.hypot(n.x, n.z);
          if (hLen > 0.08) {
            // Sloped obstacle (e.g. tilted solar panel) hit during horizontal or W+E travel
            subBlockedH = true;
            if (!wallSlide) {
              cand.x = prevPos.x;
              cand.z = prevPos.z;
            } else if (stepDy > 1e-7) {
              subBlockedV = true;
              cand.addScaledVector(n, push);
            } else {
              cand.x += (n.x / hLen) * (push / Math.max(0.25, hLen));
              cand.z += (n.z / hLen) * (push / Math.max(0.25, hLen));
            }
          } else {
            // Flat surface embedded inside torso height: stop horizontal advance
            subBlockedH = true;
            cand.x = prevPos.x;
            cand.z = prevPos.z;
          }
        }
      }
    }

    // ------------------------------------------------------------------
    // 2. Downward Foot Collision (stepDy < 0) & Walkable Plinth Step-Up
    // ------------------------------------------------------------------
    if (stepDy < -1e-8) {
      // Prevent feet from sinking into solid equipment tops during Q (Down)
      const prevFeetY = prevPos.y - eyeHeight;
      const candFeetY = cand.y - eyeHeight;
      const rayStartY = prevFeetY + maxStepHeight + 0.02;
      const rayLen = Math.max(0.05, rayStartY - candFeetY);
      let highestTopY = -Infinity;
      let topNormal = null;

      for (let i = 0; i < SUPPORT_OFFSETS.length; i++) {
        const [ox, oz] = SUPPORT_OFFSETS[i];
        _tmpOrigin.set(cand.x + ox * radius, rayStartY, cand.z + oz * radius);
        const hit = geometry.closestHit(_tmpOrigin, DOWN_DIR, rayLen, nearbyEntries);
        if (!hit) continue;
        const hitY = rayStartY - hit.distance;
        if (hitY > candFeetY && hitY <= prevFeetY + maxStepHeight + 0.02 && hitY > highestTopY) {
          highestTopY = hitY;
          topNormal = geometry.normal(hit, DOWN_DIR);
        }
      }

      if (highestTopY > -Infinity) {
        cand.y = Math.max(cand.y, highestTopY + eyeHeight);
        subBlockedV = true;
        if (topNormal) lastHitNormal = topNormal;
      }
    } else if (stepDy <= 1e-8) {
      // Walkable campus plinth step-up & ground settling when near floor
      const prevFeetY = prevPos.y - eyeHeight;
      if (prevFeetY <= floorY + maxStepHeight + 0.06) {
        const rayStartY = Math.max(cand.y - eyeHeight, floorY) + maxStepHeight + 0.02;
        const rayLen = Math.max(maxStepHeight + 0.08, rayStartY - floorY + 0.02);
        let bestWalkY = -Infinity;

        for (let i = 0; i < SUPPORT_OFFSETS.length; i++) {
          const [ox, oz] = SUPPORT_OFFSETS[i];
          _tmpOrigin.set(cand.x + ox * radius, rayStartY, cand.z + oz * radius);
          const hit = geometry.closestHit(_tmpOrigin, DOWN_DIR, rayLen, nearbyEntries);
          if (!hit) continue;
          const n = geometry.normal(hit, DOWN_DIR);
          if (n.y <= 0.72) continue;
          const surfY = rayStartY - hit.distance;
          if (surfY >= floorY - 0.02 && surfY <= floorY + maxStepHeight + 0.04 && surfY > bestWalkY) {
            bestWalkY = surfY;
          }
        }

        const targetFeetY = bestWalkY > -Infinity ? Math.max(floorY, bestWalkY) : floorY;
        const targetEyeY = targetFeetY + eyeHeight;
        if (Math.abs(targetEyeY - cand.y) > 1e-4) {
          _testPos.set(cand.x, targetEyeY, cand.z);
          const clearDist = minCapsuleContactDist(
            _testPos, eyeHeight, radius * 0.96, maxStepHeight, geometry, nearbyEntries, safetyContacts
          );
          if (clearDist >= radius * 0.96) {
            cand.y = targetEyeY;
          }
        }
      }
    }

    // Hard floor clamp: never sink below floorY + eyeHeight
    if (cand.y < minFloorEyeY) {
      cand.y = prevPos.y > minFloorEyeY ? minFloorEyeY : prevPos.y;
      if (stepDy < -1e-8) {
        subBlockedV = true;
        if (!lastHitNormal) lastHitNormal = new THREE.Vector3(0, 1, 0);
      }
    }

    // ------------------------------------------------------------------
    // 3. Post-substep anti-wedge safety check (radius * 0.92)
    // ------------------------------------------------------------------
    const safetyRadius = radius * 0.92;
    const candMinDist = minCapsuleContactDist(cand, eyeHeight, safetyRadius, maxStepHeight, geometry, nearbyEntries, safetyContacts);
    if (candMinDist < safetyRadius) {
      const prevMinDist = minCapsuleContactDist(prevPos, eyeHeight, safetyRadius, maxStepHeight, geometry, nearbyEntries, safetyContacts);
      // Reject if this substep created new penetration or worsened existing penetration
      if (prevMinDist >= safetyRadius || candMinDist < prevMinDist - 1e-4) {
        // First try reverting horizontal only (keeping vertical)
        _testPos.set(prevPos.x, cand.y, prevPos.z);
        const horizRevertedDist = minCapsuleContactDist(
          _testPos, eyeHeight, safetyRadius, maxStepHeight, geometry, nearbyEntries, safetyContacts
        );
        if (horizRevertedDist >= safetyRadius || horizRevertedDist >= prevMinDist - 1e-4) {
          cand.x = prevPos.x;
          cand.z = prevPos.z;
          subBlockedH = true;
        } else {
          // Try reverting vertical only
          _testPos.set(cand.x, prevPos.y, cand.z);
          const vertRevertedDist = minCapsuleContactDist(
            _testPos, eyeHeight, safetyRadius, maxStepHeight, geometry, nearbyEntries, safetyContacts
          );
          if (vertRevertedDist >= safetyRadius || vertRevertedDist >= prevMinDist - 1e-4) {
            cand.y = prevPos.y;
            subBlockedV = true;
          } else {
            cand.copy(prevPos);
            if (hasHorizStep) subBlockedH = true;
            if (Math.abs(stepDy) > 1e-8) subBlockedV = true;
          }
        }
      }
    }

    currentPos.copy(cand);
    if (subBlockedH) blockedHorizontal = true;
    if (subBlockedV) blockedVertical = true;
  }

  return {
    displacement: currentPos.sub(position),
    blocked: blockedHorizontal || blockedVertical,
    blockedHorizontal,
    blockedVertical,
    hitNormal: lastHitNormal ? lastHitNormal.clone() : null,
  };
}
