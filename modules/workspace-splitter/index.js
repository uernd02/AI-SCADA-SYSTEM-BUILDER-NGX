/**
 * ============================================================================
 * MODULE: workspace-splitter / index.js
 * LAYER:  Public Module Facade (Clean Architecture Boundary)
 * ============================================================================
 *
 * Consumers outside `modules/workspace-splitter` should import exclusively
 * from this public entry point rather than reaching into internal layer
 * subdirectories (`domain/`, `infrastructure/`, `presentation/`).
 */

export {
  attachSplitter,
  attachVerticalSplitter,
  attachHorizontalSplitter,
} from './presentation/splitterController.js';

export {
  createSplitterStorageAdapter,
} from './infrastructure/splitterStorageAdapter.js';

export {
  normalizeSplitterBounds,
  resolveEffectiveBounds,
  clampSplitSize,
  resolveNextSizeFromPointer,
  resolveNextSizeFromKey,
  computeRatio,
  sizeFromRatio,
} from './domain/splitterBounds.js';
