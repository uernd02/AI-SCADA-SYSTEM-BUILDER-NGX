// Repository layer for AI Builder Projects, Builds, Communication Config, Tag Limits, and Agent Settings.
// Backed exclusively by data/ngx-projects.sqlite via projectsDb.mjs.

import { randomUUID } from 'node:crypto';
import { getProjectsDb, runProjectsTransaction } from './projectsDb.mjs';

const DEFAULT_AGENT_SETTINGS = Object.freeze({
  id: 'default',
  provider: 'ollama',
  ollama_base_url: 'http://127.0.0.1:11434',
  ollama_model: 'qwen2.5:3b',
  gemini_model: 'gemini-2.5-flash',
  gemini_timeout_seconds: 90,
  gemini_fallback: 1,
  openai_model: 'gpt-4.1-mini',
});

const ALLOWED_PROVIDERS = new Set(['ollama', 'gemini', 'openai']);

function fail(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function nowIso() {
  return new Date().toISOString();
}

function safeJsonParse(text, fallback) {
  if (typeof text !== 'string' || !text.trim()) return fallback;
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function validateName(name, fieldLabel = 'Project name') {
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 160) {
    throw fail(`${fieldLabel} must be 1 to 160 characters.`, 400);
  }
  return name.trim();
}

function normalizeCommunication(raw) {
  if (raw === undefined || raw === null) {
    return { version: 1, devices: [], mappings: [] };
  }
  if (!isPlainObject(raw)) {
    throw fail('Communication configuration must be an object.', 400);
  }
  const devices = raw.devices === undefined ? [] : raw.devices;
  const mappings = raw.mappings === undefined ? [] : raw.mappings;
  if (!Array.isArray(devices) || !Array.isArray(mappings)) {
    throw fail('Communication configuration requires devices and mappings arrays.', 400);
  }
  return {
    version: 1,
    devices,
    mappings,
  };
}

function computeTagStats(commConfig) {
  const mappings = Array.isArray(commConfig?.mappings) ? commConfig.mappings : [];
  const deviceTagCounts = {};
  for (const mapping of mappings) {
    const deviceId = mapping?.deviceId;
    if (typeof deviceId === 'string' && deviceId) {
      deviceTagCounts[deviceId] = (deviceTagCounts[deviceId] || 0) + 1;
    }
  }
  return {
    totalTags: mappings.length,
    deviceTagCounts,
  };
}

function inferDesignMode(explicitMode, state) {
  if (typeof explicitMode === 'string' && explicitMode.trim()) {
    return explicitMode.trim().slice(0, 80);
  }
  if (state?.design?.enabled === false) return 'Feature Only';
  const components = state?.scene?.components;
  if (Array.isArray(components) && components.length > 0) {
    const has3d = components.some(c => c?.dimension === '3d');
    if (has3d) {
      const has2d = components.some(c => (c?.dimension || '2d') !== '3d');
      return has2d ? '2D + 3D' : '3D SCADA';
    }
    return '2D SCADA';
  }
  return 'SCADA';
}

function requireProjectRow(db, id) {
  if (typeof id !== 'string' || !id.trim()) {
    throw fail('Project ID is required.', 400);
  }
  const row = db.prepare('SELECT * FROM ngx_builder_projects WHERE id = ?').get(id);
  if (!row) {
    throw fail('Project not found.', 404);
  }
  return row;
}

function readCommRow(db, projectId) {
  const row = db
    .prepare('SELECT config_json, revision, updated_at FROM ngx_project_communication WHERE project_id = ?')
    .get(projectId);
  if (!row) {
    return {
      version: 1,
      devices: [],
      mappings: [],
      revision: 1,
      updated_at: null,
    };
  }
  const parsed = safeJsonParse(row.config_json, { version: 1, devices: [], mappings: [] });
  return {
    version: 1,
    devices: Array.isArray(parsed.devices) ? parsed.devices : [],
    mappings: Array.isArray(parsed.mappings) ? parsed.mappings : [],
    revision: row.revision,
    updated_at: row.updated_at,
  };
}

function readBuilds(db, projectId) {
  return db
    .prepare(`
      SELECT id, project_id, filename, created_at, coalesce(length(zip), 0) AS size
      FROM ngx_builder_builds
      WHERE project_id = ?
      ORDER BY created_at DESC
    `)
    .all(projectId);
}

/**
 * Parse and validate a project tag limit.
 * Accepts a positive integer from 1 to 100000, or null / undefined / empty string for unlimited.
 *
 * @param {number | string | null | undefined} value
 * @returns {number | null}
 */
export function parseTagLimit(value) {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  if (typeof value === 'boolean') {
    throw fail('Tag limit must be an integer between 1 and 100000, or null for unlimited.', 400);
  }
  const numeric = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isInteger(numeric) || numeric < 1 || numeric > 100000) {
    throw fail('Tag limit must be an integer between 1 and 100000, or null for unlimited.', 400);
  }
  return numeric;
}

