/**
 * ============================================================================
 * MODULE: workspace-splitter / domain / splitterBounds.js
 * LAYER:  Pure Domain Layer (Browser + Node ESM Isomorphic)
 * ============================================================================
 *
 * ARCHITECTURAL CONTRACT:
 *   - ZERO imports, ZERO DOM access, ZERO window/localStorage access.
 *   - Pure, deterministic functions for workspace pane splitter geometry,
 *     viewport-safe clamping, pointer delta resolution, keyboard navigation,
 *     and proportional ratio conversion.
 */

const DEFAULT_MIN_SIZE = 120;
const DEFAULT_STEP_SIZE = 16;
const DEFAULT_LARGE_STEP_MULTIPLIER = 3;

function isFiniteNonNegative(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isFinitePositive(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function isValidRatio(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 1;
}

function extractClientAxis(pos, orientation) {
  if (typeof pos === 'number') {
    return Number.isFinite(pos) ? pos : NaN;
  }
  if (pos && typeof pos === 'object') {
    const axisVal = orientation === 'horizontal'
      ? (pos.clientY ?? pos.y)
      : (pos.clientX ?? pos.x);
    return typeof axisVal === 'number' && Number.isFinite(axisVal) ? axisVal : NaN;
  }
  return NaN;
}

/**
 * Normalizes raw splitter bound configuration into consistent numeric values.
 *
 * @param {object} [options]
 * @param {number} [options.min]
 * @param {number} [options.max]
 * @param {number} [options.defaultSize]
 * @param {number} [options.step]
 * @returns {{ min: number, max: number, defaultSize: number, step: number }}
 */
export function normalizeSplitterBounds({ min, max, defaultSize, step } = {}) {
  const normalizedMin = isFiniteNonNegative(min) ? Math.round(min) : DEFAULT_MIN_SIZE;

  let normalizedMax = Number.POSITIVE_INFINITY;
  if (isFiniteNonNegative(max)) {
    normalizedMax = Math.max(normalizedMin, Math.round(max));
  }

  const normalizedStep = isFinitePositive(step) ? Math.round(step) : DEFAULT_STEP_SIZE;

  let normalizedDefault = normalizedMin;
  if (typeof defaultSize === 'number' && Number.isFinite(defaultSize)) {
    normalizedDefault = Math.round(
      Math.min(normalizedMax, Math.max(normalizedMin, defaultSize)),
    );
  }

  return {
    min: normalizedMin,
    max: normalizedMax,
    defaultSize: normalizedDefault,
    step: normalizedStep,
  };
}

/**
 * Resolves the effective [min, max] pixel limits for a splitter given the
 * current container size, maximum ratio, and minimum size of the opposite pane.
 * Guarantees that even when the viewport shrinks smaller than `min + minOtherPane`,
 * the resolved range remains valid (`min <= max`) and never overflows the container.
 *
 * @param {object} [options]
 * @param {number} [options.min]
 * @param {number} [options.max]
 * @param {number} [options.containerSize]
 * @param {number} [options.maxRatio]
 * @param {number} [options.minOtherPane]
 * @returns {{ min: number, max: number }}
 */
export function resolveEffectiveBounds({
  min,
  max,
  containerSize,
  maxRatio,
  minOtherPane,
} = {}) {
  const baseMin = isFiniteNonNegative(min) ? Math.round(min) : 0;
  let effectiveMax = isFiniteNonNegative(max) ? Math.round(max) : Number.POSITIVE_INFINITY;

  if (isFinitePositive(containerSize)) {
    const safeContainer = Math.floor(containerSize);
    effectiveMax = Math.min(effectiveMax, safeContainer);

    if (isValidRatio(maxRatio)) {
      effectiveMax = Math.min(effectiveMax, Math.floor(safeContainer * maxRatio));
    }

    if (isFiniteNonNegative(minOtherPane)) {
      const otherPaneAllowance = Math.max(0, Math.floor(safeContainer - minOtherPane));
      effectiveMax = Math.min(effectiveMax, otherPaneAllowance);
    }

    effectiveMax = Math.max(0, effectiveMax);
  } else if (Number.isFinite(effectiveMax)) {
    effectiveMax = Math.max(baseMin, effectiveMax);
  }

  const effectiveMin = Number.isFinite(effectiveMax)
    ? Math.min(baseMin, effectiveMax)
    : baseMin;

  return {
    min: effectiveMin,
    max: effectiveMax,
  };
}

/**
 * Clamps a candidate pane size (in px) so both panes remain usable even when
 * the viewport or container shrinks.
 *
 * @param {number} value
 * @param {object} [options]
 * @param {number} [options.min]
 * @param {number} [options.max]
 * @param {number} [options.containerSize]
 * @param {number} [options.maxRatio]
 * @param {number} [options.minOtherPane]
 * @param {number} [options.defaultSize]
 * @returns {number}
 */
export function clampSplitSize(
  value,
  { min, max, containerSize, maxRatio, minOtherPane, defaultSize } = {},
) {
  const effective = resolveEffectiveBounds({
    min,
    max,
    containerSize,
    maxRatio,
    minOtherPane,
  });

  let numeric = value;
  if (typeof numeric !== 'number' || !Number.isFinite(numeric)) {
    if (typeof defaultSize === 'number' && Number.isFinite(defaultSize)) {
      numeric = defaultSize;
    } else {
      numeric = effective.min;
    }
  }

  const clamped = Math.min(effective.max, Math.max(effective.min, Math.round(numeric)));
  return Number.isFinite(clamped) ? clamped : 0;
}

/**
 * Computes the next clamped pane size from a pointer drag gesture.
 *
 * Orientation convention:
 *   - 'vertical': vertical divider bar resizing width along the X axis.
 *   - 'horizontal': horizontal divider bar resizing height along the Y axis.
 *   - `invertDelta: true`: dragging toward negative coordinates (left/up)
 *     increases pane size (e.g., right-docked inspector or bottom drawer).
 *
 * @param {object} params
 * @param {'vertical'|'horizontal'} [params.orientation='vertical']
 * @param {number|{x?:number,y?:number,clientX?:number,clientY?:number}} params.startClientPos
 * @param {number|{x?:number,y?:number,clientX?:number,clientY?:number}} params.currentClientPos
 * @param {number} params.startSize
 * @param {boolean} [params.invertDelta=false]
 * @param {object} [params.bounds]
 * @returns {number}
 */
export function resolveNextSizeFromPointer({
  orientation = 'vertical',
  startClientPos,
  currentClientPos,
  startSize,
  invertDelta = false,
  bounds = {},
} = {}) {
  const startAxis = extractClientAxis(startClientPos, orientation);
  const currentAxis = extractClientAxis(currentClientPos, orientation);
  const baseSize = typeof startSize === 'number' && Number.isFinite(startSize)
    ? startSize
    : (bounds?.defaultSize ?? bounds?.min ?? 0);

  if (!Number.isFinite(startAxis) || !Number.isFinite(currentAxis)) {
    return clampSplitSize(baseSize, bounds);
  }

  const rawDelta = currentAxis - startAxis;
  const signedDelta = invertDelta ? -rawDelta : rawDelta;
  return clampSplitSize(baseSize + signedDelta, bounds);
}

/**
 * Computes the next clamped pane size in response to keyboard navigation.
 *
 * Supported keys:
 *   - Vertical splitter: `ArrowRight` (+), `ArrowLeft` (-), `Home` (min), `End` (max)
 *   - Horizontal splitter: `ArrowDown` (+), `ArrowUp` (-), `Home` (min), `End` (max)
 *   - `PageUp` (+largeStep) / `PageDown` (-largeStep)
 *   - When `shiftKey` is true, arrow keys move by `largeStep` (defaults to `step * 3`).
 *   - When `invertDelta` is true, directional arrow deltas are inverted so arrow
 *     movement matches visual divider travel.
 *
 * @param {number} currentSize
 * @param {string} key
 * @param {object} [options]
 * @param {'vertical'|'horizontal'} [options.orientation='vertical']
 * @param {boolean} [options.invertDelta=false]
 * @param {number} [options.step=16]
 * @param {number} [options.largeStep]
 * @param {boolean} [options.shiftKey=false]
 * @param {object} [options.bounds]
 * @returns {number}
 */
export function resolveNextSizeFromKey(
  currentSize,
  key,
  {
    orientation = 'vertical',
    invertDelta = false,
    step = DEFAULT_STEP_SIZE,
    largeStep,
    shiftKey = false,
    bounds = {},
  } = {},
) {
  const safeCurrent = clampSplitSize(currentSize, bounds);
  const effectiveStep = isFinitePositive(step) ? Math.round(step) : DEFAULT_STEP_SIZE;
  const effectiveLargeStep = isFinitePositive(largeStep)
    ? Math.round(largeStep)
    : effectiveStep * DEFAULT_LARGE_STEP_MULTIPLIER;
  const effectiveBounds = resolveEffectiveBounds(bounds);

  if (key === 'Home') {
    return clampSplitSize(effectiveBounds.min, bounds);
  }

  if (key === 'End') {
    if (Number.isFinite(effectiveBounds.max)) {
      return clampSplitSize(effectiveBounds.max, bounds);
    }
    return safeCurrent;
  }

  const moveAmount = shiftKey ? effectiveLargeStep : effectiveStep;
  let direction = 0;

  if (orientation === 'horizontal') {
    if (key === 'ArrowDown') direction = 1;
    else if (key === 'ArrowUp') direction = -1;
    else if (key === 'PageDown') direction = 1;
    else if (key === 'PageUp') direction = -1;
  } else {
    if (key === 'ArrowRight') direction = 1;
    else if (key === 'ArrowLeft') direction = -1;
    else if (key === 'PageUp') direction = 1;
    else if (key === 'PageDown') direction = -1;
  }

  if (direction === 0) {
    return safeCurrent;
  }

  const isPageKey = key === 'PageUp' || key === 'PageDown';
  const magnitude = isPageKey ? effectiveLargeStep : moveAmount;
  const signedDelta = (invertDelta ? -direction : direction) * magnitude;

  return clampSplitSize(safeCurrent + signedDelta, bounds);
}

/**
 * Computes the normalized ratio `[0, 1]` of a pane size within its container.
 *
 * @param {number} size
 * @param {number} containerSize
 * @returns {number}
 */
export function computeRatio(size, containerSize) {
  if (!isFinitePositive(containerSize) || typeof size !== 'number' || !Number.isFinite(size)) {
    return 0;
  }
  const ratio = size / containerSize;
  return Math.min(1, Math.max(0, ratio));
}

/**
 * Converts a normalized ratio `[0, 1]` back into a clamped pixel size for the
 * given container dimension and bounds.
 *
 * @param {number} ratio
 * @param {number} containerSize
 * @param {object} [bounds]
 * @returns {number}
 */
export function sizeFromRatio(ratio, containerSize, bounds = {}) {
  const effectiveBounds = { ...bounds, containerSize };
  if (
    !isFinitePositive(containerSize) ||
    typeof ratio !== 'number' ||
    !Number.isFinite(ratio)
  ) {
    return clampSplitSize(bounds?.defaultSize ?? bounds?.min ?? 0, effectiveBounds);
  }
  const clampedRatio = Math.min(1, Math.max(0, ratio));
  return clampSplitSize(clampedRatio * containerSize, effectiveBounds);
}
