// Pure domain layer for Main System Builder Auth & RBAC.
// STRICTLY PURE: ZERO I/O, ZERO DB, ZERO HTTP, ZERO external imports.

export const BUILDER_AUTH_SCOPE = 'builder';
export const BUILDER_SESSION_COOKIE_NAME = 'ngx_builder_session';
export const BUILDER_SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
export const BUILDER_SESSION_MAX_AGE_SEC = 86_400; // 24 hours

export const DEFAULT_ADMIN_USERNAME = 'admin';
export const DEFAULT_ADMIN_PASSWORD = 'NGXAdmin@123';

export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 256;
export const USERNAME_MIN_LENGTH = 3;
export const USERNAME_MAX_LENGTH = 64;
export const ROLE_NAME_MIN_LENGTH = 2;
export const ROLE_NAME_MAX_LENGTH = 64;
export const DESCRIPTION_MAX_LENGTH = 500;

export const LOGO_MAX_BYTES = 2 * 1024 * 1024; // 2 MB
export const LOGO_SETTING_KEY = 'login_logo';

export const LOGIN_RATE_LIMIT_MAX_ATTEMPTS = 10;
export const LOGIN_IP_RATE_LIMIT_MAX_ATTEMPTS = 40;
export const LOGIN_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
export const PASSWORD_RATE_LIMIT_MAX_ATTEMPTS = 10;
export const PASSWORD_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
export const RATE_LIMIT_MAX_ENTRIES = 10_000;
export const RATE_LIMIT_PRUNE_INTERVAL_MS = 60_000; // 60 seconds

export const BUILDER_FEATURE_CATALOG = Object.freeze([
  Object.freeze({ id: 'project-builder', label: 'Project Builder' }),
  Object.freeze({ id: 'existing-projects', label: 'Existing Projects' }),
  Object.freeze({ id: 'overview', label: 'Runtime Overview' }),
  Object.freeze({ id: 'studio', label: 'Studio 2D / 3D' }),
  Object.freeze({ id: 'alarms', label: 'Alarms & Log' }),
  Object.freeze({ id: 'historian', label: 'History & Trends' }),
  Object.freeze({ id: 'reports', label: 'Reports & Events' }),
  Object.freeze({ id: 'recipes', label: 'Recipes' }),
  Object.freeze({ id: 'ask-ai', label: 'Ask AI' }),
  Object.freeze({ id: 'catalog', label: 'Catalogue & DB' }),
  Object.freeze({ id: 'comm-protocol', label: 'Communication Protocol' }),
  Object.freeze({ id: 'collectors', label: 'Connectivity & Tags' }),
  Object.freeze({ id: 'device-config', label: 'Device Config' }),
  Object.freeze({ id: 'tag-list', label: 'Tag List Management' }),
  Object.freeze({ id: 'role-management', label: 'Role Management' }),
  Object.freeze({ id: 'user-management', label: 'User Management' }),
  Object.freeze({ id: 'admin-dashboard', label: 'Admin Dashboard' }),
]);

export const BUILDER_ADMIN_ONLY_FEATURES = Object.freeze([
  'role-management',
  'user-management',
  'admin-dashboard',
  'device-config',
]);

export const BUILDER_FEATURE_IDS = Object.freeze(
  BUILDER_FEATURE_CATALOG.map((item) => item.id),
);

const FEATURE_ID_SET = new Set(BUILDER_FEATURE_IDS);
const ADMIN_ONLY_FEATURE_SET = new Set(BUILDER_ADMIN_ONLY_FEATURES);

export const BUILDER_NON_ADMIN_FEATURE_IDS = Object.freeze(
  BUILDER_FEATURE_IDS.filter((id) => !ADMIN_ONLY_FEATURE_SET.has(id)),
);

