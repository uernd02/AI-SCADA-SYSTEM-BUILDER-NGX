/**
 * Batched Historian Sample, Window Summary, Quality Gap, and Idempotent Rollup Writer
 * for PostgreSQL 16 + TimescaleDB (`mod_historian`).
 *
 * - 100% parameterized SQL ($1, $2, ...) — zero SQL value interpolation.
 * - Guardrail #2: Deduplicates identical `(tagId, sourceTsMs)` within each in-memory batch
 *   AND uses `ON CONFLICT (tag_id, source_ts_ms) DO UPDATE` so a duplicate timestamp
 *   NEVER fails a batch insert.
 * - Guardrail #3: Crash-recovery idempotent rollup recomputation (`1m`, `1h`, `1d`)
 *   directly from `hist_samples` via parameterized `GROUP BY` + `ON CONFLICT DO UPDATE`.
 */

import { OPCUA_STATUS } from '../domain/constants.mjs';

const SAMPLE_COLS_PER_ROW = 7;
const WINDOW_COLS_PER_ROW = 10;
const MAX_ROWS_PER_INSERT = 1000;

const ALLOWED_GAP_REASONS = new Set(['COMM_LOST', 'RUNTIME_STOPPED', 'MAINT']);

const ROLLUP_SPECS = Object.freeze([
  { key: 'rollups1m', table: 'hist_rollups_1m', bucketMs: 60_000 },
  { key: 'rollups1h', table: 'hist_rollups_1h', bucketMs: 3_600_000 },
  { key: 'rollups1d', table: 'hist_rollups_1d', bucketMs: 86_400_000 },
]);

function runInTx(db, fn) {
  if (typeof db.withTx === 'function') {
    return db.withTx(fn);
  }
  if (typeof db.withTransaction === 'function') {
    return db.withTransaction(fn);
  }
  return fn(db);
}

function assertPositiveInt(value, label) {
  const num = Number(value);
  if (!Number.isInteger(num) || num <= 0) {
    throw new RangeError(`Invalid ${label}: expected positive integer, received ${JSON.stringify(value)}`);
  }
  return num;
}

function assertFiniteInt(value, label) {
  const num = Number(value);
  if (!Number.isFinite(num)) {
    throw new RangeError(`Invalid ${label}: expected finite number, received ${JSON.stringify(value)}`);
  }
  return Math.trunc(num);
}

