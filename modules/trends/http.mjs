// HTTP route adapter for the Trends feature module (/api/modules/trends/*).
// Strictly delegates business logic to service.mjs; zero DB or domain rules here.

import {
  createHttpError,
  readJsonBody,
  sendJson,
  sendText,
} from '../_core/httpUtils.mjs';

function resolveProjectId(url, body, ctx) {
  const fromQuery = url?.searchParams?.get('projectId');
  const fromBody = typeof body?.projectId === 'string' ? body.projectId : '';
  const requested = String(fromQuery || fromBody || '').trim();

  if (ctx?.mode === 'standalone' && ctx?.runtimeProjectId) {
    const pinned = String(ctx.runtimeProjectId).trim();
    const alias = typeof ctx?.runtimeProjectIdAlias === 'string' ? ctx.runtimeProjectIdAlias.trim() : '';
    if (requested && requested !== pinned && (!alias || requested !== alias)) {
      throw createHttpError(403, 'Project scope mismatch in standalone runtime.', { code: 'PROJECT_SCOPE_MISMATCH' });
    }
    return pinned;
  }

  if (requested) return requested;
  if (ctx?.runtimeProjectId) return String(ctx.runtimeProjectId);
  throw createHttpError(400, 'projectId query or body parameter is required.', { code: 'MISSING_PROJECT_ID' });
}

function resolveActor(req, fallback = 'operator') {
  const sessionUser = req?.rbacSession?.user?.username || req?.builderSession?.user?.username;
  if (typeof sessionUser === 'string' && sessionUser.trim()) {
    return sessionUser.trim();
  }
  const hdr = req?.headers?.['x-ngx-actor'];
  if (typeof hdr === 'string' && hdr.trim()) {
    return hdr.trim().slice(0, 80);
  }
  return fallback;
}

function resolveDeviceFilter(req, ctx) {
  const user = req?.rbacSession?.user;
  if (!user || user.is_admin === true) return null;
  if (typeof ctx?.rbacAdmin?.canUserAccessDevice !== 'function') return null;
  return (deviceId) => {
    const id = String(deviceId || '').trim();
    if (!id) return true;
    return Boolean(ctx.rbacAdmin.canUserAccessDevice(user, id));
  };
}

function assertDeviceAllowed(deviceId, deviceFilter) {
  const id = String(deviceId || '').trim();
  if (id && typeof deviceFilter === 'function' && !deviceFilter(id)) {
    throw createHttpError(403, `Access denied: device "${id}" is not assigned to your account.`, {
      code: 'DEVICE_FORBIDDEN',
    });
  }
}

/**
 * Create the HTTP request handler for /api/modules/trends/*.
 *
 * @param {ReturnType<import('./service.mjs').createTrendsService>} service
 */
