// Protocol Installer Module — Install Use-Case (Application Layer)
// Orchestrates pure domain policy + injected ports ONLY (ZERO infrastructure/transport/node:* imports).

import { ProtocolConflictError } from '../domain/errors.mjs';
import {
  buildCanonicalPackageFilename,
  buildPublicPreviewPayload,
  evaluateVersionCompatibility,
  normalizeExpectedSha256,
  validateUploadInput,
} from '../domain/installPolicy.mjs';
import { assertProtocolVerifierPort } from '../ports/protocolVerifierPort.mjs';
import { assertProtocolStoragePort } from '../ports/protocolStoragePort.mjs';
import { assertAuditPort } from '../ports/auditPort.mjs';

/**
 * Create the installProtocolPackage use-case.
 *
 * @param {{ verifierPort: any, storagePort: any, auditPort?: any }} deps
 */
export function createInstallProtocolPackage({ verifierPort, storagePort, auditPort = null } = {}) {
  const verifier = assertProtocolVerifierPort(verifierPort);
  const storage = assertProtocolStoragePort(storagePort);
  const audit = auditPort ? assertAuditPort(auditPort) : null;

  /**
   * Verify, check compatibility, persist atomically (SQLite + disk), hot-reload runtime protocols,
   * and audit a signed `.ngxdriver` package installation.
   *
   * @param {{ fileName?: string | null, archiveBase64: string, expectedSha256?: string | null, actor?: any }} input
   */
  return async function installProtocolPackage({
    fileName = null,
    archiveBase64,
    expectedSha256 = null,
    actor = null,
  } = {}) {
    const validated = validateUploadInput({ fileName, archiveBase64 });
    const normalizedExpectedSha256 = normalizeExpectedSha256(expectedSha256);

    const archiveBytes = verifier.decodeBase64(validated.archiveBase64);
    const verified = await verifier.verifyArchive(archiveBytes);

    if (normalizedExpectedSha256 && verified.sha256 !== normalizedExpectedSha256) {
      throw new ProtocolConflictError(
        'The uploaded archive differs from its reviewed preview (SHA-256 mismatch). Preview it again.',
        { code: 'PROTOCOL_PREVIEW_MISMATCH' }
      );
    }

    const protocolId = verified.manifest.protocolId;
    const existingVersions = await storage.listInstalledVersions(protocolId);
    const compatibility = evaluateVersionCompatibility(
      {
        manifest: verified.manifest,
        sha256: verified.sha256,
        publicKey: verified.publicKey,
      },
      existingVersions
    );

    const savedFileName = buildCanonicalPackageFilename({
      protocolId,
      version: verified.manifest.version,
      existingVersions,
    });

    // Idempotently persist SQLite rows + canonical .ngxdriver on disk even when already_installed.
    await storage.saveInstalledPackage({
      verified,
      archiveBytes,
      fileName: savedFileName,
    });

    // Hot-reload runtime protocol registry immediately without requiring a server restart.
    await storage.reloadRuntimeProtocols();

    let enriched = verified;
    if (!verified?.details?.transport) {
      try {
        const previewed = await verifier.previewArchive(archiveBytes);
        if (previewed?.details) {
          enriched = { ...verified, details: previewed.details };
        }
      } catch {
        // Non-fatal: verified.details is already authoritative.
      }
    }

    const protocol = buildPublicPreviewPayload({
      verified: enriched,
      compatibility,
      fileName: savedFileName,
    });

    if (audit) {
      try {
        await audit.record({
          action: 'PROTOCOL_PACKAGE_INSTALLED',
          protocolId: protocol.protocolId,
          displayName: protocol.displayName,
          version: protocol.version,
          publisher: protocol.publisher,
          sha256: protocol.sha256,
          installStatus: compatibility.installStatus,
          savedFileName,
          actor: actor
            ? {
                username: actor.username ?? actor.user?.username ?? null,
                role: actor.role ?? actor.roleName ?? actor.user?.role ?? null,
              }
            : null,
        });
      } catch {
        // Audit delivery failures must not invalidate a committed installation.
      }
    }

    return {
      ok: true,
      installed: true,
      installStatus: compatibility.installStatus,
      protocol,
      savedFileName,
    };
  };
}
