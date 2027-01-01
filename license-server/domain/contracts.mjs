// Pure input validation, UUID enforcement, sanitization, and prototype-pollution guards.
// ZERO I/O, ZERO DB, ZERO HTTP.

import {
  CUSTOMER_STATUSES,
  FORBIDDEN_KEYS,
  LICENSE_TYPES,
  LIMITS,
  REDUNDANCY_MODES,
  RUNTIME_BUNDLE_SCHEMA,
  SEAT_ROLES,
  TAG_UNLOCK_SCOPES,
} from './constants.mjs';
import { badRequest } from './errors.mjs';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUuid(value) {
  return typeof value === 'string' && UUID_RE.test(value.trim());
}

export function requireUuid(value, field) {
  if (typeof value !== 'string' || !UUID_RE.test(value.trim())) {
    throw badRequest('INVALID_UUID', `${field} must be a valid UUID.`);
  }
  return value.trim().toLowerCase();
}

export function optionalUuid(value, field) {
  if (value === undefined || value === null || value === '') return null;
  return requireUuid(value, field);
}

export function assertNoPrototypePollution(value, pathLabel = 'payload', depth = 0) {
  if (depth > 20) {
    throw badRequest('PAYLOAD_TOO_DEEP', `${pathLabel} exceeds maximum nesting depth.`);
  }
  if (value === null || value === undefined || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertNoPrototypePollution(value[i], `${pathLabel}[${i}]`, depth + 1);
    }
    return;
  }
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw badRequest('FORBIDDEN_KEY', `Forbidden property "${key}" detected in ${pathLabel}.`);
    }
    assertNoPrototypePollution(value[key], `${pathLabel}.${key}`, depth + 1);
  }
}

export function requireNonEmptyString(value, field, maxLen = LIMITS.MAX_STRING_LEN) {
  if (typeof value !== 'string' || !value.trim()) {
    throw badRequest('VALIDATION_ERROR', `${field} must be a non-empty string.`);
  }
  const trimmed = value.trim();
  if (trimmed.length > maxLen) {
    throw badRequest('VALIDATION_ERROR', `${field} exceeds maximum length of ${maxLen}.`);
  }
  return trimmed;
}

export function optionalString(value, field, maxLen = LIMITS.MAX_STRING_LEN, fallback = '') {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'string') {
    throw badRequest('VALIDATION_ERROR', `${field} must be a string.`);
  }
  const trimmed = value.trim();
  if (trimmed.length > maxLen) {
    throw badRequest('VALIDATION_ERROR', `${field} exceeds maximum length of ${maxLen}.`);
  }
  return trimmed;
}

export function requirePositiveInt(value, field, maxValue) {
  const num = Number(value);
  if (!Number.isInteger(num) || num < 1 || (maxValue !== undefined && num > maxValue)) {
    throw badRequest(
      'VALIDATION_ERROR',
      `${field} must be an integer between 1 and ${maxValue ?? Number.MAX_SAFE_INTEGER}.`
    );
  }
  return num;
}

export function optionalIsoTimestamp(value, field) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') {
    throw badRequest('VALIDATION_ERROR', `${field} must be an ISO-8601 timestamp string or null.`);
  }
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) {
    throw badRequest('VALIDATION_ERROR', `${field} is not a valid ISO-8601 timestamp.`);
  }
  return new Date(ms).toISOString();
}

export function normalizeAllowedFeatures(raw) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw badRequest('VALIDATION_ERROR', 'allowedFeatures must be an array of feature IDs.');
  }
  if (raw.length > LIMITS.MAX_FEATURES) {
    throw badRequest('VALIDATION_ERROR', `allowedFeatures cannot exceed ${LIMITS.MAX_FEATURES} items.`);
  }
  const set = new Set();
  for (const item of raw) {
    const clean = requireNonEmptyString(item, 'allowedFeatures[]', 80);
    if (FORBIDDEN_KEYS.has(clean)) {
      throw badRequest('FORBIDDEN_KEY', `Forbidden feature name "${clean}".`);
    }
    set.add(clean);
  }
  return [...set].sort();
}

