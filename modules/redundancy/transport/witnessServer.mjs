// Zero-Dependency Standalone Witness / Arbiter HTTP/HTTPS Server for N-Node Redundancy.
// Prevents split-brain in 2-node clusters by acting as the 3rd quorum voter.
// Security:
//   - Fail-closed if secret missing or < 16 chars; HMAC-SHA256 + Replay Guard on POST /api/witness/vote.
//   - IEC 62443-3-3 SC-8 (Transmission Confidentiality & Integrity) / SR 4.3:
//     Optional TLS 1.2+ transport encryption and strict mutual TLS (mTLS) client certificate verification
//     for WAN or cross-subnet witness quorum links. Fail-closed on partial TLS or mTLS-without-CA configs.
// Runnable programmatically via createWitnessServer(...) OR directly via CLI:
//   REDUNDANCY_WITNESS_SECRET=<32+ char secret> node modules/redundancy/transport/witnessServer.mjs

import { existsSync, readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLUSTER_AUTH_HEADERS, createReplayGuard } from '../domain/security.mjs';

const MIN_SECRET_LENGTH = 16;
const MAX_BODY_BYTES = 64 * 1024;
const MAX_LEASES = 1024;
const NODE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const CLUSTER_ID_RE = /^[a-z0-9][a-z0-9._-]{0,127}$/i;
const ENV_VAR_RE = /^[A-Z_][A-Z0-9_]{0,63}$/i;
const FORBIDDEN_ENV_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function sendJson(res, status, payload, extraHeaders = null) {
  if (!res || res.writableEnded || res.destroyed) return;
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
  if (extraHeaders && typeof extraHeaders === 'object') {
    for (const [k, v] of Object.entries(extraHeaders)) {
      if (v !== undefined && v !== null) res.setHeader(k, String(v));
    }
  }
  res.end(JSON.stringify(payload));
}

const WITNESS_RATE_BUCKETS = new Map();
function checkWitnessRateLimit(ip, maxPerMinute = 240) {
  const now = Date.now();
  const key = String(ip || 'unknown').slice(0, 80);
  let bucket = WITNESS_RATE_BUCKETS.get(key);
  if (!bucket || now - bucket.windowStart >= 60_000) {
    if (WITNESS_RATE_BUCKETS.size >= 1024) {
      for (const [k, v] of WITNESS_RATE_BUCKETS.entries()) {
        if (now - v.windowStart >= 60_000) WITNESS_RATE_BUCKETS.delete(k);
      }
      if (WITNESS_RATE_BUCKETS.size >= 1024) {
        const oldest = WITNESS_RATE_BUCKETS.keys().next().value;
        if (oldest !== undefined) WITNESS_RATE_BUCKETS.delete(oldest);
      }
    }
    bucket = { count: 0, windowStart: now };
    WITNESS_RATE_BUCKETS.set(key, bucket);
  }
  bucket.count += 1;
  return bucket.count <= maxPerMinute;
}

function readRawBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const declared = Number(req?.headers?.['content-length']);
    if (Number.isFinite(declared) && declared > maxBytes) {
      req.pause?.();
      reject(Object.assign(new Error(`Request payload exceeds ${maxBytes} bytes`), { status: 413, code: 'PAYLOAD_TOO_LARGE' }));
      return;
    }

    const chunks = [];
    let total = 0;
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on('data', (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        req.pause?.();
        fail(Object.assign(new Error(`Request payload exceeds ${maxBytes} bytes`), { status: 413, code: 'PAYLOAD_TOO_LARGE' }));
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(total > 0 ? Buffer.concat(chunks, total).toString('utf8') : '');
    });

    req.on('error', (err) => {
      fail(Object.assign(new Error(err?.message || 'Request stream error'), { status: 400, code: 'BODY_READ_ERROR' }));
    });

    req.on('aborted', () => {
      fail(Object.assign(new Error('Request stream aborted'), { status: 400, code: 'REQUEST_ABORTED' }));
    });
  });
}

