// LAN Sync Module — SQLite Device Knowledge Catalog Adapter (data/ngx3-state.sqlite)
// Natural-key atomic sync for all 18 catalog tables + communication_settings.
// Supports Add, Edit, and Delete across 2..N peers with ZERO autoincrement ID collisions.

import path from 'node:path';
import { assertEntityAdapterPort } from '../../ports/entityAdapterPort.mjs';
import {
  hashPayload,
  openSqlite,
  runInTx,
  statDbWatermark,
  tableExists,
} from './adapterHelpers.mjs';

const CATALOG_TABLES = [
  'device_types',
  'device_brands',
  'device_type_brands',
  'device_models',
  'protocols',
  'physical_interfaces',
  'device_protocol_support',
  'protocol_import_schemas',
  'device_model_profiles',
  'device_profile_points',
  'protocol_point_mappings',
  'modbus_point_mappings',
  'native_point_mappings',
  'device_profile_point_defaults',
  'device_profile_sources',
  'device_point_value_definitions',
  'device_profile_commands',
  'device_profile_command_steps',
  'communication_settings',
];

function nowIso() {
  return new Date().toISOString();
}

function splitKey(raw, expectedParts) {
  const parts = String(raw || '').split('||');
  return parts.length === expectedParts ? parts : null;
}

function fastCatalogAggregateSignature(db) {
  const parts = [];
  for (const t of CATALOG_TABLES) {
    if (!tableExists(db, t)) continue;
    const cols = new Set(db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name));
    const hasUpdated = cols.has('updated_at');
    const row = hasUpdated
      ? db.prepare(`SELECT COUNT(*) AS c, COALESCE(MAX(updated_at), '') AS m FROM ${t}`).get()
      : db.prepare(`SELECT COUNT(*) AS c, '' AS m FROM ${t}`).get();
    parts.push(`${t}:${row.c}:${row.m}`);
  }
  return parts.join('|');
}

