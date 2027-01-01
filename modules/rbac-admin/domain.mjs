// Pure domain logic for MERGE AI SCADA Per-Project & Standalone RBAC Admin module.
// STRICTLY PURE: zero I/O, zero DB, zero HTTP, zero external imports.

export const COOKIE_NAME = 'ngx_project_session';
export const SESSION_TTL_SECONDS = 86_400; // 24 hours
export const SESSION_TTL_MS = SESSION_TTL_SECONDS * 1000;

export const DEFAULT_ADMIN_USERNAME = 'admin';
export const DEFAULT_ADMIN_PASSWORD = 'NGXAdmin@123';
export const DEFAULT_ADMIN_ROLE_NAME = 'Admin';

export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 256;
export const USERNAME_MIN_LENGTH = 2;
export const USERNAME_MAX_LENGTH = 64;
export const ROLE_NAME_MIN_LENGTH = 2;
export const ROLE_NAME_MAX_LENGTH = 64;
export const ROLE_DESCRIPTION_MAX_LENGTH = 400;
export const PROJECT_ID_MAX_LENGTH = 128;

export const LOGO_MAX_BYTES = 2 * 1024 * 1024; // 2 MB decoded image limit
export const LOGO_HTTP_MAX_BODY_BYTES = 3_200_000;
export const DEFAULT_JSON_MAX_BODY_BYTES = 65_536;

export const LOGIN_RATE_LIMIT_MAX_ATTEMPTS = 10;
export const LOGIN_IP_RATE_LIMIT_MAX_ATTEMPTS = 40;
export const LOGIN_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
export const PASSWORD_RATE_LIMIT_MAX_ATTEMPTS = 10;
export const PASSWORD_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
export const RATE_LIMIT_MAX_ENTRIES = 10_000;
export const RATE_LIMIT_PRUNE_INTERVAL_MS = 60_000; // 60 seconds

export const SEEDED_ROLES = Object.freeze([
  Object.freeze({
    name: 'Admin',
    description: 'Full administrative access to all project features, devices, roles, users, and login branding.',
    isAdmin: true,
    seeded: true,
  }),
  Object.freeze({
    name: 'Engineer',
    description: 'Engineering access for SCADA configuration, telemetry, alarms, historian, trends, and reports.',
    isAdmin: false,
    seeded: true,
  }),
  Object.freeze({
    name: 'Operator',
    description: 'Operational monitoring, alarm acknowledgment, recipes, and authorized process controls.',
    isAdmin: false,
    seeded: true,
  }),
  Object.freeze({
    name: 'Viewer',
    description: 'Read-only visibility into assigned dashboards, trends, and reports.',
    isAdmin: false,
    seeded: true,
  }),
]);

export const ADMIN_ONLY_FEATURES = Object.freeze([
  'device-config',
  'role-management',
  'user-management',
  'admin-dashboard',
]);

export const FEATURE_CATALOG = Object.freeze([
  Object.freeze({ id: 'real-time-overview', label: 'Real-Time Overview', adminOnly: false }),
  Object.freeze({ id: 'design-studio', label: 'Studio 2D / 3D', adminOnly: false }),
  Object.freeze({ id: 'alarms', label: 'Alarm Setup & Triggered Monitoring', adminOnly: false }),
  Object.freeze({ id: 'historian', label: 'Historical Data', adminOnly: false }),
  Object.freeze({ id: 'trends', label: 'Trends', adminOnly: false }),
  Object.freeze({ id: 'reports', label: 'Reports', adminOnly: false }),
  Object.freeze({ id: 'event-log', label: 'Event Log & Event Report', adminOnly: false }),
  Object.freeze({ id: 'scheduler', label: 'Scheduler & Scheduler Report', adminOnly: false }),
  Object.freeze({ id: 'recipes', label: 'Recipes', adminOnly: false }),
  Object.freeze({ id: 'ask-ai', label: 'Ask AI', adminOnly: false }),
  Object.freeze({ id: 'redundancy', label: 'High Availability & Redundancy', adminOnly: false }),
  Object.freeze({ id: 'tag-list', label: 'Tag List Management', adminOnly: false }),
  Object.freeze({ id: 'communication', label: 'Communication & Tags', adminOnly: false }),
  Object.freeze({ id: 'device-config', label: 'Device Configuration', adminOnly: true }),
  Object.freeze({ id: 'role-management', label: 'Role Management', adminOnly: true }),
  Object.freeze({ id: 'user-management', label: 'User Management', adminOnly: true }),
  Object.freeze({ id: 'admin-dashboard', label: 'Admin Dashboard', adminOnly: true }),
]);

