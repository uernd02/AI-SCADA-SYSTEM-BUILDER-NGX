// PostgreSQL 16 repository for core_custom_field_defs and core_custom_field_values.
// 100% parameterized SQL ($1, $2, ...) — zero value interpolation.

import { randomUUID } from 'node:crypto';

const runInTx = (db, fn) => (typeof db.withTx === 'function' ? db.withTx(fn) : fn(db));

function mapFieldDefRow(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    entityType: String(row.entity_type),
    fieldKey: String(row.field_key),
    label: String(row.label),
    valueType: String(row.value_type),
    allowedValuesJson: row.allowed_values_json ?? null,
    isRequired: Boolean(row.is_required),
    displayOrder: Number(row.display_order ?? 0),
    isActive: Boolean(row.is_active),
    createdAtMs: Number(row.created_at_ms),
  };
}

function resolveTypedValue(valueType, row) {
  if (valueType === 'number') {
    return row.value_num !== null && row.value_num !== undefined ? Number(row.value_num) : null;
  }
  if (valueType === 'boolean') {
    return row.value_bool !== null && row.value_bool !== undefined ? Boolean(row.value_bool) : null;
  }
  return row.value_text !== null && row.value_text !== undefined ? String(row.value_text) : null;
}

function mapFieldValueRow(row) {
  if (!row) return null;
  const valueType = row.value_type ? String(row.value_type) : null;
  return {
    projectId: String(row.project_id),
    entityType: String(row.entity_type),
    fieldDefId: String(row.field_def_id),
    entityId: String(row.entity_id),
    valueText: row.value_text !== null && row.value_text !== undefined ? String(row.value_text) : null,
    valueNum: row.value_num !== null && row.value_num !== undefined ? Number(row.value_num) : null,
    valueBool: row.value_bool !== null && row.value_bool !== undefined ? Boolean(row.value_bool) : null,
    updatedAtMs: Number(row.updated_at_ms),
    ...(valueType
      ? {
          fieldKey: String(row.field_key),
          label: String(row.label),
          valueType,
          value: resolveTypedValue(valueType, row),
        }
      : {}),
  };
}

/**
 * Create Core Custom Fields repository.
 *
 * @param {{ query: Function, withTx?: Function }} db
 */
