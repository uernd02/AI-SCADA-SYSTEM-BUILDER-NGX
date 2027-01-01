// Pure Domain Security: HMAC-SHA256 Signing, Replay Protection & SSRF URL Allowlisting
// ZERO I/O, ZERO external dependencies (node:crypto ONLY).

import crypto from 'node:crypto';

export const CLUSTER_AUTH_HEADERS = Object.freeze({
  nodeId: 'x-cluster-node-id',
  timestamp: 'x-cluster-timestamp',
  nonce: 'x-cluster-nonce',
  signature: 'x-cluster-signature',
  clusterId: 'x-ngx-cluster-id',
  targetNodeId: 'x-ngx-cluster-target',
});

const NONCE_RE = /^[A-Za-z0-9_-]{12,128}$/;
const HEX64_RE = /^[0-9a-f]{64}$/i;
const MIN_SECRET_LENGTH = 16;
const BLOCKED_METADATA_HOSTS = new Set([
  'metadata.google.internal',
  'metadata.goog',
  'metadata.azure.internal',
  'metadata',
  'instance-data',
]);

const BLOCKED_METADATA_SUFFIXES = [
  '.metadata.google.internal',
  '.metadata.goog',
  '.metadata.azure.internal',
];

function parseIpv4Octets(raw) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(raw);
  if (!m) return null;
  const octets = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return octets;
}

function isBlockedIpv4Octets(b0, b1, b2, b3) {
  // Unspecified address range (0.0.0.0/8)
  if (b0 === 0) return true;
  // IPv4 link-local & AWS/GCP/Azure IMDS range (169.254.0.0/16)
  if (b0 === 169 && b1 === 254) return true;
  // Alibaba Cloud IMDS endpoint (100.100.100.200)
  if (b0 === 100 && b1 === 100 && b2 === 100 && b3 === 200) return true;
  return false;
}

function parseIpv6SegmentList(segmentStr, allowEmbeddedIpv4) {
  if (!segmentStr) return [];
  const tokens = segmentStr.split(':');
  const groups = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (!tok) return null;
    if (tok.includes('.')) {
      if (!allowEmbeddedIpv4 || i !== tokens.length - 1) return null;
      const v4 = parseIpv4Octets(tok);
      if (!v4) return null;
      groups.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
    } else {
      if (!/^[0-9a-f]{1,4}$/i.test(tok)) return null;
      groups.push(parseInt(tok, 16));
    }
  }
  return groups;
}

/**
 * Canonically expands any valid IPv6 literal (compressed `::`, leading zeros,
 * uncompressed 8-group form, or dotted-quad embedded IPv4 suffix) into 8 16-bit integers.
 * Pure domain parser (zero I/O, zero non-crypto imports).
 */
function parseIpv6Groups(raw) {
  if (typeof raw !== 'string' || !raw.includes(':')) return null;
  const halves = raw.split('::');
  if (halves.length > 2) return null;

  if (halves.length === 1) {
    const groups = parseIpv6SegmentList(halves[0], true);
    return groups && groups.length === 8 ? groups : null;
  }

  const [leftStr, rightStr] = halves;
  const leftGroups = parseIpv6SegmentList(leftStr, false);
  if (!leftGroups) return null;
  const rightGroups = parseIpv6SegmentList(rightStr, true);
  if (!rightGroups) return null;

  const missing = 8 - (leftGroups.length + rightGroups.length);
  if (missing < 1) return null;

  return [...leftGroups, ...new Array(missing).fill(0), ...rightGroups];
}

