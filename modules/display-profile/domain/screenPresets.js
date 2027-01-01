// Pure domain definitions for WinCC-style target HMI screen presets.
// Zero I/O, zero DB, zero DOM so Node services and Browser UI share one source of truth.

/**
 * Standard industrial HMI and control-room target display presets.
 * Locked with Object.freeze to prevent accidental cross-view mutation.
 */
export const SCREEN_PRESETS = Object.freeze([
  Object.freeze({
    id: 'fhd_1080',
    width: 1920,
    height: 1080,
    aspectRatio: '16:9',
    label: 'Full HD Control Room',
    recommended: true,
  }),
  Object.freeze({
    id: 'hd_1366',
    width: 1366,
    height: 768,
    aspectRatio: '16:9',
    label: 'Industrial Panel PC / Laptop',
    recommended: false,
  }),
  Object.freeze({
    id: 'wxga_1280',
    width: 1280,
    height: 800,
    aspectRatio: '16:10',
    label: 'Widescreen Panel PC',
    recommended: false,
  }),
  Object.freeze({
    id: 'sxga_1280',
    width: 1280,
    height: 1024,
    aspectRatio: '5:4',
    label: 'Classic HMI Touch Panel',
    recommended: false,
  }),
  Object.freeze({
    id: 'xga_1024',
    width: 1024,
    height: 768,
    aspectRatio: '4:3',
    label: 'Compact Floor Touch HMI',
    recommended: false,
  }),
  Object.freeze({
    id: 'qhd_1440',
    width: 2560,
    height: 1440,
    aspectRatio: '16:9',
    label: 'QHD Control Monitor',
    recommended: false,
  }),
  Object.freeze({
    id: 'uhd_4k',
    width: 3840,
    height: 2160,
    aspectRatio: '16:9',
    label: '4K Control Room Video Wall',
    recommended: false,
  }),
  Object.freeze({
    id: 'custom',
    width: 0,
    height: 0,
    aspectRatio: 'custom',
    label: 'Custom Resolution',
    recommended: false,
  }),
]);

/**
 * Operator input ergonomics profiles.
 * Touch mode enforces >= 40px hit targets for gloved-finger safety on the plant floor.
 */
export const INPUT_PROFILES = Object.freeze([
  Object.freeze({
    id: 'desktop',
    label: 'Desktop (Mouse)',
    minControlHeightPx: 26,
    description: 'Compact/standard controls tuned for mouse and keyboard workstations.',
  }),
  Object.freeze({
    id: 'touch',
    label: 'Touch HMI (Gloved Finger)',
    minControlHeightPx: 40,
    description: 'Enlarged >= 40px hit targets suited for industrial touch panels.',
  }),
]);

/**
 * Viewport fitting modes.
 * 'contain' mirrors WinCC fixed-aspect scaling with zero distortion;
 * 'reflow' lets shell chrome adapt full-bleed while keeping the plant canvas aspect-locked.
 */
export const FIT_MODES = Object.freeze([
  Object.freeze({
    id: 'contain',
    label: 'Contain (Aspect-Locked)',
    description: 'WinCC-standard proportional fit with zero stretching or clipping.',
  }),
  Object.freeze({
    id: 'reflow',
    label: 'Reflow (Responsive Chrome)',
    description: 'Full-bleed responsive panels with an aspect-locked process canvas.',
  }),
]);

export const PRESET_IDS = Object.freeze(SCREEN_PRESETS.map((p) => p.id));
export const INPUT_PROFILE_IDS = Object.freeze(INPUT_PROFILES.map((p) => p.id));
export const FIT_MODE_IDS = Object.freeze(FIT_MODES.map((m) => m.id));

const PRESET_BY_ID = new Map(SCREEN_PRESETS.map((preset) => [preset.id, preset]));

/**
 * Safe baseline profile returned whenever a project has not yet saved a target display profile.
 */
export const DEFAULT_DISPLAY_PROFILE = Object.freeze({
  presetId: 'fhd_1080',
  width: 1920,
  height: 1080,
  aspectRatio: '16:9',
  fitMode: 'contain',
  inputProfile: 'desktop',
  minReadableFontPx: 11,
  autoCollapseSidebarBelowPx: 1280,
  showSafeFrame: true,
});

// Common display ratios used to avoid unhelpful exact GCD labels like "683:384" for 1366x768.
const STANDARD_ASPECT_RATIOS = Object.freeze([
  Object.freeze({ label: '16:9', value: 16 / 9 }),
  Object.freeze({ label: '16:10', value: 16 / 10 }),
  Object.freeze({ label: '5:4', value: 5 / 4 }),
  Object.freeze({ label: '4:3', value: 4 / 3 }),
  Object.freeze({ label: '3:2', value: 3 / 2 }),
  Object.freeze({ label: '21:9', value: 21 / 9 }),
  Object.freeze({ label: '32:9', value: 32 / 9 }),
  Object.freeze({ label: '1:1', value: 1 }),
  Object.freeze({ label: '9:16', value: 9 / 16 }),
]);

function gcd(a, b) {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y !== 0) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x || 1;
}

/**
 * Resolve a preset record by ID. Returns null when the ID is unknown so callers
 * can fail explicitly instead of silently masking invalid input.
 */
export function resolvePreset(presetId) {
  if (typeof presetId !== 'string') return null;
  const key = presetId.trim().toLowerCase();
  return PRESET_BY_ID.get(key) || null;
}

/**
 * Compute a concise human-readable aspect ratio label (e.g. "16:9", "5:4", "4:3").
 * Snaps near-standard ratios like 1366x768 to "16:9" for operator clarity.
 */
export function computeAspectRatioLabel(width, height) {
  const w = Math.round(Number(width));
  const h = Math.round(Number(height));
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
    return '16:9';
  }

  // Check standard industry display names first so 1280x800 and 1440x900 report "16:10"
  // rather than the mathematically reduced "8:5", and 1366x768 reports "16:9".
  const actual = w / h;
  for (const candidate of STANDARD_ASPECT_RATIOS) {
    const relError = Math.abs(actual - candidate.value) / candidate.value;
    if (relError <= 0.015) {
      return candidate.label;
    }
  }

  const divisor = gcd(w, h);
  const rw = w / divisor;
  const rh = h / divisor;

  if (rw <= 32 && rh <= 32) {
    return `${rw}:${rh}`;
  }

  return `${actual.toFixed(2)}:1`;
}
