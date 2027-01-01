// Composition Root for Enterprise Ask AI Module (`modules/ask-ai/service.mjs`).
// Compatible with `modules/_core/registry.mjs` (`createModule(deps)`) AND direct PG16 enterprise mounting.
// Wires Hexagonal Ports & Adapters cleanly:
//   - SecretPort: SecretAdapter (AES-256-GCM installation key or RUNTIME_ENCRYPTION_MASTER_KEY)
//   - ModelPort:  ModelHttpAdapter (fixed HTTPS OpenAI/Gemini + optional allowlisted local endpoint)
//   - DataPort:   Dedicated SqliteDataAdapter (`ask-ai.sqlite`) OR PgDataAdapter (PG16 enterprise)
//                 strictly routed by `dbEngine` with zero cross-engine conflicts
//   - AuthPort:   mod_auth RBAC OR open local admin in Builder/Standalone mode (no PIN gate)
//   - AuditPort:  PG mod_events tamper-evident audit (PG mode only) + tagBus + host onAudit (zero secrets logged!)

import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { createModelHttpAdapter } from './adapters/modelHttpAdapter.mjs';
import { createPgDataAdapter } from './adapters/pgDataAdapter.mjs';
import { createSecretAdapter } from './adapters/secretAdapter.mjs';
import { createSqliteDataAdapter } from './adapters/sqliteDataAdapter.mjs';
import { AskAiError, isUuid, redactSecrets } from './domain/errors.mjs';
import { createAskAiHttpHandler } from './transport/http.mjs';

const MANIFEST = JSON.parse(
  readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'),
);

const ADMIN_SESSION_TTL_MS = 4 * 60 * 60 * 1000;

function normalizeDbEngine(raw) {
  if (typeof raw !== 'string') return null;
  const v = raw.trim().toLowerCase();
  if (!v) return null;
  if (v === 'sqlite' || v === 'sqlite3' || v === 'local') return 'sqlite';
  if (v === 'postgres' || v === 'postgresql' || v === 'pg') return 'postgres';
  return null;
}

/**
 * Sanitize audit metadata removing secret/credential keys while PRESERVING
 * token-usage counters (`promptTokens`, `completionTokens`, `totalTokens`).
 */
const SECRET_KEY_RE =
  /^(?:api[_-]?key|secret|password|passwd|encrypted[_a-z]*|token|auth[_-]?token|admin[_-]?token|session[_-]?token|access[_-]?token|refresh[_-]?token|bearer|private[_-]?key|master[_-]?key)$/i;

function sanitizeAuditMetadata(obj) {
  if (obj === null || obj === undefined) return {};
  if (typeof obj === 'string') return redactSecrets(obj);
  if (typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(sanitizeAuditMetadata);
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (SECRET_KEY_RE.test(k)) continue;
    out[k] = sanitizeAuditMetadata(v);
  }
  return out;
}

/**
 * Create the default AuthPort adapter supporting:
 * 1. Host / `mod_auth` RBAC user session (`req.authUser`)
 * 2. Fail-closed anonymous rejection when `requireModAuth === true`
 * 3. Builder & Standalone mode (`requireModAuth === false`): open local admin actor directly —
 *    NO PIN, NO `ask-ai-admin.token` file creation, NO `X-Ask-AI-Admin-Token` required.
 */
