// Pure Ed25519 cryptographic signing & verification domain for NGX SCADA feature-tag entitlements.
// Strictly uses Node.js built-ins ONLY (node:crypto, node:fs, node:path). ZERO external dependencies.

import { execFileSync } from 'node:child_process';
import {
  createHash,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  sign as cryptoSign,
  verify as cryptoVerify,
} from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createHttpError } from './httpUtils.mjs';

export const ENTITLEMENT_SCHEMA = 'ngx.entitlement.v1';
export const VALID_GRANT_TYPES = Object.freeze(new Set(['base', 'unlock']));
export const FORBIDDEN_KEYS = Object.freeze(new Set(['__proto__', 'constructor', 'prototype']));

const MAX_RAW_ENTITLEMENT_BYTES = 512 * 1024;
const MAX_TAG_MAPPINGS = 2000;
const MAX_DRIVER_FIELDS_KEYS = 64;
const MAX_STRING_VALUE_LEN = 512;
const MAX_FEATURES_COUNT = 64;
const CANONICAL_BASE64_RE = /^[A-Za-z0-9+/]+=*$/;

const VENDOR_PRIVATE_KEY_FILE = 'vendor-ed25519.key';
const VENDOR_PRIVATE_KEY_DPAPI_FILE = 'vendor-ed25519.key.dpapi';
const VENDOR_PUBLIC_KEY_FILE = 'vendor-ed25519.pub.pem';
const VENDOR_DPAPI_SCOPE = 'ngx-vendor-ed25519-key';
const VENDOR_DPAPI_BINDING = 'merge-ai-scada-vendor-key-v1';
const TOKEN_PREFIX_RE = /^NGX-UNLOCK\s*:\s*/i;

const __entitlementCryptoDir = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT_GUESS = path.resolve(__entitlementCryptoDir, '..', '..');
let cachedNativeDpapi = undefined;

function tryLoadNativeDpapi() {
  if (cachedNativeDpapi !== undefined) return cachedNativeDpapi;
  if (process.platform !== 'win32') {
    cachedNativeDpapi = null;
    return null;
  }
  const candidates = [
    process.env.NGX_NATIVE_ENFORCER_PATH,
    path.join(REPO_ROOT_GUESS, 'native', 'ngx-license-enforcer', 'dist', 'ngx-license-enforcer.win32-x64-msvc.node'),
    path.join(process.cwd(), 'native', 'ngx-license-enforcer', 'dist', 'ngx-license-enforcer.win32-x64-msvc.node'),
  ].filter(Boolean);

  const req = createRequire(import.meta.url);
  for (const candidate of candidates) {
    try {
      if (!existsSync(candidate)) continue;
      const addon = req(candidate);
      if (typeof addon?.dpapiProtectJson === 'function' && typeof addon?.dpapiUnprotectJson === 'function') {
        cachedNativeDpapi = addon;
        return addon;
      }
    } catch {
      // Try next candidate
    }
  }
  cachedNativeDpapi = null;
  return null;
}

function restrictPathPermissions(targetPath, isDir = false) {
  try {
    chmodSync(targetPath, isDir ? 0o700 : 0o600);
  } catch {
    // Ignore on Windows where chmodSync has limited ACL effect.
  }
  if (process.platform === 'win32') {
    try {
      const userName = process.env.USERDOMAIN && process.env.USERNAME
        ? `${process.env.USERDOMAIN}\\${process.env.USERNAME}`
        : process.env.USERNAME;
      if (userName && /^[A-Za-z0-9._\\\- ]{1,128}$/.test(userName)) {
        const grantSpec = isDir ? `${userName}:(OI)(CI)F` : `${userName}:F`;
        execFileSync('icacls', [targetPath, '/inheritance:r', '/grant:r', grantSpec], {
          shell: false,
          stdio: 'ignore',
          timeout: 3000,
          windowsHide: true,
        });
      }
    } catch {
      // Best-effort ACL restriction on Windows; DPAPI sealing provides primary protection.
    }
  }
}

