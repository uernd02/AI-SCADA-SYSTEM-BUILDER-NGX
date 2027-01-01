// Business orchestration & cryptography layer for Main System Builder Auth & RBAC.
// Uses Node.js built-ins ONLY (node:crypto, node:util), repository.mjs, and pure domain.mjs.
// Zero HTTP response writing, zero SQL strings, zero sibling module imports.

import crypto from 'node:crypto';
import { promisify } from 'node:util';

import { createBuilderAuthRepository } from './repository.mjs';
import {
  BUILDER_ADMIN_ONLY_FEATURES,
  BUILDER_AUTH_SCOPE,
  BUILDER_FEATURE_CATALOG,
  BUILDER_FEATURE_IDS,
  BUILDER_SESSION_COOKIE_NAME,
  BUILDER_SESSION_TTL_MS,
  DEFAULT_ADMIN_PASSWORD,
  DEFAULT_ADMIN_USERNAME,
  LOGIN_IP_RATE_LIMIT_MAX_ATTEMPTS,
  LOGIN_RATE_LIMIT_MAX_ATTEMPTS,
  LOGIN_RATE_LIMIT_WINDOW_MS,
  LOGO_SETTING_KEY,
  PASSWORD_MAX_LENGTH,
  PASSWORD_RATE_LIMIT_MAX_ATTEMPTS,
  PASSWORD_RATE_LIMIT_WINDOW_MS,
  RATE_LIMIT_MAX_ENTRIES,
  RATE_LIMIT_PRUNE_INTERVAL_MS,
  SEEDED_ROLES,
  createDomainError,
  evaluateRateLimit,
  isAdminRole,
  isProtectedRole,
  isSeededAdminUser,
  makeIpRateLimitKey,
  makePasswordRateLimitKey,
  makeRateLimitKey,
  normalizeActiveFlag,
  normalizeDescription,
  normalizeLoginInput,
  normalizeResourceId,
  normalizeRoleName,
  normalizeUserFeatures,
  normalizeUsername,
  parseCookieHeader,
  pruneRateLimitTimestamps,
  toSafeRole,
  toSafeUser,
  validateAndNormalizeLogoDataUrl,
  validatePassword,
} from './domain.mjs';

const scryptAsync = promisify(crypto.scrypt);
const SCRYPT_KEYLEN = 64;
const SCRYPT_SALT_BYTES = 16;
const SESSION_TOKEN_BYTES = 32;
const SESSION_TOUCH_INTERVAL_MS = 60_000;
const RATE_LIMIT_MAX_WINDOW_MS = Math.max(LOGIN_RATE_LIMIT_WINDOW_MS, PASSWORD_RATE_LIMIT_WINDOW_MS);

function hashPasswordSync(plainPassword) {
  const salt = crypto.randomBytes(SCRYPT_SALT_BYTES).toString('hex');
  const derived = crypto.scryptSync(plainPassword, salt, SCRYPT_KEYLEN).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

async function hashPassword(plainPassword) {
  const salt = crypto.randomBytes(SCRYPT_SALT_BYTES).toString('hex');
  const derivedBuf = await scryptAsync(plainPassword, salt, SCRYPT_KEYLEN);
  return `scrypt$${salt}$${Buffer.from(derivedBuf).toString('hex')}`;
}

async function verifyPassword(plainPassword, storedHash) {
  if (typeof plainPassword !== 'string' || typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, storedHex] = parts;
  if (!salt || !storedHex || storedHex.length !== SCRYPT_KEYLEN * 2 || !/^[0-9a-f]+$/i.test(storedHex)) {
    return false;
  }
  try {
    const derivedBuf = Buffer.from(await scryptAsync(plainPassword, salt, SCRYPT_KEYLEN));
    const storedBuf = Buffer.from(storedHex, 'hex');
    if (derivedBuf.length !== storedBuf.length) return false;
    return crypto.timingSafeEqual(derivedBuf, storedBuf);
  } catch {
    return false;
  }
}

function generateSessionToken() {
  return crypto.randomBytes(SESSION_TOKEN_BYTES).toString('hex');
}

function hashSessionToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken)).digest('hex');
}

function generateEntityId(prefix) {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

function sanitizeClientText(value, maxLen = 256) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, maxLen) : null;
}

/**
 * Create the Main System Builder Auth & RBAC service.
 *
 * @param {{
 *   dataDir?: string,
 *   dbPath?: string,
 *   onAudit?: ((action: string, detail: string) => void) | null,
 * }} [options]
 */
