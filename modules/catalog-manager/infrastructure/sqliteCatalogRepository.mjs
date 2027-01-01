// Infrastructure adapter: SQLite implementation of CatalogRepositoryPort.
// Uses parameterized queries ONLY and explicit BEGIN / COMMIT / ROLLBACK transactions.

import { inferDefaultInterface } from '../domain/catalogIdentity.mjs';
import { CatalogConflictError, CatalogDomainError } from '../domain/errors.mjs';

function nowIso() {
  return new Date().toISOString();
}

function getDbOrThrow(getCatalogDb) {
  const db = getCatalogDb();
  if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') {
    throw new CatalogDomainError('Catalog SQLite database handle is unavailable.', {
      status: 503,
      code: 'CATALOG_DB_UNAVAILABLE',
    });
  }
  return db;
}

/**
 * Create a SQLite-backed CatalogRepositoryPort implementation.
 *
 * @param {{ getCatalogDb: () => import('node:sqlite').DatabaseSync }} deps
 */
export function createSqliteCatalogRepository({ getCatalogDb }) {
  if (typeof getCatalogDb !== 'function') {
    throw new TypeError('createSqliteCatalogRepository requires a getCatalogDb() function.');
  }

  function getReferenceOptions() {
    const db = getDbOrThrow(getCatalogDb);

    const types = db
      .prepare(
        'SELECT id, code, name, description FROM device_types WHERE is_active = 1 ORDER BY LOWER(name) ASC'
      )
      .all();

    const brands = db
      .prepare(
        'SELECT id, code, name, description FROM device_brands WHERE is_active = 1 ORDER BY LOWER(name) ASC'
      )
      .all();

    const rawProtocols = db
      .prepare(
        `SELECT id, code, name, protocol_family, description
         FROM protocols
         WHERE is_active = 1
         ORDER BY
           CASE
             WHEN code IN ('MODBUS_TCP', 'MODBUS_RTU', 'MODBUS_ASCII') THEN 0
             WHEN code IN ('SIEMENS_S7', 'OPC_UA', 'OPC_UA_NATIVE', 'ETHERNET_IP', 'BACNET_MSTP', 'DNP3_TCP', 'DNP3_SERIAL', 'SLMP_TCP', 'ETHERCAT', 'MQTT', 'RAW_TCP', 'TCP_JSON') THEN 1
             ELSE 2
           END,
           LOWER(name) ASC`
      )
      .all();

    const protocols = rawProtocols.map((p) => ({
      id: p.id,
      code: p.code,
      name: p.name,
      protocolFamily: p.protocol_family,
      protocol_family: p.protocol_family,
      description: p.description ?? null,
      defaultInterface: inferDefaultInterface(p.code),
    }));

    const interfaces = db
      .prepare(
        'SELECT id, code, name, description FROM physical_interfaces WHERE is_active = 1 ORDER BY LOWER(name) ASC'
      )
      .all();

    return {
      ok: true,
      types,
      brands,
      protocols,
      interfaces,
    };
  }

  function saveDeviceWithOptionalCsv(plan) {
    const db = getDbOrThrow(getCatalogDb);
    const { identity, csv } = plan;
    const ts = nowIso();

    db.exec('BEGIN');
    try {
      // 1. Upsert device_types (match by LOWER(name) or code, exact name prioritized)
      let typeRow = db
        .prepare(
          `SELECT id, code, name
           FROM device_types
           WHERE LOWER(name) = LOWER(?) OR code = ?
           ORDER BY CASE WHEN LOWER(name) = LOWER(?) THEN 0 ELSE 1 END
           LIMIT 1`
        )
        .get(identity.deviceType, identity.typeCode, identity.deviceType);
      if (!typeRow) {
        const res = db
          .prepare(
            'INSERT INTO device_types (code, name, description, is_active, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)'
          )
          .run(identity.typeCode, identity.deviceType, null, ts, ts);
        typeRow = { id: Number(res.lastInsertRowid), code: identity.typeCode, name: identity.deviceType };
      }

      // 2. Upsert device_brands (match by LOWER(name) or code, exact name prioritized)
      let brandRow = db
        .prepare(
          `SELECT id, code, name
           FROM device_brands
           WHERE LOWER(name) = LOWER(?) OR code = ?
           ORDER BY CASE WHEN LOWER(name) = LOWER(?) THEN 0 ELSE 1 END
           LIMIT 1`
        )
        .get(identity.brand, identity.brandCode, identity.brand);
      if (!brandRow) {
        const res = db
          .prepare(
            'INSERT INTO device_brands (code, name, description, is_active, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)'
          )
          .run(identity.brandCode, identity.brand, null, ts, ts);
        brandRow = { id: Number(res.lastInsertRowid), code: identity.brandCode, name: identity.brand };
      }

      // 3. Upsert device_type_brands
      let typeBrandRow = db
        .prepare('SELECT id FROM device_type_brands WHERE device_type_id = ? AND device_brand_id = ? LIMIT 1')
        .get(typeRow.id, brandRow.id);
      if (!typeBrandRow) {
        const res = db
          .prepare('INSERT INTO device_type_brands (device_type_id, device_brand_id, created_at) VALUES (?, ?, ?)')
          .run(typeRow.id, brandRow.id, ts);
        typeBrandRow = { id: Number(res.lastInsertRowid) };
      }

      // 4. Upsert device_models (match by (device_type_brand_id, LOWER(model_name)) or model_code, exact name prioritized)
      let modelRow = db
        .prepare(
          `SELECT id, model_code, model_name
           FROM device_models
           WHERE device_type_brand_id = ? AND (LOWER(model_name) = LOWER(?) OR model_code = ?)
           ORDER BY CASE WHEN LOWER(model_name) = LOWER(?) THEN 0 ELSE 1 END
           LIMIT 1`
        )
        .get(typeBrandRow.id, identity.model, identity.modelCode, identity.model);
      if (!modelRow) {
        const res = db
          .prepare(
            `INSERT INTO device_models
             (device_type_brand_id, model_code, model_name, series, description, is_active, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 1, ?, ?)`
          )
          .run(
            typeBrandRow.id,
            identity.modelCode,
            identity.model,
            identity.series,
            identity.description,
            ts,
            ts
          );
        modelRow = { id: Number(res.lastInsertRowid), model_code: identity.modelCode, model_name: identity.model };
      }

      // 5. Upsert protocols (match by LOWER(name) or code, exact name prioritized)
      let protocolRow = db
        .prepare(
          `SELECT id, code, name, protocol_family
           FROM protocols
           WHERE LOWER(name) = LOWER(?) OR code = ?
           ORDER BY CASE WHEN LOWER(name) = LOWER(?) THEN 0 ELSE 1 END
           LIMIT 1`
        )
        .get(identity.protocol, identity.protocolCode, identity.protocol);
      if (!protocolRow) {
        const res = db
          .prepare(
            `INSERT INTO protocols
             (code, name, protocol_family, description, is_active, created_at, updated_at)
             VALUES (?, ?, ?, ?, 1, ?, ?)`
          )
          .run(identity.protocolCode, identity.protocol, identity.protocolFamily, null, ts, ts);
        protocolRow = {
          id: Number(res.lastInsertRowid),
          code: identity.protocolCode,
          name: identity.protocol,
          protocol_family: identity.protocolFamily,
        };
      }

      // 6. Upsert physical_interfaces (match by LOWER(name) or code, exact name prioritized)
      let interfaceRow = db
        .prepare(
          `SELECT id, code, name
           FROM physical_interfaces
           WHERE LOWER(name) = LOWER(?) OR code = ?
           ORDER BY CASE WHEN LOWER(name) = LOWER(?) THEN 0 ELSE 1 END
           LIMIT 1`
        )
        .get(identity.interfaceName, identity.interfaceCode, identity.interfaceName);
      if (!interfaceRow) {
        const res = db
          .prepare(
            `INSERT INTO physical_interfaces
             (code, name, description, is_active, created_at, updated_at)
             VALUES (?, ?, ?, 1, ?, ?)`
          )
          .run(identity.interfaceCode, identity.interfaceName, null, ts, ts);
        interfaceRow = {
          id: Number(res.lastInsertRowid),
          code: identity.interfaceCode,
          name: identity.interfaceName,
        };
      }

      // 7. Upsert device_protocol_support
      let supportRow = db
        .prepare(
          `SELECT id, support_status, notes
           FROM device_protocol_support
           WHERE device_model_id = ? AND protocol_id = ? AND physical_interface_id = ?
           LIMIT 1`
        )
        .get(modelRow.id, protocolRow.id, interfaceRow.id);
      if (!supportRow) {
        const supportStatus = csv ? 'user_imported' : 'unverified';
        const res = db
          .prepare(
            `INSERT INTO device_protocol_support
             (device_model_id, protocol_id, physical_interface_id, support_status, notes, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          )
          .run(modelRow.id, protocolRow.id, interfaceRow.id, supportStatus, identity.notes, ts, ts);
        supportRow = { id: Number(res.lastInsertRowid), support_status: supportStatus, notes: identity.notes };
      } else if (identity.notes && !supportRow.notes) {
        db.prepare('UPDATE device_protocol_support SET notes = ?, updated_at = ? WHERE id = ?').run(
          identity.notes,
          ts,
          supportRow.id
        );
      }

      let profileId = null;
      let profileVersion = null;
      let pointCount = 0;
      let hardwareWritesEnabled = false;

      // 8. Optional CSV Profile + Sources + Points + Mappings + Defaults
      if (csv) {
        const verRow = db
          .prepare(
            `SELECT COALESCE(MAX(version), 0) AS max_ver
             FROM device_model_profiles
             WHERE device_protocol_support_id = ? AND profile_code = ?`
          )
          .get(supportRow.id, identity.profileCode);
        profileVersion = Number(verRow?.max_ver || 0) + 1;
        hardwareWritesEnabled = Boolean(csv.hardwareWritesEnabled);

        const mappingSchema = csv.isModbus
          ? null
          : JSON.stringify({
              format: csv.format,
              headers: csv.headers,
              source: 'user_csv_upload',
            });

        const profileRes = db
          .prepare(
            `INSERT INTO device_model_profiles
             (device_protocol_support_id, profile_code, version, name, verification_status,
              hardware_writes_enabled, source_file, source_sha256, source_row_count, mapping_schema,
              created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            supportRow.id,
            identity.profileCode,
            profileVersion,
            identity.profileName,
            'user_imported',
            hardwareWritesEnabled ? 1 : 0,
            csv.fileName,
            csv.sourceSha256,
            csv.totalPoints,
            mappingSchema,
            ts,
            ts
          );
        profileId = Number(profileRes.lastInsertRowid);

        db.prepare(
          `INSERT INTO device_profile_sources
           (device_model_profile_id, source_code, source_kind, title, evidence_filename,
            evidence_sha256, evidence, verification_status, notes, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          profileId,
          'USER_CSV_UPLOAD',
          'csv_upload',
          `${identity.profileName} (${csv.fileName})`,
          csv.fileName,
          csv.sourceSha256,
          '[]',
          'user_imported',
          identity.notes || 'User-uploaded register CSV profile.',
          ts,
          ts
        );

        const insertPointStmt = db.prepare(
          `INSERT INTO device_profile_points
           (device_model_profile_id, point_code, name, data_type, unit, scale, value_offset,
            scaling_status, review_issues, source_row_number, source_record, notes, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );

        const insertMappingStmt = db.prepare(
          `INSERT INTO protocol_point_mappings
           (device_profile_point_id, read_allowed, write_allowed, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?)`
        );

        const insertModbusStmt = csv.isModbus
          ? db.prepare(
              `INSERT INTO modbus_point_mappings
               (protocol_point_mapping_id, memory_area, wire_address, original_address,
                original_address_format, original_addressing, address_format, address_convention,
                read_function_code, write_function_code, register_count, word_order, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
          : null;

        const insertNativeStmt = !csv.isModbus
          ? db.prepare(
              `INSERT INTO native_point_mappings
               (protocol_point_mapping_id, device_model_profile_id, display_address,
                identity_key, mapping_fields, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)`
            )
          : null;

        const insertDefaultsStmt = db.prepare(
          `INSERT INTO device_profile_point_defaults
           (device_profile_point_id, enabled_default, polling_ms, write_min, write_max,
            confirmation_required, safe_test, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );

        for (const entry of csv.points) {
          const pt = entry.point;
          const ptRes = insertPointStmt.run(
            profileId,
            pt.point_code,
            pt.name,
            pt.data_type,
            pt.unit,
            pt.scale,
            pt.value_offset,
            pt.scaling_status,
            pt.review_issues,
            pt.source_row_number,
            pt.source_record,
            pt.notes,
            ts,
            ts
          );
          const pointId = Number(ptRes.lastInsertRowid);

          const mapRes = insertMappingStmt.run(
            pointId,
            entry.mapping.read_allowed ? 1 : 0,
            entry.mapping.write_allowed ? 1 : 0,
            ts,
            ts
          );
          const mappingId = Number(mapRes.lastInsertRowid);

          if (csv.isModbus && entry.modbus) {
            const mb = entry.modbus;
            insertModbusStmt.run(
              mappingId,
              mb.memory_area,
              mb.wire_address,
              mb.original_address,
              mb.original_address_format,
              mb.original_addressing,
              mb.address_format,
              mb.address_convention,
              mb.read_function_code,
              mb.write_function_code,
              mb.register_count,
              mb.word_order,
              ts,
              ts
            );
          } else if (entry.native) {
            const nm = entry.native;
            insertNativeStmt.run(
              mappingId,
              profileId,
              nm.display_address,
              nm.identity_key,
              JSON.stringify(nm.mapping_fields || {}),
              ts,
              ts
            );
          }

          const df = entry.defaults;
          insertDefaultsStmt.run(
            pointId,
            df.enabled_default ? 1 : 0,
            df.polling_ms,
            df.write_min,
            df.write_max,
            df.confirmation_required ? 1 : 0,
            df.safe_test ? 1 : 0,
            ts,
            ts
          );

          pointCount++;
        }
      }

      db.exec('COMMIT');

      return {
        typeId: Number(typeRow.id),
        brandId: Number(brandRow.id),
        modelId: Number(modelRow.id),
        protocolId: Number(protocolRow.id),
        interfaceId: Number(interfaceRow.id),
        supportId: Number(supportRow.id),
        profileId,
        profileVersion,
        pointCount,
        hardwareWritesEnabled,
      };
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Ignore rollback errors if transaction was not active
      }
      if (err instanceof CatalogDomainError) {
        throw err;
      }
      const msg = String(err?.message || '');
      if (msg.includes('UNIQUE constraint failed')) {
        throw new CatalogConflictError(`Catalog entry conflict: ${msg}`, {
          code: 'CATALOG_UNIQUE_CONFLICT',
        });
      }
      throw err;
    }
  }

  return {
    getReferenceOptions,
    saveDeviceWithOptionalCsv,
  };
}
