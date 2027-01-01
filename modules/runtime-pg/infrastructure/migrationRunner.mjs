import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { claimRunnableDatabase } from './dbOwnership.mjs';
import { assertSafeIdentifier } from './pgPool.mjs';
import * as timescaleAdapter from './timescaleAdapter.mjs';

export const VALID_MODULE_ORDER = Object.freeze([
  'core',
  'mod_realtime',
  'mod_historian',
  'mod_trends',
  'mod_alarms',
  'mod_events',
  'mod_auth',
  'mod_design',
  'mod_recipes',
  'mod_scheduler',
  'mod_reports',
  'mod_ngx_ai',
  'mod_integrations',
  'mod_redundancy',
]);

const VALID_MODULE_SET = new Set(VALID_MODULE_ORDER);
const MIGRATION_FILE_RE = /^(\d{3})_([a-z0-9_]+)\.sql$/i;
const MIGRATE_LOCK_KEY = 'ngx-runtime-pg-migrate';
const DEFAULT_MIGRATIONS_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'migrations',
);

export class MigrationChecksumError extends Error {
  constructor(moduleKey, version, expectedChecksum, actualChecksum) {
    super(
      `Migration checksum mismatch for ${moduleKey} version ${version}: ` +
        `expected ${expectedChecksum}, found ${actualChecksum}`,
    );
    this.name = 'MigrationChecksumError';
    this.moduleKey = moduleKey;
    this.version = version;
    this.expectedChecksum = expectedChecksum;
    this.actualChecksum = actualChecksum;
  }
}

