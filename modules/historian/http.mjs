// HTTP route adapter for the Historian feature module (/api/modules/historian/*).
// Strictly delegates business logic to service.mjs; zero DB or domain rules here.

import {
  createHttpError,
  parsePagination,
  readJsonBody,
  sendJson,
} from '../_core/httpUtils.mjs';
import { parseListParam } from './filterDomain.js';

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

function readMultiParam(params, ...keys) {
  const out = [];
  for (const key of keys) {
    const vals = params.getAll(key);
    for (const v of vals) {
      if (v !== null && v !== undefined && String(v).trim() !== '') {
        out.push(v);
      }
    }
  }
  return parseListParam(out);
}

function assertDevicesAllowed(deviceIds, deviceFilter) {
  if (typeof deviceFilter !== 'function') return;
  for (const rawId of deviceIds || []) {
    const id = String(rawId || '').trim();
    if (id && !deviceFilter(id)) {
      throw createHttpError(403, `Access denied: device "${id}" is not assigned to your account.`, {
        code: 'DEVICE_FORBIDDEN',
      });
    }
  }
}

function extractSampleFilterParams(params) {
  return {
    deviceIds: readMultiParam(params, 'deviceIds', 'devices', 'deviceId'),
    tags: readMultiParam(params, 'tags', 'tagNames', 'tag'),
    quality: params.get('quality') || '',
    search: params.get('search') ?? params.get('q') ?? '',
    from: params.get('fromMs') ?? params.get('from'),
    to: params.get('toMs') ?? params.get('to'),
  };
}

/**
 * Create the HTTP request handler for /api/modules/historian/*.
 *
 * @param {ReturnType<import('./service.mjs').createHistorianService>} service
 */