function atomicWritePrivateBytes(filePath, bytes) {
  const dir = path.dirname(filePath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = path.join(dir, `.tmp-${path.basename(filePath)}-${process.pid}-${randomBytes(6).toString('hex')}`);
  let fd = null;
  try {
    fd = openSync(tmpPath, 'wx', 0o600);
    writeSync(fd, bytes, 0, bytes.length, 0);
    closeSync(fd);
    fd = null;
    renameSync(tmpPath, filePath);
    restrictPathPermissions(filePath, false);
  } catch (err) {
    if (fd !== null) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
    try { if (existsSync(tmpPath)) unlinkSync(tmpPath); } catch { /* ignore */ }
    throw err;
  }
}

function secureShredFile(filePath) {
  try {
    if (!existsSync(filePath)) return;
    const st = statSync(filePath);
    if (st.isFile() && st.size > 0 && st.size <= 1024 * 1024) {
      const zeros = Buffer.alloc(st.size, 0);
      writeFileSync(filePath, zeros);
    }
    unlinkSync(filePath);
  } catch {
    try { unlinkSync(filePath); } catch { /* ignore */ }
  }
}

function sealPemWithDpapi(pemString) {
  const addon = tryLoadNativeDpapi();
  if (!addon) return null;
  const plainBuf = Buffer.from(pemString, 'utf8');
  try {
    const raw = addon.dpapiProtectJson(JSON.stringify({
      plaintextB64: plainBuf.toString('base64'),
      scopeLabel: VENDOR_DPAPI_SCOPE,
      extraBinding: VENDOR_DPAPI_BINDING,
      machineScope: false,
    }));
    const parsed = JSON.parse(raw);
    if (typeof parsed?.ciphertextB64 !== 'string' || !parsed.ciphertextB64) {
      return null;
    }
    return Buffer.from(parsed.ciphertextB64, 'base64');
  } catch {
    return null;
  } finally {
    plainBuf.fill(0);
  }
}

function unsealPemWithDpapi(cipherBuf) {
  const addon = tryLoadNativeDpapi();
  if (!addon) {
    throw createHttpError(500, 'DPAPI-sealed vendor key cannot be decrypted without native Windows DPAPI provider.', {
      code: 'VENDOR_KEY_DPAPI_UNAVAILABLE',
    });
  }
  const raw = addon.dpapiUnprotectJson(JSON.stringify({
    ciphertextB64: Buffer.from(cipherBuf).toString('base64'),
    scopeLabel: VENDOR_DPAPI_SCOPE,
    extraBinding: VENDOR_DPAPI_BINDING,
  }));
  const parsed = JSON.parse(raw);
  if (typeof parsed?.plaintextB64 !== 'string' || !parsed.plaintextB64) {
    throw createHttpError(500, `Failed to unseal DPAPI vendor key: ${parsed?.error || 'unknown error'}`, {
      code: 'VENDOR_KEY_DPAPI_UNSEAL_FAILED',
    });
  }
  const plainBuf = Buffer.from(parsed.plaintextB64, 'base64');
  try {
    return plainBuf.toString('utf8');
  } finally {
    plainBuf.fill(0);
  }
}

function hasForbiddenTagSegment(tag) {
  if (typeof tag !== 'string') return false;
  return tag.split('.').some((part) => FORBIDDEN_KEYS.has(part.trim()));
}

function compareStrings(a, b) {
  return a < b ? -1 : (a > b ? 1 : 0);
}

function normalizePem(pem) {
  if (typeof pem !== 'string') return '';
  return pem.replace(/\r\n/g, '\n').trim();
}

function sortedUniqueStrings(items) {
  if (!Array.isArray(items)) return [];
  const set = new Set();
  for (const item of items) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (trimmed) set.add(trimmed);
  }
  return [...set].sort();
}

const SAFE_TAG_MAPPING_FIELDS = Object.freeze([
  'id',
  'deviceId',
  'tag',
  'displayName',
  'name',
  'pointId',
  'pointCode',
  'profilePointId',
  'area',
  'address',
  'register',
  'nodeId',
  'topic',
  'objectType',
  'objectInstance',
  'propertyId',
  'type',
  'dataType',
  'byteOrder',
  'wordOrder',
  'scale',
  'offset',
  'unit',
  'access',
  'writeEnabled',
  'writeMin',
  'writeMax',
  'writeFunctionCode',
  'bitIndex',
  'stringLength',
  'raw',
  's7Area',
  'dbNumber',
  'byteOffset',
  'bitOffset',
  'driverFields',
  'enabled',
]);

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function sanitizeSafePrimitiveMap(obj) {
  const keys = Object.keys(obj).sort();
  if (keys.length > MAX_DRIVER_FIELDS_KEYS) {
    throw createHttpError(400, `driverFields cannot exceed ${MAX_DRIVER_FIELDS_KEYS} keys.`, {
      code: 'INVALID_TAG_MAPPINGS',
    });
  }
  const out = Object.create(null);
  for (const key of keys) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw createHttpError(400, `Forbidden key "${key}" in driverFields.`, {
        code: 'INVALID_KEY',
      });
    }
    const safeKey = key.slice(0, MAX_STRING_VALUE_LEN);
    const val = obj[key];
    if (val === undefined || typeof val === 'function' || typeof val === 'symbol') continue;
    if (typeof val === 'string') {
      out[safeKey] = val.slice(0, MAX_STRING_VALUE_LEN);
    } else if (typeof val === 'boolean' || (typeof val === 'number' && Number.isFinite(val))) {
      out[safeKey] = val;
    }
  }
  return out;
}