export const SEEDED_ROLES = Object.freeze([
  Object.freeze({
    id: 'role_admin',
    name: 'Admin',
    description: 'Full Main System Builder administration, RBAC, and device configuration control.',
    is_admin: 1,
    seeded: 1,
  }),
  Object.freeze({
    id: 'role_engineer',
    name: 'Engineer',
    description: 'Project authoring, Studio 2D/3D design, connectivity, tags, and engineering tools.',
    is_admin: 0,
    seeded: 1,
  }),
  Object.freeze({
    id: 'role_operator',
    name: 'Operator',
    description: 'Runtime monitoring, alarms, trends, reports, and recipe operations.',
    is_admin: 0,
    seeded: 1,
  }),
  Object.freeze({
    id: 'role_viewer',
    name: 'Viewer',
    description: 'Read-only visibility across granted Main System Builder views.',
    is_admin: 0,
    seeded: 1,
  }),
]);

/**
 * Create a structured domain error compatible with HTTP error translation.
 *
 * @param {number} status
 * @param {string} message
 * @param {string} [code]
 * @param {Record<string, unknown>} [extra]
 * @returns {Error & { status: number, code: string }}
 */
export function createDomainError(status, message, code = 'VALIDATION_ERROR', extra = {}) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  Object.assign(err, extra);
  return err;
}

const USERNAME_PATTERN = /^[a-zA-Z0-9._-]+$/;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;

/**
 * Validate and normalize a username.
 *
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeUsername(raw) {
  if (typeof raw !== 'string') {
    throw createDomainError(400, 'Username must be a string.', 'INVALID_USERNAME');
  }
  const value = raw.trim();
  if (value.length < USERNAME_MIN_LENGTH || value.length > USERNAME_MAX_LENGTH) {
    throw createDomainError(
      400,
      `Username must be between ${USERNAME_MIN_LENGTH} and ${USERNAME_MAX_LENGTH} characters.`,
      'INVALID_USERNAME',
    );
  }
  if (!USERNAME_PATTERN.test(value)) {
    throw createDomainError(
      400,
      'Username may only contain letters, numbers, dots, underscores, and hyphens.',
      'INVALID_USERNAME',
    );
  }
  return value;
}

/**
 * Validate a password against Builder Auth policy (10-256 characters, no NUL bytes).
 *
 * @param {unknown} raw
 * @param {{ fieldLabel?: string }} [options]
 * @returns {string}
 */
export function validatePassword(raw, { fieldLabel = 'Password' } = {}) {
  if (typeof raw !== 'string') {
    throw createDomainError(400, `${fieldLabel} must be a string.`, 'INVALID_PASSWORD');
  }
  if (raw.includes('\0')) {
    throw createDomainError(400, `${fieldLabel} contains invalid characters.`, 'INVALID_PASSWORD');
  }
  if (raw.length < PASSWORD_MIN_LENGTH || raw.length > PASSWORD_MAX_LENGTH) {
    throw createDomainError(
      400,
      `${fieldLabel} must be between ${PASSWORD_MIN_LENGTH} and ${PASSWORD_MAX_LENGTH} characters.`,
      'INVALID_PASSWORD',
    );
  }
  return raw;
}

/**
 * Validate login credentials presence without leaking policy details on login.
 *
 * @param {unknown} rawUsername
 * @param {unknown} rawPassword
 * @returns {{ username: string, password: string }}
 */
export function normalizeLoginInput(rawUsername, rawPassword) {
  if (typeof rawUsername !== 'string' || typeof rawPassword !== 'string') {
    throw createDomainError(400, 'Username and password are required.', 'INVALID_CREDENTIALS_INPUT');
  }
  const username = rawUsername.trim();
  if (!username || !rawPassword) {
    throw createDomainError(400, 'Username and password are required.', 'INVALID_CREDENTIALS_INPUT');
  }
  if (username.length > USERNAME_MAX_LENGTH || rawPassword.length > PASSWORD_MAX_LENGTH) {
    throw createDomainError(400, 'Invalid username or password format.', 'INVALID_CREDENTIALS_INPUT');
  }
  return { username, password: rawPassword };
}

