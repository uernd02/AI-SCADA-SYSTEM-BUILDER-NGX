/**
 * ============================================================================
 * MODULE: workspace-splitter / presentation / splitterController.js
 * LAYER:  Presentation Layer (DOM Interaction & Accessibility Controller)
 * ============================================================================
 *
 * ARCHITECTURAL CONTRACT:
 *   - Imports ONLY `../domain/splitterBounds.js`.
 *   - ZERO domain math duplication, ZERO direct `localStorage` access
 *     (persistence is injected via optional `storage` adapter).
 *   - Provides pointer drag (with pointer capture + window fallback),
 *     accessible keyboard resizing, double-click reset, and ResizeObserver
 *     viewport re-clamping with full cleanup on `destroy()`.
 */

import {
  normalizeSplitterBounds,
  resolveEffectiveBounds,
  clampSplitSize,
  resolveNextSizeFromPointer,
  resolveNextSizeFromKey,
  computeRatio,
} from '../domain/splitterBounds.js';

const VERTICAL_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown']);
const HORIZONTAL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']);

function createNoopController() {
  return {
    getSize: () => 0,
    setSize: () => 0,
    reset: () => 0,
    reClamp: () => 0,
    destroy: () => {},
  };
}

/**
 * Attaches an interactive workspace pane splitter to `handleEl` controlling
 * the width (`orientation: 'vertical'`) or height (`orientation: 'horizontal'`)
 * of `targetEl`.
 *
 * @param {object} options
 * @param {HTMLElement} options.handleEl
 * @param {HTMLElement} options.targetEl
 * @param {HTMLElement} [options.containerEl]
 * @param {'vertical'|'horizontal'} [options.orientation='vertical']
 * @param {boolean} [options.invertDelta=false]
 * @param {number} [options.min]
 * @param {number} [options.max]
 * @param {number} [options.maxRatio=0.72]
 * @param {number} [options.minOtherPane=120]
 * @param {number} [options.defaultSize]
 * @param {number} [options.step=16]
 * @param {string|null} [options.cssVarName=null]
 * @param {{ readNumber?: () => number|null, writeNumber?: (val: number) => boolean }|null} [options.storage=null]
 * @param {() => boolean} [options.isDisabled]
 * @param {(size: number, meta: { size: number, ratio: number, orientation: string }) => void|null} [options.onResize=null]
 * @param {(size: number, meta: { size: number, ratio: number, orientation: string }) => void|null} [options.onResizeEnd=null]
 * @returns {{ getSize: () => number, setSize: (px: number, opts?: { persist?: boolean }) => number, reset: (opts?: { persist?: boolean }) => number, reClamp: () => number, destroy: () => void }}
 */