export function createTrendsHttpHandler(service) {
  return async function handleHttp(req, res, subPath, url, ctx = {}) {
    const method = (req.method || 'GET').toUpperCase();
    const cleanPath = (subPath || '/').replace(/\/+$/, '') || '/';
    const deviceFilter = resolveDeviceFilter(req, ctx);

    // GET /tags?projectId=...&deviceId=...
    if (cleanPath === '/tags') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const projectId = resolveProjectId(url, null, ctx);
      const deviceId = url.searchParams.get('deviceId') || '';
      assertDeviceAllowed(deviceId, deviceFilter);
      const data = service.getAvailableTags(projectId, { deviceId, deviceFilter });
      sendJson(res, 200, { ok: true, projectId, ...data });
      return true;
    }

    // GET /series?projectId=...&tags=tag1,tag2,...&mode=single|multi&deviceId=&range=1h&from=&to=&maxPoints=1000
    if (cleanPath === '/series') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const projectId = resolveProjectId(url, null, ctx);
      const deviceId = url.searchParams.get('deviceId') || '';
      assertDeviceAllowed(deviceId, deviceFilter);
      const tagsParam = url.searchParams.get('tags') || '';
      const mode = url.searchParams.get('mode') || 'multi';
      const range = url.searchParams.get('range') || '1h';
      const from = url.searchParams.get('from');
      const to = url.searchParams.get('to');
      const rawMaxPoints = Number(url.searchParams.get('maxPoints'));
      const maxPoints = Number.isFinite(rawMaxPoints) && rawMaxPoints >= 50
        ? Math.min(Math.floor(rawMaxPoints), 10_000)
        : 1000;
      const includeAlarms = url.searchParams.get('alarms') !== '0';
      const includeAlarmBands = url.searchParams.get('alarmBands') !== '0';

      const data = service.getSeries({
        projectId,
        tags: tagsParam,
        deviceId,
        mode,
        range,
        from,
        to,
        maxPoints,
        includeAlarms,
        includeAlarmBands,
        deviceFilter,
      });
      sendJson(res, 200, { ok: true, ...data });
      return true;
    }

    // GET /export.csv?projectId=...&tags=...&mode=single|multi&deviceId=&range=1h&from=&to=
    if (cleanPath === '/export.csv') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const projectId = resolveProjectId(url, null, ctx);
      const deviceId = url.searchParams.get('deviceId') || '';
      assertDeviceAllowed(deviceId, deviceFilter);
      const { filename, csv } = service.exportSeriesCsv({
        projectId,
        tags: url.searchParams.get('tags') || '',
        deviceId,
        mode: url.searchParams.get('mode') || 'multi',
        range: url.searchParams.get('range') || '1h',
        from: url.searchParams.get('from'),
        to: url.searchParams.get('to'),
        maxPoints: Number(url.searchParams.get('maxPoints')) || 10_000,
        deviceFilter,
      });
      sendText(res, 200, 'text/csv; charset=utf-8', csv, {
        'Content-Disposition': `attachment; filename="${filename}"`,
      });
      return true;
    }

    // GET /views?projectId=...&mode=single|multi | POST /views
    if (cleanPath === '/views') {
      if (method === 'GET') {
        const projectId = resolveProjectId(url, null, ctx);
        const mode = url.searchParams.get('mode') || '';
        const views = service.listViews(projectId, { mode, deviceFilter });
        sendJson(res, 200, { ok: true, projectId, views });
        return true;
      }
      if (method === 'POST') {
        const activeUser = req?.rbacSession?.user || req?.builderSession?.user || null;
        if (activeUser) {
          const roleLower = String(activeUser.roleName || activeUser.role || '').trim().toLowerCase();
          const isAllowed = Boolean(activeUser.is_admin) || roleLower === 'operator' || roleLower === 'engineer' || roleLower === 'admin' || roleLower === 'administrator';
          if (!isAllowed) {
            throw createHttpError(403, 'Operator, Engineer, or Administrator privileges required to save trend views.', {
              code: 'OPERATOR_OR_ABOVE_REQUIRED',
            });
          }
        }
        const body = await readJsonBody(req);
        const projectId = resolveProjectId(url, body, ctx);
        const view = service.saveView(projectId, body, {
          actor: resolveActor(req, 'operator'),
          deviceFilter,
        });
        sendJson(res, 201, { ok: true, view });
        return true;
      }
      sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
      return true;
    }

    // DELETE /views/:viewId?projectId=...
    const viewIdMatch = cleanPath.match(/^\/views\/([^/]+)$/);
    if (viewIdMatch) {
      if (method !== 'DELETE') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const activeUser = req?.rbacSession?.user || req?.builderSession?.user || null;
      if (activeUser) {
        const roleLower = String(activeUser.roleName || activeUser.role || '').trim().toLowerCase();
        const isEngOrAdmin = Boolean(activeUser.is_admin) || roleLower === 'engineer' || roleLower === 'admin' || roleLower === 'administrator';
        if (!isEngOrAdmin) {
          throw createHttpError(403, 'Engineer or Administrator privileges required to delete saved trend views.', {
            code: 'ENGINEER_OR_ADMIN_REQUIRED',
          });
        }
      }
      const viewId = decodeURIComponent(viewIdMatch[1]);
      const projectId = resolveProjectId(url, null, ctx);
      const deleted = service.deleteView(projectId, viewId, {
        actor: resolveActor(req, 'engineer'),
      });
      if (!deleted) {
        sendJson(res, 404, { ok: false, error: `Trend view "${viewId}" not found.` });
        return true;
      }
      sendJson(res, 200, { ok: true, deleted: true, viewId });
      return true;
    }

    return false;
  };
}
