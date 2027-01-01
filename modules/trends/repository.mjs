// SQLite persistence & decoupled read layer for the Trends feature module.
// ZERO cross-module JS imports! Reads historian/alarm tables ONLY if present in sqlite_master.

import { ROLLUP_THRESHOLD_RAW_COUNT, ROLLUP_THRESHOLD_SPAN_MS } from './domain.mjs';

const TRENDS_SCHEMA_DDL = `
CREATE TABLE IF NOT EXISTS ngx_mod_trend_views (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  name TEXT NOT NULL,
  tags_json TEXT NOT NULL,
  range_key TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'multi',
  config_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_trend_views_proj_created
  ON ngx_mod_trend_views(project_id, created_at DESC);
`;

function parseJsonArraySafe(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseJsonObjectSafe(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Create the Trends SQLite repository.
 *
 * @param {{ runtimeDb: { db: any, exec: (sql: string) => void } }} options
 */
export function createTrendsRepository({ runtimeDb }) {
  if (!runtimeDb || !runtimeDb.db) {
    throw new Error('createTrendsRepository requires an initialized runtimeDb.');
  }

  runtimeDb.exec(TRENDS_SCHEMA_DDL);
  const { db } = runtimeDb;

  // Safe, backward-compatible migration for existing SQLite databases created before mode/config_json
  try {
    const viewCols = new Set(
      db.prepare('PRAGMA table_info(ngx_mod_trend_views)').all().map((c) => String(c.name || '').toLowerCase())
    );
    if (!viewCols.has('mode')) {
      runtimeDb.exec(`ALTER TABLE ngx_mod_trend_views ADD COLUMN mode TEXT NOT NULL DEFAULT 'multi';`);
    }
    if (!viewCols.has('config_json')) {
      runtimeDb.exec(`ALTER TABLE ngx_mod_trend_views ADD COLUMN config_json TEXT NOT NULL DEFAULT '{}';`);
    }
  } catch {
    // Ignore if already migrated.
  }

  const tableExistsStmt = db.prepare(`
    SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1
  `);

  const listViewsStmt = db.prepare(`
    SELECT id, project_id, name, tags_json, range_key, mode, config_json, created_at
    FROM ngx_mod_trend_views
    WHERE project_id = ?
    ORDER BY created_at DESC
  `);

  const upsertViewStmt = db.prepare(`
    INSERT INTO ngx_mod_trend_views (id, project_id, name, tags_json, range_key, mode, config_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      tags_json = excluded.tags_json,
      range_key = excluded.range_key,
      mode = excluded.mode,
      config_json = excluded.config_json
  `);

  const deleteViewStmt = db.prepare(`
    DELETE FROM ngx_mod_trend_views
    WHERE id = ? AND project_id = ?
  `);

  function tableExists(tableName) {
    const row = tableExistsStmt.get(String(tableName));
    return Boolean(row && row.found);
  }

  function hasHistorianTables() {
    return {
      samples: tableExists('ngx_mod_historian_samples'),
      rollups: tableExists('ngx_mod_historian_rollups_1m'),
    };
  }

  /**
   * Read historical samples (or 1-minute rollups for huge >7d spans) for a single tag directly via SQLite.
   * Gracefully returns empty if historian tables do not exist yet.
   *
   * @param {{ projectId: string, tagName: string, fromMs: number, toMs: number }} query
   */
  function readTagHistory({ projectId, tagName, fromMs, toMs }) {
    const tables = hasHistorianTables();
    if (!tables.samples && !tables.rollups) {
      return {
        points: [],
        source: 'live-only',
        historianAvailable: false,
        rawCountInDb: 0,
      };
    }

    const pid = String(projectId);
    const tag = String(tagName);
    const startMs = Math.floor(Number(fromMs));
    const endMs = Math.floor(Number(toMs));
    const spanMs = endMs - startMs;

    let rawCountInDb = 0;
    if (tables.samples) {
      const cntRow = db.prepare(`
        SELECT COUNT(*) AS cnt
        FROM ngx_mod_historian_samples
        WHERE project_id = ? AND tag_name = ? AND ts_ms >= ? AND ts_ms <= ?
      `).get(pid, tag, startMs, endMs);
      rawCountInDb = Number(cntRow?.cnt || 0);
    }

    // Automatically leverage 1-minute rollups when span > 7 days AND raw sample volume is huge
    const useRollups = tables.rollups && (
      (spanMs > ROLLUP_THRESHOLD_SPAN_MS && rawCountInDb > ROLLUP_THRESHOLD_RAW_COUNT) ||
      (!tables.samples)
    );

    if (useRollups) {
      const rollupRows = db.prepare(`
        SELECT bucket_ms, sample_count, min_val, max_val, avg_val, last_val, bad_count
        FROM ngx_mod_historian_rollups_1m
        WHERE project_id = ? AND tag_name = ? AND bucket_ms >= ? AND bucket_ms <= ?
        ORDER BY bucket_ms ASC
      `).all(pid, tag, startMs - 60_000, endMs);

      const points = [];
      for (const r of rollupRows) {
        const bucketMs = Number(r.bucket_ms);
        const sampleCount = Number(r.sample_count || 0);
        const badCount = Number(r.bad_count || 0);
        const minVal = r.min_val !== null && r.min_val !== undefined ? Number(r.min_val) : null;
        const maxVal = r.max_val !== null && r.max_val !== undefined ? Number(r.max_val) : null;

        if (minVal === null && maxVal === null) {
          points.push({
            tsMs: bucketMs,
            value: null,
            quality: badCount > 0 ? 'BAD' : 'DISCONNECTED',
            source: 'rollup-1m',
          });
          continue;
        }

        if (minVal !== null && maxVal !== null && minVal !== maxVal) {
          // Emit both min & max within the 1-minute bucket so peaks/valleys are never hidden
          points.push({
            tsMs: bucketMs,
            value: minVal,
            quality: 'GOOD',
            source: 'rollup-1m',
          });
          points.push({
            tsMs: bucketMs + 30_000,
            value: maxVal,
            quality: 'GOOD',
            source: 'rollup-1m',
          });
        } else {
          points.push({
            tsMs: bucketMs,
            value: minVal !== null ? minVal : maxVal,
            quality: 'GOOD',
            source: 'rollup-1m',
          });
        }

        if (badCount > 0 && badCount < sampleCount) {
          // Bucket had intermittent bad samples; valid extrema are already captured above.
        }
      }

      return {
        points,
        source: 'rollup-1m',
        historianAvailable: true,
        rawCountInDb: rawCountInDb || points.length,
      };
    }

    const rows = db.prepare(`
      SELECT ts_ms, value_num, quality, source
      FROM ngx_mod_historian_samples
      WHERE project_id = ? AND tag_name = ? AND ts_ms >= ? AND ts_ms <= ?
      ORDER BY ts_ms ASC, id ASC
    `).all(pid, tag, startMs, endMs);

    const points = rows.map((r) => ({
      tsMs: Number(r.ts_ms),
      value: r.value_num === null || r.value_num === undefined ? null : Number(r.value_num),
      quality: String(r.quality || 'DISCONNECTED').toUpperCase(),
      source: r.source || 'historian',
    }));

    return {
      points,
      source: 'historian',
      historianAvailable: true,
      rawCountInDb: rows.length,
    };
  }

  /**
   * Read alarm event markers from ngx_mod_alarm_events if present in SQLite (checked via sqlite_master).
   * Inspects table columns dynamically so trends stays 100% decoupled from the alarms module.
   *
   * @param {{ projectId: string, tags?: string[], fromMs: number, toMs: number, limit?: number }} query
   */
  function readAlarmMarkers({ projectId, tags = [], fromMs, toMs, limit = 400 }) {
    if (!tableExists('ngx_mod_alarm_events')) {
      return [];
    }

    try {
      const colsInfo = db.prepare('PRAGMA table_info(ngx_mod_alarm_events)').all();
      const colNames = new Set(colsInfo.map((c) => String(c.name || '').toLowerCase()));

      if (!colNames.has('project_id')) return [];

      const tsCol = ['raised_at_ms', 'ts_ms', 'event_ts_ms', 'triggered_at_ms', 'timestamp_ms', 'created_at_ms'].find((c) => colNames.has(c));
      if (!tsCol) return [];

      const tagCol = ['tag_name', 'tag'].find((c) => colNames.has(c)) || null;
      const priorityCol = ['priority', 'severity'].find((c) => colNames.has(c)) || null;
      const stateCol = ['event_type', 'state', 'action', 'to_state'].find((c) => colNames.has(c)) || null;
      const messageCol = ['message', 'detail', 'rule_name', 'name'].find((c) => colNames.has(c)) || null;
      const valueCol = ['value_num', 'trigger_value', 'value'].find((c) => colNames.has(c)) || null;

      const selectCols = [
        `${tsCol} AS ts_ms`,
        tagCol ? `${tagCol} AS tag_name` : `'' AS tag_name`,
        priorityCol ? `${priorityCol} AS priority` : `'HIGH' AS priority`,
        stateCol ? `${stateCol} AS event_type` : `'ALARM' AS event_type`,
        messageCol ? `${messageCol} AS message` : `'' AS message`,
        valueCol ? `${valueCol} AS value` : `NULL AS value`,
      ];

      const clauses = ['project_id = ?', `${tsCol} >= ?`, `${tsCol} <= ?`];
      const params = [String(projectId), Math.floor(Number(fromMs)), Math.floor(Number(toMs))];

      if (tagCol && Array.isArray(tags) && tags.length > 0 && tags.length <= 400) {
        const placeholders = tags.map(() => '?').join(', ');
        clauses.push(`(${tagCol} IN (${placeholders}) OR ${tagCol} IS NULL OR ${tagCol} = '')`);
        params.push(...tags);
      }

      const safeLimit = Number.isInteger(limit) && limit >= 1 ? Math.min(limit, 2000) : 400;

      const rows = db.prepare(`
        SELECT ${selectCols.join(', ')}
        FROM ngx_mod_alarm_events
        WHERE ${clauses.join(' AND ')}
        ORDER BY ${tsCol} ASC
        LIMIT ?
      `).all(...params, safeLimit);

      return rows.map((r) => ({
        tsMs: Number(r.ts_ms),
        timestamp: new Date(Number(r.ts_ms)).toISOString(),
        tagName: String(r.tag_name || ''),
        priority: String(r.priority || 'HIGH').toUpperCase(),
        eventType: String(r.event_type || 'ALARM').toUpperCase(),
        message: String(r.message || ''),
        value: r.value !== undefined && r.value !== null ? r.value : null,
      }));
    } catch {
      return [];
    }
  }

  /**
   * Read enabled ISA-18.2 alarm threshold rules for requested tags directly via SQLite
   * ONLY if ngx_mod_alarm_rules exists (100% decoupled from alarms module JS).
   *
   * @param {{ projectId: string, tags?: string[] }} query
   */
  function readAlarmLimitRules({ projectId, tags = [] }) {
    if (!tableExists('ngx_mod_alarm_rules')) return [];
    const tagList = Array.isArray(tags) ? tags.filter(Boolean) : [];
    if (tagList.length === 0) return [];

    try {
      const colsInfo = db.prepare('PRAGMA table_info(ngx_mod_alarm_rules)').all();
      const colNames = new Set(colsInfo.map((c) => String(c.name || '').toLowerCase()));
      if (!colNames.has('project_id') || !colNames.has('tag_name') || !colNames.has('operator') || !colNames.has('threshold_json')) {
        return [];
      }

      const enabledClause = colNames.has('enabled') ? ' AND enabled != 0' : '';
      const severityCol = colNames.has('severity') ? 'severity' : `'high' AS severity`;
      const allRows = [];
      const CHUNK_SIZE = 400;
      for (let i = 0; i < tagList.length; i += CHUNK_SIZE) {
        const chunk = tagList.slice(i, i + CHUNK_SIZE);
        const placeholders = chunk.map(() => '?').join(', ');
        const rows = db.prepare(`
          SELECT id, name, tag_name, operator, threshold_json, ${severityCol}
          FROM ngx_mod_alarm_rules
          WHERE project_id = ? AND tag_name IN (${placeholders})${enabledClause}
          ORDER BY tag_name ASC
          LIMIT 500
        `).all(String(projectId), ...chunk);
        allRows.push(...rows);
        if (allRows.length >= 500) break;
      }

      return allRows.slice(0, 500).map((r) => ({
        id: String(r.id || ''),
        name: String(r.name || ''),
        tagName: String(r.tag_name || ''),
        operator: String(r.operator || ''),
        threshold_json: String(r.threshold_json || ''),
        severity: String(r.severity || 'high'),
      }));
    } catch {
      return [];
    }
  }

  /**
   * List saved Trend Views for a project.
   *
   * @param {string} projectId
   */
  function listViews(projectId) {
    const rows = listViewsStmt.all(String(projectId));
    return rows.map((r) => ({
      id: r.id,
      projectId: r.project_id,
      name: r.name,
      tags: parseJsonArraySafe(r.tags_json),
      rangeKey: r.range_key,
      mode: r.mode || 'multi',
      config: parseJsonObjectSafe(r.config_json),
      createdAt: r.created_at,
    }));
  }

  /**
   * Save (insert or update) a named Trend View.
   *
   * @param {{ id: string, projectId: string, name: string, tags: string[], rangeKey: string, mode?: string, config?: Record<string, any> }} view
   */
  function saveView({ id, projectId, name, tags, rangeKey, mode = 'multi', config = {} }) {
    const createdAt = new Date().toISOString();
    const safeMode = mode === 'single' ? 'single' : 'multi';
    const safeConfig = config && typeof config === 'object' ? config : {};
    upsertViewStmt.run(
      String(id),
      String(projectId),
      String(name),
      JSON.stringify(Array.isArray(tags) ? tags : []),
      String(rangeKey || '1h'),
      safeMode,
      JSON.stringify(safeConfig),
      createdAt
    );

    return {
      id: String(id),
      projectId: String(projectId),
      name: String(name),
      tags: Array.isArray(tags) ? tags : [],
      rangeKey: String(rangeKey || '1h'),
      mode: safeMode,
      config: safeConfig,
      createdAt,
    };
  }

  /**
   * Delete a saved Trend View by ID for a project.
   *
   * @param {string} projectId
   * @param {string} viewId
   * @returns {boolean}
   */
  function deleteView(projectId, viewId) {
    const res = deleteViewStmt.run(String(viewId), String(projectId));
    return Number(res?.changes || 0) > 0;
  }

  return {
    hasHistorianTables,
    readTagHistory,
    readAlarmMarkers,
    readAlarmLimitRules,
    listViews,
    saveView,
    deleteView,
  };
}
