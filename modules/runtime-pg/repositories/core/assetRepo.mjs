// PostgreSQL 16 repository for core_asset_nodes (ISA-95 hierarchy).
// 100% parameterized SQL ($1, $2, ...) — zero value interpolation.

import { randomUUID } from 'node:crypto';

const runInTx = (db, fn) => (typeof db.withTx === 'function' ? db.withTx(fn) : fn(db));

function mapAssetNodeRow(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    parentId: row.parent_id !== null && row.parent_id !== undefined ? String(row.parent_id) : null,
    nodeType: String(row.node_type),
    nodeCode: String(row.node_code),
    nodePath: String(row.node_path),
    name: String(row.name),
    displayOrder: Number(row.display_order ?? 0),
    deletedAtMs: row.deleted_at_ms !== null && row.deleted_at_ms !== undefined ? Number(row.deleted_at_ms) : null,
  };
}

function normalizeNodeCode(raw) {
  const code = String(raw ?? '').trim();
  if (!code) {
    throw new Error('Asset nodeCode must be a non-empty string.');
  }
  if (code.includes('/')) {
    throw new Error('Asset nodeCode must not contain "/" characters.');
  }
  return code;
}

/**
 * Create Core Asset Hierarchy repository.
 *
 * @param {{ query: Function, withTx?: Function }} db
 */
