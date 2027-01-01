// Protocol Installer Module — Domain Contracts & Constants (PURE, ZERO I/O)

const MAX_ARCHIVE_BYTES = 2 * 1024 * 1024; // 2 MiB (matches driverZip.mjs MAX_DRIVER_ARCHIVE)

export const PROTOCOL_INSTALL_LIMITS = Object.freeze({
  MAX_ARCHIVE_BYTES,
  MAX_BASE64_CHARS: 4 * Math.ceil(MAX_ARCHIVE_BYTES / 3) + 1024,
  ALLOWED_EXTENSION: '.ngxdriver',
  MAX_FILENAME_LEN: 140,
});

export const INSTALL_STATUS = Object.freeze({
  NEW: 'new',
  UPGRADE: 'upgrade',
  ALREADY_INSTALLED: 'already_installed',
});

// Safe canonical filename pattern (also satisfies LAN Sync's isSafeProtocolFilename).
export const SAFE_CANONICAL_FILENAME_RE = /^[a-zA-Z0-9._-]+\.ngxdriver$/;
export const LAN_SYNC_COMPAT_FILENAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,120}\.ngxdriver$/;
export const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;