function parseDotEnvValue(rawVal) {
  const s = String(rawVal || '').trim();
  if (!s) return '';

  if (s.startsWith('"')) {
    let i = 1;
    let body = '';
    while (i < s.length) {
      const ch = s[i];
      if (ch === '\\' && i + 1 < s.length) {
        body += ch + s[i + 1];
        i += 2;
        continue;
      }
      if (ch === '"') break;
      body += ch;
      i += 1;
    }
    return body.replace(/\\([nrt"\\])/g, (_m, esc) => {
      if (esc === 'n') return '\n';
      if (esc === 'r') return '\r';
      if (esc === 't') return '\t';
      return esc;
    });
  }

  if (s.startsWith("'")) {
    const closeIdx = s.indexOf("'", 1);
    return closeIdx >= 1 ? s.slice(1, closeIdx) : s.slice(1);
  }

  const commentMatch = s.match(/\s+#/);
  return commentMatch ? s.slice(0, commentMatch.index).trim() : s;
}

function loadDotEnvBomSafe(filePath, targetEnv = process.env) {
  if (!filePath || !existsSync(filePath)) return false;
  try {
    let content = readFileSync(filePath, 'utf8');
    if (content.charCodeAt(0) === 0xfeff) {
      content = content.slice(1);
    }
    const lines = content.split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const cleaned = line.startsWith('export ') ? line.slice('export '.length).trim() : line;
      const eqIdx = cleaned.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = cleaned.slice(0, eqIdx).trim();
      if (!key || FORBIDDEN_ENV_KEYS.has(key) || !ENV_VAR_RE.test(key)) continue;
      if (Object.prototype.hasOwnProperty.call(targetEnv, key)) continue;
      targetEnv[key] = parseDotEnvValue(cleaned.slice(eqIdx + 1));
    }
    return true;
  } catch {
    return false;
  }
}

function readHeader(headers, targetLower) {
  if (!headers || typeof headers !== 'object') return undefined;
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === targetLower) {
      const val = headers[key];
      return Array.isArray(val) ? val[0] : val;
    }
  }
  return undefined;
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

