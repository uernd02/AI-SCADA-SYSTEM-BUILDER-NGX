/**
 * Guardrail #1 — Sequential Tamper-Evident Audit Writer for `event_log`.
 *
 * Eliminates global database lock contention under alarm/event floods by serializing
 * all writes through a single in-process promise queue:
 * - Caches the latest `{ rowHash, tsMs }` per `projectId` in memory (bootstrapping
 *   once from `event_log` or `GENESIS_HASH` on first write for that project).
 * - Computes `row_hash = computeEventRowHash(prevHash, canonicalRow)` sequentially
 *   in memory for the entire batch.
 * - Persists the entire batch in ONE multi-row parameterized `INSERT ... RETURNING`
 *   inside a single PostgreSQL transaction.
 */

import { GENESIS_HASH, computeEventRowHash } from '../domain/security.mjs';

const VALID_RESULTS = new Set(['OK', 'DENIED', 'ERROR']);
const COLUMNS_PER_ROW = 16;
const MAX_PG_BATCH_SIZE = Math.floor(65535 / COLUMNS_PER_ROW);

function parsePositiveInt(value, fallback, label, max = Number.MAX_SAFE_INTEGER) {
  if (value === undefined || value === null) {
    return fallback;
  }
  const num = Number(value);
  if (!Number.isInteger(num) || num < 1 || num > max) {
    throw new RangeError(`Invalid ${label}: expected integer in [1, ${max}], received ${JSON.stringify(value)}`);
  }
  return num;
}

function normalizeRequiredString(value, fieldName) {
  if (value === undefined || value === null) {
    throw new TypeError(`Audit event requires non-empty ${fieldName}.`);
  }
  const str = String(value).trim();
  if (str.length === 0) {
    throw new TypeError(`Audit event requires non-empty ${fieldName}.`);
  }
  return str;
}

function normalizeOptionalString(value) {
  if (value === undefined || value === null) {
    return null;
  }
  const str = String(value);
  return str.length === 0 ? null : str;
}

function normalizeJsonPayload(value) {
  if (value === undefined || value === null) {
    return { normalized: null, serialized: null };
  }
  const serialized = JSON.stringify(value);
  if (serialized === undefined) {
    return { normalized: null, serialized: null };
  }
  return {
    normalized: JSON.parse(serialized),
    serialized,
  };
}

function normalizeEventInput(eventInput) {
  if (!eventInput || typeof eventInput !== 'object' || Array.isArray(eventInput)) {
    throw new TypeError('Audit event input must be a non-null object.');
  }

  const projectId = normalizeRequiredString(eventInput.projectId ?? eventInput.project_id, 'projectId');
  const moduleKey = normalizeRequiredString(eventInput.moduleKey ?? eventInput.module_key, 'moduleKey');
  const category = normalizeRequiredString(eventInput.category, 'category');
  const action = normalizeRequiredString(eventInput.action, 'action');

  const rawTs = eventInput.tsMs ?? eventInput.ts_ms;
  const tsMs = rawTs === undefined || rawTs === null ? Date.now() : Math.trunc(Number(rawTs));
  if (!Number.isSafeInteger(tsMs)) {
    throw new RangeError(`Audit event ts_ms must be a safe integer, received ${JSON.stringify(rawTs)}`);
  }

  const rawResult = eventInput.result ?? 'OK';
  const result = String(rawResult).trim().toUpperCase();
  if (!VALID_RESULTS.has(result)) {
    throw new RangeError(`Audit event result must be one of OK, DENIED, ERROR; received ${JSON.stringify(rawResult)}`);
  }

  const rawActorName = eventInput.actorNameSnapshot ?? eventInput.actor_name_snapshot;
  const actorNameSnapshot =
    rawActorName === undefined || rawActorName === null || String(rawActorName).trim() === ''
      ? 'system'
      : String(rawActorName);

  const actorUserId = normalizeOptionalString(eventInput.actorUserId ?? eventInput.actor_user_id);
  const targetType = normalizeOptionalString(eventInput.targetType ?? eventInput.target_type);
  const targetId = normalizeOptionalString(eventInput.targetId ?? eventInput.target_id);
  const reasonCode = normalizeOptionalString(eventInput.reasonCode ?? eventInput.reason_code);
  const reasonText = normalizeOptionalString(eventInput.reasonText ?? eventInput.reason_text);

  const beforePayload = normalizeJsonPayload(eventInput.beforeJson ?? eventInput.before_json);
  const afterPayload = normalizeJsonPayload(eventInput.afterJson ?? eventInput.after_json);

  return {
    canonical: {
      project_id: projectId,
      ts_ms: tsMs,
      module_key: moduleKey,
      category,
      action,
      actor_user_id: actorUserId,
      actor_name_snapshot: actorNameSnapshot,
      target_type: targetType,
      target_id: targetId,
      result,
      reason_code: reasonCode,
      reason_text: reasonText,
      before_json: beforePayload.normalized,
      after_json: afterPayload.normalized,
    },
    beforeJsonText: beforePayload.serialized,
    afterJsonText: afterPayload.serialized,
  };
}