function toNullableNumber(value) {
  if (value === null || value === undefined) return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function toNullableString(value) {
  if (value === null || value === undefined) return null;
  return String(value);
}

function normalizeSample(input) {
  if (!input || typeof input !== 'object') {
    throw new TypeError('enqueueSample requires a sample object.');
  }

  const tagId = assertFiniteInt(input.tagId ?? input.tag_id, 'tagId');
  const sourceTsMs = assertFiniteInt(input.sourceTsMs ?? input.source_ts_ms, 'sourceTsMs');
  const rawIngested = input.ingestedTsMs ?? input.ingested_ts_ms;
  const ingestedTsMs =
    rawIngested === null || rawIngested === undefined
      ? Date.now()
      : assertFiniteInt(rawIngested, 'ingestedTsMs');
  const valueNum = toNullableNumber(
    input.valueNum !== undefined ? input.valueNum : input.value_num,
  );
  const valueText = toNullableString(
    input.valueText !== undefined ? input.valueText : input.value_text,
  );
  const rawStatus = input.statusCode !== undefined ? input.statusCode : input.status_code;
  const statusCode =
    rawStatus === null || rawStatus === undefined
      ? OPCUA_STATUS.GOOD
      : assertFiniteInt(rawStatus, 'statusCode');
  const rawSource = input.sourceCode !== undefined ? input.sourceCode : input.source_code;
  const sourceCode =
    rawSource === null || rawSource === undefined
      ? 1
      : assertFiniteInt(rawSource, 'sourceCode');

  return {
    tagId,
    sourceTsMs,
    ingestedTsMs,
    valueNum,
    valueText,
    statusCode,
    sourceCode,
  };
}

function normalizeWindowSample(input) {
  if (!input || typeof input !== 'object') {
    throw new TypeError('enqueueWindowSample requires a window sample object.');
  }

  const tagId = assertFiniteInt(input.tagId ?? input.tag_id, 'tagId');
  const windowStartMs = assertFiniteInt(
    input.windowStartMs ?? input.window_start_ms,
    'windowStartMs',
  );
  const windowEndMs = assertFiniteInt(
    input.windowEndMs ?? input.window_end_ms,
    'windowEndMs',
  );
  if (windowEndMs < windowStartMs) {
    throw new RangeError(
      `enqueueWindowSample: windowEndMs (${windowEndMs}) must be >= windowStartMs (${windowStartMs})`,
    );
  }

  const rawPolicyId = input.policyId !== undefined ? input.policyId : input.policy_id;
  const policyId = rawPolicyId ? String(rawPolicyId) : null;
  const rawCount = input.sampleCount !== undefined ? input.sampleCount : input.sample_count;
  const sampleCount = assertFiniteInt(rawCount ?? 0, 'sampleCount');
  if (sampleCount < 0) {
    throw new RangeError(`enqueueWindowSample: sampleCount must be >= 0, received ${sampleCount}`);
  }

  const minVal = toNullableNumber(input.minVal !== undefined ? input.minVal : input.min_val);
  const maxVal = toNullableNumber(input.maxVal !== undefined ? input.maxVal : input.max_val);
  const avgVal = toNullableNumber(input.avgVal !== undefined ? input.avgVal : input.avg_val);
  const lastVal = toNullableNumber(input.lastVal !== undefined ? input.lastVal : input.last_val);
  const rawBad = input.badCount !== undefined ? input.badCount : input.bad_count;
  const badCount = assertFiniteInt(rawBad ?? 0, 'badCount');

  return {
    tagId,
    windowStartMs,
    windowEndMs,
    policyId,
    sampleCount,
    minVal,
    maxVal,
    avgVal,
    lastVal,
    badCount,
  };
}

/**
 * Deduplicates identical `(tagId, sourceTsMs)` rows within a single in-memory batch,
 * mirroring the exact SQL `ON CONFLICT (tag_id, source_ts_ms) DO UPDATE` merge semantics
 * to avoid PostgreSQL's "ON CONFLICT DO UPDATE command cannot affect row a second time" error.
 */
function dedupeSamples(samples) {
  const byKey = new Map();
  let duplicatesMerged = 0;

  for (const next of samples) {
    const key = `${next.tagId}:${next.sourceTsMs}`;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, next);
      continue;
    }

    duplicatesMerged += 1;
    const useNextValue = next.statusCode === OPCUA_STATUS.GOOD || prev.statusCode !== OPCUA_STATUS.GOOD;
    byKey.set(key, {
      tagId: next.tagId,
      sourceTsMs: next.sourceTsMs,
      ingestedTsMs: Math.max(prev.ingestedTsMs, next.ingestedTsMs),
      valueNum: useNextValue ? next.valueNum : prev.valueNum,
      valueText: useNextValue ? next.valueText : prev.valueText,
      statusCode: next.statusCode === OPCUA_STATUS.GOOD ? OPCUA_STATUS.GOOD : next.statusCode,
      sourceCode: next.sourceCode,
    });
  }

  return {
    rows: Array.from(byKey.values()),
    duplicatesMerged,
  };
}

/**
 * Deduplicates identical `(tagId, windowStartMs)` window summaries within a single batch
 * (last-write-wins, matching `ON CONFLICT (tag_id, window_start_ms) DO UPDATE`).
 */
function dedupeWindowSamples(windows) {
  const byKey = new Map();
  for (const win of windows) {
    const key = `${win.tagId}:${win.windowStartMs}`;
    byKey.set(key, win);
  }
  return Array.from(byKey.values());
}

