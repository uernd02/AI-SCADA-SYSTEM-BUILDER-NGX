// Zero-Dependency HTTP/HTTPS Peer Transport Adapter for N-Node Redundancy.
// Implements PeerTransportPort + dual-path heartbeat + state sync + snapshot + switchover + command forwarding.
// Security:
//   - Strict SSRF URL allowlist check + DNS-pinned lookup + HMAC-SHA256 signing on EVERY outbound request,
//     bounded timeout, bounded response byte cap, never rejects with unhandled errors.
//   - IEC 62443-3-3 SC-8 (Transmission Confidentiality & Integrity) / SR 4.3:
//     All HTTPS peer links unconditionally enforce TLS 1.2+ (minVersion: 'TLSv1.2') and strict server
//     certificate validation (rejectUnauthorized: true), with optional private plant CA trust anchor
//     and mutual TLS (mTLS) client certificates. Partial client cert/key configs fail closed at startup.

import crypto from 'node:crypto';
import dns from 'node:dns';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import {
  CLUSTER_AUTH_HEADERS,
  isAllowedClusterUrl,
  isBlockedSsrfHostname,
  signClusterMessage,
} from '../domain/security.mjs';

function createSsrfPinnedLookup() {
  return (hostname, options, cb) => {
    const callback = typeof options === 'function' ? options : cb;
    const opts = typeof options === 'object' && options ? options : {};
    const cleanHost = String(hostname || '').replace(/^\[|\]$/g, '');
    if (net.isIP(cleanHost)) {
      if (isBlockedSsrfHostname(cleanHost)) {
        callback(Object.assign(new Error(`Post-DNS SSRF blocked IP "${cleanHost}"`), { code: 'SSRF_BLOCKED' }));
        return;
      }
      const fam = net.isIP(cleanHost);
      return opts.all ? callback(null, [{ address: cleanHost, family: fam }]) : callback(null, cleanHost, fam);
    }
    dns.lookup(cleanHost, { all: true }, (err, addresses) => {
      if (err) return callback(err);
      if (!Array.isArray(addresses) || addresses.length === 0) {
        return callback(new Error(`Unable to resolve peer host "${cleanHost}"`));
      }
      for (const rec of addresses) {
        if (isBlockedSsrfHostname(rec.address)) {
          return callback(Object.assign(new Error(`Post-DNS SSRF blocked resolved IP "${rec.address}"`), { code: 'SSRF_BLOCKED' }));
        }
      }
      return opts.all ? callback(null, addresses) : callback(null, addresses[0].address, addresses[0].family);
    });
  };
}

const DEFAULT_TIMEOUT_MS = 2000;
const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const DEFAULT_BASE_PATH = '/api/modules/redundancy';

function normalizeBaseUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return '';
  return rawUrl.trim().replace(/\/+$/, '');
}

function buildTargetUrl(baseUrl, basePath, subPath) {
  const cleanBase = normalizeBaseUrl(baseUrl);
  if (!cleanBase) return '';
  const cleanPrefix = String(basePath || DEFAULT_BASE_PATH).replace(/\/+$/, '');
  const cleanSub = subPath.startsWith('/') ? subPath : `/${subPath}`;
  return `${cleanBase}${cleanPrefix}${cleanSub}`;
}

function collectAllowedClusterUrls(config, extraAllowedUrls = []) {
  const urls = [];
  if (Array.isArray(config?.nodes)) {
    for (const node of config.nodes) {
      if (node?.baseUrl) urls.push(node.baseUrl);
      if (node?.syncUrl) urls.push(node.syncUrl);
    }
  }
  if (Array.isArray(extraAllowedUrls)) {
    for (const u of extraAllowedUrls) {
      if (typeof u === 'string' && u.trim()) urls.push(u.trim());
    }
  }
  return urls;
}

function isNonEmptyPemOrBuffer(value) {
  if (Buffer.isBuffer(value)) return value.length > 0;
  return typeof value === 'string' && value.trim().length > 0;
}

