// PostgreSQL 16 + TimescaleDB repository for mod_historian:
// hist_storage_policies, hist_policy_assignments, hist_samples, hist_window_samples,
// hist_quality_gaps, hist_rollups_1m, hist_rollups_1h, hist_rollups_1d.
// 100% parameterized SQL ($1, $2, ...) — zero value interpolation.

import { randomUUID } from 'node:crypto';
import {
  INTERVAL_MS_MAX,
  INTERVAL_MS_MIN,
  POLICY_TARGET_TYPES,
  SAMPLE_STRATEGIES,
  STORAGE_MODES,
} from '../../domain/constants.mjs';

const STORAGE_MODE_SET = new Set(STORAGE_MODES);
const SAMPLE_STRATEGY_SET = new Set(SAMPLE_STRATEGIES);
const POLICY_TARGET_TYPE_SET = new Set(POLICY_TARGET_TYPES);

const ROLLUP_TABLE_ALLOWLIST = Object.freeze({
  '1m': 'hist_rollups_1m',
  '1h': 'hist_rollups_1h',
  '1d': 'hist_rollups_1d',
});

const SIX_HOURS_MS = 6 * 60 * 60 * 1000;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const SIXTY_DAYS_MS = 60 * 24 * 60 * 60 * 1000;
const DEFAULT_SAMPLE_LIMIT = 50000;
const DEFAULT_AUTO_MAX_POINTS = 1500;

function toNullableNumber(val) {
  if (val === null || val === undefined) return null;
  return Number(val);
}

function toNullableString(val) {
  if (val === null || val === undefined) return null;
  return String(val);
}

function assertFiniteMs(value, field) {
  const num = Number(value);
  if (!Number.isFinite(num)) {
    throw new RangeError(`${field} must be a finite epoch millisecond number.`);
  }
  return Math.trunc(num);
}

function assertIntervalMs(value, field = 'intervalMs') {
  const num = Number(value);
  if (!Number.isInteger(num) || num < INTERVAL_MS_MIN || num > INTERVAL_MS_MAX) {
    throw new RangeError(
      `${field} must be an integer between ${INTERVAL_MS_MIN} and ${INTERVAL_MS_MAX}.`,
    );
  }
  return num;
}

function normalizeTagIds(tagIds) {
  if (!Array.isArray(tagIds)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of tagIds) {
    const id = Number(raw);
    if (Number.isInteger(id) && id > 0 && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

function mapPolicyRow(row) {
  if (!row) return null;
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    policyName: String(row.policy_name),
    storageMode: String(row.storage_mode),
    intervalMs: Number(row.interval_ms),
    covDeadband: Number(row.cov_deadband),
    sampleStrategy: String(row.sample_strategy),
    retentionDays: Number(row.retention_days),
    rollup1mEnabled: Boolean(row.rollup_1m_enabled),
    rollup1hEnabled: Boolean(row.rollup_1h_enabled),
    rollup1dEnabled: Boolean(row.rollup_1d_enabled),
    isActive: Boolean(row.is_active),
    updatedAtMs: Number(row.updated_at_ms),
  };
}

function mapAssignmentRow(row) {
  if (!row) return null;
  return {
    targetType: String(row.target_type),
    targetId: String(row.target_id),
    policyId: String(row.policy_id),
    assignedAtMs: Number(row.assigned_at_ms),
    ...(row.project_id !== undefined ? { projectId: String(row.project_id) } : {}),
    ...(row.policy_name !== undefined ? { policyName: String(row.policy_name) } : {}),
  };
}

function mapSampleRow(row) {
  if (!row) return null;
  return {
    tagId: Number(row.tag_id),
    sourceTsMs: Number(row.source_ts_ms),
    ingestedTsMs: Number(row.ingested_ts_ms),
    valueNum: toNullableNumber(row.value_num),
    valueText: toNullableString(row.value_text),
    statusCode: Number(row.status_code ?? 0),
    sourceCode: Number(row.source_code ?? 1),
  };
}

function mapWindowSampleRow(row) {
  if (!row) return null;
  return {
    tagId: Number(row.tag_id),
    windowStartMs: Number(row.window_start_ms),
    windowEndMs: Number(row.window_end_ms),
    policyId: toNullableString(row.policy_id),
    sampleCount: Number(row.sample_count),
    minVal: toNullableNumber(row.min_val),
    maxVal: toNullableNumber(row.max_val),
    avgVal: toNullableNumber(row.avg_val),
    lastVal: toNullableNumber(row.last_val),
    badCount: Number(row.bad_count ?? 0),
  };
}

function mapRollupRow(row) {
  if (!row) return null;
  return {
    tagId: Number(row.tag_id),
    bucketMs: Number(row.bucket_ms),
    sampleCount: Number(row.sample_count),
    minVal: toNullableNumber(row.min_val),
    maxVal: toNullableNumber(row.max_val),
    avgVal: toNullableNumber(row.avg_val),
    lastVal: toNullableNumber(row.last_val),
    badCount: Number(row.bad_count ?? 0),
  };
}

function mapQualityGapRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    projectId: String(row.project_id),
    deviceId: toNullableString(row.device_id),
    gapStartMs: Number(row.gap_start_ms),
    gapEndMs: toNullableNumber(row.gap_end_ms),
    reasonCode: String(row.reason_code),
  };
}

