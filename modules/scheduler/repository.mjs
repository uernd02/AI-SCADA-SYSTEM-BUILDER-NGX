// SQLite persistence repository for the Scheduler module.
// Strictly uses runtimeDb (node:sqlite) with parameterized queries, indexed lookups, and pagination.

const SCHEMA_DDL = `
CREATE TABLE IF NOT EXISTS ngx_mod_schedules (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  name TEXT NOT NULL,
  device_id TEXT NOT NULL,
  mapping_id TEXT NOT NULL,
  tag_name TEXT NOT NULL,
  write_value_json TEXT NOT NULL,
  priority INTEGER,
  recurrence_type TEXT NOT NULL,
  time_hhmm TEXT,
  days_json TEXT,
  interval_minutes INTEGER,
  run_at_iso TEXT,
  timezone TEXT NOT NULL DEFAULT 'Asia/Dhaka',
  enabled INTEGER NOT NULL DEFAULT 0,
  last_run_ms INTEGER,
  next_run_ms INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ngx_mod_schedules_project
  ON ngx_mod_schedules (project_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_ngx_mod_schedules_due
  ON ngx_mod_schedules (enabled, next_run_ms);

CREATE TABLE IF NOT EXISTS ngx_mod_schedule_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  schedule_id TEXT NOT NULL,
  schedule_name TEXT NOT NULL,
  tag_name TEXT NOT NULL,
  device_name TEXT,
  write_value_text TEXT,
  status TEXT NOT NULL,
  detail TEXT,
  executed_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ngx_mod_schedule_runs_proj_ts
  ON ngx_mod_schedule_runs (project_id, executed_at_ms DESC);

CREATE INDEX IF NOT EXISTS idx_ngx_mod_schedule_runs_sched_ts
  ON ngx_mod_schedule_runs (project_id, schedule_id, executed_at_ms DESC);
`;

function safeJsonParse(raw, fallback) {
  if (raw === null || raw === undefined || raw === '') return fallback;
  try {
    return JSON.parse(String(raw));
  } catch {
    return fallback;
  }
}

function mapScheduleRow(row) {
  if (!row) return null;
  const days = safeJsonParse(row.days_json, []);
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    name: String(row.name),
    deviceId: String(row.device_id),
    mappingId: String(row.mapping_id),
    tagName: String(row.tag_name),
    writeValue: safeJsonParse(row.write_value_json, null),
    priority: row.priority !== null && row.priority !== undefined ? Number(row.priority) : null,
    recurrenceType: String(row.recurrence_type),
    timeHhmm: row.time_hhmm ? String(row.time_hhmm) : null,
    days: Array.isArray(days) ? days : [],
    intervalMinutes: row.interval_minutes !== null && row.interval_minutes !== undefined
      ? Number(row.interval_minutes)
      : null,
    runAtIso: row.run_at_iso ? String(row.run_at_iso) : null,
    timezone: String(row.timezone || 'Asia/Dhaka'),
    enabled: Number(row.enabled) === 1,
    lastRunMs: row.last_run_ms !== null && row.last_run_ms !== undefined ? Number(row.last_run_ms) : null,
    nextRunMs: row.next_run_ms !== null && row.next_run_ms !== undefined ? Number(row.next_run_ms) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapRunRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    projectId: String(row.project_id),
    scheduleId: String(row.schedule_id),
    scheduleName: String(row.schedule_name),
    tagName: String(row.tag_name),
    deviceName: row.device_name ? String(row.device_name) : '',
    writeValueText: row.write_value_text !== null && row.write_value_text !== undefined
      ? String(row.write_value_text)
      : '',
    status: String(row.status),
    detail: row.detail ? String(row.detail) : '',
    executedAtMs: Number(row.executed_at_ms),
  };
}

/**
 * Create the SQLite repository for schedules and execution runs.
 *
 * @param {{ db: import('node:sqlite').DatabaseSync, exec: (sql: string) => void }} runtimeDb
 */
