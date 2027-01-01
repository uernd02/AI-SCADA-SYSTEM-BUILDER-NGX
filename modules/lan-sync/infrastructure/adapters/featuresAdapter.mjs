// LAN Sync Module — Modular Feature Configs Adapter (data/ngx-features.sqlite)
// Syncs per-project feature configuration, tag registry, alarm rules, tag notes, schedules, and recipes.
// Strictly EXCLUDES high-frequency runtime historian samples & rollups (ngx_mod_historian_samples, ngx_mod_historian_rollups_1m).

import path from 'node:path';
import { assertEntityAdapterPort } from '../../ports/entityAdapterPort.mjs';
import {
  getTableColumns,
  hashPayload,
  openSqlite,
  runInTx,
  statDbWatermark,
  tableExists,
} from './adapterHelpers.mjs';

const SYNCED_PROJECT_TABLES = [
  'ngx_feature_configs',
  'ngx_tag_registry',
  'ngx_mod_alarm_rules',
  'ngx_mod_tag_notes',
  'ngx_mod_schedules',
  'ngx_mod_recipe_templates',
  'ngx_mod_recipe_parameters',
  'ngx_mod_recipes',
  'ngx_mod_recipe_values',
];

export function createFeaturesAdapter({ dataDir }) {
  const dbPath = path.join(path.resolve(dataDir), 'ngx-features.sqlite');
  let lastWatermark = '';
  let lastAggSig = '';
  let cachedDigests = null;

  function fastFeatureAggregateSig(db) {
    const parts = [];
    for (const t of SYNCED_PROJECT_TABLES) {
      if (!tableExists(db, t)) continue;
      const cols = new Set(getTableColumns(db, t));
      const row = cols.has('updated_at')
        ? db.prepare(`SELECT COUNT(*) AS c, COALESCE(MAX(updated_at), '') AS m FROM ${t}`).get()
        : db.prepare(`SELECT COUNT(*) AS c, '' AS m FROM ${t}`).get();
      parts.push(`${t}:${row.c}:${row.m}`);
    }
    return parts.join('|');
  }

  function listProjectIds(db) {
    const ids = new Set();
    for (const t of SYNCED_PROJECT_TABLES) {
      if (!tableExists(db, t)) continue;
      const cols = new Set(getTableColumns(db, t));
      if (!cols.has('project_id')) continue;
      for (const r of db.prepare(`SELECT DISTINCT project_id FROM ${t}`).all()) {
        if (r.project_id) ids.add(String(r.project_id));
      }
    }
    return [...ids].sort();
  }

  function loadProjectFeatureBundle(db, projectId) {
    const tables = {};
    let totalRows = 0;
    for (const t of SYNCED_PROJECT_TABLES) {
      if (!tableExists(db, t)) continue;
      const cols = getTableColumns(db, t);
      if (cols.includes('project_id')) {
        const rows = db.prepare(`SELECT * FROM ${t} WHERE project_id = ?`).all(projectId);
        tables[t] = rows;
        totalRows += rows.length;
      } else if (t === 'ngx_mod_recipe_parameters' && tables.ngx_mod_recipe_templates?.length) {
        const tmplIds = tables.ngx_mod_recipe_templates.map((r) => r.id);
        const placeholders = tmplIds.map(() => '?').join(', ');
        const rows = db.prepare(`SELECT * FROM ${t} WHERE template_id IN (${placeholders})`).all(...tmplIds);
        tables[t] = rows;
        totalRows += rows.length;
      } else if (t === 'ngx_mod_recipe_values' && tables.ngx_mod_recipes?.length) {
        const recIds = tables.ngx_mod_recipes.map((r) => r.id);
        const placeholders = recIds.map(() => '?').join(', ');
        const rows = db.prepare(`SELECT * FROM ${t} WHERE recipe_id IN (${placeholders})`).all(...recIds);
        tables[t] = rows;
        totalRows += rows.length;
      }
    }
    if (totalRows === 0) return null;
    return { kind: 'feature_project_bundle', projectId, tables };
  }

  function invalidateCache() {
    lastWatermark = '';
    lastAggSig = '';
    cachedDigests = null;
  }

  const adapter = {
    getScope() {
      return 'features';
    },

    hasLocalChangesSinceLastScan() {
      const wm = statDbWatermark(dbPath);
      if (wm === lastWatermark && cachedDigests !== null) return false;
      const db = openSqlite(dbPath, { readOnly: true });
      if (!db) return false;
      try {
        const agg = fastFeatureAggregateSig(db);
        lastWatermark = wm;
        if (agg === lastAggSig && cachedDigests !== null) return false;
        return true;
      } finally {
        db.close();
      }
    },

    listEntityDigests() {
      const map = new Map();
      const db = openSqlite(dbPath, { readOnly: true });
      if (!db) return map;
      try {
        const agg = fastFeatureAggregateSig(db);
        for (const projectId of listProjectIds(db)) {
          const bundle = loadProjectFeatureBundle(db, projectId);
          if (bundle) {
            map.set(`featproj||${projectId}`, hashPayload(bundle));
          }
        }
        lastWatermark = statDbWatermark(dbPath);
        lastAggSig = agg;
        cachedDigests = map;
        return new Map(map);
      } finally {
        db.close();
      }
    },

    exportEntity(entityKey) {
      if (!entityKey.startsWith('featproj||')) return null;
      const projectId = entityKey.slice(10);
      const db = openSqlite(dbPath, { readOnly: true });
      if (!db) return null;
      try {
        return loadProjectFeatureBundle(db, projectId);
      } finally {
        db.close();
      }
    },

    applyUpsert(entityKey, payload) {
      if (!payload || payload.kind !== 'feature_project_bundle' || !payload.projectId) return false;
      const projectId = String(payload.projectId);
      if (entityKey !== `featproj||${projectId}`) return false;

      const db = openSqlite(dbPath, { readOnly: false });
      if (!db) return false;
      try {
        runInTx(db, () => {
          db.exec('PRAGMA foreign_keys = OFF;');
          try {
            // Delete existing rows for this project in reverse FK order
            if (tableExists(db, 'ngx_mod_recipe_values') && tableExists(db, 'ngx_mod_recipes')) {
              db.prepare('DELETE FROM ngx_mod_recipe_values WHERE recipe_id IN (SELECT id FROM ngx_mod_recipes WHERE project_id = ?)').run(projectId);
            }
            if (tableExists(db, 'ngx_mod_recipe_parameters') && tableExists(db, 'ngx_mod_recipe_templates')) {
              db.prepare('DELETE FROM ngx_mod_recipe_parameters WHERE template_id IN (SELECT id FROM ngx_mod_recipe_templates WHERE project_id = ?)').run(projectId);
            }
            for (const t of [...SYNCED_PROJECT_TABLES].reverse()) {
              if (!tableExists(db, t)) continue;
              const cols = getTableColumns(db, t);
              if (cols.includes('project_id')) {
                db.prepare(`DELETE FROM ${t} WHERE project_id = ?`).run(projectId);
              }
            }

            // Re-insert rows cleanly respecting local table columns
            for (const t of SYNCED_PROJECT_TABLES) {
              const rows = payload.tables?.[t];
              if (!Array.isArray(rows) || rows.length === 0 || !tableExists(db, t)) continue;
              const localCols = new Set(getTableColumns(db, t));
              const insertCols = Object.keys(rows[0]).filter((c) => localCols.has(c));
              if (!insertCols.length) continue;
              const stmt = db.prepare(`INSERT OR REPLACE INTO ${t} (${insertCols.join(', ')}) VALUES (${insertCols.map(() => '?').join(', ')})`);
              for (const row of rows) {
                stmt.run(...insertCols.map((c) => (row[c] === undefined ? null : row[c])));
              }
            }
          } finally {
            db.exec('PRAGMA foreign_keys = ON;');
          }
        });
        invalidateCache();
        return true;
      } finally {
        db.close();
      }
    },

    applyDelete(entityKey) {
      if (!entityKey.startsWith('featproj||')) return false;
      const projectId = entityKey.slice(10);
      const db = openSqlite(dbPath, { readOnly: false });
      if (!db) return false;
      try {
        runInTx(db, () => {
          db.exec('PRAGMA foreign_keys = OFF;');
          try {
            if (tableExists(db, 'ngx_mod_recipe_values') && tableExists(db, 'ngx_mod_recipes')) {
              db.prepare('DELETE FROM ngx_mod_recipe_values WHERE recipe_id IN (SELECT id FROM ngx_mod_recipes WHERE project_id = ?)').run(projectId);
            }
            if (tableExists(db, 'ngx_mod_recipe_parameters') && tableExists(db, 'ngx_mod_recipe_templates')) {
              db.prepare('DELETE FROM ngx_mod_recipe_parameters WHERE template_id IN (SELECT id FROM ngx_mod_recipe_templates WHERE project_id = ?)').run(projectId);
            }
            for (const t of [...SYNCED_PROJECT_TABLES].reverse()) {
              if (!tableExists(db, t)) continue;
              const cols = getTableColumns(db, t);
              if (cols.includes('project_id')) {
                db.prepare(`DELETE FROM ${t} WHERE project_id = ?`).run(projectId);
              }
            }
          } finally {
            db.exec('PRAGMA foreign_keys = ON;');
          }
        });
        invalidateCache();
        return true;
      } finally {
        db.close();
      }
    },
  };

  return assertEntityAdapterPort(adapter);
}