export const ALL_FEATURE_IDS = Object.freeze(FEATURE_CATALOG.map((entry) => entry.id));

const FEATURE_ID_SET = new Set(ALL_FEATURE_IDS);
const ADMIN_ONLY_FEATURE_SET = new Set(ADMIN_ONLY_FEATURES);

const BASE64_LOOKUP = (() => {
  const table = new Int16Array(128);
  table.fill(-1);
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alphabet.length; i += 1) {
    table[alphabet.charCodeAt(i)] = i;
  }
  return table;
})();

/**
 * Create a pure structured domain error carrying HTTP status & error code metadata.
 *
 * @param {number} status
 * @param {string} message
 * @param {string} [code]
 * @param {Record<string, unknown>} [extra]
 * @returns {Error & { status: number, code?: string }}
 */
export function createDomainError(status, message, code = undefined, extra = {}) {
  const err = new Error(message);
  err.status = status;
  if (code) err.code = code;
  Object.assign(err, extra);
  return err;
}

/**
 * Validate and normalize a projectId string.
 *
 * @param {unknown} rawProjectId
 * @param {string | null} [fallbackProjectId]
 * @returns {string}
 */
export function normalizeProjectId(rawProjectId, fallbackProjectId = null) {
  const candidate = rawProjectId !== undefined && rawProjectId !== null && String(rawProjectId).trim() !== ''
    ? String(rawProjectId).trim()
    : (fallbackProjectId !== undefined && fallbackProjectId !== null ? String(fallbackProjectId).trim() : '');

  if (!candidate) {
    throw createDomainError(400, 'projectId is required.', 'MISSING_PROJECT_ID');
  }
  if (candidate.length > PROJECT_ID_MAX_LENGTH || /[\u0000-\u001F\u007F]/.test(candidate)) {
    throw createDomainError(400, 'Invalid projectId.', 'INVALID_PROJECT_ID');
  }
  return candidate;
}

/**
 * Validate and normalize a username.
 *
 * @param {unknown} rawUsername
 * @returns {string}
 */
export function normalizeUsername(rawUsername) {
  if (typeof rawUsername !== 'string') {
    throw createDomainError(400, 'Username is required.', 'INVALID_USERNAME');
  }
  const username = rawUsername.trim();
  if (username.length < USERNAME_MIN_LENGTH || username.length > USERNAME_MAX_LENGTH) {
    throw createDomainError(
      400,
      `Username must be between ${USERNAME_MIN_LENGTH} and ${USERNAME_MAX_LENGTH} characters.`,
      'INVALID_USERNAME'
    );
  }
  if (!/^[A-Za-z0-9._@-]+$/.test(username)) {
    throw createDomainError(
      400,
      'Username may only contain letters, numbers, dots (.), underscores (_), hyphens (-), and @.',
      'INVALID_USERNAME'
    );
  }
  return username;
}

/**
 * Validate a user-created or changed password against the strict RBAC password policy (10–256 chars).
 *
 * @param {unknown} rawPassword
 * @param {{ fieldLabel?: string }} [options]
 * @returns {string}
 */
export function validatePasswordPolicy(rawPassword, { fieldLabel = 'Password' } = {}) {
  if (typeof rawPassword !== 'string') {
    throw createDomainError(400, `${fieldLabel} is required.`, 'INVALID_PASSWORD');
  }
  if (rawPassword.includes('\0')) {
    throw createDomainError(400, `${fieldLabel} contains invalid control characters.`, 'INVALID_PASSWORD');
  }
  if (rawPassword.length < PASSWORD_MIN_LENGTH || rawPassword.length > PASSWORD_MAX_LENGTH) {
    throw createDomainError(
      400,
      `${fieldLabel} must be between ${PASSWORD_MIN_LENGTH} and ${PASSWORD_MAX_LENGTH} characters.`,
      'INVALID_PASSWORD'
    );
  }
  return rawPassword;
}

