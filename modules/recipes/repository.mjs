// SQLite persistence repository for the Recipes module.
// Strictly Persistence ONLY: runtimeDb (node:sqlite), parameterized statements, atomic transactions.
// ZERO HTTP or business policy logic.

import { randomUUID } from 'node:crypto';

const SCHEMA_DDL = `
CREATE TABLE IF NOT EXISTS ngx_mod_recipe_templates (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  equipment_area TEXT,
  block_on_critical_alarms INTEGER NOT NULL DEFAULT 1,
  require_approved INTEGER NOT NULL DEFAULT 1,
  stop_on_error INTEGER NOT NULL DEFAULT 1,
  verify_readback INTEGER NOT NULL DEFAULT 1,
  interlock_tag TEXT,
  interlock_operator TEXT,
  interlock_expected_json TEXT,
  active_recipe_id TEXT,
  active_execution_id TEXT,
  active_loaded_at TEXT,
  active_loaded_by TEXT,
  created_by TEXT,
  updated_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(project_id, name)
);

CREATE INDEX IF NOT EXISTS idx_ngx_mod_recipe_templates_proj_upd
  ON ngx_mod_recipe_templates (project_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS ngx_mod_recipe_parameters (
  id TEXT PRIMARY KEY,
  template_id TEXT NOT NULL REFERENCES ngx_mod_recipe_templates(id) ON DELETE CASCADE,
  param_key TEXT NOT NULL,
  label TEXT NOT NULL,
  tag_name TEXT NOT NULL,
  mapping_id TEXT,
  data_type TEXT NOT NULL,
  unit TEXT,
  min_value REAL,
  max_value REAL,
  tolerance REAL NOT NULL DEFAULT 0,
  default_value_json TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  UNIQUE(template_id, param_key),
  UNIQUE(template_id, tag_name)
);

CREATE INDEX IF NOT EXISTS idx_ngx_mod_recipe_parameters_tpl_sort
  ON ngx_mod_recipe_parameters (template_id, sort_order ASC);

CREATE TABLE IF NOT EXISTS ngx_mod_recipes (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  template_id TEXT NOT NULL REFERENCES ngx_mod_recipe_templates(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  code TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'DRAFT',
  description TEXT,
  notes TEXT,
  parent_recipe_id TEXT,
  created_by TEXT,
  updated_by TEXT,
  approved_by TEXT,
  approved_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(project_id, template_id, name, version)
);

CREATE INDEX IF NOT EXISTS idx_ngx_mod_recipes_proj_upd
  ON ngx_mod_recipes (project_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_ngx_mod_recipes_tpl
  ON ngx_mod_recipes (project_id, template_id, name, version DESC);

CREATE INDEX IF NOT EXISTS idx_rec_recipes_tpl
  ON ngx_mod_recipes (template_id);

CREATE INDEX IF NOT EXISTS idx_rec_recipes_proj_status
  ON ngx_mod_recipes (project_id, status);

CREATE TABLE IF NOT EXISTS ngx_mod_recipe_values (
  id TEXT PRIMARY KEY,
  recipe_id TEXT NOT NULL REFERENCES ngx_mod_recipes(id) ON DELETE CASCADE,
  param_key TEXT NOT NULL,
  tag_name TEXT NOT NULL,
  value_json TEXT NOT NULL,
  UNIQUE(recipe_id, param_key)
);

CREATE INDEX IF NOT EXISTS idx_ngx_mod_recipe_values_recipe
  ON ngx_mod_recipe_values (recipe_id);

CREATE TABLE IF NOT EXISTS ngx_mod_recipe_executions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  template_id TEXT NOT NULL,
  template_name TEXT NOT NULL,
  recipe_id TEXT NOT NULL,
  recipe_name TEXT NOT NULL,
  recipe_version INTEGER NOT NULL,
  direction TEXT NOT NULL DEFAULT 'DOWNLOAD',
  batch_code TEXT,
  status TEXT NOT NULL,
  actor TEXT NOT NULL,
  role TEXT,
  total_steps INTEGER NOT NULL DEFAULT 0,
  verified_steps INTEGER NOT NULL DEFAULT 0,
  failed_steps INTEGER NOT NULL DEFAULT 0,
  blocked_reason TEXT,
  interlock_snapshot_json TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL,
  duration_ms INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_ngx_mod_recipe_executions_proj_start
  ON ngx_mod_recipe_executions (project_id, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_ngx_mod_recipe_executions_recipe
  ON ngx_mod_recipe_executions (project_id, recipe_id, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_rec_exec_proj_tpl_started
  ON ngx_mod_recipe_executions (project_id, template_id, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_rec_exec_proj_status
  ON ngx_mod_recipe_executions (project_id, status);

CREATE TABLE IF NOT EXISTS ngx_mod_recipe_execution_steps (
  id TEXT PRIMARY KEY,
  execution_id TEXT NOT NULL REFERENCES ngx_mod_recipe_executions(id) ON DELETE CASCADE,
  step_order INTEGER NOT NULL,
  param_key TEXT NOT NULL,
  tag_name TEXT NOT NULL,
  target_value_json TEXT,
  previous_value_json TEXT,
  written_value_json TEXT,
  readback_value_json TEXT,
  tolerance REAL,
  status TEXT NOT NULL,
  error_message TEXT,
  executed_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ngx_mod_recipe_exec_steps_exec
  ON ngx_mod_recipe_execution_steps (execution_id, step_order ASC);
`;

