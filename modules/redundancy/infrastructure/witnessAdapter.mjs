// Witness / Arbiter Adapter implementing WitnessPort for all 4 witness modes:
//   - 'none'
//   - 'http-witness' (HMAC-SHA256 signed POST /api/witness/vote with strict SSRF allowlist & IEC 62443 SC-8 TLSv1.2+/mTLS)
//   - 'gateway-tcp'  (node:net TCP reachability probe within timeoutMs)
//   - 'pg-lease'     (atomic PostgreSQL fencing lease via injected pgRedundancyRepo using server-side clock_timestamp())
// Zero external dependencies; fail-closed on any network, TLS, auth, or configuration error.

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

function createWitnessSsrfLookup() {
  return (hostname, options, cb) => {
    const callback = typeof options === 'function' ? options : cb;
    const opts = typeof options === 'object' && options ? options : {};
    const cleanHost = String(hostname || '').replace(/^\[|\]$/g, '');
    if (net.isIP(cleanHost)) {
      if (isBlockedSsrfHostname(cleanHost)) {
        callback(Object.assign(new Error(`Witness SSRF blocked IP "${cleanHost}"`), { code: 'SSRF_BLOCKED' }));
        return;
      }
      const fam = net.isIP(cleanHost);
      return opts.all ? callback(null, [{ address: cleanHost, family: fam }]) : callback(null, cleanHost, fam);
    }
    dns.lookup(cleanHost, { all: true }, (err, addresses) => {
      if (err) return callback(err);
      if (!Array.isArray(addresses) || addresses.length === 0) {
        return callback(new Error(`Unable to resolve witness host "${cleanHost}"`));
      }
      for (const rec of addresses) {
        if (isBlockedSsrfHostname(rec.address)) {
          return callback(Object.assign(new Error(`Witness post-DNS SSRF blocked IP "${rec.address}"`), { code: 'SSRF_BLOCKED' }));
        }
      }
      return opts.all ? callback(null, addresses) : callback(null, addresses[0].address, addresses[0].family);
    });
  };
}

