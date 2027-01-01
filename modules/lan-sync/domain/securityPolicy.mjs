// LAN Sync Module — Pure Security Policy (ZERO I/O)
// Enforces private LAN/loopback IP allowlisting, URL validation, filename safety, and RBAC rules.

import {
  SAFE_ASSET_RELPATH_RE,
  SAFE_PROTOCOL_FILENAME_RE,
  SYNC_LIMITS,
} from './contracts.mjs';

export function normalizeRemoteIp(rawAddress) {
  if (typeof rawAddress !== 'string') return '';
  let addr = rawAddress.trim().toLowerCase();
  if (addr.startsWith('::ffff:')) {
    addr = addr.slice(7);
  }
  const zoneIdx = addr.indexOf('%');
  if (zoneIdx !== -1) {
    addr = addr.slice(0, zoneIdx);
  }
  return addr;
}

export function isLoopbackIp(rawAddress) {
  const ip = normalizeRemoteIp(rawAddress);
  if (!ip) return false;
  if (ip === '::1' || ip === 'localhost') return true;
  if (ip.startsWith('127.')) {
    const parts = ip.split('.').map(Number);
    return parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255);
  }
  return false;
}

export function isPrivateLanIp(rawAddress) {
  const ip = normalizeRemoteIp(rawAddress);
  if (!ip) return false;
  if (isLoopbackIp(ip)) return true;

  // IPv4 RFC 1918 + RFC 3927 link-local
  const ipv4Parts = ip.split('.');
  if (ipv4Parts.length === 4 && ipv4Parts.every((p) => /^\d{1,3}$/.test(p))) {
    const [a, b, c, d] = ipv4Parts.map(Number);
    if ([a, b, c, d].some((n) => n < 0 || n > 255)) return false;
    if (a === 10) return true;                          // 10.0.0.0/8
    if (a === 172 && b >= 16 && b <= 31) return true;   // 172.16.0.0/12
    if (a === 192 && b === 168) return true;            // 192.168.0.0/16
    // Block 169.254.0.0/16 (APIPA / AWS/GCP/Azure IMDS cloud metadata 169.254.169.254)
    return false;
  }

  // IPv6 Unique Local (fc00::/7) and Link-Local (fe80::/10)
  if (ip.includes(':')) {
    if (ip.startsWith('fc') || ip.startsWith('fd')) return true;
    if (ip.startsWith('fe8') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb')) return true;
  }
  return false;
}

export function validatePeerUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { ok: false, reason: 'Peer URL is required.' };
  }
  let candidate = rawUrl.trim();
  if (!/^https?:\/\//i.test(candidate)) {
    candidate = `http://${candidate}`;
  }
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, reason: 'Malformed peer URL.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: 'Peer URL must use http:// or https://.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'Credentials must not be embedded in peer URL.' };
  }
  const hostname = normalizeRemoteIp(parsed.hostname.replace(/^\[|\]$/g, ''));
  const isLocalHostname = hostname === 'localhost' || hostname.endsWith('.local') || /^[a-z0-9][a-z0-9-]{0,62}$/i.test(hostname);
  if (!isPrivateLanIp(hostname) && !isLocalHostname) {
    return { ok: false, reason: `Peer host "${hostname}" is not a private Wi-Fi/LAN address.` };
  }
  const port = parsed.port ? Number(parsed.port) : (parsed.protocol === 'https:' ? 443 : SYNC_LIMITS.DEFAULT_SYNC_PORT);
  if (!Number.isInteger(port) || port < 1 || port > SYNC_LIMITS.MAX_PORT) {
    return { ok: false, reason: `Invalid peer port: ${port}` };
  }
  const normalizedUrl = `${parsed.protocol}//${parsed.hostname}:${port}`;
  return { ok: true, normalizedUrl, host: hostname, port };
}

export function validateSyncSecret(secret) {
  if (typeof secret !== 'string') {
    return { ok: false, reason: 'Sync secret must be a string.' };
  }
  const trimmed = secret.trim();
  if (trimmed.length < SYNC_LIMITS.MIN_SECRET_LENGTH) {
    return { ok: false, reason: `Sync secret must be at least ${SYNC_LIMITS.MIN_SECRET_LENGTH} characters.` };
  }
  if (trimmed.length > SYNC_LIMITS.MAX_SECRET_LENGTH) {
    return { ok: false, reason: `Sync secret must be at most ${SYNC_LIMITS.MAX_SECRET_LENGTH} characters.` };
  }
  return { ok: true, secret: trimmed };
}

export function validateNodeName(rawName) {
  const clean = String(rawName || '').trim().replace(/[\x00-\x1f]/g, '');
  if (!clean || clean.length > SYNC_LIMITS.MAX_PEER_NAME_LENGTH) {
    return { ok: false, reason: `Node name must be 1-${SYNC_LIMITS.MAX_PEER_NAME_LENGTH} characters.` };
  }
  return { ok: true, name: clean };
}

export function validatePort(rawPort) {
  const n = Number(rawPort);
  if (!Number.isInteger(n) || n < SYNC_LIMITS.MIN_PORT || n > SYNC_LIMITS.MAX_PORT) {
    return { ok: false, reason: `Port must be an integer between ${SYNC_LIMITS.MIN_PORT} and ${SYNC_LIMITS.MAX_PORT}.` };
  }
  return { ok: true, port: n };
}

export function isSafeProtocolFilename(filename) {
  return typeof filename === 'string' && SAFE_PROTOCOL_FILENAME_RE.test(filename) && !filename.includes('..');
}

export function isSafeAssetRelPath(relPath) {
  return typeof relPath === 'string' && SAFE_ASSET_RELPATH_RE.test(relPath) && !relPath.includes('..');
}

const ALLOWED_LOCAL_SYNC_MUTATION_ROLES = Object.freeze(new Set([
  'admin',
  'administrator',
  'engineer',
  'publisher',
]));

export function canMutateLocalSyncConfig(roleOrSession) {
  if (roleOrSession && typeof roleOrSession === 'object') {
    if (roleOrSession.is_admin === true || roleOrSession.is_admin === 1) return true;
    const role = String(roleOrSession.roleName || roleOrSession.role || '').trim().toLowerCase();
    return ALLOWED_LOCAL_SYNC_MUTATION_ROLES.has(role);
  }
  const role = String(roleOrSession || '').trim().toLowerCase();
  return ALLOWED_LOCAL_SYNC_MUTATION_ROLES.has(role);
}