export function createSchedulerRepository(runtimeDb) {
  if (!runtimeDb || !runtimeDb.db) {
    throw new Error('createSchedulerRepository requires a valid runtimeDb instance.');
  }

  runtimeDb.exec(SCHEMA_DDL);
  const { db } = runtimeDb;

  const listSchedulesStmt = db.prepare(`
    SELECT *
    FROM ngx_mod_schedules
    WHERE project_id = ?
    ORDER BY created_at DESC, name ASC
  `);

  const getScheduleByIdStmt = db.prepare(`
    SELECT *
    FROM ngx_mod_schedules
    WHERE id = ?
  `);

  const getScheduleByIdAndProjectStmt = db.prepare(`
    SELECT *
    FROM ngx_mod_schedules
    WHERE id = ? AND project_id = ?
  `);

  const insertScheduleStmt = db.prepare(`
    INSERT INTO ngx_mod_schedules (
      id, project_id, name, device_id, mapping_id, tag_name, write_value_json,
      priority, recurrence_type, time_hhmm, days_json, interval_minutes, run_at_iso,
      timezone, enabled, last_run_ms, next_run_ms, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const updateScheduleStmt = db.prepare(`
    UPDATE ngx_mod_schedules
    SET
      name = ?,
      device_id = ?,
      mapping_id = ?,
      tag_name = ?,
      write_value_json = ?,
      priority = ?,
      recurrence_type = ?,
      time_hhmm = ?,
      days_json = ?,
      interval_minutes = ?,
      run_at_iso = ?,
      timezone = ?,
      enabled = ?,
      last_run_ms = ?,
      next_run_ms = ?,
      updated_at = ?
    WHERE id = ? AND project_id = ?
  `);

  const updateRunTimingStmt = db.prepare(`
    UPDATE ngx_mod_schedules
    SET last_run_ms = ?, next_run_ms = ?, enabled = ?, updated_at = ?
    WHERE id = ? AND project_id = ?
  `);

  const deleteScheduleByProjectStmt = db.prepare(`
    DELETE FROM ngx_mod_schedules
    WHERE id = ? AND project_id = ?
  `);

  const deleteScheduleByIdStmt = db.prepare(`
    DELETE FROM ngx_mod_schedules
    WHERE id = ?
  `);

  const listDueSchedulesStmt = db.prepare(`
    SELECT *
    FROM ngx_mod_schedules
    WHERE enabled = 1 AND next_run_ms IS NOT NULL AND next_run_ms <= ?
    ORDER BY next_run_ms ASC
  `);

  const insertRunStmt = db.prepare(`
    INSERT INTO ngx_mod_schedule_runs (
      project_id, schedule_id, schedule_name, tag_name, device_name,
      write_value_text, status, detail, executed_at_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const getRunByIdStmt = db.prepare(`
    SELECT * FROM ngx_mod_schedule_runs WHERE id = ?
  `);

  const countRunStatsStmt = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN status = 'SUCCESS' THEN 1 ELSE 0 END) AS success_count,
      SUM(CASE WHEN status != 'SUCCESS' THEN 1 ELSE 0 END) AS failed_count
    FROM ngx_mod_schedule_runs
    WHERE project_id = ?
  `);

  function listSchedules(projectId) {
    const pid = String(projectId || '').trim();
    if (!pid) return [];
    return listSchedulesStmt.all(pid).map(mapScheduleRow);
  }

  function getSchedule(id, projectId = '') {
    const sid = String(id || '').trim();
    const pid = String(projectId || '').trim();
    if (!sid) return null;
    const row = pid
      ? getScheduleByIdAndProjectStmt.get(sid, pid)
      : getScheduleByIdStmt.get(sid);
    return mapScheduleRow(row);
  }

  function insertSchedule(sched) {
    insertScheduleStmt.run(
      sched.id,
      sched.projectId,
      sched.name,
      sched.deviceId,
      sched.mappingId,
      sched.tagName,
      JSON.stringify(sched.writeValue),
      sched.priority ?? null,
      sched.recurrenceType,
      sched.timeHhmm ?? null,
      sched.days && sched.days.length > 0 ? JSON.stringify(sched.days) : null,
      sched.intervalMinutes ?? null,
      sched.runAtIso ?? null,
      sched.timezone || 'Asia/Dhaka',
      sched.enabled ? 1 : 0,
      sched.lastRunMs ?? null,
      sched.nextRunMs ?? null,
      sched.createdAt,
      sched.updatedAt
    );
    return getSchedule(sched.id, sched.projectId);
  }

  function updateSchedule(sched) {
    updateScheduleStmt.run(
      sched.name,
      sched.deviceId,
      sched.mappingId,
      sched.tagName,
      JSON.stringify(sched.writeValue),
      sched.priority ?? null,
      sched.recurrenceType,
      sched.timeHhmm ?? null,
      sched.days && sched.days.length > 0 ? JSON.stringify(sched.days) : null,
      sched.intervalMinutes ?? null,
      sched.runAtIso ?? null,
      sched.timezone || 'Asia/Dhaka',
      sched.enabled ? 1 : 0,
      sched.lastRunMs ?? null,
      sched.nextRunMs ?? null,
      sched.updatedAt,
      sched.id,
      sched.projectId
    );
    return getSchedule(sched.id, sched.projectId);
  }

  function updateRunTiming({ id, projectId, lastRunMs, nextRunMs, enabled, updatedAt }) {
    updateRunTimingStmt.run(
      lastRunMs ?? null,
      nextRunMs ?? null,
      enabled ? 1 : 0,
      updatedAt || new Date().toISOString(),
      String(id),
      String(projectId)
    );
    return getSchedule(id, projectId);
  }

  function deleteSchedule(id, projectId = '') {
    const sid = String(id || '').trim();
    const pid = String(projectId || '').trim();
    if (!sid) return false;
    const res = pid
      ? deleteScheduleByProjectStmt.run(sid, pid)
      : deleteScheduleByIdStmt.run(sid);
    return Number(res?.changes || 0) > 0;
  }

  function listDueSchedules(nowMs) {
    const ref = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
    return listDueSchedulesStmt.all(ref).map(mapScheduleRow);
  }

  function insertRun(run) {
    const res = insertRunStmt.run(
      String(run.projectId),
      String(run.scheduleId),
      String(run.scheduleName),
      String(run.tagName),
      run.deviceName ? String(run.deviceName) : null,
      run.writeValueText !== undefined && run.writeValueText !== null ? String(run.writeValueText) : null,
      String(run.status),
      run.detail ? String(run.detail) : null,
      Number(run.executedAtMs)
    );
    const id = Number(res?.lastInsertRowid);
    return Number.isFinite(id) ? mapRunRow(getRunByIdStmt.get(id)) : { ...run, id };
  }

  function buildRunsWhere({ projectId, scheduleId, status }) {
    const clauses = ['project_id = ?'];
    const args = [String(projectId)];

    const sid = String(scheduleId || '').trim();
    if (sid) {
      clauses.push('schedule_id = ?');
      args.push(sid);
    }

    const st = String(status || '').trim().toUpperCase();
    if (st === 'SUCCESS' || st === 'FAILED' || st === 'BLOCKED') {
      clauses.push('status = ?');
      args.push(st);
    }

    return { whereSql: clauses.join(' AND '), args };
  }

  function queryRuns({ projectId, scheduleId = '', status = '', page = 1, limit = 50 } = {}) {
    const pid = String(projectId || '').trim();
    if (!pid) {
      return {
        items: [],
        total: 0,
        page: 1,
        limit: 50,
        totalPages: 1,
        hasPrev: false,
        hasNext: false,
      };
    }

    const safeLimit = Number.isInteger(Number(limit)) && Number(limit) >= 1 ? Number(limit) : 50;
    const { whereSql, args } = buildRunsWhere({ projectId: pid, scheduleId, status });

    const countRow = db.prepare(`SELECT COUNT(*) AS cnt FROM ngx_mod_schedule_runs WHERE ${whereSql}`).get(...args);
    const total = Number(countRow?.cnt || 0);
    const totalPages = total > 0 ? Math.ceil(total / safeLimit) : 1;
    const rawPage = Number.isInteger(Number(page)) && Number(page) >= 1 ? Number(page) : 1;
    const safePage = Math.min(rawPage, totalPages);
    const offset = (safePage - 1) * safeLimit;

    const rows = db.prepare(`
      SELECT *
      FROM ngx_mod_schedule_runs
      WHERE ${whereSql}
      ORDER BY executed_at_ms DESC, id DESC
      LIMIT ? OFFSET ?
    `).all(...args, safeLimit, offset);

    return {
      items: rows.map(mapRunRow),
      total,
      page: safePage,
      limit: safeLimit,
      totalPages,
      hasPrev: safePage > 1,
      hasNext: safePage < totalPages,
    };
  }

  function listAllRunsForExport({ projectId, scheduleId = '', status = '', maxRows = 50_000 } = {}) {
    const pid = String(projectId || '').trim();
    if (!pid) return [];
    const safeLimit = Math.min(50_000, Math.max(1, Number(maxRows) || 50_000));
    const { whereSql, args } = buildRunsWhere({ projectId: pid, scheduleId, status });
    const rows = db.prepare(`
      SELECT *
      FROM ngx_mod_schedule_runs
      WHERE ${whereSql}
      ORDER BY executed_at_ms DESC, id DESC
      LIMIT ?
    `).all(...args, safeLimit);
    return rows.map(mapRunRow);
  }

  function getRunStats(projectId) {
    const pid = String(projectId || '').trim();
    if (!pid) return { total: 0, successCount: 0, failedCount: 0 };
    const row = countRunStatsStmt.get(pid);
    return {
      total: Number(row?.total || 0),
      successCount: Number(row?.success_count || 0),
      failedCount: Number(row?.failed_count || 0),
    };
  }

  return {
    listSchedules,
    getSchedule,
    insertSchedule,
    updateSchedule,
    updateRunTiming,
    deleteSchedule,
    listDueSchedules,
    insertRun,
    queryRuns,
    listAllRunsForExport,
    getRunStats,
  };
}
