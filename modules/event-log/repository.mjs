// Append-only SQLite persistence layer for MERGE AI SCADA Event Log module.
// Strictly uses runtimeDb (node:sqlite) with parameterized queries, indexed lookups,
// and pagination with zero artificial total caps.

const EVENT_LOG_DDL = `
CREATE TABLE IF NOT EXISTS ngx_mod_event_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  ts_ms INTEGER NOT NULL,
  category TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'info',
  action TEXT NOT NULL,
  target TEXT,
  actor TEXT,
  detail TEXT,
  metadata_json TEXT
);

CREATE INDEX IF NOT EXISTS idx_evlog_proj_ts
  ON ngx_mod_event_log (project_id, ts_ms DESC);

CREATE INDEX IF NOT EXISTS idx_evlog_proj_cat
  ON ngx_mod_event_log (project_id, category, ts_ms DESC);
`;

function parseMetadata(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function mapEventRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    projectId: row.project_id,
    tsMs: Number(row.ts_ms),
    timestamp: new Date(Number(row.ts_ms)).toISOString(),
    category: row.category,
    severity: row.severity,
    action: row.action,
    target: row.target || '',
    actor: row.actor || '',
    detail: row.detail || '',
    metadata: parseMetadata(row.metadata_json),
  };
}

function buildFilterWhere({ projectId, category, severity, q, fromMs, toMs }) {
  const clauses = ['project_id = ?'];
  const params = [String(projectId)];

  if (category && String(category).trim() && String(category).trim().toUpperCase() !== 'ALL') {
    clauses.push('category = ?');
    params.push(String(category).trim().toUpperCase());
  }

  if (severity && String(severity).trim() && String(severity).trim().toLowerCase() !== 'all') {
    clauses.push('severity = ?');
    params.push(String(severity).trim().toLowerCase());
  }

  if (fromMs !== null && fromMs !== undefined && Number.isFinite(Number(fromMs))) {
    clauses.push('ts_ms >= ?');
    params.push(Math.floor(Number(fromMs)));
  }

  if (toMs !== null && toMs !== undefined && Number.isFinite(Number(toMs))) {
    clauses.push('ts_ms <= ?');
    params.push(Math.floor(Number(toMs)));
  }

  const search = typeof q === 'string' ? q.trim() : '';
  if (search) {
    const escaped = search.replace(/[\\%_]/g, '\\$&');
    const like = `%${escaped}%`;
    clauses.push(`(
      action LIKE ? ESCAPE '\\'
      OR COALESCE(target, '') LIKE ? ESCAPE '\\'
      OR COALESCE(actor, '') LIKE ? ESCAPE '\\'
      OR COALESCE(detail, '') LIKE ? ESCAPE '\\'
    )`);
    params.push(like, like, like, like);
  }

  return {
    whereSql: clauses.join(' AND '),
    params,
  };
}

/**
 * Create the append-only SQLite repository for Event Log.
 *
 * @param {{ runtimeDb: { db: any, exec: (sql: string) => any } }} deps
 */