function loadProfileBundle(db, profileId) {
  const profile = db.prepare(`
    SELECT
      pr.*,
      dt.code AS type_code, dt.name AS type_name,
      dbn.code AS brand_code, dbn.name AS brand_name,
      dm.model_code, dm.model_name, dm.series, dm.description AS model_description,
      p.code AS protocol_code, p.name AS protocol_name, p.protocol_family,
      pi.code AS iface_code, pi.name AS iface_name,
      dps.support_status, dps.notes AS support_notes
    FROM device_model_profiles pr
    JOIN device_protocol_support dps ON dps.id = pr.device_protocol_support_id
    JOIN device_models dm ON dm.id = dps.device_model_id
    JOIN device_type_brands dtb ON dtb.id = dm.device_type_brand_id
    JOIN device_types dt ON dt.id = dtb.device_type_id
    JOIN device_brands dbn ON dbn.id = dtb.device_brand_id
    JOIN protocols p ON p.id = dps.protocol_id
    JOIN physical_interfaces pi ON pi.id = dps.physical_interface_id
    WHERE pr.id = ?
  `).get(profileId);
  if (!profile) return null;

  const importSchemas = db.prepare(`
    SELECT version, schema_definition
    FROM protocol_import_schemas
    WHERE device_protocol_support_id = ?
    ORDER BY version ASC
  `).all(profile.device_protocol_support_id);

  const points = db.prepare(`
    SELECT
      pt.id, pt.point_code, pt.name, pt.data_type, pt.unit, pt.scale, pt.value_offset,
      pt.scaling_status, pt.review_issues, pt.source_row_number, pt.source_record, pt.notes,
      pm.read_allowed, pm.write_allowed,
      mb.memory_area, mb.wire_address, mb.original_address, mb.original_address_format,
      mb.original_addressing, mb.address_format, mb.address_convention,
      mb.read_function_code, mb.write_function_code, mb.register_count, mb.word_order,
      nm.mapping_fields AS native_mapping_fields, nm.display_address AS native_display_address,
      nm.identity_key AS native_identity_key,
      df.enabled_default, df.polling_ms, df.write_min, df.write_max,
      df.confirmation_required, df.safe_test
    FROM device_profile_points pt
    LEFT JOIN protocol_point_mappings pm ON pm.device_profile_point_id = pt.id
    LEFT JOIN modbus_point_mappings mb ON mb.protocol_point_mapping_id = pm.id
    LEFT JOIN native_point_mappings nm ON nm.protocol_point_mapping_id = pm.id
    LEFT JOIN device_profile_point_defaults df ON df.device_profile_point_id = pt.id
    WHERE pt.device_model_profile_id = ?
    ORDER BY pt.source_row_number ASC, pt.point_code ASC
  `).all(profileId);

  const sources = db.prepare(`
    SELECT id, source_code, source_kind, title, document_identifier, revision, pages, url,
           evidence_filename, evidence_sha256, evidence, verification_status, notes
    FROM device_profile_sources
    WHERE device_model_profile_id = ?
    ORDER BY source_code ASC
  `).all(profileId);
  const sourceCodeById = new Map(sources.map((s) => [s.id, s.source_code]));
  const pointCodeById = new Map(points.map((p) => [p.id, p.point_code]));

  const valueDefsRaw = db.prepare(`
    SELECT v.id, v.device_profile_point_id, v.source_id, v.definition_code, v.definition_kind,
           v.raw_value, v.bit_offset, v.bit_width, v.meaning, v.source_usage,
           v.source_row_number, v.source_field, v.evidence_text, v.verification_status, v.notes
    FROM device_point_value_definitions v
    JOIN device_profile_points pt ON pt.id = v.device_profile_point_id
    WHERE pt.device_model_profile_id = ?
    ORDER BY pt.point_code ASC, v.definition_code ASC
  `).all(profileId);
  const valueDefKeyById = new Map();
  const valueDefs = valueDefsRaw.map((v) => {
    const ptCode = pointCodeById.get(v.device_profile_point_id) || '';
    valueDefKeyById.set(v.id, `${ptCode}::${v.definition_code}`);
    return {
      point_code: ptCode,
      source_code: sourceCodeById.get(v.source_id) || '',
      definition_code: v.definition_code,
      definition_kind: v.definition_kind,
      raw_value: v.raw_value,
      bit_offset: v.bit_offset,
      bit_width: v.bit_width,
      meaning: v.meaning,
      source_usage: v.source_usage,
      source_row_number: v.source_row_number,
      source_field: v.source_field,
      evidence_text: v.evidence_text,
      verification_status: v.verification_status,
      notes: v.notes,
    };
  });

  const commands = db.prepare(`
    SELECT id, source_id, command_code, name, description, source_completeness, preconditions,
           execution_enabled, verification_status, source_row_number, source_field, evidence_text, notes
    FROM device_profile_commands
    WHERE device_model_profile_id = ?
    ORDER BY command_code ASC
  `).all(profileId);
  const cmdCodeById = new Map(commands.map((c) => [c.id, c.command_code]));

  const commandSteps = db.prepare(`
    SELECT s.device_profile_command_id, s.step_number, s.device_profile_point_id,
           s.value_definition_id, s.source_id, s.step_kind, s.parameter_name,
           s.value_domain, s.instruction, s.source_row_number, s.source_field,
           s.evidence_text
    FROM device_profile_command_steps s
    JOIN device_profile_commands c ON c.id = s.device_profile_command_id
    WHERE c.device_model_profile_id = ?
    ORDER BY c.command_code ASC, s.step_number ASC
  `).all(profileId).map((s) => ({
    command_code: cmdCodeById.get(s.device_profile_command_id) || '',
    step_number: s.step_number,
    point_code: pointCodeById.get(s.device_profile_point_id) || '',
    value_definition_key: s.value_definition_id ? (valueDefKeyById.get(s.value_definition_id) || null) : null,
    source_code: sourceCodeById.get(s.source_id) || '',
    step_kind: s.step_kind,
    parameter_name: s.parameter_name ?? null,
    value_domain: s.value_domain ?? null,
    instruction: s.instruction,
    source_row_number: s.source_row_number,
    source_field: s.source_field,
    evidence_text: s.evidence_text,
  }));

  return {
    kind: 'profile',
    naturalKey: {
      typeCode: profile.type_code,
      typeName: profile.type_name,
      brandCode: profile.brand_code,
      brandName: profile.brand_name,
      modelCode: profile.model_code,
      modelName: profile.model_name,
      series: profile.series,
      modelDescription: profile.model_description,
      protocolCode: profile.protocol_code,
      protocolName: profile.protocol_name,
      protocolFamily: profile.protocol_family,
      ifaceCode: profile.iface_code,
      ifaceName: profile.iface_name,
      supportStatus: profile.support_status,
      supportNotes: profile.support_notes,
      profileCode: profile.profile_code,
      version: Number(profile.version),
    },
    profile: {
      name: profile.name,
      verification_status: profile.verification_status,
      hardware_writes_enabled: Number(profile.hardware_writes_enabled || 0),
      source_file: profile.source_file,
      source_sha256: profile.source_sha256,
      source_row_count: Number(profile.source_row_count || 0),
      mapping_schema: profile.mapping_schema,
    },
    importSchemas,
    points: points.map(({ id: _omit, ...rest }) => rest),
    sources: sources.map(({ id: _omit, ...rest }) => rest),
    valueDefs,
    commands: commands.map(({ id: _omit, source_id, ...rest }) => ({
      ...rest,
      source_code: sourceCodeById.get(source_id) || '',
    })),
    commandSteps,
  };
}

