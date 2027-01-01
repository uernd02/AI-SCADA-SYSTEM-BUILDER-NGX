// HTTP route handler for ISA-18.2 Alarms module (/api/modules/alarms/*).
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
  return typeof body?.actor === 'string' && body.actor.trim() ? body.actor.trim() : fallback;
}

function resolveDeviceFilter(req, ctx) {
  const user = req?.rbacSession?.user || null;
  if (!user || user.is_admin === true || user.is_admin === 1) return null;
  if (typeof ctx?.rbacAdmin?.canUserAccessDevice === 'function') {
    return (deviceId) => Boolean(ctx.rbacAdmin.canUserAccessDevice(user, deviceId));
  }
  return null;
}

function assertOperatorOrHigherForAlarmAction(req, actionLabel = 'acknowledge or shelve alarms') {
  const user = req?.rbacSession?.user || req?.builderSession?.user || null;
  if (!user) return;
  if (user.is_admin === true || user.is_admin === 1) return;
  const roleLower = String(user.roleName || user.role || '').trim().toLowerCase();
  if (roleLower === 'operator' || roleLower === 'engineer' || roleLower === 'admin' || roleLower === 'administrator') return;
  throw createHttpError(403, `Operator, Engineer, or Administrator privileges required to ${actionLabel}.`, {
    code: 'FORBIDDEN',
  });
}

function assertEngineerOrAdminForAlarmRules(req) {
  const user = req?.rbacSession?.user || req?.builderSession?.user || null;
  if (!user) return;
  if (user.is_admin === true || user.is_admin === 1) return;
  const roleLower = String(user.roleName || user.role || '').trim().toLowerCase();
  if (roleLower === 'engineer' || roleLower === 'admin' || roleLower === 'administrator') return;
  throw createHttpError(403, 'Engineer or Administrator privileges required to modify alarm rules.', {
    code: 'ENGINEER_OR_ADMIN_REQUIRED',
  });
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
  return out;
}

function extractEventFilterParams(params, defaultState = 'active') {
  return {
    state: params.get('state') || defaultState,
    severity: params.get('priority') || params.get('severity') || '',
    alarmType: params.get('alarmType') || '',
    alarmClass: params.get('alarmClass') || '',
    q: params.get('q') || '',
    deviceIds: readMultiParam(params, 'deviceIds', 'devices', 'deviceId'),
    tags: readMultiParam(params, 'tags', 'tagNames', 'tag'),
    fromMs: params.get('fromMs') ?? params.get('from') ?? '',
    toMs: params.get('toMs') ?? params.get('to') ?? '',
  };
}

/**
 * Create the HTTP dispatcher for /api/modules/alarms/*.
 *
 * @param {any} service
 */
