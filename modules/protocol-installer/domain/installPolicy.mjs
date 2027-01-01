// Protocol Installer Module — Pure Business Policy (ZERO I/O, ZERO node:* imports)

import {
  INSTALL_STATUS,
  LAN_SYNC_COMPAT_FILENAME_RE,
  PROTOCOL_INSTALL_LIMITS,
  SAFE_CANONICAL_FILENAME_RE,
  SHA256_HEX_RE,
} from './contracts.mjs';
import {
  ProtocolConflictError,
  ProtocolValidationError,
} from './errors.mjs';

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/u;

/**
 * Validate raw upload input before base64 decoding or archive verification.
 *
 * @param {{ fileName?: string | null, archiveBase64?: unknown }} input
 * @returns {{ fileName: string | null, archiveBase64: string }}
 */
export function validateUploadInput({ fileName = null, archiveBase64 } = {}) {
  if (typeof archiveBase64 !== 'string') {
    throw new ProtocolValidationError('archiveBase64 must be a non-empty base64 string.', {
      code: 'MISSING_ARCHIVE',
    });
  }

  const trimmedArchive = archiveBase64.trim();
  if (!trimmedArchive) {
    throw new ProtocolValidationError('archiveBase64 must not be empty.', {
      code: 'EMPTY_ARCHIVE',
    });
  }

  if (trimmedArchive.length > PROTOCOL_INSTALL_LIMITS.MAX_BASE64_CHARS) {
    throw new ProtocolValidationError(
      `Archive payload exceeds maximum allowed size (${PROTOCOL_INSTALL_LIMITS.MAX_ARCHIVE_BYTES} bytes).`,
      { code: 'ARCHIVE_TOO_LARGE' }
    );
  }

  let normalizedFileName = null;
  if (fileName !== undefined && fileName !== null && fileName !== '') {
    if (typeof fileName !== 'string') {
      throw new ProtocolValidationError('fileName must be a string.', {
        code: 'INVALID_FILENAME',
      });
    }
    const trimmedName = fileName.trim();
    if (!trimmedName || trimmedName.length > PROTOCOL_INSTALL_LIMITS.MAX_FILENAME_LEN) {
      throw new ProtocolValidationError(
        `fileName must be between 1 and ${PROTOCOL_INSTALL_LIMITS.MAX_FILENAME_LEN} characters.`,
        { code: 'INVALID_FILENAME' }
      );
    }
    if (
      CONTROL_CHARS_RE.test(trimmedName) ||
      trimmedName.includes('..') ||
      trimmedName.includes('/') ||
      trimmedName.includes('\\')
    ) {
      throw new ProtocolValidationError(
        'fileName must not contain path separators, traversal sequences, or control characters.',
        { code: 'UNSAFE_FILENAME' }
      );
    }
    if (!trimmedName.toLowerCase().endsWith(PROTOCOL_INSTALL_LIMITS.ALLOWED_EXTENSION)) {
      throw new ProtocolValidationError(
        `Only ${PROTOCOL_INSTALL_LIMITS.ALLOWED_EXTENSION} protocol package archives are supported.`,
        { code: 'INVALID_EXTENSION' }
      );
    }
    normalizedFileName = trimmedName;
  }

  return {
    fileName: normalizedFileName,
    archiveBase64: trimmedArchive,
  };
}

/**
 * Validate an optional expected SHA-256 hex string from the preview step.
 *
 * @param {unknown} expectedSha256
 * @returns {string | null}
 */
export function normalizeExpectedSha256(expectedSha256) {
  if (expectedSha256 === undefined || expectedSha256 === null || expectedSha256 === '') {
    return null;
  }
  if (typeof expectedSha256 !== 'string' || !SHA256_HEX_RE.test(expectedSha256.trim())) {
    throw new ProtocolValidationError('expectedSha256 must be a valid 64-character SHA-256 hex digest.', {
      code: 'INVALID_SHA256',
    });
  }
  return expectedSha256.trim().toLowerCase();
}

function sanitizeSegment(raw) {
  return String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/-{2,}/g, '-')
    .replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, '');
}

/**
 * Generate a safe, deterministic canonical `.ngxdriver` filename compatible with LAN Sync's
 * `isSafeProtocolFilename` (`^[a-zA-Z0-9][a-zA-Z0-9._-]{0,120}\.ngxdriver$`) and
 * `/^[a-zA-Z0-9._-]+\.ngxdriver$/`.
 *
 * @param {{ protocolId: string, version: string, existingVersions?: Array<unknown> }} params
 * @returns {string}
 */
