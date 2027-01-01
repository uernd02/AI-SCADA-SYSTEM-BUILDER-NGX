// LAN Sync Module — Component Library & 2D/3D Assets Adapter (data/ngx-components.sqlite + data/component-assets/)
// Syncs categories, components (+ ports/parts/contracts + FTS5 index rebuild), and content-addressed asset files.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { SYNC_LIMITS } from '../../domain/contracts.mjs';
import { isSafeAssetRelPath } from '../../domain/securityPolicy.mjs';
import { assertEntityAdapterPort } from '../../ports/entityAdapterPort.mjs';
import {
  hashPayload,
  openSqlite,
  runInTx,
  statDbWatermark,
  tableExists,
} from './adapterHelpers.mjs';

export function createComponentsAdapter({ dataDir }) {
  const resolvedDataDir = path.resolve(dataDir);
  const dbPath = path.join(resolvedDataDir, 'ngx-components.sqlite');
  const assetsRoot = path.join(resolvedDataDir, 'component-assets');
  let lastWatermark = '';
  let cachedDigests = null;

  function statAssetsWatermark() {
    let sig = '';
    for (const sub of ['2d', '3d', 'thumb']) {
      const dir = path.join(assetsRoot, sub);
      if (!fs.existsSync(dir)) continue;
      const files = fs.readdirSync(dir).sort();
      for (const f of files) {
        const rel = `${sub}/${f}`;
        if (!isSafeAssetRelPath(rel)) continue;
        try {
          const st = fs.statSync(path.join(dir, f));
          sig += `${rel}:${st.size}:${Math.trunc(st.mtimeMs)};`;
        } catch {}
      }
    }
    return sig;
  }

  function loadComponentBundle(db, componentId) {
    const component = db.prepare('SELECT * FROM components WHERE id = ?').get(componentId);
    if (!component) return null;
    const category = db.prepare('SELECT * FROM component_categories WHERE id = ?').get(component.category_id) || null;
    const ports = db.prepare('SELECT port_key, label, direction, medium, position_2d_json, position_3d_json, metadata_json, sort_order FROM component_ports WHERE component_id = ? ORDER BY sort_order ASC, port_key ASC').all(componentId);
    const parts = db.prepare('SELECT part_key, label, target_node, svg_element_id, animation_type, default_state, tag_role, config_json, sort_order FROM component_parts WHERE component_id = ? ORDER BY sort_order ASC, part_key ASC').all(componentId);
    const contracts = db.prepare('SELECT role, label, data_type, unit, required, access, match_patterns_json, default_range_json, description, sort_order FROM component_tag_contracts WHERE component_id = ? ORDER BY sort_order ASC, role ASC').all(componentId);
    const assetRefs = [];
    for (const [kind, sha] of [['3d', component.asset_3d_sha256], ['2d', component.asset_2d_sha256], ['thumb', component.asset_thumb_sha256]]) {
      if (sha) {
        const ref = db.prepare('SELECT * FROM asset_blobs_ref WHERE kind = ? AND sha256 = ?').get(kind, sha);
        if (ref) assetRefs.push(ref);
      }
    }
    return { kind: 'component_bundle', category, component, ports, parts, contracts, assetRefs };
  }

  function rebuildFtsForComponent(db, componentId) {
    if (!tableExists(db, 'components_fts')) return;
    db.prepare('DELETE FROM components_fts WHERE component_id = ?').run(componentId);
    const comp = db.prepare(`
      SELECT c.id, c.name, c.slug, c.description, c.isa_role, c.keywords_json,
             COALESCE(cat.name, '') AS category_name
      FROM components c
      LEFT JOIN component_categories cat ON cat.id = c.category_id
      WHERE c.id = ?
    `).get(componentId);
    if (!comp) return;
    const roles = db.prepare('SELECT role FROM component_tag_contracts WHERE component_id = ?').all(componentId).map((r) => r.role).join(' ');
    let keywords = '';
    try { keywords = JSON.parse(comp.keywords_json || '[]').join(' '); } catch {}
    db.prepare(`
      INSERT INTO components_fts (component_id, name, slug, description, isa_role, keywords, category_name, contract_roles)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(comp.id, comp.name, comp.slug, comp.description, comp.isa_role, keywords, comp.category_name, roles);
  }

  function invalidateCache() {
    lastWatermark = '';
    cachedDigests = null;
  }

  const adapter = {
    getScope() {
      return 'components';
    },

    hasLocalChangesSinceLastScan() {
      const wm = `${statDbWatermark(dbPath)}##${statAssetsWatermark()}`;
      if (wm === lastWatermark && cachedDigests !== null) return false;
      return true;
    },

    listEntityDigests() {
      const map = new Map();
      const db = openSqlite(dbPath, { readOnly: true });
      if (db) {
        try {
          if (tableExists(db, 'component_categories')) {
            for (const cat of db.prepare('SELECT * FROM component_categories ORDER BY id ASC').all()) {
              map.set(`category||${cat.id}`, hashPayload({ kind: 'component_category', ...cat }));
            }
          }
          if (tableExists(db, 'components')) {
            for (const r of db.prepare('SELECT id FROM components ORDER BY id ASC').all()) {
              const bundle = loadComponentBundle(db, r.id);
              if (bundle) map.set(`component||${r.id}`, hashPayload(bundle));
            }
          }
        } finally {
          db.close();
        }
      }

      for (const sub of ['2d', '3d', 'thumb']) {
        const dir = path.join(assetsRoot, sub);
        if (!fs.existsSync(dir)) continue;
        for (const f of fs.readdirSync(dir).sort()) {
          const rel = `${sub}/${f}`;
          if (!isSafeAssetRelPath(rel)) continue;
          const full = path.join(dir, f);
          const st = fs.statSync(full);
          if (!st.isFile() || st.size > SYNC_LIMITS.MAX_ASSET_FILE_BYTES) continue;
          // Content-addressed filename already contains SHA-256; verify digest from disk
          const sha = createHash('sha256').update(fs.readFileSync(full)).digest('hex');
          map.set(`asset||${rel}`, sha);
        }
      }

      lastWatermark = `${statDbWatermark(dbPath)}##${statAssetsWatermark()}`;
      cachedDigests = map;
      return new Map(map);
    },

    exportEntity(entityKey) {
      if (entityKey.startsWith('asset||')) {
        const rel = entityKey.slice(7);
        if (!isSafeAssetRelPath(rel)) return null;
        const full = path.resolve(assetsRoot, rel);
        if (!full.startsWith(assetsRoot + path.sep) || !fs.existsSync(full)) return null;
        const buf = fs.readFileSync(full);
        if (buf.length > SYNC_LIMITS.MAX_ASSET_FILE_BYTES) return null;
        return {
          kind: 'component_asset',
          relPath: rel,
          sha256: createHash('sha256').update(buf).digest('hex'),
          bytesB64: buf.toString('base64'),
        };
      }

      const db = openSqlite(dbPath, { readOnly: true });
      if (!db) return null;
      try {
        if (entityKey.startsWith('category||')) {
          const id = entityKey.slice(10);
          const row = db.prepare('SELECT * FROM component_categories WHERE id = ?').get(id);
          return row ? { kind: 'component_category', ...row } : null;
        }
        if (entityKey.startsWith('component||')) {
          const id = entityKey.slice(11);
          return loadComponentBundle(db, id);
        }
        return null;
      } finally {
        db.close();
      }
    },

    applyUpsert(entityKey, payload) {
      if (!payload || typeof payload !== 'object') return false;

      if (payload.kind === 'component_asset') {
        const rel = String(payload.relPath || '');
        if (!isSafeAssetRelPath(rel) || entityKey !== `asset||${rel}`) {
          throw new Error(`Unsafe component asset path: ${rel}`);
        }
        const buf = Buffer.from(String(payload.bytesB64 || ''), 'base64');
        if (buf.length === 0 || buf.length > SYNC_LIMITS.MAX_ASSET_FILE_BYTES) {
          throw new Error(`Component asset ${rel} size out of bounds.`);
        }
        const actualSha = createHash('sha256').update(buf).digest('hex');
        if (payload.sha256 && actualSha !== payload.sha256) {
          throw new Error(`Component asset ${rel} SHA-256 mismatch.`);
        }
        const target = path.resolve(assetsRoot, rel);
        if (!target.startsWith(assetsRoot + path.sep)) {
          throw new Error('Asset path traversal blocked.');
        }
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, buf);
        invalidateCache();
        return true;
      }

      const db = openSqlite(dbPath, { readOnly: false });
      if (!db) return false;
      try {
        runInTx(db, () => {
          db.exec('PRAGMA foreign_keys = ON;');
          if (payload.kind === 'component_category') {
            db.prepare(`
              INSERT INTO component_categories (id, slug, name, description, sort_order, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET
                slug = excluded.slug, name = excluded.name, description = excluded.description,
                sort_order = excluded.sort_order, updated_at = excluded.updated_at
            `).run(payload.id, payload.slug, payload.name, payload.description || '', Number(payload.sort_order ?? 100), payload.created_at, payload.updated_at);
          } else if (payload.kind === 'component_bundle' && payload.component?.id) {
            if (payload.category?.id) {
              const cat = payload.category;
              db.prepare(`
                INSERT OR IGNORE INTO component_categories (id, slug, name, description, sort_order, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
              `).run(cat.id, cat.slug, cat.name, cat.description || '', Number(cat.sort_order ?? 100), cat.created_at, cat.updated_at);
            }
            const c = payload.component;
            db.prepare(`
              INSERT INTO components (
                id, slug, name, category_id, isa_role, description, keywords_json,
                manufacturer, model_number, status, is_starter,
                default_width, default_height, default_depth,
                asset_3d_sha256, asset_3d_filename, asset_3d_bytes,
                asset_2d_sha256, asset_2d_filename, asset_2d_bytes,
                asset_thumb_sha256, asset_thumb_filename, asset_thumb_bytes,
                metadata_json, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET
                slug = excluded.slug, name = excluded.name, category_id = excluded.category_id,
                isa_role = excluded.isa_role, description = excluded.description,
                keywords_json = excluded.keywords_json, manufacturer = excluded.manufacturer,
                model_number = excluded.model_number, status = excluded.status,
                is_starter = excluded.is_starter, default_width = excluded.default_width,
                default_height = excluded.default_height, default_depth = excluded.default_depth,
                asset_3d_sha256 = excluded.asset_3d_sha256, asset_3d_filename = excluded.asset_3d_filename, asset_3d_bytes = excluded.asset_3d_bytes,
                asset_2d_sha256 = excluded.asset_2d_sha256, asset_2d_filename = excluded.asset_2d_filename, asset_2d_bytes = excluded.asset_2d_bytes,
                asset_thumb_sha256 = excluded.asset_thumb_sha256, asset_thumb_filename = excluded.asset_thumb_filename, asset_thumb_bytes = excluded.asset_thumb_bytes,
                metadata_json = excluded.metadata_json, updated_at = excluded.updated_at
            `).run(
              c.id, c.slug, c.name, c.category_id, c.isa_role || 'generic', c.description || '',
              c.keywords_json || '[]', c.manufacturer || '', c.model_number || '', c.status || 'active',
              Number(c.is_starter || 0), Number(c.default_width ?? 120), Number(c.default_height ?? 120), Number(c.default_depth ?? 120),
              c.asset_3d_sha256 ?? null, c.asset_3d_filename ?? null, c.asset_3d_bytes ?? null,
              c.asset_2d_sha256 ?? null, c.asset_2d_filename ?? null, c.asset_2d_bytes ?? null,
              c.asset_thumb_sha256 ?? null, c.asset_thumb_filename ?? null, c.asset_thumb_bytes ?? null,
              c.metadata_json || '{}', c.created_at, c.updated_at,
            );

            db.prepare('DELETE FROM component_ports WHERE component_id = ?').run(c.id);
            db.prepare('DELETE FROM component_parts WHERE component_id = ?').run(c.id);
            db.prepare('DELETE FROM component_tag_contracts WHERE component_id = ?').run(c.id);

            const insPort = db.prepare(`
              INSERT INTO component_ports (component_id, port_key, label, direction, medium, position_2d_json, position_3d_json, metadata_json, sort_order)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            `);
            for (const p of payload.ports || []) {
              insPort.run(c.id, p.port_key, p.label, p.direction || 'bidirectional', p.medium || 'generic', p.position_2d_json ?? null, p.position_3d_json ?? null, p.metadata_json || '{}', Number(p.sort_order || 0));
            }

            const insPart = db.prepare(`
              INSERT INTO component_parts (component_id, part_key, label, target_node, svg_element_id, animation_type, default_state, tag_role, config_json, sort_order)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `);
            for (const p of payload.parts || []) {
              insPart.run(c.id, p.part_key, p.label, p.target_node ?? null, p.svg_element_id ?? null, p.animation_type || 'color', p.default_state || 'idle', p.tag_role ?? null, p.config_json || '{}', Number(p.sort_order || 0));
            }

            const insContract = db.prepare(`
              INSERT INTO component_tag_contracts (component_id, role, label, data_type, unit, required, access, match_patterns_json, default_range_json, description, sort_order)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `);
            for (const ct of payload.contracts || []) {
              insContract.run(c.id, ct.role, ct.label, ct.data_type || 'number', ct.unit || '', Number(ct.required || 0), ct.access || 'read', ct.match_patterns_json || '[]', ct.default_range_json ?? null, ct.description || '', Number(ct.sort_order || 0));
            }

            const insRef = db.prepare(`
              INSERT INTO asset_blobs_ref (kind, sha256, ext, mime_type, byte_length, ref_count, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(kind, sha256) DO UPDATE SET
                ref_count = MAX(asset_blobs_ref.ref_count, excluded.ref_count),
                updated_at = excluded.updated_at
            `);
            for (const r of payload.assetRefs || []) {
              insRef.run(r.kind, r.sha256, r.ext, r.mime_type, Number(r.byte_length), Number(r.ref_count || 1), r.created_at, r.updated_at);
            }

            rebuildFtsForComponent(db, c.id);
          }
        });
        invalidateCache();
        return true;
      } finally {
        db.close();
      }
    },

    applyDelete(entityKey) {
      if (entityKey.startsWith('asset||')) {
        const rel = entityKey.slice(7);
        if (!isSafeAssetRelPath(rel)) return false;
        const target = path.resolve(assetsRoot, rel);
        if (target.startsWith(assetsRoot + path.sep) && fs.existsSync(target)) {
          fs.unlinkSync(target);
        }
        invalidateCache();
        return true;
      }

      const db = openSqlite(dbPath, { readOnly: false });
      if (!db) return false;
      try {
        runInTx(db, () => {
          db.exec('PRAGMA foreign_keys = ON;');
          if (entityKey.startsWith('component||')) {
            const id = entityKey.slice(11);
            if (tableExists(db, 'components_fts')) {
              db.prepare('DELETE FROM components_fts WHERE component_id = ?').run(id);
            }
            db.prepare('DELETE FROM components WHERE id = ?').run(id);
          } else if (entityKey.startsWith('category||')) {
            const id = entityKey.slice(10);
            try { db.prepare('DELETE FROM component_categories WHERE id = ?').run(id); } catch {}
          }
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
