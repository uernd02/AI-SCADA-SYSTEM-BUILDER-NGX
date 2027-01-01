// Read-only export from local AI SCADA System Builder PostgreSQL (device_catalog.*)
// into D:\MERGE AI SCADA SYSTEM BUILDER\data\ngx3-state.sqlite (exact same schema, zero edits to PG).

import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { initMergeCatalogDb, getTableCounts } from '../server/merge-sqlite-catalog.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MERGE_ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.join(MERGE_ROOT, 'data');
const PG_PROJECT_DIR = 'd:\\NGX RND work\\work 1\\AI-scada-system-builder-2';

const { databaseConfig } = await import(pathToFileURL(path.join(PG_PROJECT_DIR, 'server', 'postgresConfig.mjs')).href);
const pgMod = await import(pathToFileURL(path.join(PG_PROJECT_DIR, 'node_modules', 'pg', 'lib', 'index.js')).href);
const Pool = pgMod.Pool || pgMod.default?.Pool;

// Ensure SQLite schema & protocol packages exist first
await initMergeCatalogDb(DATA_DIR);

const dbPath = path.join(DATA_DIR, 'ngx3-state.sqlite');
const sqlite = new DatabaseSync(dbPath);
const pg = new Pool(databaseConfig());

const TABLES_IN_FK_ORDER = [
  'device_types',
  'device_brands',
  'device_type_brands',
  'device_models',
  'protocols',
  'physical_interfaces',
  'device_protocol_support',
  'protocol_import_schemas',
  'device_model_profiles',
  'device_profile_points',
  'protocol_point_mappings',
  'modbus_point_mappings',
  'native_point_mappings',
  'device_profile_point_defaults',
  'device_profile_sources',
  'device_point_value_definitions',
  'device_profile_commands',
  'device_profile_command_steps',
];

function serializeCell(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v instanceof Date) return v.toISOString();
  if (Buffer.isBuffer(v) || v instanceof Uint8Array) return v;
  if (typeof v === 'object') return JSON.stringify(v);
  return v;
}

try {
  console.log('Reading all 18 device_catalog tables from local PostgreSQL (read-only)...');
  const snapshot = {};
  for (const table of TABLES_IN_FK_ORDER) {
    const res = await pg.query(`SELECT * FROM device_catalog.${table}`);
    snapshot[table] = res.rows;
    console.log(`  PG device_catalog.${table}: ${res.rows.length} rows`);
  }

  // Also grab current ngx_protocol_packages + ngx_driver_artifacts in SQLite so we re-link protocol_id by code cleanly
  const existingPkgs = sqlite.prepare(`
    SELECT p.code AS proto_code, v.version, v.adapter_id, v.manifest, v.selectable, v.registered_at
    FROM ngx_protocol_packages v
    JOIN protocols p ON p.id = v.protocol_id
  `).all();
  const existingArtifacts = sqlite.prepare('SELECT adapter_id, version, archive, sha256, public_key FROM ngx_driver_artifacts').all();

  sqlite.exec('PRAGMA foreign_keys = OFF;');
  sqlite.exec('BEGIN IMMEDIATE;');
  try {
    // Clear existing catalog & package link tables cleanly before inserting exact PG snapshot (preserves exact IDs!)
    sqlite.exec('DELETE FROM ngx_driver_artifacts;');
    sqlite.exec('DELETE FROM ngx_protocol_packages;');
    for (const table of [...TABLES_IN_FK_ORDER].reverse()) {
      sqlite.exec(`DELETE FROM ${table};`);
    }

    // Insert exact PG rows preserving IDs
    const syncNow = new Date().toISOString();
    for (const table of TABLES_IN_FK_ORDER) {
      const rows = snapshot[table];
      if (!rows.length) continue;
      const sqliteInfo = sqlite.prepare(`PRAGMA table_info(${table})`).all();
      const sqliteCols = new Set(sqliteInfo.map(c => c.name));
      const pgCols = Object.keys(rows[0]).filter(c => sqliteCols.has(c));
      const extraCols = [];
      for (const col of sqliteInfo) {
        if (!pgCols.includes(col.name) && col.notnull && col.dflt_value === null && !col.pk) {
          extraCols.push(col.name);
        }
      }
      const allCols = [...pgCols, ...extraCols];
      const placeholders = allCols.map(() => '?').join(', ');
      const stmt = sqlite.prepare(`INSERT INTO ${table} (${allCols.join(', ')}) VALUES (${placeholders})`);
      for (const row of rows) {
        const vals = [
          ...pgCols.map(c => serializeCell(row[c])),
          ...extraCols.map(c => (c.endsWith('_at') ? syncNow : '')),
        ];
        stmt.run(...vals);
      }
    }

    // Ensure every protocol in existingPkgs has a row in protocols (preserving PG IDs, adding any missing built-in code)
    const now = new Date().toISOString();
    const findProtoByCode = sqlite.prepare('SELECT id FROM protocols WHERE code = ?');
    const insertProto = sqlite.prepare('INSERT INTO protocols(code, name, protocol_family, is_active, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)');
    const insertPkg = sqlite.prepare('INSERT OR REPLACE INTO ngx_protocol_packages(protocol_id, version, adapter_id, manifest, selectable, registered_at) VALUES (?, ?, ?, ?, ?, ?)');
    const insertArt = sqlite.prepare('INSERT OR REPLACE INTO ngx_driver_artifacts(adapter_id, version, archive, sha256, public_key) VALUES (?, ?, ?, ?, ?)');

    for (const pkg of existingPkgs) {
      let pRow = findProtoByCode.get(pkg.proto_code);
      if (!pRow) {
        const m = JSON.parse(pkg.manifest);
        const fam = pkg.proto_code.includes('MODBUS') ? 'MODBUS' : pkg.proto_code;
        insertProto.run(pkg.proto_code, m.displayName || pkg.proto_code, fam, now, now);
        pRow = findProtoByCode.get(pkg.proto_code);
      }
      insertPkg.run(pRow.id, pkg.version, pkg.adapter_id, pkg.manifest, pkg.selectable, pkg.registered_at);
    }
    for (const art of existingArtifacts) {
      insertArt.run(art.adapter_id, art.version, art.archive, art.sha256, art.public_key);
    }

    sqlite.prepare(`
      INSERT INTO catalog_schema_meta(key, value, updated_at) VALUES ('pg_full_sync', 'true', ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `).run(now);

    sqlite.exec('COMMIT;');
  } catch (err) {
    sqlite.exec('ROLLBACK;');
    throw err;
  } finally {
    sqlite.exec('PRAGMA foreign_keys = ON;');
  }

  // Verify foreign key integrity
  const fkIssues = sqlite.prepare('PRAGMA foreign_key_check;').all();
  if (fkIssues.length > 0) {
    throw new Error(`SQLite foreign_key_check failed with ${fkIssues.length} issues: ${JSON.stringify(fkIssues.slice(0, 5))}`);
  }

  // Checkpoint WAL so ngx3-state.sqlite is 100% self-contained single file when copied to another PC
  sqlite.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  sqlite.close();

  // Re-open via initMergeCatalogDb to verify counts
  const counts = {};
  const checkDb = new DatabaseSync(dbPath, { readOnly: true });
  for (const t of [...TABLES_IN_FK_ORDER, 'ngx_protocol_packages', 'ngx_driver_artifacts']) {
    counts[t] = Number(checkDb.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get().c);
  }
  checkDb.close();
  console.log('\nSQLite SYNC COMPLETE & FK-VERIFIED! Exact counts:');
  console.log(JSON.stringify(counts, null, 2));
} finally {
  await pg.end();
}
