// Pure Domain Contracts, Validation & Hardened SSRF Guards for Mother System License Manager.
// ZERO I/O, ZERO DB, ZERO HTTP, ZERO external dependencies.

function makeDomainError(status, code, message, extra = {}) {
  const err = new Error(message);
  err.status = status;
  err.statusCode = status;
  err.code = code;
  Object.assign(err, extra);
  return err;
}

function createHttpError(status, message, extra = {}) {
  return makeDomainError(status, extra.code || 'DOMAIN_ERROR', message, extra);
}

export const FORBIDDEN_KEYS = Object.freeze(new Set(['__proto__', 'constructor', 'prototype']));
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const BUILD_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{5,95}$/;
export const VALID_ARTIFACTS = Object.freeze(new Set(['exe', 'bundle', 'wxs']));

const BLOCKED_METADATA_HOSTNAMES = new Set([
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
  'instance-data',
]);

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

export function assertNoPrototypePollution(value, pathLabel = 'body', depth = 0) {
  if (depth > 20) {
    throw createHttpError(400, `${pathLabel} exceeds maximum nesting depth.`, { code: 'PAYLOAD_TOO_DEEP' });
  }
  if (value === null || value === undefined || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertNoPrototypePollution(value[i], `${pathLabel}[${i}]`, depth + 1);
    }
    return;
  }
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw createHttpError(400, `Forbidden property "${key}" detected in ${pathLabel}.`, {
        code: 'FORBIDDEN_KEY',
      });
    }
    assertNoPrototypePollution(value[key], `${pathLabel}.${key}`, depth + 1);
  }
}

function stripHostDecorators(rawHost) {
  let clean = String(rawHost || '').trim().toLowerCase();
  if (clean.startsWith('[') && clean.endsWith(']')) {
    clean = clean.slice(1, -1);
  }
  // Strip IPv6 zone ID (e.g. fe80::1%eth0)
  const pctIdx = clean.indexOf('%');
  if (pctIdx >= 0) clean = clean.slice(0, pctIdx);
  // Strip trailing DNS root dots (e.g. metadata.google.internal.)
  clean = clean.replace(/\.+$/, '');
  return clean;
}

function parseIpv4Octets(ipStr) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ipStr);
  if (!m) return null;
  const parts = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if (parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return parts;
}

function isBlockedIpv4Octets([a, b, c, d]) {
  // 0.0.0.0/8 (unspecified / routes to loopback on POSIX)
  if (a === 0) return true;
  // 169.254.0.0/16 (link-local & AWS/Azure/GCP IMDS)
  if (a === 169 && b === 254) return true;
  // 100.100.100.200 (Alibaba Cloud metadata)
  if (a === 100 && b === 100 && c === 100 && d === 200) return true;
  return false;
}

