// HTTP route handler for Real-Time Overview module (/api/modules/real-time-overview/*).
// Strictly delegates to service.mjs; zero DB or cross-module access.

import {
  createHttpError,
  parsePagination,
  readJsonBody,
  sendJson,
  sendText,
} from '../_core/httpUtils.mjs';

function resolveProjectId(url, body, ctx) {
  const fromQuery = String(url?.searchParams?.get('projectId') || '').trim();
  const fromBody = body && typeof body === 'object' ? String(body.projectId || '').trim() : '';
  const requested = fromQuery || fromBody;
  if (ctx?.mode === 'standalone' && ctx?.runtimeProjectId) {
    const pinned = String(ctx.runtimeProjectId).trim();
    if (requested && requested !== pinned) {
      throw createHttpError(403, 'Project scope mismatch in standalone runtime.', { code: 'PROJECT_SCOPE_MISMATCH' });
    }
    return pinned;
  }
  const pid = String(requested || ctx?.runtimeProjectId || '').trim();
  if (!pid) {
    throw createHttpError(400, 'projectId is required.');
  }
  return pid;
}

function resolveActor(req, body, fallback = 'operator') {
  const sessionUser = req?.rbacSession?.user?.username || req?.builderSession?.user?.username;
  if (typeof sessionUser === 'string' && sessionUser.trim()) {
    return sessionUser.trim();
  }
  return typeof body?.actor === 'string' && body.actor.trim() ? body.actor.trim().slice(0, 128) : fallback;
}

function assertWriteAuthorized(req) {
  const user = req?.rbacSession?.user || req?.builderSession?.user || null;
  if (!user) return;
  if (user.isAdmin === true || user.is_admin === true || user.is_admin === 1) return;
  const roleLower = String(user.roleName || user.role || '').trim().toLowerCase();
  if (
    roleLower === 'operator' ||
    roleLower === 'engineer' ||
    roleLower === 'admin' ||
    roleLower === 'administrator'
  ) {
    return;
  }
  throw createHttpError(403, 'Operator, Engineer, or Admin role is required for live tag writes.', {
    code: 'INSUFFICIENT_ROLE',
  });
}

function resolveDeviceFilter(req, ctx) {
  const user = req?.rbacSession?.user || null;
  if (!user || user.isAdmin === true || user.is_admin === true || user.is_admin === 1) return null;
  if (ctx?.rbacAdmin && typeof ctx.rbacAdmin.canUserAccessDevice === 'function') {
    return (deviceId) => ctx.rbacAdmin.canUserAccessDevice(user, deviceId) === true;
  }
  return null;
}

function parseBooleanFlag(raw) {
  if (raw === true || raw === 1) return true;
  const s = String(raw || '').trim().toLowerCase();
  return s === '1' || s === 'true' || s === 'yes';
}

/**
 * Create the HTTP dispatcher for /api/modules/real-time-overview/*.
 *
 * @param {any} service
 */
export function createOverviewHttpHandler(service) {
  return async function handleHttp(req, res, subPath, url, ctx) {
    const method = (req.method || 'GET').toUpperCase();
    const cleanPath = subPath && subPath !== '' ? subPath : '/';
    const deviceFilter = resolveDeviceFilter(req, ctx);

    // GET /stream (Server-Sent Events for real-time telemetry push)
    if (cleanPath === '/stream') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const projectId = resolveProjectId(url, null, ctx);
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
            // Non-fatal teardown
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
            // Ignore already-closed socket
          }
        }
      }

      unsubscribe = service.subscribe(projectId, (evt) => {
        if (closed || res.writableEnded || res.destroyed) {
          cleanup(false);
          return;
        }
        const safeEvt = deviceFilter && evt && evt.action === 'PIN_CHANGED'
          ? { projectId: evt.projectId, action: evt.action, tsMs: evt.tsMs }
          : evt;
        try {
          res.write(`event: telemetry-change\ndata: ${JSON.stringify(safeEvt)}\n\n`);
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
        const initialPayload = JSON.stringify({
          projectId,
          tsMs: Date.now(),
        });
        res.write(`event: connected\ndata: ${initialPayload}\n\n`);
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

    if (cleanPath === '/snapshot' || cleanPath === '/') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const projectId = resolveProjectId(url, null, ctx);
      const { page, limit } = parsePagination(url, { defaultLimit: 50, maxLimit: 1000 });
      const params = url.searchParams;
      const result = await service.getSnapshot(projectId, {
        page,
        limit,
        q: params.get('q') || '',
        deviceId: params.get('deviceId') || '',
        protocol: params.get('protocol') || '',
        quality: params.get('quality') || '',
        access: params.get('access') || '',
        alarmFilter: params.get('alarmFilter') || '',
        pinnedOnly: parseBooleanFlag(params.get('pinnedOnly')),
        deviceFilter,
      });
      sendJson(res, 200, result);
      return true;
    }

    if (cleanPath === '/summary') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const projectId = resolveProjectId(url, null, ctx);
      const summary = await service.getSummary(projectId, { deviceFilter });
      sendJson(res, 200, { ok: true, ...summary });
      return true;
    }

    if (cleanPath === '/write') {
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      assertWriteAuthorized(req);
      const body = await readJsonBody(req);
      const projectId = resolveProjectId(url, body, ctx);
      const result = await service.writeTag({
        projectId,
        mappingId: body?.mappingId || body?.tag || '',
        value: body?.value,
        priority: body?.priority !== undefined && body?.priority !== null && body?.priority !== ''
          ? Number(body.priority)
          : undefined,
        actor: resolveActor(req, body),
        deviceFilter,
      });
      sendJson(res, 200, { ok: true, result });
      return true;
    }

    if (cleanPath === '/pin') {
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const body = await readJsonBody(req);
      const projectId = resolveProjectId(url, body, ctx);
      const tagName = String(body?.tagName || body?.tag || '').trim();
      if (!tagName) {
        throw createHttpError(400, 'tagName is required.');
      }
      const pinned = body?.pinned !== false && body?.pinned !== 0 && body?.pinned !== '0' && body?.pinned !== 'false';
      const result = await service.setPin({
        projectId,
        tagName,
        pinned,
        actor: resolveActor(req, body),
      });
      sendJson(res, 200, { ok: true, ...result });
      return true;
    }

    if (cleanPath === '/export.csv') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const projectId = resolveProjectId(url, null, ctx);
      const { filename, csv } = await service.exportCsv(projectId, { deviceFilter });
      sendText(res, 200, 'text/csv; charset=utf-8', csv, {
        'Content-Disposition': `attachment; filename="${filename}"`,
      });
      return true;
    }

    return false;
  };
}