const DEFAULT_TIMEOUT_MS = 1500;
const MAX_WITNESS_RESPONSE_BYTES = 256 * 1024;
const NODE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const KNOWN_WITNESS_SUFFIXES = ['/api/witness/vote', '/api/witness/release', '/api/witness/status', '/api/witness/health'];
const CREDENTIAL_URL_RE = /\b((?:postgres(?:ql)?|https?):\/\/[^/\s:@?]+):([^@\s/?]+)@/gi;
const KV_SECRET_RE = /\b(password|secret|token)(\s*=\s*)([^\s,;&'"]+)/gi;

function sanitizeWitnessError(err, secrets = [], fallback = 'Witness operation failed') {
  const raw = typeof err === 'string' ? err : (err?.message || '');
  if (!raw) return fallback;
  let redacted = raw
    .replace(CREDENTIAL_URL_RE, '$1:[REDACTED]@')
    .replace(KV_SECRET_RE, '$1$2[REDACTED]');

  const expanded = new Set();
  if (Array.isArray(secrets)) {
    for (const s of secrets) {
      if (typeof s === 'string' && s.length >= 6) {
        expanded.add(s);
        try {
          const encoded = encodeURIComponent(s);
          if (encoded && encoded !== s) expanded.add(encoded);
        } catch {
          // Ignore unencodable strings
        }
      }
    }
  }
  const sorted = [...expanded].sort((a, b) => b.length - a.length);
  for (const token of sorted) {
    redacted = redacted.split(token).join('[REDACTED]');
  }
  return redacted || fallback;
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

function readWitnessTlsFileSync(filePath, label) {
  const resolvedPath = path.resolve(String(filePath).trim());
  let content;
  try {
    content = readFileSync(resolvedPath);
  } catch (err) {
    throw new Error(`Witness TLS fail-closed: unable to read ${label} file "${filePath}": ${err?.message || err}`);
  }
  if (!content || content.length === 0) {
    throw new Error(`Witness TLS fail-closed: ${label} file "${filePath}" is empty`);
  }
  return content;
}

/**
 * Resolve optional custom CA and mTLS client credentials for outbound HTTPS witness links.
 * Implements IEC 62443-3-3 SC-8 (Transmission Confidentiality & Integrity) client trust & identity.
 * Env resolution order:
 *   - CA:          tls?.ca -> tls?.caPath -> env.REDUNDANCY_WITNESS_TLS_CA_PATH -> env.REDUNDANCY_TLS_CA_PATH
 *   - Client Cert: tls?.cert -> tls?.certPath -> env.REDUNDANCY_WITNESS_TLS_CERT_PATH -> env.REDUNDANCY_TLS_CERT_PATH
 *   - Client Key:  tls?.key -> tls?.keyPath -> env.REDUNDANCY_WITNESS_TLS_KEY_PATH -> env.REDUNDANCY_TLS_KEY_PATH
 * Fail-closed: providing cert without key (or key without cert), or an unreadable/empty PEM file throws immediately.
 */
function resolveWitnessClientTlsOptions(tls, env) {
  if (tls !== null && tls !== undefined && (typeof tls !== 'object' || Array.isArray(tls))) {
    throw new Error('Witness TLS client configuration invalid: tls must be an object when provided');
  }

  const tlsObj = tls || {};
  const envObj = env && typeof env === 'object' ? env : {};

  const hasInlineCa = isNonEmptyCaMaterial(tlsObj.ca);
  const caPathSource = isNonEmptyCaPath(tlsObj.caPath)
    ? tlsObj.caPath
    : (isNonEmptyPath(envObj.REDUNDANCY_WITNESS_TLS_CA_PATH)
      ? envObj.REDUNDANCY_WITNESS_TLS_CA_PATH
      : (isNonEmptyPath(envObj.REDUNDANCY_TLS_CA_PATH) ? envObj.REDUNDANCY_TLS_CA_PATH : null));

  const hasInlineCert = isNonEmptyPemOrBuffer(tlsObj.cert);
  const certPathSource = isNonEmptyPath(tlsObj.certPath)
    ? tlsObj.certPath
    : (isNonEmptyPath(envObj.REDUNDANCY_WITNESS_TLS_CERT_PATH)
      ? envObj.REDUNDANCY_WITNESS_TLS_CERT_PATH
      : (isNonEmptyPath(envObj.REDUNDANCY_TLS_CERT_PATH) ? envObj.REDUNDANCY_TLS_CERT_PATH : null));
  const hasCert = hasInlineCert || Boolean(certPathSource);

  const hasInlineKey = isNonEmptyPemOrBuffer(tlsObj.key);
  const keyPathSource = isNonEmptyPath(tlsObj.keyPath)
    ? tlsObj.keyPath
    : (isNonEmptyPath(envObj.REDUNDANCY_WITNESS_TLS_KEY_PATH)
      ? envObj.REDUNDANCY_WITNESS_TLS_KEY_PATH
      : (isNonEmptyPath(envObj.REDUNDANCY_TLS_KEY_PATH) ? envObj.REDUNDANCY_TLS_KEY_PATH : null));
  const hasKey = hasInlineKey || Boolean(keyPathSource);

  // Fail-closed: mTLS client identity requires both certificate and private key.
  if (hasCert !== hasKey) {
    throw new Error('Witness TLS client configuration incomplete: both cert and key are required');
  }

  let ca;
  if (hasInlineCa) {
    ca = tlsObj.ca;
  } else if (caPathSource) {
    ca = Array.isArray(caPathSource)
      ? caPathSource.map((p) => readWitnessTlsFileSync(p, 'ca'))
      : readWitnessTlsFileSync(caPathSource, 'ca');
  }

  let cert;
  let key;
  if (hasCert && hasKey) {
    cert = hasInlineCert ? tlsObj.cert : readWitnessTlsFileSync(certPathSource, 'cert');
    key = hasInlineKey ? tlsObj.key : readWitnessTlsFileSync(keyPathSource, 'key');
  }

  return { ca, cert, key };
}

function sanitizeHolderNodeId(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return NODE_ID_RE.test(trimmed) ? trimmed : null;
}

function resolveWitnessEndpoint(baseUrl, suffix) {
  const trimmed = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (trimmed.endsWith(suffix)) return trimmed;
  for (const known of KNOWN_WITNESS_SUFFIXES) {
    if (trimmed.endsWith(known)) {
      return `${trimmed.slice(0, -known.length)}${suffix}`;
    }
  }
  return `${trimmed}${suffix}`;
}

function sendHttpRequest({
  targetUrl,
  method,
  headers = {},
  bodyBuf = null,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  httpsAgent = null,
  clientTls = null,
}) {
  return new Promise((resolve) => {
    const startedPerf = performance.now();
    let parsed;
    try {
      parsed = new URL(targetUrl);
    } catch {
      resolve({ ok: false, status: 0, code: 'INVALID_URL', error: 'Invalid witness URL', latencyMs: 0 });
      return;
    }

    const isHttps = parsed.protocol === 'https:';
    const lib = isHttps ? https : http;
    let settled = false;

    const finish = (out) => {
      if (settled) return;
      settled = true;
      clearTimeout(hardTimer);
      resolve({
        ...out,
        latencyMs: Math.max(0, Math.round(performance.now() - startedPerf)),
      });
    };

    const requestOptions = {
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      port: parsed.port || (isHttps ? 443 : 80),
      path: `${parsed.pathname}${parsed.search}`,
      method,
      timeout: timeoutMs,
      lookup: createWitnessSsrfLookup(),
      headers,
    };

    if (isHttps) {
      // IEC 62443-3-3 SC-8: Unconditionally enforce TLS 1.2+ and strict server certificate verification
      // on all HTTPS witness calls, honoring optional private CA and mTLS client credentials.
      requestOptions.agent = httpsAgent || new https.Agent({
        keepAlive: false,
        rejectUnauthorized: true,
        minVersion: 'TLSv1.2',
        ...(clientTls?.ca ? { ca: clientTls.ca } : {}),
        ...(clientTls?.cert && clientTls?.key ? { cert: clientTls.cert, key: clientTls.key } : {}),
      });
      requestOptions.rejectUnauthorized = true;
      requestOptions.minVersion = 'TLSv1.2';
      if (clientTls?.ca) requestOptions.ca = clientTls.ca;
      if (clientTls?.cert && clientTls?.key) {
        requestOptions.cert = clientTls.cert;
        requestOptions.key = clientTls.key;
      }
    } else {
      requestOptions.agent = false;
    }

    const req = lib.request(
      requestOptions,
      (res) => {
        const chunks = [];
        let total = 0;

        res.on('data', (chunk) => {
          if (settled) return;
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          total += buf.length;
          if (total > MAX_WITNESS_RESPONSE_BYTES) {
            req.destroy();
            res.destroy();
            finish({ ok: false, status: res.statusCode || 0, code: 'RESPONSE_TOO_LARGE', error: 'Witness response too large' });
            return;
          }
          chunks.push(buf);
        });

        res.on('end', () => {
          if (settled) return;
          const raw = total > 0 ? Buffer.concat(chunks, total).toString('utf8') : '';
          let data = null;
          if (raw.trim()) {
            try {
              data = JSON.parse(raw);
            } catch {
              data = null;
            }
          }
          const status = Number(res.statusCode || 0);
          finish({
            ok: status >= 200 && status < 300,
            status,
            data,
            ...(status >= 200 && status < 300 ? {} : { error: data?.error || `Witness HTTP ${status}`, code: data?.code || `HTTP_${status}` }),
          });
        });

        res.on('error', (err) => {
          finish({ ok: false, status: res.statusCode || 0, code: 'RESPONSE_ERROR', error: err?.message || 'Witness response error' });
        });
      }
    );

    const hardTimer = setTimeout(() => {
      req.destroy();
      finish({ ok: false, status: 0, code: 'TIMEOUT', error: `Witness timed out after ${timeoutMs}ms` });
    }, timeoutMs);
    hardTimer.unref?.();

    req.on('timeout', () => {
      req.destroy();
      finish({ ok: false, status: 0, code: 'TIMEOUT', error: `Witness socket timed out after ${timeoutMs}ms` });
    });

    req.on('error', (err) => {
      finish({ ok: false, status: 0, code: err?.code || 'NETWORK_ERROR', error: err?.message || 'Witness network error' });
    });

    if (bodyBuf && bodyBuf.length > 0) {
      req.end(bodyBuf);
    } else {
      req.end();
    }
  });
}

function probeGatewayTcp(host, port, timeoutMs = DEFAULT_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const startedPerf = performance.now();
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
      resolve({ reachable: false, latencyMs: 0, error: 'Invalid gateway-tcp host or port' });
      return;
    }

    let settled = false;
    const socket = net.createConnection({ host, port, lookup: createWitnessSsrfLookup() });

    const finish = (reachable, error = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket.destroy();
      } catch {
        // Ignore socket cleanup errors
      }
      resolve({
        reachable,
        latencyMs: Math.max(0, Math.round(performance.now() - startedPerf)),
        ...(error ? { error } : {}),
      });
    };

    const timer = setTimeout(() => {
      finish(false, `TCP gateway probe timed out after ${timeoutMs}ms`);
    }, timeoutMs);
    timer.unref?.();

    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false, `TCP gateway probe timed out after ${timeoutMs}ms`));
    socket.once('error', (err) => finish(false, err?.message || 'TCP gateway connection failed'));
  });
}

