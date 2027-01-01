// PostgreSQL 16 repository for core_tags, core_tag_revisions (SCD Type-2),
// core_tag_protocol_bindings, and core_tag_modbus_bindings.
// 100% parameterized SQL ($1, $2, ...) — zero value interpolation.

const runInTx = (db, fn) => (typeof db.withTx === 'function' ? db.withTx(fn) : fn(db));

function toNullableNumber(val) {
  if (val === null || val === undefined) return null;
  return Number(val);
}

function toNullableString(val) {
  if (val === null || val === undefined) return null;
  return String(val);
}

function mapRevisionRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    tagId: Number(row.tag_id),
    validFromMs: Number(row.valid_from_ms),
    validToMs: toNullableNumber(row.valid_to_ms),
    tagKey: String(row.tag_key),
    unit: toNullableString(row.unit),
    scale: Number(row.scale),
    offsetVal: Number(row.offset_val),
    dataType: String(row.data_type),
    changedByUserId: toNullableString(row.changed_by_user_id),
  };
}

function mapJoinedTagRow(row) {
  if (!row) return null;

  const protocolBinding =
    row.pb_protocol_code !== null && row.pb_protocol_code !== undefined
      ? {
          tagId: Number(row.tag_id),
          protocolCode: String(row.pb_protocol_code),
          addressExpr: String(row.pb_address_expr),
          byteOrder: String(row.pb_byte_order),
          wordSwap: Boolean(row.pb_word_swap),
          driverFieldsJson:
            row.pb_driver_fields_json && typeof row.pb_driver_fields_json === 'object'
              ? row.pb_driver_fields_json
              : {},
        }
      : null;

  const modbusBinding =
    row.mb_memory_area !== null && row.mb_memory_area !== undefined
      ? {
          tagId: Number(row.tag_id),
          memoryArea: String(row.mb_memory_area),
          wireAddress: Number(row.mb_wire_address),
          readFc: toNullableNumber(row.mb_read_fc),
          writeFc: toNullableNumber(row.mb_write_fc),
          bitOffset: toNullableNumber(row.mb_bit_offset),
        }
      : null;

  const activeRevision =
    row.rev_id !== null && row.rev_id !== undefined
      ? {
          id: Number(row.rev_id),
          tagId: Number(row.tag_id),
          validFromMs: Number(row.rev_valid_from_ms),
          validToMs: toNullableNumber(row.rev_valid_to_ms),
          tagKey: String(row.rev_tag_key),
          unit: toNullableString(row.rev_unit),
          scale: Number(row.rev_scale),
          offsetVal: Number(row.rev_offset_val),
          dataType: String(row.rev_data_type),
          changedByUserId: toNullableString(row.rev_changed_by_user_id),
        }
      : null;

  return {
    tagId: Number(row.tag_id),
    projectId: String(row.project_id),
    deviceId: String(row.device_id),
    assetNodeId: toNullableString(row.asset_node_id),
    tagKey: String(row.tag_key),
    displayName: String(row.display_name),
    dataType: String(row.data_type),
    unit: toNullableString(row.unit),
    accessMode: String(row.access_mode),
    scale: Number(row.scale),
    offsetVal: Number(row.offset_val),
    writeMin: toNullableNumber(row.write_min),
    writeMax: toNullableNumber(row.write_max),
    maxStepDelta: toNullableNumber(row.max_step_delta),
    writeConfirmRequired: Boolean(row.write_confirm_required),
    interlockTagId: toNullableNumber(row.interlock_tag_id),
    pollMs: Number(row.poll_ms),
    enabled: Boolean(row.enabled),
    deletedAtMs: toNullableNumber(row.deleted_at_ms),
    protocolBinding,
    modbusBinding,
    activeRevision,
  };
}

