// PostgreSQL 16 repository for mod_design:
// design_scenes, design_assets, design_nodes, and design_tag_bindings.
// 100% parameterized SQL ($1, $2, ...) — zero value interpolation.

import { randomUUID } from 'node:crypto';
import { ValidationError } from '../../domain/validators.mjs';

const VALID_DIMENSIONS = Object.freeze(['2d', '3d']);
const VALID_DIMENSION_SET = new Set(VALID_DIMENSIONS);

const VALID_ASSET_KINDS = Object.freeze(['glb', 'svg', 'png', 'hdr']);
const VALID_ASSET_KIND_SET = new Set(VALID_ASSET_KINDS);

const runInTx = (db, fn) => {
  if (typeof db.withTx === 'function') return db.withTx(fn);
  if (typeof db.withTransaction === 'function') return db.withTransaction(fn);
  return fn(db);
};

function toNullableString(val) {
  if (val === null || val === undefined) return null;
  return String(val);
}

function toOptionalTrimmedString(val) {
  if (val === null || val === undefined) return null;
  const trimmed = String(val).trim();
  return trimmed.length > 0 ? trimmed : null;
}

function toJsonObject(val, fieldName) {
  if (val === null || val === undefined) return {};
  if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch {
      throw new ValidationError(`${fieldName} must be a valid JSON object.`, {
        code: 'INVALID_JSON_OBJECT',
        field: fieldName,
      });
    }
    throw new ValidationError(`${fieldName} must be a JSON object.`, {
      code: 'INVALID_JSON_OBJECT',
      field: fieldName,
    });
  }
  if (typeof val === 'object' && !Array.isArray(val)) {
    return val;
  }
  throw new ValidationError(`${fieldName} must be an object.`, {
    code: 'INVALID_JSON_OBJECT',
    field: fieldName,
  });
}

function mapAssetRow(row) {
  if (!row) return null;
  return {
    sha256: String(row.sha256),
    kind: String(row.kind),
    mimeType: String(row.mime_type),
    byteSize: Number(row.byte_size),
    relativePath: String(row.relative_path),
  };
}

function mapSceneRow(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    name: String(row.name),
    dimension: String(row.dimension),
    isDefault: Boolean(row.is_default),
    viewportJson:
      row.viewport_json && typeof row.viewport_json === 'object' ? row.viewport_json : {},
    revision: Number(row.revision),
    updatedAtMs: Number(row.updated_at_ms),
  };
}

function mapBindingRow(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    nodeId: String(row.node_id),
    tagId: Number(row.tag_id),
    propertyName: String(row.property_name),
    mappingExprJson:
      row.mapping_expr_json && typeof row.mapping_expr_json === 'object'
        ? row.mapping_expr_json
        : {},
    ...(row.tag_key !== undefined ? { tagKey: toNullableString(row.tag_key) } : {}),
    ...(row.display_name !== undefined ? { displayName: toNullableString(row.display_name) } : {}),
    ...(row.unit !== undefined ? { unit: toNullableString(row.unit) } : {}),
  };
}

function mapNodeRow(row, bindings = []) {
  if (!row) return null;
  return {
    id: String(row.id),
    sceneId: String(row.scene_id),
    assetSha256: toNullableString(row.asset_sha256),
    nodeType: String(row.node_type),
    label: toNullableString(row.label),
    transformJson:
      row.transform_json && typeof row.transform_json === 'object' ? row.transform_json : {},
    styleJson: row.style_json && typeof row.style_json === 'object' ? row.style_json : {},
    ...(row.asset_kind !== undefined
      ? {
          asset: row.asset_kind
            ? {
                sha256: String(row.asset_sha256),
                kind: String(row.asset_kind),
                mimeType: String(row.asset_mime_type),
                byteSize: Number(row.asset_byte_size),
                relativePath: String(row.asset_relative_path),
              }
            : null,
        }
      : {}),
    bindings,
  };
}