/**
 * Create a WitnessPort adapter supporting 'none', 'http-witness', 'gateway-tcp', and 'pg-lease'.
 *
 * @param {{
 *   getConfig?: () => Record<string, any>,
 *   config?: Record<string, any>,
 *   getWitnessSecret?: () => string,
 *   witnessSecret?: string,
 *   getLocalNodeId?: () => string,
 *   localNodeId?: string,
 *   pgRedundancyRepo?: { acquireOrRenewLease: Function, releaseLease?: Function, getLease?: Function } | null,
 *   pgProjectId?: string | null,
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
 *   useCallerClock?: boolean,
 * }} [options]
 */
export function createWitnessAdapter({
  getConfig = null,
  config = null,
  getWitnessSecret = null,
  witnessSecret = '',
  getLocalNodeId = null,
  localNodeId = '',
  pgRedundancyRepo = null,
  pgProjectId = null,
  clock = null,
  tls = null,
  env = process.env,
  useCallerClock = false,
} = {}) {
  // Validate and load optional CA / mTLS client credentials fail-closed at startup.
  const clientTls = resolveWitnessClientTlsOptions(tls, env);
  // Dedicated non-keepAlive HTTPS agent enforces IEC 62443-3-3 SC-8 TLSv1.2+ and strict
  // certificate validation on every outbound HTTPS witness call without mutating https.globalAgent.
  const httpsAgent = new https.Agent({
    keepAlive: false,
    rejectUnauthorized: true,
    minVersion: 'TLSv1.2',
    ...(clientTls.ca ? { ca: clientTls.ca } : {}),
    ...(clientTls.cert && clientTls.key ? { cert: clientTls.cert, key: clientTls.key } : {}),
  });

  function resolveConfig() {
    return typeof getConfig === 'function' ? (getConfig() || {}) : (config || {});
  }

  function resolveSecret() {
    return String(typeof getWitnessSecret === 'function' ? (getWitnessSecret() || '') : (witnessSecret || '')).trim();
  }

  function resolveNodeId(overrideNodeId) {
    const id = overrideNodeId || (typeof getLocalNodeId === 'function' ? getLocalNodeId() : localNodeId);
    return String(id || '').trim();
  }

  function nowMs() {
    return typeof clock?.nowMs === 'function' ? clock.nowMs() : Date.now();
  }

  function safeError(err, fallback) {
    const activeSecret = resolveSecret();
    return sanitizeWitnessError(err, activeSecret ? [activeSecret] : [], fallback);
  }

  async function sendSignedWitnessPost({
    configuredUrl,
    suffix,
    secret,
    nodeId,
    clusterId,
    payloadObj,
    timeoutMs,
    ts,
  }) {
    const targetUrl = resolveWitnessEndpoint(configuredUrl, suffix);
    if (!configuredUrl || !isAllowedClusterUrl(targetUrl, [configuredUrl])) {
      return {
        ok: false,
        status: 0,
        code: 'SSRF_BLOCKED',
        error: 'Witness URL is missing or fails allowlist check',
        latencyMs: 0,
      };
    }

    const parsed = new URL(targetUrl);
    const bodyStr = JSON.stringify(payloadObj);
    const nonce = crypto.randomBytes(16).toString('hex');
    const signPath = `${parsed.pathname}${parsed.search}`;

    let signature;
    try {
      signature = signClusterMessage({
        secret,
        nodeId,
        method: 'POST',
        path: signPath,
        body: bodyStr,
        timestampMs: ts,
        nonce,
        clusterId,
      });
    } catch (err) {
      return {
        ok: false,
        status: 0,
        code: 'SIGN_ERROR',
        error: safeError(err, 'Failed to sign witness request'),
        latencyMs: 0,
      };
    }

    const bodyBuf = Buffer.from(bodyStr, 'utf8');
    return sendHttpRequest({
      targetUrl,
      method: 'POST',
      timeoutMs,
      bodyBuf,
      httpsAgent,
      clientTls,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': String(bodyBuf.length),
        Accept: 'application/json',
        [CLUSTER_AUTH_HEADERS.nodeId]: nodeId,
        [CLUSTER_AUTH_HEADERS.timestamp]: String(ts),
        [CLUSTER_AUTH_HEADERS.nonce]: nonce,
        [CLUSTER_AUTH_HEADERS.signature]: signature,
        ...(clusterId ? { [CLUSTER_AUTH_HEADERS.clusterId]: clusterId } : {}),
      },
    });
  }

  async function acquireOrRenewLease({
    clusterId,
    projectId = '',
    nodeId,
    epoch = 0,
    healthScore = 100,
    configHash = '',
    ttlMs = 10000,
    nowMs: explicitNowMs,
    useCallerClock: callUseCallerClock = undefined,
  } = {}) {
    const cfg = resolveConfig();
    const witnessCfg = cfg.witness || { mode: 'none' };
    const mode = witnessCfg.mode || 'none';
    const timeoutMs = Number.isFinite(witnessCfg.timeoutMs) && witnessCfg.timeoutMs >= 200
      ? Math.trunc(witnessCfg.timeoutMs)
      : DEFAULT_TIMEOUT_MS;
    const effectiveClusterId = String(clusterId || cfg.clusterId || 'cluster-default').trim();
    const effectiveNodeId = resolveNodeId(nodeId);
    const ts = Number.isFinite(explicitNowMs) ? Math.trunc(explicitNowMs) : nowMs();

    // Mode 1: none
    if (mode === 'none') {
      return {
        ok: true,
        enabled: false,
        granted: false,
        mode: 'none',
        holderNodeId: null,
        epoch: null,
        latencyMs: 0,
      };
    }

    // Mode 2: http-witness
    if (mode === 'http-witness') {
      const configuredUrl = String(witnessCfg.url || '').trim();
      const voteUrl = resolveWitnessEndpoint(configuredUrl, '/api/witness/vote');
      if (!configuredUrl || !isAllowedClusterUrl(voteUrl, [configuredUrl])) {
        return {
          ok: false,
          enabled: true,
          granted: false,
          mode: 'http-witness',
          holderNodeId: null,
          epoch: null,
          latencyMs: 0,
          code: 'SSRF_BLOCKED',
          error: 'Witness URL is missing or fails allowlist check',
        };
      }

      const secret = resolveSecret();
      if (!secret || secret.length < 16) {
        return {
          ok: false,
          enabled: true,
          granted: false,
          mode: 'http-witness',
          holderNodeId: null,
          epoch: null,
          latencyMs: 0,
          code: 'MISSING_WITNESS_SECRET',
          error: 'Witness HMAC secret is missing or shorter than 16 characters',
        };
      }

      if (!effectiveNodeId) {
        return {
          ok: false,
          enabled: true,
          granted: false,
          mode: 'http-witness',
          holderNodeId: null,
          epoch: null,
          latencyMs: 0,
          code: 'MISSING_NODE_ID',
          error: 'Local nodeId is required for witness vote',
        };
      }

      const res = await sendSignedWitnessPost({
        configuredUrl,
        suffix: '/api/witness/vote',
        secret,
        nodeId: effectiveNodeId,
        clusterId: effectiveClusterId,
        timeoutMs,
        ts,
        payloadObj: {
          clusterId: effectiveClusterId,
          nodeId: effectiveNodeId,
          epoch,
          healthScore,
          configHash,
          ttlMs,
        },
      });

      const safeHolder = sanitizeHolderNodeId(res.data?.holderNodeId);

      if (!res.ok) {
        return {
          ok: false,
          enabled: true,
          granted: false,
          mode: 'http-witness',
          holderNodeId: safeHolder,
          epoch: res.data?.epoch ?? null,
          latencyMs: res.latencyMs,
          code: res.code,
          error: safeError(res.error, 'Witness vote request failed'),
        };
      }

      return {
        ok: true,
        enabled: true,
        granted: Boolean(res.data?.granted),
        mode: 'http-witness',
        holderNodeId: safeHolder,
        epoch: res.data?.epoch ?? null,
        expiresAtMs: res.data?.expiresAtMs ?? null,
        reason: res.data?.reason ?? null,
        latencyMs: res.latencyMs,
      };
    }

    // Mode 3: gateway-tcp (non-exclusive reachability probe — NEVER pretends to be an exclusive split-brain lock!)
    if (mode === 'gateway-tcp') {
      const probe = await probeGatewayTcp(witnessCfg.host, Number(witnessCfg.port), timeoutMs);
      return {
        ok: probe.reachable,
        enabled: true,
        exclusive: false,
        nonExclusive: true,
        granted: false,
        gatewayReachable: probe.reachable,
        reachable: probe.reachable,
        mode: 'gateway-tcp',
        holderNodeId: null,
        epoch: null,
        latencyMs: probe.latencyMs,
        ...(probe.error ? { error: safeError(probe.error, 'TCP gateway probe failed') } : {}),
      };
    }

    // Mode 4: pg-lease
    if (mode === 'pg-lease') {
      if (!pgRedundancyRepo || typeof pgRedundancyRepo.acquireOrRenewLease !== 'function') {
        return {
          ok: false,
          enabled: true,
          granted: false,
          mode: 'pg-lease',
          holderNodeId: null,
          epoch: null,
          latencyMs: 0,
          code: 'PG_REPO_UNAVAILABLE',
          error: 'PostgreSQL redundancy repository is not available for pg-lease witness mode',
        };
      }

      const startedPerf = performance.now();
      try {
        const leaseName = `cluster:${effectiveClusterId}`;
        const effectiveProjectId = String(pgProjectId || projectId || effectiveClusterId).trim();
        // CRIT-1 Split-brain invariant (distributed consensus / clock-skew safety):
        // Production pg-lease MUST ALWAYS evaluate expiry against PostgreSQL's single authoritative
        // server-side `clock_timestamp()` — even when clusterCoordinator passes `nowMs: wNow` (`Date.now()`).
        // Caller-side clock injection is ONLY enabled when `useCallerClock: true` or a deterministic
        // `clock.nowMs` test double was explicitly provided.
        const effectiveUseCallerClock = callUseCallerClock !== undefined
          ? Boolean(callUseCallerClock)
          : Boolean(useCallerClock);
        const forceCallerClock = Boolean(effectiveUseCallerClock || typeof clock?.nowMs === 'function');
        const leaseArgs = !forceCallerClock
          ? {
              leaseName,
              projectId: effectiveProjectId,
              holderNodeId: effectiveNodeId,
              nodeId: effectiveNodeId,
              ttlMs,
              useServerClock: true,
            }
          : {
              leaseName,
              projectId: effectiveProjectId,
              holderNodeId: effectiveNodeId,
              nodeId: effectiveNodeId,
              ttlMs,
              nowMs: ts,
              useServerClock: false,
            };
        const res = await pgRedundancyRepo.acquireOrRenewLease(leaseArgs);
        const granted = Boolean(res?.acquired ?? res?.granted);
        const holderNodeId = sanitizeHolderNodeId(res?.lease?.holderNodeId ?? res?.holderNodeId);
        const fencingToken = res?.fencingToken ?? res?.lease?.fencingToken ?? null;
        return {
          ok: true,
          enabled: true,
          granted,
          mode: 'pg-lease',
          holderNodeId,
          epoch: Number.isFinite(Number(fencingToken)) ? Number(fencingToken) : null,
          fencingToken,
          latencyMs: Math.max(0, Math.round(performance.now() - startedPerf)),
        };
      } catch (err) {
        return {
          ok: false,
          enabled: true,
          granted: false,
          mode: 'pg-lease',
          holderNodeId: null,
          epoch: null,
          latencyMs: Math.max(0, Math.round(performance.now() - startedPerf)),
          error: safeError(err, 'PostgreSQL lease acquisition failed'),
        };
      }
    }

    return {
      ok: false,
      enabled: false,
      granted: false,
      mode,
      holderNodeId: null,
      epoch: null,
      latencyMs: 0,
      error: `Unsupported witness mode "${mode}"`,
    };
  }

  async function releaseLease({
    clusterId,
    projectId = '',
    nodeId,
    epoch = 0,
    nowMs: explicitNowMs,
  } = {}) {
    const cfg = resolveConfig();
    const witnessCfg = cfg.witness || { mode: 'none' };
    const mode = witnessCfg.mode || 'none';
    const timeoutMs = Number.isFinite(witnessCfg.timeoutMs) && witnessCfg.timeoutMs >= 200
      ? Math.trunc(witnessCfg.timeoutMs)
      : DEFAULT_TIMEOUT_MS;
    const effectiveClusterId = String(clusterId || cfg.clusterId || 'cluster-default').trim();
    const effectiveNodeId = resolveNodeId(nodeId);
    const ts = Number.isFinite(explicitNowMs) ? Math.trunc(explicitNowMs) : nowMs();

    if (mode === 'none' || mode === 'gateway-tcp') {
      return { ok: true, released: false, mode };
    }

    if (mode === 'http-witness') {
      const configuredUrl = String(witnessCfg.url || '').trim();
      const secret = resolveSecret();
      if (!configuredUrl || !secret || secret.length < 16 || !effectiveNodeId) {
        return { ok: false, released: false, mode: 'http-witness', error: 'Missing witness configuration or credentials' };
      }

      const res = await sendSignedWitnessPost({
        configuredUrl,
        suffix: '/api/witness/release',
        secret,
        nodeId: effectiveNodeId,
        clusterId: effectiveClusterId,
        timeoutMs,
        ts,
        payloadObj: {
          clusterId: effectiveClusterId,
          nodeId: effectiveNodeId,
          epoch,
        },
      });

      return {
        ok: Boolean(res.ok),
        released: Boolean(res.ok && res.data?.released),
        mode: 'http-witness',
        holderNodeId: sanitizeHolderNodeId(res.data?.holderNodeId),
        latencyMs: res.latencyMs,
        ...(res.ok ? {} : { code: res.code, error: safeError(res.error, 'Witness release request failed') }),
      };
    }

    if (mode === 'pg-lease') {
      if (!pgRedundancyRepo || typeof pgRedundancyRepo.releaseLease !== 'function') {
        return {
          ok: false,
          released: false,
          mode: 'pg-lease',
          code: 'PG_REPO_UNAVAILABLE',
          error: 'PostgreSQL redundancy repository is not available for pg-lease release',
        };
      }
      if (!effectiveNodeId) {
        return {
          ok: false,
          released: false,
          mode: 'pg-lease',
          code: 'MISSING_NODE_ID',
          error: 'Local nodeId is required for pg-lease release',
        };
      }
      try {
        const leaseName = `cluster:${effectiveClusterId}`;
        const effectiveProjectId = String(pgProjectId || projectId || effectiveClusterId).trim();
        const res = await pgRedundancyRepo.releaseLease({
          leaseName,
          projectId: effectiveProjectId,
          holderNodeId: effectiveNodeId,
        });
        return {
          ok: true,
          released: Boolean(res?.released),
          mode: 'pg-lease',
        };
      } catch (err) {
        return {
          ok: false,
          released: false,
          mode: 'pg-lease',
          error: safeError(err, 'PG lease release failed'),
        };
      }
    }

    return { ok: false, released: false, mode, error: `Unsupported witness mode "${mode}"` };
  }

  async function checkStatus({ clusterId } = {}) {
    const cfg = resolveConfig();
    const witnessCfg = cfg.witness || { mode: 'none' };
    const mode = witnessCfg.mode || 'none';
    const timeoutMs = Number.isFinite(witnessCfg.timeoutMs) && witnessCfg.timeoutMs >= 200
      ? Math.trunc(witnessCfg.timeoutMs)
      : DEFAULT_TIMEOUT_MS;
    const effectiveClusterId = String(clusterId || cfg.clusterId || 'cluster-default').trim();
    const effectiveNodeId = resolveNodeId();

    if (mode === 'none') {
      return { ok: true, enabled: false, reachable: false, mode: 'none', holderNodeId: null };
    }

    if (mode === 'http-witness') {
      const configuredUrl = String(witnessCfg.url || '').trim();
      const healthUrl = resolveWitnessEndpoint(configuredUrl, '/api/witness/health');
      if (!configuredUrl || !isAllowedClusterUrl(healthUrl, [configuredUrl])) {
        return { ok: false, enabled: true, reachable: false, mode: 'http-witness', holderNodeId: null, error: 'Witness URL blocked or missing' };
      }

      // Prefer authenticated POST /api/witness/status so standby nodes can verify the active lease holder
      const secret = resolveSecret();
      if (secret.length >= 16 && effectiveNodeId) {
        const statusRes = await sendSignedWitnessPost({
          configuredUrl,
          suffix: '/api/witness/status',
          secret,
          nodeId: effectiveNodeId,
          clusterId: effectiveClusterId,
          timeoutMs,
          ts: nowMs(),
          payloadObj: {
            clusterId: effectiveClusterId,
            nodeId: effectiveNodeId,
          },
        });
        if (statusRes.ok) {
          return {
            ok: true,
            enabled: true,
            reachable: true,
            mode: 'http-witness',
            holderNodeId: sanitizeHolderNodeId(statusRes.data?.holderNodeId),
            epoch: statusRes.data?.epoch ?? null,
            expiresAtMs: statusRes.data?.expiresAtMs ?? null,
            latencyMs: statusRes.latencyMs,
          };
        }
        // If witness does not implement /api/witness/status (404), fall back to /api/witness/health
        if (statusRes.status !== 404) {
          return {
            ok: false,
            enabled: true,
            reachable: false,
            mode: 'http-witness',
            holderNodeId: null,
            latencyMs: statusRes.latencyMs,
            error: safeError(statusRes.error, 'Witness status check failed'),
          };
        }
      }

      const res = await sendHttpRequest({
        targetUrl: healthUrl,
        method: 'GET',
        timeoutMs,
        httpsAgent,
        clientTls,
      });
      return {
        ok: Boolean(res.ok),
        enabled: true,
        reachable: Boolean(res.ok),
        mode: 'http-witness',
        holderNodeId: null,
        latencyMs: res.latencyMs,
        ...(res.ok ? {} : { error: safeError(res.error, 'Witness health check failed') }),
      };
    }

    if (mode === 'gateway-tcp') {
      const probe = await probeGatewayTcp(witnessCfg.host, Number(witnessCfg.port), timeoutMs);
      return {
        ok: probe.reachable,
        enabled: true,
        exclusive: false,
        nonExclusive: true,
        gatewayReachable: probe.reachable,
        reachable: probe.reachable,
        mode: 'gateway-tcp',
        holderNodeId: null,
        latencyMs: probe.latencyMs,
        ...(probe.error ? { error: safeError(probe.error, 'TCP gateway probe failed') } : {}),
      };
    }

    if (mode === 'pg-lease') {
      if (!pgRedundancyRepo || typeof pgRedundancyRepo.getLease !== 'function') {
        return { ok: false, enabled: true, reachable: false, mode: 'pg-lease', holderNodeId: null, error: 'PG redundancy repo unavailable' };
      }
      try {
        const lease = await pgRedundancyRepo.getLease(`cluster:${effectiveClusterId}`);
        return {
          ok: true,
          enabled: true,
          reachable: true,
          mode: 'pg-lease',
          holderNodeId: sanitizeHolderNodeId(lease?.holderNodeId),
          epoch: lease?.fencingToken ?? null,
          leaseExpiresMs: lease?.leaseExpiresMs ?? null,
        };
      } catch (err) {
        return {
          ok: false,
          enabled: true,
          reachable: false,
          mode: 'pg-lease',
          holderNodeId: null,
          error: safeError(err, 'PG lease status failed'),
        };
      }
    }

    return { ok: false, enabled: false, reachable: false, mode, holderNodeId: null };
  }

  return {
    acquireOrRenewLease,
    releaseLease,
    checkStatus,
  };
}
