// SQLite persistence adapter for Alarm Taxonomy (Alarm Types, Custom Alarm Classes, Event Meta).
// Additive tables ONLY — zero destructive ALTER TABLE on existing ngx_mod_alarm_* tables.

const ALARM_TAXONOMY_DDL = `
CREATE TABLE IF NOT EXISTS ngx_mod_alarm_classes (
  project_id TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT 'info',
  acknowledge_required INTEGER NOT NULL DEFAULT 1,
  description TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project_id, id)
);

CREATE INDEX IF NOT EXISTS idx_ngx_mod_alarm_classes_proj
  ON ngx_mod_alarm_classes (project_id, name);

CREATE TABLE IF NOT EXISTS ngx_mod_alarm_rule_meta (
  project_id TEXT NOT NULL,
  rule_id TEXT NOT NULL,
  alarm_type TEXT NOT NULL DEFAULT 'analog',
  alarm_class TEXT NOT NULL DEFAULT 'error',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project_id, rule_id)
);

CREATE INDEX IF NOT EXISTS idx_ngx_mod_alarm_rule_meta_proj_class
  ON ngx_mod_alarm_rule_meta (project_id, alarm_class);

CREATE INDEX IF NOT EXISTS idx_ngx_mod_alarm_rule_meta_proj_type
  ON ngx_mod_alarm_rule_meta (project_id, alarm_type);

CREATE TABLE IF NOT EXISTS ngx_mod_alarm_event_meta (
  project_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  alarm_type TEXT NOT NULL DEFAULT 'analog',
  alarm_class TEXT NOT NULL DEFAULT 'error',
  alarm_class_name TEXT NOT NULL DEFAULT 'Error',
  alarm_class_color TEXT NOT NULL DEFAULT 'crit',
  PRIMARY KEY (project_id, event_id)
);

CREATE INDEX IF NOT EXISTS idx_ngx_mod_alarm_event_meta_proj_type_class
  ON ngx_mod_alarm_event_meta (project_id, alarm_type, alarm_class);
`;

function mapCustomClassRow(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    name: String(row.name),
    color: String(row.color || 'info'),
    acknowledgeRequired: Number(row.acknowledge_required) !== 0,
    builtin: false,
    description: row.description ? String(row.description) : '',
    createdAt: String(row.created_at || ''),
    updatedAt: String(row.updated_at || ''),
  };
}

function mapRuleMetaRow(row) {
  if (!row) return null;
  return {
    ruleId: String(row.rule_id),
    alarmType: String(row.alarm_type || 'analog'),
    alarmClass: String(row.alarm_class || 'error'),
    updatedAt: String(row.updated_at || ''),
  };
}

function mapEventMetaRow(row) {
  if (!row) return null;
  return {
    eventId: String(row.event_id),
    alarmType: String(row.alarm_type || 'analog'),
    alarmClass: String(row.alarm_class || 'error'),
    alarmClassName: String(row.alarm_class_name || 'Error'),
    alarmClassColor: String(row.alarm_class_color || 'crit'),
  };
}

/**
 * Create the additive SQLite repository for Alarm Types & Custom Alarm Classes.
 *
 * @param {any} runtimeDb
 */
