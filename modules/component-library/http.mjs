// HTTP adapter & mountable module factory for the Component Library.
// Works both mounted under /api/component-library/* (or /api/modules/component-library/*) AND standalone at /*.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createHttpError,
  parsePagination,
  readJsonBody,
  sendJson,
} from '../_core/httpUtils.mjs';
import {
  LEGACY_STARTER_COMPONENT_IDS,
  STARTER_CATALOG_SEED_KEY,
  STARTER_CATALOG_VERSION,
  STARTER_CATEGORIES,
  STARTER_COMPONENTS,
} from './domain/starterCatalog.mjs';
import {
  AUTOMATION_CATALOG_SEED_KEY,
  AUTOMATION_SERVODRIVE_MOTOR_PATCH_KEY,
  AUTOMATION_CATALOG_VERSION,
  CONTROL_AUTOMATION_CATEGORY,
  AUTOMATION_COMPONENTS,
} from './domain/automationCatalog.mjs';
import {
  LEGACY_STARTER_TEMPLATE_IDS,
  STARTER_PLANT_TEMPLATES,
  STARTER_TEMPLATES_SEED_KEY,
  STARTER_TEMPLATES_VERSION,
} from './domain/plantTemplates.mjs';
import {
  FLAGSHIP_65_PLANT_TEMPLATES,
  FLAGSHIP_65_TEMPLATE_REFRESH_KEY,
  FLAGSHIP_65_TEMPLATE_SEED_KEY,
  FLAGSHIP_65_TEMPLATE_VERSION,
  FLAGSHIP_65_ZONE_TEMPLATES,
  FLAGSHIP_65_ZONE_TEMPLATES_REFRESH_KEY,
  FLAGSHIP_65_ZONE_TEMPLATES_SEED_KEY,
  FLAGSHIP_65_ZONE_TEMPLATES_VERSION,
} from './domain/flagshipPlantTemplates.mjs';
import {
  GAZIPUR_PLANT_TEMPLATES,
  GAZIPUR_TEMPLATES_SEED_KEY,
  GAZIPUR_TEMPLATES_VERSION,
} from './domain/gazipurPlantTemplates.mjs';
import { createComponentDb } from './repository/componentDb.mjs';
import { createAssetStore } from './repository/assetStore.mjs';
import { createComponentRepository } from './repository/componentRepository.mjs';
import { createTemplateRepository } from './repository/templateRepository.mjs';
import { createComponentService } from './service/componentService.mjs';
import { createTemplateService } from './service/templateService.mjs';
import { createComponentLibraryMcpTools } from './mcp.tools.mjs';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const MANIFEST = Object.freeze(
  JSON.parse(readFileSync(path.join(MODULE_DIR, 'manifest.json'), 'utf8'))
);

const MOUNT_PREFIXES = [
  '/api/component-library',
  '/api/modules/component-library',
];

// Accommodates up to 25MB raw GLB encoded as base64 (~33.4MB) + JSON metadata envelope
const MAX_ASSET_JSON_BODY_BYTES = 35 * 1024 * 1024;
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const READONLY_ROLES = new Set(['viewer', 'readonly', 'read-only', 'guest']);

function stripMountPrefix(pathname) {
  const raw = String(pathname || '/');
  for (const prefix of MOUNT_PREFIXES) {
    if (raw === prefix) return '/';
    if (raw.startsWith(`${prefix}/`)) {
      return raw.slice(prefix.length) || '/';
    }
  }
  return raw;
}

function getRawRequestPath(req, fallbackPath) {
  if (typeof req?.url === 'string' && req.url.length > 0) {
    const qIdx = req.url.indexOf('?');
    return qIdx === -1 ? req.url : req.url.slice(0, qIdx);
  }
  return String(fallbackPath || '/');
}