function safeJsonParse(raw, fallback = null) {
  if (raw === null || raw === undefined || raw === '') return fallback;
  try {
    return JSON.parse(String(raw));
  } catch {
    return fallback;
  }
}

function toJsonOrNull(val) {
  if (val === undefined || val === null) return null;
  return JSON.stringify(val);
}

function escapeLikePattern(raw) {
  return String(raw).replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function mapParameterRow(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    templateId: String(row.template_id),
    paramKey: String(row.param_key),
    label: String(row.label),
    tagName: String(row.tag_name),
    mappingId: row.mapping_id ? String(row.mapping_id) : '',
    dataType: String(row.data_type),
    unit: row.unit ? String(row.unit) : '',
    minValue: row.min_value !== null && row.min_value !== undefined ? Number(row.min_value) : null,
    maxValue: row.max_value !== null && row.max_value !== undefined ? Number(row.max_value) : null,
    tolerance: row.tolerance !== null && row.tolerance !== undefined ? Number(row.tolerance) : 0,
    defaultValue: safeJsonParse(row.default_value_json, null),
    sortOrder: Number(row.sort_order ?? 0),
  };
}

function mapTemplateRow(row, parameters = [], recipeCount = 0) {
  if (!row) return null;
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    name: String(row.name),
    description: row.description ? String(row.description) : '',
    equipmentArea: row.equipment_area ? String(row.equipment_area) : '',
    blockOnCriticalAlarms: Number(row.block_on_critical_alarms) === 1,
    requireApproved: Number(row.require_approved) === 1,
    stopOnError: Number(row.stop_on_error) === 1,
    verifyReadback: Number(row.verify_readback) === 1,
    interlockTag: row.interlock_tag ? String(row.interlock_tag) : '',
    interlockOperator: row.interlock_operator ? String(row.interlock_operator) : null,
    interlockExpectedValue: safeJsonParse(row.interlock_expected_json, null),
    activeRecipeId: row.active_recipe_id ? String(row.active_recipe_id) : null,
    activeExecutionId: row.active_execution_id ? String(row.active_execution_id) : null,
    activeLoadedAt: row.active_loaded_at ? String(row.active_loaded_at) : null,
    activeLoadedBy: row.active_loaded_by ? String(row.active_loaded_by) : null,
    createdBy: row.created_by ? String(row.created_by) : '',
    updatedBy: row.updated_by ? String(row.updated_by) : '',
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    recipeCount: Number(recipeCount || 0),
    parameters,
  };
}

function mapRecipeValueRow(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    recipeId: String(row.recipe_id),
    paramKey: String(row.param_key),
    tagName: String(row.tag_name),
    value: safeJsonParse(row.value_json, null),
  };
}

function mapRecipeRow(row, values = []) {
  if (!row) return null;
  const valuesMap = Object.create(null);
  for (let i = 0; i < values.length; i++) {
    const pk = values[i].paramKey;
    if (pk === '__proto__' || pk === 'constructor' || pk === 'prototype') continue;
    valuesMap[pk] = values[i].value;
  }
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    templateId: String(row.template_id),
    templateName: row.template_name ? String(row.template_name) : undefined,
    name: String(row.name),
    code: row.code ? String(row.code) : '',
    version: Number(row.version ?? 1),
    status: String(row.status || 'DRAFT'),
    description: row.description ? String(row.description) : '',
    notes: row.notes ? String(row.notes) : '',
    parentRecipeId: row.parent_recipe_id ? String(row.parent_recipe_id) : null,
    createdBy: row.created_by ? String(row.created_by) : '',
    updatedBy: row.updated_by ? String(row.updated_by) : '',
    approvedBy: row.approved_by ? String(row.approved_by) : null,
    approvedAt: row.approved_at ? String(row.approved_at) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    values,
    valuesMap,
  };
}

function mapExecutionStepRow(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    executionId: String(row.execution_id),
    stepOrder: Number(row.step_order ?? 0),
    paramKey: String(row.param_key),
    tagName: String(row.tag_name),
    targetValue: safeJsonParse(row.target_value_json, null),
    previousValue: safeJsonParse(row.previous_value_json, null),
    writtenValue: safeJsonParse(row.written_value_json, null),
    readbackValue: safeJsonParse(row.readback_value_json, null),
    tolerance: row.tolerance !== null && row.tolerance !== undefined ? Number(row.tolerance) : null,
    status: String(row.status),
    errorMessage: row.error_message ? String(row.error_message) : '',
    executedAt: String(row.executed_at),
  };
}

