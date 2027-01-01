// Relational + FTS5 + Refcounted Asset Repository for the Component Library.
// Coordinates SQLite state (componentDb) with content-addressed disk blobs (assetStore).

import { randomUUID } from 'node:crypto';
import { createHttpError } from '../../_core/httpUtils.mjs';
import {
  sanitizeAndInspectSvg,
  validateAndInspectGlb,
  SERVER_OWNED_METADATA_KEYS,
} from '../domain/validators.mjs';
import { generateStarterGlb } from '../domain/glbGenerator.mjs';
import { STARTER_CATALOG_GLB_SEED_KEY } from '../domain/starterCatalog.mjs';

function nowIso() {
  return new Date().toISOString();
}

function escapeSqlLike(raw) {
  return String(raw || '')
    .replace(/\\/g, '\\\\')
    .replace(/%/g, '\\%')
    .replace(/_/g, '\\_');
}

function safeJsonParse(raw, fallback) {
  if (typeof raw !== 'string' || !raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function buildFtsMatchQuery(rawQuery) {
  const tokens = String(rawQuery || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_-]+/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 12);

  if (tokens.length === 0) return null;

  // Match all tokens with prefix matching first; single tokens use prefix match directly.
  const quoted = tokens.map((t) => `"${t.replace(/"/g, '""')}"*`);
  return {
    tokens,
    andQuery: quoted.join(' AND '),
    orQuery: quoted.join(' OR '),
  };
}

function formatAssetRef(kind, sha256, filename, bytes) {
  if (!sha256) return null;
  return {
    kind,
    sha256,
    filename: filename || null,
    bytes: Number.isFinite(Number(bytes)) ? Number(bytes) : 0,
    url: `/assets/${kind}/${sha256}`,
    mountedUrl: `/api/component-library/assets/${kind}/${sha256}`,
  };
}

/**
 * Create the Component Library repository backed by SQLite WAL + content-addressed disk store.
 *
 * @param {{ componentDb: any, assetStore: any }} deps
 */
export function createComponentRepository({ componentDb, assetStore }) {
  const { db, runInTx } = componentDb;

  // Prepared statements
  const stmtListCategories = db.prepare(`
    SELECT
      c.id, c.slug, c.name, c.description, c.sort_order, c.created_at, c.updated_at,
      COUNT(comp.id) AS component_count
    FROM component_categories c
    LEFT JOIN components comp ON comp.category_id = c.id
    GROUP BY c.id
    ORDER BY c.sort_order ASC, c.name ASC
  `);

  const stmtFindCategory = db.prepare(`
    SELECT id, slug, name, description, sort_order, created_at, updated_at
    FROM component_categories
    WHERE id = ? OR slug = ?
    LIMIT 1
  `);

  const stmtUpsertCategory = db.prepare(`
    INSERT INTO component_categories (id, slug, name, description, sort_order, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(slug) DO UPDATE SET
      name = excluded.name,
      description = excluded.description,
      sort_order = excluded.sort_order,
      updated_at = excluded.updated_at
  `);

  const stmtGetComponentByIdOrSlug = db.prepare(`
    SELECT
      c.*,
      cat.slug AS category_slug,
      cat.name AS category_name
    FROM components c
    JOIN component_categories cat ON cat.id = c.category_id
    WHERE c.id = ? OR c.slug = ?
    LIMIT 1
  `);

  const stmtGetComponentBySlug = db.prepare(`
    SELECT id, slug FROM components WHERE slug = ? LIMIT 1
  `);

  const stmtListPorts = db.prepare(`
    SELECT id, component_id, port_key, label, direction, medium, position_2d_json, position_3d_json, metadata_json, sort_order
    FROM component_ports
    WHERE component_id = ?
    ORDER BY sort_order ASC, id ASC
  `);

  const stmtListParts = db.prepare(`
    SELECT id, component_id, part_key, label, target_node, svg_element_id, animation_type, default_state, tag_role, config_json, sort_order
    FROM component_parts
    WHERE component_id = ?
    ORDER BY sort_order ASC, id ASC
  `);

  const stmtListContracts = db.prepare(`
    SELECT id, component_id, role, label, data_type, unit, required, access, match_patterns_json, default_range_json, description, sort_order
    FROM component_tag_contracts
    WHERE component_id = ?
    ORDER BY sort_order ASC, id ASC
  `);

  const stmtDeletePorts = db.prepare(`DELETE FROM component_ports WHERE component_id = ?`);
  const stmtDeleteParts = db.prepare(`DELETE FROM component_parts WHERE component_id = ?`);
  const stmtDeleteContracts = db.prepare(`DELETE FROM component_tag_contracts WHERE component_id = ?`);

  const stmtInsertPort = db.prepare(`
    INSERT INTO component_ports (
      component_id, port_key, label, direction, medium, position_2d_json, position_3d_json, metadata_json, sort_order
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const stmtInsertPart = db.prepare(`
    INSERT INTO component_parts (
      component_id, part_key, label, target_node, svg_element_id, animation_type, default_state, tag_role, config_json, sort_order
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const stmtInsertContract = db.prepare(`
    INSERT INTO component_tag_contracts (
      component_id, role, label, data_type, unit, required, access, match_patterns_json, default_range_json, description, sort_order
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const stmtInsertComponent = db.prepare(`
    INSERT INTO components (
      id, slug, name, category_id, isa_role, description, keywords_json,
      manufacturer, model_number, status, is_starter,
      default_width, default_height, default_depth,
      asset_3d_sha256, asset_3d_filename, asset_3d_bytes,
      asset_2d_sha256, asset_2d_filename, asset_2d_bytes,
      asset_thumb_sha256, asset_thumb_filename, asset_thumb_bytes,
      metadata_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const stmtUpdateComponent = db.prepare(`
    UPDATE components SET
      slug = ?,
      name = ?,
      category_id = ?,
      isa_role = ?,
      description = ?,
      keywords_json = ?,
      manufacturer = ?,
      model_number = ?,
      status = ?,
      default_width = ?,
      default_height = ?,
      default_depth = ?,
      metadata_json = ?,
      updated_at = ?
    WHERE id = ?
  `);

  const stmtDeleteComponent = db.prepare(`DELETE FROM components WHERE id = ?`);

  const stmtDeleteFts = db.prepare(`DELETE FROM components_fts WHERE component_id = ?`);
  const stmtInsertFts = db.prepare(`
    INSERT INTO components_fts (
      component_id, name, slug, description, isa_role, keywords, category_name, contract_roles
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const stmtGetAssetBlobRef = db.prepare(`
    SELECT kind, sha256, ext, mime_type, byte_length, ref_count, created_at, updated_at
    FROM asset_blobs_ref
    WHERE kind = ? AND sha256 = ?
  `);

  const stmtUpsertIncrementBlobRef = db.prepare(`
    INSERT INTO asset_blobs_ref (kind, sha256, ext, mime_type, byte_length, ref_count, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 1, ?, ?)
    ON CONFLICT(kind, sha256) DO UPDATE SET
      ref_count = asset_blobs_ref.ref_count + 1,
      updated_at = excluded.updated_at
  `);

  const stmtDecrementBlobRef = db.prepare(`
    UPDATE asset_blobs_ref
    SET ref_count = ref_count - 1, updated_at = ?
    WHERE kind = ? AND sha256 = ?
  `);

  const stmtDeleteZeroBlobRef = db.prepare(`
    DELETE FROM asset_blobs_ref
    WHERE kind = ? AND sha256 = ? AND ref_count <= 0
  `);

  const stmtGetSeedState = db.prepare(`SELECT seed_key, seeded_at, version, count FROM seed_state WHERE seed_key = ?`);
  const stmtInsertSeedState = db.prepare(`
    INSERT INTO seed_state (seed_key, seeded_at, version, count)
    VALUES (?, ?, ?, ?)
  `);
  const stmtListStartersMissingGlb = db.prepare(`
    SELECT id, slug, metadata_json
    FROM components
    WHERE is_starter = 1 AND asset_3d_sha256 IS NULL
  `);
  const stmtUpdateStarterGlb = db.prepare(`
    UPDATE components
    SET asset_3d_sha256 = ?, asset_3d_filename = ?, asset_3d_bytes = ?, metadata_json = ?, updated_at = ?
    WHERE id = ? AND asset_3d_sha256 IS NULL
  `);

  const stmtCountComponents = db.prepare(`SELECT COUNT(*) AS cnt FROM components`);
  const stmtCountCategories = db.prepare(`SELECT COUNT(*) AS cnt FROM component_categories`);
  const stmtCountAssetBlobs = db.prepare(`SELECT COUNT(*) AS cnt FROM asset_blobs_ref`);

  function hydrateRow(row, score = undefined) {
    if (!row) return null;
    const ports = stmtListPorts.all(row.id).map((p) => ({
      portKey: p.port_key,
      label: p.label,
      direction: p.direction,
      medium: p.medium,
      position2d: safeJsonParse(p.position_2d_json, null),
      position3d: safeJsonParse(p.position_3d_json, null),
      metadata: safeJsonParse(p.metadata_json, {}),
    }));

    const parts = stmtListParts.all(row.id).map((p) => ({
      partKey: p.part_key,
      label: p.label,
      targetNode: p.target_node || null,
      svgElementId: p.svg_element_id || null,
      animationType: p.animation_type,
      defaultState: p.default_state,
      tagRole: p.tag_role || null,
      config: safeJsonParse(p.config_json, {}),
    }));

    const tagContracts = stmtListContracts.all(row.id).map((t) => ({
      role: t.role,
      label: t.label,
      dataType: t.data_type,
      unit: t.unit,
      required: Boolean(t.required),
      access: t.access,
      matchPatterns: safeJsonParse(t.match_patterns_json, []),
      defaultRange: safeJsonParse(t.default_range_json, null),
      description: t.description,
    }));

    const asset3d = formatAssetRef('3d', row.asset_3d_sha256, row.asset_3d_filename, row.asset_3d_bytes);
    const asset2d = formatAssetRef('2d', row.asset_2d_sha256, row.asset_2d_filename, row.asset_2d_bytes);
    const assetThumb = formatAssetRef('thumb', row.asset_thumb_sha256, row.asset_thumb_filename, row.asset_thumb_bytes);

    const component = {
      id: row.id,
      slug: row.slug,
      name: row.name,
      categoryId: row.category_id,
      categorySlug: row.category_slug,
      categoryName: row.category_name,
      isaRole: row.isa_role,
      description: row.description,
      keywords: safeJsonParse(row.keywords_json, []),
      manufacturer: row.manufacturer,
      modelNumber: row.model_number,
      status: row.status,
      isStarter: Boolean(row.is_starter),
      defaultWidth: Number(row.default_width),
      defaultHeight: Number(row.default_height),
      defaultDepth: Number(row.default_depth),
      has3d: Boolean(asset3d),
      has2d: Boolean(asset2d),
      hasThumb: Boolean(assetThumb),
      assets: {
        '3d': asset3d,
        '2d': asset2d,
        thumb: assetThumb,
      },
      ports,
      parts,
      tagContracts,
      metadata: safeJsonParse(row.metadata_json, {}),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };

    if (score !== undefined) {
      component.searchScore = score;
    }
    return component;
  }

  function replaceChildren(componentId, { ports, parts, tagContracts }) {
    if (ports !== undefined) {
      stmtDeletePorts.run(componentId);
      ports.forEach((p, idx) => {
        stmtInsertPort.run(
          componentId,
          p.portKey,
          p.label || p.portKey,
          p.direction || 'bidirectional',
          p.medium || 'generic',
          p.position2d ? JSON.stringify(p.position2d) : null,
          p.position3d ? JSON.stringify(p.position3d) : null,
          JSON.stringify(p.metadata || {}),
          idx
        );
      });
    }

    if (parts !== undefined) {
      stmtDeleteParts.run(componentId);
      parts.forEach((p, idx) => {
        stmtInsertPart.run(
          componentId,
          p.partKey,
          p.label || p.partKey,
          p.targetNode || null,
          p.svgElementId || null,
          p.animationType || 'color',
          p.defaultState || 'idle',
          p.tagRole || null,
          JSON.stringify(p.config || {}),
          idx
        );
      });
    }

    if (tagContracts !== undefined) {
      stmtDeleteContracts.run(componentId);
      tagContracts.forEach((t, idx) => {
        stmtInsertContract.run(
          componentId,
          t.role,
          t.label || t.role,
          t.dataType || 'number',
          t.unit || '',
          t.required ? 1 : 0,
          t.access || 'read',
          JSON.stringify(t.matchPatterns || []),
          t.defaultRange ? JSON.stringify(t.defaultRange) : null,
          t.description || '',
          idx
        );
      });
    }
  }

  function syncComponentFts(componentId) {
    const row = stmtGetComponentByIdOrSlug.get(componentId, componentId);
    stmtDeleteFts.run(componentId);
    if (!row) return;

    const keywords = safeJsonParse(row.keywords_json, []);
    const contracts = stmtListContracts.all(row.id);
    const contractRolesText = contracts
      .map((c) => `${c.role} ${c.label} ${safeJsonParse(c.match_patterns_json, []).join(' ')}`)
      .join(' ');

    stmtInsertFts.run(
      row.id,
      row.name || '',
      row.slug || '',
      row.description || '',
      row.isa_role || '',
      Array.isArray(keywords) ? keywords.join(' ') : '',
      `${row.category_name || ''} ${row.category_slug || ''}`.trim(),
      contractRolesText
    );
  }

  function decrementBlobRefInTx(kind, sha256, ts) {
    if (!sha256) return null;
    const existing = stmtGetAssetBlobRef.get(kind, sha256);
    if (!existing) return null;
    stmtDecrementBlobRef.run(ts, kind, sha256);
    const updated = stmtGetAssetBlobRef.get(kind, sha256);
    if (updated && Number(updated.ref_count) <= 0) {
      stmtDeleteZeroBlobRef.run(kind, sha256);
      return { kind, sha256, ext: existing.ext };
    }
    return null;
  }

  function cleanupOrphanedBlobs(orphans) {
    const removed = [];
    for (const orphan of orphans) {
      if (!orphan) continue;
      const deletedFromDisk = assetStore.deleteBlobIfExists(orphan.kind, orphan.sha256, orphan.ext);
      removed.push({
        kind: orphan.kind,
        sha256: orphan.sha256,
        ext: orphan.ext,
        deletedFromDisk,
      });
    }
    return removed;
  }

  function resolveCategory(categoryRef) {
    if (categoryRef) {
      const cat = stmtFindCategory.get(categoryRef, categoryRef);
      if (cat) return cat;
      throw createHttpError(400, `Unknown component category "${categoryRef}".`, {
        code: 'UNKNOWN_CATEGORY',
      });
    }
    const all = stmtListCategories.all();
    if (all.length === 0) {
      throw createHttpError(500, 'No component categories exist in database.', { code: 'NO_CATEGORIES' });
    }
    return all[0];
  }

  /**
   * One-time idempotent backfill for pre-existing databases seeded before starter GLBs existed.
   * Attaches generated industrial CAD .glb assets ONLY to existing starter components
   * where asset_3d_sha256 IS NULL (never resurrects deleted starters, never overwrites custom GLBs).
   */
  function backfillStarterGlbAssetsIfNeeded({
    seedKey = STARTER_CATALOG_GLB_SEED_KEY,
    version = '2.0.0',
  } = {}) {
    const existing = stmtGetSeedState.get(seedKey);
    if (existing) {
      return { backfilled: false, reason: 'already-backfilled', count: Number(existing.count) };
    }

    const candidates = stmtListStartersMissingGlb.all();
    const prepared = [];
    for (const row of candidates) {
      const glbBuf = generateStarterGlb(row.slug);
      if (!glbBuf) continue;
      const glbInfo = validateAndInspectGlb(glbBuf);
      const stored3d = assetStore.putBlob('3d', glbBuf, { ext: 'glb' });
      prepared.push({ row, glbInfo, stored3d });
    }

    const ts = nowIso();
    let updatedCount = 0;
    runInTx(() => {
      for (const { row, glbInfo, stored3d } of prepared) {
        const currentMeta = safeJsonParse(row.metadata_json, {});
        const nextMeta = {
          ...(currentMeta && typeof currentMeta === 'object' && !Array.isArray(currentMeta) ? currentMeta : {}),
          asset3dMetrics: glbInfo.asset3dMetrics,
        };
        const res = stmtUpdateStarterGlb.run(
          stored3d.sha256,
          `${row.slug}.glb`,
          stored3d.byteLength,
          JSON.stringify(nextMeta),
          ts,
          row.id
        );
        if (Number(res?.changes || 0) > 0) {
          stmtUpsertIncrementBlobRef.run(
            '3d',
            stored3d.sha256,
            'glb',
            'model/gltf-binary',
            stored3d.byteLength,
            ts,
            ts
          );
          updatedCount++;
        }
      }
      stmtInsertSeedState.run(seedKey, ts, version, updatedCount);
    });

    return { backfilled: true, count: updatedCount };
  }

  /**
   * Seed the industrial starter catalog ONCE per seedKey.
   * Cleanly retires legacy starter IDs (is_starter = 1 only; never touches custom user components)
   * and preserves exact component metadata, dimensions, ports, parts, tag contracts, and 2D SVG blobs.
   * If a user deletes a starter component afterwards, seed_state prevents it from EVER reappearing.
   */
  function seedStarterCatalogIfEmpty({ seedKey, version, categories, components, legacyIds = [] }) {
    const existingSeed = stmtGetSeedState.get(seedKey);
    if (existingSeed) {
      return { seeded: false, reason: 'already-seeded', count: Number(existingSeed.count) };
    }

    const ts = nowIso();

    // Ensure categories exist even if custom components already exist
    runInTx(() => {
      for (const cat of categories) {
        stmtUpsertCategory.run(cat.id, cat.slug, cat.name, cat.description || '', cat.sortOrder ?? 100, ts, ts);
      }
    });

    // Prepare sanitized 2D SVG blobs (and optional 3D GLB blobs if explicitly provided) on disk before committing DB state
    const legacyIdSet = new Set(Array.isArray(legacyIds) ? legacyIds : []);
    const preparedBlobs = [];
    for (const starter of components) {
      if (!legacyIdSet.has(starter.id) && stmtGetComponentByIdOrSlug.get(starter.id, starter.slug)) continue;

      const inspected = sanitizeAndInspectSvg(starter.svg);
      const stored = assetStore.putBlob('2d', Buffer.from(inspected.sanitizedSvg, 'utf8'), { ext: 'svg' });

      const glbBuf = starter.generateGlb === true ? generateStarterGlb(starter.slug) : null;
      let glbInfo = null;
      let stored3d = null;
      if (glbBuf) {
        glbInfo = validateAndInspectGlb(glbBuf);
        stored3d = assetStore.putBlob('3d', glbBuf, { ext: 'glb' });
      }

      preparedBlobs.push({
        starter,
        inspected,
        stored,
        glbInfo,
        stored3d,
      });
    }

    const retiredOrphans = [];
    let retiredCount = 0;
    let insertedCount = 0;
    runInTx(() => {
      // Retire legacy starter components (only is_starter = 1) atomically alongside new starter insertion
      if (legacyIdSet.size > 0) {
        for (const legacyId of legacyIdSet) {
          const legacyRow = stmtGetComponentByIdOrSlug.get(legacyId, legacyId);
          if (!legacyRow || Number(legacyRow.is_starter) !== 1) continue;
          const refs = [
            { kind: '3d', sha256: legacyRow.asset_3d_sha256 },
            { kind: '2d', sha256: legacyRow.asset_2d_sha256 },
            { kind: 'thumb', sha256: legacyRow.asset_thumb_sha256 },
          ];
          stmtDeleteFts.run(legacyRow.id);
          stmtDeleteComponent.run(legacyRow.id);
          for (const ref of refs) {
            if (!ref.sha256) continue;
            const orphan = decrementBlobRefInTx(ref.kind, ref.sha256, ts);
            if (orphan) retiredOrphans.push(orphan);
          }
          retiredCount++;
        }
      }

      let seeded3dCount = 0;
      for (const { starter, inspected, stored, glbInfo, stored3d } of preparedBlobs) {
        const cat = stmtFindCategory.get(starter.categorySlug, starter.categorySlug);
        if (!cat) {
          throw new Error(`Starter category "${starter.categorySlug}" missing during seed.`);
        }

        const starterPartCount = (starter.parts || inspected.extracted.parts || []).length;
        const starterPortCount = (starter.ports || inspected.extracted.ports || []).length;
        const asset2dMetrics = {
          viewBox: inspected.viewBox || null,
          partCount: starterPartCount,
          portCount: starterPortCount,
          isa101Ready: Boolean(inspected.viewBox) && (starterPartCount > 0 || starterPortCount > 0),
        };
        const baseMeta = starter.metadata && typeof starter.metadata === 'object' && !Array.isArray(starter.metadata)
          ? starter.metadata
          : {};
        const metadataObj = {
          ...baseMeta,
          starter: true,
          standard: 'ISA-101',
          asset2dMetrics,
        };
        if (glbInfo?.asset3dMetrics) {
          metadataObj.asset3dMetrics = glbInfo.asset3dMetrics;
        }

        stmtInsertComponent.run(
          starter.id,
          starter.slug,
          starter.name,
          cat.id,
          starter.isaRole || 'generic',
          starter.description || '',
          JSON.stringify(starter.keywords || []),
          starter.manufacturer || '',
          starter.modelNumber || '',
          'active',
          1,
          starter.defaultWidth ?? 120,
          starter.defaultHeight ?? 120,
          starter.defaultDepth ?? 120,
          stored3d ? stored3d.sha256 : null,
          stored3d ? (starter.glbFilename || `${starter.slug}.glb`) : null,
          stored3d ? stored3d.byteLength : null,
          stored.sha256,
          starter.svgFilename || `${starter.slug}.svg`,
          stored.byteLength,
          null,
          null,
          null,
          JSON.stringify(metadataObj),
          ts,
          ts
        );

        stmtUpsertIncrementBlobRef.run('2d', stored.sha256, 'svg', 'image/svg+xml; charset=utf-8', stored.byteLength, ts, ts);
        if (stored3d) {
          stmtUpsertIncrementBlobRef.run('3d', stored3d.sha256, 'glb', 'model/gltf-binary', stored3d.byteLength, ts, ts);
          seeded3dCount++;
        }

        replaceChildren(starter.id, {
          ports: starter.ports || [],
          parts: starter.parts || [],
          tagContracts: starter.tagContracts || [],
        });

        syncComponentFts(starter.id);
        insertedCount++;
      }

      stmtInsertSeedState.run(seedKey, ts, version, insertedCount);
      if (!stmtGetSeedState.get(STARTER_CATALOG_GLB_SEED_KEY)) {
        stmtInsertSeedState.run(STARTER_CATALOG_GLB_SEED_KEY, ts, '2.0.0', seeded3dCount);
      }
    });

    if (retiredOrphans.length > 0) {
      cleanupOrphanedBlobs(retiredOrphans);
    }

    return { seeded: true, count: insertedCount, retiredCount };
  }

  /**
   * One-time idempotent refresh for specific already-seeded starter components (is_starter = 1 only).
   * Updates ONLY the targeted component IDs if they still exist (never resurrects deleted components,
   * never touches custom user components or any other starter component).
   */
  function refreshStarterComponentsIfNeeded({ seedKey, version = '2.1.0', components = [] }) {
    const existingSeed = stmtGetSeedState.get(seedKey);
    if (existingSeed) {
      return { refreshed: false, reason: 'already-refreshed', count: Number(existingSeed.count) };
    }

    const ts = nowIso();
    const prepared = [];
    for (const starter of components) {
      const existingRow = stmtGetComponentByIdOrSlug.get(starter.id, starter.slug);
      if (!existingRow || Number(existingRow.is_starter) !== 1) continue;
      const inspected = sanitizeAndInspectSvg(starter.svg);
      const stored = assetStore.putBlob('2d', Buffer.from(inspected.sanitizedSvg, 'utf8'), { ext: 'svg' });
      prepared.push({ existingRow, starter, inspected, stored });
    }

    const orphans = [];
    let updatedCount = 0;
    runInTx(() => {
      for (const { existingRow, starter, inspected, stored } of prepared) {
        const starterPartCount = (starter.parts || inspected.extracted.parts || []).length;
        const starterPortCount = (starter.ports || inspected.extracted.ports || []).length;
        const asset2dMetrics = {
          viewBox: inspected.viewBox || null,
          partCount: starterPartCount,
          portCount: starterPortCount,
          isa101Ready: Boolean(inspected.viewBox) && (starterPartCount > 0 || starterPortCount > 0),
        };
        const currentMeta = safeJsonParse(existingRow.metadata_json, {});
        const baseMeta = starter.metadata && typeof starter.metadata === 'object' && !Array.isArray(starter.metadata)
          ? starter.metadata
          : {};
        const nextMeta = {
          ...currentMeta,
          ...baseMeta,
          starter: true,
          standard: 'ISA-101',
          asset2dMetrics,
        };

        const oldSha = existingRow.asset_2d_sha256;
        if (oldSha && oldSha !== stored.sha256) {
          const orphan = decrementBlobRefInTx('2d', oldSha, ts);
          if (orphan) orphans.push(orphan);
        }
        if (!oldSha || oldSha !== stored.sha256) {
          stmtUpsertIncrementBlobRef.run('2d', stored.sha256, 'svg', 'image/svg+xml; charset=utf-8', stored.byteLength, ts, ts);
        }

        db.prepare(`
          UPDATE components
          SET keywords_json = ?,
              description = ?,
              asset_2d_sha256 = ?,
              asset_2d_filename = ?,
              asset_2d_bytes = ?,
              metadata_json = ?,
              updated_at = ?
          WHERE id = ? AND is_starter = 1
        `).run(
          JSON.stringify(starter.keywords || []),
          starter.description || existingRow.description || '',
          stored.sha256,
          starter.svgFilename || `${starter.slug}.svg`,
          stored.byteLength,
          JSON.stringify(nextMeta),
          ts,
          existingRow.id
        );

        replaceChildren(existingRow.id, {
          ports: starter.ports || [],
          parts: starter.parts || [],
          tagContracts: starter.tagContracts || [],
        });

        syncComponentFts(existingRow.id);
        updatedCount++;
      }

      stmtInsertSeedState.run(seedKey, ts, version, updatedCount);
    });

    if (orphans.length > 0) {
      cleanupOrphanedBlobs(orphans);
    }

    return { refreshed: true, count: updatedCount };
  }

  function listCategories() {
    return stmtListCategories.all().map((row) => ({
      id: row.id,
      slug: row.slug,
      name: row.name,
      description: row.description,
      sortOrder: Number(row.sort_order),
      componentCount: Number(row.component_count || 0),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  }

  function getComponent(idOrSlug) {
    if (!idOrSlug || typeof idOrSlug !== 'string') return null;
    const key = idOrSlug.trim();
    if (!key) return null;
    const row = stmtGetComponentByIdOrSlug.get(key, key);
    return hydrateRow(row);
  }

  /**
   * Batched lookup of components by IDs (or slugs) without any 200-item truncation limit.
   *
   * @param {string[]} ids
   */
  function getComponentsByIds(ids) {
    if (!Array.isArray(ids) || ids.length === 0) return [];
    const uniqueKeys = [...new Set(ids.filter((id) => typeof id === 'string' && id.trim()).map((id) => id.trim()))];
    if (uniqueKeys.length === 0) return [];

    const byKey = new Map();
    const BATCH_SIZE = 400; // Well below SQLite's 999 variable limit (2 bindings per key for id/slug)
    for (let i = 0; i < uniqueKeys.length; i += BATCH_SIZE) {
      const batch = uniqueKeys.slice(i, i + BATCH_SIZE);
      const placeholders = batch.map(() => '?').join(', ');
      const rows = db.prepare(`
        SELECT
          c.*,
          cat.slug AS category_slug,
          cat.name AS category_name
        FROM components c
        JOIN component_categories cat ON cat.id = c.category_id
        WHERE c.id IN (${placeholders}) OR c.slug IN (${placeholders})
      `).all(...batch, ...batch);

      for (const row of rows) {
        const hydrated = hydrateRow(row);
        byKey.set(hydrated.id, hydrated);
        byKey.set(hydrated.slug, hydrated);
      }
    }

    const seenIds = new Set();
    const ordered = [];
    for (const key of uniqueKeys) {
      const match = byKey.get(key);
      if (match && !seenIds.has(match.id)) {
        seenIds.add(match.id);
        ordered.push(match);
      }
    }
    return ordered;
  }

  function createComponent(validated) {
    const ts = nowIso();
    const id = validated.id || `cmp-${randomUUID().slice(0, 12)}`;

    const dupSlug = stmtGetComponentBySlug.get(validated.slug);
    if (dupSlug) {
      throw createHttpError(409, `Component with slug "${validated.slug}" already exists.`, {
        code: 'DUPLICATE_SLUG',
      });
    }

    const cat = resolveCategory(validated.categoryRef);

    runInTx(() => {
      stmtInsertComponent.run(
        id,
        validated.slug,
        validated.name,
        cat.id,
        validated.isaRole || 'generic',
        validated.description || '',
        JSON.stringify(validated.keywords || []),
        validated.manufacturer || '',
        validated.modelNumber || '',
        validated.status || 'active',
        0,
        validated.defaultWidth ?? 120,
        validated.defaultHeight ?? 120,
        validated.defaultDepth ?? 120,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        JSON.stringify(validated.metadata || {}),
        ts,
        ts
      );

      replaceChildren(id, {
        ports: validated.ports || [],
        parts: validated.parts || [],
        tagContracts: validated.tagContracts || [],
      });

      syncComponentFts(id);
    });

    return getComponent(id);
  }

  function updateComponent(idOrSlug, validatedPatch) {
    const existingRow = stmtGetComponentByIdOrSlug.get(idOrSlug, idOrSlug);
    if (!existingRow) {
      throw createHttpError(404, `Component "${idOrSlug}" not found.`, { code: 'COMPONENT_NOT_FOUND' });
    }

    const nextSlug = validatedPatch.slug !== undefined ? validatedPatch.slug : existingRow.slug;
    if (nextSlug !== existingRow.slug) {
      const dup = stmtGetComponentBySlug.get(nextSlug);
      if (dup && dup.id !== existingRow.id) {
        throw createHttpError(409, `Component with slug "${nextSlug}" already exists.`, {
          code: 'DUPLICATE_SLUG',
        });
      }
    }

    const nextCategoryId = validatedPatch.categoryRef !== undefined
      ? resolveCategory(validatedPatch.categoryRef).id
      : existingRow.category_id;

    let nextMetadataJson = existingRow.metadata_json;
    if (validatedPatch.metadata !== undefined) {
      const existingMeta = safeJsonParse(existingRow.metadata_json, {});
      const mergedMeta = { ...validatedPatch.metadata };
      if (existingMeta && typeof existingMeta === 'object' && !Array.isArray(existingMeta)) {
        for (const serverKey of SERVER_OWNED_METADATA_KEYS) {
          if (existingMeta[serverKey] !== undefined) {
            mergedMeta[serverKey] = existingMeta[serverKey];
          }
        }
      }
      nextMetadataJson = JSON.stringify(mergedMeta);
    }

    const ts = nowIso();
    runInTx(() => {
      stmtUpdateComponent.run(
        nextSlug,
        validatedPatch.name !== undefined ? validatedPatch.name : existingRow.name,
        nextCategoryId,
        validatedPatch.isaRole !== undefined ? validatedPatch.isaRole : existingRow.isa_role,
        validatedPatch.description !== undefined ? validatedPatch.description : existingRow.description,
        validatedPatch.keywords !== undefined ? JSON.stringify(validatedPatch.keywords) : existingRow.keywords_json,
        validatedPatch.manufacturer !== undefined ? validatedPatch.manufacturer : existingRow.manufacturer,
        validatedPatch.modelNumber !== undefined ? validatedPatch.modelNumber : existingRow.model_number,
        validatedPatch.status !== undefined ? validatedPatch.status : existingRow.status,
        validatedPatch.defaultWidth !== undefined ? validatedPatch.defaultWidth : existingRow.default_width,
        validatedPatch.defaultHeight !== undefined ? validatedPatch.defaultHeight : existingRow.default_height,
        validatedPatch.defaultDepth !== undefined ? validatedPatch.defaultDepth : existingRow.default_depth,
        nextMetadataJson,
        ts,
        existingRow.id
      );

      replaceChildren(existingRow.id, {
        ports: validatedPatch.ports,
        parts: validatedPatch.parts,
        tagContracts: validatedPatch.tagContracts,
      });

      syncComponentFts(existingRow.id);
    });

    return getComponent(existingRow.id);
  }

  /**
   * Attach a content-addressed asset to a component with refcount management
   * and optional merging of auto-extracted parts and ports.
   */
  function attachComponentAsset(idOrSlug, {
    kind,
    sha256,
    ext,
    mimeType,
    filename,
    byteLength,
    mergeParts = [],
    mergePorts = [],
    metadataPatch = null,
  }) {
    const existingRow = stmtGetComponentByIdOrSlug.get(idOrSlug, idOrSlug);
    if (!existingRow) {
      throw createHttpError(404, `Component "${idOrSlug}" not found.`, { code: 'COMPONENT_NOT_FOUND' });
    }

    const colMap = {
      '3d': { sha: 'asset_3d_sha256', name: 'asset_3d_filename', bytes: 'asset_3d_bytes' },
      '2d': { sha: 'asset_2d_sha256', name: 'asset_2d_filename', bytes: 'asset_2d_bytes' },
      thumb: { sha: 'asset_thumb_sha256', name: 'asset_thumb_filename', bytes: 'asset_thumb_bytes' },
    };
    const cols = colMap[kind];
    const oldSha = existingRow[cols.sha] || null;
    const ts = nowIso();
    const orphans = [];

    let nextMetadataJson = existingRow.metadata_json || '{}';
    if (metadataPatch && typeof metadataPatch === 'object' && !Array.isArray(metadataPatch)) {
      const currentMeta = safeJsonParse(existingRow.metadata_json, {});
      const mergedMeta = {
        ...(currentMeta && typeof currentMeta === 'object' && !Array.isArray(currentMeta) ? currentMeta : {}),
        ...metadataPatch,
      };
      nextMetadataJson = JSON.stringify(mergedMeta);
    }

    runInTx(() => {
      // Increment new blob refcount if different from old sha256
      if (oldSha !== sha256) {
        stmtUpsertIncrementBlobRef.run(kind, sha256, ext, mimeType, byteLength, ts, ts);
        if (oldSha) {
          const orphan = decrementBlobRefInTx(kind, oldSha, ts);
          if (orphan) orphans.push(orphan);
        }
      }

      db.prepare(`
        UPDATE components
        SET ${cols.sha} = ?, ${cols.name} = ?, ${cols.bytes} = ?, metadata_json = ?, updated_at = ?
        WHERE id = ?
      `).run(sha256, filename, byteLength, nextMetadataJson, ts, existingRow.id);

      // Merge extracted parts (preserving existing keys, updating missing targetNode/svgElementId, appending new)
      if (Array.isArray(mergeParts) && mergeParts.length > 0) {
        const currentParts = stmtListParts.all(existingRow.id).map((p) => ({
          partKey: p.part_key,
          label: p.label,
          targetNode: p.target_node || null,
          svgElementId: p.svg_element_id || null,
          animationType: p.animation_type,
          defaultState: p.default_state,
          tagRole: p.tag_role || null,
          config: safeJsonParse(p.config_json, {}),
        }));
        const byKey = new Map(currentParts.map((p) => [p.partKey, p]));
        for (const candidate of mergeParts) {
          const prev = byKey.get(candidate.partKey);
          if (prev) {
            if (!prev.targetNode && candidate.targetNode) prev.targetNode = candidate.targetNode;
            if (!prev.svgElementId && candidate.svgElementId) prev.svgElementId = candidate.svgElementId;
          } else {
            currentParts.push(candidate);
            byKey.set(candidate.partKey, candidate);
          }
        }
        replaceChildren(existingRow.id, { parts: currentParts });
      }

      // Merge extracted ports (preserving existing keys, filling missing 2D/3D coords, appending new)
      if (Array.isArray(mergePorts) && mergePorts.length > 0) {
        const currentPorts = stmtListPorts.all(existingRow.id).map((p) => ({
          portKey: p.port_key,
          label: p.label,
          direction: p.direction,
          medium: p.medium,
          position2d: safeJsonParse(p.position_2d_json, null),
          position3d: safeJsonParse(p.position_3d_json, null),
          metadata: safeJsonParse(p.metadata_json, {}),
        }));
        const byKey = new Map(currentPorts.map((p) => [p.portKey, p]));
        for (const candidate of mergePorts) {
          const prev = byKey.get(candidate.portKey);
          if (prev) {
            if (!prev.position2d && candidate.position2d) prev.position2d = candidate.position2d;
            if (!prev.position3d && candidate.position3d) prev.position3d = candidate.position3d;
          } else {
            currentPorts.push(candidate);
            byKey.set(candidate.portKey, candidate);
          }
        }
        replaceChildren(existingRow.id, { ports: currentPorts });
      }

      syncComponentFts(existingRow.id);
    });

    const removedOrphans = cleanupOrphanedBlobs(orphans);
    return {
      component: getComponent(existingRow.id),
      removedOrphans,
    };
  }

  /**
   * Delete a component, decrement asset blob refcounts, remove FTS5 index row,
   * and delete orphaned asset files from disk after transaction commit.
   */
  function deleteComponent(idOrSlug) {
    const existingRow = stmtGetComponentByIdOrSlug.get(idOrSlug, idOrSlug);
    if (!existingRow) {
      throw createHttpError(404, `Component "${idOrSlug}" not found.`, { code: 'COMPONENT_NOT_FOUND' });
    }

    const ts = nowIso();
    const orphans = [];

    runInTx(() => {
      const refs = [
        { kind: '3d', sha256: existingRow.asset_3d_sha256 },
        { kind: '2d', sha256: existingRow.asset_2d_sha256 },
        { kind: 'thumb', sha256: existingRow.asset_thumb_sha256 },
      ];

      stmtDeleteFts.run(existingRow.id);
      stmtDeleteComponent.run(existingRow.id);

      for (const ref of refs) {
        if (!ref.sha256) continue;
        const orphan = decrementBlobRefInTx(ref.kind, ref.sha256, ts);
        if (orphan) orphans.push(orphan);
      }
    });

    const removedAssets = cleanupOrphanedBlobs(orphans);
    return {
      deleted: true,
      id: existingRow.id,
      slug: existingRow.slug,
      removedAssets,
    };
  }

  function getAssetBlobMeta(kind, sha256) {
    const row = stmtGetAssetBlobRef.get(kind, sha256);
    if (!row) return null;
    return {
      kind: row.kind,
      sha256: row.sha256,
      ext: row.ext,
      mimeType: row.mime_type,
      byteLength: Number(row.byte_length),
      refCount: Number(row.ref_count),
    };
  }

  /**
   * Search & filter components using FTS5 BM25 ranking + LIKE substring fallback.
   */
  function searchComponents({
    q = '',
    category = '',
    isaRole = '',
    has3d,
    has2d,
    status = '',
    limit = 50,
    offset = 0,
  } = {}) {
    const safeLimit = Math.max(1, Math.min(500, Number.isInteger(Number(limit)) ? Number(limit) : 50));
    const safeOffset = Math.max(0, Number.isInteger(Number(offset)) ? Number(offset) : 0);

    const whereClauses = [];
    const filterParams = [];

    if (category && String(category).trim()) {
      const cat = String(category).trim();
      whereClauses.push('(cat.slug = ? OR cat.id = ?)');
      filterParams.push(cat, cat);
    }

    if (isaRole && String(isaRole).trim()) {
      whereClauses.push('LOWER(c.isa_role) = LOWER(?)');
      filterParams.push(String(isaRole).trim());
    }

    if (has3d === true || has3d === 'true' || has3d === '1') {
      whereClauses.push('c.asset_3d_sha256 IS NOT NULL');
    } else if (has3d === false || has3d === 'false' || has3d === '0') {
      whereClauses.push('c.asset_3d_sha256 IS NULL');
    }

    if (has2d === true || has2d === 'true' || has2d === '1') {
      whereClauses.push('c.asset_2d_sha256 IS NOT NULL');
    } else if (has2d === false || has2d === 'false' || has2d === '0') {
      whereClauses.push('c.asset_2d_sha256 IS NULL');
    }

    if (status && String(status).trim()) {
      whereClauses.push('c.status = ?');
      filterParams.push(String(status).trim().toLowerCase());
    }

    const filterSql = whereClauses.length > 0 ? `AND ${whereClauses.join(' AND ')}` : '';
    const trimmedQ = String(q || '').trim();

    // Non-query listing mode
    if (!trimmedQ) {
      const whereOnly = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
      const totalRow = db.prepare(`
        SELECT COUNT(*) AS cnt
        FROM components c
        JOIN component_categories cat ON cat.id = c.category_id
        ${whereOnly}
      `).get(...filterParams);

      const rows = db.prepare(`
        SELECT c.*, cat.slug AS category_slug, cat.name AS category_name
        FROM components c
        JOIN component_categories cat ON cat.id = c.category_id
        ${whereOnly}
        ORDER BY cat.sort_order ASC, c.name ASC
        LIMIT ? OFFSET ?
      `).all(...filterParams, safeLimit, safeOffset);

      return {
        items: rows.map((r) => hydrateRow(r)),
        total: Number(totalRow?.cnt || 0),
        limit: safeLimit,
        offset: safeOffset,
        query: '',
      };
    }

    // FTS5 ranked search + LIKE substring fallback scoring
    const ftsParsed = buildFtsMatchQuery(trimmedQ);
    const scoredMap = new Map(); // componentId -> { row, score }

    if (ftsParsed) {
      const runFtsQuery = (matchExpr, bonus) => {
        try {
          const ftsRows = db.prepare(`
            SELECT
              c.*,
              cat.slug AS category_slug,
              cat.name AS category_name,
              bm25(components_fts, 0.0, 10.0, 8.0, 2.0, 7.0, 6.0, 4.0, 4.0) AS rank
            FROM components_fts
            JOIN components c ON c.id = components_fts.component_id
            JOIN component_categories cat ON cat.id = c.category_id
            WHERE components_fts MATCH ?
            ${filterSql}
            ORDER BY rank ASC
            LIMIT 500
          `).all(matchExpr, ...filterParams);

          for (const row of ftsRows) {
            // BM25 returns negative values (more negative = better match)
            const rankScore = Math.max(0.1, -Number(row.rank || 0)) + bonus;
            const prev = scoredMap.get(row.id);
            if (!prev || rankScore > prev.score) {
              scoredMap.set(row.id, { row, score: rankScore });
            }
          }
        } catch {
          // Safe fallback to LIKE search below if query syntax has edge cases.
        }
      };

      runFtsQuery(ftsParsed.andQuery, 20);
      if (ftsParsed.tokens.length > 1) {
        runFtsQuery(ftsParsed.orQuery, 5);
      }
    }

    // Fallback LIKE matching (catches mid-word substrings, exact slugs, symbols)
    const lowerQ = trimmedQ.toLowerCase();
    const likePattern = `%${escapeSqlLike(lowerQ)}%`;
    const likeRows = db.prepare(`
      SELECT
        c.*,
        cat.slug AS category_slug,
        cat.name AS category_name
      FROM components c
      JOIN component_categories cat ON cat.id = c.category_id
      WHERE (
        LOWER(c.name) LIKE ? ESCAPE '\\'
        OR LOWER(c.slug) LIKE ? ESCAPE '\\'
        OR LOWER(c.isa_role) LIKE ? ESCAPE '\\'
        OR LOWER(c.keywords_json) LIKE ? ESCAPE '\\'
        OR LOWER(c.description) LIKE ? ESCAPE '\\'
        OR LOWER(cat.name) LIKE ? ESCAPE '\\'
      )
      ${filterSql}
      LIMIT 500
    `).all(likePattern, likePattern, likePattern, likePattern, likePattern, likePattern, ...filterParams);

    for (const row of likeRows) {
      let likeScore = 1;
      const nameL = String(row.name || '').toLowerCase();
      const slugL = String(row.slug || '').toLowerCase();
      const roleL = String(row.isa_role || '').toLowerCase();
      const kwL = String(row.keywords_json || '').toLowerCase();
      if (slugL === lowerQ || nameL === lowerQ) likeScore += 100;
      else if (slugL.includes(lowerQ) || nameL.includes(lowerQ)) likeScore += 30;
      if (roleL === lowerQ) likeScore += 40;
      else if (roleL.includes(lowerQ)) likeScore += 15;
      if (kwL.includes(lowerQ)) likeScore += 12;

      const prev = scoredMap.get(row.id);
      if (prev) {
        prev.score += likeScore;
      } else {
        scoredMap.set(row.id, { row, score: likeScore });
      }
    }

    const sorted = [...scoredMap.values()].sort(
      (a, b) => b.score - a.score || String(a.row.name).localeCompare(String(b.row.name))
    );

    const total = sorted.length;
    const pageSlice = sorted.slice(safeOffset, safeOffset + safeLimit);
    return {
      items: pageSlice.map(({ row, score }) => hydrateRow(row, Number(score.toFixed(4)))),
      total,
      limit: safeLimit,
      offset: safeOffset,
      query: trimmedQ,
    };
  }

  function getStats() {
    return {
      dbOk: componentDb.ping(),
      componentCount: Number(stmtCountComponents.get()?.cnt || 0),
      categoryCount: Number(stmtCountCategories.get()?.cnt || 0),
      assetBlobCount: Number(stmtCountAssetBlobs.get()?.cnt || 0),
    };
  }

  return {
    seedStarterCatalogIfEmpty,
    refreshStarterComponentsIfNeeded,
    backfillStarterGlbAssetsIfNeeded,
    listCategories,
    getComponent,
    getComponentsByIds,
    createComponent,
    updateComponent,
    attachComponentAsset,
    deleteComponent,
    getAssetBlobMeta,
    searchComponents,
    getStats,
  };
}
