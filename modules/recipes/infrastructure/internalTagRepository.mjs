// SQLite persistence repository for Recipe <Internal tag> memory tags.
// Strictly Persistence ONLY: runtimeDb (node:sqlite), parameterized statements.
// ZERO HTTP or business rules.

import { PORT_CONTRACTS, assertPortContract } from '../ports/recipePorts.mjs';

const INTERNAL_TAGS_DDL = `
CREATE TABLE IF NOT EXISTS ngx_mod_recipe_internal_tags (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  tag_name TEXT NOT NULL,
  data_type TEXT NOT NULL DEFAULT 'integer',
  unit TEXT,
  description TEXT,
  min_value REAL,
  max_value REAL,
  current_value_json TEXT NOT NULL,
  created_by TEXT,
  updated_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(project_id, tag_name)
);

CREATE INDEX IF NOT EXISTS idx_ngx_mod_recipe_internal_tags_proj
  ON ngx_mod_recipe_internal_tags (project_id, tag_name ASC);
`;

function safeJsonParse(raw, fallback = null) {
  if (raw === null || raw === undefined || raw === '') return fallback;
  try {
    return JSON.parse(String(raw));
  } catch {
    return fallback;
  }
}

function mapRow(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    tagName: String(row.tag_name),
    dataType: String(row.data_type || 'integer'),
    unit: row.unit ? String(row.unit) : '',
    description: row.description ? String(row.description) : '',
    minValue: row.min_value !== null && row.min_value !== undefined ? Number(row.min_value) : null,
    maxValue: row.max_value !== null && row.max_value !== undefined ? Number(row.max_value) : null,
    currentValue: safeJsonParse(row.current_value_json, 0),
    createdBy: row.created_by ? String(row.created_by) : '',
    updatedBy: row.updated_by ? String(row.updated_by) : '',
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

/**
 * Create the SQLite repository for Recipe <Internal tag> memory tags.
 *
 * @param {{ db: import('node:sqlite').DatabaseSync, exec: (sql: string) => void }} runtimeDb
 */
export function createInternalTagRepository(runtimeDb) {
  if (!runtimeDb || !runtimeDb.db || typeof runtimeDb.exec !== 'function') {
    throw new Error('createInternalTagRepository requires a valid runtimeDb instance.');
  }

  runtimeDb.exec(INTERNAL_TAGS_DDL);
  const { db } = runtimeDb;

  const listByProjectStmt = db.prepare(`
    SELECT * FROM ngx_mod_recipe_internal_tags
    WHERE project_id = ?
    ORDER BY tag_name ASC
  `);

  const getByNameStmt = db.prepare(`
    SELECT * FROM ngx_mod_recipe_internal_tags
    WHERE project_id = ? AND tag_name = ?
  `);

  const getByIdStmt = db.prepare(`
    SELECT * FROM ngx_mod_recipe_internal_tags
    WHERE project_id = ? AND id = ?
  `);

  const insertStmt = db.prepare(`
    INSERT INTO ngx_mod_recipe_internal_tags (
      id, project_id, tag_name, data_type, unit, description,
      min_value, max_value, current_value_json,
      created_by, updated_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const updateStmt = db.prepare(`
    UPDATE ngx_mod_recipe_internal_tags
    SET tag_name = ?,
        data_type = ?,
        unit = ?,
        description = ?,
        min_value = ?,
        max_value = ?,
        current_value_json = ?,
        updated_by = ?,
        updated_at = ?
    WHERE project_id = ? AND id = ?
  `);

  const writeValueStmt = db.prepare(`
    UPDATE ngx_mod_recipe_internal_tags
    SET current_value_json = ?,
        updated_by = ?,
        updated_at = ?
    WHERE project_id = ? AND id = ?
  `);

  const deleteStmt = db.prepare(`
    DELETE FROM ngx_mod_recipe_internal_tags
    WHERE project_id = ? AND id = ?
  `);

  function listByProject(projectId) {
    return listByProjectStmt.all(String(projectId)).map(mapRow);
  }

  function getByName(projectId, tagName) {
    return mapRow(getByNameStmt.get(String(projectId), String(tagName)));
  }

  function getById(projectId, id) {
    return mapRow(getByIdStmt.get(String(projectId), String(id)));
  }

  function create(record) {
    insertStmt.run(
      String(record.id),
      String(record.projectId),
      String(record.tagName),
      String(record.dataType),
      record.unit || '',
      record.description || '',
      record.minValue !== undefined && record.minValue !== null ? Number(record.minValue) : null,
      record.maxValue !== undefined && record.maxValue !== null ? Number(record.maxValue) : null,
      JSON.stringify(record.currentValue),
      record.createdBy || '',
      record.updatedBy || '',
      String(record.createdAt),
      String(record.updatedAt)
    );
    return getById(record.projectId, record.id);
  }

  function update(projectId, id, record) {
    const res = updateStmt.run(
      String(record.tagName),
      String(record.dataType),
      record.unit || '',
      record.description || '',
      record.minValue !== undefined && record.minValue !== null ? Number(record.minValue) : null,
      record.maxValue !== undefined && record.maxValue !== null ? Number(record.maxValue) : null,
      JSON.stringify(record.currentValue),
      record.updatedBy || '',
      String(record.updatedAt),
      String(projectId),
      String(id)
    );
    if (Number(res?.changes || 0) === 0) return null;
    return getById(projectId, id);
  }

  function writeValue(projectId, id, value, updatedBy = '', updatedAt = '') {
    const ts = updatedAt || new Date().toISOString();
    const res = writeValueStmt.run(
      JSON.stringify(value),
      String(updatedBy || ''),
      ts,
      String(projectId),
      String(id)
    );
    if (Number(res?.changes || 0) === 0) return null;
    return getById(projectId, id);
  }

  function remove(projectId, id) {
    const res = deleteStmt.run(String(projectId), String(id));
    return Number(res?.changes || 0) > 0;
  }

  return assertPortContract(
    'internalTagRepo',
    { listByProject, getByName, getById, create, update, writeValue, remove },
    PORT_CONTRACTS.internalTagRepo
  );
}
