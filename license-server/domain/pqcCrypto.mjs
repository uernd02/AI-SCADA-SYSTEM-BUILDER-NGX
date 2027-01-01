// Hybrid Post-Quantum Cryptography Domain for MERGE AI SCADA Licensing.
// ZERO external dependencies — uses native Node.js 24 / OpenSSL 3.5.4 NIST FIPS PQC primitives:
//   - Signatures (Triple-Hybrid AND): Ed25519 + ML-DSA-65 (FIPS 204) + SLH-DSA-SHA2-128s (FIPS 205)
//   - KEM Envelope (Hybrid):          X25519 + ML-KEM-768 (FIPS 203) + Crypto-Agile HQC Slot
//                                     combined via HKDF-SHA3-256 -> AES-256-GCM (strict 16-byte tag!)
//   - Human PINs:                     Crockford Base32 120-bit keys + CRC-16 checksum + HMAC-SHA256 hash

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  decapsulate,
  diffieHellman,
  encapsulate,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  sign as cryptoSign,
  timingSafeEqual,
  verify as cryptoVerify,
} from 'node:crypto';

import {
  DEFAULT_KEM_ALGORITHMS,
  DOMAIN_SEPARATORS,
  OPAQUE_ENVELOPE_SCHEMA,
  PQC_SUITE_NAME,
  SIG_ALGORITHMS,
} from './constants.mjs';
import { badRequest } from './errors.mjs';

const STRICT_BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const STRICT_BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const STRICT_CHECKSUM_HEX_RE = /^[0-9A-F]{12}$/;

function decodeStrictBase64(value, expectedByteLen = null, fieldName = 'base64') {
  if (typeof value !== 'string' || !value || !STRICT_BASE64_RE.test(value)) {
    throw badRequest('INVALID_BASE64', `${fieldName} is not canonical Base64.`);
  }
  const buf = Buffer.from(value, 'base64');
  // Reject non-canonical trailing padding bits (malleability defense)
  if (buf.toString('base64') !== value) {
    throw badRequest('NON_CANONICAL_BASE64', `${fieldName} contains non-canonical Base64 padding.`);
  }
  if (expectedByteLen !== null && buf.length !== expectedByteLen) {
    throw badRequest(
      'INVALID_FIELD_LENGTH',
      `${fieldName} must be exactly ${expectedByteLen} bytes (got ${buf.length}).`
    );
  }
  return buf;
}

// ============================================================================
// 1. Deterministic Canonical JSON Serialization (RFC 8785 safe subset)
// ============================================================================
export function canonicalizeJson(value, seen = new Set()) {
  if (value === undefined || typeof value === 'function' || typeof value === 'symbol') {
    throw badRequest('INVALID_CANONICAL_VALUE', 'Cannot canonically serialize undefined/function/symbol.');
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw badRequest('INVALID_CANONICAL_NUMBER', 'Cannot canonically serialize NaN or Infinity.');
  }
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (seen.has(value)) {
    throw badRequest('CIRCULAR_JSON', 'Cannot canonically serialize circular object.');
  }
  if (typeof value.toJSON === 'function') {
    const converted = value.toJSON();
    return canonicalizeJson(converted, seen);
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const parts = value.map((item) => {
        if (item === undefined || typeof item === 'function' || typeof item === 'symbol') {
          return 'null';
        }
        return canonicalizeJson(item, seen);
      });
      return `[${parts.join(',')}]`;
    }
    const keys = Object.keys(value).sort();
    const entries = [];
    for (const key of keys) {
      let v = value[key];
      if (v && typeof v === 'object' && typeof v.toJSON === 'function') {
        v = v.toJSON();
      }
      if (v === undefined || typeof v === 'function' || typeof v === 'symbol') continue;
      entries.push(`${JSON.stringify(key)}:${canonicalizeJson(v, seen)}`);
    }
    return `{${entries.join(',')}}`;
  } finally {
    seen.delete(value);
  }
}

export function sha3_256Hex(input) {
  return createHash('sha3-256').update(input).digest('hex');
}

// ============================================================================
// 2. Human-Friendly Crockford Base32 License & Tag Unlock PINs + Checksum
// ============================================================================
const CROCKFORD_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CROCKFORD_MAP = new Map(CROCKFORD_ALPHABET.split('').map((ch, idx) => [ch, idx]));

function encodeCrockfordBase32(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += CROCKFORD_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += CROCKFORD_ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
}