export function createCustomFieldRepo(db) {
  if (!db || typeof db.query !== 'function') {
    throw new Error('createCustomFieldRepo requires a pgPool adapter with query().');
  }

  async function createFieldDef(input) {
    if (!input || typeof input !== 'object') {
      throw new Error('createFieldDef requires a field definition payload object.');
    }

    const id = input.id ? String(input.id).trim() : randomUUID();
    const projectId = String(input.projectId ?? input.project_id ?? '').trim();
    const entityType = String(input.entityType ?? input.entity_type ?? '').trim();
    const fieldKey = String(input.fieldKey ?? input.field_key ?? '').trim();
    const label = String(input.label ?? '').trim();
    const valueType = String(input.valueType ?? input.value_type ?? '').trim();
    const rawAllowed =
      input.allowedValuesJson !== undefined ? input.allowedValuesJson : input.allowed_values_json;
    const allowedValuesJson =
      rawAllowed === null || rawAllowed === undefined ? null : JSON.stringify(rawAllowed);
    const isRequired = Boolean(input.isRequired ?? input.is_required ?? false);
    const displayOrder = Number(input.displayOrder ?? input.display_order ?? 0);
    const isActive = input.isActive !== undefined
      ? Boolean(input.isActive)
      : input.is_active !== undefined
        ? Boolean(input.is_active)
        : true;
    const createdAtMs = Number(input.createdAtMs ?? input.created_at_ms ?? Date.now());

    if (!projectId) throw new Error('createFieldDef requires projectId.');
    if (!entityType) throw new Error('createFieldDef requires entityType.');
    if (!fieldKey) throw new Error('createFieldDef requires fieldKey.');
    if (!label) throw new Error('createFieldDef requires label.');
    if (!valueType) throw new Error('createFieldDef requires valueType.');

    const res = await db.query(
      `
      INSERT INTO core_custom_field_defs (
        id, project_id, entity_type, field_key, label, value_type,
        allowed_values_json, is_required, display_order, is_active, created_at_ms
      ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11)
      RETURNING *
      `,
      [
        id,
        projectId,
        entityType,
        fieldKey,
        label,
        valueType,
        allowedValuesJson,
        isRequired,
        displayOrder,
        isActive,
        createdAtMs,
      ],
    );
    return mapFieldDefRow(res.rows[0]);
  }

  async function listFieldDefs(projectId, options = {}) {
    const pid = String(projectId ?? '').trim();
    if (!pid) return [];

    const params = [pid];
    const where = ['project_id = $1'];

    if (options.entityType) {
      params.push(String(options.entityType));
      where.push(`entity_type = $${params.length}`);
    }
    if (!options.includeInactive) {
      where.push('is_active = true');
    }

    const res = await db.query(
      `
      SELECT *
      FROM core_custom_field_defs
      WHERE ${where.join(' AND ')}
      ORDER BY display_order ASC, field_key ASC
      `,
      params,
    );
    return res.rows.map(mapFieldDefRow);
  }

  async function deactivateFieldDef(projectId, fieldDefId) {
    const pid = String(projectId ?? '').trim();
    const fid = String(fieldDefId ?? '').trim();
    if (!pid || !fid) return null;

    const res = await db.query(
      `
      UPDATE core_custom_field_defs
      SET is_active = false
      WHERE project_id = $1 AND id = $2
      RETURNING *
      `,
      [pid, fid],
    );
    return mapFieldDefRow(res.rows[0]);
  }

  async function setFieldValue(input) {
    if (!input || typeof input !== 'object') {
      throw new Error('setFieldValue requires a field value payload object.');
    }

    const projectId = String(input.projectId ?? input.project_id ?? '').trim();
    const entityType = String(input.entityType ?? input.entity_type ?? '').trim();
    const fieldDefId = String(input.fieldDefId ?? input.field_def_id ?? '').trim();
    const entityId = String(input.entityId ?? input.entity_id ?? '').trim();
    const updatedAtMs = Number(input.updatedAtMs ?? input.updated_at_ms ?? Date.now());

    if (!projectId) throw new Error('setFieldValue requires projectId.');
    if (!entityType) throw new Error('setFieldValue requires entityType.');
    if (!fieldDefId) throw new Error('setFieldValue requires fieldDefId.');
    if (!entityId) throw new Error('setFieldValue requires entityId.');

    return runInTx(db, async (tx) => {
      const defRes = await tx.query(
        `
        SELECT *
        FROM core_custom_field_defs
        WHERE project_id = $1 AND id = $2 AND entity_type = $3
        `,
        [projectId, fieldDefId, entityType],
      );
      const fieldDef = defRes.rows[0];
      if (!fieldDef) {
        throw new Error(`Custom field definition not found for entityType=${entityType}: ${fieldDefId}`);
      }
      if (!fieldDef.is_active) {
        throw new Error(`Custom field definition is inactive: ${fieldDefId}`);
      }

      let valueText = null;
      let valueNum = null;
      let valueBool = null;

      const hasExplicitCols =
        input.valueText !== undefined ||
        input.value_text !== undefined ||
        input.valueNum !== undefined ||
        input.value_num !== undefined ||
        input.valueBool !== undefined ||
        input.value_bool !== undefined;

      if (input.value !== undefined) {
        const val = input.value;
        if (val !== null) {
          if (fieldDef.value_type === 'number') {
            const num = Number(val);
            if (!Number.isFinite(num)) {
              throw new Error(`Invalid numeric value for custom field "${fieldDef.field_key}".`);
            }
            valueNum = num;
            valueText = String(num);
          } else if (fieldDef.value_type === 'boolean') {
            const bool = Boolean(val);
            valueBool = bool;
            valueText = bool ? 'true' : 'false';
          } else {
            const str = String(val);
            if (
              fieldDef.value_type === 'enum' &&
              Array.isArray(fieldDef.allowed_values_json) &&
              !fieldDef.allowed_values_json.includes(str)
            ) {
              throw new Error(
                `Value "${str}" is not allowed for enum custom field "${fieldDef.field_key}".`,
              );
            }
            valueText = str;
          }
        }
      } else if (hasExplicitCols) {
        const vt = input.valueText !== undefined ? input.valueText : input.value_text;
        const vn = input.valueNum !== undefined ? input.valueNum : input.value_num;
        const vb = input.valueBool !== undefined ? input.valueBool : input.value_bool;
        valueText = vt === null || vt === undefined ? null : String(vt);
        valueNum = vn === null || vn === undefined ? null : Number(vn);
        valueBool = vb === null || vb === undefined ? null : Boolean(vb);
      }

      const res = await tx.query(
        `
        INSERT INTO core_custom_field_values (
          project_id, entity_type, field_def_id, entity_id,
          value_text, value_num, value_bool, updated_at_ms
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        ON CONFLICT (project_id, entity_type, field_def_id, entity_id)
        DO UPDATE SET
          value_text = EXCLUDED.value_text,
          value_num = EXCLUDED.value_num,
          value_bool = EXCLUDED.value_bool,
          updated_at_ms = EXCLUDED.updated_at_ms
        RETURNING *
        `,
        [projectId, entityType, fieldDefId, entityId, valueText, valueNum, valueBool, updatedAtMs],
      );

      return mapFieldValueRow({
        ...res.rows[0],
        field_key: fieldDef.field_key,
        label: fieldDef.label,
        value_type: fieldDef.value_type,
      });
    });
  }

  async function getValuesForEntity(projectId, entityType, entityId) {
    const pid = String(projectId ?? '').trim();
    const et = String(entityType ?? '').trim();
    const eid = String(entityId ?? '').trim();
    if (!pid || !et || !eid) return [];

    const res = await db.query(
      `
      SELECT
        v.*,
        d.field_key,
        d.label,
        d.value_type
      FROM core_custom_field_values v
      INNER JOIN core_custom_field_defs d ON d.id = v.field_def_id
      WHERE v.project_id = $1
        AND v.entity_type = $2
        AND v.entity_id = $3
      ORDER BY d.display_order ASC, d.field_key ASC
      `,
      [pid, et, eid],
    );
    return res.rows.map(mapFieldValueRow);
  }

  async function filterEntityIdsByValue(projectId, entityType, fieldDefId, filter) {
    const pid = String(projectId ?? '').trim();
    const et = String(entityType ?? '').trim();
    const fid = String(fieldDefId ?? '').trim();
    if (!pid || !et || !fid) return [];

    const params = [pid, et, fid];
    const where = ['project_id = $1', 'entity_type = $2', 'field_def_id = $3'];

    if (typeof filter === 'string') {
      params.push(filter);
      where.push(`value_text = $${params.length}`);
    } else if (typeof filter === 'number') {
      params.push(filter);
      where.push(`value_num = $${params.length}`);
    } else if (typeof filter === 'boolean') {
      params.push(filter);
      where.push(`value_bool = $${params.length}`);
    } else if (filter && typeof filter === 'object') {
      if (filter.value !== undefined) {
        if (typeof filter.value === 'number') {
          params.push(filter.value);
          where.push(`value_num = $${params.length}`);
        } else if (typeof filter.value === 'boolean') {
          params.push(filter.value);
          where.push(`value_bool = $${params.length}`);
        } else if (filter.value === null) {
          where.push('value_text IS NULL AND value_num IS NULL AND value_bool IS NULL');
        } else {
          params.push(String(filter.value));
          where.push(`value_text = $${params.length}`);
        }
      }
      const vt = filter.valueText !== undefined ? filter.valueText : filter.value_text;
      if (vt !== undefined) {
        params.push(String(vt));
        where.push(`value_text = $${params.length}`);
      }
      const vn = filter.valueNum !== undefined ? filter.valueNum : filter.value_num;
      if (vn !== undefined) {
        params.push(Number(vn));
        where.push(`value_num = $${params.length}`);
      }
      if (filter.minNum !== undefined) {
        params.push(Number(filter.minNum));
        where.push(`value_num >= $${params.length}`);
      }
      if (filter.maxNum !== undefined) {
        params.push(Number(filter.maxNum));
        where.push(`value_num <= $${params.length}`);
      }
      const vb = filter.valueBool !== undefined ? filter.valueBool : filter.value_bool;
      if (vb !== undefined) {
        params.push(Boolean(vb));
        where.push(`value_bool = $${params.length}`);
      }
    }

    const res = await db.query(
      `
      SELECT entity_id
      FROM core_custom_field_values
      WHERE ${where.join(' AND ')}
      ORDER BY entity_id ASC
      `,
      params,
    );
    return res.rows.map((r) => String(r.entity_id));
  }

  return {
    createFieldDef,
    listFieldDefs,
    deactivateFieldDef,
    setFieldValue,
    getValuesForEntity,
    filterEntityIdsByValue,
  };
}
