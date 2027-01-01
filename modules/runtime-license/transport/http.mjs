// Hardened HTTP Transport for Runnable Project Runtime License Gate & Peer Sync (Phase 4).
// Routes under `/api/runtime-license/*`:
//   - GET  /api/runtime-license/status          (Pre-activation wizard info; post-activation full details require RBAC session!)
//   - POST /api/runtime-license/activate/online (First-run online activation; post-activation Admin/Engineer RBAC)
//   - POST /api/runtime-license/airgap/request  (Air-gap .req generator; post-activation Admin/Engineer RBAC)
//   - POST /api/runtime-license/airgap/import   (Air-gap .ngxlic offline import; post-activation Admin/Engineer RBAC)
//   - POST /api/runtime-license/peer-sync       (Pre-auth LAN Primary/Standby sync — Mutual HMAC-SHA256 + Anti-Replay!)
//   - POST /api/runtime-license/check-now       (Admin/Engineer RBAC-gated + rate-limited integrity & peer sync trigger)

import { DEFAULTS } from '../domain/constants.mjs';
import {
  buildSignedPeerSyncResponseHeaders,
  createPeerSyncReplayGuard,
} from '../domain/peerAuth.mjs';

const MAX_RATE_BUCKETS = 512;
const PEER_SYNC_MAX_PER_WINDOW = 120;
const PEER_SYNC_RATE_WINDOW_MS = 60_000;
const CHECK_NOW_MAX_PER_WINDOW = 20;
const CHECK_NOW_RATE_WINDOW_MS = 60_000;

const SAFE_GATEWAY_ERROR_CODES = new Set([
  'AUTHORITY_UNREACHABLE',
  'AUTHORITY_TIMEOUT',
  'AUTHORITY_DNS_FAILED',
  'PINNED_TLS_FAILED',
  'REDIRECT_BLOCKED',
  'RESPONSE_TOO_LARGE',
  'INVALID_AUTHORITY_RESPONSE',
  'SEALED_ENVELOPE_REQUIRED',
  'ONLINE_DECRYPT_FAILED',
  'SERVICE_CLOSED',
]);

function sendJson(res, status, payload, extraHeaders = null) {
  if (!res || res.writableEnded || res.destroyed) return '';
  const bodyStr = JSON.stringify(payload);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  if (extraHeaders && typeof extraHeaders === 'object') {
    for (const [k, v] of Object.entries(extraHeaders)) {
      if (v !== undefined && v !== null) res.setHeader(k, String(v));
    }
  }
  res.end(bodyStr);
  return bodyStr;
}

function readRawBody(req, maxBytes = DEFAULTS.MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const declared = Number(req?.headers?.['content-length']);
    if (Number.isFinite(declared) && declared > maxBytes) {
      req.pause?.();
      reject(Object.assign(new Error(`Request payload exceeds ${maxBytes} bytes.`), { status: 413, code: 'PAYLOAD_TOO_LARGE' }));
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
        fail(Object.assign(new Error(`Request payload exceeds ${maxBytes} bytes.`), { status: 413, code: 'PAYLOAD_TOO_LARGE' }));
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
      fail(Object.assign(new Error(err?.message || 'Body stream error.'), { status: 400, code: 'BODY_READ_ERROR' }));
    });
    req.on('aborted', () => {
      fail(Object.assign(new Error('Request aborted.'), { status: 400, code: 'REQUEST_ABORTED' }));
    });
  });
}

function extractClientIp(req) {
  return String(req?.socket?.remoteAddress || 'unknown').trim();
}

function isEngineerOrAdminUser(user) {
  if (!user || typeof user !== 'object') return false;
  if (user.is_admin === true || user.is_admin === 1 || user.isAdmin === true) return true;
  const role = String(user.roleName || user.role || '').trim().toLowerCase();
  return role === 'engineer' || role === 'admin' || role === 'administrator';
}

