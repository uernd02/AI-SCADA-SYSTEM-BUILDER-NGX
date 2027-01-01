import * as THREE from 'three';
import {
  WalkGeometry,
  collectWalkMeshes,
  isBodyClear,
} from './walkCollision3D.js';

const UP_DIR = new THREE.Vector3(0, 1, 0);
const DOWN_DIR = new THREE.Vector3(0, -1, 0);

const CARDINAL_HORIZ_4 = Object.freeze([
  new THREE.Vector3(1, 0, 0),
  new THREE.Vector3(-1, 0, 0),
  new THREE.Vector3(0, 0, 1),
  new THREE.Vector3(0, 0, -1),
]);

const RADIAL_8 = Object.freeze(
  Array.from({ length: 8 }, (_, i) => {
    const a = (i * Math.PI) / 4;
    return new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
  })
);

const RADIAL_12 = Object.freeze(
  Array.from({ length: 12 }, (_, i) => {
    const a = (i * Math.PI) / 6;
    return new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
  })
);

// Matches doorway/walkway names even with underscores/digits (e.g. walkway_0, campus_walkways)
const DOORWAY_NAME_RE = /(?:^|[^a-z])(door|doorway|entrance|entry|gate|aisle|corridor|walkway|lobby|portal)/i;

const UNIT_EYE_HEIGHT_MAP = Object.freeze({
  mm: 1650,
  millimeter: 1650,
  millimeters: 1650,
  millimetre: 1650,
  millimetres: 1650,
  cm: 165,
  centimeter: 165,
  centimeters: 165,
  centimetre: 165,
  centimetres: 165,
  m: 1.65,
  meter: 1.65,
  meters: 1.65,
  metre: 1.65,
  metres: 1.65,
  ft: 5.41,
  foot: 5.41,
  feet: 5.41,
  in: 65,
  inch: 65,
  inches: 65,
});

function toRootArray(roots) {
  if (!roots) return [];
  if (Array.isArray(roots)) return roots.filter(Boolean);
  if (typeof roots[Symbol.iterator] === 'function') return Array.from(roots).filter(Boolean);
  return [roots];
}

function findUnitEyeHeight(roots) {
  for (let i = 0; i < roots.length; i++) {
    const root = roots[i];
    if (!root) continue;
    const raw = root.userData?.units;
    if (typeof raw === 'string') {
      const mapped = UNIT_EYE_HEIGHT_MAP[raw.trim().toLowerCase()];
      if (mapped) return mapped;
    }
    const children = root.children;
    if (Array.isArray(children)) {
      for (let c = 0; c < children.length; c++) {
        const cRaw = children[c]?.userData?.units;
        if (typeof cRaw === 'string') {
          const mapped = UNIT_EYE_HEIGHT_MAP[cRaw.trim().toLowerCase()];
          if (mapped) return mapped;
        }
      }
    }
  }
  return null;
}

/**
 * Infers a realistic walk eye height from full plant bounds and optional `userData.units`.
 * For normal metric industrial scenes (`maxDim` 1.5..400), ALWAYS defaults to `1.65` meters
 * (never shrinks for low outdoor equipment such as pumps, conveyors, or solar panels).
 * Only reduces for micro-scale models (`maxDim < 1.5`) or scales proportionally for huge cm/mm models.
 *
 * @param {THREE.Box3 | null | undefined} bounds
 * @param {THREE.Object3D | Iterable<THREE.Object3D> | null | undefined} [roots=null]
 * @returns {number}
 */
export function inferWalkEyeHeight(bounds, roots = null) {
  const rootList = toRootArray(roots);
  const unitHeight = findUnitEyeHeight(rootList);
  if (unitHeight !== null) {
    return unitHeight;
  }

  if (!bounds || bounds.isEmpty()) {
    return 1.65;
  }

  const size = bounds.getSize(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z);
  if (!Number.isFinite(maxDim) || maxDim <= 0) {
    return 1.65;
  }

  // Normal metric industrial scene: always realistic 1.65m human eye height
  if (maxDim >= 1.5 && maxDim <= 400) {
    return 1.65;
  }

  // Micro-scale unscaled model (< 1.5 units total extent)
  if (maxDim < 1.5) {
    return Math.max(0.05, Math.min(1.65, maxDim * 0.16));
  }

  // Huge bounds (> 400): distinguish wide metric campus vs cm/mm-scaled model via vertical height
  if (size.y <= 120) {
    return 1.65;
  }
  return Math.max(1.65, Math.min(size.y * 0.12, maxDim * 0.04));
}