export function buildCanonicalPackageFilename({ protocolId, version, existingVersions = [] } = {}) {
  void existingVersions;
  let safeId = sanitizeSegment(protocolId);
  const safeVer = sanitizeSegment(version);

  if (!safeId || !safeVer) {
    throw new ProtocolValidationError('Cannot build canonical filename without valid protocolId and version.', {
      code: 'INVALID_CANONICAL_FILENAME',
    });
  }

  // Ensure total stem length stays within LAN Sync's 121-char stem ceiling and MAX_FILENAME_LEN.
  const maxStemLen = Math.min(121, PROTOCOL_INSTALL_LIMITS.MAX_FILENAME_LEN - PROTOCOL_INSTALL_LIMITS.ALLOWED_EXTENSION.length);
  const maxIdLen = maxStemLen - safeVer.length - 1;
  if (maxIdLen < 1) {
    throw new ProtocolValidationError('Protocol version string is too long to construct a safe filename.', {
      code: 'INVALID_CANONICAL_FILENAME',
    });
  }
  if (safeId.length > maxIdLen) {
    safeId = safeId.slice(0, maxIdLen).replace(/[^a-zA-Z0-9]+$/, '');
  }

  const candidate = `${safeId}-${safeVer}${PROTOCOL_INSTALL_LIMITS.ALLOWED_EXTENSION}`;
  if (
    candidate.includes('..') ||
    candidate.length > PROTOCOL_INSTALL_LIMITS.MAX_FILENAME_LEN ||
    !SAFE_CANONICAL_FILENAME_RE.test(candidate) ||
    !LAN_SYNC_COMPAT_FILENAME_RE.test(candidate)
  ) {
    throw new ProtocolValidationError(`Generated package filename "${candidate}" failed safety validation.`, {
      code: 'INVALID_CANONICAL_FILENAME',
    });
  }

  return candidate;
}

/**
 * Evaluate publisher ownership, signing-key continuity, and version compatibility against
 * currently installed versions of the same protocol adapter.
 *
 * @param {{ manifest: Record<string, any>, sha256: string, publicKey: string }} incoming
 * @param {Array<{ version?: string, sha256?: string | null, public_key?: string | null, publicKey?: string | null, publisher?: string | null }>} existingVersions
 * @returns {{ installStatus: 'new' | 'upgrade' | 'already_installed', existingVersion: Record<string, any> | null }}
 */
export function evaluateVersionCompatibility({ manifest, sha256, publicKey } = {}, existingVersions = []) {
  const versions = Array.isArray(existingVersions) ? existingVersions : [];
  const incomingPublisher = manifest?.publisher ?? null;
  const incomingVersion = manifest?.version ?? null;

  const hasOwnershipConflict = versions.some((entry) => {
    const existingPublisher = entry?.publisher ?? null;
    const existingPublicKey = entry?.public_key ?? entry?.publicKey ?? null;
    return existingPublisher !== incomingPublisher || existingPublicKey !== publicKey;
  });

  if (hasOwnershipConflict) {
    throw new ProtocolConflictError(
      'Protocol ID is already owned by another publisher or signing key.',
      { code: 'PROTOCOL_OWNERSHIP_CONFLICT' }
    );
  }

  const match = versions.find((entry) => entry?.version === incomingVersion) || null;
  if (match) {
    if (match.sha256 === sha256) {
      return {
        installStatus: INSTALL_STATUS.ALREADY_INSTALLED,
        existingVersion: match,
      };
    }
    throw new ProtocolConflictError(
      'A different package already exists at this version. Supply a newer version.',
      { code: 'PROTOCOL_VERSION_CONFLICT' }
    );
  }

  return {
    installStatus: versions.length > 0 ? INSTALL_STATUS.UPGRADE : INSTALL_STATUS.NEW,
    existingVersion: null,
  };
}

function classifyPackageKind(verified) {
  const manifest = verified?.manifest || {};
  if (verified?.registration || manifest.format === 'ngx.protocol-package/v1') {
    return 'builtin-registration';
  }
  if (typeof manifest.entry === 'string' && manifest.entry.startsWith('host/')) {
    return 'host-adapter';
  }
  if (manifest.entry === 'driver.wasm' || Boolean(verified?.wasm)) {
    return 'wasm-driver';
  }
  return 'protocol-package';
}

/**
 * Build the sanitized public preview / installation metadata payload for UI consumers.
 * Strictly excludes any connected-projects list or project references.
 *
 * @param {{ verified: Record<string, any>, compatibility?: { installStatus?: string }, fileName?: string | null }} params
 */
export function buildPublicPreviewPayload({ verified, compatibility = null, fileName = null } = {}) {
  const manifest = verified?.manifest || {};
  const details = verified?.details || {};

  const operations = Array.isArray(details.operations)
    ? [...details.operations]
    : Array.isArray(manifest.operations)
      ? [...manifest.operations]
      : [];

  const dataTypes = Array.isArray(details.dataTypes)
    ? [...details.dataTypes]
    : Array.isArray(manifest.dataTypes)
      ? [...manifest.dataTypes]
      : [];

  const canRead = operations.includes('read');
  const canWrite = operations.some(
    (op) => op === 'write' || op === 'confirmed-write' || op === 'publish'
  );

  return {
    protocolId: manifest.protocolId ?? null,
    displayName: typeof manifest.displayName === 'string' ? manifest.displayName.trim() : '',
    version: manifest.version ?? null,
    family: details.family ?? details.code ?? null,
    code: details.code ?? null,
    transport: details.transport ?? manifest.transport ?? null,
    operations,
    canRead,
    canWrite,
    dataTypes,
    publisher: manifest.publisher ?? null,
    signatureStatus: verified?.signatureStatus ?? 'verified',
    publicKeyFingerprint: verified?.publicKeyFingerprint ?? null,
    sha256: verified?.sha256 ?? null,
    installStatus: compatibility?.installStatus ?? INSTALL_STATUS.NEW,
    fileName: fileName ?? null,
    kind: classifyPackageKind(verified),
  };
}
