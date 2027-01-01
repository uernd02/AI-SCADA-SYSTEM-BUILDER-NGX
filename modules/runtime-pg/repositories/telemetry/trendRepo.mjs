// PostgreSQL 16 repository for trend_views and trend_pens (mod_trends).
// 100% parameterized SQL ($1, $2, ...) — zero value interpolation.

import { randomUUID } from 'node:crypto';

const TREND_MODES = Object.freeze(['single', 'multi', 'live']);
const TREND_MODE_SET = new Set(TREND_MODES);

const runInTx = (db, fn) =>
  typeof db.withTx === 'function'
    ? db.withTx(fn)
    : typeof db.withTransaction === 'function'
      ? db.withTransaction(fn)
      : fn(db);

function toNullableString(val) {
  if (val === null || val === undefined) return null;
  return String(val);
}

function mapPenRow(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    trendViewId: String(row.trend_view_id),
    tagId: Number(row.tag_id),
    colorHex: toNullableString(row.color_hex),
    yAxisGroup: String(row.y_axis_group),
    displayOrder: Number(row.display_order ?? 0),
    ...(row.tag_key !== undefined ? { tagKey: toNullableString(row.tag_key) } : {}),
    ...(row.display_name !== undefined ? { displayName: toNullableString(row.display_name) } : {}),
    ...(row.unit !== undefined ? { unit: toNullableString(row.unit) } : {}),
  };
}

function mapTrendViewRow(row, pens = []) {
  if (!row) return null;
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    name: String(row.name),
    mode: String(row.mode),
    defaultRange: String(row.default_range),
    createdByUserId: toNullableString(row.created_by_user_id),
    updatedAtMs: Number(row.updated_at_ms),
    pens,
  };
}

function normalizePenInput(pen, index) {
  if (!pen || typeof pen !== 'object') {
    throw new Error(`Invalid trend pen at index ${index}: expected an object.`);
  }
  const id = pen.id ? String(pen.id).trim() : randomUUID();
  const tagId = Number(pen.tagId ?? pen.tag_id);
  if (!Number.isInteger(tagId) || tagId <= 0) {
    throw new Error(`Trend pen at index ${index} requires a positive integer tagId.`);
  }
  const rawColor = pen.colorHex !== undefined ? pen.colorHex : pen.color_hex;
  const colorHex = rawColor === null || rawColor === undefined ? null : String(rawColor).trim();
  const yAxisGroup =
    String(pen.yAxisGroup ?? pen.y_axis_group ?? 'left').trim() || 'left';
  const rawOrder = pen.displayOrder !== undefined ? pen.displayOrder : pen.display_order;
  const displayOrder = rawOrder === undefined || rawOrder === null ? index : Number(rawOrder);
  if (!Number.isInteger(displayOrder)) {
    throw new Error(`Trend pen at index ${index} requires an integer displayOrder.`);
  }

  return { id, tagId, colorHex, yAxisGroup, displayOrder };
}

async function fetchPensForView(runner, viewId) {
  const res = await runner.query(
    `
    SELECT
      p.id,
      p.trend_view_id,
      p.tag_id,
      p.color_hex,
      p.y_axis_group,
      p.display_order,
      t.tag_key,
      t.display_name,
      t.unit
    FROM trend_pens p
    LEFT JOIN core_tags t ON t.tag_id = p.tag_id
    WHERE p.trend_view_id = $1
    ORDER BY p.display_order ASC, p.id ASC
    `,
    [viewId],
  );
  return res.rows.map(mapPenRow);
}

async function insertPens(tx, viewId, pens) {
  if (!Array.isArray(pens) || pens.length === 0) {
    return;
  }

  for (let i = 0; i < pens.length; i += 1) {
    const pen = normalizePenInput(pens[i], i);
    await tx.query(
      `
      INSERT INTO trend_pens (
        id, trend_view_id, tag_id, color_hex, y_axis_group, display_order
      ) VALUES ($1, $2, $3, $4, $5, $6)
      `,
      [pen.id, viewId, pen.tagId, pen.colorHex, pen.yAxisGroup, pen.displayOrder],
    );
  }
}

