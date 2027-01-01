// Thin HTTP transport adapter for /api/display-profile/*.
// Zero DB calls, zero business rules, zero cross-module imports, zero _core imports.

import {
  DEFAULT_DISPLAY_PROFILE,
  FIT_MODES,
  INPUT_PROFILES,
  SCREEN_PRESETS,
} from './domain/screenPresets.js';
import { createDomainError } from './domain/validators.js';
import { createDisplayProfileRepository } from './repository/displayProfileRepository.mjs';
import { createDisplayProfileService } from './service/displayProfileService.mjs';

const MOUNT_PATH = '/api/display-profile';
const MODULE_VERSION = '1.0.0';
const MAX_BODY_BYTES = 64 * 1024;

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function safeDecodeParam(raw) {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw createDomainError(400, 'Malformed URL path parameter.', 'INVALID_PATH_PARAM');
  }
}

function readJsonBody(req) {
  // Support hosts that have already parsed req.body into an object.
  if (req && req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'object' && !Array.isArray(req.body)) {
      return Promise.resolve(req.body);
    }
    if (typeof req.body === 'string') {
      try {
        const parsed = JSON.parse(req.body);
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return Promise.reject(
            createDomainError(400, 'Request body must be a plain JSON object.', 'INVALID_BODY')
          );
        }
        return Promise.resolve(parsed);
      } catch {
        return Promise.reject(createDomainError(400, 'Invalid JSON body.', 'INVALID_JSON'));
      }
    }
    return Promise.reject(
      createDomainError(400, 'Request body must be a plain JSON object.', 'INVALID_BODY')
    );
  }

  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let settled = false;

    req.on('data', (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > MAX_BODY_BYTES) {
        settled = true;
        reject(createDomainError(413, 'Request body exceeds 64 KiB limit.', 'PAYLOAD_TOO_LARGE'));
        req.destroy?.();
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(text);
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(
            createDomainError(400, 'Request body must be a plain JSON object.', 'INVALID_BODY')
          );
          return;
        }
        resolve(parsed);
      } catch {
        reject(createDomainError(400, 'Invalid JSON body.', 'INVALID_JSON'));
      }
    });

    req.on('error', () => {
      if (settled) return;
      settled = true;
      reject(createDomainError(400, 'Failed to read request body.', 'BODY_READ_ERROR'));
    });
  });
}

function normalizeSubPath(req, subPath) {
  let raw = typeof subPath === 'string' && subPath ? subPath : '';
  if (!raw) {
    try {
      const parsed = new URL(req?.url || '/', 'http://localhost');
      raw = parsed.pathname;
    } catch {
      raw = '/';
    }
  }
  if (raw === MOUNT_PATH || raw === `${MOUNT_PATH}/`) {
    return '/';
  }
  if (raw.startsWith(`${MOUNT_PATH}/`)) {
    raw = raw.slice(MOUNT_PATH.length);
  }
  if (!raw.startsWith('/')) {
    raw = `/${raw}`;
  }
  if (raw.length > 1 && raw.endsWith('/')) {
    raw = raw.slice(0, -1);
  }
  return raw;
}

/**
 * Derive verified session identity strictly from server-owned resolveSession(req) (or req.user
 * when no resolver is supplied). Never reads spoofable headers or body actor fields.
 */
async function resolveVerifiedSession(req, resolveSession) {
  if (typeof resolveSession === 'function') {
    const session = await resolveSession(req);
    if (!session || typeof session !== 'object') {
      return null;
    }
    const role = typeof session.role === 'string' ? session.role.trim() : '';
    const actor =
      typeof session.actor === 'string' && session.actor.trim()
        ? session.actor.trim()
        : typeof session.username === 'string' && session.username.trim()
          ? session.username.trim()
          : typeof session.name === 'string' && session.name.trim()
            ? session.name.trim()
            : '';
    if (!role) return null;
    return { role, actor: actor || role };
  }

  // Fallback only to server-populated req.user — never trust HTTP headers or request body.
  const user = req?.user;
  if (user && typeof user === 'object' && typeof user.role === 'string' && user.role.trim()) {
    const role = user.role.trim();
    const actor =
      typeof user.actor === 'string' && user.actor.trim()
        ? user.actor.trim()
        : typeof user.name === 'string' && user.name.trim()
          ? user.name.trim()
          : role;
    return { role, actor };
  }
  return null;
}