export function validateCreateCustomerInput(raw) {
  assertNoPrototypePollution(raw, 'customer');
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw badRequest('VALIDATION_ERROR', 'Customer payload must be a JSON object.');
  }
  const customerCode = requireNonEmptyString(raw.customerCode, 'customerCode', 64)
    .toUpperCase()
    .replace(/[^A-Z0-9._-]+/g, '-');
  const companyName = requireNonEmptyString(raw.companyName, 'companyName', 200);
  const contactName = optionalString(raw.contactName, 'contactName', 160);
  const contactEmail = optionalString(raw.contactEmail, 'contactEmail', 200);
  const contactPhone = optionalString(raw.contactPhone, 'contactPhone', 64);
  const status = optionalString(raw.status, 'status', 32, 'active');
  if (!CUSTOMER_STATUSES.has(status)) {
    throw badRequest('VALIDATION_ERROR', `Invalid customer status "${status}".`);
  }
  return {
    customerCode,
    companyName,
    contactName,
    contactEmail,
    contactPhone,
    status,
    metadata: raw.metadata && typeof raw.metadata === 'object' && !Array.isArray(raw.metadata)
      ? raw.metadata
      : {},
  };
}

export function validateRegisterProjectInput(raw) {
  assertNoPrototypePollution(raw, 'project');
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw badRequest('VALIDATION_ERROR', 'Project payload must be a JSON object.');
  }
  const projectId = requireNonEmptyString(raw.projectId, 'projectId', 128);
  const customerId = requireUuid(raw.customerId, 'customerId');
  const projectName = requireNonEmptyString(raw.projectName, 'projectName', 200);
  const description = optionalString(raw.description, 'description', LIMITS.MAX_NOTE_LEN);
  const latestBuildId = optionalString(raw.latestBuildId, 'latestBuildId', 128) || null;
  const latestBuildSha256 = optionalString(raw.latestBuildSha256, 'latestBuildSha256', 128) || null;
  if (latestBuildSha256 && !/^[a-fA-F0-9]{64}$/.test(latestBuildSha256)) {
    throw badRequest('VALIDATION_ERROR', 'latestBuildSha256 must be a 64-character hex SHA-256 hash.');
  }
  const defaultTagLimit = requirePositiveInt(raw.defaultTagLimit, 'defaultTagLimit', LIMITS.MAX_TAG_LIMIT);
  return {
    projectId,
    customerId,
    projectName,
    description,
    latestBuildId,
    latestBuildSha256: latestBuildSha256 ? latestBuildSha256.toLowerCase() : null,
    defaultTagLimit,
  };
}

export function validateIssueInstallLicenseInput(raw) {
  assertNoPrototypePollution(raw, 'installLicense');
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw badRequest('VALIDATION_ERROR', 'Install license payload must be a JSON object.');
  }
  const customerId = requireUuid(raw.customerId, 'customerId');
  const projectId = requireNonEmptyString(raw.projectId, 'projectId', 128);
  const licenseType = optionalString(raw.licenseType, 'licenseType', 32, 'perpetual');
  if (!LICENSE_TYPES.has(licenseType)) {
    throw badRequest('VALIDATION_ERROR', `Invalid licenseType "${licenseType}".`);
  }
  const redundancyMode = optionalString(raw.redundancyMode, 'redundancyMode', 32, 'primary_standby');
  if (!REDUNDANCY_MODES.has(redundancyMode)) {
    throw badRequest('VALIDATION_ERROR', `Invalid redundancyMode "${redundancyMode}".`);
  }

  const maxSeats = requirePositiveInt(raw.maxSeats, 'maxSeats', LIMITS.MAX_SEATS);
  if (redundancyMode === 'single' && maxSeats !== 1) {
    throw badRequest('VALIDATION_ERROR', 'redundancyMode "single" requires maxSeats = 1.');
  }
  if (redundancyMode === 'primary_standby' && maxSeats < 2) {
    throw badRequest('VALIDATION_ERROR', 'redundancyMode "primary_standby" requires maxSeats >= 2.');
  }

  const baseTagLimit = requirePositiveInt(raw.baseTagLimit, 'baseTagLimit', LIMITS.MAX_TAG_LIMIT);
  const allowedFeatures = normalizeAllowedFeatures(raw.allowedFeatures);
  const allowOfflineForever = raw.allowOfflineForever === undefined ? true : Boolean(raw.allowOfflineForever);
  const allowAirgapActivation = raw.allowAirgapActivation === undefined ? true : Boolean(raw.allowAirgapActivation);
  const allowVm = raw.allowVm === undefined ? true : Boolean(raw.allowVm);
  const requireHeartbeat = raw.requireHeartbeat === undefined ? false : Boolean(raw.requireHeartbeat);
  const heartbeatGraceDays = raw.heartbeatGraceDays === undefined
    ? 30
    : Number(raw.heartbeatGraceDays);
  if (!Number.isInteger(heartbeatGraceDays) || heartbeatGraceDays < 0 || heartbeatGraceDays > 3650) {
    throw badRequest('VALIDATION_ERROR', 'heartbeatGraceDays must be an integer between 0 and 3650.');
  }

  const expiresAt = optionalIsoTimestamp(raw.expiresAt, 'expiresAt');
  if (licenseType !== 'perpetual' && !expiresAt) {
    throw badRequest('VALIDATION_ERROR', `licenseType "${licenseType}" requires expiresAt.`);
  }

  const poNumber = optionalString(raw.poNumber, 'poNumber', 120);
  const notes = optionalString(raw.notes, 'notes', LIMITS.MAX_NOTE_LEN);
  const issuedBy = optionalString(raw.issuedBy, 'issuedBy', 120, '');

  return {
    customerId,
    projectId,
    licenseType,
    redundancyMode,
    maxSeats,
    baseTagLimit,
    allowedFeatures,
    allowOfflineForever,
    allowAirgapActivation,
    allowVm,
    requireHeartbeat,
    heartbeatGraceDays,
    expiresAt,
    poNumber,
    notes,
    issuedBy,
  };
}

