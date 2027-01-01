// HTTP Bridge Router + Streaming Reverse Proxy for Design Builder AI.
// - `/api/design-agent-bridge/*`: Thin SCADA facade endpoints matching MergeScadaBridgeClient.
//   Auth: constant-time `x-design-agent-bridge-token` OR verified `resolveSession(req)`. Fail-closed 401!
//   CSRF: enforces `checkBrowserCsrf(req)` on session-authenticated mutations (exempting bridge-token M2M).
//   RBAC: enforced BEFORE reading JSON request bodies on all mutating routes.
// - `/api/design-agent/*`: Reverse proxy to the Python Design Agent sidecar supporting BOTH
//   standard JSON requests AND unbuffered `text/event-stream` SSE pass-through with backpressure,
//   injecting verified `x-user-role`, `x-user-actor`, `x-user-is-admin`, and server-only
//   `x-design-agent-bridge-token` so the sidecar can verify proxy origin and prevent spoofing.

import { createHash, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import {
  checkBrowserCsrf,
  createHttpError,
  readJsonBody,
  sendJson,
} from '../_core/httpUtils.mjs';
import { assertEngineeringWriteAccess } from './scadaTools.mjs';

const BRIDGE_PREFIX = '/api/design-agent-bridge';
const AGENT_PROXY_PREFIX = '/api/design-agent';

const MUTATING_METHODS = Object.freeze(new Set(['POST', 'PUT', 'PATCH', 'DELETE']));
const MAX_BLUEPRINT_BODY_BYTES = 8 * 1024 * 1024; // 8 MiB
const MAX_COMPONENT_ASSET_BODY_BYTES = 35 * 1024 * 1024; // 35 MiB (up to 25 MiB GLB base64)
const DEFAULT_MAX_PROXY_BODY_BYTES = 35 * 1024 * 1024; // 35 MiB
const DEFAULT_PROXY_HEADER_TIMEOUT_MS = 30_000;

const HOP_BY_HOP_HEADERS = Object.freeze(
  new Set([
    'connection',
    'keep-alive',
    'proxy-authenticate',
    'proxy-authorization',
    'te',
    'trailers',
    'transfer-encoding',
    'upgrade',
    'host',
  ])
);

const STRIPPED_INBOUND_IDENTITY_HEADERS = Object.freeze(
  new Set([
    'x-user-role',
    'x-user-actor',
    'x-user-is-admin',
    'x-user-admin',
    'x-ngx-role',
    'x-ngx-actor',
    'x-scada-role',
    'x-role',
    'x-auth-role',
    'x-design-agent-bridge-token',
    'cookie',
    'authorization',
  ])
);

const SECRET_PATTERNS = [
  /sk-[A-Za-z0-9_-]{12,}/g,
  /AIza[A-Za-z0-9_-]{12,}/g,
  /gsk_[A-Za-z0-9_-]{12,}/g,
  /AQ\.[A-Za-z0-9_.-]{16,}/g,
  /Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /x-design-agent-bridge-token\s*[:=]\s*["']?[^\s"',;}{]+/gi,
  /(api[_-]?key|token|secret|password)\s*[:=]\s*["']?[^\s"',;}{]+/gi,
];

function redactSecrets(text, explicitSecret = '') {
  let out = String(text ?? '');
  if (explicitSecret && explicitSecret.length >= 6) {
    out = out.split(explicitSecret).join('[REDACTED]');
  }
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, '[REDACTED]');
  }
  return out;
}

function redactValueDeep(value, explicitSecret = '', depth = 0) {
  if (depth > 8) return '[TRUNCATED]';
  if (typeof value === 'string') return redactSecrets(value, explicitSecret);
  if (Array.isArray(value)) {
    return value.map((item) => redactValueDeep(item, explicitSecret, depth + 1));
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = redactValueDeep(v, explicitSecret, depth + 1);
    }
    return out;
  }
  return value;
}

function readHeaderString(req, name) {
  const raw = req?.headers?.[name];
  if (Array.isArray(raw)) return String(raw[0] || '').trim();
  return typeof raw === 'string' ? raw.trim() : '';
}

