// LAN Sync Module — Projects & Device Configs Adapter (data/ngx-projects.sqlite)
// Syncs projects, communication mappings, device configs, custom columns & values atomically per project UUID.
// Strictly excludes ngx_agent_settings (local AI URLs/credentials) and archived build ZIP blobs.

import path from 'node:path';
import { assertEntityAdapterPort } from '../../ports/entityAdapterPort.mjs';
import {
  hashPayload,
  openSqlite,
  runInTx,
  statDbWatermark,
  tableExists,
} from './adapterHelpers.mjs';

export function createProjectsAdapter({ dataDir }) {
  const dbPath = path.join(path.resolve(dataDir), 'ngx-projects.sqlite');
  let lastWatermark = '';
  let cachedDigests = null;

  function loadProjectBundle(db, projectId) {
    const project = db.prepare('SELECT * FROM ngx_builder_projects WHERE id = ?').get(projectId);
    if (!project) return null;
    const communication = db.prepare('SELECT * FROM ngx_project_communication WHERE project_id = ?').get(projectId) || null;
    const deviceConfigs = db.prepare('SELECT * FROM ngx_project_device_configs WHERE project_id = ? ORDER BY id ASC').all(projectId);
    const customColumns = tableExists(db, 'ngx_device_custom_columns')
      ? db.prepare('SELECT * FROM ngx_device_custom_columns WHERE project_id = ? ORDER BY id ASC').all(projectId)
      : [];
    const customValues = tableExists(db, 'ngx_device_custom_values')
      ? db.prepare('SELECT * FROM ngx_device_custom_values WHERE project_id = ? ORDER BY device_id ASC, column_id ASC').all(projectId)
      : [];
    return {
      kind: 'project_bundle',
      project,
      communication,
      deviceConfigs,
      customColumns,
      customValues,
    };
  }

  function invalidateCache() {
    lastWatermark = '';
    cachedDigests = null;
  }

  const adapter = {
    getScope() {
      return 'projects';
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
        if (!tableExists(db, 'ngx_builder_projects')) return map;
        const ids = db.prepare('SELECT id FROM ngx_builder_projects ORDER BY id ASC').all().map((r) => r.id);
        for (const id of ids) {
          const bundle = loadProjectBundle(db, id);
          if (bundle) {
            map.set(`project||${id}`, hashPayload(bundle));
          }
        }
        lastWatermark = statDbWatermark(dbPath);
        cachedDigests = map;
        return new Map(map);
      } finally {
        db.close();
      }
    },

    exportEntity(entityKey) {
      if (!entityKey.startsWith('project||')) return null;
      const projectId = entityKey.slice(9);
      const db = openSqlite(dbPath, { readOnly: true });
      if (!db) return null;
      try {
        return loadProjectBundle(db, projectId);
      } finally {
        db.close();
      }
    },

    applyUpsert(entityKey, payload) {
      if (!payload || payload.kind !== 'project_bundle' || !payload.project?.id) return false;
      const projectId = String(payload.project.id);
      if (entityKey !== `project||${projectId}`) return false;

      const db = openSqlite(dbPath, { readOnly: false });
      if (!db) return false;
      try {
        runInTx(db, () => {
          const p = payload.project;
          db.prepare(`
            INSERT INTO ngx_builder_projects (
              id, name, type, design_mode, tag_limit, state_json, revision, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
              name = excluded.name,
              type = excluded.type,
              design_mode = excluded.design_mode,
              tag_limit = excluded.tag_limit,
              state_json = excluded.state_json,
              revision = excluded.revision,
              updated_at = excluded.updated_at
          `).run(
            p.id, p.name, p.type || 'SCADA', p.design_mode || 'SCADA',
            p.tag_limit ?? null, p.state_json || '{}', Number(p.revision || 1),
            p.created_at, p.updated_at,
          );

          if (payload.communication) {
            const c = payload.communication;
            db.prepare(`
              INSERT INTO ngx_project_communication (project_id, config_json, revision, updated_at)
              VALUES (?, ?, ?, ?)
              ON CONFLICT(project_id) DO UPDATE SET
                config_json = excluded.config_json,
                revision = excluded.revision,
                updated_at = excluded.updated_at
            `).run(projectId, c.config_json || '{"version":1,"devices":[],"mappings":[]}', Number(c.revision || 1), c.updated_at);
          } else {
            db.prepare('DELETE FROM ngx_project_communication WHERE project_id = ?').run(projectId);
          }

          // Replace child device configs & custom columns/values cleanly
          if (tableExists(db, 'ngx_device_custom_values')) {
            db.prepare('DELETE FROM ngx_device_custom_values WHERE project_id = ?').run(projectId);
          }
          if (tableExists(db, 'ngx_device_custom_columns')) {
            db.prepare('DELETE FROM ngx_device_custom_columns WHERE project_id = ?').run(projectId);
          }
          db.prepare('DELETE FROM ngx_project_device_configs WHERE project_id = ?').run(projectId);

          const insDev = db.prepare(`
            INSERT INTO ngx_project_device_configs (
              id, project_id, catalog_model_id, catalog_profile_id, device_name, device_type,
              brand, model, protocol, protocol_version, connection_json, slave_id, baud_rate,
              parity, stop_bits, data_bits, com_port, device_host, port, enabled,
              response_timeout_ms, inter_request_gap_ms, read_retries, backoff_ms,
              configuration_status, revision, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `);
          for (const d of payload.deviceConfigs || []) {
            insDev.run(
              d.id, projectId, d.catalog_model_id ?? null, d.catalog_profile_id ?? null,
              d.device_name, d.device_type ?? null, d.brand ?? null, d.model ?? null,
              d.protocol ?? null, d.protocol_version ?? null, d.connection_json || '{}',
              d.slave_id ?? null, d.baud_rate ?? null, d.parity ?? null, d.stop_bits ?? null,
              d.data_bits ?? null, d.com_port ?? null, d.device_host ?? null, d.port ?? null,
              Number(d.enabled ?? 1), d.response_timeout_ms ?? null, d.inter_request_gap_ms ?? null,
              d.read_retries ?? null, d.backoff_ms ?? null, d.configuration_status || 'incomplete',
              Number(d.revision || 1), d.created_at, d.updated_at,
            );
          }

          if (tableExists(db, 'ngx_device_custom_columns')) {
            const insCol = db.prepare(`
              INSERT INTO ngx_device_custom_columns (project_id, id, label, revision, created_at)
              VALUES (?, ?, ?, ?, ?)
            `);
            for (const col of payload.customColumns || []) {
              insCol.run(projectId, col.id, col.label, Number(col.revision || 1), col.created_at);
            }
          }
          if (tableExists(db, 'ngx_device_custom_values')) {
            const insVal = db.prepare(`
              INSERT INTO ngx_device_custom_values (project_id, device_id, column_id, value)
              VALUES (?, ?, ?, ?)
            `);
            for (const val of payload.customValues || []) {
              insVal.run(projectId, val.device_id, val.column_id, val.value ?? null);
            }
          }
        });
        invalidateCache();
        return true;
      } finally {
        db.close();
      }
    },

    applyDelete(entityKey) {
      if (!entityKey.startsWith('project||')) return false;
      const projectId = entityKey.slice(9);
      const db = openSqlite(dbPath, { readOnly: false });
      if (!db) return false;
      try {
        runInTx(db, () => {
          db.exec('PRAGMA foreign_keys = ON;');
          db.prepare('DELETE FROM ngx_builder_projects WHERE id = ?').run(projectId);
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
