// HTTP routes for the Scheduler module under /api/modules/scheduler/*.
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

/**
 * Create the HTTP sub-router for /api/modules/scheduler/*.
 *
 * @param {{
 *   resolveProjectId: (raw?: string | null) => string,
 *   getWritableTags: (projectId: string) => Record<string, any>,
 *   listSchedules: (projectId: string) => Record<string, any>,
 *   createSchedule: (payload: Record<string, any>) => Record<string, any>,
 *   updateSchedule: (id: string, payload: Record<string, any>) => Record<string, any>,
 *   deleteSchedule: (id: string, projectId?: string) => Record<string, any>,
 *   runScheduleNow: (id: string, projectId?: string) => Promise<Record<string, any>>,
 *   queryRuns: (params: Record<string, any>) => Record<string, any>,
 *   exportRunsCsv: (params: Record<string, any>) => { csv: string, total: number },
 *   exportRunsHtml: (params: Record<string, any>) => { html: string, total: number },
 * }} service
 */
function resolvePinnedProjectId(service, rawProjectId, ctx) {
  const requested = String(rawProjectId || '').trim();
  const pinned = ctx?.mode === 'standalone' && ctx?.runtimeProjectId ? String(ctx.runtimeProjectId).trim() : '';
  if (pinned) {
    if (requested && requested !== pinned) {
      throw createHttpError(403, 'Project scope mismatch in standalone runtime.', { code: 'PROJECT_SCOPE_MISMATCH' });
    }
    return pinned;
  }
  const resolved = service.resolveProjectId(requested);
  if (!resolved) {
    throw createHttpError(400, 'projectId query parameter is required.');
  }
  return resolved;
}

function resolveDeviceFilter(req, ctx) {
  const user = req?.rbacSession?.user || null;
  if (!user || user.is_admin === true || user.is_admin === 1) return null;
  if (typeof ctx?.rbacAdmin?.canUserAccessDevice === 'function') {
    return (deviceId) => Boolean(ctx.rbacAdmin.canUserAccessDevice(user, deviceId));
  }
  return null;
}

function resolveVerifiedActor(req, fallback = 'engineer') {
  const uname = req?.rbacSession?.user?.username || req?.builderSession?.user?.username;
  if (typeof uname === 'string' && uname.trim()) return uname.trim().slice(0, 120);
  return fallback;
}

function assertOperatorOrHigherIfAuthenticated(req, actionLabel = 'execute schedules') {
  const user = req?.rbacSession?.user || req?.builderSession?.user || null;
  if (!user) return;
  if (user.is_admin === true || user.is_admin === 1) return;
  const roleLower = String(user.roleName || user.role || '').trim().toLowerCase();
  if (roleLower === 'operator' || roleLower === 'engineer' || roleLower === 'admin' || roleLower === 'administrator') return;
  throw createHttpError(403, `Operator, Engineer, or Administrator privileges required to ${actionLabel}.`, {
    code: 'FORBIDDEN',
  });
}

function assertEngineerOrAdminIfAuthenticated(req, actionLabel = 'modify schedules') {
  const user = req?.rbacSession?.user || req?.builderSession?.user || null;
  if (!user) return;
  if (user.is_admin === true || user.is_admin === 1) return;
  const roleLower = String(user.roleName || user.role || '').trim().toLowerCase();
  if (roleLower === 'engineer' || roleLower === 'admin' || roleLower === 'administrator') return;
  throw createHttpError(403, `Engineer or Administrator privileges required to ${actionLabel}.`, {
    code: 'ENGINEER_OR_ADMIN_REQUIRED',
  });
}

