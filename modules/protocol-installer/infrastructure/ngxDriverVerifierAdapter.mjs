// Protocol Installer Module — NGX Driver Verifier Adapter (Infrastructure Layer)
// Wraps server/protocol-packages/archive.mjs & driverReview.mjs behind ProtocolVerifierPort.

import {
  decodeArchiveBase64,
  verifyDriverArchive,
} from '../../../server/protocol-packages/archive.mjs';
import { previewDriver } from '../../../server/protocol-packages/driverReview.mjs';
import { ProtocolVerificationError } from '../domain/errors.mjs';
import { assertProtocolVerifierPort } from '../ports/protocolVerifierPort.mjs';

function toVerificationError(err) {
  if (err instanceof ProtocolVerificationError) {
    return err;
  }
  const status =
    Number.isInteger(err?.status) && err.status >= 400 && err.status <= 599
      ? err.status
      : 400;
  const message = String(err?.message || 'Driver archive verification failed.');
  const code = status === 503 ? 'TRUSTED_PUBLISHER_CONFIG_ERROR' : 'PROTOCOL_VERIFICATION_FAILED';
  return new ProtocolVerificationError(message, { status, code });
}

/**
 * Create the concrete ProtocolVerifierPort adapter backed by MERGE's Ed25519 + WASM ABI verifier.
 */
export function createNgxDriverVerifierAdapter() {
  const adapter = {
    decodeBase64(base64Str) {
      try {
        return decodeArchiveBase64(base64Str);
      } catch (err) {
        throw toVerificationError(err);
      }
    },

    async verifyArchive(archiveBytes) {
      try {
        return await verifyDriverArchive(archiveBytes);
      } catch (err) {
        throw toVerificationError(err);
      }
    },

    async previewArchive(archiveBytes) {
      try {
        return await previewDriver(archiveBytes);
      } catch (err) {
        throw toVerificationError(err);
      }
    },
  };

  return assertProtocolVerifierPort(adapter);
}
