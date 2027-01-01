// SQLite repository for Real-Time Overview operator pinned watch tags.
// Strictly uses runtimeDb (node:sqlite) with parameterized queries and indexes.

const OVERVIEW_SCHEMA_DDL = `
CREATE TABLE IF NOT EXISTS ngx_mod_overview_pins (
  project_id TEXT NOT NULL,
  tag_name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, tag_name)
);

CREATE INDEX IF NOT EXISTS idx_ngx_mod_overview_pins_project
  ON ngx_mod_overview_pins (project_id, created_at DESC);
`;

/**
 * Create the Real-Time Overview SQLite repository.
 *
 * @param {any} runtimeDb
 */
export function createOverviewRepository(runtimeDb) {
  if (!runtimeDb || !runtimeDb.db) {
    throw new Error('createOverviewRepository requires an initialized runtimeDb.');
  }

  runtimeDb.exec(OVERVIEW_SCHEMA_DDL);
  const { db } = runtimeDb;

  const listPinsStmt = db.prepare(`
    SELECT tag_name, created_at
    FROM ngx_mod_overview_pins
    WHERE project_id = ?
    ORDER BY created_at DESC, tag_name ASC
  `);

  const countPinsStmt = db.prepare(`
    SELECT COUNT(*) AS cnt
    FROM ngx_mod_overview_pins
    WHERE project_id = ?
  `);

  const upsertPinStmt = db.prepare(`
    INSERT INTO ngx_mod_overview_pins (project_id, tag_name, created_at)
    VALUES (?, ?, ?)
    ON CONFLICT(project_id, tag_name) DO UPDATE SET
      created_at = excluded.created_at
  `);

  const deletePinStmt = db.prepare(`
    DELETE FROM ngx_mod_overview_pins
    WHERE project_id = ? AND tag_name = ?
  `);

  /**
   * List all pinned watch tag names for a project.
   *
   * @param {string} projectId
   * @returns {string[]}
   */
  function listPinnedTags(projectId) {
    const pid = String(projectId || '').trim();
    if (!pid) return [];
    const rows = listPinsStmt.all(pid);
    return rows.map((r) => String(r.tag_name));
  }

  /**
   * Return a Set of pinned watch tag names for fast O(1) lookup.
   *
   * @param {string} projectId
   * @returns {Set<string>}
   */
  function getPinnedSet(projectId) {
    return new Set(listPinnedTags(projectId));
  }

  /**
   * Count pinned tags for a project.
   *
   * @param {string} projectId
   * @returns {number}
   */
  function countPinnedTags(projectId) {
    const pid = String(projectId || '').trim();
    if (!pid) return 0;
    const row = countPinsStmt.get(pid);
    return Number(row?.cnt || 0);
  }

  /**
   * Pin or unpin a tag for a project.
   *
   * @param {string} projectId
   * @param {string} tagName
   * @param {boolean} pinned
   */
  function setTagPinned(projectId, tagName, pinned) {
    const pid = String(projectId || '').trim();
    const tag = String(tagName || '').trim();
    if (!pid || !tag) {
      throw Object.assign(new Error('projectId and tagName are required.'), { status: 400 });
    }
    if (pinned) {
      upsertPinStmt.run(pid, tag, new Date().toISOString());
    } else {
      deletePinStmt.run(pid, tag);
    }
    return {
      projectId: pid,
      tagName: tag,
      pinned: Boolean(pinned),
      pinnedCount: countPinnedTags(pid),
    };
  }

  return {
    listPinnedTags,
    getPinnedSet,
    countPinnedTags,
    setTagPinned,
  };
}