function safeDecodeParam(raw, label = 'URL parameter') {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw createHttpError(400, `Malformed ${label}.`, { code: 'INVALID_URI_COMPONENT' });
  }
}

/**
 * Constant-time token comparison using fixed-length SHA-256 digests so
 * neither timing nor token length can leak.
 */
function verifyBridgeTokenConstantTime(providedToken, expectedToken) {
  const provided = String(providedToken || '').trim();
  const expected = String(expectedToken || '').trim();
  if (!provided || !expected) return false;
  const a = createHash('sha256').update(provided, 'utf8').digest();
  const b = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(a, b);
}

async function resolveVerifiedSessionIdentity(req, resolveSession) {
  if (typeof resolveSession !== 'function') {
    return null;
  }
  const sess = await resolveSession(req);
  if (!sess || typeof sess !== 'object' || sess.authenticated === false) {
    return null;
  }
  const userObj = sess.user && typeof sess.user === 'object' ? sess.user : sess;
  const isAdmin = Boolean(
    userObj.is_admin === true ||
    userObj.is_admin === 1 ||
    sess.is_admin === true ||
    sess.isAdmin === true
  );
  const rawRole = userObj.role ?? sess.role ?? (isAdmin ? 'admin' : '');
  const role = String(rawRole || '').trim().toLowerCase();
  if (!role && !isAdmin) {
    return null;
  }
  const actor = String(
    userObj.actor ??
    userObj.username ??
    userObj.name ??
    userObj.email ??
    userObj.id ??
    sess.actor ??
    role ??
    'authenticated'
  ).trim() || (role || 'admin');

  const sessionFeatures = Array.isArray(userObj.features)
    ? userObj.features
    : (Array.isArray(sess.features) ? sess.features : null);

  return {
    authenticated: true,
    authSource: 'session',
    role: role || 'admin',
    actor,
    is_admin: isAdmin,
    isAdmin,
    features: sessionFeatures,
  };
}

/**
 * Enforce the `'studio'` feature gate for session-authenticated browser requests
 * (never blocks `bridge-token` M2M calls or admins).
 */
function assertStudioFeatureForSession(identity) {
  if (!identity || identity.authSource !== 'session') return;
  if (identity.is_admin || identity.isAdmin) return;
  if (Array.isArray(identity.features) && !identity.features.includes('studio')) {
    throw createHttpError(403, 'Feature "studio" is required to access Design Builder AI.', {
      code: 'FEATURE_FORBIDDEN',
      feature: 'studio',
    });
  }
}

/**
 * Authenticate requests to `/api/design-agent-bridge/*`:
 * Accepts EITHER:
 *   1. Valid constant-time-compared `x-design-agent-bridge-token` (Python sidecar internal call), OR
 *   2. Valid `resolveSession(req)` authenticated session (with `'studio'` feature gate).
 * Fail-closed 401 otherwise.
 */
async function authenticateBridgeRequest(req, { bridgeToken, resolveSession }) {
  const providedToken = readHeaderString(req, 'x-design-agent-bridge-token');
  if (verifyBridgeTokenConstantTime(providedToken, bridgeToken)) {
    const forwardedRole = (
      readHeaderString(req, 'x-user-role') ||
      readHeaderString(req, 'x-ngx-role')
    ).toLowerCase();
    const forwardedActor = readHeaderString(req, 'x-user-actor') || forwardedRole || 'design-agent';
    const rawAdmin = readHeaderString(req, 'x-user-is-admin').toLowerCase();
    const isAdmin = rawAdmin === 'true' || rawAdmin === '1';
    return {
      authenticated: true,
      authSource: 'bridge-token',
      role: forwardedRole,
      actor: forwardedActor,
      is_admin: isAdmin,
      isAdmin,
    };
  }

  const sessionIdentity = await resolveVerifiedSessionIdentity(req, resolveSession);
  if (sessionIdentity) {
    assertStudioFeatureForSession(sessionIdentity);
    return sessionIdentity;
  }

  throw createHttpError(401, 'Authentication required for Design Agent Bridge.', {
    code: 'UNAUTHORIZED',
  });
}

