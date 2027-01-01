// Pure HTTP adapter layer for MERGE AI SCADA RBAC Admin module.
// Strictly handles URL/cookie/body parsing, dual-mode authN/authZ, Set-Cookie headers, and JSON responses.
// ZERO SQL, ZERO cryptography, ZERO business rules, ZERO cross-module imports.

import {
  createHttpError,
  readJsonBody,
  sendJson,
} from '../_core/httpUtils.mjs';
import {
  COOKIE_NAME,
  DEFAULT_JSON_MAX_BODY_BYTES,
  LOGO_HTTP_MAX_BODY_BYTES,
  SESSION_TTL_SECONDS,
} from './domain.mjs';

/**
 * Safely parse a raw HTTP Cookie header string into a key-value map.
 *
 * @param {string | undefined | null} headerValue
 * @returns {Record<string, string>}
 */
export function parseCookies(headerValue) {
  const out = Object.create(null);
  if (typeof headerValue !== 'string' || !headerValue.trim()) return out;

  const parts = headerValue.split(';');
  for (const part of parts) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    if (!key) continue;
    const rawVal = part.slice(eqIdx + 1).trim();
    try {
      out[key] = decodeURIComponent(rawVal);
    } catch {
      out[key] = rawVal;
    }
  }
  return out;
}

/**
 * Extract the raw ngx_project_session token from an incoming HTTP request's Cookie header,
 * or fallback to X-Project-Session / Authorization: Bearer headers for cross-IP HA failover.
 *
 * @param {import('node:http').IncomingMessage | null | undefined} req
 * @param {string} [cookieName]
 * @returns {string}
 */
export function extractSessionTokenFromRequest(req, cookieName = COOKIE_NAME) {
  const cookies = parseCookies(req?.headers?.cookie);
  const val = cookies[cookieName];
  if (typeof val === 'string' && val.trim()) {
    return val.trim();
  }
  const headerToken = req?.headers?.['x-project-session'];
  if (typeof headerToken === 'string' && headerToken.trim()) {
    return headerToken.trim();
  }
  const authHeader = req?.headers?.authorization;
  if (typeof authHeader === 'string') {
    const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
    if (match && match[1]) {
      return match[1].trim();
    }
  }
  return '';
}

function isSameOriginOrAllowlisted(req, ctx) {
  const originHeader = typeof req?.headers?.origin === 'string' ? req.headers.origin.trim() : '';
  if (!originHeader) {
    const fetchSite = typeof req?.headers?.['sec-fetch-site'] === 'string'
      ? req.headers['sec-fetch-site'].trim().toLowerCase()
      : '';
    if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'same-site' && fetchSite !== 'none') {
      return false;
    }
    return true;
  }
  const hostHeader = typeof req?.headers?.host === 'string' ? req.headers.host.trim() : '';
  if (hostHeader) {
    try {
      const parsedOrigin = new URL(originHeader);
      if (parsedOrigin.host.toLowerCase() === hostHeader.toLowerCase()) {
        return true;
      }
    } catch {
      return false;
    }
  }
  const policy = typeof ctx?.getRedundancyPolicy === 'function' ? ctx.getRedundancyPolicy() : null;
  const allowedOrigins = policy?.getAllowedCorsOrigins?.();
  if (Array.isArray(allowedOrigins) && allowedOrigins.includes(originHeader)) {
    return true;
  }
  return false;
}

/**
 * Build a secure HttpOnly Set-Cookie header value for ngx_project_session.
 *
 * @param {string} token
 * @param {number | { maxAgeSeconds?: number, secure?: boolean }} [maxAgeOrOptions]
 * @param {{ secure?: boolean }} [maybeOptions]
 * @returns {string}
 */