/**
 * Validate and normalize a role name.
 *
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeRoleName(raw) {
  if (typeof raw !== 'string') {
    throw createDomainError(400, 'Role name must be a string.', 'INVALID_ROLE_NAME');
  }
  const value = raw.trim();
  if (value.length < ROLE_NAME_MIN_LENGTH || value.length > ROLE_NAME_MAX_LENGTH) {
    throw createDomainError(
      400,
      `Role name must be between ${ROLE_NAME_MIN_LENGTH} and ${ROLE_NAME_MAX_LENGTH} characters.`,
      'INVALID_ROLE_NAME',
    );
  }
  if (CONTROL_CHAR_PATTERN.test(value)) {
    throw createDomainError(400, 'Role name contains invalid control characters.', 'INVALID_ROLE_NAME');
  }
  return value;
}

/**
 * Validate and normalize a role description.
 *
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeDescription(raw) {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') {
    throw createDomainError(400, 'Description must be a string.', 'INVALID_DESCRIPTION');
  }
  const value = raw.trim();
  if (value.length > DESCRIPTION_MAX_LENGTH) {
    throw createDomainError(
      400,
      `Description must be at most ${DESCRIPTION_MAX_LENGTH} characters.`,
      'INVALID_DESCRIPTION',
    );
  }
  if (CONTROL_CHAR_PATTERN.test(value.replace(/[\r\n\t]/g, ''))) {
    throw createDomainError(400, 'Description contains invalid control characters.', 'INVALID_DESCRIPTION');
  }
  return value;
}

/**
 * Validate and normalize a resource ID string.
 *
 * @param {unknown} raw
 * @param {string} [label='ID']
 * @returns {string}
 */
export function normalizeResourceId(raw, label = 'ID') {
  if (typeof raw !== 'string') {
    throw createDomainError(400, `${label} must be a non-empty string.`, 'INVALID_ID');
  }
  const value = raw.trim();
  if (!value || value.length > 128 || CONTROL_CHAR_PATTERN.test(value)) {
    throw createDomainError(400, `${label} is invalid.`, 'INVALID_ID');
  }
  return value;
}

/**
 * Normalize an active boolean flag.
 *
 * @param {unknown} raw
 * @param {boolean} [defaultValue=true]
 * @returns {boolean}
 */
export function normalizeActiveFlag(raw, defaultValue = true) {
  if (raw === undefined || raw === null) return defaultValue;
  if (typeof raw === 'boolean') return raw;
  if (raw === 1 || raw === 0) return Boolean(raw);
  throw createDomainError(400, 'Active flag must be a boolean.', 'INVALID_ACTIVE_FLAG');
}

/**
 * Normalize and validate user feature permissions against the Main Builder catalog.
 * Admin users receive all features; non-admin users cannot hold admin-only features.
 *
 * @param {unknown} rawFeatures
 * @param {{ isAdmin?: boolean }} [options]
 * @returns {string[]}
 */
export function normalizeUserFeatures(rawFeatures, { isAdmin = false } = {}) {
  if (isAdmin) {
    return [...BUILDER_FEATURE_IDS];
  }
  if (rawFeatures === undefined || rawFeatures === null) {
    return [];
  }
  if (!Array.isArray(rawFeatures)) {
    throw createDomainError(400, 'Features must be an array of feature IDs.', 'INVALID_FEATURES');
  }
  const seen = new Set();
  const normalized = [];
  for (const item of rawFeatures) {
    if (typeof item !== 'string') {
      throw createDomainError(400, 'Each feature ID must be a string.', 'INVALID_FEATURES');
    }
    const id = item.trim();
    if (!id) continue;
    if (!FEATURE_ID_SET.has(id)) {
      throw createDomainError(400, `Unknown builder feature permission: "${id}".`, 'UNKNOWN_FEATURE');
    }
    if (ADMIN_ONLY_FEATURE_SET.has(id)) {
      // Never grant admin-only features to non-admin users.
      continue;
    }
    if (!seen.has(id)) {
      seen.add(id);
      normalized.push(id);
    }
  }
  return normalized;
}

