// Hardened Thin HTTP Transport for Central License Authority.
// - Security headers (CSP, HSTS, nosniff, DENY, no-store)
// - Trusted-proxy rightmost IP extraction (blocks X-Forwarded-For spoofing!)
// - Bounded rate limiter with FIFO eviction & unref()'d timer (public + admin auth protection)
// - Timing-safe Admin Bearer auth + failed-auth audit callback + placeholder secret rejection
// - Central prototype-pollution guard + strict Content-Type + clean 400 URL decode + clean 413 response
// - Explicit Slowloris timeouts (requestTimeout, headersTimeout, keepAliveTimeout).

import { createHash, timingSafeEqual } from 'node:crypto';
import http from 'node:http';

import { LIMITS } from '../domain/constants.mjs';
import { assertNoPrototypePollution } from '../domain/contracts.mjs';
import {
  badRequest,
  LicenseDomainError,
  notFound,
  tooManyRequests,
  unauthorized,
} from '../domain/errors.mjs';

function sha256Buf(str) {
  return createHash('sha256').update(String(str), 'utf8').digest();
}

function timingSafeTokenEquals(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string' || !expected) return false;
  return timingSafeEqual(sha256Buf(provided), sha256Buf(expected));
}

function assertStrongAdminToken(token) {
  if (typeof token !== 'string' || token.length < 32) {
    throw new Error('adminApiToken must be at least 32 characters long.');
  }
  if (/change_me|example|default|password|admin123/i.test(token)) {
    throw new Error('adminApiToken refuses placeholder or weak values.');
  }
}

function extractClientIp(req, { trustProxy = false, trustedProxies = [], trustedProxyHops = 1 } = {}) {
  const remoteIp = String(req.socket?.remoteAddress || '').trim().slice(0, 64);
  if (!trustProxy) return remoteIp;

  if (Array.isArray(trustedProxies) && trustedProxies.length > 0 && !trustedProxies.includes(remoteIp)) {
    return remoteIp;
  }

  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    const parts = xff.split(',').map((s) => s.trim()).filter(Boolean);
    const hops = Math.max(1, Number(trustedProxyHops) || 1);
    const idx = Math.max(0, parts.length - hops);
    return String(parts[idx] || remoteIp).slice(0, 64);
  }
  return remoteIp;
}

function setSecurityHeaders(res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
}

function sendJson(res, status, body, extraHeaders = {}) {
  if (res.writableEnded) return;
  setSecurityHeaders(res);
  for (const [k, v] of Object.entries(extraHeaders)) {
    res.setHeader(k, v);
  }
  res.statusCode = status;
  res.end(JSON.stringify(body));
}

function readJsonBody(req, maxBytes = LIMITS.MAX_REQUEST_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const ct = String(req.headers['content-type'] || '').toLowerCase();
    const contentLen = Number(req.headers['content-length'] || 0);
    if (Number.isFinite(contentLen) && contentLen > maxBytes) {
      reject(new LicenseDomainError(413, 'PAYLOAD_TOO_LARGE', `Request body exceeds ${maxBytes} bytes.`));
      return;
    }

    const chunks = [];
    let total = 0;
    let settled = false;

    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        req.pause();
        reject(new LicenseDomainError(413, 'PAYLOAD_TOO_LARGE', `Request body exceeds ${maxBytes} bytes.`));
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      if (total === 0) {
        resolve({});
        return;
      }
      if (!ct.includes('application/json')) {
        reject(badRequest('UNSUPPORTED_MEDIA_TYPE', 'Content-Type must be application/json.'));
        return;
      }
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(badRequest('INVALID_JSON', 'Request body must be a JSON object.'));
          return;
        }
        assertNoPrototypePollution(parsed, 'body');
        resolve(parsed);
      } catch (err) {
        if (err instanceof LicenseDomainError) {
          reject(err);
          return;
        }
        reject(badRequest('INVALID_JSON', 'Malformed JSON request body.'));
      }
    });

    req.on('error', () => {
      if (settled) return;
      settled = true;
      reject(badRequest('REQUEST_STREAM_ERROR', 'Failed to read request body.'));
    });
  });
}

function createSlidingWindowRateLimiter({ maxRequests = 20, windowMs = 60_000, maxBuckets = 10_000 } = {}) {
  /** @type {Map<string, number[]>} */
  const buckets = new Map();

  const cleanupTimer = setInterval(() => {
    const cutoff = Date.now() - windowMs;
    for (const [k, arr] of buckets.entries()) {
      if (arr.length === 0 || arr[arr.length - 1] <= cutoff) {
        buckets.delete(k);
      }
    }
  }, Math.max(10_000, windowMs));
  cleanupTimer.unref();

  function check(key) {
    const now = Date.now();
    const cutoff = now - windowMs;
    let timestamps = buckets.get(key);
    if (!timestamps) {
      if (buckets.size >= maxBuckets) {
        const oldestKey = buckets.keys().next().value;
        if (oldestKey !== undefined) buckets.delete(oldestKey);
      }
      timestamps = [];
      buckets.set(key, timestamps);
    }
    while (timestamps.length > 0 && timestamps[0] <= cutoff) {
      timestamps.shift();
    }
    if (timestamps.length >= maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((timestamps[0] + windowMs - now) / 1000));
      return { allowed: false, retryAfterSec };
    }
    timestamps.push(now);
    return { allowed: true, retryAfterSec: 0 };
  }

  function close() {
    clearInterval(cleanupTimer);
    buckets.clear();
  }

  return { check, close };
}

