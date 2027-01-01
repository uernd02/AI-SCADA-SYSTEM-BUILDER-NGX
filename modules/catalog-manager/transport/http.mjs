// Thin HTTP transport adapter for Catalog Manager.
// Responsibilities: route matching, CSRF/auth guard delegation, bounded JSON body reading,
// and structured domain-error to HTTP mapping. ZERO business logic or SQL.

import {
  checkBrowserCsrf,
  readJsonBody,
  sendJson,
} from '../../_core/httpUtils.mjs';
import { CATALOG_LIMITS } from '../domain/contracts.mjs';
import { CatalogDomainError } from '../domain/errors.mjs';

const MAX_UPLOAD_BODY_BYTES = CATALOG_LIMITS.MAX_CSV_BYTES + 65536;

const ROUTE_OPTIONS = '/api/v1/catalog/options';
const ROUTE_CSV_PREVIEW = '/api/v1/catalog/csv/preview';
const ROUTE_DEVICES = '/api/v1/catalog/devices';

function resolvePathname(req, decodedPath, parsedUrl) {
  if (typeof decodedPath === 'string' && decodedPath) return decodedPath;
  if (parsedUrl && typeof parsedUrl.pathname === 'string') return parsedUrl.pathname;
  try {
    return decodeURIComponent(new URL(req?.url || '/', 'http://localhost').pathname);
  } catch {
    return String(req?.url || '/').split('?')[0];
  }
}

function extractActor(authResult) {
  if (!authResult || typeof authResult !== 'object') return 'builder';
  return String(
    authResult.username ||
      authResult.user ||
      authResult.actor ||
      authResult.role ||
      'builder'
  ).trim() || 'builder';
}

function sendMappedError(res, err) {
  if (!res || res.writableEnded || res.destroyed) return;

  if (err instanceof CatalogDomainError) {
    const payload = {
      ok: false,
      code: err.code || 'CATALOG_ERROR',
      error: err.message,
    };
    if (err.details !== undefined) {
      payload.details = err.details;
    }
    sendJson(res, err.status || 400, payload);
    return;
  }

  if (err && Number.isInteger(err.status) && err.status >= 400 && err.status < 600) {
    sendJson(res, err.status, {
      ok: false,
      code: String(err.code || 'HTTP_ERROR'),
      error: String(err.message || 'Request error.'),
    });
    return;
  }

  sendJson(res, 500, {
    ok: false,
    code: 'CATALOG_INTERNAL_ERROR',
    error: 'Unexpected internal error while processing catalog request.',
  });
}

async function runAuthGuard(requireAuth, req, res) {
  if (typeof requireAuth !== 'function') {
    return { allowed: true, actor: 'builder' };
  }
  const result = await requireAuth(req, res);
  if (res.writableEnded || res.destroyed) {
    return { allowed: false, actor: null };
  }
  if (result === null || result === false) {
    sendJson(res, 401, {
      ok: false,
      code: 'UNAUTHORIZED',
      error: 'Authentication is required for this catalog operation.',
    });
    return { allowed: false, actor: null };
  }
  if (result && typeof result === 'object' && result.ok === false) {
    sendJson(res, Number.isInteger(result.status) ? result.status : 401, {
      ok: false,
      code: String(result.code || 'UNAUTHORIZED'),
      error: String(result.error || 'Authentication is required for this catalog operation.'),
    });
    return { allowed: false, actor: null };
  }
  return { allowed: true, actor: extractActor(result) };
}

/**
 * Create the thin HTTP handler for Catalog Manager routes.
 *
 * @param {{
 *   useCases: {
 *     getOptions: () => any,
 *     previewDeviceCsv: (input: any) => any,
 *     addDeviceCatalog: (input: any, ctx?: { actor?: string }) => Promise<any>,
 *   },
 *   requireAuth?: ((req: any, res: any) => any) | null,
 * }} deps
 */
export function createCatalogManagerHttpHandler({ useCases, requireAuth = null }) {
  if (!useCases || typeof useCases !== 'object') {
    throw new TypeError('createCatalogManagerHttpHandler requires a useCases object.');
  }

  return async function handleHttp(req, res, decodedPath = null, parsedUrl = null) {
    const method = String(req?.method || 'GET').toUpperCase();
    const pathname = resolvePathname(req, decodedPath, parsedUrl);

    if (pathname !== ROUTE_OPTIONS && pathname !== ROUTE_CSV_PREVIEW && pathname !== ROUTE_DEVICES) {
      return false;
    }

    try {
      // GET /api/v1/catalog/options (open read, matching /api/v1/catalog/overview)
      if (pathname === ROUTE_OPTIONS) {
        if (method !== 'GET') {
          sendJson(res, 405, {
            ok: false,
            code: 'METHOD_NOT_ALLOWED',
            error: `Method ${method} is not allowed on ${ROUTE_OPTIONS}. Use GET.`,
          });
          return true;
        }
        const options = await useCases.getOptions();
        sendJson(res, 200, options);
        return true;
      }

      // POST /api/v1/catalog/csv/preview
      if (pathname === ROUTE_CSV_PREVIEW) {
        if (method !== 'POST') {
          sendJson(res, 405, {
            ok: false,
            code: 'METHOD_NOT_ALLOWED',
            error: `Method ${method} is not allowed on ${ROUTE_CSV_PREVIEW}. Use POST.`,
          });
          return true;
        }

        const csrf = checkBrowserCsrf(req);
        if (!csrf.ok) {
          sendJson(res, csrf.status, { ok: false, code: csrf.code, error: csrf.error });
          return true;
        }

        const auth = await runAuthGuard(requireAuth, req, res);
        if (!auth.allowed) return true;

        const body = await readJsonBody(req, MAX_UPLOAD_BODY_BYTES);
        const preview = await useCases.previewDeviceCsv(body);
        sendJson(res, 200, preview);
        return true;
      }

      // POST /api/v1/catalog/devices
      if (pathname === ROUTE_DEVICES) {
        if (method !== 'POST') {
          sendJson(res, 405, {
            ok: false,
            code: 'METHOD_NOT_ALLOWED',
            error: `Method ${method} is not allowed on ${ROUTE_DEVICES}. Use POST.`,
          });
          return true;
        }

        const csrf = checkBrowserCsrf(req);
        if (!csrf.ok) {
          sendJson(res, csrf.status, { ok: false, code: csrf.code, error: csrf.error });
          return true;
        }

        const auth = await runAuthGuard(requireAuth, req, res);
        if (!auth.allowed) return true;

        const body = await readJsonBody(req, MAX_UPLOAD_BODY_BYTES);
        const result = await useCases.addDeviceCatalog(body, { actor: auth.actor });
        sendJson(res, 201, result);
        return true;
      }

      return false;
    } catch (err) {
      sendMappedError(res, err);
      return true;
    }
  };
}
