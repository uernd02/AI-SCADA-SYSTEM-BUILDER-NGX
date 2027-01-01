// Zero-Dependency Mutually-Authenticated LAN Peer License Sync HTTP/HTTPS Adapter (Phase 4.2).
// - Exchanges Triple-Hybrid PQC signed activation certificates between Primary & Standby over LAN ONLY.
// - Strict URL validation + post-DNS SSRF IP pinning + allowlist verification (RT-M2).
// - Mutually verifies BOTH outbound request HMAC AND HTTP 200 response HMAC + echoed nonce (RT-H4).

import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

import { DEFAULTS, PEER_SYNC_AUTH_HEADERS } from '../domain/constants.mjs';
import { isBlockedSsrfHost, validatePeerBaseUrl } from '../domain/contracts.mjs';
import { signPeerLicenseSync, verifySignedPeerSyncResponse } from '../domain/peerAuth.mjs';

const PEER_SYNC_PATH = '/api/runtime-license/peer-sync';

function isOriginInAllowlist(targetOrigin, allowedBaseUrls) {
  for (const base of allowedBaseUrls) {
    try {
      const validated = validatePeerBaseUrl(base);
      if (validated.origin === targetOrigin) return true;
    } catch {
      // Ignore malformed entry
    }
  }
  return false;
}

async function resolvePinnedPeerIp(hostname, explicitLoopback) {
  const cleanHost = String(hostname || '').trim().replace(/^\[|\]$/g, '');
  if (isBlockedSsrfHost(cleanHost, { allowLoopback: explicitLoopback })) {
    return { ok: false, code: 'SSRF_BLOCKED', error: 'Peer host is blocked by SSRF policy.' };
  }
  if (net.isIP(cleanHost)) {
    return { ok: true, address: cleanHost, family: net.isIP(cleanHost) };
  }
  try {
    const records = await dns.lookup(cleanHost, { all: true, verbatim: true });
    if (!Array.isArray(records) || records.length === 0) {
      return { ok: false, code: 'DNS_FAILED', error: 'Peer DNS resolution returned no addresses.' };
    }
    for (const rec of records) {
      if (isBlockedSsrfHost(rec.address, { allowLoopback: explicitLoopback })) {
        return { ok: false, code: 'SSRF_BLOCKED', error: 'Peer DNS resolved to a blocked SSRF address.' };
      }
    }
    return { ok: true, address: records[0].address, family: records[0].family };
  } catch {
    return { ok: false, code: 'DNS_FAILED', error: 'Peer DNS resolution failed.' };
  }
}