function readTlsMaterialFileSync(filePath, label) {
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
 * Resolve optional TLS / mTLS server options for IEC 62443-3-3 SC-8 transport confidentiality.
 * Fail-closed rules:
 *  - Partial cert/key config (cert without key or key without cert, or CA/mTLS without cert+key)
 *    throws an explicit startup error and NEVER silently downgrades to plain HTTP.
 *  - Enabling requireClientCert (strict mTLS) without a CA bundle throws an explicit startup error.
 *  - Always enforces TLSv1.2 minimum protocol version on the HTTPS server.
 *
 * @param {null | undefined | {
 *   certPath?: string,
 *   keyPath?: string,
 *   caPath?: string | string[],
 *   requireClientCert?: boolean,
 *   cert?: string | Buffer,
 *   key?: string | Buffer,
 *   ca?: string | Buffer | Array<string | Buffer>,
 * }} tls
 * @returns {null | import('node:https').ServerOptions}
 */
function resolveWitnessTlsOptions(tls) {
  if (tls === null || tls === undefined) return null;
  if (typeof tls !== 'object' || Array.isArray(tls)) {
    throw new Error('TLS configuration invalid: tls must be an object when provided');
  }

  const hasInlineCert = isNonEmptyPemOrBuffer(tls.cert);
  const hasCertPath = isNonEmptyPath(tls.certPath);
  const hasCert = hasInlineCert || hasCertPath;

  const hasInlineKey = isNonEmptyPemOrBuffer(tls.key);
  const hasKeyPath = isNonEmptyPath(tls.keyPath);
  const hasKey = hasInlineKey || hasKeyPath;

  const hasInlineCa = isNonEmptyCaMaterial(tls.ca);
  const hasCaPath = isNonEmptyCaPath(tls.caPath);
  const hasCa = hasInlineCa || hasCaPath;

  const requireClientCert = Boolean(tls.requireClientCert);

  if (!hasCert && !hasKey && !hasCa && !requireClientCert) {
    return null;
  }

  // Fail-closed: NEVER silently downgrade to plain HTTP when TLS/mTLS was partially configured.
  if (hasCert !== hasKey) {
    throw new Error('TLS configuration incomplete: both cert and key are required');
  }
  if (requireClientCert && !hasCa) {
    throw new Error('mTLS requires caPath/ca when requireClientCert is enabled');
  }
  if (!hasCert || !hasKey) {
    throw new Error('TLS configuration incomplete: both cert and key are required');
  }

  const cert = hasInlineCert ? tls.cert : readTlsMaterialFileSync(tls.certPath, 'cert');
  const key = hasInlineKey ? tls.key : readTlsMaterialFileSync(tls.keyPath, 'key');
  let ca;
  if (hasInlineCa) {
    ca = tls.ca;
  } else if (hasCaPath) {
    ca = Array.isArray(tls.caPath)
      ? tls.caPath.map((p) => readTlsMaterialFileSync(p, 'ca'))
      : readTlsMaterialFileSync(tls.caPath, 'ca');
  }

  // IEC 62443-3-3 SC-8 / SR 4.3: Enforce TLSv1.2+ and, when mTLS is enabled, strict client cert validation.
  const httpsOptions = {
    cert,
    key,
    minVersion: 'TLSv1.2',
  };
  if (ca !== undefined) {
    httpsOptions.ca = ca;
  }
  if (requireClientCert) {
    httpsOptions.requestCert = true;
    httpsOptions.rejectUnauthorized = true;
  }
  return httpsOptions;
}

/**
 * Create a standalone HMAC-SHA256 authenticated Witness / Arbiter HTTP/HTTPS server.
 *
 * @param {{
 *   secret: string,
 *   port?: number,
 *   host?: string,
 *   defaultTtlMs?: number,
 *   replayWindowMs?: number,
 *   allowedNodeIds?: string[] | Set<string> | null,
 *   leaseFile?: string | null,
 *   startupGraceMs?: number | null,
 *   clock?: { nowMs?: () => number },
 *   tls?: {
 *     certPath?: string,
 *     keyPath?: string,
 *     caPath?: string | string[],
 *     requireClientCert?: boolean,
 *     cert?: string | Buffer,
 *     key?: string | Buffer,
 *     ca?: string | Buffer | Array<string | Buffer>,
 *   } | null,
 * }} options
 */
export function createWitnessServer({
  secret,
  port = 4899,
  host = '0.0.0.0',
  defaultTtlMs = 10000,
  replayWindowMs = 30000,
  allowedNodeIds = null,
  leaseFile = null,
  startupGraceMs = 0,
  clock = null,
  tls = null,
} = {}) {
  const trimmedSecret = typeof secret === 'string' ? secret.trim() : '';
  if (!trimmedSecret || trimmedSecret.length < MIN_SECRET_LENGTH) {
    throw new Error(
      `Witness server fail-closed: secret must be a string of at least ${MIN_SECRET_LENGTH} characters.`
    );
  }

  // Validate and load optional TLS / mTLS credentials synchronously before binding the socket.
  const tlsOptions = resolveWitnessTlsOptions(tls);
  const useTls = Boolean(tlsOptions);
  const protocol = useTls ? 'https' : 'http';

  const safeDefaultTtlMs = Number.isFinite(defaultTtlMs) && defaultTtlMs >= 1000
    ? Math.trunc(defaultTtlMs)
    : 10000;
  const replayGuard = createReplayGuard({ windowMs: replayWindowMs });
  const configuredAllowlist = allowedNodeIds instanceof Set
    ? (allowedNodeIds.size > 0 ? allowedNodeIds : null)
    : (Array.isArray(allowedNodeIds) && allowedNodeIds.length > 0 ? new Set(allowedNodeIds) : null);

  const resolvedLeaseFile = typeof leaseFile === 'string' && leaseFile.trim()
    ? path.resolve(leaseFile.trim())
    : null;

  /** @type {Map<string, { holderNodeId: string, epoch: number, expiresAtMs: number, healthScore: number, configHash: string, grantedAtMs: number }>} */
  const leases = new Map();
  const startedAtMs = Date.now();
  let persistChain = Promise.resolve();
  let persistSeq = 0;

  function nowMs() {
    return typeof clock?.nowMs === 'function' ? clock.nowMs() : Date.now();
  }

  // Load persisted leases synchronously on boot when leaseFile is configured
  let loadedLeaseFile = false;
  if (resolvedLeaseFile && existsSync(resolvedLeaseFile)) {
    try {
      const raw = readFileSync(resolvedLeaseFile, 'utf8');
      const parsed = JSON.parse(raw);
      const ts = nowMs();
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [cid, entry] of Object.entries(parsed)) {
          if (!CLUSTER_ID_RE.test(cid) || !entry || typeof entry !== 'object') continue;
          if (!NODE_ID_RE.test(String(entry.holderNodeId || ''))) continue;
          const expiresAtMs = Number(entry.expiresAtMs);
          if (!Number.isFinite(expiresAtMs) || expiresAtMs <= ts) continue;
          if (leases.size >= MAX_LEASES) break;
          leases.set(cid, {
            holderNodeId: String(entry.holderNodeId),
            epoch: Number.isInteger(entry.epoch) && entry.epoch >= 0 ? entry.epoch : 0,
            expiresAtMs,
            healthScore: Number.isFinite(Number(entry.healthScore)) ? Number(entry.healthScore) : 100,
            configHash: typeof entry.configHash === 'string' ? entry.configHash : '',
            grantedAtMs: Number.isFinite(Number(entry.grantedAtMs)) ? Number(entry.grantedAtMs) : ts,
          });
        }
        loadedLeaseFile = true;
      }
    } catch {
      // Fall back to empty leases; startup grace applies if configured
    }
  }

  const effectiveGraceMs = Number.isFinite(startupGraceMs) && startupGraceMs > 0 && !loadedLeaseFile
    ? Math.trunc(startupGraceMs)
    : 0;
  const startupGraceUntilMs = effectiveGraceMs > 0 ? nowMs() + effectiveGraceMs : 0;

  function pruneExpiredLeases(ts) {
    for (const [cid, lease] of leases.entries()) {
      if (lease.expiresAtMs <= ts) {
        leases.delete(cid);
      }
    }
  }

  function persistLeasesAsync() {
    if (!resolvedLeaseFile) return Promise.resolve();
    const snapshot = {};
    for (const [cid, lease] of leases.entries()) {
      snapshot[cid] = { ...lease };
    }
    const payload = JSON.stringify(snapshot);
    const parentDir = path.dirname(resolvedLeaseFile);

    const next = persistChain.then(async () => {
      await fs.mkdir(parentDir, { recursive: true });
      persistSeq += 1;
      const tmpPath = `${resolvedLeaseFile}.tmp.${process.pid}.${persistSeq}`;
      let fh = null;
      try {
        fh = await fs.open(tmpPath, 'w');
        await fh.writeFile(payload, 'utf8');
        await fh.sync();
        await fh.close();
        fh = null;
        await fs.rename(tmpPath, resolvedLeaseFile);
      } catch (err) {
        if (fh) {
          try { await fh.close(); } catch {}
        }
        try { await fs.unlink(tmpPath); } catch {}
        throw err;
      }
    });
    persistChain = next.catch(() => {});
    return next;
  }

  // C-03: STRICT lease exclusivity — NEVER hijack an unexpired witness lease!
  // Only grant if lease is expired/absent OR caller is already the active holder.
  function evaluateVote({ clusterId, nodeId, epoch, healthScore, configHash, ttlMs, ts }) {
    pruneExpiredLeases(ts);

    if (startupGraceUntilMs > 0 && ts < startupGraceUntilMs) {
      return {
        ok: true,
        granted: false,
        clusterId,
        holderNodeId: null,
        epoch: null,
        expiresAtMs: null,
        retryAfterMs: Math.max(0, startupGraceUntilMs - ts),
        reason: 'witness_startup_grace_window',
      };
    }

    const existing = leases.get(clusterId) || null;
    const isExpired = !existing || existing.expiresAtMs <= ts;
    const isSameHolder = Boolean(existing && !isExpired && existing.holderNodeId === nodeId);

    if (!existing && leases.size >= MAX_LEASES) {
      return {
        ok: false,
        status: 503,
        granted: false,
        code: 'LEASE_TABLE_FULL',
        error: `Witness lease capacity reached (${MAX_LEASES} active clusters)`,
      };
    }

    if (isExpired || isSameHolder) {
      const nextEpoch = existing && !isExpired && isSameHolder
        ? Math.max(existing.epoch, epoch)
        : epoch;
      const nextLease = {
        holderNodeId: nodeId,
        epoch: nextEpoch,
        expiresAtMs: ts + ttlMs,
        healthScore,
        configHash,
        grantedAtMs: isSameHolder && existing ? existing.grantedAtMs : ts,
      };
      leases.set(clusterId, nextLease);
      return {
        ok: true,
        granted: true,
        mutated: true,
        clusterId,
        holderNodeId: nextLease.holderNodeId,
        epoch: nextLease.epoch,
        expiresAtMs: nextLease.expiresAtMs,
        reason: isSameHolder ? 'lease_renewed' : 'lease_acquired',
      };
    }

    return {
      ok: true,
      granted: false,
      clusterId,
      holderNodeId: existing.holderNodeId,
      epoch: existing.epoch,
      expiresAtMs: existing.expiresAtMs,
      reason: 'lease_held_by_peer',
    };
  }

  async function authenticateWitnessPost(req, res, parsedUrl) {
    if (!checkWitnessRateLimit(req?.socket?.remoteAddress || 'unknown')) {
      sendJson(res, 429, { ok: false, code: 'RATE_LIMITED', error: 'Too many witness requests.' });
      return null;
    }
    let rawBody;
    try {
      rawBody = await readRawBody(req, MAX_BODY_BYTES);
    } catch (err) {
      const status = err?.status || 400;
      const isTooLarge = status === 413;
      sendJson(
        res,
        status,
        {
          ok: false,
          code: err?.code || 'BODY_ERROR',
          error: err?.message || 'Failed to read request body',
        },
        isTooLarge ? { Connection: 'close' } : null
      );
      if (isTooLarge) {
        req.destroy?.();
      }
      return null;
    }

    const claimedNodeId = String(readHeader(req.headers, CLUSTER_AUTH_HEADERS.nodeId) || '').trim();
    const expectedNodes = configuredAllowlist
      ? configuredAllowlist
      : (NODE_ID_RE.test(claimedNodeId) ? [claimedNodeId] : []);

    const ts = nowMs();
    const auth = replayGuard.verify({
      secret: trimmedSecret,
      expectedNodeIds: expectedNodes,
      method: 'POST',
      path: `${parsedUrl.pathname}${parsedUrl.search}`,
      body: rawBody,
      headers: req.headers,
      nowMs: ts,
    });

    if (!auth.ok) {
      sendJson(res, 401, {
        ok: false,
        code: auth.code,
        error: auth.reason,
      });
      return null;
    }

    let body;
    try {
      body = rawBody.trim() ? JSON.parse(rawBody) : {};
    } catch {
      sendJson(res, 400, { ok: false, code: 'INVALID_JSON', error: 'Invalid JSON request body' });
      return null;
    }

    const clusterId = typeof body?.clusterId === 'string' ? body.clusterId.trim() : '';
    if (!clusterId || !CLUSTER_ID_RE.test(clusterId)) {
      sendJson(res, 400, { ok: false, code: 'INVALID_CLUSTER_ID', error: 'Valid clusterId is required' });
      return null;
    }
    if (auth.clusterId && auth.clusterId !== clusterId) {
      sendJson(res, 403, {
        ok: false,
        code: 'CLUSTER_ID_MISMATCH',
        error: 'Body clusterId must match authenticated x-ngx-cluster-id header',
      });
      return null;
    }

    const bodyNodeId = typeof body?.nodeId === 'string' ? body.nodeId.trim() : auth.nodeId;
    if (bodyNodeId !== auth.nodeId) {
      sendJson(res, 403, {
        ok: false,
        code: 'NODE_ID_MISMATCH',
        error: 'Body nodeId must match authenticated x-cluster-node-id header',
      });
      return null;
    }

    return { auth, body, clusterId, ts };
  }

  async function handleRequest(req, res) {
    const method = (req.method || 'GET').toUpperCase();
    let parsedUrl;
    try {
      parsedUrl = new URL(req.url || '/', 'http://localhost');
    } catch {
      sendJson(res, 400, { ok: false, error: 'Malformed request URL' });
      return;
    }

    const pathname = parsedUrl.pathname;

    // Minimal non-sensitive health endpoint
    if (pathname === '/api/witness/health') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed' });
        return;
      }
      const ts = nowMs();
      pruneExpiredLeases(ts);
      sendJson(res, 200, {
        ok: true,
        clusters: leases.size,
        uptimeSec: Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
      });
      return;
    }

    // Authenticated witness vote endpoint
    if (pathname === '/api/witness/vote') {
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed' });
        return;
      }

      const verified = await authenticateWitnessPost(req, res, parsedUrl);
      if (!verified) return;
      const { auth, body, clusterId, ts } = verified;

      const epoch = Number.isInteger(body?.epoch) && body.epoch >= 0 ? body.epoch : 0;
      const healthScore = typeof body?.healthScore === 'number' && Number.isFinite(body.healthScore)
        ? Math.max(0, Math.min(100, body.healthScore))
        : 100;
      const configHash = typeof body?.configHash === 'string' ? body.configHash.trim() : '';
      const rawTtl = Number(body?.ttlMs);
      const ttlMs = Number.isFinite(rawTtl)
        ? Math.max(1000, Math.min(120000, Math.trunc(rawTtl)))
        : safeDefaultTtlMs;

      const decision = evaluateVote({
        clusterId,
        nodeId: auth.nodeId,
        epoch,
        healthScore,
        configHash,
        ttlMs,
        ts,
      });

      if (decision.mutated) {
        await persistLeasesAsync();
      }
      const httpStatus = decision.status || 200;
      const { mutated: _mutated, status: _status, ...cleanDecision } = decision;
      sendJson(res, httpStatus, cleanDecision);
      return;
    }

    // Authenticated explicit lease release endpoint — ONLY current holder can release its own lease (C-03)
    if (pathname === '/api/witness/release') {
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed' });
        return;
      }

      const verified = await authenticateWitnessPost(req, res, parsedUrl);
      if (!verified) return;
      const { auth, clusterId, ts } = verified;

      pruneExpiredLeases(ts);
      const existing = leases.get(clusterId) || null;
      if (!existing || existing.expiresAtMs <= ts) {
        leases.delete(clusterId);
        sendJson(res, 200, {
          ok: true,
          released: false,
          clusterId,
          reason: 'no_active_lease',
        });
        return;
      }

      if (existing.holderNodeId !== auth.nodeId) {
        sendJson(res, 403, {
          ok: false,
          released: false,
          code: 'NOT_LEASE_HOLDER',
          error: 'Only the current lease holder can release the witness lease',
          clusterId,
          holderNodeId: existing.holderNodeId,
        });
        return;
      }

      leases.delete(clusterId);
      await persistLeasesAsync();
      sendJson(res, 200, {
        ok: true,
        released: true,
        clusterId,
        previousHolderNodeId: auth.nodeId,
      });
      return;
    }

    // Authenticated passive lease status endpoint (enables 3-node + Witness passive standby quorum check)
    if (pathname === '/api/witness/status') {
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed' });
        return;
      }

      const verified = await authenticateWitnessPost(req, res, parsedUrl);
      if (!verified) return;
      const { clusterId, ts } = verified;

      pruneExpiredLeases(ts);
      const active = leases.get(clusterId) || null;
      sendJson(res, 200, {
        ok: true,
        reachable: true,
        clusterId,
        holderNodeId: active ? active.holderNodeId : null,
        epoch: active ? active.epoch : null,
        expiresAtMs: active ? active.expiresAtMs : null,
      });
      return;
    }

    sendJson(res, 404, { ok: false, error: `Unknown witness route: ${pathname}` });
  }

  const requestListener = (req, res) => {
    handleRequest(req, res).catch(() => {
      if (!res.writableEnded && !res.destroyed) {
        sendJson(res, 500, { ok: false, error: 'Witness internal error.' });
      }
    });
  };

  // IEC 62443-3-3 SC-8: Use TLS 1.2+ (and optional strict mTLS) when TLS credentials are configured.
  const server = useTls
    ? https.createServer(tlsOptions, requestListener)
    : http.createServer(requestListener);

  function start() {
    return new Promise((resolve, reject) => {
      const onError = (err) => {
        server.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.off('error', onError);
        const addr = server.address();
        const resolvedHost = typeof addr === 'object' && addr ? addr.address : host;
        const resolvedPort = typeof addr === 'object' && addr ? addr.port : port;
        const urlHost = String(resolvedHost).includes(':') && !String(resolvedHost).startsWith('[')
          ? `[${resolvedHost}]`
          : resolvedHost;
        resolve({
          host: resolvedHost,
          port: resolvedPort,
          protocol,
          url: `${protocol}://${urlHost}:${resolvedPort}`,
        });
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, host);
    });
  }

  function stop() {
    return new Promise((resolve) => {
      const done = () => persistChain.finally(() => resolve());
      try {
        server.closeAllConnections?.();
      } catch {
        // Ignore closeAllConnections errors
      }
      if (!server.listening) {
        done();
        return;
      }
      server.close(() => done());
    });
  }

  function getLeases() {
    const out = {};
    for (const [cid, lease] of leases.entries()) {
      out[cid] = { ...lease };
    }
    return out;
  }

  function getAddress() {
    return server.address();
  }

  return {
    server,
    start,
    stop,
    getLeases,
    getAddress,
    protocol,
  };
}

