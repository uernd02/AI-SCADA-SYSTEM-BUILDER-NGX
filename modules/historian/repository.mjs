// SQLite persistence layer for the Historian feature module.
// Strictly uses runtimeDb (node:sqlite), parameterized queries, indexed lookups, zero artificial caps.

import { computeMinuteBucketMs, normalizeHistorianConfig } from './domain.mjs';

const HISTORIAN_SCHEMA_DDL = `
CREATE TABLE IF NOT EXISTS ngx_mod_historian_samples (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  tag_id INTEGER NOT NULL,
  tag_name TEXT NOT NULL,
  device_id TEXT,
  ts_ms INTEGER NOT NULL,
  value_num REAL,
  value_text TEXT,
  quality TEXT NOT NULL,
  source TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_hist_proj_tag_ts
  ON ngx_mod_historian_samples(project_id, tag_id, ts_ms);

CREATE INDEX IF NOT EXISTS idx_hist_proj_ts
  ON ngx_mod_historian_samples(project_id, ts_ms DESC);

CREATE INDEX IF NOT EXISTS idx_hist_proj_tagname_ts
  ON ngx_mod_historian_samples(project_id, tag_name, ts_ms);

CREATE INDEX IF NOT EXISTS idx_hist_proj_dev_ts
  ON ngx_mod_historian_samples(project_id, device_id, ts_ms DESC);

CREATE TABLE IF NOT EXISTS ngx_mod_historian_rollups_1m (
  project_id TEXT NOT NULL,
  tag_id INTEGER NOT NULL,
  tag_name TEXT NOT NULL,
  bucket_ms INTEGER NOT NULL,
  sample_count INTEGER NOT NULL,
  min_val REAL,
  max_val REAL,
  sum_val REAL,
  avg_val REAL,
  last_val REAL,
  bad_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(project_id, tag_id, bucket_ms)
);

CREATE INDEX IF NOT EXISTS idx_hist_rollups_proj_tagname_bucket
  ON ngx_mod_historian_rollups_1m(project_id, tag_name, bucket_ms);

CREATE TABLE IF NOT EXISTS ngx_mod_historian_config (
  project_id TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 1,
  interval_ms INTEGER NOT NULL DEFAULT 5000,
  cov_deadband REAL NOT NULL DEFAULT 0,
  retention_days INTEGER NOT NULL DEFAULT 90,
  mode TEXT NOT NULL DEFAULT 'ALL',
  tags_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);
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

function mapSampleRow(row) {
  return {
    id: Number(row.id),
    projectId: row.project_id,
    tagId: Number(row.tag_id),
    tagName: row.tag_name,
    deviceId: row.device_id || '',
    tsMs: Number(row.ts_ms),
    timestamp: new Date(Number(row.ts_ms)).toISOString(),
    valueNum: row.value_num === null || row.value_num === undefined ? null : Number(row.value_num),
    valueText: row.value_text === null || row.value_text === undefined ? null : String(row.value_text),
    value: row.value_text !== null && row.value_text !== undefined
      ? String(row.value_text)
      : (row.value_num === null || row.value_num === undefined ? null : Number(row.value_num)),
    quality: row.quality,
    source: row.source,
  };
}

function mapRollupRow(row) {
  return {
    projectId: row.project_id,
    tagId: Number(row.tag_id),
    tagName: row.tag_name,
    bucketMs: Number(row.bucket_ms),
    timestamp: new Date(Number(row.bucket_ms)).toISOString(),
    sampleCount: Number(row.sample_count),
    minVal: row.min_val === null || row.min_val === undefined ? null : Number(row.min_val),
    maxVal: row.max_val === null || row.max_val === undefined ? null : Number(row.max_val),
    sumVal: row.sum_val === null || row.sum_val === undefined ? null : Number(row.sum_val),
    avgVal: row.avg_val === null || row.avg_val === undefined ? null : Number(row.avg_val),
    lastVal: row.last_val === null || row.last_val === undefined ? null : Number(row.last_val),
    badCount: Number(row.bad_count || 0),
  };
}

/**
 * Create the SQLite repository for the Historian module.
 *
 * @param {{ runtimeDb: { db: any, exec: (sql: string) => void, runInTx: <T>(fn: () => T) => T, getStats: () => any } }} options
 */
export function createHistorianRepository({ runtimeDb }) {
  if (!runtimeDb || !runtimeDb.db) {
    throw new Error('createHistorianRepository requires an initialized runtimeDb.');
  }

  runtimeDb.exec(HISTORIAN_SCHEMA_DDL);
  const { db, runInTx } = runtimeDb;

  const insertSampleStmt = db.prepare(`
    INSERT INTO ngx_mod_historian_samples (
      project_id, tag_id, tag_name, device_id, ts_ms, value_num, value_text, quality, source
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const upsertRollupStmt = db.prepare(`
    INSERT INTO ngx_mod_historian_rollups_1m (
      project_id, tag_id, tag_name, bucket_ms,
      sample_count, min_val, max_val, sum_val, avg_val, last_val, bad_count
    ) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(project_id, tag_id, bucket_ms) DO UPDATE SET
      tag_name = excluded.tag_name,
      sample_count = ngx_mod_historian_rollups_1m.sample_count + 1,
      bad_count = ngx_mod_historian_rollups_1m.bad_count + excluded.bad_count,
      min_val = CASE
        WHEN excluded.min_val IS NULL THEN ngx_mod_historian_rollups_1m.min_val
        WHEN ngx_mod_historian_rollups_1m.min_val IS NULL THEN excluded.min_val
        ELSE MIN(ngx_mod_historian_rollups_1m.min_val, excluded.min_val)
      END,
      max_val = CASE
        WHEN excluded.max_val IS NULL THEN ngx_mod_historian_rollups_1m.max_val
        WHEN ngx_mod_historian_rollups_1m.max_val IS NULL THEN excluded.max_val
        ELSE MAX(ngx_mod_historian_rollups_1m.max_val, excluded.max_val)
      END,
      sum_val = CASE
        WHEN excluded.sum_val IS NULL THEN ngx_mod_historian_rollups_1m.sum_val
        ELSE COALESCE(ngx_mod_historian_rollups_1m.sum_val, 0.0) + excluded.sum_val
      END,
      avg_val = CASE
        WHEN excluded.sum_val IS NULL THEN ngx_mod_historian_rollups_1m.avg_val
        ELSE (COALESCE(ngx_mod_historian_rollups_1m.sum_val, 0.0) + excluded.sum_val)
          / MAX(1, (ngx_mod_historian_rollups_1m.sample_count + 1) - (ngx_mod_historian_rollups_1m.bad_count + excluded.bad_count))
      END,
      last_val = CASE
        WHEN excluded.last_val IS NULL THEN ngx_mod_historian_rollups_1m.last_val
        ELSE excluded.last_val
      END
  `);

  const selectConfigStmt = db.prepare(`
    SELECT project_id, enabled, interval_ms, cov_deadband, retention_days, mode, tags_json, updated_at
    FROM ngx_mod_historian_config
    WHERE project_id = ?
  `);

  const upsertConfigStmt = db.prepare(`
    INSERT INTO ngx_mod_historian_config (
      project_id, enabled, interval_ms, cov_deadband, retention_days, mode, tags_json, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(project_id) DO UPDATE SET
      enabled = excluded.enabled,
      interval_ms = excluded.interval_ms,
      cov_deadband = excluded.cov_deadband,
      retention_days = excluded.retention_days,
      mode = excluded.mode,
      tags_json = excluded.tags_json,
      updated_at = excluded.updated_at
  `);

  const selectStatsSamplesStmt = db.prepare(`
    SELECT
      COUNT(*) AS total_samples,
      COUNT(DISTINCT tag_id) AS distinct_tags,
      MIN(ts_ms) AS oldest_ts_ms,
      MAX(ts_ms) AS newest_ts_ms,
      SUM(CASE WHEN quality != 'GOOD' THEN 1 ELSE 0 END) AS bad_samples
    FROM ngx_mod_historian_samples
    WHERE project_id = ?
  `);

  const selectStatsRollupsStmt = db.prepare(`
    SELECT COUNT(*) AS total_rollups
    FROM ngx_mod_historian_rollups_1m
    WHERE project_id = ?
  `);

  const deleteSamplesBeforeStmt = db.prepare(`
    DELETE FROM ngx_mod_historian_samples
    WHERE project_id = ? AND ts_ms < ?
  `);

  const deleteRollupsBeforeStmt = db.prepare(`
    DELETE FROM ngx_mod_historian_rollups_1m
    WHERE project_id = ? AND bucket_ms < ?
  `);

  const listAllProjectConfigsStmt = db.prepare(`
    SELECT project_id, retention_days FROM ngx_mod_historian_config
  `);

  /**
   * Upsert a single 1-minute rollup row for a recorded sample.
   *
   * @param {{ projectId: string, tagId: number, tagName: string, tsMs: number, valueNum: number | null, quality: string }} row
   */
  function upsertRollup1m(row) {
    const bucketMs = computeMinuteBucketMs(row.tsMs);
    const hasNumeric = typeof row.valueNum === 'number' && Number.isFinite(row.valueNum) && row.quality === 'GOOD';
    const num = hasNumeric ? row.valueNum : null;
    const badIncrement = hasNumeric ? 0 : 1;

    upsertRollupStmt.run(
      row.projectId,
      row.tagId,
      row.tagName,
      bucketMs,
      num,
      num,
      num,
      num,
      num,
      badIncrement
    );
  }

  /**
   * Atomically insert a batch of samples and update 1-minute rollups in a single SQLite transaction.
   *
   * @param {Array<{ projectId: string, tagId: number, tagName: string, deviceId?: string | null, tsMs: number, valueNum: number | null, valueText: string | null, quality: string, source: string }>} rows
   * @returns {number}
   */
  function insertBatch(rows) {
    if (!Array.isArray(rows) || rows.length === 0) return 0;

    return runInTx(() => {
      let inserted = 0;
      for (const row of rows) {
        insertSampleStmt.run(
          row.projectId,
          row.tagId,
          row.tagName,
          row.deviceId || null,
          row.tsMs,
          row.valueNum !== undefined ? row.valueNum : null,
          row.valueText !== undefined ? row.valueText : null,
          row.quality,
          row.source || 'poll'
        );
        upsertRollup1m(row);
        inserted++;
      }
      return inserted;
    });
  }

  /**
   * Get persisted historian config for a project (or null if not yet saved).
   *
   * @param {string} projectId
   */
  function getConfig(projectId) {
    const row = selectConfigStmt.get(String(projectId));
    if (!row) return null;
    const normalized = normalizeHistorianConfig({
      enabled: Number(row.enabled) !== 0,
      intervalMs: Number(row.interval_ms),
      covDeadband: Number(row.cov_deadband),
      retentionDays: Number(row.retention_days),
      mode: row.mode,
      tags: parseJsonArraySafe(row.tags_json),
    });
    return {
      projectId: row.project_id,
      ...normalized,
      updatedAt: row.updated_at,
    };
  }

  /**
   * Persist historian config for a project without modifying or resetting recorded samples.
   *
   * @param {string} projectId
   * @param {Record<string, any>} config
   */
  function saveConfig(projectId, config) {
    const pid = String(projectId);
    const normalized = normalizeHistorianConfig(config);
    const updatedAt = new Date().toISOString();

    upsertConfigStmt.run(
      pid,
      normalized.enabled ? 1 : 0,
      normalized.intervalMs,
      normalized.covDeadband,
      normalized.retentionDays,
      normalized.mode,
      JSON.stringify(normalized.tags),
      updatedAt
    );

    return {
      projectId: pid,
      ...normalized,
      updatedAt,
    };
  }

  /**
   * Append a parameterized allowed-tag filter clause when cryptographic entitlements are enforced.
   * Scales cleanly to arbitrary tag counts (uses IN (...) up to 500 tags and json_each(?) above).
   *
   * @param {string[]} clauses
   * @param {any[]} params
   * @param {Set<string> | string[] | null | undefined} allowedTags
   * @param {string} [colName='tag_name']
   */
  function appendAllowedTagsClause(clauses, params, allowedTags, colName = 'tag_name') {
    if (allowedTags === null || allowedTags === undefined) return;
    const list = Array.isArray(allowedTags)
      ? allowedTags
      : (allowedTags instanceof Set ? [...allowedTags] : null);
    if (list === null) return;
    if (list.length === 0) {
      clauses.push('1 = 0');
      return;
    }
    if (list.length <= 500) {
      const placeholders = list.map(() => '?').join(', ');
      clauses.push(`${colName} IN (${placeholders})`);
      params.push(...list);
    } else {
      clauses.push(`${colName} IN (SELECT value FROM json_each(?))`);
      params.push(JSON.stringify(list));
    }
  }

  /**
   * Append a parameterized IN (...) clause (switches cleanly to json_each(?) above 500 items).
   *
   * @param {string[]} clauses
   * @param {any[]} params
   * @param {string[]} list
   * @param {string} colName
   */
  function appendInClause(clauses, params, list, colName) {
    if (!Array.isArray(list) || list.length === 0) return;
    if (list.length === 1) {
      clauses.push(`${colName} = ?`);
      params.push(list[0]);
      return;
    }
    if (list.length <= 500) {
      const placeholders = list.map(() => '?').join(', ');
      clauses.push(`${colName} IN (${placeholders})`);
      params.push(...list);
    } else {
      clauses.push(`${colName} IN (SELECT value FROM json_each(?))`);
      params.push(JSON.stringify(list));
    }
  }

  function dedupeNonEmptyStrings(single, list) {
    const out = [];
    const seen = new Set();
    const pushVal = (v) => {
      if (v === null || v === undefined) return;
      const clean = String(v).trim();
      if (!clean || seen.has(clean)) return;
      seen.add(clean);
      out.push(clean);
    };
    if (Array.isArray(list)) {
      for (const item of list) pushVal(item);
    }
    pushVal(single);
    return out;
  }

  /**
   * Build parameterized WHERE clause for sample queries.
   * Supports single or multi-select devices & tags, quality, time window, and search (including resolved device names).
   */
  function buildSampleFilter({
    projectId,
    tag = '',
    tags = [],
    deviceId = '',
    deviceIds = [],
    fromMs = null,
    toMs = null,
    quality = '',
    search = '',
    matchedSearchDeviceIds = [],
    allowedTags = null,
  }) {
    const clauses = ['project_id = ?'];
    const params = [String(projectId)];

    const tagList = dedupeNonEmptyStrings(tag, tags);
    if (tagList.length > 0) {
      appendInClause(clauses, params, tagList, 'tag_name');
    }

    const deviceList = dedupeNonEmptyStrings(deviceId, deviceIds);
    if (deviceList.length > 0) {
      appendInClause(clauses, params, deviceList, 'device_id');
    }

    if (quality && String(quality).trim()) {
      clauses.push('quality = ?');
      params.push(String(quality).trim().toUpperCase());
    }
    if (Number.isFinite(fromMs)) {
      clauses.push('ts_ms >= ?');
      params.push(Math.floor(fromMs));
    }
    if (Number.isFinite(toMs)) {
      clauses.push('ts_ms <= ?');
      params.push(Math.floor(toMs));
    }
    if (search && String(search).trim()) {
      const pattern = `%${String(search).trim()}%`;
      const matchedDevIds = dedupeNonEmptyStrings('', matchedSearchDeviceIds);
      if (matchedDevIds.length > 0) {
        const devParts = [];
        const devParams = [];
        appendInClause(devParts, devParams, matchedDevIds, 'device_id');
        clauses.push(
          `(tag_name LIKE ? OR COALESCE(device_id, '') LIKE ? OR COALESCE(source, '') LIKE ? OR COALESCE(value_text, '') LIKE ? OR ${devParts[0]})`
        );
        params.push(pattern, pattern, pattern, pattern, ...devParams);
      } else {
        clauses.push(
          `(tag_name LIKE ? OR COALESCE(device_id, '') LIKE ? OR COALESCE(source, '') LIKE ? OR COALESCE(value_text, '') LIKE ?)`
        );
        params.push(pattern, pattern, pattern, pattern);
      }
    }
    appendAllowedTagsClause(clauses, params, allowedTags, 'tag_name');

    return {
      whereSql: clauses.join(' AND '),
      params,
    };
  }

  /**
   * Compute aggregate quality summary & total row count for a sample filter without loading rows.
   */
  function getFilteredQualitySummary({
    projectId,
    tag = '',
    tags = [],
    deviceId = '',
    deviceIds = [],
    fromMs = null,
    toMs = null,
    quality = '',
    search = '',
    matchedSearchDeviceIds = [],
    allowedTags = null,
  }) {
    const { whereSql, params } = buildSampleFilter({
      projectId,
      tag,
      tags,
      deviceId,
      deviceIds,
      fromMs,
      toMs,
      quality,
      search,
      matchedSearchDeviceIds,
      allowedTags,
    });
    const row = db.prepare(`
      SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN quality = 'GOOD' THEN 1 ELSE 0 END) AS good_count,
        SUM(CASE WHEN quality = 'STALE' THEN 1 ELSE 0 END) AS stale_count,
        SUM(CASE WHEN quality = 'BAD' THEN 1 ELSE 0 END) AS bad_count,
        SUM(CASE WHEN quality = 'DISCONNECTED' THEN 1 ELSE 0 END) AS disconnected_count
      FROM ngx_mod_historian_samples
      WHERE ${whereSql}
    `).get(...params);

    return {
      total: Number(row?.total || 0),
      good: Number(row?.good_count || 0),
      stale: Number(row?.stale_count || 0),
      bad: Number(row?.bad_count || 0),
      disconnected: Number(row?.disconnected_count || 0),
    };
  }

  /**
   * Query historian samples with server-side dynamic filtering and pagination (zero artificial row cap).
   */
  function querySamples({
    projectId,
    tag = '',
    tags = [],
    deviceId = '',
    deviceIds = [],
    fromMs = null,
    toMs = null,
    quality = '',
    search = '',
    matchedSearchDeviceIds = [],
    page = 1,
    limit = 100,
    allowedTags = null,
  }) {
    const safePage = Number.isInteger(page) && page >= 1 ? page : 1;
    const safeLimit = Number.isInteger(limit) && limit >= 1 ? Math.min(limit, 5000) : 100;
    const offset = (safePage - 1) * safeLimit;

    const { whereSql, params } = buildSampleFilter({
      projectId,
      tag,
      tags,
      deviceId,
      deviceIds,
      fromMs,
      toMs,
      quality,
      search,
      matchedSearchDeviceIds,
      allowedTags,
    });

    const aggRow = db.prepare(`
      SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN quality = 'GOOD' THEN 1 ELSE 0 END) AS good_count,
        SUM(CASE WHEN quality = 'STALE' THEN 1 ELSE 0 END) AS stale_count,
        SUM(CASE WHEN quality = 'BAD' THEN 1 ELSE 0 END) AS bad_count,
        SUM(CASE WHEN quality = 'DISCONNECTED' THEN 1 ELSE 0 END) AS disconnected_count
      FROM ngx_mod_historian_samples
      WHERE ${whereSql}
    `).get(...params);

    const total = Number(aggRow?.total || 0);
    const qualitySummary = {
      total,
      good: Number(aggRow?.good_count || 0),
      stale: Number(aggRow?.stale_count || 0),
      bad: Number(aggRow?.bad_count || 0),
      disconnected: Number(aggRow?.disconnected_count || 0),
    };

    const rows = db.prepare(`
      SELECT id, project_id, tag_id, tag_name, device_id, ts_ms, value_num, value_text, quality, source
      FROM ngx_mod_historian_samples
      WHERE ${whereSql}
      ORDER BY ts_ms DESC, id DESC
      LIMIT ? OFFSET ?
    `).all(...params, safeLimit, offset);

    return {
      items: rows.map(mapSampleRow),
      total,
      page: safePage,
      limit: safeLimit,
      totalPages: Math.max(1, Math.ceil(total / safeLimit)),
      qualitySummary,
    };
  }

  /**
   * Keyset-paginated generator for streaming/building CSV, Excel, PDF, and JSON exports of arbitrary size with bounded memory.
   */
  function* iterateSamplesForExport({
    projectId,
    tag = '',
    tags = [],
    deviceId = '',
    deviceIds = [],
    fromMs = null,
    toMs = null,
    quality = '',
    search = '',
    matchedSearchDeviceIds = [],
    batchSize = 2000,
    allowedTags = null,
  }) {
    const size = Number.isInteger(batchSize) && batchSize >= 100 ? Math.min(batchSize, 10000) : 2000;
    const { whereSql, params } = buildSampleFilter({
      projectId,
      tag,
      tags,
      deviceId,
      deviceIds,
      fromMs,
      toMs,
      quality,
      search,
      matchedSearchDeviceIds,
      allowedTags,
    });

    const firstStmt = db.prepare(`
      SELECT id, project_id, tag_id, tag_name, device_id, ts_ms, value_num, value_text, quality, source
      FROM ngx_mod_historian_samples
      WHERE ${whereSql}
      ORDER BY ts_ms ASC, id ASC
      LIMIT ?
    `);

    const nextStmt = db.prepare(`
      SELECT id, project_id, tag_id, tag_name, device_id, ts_ms, value_num, value_text, quality, source
      FROM ngx_mod_historian_samples
      WHERE ${whereSql} AND (ts_ms > ? OR (ts_ms = ? AND id > ?))
      ORDER BY ts_ms ASC, id ASC
      LIMIT ?
    `);

    let batch = firstStmt.all(...params, size);
    while (batch.length > 0) {
      yield batch.map(mapSampleRow);
      if (batch.length < size) break;
      const last = batch[batch.length - 1];
      batch = nextStmt.all(...params, Number(last.ts_ms), Number(last.ts_ms), Number(last.id), size);
    }
  }

  /**
   * Query 1-minute rollups for a project and optional tag/time range.
   *
   * @param {{ projectId: string, tag?: string, fromMs?: number | null, toMs?: number | null, limit?: number, allowedTags?: Set<string> | string[] | null }} query
   */
  function queryRollups({ projectId, tag = '', fromMs = null, toMs = null, limit = 500, allowedTags = null }) {
    const clauses = ['project_id = ?'];
    const params = [String(projectId)];

    if (tag && String(tag).trim()) {
      clauses.push('tag_name = ?');
      params.push(String(tag).trim());
    }
    if (Number.isFinite(fromMs)) {
      clauses.push('bucket_ms >= ?');
      params.push(Math.floor(fromMs));
    }
    if (Number.isFinite(toMs)) {
      clauses.push('bucket_ms <= ?');
      params.push(Math.floor(toMs));
    }
    appendAllowedTagsClause(clauses, params, allowedTags, 'tag_name');

    const safeLimit = Number.isInteger(limit) && limit >= 1 ? Math.min(limit, 50000) : 500;

    const rows = db.prepare(`
      SELECT project_id, tag_id, tag_name, bucket_ms, sample_count, min_val, max_val, sum_val, avg_val, last_val, bad_count
      FROM ngx_mod_historian_rollups_1m
      WHERE ${clauses.join(' AND ')}
      ORDER BY bucket_ms ASC
      LIMIT ?
    `).all(...params, safeLimit);

    return rows.map(mapRollupRow);
  }

  /**
   * Return aggregate historian statistics for a project alongside SQLite WAL diagnostics.
   *
   * @param {string} projectId
   * @param {Set<string> | string[] | null} [allowedTags=null]
   */
  function getStats(projectId, allowedTags = null) {
    const pid = String(projectId);
    let sRow;
    let rRow;

    if (allowedTags === null || allowedTags === undefined) {
      sRow = selectStatsSamplesStmt.get(pid);
      rRow = selectStatsRollupsStmt.get(pid);
    } else {
      const sampleClauses = ['project_id = ?'];
      const sampleParams = [pid];
      appendAllowedTagsClause(sampleClauses, sampleParams, allowedTags, 'tag_name');
      sRow = db.prepare(`
        SELECT
          COUNT(*) AS total_samples,
          COUNT(DISTINCT tag_id) AS distinct_tags,
          MIN(ts_ms) AS oldest_ts_ms,
          MAX(ts_ms) AS newest_ts_ms,
          SUM(CASE WHEN quality != 'GOOD' THEN 1 ELSE 0 END) AS bad_samples
        FROM ngx_mod_historian_samples
        WHERE ${sampleClauses.join(' AND ')}
      `).get(...sampleParams);

      const rollupClauses = ['project_id = ?'];
      const rollupParams = [pid];
      appendAllowedTagsClause(rollupClauses, rollupParams, allowedTags, 'tag_name');
      rRow = db.prepare(`
        SELECT COUNT(*) AS total_rollups
        FROM ngx_mod_historian_rollups_1m
        WHERE ${rollupClauses.join(' AND ')}
      `).get(...rollupParams);
    }

    const dbStats = runtimeDb.getStats();

    return {
      projectId: pid,
      totalSamples: Number(sRow?.total_samples || 0),
      totalRollups: Number(rRow?.total_rollups || 0),
      distinctRecordedTags: Number(sRow?.distinct_tags || 0),
      oldestTsMs: sRow?.oldest_ts_ms !== null && sRow?.oldest_ts_ms !== undefined ? Number(sRow.oldest_ts_ms) : null,
      newestTsMs: sRow?.newest_ts_ms !== null && sRow?.newest_ts_ms !== undefined ? Number(sRow.newest_ts_ms) : null,
      badSamples: Number(sRow?.bad_samples || 0),
      dbStats: {
        journalMode: dbStats.journalMode,
        sizeBytes: dbStats.sizeBytes,
        walSizeBytes: dbStats.walSizeBytes,
        totalDiskBytes: dbStats.totalDiskBytes,
        logicalSizeBytes: dbStats.logicalSizeBytes,
      },
    };
  }

  /**
   * Prune samples and 1-minute rollups older than cutoffMs for a project atomically.
   *
   * @param {string} projectId
   * @param {number} cutoffMs
   */
  function pruneOlderThan(projectId, cutoffMs) {
    const pid = String(projectId);
    const cutoff = Math.floor(Number(cutoffMs));

    return runInTx(() => {
      const sampleRes = deleteSamplesBeforeStmt.run(pid, cutoff);
      const rollupRes = deleteRollupsBeforeStmt.run(pid, cutoff);
      return {
        projectId: pid,
        cutoffMs: cutoff,
        cutoffIso: new Date(cutoff).toISOString(),
        deletedSamples: Number(sampleRes?.changes || 0),
        deletedRollups: Number(rollupRes?.changes || 0),
      };
    });
  }

  /**
   * List configured project retention entries for scheduled retention pruning.
   */
  function listConfiguredRetentions() {
    return listAllProjectConfigsStmt.all().map((r) => ({
      projectId: r.project_id,
      retentionDays: Number(r.retention_days || 90),
    }));
  }

  return {
    insertBatch,
    upsertRollup1m,
    getConfig,
    saveConfig,
    getFilteredQualitySummary,
    querySamples,
    iterateSamplesForExport,
    queryRollups,
    getStats,
    pruneOlderThan,
    listConfiguredRetentions,
  };
}