export function createHttpPeerLicenseSyncAdapter({
  timeoutMs = DEFAULTS.PEER_SYNC_TIMEOUT_MS,
  maxResponseBytes = DEFAULTS.MAX_BODY_BYTES,
} = {}) {
  function sendSingleRequest({
    targetUrl,
    resolvedIp,
    bodyStr,
    clusterSecret,
    localNodeId,
    targetNodeId,
    clusterId,
    reqTimeoutMs,
  }) {
    return new Promise((resolve) => {
      let parsed;
      try {
        parsed = new URL(targetUrl);
      } catch {
        resolve({ ok: false, status: 0, code: 'INVALID_PEER_URL', error: 'Invalid peer URL.' });
        return;
      }

      const timestampMs = Date.now();
      const nonce = crypto.randomBytes(16).toString('hex');
      const signPath = `${parsed.pathname}${parsed.search}`;

      let signature;
      try {
        signature = signPeerLicenseSync({
          secret: clusterSecret,
          direction: 'REQ',
          nodeId: localNodeId,
          method: 'POST',
          path: signPath,
          body: bodyStr,
          timestampMs,
          nonce,
          clusterId,
          targetNodeId,
        });
      } catch (err) {
        resolve({ ok: false, status: 0, code: 'SIGN_ERROR', error: err?.message || 'Failed to sign peer sync.' });
        return;
      }

      const bodyBuf = Buffer.from(bodyStr, 'utf8');
      const lib = parsed.protocol === 'https:' ? https : http;
      let settled = false;

      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };

      const req = lib.request(
        {
          protocol: parsed.protocol,
          hostname: parsed.hostname,
          port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
          path: signPath,
          method: 'POST',
          timeout: reqTimeoutMs,
          lookup: (host, opts, cb) => {
            if (typeof opts === 'function') {
              opts(null, resolvedIp.address, resolvedIp.family);
            } else if (opts && opts.all) {
              cb(null, [{ address: resolvedIp.address, family: resolvedIp.family }]);
            } else {
              cb(null, resolvedIp.address, resolvedIp.family);
            }
          },
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Length': String(bodyBuf.length),
            Accept: 'application/json',
            [PEER_SYNC_AUTH_HEADERS.nodeId]: localNodeId,
            [PEER_SYNC_AUTH_HEADERS.timestamp]: String(timestampMs),
            [PEER_SYNC_AUTH_HEADERS.nonce]: nonce,
            [PEER_SYNC_AUTH_HEADERS.signature]: signature,
            ...(clusterId ? { [PEER_SYNC_AUTH_HEADERS.clusterId]: clusterId } : {}),
            ...(targetNodeId ? { [PEER_SYNC_AUTH_HEADERS.targetNodeId]: targetNodeId } : {}),
          },
        },
        (res) => {
          const status = Number(res.statusCode || 0);
          if (status >= 300 && status < 400) {
            req.destroy();
            res.destroy();
            finish({ ok: false, status, code: 'REDIRECT_BLOCKED', error: 'Peer redirects are blocked.' });
            return;
          }
          const chunks = [];
          let total = 0;
          res.on('data', (chunk) => {
            if (settled) return;
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            total += buf.length;
            if (total > maxResponseBytes) {
              req.destroy();
              res.destroy();
              finish({ ok: false, status, code: 'RESPONSE_TOO_LARGE', error: 'Peer sync response exceeded limit.' });
              return;
            }
            chunks.push(buf);
          });
          res.on('end', () => {
            if (settled) return;
            const raw = total > 0 ? Buffer.concat(chunks, total).toString('utf8') : '';
            let data = null;
            try {
              data = raw.trim() ? JSON.parse(raw) : null;
            } catch {
              data = null;
            }
            if (status >= 200 && status < 300) {
              // SECURITY (RT-H4): Verify mutual HMAC-SHA256 + echoed request nonce on peer response!
              const respAuth = verifySignedPeerSyncResponse({
                secret: clusterSecret,
                expectedPeerNodeId: targetNodeId,
                expectedLocalNodeId: localNodeId,
                expectedClusterId: clusterId,
                expectedNonce: nonce,
                path: signPath,
                body: raw,
                headers: res.headers,
              });
              if (!respAuth.ok) {
                finish({
                  ok: false,
                  status,
                  code: respAuth.code || 'UNAUTHENTICATED_PEER_RESPONSE',
                  error: respAuth.reason || 'Peer sync response failed HMAC verification.',
                });
                return;
              }
              finish({ ok: true, status, data });
            } else {
              finish({
                ok: false,
                status,
                code: data?.code || `HTTP_${status}`,
                error: data?.error || `Peer returned HTTP ${status}`,
                data,
              });
            }
          });
          res.on('error', (err) => {
            finish({ ok: false, status, code: 'RESPONSE_ERROR', error: err?.message || 'Peer response error.' });
          });
        }
      );

      const timer = setTimeout(() => {
        req.destroy();
        finish({ ok: false, status: 0, code: 'TIMEOUT', error: `Peer sync timed out after ${reqTimeoutMs}ms.` });
      }, reqTimeoutMs);
      timer.unref?.();

      req.on('timeout', () => {
        req.destroy();
        finish({ ok: false, status: 0, code: 'TIMEOUT', error: `Peer sync socket timed out after ${reqTimeoutMs}ms.` });
      });
      req.on('error', (err) => {
        finish({ ok: false, status: 0, code: err?.code || 'NETWORK_ERROR', error: err?.message || 'Peer unreachable.' });
      });

      req.end(bodyBuf);
    });
  }

  async function sendPeerSync({
    peer,
    allowedBaseUrls = [],
    payload,
    clusterSecret,
    localNodeId,
    clusterId = '',
    reqTimeoutMs = timeoutMs,
  }) {
    if (!peer || (!peer.baseUrl && !peer.syncUrl)) {
      return { ok: false, status: 0, code: 'INVALID_PEER', error: 'Peer URL is missing.' };
    }
    if (!clusterSecret || String(clusterSecret).trim().length < 16) {
      return { ok: false, status: 0, code: 'MISSING_CLUSTER_SECRET', error: 'Cluster secret is missing.' };
    }

    const bodyStr = JSON.stringify(payload);
    const rawBases = [];
    if (peer.syncUrl && peer.syncUrl !== peer.baseUrl) rawBases.push(peer.syncUrl);
    if (peer.baseUrl) rawBases.push(peer.baseUrl);

    let lastResult = { ok: false, status: 0, code: 'NO_PEER_URL', error: 'No peer URL available.' };
    for (const rawBase of rawBases) {
      let validated;
      try {
        validated = validatePeerBaseUrl(rawBase);
      } catch (err) {
        lastResult = { ok: false, status: 0, code: err?.code || 'INVALID_PEER_URL', error: err?.message || 'Invalid peer URL.' };
        continue;
      }
      if (!isOriginInAllowlist(validated.origin, allowedBaseUrls)) {
        lastResult = { ok: false, status: 0, code: 'SSRF_BLOCKED', error: 'Peer URL not in configured cluster allowlist.' };
        continue;
      }
      const resolvedIp = await resolvePinnedPeerIp(validated.hostname, validated.explicitLoopback);
      if (!resolvedIp.ok) {
        lastResult = { ok: false, status: 0, code: resolvedIp.code, error: resolvedIp.error };
        continue;
      }
      const targetUrl = new URL(PEER_SYNC_PATH, validated.origin).href;
      const res = await sendSingleRequest({
        targetUrl,
        resolvedIp,
        bodyStr,
        clusterSecret,
        localNodeId,
        targetNodeId: String(peer.id || '').trim(),
        clusterId,
        reqTimeoutMs,
      });
      if (res.ok) return res;
      lastResult = res;
    }

    return lastResult;
  }

  return Object.freeze({ sendPeerSync });
}
