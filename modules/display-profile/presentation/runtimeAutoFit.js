// Thin browser adapter applying pure computeScaleMetrics() outputs to CSS custom properties.
// Zero business rules here — all scaling math lives in ../domain/viewportScaler.js.

import { DEFAULT_DISPLAY_PROFILE } from '../domain/screenPresets.js';
import { computeScaleMetrics } from '../domain/viewportScaler.js';

function panelPadForDensity(density) {
  if (density === 'touch') return 14;
  if (density === 'compact') return 8;
  return 12;
}

/**
 * Bind viewport resize tracking to a target display profile and keep root CSS tokens in sync.
 * Returns a controller with getMetrics(), updateProfile(), refresh(), and dispose().
 */
export function initDisplayProfileAutoFit({
  profile = DEFAULT_DISPLAY_PROFILE,
  onChange,
  targetEl,
  observeEl,
} = {}) {
  const rootEl = targetEl || (typeof document !== 'undefined' ? document.documentElement : null);
  let currentProfile = { ...DEFAULT_DISPLAY_PROFILE, ...(profile || {}) };
  let lastMetrics = null;
  let rafId = null;
  let disposed = false;

  function readViewportSize() {
    if (observeEl && observeEl.clientWidth > 0 && observeEl.clientHeight > 0) {
      return {
        viewportWidth: observeEl.clientWidth,
        viewportHeight: observeEl.clientHeight,
      };
    }
    if (typeof window !== 'undefined') {
      return {
        viewportWidth: window.innerWidth || currentProfile.width,
        viewportHeight: window.innerHeight || currentProfile.height,
      };
    }
    return {
      viewportWidth: currentProfile.width,
      viewportHeight: currentProfile.height,
    };
  }

  function applyMetrics() {
    if (disposed) return null;
    const { viewportWidth, viewportHeight } = readViewportSize();
    const devicePixelRatio =
      typeof window !== 'undefined' && window.devicePixelRatio ? window.devicePixelRatio : 1;

    const metrics = computeScaleMetrics({
      targetProfile: currentProfile,
      viewportWidth,
      viewportHeight,
      devicePixelRatio,
    });

    if (rootEl && rootEl.style) {
      rootEl.style.setProperty('--dp-font-scale', String(metrics.fontScale));
      rootEl.style.setProperty('--dp-control-height', `${metrics.controlHeightPx}px`);
      rootEl.style.setProperty('--dp-canvas-scale', String(metrics.scale));
      rootEl.style.setProperty('--dp-panel-pad', `${panelPadForDensity(metrics.density)}px`);
      rootEl.style.setProperty('--dp-sidebar-auto-collapse', metrics.sidebarCollapsed ? '1' : '0');
      rootEl.style.setProperty('--dp-density', metrics.density);
    }

    if (rootEl && typeof rootEl.setAttribute === 'function') {
      rootEl.setAttribute('data-dp-density', metrics.density);
      rootEl.setAttribute(
        'data-dp-input',
        currentProfile.inputProfile === 'touch' ? 'touch' : 'desktop'
      );
    }

    lastMetrics = metrics;
    if (typeof onChange === 'function') {
      onChange(metrics, { ...currentProfile });
    }
    return metrics;
  }

  function scheduleRefresh() {
    if (disposed) return;
    if (typeof requestAnimationFrame !== 'function') {
      applyMetrics();
      return;
    }
    if (rafId !== null) return;
    rafId = requestAnimationFrame(() => {
      rafId = null;
      applyMetrics();
    });
  }

  // Subscribe to window resize and optional container ResizeObserver.
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('resize', scheduleRefresh, { passive: true });
  }

  let resizeObserver = null;
  if (observeEl && typeof ResizeObserver === 'function') {
    resizeObserver = new ResizeObserver(scheduleRefresh);
    resizeObserver.observe(observeEl);
  }

  // Perform initial synchronous calculation so first paint uses accurate tokens.
  applyMetrics();

  return {
    getMetrics() {
      return lastMetrics ? { ...lastMetrics } : null;
    },

    updateProfile(nextProfile) {
      currentProfile = { ...DEFAULT_DISPLAY_PROFILE, ...(nextProfile || {}) };
      return applyMetrics();
    },

    refresh() {
      return applyMetrics();
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('resize', scheduleRefresh);
      }
      if (resizeObserver) {
        resizeObserver.disconnect();
        resizeObserver = null;
      }
    },
  };
}