export function createBuilderAuthService({ dataDir, dbPath, onAudit = null } = {}) {
  const repo = createBuilderAuthRepository({ dataDir, dbPath });
  const rateLimitStore = new Map();
  let lastRateLimitPruneMs = 0;

  // Pre-computed dummy hash for constant-time mitigation when username does not exist.
  const dummyPasswordHash = hashPasswordSync('NGX_Dummy_Timing_Guard_#991!');

  function emitAudit(action, detail) {
    if (typeof onAudit !== 'function') return;
    try {
      onAudit(action, typeof detail === 'string' ? detail : JSON.stringify(detail));
    } catch {
      // Audit hooks must never break authentication or RBAC operations.
    }
  }

  function seedDefaultsIfEmpty() {
    const nowIso = new Date().toISOString();
    let seededSummary = null;

    repo.runInTransaction(() => {
      let seededRolesCount = 0;
      if (repo.countRoles() === 0) {
        for (const role of SEEDED_ROLES) {
          repo.insertRole({
            id: role.id,
            name: role.name,
            description: role.description,
            is_admin: role.is_admin,
            seeded: role.seeded,
            created_at: nowIso,
            updated_at: nowIso,
          });
          seededRolesCount += 1;
        }
      }

      let seededAdminUser = false;
      if (repo.countUsers() === 0) {
        let adminRole = repo.findRoleByName('Admin') || repo.findFirstAdminRole();
        if (!adminRole) {
          const defAdmin = SEEDED_ROLES[0];
          adminRole = repo.insertRole({
            id: defAdmin.id,
            name: defAdmin.name,
            description: defAdmin.description,
            is_admin: 1,
            seeded: 1,
            created_at: nowIso,
            updated_at: nowIso,
          });
        }
        repo.insertUser({
          id: 'user_admin',
          username: DEFAULT_ADMIN_USERNAME,
          password_hash: hashPasswordSync(DEFAULT_ADMIN_PASSWORD),
          role_id: adminRole.id,
          active: 1,
          seeded: 1,
          features_json: JSON.stringify(BUILDER_FEATURE_IDS),
          created_at: nowIso,
          updated_at: nowIso,
        });
        seededAdminUser = true;
      }

      if (repo.getSetting(LOGO_SETTING_KEY) === null) {
        repo.setSetting(LOGO_SETTING_KEY, '', nowIso);
      }

      if (seededRolesCount > 0 || seededAdminUser) {
        seededSummary = { seededRolesCount, seededAdminUser };
      }
    });

    if (seededSummary) {
      emitAudit(
        'builder_auth.seeded',
        `Seeded Main Builder auth defaults (roles=${seededSummary.seededRolesCount}, adminUser=${seededSummary.seededAdminUser}).`,
      );
    }
  }

  seedDefaultsIfEmpty();

  // ---- Rate limiting helpers ----
  // Hardened sliding-window store:
  // - Throttled full-map pruning (at most once every 60s)
  // - Hard 10,000-entry cap with O(1) FIFO eviction of oldest Map keys
  // - Pre-await reservation to prevent async TOCTOU concurrent burst bypasses
  function pruneRateLimitStoreIfNeeded(nowMs) {
    if (nowMs - lastRateLimitPruneMs < RATE_LIMIT_PRUNE_INTERVAL_MS) return;
    lastRateLimitPruneMs = nowMs;
    for (const [key, list] of rateLimitStore.entries()) {
      const recent = pruneRateLimitTimestamps(list, nowMs, RATE_LIMIT_MAX_WINDOW_MS);
      if (recent.length === 0) {
        rateLimitStore.delete(key);
      } else {
        rateLimitStore.set(key, recent);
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
      state: evaluateRateLimit(rateLimitStore.get(bucket.key), nowMs, {
        maxAttempts: bucket.maxAttempts,
        windowMs: bucket.windowMs,
      }),
    }));

    let limited = false;
    let maxRetryAfterSec = 0;
    for (const { state } of evaluated) {
      if (state.limited) {
        limited = true;
        if (state.retryAfterSec > maxRetryAfterSec) {
          maxRetryAfterSec = state.retryAfterSec;
        }
      }
    }

    if (limited) {
      return { limited: true, retryAfterSec: maxRetryAfterSec, reservedTs: null };
    }

    for (const { bucket, state } of evaluated) {
      enforceRateLimitCap(bucket.key);
      state.recent.push(nowMs);
      rateLimitStore.set(bucket.key, state.recent);
    }

    return { limited: false, retryAfterSec: 0, reservedTs: nowMs };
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

  // ---- Logo ----
  function getLogo() {
    const val = repo.getSetting(LOGO_SETTING_KEY);
    return typeof val === 'string' ? val : '';
  }

  function updateLogo(rawLogo, actor) {
    const normalizedLogo = validateAndNormalizeLogoDataUrl(rawLogo);
    const nowIso = new Date().toISOString();
    repo.setSetting(LOGO_SETTING_KEY, normalizedLogo, nowIso);
    emitAudit(
      'builder_auth.logo_updated',
      `actor=${actor?.username || 'admin'} reset=${normalizedLogo === ''} bytes=${normalizedLogo.length}`,
    );
    return normalizedLogo;
  }

  // ---- Sessions ----
  function createSessionRecord(userId, { ip = null, userAgent = null } = {}) {
    const rawToken = generateSessionToken();
    const tokenHash = hashSessionToken(rawToken);
    const nowMs = Date.now();
    const expiresAtMs = nowMs + BUILDER_SESSION_TTL_MS;

    repo.insertSession({
      token_hash: tokenHash,
      user_id: userId,
      created_at_ms: nowMs,
      expires_at_ms: expiresAtMs,
      last_seen_ms: nowMs,
      ip: sanitizeClientText(ip, 128),
      user_agent: sanitizeClientText(userAgent, 300),
    });

    return { token: rawToken, tokenHash, createdAtMs: nowMs, expiresAtMs };
  }

  function resolveSessionByToken(rawToken) {
    if (typeof rawToken !== 'string' || !rawToken.trim()) {
      return {
        authenticated: false,
        user: null,
        tokenHash: null,
        createdAtMs: null,
        expiresAtMs: null,
        lastSeenMs: null,
        scope: BUILDER_AUTH_SCOPE,
      };
    }

    const tokenHash = hashSessionToken(rawToken.trim());
    const row = repo.findSessionWithUserByTokenHash(tokenHash);
    if (!row) {
      return {
        authenticated: false,
        user: null,
        tokenHash: null,
        createdAtMs: null,
        expiresAtMs: null,
        lastSeenMs: null,
        scope: BUILDER_AUTH_SCOPE,
      };
    }

    const nowMs = Date.now();
    if (Number(row.expires_at_ms) <= nowMs) {
      repo.deleteSessionByTokenHash(tokenHash);
      return {
        authenticated: false,
        user: null,
        tokenHash: null,
        createdAtMs: null,
        expiresAtMs: null,
        lastSeenMs: null,
        scope: BUILDER_AUTH_SCOPE,
      };
    }

    if (!Number(row.active)) {
      repo.deleteSessionByTokenHash(tokenHash);
      return {
        authenticated: false,
        user: null,
        tokenHash: null,
        createdAtMs: null,
        expiresAtMs: null,
        lastSeenMs: null,
        scope: BUILDER_AUTH_SCOPE,
      };
    }

    let lastSeenMs = Number(row.last_seen_ms);
    if (nowMs - lastSeenMs >= SESSION_TOUCH_INTERVAL_MS) {
      repo.touchSession(tokenHash, nowMs);
      lastSeenMs = nowMs;
    }

    return {
      authenticated: true,
      user: toSafeUser(row),
      tokenHash,
      createdAtMs: Number(row.created_at_ms),
      expiresAtMs: Number(row.expires_at_ms),
      lastSeenMs,
      scope: BUILDER_AUTH_SCOPE,
    };
  }

  function resolveSessionFromCookieHeader(cookieHeader) {
    const cookies = parseCookieHeader(cookieHeader);
    const rawToken = cookies[BUILDER_SESSION_COOKIE_NAME] || '';
    return resolveSessionByToken(rawToken);
  }

  /**
   * Inspect the authenticated Main System Builder user from an incoming request's
   * ngx_builder_session cookie without duplicating cookie or DB logic.
   *
   * @param {{ headers?: Record<string, string | string[] | undefined> } | null | undefined} req
   */
  function resolveSessionFromRequest(req) {
    const rawCookieHeader = req?.headers?.cookie;
    const cookieHeader = Array.isArray(rawCookieHeader) ? rawCookieHeader.join('; ') : rawCookieHeader;
    return resolveSessionFromCookieHeader(cookieHeader);
  }

  // ---- Authentication ----
  async function login({ username: rawUsername, password: rawPassword, roleId: rawRoleId = '', role: rawRoleName = '', ip = null, userAgent = null } = {}) {
    const { username, password } = normalizeLoginInput(rawUsername, rawPassword);
    const requestedRoleId = typeof rawRoleId === 'string' ? rawRoleId.trim() : '';
    const requestedRoleName = typeof rawRoleName === 'string' ? rawRoleName.trim() : '';
    const nowMs = Date.now();
    const userRateKey = makeRateLimitKey(ip, username);
    const ipRateKey = makeIpRateLimitKey(ip);

    // Reserve attempt synchronously BEFORE any await to eliminate async TOCTOU concurrency races.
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
      nowMs,
    );

    if (reservation.limited) {
      emitAudit('builder_auth.login_rate_limited', `username=${username} ip=${ip || 'unknown'}`);
      throw createDomainError(
        429,
        `Too many failed login attempts. Please try again in ${reservation.retryAfterSec} seconds.`,
        'RATE_LIMITED',
        { retryAfterSec: reservation.retryAfterSec },
      );
    }

    const userRow = repo.findUserByUsername(username);
    if (!userRow) {
      await verifyPassword(password, dummyPasswordHash);
      emitAudit('builder_auth.login_failed', `username=${username} reason=unknown_user ip=${ip || 'unknown'}`);
      throw createDomainError(401, 'Invalid username or password.', 'INVALID_CREDENTIALS');
    }

    const validPassword = await verifyPassword(password, userRow.password_hash);
    if (!validPassword) {
      emitAudit('builder_auth.login_failed', `username=${userRow.username} reason=bad_password ip=${ip || 'unknown'}`);
      throw createDomainError(401, 'Invalid username or password.', 'INVALID_CREDENTIALS');
    }

    if (!Number(userRow.active)) {
      emitAudit('builder_auth.login_disabled', `username=${userRow.username} ip=${ip || 'unknown'}`);
      throw createDomainError(403, 'User account is disabled.', 'ACCOUNT_DISABLED');
    }

    if (requestedRoleId || requestedRoleName) {
      const actualRoleId = String(userRow.role_id || '').trim();
      const actualRoleName = String(userRow.role_name || '').trim();
      const idMatches = requestedRoleId ? actualRoleId === requestedRoleId : true;
      const nameMatches = requestedRoleName
        ? actualRoleName.toLowerCase() === requestedRoleName.toLowerCase()
        : true;
      if (!idMatches || !nameMatches) {
        emitAudit(
          'builder_auth.login_role_mismatch',
          `username=${userRow.username} requestedRoleId=${requestedRoleId || '-'} requestedRole=${requestedRoleName || '-'} actualRole=${actualRoleName} ip=${ip || 'unknown'}`,
        );
        throw createDomainError(
          403,
          'Selected role does not match your assigned account role.',
          'ROLE_MISMATCH',
        );
      }
    }

    // Clear per-(ip, username) failure history on successful login, and release only this attempt's IP slot.
    clearRateLimitKey(userRateKey);
    releaseReservedAttempt(ipRateKey, reservation.reservedTs);
    repo.deleteExpiredSessions(Date.now());

    const session = createSessionRecord(userRow.id, { ip, userAgent });
    const safeUser = toSafeUser(userRow);
    emitAudit('builder_auth.login_success', `username=${safeUser.username} role=${safeUser.role} ip=${ip || 'unknown'}`);

    return {
      token: session.token,
      user: safeUser,
      logo: getLogo(),
      expiresAtMs: session.expiresAtMs,
    };
  }

  function logoutByToken(rawToken) {
    if (typeof rawToken !== 'string' || !rawToken.trim()) {
      return { revoked: false };
    }
    const tokenHash = hashSessionToken(rawToken.trim());
    const revoked = repo.deleteSessionByTokenHash(tokenHash);
    if (revoked) {
      emitAudit('builder_auth.logout', 'Session revoked via logout.');
    }
    return { revoked };
  }

  async function changeOwnPassword({
    userId,
    currentTokenHash,
    currentPassword,
    newPassword,
    ip = null,
    userAgent = null,
  }) {
    if (typeof currentPassword !== 'string' || !currentPassword) {
      throw createDomainError(400, 'Current password is required.', 'CURRENT_PASSWORD_REQUIRED');
    }
    if (currentPassword.length > PASSWORD_MAX_LENGTH) {
      throw createDomainError(400, 'Current password format is invalid.', 'INVALID_CURRENT_PASSWORD');
    }
    const validNewPassword = validatePassword(newPassword, { fieldLabel: 'New password' });

    const userRow = repo.findUserById(userId);
    if (!userRow) {
      throw createDomainError(404, 'User not found.', 'USER_NOT_FOUND');
    }
    if (!Number(userRow.active)) {
      throw createDomainError(403, 'User account is disabled.', 'ACCOUNT_DISABLED');
    }

    // Sliding-window rate limit on failed currentPassword attempts: max 10 / 15 min per (ip, userId).
    // Reserve synchronously BEFORE await verifyPassword to prevent concurrent burst bypasses.
    const pwRateKey = makePasswordRateLimitKey(ip, userRow.id);
    const pwReservation = reserveRateLimitAttempt(
      [
        {
          key: pwRateKey,
          maxAttempts: PASSWORD_RATE_LIMIT_MAX_ATTEMPTS,
          windowMs: PASSWORD_RATE_LIMIT_WINDOW_MS,
        },
      ],
      Date.now(),
    );
    if (pwReservation.limited) {
      emitAudit('builder_auth.password_change_rate_limited', `username=${userRow.username} ip=${ip || 'unknown'}`);
      throw createDomainError(
        429,
        `Too many failed password attempts. Please try again in ${pwReservation.retryAfterSec} seconds.`,
        'RATE_LIMITED',
        { retryAfterSec: pwReservation.retryAfterSec },
      );
    }

    const matchesCurrent = await verifyPassword(currentPassword, userRow.password_hash);
    if (!matchesCurrent) {
      emitAudit('builder_auth.password_change_failed', `username=${userRow.username} reason=wrong_current_password`);
      throw createDomainError(401, 'Current password is incorrect.', 'INVALID_CURRENT_PASSWORD');
    }

    clearRateLimitKey(pwRateKey);

    const nextHash = await hashPassword(validNewPassword);
    const nowIso = new Date().toISOString();
    const rawNewToken = generateSessionToken();
    const newTokenHash = hashSessionToken(rawNewToken);
    const nowMs = Date.now();
    const expiresAtMs = nowMs + BUILDER_SESSION_TTL_MS;

    repo.runInTransaction(() => {
      repo.updateUserPassword({
        id: userRow.id,
        password_hash: nextHash,
        updated_at: nowIso,
      });
      // Revoke ALL prior sessions (including old ones + current pre-rotation token) and issue fresh rotated session.
      repo.deleteSessionsByUserId(userRow.id);
      if (currentTokenHash) {
        repo.deleteSessionByTokenHash(currentTokenHash);
      }
      repo.insertSession({
        token_hash: newTokenHash,
        user_id: userRow.id,
        created_at_ms: nowMs,
        expires_at_ms: expiresAtMs,
        last_seen_ms: nowMs,
        ip: sanitizeClientText(ip, 128),
        user_agent: sanitizeClientText(userAgent, 300),
      });
    });

    emitAudit('builder_auth.password_changed', `username=${userRow.username} sessionsRotated=true`);
    return {
      token: rawNewToken,
      message: 'Password updated and other sessions revoked.',
    };
  }

  // ---- Permissions Catalog ----
  function getPermissionsCatalog() {
    return {
      features: BUILDER_FEATURE_CATALOG.map((item) => ({ id: item.id, label: item.label })),
      devices: [],
      adminOnlyFeatures: [...BUILDER_ADMIN_ONLY_FEATURES],
    };
  }

  // ---- Roles CRUD ----
  function listRoles() {
    return repo.listRolesWithUserCounts().map(toSafeRole);
  }

  function listPublicRoles() {
    return repo.listRolesWithUserCounts().map((r) => ({
      id: String(r.id),
      name: String(r.name),
      description: String(r.description || ''),
      is_admin: Boolean(Number(r.is_admin)),
    }));
  }

  function createRole({ name, description = '' } = {}, actor) {
    const cleanName = normalizeRoleName(name);
    const cleanDesc = normalizeDescription(description);

    const existing = repo.findRoleByName(cleanName);
    if (existing) {
      throw createDomainError(409, `Role "${cleanName}" already exists.`, 'ROLE_EXISTS');
    }

    const nowIso = new Date().toISOString();
    const row = repo.insertRole({
      id: generateEntityId('role'),
      name: cleanName,
      description: cleanDesc,
      is_admin: 0,
      seeded: 0,
      created_at: nowIso,
      updated_at: nowIso,
    });

    const role = toSafeRole(row);
    emitAudit('builder_auth.role_created', `actor=${actor?.username || 'admin'} role=${role.name} id=${role.id}`);
    return role;
  }

  function updateRole(roleId, { name, description, is_admin: requestedIsAdmin } = {}, actor) {
    const id = normalizeResourceId(roleId, 'Role ID');
    const existing = repo.findRoleById(id);
    if (!existing) {
      throw createDomainError(404, 'Role not found.', 'ROLE_NOT_FOUND');
    }

    const cleanName = name !== undefined ? normalizeRoleName(name) : existing.name;
    const cleanDesc = description !== undefined ? normalizeDescription(description) : existing.description;

    // Safeguard: Protected Admin role (is_admin === 1) or seeded role cannot be renamed or have admin status removed.
    if (isAdminRole(existing)) {
      if (requestedIsAdmin === false || requestedIsAdmin === 0) {
        throw createDomainError(403, 'Protected Admin role cannot have admin status removed.', 'PROTECTED_ROLE');
      }
      if (cleanName.toLowerCase() !== String(existing.name).toLowerCase()) {
        throw createDomainError(403, 'Protected Admin role cannot be renamed.', 'PROTECTED_ROLE');
      }
    } else if (isProtectedRole(existing)) {
      if (cleanName.toLowerCase() !== String(existing.name).toLowerCase()) {
        throw createDomainError(403, 'Seeded roles cannot be renamed.', 'PROTECTED_ROLE');
      }
    }

    const conflict = repo.findRoleByName(cleanName);
    if (conflict && conflict.id !== existing.id) {
      throw createDomainError(409, `Role "${cleanName}" already exists.`, 'ROLE_EXISTS');
    }

    const nowIso = new Date().toISOString();
    const updated = repo.updateRole({
      id: existing.id,
      name: cleanName,
      description: cleanDesc,
      updated_at: nowIso,
    });

    const role = toSafeRole(updated);
    emitAudit('builder_auth.role_updated', `actor=${actor?.username || 'admin'} role=${role.name} id=${role.id}`);
    return role;
  }

  function deleteRole(roleId, actor) {
    const id = normalizeResourceId(roleId, 'Role ID');
    const existing = repo.findRoleById(id);
    if (!existing) {
      throw createDomainError(404, 'Role not found.', 'ROLE_NOT_FOUND');
    }

    if (isProtectedRole(existing)) {
      throw createDomainError(
        403,
        'Protected Admin and seeded roles cannot be deleted.',
        'PROTECTED_ROLE',
      );
    }

    const assignedCount = repo.countUsersByRoleId(existing.id);
    if (assignedCount > 0) {
      throw createDomainError(
        409,
        `Role "${existing.name}" is currently assigned to ${assignedCount} user(s) and cannot be deleted.`,
        'ROLE_IN_USE',
      );
    }

    repo.deleteRole(existing.id);
    emitAudit('builder_auth.role_deleted', `actor=${actor?.username || 'admin'} role=${existing.name} id=${existing.id}`);
    return { deleted: true, id: existing.id };
  }

  // ---- Users CRUD ----
  function listUsers() {
    return repo.listUsersWithRoles().map(toSafeUser);
  }

  async function createUser(
    { username, password, roleId, active = true, features = [] } = {},
    actor,
  ) {
    const cleanUsername = normalizeUsername(username);
    const validPassword = validatePassword(password, { fieldLabel: 'Password' });
    const cleanRoleId = normalizeResourceId(roleId, 'Role ID');
    const cleanActive = normalizeActiveFlag(active, true);

    const role = repo.findRoleById(cleanRoleId);
    if (!role) {
      throw createDomainError(400, 'Selected role does not exist.', 'INVALID_ROLE');
    }

    const duplicate = repo.findUserByUsername(cleanUsername);
    if (duplicate) {
      throw createDomainError(409, `Username "${cleanUsername}" is already taken.`, 'USERNAME_EXISTS');
    }

    const normalizedFeatures = normalizeUserFeatures(features, { isAdmin: isAdminRole(role) });
    const passwordHash = await hashPassword(validPassword);
    const nowIso = new Date().toISOString();

    const inserted = repo.insertUser({
      id: generateEntityId('usr'),
      username: cleanUsername,
      password_hash: passwordHash,
      role_id: role.id,
      active: cleanActive ? 1 : 0,
      seeded: 0,
      features_json: JSON.stringify(normalizedFeatures),
      created_at: nowIso,
      updated_at: nowIso,
    });

    const safeUser = toSafeUser(inserted);
    emitAudit(
      'builder_auth.user_created',
      `actor=${actor?.username || 'admin'} username=${safeUser.username} role=${safeUser.role} id=${safeUser.id}`,
    );
    return safeUser;
  }

  async function updateUser(
    userId,
    { username, password, roleId, active, features } = {},
    actor,
    { actorTokenHash = null } = {},
  ) {
    const id = normalizeResourceId(userId, 'User ID');
    const parsedUsername = username !== undefined ? normalizeUsername(username) : undefined;
    const parsedRoleId = roleId !== undefined ? normalizeResourceId(roleId, 'Role ID') : undefined;
    const parsedActive = active !== undefined ? normalizeActiveFlag(active) : undefined;

    // Validate & hash new password BEFORE starting the SQLite transaction.
    let prehashedPassword = null;
    let passwordUpdated = false;
    if (password !== undefined && password !== null && password !== '') {
      const validPassword = validatePassword(password, { fieldLabel: 'Password' });
      if (!repo.findUserById(id)) {
        throw createDomainError(404, 'User not found.', 'USER_NOT_FOUND');
      }
      prehashedPassword = await hashPassword(validPassword);
      passwordUpdated = true;
    }

    const nowIso = new Date().toISOString();
    let updatedRow = null;

    // Run existence check, safeguards, countActiveAdmins(), user update, and session revocation atomically.
    repo.runInTransaction(() => {
      const existing = repo.findUserById(id);
      if (!existing) {
        throw createDomainError(404, 'User not found.', 'USER_NOT_FOUND');
      }

      const nextUsername = parsedUsername !== undefined ? parsedUsername : existing.username;
      const nextRoleId = parsedRoleId !== undefined ? parsedRoleId : existing.role_id;
      const nextActive = parsedActive !== undefined ? parsedActive : Boolean(Number(existing.active));

      const targetRole = repo.findRoleById(nextRoleId);
      if (!targetRole) {
        throw createDomainError(400, 'Selected role does not exist.', 'INVALID_ROLE');
      }

      const currentlyAdmin = Boolean(Number(existing.is_admin));
      const currentlyActive = Boolean(Number(existing.active));
      const willBeAdmin = isAdminRole(targetRole);
      const isSelf = Boolean(actor && actor.id === existing.id);
      const isSeededAdmin = isSeededAdminUser(existing);

      // Safeguard 1: Seeded admin user cannot be renamed, deactivated, or demoted from admin.
      if (isSeededAdmin) {
        if (nextUsername.toLowerCase() !== String(existing.username).toLowerCase()) {
          throw createDomainError(403, 'Seeded admin username cannot be changed.', 'PROTECTED_USER');
        }
        if (!nextActive) {
          throw createDomainError(403, 'Seeded admin user cannot be deactivated.', 'PROTECTED_USER');
        }
        if (!willBeAdmin) {
          throw createDomainError(403, 'Seeded admin user cannot be demoted from Admin role.', 'PROTECTED_USER');
        }
      }

      // Safeguard 2: Currently logged-in user cannot deactivate or demote themselves.
      if (isSelf) {
        if (!nextActive) {
          throw createDomainError(403, 'You cannot deactivate your own active account.', 'SELF_MODIFY_FORBIDDEN');
        }
        if (currentlyAdmin && !willBeAdmin) {
          throw createDomainError(403, 'You cannot demote your own account from Admin role.', 'SELF_MODIFY_FORBIDDEN');
        }
      }

      // Safeguard 3: Atomic last active admin protection inside BEGIN IMMEDIATE transaction.
      if (currentlyAdmin && currentlyActive && (!nextActive || !willBeAdmin)) {
        if (repo.countActiveAdmins() <= 1) {
          throw createDomainError(
            409,
            'Cannot deactivate or demote the last remaining active Admin user.',
            'LAST_ADMIN_PROTECTED',
          );
        }
      }

      const duplicate = repo.findUserByUsername(nextUsername);
      if (duplicate && duplicate.id !== existing.id) {
        throw createDomainError(409, `Username "${nextUsername}" is already taken.`, 'USERNAME_EXISTS');
      }

      let currentFeaturesParsed = [];
      try {
        const parsed = JSON.parse(existing.features_json || '[]');
        if (Array.isArray(parsed)) currentFeaturesParsed = parsed;
      } catch {
        currentFeaturesParsed = [];
      }

      const nextFeatures = normalizeUserFeatures(
        features !== undefined ? features : currentFeaturesParsed,
        { isAdmin: willBeAdmin },
      );

      updatedRow = repo.updateUser({
        id: existing.id,
        username: nextUsername,
        password_hash: passwordUpdated ? prehashedPassword : existing.password_hash,
        role_id: targetRole.id,
        active: nextActive ? 1 : 0,
        features_json: JSON.stringify(nextFeatures),
        updated_at: nowIso,
      });

      if (!nextActive || (currentlyAdmin && !willBeAdmin)) {
        repo.deleteSessionsByUserId(existing.id);
      } else if (passwordUpdated) {
        if (isSelf && actorTokenHash) {
          repo.deleteOtherSessionsByUserId(existing.id, actorTokenHash);
        } else {
          repo.deleteSessionsByUserId(existing.id);
        }
      }
    });

    const safeUser = toSafeUser(updatedRow);
    emitAudit(
      'builder_auth.user_updated',
      `actor=${actor?.username || 'admin'} username=${safeUser.username} role=${safeUser.role} active=${safeUser.active} passwordUpdated=${passwordUpdated}`,
    );
    return safeUser;
  }

  function deleteUser(userId, actor) {
    const id = normalizeResourceId(userId, 'User ID');
    let deletedUser = null;

    repo.runInTransaction(() => {
      const existing = repo.findUserById(id);
      if (!existing) {
        throw createDomainError(404, 'User not found.', 'USER_NOT_FOUND');
      }

      if (isSeededAdminUser(existing)) {
        throw createDomainError(403, 'Seeded admin user cannot be deleted.', 'PROTECTED_USER');
      }

      if (actor && actor.id === existing.id) {
        throw createDomainError(403, 'You cannot delete your own currently logged-in account.', 'SELF_DELETE_FORBIDDEN');
      }

      if (Boolean(Number(existing.is_admin)) && Boolean(Number(existing.active))) {
        if (repo.countActiveAdmins() <= 1) {
          throw createDomainError(
            409,
            'Cannot delete the last remaining active Admin user.',
            'LAST_ADMIN_PROTECTED',
          );
        }
      }

      repo.deleteSessionsByUserId(existing.id);
      repo.deleteUser(existing.id);
      deletedUser = existing;
    });

    emitAudit(
      'builder_auth.user_deleted',
      `actor=${actor?.username || 'admin'} username=${deletedUser.username} id=${deletedUser.id}`,
    );
    return { deleted: true, id: deletedUser.id };
  }

  // ---- Admin Overview ----
  function getAdminOverview() {
    const nowMs = Date.now();
    repo.deleteExpiredSessions(nowMs);
    return {
      scope: BUILDER_AUTH_SCOPE,
      logo: getLogo(),
      defaultUsername: DEFAULT_ADMIN_USERNAME,
      counts: {
        rolesTotal: repo.countRoles(),
        usersTotal: repo.countUsers(),
        usersActive: repo.countActiveUsers(),
        usersDisabled: repo.countDisabledUsers(),
        activeSessions: repo.countActiveSessions(nowMs),
        featuresTotal: BUILDER_FEATURE_CATALOG.length,
      },
      adminOnlyFeatures: [...BUILDER_ADMIN_ONLY_FEATURES],
    };
  }

  function close() {
    rateLimitStore.clear();
    repo.close();
  }

  return {
    scope: BUILDER_AUTH_SCOPE,
    cookieName: BUILDER_SESSION_COOKIE_NAME,
    dbPath: repo.dbPath,

    // Session & Request Inspection
    resolveSessionByToken,
    resolveSessionFromCookieHeader,
    resolveSessionFromRequest,

    // Auth
    login,
    logoutByToken,
    changeOwnPassword,

    // Logo & Overview & Catalog
    getLogo,
    updateLogo,
    getPermissionsCatalog,
    getAdminOverview,

    // Roles
    listRoles,
    listPublicRoles,
    createRole,
    updateRole,
    deleteRole,

    // Users
    listUsers,
    createUser,
    updateUser,
    deleteUser,

    // Lifecycle
    close,
  };
}