/**
 * Create the isolated Display Profile HTTP module with its own SQLite repository and service.
 */
export function createDisplayProfileModule({ dataDir, dbPath, resolveSession, onAudit } = {}) {
  const repository = createDisplayProfileRepository({ dataDir, dbPath });
  const service = createDisplayProfileService({ repository, onAudit });

  async function handleHttp(req, res, subPath) {
    try {
      const method = String(req?.method || 'GET').toUpperCase();
      const route = normalizeSubPath(req, subPath);

      // GET /health — public liveness probe.
      if (route === '/health') {
        if (method !== 'GET') {
          throw createDomainError(405, 'Method not allowed.', 'METHOD_NOT_ALLOWED');
        }
        sendJson(res, 200, {
          ok: true,
          module: 'display-profile',
          version: MODULE_VERSION,
        });
        return true;
      }

      // GET /presets — static WinCC preset catalog for UI pickers.
      if (route === '/presets') {
        if (method !== 'GET') {
          throw createDomainError(405, 'Method not allowed.', 'METHOD_NOT_ALLOWED');
        }
        sendJson(res, 200, {
          presets: SCREEN_PRESETS,
          inputProfiles: INPUT_PROFILES,
          fitModes: FIT_MODES,
          defaultProfile: DEFAULT_DISPLAY_PROFILE,
        });
        return true;
      }

      // /projects/:projectId — GET / PUT / POST project display profile.
      if (route.startsWith('/projects/')) {
        const rawSegment = route.slice('/projects/'.length);
        if (!rawSegment || rawSegment.includes('/')) {
          throw createDomainError(404, 'Display profile route not found.', 'NOT_FOUND');
        }
        const projectId = safeDecodeParam(rawSegment);

        if (method === 'GET') {
          // Fail closed when session resolver is configured and caller is unauthenticated.
          if (typeof resolveSession === 'function') {
            const session = await resolveVerifiedSession(req, resolveSession);
            if (!session) {
              throw createDomainError(401, 'Authentication required.', 'UNAUTHORIZED');
            }
          }
          const result = service.getProfile(projectId);
          sendJson(res, 200, result);
          return true;
        }

        if (method === 'PUT' || method === 'POST') {
          const session = await resolveVerifiedSession(req, resolveSession);
          if (!session) {
            throw createDomainError(401, 'Authentication required.', 'UNAUTHORIZED');
          }
          const body = await readJsonBody(req);
          const result = service.saveProfile(projectId, body, session);
          sendJson(res, 200, result);
          return true;
        }

        throw createDomainError(405, 'Method not allowed.', 'METHOD_NOT_ALLOWED');
      }

      throw createDomainError(404, 'Display profile route not found.', 'NOT_FOUND');
    } catch (err) {
      const status = Number.isInteger(err?.status) ? err.status : 500;
      const code = typeof err?.code === 'string' ? err.code : 'INTERNAL_ERROR';
      const payload = {
        ok: false,
        code,
        error: status >= 500 ? 'Internal server error.' : String(err?.message || 'Request failed.'),
      };
      if (Array.isArray(err?.errors)) {
        payload.errors = err.errors;
      }
      sendJson(res, status, payload);
      return true;
    }
  }

  return {
    id: 'display-profile',
    version: MODULE_VERSION,
    mountPath: MOUNT_PATH,
    handleHttp,
    service,
    repository,
    close() {
      repository.close();
    },
  };
}