function createDefaultAuthAdapter({
  requireModAuth = false,
  pgRuntime = null,
} = {}) {
  async function resolveActor(req) {
    // 1. Host / mod_auth / standalone rbac-admin / builderSession authenticated user
    const isBuilderSession =
      !(req?.authUser && typeof req.authUser === 'object') &&
      !(req?.rbacSession?.authenticated && req.rbacSession?.user && typeof req.rbacSession.user === 'object') &&
      Boolean(req?.builderSession?.authenticated && req.builderSession?.user && typeof req.builderSession.user === 'object');
    const rawUser =
      (req?.authUser && typeof req.authUser === 'object' ? req.authUser : null) ||
      (req?.rbacSession?.authenticated && req.rbacSession?.user && typeof req.rbacSession.user === 'object'
        ? req.rbacSession.user
        : null) ||
      (isBuilderSession ? req.builderSession.user : null);

    if (rawUser) {
      const u = rawUser;
      const isAdmin =
        u.isAdmin === true ||
        u.is_admin === true ||
        u.is_admin === 1 ||
        u.role === 'admin' ||
        u.role === 'ADMIN';
      const userId =
        u.id !== undefined && u.id !== null
          ? String(u.id)
          : u.userId !== undefined && u.userId !== null
            ? String(u.userId)
            : null;
      const username = String(u.username || u.name || userId || 'user');
      const features = Array.isArray(u.features)
        ? u.features
        : Array.isArray(u.featurePermissions)
          ? u.featurePermissions
          : null;
      const allowedDeviceIds = Array.isArray(u.allowedDeviceIds)
        ? u.allowedDeviceIds
        : Array.isArray(u.allowed_device_ids)
          ? u.allowed_device_ids
          : null;
      const allowedTagIds = Array.isArray(u.allowedTagIds) ? u.allowedTagIds : null;
      const allowedTagKeys = Array.isArray(u.allowedTagKeys) ? u.allowedTagKeys : null;
      const projectId =
        typeof (u.projectId ?? u.project_id) === 'string' && String(u.projectId ?? u.project_id).trim()
          ? String(u.projectId ?? u.project_id).trim()
          : null;
      const allowedProjectIds = Array.isArray(u.allowedProjectIds)
        ? u.allowedProjectIds.map((p) => String(p).trim()).filter(Boolean)
        : null;
      return {
        authenticated: true,
        isAdmin,
        userId,
        username,
        features,
        allowedDeviceIds,
        allowedTagIds,
        allowedTagKeys,
        projectId,
        allowedProjectIds,
        rateKey: `user:${userId || username}`,
        authMode: isBuilderSession ? 'builder_session' : 'mod_auth',
      };
    }

    // 2. If mod_auth is strictly required, fail closed when no authenticated session exists
    if (requireModAuth) {
      return {
        authenticated: false,
        isAdmin: false,
        userId: null,
        username: 'anonymous',
        features: [],
        allowedDeviceIds: [],
        allowedTagIds: [],
        allowedTagKeys: [],
        rateKey: `anon:${req?.socket?.remoteAddress || 'loopback'}`,
        authMode: 'mod_auth',
      };
    }

    // 3. Builder & Standalone mode (unscoped local): open local admin directly (no PIN gate)
    const ip = String(req?.socket?.remoteAddress || 'loopback');
    return {
      authenticated: true,
      isAdmin: true,
      userId: null,
      username: 'local-admin',
      features: ['*'],
      allowedDeviceIds: null,
      allowedTagIds: null,
      allowedTagKeys: null,
      rateKey: `ip:${ip}`,
      authMode: 'standalone_open',
    };
  }

  /**
   * Contract-compliant admin session hook (blocked when mod_auth is strictly required;
   * no-op when open local mode is active — never creates any disk token file).
   */
  async function createAdminSession() {
    if (requireModAuth) {
      throw new AskAiError(
        'AUTH_REQUIRED',
        'Standalone admin session exchange is disabled when mod_auth RBAC is enabled.',
        403,
      );
    }
    const nowMs = Date.now();
    const token = `askai_adm_${crypto.randomBytes(24).toString('hex')}`;
    return {
      token,
      expiresAtMs: nowMs + ADMIN_SESSION_TTL_MS,
      pinRequired: false,
    };
  }

  /**
   * Contract-compliant cleanup hook (never creates or removes any admin token file).
   */
  async function clearAdminSessions() {
    return { sessionsCleared: true, tokenFileRemoved: false };
  }

  return {
    resolveActor,
    createAdminSession,
    clearAdminSessions,
    _pgAuthActive: Boolean(pgRuntime?.repos?.auth),
  };
}

/**
 * Create the default AuditPort adapter forwarding sanitized immutable audit events
 * to PG `mod_events` (only when PG engine is active), `tagBus`, and/or host `onAudit` callback.
 */
function normalizePgAuditResult(raw) {
  const s = String(raw || 'OK').trim().toUpperCase();
  if (s === 'OK' || s === 'SUCCESS' || s === 'PASSED') return 'OK';
  if (s === 'DENIED' || s === 'REFUSED' || s === 'FORBIDDEN' || s === 'UNAUTHORIZED') return 'DENIED';
  return 'ERROR';
}