export function isBlockedSsrfHostname(rawHostname) {
  if (typeof rawHostname !== 'string') return true;
  let host = rawHostname.trim().toLowerCase();
  if (!host) return true;
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1);
  }
  const zoneIdx = host.indexOf('%');
  if (zoneIdx !== -1) {
    host = host.slice(0, zoneIdx);
  }
  host = host.replace(/\.+$/, '');
  if (!host) return true;

  if (BLOCKED_METADATA_HOSTS.has(host)) return true;
  for (const suffix of BLOCKED_METADATA_SUFFIXES) {
    if (host.endsWith(suffix)) return true;
  }

  // IPv4 literal check (private LAN 10/8, 172.16/12, 192.168/16 & loopback 127.0.0.1 remain allowed)
  const v4 = parseIpv4Octets(host);
  if (v4) {
    return isBlockedIpv4Octets(v4[0], v4[1], v4[2], v4[3]);
  }

  // Canonical 8-group IPv6 literal check (defeats ::, leading-zero, uncompressed, and embedded IPv4 bypasses)
  const v6 = parseIpv6Groups(host);
  if (v6) {
    // Unspecified IPv6 (::, ::0, 0:0::0, 0:0:0:0:0:0:0:0)
    if (v6.every((g) => g === 0)) return true;

    // Loopback (::1) remains explicitly allowed for local cluster nodes; must precede ::/96 check
    if (
      v6[0] === 0 && v6[1] === 0 && v6[2] === 0 && v6[3] === 0 &&
      v6[4] === 0 && v6[5] === 0 && v6[6] === 0 && v6[7] === 1
    ) {
      return false;
    }

    // IPv6 link-local range (fe80::/10 => 0xfe80..0xfebf)
    if ((v6[0] & 0xffc0) === 0xfe80) return true;

    // AWS IPv6 IMDSv2 endpoint (fd00:ec2::254)
    if (
      v6[0] === 0xfd00 && v6[1] === 0x0ec2 &&
      v6[2] === 0 && v6[3] === 0 && v6[4] === 0 &&
      v6[5] === 0 && v6[6] === 0 && v6[7] === 0x0254
    ) {
      return true;
    }

    // Embedded IPv4 transition prefixes:
    //   - IPv4-mapped:     ::ffff:0:0/96   (0:0:0:0:0:ffff:xxxx:xxxx)
    //   - IPv4-compatible: ::/96           (0:0:0:0:0:0:xxxx:xxxx; :: and ::1 handled above)
    //   - IPv4-translated: ::ffff:0:0:0/96 (0:0:0:0:ffff:0:xxxx:xxxx)
    //   - NAT64:           64:ff9b::/96    (0064:ff9b:0:0:0:0:xxxx:xxxx)
    const isIpv4Mapped =
      v6[0] === 0 && v6[1] === 0 && v6[2] === 0 && v6[3] === 0 && v6[4] === 0 && v6[5] === 0xffff;
    const isIpv4Compat =
      v6[0] === 0 && v6[1] === 0 && v6[2] === 0 && v6[3] === 0 && v6[4] === 0 && v6[5] === 0;
    const isIpv4Translated =
      v6[0] === 0 && v6[1] === 0 && v6[2] === 0 && v6[3] === 0 && v6[4] === 0xffff && v6[5] === 0;
    const isNat64 =
      v6[0] === 0x0064 && v6[1] === 0xff9b && v6[2] === 0 && v6[3] === 0 && v6[4] === 0 && v6[5] === 0;

    if (isIpv4Mapped || isIpv4Compat || isIpv4Translated || isNat64) {
      const b0 = (v6[6] >> 8) & 0xff;
      const b1 = v6[6] & 0xff;
      const b2 = (v6[7] >> 8) & 0xff;
      const b3 = v6[7] & 0xff;
      return isBlockedIpv4Octets(b0, b1, b2, b3);
    }
  }

  return false;
}

export function sha256Hex(input) {
  const data = input === undefined || input === null ? '' : input;
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function signClusterMessage({
  secret,
  nodeId,
  method,
  path,
  body = '',
  timestampMs,
  nonce,
  clusterId = '',
  targetNodeId = '',
}) {
  if (typeof secret !== 'string' || secret.length < MIN_SECRET_LENGTH) {
    throw new Error(`Cluster secret must be a string of at least ${MIN_SECRET_LENGTH} characters`);
  }
  if (typeof nodeId !== 'string' || !nodeId.trim()) {
    throw new Error('nodeId is required for signing');
  }
  if (typeof method !== 'string' || !method.trim()) {
    throw new Error('method is required for signing');
  }
  if (typeof path !== 'string' || !path.trim()) {
    throw new Error('path is required for signing');
  }
  if (!Number.isFinite(Number(timestampMs))) {
    throw new Error('timestampMs must be a finite number');
  }
  if (typeof nonce !== 'string' || !NONCE_RE.test(nonce)) {
    throw new Error('nonce must match /^[A-Za-z0-9_-]{12,128}$/');
  }

  const cleanClusterId = typeof clusterId === 'string' ? clusterId.trim() : '';
  const cleanTargetNodeId = typeof targetNodeId === 'string' ? targetNodeId.trim() : '';

  const fields = [
    method.trim().toUpperCase(),
    path,
    nodeId,
    String(timestampMs),
    nonce,
    sha256Hex(body),
  ];
  if (cleanClusterId || cleanTargetNodeId) {
    fields.push(cleanClusterId, cleanTargetNodeId);
  }

  const canonical = fields.join('\n');

  return crypto.createHmac('sha256', secret).update(canonical, 'utf8').digest('hex');
}

function readHeader(headers, targetLower) {
  if (!headers || typeof headers !== 'object') return undefined;
  if (typeof headers.get === 'function') {
    const val = headers.get(targetLower);
    return val === null ? undefined : val;
  }
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === targetLower) {
      const val = headers[key];
      return Array.isArray(val) ? val[0] : val;
    }
  }
  return undefined;
}

