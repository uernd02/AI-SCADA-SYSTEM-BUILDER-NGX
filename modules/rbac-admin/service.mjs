// Application service & cryptography layer for MERGE AI SCADA Per-Project & Standalone RBAC Admin module.
// Strictly uses Node.js built-ins ONLY (node:crypto, node:fs, node:path, node:url, node:util)
// plus local domain/repository/http layers and ../_core/httpUtils.mjs.
// ZERO sibling feature module imports, ZERO SQL strings, ZERO raw secret leaks.

import {
  createHash,
  randomBytes,
  randomUUID,
  scrypt as scryptCallback,
  timingSafeEqual,
} from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { createHttpError } from '../_core/httpUtils.mjs';
import {
  ADMIN_ONLY_FEATURES,
  ALL_FEATURE_IDS,
  DEFAULT_ADMIN_PASSWORD,
  DEFAULT_ADMIN_ROLE_NAME,
  DEFAULT_ADMIN_USERNAME,
  FEATURE_CATALOG,
  LOGIN_IP_RATE_LIMIT_MAX_ATTEMPTS,
  LOGIN_RATE_LIMIT_MAX_ATTEMPTS,
  LOGIN_RATE_LIMIT_WINDOW_MS,
  PASSWORD_MAX_LENGTH,
  PASSWORD_RATE_LIMIT_MAX_ATTEMPTS,
  PASSWORD_RATE_LIMIT_WINDOW_MS,
  RATE_LIMIT_MAX_ENTRIES,
  RATE_LIMIT_PRUNE_INTERVAL_MS,
  SEEDED_ROLES,
  SESSION_TTL_MS,
  USERNAME_MAX_LENGTH,
  canDevice,
  canFeature,
  evaluateRateLimitWindow,
  extractProjectDevices,
  makeIpRateLimitKey,
  makeLoginRateLimitKey,
  makePasswordRateLimitKey,
  normalizeActiveFlag,
  normalizeDevicePermissions,
  normalizeFeaturePermissions,
  normalizeProjectId,
  normalizeRoleDescription,
  normalizeRoleName,
  normalizeUsername,
  parseJsonStringArray,
  toSafeRole,
  toSafeUser,
  validateLogoDataUrl,
  validatePasswordPolicy,
} from './domain.mjs';
import { createRbacAdminRepository } from './repository.mjs';
import {
  createRbacAdminHttpHandler,
  extractSessionTokenFromRequest,
} from './http.mjs';

const scryptAsync = promisify(scryptCallback);

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const MANIFEST = JSON.parse(readFileSync(path.join(MODULE_DIR, 'manifest.json'), 'utf8'));

const SCRYPT_KEYLEN = 64;
const SCRYPT_SALT_BYTES = 16;
const SCRYPT_OPTIONS = Object.freeze({
  N: 16384,
  r: 8,
  p: 1,
  maxmem: 64 * 1024 * 1024,
});

const SESSION_CLEANUP_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes
const RATE_LIMIT_MAX_WINDOW_MS = Math.max(LOGIN_RATE_LIMIT_WINDOW_MS, PASSWORD_RATE_LIMIT_WINDOW_MS);

async function hashPassword(password) {
  const salt = randomBytes(SCRYPT_SALT_BYTES).toString('hex');
  const derived = await scryptAsync(password, salt, SCRYPT_KEYLEN, SCRYPT_OPTIONS);
  return `scrypt$${salt}$${Buffer.from(derived).toString('hex')}`;
}

async function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const salt = parts[1];
  const expectedHex = parts[2];
  if (!salt || !expectedHex || expectedHex.length !== SCRYPT_KEYLEN * 2 || !/^[0-9a-f]+$/i.test(expectedHex)) {
    return false;
  }
  try {
    const expectedBuf = Buffer.from(expectedHex, 'hex');
    const derived = await scryptAsync(password, salt, SCRYPT_KEYLEN, SCRYPT_OPTIONS);
    const derivedBuf = Buffer.from(derived);
    if (derivedBuf.length !== expectedBuf.length) return false;
    return timingSafeEqual(derivedBuf, expectedBuf);
  } catch {
    return false;
  }
}

function hashSessionToken(rawToken) {
  return createHash('sha256').update(String(rawToken || ''), 'utf8').digest('hex');
}

function generateSessionToken() {
  return randomBytes(32).toString('hex');
}

