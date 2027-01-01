// Pure SQLite WAL persistence layer for Main System Builder Auth & RBAC.
// Dedicated database: <dataDir>/ngx-builder-auth.sqlite using Node.js built-in node:sqlite.
// STRICTLY PURE PERSISTENCE: Parameterized statements ONLY, zero HTTP, zero crypto/hashing.

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const DEFAULT_BUILDER_AUTH_DB_FILENAME = 'ngx-builder-auth.sqlite';

/**
 * Create the dedicated SQLite WAL repository for builder-auth.
 *
 * @param {{ dataDir?: string, dbPath?: string }} [options]
 */
export function createBuilderAuthRepository({ dataDir, dbPath } = {}) {
  const resolvedDbPath = dbPath
    ? path.resolve(dbPath)
    : path.join(path.resolve(dataDir || process.cwd()), DEFAULT_BUILDER_AUTH_DB_FILENAME);

  const parentDir = path.dirname(resolvedDbPath);
  if (!fs.existsSync(parentDir)) {
    fs.mkdirSync(parentDir, { recursive: true });
  }

  const db = new DatabaseSync(resolvedDbPath);
  let closed = false;

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    PRAGMA synchronous = NORMAL;

    CREATE TABLE IF NOT EXISTS builder_roles (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE COLLATE NOCASE,
      description TEXT NOT NULL DEFAULT '',
      is_admin INTEGER NOT NULL DEFAULT 0,
      seeded INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS builder_users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      role_id TEXT NOT NULL REFERENCES builder_roles(id) ON DELETE RESTRICT,
      active INTEGER NOT NULL DEFAULT 1,
      seeded INTEGER NOT NULL DEFAULT 0,
      features_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS builder_sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES builder_users(id) ON DELETE CASCADE,
      created_at_ms INTEGER NOT NULL,
      expires_at_ms INTEGER NOT NULL,
      last_seen_ms INTEGER NOT NULL,
      ip TEXT,
      user_agent TEXT
    );

    CREATE TABLE IF NOT EXISTS builder_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_builder_users_role_id
      ON builder_users(role_id);

    CREATE INDEX IF NOT EXISTS idx_builder_sessions_user_id
      ON builder_sessions(user_id);

    CREATE INDEX IF NOT EXISTS idx_builder_sessions_expires_at
      ON builder_sessions(expires_at_ms);
  `);

  // Prepared statements — strictly parameterized, zero SQL string interpolation.
  const stmts = {
    // Roles
    countRoles: db.prepare('SELECT COUNT(*) AS cnt FROM builder_roles'),
    listRoles: db.prepare(`
      SELECT
        r.id,
        r.name,
        r.description,
        r.is_admin,
        r.seeded,
        r.created_at,
        r.updated_at,
        COUNT(u.id) AS user_count
      FROM builder_roles r
      LEFT JOIN builder_users u ON u.role_id = r.id
      GROUP BY r.id
      ORDER BY r.is_admin DESC, r.seeded DESC, r.name COLLATE NOCASE ASC
    `),
    findRoleById: db.prepare(`
      SELECT
        r.id,
        r.name,
        r.description,
        r.is_admin,
        r.seeded,
        r.created_at,
        r.updated_at,
        COUNT(u.id) AS user_count
      FROM builder_roles r
      LEFT JOIN builder_users u ON u.role_id = r.id
      WHERE r.id = ?
      GROUP BY r.id
    `),
    findRoleByName: db.prepare(`
      SELECT
        r.id,
        r.name,
        r.description,
        r.is_admin,
        r.seeded,
        r.created_at,
        r.updated_at,
        (SELECT COUNT(*) FROM builder_users u WHERE u.role_id = r.id) AS user_count
      FROM builder_roles r
      WHERE r.name = ? COLLATE NOCASE
    `),
    findFirstAdminRole: db.prepare(`
      SELECT id, name, description, is_admin, seeded, created_at, updated_at
      FROM builder_roles
      WHERE is_admin = 1
      ORDER BY seeded DESC, created_at ASC
      LIMIT 1
    `),
    insertRole: db.prepare(`
      INSERT INTO builder_roles (id, name, description, is_admin, seeded, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `),
    updateRole: db.prepare(`
      UPDATE builder_roles
      SET name = ?, description = ?, updated_at = ?
      WHERE id = ?
    `),
    deleteRole: db.prepare('DELETE FROM builder_roles WHERE id = ?'),
    countUsersByRoleId: db.prepare('SELECT COUNT(*) AS cnt FROM builder_users WHERE role_id = ?'),

    // Users
    countUsers: db.prepare('SELECT COUNT(*) AS cnt FROM builder_users'),
    countActiveUsers: db.prepare('SELECT COUNT(*) AS cnt FROM builder_users WHERE active = 1'),
    countDisabledUsers: db.prepare('SELECT COUNT(*) AS cnt FROM builder_users WHERE active = 0'),
    countActiveAdmins: db.prepare(`
      SELECT COUNT(*) AS cnt
      FROM builder_users u
      INNER JOIN builder_roles r ON r.id = u.role_id
      WHERE u.active = 1 AND r.is_admin = 1
    `),
    listUsers: db.prepare(`
      SELECT
        u.id,
        u.username,
        u.role_id,
        r.name AS role_name,
        r.is_admin AS is_admin,
        u.active,
        u.seeded,
        u.features_json,
        u.created_at,
        u.updated_at
      FROM builder_users u
      INNER JOIN builder_roles r ON r.id = u.role_id
      ORDER BY u.seeded DESC, r.is_admin DESC, u.username COLLATE NOCASE ASC
    `),
    findUserById: db.prepare(`
      SELECT
        u.id,
        u.username,
        u.password_hash,
        u.role_id,
        r.name AS role_name,
        r.is_admin AS is_admin,
        u.active,
        u.seeded,
        u.features_json,
        u.created_at,
        u.updated_at
      FROM builder_users u
      INNER JOIN builder_roles r ON r.id = u.role_id
      WHERE u.id = ?
    `),
    findUserByUsername: db.prepare(`
      SELECT
        u.id,
        u.username,
        u.password_hash,
        u.role_id,
        r.name AS role_name,
        r.is_admin AS is_admin,
        u.active,
        u.seeded,
        u.features_json,
        u.created_at,
        u.updated_at
      FROM builder_users u
      INNER JOIN builder_roles r ON r.id = u.role_id
      WHERE u.username = ? COLLATE NOCASE
    `),
    insertUser: db.prepare(`
      INSERT INTO builder_users (
        id, username, password_hash, role_id, active, seeded, features_json, created_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    updateUser: db.prepare(`
      UPDATE builder_users
      SET username = ?, password_hash = ?, role_id = ?, active = ?, features_json = ?, updated_at = ?
      WHERE id = ?
    `),
    updateUserPassword: db.prepare(`
      UPDATE builder_users
      SET password_hash = ?, updated_at = ?
      WHERE id = ?
    `),
    deleteUser: db.prepare('DELETE FROM builder_users WHERE id = ?'),

    // Sessions
    insertSession: db.prepare(`
      INSERT INTO builder_sessions (
        token_hash, user_id, created_at_ms, expires_at_ms, last_seen_ms, ip, user_agent
      )
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `),
    findSessionWithUser: db.prepare(`
      SELECT
        s.token_hash,
        s.user_id,
        s.created_at_ms,
        s.expires_at_ms,
        s.last_seen_ms,
        s.ip,
        s.user_agent,
        u.id,
        u.username,
        u.role_id,
        r.name AS role_name,
        r.is_admin AS is_admin,
        u.active,
        u.seeded,
        u.features_json,
        u.created_at,
        u.updated_at
      FROM builder_sessions s
      INNER JOIN builder_users u ON u.id = s.user_id
      INNER JOIN builder_roles r ON r.id = u.role_id
      WHERE s.token_hash = ?
    `),
    touchSession: db.prepare(`
      UPDATE builder_sessions
      SET last_seen_ms = ?
      WHERE token_hash = ?
    `),
    deleteSessionByTokenHash: db.prepare('DELETE FROM builder_sessions WHERE token_hash = ?'),
    deleteSessionsByUserId: db.prepare('DELETE FROM builder_sessions WHERE user_id = ?'),
    deleteOtherSessionsByUserId: db.prepare(
      'DELETE FROM builder_sessions WHERE user_id = ? AND token_hash != ?',
    ),
    deleteExpiredSessions: db.prepare('DELETE FROM builder_sessions WHERE expires_at_ms <= ?'),
    countActiveSessions: db.prepare(`
      SELECT COUNT(*) AS cnt
      FROM builder_sessions s
      INNER JOIN builder_users u ON u.id = s.user_id
      WHERE s.expires_at_ms > ? AND u.active = 1
    `),

    // Settings
    getSetting: db.prepare('SELECT value, updated_at FROM builder_settings WHERE key = ?'),
    setSetting: db.prepare(`
      INSERT INTO builder_settings (key, value, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        value = excluded.value,
        updated_at = excluded.updated_at
    `),
  };

  function runInTransaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Ignore rollback failure if transaction was already aborted by SQLite.
      }
      throw err;
    }
  }

  return {
    dbPath: resolvedDbPath,

    runInTransaction,

    // Roles
    countRoles() {
      return Number(stmts.countRoles.get()?.cnt ?? 0);
    },
    listRolesWithUserCounts() {
      return stmts.listRoles.all();
    },
    findRoleById(id) {
      return stmts.findRoleById.get(id) || null;
    },
    findRoleByName(name) {
      return stmts.findRoleByName.get(name) || null;
    },
    findFirstAdminRole() {
      return stmts.findFirstAdminRole.get() || null;
    },
    insertRole({ id, name, description, is_admin, seeded, created_at, updated_at }) {
      stmts.insertRole.run(
        id,
        name,
        description,
        is_admin ? 1 : 0,
        seeded ? 1 : 0,
        created_at,
        updated_at,
      );
      return stmts.findRoleById.get(id) || null;
    },
    updateRole({ id, name, description, updated_at }) {
      stmts.updateRole.run(name, description, updated_at, id);
      return stmts.findRoleById.get(id) || null;
    },
    deleteRole(id) {
      const info = stmts.deleteRole.run(id);
      return Number(info?.changes ?? 0) > 0;
    },
    countUsersByRoleId(roleId) {
      return Number(stmts.countUsersByRoleId.get(roleId)?.cnt ?? 0);
    },

    // Users
    countUsers() {
      return Number(stmts.countUsers.get()?.cnt ?? 0);
    },
    countActiveUsers() {
      return Number(stmts.countActiveUsers.get()?.cnt ?? 0);
    },
    countDisabledUsers() {
      return Number(stmts.countDisabledUsers.get()?.cnt ?? 0);
    },
    countActiveAdmins() {
      return Number(stmts.countActiveAdmins.get()?.cnt ?? 0);
    },
    listUsersWithRoles() {
      return stmts.listUsers.all();
    },
    findUserById(id) {
      return stmts.findUserById.get(id) || null;
    },
    findUserByUsername(username) {
      return stmts.findUserByUsername.get(username) || null;
    },
    insertUser({
      id,
      username,
      password_hash,
      role_id,
      active,
      seeded,
      features_json,
      created_at,
      updated_at,
    }) {
      stmts.insertUser.run(
        id,
        username,
        password_hash,
        role_id,
        active ? 1 : 0,
        seeded ? 1 : 0,
        features_json,
        created_at,
        updated_at,
      );
      return stmts.findUserById.get(id) || null;
    },
    updateUser({ id, username, password_hash, role_id, active, features_json, updated_at }) {
      stmts.updateUser.run(
        username,
        password_hash,
        role_id,
        active ? 1 : 0,
        features_json,
        updated_at,
        id,
      );
      return stmts.findUserById.get(id) || null;
    },
    updateUserPassword({ id, password_hash, updated_at }) {
      stmts.updateUserPassword.run(password_hash, updated_at, id);
      return stmts.findUserById.get(id) || null;
    },
    deleteUser(id) {
      const info = stmts.deleteUser.run(id);
      return Number(info?.changes ?? 0) > 0;
    },

    // Sessions
    insertSession({ token_hash, user_id, created_at_ms, expires_at_ms, last_seen_ms, ip, user_agent }) {
      stmts.insertSession.run(
        token_hash,
        user_id,
        created_at_ms,
        expires_at_ms,
        last_seen_ms,
        ip ?? null,
        user_agent ?? null,
      );
    },
    findSessionWithUserByTokenHash(tokenHash) {
      return stmts.findSessionWithUser.get(tokenHash) || null;
    },
    touchSession(tokenHash, lastSeenMs) {
      stmts.touchSession.run(lastSeenMs, tokenHash);
    },
    deleteSessionByTokenHash(tokenHash) {
      const info = stmts.deleteSessionByTokenHash.run(tokenHash);
      return Number(info?.changes ?? 0) > 0;
    },
    deleteSessionsByUserId(userId) {
      const info = stmts.deleteSessionsByUserId.run(userId);
      return Number(info?.changes ?? 0);
    },
    deleteOtherSessionsByUserId(userId, keepTokenHash) {
      const info = stmts.deleteOtherSessionsByUserId.run(userId, keepTokenHash);
      return Number(info?.changes ?? 0);
    },
    deleteExpiredSessions(nowMs) {
      const info = stmts.deleteExpiredSessions.run(nowMs);
      return Number(info?.changes ?? 0);
    },
    countActiveSessions(nowMs) {
      return Number(stmts.countActiveSessions.get(nowMs)?.cnt ?? 0);
    },

    // Settings
    getSetting(key) {
      const row = stmts.getSetting.get(key);
      return row ? String(row.value) : null;
    },
    setSetting(key, value, updatedAt) {
      stmts.setSetting.run(key, String(value), updatedAt);
    },

    // Lifecycle
    close() {
      if (closed) return;
      closed = true;
      db.close();
    },
  };
}