export function createAlarmTaxonomyRepository(runtimeDb) {
  if (!runtimeDb || !runtimeDb.db) {
    throw new Error('createAlarmTaxonomyRepository requires an initialized runtimeDb.');
  }

  runtimeDb.exec(ALARM_TAXONOMY_DDL);
  const { db } = runtimeDb;

  const listClassesStmt = db.prepare(`
    SELECT * FROM ngx_mod_alarm_classes
    WHERE project_id = ?
    ORDER BY created_at ASC, name ASC
  `);

  const getClassByIdStmt = db.prepare(`
    SELECT * FROM ngx_mod_alarm_classes
    WHERE project_id = ? AND id = ?
  `);

  const insertClassStmt = db.prepare(`
    INSERT INTO ngx_mod_alarm_classes (
      project_id, id, name, color, acknowledge_required, description, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const deleteClassStmt = db.prepare(`
    DELETE FROM ngx_mod_alarm_classes
    WHERE project_id = ? AND id = ?
  `);

  const countRulesByClassStmt = db.prepare(`
    SELECT COUNT(*) AS cnt
    FROM ngx_mod_alarm_rule_meta
    WHERE project_id = ? AND alarm_class = ?
  `);

  const getRuleMetaStmt = db.prepare(`
    SELECT * FROM ngx_mod_alarm_rule_meta
    WHERE project_id = ? AND rule_id = ?
  `);

  const listAllRuleMetaStmt = db.prepare(`
    SELECT * FROM ngx_mod_alarm_rule_meta
    WHERE project_id = ?
  `);

  const upsertRuleMetaStmt = db.prepare(`
    INSERT INTO ngx_mod_alarm_rule_meta (
      project_id, rule_id, alarm_type, alarm_class, updated_at
    ) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(project_id, rule_id) DO UPDATE SET
      alarm_type = excluded.alarm_type,
      alarm_class = excluded.alarm_class,
      updated_at = excluded.updated_at
  `);

  const deleteRuleMetaStmt = db.prepare(`
    DELETE FROM ngx_mod_alarm_rule_meta
    WHERE project_id = ? AND rule_id = ?
  `);

  const insertEventMetaStmt = db.prepare(`
    INSERT INTO ngx_mod_alarm_event_meta (
      project_id, event_id, alarm_type, alarm_class, alarm_class_name, alarm_class_color
    ) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(project_id, event_id) DO UPDATE SET
      alarm_type = excluded.alarm_type,
      alarm_class = excluded.alarm_class,
      alarm_class_name = excluded.alarm_class_name,
      alarm_class_color = excluded.alarm_class_color
  `);

  function listCustomClasses(projectId) {
    return listClassesStmt.all(String(projectId || '').trim()).map(mapCustomClassRow);
  }

  function getCustomClassById(projectId, classId) {
    const row = getClassByIdStmt.get(String(projectId || '').trim(), String(classId || '').trim().toLowerCase());
    return mapCustomClassRow(row);
  }

  function createCustomClass(projectId, record) {
    const pid = String(projectId || '').trim();
    const nowIso = record.createdAt || new Date().toISOString();
    insertClassStmt.run(
      pid,
      String(record.id),
      String(record.name),
      String(record.color || 'info'),
      record.acknowledgeRequired ? 1 : 0,
      record.description ? String(record.description) : '',
      nowIso,
      record.updatedAt || nowIso
    );
    return getCustomClassById(pid, record.id);
  }

  function deleteCustomClass(projectId, classId) {
    const res = deleteClassStmt.run(String(projectId || '').trim(), String(classId || '').trim().toLowerCase());
    return Number(res?.changes || 0) > 0;
  }

  function countRulesUsingClass(projectId, classId) {
    const row = countRulesByClassStmt.get(String(projectId || '').trim(), String(classId || '').trim().toLowerCase());
    return Number(row?.cnt || 0);
  }

  function getRuleMeta(projectId, ruleId) {
    const row = getRuleMetaStmt.get(String(projectId || '').trim(), String(ruleId || '').trim());
    return mapRuleMetaRow(row);
  }

  function getRuleMetaMap(projectId, ruleIds = null) {
    const pid = String(projectId || '').trim();
    const map = new Map();
    if (!Array.isArray(ruleIds)) {
      const rows = listAllRuleMetaStmt.all(pid);
      for (const row of rows) {
        const mapped = mapRuleMetaRow(row);
        if (mapped) map.set(mapped.ruleId, mapped);
      }
      return map;
    }
    const cleanIds = [...new Set(ruleIds.map((id) => String(id || '').trim()).filter(Boolean))];
    if (!cleanIds.length) return map;
    const chunkSize = 400;
    for (let i = 0; i < cleanIds.length; i += chunkSize) {
      const chunk = cleanIds.slice(i, i + chunkSize);
      const placeholders = chunk.map(() => '?').join(', ');
      const rows = db.prepare(`
        SELECT * FROM ngx_mod_alarm_rule_meta
        WHERE project_id = ? AND rule_id IN (${placeholders})
      `).all(pid, ...chunk);
      for (const row of rows) {
        const mapped = mapRuleMetaRow(row);
        if (mapped) map.set(mapped.ruleId, mapped);
      }
    }
    return map;
  }

  function upsertRuleMeta(projectId, ruleId, { alarmType = 'analog', alarmClass = 'error', updatedAt = null } = {}) {
    const pid = String(projectId || '').trim();
    const rid = String(ruleId || '').trim();
    upsertRuleMetaStmt.run(pid, rid, String(alarmType), String(alarmClass), updatedAt || new Date().toISOString());
    return getRuleMeta(pid, rid);
  }

  function deleteRuleMeta(projectId, ruleId) {
    const res = deleteRuleMetaStmt.run(String(projectId || '').trim(), String(ruleId || '').trim());
    return Number(res?.changes || 0) > 0;
  }

  function getEventMetaMap(projectId, eventIds = []) {
    const pid = String(projectId || '').trim();
    const map = new Map();
    const cleanIds = [...new Set((Array.isArray(eventIds) ? eventIds : []).map((id) => String(id || '').trim()).filter(Boolean))];
    if (!cleanIds.length) return map;
    const chunkSize = 400;
    for (let i = 0; i < cleanIds.length; i += chunkSize) {
      const chunk = cleanIds.slice(i, i + chunkSize);
      const placeholders = chunk.map(() => '?').join(', ');
      const rows = db.prepare(`
        SELECT * FROM ngx_mod_alarm_event_meta
        WHERE project_id = ? AND event_id IN (${placeholders})
      `).all(pid, ...chunk);
      for (const row of rows) {
        const mapped = mapEventMetaRow(row);
        if (mapped) map.set(mapped.eventId, mapped);
      }
    }
    return map;
  }

  function insertEventMeta(
    projectId,
    eventId,
    { alarmType = 'analog', alarmClass = 'error', alarmClassName = 'Error', alarmClassColor = 'crit' } = {}
  ) {
    insertEventMetaStmt.run(
      String(projectId || '').trim(),
      String(eventId || '').trim(),
      String(alarmType),
      String(alarmClass),
      String(alarmClassName),
      String(alarmClassColor)
    );
  }

  return {
    listCustomClasses,
    getCustomClassById,
    createCustomClass,
    deleteCustomClass,
    countRulesUsingClass,
    getRuleMeta,
    getRuleMetaMap,
    upsertRuleMeta,
    deleteRuleMeta,
    getEventMetaMap,
    insertEventMeta,
  };
}
