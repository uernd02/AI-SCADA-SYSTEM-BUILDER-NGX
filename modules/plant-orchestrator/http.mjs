// HTTP Transport Handler & Mountable Module Factory for AI Plant Auto-Builder.
// Handles BOTH `/api/plant-orchestrator/*` AND sub-paths (`/*`) cleanly.
// Zero external dependencies — Node.js built-ins + _core/httpUtils.mjs only.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createHttpError, readJsonBody, sendJson } from '../_core/httpUtils.mjs';
import {
  assertCanModifyScene,
  createOrchestratorService,
} from './service/orchestratorService.mjs';
import { createPlantOrchestratorMcpTools } from './mcp.tools.mjs';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const MANIFEST_PATH = path.join(MODULE_DIR, 'manifest.json');

function loadManifest() {
  try {
    return JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
  } catch {
    return {
      id: 'plant-orchestrator',
      name: 'AI Plant Auto-Builder',
      version: '1.0.0',
      defaultPort: 4723,
    };
  }
}

function normalizeRoutePath(req, subPath, parsedUrl) {
  let rawPath = typeof subPath === 'string' && subPath.length > 0
    ? subPath
    : (parsedUrl ? parsedUrl.pathname : new URL(req?.url || '/', 'http://localhost').pathname);

  // Normalize slashes and strip optional `/api/plant-orchestrator` mount prefix
  rawPath = String(rawPath || '/').replace(/\/+/g, '/');
  if (rawPath === '/api/plant-orchestrator' || rawPath === '/api/plant-orchestrator/') {
    return '/';
  }
  if (rawPath.startsWith('/api/plant-orchestrator/')) {
    rawPath = rawPath.slice('/api/plant-orchestrator'.length);
  }
  const clean = rawPath.replace(/\/+$/, '') || '/';
  return clean;
}

function resolveStandaloneRequestRole(req, ctx, body) {
  const ctxRole = ctx?.role || ctx?.user?.role;
  if (ctxRole) return String(ctxRole).trim().toLowerCase();

  const headers = req?.headers || {};
  for (const key of ['x-scada-role', 'x-user-role', 'x-ngx-role', 'x-role', 'x-auth-role']) {
    const raw = headers[key];
    if (Array.isArray(raw) && raw.length > 0) {
      const val = String(raw[0] || '').trim().toLowerCase();
      if (val) return val;
    } else if (typeof raw === 'string' && raw.trim()) {
      return raw.trim().toLowerCase();
    }
  }

  if (body && typeof body.role === 'string' && body.role.trim()) {
    return body.role.trim().toLowerCase();
  }
  return 'engineer';
}

/**
 * Derive trusted { role, actor } strictly from host resolveSession(req).
 * Fails closed with 401 UNAUTHORIZED if session is missing, unauthenticated, or lacks a valid role.
 * Never trusts body.role, body.author, ctx.role, or client headers.
 */
async function resolveIdentityFromSession(req, resolveSession) {
  const sess = await resolveSession(req);
  if (!sess || typeof sess !== 'object' || sess.authenticated === false) {
    throw createHttpError(401, 'Authentication required.', {
      code: 'UNAUTHORIZED',
    });
  }
  const userObj = sess.user && typeof sess.user === 'object' ? sess.user : sess;
  const isAdmin = Boolean(userObj.is_admin === true || userObj.is_admin === 1 || sess.is_admin === true);
  const rawRole = userObj.role ?? sess.role ?? (isAdmin ? 'admin' : '');
  const role = String(rawRole || '').trim().toLowerCase();
  if (!role) {
    throw createHttpError(401, 'Authenticated session has no valid RBAC role.', {
      code: 'UNAUTHORIZED',
    });
  }
  const actor = String(
    userObj.actor ??
    userObj.username ??
    userObj.name ??
    userObj.email ??
    userObj.id ??
    sess.actor ??
    sess.username ??
    sess.userId ??
    role
  ).trim() || role;
  return { authenticated: true, role, actor, is_admin: isAdmin };
}

function formatErrorResponse(err) {
  const status = Number.isInteger(err?.status) && err.status >= 400 && err.status <= 599
    ? err.status
    : 500;
  const payload = {
    ok: false,
    error: status >= 500 ? 'Internal server error.' : String(err?.message || err || 'Request failed.').slice(0, 600),
  };
  if (status < 500 && err?.code) payload.code = err.code;
  return { status, payload };
}

