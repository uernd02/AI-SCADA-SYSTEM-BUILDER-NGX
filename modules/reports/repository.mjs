// SQLite persistence layer for MERGE AI SCADA Reports module.
// Strictly uses runtimeDb (node:sqlite) with parameterized queries.
// Safely inspects sqlite_master before reading optional historian/alarm tables so Reports
// operates cleanly regardless of which other modules are installed.

const REPORTS_DDL = `
CREATE TABLE IF NOT EXISTS ngx_mod_report_schedules (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  name TEXT NOT NULL,
  cadence TEXT NOT NULL,
  format TEXT NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'Asia/Dhaka',
  enabled INTEGER NOT NULL DEFAULT 1,
  last_run_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ngx_mod_report_schedules_proj
  ON ngx_mod_report_schedules (project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS ngx_mod_report_runs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  schedule_id TEXT,
  title TEXT NOT NULL,
  format TEXT NOT NULL,
  from_ms INTEGER NOT NULL,
  to_ms INTEGER NOT NULL,
  row_count INTEGER NOT NULL,
  summary_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ngx_mod_report_runs_proj_ts
  ON ngx_mod_report_runs (project_id, created_at DESC);
`;

const ALLOWED_INSPECT_TABLES = new Set([
  'ngx_mod_historian_samples',
  'ngx_mod_alarm_events',
  'ngx_tag_registry',
]);

function normalizeQualityValue(raw) {
  if (raw === null || raw === undefined) return 'UNKNOWN';
  if (typeof raw === 'number') {
    if (raw === 1 || raw === 192) return 'GOOD';
    if (raw === 2) return 'STALE';
    if (raw === 3) return 'DISCONNECTED';
    if (raw === 0) return 'BAD';
    return String(raw);
  }
  const s = String(raw).trim().toUpperCase();
  if (s === '1' || s === '192' || s === 'GOOD') return 'GOOD';
  if (s === '2' || s === 'STALE' || s === 'WAITING') return 'STALE';
  if (s === '3' || s === 'DISCONNECTED' || s === 'OFFLINE') return 'DISCONNECTED';
  if (s === '0' || s === 'BAD' || s === 'ERROR') return 'BAD';
  return s || 'UNKNOWN';
}