function checkSameOriginCsrf(req) {
  const secFetchSite = String(req?.headers?.['sec-fetch-site'] || '').trim().toLowerCase();
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    return { ok: false, code: 'CSRF_FORBIDDEN', error: 'Cross-site request blocked by CSRF policy.' };
  }

  const host = String(req?.headers?.host || '').trim().toLowerCase();
  if (!host) {
    return { ok: false, code: 'CSRF_HOST_REQUIRED', error: 'Host header is required for state-changing requests.' };
  }
  const origin = String(req?.headers?.origin || '').trim();
  const referer = String(req?.headers?.referer || '').trim();

  if (origin) {
    try {
      const parsedOrigin = new URL(origin);
      if (parsedOrigin.protocol !== 'http:' && parsedOrigin.protocol !== 'https:') {
        return { ok: false, code: 'CSRF_ORIGIN_MISMATCH', error: 'Unsupported Origin protocol.' };
      }
      if (parsedOrigin.host.toLowerCase() !== host) {
        return { ok: false, code: 'CSRF_ORIGIN_MISMATCH', error: 'Request Origin does not match runtime host.' };
      }
    } catch {
      return { ok: false, code: 'CSRF_ORIGIN_MISMATCH', error: 'Malformed Origin header.' };
    }
    return { ok: true };
  }

  if (referer) {
    try {
      const parsedRef = new URL(referer);
      if (parsedRef.protocol !== 'http:' && parsedRef.protocol !== 'https:') {
        return { ok: false, code: 'CSRF_ORIGIN_MISMATCH', error: 'Unsupported Referer protocol.' };
      }
      if (parsedRef.host.toLowerCase() !== host) {
        return { ok: false, code: 'CSRF_ORIGIN_MISMATCH', error: 'Request Referer does not match runtime host.' };
      }
    } catch {
      return { ok: false, code: 'CSRF_ORIGIN_MISMATCH', error: 'Malformed Referer header.' };
    }
    return { ok: true };
  }

  return { ok: false, code: 'CSRF_ORIGIN_REQUIRED', error: 'Origin or Referer header is required for state-changing requests.' };
}

function checkJsonContentType(req) {
  const ct = String(req?.headers?.['content-type'] || '').trim().toLowerCase();
  const mediaType = ct.split(';')[0].trim();
  if (mediaType !== 'application/json') {
    return { ok: false, code: 'UNSUPPORTED_MEDIA_TYPE', error: 'Content-Type must be application/json.' };
  }
  return { ok: true };
}