/**
 * Computes plant bounding box excluding flat floor slabs (`size.y < 0.35 && maxHoriz > 25`)
 * and giant ground planes (`maxHoriz > 120 && size.y < maxHoriz * 0.02`) whenever taller equipment exists.
 * @param {WalkGeometry} plantGeometry
 * @returns {THREE.Box3}
 */
function computeFocusedPlantBounds(plantGeometry) {
  const focused = new THREE.Box3();
  const size = new THREE.Vector3();

  for (let i = 0; i < plantGeometry.entries.length; i++) {
    const { box } = plantGeometry.entries[i];
    box.getSize(size);
    const maxHoriz = Math.max(size.x, size.z);
    const isFlatFloorSlab = size.y < 0.35 && maxHoriz > 25;
    const isGiantFloor = maxHoriz > 120 && size.y < Math.max(1.0, maxHoriz * 0.02);
    if (isFlatFloorSlab || isGiantFloor) continue;
    focused.union(box);
  }

  if (!focused.isEmpty()) {
    return focused;
  }
  return plantGeometry.bounds.clone();
}

function collectDoorwayHints(roots) {
  const hints = [];
  const box = new THREE.Box3();
  const pos = new THREE.Vector3();

  for (let i = 0; i < roots.length; i++) {
    const root = roots[i];
    if (!root || typeof root.traverse !== 'function') continue;
    root.traverse((obj) => {
      if (hints.length >= 24) return;
      const isHint =
        obj.userData?.walkEntrance === true ||
        obj.userData?.doorway === true ||
        (typeof obj.name === 'string' && DOORWAY_NAME_RE.test(obj.name));
      if (!isHint) return;

      box.makeEmpty();
      if (obj.isMesh && obj.geometry) {
        if (!obj.geometry.boundingBox) obj.geometry.computeBoundingBox();
        if (obj.geometry.boundingBox) {
          box.copy(obj.geometry.boundingBox).applyMatrix4(obj.matrixWorld);
        }
      }
      if (!box.isEmpty()) {
        box.getCenter(pos);
      } else {
        obj.getWorldPosition(pos);
      }
      if (Number.isFinite(pos.x) && Number.isFinite(pos.y) && Number.isFinite(pos.z)) {
        hints.push(pos.clone());
      }
    });
  }

  return hints;
}

function measureMinRadialClearance(pos, geometry, eyeHeight, maxProbe) {
  const probeOrigin = new THREE.Vector3(pos.x, pos.y - 0.35 * eyeHeight, pos.z);
  let minD = maxProbe;
  for (let i = 0; i < RADIAL_8.length; i++) {
    const d = geometry.distance(probeOrigin, RADIAL_8[i], maxProbe);
    if (d < minD) minD = d;
  }
  return minD;
}

/**
 * Counts how many of the 4 horizontal cardinal directions hit a wall within `maxDist`.
 */
function countSurroundingWalls(pos, geometry, eyeHeight, maxDist) {
  const probeOrigin = new THREE.Vector3(pos.x, pos.y - 0.25 * eyeHeight, pos.z);
  let walls = 0;
  for (let i = 0; i < CARDINAL_HORIZ_4.length; i++) {
    const d = geometry.distance(probeOrigin, CARDINAL_HORIZ_4[i], maxDist);
    if (Number.isFinite(d) && d < maxDist) {
      walls++;
    }
  }
  return walls;
}

/**
 * Adjusts a ground-level spawn candidate vertically if it stands atop a walkable plinth (<= maxStepHeight).
 */
function snapSpawnYToWalkablePlinth(pos, geometry, floorY, eyeHeight, maxStepHeight) {
  const probeStartY = floorY + maxStepHeight + 0.04;
  const probeLen = maxStepHeight + 0.08;
  const hit = geometry.closestHit(new THREE.Vector3(pos.x, probeStartY, pos.z), DOWN_DIR, probeLen);
  if (hit) {
    const n = geometry.normal(hit, DOWN_DIR);
    if (n.y > 0.72) {
      const surfY = probeStartY - hit.distance;
      if (surfY >= floorY && surfY <= floorY + maxStepHeight + 0.02) {
        pos.y = surfY + eyeHeight;
        return;
      }
    }
  }
  pos.y = floorY + eyeHeight;
}