/**
 * Uniformly downsamples rows per tag when a tag exceeds `maxPoints`, preserving
 * the first and last point of each tag's series and maintaining time order.
 */
function downsamplePerTag(rows, maxPoints) {
  if (!Array.isArray(rows) || rows.length <= maxPoints) {
    return rows;
  }

  const byTag = new Map();
  for (const row of rows) {
    let list = byTag.get(row.tagId);
    if (!list) {
      list = [];
      byTag.set(row.tagId, list);
    }
    list.push(row);
  }

  let needsDownsample = false;
  for (const list of byTag.values()) {
    if (list.length > maxPoints) {
      needsDownsample = true;
      break;
    }
  }
  if (!needsDownsample) {
    return rows;
  }

  const reduced = [];
  for (const list of byTag.values()) {
    if (list.length <= maxPoints) {
      for (const item of list) reduced.push(item);
      continue;
    }
    if (maxPoints <= 1) {
      reduced.push(list[list.length - 1]);
      continue;
    }
    const step = (list.length - 1) / (maxPoints - 1);
    for (let i = 0; i < maxPoints; i += 1) {
      const idx = i === maxPoints - 1 ? list.length - 1 : Math.round(i * step);
      reduced.push(list[idx]);
    }
  }

  reduced.sort((a, b) => {
    const tsA = a.sourceTsMs ?? a.bucketMs ?? 0;
    const tsB = b.sourceTsMs ?? b.bucketMs ?? 0;
    if (tsA !== tsB) return tsA - tsB;
    return a.tagId - b.tagId;
  });

  return reduced;
}

/**
 * Create Historian repository (`mod_historian`).
 *
 * @param {{ query: Function, withTx?: Function }} db
 */
