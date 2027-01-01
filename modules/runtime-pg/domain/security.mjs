/**
 * Pure cryptographic and security primitives for the
 * MERGE AI SCADA SYSTEM BUILDER Enterprise Runtime Database.
 *
 * Pure JS using ONLY `node:crypto` — zero external dependencies.
 */

import crypto from 'node:crypto';

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
const SCRYPT_SALT_BYTES = 16;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;

const AES_GCM_ALGO = 'aes-256-gcm';
const AES_GCM_IV_BYTES = 12;
const AES_GCM_KEY_BYTES = 32;
const CIPHERTEXT_PATTERN = /^v(\d+):([0-9a-f]{24}):([0-9a-f]{32}):([0-9a-f]*)$/;
const HEX_PATTERN = /^[0-9a-f]+$/i;

export const GENESIS_HASH = '0'.repeat(64);

const EVENT_HASH_FIELDS = Object.freeze([
  'action',
  'actor_name_snapshot',
  'actor_user_id',
  'after_json',
  'before_json',
  'category',
  'module_key',
  'project_id',
  'reason_code',
  'reason_text',
  'result',
  'target_id',
  'target_type',
  'ts_ms',
]);

let lastUuidMs = -1;
let lastUuidSeq = 0;

/**
 * Generates a time-ordered RFC 9562 UUIDv7 string with per-millisecond monotonicity.
 * @returns {string}
 */