/**
 * List saved projects ordered by `updated_at DESC`, with build, device, tag, and Sub-SCADA counts.
 * By default returns top-level projects (`parent_project_id IS NULL`) enriched with `subScadaCount`
 * and `subScadas: [{ id, name, deviceCount, tagCount, subScadaOrder }]`.
 * Pass `includeSubScadas: true` to return a flat list including child Sub-SCADAs.
 *
 * @param {{ q?: string, type?: string, includeSubScadas?: boolean }} [filters]
 */
export function listProjects({ q = '', type = '', includeSubScadas = false } = {}) {
  const db = getProjectsDb();
  const query = typeof q === 'string' ? q.trim() : '';
  const typeFilter = typeof type === 'string' ? type.trim() : '';
  const includeChildren = Boolean(includeSubScadas);

  const rows = db
    .prepare(`
      SELECT
        p.id,
        p.name,
        p.type,
        p.design_mode,
        p.tag_limit,
        p.parent_project_id,
        p.sub_scada_order,
        p.revision,
        p.created_at,
        p.updated_at,
        (SELECT count(*) FROM ngx_builder_builds b WHERE b.project_id = p.id) AS builds,
        (SELECT count(*) FROM ngx_project_device_configs d WHERE d.project_id = p.id) AS device_count,
        c.config_json AS comm_json
      FROM ngx_builder_projects p
      LEFT JOIN ngx_project_communication c ON c.project_id = p.id
      WHERE (? = 1 OR p.parent_project_id IS NULL)
        AND (? = '' OR instr(lower(p.name), lower(?)) > 0)
        AND (? = '' OR lower(p.type) = lower(?))
      ORDER BY p.updated_at DESC
    `)
    .all(includeChildren ? 1 : 0, query, query, typeFilter, typeFilter);

  // Batch-load all child Sub-SCADA summaries in a single query (zero N+1 overhead)
  const childRows = db
    .prepare(`
      SELECT
        p.id,
        p.name,
        p.parent_project_id,
        p.sub_scada_order,
        (SELECT count(*) FROM ngx_project_device_configs d WHERE d.project_id = p.id) AS device_count,
        c.config_json AS comm_json
      FROM ngx_builder_projects p
      LEFT JOIN ngx_project_communication c ON c.project_id = p.id
      WHERE p.parent_project_id IS NOT NULL
      ORDER BY p.sub_scada_order ASC, p.created_at ASC, p.id ASC
    `)
    .all();

  const childrenByParent = new Map();
  for (const child of childRows) {
    const comm = safeJsonParse(child.comm_json, { version: 1, devices: [], mappings: [] });
    const commDeviceCount = Array.isArray(comm.devices) ? comm.devices.length : 0;
    const cfgDeviceCount = Number(child.device_count || 0);
    const tagCount = Array.isArray(comm.mappings) ? comm.mappings.length : 0;
    const list = childrenByParent.get(child.parent_project_id) || [];
    list.push({
      id: child.id,
      name: child.name,
      deviceCount: Math.max(commDeviceCount, cfgDeviceCount),
      tagCount,
      subScadaOrder: Number(child.sub_scada_order || 0),
    });
    childrenByParent.set(child.parent_project_id, list);
  }

  return rows.map(row => {
    const comm = safeJsonParse(row.comm_json, { version: 1, devices: [], mappings: [] });
    const tagCount = Array.isArray(comm.mappings) ? comm.mappings.length : 0;
    const subScadas = childrenByParent.get(row.id) || [];
    return {
      id: row.id,
      name: row.name,
      type: row.type,
      designMode: row.design_mode,
      tagLimit: row.tag_limit ?? null,
      parentProjectId: row.parent_project_id ?? null,
      subScadaOrder: Number(row.sub_scada_order || 0),
      subScadaCount: subScadas.length,
      subScadas,
      revision: row.revision,
      created_at: row.created_at,
      updated_at: row.updated_at,
      builds: Number(row.builds || 0),
      deviceCount: Number(row.device_count || 0),
      tagCount,
    };
  });
}