export function createEventLogRepository({ runtimeDb }) {
  if (!runtimeDb || !runtimeDb.db) {
    throw new Error('createEventLogRepository requires an initialized runtimeDb.');
  }

  const { db } = runtimeDb;
  runtimeDb.exec(EVENT_LOG_DDL);

  const insertEventStmt = db.prepare(`
    INSERT INTO ngx_mod_event_log (
      project_id, ts_ms, category, severity, action, target, actor, detail, metadata_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const selectByIdStmt = db.prepare(`
    SELECT id, project_id, ts_ms, category, severity, action, target, actor, detail, metadata_json
    FROM ngx_mod_event_log
    WHERE id = ?
  `);

  const summaryByCategoryStmt = db.prepare(`
    SELECT category, COUNT(*) AS cnt
    FROM ngx_mod_event_log
    WHERE project_id = ?
    GROUP BY category
  `);

  const summaryBySeverityStmt = db.prepare(`
    SELECT severity, COUNT(*) AS cnt
    FROM ngx_mod_event_log
    WHERE project_id = ?
    GROUP BY severity
  `);

  const summaryTotalsStmt = db.prepare(`
    SELECT COUNT(*) AS total, MAX(ts_ms) AS latest_ts_ms
    FROM ngx_mod_event_log
    WHERE project_id = ?
  `);

  /**
   * Append a normalized immutable operational event.
   *
   * @param {{
   *   projectId: string,
   *   tsMs: number,
   *   category: string,
   *   severity: string,
   *   action: string,
   *   target: string | null,
   *   actor: string | null,
   *   detail: string | null,
   *   metadataJson: string | null,
   * }} event
   */
  function appendEvent(event) {
    const res = insertEventStmt.run(
      event.projectId,
      Number(event.tsMs),
      event.category,
      event.severity,
      event.action,
      event.target ?? null,
      event.actor ?? null,
      event.detail ?? null,
      event.metadataJson ?? null
    );
    const id = Number(res.lastInsertRowid);
    return mapEventRow(selectByIdStmt.get(id));
  }

  /**
   * Query filtered & paginated events (newest first).
   *
   * @param {{
   *   projectId: string,
   *   category?: string | null,
   *   severity?: string | null,
   *   q?: string | null,
   *   fromMs?: number | null,
   *   toMs?: number | null,
   *   page?: number,
   *   limit?: number,
   *   offset?: number,
   * }} params
   */
  function queryEvents({
    projectId,
    category = null,
    severity = null,
    q = null,
    fromMs = null,
    toMs = null,
    page = 1,
    limit = 50,
    offset = 0,
  }) {
    const { whereSql, params } = buildFilterWhere({ projectId, category, severity, q, fromMs, toMs });
    const totalRow = db.prepare(`SELECT COUNT(*) AS cnt FROM ngx_mod_event_log WHERE ${whereSql}`).get(...params);
    const total = Number(totalRow?.cnt ?? 0);

    const rows = db.prepare(`
      SELECT id, project_id, ts_ms, category, severity, action, target, actor, detail, metadata_json
      FROM ngx_mod_event_log
      WHERE ${whereSql}
      ORDER BY ts_ms DESC, id DESC
      LIMIT ? OFFSET ?
    `).all(...params, Number(limit), Number(offset));

    const safeLimit = Math.max(1, Number(limit));
    return {
      items: rows.map(mapEventRow),
      total,
      page: Number(page),
      limit: safeLimit,
      totalPages: Math.max(1, Math.ceil(total / safeLimit)),
    };
  }

  /**
   * Query all matching events (newest first) for full audit report exports with zero artificial caps.
   */
  function queryAllMatchingEvents({
    projectId,
    category = null,
    severity = null,
    q = null,
    fromMs = null,
    toMs = null,
  }) {
    const { whereSql, params } = buildFilterWhere({ projectId, category, severity, q, fromMs, toMs });
    const rows = db.prepare(`
      SELECT id, project_id, ts_ms, category, severity, action, target, actor, detail, metadata_json
      FROM ngx_mod_event_log
      WHERE ${whereSql}
      ORDER BY ts_ms DESC, id DESC
    `).all(...params);
    return rows.map(mapEventRow);
  }

  /**
   * Return indexed category & severity counts for a project.
   *
   * @param {string} projectId
   */
  function getSummary(projectId) {
    const pid = String(projectId);
    const totalsRow = summaryTotalsStmt.get(pid);
    const catRows = summaryByCategoryStmt.all(pid);
    const sevRows = summaryBySeverityStmt.all(pid);

    const byCategory = {
      COMM: 0,
      WRITE: 0,
      ALARM: 0,
      CONFIG: 0,
      ENTITLEMENT: 0,
      REPORT: 0,
      SCHEDULER: 0,
      SYSTEM: 0,
    };
    for (const r of catRows) {
      const k = String(r.category || 'SYSTEM').toUpperCase();
      byCategory[k] = Number(r.cnt ?? 0);
    }

    const bySeverity = {
      info: 0,
      warn: 0,
      error: 0,
      critical: 0,
    };
    for (const r of sevRows) {
      const k = String(r.severity || 'info').toLowerCase();
      bySeverity[k] = Number(r.cnt ?? 0);
    }

    return {
      projectId: pid,
      total: Number(totalsRow?.total ?? 0),
      latestTsMs: totalsRow?.latest_ts_ms !== null && totalsRow?.latest_ts_ms !== undefined
        ? Number(totalsRow.latest_ts_ms)
        : null,
      byCategory,
      bySeverity,
    };
  }

  return {
    appendEvent,
    queryEvents,
    queryAllMatchingEvents,
    getSummary,
  };
}