export function createAlarmsHttpHandler(service) {
  return async function handleHttp(req, res, subPath, url, ctx) {
    const method = (req.method || 'GET').toUpperCase();
    const cleanPath = subPath && subPath !== '' ? subPath : '/';
    const deviceFilter = resolveDeviceFilter(req, ctx);

    // GET /stream (Server-Sent Events for real-time alarm push)
    if (cleanPath === '/stream') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const projectId = resolveProjectId(url, null, ctx);
      const summary = await service.getSummary(projectId, { deviceFilter });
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
        try {
          res.write(`event: alarm-change\ndata: ${JSON.stringify(evt)}\n\n`);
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
          summary,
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

    // GET /summary
    if (cleanPath === '/summary' || cleanPath === '/') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const projectId = resolveProjectId(url, null, ctx);
      const summary = await service.getSummary(projectId, { deviceFilter });
      sendJson(res, 200, { ok: true, ...summary });
      return true;
    }

    // GET /tags
    if (cleanPath === '/tags') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const projectId = resolveProjectId(url, null, ctx);
      const result = await service.listProjectTags(projectId, { deviceFilter });
      sendJson(res, 200, { ok: true, ...result });
      return true;
    }

    // GET /report-templates & POST /report-templates
    if (cleanPath === '/report-templates') {
      if (method === 'GET') {
        const projectId = resolveProjectId(url, null, ctx);
        const result = service.listReportTemplates(projectId);
        sendJson(res, 200, { ok: true, ...result });
        return true;
      }

      if (method === 'POST') {
        assertOperatorOrHigherForAlarmAction(req, 'save alarm report templates');
        const body = await readJsonBody(req);
        const projectId = resolveProjectId(url, body, ctx);
        const result = service.saveReportTemplate(projectId, body, {
          actor: resolveActor(req, body),
        });
        sendJson(res, 201, { ok: true, ...result });
        return true;
      }

      sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
      return true;
    }

    // DELETE /report-templates/:templateId
    const tplMatch = cleanPath.match(/^\/report-templates\/([^/]+)$/);
    if (tplMatch) {
      if (method !== 'DELETE') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      assertOperatorOrHigherForAlarmAction(req, 'delete alarm report templates');
      const templateId = decodeURIComponent(tplMatch[1]);
      const projectId = resolveProjectId(url, null, ctx);
      const result = service.deleteReportTemplate(projectId, templateId, {
        actor: resolveActor(req, { actor: url.searchParams.get('actor') || '' }),
      });
      sendJson(res, 200, { ok: true, ...result });
      return true;
    }

    // GET & POST /events/export (CSV, XLSX, PDF — supports Auto and Manual dynamic columns)
    if (cleanPath === '/events/export') {
      if (method === 'GET') {
        const projectId = resolveProjectId(url, null, ctx);
        const params = url.searchParams;
        const { filename, mimeType, buffer } = await service.exportReport(projectId, {
          format: params.get('format') || 'csv',
          title: params.get('title') || '',
          reportMode: params.get('reportMode') || 'auto',
          columns: params.get('columns') || null,
          templateId: params.get('templateId') || '',
          ...extractEventFilterParams(params, 'history'),
          deviceFilter,
        });
        sendText(res, 200, mimeType, buffer, {
          'Content-Disposition': `attachment; filename="${filename}"`,
        });
        return true;
      }

      if (method === 'POST') {
        const body = await readJsonBody(req);
        const projectId = resolveProjectId(url, body, ctx);
        const { filename, mimeType, buffer } = await service.exportReport(projectId, {
          format: body?.format || 'csv',
          title: body?.title || '',
          reportMode: body?.reportMode || 'auto',
          columns: body?.columns ?? null,
          templateId: body?.templateId || '',
          state: body?.state || 'history',
          severity: body?.priority || body?.severity || '',
          alarmType: body?.alarmType || '',
          alarmClass: body?.alarmClass || '',
          q: body?.q || '',
          deviceIds: Array.isArray(body?.deviceIds) ? body.deviceIds : (body?.deviceIds || ''),
          tags: Array.isArray(body?.tags) ? body.tags : (body?.tags || ''),
          fromMs: body?.fromMs ?? '',
          toMs: body?.toMs ?? '',
          deviceFilter,
        });
        sendText(res, 200, mimeType, buffer, {
          'Content-Disposition': `attachment; filename="${filename}"`,
        });
        return true;
      }

      sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
      return true;
    }

    // GET /events/export.csv
    if (cleanPath === '/events/export.csv') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const projectId = resolveProjectId(url, null, ctx);
      const params = url.searchParams;
      const { filename, csv } = await service.exportEventsCsv(projectId, {
        title: params.get('title') || '',
        ...extractEventFilterParams(params, 'history'),
        deviceFilter,
      });
      sendText(res, 200, 'text/csv; charset=utf-8', csv, {
        'Content-Disposition': `attachment; filename="${filename}"`,
      });
      return true;
    }

    // GET /events
    if (cleanPath === '/events') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      const projectId = resolveProjectId(url, null, ctx);
      const params = url.searchParams;
      const { page, limit } = parsePagination(url, { defaultLimit: 50, maxLimit: 1000 });
      const data = await service.listEvents(projectId, {
        ...extractEventFilterParams(params, 'active'),
        page,
        limit,
        deviceFilter,
      });
      sendJson(res, 200, { ok: true, projectId, ...data });
      return true;
    }

    // POST /events/ack-bulk
    if (cleanPath === '/events/ack-bulk') {
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      assertOperatorOrHigherForAlarmAction(req, 'acknowledge alarms');
      const body = await readJsonBody(req);
      const projectId = resolveProjectId(url, body, ctx);
      const actor = resolveActor(req, body);
      const result = await service.ackEventsBulk(projectId, body?.eventIds, {
        actor,
        comment: body?.comment ?? '',
        deviceFilter,
      });
      sendJson(res, 200, { ok: true, ...result });
      return true;
    }

    // POST /events/:eventId/ack | shelve | unshelve
    const eventActionMatch = cleanPath.match(/^\/events\/([^/]+)\/(ack|shelve|unshelve)$/);
    if (eventActionMatch) {
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      assertOperatorOrHigherForAlarmAction(req, `${eventActionMatch[2]} alarms`);
      const eventId = decodeURIComponent(eventActionMatch[1]);
      const action = eventActionMatch[2];
      const body = await readJsonBody(req);
      const projectId = resolveProjectId(url, body, ctx);
      const actor = resolveActor(req, body);

      if (action === 'ack') {
        const event = await service.ackEvent(projectId, eventId, {
          actor,
          comment: body?.comment ?? '',
          deviceFilter,
        });
        sendJson(res, 200, { ok: true, event });
        return true;
      }

      if (action === 'shelve') {
        const event = await service.shelveEvent(projectId, eventId, {
          actor,
          comment: body?.comment ?? '',
          minutes: body?.minutes,
          deviceFilter,
        });
        sendJson(res, 200, { ok: true, event });
        return true;
      }

      if (action === 'unshelve') {
        const event = await service.unshelveEvent(projectId, eventId, { actor, deviceFilter });
        sendJson(res, 200, { ok: true, event });
        return true;
      }
    }

    // POST /rules/bulk-toggle
    if (cleanPath === '/rules/bulk-toggle') {
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      assertEngineerOrAdminForAlarmRules(req);
      const body = await readJsonBody(req);
      const projectId = resolveProjectId(url, body, ctx);
      const result = await service.bulkToggleRules(projectId, {
        ruleIds: Array.isArray(body?.ruleIds) ? body.ruleIds : [],
        enabled: Boolean(body?.enabled),
        actor: resolveActor(req, body),
        deviceFilter,
      });
      sendJson(res, 200, { ok: true, ...result });
      return true;
    }

    // GET /classes & POST /classes (Alarm Classes: built-in Error/Warning/Ack/Unack + custom)
    if (cleanPath === '/classes') {
      if (method === 'GET') {
        const projectId = resolveProjectId(url, null, ctx);
        const result = service.listAlarmClasses(projectId);
        sendJson(res, 200, { ok: true, ...result });
        return true;
      }

      if (method === 'POST') {
        assertEngineerOrAdminForAlarmRules(req);
        const body = await readJsonBody(req);
        const projectId = resolveProjectId(url, body, ctx);
        const result = service.createAlarmClass(projectId, body, {
          actor: resolveActor(req, body),
        });
        sendJson(res, 201, { ok: true, ...result });
        return true;
      }

      sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
      return true;
    }

    // DELETE /classes/:classId
    const classMatch = cleanPath.match(/^\/classes\/([^/]+)$/);
    if (classMatch) {
      if (method !== 'DELETE') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }
      assertEngineerOrAdminForAlarmRules(req);
      const classId = decodeURIComponent(classMatch[1]);
      const projectId = resolveProjectId(url, null, ctx);
      const result = service.deleteAlarmClass(projectId, classId, {
        actor: resolveActor(req, { actor: url.searchParams.get('actor') || '' }),
      });
      sendJson(res, 200, { ok: true, ...result });
      return true;
    }

    // GET /rules & POST /rules
    if (cleanPath === '/rules') {
      if (method === 'GET') {
        const projectId = resolveProjectId(url, null, ctx);
        const params = url.searchParams;
        const { page, limit } = parsePagination(url, { defaultLimit: 100, maxLimit: 1000 });
        const result = await service.listRules(projectId, {
          q: params.get('q') || '',
          severity: params.get('priority') || params.get('severity') || '',
          alarmType: params.get('alarmType') || '',
          alarmClass: params.get('alarmClass') || '',
          enabled: params.get('enabled') || '',
          page,
          limit,
          deviceFilter,
        });
        sendJson(res, 200, { ok: true, projectId, ...result });
        return true;
      }

      if (method === 'POST') {
        assertEngineerOrAdminForAlarmRules(req);
        const body = await readJsonBody(req);
        const projectId = resolveProjectId(url, body, ctx);
        const result = await service.createRules(projectId, body, {
          actor: resolveActor(req, body),
          deviceFilter,
        });
        sendJson(res, 201, { ok: true, ...result });
        return true;
      }

      sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
      return true;
    }

    // PUT /rules/:ruleId & DELETE /rules/:ruleId
    const ruleMatch = cleanPath.match(/^\/rules\/([^/]+)$/);
    if (ruleMatch) {
      const ruleId = decodeURIComponent(ruleMatch[1]);

      if (method === 'PUT' || method === 'PATCH') {
        assertEngineerOrAdminForAlarmRules(req);
        const body = await readJsonBody(req);
        const projectId = resolveProjectId(url, body, ctx);
        const rule = await service.updateRule(projectId, ruleId, body, {
          actor: resolveActor(req, body),
          deviceFilter,
        });
        sendJson(res, 200, { ok: true, rule });
        return true;
      }

      if (method === 'DELETE') {
        assertEngineerOrAdminForAlarmRules(req);
        const projectId = resolveProjectId(url, null, ctx);
        const result = await service.deleteRule(projectId, ruleId, {
          actor: resolveActor(req, { actor: url.searchParams.get('actor') || '' }),
          deviceFilter,
        });
        sendJson(res, 200, { ok: true, ...result });
        return true;
      }

      sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
      return true;
    }

    return false;
  };
}
