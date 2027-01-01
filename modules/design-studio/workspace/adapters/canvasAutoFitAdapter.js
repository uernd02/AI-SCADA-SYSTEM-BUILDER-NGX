// Thin Browser ResizeObserver Adapter — Non-Mutating Viewport Auto-Fit & 3D Resize Sync
// Imports pure threshold guard from domain/studioLayoutState.js. Never mutates node coordinates.

import { shouldAutoFitOnResize } from '../domain/studioLayoutState.js';

const DEFAULT_SETTLE_MS = 90;

function readElementRect(el) {
  if (!el || typeof el.getBoundingClientRect !== 'function') return null;
  const rect = el.getBoundingClientRect();
  return {
    width: Number(rect?.width) || 0,
    height: Number(rect?.height) || 0,
  };
}

function scheduleFrame(fn) {
  if (typeof requestAnimationFrame === 'function') {
    return { type: 'raf', id: requestAnimationFrame(fn) };
  }
  return { type: 'timeout', id: setTimeout(fn, 16) };
}

function cancelFrame(handle) {
  if (!handle) return;
  if (handle.type === 'raf' && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(handle.id);
  } else {
    clearTimeout(handle.id);
  }
}

/**
 * Observe `observeEl` resizes via ResizeObserver, immediately notifying `onResize3d`
 * on animation frames and invoking `onAutoFit` after layout settles when the size
 * change crosses the domain threshold.
 *
 * @param {object} [options]
 * @returns {{ triggerFit: (delayMs?: number) => void, dispose: () => void }}
 */
export function createCanvasAutoFitAdapter({
  observeEl = null,
  onAutoFit,
  onResize3d,
  shouldSkip,
  settleMs = DEFAULT_SETTLE_MS,
} = {}) {
  if (!observeEl) {
    return {
      triggerFit() {},
      dispose() {},
    };
  }

  const parsedSettle = Number(settleMs);
  const settleDelay = Number.isFinite(parsedSettle) ? Math.max(0, parsedSettle) : DEFAULT_SETTLE_MS;
  let disposed = false;
  let lastRect = readElementRect(observeEl);
  let rafHandle = null;
  let settleTimerId = null;
  let triggerTimerId = null;
  let triggerRafHandle = null;
  let observer = null;
  let usingWindowFallback = false;

  const isSkipped = () => {
    try {
      return Boolean(shouldSkip?.());
    } catch {
      return false;
    }
  };

  const handleResizeSignal = () => {
    if (disposed) return;

    if (rafHandle) {
      cancelFrame(rafHandle);
      rafHandle = null;
    }

    rafHandle = scheduleFrame(() => {
      rafHandle = null;
      if (disposed) return;

      onResize3d?.();

      if (settleTimerId !== null) {
        clearTimeout(settleTimerId);
      }
      settleTimerId = setTimeout(() => {
        settleTimerId = null;
        if (disposed) return;

        onResize3d?.();
        if (isSkipped()) return;

        const nextRect = readElementRect(observeEl);
        if (!shouldAutoFitOnResize(lastRect, nextRect)) return;

        const prevRect = lastRect;
        lastRect = nextRect;
        onAutoFit?.({ prevRect, nextRect, forced: false });
      }, settleDelay);
    });
  };

  if (typeof ResizeObserver === 'function') {
    observer = new ResizeObserver(() => {
      handleResizeSignal();
    });
    observer.observe(observeEl);
  } else if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    usingWindowFallback = true;
    window.addEventListener('resize', handleResizeSignal);
  }

  function triggerFit(delayMs = 40) {
    if (disposed) return;

    if (triggerTimerId !== null) {
      clearTimeout(triggerTimerId);
      triggerTimerId = null;
    }
    if (triggerRafHandle) {
      cancelFrame(triggerRafHandle);
      triggerRafHandle = null;
    }

    const waitMs = Math.max(0, Number(delayMs) || 0);
    triggerTimerId = setTimeout(() => {
      triggerTimerId = null;
      if (disposed) return;

      triggerRafHandle = scheduleFrame(() => {
        triggerRafHandle = null;
        if (disposed) return;

        onResize3d?.();
        if (isSkipped()) return;

        const nextRect = readElementRect(observeEl);
        if (!nextRect || nextRect.width < 80 || nextRect.height < 80) return;

        const prevRect = lastRect;
        lastRect = nextRect;
        onAutoFit?.({ prevRect, nextRect, forced: true });
      });
    }, waitMs);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;

    if (observer) {
      try {
        observer.disconnect();
      } catch {
        // ignore observer teardown errors
      }
      observer = null;
    }

    if (usingWindowFallback && typeof window !== 'undefined') {
      window.removeEventListener('resize', handleResizeSignal);
      usingWindowFallback = false;
    }

    if (rafHandle) {
      cancelFrame(rafHandle);
      rafHandle = null;
    }
    if (triggerRafHandle) {
      cancelFrame(triggerRafHandle);
      triggerRafHandle = null;
    }
    if (settleTimerId !== null) {
      clearTimeout(settleTimerId);
      settleTimerId = null;
    }
    if (triggerTimerId !== null) {
      clearTimeout(triggerTimerId);
      triggerTimerId = null;
    }
  }

  return { triggerFit, dispose };
}
