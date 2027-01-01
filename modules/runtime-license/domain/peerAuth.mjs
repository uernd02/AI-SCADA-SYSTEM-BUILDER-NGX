// Pure Mutual LAN Peer Authentication & Anti-Replay Guard for Primary/Standby License Sync (Phase 4.2).
// Signs & verifies BOTH outbound requests AND HTTP 200 responses with HMAC-SHA256 + echoed nonce + timingSafeEqual.

import crypto from 'node:crypto';
import { DEFAULTS, DOMAIN_SEPARATORS, PEER_SYNC_AUTH_HEADERS } from './constants.mjs';

const MAX_NONCE_CACHE_SIZE = 4096;

function canonicalSignPayload({ direction = 'REQ', nodeId, method, path, bodyHashHex, timestampMs, nonce, clusterId, targetNodeId }) {
  return [
    DOMAIN_SEPARATORS.PEER_SYNC,
    direction,
    String(clusterId || '').trim(),
    String(nodeId || '').trim(),
    String(targetNodeId || '').trim(),
    String(method || 'POST').toUpperCase(),
    String(path || '/api/runtime-license/peer-sync'),
    String(timestampMs),
    String(nonce || ''),
    bodyHashHex,
  ].join('\n');
}

export function signPeerLicenseSync({
  secret,
  direction = 'REQ',
  nodeId,
  method = 'POST',
  path = '/api/runtime-license/peer-sync',
  body = '',
  timestampMs = Date.now(),
  nonce,
  clusterId = '',
  targetNodeId = '',
}) {
  const cleanSecret = String(secret || '').trim();
  if (cleanSecret.length < 16) {
    throw new Error('Cluster HMAC secret must be at least 16 characters.');
  }
  const bodyHashHex = crypto
    .createHash('sha256')
    .update(Buffer.isBuffer(body) ? body : Buffer.from(String(body || ''), 'utf8'))
    .digest('hex');
  const message = canonicalSignPayload({
    direction,
    nodeId,
    method,
    path,
    bodyHashHex,
    timestampMs,
    nonce,
    clusterId,
    targetNodeId,
  });
  return crypto.createHmac('sha256', cleanSecret).update(message, 'utf8').digest('hex');
}

/**
 * Sign an HTTP 200 peer-sync response bound to the caller's request nonce (prevents LAN MITM response spoofing!).
 */
export function buildSignedPeerSyncResponseHeaders({
  secret,
  localNodeId,
  targetNodeId,
  clusterId = '',
  path = '/api/runtime-license/peer-sync',
  body = '',
  requestNonce,
  timestampMs = Date.now(),
}) {
  const signature = signPeerLicenseSync({
    secret,
    direction: 'RES',
    nodeId: localNodeId,
    method: 'POST',
    path,
    body,
    timestampMs,
    nonce: requestNonce,
    clusterId,
    targetNodeId,
  });
  return {
    [PEER_SYNC_AUTH_HEADERS.nodeId]: String(localNodeId || '').trim(),
    [PEER_SYNC_AUTH_HEADERS.timestamp]: String(timestampMs),
    [PEER_SYNC_AUTH_HEADERS.nonce]: String(requestNonce || ''),
    [PEER_SYNC_AUTH_HEADERS.signature]: signature,
    ...(clusterId ? { [PEER_SYNC_AUTH_HEADERS.clusterId]: String(clusterId).trim() } : {}),
    ...(targetNodeId ? { [PEER_SYNC_AUTH_HEADERS.targetNodeId]: String(targetNodeId).trim() } : {}),
  };
}

/**
 * Verify an HTTP 200 peer-sync response HMAC, responder nodeId, clusterId, timestamp, and echoed request nonce.
 */
