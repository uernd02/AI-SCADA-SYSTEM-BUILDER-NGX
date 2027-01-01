import * as THREE from 'three';

const LEAF_SIZE = 8;
const MAX_DEPTH = 32;
const AABB_EPS = 1e-5;
const UV_EPS = 1e-6;
const DET_EPS = 1e-16;
const TRI_AREA_EPS = 1e-24;
const MATRIX_DET_EPS = 1e-18;

/** @type {WeakMap<THREE.BufferGeometry, { posAttr: any, posVersion: number, idxAttr: any, idxVersion: number, drawStart: number, drawCount: number, groupsSig: string, bvh: object | null }>} */
const bvhCache = new WeakMap();

const _instanceMatrix = new THREE.Matrix4();
const _worldMatrix = new THREE.Matrix4();
const _invMatrix = new THREE.Matrix4();
const _localOrigin = new THREE.Vector3();
const _localDirPoint = new THREE.Vector3();
const _localDir = new THREE.Vector3();
const _stack = new Int32Array(128);

// Scratch vectors for exact segment-vs-triangle and capsule BVH queries (zero hot-loop allocations)
const _wA = new THREE.Vector3();
const _wB = new THREE.Vector3();
const _wC = new THREE.Vector3();
const _segPt = new THREE.Vector3();
const _triPt = new THREE.Vector3();
const _segMid = new THREE.Vector3();
const _e1 = new THREE.Vector3();
const _e2 = new THREE.Vector3();
const _triN = new THREE.Vector3();
const _candSegPt = new THREE.Vector3();
const _candTriPt = new THREE.Vector3();
const _ab = new THREE.Vector3();
const _ac = new THREE.Vector3();
const _ap = new THREE.Vector3();
const _bp = new THREE.Vector3();
const _cp = new THREE.Vector3();
const _d1 = new THREE.Vector3();
const _d2 = new THREE.Vector3();
const _r = new THREE.Vector3();
const _segDir = new THREE.Vector3();
const _h = new THREE.Vector3();
const _s = new THREE.Vector3();
const _q = new THREE.Vector3();

/**
 * Checks whether a mesh has active morph target influences affecting positions.
 * @param {THREE.Mesh} mesh
 * @returns {boolean}
 */
export function hasActiveMorphTargets(mesh) {
  const influences = mesh?.morphTargetInfluences;
  if (!Array.isArray(influences) || influences.length === 0) return false;
  const morphPositions = mesh.geometry?.morphAttributes?.position;
  if (!Array.isArray(morphPositions) || morphPositions.length === 0) return false;
  for (let i = 0; i < influences.length; i++) {
    if (Math.abs(influences[i]) > 1e-6) return true;
  }
  return false;
}

/**
 * Computes active draw range bounds in index/vertex space.
 * @param {THREE.BufferGeometry} geometry
 * @param {THREE.BufferAttribute} posAttr
 * @param {THREE.BufferAttribute | null} idxAttr
 */
function getDrawBounds(geometry, posAttr, idxAttr) {
  const totalCount = idxAttr ? idxAttr.count : posAttr.count;
  const drawRange = geometry.drawRange;
  const drawStart = Math.max(0, Math.floor(drawRange?.start ?? 0));
  const rawCount = drawRange?.count ?? Infinity;
  const drawEnd = Math.min(
    totalCount,
    drawStart + (Number.isFinite(rawCount) ? Math.max(0, Math.floor(rawCount)) : totalCount)
  );
  const drawCount = Math.max(0, drawEnd - drawStart);
  return { drawStart, drawEnd, drawCount };
}

/**
 * Computes a lightweight signature of geometry.groups for BVH cache invalidation.
 * @param {Array<{ start: number, count: number, materialIndex?: number }> | undefined} groups
 * @returns {string}
 */
function getGroupsSignature(groups) {
  if (!Array.isArray(groups) || groups.length === 0) return '';
  let sig = String(groups.length);
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    sig += `:${g.start},${g.count},${g.materialIndex ?? 0}`;
  }
  return sig;
}

/**
 * Resolves the materialIndex for a triangle starting at `base` using geometry.groups.
 */
function resolveTriangleMaterialIndex(groups, base) {
  if (!Array.isArray(groups) || groups.length === 0) return 0;
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    if (base >= g.start && base < g.start + g.count) {
      return g.materialIndex ?? 0;
    }
  }
  return 0;
}

/**
 * Builds a compact local-space BVH tree for a BufferGeometry.
 * Stores packed triangle vertex coordinates, indices, material indices, and root bounds.
 * @param {THREE.BufferGeometry} geometry
 * @returns {object | null}
 */
