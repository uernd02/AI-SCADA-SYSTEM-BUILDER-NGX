// Thin HTTP sub-router for the Recipes module under /api/modules/recipes/*.
// Strictly HTTP transport ONLY: delegates all use-cases to service.mjs.
// ZERO database calls, ZERO business rules.

import {
  createHttpError,
  parsePagination,
  readJsonBody,
  sendJson,
  sendText,
} from '../_core/httpUtils.mjs';

function safeDecodeParam(raw) {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw createHttpError(400, 'Malformed URL path parameter.', { code: 'INVALID_PATH_PARAM' });
  }
}

function safeFileSlug(value) {
  const cleaned = String(value || 'project')
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || 'project';
}

function assertPlainJsonBody(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw createHttpError(400, 'Request body must be a plain JSON object.', {
      code: 'INVALID_REQUEST_BODY',
    });
  }
  const proto = Object.getPrototypeOf(body);
  if (proto !== Object.prototype && proto !== null) {
    throw createHttpError(400, 'Request body must be a plain JSON object.', {
      code: 'INVALID_REQUEST_BODY',
    });
  }
  return body;
}

function mapSessionRole(user) {
  if (!user || typeof user !== 'object') return '';
  if (user.is_admin === true || user.is_admin === 1 || user.isAdmin === true) {
    return 'admin';
  }
  const raw = String(user.roleName ?? user.role ?? '').trim().toLowerCase();
  if (raw === 'administrator') return 'admin';
  return raw;
}

function extractAuth(req, body = null, ctx = null) {
  const headers = req?.headers || {};
  const bodyObj = body && typeof body === 'object' && !Array.isArray(body) ? body : null;

  let deviceFilter = null;
  const rbacUser = req?.rbacSession?.user || null;
  if (rbacUser && typeof rbacUser === 'object') {
    const isAdmin = rbacUser.is_admin === true || rbacUser.is_admin === 1 || rbacUser.isAdmin === true;
    if (!isAdmin && typeof ctx?.rbacAdmin?.canUserAccessDevice === 'function') {
      deviceFilter = (deviceId) => Boolean(ctx.rbacAdmin.canUserAccessDevice(rbacUser, deviceId));
    }
    return {
      actor: String(rbacUser.username || rbacUser.name || rbacUser.actor || ''),
      role: mapSessionRole(rbacUser),
      deviceFilter,
    };
  }

  let builderUser = req?.builderSession?.user || null;
  if (!builderUser && typeof ctx?.resolveBuilderSession === 'function') {
    try {
      const resolved = ctx.resolveBuilderSession(req);
      if (resolved?.authenticated && resolved.user) {
        builderUser = resolved.user;
      }
    } catch {
      builderUser = null;
    }
  }
  if (builderUser && typeof builderUser === 'object') {
    return {
      actor: String(builderUser.username || builderUser.name || builderUser.actor || ''),
      role: mapSessionRole(builderUser),
      deviceFilter: null,
    };
  }

  if (req?.user && typeof req.user === 'object') {
    return {
      actor: String(req.user.actor || req.user.name || req.user.username || ''),
      role: mapSessionRole(req.user),
      deviceFilter: null,
    };
  }

  // Fallback for direct API/unit requests with no attached server session.
  // NEVER trust body.role. Fail closed to 'viewer' in domain.normalizeRole().
  const rawRole = headers['x-user-role'] ?? headers['x-ngx-role'] ?? '';
  const rawActor =
    headers['x-user-actor'] ??
    headers['x-ngx-actor'] ??
    bodyObj?.actor ??
    '';

  return {
    actor: String(rawActor),
    role: String(rawRole),
    deviceFilter: null,
  };
}

function parseOptionalListPagination(searchParams) {
  const out = {};
  const rawLimit = searchParams.get('limit');
  const rawOffset = searchParams.get('offset');
  if (rawLimit !== null && rawLimit !== '') {
    out.limit = rawLimit;
  }
  if (rawOffset !== null && rawOffset !== '') {
    out.offset = rawOffset;
  }
  return out;
}

function requireProjectId(service, candidate) {
  const projectId = service.resolveProjectId(candidate);
  if (!projectId) {
    throw createHttpError(400, 'projectId is required.', { code: 'PROJECT_ID_REQUIRED' });
  }
  return projectId;
}

/**
 * Create the HTTP route handler for /api/modules/recipes/*.
 *
 * @param {Record<string, Function>} service
 */