/**
 * Create the Plant Orchestrator HTTP handler.
 * Supports both mounted calls `handle(req, res, subPath, url, ctx)` and standalone calls `handle(req, res)`.
 *
 * @param {Record<string, any>} [deps]
 */
export function createPlantOrchestratorHandler(deps = {}) {
  const service = deps.service && typeof deps.service.planPlant === 'function'
    ? deps.service
    : createOrchestratorService(deps);
  const defaultResolveSession = typeof deps.resolveSession === 'function' ? deps.resolveSession : null;

  async function handle(req, res, subPath, url, ctx = {}) {
    const method = String(req?.method || 'GET').toUpperCase();
    const parsedUrl = url instanceof URL
      ? url
      : new URL(req?.url || '/', 'http://localhost');
    const cleanPath = normalizeRoutePath(req, subPath, parsedUrl);
    const effectiveResolveSession =
      typeof ctx?.resolveSession === 'function' ? ctx.resolveSession : defaultResolveSession;

    if (method === 'OPTIONS') {
      res.statusCode = 204;
      res.setHeader('Allow', 'GET, POST, OPTIONS');
      res.setHeader('Cache-Control', 'no-store');
      res.end();
      return true;
    }

    try {
      // 1. GET /health & GET /api/plant-orchestrator/health
      if (cleanPath === '/health') {
        if (method !== 'GET') {
          sendJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed. Use GET.' });
          return true;
        }
        sendJson(res, 200, service.health());
        return true;
      }

      // When host resolveSession is configured, fail closed 401 on all non-health routes before processing
      let sessionIdentity = null;
      if (effectiveResolveSession) {
        sessionIdentity = await resolveIdentityFromSession(req, effectiveResolveSession);
      }

      // 2. POST /parse-reference & POST /api/plant-orchestrator/parse-reference
      if (cleanPath === '/parse-reference') {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed. Use POST.' });
          return true;
        }
        const body = await readJsonBody(req);
        const result = service.parseReference(body);
        sendJson(res, 200, result);
        return true;
      }

      // 3. POST /plan & POST /api/plant-orchestrator/plan
      if (cleanPath === '/plan') {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed. Use POST.' });
          return true;
        }
        const body = await readJsonBody(req);
        const projectId = body.projectId || parsedUrl.searchParams.get('projectId') || '';
        const result = await service.planPlant({
          ...body,
          projectId,
        });
        sendJson(res, 200, result);
        return true;
      }

      // 4. POST /build-and-apply & POST /api/plant-orchestrator/build-and-apply
      if (cleanPath === '/build-and-apply') {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed. Use POST.' });
          return true;
        }
        let role;
        let author;
        if (sessionIdentity) {
          role = sessionIdentity.role;
          author = sessionIdentity.actor;
          assertCanModifyScene(role, { isAdmin: sessionIdentity.is_admin });
        }

        const body = await readJsonBody(req);
        if (!sessionIdentity) {
          role = resolveStandaloneRequestRole(req, ctx, body);
          assertCanModifyScene(role);
          author = body.author || ctx?.user?.name || req?.headers?.['x-user-name'] || 'engineer';
        }

        const projectId = body.projectId || parsedUrl.searchParams.get('projectId') || '';
        const result = await service.buildAndApply({
          ...body,
          projectId,
          role,
          author,
          isAdmin: Boolean(sessionIdentity?.is_admin),
        });
        sendJson(res, 200, result);
        return true;
      }

      return false;
    } catch (err) {
      const { status, payload } = formatErrorResponse(err);
      sendJson(res, status, payload);
      return true;
    }
  }

  return {
    handle,
    handleHttp: handle,
    service,
  };
}

/**
 * Create the complete mountable Plant Orchestrator module bundle (manifest + service + HTTP + MCP tools).
 *
 * @param {Record<string, any>} [deps]
 */
export function createPlantOrchestratorModule(deps = {}) {
  const manifest = loadManifest();
  const service = deps.service && typeof deps.service.planPlant === 'function'
    ? deps.service
    : createOrchestratorService(deps);
  const { handle, handleHttp } = createPlantOrchestratorHandler({ ...deps, service });
  const mcpTools = createPlantOrchestratorMcpTools(service);

  return {
    id: manifest.id || 'plant-orchestrator',
    manifest,
    service,
    handle,
    handleHttp,
    mcpTools,
  };
}
