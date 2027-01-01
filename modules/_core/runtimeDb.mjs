// Dedicated SQLite WAL manager for MERGE AI SCADA modular feature runtime.
// Strictly uses Node.js built-ins ONLY (node:sqlite, node:fs, node:path).
// Feature modules create and manage their own tables via runtimeDb.exec(...).

import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';

const CORE_SCHEMA_DDL = `
CREATE TABLE IF NOT EXISTS ngx_feature_configs (
  project_id TEXT PRIMARY KEY,
  config_revision INTEGER NOT NULL DEFAULT 1,
  config_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ngx_feature_config_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  config_revision INTEGER NOT NULL,
  config_json TEXT NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ngx_feature_config_history_proj_rev
  ON ngx_feature_config_history (project_id, config_revision DESC);

CREATE TABLE IF NOT EXISTS ngx_tag_registry (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  tag_name TEXT NOT NULL,
  device_id TEXT,
  device_name TEXT,
  protocol TEXT,
  data_type TEXT,
  unit TEXT,
  access TEXT,
  UNIQUE(project_id, tag_name)
);

CREATE INDEX IF NOT EXISTS idx_ngx_tag_registry_project
  ON ngx_tag_registry (project_id);
`;

function normalizeNullableString(value) {
  if (value === undefined || value === null) return null;
  const s = String(value).trim();
  return s.length > 0 ? s : null;
}

function safeFileSize(filePath) {
  try {
    return existsSync(filePath) ? statSync(filePath).size : 0;
  } catch {
    return 0;
  }
}

/**
 * Create and initialize a dedicated WAL-mode SQLite database for modular SCADA features.
 *
 * @param {{ dataDir?: string, dbPath?: string }} [options]
 */
