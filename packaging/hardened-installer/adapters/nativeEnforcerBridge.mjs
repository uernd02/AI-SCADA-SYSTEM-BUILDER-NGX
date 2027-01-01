// Node.js Bridge Adapter for the Compiled Native Rust License Enforcer (N-API `.node` Addon).
// Loads `ngx-license-enforcer.win32-x64-msvc.node` directly in-process via `createRequire`
// and wires the compiled Rust FIPS 207 HQC-192 provider into Phase 1's crypto-agile KEM slot.

import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

const DEFAULT_ADDON_CANDIDATES = [
  path.join(REPO_ROOT, 'native', 'ngx-license-enforcer', 'dist', 'ngx-license-enforcer.win32-x64-msvc.node'),
  path.join(REPO_ROOT, 'native', 'ngx-license-enforcer.win32-x64-msvc.node'),
];

const DEFAULT_STUB_CANDIDATES = [
  path.join(REPO_ROOT, 'native', 'ngx-license-enforcer', 'dist', 'ngx-installer-stub.exe'),
  path.join(REPO_ROOT, 'native', 'ngx-license-enforcer', 'target', 'release', 'ngx-installer-stub.exe'),
];

const DEFAULT_CLI_CANDIDATES = [
  path.join(REPO_ROOT, 'native', 'ngx-license-enforcer', 'dist', 'ngx-license-enforcer.exe'),
  path.join(REPO_ROOT, 'native', 'ngx-license-enforcer', 'target', 'release', 'ngx-license-enforcer.exe'),
];

function findFirstExisting(candidates, explicitPath = null) {
  if (explicitPath) {
    if (!existsSync(explicitPath)) {
      throw new Error(`Configured native binary not found: ${explicitPath}`);
    }
    return explicitPath;
  }
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return null;
}

export function resolveNativeBinaries(overrides = {}) {
  return {
    addonPath: findFirstExisting(DEFAULT_ADDON_CANDIDATES, overrides.addonPath || null),
    installerStubPath: findFirstExisting(DEFAULT_STUB_CANDIDATES, overrides.installerStubPath || null),
    cliPath: findFirstExisting(DEFAULT_CLI_CANDIDATES, overrides.cliPath || null),
  };
}

let cachedAddon = null;
let cachedAddonPath = null;

/**
 * Load the compiled Rust N-API native license enforcer addon in-process.
 */
export function loadNativeLicenseEnforcer(explicitAddonPath = null) {
  const resolved = findFirstExisting(DEFAULT_ADDON_CANDIDATES, explicitAddonPath);
  if (!resolved) {
    throw new Error(
      'Compiled native Rust license enforcer (.node) was not found. Build `native/ngx-license-enforcer` first.'
    );
  }
  if (cachedAddon && cachedAddonPath === resolved) {
    return cachedAddon;
  }

  const req = createRequire(import.meta.url);
  const raw = req(resolved);

  const callJson = (fnName, payloadObj) => {
    const fn = raw[fnName];
    if (typeof fn !== 'function') {
      throw new Error(`Native addon missing exported function "${fnName}".`);
    }
    const argStr =
      payloadObj === undefined
        ? ''
        : (typeof payloadObj === 'string' ? payloadObj : JSON.stringify(payloadObj));
    const resStr = fn(argStr);
    return JSON.parse(resStr);
  };

  const api = Object.freeze({
    addonPath: resolved,
    getInfo: () => callJson('getInfoJson'),
    collectNativeHardware: () => callJson('collectNativeHardwareJson'),
    buildHardwareProfile: (rawHw, pepper) =>
      callJson('buildHardwareProfileJson', { rawHw, pepper }),
    scoreHardwareMatch: (stored, incoming) =>
      callJson('scoreHardwareMatchJson', { stored, incoming }),
    generateHybridKeyBundle: (keyId) => callJson('generateHybridKeyBundleJson', keyId),
    signHybridPayload: (domainSeparator, payload, privateBundle) =>
      callJson('signHybridPayloadJson', { domainSeparator, payload, privateBundle }),
    verifyHybridPayload: (domainSeparator, payload, signatures, publicBundle) =>
      callJson('verifyHybridPayloadJson', {
        domainSeparator,
        payload,
        signatures,
        publicBundle,
      }),
    hqc192Keygen: () => callJson('hqc192KeygenJson'),
    hqc192Encapsulate: (publicB64) => callJson('hqc192EncapsulateJson', publicB64),
    hqc192Decapsulate: (privateB64, ciphertextB64) =>
      callJson('hqc192DecapsulateJson', { privateB64, ciphertextB64 }),
    sealHybridKemEnvelope: (plaintext, recipientPublicKeys, contextLabel) =>
      callJson('sealHybridKemEnvelopeJson', {
        plaintext,
        recipientPublicKeys,
        contextLabel,
      }),
    openHybridKemEnvelope: (envelope, recipientPrivateKeys) =>
      callJson('openHybridKemEnvelopeJson', { envelope, recipientPrivateKeys }),
    validatePinKey: (rawKey, expectedPrefix) =>
      callJson('validatePinKeyJson', { rawKey, expectedPrefix }),
    decodeOpaqueQuotaToken: (rawToken) => callJson('decodeOpaqueQuotaTokenJson', rawToken),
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
    computeCertSpkiPin: (certDerBuf) => {
      const b64 = Buffer.isBuffer(certDerBuf)
        ? certDerBuf.toString('base64')
        : String(certDerBuf);
      return callJson('computeCertSpkiPinJson', b64);
    },
    sealRuntimeBundle: (opts) => callJson('sealRuntimeBundleJson', opts),
    verifyRuntimeBundle: (bundlePath, vendorPublicKey) =>
      callJson('verifyRuntimeBundleJson', { bundlePath, vendorPublicKey }),
    verifyInstalledRuntime: (installDir, vendorPublicKey) =>
      callJson('verifyInstalledRuntimeJson', { installDir, vendorPublicKey }),
  });

  cachedAddon = api;
  cachedAddonPath = resolved;
  return api;
}

/**
 * Wire the compiled native Rust FIPS 207 HQC-192 implementation directly into
 * Phase 1's `license-server/domain/pqcCrypto.mjs` `registerKemProvider('hqc-192', ...)`.
 */
export function registerNativeHqcProvider(registerKemProviderFn, enforcer = null) {
  if (typeof registerKemProviderFn !== 'function') {
    throw new Error('registerKemProviderFn must be a function.');
  }
  const native = enforcer || loadNativeLicenseEnforcer();
  registerKemProviderFn('hqc-192', {
    keygen: () => native.hqc192Keygen(),
    encapsulate: (pubB64) => {
      const res = native.hqc192Encapsulate(pubB64);
      return {
        ciphertextB64: res.ciphertextB64,
        sharedSecret: Buffer.from(res.sharedSecretB64, 'base64'),
      };
    },
    decapsulate: (privB64, ctB64) => {
      const res = native.hqc192Decapsulate(privB64, ctB64);
      return Buffer.from(res.sharedSecretB64, 'base64');
    },
  });
  return native;
}