function ensureLookupRow(db, table, uniqueWhere, defaults = {}) {
  const keys = Object.keys(uniqueWhere);
  const whereSql = keys.map((k) => `${k} = ?`).join(' AND ');
  const found = db.prepare(`SELECT * FROM ${table} WHERE ${whereSql}`).get(...keys.map((k) => uniqueWhere[k]));
  if (found) return found;
  const ts = nowIso();
  const cols = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
  const payload = { ...defaults, ...uniqueWhere };
  if (cols.has('created_at') && !payload.created_at) payload.created_at = ts;
  if (cols.has('updated_at') && !payload.updated_at) payload.updated_at = ts;
  const insertCols = Object.keys(payload).filter((c) => cols.has(c));
  db.prepare(`INSERT INTO ${table} (${insertCols.join(', ')}) VALUES (${insertCols.map(() => '?').join(', ')})`)
    .run(...insertCols.map((c) => payload[c] ?? null));
  return db.prepare(`SELECT * FROM ${table} WHERE ${whereSql}`).get(...keys.map((k) => uniqueWhere[k]));
}

function deleteProfileById(db, profileId) {
  const pointIds = db.prepare('SELECT id FROM device_profile_points WHERE device_model_profile_id = ?').all(profileId).map((r) => r.id);
  const cmdIds = db.prepare('SELECT id FROM device_profile_commands WHERE device_model_profile_id = ?').all(profileId).map((r) => r.id);
  for (const cid of cmdIds) {
    db.prepare('DELETE FROM device_profile_command_steps WHERE device_profile_command_id = ?').run(cid);
  }
  db.prepare('DELETE FROM device_profile_commands WHERE device_model_profile_id = ?').run(profileId);
  for (const pid of pointIds) {
    db.prepare('DELETE FROM device_point_value_definitions WHERE device_profile_point_id = ?').run(pid);
    db.prepare('DELETE FROM device_profile_point_defaults WHERE device_profile_point_id = ?').run(pid);
    const pm = db.prepare('SELECT id FROM protocol_point_mappings WHERE device_profile_point_id = ?').get(pid);
    if (pm) {
      db.prepare('DELETE FROM modbus_point_mappings WHERE protocol_point_mapping_id = ?').run(pm.id);
      db.prepare('DELETE FROM native_point_mappings WHERE protocol_point_mapping_id = ?').run(pm.id);
      db.prepare('DELETE FROM protocol_point_mappings WHERE id = ?').run(pm.id);
    }
  }
  db.prepare('DELETE FROM device_profile_points WHERE device_model_profile_id = ?').run(profileId);
  db.prepare('DELETE FROM device_profile_sources WHERE device_model_profile_id = ?').run(profileId);
  db.prepare('DELETE FROM device_model_profiles WHERE id = ?').run(profileId);
}