async function runInTransaction(db, fn) {
  if (typeof db.withTx === 'function') {
    return db.withTx(fn);
  }
  if (typeof db.connect === 'function') {
    const client = await db.connect();
    let txActive = false;
    let releaseErr;
    try {
      await client.query('BEGIN');
      txActive = true;
      const result = await fn(client);
      await client.query('COMMIT');
      txActive = false;
      return result;
    } catch (err) {
      if (txActive) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackErr) {
          releaseErr = rollbackErr;
        }
      }
      throw err;
    } finally {
      client.release(releaseErr);
    }
  }
  if (typeof db.query === 'function') {
    await db.query('BEGIN');
    try {
      const result = await fn(db);
      await db.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await db.query('ROLLBACK');
      } catch {
        // Ignore rollback failure so the original error propagates.
      }
      throw err;
    }
  }
  throw new TypeError('createSequentialAuditWriter requires a db pool or client with withTx(), connect(), or query().');
}

/**
 * Creates a sequential, hash-chained, batched audit log writer for `public.event_log`.
 *
 * @param {{ withTx?: Function, connect?: Function, query?: Function }} db
 * @param {{ flushIntervalMs?: number, maxBatchSize?: number, onError?: (err: Error) => void }} [options]
 */
export function createSequentialAuditWriter(
  db,
  { flushIntervalMs = 150, maxBatchSize = 200, onError = null } = {},
) {
  if (!db || (typeof db.withTx !== 'function' && typeof db.connect !== 'function' && typeof db.query !== 'function')) {
    throw new TypeError('createSequentialAuditWriter requires a db pool or client with withTx(), connect(), or query().');
  }

  const intervalMs = parsePositiveInt(flushIntervalMs, 150, 'flushIntervalMs', 60_000);
  const batchLimit = parsePositiveInt(maxBatchSize, 200, 'maxBatchSize', MAX_PG_BATCH_SIZE);

  /** @type {Map<string, { hash: string, tsMs: number | null }>} */
  const latestStateByProject = new Map();

  /** @type {Array<{ prepared: ReturnType<typeof normalizeEventInput>, resolve: Function | null, reject: Function | null }>} */
  const pendingQueue = [];

  /** Single serialized promise queue ensuring strictly one DB flush runs at a time. */
  let flushChain = Promise.resolve();
  let intervalTimer = null;
  let immediateFlushTimer = null;
  let running = false;

  function reportBackgroundError(err) {
    if (typeof onError === 'function') {
      try {
        onError(err);
      } catch {
        // Ignore listener errors.
      }
    }
  }

  function clearImmediateFlushTimer() {
    if (immediateFlushTimer !== null) {
      clearTimeout(immediateFlushTimer);
      immediateFlushTimer = null;
    }
  }

  async function flushBatch(batch) {
    if (batch.length === 0) {
      return [];
    }

    const touchedProjects = new Set();
    for (const item of batch) {
      touchedProjects.add(item.prepared.canonical.project_id);
    }

    try {
      const { insertedRows, stagedState } = await runInTransaction(db, async (client) => {
        const localState = new Map();

        // Bootstrap any uncached project head from event_log (or GENESIS_HASH).
        for (const projectId of touchedProjects) {
          const cached = latestStateByProject.get(projectId);
          if (cached) {
            localState.set(projectId, { hash: cached.hash, tsMs: cached.tsMs });
          } else {
            const headRes = await client.query(
              `SELECT row_hash, ts_ms
               FROM public.event_log
               WHERE project_id = $1
               ORDER BY ts_ms DESC, id DESC
               LIMIT 1`,
              [projectId],
            );
            if (headRes.rows.length > 0 && typeof headRes.rows[0].row_hash === 'string') {
              const rawTs = headRes.rows[0].ts_ms;
              const parsedTs = rawTs !== null && rawTs !== undefined ? Number(rawTs) : null;
              localState.set(projectId, {
                hash: headRes.rows[0].row_hash,
                tsMs: Number.isSafeInteger(parsedTs) ? parsedTs : null,
              });
            } else {
              localState.set(projectId, { hash: GENESIS_HASH, tsMs: null });
            }
          }
        }

        // Compute prev_hash -> row_hash sequentially in memory for the entire batch.
        const valueClauses = [];
        const params = [];
        let paramIdx = 1;

        for (const item of batch) {
          const row = item.prepared.canonical;
          const state = localState.get(row.project_id);

          // Ensure monotonic ts_ms within a project so ORDER BY ts_ms ASC, id ASC
          // always matches hash-chain insertion order even under clock jitter.
          if (state.tsMs !== null && row.ts_ms < state.tsMs) {
            row.ts_ms = state.tsMs;
          }

          const prevHash = state.hash;
          const rowHash = computeEventRowHash(prevHash, row);

          state.hash = rowHash;
          state.tsMs = row.ts_ms;

          const p1 = paramIdx++;
          const p2 = paramIdx++;
          const p3 = paramIdx++;
          const p4 = paramIdx++;
          const p5 = paramIdx++;
          const p6 = paramIdx++;
          const p7 = paramIdx++;
          const p8 = paramIdx++;
          const p9 = paramIdx++;
          const p10 = paramIdx++;
          const p11 = paramIdx++;
          const p12 = paramIdx++;
          const p13 = paramIdx++;
          const p14 = paramIdx++;
          const p15 = paramIdx++;
          const p16 = paramIdx++;

          valueClauses.push(
            `($${p1}, $${p2}, $${p3}, $${p4}, $${p5}, $${p6}, $${p7}, $${p8}, $${p9}, $${p10}, $${p11}, $${p12}, $${p13}::jsonb, $${p14}::jsonb, $${p15}, $${p16})`,
          );

          params.push(
            row.project_id,
            row.ts_ms,
            row.module_key,
            row.category,
            row.action,
            row.actor_user_id,
            row.actor_name_snapshot,
            row.target_type,
            row.target_id,
            row.result,
            row.reason_code,
            row.reason_text,
            item.prepared.beforeJsonText,
            item.prepared.afterJsonText,
            prevHash,
            rowHash,
          );
        }

        const insertSql = `
          INSERT INTO public.event_log (
            project_id,
            ts_ms,
            module_key,
            category,
            action,
            actor_user_id,
            actor_name_snapshot,
            target_type,
            target_id,
            result,
            reason_code,
            reason_text,
            before_json,
            after_json,
            prev_hash,
            row_hash
          )
          VALUES ${valueClauses.join(', ')}
          RETURNING id, ts_ms, prev_hash, row_hash
        `;

        const insertRes = await client.query(insertSql, params);
        return { insertedRows: insertRes.rows, stagedState: localState };
      });

      // Commit staged hash heads to memory ONLY after the PostgreSQL transaction succeeds.
      for (const [projectId, state] of stagedState.entries()) {
        latestStateByProject.set(projectId, state);
      }

      const results = [];
      for (let i = 0; i < batch.length; i += 1) {
        const returned = insertedRows[i] || {};
        const canonical = batch[i].prepared.canonical;
        const tsNum = returned.ts_ms !== undefined && returned.ts_ms !== null
          ? Number(returned.ts_ms)
          : canonical.ts_ms;
        const receipt = {
          id: returned.id ?? null,
          project_id: canonical.project_id,
          ts_ms: Number.isSafeInteger(tsNum) ? tsNum : canonical.ts_ms,
          prev_hash: returned.prev_hash ?? null,
          row_hash: returned.row_hash ?? null,
        };
        results.push(receipt);
        if (batch[i].resolve) {
          batch[i].resolve(receipt);
        }
      }

      return results;
    } catch (err) {
      // Invalidate affected project caches so next flush re-reads committed DB state.
      for (const projectId of touchedProjects) {
        latestStateByProject.delete(projectId);
      }
      for (const item of batch) {
        if (item.reject) {
          item.reject(err);
        }
      }
      throw err;
    }
  }

  async function drainPendingBatches() {
    clearImmediateFlushTimer();
    const allInserted = [];
    while (pendingQueue.length > 0) {
      const batch = pendingQueue.splice(0, batchLimit);
      const inserted = await flushBatch(batch);
      allInserted.push(...inserted);
    }
    return allInserted;
  }

  function scheduleDrain() {
    const next = flushChain.then(
      () => drainPendingBatches(),
      () => drainPendingBatches(),
    );
    // Keep the serialized chain healthy even if one flush fails.
    flushChain = next.catch(() => {});
    return next;
  }

  function triggerAutoFlushIfNeeded(forceImmediateTick) {
    if (pendingQueue.length >= batchLimit) {
      clearImmediateFlushTimer();
      scheduleDrain().catch(reportBackgroundError);
      return;
    }
    if (forceImmediateTick && !running && immediateFlushTimer === null) {
      // Coalesce concurrent calls from the same tick into a single multi-row batch
      // even when `start()` was not explicitly called.
      immediateFlushTimer = setTimeout(() => {
        immediateFlushTimer = null;
        if (pendingQueue.length > 0) {
          scheduleDrain().catch(reportBackgroundError);
        }
      }, 0);
      if (typeof immediateFlushTimer.unref === 'function') {
        immediateFlushTimer.unref();
      }
    }
  }

  /**
   * Queues an event and returns a Promise resolving once the event is durably committed
   * to `public.event_log` with its `{ id, project_id, ts_ms, prev_hash, row_hash }`.
   */
  function appendEvent(eventInput) {
    let prepared;
    try {
      prepared = normalizeEventInput(eventInput);
    } catch (err) {
      return Promise.reject(err);
    }

    return new Promise((resolve, reject) => {
      pendingQueue.push({ prepared, resolve, reject });
      triggerAutoFlushIfNeeded(true);
    });
  }

  /**
   * Fire-and-forget buffered batching; flushes automatically on batch fullness,
   * periodic interval (when started), or explicit `flush()` / `stop()`.
   */
  function enqueueEvent(eventInput) {
    const prepared = normalizeEventInput(eventInput);
    pendingQueue.push({ prepared, resolve: null, reject: null });
    triggerAutoFlushIfNeeded(false);
    return { queued: true, pendingCount: pendingQueue.length };
  }

  /**
   * Immediately drains all currently queued events through the serialized flush queue.
   */
  function flush() {
    clearImmediateFlushTimer();
    return scheduleDrain();
  }

  /**
   * Starts the background periodic flush timer (unref'd so it never keeps Node alive).
   */
  function start() {
    if (running) {
      return;
    }
    running = true;
    intervalTimer = setInterval(() => {
      if (pendingQueue.length > 0) {
        scheduleDrain().catch(reportBackgroundError);
      }
    }, intervalMs);
    if (typeof intervalTimer.unref === 'function') {
      intervalTimer.unref();
    }
  }

  /**
   * Stops the periodic timer and flushes all remaining pending events cleanly before resolving.
   */
  async function stop() {
    running = false;
    if (intervalTimer !== null) {
      clearInterval(intervalTimer);
      intervalTimer = null;
    }
    clearImmediateFlushTimer();
    return flush();
  }

  function getPendingCount() {
    return pendingQueue.length;
  }

  function clearCache(projectId = null) {
    if (projectId === null || projectId === undefined) {
      latestStateByProject.clear();
    } else {
      latestStateByProject.delete(String(projectId));
    }
  }

  return {
    appendEvent,
    enqueueEvent,
    flush,
    start,
    stop,
    getPendingCount,
    clearCache,
  };
}