function crc16Ccitt(str) {
  let crc = 0xffff;
  for (let i = 0; i < str.length; i += 1) {
    crc ^= str.charCodeAt(i) << 8;
    for (let b = 0; b < 8; b += 1) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

function encodeCheckChars(body) {
  const crc = crc16Ccitt(body);
  const c0 = CROCKFORD_ALPHABET[(crc >>> 11) & 31];
  const c1 = CROCKFORD_ALPHABET[(crc >>> 6) & 31];
  const c2 = CROCKFORD_ALPHABET[(crc >>> 1) & 31];
  const c3 = CROCKFORD_ALPHABET[((crc & 1) << 4) | ((crc >>> 12) & 0x0f)];
  return `${c0}${c1}${c2}${c3}`;
}

export function generateFormattedPinKey(kindPrefix = 'NGX-LIC') {
  const raw = randomBytes(15); // 120 bits -> 24 Base32 chars (6 groups of 4)
  const body = encodeCrockfordBase32(raw);
  const check = encodeCheckChars(`${kindPrefix}:${body}`);
  const full = `${body}${check}`;
  const groups = full.match(/.{1,4}/g) || [full];
  const rawKey = `${kindPrefix}-${groups.join('-')}`;
  const keyPrefix = `${kindPrefix}-${groups[0]}-${groups[1]}`;
  return { rawKey, keyPrefix };
}

export function normalizePinKey(rawKey) {
  if (typeof rawKey !== 'string') return '';
  return rawKey.trim().toUpperCase().replace(/\s+/g, '');
}

export function validateFormattedPinKey(rawKey, expectedKindPrefix) {
  const norm = normalizePinKey(rawKey);
  const expectedPrefixWithDash = `${expectedKindPrefix}-`;
  if (!norm.startsWith(expectedPrefixWithDash)) {
    return { ok: false, normalized: norm, reason: `Key must start with "${expectedPrefixWithDash}".` };
  }
  const rest = norm
    .slice(expectedPrefixWithDash.length)
    .replace(/-/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  if (rest.length !== 28) {
    return { ok: false, normalized: norm, reason: 'Invalid key length.' };
  }
  for (const ch of rest) {
    if (!CROCKFORD_MAP.has(ch)) {
      return { ok: false, normalized: norm, reason: 'Key contains invalid characters.' };
    }
  }
  const body = rest.slice(0, 24);
  const providedCheck = rest.slice(24);
  const expectedCheck = encodeCheckChars(`${expectedKindPrefix}:${body}`);
  const pBuf = Buffer.from(providedCheck, 'utf8');
  const eBuf = Buffer.from(expectedCheck, 'utf8');
  if (pBuf.length !== eBuf.length || !timingSafeEqual(pBuf, eBuf)) {
    return { ok: false, normalized: norm, reason: 'Key checksum verification failed.' };
  }
  const groups = rest.match(/.{1,4}/g);
  return {
    ok: true,
    normalized: `${expectedKindPrefix}-${groups.join('-')}`,
    keyPrefix: `${expectedKindPrefix}-${groups[0]}-${groups[1]}`,
  };
}

export function hashPinKey(normalizedKey, pepper) {
  if (!pepper) throw new Error('Key hashing pepper is required.');
  return createHmac('sha256', pepper)
    .update(DOMAIN_SEPARATORS.KEY_PIN_HMAC)
    .update(normalizedKey)
    .digest('hex');
}

// ============================================================================
// 3. Hybrid PQC Keypair Generation (Ed25519 + ML-DSA-65 + SLH-DSA + X25519 + ML-KEM-768)
// ============================================================================
function normalizePem(pem) {
  return typeof pem === 'string' ? pem.replace(/\r\n/g, '\n').trim() : '';
}

export function computeHybridKeyBundleFingerprint(publicBundle) {
  const canonical = canonicalizeJson({
    ed25519: normalizePem(publicBundle.ed25519PublicPem),
    mlDsa65: normalizePem(publicBundle.mlDsa65PublicPem),
    slhDsa: normalizePem(publicBundle.slhDsaPublicPem),
    x25519: normalizePem(publicBundle.x25519PublicPem),
    mlKem768: normalizePem(publicBundle.mlKemPublicPem),
    hqc: publicBundle.hqcPublicB64 || null,
  });
  return sha3_256Hex(canonical).slice(0, 32);
}

export function generateHybridPqcKeyBundle(keyId) {
  const ed = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const mldsa = generateKeyPairSync('ml-dsa-65', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const slhdsa = generateKeyPairSync('slh-dsa-sha2-128s', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const x25519 = generateKeyPairSync('x25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const mlkem = generateKeyPairSync('ml-kem-768', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  const publicBundle = {
    keyId,
    suiteName: PQC_SUITE_NAME,
    sigAlgorithms: [...SIG_ALGORITHMS],
    kemAlgorithms: [...DEFAULT_KEM_ALGORITHMS],
    ed25519PublicPem: normalizePem(ed.publicKey),
    mlDsa65PublicPem: normalizePem(mldsa.publicKey),
    slhDsaPublicPem: normalizePem(slhdsa.publicKey),
    x25519PublicPem: normalizePem(x25519.publicKey),
    mlKemPublicPem: normalizePem(mlkem.publicKey),
    hqcPublicB64: null,
  };
  publicBundle.publicFingerprint = computeHybridKeyBundleFingerprint(publicBundle);

  const privateBundle = {
    keyId,
    ed25519PrivatePem: normalizePem(ed.privateKey),
    mlDsa65PrivatePem: normalizePem(mldsa.privateKey),
    slhDsaPrivatePem: normalizePem(slhdsa.privateKey),
    x25519PrivatePem: normalizePem(x25519.privateKey),
    mlKemPrivatePem: normalizePem(mlkem.privateKey),
    hqcPrivateB64: null,
  };

  return { publicBundle, privateBundle };
}

// ============================================================================
// 4. Triple-Hybrid Signing & Strict AND Verification (Ed25519 + ML-DSA-65 + SLH-DSA)
// ============================================================================
function buildDomainSeparatedMessage(domainSeparator, payload) {
  if (typeof domainSeparator !== 'string' || !domainSeparator) {
    throw new Error('domainSeparator is required for signing/verification.');
  }
  const canonical = canonicalizeJson(payload);
  return Buffer.concat([
    Buffer.from(domainSeparator, 'utf8'),
    Buffer.from(canonical, 'utf8'),
  ]);
}

export function signHybridPayload(domainSeparator, payload, privateBundle) {
  const message = buildDomainSeparatedMessage(domainSeparator, payload);
  const ed25519Sig = cryptoSign(null, message, privateBundle.ed25519PrivatePem).toString('base64');
  const mlDsa65Sig = cryptoSign(null, message, privateBundle.mlDsa65PrivatePem).toString('base64');
  const slhDsaSig = cryptoSign(null, message, privateBundle.slhDsaPrivatePem).toString('base64');

  return {
    suite: PQC_SUITE_NAME,
    keyId: privateBundle.keyId,
    ed25519: ed25519Sig,
    mlDsa65: mlDsa65Sig,
    slhDsaSha2_128s: slhDsaSig,
  };
}

/**
 * Verify ALL THREE cryptographic signatures (Ed25519 AND ML-DSA-65 AND SLH-DSA-SHA2-128s),
 * strict canonical Base64 encoding, suite match, and signingKeyId binding.
 */
export function verifyHybridPayload(domainSeparator, payload, signatures, publicBundle) {
  const checks = { ed25519: false, mlDsa65: false, slhDsaSha2_128s: false };
  if (!signatures || typeof signatures !== 'object' || !publicBundle || typeof publicBundle !== 'object') {
    return { ok: false, checks, error: 'Missing signatures or public key bundle.' };
  }
  if (signatures.suite !== PQC_SUITE_NAME) {
    return { ok: false, checks, error: `Unsupported PQC signature suite "${String(signatures.suite || '')}".` };
  }
  if (publicBundle.keyId && signatures.keyId !== publicBundle.keyId) {
    return { ok: false, checks, error: 'Signature keyId does not match verification public key bundle.' };
  }
  if (payload && typeof payload === 'object' && payload.signingKeyId && publicBundle.keyId && payload.signingKeyId !== publicBundle.keyId) {
    return { ok: false, checks, error: 'Payload signingKeyId does not match verification public key bundle.' };
  }

  let message;
  try {
    message = buildDomainSeparatedMessage(domainSeparator, payload);
  } catch (err) {
    return { ok: false, checks, error: err?.message || 'Payload canonicalization failed.' };
  }

  try {
    if (publicBundle.ed25519PublicPem) {
      const sigBytes = decodeStrictBase64(signatures.ed25519, 64, 'signatures.ed25519');
      checks.ed25519 = cryptoVerify(null, message, publicBundle.ed25519PublicPem, sigBytes);
    }
  } catch {
    checks.ed25519 = false;
  }

  try {
    if (publicBundle.mlDsa65PublicPem) {
      const sigBytes = decodeStrictBase64(signatures.mlDsa65, 3309, 'signatures.mlDsa65');
      checks.mlDsa65 = cryptoVerify(null, message, publicBundle.mlDsa65PublicPem, sigBytes);
    }
  } catch {
    checks.mlDsa65 = false;
  }

  try {
    if (publicBundle.slhDsaPublicPem) {
      const sigBytes = decodeStrictBase64(signatures.slhDsaSha2_128s, 7856, 'signatures.slhDsaSha2_128s');
      checks.slhDsaSha2_128s = cryptoVerify(null, message, publicBundle.slhDsaPublicPem, sigBytes);
    }
  } catch {
    checks.slhDsaSha2_128s = false;
  }

  const ok = checks.ed25519 && checks.mlDsa65 && checks.slhDsaSha2_128s;
  return {
    ok,
    checks,
    error: ok ? null : 'Hybrid PQC signature verification failed (all 3 algorithms must verify).',
  };
}

// ============================================================================
// 5. Crypto-Agile Hybrid KEM Opaque Envelope (X25519 + ML-KEM-768 + Optional HQC)
// ============================================================================
/** @type {Map<string, { encapsulate: (pubB64: string) => { ciphertextB64: string, sharedSecret: Buffer }, decapsulate: (privB64: string, ctB64: string) => Buffer }>} */
const externalKemProviders = new Map();

export function registerKemProvider(algorithmName, provider) {
  if (
    typeof algorithmName !== 'string' ||
    !algorithmName.trim() ||
    !provider ||
    typeof provider.encapsulate !== 'function' ||
    typeof provider.decapsulate !== 'function'
  ) {
    throw new Error('Invalid KEM provider registration.');
  }
  externalKemProviders.set(algorithmName.trim().toLowerCase(), provider);
}

export function listRegisteredExternalKemProviders() {
  return [...externalKemProviders.keys()].sort();
}

/**
 * Validate recipient KEM public keys BEFORE entering any database transaction.
 */
export function validateRecipientKemPublicKeys(recipientPublicKeys) {
  if (!recipientPublicKeys || typeof recipientPublicKeys !== 'object' || Array.isArray(recipientPublicKeys)) {
    throw badRequest('INVALID_KEM_PUBLIC_KEY', 'clientKemPublicKeys must be a JSON object.');
  }
  if (typeof recipientPublicKeys.x25519PublicPem !== 'string' || typeof recipientPublicKeys.mlKemPublicPem !== 'string') {
    throw badRequest('MISSING_KEM_PUBLIC_KEY', 'Recipient X25519 and ML-KEM-768 PEM public keys are required.');
  }
  let x25519Key;
  let mlKemKey;
  try {
    x25519Key = createPublicKey(recipientPublicKeys.x25519PublicPem);
    mlKemKey = createPublicKey(recipientPublicKeys.mlKemPublicPem);
  } catch {
    throw badRequest('INVALID_KEM_PUBLIC_KEY', 'Malformed X25519 or ML-KEM-768 PEM public key.');
  }
  if (x25519Key.asymmetricKeyType !== 'x25519') {
    throw badRequest('INVALID_KEM_KEY_TYPE', `Expected x25519 public key, got "${x25519Key.asymmetricKeyType}".`);
  }
  if (mlKemKey.asymmetricKeyType !== 'ml-kem-768') {
    throw badRequest('INVALID_KEM_KEY_TYPE', `Expected ml-kem-768 public key, got "${mlKemKey.asymmetricKeyType}".`);
  }
  return { x25519Key, mlKemKey };
}

export function sealHybridKemEnvelope(plaintextObj, recipientPublicKeys, contextLabel = 'ngx-envelope') {
  const { x25519Key, mlKemKey } = validateRecipientKemPublicKeys(recipientPublicKeys);

  let x25519Shared = null;
  let mlKemShared = null;
  let hqcShared = null;
  let ikm = null;
  let aesKey = null;

  try {
    const ephX25519 = generateKeyPairSync('x25519');
    x25519Shared = diffieHellman({
      privateKey: ephX25519.privateKey,
      publicKey: x25519Key,
    });
    const ephX25519PubPem = ephX25519.publicKey.export({ type: 'spki', format: 'pem' }).toString();

    const mlKemResult = encapsulate(mlKemKey);
    mlKemShared = mlKemResult.sharedKey;

    const kemAlgs = ['x25519', 'ml-kem-768'];
    const ikmParts = [x25519Shared, mlKemShared];
    let hqcCiphertextB64 = null;

    if (recipientPublicKeys.hqcPublicB64 && externalKemProviders.has('hqc-192')) {
      const hqcRes = externalKemProviders.get('hqc-192').encapsulate(recipientPublicKeys.hqcPublicB64);
      kemAlgs.push('hqc-192');
      hqcShared = Buffer.from(hqcRes.sharedSecret);
      ikmParts.push(hqcShared);
      hqcCiphertextB64 = hqcRes.ciphertextB64;
    }

    const salt = randomBytes(32);
    const iv = randomBytes(12);
    const info = Buffer.from(`${DOMAIN_SEPARATORS.OPAQUE_ENVELOPE_AAD}${contextLabel}:${kemAlgs.join('+')}`, 'utf8');
    ikm = Buffer.concat(ikmParts);
    aesKey = Buffer.from(hkdfSync('sha3-256', ikm, salt, info, 32));

    const header = {
      schema: OPAQUE_ENVELOPE_SCHEMA,
      context: contextLabel,
      kemAlgorithms: kemAlgs,
      saltB64: salt.toString('base64'),
      ivB64: iv.toString('base64'),
      ephX25519PubPem: normalizePem(ephX25519PubPem),
      mlKemCiphertextB64: mlKemResult.ciphertext.toString('base64'),
      ...(hqcCiphertextB64 ? { hqcCiphertextB64 } : {}),
    };

    const aad = Buffer.from(canonicalizeJson(header), 'utf8');
    const cipher = createCipheriv('aes-256-gcm', aesKey, iv, { authTagLength: 16 });
    cipher.setAAD(aad);
    const plaintext = Buffer.from(canonicalizeJson(plaintextObj), 'utf8');
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const authTag = cipher.getAuthTag();

    return {
      header,
      ciphertextB64: ciphertext.toString('base64'),
      authTagB64: authTag.toString('base64'),
    };
  } catch (err) {
    if (err && err.name === 'LicenseDomainError') throw err;
    throw badRequest('ENVELOPE_SEAL_FAILED', 'Failed to seal Hybrid PQC KEM envelope.');
  } finally {
    if (x25519Shared) x25519Shared.fill(0);
    if (mlKemShared) mlKemShared.fill(0);
    if (hqcShared) hqcShared.fill(0);
    if (ikm) ikm.fill(0);
    if (aesKey) aesKey.fill(0);
  }
}

export function openHybridKemEnvelope(envelope, recipientPrivateKeys) {
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
    throw badRequest('INVALID_ENVELOPE', 'Envelope must be a JSON object.');
  }
  const { header, ciphertextB64, authTagB64 } = envelope;
  if (!header || typeof header !== 'object' || Array.isArray(header) || header.schema !== OPAQUE_ENVELOPE_SCHEMA) {
    throw badRequest('INVALID_ENVELOPE', 'Unsupported or malformed PQC KEM envelope header.');
  }
  if (
    !Array.isArray(header.kemAlgorithms) ||
    !header.kemAlgorithms.includes('x25519') ||
    !header.kemAlgorithms.includes('ml-kem-768') ||
    typeof header.context !== 'string' ||
    typeof header.ephX25519PubPem !== 'string'
  ) {
    throw badRequest('INVALID_ENVELOPE', 'Envelope header is missing required Hybrid KEM fields.');
  }

  // Strict canonical Base64 + exact byte lengths (blocks 4-byte AES-GCM tag truncation!)
  const salt = decodeStrictBase64(header.saltB64, 32, 'header.saltB64');
  const iv = decodeStrictBase64(header.ivB64, 12, 'header.ivB64');
  const mlKemCt = decodeStrictBase64(header.mlKemCiphertextB64, 1088, 'header.mlKemCiphertextB64');
  const authTag = decodeStrictBase64(authTagB64, 16, 'authTagB64');
  const ciphertext = decodeStrictBase64(ciphertextB64, null, 'ciphertextB64');

  let x25519Shared = null;
  let mlKemShared = null;
  let hqcShared = null;
  let ikm = null;
  let aesKey = null;

  try {
    const ephPub = createPublicKey(header.ephX25519PubPem);
    if (ephPub.asymmetricKeyType !== 'x25519') {
      throw badRequest('INVALID_ENVELOPE', 'Envelope ephemeral key must be x25519.');
    }

    x25519Shared = diffieHellman({
      privateKey: createPrivateKey(recipientPrivateKeys.x25519PrivatePem),
      publicKey: ephPub,
    });
    mlKemShared = decapsulate(
      createPrivateKey(recipientPrivateKeys.mlKemPrivatePem),
      mlKemCt
    );

    const ikmParts = [x25519Shared, mlKemShared];
    if (header.kemAlgorithms.includes('hqc-192')) {
      if (!externalKemProviders.has('hqc-192') || !recipientPrivateKeys.hqcPrivateB64) {
        throw badRequest('HQC_PROVIDER_REQUIRED', 'Envelope requires HQC-192 provider to decapsulate.');
      }
      if (typeof header.hqcCiphertextB64 !== 'string' || !header.hqcCiphertextB64) {
        throw badRequest('INVALID_ENVELOPE', 'Missing HQC ciphertext in envelope header.');
      }
      hqcShared = Buffer.from(
        externalKemProviders.get('hqc-192').decapsulate(recipientPrivateKeys.hqcPrivateB64, header.hqcCiphertextB64)
      );
      ikmParts.push(hqcShared);
    }

    const info = Buffer.from(
      `${DOMAIN_SEPARATORS.OPAQUE_ENVELOPE_AAD}${header.context}:${header.kemAlgorithms.join('+')}`,
      'utf8'
    );
    ikm = Buffer.concat(ikmParts);
    aesKey = Buffer.from(hkdfSync('sha3-256', ikm, salt, info, 32));

    const decipher = createDecipheriv('aes-256-gcm', aesKey, iv, { authTagLength: 16 });
    decipher.setAAD(Buffer.from(canonicalizeJson(header), 'utf8'));
    decipher.setAuthTag(authTag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return JSON.parse(plaintext.toString('utf8'));
  } catch (err) {
    if (err && err.name === 'LicenseDomainError') throw err;
    throw badRequest('ENVELOPE_DECRYPT_FAILED', 'Hybrid PQC KEM envelope authentication or decryption failed.');
  } finally {
    if (x25519Shared) x25519Shared.fill(0);
    if (mlKemShared) mlKemShared.fill(0);
    if (hqcShared) hqcShared.fill(0);
    if (ikm) ikm.fill(0);
    if (aesKey) aesKey.fill(0);
  }
}

export function encodeOpaqueQuotaToken(signedGrantBundle) {
  const jsonBytes = Buffer.from(canonicalizeJson(signedGrantBundle), 'utf8');
  const checksum = sha3_256Hex(jsonBytes).slice(0, 12).toUpperCase();
  const body = jsonBytes.toString('base64url');
  return `NGX-PQC-QUOTA-V2.${checksum}.${body}`;
}

export function decodeOpaqueQuotaToken(rawToken) {
  if (typeof rawToken !== 'string' || !rawToken.trim()) {
    throw badRequest('INVALID_QUOTA_TOKEN', 'Quota unlock token is empty.');
  }
  const trimmed = rawToken.trim().replace(/\s+/g, '');
  const parts = trimmed.split('.');
  if (parts.length !== 3 || parts[0] !== 'NGX-PQC-QUOTA-V2') {
    throw badRequest('INVALID_QUOTA_TOKEN', 'Unrecognized quota unlock token prefix or format.');
  }
  const [, providedChecksum, body] = parts;
  if (!STRICT_CHECKSUM_HEX_RE.test(providedChecksum)) {
    throw badRequest('INVALID_QUOTA_TOKEN', 'Quota token checksum format is invalid.');
  }
  if (!STRICT_BASE64URL_RE.test(body)) {
    throw badRequest('INVALID_QUOTA_TOKEN', 'Quota token body contains invalid base64url characters.');
  }
  const jsonBytes = Buffer.from(body, 'base64url');
  const expectedChecksum = sha3_256Hex(jsonBytes).slice(0, 12).toUpperCase();
  const pBuf = Buffer.from(providedChecksum, 'ascii');
  const eBuf = Buffer.from(expectedChecksum, 'ascii');
  if (pBuf.length !== eBuf.length || !timingSafeEqual(pBuf, eBuf)) {
    throw badRequest('INVALID_QUOTA_TOKEN', 'Quota token integrity checksum mismatch.');
  }
  try {
    return JSON.parse(jsonBytes.toString('utf8'));
  } catch {
    throw badRequest('INVALID_QUOTA_TOKEN', 'Quota token JSON payload is malformed.');
  }
}
