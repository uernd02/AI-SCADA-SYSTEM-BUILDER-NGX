// HTTP Transport Adapter for /api/standalone-runner/* routes.
// Strictly enforces IEC 62443 CSRF / Same-Origin / Sec-Fetch-Site checks,
// defense-in-depth admin session verification, JSON Content-Type on mutations,
// and no-store cache headers on every response.

import { createHttpError, readJsonBody, sendJson } from '../_core/httpUtils.mjs';

const BASE_PREFIX = '/api/standalone-runner';
const MAX_BODY_BYTES = 131_072; // 128 KB

function sendRunnerJson(res, status, payload) {
  if (!res || res.writableEnded || res.destroyed) return;
  res.setHeader('Pragma', 'no-cache');
  sendJson(res, status, payload);
}

function enforceCsrfAndOrigin(req) {
  const method = String(req?.method || 'GET').toUpperCase();
  const secFetchSite = String(req?.headers?.['sec-fetch-site'] || '').trim().toLowerCase();
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    throw createHttpError(403, 'Cross-site or cross-port requests to Standalone Runner API are forbidden.', {
      code: 'CSRF_FORBIDDEN',
    });
  }

  const hostHeader = String(req?.headers?.host || '').trim().toLowerCase();
  const rawOrigin = typeof req?.headers?.origin === 'string' ? req.headers.origin.trim() : '';
  const rawReferer = typeof req?.headers?.referer === 'string' ? req.headers.referer.trim() : '';

  if (rawOrigin) {
    let originUrl;
    try {
      originUrl = new URL(rawOrigin);
    } catch {
      throw createHttpError(403, 'Malformed Origin header.', { code: 'CSRF_ORIGIN_INVALID' });
    }
    if (!hostHeader || originUrl.host.toLowerCase() !== hostHeader) {
      throw createHttpError(403, 'Cross-origin requests to Standalone Runner API are forbidden.', {
        code: 'CSRF_ORIGIN_MISMATCH',
      });
    }
  } else if (method === 'POST') {
    if (rawReferer) {
      let refUrl;
      try {
        refUrl = new URL(rawReferer);
      } catch {
        throw createHttpError(403, 'Malformed Referer header.', { code: 'CSRF_ORIGIN_INVALID' });
      }
      if (!hostHeader || refUrl.host.toLowerCase() !== hostHeader) {
        throw createHttpError(403, 'Cross-origin Referer to Standalone Runner API is forbidden.', {
          code: 'CSRF_ORIGIN_MISMATCH',
        });
      }
    } else {
      throw createHttpError(403, 'Origin or Referer header is required for Standalone Runner mutations.', {
        code: 'CSRF_ORIGIN_REQUIRED',
      });
    }
  }
}

function requireAdminSession(req, resolveBuilderSession) {
  let session = req?.builderSession || null;
  if (!session && typeof resolveBuilderSession === 'function') {
    try {
      session = resolveBuilderSession(req);
    } catch {
      session = null;
    }
  }
  if (!session?.authenticated || !session.user) {
    throw createHttpError(401, 'Authentication required for Standalone Runner API.', {
      code: 'BUILDER_AUTH_REQUIRED',
    });
  }
  if (!session.user.is_admin) {
    throw createHttpError(403, 'Administrator privileges required for Standalone Runner API.', {
      code: 'ADMIN_REQUIRED',
    });
  }
  const actor =
    typeof session.user.username === 'string' && session.user.username.trim()
      ? session.user.username.trim()
      : typeof session.user.id === 'string' && session.user.id.trim()
        ? session.user.id.trim()
        : '';
  if (!actor) {
    throw createHttpError(401, 'Verified administrator identity is missing.', {
      code: 'BUILDER_AUTH_REQUIRED',
    });
  }
  return { session, actor };
}

function enforceJsonContentType(req) {
  const rawCt = String(req?.headers?.['content-type'] || '').trim().toLowerCase();
  if (!rawCt || !rawCt.startsWith('application/json')) {
    throw createHttpError(415, 'Content-Type must be application/json.', {
      code: 'UNSUPPORTED_MEDIA_TYPE',
    });
  }
}

function ensurePlainObjectBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw createHttpError(400, 'Request body must be a JSON object.', { code: 'INVALID_BODY' });
  }
  return body;
}