function normalizeNodeInput(node, index) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) {
    throw new ValidationError(`Design node at index ${index} must be an object.`, {
      code: 'INVALID_DESIGN_NODE',
      field: `nodes[${index}]`,
    });
  }

  const id = toOptionalTrimmedString(node.id) || randomUUID();
  const rawAssetSha = node.assetSha256 !== undefined ? node.assetSha256 : node.asset_sha256;
  const assetSha256 = toOptionalTrimmedString(rawAssetSha);
  if (assetSha256 && assetSha256.length > 64) {
    throw new ValidationError(`nodes[${index}].assetSha256 must not exceed 64 characters.`, {
      code: 'INVALID_ASSET_SHA256',
      field: `nodes[${index}].assetSha256`,
    });
  }

  const nodeType = toOptionalTrimmedString(node.nodeType ?? node.node_type);
  if (!nodeType || nodeType.length > 40) {
    throw new ValidationError(
      `nodes[${index}].nodeType must be a non-empty string up to 40 characters.`,
      { code: 'INVALID_NODE_TYPE', field: `nodes[${index}].nodeType` },
    );
  }

  const rawLabel = node.label !== undefined ? node.label : null;
  const label = rawLabel === null || rawLabel === undefined ? null : String(rawLabel);
  if (label !== null && label.length > 120) {
    throw new ValidationError(`nodes[${index}].label must not exceed 120 characters.`, {
      code: 'INVALID_NODE_LABEL',
      field: `nodes[${index}].label`,
    });
  }

  const transformJson = toJsonObject(
    node.transformJson ?? node.transform_json ?? node.transform ?? {},
    `nodes[${index}].transformJson`,
  );
  const styleJson = toJsonObject(
    node.styleJson ?? node.style_json ?? node.style ?? {},
    `nodes[${index}].styleJson`,
  );

  const nestedBindings = Array.isArray(node.bindings) ? node.bindings : null;

  return {
    id,
    assetSha256,
    nodeType,
    label,
    transformJson,
    styleJson,
    nestedBindings,
  };
}

function normalizeBindingInput(binding, index, fallbackNodeId = null) {
  if (!binding || typeof binding !== 'object' || Array.isArray(binding)) {
    throw new ValidationError(`Design tag binding at index ${index} must be an object.`, {
      code: 'INVALID_TAG_BINDING',
      field: `bindings[${index}]`,
    });
  }

  const id = toOptionalTrimmedString(binding.id) || randomUUID();
  const nodeId = toOptionalTrimmedString(binding.nodeId ?? binding.node_id) || fallbackNodeId;
  if (!nodeId) {
    throw new ValidationError(`bindings[${index}].nodeId is required.`, {
      code: 'MISSING_NODE_ID',
      field: `bindings[${index}].nodeId`,
    });
  }

  const tagId = Number(binding.tagId ?? binding.tag_id);
  if (!Number.isInteger(tagId) || tagId <= 0) {
    throw new ValidationError(`bindings[${index}].tagId must be a positive integer.`, {
      code: 'INVALID_TAG_ID',
      field: `bindings[${index}].tagId`,
    });
  }

  const propertyName = toOptionalTrimmedString(binding.propertyName ?? binding.property_name);
  if (!propertyName || propertyName.length > 40) {
    throw new ValidationError(
      `bindings[${index}].propertyName must be a non-empty string up to 40 characters.`,
      { code: 'INVALID_PROPERTY_NAME', field: `bindings[${index}].propertyName` },
    );
  }

  const mappingExprJson = toJsonObject(
    binding.mappingExprJson ?? binding.mapping_expr_json ?? binding.mappingExpr ?? {},
    `bindings[${index}].mappingExprJson`,
  );

  return {
    id,
    nodeId,
    tagId,
    propertyName,
    mappingExprJson,
  };
}

