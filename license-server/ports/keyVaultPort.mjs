// Key Vault Port — isolates Hybrid PQC private keys (KMS/HSM/Encrypted Vault) from DB & business logic.

const REQUIRED_METHODS = [
  'ensureActiveKeyBundle',
  'getActiveKeyPublicBundle',
  'getPublicBundleByKeyId',
  'listPublicBundles',
  'signPayload',
  'openEnvelope',
  'getKeyHashingPepper',
  'getHardwareFingerprintPepper',
];

export function assertKeyVaultPort(vault) {
  if (!vault || typeof vault !== 'object') {
    throw new Error('KeyVaultPort implementation is required.');
  }
  for (const method of REQUIRED_METHODS) {
    if (typeof vault[method] !== 'function') {
      throw new Error(`KeyVaultPort is missing required method "${method}".`);
    }
  }
  return vault;
}