export function generateUuidV7() {
  const rand = crypto.randomBytes(10);
  let now = Date.now();

  if (now > lastUuidMs) {
    lastUuidMs = now;
    // Use 11 random bits so at least 2048 monotonic increments remain in the same millisecond.
    lastUuidSeq = ((rand[0] & 0x07) << 8) | rand[1];
  } else {
    lastUuidSeq += 1;
    if (lastUuidSeq > 0x0fff) {
      lastUuidMs += 1;
      lastUuidSeq = ((rand[0] & 0x07) << 8) | rand[1];
    }
    now = lastUuidMs;
  }

  const bytes = Buffer.allocUnsafe(16);

  // 48-bit big-endian Unix timestamp in milliseconds
  bytes[0] = Math.floor(now / 0x10000000000) & 0xff;
  bytes[1] = Math.floor(now / 0x100000000) & 0xff;
  bytes[2] = (now >>> 24) & 0xff;
  bytes[3] = (now >>> 16) & 0xff;
  bytes[4] = (now >>> 8) & 0xff;
  bytes[5] = now & 0xff;

  // Version 7 (0b0111) + 12-bit monotonic sequence / rand_a
  bytes[6] = 0x70 | ((lastUuidSeq >>> 8) & 0x0f);
  bytes[7] = lastUuidSeq & 0xff;

  // Variant (0b10) + 62-bit rand_b
  bytes[8] = (rand[2] & 0x3f) | 0x80;
  bytes[9] = rand[3];
  bytes[10] = rand[4];
  bytes[11] = rand[5];
  bytes[12] = rand[6];
  bytes[13] = rand[7];
  bytes[14] = rand[8];
  bytes[15] = rand[9];

  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Computes lowercase SHA-256 hex digest of a string or binary buffer.
 * @param {string | Buffer | Uint8Array} data
 * @returns {string}
 */
export function sha256Hex(data) {
  if (typeof data !== 'string' && !Buffer.isBuffer(data) && !(data instanceof Uint8Array)) {
    throw new TypeError('sha256Hex expects a string, Buffer, or Uint8Array');
  }
  return crypto.createHash('sha256').update(data).digest('hex');
}

/**
 * Hashes a password with scrypt (N=16384, r=8, p=1, keylen=64, 16-byte random salt).
 * Format: `scrypt$16384$8$1$<saltHex>$<hashHex>`
 * @param {string} password
 * @returns {string}
 */
export function hashPassword(password) {
  if (typeof password !== 'string' || password.length === 0) {
    throw new TypeError('Password must be a non-empty string');
  }
  const saltBuf = crypto.randomBytes(SCRYPT_SALT_BYTES);
  const derivedBuf = crypto.scryptSync(password, saltBuf, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${saltBuf.toString('hex')}$${derivedBuf.toString('hex')}`;
}

/**
 * Verifies a password against a stored scrypt hash using constant-time comparison.
 * @param {string} password
 * @param {string} storedHash
 * @returns {boolean}
 */
export function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || typeof storedHash !== 'string') {
    return false;
  }

  const parts = storedHash.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') {
    return false;
  }

  const N = Number.parseInt(parts[1], 10);
  const r = Number.parseInt(parts[2], 10);
  const p = Number.parseInt(parts[3], 10);
  const saltHex = parts[4];
  const hashHex = parts[5];

  if (
    !Number.isInteger(N) ||
    !Number.isInteger(r) ||
    !Number.isInteger(p) ||
    N < 1024 ||
    N > 1048576 ||
    (N & (N - 1)) !== 0 ||
    r < 1 ||
    r > 32 ||
    p < 1 ||
    p > 16 ||
    saltHex.length === 0 ||
    saltHex.length % 2 !== 0 ||
    hashHex.length === 0 ||
    hashHex.length % 2 !== 0 ||
    !HEX_PATTERN.test(saltHex) ||
    !HEX_PATTERN.test(hashHex)
  ) {
    return false;
  }

  const saltBuf = Buffer.from(saltHex, 'hex');
  const expectedBuf = Buffer.from(hashHex, 'hex');

  try {
    const derivedBuf = crypto.scryptSync(password, saltBuf, expectedBuf.length, {
      N,
      r,
      p,
      maxmem: Math.max(SCRYPT_MAXMEM, 256 * N * r),
    });
    if (derivedBuf.length !== expectedBuf.length) {
      return false;
    }
    return crypto.timingSafeEqual(derivedBuf, expectedBuf);
  } catch {
    return false;
  }
}

/**
 * Hashes a raw session token using SHA-256 hex for safe database storage.
 * @param {string | Buffer | Uint8Array} rawToken
 * @returns {string}
 */
export function hashSessionToken(rawToken) {
  if (
    (typeof rawToken === 'string' && rawToken.length === 0) ||
    (typeof rawToken !== 'string' && !Buffer.isBuffer(rawToken) && !(rawToken instanceof Uint8Array))
  ) {
    throw new TypeError('Session token must be a non-empty string or Buffer');
  }
  return sha256Hex(rawToken);
}

/**
 * Derives a 32-byte AES-256 key Buffer from a secret string via SHA-256.
 * @param {string | Buffer | Uint8Array} secretStr
 * @returns {Buffer}
 */
export function deriveKeyFromSecret(secretStr) {
  if (
    (typeof secretStr === 'string' && secretStr.length === 0) ||
    (typeof secretStr !== 'string' && !Buffer.isBuffer(secretStr) && !(secretStr instanceof Uint8Array))
  ) {
    throw new TypeError('secretStr must be a non-empty string or Buffer');
  }
  return crypto.createHash('sha256').update(secretStr).digest();
}

function assertKeyBuffer32(keyBuf) {
  if (!Buffer.isBuffer(keyBuf) && !(keyBuf instanceof Uint8Array)) {
    throw new TypeError('Encryption key must be a 32-byte Buffer');
  }
  if (keyBuf.byteLength !== AES_GCM_KEY_BYTES) {
    throw new RangeError(`Encryption key must be exactly ${AES_GCM_KEY_BYTES} bytes`);
  }
  return Buffer.isBuffer(keyBuf) ? keyBuf : Buffer.from(keyBuf);
}

/**
 * Encrypts plaintext with AES-256-GCM using a 12-byte random IV and AAD-bound key version.
 * Output format: `v<ver>:<ivHex>:<tagHex>:<ctHex>`
 * @param {string} plaintext
 * @param {Buffer | Uint8Array} keyBuf32
 * @param {number} [keyVersion=1]
 * @returns {string}
 */
export function encryptSecret(plaintext, keyBuf32, keyVersion = 1) {
  if (typeof plaintext !== 'string') {
    throw new TypeError('plaintext must be a string');
  }
  if (!Number.isInteger(keyVersion) || keyVersion < 1) {
    throw new RangeError('keyVersion must be a positive integer');
  }
  const key = assertKeyBuffer32(keyBuf32);
  const iv = crypto.randomBytes(AES_GCM_IV_BYTES);
  const aad = Buffer.from(`v${keyVersion}`, 'utf8');

  const cipher = crypto.createCipheriv(AES_GCM_ALGO, key, iv);
  cipher.setAAD(aad);

  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `v${keyVersion}:${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

/**
 * Decrypts an AES-256-GCM ciphertext (`v<ver>:<ivHex>:<tagHex>:<ctHex>`)
 * verifying both auth tag and AAD-bound key version.
 * @param {string} ciphertext
 * @param {(version: number) => Buffer | Uint8Array} getKeyByVersion
 * @returns {string}
 */
export function decryptSecret(ciphertext, getKeyByVersion) {
  if (typeof ciphertext !== 'string') {
    throw new TypeError('ciphertext must be a string');
  }
  const match = CIPHERTEXT_PATTERN.exec(ciphertext);
  if (!match) {
    throw new Error('Malformed encrypted secret format');
  }

  const keyVersion = Number.parseInt(match[1], 10);
  const iv = Buffer.from(match[2], 'hex');
  const authTag = Buffer.from(match[3], 'hex');
  const ctBuf = Buffer.from(match[4], 'hex');

  const rawKey =
    typeof getKeyByVersion === 'function'
      ? getKeyByVersion(keyVersion)
      : getKeyByVersion instanceof Map
        ? getKeyByVersion.get(keyVersion)
        : Buffer.isBuffer(getKeyByVersion) || getKeyByVersion instanceof Uint8Array
          ? getKeyByVersion
          : getKeyByVersion?.[keyVersion];

  if (!rawKey) {
    throw new Error(`No decryption key available for keyVersion ${keyVersion}`);
  }
  const key = assertKeyBuffer32(rawKey);
  const aad = Buffer.from(`v${keyVersion}`, 'utf8');

  const decipher = crypto.createDecipheriv(AES_GCM_ALGO, key, iv);
  decipher.setAAD(aad);
  decipher.setAuthTag(authTag);

  const decrypted = Buffer.concat([decipher.update(ctBuf), decipher.final()]);
  return decrypted.toString('utf8');
}

/**
 * Produces deterministic canonical JSON with recursively sorted object keys.
 * @param {unknown} value
 * @returns {string}
 */
export function canonicalJson(value) {
  if (value === null || value === undefined) {
    return 'null';
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      return 'null';
    }
    return Object.is(value, -0) ? '0' : JSON.stringify(value);
  }
  if (typeof value === 'bigint') {
    return JSON.stringify(value.toString());
  }
  if (typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (value instanceof Date) {
    return JSON.stringify(value.toISOString());
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : canonicalJson(item))).join(',')}]`;
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort();
    const entries = keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`);
    return `{${entries.join(',')}}`;
  }
  return 'null';
}

