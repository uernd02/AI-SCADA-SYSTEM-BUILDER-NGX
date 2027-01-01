// Presentation-layer HUD bar & 3x3 directional pad for 3D Plant Walkthrough.
// Pure DOM presentation: zero Three.js imports, zero collision math, zero app store imports.

const STYLE_LINK_ID = 'walk3d-styles-link';
const STYLE_HREF = new URL('./walk3d.css', import.meta.url).href;
const BLOCKED_FLASH_MS = 450;
const QUICK_TAP_THRESHOLD_MS = 130;

const MOUSE_MODE_OPTIONS = Object.freeze([
  { value: 'look', label: 'Look around' },
  { value: 'move', label: 'Move direction' },
]);

const SPEED_OPTIONS = Object.freeze([
  { value: '0.25', label: '0.25×' },
  { value: '0.5', label: '0.5×' },
  { value: '1', label: '1×' },
  { value: '2', label: '2×' },
  { value: '5', label: '5×' },
]);

const PAD_CELLS = Object.freeze([
  // Row 1
  { type: 'btn', direction: 'turnLeft', glyph: '↶', label: 'Turn left' },
  { type: 'btn', direction: 'forward', glyph: '↑', label: 'Forward (W / ↑)' },
  { type: 'btn', direction: 'turnRight', glyph: '↷', label: 'Turn right' },
  // Row 2
  { type: 'btn', direction: 'left', glyph: '←', label: 'Move left (A / ←)' },
  { type: 'center', label: 'WALK' },
  { type: 'btn', direction: 'right', glyph: '→', label: 'Move right (D / →)' },
  // Row 3
  { type: 'btn', direction: 'down', glyph: '−', label: 'Move down (Q)' },
  { type: 'btn', direction: 'back', glyph: '↓', label: 'Back (S / ↓)' },
  { type: 'btn', direction: 'up', glyph: '+', label: 'Move up (E)' },
]);

/**
 * Ensures the scoped walk3d stylesheet is linked once in document.head.
 */
export function ensureWalk3dStyles() {
  if (typeof document === 'undefined' || !document.head) return;
  if (document.getElementById(STYLE_LINK_ID)) return;
  const link = document.createElement('link');
  link.id = STYLE_LINK_ID;
  link.rel = 'stylesheet';
  link.href = STYLE_HREF;
  document.head.appendChild(link);
}

/**
 * Creates the Walk Mode top overlay bar and bottom-left 3x3 directional pad inside `hostEl`.
 *
 * @param {{
 *   hostEl: HTMLElement,
 *   controller: {
 *     mouseMode?: string,
 *     speedMultiplier?: number,
 *     setMouseMode?: (mode: string) => void,
 *     setSpeedMultiplier?: (mult: number) => void,
 *     setButton?: (dir: string, pressed: boolean) => void,
 *     tap?: (dir: string) => void,
 *   },
 *   onExit?: () => void,
 * }} options
 * @returns {{ showBlocked: (info?: any) => void, dispose: () => void }}
 */