function createDefaultAuditAdapter({ pgRuntime = null, tagBus = null, tagBusProjectId = null, onAudit = null } = {}) {
  async function record(entry) {
    if (!entry || typeof entry !== 'object') return;
    const action = String(entry.action || 'ASK_AI_EVENT');
    const detail = redactSecrets(entry.detail || '');
    const result = String(entry.result || 'OK');
    const pgResult = normalizePgAuditResult(result);
    const projectId = entry.projectId ? String(entry.projectId) : null;
    const busProjectId =
      typeof tagBusProjectId === 'string' && tagBusProjectId.trim()
        ? tagBusProjectId.trim()
        : projectId;
    const actor = entry.actor || {};
    const actorUuid = isUuid(actor.userId) ? actor.userId : null;
    const metadata = sanitizeAuditMetadata(entry.metadata || {});

    if (pgRuntime && typeof pgRuntime.emitAudit === 'function') {
      try {
        await pgRuntime.emitAudit({
          ...(projectId ? { projectId } : {}),
          moduleKey: 'mod_ngx_ai',
          category: 'AI_ASSISTANT',
          action,
          actorUserId: actorUuid,
          actorNameSnapshot: String(actor.username || (actor.isAdmin ? 'admin' : 'operator')),
          targetType: 'ask_ai',
          targetId: projectId,
          result: pgResult,
          reasonText: detail.slice(0, 500),
          afterJson: metadata,
        });
      } catch {
        // Never allow audit sink failures to crash Ask AI requests.
      }
    }

    if (tagBus && typeof tagBus.emitEvent === 'function' && busProjectId) {
      try {
        tagBus.emitEvent(busProjectId, {
          category: 'AI_ASSISTANT',
          action,
          actor: String(actor.username || (actor.isAdmin ? 'admin' : 'operator')),
          source: 'ask-ai',
          target: busProjectId,
          detail,
          metadata,
        });
      } catch {
        // Ignore tagBus audit emission errors.
      }
    }

    if (typeof onAudit === 'function') {
      try {
        onAudit({
          projectId,
          action,
          result,
          actor: String(actor.username || (actor.isAdmin ? 'admin' : 'operator')),
          detail,
          metadata,
          tsMs: Date.now(),
        });
      } catch {
        // Ignore host onAudit errors.
      }
    }
  }

  return { record };
}

/**
 * Standard module factory expected by `modules/_core/registry.mjs` and enterprise PG runtime.
 */