function buildGeometryBVH(geometry) {
  const posAttr = geometry?.getAttribute?.('position');
  if (!posAttr || posAttr.count < 3) return null;

  const idxAttr = geometry.index ?? null;
  if (idxAttr && idxAttr.count < 3) return null;

  const { drawStart, drawEnd } = getDrawBounds(geometry, posAttr, idxAttr);
  const maxTriCount = Math.floor(Math.max(0, drawEnd - drawStart) / 3);
  if (maxTriCount <= 0) return null;

  const groups = geometry.groups;
  const hasGroups = Array.isArray(groups) && groups.length > 0;

  const rawVerts = new Float32Array(maxTriCount * 9);
  const rawIndices = new Uint32Array(maxTriCount * 3);
  const rawFaceIds = new Uint32Array(maxTriCount);
  const rawMatIndices = new Uint16Array(maxTriCount);
  const centroids = new Float32Array(maxTriCount * 3);
  const triMin = new Float32Array(maxTriCount * 3);
  const triMax = new Float32Array(maxTriCount * 3);

  let validCount = 0;
  const vertCount = posAttr.count;

  let rootMinX = Infinity;
  let rootMinY = Infinity;
  let rootMinZ = Infinity;
  let rootMaxX = -Infinity;
  let rootMaxY = -Infinity;
  let rootMaxZ = -Infinity;

  for (let t = 0; t < maxTriCount; t++) {
    const base = drawStart + t * 3;
    const i0 = idxAttr ? idxAttr.getX(base) : base;
    const i1 = idxAttr ? idxAttr.getX(base + 1) : base + 1;
    const i2 = idxAttr ? idxAttr.getX(base + 2) : base + 2;

    if (
      i0 < 0 || i1 < 0 || i2 < 0 ||
      i0 >= vertCount || i1 >= vertCount || i2 >= vertCount
    ) {
      continue;
    }

    const ax = posAttr.getX(i0);
    const ay = posAttr.getY(i0);
    const az = posAttr.getZ(i0);
    const bx = posAttr.getX(i1);
    const by = posAttr.getY(i1);
    const bz = posAttr.getZ(i1);
    const cx = posAttr.getX(i2);
    const cy = posAttr.getY(i2);
    const cz = posAttr.getZ(i2);

    if (
      !Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(az) ||
      !Number.isFinite(bx) || !Number.isFinite(by) || !Number.isFinite(bz) ||
      !Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(cz)
    ) {
      continue;
    }

    // Reject zero-area degenerate triangles while preserving micro-scale local geometries
    const e1x = bx - ax;
    const e1y = by - ay;
    const e1z = bz - az;
    const e2x = cx - ax;
    const e2y = cy - ay;
    const e2z = cz - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    if (nx * nx + ny * ny + nz * nz < TRI_AREA_EPS) {
      continue;
    }

    const vOff = validCount * 9;
    rawVerts[vOff] = ax;
    rawVerts[vOff + 1] = ay;
    rawVerts[vOff + 2] = az;
    rawVerts[vOff + 3] = bx;
    rawVerts[vOff + 4] = by;
    rawVerts[vOff + 5] = bz;
    rawVerts[vOff + 6] = cx;
    rawVerts[vOff + 7] = cy;
    rawVerts[vOff + 8] = cz;

    const iOff = validCount * 3;
    rawIndices[iOff] = i0;
    rawIndices[iOff + 1] = i1;
    rawIndices[iOff + 2] = i2;
    rawFaceIds[validCount] = t;
    rawMatIndices[validCount] = hasGroups ? resolveTriangleMaterialIndex(groups, base) : 0;

    centroids[iOff] = (ax + bx + cx) * (1 / 3);
    centroids[iOff + 1] = (ay + by + cy) * (1 / 3);
    centroids[iOff + 2] = (az + bz + cz) * (1 / 3);

    const tMinX = Math.min(ax, bx, cx);
    const tMinY = Math.min(ay, by, cy);
    const tMinZ = Math.min(az, bz, cz);
    const tMaxX = Math.max(ax, bx, cx);
    const tMaxY = Math.max(ay, by, cy);
    const tMaxZ = Math.max(az, bz, cz);

    triMin[iOff] = tMinX;
    triMin[iOff + 1] = tMinY;
    triMin[iOff + 2] = tMinZ;
    triMax[iOff] = tMaxX;
    triMax[iOff + 1] = tMaxY;
    triMax[iOff + 2] = tMaxZ;

    if (tMinX < rootMinX) rootMinX = tMinX;
    if (tMinY < rootMinY) rootMinY = tMinY;
    if (tMinZ < rootMinZ) rootMinZ = tMinZ;
    if (tMaxX > rootMaxX) rootMaxX = tMaxX;
    if (tMaxY > rootMaxY) rootMaxY = tMaxY;
    if (tMaxZ > rootMaxZ) rootMaxZ = tMaxZ;

    validCount++;
  }

  if (validCount === 0) return null;

  const order = new Uint32Array(validCount);
  for (let i = 0; i < validCount; i++) order[i] = i;

  const maxNodes = Math.max(1, validCount * 2);
  const nodeBounds = new Float32Array(maxNodes * 6);
  const nodeLeftOrStart = new Int32Array(maxNodes);
  const nodeRightOrNegCount = new Int32Array(maxNodes);
  let nodeCount = 0;

  function buildNode(start, count, depth) {
    const nodeIdx = nodeCount++;
    const bOff = nodeIdx * 6;

    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;

    let cMinX = Infinity;
    let cMinY = Infinity;
    let cMinZ = Infinity;
    let cMaxX = -Infinity;
    let cMaxY = -Infinity;
    let cMaxZ = -Infinity;

    const end = start + count;
    for (let i = start; i < end; i++) {
      const t = order[i];
      const o = t * 3;
      if (triMin[o] < minX) minX = triMin[o];
      if (triMin[o + 1] < minY) minY = triMin[o + 1];
      if (triMin[o + 2] < minZ) minZ = triMin[o + 2];
      if (triMax[o] > maxX) maxX = triMax[o];
      if (triMax[o + 1] > maxY) maxY = triMax[o + 1];
      if (triMax[o + 2] > maxZ) maxZ = triMax[o + 2];

      const cx = centroids[o];
      const cy = centroids[o + 1];
      const cz = centroids[o + 2];
      if (cx < cMinX) cMinX = cx;
      if (cy < cMinY) cMinY = cy;
      if (cz < cMinZ) cMinZ = cz;
      if (cx > cMaxX) cMaxX = cx;
      if (cy > cMaxY) cMaxY = cy;
      if (cz > cMaxZ) cMaxZ = cz;
    }

    nodeBounds[bOff] = minX - AABB_EPS;
    nodeBounds[bOff + 1] = minY - AABB_EPS;
    nodeBounds[bOff + 2] = minZ - AABB_EPS;
    nodeBounds[bOff + 3] = maxX + AABB_EPS;
    nodeBounds[bOff + 4] = maxY + AABB_EPS;
    nodeBounds[bOff + 5] = maxZ + AABB_EPS;

    if (count <= LEAF_SIZE || depth >= MAX_DEPTH) {
      nodeLeftOrStart[nodeIdx] = start;
      nodeRightOrNegCount[nodeIdx] = -count;
      return nodeIdx;
    }

    const ex = cMaxX - cMinX;
    const ey = cMaxY - cMinY;
    const ez = cMaxZ - cMinZ;
    let axis = 0;
    let extent = ex;
    if (ey > extent) {
      axis = 1;
      extent = ey;
    }
    if (ez > extent) {
      axis = 2;
      extent = ez;
    }

    let mid = start + (count >> 1);
    if (extent > 1e-12) {
      const splitVal =
        axis === 0 ? (cMinX + cMaxX) * 0.5 :
        axis === 1 ? (cMinY + cMaxY) * 0.5 :
        (cMinZ + cMaxZ) * 0.5;

      let left = start;
      let right = end - 1;
      while (left <= right) {
        const c = centroids[order[left] * 3 + axis];
        if (c < splitVal) {
          left++;
        } else {
          const tmp = order[left];
          order[left] = order[right];
          order[right] = tmp;
          right--;
        }
      }

      if (left > start && left < end) {
        mid = left;
      }
    }

    const leftChild = buildNode(start, mid - start, depth + 1);
    const rightChild = buildNode(mid, end - mid, depth + 1);
    nodeLeftOrStart[nodeIdx] = leftChild;
    nodeRightOrNegCount[nodeIdx] = rightChild;
    return nodeIdx;
  }

  buildNode(0, validCount, 0);

  // Reorder triangle data into contiguous leaf order for cache locality
  const triVerts = new Float32Array(validCount * 9);
  const triIndices = new Uint32Array(validCount * 3);
  const triFaceIds = new Uint32Array(validCount);
  const triMatIndex = new Uint16Array(validCount);

  for (let i = 0; i < validCount; i++) {
    const src = order[i];
    const srcV = src * 9;
    const dstV = i * 9;
    triVerts[dstV] = rawVerts[srcV];
    triVerts[dstV + 1] = rawVerts[srcV + 1];
    triVerts[dstV + 2] = rawVerts[srcV + 2];
    triVerts[dstV + 3] = rawVerts[srcV + 3];
    triVerts[dstV + 4] = rawVerts[srcV + 4];
    triVerts[dstV + 5] = rawVerts[srcV + 5];
    triVerts[dstV + 6] = rawVerts[srcV + 6];
    triVerts[dstV + 7] = rawVerts[srcV + 7];
    triVerts[dstV + 8] = rawVerts[srcV + 8];

    const srcI = src * 3;
    const dstI = i * 3;
    triIndices[dstI] = rawIndices[srcI];
    triIndices[dstI + 1] = rawIndices[srcI + 1];
    triIndices[dstI + 2] = rawIndices[srcI + 2];
    triFaceIds[i] = rawFaceIds[src];
    triMatIndex[i] = rawMatIndices[src];
  }

  return {
    nodeBounds: nodeBounds.subarray(0, nodeCount * 6),
    nodeLeftOrStart: nodeLeftOrStart.subarray(0, nodeCount),
    nodeRightOrNegCount: nodeRightOrNegCount.subarray(0, nodeCount),
    rootBounds: new Float32Array([rootMinX, rootMinY, rootMinZ, rootMaxX, rootMaxY, rootMaxZ]),
    triVerts,
    triIndices,
    triFaceIds,
    triMatIndex,
    triCount: validCount,
  };
}