/**
 * Load a full project record with parsed state, communication config, tag summary, and build list.
 *
 * @param {string} id
 */
export function getProject(id) {
  const db = getProjectsDb();
  const row = requireProjectRow(db, id);
  const state = safeJsonParse(row.state_json, {});
  const communication = readCommRow(db, id);
  const { totalTags, deviceTagCounts } = computeTagStats(communication);
  const builds = readBuilds(db, id);

  return {
    id: row.id,
    name: row.name,
    type: row.type,
    designMode: row.design_mode,
    tagLimit: row.tag_limit ?? null,
    parentProjectId: row.parent_project_id ?? null,
    subScadaOrder: Number(row.sub_scada_order || 0),
    revision: row.revision,
    created_at: row.created_at,
    updated_at: row.updated_at,
    state,
    communication,
    totalTags,
    deviceTagCounts,
    builds,
  };
}

/**
 * Create a new project and initialize its communication config row atomically.
 *
 * @param {{
 *   id?: string,
 *   name: string,
 *   type?: string,
 *   designMode?: string,
 *   tagLimit?: number | string | null,
 *   parentProjectId?: string | null,
 *   subScadaOrder?: number,
 *   state?: object,
 *   communication?: object,
 * }} input
 */
export function createProject({
  id,
  name,
  type = 'SCADA',
  designMode,
  tagLimit = null,
  parentProjectId = null,
  subScadaOrder = 0,
  state = {},
  communication,
} = {}) {
  const projectName = validateName(name, 'Project name');
  const projectType = validateName(type || 'SCADA', 'Project type');
  const parsedTagLimit = parseTagLimit(tagLimit);
  const resolvedParentId =
    typeof parentProjectId === 'string' && parentProjectId.trim()
      ? parentProjectId.trim()
      : null;
  const resolvedOrder = Number.isInteger(Number(subScadaOrder)) && Number(subScadaOrder) >= 0
    ? Number(subScadaOrder)
    : 0;

  if (state !== undefined && state !== null && !isPlainObject(state)) {
    throw fail('Project state must be a JSON object.', 400);
  }

  const rawState = isPlainObject(state) ? { ...state } : {};
  const embeddedComm = Object.hasOwn(rawState, 'communication') ? rawState.communication : undefined;
  delete rawState.communication;

  const commConfig = normalizeCommunication(communication !== undefined ? communication : embeddedComm);
  const resolvedDesignMode = inferDesignMode(designMode, rawState);
  const projectId = typeof id === 'string' && id.trim() ? id.trim() : randomUUID();
  const now = nowIso();

  try {
    runProjectsTransaction(db => {
      db.prepare(`
        INSERT INTO ngx_builder_projects (
          id, name, type, design_mode, tag_limit, parent_project_id, sub_scada_order,
          state_json, revision, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
      `).run(
        projectId,
        projectName,
        projectType,
        resolvedDesignMode,
        parsedTagLimit,
        resolvedParentId,
        resolvedOrder,
        JSON.stringify(rawState),
        now,
        now,
      );

      db.prepare(`
        INSERT INTO ngx_project_communication (project_id, config_json, revision, updated_at)
        VALUES (?, ?, 1, ?)
      `).run(projectId, JSON.stringify(commConfig), now);
    });
  } catch (err) {
    if (String(err?.message || '').includes('UNIQUE constraint failed')) {
      throw fail(`Project with ID "${projectId}" already exists.`, 409);
    }
    throw err;
  }

  return getProject(projectId);
}

/**
 * Rename an existing project with optional optimistic revision checking.
 *
 * @param {string} id
 * @param {{ name: string, revision?: number }} input
 */
export function renameProject(id, { name, revision } = {}) {
  const projectName = validateName(name, 'Project name');

  return runProjectsTransaction(db => {
    const row = requireProjectRow(db, id);
    if (revision !== undefined && revision !== null && Number(revision) !== row.revision) {
      throw fail('Project changed elsewhere. Refresh before renaming.', 409);
    }

    const state = safeJsonParse(row.state_json, {});
    if (isPlainObject(state.project)) {
      state.project = { ...state.project, name: projectName };
    }
    const now = nowIso();
    const nextRevision = row.revision + 1;

    db.prepare(`
      UPDATE ngx_builder_projects
      SET name = ?, state_json = ?, revision = ?, updated_at = ?
      WHERE id = ?
    `).run(projectName, JSON.stringify(state), nextRevision, now, id);

    return {
      id,
      name: projectName,
      revision: nextRevision,
      updated_at: now,
    };
  });
}

