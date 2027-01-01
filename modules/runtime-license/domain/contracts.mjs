// Pure input validation, canonical IPv4/IPv6 SSRF hardening, localHostAnchor binding & payload contracts (Phase 4).
// ZERO I/O, ZERO Node fs/http/sqlite.

import { createHash } from 'node:crypto';
import {
  AIRGAP_REQ_SCHEMA,
  DEFAULTS,
  FORBIDDEN_KEYS,
  LICENSE_CERT_SCHEMA,
  REDUNDANT_PEER_SYNC_SCHEMA,
  RUNTIME_LICENSE_POLICY_SCHEMA,
  SEAT_ROLES,
} from './constants.mjs';

export function makeDomainError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

export function toPositiveIntOrNull(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export function toNonNegativeIntOrNull(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 ? n : null;
}

export function assertNoPrototypePollution(value, label = 'payload', depth = 0) {
  if (depth > 20) {
    throw makeDomainError(400, 'PAYLOAD_TOO_DEEP', `${label} exceeds maximum nesting depth.`);
  }
  if (value === null || value === undefined || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertNoPrototypePollution(value[i], `${label}[${i}]`, depth + 1);
    }
    return;
  }
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw makeDomainError(400, 'FORBIDDEN_KEY', `Forbidden property "${key}" detected in ${label}.`);
    }
    assertNoPrototypePollution(value[key], `${label}.${key}`, depth + 1);
  }
}