function isNonEmptyPath(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isNonEmptyCaMaterial(value) {
  if (Array.isArray(value)) {
    return value.length > 0 && value.every((item) => isNonEmptyPemOrBuffer(item));
  }
  return isNonEmptyPemOrBuffer(value);
}

function isNonEmptyCaPath(value) {
  if (Array.isArray(value)) {
    return value.length > 0 && value.every((item) => isNonEmptyPath(item));
  }
  return isNonEmptyPath(value);
}

function readPeerTlsFileSync(filePath, label) {
  const resolvedPath = path.resolve(String(filePath).trim());
  let content;
  try {
    content = readFileSync(resolvedPath);
  } catch (err) {
    throw new Error(`Peer transport TLS fail-closed: unable to read ${label} file "${filePath}": ${err?.message || err}`);
  }
  if (!content || content.length === 0) {
    throw new Error(`Peer transport TLS fail-closed: ${label} file "${filePath}" is empty`);
  }
  return content;
}

/**
 * Resolve optional custom CA and mTLS client credentials for outbound HTTPS peer links.
 * Implements IEC 62443-3-3 SC-8 (Transmission Confidentiality & Integrity) client trust & identity.
 * Fail-closed: providing a client cert without key (or key without cert) throws immediately.
 *
 * @param {null | undefined | {
 *   caPath?: string | string[],
 *   certPath?: string,
 *   keyPath?: string,
 *   ca?: string | Buffer | Array<string | Buffer>,
 *   cert?: string | Buffer,
 *   key?: string | Buffer,
 * }} tls
 * @param {Record<string, string | undefined>} env
 * @returns {{ ca?: string | Buffer | Array<string | Buffer>, cert?: string | Buffer, key?: string | Buffer }}
 */
function resolvePeerClientTlsOptions(tls, env) {
  if (tls !== null && tls !== undefined && (typeof tls !== 'object' || Array.isArray(tls))) {
    throw new Error('TLS client configuration invalid: tls must be an object when provided');
  }

  const tlsObj = tls || {};
  const envObj = env && typeof env === 'object' ? env : {};

  const hasInlineCa = isNonEmptyCaMaterial(tlsObj.ca);
  const caPathSource = isNonEmptyCaPath(tlsObj.caPath)
    ? tlsObj.caPath
    : (isNonEmptyPath(envObj.REDUNDANCY_TLS_CA_PATH) ? envObj.REDUNDANCY_TLS_CA_PATH : null);

  const hasInlineCert = isNonEmptyPemOrBuffer(tlsObj.cert);
  const certPathSource = isNonEmptyPath(tlsObj.certPath)
    ? tlsObj.certPath
    : (isNonEmptyPath(envObj.REDUNDANCY_TLS_CERT_PATH) ? envObj.REDUNDANCY_TLS_CERT_PATH : null);
  const hasCert = hasInlineCert || Boolean(certPathSource);

  const hasInlineKey = isNonEmptyPemOrBuffer(tlsObj.key);
  const keyPathSource = isNonEmptyPath(tlsObj.keyPath)
    ? tlsObj.keyPath
    : (isNonEmptyPath(envObj.REDUNDANCY_TLS_KEY_PATH) ? envObj.REDUNDANCY_TLS_KEY_PATH : null);
  const hasKey = hasInlineKey || Boolean(keyPathSource);

  // Fail-closed: mTLS client identity requires both certificate and private key.
  if (hasCert !== hasKey) {
    throw new Error('TLS client configuration incomplete: both cert and key are required');
  }

  let ca;
  if (hasInlineCa) {
    ca = tlsObj.ca;
  } else if (caPathSource) {
    ca = Array.isArray(caPathSource)
      ? caPathSource.map((p) => readPeerTlsFileSync(p, 'ca'))
      : readPeerTlsFileSync(caPathSource, 'ca');
  }

  let cert;
  let key;
  if (hasCert && hasKey) {
    cert = hasInlineCert ? tlsObj.cert : readPeerTlsFileSync(certPathSource, 'cert');
    key = hasInlineKey ? tlsObj.key : readPeerTlsFileSync(keyPathSource, 'key');
  }

  return { ca, cert, key };
}

/**
 * Create a zero-dependency HTTP/HTTPS peer transport adapter implementing PeerTransportPort.
 *
 * @param {{
 *   getConfig?: () => Record<string, any>,
 *   config?: Record<string, any>,
 *   getSecret?: () => string,
 *   secret?: string,
 *   getLocalNodeId?: () => string,
 *   localNodeId?: string,
 *   timeoutMs?: number,
 *   maxResponseBytes?: number,
 *   basePath?: string,
 *   extraAllowedUrls?: string[],
 *   clock?: { nowMs?: () => number },
 *   tls?: {
 *     caPath?: string | string[],
 *     certPath?: string,
 *     keyPath?: string,
 *     ca?: string | Buffer | Array<string | Buffer>,
 *     cert?: string | Buffer,
 *     key?: string | Buffer,
 *   } | null,
 *   env?: Record<string, string | undefined>,
 * }} [options]
 */
export function createHttpPeerTransport({
  getConfig = null,
  config = null,
  getSecret = null,
  secret = '',
  getLocalNodeId = null,
  localNodeId = '',
  getTimeoutMs = null,
  timeoutMs = null,
  maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES,
  basePath = DEFAULT_BASE_PATH,
  extraAllowedUrls = [],
  clock = null,
  tls = null,
  env = process.env,
} = {}) {
  // Validate and load optional CA / mTLS client credentials fail-closed at startup.
  const clientTls = resolvePeerClientTlsOptions(tls, env);
  // Dedicated non-keepAlive HTTPS agent enforces IEC 62443-3-3 SC-8 TLSv1.2+ and strict
  // certificate validation on every outbound HTTPS peer call without mutating https.globalAgent.
  const httpsAgent = new https.Agent({
    keepAlive: false,
    rejectUnauthorized: true,
    minVersion: 'TLSv1.2',
    ...(clientTls.ca ? { ca: clientTls.ca } : {}),
    ...(clientTls.cert && clientTls.key ? { cert: clientTls.cert, key: clientTls.key } : {}),
  });
  const staticTimeoutMs = Number.isFinite(timeoutMs) && timeoutMs >= 100
    ? Math.trunc(timeoutMs)
    : null;
  const safeMaxBytes = Number.isFinite(maxResponseBytes) && maxResponseBytes >= 1024
    ? Math.trunc(maxResponseBytes)
    : DEFAULT_MAX_RESPONSE_BYTES;

  function resolveConfig() {
    return typeof getConfig === 'function' ? (getConfig() || {}) : (config || {});
  }

  function resolveDynamicTimeoutMs() {
    if (typeof getTimeoutMs === 'function') {
      const val = Number(getTimeoutMs());
      if (Number.isFinite(val) && val >= 100) return Math.trunc(val);
    }
    if (staticTimeoutMs !== null) return staticTimeoutMs;
    const cfg = resolveConfig();
    const hb = Number(cfg?.heartbeatIntervalMs);
    if (Number.isFinite(hb) && hb >= 200) {
      return Math.min(DEFAULT_TIMEOUT_MS, Math.max(400, Math.floor(hb * 1.5)));
    }
    return DEFAULT_TIMEOUT_MS;
  }

  function resolveSecret() {
    return String(typeof getSecret === 'function' ? (getSecret() || '') : (secret || '')).trim();
  }

  function resolveLocalNodeId() {
    return String(typeof getLocalNodeId === 'function' ? (getLocalNodeId() || '') : (localNodeId || '')).trim();
  }

  function nowMs() {
    return typeof clock?.nowMs === 'function' ? clock.nowMs() : Date.now();
  }

  function resolvePeerObject(peerOrId) {
    if (peerOrId && typeof peerOrId === 'object') {
      return peerOrId;
    }
    const id = String(peerOrId || '').trim();
    const cfg = resolveConfig();
    const found = Array.isArray(cfg?.nodes) ? cfg.nodes.find((n) => n?.id === id) : null;
    return found || null;
  }

  function sendSignedRequest(targetUrl, method, payloadObj, reqTimeoutMs = null, targetNodeId = '') {
    return new Promise((resolve) => {
      const startedPerf = performance.now();
      const effectiveTimeoutMs = Number.isFinite(reqTimeoutMs) && reqTimeoutMs >= 100
        ? Math.trunc(reqTimeoutMs)
        : resolveDynamicTimeoutMs();
      const cfg = resolveConfig();
      const allowedUrls = collectAllowedClusterUrls(cfg, extraAllowedUrls);

      if (!isAllowedClusterUrl(targetUrl, allowedUrls)) {
        resolve({
          ok: false,
          status: 0,
          code: 'SSRF_BLOCKED',
          error: `Target URL "${targetUrl}" is not in the configured cluster peer allowlist`,
          latencyMs: 0,
        });
        return;
      }

      const activeSecret = resolveSecret();
      const nodeId = resolveLocalNodeId();
      if (!activeSecret || activeSecret.length < 16) {
        resolve({
          ok: false,
          status: 0,
          code: 'MISSING_CLUSTER_SECRET',
          error: 'Cluster HMAC secret is missing or shorter than 16 characters',
          latencyMs: 0,
        });
        return;
      }
      if (!nodeId) {
        resolve({
          ok: false,
          status: 0,
          code: 'MISSING_LOCAL_NODE_ID',
          error: 'Local nodeId is not resolved',
          latencyMs: 0,
        });
        return;
      }

      let parsed;
      try {
        parsed = new URL(targetUrl);
      } catch {
        resolve({
          ok: false,
          status: 0,
          code: 'INVALID_URL',
          error: 'Invalid target peer URL',
          latencyMs: 0,
        });
        return;
      }

      let bodyStr = '';
      try {
        bodyStr = payloadObj === undefined || payloadObj === null ? '' : JSON.stringify(payloadObj);
      } catch (err) {
        resolve({
          ok: false,
          status: 0,
          code: 'SERIALIZE_ERROR',
          error: `Failed to serialize peer payload: ${err?.message || 'error'}`,
          latencyMs: 0,
        });
        return;
      }

      const timestampMs = nowMs();
      const nonce = crypto.randomBytes(16).toString('hex');
      const signPath = `${parsed.pathname}${parsed.search}`;
      const clusterIdHeader = String(cfg?.clusterId || '').trim();
      const targetNodeHeader = String(targetNodeId || '').trim();

      let signature;
      try {
        signature = signClusterMessage({
          secret: activeSecret,
          nodeId,
          method,
          path: signPath,
          body: bodyStr,
          timestampMs,
          nonce,
          clusterId: clusterIdHeader,
          targetNodeId: targetNodeHeader,
        });
      } catch (err) {
        resolve({
          ok: false,
          status: 0,
          code: 'SIGN_ERROR',
          error: err?.message || 'Failed to sign cluster message',
          latencyMs: 0,
        });
        return;
      }

      const bodyBuf = Buffer.from(bodyStr, 'utf8');
      const isHttps = parsed.protocol === 'https:';
      const transportLib = isHttps ? https : http;
      let settled = false;

      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(hardTimer);
        resolve({
          ...result,
          latencyMs: Math.max(0, Math.round(performance.now() - startedPerf)),
        });
      };

      const requestOptions = {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (isHttps ? 443 : 80),
        path: signPath,
        method,
        timeout: effectiveTimeoutMs,
        lookup: createSsrfPinnedLookup(),
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': String(bodyBuf.length),
          Accept: 'application/json',
          [CLUSTER_AUTH_HEADERS.nodeId]: nodeId,
          [CLUSTER_AUTH_HEADERS.timestamp]: String(timestampMs),
          [CLUSTER_AUTH_HEADERS.nonce]: nonce,
          [CLUSTER_AUTH_HEADERS.signature]: signature,
          ...(clusterIdHeader ? { [CLUSTER_AUTH_HEADERS.clusterId]: clusterIdHeader } : {}),
          ...(targetNodeHeader ? { [CLUSTER_AUTH_HEADERS.targetNodeId]: targetNodeHeader } : {}),
        },
      };

      if (isHttps) {
        // IEC 62443-3-3 SC-8: Unconditionally enforce TLS 1.2+ and server certificate verification
        // on all HTTPS peer requests. Never disable rejectUnauthorized.
        requestOptions.agent = httpsAgent;
        requestOptions.rejectUnauthorized = true;
        requestOptions.minVersion = 'TLSv1.2';
        if (clientTls.ca) requestOptions.ca = clientTls.ca;
        if (clientTls.cert && clientTls.key) {
          requestOptions.cert = clientTls.cert;
          requestOptions.key = clientTls.key;
        }
      }

      const req = transportLib.request(
        requestOptions,
        (res) => {
          const chunks = [];
          let totalBytes = 0;

          res.on('data', (chunk) => {
            if (settled) return;
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            totalBytes += buf.length;
            if (totalBytes > safeMaxBytes) {
              req.destroy();
              res.destroy();
              finish({
                ok: false,
                status: res.statusCode || 0,
                code: 'RESPONSE_TOO_LARGE',
                error: `Peer response exceeded maximum byte cap (${safeMaxBytes} bytes)`,
              });
              return;
            }
            chunks.push(buf);
          });

          res.on('end', () => {
            if (settled) return;
            const rawText = totalBytes > 0 ? Buffer.concat(chunks, totalBytes).toString('utf8') : '';
            let data = null;
            if (rawText.trim()) {
              try {
                data = JSON.parse(rawText);
              } catch {
                data = null;
              }
            }
            const status = Number(res.statusCode || 0);
            if (status >= 200 && status < 300) {
              finish({
                ok: true,
                status,
                data,
              });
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
            finish({
              ok: false,
              status: res.statusCode || 0,
              code: 'RESPONSE_ERROR',
              error: err?.message || 'Peer response stream error',
            });
          });
        }
      );

      const hardTimer = setTimeout(() => {
        req.destroy();
        finish({
          ok: false,
          status: 0,
          code: 'TIMEOUT',
          error: `Peer request timed out after ${effectiveTimeoutMs}ms`,
        });
      }, effectiveTimeoutMs);
      hardTimer.unref?.();

      req.on('timeout', () => {
        req.destroy();
        finish({
          ok: false,
          status: 0,
          code: 'TIMEOUT',
          error: `Peer socket timed out after ${effectiveTimeoutMs}ms`,
        });
      });

      req.on('error', (err) => {
        finish({
          ok: false,
          status: 0,
          code: err?.code || 'NETWORK_ERROR',
          error: err?.message || 'Peer network error',
        });
      });

      req.end(bodyBuf);
    });
  }

  async function sendWithFallback(peerOrId, subPath, payload, { preferSync = true, timeoutOverrideMs } = {}) {
    const peer = resolvePeerObject(peerOrId);
    if (!peer || !peer.baseUrl) {
      return { ok: false, code: 'INVALID_PEER', error: 'Peer definition with baseUrl is required' };
    }

    const syncBase = normalizeBaseUrl(peer.syncUrl);
    const plantBase = normalizeBaseUrl(peer.baseUrl);
    const hasDistinctSync = Boolean(syncBase && syncBase !== plantBase);
    const tMs = timeoutOverrideMs ?? resolveDynamicTimeoutMs();
    const targetNodeId = String(peer.id || '').trim();

    const orderedBases = preferSync && hasDistinctSync
      ? [syncBase, plantBase]
      : (hasDistinctSync ? [plantBase, syncBase] : [plantBase]);

    let lastRes = { ok: false, code: 'NO_URL', error: 'No peer URL available' };
    for (const base of orderedBases) {
      const targetUrl = buildTargetUrl(base, basePath, subPath);
      const res = await sendSignedRequest(targetUrl, 'POST', payload, tMs, targetNodeId);
      if (res.ok) {
        return {
          ...res,
          usedSync: base === syncBase && hasDistinctSync,
          response: res.data,
        };
      }
      lastRes = res;
    }

    return {
      ...lastRes,
      response: lastRes.data ?? null,
    };
  }

  /**
   * Dual-path heartbeat probe.
   * Probes peer.syncUrl (when configured) and peer.baseUrl (plant path) so cutting ONLY syncUrl
   * preserves viaPlant: true (avoiding false failover) while signaling sync link degradation.
   */
  async function sendHeartbeat(peerOrId, payload = {}) {
    const peer = resolvePeerObject(peerOrId);
    if (!peer || !peer.baseUrl) {
      return {
        ok: false,
        reachable: false,
        viaSync: false,
        viaPlant: false,
        latencyMs: 0,
        response: null,
        peerTimestampMs: null,
        error: 'Peer definition with baseUrl is required',
      };
    }

    const syncBase = normalizeBaseUrl(peer.syncUrl);
    const plantBase = normalizeBaseUrl(peer.baseUrl);
    const hasDistinctSync = Boolean(syncBase && syncBase !== plantBase);
    const tMs = resolveDynamicTimeoutMs();
    const targetNodeId = String(peer.id || '').trim();

    if (hasDistinctSync) {
      const syncTarget = buildTargetUrl(syncBase, basePath, '/peer/heartbeat');
      const plantTarget = buildTargetUrl(plantBase, basePath, '/peer/heartbeat');

      // Initiate syncUrl probe first, run plant probe concurrently so a dead sync cable
      // never delays plant heartbeat beyond a single timeout window.
      const syncPromise = sendSignedRequest(syncTarget, 'POST', payload, tMs, targetNodeId);
      const plantPromise = sendSignedRequest(plantTarget, 'POST', payload, tMs, targetNodeId);
      const [syncRes, plantRes] = await Promise.all([syncPromise, plantPromise]);

      const viaSync = Boolean(syncRes.ok);
      const viaPlant = Boolean(plantRes.ok);
      const ok = viaSync || viaPlant;
      const primary = viaSync ? syncRes : (viaPlant ? plantRes : syncRes);
      const response = primary?.data ?? null;
      const peerTimestampMs =
        typeof response?.serverTimeMs === 'number' && Number.isFinite(response.serverTimeMs)
          ? response.serverTimeMs
          : (typeof response?.timestampMs === 'number' && Number.isFinite(response.timestampMs)
              ? response.timestampMs
              : null);

      return {
        ok,
        reachable: ok,
        viaSync,
        viaPlant,
        syncConfigured: true,
        latencyMs: primary?.latencyMs ?? 0,
        syncLatencyMs: syncRes.latencyMs ?? 0,
        plantLatencyMs: plantRes.latencyMs ?? 0,
        response,
        peerTimestampMs,
        ...(ok ? {} : { error: plantRes.error || syncRes.error || 'Peer unreachable on both sync and plant paths' }),
      };
    }

    const plantTarget = buildTargetUrl(plantBase, basePath, '/peer/heartbeat');
    const plantRes = await sendSignedRequest(plantTarget, 'POST', payload, tMs, targetNodeId);
    const response = plantRes.data ?? null;
    const peerTimestampMs =
      typeof response?.serverTimeMs === 'number' && Number.isFinite(response.serverTimeMs)
        ? response.serverTimeMs
        : (typeof response?.timestampMs === 'number' && Number.isFinite(response.timestampMs)
            ? response.timestampMs
            : null);

    return {
      ok: Boolean(plantRes.ok),
      reachable: Boolean(plantRes.ok),
      viaSync: false,
      viaPlant: Boolean(plantRes.ok),
      syncConfigured: false,
      latencyMs: plantRes.latencyMs ?? 0,
      plantLatencyMs: plantRes.latencyMs ?? 0,
      response,
      peerTimestampMs,
      ...(plantRes.ok ? {} : { error: plantRes.error || 'Peer heartbeat failed', code: plantRes.code }),
    };
  }

  async function sendStateSync(peerOrId, payload = {}) {
    const res = await sendWithFallback(peerOrId, '/peer/state-sync', payload, { preferSync: true });
    return {
      ok: Boolean(res.ok),
      acked: Number(res.data?.acked ?? (res.ok ? 1 : 0)),
      latencyMs: res.latencyMs ?? 0,
      response: res.data ?? null,
      ...(res.ok ? {} : { error: res.error, code: res.code }),
    };
  }

  async function fetchSnapshot(peerOrId, query = {}) {
    const tMs = resolveDynamicTimeoutMs();
    const res = await sendWithFallback(peerOrId, '/peer/snapshot', query, {
      preferSync: true,
      timeoutOverrideMs: Math.max(tMs * 2, 5000),
    });
    return {
      ok: Boolean(res.ok),
      snapshot: res.data?.snapshot ?? null,
      configHash: res.data?.configHash ?? null,
      epoch: res.data?.epoch ?? null,
      latencyMs: res.latencyMs ?? 0,
      response: res.data ?? null,
      ...(res.ok ? {} : { error: res.error, code: res.code }),
    };
  }

  async function sendSwitchoverNotice(peerOrId, payload = {}) {
    const res = await sendWithFallback(peerOrId, '/peer/switchover', payload, { preferSync: false });
    return {
      ok: Boolean(res.ok),
      latencyMs: res.latencyMs ?? 0,
      response: res.data ?? null,
      ...(res.ok ? {} : { error: res.error, code: res.code }),
    };
  }

  async function forwardCommand(peerOrId, payload = {}) {
    const res = await sendWithFallback(peerOrId, '/peer/command', payload, { preferSync: false });
    return {
      ok: Boolean(res.ok),
      latencyMs: res.latencyMs ?? 0,
      response: res.data ?? null,
      ...(res.ok ? {} : { error: res.error, code: res.code }),
    };
  }

  return {
    sendHeartbeat,
    sendStateSync,
    pushReplicationBatch: sendStateSync,
    fetchSnapshot,
    sendSwitchoverNotice,
    requestSwitchover: sendSwitchoverNotice,
    forwardCommand,
  };
}