/**
 * Normalize and sanitize signed register mappings for catalog-tag unlock grants.
 * Returns a deterministic array sorted by (tag, deviceId, id, address, pointId) containing ONLY safe communication fields.
 *
 * @param {unknown} rawMappings
 * @returns {Array<Record<string, any>>}
 */
export function normalizeTagMappings(rawMappings) {
  if (rawMappings === undefined || rawMappings === null) return [];
  if (!Array.isArray(rawMappings)) {
    throw createHttpError(400, 'tagMappings must be an array of register mapping objects.', {
      code: 'INVALID_TAG_MAPPINGS',
    });
  }
  if (rawMappings.length > MAX_TAG_MAPPINGS) {
    throw createHttpError(400, `tagMappings cannot exceed ${MAX_TAG_MAPPINGS} entries.`, {
      code: 'INVALID_TAG_MAPPINGS',
    });
  }

  const normalized = [];
  const seenTags = new Set();
  for (let i = 0; i < rawMappings.length; i++) {
    const item = rawMappings[i];
    if (!isPlainObject(item)) {
      throw createHttpError(400, `tagMappings[${i}] must be a plain object.`, {
        code: 'INVALID_TAG_MAPPINGS',
      });
    }
    const tag = typeof item.tag === 'string' ? item.tag.trim().slice(0, MAX_STRING_VALUE_LEN) : '';
    const deviceId = typeof item.deviceId === 'string' ? item.deviceId.trim().slice(0, MAX_STRING_VALUE_LEN) : '';
    if (!tag || !deviceId) {
      throw createHttpError(400, `tagMappings[${i}] must contain non-empty string "tag" and "deviceId".`, {
        code: 'INVALID_TAG_MAPPINGS',
      });
    }
    if (hasForbiddenTagSegment(tag)) {
      throw createHttpError(400, `tagMappings[${i}] contains a forbidden tag segment.`, {
        code: 'INVALID_TAG_MAPPINGS',
      });
    }
    if (seenTags.has(tag)) {
      throw createHttpError(400, `Duplicate tag "${tag}" in tagMappings.`, {
        code: 'DUPLICATE_TAG_MAPPING',
      });
    }
    seenTags.add(tag);

    const clean = Object.create(null);
    for (const field of SAFE_TAG_MAPPING_FIELDS) {
      if (field === 'tag') {
        clean.tag = tag;
        continue;
      }
      if (field === 'deviceId') {
        clean.deviceId = deviceId;
        continue;
      }
      if (field === 'enabled') {
        clean.enabled = true;
        continue;
      }
      if (!Object.prototype.hasOwnProperty.call(item, field)) continue;
      const val = item[field];
      if (val === undefined || typeof val === 'function' || typeof val === 'symbol') continue;
      if (field === 'driverFields') {
        if (isPlainObject(val)) {
          const safeDriverFields = sanitizeSafePrimitiveMap(val);
          if (Object.keys(safeDriverFields).length > 0) {
            clean.driverFields = safeDriverFields;
          }
        }
        continue;
      }
      if (typeof val === 'string') {
        clean[field] = val.slice(0, MAX_STRING_VALUE_LEN);
      } else if (typeof val === 'boolean' || (typeof val === 'number' && Number.isFinite(val))) {
        clean[field] = val;
      }
    }
    normalized.push(clean);
  }

  normalized.sort((a, b) =>
    compareStrings(a.tag, b.tag) ||
    compareStrings(a.deviceId, b.deviceId) ||
    compareStrings(String(a.id ?? ''), String(b.id ?? '')) ||
    compareStrings(String(a.address ?? ''), String(b.address ?? '')) ||
    compareStrings(String(a.pointId ?? ''), String(b.pointId ?? ''))
  );

  return normalized;
}

function normalizeFeaturesPayload(rawFeatures) {
  if (!rawFeatures || typeof rawFeatures !== 'object' || Array.isArray(rawFeatures)) {
    return Object.create(null);
  }
  const featureIds = Object.keys(rawFeatures).sort();
  if (featureIds.length > MAX_FEATURES_COUNT) {
    throw createHttpError(400, `features cannot exceed ${MAX_FEATURES_COUNT} entries.`, {
      code: 'INVALID_FEATURES',
    });
  }
  const out = Object.create(null);
  for (const rawFid of featureIds) {
    const fid = String(rawFid || '').trim();
    if (FORBIDDEN_KEYS.has(rawFid) || FORBIDDEN_KEYS.has(fid)) {
      throw createHttpError(400, `Forbidden feature key "${rawFid}".`, {
        code: 'INVALID_FEATURES',
      });
    }
    if (!fid) continue;
    const spec = rawFeatures[rawFid];
    let enable = [];
    let disable = [];
    if (Array.isArray(spec)) {
      enable = sortedUniqueStrings(spec).map((t) => t.slice(0, MAX_STRING_VALUE_LEN));
    } else if (spec && typeof spec === 'object') {
      enable = sortedUniqueStrings(spec.enable).map((t) => t.slice(0, MAX_STRING_VALUE_LEN));
      disable = sortedUniqueStrings(spec.disable).map((t) => t.slice(0, MAX_STRING_VALUE_LEN));
    } else {
      continue;
    }
    for (const tag of [...enable, ...disable]) {
      if (hasForbiddenTagSegment(tag)) {
        throw createHttpError(400, `Forbidden tag segment in feature "${fid}".`, {
          code: 'INVALID_FEATURES',
        });
      }
    }
    out[fid] = { enable, disable };
  }
  return out;
}

