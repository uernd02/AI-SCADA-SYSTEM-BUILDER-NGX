// HTTP transport handler for /api/feature-builder/* routes.
// Strictly follows clean layered architecture: HTTP transport -> service -> domain/store.

import { createHttpError, readJsonBody, sendJson } from '../_core/httpUtils.mjs';
import { createFeatureBuilderService } from './service.mjs';

function sanitizeZipFilename(raw) {
  const cleaned = String(raw || 'scada-runtime.zip')
    .replace(/[\r\n"\\/:*?<>|]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  if (!cleaned) return 'scada-runtime.zip';
  return cleaned.toLowerCase().endsWith('.zip') ? cleaned : `${cleaned}.zip`;
}

function sendZipResponse(res, filename, zipBuffer, extraHeaders = {}) {
  const safeName = sanitizeZipFilename(filename);
  const buf = Buffer.isBuffer(zipBuffer) ? zipBuffer : Buffer.from(zipBuffer);
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
  res.setHeader('Content-Length', String(buf.length));
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  for (const [k, v] of Object.entries(extraHeaders)) {
    if (v !== undefined && v !== null) {
      res.setHeader(k, String(v));
    }
  }
  res.end(buf);
}

/**
 * Create the Feature Builder HTTP handler wired into registry.mjs.
 * Returns `{ handle, handleHttp, service }` so both registry.mjs (`handleHttp`)
 * and direct callers (`handle`) work identically.
 *
 * @param {Record<string, any>} deps
 */
export function createFeatureBuilderHandler(deps = {}) {
  const service = createFeatureBuilderService(deps);
  const resolveBuilderSession = typeof deps.resolveBuilderSession === 'function'
    ? deps.resolveBuilderSession
    : null;

  async function handle(req, res, subPath, url, _ctx) {
    const method = String(req.method || 'GET').toUpperCase();
    const cleanPath = String(subPath || '/').replace(/\/+$/, '') || '/';

    // 1. GET /plan?projectId=...
    if (cleanPath === '/plan') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const projectId = url.searchParams.get('projectId') || '';
      const plan = await service.getPlan(projectId);
      sendJson(res, 200, plan);
      return true;
    }

    // 2. POST /preflight
    if (cleanPath === '/preflight') {
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const body = await readJsonBody(req);
      const projectId = body.projectId || url.searchParams.get('projectId') || '';
      const result = await service.runPreflight(projectId, body.config);
      sendJson(res, 200, result);
      return true;
    }

    // 3. POST /propose-diff
    if (cleanPath === '/propose-diff') {
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const body = await readJsonBody(req);
      const projectId = body.projectId || url.searchParams.get('projectId') || '';
      const result = await service.proposeDiff({
        projectId,
        prompt: body.prompt,
        mode: body.mode || 'local',
        provider: body.provider,
        model: body.model,
        currentConfig: body.config || null,
      });
      sendJson(res, 200, result);
      return true;
    }

    // 4. POST /build
    if (cleanPath === '/build') {
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const body = await readJsonBody(req);
      const projectId = body.projectId || url.searchParams.get('projectId') || '';
      const verifiedActor = req.builderSession?.authenticated && req.builderSession?.user?.username
        ? String(req.builderSession.user.username).trim()
        : 'engineer';
      const result = await service.buildAndSaveFeatures({
        projectId,
        config: body.config,
        note: body.note || '',
        actor: verifiedActor,
        enforceFeatureTags: Boolean(body.enforceFeatureTags || body.config?.enforceFeatureTags),
      });
      if (!result.ok) {
        sendJson(res, result.status || 400, {
          ok: false,
          error: result.error,
          blockers: result.blockers || [],
          warnings: result.warnings || [],
          preflight: result.preflight,
        });
        return true;
      }
      sendJson(res, 200, {
        ok: true,
        featureState: result.featureState,
        preflight: result.preflight,
        entitlementStatus: result.entitlementStatus ?? null,
        summary: result.summary,
      });
      return true;
    }

    // 5. POST /export-zip
    if (cleanPath === '/export-zip') {
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const body = await readJsonBody(req);
      const projectId = body.projectId || url.searchParams.get('projectId') || '';
      const exported = await service.exportRunnableZip({
        projectId,
        exportMode: body.exportMode || 'standard',
        includeCatalog: body.includeCatalog !== false,
      });
      sendZipResponse(res, exported.filename, exported.zipBuffer, {
        'X-Build-File-Count': exported.fileCount,
        'X-Build-Id': exported.archivedBuild?.id ?? '',
      });
      return true;
    }

    // 6. GET /builds/:buildId/download?projectId=...
    const dlMatch = cleanPath.match(/^\/builds\/([^/]+)\/download$/);
    if (dlMatch) {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const buildId = decodeURIComponent(dlMatch[1]);
      const projectId = url.searchParams.get('projectId') || '';
      if (!projectId) {
        throw createHttpError(400, 'projectId query parameter is required.');
      }
      const archived = await service.downloadArchivedBuild(projectId, buildId);
      sendZipResponse(res, archived.filename, archived.zipBuffer, {
        'X-Build-Id': archived.id,
      });
      return true;
    }

    // 7. GET /entitlements/status?projectId=...
    if (cleanPath === '/entitlements/status') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const projectId = url.searchParams.get('projectId') || '';
      const status = await service.getEntitlementStatus(projectId);
      sendJson(res, 200, status);
      return true;
    }

    // 8. POST /entitlements/issue
    if (cleanPath === '/entitlements/issue') {
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const sessionResolver =
        resolveBuilderSession ||
        (typeof _ctx?.resolveBuilderSession === 'function' ? _ctx.resolveBuilderSession : null);
      let verifiedSession = req.builderSession || null;
      if (sessionResolver) {
        const sess = await sessionResolver(req);
        if (!sess?.authenticated || !sess?.user?.is_admin) {
          sendJson(res, 403, {
            ok: false,
            code: 'ADMIN_REQUIRED',
            error: 'Administrator privileges required to issue Ed25519 entitlement keys.',
          });
          return true;
        }
        verifiedSession = sess;
      }
      const body = await readJsonBody(req);
      const projectId = body.projectId || url.searchParams.get('projectId') || '';
      const verifiedIssuer = verifiedSession?.authenticated && verifiedSession?.user?.username
        ? String(verifiedSession.user.username).trim()
        : 'admin';
      const result = await service.issueEntitlementUnlock({
        projectId,
        features: body.features,
        catalogPoints: body.catalogPoints,
        issuedBy: verifiedIssuer,
        note: body.note,
        expiresAt: body.expiresAt,
        applyLocally: Boolean(body.applyLocally),
        actor: verifiedIssuer,
      });
      sendJson(res, 200, result);
      return true;
    }

    return false;
  }

  return {
    handle,
    handleHttp: handle,
    service,
  };
}
