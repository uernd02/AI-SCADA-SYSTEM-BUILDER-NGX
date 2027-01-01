// Native Rust N-API Enforcer Adapter for Runnable SCADA Runtime (Phase 4).
// Loads `ngx-license-enforcer.win32-x64-msvc.node` directly in-process with ZERO dependency on `packaging/`.
// Searches installed runtime `native/` directory first, then repository dev `native/ngx-license-enforcer/dist/`.

import { generateKeyPairSync } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MODULE_ROOT = path.resolve(__dirname, '..');
const DEFAULT_APP_ROOT = path.resolve(MODULE_ROOT, '..', '..');

const addonCache = new Map();

export function resolveRuntimeNativeAddonPath({ runtimeRoot = DEFAULT_APP_ROOT, explicitAddonPath = null } = {}) {
  if (explicitAddonPath) {
    const abs = path.resolve(explicitAddonPath);
    if (!existsSync(abs)) {
      throw new Error(`Configured native license enforcer addon not found: ${abs}`);
    }
    return abs;
  }

  const root = path.resolve(runtimeRoot);
  const candidates = [
    path.join(root, 'native', 'ngx-license-enforcer.win32-x64-msvc.node'),
    path.join(root, 'native', 'ngx-license-enforcer', 'dist', 'ngx-license-enforcer.win32-x64-msvc.node'),
    path.join(DEFAULT_APP_ROOT, 'native', 'ngx-license-enforcer', 'dist', 'ngx-license-enforcer.win32-x64-msvc.node'),
    path.join(DEFAULT_APP_ROOT, 'native', 'ngx-license-enforcer.win32-x64-msvc.node'),
  ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export function loadRuntimeLicensePolicyFile(policyPath) {
  const abs = path.resolve(policyPath);
  if (!existsSync(abs)) return null;
  let parsed;
  try {
    const rawText = readFileSync(abs, 'utf8');
    parsed = JSON.parse(rawText);
  } catch (err) {
    throw Object.assign(
      new Error(`Corrupted runtime-license-policy.json: ${err?.message || 'invalid JSON'}`),
      { status: 400, code: 'INVALID_POLICY' }
    );
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw Object.assign(
      new Error('runtime-license-policy.json must contain a non-null JSON object (fail-closed).'),
      { status: 400, code: 'INVALID_POLICY' }
    );
  }
  return parsed;
}

/**
 * Create a NativeEnforcerPort adapter backed by the compiled Rust N-API addon.
 */
export function createNativeEnforcerAdapter({
  runtimeRoot = DEFAULT_APP_ROOT,
  explicitAddonPath = null,
} = {}) {
  const resolved = resolveRuntimeNativeAddonPath({ runtimeRoot, explicitAddonPath });
  if (!resolved) {
    throw new Error(
      'Compiled native Rust license enforcer (`ngx-license-enforcer.win32-x64-msvc.node`) not found in runtime `native/` directory.'
    );
  }

  if (addonCache.has(resolved)) {
    return addonCache.get(resolved);
  }

  const req = createRequire(import.meta.url);
  const raw = req(resolved);

  const callJson = (fnName, payloadObj) => {
    const fn = raw[fnName];
    if (typeof fn !== 'function') {
      throw new Error(`Native license enforcer addon missing exported function "${fnName}".`);
    }
    const argStr =
      payloadObj === undefined
        ? ''
        : (typeof payloadObj === 'string' ? payloadObj : JSON.stringify(payloadObj));
    const resStr = fn(argStr);
    return JSON.parse(resStr);
  };

  function generateClientKemKeypair({ includeHqc = false } = {}) {
    const x25519 = generateKeyPairSync('x25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const mlKem = generateKeyPairSync('ml-kem-768', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    let hqc = null;
    if (includeHqc) {
      hqc = callJson('hqc192KeygenJson');
    }
    return {
      publicKeys: {
        x25519PublicPem: String(x25519.publicKey).trim(),
        mlKemPublicPem: String(mlKem.publicKey).trim(),
        ...(hqc?.publicB64 ? { hqcPublicB64: hqc.publicB64 } : {}),
      },
      privateKeys: {
        x25519PrivatePem: String(x25519.privateKey).trim(),
        mlKemPrivatePem: String(mlKem.privateKey).trim(),
        ...(hqc?.privateB64 ? { hqcPrivateB64: hqc.privateB64 } : {}),
      },
    };
  }

  const adapter = Object.freeze({
    addonPath: resolved,
    getInfo: () => callJson('getInfoJson'),
    collectNativeHardware: () => callJson('collectNativeHardwareJson'),
    buildHardwareProfile: (rawHw, pepper) => callJson('buildHardwareProfileJson', { rawHw, pepper }),
    verifyHybridPayload: (domainSeparator, payload, signatures, publicBundle) =>
      callJson('verifyHybridPayloadJson', {
        domainSeparator,
        payload,
        signatures,
        publicBundle,
      }),
    hqc192Keygen: () => callJson('hqc192KeygenJson'),
    generateClientKemKeypair,
    sealHybridKemEnvelope: (plaintext, recipientPublicKeys, contextLabel) =>
      callJson('sealHybridKemEnvelopeJson', {
        plaintext,
        recipientPublicKeys,
        contextLabel,
      }),
    openHybridKemEnvelope: (envelope, recipientPrivateKeys) =>
      callJson('openHybridKemEnvelopeJson', {
        envelope,
        recipientPrivateKeys,
      }),
    validatePinKey: (rawKey, expectedPrefix) =>
      callJson('validatePinKeyJson', { rawKey, expectedPrefix }),
    dpapiProtect: (plaintextBuf, scopeLabel, extraBinding = '', machineScope = false) => {
      const b64 = Buffer.isBuffer(plaintextBuf)
        ? plaintextBuf.toString('base64')
        : Buffer.from(String(plaintextBuf), 'utf8').toString('base64');
      const res = callJson('dpapiProtectJson', {
        plaintextB64: b64,
        scopeLabel,
        extraBinding,
        machineScope,
      });
      return Buffer.from(res.ciphertextB64, 'base64');
    },
    dpapiUnprotect: (ciphertextBuf, scopeLabel, extraBinding = '') => {
      const b64 = Buffer.isBuffer(ciphertextBuf)
        ? ciphertextBuf.toString('base64')
        : String(ciphertextBuf);
      const res = callJson('dpapiUnprotectJson', {
        ciphertextB64: b64,
        scopeLabel,
        extraBinding,
      });
      return Buffer.from(res.plaintextB64, 'base64');
    },
    vaultStatus: (opts) => callJson('vaultStatusJson', opts),
    vaultInstallCert: (opts) => callJson('vaultInstallCertJson', opts),
    vaultApplyTagUnlock: (opts) => callJson('vaultApplyTagUnlockJson', opts),
    vaultCleanupAnchor: (vaultPath, projectId) =>
      callJson('vaultCleanupAnchorJson', { vaultPath, projectId }),
    pinnedHttpsRequest: (opts) => callJson('pinnedHttpsRequestJson', opts),
    verifyInstalledRuntime: (installDir, vendorPublicKey) =>
      callJson('verifyInstalledRuntimeJson', { installDir, vendorPublicKey }),
    hasIntegrityManifest: (installDir) =>
      existsSync(path.join(path.resolve(installDir), '.ngx-runtime-integrity.json')),
  });

  addonCache.set(resolved, adapter);
  return adapter;
}