export function createHistorianRepo(db) {
  if (!db || typeof db.query !== 'function') {
    throw new Error('createHistorianRepo requires a pgPool adapter with query().');
  }

  /**
   * Create a historian storage policy.
   */
  async function createPolicy(input) {
    if (!input || typeof input !== 'object') {
      throw new Error('createPolicy requires a policy payload object.');
    }

    const id = input.id ? String(input.id).trim() : randomUUID();
    const projectId = String(input.projectId ?? input.project_id ?? '').trim();
    const policyName = String(
      input.policyName ?? input.policy_name ?? input.name ?? '',
    ).trim();
    const storageMode = String(input.storageMode ?? input.storage_mode ?? 'periodic').trim();
    const rawInterval = input.intervalMs !== undefined ? input.intervalMs : input.interval_ms;
    const intervalMs = assertIntervalMs(rawInterval ?? 1000, 'intervalMs');
    const rawDeadband = input.covDeadband !== undefined ? input.covDeadband : input.cov_deadband;
    const covDeadband = rawDeadband === undefined || rawDeadband === null ? 0 : Number(rawDeadband);
    const sampleStrategy = String(
      input.sampleStrategy ?? input.sample_strategy ?? 'instant_snapshot',
    ).trim();
    const rawRetention =
      input.retentionDays !== undefined ? input.retentionDays : input.retention_days;
    const retentionDays =
      rawRetention === undefined || rawRetention === null ? 90 : Number(rawRetention);
    const rollup1mEnabled =
      input.rollup1mEnabled !== undefined
        ? Boolean(input.rollup1mEnabled)
        : input.rollup_1m_enabled !== undefined
          ? Boolean(input.rollup_1m_enabled)
          : true;
    const rollup1hEnabled =
      input.rollup1hEnabled !== undefined
        ? Boolean(input.rollup1hEnabled)
        : input.rollup_1h_enabled !== undefined
          ? Boolean(input.rollup_1h_enabled)
          : true;
    const rollup1dEnabled =
      input.rollup1dEnabled !== undefined
        ? Boolean(input.rollup1dEnabled)
        : input.rollup_1d_enabled !== undefined
          ? Boolean(input.rollup_1d_enabled)
          : true;
    const isActive =
      input.isActive !== undefined
        ? Boolean(input.isActive)
        : input.is_active !== undefined
          ? Boolean(input.is_active)
          : true;
    const updatedAtMs = assertFiniteMs(
      input.updatedAtMs ?? input.updated_at_ms ?? Date.now(),
      'updatedAtMs',
    );

    if (!projectId) throw new Error('createPolicy requires projectId.');
    if (!policyName) throw new Error('createPolicy requires policyName.');
    if (!STORAGE_MODE_SET.has(storageMode)) {
      throw new RangeError(`Invalid storageMode: must be one of ${STORAGE_MODES.join(', ')}.`);
    }
    if (!Number.isFinite(covDeadband) || covDeadband < 0) {
      throw new RangeError('covDeadband must be a finite number >= 0.');
    }
    if (!SAMPLE_STRATEGY_SET.has(sampleStrategy)) {
      throw new RangeError(
        `Invalid sampleStrategy: must be one of ${SAMPLE_STRATEGIES.join(', ')}.`,
      );
    }
    if (!Number.isInteger(retentionDays) || retentionDays < 1) {
      throw new RangeError('retentionDays must be an integer >= 1.');
    }

    const res = await db.query(
      `
      INSERT INTO hist_storage_policies (
        id, project_id, policy_name, storage_mode, interval_ms, cov_deadband,
        sample_strategy, retention_days, rollup_1m_enabled, rollup_1h_enabled,
        rollup_1d_enabled, is_active, updated_at_ms
      ) VALUES (
        $1, $2, $3, $4, $5, $6,
        $7, $8, $9, $10,
        $11, $12, $13
      )
      RETURNING *
      `,
      [
        id,
        projectId,
        policyName,
        storageMode,
        intervalMs,
        covDeadband,
        sampleStrategy,
        retentionDays,
        rollup1mEnabled,
        rollup1hEnabled,
        rollup1dEnabled,
        isActive,
        updatedAtMs,
      ],
    );

    return mapPolicyRow(res.rows[0]);
  }

  /**
   * Update a historian storage policy.
   * Supports `updatePolicy(policyId, patch)` or `updatePolicy(projectId, policyId, patch)`.
   */
  async function updatePolicy(policyIdOrProjectId, patchOrPolicyId, maybePatch) {
    let projectId = null;
    let policyId;
    let patch;

    if (
      patchOrPolicyId &&
      typeof patchOrPolicyId === 'object' &&
      maybePatch === undefined
    ) {
      policyId = String(policyIdOrProjectId ?? '').trim();
      patch = patchOrPolicyId;
      projectId = toNullableString(patch.projectId ?? patch.project_id)?.trim() || null;
    } else {
      projectId = String(policyIdOrProjectId ?? '').trim() || null;
      policyId = String(patchOrPolicyId ?? '').trim();
      patch = maybePatch || {};
    }

    if (!policyId) {
      throw new Error('updatePolicy requires policyId.');
    }
    if (!patch || typeof patch !== 'object') {
      throw new Error('updatePolicy requires a patch object.');
    }

    const setClauses = [];
    const params = [];

    const addField = (columnName, value) => {
      params.push(value);
      setClauses.push(`${columnName} = $${params.length}`);
    };

    const rawPolicyName =
      patch.policyName !== undefined
        ? patch.policyName
        : patch.policy_name !== undefined
          ? patch.policy_name
          : patch.name;
    if (rawPolicyName !== undefined) {
      const policyName = String(rawPolicyName).trim();
      if (!policyName) throw new Error('policyName must be a non-empty string.');
      addField('policy_name', policyName);
    }

    const rawStorageMode =
      patch.storageMode !== undefined ? patch.storageMode : patch.storage_mode;
    if (rawStorageMode !== undefined) {
      const storageMode = String(rawStorageMode).trim();
      if (!STORAGE_MODE_SET.has(storageMode)) {
        throw new RangeError(`Invalid storageMode: must be one of ${STORAGE_MODES.join(', ')}.`);
      }
      addField('storage_mode', storageMode);
    }

    const rawInterval = patch.intervalMs !== undefined ? patch.intervalMs : patch.interval_ms;
    if (rawInterval !== undefined) {
      addField('interval_ms', assertIntervalMs(rawInterval, 'intervalMs'));
    }

    const rawDeadband = patch.covDeadband !== undefined ? patch.covDeadband : patch.cov_deadband;
    if (rawDeadband !== undefined) {
      const covDeadband = Number(rawDeadband);
      if (!Number.isFinite(covDeadband) || covDeadband < 0) {
        throw new RangeError('covDeadband must be a finite number >= 0.');
      }
      addField('cov_deadband', covDeadband);
    }

    const rawStrategy =
      patch.sampleStrategy !== undefined ? patch.sampleStrategy : patch.sample_strategy;
    if (rawStrategy !== undefined) {
      const sampleStrategy = String(rawStrategy).trim();
      if (!SAMPLE_STRATEGY_SET.has(sampleStrategy)) {
        throw new RangeError(
          `Invalid sampleStrategy: must be one of ${SAMPLE_STRATEGIES.join(', ')}.`,
        );
      }
      addField('sample_strategy', sampleStrategy);
    }

    const rawRetention =
      patch.retentionDays !== undefined ? patch.retentionDays : patch.retention_days;
    if (rawRetention !== undefined) {
      const retentionDays = Number(rawRetention);
      if (!Number.isInteger(retentionDays) || retentionDays < 1) {
        throw new RangeError('retentionDays must be an integer >= 1.');
      }
      addField('retention_days', retentionDays);
    }

    const raw1m =
      patch.rollup1mEnabled !== undefined ? patch.rollup1mEnabled : patch.rollup_1m_enabled;
    if (raw1m !== undefined) addField('rollup_1m_enabled', Boolean(raw1m));

    const raw1h =
      patch.rollup1hEnabled !== undefined ? patch.rollup1hEnabled : patch.rollup_1h_enabled;
    if (raw1h !== undefined) addField('rollup_1h_enabled', Boolean(raw1h));

    const raw1d =
      patch.rollup1dEnabled !== undefined ? patch.rollup1dEnabled : patch.rollup_1d_enabled;
    if (raw1d !== undefined) addField('rollup_1d_enabled', Boolean(raw1d));

    const rawIsActive = patch.isActive !== undefined ? patch.isActive : patch.is_active;
    if (rawIsActive !== undefined) addField('is_active', Boolean(rawIsActive));

    const updatedAtMs = assertFiniteMs(
      patch.updatedAtMs ?? patch.updated_at_ms ?? Date.now(),
      'updatedAtMs',
    );
    addField('updated_at_ms', updatedAtMs);

    params.push(policyId);
    const where = [`id = $${params.length}`];

    if (projectId) {
      params.push(projectId);
      where.push(`project_id = $${params.length}`);
    }

    const res = await db.query(
      `
      UPDATE hist_storage_policies
      SET ${setClauses.join(', ')}
      WHERE ${where.join(' AND ')}
      RETURNING *
      `,
      params,
    );

    return mapPolicyRow(res.rows[0]);
  }

  /**
   * List historian storage policies for a project.
   */
  async function listPolicies(projectId, options = {}) {
    const pid = String(projectId ?? '').trim();
    if (!pid) return [];

    const params = [pid];
    const where = ['project_id = $1'];

    if (options.isActive !== undefined) {
      params.push(Boolean(options.isActive));
      where.push(`is_active = $${params.length}`);
    } else if (options.activeOnly) {
      where.push('is_active = true');
    }

    const res = await db.query(
      `
      SELECT *
      FROM hist_storage_policies
      WHERE ${where.join(' AND ')}
      ORDER BY policy_name ASC, id ASC
      `,
      params,
    );

    return res.rows.map(mapPolicyRow);
  }

  /**
   * Assign a storage policy to a target (`project`, `asset_node`, `device`, or `tag`).
   * Upserts on `(target_type, target_id)`.
   */
  async function assignPolicy(input) {
    if (!input || typeof input !== 'object') {
      throw new Error('assignPolicy requires an assignment payload object.');
    }

    const targetType = String(input.targetType ?? input.target_type ?? '').trim();
    const rawTargetId = input.targetId !== undefined ? input.targetId : input.target_id;
    const targetId =
      rawTargetId === null || rawTargetId === undefined ? '' : String(rawTargetId).trim();
    const policyId = String(input.policyId ?? input.policy_id ?? '').trim();
    const assignedAtMs = assertFiniteMs(
      input.assignedAtMs ?? input.assigned_at_ms ?? Date.now(),
      'assignedAtMs',
    );

    if (!POLICY_TARGET_TYPE_SET.has(targetType)) {
      throw new RangeError(
        `Invalid targetType: must be one of ${POLICY_TARGET_TYPES.join(', ')}.`,
      );
    }
    if (!targetId) throw new Error('assignPolicy requires targetId.');
    if (!policyId) throw new Error('assignPolicy requires policyId.');

    const res = await db.query(
      `
      INSERT INTO hist_policy_assignments (
        target_type, target_id, policy_id, assigned_at_ms
      ) VALUES ($1, $2, $3, $4)
      ON CONFLICT (target_type, target_id) DO UPDATE SET
        policy_id = EXCLUDED.policy_id,
        assigned_at_ms = EXCLUDED.assigned_at_ms
      RETURNING *
      `,
      [targetType, targetId, policyId, assignedAtMs],
    );

    return mapAssignmentRow(res.rows[0]);
  }

  /**
   * Remove a policy assignment by `(targetType, targetId)`.
   */
  async function unassignPolicy(targetTypeOrInput, maybeTargetId) {
    let targetType;
    let targetId;

    if (targetTypeOrInput && typeof targetTypeOrInput === 'object') {
      targetType = String(
        targetTypeOrInput.targetType ?? targetTypeOrInput.target_type ?? '',
      ).trim();
      const rawId =
        targetTypeOrInput.targetId !== undefined
          ? targetTypeOrInput.targetId
          : targetTypeOrInput.target_id;
      targetId = rawId === null || rawId === undefined ? '' : String(rawId).trim();
    } else {
      targetType = String(targetTypeOrInput ?? '').trim();
      targetId =
        maybeTargetId === null || maybeTargetId === undefined ? '' : String(maybeTargetId).trim();
    }

    if (!targetType || !targetId) return false;

    const res = await db.query(
      `
      DELETE FROM hist_policy_assignments
      WHERE target_type = $1 AND target_id = $2
      RETURNING target_type, target_id
      `,
      [targetType, targetId],
    );

    return res.rowCount > 0;
  }

  /**
   * List all policy assignments belonging to policies in the given project.
   */
  async function listPolicyAssignments(projectId, options = {}) {
    const pid = String(projectId ?? '').trim();
    if (!pid) return [];

    const params = [pid];
    const where = ['p.project_id = $1'];

    const targetType = options.targetType ?? options.target_type;
    if (targetType) {
      params.push(String(targetType).trim());
      where.push(`a.target_type = $${params.length}`);
    }

    const targetId = options.targetId !== undefined ? options.targetId : options.target_id;
    if (targetId !== undefined && targetId !== null && String(targetId).trim() !== '') {
      params.push(String(targetId).trim());
      where.push(`a.target_id = $${params.length}`);
    }

    const policyId = options.policyId ?? options.policy_id;
    if (policyId) {
      params.push(String(policyId).trim());
      where.push(`a.policy_id = $${params.length}`);
    }

    const res = await db.query(
      `
      SELECT
        a.target_type,
        a.target_id,
        a.policy_id,
        a.assigned_at_ms,
        p.project_id,
        p.policy_name
      FROM hist_policy_assignments a
      INNER JOIN hist_storage_policies p ON p.id = a.policy_id
      WHERE ${where.join(' AND ')}
      ORDER BY a.target_type ASC, a.target_id ASC
      `,
      params,
    );

    return res.rows.map(mapAssignmentRow);
  }

  /**
   * Query raw narrow samples from `hist_samples`.
   */
  async function querySamples({ tagIds, fromMs, toMs, limit = DEFAULT_SAMPLE_LIMIT } = {}) {
    const normalizedTagIds = normalizeTagIds(tagIds);
    if (normalizedTagIds.length === 0) return [];

    const startMs = assertFiniteMs(fromMs, 'fromMs');
    const endMs = assertFiniteMs(toMs, 'toMs');
    if (startMs > endMs) return [];

    const safeLimit = Number(limit);
    if (!Number.isInteger(safeLimit) || safeLimit < 1) {
      throw new RangeError('limit must be a positive integer.');
    }

    const res = await db.query(
      `
      SELECT
        tag_id,
        source_ts_ms,
        ingested_ts_ms,
        value_num,
        value_text,
        status_code,
        source_code
      FROM hist_samples
      WHERE tag_id = ANY($1::bigint[])
        AND source_ts_ms >= $2
        AND source_ts_ms <= $3
      ORDER BY source_ts_ms ASC, tag_id ASC
      LIMIT $4
      `,
      [normalizedTagIds, startMs, endMs, safeLimit],
    );

    return res.rows.map(mapSampleRow);
  }

  /**
   * Query aggregated window samples (`window_min_max_avg` strategy) from `hist_window_samples`.
   */
  async function queryWindowSamples({ tagIds, fromMs, toMs } = {}) {
    const normalizedTagIds = normalizeTagIds(tagIds);
    if (normalizedTagIds.length === 0) return [];

    const startMs = assertFiniteMs(fromMs, 'fromMs');
    const endMs = assertFiniteMs(toMs, 'toMs');
    if (startMs > endMs) return [];

    const res = await db.query(
      `
      SELECT
        tag_id,
        window_start_ms,
        window_end_ms,
        policy_id,
        sample_count,
        min_val,
        max_val,
        avg_val,
        last_val,
        bad_count
      FROM hist_window_samples
      WHERE tag_id = ANY($1::bigint[])
        AND window_start_ms >= $2
        AND window_start_ms <= $3
      ORDER BY window_start_ms ASC, tag_id ASC
      `,
      [normalizedTagIds, startMs, endMs],
    );

    return res.rows.map(mapWindowSampleRow);
  }

  /**
   * Query pre-aggregated rollups from `hist_rollups_1m`, `hist_rollups_1h`, or `hist_rollups_1d`.
   * Strictly allowlists the target table name.
   */
  async function queryRollups({ resolution, tagIds, fromMs, toMs } = {}) {
    if (
      typeof resolution !== 'string' ||
      !Object.prototype.hasOwnProperty.call(ROLLUP_TABLE_ALLOWLIST, resolution)
    ) {
      throw new RangeError("Invalid rollup resolution: expected one of '1m', '1h', '1d'.");
    }

    const tableName = ROLLUP_TABLE_ALLOWLIST[resolution];
    const normalizedTagIds = normalizeTagIds(tagIds);
    if (normalizedTagIds.length === 0) return [];

    const startMs = assertFiniteMs(fromMs, 'fromMs');
    const endMs = assertFiniteMs(toMs, 'toMs');
    if (startMs > endMs) return [];

    const res = await db.query(
      `
      SELECT
        tag_id,
        bucket_ms,
        sample_count,
        min_val,
        max_val,
        avg_val,
        last_val,
        bad_count
      FROM ${tableName}
      WHERE tag_id = ANY($1::bigint[])
        AND bucket_ms >= $2
        AND bucket_ms <= $3
      ORDER BY bucket_ms ASC, tag_id ASC
      `,
      [normalizedTagIds, startMs, endMs],
    );

    return res.rows.map(mapRollupRow);
  }

  /**
   * Query telemetry quality / outage gaps overlapping `[fromMs, toMs]`.
   */
  async function queryQualityGaps({ projectId, deviceIds = null, fromMs, toMs } = {}) {
    const pid = String(projectId ?? '').trim();
    if (!pid) return [];

    const startMs = assertFiniteMs(fromMs, 'fromMs');
    const endMs = assertFiniteMs(toMs, 'toMs');
    if (startMs > endMs) return [];

    const params = [pid, startMs, endMs];
    const where = [
      'project_id = $1',
      'gap_start_ms <= $3',
      '(gap_end_ms IS NULL OR gap_end_ms >= $2)',
    ];

    if (deviceIds !== null && deviceIds !== undefined) {
      if (!Array.isArray(deviceIds)) {
        throw new TypeError('deviceIds must be an array of device UUIDs or null.');
      }
      const normalizedDeviceIds = deviceIds
        .map((d) => String(d ?? '').trim())
        .filter((d) => d.length > 0);
      if (normalizedDeviceIds.length === 0) {
        return [];
      }
      params.push(normalizedDeviceIds);
      where.push(`device_id = ANY($${params.length}::uuid[])`);
    }

    const res = await db.query(
      `
      SELECT
        id,
        project_id,
        device_id,
        gap_start_ms,
        gap_end_ms,
        reason_code
      FROM hist_quality_gaps
      WHERE ${where.join(' AND ')}
      ORDER BY gap_start_ms ASC, id ASC
      `,
      params,
    );

    return res.rows.map(mapQualityGapRow);
  }

  /**
   * Automatically chooses the optimal resolution based on query span:
   * - `<= 6h`  -> `'raw'`
   * - `<= 7d`  -> `'1m'`
   * - `<= 60d` -> `'1h'`
   * - `> 60d`  -> `'1d'`
   *
   * Gracefully falls back to `'raw'` when the selected rollup table has 0 rows for the window.
   */
  async function querySeriesAutoResolution({
    tagIds,
    fromMs,
    toMs,
    maxPoints = DEFAULT_AUTO_MAX_POINTS,
  } = {}) {
    const normalizedTagIds = normalizeTagIds(tagIds);
    const startMs = assertFiniteMs(fromMs, 'fromMs');
    const endMs = assertFiniteMs(toMs, 'toMs');

    const safeMaxPoints = Number(maxPoints);
    if (!Number.isInteger(safeMaxPoints) || safeMaxPoints < 1) {
      throw new RangeError('maxPoints must be a positive integer.');
    }

    const spanMs = Math.max(0, endMs - startMs);
    let preferredResolution;
    if (spanMs <= SIX_HOURS_MS) {
      preferredResolution = 'raw';
    } else if (spanMs <= SEVEN_DAYS_MS) {
      preferredResolution = '1m';
    } else if (spanMs <= SIXTY_DAYS_MS) {
      preferredResolution = '1h';
    } else {
      preferredResolution = '1d';
    }

    if (normalizedTagIds.length === 0 || startMs > endMs) {
      return {
        resolution: preferredResolution,
        preferredResolution,
        fallbackUsed: false,
        rows: [],
        points: [],
      };
    }

    if (preferredResolution !== 'raw') {
      const rollupRows = await queryRollups({
        resolution: preferredResolution,
        tagIds: normalizedTagIds,
        fromMs: startMs,
        toMs: endMs,
      });

      if (rollupRows.length > 0) {
        const rows = downsamplePerTag(rollupRows, safeMaxPoints);
        return {
          resolution: preferredResolution,
          preferredResolution,
          fallbackUsed: false,
          rows,
          points: rows,
        };
      }
    }

    const rawFetchLimit = Math.max(
      DEFAULT_SAMPLE_LIMIT,
      safeMaxPoints * normalizedTagIds.length,
    );
    const rawRows = await querySamples({
      tagIds: normalizedTagIds,
      fromMs: startMs,
      toMs: endMs,
      limit: rawFetchLimit,
    });
    const rows = downsamplePerTag(rawRows, safeMaxPoints);

    return {
      resolution: 'raw',
      preferredResolution,
      fallbackUsed: preferredResolution !== 'raw',
      rows,
      points: rows,
    };
  }

  /**
   * "Store Narrow, Present Wide":
   * Queries narrow `hist_samples` joined with `core_tags.tag_key`, buckets timestamps to
   * `Math.floor(source_ts_ms / bucketMs) * bucketMs`, and returns wide rows
   * `{ tsMs, values: { [tagKey]: value } }` plus ordered `columns: [tagKey...]`.
   */
  async function queryPivotWide({
    projectId,
    tagIds,
    fromMs,
    toMs,
    bucketMs = 1000,
  } = {}) {
    const pid = String(projectId ?? '').trim();
    if (!pid) {
      throw new Error('queryPivotWide requires projectId.');
    }

    const startMs = assertFiniteMs(fromMs, 'fromMs');
    const endMs = assertFiniteMs(toMs, 'toMs');

    const safeBucketMs = Number(bucketMs);
    if (!Number.isInteger(safeBucketMs) || safeBucketMs < 1) {
      throw new RangeError('bucketMs must be a positive integer.');
    }

    const hasExplicitTagIds = tagIds !== undefined && tagIds !== null;
    const normalizedTagIds = hasExplicitTagIds ? normalizeTagIds(tagIds) : [];

    if ((hasExplicitTagIds && normalizedTagIds.length === 0) || startMs > endMs) {
      return {
        columns: [],
        bucketMs: safeBucketMs,
        rows: [],
      };
    }

    const tagMetaRes = hasExplicitTagIds
      ? await db.query(
          `
          SELECT tag_id, tag_key
          FROM core_tags
          WHERE project_id = $1
            AND tag_id = ANY($2::bigint[])
          ORDER BY tag_key ASC, tag_id ASC
          `,
          [pid, normalizedTagIds],
        )
      : await db.query(
          `
          SELECT tag_id, tag_key
          FROM core_tags
          WHERE project_id = $1
            AND deleted_at_ms IS NULL
          ORDER BY tag_key ASC, tag_id ASC
          `,
          [pid],
        );

    const columns = [];
    const columnSet = new Set();
    for (const row of tagMetaRes.rows) {
      const key = String(row.tag_key);
      if (!columnSet.has(key)) {
        columnSet.add(key);
        columns.push(key);
      }
    }

    const sampleRes = hasExplicitTagIds
      ? await db.query(
          `
          SELECT
            s.tag_id,
            t.tag_key,
            s.source_ts_ms,
            s.value_num,
            s.value_text
          FROM hist_samples s
          INNER JOIN core_tags t ON t.tag_id = s.tag_id
          WHERE t.project_id = $1
            AND s.tag_id = ANY($2::bigint[])
            AND s.source_ts_ms >= $3
            AND s.source_ts_ms <= $4
          ORDER BY s.source_ts_ms ASC, s.tag_id ASC
          `,
          [pid, normalizedTagIds, startMs, endMs],
        )
      : await db.query(
          `
          SELECT
            s.tag_id,
            t.tag_key,
            s.source_ts_ms,
            s.value_num,
            s.value_text
          FROM hist_samples s
          INNER JOIN core_tags t ON t.tag_id = s.tag_id
          WHERE t.project_id = $1
            AND t.deleted_at_ms IS NULL
            AND s.source_ts_ms >= $2
            AND s.source_ts_ms <= $3
          ORDER BY s.source_ts_ms ASC, s.tag_id ASC
          `,
          [pid, startMs, endMs],
        );

    const buckets = new Map();
    for (const row of sampleRes.rows) {
      const tagKey = String(row.tag_key);
      if (!columnSet.has(tagKey)) {
        columnSet.add(tagKey);
        columns.push(tagKey);
      }

      const sourceTsMs = Number(row.source_ts_ms);
      const tsMs = Math.floor(sourceTsMs / safeBucketMs) * safeBucketMs;
      const value =
        row.value_num !== null && row.value_num !== undefined
          ? Number(row.value_num)
          : row.value_text !== null && row.value_text !== undefined
            ? String(row.value_text)
            : null;

      let bucketValues = buckets.get(tsMs);
      if (!bucketValues) {
        bucketValues = {};
        buckets.set(tsMs, bucketValues);
      }
      bucketValues[tagKey] = value;
    }

    const sortedTimestamps = Array.from(buckets.keys()).sort((a, b) => a - b);
    const rows = sortedTimestamps.map((tsMs) => {
      const rawValues = buckets.get(tsMs);
      const values = {};
      for (const col of columns) {
        values[col] = Object.prototype.hasOwnProperty.call(rawValues, col) ? rawValues[col] : null;
      }
      return { tsMs, values };
    });

    return {
      columns,
      bucketMs: safeBucketMs,
      rows,
    };
  }

  return {
    createPolicy,
    updatePolicy,
    listPolicies,
    assignPolicy,
    unassignPolicy,
    listPolicyAssignments,
    querySamples,
    queryWindowSamples,
    queryRollups,
    queryQualityGaps,
    querySeriesAutoResolution,
    queryPivotWide,
  };
}