export function validateActivateDeviceInput(raw) {
  assertNoPrototypePollution(raw, 'activateDevice');
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw badRequest('VALIDATION_ERROR', 'Activation payload must be a JSON object.');
  }
  const licenseKey = requireNonEmptyString(raw.licenseKey, 'licenseKey', 128);
  const projectId = requireNonEmptyString(raw.projectId, 'projectId', 128);
  const requestedSeatRole = raw.seatRole
    ? optionalString(raw.seatRole, 'seatRole', 32)
    : null;
  if (requestedSeatRole && !SEAT_ROLES.has(requestedSeatRole)) {
    throw badRequest('VALIDATION_ERROR', `Invalid seatRole "${requestedSeatRole}".`);
  }
  const buildId = optionalString(raw.buildId, 'buildId', 128) || null;
  const nonce = optionalString(raw.nonce, 'nonce', 128) || null;
  if (!raw.hardware || typeof raw.hardware !== 'object' || Array.isArray(raw.hardware)) {
    throw badRequest('VALIDATION_ERROR', 'hardware signal object is required for activation.');
  }
  const machineHostname = optionalString(raw.machineHostname || raw.hardware.hostname, 'machineHostname', 255);
  const osInfo = optionalString(raw.osInfo || raw.hardware.osInfo, 'osInfo', 255);
  const clientKemPublicKeys = raw.clientKemPublicKeys && typeof raw.clientKemPublicKeys === 'object' && !Array.isArray(raw.clientKemPublicKeys)
    ? raw.clientKemPublicKeys
    : null;

  return {
    licenseKey,
    projectId,
    requestedSeatRole,
    buildId,
    nonce,
    hardware: raw.hardware,
    machineHostname,
    osInfo,
    clientKemPublicKeys,
  };
}

export function validateIssueTagUnlockInput(raw) {
  assertNoPrototypePollution(raw, 'issueTagUnlock');
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw badRequest('VALIDATION_ERROR', 'Tag unlock payload must be a JSON object.');
  }
  const licenseId = requireUuid(raw.licenseId, 'licenseId');
  const deltaTags = requirePositiveInt(raw.deltaTags, 'deltaTags', LIMITS.MAX_TAG_LIMIT);
  const scope = optionalString(raw.scope, 'scope', 32, 'license_all_seats');
  if (!TAG_UNLOCK_SCOPES.has(scope)) {
    throw badRequest('VALIDATION_ERROR', `Invalid tag unlock scope "${scope}".`);
  }
  const targetActivationId = optionalUuid(raw.targetActivationId, 'targetActivationId');
  if (scope === 'single_seat' && !targetActivationId) {
    throw badRequest('VALIDATION_ERROR', 'targetActivationId is required when scope is "single_seat".');
  }
  if (scope === 'license_all_seats' && targetActivationId) {
    throw badRequest('VALIDATION_ERROR', 'targetActivationId must be null when scope is "license_all_seats".');
  }
  const poNumber = optionalString(raw.poNumber, 'poNumber', 120);
  const note = optionalString(raw.note, 'note', LIMITS.MAX_NOTE_LEN);
  const issuedBy = optionalString(raw.issuedBy, 'issuedBy', 120, '');
  const expiresAt = optionalIsoTimestamp(raw.expiresAt, 'expiresAt');

  return {
    licenseId,
    deltaTags,
    scope,
    targetActivationId,
    poNumber,
    note,
    issuedBy,
    expiresAt,
  };
}