export function createReplayGuard({ windowMs = 30000, maxNonces = 10000 } = {}) {
  const safeWindowMs = Number.isFinite(windowMs) && windowMs > 0 ? Math.trunc(windowMs) : 30000;
  const safeMaxNonces = Number.isInteger(maxNonces) && maxNonces > 0 ? maxNonces : 10000;
  const seenNonces = new Map();

  function prune(nowMs) {
    for (const [key, expiresAtMs] of seenNonces) {
      if (expiresAtMs <= nowMs) {
        seenNonces.delete(key);
      }
    }
  }

  function verify({
    secret,
    expectedNodeIds,
    expectedClusterId = null,
    expectedTargetNodeId = null,
    method,
    path,
    body = '',
    headers,
    nowMs = Date.now(),
  }) {
    if (typeof secret !== 'string' || secret.length < MIN_SECRET_LENGTH) {
      return {
        ok: false,
        code: 'INVALID_SECRET',
        reason: `Cluster secret is missing or shorter than ${MIN_SECRET_LENGTH} characters`,
      };
    }

    const nodeId = readHeader(headers, CLUSTER_AUTH_HEADERS.nodeId);
    const tsRaw = readHeader(headers, CLUSTER_AUTH_HEADERS.timestamp);
    const nonce = readHeader(headers, CLUSTER_AUTH_HEADERS.nonce);
    const signature = readHeader(headers, CLUSTER_AUTH_HEADERS.signature);
    const hdrClusterId = String(readHeader(headers, CLUSTER_AUTH_HEADERS.clusterId) || '').trim();
    const hdrTargetNodeId = String(readHeader(headers, CLUSTER_AUTH_HEADERS.targetNodeId) || '').trim();

    if (
      typeof nodeId !== 'string' || !nodeId.trim() ||
      tsRaw === undefined || tsRaw === null || String(tsRaw).trim() === '' ||
      typeof nonce !== 'string' || !nonce.trim() ||
      typeof signature !== 'string' || !signature.trim()
    ) {
      return {
        ok: false,
        code: 'MISSING_HEADERS',
        reason: 'Required cluster authentication headers are missing',
      };
    }

    const allowedNodes = expectedNodeIds instanceof Set
      ? expectedNodeIds
      : new Set(Array.isArray(expectedNodeIds) ? expectedNodeIds : []);
    if (allowedNodes.size === 0 || !allowedNodes.has(nodeId)) {
      return {
        ok: false,
        code: 'UNKNOWN_NODE',
        reason: `Node "${nodeId}" is not in the expected cluster member list`,
      };
    }

    if (expectedClusterId && hdrClusterId !== String(expectedClusterId).trim()) {
      return {
        ok: false,
        code: 'CLUSTER_ID_MISMATCH',
        reason: `Header clusterId "${hdrClusterId || '(missing)'}" does not match expected cluster`,
      };
    }

    if (expectedTargetNodeId && hdrTargetNodeId !== String(expectedTargetNodeId).trim()) {
      return {
        ok: false,
        code: 'TARGET_NODE_MISMATCH',
        reason: `Header targetNodeId "${hdrTargetNodeId || '(missing)'}" does not match local node`,
      };
    }

    const tsText = String(tsRaw).trim();
    if (!/^\d+$/.test(tsText)) {
      return {
        ok: false,
        code: 'INVALID_TIMESTAMP',
        reason: 'Timestamp header must be an epoch millisecond integer',
      };
    }
    const timestampMs = Number(tsText);
    if (!Number.isFinite(timestampMs) || Math.abs(nowMs - timestampMs) > safeWindowMs) {
      return {
        ok: false,
        code: 'TIMESTAMP_OUT_OF_WINDOW',
        reason: `Timestamp drift exceeds replay window (${safeWindowMs}ms)`,
      };
    }

    if (!NONCE_RE.test(nonce)) {
      return {
        ok: false,
        code: 'INVALID_NONCE',
        reason: 'Nonce header does not match required format',
      };
    }

    const sigTrimmed = signature.trim();
    if (!HEX64_RE.test(sigTrimmed)) {
      return {
        ok: false,
        code: 'INVALID_SIGNATURE',
        reason: 'Signature format is invalid',
      };
    }

    // Verify cryptographic HMAC BEFORE reading or mutating the replay nonce table
    // so unauthenticated traffic can never poison or evict legitimate nonces.
    const expectedHex = signClusterMessage({
      secret,
      nodeId,
      method,
      path,
      body,
      timestampMs,
      nonce,
      clusterId: hdrClusterId,
      targetNodeId: hdrTargetNodeId,
    });
    const receivedBuf = Buffer.from(sigTrimmed, 'hex');
    const expectedBuf = Buffer.from(expectedHex, 'hex');
    if (receivedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(receivedBuf, expectedBuf)) {
      return {
        ok: false,
        code: 'INVALID_SIGNATURE',
        reason: 'HMAC-SHA256 signature verification failed',
      };
    }

    // Authenticated request: now enforce bounded TTL replay protection without ever evicting unexpired nonces.
    prune(nowMs);
    const replayKey = `${nodeId}:${nonce}`;
    if (seenNonces.has(replayKey)) {
      return {
        ok: false,
        code: 'REPLAY_DETECTED',
        reason: 'Duplicate nonce detected within replay window',
      };
    }

    if (seenNonces.size >= safeMaxNonces) {
      return {
        ok: false,
        code: 'REPLAY_CACHE_SATURATED',
        reason: 'Replay protection nonce cache is full of unexpired entries',
      };
    }

    // Store expiry past both nowMs and future-skewed timestampMs so future timestamps cannot be replayed after early eviction.
    seenNonces.set(replayKey, Math.max(nowMs, timestampMs) + safeWindowMs);

    return {
      ok: true,
      nodeId,
      timestampMs,
      ...(hdrClusterId ? { clusterId: hdrClusterId } : {}),
      ...(hdrTargetNodeId ? { targetNodeId: hdrTargetNodeId } : {}),
    };
  }

  return {
    verify,
    size: () => seenNonces.size,
    clear: () => seenNonces.clear(),
  };
}