function hasPathTraversalAttempt(rawSubPath) {
  const lower = String(rawSubPath || '').toLowerCase();
  return (
    lower.includes('..') ||
    lower.includes('%2e') ||
    lower.includes('\\') ||
    lower.includes('%5c') ||
    lower.includes('%00') ||
    lower.includes('\0')
  );
}

/**
 * Safely decode a URI path segment, throwing HTTP 400 on malformed percent-encoding.
 *
 * @param {string} raw
 * @param {string} [label='URL parameter']
 * @returns {string}
 */
function safeDecodeURIComponent(raw, label = 'URL parameter') {
  try {
    return decodeURIComponent(raw);
  } catch (err) {
    if (err instanceof URIError) {
      throw createHttpError(400, `Malformed percent-encoding in ${label}.`, {
        code: 'INVALID_URI_ENCODING',
      });
    }
    throw createHttpError(400, `Invalid ${label}.`, {
      code: 'INVALID_URI_ENCODING',
    });
  }
}

function resolveStandaloneHeaderRole(req) {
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
  return '';
}

/**
 * Resolve trusted RBAC context for a request.
 * When resolveSession is supplied by host runtime, ALWAYS derive { role, actor } from resolveSession(req)
 * (never from untrusted headers/query/body) and fail closed (401 unauthenticated / 403 viewer).
 */
async function resolveRequestAuthContext(req, { resolveSession = null, isMutating = false } = {}) {
  if (typeof resolveSession === 'function') {
    const session = await resolveSession(req);
    const isAuthed = Boolean(
      session &&
      typeof session === 'object' &&
      session.authenticated !== false &&
      (session.role || session.user || session.actor || session.username || session.userId)
    );

    if (!isAuthed) {
      if (isMutating) {
        throw createHttpError(401, 'Authentication required to modify component library resources.', {
          code: 'UNAUTHORIZED',
        });
      }
      return { authenticated: false, role: '', actor: 'anonymous' };
    }

    const role = String(session.role ?? session.user?.role ?? '').trim().toLowerCase();
    const actor = String(
      session.actor ??
      session.username ??
      session.user?.username ??
      session.user?.id ??
      session.userId ??
      'authenticated'
    ).trim();

    const ALLOWED_COMP_WRITE_ROLES = new Set(['admin', 'administrator', 'engineer', 'publisher']);
    const isAdminFlag = session.user?.is_admin === true || session.user?.is_admin === 1;
    if (isMutating && !isAdminFlag && (!role || READONLY_ROLES.has(role) || !ALLOWED_COMP_WRITE_ROLES.has(role))) {
      throw createHttpError(403, 'Forbidden: read-only or non-engineering role cannot modify component library resources.', {
        code: 'FORBIDDEN',
      });
    }

    return { authenticated: true, role, actor };
  }

  // Standalone / unit-test mode without host session resolver
  const headerRole = resolveStandaloneHeaderRole(req);
  if (isMutating && READONLY_ROLES.has(headerRole)) {
    throw createHttpError(403, 'Forbidden: viewer role is read-only and cannot modify component library resources.', {
      code: 'FORBIDDEN',
    });
  }

  return headerRole ? { role: headerRole, actor: 'standalone' } : undefined;
}

function parseOptionalBool(value) {
  if (value === null || value === undefined || value === '') return undefined;
  const s = String(value).trim().toLowerCase();
  if (s === 'true' || s === '1') return true;
  if (s === 'false' || s === '0') return false;
  return undefined;
}

function sendError(res, error) {
  if (!res || res.writableEnded || res.destroyed) return;
  const status = Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599
    ? error.status
    : 500;
  const payload = {
    ok: false,
    error: status >= 500 ? 'Internal server error.' : String(error?.message || error || 'Request failed.').slice(0, 600),
  };
  if (status < 500 && error?.code) payload.code = error.code;
  if (status < 500 && error?.references !== undefined) payload.references = error.references;
  if (error?.maxBytes !== undefined) payload.maxBytes = error.maxBytes;
  if (error?.actualBytes !== undefined) payload.actualBytes = error.actualBytes;
  sendJson(res, status, payload);
}