/**
 * Retrieves or builds the cached local-space BVH for a BufferGeometry.
 * Automatically invalidates when position/index version, drawRange, or groups change.
 * @param {THREE.BufferGeometry} geometry
 * @returns {object | null}
 */
export function getGeometryBVH(geometry) {
  if (!geometry) return null;
  const posAttr = geometry.getAttribute?.('position');
  if (!posAttr || posAttr.count < 3) return null;

  const idxAttr = geometry.index ?? null;
  const posVersion = posAttr.version ?? 0;
  const idxVersion = idxAttr ? (idxAttr.version ?? 0) : -1;
  const { drawStart, drawCount } = getDrawBounds(geometry, posAttr, idxAttr);
  if (drawCount < 3) return null;
  const groupsSig = getGroupsSignature(geometry.groups);

  const cached = bvhCache.get(geometry);
  if (
    cached &&
    cached.posAttr === posAttr &&
    cached.posVersion === posVersion &&
    cached.idxAttr === idxAttr &&
    cached.idxVersion === idxVersion &&
    cached.drawStart === drawStart &&
    cached.drawCount === drawCount &&
    cached.groupsSig === groupsSig
  ) {
    return cached.bvh;
  }

  const bvh = buildGeometryBVH(geometry);
  bvhCache.set(geometry, {
    posAttr,
    posVersion,
    idxAttr,
    idxVersion,
    drawStart,
    drawCount,
    groupsSig,
    bvh,
  });
  return bvh;
}

/**
 * NaN-safe ray-AABB slab intersection returning entry distance tNear or Infinity on miss.
 */
function intersectBoxSlab(bounds, bOff, ox, oy, oz, dx, dy, dz, tMin, tMax) {
  let near = tMin;
  let far = tMax;

  if (Math.abs(dx) < 1e-18) {
    if (ox < bounds[bOff] || ox > bounds[bOff + 3]) return Infinity;
  } else {
    const inv = 1 / dx;
    let t1 = (bounds[bOff] - ox) * inv;
    let t2 = (bounds[bOff + 3] - ox) * inv;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > near) near = t1;
    if (t2 < far) far = t2;
    if (near > far) return Infinity;
  }

  if (Math.abs(dy) < 1e-18) {
    if (oy < bounds[bOff + 1] || oy > bounds[bOff + 4]) return Infinity;
  } else {
    const inv = 1 / dy;
    let t1 = (bounds[bOff + 1] - oy) * inv;
    let t2 = (bounds[bOff + 4] - oy) * inv;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > near) near = t1;
    if (t2 < far) far = t2;
    if (near > far) return Infinity;
  }

  if (Math.abs(dz) < 1e-18) {
    if (oz < bounds[bOff + 2] || oz > bounds[bOff + 5]) return Infinity;
  } else {
    const inv = 1 / dz;
    let t1 = (bounds[bOff + 2] - oz) * inv;
    let t2 = (bounds[bOff + 5] - oz) * inv;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > near) near = t1;
    if (t2 < far) far = t2;
    if (near > far) return Infinity;
  }

  return near;
}

/**
 * Traverses a local-space BVH against an unnormalized local ray whose parameter t matches world distance.
 * Performs double-sided Moller-Trumbore triangle intersection with zero hot-loop allocations in closestOnly mode.
 */