async function fetchSceneFullWithRunner(runner, projectId, sceneId) {
  const sceneRes = projectId
    ? await runner.query(
        `
        SELECT *
        FROM design_scenes
        WHERE project_id = $1 AND id = $2
        `,
        [projectId, sceneId],
      )
    : await runner.query(
        `
        SELECT *
        FROM design_scenes
        WHERE id = $1
        `,
        [sceneId],
      );

  const sceneRow = sceneRes.rows[0];
  if (!sceneRow) return null;

  const resolvedSceneId = String(sceneRow.id);

  const nodesRes = await runner.query(
    `
    SELECT
      n.id,
      n.scene_id,
      n.asset_sha256,
      n.node_type,
      n.label,
      n.transform_json,
      n.style_json,
      a.kind AS asset_kind,
      a.mime_type AS asset_mime_type,
      a.byte_size AS asset_byte_size,
      a.relative_path AS asset_relative_path
    FROM design_nodes n
    LEFT JOIN design_assets a ON a.sha256 = n.asset_sha256
    WHERE n.scene_id = $1
    ORDER BY n.id ASC
    `,
    [resolvedSceneId],
  );

  const nodeIds = nodesRes.rows.map((r) => String(r.id));
  let mappedBindings = [];
  const bindingsByNodeId = new Map();

  if (nodeIds.length > 0) {
    const bindingsRes = await runner.query(
      `
      SELECT
        b.id,
        b.node_id,
        b.tag_id,
        b.property_name,
        b.mapping_expr_json,
        t.tag_key,
        t.display_name,
        t.unit
      FROM design_tag_bindings b
      LEFT JOIN core_tags t ON t.tag_id = b.tag_id
      WHERE b.node_id = ANY($1::uuid[])
      ORDER BY b.node_id ASC, b.property_name ASC, b.id ASC
      `,
      [nodeIds],
    );

    mappedBindings = bindingsRes.rows.map(mapBindingRow);
    for (const binding of mappedBindings) {
      let list = bindingsByNodeId.get(binding.nodeId);
      if (!list) {
        list = [];
        bindingsByNodeId.set(binding.nodeId, list);
      }
      list.push(binding);
    }
  }

  const mappedNodes = nodesRes.rows.map((row) =>
    mapNodeRow(row, bindingsByNodeId.get(String(row.id)) || []),
  );

  return {
    ...mapSceneRow(sceneRow),
    nodes: mappedNodes,
    bindings: mappedBindings,
  };
}

/**
 * Create 2D/3D Design & HMI Canvas repository (`mod_design`).
 *
 * @param {{ query: Function, withTx?: Function, withTransaction?: Function }} db
 */