export function createRecipesHttpHandler(service) {
  return async function handleHttp(req, res, subPath, url, ctx = null) {
    try {
      const method = (req.method || 'GET').toUpperCase();
      const searchParams = url?.searchParams || new URLSearchParams();

      // GET /summary
      if (subPath === '/summary') {
        if (method !== 'GET') throw createHttpError(405, 'Method not allowed.');
        const projectId = requireProjectId(service, searchParams.get('projectId'));
        const result = await service.getSummary(projectId, extractAuth(req, null, ctx));
        sendJson(res, 200, result);
        return true;
      }

      // GET /compare?projectId=...&leftId=...&rightId=...
      if (subPath === '/compare') {
        if (method !== 'GET') throw createHttpError(405, 'Method not allowed.');
        const projectId = requireProjectId(service, searchParams.get('projectId'));
        const result = service.compareRecipes(
          projectId,
          {
            leftRecipeId: searchParams.get('leftId') || searchParams.get('leftRecipeId') || '',
            rightRecipeId: searchParams.get('rightId') || searchParams.get('rightRecipeId') || '',
          },
          extractAuth(req, null, ctx)
        );
        sendJson(res, 200, result);
        return true;
      }

      // GET /tags
      if (subPath === '/tags') {
        if (method !== 'GET') throw createHttpError(405, 'Method not allowed.');
        const projectId = requireProjectId(service, searchParams.get('projectId'));
        const result = await service.getTagsContext(projectId, extractAuth(req, null, ctx));
        sendJson(res, 200, result);
        return true;
      }

      // GET/POST /internal-tags
      if (subPath === '/internal-tags') {
        if (method === 'GET') {
          const projectId = requireProjectId(service, searchParams.get('projectId'));
          const result = service.listInternalTags(projectId, extractAuth(req, null, ctx));
          sendJson(res, 200, result);
          return true;
        }
        if (method === 'POST') {
          const body = assertPlainJsonBody(await readJsonBody(req, 131_072));
          const projectId = requireProjectId(service, body.projectId ?? searchParams.get('projectId'));
          const result = await service.createInternalTag(projectId, { ...body, projectId }, extractAuth(req, body, ctx));
          sendJson(res, 201, result);
          return true;
        }
        throw createHttpError(405, 'Method not allowed.');
      }

      // POST /internal-tags/:id/write
      const internalTagWriteMatch = subPath.match(/^\/internal-tags\/([^/]+)\/write$/);
      if (internalTagWriteMatch) {
        if (method !== 'POST') throw createHttpError(405, 'Method not allowed.');
        const id = safeDecodeParam(internalTagWriteMatch[1]);
        const body = assertPlainJsonBody(await readJsonBody(req, 65_536));
        const projectId = requireProjectId(service, body.projectId ?? searchParams.get('projectId'));
        const result = service.writeInternalTagValue(projectId, id, { ...body, projectId }, extractAuth(req, body, ctx));
        sendJson(res, 200, result);
        return true;
      }

      // PUT/DELETE /internal-tags/:id
      const internalTagItemMatch = subPath.match(/^\/internal-tags\/([^/]+)$/);
      if (internalTagItemMatch) {
        const id = safeDecodeParam(internalTagItemMatch[1]);
        if (method === 'PUT') {
          const body = assertPlainJsonBody(await readJsonBody(req, 131_072));
          const projectId = requireProjectId(service, body.projectId ?? searchParams.get('projectId'));
          const result = await service.updateInternalTag(projectId, id, { ...body, projectId }, extractAuth(req, body, ctx));
          sendJson(res, 200, result);
          return true;
        }
        if (method === 'DELETE') {
          const projectId = requireProjectId(service, searchParams.get('projectId'));
          const result = service.deleteInternalTag(projectId, id, extractAuth(req, null, ctx));
          sendJson(res, 200, result);
          return true;
        }
        throw createHttpError(405, 'Method not allowed.');
      }

      // GET /templates & POST /templates
      if (subPath === '/templates') {
        if (method === 'GET') {
          const projectId = requireProjectId(service, searchParams.get('projectId'));
          const pagination = parseOptionalListPagination(searchParams);
          const result = service.listTemplates(projectId, extractAuth(req, null, ctx), pagination);
          sendJson(res, 200, result);
          return true;
        }
        if (method === 'POST') {
          const body = assertPlainJsonBody(await readJsonBody(req, 524_288));
          const projectId = requireProjectId(service, body.projectId ?? searchParams.get('projectId'));
          const result = await service.createTemplate({ ...body, projectId }, extractAuth(req, body, ctx));
          sendJson(res, 201, result);
          return true;
        }
        throw createHttpError(405, 'Method not allowed.');
      }

      // GET /templates/:id/records.csv
      const tplRecordsCsvMatch = subPath.match(/^\/templates\/([^/]+)\/records\.csv$/);
      if (tplRecordsCsvMatch) {
        if (method !== 'GET') throw createHttpError(405, 'Method not allowed.');
        const id = safeDecodeParam(tplRecordsCsvMatch[1]);
        const projectId = requireProjectId(service, searchParams.get('projectId'));
        const { csv, filenameSlug, count } = service.exportTemplateRecordsCsv(
          projectId,
          id,
          extractAuth(req, null, ctx)
        );
        sendText(res, 200, 'text/csv; charset=utf-8', csv, {
          'Content-Disposition': `attachment; filename="recipe-records-${safeFileSlug(filenameSlug)}.csv"`,
          'X-Export-Total': String(count),
        });
        return true;
      }

      // POST /templates/:id/records/import-csv
      const tplImportCsvMatch = subPath.match(/^\/templates\/([^/]+)\/records\/import-csv$/);
      if (tplImportCsvMatch) {
        if (method !== 'POST') throw createHttpError(405, 'Method not allowed.');
        const id = safeDecodeParam(tplImportCsvMatch[1]);
        const body = assertPlainJsonBody(await readJsonBody(req, 1_048_576));
        const projectId = requireProjectId(service, body.projectId ?? searchParams.get('projectId'));
        const result = await service.importTemplateRecordsCsv(
          projectId,
          id,
          { ...body, projectId },
          extractAuth(req, body, ctx)
        );
        sendJson(res, body.dryRun === true ? 200 : 201, result);
        return true;
      }

      // GET/PUT /templates/:id/handshake
      const tplHandshakeMatch = subPath.match(/^\/templates\/([^/]+)\/handshake$/);
      if (tplHandshakeMatch) {
        const id = safeDecodeParam(tplHandshakeMatch[1]);
        if (method === 'GET') {
          const projectId = requireProjectId(service, searchParams.get('projectId'));
          const result = service.getHandshakeConfig(projectId, id, extractAuth(req, null, ctx));
          sendJson(res, 200, result);
          return true;
        }
        if (method === 'PUT') {
          const body = assertPlainJsonBody(await readJsonBody(req, 131_072));
          const projectId = requireProjectId(service, body.projectId ?? searchParams.get('projectId'));
          const result = await service.saveHandshakeConfig(
            projectId,
            id,
            { ...body, projectId },
            extractAuth(req, body, ctx)
          );
          sendJson(res, 200, result);
          return true;
        }
        throw createHttpError(405, 'Method not allowed.');
      }

      // POST /templates/:id/upload
      const tplUploadMatch = subPath.match(/^\/templates\/([^/]+)\/upload$/);
      if (tplUploadMatch) {
        if (method !== 'POST') throw createHttpError(405, 'Method not allowed. Use POST /templates/:id/upload.');
        const id = safeDecodeParam(tplUploadMatch[1]);
        const body = assertPlainJsonBody(await readJsonBody(req, 131_072));
        const projectId = requireProjectId(service, body.projectId ?? searchParams.get('projectId'));
        const result = await service.uploadFromPlc(id, { ...body, projectId }, extractAuth(req, body, ctx));
        sendJson(res, 201, result);
        return true;
      }

      // GET/PUT/DELETE /templates/:id
      const tplItemMatch = subPath.match(/^\/templates\/([^/]+)$/);
      if (tplItemMatch) {
        const id = safeDecodeParam(tplItemMatch[1]);
        if (method === 'GET') {
          const projectId = requireProjectId(service, searchParams.get('projectId'));
          const result = service.getTemplate(projectId, id, extractAuth(req, null, ctx));
          sendJson(res, 200, result);
          return true;
        }
        if (method === 'PUT') {
          const body = assertPlainJsonBody(await readJsonBody(req, 524_288));
          const projectId = requireProjectId(service, body.projectId ?? searchParams.get('projectId'));
          const result = await service.updateTemplate(id, { ...body, projectId }, extractAuth(req, body, ctx));
          sendJson(res, 200, result);
          return true;
        }
        if (method === 'DELETE') {
          const projectId = requireProjectId(service, searchParams.get('projectId'));
          const result = service.deleteTemplate(id, projectId, extractAuth(req, null, ctx));
          sendJson(res, 200, result);
          return true;
        }
        throw createHttpError(405, 'Method not allowed.');
      }

      // POST /recipes/import (must be matched before /recipes/:id)
      if (subPath === '/recipes/import') {
        if (method !== 'POST') throw createHttpError(405, 'Method not allowed. Use POST /recipes/import.');
        const body = assertPlainJsonBody(await readJsonBody(req, 524_288));
        const projectId = requireProjectId(service, body.projectId ?? searchParams.get('projectId'));
        const result = await service.importRecipeJson({ ...body, projectId }, extractAuth(req, body, ctx));
        sendJson(res, 201, result);
        return true;
      }

      // GET /recipes & POST /recipes
      if (subPath === '/recipes' || subPath === '/') {
        if (method === 'GET') {
          const projectId = requireProjectId(service, searchParams.get('projectId'));
          const pagination = parseOptionalListPagination(searchParams);
          const result = service.listRecipes(
            projectId,
            {
              templateId: searchParams.get('templateId') || '',
              status: searchParams.get('status') || '',
              search: searchParams.get('q') || searchParams.get('search') || '',
              ...pagination,
            },
            extractAuth(req, null, ctx)
          );
          sendJson(res, 200, result);
          return true;
        }
        if (method === 'POST') {
          const body = assertPlainJsonBody(await readJsonBody(req, 524_288));
          const projectId = requireProjectId(service, body.projectId ?? searchParams.get('projectId'));
          const result = await service.createRecipe({ ...body, projectId }, extractAuth(req, body, ctx));
          sendJson(res, 201, result);
          return true;
        }
        throw createHttpError(405, 'Method not allowed.');
      }

      // POST /recipes/:id/scale-preview
      const recipeScalePreviewMatch = subPath.match(/^\/recipes\/([^/]+)\/scale-preview$/);
      if (recipeScalePreviewMatch) {
        if (method !== 'POST') throw createHttpError(405, 'Method not allowed.');
        const id = safeDecodeParam(recipeScalePreviewMatch[1]);
        const body = assertPlainJsonBody(await readJsonBody(req, 131_072));
        const projectId = requireProjectId(service, body.projectId ?? searchParams.get('projectId'));
        const result = await service.previewScale(projectId, id, { ...body, projectId }, extractAuth(req, body, ctx));
        sendJson(res, 200, result);
        return true;
      }

      // POST /recipes/:id/scale-save
      const recipeScaleSaveMatch = subPath.match(/^\/recipes\/([^/]+)\/scale-save$/);
      if (recipeScaleSaveMatch) {
        if (method !== 'POST') throw createHttpError(405, 'Method not allowed.');
        const id = safeDecodeParam(recipeScaleSaveMatch[1]);
        const body = assertPlainJsonBody(await readJsonBody(req, 131_072));
        const projectId = requireProjectId(service, body.projectId ?? searchParams.get('projectId'));
        const result = await service.saveScaledRecipe(projectId, id, { ...body, projectId }, extractAuth(req, body, ctx));
        sendJson(res, 201, result);
        return true;
      }

      // GET /recipes/:id/export
      const recipeExportMatch = subPath.match(/^\/recipes\/([^/]+)\/export$/);
      if (recipeExportMatch) {
        if (method !== 'GET') throw createHttpError(405, 'Method not allowed.');
        const id = safeDecodeParam(recipeExportMatch[1]);
        const projectId = requireProjectId(service, searchParams.get('projectId'));
        const exported = service.exportRecipeJson(projectId, id, extractAuth(req, null, ctx));
        sendJson(res, 200, exported);
        return true;
      }

      // GET /recipes/:id/preview
      const recipePreviewMatch = subPath.match(/^\/recipes\/([^/]+)\/preview$/);
      if (recipePreviewMatch) {
        if (method !== 'GET') throw createHttpError(405, 'Method not allowed.');
        const id = safeDecodeParam(recipePreviewMatch[1]);
        const projectId = requireProjectId(service, searchParams.get('projectId'));
        const result = await service.previewDownload(projectId, id, extractAuth(req, null, ctx));
        sendJson(res, 200, result);
        return true;
      }

      // POST /recipes/:id/clone
      const recipeCloneMatch = subPath.match(/^\/recipes\/([^/]+)\/clone$/);
      if (recipeCloneMatch) {
        if (method !== 'POST') throw createHttpError(405, 'Method not allowed.');
        const id = safeDecodeParam(recipeCloneMatch[1]);
        const body = assertPlainJsonBody(await readJsonBody(req, 262_144));
        const projectId = requireProjectId(service, body.projectId ?? searchParams.get('projectId'));
        const result = await service.cloneRecipe(id, { ...body, projectId }, extractAuth(req, body, ctx));
        sendJson(res, 201, result);
        return true;
      }

      // POST /recipes/:id/approve
      const recipeApproveMatch = subPath.match(/^\/recipes\/([^/]+)\/approve$/);
      if (recipeApproveMatch) {
        if (method !== 'POST') throw createHttpError(405, 'Method not allowed.');
        const id = safeDecodeParam(recipeApproveMatch[1]);
        const body = assertPlainJsonBody(await readJsonBody(req, 65_536));
        const projectId = requireProjectId(service, body.projectId ?? searchParams.get('projectId'));
        const result = await service.approveRecipe(id, { ...body, projectId }, extractAuth(req, body, ctx));
        sendJson(res, 200, result);
        return true;
      }

      // POST /recipes/:id/archive
      const recipeArchiveMatch = subPath.match(/^\/recipes\/([^/]+)\/archive$/);
      if (recipeArchiveMatch) {
        if (method !== 'POST') throw createHttpError(405, 'Method not allowed.');
        const id = safeDecodeParam(recipeArchiveMatch[1]);
        const body = assertPlainJsonBody(await readJsonBody(req, 65_536));
        const projectId = requireProjectId(service, body.projectId ?? searchParams.get('projectId'));
        const result = service.archiveRecipe(id, { ...body, projectId }, extractAuth(req, body, ctx));
        sendJson(res, 200, result);
        return true;
      }

      // POST /recipes/:id/download
      const recipeDownloadMatch = subPath.match(/^\/recipes\/([^/]+)\/download$/);
      if (recipeDownloadMatch) {
        if (method !== 'POST') throw createHttpError(405, 'Method not allowed.');
        const id = safeDecodeParam(recipeDownloadMatch[1]);
        const body = assertPlainJsonBody(await readJsonBody(req, 65_536));
        const projectId = requireProjectId(service, body.projectId ?? searchParams.get('projectId'));
        const result = await service.downloadRecipe(id, { ...body, projectId }, extractAuth(req, body, ctx));
        sendJson(res, 200, result);
        return true;
      }

      // GET/PUT/DELETE /recipes/:id
      const recipeItemMatch = subPath.match(/^\/recipes\/([^/]+)$/);
      if (recipeItemMatch) {
        const id = safeDecodeParam(recipeItemMatch[1]);
        if (method === 'GET') {
          const projectId = requireProjectId(service, searchParams.get('projectId'));
          const result = service.getRecipe(projectId, id, extractAuth(req, null, ctx));
          sendJson(res, 200, result);
          return true;
        }
        if (method === 'PUT') {
          const body = assertPlainJsonBody(await readJsonBody(req, 524_288));
          const projectId = requireProjectId(service, body.projectId ?? searchParams.get('projectId'));
          const result = await service.updateRecipe(id, { ...body, projectId }, extractAuth(req, body, ctx));
          sendJson(res, 200, result);
          return true;
        }
        if (method === 'DELETE') {
          const projectId = requireProjectId(service, searchParams.get('projectId'));
          const result = service.deleteRecipe(id, projectId, extractAuth(req, null, ctx));
          sendJson(res, 200, result);
          return true;
        }
        throw createHttpError(405, 'Method not allowed.');
      }

      // POST /executions/:id/rollback
      const execRollbackMatch = subPath.match(/^\/executions\/([^/]+)\/rollback$/);
      if (execRollbackMatch) {
        if (method !== 'POST') throw createHttpError(405, 'Method not allowed.');
        const id = safeDecodeParam(execRollbackMatch[1]);
        const body = assertPlainJsonBody(await readJsonBody(req, 65_536));
        const projectId = requireProjectId(service, body.projectId ?? searchParams.get('projectId'));
        const result = await service.rollbackExecution(
          projectId,
          id,
          { ...body, projectId },
          extractAuth(req, body, ctx)
        );
        sendJson(res, 200, result);
        return true;
      }

      // GET /executions/export.csv (must be matched before /executions/:id)
      if (subPath === '/executions/export.csv') {
        if (method !== 'GET') throw createHttpError(405, 'Method not allowed.');
        const projectId = requireProjectId(service, searchParams.get('projectId'));
        const { csv, total, truncated } = service.exportExecutionsCsv(
          {
            projectId,
            templateId: searchParams.get('templateId') || '',
            recipeId: searchParams.get('recipeId') || '',
            status: searchParams.get('status') || '',
            direction: searchParams.get('direction') || '',
          },
          extractAuth(req, null, ctx)
        );
        const filename = `recipe-executions-${safeFileSlug(projectId)}.csv`;
        const extraHeaders = {
          'Content-Disposition': `attachment; filename="${filename}"`,
          'X-Export-Total': String(total),
        };
        if (truncated) {
          extraHeaders['X-Export-Truncated'] = 'true';
        }
        sendText(res, 200, 'text/csv; charset=utf-8', csv, extraHeaders);
        return true;
      }

      // GET /executions/export.html (must be matched before /executions/:id)
      if (subPath === '/executions/export.html') {
        if (method !== 'GET') throw createHttpError(405, 'Method not allowed.');
        const projectId = requireProjectId(service, searchParams.get('projectId'));
        const { html, total, truncated } = await service.exportExecutionsHtml(
          {
            projectId,
            templateId: searchParams.get('templateId') || '',
            recipeId: searchParams.get('recipeId') || '',
            status: searchParams.get('status') || '',
            direction: searchParams.get('direction') || '',
          },
          extractAuth(req, null, ctx)
        );
        const filename = `recipe-audit-report-${safeFileSlug(projectId)}.html`;
        const extraHeaders = {
          'Content-Disposition': `inline; filename="${filename}"`,
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline';",
          'X-Export-Total': String(total),
        };
        if (truncated) {
          extraHeaders['X-Export-Truncated'] = 'true';
        }
        sendText(res, 200, 'text/html; charset=utf-8', html, extraHeaders);
        return true;
      }

      // GET /executions
      if (subPath === '/executions') {
        if (method !== 'GET') throw createHttpError(405, 'Method not allowed.');
        const projectId = requireProjectId(service, searchParams.get('projectId'));
        const { page, limit, offset } = parsePagination(searchParams, { defaultLimit: 50, maxLimit: 500 });
        const result = service.queryExecutions(
          {
            projectId,
            templateId: searchParams.get('templateId') || '',
            recipeId: searchParams.get('recipeId') || '',
            status: searchParams.get('status') || '',
            direction: searchParams.get('direction') || '',
            page,
            limit,
            offset,
          },
          extractAuth(req, null, ctx)
        );
        sendJson(res, 200, result);
        return true;
      }

      // GET /executions/:id
      const execItemMatch = subPath.match(/^\/executions\/([^/]+)$/);
      if (execItemMatch) {
        if (method !== 'GET') throw createHttpError(405, 'Method not allowed.');
        const id = safeDecodeParam(execItemMatch[1]);
        const projectId = requireProjectId(service, searchParams.get('projectId'));
        const result = service.getExecution(projectId, id, extractAuth(req, null, ctx));
        sendJson(res, 200, result);
        return true;
      }

      return false;
    } catch (err) {
      if (Number.isInteger(err?.status)) {
        const payload = {
          ok: false,
          error: err.message || 'Request failed.',
          code: err.code || 'RECIPES_ERROR',
          ...(err.blockers ? { blockers: err.blockers } : {}),
          ...(err.warnings ? { warnings: err.warnings } : {}),
          ...(err.errors ? { errors: err.errors } : {}),
          ...(err.execution ? { execution: err.execution } : {}),
          ...(err.tags ? { tags: err.tags } : {}),
          ...(err.scaling ? { scaling: err.scaling } : {}),
          ...(err.previewRows ? { previewRows: err.previewRows } : {}),
          ...(err.code === 'REDUNDANCY_WRITE_FENCED' && err.ownerNodeId !== undefined
            ? { ownerNodeId: err.ownerNodeId }
            : {}),
          ...(err.code === 'REDUNDANCY_WRITE_FENCED' && err.ownerBaseUrl !== undefined
            ? { ownerBaseUrl: err.ownerBaseUrl }
            : {}),
        };
        sendJson(res, err.status, payload);
        return true;
      }
      throw err;
    }
  };
}