function parseJsonSafe(raw, fallback = {}) {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function toEpochMs(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.floor(raw);
  const str = String(raw).trim();
  if (!str) return null;
  if (/^-?\d+(?:\.\d+)?$/.test(str)) {
    const n = Number(str);
    return Number.isFinite(n) ? Math.floor(n) : null;
  }
  const parsed = Date.parse(str);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Create the SQLite repository for Reports.
 *
 * @param {{ runtimeDb: { db: any, exec: (sql: string) => any } }} deps
 */
export function createReportsRepository({ runtimeDb }) {
  if (!runtimeDb || !runtimeDb.db) {
    throw new Error('createReportsRepository requires an initialized runtimeDb.');
  }

  const { db } = runtimeDb;
  runtimeDb.exec(REPORTS_DDL);

  const checkTableStmt = db.prepare(`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?
  `);

  const listSchedulesStmt = db.prepare(`
    SELECT id, project_id, name, cadence, format, timezone, enabled, last_run_at, created_at
    FROM ngx_mod_report_schedules
    WHERE project_id = ?
    ORDER BY created_at DESC, name ASC
  `);

  const getScheduleStmt = db.prepare(`
    SELECT id, project_id, name, cadence, format, timezone, enabled, last_run_at, created_at
    FROM ngx_mod_report_schedules
    WHERE project_id = ? AND id = ?
  `);

  const upsertScheduleStmt = db.prepare(`
    INSERT INTO ngx_mod_report_schedules (
      id, project_id, name, cadence, format, timezone, enabled, last_run_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      cadence = excluded.cadence,
      format = excluded.format,
      timezone = excluded.timezone,
      enabled = excluded.enabled
    WHERE ngx_mod_report_schedules.project_id = excluded.project_id
  `);

  const deleteScheduleStmt = db.prepare(`
    DELETE FROM ngx_mod_report_schedules
    WHERE project_id = ? AND id = ?
  `);

  const touchScheduleRunStmt = db.prepare(`
    UPDATE ngx_mod_report_schedules
    SET last_run_at = ?
    WHERE project_id = ? AND id = ?
  `);

  const insertRunStmt = db.prepare(`
    INSERT INTO ngx_mod_report_runs (
      id, project_id, schedule_id, title, format, from_ms, to_ms, row_count, summary_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const countRunsStmt = db.prepare(`
    SELECT COUNT(*) AS cnt FROM ngx_mod_report_runs WHERE project_id = ?
  `);

  const listRunsPagedStmt = db.prepare(`
    SELECT id, project_id, schedule_id, title, format, from_ms, to_ms, row_count, summary_json, created_at
    FROM ngx_mod_report_runs
    WHERE project_id = ?
    ORDER BY created_at DESC
    LIMIT ? OFFSET ?
  `);

  function tableExists(tableName) {
    if (!ALLOWED_INSPECT_TABLES.has(tableName)) return false;
    try {
      return Boolean(checkTableStmt.get(tableName));
    } catch {
      return false;
    }
  }

  function getTableColumns(tableName) {
    if (!ALLOWED_INSPECT_TABLES.has(tableName)) return new Set();
    try {
      const rows = db.prepare(`PRAGMA table_info("${tableName}")`).all();
      return new Set(rows.map((r) => String(r.name)));
    } catch {
      return new Set();
    }
  }

  function mapScheduleRow(row) {
    if (!row) return null;
    return {
      id: row.id,
      projectId: row.project_id,
      name: row.name,
      cadence: row.cadence,
      format: row.format,
      timezone: row.timezone,
      enabled: Number(row.enabled) === 1,
      lastRunAt: row.last_run_at || null,
      createdAt: row.created_at,
    };
  }

  function mapRunRow(row) {
    if (!row) return null;
    return {
      id: row.id,
      projectId: row.project_id,
      scheduleId: row.schedule_id || null,
      title: row.title,
      format: row.format,
      fromMs: Number(row.from_ms),
      toMs: Number(row.to_ms),
      rowCount: Number(row.row_count),
      summary: parseJsonSafe(row.summary_json, {}),
      createdAt: row.created_at,
    };
  }

  /**
   * Safely query real historian samples from ngx_mod_historian_samples if the table exists.
   *
   * @param {{ projectId: string, fromMs: number, toMs: number, tags?: string[] }} params
   */
  function queryHistorianSamples({ projectId, fromMs, toMs, tags = [] }) {
    if (!tableExists('ngx_mod_historian_samples')) {
      return { available: false, samples: [] };
    }

    const cols = getTableColumns('ngx_mod_historian_samples');
    const tsCol = cols.has('ts_ms') ? 'ts_ms'
      : cols.has('timestamp_ms') ? 'timestamp_ms'
      : cols.has('ts') ? 'ts'
      : null;

    if (!tsCol) {
      return { available: true, samples: [] };
    }

    const valNumCol = cols.has('val_num') ? 'val_num'
      : cols.has('value_num') ? 'value_num'
      : cols.has('value') ? 'value'
      : null;
    const valTextCol = cols.has('val_text') ? 'val_text'
      : cols.has('value_text') ? 'value_text'
      : cols.has('raw_value') ? 'raw_value'
      : null;
    const qualityCol = cols.has('quality') ? 'quality'
      : cols.has('quality_code') ? 'quality_code'
      : null;

    const usesTagRegistry = cols.has('tag_id') && tableExists('ngx_tag_registry');
    const directTagCol = cols.has('tag_name') ? 'tag_name' : (cols.has('tag') ? 'tag' : null);

    let sql = '';
    const params = [];

    if (usesTagRegistry) {
      const selNum = valNumCol ? `s.${valNumCol} AS val_num` : 'NULL AS val_num';
      const selTxt = valTextCol ? `s.${valTextCol} AS val_text` : 'NULL AS val_text';
      const selQual = qualityCol ? `s.${qualityCol} AS quality` : `'GOOD' AS quality`;
      sql = `
        SELECT
          r.tag_name AS tag,
          r.device_name AS device_name,
          r.protocol AS protocol,
          r.unit AS unit,
          r.data_type AS data_type,
          s.${tsCol} AS ts_ms,
          ${selNum},
          ${selTxt},
          ${selQual}
        FROM ngx_mod_historian_samples s
        INNER JOIN ngx_tag_registry r ON r.id = s.tag_id
        WHERE r.project_id = ? AND s.${tsCol} >= ? AND s.${tsCol} <= ?
      `;
      params.push(String(projectId), Number(fromMs), Number(toMs));
      if (Array.isArray(tags) && tags.length > 0) {
        sql += ` AND r.tag_name IN (${tags.map(() => '?').join(', ')})`;
        params.push(...tags);
      }
      sql += ` ORDER BY s.${tsCol} ASC`;
    } else if (cols.has('project_id') && directTagCol) {
      const selNum = valNumCol ? `${valNumCol} AS val_num` : 'NULL AS val_num';
      const selTxt = valTextCol ? `${valTextCol} AS val_text` : 'NULL AS val_text';
      const selQual = qualityCol ? `${qualityCol} AS quality` : `'GOOD' AS quality`;
      const selDev = cols.has('device_name') ? 'device_name' : `'' AS device_name`;
      const selUnit = cols.has('unit') ? 'unit' : `'' AS unit`;
      sql = `
        SELECT
          ${directTagCol} AS tag,
          ${selDev},
          '' AS protocol,
          ${selUnit},
          '' AS data_type,
          ${tsCol} AS ts_ms,
          ${selNum},
          ${selTxt},
          ${selQual}
        FROM ngx_mod_historian_samples
        WHERE project_id = ? AND ${tsCol} >= ? AND ${tsCol} <= ?
      `;
      params.push(String(projectId), Number(fromMs), Number(toMs));
      if (Array.isArray(tags) && tags.length > 0) {
        sql += ` AND ${directTagCol} IN (${tags.map(() => '?').join(', ')})`;
        params.push(...tags);
      }
      sql += ` ORDER BY ${tsCol} ASC`;
    } else {
      return { available: true, samples: [] };
    }

    try {
      const rows = db.prepare(sql).all(...params);
      const samples = rows.map((row) => {
        const rawNum = row.val_num;
        const valNum = rawNum !== null && rawNum !== undefined && rawNum !== '' && Number.isFinite(Number(rawNum))
          ? Number(rawNum)
          : null;
        return {
          tag: String(row.tag || ''),
          deviceName: row.device_name || '',
          protocol: row.protocol || '',
          unit: row.unit || '',
          dataType: row.data_type || '',
          tsMs: toEpochMs(row.ts_ms) ?? 0,
          valNum,
          valText: row.val_text !== null && row.val_text !== undefined ? String(row.val_text) : null,
          quality: normalizeQualityValue(row.quality),
        };
      });
      return { available: true, samples };
    } catch {
      return { available: true, samples: [] };
    }
  }

  /**
   * Safely query real alarm events from ngx_mod_alarm_events if the table exists.
   *
   * @param {{ projectId: string, fromMs: number, toMs: number, tags?: string[] }} params
   */
  function queryAlarmEvents({ projectId, fromMs, toMs, tags = [] }) {
    if (!tableExists('ngx_mod_alarm_events')) {
      return { available: false, events: [] };
    }

    const cols = getTableColumns('ngx_mod_alarm_events');
    if (!cols.has('project_id')) {
      return { available: true, events: [] };
    }

    const tsCol = cols.has('ts_ms') ? 'ts_ms'
      : cols.has('raised_at_ms') ? 'raised_at_ms'
      : cols.has('triggered_at_ms') ? 'triggered_at_ms'
      : cols.has('created_at_ms') ? 'created_at_ms'
      : cols.has('timestamp_ms') ? 'timestamp_ms'
      : cols.has('ts') ? 'ts'
      : cols.has('created_at') ? 'created_at'
      : null;

    const tagCol = cols.has('tag') ? 'tag' : (cols.has('tag_name') ? 'tag_name' : null);
    const sevCol = cols.has('severity') ? 'severity' : (cols.has('priority') ? 'priority' : null);
    const stateCol = cols.has('state') ? 'state'
      : cols.has('to_state') ? 'to_state'
      : cols.has('event_type') ? 'event_type'
      : cols.has('transition') ? 'transition'
      : null;
    const ruleIdCol = cols.has('rule_id') ? 'rule_id' : null;
    const ruleNameCol = cols.has('rule_name') ? 'rule_name' : (cols.has('name') ? 'name' : null);
    const valCol = cols.has('value') ? 'value'
      : cols.has('trigger_value') ? 'trigger_value'
      : cols.has('val_num') ? 'val_num'
      : cols.has('measured_value') ? 'measured_value'
      : null;
    const thrCol = cols.has('threshold') ? 'threshold'
      : cols.has('threshold_text') ? 'threshold_text'
      : null;
    const msgCol = cols.has('message') ? 'message'
      : cols.has('detail') ? 'detail'
      : cols.has('ack_comment') ? 'ack_comment'
      : null;
    const actorCol = cols.has('actor') ? 'actor' : (cols.has('ack_by') ? 'ack_by' : null);

    const selectCols = [
      cols.has('id') ? 'id' : 'rowid AS id',
      tsCol ? `${tsCol} AS ts_raw` : 'NULL AS ts_raw',
      tagCol ? `${tagCol} AS tag` : `'' AS tag`,
      sevCol ? `${sevCol} AS severity` : `'MEDIUM' AS severity`,
      stateCol ? `${stateCol} AS state` : `'EVENT' AS state`,
      ruleIdCol ? `${ruleIdCol} AS rule_id` : `'' AS rule_id`,
      ruleNameCol ? `${ruleNameCol} AS rule_name` : `'' AS rule_name`,
      valCol ? `${valCol} AS val` : 'NULL AS val',
      thrCol ? `${thrCol} AS threshold` : 'NULL AS threshold',
      msgCol ? `${msgCol} AS message` : `'' AS message`,
      actorCol ? `${actorCol} AS actor` : `'' AS actor`,
    ];

    let sql = `SELECT ${selectCols.join(', ')} FROM ngx_mod_alarm_events WHERE project_id = ?`;
    const params = [String(projectId)];

    const isNumericTsCol = tsCol && tsCol !== 'created_at';
    if (isNumericTsCol) {
      sql += ` AND ${tsCol} >= ? AND ${tsCol} <= ?`;
      params.push(Number(fromMs), Number(toMs));
    }

    if (tagCol && Array.isArray(tags) && tags.length > 0) {
      sql += ` AND ${tagCol} IN (${tags.map(() => '?').join(', ')})`;
      params.push(...tags);
    }

    if (tsCol) {
      sql += ` ORDER BY ${tsCol} DESC`;
    } else {
      sql += ` ORDER BY rowid DESC`;
    }

    try {
      const rows = db.prepare(sql).all(...params);
      const events = [];
      for (const row of rows) {
        const tsMs = toEpochMs(row.ts_raw);
        if (!isNumericTsCol && tsMs !== null && (tsMs < fromMs || tsMs > toMs)) {
          continue;
        }
        events.push({
          id: row.id,
          tsMs: tsMs ?? 0,
          tag: String(row.tag || ''),
          severity: String(row.severity || 'MEDIUM').toUpperCase(),
          state: String(row.state || 'EVENT').toUpperCase(),
          ruleId: String(row.rule_id || ''),
          ruleName: String(row.rule_name || row.rule_id || ''),
          value: row.val !== null && row.val !== undefined ? row.val : null,
          threshold: row.threshold !== null && row.threshold !== undefined ? row.threshold : null,
          message: String(row.message || ''),
          actor: String(row.actor || ''),
        });
      }
      return { available: true, events };
    } catch {
      return { available: true, events: [] };
    }
  }

  function listSchedules(projectId) {
    const rows = listSchedulesStmt.all(String(projectId));
    return rows.map(mapScheduleRow);
  }

  function getSchedule(projectId, scheduleId) {
    return mapScheduleRow(getScheduleStmt.get(String(projectId), String(scheduleId)));
  }

  function saveSchedule(schedule) {
    upsertScheduleStmt.run(
      schedule.id,
      schedule.projectId,
      schedule.name,
      schedule.cadence,
      schedule.format,
      schedule.timezone,
      schedule.enabled ? 1 : 0,
      schedule.lastRunAt || null,
      schedule.createdAt
    );
    return getSchedule(schedule.projectId, schedule.id);
  }

  function deleteSchedule(projectId, scheduleId) {
    const res = deleteScheduleStmt.run(String(projectId), String(scheduleId));
    return Number(res?.changes ?? 0) > 0;
  }

  function touchScheduleLastRun(projectId, scheduleId, isoTs) {
    touchScheduleRunStmt.run(isoTs, String(projectId), String(scheduleId));
  }

  function recordRun(run) {
    insertRunStmt.run(
      run.id,
      run.projectId,
      run.scheduleId || null,
      run.title,
      run.format,
      Number(run.fromMs),
      Number(run.toMs),
      Number(run.rowCount),
      JSON.stringify(run.summary || {}),
      run.createdAt
    );
    return {
      ...run,
      scheduleId: run.scheduleId || null,
    };
  }

  function listRuns(projectId, { page = 1, limit = 50, offset = 0 } = {}) {
    const pid = String(projectId);
    const total = Number(countRunsStmt.get(pid)?.cnt ?? 0);
    const rows = listRunsPagedStmt.all(pid, Number(limit), Number(offset));
    return {
      items: rows.map(mapRunRow),
      total,
      page: Number(page),
      limit: Number(limit),
      totalPages: Math.max(1, Math.ceil(total / Math.max(1, Number(limit)))),
    };
  }

  return {
    tableExists,
    queryHistorianSamples,
    queryAlarmEvents,
    listSchedules,
    getSchedule,
    saveSchedule,
    deleteSchedule,
    touchScheduleLastRun,
    recordRun,
    listRuns,
  };
}
