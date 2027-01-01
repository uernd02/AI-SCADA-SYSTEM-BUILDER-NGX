// Protocol Installer Module — Preview Use-Case (Application Layer)
// Orchestrates pure domain policy + injected ports ONLY (ZERO infrastructure/transport/node:* imports).

import {
  buildCanonicalPackageFilename,
  buildPublicPreviewPayload,
  evaluateVersionCompatibility,
  validateUploadInput,
} from '../domain/installPolicy.mjs';
import { assertProtocolVerifierPort } from '../ports/protocolVerifierPort.mjs';
import { assertProtocolStoragePort } from '../ports/protocolStoragePort.mjs';

/**
 * Create the previewProtocolInstaller use-case.
 *
 * @param {{ verifierPort: any, storagePort: any }} deps
 */
export function createPreviewProtocolInstaller({ verifierPort, storagePort } = {}) {
  const verifier = assertProtocolVerifierPort(verifierPort);
  const storage = assertProtocolStoragePort(storagePort);

  /**
   * Decode, cryptographically verify, and check version/publisher compatibility of a `.ngxdriver`
   * archive without mutating SQLite or disk state.
   *
   * @param {{ fileName?: string | null, archiveBase64: string }} input
   */
  return async function previewProtocolInstaller({ fileName = null, archiveBase64 } = {}) {
    const validated = validateUploadInput({ fileName, archiveBase64 });
    const archiveBytes = verifier.decodeBase64(validated.archiveBase64);

    const verified = await verifier.verifyArchive(archiveBytes);
    const previewed = await verifier.previewArchive(archiveBytes);
    const enriched = {
      ...verified,
      details: previewed?.details ?? verified.details,
    };

    const protocolId = enriched.manifest.protocolId;
    const existingVersions = await storage.listInstalledVersions(protocolId);
    const compatibility = evaluateVersionCompatibility(
      {
        manifest: enriched.manifest,
        sha256: enriched.sha256,
        publicKey: enriched.publicKey,
      },
      existingVersions
    );

    const resolvedFileName =
      validated.fileName ||
      buildCanonicalPackageFilename({
        protocolId,
        version: enriched.manifest.version,
        existingVersions,
      });

    return {
      ok: true,
      preview: buildPublicPreviewPayload({
        verified: enriched,
        compatibility,
        fileName: resolvedFileName,
      }),
    };
  };
}
