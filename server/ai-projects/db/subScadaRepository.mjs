// Pure Repository Layer — SQLite persistence for Sub-SCADA child projects and Main<->Sub device links.
// Backed exclusively by data/ngx-projects.sqlite via projectsDb.mjs.
// Zero business orchestration, zero HTTP, zero DOM.

import { randomUUID } from 'node:crypto';
import { getProjectsDb, runProjectsTransaction } from './projectsDb.mjs';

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

function validateId(value, label = 'ID') {
  if (typeof value !== 'string' || !value.trim()) {
    throw fail(`${label} is required.`, 400);
  }
  return value.trim();
}

function validateName(value, label = 'Sub-SCADA name') {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 160) {
    throw fail(`${label} must be 1 to 160 characters.`, 400);
  }
  return value.trim();
}

function formatSubScadaSummaryRow(row) {
  const comm = safeJsonParse(row.comm_json, { version: 1, devices: [], mappings: [] });
  const commDeviceCount = Array.isArray(comm.devices) ? comm.devices.length : 0;
  const cfgDeviceCount = Number(row.device_count || 0);
  const tagCount = Array.isArray(comm.mappings) ? comm.mappings.length : 0;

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
    deviceCount: Math.max(commDeviceCount, cfgDeviceCount),
    tagCount,
  };
}

function formatLinkRow(row) {
  return {
    mainProjectId: row.main_project_id,
    subScadaId: row.sub_scada_id,
    mainDeviceId: row.main_device_id,
    subDeviceId: row.sub_device_id,
    createdAt: row.created_at,
  };
}

/**
 * Resolve any project ID (Main or Sub-SCADA) to its root Main SCADA project ID.
 * Throws 404 if the project does not exist.
 *
 * @param {string} projectId
 * @returns {string}
 */
export function getRootProjectId(projectId) {
  const cleanId = validateId(projectId, 'Project ID');
  const db = getProjectsDb();

  let currentId = cleanId;
  const visited = new Set();

  for (let depth = 0; depth < 10; depth += 1) {
    if (visited.has(currentId)) {
      throw fail('Circular project hierarchy detected.', 500);
    }
    visited.add(currentId);

    const row = db
      .prepare('SELECT id, parent_project_id FROM ngx_builder_projects WHERE id = ?')
      .get(currentId);

    if (!row) {
      throw fail('Project not found.', 404);
    }
    if (!row.parent_project_id) {
      return row.id;
    }
    currentId = row.parent_project_id;
  }

  throw fail('Project hierarchy depth limit exceeded.', 500);
}

/**
 * List all Sub-SCADA child project summary rows belonging to a Main SCADA project,
 * ordered by `sub_scada_order ASC, created_at ASC`.
 *
 * @param {string} mainProjectId
 */
