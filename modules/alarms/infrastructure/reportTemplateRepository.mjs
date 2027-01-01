// SQLite persistence adapter for saved Dynamic Alarm Report Templates.
// Additive table ONLY — zero destructive ALTER TABLE on existing ngx_mod_alarm_* tables.

const REPORT_TEMPLATES_DDL = `
CREATE TABLE IF NOT EXISTS ngx_mod_alarm_report_templates (
  project_id TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  columns_json TEXT NOT NULL,
  description TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project_id, id)
);

CREATE INDEX IF NOT EXISTS idx_ngx_mod_alarm_report_tpl_proj
  ON ngx_mod_alarm_report_templates (project_id, name);
`;

function parseColumnsJson(raw) {
  if (typeof raw !== 'string') return Array.isArray(raw) ? raw : [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function mapTemplateRow(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    name: String(row.name),
    columns: parseColumnsJson(row.columns_json),
    description: row.description ? String(row.description) : '',
    createdAt: String(row.created_at || ''),
    updatedAt: String(row.updated_at || ''),
  };
}

/**
 * Create the additive SQLite repository for Dynamic Alarm Report Templates.
 *
 * @param {any} runtimeDb
 */
export function createReportTemplateRepository(runtimeDb) {
  if (!runtimeDb || !runtimeDb.db) {
    throw new Error('createReportTemplateRepository requires an initialized runtimeDb.');
  }

  runtimeDb.exec(REPORT_TEMPLATES_DDL);
  const { db } = runtimeDb;

  const listStmt = db.prepare(`
    SELECT * FROM ngx_mod_alarm_report_templates
    WHERE project_id = ?
    ORDER BY updated_at DESC, name ASC
  `);

  const getByIdStmt = db.prepare(`
    SELECT * FROM ngx_mod_alarm_report_templates
    WHERE project_id = ? AND id = ?
  `);

  const upsertStmt = db.prepare(`
    INSERT INTO ngx_mod_alarm_report_templates (
      project_id, id, name, columns_json, description, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(project_id, id) DO UPDATE SET
      name = excluded.name,
      columns_json = excluded.columns_json,
      description = excluded.description,
      updated_at = excluded.updated_at
  `);

  const deleteStmt = db.prepare(`
    DELETE FROM ngx_mod_alarm_report_templates
    WHERE project_id = ? AND id = ?
  `);

  function listTemplates(projectId) {
    return listStmt.all(String(projectId || '').trim()).map(mapTemplateRow);
  }

  function getTemplateById(projectId, templateId) {
    const row = getByIdStmt.get(
      String(projectId || '').trim(),
      String(templateId || '').trim().toLowerCase()
    );
    return mapTemplateRow(row);
  }

  function saveTemplate(projectId, record) {
    const pid = String(projectId || '').trim();
    const nowIso = record.updatedAt || new Date().toISOString();
    upsertStmt.run(
      pid,
      String(record.id),
      String(record.name),
      JSON.stringify(Array.isArray(record.columns) ? record.columns : []),
      record.description ? String(record.description) : '',
      record.createdAt || nowIso,
      nowIso
    );
    return getTemplateById(pid, record.id);
  }

  function deleteTemplate(projectId, templateId) {
    const res = deleteStmt.run(
      String(projectId || '').trim(),
      String(templateId || '').trim().toLowerCase()
    );
    return Number(res?.changes || 0) > 0;
  }

  return {
    listTemplates,
    getTemplateById,
    saveTemplate,
    deleteTemplate,
  };
}
