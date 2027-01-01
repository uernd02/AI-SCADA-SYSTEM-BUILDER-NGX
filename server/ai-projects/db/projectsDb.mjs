// Dedicated SQLite connection manager for AI Builder Projects (data/ngx-projects.sqlite).
// Strictly isolated from the Device Knowledge Catalogue database (data/ngx3-state.sqlite).

import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DATA_DIR = path.resolve(__dirname, '..', '..', '..', 'data');
const SCHEMA_PATH = path.join(__dirname, 'schema.sql');
const PROJECTS_DB_FILENAME = 'ngx-projects.sqlite';

let dbInstance = null;
let dbFilePath = null;
let txDepth = 0;

function nowIso() {
  return new Date().toISOString();
}

/**
 * Idempotent schema migration for pre-existing `ngx-projects.sqlite` databases.
 * Runs `PRAGMA table_info(ngx_builder_projects)` and adds `parent_project_id` and
 * `sub_scada_order` cleanly if missing, before schema indexes referencing them execute.
 *
 * @param {DatabaseSync} db
 */
function ensureSubScadaSchemaMigrations(db) {
  const existingTable = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ngx_builder_projects'")
    .get();
  if (!existingTable) return;

  const columns = db.prepare('PRAGMA table_info(ngx_builder_projects)').all();
  const columnNames = new Set(columns.map(col => col.name));

  if (!columnNames.has('parent_project_id')) {
    db.exec(
      'ALTER TABLE ngx_builder_projects ADD COLUMN parent_project_id TEXT REFERENCES ngx_builder_projects(id) ON DELETE CASCADE',
    );
  }
  if (!columnNames.has('sub_scada_order')) {
    db.exec(
      'ALTER TABLE ngx_builder_projects ADD COLUMN sub_scada_order INTEGER NOT NULL DEFAULT 0',
    );
  }
}

/**
 * Initialize and open the dedicated projects SQLite database (`data/ngx-projects.sqlite`).
 * Applies WAL mode, foreign key enforcement, busy timeout, schema DDL, and default agent settings seed.
 *
 * @param {string} [dataDir] Directory in which `ngx-projects.sqlite` will be stored.
 * @returns {DatabaseSync}
 */
export function initProjectsDb(dataDir = DEFAULT_DATA_DIR) {
  const resolvedDir = path.resolve(dataDir || DEFAULT_DATA_DIR);
  const targetPath = path.join(resolvedDir, PROJECTS_DB_FILENAME);

  if (dbInstance && dbFilePath === targetPath) {
    return dbInstance;
  }

  if (dbInstance) {
    closeProjectsDb();
  }

  fs.mkdirSync(resolvedDir, { recursive: true });

  const db = new DatabaseSync(targetPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
  `);

  // Upgrade existing databases before executing schema DDL so new indexes apply cleanly.
  ensureSubScadaSchemaMigrations(db);

  const schemaSql = fs.readFileSync(SCHEMA_PATH, 'utf8');
  db.exec(schemaSql);

  // Idempotent post-check ensuring columns & indexes exist on every startup.
  ensureSubScadaSchemaMigrations(db);
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_ngx_builder_projects_parent
      ON ngx_builder_projects(parent_project_id, sub_scada_order);
    CREATE INDEX IF NOT EXISTS idx_ngx_sub_scada_device_links_main
      ON ngx_sub_scada_device_links(main_project_id, main_device_id);
  `);

  db.prepare(`
    INSERT OR IGNORE INTO ngx_agent_settings (
      id,
      provider,
      ollama_base_url,
      ollama_model,
      gemini_model,
      gemini_timeout_seconds,
      gemini_fallback,
      openai_model,
      updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    'default',
    'ollama',
    'http://127.0.0.1:11434',
    'qwen2.5:3b',
    'gemini-2.5-flash',
    90,
    1,
    'gpt-4.1-mini',
    nowIso(),
  );

  dbInstance = db;
  dbFilePath = targetPath;
  txDepth = 0;
  return dbInstance;
}

/**
 * Return the active projects SQLite DatabaseSync handle.
 * Throws if `initProjectsDb()` has not been called yet.
 *
 * @returns {DatabaseSync}
 */
export function getProjectsDb() {
  if (!dbInstance) {
    throw new Error('Projects database is not initialized. Call initProjectsDb(dataDir) first.');
  }
  return dbInstance;
}

/**
 * Return the absolute path of the currently opened projects SQLite database, or null if closed.
 *
 * @returns {string | null}
 */
export function getProjectsDbPath() {
  return dbFilePath;
}

/**
 * Close the active projects SQLite database connection if open.
 */
export function closeProjectsDb() {
  if (dbInstance) {
    try {
      dbInstance.close();
    } finally {
      dbInstance = null;
      dbFilePath = null;
      txDepth = 0;
    }
  }
}

/**
 * Execute a synchronous callback inside an atomic SQLite transaction (supporting nested savepoints).
 *
 * @template T
 * @param {(db: DatabaseSync) => T} work
 * @returns {T}
 */
export function runProjectsTransaction(work) {
  const db = getProjectsDb();
  const depth = txDepth;
  const savepoint = `sp_ngx_proj_${depth}`;

  if (depth === 0) {
    db.exec('BEGIN IMMEDIATE');
  } else {
    db.exec(`SAVEPOINT ${savepoint}`);
  }
  txDepth += 1;

  try {
    const result = work(db);
    txDepth -= 1;
    if (depth === 0) {
      db.exec('COMMIT');
    } else {
      db.exec(`RELEASE SAVEPOINT ${savepoint}`);
    }
    return result;
  } catch (err) {
    txDepth -= 1;
    try {
      if (depth === 0) {
        db.exec('ROLLBACK');
      } else {
        db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
        db.exec(`RELEASE SAVEPOINT ${savepoint}`);
      }
    } catch {
      // Preserve original error if rollback fails.
    }
    throw err;
  }
}