export function buildSessionCookie(token, maxAgeOrOptions = SESSION_TTL_SECONDS, maybeOptions = {}) {
  const opts = typeof maxAgeOrOptions === 'object' && maxAgeOrOptions !== null
    ? maxAgeOrOptions
    : { maxAgeSeconds: maxAgeOrOptions, ...maybeOptions };
  const rawMaxAge = opts.maxAgeSeconds ?? SESSION_TTL_SECONDS;
  const safeMaxAge = Number.isFinite(rawMaxAge) && rawMaxAge >= 0
    ? Math.floor(rawMaxAge)
    : SESSION_TTL_SECONDS;
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(String(token || ''))}`,
    'HttpOnly',
    'SameSite=Strict',
    'Path=/',
    `Max-Age=${safeMaxAge}`,
  ];
  if (opts.secure) parts.push('Secure');
  return parts.join('; ');
}

/**
 * Build a Set-Cookie header value that clears ngx_project_session immediately.
 *
 * @param {{ secure?: boolean }} [options]
 * @returns {string}
 */
export function buildClearSessionCookie({ secure = false } = {}) {
  const parts = [
    `${COOKIE_NAME}=`,
    'HttpOnly',
    'SameSite=Strict',
    'Path=/',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

function isSecureRequest(req) {
  if (req?.socket?.encrypted) return true;
  if (process.env.NGX_TRUST_PROXY === 'true') {
    const remote = String(req?.socket?.remoteAddress || '').replace(/^::ffff:/, '');
    if (remote === '127.0.0.1' || remote === '::1') {
      const proto = req?.headers?.['x-forwarded-proto'];
      if (typeof proto === 'string' && proto.split(',')[0].trim().toLowerCase() === 'https') {
        return true;
      }
    }
  }
  return false;
}

function shouldExposeHaSessionToken(req, ctx) {
  const allowedOrigins = ctx?.getRedundancyPolicy?.()?.getAllowedCorsOrigins?.();
  if (!Array.isArray(allowedOrigins) || allowedOrigins.length === 0) return false;
  return isSameOriginOrAllowlisted(req, ctx);
}

function getClientIp(req) {
  const addr = req?.socket?.remoteAddress || req?.connection?.remoteAddress || '127.0.0.1';
  return String(addr).trim();
}

function getUserAgent(req) {
  return String(req?.headers?.['user-agent'] || '').trim().slice(0, 300);
}

function normalizeSubPath(subPath) {
  if (typeof subPath !== 'string' || !subPath.trim()) return '/';
  const clean = subPath.trim();
  if (clean.length > 1 && clean.endsWith('/')) {
    return clean.slice(0, -1);
  }
  return clean;
}

function safeDecodePathParam(raw) {
  try {
    const decoded = decodeURIComponent(raw).trim();
    if (!decoded) {
      throw createHttpError(400, 'Invalid resource identifier.', { code: 'INVALID_ID' });
    }
    return decoded;
  } catch (err) {
    if (err?.status) throw err;
    throw createHttpError(400, 'Malformed URL path parameter.', { code: 'INVALID_URI_ENCODING' });
  }
}

function isUserAdmin(user) {
  return Boolean(user && (user.is_admin === true || user.isAdmin === true));
}

function ensurePlainObjectBody(body) {
  if (body === null || body === undefined) return {};
  if (typeof body !== 'object' || Array.isArray(body)) {
    throw createHttpError(400, 'Request body must be a JSON object.', { code: 'INVALID_JSON_OBJECT' });
  }
  return body;
}

function sendSafeError(res, error) {
  if (!res || res.writableEnded || res.destroyed) return;
  const status = Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599
    ? error.status
    : 500;

  if (status === 429 && Number.isFinite(Number(error?.retryAfterSeconds)) && Number(error.retryAfterSeconds) > 0) {
    res.setHeader('Retry-After', String(Math.ceil(Number(error.retryAfterSeconds))));
  }

  const message = status >= 500
    ? 'Internal server error.'
    : String(error?.message || 'Request failed.').slice(0, 500);

  const payload = {
    ok: false,
    error: message,
  };
  if (status < 500 && typeof error?.code === 'string' && error.code) {
    payload.code = error.code;
  }
  if (status === 429 && Number.isFinite(Number(error?.retryAfterSeconds))) {
    payload.retryAfterSeconds = Math.ceil(Number(error.retryAfterSeconds));
  }

  sendJson(res, status, payload);
}

/**
 * Create the pure HTTP adapter for /api/modules/rbac-admin/*.
 *
 * @param {any} service
 * @param {{ mode?: 'builder' | 'standalone', runtimeProjectId?: string | null }} [options]
 */
export function createRbacAdminHttpHandler(
  service,
  { mode: defaultMode = 'builder', runtimeProjectId: defaultRuntimeProjectId = null } = {}
) {
  if (!service || typeof service !== 'object') {
    throw new Error('createRbacAdminHttpHandler requires a valid RBAC service instance.');
  }

  function resolveMode(ctx) {
    const m = ctx?.mode || defaultMode || 'builder';
    return m === 'standalone' ? 'standalone' : 'builder';
  }

  function resolvePinnedRuntimeProjectId(ctx) {
    const raw = ctx?.runtimeProjectId ?? defaultRuntimeProjectId ?? null;
    if (raw === null || raw === undefined) return null;
    const trimmed = String(raw).trim();
    return trimmed || null;
  }

  function resolveProjectId(url, body, ctx, effectiveMode) {
    const fromQuery = url?.searchParams?.get('projectId');
    const fromBody = body && typeof body === 'object' ? body.projectId : '';
    const pinnedRuntimeId = resolvePinnedRuntimeProjectId(ctx);
    const requested = String(fromQuery || fromBody || pinnedRuntimeId || '').trim();

    if (!requested) {
      throw createHttpError(400, 'projectId is required.', { code: 'MISSING_PROJECT_ID' });
    }
    if (effectiveMode === 'standalone' && pinnedRuntimeId && requested !== pinnedRuntimeId) {
      throw createHttpError(403, 'Project scope mismatch in standalone runtime.', { code: 'PROJECT_SCOPE_MISMATCH' });
    }
    return requested;
  }

  async function resolveBuilderSessionSafe(req, ctx) {
    if (typeof ctx?.resolveBuilderSession !== 'function') return null;
    try {
      const result = await ctx.resolveBuilderSession(req);
      if (!result || typeof result !== 'object') return null;
      return result;
    } catch {
      return null;
    }
  }

  /**
   * Dual-mode Admin authorization guard.
   * - standalone mode: REQUIRES valid ngx_project_session for projectId with user.is_admin === true.
   * - builder mode: Accepts valid ngx_project_session (is_admin === true) OR authenticated Main Builder session (is_admin === true).
   */
  async function requireAdmin(req, projectId, ctx, effectiveMode) {
    const token = extractSessionTokenFromRequest(req);
    const projectSession = token ? service.resolveSession(token, projectId) : { authenticated: false, user: null };

    if (effectiveMode === 'standalone') {
      if (!projectSession.authenticated || !projectSession.user) {
        throw createHttpError(401, 'Authentication required.', { code: 'UNAUTHORIZED' });
      }
      if (!isUserAdmin(projectSession.user)) {
        throw createHttpError(403, 'Administrator privileges required.', { code: 'FORBIDDEN' });
      }
      return {
        authSource: 'project-session',
        user: projectSession.user,
        actor: projectSession.user.username,
        actorUserId: projectSession.user.id,
      };
    }

    // Builder mode
    if (projectSession.authenticated && isUserAdmin(projectSession.user)) {
      return {
        authSource: 'project-session',
        user: projectSession.user,
        actor: projectSession.user.username,
        actorUserId: projectSession.user.id,
      };
    }

    const builderSession = await resolveBuilderSessionSafe(req, ctx);
    if (builderSession?.authenticated && isUserAdmin(builderSession.user)) {
      return {
        authSource: 'builder-session',
        user: builderSession.user,
        actor: String(builderSession.user?.username || 'builder-admin'),
        actorUserId: null,
      };
    }

    if (projectSession.authenticated || builderSession?.authenticated) {
      throw createHttpError(403, 'Administrator privileges required.', { code: 'FORBIDDEN' });
    }

    throw createHttpError(401, 'Authentication required.', { code: 'UNAUTHORIZED' });
  }

  return async function handleHttp(req, res, subPath, url, ctx = {}) {
    const method = (req.method || 'GET').toUpperCase();
    const cleanPath = normalizeSubPath(subPath);
    const effectiveMode = resolveMode(ctx);
    const secure = isSecureRequest(req);
    const parsedUrl = url instanceof URL
      ? url
      : new URL(req?.url || cleanPath, 'http://localhost');

    try {
      // ── Auth Endpoints (Public / Self-Session) ──────────────────────────────

      // GET /auth/session?projectId=
      if (cleanPath === '/auth/session') {
        if (method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
          return true;
        }
        const projectId = resolveProjectId(parsedUrl, null, ctx, effectiveMode);
        const token = extractSessionTokenFromRequest(req);
        const sessionState = await service.getAuthSession(projectId, token);
        const exposeToken = Boolean(sessionState.authenticated && token && shouldExposeHaSessionToken(req, ctx));
        sendJson(res, 200, {
          ok: true,
          authenticated: sessionState.authenticated,
          user: sessionState.user,
          logo: sessionState.logo,
          roles: Array.isArray(sessionState.roles) ? sessionState.roles : [],
          projectId: sessionState.projectId,
          mode: effectiveMode,
          ...(exposeToken ? { sessionToken: token } : {}),
        });
        return true;
      }

      // GET /auth/roles?projectId= (public login role options)
      if (cleanPath === '/auth/roles') {
        if (method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
          return true;
        }
        const projectId = resolveProjectId(parsedUrl, null, ctx, effectiveMode);
        const items = await service.listPublicRoles(projectId);
        sendJson(res, 200, {
          ok: true,
          projectId,
          items,
        });
        return true;
      }

      // POST /auth/login
      if (cleanPath === '/auth/login') {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
          return true;
        }
        const body = ensurePlainObjectBody(await readJsonBody(req, DEFAULT_JSON_MAX_BODY_BYTES));
        const projectId = resolveProjectId(parsedUrl, body, ctx, effectiveMode);
        const result = await service.login(projectId, {
          username: body.username,
          password: body.password,
          roleId: body.roleId,
          role: body.role,
          ip: getClientIp(req),
          userAgent: getUserAgent(req),
        });
        res.setHeader('Set-Cookie', buildSessionCookie(result.token, { secure }));
        const exposeToken = Boolean(result.token && shouldExposeHaSessionToken(req, ctx));
        sendJson(res, 200, {
          ok: true,
          authenticated: true,
          user: result.user,
          logo: result.logo,
          projectId: result.projectId,
          ...(exposeToken ? { sessionToken: result.token } : {}),
        });
        return true;
      }

      // POST /auth/logout
      if (cleanPath === '/auth/logout') {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
          return true;
        }
        const body = ensurePlainObjectBody(await readJsonBody(req, DEFAULT_JSON_MAX_BODY_BYTES));
        const rawProjectId = String(
          parsedUrl.searchParams.get('projectId') ||
          body.projectId ||
          resolvePinnedRuntimeProjectId(ctx) ||
          ''
        ).trim() || null;
        const token = extractSessionTokenFromRequest(req);
        service.logout(token, { projectId: rawProjectId, ip: getClientIp(req) });
        res.setHeader('Set-Cookie', buildClearSessionCookie({ secure }));
        sendJson(res, 200, { ok: true });
        return true;
      }

      // POST /auth/password
      if (cleanPath === '/auth/password') {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
          return true;
        }
        const body = ensurePlainObjectBody(await readJsonBody(req, DEFAULT_JSON_MAX_BODY_BYTES));
        const projectId = resolveProjectId(parsedUrl, body, ctx, effectiveMode);
        const token = extractSessionTokenFromRequest(req);
        const projectSession = token ? service.resolveSession(token, projectId) : { authenticated: false, user: null };

        if (projectSession.authenticated && projectSession.user) {
          const updated = await service.changePassword(projectId, {
            userId: projectSession.user.id,
            currentPassword: body.currentPassword,
            newPassword: body.password,
            keepToken: token,
            rotateSession: true,
            actor: projectSession.user.username,
            ip: getClientIp(req),
            userAgent: getUserAgent(req),
          });
          if (updated.token) {
            res.setHeader('Set-Cookie', buildSessionCookie(updated.token, { secure }));
          }
          const exposeToken = Boolean(updated.token && shouldExposeHaSessionToken(req, ctx));
          sendJson(res, 200, {
            ok: true,
            projectId: updated.projectId,
            username: updated.username,
            ...(exposeToken ? { sessionToken: updated.token } : {}),
          });
          return true;
        }

        if (effectiveMode !== 'standalone') {
          const builderSession = await resolveBuilderSessionSafe(req, ctx);
          if (builderSession?.authenticated && isUserAdmin(builderSession.user)) {
            const updated = await service.changeDefaultAdminPassword(projectId, {
              currentPassword: body.currentPassword,
              newPassword: body.password,
              actor: String(builderSession.user?.username || 'builder-admin'),
              ip: getClientIp(req),
            });
            if (updated.token) {
              res.setHeader('Set-Cookie', buildSessionCookie(updated.token, { secure }));
            }
            sendJson(res, 200, { ok: true, projectId: updated.projectId, username: updated.username });
            return true;
          }
          if (builderSession?.authenticated) {
            throw createHttpError(403, 'Administrator privileges required.', { code: 'FORBIDDEN' });
          }
        }

        throw createHttpError(401, 'Authentication required.', { code: 'UNAUTHORIZED' });
      }

      // ── Admin Management Endpoints (requireAdmin) ───────────────────────────

      // GET /permissions-catalog?projectId=
      if (cleanPath === '/permissions-catalog') {
        if (method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
          return true;
        }
        const projectId = resolveProjectId(parsedUrl, null, ctx, effectiveMode);
        await requireAdmin(req, projectId, ctx, effectiveMode);
        const catalog = await service.getPermissionsCatalog(projectId);
        sendJson(res, 200, {
          ok: true,
          projectId: catalog.projectId,
          features: catalog.features,
          devices: catalog.devices,
          adminOnlyFeatures: catalog.adminOnlyFeatures,
        });
        return true;
      }

      // GET /roles?projectId=  |  POST /roles
      if (cleanPath === '/roles') {
        if (method === 'GET') {
          const projectId = resolveProjectId(parsedUrl, null, ctx, effectiveMode);
          await requireAdmin(req, projectId, ctx, effectiveMode);
          const items = await service.listRoles(projectId);
          sendJson(res, 200, { ok: true, projectId, items });
          return true;
        }
        if (method === 'POST') {
          const body = ensurePlainObjectBody(await readJsonBody(req, DEFAULT_JSON_MAX_BODY_BYTES));
          const projectId = resolveProjectId(parsedUrl, body, ctx, effectiveMode);
          const adminCtx = await requireAdmin(req, projectId, ctx, effectiveMode);
          const role = await service.createRole(
            projectId,
            { name: body.name, description: body.description },
            { actor: adminCtx.actor }
          );
          sendJson(res, 201, { ok: true, role });
          return true;
        }
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }

      // PUT /roles/:id  |  DELETE /roles/:id?projectId=
      const roleMatch = /^\/roles\/([^/]+)$/.exec(cleanPath);
      if (roleMatch) {
        const roleId = safeDecodePathParam(roleMatch[1]);
        if (method === 'PUT') {
          const body = ensurePlainObjectBody(await readJsonBody(req, DEFAULT_JSON_MAX_BODY_BYTES));
          const projectId = resolveProjectId(parsedUrl, body, ctx, effectiveMode);
          const adminCtx = await requireAdmin(req, projectId, ctx, effectiveMode);
          const role = await service.updateRole(
            projectId,
            roleId,
            { name: body.name, description: body.description },
            { actor: adminCtx.actor }
          );
          sendJson(res, 200, { ok: true, role });
          return true;
        }
        if (method === 'DELETE') {
          const projectId = resolveProjectId(parsedUrl, null, ctx, effectiveMode);
          const adminCtx = await requireAdmin(req, projectId, ctx, effectiveMode);
          const result = await service.deleteRole(projectId, roleId, { actor: adminCtx.actor });
          sendJson(res, 200, { ok: true, deleted: true, id: result.id });
          return true;
        }
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }

      // GET /users?projectId=  |  POST /users
      if (cleanPath === '/users') {
        if (method === 'GET') {
          const projectId = resolveProjectId(parsedUrl, null, ctx, effectiveMode);
          await requireAdmin(req, projectId, ctx, effectiveMode);
          const items = await service.listUsers(projectId);
          sendJson(res, 200, { ok: true, projectId, items });
          return true;
        }
        if (method === 'POST') {
          const body = ensurePlainObjectBody(await readJsonBody(req, DEFAULT_JSON_MAX_BODY_BYTES));
          const projectId = resolveProjectId(parsedUrl, body, ctx, effectiveMode);
          const adminCtx = await requireAdmin(req, projectId, ctx, effectiveMode);
          const user = await service.createUser(
            projectId,
            {
              username: body.username,
              password: body.password,
              roleId: body.roleId,
              active: body.active,
              features: body.features,
              devices: body.devices,
            },
            { actor: adminCtx.actor }
          );
          sendJson(res, 201, { ok: true, user });
          return true;
        }
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }

      // PUT /users/:id  |  DELETE /users/:id?projectId=
      const userMatch = /^\/users\/([^/]+)$/.exec(cleanPath);
      if (userMatch) {
        const userId = safeDecodePathParam(userMatch[1]);
        if (method === 'PUT') {
          const body = ensurePlainObjectBody(await readJsonBody(req, DEFAULT_JSON_MAX_BODY_BYTES));
          const projectId = resolveProjectId(parsedUrl, body, ctx, effectiveMode);
          const adminCtx = await requireAdmin(req, projectId, ctx, effectiveMode);
          const user = await service.updateUser(
            projectId,
            userId,
            {
              username: body.username,
              password: body.password,
              roleId: body.roleId,
              active: body.active,
              features: body.features,
              devices: body.devices,
            },
            { actor: adminCtx.actor, actorUserId: adminCtx.actorUserId }
          );
          sendJson(res, 200, { ok: true, user });
          return true;
        }
        if (method === 'DELETE') {
          const projectId = resolveProjectId(parsedUrl, null, ctx, effectiveMode);
          const adminCtx = await requireAdmin(req, projectId, ctx, effectiveMode);
          const result = await service.deleteUser(projectId, userId, {
            actor: adminCtx.actor,
            actorUserId: adminCtx.actorUserId,
          });
          sendJson(res, 200, { ok: true, deleted: true, id: result.id });
          return true;
        }
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }

      // GET /admin/overview?projectId=
      if (cleanPath === '/admin/overview') {
        if (method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
          return true;
        }
        const projectId = resolveProjectId(parsedUrl, null, ctx, effectiveMode);
        await requireAdmin(req, projectId, ctx, effectiveMode);
        const overview = await service.getAdminOverview(projectId);
        sendJson(res, 200, {
          ok: true,
          projectId: overview.projectId,
          projectName: overview.projectName,
          logo: overview.logo,
          defaultUsername: overview.defaultUsername,
          counts: overview.counts,
          adminOnlyFeatures: overview.adminOnlyFeatures,
        });
        return true;
      }

      // PUT /admin/logo (max body 3_200_000 bytes)
      if (cleanPath === '/admin/logo') {
        if (method !== 'PUT') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
          return true;
        }

        // Strict pre-buffering Admin verification BEFORE readJsonBody(req, 3_200_000) to prevent unauthenticated memory DoS.
        // NEVER trust mere cookie presence — always verify cryptographically/against SQLite DB or builder session.
        const queryProjectId = String(parsedUrl.searchParams.get('projectId') || '').trim();
        const pinnedRuntimeId = resolvePinnedRuntimeProjectId(ctx);

        if (effectiveMode === 'standalone') {
          if (pinnedRuntimeId && queryProjectId && queryProjectId !== pinnedRuntimeId) {
            throw createHttpError(403, 'Project scope mismatch in standalone runtime.', { code: 'PROJECT_SCOPE_MISMATCH' });
          }
          const preProjectId = pinnedRuntimeId || queryProjectId;
          if (preProjectId) {
            await requireAdmin(req, preProjectId, ctx, effectiveMode);
          } else {
            const rawToken = extractSessionTokenFromRequest(req);
            const verified = rawToken && typeof service.resolveSessionAnyProject === 'function'
              ? service.resolveSessionAnyProject(rawToken)
              : { authenticated: false, user: null };
            if (!verified.authenticated || !verified.user) {
              throw createHttpError(401, 'Authentication required.', { code: 'UNAUTHORIZED' });
            }
            if (!isUserAdmin(verified.user)) {
              throw createHttpError(403, 'Administrator privileges required.', { code: 'FORBIDDEN' });
            }
          }
        } else if (queryProjectId) {
          await requireAdmin(req, queryProjectId, ctx, effectiveMode);
        } else {
          // Builder mode without ?projectId= in query: verify either Main Builder Admin session OR a real DB-verified Admin ngx_project_session.
          const builderSession = await resolveBuilderSessionSafe(req, ctx);
          const hasBuilderAdmin = Boolean(builderSession?.authenticated && isUserAdmin(builderSession.user));

          if (!hasBuilderAdmin) {
            const rawToken = extractSessionTokenFromRequest(req);
            const verifiedProjectSession = rawToken && typeof service.resolveSessionAnyProject === 'function'
              ? service.resolveSessionAnyProject(rawToken)
              : { authenticated: false, user: null };

            if (!verifiedProjectSession.authenticated || !isUserAdmin(verifiedProjectSession.user)) {
              if (verifiedProjectSession.authenticated || builderSession?.authenticated) {
                throw createHttpError(403, 'Administrator privileges required.', { code: 'FORBIDDEN' });
              }
              throw createHttpError(401, 'Authentication required.', { code: 'UNAUTHORIZED' });
            }
          }
        }

        const body = ensurePlainObjectBody(await readJsonBody(req, LOGO_HTTP_MAX_BODY_BYTES));
        const projectId = resolveProjectId(parsedUrl, body, ctx, effectiveMode);
        const adminCtx = await requireAdmin(req, projectId, ctx, effectiveMode);
        const updated = await service.updateLogo(projectId, body.logo, { actor: adminCtx.actor });
        sendJson(res, 200, {
          ok: true,
          projectId: updated.projectId,
          logo: updated.logo,
        });
        return true;
      }

      return false;
    } catch (error) {
      sendSafeError(res, error);
      return true;
    }
  };
}