function sendErrorResponse(res, err, { service = null, includeStatus = false } = {}) {
  const hasHttpStatus = Number.isInteger(err?.status) && err.status >= 400 && err.status <= 599;
  const status = hasHttpStatus ? err.status : 500;
  const payload = {
    ok: false,
    code: hasHttpStatus && typeof err?.code === 'string' && err.code ? err.code : 'INTERNAL_ERROR',
    error: hasHttpStatus
      ? String(err.message || 'Request failed.').slice(0, 600)
      : 'Internal standalone runner error.',
  };
  if (Array.isArray(err?.errors) && err.errors.length > 0) {
    payload.errors = err.errors;
  }
  const recentLogs = typeof err?.recentLogs === 'string' && err.recentLogs.length > 0
    ? err.recentLogs
    : typeof err?.logs === 'string' && err.logs.length > 0
      ? err.logs
      : '';
  if (recentLogs) {
    payload.recentLogs = recentLogs;
  }
  if (Number.isInteger(err?.port)) {
    payload.port = err.port;
  }
  if (includeStatus && service && typeof service.getStatus === 'function') {
    payload.status = service.getStatus();
  }
  sendRunnerJson(res, status, payload);
}

/**
 * Create the HTTP handler for /api/standalone-runner/*.
 *
 * @param {{
 *   service: ReturnType<import('./service.mjs').createStandaloneRunnerService>,
 *   resolveBuilderSession?: ((req: any) => any) | null,
 * }} deps
 */
export function createStandaloneRunnerHttpHandler({ service, resolveBuilderSession = null } = {}) {
  if (!service || typeof service !== 'object') {
    throw new Error('createStandaloneRunnerHttpHandler requires { service }.');
  }

  /**
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   * @param {string} subPath
   * @param {URL} url
   * @returns {Promise<boolean>}
   */
  return async function handleHttp(req, res, subPath, url) {
    let cleanPath = String(subPath || '/');
    if (cleanPath === BASE_PREFIX || cleanPath.startsWith(`${BASE_PREFIX}/`)) {
      cleanPath = cleanPath.slice(BASE_PREFIX.length) || '/';
    }
    cleanPath = cleanPath.replace(/\/+$/, '') || '/';

    const method = String(req?.method || 'GET').toUpperCase();

    try {
      // Defense-in-depth authentication & admin authorization (fails closed)
      const { actor } = requireAdminSession(req, resolveBuilderSession);

      // Strict CSRF / Sec-Fetch-Site / Origin / Referer enforcement
      enforceCsrfAndOrigin(req);

      // 1. GET /status
      if (cleanPath === '/status') {
        if (method !== 'GET') {
          sendRunnerJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed.' });
          return true;
        }
        sendRunnerJson(res, 200, {
          ok: true,
          status: service.getStatus(),
        });
        return true;
      }

      // 2. GET /env?projectId=...  |  POST /env
      if (cleanPath === '/env') {
        if (method === 'GET') {
          const projectId = url?.searchParams?.get('projectId') || '';
          const result = service.getEnvConfig(projectId);
          sendRunnerJson(res, 200, result);
          return true;
        }
        if (method === 'POST') {
          enforceJsonContentType(req);
          const body = ensurePlainObjectBody(await readJsonBody(req, MAX_BODY_BYTES));
          const projectId = body.projectId || url?.searchParams?.get('projectId') || '';
          const preserveSecrets = Array.isArray(body.preserveSecrets) ? body.preserveSecrets : [];
          const result = service.saveEnvConfig(projectId, body.env, actor, { preserveSecrets });
          sendRunnerJson(res, 200, result);
          return true;
        }
        sendRunnerJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed.' });
        return true;
      }

      // 3. POST /run
      if (cleanPath === '/run') {
        if (method !== 'POST') {
          sendRunnerJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed.' });
          return true;
        }
        enforceJsonContentType(req);
        const body = ensurePlainObjectBody(await readJsonBody(req, MAX_BODY_BYTES));
        const projectId = body.projectId || url?.searchParams?.get('projectId') || '';
        const preserveSecrets = Array.isArray(body.preserveSecrets) ? body.preserveSecrets : [];
        const result = await service.saveAndRun({
          projectId,
          env: body.env,
          preserveSecrets,
          resetRuntimeDb: body.resetRuntimeDb !== false,
          actor,
        });
        sendRunnerJson(res, 200, result);
        return true;
      }

      // 4. POST /stop
      if (cleanPath === '/stop') {
        if (method !== 'POST') {
          sendRunnerJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed.' });
          return true;
        }
        enforceJsonContentType(req);
        // Drain/parse optional JSON body cleanly
        await readJsonBody(req, MAX_BODY_BYTES);
        const result = await service.stop({ actor });
        sendRunnerJson(res, 200, result);
        return true;
      }

      sendRunnerJson(res, 404, {
        ok: false,
        code: 'NOT_FOUND',
        error: `Unknown standalone-runner route: ${cleanPath}`,
      });
      return true;
    } catch (err) {
      sendErrorResponse(res, err, {
        service,
        includeStatus: cleanPath === '/run',
      });
      return true;
    }
  };
}
