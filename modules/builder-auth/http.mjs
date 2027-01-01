// Pure HTTP adapter for Main System Builder Auth & RBAC (/api/builder-auth/*).
// Zero SQL, zero crypto, zero business rules — delegates strictly to service.mjs.

import { createHttpError, readJsonBody, sendJson } from '../_core/httpUtils.mjs';
import {
  BUILDER_AUTH_SCOPE,
  BUILDER_SESSION_COOKIE_NAME,
  BUILDER_SESSION_MAX_AGE_SEC,
  buildClearSessionCookieHeader,
  buildSessionCookieHeader,
  parseCookieHeader,
} from './domain.mjs';

const BASE_PREFIX = '/api/builder-auth';
const MAX_AUTH_BODY_BYTES = 16_384;
const MAX_ROLE_BODY_BYTES = 32_768;
const MAX_USER_BODY_BYTES = 65_536;
const MAX_LOGO_BODY_BYTES = 3_200_000;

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

function getClientIp(req) {
  return String(req?.socket?.remoteAddress || 'unknown');
}

function getUserAgent(req) {
  const ua = req?.headers?.['user-agent'];
  return typeof ua === 'string' ? ua : '';
}

function extractRawSessionCookie(req) {
  const rawHeader = req?.headers?.cookie;
  const cookieHeader = Array.isArray(rawHeader) ? rawHeader.join('; ') : rawHeader;
  const parsed = parseCookieHeader(cookieHeader);
  return parsed[BUILDER_SESSION_COOKIE_NAME] || '';
}

function decodePathParam(raw) {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw createHttpError(400, 'Invalid URL encoding in path parameter.', { code: 'INVALID_ID' });
  }
}

function requireAuthenticated(service, req) {
  const session = service.resolveSessionFromRequest(req);
  if (!session || !session.authenticated || !session.user) {
    throw createHttpError(401, 'Authentication required.', { code: 'UNAUTHORIZED' });
  }
  return session;
}

function requireAdmin(service, req) {
  const session = requireAuthenticated(service, req);
  if (!session.user.is_admin) {
    throw createHttpError(403, 'Administrator privileges required.', { code: 'FORBIDDEN' });
  }
  return session;
}

function ensurePlainObjectBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw createHttpError(400, 'Request body must be a JSON object.', { code: 'INVALID_BODY' });
  }
  return body;
}

function sendErrorResponse(res, err) {
  const hasHttpStatus = Number.isInteger(err?.status) && err.status >= 400 && err.status <= 599;
  const status = hasHttpStatus ? err.status : 500;
  const message = hasHttpStatus
    ? String(err.message || 'Request failed.').slice(0, 600)
    : 'Internal authentication service error.';

  if (status === 429 && Number.isFinite(err?.retryAfterSec) && err.retryAfterSec > 0) {
    try {
      res.setHeader('Retry-After', String(Math.ceil(err.retryAfterSec)));
    } catch {
      // Ignore header errors if response is already closed.
    }
  }

  const payload = {
    ok: false,
    error: message,
  };
  if (hasHttpStatus && typeof err?.code === 'string' && err.code) {
    payload.code = err.code;
  } else if (!hasHttpStatus) {
    payload.code = 'INTERNAL_ERROR';
  }
  if (status === 429 && Number.isFinite(err?.retryAfterSec)) {
    payload.retryAfterSec = Math.ceil(err.retryAfterSec);
  }

  sendJson(res, status, payload);
}

/**
 * Create the HTTP dispatcher for /api/builder-auth/*.
 *
 * @param {ReturnType<import('./service.mjs').createBuilderAuthService>} service
 */