function mapExecutionRow(row, steps = undefined) {
  if (!row) return null;
  const out = {
    id: String(row.id),
    projectId: String(row.project_id),
    templateId: String(row.template_id),
    templateName: String(row.template_name),
    recipeId: String(row.recipe_id),
    recipeName: String(row.recipe_name),
    recipeVersion: Number(row.recipe_version ?? 1),
    direction: String(row.direction || 'DOWNLOAD'),
    batchCode: row.batch_code ? String(row.batch_code) : '',
    status: String(row.status),
    actor: String(row.actor),
    role: row.role ? String(row.role) : '',
    totalSteps: Number(row.total_steps ?? 0),
    verifiedSteps: Number(row.verified_steps ?? 0),
    failedSteps: Number(row.failed_steps ?? 0),
    blockedReason: row.blocked_reason ? String(row.blocked_reason) : '',
    interlockSnapshot: safeJsonParse(row.interlock_snapshot_json, null),
    startedAt: String(row.started_at),
    finishedAt: String(row.finished_at),
    durationMs: Number(row.duration_ms ?? 0),
  };
  if (steps !== undefined) {
    out.steps = steps;
  }
  return out;
}

/**
 * Create the SQLite persistence repository for Recipes.
 *
 * @param {{ db: import('node:sqlite').DatabaseSync, exec: (sql: string) => void, runInTx: <T>(fn: () => T) => T }} runtimeDb
 */