/**
 * Compute a stable 16-hex-character SHA-256 fingerprint over a normalized PEM public key string.
 *
 * @param {string | null | undefined} publicKeyPem
 * @returns {string}
 */
export function getPublicKeyFingerprint(publicKeyPem) {
  const normalized = normalizePem(publicKeyPem);
  if (!normalized) return '';
  return createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 16);
}

/**
 * Ensure the vendor Ed25519 signing keypair exists inside an isolated private key vault (builder mode ONLY).
 * Phase 6.1 Hardening:
 *  - Isolates the private key out of top-level `data/` into `data/private/vendor-keys/` (or `NGX_VENDOR_KEY_DIR`).
 *  - Seals the private key at rest with Windows DPAPI (`vendor-ed25519.key.dpapi`) when running on Windows with the native enforcer,
 *    and applies restrictive permissions (`0o700`/`0o600` + Windows `icacls` current-user-only ACL).
 *  - Automatically migrates & securely shreds any legacy plaintext `data/vendor-ed25519.key`.
 *  - Supports KMS/env injection via `NGX_VENDOR_ED25519_PRIVATE_KEY`.
 *  - Keeps only the public key (`vendor-ed25519.pub.pem`) in `dataDir` for runtime verification & export compatibility.
 *
 * @param {string} dataDir
 * @returns {{ privateKeyPem: string, publicKeyPem: string, keyFingerprint: string, keyIsolationMode: string, privateKeyPath: string | null }}
 */
export function ensureVendorKeypair(dataDir) {
  const resolvedDir = path.resolve(dataDir || path.join(process.cwd(), 'data'));
  mkdirSync(resolvedDir, { recursive: true });

  const envPrivRaw = typeof process.env.NGX_VENDOR_ED25519_PRIVATE_KEY === 'string'
    ? process.env.NGX_VENDOR_ED25519_PRIVATE_KEY.replace(/\\n/g, '\n').trim()
    : '';

  const publicKeyPath = path.join(resolvedDir, VENDOR_PUBLIC_KEY_FILE);

  if (envPrivRaw) {
    const publicKeyPem = createPublicKey(envPrivRaw).export({ type: 'spki', format: 'pem' }).toString();
    writeFileSync(publicKeyPath, publicKeyPem, 'utf8');
    return {
      privateKeyPem: envPrivRaw,
      publicKeyPem,
      keyFingerprint: getPublicKeyFingerprint(publicKeyPem),
      keyIsolationMode: 'env-kms',
      privateKeyPath: null,
    };
  }

  const privateVaultDir = process.env.NGX_VENDOR_KEY_DIR
    ? path.resolve(process.env.NGX_VENDOR_KEY_DIR)
    : path.join(resolvedDir, 'private', 'vendor-keys');
  mkdirSync(privateVaultDir, { recursive: true, mode: 0o700 });
  restrictPathPermissions(privateVaultDir, true);

  const isolatedDpapiPath = path.join(privateVaultDir, VENDOR_PRIVATE_KEY_DPAPI_FILE);
  const isolatedPlainPath = path.join(privateVaultDir, VENDOR_PRIVATE_KEY_FILE);
  const legacyPlainPath = path.join(resolvedDir, VENDOR_PRIVATE_KEY_FILE);

  let privateKeyPem = '';
  let keyIsolationMode = 'isolated-file';
  let activePrivatePath = isolatedPlainPath;

  const persistPrivateKey = (pem) => {
    const sealed = sealPemWithDpapi(pem);
    if (sealed) {
      atomicWritePrivateBytes(isolatedDpapiPath, sealed);
      if (existsSync(isolatedPlainPath)) secureShredFile(isolatedPlainPath);
      keyIsolationMode = 'isolated-dpapi';
      activePrivatePath = isolatedDpapiPath;
    } else {
      const pemBuf = Buffer.from(pem, 'utf8');
      try {
        atomicWritePrivateBytes(isolatedPlainPath, pemBuf);
      } finally {
        pemBuf.fill(0);
      }
      keyIsolationMode = 'isolated-file';
      activePrivatePath = isolatedPlainPath;
    }
  };

  if (existsSync(isolatedDpapiPath)) {
    privateKeyPem = unsealPemWithDpapi(readFileSync(isolatedDpapiPath));
    keyIsolationMode = 'isolated-dpapi';
    activePrivatePath = isolatedDpapiPath;
    // Clean up any leftover legacy plaintext key if present
    if (existsSync(legacyPlainPath)) secureShredFile(legacyPlainPath);
    if (existsSync(isolatedPlainPath)) secureShredFile(isolatedPlainPath);
  } else if (existsSync(isolatedPlainPath)) {
    privateKeyPem = readFileSync(isolatedPlainPath, 'utf8');
    // Upgrade isolated plaintext key to DPAPI sealing on Windows when available
    if (tryLoadNativeDpapi()) {
      persistPrivateKey(privateKeyPem);
    } else {
      restrictPathPermissions(isolatedPlainPath, false);
      keyIsolationMode = 'isolated-file';
      activePrivatePath = isolatedPlainPath;
    }
    if (existsSync(legacyPlainPath)) secureShredFile(legacyPlainPath);
  } else if (existsSync(legacyPlainPath)) {
    // One-time secure migration from legacy `data/vendor-ed25519.key` into isolated private vault
    privateKeyPem = readFileSync(legacyPlainPath, 'utf8');
    const derivedPub = createPublicKey(privateKeyPem).export({ type: 'spki', format: 'pem' }).toString();
    persistPrivateKey(privateKeyPem);
    // Verify migrated key can be read back identically before shredding legacy plaintext file
    const verifyPem = keyIsolationMode === 'isolated-dpapi'
      ? unsealPemWithDpapi(readFileSync(isolatedDpapiPath))
      : readFileSync(isolatedPlainPath, 'utf8');
    const verifyPub = createPublicKey(verifyPem).export({ type: 'spki', format: 'pem' }).toString();
    if (normalizePem(verifyPub) !== normalizePem(derivedPub)) {
      throw createHttpError(500, 'Vendor key migration verification failed.', { code: 'VENDOR_KEY_MIGRATION_FAILED' });
    }
    secureShredFile(legacyPlainPath);
  } else {
    const generated = generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    privateKeyPem = generated.privateKey;
    persistPrivateKey(privateKeyPem);
  }

  const publicKeyPem = createPublicKey(privateKeyPem).export({ type: 'spki', format: 'pem' }).toString();
  const existingPub = existsSync(publicKeyPath) ? readFileSync(publicKeyPath, 'utf8') : '';
  if (normalizePem(existingPub) !== normalizePem(publicKeyPem)) {
    writeFileSync(publicKeyPath, publicKeyPem, 'utf8');
  }

  return {
    privateKeyPem,
    publicKeyPem,
    keyFingerprint: getPublicKeyFingerprint(publicKeyPem),
    keyIsolationMode,
    privateKeyPath: activePrivatePath,
  };
}