function normalizeTsMs(tsMs) {
  if (tsMs === undefined || tsMs === null) {
    return null;
  }
  if (typeof tsMs === 'bigint') {
    const num = Number(tsMs);
    return Number.isSafeInteger(num) ? num : tsMs.toString();
  }
  if (typeof tsMs === 'string' && /^-?\d+$/.test(tsMs)) {
    const num = Number(tsMs);
    return Number.isSafeInteger(num) ? num : tsMs;
  }
  return tsMs;
}

/**
 * Computes the deterministic SHA-256 tamper-evident hash for an audit event row.
 * @param {string} prevHash
 * @param {Record<string, unknown>} row
 * @returns {string}
 */
export function computeEventRowHash(prevHash, row) {
  if (typeof prevHash !== 'string' || prevHash.length === 0) {
    throw new TypeError('prevHash must be a non-empty string');
  }
  if (!row || typeof row !== 'object') {
    throw new TypeError('row must be a non-null object');
  }

  const canonicalRow = {};
  for (const field of EVENT_HASH_FIELDS) {
    if (field === 'ts_ms') {
      canonicalRow[field] = normalizeTsMs(row[field]);
    } else {
      canonicalRow[field] = row[field] === undefined ? null : row[field];
    }
  }

  const preimage = `${prevHash}:${canonicalJson(canonicalRow)}`;
  return sha256Hex(preimage);
}

