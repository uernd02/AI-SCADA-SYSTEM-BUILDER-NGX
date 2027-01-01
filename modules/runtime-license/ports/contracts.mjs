// Port Contracts for Runtime License Gate & Fixed-Offline Enforcer (Phase 4).
// Clean Hexagonal Architecture: Application layer depends ONLY on these ports.

export function assertNativeEnforcerPort(port) {
  const required = [
    'getInfo',
    'collectNativeHardware',
    'verifyHybridPayload',
    'sealHybridKemEnvelope',
    'openHybridKemEnvelope',
    'validatePinKey',
    'dpapiProtect',
    'dpapiUnprotect',
    'vaultStatus',
    'vaultInstallCert',
    'vaultApplyTagUnlock',
    'verifyInstalledRuntime',
    'hqc192Keygen',
  ];
  if (!port || typeof port !== 'object') {
    throw new Error('NativeEnforcerPort object is required.');
  }
  for (const fn of required) {
    if (typeof port[fn] !== 'function') {
      throw new Error(`NativeEnforcerPort missing required method "${fn}".`);
    }
  }
}

export function assertLicenseAuthorityGatewayPort(port) {
  if (!port || typeof port.activateOnline !== 'function') {
    throw new Error('LicenseAuthorityGatewayPort missing required method "activateOnline".');
  }
}

export function assertPeerLicenseSyncPort(port) {
  if (!port || typeof port.sendPeerSync !== 'function') {
    throw new Error('PeerLicenseSyncPort missing required method "sendPeerSync".');
  }
}

export function assertCertificateCachePort(port) {
  const required = [
    'saveSealedCertificate',
    'loadSealedCertificate',
    'saveEphemeralKemKeys',
    'loadEphemeralKemKeys',
    'clearEphemeralKemKeys',
  ];
  if (!port || typeof port !== 'object') {
    throw new Error('CertificateCachePort object is required.');
  }
  for (const fn of required) {
    if (typeof port[fn] !== 'function') {
      throw new Error(`CertificateCachePort missing required method "${fn}".`);
    }
  }
}

export function assertRuntimeAlarmSinkPort(port) {
  if (!port || typeof port.emitLicenseEvent !== 'function') {
    throw new Error('RuntimeAlarmSinkPort missing required method "emitLicenseEvent".');
  }
}

export function assertCommittedTagRegistryPort(port) {
  const required = [
    'isSeeded',
    'hasEverBeenInitialized',
    'seedInitialCommittedTags',
    'verifyAndReadAll',
    'appendCommittedTags',
    'invalidateCache',
  ];
  if (!port || typeof port !== 'object') {
    throw new Error('CommittedTagRegistryPort object is required.');
  }
  for (const fn of required) {
    if (typeof port[fn] !== 'function') {
      throw new Error(`CommittedTagRegistryPort missing required method "${fn}".`);
    }
  }
}
