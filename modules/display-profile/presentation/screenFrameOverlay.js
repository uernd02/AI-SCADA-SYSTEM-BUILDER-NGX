// Non-interactive WinCC-style target-resolution safe frame overlay for authoring views.
// Built strictly with createElement + textContent (zero innerHTML) and pointer-events: none.

import { DEFAULT_DISPLAY_PROFILE, computeAspectRatioLabel } from '../domain/screenPresets.js';
import { computeScaleMetrics } from '../domain/viewportScaler.js';

function formatBadgeText(profile) {
  const width = Math.round(Number(profile.width) || DEFAULT_DISPLAY_PROFILE.width);
  const height = Math.round(Number(profile.height) || DEFAULT_DISPLAY_PROFILE.height);
  const ratio = profile.aspectRatio || computeAspectRatioLabel(width, height);
  const modeLabel = profile.fitMode === 'reflow' ? 'REFLOW' : 'FIT';
  return `${width} × ${height} · ${ratio} · ${modeLabel}`;
}

/**
 * Mount a translucent dashed safe-frame rectangle + badge inside hostEl so engineers can
 * verify exact target HMI framing while editing. Never intercepts pointer events.
 */
export function createScreenFrameOverlay(hostEl, initialProfile = DEFAULT_DISPLAY_PROFILE) {
  if (!hostEl || typeof document === 'undefined') {
    return {
      update() {},
      setVisible() {},
      dispose() {},
    };
  }

  let profile = { ...DEFAULT_DISPLAY_PROFILE, ...(initialProfile || {}) };
  let visible = profile.showSafeFrame !== false;

  // Ensure the host establishes a positioning context if it is still static.
  const computedPos =
    typeof window !== 'undefined' && window.getComputedStyle
      ? window.getComputedStyle(hostEl).position
      : '';
  const previousInlinePos = hostEl.style.position;
  let adjustedHostPosition = false;
  if (!computedPos || computedPos === 'static') {
    hostEl.style.position = 'relative';
    adjustedHostPosition = true;
  }

  const overlayEl = document.createElement('div');
  overlayEl.className = 'dp-frame-overlay';
  overlayEl.setAttribute('aria-hidden', 'true');

  const rectEl = document.createElement('div');
  rectEl.className = 'dp-frame-rect';

  const badgeEl = document.createElement('div');
  badgeEl.className = 'dp-frame-badge';

  const dotEl = document.createElement('span');
  dotEl.className = 'dp-frame-badge-dot';

  const labelEl = document.createElement('span');
  badgeEl.appendChild(dotEl);
  badgeEl.appendChild(labelEl);

  const safeHeaderEl = document.createElement('div');
  safeHeaderEl.className = 'dp-frame-safe-header';
  const safeHeaderLabelEl = document.createElement('span');
  safeHeaderLabelEl.className = 'dp-frame-safe-header-label';
  safeHeaderLabelEl.textContent = 'Client Alarm & Header Safe Zone (ISA-101)';
  safeHeaderEl.appendChild(safeHeaderLabelEl);

  rectEl.appendChild(safeHeaderEl);
  rectEl.appendChild(badgeEl);
  overlayEl.appendChild(rectEl);
  hostEl.appendChild(overlayEl);

  function layout() {
    overlayEl.style.display = visible ? 'block' : 'none';
    if (!visible) return;

    const hostW = hostEl.clientWidth || profile.width;
    const hostH = hostEl.clientHeight || profile.height;
    const metrics = computeScaleMetrics({
      targetProfile: profile,
      viewportWidth: hostW,
      viewportHeight: hostH,
      devicePixelRatio:
        typeof window !== 'undefined' && window.devicePixelRatio ? window.devicePixelRatio : 1,
    });

    rectEl.style.left = `${metrics.letterboxX}px`;
    rectEl.style.top = `${metrics.letterboxY}px`;
    rectEl.style.width = `${metrics.scaledWidth}px`;
    rectEl.style.height = `${metrics.scaledHeight}px`;
    const targetH = Math.max(360, Number(profile.height) || DEFAULT_DISPLAY_PROFILE.height);
    const minBandLogical = profile.inputProfile === 'touch' ? 54 : 44;
    const logicalBand = Math.max(minBandLogical, Math.min(72, Math.round(targetH * 0.056)));
    const renderedBand = Math.max(20, Math.round(logicalBand * (metrics.scaledHeight / targetH)));
    safeHeaderEl.style.height = `${renderedBand}px`;
    rectEl.style.setProperty('--dp-safe-header-h', `${renderedBand}px`);
    labelEl.textContent = formatBadgeText(profile);
  }

  let resizeObserver = null;
  if (typeof ResizeObserver === 'function') {
    resizeObserver = new ResizeObserver(layout);
    resizeObserver.observe(hostEl);
  }
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('resize', layout, { passive: true });
  }

  layout();

  return {
    update(nextProfile) {
      profile = { ...DEFAULT_DISPLAY_PROFILE, ...(nextProfile || {}) };
      if (typeof nextProfile?.showSafeFrame === 'boolean') {
        visible = nextProfile.showSafeFrame;
      }
      layout();
    },

    setVisible(flag) {
      visible = Boolean(flag);
      layout();
    },

    dispose() {
      if (resizeObserver) {
        resizeObserver.disconnect();
        resizeObserver = null;
      }
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('resize', layout);
      }
      if (overlayEl.parentNode) {
        overlayEl.parentNode.removeChild(overlayEl);
      }
      if (adjustedHostPosition) {
        hostEl.style.position = previousInlinePos;
      }
    },
  };
}