function enforceSessionBrowserCsrf(req, authCtx, { allowedOrigins = null } = {}) {
  const method = String(req?.method || 'GET').toUpperCase();
  if (!MUTATING_METHODS.has(method)) return;
  // Exempt machine-to-machine sidecar calls authenticated via constant-time bridge token
  if (authCtx?.authSource === 'bridge-token') return;

  const csrf = checkBrowserCsrf(req, { allowedOrigins });
  if (!csrf.ok) {
    throw createHttpError(csrf.status, csrf.error, { code: csrf.code });
  }
}

function sendBridgeError(res, err, explicitSecret = '') {
  if (!res || res.writableEnded || res.destroyed) return;
  const status = Number.isInteger(err?.status) && err.status >= 400 && err.status <= 599
    ? err.status
    : 500;
  const payload = {
    ok: false,
    error: status >= 500
      ? 'Internal bridge error.'
      : redactSecrets(String(err?.message || 'Request failed.'), explicitSecret).slice(0, 600),
  };
  if (status < 500 && err?.code) payload.code = err.code;
  if (status < 500 && err?.details !== undefined) {
    payload.details = redactValueDeep(err.details, explicitSecret);
  }
  sendJson(res, status, payload);
}

/**
 * Reverse proxy `/api/design-agent/*` to the Python Design Agent sidecar.
 * - Supports standard JSON/binary responses AND unbuffered `text/event-stream` SSE streaming with backpressure.
 * - Strips client-supplied RBAC/cookie/token headers and injects verified session identity + server-only `bridgeToken`.
 * - Enforces max request body bytes, connect/header timeout, and clean socket/stream teardown on abort/error.
 */