function sendAssetResponse(req, res, asset) {
  const etag = `"${asset.sha256}"`;
  const ifNoneMatch = String(req?.headers?.['if-none-match'] || '').trim();

  res.setHeader('ETag', etag);
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Type', asset.mimeType);
  if (asset.isSvg) {
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
  }

  if (ifNoneMatch && (ifNoneMatch === etag || ifNoneMatch === `W/${etag}` || ifNoneMatch === '*')) {
    res.statusCode = 304;
    res.end();
    return;
  }

  res.statusCode = 200;
  res.setHeader('Content-Length', asset.byteLength);
  res.end(asset.buffer);
}

/**
 * Create the HTTP request handler for the Component Library.
 * Handles both mounted (/api/component-library/*) and standalone (/*) paths.
 *
 * @param {any} service
 * @param {{ templateService?: any, resolveSession?: ((req: any) => any) | null }} [options]
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse, subPathOrPathname?: string, parsedUrl?: URL) => Promise<boolean>}
 */
export function createComponentLibraryHandler(service, { templateService = null, resolveSession = null } = {}) {
  return async function handleHttp(req, res, subPathOrPathname, parsedUrl) {
    const method = (req.method || 'GET').toUpperCase();
    const url = parsedUrl instanceof URL
      ? parsedUrl
      : new URL(req.url || '/', 'http://localhost');

    // Inspect raw request path BEFORE URL normalization so /assets/3d/../../secret is strictly caught as 400
    const rawReqPath = getRawRequestPath(req, subPathOrPathname || url.pathname);
    const rawSubPath = stripMountPrefix(rawReqPath);
    if (rawSubPath.startsWith('/assets/') && hasPathTraversalAttempt(rawSubPath)) {
      sendJson(res, 400, {
        ok: false,
        error: 'Invalid asset path: path traversal or disallowed encoding detected.',
        code: 'INVALID_ASSET_PATH',
      });
      return true;
    }

    const effectivePath = stripMountPrefix(subPathOrPathname || url.pathname);
    const cleanPath = effectivePath.length > 1 && effectivePath.endsWith('/')
      ? effectivePath.slice(0, -1)
      : (effectivePath || '/');

    try {
      const isMutating = MUTATING_METHODS.has(method);
      const authCtx = await resolveRequestAuthContext(req, { resolveSession, isMutating });

      // GET /health
      if (cleanPath === '/health') {
        if (method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
          return true;
        }
        sendJson(res, 200, service.health());
        return true;
      }

      // GET /categories
      if (cleanPath === '/categories') {
        if (method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
          return true;
        }
        const categories = service.listCategories();
        sendJson(res, 200, { ok: true, categories });
        return true;
      }

      // GET /search
      if (cleanPath === '/search') {
        if (method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
          return true;
        }
        const params = url.searchParams;
        const { limit, offset } = parsePagination(url, { defaultLimit: 50, maxLimit: 500 });
        const result = service.searchComponents({
          q: params.get('q') || '',
          category: params.get('category') || '',
          isaRole: params.get('isaRole') || params.get('isa_role') || '',
          has3d: parseOptionalBool(params.get('has3d')),
          has2d: parseOptionalBool(params.get('has2d')),
          status: params.get('status') || '',
          limit,
          offset,
        });
        sendJson(res, 200, { ok: true, ...result });
        return true;
      }

      // GET /components & POST /components
      if (cleanPath === '/components') {
        if (method === 'GET') {
          const params = url.searchParams;
          const { limit, offset } = parsePagination(url, { defaultLimit: 50, maxLimit: 500 });
          const result = service.listComponents({
            q: params.get('q') || '',
            category: params.get('category') || '',
            isaRole: params.get('isaRole') || params.get('isa_role') || '',
            has3d: parseOptionalBool(params.get('has3d')),
            has2d: parseOptionalBool(params.get('has2d')),
            status: params.get('status') || '',
            limit,
            offset,
          });
          sendJson(res, 200, { ok: true, ...result });
          return true;
        }

        if (method === 'POST') {
          const body = await readJsonBody(req);
          const component = service.createComponent(body, authCtx);
          sendJson(res, 201, { ok: true, component });
          return true;
        }

        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }

      // GET /components/:id/usage
      const usageMatch = cleanPath.match(/^\/components\/([^/]+)\/usage$/);
      if (usageMatch) {
        if (method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
          return true;
        }
        const idOrSlug = safeDecodeURIComponent(usageMatch[1], 'component identifier');
        const result = await service.getComponentUsage(idOrSlug);
        sendJson(res, 200, result);
        return true;
      }

      // POST /components/:id/assets
      const uploadMatch = cleanPath.match(/^\/components\/([^/]+)\/assets$/);
      if (uploadMatch) {
        if (method !== 'POST') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
          return true;
        }
        const idOrSlug = safeDecodeURIComponent(uploadMatch[1], 'component identifier');
        const body = await readJsonBody(req, MAX_ASSET_JSON_BODY_BYTES);
        const result = service.uploadComponentAsset(
          idOrSlug,
          {
            kind: body?.kind,
            filename: body?.filename,
            contentBase64: body?.contentBase64,
            autoExtract: body?.autoExtract !== false,
          },
          authCtx
        );
        sendJson(res, 200, { ok: true, ...result });
        return true;
      }

      // GET / PUT / PATCH / DELETE /components/:id
      const compMatch = cleanPath.match(/^\/components\/([^/]+)$/);
      if (compMatch) {
        const idOrSlug = safeDecodeURIComponent(compMatch[1], 'component identifier');

        if (method === 'GET') {
          const component = service.getComponent(idOrSlug);
          sendJson(res, 200, { ok: true, component });
          return true;
        }

        if (method === 'PUT' || method === 'PATCH') {
          const body = await readJsonBody(req);
          const component = service.updateComponent(idOrSlug, body, authCtx);
          sendJson(res, 200, { ok: true, component });
          return true;
        }

        if (method === 'DELETE') {
          const force = parseOptionalBool(url.searchParams.get('force')) === true;
          const result = await service.deleteComponent(idOrSlug, { force }, authCtx);
          sendJson(res, 200, { ok: true, ...result });
          return true;
        }

        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }

      // Plant Templates CRUD: /templates & /templates/:id
      if (templateService && cleanPath === '/templates') {
        if (method === 'GET') {
          const params = url.searchParams;
          const { limit, offset } = parsePagination(url, { defaultLimit: 250, maxLimit: 500 });
          const result = templateService.listTemplates({
            category: params.get('category') || '',
            q: params.get('q') || '',
            limit,
            offset,
          });
          sendJson(res, 200, { ok: true, ...result, templates: result.items });
          return true;
        }

        if (method === 'POST') {
          const body = await readJsonBody(req);
          const template = templateService.createTemplate(body, authCtx);
          sendJson(res, 201, { ok: true, template });
          return true;
        }

        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }

      const tplMatch = templateService ? cleanPath.match(/^\/templates\/([^/]+)$/) : null;
      if (tplMatch) {
        const idOrSlug = safeDecodeURIComponent(tplMatch[1], 'template identifier');

        if (method === 'GET') {
          const template = templateService.getTemplate(idOrSlug);
          sendJson(res, 200, { ok: true, template });
          return true;
        }

        if (method === 'PUT' || method === 'PATCH') {
          const body = await readJsonBody(req);
          const template = templateService.updateTemplate(idOrSlug, body, authCtx);
          sendJson(res, 200, { ok: true, template });
          return true;
        }

        if (method === 'DELETE') {
          const result = templateService.deleteTemplate(idOrSlug, authCtx);
          sendJson(res, 200, { ok: true, ...result });
          return true;
        }

        sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
        return true;
      }

      // GET /assets/:kind/:sha256 (reject malformed / multi-segment / traversal asset paths as 400)
      if (cleanPath.startsWith('/assets/')) {
        if (method !== 'GET' && method !== 'HEAD') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
          return true;
        }
        const rest = cleanPath.slice('/assets/'.length);
        const parts = rest.split('/');
        if (parts.length !== 2 || !parts[0] || !parts[1]) {
          sendJson(res, 400, {
            ok: false,
            error: 'Invalid asset URL format. Expected /assets/:kind/:sha256.',
            code: 'INVALID_ASSET_PATH',
          });
          return true;
        }
        const kind = safeDecodeURIComponent(parts[0], 'asset kind');
        const rawSha = safeDecodeURIComponent(parts[1], 'asset digest');
        // Allow optional known extension suffix (e.g. <sha256>.glb) only when base is strict 64-hex
        const shaCandidate = rawSha.replace(/\.(glb|svg|png|jpg|webp)$/i, '');
        const asset = service.getAssetBinary(kind, shaCandidate);
        if (method === 'HEAD') {
          res.statusCode = 200;
          res.setHeader('ETag', `"${asset.sha256}"`);
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          res.setHeader('X-Content-Type-Options', 'nosniff');
          res.setHeader('Content-Type', asset.mimeType);
          res.setHeader('Content-Length', asset.byteLength);
          if (asset.isSvg) {
            res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
          }
          res.end();
          return true;
        }
        sendAssetResponse(req, res, asset);
        return true;
      }

      return false;
    } catch (error) {
      sendError(res, error);
      return true;
    }
  };
}

