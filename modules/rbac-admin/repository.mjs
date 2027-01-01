// Pure SQLite persistence layer for MERGE AI SCADA RBAC Admin module.
// Uses runtimeDb (node:sqlite WAL inside ngx-features.sqlite) with parameterized prepared statements ONLY.
// ZERO HTTP, ZERO cryptography/hashing, ZERO business policy rules, ZERO SQL string interpolation.

const RBAC_SCHEMA_DDL = `
CREATE TABLE IF NOT EXISTS ngx_rbac_projects (
  project_id TEXT PRIMARY KEY,
  login_logo TEXT NOT NULL DEFAULT '',
  seeded_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ngx_rbac_roles (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES ngx_rbac_projects(project_id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  is_admin INTEGER NOT NULL DEFAULT 0,
  seeded INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(project_id, name COLLATE NOCASE)
);

CREATE INDEX IF NOT EXISTS idx_ngx_rbac_roles_project
  ON ngx_rbac_roles (project_id);

CREATE TABLE IF NOT EXISTS ngx_rbac_users (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES ngx_rbac_projects(project_id) ON DELETE CASCADE,
  username TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role_id TEXT NOT NULL REFERENCES ngx_rbac_roles(id) ON DELETE RESTRICT,
  active INTEGER NOT NULL DEFAULT 1,
  seeded INTEGER NOT NULL DEFAULT 0,
  features_json TEXT NOT NULL DEFAULT '[]',
  devices_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(project_id, username COLLATE NOCASE)
);

CREATE INDEX IF NOT EXISTS idx_ngx_rbac_users_project
  ON ngx_rbac_users (project_id);

CREATE INDEX IF NOT EXISTS idx_ngx_rbac_users_role
  ON ngx_rbac_users (role_id);

CREATE TABLE IF NOT EXISTS ngx_rbac_sessions (
  token_hash TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES ngx_rbac_users(id) ON DELETE CASCADE,
  created_at_ms INTEGER NOT NULL,
  expires_at_ms INTEGER NOT NULL,
  last_seen_ms INTEGER NOT NULL,
  ip TEXT,
  user_agent TEXT
);

CREATE INDEX IF NOT EXISTS idx_ngx_rbac_sessions_project_expires
  ON ngx_rbac_sessions (project_id, expires_at_ms);

CREATE INDEX IF NOT EXISTS idx_ngx_rbac_sessions_user
  ON ngx_rbac_sessions (user_id);
`;

/**
 * Create the SQLite repository for per-project & standalone RBAC Admin.
 *
 * @param {{ runtimeDb: { db: any, exec: (sql: string) => void, runInTx: <T>(fn: () => T) => T } }} deps
 */