export function validateRedeemTagUnlockInput(raw) {
  assertNoPrototypePollution(raw, 'redeemTagUnlock');
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw badRequest('VALIDATION_ERROR', 'Redeem tag unlock payload must be a JSON object.');
  }
  const unlockKey = requireNonEmptyString(raw.unlockKey, 'unlockKey', 128);
  const projectId = requireNonEmptyString(raw.projectId, 'projectId', 128);
  const activationId = requireUuid(raw.activationId, 'activationId');
  const redeemedBy = optionalString(raw.redeemedBy, 'redeemedBy', 120, 'admin');
  if (!raw.hardware || typeof raw.hardware !== 'object' || Array.isArray(raw.hardware)) {
    throw badRequest('VALIDATION_ERROR', 'hardware signals are required to verify device ownership.');
  }
  return {
    unlockKey,
    projectId,
    activationId,
    redeemedBy,
    hardware: raw.hardware,
  };
}

const RESERVED_WIN_DEVICE_NAMES = new Set([
  'con', 'prn', 'aux', 'nul',
  'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
  'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9',
]);
const SHA3_HEX_RE = /^[a-f0-9]{64}$/;
const STRICT_B64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const MAX_BUNDLE_FILES = 25_000;
const MAX_BUNDLE_UNCOMPRESSED_BYTES = 512 * 1024 * 1024;

function assertSafeBundleManifestPath(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath || rawPath.length > 512) {
    throw badRequest('INVALID_BUNDLE_PATH', 'Bundle file entry path must be a non-empty string (<= 512 chars).');
  }
  const norm = rawPath.replace(/\\/g, '/');
  if (
    norm.startsWith('/') ||
    norm.endsWith('/') ||
    /[\x00-\x1f\x7f<>:"|?*]/.test(norm)
  ) {
    throw badRequest('INVALID_BUNDLE_PATH', `Unsafe bundle path "${rawPath}".`);
  }
  const segs = norm.split('/');
  for (const seg of segs) {
    if (!seg || seg === '.' || seg === '..' || seg.endsWith('.') || seg.endsWith(' ') || seg.startsWith(' ')) {
      throw badRequest('INVALID_BUNDLE_PATH', `Forbidden path segment in bundle path "${rawPath}".`);
    }
    const stem = seg.split('.')[0].trim().toLowerCase();
    if (RESERVED_WIN_DEVICE_NAMES.has(stem)) {
      throw badRequest('INVALID_BUNDLE_PATH', `Reserved Windows device name in bundle path "${rawPath}".`);
    }
  }
  const lower = norm.toLowerCase();
  const base = segs[segs.length - 1].toLowerCase();
  const isForbidden =
    base === '.env' ||
    (base.startsWith('.env.') && base !== '.env.example') ||
    base === '.ngx-runtime-integrity.json' ||
    base.endsWith('.ngxlic') ||
    base.endsWith('.pem.key') ||
    base === 'license-vault.sqlite' ||
    base === 'license-vault.sqlite-wal' ||
    base === 'license-vault.sqlite-shm' ||
    base === 'runtime.sqlite' ||
    base.startsWith('runtime.sqlite-') ||
    base === 'ask-ai.sqlite' ||
    base.startsWith('ask-ai.sqlite-') ||
    base.startsWith('ngx-license-manager.sqlite') ||
    base === 'ngx-license-manager.key' ||
    base.startsWith('standalone-runner.sqlite') ||
    base === 'standalone-runner.key' ||
    base.startsWith('ngx-builder-auth.sqlite') ||
    base.includes('vendor-ed25519.key') ||
    base.includes('ngx-pqc-vault') ||
    base.includes('ngx-ai.key') ||
    base.includes('ask-ai-admin.token') ||
    lower.startsWith('data/private/') ||
    lower.includes('/data/private/') ||
    lower.startsWith('private-vault/') ||
    lower.includes('/private-vault/');
  if (isForbidden) {
    throw badRequest('FORBIDDEN_BUNDLE_FILE', `Secret or active license file "${norm}" cannot be signed in a runtime bundle.`);
  }
  return norm;
}

function requireExactBase64Bytes(val, expectedLen, field) {
  if (typeof val !== 'string' || !val || !STRICT_B64_RE.test(val)) {
    throw badRequest('VALIDATION_ERROR', `${field} must be canonical Base64.`);
  }
  const buf = Buffer.from(val, 'base64');
  if (buf.toString('base64') !== val || buf.length !== expectedLen) {
    throw badRequest('VALIDATION_ERROR', `${field} must decode to exactly ${expectedLen} bytes.`);
  }
  return val;
}