function deterministicUuidV5(seed) {
  const digest = createHash('sha256').update(String(seed), 'utf8').digest();
  const bytes = Buffer.from(digest.subarray(0, 16));
  bytes[6] = (bytes[6] & 0x0f) | 0x50; // RFC 4122 version 5
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // RFC 4122 variant
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

// Lazily computed async dummy scrypt hash used to equalize timing when a login username does not exist
// (never blocks the Node.js event loop with scryptSync).
let dummyPasswordHashPromise = null;
function getDummyPasswordHash() {
  if (!dummyPasswordHashPromise) {
    dummyPasswordHashPromise = hashPassword('ngx-dummy-timing-equalization-secret');
  }
  return dummyPasswordHashPromise;
}

function isSqliteUniqueConstraintError(err) {
  const msg = String(err?.message || '');
  return msg.includes('UNIQUE constraint failed') || msg.includes('SQLITE_CONSTRAINT_UNIQUE');
}

function isSqliteForeignKeyError(err) {
  const msg = String(err?.message || '');
  return msg.includes('FOREIGN KEY constraint failed') || msg.includes('SQLITE_CONSTRAINT_FOREIGNKEY');
}

/**
 * Create the Per-Project & Standalone RBAC Admin module instance.
 *
 * @param {{
 *   runtimeDb: any,
 *   tagBus?: any,
 *   featureProjectStore?: any,
 *   getProjectComm?: ((projectId: string) => any) | null,
 *   getProjectMeta?: ((projectId: string) => any) | null,
 *   mode?: 'builder' | 'standalone',
 *   runtimeProjectId?: string | null,
 *   onAudit?: ((action: string, detail: string, record?: any) => void) | null,
 * }} deps
 */
export function createModule({
  runtimeDb,
  tagBus = null,
  featureProjectStore = null,
  getProjectComm = null,
  getProjectMeta = null,
  mode = 'builder',
  runtimeProjectId = null,
  onAudit = null,
} = {}) {
  const repo = createRbacAdminRepository({ runtimeDb });

  /** @type {Map<string, number[]>} */
  const rateLimitStore = new Map();
  let lastRateLimitPruneMs = 0;
  let lastSessionCleanupMs = 0;
  /** @type {Map<string, Promise<any>>} */
  const seedingInFlight = new Map();

  function emitAudit(projectId, { category = 'SYSTEM', severity = 'info', action, actor = 'system', target = null, detail = '', metadata = null } = {}) {
    const tsMs = Date.now();
    const record = {
      projectId: String(projectId || runtimeProjectId || ''),
      tsMs,
      timestamp: new Date(tsMs).toISOString(),
      category,
      severity,
      action: String(action || 'RBAC_EVENT'),
      actor: String(actor || 'system'),
      source: 'rbac-admin',
      target: target !== undefined && target !== null ? String(target) : null,
      detail: String(detail || action || ''),
      metadata: metadata && typeof metadata === 'object' ? metadata : null,
    };

    // Prevent duplicate audit entries: when tagBus is provided, its 'audit' event already forwards to onAudit.
    if (tagBus && typeof tagBus.emit === 'function') {
      try {
        tagBus.emit('audit', record);
      } catch {
        // Never allow audit listener errors to break RBAC operations.
      }
    } else if (typeof onAudit === 'function') {
      try {
        onAudit(record.action, record.detail, record);
      } catch {
        // Never allow host audit callback errors to break RBAC operations.
      }
    }
  }

  function maybeCleanupExpiredSessions(nowMs) {
    if ((nowMs - lastSessionCleanupMs) < SESSION_CLEANUP_INTERVAL_MS) return;
    lastSessionCleanupMs = nowMs;
    try {
      repo.deleteExpiredSessions(nowMs);
    } catch {
      // Ignore opportunistic cleanup failure.
    }
  }

  function pruneRateLimitStoreIfNeeded(nowMs) {
    if ((nowMs - lastRateLimitPruneMs) < RATE_LIMIT_PRUNE_INTERVAL_MS) return;
    lastRateLimitPruneMs = nowMs;
    for (const [key, timestamps] of rateLimitStore.entries()) {
      const evalState = evaluateRateLimitWindow(timestamps, nowMs, {
        windowMs: RATE_LIMIT_MAX_WINDOW_MS,
      });
      if (evalState.active.length === 0) {
        rateLimitStore.delete(key);
      } else {
        rateLimitStore.set(key, evalState.active);
      }
    }
  }

  function enforceRateLimitCap(targetKey) {
    if (rateLimitStore.has(targetKey)) return;
    while (rateLimitStore.size >= RATE_LIMIT_MAX_ENTRIES) {
      const oldestKey = rateLimitStore.keys().next().value;
      if (oldestKey === undefined) break;
      rateLimitStore.delete(oldestKey);
    }
  }

  function reserveRateLimitAttempt(buckets, nowMs) {
    pruneRateLimitStoreIfNeeded(nowMs);
    const evaluated = buckets.map((bucket) => ({
      bucket,
      state: evaluateRateLimitWindow(rateLimitStore.get(bucket.key) || [], nowMs, {
        maxAttempts: bucket.maxAttempts,
        windowMs: bucket.windowMs,
      }),
    }));

    let blocked = false;
    let maxRetryAfterSeconds = 0;
    for (const { state } of evaluated) {
      if (state.blocked) {
        blocked = true;
        if (state.retryAfterSeconds > maxRetryAfterSeconds) {
          maxRetryAfterSeconds = state.retryAfterSeconds;
        }
      }
    }

    if (blocked) {
      return { blocked: true, retryAfterSeconds: Math.max(1, maxRetryAfterSeconds), reservedTs: null };
    }

    for (const { bucket, state } of evaluated) {
      enforceRateLimitCap(bucket.key);
      state.active.push(nowMs);
      rateLimitStore.set(bucket.key, state.active);
    }

    return { blocked: false, retryAfterSeconds: 0, reservedTs: nowMs };
  }

  function releaseReservedAttempt(key, reservedTs) {
    const existing = rateLimitStore.get(key);
    if (!Array.isArray(existing) || existing.length === 0) return;
    const idx = existing.lastIndexOf(reservedTs);
    if (idx !== -1) {
      existing.splice(idx, 1);
    }
    if (existing.length === 0) {
      rateLimitStore.delete(key);
    } else {
      rateLimitStore.set(key, existing);
    }
  }

  function clearRateLimitKey(key) {
    rateLimitStore.delete(key);
  }

  async function resolveProjectDevices(projectId) {
    if (typeof getProjectComm !== 'function') return [];
    try {
      const comm = await getProjectComm(projectId);
      return extractProjectDevices(comm);
    } catch {
      return [];
    }
  }

  async function resolveProjectName(projectId) {
    if (typeof getProjectMeta === 'function') {
      try {
        const meta = await getProjectMeta(projectId);
        if (meta && typeof meta === 'object') {
          const name = meta.name || meta.title || meta.projectName;
          if (typeof name === 'string' && name.trim()) {
            return name.trim();
          }
        }
      } catch {
        // Fallback to projectId.
      }
    }
    return String(projectId);
  }

  /**
   * Asynchronously and idempotently ensure a project has its RBAC project record,
   * 4 seeded roles, and default `admin` user.
   * - Never blocks the Node.js event loop (uses async scrypt on libuv threadpool).
   * - In `'builder'` mode, verifies project existence via `getProjectMeta(projectId)` before seeding
   *   so unauthenticated requests with arbitrary projectIds return 404 instead of polluting SQLite.
   * - In `'standalone'` mode, only `runtimeProjectId` is ever seeded.
   * - Existing projects and passwords are NEVER overwritten.
   *
   * @param {string} rawProjectId
   */
  async function ensureProjectSeeded(rawProjectId) {
    const projectId = normalizeProjectId(rawProjectId, runtimeProjectId);

    if (mode === 'standalone' && runtimeProjectId && projectId !== String(runtimeProjectId).trim()) {
      throw createHttpError(403, 'Project scope mismatch in standalone runtime.', { code: 'PROJECT_SCOPE_MISMATCH' });
    }

    const existing = repo.getProject(projectId);
    if (existing) {
      return existing;
    }

    if (mode !== 'standalone' && typeof getProjectMeta === 'function') {
      const meta = await getProjectMeta(projectId);
      if (!meta) {
        throw createHttpError(404, 'Project not found.', { code: 'PROJECT_NOT_FOUND' });
      }
    }

    const existingInFlight = seedingInFlight.get(projectId);
    if (existingInFlight) {
      return existingInFlight;
    }

    const seedPromise = (async () => {
      const nowIso = new Date().toISOString();
      const roleSpecs = SEEDED_ROLES.map((spec) => {
        const roleKey = String(spec.name || '').trim().toLowerCase();
        return {
          id: deterministicUuidV5(`${projectId}:role:${roleKey}`),
          name: spec.name,
          description: spec.description,
          isAdmin: spec.isAdmin,
          seeded: spec.seeded,
        };
      });

      const adminRole = roleSpecs.find((r) => r.isAdmin);
      const adminPasswordHash = await hashPassword(DEFAULT_ADMIN_PASSWORD);

      const { project } = repo.seedProjectIfAbsent({
        projectId,
        nowIso,
        roles: roleSpecs,
        adminUser: {
          id: deterministicUuidV5(`${projectId}:user:${DEFAULT_ADMIN_USERNAME}`),
          username: DEFAULT_ADMIN_USERNAME,
          passwordHash: adminPasswordHash,
          roleId: adminRole.id,
          active: true,
          seeded: true,
          featuresJson: JSON.stringify(ALL_FEATURE_IDS),
          devicesJson: JSON.stringify(['*']),
        },
      });

      return project;
    })();

    seedingInFlight.set(projectId, seedPromise);
    try {
      return await seedPromise;
    } finally {
      seedingInFlight.delete(projectId);
    }
  }

  /**
   * Resolve a raw project session token against SQLite (using SHA-256 hash lookup ONLY)
   * without requiring projectId up-front (used for pre-buffering admin verification on large uploads).
   * Rejects expired sessions and inactive users.
   *
   * @param {string} rawToken
   */
  function resolveSessionAnyProject(rawToken) {
    const token = typeof rawToken === 'string' ? rawToken.trim() : '';
    if (!token || token.length < 32 || token.length > 256) {
      return { authenticated: false, user: null, projectId: null };
    }

    const nowMs = Date.now();
    const tokenHash = hashSessionToken(token);
    const row = repo.getSessionWithUserByHash(tokenHash);
    if (!row) {
      return { authenticated: false, user: null, projectId: null };
    }

    if (Number(row.expires_at_ms) <= nowMs) {
      try {
        repo.deleteSession(tokenHash);
      } catch {
        // Ignore cleanup failure.
      }
      return { authenticated: false, user: null, projectId: null };
    }

    if (Number(row.active) !== 1) {
      try {
        repo.deleteSession(tokenHash);
      } catch {
        // Ignore cleanup failure.
      }
      return { authenticated: false, user: null, projectId: null };
    }

    return {
      authenticated: true,
      user: toSafeUser(row),
      projectId: String(row.session_project_id),
    };
  }

  /**
   * Resolve a raw project session token against SQLite (using SHA-256 hash lookup ONLY).
   * Rejects expired sessions and inactive users.
   *
   * @param {string} rawToken
   * @param {string} rawProjectId
   */
  function resolveSession(rawToken, rawProjectId) {
    const token = typeof rawToken === 'string' ? rawToken.trim() : '';
    if (!token || token.length < 32 || token.length > 256) {
      return { authenticated: false, user: null };
    }

    const projectId = normalizeProjectId(rawProjectId, runtimeProjectId);
    const nowMs = Date.now();
    const tokenHash = hashSessionToken(token);
    const row = repo.getSessionWithUser(tokenHash, projectId);

    if (!row) {
      return { authenticated: false, user: null };
    }

    if (Number(row.expires_at_ms) <= nowMs) {
      try {
        repo.deleteSession(tokenHash);
      } catch {
        // Ignore cleanup failure.
      }
      return { authenticated: false, user: null };
    }

    if (Number(row.active) !== 1) {
      try {
        repo.deleteSession(tokenHash);
      } catch {
        // Ignore cleanup failure.
      }
      return { authenticated: false, user: null };
    }

    // Throttle last_seen_ms updates to avoid unnecessary SQLite writes on rapid polling.
    if ((nowMs - Number(row.last_seen_ms || 0)) >= 60_000) {
      try {
        repo.touchSession(tokenHash, nowMs);
      } catch {
        // Non-fatal touch error.
      }
    }

    return {
      authenticated: true,
      user: toSafeUser(row),
    };
  }

  /**
   * Convenience helper for runtime-server.mjs & host integration to resolve ngx_project_session directly from req.
   *
   * @param {import('node:http').IncomingMessage} req
   * @param {string} [rawProjectId]
   */
  function resolveProjectSessionFromRequest(req, rawProjectId = runtimeProjectId) {
    const pid = rawProjectId ?? runtimeProjectId;
    if (!pid) return { authenticated: false, user: null };
    const token = extractSessionTokenFromRequest(req);
    if (!token) return { authenticated: false, user: null };
    try {
      return resolveSession(token, pid);
    } catch {
      return { authenticated: false, user: null };
    }
  }

  async function listPublicRoles(rawProjectId) {
    const projectId = normalizeProjectId(rawProjectId, runtimeProjectId);
    await ensureProjectSeeded(projectId);
    return repo.listRoles(projectId).map((r) => ({
      id: String(r.id),
      name: String(r.name),
      description: String(r.description || ''),
      is_admin: Boolean(Number(r.is_admin)),
    }));
  }

  /**
   * Return current auth session state, available project roles, and project login logo (auto-seeds valid project on first access).
   *
   * @param {string} rawProjectId
   * @param {string} rawToken
   */
  async function getAuthSession(rawProjectId, rawToken) {
    const projectId = normalizeProjectId(rawProjectId, runtimeProjectId);
    const project = await ensureProjectSeeded(projectId);
    const session = rawToken ? resolveSession(rawToken, projectId) : { authenticated: false, user: null };
    const roles = repo.listRoles(projectId).map((r) => ({
      id: String(r.id),
      name: String(r.name),
      description: String(r.description || ''),
      is_admin: Boolean(Number(r.is_admin)),
    }));
    return {
      authenticated: session.authenticated,
      user: session.user,
      logo: String(project?.login_logo || ''),
      roles,
      projectId,
    };
  }

  /**
   * Authenticate a user for a specific project, enforce dual-bucket sliding-window brute-force rate limits,
   * verify salted scrypt hash via timingSafeEqual, verify selected role against DB assignment, and issue an opaque 32-byte session token (stored as SHA-256 hash).
   */
  async function login(rawProjectId, { username: rawUsername, password: rawPassword, roleId: rawRoleId = '', role: rawRoleName = '', ip = '127.0.0.1', userAgent = '' } = {}) {
    const projectId = normalizeProjectId(rawProjectId, runtimeProjectId);

    const usernameStr = typeof rawUsername === 'string' ? rawUsername.trim() : '';
    const passwordStr = typeof rawPassword === 'string' ? rawPassword : '';
    const requestedRoleId = typeof rawRoleId === 'string' ? rawRoleId.trim() : '';
    const requestedRoleName = typeof rawRoleName === 'string' ? rawRoleName.trim() : '';
    if (!usernameStr || !passwordStr) {
      throw createHttpError(400, 'Username and password are required.', { code: 'MISSING_CREDENTIALS' });
    }
    if (usernameStr.length > USERNAME_MAX_LENGTH || passwordStr.length > PASSWORD_MAX_LENGTH) {
      throw createHttpError(400, 'Invalid username or password format.', { code: 'INVALID_CREDENTIALS_INPUT' });
    }

    const nowMs = Date.now();
    const userRateKey = makeLoginRateLimitKey(ip, projectId, usernameStr);
    const ipRateKey = makeIpRateLimitKey(ip);

    // Reserve attempt synchronously BEFORE any await (ensureProjectSeeded / verifyPassword)
    // to prevent async TOCTOU concurrent burst bypasses.
    const reservation = reserveRateLimitAttempt(
      [
        {
          key: userRateKey,
          maxAttempts: LOGIN_RATE_LIMIT_MAX_ATTEMPTS,
          windowMs: LOGIN_RATE_LIMIT_WINDOW_MS,
        },
        {
          key: ipRateKey,
          maxAttempts: LOGIN_IP_RATE_LIMIT_MAX_ATTEMPTS,
          windowMs: LOGIN_RATE_LIMIT_WINDOW_MS,
        },
      ],
      nowMs
    );

    if (reservation.blocked) {
      emitAudit(projectId, {
        category: 'SYSTEM',
        severity: 'warn',
        action: 'RBAC_LOGIN_RATE_LIMITED',
        actor: usernameStr,
        target: usernameStr,
        detail: `Login blocked by rate limit for "${usernameStr}" from ${ip}.`,
        metadata: { ip, retryAfterSeconds: reservation.retryAfterSeconds },
      });
      throw createHttpError(
        429,
        `Too many failed login attempts. Try again in ${reservation.retryAfterSeconds} seconds.`,
        { code: 'RATE_LIMITED', retryAfterSeconds: reservation.retryAfterSeconds }
      );
    }

    const project = await ensureProjectSeeded(projectId);
    maybeCleanupExpiredSessions(Date.now());

    const userRow = repo.getUserByUsername(projectId, usernameStr);
    if (!userRow) {
      // Equalize timing to mitigate username enumeration.
      await verifyPassword(passwordStr, await getDummyPasswordHash());
      emitAudit(projectId, {
        category: 'SYSTEM',
        severity: 'warn',
        action: 'RBAC_LOGIN_FAILED',
        actor: usernameStr,
        target: usernameStr,
        detail: `Failed login attempt for "${usernameStr}" from ${ip}.`,
        metadata: { ip, reason: 'invalid_credentials' },
      });
      throw createHttpError(401, 'Invalid username or password.', { code: 'INVALID_CREDENTIALS' });
    }

    const passwordValid = await verifyPassword(passwordStr, userRow.password_hash);
    if (!passwordValid) {
      emitAudit(projectId, {
        category: 'SYSTEM',
        severity: 'warn',
        action: 'RBAC_LOGIN_FAILED',
        actor: userRow.username,
        target: userRow.username,
        detail: `Failed login attempt for "${userRow.username}" from ${ip}.`,
        metadata: { ip, reason: 'invalid_credentials' },
      });
      throw createHttpError(401, 'Invalid username or password.', { code: 'INVALID_CREDENTIALS' });
    }

    if (Number(userRow.active) !== 1) {
      emitAudit(projectId, {
        category: 'SYSTEM',
        severity: 'warn',
        action: 'RBAC_LOGIN_FAILED',
        actor: userRow.username,
        target: userRow.username,
        detail: `Login rejected for disabled account "${userRow.username}" from ${ip}.`,
        metadata: { ip, reason: 'account_disabled' },
      });
      throw createHttpError(403, 'This user account is disabled. Contact your project administrator.', { code: 'ACCOUNT_DISABLED' });
    }

    if (requestedRoleId || requestedRoleName) {
      const actualRoleId = String(userRow.role_id || '').trim();
      const actualRoleName = String(userRow.role_name || '').trim();
      const idMatches = requestedRoleId ? actualRoleId === requestedRoleId : true;
      const nameMatches = requestedRoleName
        ? actualRoleName.toLowerCase() === requestedRoleName.toLowerCase()
        : true;
      if (!idMatches || !nameMatches) {
        emitAudit(projectId, {
          category: 'SYSTEM',
          severity: 'warn',
          action: 'RBAC_LOGIN_FAILED',
          actor: userRow.username,
          target: userRow.username,
          detail: `Login rejected for "${userRow.username}" due to role mismatch (selected="${requestedRoleName || requestedRoleId}", assigned="${actualRoleName}").`,
          metadata: { ip, reason: 'role_mismatch', requestedRoleId, requestedRoleName, actualRoleName },
        });
        throw createHttpError(403, 'Selected role does not match your assigned project role.', { code: 'ROLE_MISMATCH' });
      }
    }

    // Clear per-(ip, projectId, username) failure history on login success,
    // and release only this successful attempt's reserved slot from the per-IP aggregate bucket.
    clearRateLimitKey(userRateKey);
    releaseReservedAttempt(ipRateKey, reservation.reservedTs);

    const token = generateSessionToken();
    const tokenHash = hashSessionToken(token);
    const sessionNowMs = Date.now();
    const expiresAtMs = sessionNowMs + SESSION_TTL_MS;

    repo.createSession({
      tokenHash,
      projectId,
      userId: userRow.id,
      createdAtMs: sessionNowMs,
      expiresAtMs,
      lastSeenMs: sessionNowMs,
      ip: String(ip || '').slice(0, 128),
      userAgent: String(userAgent || '').slice(0, 300),
    });

    const safeUser = toSafeUser(userRow);

    emitAudit(projectId, {
      category: 'SYSTEM',
      severity: 'info',
      action: 'RBAC_LOGIN_SUCCESS',
      actor: safeUser.username,
      target: safeUser.username,
      detail: `User "${safeUser.username}" (${safeUser.roleName}) signed in from ${ip}.`,
      metadata: { userId: safeUser.id, roleName: safeUser.roleName, isAdmin: safeUser.is_admin, ip },
    });

    return {
      token,
      user: safeUser,
      logo: String(project?.login_logo || ''),
      projectId,
    };
  }

  /**
   * Revoke a project session token (idempotent).
   */
  function logout(rawToken, { projectId = null, ip = '127.0.0.1' } = {}) {
    const token = typeof rawToken === 'string' ? rawToken.trim() : '';
    if (!token) return { revoked: false };

    const tokenHash = hashSessionToken(token);
    const existingSession = repo.getSessionByHash(tokenHash);
    const revoked = repo.deleteSession(tokenHash);

    if (revoked) {
      const auditProjectId = existingSession?.project_id || projectId || runtimeProjectId || '';
      let actor = 'user';
      if (existingSession?.project_id && existingSession?.user_id) {
        const u = repo.getUserById(existingSession.project_id, existingSession.user_id);
        if (u?.username) actor = u.username;
      }
      if (auditProjectId) {
        emitAudit(auditProjectId, {
          category: 'SYSTEM',
          severity: 'info',
          action: 'RBAC_LOGOUT',
          actor,
          target: actor,
          detail: `User "${actor}" signed out.`,
          metadata: { ip },
        });
      }
    }

    return { revoked };
  }

  /**
   * Change a specific user's password after strictly verifying currentPassword.
   * Rate-limited on failed currentPassword attempts (max 10 / 15 min per (ip, projectId, userId)).
   * Wraps password update + revocation of ALL sessions + optional rotated session creation atomically in runtimeDb.runInTx.
   */
  async function changePassword(
    rawProjectId,
    {
      userId,
      currentPassword,
      newPassword,
      keepToken = null,
      rotateSession = false,
      actor = null,
      ip = '127.0.0.1',
      userAgent = '',
    } = {}
  ) {
    const projectId = normalizeProjectId(rawProjectId, runtimeProjectId);

    if (typeof currentPassword !== 'string' || !currentPassword) {
      throw createHttpError(400, 'currentPassword is required.', { code: 'MISSING_CURRENT_PASSWORD' });
    }
    if (currentPassword.length > PASSWORD_MAX_LENGTH) {
      throw createHttpError(400, 'Current password format is invalid.', { code: 'INVALID_CURRENT_PASSWORD' });
    }
    const validatedNewPassword = validatePasswordPolicy(newPassword, { fieldLabel: 'New password' });

    await ensureProjectSeeded(projectId);

    const userRow = repo.getUserById(projectId, userId);
    if (!userRow || Number(userRow.active) !== 1) {
      throw createHttpError(401, 'Authentication required.', { code: 'UNAUTHORIZED' });
    }

    // Sliding-window rate limit on failed currentPassword attempts (10 / 15m per (ip, projectId, userId)).
    // Reserve synchronously BEFORE await verifyPassword to eliminate async TOCTOU concurrent bursts.
    const pwRateKey = makePasswordRateLimitKey(ip, projectId, userRow.id);
    const pwReservation = reserveRateLimitAttempt(
      [
        {
          key: pwRateKey,
          maxAttempts: PASSWORD_RATE_LIMIT_MAX_ATTEMPTS,
          windowMs: PASSWORD_RATE_LIMIT_WINDOW_MS,
        },
      ],
      Date.now()
    );
    if (pwReservation.blocked) {
      emitAudit(projectId, {
        category: 'SYSTEM',
        severity: 'warn',
        action: 'RBAC_PASSWORD_CHANGE_RATE_LIMITED',
        actor: actor || userRow.username,
        target: userRow.username,
        detail: `Password change blocked by rate limit for "${userRow.username}" from ${ip}.`,
        metadata: { userId: userRow.id, ip, retryAfterSeconds: pwReservation.retryAfterSeconds },
      });
      throw createHttpError(
        429,
        `Too many failed password attempts. Try again in ${pwReservation.retryAfterSeconds} seconds.`,
        { code: 'RATE_LIMITED', retryAfterSeconds: pwReservation.retryAfterSeconds }
      );
    }

    const matches = await verifyPassword(currentPassword, userRow.password_hash);
    if (!matches) {
      emitAudit(projectId, {
        category: 'SYSTEM',
        severity: 'warn',
        action: 'RBAC_PASSWORD_CHANGE_FAILED',
        actor: actor || userRow.username,
        target: userRow.username,
        detail: `Failed password change attempt for "${userRow.username}" from ${ip}.`,
        metadata: { userId: userRow.id, ip, reason: 'invalid_current_password' },
      });
      throw createHttpError(401, 'Current password is incorrect.', { code: 'INVALID_CURRENT_PASSWORD' });
    }

    clearRateLimitKey(pwRateKey);

    const newHash = await hashPassword(validatedNewPassword);
    const nowIso = new Date().toISOString();
    const shouldRotate = Boolean(rotateSession || keepToken);
    const rotatedToken = shouldRotate ? generateSessionToken() : null;
    const rotatedTokenHash = rotatedToken ? hashSessionToken(rotatedToken) : null;
    const sessionNowMs = Date.now();
    const expiresAtMs = sessionNowMs + SESSION_TTL_MS;

    runtimeDb.runInTx(() => {
      repo.updateUserPassword({
        id: userRow.id,
        projectId,
        passwordHash: newHash,
        updatedAt: nowIso,
      });

      // Revoke ALL prior sessions (including old current token) atomically.
      repo.deleteSessionsByUser(projectId, userRow.id);

      if (rotatedTokenHash) {
        repo.createSession({
          tokenHash: rotatedTokenHash,
          projectId,
          userId: userRow.id,
          createdAtMs: sessionNowMs,
          expiresAtMs,
          lastSeenMs: sessionNowMs,
          ip: String(ip || '').slice(0, 128),
          userAgent: String(userAgent || '').slice(0, 300),
        });
      }
    });

    emitAudit(projectId, {
      category: 'SYSTEM',
      severity: 'info',
      action: 'RBAC_PASSWORD_CHANGED',
      actor: actor || userRow.username,
      target: userRow.username,
      detail: `Password updated for user "${userRow.username}".`,
      metadata: { userId: userRow.id, ip, sessionRotated: shouldRotate },
    });

    return { projectId, username: userRow.username, token: rotatedToken };
  }

  /**
   * Change the project's default `admin` user password (used in builder mode by authenticated Main Builder Admin
   * who supplies the valid currentPassword for the project's default admin account).
   */
  async function changeDefaultAdminPassword(rawProjectId, { currentPassword, newPassword, actor = 'builder-admin', ip = '127.0.0.1' } = {}) {
    const projectId = normalizeProjectId(rawProjectId, runtimeProjectId);
    await ensureProjectSeeded(projectId);

    const adminRow = repo.getUserByUsername(projectId, DEFAULT_ADMIN_USERNAME);
    if (!adminRow) {
      throw createHttpError(404, 'Default project administrator account was not found.', { code: 'ADMIN_NOT_FOUND' });
    }

    return changePassword(projectId, {
      userId: adminRow.id,
      currentPassword,
      newPassword,
      keepToken: null,
      rotateSession: false,
      actor,
      ip,
    });
  }

  /**
   * Return dynamic feature & device permissions catalog for a project (zero dummy devices).
   */
  async function getPermissionsCatalog(rawProjectId) {
    const projectId = normalizeProjectId(rawProjectId, runtimeProjectId);
    await ensureProjectSeeded(projectId);
    const devices = await resolveProjectDevices(projectId);

    return {
      projectId,
      features: FEATURE_CATALOG.map((f) => ({
        id: f.id,
        label: f.label,
        adminOnly: f.adminOnly,
      })),
      devices,
      adminOnlyFeatures: [...ADMIN_ONLY_FEATURES],
    };
  }

  /**
   * List all roles in a project.
   */
  async function listRoles(rawProjectId) {
    const projectId = normalizeProjectId(rawProjectId, runtimeProjectId);
    await ensureProjectSeeded(projectId);
    return repo.listRoles(projectId).map(toSafeRole);
  }

  /**
   * Create a new custom (non-admin) role in a project.
   */
  async function createRole(rawProjectId, { name: rawName, description: rawDescription } = {}, { actor = 'admin' } = {}) {
    const projectId = normalizeProjectId(rawProjectId, runtimeProjectId);
    await ensureProjectSeeded(projectId);

    const name = normalizeRoleName(rawName);
    const description = normalizeRoleDescription(rawDescription);

    const existing = repo.getRoleByName(projectId, name);
    if (existing) {
      throw createHttpError(409, `A role named "${name}" already exists in this project.`, { code: 'DUPLICATE_ROLE_NAME' });
    }

    const nowIso = new Date().toISOString();
    let createdRow;
    try {
      createdRow = repo.createRole({
        id: randomUUID(),
        projectId,
        name,
        description,
        isAdmin: false,
        seeded: false,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    } catch (err) {
      if (isSqliteUniqueConstraintError(err)) {
        throw createHttpError(409, `A role named "${name}" already exists in this project.`, { code: 'DUPLICATE_ROLE_NAME' });
      }
      throw err;
    }

    const role = toSafeRole(createdRow);
    emitAudit(projectId, {
      category: 'CONFIG',
      severity: 'info',
      action: 'RBAC_ROLE_CREATED',
      actor,
      target: role.name,
      detail: `Created role "${role.name}".`,
      metadata: { roleId: role.id, roleName: role.name },
    });

    return role;
  }

  /**
   * Update an existing role's name/description (protects Admin and seeded built-in roles from renaming).
   */
  async function updateRole(rawProjectId, roleId, { name: rawName, description: rawDescription } = {}, { actor = 'admin' } = {}) {
    const projectId = normalizeProjectId(rawProjectId, runtimeProjectId);
    await ensureProjectSeeded(projectId);

    const existing = repo.getRoleById(projectId, roleId);
    if (!existing) {
      throw createHttpError(404, 'Role not found.', { code: 'ROLE_NOT_FOUND' });
    }

    const nextName = rawName !== undefined ? normalizeRoleName(rawName) : existing.name;
    const nextDescription = rawDescription !== undefined
      ? normalizeRoleDescription(rawDescription)
      : existing.description;

    const isProtectedAdminRole = Number(existing.is_admin) === 1;
    const isSeededRole = Number(existing.seeded) === 1;
    if (isProtectedAdminRole && nextName.toLowerCase() !== String(existing.name).toLowerCase()) {
      throw createHttpError(403, 'The built-in Admin role cannot be renamed.', { code: 'PROTECTED_ROLE' });
    }
    if (isSeededRole && nextName.toLowerCase() !== String(existing.name).toLowerCase()) {
      throw createHttpError(403, 'Seeded built-in roles cannot be renamed.', { code: 'PROTECTED_ROLE' });
    }

    const conflict = repo.getRoleByName(projectId, nextName);
    if (conflict && conflict.id !== existing.id) {
      throw createHttpError(409, `A role named "${nextName}" already exists in this project.`, { code: 'DUPLICATE_ROLE_NAME' });
    }

    const nowIso = new Date().toISOString();
    let updatedRow;
    try {
      updatedRow = repo.updateRole({
        id: existing.id,
        projectId,
        name: nextName,
        description: nextDescription,
        updatedAt: nowIso,
      });
    } catch (err) {
      if (isSqliteUniqueConstraintError(err)) {
        throw createHttpError(409, `A role named "${nextName}" already exists in this project.`, { code: 'DUPLICATE_ROLE_NAME' });
      }
      throw err;
    }

    const role = toSafeRole(updatedRow);
    emitAudit(projectId, {
      category: 'CONFIG',
      severity: 'info',
      action: 'RBAC_ROLE_UPDATED',
      actor,
      target: role.name,
      detail: `Updated role "${role.name}".`,
      metadata: { roleId: role.id, roleName: role.name },
    });

    return role;
  }

  /**
   * Delete a custom role (protects Admin and seeded built-in roles, and any role still assigned to users).
   */
  async function deleteRole(rawProjectId, roleId, { actor = 'admin' } = {}) {
    const projectId = normalizeProjectId(rawProjectId, runtimeProjectId);
    await ensureProjectSeeded(projectId);

    const existing = runtimeDb.runInTx(() => {
      const roleRow = repo.getRoleById(projectId, roleId);
      if (!roleRow) {
        throw createHttpError(404, 'Role not found.', { code: 'ROLE_NOT_FOUND' });
      }

      if (Number(roleRow.is_admin) === 1 || Number(roleRow.seeded) === 1) {
        throw createHttpError(403, 'Protected Admin and seeded built-in roles cannot be deleted.', { code: 'PROTECTED_ROLE' });
      }

      const assignedCount = repo.countUsersByRole(projectId, roleRow.id);
      if (assignedCount > 0) {
        throw createHttpError(
          409,
          `Cannot delete role "${roleRow.name}" because ${assignedCount} user(s) are assigned to it.`,
          { code: 'ROLE_IN_USE' }
        );
      }

      try {
        repo.deleteRole(projectId, roleRow.id);
      } catch (err) {
        if (isSqliteForeignKeyError(err)) {
          throw createHttpError(409, `Cannot delete role "${roleRow.name}" while users are assigned to it.`, { code: 'ROLE_IN_USE' });
        }
        throw err;
      }

      return roleRow;
    });

    emitAudit(projectId, {
      category: 'CONFIG',
      severity: 'warn',
      action: 'RBAC_ROLE_DELETED',
      actor,
      target: existing.name,
      detail: `Deleted role "${existing.name}".`,
      metadata: { roleId: existing.id, roleName: existing.name },
    });

    return { id: existing.id };
  }

  /**
   * List all users in a project (safe DTOs only — zero password_hash).
   */
  async function listUsers(rawProjectId) {
    const projectId = normalizeProjectId(rawProjectId, runtimeProjectId);
    await ensureProjectSeeded(projectId);
    return repo.listUsers(projectId).map(toSafeUser);
  }

  /**
   * Create a new project user with strict password policy, role validation, and sanitized permissions.
   */
  async function createUser(
    rawProjectId,
    { username: rawUsername, password: rawPassword, roleId: rawRoleId, active: rawActive, features: rawFeatures, devices: rawDevices } = {},
    { actor = 'admin' } = {}
  ) {
    const projectId = normalizeProjectId(rawProjectId, runtimeProjectId);
    await ensureProjectSeeded(projectId);

    const username = normalizeUsername(rawUsername);
    const password = validatePasswordPolicy(rawPassword, { fieldLabel: 'Password' });
    const active = normalizeActiveFlag(rawActive, true);

    const roleId = typeof rawRoleId === 'string' ? rawRoleId.trim() : '';
    if (!roleId) {
      throw createHttpError(400, 'roleId is required.', { code: 'INVALID_ROLE_ID' });
    }

    const role = repo.getRoleById(projectId, roleId);
    if (!role) {
      throw createHttpError(400, 'Selected role does not exist in this project.', { code: 'INVALID_ROLE_ID' });
    }

    const existingUser = repo.getUserByUsername(projectId, username);
    if (existingUser) {
      throw createHttpError(409, `Username "${username}" already exists in this project.`, { code: 'DUPLICATE_USERNAME' });
    }

    const isAdmin = Number(role.is_admin) === 1;
    const features = normalizeFeaturePermissions(rawFeatures, { isAdmin });
    const devices = normalizeDevicePermissions(rawDevices, { isAdmin });

    const passwordHash = await hashPassword(password);
    const nowIso = new Date().toISOString();

    let createdRow;
    try {
      createdRow = repo.createUser({
        id: randomUUID(),
        projectId,
        username,
        passwordHash,
        roleId: role.id,
        active,
        seeded: false,
        featuresJson: JSON.stringify(features),
        devicesJson: JSON.stringify(devices),
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    } catch (err) {
      if (isSqliteUniqueConstraintError(err)) {
        throw createHttpError(409, `Username "${username}" already exists in this project.`, { code: 'DUPLICATE_USERNAME' });
      }
      throw err;
    }

    const user = toSafeUser(createdRow);
    emitAudit(projectId, {
      category: 'CONFIG',
      severity: 'info',
      action: 'RBAC_USER_CREATED',
      actor,
      target: user.username,
      detail: `Created user "${user.username}" with role "${user.roleName}".`,
      metadata: {
        userId: user.id,
        roleId: user.roleId,
        roleName: user.roleName,
        active: user.active,
        featureCount: user.features.length,
        deviceCount: user.devices.length,
      },
    });

    return user;
  }

  /**
   * Update a project user (enforces protected default admin, self-disable & self-demotion guards,
   * atomic last-admin protection inside runtimeDb.runInTx, strict boolean active validation,
   * strict password policy if password supplied, and revokes sessions atomically when security state changes).
   */
  async function updateUser(
    rawProjectId,
    userId,
    { username: rawUsername, password: rawPassword, roleId: rawRoleId, active: rawActive, features: rawFeatures, devices: rawDevices } = {},
    { actor = 'admin', actorUserId = null } = {}
  ) {
    const projectId = normalizeProjectId(rawProjectId, runtimeProjectId);
    await ensureProjectSeeded(projectId);

    const parsedUsername = rawUsername !== undefined ? normalizeUsername(rawUsername) : undefined;
    const parsedRoleId = rawRoleId !== undefined ? String(rawRoleId || '').trim() : undefined;
    const parsedActive = rawActive !== undefined ? normalizeActiveFlag(rawActive) : undefined;

    // Validate & hash new password BEFORE starting the SQLite transaction.
    let nextPasswordHash = null;
    const passwordChanged = rawPassword !== undefined && rawPassword !== null && rawPassword !== '';
    if (passwordChanged) {
      const validated = validatePasswordPolicy(rawPassword, { fieldLabel: 'Password' });
      if (!repo.getUserById(projectId, userId)) {
        throw createHttpError(404, 'User not found.', { code: 'USER_NOT_FOUND' });
      }
      nextPasswordHash = await hashPassword(validated);
    }

    const nowIso = new Date().toISOString();

    // Run existence check, safeguards, countActiveAdmins(), user update, and session revocation atomically.
    const updatedRow = runtimeDb.runInTx(() => {
      const existing = repo.getUserById(projectId, userId);
      if (!existing) {
        throw createHttpError(404, 'User not found.', { code: 'USER_NOT_FOUND' });
      }

      const isSeededDefaultAdmin = Number(existing.seeded) === 1 &&
        String(existing.username).toLowerCase() === DEFAULT_ADMIN_USERNAME;
      const wasAdmin = Number(existing.role_is_admin) === 1;
      const wasActive = Number(existing.active) === 1;

      const nextUsername = parsedUsername !== undefined ? parsedUsername : existing.username;
      if (isSeededDefaultAdmin && nextUsername.toLowerCase() !== DEFAULT_ADMIN_USERNAME) {
        throw createHttpError(403, 'The default project administrator account ("admin") cannot be renamed.', { code: 'PROTECTED_USER' });
      }

      if (nextUsername.toLowerCase() !== String(existing.username).toLowerCase()) {
        const conflict = repo.getUserByUsername(projectId, nextUsername);
        if (conflict && conflict.id !== existing.id) {
          throw createHttpError(409, `Username "${nextUsername}" already exists in this project.`, { code: 'DUPLICATE_USERNAME' });
        }
      }

      const targetRoleId = parsedRoleId !== undefined ? parsedRoleId : existing.role_id;
      const targetRole = repo.getRoleById(projectId, targetRoleId);
      if (!targetRole) {
        throw createHttpError(400, 'Selected role does not exist in this project.', { code: 'INVALID_ROLE_ID' });
      }

      const nextIsAdmin = Number(targetRole.is_admin) === 1;
      const nextActive = parsedActive !== undefined ? parsedActive : wasActive;

      if (isSeededDefaultAdmin && !nextActive) {
        throw createHttpError(403, 'The default project administrator account ("admin") cannot be disabled.', { code: 'PROTECTED_USER' });
      }
      if (isSeededDefaultAdmin && !nextIsAdmin) {
        throw createHttpError(403, 'The default project administrator account ("admin") must retain the Admin role.', { code: 'PROTECTED_USER' });
      }

      // Block self-disable AND self-demotion from Admin.
      if (actorUserId && actorUserId === existing.id) {
        if (!nextActive) {
          throw createHttpError(403, 'You cannot disable your own active administrator account.', { code: 'CANNOT_DISABLE_SELF' });
        }
        if (wasAdmin && !nextIsAdmin) {
          throw createHttpError(403, 'You cannot demote your own account from the Admin role.', { code: 'CANNOT_DEMOTE_SELF' });
        }
      }

      // Atomic last-admin protection: ensure at least one active Admin remains in this project.
      if (wasAdmin && wasActive && (!nextIsAdmin || !nextActive)) {
        const remainingAdmins = repo.countActiveAdmins(projectId, existing.id);
        if (remainingAdmins < 1) {
          throw createHttpError(
            409,
            'Cannot disable or demote the last active project administrator.',
            { code: 'LAST_ADMIN_PROTECTED' }
          );
        }
      }

      const currentFeatures = parseJsonStringArray(existing.features_json);
      const currentDevices = parseJsonStringArray(existing.devices_json);

      const nextFeatures = rawFeatures !== undefined
        ? normalizeFeaturePermissions(rawFeatures, { isAdmin: nextIsAdmin })
        : normalizeFeaturePermissions(currentFeatures, { isAdmin: nextIsAdmin, strictUnknown: false });

      const nextDevices = rawDevices !== undefined
        ? normalizeDevicePermissions(rawDevices, { isAdmin: nextIsAdmin })
        : normalizeDevicePermissions(currentDevices, { isAdmin: nextIsAdmin });

      let savedRow;
      try {
        savedRow = repo.updateUser({
          id: existing.id,
          projectId,
          username: nextUsername,
          passwordHash: nextPasswordHash,
          roleId: targetRole.id,
          active: nextActive,
          featuresJson: JSON.stringify(nextFeatures),
          devicesJson: JSON.stringify(nextDevices),
          updatedAt: nowIso,
        });
      } catch (err) {
        if (isSqliteUniqueConstraintError(err)) {
          throw createHttpError(409, `Username "${nextUsername}" already exists in this project.`, { code: 'DUPLICATE_USERNAME' });
        }
        throw err;
      }

      // Revoke active sessions immediately inside the same transaction when disabled, password reset, or demoted from admin.
      if (!nextActive || passwordChanged || (wasAdmin && !nextIsAdmin)) {
        repo.deleteSessionsByUser(projectId, existing.id);
      }

      return savedRow;
    });

    const user = toSafeUser(updatedRow);
    emitAudit(projectId, {
      category: 'CONFIG',
      severity: 'info',
      action: 'RBAC_USER_UPDATED',
      actor,
      target: user.username,
      detail: `Updated user "${user.username}" (role: "${user.roleName}", active: ${user.active}).`,
      metadata: {
        userId: user.id,
        roleId: user.roleId,
        roleName: user.roleName,
        active: user.active,
        passwordChanged,
      },
    });

    return user;
  }

  /**
   * Delete a project user (enforces protected default admin, self-delete guard, and atomic last-admin protection).
   */
  async function deleteUser(rawProjectId, userId, { actor = 'admin', actorUserId = null } = {}) {
    const projectId = normalizeProjectId(rawProjectId, runtimeProjectId);
    await ensureProjectSeeded(projectId);

    const existing = runtimeDb.runInTx(() => {
      const userRow = repo.getUserById(projectId, userId);
      if (!userRow) {
        throw createHttpError(404, 'User not found.', { code: 'USER_NOT_FOUND' });
      }

      const isSeededDefaultAdmin = Number(userRow.seeded) === 1 &&
        String(userRow.username).toLowerCase() === DEFAULT_ADMIN_USERNAME;
      if (isSeededDefaultAdmin) {
        throw createHttpError(403, 'The default project administrator account ("admin") cannot be deleted.', { code: 'PROTECTED_USER' });
      }

      if (actorUserId && actorUserId === userRow.id) {
        throw createHttpError(403, 'You cannot delete your own active account.', { code: 'CANNOT_DELETE_SELF' });
      }

      if (Number(userRow.role_is_admin) === 1 && Number(userRow.active) === 1) {
        const remainingAdmins = repo.countActiveAdmins(projectId, userRow.id);
        if (remainingAdmins < 1) {
          throw createHttpError(409, 'Cannot delete the last active project administrator.', { code: 'LAST_ADMIN_PROTECTED' });
        }
      }

      repo.deleteSessionsByUser(projectId, userRow.id);
      repo.deleteUser(projectId, userRow.id);
      return userRow;
    });

    emitAudit(projectId, {
      category: 'CONFIG',
      severity: 'warn',
      action: 'RBAC_USER_DELETED',
      actor,
      target: existing.username,
      detail: `Deleted user "${existing.username}".`,
      metadata: { userId: existing.id, username: existing.username },
    });

    return { id: existing.id };
  }

  /**
   * Return the Admin Overview dashboard summary for a project.
   */
  async function getAdminOverview(rawProjectId) {
    const projectId = normalizeProjectId(rawProjectId, runtimeProjectId);
    const project = await ensureProjectSeeded(projectId);
    const nowMs = Date.now();
    maybeCleanupExpiredSessions(nowMs);

    const [projectName, devices] = await Promise.all([
      resolveProjectName(projectId),
      resolveProjectDevices(projectId),
    ]);

    const rolesTotal = repo.countRoles(projectId);
    const userStats = repo.getUserStats(projectId);
    const activeSessions = repo.countActiveSessions(projectId, nowMs);

    return {
      projectId,
      projectName,
      logo: String(project?.login_logo || ''),
      defaultUsername: DEFAULT_ADMIN_USERNAME,
      counts: {
        rolesTotal,
        usersTotal: userStats.total,
        usersActive: userStats.active,
        usersDisabled: userStats.disabled,
        activeSessions,
        devicesTotal: devices.length,
        featuresTotal: FEATURE_CATALOG.length,
      },
      adminOnlyFeatures: [...ADMIN_ONLY_FEATURES],
    };
  }

  /**
   * Validate and persist a project's login branding logo (empty string to reset, or PNG/JPEG/WebP <= 2 MB with magic byte verification).
   */
  async function updateLogo(rawProjectId, rawLogo, { actor = 'admin' } = {}) {
    const projectId = normalizeProjectId(rawProjectId, runtimeProjectId);
    await ensureProjectSeeded(projectId);

    const validated = validateLogoDataUrl(rawLogo);
    const nowIso = new Date().toISOString();
    repo.updateProjectLogo(projectId, validated.logo, nowIso);

    emitAudit(projectId, {
      category: 'CONFIG',
      severity: 'info',
      action: 'RBAC_LOGO_UPDATED',
      actor,
      target: projectId,
      detail: validated.logo
        ? `Updated project login logo (${validated.mime}, ${validated.bytes} bytes).`
        : 'Reset project login logo to default.',
      metadata: {
        reset: validated.logo === '',
        mime: validated.mime,
        bytes: validated.bytes,
      },
    });

    return {
      projectId,
      logo: validated.logo,
    };
  }

  const service = {
    ensureProjectSeeded,
    resolveSession,
    resolveSessionAnyProject,
    resolveProjectSessionFromRequest,
    canUserAccessFeature: canFeature,
    canUserAccessDevice: canDevice,
    getAuthSession,
    login,
    logout,
    changePassword,
    changeDefaultAdminPassword,
    getPermissionsCatalog,
    listPublicRoles,
    listRoles,
    createRole,
    updateRole,
    deleteRole,
    listUsers,
    createUser,
    updateUser,
    deleteUser,
    getAdminOverview,
    updateLogo,
  };

  const handleHttp = createRbacAdminHttpHandler(service, {
    mode,
    runtimeProjectId,
  });

  return {
    id: MANIFEST.id,
    manifest: MANIFEST,
    service,
    handleHttp,
    start() {
      if (runtimeProjectId) {
        return Promise.resolve(ensureProjectSeeded(runtimeProjectId)).catch(() => {
          // Defer seeding to first request if runtimeProjectId is invalid or unavailable.
        });
      }
      return undefined;
    },
    stop() {
      rateLimitStore.clear();
      seedingInFlight.clear();
    },
    ensureProjectSeeded,
    resolveSession,
    resolveSessionAnyProject,
    resolveProjectSessionFromRequest,
    canUserAccessFeature: canFeature,
    canUserAccessDevice: canDevice,
    getPermissionsCatalog,
  };
}
