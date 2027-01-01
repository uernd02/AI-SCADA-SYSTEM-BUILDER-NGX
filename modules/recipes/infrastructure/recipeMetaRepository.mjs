// SQLite persistence repository for WinCC-style Recipe No. & Data Record No. metadata.
// Strictly additive table; zero alteration to existing recipe tables.

import { PORT_CONTRACTS, assertPortContract } from '../ports/recipePorts.mjs';

const RECIPE_NUMBERS_DDL = `
CREATE TABLE IF NOT EXISTS ngx_mod_recipe_numbers (
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  scope_id TEXT NOT NULL,
  number_val INTEGER NOT NULL,
  display_name TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (entity_type, entity_id),
  UNIQUE (project_id, entity_type, scope_id, number_val)
);

CREATE INDEX IF NOT EXISTS idx_ngx_mod_recipe_numbers_scope
  ON ngx_mod_recipe_numbers (project_id, entity_type, scope_id, number_val ASC);
`;

function mapRow(row) {
  if (!row) return null;
  return {
    entityType: String(row.entity_type),
    entityId: String(row.entity_id),
    projectId: String(row.project_id),
    scopeId: String(row.scope_id),
    numberVal: Number(row.number_val),
    displayName: row.display_name ? String(row.display_name) : '',
    updatedAt: String(row.updated_at),
  };
}

/**
 * Create the additive SQLite repository for numeric Recipe / Data Record identifiers.
 *
 * @param {{ db: import('node:sqlite').DatabaseSync, exec: (sql: string) => void }} runtimeDb
 */
export function createRecipeMetaRepository(runtimeDb) {
  if (!runtimeDb || !runtimeDb.db || typeof runtimeDb.exec !== 'function') {
    throw new Error('createRecipeMetaRepository requires a valid runtimeDb instance.');
  }

  runtimeDb.exec(RECIPE_NUMBERS_DDL);
  const { db } = runtimeDb;

  const listScopeStmt = db.prepare(`
    SELECT * FROM ngx_mod_recipe_numbers
    WHERE project_id = ? AND entity_type = ? AND scope_id = ?
    ORDER BY number_val ASC
  `);

  const getEntityStmt = db.prepare(`
    SELECT * FROM ngx_mod_recipe_numbers
    WHERE entity_type = ? AND entity_id = ?
  `);

  const maxScopeStmt = db.prepare(`
    SELECT COALESCE(MAX(number_val), 0) AS max_num
    FROM ngx_mod_recipe_numbers
    WHERE project_id = ? AND entity_type = ? AND scope_id = ?
  `);

  const findNumberStmt = db.prepare(`
    SELECT entity_id FROM ngx_mod_recipe_numbers
    WHERE project_id = ? AND entity_type = ? AND scope_id = ? AND number_val = ?
  `);

  const insertStmt = db.prepare(`
    INSERT INTO ngx_mod_recipe_numbers (
      entity_type, entity_id, project_id, scope_id, number_val, display_name, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  const updateStmt = db.prepare(`
    UPDATE ngx_mod_recipe_numbers
    SET number_val = ?,
        display_name = ?,
        updated_at = ?
    WHERE entity_type = ? AND entity_id = ? AND project_id = ?
  `);

  const deleteStmt = db.prepare(`
    DELETE FROM ngx_mod_recipe_numbers
    WHERE entity_type = ? AND entity_id = ?
  `);

  function getNumbersForScope(projectId, entityType, scopeId) {
    return listScopeStmt.all(String(projectId), String(entityType), String(scopeId)).map(mapRow);
  }

  function ensureNumber(projectId, entityType, scopeId, entityId, preferredNumber = null, displayName = '') {
    const pid = String(projectId);
    const eType = String(entityType);
    const sId = String(scopeId);
    const eId = String(entityId);

    const existing = getEntityStmt.get(eType, eId);
    if (existing) {
      return mapRow(existing);
    }

    let nextNum;
    if (Number.isSafeInteger(Number(preferredNumber)) && Number(preferredNumber) >= 1) {
      const target = Number(preferredNumber);
      const conflict = findNumberStmt.get(pid, eType, sId, target);
      if (conflict && String(conflict.entity_id) !== eId) {
        const err = new Error(`Number ${target} is already assigned in this ${eType} scope.`);
        err.code = 'NUMBER_CONFLICT';
        throw err;
      }
      nextNum = target;
    } else {
      const maxRow = maxScopeStmt.get(pid, eType, sId);
      nextNum = Number(maxRow?.max_num || 0) + 1;
    }

    insertStmt.run(eType, eId, pid, sId, nextNum, String(displayName || ''), new Date().toISOString());
    return mapRow(getEntityStmt.get(eType, eId));
  }

  function setNumber(projectId, entityType, scopeId, entityId, numberVal, displayName = '') {
    const pid = String(projectId);
    const eType = String(entityType);
    const sId = String(scopeId);
    const eId = String(entityId);
    const num = Number(numberVal);

    const conflict = findNumberStmt.get(pid, eType, sId, num);
    if (conflict && String(conflict.entity_id) !== eId) {
      const err = new Error(`Number ${num} is already assigned in this ${eType} scope.`);
      err.code = 'NUMBER_CONFLICT';
      throw err;
    }

    const existing = getEntityStmt.get(eType, eId);
    const nowIso = new Date().toISOString();
    if (!existing) {
      insertStmt.run(eType, eId, pid, sId, num, String(displayName || ''), nowIso);
    } else {
      updateStmt.run(
        num,
        displayName !== undefined ? String(displayName || '') : String(existing.display_name || ''),
        nowIso,
        eType,
        eId,
        pid
      );
    }
    return mapRow(getEntityStmt.get(eType, eId));
  }

  function removeEntity(entityType, entityId) {
    const res = deleteStmt.run(String(entityType), String(entityId));
    return Number(res?.changes || 0) > 0;
  }

  return assertPortContract(
    'recipeMetaRepo',
    { getNumbersForScope, ensureNumber, setNumber, removeEntity },
    PORT_CONTRACTS.recipeMetaRepo
  );
}