/**
 * Parse stored features_json safely into effective feature list.
 *
 * @param {unknown} featuresJson
 * @param {boolean} [isAdmin=false]
 * @returns {string[]}
 */
export function parseFeaturesJson(featuresJson, isAdmin = false) {
  if (isAdmin) {
    return [...BUILDER_FEATURE_IDS];
  }
  let parsed = [];
  if (Array.isArray(featuresJson)) {
    parsed = featuresJson;
  } else if (typeof featuresJson === 'string' && featuresJson.trim()) {
    try {
      const candidate = JSON.parse(featuresJson);
      if (Array.isArray(candidate)) parsed = candidate;
    } catch {
      parsed = [];
    }
  }
  const seen = new Set();
  const result = [];
  for (const item of parsed) {
    if (typeof item !== 'string') continue;
    const id = item.trim();
    if (!FEATURE_ID_SET.has(id) || ADMIN_ONLY_FEATURE_SET.has(id) || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  return result;
}

/**
 * Project a joined user database row into a safe API user object.
 * Strictly strips password_hash and any token secrets.
 *
 * @param {Record<string, any> | null | undefined} row
 */
export function toSafeUser(row) {
  if (!row || typeof row !== 'object') return null;
  const isAdmin = Boolean(Number(row.is_admin));
  return {
    id: String(row.id),
    username: String(row.username),
    roleId: String(row.role_id),
    role: String(row.role_name ?? row.role ?? ''),
    is_admin: isAdmin,
    active: Boolean(Number(row.active)),
    seeded: Boolean(Number(row.seeded)),
    features: parseFeaturesJson(row.features_json, isAdmin),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

/**
 * Project a role database row into a safe API role object.
 *
 * @param {Record<string, any> | null | undefined} row
 */
export function toSafeRole(row) {
  if (!row || typeof row !== 'object') return null;
  return {
    id: String(row.id),
    name: String(row.name),
    description: String(row.description ?? ''),
    is_admin: Boolean(Number(row.is_admin)),
    seeded: Boolean(Number(row.seeded)),
    userCount: Number(row.user_count ?? row.userCount ?? 0),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

/**
 * Safeguard checks for protected roles and users.
 */
export function isProtectedRole(role) {
  return Boolean(role && (Number(role.is_admin) === 1 || role.is_admin === true || Number(role.seeded) === 1 || role.seeded === true));
}

export function isAdminRole(role) {
  return Boolean(role && (Number(role.is_admin) === 1 || role.is_admin === true));
}

export function isSeededAdminUser(user) {
  if (!user) return false;
  const seeded = Number(user.seeded) === 1 || user.seeded === true;
  const uname = String(user.username || '').trim().toLowerCase();
  return seeded || uname === DEFAULT_ADMIN_USERNAME;
}

/**
 * Pure Base64 prefix decoder (zero Node/external dependencies).
 * Decodes up to `maxBytes` bytes from a validated base64 string for magic-byte verification.
 *
 * @param {string} base64
 * @param {number} [maxBytes=16]
 * @returns {number[]}
 */
const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_MAP = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < BASE64_ALPHABET.length; i += 1) {
    table[BASE64_ALPHABET.charCodeAt(i)] = i;
  }
  return table;
})();

function decodeBase64Prefix(base64, maxBytes = 16) {
  const out = [];
  const limit = Math.min(base64.length, Math.ceil(maxBytes / 3) * 4);
  for (let i = 0; i < limit; i += 4) {
    const c0 = base64.charCodeAt(i);
    const c1 = base64.charCodeAt(i + 1);
    const c2 = base64.charCodeAt(i + 2);
    const c3 = base64.charCodeAt(i + 3);

    const v0 = c0 < 128 ? BASE64_MAP[c0] : -1;
    const v1 = c1 < 128 ? BASE64_MAP[c1] : -1;
    const pad2 = base64[i + 2] === '=';
    const pad3 = base64[i + 3] === '=';
    const v2 = pad2 ? 0 : (c2 < 128 ? BASE64_MAP[c2] : -1);
    const v3 = pad3 ? 0 : (c3 < 128 ? BASE64_MAP[c3] : -1);

    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) {
      throw createDomainError(400, 'Logo base64 payload is malformed.', 'INVALID_LOGO_BASE64');
    }

    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    out.push((triple >> 16) & 0xff);
    if (!pad2 && out.length < maxBytes) out.push((triple >> 8) & 0xff);
    if (!pad3 && out.length < maxBytes) out.push(triple & 0xff);
  }
  return out;
}

const LOGO_DATA_URL_PATTERN = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/;

/**
 * Validate and normalize login logo data URL.
 * Accepts empty string "" (reset) OR data:image/(png|jpeg|webp);base64,... <= 2MB
 * with verified PNG/JPEG/WebP magic bytes. Strictly rejects SVG and all other MIME types.
 *
 * @param {unknown} rawLogo
 * @returns {string}
 */
export function validateAndNormalizeLogoDataUrl(rawLogo) {
  if (rawLogo === '') return '';
  if (typeof rawLogo !== 'string') {
    throw createDomainError(400, 'Logo must be a string (empty to reset, or a PNG/JPEG/WebP data URL).', 'INVALID_LOGO');
  }
  const trimmed = rawLogo.trim();
  if (trimmed === '') return '';

  const match = LOGO_DATA_URL_PATTERN.exec(trimmed);
  if (!match) {
    throw createDomainError(
      400,
      'Logo must be a valid base64 data URL with MIME image/png, image/jpeg, or image/webp (SVG is not allowed).',
      'INVALID_LOGO_FORMAT',
    );
  }

  const mime = match[1];
  const base64 = match[2];

  if (base64.length % 4 !== 0) {
    throw createDomainError(400, 'Logo base64 payload has invalid length.', 'INVALID_LOGO_BASE64');
  }

  let padding = 0;
  if (base64.endsWith('==')) padding = 2;
  else if (base64.endsWith('=')) padding = 1;

  const decodedBytes = (base64.length * 3) / 4 - padding;
  if (decodedBytes <= 0) {
    throw createDomainError(400, 'Logo image payload is empty.', 'INVALID_LOGO');
  }
  if (decodedBytes > LOGO_MAX_BYTES) {
    throw createDomainError(
      413,
      `Logo image exceeds the maximum allowed size of ${LOGO_MAX_BYTES} bytes (2 MB).`,
      'LOGO_TOO_LARGE',
    );
  }

  const header = decodeBase64Prefix(base64, 16);

  if (mime === 'png') {
    const isPng =
      decodedBytes >= 8 &&
      header.length >= 8 &&
      header[0] === 0x89 &&
      header[1] === 0x50 &&
      header[2] === 0x4e &&
      header[3] === 0x47 &&
      header[4] === 0x0d &&
      header[5] === 0x0a &&
      header[6] === 0x1a &&
      header[7] === 0x0a;
    if (!isPng) {
      throw createDomainError(400, 'Logo payload does not match PNG file signature.', 'INVALID_LOGO_SIGNATURE');
    }
  } else if (mime === 'jpeg') {
    const isJpeg =
      decodedBytes >= 3 &&
      header.length >= 3 &&
      header[0] === 0xff &&
      header[1] === 0xd8 &&
      header[2] === 0xff;
    if (!isJpeg) {
      throw createDomainError(400, 'Logo payload does not match JPEG file signature.', 'INVALID_LOGO_SIGNATURE');
    }
  } else if (mime === 'webp') {
    const isWebp =
      decodedBytes >= 12 &&
      header.length >= 12 &&
      header[0] === 0x52 && // R
      header[1] === 0x49 && // I
      header[2] === 0x46 && // F
      header[3] === 0x46 && // F
      header[8] === 0x57 && // W
      header[9] === 0x45 && // E
      header[10] === 0x42 && // B
      header[11] === 0x50; // P
    if (!isWebp) {
      throw createDomainError(400, 'Logo payload does not match WebP file signature.', 'INVALID_LOGO_SIGNATURE');
    }
  }

  return `data:image/${mime};base64,${base64}`;
}

/**
 * Pure sliding-window rate-limit policy helpers.
 */
export function makeRateLimitKey(ip, username) {
  const cleanIp = String(ip || 'unknown').trim().toLowerCase().slice(0, 128);
  const cleanUser = String(username || '').trim().toLowerCase().slice(0, 128);
  return `${cleanIp}|${cleanUser}`;
}

export function makeIpRateLimitKey(ip) {
  const cleanIp = String(ip || 'unknown').trim().toLowerCase().slice(0, 128);
  return `ip\0${cleanIp}`;
}

export function makePasswordRateLimitKey(ip, userId) {
  const cleanIp = String(ip || 'unknown').trim().toLowerCase().slice(0, 128);
  const cleanUserId = String(userId || '').trim().slice(0, 128);
  return `pw\0${cleanIp}\0${cleanUserId}`;
}

export function pruneRateLimitTimestamps(timestamps, nowMs, windowMs = LOGIN_RATE_LIMIT_WINDOW_MS) {
  if (!Array.isArray(timestamps) || timestamps.length === 0) return [];
  const cutoff = nowMs - windowMs;
  return timestamps.filter((ts) => typeof ts === 'number' && ts > cutoff);
}

export function evaluateRateLimit(
  timestamps,
  nowMs,
  {
    maxAttempts = LOGIN_RATE_LIMIT_MAX_ATTEMPTS,
    windowMs = LOGIN_RATE_LIMIT_WINDOW_MS,
  } = {},
) {
  const recent = pruneRateLimitTimestamps(timestamps, nowMs, windowMs);
  if (recent.length >= maxAttempts) {
    const oldestRelevant = recent[0];
    const retryAfterMs = Math.max(1000, oldestRelevant + windowMs - nowMs);
    return {
      limited: true,
      remaining: 0,
      retryAfterSec: Math.ceil(retryAfterMs / 1000),
      recent,
    };
  }
  return {
    limited: false,
    remaining: Math.max(0, maxAttempts - recent.length),
    retryAfterSec: 0,
    recent,
  };
}

/**
 * Pure Cookie header parsing & serialization helpers (no HTTP objects).
 *
 * @param {string | undefined | null} cookieHeader
 * @returns {Record<string, string>}
 */
export function parseCookieHeader(cookieHeader) {
  const cookies = Object.create(null);
  if (typeof cookieHeader !== 'string' || !cookieHeader) return cookies;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    if (!key) continue;
    let val = part.slice(idx + 1).trim();
    if (val.length >= 2 && val.startsWith('"') && val.endsWith('"')) {
      val = val.slice(1, -1);
    }
    try {
      cookies[key] = decodeURIComponent(val);
    } catch {
      cookies[key] = val;
    }
  }
  return cookies;
}

/**
 * Build Set-Cookie header value for setting the Main Builder session cookie.
 *
 * @param {string} token
 * @param {{ maxAgeSec?: number, secure?: boolean }} [options]
 * @returns {string}
 */
export function buildSessionCookieHeader(
  token,
  { maxAgeSec = BUILDER_SESSION_MAX_AGE_SEC, secure = false } = {},
) {
  const parts = [
    `${BUILDER_SESSION_COOKIE_NAME}=${encodeURIComponent(String(token))}`,
    'HttpOnly',
    'SameSite=Strict',
    'Path=/',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSec))}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

/**
 * Build Set-Cookie header value for clearing the Main Builder session cookie.
 *
 * @param {{ secure?: boolean }} [options]
 * @returns {string}
 */
export function buildClearSessionCookieHeader({ secure = false } = {}) {
  const parts = [
    `${BUILDER_SESSION_COOKIE_NAME}=`,
    'HttpOnly',
    'SameSite=Strict',
    'Path=/',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}