export function createHistorianHttpHandler(service) {
  return async function handleHttp(req, res, subPath, url, ctx = {}) {
    const method = (req.method || 'GET').toUpperCase();
    const cleanPath = (subPath || '/').replace(/\/+$/, '') || '/';

    const deviceFilter = resolveDeviceFilter(req, ctx);

    // GET /stream?projectId=... (Server-Sent Events for real-time Historian updates)
    if (cleanPath === '/stream') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const projectId = resolveProjectId(url, null, ctx);
      const stats = service.getStats(projectId, { deviceFilter });
      if (req.destroyed || res.writableEnded || res.destroyed) {
        return true;
      }

      let closed = false;
      let keepaliveTimer = null;
      let unsubscribe = null;

      const onClose = () => {
        cleanup(false);
      };

      function cleanup(endResponse = false) {
        if (closed) return;
        closed = true;
        if (keepaliveTimer) {
          clearInterval(keepaliveTimer);
          keepaliveTimer = null;
        }
        if (typeof unsubscribe === 'function') {
          try {
            unsubscribe();
          } catch {
            // Non-fatal teardown.
          }
          unsubscribe = null;
        }
        req.off?.('close', onClose);
        res.off?.('close', onClose);
        res.off?.('error', onClose);
        if (endResponse && !res.writableEnded && !res.destroyed) {
          try {
            res.end();
          } catch {
            // Ignore already-closed socket.
          }
        }
      }

      unsubscribe = service.subscribe(projectId, (evt) => {
        if (closed || res.writableEnded || res.destroyed) {
          cleanup(false);
          return;
        }
        try {
          res.write(`event: historian-change\ndata: ${JSON.stringify(evt)}\n\n`);
        } catch {
          cleanup(false);
          return;
        }
        if (evt && evt.action === 'SHUTDOWN') {
          cleanup(true);
        }
      });

      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      req.socket?.setTimeout?.(0);
      res.flushHeaders?.();

      req.on('close', onClose);
      res.on('close', onClose);
      res.on('error', onClose);

      try {
        res.write(
          `event: connected\ndata: ${JSON.stringify({ projectId, stats, tsMs: Date.now() })}\n\n`
        );
      } catch {
        cleanup(false);
        return true;
      }

      keepaliveTimer = setInterval(() => {
        if (closed || res.writableEnded || res.destroyed) {
          cleanup(false);
          return;
        }
        try {
          res.write(': keepalive\n\n');
        } catch {
          cleanup(false);
        }
      }, 20_000);
      keepaliveTimer.unref?.();

      return true;
    }

    // GET /stats?projectId=...
    if (cleanPath === '/stats') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const projectId = resolveProjectId(url, null, ctx);
      const stats = service.getStats(projectId, { deviceFilter });
      sendJson(res, 200, { ok: true, ...stats });
      return true;
    }

    // GET /tags?projectId=... (active project's exact registered tags & devices)
    if (cleanPath === '/tags') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const projectId = resolveProjectId(url, null, ctx);
      const catalog = service.getProjectCatalog(projectId, { deviceFilter });
      sendJson(res, 200, { ok: true, projectId, ...catalog });
      return true;
    }

    // GET /config?projectId=... | PUT /config
    if (cleanPath === '/config') {
      if (method === 'GET') {
        const projectId = resolveProjectId(url, null, ctx);
        const config = service.getConfig(projectId);
        sendJson(res, 200, { ok: true, config });
        return true;
      }
      if (method === 'PUT' || method === 'POST') {
        const activeUser = req?.rbacSession?.user || req?.builderSession?.user || null;
        if (activeUser) {
          const roleLower = String(activeUser.roleName || activeUser.role || '').trim().toLowerCase();
          const isEngOrAdmin = Boolean(activeUser.is_admin) || roleLower === 'engineer' || roleLower === 'admin' || roleLower === 'administrator';
          if (!isEngOrAdmin) {
            throw createHttpError(403, 'Engineer or Administrator privileges required to modify Historian configuration.', {
              code: 'ENGINEER_OR_ADMIN_REQUIRED',
            });
          }
        }
        const body = await readJsonBody(req);
        const projectId = resolveProjectId(url, body, ctx);
        const updated = service.updateConfig(projectId, body, {
          actor: resolveActor(req, 'engineer'),
        });
        sendJson(res, 200, { ok: true, config: updated });
        return true;
      }
      sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
      return true;
    }

    // GET /samples?projectId=...&deviceIds=...&tags=...&quality=&search=&from=&to=&page=1&limit=100
    if (cleanPath === '/samples') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const projectId = resolveProjectId(url, null, ctx);
      const filterParams = extractSampleFilterParams(url.searchParams);
      assertDevicesAllowed(filterParams.deviceIds, deviceFilter);
      const { page, limit } = parsePagination(url, { defaultLimit: 100, maxLimit: 5000 });
      const result = service.querySamples({
        projectId,
        ...filterParams,
        page,
        limit,
        deviceFilter,
      });
      sendJson(res, 200, { ok: true, projectId, ...result });
      return true;
    }

    // GET /rollups?projectId=...&tag=&from=&to=&limit=500
    if (cleanPath === '/rollups') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const projectId = resolveProjectId(url, null, ctx);
      const { limit } = parsePagination(url, { defaultLimit: 500, maxLimit: 50000 });
      const items = service.queryRollups({
        projectId,
        tag: url.searchParams.get('tag') || '',
        from: url.searchParams.get('from'),
        to: url.searchParams.get('to'),
        limit,
        deviceFilter,
      });
      sendJson(res, 200, { ok: true, projectId, count: items.length, items });
      return true;
    }

    // POST /prune ({ projectId, retentionDays })
    if (cleanPath === '/prune') {
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const activeUser = req?.rbacSession?.user || req?.builderSession?.user || null;
      if (activeUser && !activeUser.is_admin) {
        throw createHttpError(403, 'Administrator privileges required to prune Historian telemetry records.', {
          code: 'ADMIN_REQUIRED',
        });
      }
      const body = await readJsonBody(req);
      const projectId = resolveProjectId(url, body, ctx);
      const result = service.prune(projectId, {
        retentionDays: body?.retentionDays,
        actor: resolveActor(req, 'admin'),
      });
      sendJson(res, 200, { ok: true, ...result });
      return true;
    }

    // GET /export?projectId=...&format=csv|xlsx|pdf&title=...&deviceIds=...&tags=...
    if (cleanPath === '/export') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const projectId = resolveProjectId(url, null, ctx);
      const filterParams = extractSampleFilterParams(url.searchParams);
      assertDevicesAllowed(filterParams.deviceIds, deviceFilter);
      await service.exportReport(res, {
        projectId,
        format: url.searchParams.get('format') || 'csv',
        title: url.searchParams.get('title') || url.searchParams.get('filename') || '',
        ...filterParams,
        deviceFilter,
      });
      return true;
    }

    // GET /export.csv?projectId=...
    if (cleanPath === '/export.csv') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const projectId = resolveProjectId(url, null, ctx);
      const filterParams = extractSampleFilterParams(url.searchParams);
      assertDevicesAllowed(filterParams.deviceIds, deviceFilter);
      await service.exportReport(res, {
        projectId,
        format: 'csv',
        title: url.searchParams.get('title') || url.searchParams.get('filename') || '',
        ...filterParams,
        deviceFilter,
      });
      return true;
    }

    // GET /export.xlsx?projectId=...
    if (cleanPath === '/export.xlsx') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const projectId = resolveProjectId(url, null, ctx);
      const filterParams = extractSampleFilterParams(url.searchParams);
      assertDevicesAllowed(filterParams.deviceIds, deviceFilter);
      await service.exportReport(res, {
        projectId,
        format: 'xlsx',
        title: url.searchParams.get('title') || url.searchParams.get('filename') || '',
        ...filterParams,
        deviceFilter,
      });
      return true;
    }

    // GET /export.pdf?projectId=...
    if (cleanPath === '/export.pdf') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const projectId = resolveProjectId(url, null, ctx);
      const filterParams = extractSampleFilterParams(url.searchParams);
      assertDevicesAllowed(filterParams.deviceIds, deviceFilter);
      await service.exportReport(res, {
        projectId,
        format: 'pdf',
        title: url.searchParams.get('title') || url.searchParams.get('filename') || '',
        ...filterParams,
        deviceFilter,
      });
      return true;
    }

    // GET /export.json?projectId=... (kept for API backward compatibility)
    if (cleanPath === '/export.json') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const projectId = resolveProjectId(url, null, ctx);
      const filterParams = extractSampleFilterParams(url.searchParams);
      assertDevicesAllowed(filterParams.deviceIds, deviceFilter);
      await service.streamJsonExport(res, {
        projectId,
        title: url.searchParams.get('title') || url.searchParams.get('filename') || '',
        ...filterParams,
        deviceFilter,
      });
      return true;
    }

    return false;
  };
}