function intersectBVH(bvh, worldRay, worldMatrix, mesh, instanceId, near, far, outHits, closestOnly, solidMatMask) {
  if (Math.abs(worldMatrix.determinant()) < MATRIX_DET_EPS) return;
  _invMatrix.copy(worldMatrix).invert();

  // Preserve exact world-space parameterization t by NOT normalizing _localDir.
  _localOrigin.copy(worldRay.origin).applyMatrix4(_invMatrix);
  _localDirPoint.copy(worldRay.origin).add(worldRay.direction).applyMatrix4(_invMatrix);
  _localDir.subVectors(_localDirPoint, _localOrigin);

  const ox = _localOrigin.x;
  const oy = _localOrigin.y;
  const oz = _localOrigin.z;
  const dx = _localDir.x;
  const dy = _localDir.y;
  const dz = _localDir.z;

  const {
    nodeBounds,
    nodeLeftOrStart,
    nodeRightOrNegCount,
    triVerts,
    triIndices,
    triFaceIds,
    triMatIndex,
  } = bvh;

  let tMax = far;
  const rootHit = intersectBoxSlab(nodeBounds, 0, ox, oy, oz, dx, dy, dz, near, tMax);
  if (rootHit === Infinity) return;

  // Scalar accumulators for zero-allocation closestOnly traversal
  let bestTri = -1;
  let bestDist = Infinity;
  let bestNx = 0;
  let bestNy = 1;
  let bestNz = 0;

  let sp = 0;
  _stack[sp++] = 0;

  while (sp > 0) {
    const nodeIdx = _stack[--sp];
    const rc = nodeRightOrNegCount[nodeIdx];

    if (rc < 0) {
      const start = nodeLeftOrStart[nodeIdx];
      const count = -rc;
      const end = start + count;

      for (let t = start; t < end; t++) {
        if (solidMatMask && !solidMatMask[triMatIndex[t]]) continue;

        const vOff = t * 9;
        const ax = triVerts[vOff];
        const ay = triVerts[vOff + 1];
        const az = triVerts[vOff + 2];
        const e1x = triVerts[vOff + 3] - ax;
        const e1y = triVerts[vOff + 4] - ay;
        const e1z = triVerts[vOff + 5] - az;
        const e2x = triVerts[vOff + 6] - ax;
        const e2y = triVerts[vOff + 7] - ay;
        const e2z = triVerts[vOff + 8] - az;

        const hx = dy * e2z - dz * e2y;
        const hy = dz * e2x - dx * e2z;
        const hz = dx * e2y - dy * e2x;

        const det = e1x * hx + e1y * hy + e1z * hz;
        if (Math.abs(det) < DET_EPS) continue;

        const invDet = 1 / det;
        const sx = ox - ax;
        const sy = oy - ay;
        const sz = oz - az;

        const u = (sx * hx + sy * hy + sz * hz) * invDet;
        if (u < -UV_EPS || u > 1 + UV_EPS) continue;

        const qx = sy * e1z - sz * e1y;
        const qy = sz * e1x - sx * e1z;
        const qz = sx * e1y - sy * e1x;

        const v = (dx * qx + dy * qy + dz * qz) * invDet;
        if (v < -UV_EPS || u + v > 1 + UV_EPS) continue;

        const dist = (e2x * qx + e2y * qy + e2z * qz) * invDet;
        if (dist < near || dist > tMax) continue;

        let nx = e1y * e2z - e1z * e2y;
        let ny = e1z * e2x - e1x * e2z;
        let nz = e1x * e2y - e1y * e2x;
        const nLen = Math.hypot(nx, ny, nz);
        if (nLen > 1e-18) {
          const invN = 1 / nLen;
          nx *= invN;
          ny *= invN;
          nz *= invN;
        } else {
          nx = 0;
          ny = 1;
          nz = 0;
        }

        if (closestOnly) {
          bestTri = t;
          bestDist = dist;
          bestNx = nx;
          bestNy = ny;
          bestNz = nz;
          tMax = dist;
        } else {
          const iOff = t * 3;
          const hit = {
            distance: dist,
            point: new THREE.Vector3(
              worldRay.origin.x + worldRay.direction.x * dist,
              worldRay.origin.y + worldRay.direction.y * dist,
              worldRay.origin.z + worldRay.direction.z * dist
            ),
            face: {
              a: triIndices[iOff],
              b: triIndices[iOff + 1],
              c: triIndices[iOff + 2],
              normal: new THREE.Vector3(nx, ny, nz),
              materialIndex: triMatIndex[t],
            },
            faceIndex: triFaceIds[t],
            object: mesh,
          };
          if (instanceId !== null) hit.instanceId = instanceId;
          outHits.push(hit);
        }
      }
      continue;
    }

    // Internal node: visit nearer child first
    const leftChild = nodeLeftOrStart[nodeIdx];
    const rightChild = rc;
    const tLeft = intersectBoxSlab(nodeBounds, leftChild * 6, ox, oy, oz, dx, dy, dz, near, tMax);
    const tRight = intersectBoxSlab(nodeBounds, rightChild * 6, ox, oy, oz, dx, dy, dz, near, tMax);

    if (tLeft !== Infinity && tRight !== Infinity) {
      if (tLeft < tRight) {
        if (sp + 2 <= _stack.length) {
          _stack[sp++] = rightChild;
          _stack[sp++] = leftChild;
        }
      } else {
        if (sp + 2 <= _stack.length) {
          _stack[sp++] = leftChild;
          _stack[sp++] = rightChild;
        }
      }
    } else if (tLeft !== Infinity) {
      if (sp + 1 <= _stack.length) _stack[sp++] = leftChild;
    } else if (tRight !== Infinity) {
      if (sp + 1 <= _stack.length) _stack[sp++] = rightChild;
    }
  }

  if (closestOnly && bestTri >= 0) {
    const iOff = bestTri * 3;
    const hit = {
      distance: bestDist,
      point: new THREE.Vector3(
        worldRay.origin.x + worldRay.direction.x * bestDist,
        worldRay.origin.y + worldRay.direction.y * bestDist,
        worldRay.origin.z + worldRay.direction.z * bestDist
      ),
      face: {
        a: triIndices[iOff],
        b: triIndices[iOff + 1],
        c: triIndices[iOff + 2],
        normal: new THREE.Vector3(bestNx, bestNy, bestNz),
        materialIndex: triMatIndex[bestTri],
      },
      faceIndex: triFaceIds[bestTri],
      object: mesh,
    };
    if (instanceId !== null) hit.instanceId = instanceId;
    outHits.push(hit);
  }
}

const _fallbackDoubleSidedMat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });

function createFallbackDoubleSidedProxy(mesh) {
  if (!mesh || !mesh.geometry) return null;
  if (mesh.isSkinnedMesh) {
    const proxy = Object.create(THREE.SkinnedMesh.prototype);
    proxy.isObject3D = true;
    proxy.isMesh = true;
    proxy.isSkinnedMesh = true;
    proxy.geometry = mesh.geometry;
    proxy.material = _fallbackDoubleSidedMat;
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
    proxy.material = _fallbackDoubleSidedMat;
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
  proxy.material = _fallbackDoubleSidedMat;
  proxy.matrixWorld = mesh.matrixWorld;
  proxy.morphTargetInfluences = mesh.morphTargetInfluences;
  proxy.morphTargetDictionary = mesh.morphTargetDictionary;
  return proxy;
}

/**
 * Fallback double-sided proxy raycast for SkinnedMesh and meshes with active morph targets.
 */
function raycastDynamicMesh(mesh, proxy, raycaster, outHits, solidMatMask) {
  const targetProxy = proxy || createFallbackDoubleSidedProxy(mesh);
  if (!targetProxy) return;

  targetProxy.geometry = mesh.geometry;
  targetProxy.matrixWorld = mesh.matrixWorld;
  targetProxy.morphTargetInfluences = mesh.morphTargetInfluences;
  targetProxy.morphTargetDictionary = mesh.morphTargetDictionary;
  if (mesh.isSkinnedMesh) {
    targetProxy.skeleton = mesh.skeleton;
    targetProxy.bindMatrix = mesh.bindMatrix;
    targetProxy.bindMatrixInverse = mesh.bindMatrixInverse;
    targetProxy.boundingBox = mesh.boundingBox;
    targetProxy.boundingSphere = mesh.boundingSphere;
  } else if (mesh.isInstancedMesh) {
    targetProxy.instanceMatrix = mesh.instanceMatrix;
    targetProxy.count = mesh.count;
    targetProxy.boundingBox = mesh.boundingBox;
    targetProxy.boundingSphere = mesh.boundingSphere;
  }

  const startLen = outHits.length;
  targetProxy.raycast(raycaster, outHits);

  if (solidMatMask) {
    const groups = mesh.geometry?.groups;
    let write = startLen;
    for (let i = startLen; i < outHits.length; i++) {
      const hit = outHits[i];
      hit.object = mesh;
      const matIdx =
        hit.face && typeof hit.face.materialIndex === 'number' && Array.isArray(mesh.material) && groups?.length
          ? resolveTriangleMaterialIndex(groups, (hit.faceIndex ?? 0) * 3)
          : (hit.face?.materialIndex ?? 0);
      if (solidMatMask[matIdx]) {
        outHits[write++] = hit;
      }
    }
    outHits.length = write;
  } else {
    for (let i = startLen; i < outHits.length; i++) {
      outHits[i].object = mesh;
    }
  }
}

/**
 * Double-sided BVH-accelerated raycast against a Three.js mesh.
 * Supports THREE.Mesh, THREE.InstancedMesh, THREE.SkinnedMesh, and morph targets.
 * Never mutates original mesh materials or geometry.
 *
 * @param {THREE.Mesh} mesh
 * @param {object | null} proxy Optional read-only double-sided mesh proxy
 * @param {THREE.Raycaster} raycaster
 * @param {Array<object> | null} [outHits=null]
 * @param {boolean} [closestOnly=false]
 * @param {Array<boolean> | null} [solidMatMask=null]
 * @returns {Array<object>}
 */
export function walkRaycast(mesh, proxy, raycaster, outHits = null, closestOnly = false, solidMatMask = null) {
  const hits = outHits ?? [];
  if (!mesh || !mesh.geometry || !raycaster) return hits;

  const posAttr = mesh.geometry.getAttribute?.('position');
  if (!posAttr || posAttr.count < 3) return hits;

  const near = Math.max(0, raycaster.near ?? 0);
  const far = raycaster.far ?? Infinity;
  if (far < near) return hits;

  const startLen = hits.length;

  if (mesh.isSkinnedMesh || hasActiveMorphTargets(mesh)) {
    raycastDynamicMesh(mesh, proxy, raycaster, hits, solidMatMask);
    if (outHits === null && hits.length > 1) {
      hits.sort((a, b) => a.distance - b.distance);
    }
    return hits;
  }

  const bvh = getGeometryBVH(mesh.geometry);
  if (!bvh) return hits;

  if (mesh.isInstancedMesh) {
    const count = mesh.count ?? 0;
    if (count <= 0) return hits;

    let bestFar = far;
    let bestHit = null;
    const scratch = closestOnly ? [] : hits;

    for (let i = 0; i < count; i++) {
      mesh.getMatrixAt(i, _instanceMatrix);
      _worldMatrix.multiplyMatrices(mesh.matrixWorld, _instanceMatrix);

      if (closestOnly) {
        scratch.length = 0;
        intersectBVH(bvh, raycaster.ray, _worldMatrix, mesh, i, near, bestFar, scratch, true, solidMatMask);
        if (scratch.length > 0 && scratch[0].distance <= bestFar) {
          bestHit = scratch[0];
          bestFar = bestHit.distance;
        }
      } else {
        intersectBVH(bvh, raycaster.ray, _worldMatrix, mesh, i, near, far, hits, false, solidMatMask);
      }
    }

    if (closestOnly && bestHit !== null) {
      hits.push(bestHit);
    }
  } else {
    intersectBVH(bvh, raycaster.ray, mesh.matrixWorld, mesh, null, near, far, hits, closestOnly, solidMatMask);
  }

  if (outHits === null && hits.length - startLen > 1) {
    hits.sort((a, b) => a.distance - b.distance);
  }
  return hits;
}

// ============================================================================
// Exact Segment-vs-Triangle Closest Points & BVH Capsule-vs-Triangle Query
// ============================================================================

const _bc = new THREE.Vector3();

/**
 * Computes closest point on triangle (a, b, c) to point p (Ericson RTCD §5.1.5).
 * Writes result into `out`.
 */
function closestPointOnTriangle(p, a, b, c, out) {
  _ab.subVectors(b, a);
  _ac.subVectors(c, a);
  _ap.subVectors(p, a);

  const d1 = _ab.dot(_ap);
  const d2 = _ac.dot(_ap);
  if (d1 <= 0 && d2 <= 0) {
    return out.copy(a);
  }

  _bp.subVectors(p, b);
  const d3 = _ab.dot(_bp);
  const d4 = _ac.dot(_bp);
  if (d3 >= 0 && d4 <= d3) {
    return out.copy(b);
  }

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return out.copy(a).addScaledVector(_ab, v);
  }

  _cp.subVectors(p, c);
  const d5 = _ab.dot(_cp);
  const d6 = _ac.dot(_cp);
  if (d6 >= 0 && d5 <= d6) {
    return out.copy(c);
  }

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return out.copy(a).addScaledVector(_ac, w);
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    return out.copy(b).addScaledVector(_bc.subVectors(c, b), w);
  }

  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  return out.copy(a).addScaledVector(_ab, v).addScaledVector(_ac, w);
}

