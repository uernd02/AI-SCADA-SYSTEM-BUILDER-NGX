// SQLite persistence repository for Build Design (2D/3D Studio).
// Strictly handles storage/queries/transactions; zero HTTP or business-policy logic.

import { randomUUID } from 'node:crypto';
import { createHttpError } from '../../_core/httpUtils.mjs';
import {
  MAX_BINDINGS,
  MAX_EDGES,
  MAX_NODES,
  MAX_REVISIONS_PER_SCENE,
  MAX_RULES_PER_NODE,
  MAX_ZONES_PER_SCENE,
  normalizeDeviceIds,
  normalizeMainViewMode,
} from '../domain/contracts.mjs';

function safeJsonParse(raw, fallback) {
  if (typeof raw !== 'string' || !raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function nowIso() {
  return new Date().toISOString();
}

function mapSceneRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    isaProfile: row.isa_profile,
    viewMode: row.view_mode || 'split',
    mainViewMode: normalizeMainViewMode(row.main_view_mode, 'cards'),
    gridConfig: safeJsonParse(row.grid_config_json, {}),
    activeRevision: Number(row.active_revision ?? 1),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapZoneRow(row) {
  if (!row) return null;
  return {
    zoneId: row.zone_id,
    sceneId: row.scene_id,
    layerId: row.layer_id ?? null,
    zoneKey: row.zone_key,
    name: row.name,
    zoneOrder: Number(row.zone_order ?? 0),
    publishedToMain: Number(row.published_to_main ?? 0) === 1,
    mainPos2d: safeJsonParse(row.main_pos2d_json, {}),
    mainTransform3d: safeJsonParse(row.main_transform3d_json, {}),
    cardConfig: safeJsonParse(row.card_config_json, { kpis: [] }),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapInterlinkRow(row) {
  if (!row) return null;
  return {
    linkId: row.link_id,
    sceneId: row.scene_id,
    fromZoneId: row.from_zone_id,
    toZoneId: row.to_zone_id,
    medium: row.medium || 'fluid',
    label: row.label ?? '',
    createdAt: row.created_at,
  };
}

function mapAlarmAckRow(row) {
  if (!row) return null;
  return {
    sceneId: row.scene_id,
    alarmKey: row.alarm_key,
    ackedBy: row.acked_by || 'operator',
    ackedAt: row.acked_at,
  };
}

function mapLayerRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    sceneId: row.scene_id,
    layerKey: row.layer_key,
    name: row.name,
    elevationM: Number(row.elevation_m ?? 0),
    visible: Number(row.visible ?? 1) === 1,
    sortOrder: Number(row.sort_order ?? 0),
  };
}

function mapNodeRow(row) {
  if (!row) return null;
  const parsedDeviceIds = safeJsonParse(row.device_ids_json, null);
  const deviceIds = normalizeDeviceIds(
    Array.isArray(parsedDeviceIds) ? parsedDeviceIds : null,
    row.device_id ?? null
  );
  const deviceId = deviceIds[0] ?? (row.device_id ? String(row.device_id).trim() || null : null);
  return {
    nodeId: row.node_id,
    sceneId: row.scene_id,
    componentId: row.component_id,
    deviceId,
    deviceIds,
    layerId: row.layer_id ?? null,
    label: row.label ?? '',
    pos2d: safeJsonParse(row.pos2d_json, {}),
    transform3d: safeJsonParse(row.transform3d_json, {}),
    styleOverrides: safeJsonParse(row.style_overrides_json, {}),
    locked: Number(row.locked ?? 0) === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapEdgeRow(row) {
  if (!row) return null;
  return {
    edgeId: row.edge_id,
    sceneId: row.scene_id,
    fromNodeId: row.from_node_id,
    fromPortKey: row.from_port_key,
    toNodeId: row.to_node_id,
    toPortKey: row.to_port_key,
    medium: row.medium,
    waypoints2d: safeJsonParse(row.waypoints2d_json, []),
    waypoints3d: safeJsonParse(row.waypoints3d_json, []),
    flowTagKey: row.flow_tag_key ?? null,
    createdAt: row.created_at,
  };
}

function mapBindingRow(row) {
  if (!row) return null;
  return {
    bindingId: row.binding_id,
    sceneId: row.scene_id,
    nodeId: row.node_id,
    roleKey: row.role_key,
    tagKey: row.tag_key,
    partKey: row.part_key ?? '',
    behaviorType: row.behavior_type,
    config: safeJsonParse(row.config_json, {}),
    writeGuard: safeJsonParse(row.write_guard_json, {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapLogicRuleRow(row) {
  if (!row) return null;
  const parsed = safeJsonParse(row.rule_json, {});
  const body = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  const triggerEvent = row.trigger_event || body.triggerEvent || body.trigger || 'on_tag_change';
  return {
    ...body,
    ruleId: row.rule_id,
    sceneId: row.scene_id,
    nodeId: row.node_id,
    name: row.name ?? body.name ?? '',
    category: row.category || body.category || 'control',
    triggerEvent,
    trigger: triggerEvent,
    enabled: Number(row.enabled ?? 1) === 1,
    sortOrder: Number(row.sort_order ?? 0),
    rule: body,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapRevisionRow(row, { includeSnapshot = false } = {}) {
  if (!row) return null;
  const out = {
    id: row.id,
    sceneId: row.scene_id,
    revisionNumber: Number(row.revision_number),
    author: row.author,
    comment: row.comment,
    createdAt: row.created_at,
  };
  if (includeSnapshot) {
    out.snapshot = safeJsonParse(row.snapshot_json, null);
  }
  return out;
}

/**
 * Create the Design Studio SQLite repository.
 *
 * @param {ReturnType<import('./designDb.mjs').createDesignDb>} designDb
 */
export function createDesignRepository(designDb) {
  const stmts = {
    countScenes: designDb.prepare('SELECT COUNT(*) AS cnt FROM design_scenes'),
    listAllScenes: designDb.prepare('SELECT * FROM design_scenes ORDER BY updated_at DESC, created_at DESC'),
    listScenesByProject: designDb.prepare('SELECT * FROM design_scenes WHERE project_id = ? ORDER BY updated_at DESC, created_at DESC'),
    getSceneById: designDb.prepare('SELECT * FROM design_scenes WHERE id = ?'),
    findFirstSceneByProject: designDb.prepare('SELECT * FROM design_scenes WHERE project_id = ? ORDER BY created_at ASC LIMIT 1'),
    insertScene: designDb.prepare(`
      INSERT INTO design_scenes (id, project_id, name, isa_profile, view_mode, main_view_mode, grid_config_json, active_revision, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    updateScene: designDb.prepare(`
      UPDATE design_scenes
      SET name = ?, isa_profile = ?, view_mode = ?, main_view_mode = ?, grid_config_json = ?, updated_at = ?
      WHERE id = ?
    `),
    touchScene: designDb.prepare('UPDATE design_scenes SET updated_at = ? WHERE id = ?'),
    setActiveRevision: designDb.prepare('UPDATE design_scenes SET active_revision = ?, updated_at = ? WHERE id = ?'),
    deleteScene: designDb.prepare('DELETE FROM design_scenes WHERE id = ?'),

    // Layers
    listLayers: designDb.prepare('SELECT * FROM scene_layers WHERE scene_id = ? ORDER BY sort_order ASC, layer_key ASC'),
    getLayerById: designDb.prepare('SELECT * FROM scene_layers WHERE scene_id = ? AND id = ?'),
    getLayerByKey: designDb.prepare('SELECT * FROM scene_layers WHERE scene_id = ? AND layer_key = ?'),
    getLayerAnyScene: designDb.prepare('SELECT id, scene_id FROM scene_layers WHERE id = ?'),
    upsertLayer: designDb.prepare(`
      INSERT INTO scene_layers (id, scene_id, layer_key, name, elevation_m, visible, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(scene_id, layer_key) DO UPDATE SET
        name = excluded.name,
        elevation_m = excluded.elevation_m,
        visible = excluded.visible,
        sort_order = excluded.sort_order
    `),
    updateLayerById: designDb.prepare(`
      UPDATE scene_layers
      SET layer_key = ?, name = ?, elevation_m = ?, visible = ?, sort_order = ?
      WHERE scene_id = ? AND id = ?
    `),
    deleteLayer: designDb.prepare('DELETE FROM scene_layers WHERE scene_id = ? AND id = ?'),
    deleteAllLayers: designDb.prepare('DELETE FROM scene_layers WHERE scene_id = ?'),

    // Nodes
    countNodes: designDb.prepare('SELECT COUNT(*) AS cnt FROM scene_nodes WHERE scene_id = ?'),
    listNodes: designDb.prepare('SELECT * FROM scene_nodes WHERE scene_id = ? ORDER BY created_at ASC, node_id ASC'),
    getNode: designDb.prepare('SELECT * FROM scene_nodes WHERE scene_id = ? AND node_id = ?'),
    getNodeAnyScene: designDb.prepare('SELECT node_id, scene_id FROM scene_nodes WHERE node_id = ?'),
    insertNode: designDb.prepare(`
      INSERT INTO scene_nodes (
        node_id, scene_id, component_id, device_id, device_ids_json, layer_id, label,
        pos2d_json, transform3d_json, style_overrides_json, locked, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    updateNode: designDb.prepare(`
      UPDATE scene_nodes
      SET component_id = ?, device_id = ?, device_ids_json = ?, layer_id = ?, label = ?,
          pos2d_json = ?, transform3d_json = ?, style_overrides_json = ?, locked = ?, updated_at = ?
      WHERE scene_id = ? AND node_id = ?
    `),
    deleteNode: designDb.prepare('DELETE FROM scene_nodes WHERE scene_id = ? AND node_id = ?'),
    deleteAllNodes: designDb.prepare('DELETE FROM scene_nodes WHERE scene_id = ?'),

    // Edges
    countEdges: designDb.prepare('SELECT COUNT(*) AS cnt FROM scene_edges WHERE scene_id = ?'),
    listEdges: designDb.prepare('SELECT * FROM scene_edges WHERE scene_id = ? ORDER BY created_at ASC, edge_id ASC'),
    getEdge: designDb.prepare('SELECT * FROM scene_edges WHERE scene_id = ? AND edge_id = ?'),
    getEdgeAnyScene: designDb.prepare('SELECT edge_id, scene_id FROM scene_edges WHERE edge_id = ?'),
    insertEdge: designDb.prepare(`
      INSERT INTO scene_edges (
        edge_id, scene_id, from_node_id, from_port_key, to_node_id, to_port_key,
        medium, waypoints2d_json, waypoints3d_json, flow_tag_key, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    updateEdge: designDb.prepare(`
      UPDATE scene_edges
      SET from_node_id = ?, from_port_key = ?, to_node_id = ?, to_port_key = ?,
          medium = ?, waypoints2d_json = ?, waypoints3d_json = ?, flow_tag_key = ?
      WHERE scene_id = ? AND edge_id = ?
    `),
    deleteEdge: designDb.prepare('DELETE FROM scene_edges WHERE scene_id = ? AND edge_id = ?'),
    deleteAllEdges: designDb.prepare('DELETE FROM scene_edges WHERE scene_id = ?'),

    // Bindings
    countBindings: designDb.prepare('SELECT COUNT(*) AS cnt FROM node_tag_bindings WHERE scene_id = ?'),
    listBindings: designDb.prepare('SELECT * FROM node_tag_bindings WHERE scene_id = ? ORDER BY created_at ASC, binding_id ASC'),
    listNodeBindings: designDb.prepare('SELECT * FROM node_tag_bindings WHERE scene_id = ? AND node_id = ? ORDER BY created_at ASC, binding_id ASC'),
    getBinding: designDb.prepare('SELECT * FROM node_tag_bindings WHERE scene_id = ? AND binding_id = ?'),
    getBindingByRolePart: designDb.prepare(`
      SELECT * FROM node_tag_bindings
      WHERE scene_id = ? AND node_id = ? AND role_key = ? AND part_key = ?
      LIMIT 1
    `),
    getBindingAnyScene: designDb.prepare('SELECT binding_id, scene_id FROM node_tag_bindings WHERE binding_id = ?'),
    insertBinding: designDb.prepare(`
      INSERT INTO node_tag_bindings (
        binding_id, scene_id, node_id, role_key, tag_key, part_key,
        behavior_type, config_json, write_guard_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    updateBinding: designDb.prepare(`
      UPDATE node_tag_bindings
      SET role_key = ?, tag_key = ?, part_key = ?, behavior_type = ?,
          config_json = ?, write_guard_json = ?, updated_at = ?
      WHERE scene_id = ? AND binding_id = ?
    `),
    deleteBinding: designDb.prepare('DELETE FROM node_tag_bindings WHERE scene_id = ? AND binding_id = ?'),
    deleteNodeBindings: designDb.prepare('DELETE FROM node_tag_bindings WHERE scene_id = ? AND node_id = ?'),
    deleteAllBindings: designDb.prepare('DELETE FROM node_tag_bindings WHERE scene_id = ?'),

    // Logic Rules
    countNodeLogicRules: designDb.prepare('SELECT COUNT(*) AS cnt FROM node_logic_rules WHERE scene_id = ? AND node_id = ?'),
    listLogicRules: designDb.prepare('SELECT * FROM node_logic_rules WHERE scene_id = ? ORDER BY sort_order ASC, created_at ASC, rule_id ASC'),
    listNodeLogicRules: designDb.prepare('SELECT * FROM node_logic_rules WHERE scene_id = ? AND node_id = ? ORDER BY sort_order ASC, created_at ASC, rule_id ASC'),
    getLogicRule: designDb.prepare('SELECT * FROM node_logic_rules WHERE scene_id = ? AND rule_id = ?'),
    getLogicRuleAnyScene: designDb.prepare('SELECT rule_id, scene_id, node_id FROM node_logic_rules WHERE rule_id = ?'),
    insertLogicRule: designDb.prepare(`
      INSERT INTO node_logic_rules (
        rule_id, scene_id, node_id, name, category, trigger_event,
        enabled, sort_order, rule_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    updateLogicRule: designDb.prepare(`
      UPDATE node_logic_rules
      SET name = ?, category = ?, trigger_event = ?, enabled = ?, sort_order = ?, rule_json = ?, updated_at = ?
      WHERE scene_id = ? AND rule_id = ?
    `),
    deleteLogicRule: designDb.prepare('DELETE FROM node_logic_rules WHERE scene_id = ? AND rule_id = ?'),
    deleteNodeLogicRules: designDb.prepare('DELETE FROM node_logic_rules WHERE scene_id = ? AND node_id = ?'),
    deleteAllLogicRules: designDb.prepare('DELETE FROM node_logic_rules WHERE scene_id = ?'),

    // Revisions
    listRevisions: designDb.prepare(`
      SELECT id, scene_id, revision_number, author, comment, created_at
      FROM scene_revisions
      WHERE scene_id = ?
      ORDER BY revision_number DESC
    `),
    getRevision: designDb.prepare(`
      SELECT * FROM scene_revisions
      WHERE scene_id = ? AND revision_number = ?
    `),
    getMaxRevisionNumber: designDb.prepare(`
      SELECT COALESCE(MAX(revision_number), 0) AS max_rev
      FROM scene_revisions
      WHERE scene_id = ?
    `),
    insertRevision: designDb.prepare(`
      INSERT INTO scene_revisions (id, scene_id, revision_number, author, comment, snapshot_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `),
    pruneOldRevisions: designDb.prepare(`
      DELETE FROM scene_revisions
      WHERE scene_id = ?
        AND revision_number NOT IN (
          SELECT revision_number FROM scene_revisions
          WHERE scene_id = ?
          ORDER BY revision_number DESC
          LIMIT ?
        )
    `),

    // Cross-module component reference check
    findComponentRefs: designDb.prepare(`
      SELECT n.node_id, n.scene_id, n.label, s.project_id, s.name AS scene_name
      FROM scene_nodes n
      INNER JOIN design_scenes s ON s.id = n.scene_id
      WHERE n.component_id = ?
      ORDER BY s.project_id ASC, s.name ASC, n.node_id ASC
    `),

    // Dynamic Zones
    countZones: designDb.prepare('SELECT COUNT(*) AS cnt FROM design_zones WHERE scene_id = ?'),
    listZones: designDb.prepare('SELECT * FROM design_zones WHERE scene_id = ? ORDER BY zone_order ASC, zone_key ASC'),
    getZone: designDb.prepare('SELECT * FROM design_zones WHERE scene_id = ? AND zone_id = ?'),
    getZoneByKey: designDb.prepare('SELECT * FROM design_zones WHERE scene_id = ? AND zone_key = ?'),
    getZoneAnyScene: designDb.prepare('SELECT zone_id, scene_id FROM design_zones WHERE zone_id = ?'),
    countNodesOnLayer: designDb.prepare('SELECT COUNT(*) AS cnt FROM scene_nodes WHERE scene_id = ? AND layer_id = ?'),
    countOtherZonesOnLayer: designDb.prepare('SELECT COUNT(*) AS cnt FROM design_zones WHERE scene_id = ? AND layer_id = ? AND zone_id != ?'),
    insertZone: designDb.prepare(`
      INSERT INTO design_zones (
        zone_id, scene_id, layer_id, zone_key, name, zone_order,
        published_to_main, main_pos2d_json, main_transform3d_json, card_config_json,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    updateZone: designDb.prepare(`
      UPDATE design_zones
      SET layer_id = ?, zone_key = ?, name = ?, zone_order = ?,
          published_to_main = ?, main_pos2d_json = ?, main_transform3d_json = ?, card_config_json = ?,
          updated_at = ?
      WHERE scene_id = ? AND zone_id = ?
    `),
    updateZoneLayout: designDb.prepare(`
      UPDATE design_zones
      SET main_pos2d_json = ?, main_transform3d_json = ?, zone_order = ?, published_to_main = ?, updated_at = ?
      WHERE scene_id = ? AND zone_id = ?
    `),
    deleteZone: designDb.prepare('DELETE FROM design_zones WHERE scene_id = ? AND zone_id = ?'),
    deleteAllZones: designDb.prepare('DELETE FROM design_zones WHERE scene_id = ?'),

    // Inter-Zone Links
    listInterlinks: designDb.prepare('SELECT * FROM zone_interlinks WHERE scene_id = ? ORDER BY created_at ASC, link_id ASC'),
    getInterlink: designDb.prepare('SELECT * FROM zone_interlinks WHERE scene_id = ? AND link_id = ?'),
    getInterlinkAnyScene: designDb.prepare('SELECT link_id, scene_id FROM zone_interlinks WHERE link_id = ?'),
    insertInterlink: designDb.prepare(`
      INSERT INTO zone_interlinks (link_id, scene_id, from_zone_id, to_zone_id, medium, label, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `),
    updateInterlink: designDb.prepare(`
      UPDATE zone_interlinks
      SET from_zone_id = ?, to_zone_id = ?, medium = ?, label = ?
      WHERE scene_id = ? AND link_id = ?
    `),
    deleteInterlink: designDb.prepare('DELETE FROM zone_interlinks WHERE scene_id = ? AND link_id = ?'),
    deleteAllInterlinks: designDb.prepare('DELETE FROM zone_interlinks WHERE scene_id = ?'),

    // ISA-18.2 Alarm Acknowledgements
    listAlarmAcks: designDb.prepare('SELECT * FROM zone_alarm_acks WHERE scene_id = ? ORDER BY acked_at DESC'),
    upsertAlarmAck: designDb.prepare(`
      INSERT INTO zone_alarm_acks (scene_id, alarm_key, acked_by, acked_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(scene_id, alarm_key) DO UPDATE SET
        acked_by = excluded.acked_by,
        acked_at = excluded.acked_at
    `),
    deleteAlarmAck: designDb.prepare('DELETE FROM zone_alarm_acks WHERE scene_id = ? AND alarm_key = ?'),
  };

  function countScenes() {
    const row = stmts.countScenes.get();
    return Number(row?.cnt ?? 0);
  }

  function listScenes({ projectId = '' } = {}) {
    const rows = projectId
      ? stmts.listScenesByProject.all(String(projectId))
      : stmts.listAllScenes.all();
    return rows.map(mapSceneRow);
  }

  function getSceneMeta(sceneId) {
    return mapSceneRow(stmts.getSceneById.get(String(sceneId)));
  }

  function findFirstSceneByProject(projectId) {
    return mapSceneRow(stmts.findFirstSceneByProject.get(String(projectId)));
  }

  function getSceneFull(sceneId) {
    const meta = getSceneMeta(sceneId);
    if (!meta) return null;
    return {
      ...meta,
      layers: stmts.listLayers.all(meta.id).map(mapLayerRow),
      nodes: stmts.listNodes.all(meta.id).map(mapNodeRow),
      edges: stmts.listEdges.all(meta.id).map(mapEdgeRow),
      bindings: stmts.listBindings.all(meta.id).map(mapBindingRow),
      logicRules: stmts.listLogicRules.all(meta.id).map(mapLogicRuleRow),
      zones: stmts.listZones.all(meta.id).map(mapZoneRow),
      interlinks: stmts.listInterlinks.all(meta.id).map(mapInterlinkRow),
      alarmAcks: stmts.listAlarmAcks.all(meta.id).map(mapAlarmAckRow),
    };
  }

  function createScene({ id, projectId, name, isaProfile = 'isa101_high_perf', viewMode = 'split', mainViewMode = 'cards', gridConfig = {}, activeRevision = 1 }) {
    const sceneId = id || `scene_${randomUUID()}`;
    const ts = nowIso();
    stmts.insertScene.run(
      sceneId,
      String(projectId),
      String(name),
      String(isaProfile),
      String(viewMode || 'split'),
      normalizeMainViewMode(mainViewMode, 'cards'),
      JSON.stringify(gridConfig || {}),
      Number(activeRevision) || 1,
      ts,
      ts
    );
    return getSceneMeta(sceneId);
  }

  function updateScene(sceneId, patch) {
    const existing = getSceneMeta(sceneId);
    if (!existing) return null;
    const ts = nowIso();
    stmts.updateScene.run(
      patch.name ?? existing.name,
      patch.isaProfile ?? existing.isaProfile,
      patch.viewMode ?? existing.viewMode ?? 'split',
      patch.mainViewMode !== undefined
        ? normalizeMainViewMode(patch.mainViewMode, existing.mainViewMode || 'cards')
        : (existing.mainViewMode || 'cards'),
      JSON.stringify(patch.gridConfig ?? existing.gridConfig),
      ts,
      existing.id
    );
    return getSceneMeta(existing.id);
  }

  function deleteScene(sceneId) {
    const res = stmts.deleteScene.run(String(sceneId));
    return Number(res?.changes ?? 0) > 0;
  }

  // ---- Layers ----
  function listLayers(sceneId) {
    return stmts.listLayers.all(String(sceneId)).map(mapLayerRow);
  }

  function upsertLayer(sceneId, layer) {
    const sid = String(sceneId);
    let resolvedLayerId = layer.id ? String(layer.id) : '';
    if (resolvedLayerId) {
      const existingById = stmts.getLayerById.get(sid, resolvedLayerId);
      if (existingById) {
        stmts.updateLayerById.run(
          layer.layerKey ?? existingById.layer_key,
          layer.name ?? existingById.name,
          layer.elevationM ?? Number(existingById.elevation_m),
          (layer.visible ?? (Number(existingById.visible) === 1)) ? 1 : 0,
          layer.sortOrder ?? Number(existingById.sort_order),
          sid,
          resolvedLayerId
        );
        stmts.touchScene.run(nowIso(), sid);
        return mapLayerRow(stmts.getLayerById.get(sid, resolvedLayerId));
      }
      const existingOtherScene = stmts.getLayerAnyScene.get(resolvedLayerId);
      if (existingOtherScene && existingOtherScene.scene_id !== sid) {
        resolvedLayerId = `layer_${randomUUID().slice(0, 12)}`;
      }
    }
    const layerId = resolvedLayerId || `layer_${randomUUID()}`;
    stmts.upsertLayer.run(
      layerId,
      sid,
      layer.layerKey,
      layer.name,
      Number(layer.elevationM ?? 0),
      layer.visible !== false ? 1 : 0,
      Number(layer.sortOrder ?? 0)
    );
    stmts.touchScene.run(nowIso(), sid);
    return mapLayerRow(stmts.getLayerByKey.get(sid, layer.layerKey));
  }

  function deleteLayer(sceneId, layerId) {
    const res = stmts.deleteLayer.run(String(sceneId), String(layerId));
    if (Number(res?.changes ?? 0) > 0) {
      stmts.touchScene.run(nowIso(), String(sceneId));
      return true;
    }
    return false;
  }

  // ---- Nodes ----
  function listNodes(sceneId) {
    return stmts.listNodes.all(String(sceneId)).map(mapNodeRow);
  }

  function getNode(sceneId, nodeId) {
    return mapNodeRow(stmts.getNode.get(String(sceneId), String(nodeId)));
  }

  function insertNode(sceneId, node) {
    const sid = String(sceneId);
    const nodeCount = Number(stmts.countNodes.get(sid)?.cnt ?? 0);
    if (nodeCount >= MAX_NODES) {
      throw createHttpError(400, `Scene "${sid}" has reached the maximum node cap of ${MAX_NODES}.`, {
        code: 'MAX_NODES_EXCEEDED',
        maxNodes: MAX_NODES,
      });
    }
    const nodeId = node.nodeId || `node_${randomUUID()}`;
    const existing = stmts.getNodeAnyScene.get(nodeId);
    if (existing) {
      throw createHttpError(409, `Node ID "${nodeId}" already exists.`, { code: 'NODE_ID_CONFLICT', nodeId });
    }
    const ts = nowIso();
    const normalizedDeviceIds = Array.isArray(node.deviceIds)
      ? normalizeDeviceIds(node.deviceIds, null)
      : normalizeDeviceIds(null, node.deviceId ?? null);
    const primaryDeviceId = normalizedDeviceIds[0] ?? null;
    stmts.insertNode.run(
      nodeId,
      sid,
      node.componentId,
      primaryDeviceId,
      JSON.stringify(normalizedDeviceIds),
      node.layerId ?? null,
      node.label ?? '',
      JSON.stringify(node.pos2d || {}),
      JSON.stringify(node.transform3d || {}),
      JSON.stringify(node.styleOverrides || {}),
      node.locked ? 1 : 0,
      ts,
      ts
    );
    stmts.touchScene.run(ts, sid);
    return getNode(sid, nodeId);
  }

  function updateNode(sceneId, nodeId, patch) {
    const sid = String(sceneId);
    const existing = getNode(sid, nodeId);
    if (!existing) return null;
    const ts = nowIso();
    let nextDeviceIds;
    let nextDeviceId;
    if (patch.deviceIds !== undefined) {
      nextDeviceIds = Array.isArray(patch.deviceIds)
        ? normalizeDeviceIds(patch.deviceIds, null)
        : [];
      nextDeviceId = nextDeviceIds[0] ?? null;
    } else if (patch.deviceId !== undefined) {
      const single = patch.deviceId ? String(patch.deviceId).trim() : '';
      nextDeviceId = single || null;
      nextDeviceIds = single ? [single] : [];
    } else {
      nextDeviceIds = Array.isArray(existing.deviceIds)
        ? existing.deviceIds
        : normalizeDeviceIds(null, existing.deviceId ?? null);
      nextDeviceId = nextDeviceIds[0] ?? existing.deviceId ?? null;
    }
    stmts.updateNode.run(
      patch.componentId ?? existing.componentId,
      nextDeviceId,
      JSON.stringify(nextDeviceIds),
      patch.layerId !== undefined ? patch.layerId : existing.layerId,
      patch.label !== undefined ? patch.label : existing.label,
      JSON.stringify(patch.pos2d ?? existing.pos2d),
      JSON.stringify(patch.transform3d ?? existing.transform3d),
      JSON.stringify(patch.styleOverrides ?? existing.styleOverrides),
      (patch.locked !== undefined ? patch.locked : existing.locked) ? 1 : 0,
      ts,
      sid,
      existing.nodeId
    );
    stmts.touchScene.run(ts, sid);
    return getNode(sid, existing.nodeId);
  }

  function deleteNode(sceneId, nodeId) {
    const sid = String(sceneId);
    // ON DELETE CASCADE cleanly deletes ONLY edges & bindings referencing this node_id!
    const res = stmts.deleteNode.run(sid, String(nodeId));
    if (Number(res?.changes ?? 0) > 0) {
      stmts.touchScene.run(nowIso(), sid);
      return true;
    }
    return false;
  }

  // ---- Edges ----
  function listEdges(sceneId) {
    return stmts.listEdges.all(String(sceneId)).map(mapEdgeRow);
  }

  function getEdge(sceneId, edgeId) {
    return mapEdgeRow(stmts.getEdge.get(String(sceneId), String(edgeId)));
  }

  function insertEdge(sceneId, edge) {
    const sid = String(sceneId);
    const edgeCount = Number(stmts.countEdges.get(sid)?.cnt ?? 0);
    if (edgeCount >= MAX_EDGES) {
      throw createHttpError(400, `Scene "${sid}" has reached the maximum edge cap of ${MAX_EDGES}.`, {
        code: 'MAX_EDGES_EXCEEDED',
        maxEdges: MAX_EDGES,
      });
    }
    const edgeId = edge.edgeId || `edge_${randomUUID()}`;
    const existing = stmts.getEdgeAnyScene.get(edgeId);
    if (existing) {
      throw createHttpError(409, `Edge ID "${edgeId}" already exists.`, { code: 'EDGE_ID_CONFLICT', edgeId });
    }
    const ts = nowIso();
    stmts.insertEdge.run(
      edgeId,
      sid,
      edge.fromNodeId,
      edge.fromPortKey || 'out',
      edge.toNodeId,
      edge.toPortKey || 'in',
      edge.medium || 'fluid',
      JSON.stringify(edge.waypoints2d || []),
      JSON.stringify(edge.waypoints3d || []),
      edge.flowTagKey ?? null,
      ts
    );
    stmts.touchScene.run(ts, sid);
    return getEdge(sid, edgeId);
  }

  function updateEdge(sceneId, edgeId, patch) {
    const sid = String(sceneId);
    const existing = getEdge(sid, edgeId);
    if (!existing) return null;
    stmts.updateEdge.run(
      patch.fromNodeId ?? existing.fromNodeId,
      patch.fromPortKey ?? existing.fromPortKey,
      patch.toNodeId ?? existing.toNodeId,
      patch.toPortKey ?? existing.toPortKey,
      patch.medium ?? existing.medium,
      JSON.stringify(patch.waypoints2d ?? existing.waypoints2d),
      JSON.stringify(patch.waypoints3d ?? existing.waypoints3d),
      patch.flowTagKey !== undefined ? patch.flowTagKey : existing.flowTagKey,
      sid,
      existing.edgeId
    );
    stmts.touchScene.run(nowIso(), sid);
    return getEdge(sid, existing.edgeId);
  }

  function deleteEdge(sceneId, edgeId) {
    const sid = String(sceneId);
    const res = stmts.deleteEdge.run(sid, String(edgeId));
    if (Number(res?.changes ?? 0) > 0) {
      stmts.touchScene.run(nowIso(), sid);
      return true;
    }
    return false;
  }

  // ---- Bindings ----
  function listBindings(sceneId) {
    return stmts.listBindings.all(String(sceneId)).map(mapBindingRow);
  }

  function listNodeBindings(sceneId, nodeId) {
    return stmts.listNodeBindings.all(String(sceneId), String(nodeId)).map(mapBindingRow);
  }

  function getBinding(sceneId, bindingId) {
    return mapBindingRow(stmts.getBinding.get(String(sceneId), String(bindingId)));
  }

  function upsertBinding(sceneId, nodeId, binding, { matchByRolePart = true } = {}) {
    const sid = String(sceneId);
    const nid = String(nodeId);
    const ts = nowIso();

    if (binding.bindingId) {
      const existing = stmts.getBinding.get(sid, binding.bindingId);
      if (existing) {
        stmts.updateBinding.run(
          binding.roleKey ?? existing.role_key,
          binding.tagKey ?? existing.tag_key,
          binding.partKey !== undefined ? binding.partKey : existing.part_key,
          binding.behaviorType ?? existing.behavior_type,
          JSON.stringify(binding.config ?? safeJsonParse(existing.config_json, {})),
          JSON.stringify(binding.writeGuard ?? safeJsonParse(existing.write_guard_json, {})),
          ts,
          sid,
          binding.bindingId
        );
        stmts.touchScene.run(ts, sid);
        return getBinding(sid, binding.bindingId);
      }
      const conflict = stmts.getBindingAnyScene.get(binding.bindingId);
      if (conflict) {
        throw createHttpError(409, `Binding ID "${binding.bindingId}" already exists in another scene.`, {
          code: 'BINDING_ID_CONFLICT',
          bindingId: binding.bindingId,
        });
      }
    } else if (matchByRolePart) {
      const existingByRole = stmts.getBindingByRolePart.get(
        sid,
        nid,
        binding.roleKey,
        binding.partKey ?? ''
      );
      if (existingByRole) {
        stmts.updateBinding.run(
          binding.roleKey,
          binding.tagKey,
          binding.partKey ?? '',
          binding.behaviorType,
          JSON.stringify(binding.config || {}),
          JSON.stringify(binding.writeGuard || {}),
          ts,
          sid,
          existingByRole.binding_id
        );
        stmts.touchScene.run(ts, sid);
        return getBinding(sid, existingByRole.binding_id);
      }
    }

    const bindingCount = Number(stmts.countBindings.get(sid)?.cnt ?? 0);
    if (bindingCount >= MAX_BINDINGS) {
      throw createHttpError(400, `Scene "${sid}" has reached the maximum binding cap of ${MAX_BINDINGS}.`, {
        code: 'MAX_BINDINGS_EXCEEDED',
        maxBindings: MAX_BINDINGS,
      });
    }

    const bindingId = binding.bindingId || `bind_${randomUUID()}`;
    stmts.insertBinding.run(
      bindingId,
      sid,
      nid,
      binding.roleKey,
      binding.tagKey,
      binding.partKey ?? '',
      binding.behaviorType,
      JSON.stringify(binding.config || {}),
      JSON.stringify(binding.writeGuard || {}),
      ts,
      ts
    );
    stmts.touchScene.run(ts, sid);
    return getBinding(sid, bindingId);
  }

  function deleteBinding(sceneId, bindingId) {
    const sid = String(sceneId);
    const res = stmts.deleteBinding.run(sid, String(bindingId));
    if (Number(res?.changes ?? 0) > 0) {
      stmts.touchScene.run(nowIso(), sid);
      return true;
    }
    return false;
  }

  function deleteNodeBindings(sceneId, nodeId) {
    const sid = String(sceneId);
    const res = stmts.deleteNodeBindings.run(sid, String(nodeId));
    stmts.touchScene.run(nowIso(), sid);
    return Number(res?.changes ?? 0);
  }

  // ---- Logic Rules ----
  function listLogicRules(sceneId) {
    return stmts.listLogicRules.all(String(sceneId)).map(mapLogicRuleRow);
  }

  function listNodeLogicRules(sceneId, nodeId) {
    return stmts.listNodeLogicRules.all(String(sceneId), String(nodeId)).map(mapLogicRuleRow);
  }

  function getLogicRule(sceneId, ruleId) {
    return mapLogicRuleRow(stmts.getLogicRule.get(String(sceneId), String(ruleId)));
  }

  function upsertLogicRule(sceneId, nodeId, ruleInput) {
    const sid = String(sceneId);
    const nid = String(nodeId);
    const ts = nowIso();
    const ruleBody = {
      variables: Array.isArray(ruleInput.variables) ? ruleInput.variables : [],
      ...(ruleInput.hysteresis ? { hysteresis: ruleInput.hysteresis } : {}),
      branches: Array.isArray(ruleInput.branches) ? ruleInput.branches : [],
      actions: Array.isArray(ruleInput.actions) ? ruleInput.actions : [],
    };
    const triggerEvent = ruleInput.triggerEvent || ruleInput.trigger || 'on_tag_change';
    const enabledInt = ruleInput.enabled !== false ? 1 : 0;
    const sortOrder = Number.isFinite(Number(ruleInput.sortOrder)) ? Math.floor(Number(ruleInput.sortOrder)) : 0;

    if (ruleInput.ruleId) {
      const existing = stmts.getLogicRule.get(sid, ruleInput.ruleId);
      if (existing) {
        if (existing.node_id !== nid) {
          throw createHttpError(409, `Logic rule "${ruleInput.ruleId}" belongs to a different node ("${existing.node_id}").`, {
            code: 'RULE_NODE_CONFLICT',
            ruleId: ruleInput.ruleId,
          });
        }
        stmts.updateLogicRule.run(
          ruleInput.name ?? existing.name,
          ruleInput.category ?? existing.category,
          triggerEvent,
          enabledInt,
          sortOrder,
          JSON.stringify(ruleBody),
          ts,
          sid,
          ruleInput.ruleId
        );
        stmts.touchScene.run(ts, sid);
        return getLogicRule(sid, ruleInput.ruleId);
      }
      const conflict = stmts.getLogicRuleAnyScene.get(ruleInput.ruleId);
      if (conflict) {
        throw createHttpError(409, `Logic rule ID "${ruleInput.ruleId}" already exists in another scene.`, {
          code: 'RULE_ID_CONFLICT',
          ruleId: ruleInput.ruleId,
        });
      }
    }

    const nodeRuleCount = Number(stmts.countNodeLogicRules.get(sid, nid)?.cnt ?? 0);
    if (nodeRuleCount >= MAX_RULES_PER_NODE) {
      throw createHttpError(400, `Node "${nid}" has reached the maximum logic rule cap of ${MAX_RULES_PER_NODE}.`, {
        code: 'MAX_RULES_PER_NODE_EXCEEDED',
        maxRulesPerNode: MAX_RULES_PER_NODE,
      });
    }

    const ruleId = ruleInput.ruleId || `rule_${randomUUID()}`;
    stmts.insertLogicRule.run(
      ruleId,
      sid,
      nid,
      ruleInput.name ?? 'Rule',
      ruleInput.category || 'control',
      triggerEvent,
      enabledInt,
      sortOrder,
      JSON.stringify(ruleBody),
      ts,
      ts
    );
    stmts.touchScene.run(ts, sid);
    return getLogicRule(sid, ruleId);
  }

  function deleteLogicRule(sceneId, ruleId) {
    const sid = String(sceneId);
    const res = stmts.deleteLogicRule.run(sid, String(ruleId));
    if (Number(res?.changes ?? 0) > 0) {
      stmts.touchScene.run(nowIso(), sid);
      return true;
    }
    return false;
  }

  function deleteNodeLogicRules(sceneId, nodeId) {
    const sid = String(sceneId);
    const res = stmts.deleteNodeLogicRules.run(sid, String(nodeId));
    stmts.touchScene.run(nowIso(), sid);
    return Number(res?.changes ?? 0);
  }

  // H-5: Atomically restore dynamic zones and interlinks inside caller transaction while preserving
  // scene_layers.id <-> design_zones.layer_id referential integrity and remapping any cross-scene ID conflicts.
  function restoreZonesAndInterlinks(sceneId, { zones = undefined, interlinks = undefined, layerIdMap = new Map() } = {}) {
    const sid = String(sceneId);
    const zoneIdMap = new Map();

    if (Array.isArray(zones) || Array.isArray(interlinks)) {
      stmts.deleteAllInterlinks.run(sid);
    }

    if (Array.isArray(zones)) {
      stmts.deleteAllZones.run(sid);
      for (const zone of zones) {
        if (!zone || typeof zone !== 'object') continue;
        const rawZoneId = zone.zoneId ? String(zone.zoneId) : '';
        let effectiveZoneId = rawZoneId;
        if (effectiveZoneId) {
          const conflict = stmts.getZoneAnyScene.get(effectiveZoneId);
          if (conflict && conflict.scene_id !== sid) {
            effectiveZoneId = `zone_${randomUUID().slice(0, 12)}`;
          }
        }

        // Resolve layer_id via layerIdMap -> existing layer by ID -> existing layer by zoneKey fallback.
        const rawLayerId = zone.layerId ? String(zone.layerId) : '';
        let mappedLayerId = null;
        if (rawLayerId && layerIdMap.has(rawLayerId)) {
          mappedLayerId = layerIdMap.get(rawLayerId);
        } else if (rawLayerId && stmts.getLayerById.get(sid, rawLayerId)) {
          mappedLayerId = rawLayerId;
        } else if (zone.zoneKey) {
          const byKey = stmts.getLayerByKey.get(sid, String(zone.zoneKey));
          if (byKey?.id) mappedLayerId = byKey.id;
        }

        const persisted = upsertZone(sid, {
          ...zone,
          ...(effectiveZoneId ? { zoneId: effectiveZoneId } : {}),
          layerId: mappedLayerId,
        });
        if (rawZoneId && persisted?.zoneId) {
          zoneIdMap.set(rawZoneId, persisted.zoneId);
        }
      }
    }

    if (Array.isArray(interlinks)) {
      for (const link of interlinks) {
        if (!link || typeof link !== 'object') continue;
        const fromZoneId = zoneIdMap.get(link.fromZoneId) ?? link.fromZoneId;
        const toZoneId = zoneIdMap.get(link.toZoneId) ?? link.toZoneId;
        if (!fromZoneId || !toZoneId || fromZoneId === toZoneId) continue;
        // Skip any dangling interlinks whose zones do not exist in the restored scene to maintain FK integrity.
        if (!stmts.getZone.get(sid, String(fromZoneId)) || !stmts.getZone.get(sid, String(toZoneId))) {
          continue;
        }
        let effectiveLinkId = link.linkId ? String(link.linkId) : '';
        if (effectiveLinkId) {
          const conflict = stmts.getInterlinkAnyScene.get(effectiveLinkId);
          if (conflict && conflict.scene_id !== sid) {
            effectiveLinkId = `ilink_${randomUUID().slice(0, 12)}`;
          }
        }
        upsertInterlink(sid, {
          ...link,
          ...(effectiveLinkId ? { linkId: effectiveLinkId } : {}),
          fromZoneId,
          toZoneId,
        });
      }
    }

    return {
      zones: listZones(sid),
      interlinks: listInterlinks(sid),
    };
  }

  // ---- Atomic Graph Replacement / Merge (caller wraps or runs via designDb.runInTx) ----
  function replaceSceneGraph(sceneId, {
    scenePatch = null,
    layers = [],
    nodes = [],
    edges = [],
    bindings = [],
    logicRules = [],
    zones = undefined,
    interlinks = undefined,
  }) {
    const sid = String(sceneId);
    const ts = nowIso();

    if (scenePatch) {
      updateScene(sid, scenePatch);
    }

    // Clear children in FK-safe order
    if (Array.isArray(zones) || Array.isArray(interlinks)) {
      stmts.deleteAllInterlinks.run(sid);
    }
    if (Array.isArray(zones)) {
      stmts.deleteAllZones.run(sid);
    }
    stmts.deleteAllLogicRules.run(sid);
    stmts.deleteAllBindings.run(sid);
    stmts.deleteAllEdges.run(sid);
    stmts.deleteAllNodes.run(sid);
    stmts.deleteAllLayers.run(sid);

    // Remap any incoming IDs that already belong to a DIFFERENT scene while preserving 100% referential integrity
    const layerIdMap = new Map();
    for (const layer of layers) {
      const persisted = upsertLayer(sid, layer);
      if (layer.id && persisted?.id && layer.id !== persisted.id) {
        layerIdMap.set(layer.id, persisted.id);
      }
    }

    const nodeIdMap = new Map();
    for (const node of nodes) {
      const rawNodeId = node.nodeId ? String(node.nodeId) : '';
      let effectiveNodeId = rawNodeId;
      if (effectiveNodeId) {
        const conflict = stmts.getNodeAnyScene.get(effectiveNodeId);
        if (conflict && conflict.scene_id !== sid) {
          effectiveNodeId = `node_${randomUUID().slice(0, 12)}`;
        }
      }
      const mappedLayerId = node.layerId && layerIdMap.has(node.layerId)
        ? layerIdMap.get(node.layerId)
        : node.layerId;
      const inserted = insertNode(sid, {
        ...node,
        ...(effectiveNodeId ? { nodeId: effectiveNodeId } : {}),
        layerId: mappedLayerId ?? null,
      });
      if (rawNodeId && inserted?.nodeId && rawNodeId !== inserted.nodeId) {
        nodeIdMap.set(rawNodeId, inserted.nodeId);
      }
    }

    for (const edge of edges) {
      const fromNodeId = nodeIdMap.get(edge.fromNodeId) ?? edge.fromNodeId;
      const toNodeId = nodeIdMap.get(edge.toNodeId) ?? edge.toNodeId;
      let effectiveEdgeId = edge.edgeId ? String(edge.edgeId) : '';
      if (effectiveEdgeId) {
        const conflict = stmts.getEdgeAnyScene.get(effectiveEdgeId);
        if (conflict && conflict.scene_id !== sid) {
          effectiveEdgeId = `edge_${randomUUID().slice(0, 12)}`;
        }
      }
      insertEdge(sid, {
        ...edge,
        ...(effectiveEdgeId ? { edgeId: effectiveEdgeId } : {}),
        fromNodeId,
        toNodeId,
      });
    }

    for (const binding of bindings) {
      const targetNodeId = nodeIdMap.get(binding.nodeId) ?? binding.nodeId;
      let effectiveBindingId = binding.bindingId ? String(binding.bindingId) : '';
      if (effectiveBindingId) {
        const conflict = stmts.getBindingAnyScene.get(effectiveBindingId);
        if (conflict && conflict.scene_id !== sid) {
          effectiveBindingId = `bind_${randomUUID().slice(0, 12)}`;
        }
      }
      upsertBinding(
        sid,
        targetNodeId,
        {
          ...binding,
          ...(effectiveBindingId ? { bindingId: effectiveBindingId } : {}),
          nodeId: targetNodeId,
        },
        { matchByRolePart: false }
      );
    }

    for (const rule of logicRules) {
      const targetNodeId = nodeIdMap.get(rule.nodeId) ?? rule.nodeId;
      let effectiveRuleId = rule.ruleId ? String(rule.ruleId) : '';
      if (effectiveRuleId) {
        const conflict = stmts.getLogicRuleAnyScene.get(effectiveRuleId);
        if (conflict && conflict.scene_id !== sid) {
          effectiveRuleId = `rule_${randomUUID().slice(0, 12)}`;
        }
      }
      upsertLogicRule(sid, targetNodeId, {
        ...rule,
        ...(effectiveRuleId ? { ruleId: effectiveRuleId } : {}),
        nodeId: targetNodeId,
      });
    }

    // H-5: Restore zones & interlinks atomically after layers exist so layer_id FK references stay 100% intact.
    if (Array.isArray(zones) || Array.isArray(interlinks)) {
      restoreZonesAndInterlinks(sid, { zones, interlinks, layerIdMap });
    }

    stmts.touchScene.run(ts, sid);
    return getSceneFull(sid);
  }

  function mergeSceneGraph(sceneId, { scenePatch = null, layers = [], nodes = [], edges = [], bindings = [], logicRules = [] }) {
    const sid = String(sceneId);
    const ts = nowIso();

    if (scenePatch) {
      updateScene(sid, scenePatch);
    }

    // Remap any incoming IDs that already belong to a DIFFERENT scene while preserving 100% referential integrity
    const layerIdMap = new Map();
    for (const layer of layers) {
      const persisted = upsertLayer(sid, layer);
      if (layer.id && persisted?.id && layer.id !== persisted.id) {
        layerIdMap.set(layer.id, persisted.id);
      }
    }

    const nodeIdMap = new Map();
    for (const node of nodes) {
      const rawNodeId = node.nodeId ? String(node.nodeId) : '';
      const mappedLayerId = node.layerId && layerIdMap.has(node.layerId)
        ? layerIdMap.get(node.layerId)
        : node.layerId;
      const nodePayload = {
        ...node,
        ...(mappedLayerId !== undefined ? { layerId: mappedLayerId } : {}),
      };
      if (rawNodeId && getNode(sid, rawNodeId)) {
        updateNode(sid, rawNodeId, nodePayload);
      } else {
        let effectiveNodeId = rawNodeId;
        if (effectiveNodeId) {
          const conflict = stmts.getNodeAnyScene.get(effectiveNodeId);
          if (conflict && conflict.scene_id !== sid) {
            effectiveNodeId = `node_${randomUUID().slice(0, 12)}`;
          }
        }
        const inserted = insertNode(sid, {
          ...nodePayload,
          ...(effectiveNodeId ? { nodeId: effectiveNodeId } : {}),
        });
        if (rawNodeId && inserted?.nodeId && rawNodeId !== inserted.nodeId) {
          nodeIdMap.set(rawNodeId, inserted.nodeId);
        }
      }
    }

    for (const edge of edges) {
      const fromNodeId = nodeIdMap.get(edge.fromNodeId) ?? edge.fromNodeId;
      const toNodeId = nodeIdMap.get(edge.toNodeId) ?? edge.toNodeId;
      const edgePayload = { ...edge, fromNodeId, toNodeId };
      if (edge.edgeId && getEdge(sid, edge.edgeId)) {
        updateEdge(sid, edge.edgeId, edgePayload);
      } else {
        let effectiveEdgeId = edge.edgeId ? String(edge.edgeId) : '';
        if (effectiveEdgeId) {
          const conflict = stmts.getEdgeAnyScene.get(effectiveEdgeId);
          if (conflict && conflict.scene_id !== sid) {
            effectiveEdgeId = `edge_${randomUUID().slice(0, 12)}`;
          }
        }
        insertEdge(sid, {
          ...edgePayload,
          ...(effectiveEdgeId ? { edgeId: effectiveEdgeId } : {}),
        });
      }
    }

    for (const binding of bindings) {
      const targetNodeId = nodeIdMap.get(binding.nodeId) ?? binding.nodeId;
      let effectiveBindingId = binding.bindingId ? String(binding.bindingId) : '';
      if (effectiveBindingId) {
        const conflict = stmts.getBindingAnyScene.get(effectiveBindingId);
        if (conflict && conflict.scene_id !== sid) {
          effectiveBindingId = `bind_${randomUUID().slice(0, 12)}`;
        }
      }
      upsertBinding(
        sid,
        targetNodeId,
        {
          ...binding,
          ...(effectiveBindingId ? { bindingId: effectiveBindingId } : {}),
          nodeId: targetNodeId,
        },
        { matchByRolePart: true }
      );
    }

    for (const rule of logicRules) {
      const targetNodeId = nodeIdMap.get(rule.nodeId) ?? rule.nodeId;
      let effectiveRuleId = rule.ruleId ? String(rule.ruleId) : '';
      if (effectiveRuleId) {
        const conflict = stmts.getLogicRuleAnyScene.get(effectiveRuleId);
        if (conflict && conflict.scene_id !== sid) {
          effectiveRuleId = `rule_${randomUUID().slice(0, 12)}`;
        }
      }
      upsertLogicRule(sid, targetNodeId, {
        ...rule,
        ...(effectiveRuleId ? { ruleId: effectiveRuleId } : {}),
        nodeId: targetNodeId,
      });
    }

    stmts.touchScene.run(ts, sid);
    return getSceneFull(sid);
  }

  // ---- Revisions ----
  function listRevisions(sceneId) {
    return stmts.listRevisions.all(String(sceneId)).map((r) => mapRevisionRow(r, { includeSnapshot: false }));
  }

  function getRevision(sceneId, revisionNumber) {
    return mapRevisionRow(
      stmts.getRevision.get(String(sceneId), Number(revisionNumber)),
      { includeSnapshot: true }
    );
  }

  function getNextRevisionNumber(sceneId) {
    const row = stmts.getMaxRevisionNumber.get(String(sceneId));
    return Number(row?.max_rev ?? 0) + 1;
  }

  function insertRevision(sceneId, { revisionNumber, author = 'system', comment = '', snapshot }) {
    const sid = String(sceneId);
    const revId = `rev_${randomUUID()}`;
    const revNum = Number.isInteger(revisionNumber) && revisionNumber >= 1
      ? revisionNumber
      : getNextRevisionNumber(sid);
    const ts = nowIso();
    stmts.insertRevision.run(
      revId,
      sid,
      revNum,
      String(author || 'system'),
      String(comment || ''),
      JSON.stringify(snapshot),
      ts
    );
    stmts.setActiveRevision.run(revNum, ts, sid);
    // Prune revisions beyond the latest MAX_REVISIONS_PER_SCENE (50) per scene
    stmts.pruneOldRevisions.run(sid, sid, MAX_REVISIONS_PER_SCENE);
    return mapRevisionRow(stmts.getRevision.get(sid, revNum), { includeSnapshot: false });
  }

  function setActiveRevision(sceneId, revisionNumber) {
    const sid = String(sceneId);
    stmts.setActiveRevision.run(Number(revisionNumber), nowIso(), sid);
  }

  // ---- Dynamic Zones ----
  function listZones(sceneId) {
    return stmts.listZones.all(String(sceneId)).map(mapZoneRow);
  }

  function getZone(sceneId, zoneId) {
    return mapZoneRow(stmts.getZone.get(String(sceneId), String(zoneId)));
  }

  function getZoneByKey(sceneId, zoneKey) {
    return mapZoneRow(stmts.getZoneByKey.get(String(sceneId), String(zoneKey)));
  }

  function upsertZone(sceneId, zoneData) {
    const sid = String(sceneId);
    const ts = nowIso();

    if (zoneData.zoneId) {
      const existing = stmts.getZone.get(sid, String(zoneData.zoneId));
      if (existing) {
        stmts.updateZone.run(
          zoneData.layerId !== undefined ? zoneData.layerId : existing.layer_id,
          zoneData.zoneKey ?? existing.zone_key,
          zoneData.name ?? existing.name,
          zoneData.zoneOrder !== undefined ? Number(zoneData.zoneOrder) : Number(existing.zone_order ?? 0),
          (zoneData.publishedToMain !== undefined ? zoneData.publishedToMain : Number(existing.published_to_main) === 1) ? 1 : 0,
          JSON.stringify(zoneData.mainPos2d ?? safeJsonParse(existing.main_pos2d_json, {})),
          JSON.stringify(zoneData.mainTransform3d ?? safeJsonParse(existing.main_transform3d_json, {})),
          JSON.stringify(zoneData.cardConfig ?? safeJsonParse(existing.card_config_json, { kpis: [] })),
          ts,
          sid,
          existing.zone_id
        );
        stmts.touchScene.run(ts, sid);
        return getZone(sid, existing.zone_id);
      }
      const conflict = stmts.getZoneAnyScene.get(String(zoneData.zoneId));
      if (conflict && conflict.scene_id !== sid) {
        throw createHttpError(409, `Zone ID "${zoneData.zoneId}" already exists in another scene.`, {
          code: 'ZONE_ID_CONFLICT',
          zoneId: zoneData.zoneId,
        });
      }
    }

    if (zoneData.zoneKey) {
      const existingByKey = stmts.getZoneByKey.get(sid, String(zoneData.zoneKey));
      if (existingByKey) {
        stmts.updateZone.run(
          zoneData.layerId !== undefined ? zoneData.layerId : existingByKey.layer_id,
          existingByKey.zone_key,
          zoneData.name ?? existingByKey.name,
          zoneData.zoneOrder !== undefined ? Number(zoneData.zoneOrder) : Number(existingByKey.zone_order ?? 0),
          (zoneData.publishedToMain !== undefined ? zoneData.publishedToMain : Number(existingByKey.published_to_main) === 1) ? 1 : 0,
          JSON.stringify(zoneData.mainPos2d ?? safeJsonParse(existingByKey.main_pos2d_json, {})),
          JSON.stringify(zoneData.mainTransform3d ?? safeJsonParse(existingByKey.main_transform3d_json, {})),
          JSON.stringify(zoneData.cardConfig ?? safeJsonParse(existingByKey.card_config_json, { kpis: [] })),
          ts,
          sid,
          existingByKey.zone_id
        );
        stmts.touchScene.run(ts, sid);
        return getZone(sid, existingByKey.zone_id);
      }
    }

    const zoneCount = Number(stmts.countZones.get(sid)?.cnt ?? 0);
    if (zoneCount >= MAX_ZONES_PER_SCENE) {
      throw createHttpError(400, `Scene "${sid}" has reached the maximum zone cap of ${MAX_ZONES_PER_SCENE}.`, {
        code: 'MAX_ZONES_EXCEEDED',
        maxZones: MAX_ZONES_PER_SCENE,
      });
    }

    const zoneId = zoneData.zoneId || `zone_${randomUUID()}`;
    stmts.insertZone.run(
      zoneId,
      sid,
      zoneData.layerId ?? null,
      String(zoneData.zoneKey),
      String(zoneData.name),
      Number(zoneData.zoneOrder ?? 0),
      zoneData.publishedToMain ? 1 : 0,
      JSON.stringify(zoneData.mainPos2d || {}),
      JSON.stringify(zoneData.mainTransform3d || {}),
      JSON.stringify(zoneData.cardConfig || { kpis: [] }),
      ts,
      ts
    );
    stmts.touchScene.run(ts, sid);
    return getZone(sid, zoneId);
  }

  function deleteZone(sceneId, zoneId) {
    const sid = String(sceneId);
    const zid = String(zoneId);
    return designDb.runInTx(() => {
      const existing = stmts.getZone.get(sid, zid);
      if (!existing) return false;
      const layerId = existing.layer_id;
      stmts.deleteZone.run(sid, zid);
      // Clean up orphaned layer ONLY when zero nodes and zero other zones still reference it
      if (layerId) {
        const nodeCnt = Number(stmts.countNodesOnLayer.get(sid, layerId)?.cnt ?? 0);
        const otherZoneCnt = Number(stmts.countOtherZonesOnLayer.get(sid, layerId, zid)?.cnt ?? 0);
        if (nodeCnt === 0 && otherZoneCnt === 0) {
          stmts.deleteLayer.run(sid, layerId);
        }
      }
      stmts.touchScene.run(nowIso(), sid);
      return true;
    });
  }

  function updateZoneLayoutsBatch(sceneId, layouts) {
    const sid = String(sceneId);
    const ts = nowIso();
    return designDb.runInTx(() => {
      const updated = [];
      for (const item of layouts || []) {
        const existing = stmts.getZone.get(sid, String(item.zoneId));
        if (!existing) continue;
        const nextPos2d = item.mainPos2d !== undefined
          ? { ...safeJsonParse(existing.main_pos2d_json, {}), ...item.mainPos2d }
          : safeJsonParse(existing.main_pos2d_json, {});
        const nextT3d = item.mainTransform3d !== undefined
          ? { ...safeJsonParse(existing.main_transform3d_json, {}), ...item.mainTransform3d }
          : safeJsonParse(existing.main_transform3d_json, {});
        const nextOrder = item.zoneOrder !== undefined ? Number(item.zoneOrder) : Number(existing.zone_order ?? 0);
        const nextPub = item.publishedToMain !== undefined
          ? (item.publishedToMain ? 1 : 0)
          : Number(existing.published_to_main ?? 0);
        stmts.updateZoneLayout.run(
          JSON.stringify(nextPos2d),
          JSON.stringify(nextT3d),
          nextOrder,
          nextPub,
          ts,
          sid,
          existing.zone_id
        );
        updated.push(getZone(sid, existing.zone_id));
      }
      if (updated.length > 0) {
        stmts.touchScene.run(ts, sid);
      }
      return updated;
    });
  }

  // ---- Inter-Zone Links ----
  function listInterlinks(sceneId) {
    return stmts.listInterlinks.all(String(sceneId)).map(mapInterlinkRow);
  }

  function getInterlink(sceneId, linkId) {
    return mapInterlinkRow(stmts.getInterlink.get(String(sceneId), String(linkId)));
  }

  function upsertInterlink(sceneId, link) {
    const sid = String(sceneId);
    const ts = nowIso();
    if (link.linkId) {
      const existing = stmts.getInterlink.get(sid, String(link.linkId));
      if (existing) {
        stmts.updateInterlink.run(
          link.fromZoneId ?? existing.from_zone_id,
          link.toZoneId ?? existing.to_zone_id,
          link.medium ?? existing.medium,
          link.label !== undefined ? link.label : existing.label,
          sid,
          existing.link_id
        );
        stmts.touchScene.run(ts, sid);
        return getInterlink(sid, existing.link_id);
      }
      const conflict = stmts.getInterlinkAnyScene.get(String(link.linkId));
      if (conflict && conflict.scene_id !== sid) {
        throw createHttpError(409, `Interlink ID "${link.linkId}" already exists in another scene.`, {
          code: 'INTERLINK_ID_CONFLICT',
          linkId: link.linkId,
        });
      }
    }
    const linkId = link.linkId || `ilink_${randomUUID()}`;
    stmts.insertInterlink.run(
      linkId,
      sid,
      String(link.fromZoneId),
      String(link.toZoneId),
      String(link.medium || 'fluid'),
      String(link.label || ''),
      ts
    );
    stmts.touchScene.run(ts, sid);
    return getInterlink(sid, linkId);
  }

  function deleteInterlink(sceneId, linkId) {
    const sid = String(sceneId);
    const res = stmts.deleteInterlink.run(sid, String(linkId));
    if (Number(res?.changes ?? 0) > 0) {
      stmts.touchScene.run(nowIso(), sid);
      return true;
    }
    return false;
  }

  // ---- ISA-18.2 Alarm Acknowledgements ----
  function listAlarmAcks(sceneId) {
    return stmts.listAlarmAcks.all(String(sceneId)).map(mapAlarmAckRow);
  }

  function acknowledgeAlarm(sceneId, alarmKey, actor = 'operator') {
    const sid = String(sceneId);
    const key = String(alarmKey);
    const ts = nowIso();
    stmts.upsertAlarmAck.run(sid, key, String(actor || 'operator'), ts);
    return { sceneId: sid, alarmKey: key, ackedBy: String(actor || 'operator'), ackedAt: ts };
  }

  function clearAlarmAck(sceneId, alarmKey) {
    const res = stmts.deleteAlarmAck.run(String(sceneId), String(alarmKey));
    return Number(res?.changes ?? 0) > 0;
  }

  // ---- Cross-module safety: component reference lookup ----
  function findComponentReferences(componentId) {
    const cid = String(componentId || '').trim();
    if (!cid) {
      return { componentId: '', referenceCount: 0, references: [] };
    }
    const rows = stmts.findComponentRefs.all(cid);
    const references = rows.map((r) => ({
      sceneId: r.scene_id,
      projectId: r.project_id,
      sceneName: r.scene_name,
      nodeId: r.node_id,
      label: r.label,
    }));
    return {
      componentId: cid,
      referenceCount: references.length,
      references,
    };
  }

  return {
    runInTx: designDb.runInTx,
    countScenes,
    listScenes,
    getSceneMeta,
    findFirstSceneByProject,
    getSceneFull,
    createScene,
    updateScene,
    deleteScene,
    listLayers,
    upsertLayer,
    deleteLayer,
    listNodes,
    getNode,
    insertNode,
    updateNode,
    deleteNode,
    listEdges,
    getEdge,
    insertEdge,
    updateEdge,
    deleteEdge,
    listBindings,
    listNodeBindings,
    getBinding,
    upsertBinding,
    deleteBinding,
    deleteNodeBindings,
    listLogicRules,
    listNodeLogicRules,
    getLogicRule,
    upsertLogicRule,
    deleteLogicRule,
    deleteNodeLogicRules,
    replaceSceneGraph,
    restoreZonesAndInterlinks,
    mergeSceneGraph,
    listRevisions,
    getRevision,
    getNextRevisionNumber,
    insertRevision,
    setActiveRevision,
    listZones,
    getZone,
    getZoneByKey,
    upsertZone,
    deleteZone,
    updateZoneLayoutsBatch,
    listInterlinks,
    getInterlink,
    upsertInterlink,
    deleteInterlink,
    listAlarmAcks,
    acknowledgeAlarm,
    clearAlarmAck,
    findComponentReferences,
  };
}
