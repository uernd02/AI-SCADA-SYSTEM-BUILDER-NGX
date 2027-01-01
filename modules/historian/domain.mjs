// Pure domain logic for the Historian feature module.
// STRICTLY PURE: zero DB, zero HTTP, zero fs, zero cross-module imports.

export const NUMERIC_DATA_TYPES = Object.freeze(
  new Set(['uint16', 'int16', 'uint32', 'int32', 'float32', 'float64', 'number'])
);

export const VALID_RECORDING_MODES = Object.freeze(
  new Set(['ALL', 'ALL_NUMERIC', 'SELECTED'])
);

export const DEFAULT_HISTORIAN_CONFIG = Object.freeze({
  enabled: true,
  intervalMs: 5000,
  covDeadband: 0,
  retentionDays: 90,
  mode: 'ALL',
  tags: Object.freeze([]),
});

export const CSV_COLUMNS = Object.freeze([
  'timestamp_iso',
  'ts_ms',
  'tag_name',
  'device_id',
  'value',
  'quality',
  'source',
]);

/**
 * Deduplicate and trim an array of tag names with zero artificial cap.
 *
 * @param {unknown} list
 * @returns {string[]}
 */
export function dedupeTagNames(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/**
 * Normalize raw historian configuration into a canonical shape.
 * Supports both module config shape ({ mode, tags: [] }) and feature-store shape ({ tags: 'ALL' | 'ALL_NUMERIC' | string[] }).
 *
 * @param {Record<string, any> | null | undefined} raw
 */
export function normalizeHistorianConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};

  const enabled = src.enabled === undefined ? true : Boolean(src.enabled);

  const rawInterval = Number(src.intervalMs ?? src.interval_ms);
  const intervalMs = Number.isFinite(rawInterval) && rawInterval >= 250
    ? Math.floor(rawInterval)
    : DEFAULT_HISTORIAN_CONFIG.intervalMs;

  const rawDeadband = Number(src.covDeadband ?? src.cov_deadband);
  const covDeadband = Number.isFinite(rawDeadband) && rawDeadband >= 0
    ? rawDeadband
    : DEFAULT_HISTORIAN_CONFIG.covDeadband;

  const rawRetention = Number(src.retentionDays ?? src.retention_days);
  const retentionDays = Number.isFinite(rawRetention) && rawRetention >= 1
    ? Math.floor(rawRetention)
    : DEFAULT_HISTORIAN_CONFIG.retentionDays;

  let mode = typeof src.mode === 'string' ? src.mode.trim().toUpperCase() : '';
  let tags = [];

  if (Array.isArray(src.tags)) {
    tags = dedupeTagNames(src.tags);
    if (!VALID_RECORDING_MODES.has(mode)) {
      mode = 'SELECTED';
    }
  } else if (src.tags === 'ALL' || src.tags === 'ALL_NUMERIC') {
    if (!VALID_RECORDING_MODES.has(mode)) {
      mode = src.tags;
    }
    tags = [];
  } else {
    if (!VALID_RECORDING_MODES.has(mode)) {
      mode = DEFAULT_HISTORIAN_CONFIG.mode;
    }
    tags = [];
  }

  return {
    enabled,
    intervalMs,
    covDeadband,
    retentionDays,
    mode,
    tags,
  };
}

/**
 * Normalize a raw telemetry quality string into an uppercase industrial quality token.
 *
 * @param {unknown} quality
 * @returns {string}
 */
export function normalizeQuality(quality) {
  const q = String(quality || 'DISCONNECTED').trim().toUpperCase();
  return q || 'DISCONNECTED';
}

/**
 * Extract numeric and text representations honestly from a tag sample.
 * Never fabricates numeric readings when quality is DISCONNECTED or value is null/undefined.
 *
 * @param {unknown} value
 * @param {string} quality
 * @returns {{ valueNum: number | null, valueText: string | null }}
 */
export function normalizeSampleValue(value, quality) {
  const q = normalizeQuality(quality);
  if (q === 'DISCONNECTED' || value === null || value === undefined) {
    return { valueNum: null, valueText: null };
  }

  if (typeof value === 'number') {
    if (Number.isFinite(value)) {
      return { valueNum: value, valueText: null };
    }
    return { valueNum: null, valueText: null };
  }

  if (typeof value === 'boolean') {
    return { valueNum: value ? 1 : 0, valueText: value ? 'true' : 'false' };
  }

  const text = String(value);
  const trimmed = text.trim();
  if (trimmed !== '') {
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed)) {
      return { valueNum: parsed, valueText: null };
    }
  }

  return { valueNum: null, valueText: text };
}