export function createAssetRepo(db) {
  if (!db || typeof db.query !== 'function') {
    throw new Error('createAssetRepo requires a pgPool adapter with query().');
  }

  async function createAssetNode(input) {
    if (!input || typeof input !== 'object') {
      throw new Error('createAssetNode requires a node payload object.');
    }

    const id = input.id ? String(input.id).trim() : randomUUID();
    const projectId = String(input.projectId ?? input.project_id ?? '').trim();
    const parentIdRaw = input.parentId !== undefined ? input.parentId : input.parent_id;
    const parentId = parentIdRaw ? String(parentIdRaw).trim() : null;
    const nodeType = String(input.nodeType ?? input.node_type ?? '').trim();
    const nodeCode = normalizeNodeCode(input.nodeCode ?? input.node_code);
    const name = String(input.name ?? '').trim();
    const displayOrder = Number(input.displayOrder ?? input.display_order ?? 0);

    if (!projectId) throw new Error('createAssetNode requires projectId.');
    if (!nodeType) throw new Error('createAssetNode requires nodeType.');
    if (!name) throw new Error('createAssetNode requires name.');

    return runInTx(db, async (tx) => {
      let nodePath;
      if (parentId) {
        const parentRes = await tx.query(
          `
          SELECT id, node_path, deleted_at_ms
          FROM core_asset_nodes
          WHERE project_id = $1 AND id = $2
          FOR SHARE
          `,
          [projectId, parentId],
        );
        const parent = parentRes.rows[0];
        if (!parent || parent.deleted_at_ms !== null) {
          throw new Error(`Parent asset node not found or deleted: ${parentId}`);
        }
        nodePath = `${parent.node_path}/${nodeCode}`;
      } else {
        nodePath = `/${nodeCode}`;
      }

      const res = await tx.query(
        `
        INSERT INTO core_asset_nodes (
          id, project_id, parent_id, node_type, node_code, node_path, name, display_order
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING *
        `,
        [id, projectId, parentId, nodeType, nodeCode, nodePath, name, displayOrder],
      );
      return mapAssetNodeRow(res.rows[0]);
    });
  }

  async function listAssetNodes(projectId, options = {}) {
    const pid = String(projectId ?? '').trim();
    if (!pid) return [];

    const params = [pid];
    const where = ['project_id = $1'];

    if (!options.includeDeleted) {
      where.push('deleted_at_ms IS NULL');
    }
    if (options.parentId !== undefined) {
      if (options.parentId === null) {
        where.push('parent_id IS NULL');
      } else {
        params.push(String(options.parentId));
        where.push(`parent_id = $${params.length}`);
      }
    }
    if (options.nodeType) {
      params.push(String(options.nodeType));
      where.push(`node_type = $${params.length}`);
    }
    if (options.pathPrefix) {
      const prefix = String(options.pathPrefix);
      const prefixWithSlash = prefix.endsWith('/') ? prefix : `${prefix}/`;
      params.push(prefix, prefixWithSlash);
      const exactIdx = params.length - 1;
      const childIdx = params.length;
      where.push(`(node_path = $${exactIdx} OR LEFT(node_path, LENGTH($${childIdx})) = $${childIdx})`);
    }

    const res = await db.query(
      `
      SELECT *
      FROM core_asset_nodes
      WHERE ${where.join(' AND ')}
      ORDER BY node_path ASC, display_order ASC, name ASC
      `,
      params,
    );
    return res.rows.map(mapAssetNodeRow);
  }

  async function getAssetAncestors(projectId, nodeId) {
    const pid = String(projectId ?? '').trim();
    const nid = String(nodeId ?? '').trim();
    if (!pid || !nid) return [];

    const res = await db.query(
      `
      WITH RECURSIVE ancestors AS (
        SELECT n.*, 0 AS depth
        FROM core_asset_nodes n
        WHERE n.project_id = $1 AND n.id = $2
        UNION ALL
        SELECT p.*, a.depth + 1 AS depth
        FROM core_asset_nodes p
        INNER JOIN ancestors a ON p.id = a.parent_id
        WHERE p.project_id = $1
      )
      SELECT id, project_id, parent_id, node_type, node_code, node_path, name, display_order, deleted_at_ms
      FROM ancestors
      ORDER BY depth DESC
      `,
      [pid, nid],
    );
    return res.rows.map(mapAssetNodeRow);
  }

  async function renameAssetNodeAtomic(projectId, nodeId, { nodeCode, node_code, name } = {}) {
    const pid = String(projectId ?? '').trim();
    const nid = String(nodeId ?? '').trim();
    if (!pid || !nid) {
      throw new Error('renameAssetNodeAtomic requires projectId and nodeId.');
    }

    return runInTx(db, async (tx) => {
      const curRes = await tx.query(
        `
        SELECT *
        FROM core_asset_nodes
        WHERE project_id = $1 AND id = $2 AND deleted_at_ms IS NULL
        FOR UPDATE
        `,
        [pid, nid],
      );
      const current = curRes.rows[0];
      if (!current) {
        throw new Error(`Active asset node not found: ${nid}`);
      }

      const rawCode = nodeCode !== undefined ? nodeCode : node_code;
      const nextCode = rawCode !== undefined ? normalizeNodeCode(rawCode) : String(current.node_code);
      const nextName = name !== undefined ? String(name).trim() : String(current.name);
      if (!nextName) {
        throw new Error('Asset node name must be a non-empty string.');
      }

      let newPath;
      if (current.parent_id) {
        const parentRes = await tx.query(
          `
          SELECT node_path
          FROM core_asset_nodes
          WHERE project_id = $1 AND id = $2
          FOR SHARE
          `,
          [pid, current.parent_id],
        );
        const parent = parentRes.rows[0];
        if (!parent) {
          throw new Error(`Parent asset node not found: ${current.parent_id}`);
        }
        newPath = `${parent.node_path}/${nextCode}`;
      } else {
        newPath = `/${nextCode}`;
      }

      const oldPath = String(current.node_path);
      const updRes = await tx.query(
        `
        UPDATE core_asset_nodes
        SET node_code = $1,
            node_path = $2,
            name = $3
        WHERE project_id = $4 AND id = $5
        RETURNING *
        `,
        [nextCode, newPath, nextName, pid, nid],
      );

      let updatedDescendantsCount = 0;
      if (newPath !== oldPath) {
        const oldPrefix = `${oldPath}/`;
        const descRes = await tx.query(
          `
          UPDATE core_asset_nodes
          SET node_path = $1 || SUBSTRING(node_path FROM LENGTH($2) + 1)
          WHERE project_id = $3
            AND id <> $4
            AND LEFT(node_path, LENGTH($5)) = $5
          `,
          [newPath, oldPath, pid, nid, oldPrefix],
        );
        updatedDescendantsCount = Number(descRes.rowCount ?? 0);
      }

      return {
        ...mapAssetNodeRow(updRes.rows[0]),
        updatedDescendantsCount,
      };
    });
  }

  async function softDeleteAssetNode(projectId, nodeId, deletedAtMs = Date.now()) {
    const pid = String(projectId ?? '').trim();
    const nid = String(nodeId ?? '').trim();
    if (!pid || !nid) return null;

    return runInTx(db, async (tx) => {
      const childCheck = await tx.query(
        `
        SELECT 1
        FROM core_asset_nodes
        WHERE project_id = $1 AND parent_id = $2 AND deleted_at_ms IS NULL
        LIMIT 1
        `,
        [pid, nid],
      );
      if (childCheck.rows.length > 0) {
        throw new Error(`Cannot soft-delete asset node ${nid}: active child nodes exist.`);
      }

      const res = await tx.query(
        `
        UPDATE core_asset_nodes
        SET deleted_at_ms = $3
        WHERE project_id = $1 AND id = $2 AND deleted_at_ms IS NULL
        RETURNING *
        `,
        [pid, nid, Number(deletedAtMs)],
      );
      return mapAssetNodeRow(res.rows[0]);
    });
  }

  return {
    createAssetNode,
    listAssetNodes,
    getAssetAncestors,
    renameAssetNodeAtomic,
    softDeleteAssetNode,
  };
}
