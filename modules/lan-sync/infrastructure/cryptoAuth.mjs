// LAN Sync Module — HMAC-SHA256 Mutual Authentication & Replay Protection
// Uses Node.js built-in node:crypto ONLY (timingSafeEqual + nonce cache + timestamp skew guard).

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { LAN_SYNC_PROTOCOL_VERSION, SYNC_HEADERS, SYNC_LIMITS } from '../domain/contracts.mjs';

export function sha256Hex(input) {
  return createHash('sha256').update(input || '').digest('hex');
}

export function computeSecretHint(secret) {
  if (!secret || secret.length < SYNC_LIMITS.MIN_SECRET_LENGTH) return '';
  return createHmac('sha256', secret).update('ngx-lan-sync-discovery-hint-v1').digest('hex').slice(0, 16);
}

export function buildSigningPayload({ method, reqPath, ts, nonce, bodyBuf }) {
  const bodyHash = sha256Hex(bodyBuf || Buffer.alloc(0));
  return `${String(method || 'GET').toUpperCase()}\n${String(reqPath || '/')}\n${String(ts)}\n${String(nonce)}\n${bodyHash}`;
}

export function signSyncRequest({ secret, nodeId, nodeName, method, reqPath, bodyBuf }) {
  const ts = String(Date.now());
  const nonce = randomBytes(16).toString('hex');
  const payload = buildSigningPayload({ method, reqPath, ts, nonce, bodyBuf });
  const sig = createHmac('sha256', secret).update(payload).digest('hex');
  return {
    [SYNC_HEADERS.VERSION]: String(LAN_SYNC_PROTOCOL_VERSION),
    [SYNC_HEADERS.NODE_ID]: String(nodeId),
    [SYNC_HEADERS.NODE_NAME]: encodeURIComponent(String(nodeName || 'SCADA-PC')),
    [SYNC_HEADERS.TIMESTAMP]: ts,
    [SYNC_HEADERS.NONCE]: nonce,
    [SYNC_HEADERS.SIGNATURE]: sig,
  };
}

export function createReplayVerifier() {
  const seenNonces = new Map();

  function prune(nowMs) {
    if (seenNonces.size === 0) return;
    for (const [key, exp] of seenNonces.entries()) {
      if (exp <= nowMs) seenNonces.delete(key);
    }
    if (seenNonces.size > SYNC_LIMITS.MAX_NONCE_CACHE) {
      const overflow = seenNonces.size - SYNC_LIMITS.MAX_NONCE_CACHE;
      let i = 0;
      for (const key of seenNonces.keys()) {
        seenNonces.delete(key);
        if (++i >= overflow) break;
      }
    }
  }

  return {
    verifyRequest({ headers, method, reqPath, bodyBuf, secret }) {
      if (!secret || secret.length < SYNC_LIMITS.MIN_SECRET_LENGTH) {
        return { ok: false, status: 503, reason: 'LAN Sync secret not configured on receiver.' };
      }

      const nodeId = String(headers[SYNC_HEADERS.NODE_ID] || '').trim();
      const rawName = String(headers[SYNC_HEADERS.NODE_NAME] || '').trim();
      const tsStr = String(headers[SYNC_HEADERS.TIMESTAMP] || '').trim();
      const nonce = String(headers[SYNC_HEADERS.NONCE] || '').trim();
      const sigHex = String(headers[SYNC_HEADERS.SIGNATURE] || '').trim().toLowerCase();

      if (!nodeId || !tsStr || !nonce || !/^[a-f0-9]{64}$/.test(sigHex)) {
        return { ok: false, status: 401, reason: 'Missing or malformed LAN Sync authentication headers.' };
      }

      const tsMs = Number(tsStr);
      const nowMs = Date.now();
      if (!Number.isFinite(tsMs) || Math.abs(nowMs - tsMs) > SYNC_LIMITS.CLOCK_SKEW_MS) {
        return { ok: false, status: 401, reason: 'Sync request timestamp outside allowed ±60s window (check PC clock sync).' };
      }

      prune(nowMs);
      const nonceKey = `${nodeId}:${nonce}`;
      if (seenNonces.has(nonceKey)) {
        return { ok: false, status: 401, reason: 'Replay detected: duplicate sync nonce.' };
      }

      const expectedPayload = buildSigningPayload({ method, reqPath, ts: tsStr, nonce, bodyBuf });
      const expectedHex = createHmac('sha256', secret).update(expectedPayload).digest('hex');

      const gotBuf = Buffer.from(sigHex, 'hex');
      const expBuf = Buffer.from(expectedHex, 'hex');
      if (gotBuf.length !== expBuf.length || !timingSafeEqual(gotBuf, expBuf)) {
        return { ok: false, status: 403, reason: 'Invalid LAN Sync HMAC signature (check Shared Sync Secret).' };
      }

      seenNonces.set(nonceKey, nowMs + SYNC_LIMITS.NONCE_TTL_MS);

      let nodeName = 'Peer-PC';
      try {
        nodeName = decodeURIComponent(rawName || 'Peer-PC').slice(0, SYNC_LIMITS.MAX_PEER_NAME_LENGTH);
      } catch {
        nodeName = rawName.slice(0, SYNC_LIMITS.MAX_PEER_NAME_LENGTH) || 'Peer-PC';
      }

      return { ok: true, nodeId, nodeName };
    },
  };
}

export function signDiscoveryPacket(packetObj, secret) {
  const canonical = JSON.stringify({
    v: packetObj.v,
    nodeId: packetObj.nodeId,
    nodeName: packetObj.nodeName,
    syncPort: packetObj.syncPort,
    ts: packetObj.ts,
    hint: packetObj.hint,
  });
  return createHmac('sha256', secret).update(canonical).digest('hex');
}

export function verifyDiscoveryPacket(packetObj, secret) {
  if (!packetObj || typeof packetObj !== 'object' || !secret) return false;
  if (typeof packetObj.sig !== 'string' || !/^[a-f0-9]{64}$/.test(packetObj.sig)) return false;
  if (packetObj.hint !== computeSecretHint(secret)) return false;
  const tsMs = Number(packetObj.ts);
  if (!Number.isFinite(tsMs) || Math.abs(Date.now() - tsMs) > SYNC_LIMITS.CLOCK_SKEW_MS) return false;
  const expected = signDiscoveryPacket(packetObj, secret);
  try {
    return timingSafeEqual(Buffer.from(packetObj.sig, 'hex'), Buffer.from(expected, 'hex'));
  } catch {
    return false;
  }
}