export function createRuntimeDb({ dataDir, dbPath } = {}) {
  const resolvedDbPath = dbPath
    ? path.resolve(dbPath)
    : path.join(path.resolve(dataDir || path.join(process.cwd(), 'data')), 'ngx-features.sqlite');

  mkdirSync(path.dirname(resolvedDbPath), { recursive: true });

  const db = new DatabaseSync(resolvedDbPath);
  let closed = false;
  let txDepth = 0;

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    PRAGMA temp_store = MEMORY;
  `);

  db.exec(CORE_SCHEMA_DDL);

  const upsertTagStmt = db.prepare(`
    INSERT INTO ngx_tag_registry (
      project_id, tag_name, device_id, device_name, protocol, data_type, unit, access
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(project_id, tag_name) DO UPDATE SET
      device_id = COALESCE(excluded.device_id, ngx_tag_registry.device_id),
      device_name = COALESCE(excluded.device_name, ngx_tag_registry.device_name),
      protocol = COALESCE(excluded.protocol, ngx_tag_registry.protocol),
      data_type = COALESCE(excluded.data_type, ngx_tag_registry.data_type),
      unit = COALESCE(excluded.unit, ngx_tag_registry.unit),
      access = COALESCE(excluded.access, ngx_tag_registry.access)
  `);

  const selectTagIdStmt = db.prepare(`
    SELECT id FROM ngx_tag_registry WHERE project_id = ? AND tag_name = ?
  `);

  const selectTagByIdStmt = db.prepare(`
    SELECT id, project_id, tag_name, device_id, device_name, protocol, data_type, unit, access
    FROM ngx_tag_registry
    WHERE id = ?
  `);

  const listProjectTagsStmt = db.prepare(`
    SELECT id, project_id, tag_name, device_id, device_name, protocol, data_type, unit, access
    FROM ngx_tag_registry
    WHERE project_id = ?
    ORDER BY tag_name ASC
  `);

  // High-throughput cache: `${projectId}\0${tagName}` -> { id: number, metaSig: string }
  const tagCache = new Map();

  function assertOpen() {
    if (closed) {
      throw new Error('Runtime SQLite database is already closed.');
    }
  }

  /**
   * Execute DDL or SQL statements directly on the database.
   *
   * @param {string} sql
   */
  function exec(sql) {
    assertOpen();
    return db.exec(sql);
  }

  /**
   * Run a synchronous function inside a SQLite transaction (supports nested calls via SAVEPOINT).
   *
   * @template T
   * @param {() => T} fn
   * @returns {T}
   */
  function runInTx(fn) {
    assertOpen();
    if (typeof fn !== 'function') {
      throw new TypeError('runInTx requires a synchronous callback function.');
    }
    const isOuter = txDepth === 0;
    const spName = `ngx_sp_${txDepth}`;
    if (isOuter) {
      db.exec('BEGIN IMMEDIATE');
    } else {
      db.exec(`SAVEPOINT ${spName}`);
    }
    txDepth++;
    try {
      const result = fn();
      if (result && typeof result.then === 'function') {
        throw new Error('runInTx callback must be synchronous (node:sqlite DatabaseSync does not support async transactions).');
      }
      txDepth--;
      if (isOuter) {
        db.exec('COMMIT');
      } else {
        db.exec(`RELEASE SAVEPOINT ${spName}`);
      }
      return result;
    } catch (error) {
      txDepth--;
      try {
        if (isOuter) {
          db.exec('ROLLBACK');
        } else {
          db.exec(`ROLLBACK TO SAVEPOINT ${spName}`);
          db.exec(`RELEASE SAVEPOINT ${spName}`);
        }
      } catch {
        // Ignore rollback cleanup failure so original error propagates cleanly.
      }
      throw error;
    }
  }

  /**
   * Resolve or create a compact integer tag_id in ngx_tag_registry (cached in-memory).
   *
   * @param {string} projectId
   * @param {{ tagName: string, deviceId?: string, deviceName?: string, protocol?: string, dataType?: string, unit?: string, access?: string }} meta
   * @returns {number}
   */
  function ensureTagId(projectId, meta = {}) {
    assertOpen();
    const pid = normalizeNullableString(projectId);
    const tagName = normalizeNullableString(meta?.tagName ?? meta?.tag);
    if (!pid || !tagName) {
      throw new Error('ensureTagId requires non-empty projectId and tagName.');
    }

    const deviceId = normalizeNullableString(meta.deviceId);
    const deviceName = normalizeNullableString(meta.deviceName);
    const protocol = normalizeNullableString(meta.protocol);
    const dataType = normalizeNullableString(meta.dataType);
    const unit = normalizeNullableString(meta.unit);
    const access = normalizeNullableString(meta.access);

    const cacheKey = `${pid}\0${tagName}`;
    const metaSig = `${deviceId ?? ''}|${deviceName ?? ''}|${protocol ?? ''}|${dataType ?? ''}|${unit ?? ''}|${access ?? ''}`;
    const cached = tagCache.get(cacheKey);
    if (cached && cached.metaSig === metaSig) {
      return cached.id;
    }

    upsertTagStmt.run(pid, tagName, deviceId, deviceName, protocol, dataType, unit, access);
    const row = selectTagIdStmt.get(pid, tagName);
    if (!row || !Number.isInteger(Number(row.id))) {
      throw new Error(`Failed to resolve tag_id for ${pid}:${tagName}.`);
    }
    const id = Number(row.id);
    tagCache.set(cacheKey, { id, metaSig });
    return id;
  }

  /**
   * Look up a registered tag row by integer tag_id.
   *
   * @param {number} id
   */
  function getTagById(id) {
    assertOpen();
    const row = selectTagByIdStmt.get(Number(id));
    if (!row) return null;
    return {
      id: Number(row.id),
      projectId: row.project_id,
      tagName: row.tag_name,
      deviceId: row.device_id,
      deviceName: row.device_name,
      protocol: row.protocol,
      dataType: row.data_type,
      unit: row.unit,
      access: row.access,
    };
  }

  /**
   * List all registered tags for a project from ngx_tag_registry.
   *
   * @param {string} projectId
   */
  function listRegisteredTags(projectId) {
    assertOpen();
    const rows = listProjectTagsStmt.all(String(projectId));
    return rows.map((row) => ({
      id: Number(row.id),
      projectId: row.project_id,
      tagName: row.tag_name,
      deviceId: row.device_id,
      deviceName: row.device_name,
      protocol: row.protocol,
      dataType: row.data_type,
      unit: row.unit,
      access: row.access,
    }));
  }

  /**
   * Return storage & WAL diagnostics for this SQLite database.
   */
  function getStats() {
    assertOpen();
    const pageCountRow = db.prepare('PRAGMA page_count').get();
    const pageSizeRow = db.prepare('PRAGMA page_size').get();
    const journalRow = db.prepare('PRAGMA journal_mode').get();
    const tableRows = db.prepare(`
      SELECT name FROM sqlite_master
      WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
      ORDER BY name ASC
    `).all();

    const pageCount = Number(pageCountRow?.page_count ?? 0);
    const pageSize = Number(pageSizeRow?.page_size ?? 0);
    const sizeBytes = safeFileSize(resolvedDbPath);
    const walSizeBytes = safeFileSize(`${resolvedDbPath}-wal`);

    return {
      dbPath: resolvedDbPath,
      journalMode: String(journalRow?.journal_mode ?? 'unknown'),
      pageCount,
      pageSize,
      logicalSizeBytes: pageCount * pageSize,
      sizeBytes,
      walSizeBytes,
      totalDiskBytes: sizeBytes + walSizeBytes,
      cachedTagIds: tagCache.size,
      tables: tableRows.map((r) => r.name),
    };
  }

  /**
   * Close the SQLite database safely (idempotent).
   */
  function close() {
    if (closed) return;
    closed = true;
    tagCache.clear();
    try {
      db.close();
    } catch {
      // Ignore already-closed errors on shutdown.
    }
  }

  return {
    db,
    dbPath: resolvedDbPath,
    exec,
    runInTx,
    ensureTagId,
    getTagById,
    listRegisteredTags,
    close,
    getStats,
  };
}
