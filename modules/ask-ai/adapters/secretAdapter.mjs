// Installation-local AES-256-GCM Secret Adapter implementing SecretPort.
// Supports RUNTIME_ENCRYPTION_MASTER_KEY env var OR an installation-local 32-byte key file
// (`data/private/ngx-ai.key`, mode 0o600) that is never packaged by runtime exporters.

import crypto from 'node:crypto';
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { AskAiError } from '../domain/errors.mjs';

const AES_ALGO = 'aes-256-gcm';
const IV_BYTES = 12;
const KEY_BYTES = 32;
const CIPHERTEXT_RE = /^v(\d+):([0-9a-f]{24}):([0-9a-f]{32}):([0-9a-f]*)$/;

function deriveMasterKey(secret) {
  if (Buffer.isBuffer(secret) && secret.byteLength === KEY_BYTES) {
    return Buffer.from(secret);
  }
  return crypto.createHash('sha256').update(String(secret), 'utf8').digest();
}

/**
 * Create an installation-local SecretPort adapter.
 *
 * @param {{
 *   privateDir?: string,
 *   masterKey?: string | Buffer | null,
 *   keyFileName?: string,
 * }} [options]
 */
export function createSecretAdapter({
  privateDir = path.join(process.cwd(), 'data', 'private'),
  masterKey = process.env.RUNTIME_ENCRYPTION_MASTER_KEY || null,
  keyFileName = 'ngx-ai.key',
} = {}) {
  const keyFilePath = path.join(path.resolve(privateDir), keyFileName);
  /** @type {Buffer | null} */
  let cachedKey = null;

  function ensureKeyBuffer() {
    if (cachedKey) return cachedKey;

    if (masterKey && (Buffer.isBuffer(masterKey) || String(masterKey).trim().length > 0)) {
      cachedKey = deriveMasterKey(masterKey);
      return cachedKey;
    }

    try {
      mkdirSync(path.dirname(keyFilePath), { recursive: true });
      try {
        writeFileSync(keyFilePath, crypto.randomBytes(KEY_BYTES), {
          flag: 'wx',
          mode: 0o600,
        });
      } catch (err) {
        if (err?.code !== 'EEXIST') throw err;
      }
      const key = readFileSync(keyFilePath);
      if (!Buffer.isBuffer(key) || key.byteLength !== KEY_BYTES) {
        throw new Error('invalid_key_length');
      }
      cachedKey = key;
      return cachedKey;
    } catch {
      throw new AskAiError(
        'SECRET_STORAGE',
        'Cannot access the installation secret key. Check the runtime private-data directory permissions.',
        503,
      );
    }
  }

  /**
   * Synchronously return the 32-byte encryption key Buffer for keyVersion.
   * Compatible with `createNgxAiRepo(..., { getEncryptionKey })`.
   *
   * @param {number} [keyVersion=1]
   * @returns {Buffer}
   */
  function getEncryptionKey(keyVersion = 1) {
    if (!Number.isInteger(Number(keyVersion)) || Number(keyVersion) < 1) {
      throw new AskAiError('SECRET_STORAGE', 'Invalid encryption key version.', 500);
    }
    return ensureKeyBuffer();
  }

  /**
   * Encrypt plaintext into AAD-bound AES-256-GCM format `v<ver>:<ivHex>:<tagHex>:<ctHex>`.
   *
   * @param {string} plaintext
   * @param {number} [keyVersion=1]
   * @returns {string}
   */
  function seal(plaintext, keyVersion = 1) {
    if (typeof plaintext !== 'string' || plaintext.length === 0) {
      throw new AskAiError('INVALID_INPUT', 'Secret plaintext must be a non-empty string.', 400);
    }
    const ver = Number(keyVersion);
    const key = getEncryptionKey(ver);
    const iv = crypto.randomBytes(IV_BYTES);
    const aad = Buffer.from(`v${ver}`, 'utf8');

    const cipher = crypto.createCipheriv(AES_ALGO, key, iv);
    cipher.setAAD(aad);
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();

    return `v${ver}:${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
  }

  /**
   * Decrypt AAD-bound AES-256-GCM ciphertext.
   *
   * @param {string} ciphertext
   * @returns {string}
   */
  function open(ciphertext) {
    if (typeof ciphertext !== 'string') {
      throw new AskAiError(
        'SECRET_UNAVAILABLE',
        'Saved API key cannot be decrypted on this installation. Save the API key again.',
        503,
      );
    }
    const match = CIPHERTEXT_RE.exec(ciphertext);
    if (!match) {
      throw new AskAiError(
        'SECRET_UNAVAILABLE',
        'Saved API key format is invalid. Save the API key again.',
        503,
      );
    }

    try {
      const ver = Number.parseInt(match[1], 10);
      const iv = Buffer.from(match[2], 'hex');
      const authTag = Buffer.from(match[3], 'hex');
      const body = Buffer.from(match[4], 'hex');
      const key = getEncryptionKey(ver);
      const aad = Buffer.from(`v${ver}`, 'utf8');

      const decipher = crypto.createDecipheriv(AES_ALGO, key, iv);
      decipher.setAAD(aad);
      decipher.setAuthTag(authTag);
      return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
    } catch (err) {
      if (err instanceof AskAiError) throw err;
      throw new AskAiError(
        'SECRET_UNAVAILABLE',
        'Saved API key cannot be decrypted on this installation. Save the API key again.',
        503,
      );
    }
  }

  /**
   * Remove installation-local key file (for factory handover reset) and wipe in-memory buffer.
   *
   * @returns {Promise<boolean>}
   */
  async function clear() {
    if (cachedKey) {
      try {
        cachedKey.fill(0);
      } catch {
        // Ignore wipe failure
      }
      cachedKey = null;
    }
    try {
      unlinkSync(keyFilePath);
      return true;
    } catch (err) {
      if (err?.code === 'ENOENT') return false;
      throw new AskAiError(
        'SECRET_STORAGE',
        'Cannot remove the installation secret key. Check the runtime private-data directory.',
        503,
      );
    }
  }

  return {
    keyFilePath,
    getEncryptionKey,
    seal,
    open,
    clear,
  };
}