/**
 * Computes closest pair of points between segments (p1, q1) and (p2, q2) (Ericson RTCD §5.1.9).
 * Returns squared distance and writes closest points into `outC1` and `outC2`.
 */
function closestPointsSegmentSegment(p1, q1, p2, q2, outC1, outC2) {
  _d1.subVectors(q1, p1);
  _d2.subVectors(q2, p2);
  _r.subVectors(p1, p2);

  const a = _d1.dot(_d1);
  const e = _d2.dot(_d2);
  const f = _d2.dot(_r);

  let s = 0;
  let t = 0;

  if (a <= 1e-16 && e <= 1e-16) {
    outC1.copy(p1);
    outC2.copy(p2);
    return outC1.distanceToSquared(outC2);
  }
  if (a <= 1e-16) {
    s = 0;
    t = Math.max(0, Math.min(1, f / e));
  } else {
    const c = _d1.dot(_r);
    if (e <= 1e-16) {
      t = 0;
      s = Math.max(0, Math.min(1, -c / a));
    } else {
      const b = _d1.dot(_d2);
      const denom = a * e - b * b;
      if (denom > 1e-16) {
        s = Math.max(0, Math.min(1, (b * f - c * e) / denom));
      } else {
        s = 0;
      }
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = Math.max(0, Math.min(1, -c / a));
      } else if (t > 1) {
        t = 1;
        s = Math.max(0, Math.min(1, (b - c) / a));
      }
    }
  }

  outC1.copy(p1).addScaledVector(_d1, s);
  outC2.copy(p2).addScaledVector(_d2, t);
  return outC1.distanceToSquared(outC2);
}

/**
 * Exact closest-point-pair solver between a 3D line segment (p0, p1) and triangle (a, b, c).
 * Handles piercing intersections, endpoints projecting to face interior, and all 3 triangle edges.
 * Returns the squared Euclidean distance and populates `outSegPt` and `outTriPt`.
 *
 * @param {THREE.Vector3} p0
 * @param {THREE.Vector3} p1
 * @param {THREE.Vector3} a
 * @param {THREE.Vector3} b
 * @param {THREE.Vector3} c
 * @param {THREE.Vector3} outSegPt
 * @param {THREE.Vector3} outTriPt
 * @returns {number} Squared distance
 */
export function closestPointsSegmentTriangle(p0, p1, a, b, c, outSegPt, outTriPt) {
  // 1. Check direct double-sided segment-triangle intersection (distSq === 0)
  _segDir.subVectors(p1, p0);
  const segLenSq = _segDir.lengthSq();
  if (segLenSq > 1e-16) {
    _e1.subVectors(b, a);
    _e2.subVectors(c, a);
    _h.crossVectors(_segDir, _e2);
    const det = _e1.dot(_h);
    if (Math.abs(det) > DET_EPS) {
      const invDet = 1 / det;
      _s.subVectors(p0, a);
      const u = _s.dot(_h) * invDet;
      if (u >= -UV_EPS && u <= 1 + UV_EPS) {
        _q.crossVectors(_s, _e1);
        const v = _segDir.dot(_q) * invDet;
        if (v >= -UV_EPS && u + v <= 1 + UV_EPS) {
          const t = _e2.dot(_q) * invDet;
          if (t >= 0 && t <= 1) {
            outSegPt.copy(p0).addScaledVector(_segDir, t);
            outTriPt.copy(outSegPt);
            return 0;
          }
        }
      }
    }
  } else {
    // Degenerate point-capsule: single point-triangle query
    outSegPt.copy(p0);
    closestPointOnTriangle(p0, a, b, c, outTriPt);
    return outSegPt.distanceToSquared(outTriPt);
  }

  // 2. Endpoint p0 vs triangle
  closestPointOnTriangle(p0, a, b, c, outTriPt);
  outSegPt.copy(p0);
  let bestDistSq = outSegPt.distanceToSquared(outTriPt);

  // 3. Endpoint p1 vs triangle
  closestPointOnTriangle(p1, a, b, c, _candTriPt);
  let dSq = p1.distanceToSquared(_candTriPt);
  if (dSq < bestDistSq) {
    bestDistSq = dSq;
    outSegPt.copy(p1);
    outTriPt.copy(_candTriPt);
  }

  // 4. Segment vs triangle edges AB, BC, CA
  dSq = closestPointsSegmentSegment(p0, p1, a, b, _candSegPt, _candTriPt);
  if (dSq < bestDistSq) {
    bestDistSq = dSq;
    outSegPt.copy(_candSegPt);
    outTriPt.copy(_candTriPt);
  }

  dSq = closestPointsSegmentSegment(p0, p1, b, c, _candSegPt, _candTriPt);
  if (dSq < bestDistSq) {
    bestDistSq = dSq;
    outSegPt.copy(_candSegPt);
    outTriPt.copy(_candTriPt);
  }

  dSq = closestPointsSegmentSegment(p0, p1, c, a, _candSegPt, _candTriPt);
  if (dSq < bestDistSq) {
    bestDistSq = dSq;
    outSegPt.copy(_candSegPt);
    outTriPt.copy(_candTriPt);
  }

  return bestDistSq;
}

/**
 * Transforms an axis-aligned bounding box by a Matrix4 using Arvo's method (18 muls, exact conservative AABB).
 * Writes [minX, minY, minZ, maxX, maxY, maxZ] into `outArr`.
 */