/**
 * Determine whether a tag from a telemetry frame is eligible for recording under the active config.
 *
 * @param {Record<string, any>} tagEntry
 * @param {{ enabled: boolean, mode: string, tags: string[] }} config
 * @param {Set<string> | null} [selectedSet]
 * @returns {boolean}
 */
export function isTagEligibleForHistorian(tagEntry, config, selectedSet = null) {
  if (!tagEntry || typeof tagEntry.tag !== 'string' || !tagEntry.tag.trim()) return false;
  if (!config || config.enabled !== true) return false;
  if (tagEntry.access === 'write') return false;

  if (config.mode === 'ALL') {
    return true;
  }

  if (config.mode === 'ALL_NUMERIC') {
    const dt = String(tagEntry.dataType || tagEntry.type || '').toLowerCase();
    if (NUMERIC_DATA_TYPES.has(dt)) return true;
    return typeof tagEntry.value === 'number' && Number.isFinite(tagEntry.value);
  }

  if (config.mode === 'SELECTED') {
    if (selectedSet instanceof Set) {
      return selectedSet.has(tagEntry.tag);
    }
    return Array.isArray(config.tags) && config.tags.includes(tagEntry.tag);
  }

  return false;
}

/**
 * Pure Change-of-Value (COV) / deadband recording decision.
 *
 * Rules:
 * 1. First sample for a tag -> always record.
 * 2. Quality change (e.g. GOOD <-> BAD / DISCONNECTED / STALE) -> always record immediately.
 * 3. Elapsed time >= intervalMs AND (covDeadband === 0 || |delta| >= covDeadband) -> record.
 * 4. For non-numeric samples with covDeadband > 0, record on value change once elapsed >= intervalMs.
 *
 * @param {{ tsMs: number, valueNum: number | null, valueText: string | null, quality: string } | null | undefined} prev
 * @param {{ tsMs: number, valueNum: number | null, valueText: string | null, quality: string } | null | undefined} next
 * @param {{ intervalMs?: number, covDeadband?: number }} [options]
 * @returns {boolean}
 */
export function shouldRecordSample(prev, next, { intervalMs = 5000, covDeadband = 0 } = {}) {
  if (!next || typeof next !== 'object') return false;
  if (!prev || typeof prev !== 'object') return true;

  const prevQuality = normalizeQuality(prev.quality);
  const nextQuality = normalizeQuality(next.quality);

  // Always record quality transitions immediately (GOOD <-> BAD / DISCONNECTED / STALE)
  if (prevQuality !== nextQuality) {
    return true;
  }

  const effInterval = Number.isFinite(Number(intervalMs)) && Number(intervalMs) >= 0
    ? Number(intervalMs)
    : 5000;
  const effDeadband = Number.isFinite(Number(covDeadband)) && Number(covDeadband) >= 0
    ? Number(covDeadband)
    : 0;

  const elapsed = Number(next.tsMs) - Number(prev.tsMs);
  if (!Number.isFinite(elapsed) || elapsed < effInterval) {
    return false;
  }

  if (effDeadband === 0) {
    return true;
  }

  const prevNum = prev.valueNum;
  const nextNum = next.valueNum;
  if (
    typeof prevNum === 'number' && Number.isFinite(prevNum) &&
    typeof nextNum === 'number' && Number.isFinite(nextNum)
  ) {
    return Math.abs(nextNum - prevNum) >= effDeadband;
  }

  // Fallback for boolean/string/null comparisons when deadband > 0
  return prevNum !== nextNum || prev.valueText !== next.valueText;
}

/**
 * Compute 1-minute rollup bucket start timestamp in epoch ms.
 *
 * @param {number} tsMs
 * @returns {number}
 */
export function computeMinuteBucketMs(tsMs) {
  const n = Number(tsMs);
  if (!Number.isFinite(n)) return 0;
  return Math.floor(n / 60_000) * 60_000;
}

/**
 * Compute retention cutoff timestamp in epoch ms.
 *
 * @param {number} retentionDays
 * @param {number} [nowMs]
 * @returns {number}
 */
export function computeRetentionCutoffMs(retentionDays, nowMs = Date.now()) {
  const days = Number.isFinite(Number(retentionDays)) && Number(retentionDays) >= 1
    ? Math.floor(Number(retentionDays))
    : DEFAULT_HISTORIAN_CONFIG.retentionDays;
  return nowMs - days * 86_400_000;
}

