// LAN Sync Module — Design Studio Scenes Adapter (data/ngx-designs.sqlite)
// Syncs design_scenes + scene_layers + scene_nodes + scene_edges + node_tag_bindings + scene_revisions atomically per scene UUID.

import path from 'node:path';
import { assertEntityAdapterPort } from '../../ports/entityAdapterPort.mjs';
import {
  hashPayload,
  openSqlite,
  runInTx,
  statDbWatermark,
  tableExists,
} from './adapterHelpers.mjs';

export function createDesignsAdapter({ dataDir }) {
  const dbPath = path.join(path.resolve(dataDir), 'ngx-designs.sqlite');
  let lastWatermark = '';
  let cachedDigests = null;

  function loadSceneBundle(db, sceneId) {
    const scene = db.prepare('SELECT * FROM design_scenes WHERE id = ?').get(sceneId);
    if (!scene) return null;
    const layers = db.prepare('SELECT * FROM scene_layers WHERE scene_id = ? ORDER BY sort_order ASC, id ASC').all(sceneId);
    const nodes = db.prepare('SELECT * FROM scene_nodes WHERE scene_id = ? ORDER BY node_id ASC').all(sceneId);
    const edges = db.prepare('SELECT * FROM scene_edges WHERE scene_id = ? ORDER BY edge_id ASC').all(sceneId);
    const bindings = db.prepare('SELECT * FROM node_tag_bindings WHERE scene_id = ? ORDER BY binding_id ASC').all(sceneId);
    const revisions = db.prepare('SELECT * FROM scene_revisions WHERE scene_id = ? ORDER BY revision_number ASC').all(sceneId);
    return {
      kind: 'design_scene',
      scene,
      layers,
      nodes,
      edges,
      bindings,
      revisions,
    };
  }

  function invalidateCache() {
    lastWatermark = '';
    cachedDigests = null;
  }

  const adapter = {
    getScope() {
      return 'designs';
    },

    hasLocalChangesSinceLastScan() {
      const wm = statDbWatermark(dbPath);
      if (wm === lastWatermark && cachedDigests !== null) return false;
      return true;
    },

    listEntityDigests() {
      const map = new Map();
      const db = openSqlite(dbPath, { readOnly: true });
      if (!db) return map;
      try {
        if (!tableExists(db, 'design_scenes')) return map;
        const ids = db.prepare('SELECT id FROM design_scenes ORDER BY id ASC').all().map((r) => r.id);
        for (const id of ids) {
          const bundle = loadSceneBundle(db, id);
          if (bundle) map.set(`scene||${id}`, hashPayload(bundle));
        }
        lastWatermark = statDbWatermark(dbPath);
        cachedDigests = map;
        return new Map(map);
      } finally {
        db.close();
      }
    },

    exportEntity(entityKey) {
      if (!entityKey.startsWith('scene||')) return null;
      const sceneId = entityKey.slice(7);
      const db = openSqlite(dbPath, { readOnly: true });
      if (!db) return null;
      try {
        return loadSceneBundle(db, sceneId);
      } finally {
        db.close();
      }
    },

    applyUpsert(entityKey, payload) {
      if (!payload || payload.kind !== 'design_scene' || !payload.scene?.id) return false;
      const sceneId = String(payload.scene.id);
      if (entityKey !== `scene||${sceneId}`) return false;

      const db = openSqlite(dbPath, { readOnly: false });
      if (!db) return false;
      try {
        runInTx(db, () => {
          db.exec('PRAGMA foreign_keys = ON;');
          const s = payload.scene;
          db.prepare(`
            INSERT INTO design_scenes (
              id, project_id, name, isa_profile, grid_config_json, active_revision, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
              project_id = excluded.project_id,
              name = excluded.name,
              isa_profile = excluded.isa_profile,
              grid_config_json = excluded.grid_config_json,
              active_revision = excluded.active_revision,
              updated_at = excluded.updated_at
          `).run(
            s.id, s.project_id, s.name, s.isa_profile || 'isa101_high_perf',
            s.grid_config_json || '{}', Number(s.active_revision || 1), s.created_at, s.updated_at,
          );

          db.prepare('DELETE FROM scene_revisions WHERE scene_id = ?').run(sceneId);
          db.prepare('DELETE FROM node_tag_bindings WHERE scene_id = ?').run(sceneId);
          db.prepare('DELETE FROM scene_edges WHERE scene_id = ?').run(sceneId);
          db.prepare('DELETE FROM scene_nodes WHERE scene_id = ?').run(sceneId);
          db.prepare('DELETE FROM scene_layers WHERE scene_id = ?').run(sceneId);

          const insLayer = db.prepare(`
            INSERT INTO scene_layers (id, scene_id, layer_key, name, elevation_m, visible, sort_order)
            VALUES (?, ?, ?, ?, ?, ?, ?)
          `);
          for (const l of payload.layers || []) {
            insLayer.run(l.id, sceneId, l.layer_key, l.name, Number(l.elevation_m || 0), Number(l.visible ?? 1), Number(l.sort_order || 0));
          }

          const insNode = db.prepare(`
            INSERT INTO scene_nodes (
              node_id, scene_id, component_id, device_id, layer_id, label,
              pos2d_json, transform3d_json, style_overrides_json, locked, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `);
          for (const n of payload.nodes || []) {
            insNode.run(
              n.node_id, sceneId, n.component_id, n.device_id ?? null, n.layer_id ?? null,
              n.label || '', n.pos2d_json || '{}', n.transform3d_json || '{}',
              n.style_overrides_json || '{}', Number(n.locked || 0), n.created_at, n.updated_at,
            );
          }

          const insEdge = db.prepare(`
            INSERT INTO scene_edges (
              edge_id, scene_id, from_node_id, from_port_key, to_node_id, to_port_key,
              medium, waypoints2d_json, waypoints3d_json, flow_tag_key, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `);
          for (const e of payload.edges || []) {
            insEdge.run(
              e.edge_id, sceneId, e.from_node_id, e.from_port_key || 'out',
              e.to_node_id, e.to_port_key || 'in', e.medium || 'fluid',
              e.waypoints2d_json || '[]', e.waypoints3d_json || '[]', e.flow_tag_key ?? null, e.created_at,
            );
          }

          const insBind = db.prepare(`
            INSERT INTO node_tag_bindings (
              binding_id, scene_id, node_id, role_key, tag_key, part_key,
              behavior_type, config_json, write_guard_json, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `);
          for (const b of payload.bindings || []) {
            insBind.run(
              b.binding_id, sceneId, b.node_id, b.role_key, b.tag_key, b.part_key || '',
              b.behavior_type, b.config_json || '{}', b.write_guard_json || '{}',
              b.created_at, b.updated_at,
            );
          }

          const insRev = db.prepare(`
            INSERT INTO scene_revisions (id, scene_id, revision_number, author, comment, snapshot_json, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
          `);
          for (const r of payload.revisions || []) {
            insRev.run(r.id, sceneId, Number(r.revision_number), r.author || 'system', r.comment || '', r.snapshot_json, r.created_at);
          }
        });
        invalidateCache();
        return true;
      } finally {
        db.close();
      }
    },

    applyDelete(entityKey) {
      if (!entityKey.startsWith('scene||')) return false;
      const sceneId = entityKey.slice(7);
      const db = openSqlite(dbPath, { readOnly: false });
      if (!db) return false;
      try {
        runInTx(db, () => {
          db.exec('PRAGMA foreign_keys = ON;');
          db.prepare('DELETE FROM design_scenes WHERE id = ?').run(sceneId);
        });
        invalidateCache();
        return true;
      } finally {
        db.close();
      }
    },
  };

  return assertEntityAdapterPort(adapter);
}