/**
 * Validate and normalize a role name.
 *
 * @param {unknown} rawName
 * @returns {string}
 */
export function normalizeRoleName(rawName) {
  if (typeof rawName !== 'string') {
    throw createDomainError(400, 'Role name is required.', 'INVALID_ROLE_NAME');
  }
  const name = rawName.trim();
  if (name.length < ROLE_NAME_MIN_LENGTH || name.length > ROLE_NAME_MAX_LENGTH) {
    throw createDomainError(
      400,
      `Role name must be between ${ROLE_NAME_MIN_LENGTH} and ${ROLE_NAME_MAX_LENGTH} characters.`,
      'INVALID_ROLE_NAME'
    );
  }
  if (/[\u0000-\u001F\u007F]/.test(name)) {
    throw createDomainError(400, 'Role name contains invalid control characters.', 'INVALID_ROLE_NAME');
  }
  return name;
}

/**
 * Validate and normalize an optional role description.
 *
 * @param {unknown} rawDescription
 * @returns {string}
 */
export function normalizeRoleDescription(rawDescription) {
  if (rawDescription === undefined || rawDescription === null) return '';
  if (typeof rawDescription !== 'string') {
    throw createDomainError(400, 'Role description must be a string.', 'INVALID_ROLE_DESCRIPTION');
  }
  const description = rawDescription.trim();
  if (description.length > ROLE_DESCRIPTION_MAX_LENGTH) {
    throw createDomainError(
      400,
      `Role description must not exceed ${ROLE_DESCRIPTION_MAX_LENGTH} characters.`,
      'INVALID_ROLE_DESCRIPTION'
    );
  }
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(description)) {
    throw createDomainError(400, 'Role description contains invalid control characters.', 'INVALID_ROLE_DESCRIPTION');
  }
  return description;
}

/**
 * Strictly validate and normalize an active boolean flag.
 * Accepts boolean (true/false) or integer 1/0; rejects strings like "false" with 400.
 *
 * @param {unknown} rawActive
 * @param {boolean} [defaultValue=true]
 * @returns {boolean}
 */
export function normalizeActiveFlag(rawActive, defaultValue = true) {
  if (rawActive === undefined || rawActive === null) return defaultValue;
  if (typeof rawActive === 'boolean') return rawActive;
  if (rawActive === 1 || rawActive === 0) return Boolean(rawActive);
  throw createDomainError(400, 'active must be a boolean (true or false).', 'INVALID_ACTIVE_FLAG');
}

/**
 * Normalize a user's feature permission list.
 * Admin users always receive the full feature catalog.
 * Non-admin users are strictly prevented from receiving ADMIN_ONLY_FEATURES.
 *
 * @param {unknown} rawFeatures
 * @param {{ isAdmin?: boolean, strictUnknown?: boolean }} [options]
 * @returns {string[]}
 */