export function createDesignRepo(db) {
  if (!db || typeof db.query !== 'function') {
    throw new Error('createDesignRepo requires a pgPool adapter with query().');
  }

  /**
   * Insert or update a deduplicated design asset by SHA-256 content hash.
   */
  async function upsertAsset(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new ValidationError('upsertAsset requires an asset payload object.', {
        code: 'INVALID_ASSET_PAYLOAD',
        field: 'input',
      });
    }

    const sha256 = toOptionalTrimmedString(input.sha256);
    if (!sha256 || sha256.length > 64) {
      throw new ValidationError('sha256 must be a non-empty string up to 64 characters.', {
        code: 'INVALID_SHA256',
        field: 'sha256',
      });
    }

    const kind = toOptionalTrimmedString(input.kind);
    if (!kind || !VALID_ASSET_KIND_SET.has(kind)) {
      throw new ValidationError(
        `kind must be one of: ${VALID_ASSET_KINDS.join(', ')}`,
        { code: 'INVALID_ASSET_KIND', field: 'kind' },
      );
    }

    const mimeType = toOptionalTrimmedString(input.mimeType ?? input.mime_type);
    if (!mimeType || mimeType.length > 80) {
      throw new ValidationError('mimeType must be a non-empty string up to 80 characters.', {
        code: 'INVALID_MIME_TYPE',
        field: 'mimeType',
      });
    }

    const rawByteSize = input.byteSize !== undefined ? input.byteSize : input.byte_size;
    const byteSize = Number(rawByteSize);
    if (!Number.isInteger(byteSize) || byteSize < 0) {
      throw new ValidationError('byteSize must be a non-negative integer.', {
        code: 'INVALID_BYTE_SIZE',
        field: 'byteSize',
      });
    }

    const relativePath = toOptionalTrimmedString(input.relativePath ?? input.relative_path);
    if (!relativePath || relativePath.length > 260) {
      throw new ValidationError('relativePath must be a non-empty string up to 260 characters.', {
        code: 'INVALID_RELATIVE_PATH',
        field: 'relativePath',
      });
    }

    const res = await db.query(
      `
      INSERT INTO design_assets (sha256, kind, mime_type, byte_size, relative_path)
      VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (sha256) DO UPDATE SET
        kind = EXCLUDED.kind,
        mime_type = EXCLUDED.mime_type,
        byte_size = EXCLUDED.byte_size,
        relative_path = EXCLUDED.relative_path
      RETURNING *
      `,
      [sha256, kind, mimeType, byteSize, relativePath],
    );

    return mapAssetRow(res.rows[0]);
  }

  /**
   * Fetch a design asset record by SHA-256 hash.
   */
  async function getAsset(sha256) {
    const hash = toOptionalTrimmedString(sha256);
    if (!hash) return null;

    const res = await db.query(
      `SELECT * FROM design_assets WHERE sha256 = $1`,
      [hash],
    );
    return mapAssetRow(res.rows[0]);
  }

  /**
   * Create a new 2D or 3D design scene for a project.
   */
  async function createScene(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new ValidationError('createScene requires a scene payload object.', {
        code: 'INVALID_SCENE_PAYLOAD',
        field: 'input',
      });
    }

    const id = toOptionalTrimmedString(input.id) || randomUUID();
    const projectId = toOptionalTrimmedString(input.projectId ?? input.project_id);
    if (!projectId) {
      throw new ValidationError('createScene requires projectId.', {
        code: 'MISSING_PROJECT_ID',
        field: 'projectId',
      });
    }

    const name = toOptionalTrimmedString(input.name);
    if (!name || name.length > 160) {
      throw new ValidationError('name must be a non-empty string up to 160 characters.', {
        code: 'INVALID_SCENE_NAME',
        field: 'name',
      });
    }

    const dimension = toOptionalTrimmedString(input.dimension ?? '2d');
    if (!dimension || !VALID_DIMENSION_SET.has(dimension)) {
      throw new ValidationError(
        `dimension must be one of: ${VALID_DIMENSIONS.join(', ')}`,
        { code: 'INVALID_DIMENSION', field: 'dimension' },
      );
    }

    const rawIsDefault = input.isDefault !== undefined ? input.isDefault : input.is_default;
    const isDefault = Boolean(rawIsDefault ?? false);

    const viewportJson = toJsonObject(
      input.viewportJson ?? input.viewport_json ?? input.viewport ?? {},
      'viewportJson',
    );

    const revision = input.revision !== undefined ? Number(input.revision) : 1;
    if (!Number.isInteger(revision) || revision <= 0) {
      throw new ValidationError('revision must be a positive integer.', {
        code: 'INVALID_REVISION',
        field: 'revision',
      });
    }

    const updatedAtMs = Number(input.updatedAtMs ?? input.updated_at_ms ?? Date.now());
    if (!Number.isFinite(updatedAtMs)) {
      throw new ValidationError('updatedAtMs must be a finite epoch millisecond number.', {
        code: 'INVALID_UPDATED_AT_MS',
        field: 'updatedAtMs',
      });
    }

    const res = await db.query(
      `
      INSERT INTO design_scenes (
        id, project_id, name, dimension, is_default, viewport_json, revision, updated_at_ms
      ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)
      RETURNING *
      `,
      [
        id,
        projectId,
        name,
        dimension,
        isDefault,
        JSON.stringify(viewportJson),
        revision,
        Math.trunc(updatedAtMs),
      ],
    );

    return mapSceneRow(res.rows[0]);
  }

  /**
   * Fetch a design scene with all its nodes and tag bindings.
   * Supports `getSceneFull(projectId, sceneId)` or `getSceneFull(sceneId)`.
   */
  async function getSceneFull(projectIdOrSceneId, maybeSceneId) {
    let projectId = null;
    let sceneId = null;

    if (maybeSceneId === undefined) {
      sceneId = toOptionalTrimmedString(projectIdOrSceneId);
    } else {
      projectId = toOptionalTrimmedString(projectIdOrSceneId);
      sceneId = toOptionalTrimmedString(maybeSceneId);
    }

    if (!sceneId) return null;
    return fetchSceneFullWithRunner(db, projectId, sceneId);
  }

  /**
   * List all design scenes for a project (optionally filtered by dimension).
   */
  async function listScenes(projectId, filter = {}) {
    const pid = toOptionalTrimmedString(projectId);
    if (!pid) return [];

    const params = [pid];
    const where = ['project_id = $1'];

    if (filter && typeof filter === 'object' && filter.dimension !== undefined && filter.dimension !== null) {
      const dimension = toOptionalTrimmedString(filter.dimension);
      if (!dimension || !VALID_DIMENSION_SET.has(dimension)) {
        throw new ValidationError(
          `dimension filter must be one of: ${VALID_DIMENSIONS.join(', ')}`,
          { code: 'INVALID_DIMENSION', field: 'dimension' },
        );
      }
      params.push(dimension);
      where.push(`dimension = $${params.length}`);
    }

    const res = await db.query(
      `
      SELECT *
      FROM design_scenes
      WHERE ${where.join(' AND ')}
      ORDER BY is_default DESC, updated_at_ms DESC, name ASC, id ASC
      `,
      params,
    );

    return res.rows.map(mapSceneRow);
  }

  /**
   * Atomically replace all nodes and tag bindings for a scene in a single transaction,
   * incrementing the scene revision and updating `updated_at_ms`.
   */
  async function saveSceneGraph(projectId, sceneId, graph = {}) {
    const pid = toOptionalTrimmedString(projectId);
    const sid = toOptionalTrimmedString(sceneId);
    if (!pid) {
      throw new ValidationError('saveSceneGraph requires projectId.', {
        code: 'MISSING_PROJECT_ID',
        field: 'projectId',
      });
    }
    if (!sid) {
      throw new ValidationError('saveSceneGraph requires sceneId.', {
        code: 'MISSING_SCENE_ID',
        field: 'sceneId',
      });
    }
    if (!graph || typeof graph !== 'object' || Array.isArray(graph)) {
      throw new ValidationError('saveSceneGraph requires a graph object { nodes, bindings }.', {
        code: 'INVALID_SCENE_GRAPH',
        field: 'graph',
      });
    }

    const rawNodes = graph.nodes ?? [];
    if (!Array.isArray(rawNodes)) {
      throw new ValidationError('saveSceneGraph requires nodes to be an array.', {
        code: 'INVALID_NODES_ARRAY',
        field: 'nodes',
      });
    }

    const hasTopLevelBindings = graph.bindings !== undefined;
    if (hasTopLevelBindings && !Array.isArray(graph.bindings)) {
      throw new ValidationError('saveSceneGraph requires bindings to be an array when provided.', {
        code: 'INVALID_BINDINGS_ARRAY',
        field: 'bindings',
      });
    }

    const normalizedNodes = rawNodes.map((node, idx) => normalizeNodeInput(node, idx));
    const nodeIdSet = new Set();
    for (const node of normalizedNodes) {
      if (nodeIdSet.has(node.id)) {
        throw new ValidationError(`Duplicate node id "${node.id}" in scene graph.`, {
          code: 'DUPLICATE_NODE_ID',
          field: 'nodes',
        });
      }
      nodeIdSet.add(node.id);
    }

    const normalizedBindings = [];
    if (hasTopLevelBindings) {
      for (let i = 0; i < graph.bindings.length; i += 1) {
        normalizedBindings.push(normalizeBindingInput(graph.bindings[i], i));
      }
    } else {
      let bindingIdx = 0;
      for (const node of normalizedNodes) {
        if (node.nestedBindings) {
          for (const rawBinding of node.nestedBindings) {
            normalizedBindings.push(normalizeBindingInput(rawBinding, bindingIdx, node.id));
            bindingIdx += 1;
          }
        }
      }
    }

    for (let i = 0; i < normalizedBindings.length; i += 1) {
      const binding = normalizedBindings[i];
      if (!nodeIdSet.has(binding.nodeId)) {
        throw new ValidationError(
          `bindings[${i}].nodeId "${binding.nodeId}" does not match any node in the scene graph.`,
          { code: 'UNKNOWN_BINDING_NODE_ID', field: `bindings[${i}].nodeId` },
        );
      }
    }

    const hasViewportPatch =
      graph.viewportJson !== undefined || graph.viewport_json !== undefined;
    const viewportJson = hasViewportPatch
      ? toJsonObject(graph.viewportJson ?? graph.viewport_json, 'viewportJson')
      : null;

    const updatedAtMs = Number(graph.updatedAtMs ?? graph.updated_at_ms ?? Date.now());
    if (!Number.isFinite(updatedAtMs)) {
      throw new ValidationError('updatedAtMs must be a finite epoch millisecond number.', {
        code: 'INVALID_UPDATED_AT_MS',
        field: 'updatedAtMs',
      });
    }

    return runInTx(db, async (tx) => {
      const existingRes = await tx.query(
        `
        SELECT id
        FROM design_scenes
        WHERE project_id = $1 AND id = $2
        FOR UPDATE
        `,
        [pid, sid],
      );

      if (existingRes.rows.length === 0) {
        throw new Error(`Design scene not found: ${sid}`);
      }

      // Deleting scene nodes cascades to design_tag_bindings via ON DELETE CASCADE.
      await tx.query(`DELETE FROM design_nodes WHERE scene_id = $1`, [sid]);

      for (const node of normalizedNodes) {
        await tx.query(
          `
          INSERT INTO design_nodes (
            id, scene_id, asset_sha256, node_type, label, transform_json, style_json
          ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb)
          `,
          [
            node.id,
            sid,
            node.assetSha256,
            node.nodeType,
            node.label,
            JSON.stringify(node.transformJson),
            JSON.stringify(node.styleJson),
          ],
        );
      }

      for (const binding of normalizedBindings) {
        await tx.query(
          `
          INSERT INTO design_tag_bindings (
            id, node_id, tag_id, property_name, mapping_expr_json
          ) VALUES ($1, $2, $3, $4, $5::jsonb)
          `,
          [
            binding.id,
            binding.nodeId,
            binding.tagId,
            binding.propertyName,
            JSON.stringify(binding.mappingExprJson),
          ],
        );
      }

      if (hasViewportPatch) {
        await tx.query(
          `
          UPDATE design_scenes
          SET viewport_json = $3::jsonb,
              revision = revision + 1,
              updated_at_ms = $4
          WHERE project_id = $1 AND id = $2
          `,
          [pid, sid, JSON.stringify(viewportJson), Math.trunc(updatedAtMs)],
        );
      } else {
        await tx.query(
          `
          UPDATE design_scenes
          SET revision = revision + 1,
              updated_at_ms = $3
          WHERE project_id = $1 AND id = $2
          `,
          [pid, sid, Math.trunc(updatedAtMs)],
        );
      }

      return fetchSceneFullWithRunner(tx, pid, sid);
    });
  }

  /**
   * Delete a design scene (cascades to `design_nodes` and `design_tag_bindings`).
   * Supports `deleteScene(projectId, sceneId)` or `deleteScene(sceneId)`.
   */
  async function deleteScene(projectIdOrSceneId, maybeSceneId) {
    let projectId = null;
    let sceneId = null;

    if (maybeSceneId === undefined) {
      sceneId = toOptionalTrimmedString(projectIdOrSceneId);
    } else {
      projectId = toOptionalTrimmedString(projectIdOrSceneId);
      sceneId = toOptionalTrimmedString(maybeSceneId);
    }

    if (!sceneId) return false;

    const res = projectId
      ? await db.query(
          `
          DELETE FROM design_scenes
          WHERE project_id = $1 AND id = $2
          RETURNING id
          `,
          [projectId, sceneId],
        )
      : await db.query(
          `
          DELETE FROM design_scenes
          WHERE id = $1
          RETURNING id
          `,
          [sceneId],
        );

    return res.rowCount > 0;
  }

  return {
    upsertAsset,
    getAsset,
    createScene,
    getSceneFull,
    listScenes,
    saveSceneGraph,
    deleteScene,
  };
}
