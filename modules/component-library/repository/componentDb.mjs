// Dedicated SQLite WAL database manager for the Component Library (<dataDir>/ngx-components.sqlite).
// Strictly Node.js 24 built-ins ONLY (node:sqlite, node:fs, node:path, node:url).

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_DIR = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA_SQL_PATH = path.join(REPO_DIR, 'schema.sql');
const SCHEMA_DDL = readFileSync(SCHEMA_SQL_PATH, 'utf8');

/**
 * Create and initialize the dedicated Component Library SQLite WAL database.
 *
 * @param {{ dataDir?: string, dbPath?: string }} [options]
 */
export function createComponentDb({ dataDir, dbPath } = {}) {
  const resolvedDataDir = dataDir
    ? path.resolve(dataDir)
    : (dbPath ? path.dirname(path.resolve(dbPath)) : path.resolve(process.cwd(), 'data'));

  const resolvedDbPath = dbPath
    ? path.resolve(dbPath)
    : path.join(resolvedDataDir, 'ngx-components.sqlite');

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

  db.exec(SCHEMA_DDL);

  function assertOpen() {
    if (closed) {
      throw new Error('Component Library SQLite database is already closed.');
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
   * Run a synchronous callback inside a SQLite transaction (with nested savepoint support).
   *
   * @template T
   * @param {() => T} fn
   * @returns {T}
   */
  function runInTx(fn) {
    assertOpen();
    if (typeof fn !== 'function') {
      throw new TypeError('runInTx requires a synchronous function.');
    }
    const isOuter = txDepth === 0;
    const spName = `cmp_sp_${txDepth}`;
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
        // Ignore rollback cleanup failure so original error propagates cleanly.
      }
      throw err;
    }
  }

  function ping() {
    assertOpen();
    const row = db.prepare('SELECT 1 AS ok').get();
    return Number(row?.ok) === 1;
  }

  function close() {
    if (closed) return;
    closed = true;
    try {
      db.close();
    } catch {
      // Ignore already-closed errors on shutdown.
    }
  }

  return {
    db,
    dbPath: resolvedDbPath,
    dataDir: resolvedDataDir,
    exec,
    prepare,
    runInTx,
    ping,
    close,
  };
}