/**
 * Update project metadata and/or state with optional optimistic revision checking.
 *
 * @param {string} id
 * @param {{
 *   name?: string,
 *   type?: string,
 *   designMode?: string,
 *   tagLimit?: number | string | null,
 *   state?: object,
 *   revision?: number,
 * }} input
 */
export function updateProject(id, { name, type, designMode, tagLimit, state, revision } = {}) {
  runProjectsTransaction(db => {
    const row = requireProjectRow(db, id);
    if (revision !== undefined && revision !== null && Number(revision) !== row.revision) {
      throw fail('Project changed elsewhere. Reopen it before saving.', 409);
    }

    const nextName = name !== undefined ? validateName(name, 'Project name') : row.name;
    const nextType = type !== undefined ? validateName(type, 'Project type') : row.type;
    const nextTagLimit = tagLimit !== undefined ? parseTagLimit(tagLimit) : (row.tag_limit ?? null);

    let nextState = safeJsonParse(row.state_json, {});
    let commToSave;
    if (state !== undefined) {
      if (!isPlainObject(state)) {
        throw fail('Project state must be a JSON object.', 400);
      }
      nextState = { ...state };
      if (Object.hasOwn(nextState, 'communication')) {
        commToSave = normalizeCommunication(nextState.communication);
        delete nextState.communication;
      }
    }

    const nextDesignMode =
      designMode !== undefined
        ? inferDesignMode(designMode, nextState)
        : (state !== undefined && row.design_mode === 'SCADA' ? inferDesignMode(undefined, nextState) : row.design_mode);

    const now = nowIso();
    const nextRevision = row.revision + 1;

    db.prepare(`
      UPDATE ngx_builder_projects
      SET name = ?, type = ?, design_mode = ?, tag_limit = ?, state_json = ?, revision = ?, updated_at = ?
      WHERE id = ?
    `).run(
      nextName,
      nextType,
      nextDesignMode,
      nextTagLimit,
      JSON.stringify(nextState),
      nextRevision,
      now,
      id,
    );

    if (commToSave !== undefined) {
      db.prepare(`
        INSERT INTO ngx_project_communication (project_id, config_json, revision, updated_at)
        VALUES (?, ?, 1, ?)
        ON CONFLICT(project_id) DO UPDATE SET
          config_json = excluded.config_json,
          revision = ngx_project_communication.revision + 1,
          updated_at = excluded.updated_at
      `).run(id, JSON.stringify(commToSave), now);
    }
  });

  return getProject(id);
}

/**
 * Delete a project and cascade-delete all associated builds, communication config,
 * device configs, custom columns, and custom values.
 *
 * @param {string} id
 */
export function deleteProject(id) {
  return runProjectsTransaction(db => {
    requireProjectRow(db, id);
    db.prepare('DELETE FROM ngx_builder_projects WHERE id = ?').run(id);
    return { ok: true, id };
  });
}

/**
 * List build artifacts recorded for a project, ordered newest first.
 *
 * @param {string} id
 */
export function listProjectBuilds(id) {
  const db = getProjectsDb();
  requireProjectRow(db, id);
  return readBuilds(db, id);
}

/**
 * Archive a generated runnable ZIP build for a project into `ngx_builder_builds`.
 *
 * @param {string} projectId
 * @param {{ filename: string, stateJson?: object, zipBuffer: Buffer | Uint8Array }} payload
 */
