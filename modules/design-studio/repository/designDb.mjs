// Dedicated SQLite WAL database manager for Build Design (2D/3D Studio).
// Strictly Node.js built-ins ONLY (node:sqlite, node:fs, node:path).

import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const SCHEMA_SQL = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');

function safeFileSize(filePath) {
  try {
    return existsSync(filePath) ? statSync(filePath).size : 0;
  } catch {
    return 0;
  }
}

/**
 * Open and initialize `<dataDir>/ngx-designs.sqlite` in WAL mode with foreign keys enabled.
 *
 * @param {{ dataDir?: string, dbPath?: string }} [options]
 */
export function createDesignDb({ dataDir, dbPath } = {}) {
  const resolvedDbPath = dbPath
    ? path.resolve(dbPath)
    : path.join(path.resolve(dataDir || path.join(process.cwd(), 'data')), 'ngx-designs.sqlite');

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

  db.exec(SCHEMA_SQL);

  // Safe idempotent schema migration for pre-existing SQLite databases
  const sceneColumns = db.prepare('PRAGMA table_info(design_scenes)').all();
  if (!sceneColumns.some((col) => col.name === 'view_mode')) {
    db.exec("ALTER TABLE design_scenes ADD COLUMN view_mode TEXT NOT NULL DEFAULT 'split'");
  }
  if (!sceneColumns.some((col) => col.name === 'main_view_mode')) {
    db.exec("ALTER TABLE design_scenes ADD COLUMN main_view_mode TEXT NOT NULL DEFAULT 'cards'");
  }

  const nodeColumns = db.prepare('PRAGMA table_info(scene_nodes)').all();
  if (!nodeColumns.some((col) => col.name === 'device_ids_json')) {
    db.exec("ALTER TABLE scene_nodes ADD COLUMN device_ids_json TEXT NOT NULL DEFAULT '[]'");
  }

  // Idempotent backfill of device_ids_json from legacy device_id column
  const legacyDeviceNodes = db.prepare(`
    SELECT node_id, device_id
    FROM scene_nodes
    WHERE device_id IS NOT NULL
      AND TRIM(device_id) != ''
      AND (device_ids_json IS NULL OR device_ids_json = '[]' OR device_ids_json = '')
  `).all();
  if (legacyDeviceNodes.length > 0) {
    const backfillStmt = db.prepare('UPDATE scene_nodes SET device_ids_json = ? WHERE node_id = ?');
    for (const row of legacyDeviceNodes) {
      const trimmed = String(row.device_id || '').trim();
      if (trimmed) {
        backfillStmt.run(JSON.stringify([trimmed]), row.node_id);
      }
    }
  }

  function assertOpen() {
    if (closed) {
      throw new Error('Design Studio SQLite database is already closed.');
    }
  }

  function exec(sql) {
    assertOpen();
    return db.exec(sql);
  }

  function prepare(sql) {
    assertOpen();
    return db.prepare(sql);
  }

  /**
   * Run a synchronous callback inside an atomic SQLite transaction (supports nesting via SAVEPOINT).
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
    const spName = `design_sp_${txDepth}`;
    if (isOuter) {
      db.exec('BEGIN IMMEDIATE');
    } else {
      db.exec(`SAVEPOINT ${spName}`);
    }
    txDepth++;
    try {
      const result = fn();
      if (result && typeof result.then === 'function') {
        throw new Error('runInTx callback must be synchronous.');
      }
      txDepth--;
      if (isOuter) {
        db.exec('COMMIT');
      } else {
        db.exec(`RELEASE SAVEPOINT ${spName}`);
      }
      return result;
    } catch (err) {
      txDepth--;
      try {
        if (isOuter) {
          db.exec('ROLLBACK');
        } else {
          db.exec(`ROLLBACK TO SAVEPOINT ${spName}`);
          db.exec(`RELEASE SAVEPOINT ${spName}`);
        }
      } catch {
        // Preserve original error
      }
      throw err;
    }
  }

  function getStats() {
    assertOpen();
    const journalRow = db.prepare('PRAGMA journal_mode').get();
    const fkRow = db.prepare('PRAGMA foreign_keys').get();
    const sizeBytes = safeFileSize(resolvedDbPath);
    const walSizeBytes = safeFileSize(`${resolvedDbPath}-wal`);
    return {
      dbPath: resolvedDbPath,
      journalMode: String(journalRow?.journal_mode ?? 'unknown'),
      foreignKeys: Number(fkRow?.foreign_keys ?? 0) === 1,
      sizeBytes,
      walSizeBytes,
      totalDiskBytes: sizeBytes + walSizeBytes,
    };
  }

  function close() {
    if (closed) return;
    closed = true;
    try {
      db.close();
    } catch {
      // Idempotent close
    }
  }

  return {
    db,
    dbPath: resolvedDbPath,
    exec,
    prepare,
    runInTx,
    getStats,
    close,
  };
}
