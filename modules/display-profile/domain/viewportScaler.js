// Pure viewport scaling, adaptive ergonomics, and LOD typography math.
// Zero DOM and zero Node APIs so calculations are deterministic and unit-testable.

import { DEFAULT_DISPLAY_PROFILE } from './screenPresets.js';

const MIN_SCALE = 0.25;
const MAX_SCALE = 4;
const MIN_FONT_SCALE = 0.88;
const MAX_FONT_SCALE = 1.28;
const MIN_LABEL_PX = 9;
const MAX_LABEL_PX = 28;
// Reference vertical FOV (degrees) used to calculate 3D camera compensation on non-target aspects.
const BASE_THREE_VFOV_DEG = 50;
const MAX_FOV_COMPENSATION_DEG = 28;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function positiveOr(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function roundTo(value, decimals) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/**
 * Compute aspect-preserving scale, letterbox offsets, adaptive typography scale,
 * touch/desktop control density, sidebar auto-collapse state, and Three.js FOV compensation.
 */
export function computeScaleMetrics({
  targetProfile = DEFAULT_DISPLAY_PROFILE,
  viewportWidth,
  viewportHeight,
  devicePixelRatio = 1,
} = {}) {
  const profile = targetProfile || DEFAULT_DISPLAY_PROFILE;
  const tw = positiveOr(profile.width, DEFAULT_DISPLAY_PROFILE.width);
  const th = positiveOr(profile.height, DEFAULT_DISPLAY_PROFILE.height);
  const vw = positiveOr(viewportWidth, tw);
  const vh = positiveOr(viewportHeight, th);
  const dpr = clamp(positiveOr(devicePixelRatio, 1), 0.5, 4);

  const rawScale = Math.min(vw / tw, vh / th);
  const scale = roundTo(clamp(rawScale, MIN_SCALE, MAX_SCALE), 4);

  const scaledWidth = Math.round(tw * scale);
  const scaledHeight = Math.round(th * scale);
  const letterboxX = Math.max(0, Math.round((vw - scaledWidth) / 2));
  const letterboxY = Math.max(0, Math.round((vh - scaledHeight) / 2));

  // Blend linear viewport scale gently with a small HiDPI legibility lift so
  // 1024x768 panels stay readable (>= 0.88) and 4K walls scale gracefully (<= 1.28)
  // without doubling font sizes on Retina/4K OS-scaled displays.
  const scaleFactor = 1 + (scale - 1) * 0.35;
  const dprNudge = 1 + clamp((dpr - 1) * 0.03, 0, 0.06);
  const fontScale = roundTo(clamp(scaleFactor * dprNudge, MIN_FONT_SCALE, MAX_FONT_SCALE), 3);

  const isTouch = profile.inputProfile === 'touch';
  let density = 'standard';
  let controlHeightPx = 30;
  if (isTouch) {
    // Plant-floor gloved-finger ergonomics always override compact desktop density.
    density = 'touch';
    controlHeightPx = 40;
  } else if (vw < 1280 || vh < 760) {
    density = 'compact';
    controlHeightPx = 26;
  }

  const collapseThreshold = positiveOr(
    profile.autoCollapseSidebarBelowPx,
    DEFAULT_DISPLAY_PROFILE.autoCollapseSidebarBelowPx
  );
  const sidebarCollapsed = vw < collapseThreshold;

  // Preserve horizontal plant framing on narrow screens (4:3, 5:4) by widening vertical FOV,
  // and clamp the minimum adjustment at 0 so ultrawide (21:9) screens never clip vertically.
  const targetAspect = tw / th;
  const viewportAspect = vw / vh;
  let cameraFovCompensation = 0;
  if (viewportAspect < targetAspect) {
    const baseHalfRad = ((BASE_THREE_VFOV_DEG * Math.PI) / 180) / 2;
    const adjustedHalfRad = Math.atan(Math.tan(baseHalfRad) * (targetAspect / viewportAspect));
    const adjustedDeg = (adjustedHalfRad * 2 * 180) / Math.PI;
    cameraFovCompensation = roundTo(
      clamp(adjustedDeg - BASE_THREE_VFOV_DEG, 0, MAX_FOV_COMPENSATION_DEG),
      2
    );
  }

  return {
    scale,
    scaledWidth,
    scaledHeight,
    letterboxX,
    letterboxY,
    fontScale,
    density,
    controlHeightPx,
    sidebarCollapsed,
    cameraFovCompensation,
  };
}

/**
 * Compute zoom-aware Level-of-Detail (LOD) rules for canvas/P&ID equipment labels.
 * Keeps on-screen rendered text >= minReadableFontPx while preventing world-zoom ballooning.
 */
export function computeZoomLabelLod({
  zoom = 1,
  minReadableFontPx = 11,
  baseFontPx = 12,
} = {}) {
  const safeZoom = clamp(positiveOr(zoom, 1), 0.1, 10);
  const minFloor = clamp(positiveOr(minReadableFontPx, 11), MIN_LABEL_PX, MAX_LABEL_PX);
  const baseSize = clamp(positiveOr(baseFontPx, 12), MIN_LABEL_PX, MAX_LABEL_PX);

  let tier = 'full';
  let showPrimaryValue = true;
  let showSecondaryDetails = true;

  if (safeZoom < 0.55) {
    tier = 'minimal';
    showPrimaryValue = false;
    showSecondaryDetails = false;
  } else if (safeZoom < 0.9) {
    tier = 'compact';
    showPrimaryValue = true;
    showSecondaryDetails = false;
  }

  // Clamp rendered font size strictly within [minFloor, 28px] so labels stay legible
  // when zoomed out and never overwhelm neighboring symbols when zoomed far in.
  const effectiveFontPx = roundTo(clamp(baseSize * safeZoom, minFloor, MAX_LABEL_PX), 2);

  return {
    tier,
    effectiveFontPx,
    showPrimaryValue,
    showSecondaryDetails,
  };
}