/**
 * Verifies an ordered sequence of event rows against a hash chain starting at `expectedGenesis`.
 * @param {Array<Record<string, unknown>>} rows
 * @param {string} [expectedGenesis=GENESIS_HASH]
 * @returns {{ valid: boolean, checkedCount: number, brokenIndex: number, brokenId: unknown, reason: string | null }}
 */
export function verifyEventHashChain(rows, expectedGenesis = GENESIS_HASH) {
  if (!Array.isArray(rows)) {
    throw new TypeError('rows must be an array');
  }

  let prevHash = expectedGenesis;

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const rowId = row && typeof row === 'object' ? (row.id ?? null) : null;

    if (!row || typeof row !== 'object') {
      return {
        valid: false,
        checkedCount: i,
        brokenIndex: i,
        brokenId: null,
        reason: 'INVALID_ROW_OBJECT',
      };
    }

    if (row.prev_hash !== undefined && row.prev_hash !== prevHash) {
      return {
        valid: false,
        checkedCount: i,
        brokenIndex: i,
        brokenId: rowId,
        reason: 'PREV_HASH_MISMATCH',
      };
    }

    if (typeof row.row_hash !== 'string' || row.row_hash.length === 0) {
      return {
        valid: false,
        checkedCount: i,
        brokenIndex: i,
        brokenId: rowId,
        reason: 'MISSING_ROW_HASH',
      };
    }

    const expectedHash = computeEventRowHash(prevHash, row);
    if (row.row_hash !== expectedHash) {
      return {
        valid: false,
        checkedCount: i,
        brokenIndex: i,
        brokenId: rowId,
        reason: 'ROW_HASH_MISMATCH',
      };
    }

    prevHash = expectedHash;
  }

  return {
    valid: true,
    checkedCount: rows.length,
    brokenIndex: -1,
    brokenId: null,
    reason: null,
  };
}

/**
 * Verifies an Ed25519-signed license/entitlement grant object against a PEM public key.
 * @param {Record<string, unknown>} grant
 * @param {string | Buffer | crypto.KeyObject} publicKeyPem
 * @returns {boolean}
 */
export function verifyEd25519Grant(grant, publicKeyPem) {
  if (!grant || typeof grant !== 'object' || Array.isArray(grant) || !publicKeyPem) {
    return false;
  }

  const sig = typeof grant.signature === 'string'
    ? grant.signature
    : typeof grant.sig === 'string'
      ? grant.sig
      : null;

  if (!sig || sig.length === 0) {
    return false;
  }

  const payload = {};
  for (const key of Object.keys(grant)) {
    if (key === 'signature' || key === 'sig') {
      continue;
    }
    payload[key] = grant[key];
  }

  const canonicalPayload = canonicalJson(payload);

  try {
    return crypto.verify(
      null,
      Buffer.from(canonicalPayload, 'utf8'),
      publicKeyPem,
      Buffer.from(sig, 'base64')
    );
  } catch {
    return false;
  }
}