export function transformAABB(minX, minY, minZ, maxX, maxY, maxZ, matrix, outArr) {
  const m = matrix.elements;
  let oMinX = m[12];
  let oMaxX = m[12];
  let oMinY = m[13];
  let oMaxY = m[13];
  let oMinZ = m[14];
  let oMaxZ = m[14];

  let a, b;
  // Column 0 (X)
  a = m[0] * minX; b = m[0] * maxX;
  if (a < b) { oMinX += a; oMaxX += b; } else { oMinX += b; oMaxX += a; }
  a = m[1] * minX; b = m[1] * maxX;
  if (a < b) { oMinY += a; oMaxY += b; } else { oMinY += b; oMaxY += a; }
  a = m[2] * minX; b = m[2] * maxX;
  if (a < b) { oMinZ += a; oMaxZ += b; } else { oMinZ += b; oMaxZ += a; }

  // Column 1 (Y)
  a = m[4] * minY; b = m[4] * maxY;
  if (a < b) { oMinX += a; oMaxX += b; } else { oMinX += b; oMaxX += a; }
  a = m[5] * minY; b = m[5] * maxY;
  if (a < b) { oMinY += a; oMaxY += b; } else { oMinY += b; oMaxY += a; }
  a = m[6] * minY; b = m[6] * maxY;
  if (a < b) { oMinZ += a; oMaxZ += b; } else { oMinZ += b; oMaxZ += a; }

  // Column 2 (Z)
  a = m[8] * minZ; b = m[8] * maxZ;
  if (a < b) { oMinX += a; oMaxX += b; } else { oMinX += b; oMaxX += a; }
  a = m[9] * minZ; b = m[9] * maxZ;
  if (a < b) { oMinY += a; oMaxY += b; } else { oMinY += b; oMaxY += a; }
  a = m[10] * minZ; b = m[10] * maxZ;
  if (a < b) { oMinZ += a; oMaxZ += b; } else { oMinZ += b; oMaxZ += a; }

  outArr[0] = oMinX;
  outArr[1] = oMinY;
  outArr[2] = oMinZ;
  outArr[3] = oMaxX;
  outArr[4] = oMaxY;
  outArr[5] = oMaxZ;
}

const _localQueryBox = new Float32Array(6);

function pushCapsuleContact(distSq, segAWorld, segBWorld, wA, wB, wC, segPt, triPt, outContacts) {
  const dist = Math.sqrt(distSq);
  const normal = new THREE.Vector3();

  if (dist > 1e-6) {
    normal.subVectors(segPt, triPt).multiplyScalar(1 / dist);
  } else {
    _e1.subVectors(wB, wA);
    _e2.subVectors(wC, wA);
    _triN.crossVectors(_e1, _e2);
    const nLen = _triN.length();
    if (nLen > 1e-18) {
      normal.copy(_triN).multiplyScalar(1 / nLen);
      _segMid.addVectors(segAWorld, segBWorld).multiplyScalar(0.5);
      if (_segMid.sub(triPt).dot(normal) < 0) {
        normal.negate();
      }
    } else {
      normal.set(0, 1, 0);
    }
  }

  outContacts.push({
    dist,
    segPt: segPt.clone(),
    triPt: triPt.clone(),
    normal,
  });
}

/**
 * Traverses a local-space BVH against a world-space capsule by pruning conservatively in local space
 * and running exact world-space segment-vs-triangle tests for leaf triangles (handles non-uniform
 * and negative-determinant mirrored scales with zero ellipsoid distortion).
 */
function queryCapsuleSingleMatrix(bvh, worldMatrix, segAWorld, segBWorld, radius, radiusSq, wMinX, wMinY, wMinZ, wMaxX, wMaxY, wMaxZ, outContacts, solidMatMask) {
  if (Math.abs(worldMatrix.determinant()) < MATRIX_DET_EPS) return;
  _invMatrix.copy(worldMatrix).invert();

  transformAABB(wMinX, wMinY, wMinZ, wMaxX, wMaxY, wMaxZ, _invMatrix, _localQueryBox);
  const lMinX = _localQueryBox[0] - AABB_EPS;
  const lMinY = _localQueryBox[1] - AABB_EPS;
  const lMinZ = _localQueryBox[2] - AABB_EPS;
  const lMaxX = _localQueryBox[3] + AABB_EPS;
  const lMaxY = _localQueryBox[4] + AABB_EPS;
  const lMaxZ = _localQueryBox[5] + AABB_EPS;

  const {
    nodeBounds,
    nodeLeftOrStart,
    nodeRightOrNegCount,
    triVerts,
    triMatIndex,
  } = bvh;

  if (
    nodeBounds[3] < lMinX || nodeBounds[0] > lMaxX ||
    nodeBounds[4] < lMinY || nodeBounds[1] > lMaxY ||
    nodeBounds[5] < lMinZ || nodeBounds[2] > lMaxZ
  ) {
    return;
  }

  let sp = 0;
  _stack[sp++] = 0;

  while (sp > 0) {
    const nodeIdx = _stack[--sp];
    const rc = nodeRightOrNegCount[nodeIdx];

    if (rc < 0) {
      const start = nodeLeftOrStart[nodeIdx];
      const count = -rc;
      const end = start + count;

      for (let t = start; t < end; t++) {
        if (solidMatMask && !solidMatMask[triMatIndex[t]]) continue;

        const vOff = t * 9;
        const ax = triVerts[vOff];
        const ay = triVerts[vOff + 1];
        const az = triVerts[vOff + 2];
        const bx = triVerts[vOff + 3];
        const by = triVerts[vOff + 4];
        const bz = triVerts[vOff + 5];
        const cx = triVerts[vOff + 6];
        const cy = triVerts[vOff + 7];
        const cz = triVerts[vOff + 8];

        // Fast local-space triangle AABB reject before transforming to world space
        if (
          Math.max(ax, bx, cx) < lMinX || Math.min(ax, bx, cx) > lMaxX ||
          Math.max(ay, by, cy) < lMinY || Math.min(ay, by, cy) > lMaxY ||
          Math.max(az, bz, cz) < lMinZ || Math.min(az, bz, cz) > lMaxZ
        ) {
          continue;
        }

        _wA.set(ax, ay, az).applyMatrix4(worldMatrix);
        _wB.set(bx, by, bz).applyMatrix4(worldMatrix);
        _wC.set(cx, cy, cz).applyMatrix4(worldMatrix);

        const distSq = closestPointsSegmentTriangle(segAWorld, segBWorld, _wA, _wB, _wC, _segPt, _triPt);
        if (distSq < radiusSq) {
          pushCapsuleContact(distSq, segAWorld, segBWorld, _wA, _wB, _wC, _segPt, _triPt, outContacts);
        }
      }
      continue;
    }

    const leftChild = nodeLeftOrStart[nodeIdx];
    const rightChild = rc;
    const lOff = leftChild * 6;
    if (
      nodeBounds[lOff + 3] >= lMinX && nodeBounds[lOff] <= lMaxX &&
      nodeBounds[lOff + 4] >= lMinY && nodeBounds[lOff + 1] <= lMaxY &&
      nodeBounds[lOff + 5] >= lMinZ && nodeBounds[lOff + 2] <= lMaxZ
    ) {
      if (sp + 1 <= _stack.length) _stack[sp++] = leftChild;
    }

    const rOff = rightChild * 6;
    if (
      nodeBounds[rOff + 3] >= lMinX && nodeBounds[rOff] <= lMaxX &&
      nodeBounds[rOff + 4] >= lMinY && nodeBounds[rOff + 1] <= lMaxY &&
      nodeBounds[rOff + 5] >= lMinZ && nodeBounds[rOff + 2] <= lMaxZ
    ) {
      if (sp + 1 <= _stack.length) _stack[sp++] = rightChild;
    }
  }
}