export function createRecipesRepository(runtimeDb) {
  if (!runtimeDb || !runtimeDb.db || typeof runtimeDb.runInTx !== 'function') {
    throw new Error('createRecipesRepository requires a valid runtimeDb instance with db, exec, and runInTx.');
  }

  function initSchema() {
    runtimeDb.exec(SCHEMA_DDL);
  }

  initSchema();

  const { db, runInTx } = runtimeDb;

  // --- Prepared statements ---
  const listTemplatesStmt = db.prepare(`
    SELECT *
    FROM ngx_mod_recipe_templates
    WHERE project_id = ?
    ORDER BY updated_at DESC, name ASC
  `);

  const listTemplatesPagedStmt = db.prepare(`
    SELECT *
    FROM ngx_mod_recipe_templates
    WHERE project_id = ?
    ORDER BY updated_at DESC, name ASC
    LIMIT ? OFFSET ?
  `);

  const getTemplateStmt = db.prepare(`
    SELECT *
    FROM ngx_mod_recipe_templates
    WHERE id = ? AND project_id = ?
  `);

  const getTemplateByNameStmt = db.prepare(`
    SELECT *
    FROM ngx_mod_recipe_templates
    WHERE project_id = ? AND name = ?
  `);

  const listParamsByTemplateStmt = db.prepare(`
    SELECT *
    FROM ngx_mod_recipe_parameters
    WHERE template_id = ?
    ORDER BY sort_order ASC, param_key ASC
  `);

  const listParamsByProjectStmt = db.prepare(`
    SELECT p.*
    FROM ngx_mod_recipe_parameters p
    INNER JOIN ngx_mod_recipe_templates t ON t.id = p.template_id
    WHERE t.project_id = ?
    ORDER BY p.template_id ASC, p.sort_order ASC, p.param_key ASC
  `);

  const countRecipesByTemplateProjectStmt = db.prepare(`
    SELECT template_id, COUNT(*) AS cnt
    FROM ngx_mod_recipes
    WHERE project_id = ?
    GROUP BY template_id
  `);

  const countRecipesForTemplateStmt = db.prepare(`
    SELECT COUNT(*) AS cnt
    FROM ngx_mod_recipes
    WHERE project_id = ? AND template_id = ?
  `);

  const countApprovedRecipesForTemplateStmt = db.prepare(`
    SELECT COUNT(*) AS cnt
    FROM ngx_mod_recipes
    WHERE project_id = ? AND template_id = ? AND status = 'APPROVED'
  `);

  const insertTemplateStmt = db.prepare(`
    INSERT INTO ngx_mod_recipe_templates (
      id, project_id, name, description, equipment_area,
      block_on_critical_alarms, require_approved, stop_on_error, verify_readback,
      interlock_tag, interlock_operator, interlock_expected_json,
      active_recipe_id, active_execution_id, active_loaded_at, active_loaded_by,
      created_by, updated_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const updateTemplateStmt = db.prepare(`
    UPDATE ngx_mod_recipe_templates
    SET name = ?,
        description = ?,
        equipment_area = ?,
        block_on_critical_alarms = ?,
        require_approved = ?,
        stop_on_error = ?,
        verify_readback = ?,
        interlock_tag = ?,
        interlock_operator = ?,
        interlock_expected_json = ?,
        updated_by = ?,
        updated_at = ?
    WHERE id = ? AND project_id = ?
  `);

  const deleteTemplateStmt = db.prepare(`
    DELETE FROM ngx_mod_recipe_templates
    WHERE id = ? AND project_id = ?
  `);

  const setActiveRecipeStmt = db.prepare(`
    UPDATE ngx_mod_recipe_templates
    SET active_recipe_id = ?,
        active_execution_id = ?,
        active_loaded_at = ?,
        active_loaded_by = ?,
        updated_at = ?
    WHERE id = ? AND project_id = ?
  `);

  const clearActiveRecipeIfMatchesStmt = db.prepare(`
    UPDATE ngx_mod_recipe_templates
    SET active_recipe_id = NULL,
        active_execution_id = NULL,
        active_loaded_at = NULL,
        active_loaded_by = NULL
    WHERE project_id = ? AND active_recipe_id = ?
  `);

  const insertParamStmt = db.prepare(`
    INSERT INTO ngx_mod_recipe_parameters (
      id, template_id, param_key, label, tag_name, mapping_id,
      data_type, unit, min_value, max_value, tolerance, default_value_json, sort_order
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const deleteParamsByTemplateStmt = db.prepare(`
    DELETE FROM ngx_mod_recipe_parameters
    WHERE template_id = ?
  `);

  const getRecipeStmt = db.prepare(`
    SELECT r.*, t.name AS template_name
    FROM ngx_mod_recipes r
    LEFT JOIN ngx_mod_recipe_templates t ON t.id = r.template_id AND t.project_id = r.project_id
    WHERE r.id = ? AND r.project_id = ?
  `);

  const listValuesByRecipeStmt = db.prepare(`
    SELECT *
    FROM ngx_mod_recipe_values
    WHERE recipe_id = ?
    ORDER BY param_key ASC
  `);

  const nextRecipeVersionStmt = db.prepare(`
    SELECT COALESCE(MAX(version), 0) + 1 AS next_version
    FROM ngx_mod_recipes
    WHERE project_id = ? AND template_id = ? AND name = ?
  `);

  const insertRecipeStmt = db.prepare(`
    INSERT INTO ngx_mod_recipes (
      id, project_id, template_id, name, code, version, status,
      description, notes, parent_recipe_id,
      created_by, updated_by, approved_by, approved_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const updateRecipeStmt = db.prepare(`
    UPDATE ngx_mod_recipes
    SET name = ?,
        code = ?,
        description = ?,
        notes = ?,
        updated_by = ?,
        updated_at = ?
    WHERE id = ? AND project_id = ?
  `);

  const updateRecipeStatusStmt = db.prepare(`
    UPDATE ngx_mod_recipes
    SET status = ?,
        approved_by = ?,
        approved_at = ?,
        updated_by = ?,
        updated_at = ?
    WHERE id = ? AND project_id = ?
  `);

  const deleteRecipeStmt = db.prepare(`
    DELETE FROM ngx_mod_recipes
    WHERE id = ? AND project_id = ?
  `);

  const insertRecipeValueStmt = db.prepare(`
    INSERT INTO ngx_mod_recipe_values (
      id, recipe_id, param_key, tag_name, value_json
    ) VALUES (?, ?, ?, ?, ?)
  `);

  const deleteRecipeValuesStmt = db.prepare(`
    DELETE FROM ngx_mod_recipe_values
    WHERE recipe_id = ?
  `);

  const insertExecutionStmt = db.prepare(`
    INSERT INTO ngx_mod_recipe_executions (
      id, project_id, template_id, template_name, recipe_id, recipe_name, recipe_version,
      direction, batch_code, status, actor, role,
      total_steps, verified_steps, failed_steps,
      blocked_reason, interlock_snapshot_json,
      started_at, finished_at, duration_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertExecutionStepStmt = db.prepare(`
    INSERT INTO ngx_mod_recipe_execution_steps (
      id, execution_id, step_order, param_key, tag_name,
      target_value_json, previous_value_json, written_value_json, readback_value_json,
      tolerance, status, error_message, executed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const getExecutionStmt = db.prepare(`
    SELECT *
    FROM ngx_mod_recipe_executions
    WHERE id = ? AND project_id = ?
  `);

  const listStepsByExecutionStmt = db.prepare(`
    SELECT *
    FROM ngx_mod_recipe_execution_steps
    WHERE execution_id = ?
    ORDER BY step_order ASC
  `);

  const countTemplatesStmt = db.prepare(`
    SELECT COUNT(*) AS cnt FROM ngx_mod_recipe_templates WHERE project_id = ?
  `);

  const countRecipesByStatusStmt = db.prepare(`
    SELECT status, COUNT(*) AS cnt
    FROM ngx_mod_recipes
    WHERE project_id = ?
    GROUP BY status
  `);

  const countExecutionsByStatusStmt = db.prepare(`
    SELECT status, COUNT(*) AS cnt
    FROM ngx_mod_recipe_executions
    WHERE project_id = ?
    GROUP BY status
  `);

  // --- Batch hydration helpers (zero N+1) ---

  function fetchValuesMapForRecipes(recipeIds) {
    const byRecipe = new Map();
    if (!recipeIds || recipeIds.length === 0) return byRecipe;

    const chunkSize = 400;
    for (let start = 0; start < recipeIds.length; start += chunkSize) {
      const slice = recipeIds.slice(start, start + chunkSize);
      const placeholders = slice.map(() => '?').join(', ');
      const rows = db
        .prepare(`SELECT * FROM ngx_mod_recipe_values WHERE recipe_id IN (${placeholders}) ORDER BY param_key ASC`)
        .all(...slice);
      for (let i = 0; i < rows.length; i++) {
        const mapped = mapRecipeValueRow(rows[i]);
        let list = byRecipe.get(mapped.recipeId);
        if (!list) {
          list = [];
          byRecipe.set(mapped.recipeId, list);
        }
        list.push(mapped);
      }
    }
    return byRecipe;
  }

  // --- Template operations ---

  function listTemplates(projectId, { limit = null, offset = 0 } = {}) {
    const pid = String(projectId);
    const hasLimit = Number.isInteger(limit) && limit >= 1;
    const safeOffset = Number.isInteger(offset) && offset >= 0 ? offset : 0;
    const rows = hasLimit ? listTemplatesPagedStmt.all(pid, limit, safeOffset) : listTemplatesStmt.all(pid);
    if (rows.length === 0) return [];

    const paramRows = listParamsByProjectStmt.all(pid);
    const paramsByTpl = new Map();
    for (let i = 0; i < paramRows.length; i++) {
      const mapped = mapParameterRow(paramRows[i]);
      let list = paramsByTpl.get(mapped.templateId);
      if (!list) {
        list = [];
        paramsByTpl.set(mapped.templateId, list);
      }
      list.push(mapped);
    }

    const countRows = countRecipesByTemplateProjectStmt.all(pid);
    const countByTpl = new Map();
    for (let i = 0; i < countRows.length; i++) {
      countByTpl.set(String(countRows[i].template_id), Number(countRows[i].cnt || 0));
    }

    return rows.map((row) =>
      mapTemplateRow(row, paramsByTpl.get(String(row.id)) || [], countByTpl.get(String(row.id)) || 0)
    );
  }

  function countApprovedRecipesForTemplate(projectId, templateId) {
    const row = countApprovedRecipesForTemplateStmt.get(String(projectId), String(templateId));
    return Number(row?.cnt || 0);
  }

  function getTemplate(projectId, templateId) {
    const pid = String(projectId);
    const tid = String(templateId);
    const row = getTemplateStmt.get(tid, pid);
    if (!row) return null;
    const params = listParamsByTemplateStmt.all(tid).map(mapParameterRow);
    const cntRow = countRecipesForTemplateStmt.get(pid, tid);
    return mapTemplateRow(row, params, Number(cntRow?.cnt || 0));
  }

  function getTemplateByName(projectId, name) {
    const pid = String(projectId);
    const row = getTemplateByNameStmt.get(pid, String(name));
    if (!row) return null;
    const tid = String(row.id);
    const params = listParamsByTemplateStmt.all(tid).map(mapParameterRow);
    const cntRow = countRecipesForTemplateStmt.get(pid, tid);
    return mapTemplateRow(row, params, Number(cntRow?.cnt || 0));
  }

  function createTemplate(record) {
    return runInTx(() => {
      insertTemplateStmt.run(
        record.id,
        record.projectId,
        record.name,
        record.description || '',
        record.equipmentArea || '',
        record.blockOnCriticalAlarms ? 1 : 0,
        record.requireApproved ? 1 : 0,
        record.stopOnError ? 1 : 0,
        record.verifyReadback ? 1 : 0,
        record.interlockTag || null,
        record.interlockOperator || null,
        toJsonOrNull(record.interlockExpectedValue),
        null,
        null,
        null,
        null,
        record.createdBy || '',
        record.updatedBy || '',
        record.createdAt,
        record.updatedAt
      );

      for (let i = 0; i < record.parameters.length; i++) {
        const p = record.parameters[i];
        insertParamStmt.run(
          p.id || randomUUID(),
          record.id,
          p.paramKey,
          p.label,
          p.tagName,
          p.mappingId || '',
          p.dataType,
          p.unit || '',
          p.minValue !== undefined ? p.minValue : null,
          p.maxValue !== undefined ? p.maxValue : null,
          Number(p.tolerance ?? 0),
          JSON.stringify(p.defaultValue),
          Number(p.sortOrder ?? i)
        );
      }

      return getTemplate(record.projectId, record.id);
    });
  }

  function updateTemplate(projectId, templateId, record) {
    return runInTx(() => {
      const res = updateTemplateStmt.run(
        record.name,
        record.description || '',
        record.equipmentArea || '',
        record.blockOnCriticalAlarms ? 1 : 0,
        record.requireApproved ? 1 : 0,
        record.stopOnError ? 1 : 0,
        record.verifyReadback ? 1 : 0,
        record.interlockTag || null,
        record.interlockOperator || null,
        toJsonOrNull(record.interlockExpectedValue),
        record.updatedBy || '',
        record.updatedAt,
        String(templateId),
        String(projectId)
      );

      if (Number(res?.changes || 0) === 0) {
        return null;
      }

      deleteParamsByTemplateStmt.run(String(templateId));

      for (let i = 0; i < record.parameters.length; i++) {
        const p = record.parameters[i];
        insertParamStmt.run(
          p.id || randomUUID(),
          String(templateId),
          p.paramKey,
          p.label,
          p.tagName,
          p.mappingId || '',
          p.dataType,
          p.unit || '',
          p.minValue !== undefined ? p.minValue : null,
          p.maxValue !== undefined ? p.maxValue : null,
          Number(p.tolerance ?? 0),
          JSON.stringify(p.defaultValue),
          Number(p.sortOrder ?? i)
        );
      }

      return getTemplate(projectId, templateId);
    });
  }

  function deleteTemplate(projectId, templateId) {
    const res = deleteTemplateStmt.run(String(templateId), String(projectId));
    return Number(res?.changes || 0) > 0;
  }

  function setActiveRecipe(projectId, templateId, { recipeId, executionId, loadedAt, loadedBy }) {
    const res = setActiveRecipeStmt.run(
      recipeId || null,
      executionId || null,
      loadedAt || null,
      loadedBy || null,
      loadedAt || new Date().toISOString(),
      String(templateId),
      String(projectId)
    );
    return Number(res?.changes || 0) > 0;
  }

  // --- Recipe operations ---

  function listRecipes(projectId, { templateId = '', status = '', search = '', limit = null, offset = 0 } = {}) {
    const pid = String(projectId);
    const clauses = ['r.project_id = ?'];
    const params = [pid];

    if (templateId) {
      clauses.push('r.template_id = ?');
      params.push(String(templateId));
    }
    if (status) {
      clauses.push('r.status = ?');
      params.push(String(status).toUpperCase());
    }
    if (search) {
      const trimmed = String(search).trim();
      if (trimmed) {
        const pattern = `%${escapeLikePattern(trimmed)}%`;
        clauses.push("(r.name LIKE ? ESCAPE '\\' OR r.code LIKE ? ESCAPE '\\' OR r.description LIKE ? ESCAPE '\\')");
        params.push(pattern, pattern, pattern);
      }
    }

    const hasLimit = Number.isInteger(limit) && limit >= 1;
    const safeOffset = Number.isInteger(offset) && offset >= 0 ? offset : 0;
    const limitSql = hasLimit ? 'LIMIT ? OFFSET ?' : '';
    if (hasLimit) {
      params.push(limit, safeOffset);
    }

    const sql = `
      SELECT r.*, t.name AS template_name
      FROM ngx_mod_recipes r
      LEFT JOIN ngx_mod_recipe_templates t ON t.id = r.template_id AND t.project_id = r.project_id
      WHERE ${clauses.join(' AND ')}
      ORDER BY r.updated_at DESC, r.name ASC, r.version DESC
      ${limitSql}
    `;

    const rows = db.prepare(sql).all(...params);
    if (rows.length === 0) return [];

    const ids = rows.map((r) => String(r.id));
    const valuesByRecipe = fetchValuesMapForRecipes(ids);

    return rows.map((row) => mapRecipeRow(row, valuesByRecipe.get(String(row.id)) || []));
  }

  function getRecipe(projectId, recipeId) {
    const row = getRecipeStmt.get(String(recipeId), String(projectId));
    if (!row) return null;
    const values = listValuesByRecipeStmt.all(String(row.id)).map(mapRecipeValueRow);
    return mapRecipeRow(row, values);
  }

  function getRecipesByIds(projectId, recipeIds) {
    const pid = String(projectId);
    const unique = [...new Set((recipeIds || []).filter(Boolean).map(String))];
    const result = new Map();
    if (unique.length === 0) return result;

    const allRows = [];
    const chunkSize = 400;
    for (let start = 0; start < unique.length; start += chunkSize) {
      const slice = unique.slice(start, start + chunkSize);
      const placeholders = slice.map(() => '?').join(', ');
      const rows = db
        .prepare(`
          SELECT r.*, t.name AS template_name
          FROM ngx_mod_recipes r
          LEFT JOIN ngx_mod_recipe_templates t ON t.id = r.template_id AND t.project_id = r.project_id
          WHERE r.project_id = ? AND r.id IN (${placeholders})
        `)
        .all(pid, ...slice);
      for (let i = 0; i < rows.length; i++) {
        allRows.push(rows[i]);
      }
    }

    if (allRows.length === 0) return result;
    const valuesByRecipe = fetchValuesMapForRecipes(allRows.map((r) => String(r.id)));
    for (let i = 0; i < allRows.length; i++) {
      const mapped = mapRecipeRow(allRows[i], valuesByRecipe.get(String(allRows[i].id)) || []);
      result.set(mapped.id, mapped);
    }
    return result;
  }

  function getNextRecipeVersion(projectId, templateId, name) {
    const row = nextRecipeVersionStmt.get(String(projectId), String(templateId), String(name));
    return Number(row?.next_version || 1);
  }

  function createRecipe(record) {
    return runInTx(() => {
      const version =
        record.autoVersion === true || record.version === undefined || record.version === null
          ? Number(nextRecipeVersionStmt.get(record.projectId, record.templateId, record.name)?.next_version || 1)
          : Number(record.version);

      insertRecipeStmt.run(
        record.id,
        record.projectId,
        record.templateId,
        record.name,
        record.code || '',
        version,
        record.status || 'DRAFT',
        record.description || '',
        record.notes || '',
        record.parentRecipeId || null,
        record.createdBy || '',
        record.updatedBy || '',
        record.approvedBy || null,
        record.approvedAt || null,
        record.createdAt,
        record.updatedAt
      );

      for (let i = 0; i < record.values.length; i++) {
        const v = record.values[i];
        insertRecipeValueStmt.run(
          v.id || randomUUID(),
          record.id,
          v.paramKey,
          v.tagName,
          JSON.stringify(v.value)
        );
      }

      return getRecipe(record.projectId, record.id);
    });
  }

  function createRecipeWithExecution(recipeInput, executionInput, steps = []) {
    return runInTx(() => {
      const version =
        recipeInput.autoVersion === true || recipeInput.version === undefined || recipeInput.version === null
          ? Number(
              nextRecipeVersionStmt.get(recipeInput.projectId, recipeInput.templateId, recipeInput.name)?.next_version || 1
            )
          : Number(recipeInput.version);

      insertRecipeStmt.run(
        recipeInput.id,
        recipeInput.projectId,
        recipeInput.templateId,
        recipeInput.name,
        recipeInput.code || '',
        version,
        recipeInput.status || 'DRAFT',
        recipeInput.description || '',
        recipeInput.notes || '',
        recipeInput.parentRecipeId || null,
        recipeInput.createdBy || '',
        recipeInput.updatedBy || '',
        recipeInput.approvedBy || null,
        recipeInput.approvedAt || null,
        recipeInput.createdAt,
        recipeInput.updatedAt
      );

      for (let i = 0; i < recipeInput.values.length; i++) {
        const v = recipeInput.values[i];
        insertRecipeValueStmt.run(
          v.id || randomUUID(),
          recipeInput.id,
          v.paramKey,
          v.tagName,
          JSON.stringify(v.value)
        );
      }

      insertExecutionStmt.run(
        executionInput.id,
        executionInput.projectId,
        executionInput.templateId,
        executionInput.templateName,
        recipeInput.id,
        recipeInput.name,
        version,
        executionInput.direction || 'UPLOAD',
        executionInput.batchCode || '',
        executionInput.status,
        executionInput.actor,
        executionInput.role || '',
        Number(executionInput.totalSteps ?? steps.length),
        Number(executionInput.verifiedSteps ?? 0),
        Number(executionInput.failedSteps ?? 0),
        executionInput.blockedReason || '',
        toJsonOrNull(executionInput.interlockSnapshot),
        executionInput.startedAt,
        executionInput.finishedAt,
        Number(executionInput.durationMs ?? 0)
      );

      for (let i = 0; i < steps.length; i++) {
        const s = steps[i];
        insertExecutionStepStmt.run(
          s.id || randomUUID(),
          executionInput.id,
          Number(s.stepOrder ?? i),
          s.paramKey,
          s.tagName,
          toJsonOrNull(s.targetValue),
          toJsonOrNull(s.previousValue),
          toJsonOrNull(s.writtenValue),
          toJsonOrNull(s.readbackValue),
          s.tolerance !== undefined && s.tolerance !== null ? Number(s.tolerance) : null,
          s.status,
          s.errorMessage || '',
          s.executedAt
        );
      }

      return {
        recipe: getRecipe(recipeInput.projectId, recipeInput.id),
        execution: getExecution(executionInput.projectId, executionInput.id),
      };
    });
  }

  function updateRecipe(projectId, recipeId, record) {
    return runInTx(() => {
      const res = updateRecipeStmt.run(
        record.name,
        record.code || '',
        record.description || '',
        record.notes || '',
        record.updatedBy || '',
        record.updatedAt,
        String(recipeId),
        String(projectId)
      );

      if (Number(res?.changes || 0) === 0) {
        return null;
      }

      deleteRecipeValuesStmt.run(String(recipeId));

      for (let i = 0; i < record.values.length; i++) {
        const v = record.values[i];
        insertRecipeValueStmt.run(
          v.id || randomUUID(),
          String(recipeId),
          v.paramKey,
          v.tagName,
          JSON.stringify(v.value)
        );
      }

      return getRecipe(projectId, recipeId);
    });
  }

  function updateRecipeStatus(projectId, recipeId, { status, approvedBy, approvedAt, updatedBy, updatedAt }) {
    const res = updateRecipeStatusStmt.run(
      status,
      approvedBy !== undefined ? approvedBy : null,
      approvedAt !== undefined ? approvedAt : null,
      updatedBy || '',
      updatedAt,
      String(recipeId),
      String(projectId)
    );
    if (Number(res?.changes || 0) === 0) return null;
    return getRecipe(projectId, recipeId);
  }

  function deleteRecipe(projectId, recipeId) {
    return runInTx(() => {
      clearActiveRecipeIfMatchesStmt.run(String(projectId), String(recipeId));
      const res = deleteRecipeStmt.run(String(recipeId), String(projectId));
      return Number(res?.changes || 0) > 0;
    });
  }

  // --- Execution & audit operations ---

  function recordExecution(execution, steps = [], { markActive = false } = {}) {
    return runInTx(() => {
      insertExecutionStmt.run(
        execution.id,
        execution.projectId,
        execution.templateId,
        execution.templateName,
        execution.recipeId,
        execution.recipeName,
        Number(execution.recipeVersion ?? 1),
        execution.direction || 'DOWNLOAD',
        execution.batchCode || '',
        execution.status,
        execution.actor,
        execution.role || '',
        Number(execution.totalSteps ?? steps.length),
        Number(execution.verifiedSteps ?? 0),
        Number(execution.failedSteps ?? 0),
        execution.blockedReason || '',
        toJsonOrNull(execution.interlockSnapshot),
        execution.startedAt,
        execution.finishedAt,
        Number(execution.durationMs ?? 0)
      );

      for (let i = 0; i < steps.length; i++) {
        const s = steps[i];
        insertExecutionStepStmt.run(
          s.id || randomUUID(),
          execution.id,
          Number(s.stepOrder ?? i),
          s.paramKey,
          s.tagName,
          toJsonOrNull(s.targetValue),
          toJsonOrNull(s.previousValue),
          toJsonOrNull(s.writtenValue),
          toJsonOrNull(s.readbackValue),
          s.tolerance !== undefined && s.tolerance !== null ? Number(s.tolerance) : null,
          s.status,
          s.errorMessage || '',
          s.executedAt
        );
      }

      if (markActive) {
        setActiveRecipeStmt.run(
          execution.recipeId,
          execution.id,
          execution.finishedAt,
          execution.actor,
          execution.finishedAt,
          execution.templateId,
          execution.projectId
        );
      }

      return getExecution(execution.projectId, execution.id);
    });
  }

  function buildExecutionWhere({ projectId, templateId = '', recipeId = '', status = '', direction = '' }) {
    const clauses = ['project_id = ?'];
    const params = [String(projectId)];

    if (templateId) {
      clauses.push('template_id = ?');
      params.push(String(templateId));
    }
    if (recipeId) {
      clauses.push('recipe_id = ?');
      params.push(String(recipeId));
    }
    if (status) {
      clauses.push('status = ?');
      params.push(String(status).toUpperCase());
    }
    if (direction) {
      clauses.push('direction = ?');
      params.push(String(direction).toUpperCase());
    }

    return { whereSql: clauses.join(' AND '), params };
  }

  function queryExecutions({
    projectId,
    templateId = '',
    recipeId = '',
    status = '',
    direction = '',
    page = 1,
    limit = 50,
    offset = 0,
  }) {
    const { whereSql, params } = buildExecutionWhere({ projectId, templateId, recipeId, status, direction });

    const totalRow = db
      .prepare(`SELECT COUNT(*) AS cnt FROM ngx_mod_recipe_executions WHERE ${whereSql}`)
      .get(...params);
    const total = Number(totalRow?.cnt || 0);

    const rows = db
      .prepare(`
        SELECT *
        FROM ngx_mod_recipe_executions
        WHERE ${whereSql}
        ORDER BY started_at DESC, id DESC
        LIMIT ? OFFSET ?
      `)
      .all(...params, Number(limit), Number(offset));

    return {
      items: rows.map((r) => mapExecutionRow(r)),
      total,
      page: Number(page),
      limit: Number(limit),
    };
  }

  function listExecutionsForExport({
    projectId,
    templateId = '',
    recipeId = '',
    status = '',
    direction = '',
    limit = 5000,
  }) {
    const { whereSql, params } = buildExecutionWhere({ projectId, templateId, recipeId, status, direction });
    const totalRow = db
      .prepare(`SELECT COUNT(*) AS cnt FROM ngx_mod_recipe_executions WHERE ${whereSql}`)
      .get(...params);
    const total = Number(totalRow?.cnt || 0);

    const rows = db
      .prepare(`
        SELECT *
        FROM ngx_mod_recipe_executions
        WHERE ${whereSql}
        ORDER BY started_at DESC, id DESC
        LIMIT ?
      `)
      .all(...params, Number(limit));

    const items = rows.map((r) => mapExecutionRow(r));
    return {
      items,
      total,
      truncated: total > items.length,
    };
  }

  function getExecution(projectId, executionId) {
    const row = getExecutionStmt.get(String(executionId), String(projectId));
    if (!row) return null;
    const steps = listStepsByExecutionStmt.all(String(row.id)).map(mapExecutionStepRow);
    return mapExecutionRow(row, steps);
  }

  function getSummaryCounts(projectId) {
    const pid = String(projectId);
    const tplRow = countTemplatesStmt.get(pid);
    const recipeStatusRows = countRecipesByStatusStmt.all(pid).map((row) => ({
      status: String(row.status || ''),
      count: Number(row.cnt || 0),
    }));
    const executionStatusRows = countExecutionsByStatusStmt.all(pid).map((row) => ({
      status: String(row.status || ''),
      count: Number(row.cnt || 0),
    }));

    return {
      templateCount: Number(tplRow?.cnt || 0),
      recipeStatusRows,
      executionStatusRows,
    };
  }

  return {
    initSchema,
    listTemplates,
    countApprovedRecipesForTemplate,
    getTemplate,
    getTemplateByName,
    createTemplate,
    updateTemplate,
    deleteTemplate,
    setActiveRecipe,
    listRecipes,
    getRecipe,
    getRecipesByIds,
    getNextRecipeVersion,
    createRecipe,
    createRecipeWithExecution,
    updateRecipe,
    updateRecipeStatus,
    deleteRecipe,
    recordExecution,
    queryExecutions,
    listExecutionsForExport,
    getExecution,
    getSummaryCounts,
  };
}
