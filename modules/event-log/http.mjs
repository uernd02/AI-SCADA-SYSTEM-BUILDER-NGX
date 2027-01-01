// HTTP route handler for MERGE AI SCADA Event Log module (/api/modules/event-log/*).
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
 * Create HTTP handler for Event Log module.
 *
 * @param {{ service: any, runtimeProjectId?: string | null }} deps
 */
export function createEventLogHttpHandler({ service, runtimeProjectId = null }) {
  return async function handleHttp(req, res, subPath, url) {
    const method = (req.method || 'GET').toUpperCase();
    const cleanPath = (subPath || '/').replace(/\/+$/, '') || '/';

    // GET /events?projectId=...&category=&severity=&q=&from=&to=&page=1&limit=50
    // POST /events (append manual operator shift/logbook entry)
    if (cleanPath === '/events' || cleanPath === '/') {
      if (method === 'GET') {
        const projectId = resolveProjectId(url, null, runtimeProjectId);
        const pagination = parsePagination(url, { defaultLimit: 50, maxLimit: 500 });
        const result = service.listEvents({
          projectId,
          category: url.searchParams.get('category'),
          severity: url.searchParams.get('severity'),
          q: url.searchParams.get('q'),
          fromMs: url.searchParams.get('from') ?? url.searchParams.get('fromMs'),
          toMs: url.searchParams.get('to') ?? url.searchParams.get('toMs'),
          ...pagination,
        });
        sendJson(res, 200, { ok: true, ...result });
        return true;
      }

      if (method === 'POST') {
        const body = await readJsonBody(req);
        const projectId = resolveProjectId(url, body, runtimeProjectId);
        const created = service.appendManualEvent({
          ...body,
          projectId,
        });
        sendJson(res, 201, { ok: true, event: created });
        return true;
      }

      sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
      return true;
    }

    // GET /summary?projectId=...
    if (cleanPath === '/summary') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const projectId = resolveProjectId(url, null, runtimeProjectId);
      const summary = service.getSummary(projectId);
      sendJson(res, 200, { ok: true, ...summary });
      return true;
    }

    // GET /export?projectId=...&format=csv|html|json&category=&severity=&q=&from=&to=&tz=
    if (cleanPath === '/export') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const projectId = resolveProjectId(url, null, runtimeProjectId);
      const result = await service.exportEventReport({
        projectId,
        format: url.searchParams.get('format') || 'csv',
        category: url.searchParams.get('category'),
        severity: url.searchParams.get('severity'),
        q: url.searchParams.get('q'),
        fromMs: url.searchParams.get('from') ?? url.searchParams.get('fromMs'),
        toMs: url.searchParams.get('to') ?? url.searchParams.get('toMs'),
        timezone: url.searchParams.get('tz') ?? url.searchParams.get('timezone'),
      });

      const forceDownload = url.searchParams.get('download') === '1';
      const disposition = result.format === 'html' && !forceDownload
        ? `inline; filename="${result.filename}"`
        : `attachment; filename="${result.filename}"`;

      sendText(res, 200, result.contentType, result.body, {
        'Content-Disposition': disposition,
      });
      return true;
    }

    return false;
  };
}