export function createWalkControlsUi({ hostEl, controller, onExit } = {}) {
  ensureWalk3dStyles();

  if (!hostEl || typeof document === 'undefined') {
    return {
      showBlocked() {},
      dispose() {},
    };
  }

  let disposed = false;
  let blockedTimer = 0;

  /** @type {Map<number, { direction: string, button: HTMLButtonElement, held: boolean, holdTimer: ReturnType<typeof setTimeout> | null }>} */
  const activePointers = new Map();
  let windowPointerFallbackBound = false;

  const stopUiEvent = (ev) => {
    ev.stopPropagation();
  };

  const stopUiWheel = (ev) => {
    ev.stopPropagation();
    ev.preventDefault();
  };

  const onWindowPointerEnd = (ev) => {
    if (!activePointers.has(ev.pointerId)) return;
    releasePointer(ev.pointerId, false, null);
  };

  function syncWindowPointerFallback() {
    if (typeof window === 'undefined') return;
    if (activePointers.size > 0 && !windowPointerFallbackBound) {
      window.addEventListener('pointerup', onWindowPointerEnd, false);
      window.addEventListener('pointercancel', onWindowPointerEnd, false);
      windowPointerFallbackBound = true;
    } else if (activePointers.size === 0 && windowPointerFallbackBound) {
      window.removeEventListener('pointerup', onWindowPointerEnd, false);
      window.removeEventListener('pointercancel', onWindowPointerEnd, false);
      windowPointerFallbackBound = false;
    }
  }

  function hasOtherHeldPointerForDirection(direction) {
    for (const entry of activePointers.values()) {
      if (entry.direction === direction && entry.held) return true;
    }
    return false;
  }

  function hasOtherPointerForDirection(direction) {
    for (const entry of activePointers.values()) {
      if (entry.direction === direction) return true;
    }
    return false;
  }

  function isPointerInsideButton(ev, button) {
    if (!ev || !button || typeof button.getBoundingClientRect !== 'function') return true;
    const r = button.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return true;
    return ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom;
  }

  function releasePointer(pointerId, allowQuickTap = false, releaseEv = null) {
    const entry = activePointers.get(pointerId);
    if (!entry) return;
    activePointers.delete(pointerId);
    if (entry.holdTimer !== null) {
      clearTimeout(entry.holdTimer);
      entry.holdTimer = null;
    }
    syncWindowPointerFallback();

    const { direction, button, held } = entry;
    try {
      if (button.hasPointerCapture?.(pointerId)) {
        button.releasePointerCapture(pointerId);
      }
    } catch {
      // Ignore synthetic or detached capture release errors
    }

    if (!hasOtherPointerForDirection(direction)) {
      button.classList.remove('is-pressed');
    }
    if (held && !hasOtherHeldPointerForDirection(direction)) {
      controller?.setButton?.(direction, false);
    }

    if (allowQuickTap && !held && !disposed && isPointerInsideButton(releaseEv, button)) {
      controller?.tap?.(direction);
    }
  }

  function releasePointersForButton(button) {
    for (const [pointerId, entry] of Array.from(activePointers.entries())) {
      if (entry.button === button) {
        releasePointer(pointerId, false);
      }
    }
  }

  function releaseAllPointers() {
    for (const pointerId of Array.from(activePointers.keys())) {
      releasePointer(pointerId, false);
    }
    syncWindowPointerFallback();
  }

  // ------------------------------------------------------------------
  // 1. Top Walk Bar (.walk3d-bar)
  // ------------------------------------------------------------------
  const barEl = document.createElement('div');
  barEl.className = 'walk3d-bar';
  barEl.setAttribute('role', 'region');
  barEl.setAttribute('aria-label', '3D Plant Walkthrough Controls');

  const tagEl = document.createElement('span');
  tagEl.className = 'walk3d-tag';
  tagEl.textContent = 'WALK';
  barEl.appendChild(tagEl);

  const hintEl = document.createElement('span');
  hintEl.className = 'walk3d-hint';
  hintEl.textContent = 'WASD / Arrows: Move · Drag: Look · Q/E: Down/Up · Wheel: Step · Esc: Exit';
  hintEl.title = hintEl.textContent;
  barEl.appendChild(hintEl);

  const controlsGroupEl = document.createElement('div');
  controlsGroupEl.className = 'walk3d-controls-group';

  // Mouse mode select
  const mouseFieldEl = document.createElement('label');
  mouseFieldEl.className = 'walk3d-field';
  const mouseLabelText = document.createElement('span');
  mouseLabelText.textContent = 'Mouse';
  const mouseSelectEl = document.createElement('select');
  mouseSelectEl.className = 'walk3d-select';
  mouseSelectEl.setAttribute('aria-label', 'Mouse drag mode');
  for (const opt of MOUSE_MODE_OPTIONS) {
    const o = document.createElement('option');
    o.value = opt.value;
    o.textContent = opt.label;
    mouseSelectEl.appendChild(o);
  }
  mouseSelectEl.value = controller?.mouseMode === 'move' ? 'move' : 'look';
  mouseSelectEl.addEventListener('change', (ev) => {
    ev.stopPropagation();
    controller?.setMouseMode?.(mouseSelectEl.value);
    ev.target?.blur?.();
    controller?.focusCanvas?.();
  });
  mouseFieldEl.appendChild(mouseLabelText);
  mouseFieldEl.appendChild(mouseSelectEl);
  controlsGroupEl.appendChild(mouseFieldEl);

  // Speed select
  const speedFieldEl = document.createElement('label');
  speedFieldEl.className = 'walk3d-field';
  const speedLabelText = document.createElement('span');
  speedLabelText.textContent = 'Speed';
  const speedSelectEl = document.createElement('select');
  speedSelectEl.className = 'walk3d-select';
  speedSelectEl.setAttribute('aria-label', 'Walk speed multiplier');
  for (const opt of SPEED_OPTIONS) {
    const o = document.createElement('option');
    o.value = opt.value;
    o.textContent = opt.label;
    speedSelectEl.appendChild(o);
  }
  const initSpeed = String(controller?.speedMultiplier ?? 1);
  speedSelectEl.value = SPEED_OPTIONS.some((o) => o.value === initSpeed) ? initSpeed : '1';
  speedSelectEl.addEventListener('change', (ev) => {
    ev.stopPropagation();
    const val = Number(speedSelectEl.value);
    if (Number.isFinite(val)) {
      controller?.setSpeedMultiplier?.(val);
    }
    ev.target?.blur?.();
    controller?.focusCanvas?.();
  });
  speedFieldEl.appendChild(speedLabelText);
  speedFieldEl.appendChild(speedSelectEl);
  controlsGroupEl.appendChild(speedFieldEl);

  // Obstacle Block badge
  const collidePillEl = document.createElement('span');
  collidePillEl.className = 'walk3d-collide-pill';
  collidePillEl.setAttribute('role', 'status');
  collidePillEl.setAttribute('aria-live', 'polite');
  collidePillEl.textContent = 'Obstacle Block: ON';
  collidePillEl.title = 'Solid equipment & structure collision detection is active';
  controlsGroupEl.appendChild(collidePillEl);

  // Prominent Exit Walk button
  const exitBtnEl = document.createElement('button');
  exitBtnEl.type = 'button';
  exitBtnEl.className = 'walk3d-exit-btn';
  exitBtnEl.textContent = 'Exit Walk';
  exitBtnEl.title = 'Exit Walk Mode and restore camera (Esc)';
  exitBtnEl.addEventListener('click', (ev) => {
    ev.stopPropagation();
    ev.preventDefault();
    releaseAllPointers();
    onExit?.();
  });
  controlsGroupEl.appendChild(exitBtnEl);

  barEl.appendChild(controlsGroupEl);

  // ------------------------------------------------------------------
  // 2. Bottom-Left 3x3 Directional Pad (.walk3d-pad)
  // ------------------------------------------------------------------
  const padEl = document.createElement('div');
  padEl.className = 'walk3d-pad';
  padEl.setAttribute('role', 'group');
  padEl.setAttribute('aria-label', 'Walk directional controls');

  for (const cell of PAD_CELLS) {
    if (cell.type === 'center') {
      const centerEl = document.createElement('div');
      centerEl.className = 'walk3d-center';
      centerEl.setAttribute('aria-hidden', 'true');
      centerEl.textContent = cell.label;
      padEl.appendChild(centerEl);
      continue;
    }

    const dir = cell.direction;
    const btnEl = document.createElement('button');
    btnEl.type = 'button';
    btnEl.className = 'walk3d-btn';
    btnEl.dataset.walkDir = dir;
    btnEl.textContent = cell.glyph;
    btnEl.title = cell.label;
    btnEl.setAttribute('aria-label', cell.label);

    btnEl.addEventListener('pointerdown', (ev) => {
      ev.stopPropagation();
      if (disposed || ev.button !== 0) return;
      ev.preventDefault();
      controller?.focusCanvas?.();

      try {
        btnEl.setPointerCapture?.(ev.pointerId);
      } catch {
        // Ignore pointer capture errors on synthetic events; window fallback still catches release
      }

      const entry = { direction: dir, button: btnEl, held: false, holdTimer: null };
      entry.holdTimer = setTimeout(() => {
        entry.holdTimer = null;
        if (disposed || !activePointers.has(ev.pointerId)) return;
        entry.held = true;
        controller?.setButton?.(dir, true);
      }, QUICK_TAP_THRESHOLD_MS);
      activePointers.set(ev.pointerId, entry);
      syncWindowPointerFallback();
      btnEl.classList.add('is-pressed');
    });

    btnEl.addEventListener('pointerup', (ev) => {
      ev.stopPropagation();
      releasePointer(ev.pointerId, true, ev);
    });

    btnEl.addEventListener('pointercancel', (ev) => {
      ev.stopPropagation();
      releasePointer(ev.pointerId, false, ev);
    });

    btnEl.addEventListener('lostpointercapture', (ev) => {
      ev.stopPropagation();
      if (activePointers.has(ev.pointerId)) {
        releasePointer(ev.pointerId, false);
      } else {
        releasePointersForButton(btnEl);
      }
    });

    btnEl.addEventListener('click', (ev) => {
      ev.stopPropagation();
      // Keyboard activation (Enter / Space) produces detail === 0
      if (!disposed && ev.detail === 0) {
        controller?.tap?.(dir);
      }
    });

    padEl.appendChild(btnEl);
  }

  // Prevent UI interactions from bubbling into canvas drag/zoom handlers
  for (const el of [barEl, padEl]) {
    el.addEventListener('pointerdown', stopUiEvent);
    el.addEventListener('pointerup', stopUiEvent);
    el.addEventListener('click', stopUiEvent);
    el.addEventListener('wheel', stopUiWheel, { passive: false });
  }

  const onWindowBlur = () => {
    releaseAllPointers();
  };

  const onVisibilityChange = () => {
    if (document.hidden) {
      releaseAllPointers();
    }
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('blur', onWindowBlur);
  }
  document.addEventListener('visibilitychange', onVisibilityChange);

  hostEl.appendChild(barEl);
  hostEl.appendChild(padEl);

  function showBlocked(_info) {
    if (disposed) return;
    if (blockedTimer) {
      clearTimeout(blockedTimer);
      blockedTimer = 0;
    }
    collidePillEl.classList.add('is-blocked');
    collidePillEl.textContent = 'Obstacle Blocked';
    blockedTimer = setTimeout(() => {
      blockedTimer = 0;
      if (disposed) return;
      collidePillEl.classList.remove('is-blocked');
      collidePillEl.textContent = 'Obstacle Block: ON';
    }, BLOCKED_FLASH_MS);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;

    if (blockedTimer) {
      clearTimeout(blockedTimer);
      blockedTimer = 0;
    }

    releaseAllPointers();

    if (typeof window !== 'undefined') {
      window.removeEventListener('blur', onWindowBlur);
    }
    document.removeEventListener('visibilitychange', onVisibilityChange);

    if (barEl.parentNode) barEl.parentNode.removeChild(barEl);
    if (padEl.parentNode) padEl.parentNode.removeChild(padEl);
  }

  return {
    showBlocked,
    dispose,
  };
}