export function normalizeFeaturePermissions(rawFeatures, { isAdmin = false, strictUnknown = true } = {}) {
  if (isAdmin) {
    return [...ALL_FEATURE_IDS];
  }
  if (rawFeatures === undefined || rawFeatures === null) {
    return [];
  }
  if (!Array.isArray(rawFeatures)) {
    throw createDomainError(400, 'features must be an array of feature IDs.', 'INVALID_FEATURES');
  }

  const seen = new Set();
  const out = [];
  for (const item of rawFeatures) {
    if (typeof item !== 'string') {
      throw createDomainError(400, 'Each feature permission must be a string ID.', 'INVALID_FEATURES');
    }
    const id = item.trim();
    if (!id) continue;
    if (!FEATURE_ID_SET.has(id)) {
      if (strictUnknown) {
        throw createDomainError(400, `Unknown feature permission "${id}".`, 'UNKNOWN_FEATURE_ID');
      }
      continue;
    }
    if (ADMIN_ONLY_FEATURE_SET.has(id)) {
      // Strictly strip admin-only features from non-admin users.
      continue;
    }
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

/**
 * Normalize a user's allowed device ID list.
 *
 * @param {unknown} rawDevices
 * @param {{ isAdmin?: boolean }} [options]
 * @returns {string[]}
 */
export function normalizeDevicePermissions(rawDevices, { isAdmin = false } = {}) {
  if (isAdmin) {
    return ['*'];
  }
  if (rawDevices === undefined || rawDevices === null) {
    return [];
  }
  if (!Array.isArray(rawDevices)) {
    throw createDomainError(400, 'devices must be an array of device IDs.', 'INVALID_DEVICES');
  }

  const seen = new Set();
  const out = [];
  for (const item of rawDevices) {
    if (typeof item !== 'string') {
      throw createDomainError(400, 'Each device permission must be a string ID.', 'INVALID_DEVICES');
    }
    const id = item.trim();
    if (!id || id === '*') continue;
    if (id.length > 128 || /[\u0000-\u001F\u007F]/.test(id)) {
      throw createDomainError(400, 'Invalid device ID in permissions list.', 'INVALID_DEVICES');
    }
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
      if (out.length > 1000) {
        throw createDomainError(400, 'Too many device permissions specified.', 'INVALID_DEVICES');
      }
    }
  }
  return out;
}

/**
 * Parse stored JSON array column safely without throwing.
 *
 * @param {unknown} rawJson
 * @returns {string[]}
 */
export function parseJsonStringArray(rawJson) {
  if (Array.isArray(rawJson)) {
    return rawJson.filter((v) => typeof v === 'string' && v.trim() !== '').map((v) => v.trim());
  }
  if (typeof rawJson !== 'string' || !rawJson.trim()) return [];
  try {
    const parsed = JSON.parse(rawJson);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((v) => typeof v === 'string' && v.trim() !== '').map((v) => v.trim());
  } catch {
    return [];
  }
}

/**
 * Extract deduplicated project devices from a project communication config object.
 * ZERO dummy devices — returns [] when no real devices exist.
 *
 * @param {any} comm
 * @returns {Array<{ id: string, name: string, protocol: string }>}
 */
export function extractProjectDevices(comm) {
  if (!comm || typeof comm !== 'object') return [];
  const inner = comm.config && typeof comm.config === 'object' ? comm.config : comm;
  const rawDevices = Array.isArray(inner.devices) ? inner.devices : [];
  const seen = new Set();
  const devices = [];

  for (const entry of rawDevices) {
    if (!entry || typeof entry !== 'object') continue;
    const id = typeof entry.id === 'string' ? entry.id.trim() : String(entry.id ?? '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const name = typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : id;
    const protocol = typeof entry.protocol === 'string' ? entry.protocol.trim() : '';
    devices.push({ id, name, protocol });
  }

  return devices;
}

/**
 * Decode a strict Base64 string into a Uint8Array (pure JS, zero external imports).
 * Returns null if the Base64 input is malformed or exceeds maxBytes.
 *
 * @param {string} cleanB64
 * @param {number} maxBytes
 * @returns {Uint8Array | null}
 */
function decodeStrictBase64(cleanB64, maxBytes) {
  const len = cleanB64.length;
  if (len === 0 || len % 4 !== 0) return null;

  let padding = 0;
  if (cleanB64.charCodeAt(len - 1) === 61) padding += 1; // '='
  if (cleanB64.charCodeAt(len - 2) === 61) padding += 1;

  const decodedLen = (len / 4) * 3 - padding;
  if (decodedLen <= 0 || decodedLen > maxBytes) return null;

  const bytes = new Uint8Array(decodedLen);
  let outIdx = 0;
  const limit = padding > 0 ? len - 4 : len;

  for (let i = 0; i < limit; i += 4) {
    const c0 = cleanB64.charCodeAt(i);
    const c1 = cleanB64.charCodeAt(i + 1);
    const c2 = cleanB64.charCodeAt(i + 2);
    const c3 = cleanB64.charCodeAt(i + 3);
    if (c0 >= 128 || c1 >= 128 || c2 >= 128 || c3 >= 128) return null;

    const v0 = BASE64_LOOKUP[c0];
    const v1 = BASE64_LOOKUP[c1];
    const v2 = BASE64_LOOKUP[c2];
    const v3 = BASE64_LOOKUP[c3];
    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) return null;

    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    bytes[outIdx++] = (triple >> 16) & 0xff;
    bytes[outIdx++] = (triple >> 8) & 0xff;
    bytes[outIdx++] = triple & 0xff;
  }

  if (padding > 0) {
    const c0 = cleanB64.charCodeAt(limit);
    const c1 = cleanB64.charCodeAt(limit + 1);
    if (c0 >= 128 || c1 >= 128) return null;
    const v0 = BASE64_LOOKUP[c0];
    const v1 = BASE64_LOOKUP[c1];
    if (v0 < 0 || v1 < 0) return null;

    if (padding === 2) {
      const triple = (v0 << 18) | (v1 << 12);
      bytes[outIdx++] = (triple >> 16) & 0xff;
    } else {
      const c2 = cleanB64.charCodeAt(limit + 2);
      if (c2 >= 128) return null;
      const v2 = BASE64_LOOKUP[c2];
      if (v2 < 0) return null;
      const triple = (v0 << 18) | (v1 << 12) | (v2 << 6);
      bytes[outIdx++] = (triple >> 16) & 0xff;
      bytes[outIdx++] = (triple >> 8) & 0xff;
    }
  }

  return bytes;
}

/**
 * Verify binary magic bytes for PNG, JPEG, or WebP images.
 *
 * @param {string} subtype - 'png' | 'jpeg' | 'webp'
 * @param {Uint8Array} bytes
 * @returns {boolean}
 */
function hasValidImageMagicBytes(subtype, bytes) {
  if (!(bytes instanceof Uint8Array)) return false;

  if (subtype === 'png') {
    return (
      bytes.length >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    );
  }

  if (subtype === 'jpeg') {
    return (
      bytes.length >= 3 &&
      bytes[0] === 0xff &&
      bytes[1] === 0xd8 &&
      bytes[2] === 0xff
    );
  }

  if (subtype === 'webp') {
    return (
      bytes.length >= 12 &&
      bytes[0] === 0x52 && // R
      bytes[1] === 0x49 && // I
      bytes[2] === 0x46 && // F
      bytes[3] === 0x46 && // F
      bytes[8] === 0x57 && // W
      bytes[9] === 0x45 && // E
      bytes[10] === 0x42 && // B
      bytes[11] === 0x50 // P
    );
  }

  return false;
}

/**
 * Validate a project login logo data URL.
 * Accepts:
 * - empty string "" (reset)
 * - data:image/(png|jpeg|webp);base64,<payload> with decoded size <= 2 MB and verified magic bytes.
 * Strictly rejects SVG, HTML, arbitrary URLs, and mismatched magic bytes to prevent stored XSS.
 *
 * @param {unknown} rawLogo
 * @returns {{ logo: string, bytes: number, mime: string | null }}
 */
export function validateLogoDataUrl(rawLogo) {
  if (typeof rawLogo !== 'string') {
    throw createDomainError(400, 'logo must be a string (empty string to reset, or PNG/JPEG/WebP base64 data URL).', 'INVALID_LOGO');
  }

  const trimmed = rawLogo.trim();
  if (trimmed === '') {
    return { logo: '', bytes: 0, mime: null };
  }

  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=\r\n\t ]+)$/i.exec(trimmed);
  if (!match) {
    throw createDomainError(
      400,
      'Logo must be a valid base64 data URL of type image/png, image/jpeg, or image/webp (SVG and other formats are prohibited).',
      'INVALID_LOGO_FORMAT'
    );
  }

  const subtype = match[1].toLowerCase();
  const cleanB64 = match[2].replace(/\s+/g, '');

  // Pre-check base64 length before allocation to avoid memory spikes.
  const maxB64Chars = Math.ceil(LOGO_MAX_BYTES / 3) * 4;
  if (cleanB64.length === 0 || cleanB64.length % 4 !== 0) {
    throw createDomainError(400, 'Logo base64 payload is malformed.', 'INVALID_LOGO_BASE64');
  }
  if (cleanB64.length > maxB64Chars + 4) {
    throw createDomainError(
      413,
      `Logo image exceeds the maximum decoded size of ${LOGO_MAX_BYTES} bytes (2 MB).`,
      'LOGO_TOO_LARGE'
    );
  }

  const decoded = decodeStrictBase64(cleanB64, LOGO_MAX_BYTES);
  if (!decoded) {
    // Distinguish size violation vs malformed base64.
    const approxBytes = (cleanB64.length / 4) * 3;
    if (approxBytes > LOGO_MAX_BYTES) {
      throw createDomainError(
        413,
        `Logo image exceeds the maximum decoded size of ${LOGO_MAX_BYTES} bytes (2 MB).`,
        'LOGO_TOO_LARGE'
      );
    }
    throw createDomainError(400, 'Logo base64 payload is invalid.', 'INVALID_LOGO_BASE64');
  }

  if (!hasValidImageMagicBytes(subtype, decoded)) {
    throw createDomainError(
      400,
      `Logo binary signature does not match declared image/${subtype} format.`,
      'INVALID_LOGO_MAGIC_BYTES'
    );
  }

  return {
    logo: `data:image/${subtype};base64,${cleanB64}`,
    bytes: decoded.length,
    mime: `image/${subtype}`,
  };
}