export function createRbacAdminRepository({ runtimeDb } = {}) {
  if (!runtimeDb || !runtimeDb.db || typeof runtimeDb.exec !== 'function') {
    throw new Error('createRbacAdminRepository requires a valid runtimeDb instance.');
  }

  runtimeDb.exec(RBAC_SCHEMA_DDL);
  const db = runtimeDb.db;

  // ── Project Statements ──────────────────────────────────────────────────────
  const selectProjectStmt = db.prepare(`
    SELECT project_id, login_logo, seeded_at, updated_at
    FROM ngx_rbac_projects
    WHERE project_id = ?
  `);

  const insertProjectStmt = db.prepare(`
    INSERT INTO ngx_rbac_projects (project_id, login_logo, seeded_at, updated_at)
    VALUES (?, ?, ?, ?)
  `);

  const updateProjectLogoStmt = db.prepare(`
    UPDATE ngx_rbac_projects
    SET login_logo = ?, updated_at = ?
    WHERE project_id = ?
  `);

  // ── Role Statements ─────────────────────────────────────────────────────────
  const listRolesStmt = db.prepare(`
    SELECT
      r.id,
      r.project_id,
      r.name,
      r.description,
      r.is_admin,
      r.seeded,
      r.created_at,
      r.updated_at,
      COUNT(u.id) AS user_count
    FROM ngx_rbac_roles r
    LEFT JOIN ngx_rbac_users u
      ON u.role_id = r.id AND u.project_id = r.project_id
    WHERE r.project_id = ?
    GROUP BY r.id
    ORDER BY r.is_admin DESC, r.seeded DESC, r.name COLLATE NOCASE ASC
  `);

  const selectRoleByIdStmt = db.prepare(`
    SELECT
      r.id,
      r.project_id,
      r.name,
      r.description,
      r.is_admin,
      r.seeded,
      r.created_at,
      r.updated_at,
      (SELECT COUNT(*) FROM ngx_rbac_users u WHERE u.role_id = r.id AND u.project_id = r.project_id) AS user_count
    FROM ngx_rbac_roles r
    WHERE r.project_id = ? AND r.id = ?
  `);

  const selectRoleByNameStmt = db.prepare(`
    SELECT id, project_id, name, description, is_admin, seeded, created_at, updated_at
    FROM ngx_rbac_roles
    WHERE project_id = ? AND name = ? COLLATE NOCASE
  `);

  const insertRoleStmt = db.prepare(`
    INSERT INTO ngx_rbac_roles (
      id, project_id, name, description, is_admin, seeded, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const updateRoleStmt = db.prepare(`
    UPDATE ngx_rbac_roles
    SET name = ?, description = ?, updated_at = ?
    WHERE project_id = ? AND id = ?
  `);

  const deleteRoleStmt = db.prepare(`
    DELETE FROM ngx_rbac_roles
    WHERE project_id = ? AND id = ?
  `);

  const countUsersByRoleStmt = db.prepare(`
    SELECT COUNT(*) AS cnt
    FROM ngx_rbac_users
    WHERE project_id = ? AND role_id = ?
  `);

  const countRolesStmt = db.prepare(`
    SELECT COUNT(*) AS cnt
    FROM ngx_rbac_roles
    WHERE project_id = ?
  `);

  // ── User Statements ─────────────────────────────────────────────────────────
  const listUsersStmt = db.prepare(`
    SELECT
      u.id,
      u.project_id,
      u.username,
      u.role_id,
      u.active,
      u.seeded,
      u.features_json,
      u.devices_json,
      u.created_at,
      u.updated_at,
      r.name AS role_name,
      r.is_admin AS role_is_admin
    FROM ngx_rbac_users u
    INNER JOIN ngx_rbac_roles r
      ON r.id = u.role_id AND r.project_id = u.project_id
    WHERE u.project_id = ?
    ORDER BY u.seeded DESC, r.is_admin DESC, u.username COLLATE NOCASE ASC
  `);

  const selectUserByIdStmt = db.prepare(`
    SELECT
      u.id,
      u.project_id,
      u.username,
      u.password_hash,
      u.role_id,
      u.active,
      u.seeded,
      u.features_json,
      u.devices_json,
      u.created_at,
      u.updated_at,
      r.name AS role_name,
      r.is_admin AS role_is_admin
    FROM ngx_rbac_users u
    INNER JOIN ngx_rbac_roles r
      ON r.id = u.role_id AND r.project_id = u.project_id
    WHERE u.project_id = ? AND u.id = ?
  `);

  const selectUserByUsernameStmt = db.prepare(`
    SELECT
      u.id,
      u.project_id,
      u.username,
      u.password_hash,
      u.role_id,
      u.active,
      u.seeded,
      u.features_json,
      u.devices_json,
      u.created_at,
      u.updated_at,
      r.name AS role_name,
      r.is_admin AS role_is_admin
    FROM ngx_rbac_users u
    INNER JOIN ngx_rbac_roles r
      ON r.id = u.role_id AND r.project_id = u.project_id
    WHERE u.project_id = ? AND u.username = ? COLLATE NOCASE
  `);

  const insertUserStmt = db.prepare(`
    INSERT INTO ngx_rbac_users (
      id, project_id, username, password_hash, role_id, active, seeded,
      features_json, devices_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const updateUserWithPasswordStmt = db.prepare(`
    UPDATE ngx_rbac_users
    SET username = ?, password_hash = ?, role_id = ?, active = ?,
        features_json = ?, devices_json = ?, updated_at = ?
    WHERE project_id = ? AND id = ?
  `);

  const updateUserWithoutPasswordStmt = db.prepare(`
    UPDATE ngx_rbac_users
    SET username = ?, role_id = ?, active = ?,
        features_json = ?, devices_json = ?, updated_at = ?
    WHERE project_id = ? AND id = ?
  `);

  const updateUserPasswordStmt = db.prepare(`
    UPDATE ngx_rbac_users
    SET password_hash = ?, updated_at = ?
    WHERE project_id = ? AND id = ?
  `);

  const deleteUserStmt = db.prepare(`
    DELETE FROM ngx_rbac_users
    WHERE project_id = ? AND id = ?
  `);

  const countActiveAdminsAllStmt = db.prepare(`
    SELECT COUNT(*) AS cnt
    FROM ngx_rbac_users u
    INNER JOIN ngx_rbac_roles r
      ON r.id = u.role_id AND r.project_id = u.project_id
    WHERE u.project_id = ? AND u.active = 1 AND r.is_admin = 1
  `);

  const countActiveAdminsExcludingStmt = db.prepare(`
    SELECT COUNT(*) AS cnt
    FROM ngx_rbac_users u
    INNER JOIN ngx_rbac_roles r
      ON r.id = u.role_id AND r.project_id = u.project_id
    WHERE u.project_id = ? AND u.active = 1 AND r.is_admin = 1 AND u.id != ?
  `);

  const countUserStatsStmt = db.prepare(`
    SELECT
      COUNT(*) AS total,
      COALESCE(SUM(CASE WHEN active = 1 THEN 1 ELSE 0 END), 0) AS active_count,
      COALESCE(SUM(CASE WHEN active = 0 THEN 1 ELSE 0 END), 0) AS disabled_count
    FROM ngx_rbac_users
    WHERE project_id = ?
  `);

  // ── Session Statements ──────────────────────────────────────────────────────
  const insertSessionStmt = db.prepare(`
    INSERT INTO ngx_rbac_sessions (
      token_hash, project_id, user_id, created_at_ms, expires_at_ms, last_seen_ms, ip, user_agent
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const selectSessionWithUserStmt = db.prepare(`
    SELECT
      s.token_hash,
      s.project_id AS session_project_id,
      s.user_id,
      s.created_at_ms,
      s.expires_at_ms,
      s.last_seen_ms,
      s.ip,
      s.user_agent,
      u.id,
      u.project_id,
      u.username,
      u.role_id,
      u.active,
      u.seeded,
      u.features_json,
      u.devices_json,
      u.created_at,
      u.updated_at,
      r.name AS role_name,
      r.is_admin AS role_is_admin
    FROM ngx_rbac_sessions s
    INNER JOIN ngx_rbac_users u
      ON u.id = s.user_id AND u.project_id = s.project_id
    INNER JOIN ngx_rbac_roles r
      ON r.id = u.role_id AND r.project_id = u.project_id
    WHERE s.token_hash = ? AND s.project_id = ?
  `);

  const selectSessionByHashStmt = db.prepare(`
    SELECT token_hash, project_id, user_id, created_at_ms, expires_at_ms, last_seen_ms, ip, user_agent
    FROM ngx_rbac_sessions
    WHERE token_hash = ?
  `);

  const selectSessionWithUserByHashStmt = db.prepare(`
    SELECT
      s.token_hash,
      s.project_id AS session_project_id,
      s.user_id,
      s.created_at_ms,
      s.expires_at_ms,
      s.last_seen_ms,
      s.ip,
      s.user_agent,
      u.id,
      u.project_id,
      u.username,
      u.role_id,
      u.active,
      u.seeded,
      u.features_json,
      u.devices_json,
      u.created_at,
      u.updated_at,
      r.name AS role_name,
      r.is_admin AS role_is_admin
    FROM ngx_rbac_sessions s
    INNER JOIN ngx_rbac_users u
      ON u.id = s.user_id AND u.project_id = s.project_id
    INNER JOIN ngx_rbac_roles r
      ON r.id = u.role_id AND r.project_id = u.project_id
    WHERE s.token_hash = ?
  `);

  const touchSessionStmt = db.prepare(`
    UPDATE ngx_rbac_sessions
    SET last_seen_ms = ?
    WHERE token_hash = ?
  `);

  const deleteSessionByHashStmt = db.prepare(`
    DELETE FROM ngx_rbac_sessions
    WHERE token_hash = ?
  `);

  const deleteSessionsByUserStmt = db.prepare(`
    DELETE FROM ngx_rbac_sessions
    WHERE project_id = ? AND user_id = ?
  `);

  const deleteSessionsByUserExceptStmt = db.prepare(`
    DELETE FROM ngx_rbac_sessions
    WHERE project_id = ? AND user_id = ? AND token_hash != ?
  `);

  const deleteExpiredSessionsStmt = db.prepare(`
    DELETE FROM ngx_rbac_sessions
    WHERE expires_at_ms <= ?
  `);

  const countActiveSessionsStmt = db.prepare(`
    SELECT COUNT(*) AS cnt
    FROM ngx_rbac_sessions s
    INNER JOIN ngx_rbac_users u
      ON u.id = s.user_id AND u.project_id = s.project_id
    WHERE s.project_id = ? AND s.expires_at_ms > ? AND u.active = 1
  `);

  return {
    getProject(projectId) {
      return selectProjectStmt.get(projectId) || null;
    },

    /**
     * Atomically and idempotently seed a project's initial RBAC roles & default admin user
     * ONLY if the project does not yet exist in ngx_rbac_projects.
     * Existing rows/passwords are NEVER overwritten.
     */
    seedProjectIfAbsent({ projectId, nowIso, roles, adminUser }) {
      return runtimeDb.runInTx(() => {
        const existing = selectProjectStmt.get(projectId);
        if (existing) {
          return { seededNow: false, project: existing };
        }

        insertProjectStmt.run(projectId, '', nowIso, nowIso);

        for (const role of roles) {
          insertRoleStmt.run(
            role.id,
            projectId,
            role.name,
            role.description,
            role.isAdmin ? 1 : 0,
            role.seeded ? 1 : 0,
            nowIso,
            nowIso
          );
        }

        insertUserStmt.run(
          adminUser.id,
          projectId,
          adminUser.username,
          adminUser.passwordHash,
          adminUser.roleId,
          adminUser.active ? 1 : 0,
          adminUser.seeded ? 1 : 0,
          adminUser.featuresJson,
          adminUser.devicesJson,
          nowIso,
          nowIso
        );

        const created = selectProjectStmt.get(projectId);
        return { seededNow: true, project: created };
      });
    },

    updateProjectLogo(projectId, logo, updatedAt) {
      updateProjectLogoStmt.run(logo, updatedAt, projectId);
      return selectProjectStmt.get(projectId) || null;
    },

    listRoles(projectId) {
      return listRolesStmt.all(projectId);
    },

    getRoleById(projectId, roleId) {
      return selectRoleByIdStmt.get(projectId, roleId) || null;
    },

    getRoleByName(projectId, name) {
      return selectRoleByNameStmt.get(projectId, name) || null;
    },

    createRole({ id, projectId, name, description, isAdmin, seeded, createdAt, updatedAt }) {
      insertRoleStmt.run(
        id,
        projectId,
        name,
        description,
        isAdmin ? 1 : 0,
        seeded ? 1 : 0,
        createdAt,
        updatedAt
      );
      return selectRoleByIdStmt.get(projectId, id) || null;
    },

    updateRole({ id, projectId, name, description, updatedAt }) {
      updateRoleStmt.run(name, description, updatedAt, projectId, id);
      return selectRoleByIdStmt.get(projectId, id) || null;
    },

    deleteRole(projectId, roleId) {
      const result = deleteRoleStmt.run(projectId, roleId);
      return Number(result?.changes || 0) > 0;
    },

    countUsersByRole(projectId, roleId) {
      const row = countUsersByRoleStmt.get(projectId, roleId);
      return Number(row?.cnt || 0);
    },

    countRoles(projectId) {
      const row = countRolesStmt.get(projectId);
      return Number(row?.cnt || 0);
    },

    listUsers(projectId) {
      return listUsersStmt.all(projectId);
    },

    getUserById(projectId, userId) {
      return selectUserByIdStmt.get(projectId, userId) || null;
    },

    getUserByUsername(projectId, username) {
      return selectUserByUsernameStmt.get(projectId, username) || null;
    },

    createUser({
      id,
      projectId,
      username,
      passwordHash,
      roleId,
      active,
      seeded,
      featuresJson,
      devicesJson,
      createdAt,
      updatedAt,
    }) {
      insertUserStmt.run(
        id,
        projectId,
        username,
        passwordHash,
        roleId,
        active ? 1 : 0,
        seeded ? 1 : 0,
        featuresJson,
        devicesJson,
        createdAt,
        updatedAt
      );
      return selectUserByIdStmt.get(projectId, id) || null;
    },

    updateUser({
      id,
      projectId,
      username,
      passwordHash,
      roleId,
      active,
      featuresJson,
      devicesJson,
      updatedAt,
    }) {
      if (passwordHash) {
        updateUserWithPasswordStmt.run(
          username,
          passwordHash,
          roleId,
          active ? 1 : 0,
          featuresJson,
          devicesJson,
          updatedAt,
          projectId,
          id
        );
      } else {
        updateUserWithoutPasswordStmt.run(
          username,
          roleId,
          active ? 1 : 0,
          featuresJson,
          devicesJson,
          updatedAt,
          projectId,
          id
        );
      }
      return selectUserByIdStmt.get(projectId, id) || null;
    },

    updateUserPassword({ id, projectId, passwordHash, updatedAt }) {
      const result = updateUserPasswordStmt.run(passwordHash, updatedAt, projectId, id);
      return Number(result?.changes || 0) > 0;
    },

    deleteUser(projectId, userId) {
      const result = deleteUserStmt.run(projectId, userId);
      return Number(result?.changes || 0) > 0;
    },

    countActiveAdmins(projectId, excludeUserId = null) {
      const row = excludeUserId
        ? countActiveAdminsExcludingStmt.get(projectId, excludeUserId)
        : countActiveAdminsAllStmt.get(projectId);
      return Number(row?.cnt || 0);
    },

    getUserStats(projectId) {
      const row = countUserStatsStmt.get(projectId);
      return {
        total: Number(row?.total || 0),
        active: Number(row?.active_count || 0),
        disabled: Number(row?.disabled_count || 0),
      };
    },

    createSession({ tokenHash, projectId, userId, createdAtMs, expiresAtMs, lastSeenMs, ip, userAgent }) {
      insertSessionStmt.run(
        tokenHash,
        projectId,
        userId,
        createdAtMs,
        expiresAtMs,
        lastSeenMs,
        ip ?? null,
        userAgent ?? null
      );
    },

    getSessionWithUser(tokenHash, projectId) {
      return selectSessionWithUserStmt.get(tokenHash, projectId) || null;
    },

    getSessionWithUserByHash(tokenHash) {
      return selectSessionWithUserByHashStmt.get(tokenHash) || null;
    },

    getSessionByHash(tokenHash) {
      return selectSessionByHashStmt.get(tokenHash) || null;
    },

    touchSession(tokenHash, lastSeenMs) {
      touchSessionStmt.run(lastSeenMs, tokenHash);
    },

    deleteSession(tokenHash) {
      const result = deleteSessionByHashStmt.run(tokenHash);
      return Number(result?.changes || 0) > 0;
    },

    deleteSessionsByUser(projectId, userId) {
      const result = deleteSessionsByUserStmt.run(projectId, userId);
      return Number(result?.changes || 0);
    },

    deleteSessionsByUserExcept(projectId, userId, keepTokenHash) {
      const result = deleteSessionsByUserExceptStmt.run(projectId, userId, keepTokenHash);
      return Number(result?.changes || 0);
    },

    deleteExpiredSessions(nowMs) {
      const result = deleteExpiredSessionsStmt.run(nowMs);
      return Number(result?.changes || 0);
    },

    countActiveSessions(projectId, nowMs) {
      const row = countActiveSessionsStmt.get(projectId, nowMs);
      return Number(row?.cnt || 0);
    },
  };
}