async function upsertSamplesChunk(tx, rows) {
  const valuesClauses = [];
  const params = [];

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const base = i * SAMPLE_COLS_PER_ROW;
    valuesClauses.push(
      `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7})`,
    );
    params.push(
      row.tagId,
      row.sourceTsMs,
      row.ingestedTsMs,
      row.valueNum,
      row.valueText,
      row.statusCode,
      row.sourceCode,
    );
  }

  const sql = `
    INSERT INTO hist_samples (
      tag_id, source_ts_ms, ingested_ts_ms, value_num, value_text, status_code, source_code
    ) VALUES ${valuesClauses.join(', ')}
    ON CONFLICT (tag_id, source_ts_ms) DO UPDATE SET
      ingested_ts_ms = GREATEST(hist_samples.ingested_ts_ms, EXCLUDED.ingested_ts_ms),
      value_num = CASE WHEN EXCLUDED.status_code = 0 OR hist_samples.status_code <> 0 THEN EXCLUDED.value_num ELSE hist_samples.value_num END,
      value_text = CASE WHEN EXCLUDED.status_code = 0 OR hist_samples.status_code <> 0 THEN EXCLUDED.value_text ELSE hist_samples.value_text END,
      status_code = CASE WHEN EXCLUDED.status_code = 0 THEN 0 ELSE EXCLUDED.status_code END,
      source_code = EXCLUDED.source_code
  `;

  await tx.query(sql, params);
}

async function upsertWindowsChunk(tx, rows) {
  const valuesClauses = [];
  const params = [];

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const base = i * WINDOW_COLS_PER_ROW;
    valuesClauses.push(
      `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9}, $${base + 10})`,
    );
    params.push(
      row.tagId,
      row.windowStartMs,
      row.windowEndMs,
      row.policyId,
      row.sampleCount,
      row.minVal,
      row.maxVal,
      row.avgVal,
      row.lastVal,
      row.badCount,
    );
  }

  const sql = `
    INSERT INTO hist_window_samples (
      tag_id, window_start_ms, window_end_ms, policy_id,
      sample_count, min_val, max_val, avg_val, last_val, bad_count
    ) VALUES ${valuesClauses.join(', ')}
    ON CONFLICT (tag_id, window_start_ms) DO UPDATE SET
      window_end_ms = EXCLUDED.window_end_ms,
      policy_id = EXCLUDED.policy_id,
      sample_count = EXCLUDED.sample_count,
      min_val = EXCLUDED.min_val,
      max_val = EXCLUDED.max_val,
      avg_val = EXCLUDED.avg_val,
      last_val = EXCLUDED.last_val,
      bad_count = EXCLUDED.bad_count
  `;

  await tx.query(sql, params);
}

function mapQualityGapRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    projectId: String(row.project_id),
    deviceId: row.device_id ? String(row.device_id) : null,
    gapStartMs: Number(row.gap_start_ms),
    gapEndMs: row.gap_end_ms === null || row.gap_end_ms === undefined ? null : Number(row.gap_end_ms),
    reasonCode: String(row.reason_code),
  };
}

/**
 * Creates a batched PostgreSQL/TimescaleDB historian writer with in-memory buffering,
 * batch deduplication, idempotent upserts, quality gap tracking, and crash-recovery rollups.
 *
 * @param {{ query: Function, withTx?: Function, withTransaction?: Function }} db
 * @param {{ flushIntervalMs?: number, maxBatchSize?: number, onError?: (err: Error) => void }} [options]
 */