export function isLoopbackHostname(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

function parseIpv4Octets(ip) {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums = [];
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return nums;
}

/**
 * Canonical IPv6 parser -> 8 x 16-bit unsigned integer groups (handles `::`, embedded IPv4, leading zeros).
 */
function parseIpv6Groups(rawIp) {
  const ip = String(rawIp || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!ip.includes(':')) return null;
  // Strip zone index if present (e.g. fe80::1%eth0)
  const clean = ip.split('%')[0];

  // Expand embedded IPv4 suffix if present (e.g., ::ffff:169.254.169.254 or 0:0:0:0:0:ffff:127.0.0.1)
  let work = clean;
  const lastColon = work.lastIndexOf(':');
  if (lastColon >= 0 && work.slice(lastColon + 1).includes('.')) {
    const v4Part = work.slice(lastColon + 1);
    const octets = parseIpv4Octets(v4Part);
    if (!octets) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    work = `${work.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const dblParts = work.split('::');
  if (dblParts.length > 2) return null;

  const parseSide = (side) => {
    if (!side) return [];
    const tokens = side.split(':');
    const out = [];
    for (const tok of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
      out.push(parseInt(tok, 16));
    }
    return out;
  };

  if (dblParts.length === 1) {
    const groups = parseSide(dblParts[0]);
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseSide(dblParts[0]);
  const right = parseSide(dblParts[1]);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array(missing).fill(0), ...right];
}

function isBlockedIpv4Octets(octets, { allowLoopback = false } = {}) {
  const [a, b] = octets;
  if (a === 0) return true; // 0.0.0.0/8 unspecified
  if (a === 127 && !allowLoopback) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 cloud IMDS / link-local
  if (a === 100 && (b & 0xc0) === 64) return true; // 100.64.0.0/10 CGNAT / Alibaba IMDS 100.100.100.200
  if (a >= 224) return true; // Multicast (224/4) & reserved (240/4)
  return false;
}

export function isBlockedSsrfHost(rawHost, { allowLoopback = true } = {}) {
  const host = String(rawHost || '')
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
  if (!host) return true;

  // Block cloud metadata hostnames
  if (
    host === 'metadata.google.internal' ||
    host === 'metadata.goog' ||
    host === 'metadata' ||
    host === 'instance-data' ||
    host.endsWith('.metadata.google.internal')
  ) {
    return true;
  }

  if (host === 'localhost' && !allowLoopback) {
    return true;
  }

  // IPv4 literal checks
  const octets = parseIpv4Octets(host);
  if (octets) {
    return isBlockedIpv4Octets(octets, { allowLoopback });
  }

  // Canonical IPv6 literal checks (covers fe80::/10, fc00::/7, ff00::/8, ::/128, ::1, mapped/translated/NAT64 IPv4!)
  if (host.includes(':')) {
    const g = parseIpv6Groups(host);
    if (!g) return true; // Malformed IPv6 -> fail closed
    const allZero = g.every((x) => x === 0);
    if (allZero) return true; // :: unspecified
    const isV6Loopback = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0 && g[6] === 0 && g[7] === 1;
    if (isV6Loopback) return !allowLoopback;
    if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA (includes fd00:ec2::254 AWS IPv6 IMDS)
    if ((g[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast

    // IPv4-mapped ::ffff:0:0/96, IPv4-compatible ::/96, IPv4-translated ::ffff:0:0:0/96, NAT64 64:ff9b::/96
    const isMapped = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff;
    const isCompat = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0;
    const isTranslated = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0xffff && g[5] === 0;
    const isNat64 = g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0;
    if (isMapped || isCompat || isTranslated || isNat64) {
      const embeddedV4 = [(g[6] >> 8) & 0xff, g[6] & 0xff, (g[7] >> 8) & 0xff, g[7] & 0xff];
      return isBlockedIpv4Octets(embeddedV4, { allowLoopback });
    }
  }

  return false;
}

/**
 * Deterministic client-verifiable hardware anchor matching Rust `vault.rs` & Phase 1 `hardwareFingerprint.mjs` byte-for-byte.
 */
export function computeLocalHostAnchor(rawHw) {
  const canonical = [
    'NGX-LOCAL-HOST-V2',
    rawHw?.tpmEkHash || rawHw?.tpmEkPubHash || '',
    rawHw?.motherboardUuid || rawHw?.smbiosUuid || '',
    rawHw?.systemDiskSerial || rawHw?.diskSerial || '',
    rawHw?.osMachineGuid || rawHw?.deviceId || rawHw?.machineGuid || '',
  ].join('|');
  return createHash('sha3-256').update(canonical, 'utf8').digest('hex');
}

/**
 * Validate Central License Authority URL for first-run online activation.
 */
export function normalizeLicenseAuthorityUrl(rawUrl, { allowInsecureHttp = false, allowLoopback = true } = {}) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw makeDomainError(400, 'INVALID_SERVER_URL', 'License Server URL is required.');
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length > 512) {
    throw makeDomainError(400, 'INVALID_SERVER_URL', 'License Server URL is too long.');
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw makeDomainError(400, 'INVALID_SERVER_URL', 'License Server URL is not a valid URL.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw makeDomainError(400, 'INVALID_SERVER_URL', 'License Server URL must use https:// or http://.');
  }
  if (parsed.username || parsed.password) {
    throw makeDomainError(400, 'INVALID_SERVER_URL', 'License Server URL must not contain embedded credentials.');
  }
  if (parsed.search || parsed.hash) {
    throw makeDomainError(400, 'INVALID_SERVER_URL', 'License Server base URL must not contain query parameters or fragments.');
  }
  if (isBlockedSsrfHost(parsed.hostname, { allowLoopback })) {
    throw makeDomainError(400, 'SSRF_BLOCKED', 'License Server host is blocked by security policy.');
  }
  const loopback = isLoopbackHostname(parsed.hostname);
  if (parsed.protocol === 'http:' && !loopback && !allowInsecureHttp) {
    throw makeDomainError(
      400,
      'HTTPS_REQUIRED',
      'Non-loopback License Server URLs require HTTPS unless policy explicitly permits insecure HTTP.'
    );
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/, '');
}

/**
 * Strict LAN Peer Base URL validation (prevents query-string path confusion, userinfo, and SSRF).
 */
export function validatePeerBaseUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw makeDomainError(400, 'INVALID_PEER_URL', 'Peer base URL is required.');
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw makeDomainError(400, 'INVALID_PEER_URL', 'Peer base URL is malformed.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw makeDomainError(400, 'INVALID_PEER_URL', 'Peer base URL must use http:// or https://.');
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw makeDomainError(400, 'INVALID_PEER_URL', 'Peer base URL must not contain credentials, query, or hash.');
  }
  const explicitLoopback = isLoopbackHostname(parsed.hostname);
  if (isBlockedSsrfHost(parsed.hostname, { allowLoopback: explicitLoopback })) {
    throw makeDomainError(400, 'SSRF_BLOCKED', 'Peer base URL host is blocked by SSRF policy.');
  }
  return {
    origin: parsed.origin,
    hostname: parsed.hostname,
    explicitLoopback,
  };
}

export function validateVendorPublicKeyBundle(raw) {
  assertNoPrototypePollution(raw, 'vendorPublicKey');
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw makeDomainError(400, 'INVALID_POLICY', 'vendorPublicKey bundle is required in runtime-license-policy.json.');
  }
  const reqStr = (k) => {
    const v = raw[k];
    if (typeof v !== 'string' || !v.trim()) {
      throw makeDomainError(400, 'INVALID_POLICY', `vendorPublicKey.${k} is required.`);
    }
    return v.trim();
  };
  for (const key of Object.keys(raw)) {
    if (/private/i.test(key)) {
      throw makeDomainError(400, 'PRIVATE_KEY_FORBIDDEN', `Private key material "${key}" must never exist in runtime policy.`);
    }
  }
  return Object.freeze({
    keyId: reqStr('keyId'),
    suiteName: typeof raw.suiteName === 'string' && raw.suiteName.trim() ? raw.suiteName.trim() : 'NGX-PQC-HYBRID-V2',
    publicFingerprint: reqStr('publicFingerprint'),
    ed25519PublicPem: reqStr('ed25519PublicPem'),
    mlDsa65PublicPem: reqStr('mlDsa65PublicPem'),
    slhDsaPublicPem: reqStr('slhDsaPublicPem'),
    x25519PublicPem: typeof raw.x25519PublicPem === 'string' && raw.x25519PublicPem.trim() ? raw.x25519PublicPem.trim() : null,
    mlKemPublicPem: typeof raw.mlKemPublicPem === 'string' && raw.mlKemPublicPem.trim() ? raw.mlKemPublicPem.trim() : null,
    hqcPublicB64: typeof raw.hqcPublicB64 === 'string' && raw.hqcPublicB64.trim() ? raw.hqcPublicB64.trim() : null,
  });
}

export function validateRuntimeLicensePolicy(raw, fallbackProjectId = '') {
  assertNoPrototypePollution(raw, 'runtimeLicensePolicy');
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw makeDomainError(400, 'INVALID_POLICY', 'runtime-license-policy.json must be a JSON object.');
  }
  if (raw.schema && raw.schema !== RUNTIME_LICENSE_POLICY_SCHEMA) {
    throw makeDomainError(
      400,
      'INVALID_POLICY_SCHEMA',
      `Unsupported runtime license policy schema "${raw.schema}".`
    );
  }
  const projectId = String(raw.projectId || fallbackProjectId || '').trim();
  if (!projectId || projectId.length > 128) {
    throw makeDomainError(400, 'INVALID_POLICY', 'runtime-license-policy.json missing valid projectId.');
  }
  const projectName = String(raw.projectName || projectId).trim().slice(0, 200);
  const requireActivation = raw.requireActivation !== false;
  const vendorPublicKey = validateVendorPublicKeyBundle(raw.vendorPublicKey);

  let licenseAuthorityUrlHint = '';
  if (typeof raw.licenseAuthorityUrlHint === 'string' && raw.licenseAuthorityUrlHint.trim()) {
    try {
      licenseAuthorityUrlHint = normalizeLicenseAuthorityUrl(raw.licenseAuthorityUrlHint, {
        allowInsecureHttp: true,
      });
    } catch {
      licenseAuthorityUrlHint = '';
    }
  }

  const allowedOriginsSet = new Set();
  if (licenseAuthorityUrlHint) {
    allowedOriginsSet.add(new URL(licenseAuthorityUrlHint).origin);
  }
  if (Array.isArray(raw.allowedAuthorityOrigins)) {
    for (const entry of raw.allowedAuthorityOrigins.slice(0, 16)) {
      if (typeof entry !== 'string' || !entry.trim()) continue;
      try {
        const clean = normalizeLicenseAuthorityUrl(entry, { allowInsecureHttp: Boolean(raw.allowInsecureHttp) });
        allowedOriginsSet.add(new URL(clean).origin);
      } catch {
        // Ignore invalid origin entries
      }
    }
  }

  const tlsSpkiPins = Array.isArray(raw.tlsSpkiPins)
    ? raw.tlsSpkiPins.map((p) => String(p || '').trim()).filter((p) => p.length >= 16).slice(0, 16)
    : [];

  const graceHoursRaw = Number(raw.safetyGraceHours);
  const graceWindowMs = Number.isFinite(graceHoursRaw) && graceHoursRaw >= 1 && graceHoursRaw <= 720
    ? Math.trunc(graceHoursRaw * 60 * 60 * 1000)
    : DEFAULTS.GRACE_WINDOW_MS;

  return Object.freeze({
    schema: RUNTIME_LICENSE_POLICY_SCHEMA,
    projectId,
    projectName,
    version: typeof raw.version === 'string' ? raw.version.trim().slice(0, 40) : '1.0.0',
    buildId: typeof raw.buildId === 'string' ? raw.buildId.trim().slice(0, 128) : null,
    requireActivation,
    activeLicenseBundled: false,
    allowOfflineForeverAfterActivation: raw.allowOfflineForeverAfterActivation !== false,
    allowInsecureHttp: Boolean(raw.allowInsecureHttp) && tlsSpkiPins.length === 0,
    allowCustomAuthorityUrl: Boolean(raw.allowCustomAuthorityUrl),
    failClosedOnColdBootTamper: raw.failClosedOnColdBootTamper !== false,
    verifyBundleIntegrityOnBoot: raw.verifyBundleIntegrityOnBoot !== false,
    licenseAuthorityUrlHint,
    allowedAuthorityOrigins: Object.freeze([...allowedOriginsSet]),
    tlsSpkiPins: Object.freeze(tlsSpkiPins),
    graceWindowMs,
    vendorPublicKey,
  });
}

export function normalizeSeatRole(rawRole) {
  if (rawRole === undefined || rawRole === null || rawRole === '') return null;
  const clean = String(rawRole).trim().toLowerCase();
  if (!clean || clean === 'auto') return null;
  if (!SEAT_ROLES.has(clean)) {
    throw makeDomainError(400, 'INVALID_SEAT_ROLE', `Invalid seatRole "${clean}". Expected single, primary, standby, or node.`);
  }
  return clean;
}

export function validateOnlineActivationInput(raw, policy, { embeddedTlsPinsPresent = false } = {}) {
  assertNoPrototypePollution(raw, 'onlineActivation');
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw makeDomainError(400, 'INVALID_BODY', 'Activation request must be a JSON object.');
  }
  const licenseKey = typeof raw.licenseKey === 'string' ? raw.licenseKey.trim() : '';
  if (!licenseKey || licenseKey.length > 128) {
    throw makeDomainError(400, 'INVALID_LICENSE_KEY', 'Install License Key (NGX-LIC-...) is required.');
  }
  const seatRole = normalizeSeatRole(raw.seatRole);
  const rawUrl = typeof raw.licenseServerUrl === 'string' && raw.licenseServerUrl.trim()
    ? raw.licenseServerUrl.trim()
    : policy.licenseAuthorityUrlHint;

  // SECURITY (C-3 / CA-H2): NEVER allow request body `raw.allowInsecureHttp` to override policy or bypass SPKI pinning!
  const hasPins = embeddedTlsPinsPresent || (Array.isArray(policy.tlsSpkiPins) && policy.tlsSpkiPins.length > 0);
  const allowInsecureHttp = Boolean(policy.allowInsecureHttp && !hasPins);
  const licenseServerUrl = normalizeLicenseAuthorityUrl(rawUrl, { allowInsecureHttp });

  const parsedTarget = new URL(licenseServerUrl);
  if (hasPins && parsedTarget.protocol !== 'https:') {
    throw makeDomainError(
      400,
      'HTTPS_PINNING_REQUIRED',
      'TLS SPKI pinning is active; HTTPS is strictly required for online activation.'
    );
  }

  // SECURITY (C-3): Restrict outbound activation to policy-pinned authority origin(s) unless explicitly allowed!
  if (
    !policy.allowCustomAuthorityUrl &&
    Array.isArray(policy.allowedAuthorityOrigins) &&
    policy.allowedAuthorityOrigins.length > 0
  ) {
    if (!policy.allowedAuthorityOrigins.includes(parsedTarget.origin)) {
      throw makeDomainError(
        403,
        'AUTHORITY_ORIGIN_NOT_ALLOWED',
        `License Server origin "${parsedTarget.origin}" does not match the policy-pinned authority origin.`
      );
    }
  }

  return {
    licenseKey,
    seatRole,
    licenseServerUrl,
    allowInsecureHttp,
  };
}

export function validateAirGapRequestInput(raw) {
  assertNoPrototypePollution(raw, 'airgapRequest');
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw makeDomainError(400, 'INVALID_BODY', 'Air-gap request input must be a JSON object.');
  }
  const licenseKey = typeof raw.licenseKey === 'string' ? raw.licenseKey.trim() : '';
  if (!licenseKey || licenseKey.length > 128) {
    throw makeDomainError(400, 'INVALID_LICENSE_KEY', 'Install License Key (NGX-LIC-...) is required to generate a .req file.');
  }
  const seatRole = normalizeSeatRole(raw.seatRole);
  // SECURITY (H-3): Never honor client `encryptToVendor: false` to prevent unauthenticated plaintext hardware extraction!
  return {
    licenseKey,
    seatRole,
    encryptToVendor: true,
  };
}

export function validateAirGapImportInput(raw) {
  assertNoPrototypePollution(raw, 'airgapImport');
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw makeDomainError(400, 'INVALID_NGXLIC', 'Imported .ngxlic license payload must be a JSON object.');
  }
  let doc = raw;
  if (typeof raw.licenseContent === 'string' && raw.licenseContent.trim()) {
    try {
      doc = JSON.parse(raw.licenseContent);
    } catch {
      throw makeDomainError(400, 'INVALID_NGXLIC_JSON', 'Uploaded .ngxlic file is not valid JSON.');
    }
    assertNoPrototypePollution(doc, 'airgapImport.licenseContent');
  } else if (raw.licenseDocument && typeof raw.licenseDocument === 'object') {
    doc = raw.licenseDocument;
  }

  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    throw makeDomainError(400, 'INVALID_NGXLIC', 'License document must be a JSON object.');
  }

  if (doc.sealedEnvelope && typeof doc.sealedEnvelope === 'object' && doc.sealedEnvelope.header) {
    return { kind: 'sealed_envelope', sealedEnvelope: doc.sealedEnvelope };
  }
  if (doc.envelope && typeof doc.envelope === 'object' && doc.envelope.header) {
    return { kind: 'sealed_envelope', sealedEnvelope: doc.envelope };
  }
  if (doc.header && doc.ciphertextB64 && doc.authTagB64) {
    return { kind: 'sealed_envelope', sealedEnvelope: doc };
  }

  const cert = doc.certificate && typeof doc.certificate === 'object' ? doc.certificate : doc;
  if (!cert.payload || typeof cert.payload !== 'object' || !cert.signatures || typeof cert.signatures !== 'object') {
    throw makeDomainError(
      400,
      'INVALID_NGXLIC',
      'License file must contain a signed activation certificate (payload + signatures) or sealedEnvelope.'
    );
  }
  if (cert.payload.schema !== LICENSE_CERT_SCHEMA) {
    throw makeDomainError(
      400,
      'INVALID_CERT_SCHEMA',
      `Unexpected certificate schema "${cert.payload.schema || ''}". Expected "${LICENSE_CERT_SCHEMA}".`
    );
  }
  return { kind: 'certificate', certificate: cert };
}

export function validatePeerSyncPayload(raw) {
  assertNoPrototypePollution(raw, 'peerLicenseSync');
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw makeDomainError(400, 'INVALID_PEER_SYNC', 'Peer license sync payload must be a JSON object.');
  }
  if (raw.schema !== REDUNDANT_PEER_SYNC_SCHEMA) {
    throw makeDomainError(
      400,
      'INVALID_PEER_SYNC_SCHEMA',
      `Expected peer license sync schema "${REDUNDANT_PEER_SYNC_SCHEMA}".`
    );
  }
  const projectId = typeof raw.projectId === 'string' ? raw.projectId.trim() : '';
  const nodeId = typeof raw.nodeId === 'string' ? raw.nodeId.trim() : '';
  if (!projectId || !nodeId) {
    throw makeDomainError(400, 'INVALID_PEER_SYNC', 'Peer sync payload requires projectId and nodeId.');
  }
  const timestampMs = Number(raw.timestampMs);
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) {
    throw makeDomainError(400, 'INVALID_PEER_SYNC', 'Peer sync payload requires valid timestampMs.');
  }
  const certificate = raw.certificate && typeof raw.certificate === 'object' ? raw.certificate : null;
  if (!certificate || !certificate.payload || !certificate.signatures) {
    throw makeDomainError(400, 'MISSING_PEER_CERT', 'Peer sync payload must include the peer signed activation certificate.');
  }
  const verifiedTagLimit = toPositiveIntOrNull(raw.verifiedTagLimit);
  const highestUnlockSeq = toNonNegativeIntOrNull(raw.highestUnlockSeq) ?? 0;

  // Optional Phase 5 Standby Sync payload: vendor-signed `license_all_seats` offline quota tokens
  const appliedUnlockTokens = [];
  if (Array.isArray(raw.appliedUnlockTokens)) {
    const seen = new Set();
    for (const item of raw.appliedUnlockTokens.slice(0, 32)) {
      const tok = typeof item === 'string'
        ? item.trim()
        : (typeof item?.rawToken === 'string' ? item.rawToken.trim() : '');
      if (!tok || tok.length > 131072 || !tok.startsWith('NGX-PQC-QUOTA-V2.')) continue;
      if (seen.has(tok)) continue;
      seen.add(tok);
      appliedUnlockTokens.push(tok);
    }
  }

  return {
    schema: REDUNDANT_PEER_SYNC_SCHEMA,
    projectId,
    nodeId,
    timestampMs,
    certificate,
    verifiedTagLimit,
    highestUnlockSeq,
    appliedUnlockTokens,
  };
}

const STRICT_QUOTA_TOKEN_RE = /^NGX-PQC-QUOTA-V2\.[0-9A-F]{12}\.[A-Za-z0-9_-]+$/;

function canonicalizeSimpleJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalizeSimpleJson).join(',')}]`;
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalizeSimpleJson(value[k])}`).join(',')}}`;
}

/**
 * Pure validator & extractor for Phase 5.1 Offline Hybrid-PQC Tag Limit Unlock Token (`NGX-PQC-QUOTA-V2...`
 * or `.ngxtagunlock` JSON wrapper containing `offlineQuotaToken` or `{ payload, signatures }`).
 */
export function validateTagLimitUnlockInput(raw) {
  assertNoPrototypePollution(raw, 'tagLimitUnlock');
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw makeDomainError(400, 'INVALID_BODY', 'Unlock tag limit request must be a JSON object.');
  }

  let candidate =
    typeof raw.offlineQuotaToken === 'string' ? raw.offlineQuotaToken.trim() :
    typeof raw.rawToken === 'string' ? raw.rawToken.trim() :
    typeof raw.token === 'string' ? raw.token.trim() :
    typeof raw.unlockContent === 'string' ? raw.unlockContent.trim() :
    '';

  if (candidate.length > 131072) {
    throw makeDomainError(413, 'TOKEN_TOO_LARGE', 'Tag limit unlock token exceeds maximum allowed size (128KB).');
  }

  // If uploaded `.ngxtagunlock` file is JSON, extract `offlineQuotaToken` or re-encode `{ payload, signatures }`
  if (candidate.startsWith('{')) {
    let parsed;
    try {
      parsed = JSON.parse(candidate);
    } catch {
      throw makeDomainError(400, 'INVALID_QUOTA_TOKEN', 'Uploaded unlock file is not valid JSON.');
    }
    assertNoPrototypePollution(parsed, 'tagLimitUnlock.json');
    if (typeof parsed?.offlineQuotaToken === 'string' && parsed.offlineQuotaToken.trim()) {
      candidate = parsed.offlineQuotaToken.trim();
    } else if (typeof parsed?.token === 'string' && parsed.token.trim()) {
      candidate = parsed.token.trim();
    } else if (parsed?.payload && parsed?.signatures) {
      const jsonBytes = Buffer.from(canonicalizeSimpleJson({ payload: parsed.payload, signatures: parsed.signatures }), 'utf8');
      const checksum = createHash('sha3-256').update(jsonBytes).digest('hex').slice(0, 12).toUpperCase();
      candidate = `NGX-PQC-QUOTA-V2.${checksum}.${jsonBytes.toString('base64url')}`;
    } else {
      throw makeDomainError(400, 'INVALID_QUOTA_TOKEN', 'Unlock JSON must contain offlineQuotaToken or signed { payload, signatures }.');
    }
  } else if (!candidate && raw.tokenDocument && typeof raw.tokenDocument === 'object') {
    const doc = raw.tokenDocument;
    if (typeof doc.offlineQuotaToken === 'string' && doc.offlineQuotaToken.trim()) {
      candidate = doc.offlineQuotaToken.trim();
    } else if (doc.payload && doc.signatures) {
      const jsonBytes = Buffer.from(canonicalizeSimpleJson({ payload: doc.payload, signatures: doc.signatures }), 'utf8');
      const checksum = createHash('sha3-256').update(jsonBytes).digest('hex').slice(0, 12).toUpperCase();
      candidate = `NGX-PQC-QUOTA-V2.${checksum}.${jsonBytes.toString('base64url')}`;
    }
  }

  const normalized = candidate.replace(/\s+/g, '');
  if (normalized.length > 131072) {
    throw makeDomainError(413, 'TOKEN_TOO_LARGE', 'Tag limit unlock token exceeds maximum allowed size (128KB).');
  }
  if (!normalized || !STRICT_QUOTA_TOKEN_RE.test(normalized)) {
    throw makeDomainError(
      400,
      'INVALID_QUOTA_TOKEN',
      'Valid Hybrid-PQC Tag Limit Unlock Token (NGX-PQC-QUOTA-V2.<checksum>.<payload>) or .ngxtagunlock file is required.'
    );
  }

  // Decode metadata strictly for scope/grantId inspection (cryptographic verification runs inside compiled Rust enforcer!)
  const parts = normalized.split('.');
  let decodedBundle = null;
  try {
    const rawBytes = Buffer.from(parts[2], 'base64url');
    const actualChecksum = createHash('sha3-256').update(rawBytes).digest('hex').slice(0, 12).toUpperCase();
    if (actualChecksum !== parts[1]) {
      throw makeDomainError(400, 'INVALID_QUOTA_TOKEN_CHECKSUM', 'Tag limit unlock token checksum mismatch (corrupted or truncated token).');
    }
    decodedBundle = JSON.parse(rawBytes.toString('utf8'));
    assertNoPrototypePollution(decodedBundle, 'tagLimitUnlock.decoded');
  } catch (err) {
    if (err?.code) throw err;
    throw makeDomainError(400, 'INVALID_QUOTA_TOKEN', 'Tag limit unlock token body is malformed.');
  }

  const payload = decodedBundle?.payload;
  if (!payload || typeof payload !== 'object') {
    throw makeDomainError(400, 'INVALID_QUOTA_TOKEN', 'Tag limit unlock token missing payload.');
  }

  return {
    rawToken: normalized,
    grantId: typeof payload.grantId === 'string' ? payload.grantId.trim() : '',
    unlockId: typeof payload.unlockId === 'string' ? payload.unlockId.trim() : '',
    unlockSeq: toPositiveIntOrNull(payload.unlockSeq),
    scope: typeof payload.scope === 'string' ? payload.scope.trim() : '',
    poNumber: typeof payload.poNumber === 'string' ? payload.poNumber.trim().slice(0, 120) : '',
    note: typeof payload.note === 'string' ? payload.note.trim().slice(0, 300) : '',
  };
}