function computeLookTarget(position, focusCenter, geometry, eyeHeight) {
  const dx = focusCenter.x - position.x;
  const dz = focusCenter.z - position.z;
  const horizDist = Math.hypot(dx, dz);

  if (horizDist > 0.25) {
    const targetY = THREE.MathUtils.clamp(
      focusCenter.y,
      position.y - Math.min(eyeHeight * 0.45, horizDist * 0.25),
      position.y + Math.min(eyeHeight * 0.35, horizDist * 0.2)
    );
    return new THREE.Vector3(focusCenter.x, targetY, focusCenter.z);
  }

  let bestDir = new THREE.Vector3(0, 0, -1);
  let bestDist = -1;
  const probeMax = Math.max(8, eyeHeight * 6);
  for (let i = 0; i < RADIAL_8.length; i++) {
    const d = Math.min(probeMax, geometry.distance(position, RADIAL_8[i], probeMax));
    if (d > bestDist) {
      bestDist = d;
      bestDir = RADIAL_8[i];
    }
  }
  return position.clone().addScaledVector(bestDir, Math.max(2.5, eyeHeight * 2));
}

function buildWalkStartResult(position, target, eyeHeight, floorY, bodyRadius, mode) {
  const near = Math.max(0.01, Math.min(0.15, bodyRadius * 0.25));
  // Uncapped proportional speed so mm-scale models (eyeHeight = 1650) walk at realistic speed
  const speed = Math.max(0.8, eyeHeight * 2.1);
  return {
    position: position.clone(),
    target: target.clone(),
    eyeHeight,
    floorY,
    bodyRadius,
    near,
    speed,
    mode,
  };
}

/**
 * Computes an unobstructed walk spawn position and look target for entering a 3D plant.
 * ALWAYS infers bounds & eyeHeight from the full plant/obstacle roots (never shrinks to a small preferredRoot).
 * Prioritizes:
 *   1) Enclosed interior room/building spots (ceiling overhead AND >= 2 surrounding walls) & doorway hints,
 *   2) Open walkable aisles inside the plant footprint & front perimeter facing focus center,
 *   3) Guaranteed unobstructed front-approach or elevated escape fallback.
 *
 * @param {{ plantRoots?: any, obstacleRoots?: any, floorY?: number, preferredRoot?: THREE.Object3D | null }} options
 */