export function createModule(deps = {}) {
  const {
    runtimeDb = null,
    tagBus = null,
    entitlements = null,
    getProjectComm = null,
    getProjectMeta = null,
    mode = 'builder',
    runtimeProjectId = null,
    projectIdAlias = null,
    tagBusProjectId = null,
    dataDir = null,
    privateDir = null,
    askAiDbPath = null,
    dbEngine = null,
    featureConfig = null,
    masterKey = process.env.RUNTIME_ENCRYPTION_MASTER_KEY || null,
    pgRuntime = null,
    pgPool = null,
    pgConfig = null,
    ngxAiRepo = null,
    fetcher = fetch,
    localEndpoint = process.env.ASK_AI_LOCAL_ENDPOINT || null,
    localHostAllowlist = (process.env.ASK_AI_LOCAL_HOST_ALLOWLIST || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    requireModAuth = false,
    onAudit = null,
    maxGlobalConcurrency,
    maxActorConcurrency,
    rateLimitPerMinute,
  } = deps;

  const resolvedPrivateDir = privateDir
    ? path.resolve(privateDir)
    : dataDir
      ? path.join(path.resolve(dataDir), 'private')
      : runtimeDb?.dbPath && String(runtimeDb.dbPath).trim() !== ':memory:'
        ? path.join(path.dirname(runtimeDb.dbPath), 'private')
        : path.join(process.cwd(), 'data', 'private');

  const secretPort =
    deps.secretPort ||
    createSecretAdapter({
      privateDir: resolvedPrivateDir,
      masterKey,
    });

  const modelPort =
    deps.modelPort ||
    createModelHttpAdapter({
      fetcher,
      localEndpoint,
      localHostAllowlist,
    });

  // Strict dbEngine routing (zero cross-engine conflicts):
  // - explicit 'sqlite' -> ALWAYS dedicated SQLite adapter, NEVER touches PG
  // - explicit 'postgres' -> PG adapter if connected, else safe SQLite fallback with pgUnavailable: true
  // - omitted -> legacy inference from PG deps
  const requestedEngine = normalizeDbEngine(dbEngine ?? featureConfig?.askAi?.dbEngine ?? null);
  const hasPgDeps = Boolean(pgRuntime || pgPool || pgConfig);
  const effectiveEngine = requestedEngine ?? (hasPgDeps ? 'postgres' : 'sqlite');
  const pgUnavailable = effectiveEngine === 'postgres' && !hasPgDeps;
  const resolvedTagBusProjectId = tagBusProjectId || projectIdAlias || null;

  let dataPort;
  if (deps.dataPort) {
    dataPort = deps.dataPort;
  } else if (effectiveEngine === 'sqlite') {
    dataPort = createSqliteDataAdapter({
      runtimeDb,
      secretPort,
      dataDir,
      askAiDbPath,
      tagBus,
      tagBusProjectId: resolvedTagBusProjectId,
      entitlements,
      getProjectComm,
      getProjectMeta,
    });
  } else if (hasPgDeps) {
    dataPort = createPgDataAdapter({
      pgRuntime,
      pgPool,
      pgConfig,
      ngxAiRepo,
      secretPort,
      tagBus,
      tagBusProjectId: resolvedTagBusProjectId,
    });
  } else {
    // PostgreSQL requested in config but PG server is not connected yet:
    // boot safely on dedicated SQLite so the SCADA server never crashes,
    // while flagging `configuredDbEngine: 'postgres'` and `pgUnavailable: true`.
    dataPort = createSqliteDataAdapter({
      runtimeDb,
      secretPort,
      dataDir,
      askAiDbPath,
      tagBus,
      tagBusProjectId: resolvedTagBusProjectId,
      entitlements,
      getProjectComm,
      getProjectMeta,
    });
  }

  if (!deps.dataPort && dataPort && typeof dataPort === 'object') {
    dataPort = {
      ...dataPort,
      getConfiguredDbEngine: () => effectiveEngine,
      isPgUnavailable: () => pgUnavailable,
    };
  }

  const effectivePgRuntime = effectiveEngine === 'postgres' ? pgRuntime : null;

  const authPort =
    deps.authPort ||
    createDefaultAuthAdapter({
      requireModAuth,
      pgRuntime: effectivePgRuntime,
    });

  const auditPort =
    deps.auditPort ||
    createDefaultAuditAdapter({
      pgRuntime: effectivePgRuntime,
      tagBus,
      tagBusProjectId: resolvedTagBusProjectId,
      onAudit,
    });

  const allowLocalProvider = Boolean(modelPort.allowLocalProvider);
  const defaultProjectId = runtimeProjectId || effectivePgRuntime?.projectId || null;

  const handleHttp = createAskAiHttpHandler({
    dataPort,
    modelPort,
    secretPort,
    authPort,
    auditPort,
    defaultProjectId,
    projectIdAlias: projectIdAlias || null,
    allowLocalProvider,
    configuredDbEngine: effectiveEngine,
    pgUnavailable,
    maxGlobalConcurrency,
    maxActorConcurrency,
    rateLimitPerMinute,
  });

  let started = false;

  async function start() {
    started = true;
  }

  async function stop() {
    started = false;
    if (typeof dataPort.close === 'function') {
      await dataPort.close();
    }
  }

  return {
    id: MANIFEST.id,
    manifest: MANIFEST,
    mode,
    dataMode: dataPort.getMode(),
    configuredDbEngine: effectiveEngine,
    pgUnavailable,
    runtimeProjectId: defaultProjectId,
    isStarted: () => started,
    start,
    stop,
    handleHttp,
    ports: {
      dataPort,
      modelPort,
      secretPort,
      authPort,
      auditPort,
    },
  };
}

export default createModule;
