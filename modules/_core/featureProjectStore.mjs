// Repository/service for project modular feature configurations, revision history,
// builder project metadata sync, and runnable ZIP build archival.
// Decoupled from server/ai-projects via dependency-injected callbacks.

import { MODULE_CATALOG, normalizeFeatureConfig } from './moduleContracts.mjs';

function parseJsonSafe(raw, fallback = null) {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function summarizeEnabledModules(config) {
  return MODULE_CATALOG
    .filter((m) => config?.modules?.[m.id] === true)
    .map((m) => m.id);
}

/**
 * Create the Feature Project Store backed by runtimeDb.
 *
 * @param {{
 *   runtimeDb: { db: any, runInTx: <T>(fn: () => T) => T },
 *   syncProjectState?: ((projectId: string, patch: Record<string, any>) => any) | null,
 *   archiveBuild?: ((projectId: string, payload: { filename: string, stateJson: any, zipBuffer: Buffer }) => any) | null,
 *   getBuildZip?: ((projectId: string, buildId: string | number) => any) | null,
 *   listProjectBuilds?: ((projectId: string) => any[]) | null,
 *   onAudit?: ((action: string, detail: string) => void) | null,
 *   tagBus?: { emitEvent?: (projectId: string, event: Record<string, any>) => any } | null,
 * }} options
 */
export function createFeatureProjectStore({
  runtimeDb,
  syncProjectState = null,
  archiveBuild = null,
  getBuildZip = null,
  listProjectBuilds = null,
  onAudit = null,
  tagBus = null,
} = {}) {
  if (!runtimeDb || !runtimeDb.db) {
    throw new Error('createFeatureProjectStore requires an initialized runtimeDb.');
  }

  const { db, runInTx } = runtimeDb;

  const selectConfigStmt = db.prepare(`
    SELECT project_id, config_revision, config_json, updated_at
    FROM ngx_feature_configs
    WHERE project_id = ?
  `);

  const upsertConfigStmt = db.prepare(`
    INSERT INTO ngx_feature_configs (project_id, config_revision, config_json, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(project_id) DO UPDATE SET
      config_revision = excluded.config_revision,
      config_json = excluded.config_json,
      updated_at = excluded.updated_at
  `);

  const insertHistoryStmt = db.prepare(`
    INSERT INTO ngx_feature_config_history (project_id, config_revision, config_json, note, created_at)
    VALUES (?, ?, ?, ?, ?)
  `);

  const listHistoryAllStmt = db.prepare(`
    SELECT id, project_id, config_revision, config_json, note, created_at
    FROM ngx_feature_config_history
    WHERE project_id = ?
    ORDER BY config_revision DESC, id DESC
  `);

  const listHistoryLimitedStmt = db.prepare(`
    SELECT id, project_id, config_revision, config_json, note, created_at
    FROM ngx_feature_config_history
    WHERE project_id = ?
    ORDER BY config_revision DESC, id DESC
    LIMIT ?
  `);

  /**
   * Read the current modular feature configuration for a project.
   *
   * @param {string} projectId
   */
  function getProjectFeatureConfig(projectId) {
    const pid = String(projectId || '').trim();
    if (!pid) {
      throw Object.assign(new Error('projectId is required.'), { status: 400 });
    }
    const row = selectConfigStmt.get(pid);
    if (!row) {
      return {
        projectId: pid,
        configured: false,
        configRevision: 0,
        config: normalizeFeatureConfig(null),
        updatedAt: null,
      };
    }

    const parsed = parseJsonSafe(row.config_json, null);
    return {
      projectId: row.project_id,
      configured: true,
      configRevision: Number(row.config_revision),
      config: normalizeFeatureConfig(parsed),
      updatedAt: row.updated_at,
    };
  }

  /**
   * Atomically save a project's modular feature configuration while preserving project_id
   * and incrementing config_revision (never resets history).
   *
   * @param {string} projectId
   * @param {Record<string, any>} rawConfig
   * @param {{ note?: string, actor?: string }} [options]
   */
  function saveProjectFeatureConfig(projectId, rawConfig, { note = '', actor = 'system' } = {}) {
    const pid = String(projectId || '').trim();
    if (!pid) {
      throw Object.assign(new Error('projectId is required.'), { status: 400 });
    }

    const normalized = normalizeFeatureConfig(rawConfig);
    const configJson = JSON.stringify(normalized);
    const cleanNote = typeof note === 'string' ? note.trim().slice(0, 500) : '';
    const updatedAt = new Date().toISOString();

    const saved = runInTx(() => {
      const existing = selectConfigStmt.get(pid);
      const nextRevision = existing ? Number(existing.config_revision) + 1 : 1;

      upsertConfigStmt.run(pid, nextRevision, configJson, updatedAt);
      insertHistoryStmt.run(pid, nextRevision, configJson, cleanNote || null, updatedAt);

      return {
        projectId: pid,
        configured: true,
        configRevision: nextRevision,
        config: normalized,
        updatedAt,
      };
    });

    const enabledModules = summarizeEnabledModules(normalized);
    if (typeof syncProjectState === 'function') {
      try {
        syncProjectState(pid, {
          scadaFeatures: {
            configured: true,
            configRevision: saved.configRevision,
            preset: normalized.preset,
            enabledModules,
            updatedAt: saved.updatedAt,
          },
        });
      } catch {
        // Keep feature config durable even if external project metadata sync is unavailable.
      }
    }

    const detail = `${pid}: rev=${saved.configRevision} (${enabledModules.length} modules${cleanNote ? ` · ${cleanNote}` : ''})`;
    onAudit?.('FEATURE_CONFIG_SAVED', detail);
    tagBus?.emitEvent?.(pid, {
      category: 'CONFIG',
      action: 'FEATURE_CONFIG_SAVED',
      actor,
      source: 'feature-builder',
      target: pid,
      detail,
      metadata: {
        configRevision: saved.configRevision,
        preset: normalized.preset,
        enabledModules,
        note: cleanNote,
      },
    });

    return saved;
  }

  /**
   * List historical configuration revisions for a project (newest first).
   * Pass limit <= 0 or null to return all revisions with zero artificial cap.
   *
   * @param {string} projectId
   * @param {{ limit?: number | null }} [options]
   */
  function listConfigHistory(projectId, { limit = 50 } = {}) {
    const pid = String(projectId || '').trim();
    if (!pid) {
      throw Object.assign(new Error('projectId is required.'), { status: 400 });
    }
    const rows = Number.isInteger(limit) && limit > 0
      ? listHistoryLimitedStmt.all(pid, limit)
      : listHistoryAllStmt.all(pid);

    return rows.map((row) => ({
      id: Number(row.id),
      projectId: row.project_id,
      configRevision: Number(row.config_revision),
      config: normalizeFeatureConfig(parseJsonSafe(row.config_json, null)),
      note: row.note || '',
      createdAt: row.created_at,
    }));
  }

  /**
   * Archive a generated runnable ZIP build via the injected builder storage adapter.
   *
   * @param {string} projectId
   * @param {{ filename: string, stateJson?: any, zipBuffer: Buffer }} payload
   */
  async function archiveBuildZip(projectId, { filename, stateJson = null, zipBuffer } = {}) {
    const pid = String(projectId || '').trim();
    if (!pid) {
      throw Object.assign(new Error('projectId is required.'), { status: 400 });
    }
    if (typeof archiveBuild !== 'function') {
      throw Object.assign(
        new Error('Build archival is not enabled in this runtime mode.'),
        { status: 501, code: 'ARCHIVE_UNAVAILABLE' }
      );
    }
    if (!filename || typeof filename !== 'string') {
      throw Object.assign(new Error('Archive filename is required.'), { status: 400 });
    }
    if (!Buffer.isBuffer(zipBuffer) && !(zipBuffer instanceof Uint8Array)) {
      throw Object.assign(new Error('zipBuffer must be a Buffer or Uint8Array.'), { status: 400 });
    }

    const result = await archiveBuild(pid, {
      filename,
      stateJson,
      zipBuffer: Buffer.isBuffer(zipBuffer) ? zipBuffer : Buffer.from(zipBuffer),
    });

    onAudit?.('FEATURE_BUILD_ARCHIVED', `${pid}: ${filename} (${zipBuffer.length} bytes)`);
    tagBus?.emitEvent?.(pid, {
      category: 'BUILD',
      action: 'FEATURE_BUILD_ARCHIVED',
      source: 'feature-builder',
      target: filename,
      detail: `Archived runtime ZIP ${filename} (${zipBuffer.length} bytes)`,
      metadata: { filename, sizeBytes: zipBuffer.length },
    });

    return result;
  }

  /**
   * Fetch an archived build ZIP via the injected adapter (if configured).
   *
   * @param {string} projectId
   * @param {string | number} buildId
   */
  async function getArchivedBuildZip(projectId, buildId) {
    if (typeof getBuildZip !== 'function') {
      throw Object.assign(new Error('Build download is not enabled in this runtime mode.'), { status: 501 });
    }
    return getBuildZip(projectId, buildId);
  }

  /**
   * List archived builds for a project via the injected adapter (if configured).
   *
   * @param {string} projectId
   */
  async function listArchivedBuilds(projectId) {
    if (typeof listProjectBuilds !== 'function') {
      return [];
    }
    return listProjectBuilds(projectId);
  }

  return {
    getProjectFeatureConfig,
    saveProjectFeatureConfig,
    listConfigHistory,
    archiveBuildZip,
    getArchivedBuildZip,
    listArchivedBuilds,
  };
}