export function computePlantWalkStart({
  plantRoots,
  obstacleRoots,
  floorY = 0,
  preferredRoot = null,
} = {}) {
  const obsRootList = toRootArray(obstacleRoots ?? plantRoots);
  const fullPlantRootList = toRootArray(plantRoots ?? obstacleRoots);

  const obstacleMeshes = collectWalkMeshes(obsRootList);
  const obstacleGeometry = new WalkGeometry(obstacleMeshes);

  const fullPlantMeshes =
    fullPlantRootList.length > 0 && plantRoots && obstacleRoots && plantRoots !== obstacleRoots
      ? collectWalkMeshes(fullPlantRootList)
      : obstacleMeshes;
  const plantGeometry =
    fullPlantMeshes === obstacleMeshes ? obstacleGeometry : new WalkGeometry(fullPlantMeshes);

  const effectiveFloorY = Number.isFinite(floorY) ? floorY : 0;
  // Always compute full plant bounds and eyeHeight from full plantRoots/obstacleRoots
  let plantBounds = computeFocusedPlantBounds(plantGeometry);
  if (plantBounds.isEmpty() && plantGeometry !== obstacleGeometry) {
    plantBounds = computeFocusedPlantBounds(obstacleGeometry);
  }

  if (plantBounds.isEmpty()) {
    const eyeHeight = 1.65;
    const bodyRadius = Math.max(0.16, eyeHeight * 0.22);
    const pos = new THREE.Vector3(0, effectiveFloorY + eyeHeight, 6);
    const target = new THREE.Vector3(0, effectiveFloorY + eyeHeight * 0.85, 0);
    return buildWalkStartResult(pos, target, eyeHeight, effectiveFloorY, bodyRadius, 'approach');
  }

  const eyeHeight = inferWalkEyeHeight(plantBounds, fullPlantRootList.length > 0 ? fullPlantRootList : obsRootList);
  const bodyRadius = Math.max(0.16, eyeHeight * 0.22);
  const maxStepHeight = Math.min(0.28, eyeHeight * 0.17);
  const spawnY = effectiveFloorY + eyeHeight;
  const bodyOpts = { eyeHeight, bodyRadius, floorY: effectiveFloorY, maxStepHeight };

  const center = plantBounds.getCenter(new THREE.Vector3());
  const size = plantBounds.getSize(new THREE.Vector3());
  const maxHoriz = Math.max(size.x, size.z, eyeHeight * 2);

  // Inspect optional preferredRoot strictly as a look-at target bias (and interior search ONLY if large room/building)
  let preferredBounds = null;
  let preferredIsLargeBuilding = false;
  if (preferredRoot) {
    const prefMeshes = collectWalkMeshes([preferredRoot]);
    if (prefMeshes.length > 0) {
      const prefGeom = new WalkGeometry(prefMeshes);
      const pb = computeFocusedPlantBounds(prefGeom);
      if (!pb.isEmpty()) {
        preferredBounds = pb;
        const ps = pb.getSize(new THREE.Vector3());
        if (ps.x >= 4 && ps.z >= 4 && ps.y >= 2.4) {
          preferredIsLargeBuilding = true;
        }
      }
    }
  }

  const focusBase = preferredBounds ? preferredBounds.getCenter(new THREE.Vector3()) : center;
  const lookFocus = new THREE.Vector3(
    focusBase.x,
    THREE.MathUtils.clamp(focusBase.y, effectiveFloorY + eyeHeight * 0.45, spawnY + eyeHeight * 0.2),
    focusBase.z
  );

  const sightDir = new THREE.Vector3();
  const maxSightProbe = Math.max(maxHoriz * 0.8, eyeHeight * 4);
  const maxRadialProbe = Math.max(bodyRadius * 6, eyeHeight * 1.8);

  const scoreCandidate = (pos, isInsideBounds) => {
    snapSpawnYToWalkablePlinth(pos, obstacleGeometry, effectiveFloorY, eyeHeight, maxStepHeight);
    if (!isBodyClear(pos, obstacleGeometry, bodyOpts)) return null;

    sightDir.set(lookFocus.x - pos.x, 0, lookFocus.z - pos.z);
    const distToCenter = sightDir.length();
    if (distToCenter > 1e-4) {
      sightDir.multiplyScalar(1 / distToCenter);
    } else {
      sightDir.set(0, 0, -1);
    }

    const forwardClear = Math.min(maxSightProbe, obstacleGeometry.distance(pos, sightDir, maxSightProbe));
    const radialClear = measureMinRadialClearance(pos, obstacleGeometry, eyeHeight, maxRadialProbe);

    const insideBonus = isInsideBounds ? 2.5 : 0;
    const frontBias = size.z > 0.5 ? ((pos.z - center.z) / Math.max(size.z * 0.5, 1)) * 0.65 : 0;
    const sightScore = Math.min(forwardClear / Math.max(bodyRadius * 5, 1), 2.5) * 1.4;
    const radialScore = Math.min(radialClear / Math.max(bodyRadius * 3, 1), 2.0) * 1.2;
    const idealDist = Math.max(bodyRadius * 4, Math.min(maxHoriz * 0.35, eyeHeight * 6));
    const distPenalty = Math.abs(distToCenter - idealDist) / Math.max(maxHoriz, 2);

    return {
      pos: pos.clone(),
      forwardClear,
      radialClear,
      score: insideBonus + frontBias + sightScore + radialScore - distPenalty * 0.5,
    };
  };

  // ------------------------------------------------------------------
  // 1. Interior room/building & doorway entrance detection
  // ------------------------------------------------------------------
  let bestInterior = null;

  const doorwayHints = collectDoorwayHints(fullPlantRootList);
  for (let i = 0; i < doorwayHints.length; i++) {
    const hint = doorwayHints[i];
    const offsets = [
      [0, 0],
      [0, bodyRadius * 2.2],
      [0, -bodyRadius * 2.2],
      [bodyRadius * 2.2, 0],
      [-bodyRadius * 2.2, 0],
    ];
    for (let o = 0; o < offsets.length; o++) {
      const cand = new THREE.Vector3(hint.x + offsets[o][0], spawnY, hint.z + offsets[o][1]);
      const inside =
        cand.x >= plantBounds.min.x && cand.x <= plantBounds.max.x &&
        cand.z >= plantBounds.min.z && cand.z <= plantBounds.max.z;
      const evaluated = scoreCandidate(cand, inside);
      if (!evaluated) continue;
      if (evaluated.forwardClear < bodyRadius * 2.0) continue;
      const bonusScore = evaluated.score + 1.5;
      if (!bestInterior || bonusScore > bestInterior.score) {
        bestInterior = { ...evaluated, score: bonusScore };
      }
    }
  }

  // Interior enclosed-building grid search: requires ceiling overhead AND >= 2 surrounding walls
  const interiorSearchBounds = preferredIsLargeBuilding ? preferredBounds : plantBounds;
  const intSize = interiorSearchBounds.getSize(new THREE.Vector3());
  const intSpan = Math.max(intSize.x, intSize.z);
  const ceilingProbeMax = Math.max(intSize.y + eyeHeight, eyeHeight * 5);
  const wallProbeMax = Math.max(bodyRadius * 4, intSpan * 0.65);

  if (intSize.x > bodyRadius * 3 && intSize.z > bodyRadius * 3 && intSize.y > eyeHeight * 1.1) {
    const insetX = Math.min(intSize.x * 0.14, Math.max(bodyRadius * 1.5, 0.6));
    const insetZ = Math.min(intSize.z * 0.14, Math.max(bodyRadius * 1.5, 0.6));
    const minIX = interiorSearchBounds.min.x + insetX;
    const maxIX = interiorSearchBounds.max.x - insetX;
    const minIZ = interiorSearchBounds.min.z + insetZ;
    const maxIZ = interiorSearchBounds.max.z - insetZ;

    if (maxIX > minIX && maxIZ > minIZ) {
      for (let gx = 0; gx < 5; gx++) {
        const x = minIX + (maxIX - minIX) * (gx / 4);
        for (let gz = 0; gz < 5; gz++) {
          const z = minIZ + (maxIZ - minIZ) * (gz / 4);
          const cand = new THREE.Vector3(x, spawnY, z);

          // Must have a ceiling overhead AND at least 2 surrounding walls (not an outdoor pipe bridge/solar overhang)
          const ceilDist = obstacleGeometry.distance(cand, UP_DIR, ceilingProbeMax);
          if (!Number.isFinite(ceilDist) || ceilDist < eyeHeight * 0.25) continue;
          const wallCount = countSurroundingWalls(cand, obstacleGeometry, eyeHeight, wallProbeMax);
          if (wallCount < 2) continue;

          const evaluated = scoreCandidate(cand, true);
          if (!evaluated) continue;
          if (evaluated.forwardClear < bodyRadius * 2.5) continue;
          if (!bestInterior || evaluated.score > bestInterior.score) {
            bestInterior = evaluated;
          }
        }
      }
    }
  }

  if (bestInterior) {
    const target = computeLookTarget(bestInterior.pos, lookFocus, obstacleGeometry, eyeHeight);
    return buildWalkStartResult(bestInterior.pos, target, eyeHeight, effectiveFloorY, bodyRadius, 'interior');
  }

  // ------------------------------------------------------------------
  // 2. Open-floor walkable aisles INSIDE the plant footprint & front perimeter
  // ------------------------------------------------------------------
  let bestAisle = null;
  let bestAisleInside = false;

  const gridSteps = 7;
  for (let gx = 0; gx < gridSteps; gx++) {
    const fx = gridSteps > 1 ? gx / (gridSteps - 1) : 0.5;
    const x = plantBounds.min.x + size.x * fx;
    for (let gz = 0; gz < gridSteps; gz++) {
      const fz = gridSteps > 1 ? gz / (gridSteps - 1) : 0.5;
      const z = plantBounds.min.z + size.z * fz;
      const cand = new THREE.Vector3(x, spawnY, z);
      const evaluated = scoreCandidate(cand, true);
      if (!evaluated) continue;
      if (!bestAisle || evaluated.score > bestAisle.score) {
        bestAisle = evaluated;
        bestAisleInside = true;
      }
    }
  }

  const standoffs = [bodyRadius * 2.0, bodyRadius * 4.0, Math.min(maxHoriz * 0.25, eyeHeight * 4)];
  const xSamples = [
    center.x,
    plantBounds.min.x + size.x * 0.25,
    plantBounds.min.x + size.x * 0.75,
  ];
  for (let s = 0; s < standoffs.length; s++) {
    const off = standoffs[s];
    for (let xi = 0; xi < xSamples.length; xi++) {
      const candidates = [
        new THREE.Vector3(xSamples[xi], spawnY, plantBounds.max.z + off),
        new THREE.Vector3(xSamples[xi], spawnY, plantBounds.min.z - off),
      ];
      for (let c = 0; c < candidates.length; c++) {
        const evaluated = scoreCandidate(candidates[c], false);
        if (!evaluated) continue;
        if (!bestAisle || evaluated.score > bestAisle.score) {
          bestAisle = evaluated;
          bestAisleInside = false;
        }
      }
    }
  }

  if (bestAisle) {
    const target = computeLookTarget(bestAisle.pos, lookFocus, obstacleGeometry, eyeHeight);
    return buildWalkStartResult(
      bestAisle.pos,
      target,
      eyeHeight,
      effectiveFloorY,
      bodyRadius,
      bestAisleInside ? 'aisle' : 'approach'
    );
  }

  // ------------------------------------------------------------------
  // 3. Guaranteed unobstructed fallback (outer bounds step-back + ultimate elevated escape)
  // ------------------------------------------------------------------
  const baseStandoff = Math.max(bodyRadius * 4, Math.min(maxHoriz * 0.35, eyeHeight * 4));
  const fallbackPos = new THREE.Vector3(center.x, spawnY, plantBounds.max.z + baseStandoff);
  snapSpawnYToWalkablePlinth(fallbackPos, obstacleGeometry, effectiveFloorY, eyeHeight, maxStepHeight);

  let found = isBodyClear(fallbackPos, obstacleGeometry, bodyOpts);
  const stepUnit = Math.max(bodyRadius * 2.2, 0.6);

  if (!found) {
    for (let step = 1; step <= 12; step++) {
      const cand = new THREE.Vector3(center.x, spawnY, plantBounds.max.z + baseStandoff + step * stepUnit);
      snapSpawnYToWalkablePlinth(cand, obstacleGeometry, effectiveFloorY, eyeHeight, maxStepHeight);
      if (isBodyClear(cand, obstacleGeometry, bodyOpts)) {
        fallbackPos.copy(cand);
        found = true;
        break;
      }
    }
  }

  if (!found) {
    const baseRing = Math.hypot(size.x * 0.5, size.z * 0.5) + baseStandoff;
    for (let ring = 0; ring <= 10 && !found; ring++) {
      const r = baseRing + ring * stepUnit * 1.5;
      for (let a = 0; a < RADIAL_12.length; a++) {
        const d = RADIAL_12[a];
        const cand = new THREE.Vector3(center.x + d.x * r, spawnY, center.z + d.z * r);
        snapSpawnYToWalkablePlinth(cand, obstacleGeometry, effectiveFloorY, eyeHeight, maxStepHeight);
        if (isBodyClear(cand, obstacleGeometry, bodyOpts)) {
          fallbackPos.copy(cand);
          found = true;
          break;
        }
      }
    }
  }

  // Step outside full obstacleGeometry.bounds.max.z + standoff if another surrounding mesh blocked plantBounds
  if (!found && !obstacleGeometry.bounds.isEmpty()) {
    const outerCand = new THREE.Vector3(center.x, spawnY, obstacleGeometry.bounds.max.z + baseStandoff);
    if (isBodyClear(outerCand, obstacleGeometry, bodyOpts)) {
      fallbackPos.copy(outerCand);
      found = true;
    }
  }

  // Ultimate guaranteed-clear escape above all obstacles
  if (!found && !obstacleGeometry.bounds.isEmpty()) {
    fallbackPos.set(
      center.x,
      Math.max(spawnY, obstacleGeometry.bounds.max.y + eyeHeight + 0.5),
      plantBounds.max.z + baseStandoff
    );
  }

  const target = computeLookTarget(fallbackPos, lookFocus, obstacleGeometry, eyeHeight);
  return buildWalkStartResult(fallbackPos, target, eyeHeight, effectiveFloorY, bodyRadius, 'approach');
}