/**
 * Deterministic recursively-sorted JSON serialization for cryptographic signing & verification.
 * Handles arrays, objects with lexicographically sorted keys, and JSON primitives.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function canonicalizePayload(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const parts = value.map((item) => {
      if (item === undefined || typeof item === 'function' || typeof item === 'symbol') {
        return 'null';
      }
      return canonicalizePayload(item);
    });
    return `[${parts.join(',')}]`;
  }
  if (typeof value.toJSON === 'function') {
    return canonicalizePayload(value.toJSON());
  }
  const keys = Object.keys(value).sort();
  const entries = [];
  for (const key of keys) {
    const v = value[key];
    if (v === undefined || typeof v === 'function' || typeof v === 'symbol') continue;
    entries.push(`${JSON.stringify(key)}:${canonicalizePayload(v)}`);
  }
  return `{${entries.join(',')}}`;
}

/**
 * Sign a canonical NGX entitlement grant payload with the vendor Ed25519 private key.
 *
 * @param {{
 *   grantId?: string,
 *   projectId: string,
 *   grantType?: 'base' | 'unlock',
 *   issuedBy?: string,
 *   note?: string,
 *   features?: Record<string, { enable?: string[], disable?: string[] } | string[]>,
 *   expiresAt?: string | null,
 *   tagMappings?: Array<Record<string, any>>,
 * }} grantInput
 * @param {string} privateKeyPem
 * @returns {{ payload: Record<string, any>, signature: string, token: string }}
 */