export function attachSplitter(options = {}) {
  const {
    handleEl,
    targetEl,
    containerEl = null,
    orientation = 'vertical',
    invertDelta = false,
    min,
    max,
    maxRatio = 0.72,
    minOtherPane = 120,
    defaultSize,
    step = 16,
    cssVarName = null,
    storage = null,
    isDisabled = () => false,
    onResize = null,
    onResizeEnd = null,
  } = options;

  if (!handleEl || !targetEl) {
    return createNoopController();
  }

  const resolvedOrientation = orientation === 'horizontal' ? 'horizontal' : 'vertical';
  const isHorizontal = resolvedOrientation === 'horizontal';
  const bodyDragClass = isHorizontal ? 'ws-splitting-row' : 'ws-splitting-col';
  const handledKeys = isHorizontal ? HORIZONTAL_KEYS : VERTICAL_KEYS;
  const normalized = normalizeSplitterBounds({ min, max, defaultSize, step });
  const largeStep = normalized.step * 3;
  const layoutContainer = containerEl || targetEl.parentElement || null;
  const hasExplicitDefault = typeof defaultSize === 'number' && Number.isFinite(defaultSize);

  const saved = storage && typeof storage.readNumber === 'function'
    ? storage.readNumber()
    : null;
  const hasSavedSize = typeof saved === 'number' && Number.isFinite(saved);

  let destroyed = false;
  let isDragging = false;
  let activePointerId = null;
  let startClientPos = 0;
  let startSize = normalized.defaultSize;
  let preferredSize = hasSavedSize ? saved : normalized.defaultSize;
  let currentSize = clampSplitSize(preferredSize, {
    min: normalized.min,
    max: normalized.max,
    defaultSize: normalized.defaultSize,
  });
  let appliedToDom = false;

  // Ensure accessible separator semantics and base styling classes.
  if (!handleEl.hasAttribute('role')) {
    handleEl.setAttribute('role', 'separator');
  }
  handleEl.setAttribute('aria-orientation', resolvedOrientation);
  if (!handleEl.hasAttribute('tabindex')) {
    handleEl.setAttribute('tabindex', '0');
  }
  handleEl.classList.add('ws-splitter', isHorizontal ? 'ws-splitter-h' : 'ws-splitter-v');

  function checkDisabled() {
    try {
      return Boolean(typeof isDisabled === 'function' ? isDisabled() : isDisabled);
    } catch {
      return false;
    }
  }

  function measureContainerSize() {
    if (!layoutContainer || typeof layoutContainer.getBoundingClientRect !== 'function') {
      return undefined;
    }
    const rect = layoutContainer.getBoundingClientRect();
    const dim = isHorizontal ? rect.height : rect.width;
    return Number.isFinite(dim) && dim > 0 ? dim : undefined;
  }

  function measureTargetSize() {
    if (typeof targetEl.getBoundingClientRect === 'function') {
      const rect = targetEl.getBoundingClientRect();
      const dim = isHorizontal ? rect.height : rect.width;
      if (Number.isFinite(dim) && dim > 0) {
        return dim;
      }
    }
    const inlineVal = Number.parseFloat(isHorizontal ? targetEl.style.height : targetEl.style.width);
    return Number.isFinite(inlineVal) && inlineVal > 0 ? inlineVal : undefined;
  }

  function getCurrentBounds() {
    return {
      min: normalized.min,
      max: normalized.max,
      containerSize: measureContainerSize(),
      maxRatio,
      minOtherPane,
      defaultSize: normalized.defaultSize,
    };
  }

  function syncAria(size, bounds) {
    const effective = resolveEffectiveBounds(bounds);
    handleEl.setAttribute('aria-valuenow', String(size));
    handleEl.setAttribute('aria-valuemin', String(effective.min));
    if (Number.isFinite(effective.max)) {
      handleEl.setAttribute('aria-valuemax', String(effective.max));
    } else {
      handleEl.removeAttribute('aria-valuemax');
    }
  }

  function writeCssTargets(size) {
    const pxValue = `${size}px`;
    if (isHorizontal) {
      targetEl.style.height = pxValue;
    } else {
      targetEl.style.width = pxValue;
    }

    if (typeof cssVarName === 'string' && cssVarName.startsWith('--')) {
      const cssTarget = containerEl || (typeof document !== 'undefined' ? document.documentElement : null);
      cssTarget?.style?.setProperty(cssVarName, pxValue);
    }
  }

  function persistSize(size) {
    if (storage && typeof storage.writeNumber === 'function') {
      storage.writeNumber(size);
    }
  }

  function buildMeta(size, bounds) {
    return {
      size,
      ratio: computeRatio(size, bounds.containerSize),
      orientation: resolvedOrientation,
    };
  }

  function applySize(
    rawSize,
    { persist = false, emit = true, emitEnd = false, updatePreferred = false } = {},
  ) {
    if (destroyed) return currentSize;
    const bounds = getCurrentBounds();
    const clamped = clampSplitSize(rawSize, bounds);
    currentSize = clamped;
    if (updatePreferred) {
      preferredSize = clamped;
    }
    appliedToDom = true;

    writeCssTargets(clamped);
    syncAria(clamped, bounds);

    if (persist) {
      persistSize(clamped);
    }

    const meta = buildMeta(clamped, bounds);
    if (emit && typeof onResize === 'function') {
      onResize(clamped, meta);
    }
    if (emitEnd && typeof onResizeEnd === 'function') {
      onResizeEnd(clamped, meta);
    }

    return clamped;
  }

  function stopDrag({ commit = true } = {}) {
    if (!isDragging) return;
    isDragging = false;

    const pointerId = activePointerId;
    activePointerId = null;

    if (pointerId !== null && typeof handleEl.releasePointerCapture === 'function') {
      try {
        if (typeof handleEl.hasPointerCapture !== 'function' || handleEl.hasPointerCapture(pointerId)) {
          handleEl.releasePointerCapture(pointerId);
        }
      } catch {
        // Ignore if capture was already released by the browser.
      }
    }

    if (typeof window !== 'undefined') {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      window.removeEventListener('blur', onWindowBlur);
    }

    handleEl.classList.remove('ws-splitter-active');
    if (typeof document !== 'undefined' && document.body) {
      document.body.classList.remove(bodyDragClass);
    }

    if (commit && !destroyed) {
      const bounds = getCurrentBounds();
      persistSize(currentSize);
      if (typeof onResizeEnd === 'function') {
        onResizeEnd(currentSize, buildMeta(currentSize, bounds));
      }
    }
  }

  function onPointerMove(event) {
    if (!isDragging || destroyed) return;
    if (activePointerId !== null && event.pointerId !== activePointerId) return;

    const currentClientPos = isHorizontal ? event.clientY : event.clientX;
    const nextSize = resolveNextSizeFromPointer({
      orientation: resolvedOrientation,
      startClientPos,
      currentClientPos,
      startSize,
      invertDelta,
      bounds: getCurrentBounds(),
    });
    applySize(nextSize, { persist: false, emit: true, emitEnd: false, updatePreferred: true });
  }

  function onPointerUp(event) {
    if (!isDragging) return;
    if (activePointerId !== null && event.pointerId !== activePointerId) return;
    stopDrag({ commit: true });
  }

  function onPointerCancel(event) {
    if (!isDragging) return;
    if (activePointerId !== null && event.pointerId !== activePointerId) return;
    stopDrag({ commit: true });
  }

  function onWindowBlur() {
    if (!isDragging) return;
    stopDrag({ commit: true });
  }

  function onPointerDown(event) {
    if (destroyed || checkDisabled()) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;

    event.preventDefault();

    isDragging = true;
    activePointerId = typeof event.pointerId === 'number' ? event.pointerId : null;
    startClientPos = isHorizontal ? event.clientY : event.clientX;
    startSize = measureTargetSize() ?? currentSize;

    handleEl.classList.add('ws-splitter-active');
    if (typeof document !== 'undefined' && document.body) {
      document.body.classList.add(bodyDragClass);
    }

    if (activePointerId !== null && typeof handleEl.setPointerCapture === 'function') {
      try {
        handleEl.setPointerCapture(activePointerId);
      } catch {
        // Fallback window listeners handle drag when pointer capture is unavailable.
      }
    }

    if (typeof window !== 'undefined') {
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerCancel);
      window.addEventListener('blur', onWindowBlur);
    }
  }

  function onDoubleClick(event) {
    if (destroyed || checkDisabled()) return;
    event.preventDefault();
    reset({ persist: true });
  }

  function onKeyDown(event) {
    if (destroyed || checkDisabled()) return;
    if (!handledKeys.has(event.key)) return;

    event.preventDefault();
    const baseSize = measureTargetSize() ?? currentSize;
    const nextSize = resolveNextSizeFromKey(baseSize, event.key, {
      orientation: resolvedOrientation,
      invertDelta,
      step: normalized.step,
      largeStep,
      shiftKey: Boolean(event.shiftKey),
      bounds: getCurrentBounds(),
    });
    applySize(nextSize, { persist: true, emit: true, emitEnd: true, updatePreferred: true });
  }

  function getSize() {
    return currentSize;
  }

  function setSize(px, { persist = false } = {}) {
    return applySize(px, { persist, emit: true, emitEnd: false, updatePreferred: true });
  }

  function reset({ persist = true } = {}) {
    return applySize(normalized.defaultSize, {
      persist,
      emit: true,
      emitEnd: true,
      updatePreferred: true,
    });
  }

  function reClamp() {
    if (destroyed || checkDisabled()) return currentSize;
    const bounds = getCurrentBounds();
    const clamped = clampSplitSize(preferredSize, bounds);
    if (!appliedToDom || clamped !== currentSize) {
      return applySize(clamped, {
        persist: false,
        emit: true,
        emitEnd: false,
        updatePreferred: false,
      });
    }
    syncAria(currentSize, bounds);
    return currentSize;
  }

  function destroy() {
    if (destroyed) return;
    stopDrag({ commit: false });
    destroyed = true;

    handleEl.removeEventListener('pointerdown', onPointerDown);
    handleEl.removeEventListener('dblclick', onDoubleClick);
    handleEl.removeEventListener('keydown', onKeyDown);

    if (resizeObserver) {
      resizeObserver.disconnect();
      resizeObserver = null;
    }
  }

  // Attach primary listeners.
  handleEl.addEventListener('pointerdown', onPointerDown);
  handleEl.addEventListener('dblclick', onDoubleClick);
  handleEl.addEventListener('keydown', onKeyDown);

  // Observe container resizes so panes never get stranded off-screen.
  let resizeObserver = null;
  if (layoutContainer && typeof ResizeObserver === 'function') {
    resizeObserver = new ResizeObserver(() => {
      if (destroyed || isDragging || checkDisabled()) return;
      reClamp();
    });
    resizeObserver.observe(layoutContainer);
  }

  // Initialize size from persisted storage or defaultSize when enabled.
  // When disabled on load (e.g. collapsed or narrow <=720px viewport),
  // `preferredSize` is already seeded and `reClamp()` applies it once enabled.
  if (!checkDisabled()) {
    if (hasSavedSize || hasExplicitDefault) {
      applySize(preferredSize, {
        persist: false,
        emit: true,
        emitEnd: false,
        updatePreferred: false,
      });
    } else {
      const measured = measureTargetSize();
      const bounds = getCurrentBounds();
      preferredSize = measured ?? normalized.defaultSize;
      currentSize = clampSplitSize(preferredSize, bounds);
      appliedToDom = true;
      syncAria(currentSize, bounds);
    }
  }

  return {
    getSize,
    setSize,
    reset,
    reClamp,
    destroy,
  };
}

/**
 * Convenience wrapper for attaching a vertical pane splitter (left/right width resize).
 *
 * @param {object} options
 */
export function attachVerticalSplitter(options = {}) {
  return attachSplitter({ ...options, orientation: 'vertical' });
}

/**
 * Convenience wrapper for attaching a horizontal pane splitter (top/bottom height resize).
 *
 * @param {object} options
 */
export function attachHorizontalSplitter(options = {}) {
  return attachSplitter({ ...options, orientation: 'horizontal' });
}