function createBoundedRateLimiter(maxPerWindow, windowMs) {
  const buckets = new Map();
  return function check(key) {
    const now = Date.now();
    let bucket = buckets.get(key);
    if (!bucket || now - bucket.windowStart >= windowMs) {
      if (buckets.size >= MAX_RATE_BUCKETS) {
        for (const [k, b] of buckets.entries()) {
          if (now - b.windowStart >= windowMs) buckets.delete(k);
        }
        while (buckets.size >= MAX_RATE_BUCKETS) {
          buckets.delete(buckets.keys().next().value);
        }
      }
      bucket = { windowStart: now, count: 0 };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    if (bucket.count > maxPerWindow) {
      const retryAfterSec = Math.max(1, Math.ceil((bucket.windowStart + windowMs - now) / 1000));
      return { ok: false, retryAfterSec };
    }
    return { ok: true };
  };
}

export function createRuntimeLicenseHttpHandler({
  service,
  tagExpansionHttpHandler = null,
  getRedundancyClusterContext = () => null,
  resolveRbacSession = null,
  maxActivationAttemptsPerWindow = DEFAULTS.MAX_ACTIVATION_ATTEMPTS_PER_WINDOW,
  rateWindowMs = DEFAULTS.ACTIVATION_RATE_WINDOW_MS,
} = {}) {
  if (!service) throw new Error('createRuntimeLicenseHttpHandler requires service.');

  const peerReplayGuard = createPeerSyncReplayGuard({ windowMs: DEFAULTS.PEER_REPLAY_WINDOW_MS });
  const checkActivationRate = createBoundedRateLimiter(maxActivationAttemptsPerWindow, rateWindowMs);
  const checkPeerSyncRate = createBoundedRateLimiter(PEER_SYNC_MAX_PER_WINDOW, PEER_SYNC_RATE_WINDOW_MS);
  const checkNowRate = createBoundedRateLimiter(CHECK_NOW_MAX_PER_WINDOW, CHECK_NOW_RATE_WINDOW_MS);
  const checkTagUnlockRate = createBoundedRateLimiter(20, 5 * 60 * 1000);

  async function resolveCurrentSession(req) {
    if (req?.rbacSession?.authenticated && req.rbacSession.user) {
      return req.rbacSession;
    }
    if (typeof resolveRbacSession === 'function') {
      try {
        return (await resolveRbacSession(req)) || { authenticated: false, user: null };
      } catch {
        return { authenticated: false, user: null };
      }
    }
    return { authenticated: false, user: null };
  }

  async function requireAdminOrEngineerIfRunning(req, res) {
    if (!service.isRuntimeAllowedToStart()) {
      return { ok: true, user: null };
    }
    const session = await resolveCurrentSession(req);
    if (!session?.authenticated || !session?.user) {
      sendJson(res, 401, {
        ok: false,
        code: 'UNAUTHORIZED',
        error: 'Authentication required to manage runtime license after activation.',
      });
      return { ok: false, user: null };
    }
    if (!isEngineerOrAdminUser(session.user)) {
      sendJson(res, 403, {
        ok: false,
        code: 'ENGINEER_OR_ADMIN_REQUIRED',
        error: 'Admin or Engineer privileges are required to modify runtime licensing.',
      });
      return { ok: false, user: null };
    }
    return { ok: true, user: session.user };
  }

  async function handleHttp(req, res, pathname, url) {
    if (!pathname || (pathname !== '/api/runtime-license' && !pathname.startsWith('/api/runtime-license/'))) {
      return false;
    }

    const subPath = pathname === '/api/runtime-license'
      ? '/'
      : pathname.slice('/api/runtime-license'.length) || '/';
    const method = (req.method || 'GET').toUpperCase();
    const clientIp = extractClientIp(req);

    try {
      // 1. GET /api/runtime-license/status
      // Pre-activation: returns wizard status; Post-activation: full telemetry requires authenticated RBAC session (RT-M6)!
      if (subPath === '/status' || subPath === '/') {
        if (method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
          return true;
        }
        if (service.isRuntimeAllowedToStart()) {
          const session = await resolveCurrentSession(req);
          if (!session?.authenticated || !session?.user) {
            sendJson(res, 200, service.getMinimalPublicStatus());
            return true;
          }
        }
        sendJson(res, 200, service.getPublicStatus());
        return true;
      }

      // 2. POST /api/runtime-license/peer-sync (Pre-auth LAN Primary/Standby Mutual HMAC-SHA256 + Anti-Replay)
      if (subPath === '/peer-sync') {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
          return true;
        }
        const peerRate = checkPeerSyncRate(clientIp);
        if (!peerRate.ok) {
          sendJson(
            res,
            429,
            { ok: false, code: 'RATE_LIMIT_EXCEEDED', error: 'Peer sync rate limit exceeded.' },
            { 'Retry-After': String(peerRate.retryAfterSec) }
          );
          return true;
        }
        const ctCheck = checkJsonContentType(req);
        if (!ctCheck.ok) {
          sendJson(res, 415, { ok: false, code: ctCheck.code, error: ctCheck.error });
          return true;
        }

        const rawBody = await readRawBody(req, DEFAULTS.MAX_BODY_BYTES);
        const clusterCtx = getRedundancyClusterContext() || {};
        if (!clusterCtx.enabled || !clusterCtx.clusterSecret) {
          sendJson(res, 403, {
            ok: false,
            code: 'PEER_SYNC_DISABLED',
            error: 'Redundant pair license sync is not configured on this runtime.',
          });
          return true;
        }

        const expectedNodeIds = Array.isArray(clusterCtx.peers)
          ? clusterCtx.peers.map((p) => p?.id).filter(Boolean)
          : [];
        const signPath = url ? `${url.pathname}${url.search}` : '/api/runtime-license/peer-sync';

        const auth = peerReplayGuard.verify({
          secret: clusterCtx.clusterSecret,
          expectedNodeIds,
          expectedClusterId: clusterCtx.clusterId || '',
          expectedTargetNodeId: clusterCtx.localNodeId || '',
          method: 'POST',
          path: signPath,
          body: rawBody,
          headers: req.headers,
        });
        if (!auth.ok) {
          sendJson(res, 401, { ok: false, code: auth.code, error: auth.reason });
          return true;
        }

        let body;
        try {
          body = rawBody.trim() ? JSON.parse(rawBody) : {};
        } catch {
          sendJson(res, 400, { ok: false, code: 'INVALID_JSON', error: 'Invalid JSON peer sync body.' });
          return true;
        }

        const result = service.handleIncomingPeerSync(body, {
          fromNodeId: auth.nodeId,
          authTimestampMs: auth.timestampMs,
        });
        const responseBody = JSON.stringify(result);
        // SECURITY (RT-H4): Sign HTTP 200 peer-sync response with cluster secret + echoed request nonce!
        const signedRespHeaders = buildSignedPeerSyncResponseHeaders({
          secret: clusterCtx.clusterSecret,
          localNodeId: clusterCtx.localNodeId || '',
          targetNodeId: auth.nodeId,
          clusterId: clusterCtx.clusterId || '',
          path: signPath,
          body: responseBody,
          requestNonce: auth.nonce,
        });
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('X-Frame-Options', 'DENY');
        for (const [k, v] of Object.entries(signedRespHeaders)) {
          res.setHeader(k, String(v));
        }
        res.end(responseBody);
        return true;
      }

      // 2b. Phase 5.1 GET /api/runtime-license/unlock-tag-limit/history (Admin/Engineer RBAC)
      if (subPath === '/unlock-tag-limit/history') {
        if (method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
          return true;
        }
        if (!service.isRuntimeAllowedToStart()) {
          sendJson(res, 403, {
            ok: false,
            code: 'LICENSE_ACTIVATION_REQUIRED',
            error: 'Runtime must be activated before viewing tag limit unlock history.',
          });
          return true;
        }
        const authRes = await requireAdminOrEngineerIfRunning(req, res);
        if (!authRes.ok) return true;
        sendJson(res, 200, {
          ok: true,
          verifiedTagLimit: service.getVerifiedTagLimit(),
          history: service.listAppliedTagUnlocks(),
        });
        return true;
      }

      // 2c. Phase 5.1 POST /api/runtime-license/unlock-tag-limit (Admin/Engineer ONLY; 403 for Operator/Viewer; 409 ALREADY_USED!)
      if (subPath === '/unlock-tag-limit') {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
          return true;
        }
        if (!service.isRuntimeAllowedToStart()) {
          sendJson(res, 403, {
            ok: false,
            code: 'LICENSE_ACTIVATION_REQUIRED',
            error: 'Runtime must be activated before applying a Tag Limit Unlock key.',
          });
          return true;
        }
        const csrf = checkSameOriginCsrf(req);
        if (!csrf.ok) {
          sendJson(res, 403, { ok: false, code: csrf.code, error: csrf.error });
          return true;
        }
        const ctCheck = checkJsonContentType(req);
        if (!ctCheck.ok) {
          sendJson(res, 415, { ok: false, code: ctCheck.code, error: ctCheck.error });
          return true;
        }
        const authRes = await requireAdminOrEngineerIfRunning(req, res);
        if (!authRes.ok) return true;

        const rateKey = `${clientIp}:${authRes.user.id || authRes.user.username}`;
        const rate = checkTagUnlockRate(rateKey);
        if (!rate.ok) {
          sendJson(
            res,
            429,
            {
              ok: false,
              code: 'RATE_LIMIT_EXCEEDED',
              error: `Too many tag unlock attempts. Retry in ${rate.retryAfterSec}s.`,
              retryAfterSec: rate.retryAfterSec,
            },
            { 'Retry-After': String(rate.retryAfterSec) }
          );
          return true;
        }

        const rawBody = await readRawBody(req, DEFAULTS.MAX_BODY_BYTES);
        let body;
        try {
          body = rawBody.trim() ? JSON.parse(rawBody) : {};
        } catch {
          sendJson(res, 400, { ok: false, code: 'INVALID_JSON', error: 'Invalid JSON request body.' });
          return true;
        }

        // Authoritative actor ALWAYS derived from authenticated RBAC session (never client-spoofed)
        const authoritativeActor = String(authRes.user.username || authRes.user.id || 'engineer').trim().slice(0, 120);
        const result = await service.applyTagLimitUnlock(body, { actor: authoritativeActor });
        sendJson(res, 200, result);
        return true;
      }

      // 2d. Phase 5.2 / 5.3 / 5.4 Tag Quota Registry, Multi-Device Selection & Standalone Feature Builder routes
      if (
        tagExpansionHttpHandler &&
        (subPath === '/tag-quota' ||
          subPath.startsWith('/tag-quota/') ||
          subPath === '/feature-builder' ||
          subPath.startsWith('/feature-builder/'))
      ) {
        const handled = await tagExpansionHttpHandler.handleHttp(req, res, subPath, url, {
          clientIp,
          checkSameOriginCsrf,
          checkJsonContentType,
          readRawBody,
          requireAdminOrEngineerIfRunning,
          resolveCurrentSession,
          isEngineerOrAdminUser,
          sendJson,
        });
        if (handled) return true;
      }

      // Browser-facing mutating routes below: enforce CSRF, exact JSON Content-Type, RBAC & Rate Limit!
      if (
        subPath === '/activate/online' ||
        subPath === '/airgap/request' ||
        subPath === '/airgap/import' ||
        subPath === '/check-now'
      ) {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
          return true;
        }
        const csrf = checkSameOriginCsrf(req);
        if (!csrf.ok) {
          sendJson(res, 403, { ok: false, code: csrf.code, error: csrf.error });
          return true;
        }
        const ctCheck = checkJsonContentType(req);
        if (!ctCheck.ok) {
          sendJson(res, 415, { ok: false, code: ctCheck.code, error: ctCheck.error });
          return true;
        }

        // Verify post-activation RBAC BEFORE consuming rate-limit budget (prevents unauth budget exhaustion RT-M5!)
        const authRes = await requireAdminOrEngineerIfRunning(req, res);
        if (!authRes.ok) return true;

        const rateKey = authRes.user ? `${clientIp}:${authRes.user.id || authRes.user.username}` : clientIp;

        if (subPath === '/check-now') {
          const checkRate = checkNowRate(rateKey);
          if (!checkRate.ok) {
            sendJson(
              res,
              429,
              { ok: false, code: 'RATE_LIMIT_EXCEEDED', error: `Too many health checks. Retry in ${checkRate.retryAfterSec}s.` },
              { 'Retry-After': String(checkRate.retryAfterSec) }
            );
            return true;
          }
          if (!service.isRuntimeAllowedToStart()) {
            sendJson(res, 409, {
              ok: false,
              code: 'NOT_ACTIVATED',
              error: 'Runtime must be activated before running offline health and peer sync checks.',
            });
            return true;
          }
          const status = service.runOfflineHealthCheck();
          const peerSyncRes = await service.runPeerSyncCycle();
          sendJson(res, 200, {
            ok: true,
            status: service.getPublicStatus(),
            peerSync: peerSyncRes,
            checkedBeforePeerSync: status.vault,
          });
          return true;
        }

        const rate = checkActivationRate(rateKey);
        if (!rate.ok) {
          sendJson(
            res,
            429,
            {
              ok: false,
              code: 'RATE_LIMIT_EXCEEDED',
              error: `Too many activation attempts. Retry in ${rate.retryAfterSec}s.`,
              retryAfterSec: rate.retryAfterSec,
            },
            { 'Retry-After': String(rate.retryAfterSec) }
          );
          return true;
        }

        const rawBody = await readRawBody(req, DEFAULTS.MAX_BODY_BYTES);
        let body;
        try {
          body = rawBody.trim() ? JSON.parse(rawBody) : {};
        } catch {
          sendJson(res, 400, { ok: false, code: 'INVALID_JSON', error: 'Invalid JSON request body.' });
          return true;
        }

        if (subPath === '/activate/online') {
          const result = await service.activateOnline(body);
          sendJson(res, 200, result);
          return true;
        }
        if (subPath === '/airgap/request') {
          const result = service.generateAirGapRequest(body);
          sendJson(res, 200, result);
          return true;
        }
        if (subPath === '/airgap/import') {
          const result = await service.importAirGapLicense(body);
          sendJson(res, 200, result);
          return true;
        }
      }

      sendJson(res, 404, { ok: false, code: 'NOT_FOUND', error: `Unknown runtime-license route: ${subPath}` });
      return true;
    } catch (err) {
      const status = Number.isInteger(err?.status) && err.status >= 400 && err.status <= 599 ? err.status : 500;
      const isTooLarge = status === 413;
      // Preserve intentional safe gateway error codes (502/503/504) while masking unexpected 500s (CA-M3 / RT-L4)
      const isSafeGatewayError =
        (status === 502 || status === 503 || status === 504) &&
        typeof err?.code === 'string' &&
        (SAFE_GATEWAY_ERROR_CODES.has(err.code) || err.code.startsWith('AUTHORITY_HTTP_'));
      const expose = status < 500 || isSafeGatewayError;
      const safeMsg = expose
        ? String(err?.message || 'License request failed.').slice(0, 500)
        : 'Internal runtime license error.';
      const errPayload = {
        ok: false,
        code: expose ? (err?.code || 'LICENSE_ERROR') : 'INTERNAL_ERROR',
        error: safeMsg,
      };
      if (expose && err?.code === 'ALREADY_USED') {
        if (err.grantId !== undefined) errPayload.grantId = err.grantId;
        if (err.appliedBy !== undefined) errPayload.appliedBy = err.appliedBy;
        if (err.appliedAt !== undefined) errPayload.appliedAt = err.appliedAt;
      }
      if (expose && err?.details && typeof err.details === 'object') {
        errPayload.details = err.details;
      }
      sendJson(
        res,
        status,
        errPayload,
        isTooLarge ? { Connection: 'close' } : null
      );
      if (isTooLarge) req.destroy?.();
      return true;
    }
  }

  return Object.freeze({ handleHttp });
}