export function signEntitlementGrant(
  {
    grantId,
    projectId,
    grantType = 'unlock',
    issuedBy = 'NGX Engineer',
    note = '',
    features = {},
    expiresAt = null,
    tagMappings = undefined,
  } = {},
  privateKeyPem
) {
  const pid = typeof projectId === 'string' ? projectId.trim() : '';
  if (!pid) {
    throw createHttpError(400, 'projectId is required to sign an entitlement grant.', {
      code: 'MISSING_PROJECT_ID',
    });
  }
  if (!VALID_GRANT_TYPES.has(grantType)) {
    throw createHttpError(400, `Invalid grantType "${grantType}". Expected "base" or "unlock".`, {
      code: 'INVALID_GRANT_TYPE',
    });
  }
  const normalizedPriv = normalizePem(privateKeyPem);
  if (!normalizedPriv) {
    throw createHttpError(403, 'Ed25519 private key is required to sign entitlement grants.', {
      code: 'MISSING_PRIVATE_KEY',
    });
  }

  let normalizedExpiresAt = null;
  if (expiresAt !== null && expiresAt !== undefined && String(expiresAt).trim() !== '') {
    const parsedMs = Date.parse(String(expiresAt));
    if (!Number.isFinite(parsedMs)) {
      throw createHttpError(400, 'expiresAt must be a valid ISO-8601 timestamp or null.', {
        code: 'INVALID_EXPIRY',
      });
    }
    normalizedExpiresAt = new Date(parsedMs).toISOString();
  }

  const normalizedTagMappings =
    tagMappings !== undefined ? normalizeTagMappings(tagMappings) : [];

  const normalizedGrantId =
    typeof grantId === 'string' && grantId.trim()
      ? grantId.trim()
      : `gr_${randomUUID().replace(/-/g, '').slice(0, 16)}`;

  const payload = {
    schema: ENTITLEMENT_SCHEMA,
    grantId: normalizedGrantId,
    projectId: pid,
    grantType,
    issuedAt: new Date().toISOString(),
    issuedBy: String(issuedBy || 'NGX Engineer').trim().slice(0, 120) || 'NGX Engineer',
    note: String(note || '').slice(0, 400),
    expiresAt: normalizedExpiresAt,
    features: normalizeFeaturesPayload(features),
  };

  // Backwards compatibility: ONLY attach tagMappings when non-empty so legacy 9-key grants stay byte-identical.
  if (normalizedTagMappings.length > 0) {
    payload.tagMappings = normalizedTagMappings;
  }

  const canonicalBytes = Buffer.from(canonicalizePayload(payload), 'utf8');
  const signature = cryptoSign(null, canonicalBytes, privateKeyPem).toString('base64');
  const token = Buffer.from(JSON.stringify({ payload, signature }), 'utf8').toString('base64url');

  return { payload, signature, token };
}

/**
 * Parse an entitlement input from an object `{ payload, signature }`, JSON string, or base64url token
 * (optionally prefixed with `NGX-UNLOCK:`). Throws HTTP 400 on malformed input.
 *
 * @param {unknown} raw
 * @returns {{ payload: Record<string, any>, signature: string }}
 */
export function parseEntitlementInput(raw) {
  let obj = null;

  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    obj = raw;
  } else if (typeof raw === 'string') {
    if (Buffer.byteLength(raw, 'utf8') > MAX_RAW_ENTITLEMENT_BYTES) {
      throw createHttpError(400, `Entitlement input exceeds maximum size of ${MAX_RAW_ENTITLEMENT_BYTES} bytes.`, {
        code: 'ENTITLEMENT_TOO_LARGE',
      });
    }
    const trimmed = raw.trim().replace(TOKEN_PREFIX_RE, '').trim();
    if (!trimmed) {
      throw createHttpError(400, 'Entitlement grant input is empty.', {
        code: 'INVALID_ENTITLEMENT_FORMAT',
      });
    }
    if (trimmed.startsWith('{')) {
      try {
        obj = JSON.parse(trimmed);
      } catch {
        throw createHttpError(400, 'Entitlement grant JSON is malformed.', {
          code: 'INVALID_ENTITLEMENT_FORMAT',
        });
      }
    } else {
      const compactToken = trimmed.replace(/\s+/g, '');
      if (!/^[A-Za-z0-9\-_]+=*$/.test(compactToken)) {
        throw createHttpError(400, 'Entitlement token contains invalid characters.', {
          code: 'INVALID_ENTITLEMENT_FORMAT',
        });
      }
      try {
        const decoded = Buffer.from(compactToken, 'base64url').toString('utf8');
        obj = JSON.parse(decoded);
      } catch {
        throw createHttpError(400, 'Entitlement token could not be decoded.', {
          code: 'INVALID_ENTITLEMENT_FORMAT',
        });
      }
    }
  } else {
    throw createHttpError(400, 'Entitlement grant must be a signed object, JSON string, or unlock token.', {
      code: 'INVALID_ENTITLEMENT_FORMAT',
    });
  }

  if (
    !obj ||
    typeof obj !== 'object' ||
    Array.isArray(obj) ||
    !obj.payload ||
    typeof obj.payload !== 'object' ||
    Array.isArray(obj.payload) ||
    typeof obj.signature !== 'string' ||
    !obj.signature.trim()
  ) {
    throw createHttpError(400, 'Entitlement grant must contain a valid "payload" object and "signature" string.', {
      code: 'INVALID_ENTITLEMENT_FORMAT',
    });
  }

  return {
    payload: obj.payload,
    signature: obj.signature.trim(),
  };
}

