// Pure 2D Viewport Navigation Domain Module (Zoom, Pan, and Keyboard Command Mapping).
// STRICTLY PURE .js ESM: shared directly by Node.js unit tests AND Browser ES modules
// across Builder, Go/Run, and exported .ZIP/.EXE runtimes.
// Zero DOM, zero window/document, zero Node built-ins, zero Three.js, zero external dependencies.

export const ZOOM_MIN = 0.2;
export const ZOOM_MAX = 3.5;
export const ZOOM_STEP_FACTOR = 1.2;
export const PAN_STEP_PX = 80;
export const PAN_FAST_MULTIPLIER = 2.5;
export const PAN_DIRECTIONS = Object.freeze(['up', 'down', 'left', 'right']);

const ARROW_KEY_TO_DIRECTION = Object.freeze({
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
});

/**
 * Coerce a candidate numeric input to a finite number or null.
 * Rejects booleans, empty strings, null/undefined, NaN, and Infinity so
 * malformed viewport state never poisons transform math.
 */
function toFiniteNumber(value) {
  if (
    value === null ||
    value === undefined ||
    typeof value === 'boolean' ||
    (typeof value === 'string' && value.trim() === '')
  ) {
    return null;
  }
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

/**
 * Safely clamp a numeric zoom level into [minZoom, maxZoom].
 * Falls back to 1 (neutral scale) for non-finite inputs so corrupt or
 * uninitialized zoom values never collapse or blow up the 2D canvas.
 */
export function clampZoom(zoom, minZoom = ZOOM_MIN, maxZoom = ZOOM_MAX) {
  const rawMin = toFiniteNumber(minZoom);
  const rawMax = toFiniteNumber(maxZoom);
  const safeMin = rawMin !== null && rawMin > 0 ? rawMin : ZOOM_MIN;
  const safeMax = rawMax !== null && rawMax > 0 ? rawMax : ZOOM_MAX;
  // Normalize inverted bounds so callers with custom limits never produce out-of-range results.
  const lower = Math.min(safeMin, safeMax);
  const upper = Math.max(safeMin, safeMax);

  const numericZoom = toFiniteNumber(zoom);
  const candidate = numericZoom !== null ? numericZoom : 1;

  if (candidate < lower) return lower;
  if (candidate > upper) return upper;
  return candidate;
}

/**
 * Compute a new { x, y, zoom } camera transform zoomed around screen anchor (anchorX, anchorY).
 * Pinning the world point under the anchor prevents the plant schematic from drifting
 * off-screen during toolbar +/- clicks, keyboard shortcuts, or cursor-centered wheel zoom.
 */
export function computeAnchoredZoom(view, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const {
    factor = ZOOM_STEP_FACTOR,
    targetZoom = null,
    anchorX = 0,
    anchorY = 0,
    minZoom = ZOOM_MIN,
    maxZoom = ZOOM_MAX,
  } = opts;

  const vx = toFiniteNumber(view?.x) ?? 0;
  const vy = toFiniteNumber(view?.y) ?? 0;
  const rawViewZoom = toFiniteNumber(view?.zoom);
  // Preserve positive finite view.zoom for world-point projection so anchor invariance holds exactly.
  const currentZoom = rawViewZoom !== null && rawViewZoom > 0 ? rawViewZoom : 1;

  const explicitTarget = toFiniteNumber(targetZoom);
  let desiredZoom;
  if (explicitTarget !== null) {
    desiredZoom = explicitTarget;
  } else {
    const rawFactor = toFiniteNumber(factor);
    const safeFactor = rawFactor !== null && rawFactor > 0 ? rawFactor : 1;
    desiredZoom = currentZoom * safeFactor;
  }

  const nextZoom = clampZoom(desiredZoom, minZoom, maxZoom);

  // Short-circuit when zoom is unchanged (e.g., already at min/max boundary)
  // to avoid introducing floating-point drift into x/y on repeated boundary clicks.
  if (nextZoom === currentZoom) {
    return { x: vx, y: vy, zoom: nextZoom };
  }

  const ax = toFiniteNumber(anchorX) ?? 0;
  const ay = toFiniteNumber(anchorY) ?? 0;

  // Convert screen anchor into world coordinates, then solve for the new offset
  // that maps the exact same world point back onto (ax, ay) at nextZoom.
  const worldX = (ax - vx) / currentZoom;
  const worldY = (ay - vy) / currentZoom;
  const nextX = ax - worldX * nextZoom;
  const nextY = ay - worldY * nextZoom;

  return { x: nextX, y: nextY, zoom: nextZoom };
}

/**
 * Compute a new { x, y, zoom } camera transform shifted along a cardinal direction.
 * Only camera offset (view.x / view.y) is changed — plant component coordinates are
 * never mutated, keeping saved schematics deterministic across viewport navigation.
 */
export function computeDirectionalPan(view, direction, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const {
    stepPx = PAN_STEP_PX,
    fast = false,
    fastMultiplier = PAN_FAST_MULTIPLIER,
  } = opts;

  const vx = toFiniteNumber(view?.x) ?? 0;
  const vy = toFiniteNumber(view?.y) ?? 0;
  const rawViewZoom = toFiniteNumber(view?.zoom);
  const zoom = rawViewZoom !== null && rawViewZoom > 0 ? rawViewZoom : 1;

  const rawStep = toFiniteNumber(stepPx);
  const baseStep = rawStep !== null && rawStep >= 0 ? rawStep : PAN_STEP_PX;
  const rawMultiplier = toFiniteNumber(fastMultiplier);
  const safeMultiplier = rawMultiplier !== null && rawMultiplier > 0 ? rawMultiplier : PAN_FAST_MULTIPLIER;
  const step = fast ? baseStep * safeMultiplier : baseStep;

  const dir = typeof direction === 'string' ? direction.trim().toLowerCase() : '';

  // Camera pans in screen-space opposite to content displacement:
  // looking 'up' moves the canvas content downward (+y) so higher plant areas enter view.
  if (dir === 'up') {
    return { x: vx, y: vy + step, zoom };
  }
  if (dir === 'down') {
    return { x: vx, y: vy - step, zoom };
  }
  if (dir === 'left') {
    return { x: vx + step, y: vy, zoom };
  }
  if (dir === 'right') {
    return { x: vx - step, y: vy, zoom };
  }

  // Return an immutable copy unchanged for unknown directions so callers can rely on safe no-ops.
  return { x: vx, y: vy, zoom };
}

/**
 * Map a keyboard event descriptor into a pure 2D viewport navigation command or null.
 * Suppresses shortcuts when typing in inputs, interacting with modals, or navigating
 * in 3D/Walk3D modes so 2D hotkeys never hijack other controls or accessibility flows.
 */
export function resolveNavigationCommandFromKey(eventLike = {}) {
  const evt = eventLike && typeof eventLike === 'object' ? eventLike : {};
  const {
    key = '',
    code = '',
    ctrlKey = false,
    metaKey = false,
    altKey = false,
    shiftKey = false,
    isEditableTarget = false,
    isModalOpen = false,
    isWalk3dActive = false,
    is2dActive = true,
  } = evt;

  // Yield immediately whenever another UI context owns keyboard focus or Alt browser chords are used.
  if (isEditableTarget || isModalOpen || isWalk3dActive || !is2dActive || altKey) {
    return null;
  }

  const normalizedKey = typeof key === 'string' ? key : '';
  const normalizedCode = typeof code === 'string' ? code : '';
  const hasPrimaryModifier = Boolean(ctrlKey || metaKey);

  // Arrow keys pan only without Ctrl/Meta so OS/browser/app modifier shortcuts remain intact.
  const arrowDirection = ARROW_KEY_TO_DIRECTION[normalizedKey] || ARROW_KEY_TO_DIRECTION[normalizedCode];
  if (arrowDirection && !hasPrimaryModifier) {
    return { type: 'pan', direction: arrowDirection, fast: Boolean(shiftKey) };
  }

  // Zoom in (+, =, or NumpadAdd) works both standalone and with Ctrl/Meta zoom chords.
  if (
    normalizedKey === '+' ||
    normalizedKey === '=' ||
    normalizedCode === 'NumpadAdd' ||
    normalizedKey === 'NumpadAdd'
  ) {
    return { type: 'zoom', direction: 'in' };
  }

  // Zoom out (-, _, or NumpadSubtract) works both standalone and with Ctrl/Meta zoom chords.
  if (
    normalizedKey === '-' ||
    normalizedKey === '_' ||
    normalizedCode === 'NumpadSubtract' ||
    normalizedKey === 'NumpadSubtract'
  ) {
    return { type: 'zoom', direction: 'out' };
  }

  // Ctrl/Cmd+0 fits the plant schematic to the viewport, matching standard CAD/browser conventions.
  if (
    hasPrimaryModifier &&
    (normalizedKey === '0' || normalizedCode === 'Numpad0' || normalizedKey === 'Numpad0')
  ) {
    return { type: 'fit' };
  }

  return null;
}