/**
 * Evaluate whether a user is authorized to access a given feature ID.
 *
 * @param {any} user
 * @param {string} featureId
 * @returns {boolean}
 */
export function canFeature(user, featureId) {
  if (!user || typeof user !== 'object') return false;
  if (user.active === false || user.active === 0) return false;
  const fid = typeof featureId === 'string' ? featureId.trim() : '';
  if (!fid) return false;

  const isAdmin = Boolean(user.is_admin === true || user.is_admin === 1 || user.isAdmin === true);
  if (isAdmin) return true;

  if (ADMIN_ONLY_FEATURE_SET.has(fid)) return false;

  const features = Array.isArray(user.features)
    ? user.features
    : parseJsonStringArray(user.features_json);

  return features.includes(fid);
}

/**
 * Evaluate whether a user is authorized to access a given device ID.
 *
 * @param {any} user
 * @param {string} deviceId
 * @returns {boolean}
 */
export function canDevice(user, deviceId) {
  if (!user || typeof user !== 'object') return false;
  if (user.active === false || user.active === 0) return false;
  const did = typeof deviceId === 'string' ? deviceId.trim() : '';
  if (!did) return false;

  const isAdmin = Boolean(user.is_admin === true || user.is_admin === 1 || user.isAdmin === true);
  if (isAdmin) return true;

  const devices = Array.isArray(user.devices)
    ? user.devices
    : parseJsonStringArray(user.devices_json);

  return devices.includes('*') || devices.includes(did);
}

