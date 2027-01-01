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

function extractAuth(req, body = null) {
  const headers = req?.headers || {};
  const bodyObj = body && typeof body === 'object' && !Array.isArray(body) ? body : null;

  const rawRole = req?.user?.role ?? headers['x-user-role'] ?? headers['x-ngx-role'] ?? '';
  const rawActor =
    req?.user?.actor ??
    req?.user?.name ??
    headers['x-user-actor'] ??
    headers['x-ngx-actor'] ??
    bodyObj?.actor ??
    '';

  return {
    actor: String(rawActor),
    role: String(rawRole),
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
  return async function handleHttp(req, res, subPath, url) {
    try {
      const method = (req.method || 'GET').toUpperCase();
      const searchParams = url?.searchParams || new URLSearchParams();

      // GET /summary
      if (subPath === '/summary') {
        if (method !== 'GET') throw createHttpError(405, 'Method not allowed.');
        const projectId = requireProjectId(service, searchParams.get('projectId'));
        const result = await service.getSummary(projectId, extractAuth(req));
        sendJson(res, 200, result);
        return true;
      }

      // GET /tags
      if (subPath === '/tags') {
        if (method !== 'GET') throw createHttpError(405, 'Method not allowed.');
        const projectId = requireProjectId(service, searchParams.get('projectId'));
        const result = await service.getTagsContext(projectId, extractAuth(req));
        sendJson(res, 200, result);
        return true;
      }

      // GET /templates & POST /templates
      if (subPath === '/templates') {
        if (method === 'GET') {
          const projectId = requireProjectId(service, searchParams.get('projectId'));
          const pagination = parseOptionalListPagination(searchParams);
          const result = service.listTemplates(projectId, extractAuth(req), pagination);
          sendJson(res, 200, result);
          return true;
        }
        if (method === 'POST') {
          const body = assertPlainJsonBody(await readJsonBody(req, 524_288));
          const projectId = requireProjectId(service, body.projectId ?? searchParams.get('projectId'));
          const result = await service.createTemplate({ ...body, projectId }, extractAuth(req, body));
          sendJson(res, 201, result);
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
        const result = await service.uploadFromPlc(id, { ...body, projectId }, extractAuth(req, body));
        sendJson(res, 201, result);
        return true;
      }

      // GET/PUT/DELETE /templates/:id
      const tplItemMatch = subPath.match(/^\/templates\/([^/]+)$/);
      if (tplItemMatch) {
        const id = safeDecodeParam(tplItemMatch[1]);
        if (method === 'GET') {
          const projectId = requireProjectId(service, searchParams.get('projectId'));
          const result = service.getTemplate(projectId, id, extractAuth(req));
          sendJson(res, 200, result);
          return true;
        }
        if (method === 'PUT') {
          const body = assertPlainJsonBody(await readJsonBody(req, 524_288));
          const projectId = requireProjectId(service, body.projectId ?? searchParams.get('projectId'));
          const result = await service.updateTemplate(id, { ...body, projectId }, extractAuth(req, body));
          sendJson(res, 200, result);
          return true;
        }
        if (method === 'DELETE') {
          const projectId = requireProjectId(service, searchParams.get('projectId'));
          const result = service.deleteTemplate(id, projectId, extractAuth(req));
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
        const result = await service.importRecipeJson({ ...body, projectId }, extractAuth(req, body));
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
            extractAuth(req)
          );
          sendJson(res, 200, result);
          return true;
        }
        if (method === 'POST') {
          const body = assertPlainJsonBody(await readJsonBody(req, 524_288));
          const projectId = requireProjectId(service, body.projectId ?? searchParams.get('projectId'));
          const result = await service.createRecipe({ ...body, projectId }, extractAuth(req, body));
          sendJson(res, 201, result);
          return true;
        }
        throw createHttpError(405, 'Method not allowed.');
      }

      // GET /recipes/:id/export
      const recipeExportMatch = subPath.match(/^\/recipes\/([^/]+)\/export$/);
      if (recipeExportMatch) {
        if (method !== 'GET') throw createHttpError(405, 'Method not allowed.');
        const id = safeDecodeParam(recipeExportMatch[1]);
        const projectId = requireProjectId(service, searchParams.get('projectId'));
        const exported = service.exportRecipeJson(projectId, id, extractAuth(req));
        sendJson(res, 200, exported);
        return true;
      }

      // GET /recipes/:id/preview
      const recipePreviewMatch = subPath.match(/^\/recipes\/([^/]+)\/preview$/);
      if (recipePreviewMatch) {
        if (method !== 'GET') throw createHttpError(405, 'Method not allowed.');
        const id = safeDecodeParam(recipePreviewMatch[1]);
        const projectId = requireProjectId(service, searchParams.get('projectId'));
        const result = await service.previewDownload(projectId, id, extractAuth(req));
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
        const result = await service.cloneRecipe(id, { ...body, projectId }, extractAuth(req, body));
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
        const result = await service.approveRecipe(id, { ...body, projectId }, extractAuth(req, body));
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
        const result = service.archiveRecipe(id, { ...body, projectId }, extractAuth(req, body));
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
        const result = await service.downloadRecipe(id, { ...body, projectId }, extractAuth(req, body));
        sendJson(res, 200, result);
        return true;
      }

      // GET/PUT/DELETE /recipes/:id
      const recipeItemMatch = subPath.match(/^\/recipes\/([^/]+)$/);
      if (recipeItemMatch) {
        const id = safeDecodeParam(recipeItemMatch[1]);
        if (method === 'GET') {
          const projectId = requireProjectId(service, searchParams.get('projectId'));
          const result = service.getRecipe(projectId, id, extractAuth(req));
          sendJson(res, 200, result);
          return true;
        }
        if (method === 'PUT') {
          const body = assertPlainJsonBody(await readJsonBody(req, 524_288));
          const projectId = requireProjectId(service, body.projectId ?? searchParams.get('projectId'));
          const result = await service.updateRecipe(id, { ...body, projectId }, extractAuth(req, body));
          sendJson(res, 200, result);
          return true;
        }
        if (method === 'DELETE') {
          const projectId = requireProjectId(service, searchParams.get('projectId'));
          const result = service.deleteRecipe(id, projectId, extractAuth(req));
          sendJson(res, 200, result);
          return true;
        }
        throw createHttpError(405, 'Method not allowed.');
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
          extractAuth(req)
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
          extractAuth(req)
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
          extractAuth(req)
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
        const result = service.getExecution(projectId, id, extractAuth(req));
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
        };
        sendJson(res, err.status, payload);
        return true;
      }
      throw err;
    }
  };
}