export function listSubScadasByParent(mainProjectId) {
  const parentId = validateId(mainProjectId, 'Main project ID');
  const db = getProjectsDb();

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
        (SELECT count(*) FROM ngx_project_device_configs d WHERE d.project_id = p.id) AS device_count,
        c.config_json AS comm_json
      FROM ngx_builder_projects p
      LEFT JOIN ngx_project_communication c ON c.project_id = p.id
      WHERE p.parent_project_id = ?
      ORDER BY p.sub_scada_order ASC, p.created_at ASC, p.id ASC
    `)
    .all(parentId);

  return rows.map(formatSubScadaSummaryRow);
}

/**
 * Insert a new Sub-SCADA child project row + empty communication row atomically.
 *
 * @param {string} mainProjectId
 * @param {{
 *   id?: string,
 *   name: string,
 *   type?: string,
 *   designMode?: string,
 *   tagLimit?: number | null,
 *   order?: number,
 * }} input
 */
export function createSubScadaRow(
  mainProjectId,
  { id, name, type = 'SCADA', designMode = 'SCADA', tagLimit = null, order } = {},
) {
  const parentId = validateId(mainProjectId, 'Main project ID');
  const subName = validateName(name, 'Sub-SCADA name');
  const subType = validateName(type || 'SCADA', 'Project type');
  const subDesignMode = typeof designMode === 'string' && designMode.trim()
    ? designMode.trim().slice(0, 80)
    : 'SCADA';
  const subId = typeof id === 'string' && id.trim() ? id.trim() : randomUUID();

  return runProjectsTransaction(db => {
    const parentRow = db
      .prepare('SELECT id FROM ngx_builder_projects WHERE id = ?')
      .get(parentId);
    if (!parentRow) {
      throw fail('Main project not found.', 404);
    }

    let resolvedOrder = order;
    if (resolvedOrder === undefined || resolvedOrder === null || !Number.isInteger(Number(resolvedOrder))) {
      const maxRow = db
        .prepare('SELECT COALESCE(MAX(sub_scada_order), -1) AS max_ord FROM ngx_builder_projects WHERE parent_project_id = ?')
        .get(parentId);
      resolvedOrder = Number(maxRow?.max_ord ?? -1) + 1;
    } else {
      resolvedOrder = Math.max(0, Number(resolvedOrder));
    }

    const now = nowIso();
    const emptyComm = JSON.stringify({ version: 1, devices: [], mappings: [] });

    try {
      db.prepare(`
        INSERT INTO ngx_builder_projects (
          id, name, type, design_mode, tag_limit, parent_project_id, sub_scada_order,
          state_json, revision, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, '{}', 1, ?, ?)
      `).run(
        subId,
        subName,
        subType,
        subDesignMode,
        tagLimit ?? null,
        parentId,
        resolvedOrder,
        now,
        now,
      );

      db.prepare(`
        INSERT INTO ngx_project_communication (project_id, config_json, revision, updated_at)
        VALUES (?, ?, 1, ?)
      `).run(subId, emptyComm, now);

      db.prepare('UPDATE ngx_builder_projects SET updated_at = ? WHERE id = ?').run(now, parentId);
    } catch (err) {
      if (String(err?.message || '').includes('UNIQUE constraint failed')) {
        throw fail(`Sub-SCADA with ID "${subId}" already exists.`, 409);
      }
      throw err;
    }

    const createdRow = db
      .prepare(`
        SELECT
          p.id, p.name, p.type, p.design_mode, p.tag_limit, p.parent_project_id,
          p.sub_scada_order, p.revision, p.created_at, p.updated_at,
          0 AS device_count,
          c.config_json AS comm_json
        FROM ngx_builder_projects p
        LEFT JOIN ngx_project_communication c ON c.project_id = p.id
        WHERE p.id = ?
      `)
      .get(subId);

    return formatSubScadaSummaryRow(createdRow);
  });
}

/**
 * Rename an existing Sub-SCADA child project under `mainProjectId`.
 *
 * @param {string} mainProjectId
 * @param {string} subScadaId
 * @param {string} name
 */
export function renameSubScadaRow(mainProjectId, subScadaId, name) {
  const parentId = validateId(mainProjectId, 'Main project ID');
  const childId = validateId(subScadaId, 'Sub-SCADA ID');
  const nextName = validateName(name, 'Sub-SCADA name');

  return runProjectsTransaction(db => {
    const row = db
      .prepare('SELECT * FROM ngx_builder_projects WHERE id = ? AND parent_project_id = ?')
      .get(childId, parentId);
    if (!row) {
      throw fail('Sub-SCADA project not found under this Main SCADA.', 404);
    }

    const state = safeJsonParse(row.state_json, {});
    if (state && typeof state.project === 'object' && state.project !== null) {
      state.project = { ...state.project, name: nextName };
    }

    const now = nowIso();
    const nextRevision = row.revision + 1;

    db.prepare(`
      UPDATE ngx_builder_projects
      SET name = ?, state_json = ?, revision = ?, updated_at = ?
      WHERE id = ? AND parent_project_id = ?
    `).run(nextName, JSON.stringify(state), nextRevision, now, childId, parentId);

    db.prepare('UPDATE ngx_builder_projects SET updated_at = ? WHERE id = ?').run(now, parentId);

    return {
      id: childId,
      name: nextName,
      parentProjectId: parentId,
      subScadaOrder: Number(row.sub_scada_order || 0),
      revision: nextRevision,
      updated_at: now,
    };
  });
}

/**
 * Delete a Sub-SCADA child project under `mainProjectId` (cascade-deletes links, comm, and device configs).
 *
 * @param {string} mainProjectId
 * @param {string} subScadaId
 */
export function deleteSubScadaRow(mainProjectId, subScadaId) {
  const parentId = validateId(mainProjectId, 'Main project ID');
  const childId = validateId(subScadaId, 'Sub-SCADA ID');

  return runProjectsTransaction(db => {
    const row = db
      .prepare('SELECT id FROM ngx_builder_projects WHERE id = ? AND parent_project_id = ?')
      .get(childId, parentId);
    if (!row) {
      throw fail('Sub-SCADA project not found under this Main SCADA.', 404);
    }

    db.prepare('DELETE FROM ngx_builder_projects WHERE id = ? AND parent_project_id = ?')
      .run(childId, parentId);
    db.prepare('UPDATE ngx_builder_projects SET updated_at = ? WHERE id = ?')
      .run(nowIso(), parentId);

    return { deletedId: childId };
  });
}

/**
 * List all device links belonging to a Main SCADA project.
 *
 * @param {string} mainProjectId
 */
export function listDeviceLinksByMain(mainProjectId) {
  const parentId = validateId(mainProjectId, 'Main project ID');
  const db = getProjectsDb();
  const rows = db
    .prepare(`
      SELECT main_project_id, sub_scada_id, main_device_id, sub_device_id, created_at
      FROM ngx_sub_scada_device_links
      WHERE main_project_id = ?
      ORDER BY created_at ASC, sub_scada_id ASC, main_device_id ASC
    `)
    .all(parentId);
  return rows.map(formatLinkRow);
}

/**
 * List all device links belonging to a specific Sub-SCADA project.
 *
 * @param {string} subScadaId
 */
export function listDeviceLinksBySub(subScadaId) {
  const childId = validateId(subScadaId, 'Sub-SCADA ID');
  const db = getProjectsDb();
  const rows = db
    .prepare(`
      SELECT main_project_id, sub_scada_id, main_device_id, sub_device_id, created_at
      FROM ngx_sub_scada_device_links
      WHERE sub_scada_id = ?
      ORDER BY created_at ASC, main_device_id ASC
    `)
    .all(childId);
  return rows.map(formatLinkRow);
}

/**
 * Insert or update a Main <-> Sub-SCADA device link atomically.
 *
 * @param {{ mainProjectId: string, subScadaId: string, mainDeviceId: string, subDeviceId: string }} input
 */
export function upsertDeviceLink({ mainProjectId, subScadaId, mainDeviceId, subDeviceId } = {}) {
  const mProj = validateId(mainProjectId, 'Main project ID');
  const sProj = validateId(subScadaId, 'Sub-SCADA ID');
  const mDev = validateId(mainDeviceId, 'Main device ID');
  const sDev = validateId(subDeviceId, 'Sub-SCADA device ID');
  const now = nowIso();

  return runProjectsTransaction(db => {
    db.prepare(`
      INSERT INTO ngx_sub_scada_device_links (
        main_project_id, sub_scada_id, main_device_id, sub_device_id, created_at
      ) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(sub_scada_id, main_device_id) DO UPDATE SET
        sub_device_id = excluded.sub_device_id
    `).run(mProj, sProj, mDev, sDev, now);

    const row = db
      .prepare(`
        SELECT main_project_id, sub_scada_id, main_device_id, sub_device_id, created_at
        FROM ngx_sub_scada_device_links
        WHERE sub_scada_id = ? AND main_device_id = ?
      `)
      .get(sProj, mDev);

    return formatLinkRow(row);
  });
}

/**
 * Delete device link(s) matching a Sub-SCADA device ID.
 *
 * @param {string} subScadaId
 * @param {string} subDeviceId
 */
export function deleteDeviceLinkBySubDevice(subScadaId, subDeviceId) {
  const sProj = validateId(subScadaId, 'Sub-SCADA ID');
  const sDev = validateId(subDeviceId, 'Sub-SCADA device ID');
  const db = getProjectsDb();
  const result = db
    .prepare('DELETE FROM ngx_sub_scada_device_links WHERE sub_scada_id = ? AND sub_device_id = ?')
    .run(sProj, sDev);
  return { deleted: Number(result.changes || 0) };
}

/**
 * Delete all device links pointing from a Main SCADA device ID.
 *
 * @param {string} mainProjectId
 * @param {string} mainDeviceId
 */
export function deleteDeviceLinksByMainDevice(mainProjectId, mainDeviceId) {
  const mProj = validateId(mainProjectId, 'Main project ID');
  const mDev = validateId(mainDeviceId, 'Main device ID');
  const db = getProjectsDb();
  const result = db
    .prepare('DELETE FROM ngx_sub_scada_device_links WHERE main_project_id = ? AND main_device_id = ?')
    .run(mProj, mDev);
  return { deleted: Number(result.changes || 0) };
}
