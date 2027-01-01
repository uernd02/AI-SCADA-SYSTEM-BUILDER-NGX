// Export the full 18-table SQLite Device Knowledge Catalog from data/ngx3-state.sqlite
// into a compact gzipped seed snapshot (server/device-knowledge-catalog/sources/full-catalog-snapshot.json.gz)
// so fresh GitHub ZIP installs auto-seed all 71 profiles / 46,503 points offline without PostgreSQL.
// Zero external dependencies — Node.js built-ins ONLY.

import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const DEFAULT_DB_PATH = path.join(ROOT_DIR, 'data', 'ngx3-state.sqlite');
const OUTPUT_PATH = path.join(ROOT_DIR, 'server', 'device-knowledge-catalog', 'sources', 'full-catalog-snapshot.json.gz');

export const CATALOG_TABLES_IN_FK_ORDER = [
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

export function exportCatalogSnapshot({
  dbPath = DEFAULT_DB_PATH,
  outputPath = OUTPUT_PATH,
} = {}) {
  if (!fs.existsSync(dbPath)) {
    throw new Error(`Source SQLite database not found: ${dbPath}`);
  }

  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const tables = {};
    const counts = {};

    for (const table of CATALOG_TABLES_IN_FK_ORDER) {
      const colInfo = db.prepare(`PRAGMA table_info(${table})`).all();
      const columns = colInfo.map((c) => c.name);
      const rawRows = db.prepare(`SELECT ${columns.join(', ')} FROM ${table}`).all();
      const rows = rawRows.map((r) => columns.map((col) => {
        const v = r[col];
        return v === undefined ? null : v;
      }));
      tables[table] = { columns, rows };
      counts[table] = rows.length;
    }

    const payload = {
      format: 'merge-scada-catalog-snapshot-v1',
      exportedAt: new Date().toISOString(),
      tableOrder: CATALOG_TABLES_IN_FK_ORDER,
      counts,
      tables,
    };

    const jsonStr = JSON.stringify(payload);
    const sha256 = createHash('sha256').update(jsonStr, 'utf8').digest('hex');
    const gzBuffer = gzipSync(Buffer.from(jsonStr, 'utf8'), { level: 9 });

    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, gzBuffer);

    return {
      ok: true,
      outputPath,
      rawBytes: Buffer.byteLength(jsonStr, 'utf8'),
      gzipBytes: gzBuffer.length,
      sha256,
      counts,
    };
  } finally {
    db.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = exportCatalogSnapshot();
  const rawMb = (result.rawBytes / (1024 * 1024)).toFixed(2);
  const gzMb = (result.gzipBytes / (1024 * 1024)).toFixed(2);
  console.log(`[export-catalog-snapshot] Wrote ${result.outputPath}`);
  console.log(`[export-catalog-snapshot] Raw JSON: ${rawMb} MB -> Gzip: ${gzMb} MB (sha256=${result.sha256.slice(0, 16)}...)`);
  console.log('[export-catalog-snapshot] Counts:', JSON.stringify(result.counts));
}