/**
 * Direct world-space triangle capsule query for SkinnedMesh and meshes with active morph targets.
 */
function queryCapsuleDynamicMesh(mesh, segAWorld, segBWorld, radiusSq, wMinX, wMinY, wMinZ, wMaxX, wMaxY, wMaxZ, outContacts, solidMatMask) {
  const geom = mesh.geometry;
  const posAttr = geom?.getAttribute?.('position');
  if (!posAttr || posAttr.count < 3) return;
  const idxAttr = geom.index ?? null;
  const { drawStart, drawEnd } = getDrawBounds(geom, posAttr, idxAttr);
  const triCount = Math.floor(Math.max(0, drawEnd - drawStart) / 3);
  if (triCount <= 0) return;

  const groups = geom.groups;
  const hasGroups = Array.isArray(groups) && groups.length > 0;
  const worldMatrix = mesh.matrixWorld;
  const vertCount = posAttr.count;

  for (let t = 0; t < triCount; t++) {
    const base = drawStart + t * 3;
    if (solidMatMask && !solidMatMask[hasGroups ? resolveTriangleMaterialIndex(groups, base) : 0]) {
      continue;
    }

    const i0 = idxAttr ? idxAttr.getX(base) : base;
    const i1 = idxAttr ? idxAttr.getX(base + 1) : base + 1;
    const i2 = idxAttr ? idxAttr.getX(base + 2) : base + 2;
    if (i0 >= vertCount || i1 >= vertCount || i2 >= vertCount) continue;

    mesh.getVertexPosition(i0, _wA).applyMatrix4(worldMatrix);
    mesh.getVertexPosition(i1, _wB).applyMatrix4(worldMatrix);
    mesh.getVertexPosition(i2, _wC).applyMatrix4(worldMatrix);

    if (
      Math.max(_wA.x, _wB.x, _wC.x) < wMinX || Math.min(_wA.x, _wB.x, _wC.x) > wMaxX ||
      Math.max(_wA.y, _wB.y, _wC.y) < wMinY || Math.min(_wA.y, _wB.y, _wC.y) > wMaxY ||
      Math.max(_wA.z, _wB.z, _wC.z) < wMinZ || Math.min(_wA.z, _wB.z, _wC.z) > wMaxZ
    ) {
      continue;
    }

    const distSq = closestPointsSegmentTriangle(segAWorld, segBWorld, _wA, _wB, _wC, _segPt, _triPt);
    if (distSq < radiusSq) {
      pushCapsuleContact(distSq, segAWorld, segBWorld, _wA, _wB, _wC, _segPt, _triPt, outContacts);
    }
  }
}

/**
 * Exact BVH-accelerated capsule-vs-triangle contact solver.
 * Handles Mesh, InstancedMesh, SkinnedMesh, active morph targets, multi-material solidity masks,
 * and arbitrary non-uniform or negative-determinant mirrored transforms with exact world-space geometry.
 *
 * @param {THREE.Mesh} mesh
 * @param {object | null} bvh Cached local-space BVH from `getGeometryBVH(mesh.geometry)`
 * @param {THREE.Vector3} segAWorld World capsule lower spine endpoint
 * @param {THREE.Vector3} segBWorld World capsule upper spine endpoint
 * @param {number} radius World capsule radius
 * @param {Array<{ dist: number, segPt: THREE.Vector3, triPt: THREE.Vector3, normal: THREE.Vector3 }>} outContacts
 * @param {Array<boolean> | null} [solidMatMask=null]
 */
export function queryCapsuleBVH(mesh, bvh, segAWorld, segBWorld, radius, outContacts, solidMatMask = null) {
  if (!mesh || !mesh.geometry || radius <= 0) return;

  const radiusSq = radius * radius;
  const wMinX = Math.min(segAWorld.x, segBWorld.x) - radius;
  const wMinY = Math.min(segAWorld.y, segBWorld.y) - radius;
  const wMinZ = Math.min(segAWorld.z, segBWorld.z) - radius;
  const wMaxX = Math.max(segAWorld.x, segBWorld.x) + radius;
  const wMaxY = Math.max(segAWorld.y, segBWorld.y) + radius;
  const wMaxZ = Math.max(segAWorld.z, segBWorld.z) + radius;

  if (mesh.isSkinnedMesh || hasActiveMorphTargets(mesh)) {
    queryCapsuleDynamicMesh(
      mesh, segAWorld, segBWorld, radiusSq,
      wMinX, wMinY, wMinZ, wMaxX, wMaxY, wMaxZ,
      outContacts, solidMatMask
    );
    return;
  }

  const resolvedBVH = bvh || getGeometryBVH(mesh.geometry);
  if (!resolvedBVH) return;

  if (mesh.isInstancedMesh) {
    const count = mesh.count ?? 0;
    for (let i = 0; i < count; i++) {
      mesh.getMatrixAt(i, _instanceMatrix);
      _worldMatrix.multiplyMatrices(mesh.matrixWorld, _instanceMatrix);
      queryCapsuleSingleMatrix(
        resolvedBVH, _worldMatrix, segAWorld, segBWorld, radius, radiusSq,
        wMinX, wMinY, wMinZ, wMaxX, wMaxY, wMaxZ,
        outContacts, solidMatMask
      );
    }
    return;
  }

  queryCapsuleSingleMatrix(
    resolvedBVH, mesh.matrixWorld, segAWorld, segBWorld, radius, radiusSq,
    wMinX, wMinY, wMinZ, wMaxX, wMaxY, wMaxZ,
    outContacts, solidMatMask
  );
}