export function validateSignRuntimeBundleInput(raw) {
  assertNoPrototypePollution(raw, 'signRuntimeBundle');
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw badRequest('VALIDATION_ERROR', 'Bundle signing payload must be a JSON object.');
  }
  const p = raw.payload && typeof raw.payload === 'object' && !Array.isArray(raw.payload) ? raw.payload : raw;
  const schema = requireNonEmptyString(p.schema, 'schema', 64);
  if (schema !== RUNTIME_BUNDLE_SCHEMA) {
    throw badRequest('VALIDATION_ERROR', `schema must equal "${RUNTIME_BUNDLE_SCHEMA}".`);
  }
  const projectId = requireNonEmptyString(p.projectId, 'projectId', 128);
  const projectName = requireNonEmptyString(p.projectName, 'projectName', 200);
  const version = requireNonEmptyString(p.version, 'version', 64);
  const buildId = requireNonEmptyString(p.buildId, 'buildId', 128);
  const builtAt = optionalIsoTimestamp(p.builtAt, 'builtAt');
  if (!builtAt) {
    throw badRequest('VALIDATION_ERROR', 'builtAt must be a valid ISO-8601 timestamp.');
  }
  const compression = requireNonEmptyString(p.compression, 'compression', 32);
  if (compression !== 'gzip') {
    throw badRequest('VALIDATION_ERROR', 'compression must be "gzip".');
  }
  const encryption = requireNonEmptyString(p.encryption, 'encryption', 32);
  if (encryption !== 'aes-256-gcm') {
    throw badRequest('VALIDATION_ERROR', 'encryption must be "aes-256-gcm".');
  }
  const saltB64 = requireExactBase64Bytes(p.saltB64, 32, 'saltB64');
  const ivB64 = requireExactBase64Bytes(p.ivB64, 12, 'ivB64');
  const authTagB64 = requireExactBase64Bytes(p.authTagB64, 16, 'authTagB64');
  const ciphertextSha3256 = requireNonEmptyString(p.ciphertextSha3256, 'ciphertextSha3256', 64).toLowerCase();
  if (!SHA3_HEX_RE.test(ciphertextSha3256)) {
    throw badRequest('VALIDATION_ERROR', 'ciphertextSha3256 must be a 64-character lowercase hex SHA3-256 digest.');
  }
  if (!Array.isArray(p.files) || p.files.length === 0 || p.files.length > MAX_BUNDLE_FILES) {
    throw badRequest('VALIDATION_ERROR', `files must be a non-empty array with at most ${MAX_BUNDLE_FILES} entries.`);
  }
  const fileCount = requirePositiveInt(p.fileCount, 'fileCount', MAX_BUNDLE_FILES);
  if (fileCount !== p.files.length) {
    throw badRequest('VALIDATION_ERROR', 'fileCount must match files.length.');
  }
  const seenLower = new Set();
  const files = [];
  let sumBytes = 0;
  for (let i = 0; i < p.files.length; i += 1) {
    const entry = p.files[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw badRequest('VALIDATION_ERROR', `files[${i}] must be an object.`);
    }
    const cleanPath = assertSafeBundleManifestPath(entry.path);
    const lowerKey = cleanPath.toLowerCase();
    if (seenLower.has(lowerKey)) {
      throw badRequest('DUPLICATE_BUNDLE_PATH', `Duplicate case-insensitive bundle path "${cleanPath}".`);
    }
    seenLower.add(lowerKey);
    const sha3256 = requireNonEmptyString(entry.sha3256, `files[${i}].sha3256`, 64).toLowerCase();
    if (!SHA3_HEX_RE.test(sha3256)) {
      throw badRequest('VALIDATION_ERROR', `files[${i}].sha3256 must be a 64-char hex digest.`);
    }
    const size = Number(entry.size);
    if (!Number.isInteger(size) || size < 0 || size > MAX_BUNDLE_UNCOMPRESSED_BYTES) {
      throw badRequest('VALIDATION_ERROR', `files[${i}].size must be a valid non-negative integer.`);
    }
    sumBytes += size;
    if (sumBytes > MAX_BUNDLE_UNCOMPRESSED_BYTES) {
      throw badRequest('VALIDATION_ERROR', 'Total uncompressed bundle size exceeds 512MB safety limit.');
    }
    files.push({ path: cleanPath, sha3256, size });
  }
  const totalUncompressedBytes = Number(p.totalUncompressedBytes);
  if (!Number.isInteger(totalUncompressedBytes) || totalUncompressedBytes !== sumBytes) {
    throw badRequest('VALIDATION_ERROR', 'totalUncompressedBytes must equal the sum of files[].size.');
  }
  return {
    schema,
    projectId,
    projectName,
    version,
    buildId,
    builtAt,
    compression,
    encryption,
    saltB64,
    ivB64,
    authTagB64,
    ciphertextSha3256,
    fileCount,
    totalUncompressedBytes,
    files,
  };
}
