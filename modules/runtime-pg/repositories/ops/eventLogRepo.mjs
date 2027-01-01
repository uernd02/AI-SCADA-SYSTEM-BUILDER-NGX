/**
 * PostgreSQL 16 / TimescaleDB repository for `public.event_log` (`mod_events`).
 * 100% parameterized SQL ($1, $2, ...) — zero value interpolation.
 * Zero hard FK dependency on `auth_users` (kiosk-mode safe).
 */

import { GENESIS_HASH, verifyEventHashChain } from '../../domain/security.mjs';
import { createSequentialAuditWriter } from '../../infrastructure/sequentialAuditWriter.mjs';

const DEFAULT_QUERY_LIMIT = 500;
const MAX_QUERY_LIMIT = 10_000;

const EVENT_LOG_SELECT_COLUMNS = `
  id,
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
`;

function assertProjectId(projectId, fnName) {
  if (typeof projectId !== 'string' || projectId.trim() === '') {
    throw new TypeError(`${fnName} requires a non-empty projectId.`);
  }
  return projectId.trim();
}

function parseFiniteBound(value, label) {
  const num = Math.trunc(Number(value));
  if (!Number.isSafeInteger(num)) {
    throw new RangeError(`Invalid ${label}: expected safe integer, received ${JSON.stringify(value)}`);
  }
  return num;
}

function parseLimit(limit, fallback = DEFAULT_QUERY_LIMIT) {
  if (limit === undefined || limit === null) {
    return fallback;
  }
  const num = Number(limit);
  if (!Number.isInteger(num) || num < 1 || num > MAX_QUERY_LIMIT) {
    throw new RangeError(`Invalid limit: expected integer in [1, ${MAX_QUERY_LIMIT}], received ${JSON.stringify(limit)}`);
  }
  return num;
}

function parseOffset(offset) {
  if (offset === undefined || offset === null) {
    return 0;
  }
  const num = Number(offset);
  if (!Number.isInteger(num) || num < 0) {
    throw new RangeError(`Invalid offset: expected non-negative integer, received ${JSON.stringify(offset)}`);
  }
  return num;
}

function mapEventRow(row) {
  if (!row) return null;
  const parsedTs = row.ts_ms !== null && row.ts_ms !== undefined ? Number(row.ts_ms) : null;
  return {
    id: row.id,
    project_id: row.project_id,
    ts_ms: Number.isSafeInteger(parsedTs) ? parsedTs : row.ts_ms,
    module_key: row.module_key,
    category: row.category,
    action: row.action,
    actor_user_id: row.actor_user_id ?? null,
    actor_name_snapshot: row.actor_name_snapshot,
    target_type: row.target_type ?? null,
    target_id: row.target_id ?? null,
    result: row.result,
    reason_code: row.reason_code ?? null,
    reason_text: row.reason_text ?? null,
    before_json: row.before_json ?? null,
    after_json: row.after_json ?? null,
    prev_hash: row.prev_hash,
    row_hash: row.row_hash,
  };
}

/**
 * Creates the Event Log repository for `mod_events`.
 *
 * @param {{ query: Function, withTx?: Function, connect?: Function }} db
 * @param {{ auditWriter?: ReturnType<typeof createSequentialAuditWriter> }} [options]
 */