export function createSchedulerHttpHandler(service) {
  return async function handleHttp(req, res, subPath, url, ctx = null) {
    const method = (req.method || 'GET').toUpperCase();
    const searchParams = url?.searchParams || new URLSearchParams();
    const deviceFilter = resolveDeviceFilter(req, ctx);

    // GET /writable-tags
    if (subPath === '/writable-tags') {
      if (method !== 'GET') {
        throw createHttpError(405, 'Method not allowed.');
      }
      const projectId = resolvePinnedProjectId(service, searchParams.get('projectId'), ctx);
      const result = service.getWritableTags(projectId, { deviceFilter });
      sendJson(res, 200, result);
      return true;
    }

    // GET /schedules & POST /schedules
    if (subPath === '/schedules' || subPath === '/') {
      if (method === 'GET') {
        const projectId = resolvePinnedProjectId(service, searchParams.get('projectId'), ctx);
        const result = service.listSchedules(projectId, { deviceFilter });
        sendJson(res, 200, result);
        return true;
      }

      if (method === 'POST') {
        assertEngineerOrAdminIfAuthenticated(req, 'create schedules');
        const body = await readJsonBody(req, 262_144);
        const projectId = resolvePinnedProjectId(service, body?.projectId ?? searchParams.get('projectId'), ctx);
        const schedule = service.createSchedule(
          { ...body, projectId },
          { deviceFilter, actor: resolveVerifiedActor(req, 'engineer') }
        );
        sendJson(res, 201, { ok: true, schedule });
        return true;
      }

      throw createHttpError(405, 'Method not allowed.');
    }

    // POST /schedules/:id/run-now
    const runNowMatch = subPath.match(/^\/schedules\/([^/]+)\/run-now$/);
    if (runNowMatch) {
      if (method !== 'POST') {
        throw createHttpError(405, 'Method not allowed. Use POST /schedules/:id/run-now.');
      }
      assertOperatorOrHigherIfAuthenticated(req, 'execute schedules');
      const id = decodeURIComponent(runNowMatch[1]);
      const body = await readJsonBody(req, 65_536);
      const projectId = resolvePinnedProjectId(service, body?.projectId ?? searchParams.get('projectId'), ctx);
      const result = await service.runScheduleNow(id, projectId, {
        deviceFilter,
        actor: resolveVerifiedActor(req, 'operator'),
      });
      sendJson(res, 200, { ok: true, ...result });
      return true;
    }

    // PUT /schedules/:id & DELETE /schedules/:id
    const schedItemMatch = subPath.match(/^\/schedules\/([^/]+)$/);
    if (schedItemMatch) {
      const id = decodeURIComponent(schedItemMatch[1]);

      if (method === 'PUT') {
        assertEngineerOrAdminIfAuthenticated(req, 'update schedules');
        const body = await readJsonBody(req, 262_144);
        const projectId = resolvePinnedProjectId(service, body?.projectId ?? searchParams.get('projectId'), ctx);
        const schedule = service.updateSchedule(
          id,
          { ...body, projectId },
          { deviceFilter, actor: resolveVerifiedActor(req, 'engineer') }
        );
        sendJson(res, 200, { ok: true, schedule });
        return true;
      }

      if (method === 'DELETE') {
        assertEngineerOrAdminIfAuthenticated(req, 'delete schedules');
        const projectId = resolvePinnedProjectId(service, searchParams.get('projectId'), ctx);
        const result = service.deleteSchedule(id, projectId, {
          deviceFilter,
          actor: resolveVerifiedActor(req, 'engineer'),
        });
        sendJson(res, 200, { ok: true, ...result });
        return true;
      }

      throw createHttpError(405, 'Method not allowed.');
    }

    // GET /runs/export.csv
    if (subPath === '/runs/export.csv') {
      if (method !== 'GET') {
        throw createHttpError(405, 'Method not allowed.');
      }
      const projectId = resolvePinnedProjectId(service, searchParams.get('projectId'), ctx);
      const { csv } = service.exportRunsCsv({
        projectId,
        scheduleId: searchParams.get('scheduleId') || '',
        status: searchParams.get('status') || '',
        deviceFilter,
      });
      const filename = `scheduler-report-${safeFileSlug(projectId)}.csv`;
      sendText(res, 200, 'text/csv; charset=utf-8', csv, {
        'Content-Disposition': `attachment; filename="${filename}"`,
      });
      return true;
    }

    // GET /runs/export.html
    if (subPath === '/runs/export.html') {
      if (method !== 'GET') {
        throw createHttpError(405, 'Method not allowed.');
      }
      const projectId = resolvePinnedProjectId(service, searchParams.get('projectId'), ctx);
      const { html } = service.exportRunsHtml({
        projectId,
        scheduleId: searchParams.get('scheduleId') || '',
        status: searchParams.get('status') || '',
        deviceFilter,
      });
      sendText(res, 200, 'text/html; charset=utf-8', html, {
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
      });
      return true;
    }

    // GET /runs
    if (subPath === '/runs') {
      if (method !== 'GET') {
        throw createHttpError(405, 'Method not allowed.');
      }
      const projectId = resolvePinnedProjectId(service, searchParams.get('projectId'), ctx);
      const { page, limit } = parsePagination(searchParams, { defaultLimit: 50, maxLimit: 500 });
      const result = service.queryRuns({
        projectId,
        scheduleId: searchParams.get('scheduleId') || '',
        status: searchParams.get('status') || '',
        page,
        limit,
        deviceFilter,
      });
      sendJson(res, 200, result);
      return true;
    }

    return false;
  };
}