export function verifySignedPeerSyncResponse({
  secret,
  expectedPeerNodeId,
  expectedLocalNodeId,
  expectedClusterId = '',
  expectedNonce,
  path = '/api/runtime-license/peer-sync',
  body = '',
  headers = {},
  windowMs = DEFAULTS.PEER_REPLAY_WINDOW_MS,
  nowMs = Date.now(),
}) {
  const cleanSecret = String(secret || '').trim();
  if (cleanSecret.length < 16) {
    return { ok: false, code: 'MISSING_CLUSTER_SECRET', reason: 'Cluster HMAC secret is not configured.' };
  }
  const getHdr = (name) => {
    const val = headers?.[name] ?? headers?.[name.toLowerCase()];
    return typeof val === 'string' ? val.trim() : '';
  };

  const responderNodeId = getHdr(PEER_SYNC_AUTH_HEADERS.nodeId);
  const tsRaw = getHdr(PEER_SYNC_AUTH_HEADERS.timestamp);
  const echoedNonce = getHdr(PEER_SYNC_AUTH_HEADERS.nonce);
  const sigHex = getHdr(PEER_SYNC_AUTH_HEADERS.signature);
  const clusterId = getHdr(PEER_SYNC_AUTH_HEADERS.clusterId);
  const targetNodeId = getHdr(PEER_SYNC_AUTH_HEADERS.targetNodeId);

  if (!responderNodeId || !tsRaw || !echoedNonce || !sigHex) {
    return { ok: false, code: 'MISSING_RESPONSE_AUTH_HEADERS', reason: 'Peer sync response missing HMAC authentication headers.' };
  }
  if (!/^[a-f0-9]{64}$/i.test(sigHex)) {
    return { ok: false, code: 'INVALID_RESPONSE_SIGNATURE', reason: 'Malformed peer sync response HMAC.' };
  }
  if (expectedPeerNodeId && responderNodeId !== String(expectedPeerNodeId).trim()) {
    return { ok: false, code: 'RESPONSE_NODE_MISMATCH', reason: 'Peer sync response nodeId mismatch.' };
  }
  if (expectedLocalNodeId && targetNodeId !== String(expectedLocalNodeId).trim()) {
    return { ok: false, code: 'RESPONSE_TARGET_MISMATCH', reason: 'Peer sync response targetNodeId mismatch.' };
  }
  if (expectedClusterId && clusterId !== String(expectedClusterId).trim()) {
    return { ok: false, code: 'RESPONSE_CLUSTER_MISMATCH', reason: 'Peer sync response clusterId mismatch.' };
  }
  if (!expectedNonce || echoedNonce !== expectedNonce) {
    return { ok: false, code: 'RESPONSE_NONCE_MISMATCH', reason: 'Peer sync response nonce does not match request nonce.' };
  }

  const timestampMs = Number(tsRaw);
  if (!Number.isFinite(timestampMs) || Math.abs(nowMs - timestampMs) > windowMs) {
    return { ok: false, code: 'RESPONSE_TIMESTAMP_OUT_OF_WINDOW', reason: 'Peer sync response timestamp outside replay window.' };
  }

  const expectedHex = signPeerLicenseSync({
    secret: cleanSecret,
    direction: 'RES',
    nodeId: responderNodeId,
    method: 'POST',
    path,
    body,
    timestampMs,
    nonce: echoedNonce,
    clusterId,
    targetNodeId,
  });

  const a = Buffer.from(sigHex.toLowerCase(), 'hex');
  const b = Buffer.from(expectedHex.toLowerCase(), 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, code: 'INVALID_RESPONSE_SIGNATURE', reason: 'Peer sync response HMAC verification failed.' };
  }

  return { ok: true, responderNodeId, timestampMs };
}