function sha256Hex(content) {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

function resolveOrderedModules(enabledModules = []) {
  if (!Array.isArray(enabledModules)) {
    throw new TypeError('enabledModules must be an array of module keys.');
  }

  const requested = new Set(['core']);
  for (const mod of enabledModules) {
    if (typeof mod !== 'string' || !VALID_MODULE_SET.has(mod)) {
      throw new RangeError(
        `Unknown runtime-pg module '${String(mod)}'. Allowed modules: ${VALID_MODULE_ORDER.join(', ')}`,
      );
    }
    requested.add(mod);
  }

  return VALID_MODULE_ORDER.filter((mod) => requested.has(mod));
}

function listModuleSqlFiles(moduleDir, moduleKey) {
  if (!fs.existsSync(moduleDir)) {
    throw new Error(`Migrations directory not found for module '${moduleKey}': ${moduleDir}`);
  }

  const entries = fs.readdirSync(moduleDir, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const match = MIGRATION_FILE_RE.exec(entry.name);
    if (!match) continue;
    files.push({
      fileName: entry.name,
      filePath: path.join(moduleDir, entry.name),
      numericVersion: Number.parseInt(match[1], 10),
      paddedVersion: match[1],
      stem: entry.name.replace(/\.sql$/i, ''),
    });
  }

  files.sort((a, b) => {
    if (a.numericVersion !== b.numericVersion) {
      return a.numericVersion - b.numericVersion;
    }
    return a.fileName.localeCompare(b.fileName);
  });

  return files;
}

async function getTableColumns(client, tableName) {
  assertSafeIdentifier(tableName, 'tableName');
  const res = await client.query(
    `SELECT column_name, data_type, is_nullable
     FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = $1`,
    [tableName],
  );
  const map = new Map();
  for (const row of res.rows) {
    map.set(row.column_name, {
      dataType: row.data_type,
      isNullable: row.is_nullable === 'YES',
    });
  }
  return map;
}

function isIntegerSqlType(dataType) {
  return dataType === 'integer' || dataType === 'bigint' || dataType === 'smallint';
}

function formatVersionForColumn(fileMeta, colInfo) {
  if (colInfo && isIntegerSqlType(colInfo.dataType)) {
    return fileMeta.numericVersion;
  }
  return fileMeta.paddedVersion;
}

async function ensureCoreProjectRow(
  client,
  { projectId, projectSlug, projectName, timezone },
) {
  if (!projectId) return;

  const cols = await getTableColumns(client, 'core_projects');
  if (cols.size === 0) return;

  const idCol = cols.has('id') ? 'id' : (cols.has('project_id') ? 'project_id' : null);
  if (!idCol) return;
  assertSafeIdentifier(idCol, 'idCol');

  const existing = await client.query(
    `SELECT 1 FROM public.core_projects WHERE ${idCol} = $1`,
    [projectId],
  );
  if (existing.rowCount > 0) {
    return;
  }

  const nowMs = Date.now();
  const slugCol = cols.has('slug') ? 'slug' : (cols.has('project_slug') ? 'project_slug' : null);
  const nameCol = cols.has('name') ? 'name' : (cols.has('project_name') ? 'project_name' : null);

  const insertCols = [idCol];
  const values = [projectId];

  if (slugCol) {
    assertSafeIdentifier(slugCol, 'slugCol');
    insertCols.push(slugCol);
    values.push(projectSlug || projectId);
  }
  if (nameCol) {
    assertSafeIdentifier(nameCol, 'nameCol');
    insertCols.push(nameCol);
    values.push(projectName || 'MERGE Runnable Project');
  }
  if (cols.has('timezone')) {
    insertCols.push('timezone');
    values.push(timezone || 'UTC');
  }
  if (cols.has('created_at_ms')) {
    insertCols.push('created_at_ms');
    values.push(nowMs);
  }
  if (cols.has('updated_at_ms')) {
    insertCols.push('updated_at_ms');
    values.push(nowMs);
  }

  const placeholders = values.map((_, idx) => `$${idx + 1}`).join(', ');
  await client.query(
    `INSERT INTO public.core_projects (${insertCols.join(', ')})
     VALUES (${placeholders})
     ON CONFLICT (${idCol}) DO NOTHING`,
    values,
  );
}

async function upsertInstalledModule(client, { projectId, moduleKey, latestFileMeta }) {
  if (!projectId) return;

  const cols = await getTableColumns(client, 'core_installed_modules');
  if (cols.size === 0) return;

  const nowMs = Date.now();
  const schemaVerCol = cols.get('schema_version');
  const schemaVersion = latestFileMeta
    ? formatVersionForColumn(latestFileMeta, schemaVerCol)
    : (schemaVerCol && isIntegerSqlType(schemaVerCol.dataType) ? 1 : '001');

  const insertCols = ['project_id', 'module_key', 'status', 'schema_version'];
  const values = [projectId, moduleKey, 'ACTIVE', schemaVersion];

  if (cols.has('installed_at_ms')) {
    insertCols.push('installed_at_ms');
    values.push(nowMs);
  }
  if (cols.has('enabled_at_ms')) {
    insertCols.push('enabled_at_ms');
    values.push(nowMs);
  }
  if (cols.has('created_at_ms')) {
    insertCols.push('created_at_ms');
    values.push(nowMs);
  }
  if (cols.has('updated_at_ms')) {
    insertCols.push('updated_at_ms');
    values.push(nowMs);
  }

  const placeholders = values.map((_, idx) => `$${idx + 1}`).join(', ');
  const updateAssignments = [
    'status = EXCLUDED.status',
    'schema_version = EXCLUDED.schema_version',
  ];
  if (cols.has('updated_at_ms')) {
    updateAssignments.push('updated_at_ms = EXCLUDED.updated_at_ms');
  }

  await client.query(
    `INSERT INTO public.core_installed_modules (${insertCols.join(', ')})
     VALUES (${placeholders})
     ON CONFLICT (project_id, module_key) DO UPDATE
     SET ${updateAssignments.join(', ')}`,
    values,
  );
}

async function recordSchemaMigration(client, migCols, moduleKey, version, checksum, fileName, appliedAtMs) {
  const cols = ['module_key', 'version', 'checksum_sha256', 'applied_at_ms'];
  const vals = [moduleKey, version, checksum, appliedAtMs];

  if (migCols.has('filename')) {
    cols.push('filename');
    vals.push(fileName);
  }

  const placeholders = vals.map((_, idx) => `$${idx + 1}`).join(', ');
  await client.query(
    `INSERT INTO public.core_schema_migrations (${cols.join(', ')})
     VALUES (${placeholders})`,
    vals,
  );
}

async function runWithAdvisoryLock(db, lockName, fn) {
  if (typeof db.withAdvisoryLock === 'function') {
    return db.withAdvisoryLock(lockName, fn);
  }
  if (typeof db.connect === 'function') {
    const client = await db.connect();
    let acquired = false;
    let releaseErr;
    try {
      await client.query('SELECT pg_advisory_lock(hashtext($1))', [lockName]);
      acquired = true;
      return await fn(client);
    } finally {
      if (acquired) {
        try {
          await client.query('SELECT pg_advisory_unlock(hashtext($1))', [lockName]);
        } catch (err) {
          releaseErr = err;
        }
      }
      client.release(releaseErr);
    }
  }
  throw new TypeError('runDynamicMigrations requires a pool created by createPgPool() or a pg.Pool.');
}

/**
 * Dynamically provisions `core` plus ONLY the requested `enabledModules` in strict
 * dependency order inside an advisory-locked PostgreSQL transaction.
 */
export async function runDynamicMigrations(
  db,
  {
    projectId,
    projectSlug,
    projectName = 'MERGE Runnable Project',
    timezone = 'UTC',
    enabledModules = [],
    migrationsRoot = DEFAULT_MIGRATIONS_ROOT,
  } = {},
) {
  const projectScope = (projectSlug || projectId || '').trim();
  if (!projectScope) {
    throw new TypeError('runDynamicMigrations requires projectSlug or projectId.');
  }

  const orderedModules = resolveOrderedModules(enabledModules);

  return runWithAdvisoryLock(db, MIGRATE_LOCK_KEY, async (client) => {
    await client.query('BEGIN');
    try {
      const ownership = await claimRunnableDatabase(client, projectScope);

      await timescaleAdapter.tryEnableTimescaleExtension(client);
      const capabilities = await timescaleAdapter.detectTimescaleCapabilities(client);

      let migCols = await getTableColumns(client, 'core_schema_migrations');
      const appliedMigrations = [];
      const skippedMigrations = [];
      const postMigrateHooks = [];

      for (const moduleKey of orderedModules) {
        const moduleDir = path.join(migrationsRoot, moduleKey);
        const sqlFiles = listModuleSqlFiles(moduleDir, moduleKey);
        const postMigratePath = path.join(moduleDir, 'postMigrate.mjs');
        const hasPostMigrate = fs.existsSync(postMigratePath);

        if (sqlFiles.length === 0 && !hasPostMigrate) {
          throw new Error(`No migration files found for module '${moduleKey}' in ${moduleDir}`);
        }

        let latestFileMeta = null;

        for (const fileMeta of sqlFiles) {
          latestFileMeta = fileMeta;
          const sqlContent = fs.readFileSync(fileMeta.filePath, 'utf8');
          const checksum = sha256Hex(sqlContent);

          if (migCols.size > 0) {
            const versionVal = formatVersionForColumn(fileMeta, migCols.get('version'));
            const existingRes = await client.query(
              `SELECT checksum_sha256
               FROM public.core_schema_migrations
               WHERE module_key = $1
                 AND version = $2`,
              [moduleKey, versionVal],
            );

            if (existingRes.rowCount > 0) {
              const storedChecksum = existingRes.rows[0].checksum_sha256;
              if (storedChecksum !== checksum) {
                throw new MigrationChecksumError(moduleKey, versionVal, storedChecksum, checksum);
              }
              skippedMigrations.push({
                moduleKey,
                version: versionVal,
                fileName: fileMeta.fileName,
                checksumSha256: checksum,
              });
              continue;
            }
          }

          await client.query(sqlContent);

          if (migCols.size === 0) {
            migCols = await getTableColumns(client, 'core_schema_migrations');
          }

          if (migCols.size > 0) {
            const versionVal = formatVersionForColumn(fileMeta, migCols.get('version'));
            const appliedAtMs = Date.now();
            await recordSchemaMigration(
              client,
              migCols,
              moduleKey,
              versionVal,
              checksum,
              fileMeta.fileName,
              appliedAtMs,
            );
            appliedMigrations.push({
              moduleKey,
              version: versionVal,
              fileName: fileMeta.fileName,
              checksumSha256: checksum,
              appliedAtMs,
            });
          } else {
            appliedMigrations.push({
              moduleKey,
              version: fileMeta.paddedVersion,
              fileName: fileMeta.fileName,
              checksumSha256: checksum,
              appliedAtMs: Date.now(),
            });
          }
        }

        if (moduleKey === 'core') {
          await ensureCoreProjectRow(client, {
            projectId,
            projectSlug: projectScope,
            projectName,
            timezone,
          });
        }

        if (hasPostMigrate) {
          const hookModule = await import(pathToFileURL(postMigratePath).href);
          const hookFn =
            typeof hookModule.postMigrate === 'function'
              ? hookModule.postMigrate
              : (typeof hookModule.default === 'function' ? hookModule.default : null);

          if (hookFn) {
            const hookResult = await hookFn(client, {
              timescaleAdapter,
              capabilities,
              moduleKey,
              projectId: projectId || null,
              projectSlug: projectScope,
            });
            postMigrateHooks.push({ moduleKey, result: hookResult ?? null });
          }
        }

        await upsertInstalledModule(client, {
          projectId,
          moduleKey,
          latestFileMeta,
        });
      }

      await client.query('COMMIT');

      return {
        ownership,
        capabilities,
        enabledModules: orderedModules,
        appliedMigrations,
        skippedMigrations,
        postMigrateHooks,
      };
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback failure so the original migration error propagates.
      }
      throw err;
    }
  });
}