const SELECT_TAG_FULL = `
  SELECT
    t.*,
    pb.protocol_code AS pb_protocol_code,
    pb.address_expr AS pb_address_expr,
    pb.byte_order AS pb_byte_order,
    pb.word_swap AS pb_word_swap,
    pb.driver_fields_json AS pb_driver_fields_json,
    mb.memory_area AS mb_memory_area,
    mb.wire_address AS mb_wire_address,
    mb.read_fc AS mb_read_fc,
    mb.write_fc AS mb_write_fc,
    mb.bit_offset AS mb_bit_offset,
    r.id AS rev_id,
    r.valid_from_ms AS rev_valid_from_ms,
    r.valid_to_ms AS rev_valid_to_ms,
    r.tag_key AS rev_tag_key,
    r.unit AS rev_unit,
    r.scale AS rev_scale,
    r.offset_val AS rev_offset_val,
    r.data_type AS rev_data_type,
    r.changed_by_user_id AS rev_changed_by_user_id
  FROM core_tags t
  LEFT JOIN core_tag_protocol_bindings pb ON pb.tag_id = t.tag_id
  LEFT JOIN core_tag_modbus_bindings mb ON mb.tag_id = t.tag_id
  LEFT JOIN core_tag_revisions r ON r.tag_id = t.tag_id AND r.valid_to_ms IS NULL
`;

async function upsertProtocolBinding(tx, tagId, binding) {
  const protocolCode = String(binding.protocolCode ?? binding.protocol_code ?? '').trim();
  const addressExpr = String(binding.addressExpr ?? binding.address_expr ?? '').trim();
  const byteOrder = String(binding.byteOrder ?? binding.byte_order ?? 'big_endian').trim();
  const wordSwap = Boolean(binding.wordSwap ?? binding.word_swap ?? false);
  const rawDriverFields = binding.driverFieldsJson ?? binding.driver_fields_json ?? {};
  const driverFieldsJson = JSON.stringify(
    rawDriverFields && typeof rawDriverFields === 'object' ? rawDriverFields : {},
  );

  if (!protocolCode) throw new Error('Protocol binding requires protocolCode.');
  if (!addressExpr) throw new Error('Protocol binding requires addressExpr.');

  await tx.query(
    `
    INSERT INTO core_tag_protocol_bindings (
      tag_id, protocol_code, address_expr, byte_order, word_swap, driver_fields_json
    ) VALUES ($1, $2, $3, $4, $5, $6::jsonb)
    ON CONFLICT (tag_id) DO UPDATE SET
      protocol_code = EXCLUDED.protocol_code,
      address_expr = EXCLUDED.address_expr,
      byte_order = EXCLUDED.byte_order,
      word_swap = EXCLUDED.word_swap,
      driver_fields_json = EXCLUDED.driver_fields_json
    `,
    [tagId, protocolCode, addressExpr, byteOrder, wordSwap, driverFieldsJson],
  );
}

async function upsertModbusBinding(tx, tagId, modbus) {
  const memoryArea = String(modbus.memoryArea ?? modbus.memory_area ?? '').trim();
  const wireAddress = Number(modbus.wireAddress ?? modbus.wire_address);
  const readFcRaw = modbus.readFc !== undefined ? modbus.readFc : modbus.read_fc;
  const writeFcRaw = modbus.writeFc !== undefined ? modbus.writeFc : modbus.write_fc;
  const bitOffsetRaw = modbus.bitOffset !== undefined ? modbus.bitOffset : modbus.bit_offset;

  const readFc = readFcRaw === null || readFcRaw === undefined ? null : Number(readFcRaw);
  const writeFc = writeFcRaw === null || writeFcRaw === undefined ? null : Number(writeFcRaw);
  const bitOffset = bitOffsetRaw === null || bitOffsetRaw === undefined ? null : Number(bitOffsetRaw);

  await tx.query(
    `
    INSERT INTO core_tag_modbus_bindings (
      tag_id, memory_area, wire_address, read_fc, write_fc, bit_offset
    ) VALUES ($1, $2, $3, $4, $5, $6)
    ON CONFLICT (tag_id) DO UPDATE SET
      memory_area = EXCLUDED.memory_area,
      wire_address = EXCLUDED.wire_address,
      read_fc = EXCLUDED.read_fc,
      write_fc = EXCLUDED.write_fc,
      bit_offset = EXCLUDED.bit_offset
    `,
    [tagId, memoryArea, wireAddress, readFc, writeFc, bitOffset],
  );
}

/**
 * Create Core Tag, SCD Type-2 Tag Revisions, and Protocol/Modbus Binding repository.
 *
 * @param {{ query: Function, withTx?: Function }} db
 */
