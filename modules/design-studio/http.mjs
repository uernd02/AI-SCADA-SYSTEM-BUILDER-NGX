// HTTP Router & Mountable Module Factory for Build Design (2D/3D Studio).
// Supports both mounted prefix `/api/design-studio/*` and bare sub-paths `/*`.
// Enforces IEC 62443 RBAC, two-phase SBO writes, safe URI decoding, and bounded dirty-only SSE live telemetry.

import { readFileSync } from 'node:fs';
import {
  createHttpError,
  readJsonBody,
  sendJson,
} from '../_core/httpUtils.mjs';
import { isViewerRole, normalizeRole } from './domain/contracts.mjs';
import { createDesignStudioService } from './service/designService.mjs';
import { createDesignStudioMcpTools } from './mcp.tools.mjs';

const MANIFEST = JSON.parse(
  readFileSync(new URL('./manifest.json', import.meta.url), 'utf8')
);

const API_PREFIX = '/api/design-studio';
const DEFAULT_MAX_SSE_CONNECTIONS = 64;
const SSE_MAX_BACKPRESSURE_BYTES = 512 * 1024;

function normalizeSubPath(req, explicitSubPath) {
  let rawPath = '';
  if (typeof explicitSubPath === 'string' && explicitSubPath.length > 0) {
    rawPath = explicitSubPath;
  } else {
    const parsed = new URL(req.url || '/', 'http://localhost');
    rawPath = parsed.pathname || '/';
  }

  if (rawPath === API_PREFIX || rawPath === `${API_PREFIX}/`) {
    return '/';
  }
  if (rawPath.startsWith(`${API_PREFIX}/`)) {
    rawPath = rawPath.slice(API_PREFIX.length);
  }
  if (!rawPath.startsWith('/')) {
    rawPath = `/${rawPath}`;
  }
  if (rawPath.length > 1 && rawPath.endsWith('/')) {
    rawPath = rawPath.slice(0, -1);
  }
  return rawPath;
}

function decodeParam(raw) {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw createHttpError(400, 'Malformed URL path parameter.', {
      code: 'INVALID_URI_COMPONENT',
    });
  }
}

function readFirstHeader(req, names) {
  const headers = req?.headers || {};
  for (const name of names) {
    const raw = headers[name];
    if (Array.isArray(raw) && raw.length > 0) {
      const val = String(raw[0] || '').trim();
      if (val) return val;
    } else if (typeof raw === 'string' && raw.trim()) {
      return raw.trim();
    }
  }
  return '';
}

function resolveRequestRole(req, body, url, fallback = 'engineer') {
  const headerRole = readFirstHeader(req, [
    'x-scada-role',
    'x-user-role',
    'x-ngx-role',
    'x-role',
    'x-auth-role',
  ]);
  const bodyRole = body && typeof body === 'object' ? body.role : '';
  const queryRole = url?.searchParams?.get('role') || '';
  const raw = String(headerRole || bodyRole || queryRole || '').trim();
  return normalizeRole(raw, fallback);
}

function resolveActor(req, body, url, fallback = 'engineer') {
  const headerActor =
    req?.headers?.['x-user-actor'] ??
    req?.headers?.['x-ngx-actor'] ??
    req?.headers?.['x-actor'] ??
    '';
  const bodyActor = body && typeof body === 'object' ? body.actor : '';
  const queryActor = url?.searchParams?.get('actor') || '';
  return String(headerActor || bodyActor || queryActor || fallback).trim() || fallback;
}

async function resolveIdentityFromSession(req, resolveSession) {
  const sess = await resolveSession(req);
  if (!sess || typeof sess !== 'object' || sess.authenticated === false) {
    throw createHttpError(401, 'Authentication required.', {
      code: 'UNAUTHORIZED',
    });
  }
  const userObj = sess.user && typeof sess.user === 'object' ? sess.user : sess;
  const isAdmin = Boolean(userObj.is_admin === true || userObj.is_admin === 1 || sess.is_admin === true);
  const role = normalizeRole(userObj.role ?? sess.role ?? (isAdmin ? 'admin' : ''));
  if (!role) {
    throw createHttpError(401, 'Authenticated session has no valid RBAC role.', {
      code: 'UNAUTHORIZED',
    });
  }
  const actor = String(
    userObj.actor ?? userObj.username ?? userObj.name ?? userObj.email ?? userObj.id ?? sess.actor ?? role
  ).trim() || role;
  return { role, actor, is_admin: isAdmin };
}

