// SQLite persistence adapter for WinCC-style PLC Handshake / Coordination configs.
// Strictly Persistence ONLY: runtimeDb (node:sqlite), parameterized statements.
// ZERO HTTP or business logic.

import { PORT_CONTRACTS, assertPortContract } from '../ports/recipePorts.mjs';

const HANDSHAKE_SCHEMA_DDL = `
CREATE TABLE IF NOT EXISTS ngx_mod_recipe_handshake_configs (
  template_id TEXT PRIMARY KEY REFERENCES ngx_mod_recipe_templates(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0,
  config_json TEXT NOT NULL,
  updated_by TEXT,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ngx_mod_recipe_handshake_proj
  ON ngx_mod_recipe_handshake_configs (project_id);
`;

function safeJsonParse(raw, fallback = null) {
  if (raw === null || raw === undefined || raw === '') return fallback;
  try {
    return JSON.parse(String(raw));
  } catch {
    return fallback;
  }
}

/**
 * Create the SQLite repository adapter for template PLC handshake configurations.
 *
 * @param {{ db: import('node:sqlite').DatabaseSync, exec: (sql: string) => void }} runtimeDb
 */
export function createHandshakeRepository(runtimeDb) {
  if (!runtimeDb || !runtimeDb.db || typeof runtimeDb.exec !== 'function') {
    throw new Error('createHandshakeRepository requires a valid runtimeDb instance.');
  }

  runtimeDb.exec(HANDSHAKE_SCHEMA_DDL);
  const { db } = runtimeDb;

  const selectStmt = db.prepare(`
    SELECT template_id, project_id, enabled, config_json, updated_by, updated_at
    FROM ngx_mod_recipe_handshake_configs
    WHERE project_id = ? AND template_id = ?
  `);

  const upsertStmt = db.prepare(`
    INSERT INTO ngx_mod_recipe_handshake_configs (
      template_id, project_id, enabled, config_json, updated_by, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(template_id) DO UPDATE SET
      project_id = excluded.project_id,
      enabled = excluded.enabled,
      config_json = excluded.config_json,
      updated_by = excluded.updated_by,
      updated_at = excluded.updated_at
  `);

  function getConfig(projectId, templateId) {
    const row = selectStmt.get(String(projectId), String(templateId));
    if (!row) return null;
    const parsed = safeJsonParse(row.config_json, null);
    return {
      templateId: String(row.template_id),
      projectId: String(row.project_id),
      enabled: Number(row.enabled) === 1,
      config: parsed && typeof parsed === 'object' ? parsed : {},
      updatedBy: row.updated_by ? String(row.updated_by) : '',
      updatedAt: String(row.updated_at),
    };
  }

  function upsertConfig(projectId, templateId, { enabled, config, updatedBy = '', updatedAt = '' }) {
    const pid = String(projectId);
    const tid = String(templateId);
    const ts = updatedAt || new Date().toISOString();
    const json = JSON.stringify(config || {});
    upsertStmt.run(tid, pid, enabled ? 1 : 0, json, String(updatedBy || ''), ts);
    return getConfig(pid, tid);
  }

  return assertPortContract(
    'handshakeRepo',
    { getConfig, upsertConfig },
    PORT_CONTRACTS.handshakeRepo
  );
}