function proxyToDesignAgent(
  req,
  res,
  {
    targetUrl,
    identity,
    bridgeToken = '',
    maxBodyBytes = DEFAULT_MAX_PROXY_BODY_BYTES,
    headerTimeoutMs = DEFAULT_PROXY_HEADER_TIMEOUT_MS,
  }
) {
  return new Promise((resolve) => {
    const method = String(req.method || 'GET').toUpperCase();
    const hasRequestBody = !(method === 'GET' || method === 'HEAD' || method === 'OPTIONS');

    // Enforce declared Content-Length max body guard up-front
    if (hasRequestBody && req.headers?.['content-length'] !== undefined) {
      const declared = Number(req.headers['content-length']);
      if (Number.isFinite(declared) && declared > maxBodyBytes) {
        req.resume?.();
        sendJson(res, 413, {
          ok: false,
          code: 'PAYLOAD_TOO_LARGE',
          error: `Proxied request payload exceeds maximum size of ${maxBodyBytes} bytes.`,
        });
        resolve(true);
        return;
      }
    }

    const transport = targetUrl.protocol === 'https:' ? https : http;
    const forwardHeaders = {};

    for (const [rawKey, value] of Object.entries(req.headers || {})) {
      const key = rawKey.toLowerCase();
      if (HOP_BY_HOP_HEADERS.has(key)) continue;
      if (STRIPPED_INBOUND_IDENTITY_HEADERS.has(key)) continue;
      if (value !== undefined) {
        forwardHeaders[key] = value;
      }
    }

    forwardHeaders.host = targetUrl.host;

    // HIGH-1: Inject server-only shared bridge token so Python sidecar can verify proxy origin
    const safeBridgeToken = String(bridgeToken || '').trim();
    if (safeBridgeToken) {
      forwardHeaders['x-design-agent-bridge-token'] = safeBridgeToken;
    }

    // Inject verified RBAC headers exclusively from resolveSession(req)
    if (identity) {
      forwardHeaders['x-user-role'] = identity.role;
      forwardHeaders['x-user-actor'] = identity.actor;
      forwardHeaders['x-user-is-admin'] = identity.is_admin ? 'true' : 'false';
      forwardHeaders['x-ngx-role'] = identity.role;
    }

    let settled = false;
    let activeUpstreamRes = null;
    let headerTimer = null;

    const clearHeaderTimer = () => {
      if (headerTimer) {
        clearTimeout(headerTimer);
        headerTimer = null;
      }
    };

    const finish = () => {
      if (settled) return;
      settled = true;
      clearHeaderTimer();
      resolve(true);
    };

    const upstreamReq = transport.request(
      {
        protocol: targetUrl.protocol,
        hostname: targetUrl.hostname,
        port: targetUrl.port || (targetUrl.protocol === 'https:' ? 443 : 80),
        method,
        path: `${targetUrl.pathname}${targetUrl.search}`,
        headers: forwardHeaders,
      },
      (upstreamRes) => {
        activeUpstreamRes = upstreamRes;
        clearHeaderTimer();

        const statusCode = upstreamRes.statusCode || 502;
        const contentType = String(upstreamRes.headers?.['content-type'] || '').toLowerCase();
        const isSse = contentType.includes('text/event-stream');

        const responseHeaders = {};
        for (const [rawKey, value] of Object.entries(upstreamRes.headers || {})) {
          const key = rawKey.toLowerCase();
          if (HOP_BY_HOP_HEADERS.has(key)) continue;
          if (value !== undefined) {
            responseHeaders[key] = value;
          }
        }

        if (isSse) {
          responseHeaders['content-type'] = upstreamRes.headers['content-type'] || 'text/event-stream; charset=utf-8';
          responseHeaders['cache-control'] = 'no-cache, no-transform';
          responseHeaders['x-accel-buffering'] = 'no';
          responseHeaders['x-content-type-options'] = 'nosniff';
          delete responseHeaders['content-length'];

          res.socket?.setNoDelay?.(true);
          res.writeHead(statusCode, responseHeaders);
          res.flushHeaders?.();

          // MED-5: Unbuffered SSE chunk pass-through with explicit backpressure control
          upstreamRes.on('data', (chunk) => {
            if (res.writableEnded || res.destroyed) {
              upstreamRes.destroy();
              return;
            }
            const ok = res.write(chunk);
            if (!ok) {
              upstreamRes.pause();
              res.once('drain', () => {
                if (!upstreamRes.destroyed && !res.destroyed) {
                  upstreamRes.resume();
                }
              });
            }
          });

          upstreamRes.on('end', () => {
            if (!res.writableEnded && !res.destroyed) {
              res.end();
            }
            finish();
          });

          upstreamRes.on('error', () => {
            if (!res.writableEnded && !res.destroyed) {
              res.end();
            }
            finish();
          });
          return;
        }

        // Non-SSE standard response pass-through
        responseHeaders['x-content-type-options'] = responseHeaders['x-content-type-options'] || 'nosniff';
        if (!responseHeaders['cache-control']) {
          responseHeaders['cache-control'] = 'no-store';
        }
        res.writeHead(statusCode, responseHeaders);
        upstreamRes.pipe(res);
        upstreamRes.on('end', finish);
        upstreamRes.on('error', () => {
          if (!res.writableEnded && !res.destroyed) {
            res.end();
          }
          finish();
        });
      }
    );

    const abortUpstream = () => {
      clearHeaderTimer();
      if (activeUpstreamRes && !activeUpstreamRes.destroyed) {
        activeUpstreamRes.destroy();
      }
      if (!upstreamReq.destroyed) {
        upstreamReq.destroy();
      }
      finish();
    };

    // MED-5: Connect / response-header timeout (does not interrupt active SSE streams once headers arrive)
    if (Number.isFinite(headerTimeoutMs) && headerTimeoutMs > 0) {
      headerTimer = setTimeout(() => {
        if (!res.headersSent) {
          sendJson(res, 504, {
            ok: false,
            code: 'DESIGN_AGENT_TIMEOUT',
            error: `Design Builder AI sidecar did not respond within ${headerTimeoutMs}ms.`,
          });
        } else if (!res.writableEnded && !res.destroyed) {
          res.end();
        }
        abortUpstream();
      }, headerTimeoutMs);
    }

    upstreamReq.on('error', (err) => {
      clearHeaderTimer();
      if (!res.headersSent) {
        sendJson(res, 503, {
          ok: false,
          code: 'DESIGN_AGENT_UNAVAILABLE',
          error: redactSecrets(
            `Design Builder AI sidecar is unreachable: ${err?.message || 'connection failed'}`,
            safeBridgeToken
          ),
        });
      } else if (!res.writableEnded && !res.destroyed) {
        res.end();
      }
      finish();
    });

    req.on('aborted', abortUpstream);
    req.on('error', abortUpstream);
    res.on('close', () => {
      if (!res.writableEnded) {
        abortUpstream();
      }
    });

    if (!hasRequestBody) {
      upstreamReq.end();
    } else {
      // MED-5: Stream request body to upstream with strict byte-cap enforcement
      let streamedBytes = 0;
      let bodyExceeded = false;

      req.on('data', (chunk) => {
        if (bodyExceeded || upstreamReq.destroyed) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        streamedBytes += buf.length;
        if (streamedBytes > maxBodyBytes) {
          bodyExceeded = true;
          req.pause?.();
          if (!res.headersSent) {
            sendJson(res, 413, {
              ok: false,
              code: 'PAYLOAD_TOO_LARGE',
              error: `Proxied request payload exceeds maximum size of ${maxBodyBytes} bytes.`,
            });
          }
          abortUpstream();
          return;
        }
        if (!upstreamReq.write(buf)) {
          req.pause?.();
          upstreamReq.once('drain', () => {
            if (!bodyExceeded && !upstreamReq.destroyed) {
              req.resume?.();
            }
          });
        }
      });

      req.on('end', () => {
        if (!bodyExceeded && !upstreamReq.destroyed) {
          upstreamReq.end();
        }
      });
    }
  });
}