function validateFeaturesStructure(features) {
  if (!features || typeof features !== 'object' || Array.isArray(features)) {
    return false;
  }
  const featureKeys = Object.keys(features);
  if (featureKeys.length > MAX_FEATURES_COUNT) {
    return false;
  }
  for (const key of featureKeys) {
    if (FORBIDDEN_KEYS.has(key) || FORBIDDEN_KEYS.has(String(key).trim())) {
      return false;
    }
    const spec = features[key];
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return false;
    if (spec.enable !== undefined) {
      if (!Array.isArray(spec.enable)) return false;
      for (const t of spec.enable) {
        if (typeof t !== 'string' || t.length > MAX_STRING_VALUE_LEN || hasForbiddenTagSegment(t)) {
          return false;
        }
      }
    }
    if (spec.disable !== undefined) {
      if (!Array.isArray(spec.disable)) return false;
      for (const t of spec.disable) {
        if (typeof t !== 'string' || t.length > MAX_STRING_VALUE_LEN || hasForbiddenTagSegment(t)) {
          return false;
        }
      }
    }
  }
  return true;
}

function validateTagMappingsStructure(tagMappings) {
  if (!Array.isArray(tagMappings)) {
    return { ok: false, code: 'INVALID_TAG_MAPPINGS', error: 'Entitlement payload tagMappings must be an array.' };
  }
  if (tagMappings.length > MAX_TAG_MAPPINGS) {
    return {
      ok: false,
      code: 'INVALID_TAG_MAPPINGS',
      error: `Entitlement payload tagMappings cannot exceed ${MAX_TAG_MAPPINGS} entries.`,
    };
  }
  const seenTags = new Set();
  for (let i = 0; i < tagMappings.length; i++) {
    const entry = tagMappings[i];
    if (!isPlainObject(entry)) {
      return {
        ok: false,
        code: 'INVALID_TAG_MAPPINGS',
        error: `Entitlement payload tagMappings[${i}] must be a plain object.`,
      };
    }
    for (const k of Object.keys(entry)) {
      if (FORBIDDEN_KEYS.has(k)) {
        return {
          ok: false,
          code: 'INVALID_KEY',
          error: `Entitlement payload tagMappings[${i}] contains forbidden key "${k}".`,
        };
      }
    }
    if (typeof entry.tag !== 'string' || !entry.tag.trim() || entry.tag.length > MAX_STRING_VALUE_LEN) {
      return {
        ok: false,
        code: 'INVALID_TAG_MAPPINGS',
        error: `Entitlement payload tagMappings[${i}] is missing a valid tag.`,
      };
    }
    const trimmedTag = entry.tag.trim();
    if (hasForbiddenTagSegment(trimmedTag)) {
      return {
        ok: false,
        code: 'INVALID_TAG_MAPPINGS',
        error: `Entitlement payload tagMappings[${i}] contains a forbidden tag segment.`,
      };
    }
    if (seenTags.has(trimmedTag)) {
      return {
        ok: false,
        code: 'DUPLICATE_TAG_MAPPING',
        error: `Entitlement payload tagMappings contains duplicate tag "${trimmedTag}".`,
      };
    }
    seenTags.add(trimmedTag);
    if (typeof entry.deviceId !== 'string' || !entry.deviceId.trim() || entry.deviceId.length > MAX_STRING_VALUE_LEN) {
      return {
        ok: false,
        code: 'INVALID_TAG_MAPPINGS',
        error: `Entitlement payload tagMappings[${i}] is missing a valid deviceId.`,
      };
    }
    if (entry.driverFields !== undefined) {
      if (!isPlainObject(entry.driverFields)) {
        return {
          ok: false,
          code: 'INVALID_TAG_MAPPINGS',
          error: `Entitlement payload tagMappings[${i}].driverFields must be a plain object.`,
        };
      }
      const dfKeys = Object.keys(entry.driverFields);
      if (dfKeys.length > MAX_DRIVER_FIELDS_KEYS) {
        return {
          ok: false,
          code: 'INVALID_TAG_MAPPINGS',
          error: `Entitlement payload tagMappings[${i}].driverFields exceeds ${MAX_DRIVER_FIELDS_KEYS} keys.`,
        };
      }
      for (const dk of dfKeys) {
        if (FORBIDDEN_KEYS.has(dk)) {
          return {
            ok: false,
            code: 'INVALID_KEY',
            error: `Entitlement payload tagMappings[${i}].driverFields contains forbidden key "${dk}".`,
          };
        }
      }
    }
  }
  return { ok: true };
}

