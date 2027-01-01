// Pure persistence repository backed by Node's built-in node:sqlite (DatabaseSync).
// Owns SQL schema, WAL configuration, and parameterized queries ONLY — zero RBAC or business rules.

import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const DISPLAY_PROFILE_DB_FILE = 'ngx-display-profiles.sqlite';

const CREATE_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS project_display_profiles (
    project_id TEXT PRIMARY KEY,
    preset_id TEXT NOT NULL,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    aspect_ratio TEXT NOT NULL,
    fit_mode TEXT NOT NULL,
    input_profile TEXT NOT NULL,
    min_readable_font_px INTEGER NOT NULL,
    auto_collapse_sidebar_below_px INTEGER NOT NULL,
    show_safe_frame INTEGER NOT NULL,
    updated_by TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )
`;

function mapRow(row) {
  if (!row) return null;
  return {
    projectId: row.project_id,
    presetId: row.preset_id,
    width: Number(row.width),
    height: Number(row.height),
    aspectRatio: row.aspect_ratio,
    fitMode: row.fit_mode,
    inputProfile: row.input_profile,
    minReadableFontPx: Number(row.min_readable_font_px),
    autoCollapseSidebarBelowPx: Number(row.auto_collapse_sidebar_below_px),
    showSafeFrame: row.show_safe_frame === 1,
    updatedBy: row.updated_by,
    updatedAt: row.updated_at,
  };
}

/**
 * Create a SQLite-backed repository storing per-project HMI display profiles.
 * Accepts either a directory path (writes ngx-display-profiles.sqlite) or ':memory:' for isolated tests.
 */
export function createDisplayProfileRepository({ dataDir, dbPath } = {}) {
  let resolvedPath = dbPath;
  if (!resolvedPath) {
    if (dataDir === ':memory:') {
      resolvedPath = ':memory:';
    } else {
      const baseDir = dataDir ? path.resolve(dataDir) : process.cwd();
      mkdirSync(baseDir, { recursive: true });
      resolvedPath = path.join(baseDir, DISPLAY_PROFILE_DB_FILE);
    }
  } else if (resolvedPath !== ':memory:') {
    mkdirSync(path.dirname(path.resolve(resolvedPath)), { recursive: true });
  }

  const db = new DatabaseSync(resolvedPath);

  // Enable WAL for reliable concurrent reads during SCADA runtime authoring.
  if (resolvedPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(CREATE_TABLE_SQL);

  const selectStmt = db.prepare(`
    SELECT
      project_id,
      preset_id,
      width,
      height,
      aspect_ratio,
      fit_mode,
      input_profile,
      min_readable_font_px,
      auto_collapse_sidebar_below_px,
      show_safe_frame,
      updated_by,
      updated_at
    FROM project_display_profiles
    WHERE project_id = ?
  `);

  const upsertStmt = db.prepare(`
    INSERT INTO project_display_profiles (
      project_id,
      preset_id,
      width,
      height,
      aspect_ratio,
      fit_mode,
      input_profile,
      min_readable_font_px,
      auto_collapse_sidebar_below_px,
      show_safe_frame,
      updated_by,
      updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(project_id) DO UPDATE SET
      preset_id = excluded.preset_id,
      width = excluded.width,
      height = excluded.height,
      aspect_ratio = excluded.aspect_ratio,
      fit_mode = excluded.fit_mode,
      input_profile = excluded.input_profile,
      min_readable_font_px = excluded.min_readable_font_px,
      auto_collapse_sidebar_below_px = excluded.auto_collapse_sidebar_below_px,
      show_safe_frame = excluded.show_safe_frame,
      updated_by = excluded.updated_by,
      updated_at = excluded.updated_at
  `);

  const deleteStmt = db.prepare(`
    DELETE FROM project_display_profiles
    WHERE project_id = ?
  `);

  return {
    dbPath: resolvedPath,

    /** Fetch persisted display profile record for a project, or null when unconfigured. */
    getProfile(projectId) {
      const row = selectStmt.get(String(projectId));
      return mapRow(row);
    },

    /** Insert or update a validated display profile atomically using bound parameters. */
    upsertProfile(projectId, profile, actor = 'system') {
      const now = new Date().toISOString();
      const safeActor = String(actor || 'system').trim().slice(0, 128) || 'system';
      upsertStmt.run(
        String(projectId),
        String(profile.presetId),
        Number(profile.width),
        Number(profile.height),
        String(profile.aspectRatio),
        String(profile.fitMode),
        String(profile.inputProfile),
        Number(profile.minReadableFontPx),
        Number(profile.autoCollapseSidebarBelowPx),
        profile.showSafeFrame ? 1 : 0,
        safeActor,
        now
      );
      return mapRow(selectStmt.get(String(projectId)));
    },

    /** Remove a project's custom profile so it reverts to DEFAULT_DISPLAY_PROFILE. */
    deleteProfile(projectId) {
      const result = deleteStmt.run(String(projectId));
      return Number(result?.changes || 0) > 0;
    },

    /** Release the SQLite file handle cleanly on server shutdown. */
    close() {
      db.close();
    },
  };
}