/**
 * Create Trends repository (`trend_views` and `trend_pens`).
 *
 * @param {{ query: Function, withTx?: Function }} db
 */
export function createTrendRepo(db) {
  if (!db || typeof db.query !== 'function') {
    throw new Error('createTrendRepo requires a pgPool adapter with query().');
  }

  /**
   * Create a trend view and its initial pens atomically inside a single transaction.
   */
  async function createTrendView(input) {
    if (!input || typeof input !== 'object') {
      throw new Error('createTrendView requires a payload object.');
    }

    const id = input.id ? String(input.id).trim() : randomUUID();
    const projectId = String(input.projectId ?? input.project_id ?? '').trim();
    const name = String(input.name ?? '').trim();
    const mode = String(input.mode ?? 'multi').trim();
    const defaultRange =
      String(input.defaultRange ?? input.default_range ?? '1h').trim() || '1h';
    const rawCreatedBy =
      input.createdByUserId !== undefined ? input.createdByUserId : input.created_by_user_id;
    const createdByUserId = rawCreatedBy ? String(rawCreatedBy).trim() : null;
    const updatedAtMs = Number(input.updatedAtMs ?? input.updated_at_ms ?? Date.now());
    const pens = Array.isArray(input.pens) ? input.pens : [];

    if (!projectId) throw new Error('createTrendView requires projectId.');
    if (!name) throw new Error('createTrendView requires name.');
    if (!TREND_MODE_SET.has(mode)) {
      throw new RangeError(`Invalid trend mode: must be one of ${TREND_MODES.join(', ')}.`);
    }
    if (!Number.isFinite(updatedAtMs)) {
      throw new RangeError('updatedAtMs must be a finite epoch millisecond number.');
    }

    return runInTx(db, async (tx) => {
      const viewRes = await tx.query(
        `
        INSERT INTO trend_views (
          id, project_id, name, mode, default_range, created_by_user_id, updated_at_ms
        ) VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING *
        `,
        [id, projectId, name, mode, defaultRange, createdByUserId, Math.trunc(updatedAtMs)],
      );

      await insertPens(tx, id, pens);
      const savedPens = await fetchPensForView(tx, id);
      return mapTrendViewRow(viewRes.rows[0], savedPens);
    });
  }

  /**
   * Fetch a single trend view along with its ordered pens.
   * Supports `getTrendView(projectId, viewId)` or `getTrendView(viewId)`.
   */
  async function getTrendView(projectIdOrViewId, maybeViewId) {
    let projectId = null;
    let viewId = null;

    if (maybeViewId === undefined) {
      viewId = String(projectIdOrViewId ?? '').trim();
    } else {
      projectId = String(projectIdOrViewId ?? '').trim() || null;
      viewId = String(maybeViewId ?? '').trim();
    }

    if (!viewId) return null;

    const viewRes = projectId
      ? await db.query(
          `
          SELECT *
          FROM trend_views
          WHERE project_id = $1 AND id = $2
          `,
          [projectId, viewId],
        )
      : await db.query(
          `
          SELECT *
          FROM trend_views
          WHERE id = $1
          `,
          [viewId],
        );

    const viewRow = viewRes.rows[0];
    if (!viewRow) return null;

    const pens = await fetchPensForView(db, String(viewRow.id));
    return mapTrendViewRow(viewRow, pens);
  }

  /**
   * List all trend views for a project with their ordered pens (batch-loaded in 2 queries).
   */
  async function listTrendViews(projectId) {
    const pid = String(projectId ?? '').trim();
    if (!pid) return [];

    const viewsRes = await db.query(
      `
      SELECT *
      FROM trend_views
      WHERE project_id = $1
      ORDER BY updated_at_ms DESC, name ASC, id ASC
      `,
      [pid],
    );

    if (viewsRes.rows.length === 0) {
      return [];
    }

    const viewIds = viewsRes.rows.map((r) => String(r.id));
    const pensRes = await db.query(
      `
      SELECT
        p.id,
        p.trend_view_id,
        p.tag_id,
        p.color_hex,
        p.y_axis_group,
        p.display_order,
        t.tag_key,
        t.display_name,
        t.unit
      FROM trend_pens p
      LEFT JOIN core_tags t ON t.tag_id = p.tag_id
      WHERE p.trend_view_id = ANY($1::uuid[])
      ORDER BY p.trend_view_id ASC, p.display_order ASC, p.id ASC
      `,
      [viewIds],
    );

    const pensByViewId = new Map();
    for (const penRow of pensRes.rows) {
      const mapped = mapPenRow(penRow);
      let list = pensByViewId.get(mapped.trendViewId);
      if (!list) {
        list = [];
        pensByViewId.set(mapped.trendViewId, list);
      }
      list.push(mapped);
    }

    return viewsRes.rows.map((row) =>
      mapTrendViewRow(row, pensByViewId.get(String(row.id)) || []),
    );
  }

  /**
   * Atomically replace all pens of a trend view inside a single transaction.
   * Supports `replaceTrendPens(viewId, pens)` or `replaceTrendPens(projectId, viewId, pens)`.
   */
  async function replaceTrendPens(viewIdOrProjectId, pensOrViewId, maybePens) {
    let projectId = null;
    let viewId;
    let pens;

    if (Array.isArray(pensOrViewId) && maybePens === undefined) {
      viewId = String(viewIdOrProjectId ?? '').trim();
      pens = pensOrViewId;
    } else {
      projectId = String(viewIdOrProjectId ?? '').trim() || null;
      viewId = String(pensOrViewId ?? '').trim();
      pens = Array.isArray(maybePens) ? maybePens : [];
    }

    if (!viewId) {
      throw new Error('replaceTrendPens requires viewId.');
    }
    if (!Array.isArray(pens)) {
      throw new TypeError('replaceTrendPens requires pens to be an array.');
    }

    return runInTx(db, async (tx) => {
      const existingRes = projectId
        ? await tx.query(
            `SELECT id FROM trend_views WHERE project_id = $1 AND id = $2 FOR UPDATE`,
            [projectId, viewId],
          )
        : await tx.query(
            `SELECT id FROM trend_views WHERE id = $1 FOR UPDATE`,
            [viewId],
          );

      if (existingRes.rows.length === 0) {
        throw new Error(`Trend view not found: ${viewId}`);
      }

      await tx.query(`DELETE FROM trend_pens WHERE trend_view_id = $1`, [viewId]);
      await insertPens(tx, viewId, pens);
      await tx.query(
        `UPDATE trend_views SET updated_at_ms = $2 WHERE id = $1`,
        [viewId, Date.now()],
      );

      return fetchPensForView(tx, viewId);
    });
  }

  /**
   * Delete a trend view (cascades to `trend_pens`).
   * Supports `deleteTrendView(projectId, viewId)` or `deleteTrendView(viewId)`.
   */
  async function deleteTrendView(projectIdOrViewId, maybeViewId) {
    let projectId = null;
    let viewId = null;

    if (maybeViewId === undefined) {
      viewId = String(projectIdOrViewId ?? '').trim();
    } else {
      projectId = String(projectIdOrViewId ?? '').trim() || null;
      viewId = String(maybeViewId ?? '').trim();
    }

    if (!viewId) return false;

    const res = projectId
      ? await db.query(
          `
          DELETE FROM trend_views
          WHERE project_id = $1 AND id = $2
          RETURNING id
          `,
          [projectId, viewId],
        )
      : await db.query(
          `
          DELETE FROM trend_views
          WHERE id = $1
          RETURNING id
          `,
          [viewId],
        );

    return res.rowCount > 0;
  }

  return {
    createTrendView,
    getTrendView,
    listTrendViews,
    replaceTrendPens,
    deleteTrendView,
  };
}
