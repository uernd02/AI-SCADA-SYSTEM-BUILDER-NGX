// Application Use Case: Remote Triple-Hybrid PQC Signing of Hardened Runtime Bundle Manifests.
// Ensures the Vendor Private Key NEVER leaves the Central License Server Key Vault!
// Mother System encrypts & packs the runtime payload, sends ONLY the manifest metadata/hashes
// to this Admin endpoint, and receives Triple-Hybrid PQC signatures + active public key bundle.

import { DOMAIN_SEPARATORS } from '../domain/constants.mjs';
import { validateSignRuntimeBundleInput } from '../domain/contracts.mjs';

export function createSignRuntimeBundleUseCase({ repository, keyVault, clock }) {
  return async function signRuntimeBundle(rawInput, actor = 'admin') {
    const validated = validateSignRuntimeBundleInput(rawInput);
    const activePub = await keyVault.getActiveKeyPublicBundle();
    const nowIso = clock.nowIso();

    // Server-authoritative signingKeyId — never trust caller-provided keyId
    const payload = {
      schema: validated.schema,
      projectId: validated.projectId,
      projectName: validated.projectName,
      version: validated.version,
      buildId: validated.buildId,
      builtAt: validated.builtAt,
      signingKeyId: activePub.keyId,
      compression: validated.compression,
      encryption: validated.encryption,
      saltB64: validated.saltB64,
      ivB64: validated.ivB64,
      authTagB64: validated.authTagB64,
      ciphertextSha3256: validated.ciphertextSha3256,
      fileCount: validated.fileCount,
      totalUncompressedBytes: validated.totalUncompressedBytes,
      files: validated.files,
    };

    const signatures = await keyVault.signPayload(
      DOMAIN_SEPARATORS.RUNTIME_BUNDLE,
      payload,
      activePub.keyId
    );

    await repository.withTransaction(async (tx) => {
      await tx.appendAuditLog({
        eventType: 'RUNTIME_BUNDLE_SIGNED',
        severity: 'info',
        projectId: payload.projectId,
        actor,
        details: {
          projectName: payload.projectName,
          version: payload.version,
          buildId: payload.buildId,
          signingKeyId: activePub.keyId,
          fileCount: payload.fileCount,
          totalUncompressedBytes: payload.totalUncompressedBytes,
          ciphertextSha3256: payload.ciphertextSha3256,
        },
        createdAt: nowIso,
      });
    });

    return {
      signedManifest: {
        payload,
        signatures,
      },
      vendorPublicKey: activePub,
    };
  };
}
