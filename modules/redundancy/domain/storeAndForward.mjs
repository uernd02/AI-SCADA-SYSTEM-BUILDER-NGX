// Pure Domain Store-and-Forward Spool Queue
// Live-before-backfill draining, chronological ordering, idempotency deduplication,
// and critical-record (alarm/audit) eviction protection.
// ZERO I/O, ZERO external dependencies.

const VALID_LANES = new Set(['live', 'backfill']);
const VALID_KINDS = new Set(['telemetry', 'alarm', 'audit', 'event']);

// Lower rank is evicted first when buffer limits are exceeded.
const EVICTION_ORDER = Object.freeze(['telemetry', 'event', 'alarm', 'audit']);

function estimateByteSize(payload) {
  try {
    return Buffer.byteLength(JSON.stringify(payload ?? null), 'utf8');
  } catch {
    return 64;
  }
}

export function createSpoolQueue(options = {}) {
  const maxItems = Number.isInteger(options.maxItems) && options.maxItems > 0
    ? options.maxItems
    : 50000;
  const maxBufferBytes = Number.isInteger(options.maxBufferBytes) && options.maxBufferBytes > 0
    ? options.maxBufferBytes
    : 50 * 1024 * 1024;

  const itemsByKey = new Map();
  // O(1) per-kind FIFO eviction maps in strict priority order: telemetry -> event -> alarm -> audit
  const kindQueues = {
    telemetry: new Map(),
    event: new Map(),
    alarm: new Map(),
    audit: new Map(),
  };
  let totalBytes = 0;
  let sequence = 0;
  let droppedTelemetryCount = 0;
  let droppedCriticalCount = 0;

  function evictOne() {
    for (const kind of EVICTION_ORDER) {
      const q = kindQueues[kind];
      if (q.size === 0) continue;
      const oldestKey = q.keys().next().value;
      if (oldestKey === undefined) continue;
      const victim = q.get(oldestKey);
      q.delete(oldestKey);
      itemsByKey.delete(oldestKey);
      totalBytes = Math.max(0, totalBytes - (victim ? victim.byteSize : 0));
      if (kind === 'alarm' || kind === 'audit') {
        droppedCriticalCount += 1;
      } else {
        droppedTelemetryCount += 1;
      }
      return true;
    }
    return false;
  }

  function enqueue(rawItem) {
    if (!rawItem || typeof rawItem !== 'object') {
      throw new TypeError('Spool item must be an object');
    }
    const idempotencyKey = typeof rawItem.idempotencyKey === 'string'
      ? rawItem.idempotencyKey.trim()
      : '';
    if (!idempotencyKey) {
      throw new TypeError('Spool item requires a non-empty idempotencyKey');
    }
    const lane = rawItem.lane ?? 'live';
    if (!VALID_LANES.has(lane)) {
      throw new TypeError(`Invalid spool lane "${lane}"; expected "live" or "backfill"`);
    }
    const kind = rawItem.kind ?? 'telemetry';
    if (!VALID_KINDS.has(kind)) {
      throw new TypeError(`Invalid spool kind "${kind}"; expected telemetry, alarm, audit, or event`);
    }
    const sourceTimestampMs = Number(rawItem.sourceTimestampMs);
    if (!Number.isFinite(sourceTimestampMs)) {
      throw new TypeError('Spool item requires a finite sourceTimestampMs');
    }

    if (itemsByKey.has(idempotencyKey)) {
      return { accepted: false, duplicate: true, evicted: 0 };
    }

    const byteSize = Number.isFinite(rawItem.byteSize) && rawItem.byteSize > 0
      ? Math.trunc(rawItem.byteSize)
      : Math.max(1, estimateByteSize(rawItem.payload));

    if (byteSize > maxBufferBytes) {
      if (kind === 'alarm' || kind === 'audit') {
        droppedCriticalCount += 1;
      } else {
        droppedTelemetryCount += 1;
      }
      return { accepted: false, duplicate: false, evicted: 0, reason: 'item_exceeds_max_buffer_bytes' };
    }

    sequence += 1;
    const stored = {
      idempotencyKey,
      lane,
      kind,
      sourceTimestampMs,
      sourceNodeId: typeof rawItem.sourceNodeId === 'string' ? rawItem.sourceNodeId : '',
      payload: rawItem.payload ?? null,
      byteSize,
      _seq: sequence,
    };

    itemsByKey.set(idempotencyKey, stored);
    kindQueues[kind].set(idempotencyKey, stored);
    totalBytes += byteSize;

    let evicted = 0;
    while (itemsByKey.size > maxItems || totalBytes > maxBufferBytes) {
      if (!evictOne()) break;
      evicted += 1;
    }

    const stillStored = itemsByKey.has(idempotencyKey);
    return { accepted: stillStored, duplicate: false, evicted };
  }

  function sortChronological(list) {
    return list.sort((a, b) => a.sourceTimestampMs - b.sourceTimestampMs || a._seq - b._seq);
  }

  function stripInternal(item) {
    return {
      idempotencyKey: item.idempotencyKey,
      lane: item.lane,
      kind: item.kind,
      sourceTimestampMs: item.sourceTimestampMs,
      sourceNodeId: item.sourceNodeId,
      payload: item.payload,
      byteSize: item.byteSize,
    };
  }

  function peekBatch(maxCount = 200) {
    const limit = Number.isInteger(maxCount) && maxCount > 0 ? maxCount : 200;
    const live = [];
    const backfill = [];

    for (const item of itemsByKey.values()) {
      if (item.lane === 'live') live.push(item);
      else backfill.push(item);
    }

    sortChronological(live);
    sortChronological(backfill);

    const out = [];
    for (const item of live) {
      if (out.length >= limit) break;
      out.push(stripInternal(item));
    }
    for (const item of backfill) {
      if (out.length >= limit) break;
      out.push(stripInternal(item));
    }
    return out;
  }

  function ackBatch(keys) {
    if (!keys) return 0;
    const iterable = keys instanceof Set || Array.isArray(keys) ? keys : [keys];
    let removed = 0;
    for (const key of iterable) {
      const existing = itemsByKey.get(key);
      if (existing) {
        itemsByKey.delete(key);
        kindQueues[existing.kind].delete(key);
        totalBytes = Math.max(0, totalBytes - existing.byteSize);
        removed += 1;
      }
    }
    return removed;
  }

  function stats() {
    let liveCount = 0;
    let backfillCount = 0;
    let alarmCount = 0;
    let oldestTimestampMs = null;

    for (const item of itemsByKey.values()) {
      if (item.lane === 'live') liveCount += 1;
      else backfillCount += 1;
      if (item.kind === 'alarm') alarmCount += 1;
      if (oldestTimestampMs === null || item.sourceTimestampMs < oldestTimestampMs) {
        oldestTimestampMs = item.sourceTimestampMs;
      }
    }

    return {
      totalItems: itemsByKey.size,
      totalBytes,
      liveCount,
      backfillCount,
      alarmCount,
      droppedTelemetryCount,
      droppedCriticalCount,
      oldestTimestampMs,
    };
  }

  return {
    enqueue,
    peekBatch,
    ackBatch,
    stats,
    has: (key) => itemsByKey.has(key),
    size: () => itemsByKey.size,
    clear: () => {
      itemsByKey.clear();
      for (const kind of EVICTION_ORDER) {
        kindQueues[kind].clear();
      }
      totalBytes = 0;
    },
  };
}