function parseSafeOrigin(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  const trimmed = rawUrl.trim();
  if (/^https?:\/\/[^/]*@/.test(trimmed)) return null;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  if (isBlockedSsrfHostname(parsed.hostname)) return null;
  return parsed.origin;
}

export function isAllowedClusterUrl(candidateUrl, allowedUrls) {
  const candidateOrigin = parseSafeOrigin(candidateUrl);
  if (!candidateOrigin) return false;

  const allowedOrigins = new Set();
  if (allowedUrls && typeof allowedUrls[Symbol.iterator] === 'function' && typeof allowedUrls !== 'string') {
    for (const item of allowedUrls) {
      const origin = parseSafeOrigin(item);
      if (origin) allowedOrigins.add(origin);
    }
  }
  return allowedOrigins.has(candidateOrigin);
}

export function allowedPeerOrigins(config, { includeSyncUrls = false } = {}) {
  const origins = new Set();
  if (!config || !Array.isArray(config.nodes)) return origins;
  for (const node of config.nodes) {
    const baseOrigin = parseSafeOrigin(node?.baseUrl);
    if (baseOrigin) origins.add(baseOrigin);
    if (includeSyncUrls) {
      const syncOrigin = parseSafeOrigin(node?.syncUrl);
      if (syncOrigin) origins.add(syncOrigin);
    }
  }
  return origins;
}