/**
 * Computes a walk start from the current perspective camera position and look target.
 * Clamps elevation to `>= floorY + eyeHeight`, nudges to nearest unobstructed point if trapped,
 * and falls back to `computePlantWalkStart` if local nudge rings are all obstructed.
 *
 * @param {{ cameraPosition: THREE.Vector3, cameraTarget?: THREE.Vector3, obstacleRoots?: any, floorY?: number, eyeHeight?: number }} options
 */
export function computeCurrentViewWalkStart({
  cameraPosition,
  cameraTarget,
  obstacleRoots,
  floorY = 0,
  eyeHeight: explicitEyeHeight,
} = {}) {
  const obsRootList = toRootArray(obstacleRoots);
  const obstacleMeshes = collectWalkMeshes(obsRootList);
  const obstacleGeometry = new WalkGeometry(obstacleMeshes);

  const effectiveFloorY = Number.isFinite(floorY) ? floorY : 0;
  const eyeHeight =
    Number.isFinite(explicitEyeHeight) && explicitEyeHeight > 0.05
      ? explicitEyeHeight
      : inferWalkEyeHeight(computeFocusedPlantBounds(obstacleGeometry), obsRootList);
  const bodyRadius = Math.max(0.16, eyeHeight * 0.22);
  const maxStepHeight = Math.min(0.28, eyeHeight * 0.17);
  const minEyeY = effectiveFloorY + eyeHeight;
  const bodyOpts = { eyeHeight, bodyRadius, floorY: effectiveFloorY, maxStepHeight };

  const startPos = cameraPosition ? cameraPosition.clone() : new THREE.Vector3(0, minEyeY, 5);
  if (startPos.y < minEyeY) {
    startPos.y = minEyeY;
  }

  const lookDir = new THREE.Vector3(0, 0, -1);
  if (cameraTarget && cameraPosition) {
    lookDir.subVectors(cameraTarget, cameraPosition);
    if (lookDir.lengthSq() > 1e-8) {
      lookDir.normalize();
    } else {
      lookDir.set(0, 0, -1);
    }
  }

  if (!isBodyClear(startPos, obstacleGeometry, bodyOpts)) {
    const backHoriz = new THREE.Vector3(-lookDir.x, 0, -lookDir.z);
    if (backHoriz.lengthSq() > 1e-6) {
      backHoriz.normalize();
    } else {
      backHoriz.set(0, 0, 1);
    }

    const searchRadii = [
      bodyRadius * 0.6,
      bodyRadius * 1.1,
      bodyRadius * 1.75,
      bodyRadius * 2.5,
      bodyRadius * 3.5,
      bodyRadius * 5.0,
      bodyRadius * 7.5,
      bodyRadius * 11.0,
      bodyRadius * 16.0,
    ];

    const yOffsets = [0, eyeHeight * 0.5, eyeHeight * 1.1];
    let found = false;

    for (let yi = 0; yi < yOffsets.length && !found; yi++) {
      const y = Math.max(minEyeY, startPos.y + yOffsets[yi]);

      for (let ri = 0; ri < searchRadii.length && !found; ri++) {
        const r = searchRadii[ri];
        const backCand = new THREE.Vector3(
          startPos.x + backHoriz.x * r,
          y,
          startPos.z + backHoriz.z * r
        );
        if (isBodyClear(backCand, obstacleGeometry, bodyOpts)) {
          startPos.copy(backCand);
          found = true;
          break;
        }

        for (let ai = 0; ai < RADIAL_12.length; ai++) {
          const d = RADIAL_12[ai];
          const cand = new THREE.Vector3(startPos.x + d.x * r, y, startPos.z + d.z * r);
          if (isBodyClear(cand, obstacleGeometry, bodyOpts)) {
            startPos.copy(cand);
            found = true;
            break;
          }
        }
      }
    }

    // Guaranteed fallback so user NEVER starts trapped inside an obstacle
    if (!found) {
      const fallback = computePlantWalkStart({
        plantRoots: obsRootList,
        obstacleRoots: obsRootList,
        floorY: effectiveFloorY,
      });
      return {
        ...fallback,
        mode: 'current',
      };
    }
  }

  const targetDist = Math.max(2.0, eyeHeight * 2.0);
  const target = startPos.clone().addScaledVector(lookDir, targetDist);
  return buildWalkStartResult(startPos, target, eyeHeight, effectiveFloorY, bodyRadius, 'current');
}