export function archiveProjectBuild(projectId, { filename, stateJson = {}, zipBuffer } = {}) {
  const cleanFilename = validateName(filename || 'scada-runtime.zip', 'Build filename');
  if (!Buffer.isBuffer(zipBuffer) && !(zipBuffer instanceof Uint8Array)) {
    throw fail('zipBuffer must be a Buffer or Uint8Array.', 400);
  }
  const buf = Buffer.isBuffer(zipBuffer) ? zipBuffer : Buffer.from(zipBuffer);
  const buildId = randomUUID();
  const createdAt = nowIso();
  const stateStr = typeof stateJson === 'string' ? stateJson : JSON.stringify(stateJson ?? {});

  return runProjectsTransaction(db => {
    requireProjectRow(db, projectId);
    db.prepare(`
      INSERT INTO ngx_builder_builds (id, project_id, filename, state_json, zip, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(buildId, projectId, cleanFilename, stateStr, buf, createdAt);

    db.prepare('UPDATE ngx_builder_projects SET updated_at = ? WHERE id = ?').run(createdAt, projectId);

    return {
      id: buildId,
      project_id: projectId,
      filename: cleanFilename,
      created_at: createdAt,
      size: buf.length,
    };
  });
}

/**
 * Load a single archived build ZIP record (`id, filename, zip, created_at`) for a project.
 *
 * @param {string} projectId
 * @param {string} buildId
 */
export function getProjectBuildZip(projectId, buildId) {
  const db = getProjectsDb();
  requireProjectRow(db, projectId);
  if (typeof buildId !== 'string' || !buildId.trim()) {
    throw fail('Build ID is required.', 400);
  }
  const row = db
    .prepare(`
      SELECT id, filename, zip, created_at
      FROM ngx_builder_builds
      WHERE id = ? AND project_id = ?
    `)
    .get(buildId.trim(), projectId);
  if (!row) {
    throw fail('Archived build not found.', 404);
  }
  return {
    id: row.id,
    filename: row.filename,
    zip: row.zip ? Buffer.from(row.zip) : null,
    created_at: row.created_at,
  };
}

/**
 * Compute tag usage summary for a project.
 *
 * @param {string} id
 */
export function getProjectTagSummary(id) {
  const db = getProjectsDb();
  const row = requireProjectRow(db, id);
  const communication = readCommRow(db, id);
  const { totalTags, deviceTagCounts } = computeTagStats(communication);

  return {
    projectId: row.id,
    revision: row.revision,
    tagLimit: row.tag_limit ?? null,
    totalTags,
    deviceTagCounts,
  };
}

/**
 * Validate and update a project's tag limit, incrementing its revision.
 *
 * @param {string} id
 * @param {number | string | null} tagLimit
 */
export function updateProjectTagLimit(id, tagLimit) {
  const parsed = parseTagLimit(tagLimit);

  runProjectsTransaction(db => {
    const row = requireProjectRow(db, id);
    const now = nowIso();
    db.prepare(`
      UPDATE ngx_builder_projects
      SET tag_limit = ?, revision = ?, updated_at = ?
      WHERE id = ?
    `).run(parsed, row.revision + 1, now, id);
  });

  return getProjectTagSummary(id);
}

/**
 * Read the saved communication configuration (`{ version: 1, devices, mappings, revision, updated_at }`) for a project.
 *
 * @param {string} projectId
 */
export function getProjectCommunication(projectId) {
  const db = getProjectsDb();
  requireProjectRow(db, projectId);
  return readCommRow(db, projectId);
}

/**
 * Save communication configuration JSON for a project and bump `ngx_builder_projects.updated_at`.
 *
 * @param {string} projectId
 * @param {{ version?: number, devices?: Array, mappings?: Array }} config
 */
export function saveProjectCommunication(projectId, config) {
  const normalized = normalizeCommunication(config);

  return runProjectsTransaction(db => {
    requireProjectRow(db, projectId);
    const now = nowIso();

    db.prepare(`
      INSERT INTO ngx_project_communication (project_id, config_json, revision, updated_at)
      VALUES (?, ?, 1, ?)
      ON CONFLICT(project_id) DO UPDATE SET
        config_json = excluded.config_json,
        revision = ngx_project_communication.revision + 1,
        updated_at = excluded.updated_at
    `).run(projectId, JSON.stringify(normalized), now);

    db.prepare('UPDATE ngx_builder_projects SET updated_at = ? WHERE id = ?').run(now, projectId);

    return readCommRow(db, projectId);
  });
}

function formatAgentSettings(row) {
  const src = row || DEFAULT_AGENT_SETTINGS;
  return {
    id: src.id || 'default',
    provider: src.provider || DEFAULT_AGENT_SETTINGS.provider,
    ollamaBaseUrl: src.ollama_base_url || DEFAULT_AGENT_SETTINGS.ollama_base_url,
    ollamaModel: src.ollama_model || DEFAULT_AGENT_SETTINGS.ollama_model,
    geminiModel: src.gemini_model || DEFAULT_AGENT_SETTINGS.gemini_model,
    geminiTimeoutSeconds: Number(src.gemini_timeout_seconds ?? DEFAULT_AGENT_SETTINGS.gemini_timeout_seconds),
    geminiFallback: Boolean(src.gemini_fallback),
    openaiModel: src.openai_model || DEFAULT_AGENT_SETTINGS.openai_model,
    updatedAt: src.updated_at || null,
  };
}

/**
 * Return non-secret AI agent settings stored in `ngx_agent_settings`.
 * Never stores or returns API keys.
 */
export function getSavedAgentSettings() {
  const db = getProjectsDb();
  const row = db.prepare('SELECT * FROM ngx_agent_settings WHERE id = ?').get('default');
  return formatAgentSettings(row);
}

/**
 * Update non-secret AI agent settings in `ngx_agent_settings`.
 * Any API key / secret / token fields in `patch` are strictly ignored and never persisted.
 *
 * @param {Record<string, unknown>} [patch]
 */
export function saveAgentSettings(patch = {}) {
  if (!isPlainObject(patch)) {
    throw fail('Agent settings patch must be an object.', 400);
  }

  return runProjectsTransaction(db => {
    const current = getSavedAgentSettings();

    const pick = (camel, snake) =>
      patch[camel] !== undefined ? patch[camel] : patch[snake];

    let provider = current.provider;
    const rawProvider = pick('provider', 'provider');
    if (rawProvider !== undefined) {
      if (typeof rawProvider !== 'string' || !ALLOWED_PROVIDERS.has(rawProvider.trim().toLowerCase())) {
        throw fail('Provider must be one of: ollama, gemini, openai.', 400);
      }
      provider = rawProvider.trim().toLowerCase();
    }

    let ollamaBaseUrl = current.ollamaBaseUrl;
    const rawBaseUrl = pick('ollamaBaseUrl', 'ollama_base_url');
    if (rawBaseUrl !== undefined) {
      if (typeof rawBaseUrl !== 'string' || !/^https?:\/\/[^\s]{1,250}$/i.test(rawBaseUrl.trim())) {
        throw fail('ollamaBaseUrl must be a valid http:// or https:// URL.', 400);
      }
      ollamaBaseUrl = rawBaseUrl.trim().replace(/\/+$/, '');
    }

    let ollamaModel = current.ollamaModel;
    const rawOllamaModel = pick('ollamaModel', 'ollama_model');
    if (rawOllamaModel !== undefined) {
      ollamaModel = validateName(rawOllamaModel, 'Ollama model');
    }

    let geminiModel = current.geminiModel;
    const rawGeminiModel = pick('geminiModel', 'gemini_model');
    if (rawGeminiModel !== undefined) {
      geminiModel = validateName(rawGeminiModel, 'Gemini model');
    }

    let geminiTimeoutSeconds = current.geminiTimeoutSeconds;
    const rawTimeout = pick('geminiTimeoutSeconds', 'gemini_timeout_seconds');
    if (rawTimeout !== undefined) {
      const n = Number(rawTimeout);
      if (!Number.isInteger(n) || n < 5 || n > 600) {
        throw fail('geminiTimeoutSeconds must be an integer between 5 and 600.', 400);
      }
      geminiTimeoutSeconds = n;
    }

    let geminiFallback = current.geminiFallback;
    const rawFallback = pick('geminiFallback', 'gemini_fallback');
    if (rawFallback !== undefined) {
      if (typeof rawFallback === 'boolean') {
        geminiFallback = rawFallback;
      } else if (rawFallback === 0 || rawFallback === 1) {
        geminiFallback = Boolean(rawFallback);
      } else {
        throw fail('geminiFallback must be a boolean.', 400);
      }
    }

    let openaiModel = current.openaiModel;
    const rawOpenaiModel = pick('openaiModel', 'openai_model');
    if (rawOpenaiModel !== undefined) {
      openaiModel = validateName(rawOpenaiModel, 'OpenAI model');
    }

    const now = nowIso();
    db.prepare(`
      INSERT INTO ngx_agent_settings (
        id,
        provider,
        ollama_base_url,
        ollama_model,
        gemini_model,
        gemini_timeout_seconds,
        gemini_fallback,
        openai_model,
        updated_at
      ) VALUES ('default', ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        provider = excluded.provider,
        ollama_base_url = excluded.ollama_base_url,
        ollama_model = excluded.ollama_model,
        gemini_model = excluded.gemini_model,
        gemini_timeout_seconds = excluded.gemini_timeout_seconds,
        gemini_fallback = excluded.gemini_fallback,
        openai_model = excluded.openai_model,
        updated_at = excluded.updated_at
    `).run(
      provider,
      ollamaBaseUrl,
      ollamaModel,
      geminiModel,
      geminiTimeoutSeconds,
      geminiFallback ? 1 : 0,
      openaiModel,
      now,
    );

    return getSavedAgentSettings();
  });
}
