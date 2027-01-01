// Clean Layered 3D Plant Walkthrough Public Barrel

export { createThreeViewportWalkAdapter } from './adapters/threeViewportWalkAdapter.js';
export { WalkController3D, WALK_DIRECTIONS } from './application/walkController3D.js';
export { createWalkControlsUi, ensureWalk3dStyles } from './presentation/walkControlsUi.js';
export {
  computePlantWalkStart,
  computeCurrentViewWalkStart,
  inferWalkEyeHeight,
} from './domain/walkSpawn3D.js';
export {
  WalkGeometry,
  WalkObstacleScene,
  collectWalkMeshes,
  isBodyClear,
  resolveWalkDisplacement,
  isWalkVisible,
  isWalkObstacleMesh,
} from './domain/walkCollision3D.js';
