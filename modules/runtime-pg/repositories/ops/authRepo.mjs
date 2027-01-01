// PostgreSQL 16 RBAC & Session Security repository for mod_auth:
// auth_roles, auth_role_permissions, auth_users, auth_user_resource_scopes, auth_sessions.
// 100% parameterized SQL ($1, $2, ...) — zero value interpolation.
// NEVER stores plaintext passwords or raw session tokens; NEVER returns password_hash.

import { randomBytes } from 'node:crypto';
import {
  generateUuidV7,
  hashPassword,
  hashSessionToken,
  verifyPassword,
} from '../../domain/security.mjs';

const VALID_RESOURCE_TYPES = Object.freeze(new Set(['module', 'asset_node', 'device']));
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_SESSION_TTL_MS = 86400000;

const runInTx = (db, fn) => {
  if (typeof db.withTx === 'function') {
    return db.withTx(fn);
  }
  if (typeof db.withTransaction === 'function') {
    return db.withTransaction(fn);
  }
  return fn(db);
};

function normalizeResourceId(resourceType, rawId) {
  const trimmed = String(rawId ?? '').trim();
  if (!trimmed) {
    return '';
  }
  if ((resourceType === 'device' || resourceType === 'asset_node') && UUID_RE.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  return trimmed;
}

function normalizePermissionEntry(entry) {
  if (typeof entry === 'string') {
    const sepIdx = entry.indexOf(':');
    if (sepIdx <= 0 || sepIdx === entry.length - 1) {
      throw new Error(
        `Invalid permission string "${entry}". Expected "moduleKey:permissionCode" or { moduleKey, permissionCode }.`,
      );
    }
    const moduleKey = entry.slice(0, sepIdx).trim();
    const permissionCode = entry.slice(sepIdx + 1).trim();
    if (!moduleKey || !permissionCode) {
      throw new Error(`Invalid permission string "${entry}".`);
    }
    return { moduleKey, permissionCode };
  }

  if (!entry || typeof entry !== 'object') {
    throw new Error('Permission entry must be an object { moduleKey, permissionCode }.');
  }

  const moduleKey = String(entry.moduleKey ?? entry.module_key ?? '').trim();
  const permissionCode = String(entry.permissionCode ?? entry.permission_code ?? '').trim();
  if (!moduleKey) {
    throw new Error('Permission entry requires moduleKey.');
  }
  if (!permissionCode) {
    throw new Error('Permission entry requires permissionCode.');
  }
  return { moduleKey, permissionCode };
}

function deduplicatePermissions(permissions) {
  if (!Array.isArray(permissions)) {
    throw new Error('permissions must be an array.');
  }
  const seen = new Set();
  const normalized = [];
  for (const item of permissions) {
    const perm = normalizePermissionEntry(item);
    const dedupKey = `${perm.moduleKey}\u0000${perm.permissionCode}`;
    if (!seen.has(dedupKey)) {
      seen.add(dedupKey);
      normalized.push(perm);
    }
  }
  normalized.sort((a, b) => {
    const modCmp = a.moduleKey.localeCompare(b.moduleKey);
    return modCmp !== 0 ? modCmp : a.permissionCode.localeCompare(b.permissionCode);
  });
  return normalized;
}

function normalizeScopeEntry(entry) {
  if (!entry || typeof entry !== 'object') {
    throw new Error('Resource scope entry must be an object { resourceType, resourceId, allowed }.');
  }
  const resourceType = String(entry.resourceType ?? entry.resource_type ?? '').trim();
  if (!VALID_RESOURCE_TYPES.has(resourceType)) {
    throw new Error(
      `Invalid resourceType "${resourceType}". Must be one of: module, asset_node, device.`,
    );
  }
  const resourceId = normalizeResourceId(resourceType, entry.resourceId ?? entry.resource_id);
  if (!resourceId) {
    throw new Error('Resource scope entry requires non-empty resourceId.');
  }
  const allowed = entry.allowed !== undefined ? Boolean(entry.allowed) : true;
  return { resourceType, resourceId, allowed };
}

function mapRoleRow(row, permissions = undefined) {
  if (!row) return null;
  const mapped = {
    id: String(row.id),
    projectId: String(row.project_id),
    roleName: String(row.role_name),
    isSystemAdmin: Boolean(row.is_system_admin),
    description: row.description !== null && row.description !== undefined ? String(row.description) : null,
    createdAtMs: Number(row.created_at_ms),
  };
  if (permissions !== undefined) {
    mapped.permissions = permissions;
  }
  return mapped;
}

function mapPermissionRow(row) {
  if (!row) return null;
  return {
    roleId: String(row.role_id),
    moduleKey: String(row.module_key),
    permissionCode: String(row.permission_code),
  };
}

function mapUserRow(row) {
  if (!row) return null;
  const mapped = {
    id: String(row.id),
    projectId: String(row.project_id),
    username: String(row.username),
    roleId: String(row.role_id),
    isActive: Boolean(row.is_active),
    lastLoginAtMs:
      row.last_login_at_ms !== null && row.last_login_at_ms !== undefined
        ? Number(row.last_login_at_ms)
        : null,
    createdAtMs: Number(row.created_at_ms),
  };
  if (row.role_name !== undefined) {
    mapped.roleName = String(row.role_name);
  }
  if (row.is_system_admin !== undefined) {
    mapped.isSystemAdmin = Boolean(row.is_system_admin);
  }
  return mapped;
}

function mapResourceScopeRow(row) {
  if (!row) return null;
  return {
    userId: String(row.user_id),
    resourceType: String(row.resource_type),
    resourceId: String(row.resource_id),
    allowed: Boolean(row.allowed),
  };
}

/**
 * Create RBAC & Session Security PostgreSQL repository (`mod_auth`).
 *
 * @param {{ query: Function, withTx?: Function, withTransaction?: Function }} db
 */
export function createAuthRepo(db) {
  if (!db || typeof db.query !== 'function') {
    throw new Error('createAuthRepo requires a pgPool adapter with query().');
  }

  /**
   * Create a role and optionally attach initial `(moduleKey, permissionCode)` grants.
   */
  async function createRole(input) {
    if (!input || typeof input !== 'object') {
      throw new Error('createRole requires a role payload object.');
    }

    const projectId = String(input.projectId ?? input.project_id ?? '').trim();
    const roleName = String(input.roleName ?? input.role_name ?? '').trim();
    if (!projectId) throw new Error('createRole requires projectId.');
    if (!roleName) throw new Error('createRole requires roleName.');

    const id = input.id ? String(input.id).trim() : generateUuidV7();
    const isSystemAdmin = Boolean(input.isSystemAdmin ?? input.is_system_admin ?? false);
    const rawDesc = input.description;
    const description = rawDesc === undefined || rawDesc === null ? null : String(rawDesc);
    const createdAtMs = Number(input.createdAtMs ?? input.created_at_ms ?? Date.now());
    const permissions = deduplicatePermissions(input.permissions ?? []);

    return runInTx(db, async (tx) => {
      const roleRes = await tx.query(
        `
        INSERT INTO auth_roles (
          id, project_id, role_name, is_system_admin, description, created_at_ms
        ) VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING id, project_id, role_name, is_system_admin, description, created_at_ms
        `,
        [id, projectId, roleName, isSystemAdmin, description, createdAtMs],
      );

      const savedRole = roleRes.rows[0];
      const insertedPerms = [];

      for (const perm of permissions) {
        await tx.query(
          `
          INSERT INTO auth_role_permissions (role_id, module_key, permission_code)
          VALUES ($1, $2, $3)
          ON CONFLICT (role_id, module_key, permission_code) DO NOTHING
          `,
          [savedRole.id, perm.moduleKey, perm.permissionCode],
        );
        insertedPerms.push({
          moduleKey: perm.moduleKey,
          permissionCode: perm.permissionCode,
        });
      }

      return mapRoleRow(savedRole, insertedPerms);
    });
  }

  /**
   * Atomically replace all permissions for a given role.
   */
  async function setRolePermissions(roleId, permissions = []) {
    const rid = String(roleId ?? '').trim();
    if (!rid) {
      throw new Error('setRolePermissions requires roleId.');
    }
    const normalized = deduplicatePermissions(permissions);

    return runInTx(db, async (tx) => {
      await tx.query(
        `DELETE FROM auth_role_permissions WHERE role_id = $1`,
        [rid],
      );

      const results = [];
      for (const perm of normalized) {
        const res = await tx.query(
          `
          INSERT INTO auth_role_permissions (role_id, module_key, permission_code)
          VALUES ($1, $2, $3)
          ON CONFLICT (role_id, module_key, permission_code) DO NOTHING
          RETURNING role_id, module_key, permission_code
          `,
          [rid, perm.moduleKey, perm.permissionCode],
        );
        if (res.rows[0]) {
          results.push(mapPermissionRow(res.rows[0]));
        }
      }
      return results;
    });
  }

  /**
   * List all roles in a project together with their granted permissions.
   */
  async function listRoles(projectId) {
    const pid = String(projectId ?? '').trim();
    if (!pid) return [];

    const rolesRes = await db.query(
      `
      SELECT id, project_id, role_name, is_system_admin, description, created_at_ms
      FROM auth_roles
      WHERE project_id = $1
      ORDER BY is_system_admin DESC, lower(role_name) ASC, created_at_ms ASC
      `,
      [pid],
    );

    if (rolesRes.rows.length === 0) {
      return [];
    }

    const permsRes = await db.query(
      `
      SELECT p.role_id, p.module_key, p.permission_code
      FROM auth_role_permissions p
      INNER JOIN auth_roles r ON r.id = p.role_id
      WHERE r.project_id = $1
      ORDER BY p.module_key ASC, p.permission_code ASC
      `,
      [pid],
    );

    const permsByRole = new Map();
    for (const row of permsRes.rows) {
      const key = String(row.role_id);
      if (!permsByRole.has(key)) {
        permsByRole.set(key, []);
      }
      permsByRole.get(key).push({
        moduleKey: String(row.module_key),
        permissionCode: String(row.permission_code),
      });
    }

    return rolesRes.rows.map((row) => mapRoleRow(row, permsByRole.get(String(row.id)) || []));
  }

  /**
   * List all permissions assigned to a specific role.
   */
  async function listRolePermissions(roleId) {
    const rid = String(roleId ?? '').trim();
    if (!rid) return [];

    const res = await db.query(
      `
      SELECT role_id, module_key, permission_code
      FROM auth_role_permissions
      WHERE role_id = $1
      ORDER BY module_key ASC, permission_code ASC
      `,
      [rid],
    );
    return res.rows.map(mapPermissionRow);
  }

  /**
   * Create a user with scrypt-hashed password. Never returns password_hash.
   */
  async function createUser(input) {
    if (!input || typeof input !== 'object') {
      throw new Error('createUser requires a user payload object.');
    }

    const projectId = String(input.projectId ?? input.project_id ?? '').trim();
    const username = String(input.username ?? '').trim();
    const password = input.password;
    const roleId = String(input.roleId ?? input.role_id ?? '').trim();
    const isActive = input.isActive !== undefined
      ? Boolean(input.isActive)
      : (input.is_active !== undefined ? Boolean(input.is_active) : true);

    if (!projectId) throw new Error('createUser requires projectId.');
    if (!username) throw new Error('createUser requires username.');
    if (typeof password !== 'string' || password.length === 0) {
      throw new Error('createUser requires a non-empty password string.');
    }
    if (!roleId) throw new Error('createUser requires roleId.');

    const id = input.id ? String(input.id).trim() : generateUuidV7();
    const passwordHash = hashPassword(password);
    const createdAtMs = Number(input.createdAtMs ?? input.created_at_ms ?? Date.now());

    const res = await db.query(
      `
      INSERT INTO auth_users (
        id, project_id, username, password_hash, role_id, is_active, last_login_at_ms, created_at_ms
      ) VALUES ($1, $2, $3, $4, $5, $6, NULL, $7)
      RETURNING id, project_id, username, role_id, is_active, last_login_at_ms, created_at_ms
      `,
      [id, projectId, username, passwordHash, roleId, isActive, createdAtMs],
    );

    return mapUserRow(res.rows[0]);
  }

  /**
   * Fetch a user by ID without exposing password_hash.
   */
  async function getUserById(userId) {
    const uid = String(userId ?? '').trim();
    if (!uid) return null;

    const res = await db.query(
      `
      SELECT
        u.id, u.project_id, u.username, u.role_id, u.is_active, u.last_login_at_ms, u.created_at_ms,
        r.role_name, r.is_system_admin
      FROM auth_users u
      INNER JOIN auth_roles r ON r.id = u.role_id
      WHERE u.id = $1
      `,
      [uid],
    );
    return mapUserRow(res.rows[0]);
  }

  /**
   * Fetch a user by project and case-insensitive username without exposing password_hash.
   */
  async function getUserByUsername(projectId, username) {
    const pid = String(projectId ?? '').trim();
    const uname = String(username ?? '').trim();
    if (!pid || !uname) return null;

    const res = await db.query(
      `
      SELECT
        u.id, u.project_id, u.username, u.role_id, u.is_active, u.last_login_at_ms, u.created_at_ms,
        r.role_name, r.is_system_admin
      FROM auth_users u
      INNER JOIN auth_roles r ON r.id = u.role_id
      WHERE u.project_id = $1
        AND lower(u.username) = lower($2)
      `,
      [pid, uname],
    );
    return mapUserRow(res.rows[0]);
  }

  /**
   * List all users in a project without exposing password_hash.
   */
  async function listUsers(projectId) {
    const pid = String(projectId ?? '').trim();
    if (!pid) return [];

    const res = await db.query(
      `
      SELECT
        u.id, u.project_id, u.username, u.role_id, u.is_active, u.last_login_at_ms, u.created_at_ms,
        r.role_name, r.is_system_admin
      FROM auth_users u
      INNER JOIN auth_roles r ON r.id = u.role_id
      WHERE u.project_id = $1
      ORDER BY lower(u.username) ASC, u.created_at_ms ASC
      `,
      [pid],
    );
    return res.rows.map(mapUserRow);
  }

  /**
   * Authenticate credentials, update last_login_at_ms, issue a 32-byte random session token,
   * store only its SHA-256 hash in auth_sessions, and return { user, rawToken, expiresAtMs }.
   * Returns null on invalid credentials or inactive user.
   */
  async function authenticateUser(input) {
    if (!input || typeof input !== 'object') {
      throw new Error('authenticateUser requires a credentials object.');
    }

    const projectId = String(input.projectId ?? input.project_id ?? '').trim();
    const username = String(input.username ?? '').trim();
    const password = input.password;
    const rawClientIp = input.clientIp !== undefined ? input.clientIp : input.client_ip;
    const clientIp = rawClientIp === undefined || rawClientIp === null ? null : String(rawClientIp).trim() || null;
    const rawTtl = input.ttlMs !== undefined ? input.ttlMs : input.ttl_ms;
    const ttlMs = rawTtl === undefined || rawTtl === null ? DEFAULT_SESSION_TTL_MS : Number(rawTtl);

    if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
      throw new Error('authenticateUser requires a positive numeric ttlMs.');
    }

    if (!projectId || !username || typeof password !== 'string' || password.length === 0) {
      return null;
    }

    const userRes = await db.query(
      `
      SELECT
        u.id, u.project_id, u.username, u.password_hash, u.role_id,
        u.is_active, u.last_login_at_ms, u.created_at_ms,
        r.role_name, r.is_system_admin
      FROM auth_users u
      INNER JOIN auth_roles r ON r.id = u.role_id AND r.project_id = u.project_id
      WHERE u.project_id = $1
        AND lower(u.username) = lower($2)
      `,
      [projectId, username],
    );

    const row = userRes.rows[0];
    if (!row || !row.is_active) {
      // Constant-work scrypt execution prevents username enumeration timing side-channel.
      verifyPassword(password, `scrypt$16384$8$1$${'0'.repeat(32)}$${'0'.repeat(128)}`);
      return null;
    }

    const passwordOk = verifyPassword(password, row.password_hash);
    if (!passwordOk) {
      return null;
    }

    const rawToken = randomBytes(32).toString('hex');
    const tokenHash = hashSessionToken(rawToken);
    const nowMs = Date.now();
    const expiresAtMs = nowMs + Math.trunc(ttlMs);

    await runInTx(db, async (tx) => {
      await tx.query(
        `
        UPDATE auth_users
        SET last_login_at_ms = $1
        WHERE id = $2
        `,
        [nowMs, row.id],
      );

      await tx.query(
        `
        INSERT INTO auth_sessions (
          token_hash, project_id, user_id, client_ip, expires_at_ms, revoked_at_ms
        ) VALUES ($1, $2, $3, $4, $5, NULL)
        `,
        [tokenHash, projectId, row.id, clientIp, expiresAtMs],
      );
    });

    const user = mapUserRow({
      id: row.id,
      project_id: row.project_id,
      username: row.username,
      role_id: row.role_id,
      is_active: row.is_active,
      last_login_at_ms: nowMs,
      created_at_ms: row.created_at_ms,
      role_name: row.role_name,
      is_system_admin: row.is_system_admin,
    });

    return {
      user,
      rawToken,
      expiresAtMs,
    };
  }

  /**
   * Validate a raw session token for a project.
   * Ensures session is unrevoked, unexpired, and belongs to an active user.
   */
  async function validateSession(projectId, rawToken) {
    let pid = projectId;
    let token = rawToken;
    if (projectId && typeof projectId === 'object' && rawToken === undefined) {
      pid = projectId.projectId ?? projectId.project_id;
      token = projectId.rawToken ?? projectId.raw_token;
    }

    const normalizedProjectId = String(pid ?? '').trim();
    if (!normalizedProjectId || typeof token !== 'string' || token.length === 0) {
      return null;
    }

    const tokenHash = hashSessionToken(token);
    const nowMs = Date.now();

    const res = await db.query(
      `
      SELECT
        s.token_hash,
        s.project_id,
        s.user_id,
        s.client_ip,
        s.expires_at_ms,
        s.revoked_at_ms,
        u.username,
        u.role_id,
        u.is_active,
        u.last_login_at_ms,
        u.created_at_ms,
        r.role_name,
        r.is_system_admin,
        r.description AS role_description
      FROM auth_sessions s
      INNER JOIN auth_users u ON u.id = s.user_id AND u.project_id = s.project_id
      INNER JOIN auth_roles r ON r.id = u.role_id AND r.project_id = s.project_id
      WHERE s.project_id = $1
        AND s.token_hash = $2
        AND s.revoked_at_ms IS NULL
        AND s.expires_at_ms > $3
        AND u.is_active = true
      `,
      [normalizedProjectId, tokenHash, nowMs],
    );

    const row = res.rows[0];
    if (!row) {
      return null;
    }

    const user = mapUserRow({
      id: row.user_id,
      project_id: row.project_id,
      username: row.username,
      role_id: row.role_id,
      is_active: row.is_active,
      last_login_at_ms: row.last_login_at_ms,
      created_at_ms: row.created_at_ms,
      role_name: row.role_name,
      is_system_admin: row.is_system_admin,
    });

    const role = {
      id: String(row.role_id),
      projectId: String(row.project_id),
      roleName: String(row.role_name),
      isSystemAdmin: Boolean(row.is_system_admin),
      description:
        row.role_description !== null && row.role_description !== undefined
          ? String(row.role_description)
          : null,
    };

    return {
      valid: true,
      projectId: String(row.project_id),
      userId: String(row.user_id),
      clientIp: row.client_ip !== null && row.client_ip !== undefined ? String(row.client_ip) : null,
      expiresAtMs: Number(row.expires_at_ms),
      revokedAtMs: null,
      user,
      role,
    };
  }

  /**
   * Revoke an active session by its raw token (hashed before lookup).
   */
  async function revokeSession(rawToken) {
    if (typeof rawToken !== 'string' || rawToken.length === 0) {
      return false;
    }

    const tokenHash = hashSessionToken(rawToken);
    const nowMs = Date.now();

    const res = await db.query(
      `
      UPDATE auth_sessions
      SET revoked_at_ms = $2
      WHERE token_hash = $1
        AND revoked_at_ms IS NULL
      `,
      [tokenHash, nowMs],
    );

    return Number(res.rowCount || 0) > 0;
  }

  /**
   * Revoke all active sessions belonging to a user.
   */
  async function revokeUserSessions(userId) {
    const uid = String(userId ?? '').trim();
    if (!uid) return 0;

    const nowMs = Date.now();
    const res = await db.query(
      `
      UPDATE auth_sessions
      SET revoked_at_ms = $2
      WHERE user_id = $1
        AND revoked_at_ms IS NULL
      `,
      [uid, nowMs],
    );
    return Number(res.rowCount || 0);
  }

  /**
   * Atomically replace resource scopes (module, asset_node, device) for a user.
   */
  async function setUserResourceScopes(userId, scopes = []) {
    const uid = String(userId ?? '').trim();
    if (!uid) {
      throw new Error('setUserResourceScopes requires userId.');
    }
    if (!Array.isArray(scopes)) {
      throw new Error('setUserResourceScopes requires scopes to be an array.');
    }

    const normalizedMap = new Map();
    for (const item of scopes) {
      const scope = normalizeScopeEntry(item);
      const dedupKey = `${scope.resourceType}\u0000${scope.resourceId}`;
      normalizedMap.set(dedupKey, scope);
    }
    const normalized = Array.from(normalizedMap.values());

    return runInTx(db, async (tx) => {
      await tx.query(
        `DELETE FROM auth_user_resource_scopes WHERE user_id = $1`,
        [uid],
      );

      const saved = [];
      for (const scope of normalized) {
        const res = await tx.query(
          `
          INSERT INTO auth_user_resource_scopes (
            user_id, resource_type, resource_id, allowed
          ) VALUES ($1, $2, $3, $4)
          ON CONFLICT (user_id, resource_type, resource_id) DO UPDATE SET
            allowed = EXCLUDED.allowed
          RETURNING user_id, resource_type, resource_id, allowed
          `,
          [uid, scope.resourceType, scope.resourceId, scope.allowed],
        );
        if (res.rows[0]) {
          saved.push(mapResourceScopeRow(res.rows[0]));
        }
      }
      return saved;
    });
  }

  /**
   * Fetch all resource scopes configured for a user.
   */
  async function getUserResourceScopes(userId) {
    const uid = String(userId ?? '').trim();
    if (!uid) return [];

    const res = await db.query(
      `
      SELECT user_id, resource_type, resource_id, allowed
      FROM auth_user_resource_scopes
      WHERE user_id = $1
      ORDER BY resource_type ASC, resource_id ASC
      `,
      [uid],
    );
    return res.rows.map(mapResourceScopeRow);
  }

  /**
   * Evaluate RBAC + resource-scope authorization for a user action.
   *
   * Flow:
   * 1. Check user exists in project and is_active = true.
   * 2. If role has is_system_admin = true -> { allowed: true, reason: 'admin' }.
   * 3. Check auth_role_permissions for (moduleKey, permissionCode).
   * 4. Check explicit deny / allow rules in auth_user_resource_scopes for
   *    `module`, `device`, and `asset_node` (immutable UUIDs).
   */
  async function authorizeAction(input) {
    if (!input || typeof input !== 'object') {
      return { allowed: false, reason: 'invalid_request' };
    }

    const projectId = String(input.projectId ?? input.project_id ?? '').trim();
    const userId = String(input.userId ?? input.user_id ?? '').trim();
    const moduleKey = String(input.moduleKey ?? input.module_key ?? '').trim();
    const permissionCode = String(input.permissionCode ?? input.permission_code ?? '').trim();
    const rawDeviceId = input.deviceId !== undefined ? input.deviceId : input.device_id;
    const deviceId = rawDeviceId ? normalizeResourceId('device', rawDeviceId) : null;
    const rawAssetNodeIds = input.assetNodeIds !== undefined ? input.assetNodeIds : input.asset_node_ids;
    const assetNodeIds = Array.isArray(rawAssetNodeIds)
      ? rawAssetNodeIds.map((id) => normalizeResourceId('asset_node', id)).filter(Boolean)
      : [];

    if (!projectId || !userId || !moduleKey || !permissionCode) {
      return { allowed: false, reason: 'invalid_request' };
    }

    const userRes = await db.query(
      `
      SELECT
        u.id, u.project_id, u.role_id, u.is_active,
        r.is_system_admin, r.role_name
      FROM auth_users u
      INNER JOIN auth_roles r ON r.id = u.role_id AND r.project_id = u.project_id
      WHERE u.project_id = $1
        AND u.id = $2
      `,
      [projectId, userId],
    );

    const userRow = userRes.rows[0];
    if (!userRow) {
      return { allowed: false, reason: 'user_not_found' };
    }
    if (!userRow.is_active) {
      return { allowed: false, reason: 'user_inactive' };
    }
    if (Boolean(userRow.is_system_admin)) {
      return { allowed: true, reason: 'admin' };
    }

    const permRes = await db.query(
      `
      SELECT 1
      FROM auth_role_permissions
      WHERE role_id = $1
        AND module_key = $2
        AND permission_code = $3
      LIMIT 1
      `,
      [userRow.role_id, moduleKey, permissionCode],
    );

    if (permRes.rows.length === 0) {
      return { allowed: false, reason: 'missing_role_permission' };
    }

    const scopesRes = await db.query(
      `
      SELECT resource_type, resource_id, allowed
      FROM auth_user_resource_scopes
      WHERE user_id = $1
      `,
      [userId],
    );

    const moduleAllows = new Set();
    const moduleDenies = new Set();
    const deviceAllows = new Set();
    const deviceDenies = new Set();
    const assetAllows = new Set();
    const assetDenies = new Set();

    for (const row of scopesRes.rows) {
      const rType = String(row.resource_type);
      const rId = normalizeResourceId(rType, row.resource_id);
      const isAllowed = Boolean(row.allowed);

      if (rType === 'module') {
        (isAllowed ? moduleAllows : moduleDenies).add(rId);
      } else if (rType === 'device') {
        (isAllowed ? deviceAllows : deviceDenies).add(rId);
      } else if (rType === 'asset_node') {
        (isAllowed ? assetAllows : assetDenies).add(rId);
      }
    }

    // 1. Module resource scope check (explicit deny overrides allow)
    if (moduleDenies.has(moduleKey)) {
      return { allowed: false, reason: 'module_scope_denied' };
    }
    if (moduleAllows.size > 0 && !moduleAllows.has(moduleKey)) {
      return { allowed: false, reason: 'module_scope_not_allowed' };
    }

    // 2. Explicit deny checks for device and asset_node UUIDs (explicit deny always wins)
    if (deviceId && deviceDenies.has(deviceId)) {
      return { allowed: false, reason: 'device_scope_denied' };
    }
    for (const nodeId of assetNodeIds) {
      if (assetDenies.has(nodeId)) {
        return { allowed: false, reason: 'asset_node_scope_denied' };
      }
    }

    // 3. Allowlist scope checks for targeted device and/or asset_node UUIDs
    const hasDeviceAllows = deviceAllows.size > 0;
    const hasAssetAllows = assetAllows.size > 0;

    if (deviceId) {
      if (hasDeviceAllows || hasAssetAllows) {
        const deviceMatched = deviceAllows.has(deviceId);
        const assetMatched = assetNodeIds.some((nodeId) => assetAllows.has(nodeId));
        if (!deviceMatched && !assetMatched) {
          return {
            allowed: false,
            reason: hasDeviceAllows && !hasAssetAllows
              ? 'device_scope_not_allowed'
              : 'asset_node_scope_not_allowed',
          };
        }
      }
    } else if (assetNodeIds.length > 0 && hasAssetAllows) {
      const assetMatched = assetNodeIds.some((nodeId) => assetAllows.has(nodeId));
      if (!assetMatched) {
        return { allowed: false, reason: 'asset_node_scope_not_allowed' };
      }
    }

    return { allowed: true, reason: 'role_permission' };
  }

  return {
    createRole,
    setRolePermissions,
    listRoles,
    listRolePermissions,
    createUser,
    getUserById,
    getUserByUsername,
    listUsers,
    authenticateUser,
    validateSession,
    revokeSession,
    revokeUserSessions,
    setUserResourceScopes,
    getUserResourceScopes,
    authorizeAction,
  };
}
