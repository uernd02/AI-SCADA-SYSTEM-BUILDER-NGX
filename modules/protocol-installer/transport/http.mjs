// Protocol Installer Module — Thin HTTP Transport Layer
// Handles route matching, CSRF & auth guards, bounded JSON parsing, and error-to-HTTP mapping.
// ZERO business logic, ZERO SQL, ZERO filesystem access.

import {
  checkBrowserCsrf,
  readJsonBody,
  sendJson,
} from '../../_core/httpUtils.mjs';
import { PROTOCOL_INSTALL_LIMITS } from '../domain/contracts.mjs';
import { ProtocolInstallDomainError } from '../domain/errors.mjs';

export const PROTOCOL_INSTALLER_ROUTES = Object.freeze({
  PREVIEW: '/api/v1/protocols/preview',
  INSTALL: '/api/v1/protocols/install',
});

const MAX_HTTP_BODY_BYTES = PROTOCOL_INSTALL_LIMITS.MAX_BASE64_CHARS + 8192;

function resolvePathname(req, decodedPath) {
  if (typeof decodedPath === 'string' && decodedPath) {
    return decodedPath.length > 1 && decodedPath.endsWith('/')
      ? decodedPath.slice(0, -1)
      : decodedPath;
  }
  try {
    const parsed = new URL(req?.url || '/', 'http://localhost');
    const raw = decodeURIComponent(parsed.pathname);
    return raw.length > 1 && raw.endsWith('/') ? raw.slice(0, -1) : raw;
  } catch {
    return '';
  }
}

/**
 * Create thin HTTP handler for `/api/v1/protocols/preview` and `/api/v1/protocols/install`.
 *
 * @param {{
 *   previewProtocolInstaller: Function,
 *   installProtocolPackage: Function,
 *   requireAuth?: Function | null,
 *   allowedOrigins?: string[] | Set<string> | null
 * }} deps
 */
export function createProtocolInstallerHttpHandler({
  previewProtocolInstaller,
  installProtocolPackage,
  requireAuth = null,
  allowedOrigins = null,
} = {}) {
  if (typeof previewProtocolInstaller !== 'function') {
    throw new TypeError('createProtocolInstallerHttpHandler requires previewProtocolInstaller.');
  }
  if (typeof installProtocolPackage !== 'function') {
    throw new TypeError('createProtocolInstallerHttpHandler requires installProtocolPackage.');
  }

  return async function handleHttp(req, res, decodedPath) {
    const route = resolvePathname(req, decodedPath);
    const isPreview = route === PROTOCOL_INSTALLER_ROUTES.PREVIEW;
    const isInstall = route === PROTOCOL_INSTALLER_ROUTES.INSTALL;
    if (!isPreview && !isInstall) {
      return false;
    }

    const method = String(req?.method || 'GET').toUpperCase();
    if (method !== 'POST') {
      sendJson(res, 405, {
        ok: false,
        code: 'METHOD_NOT_ALLOWED',
        error: `Method ${method} is not allowed on ${route}. Use POST.`,
      });
      return true;
    }

    const csrf = checkBrowserCsrf(req, { allowedOrigins });
    if (!csrf.ok) {
      sendJson(res, csrf.status, {
        ok: false,
        code: csrf.code,
        error: csrf.error,
      });
      return true;
    }

    let actor = null;
    if (typeof requireAuth === 'function') {
      const authResult = await requireAuth(req, res, { route });
      if (res.writableEnded || res.destroyed) {
        return true;
      }
      if (authResult === false || authResult === null || authResult === undefined) {
        sendJson(res, 401, {
          ok: false,
          code: 'UNAUTHENTICATED',
          error: 'Authentication required.',
        });
        return true;
      }
      if (typeof authResult === 'object' && authResult.ok === false) {
        const status =
          Number.isInteger(authResult.status) && authResult.status >= 400 && authResult.status <= 599
            ? authResult.status
            : 403;
        sendJson(res, status, {
          ok: false,
          code: authResult.code || 'FORBIDDEN',
          error: authResult.error || 'Forbidden.',
        });
        return true;
      }
      actor = typeof authResult === 'object' ? authResult : null;
    }

    try {
      const body = await readJsonBody(req, MAX_HTTP_BODY_BYTES);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        sendJson(res, 400, {
          ok: false,
          code: 'INVALID_BODY',
          error: 'Request body must be a JSON object.',
        });
        return true;
      }

      if (isPreview) {
        const result = await previewProtocolInstaller({
          fileName: body.fileName ?? body.filename ?? null,
          archiveBase64: body.archiveBase64,
        });
        sendJson(res, 200, result);
        return true;
      }

      const result = await installProtocolPackage({
        fileName: body.fileName ?? body.filename ?? null,
        archiveBase64: body.archiveBase64,
        expectedSha256: body.expectedSha256 ?? body.sha256 ?? null,
        actor,
      });
      sendJson(res, 200, result);
      return true;
    } catch (err) {
      if (err instanceof ProtocolInstallDomainError) {
        sendJson(res, err.status || 400, {
          ok: false,
          code: err.code || 'PROTOCOL_INSTALL_ERROR',
          error: err.message,
        });
        return true;
      }
      if (Number.isInteger(err?.status) && err.status >= 400 && err.status <= 599) {
        sendJson(res, err.status, {
          ok: false,
          code: err.code || 'REQUEST_ERROR',
          error: String(err.message || 'Request failed.'),
        });
        return true;
      }
      sendJson(res, 500, {
        ok: false,
        code: 'INTERNAL_ERROR',
        error: 'Unexpected error while processing protocol package.',
      });
      return true;
    }
  };
}