export function createEventLogRepo(db, { auditWriter = null } = {}) {
  if (!db || typeof db.query !== 'function') {
    throw new TypeError('createEventLogRepo requires a db pool or client with a query() method.');
  }

  let internalWriter = auditWriter;

  function getWriter() {
    if (!internalWriter) {
      internalWriter = createSequentialAuditWriter(db);
    }
    return internalWriter;
  }

  /**
   * Queries audit events for a project with optional filters, ordered newest-first.
   */
  async function queryEvents({
    projectId,
    moduleKey,
    category,
    fromMs,
    toMs,
    limit = DEFAULT_QUERY_LIMIT,
    offset = 0,
  } = {}) {
    const pid = assertProjectId(projectId, 'queryEvents');
    const resolvedLimit = parseLimit(limit);
    const resolvedOffset = parseOffset(offset);

    const conditions = ['project_id = $1'];
    const params = [pid];

    if (moduleKey !== undefined && moduleKey !== null && String(moduleKey).trim() !== '') {
      params.push(String(moduleKey).trim());
      conditions.push(`module_key = $${params.length}`);
    }

    if (category !== undefined && category !== null && String(category).trim() !== '') {
      params.push(String(category).trim());
      conditions.push(`category = $${params.length}`);
    }

    if (fromMs !== undefined && fromMs !== null) {
      params.push(parseFiniteBound(fromMs, 'fromMs'));
      conditions.push(`ts_ms >= $${params.length}`);
    }

    if (toMs !== undefined && toMs !== null) {
      params.push(parseFiniteBound(toMs, 'toMs'));
      conditions.push(`ts_ms <= $${params.length}`);
    }

    params.push(resolvedLimit);
    const limitParam = `$${params.length}`;

    let offsetClause = '';
    if (resolvedOffset > 0) {
      params.push(resolvedOffset);
      offsetClause = ` OFFSET $${params.length}`;
    }

    const res = await db.query(
      `SELECT ${EVENT_LOG_SELECT_COLUMNS}
       FROM public.event_log
       WHERE ${conditions.join(' AND ')}
       ORDER BY ts_ms DESC, id DESC
       LIMIT ${limitParam}${offsetClause}`,
      params,
    );

    return res.rows.map(mapEventRow);
  }

  /**
   * Returns the latest `row_hash` for a project, or `GENESIS_HASH` when no events exist yet.
   */
  async function getLatestHash(projectId) {
    const pid = assertProjectId(projectId, 'getLatestHash');
    const res = await db.query(
      `SELECT row_hash
       FROM public.event_log
       WHERE project_id = $1
       ORDER BY ts_ms DESC, id DESC
       LIMIT 1`,
      [pid],
    );
    return res.rows.length > 0 && typeof res.rows[0].row_hash === 'string'
      ? res.rows[0].row_hash
      : GENESIS_HASH;
  }

  /**
   * Loads events in strict ascending chain order (`ts_ms ASC, id ASC`) for verification.
   */
  async function getEventsForChainVerification(projectId, { fromSeq, limit } = {}) {
    const pid = assertProjectId(projectId, 'getEventsForChainVerification');
    const conditions = ['project_id = $1'];
    const params = [pid];

    if (fromSeq !== undefined && fromSeq !== null) {
      params.push(parseFiniteBound(fromSeq, 'fromSeq'));
      conditions.push(`id >= $${params.length}`);
    }

    let limitClause = '';
    if (limit !== undefined && limit !== null) {
      params.push(parseLimit(limit));
      limitClause = ` LIMIT $${params.length}`;
    }

    const res = await db.query(
      `SELECT ${EVENT_LOG_SELECT_COLUMNS}
       FROM public.event_log
       WHERE ${conditions.join(' AND ')}
       ORDER BY ts_ms ASC, id ASC${limitClause}`,
      params,
    );

    return res.rows.map(mapEventRow);
  }

  /**
   * Verifies the complete tamper-evident SHA-256 hash chain for a project from `GENESIS_HASH`.
   *
   * @param {string} projectId
   * @returns {Promise<{ valid: boolean, checkedCount: number, brokenIndex: number, brokenId: unknown, reason: string | null }>}
   */
  async function verifyProjectHashChain(projectId) {
    const rows = await getEventsForChainVerification(projectId);
    return verifyEventHashChain(rows, GENESIS_HASH);
  }

  /**
   * Appends a single event via the serialized hash-chained audit writer (EventLogPort contract).
   */
  function appendEvent(eventInput) {
    return getWriter().appendEvent(eventInput);
  }

  return {
    appendEvent,
    queryEvents,
    getLatestHash,
    getLatestEventHash: getLatestHash,
    getEventsForChainVerification,
    verifyProjectHashChain,
  };
}
