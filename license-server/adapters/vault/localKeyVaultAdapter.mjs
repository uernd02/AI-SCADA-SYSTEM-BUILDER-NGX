// Isolated AES-256-GCM Encrypted Hybrid PQC Key Vault Adapter.
// - Memory-hard scrypt KEK derivation (N=32768, r=8, p=1)
// - Strict 16-byte GCM authTag, 12-byte IV, 32-byte salt, AAD binds schema+salt+iv
// - Zeroizes KEK and plaintext key buffers in `finally`
// - Atomic disk writes (tmp file mode 0o600 + renameSync) in 0o700 directory
// - Rejects placeholder/low-entropy master secrets.

import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
  scryptSync,
} from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import {
  generateHybridPqcKeyBundle,
  openHybridKemEnvelope,
  signHybridPayload,
} from '../../domain/pqcCrypto.mjs';

const VAULT_FILE_SCHEMA = 'ngx.pqc.keyvault.v2';
const SCRYPT_PARAMS = Object.freeze({ N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
const STRICT_BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function assertStrongMasterSecret(secret) {
  if (typeof secret !== 'string' || secret.length < 32) {
    throw new Error('License Key Vault requires masterSecret of at least 32 characters.');
  }
  if (/change_me|example|default|password|secret123/i.test(secret)) {
    throw new Error('License Key Vault refuses placeholder or weak masterSecret.');
  }
}

function decodeStrict(b64, expectedLen, field) {
  if (typeof b64 !== 'string' || !STRICT_BASE64_RE.test(b64)) {
    throw new Error(`Vault ${field} is not valid Base64.`);
  }
  const buf = Buffer.from(b64, 'base64');
  if (buf.toString('base64') !== b64) {
    throw new Error(`Vault ${field} has non-canonical Base64 encoding.`);
  }
  if (expectedLen !== null && buf.length !== expectedLen) {
    throw new Error(`Vault ${field} must be ${expectedLen} bytes.`);
  }
  return buf;
}

function deriveKekScrypt(masterPassphrase, salt) {
  return scryptSync(
    Buffer.from(String(masterPassphrase), 'utf8'),
    salt,
    32,
    SCRYPT_PARAMS
  );
}

function deriveSubPepper(masterPassphrase, label) {
  return Buffer.from(
    hkdfSync(
      'sha3-256',
      Buffer.from(String(masterPassphrase), 'utf8'),
      Buffer.from('NGX-SCADA-PEPPER-SALT-V2', 'utf8'),
      Buffer.from(label, 'utf8'),
      32
    )
  );
}

function encryptVaultPayload(obj, masterPassphrase) {
  const salt = randomBytes(32);
  const iv = randomBytes(12);
  const saltB64 = salt.toString('base64');
  const ivB64 = iv.toString('base64');
  const kek = deriveKekScrypt(masterPassphrase, salt);
  let pt = null;
  try {
    const aad = Buffer.from(`${VAULT_FILE_SCHEMA}|scrypt|${saltB64}|${ivB64}`, 'utf8');
    const cipher = createCipheriv('aes-256-gcm', kek, iv, { authTagLength: 16 });
    cipher.setAAD(aad);
    pt = Buffer.from(JSON.stringify(obj), 'utf8');
    const ct = Buffer.concat([cipher.update(pt), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
      schema: VAULT_FILE_SCHEMA,
      kdf: 'scrypt',
      saltB64,
      ivB64,
      tagB64: tag.toString('base64'),
      ciphertextB64: ct.toString('base64'),
    };
  } finally {
    kek.fill(0);
    if (pt) pt.fill(0);
  }
}

function decryptVaultPayload(envelope, masterPassphrase) {
  if (!envelope || typeof envelope !== 'object' || envelope.schema !== VAULT_FILE_SCHEMA) {
    throw new Error('Corrupted or unsupported key vault file format.');
  }
  const salt = decodeStrict(envelope.saltB64, 32, 'saltB64');
  const iv = decodeStrict(envelope.ivB64, 12, 'ivB64');
  const tag = decodeStrict(envelope.tagB64, 16, 'tagB64');
  const ct = decodeStrict(envelope.ciphertextB64, null, 'ciphertextB64');
  const kek = deriveKekScrypt(masterPassphrase, salt);
  let pt = null;
  try {
    const aad = Buffer.from(`${VAULT_FILE_SCHEMA}|scrypt|${envelope.saltB64}|${envelope.ivB64}`, 'utf8');
    const decipher = createDecipheriv('aes-256-gcm', kek, iv, { authTagLength: 16 });
    decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    pt = Buffer.concat([decipher.update(ct), decipher.final()]);
    return JSON.parse(pt.toString('utf8'));
  } finally {
    kek.fill(0);
    if (pt) pt.fill(0);
  }
}

export function createLocalKeyVaultAdapter({
  vaultPath = null,
  masterSecret,
  keyHashingPepper = null,
  hwFingerprintPepper = null,
} = {}) {
  assertStrongMasterSecret(masterSecret);

  const resolvedKeyPepper = keyHashingPepper
    ? Buffer.from(keyHashingPepper, 'utf8')
    : deriveSubPepper(masterSecret, 'license-pin-pepper');
  const resolvedHwPepper = hwFingerprintPepper
    ? Buffer.from(hwFingerprintPepper, 'utf8')
    : deriveSubPepper(masterSecret, 'hw-fingerprint-pepper');

  /** @type {{ activeKeyId: string | null, keys: Record<string, { publicBundle: any, privateBundle: any }> }} */
  let state = { activeKeyId: null, keys: {} };

  function loadFromDiskIfExists() {
    if (!vaultPath || !existsSync(vaultPath)) return;
    const raw = JSON.parse(readFileSync(vaultPath, 'utf8'));
    state = decryptVaultPayload(raw, masterSecret);
  }

  function saveToDisk() {
    if (!vaultPath) return;
    const resolvedPath = path.resolve(vaultPath);
    const dir = path.dirname(resolvedPath);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const encrypted = encryptVaultPayload(state, masterSecret);
    const tmpPath = `${resolvedPath}.${randomBytes(6).toString('hex')}.tmp`;
    writeFileSync(tmpPath, JSON.stringify(encrypted, null, 2), { encoding: 'utf8', mode: 0o600 });
    try {
      chmodSync(tmpPath, 0o600);
    } catch {
      // Ignore on Windows
    }
    renameSync(tmpPath, resolvedPath);
  }

  loadFromDiskIfExists();

  async function ensureActiveKeyBundle() {
    if (state.activeKeyId && state.keys[state.activeKeyId]) {
      return state.keys[state.activeKeyId].publicBundle;
    }
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const keyId = `ngx_pqc_${stamp}_${randomBytes(4).toString('hex')}`;
    const generated = generateHybridPqcKeyBundle(keyId);
    state.keys[keyId] = generated;
    state.activeKeyId = keyId;
    saveToDisk();
    return generated.publicBundle;
  }

  async function getActiveKeyPublicBundle() {
    if (!state.activeKeyId || !state.keys[state.activeKeyId]) {
      return ensureActiveKeyBundle();
    }
    return state.keys[state.activeKeyId].publicBundle;
  }

  async function getPublicBundleByKeyId(keyId) {
    return state.keys[keyId]?.publicBundle || null;
  }

  async function listPublicBundles() {
    return Object.values(state.keys).map((entry) => entry.publicBundle);
  }

  async function signPayload(domainSeparator, payload, keyId = null) {
    const resolvedId = keyId || state.activeKeyId;
    if (!resolvedId || !state.keys[resolvedId]) {
      throw new Error('No active Hybrid PQC signing key found in vault.');
    }
    return signHybridPayload(domainSeparator, payload, state.keys[resolvedId].privateBundle);
  }

  async function openEnvelope(envelope, keyId = null) {
    const resolvedId = keyId || state.activeKeyId;
    if (!resolvedId || !state.keys[resolvedId]) {
      throw new Error('No active Hybrid PQC KEM key found in vault.');
    }
    return openHybridKemEnvelope(envelope, state.keys[resolvedId].privateBundle);
  }

  function getKeyHashingPepper() {
    return resolvedKeyPepper;
  }

  function getHardwareFingerprintPepper() {
    return resolvedHwPepper;
  }

  return Object.freeze({
    ensureActiveKeyBundle,
    getActiveKeyPublicBundle,
    getPublicBundleByKeyId,
    listPublicBundles,
    signPayload,
    openEnvelope,
    getKeyHashingPepper,
    getHardwareFingerprintPepper,
  });
}