/**
 * Create the HTTP request handler for `/api/design-agent-bridge/*` and `/api/design-agent/*`.
 *
 * @param {{
 *   bridgeService: ReturnType<import('./scadaTools.mjs').createDesignAgentBridgeService>,
 *   agentBaseUrl?: string,
 *   bridgeToken?: string,
 *   resolveSession?: ((req: any) => any) | null,
 *   allowedOrigins?: string[] | Set<string> | null,
 *   maxProxyBodyBytes?: number,
 *   proxyHeaderTimeoutMs?: number,
 * }} options
 */
export function createDesignAgentBridgeHttpHandler({
  bridgeService,
  agentBaseUrl = 'http://127.0.0.1:8787',
  bridgeToken = '',
  resolveSession = null,
  allowedOrigins = null,
  maxProxyBodyBytes = DEFAULT_MAX_PROXY_BODY_BYTES,
  proxyHeaderTimeoutMs = DEFAULT_PROXY_HEADER_TIMEOUT_MS,
} = {}) {
  const normalizedAgentBase = String(agentBaseUrl || 'http://127.0.0.1:8787').trim().replace(/\/+$/, '');
  const safeBridgeToken = String(bridgeToken || '').trim();

  return async function handleDesignAgentBridgeHttp(req, res, explicitSubPath, explicitUrl) {
    const method = String(req?.method || 'GET').toUpperCase();
    const url = explicitUrl instanceof URL
      ? explicitUrl
      : new URL(req?.url || '/', 'http://localhost');
    const pathname = typeof explicitSubPath === 'string' && explicitSubPath.length > 0
      ? explicitSubPath
      : (url.pathname || '/');

    // -----------------------------------------------------------------------
    // 1. `/api/design-agent-bridge/*` — Thin SCADA Bridge API
    // -----------------------------------------------------------------------
    if (pathname === BRIDGE_PREFIX || pathname.startsWith(`${BRIDGE_PREFIX}/`)) {
      let subPath = pathname === BRIDGE_PREFIX ? '/' : pathname.slice(BRIDGE_PREFIX.length);
      if (subPath.length > 1 && subPath.endsWith('/')) {
        subPath = subPath.slice(0, -1);
      }

      try {
        // LOW-2: GET /api/design-agent-bridge/health — minimal liveness only (no internal URLs)
        if (subPath === '/health') {
          if (method !== 'GET') {
            throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
          }
          sendJson(res, 200, bridgeService.health());
          return true;
        }

        // Fail-closed 401 on all bridge endpoints unless valid constant-time bridge token OR valid session
        const authCtx = await authenticateBridgeRequest(req, {
          bridgeToken: safeBridgeToken,
          resolveSession,
        });

        // HIGH-1: Enforce browser CSRF guard on session-authenticated state-changing requests
        enforceSessionBrowserCsrf(req, authCtx, { allowedOrigins });

        // GET /api/design-agent-bridge/catalog/devices?q=...&limit=...
        if (subPath === '/catalog/devices') {
          if (method !== 'GET') {
            throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
          }
          const q = url.searchParams.get('q') || '';
          const limit = url.searchParams.get('limit') || 25;
          const result = bridgeService.searchCatalogDevices({ q, limit });
          sendJson(res, 200, result);
          return true;
        }

        // GET /api/design-agent-bridge/catalog/registers?device=...
        if (subPath === '/catalog/registers') {
          if (method !== 'GET') {
            throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
          }
          const device = url.searchParams.get('device') || '';
          const result = bridgeService.getCatalogRegisters({ device });
          sendJson(res, 200, result);
          return true;
        }

        // GET /api/design-agent-bridge/projects/:projectId/comm
        const commMatch = subPath.match(/^\/projects\/([^/]+)\/comm$/);
        if (commMatch) {
          if (method !== 'GET') {
            throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
          }
          const projectId = safeDecodeParam(commMatch[1], 'projectId');
          const result = await bridgeService.getProjectCommData(projectId);
          sendJson(res, 200, result);
          return true;
        }

        // GET /api/design-agent-bridge/faceplate-contracts
        if (subPath === '/faceplate-contracts') {
          if (method !== 'GET') {
            throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
          }
          sendJson(res, 200, bridgeService.getFaceplateContracts());
          return true;
        }

        // GET /api/design-agent-bridge/scene?projectId=...&sceneId=...
        if (subPath === '/scene') {
          if (method !== 'GET') {
            throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
          }
          const projectId = url.searchParams.get('projectId') || '';
          const sceneId = url.searchParams.get('sceneId') || '';
          const result = bridgeService.getScene({ projectId, sceneId });
          sendJson(res, 200, result);
          return true;
        }

        // POST /api/design-agent-bridge/apply-blueprint
        if (subPath === '/apply-blueprint') {
          if (method !== 'POST') {
            throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
          }
          // MED-4: Enforce RBAC BEFORE reading request body
          assertEngineeringWriteAccess(authCtx, 'Design Studio scenes');
          const body = await readJsonBody(req, MAX_BLUEPRINT_BODY_BYTES);
          const result = bridgeService.applyBlueprint(
            {
              projectId: body?.projectId,
              sceneId: body?.sceneId,
              blueprint: body?.blueprint,
              mode: body?.mode,
              comment: body?.comment,
            },
            authCtx
          );
          sendJson(res, 200, result);
          return true;
        }

        // GET /api/design-agent-bridge/components?q=...&category=...&isaRole=...&limit=...&offset=...
        if (subPath === '/components') {
          if (method !== 'GET') {
            throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
          }
          const q = url.searchParams.get('q') || '';
          const category = url.searchParams.get('category') || '';
          const isaRole = url.searchParams.get('isaRole') || '';
          const limit = url.searchParams.get('limit') || 30;
          const offset = url.searchParams.get('offset') || 0;
          const result = bridgeService.searchComponents({ q, category, isaRole, limit, offset });
          sendJson(res, 200, result);
          return true;
        }

        // GET /api/design-agent-bridge/components/:idOrSlug
        const componentMatch = subPath.match(/^\/components\/([^/]+)$/);
        if (componentMatch) {
          if (method !== 'GET') {
            throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
          }
          const idOrSlug = safeDecodeParam(componentMatch[1], 'component idOrSlug');
          const result = bridgeService.getComponent(idOrSlug);
          sendJson(res, 200, result);
          return true;
        }

        // GET /api/design-agent-bridge/templates?q=...&category=...&limit=...&offset=...
        if (subPath === '/templates') {
          if (method !== 'GET') {
            throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
          }
          const q = url.searchParams.get('q') || '';
          const category = url.searchParams.get('category') || '';
          const limit = url.searchParams.get('limit') || 30;
          const offset = url.searchParams.get('offset') || 0;
          const result = bridgeService.searchTemplates({ q, category, limit, offset });
          sendJson(res, 200, result);
          return true;
        }

        // GET /api/design-agent-bridge/templates/:idOrSlug
        const templateMatch = subPath.match(/^\/templates\/([^/]+)$/);
        if (templateMatch) {
          if (method !== 'GET') {
            throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
          }
          const idOrSlug = safeDecodeParam(templateMatch[1], 'template idOrSlug');
          const result = bridgeService.getTemplate(idOrSlug);
          sendJson(res, 200, result);
          return true;
        }

        // POST /api/design-agent-bridge/library/save-component
        if (subPath === '/library/save-component') {
          if (method !== 'POST') {
            throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
          }
          // MED-4: Enforce RBAC BEFORE reading up-to-35MiB asset request body
          assertEngineeringWriteAccess(authCtx, 'Component Library resources');
          const body = await readJsonBody(req, MAX_COMPONENT_ASSET_BODY_BYTES);
          const result = bridgeService.saveToDesignLibrary(body, authCtx);
          sendJson(res, 201, result);
          return true;
        }

        // POST /api/design-agent-bridge/library/save-template
        if (subPath === '/library/save-template') {
          if (method !== 'POST') {
            throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
          }
          // MED-4: Enforce RBAC BEFORE reading request body
          assertEngineeringWriteAccess(authCtx, 'Plant Template Library resources');
          const body = await readJsonBody(req, MAX_BLUEPRINT_BODY_BYTES);
          const result = bridgeService.saveToTemplateLibrary(body, authCtx);
          sendJson(res, 201, result);
          return true;
        }

        throw createHttpError(404, `Unknown Design Agent Bridge route: ${subPath}`, {
          code: 'NOT_FOUND',
        });
      } catch (err) {
        sendBridgeError(res, err, safeBridgeToken);
        return true;
      }
    }

    // -----------------------------------------------------------------------
    // 2. `/api/design-agent/*` — Authenticated Streaming Reverse Proxy
    // -----------------------------------------------------------------------
    if (pathname === AGENT_PROXY_PREFIX || pathname.startsWith(`${AGENT_PROXY_PREFIX}/`)) {
      try {
        const subPath = pathname === AGENT_PROXY_PREFIX ? '/' : pathname.slice(AGENT_PROXY_PREFIX.length);
        const isPublicHealth = method === 'GET' && (subPath === '/health' || subPath === '/health/');

        const identity = await resolveVerifiedSessionIdentity(req, resolveSession);
        if (!identity && !isPublicHealth) {
          throw createHttpError(401, 'Authentication required to access Design Builder AI.', {
            code: 'UNAUTHORIZED',
          });
        }

        // HIGH-1 & HIGH-5: Enforce 'studio' feature gate + browser CSRF guard on session-authenticated proxy calls
        if (identity) {
          if (!isPublicHealth) {
            assertStudioFeatureForSession(identity);
          }
          enforceSessionBrowserCsrf(req, identity, { allowedOrigins });
        }

        const targetUrl = new URL(`${normalizedAgentBase}${subPath}${url.search || ''}`);
        await proxyToDesignAgent(req, res, {
          targetUrl,
          identity,
          bridgeToken: safeBridgeToken,
          maxBodyBytes: maxProxyBodyBytes,
          headerTimeoutMs: proxyHeaderTimeoutMs,
        });
        return true;
      } catch (err) {
        sendBridgeError(res, err, safeBridgeToken);
        return true;
      }
    }

    return false;
  };
}