/**
 * Convert a raw SQLite role row into a safe API DTO.
 *
 * @param {Record<string, any> | null} row
 */
export function toSafeRole(row) {
  if (!row) return null;
  const isAdmin = Boolean(row.is_admin === 1 || row.is_admin === true);
  const seeded = Boolean(row.seeded === 1 || row.seeded === true);
  const dto = {
    id: String(row.id),
    projectId: String(row.project_id),
    name: String(row.name),
    description: String(row.description || ''),
    is_admin: isAdmin,
    isAdmin,
    seeded,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
  if (row.user_count !== undefined && row.user_count !== null) {
    dto.userCount = Number(row.user_count) || 0;
  }
  return dto;
}

/**
 * Convert a raw SQLite user row (joined with role metadata) into a safe API DTO.
 * NEVER exposes password_hash or token_hash.
 *
 * @param {Record<string, any> | null} row
 */
export function toSafeUser(row) {
  if (!row) return null;
  const isAdmin = Boolean(
    row.role_is_admin === 1 ||
    row.role_is_admin === true ||
    row.is_admin === 1 ||
    row.is_admin === true
  );
  const active = Boolean(row.active === 1 || row.active === true);
  const seeded = Boolean(row.seeded === 1 || row.seeded === true);

  const rawFeatures = parseJsonStringArray(row.features_json ?? row.features);
  const rawDevices = parseJsonStringArray(row.devices_json ?? row.devices);

  const features = isAdmin
    ? [...ALL_FEATURE_IDS]
    : rawFeatures.filter((fid) => FEATURE_ID_SET.has(fid) && !ADMIN_ONLY_FEATURE_SET.has(fid));

  const devices = isAdmin ? ['*'] : rawDevices.filter((did) => did !== '*');

  const roleName = String(row.role_name || (isAdmin ? DEFAULT_ADMIN_ROLE_NAME : ''));

  return {
    id: String(row.id),
    projectId: String(row.project_id),
    username: String(row.username),
    roleId: String(row.role_id),
    role: roleName,
    roleName,
    is_admin: isAdmin,
    isAdmin,
    active,
    seeded,
    features,
    devices,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

/**
 * Build a normalized sliding-window rate-limit key for (ip, projectId, username).
 *
 * @param {string} ip
 * @param {string} projectIdOrUsername
 * @param {string} [maybeUsername]
 * @returns {string}
 */
export function makeLoginRateLimitKey(ip, projectIdOrUsername, maybeUsername) {
  const cleanIp = typeof ip === 'string' && ip.trim() ? ip.trim().toLowerCase().slice(0, 128) : 'unknown';
  if (maybeUsername !== undefined) {
    const cleanProject = typeof projectIdOrUsername === 'string'
      ? projectIdOrUsername.trim().slice(0, 128)
      : '';
    const cleanUser = typeof maybeUsername === 'string'
      ? maybeUsername.trim().toLowerCase().slice(0, 128)
      : '';
    return `u\0${cleanIp}\0${cleanProject}\0${cleanUser}`;
  }
  const cleanUser = typeof projectIdOrUsername === 'string'
    ? projectIdOrUsername.trim().toLowerCase().slice(0, 128)
    : '';
  return `u\0${cleanIp}\0\0${cleanUser}`;
}

/**
 * Build a normalized aggregate per-IP sliding-window rate-limit key.
 *
 * @param {string} ip
 * @returns {string}
 */
export function makeIpRateLimitKey(ip) {
  const cleanIp = typeof ip === 'string' && ip.trim() ? ip.trim().toLowerCase().slice(0, 128) : 'unknown';
  return `ip\0${cleanIp}`;
}

/**
 * Build a normalized sliding-window rate-limit key for password-change attempts per (ip, projectId, userId).
 *
 * @param {string} ip
 * @param {string} projectId
 * @param {string} userId
 * @returns {string}
 */
export function makePasswordRateLimitKey(ip, projectId, userId) {
  const cleanIp = typeof ip === 'string' && ip.trim() ? ip.trim().toLowerCase().slice(0, 128) : 'unknown';
  const cleanProject = typeof projectId === 'string' ? projectId.trim().slice(0, 128) : '';
  const cleanUserId = typeof userId === 'string' ? userId.trim().slice(0, 128) : '';
  return `pw\0${cleanIp}\0${cleanProject}\0${cleanUserId}`;
}

/**
 * Pure sliding-window rate-limit evaluation helper.
 *
 * @param {number[]} timestamps
 * @param {number} nowMs
 * @param {{ maxAttempts?: number, windowMs?: number }} [options]
 * @returns {{ active: number[], blocked: boolean, remaining: number, retryAfterMs: number, retryAfterSeconds: number }}
 */
export function evaluateRateLimitWindow(
  timestamps,
  nowMs,
  {
    maxAttempts = LOGIN_RATE_LIMIT_MAX_ATTEMPTS,
    windowMs = LOGIN_RATE_LIMIT_WINDOW_MS,
  } = {}
) {
  const cutoff = nowMs - windowMs;
  const active = Array.isArray(timestamps)
    ? timestamps.filter((ts) => typeof ts === 'number' && ts > cutoff)
    : [];
  const blocked = active.length >= maxAttempts;
  const remaining = Math.max(0, maxAttempts - active.length);
  const retryAfterMs = blocked && active.length > 0
    ? Math.max(0, (active[0] + windowMs) - nowMs)
    : 0;
  return {
    active,
    blocked,
    remaining,
    retryAfterMs,
    retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
  };
}