function readWitnessSecretEnvVarFromProjectJson(cwd) {
  try {
    const pjPath = path.join(cwd, 'project.json');
    if (!existsSync(pjPath)) return '';
    const raw = readFileSync(pjPath, 'utf8');
    const parsed = JSON.parse(raw);
    const candidate =
      parsed?.featureConfig?.redundancy?.witness?.secretEnvVar ||
      parsed?.redundancy?.witness?.secretEnvVar ||
      '';
    const trimmed = String(candidate || '').trim();
    return ENV_VAR_RE.test(trimmed) ? trimmed : '';
  } catch {
    return '';
  }
}

// Standalone CLI execution entrypoint
const isDirectCli = Boolean(
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
);

if (isDirectCli) {
  const cwd = process.cwd();
  const moduleRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
  loadDotEnvBomSafe(path.join(cwd, '.env'), process.env);
  if (moduleRoot !== cwd) {
    loadDotEnvBomSafe(path.join(moduleRoot, '.env'), process.env);
  }

  const configuredVarName = (() => {
    const fromEnv = String(process.env.WITNESS_SECRET_ENV_VAR || '').trim();
    if (fromEnv && ENV_VAR_RE.test(fromEnv)) return fromEnv;
    return readWitnessSecretEnvVarFromProjectJson(cwd);
  })();

  const secret = String(
    (configuredVarName ? process.env[configuredVarName] : '') ||
    process.env.REDUNDANCY_WITNESS_SECRET ||
    process.env.WITNESS_SECRET ||
    ''
  ).trim();

  if (!secret || secret.length < MIN_SECRET_LENGTH) {
    const expectedVar = configuredVarName || 'REDUNDANCY_WITNESS_SECRET';
    console.error(
      `[WITNESS] Fail-closed: ${expectedVar} must be set and at least ${MIN_SECRET_LENGTH} characters.`
    );
    process.exit(1);
  }

  const port = Number(process.env.REDUNDANCY_WITNESS_PORT || process.env.WITNESS_PORT || process.env.PORT || 4899);
  const host = String(process.env.WITNESS_HOST || '0.0.0.0').trim();
  const rawTtl = Number(process.env.WITNESS_TTL_MS || 10000);
  const defaultTtlMs = Number.isFinite(rawTtl) && rawTtl >= 1000 ? Math.trunc(rawTtl) : 10000;
  const leaseFile = String(process.env.WITNESS_LEASE_FILE || '').trim() || null;
  const rawGrace = process.env.WITNESS_STARTUP_GRACE_MS;
  const startupGraceMs = rawGrace !== undefined && rawGrace !== ''
    ? Math.max(0, Math.trunc(Number(rawGrace) || 0))
    : defaultTtlMs;
  const allowedNodesRaw = String(process.env.WITNESS_ALLOWED_NODES || '').trim();
  const allowedNodeIds = allowedNodesRaw
    ? allowedNodesRaw.split(',').map((s) => s.trim()).filter(Boolean)
    : null;

  // IEC 62443-3-3 SC-8: Optional TLS / mTLS transport configuration from environment.
  const tlsCertPath = String(process.env.REDUNDANCY_WITNESS_TLS_CERT_PATH || '').trim();
  const tlsKeyPath = String(process.env.REDUNDANCY_WITNESS_TLS_KEY_PATH || '').trim();
  const tlsCaPath = String(process.env.REDUNDANCY_WITNESS_TLS_CA_PATH || '').trim();
  const tlsRequireClientCert =
    String(process.env.REDUNDANCY_WITNESS_TLS_REQUIRE_CLIENT_CERT || '').trim().toLowerCase() === 'true';
  const hasAnyTlsEnv = Boolean(tlsCertPath || tlsKeyPath || tlsCaPath || tlsRequireClientCert);
  const tls = hasAnyTlsEnv
    ? {
        ...(tlsCertPath ? { certPath: tlsCertPath } : {}),
        ...(tlsKeyPath ? { keyPath: tlsKeyPath } : {}),
        ...(tlsCaPath ? { caPath: tlsCaPath } : {}),
        requireClientCert: tlsRequireClientCert,
      }
    : null;

  let witness;
  try {
    witness = createWitnessServer({
      secret,
      port: Number.isInteger(port) && port >= 0 ? port : 4899,
      host,
      defaultTtlMs,
      leaseFile,
      startupGraceMs,
      allowedNodeIds,
      tls,
    });
  } catch (err) {
    console.error(`[WITNESS] Failed to initialize: ${err?.message || err}`);
    process.exit(1);
  }

  witness
    .start()
    .then((addr) => {
      console.log(`[WITNESS] MERGE SCADA Witness Server listening on ${addr.url}`);
    })
    .catch((err) => {
      console.error(`[WITNESS] Failed to start: ${err?.message || err}`);
      process.exit(1);
    });

  const shutdown = () => {
    witness.stop().finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