function validateTagMappingsEntitled(tagMappings, features) {
  const netEnabledTags = new Set();
  for (const spec of Object.values(features || {})) {
    if (!spec || typeof spec !== 'object') continue;
    const disabledInFeature = new Set();
    for (const t of spec.disable || []) {
      if (typeof t === 'string' && t.trim()) disabledInFeature.add(t.trim());
    }
    for (const t of spec.enable || []) {
      if (typeof t === 'string' && t.trim()) {
        const trimmed = t.trim();
        if (!disabledInFeature.has(trimmed)) {
          netEnabledTags.add(trimmed);
        }
      }
    }
  }
  for (const entry of tagMappings) {
    const tag = entry.tag.trim();
    if (!netEnabledTags.has(tag)) {
      return {
        ok: false,
        error: `Entitlement tagMapping "${tag}" is not net-enabled in any feature.`,
      };
    }
  }
  return { ok: true };
}

/**
 * Cryptographically verify an Ed25519 entitlement grant against publicKeyPem and expectedProjectId.
 *
 * @param {unknown} rawGrant
 * @param {string | null | undefined} publicKeyPem
 * @param {string | null | undefined} expectedProjectId
 * @returns {
 *   | { ok: true, payload: Record<string, any>, signature: string }
 *   | { ok: false, status: number, code: string, error: string }
 * }
 */
export function verifyEntitlementGrant(rawGrant, publicKeyPem, expectedProjectId) {
  let parsed;
  try {
    parsed = parseEntitlementInput(rawGrant);
  } catch (err) {
    return {
      ok: false,
      status: Number.isInteger(err?.status) ? err.status : 400,
      code: err?.code || 'INVALID_ENTITLEMENT_FORMAT',
      error: String(err?.message || 'Malformed entitlement grant.'),
    };
  }

  const { payload, signature } = parsed;

  if (payload.schema !== ENTITLEMENT_SCHEMA) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_SCHEMA',
      error: `Unsupported entitlement schema "${String(payload.schema || '')}".`,
    };
  }

  if (typeof payload.grantId !== 'string' || !payload.grantId.trim()) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_GRANT_ID',
      error: 'Entitlement payload is missing a valid grantId.',
    };
  }

  if (!VALID_GRANT_TYPES.has(payload.grantType)) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_GRANT_TYPE',
      error: `Invalid entitlement grantType "${String(payload.grantType || '')}".`,
    };
  }

  if (typeof payload.projectId !== 'string' || !payload.projectId.trim()) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_PROJECT_ID',
      error: 'Entitlement payload is missing a valid projectId.',
    };
  }

  if (!validateFeaturesStructure(payload.features)) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_FEATURES',
      error: 'Entitlement payload has an invalid features structure.',
    };
  }

  if (payload.tagMappings !== undefined) {
    const tmStruct = validateTagMappingsStructure(payload.tagMappings);
    if (!tmStruct.ok) {
      return {
        ok: false,
        status: 400,
        code: tmStruct.code || 'INVALID_TAG_MAPPINGS',
        error: tmStruct.error,
      };
    }
  }

  const normalizedExpected = typeof expectedProjectId === 'string' ? expectedProjectId.trim() : '';
  if (normalizedExpected && payload.projectId !== normalizedExpected) {
    return {
      ok: false,
      status: 403,
      code: 'PROJECT_MISMATCH',
      error: 'Entitlement key was issued for a different project.',
    };
  }

  const normalizedPub = normalizePem(publicKeyPem);
  if (!normalizedPub) {
    return {
      ok: false,
      status: 403,
      code: 'MISSING_PUBLIC_KEY',
      error: 'Entitlement verification public key is not configured.',
    };
  }

  let sigValid = false;
  try {
    if (CANONICAL_BASE64_RE.test(signature)) {
      const sigBytes = Buffer.from(signature, 'base64');
      if (sigBytes.length === 64) {
        const canonicalBytes = Buffer.from(canonicalizePayload(payload), 'utf8');
        sigValid = cryptoVerify(null, canonicalBytes, normalizedPub, sigBytes);
      }
    }
  } catch {
    sigValid = false;
  }

  if (!sigValid) {
    return {
      ok: false,
      status: 403,
      code: 'INVALID_SIGNATURE',
      error: 'Invalid Ed25519 entitlement signature.',
    };
  }

  if (payload.tagMappings !== undefined) {
    const tmEntitled = validateTagMappingsEntitled(payload.tagMappings, payload.features);
    if (!tmEntitled.ok) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_TAG_MAPPINGS',
        error: tmEntitled.error,
      };
    }
  }

  if (payload.expiresAt !== null && payload.expiresAt !== undefined) {
    const expMs = Date.parse(String(payload.expiresAt));
    if (!Number.isFinite(expMs)) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_EXPIRY',
        error: 'Entitlement key contains an invalid expiry timestamp.',
      };
    }
    if (Date.now() > expMs) {
      return {
        ok: false,
        status: 403,
        code: 'EXPIRED',
        error: 'Entitlement key has expired.',
      };
    }
  }

  return { ok: true, payload, signature };
}
