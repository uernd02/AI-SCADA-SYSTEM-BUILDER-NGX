// Pure persistence repository for Reusable Editable Plant Templates (ngx-components.sqlite).
// Coordinates SQLite CRUD + one-time starter template seeding tracked via seed_state.

import { randomUUID } from 'node:crypto';
import { createHttpError } from '../../_core/httpUtils.mjs';

function nowIso() {
  return new Date().toISOString();
}

function safeJsonParse(raw, fallback) {
  if (typeof raw !== 'string' || !raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function escapeSqlLike(raw) {
  return String(raw || '')
    .replace(/\\/g, '\\\\')
    .replace(/%/g, '\\%')
    .replace(/_/g, '\\_');
}

/**
 * Create the Plant Templates repository backed by the Component Library SQLite WAL DB.
 *
 * @param {{ componentDb: any }} deps
 */
export function createTemplateRepository({ componentDb }) {
  const { db, runInTx } = componentDb;

  const stmtGetSeedState = db.prepare(
    `SELECT seed_key, seeded_at, version, count FROM seed_state WHERE seed_key = ?`
  );
  const stmtInsertSeedState = db.prepare(`
    INSERT INTO seed_state (seed_key, seeded_at, version, count)
    VALUES (?, ?, ?, ?)
  `);
  const stmtCountTemplates = db.prepare(`SELECT COUNT(*) AS cnt FROM plant_templates`);

  const stmtGetByIdOrSlug = db.prepare(`
    SELECT *
    FROM plant_templates
    WHERE id = ? OR slug = ?
    LIMIT 1
  `);

  const stmtGetBySlug = db.prepare(`
    SELECT id, slug FROM plant_templates WHERE slug = ? LIMIT 1
  `);

  const stmtInsertTemplate = db.prepare(`
    INSERT INTO plant_templates (
      id, slug, name, category, industry, description,
      default_view_mode, isa_profile, template_json, is_starter,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const stmtUpdateTemplate = db.prepare(`
    UPDATE plant_templates SET
      slug = ?,
      name = ?,
      category = ?,
      industry = ?,
      description = ?,
      default_view_mode = ?,
      isa_profile = ?,
      template_json = ?,
      updated_at = ?
    WHERE id = ?
  `);

  const stmtRefreshStarterTemplate = db.prepare(`
    UPDATE plant_templates SET
      name = ?,
      category = ?,
      industry = ?,
      description = ?,
      default_view_mode = ?,
      isa_profile = ?,
      template_json = ?,
      updated_at = ?
    WHERE id = ? AND is_starter = 1
  `);

  const stmtDeleteTemplate = db.prepare(`DELETE FROM plant_templates WHERE id = ?`);

  function hydrateRow(row) {
    if (!row) return null;
    const template = safeJsonParse(row.template_json, {
      canvas: { width: 1000, height: 640, gridSize: 20 },
      layers: [],
      nodes: [],
      edges: [],
      defaultLogicRules: [],
      defaultBindings: {},
    });
    const nodes = Array.isArray(template.nodes) ? template.nodes : [];
    const edges = Array.isArray(template.edges) ? template.edges : [];
    return {
      id: row.id,
      slug: row.slug,
      name: row.name,
      category: row.category,
      industry: row.industry || '',
      description: row.description || '',
      defaultViewMode: row.default_view_mode || 'split',
      isaProfile: row.isa_profile || 'isa101_high_perf',
      isStarter: Boolean(row.is_starter),
      nodeCount: nodes.length,
      edgeCount: edges.length,
      template,
      nodes,
      edges,
      layers: Array.isArray(template.layers) ? template.layers : [],
      defaultLogicRules: Array.isArray(template.defaultLogicRules) ? template.defaultLogicRules : [],
      defaultBindings: template.defaultBindings ?? {},
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  /**
   * Seed starter industrial plant templates ONCE per seedKey.
   * Cleanly retires legacy starter templates (is_starter = 1 only; never touches custom user templates).
   * Deleted starter templates will NEVER reappear on restart.
   */
  function seedStarterTemplatesIfEmpty({ seedKey, version, templates, legacyIds = [] }) {
    const existingSeed = stmtGetSeedState.get(seedKey);
    if (existingSeed) {
      return { seeded: false, reason: 'already-seeded', count: Number(existingSeed.count) };
    }

    const ts = nowIso();
    let retiredCount = 0;
    let insertedCount = 0;

    runInTx(() => {
      if (Array.isArray(legacyIds) && legacyIds.length > 0) {
        for (const legacyId of legacyIds) {
          const row = stmtGetByIdOrSlug.get(legacyId, legacyId);
          if (row && Number(row.is_starter) === 1) {
            stmtDeleteTemplate.run(row.id);
            retiredCount++;
          }
        }
      }

      for (const tpl of templates) {
        if (stmtGetByIdOrSlug.get(tpl.id, tpl.slug)) continue;
        stmtInsertTemplate.run(
          tpl.id,
          tpl.slug,
          tpl.name,
          tpl.category,
          tpl.industry || '',
          tpl.description || '',
          tpl.defaultViewMode || 'split',
          tpl.isaProfile || 'isa101_high_perf',
          JSON.stringify(tpl.template || { nodes: [], edges: [], layers: [], defaultLogicRules: [], defaultBindings: {} }),
          1,
          ts,
          ts
        );
        insertedCount++;
      }
      stmtInsertSeedState.run(seedKey, ts, version, insertedCount);
    });

    return { seeded: true, count: insertedCount, retiredCount };
  }

  /**
   * One-time idempotent refresh for starter plant templates (is_starter = 1 only).
   * Updates matching starter rows in place (never overwrites user-created custom templates
   * with is_starter = 0) and inserts missing starter rows if absent.
   */
  function refreshStarterTemplatesIfNeeded({ seedKey, version = '2.3.0', templates = [] }) {
    const existingSeed = stmtGetSeedState.get(seedKey);
    if (existingSeed) {
      return { refreshed: false, reason: 'already-refreshed', count: Number(existingSeed.count) };
    }

    const ts = nowIso();
    let updatedCount = 0;
    let insertedCount = 0;

    runInTx(() => {
      for (const tpl of templates) {
        const existing = stmtGetByIdOrSlug.get(tpl.id, tpl.slug);
        const templateJson = JSON.stringify(
          tpl.template || { nodes: [], edges: [], layers: [], defaultLogicRules: [], defaultBindings: {} }
        );

        if (existing) {
          if (Number(existing.is_starter) !== 1) continue;
          const res = stmtRefreshStarterTemplate.run(
            tpl.name,
            tpl.category,
            tpl.industry || '',
            tpl.description || '',
            tpl.defaultViewMode || 'split',
            tpl.isaProfile || 'isa101_high_perf',
            templateJson,
            ts,
            existing.id
          );
          if (Number(res?.changes || 0) > 0) {
            updatedCount++;
          }
        } else {
          stmtInsertTemplate.run(
            tpl.id,
            tpl.slug,
            tpl.name,
            tpl.category,
            tpl.industry || '',
            tpl.description || '',
            tpl.defaultViewMode || 'split',
            tpl.isaProfile || 'isa101_high_perf',
            templateJson,
            1,
            ts,
            ts
          );
          insertedCount++;
        }
      }

      const totalAffected = updatedCount + insertedCount;
      stmtInsertSeedState.run(seedKey, ts, version, totalAffected);
    });

    return {
      refreshed: true,
      count: updatedCount + insertedCount,
      updatedCount,
      insertedCount,
    };
  }

  function listTemplates({ category = '', q = '', limit = 250, offset = 0 } = {}) {
    const safeLimit = Math.max(1, Math.min(500, Number.isInteger(Number(limit)) ? Number(limit) : 250));
    const safeOffset = Math.max(0, Number.isInteger(Number(offset)) ? Number(offset) : 0);

    const whereClauses = [];
    const params = [];

    if (category && String(category).trim()) {
      whereClauses.push('LOWER(category) = LOWER(?)');
      params.push(String(category).trim());
    }

    if (q && String(q).trim()) {
      const likePattern = `%${escapeSqlLike(String(q).trim().toLowerCase())}%`;
      whereClauses.push(`(
        LOWER(name) LIKE ? ESCAPE '\\'
        OR LOWER(slug) LIKE ? ESCAPE '\\'
        OR LOWER(category) LIKE ? ESCAPE '\\'
        OR LOWER(industry) LIKE ? ESCAPE '\\'
        OR LOWER(description) LIKE ? ESCAPE '\\'
      )`);
      params.push(likePattern, likePattern, likePattern, likePattern, likePattern);
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const totalRow = db.prepare(`SELECT COUNT(*) AS cnt FROM plant_templates ${whereSql}`).get(...params);
    const rows = db.prepare(`
      SELECT *
      FROM plant_templates
      ${whereSql}
      ORDER BY is_starter DESC, name ASC
      LIMIT ? OFFSET ?
    `).all(...params, safeLimit, safeOffset);

    return {
      items: rows.map((r) => hydrateRow(r)),
      total: Number(totalRow?.cnt || 0),
      limit: safeLimit,
      offset: safeOffset,
    };
  }

  function getTemplate(idOrSlug) {
    if (!idOrSlug || typeof idOrSlug !== 'string') return null;
    const key = idOrSlug.trim();
    if (!key) return null;
    return hydrateRow(stmtGetByIdOrSlug.get(key, key));
  }

  function createTemplate(validated) {
    const ts = nowIso();
    const id = validated.id || `tpl-${randomUUID().slice(0, 12)}`;

    const dup = stmtGetBySlug.get(validated.slug);
    if (dup) {
      throw createHttpError(409, `Plant template with slug "${validated.slug}" already exists.`, {
        code: 'DUPLICATE_TEMPLATE_SLUG',
      });
    }

    runInTx(() => {
      stmtInsertTemplate.run(
        id,
        validated.slug,
        validated.name,
        validated.category,
        validated.industry || '',
        validated.description || '',
        validated.defaultViewMode || 'split',
        validated.isaProfile || 'isa101_high_perf',
        JSON.stringify(validated.template || {
          canvas: { width: 1000, height: 640, gridSize: 20 },
          layers: [],
          nodes: [],
          edges: [],
          defaultLogicRules: [],
          defaultBindings: {},
        }),
        0,
        ts,
        ts
      );
    });

    return getTemplate(id);
  }

  function updateTemplate(idOrSlug, validatedPatch) {
    const existing = stmtGetByIdOrSlug.get(idOrSlug, idOrSlug);
    if (!existing) {
      throw createHttpError(404, `Plant template "${idOrSlug}" not found.`, {
        code: 'TEMPLATE_NOT_FOUND',
      });
    }

    const nextSlug = validatedPatch.slug !== undefined ? validatedPatch.slug : existing.slug;
    if (nextSlug !== existing.slug) {
      const dup = stmtGetBySlug.get(nextSlug);
      if (dup && dup.id !== existing.id) {
        throw createHttpError(409, `Plant template with slug "${nextSlug}" already exists.`, {
          code: 'DUPLICATE_TEMPLATE_SLUG',
        });
      }
    }

    const ts = nowIso();
    runInTx(() => {
      stmtUpdateTemplate.run(
        nextSlug,
        validatedPatch.name !== undefined ? validatedPatch.name : existing.name,
        validatedPatch.category !== undefined ? validatedPatch.category : existing.category,
        validatedPatch.industry !== undefined ? validatedPatch.industry : existing.industry,
        validatedPatch.description !== undefined ? validatedPatch.description : existing.description,
        validatedPatch.defaultViewMode !== undefined ? validatedPatch.defaultViewMode : existing.default_view_mode,
        validatedPatch.isaProfile !== undefined ? validatedPatch.isaProfile : existing.isa_profile,
        validatedPatch.template !== undefined ? JSON.stringify(validatedPatch.template) : existing.template_json,
        ts,
        existing.id
      );
    });

    return getTemplate(existing.id);
  }

  function deleteTemplate(idOrSlug) {
    const existing = stmtGetByIdOrSlug.get(idOrSlug, idOrSlug);
    if (!existing) {
      throw createHttpError(404, `Plant template "${idOrSlug}" not found.`, {
        code: 'TEMPLATE_NOT_FOUND',
      });
    }

    runInTx(() => {
      stmtDeleteTemplate.run(existing.id);
    });

    return {
      deleted: true,
      id: existing.id,
      slug: existing.slug,
    };
  }

  function countTemplates() {
    return Number(stmtCountTemplates.get()?.cnt || 0);
  }

  return {
    seedStarterTemplatesIfEmpty,
    refreshStarterTemplatesIfNeeded,
    listTemplates,
    getTemplate,
    createTemplate,
    updateTemplate,
    deleteTemplate,
    countTemplates,
  };
}
