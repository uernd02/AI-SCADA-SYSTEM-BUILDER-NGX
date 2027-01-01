// HTTP route handler for MERGE AI SCADA Reports module (/api/modules/reports/*).
// Strictly delegates business logic to service.mjs.

import {
  createHttpError,
  parsePagination,
  readJsonBody,
  sendJson,
  sendText,
} from '../_core/httpUtils.mjs';

function resolveProjectId(url, body, runtimeProjectId) {
  const fromQuery = url?.searchParams?.get('projectId');
  const fromBody = body && typeof body === 'object' ? body.projectId : null;
  const pid = String(fromQuery || fromBody || runtimeProjectId || '').trim();
  if (!pid) {
    throw createHttpError(400, 'projectId query parameter is required.');
  }
  return pid;
}

/**
 * Create HTTP handler for Reports module.
 *
 * @param {{ service: any, runtimeProjectId?: string | null }} deps
 */
export function createReportsHttpHandler({ service, runtimeProjectId = null }) {
  return async function handleHttp(req, res, subPath, url) {
    const method = (req.method || 'GET').toUpperCase();
    const cleanPath = (subPath || '/').replace(/\/+$/, '') || '/';

    // GET /overview?projectId=...&from=&to=&tz=&tags=
    if (cleanPath === '/overview' || cleanPath === '/') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const projectId = resolveProjectId(url, null, runtimeProjectId);
      const overview = await service.getOverview({
        projectId,
        fromMs: url.searchParams.get('from') ?? url.searchParams.get('fromMs'),
        toMs: url.searchParams.get('to') ?? url.searchParams.get('toMs'),
        timezone: url.searchParams.get('tz') ?? url.searchParams.get('timezone'),
        tags: url.searchParams.get('tags'),
      });
      sendJson(res, 200, { ok: true, ...overview });
      return true;
    }

    // GET /download?projectId=...&format=xlsx|csv|html|json&from=&to=&tz=Asia/Dhaka&title=&tags=
    if (cleanPath === '/download') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const projectId = resolveProjectId(url, null, runtimeProjectId);
      const format = url.searchParams.get('format') || 'xlsx';
      const result = await service.generateReport({
        projectId,
        title: url.searchParams.get('title') || '',
        fromMs: url.searchParams.get('from') ?? url.searchParams.get('fromMs'),
        toMs: url.searchParams.get('to') ?? url.searchParams.get('toMs'),
        timezone: url.searchParams.get('tz') ?? url.searchParams.get('timezone'),
        format,
        tags: url.searchParams.get('tags'),
        scheduleId: url.searchParams.get('scheduleId') || null,
        actor: url.searchParams.get('actor') || 'operator',
      });

      const forceDownload = url.searchParams.get('download') === '1';
      const disposition = result.format === 'html' && !forceDownload
        ? `inline; filename="${result.filename}"`
        : `attachment; filename="${result.filename}"`;

      sendText(res, 200, result.contentType, result.body, {
        'Content-Disposition': disposition,
        'X-Report-Run-Id': result.run.id,
      });
      return true;
    }

    // GET /runs?projectId=...&page=1&limit=50
    if (cleanPath === '/runs') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const projectId = resolveProjectId(url, null, runtimeProjectId);
      const pagination = parsePagination(url, { defaultLimit: 50, maxLimit: 500 });
      const data = service.listRuns(projectId, pagination);
      sendJson(res, 200, { ok: true, ...data });
      return true;
    }

    // GET /schedules?projectId=...  |  POST /schedules
    if (cleanPath === '/schedules') {
      if (method === 'GET') {
        const projectId = resolveProjectId(url, null, runtimeProjectId);
        const items = service.listSchedules(projectId);
        sendJson(res, 200, { ok: true, projectId, items });
        return true;
      }
      if (method === 'POST') {
        const body = await readJsonBody(req);
        const projectId = resolveProjectId(url, body, runtimeProjectId);
        const saved = service.saveSchedule({
          ...body,
          projectId,
        });
        sendJson(res, 200, { ok: true, schedule: saved });
        return true;
      }
      sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
      return true;
    }

    // DELETE /schedules/:scheduleId?projectId=...
    const schedMatch = cleanPath.match(/^\/schedules\/([^/]+)$/);
    if (schedMatch) {
      if (method !== 'DELETE') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const scheduleId = decodeURIComponent(schedMatch[1]);
      const projectId = resolveProjectId(url, null, runtimeProjectId);
      const deleted = service.deleteSchedule(projectId, scheduleId);
      if (!deleted) {
        sendJson(res, 404, { ok: false, error: `Report schedule "${scheduleId}" not found.` });
        return true;
      }
      sendJson(res, 200, { ok: true, deleted: true, scheduleId });
      return true;
    }

    return false;
  };
}
