// Hardened HTTP Transport Adapter for Mother System License Manager (`/api/license-manager/*`).
// Security Controls:
//   - Strict Admin-Only RBAC (`builderSession.user.is_admin === true`) — 401/403 otherwise
//   - Strict CSRF / Same-Origin / Sec-Fetch-Site verification on all requests & mutations
//   - Strict `application/json` Content-Type check on mutations
//   - Prototype-pollution guard & bounded JSON body size (128 KB)
//   - Safe binary artifact streaming with `nosniff`, `no-store`, and sanitized `Content-Disposition`
//   - Zero secret leakage in responses or errors

import { createReadStream } from 'node:fs';

import { createHttpError, readJsonBody, sendJson } from '../../_core/httpUtils.mjs';
import { assertNoPrototypePollution, sanitizeDownloadFilename } from '../domain/contracts.mjs';

const BASE_PREFIX = '/api/license-manager';
const MAX_BODY_BYTES = 131_072; // 128 KB

function sendApiJson(res, status, payload) {
  if (!res || res.writableEnded || res.destroyed) return;
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('X-Frame-Options', 'DENY');
  sendJson(res, status, payload);
}

function enforceCsrfAndOrigin(req) {
  const method = String(req?.method || 'GET').toUpperCase();
  const secFetchSite = String(req?.headers?.['sec-fetch-site'] || '').trim().toLowerCase();
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    throw createHttpError(403, 'Cross-site requests to License Manager API are forbidden.', {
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
      throw createHttpError(403, 'Cross-origin requests to License Manager API are forbidden.', {
        code: 'CSRF_ORIGIN_MISMATCH',
      });
    }
  } else if (rawReferer) {
    let refUrl;
    try {
      refUrl = new URL(rawReferer);
    } catch {
      throw createHttpError(403, 'Malformed Referer header.', { code: 'CSRF_ORIGIN_INVALID' });
    }
    if (!hostHeader || refUrl.host.toLowerCase() !== hostHeader) {
      throw createHttpError(403, 'Cross-origin Referer to License Manager API are forbidden.', {
        code: 'CSRF_ORIGIN_MISMATCH',
      });
    }
  } else if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
    throw createHttpError(403, 'Origin or Referer header is required for License Manager mutations.', {
      code: 'CSRF_ORIGIN_REQUIRED',
    });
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
    throw createHttpError(401, 'Authentication required for License Manager API.', {
      code: 'BUILDER_AUTH_REQUIRED',
    });
  }
  if (!session.user.is_admin) {
    throw createHttpError(403, 'Administrator privileges required for License Manager & Tag Quota actions.', {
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

function decodeSegment(raw) {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw createHttpError(400, 'Malformed URL path parameter.', { code: 'INVALID_URL_PARAM' });
  }
}

async function readSafeJsonBody(req) {
  enforceJsonContentType(req);
  const body = await readJsonBody(req, MAX_BODY_BYTES);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw createHttpError(400, 'Request body must be a JSON object.', { code: 'INVALID_BODY' });
  }
  assertNoPrototypePollution(body, 'body');
  return body;
}

function sendError(res, err) {
  const hasStatus = Number.isInteger(err?.status) && err.status >= 400 && err.status <= 599;
  const status = hasStatus ? err.status : 500;
  const payload = {
    ok: false,
    code: hasStatus && err?.code ? String(err.code) : 'INTERNAL_ERROR',
    error: hasStatus ? String(err.message || 'Request failed.').slice(0, 500) : 'Internal license manager error.',
  };
  sendApiJson(res, status, payload);
}

export function createLicenseManagerHttpHandler({ service, resolveBuilderSession = null }) {
  return async function handleHttp(req, res, pathname, parsedUrl) {
    const cleanPathname = typeof pathname === 'string' ? pathname : '';
    if (cleanPathname !== BASE_PREFIX && !cleanPathname.startsWith(`${BASE_PREFIX}/`)) {
      return false;
    }

    const subPath = (cleanPathname.slice(BASE_PREFIX.length) || '/').replace(/\/+$/, '') || '/';
    const method = String(req?.method || 'GET').toUpperCase();
    const url = parsedUrl || new URL(req.url || '/', 'http://localhost');

    try {
      enforceCsrfAndOrigin(req);
      const { actor } = requireAdminSession(req, resolveBuilderSession);

      // 1. GET / PUT /config
      if (subPath === '/config') {
        if (method === 'GET') {
          sendApiJson(res, 200, {
            ok: true,
            config: service.getConfigSafe(),
            localProjects: service.listLocalProjectSummaries(),
          });
          return true;
        }
        if (method === 'PUT') {
          const body = await readSafeJsonBody(req);
          const config = service.saveConfig(body, actor);
          sendApiJson(res, 200, { ok: true, config });
          return true;
        }
        sendApiJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed.' });
        return true;
      }

      // 2. POST /connection/test
      if (subPath === '/connection/test') {
        if (method !== 'POST') {
          sendApiJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed.' });
          return true;
        }
        const rawCt = String(req?.headers?.['content-type'] || '').trim().toLowerCase();
        const contentLen = String(req?.headers?.['content-length'] ?? '').trim();
        let body = {};
        if (!rawCt && contentLen === '0') {
          body = {};
        } else {
          body = await readSafeJsonBody(req);
        }
        const result = await service.testConnection(body, actor);
        sendApiJson(res, 200, result);
        return true;
      }

      // 3. GET /public-keys
      if (subPath === '/public-keys') {
        if (method !== 'GET') {
          sendApiJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed.' });
          return true;
        }
        const data = await service.getPublicKeys();
        sendApiJson(res, 200, data);
        return true;
      }

      // 4. GET & POST /customers
      if (subPath === '/customers') {
        if (method === 'GET') {
          const data = await service.listCustomers(actor);
          sendApiJson(res, 200, data);
          return true;
        }
        if (method === 'POST') {
          const body = await readSafeJsonBody(req);
          const data = await service.createCustomer(body, actor);
          sendApiJson(res, 201, data);
          return true;
        }
        sendApiJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed.' });
        return true;
      }

      // 5. POST /projects & GET /projects/:projectId
      if (subPath === '/projects') {
        if (method !== 'POST') {
          sendApiJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed.' });
          return true;
        }
        const body = await readSafeJsonBody(req);
        const data = await service.registerProject(body, actor);
        sendApiJson(res, 201, data);
        return true;
      }
      const projMatch = /^\/projects\/([^/]+)$/.exec(subPath);
      if (projMatch) {
        if (method !== 'GET') {
          sendApiJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed.' });
          return true;
        }
        const projectId = decodeSegment(projMatch[1]);
        const data = await service.getProject(projectId, actor);
        sendApiJson(res, 200, data);
        return true;
      }

      // 6. GET & POST /licenses
      if (subPath === '/licenses') {
        if (method === 'GET') {
          const data = await service.listLicenses(
            {
              customerId: url.searchParams.get('customerId') || null,
              projectId: url.searchParams.get('projectId') || null,
            },
            actor
          );
          sendApiJson(res, 200, data);
          return true;
        }
        if (method === 'POST') {
          const body = await readSafeJsonBody(req);
          const data = await service.issueInstallLicense(body, actor);
          sendApiJson(res, 201, data);
          return true;
        }
        sendApiJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed.' });
        return true;
      }

      // 7. GET /licenses/:licenseId
      const licMatch = /^\/licenses\/([^/]+)$/.exec(subPath);
      if (licMatch) {
        if (method !== 'GET') {
          sendApiJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed.' });
          return true;
        }
        const licenseId = decodeSegment(licMatch[1]);
        const data = await service.getLicenseDetails(licenseId, actor);
        sendApiJson(res, 200, data);
        return true;
      }

      // 8. POST /licenses/:licenseId/revoke
      const revokeMatch = /^\/licenses\/([^/]+)\/revoke$/.exec(subPath);
      if (revokeMatch) {
        if (method !== 'POST') {
          sendApiJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed.' });
          return true;
        }
        const licenseId = decodeSegment(revokeMatch[1]);
        const body = await readSafeJsonBody(req);
        const data = await service.revokeLicense(licenseId, body, actor);
        sendApiJson(res, 200, data);
        return true;
      }

      // 9. POST /licenses/:licenseId/unlock-tags  (3.2 Top-Bar Unlock Tag Limit -> Neon DB)
      const unlockMatch = /^\/licenses\/([^/]+)\/unlock-tags$/.exec(subPath);
      if (unlockMatch) {
        if (method !== 'POST') {
          sendApiJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed.' });
          return true;
        }
        const licenseId = decodeSegment(unlockMatch[1]);
        const body = await readSafeJsonBody(req);
        const data = await service.issueTagLimitUnlock(licenseId, body, actor);
        sendApiJson(res, 201, data);
        return true;
      }

      // 10. POST /activations/:activationId/deactivate  (3.1 RMA / Rehost Reset)
      const deactMatch = /^\/activations\/([^/]+)\/deactivate$/.exec(subPath);
      if (deactMatch) {
        if (method !== 'POST') {
          sendApiJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed.' });
          return true;
        }
        const activationId = decodeSegment(deactMatch[1]);
        const body = await readSafeJsonBody(req);
        const data = await service.deactivateSeat(activationId, body, actor);
        sendApiJson(res, 200, data);
        return true;
      }

      // 11. GET /audit/verify
      if (subPath === '/audit/verify') {
        if (method !== 'GET') {
          sendApiJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed.' });
          return true;
        }
        const batchSize = url.searchParams.get('batchSize');
        const data = await service.verifyAuditIntegrity(
          batchSize ? { batchSize: Number(batchSize) } : {},
          actor
        );
        sendApiJson(res, 200, data);
        return true;
      }

      // 12. GET /installer/builds
      if (subPath === '/installer/builds') {
        if (method !== 'GET') {
          sendApiJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed.' });
          return true;
        }
        const projectId = url.searchParams.get('projectId') || null;
        const builds = service.listInstallerBuilds({ projectId });
        sendApiJson(res, 200, { ok: true, builds });
        return true;
      }

      // 13. POST /installer/export  (3.3 Separate Hardened Windows Installer Export Action)
      if (subPath === '/installer/export') {
        if (method !== 'POST') {
          sendApiJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed.' });
          return true;
        }
        const body = await readSafeJsonBody(req);
        const data = await service.exportHardenedInstaller(body, actor);
        sendApiJson(res, 201, data);
        return true;
      }

      // 14. GET /installer/builds/:buildId/download?artifact=exe|bundle|wxs
      const dlMatch = /^\/installer\/builds\/([^/]+)\/download$/.exec(subPath);
      if (dlMatch) {
        if (method !== 'GET') {
          sendApiJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed.' });
          return true;
        }
        const buildId = decodeSegment(dlMatch[1]);
        const artifact = url.searchParams.get('artifact') || 'exe';
        const resolved = service.resolveArtifactDownload(buildId, artifact);
        const safeName = sanitizeDownloadFilename(resolved.filename, `${buildId}.${artifact}`);

        res.statusCode = 200;
        res.setHeader('Content-Type', resolved.contentType);
        res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
        res.setHeader('Content-Length', String(resolved.size));
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('X-Build-Id', resolved.buildId);
        if (resolved.sha256) {
          res.setHeader('X-Artifact-SHA256', resolved.sha256);
        }

        const stream = createReadStream(resolved.filePath);
        res.on('close', () => {
          if (!res.writableEnded && !stream.destroyed) {
            stream.destroy();
          }
        });
        stream.on('error', () => {
          if (!res.headersSent) {
            sendApiJson(res, 500, { ok: false, code: 'DOWNLOAD_ERROR', error: 'Failed to stream installer artifact.' });
          } else {
            res.destroy();
          }
        });
        stream.pipe(res);
        return true;
      }

      sendApiJson(res, 404, { ok: false, code: 'NOT_FOUND', error: 'License Manager endpoint not found.' });
      return true;
    } catch (err) {
      sendError(res, err);
      return true;
    }
  };
}