function decodeRouteParams(rawGroups) {
  const out = {};
  if (!rawGroups) return out;
  for (const [k, v] of Object.entries(rawGroups)) {
    try {
      out[k] = decodeURIComponent(String(v));
    } catch {
      throw badRequest('INVALID_URL_ENCODING', `Malformed percent-encoding in route parameter "${k}".`);
    }
  }
  return out;
}

export function createLicenseHttpServer({
  routes,
  adminApiToken,
  trustProxy = false,
  trustedProxies = [],
  trustedProxyHops = 1,
  publicRateLimit = { maxRequests: 25, windowMs: 60_000 },
  adminAuthFailRateLimit = { maxRequests: 15, windowMs: 60_000 },
  onAdminAuthFailure = null,
  logger = console,
}) {
  assertStrongAdminToken(adminApiToken);

  const publicLimiter = createSlidingWindowRateLimiter(publicRateLimit);
  const adminFailLimiter = createSlidingWindowRateLimiter(adminAuthFailRateLimit);

  const server = http.createServer(async (req, res) => {
    const ipAddress = extractClientIp(req, { trustProxy, trustedProxies, trustedProxyHops });
    const ispOrg = typeof req.headers['x-ngx-isp-org'] === 'string'
      ? req.headers['x-ngx-isp-org'].trim().slice(0, 120)
      : '';

    try {
      let urlObj;
      try {
        urlObj = new URL(req.url || '/', 'http://localhost');
      } catch {
        throw badRequest('INVALID_URL', 'Malformed request URL.');
      }

      const pathname = urlObj.pathname;
      const method = String(req.method || 'GET').toUpperCase();

      let matched = null;
      let rawGroups = null;
      for (const route of routes) {
        if (route.method !== method) continue;
        const m = route.pattern.exec(pathname);
        if (m) {
          matched = route;
          rawGroups = m.groups || null;
          break;
        }
      }

      if (!matched) {
        throw notFound('ROUTE_NOT_FOUND', `Endpoint ${method} ${pathname} not found.`);
      }

      const params = decodeRouteParams(rawGroups);

      if (matched.rateLimited) {
        const rl = publicLimiter.check(`${ipAddress}:${matched.rateBucket || 'public'}`);
        if (!rl.allowed) {
          res.setHeader('Retry-After', String(rl.retryAfterSec));
          throw tooManyRequests('Too many licensing requests. Please retry later.', rl.retryAfterSec);
        }
      }

      let actor = 'client';
      if (matched.requireAdmin) {
        const authHeader = String(req.headers.authorization || '');
        const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
        if (!timingSafeTokenEquals(token, adminApiToken)) {
          const failRl = adminFailLimiter.check(`admin-fail:${ipAddress}`);
          if (typeof onAdminAuthFailure === 'function') {
            try {
              await onAdminAuthFailure({ ipAddress, ispOrg, pathname, method });
            } catch {
              // Never break 401/429 response if audit logging fails
            }
          }
          if (!failRl.allowed) {
            res.setHeader('Retry-After', String(failRl.retryAfterSec));
            throw tooManyRequests('Too many failed admin authentication attempts.', failRl.retryAfterSec);
          }
          throw unauthorized('ADMIN_AUTH_REQUIRED', 'Valid Admin Bearer token is required.');
        }
        const actorHeader = typeof req.headers['x-admin-actor'] === 'string'
          ? req.headers['x-admin-actor'].trim().slice(0, 120)
          : '';
        actor = actorHeader || 'admin';
      }

      const body = method === 'GET' || method === 'HEAD'
        ? {}
        : await readJsonBody(req, matched.maxBodyBytes || LIMITS.MAX_REQUEST_BODY_BYTES);
      const query = Object.fromEntries(urlObj.searchParams.entries());

      const result = await matched.handler({
        params,
        query,
        body,
        actor,
        ipAddress,
        ispOrg,
      });

      const statusCode = matched.successStatus || 200;
      sendJson(res, statusCode, { ok: true, ...result });
    } catch (err) {
      if (err instanceof LicenseDomainError) {
        const extra = err.status === 413 ? { Connection: 'close' } : {};
        sendJson(res, err.status, err.toPublicJson(), extra);
        if (err.status === 413) {
          req.resume();
        }
        return;
      }
      if (logger && typeof logger.error === 'function') {
        logger.error('[license-server] Unhandled error:', err?.message || err);
      }
      sendJson(res, 500, {
        ok: false,
        code: 'INTERNAL_SERVER_ERROR',
        error: 'Internal licensing server error.',
      });
    }
  });

  // Explicit Slowloris / connection timeout hardening
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 5_000;

  server.on('close', () => {
    publicLimiter.close();
    adminFailLimiter.close();
  });

  return server;
}