function expandIpv6Groups(rawIp) {
  let ip = rawIp.toLowerCase();
  if (!ip.includes(':')) return null;

  // Handle dotted-quad IPv4 suffix inside IPv6 (e.g. ::ffff:169.254.169.254)
  const lastColon = ip.lastIndexOf(':');
  const tail = ip.slice(lastColon + 1);
  if (tail.includes('.')) {
    const octets = parseIpv4Octets(tail);
    if (!octets) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    ip = `${ip.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const parts = ip.split('::');
  if (parts.length > 2) return null;
  const left = parts[0] ? parts[0].split(':') : [];
  const right = parts.length === 2 && parts[1] ? parts[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if (parts.length === 1 && missing !== 0) return null;
  if (parts.length === 2 && missing < 1) return null;

  const full = [...left, ...new Array(Math.max(0, missing)).fill('0'), ...right];
  if (full.length !== 8) return null;
  const nums = [];
  for (const grp of full) {
    if (!/^[0-9a-f]{1,4}$/.test(grp)) return null;
    nums.push(parseInt(grp, 16));
  }
  return nums;
}

/**
 * Pure SSRF IP classifier — blocks metadata, link-local, unspecified, and IPv4-mapped equivalents
 * in both raw URL hostnames and post-DNS `dns.lookup()` results.
 */
export function isBlockedIpAddress(rawIp) {
  const clean = stripHostDecorators(rawIp);
  if (!clean) return true;

  const v4 = parseIpv4Octets(clean);
  if (v4) {
    return isBlockedIpv4Octets(v4);
  }

  const v6 = expandIpv6Groups(clean);
  if (v6) {
    // :: (all zeros unspecified)
    if (v6.every((g) => g === 0)) return true;
    // fe80::/10 (IPv6 link-local: 0xfe80 .. 0xfebf)
    if ((v6[0] & 0xffc0) === 0xfe80) return true;
    // fd00:ec2::254 (AWS IPv6 IMDSv2)
    if (
      v6[0] === 0xfd00 &&
      v6[1] === 0x0ec2 &&
      v6[2] === 0 &&
      v6[3] === 0 &&
      v6[4] === 0 &&
      v6[5] === 0 &&
      v6[6] === 0 &&
      v6[7] === 0x0254
    ) {
      return true;
    }
    // IPv4-mapped IPv6 (::ffff:0:0/96) or IPv4-compatible (::/96 except ::1)
    const isMapped = v6[0] === 0 && v6[1] === 0 && v6[2] === 0 && v6[3] === 0 && v6[4] === 0 && v6[5] === 0xffff;
    const isCompat = v6[0] === 0 && v6[1] === 0 && v6[2] === 0 && v6[3] === 0 && v6[4] === 0 && v6[5] === 0 && !(v6[6] === 0 && v6[7] === 1);
    if (isMapped || isCompat) {
      const mappedOctets = [(v6[6] >> 8) & 0xff, v6[6] & 0xff, (v6[7] >> 8) & 0xff, v6[7] & 0xff];
      if (isBlockedIpv4Octets(mappedOctets)) return true;
    }
  }

  return false;
}

export function isLoopbackHostname(hostname) {
  const clean = stripHostDecorators(hostname);
  if (LOOPBACK_HOSTS.has(clean)) return true;
  const v4 = parseIpv4Octets(clean);
  if (v4 && v4[0] === 127) return true;
  const v6 = expandIpv6Groups(clean);
  if (v6) {
    if (v6.slice(0, 7).every((g) => g === 0) && v6[7] === 1) return true;
    if (v6[0] === 0 && v6[1] === 0 && v6[2] === 0 && v6[3] === 0 && v6[4] === 0 && v6[5] === 0xffff) {
      if (((v6[6] >> 8) & 0xff) === 127) return true;
    }
  }
  return false;
}

/**
 * Validate and normalize the Central License Server Base URL with strict SSRF & scheme defenses.
 */
export function normalizeLicenseServerUrl(rawUrl, { allowInsecureHttp = false } = {}) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw createHttpError(400, 'licenseServerUrl is required.', { code: 'INVALID_LICENSE_SERVER_URL' });
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length > 512 || /[\x00-\x1f\x7f\s]/.test(trimmed)) {
    throw createHttpError(400, 'licenseServerUrl contains invalid characters or whitespace.', {
      code: 'INVALID_LICENSE_SERVER_URL',
    });
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw createHttpError(400, 'licenseServerUrl must be a valid http:// or https:// URL.', {
      code: 'INVALID_LICENSE_SERVER_URL',
    });
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw createHttpError(400, 'licenseServerUrl must use https:// or http:// protocol.', {
      code: 'INVALID_LICENSE_SERVER_URL',
    });
  }
  if (parsed.username || parsed.password) {
    throw createHttpError(400, 'licenseServerUrl must not embed username or password credentials.', {
      code: 'INVALID_LICENSE_SERVER_URL',
    });
  }
  if (parsed.search || parsed.hash) {
    throw createHttpError(400, 'licenseServerUrl must be a clean base URL without query or fragment.', {
      code: 'INVALID_LICENSE_SERVER_URL',
    });
  }

  const cleanHost = stripHostDecorators(parsed.hostname);
  if (!cleanHost || BLOCKED_METADATA_HOSTNAMES.has(cleanHost) || isBlockedIpAddress(cleanHost)) {
    throw createHttpError(400, `licenseServerUrl host "${cleanHost || 'empty'}" is forbidden by security policy.`, {
      code: 'FORBIDDEN_LICENSE_SERVER_HOST',
    });
  }

  if (parsed.protocol === 'http:' && !isLoopbackHostname(cleanHost) && !allowInsecureHttp) {
    throw createHttpError(
      400,
      'Non-loopback License Server URLs must use HTTPS (or explicitly enable allowInsecureHttp for trusted private LAN).',
      { code: 'HTTPS_REQUIRED' }
    );
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.protocol}//${parsed.host}${cleanPath}`;
}

export function extractNormalizedOrigin(urlStr) {
  if (!urlStr) return '';
  try {
    return new URL(urlStr).origin.toLowerCase();
  } catch {
    return '';
  }
}

export function validateAdminBearerToken(rawToken) {
  if (typeof rawToken !== 'string' || !rawToken.trim()) {
    throw createHttpError(400, 'adminApiToken must be a non-empty string.', { code: 'INVALID_ADMIN_TOKEN' });
  }
  const token = rawToken.trim();
  if (token.length < 32 || token.length > 512) {
    throw createHttpError(400, 'adminApiToken must be between 32 and 512 characters.', {
      code: 'INVALID_ADMIN_TOKEN',
    });
  }
  if (/[\x00-\x1f\x7f\r\n]/.test(token)) {
    throw createHttpError(400, 'adminApiToken contains illegal control characters.', {
      code: 'INVALID_ADMIN_TOKEN',
    });
  }
  return token;
}

export function maskSecretToken(token) {
  if (typeof token !== 'string' || token.length < 8) return '';
  return `••••••••${token.slice(-4)}`;
}

export function requireUuidParam(raw, fieldName = 'id') {
  const val = String(raw || '').trim();
  if (!UUID_RE.test(val)) {
    throw createHttpError(400, `${fieldName} must be a valid UUID.`, { code: 'INVALID_UUID' });
  }
  return val.toLowerCase();
}

export function requireBuildIdParam(raw) {
  const val = String(raw || '').trim();
  if (!BUILD_ID_RE.test(val)) {
    throw createHttpError(400, 'Invalid hardened installer buildId.', { code: 'INVALID_BUILD_ID' });
  }
  return val;
}

export function requireProjectId(raw) {
  const val = String(raw || '').trim();
  if (!val || val.length > 128 || /[\x00-\x1f\x7f\\/]/.test(val)) {
    throw createHttpError(400, 'projectId is required and must be a safe identifier.', {
      code: 'INVALID_PROJECT_ID',
    });
  }
  return val;
}

export function normalizeInstallerExportRequest(raw) {
  assertNoPrototypePollution(raw, 'installerExport');
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw createHttpError(400, 'Request body must be a JSON object.', { code: 'INVALID_BODY' });
  }
  const projectId = requireProjectId(raw.projectId);
  const rawVersion = raw.version !== undefined && raw.version !== null ? String(raw.version).trim() : '1.0.0';
  // Strictly align with packaging/hardened-installer/domain/bundlePolicy.mjs & WiX v4 numeric SemVer
  if (!/^\d+\.\d+\.\d+$/.test(rawVersion)) {
    throw createHttpError(400, 'version must follow 3-part numeric SemVer format (e.g. 1.0.0).', {
      code: 'INVALID_VERSION',
    });
  }
  const rawPublisher = raw.publisher !== undefined && raw.publisher !== null
    ? String(raw.publisher).trim()
    : 'NGX Industrial Automation';
  if (!rawPublisher || rawPublisher.length > 120) {
    throw createHttpError(400, 'publisher must be 1 to 120 characters.', { code: 'INVALID_PUBLISHER' });
  }
  const rawExportMode = String(raw.exportMode || 'standard').trim().toLowerCase();
  const exportMode = rawExportMode === 'offline' || rawExportMode === 'offline-bundle' ? 'offline' : 'standard';
  const includeCatalog = raw.includeCatalog !== false;
  const includeNativeEnforcer = raw.includeNativeEnforcer !== false;
  const allowInsecureHttp = Boolean(raw.allowInsecureHttp);
  const allowCustomAuthorityUrl = Boolean(raw.allowCustomAuthorityUrl);

  let clientActivationUrl = '';
  if (raw.clientActivationUrl !== undefined && raw.clientActivationUrl !== null) {
    if (typeof raw.clientActivationUrl !== 'string') {
      throw createHttpError(400, 'clientActivationUrl must be a string.', {
        code: 'INVALID_LICENSE_SERVER_URL',
      });
    }
    const trimmedUrl = raw.clientActivationUrl.trim();
    if (trimmedUrl) {
      // Security Boundary: apply full SSRF/scheme guard to the client-facing activation URL hint
      clientActivationUrl = normalizeLicenseServerUrl(trimmedUrl, { allowInsecureHttp });
    }
  }

  return {
    projectId,
    version: rawVersion,
    publisher: rawPublisher,
    exportMode,
    includeCatalog,
    includeNativeEnforcer,
    clientActivationUrl,
    allowCustomAuthorityUrl,
    allowInsecureHttp,
  };
}

export function sanitizeDownloadFilename(raw, fallback = 'artifact.bin') {
  const cleaned = String(raw || fallback)
    .replace(/[^\x20-\x7e]+/g, '')
    .replace(/[\x00-\x1f\x7f"\\/:*?<>|;]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 160);
  return cleaned || fallback;
}