export function createBuilderAuthHttpHandler(service) {
  /**
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   * @param {string} pathname
   * @param {URL} [url]
   * @returns {Promise<boolean>}
   */
  return async function handleHttp(req, res, pathname, _url) {
    const cleanPathname = typeof pathname === 'string' ? pathname : '';
    if (cleanPathname !== BASE_PREFIX && !cleanPathname.startsWith(`${BASE_PREFIX}/`)) {
      return false;
    }

    const subPath = cleanPathname.slice(BASE_PREFIX.length) || '/';
    const method = String(req?.method || 'GET').toUpperCase();
    const secure = isSecureRequest(req);

    try {
      // GET /api/builder-auth/session (public)
      if (subPath === '/session') {
        if (method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed.', code: 'METHOD_NOT_ALLOWED' });
          return true;
        }
        const session = service.resolveSessionFromRequest(req);
        sendJson(res, 200, {
          ok: true,
          authenticated: Boolean(session?.authenticated && session?.user),
          user: session?.authenticated ? session.user : null,
          logo: service.getLogo(),
          roles: service.listPublicRoles(),
          scope: BUILDER_AUTH_SCOPE,
        });
        return true;
      }

      // GET /api/builder-auth/login-roles (public)
      if (subPath === '/login-roles') {
        if (method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed.', code: 'METHOD_NOT_ALLOWED' });
          return true;
        }
        sendJson(res, 200, {
          ok: true,
          items: service.listPublicRoles(),
        });
        return true;
      }

      // POST /api/builder-auth/login (public, rate-limited)
      if (subPath === '/login') {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed.', code: 'METHOD_NOT_ALLOWED' });
          return true;
        }
        const body = ensurePlainObjectBody(await readJsonBody(req, MAX_AUTH_BODY_BYTES));
        const result = await service.login({
          username: body.username,
          password: body.password,
          roleId: body.roleId,
          role: body.role,
          ip: getClientIp(req),
          userAgent: getUserAgent(req),
        });
        res.setHeader(
          'Set-Cookie',
          buildSessionCookieHeader(result.token, {
            maxAgeSec: BUILDER_SESSION_MAX_AGE_SEC,
            secure,
          }),
        );
        sendJson(res, 200, {
          ok: true,
          authenticated: true,
          user: result.user,
          logo: result.logo,
        });
        return true;
      }

      // POST /api/builder-auth/logout (public)
      if (subPath === '/logout') {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed.', code: 'METHOD_NOT_ALLOWED' });
          return true;
        }
        const rawToken = extractRawSessionCookie(req);
        service.logoutByToken(rawToken);
        res.setHeader('Set-Cookie', buildClearSessionCookieHeader({ secure }));
        sendJson(res, 200, { ok: true });
        return true;
      }

      // POST /api/builder-auth/password (authenticated)
      if (subPath === '/password') {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed.', code: 'METHOD_NOT_ALLOWED' });
          return true;
        }
        const session = requireAuthenticated(service, req);
        const body = ensurePlainObjectBody(await readJsonBody(req, MAX_AUTH_BODY_BYTES));
        const result = await service.changeOwnPassword({
          userId: session.user.id,
          currentTokenHash: session.tokenHash,
          currentPassword: body.currentPassword,
          newPassword: body.password,
          ip: getClientIp(req),
          userAgent: getUserAgent(req),
        });
        res.setHeader(
          'Set-Cookie',
          buildSessionCookieHeader(result.token, {
            maxAgeSec: BUILDER_SESSION_MAX_AGE_SEC,
            secure,
          }),
        );
        sendJson(res, 200, {
          ok: true,
          message: result.message,
        });
        return true;
      }

      // GET /api/builder-auth/permissions-catalog (Admin-only)
      if (subPath === '/permissions-catalog') {
        if (method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed.', code: 'METHOD_NOT_ALLOWED' });
          return true;
        }
        requireAdmin(service, req);
        const catalog = service.getPermissionsCatalog();
        sendJson(res, 200, {
          ok: true,
          ...catalog,
        });
        return true;
      }

      // GET & POST /api/builder-auth/roles (Admin-only)
      if (subPath === '/roles') {
        if (method === 'GET') {
          requireAdmin(service, req);
          const items = service.listRoles();
          sendJson(res, 200, { ok: true, items });
          return true;
        }
        if (method === 'POST') {
          const session = requireAdmin(service, req);
          const body = ensurePlainObjectBody(await readJsonBody(req, MAX_ROLE_BODY_BYTES));
          const role = service.createRole(
            { name: body.name, description: body.description },
            session.user,
          );
          sendJson(res, 201, { ok: true, role });
          return true;
        }
        sendJson(res, 405, { ok: false, error: 'Method not allowed.', code: 'METHOD_NOT_ALLOWED' });
        return true;
      }

      // PUT & DELETE /api/builder-auth/roles/:id (Admin-only)
      const roleMatch = /^\/roles\/([^/]+)$/.exec(subPath);
      if (roleMatch) {
        const roleId = decodePathParam(roleMatch[1]);
        if (method === 'PUT') {
          const session = requireAdmin(service, req);
          const body = ensurePlainObjectBody(await readJsonBody(req, MAX_ROLE_BODY_BYTES));
          const role = service.updateRole(
            roleId,
            { name: body.name, description: body.description, is_admin: body.is_admin },
            session.user,
          );
          sendJson(res, 200, { ok: true, role });
          return true;
        }
        if (method === 'DELETE') {
          const session = requireAdmin(service, req);
          const result = service.deleteRole(roleId, session.user);
          sendJson(res, 200, { ok: true, ...result });
          return true;
        }
        sendJson(res, 405, { ok: false, error: 'Method not allowed.', code: 'METHOD_NOT_ALLOWED' });
        return true;
      }

      // GET & POST /api/builder-auth/users (Admin-only)
      if (subPath === '/users') {
        if (method === 'GET') {
          requireAdmin(service, req);
          const items = service.listUsers();
          sendJson(res, 200, { ok: true, items });
          return true;
        }
        if (method === 'POST') {
          const session = requireAdmin(service, req);
          const body = ensurePlainObjectBody(await readJsonBody(req, MAX_USER_BODY_BYTES));
          const user = await service.createUser(
            {
              username: body.username,
              password: body.password,
              roleId: body.roleId,
              active: body.active,
              features: body.features,
            },
            session.user,
          );
          sendJson(res, 201, { ok: true, user });
          return true;
        }
        sendJson(res, 405, { ok: false, error: 'Method not allowed.', code: 'METHOD_NOT_ALLOWED' });
        return true;
      }

      // PUT & DELETE /api/builder-auth/users/:id (Admin-only)
      const userMatch = /^\/users\/([^/]+)$/.exec(subPath);
      if (userMatch) {
        const userId = decodePathParam(userMatch[1]);
        if (method === 'PUT') {
          const session = requireAdmin(service, req);
          const body = ensurePlainObjectBody(await readJsonBody(req, MAX_USER_BODY_BYTES));
          const user = await service.updateUser(
            userId,
            {
              username: body.username,
              password: body.password,
              roleId: body.roleId,
              active: body.active,
              features: body.features,
            },
            session.user,
            { actorTokenHash: session.tokenHash },
          );
          sendJson(res, 200, { ok: true, user });
          return true;
        }
        if (method === 'DELETE') {
          const session = requireAdmin(service, req);
          const result = service.deleteUser(userId, session.user);
          sendJson(res, 200, { ok: true, ...result });
          return true;
        }
        sendJson(res, 405, { ok: false, error: 'Method not allowed.', code: 'METHOD_NOT_ALLOWED' });
        return true;
      }

      // GET /api/builder-auth/admin/overview (Admin-only)
      if (subPath === '/admin/overview') {
        if (method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed.', code: 'METHOD_NOT_ALLOWED' });
          return true;
        }
        requireAdmin(service, req);
        const overview = service.getAdminOverview();
        sendJson(res, 200, { ok: true, ...overview });
        return true;
      }

      // PUT /api/builder-auth/admin/logo (Admin-only, max 3_200_000 bytes)
      if (subPath === '/admin/logo') {
        if (method !== 'PUT') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed.', code: 'METHOD_NOT_ALLOWED' });
          return true;
        }
        const session = requireAdmin(service, req);
        const body = ensurePlainObjectBody(await readJsonBody(req, MAX_LOGO_BODY_BYTES));
        const logo = service.updateLogo(body.logo, session.user);
        sendJson(res, 200, { ok: true, logo });
        return true;
      }

      sendJson(res, 404, { ok: false, error: 'Builder auth endpoint not found.', code: 'NOT_FOUND' });
      return true;
    } catch (err) {
      sendErrorResponse(res, err);
      return true;
    }
  };
}
