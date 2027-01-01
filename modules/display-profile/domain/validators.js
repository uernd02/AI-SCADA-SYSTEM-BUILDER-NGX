// Pure validation and domain error helpers for the Display Profile module.
// Intentionally self-contained (zero imports from _core/httpUtils.mjs).

import {
  DEFAULT_DISPLAY_PROFILE,
  FIT_MODE_IDS,
  INPUT_PROFILE_IDS,
  PRESET_IDS,
  computeAspectRatioLabel,
  resolvePreset,
} from './screenPresets.js';

export const MIN_WIDTH = 640;
export const MAX_WIDTH = 7680;
export const MIN_HEIGHT = 480;
export const MAX_HEIGHT = 4320;
export const MIN_FONT_PX = 9;
export const MAX_FONT_PX = 20;
export const MIN_SIDEBAR_COLLAPSE_PX = 640;
export const MAX_SIDEBAR_COLLAPSE_PX = 1920;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const PROJECT_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;

/**
 * Create a structured domain error carrying HTTP-compatible status and machine code
 * without coupling domain logic to any HTTP framework helper.
 */
export function createDomainError(status, message, code = 'DOMAIN_ERROR') {
  const err = new Error(String(message || 'Domain error.'));
  err.status = Number.isInteger(status) ? status : 400;
  err.statusCode = err.status;
  err.code = String(code || 'DOMAIN_ERROR');
  return err;
}

/**
 * Copy own enumerable keys from a plain object while stripping prototype-pollution vectors.
 */
export function sanitizePlainObject(input) {
  const out = Object.create(null);
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return out;
  }
  for (const key of Object.keys(input)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    out[key] = input[key];
  }
  return out;
}

/**
 * Validate a project identifier against path-traversal and SQL/header abuse characters.
 */
export function validateProjectId(projectId) {
  if (typeof projectId !== 'string') return null;
  const trimmed = projectId.trim();
  if (!trimmed || !PROJECT_ID_PATTERN.test(trimmed)) return null;
  return trimmed;
}

function parseBoundedInt(raw, min, max, fieldName, errors) {
  const num = Number(raw);
  if (raw === '' || raw === null || raw === undefined || !Number.isFinite(num)) {
    errors.push(`${fieldName} must be an integer between ${min} and ${max}.`);
    return null;
  }
  if (!Number.isInteger(num)) {
    errors.push(`${fieldName} must be an integer between ${min} and ${max}.`);
    return null;
  }
  if (num < min || num > max) {
    errors.push(`${fieldName} must be between ${min} and ${max}.`);
    return null;
  }
  return num;
}

/**
 * Validate and normalize untrusted display profile input.
 * Returns { ok, profile, errors } so both UI forms and server services share identical rules.
 */
export function validateDisplayProfileInput(input) {
  const errors = [];

  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return {
      ok: false,
      profile: null,
      errors: ['Display profile payload must be a plain JSON object.'],
    };
  }

  const raw = sanitizePlainObject(input);

  // Allowlist presetId (defaults to recommended fhd_1080 when omitted).
  let presetId = DEFAULT_DISPLAY_PROFILE.presetId;
  if (raw.presetId !== undefined) {
    if (typeof raw.presetId !== 'string' || !PRESET_IDS.includes(raw.presetId.trim().toLowerCase())) {
      errors.push(`presetId must be one of: ${PRESET_IDS.join(', ')}.`);
    } else {
      presetId = raw.presetId.trim().toLowerCase();
    }
  }

  const preset = resolvePreset(presetId);

  // Resolve dimensions: fixed presets supply defaults unless explicitly overridden; custom requires both.
  let width = preset && preset.id !== 'custom' ? preset.width : DEFAULT_DISPLAY_PROFILE.width;
  let height = preset && preset.id !== 'custom' ? preset.height : DEFAULT_DISPLAY_PROFILE.height;

  if (presetId === 'custom') {
    const parsedW = parseBoundedInt(raw.width, MIN_WIDTH, MAX_WIDTH, 'width', errors);
    const parsedH = parseBoundedInt(raw.height, MIN_HEIGHT, MAX_HEIGHT, 'height', errors);
    if (parsedW !== null) width = parsedW;
    if (parsedH !== null) height = parsedH;
  } else {
    if (raw.width !== undefined) {
      const parsedW = parseBoundedInt(raw.width, MIN_WIDTH, MAX_WIDTH, 'width', errors);
      if (parsedW !== null) width = parsedW;
    }
    if (raw.height !== undefined) {
      const parsedH = parseBoundedInt(raw.height, MIN_HEIGHT, MAX_HEIGHT, 'height', errors);
      if (parsedH !== null) height = parsedH;
    }
  }

  // Allowlist fitMode.
  let fitMode = DEFAULT_DISPLAY_PROFILE.fitMode;
  if (raw.fitMode !== undefined) {
    if (typeof raw.fitMode !== 'string' || !FIT_MODE_IDS.includes(raw.fitMode.trim().toLowerCase())) {
      errors.push(`fitMode must be one of: ${FIT_MODE_IDS.join(', ')}.`);
    } else {
      fitMode = raw.fitMode.trim().toLowerCase();
    }
  }

  // Allowlist inputProfile.
  let inputProfile = DEFAULT_DISPLAY_PROFILE.inputProfile;
  if (raw.inputProfile !== undefined) {
    if (
      typeof raw.inputProfile !== 'string' ||
      !INPUT_PROFILE_IDS.includes(raw.inputProfile.trim().toLowerCase())
    ) {
      errors.push(`inputProfile must be one of: ${INPUT_PROFILE_IDS.join(', ')}.`);
    } else {
      inputProfile = raw.inputProfile.trim().toLowerCase();
    }
  }

  // Optional numeric ergonomics settings.
  let minReadableFontPx = DEFAULT_DISPLAY_PROFILE.minReadableFontPx;
  if (raw.minReadableFontPx !== undefined) {
    const parsed = parseBoundedInt(
      raw.minReadableFontPx,
      MIN_FONT_PX,
      MAX_FONT_PX,
      'minReadableFontPx',
      errors
    );
    if (parsed !== null) minReadableFontPx = parsed;
  }

  let autoCollapseSidebarBelowPx = DEFAULT_DISPLAY_PROFILE.autoCollapseSidebarBelowPx;
  if (raw.autoCollapseSidebarBelowPx !== undefined) {
    const parsed = parseBoundedInt(
      raw.autoCollapseSidebarBelowPx,
      MIN_SIDEBAR_COLLAPSE_PX,
      MAX_SIDEBAR_COLLAPSE_PX,
      'autoCollapseSidebarBelowPx',
      errors
    );
    if (parsed !== null) autoCollapseSidebarBelowPx = parsed;
  }

  // Boolean safe frame flag (strict boolean when supplied to prevent string truthiness bugs).
  let showSafeFrame = DEFAULT_DISPLAY_PROFILE.showSafeFrame;
  if (raw.showSafeFrame !== undefined) {
    if (typeof raw.showSafeFrame !== 'boolean') {
      errors.push('showSafeFrame must be a boolean.');
    } else {
      showSafeFrame = raw.showSafeFrame;
    }
  }

  if (errors.length > 0) {
    return { ok: false, profile: null, errors };
  }

  // Recompute aspectRatio deterministically from validated dimensions instead of trusting input.
  const profile = {
    presetId,
    width,
    height,
    aspectRatio: computeAspectRatioLabel(width, height),
    fitMode,
    inputProfile,
    minReadableFontPx,
    autoCollapseSidebarBelowPx,
    showSafeFrame,
  };

  return { ok: true, profile, errors: [] };
}