export function createPeerSyncReplayGuard({ windowMs = DEFAULTS.PEER_REPLAY_WINDOW_MS } = {}) {
  const seenNonces = new Map();
  const safeWindowMs = Number.isFinite(windowMs) && windowMs >= 5000 ? Math.trunc(windowMs) : DEFAULTS.PEER_REPLAY_WINDOW_MS;

  function pruneExpired(nowMs) {
    for (const [k, exp] of seenNonces.entries()) {
      if (exp <= nowMs) seenNonces.delete(k);
    }
    while (seenNonces.size > MAX_NONCE_CACHE_SIZE) {
      const firstKey = seenNonces.keys().next().value;
      seenNonces.delete(firstKey);
    }
  }

  function verify({
    secret,
    expectedNodeIds = [],
    expectedClusterId = '',
    expectedTargetNodeId = '',
    method = 'POST',
    path = '/api/runtime-license/peer-sync',
    body = '',
    headers = {},
    nowMs = Date.now(),
  }) {
    const cleanSecret = String(secret || '').trim();
    if (cleanSecret.length < 16) {
      return { ok: false, code: 'MISSING_CLUSTER_SECRET', reason: 'Cluster HMAC secret is not configured.' };
    }

    // Fail-closed when peer allowlist is empty (RT-M3)
    if (!Array.isArray(expectedNodeIds) || expectedNodeIds.length === 0) {
      return { ok: false, code: 'NO_CONFIGURED_PEERS', reason: 'No redundancy peer nodes are configured in allowlist.' };
    }

    const getHdr = (name) => {
      const val = headers?.[name] ?? headers?.[name.toLowerCase()];
      return typeof val === 'string' ? val.trim() : '';
    };

    const nodeId = getHdr(PEER_SYNC_AUTH_HEADERS.nodeId);
    const tsRaw = getHdr(PEER_SYNC_AUTH_HEADERS.timestamp);
    const nonce = getHdr(PEER_SYNC_AUTH_HEADERS.nonce);
    const sigHex = getHdr(PEER_SYNC_AUTH_HEADERS.signature);
    const clusterId = getHdr(PEER_SYNC_AUTH_HEADERS.clusterId);
    const targetNodeId = getHdr(PEER_SYNC_AUTH_HEADERS.targetNodeId);

    if (!nodeId || !tsRaw || !nonce || !sigHex) {
      return { ok: false, code: 'MISSING_AUTH_HEADERS', reason: 'Missing required peer license sync HMAC headers.' };
    }
    if (!/^[a-f0-9]{64}$/i.test(sigHex)) {
      return { ok: false, code: 'INVALID_SIGNATURE_FORMAT', reason: 'Malformed peer HMAC signature.' };
    }
    if (nonce.length < 16 || nonce.length > 128) {
      return { ok: false, code: 'INVALID_NONCE', reason: 'Peer nonce length out of bounds.' };
    }

    const timestampMs = Number(tsRaw);
    if (!Number.isFinite(timestampMs) || Math.abs(nowMs - timestampMs) > safeWindowMs) {
      return { ok: false, code: 'TIMESTAMP_OUT_OF_WINDOW', reason: 'Peer license sync timestamp outside replay window.' };
    }

    if (expectedClusterId && clusterId !== String(expectedClusterId).trim()) {
      return { ok: false, code: 'CLUSTER_ID_MISMATCH', reason: 'Peer clusterId does not match local cluster.' };
    }
    // Strictly require targetNodeId when expectedTargetNodeId is configured (RT-M3)
    if (expectedTargetNodeId && targetNodeId !== String(expectedTargetNodeId).trim()) {
      return { ok: false, code: 'TARGET_NODE_MISMATCH', reason: 'Peer sync message missing or mismatched targetNodeId.' };
    }
    if (!expectedNodeIds.includes(nodeId)) {
      return { ok: false, code: 'UNKNOWN_PEER_NODE', reason: `Peer node "${nodeId}" is not in configured cluster allowlist.` };
    }

    const expectedHex = signPeerLicenseSync({
      secret: cleanSecret,
      direction: 'REQ',
      nodeId,
      method,
      path,
      body,
      timestampMs,
      nonce,
      clusterId,
      targetNodeId,
    });

    const a = Buffer.from(sigHex.toLowerCase(), 'hex');
    const b = Buffer.from(expectedHex.toLowerCase(), 'hex');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return { ok: false, code: 'INVALID_SIGNATURE', reason: 'Peer license sync HMAC signature verification failed.' };
    }

    pruneExpired(nowMs);
    const replayKey = `${nodeId}:${nonce}`;
    if (seenNonces.has(replayKey)) {
      return { ok: false, code: 'REPLAY_DETECTED', reason: 'Duplicate peer license sync nonce rejected.' };
    }
    seenNonces.set(replayKey, nowMs + safeWindowMs * 2);

    return {
      ok: true,
      nodeId,
      clusterId,
      timestampMs,
      nonce,
    };
  }

  return Object.freeze({ verify });
}