function sendErrorResponse(res, err) {
  const status = Number.isInteger(err?.status) && err.status >= 400 && err.status <= 599
    ? err.status
    : 500;
  const payload = {
    ok: false,
    error: status >= 500 ? 'Internal server error.' : String(err?.message || 'Request failed.').slice(0, 600),
  };
  if (status < 500 && err?.code) payload.code = err.code;
  if (status < 500 && err?.details) payload.details = err.details;
  if (err?.confirmRequired !== undefined) payload.confirmRequired = err.confirmRequired;
  if (err?.sboRequired !== undefined) payload.sboRequired = err.sboRequired;
  if (err?.retryAfterMs !== undefined) payload.retryAfterMs = err.retryAfterMs;
  if (err?.min !== undefined) payload.min = err.min;
  if (err?.max !== undefined) payload.max = err.max;
  sendJson(res, status, payload);
}

/**
 * Create the HTTP request handler for Design Studio.
 * Handles both `/api/design-studio/*` and direct sub-paths (`/*`).
 *
 * @param {ReturnType<typeof createDesignStudioService>} service
 * @param {{
 *   keepaliveMs?: number,
 *   resolveSession?: ((req: any) => any) | null,
 *   maxSseConnections?: number,
 * }} [options]
 */
export function createDesignStudioHandler(service, {
  keepaliveMs = 15_000,
  resolveSession = null,
  maxSseConnections = DEFAULT_MAX_SSE_CONNECTIONS,
} = {}) {
  const effectiveKeepaliveMs = Number.isFinite(Number(keepaliveMs)) && Number(keepaliveMs) >= 1000
    ? Math.floor(Number(keepaliveMs))
    : 15_000;
  const effectiveMaxSse = Number.isFinite(Number(maxSseConnections)) && Number(maxSseConnections) >= 1
    ? Math.floor(Number(maxSseConnections))
    : DEFAULT_MAX_SSE_CONNECTIONS;
  const hasSessionResolver = typeof resolveSession === 'function';

  let activeSseCount = 0;

  async function resolveIdentity(req, body, url, {
    fallbackRole = 'engineer',
    fallbackActor = 'engineer',
    requireWriteRole = false,
    requireAckRole = false,
  } = {}) {
    let role;
    let actor;
    let isAdmin = false;
    if (hasSessionResolver) {
      const id = await resolveIdentityFromSession(req, resolveSession);
      role = id.role;
      actor = id.actor;
      isAdmin = Boolean(id.is_admin);
    } else {
      role = resolveRequestRole(req, body, url, fallbackRole);
      actor = resolveActor(req, body, url, fallbackActor);
    }
    const ALLOWED_SCENE_WRITE_ROLES = new Set(['admin', 'administrator', 'engineer', 'publisher']);
    const ALLOWED_ALARM_ACK_ROLES = new Set(['operator', 'engineer', 'admin', 'administrator']);
    if (requireWriteRole && !isAdmin && (!role || isViewerRole(role) || !ALLOWED_SCENE_WRITE_ROLES.has(role))) {
      throw createHttpError(403, 'IEC 62443 RBAC denied: role is read-only or non-engineering and cannot modify scenes.', {
        code: 'FORBIDDEN',
        role,
      });
    }
    if (requireAckRole && !isAdmin && (!role || isViewerRole(role) || !ALLOWED_ALARM_ACK_ROLES.has(role))) {
      throw createHttpError(403, 'IEC 62443 RBAC denied: role is not authorized to acknowledge alarms.', {
        code: 'FORBIDDEN',
        role,
      });
    }
    return { role, actor, is_admin: isAdmin };
  }

  return async function handleHttp(req, res, explicitSubPath, explicitUrl) {
    const method = (req.method || 'GET').toUpperCase();
    const url = explicitUrl instanceof URL
      ? explicitUrl
      : new URL(req.url || '/', 'http://localhost');
    const subPath = normalizeSubPath(req, explicitSubPath);

    try {
      // GET /health (always accessible for liveness probes)
      if (subPath === '/health') {
        if (method !== 'GET') {
          throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
        }
        sendJson(res, 200, service.health());
        return true;
      }

      // When resolveSession is provided, fail-closed 401 on all non-health routes before processing
      if (hasSessionResolver) {
        await resolveIdentityFromSession(req, resolveSession);
      }

      // GET /scenes & POST /scenes
      if (subPath === '/scenes') {
        if (method === 'GET') {
          const projectId = url.searchParams.get('projectId') || '';
          const scenes = service.listScenes({ projectId });
          sendJson(res, 200, { ok: true, scenes });
          return true;
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const { actor } = await resolveIdentity(req, body, url, { requireWriteRole: true });
          const scene = service.createScene({
            ...body,
            author: actor,
          });
          sendJson(res, 201, { ok: true, scene });
          return true;
        }
        throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
      }

      // GET /project/:projectId/scene
      const projectSceneMatch = subPath.match(/^\/project\/([^/]+)\/scene$/);
      if (projectSceneMatch) {
        if (method !== 'GET') {
          throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
        }
        const projectId = decodeParam(projectSceneMatch[1]);
        const name = url.searchParams.get('name') || '';
        const isaProfile = url.searchParams.get('isaProfile') || 'isa101_high_perf';
        const viewMode = url.searchParams.get('viewMode') || 'split';
        const { scene, created, designFeature } = service.getOrCreateProjectScene(projectId, { name, isaProfile, viewMode });
        const comm = service.getProjectDevicesAndTags(projectId);
        const projectMeta = service.getProjectMetaSafe(projectId);
        sendJson(res, 200, {
          ok: true,
          scene,
          created,
          designFeature,
          devices: comm.devices,
          mappings: comm.mappings,
          projectMeta,
        });
        return true;
      }

      // GET /project/:projectId/comm
      const projectCommMatch = subPath.match(/^\/project\/([^/]+)\/comm$/);
      if (projectCommMatch) {
        if (method !== 'GET') {
          throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
        }
        const projectId = decodeParam(projectCommMatch[1]);
        const comm = service.getProjectDevicesAndTags(projectId);
        const designFeature = service.getProjectDesignFeature(projectId);
        sendJson(res, 200, {
          ok: true,
          projectId: comm.projectId || projectId,
          devices: comm.devices,
          mappings: comm.mappings,
          designFeature,
        });
        return true;
      }

      // PUT /project/:projectId/feature-mode
      const projectFeatureModeMatch = subPath.match(/^\/project\/([^/]+)\/feature-mode$/);
      if (projectFeatureModeMatch) {
        if (method !== 'PUT' && method !== 'PATCH') {
          throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
        }
        const projectId = decodeParam(projectFeatureModeMatch[1]);
        const body = await readJsonBody(req);
        const identity = await resolveIdentity(req, body, url, { requireWriteRole: true });
        const result = service.setProjectFeatureMode(projectId, body, identity);
        sendJson(res, 200, result);
        return true;
      }

      // GET /components/:componentId/references
      const compRefMatch = subPath.match(/^\/components\/([^/]+)\/references$/);
      if (compRefMatch) {
        if (method !== 'GET') {
          throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
        }
        const componentId = decodeParam(compRefMatch[1]);
        sendJson(res, 200, { ok: true, ...service.findComponentReferences(componentId) });
        return true;
      }

      // GET|PUT|PATCH|DELETE /scenes/:id
      const sceneMatch = subPath.match(/^\/scenes\/([^/]+)$/);
      if (sceneMatch) {
        const sceneId = decodeParam(sceneMatch[1]);
        if (method === 'GET') {
          const scene = service.getScene(sceneId);
          sendJson(res, 200, { ok: true, scene });
          return true;
        }
        if (method === 'PUT' || method === 'PATCH') {
          const body = await readJsonBody(req);
          const identity = await resolveIdentity(req, body, url, { requireWriteRole: true });
          const scene = service.updateScene(sceneId, body, identity);
          sendJson(res, 200, { ok: true, scene });
          return true;
        }
        if (method === 'DELETE') {
          await resolveIdentity(req, null, url, { requireWriteRole: true });
          const result = service.deleteScene(sceneId);
          sendJson(res, 200, { ok: true, ...result });
          return true;
        }
        throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
      }

      // POST /scenes/:id/layers
      const layersMatch = subPath.match(/^\/scenes\/([^/]+)\/layers$/);
      if (layersMatch) {
        if (method !== 'POST') {
          throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
        }
        const sceneId = decodeParam(layersMatch[1]);
        const body = await readJsonBody(req);
        await resolveIdentity(req, body, url, { requireWriteRole: true });
        const layer = service.upsertLayer(sceneId, body);
        sendJson(res, 201, { ok: true, layer });
        return true;
      }

      // DELETE /scenes/:id/layers/:layerId
      const layerItemMatch = subPath.match(/^\/scenes\/([^/]+)\/layers\/([^/]+)$/);
      if (layerItemMatch) {
        if (method !== 'DELETE') {
          throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
        }
        const sceneId = decodeParam(layerItemMatch[1]);
        const layerId = decodeParam(layerItemMatch[2]);
        await resolveIdentity(req, null, url, { requireWriteRole: true });
        const result = service.deleteLayer(sceneId, layerId);
        sendJson(res, 200, { ok: true, ...result });
        return true;
      }

      // ---- Dynamic Zones, Hybrid Main View, Inter-Zone Links & ISA-18.2 Alarm Ack ----
      // Note: static sub-routes (/setup, /layout, /summary) MUST precede /:zoneId!

      // POST /scenes/:id/zones/setup
      const zonesSetupMatch = subPath.match(/^\/scenes\/([^/]+)\/zones\/setup$/);
      if (zonesSetupMatch) {
        if (method !== 'POST') {
          throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
        }
        const sceneId = decodeParam(zonesSetupMatch[1]);
        const body = await readJsonBody(req);
        const identity = await resolveIdentity(req, body, url, { requireWriteRole: true });
        const result = service.setupZones(sceneId, body, identity);
        sendJson(res, 200, { ok: true, ...result });
        return true;
      }

      // PUT /scenes/:id/zones/layout
      const zonesLayoutMatch = subPath.match(/^\/scenes\/([^/]+)\/zones\/layout$/);
      if (zonesLayoutMatch) {
        if (method !== 'PUT' && method !== 'PATCH') {
          throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
        }
        const sceneId = decodeParam(zonesLayoutMatch[1]);
        const body = await readJsonBody(req);
        const identity = await resolveIdentity(req, body, url, { requireWriteRole: true });
        const result = service.saveMainZoneLayouts(sceneId, body, identity);
        sendJson(res, 200, { ok: true, ...result });
        return true;
      }

      // GET /scenes/:id/zones/summary
      const zonesSummaryMatch = subPath.match(/^\/scenes\/([^/]+)\/zones\/summary$/);
      if (zonesSummaryMatch) {
        if (method !== 'GET') {
          throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
        }
        const sceneId = decodeParam(zonesSummaryMatch[1]);
        const summary = service.getZonesSummary(sceneId);
        sendJson(res, 200, { ok: true, ...summary });
        return true;
      }

      // GET|POST /scenes/:id/zones
      const zonesMatch = subPath.match(/^\/scenes\/([^/]+)\/zones$/);
      if (zonesMatch) {
        const sceneId = decodeParam(zonesMatch[1]);
        if (method === 'GET') {
          const zones = service.listZones(sceneId);
          sendJson(res, 200, { ok: true, zones });
          return true;
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const identity = await resolveIdentity(req, body, url, { requireWriteRole: true });
          const zone = service.createZone(sceneId, body, identity);
          sendJson(res, 201, { ok: true, zone });
          return true;
        }
        throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
      }

      // POST /scenes/:id/zones/:zoneId/publish
      const zonePublishMatch = subPath.match(/^\/scenes\/([^/]+)\/zones\/([^/]+)\/publish$/);
      if (zonePublishMatch) {
        if (method !== 'POST') {
          throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
        }
        const sceneId = decodeParam(zonePublishMatch[1]);
        const zoneId = decodeParam(zonePublishMatch[2]);
        const body = await readJsonBody(req);
        const identity = await resolveIdentity(req, body, url, { requireWriteRole: true });
        const zone = service.publishZoneToMain(sceneId, zoneId, body, identity);
        sendJson(res, 200, { ok: true, zone });
        return true;
      }

      // PUT|PATCH|DELETE /scenes/:id/zones/:zoneId
      const zoneItemMatch = subPath.match(/^\/scenes\/([^/]+)\/zones\/([^/]+)$/);
      if (zoneItemMatch) {
        const sceneId = decodeParam(zoneItemMatch[1]);
        const zoneId = decodeParam(zoneItemMatch[2]);
        if (method === 'PUT' || method === 'PATCH') {
          const body = await readJsonBody(req);
          const identity = await resolveIdentity(req, body, url, { requireWriteRole: true });
          const zone = service.updateZone(sceneId, zoneId, body, identity);
          sendJson(res, 200, { ok: true, zone });
          return true;
        }
        if (method === 'DELETE') {
          const identity = await resolveIdentity(req, null, url, { requireWriteRole: true });
          const result = service.deleteZone(sceneId, zoneId, identity);
          sendJson(res, 200, { ok: true, ...result });
          return true;
        }
        throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
      }

      // GET|POST /scenes/:id/interlinks
      const interlinksMatch = subPath.match(/^\/scenes\/([^/]+)\/interlinks$/);
      if (interlinksMatch) {
        const sceneId = decodeParam(interlinksMatch[1]);
        if (method === 'GET') {
          const result = service.listInterlinks(sceneId);
          sendJson(res, 200, { ok: true, ...result });
          return true;
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const identity = await resolveIdentity(req, body, url, { requireWriteRole: true });
          const interlink = service.upsertInterlink(sceneId, body, identity);
          sendJson(res, 201, { ok: true, interlink });
          return true;
        }
        throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
      }

      // DELETE /scenes/:id/interlinks/:linkId
      const interlinkItemMatch = subPath.match(/^\/scenes\/([^/]+)\/interlinks\/([^/]+)$/);
      if (interlinkItemMatch) {
        if (method !== 'DELETE') {
          throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
        }
        const sceneId = decodeParam(interlinkItemMatch[1]);
        const linkId = decodeParam(interlinkItemMatch[2]);
        const identity = await resolveIdentity(req, null, url, { requireWriteRole: true });
        const result = service.deleteInterlink(sceneId, linkId, identity);
        sendJson(res, 200, { ok: true, ...result });
        return true;
      }

      // POST /scenes/:id/alarms/ack (operator, engineer, admin allowed; viewer blocked with 403)
      const alarmAckMatch = subPath.match(/^\/scenes\/([^/]+)\/alarms\/ack$/);
      if (alarmAckMatch) {
        if (method !== 'POST') {
          throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
        }
        const sceneId = decodeParam(alarmAckMatch[1]);
        const body = await readJsonBody(req);
        const identity = await resolveIdentity(req, body, url, {
          fallbackRole: 'operator',
          fallbackActor: 'operator',
          requireAckRole: true,
        });
        const ack = service.acknowledgeZoneAlarm(sceneId, body, identity);
        sendJson(res, 200, { ok: true, ack });
        return true;
      }

      // POST /scenes/:id/nodes
      const nodesMatch = subPath.match(/^\/scenes\/([^/]+)\/nodes$/);
      if (nodesMatch) {
        if (method !== 'POST') {
          throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
        }
        const sceneId = decodeParam(nodesMatch[1]);
        const body = await readJsonBody(req);
        await resolveIdentity(req, body, url, { requireWriteRole: true });
        const node = service.addNode(sceneId, body);
        sendJson(res, 201, { ok: true, node });
        return true;
      }

      // PUT|PATCH|DELETE /scenes/:id/nodes/:nodeId
      const nodeItemMatch = subPath.match(/^\/scenes\/([^/]+)\/nodes\/([^/]+)$/);
      if (nodeItemMatch) {
        const sceneId = decodeParam(nodeItemMatch[1]);
        const nodeId = decodeParam(nodeItemMatch[2]);
        if (method === 'PUT' || method === 'PATCH') {
          const body = await readJsonBody(req);
          await resolveIdentity(req, body, url, { requireWriteRole: true });
          const node = service.updateNode(sceneId, nodeId, body);
          sendJson(res, 200, { ok: true, node });
          return true;
        }
        if (method === 'DELETE') {
          await resolveIdentity(req, null, url, { requireWriteRole: true });
          const result = service.deleteNode(sceneId, nodeId);
          sendJson(res, 200, { ok: true, ...result });
          return true;
        }
        throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
      }

      // POST /scenes/:id/nodes/:nodeId/bindings
      const nodeBindingsMatch = subPath.match(/^\/scenes\/([^/]+)\/nodes\/([^/]+)\/bindings$/);
      if (nodeBindingsMatch) {
        if (method !== 'POST') {
          throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
        }
        const sceneId = decodeParam(nodeBindingsMatch[1]);
        const nodeId = decodeParam(nodeBindingsMatch[2]);
        const body = await readJsonBody(req);
        const identity = await resolveIdentity(req, body, url, { requireWriteRole: true });
        const binding = service.upsertBinding(sceneId, nodeId, body, identity);
        sendJson(res, 201, { ok: true, binding });
        return true;
      }

      // GET|POST /scenes/:id/nodes/:nodeId/rules
      const nodeRulesMatch = subPath.match(/^\/scenes\/([^/]+)\/nodes\/([^/]+)\/rules$/);
      if (nodeRulesMatch) {
        const sceneId = decodeParam(nodeRulesMatch[1]);
        const nodeId = decodeParam(nodeRulesMatch[2]);
        if (method === 'GET') {
          const rules = service.listLogicRules(sceneId, { nodeId });
          sendJson(res, 200, { ok: true, rules });
          return true;
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          await resolveIdentity(req, body, url, { requireWriteRole: true });
          const rule = service.upsertLogicRule(sceneId, nodeId, body);
          sendJson(res, 201, { ok: true, rule });
          return true;
        }
        throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
      }

      // PUT|PATCH|DELETE /scenes/:id/nodes/:nodeId/rules/:ruleId
      const nodeRuleItemMatch = subPath.match(/^\/scenes\/([^/]+)\/nodes\/([^/]+)\/rules\/([^/]+)$/);
      if (nodeRuleItemMatch) {
        const sceneId = decodeParam(nodeRuleItemMatch[1]);
        const nodeId = decodeParam(nodeRuleItemMatch[2]);
        const ruleId = decodeParam(nodeRuleItemMatch[3]);
        if (method === 'PUT' || method === 'PATCH') {
          const body = await readJsonBody(req);
          await resolveIdentity(req, body, url, { requireWriteRole: true });
          const rule = service.upsertLogicRule(sceneId, nodeId, { ...body, ruleId });
          sendJson(res, 200, { ok: true, rule });
          return true;
        }
        if (method === 'DELETE') {
          await resolveIdentity(req, null, url, { requireWriteRole: true });
          const result = service.deleteLogicRule(sceneId, nodeId, ruleId);
          sendJson(res, 200, { ok: true, ...result });
          return true;
        }
        throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
      }

      // POST /scenes/:id/nodes/:nodeId/auto-bind
      const autoBindMatch = subPath.match(/^\/scenes\/([^/]+)\/nodes\/([^/]+)\/auto-bind$/);
      if (autoBindMatch) {
        if (method !== 'POST') {
          throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
        }
        const sceneId = decodeParam(autoBindMatch[1]);
        const nodeId = decodeParam(autoBindMatch[2]);
        const body = await readJsonBody(req);
        const identity = await resolveIdentity(req, body, url, { requireWriteRole: true });
        const result = await service.autoBindNode(sceneId, nodeId, {
          deviceId: body?.deviceId,
          deviceIds: body?.deviceIds,
          tagContracts: body?.tagContracts,
          mappings: body?.mappings,
          replaceExisting: Boolean(body?.replaceExisting),
        }, identity);
        sendJson(res, 200, { ok: true, ...result });
        return true;
      }

      // DELETE /scenes/:id/bindings/:bindingId
      const bindingItemMatch = subPath.match(/^\/scenes\/([^/]+)\/bindings\/([^/]+)$/);
      if (bindingItemMatch) {
        if (method !== 'DELETE') {
          throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
        }
        const sceneId = decodeParam(bindingItemMatch[1]);
        const bindingId = decodeParam(bindingItemMatch[2]);
        await resolveIdentity(req, null, url, { requireWriteRole: true });
        const result = service.deleteBinding(sceneId, bindingId);
        sendJson(res, 200, { ok: true, ...result });
        return true;
      }

      // POST /scenes/:id/edges
      const edgesMatch = subPath.match(/^\/scenes\/([^/]+)\/edges$/);
      if (edgesMatch) {
        if (method !== 'POST') {
          throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
        }
        const sceneId = decodeParam(edgesMatch[1]);
        const body = await readJsonBody(req);
        await resolveIdentity(req, body, url, { requireWriteRole: true });
        const edge = service.addEdge(sceneId, body);
        sendJson(res, 201, { ok: true, edge });
        return true;
      }

      // PUT|PATCH|DELETE /scenes/:id/edges/:edgeId
      const edgeItemMatch = subPath.match(/^\/scenes\/([^/]+)\/edges\/([^/]+)$/);
      if (edgeItemMatch) {
        const sceneId = decodeParam(edgeItemMatch[1]);
        const edgeId = decodeParam(edgeItemMatch[2]);
        if (method === 'PUT' || method === 'PATCH') {
          const body = await readJsonBody(req);
          await resolveIdentity(req, body, url, { requireWriteRole: true });
          const edge = service.updateEdge(sceneId, edgeId, body);
          sendJson(res, 200, { ok: true, edge });
          return true;
        }
        if (method === 'DELETE') {
          await resolveIdentity(req, null, url, { requireWriteRole: true });
          const result = service.deleteEdge(sceneId, edgeId);
          sendJson(res, 200, { ok: true, ...result });
          return true;
        }
        throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
      }

      // POST /scenes/:id/apply-blueprint
      const blueprintMatch = subPath.match(/^\/scenes\/([^/]+)\/apply-blueprint$/);
      if (blueprintMatch) {
        if (method !== 'POST') {
          throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
        }
        const sceneId = decodeParam(blueprintMatch[1]);
        const body = await readJsonBody(req, 8_388_608);
        const { actor } = await resolveIdentity(req, body, url, { requireWriteRole: true });
        const blueprint = body?.blueprint && typeof body.blueprint === 'object' ? body.blueprint : body;
        const result = service.applyBlueprint(sceneId, blueprint, {
          mode: body?.mode || 'replace',
          author: actor,
          comment: body?.comment || 'Blueprint applied',
        });
        sendJson(res, 200, { ok: true, ...result });
        return true;
      }

      // POST /scenes/:id/validate
      const validateMatch = subPath.match(/^\/scenes\/([^/]+)\/validate$/);
      if (validateMatch) {
        if (method !== 'POST' && method !== 'GET') {
          throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
        }
        const sceneId = decodeParam(validateMatch[1]);
        const validation = await service.validateScene(sceneId);
        sendJson(res, 200, {
          ok: true,
          valid: validation.ok,
          errors: validation.errors,
          warnings: validation.warnings,
          summary: validation.summary,
          validation,
        });
        return true;
      }

      // GET|POST /scenes/:id/revisions
      const revisionsMatch = subPath.match(/^\/scenes\/([^/]+)\/revisions$/);
      if (revisionsMatch) {
        const sceneId = decodeParam(revisionsMatch[1]);
        if (method === 'GET') {
          const revisions = service.listRevisions(sceneId);
          sendJson(res, 200, { ok: true, revisions });
          return true;
        }
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const { actor } = await resolveIdentity(req, body, url, { requireWriteRole: true });
          const revision = service.saveRevision(sceneId, {
            author: actor,
            comment: body?.comment || '',
          });
          sendJson(res, 201, { ok: true, revision });
          return true;
        }
        throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
      }

      // POST /scenes/:id/revisions/:rev/rollback
      const rollbackMatch = subPath.match(/^\/scenes\/([^/]+)\/revisions\/([^/]+)\/rollback$/);
      if (rollbackMatch) {
        if (method !== 'POST') {
          throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
        }
        const sceneId = decodeParam(rollbackMatch[1]);
        const revNum = Number(decodeParam(rollbackMatch[2]));
        const body = await readJsonBody(req);
        const { actor } = await resolveIdentity(req, body, url, { requireWriteRole: true });
        const result = service.rollbackRevision(sceneId, revNum, {
          author: actor,
        });
        sendJson(res, 200, { ok: true, ...result });
        return true;
      }

      // GET /scenes/:id/live
      const liveMatch = subPath.match(/^\/scenes\/([^/]+)\/live$/);
      if (liveMatch) {
        if (method !== 'GET') {
          throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
        }
        const sceneId = decodeParam(liveMatch[1]);
        const snapshot = service.getLiveSceneTelemetry(sceneId);
        sendJson(res, 200, { ok: true, ...snapshot });
        return true;
      }

      // GET /scenes/:id/live-stream (SSE: capped concurrency, backpressure guard, initial snapshot + dirty-only deltas)
      const liveStreamMatch = subPath.match(/^\/scenes\/([^/]+)\/live-stream$/);
      if (liveStreamMatch) {
        if (method !== 'GET') {
          throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
        }
        if (activeSseCount >= effectiveMaxSse) {
          throw createHttpError(503, `Maximum concurrent SSE live-stream connections (${effectiveMaxSse}) reached.`, {
            code: 'SSE_CAPACITY_EXCEEDED',
          });
        }
        const sceneId = decodeParam(liveStreamMatch[1]);

        let cleaned = false;
        let pingTimer = null;
        let unsubscribe = () => {};

        const cleanup = () => {
          if (cleaned) return;
          cleaned = true;
          activeSseCount = Math.max(0, activeSseCount - 1);
          if (pingTimer) {
            clearInterval(pingTimer);
            pingTimer = null;
          }
          unsubscribe();
        };

        const safeWrite = (chunk) => {
          if (cleaned || res.writableEnded || res.destroyed) {
            cleanup();
            return;
          }
          if (res.writableLength > SSE_MAX_BACKPRESSURE_BYTES) {
            cleanup();
            try {
              res.end();
            } catch {
              res.destroy?.();
            }
            return;
          }
          res.write(chunk);
        };

        // Ensure scene exists BEFORE writing SSE headers (returns 404 JSON if invalid)
        const sub = service.subscribeSceneTelemetry(sceneId, (delta) => {
          safeWrite(`event: delta\ndata: ${JSON.stringify(delta)}\n\n`);
        });
        unsubscribe = sub.unsubscribe;
        activeSseCount += 1;

        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
          'X-Content-Type-Options': 'nosniff',
        });

        safeWrite(`event: snapshot\ndata: ${JSON.stringify(sub.initial)}\n\n`);

        pingTimer = setInterval(() => {
          safeWrite(`: ping ${Date.now()}\n\n`);
        }, effectiveKeepaliveMs);
        pingTimer.unref?.();

        req.on('close', cleanup);
        req.on('aborted', cleanup);
        res.on('close', cleanup);
        return true;
      }

      // POST /scenes/:id/write/select (IEC 62443 Two-Phase SBO Phase 1: SELECT)
      const writeSelectMatch = subPath.match(/^\/scenes\/([^/]+)\/write\/select$/);
      if (writeSelectMatch) {
        if (method !== 'POST') {
          throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
        }
        const sceneId = decodeParam(writeSelectMatch[1]);
        const body = await readJsonBody(req);
        const { role, actor } = await resolveIdentity(req, body, url, {
          fallbackRole: 'operator',
          fallbackActor: 'operator',
          requireWriteRole: false,
        });
        const result = service.selectProtectedWrite(sceneId, {
          ...body,
          role,
          actor,
        });
        sendJson(res, 200, result);
        return true;
      }

      // POST /scenes/:id/write (IEC 62443 Protected Write Phase 2: OPERATE)
      const writeMatch = subPath.match(/^\/scenes\/([^/]+)\/write$/);
      if (writeMatch) {
        if (method !== 'POST') {
          throw createHttpError(405, 'Method not allowed.', { code: 'METHOD_NOT_ALLOWED' });
        }
        const sceneId = decodeParam(writeMatch[1]);
        const body = await readJsonBody(req);
        const { role, actor } = await resolveIdentity(req, body, url, {
          fallbackRole: 'operator',
          fallbackActor: 'operator',
          requireWriteRole: false,
        });
        const result = await service.executeProtectedWrite(sceneId, {
          ...body,
          role,
          actor,
          strictSbo: hasSessionResolver,
        });
        sendJson(res, 200, result);
        return true;
      }

      return false;
    } catch (err) {
      if (!res.headersSent) {
        sendErrorResponse(res, err);
      }
      return true;
    }
  };
}

/**
 * Mountable module factory combining service, HTTP handler, MCP tools, and lifecycle hooks.
 *
 * @param {Parameters<typeof createDesignStudioService>[0] & {
 *   keepaliveMs?: number,
 *   resolveSession?: ((req: any) => any) | null,
 *   maxSseConnections?: number,
 * }} [options]
 */
export function createDesignStudioModule(options = {}) {
  const service = createDesignStudioService({
    ...options,
    getProjectFeatureConfig: options.getProjectFeatureConfig ?? null,
    saveDesignFeatureMode: options.saveDesignFeatureMode ?? null,
    strictSbo: options.strictSbo ?? (typeof options.resolveSession === 'function'),
  });
  const handleHttp = createDesignStudioHandler(service, {
    keepaliveMs: options.keepaliveMs,
    resolveSession: options.resolveSession ?? null,
    maxSseConnections: options.maxSseConnections,
  });
  const mcpTools = createDesignStudioMcpTools(service);

  return {
    manifest: MANIFEST,
    id: MANIFEST.id,
    service,
    handleHttp,
    mcpTools,
    close: () => service.close(),
  };
}