/**
 * Pure SQLite historian storage estimator (including B-tree index overhead).
 *
 * @param {{ tagCount?: number, intervalMs?: number, retentionDays?: number, bytesPerSample?: number }} [params]
 */
export function estimateStorageMb({
  tagCount = 0,
  intervalMs = 5000,
  retentionDays = 90,
  bytesPerSample = 72,
} = {}) {
  const tags = Math.max(0, Number.isFinite(Number(tagCount)) ? Math.floor(Number(tagCount)) : 0);
  const interval = Math.max(250, Number.isFinite(Number(intervalMs)) ? Number(intervalMs) : 5000);
  const days = Math.max(1, Number.isFinite(Number(retentionDays)) ? Math.floor(Number(retentionDays)) : 90);
  const rowBytes = Math.max(16, Number.isFinite(Number(bytesPerSample)) ? Number(bytesPerSample) : 72);

  const samplesPerTagPerDay = 86_400_000 / interval;
  const samplesPerDay = Math.round(tags * samplesPerTagPerDay);
  const totalSamples = Math.round(tags * samplesPerTagPerDay * days);
  const totalBytes = totalSamples * rowBytes;
  const estimatedMb = Number((totalBytes / (1024 * 1024)).toFixed(2));
  const estimatedGb = Number((estimatedMb / 1024).toFixed(3));

  return {
    tagCount: tags,
    intervalMs: interval,
    retentionDays: days,
    bytesPerSample: rowBytes,
    samplesPerDay,
    totalSamples,
    estimatedMb,
    estimatedGb,
  };
}

/**
 * Parse a timestamp query parameter (epoch ms or ISO string) into a finite epoch ms number or null.
 *
 * @param {unknown} value
 * @returns {number | null}
 */
export function parseTimestampMs(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? Math.floor(value) : null;
  }
  const str = String(value).trim();
  if (!str) return null;
  if (/^-?\d+(?:\.\d+)?$/.test(str)) {
    const n = Number(str);
    return Number.isFinite(n) ? Math.floor(n) : null;
  }
  const parsed = Date.parse(str);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Escape a CSV cell safely with spreadsheet formula-injection neutralization (=, +, -, @, tab, CR).
 * Pure signed numeric values (-12.5, +4) are preserved safely without quote-prefixing.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function escapeCsvCell(value) {
  if (value === null || value === undefined) return '""';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? `"${String(value)}"` : '""';
  }
  let text = String(value);
  const trimmed = text.trimStart();
  const isPureSignedNumber = /^[+-]?\d+(?:\.\d+)?$/.test(trimmed);
  if (!isPureSignedNumber && (/^[=+\-@\t\r]/.test(text) || /^[=+\-@]/.test(trimmed))) {
    text = `'${text}`;
  }
  return `"${text.replace(/"/g, '""')}"`;
}

/**
 * Build CSV header line.
 *
 * @returns {string}
 */
export function buildCsvHeader() {
  return CSV_COLUMNS.map(escapeCsvCell).join(',');
}

/**
 * Build a formula-safe CSV row for a single historian sample.
 *
 * @param {{ tsMs?: number, ts_ms?: number, tagName?: string, tag_name?: string, deviceId?: string | null, device_id?: string | null, valueNum?: number | null, value_num?: number | null, valueText?: string | null, value_text?: string | null, quality?: string, source?: string }} sample
 * @returns {string}
 */
export function buildCsvRow(sample) {
  const tsMs = Number(sample?.tsMs ?? sample?.ts_ms ?? 0);
  const iso = Number.isFinite(tsMs) && tsMs > 0 ? new Date(tsMs).toISOString() : '';
  const tagName = sample?.tagName ?? sample?.tag_name ?? '';
  const deviceId = sample?.deviceId ?? sample?.device_id ?? '';
  const valueNum = sample?.valueNum !== undefined ? sample.valueNum : sample?.value_num;
  const valueText = sample?.valueText !== undefined ? sample.valueText : sample?.value_text;
  const displayValue = valueText !== null && valueText !== undefined
    ? valueText
    : (valueNum !== null && valueNum !== undefined ? valueNum : '');
  const quality = sample?.quality ?? '';
  const source = sample?.source ?? '';

  return [
    escapeCsvCell(iso),
    escapeCsvCell(Number.isFinite(tsMs) ? tsMs : ''),
    escapeCsvCell(tagName),
    escapeCsvCell(deviceId),
    escapeCsvCell(displayValue),
    escapeCsvCell(quality),
    escapeCsvCell(source),
  ].join(',');
}
