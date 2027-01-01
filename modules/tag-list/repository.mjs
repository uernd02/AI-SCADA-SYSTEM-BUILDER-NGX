// SQLite persistence repository for the Tag List engineering annotations module.
// Strictly uses runtimeDb (node:sqlite) with parameterized queries and indexed lookups.

const SCHEMA_DDL = `
CREATE TABLE IF NOT EXISTS ngx_mod_tag_notes (
  project_id TEXT NOT NULL,
  tag_name TEXT NOT NULL,
  group_label TEXT,
  description TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project_id, tag_name)
);

CREATE INDEX IF NOT EXISTS idx_ngx_mod_tag_notes_project
  ON ngx_mod_tag_notes (project_id);
`;

function mapRow(row) {
  if (!row) return null;
  return {
    projectId: String(row.project_id),
    tagName: String(row.tag_name),
    groupLabel: row.group_label ? String(row.group_label) : '',
    description: row.description ? String(row.description) : '',
    updatedAt: String(row.updated_at),
  };
}

/**
 * Create the SQLite repository for tag engineering annotations.
 *
 * @param {{ db: import('node:sqlite').DatabaseSync, exec: (sql: string) => void }} runtimeDb
 */
export function createTagListRepository(runtimeDb) {
  if (!runtimeDb || !runtimeDb.db) {
    throw new Error('createTagListRepository requires a valid runtimeDb instance.');
  }

  runtimeDb.exec(SCHEMA_DDL);
  const { db } = runtimeDb;

  const listByProjectStmt = db.prepare(`
    SELECT project_id, tag_name, group_label, description, updated_at
    FROM ngx_mod_tag_notes
    WHERE project_id = ?
    ORDER BY tag_name ASC
  `);

  const getOneStmt = db.prepare(`
    SELECT project_id, tag_name, group_label, description, updated_at
    FROM ngx_mod_tag_notes
    WHERE project_id = ? AND tag_name = ?
  `);

  const upsertStmt = db.prepare(`
    INSERT INTO ngx_mod_tag_notes (
      project_id, tag_name, group_label, description, updated_at
    ) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(project_id, tag_name) DO UPDATE SET
      group_label = excluded.group_label,
      description = excluded.description,
      updated_at = excluded.updated_at
  `);

  const deleteStmt = db.prepare(`
    DELETE FROM ngx_mod_tag_notes
    WHERE project_id = ? AND tag_name = ?
  `);

  /**
   * Fetch all engineering annotations for a project as a Map keyed by exact tag_name.
   * Single indexed query — scales smoothly to 50,000+ tags without N+1 queries.
   *
   * @param {string} projectId
   * @returns {Map<string, { projectId: string, tagName: string, groupLabel: string, description: string, updatedAt: string }>}
   */
  function listNotesByProject(projectId) {
    const pid = String(projectId || '').trim();
    const map = new Map();
    if (!pid) return map;
    const rows = listByProjectStmt.all(pid);
    for (let i = 0; i < rows.length; i++) {
      const mapped = mapRow(rows[i]);
      map.set(mapped.tagName, mapped);
    }
    return map;
  }

  /**
   * Get a single tag's engineering note.
   *
   * @param {string} projectId
   * @param {string} tagName
   */
  function getNote(projectId, tagName) {
    const row = getOneStmt.get(String(projectId), String(tagName));
    return mapRow(row);
  }

  /**
   * Upsert or clear (if both fields empty) a tag's engineering note.
   *
   * @param {{ projectId: string, tagName: string, groupLabel: string, description: string, updatedAt?: string }} params
   */
  function upsertNote({ projectId, tagName, groupLabel, description, updatedAt }) {
    const pid = String(projectId).trim();
    const tag = String(tagName).trim();
    const group = String(groupLabel || '').trim();
    const desc = String(description || '').trim();
    const ts = updatedAt || new Date().toISOString();

    if (!group && !desc) {
      deleteStmt.run(pid, tag);
      return {
        projectId: pid,
        tagName: tag,
        groupLabel: '',
        description: '',
        updatedAt: ts,
      };
    }

    upsertStmt.run(pid, tag, group || null, desc || null, ts);
    return getNote(pid, tag);
  }

  /**
   * Delete a tag's engineering note.
   *
   * @param {string} projectId
   * @param {string} tagName
   */
  function deleteNote(projectId, tagName) {
    const res = deleteStmt.run(String(projectId), String(tagName));
    return Number(res?.changes || 0) > 0;
  }

  return {
    listNotesByProject,
    getNote,
    upsertNote,
    deleteNote,
  };
}