export function createBatchHistorianWriter(
  db,
  { flushIntervalMs = 500, maxBatchSize = 500, onError = null } = {},
) {
  if (!db || typeof db.query !== 'function') {
    throw new TypeError('createBatchHistorianWriter requires a db adapter with query().');
  }

  const intervalMs = assertPositiveInt(flushIntervalMs, 'flushIntervalMs');
  const batchLimit = assertPositiveInt(maxBatchSize, 'maxBatchSize');

  let sampleQueue = [];
  let windowQueue = [];
  let timer = null;
  let activeFlushPromise = null;

  const metrics = {
    enqueuedSamples: 0,
    flushedSamples: 0,
    flushedBatches: 0,
    enqueuedWindows: 0,
    flushedWindows: 0,
    deduplicatedSamples: 0,
  };

  function triggerAutoFlush() {
    flush().catch((err) => {
      if (typeof onError === 'function') {
        onError(err);
      }
    });
  }

  function enqueueSample(sample) {
    const normalized = normalizeSample(sample);
    sampleQueue.push(normalized);
    metrics.enqueuedSamples += 1;

    if (sampleQueue.length >= batchLimit) {
      triggerAutoFlush();
    }
    return sampleQueue.length;
  }

  function enqueueWindowSample(windowSample) {
    const normalized = normalizeWindowSample(windowSample);
    windowQueue.push(normalized);
    metrics.enqueuedWindows += 1;

    if (sampleQueue.length + windowQueue.length >= batchLimit) {
      triggerAutoFlush();
    }
    return windowQueue.length;
  }

  async function executeFlushPass() {
    if (sampleQueue.length === 0 && windowQueue.length === 0) {
      return { flushedSamples: 0, flushedWindows: 0 };
    }

    const rawSamples = sampleQueue;
    const rawWindows = windowQueue;
    sampleQueue = [];
    windowQueue = [];

    const { rows: uniqueSamples, duplicatesMerged } = dedupeSamples(rawSamples);
    const uniqueWindows = dedupeWindowSamples(rawWindows);

    await runInTx(db, async (tx) => {
      for (let offset = 0; offset < uniqueSamples.length; offset += MAX_ROWS_PER_INSERT) {
        const chunk = uniqueSamples.slice(offset, offset + MAX_ROWS_PER_INSERT);
        await upsertSamplesChunk(tx, chunk);
      }

      for (let offset = 0; offset < uniqueWindows.length; offset += MAX_ROWS_PER_INSERT) {
        const chunk = uniqueWindows.slice(offset, offset + MAX_ROWS_PER_INSERT);
        await upsertWindowsChunk(tx, chunk);
      }
    });

    metrics.flushedSamples += uniqueSamples.length;
    metrics.flushedWindows += uniqueWindows.length;
    metrics.deduplicatedSamples += duplicatesMerged;
    metrics.flushedBatches += 1;

    return {
      flushedSamples: uniqueSamples.length,
      flushedWindows: uniqueWindows.length,
    };
  }

  async function flush() {
    while (activeFlushPromise) {
      await activeFlushPromise;
    }

    let totalFlushedSamples = 0;
    let totalFlushedWindows = 0;

    while (sampleQueue.length > 0 || windowQueue.length > 0) {
      const passPromise = executeFlushPass();
      activeFlushPromise = passPromise;
      try {
        const result = await passPromise;
        totalFlushedSamples += result.flushedSamples;
        totalFlushedWindows += result.flushedWindows;
      } finally {
        if (activeFlushPromise === passPromise) {
          activeFlushPromise = null;
        }
      }
    }

    return {
      flushedSamples: totalFlushedSamples,
      flushedWindows: totalFlushedWindows,
    };
  }

  async function recordQualityGap({
    projectId,
    deviceId = null,
    gapStartMs,
    gapEndMs = null,
    reasonCode = 'COMM_LOST',
  } = {}) {
    const pid = String(projectId ?? '').trim();
    if (!pid) {
      throw new RangeError('recordQualityGap requires a non-empty projectId.');
    }
    const devId = deviceId ? String(deviceId).trim() : null;
    const startMs = assertFiniteInt(gapStartMs, 'gapStartMs');
    const endMs =
      gapEndMs === null || gapEndMs === undefined ? null : assertFiniteInt(gapEndMs, 'gapEndMs');
    const reason = String(reasonCode ?? 'COMM_LOST').trim();
    if (!ALLOWED_GAP_REASONS.has(reason)) {
      throw new RangeError(
        `Invalid reasonCode: expected one of COMM_LOST, RUNTIME_STOPPED, MAINT; received ${JSON.stringify(reasonCode)}`,
      );
    }

    const res = await db.query(
      `
      INSERT INTO hist_quality_gaps (
        project_id, device_id, gap_start_ms, gap_end_ms, reason_code
      ) VALUES ($1, $2, $3, $4, $5)
      RETURNING id, project_id, device_id, gap_start_ms, gap_end_ms, reason_code
      `,
      [pid, devId, startMs, endMs, reason],
    );

    return mapQualityGapRow(res.rows[0]);
  }

  async function closeQualityGap(gapId, gapEndMs = Date.now()) {
    const id = assertFiniteInt(gapId, 'gapId');
    const endMs = assertFiniteInt(gapEndMs, 'gapEndMs');

    const res = await db.query(
      `
      UPDATE hist_quality_gaps
      SET gap_end_ms = $2
      WHERE id = $1
      RETURNING id, project_id, device_id, gap_start_ms, gap_end_ms, reason_code
      `,
      [id, endMs],
    );

    return mapQualityGapRow(res.rows[0]);
  }

  async function recomputeRollups({ tagIds = null, fromMs, toMs } = {}) {
    const startMs = assertFiniteInt(fromMs, 'fromMs');
    const endMs = assertFiniteInt(toMs, 'toMs');
    if (startMs > endMs) {
      throw new RangeError(`recomputeRollups: fromMs (${startMs}) must be <= toMs (${endMs})`);
    }

    let normalizedTagIds = null;
    if (tagIds !== null && tagIds !== undefined) {
      if (!Array.isArray(tagIds)) {
        throw new TypeError('recomputeRollups: tagIds must be an array of tag IDs or null.');
      }
      if (tagIds.length === 0) {
        return { rollups1m: 0, rollups1h: 0, rollups1d: 0 };
      }
      normalizedTagIds = tagIds.map((id) => assertFiniteInt(id, 'tagId'));
    }

    const counts = { rollups1m: 0, rollups1h: 0, rollups1d: 0 };

    await runInTx(db, async (tx) => {
      for (const spec of ROLLUP_SPECS) {
        // Align to complete bucket boundaries so partial time-range recomputations
        // always aggregate 100% of samples belonging to every touched bucket.
        const alignedFromMs = Math.floor(startMs / spec.bucketMs) * spec.bucketMs;
        const alignedToMs = Math.floor(endMs / spec.bucketMs) * spec.bucketMs + spec.bucketMs;

        const params = [spec.bucketMs, alignedFromMs, alignedToMs];
        const tagFilterSql = normalizedTagIds ? 'AND tag_id = ANY($4::bigint[])' : '';
        if (normalizedTagIds) {
          params.push(normalizedTagIds);
        }

        const sql = `
          WITH bucketed AS (
            SELECT
              tag_id,
              (source_ts_ms / $1::bigint) * $1::bigint AS bucket_ms,
              source_ts_ms,
              value_num,
              status_code
            FROM hist_samples
            WHERE source_ts_ms >= $2::bigint
              AND source_ts_ms < $3::bigint
              ${tagFilterSql}
          )
          INSERT INTO ${spec.table} (
            tag_id, bucket_ms, sample_count, min_val, max_val, avg_val, last_val, bad_count
          )
          SELECT
            tag_id,
            bucket_ms,
            COUNT(*)::integer AS sample_count,
            MIN(value_num) FILTER (WHERE status_code = 0) AS min_val,
            MAX(value_num) FILTER (WHERE status_code = 0) AS max_val,
            AVG(value_num) FILTER (WHERE status_code = 0) AS avg_val,
            (ARRAY_AGG(value_num ORDER BY source_ts_ms DESC) FILTER (WHERE status_code = 0 AND value_num IS NOT NULL))[1] AS last_val,
            COUNT(*) FILTER (WHERE status_code <> 0)::integer AS bad_count
          FROM bucketed
          GROUP BY tag_id, bucket_ms
          ON CONFLICT (tag_id, bucket_ms) DO UPDATE SET
            sample_count = EXCLUDED.sample_count,
            min_val = EXCLUDED.min_val,
            max_val = EXCLUDED.max_val,
            avg_val = EXCLUDED.avg_val,
            last_val = EXCLUDED.last_val,
            bad_count = EXCLUDED.bad_count
        `;

        const res = await tx.query(sql, params);
        counts[spec.key] = Number(res.rowCount || 0);
      }
    });

    return counts;
  }

  function start() {
    if (timer) {
      return;
    }
    timer = setInterval(() => {
      if (sampleQueue.length > 0 || windowQueue.length > 0) {
        triggerAutoFlush();
      }
    }, intervalMs);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }
  }

  async function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    return flush();
  }

  function getMetrics() {
    return {
      enqueuedSamples: metrics.enqueuedSamples,
      flushedSamples: metrics.flushedSamples,
      flushedBatches: metrics.flushedBatches,
      enqueuedWindows: metrics.enqueuedWindows,
      flushedWindows: metrics.flushedWindows,
      pendingSamples: sampleQueue.length,
      pendingWindows: windowQueue.length,
      deduplicatedSamples: metrics.deduplicatedSamples,
    };
  }

  return {
    enqueueSample,
    enqueueWindowSample,
    flush,
    recordQualityGap,
    closeQualityGap,
    recomputeRollups,
    start,
    stop,
    getMetrics,
  };
}
