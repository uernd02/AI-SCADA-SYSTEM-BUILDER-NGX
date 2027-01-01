// PostgreSQL 16 repository for rt_dashboard_pins (mod_realtime).
// 100% parameterized SQL ($1, $2, ...) — zero value interpolation.

import { randomUUID } from 'node:crypto';

function toNullableString(val) {
  if (val === null || val === undefined) return null;
  return String(val);
}

function mapPinRow(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    tagId: Number(row.tag_id),
    groupName: String(row.group_name),
    displayOrder: Number(row.display_order ?? 0),
    widgetOptionsJson:
      row.widget_options_json && typeof row.widget_options_json === 'object'
        ? row.widget_options_json
        : {},
    tagKey: toNullableString(row.tag_key),
    displayName: toNullableString(row.display_name),
    unit: toNullableString(row.unit),
    deviceId: toNullableString(row.device_id),
  };
}

/**
 * Create Real-Time Dashboard Pins repository (`rt_dashboard_pins`).
 *
 * @param {{ query: Function, withTx?: Function }} db
 */
export function createRealtimeRepo(db) {
  if (!db || typeof db.query !== 'function') {
    throw new Error('createRealtimeRepo requires a pgPool adapter with query().');
  }

  /**
   * Pin a tag to the project's real-time dashboard.
   *
   * @param {object} input
   * @returns {Promise<object>}
   */
  async function addPin(input) {
    if (!input || typeof input !== 'object') {
      throw new Error('addPin requires a pin payload object.');
    }

    const id = input.id ? String(input.id).trim() : randomUUID();
    const projectId = String(input.projectId ?? input.project_id ?? '').trim();
    const tagId = Number(input.tagId ?? input.tag_id);
    const groupName = String(input.groupName ?? input.group_name ?? 'default').trim() || 'default';
    const rawDisplayOrder =
      input.displayOrder !== undefined ? input.displayOrder : input.display_order;
    const displayOrder =
      rawDisplayOrder === undefined || rawDisplayOrder === null ? 0 : Number(rawDisplayOrder);
    const rawWidgetOptions =
      input.widgetOptionsJson !== undefined
        ? input.widgetOptionsJson
        : input.widget_options_json !== undefined
          ? input.widget_options_json
          : input.widgetOptions;
    const widgetOptionsJson = JSON.stringify(
      rawWidgetOptions && typeof rawWidgetOptions === 'object' && !Array.isArray(rawWidgetOptions)
        ? rawWidgetOptions
        : {},
    );

    if (!projectId) {
      throw new Error('addPin requires projectId.');
    }
    if (!Number.isInteger(tagId) || tagId <= 0) {
      throw new Error('addPin requires a positive integer tagId.');
    }
    if (!Number.isInteger(displayOrder)) {
      throw new Error('addPin requires an integer displayOrder.');
    }

    const res = await db.query(
      `
      WITH inserted AS (
        INSERT INTO rt_dashboard_pins (
          id, project_id, tag_id, group_name, display_order, widget_options_json
        ) VALUES ($1, $2, $3, $4, $5, $6::jsonb)
        RETURNING *
      )
      SELECT
        i.id,
        i.project_id,
        i.tag_id,
        i.group_name,
        i.display_order,
        i.widget_options_json,
        t.tag_key,
        t.display_name,
        t.unit,
        t.device_id
      FROM inserted i
      LEFT JOIN core_tags t ON t.tag_id = i.tag_id
      `,
      [id, projectId, tagId, groupName, displayOrder, widgetOptionsJson],
    );

    return mapPinRow(res.rows[0]);
  }

  /**
   * Remove a real-time dashboard pin by ID (optionally scoped to projectId).
   * Supports `removePin(pinId)`, `removePin(projectId, pinId)`, or `removePin({ projectId, pinId })`.
   *
   * @param {string | object} projectIdOrPinId
   * @param {string} [maybePinId]
   * @returns {Promise<boolean>}
   */
  async function removePin(projectIdOrPinId, maybePinId) {
    let projectId = null;
    let pinId = null;

    if (projectIdOrPinId && typeof projectIdOrPinId === 'object') {
      projectId = toNullableString(
        projectIdOrPinId.projectId ?? projectIdOrPinId.project_id,
      )?.trim() || null;
      pinId = toNullableString(
        projectIdOrPinId.pinId ?? projectIdOrPinId.pin_id ?? projectIdOrPinId.id,
      )?.trim() || null;
    } else if (maybePinId !== undefined) {
      projectId = String(projectIdOrPinId ?? '').trim() || null;
      pinId = String(maybePinId ?? '').trim() || null;
    } else {
      pinId = String(projectIdOrPinId ?? '').trim() || null;
    }

    if (!pinId) {
      return false;
    }

    const res = projectId
      ? await db.query(
          `
          DELETE FROM rt_dashboard_pins
          WHERE project_id = $1 AND id = $2
          RETURNING id
          `,
          [projectId, pinId],
        )
      : await db.query(
          `
          DELETE FROM rt_dashboard_pins
          WHERE id = $1
          RETURNING id
          `,
          [pinId],
        );

    return res.rowCount > 0;
  }

  /**
   * List real-time dashboard pins for a project, joined with `core_tags` metadata
   * (`tag_key`, `display_name`, `unit`, `device_id`).
   *
   * @param {string} projectId
   * @param {{ groupName?: string, includeDeletedTags?: boolean }} [options]
   * @returns {Promise<Array<object>>}
   */
  async function listPins(projectId, options = {}) {
    const pid = String(projectId ?? '').trim();
    if (!pid) return [];

    const params = [pid];
    const where = ['p.project_id = $1'];

    if (!options.includeDeletedTags) {
      where.push('t.deleted_at_ms IS NULL');
    }

    const groupName = options.groupName ?? options.group_name;
    if (groupName !== undefined && groupName !== null && String(groupName).trim() !== '') {
      params.push(String(groupName).trim());
      where.push(`p.group_name = $${params.length}`);
    }

    const res = await db.query(
      `
      SELECT
        p.id,
        p.project_id,
        p.tag_id,
        p.group_name,
        p.display_order,
        p.widget_options_json,
        t.tag_key,
        t.display_name,
        t.unit,
        t.device_id
      FROM rt_dashboard_pins p
      INNER JOIN core_tags t ON t.tag_id = p.tag_id
      WHERE ${where.join(' AND ')}
      ORDER BY p.group_name ASC, p.display_order ASC, p.id ASC
      `,
      params,
    );

    return res.rows.map(mapPinRow);
  }

  return {
    addPin,
    removePin,
    listPins,
  };
}
