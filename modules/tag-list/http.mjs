// HTTP routes for the Tag List module under /api/modules/tag-list/*.
// Delegates strictly to service.mjs; zero DB or business logic here.

import {
  createHttpError,
  parsePagination,
  readJsonBody,
  sendJson,
  sendText,
} from '../_core/httpUtils.mjs';

function safeFileSlug(value) {
  const cleaned = String(value || 'project')
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || 'project';
}

function extractFilterParams(searchParams) {
  return {
    q: searchParams.get('q') || '',
    deviceId: searchParams.get('deviceId') || '',
    protocol: searchParams.get('protocol') || '',
    access: searchParams.get('access') || '',
    dataType: searchParams.get('dataType') || '',
    quality: searchParams.get('quality') || '',
    writableOnly: searchParams.get('writableOnly') || '',
    groupLabel: searchParams.get('groupLabel') || '',
    sort: searchParams.get('sort') || 'tag',
    dir: searchParams.get('dir') || 'asc',
  };
}

/**
 * Create the HTTP sub-router for /api/modules/tag-list/*.
 *
 * @param {{
 *   resolveProjectId: (raw?: string | null) => string,
 *   queryTags: (projectId: string, params?: Record<string, any>) => Record<string, any>,
 *   saveNote: (payload: Record<string, any>) => Record<string, any>,
 *   exportCsv: (projectId: string, params?: Record<string, any>) => { csv: string, total: number },
 *   exportJson: (projectId: string, params?: Record<string, any>) => Record<string, any>,
 * }} service
 */
export function createTagListHttpHandler(service) {
  return async function handleHttp(req, res, subPath, url) {
    const method = (req.method || 'GET').toUpperCase();
    const searchParams = url?.searchParams || new URLSearchParams();

    // GET /tags
    if (subPath === '/tags' || subPath === '/') {
      if (method !== 'GET') {
        throw createHttpError(405, 'Method not allowed.');
      }
      const projectId = service.resolveProjectId(searchParams.get('projectId'));
      if (!projectId) {
        throw createHttpError(400, 'projectId query parameter is required.');
      }
      const { page, limit } = parsePagination(searchParams, { defaultLimit: 50, maxLimit: null });
      const filters = extractFilterParams(searchParams);
      const result = service.queryTags(projectId, { ...filters, page, limit });
      sendJson(res, 200, result);
      return true;
    }

    // PUT /notes
    if (subPath === '/notes') {
      if (method !== 'PUT') {
        throw createHttpError(405, 'Method not allowed. Use PUT /notes.');
      }
      const body = await readJsonBody(req, 262_144);
      const projectId = service.resolveProjectId(body?.projectId ?? searchParams.get('projectId'));
      const note = service.saveNote({
        projectId,
        tagName: body?.tagName ?? body?.tag,
        groupLabel: body?.groupLabel,
        description: body?.description,
      });
      sendJson(res, 200, { ok: true, note });
      return true;
    }

    // GET /export.csv
    if (subPath === '/export.csv') {
      if (method !== 'GET') {
        throw createHttpError(405, 'Method not allowed.');
      }
      const projectId = service.resolveProjectId(searchParams.get('projectId'));
      if (!projectId) {
        throw createHttpError(400, 'projectId query parameter is required.');
      }
      const filters = extractFilterParams(searchParams);
      const { csv } = service.exportCsv(projectId, filters);
      const filename = `tag-list-${safeFileSlug(projectId)}.csv`;
      sendText(res, 200, 'text/csv; charset=utf-8', csv, {
        'Content-Disposition': `attachment; filename="${filename}"`,
      });
      return true;
    }

    // GET /export.json
    if (subPath === '/export.json') {
      if (method !== 'GET') {
        throw createHttpError(405, 'Method not allowed.');
      }
      const projectId = service.resolveProjectId(searchParams.get('projectId'));
      if (!projectId) {
        throw createHttpError(400, 'projectId query parameter is required.');
      }
      const filters = extractFilterParams(searchParams);
      const payload = service.exportJson(projectId, filters);
      const filename = `tag-list-${safeFileSlug(projectId)}.json`;
      sendText(res, 200, 'application/json; charset=utf-8', JSON.stringify(payload, null, 2), {
        'Content-Disposition': `attachment; filename="${filename}"`,
      });
      return true;
    }

    return false;
  };
}