/**
 * Build a safe UI display summary of collected native hardware signals without exposing raw sensitive identifiers.
 * Matches BOTH Rust `ngx-hw-collector` camelCase fields (`tpmEkHash`, `motherboardUuid`) and legacy aliases.
 */
export function buildSafeHardwareSummary(rawHw) {
  if (!rawHw || typeof rawHw !== 'object') {
    return {
      collected: false,
      hostname: '',
      osInfo: '',
      isVm: false,
      hypervisor: '',
      signalsPresent: {
        tpm: false,
        smbios: false,
        disk: false,
        osGuid: false,
        cpu: false,
      },
      signalCount: 0,
    };
  }
  const hasStr = (v) => typeof v === 'string' && v.trim().length > 0;
  const signalsPresent = {
    tpm: hasStr(rawHw.tpmEkHash) || hasStr(rawHw.tpmEkPubHash),
    smbios: hasStr(rawHw.motherboardUuid) || hasStr(rawHw.smbiosUuid) || hasStr(rawHw.motherboardSerial),
    disk: hasStr(rawHw.systemDiskSerial) || hasStr(rawHw.diskSerial),
    osGuid: hasStr(rawHw.osMachineGuid) || hasStr(rawHw.deviceId) || hasStr(rawHw.machineGuid),
    cpu: hasStr(rawHw.cpuSignature) || hasStr(rawHw.cpuId),
  };
  const signalCount = Object.values(signalsPresent).filter(Boolean).length;
  return {
    collected: signalCount > 0,
    hostname: String(rawHw.hostname || '').trim().slice(0, 128),
    osInfo: String(rawHw.osInfo || '').trim().slice(0, 128),
    isVm: Boolean(rawHw.isVm),
    hypervisor: String(rawHw.hypervisor || '').trim().slice(0, 64),
    signalsPresent,
    signalCount,
  };
}

export function buildAirGapRequestPayload({
  licenseKey,
  projectId,
  seatRole = null,
  buildId = null,
  nonce,
  hardware,
  clientKemPublicKeys = null,
  nowIso,
}) {
  return {
    schema: AIRGAP_REQ_SCHEMA,
    licenseKey,
    projectId,
    ...(seatRole ? { seatRole } : {}),
    ...(buildId ? { buildId } : {}),
    nonce,
    hardware,
    machineHostname: String(hardware?.hostname || '').trim().slice(0, 255),
    osInfo: String(hardware?.osInfo || '').trim().slice(0, 255),
    ...(clientKemPublicKeys ? { clientKemPublicKeys } : {}),
    generatedAt: nowIso,
  };
}