export function createTagRepo(db) {
  if (!db || typeof db.query !== 'function') {
    throw new Error('createTagRepo requires a pgPool adapter with query().');
  }

  async function fetchTag(runner, projectId, tagId) {
    if (projectId) {
      const res = await runner.query(
        `${SELECT_TAG_FULL} WHERE t.project_id = $1 AND t.tag_id = $2`,
        [String(projectId), Number(tagId)],
      );
      return mapJoinedTagRow(res.rows[0]);
    }
    const res = await runner.query(
      `${SELECT_TAG_FULL} WHERE t.tag_id = $1`,
      [Number(tagId)],
    );
    return mapJoinedTagRow(res.rows[0]);
  }

  async function createTagWithBinding(input) {
    if (!input || typeof input !== 'object') {
      throw new Error('createTagWithBinding requires a tag payload object.');
    }

    const projectId = String(input.projectId ?? input.project_id ?? '').trim();
    const deviceId = String(input.deviceId ?? input.device_id ?? '').trim();
    const rawAssetNodeId = input.assetNodeId !== undefined ? input.assetNodeId : input.asset_node_id;
    const assetNodeId = rawAssetNodeId ? String(rawAssetNodeId).trim() : null;
    const tagKey = String(input.tagKey ?? input.tag_key ?? '').trim();
    const displayName = String(input.displayName ?? input.display_name ?? '').trim();
    const dataType = String(input.dataType ?? input.data_type ?? '').trim();
    const unitRaw = input.unit;
    const unit = unitRaw === null || unitRaw === undefined ? null : String(unitRaw);
    const accessMode = String(input.accessMode ?? input.access_mode ?? 'read').trim();
    const scale = Number(input.scale ?? 1.0);
    const offsetVal = Number(input.offsetVal ?? input.offset_val ?? 0.0);
    const writeMin = toNullableNumber(input.writeMin !== undefined ? input.writeMin : input.write_min);
    const writeMax = toNullableNumber(input.writeMax !== undefined ? input.writeMax : input.write_max);
    const maxStepDelta = toNullableNumber(
      input.maxStepDelta !== undefined ? input.maxStepDelta : input.max_step_delta,
    );
    const writeConfirmRequired = Boolean(
      input.writeConfirmRequired ?? input.write_confirm_required ?? false,
    );
    const interlockTagId = toNullableNumber(
      input.interlockTagId !== undefined ? input.interlockTagId : input.interlock_tag_id,
    );
    const pollMs = Number(input.pollMs ?? input.poll_ms ?? 1000);
    const enabled = input.enabled !== undefined ? Boolean(input.enabled) : true;
    const validFromMs = Number(
      input.validFromMs ?? input.valid_from_ms ?? input.createdAtMs ?? input.created_at_ms ?? Date.now(),
    );
    const changedByUserId = toNullableString(
      input.changedByUserId !== undefined ? input.changedByUserId : input.changed_by_user_id,
    );

    const protocolBinding = input.protocolBinding ?? input.protocol_binding ?? input.binding ?? null;
    const modbusBinding =
      input.modbusBinding ??
      input.modbus_binding ??
      protocolBinding?.modbus ??
      protocolBinding?.modbusBinding ??
      null;

    if (!projectId) throw new Error('createTagWithBinding requires projectId.');
    if (!deviceId) throw new Error('createTagWithBinding requires deviceId.');
    if (!tagKey) throw new Error('createTagWithBinding requires tagKey.');
    if (!displayName) throw new Error('createTagWithBinding requires displayName.');
    if (!dataType) throw new Error('createTagWithBinding requires dataType.');
    if (!protocolBinding) throw new Error('createTagWithBinding requires protocolBinding.');

    return runInTx(db, async (tx) => {
      const tagRes = await tx.query(
        `
        INSERT INTO core_tags (
          project_id, device_id, asset_node_id, tag_key, display_name,
          data_type, unit, access_mode, scale, offset_val,
          write_min, write_max, max_step_delta, write_confirm_required,
          interlock_tag_id, poll_ms, enabled
        ) VALUES (
          $1, $2, $3, $4, $5,
          $6, $7, $8, $9, $10,
          $11, $12, $13, $14,
          $15, $16, $17
        )
        RETURNING tag_id
        `,
        [
          projectId,
          deviceId,
          assetNodeId,
          tagKey,
          displayName,
          dataType,
          unit,
          accessMode,
          scale,
          offsetVal,
          writeMin,
          writeMax,
          maxStepDelta,
          writeConfirmRequired,
          interlockTagId,
          pollMs,
          enabled,
        ],
      );

      const tagId = Number(tagRes.rows[0].tag_id);

      // Open initial active SCD Type-2 revision row
      await tx.query(
        `
        INSERT INTO core_tag_revisions (
          tag_id, valid_from_ms, valid_to_ms, tag_key, unit,
          scale, offset_val, data_type, changed_by_user_id
        ) VALUES ($1, $2, NULL, $3, $4, $5, $6, $7, $8)
        `,
        [tagId, validFromMs, tagKey, unit, scale, offsetVal, dataType, changedByUserId],
      );

      // Insert protocol binding (required parent for optional modbus binding)
      await upsertProtocolBinding(tx, tagId, protocolBinding);

      if (modbusBinding) {
        await upsertModbusBinding(tx, tagId, modbusBinding);
      }

      return fetchTag(tx, projectId, tagId);
    });
  }

  async function updateTagWithRevision(projectIdOrTagId, tagIdOrPatch, maybePatch) {
    let projectId;
    let tagId;
    let patch;

    if (typeof tagIdOrPatch === 'object' && tagIdOrPatch !== null && maybePatch === undefined) {
      tagId = Number(projectIdOrTagId);
      patch = tagIdOrPatch;
      projectId = patch.projectId ?? patch.project_id ?? null;
    } else {
      projectId = projectIdOrTagId ? String(projectIdOrTagId).trim() : null;
      tagId = Number(tagIdOrPatch);
      patch = maybePatch || {};
    }

    if (!Number.isFinite(tagId)) {
      throw new Error('updateTagWithRevision requires a valid numeric tagId.');
    }

    return runInTx(db, async (tx) => {
      const existingRes = projectId
        ? await tx.query(
            `SELECT * FROM core_tags WHERE project_id = $1 AND tag_id = $2 AND deleted_at_ms IS NULL FOR UPDATE`,
            [projectId, tagId],
          )
        : await tx.query(
            `SELECT * FROM core_tags WHERE tag_id = $1 AND deleted_at_ms IS NULL FOR UPDATE`,
            [tagId],
          );

      const existing = existingRes.rows[0];
      if (!existing) return null;

      const resolvedProjectId = String(existing.project_id);

      const rawDeviceId = patch.deviceId !== undefined ? patch.deviceId : patch.device_id;
      const deviceId = rawDeviceId !== undefined ? String(rawDeviceId).trim() : String(existing.device_id);

      const rawAssetNodeId = patch.assetNodeId !== undefined ? patch.assetNodeId : patch.asset_node_id;
      const assetNodeId =
        rawAssetNodeId !== undefined ? (rawAssetNodeId ? String(rawAssetNodeId) : null) : existing.asset_node_id;

      const rawTagKey = patch.tagKey !== undefined ? patch.tagKey : patch.tag_key;
      const tagKey = rawTagKey !== undefined ? String(rawTagKey).trim() : String(existing.tag_key);

      const rawDisplayName = patch.displayName !== undefined ? patch.displayName : patch.display_name;
      const displayName =
        rawDisplayName !== undefined ? String(rawDisplayName).trim() : String(existing.display_name);

      const rawDataType = patch.dataType !== undefined ? patch.dataType : patch.data_type;
      const dataType = rawDataType !== undefined ? String(rawDataType).trim() : String(existing.data_type);

      const unit =
        patch.unit !== undefined
          ? (patch.unit === null ? null : String(patch.unit))
          : toNullableString(existing.unit);

      const rawAccessMode = patch.accessMode !== undefined ? patch.accessMode : patch.access_mode;
      const accessMode =
        rawAccessMode !== undefined ? String(rawAccessMode).trim() : String(existing.access_mode);

      const scale = patch.scale !== undefined ? Number(patch.scale) : Number(existing.scale);

      const rawOffsetVal = patch.offsetVal !== undefined ? patch.offsetVal : patch.offset_val;
      const offsetVal = rawOffsetVal !== undefined ? Number(rawOffsetVal) : Number(existing.offset_val);

      const rawWriteMin = patch.writeMin !== undefined ? patch.writeMin : patch.write_min;
      const writeMin = rawWriteMin !== undefined ? toNullableNumber(rawWriteMin) : toNullableNumber(existing.write_min);

      const rawWriteMax = patch.writeMax !== undefined ? patch.writeMax : patch.write_max;
      const writeMax = rawWriteMax !== undefined ? toNullableNumber(rawWriteMax) : toNullableNumber(existing.write_max);

      const rawMaxStep = patch.maxStepDelta !== undefined ? patch.maxStepDelta : patch.max_step_delta;
      const maxStepDelta =
        rawMaxStep !== undefined ? toNullableNumber(rawMaxStep) : toNullableNumber(existing.max_step_delta);

      const rawConfirm =
        patch.writeConfirmRequired !== undefined ? patch.writeConfirmRequired : patch.write_confirm_required;
      const writeConfirmRequired =
        rawConfirm !== undefined ? Boolean(rawConfirm) : Boolean(existing.write_confirm_required);

      const rawInterlock = patch.interlockTagId !== undefined ? patch.interlockTagId : patch.interlock_tag_id;
      const interlockTagId =
        rawInterlock !== undefined ? toNullableNumber(rawInterlock) : toNullableNumber(existing.interlock_tag_id);

      const rawPollMs = patch.pollMs !== undefined ? patch.pollMs : patch.poll_ms;
      const pollMs = rawPollMs !== undefined ? Number(rawPollMs) : Number(existing.poll_ms);

      const enabled = patch.enabled !== undefined ? Boolean(patch.enabled) : Boolean(existing.enabled);

      const revisionChanged =
        tagKey !== String(existing.tag_key) ||
        unit !== toNullableString(existing.unit) ||
        scale !== Number(existing.scale) ||
        offsetVal !== Number(existing.offset_val) ||
        dataType !== String(existing.data_type);

      await tx.query(
        `
        UPDATE core_tags
        SET device_id = $1,
            asset_node_id = $2,
            tag_key = $3,
            display_name = $4,
            data_type = $5,
            unit = $6,
            access_mode = $7,
            scale = $8,
            offset_val = $9,
            write_min = $10,
            write_max = $11,
            max_step_delta = $12,
            write_confirm_required = $13,
            interlock_tag_id = $14,
            poll_ms = $15,
            enabled = $16
        WHERE project_id = $17 AND tag_id = $18
        `,
        [
          deviceId,
          assetNodeId,
          tagKey,
          displayName,
          dataType,
          unit,
          accessMode,
          scale,
          offsetVal,
          writeMin,
          writeMax,
          maxStepDelta,
          writeConfirmRequired,
          interlockTagId,
          pollMs,
          enabled,
          resolvedProjectId,
          tagId,
        ],
      );

      if (revisionChanged) {
        const nowMs = Number(
          patch.changedAtMs ?? patch.changed_at_ms ?? patch.updatedAtMs ?? patch.updated_at_ms ?? Date.now(),
        );
        const changedByUserId = toNullableString(
          patch.changedByUserId !== undefined ? patch.changedByUserId : patch.changed_by_user_id,
        );

        // Close active revision BEFORE inserting the new active revision
        // (required by partial unique index uq_core_tag_revisions_active)
        await tx.query(
          `
          UPDATE core_tag_revisions
          SET valid_to_ms = $2
          WHERE tag_id = $1 AND valid_to_ms IS NULL
          `,
          [tagId, nowMs],
        );

        await tx.query(
          `
          INSERT INTO core_tag_revisions (
            tag_id, valid_from_ms, valid_to_ms, tag_key, unit,
            scale, offset_val, data_type, changed_by_user_id
          ) VALUES ($1, $2, NULL, $3, $4, $5, $6, $7, $8)
          `,
          [tagId, nowMs, tagKey, unit, scale, offsetVal, dataType, changedByUserId],
        );
      }

      const protocolBinding = patch.protocolBinding ?? patch.protocol_binding ?? patch.binding;
      if (protocolBinding) {
        await upsertProtocolBinding(tx, tagId, protocolBinding);
      }

      const hasExplicitModbus =
        patch.modbusBinding !== undefined ||
        patch.modbus_binding !== undefined ||
        (protocolBinding && (protocolBinding.modbus !== undefined || protocolBinding.modbusBinding !== undefined));

      if (hasExplicitModbus) {
        const modbusBinding =
          patch.modbusBinding !== undefined
            ? patch.modbusBinding
            : patch.modbus_binding !== undefined
              ? patch.modbus_binding
              : (protocolBinding?.modbus ?? protocolBinding?.modbusBinding);

        if (modbusBinding === null) {
          await tx.query(`DELETE FROM core_tag_modbus_bindings WHERE tag_id = $1`, [tagId]);
        } else if (modbusBinding) {
          await upsertModbusBinding(tx, tagId, modbusBinding);
        }
      }

      const updated = await fetchTag(tx, resolvedProjectId, tagId);
      return updated ? { ...updated, revisionCreated: revisionChanged } : null;
    });
  }

  async function getTagRevisionAt(tagId, tsMs) {
    const id = Number(tagId);
    const ts = Number(tsMs);
    if (!Number.isFinite(id) || !Number.isFinite(ts)) return null;

    const res = await db.query(
      `
      SELECT *
      FROM core_tag_revisions
      WHERE tag_id = $1
        AND valid_from_ms <= $2
        AND (valid_to_ms IS NULL OR $2 < valid_to_ms)
      ORDER BY valid_from_ms DESC, id DESC
      LIMIT 1
      `,
      [id, ts],
    );
    return mapRevisionRow(res.rows[0]);
  }

  async function getTagById(projectIdOrTagId, maybeTagId) {
    if (maybeTagId === undefined) {
      if (projectIdOrTagId === null || projectIdOrTagId === undefined) return null;
      return fetchTag(db, null, projectIdOrTagId);
    }
    if (!projectIdOrTagId || maybeTagId === null || maybeTagId === undefined) return null;
    return fetchTag(db, projectIdOrTagId, maybeTagId);
  }

  async function listTags(projectId, options = {}) {
    const pid = String(projectId ?? '').trim();
    if (!pid) return [];

    const params = [pid];
    const where = ['t.project_id = $1'];

    if (!options.includeDeleted) {
      where.push('t.deleted_at_ms IS NULL');
    }
    if (options.deviceId) {
      params.push(String(options.deviceId));
      where.push(`t.device_id = $${params.length}`);
    }
    if (options.assetNodeId !== undefined) {
      if (options.assetNodeId === null) {
        where.push('t.asset_node_id IS NULL');
      } else {
        params.push(String(options.assetNodeId));
        where.push(`t.asset_node_id = $${params.length}`);
      }
    }
    if (options.enabled !== undefined) {
      params.push(Boolean(options.enabled));
      where.push(`t.enabled = $${params.length}`);
    }
    if (options.accessMode) {
      params.push(String(options.accessMode));
      where.push(`t.access_mode = $${params.length}`);
    }
    if (options.search) {
      params.push(`%${String(options.search).trim()}%`);
      const idx = params.length;
      where.push(`(t.tag_key ILIKE $${idx} OR t.display_name ILIKE $${idx})`);
    }

    const res = await db.query(
      `
      ${SELECT_TAG_FULL}
      WHERE ${where.join(' AND ')}
      ORDER BY t.tag_key ASC, t.tag_id ASC
      `,
      params,
    );
    return res.rows.map(mapJoinedTagRow);
  }

  async function softDeleteTag(projectId, tagId, deletedAtMs = Date.now()) {
    const pid = String(projectId ?? '').trim();
    const tid = Number(tagId);
    if (!pid || !Number.isFinite(tid)) return null;

    const res = await db.query(
      `
      UPDATE core_tags
      SET deleted_at_ms = $3
      WHERE project_id = $1 AND tag_id = $2 AND deleted_at_ms IS NULL
      RETURNING tag_id
      `,
      [pid, tid, Number(deletedAtMs)],
    );
    if (res.rows.length === 0) return null;
    return fetchTag(db, pid, tid);
  }

  return {
    createTagWithBinding,
    updateTagWithRevision,
    getTagRevisionAt,
    getTagById,
    listTags,
    softDeleteTag,
  };
}
