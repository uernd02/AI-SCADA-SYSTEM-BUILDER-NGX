// Crash-Safe Disk-Backed Store-and-Forward Spool Adapter (NDJSON).
// Implements SpoolStoragePort using Node.js built-ins ONLY (node:fs/promises, node:path).
// Enforces strict path containment within dataDir, corruption-tolerant boot recovery,
// and atomic compaction via temp file + rename.

import fs from 'node:fs/promises';
import path from 'node:path';
import { createSpoolQueue } from '../domain/storeAndForward.mjs';

function sanitizeFileSegment(raw, fallback = 'default') {
  const cleaned = String(raw || '').replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^\.+/, '');
  return cleaned.slice(0, 64) || fallback;
}

function assertPathContained(baseDir, targetPath) {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(targetPath);
  const rel = path.relative(resolvedBase, resolvedTarget);
  if (!rel || rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Spool path "${targetPath}" escapes allowed dataDir "${resolvedBase}"`);
  }
  return resolvedTarget;
}

/**
 * Create a crash-safe NDJSON disk-backed Store-and-Forward spool implementing SpoolStoragePort.
 *
 * @param {{
 *   dataDir: string,
 *   fileName?: string,
 *   clusterId?: string,
 *   nodeId?: string,
 *   maxItems?: number,
 *   maxBufferBytes?: number,
 * }} options
 */
export function createFileSpoolAdapter({
  dataDir,
  fileName = null,
  clusterId = 'cluster',
  nodeId = 'node',
  maxItems = 50000,
  maxBufferBytes = 50 * 1024 * 1024,
} = {}) {
  if (typeof dataDir !== 'string' || !dataDir.trim()) {
    throw new Error('createFileSpoolAdapter requires a non-empty dataDir');
  }

  const baseDir = path.resolve(dataDir);
  const spoolDir = path.join(baseDir, 'redundancy-spool');
  const resolvedFileName = fileName
    ? String(fileName)
    : `${sanitizeFileSegment(clusterId, 'cluster')}_${sanitizeFileSegment(nodeId, 'node')}.ndjson`;

  const spoolFilePath = assertPathContained(
    baseDir,
    path.isAbsolute(resolvedFileName)
      ? resolvedFileName
      : path.join(spoolDir, resolvedFileName)
  );
  const spoolParentDir = path.dirname(spoolFilePath);

  const queue = createSpoolQueue({ maxItems, maxBufferBytes });
  let loaded = false;
  let loadPromise = null;
  let writeChain = Promise.resolve();
  let corruptedLinesSkipped = 0;
  let appendedLogEntries = 0;
  let tombstoneEntries = 0;
  let compactSeq = 0;
  let closed = false;

  const COMPACT_TOMBSTONE_THRESHOLD = 500;

  function serializeWrite(fn) {
    const next = writeChain.then(fn, fn);
    writeChain = next.catch(() => {});
    return next;
  }

  async function ensureLoaded() {
    if (loaded) return;
    if (loadPromise) return loadPromise;

    loadPromise = (async () => {
      await fs.mkdir(spoolParentDir, { recursive: true });
      let content = '';
      try {
        content = await fs.readFile(spoolFilePath, 'utf8');
      } catch (err) {
        if (err?.code === 'ENOENT') {
          loaded = true;
          return;
        }
        throw err;
      }

      const lines = content.split(/\r?\n/);
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        let parsed;
        try {
          parsed = JSON.parse(line);
        } catch {
          corruptedLinesSkipped += 1;
          continue;
        }
        if (!parsed || typeof parsed !== 'object') {
          corruptedLinesSkipped += 1;
          continue;
        }

        if (parsed.op === 'ack' && Array.isArray(parsed.keys)) {
          const removed = queue.ackBatch(parsed.keys);
          appendedLogEntries += 1;
          tombstoneEntries += Math.max(1, removed);
          continue;
        }

        const item = parsed.op === 'enqueue' && parsed.item ? parsed.item : parsed;
        try {
          queue.enqueue(item);
          appendedLogEntries += 1;
        } catch {
          corruptedLinesSkipped += 1;
        }
      }

      loaded = true;
    })();

    try {
      await loadPromise;
    } finally {
      loadPromise = null;
    }
  }

  async function compactFileLocked() {
    await fs.mkdir(spoolParentDir, { recursive: true });
    const allItems = queue.peekBatch(maxItems + 1000);
    const lines = allItems.map((item) => JSON.stringify({ op: 'enqueue', item }));
    const payload = lines.length > 0 ? `${lines.join('\n')}\n` : '';

    compactSeq += 1;
    const tmpPath = assertPathContained(
      baseDir,
      `${spoolFilePath}.tmp.${process.pid}.${compactSeq}`
    );

    let fh = null;
    try {
      fh = await fs.open(tmpPath, 'w');
      await fh.writeFile(payload, 'utf8');
      await fh.sync();
      await fh.close();
      fh = null;
      await fs.rename(tmpPath, spoolFilePath);
      appendedLogEntries = allItems.length;
      tombstoneEntries = 0;
    } catch (err) {
      if (fh) {
        try {
          await fh.close();
        } catch {
          // Ignore close errors
        }
      }
      // Clean up temp file if rename/fsync failed
      try {
        await fs.unlink(tmpPath);
      } catch {
        // Ignore cleanup errors
      }
      throw err;
    }
  }

  function validateRawItemForWrite(item) {
    if (!item || typeof item !== 'object') {
      throw new TypeError('Spool item must be an object');
    }
    const idempotencyKey = typeof item.idempotencyKey === 'string' ? item.idempotencyKey.trim() : '';
    if (!idempotencyKey) {
      throw new TypeError('Spool item requires a non-empty idempotencyKey');
    }
    const lane = item.lane ?? 'live';
    if (lane !== 'live' && lane !== 'backfill') {
      throw new TypeError(`Invalid spool lane "${lane}"; expected "live" or "backfill"`);
    }
    const kind = item.kind ?? 'telemetry';
    if (kind !== 'telemetry' && kind !== 'alarm' && kind !== 'audit' && kind !== 'event') {
      throw new TypeError(`Invalid spool kind "${kind}"; expected telemetry, alarm, audit, or event`);
    }
    const sourceTimestampMs = Number(item.sourceTimestampMs);
    if (!Number.isFinite(sourceTimestampMs)) {
      throw new TypeError('Spool item requires a finite sourceTimestampMs');
    }
    const normalizedRecord = {
      idempotencyKey,
      lane,
      kind,
      sourceTimestampMs,
      sourceNodeId: typeof item.sourceNodeId === 'string' ? item.sourceNodeId : '',
      payload: item.payload ?? null,
      ...(Number.isFinite(item.byteSize) && item.byteSize > 0
        ? { byteSize: Math.trunc(item.byteSize) }
        : {}),
    };
    const estBytes = normalizedRecord.byteSize
      ? normalizedRecord.byteSize
      : Math.max(1, Buffer.byteLength(JSON.stringify(normalizedRecord.payload ?? null), 'utf8'));
    return { normalizedRecord, estBytes };
  }

  async function enqueue(item) {
    if (closed) {
      return { accepted: false, duplicate: false, evicted: 0, reason: 'spool_closed' };
    }
    await ensureLoaded();

    return serializeWrite(async () => {
      const { normalizedRecord, estBytes } = validateRawItemForWrite(item);
      if (queue.has(normalizedRecord.idempotencyKey)) {
        return { accepted: false, duplicate: true, evicted: 0 };
      }
      if (estBytes > maxBufferBytes) {
        return queue.enqueue(normalizedRecord);
      }

      // Durability-first: append to disk BEFORE mutating in-memory queue so disk write failures never diverge state.
      await fs.mkdir(spoolParentDir, { recursive: true });
      await fs.appendFile(
        spoolFilePath,
        `${JSON.stringify({ op: 'enqueue', item: normalizedRecord })}\n`,
        'utf8'
      );
      appendedLogEntries += 1;

      const result = queue.enqueue(normalizedRecord);
      if (result.evicted > 0) {
        tombstoneEntries += result.evicted;
        if (
          tombstoneEntries >= COMPACT_TOMBSTONE_THRESHOLD ||
          (appendedLogEntries > 0 && tombstoneEntries >= appendedLogEntries / 2)
        ) {
          await compactFileLocked();
        }
      }

      return result;
    });
  }

  async function peekBatch(maxCount = 200) {
    await ensureLoaded();
    return queue.peekBatch(maxCount);
  }

  async function ackBatch(keys = []) {
    await ensureLoaded();
    const keyList = keys instanceof Set
      ? [...keys]
      : (Array.isArray(keys) ? keys : [keys]);

    return serializeWrite(async () => {
      const existingKeys = [];
      const seen = new Set();
      for (const k of keyList) {
        if (typeof k === 'string' && !seen.has(k) && queue.has(k)) {
          seen.add(k);
          existingKeys.push(k);
        }
      }
      if (existingKeys.length === 0) return 0;

      // Write compact tombstone line to disk BEFORE mutating memory (O(1) append instead of O(N) rewrite on every ack).
      await fs.mkdir(spoolParentDir, { recursive: true });
      await fs.appendFile(
        spoolFilePath,
        `${JSON.stringify({ op: 'ack', keys: existingKeys })}\n`,
        'utf8'
      );
      appendedLogEntries += 1;

      const removed = queue.ackBatch(existingKeys);
      tombstoneEntries += removed;

      // Compact ONLY when tombstones >= 500, tombstones >= 50% of total log lines, or queue is completely drained.
      if (
        queue.size() === 0 ||
        tombstoneEntries >= COMPACT_TOMBSTONE_THRESHOLD ||
        (appendedLogEntries > 0 && tombstoneEntries >= appendedLogEntries / 2)
      ) {
        await compactFileLocked();
      }
      return removed;
    });
  }

  async function stats() {
    await ensureLoaded();
    return {
      ...queue.stats(),
      corruptedLinesSkipped,
      spoolFileName: path.basename(spoolFilePath),
    };
  }

  async function close() {
    closed = true;
    await writeChain;
  }

  return {
    enqueue,
    peekBatch,
    ackBatch,
    stats,
    close,
    init: ensureLoaded,
    getSpoolFileName: () => path.basename(spoolFilePath),
  };
}