/**
 * Soft-disables an optional module in `core_installed_modules` without ever dropping tables or data.
 */
export async function disableModule(db, projectId, moduleKey) {
  if (!db || typeof db.query !== 'function') {
    throw new TypeError('disableModule requires a pool or client with a query() method.');
  }
  if (typeof projectId !== 'string' || projectId.trim() === '') {
    throw new TypeError('disableModule requires a non-empty projectId.');
  }
  if (moduleKey === 'core') {
    throw new Error("Refused: cannot disable mandatory module 'core'.");
  }
  if (typeof moduleKey !== 'string' || !VALID_MODULE_SET.has(moduleKey)) {
    throw new RangeError(`Unknown runtime-pg module '${String(moduleKey)}'.`);
  }

  const nowMs = Date.now();
  const res = await db.query(
    `UPDATE public.core_installed_modules
     SET status = 'DISABLED', updated_at_ms = $3
     WHERE project_id = $1
       AND module_key = $2
     RETURNING project_id, module_key, status, schema_version, updated_at_ms`,
    [projectId, moduleKey, nowMs],
  );

  return {
    updated: res.rowCount > 0,
    module: res.rows[0] || null,
  };
}

/**
 * Lists installed module records from `core_installed_modules` for a project (or all projects).
 */
export async function getInstalledModules(db, projectId) {
  if (!db || typeof db.query !== 'function') {
    throw new TypeError('getInstalledModules requires a pool or client with a query() method.');
  }

  const res = projectId
    ? await db.query(
        `SELECT *
         FROM public.core_installed_modules
         WHERE project_id = $1`,
        [projectId],
      )
    : await db.query('SELECT * FROM public.core_installed_modules');

  const orderIndex = new Map(VALID_MODULE_ORDER.map((m, idx) => [m, idx]));
  return [...res.rows].sort((a, b) => {
    const ia = orderIndex.has(a.module_key) ? orderIndex.get(a.module_key) : 999;
    const ib = orderIndex.has(b.module_key) ? orderIndex.get(b.module_key) : 999;
    if (ia !== ib) return ia - ib;
    return String(a.module_key).localeCompare(String(b.module_key));
  });
}

/**
 * Lists logical runtime tables in `public`, excluding `ngx_runtime_db_owner`
 * and partition child tables (`*_p_*` or `relispartition = true`).
 */
export async function listRuntimeTables(db) {
  if (!db || typeof db.query !== 'function') {
    throw new TypeError('listRuntimeTables requires a pool or client with a query() method.');
  }

  const res = await db.query(
    `SELECT t.table_name
     FROM information_schema.tables t
     WHERE t.table_schema = 'public'
       AND t.table_type = 'BASE TABLE'
       AND t.table_name <> $1
       AND t.table_name NOT LIKE $2 ESCAPE '\\'
       AND NOT EXISTS (
         SELECT 1
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = t.table_schema
           AND c.relname = t.table_name
           AND c.relispartition = true
       )
     ORDER BY t.table_name ASC`,
    ['ngx_runtime_db_owner', '%\\_p\\_%'],
  );

  return res.rows.map((row) => row.table_name);
}