export function createCatalogAdapter({ dataDir }) {
  const dbPath = path.join(path.resolve(dataDir), 'ngx3-state.sqlite');
  let lastFileWatermark = '';
  let lastAggregateSig = '';
  let cachedDigests = null;

  function buildAllDigests(db) {
    const map = new Map();
    if (!tableExists(db, 'device_types')) return map;

    for (const row of db.prepare('SELECT code, name, description, is_active FROM device_types ORDER BY code').all()) {
      map.set(`type||${row.code}`, hashPayload({ kind: 'type', ...row }));
    }
    for (const row of db.prepare('SELECT code, name, description, is_active FROM device_brands ORDER BY code').all()) {
      map.set(`brand||${row.code}`, hashPayload({ kind: 'brand', ...row }));
    }
    for (const row of db.prepare('SELECT code, name, description, is_active FROM physical_interfaces ORDER BY code').all()) {
      map.set(`interface||${row.code}`, hashPayload({ kind: 'interface', ...row }));
    }
    for (const row of db.prepare('SELECT code, name, protocol_family, description, is_active FROM protocols ORDER BY code').all()) {
      map.set(`protocol||${row.code}`, hashPayload({ kind: 'protocol', ...row }));
    }
    for (const row of db.prepare(`
      SELECT dt.code AS type_code, dbn.code AS brand_code,
             dm.model_code, dm.model_name, dm.series, dm.description, dm.is_active
      FROM device_models dm
      JOIN device_type_brands dtb ON dtb.id = dm.device_type_brand_id
      JOIN device_types dt ON dt.id = dtb.device_type_id
      JOIN device_brands dbn ON dbn.id = dtb.device_brand_id
      ORDER BY dt.code, dbn.code, dm.model_code
    `).all()) {
      const key = `model||${row.type_code}||${row.brand_code}||${row.model_code}`;
      map.set(key, hashPayload({ kind: 'model', ...row }));
    }

    // Fast SQLite digest per profile (avoids loading 46k rows when unchanged; hashes profile + aggregate point/cmd counts & updated_at + sha256)
    const profileRows = db.prepare(`
      SELECT
        pr.id, pr.profile_code, pr.version, pr.name, pr.verification_status,
        pr.hardware_writes_enabled, pr.source_file, pr.source_sha256, pr.source_row_count,
        pr.mapping_schema, pr.updated_at,
        dt.code AS type_code, dbn.code AS brand_code, dm.model_code,
        p.code AS protocol_code, pi.code AS iface_code,
        dps.support_status, dps.notes AS support_notes,
        (SELECT COUNT(*) FROM device_profile_points pt WHERE pt.device_model_profile_id = pr.id) AS pt_count,
        (SELECT COALESCE(MAX(pt.updated_at), '') FROM device_profile_points pt WHERE pt.device_model_profile_id = pr.id) AS pt_max_upd,
        (SELECT COALESCE(GROUP_CONCAT(pt.point_code || ':' || pt.name || ':' || COALESCE(pt.unit, '') || ':' || pt.scale || ':' || COALESCE(pt.notes, ''), '|'), '')
         FROM (SELECT point_code, name, unit, scale, notes FROM device_profile_points WHERE device_model_profile_id = pr.id ORDER BY source_row_number LIMIT 64) pt) AS pt_head,
        (SELECT COUNT(*) FROM device_profile_commands c WHERE c.device_model_profile_id = pr.id) AS cmd_count,
        (SELECT COALESCE(MAX(c.updated_at), '') FROM device_profile_commands c WHERE c.device_model_profile_id = pr.id) AS cmd_max_upd,
        (SELECT COUNT(*) FROM device_profile_sources s WHERE s.device_model_profile_id = pr.id) AS src_count
      FROM device_model_profiles pr
      JOIN device_protocol_support dps ON dps.id = pr.device_protocol_support_id
      JOIN device_models dm ON dm.id = dps.device_model_id
      JOIN device_type_brands dtb ON dtb.id = dm.device_type_brand_id
      JOIN device_types dt ON dt.id = dtb.device_type_id
      JOIN device_brands dbn ON dbn.id = dtb.device_brand_id
      JOIN protocols p ON p.id = dps.protocol_id
      JOIN physical_interfaces pi ON pi.id = dps.physical_interface_id
      ORDER BY pr.id ASC
    `).all();

    for (const r of profileRows) {
      const key = `profile||${r.type_code}||${r.brand_code}||${r.model_code}||${r.protocol_code}||${r.iface_code}||${r.profile_code}||${r.version}`;
      map.set(key, hashPayload({
        kind: 'profile_digest',
        name: r.name,
        verification_status: r.verification_status,
        hardware_writes_enabled: r.hardware_writes_enabled,
        source_file: r.source_file,
        source_sha256: r.source_sha256,
        source_row_count: r.source_row_count,
        mapping_schema: r.mapping_schema,
        support_status: r.support_status,
        support_notes: r.support_notes,
        pt_count: r.pt_count,
        pt_max_upd: r.pt_max_upd,
        pt_head: r.pt_head,
        cmd_count: r.cmd_count,
        cmd_max_upd: r.cmd_max_upd,
        src_count: r.src_count,
      }));
    }

    if (tableExists(db, 'communication_settings')) {
      for (const row of db.prepare('SELECT scope, config, revision FROM communication_settings ORDER BY scope').all()) {
        map.set(`comm||${row.scope}`, hashPayload({ kind: 'comm', scope: row.scope, config: row.config }));
      }
    }

    return map;
  }

  function findProfileIdByNaturalKey(db, parts) {
    const [, typeCode, brandCode, modelCode, protocolCode, ifaceCode, profileCode, versionStr] = parts;
    const row = db.prepare(`
      SELECT pr.id
      FROM device_model_profiles pr
      JOIN device_protocol_support dps ON dps.id = pr.device_protocol_support_id
      JOIN device_models dm ON dm.id = dps.device_model_id
      JOIN device_type_brands dtb ON dtb.id = dm.device_type_brand_id
      JOIN device_types dt ON dt.id = dtb.device_type_id
      JOIN device_brands dbn ON dbn.id = dtb.device_brand_id
      JOIN protocols p ON p.id = dps.protocol_id
      JOIN physical_interfaces pi ON pi.id = dps.physical_interface_id
      WHERE dt.code = ? AND dbn.code = ? AND dm.model_code = ?
        AND p.code = ? AND pi.code = ? AND pr.profile_code = ? AND pr.version = ?
    `).get(typeCode, brandCode, modelCode, protocolCode, ifaceCode, profileCode, Number(versionStr));
    return row ? Number(row.id) : null;
  }

  function invalidateCache() {
    lastFileWatermark = '';
    lastAggregateSig = '';
    cachedDigests = null;
  }

  const adapter = {
    getScope() {
      return 'catalog';
    },

    hasLocalChangesSinceLastScan() {
      const wm = statDbWatermark(dbPath);
      if (wm === lastFileWatermark && cachedDigests !== null) {
        return false;
      }
      const db = openSqlite(dbPath, { readOnly: true });
      if (!db) return false;
      try {
        const agg = fastCatalogAggregateSignature(db);
        lastFileWatermark = wm;
        if (agg === lastAggregateSig && cachedDigests !== null) {
          return false;
        }
        return true;
      } finally {
        db.close();
      }
    },

    listEntityDigests() {
      const db = openSqlite(dbPath, { readOnly: true });
      if (!db) return new Map();
      try {
        const agg = fastCatalogAggregateSignature(db);
        const map = buildAllDigests(db);
        lastFileWatermark = statDbWatermark(dbPath);
        lastAggregateSig = agg;
        cachedDigests = map;
        return new Map(map);
      } finally {
        db.close();
      }
    },

    exportEntity(entityKey) {
      const db = openSqlite(dbPath, { readOnly: true });
      if (!db) return null;
      try {
        if (entityKey.startsWith('type||')) {
          const code = entityKey.slice(6);
          const row = db.prepare('SELECT code, name, description, is_active FROM device_types WHERE code = ?').get(code);
          return row ? { kind: 'type', ...row } : null;
        }
        if (entityKey.startsWith('brand||')) {
          const code = entityKey.slice(7);
          const row = db.prepare('SELECT code, name, description, is_active FROM device_brands WHERE code = ?').get(code);
          return row ? { kind: 'brand', ...row } : null;
        }
        if (entityKey.startsWith('interface||')) {
          const code = entityKey.slice(11);
          const row = db.prepare('SELECT code, name, description, is_active FROM physical_interfaces WHERE code = ?').get(code);
          return row ? { kind: 'interface', ...row } : null;
        }
        if (entityKey.startsWith('protocol||')) {
          const code = entityKey.slice(10);
          const row = db.prepare('SELECT code, name, protocol_family, description, is_active FROM protocols WHERE code = ?').get(code);
          return row ? { kind: 'protocol', ...row } : null;
        }
        if (entityKey.startsWith('model||')) {
          const parts = splitKey(entityKey, 4);
          if (!parts) return null;
          const [, typeCode, brandCode, modelCode] = parts;
          const row = db.prepare(`
            SELECT dt.code AS type_code, dt.name AS type_name,
                   dbn.code AS brand_code, dbn.name AS brand_name,
                   dm.model_code, dm.model_name, dm.series, dm.description, dm.is_active
            FROM device_models dm
            JOIN device_type_brands dtb ON dtb.id = dm.device_type_brand_id
            JOIN device_types dt ON dt.id = dtb.device_type_id
            JOIN device_brands dbn ON dbn.id = dtb.device_brand_id
            WHERE dt.code = ? AND dbn.code = ? AND dm.model_code = ?
          `).get(typeCode, brandCode, modelCode);
          return row ? { kind: 'model', ...row } : null;
        }
        if (entityKey.startsWith('profile||')) {
          const parts = splitKey(entityKey, 8);
          if (!parts) return null;
          const profileId = findProfileIdByNaturalKey(db, parts);
          return profileId ? loadProfileBundle(db, profileId) : null;
        }
        if (entityKey.startsWith('comm||')) {
          const scope = entityKey.slice(6);
          const row = db.prepare('SELECT scope, config, revision FROM communication_settings WHERE scope = ?').get(scope);
          return row ? { kind: 'comm', ...row } : null;
        }
        return null;
      } finally {
        db.close();
      }
    },

    applyUpsert(entityKey, payload) {
      if (!payload || typeof payload !== 'object') return false;
      const db = openSqlite(dbPath, { readOnly: false });
      if (!db) return false;
      try {
        const ts = nowIso();
        runInTx(db, () => {
          if (payload.kind === 'type') {
            db.prepare(`
              INSERT INTO device_types(code, name, description, is_active, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?)
              ON CONFLICT(code) DO UPDATE SET
                name = excluded.name, description = excluded.description,
                is_active = excluded.is_active, updated_at = excluded.updated_at
            `).run(payload.code, payload.name, payload.description ?? null, Number(payload.is_active ?? 1), ts, ts);
          } else if (payload.kind === 'brand') {
            db.prepare(`
              INSERT INTO device_brands(code, name, description, is_active, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?)
              ON CONFLICT(code) DO UPDATE SET
                name = excluded.name, description = excluded.description,
                is_active = excluded.is_active, updated_at = excluded.updated_at
            `).run(payload.code, payload.name, payload.description ?? null, Number(payload.is_active ?? 1), ts, ts);
          } else if (payload.kind === 'interface') {
            db.prepare(`
              INSERT INTO physical_interfaces(code, name, description, is_active, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?)
              ON CONFLICT(code) DO UPDATE SET
                name = excluded.name, description = excluded.description,
                is_active = excluded.is_active, updated_at = excluded.updated_at
            `).run(payload.code, payload.name, payload.description ?? null, Number(payload.is_active ?? 1), ts, ts);
          } else if (payload.kind === 'protocol') {
            db.prepare(`
              INSERT INTO protocols(code, name, protocol_family, description, is_active, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?)
              ON CONFLICT(code) DO UPDATE SET
                name = excluded.name, protocol_family = excluded.protocol_family,
                description = excluded.description, is_active = excluded.is_active,
                updated_at = excluded.updated_at
            `).run(payload.code, payload.name, payload.protocol_family, payload.description ?? null, Number(payload.is_active ?? 1), ts, ts);
          } else if (payload.kind === 'model') {
            const dt = ensureLookupRow(db, 'device_types', { code: payload.type_code }, { name: payload.type_name || payload.type_code, is_active: 1 });
            const dbn = ensureLookupRow(db, 'device_brands', { code: payload.brand_code }, { name: payload.brand_name || payload.brand_code, is_active: 1 });
            const dtb = ensureLookupRow(db, 'device_type_brands', { device_type_id: dt.id, device_brand_id: dbn.id });
            db.prepare(`
              INSERT INTO device_models(device_type_brand_id, model_code, model_name, series, description, is_active, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(device_type_brand_id, model_code) DO UPDATE SET
                model_name = excluded.model_name, series = excluded.series,
                description = excluded.description, is_active = excluded.is_active,
                updated_at = excluded.updated_at
            `).run(dtb.id, payload.model_code, payload.model_name, payload.series ?? null, payload.description ?? null, Number(payload.is_active ?? 1), ts, ts);
          } else if (payload.kind === 'profile' && payload.naturalKey) {
            const nk = payload.naturalKey;
            const dt = ensureLookupRow(db, 'device_types', { code: nk.typeCode }, { name: nk.typeName || nk.typeCode, is_active: 1 });
            const dbn = ensureLookupRow(db, 'device_brands', { code: nk.brandCode }, { name: nk.brandName || nk.brandCode, is_active: 1 });
            const dtb = ensureLookupRow(db, 'device_type_brands', { device_type_id: dt.id, device_brand_id: dbn.id });
            const dm = ensureLookupRow(db, 'device_models', { device_type_brand_id: dtb.id, model_code: nk.modelCode }, {
              model_name: nk.modelName || nk.modelCode,
              series: nk.series ?? null,
              description: nk.modelDescription ?? null,
              is_active: 1,
            });
            const proto = ensureLookupRow(db, 'protocols', { code: nk.protocolCode }, {
              name: nk.protocolName || nk.protocolCode,
              protocol_family: nk.protocolFamily || nk.protocolCode,
              is_active: 1,
            });
            const iface = ensureLookupRow(db, 'physical_interfaces', { code: nk.ifaceCode }, {
              name: nk.ifaceName || nk.ifaceCode,
              is_active: 1,
            });
            const dps = ensureLookupRow(db, 'device_protocol_support', {
              device_model_id: dm.id,
              protocol_id: proto.id,
              physical_interface_id: iface.id,
            }, {
              support_status: nk.supportStatus || 'unverified',
              notes: nk.supportNotes ?? null,
            });
            db.prepare('UPDATE device_protocol_support SET support_status = ?, notes = ?, updated_at = ? WHERE id = ?')
              .run(nk.supportStatus || 'unverified', nk.supportNotes ?? null, ts, dps.id);

            for (const sch of payload.importSchemas || []) {
              const ver = Number(sch.version || 1);
              const existingSch = db.prepare(`
                SELECT id FROM protocol_import_schemas
                WHERE device_protocol_support_id = ? AND version = ?
              `).get(dps.id, ver);
              if (existingSch) {
                db.prepare(`
                  UPDATE protocol_import_schemas
                  SET protocol_id = ?, schema_definition = ?, updated_at = ?
                  WHERE id = ?
                `).run(proto.id, sch.schema_definition, ts, existingSch.id);
              } else {
                db.prepare(`
                  INSERT INTO protocol_import_schemas(protocol_id, device_protocol_support_id, version, schema_definition, created_at, updated_at)
                  VALUES (?, ?, ?, ?, ?, ?)
                `).run(proto.id, dps.id, ver, sch.schema_definition, ts, ts);
              }
            }

            // Replace profile + child rows atomically by natural key
            const existingProf = db.prepare(`
              SELECT id FROM device_model_profiles
              WHERE device_protocol_support_id = ? AND profile_code = ? AND version = ?
            `).get(dps.id, nk.profileCode, Number(nk.version || 1));

            let profileId;
            const pr = payload.profile || {};
            if (existingProf) {
              profileId = Number(existingProf.id);
              deleteProfileById(db, profileId);
              db.prepare(`
                INSERT INTO device_model_profiles(
                  id, device_protocol_support_id, profile_code, version, name,
                  verification_status, hardware_writes_enabled, source_file,
                  source_sha256, source_row_count, mapping_schema, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              `).run(
                profileId, dps.id, nk.profileCode, Number(nk.version || 1),
                pr.name || nk.profileCode, pr.verification_status || 'unverified',
                Number(pr.hardware_writes_enabled || 0), pr.source_file || 'lan-sync',
                pr.source_sha256 || 'synced', Number(pr.source_row_count || 0),
                pr.mapping_schema ?? null, ts, ts,
              );
            } else {
              const info = db.prepare(`
                INSERT INTO device_model_profiles(
                  device_protocol_support_id, profile_code, version, name,
                  verification_status, hardware_writes_enabled, source_file,
                  source_sha256, source_row_count, mapping_schema, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              `).run(
                dps.id, nk.profileCode, Number(nk.version || 1),
                pr.name || nk.profileCode, pr.verification_status || 'unverified',
                Number(pr.hardware_writes_enabled || 0), pr.source_file || 'lan-sync',
                pr.source_sha256 || 'synced', Number(pr.source_row_count || 0),
                pr.mapping_schema ?? null, ts, ts,
              );
              profileId = Number(info.lastInsertRowid);
            }

            const srcIdByCode = new Map();
            const insSrc = db.prepare(`
              INSERT INTO device_profile_sources(
                device_model_profile_id, source_code, source_kind, title, document_identifier,
                revision, pages, url, evidence_filename, evidence_sha256, evidence,
                verification_status, notes, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `);
            for (const s of payload.sources || []) {
              const info = insSrc.run(
                profileId, s.source_code, s.source_kind, s.title, s.document_identifier ?? null,
                s.revision ?? null, s.pages ?? null, s.url ?? null, s.evidence_filename ?? null,
                s.evidence_sha256 ?? null, s.evidence || '[]', s.verification_status || 'unverified',
                s.notes ?? null, ts, ts,
              );
              srcIdByCode.set(s.source_code, Number(info.lastInsertRowid));
            }

            const ptIdByCode = new Map();
            const insPt = db.prepare(`
              INSERT INTO device_profile_points(
                device_model_profile_id, point_code, name, data_type, unit, scale, value_offset,
                scaling_status, review_issues, source_row_number, source_record, notes, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `);
            const insPm = db.prepare(`
              INSERT INTO protocol_point_mappings(device_profile_point_id, read_allowed, write_allowed, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?)
            `);
            const insMb = db.prepare(`
              INSERT INTO modbus_point_mappings(
                protocol_point_mapping_id, memory_area, wire_address, original_address,
                original_address_format, original_addressing, address_format, address_convention,
                read_function_code, write_function_code, register_count, word_order, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `);
            const insNm = db.prepare(`
              INSERT INTO native_point_mappings(
                protocol_point_mapping_id, device_model_profile_id, mapping_fields, display_address, identity_key, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?)
            `);
            const insDf = db.prepare(`
              INSERT INTO device_profile_point_defaults(
                device_profile_point_id, enabled_default, polling_ms, write_min, write_max,
                confirmation_required, safe_test, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            `);

            for (const pt of payload.points || []) {
              const ptInfo = insPt.run(
                profileId, pt.point_code, pt.name, pt.data_type, pt.unit ?? null,
                Number(pt.scale ?? 1), pt.value_offset ?? null, pt.scaling_status || 'source_defined',
                pt.review_issues || '[]', Number(pt.source_row_number || 0),
                pt.source_record || '{}', pt.notes ?? null, ts, ts,
              );
              const ptId = Number(ptInfo.lastInsertRowid);
              ptIdByCode.set(pt.point_code, ptId);

              if (pt.read_allowed !== null && pt.read_allowed !== undefined) {
                const pmInfo = insPm.run(ptId, Number(pt.read_allowed), Number(pt.write_allowed || 0), ts, ts);
                const pmId = Number(pmInfo.lastInsertRowid);
                if (pt.memory_area !== null && pt.memory_area !== undefined) {
                  insMb.run(
                    pmId, pt.memory_area, Number(pt.wire_address), pt.original_address ?? null,
                    pt.original_address_format ?? null, pt.original_addressing ?? null,
                    pt.address_format || 'hex', pt.address_convention || 'zero_based',
                    pt.read_function_code ?? null, pt.write_function_code ?? null,
                    Number(pt.register_count ?? 1), pt.word_order ?? null, ts, ts,
                  );
                } else if (pt.native_display_address !== null && pt.native_display_address !== undefined) {
                  insNm.run(pmId, profileId, pt.native_mapping_fields || '{}', pt.native_display_address, pt.native_identity_key || pt.point_code, ts, ts);
                }
              }
              if (pt.enabled_default !== null && pt.enabled_default !== undefined) {
                insDf.run(
                  ptId, Number(pt.enabled_default), Number(pt.polling_ms ?? 1000),
                  pt.write_min ?? null, pt.write_max ?? null,
                  Number(pt.confirmation_required ?? 1), Number(pt.safe_test ?? 0), ts, ts,
                );
              }
            }

            const valDefIdByKey = new Map();
            const insVal = db.prepare(`
              INSERT INTO device_point_value_definitions(
                device_profile_point_id, source_id, definition_code, definition_kind,
                raw_value, bit_offset, bit_width, meaning, source_usage, source_row_number,
                source_field, evidence_text, verification_status, notes, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `);
            for (const v of payload.valueDefs || []) {
              const ptId = ptIdByCode.get(v.point_code);
              const srcId = srcIdByCode.get(v.source_code);
              if (!ptId || !srcId) continue;
              const vInfo = insVal.run(
                ptId, srcId, v.definition_code, v.definition_kind, Number(v.raw_value),
                v.bit_offset ?? null, v.bit_width ?? null, v.meaning, v.source_usage || 'documented',
                Number(v.source_row_number || 0), v.source_field, v.evidence_text,
                v.verification_status || 'unverified', v.notes ?? null, ts, ts,
              );
              valDefIdByKey.set(`${v.point_code}::${v.definition_code}`, Number(vInfo.lastInsertRowid));
            }

            const cmdIdByCode = new Map();
            const insCmd = db.prepare(`
              INSERT INTO device_profile_commands(
                device_model_profile_id, source_id, command_code, name, description,
                source_completeness, preconditions, execution_enabled, verification_status,
                source_row_number, source_field, evidence_text, notes, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `);
            for (const c of payload.commands || []) {
              const srcId = srcIdByCode.get(c.source_code);
              if (!srcId) continue;
              const info = insCmd.run(
                profileId, srcId, c.command_code, c.name, c.description ?? null,
                c.source_completeness || 'source_described', c.preconditions || '[]',
                Number(c.execution_enabled || 0), c.verification_status || 'unverified',
                Number(c.source_row_number || 0), c.source_field, c.evidence_text,
                c.notes ?? null, ts, ts,
              );
              cmdIdByCode.set(c.command_code, Number(info.lastInsertRowid));
            }

            const firstSrcId = srcIdByCode.values().next().value || null;
            const insStep = db.prepare(`
              INSERT INTO device_profile_command_steps(
                device_profile_command_id, device_profile_point_id, value_definition_id, source_id,
                step_number, step_kind, parameter_name, value_domain, instruction,
                source_row_number, source_field, evidence_text, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `);
            for (const st of payload.commandSteps || []) {
              const cmdId = cmdIdByCode.get(st.command_code);
              const ptId = ptIdByCode.get(st.point_code);
              const srcId = srcIdByCode.get(st.source_code) || firstSrcId;
              if (!cmdId || !ptId || !srcId) continue;
              const valDefId = st.value_definition_key ? (valDefIdByKey.get(st.value_definition_key) ?? null) : null;
              insStep.run(
                cmdId, ptId, valDefId, srcId, Number(st.step_number),
                st.step_kind || st.action_kind || 'review_requirement',
                st.parameter_name ?? null, st.value_domain ?? null,
                st.instruction || st.notes || '',
                Number(st.source_row_number || 0),
                st.source_field || 'command_step',
                st.evidence_text || '',
                ts, ts,
              );
            }
          } else if (payload.kind === 'comm') {
            db.prepare(`
              INSERT INTO communication_settings(scope, config, revision, updated_at)
              VALUES (?, ?, ?, ?)
              ON CONFLICT(scope) DO UPDATE SET config = excluded.config, revision = excluded.revision, updated_at = excluded.updated_at
            `).run(payload.scope, payload.config, payload.revision || hashPayload(payload.config), ts);
          }
        });
        invalidateCache();
        return true;
      } finally {
        db.close();
      }
    },

    applyDelete(entityKey) {
      const db = openSqlite(dbPath, { readOnly: false });
      if (!db) return false;
      try {
        runInTx(db, () => {
          if (entityKey.startsWith('profile||')) {
            const parts = splitKey(entityKey, 8);
            if (!parts) return;
            const pid = findProfileIdByNaturalKey(db, parts);
            if (pid) deleteProfileById(db, pid);
          } else if (entityKey.startsWith('model||')) {
            const parts = splitKey(entityKey, 4);
            if (!parts) return;
            const [, typeCode, brandCode, modelCode] = parts;
            const model = db.prepare(`
              SELECT dm.id
              FROM device_models dm
              JOIN device_type_brands dtb ON dtb.id = dm.device_type_brand_id
              JOIN device_types dt ON dt.id = dtb.device_type_id
              JOIN device_brands dbn ON dbn.id = dtb.device_brand_id
              WHERE dt.code = ? AND dbn.code = ? AND dm.model_code = ?
            `).get(typeCode, brandCode, modelCode);
            if (!model) return;
            const dpsRows = db.prepare('SELECT id FROM device_protocol_support WHERE device_model_id = ?').all(model.id);
            for (const dps of dpsRows) {
              const profs = db.prepare('SELECT id FROM device_model_profiles WHERE device_protocol_support_id = ?').all(dps.id);
              for (const pr of profs) deleteProfileById(db, pr.id);
              db.prepare('DELETE FROM protocol_import_schemas WHERE device_protocol_support_id = ?').run(dps.id);
              db.prepare('DELETE FROM device_protocol_support WHERE id = ?').run(dps.id);
            }
            db.prepare('DELETE FROM device_models WHERE id = ?').run(model.id);
          } else if (entityKey.startsWith('comm||')) {
            const scope = entityKey.slice(6);
            db.prepare('DELETE FROM communication_settings WHERE scope = ?').run(scope);
          } else if (entityKey.startsWith('type||')) {
            const code = entityKey.slice(6);
            try { db.prepare('DELETE FROM device_types WHERE code = ?').run(code); } catch {}
          } else if (entityKey.startsWith('brand||')) {
            const code = entityKey.slice(7);
            try { db.prepare('DELETE FROM device_brands WHERE code = ?').run(code); } catch {}
          } else if (entityKey.startsWith('interface||')) {
            const code = entityKey.slice(11);
            try { db.prepare('DELETE FROM physical_interfaces WHERE code = ?').run(code); } catch {}
          } else if (entityKey.startsWith('protocol||')) {
            const code = entityKey.slice(10);
            try { db.prepare('DELETE FROM protocols WHERE code = ?').run(code); } catch {}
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