/**
 * Instantiate the complete Component Library module (DB + AssetStore + Repositories + Starter Seeds + Services + HTTP + MCP).
 *
 * @param {{
 *   dataDir?: string,
 *   dbPath?: string,
 *   checkComponentUsage?: ((componentId: string, component?: any) => any) | null,
 *   resolveSession?: ((req: any) => any) | null,
 *   seedStarters?: boolean,
 * }} [options]
 */
export function createComponentLibraryModule({
  dataDir,
  dbPath,
  checkComponentUsage = null,
  resolveSession = null,
  seedStarters = true,
} = {}) {
  const componentDb = createComponentDb({ dataDir, dbPath });
  const assetStore = createAssetStore({ dataDir: componentDb.dataDir });
  const repository = createComponentRepository({ componentDb, assetStore });
  const templateRepository = createTemplateRepository({ componentDb });

  let seedResult = { seeded: false, reason: 'disabled', count: 0 };
  let automationSeedResult = { seeded: false, reason: 'disabled', count: 0 };
  let templateSeedResult = { seeded: false, reason: 'disabled', count: 0 };
  let flagshipTemplateSeedResult = { seeded: false, reason: 'disabled', count: 0 };
  let flagshipTemplateRefreshResult = { refreshed: false, reason: 'disabled', count: 0 };
  let flagshipZoneTemplatesSeedResult = { seeded: false, reason: 'disabled', count: 0 };
  let flagshipZoneTemplatesRefreshResult = { refreshed: false, reason: 'disabled', count: 0 };
  let gazipurTemplatesSeedResult = { seeded: false, reason: 'disabled', count: 0 };
  if (seedStarters !== false) {
    seedResult = repository.seedStarterCatalogIfEmpty({
      seedKey: STARTER_CATALOG_SEED_KEY,
      version: STARTER_CATALOG_VERSION,
      categories: STARTER_CATEGORIES,
      components: STARTER_COMPONENTS,
      legacyIds: LEGACY_STARTER_COMPONENT_IDS,
    });
    automationSeedResult = repository.seedStarterCatalogIfEmpty({
      seedKey: AUTOMATION_CATALOG_SEED_KEY,
      version: AUTOMATION_CATALOG_VERSION,
      categories: [CONTROL_AUTOMATION_CATEGORY],
      components: AUTOMATION_COMPONENTS,
      legacyIds: [],
    });
    repository.refreshStarterComponentsIfNeeded({
      seedKey: AUTOMATION_SERVODRIVE_MOTOR_PATCH_KEY,
      version: AUTOMATION_CATALOG_VERSION,
      components: AUTOMATION_COMPONENTS.filter((c) => c.isaRole === 'servodrive'),
    });
    templateSeedResult = templateRepository.seedStarterTemplatesIfEmpty({
      seedKey: STARTER_TEMPLATES_SEED_KEY,
      version: STARTER_TEMPLATES_VERSION,
      templates: STARTER_PLANT_TEMPLATES,
      legacyIds: LEGACY_STARTER_TEMPLATE_IDS,
    });
    flagshipTemplateSeedResult = templateRepository.seedStarterTemplatesIfEmpty({
      seedKey: FLAGSHIP_65_TEMPLATE_SEED_KEY,
      version: FLAGSHIP_65_TEMPLATE_VERSION,
      templates: FLAGSHIP_65_PLANT_TEMPLATES,
      legacyIds: [],
    });
    flagshipTemplateRefreshResult = templateRepository.refreshStarterTemplatesIfNeeded({
      seedKey: FLAGSHIP_65_TEMPLATE_REFRESH_KEY,
      version: FLAGSHIP_65_TEMPLATE_VERSION,
      templates: FLAGSHIP_65_PLANT_TEMPLATES,
    });
    flagshipZoneTemplatesSeedResult = templateRepository.seedStarterTemplatesIfEmpty({
      seedKey: FLAGSHIP_65_ZONE_TEMPLATES_SEED_KEY,
      version: FLAGSHIP_65_ZONE_TEMPLATES_VERSION,
      templates: FLAGSHIP_65_ZONE_TEMPLATES,
      legacyIds: [],
    });
    flagshipZoneTemplatesRefreshResult = templateRepository.refreshStarterTemplatesIfNeeded({
      seedKey: FLAGSHIP_65_ZONE_TEMPLATES_REFRESH_KEY,
      version: FLAGSHIP_65_ZONE_TEMPLATES_VERSION,
      templates: FLAGSHIP_65_ZONE_TEMPLATES,
    });
    gazipurTemplatesSeedResult = templateRepository.seedStarterTemplatesIfEmpty({
      seedKey: GAZIPUR_TEMPLATES_SEED_KEY,
      version: GAZIPUR_TEMPLATES_VERSION,
      templates: GAZIPUR_PLANT_TEMPLATES,
      legacyIds: [],
    });
  }

  const service = createComponentService({
    repository,
    assetStore,
    componentDb,
    checkComponentUsage,
    version: MANIFEST.version,
  });

  const templateService = createTemplateService({
    repository: templateRepository,
  });

  const handleHttp = createComponentLibraryHandler(service, {
    templateService,
    resolveSession,
  });
  const mcpTools = createComponentLibraryMcpTools(service, { templateService });

  return {
    id: MANIFEST.id,
    manifest: MANIFEST,
    dataDir: componentDb.dataDir,
    dbPath: componentDb.dbPath,
    seedResult,
    automationSeedResult,
    templateSeedResult,
    flagshipTemplateSeedResult,
    flagshipTemplateRefreshResult,
    flagshipZoneTemplatesSeedResult,
    flagshipZoneTemplatesRefreshResult,
    gazipurTemplatesSeedResult,
    db: componentDb,
    assetStore,
    repository,
    templateRepository,
    service,
    templateService,
    mcpTools,
    handleHttp,
    handle: handleHttp,
    close() {
      service.close();
    },
  };
}
