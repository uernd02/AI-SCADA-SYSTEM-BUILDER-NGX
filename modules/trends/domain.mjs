// Pure domain logic for the Trends feature module.
// STRICTLY PURE: zero DB, zero HTTP, zero fs, zero cross-module imports.

export const RANGE_DURATION_MS = Object.freeze({
  'realtime': 60_000,
  '5m': 5 * 60_000,
  '15m': 15 * 60_000,
  '30m': 30 * 60_000,
  '1h': 60 * 60_000,
  '6h': 6 * 60 * 60_000,
  '12h': 12 * 60 * 60_000,
  '24h': 24 * 60 * 60_000,
  '7d': 7 * 24 * 60 * 60_000,
  '30d': 30 * 24 * 60 * 60_000,
  '90d': 90 * 24 * 60 * 60_000,
});

export const ROLLUP_THRESHOLD_SPAN_MS = 7 * 24 * 60 * 60_000;
export const ROLLUP_THRESHOLD_RAW_COUNT = 50_000;

export const TRENDABLE_DATA_TYPES = Object.freeze(
  new Set([
    'uint16',
    'int16',
    'uint32',
    'int32',
    'float32',
    'float64',
    'number',
    'bool',
    'boolean',
    'bit',
    'coil',
    'discrete',
  ])
);

export const NUMERIC_ONLY_TYPES = Object.freeze(
  new Set(['uint16', 'int16', 'uint32', 'int32', 'float32', 'float64', 'number'])
);

export const DISCRETE_DATA_TYPES = Object.freeze(
  new Set(['bool', 'boolean', 'bit', 'coil', 'discrete'])
);

export const VALID_TREND_MODES = Object.freeze(new Set(['single', 'multi']));
export const VALID_MULTI_LAYOUTS = Object.freeze(new Set(['auto', 'stacked', 'multi-y', 'normalized']));
export const VALID_CHART_TYPES = Object.freeze(new Set(['line', 'bar', 'pie', 'dot']));

/**
 * Parse an ISO string or numeric epoch timestamp into finite integer epoch ms (or null).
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
 * Resolve a trend query time range into exact [fromMs, toMs] bounds.
 * Supports: 5m, 15m, 30m, 1h, 6h, 12h, 24h, 7d, 30d, 90d, custom.
 *
 * @param {string | null | undefined} rangeKey
 * @param {unknown} from
 * @param {unknown} to
 * @param {number} [nowMs]
 */
export function resolveRangeMs(rangeKey = '1h', from = null, to = null, nowMs = Date.now()) {
  const key = String(rangeKey || '1h').trim().toLowerCase();
  const parsedFrom = parseTimestampMs(from);
  const parsedTo = parseTimestampMs(to);

  if (key === 'custom' || (parsedFrom !== null && parsedTo !== null)) {
    let fromMs = parsedFrom !== null ? parsedFrom : (nowMs - RANGE_DURATION_MS['1h']);
    let toMs = parsedTo !== null ? parsedTo : nowMs;
    if (fromMs > toMs) {
      const tmp = fromMs;
      fromMs = toMs;
      toMs = tmp;
    }
    if (fromMs === toMs) {
      fromMs = toMs - 60_000;
    }
    return {
      rangeKey: 'custom',
      fromMs,
      toMs,
      spanMs: toMs - fromMs,
    };
  }

  const effectiveKey = Object.prototype.hasOwnProperty.call(RANGE_DURATION_MS, key) ? key : '1h';
  const durationMs = RANGE_DURATION_MS[effectiveKey];
  const toMs = parsedTo !== null ? parsedTo : nowMs;
  const fromMs = toMs - durationMs;

  return {
    rangeKey: effectiveKey,
    fromMs,
    toMs,
    spanMs: durationMs,
  };
}

/**
 * Normalize a raw value to a finite chartable number or null.
 * Never fabricates numeric readings when quality is DISCONNECTED or value is null/undefined.
 *
 * @param {unknown} value
 * @param {string} quality
 * @returns {number | null}
 */
export function toChartNumericValue(value, quality) {
  const q = String(quality || 'DISCONNECTED').toUpperCase();
  if (q === 'DISCONNECTED' || value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  const trimmed = String(value).trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Check if a tag metadata entry represents a numeric or boolean trendable tag.
 *
 * @param {Record<string, any>} tagMeta
 * @returns {boolean}
 */
export function isTrendableTag(tagMeta) {
  if (!tagMeta || typeof tagMeta !== 'object') return false;
  if (tagMeta.access === 'write') return false;
  const dt = String(tagMeta.dataType || tagMeta.type || '').toLowerCase();
  if (TRENDABLE_DATA_TYPES.has(dt)) return true;
  if (typeof tagMeta.value === 'number' && Number.isFinite(tagMeta.value)) return true;
  if (typeof tagMeta.value === 'boolean') return true;
  return false;
}

/**
 * Check if a tag metadata entry is strictly numeric (used by "Select All Numeric").
 *
 * @param {Record<string, any>} tagMeta
 * @returns {boolean}
 */
export function isNumericTag(tagMeta) {
  if (!tagMeta || typeof tagMeta !== 'object') return false;
  if (tagMeta.access === 'write') return false;
  const dt = String(tagMeta.dataType || tagMeta.type || '').toLowerCase();
  if (NUMERIC_ONLY_TYPES.has(dt)) return true;
  return typeof tagMeta.value === 'number' && Number.isFinite(tagMeta.value);
}

/**
 * Check if a tag represents a discrete / boolean signal (rendered stepped, not linearly interpolated).
 *
 * @param {Record<string, any>} tagMeta
 * @returns {boolean}
 */
export function isDiscreteTag(tagMeta) {
  if (!tagMeta || typeof tagMeta !== 'object') return false;
  const dt = String(tagMeta.dataType || tagMeta.type || '').toLowerCase();
  if (DISCRETE_DATA_TYPES.has(dt)) return true;
  return typeof tagMeta.value === 'boolean';
}

/**
 * Merge SQLite historical points with in-memory live ring buffer points within [fromMs, toMs].
 * Sorted strictly ascending by tsMs; deduplicates identical timestamps preferring live precision.
 *
 * @param {Array<{ tsMs: number, value: number | null, quality: string, source?: string }>} historicalPoints
 * @param {Array<{ tsMs: number, value: number | null, quality: string, source?: string }>} livePoints
 * @param {{ fromMs: number, toMs: number }} bounds
 */
export function mergeHistoricalAndLivePoints(historicalPoints, livePoints, { fromMs, toMs }) {
  const byTs = new Map();

  if (Array.isArray(historicalPoints)) {
    for (const pt of historicalPoints) {
      if (!pt || !Number.isFinite(pt.tsMs)) continue;
      if (pt.tsMs < fromMs || pt.tsMs > toMs) continue;
      byTs.set(pt.tsMs, {
        tsMs: pt.tsMs,
        value: pt.value !== undefined && pt.value !== null && Number.isFinite(Number(pt.value))
          ? Number(pt.value)
          : null,
        quality: String(pt.quality || 'DISCONNECTED').toUpperCase(),
        source: pt.source || 'historian',
      });
    }
  }

  if (Array.isArray(livePoints)) {
    for (const pt of livePoints) {
      if (!pt || !Number.isFinite(pt.tsMs)) continue;
      if (pt.tsMs < fromMs || pt.tsMs > toMs) continue;
      byTs.set(pt.tsMs, {
        tsMs: pt.tsMs,
        value: pt.value !== undefined && pt.value !== null && Number.isFinite(Number(pt.value))
          ? Number(pt.value)
          : null,
        quality: String(pt.quality || 'DISCONNECTED').toUpperCase(),
        source: pt.source || 'live',
      });
    }
  }

  return [...byTs.values()].sort((a, b) => a.tsMs - b.tsMs);
}

function isGapPoint(pt) {
  if (!pt) return true;
  const q = String(pt.quality || '').toUpperCase();
  return q === 'DISCONNECTED' || q === 'BAD' || pt.value === null || !Number.isFinite(pt.value);
}

/**
 * Pure Min-Max Bucket Downsampler preserving exact local peaks & valleys (never hides alarm spikes!)
 * and preserving quality/disconnect gap transitions so offline periods are never falsely interpolated.
 *
 * @param {Array<{ tsMs: number, value: number | null, quality: string, source?: string }>} points
 * @param {number} [maxPoints=1000]
 * @returns {{ points: Array<{ tsMs: number, value: number | null, quality: string, source?: string }>, totalRawPoints: number, returnedPoints: number, downsampled: boolean, algorithm: string }}
 */
export function downsampleSeries(points, maxPoints = 1000) {
  const src = Array.isArray(points) ? points : [];
  const totalRawPoints = src.length;
  const limit = Number.isInteger(maxPoints) && maxPoints >= 4
    ? maxPoints
    : Math.max(4, Math.floor(Number(maxPoints) || 1000));

  if (totalRawPoints <= limit) {
    return {
      points: src,
      totalRawPoints,
      returnedPoints: totalRawPoints,
      downsampled: false,
      algorithm: 'raw',
    };
  }

  // Reserve slot for first point, last point, and up to 2 points (min, max) per interior bucket.
  // If a bucket contains a gap point (DISCONNECTED/BAD/null), emit the gap marker as well while respecting budget.
  const interiorStart = 1;
  const interiorEnd = totalRawPoints - 1;
  const interiorCount = interiorEnd - interiorStart;

  // Each bucket can emit up to 2 points (min & max) or 1 gap + extrema; allocate buckets conservatively so output <= limit.
  const bucketCount = Math.max(1, Math.floor((limit - 2) / 2));
  const bucketSize = interiorCount / bucketCount;

  const sampled = [src[0]];

  for (let b = 0; b < bucketCount; b++) {
    const startIdx = interiorStart + Math.floor(b * bucketSize);
    const endIdx = b === bucketCount - 1
      ? interiorEnd
      : Math.min(interiorEnd, interiorStart + Math.floor((b + 1) * bucketSize));

    if (startIdx >= endIdx) continue;

    let minPt = null;
    let maxPt = null;
    let firstGapPt = null;

    for (let i = startIdx; i < endIdx; i++) {
      const pt = src[i];
      if (isGapPoint(pt)) {
        if (!firstGapPt) firstGapPt = pt;
        continue;
      }
      if (!minPt || pt.value < minPt.value) minPt = pt;
      if (!maxPt || pt.value > maxPt.value) maxPt = pt;
    }

    const candidates = [];
    if (minPt) candidates.push(minPt);
    if (maxPt && maxPt !== minPt) candidates.push(maxPt);
    if (firstGapPt && candidates.length < 2) {
      candidates.push(firstGapPt);
    } else if (firstGapPt && candidates.length === 2 && sampled.length + 3 < limit) {
      // Preserve gap marker alongside peaks when budget permits
      candidates.push(firstGapPt);
    }

    candidates.sort((a, bPt) => a.tsMs - bPt.tsMs);
    for (const c of candidates) {
      if (sampled[sampled.length - 1] !== c) {
        sampled.push(c);
      }
    }
  }

  const lastPt = src[totalRawPoints - 1];
  if (sampled[sampled.length - 1] !== lastPt) {
    sampled.push(lastPt);
  }

  // Final safety cap in case gap markers nudged length slightly above limit
  let finalPoints = sampled;
  if (finalPoints.length > limit) {
    const trimmed = [finalPoints[0]];
    const step = (finalPoints.length - 2) / Math.max(1, limit - 2);
    for (let i = 0; i < limit - 2; i++) {
      const idx = 1 + Math.floor(i * step);
      trimmed.push(finalPoints[idx]);
    }
    trimmed.push(finalPoints[finalPoints.length - 1]);
    finalPoints = trimmed;
  }

  return {
    points: finalPoints,
    totalRawPoints,
    returnedPoints: finalPoints.length,
    downsampled: true,
    algorithm: 'min-max-bucket',
  };
}

/**
 * Compute exact statistical summary over a raw series (before downsampling).
 *
 * @param {Array<{ tsMs: number, value: number | null, quality: string }>} points
 */
export function computeSeriesStats(points) {
  const src = Array.isArray(points) ? points : [];
  const count = src.length;
  if (count === 0) {
    return {
      count: 0,
      validCount: 0,
      min: null,
      max: null,
      avg: null,
      stdDev: null,
      delta: null,
      goodPct: 0,
      latest: null,
      latestQuality: null,
      latestTsMs: null,
      firstTs: null,
      lastTs: null,
      gapCount: 0,
    };
  }

  let validCount = 0;
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  let gapCount = 0;
  let firstValidVal = null;
  let lastValidVal = null;

  for (const pt of src) {
    if (isGapPoint(pt)) {
      gapCount++;
      continue;
    }
    const v = Number(pt.value);
    validCount++;
    if (firstValidVal === null) firstValidVal = v;
    lastValidVal = v;
    if (v < min) min = v;
    if (v > max) max = v;
    sum += v;
  }

  const avgRaw = validCount > 0 ? sum / validCount : null;
  let stdDev = null;
  if (validCount > 1 && avgRaw !== null) {
    let sqSum = 0;
    for (const pt of src) {
      if (isGapPoint(pt)) continue;
      const diff = Number(pt.value) - avgRaw;
      sqSum += diff * diff;
    }
    stdDev = Number(Math.sqrt(sqSum / validCount).toFixed(4));
  } else if (validCount === 1) {
    stdDev = 0;
  }

  const delta = firstValidVal !== null && lastValidVal !== null
    ? Number((lastValidVal - firstValidVal).toFixed(4))
    : null;
  const goodPct = count > 0 ? Number(((validCount / count) * 100).toFixed(1)) : 0;

  const first = src[0];
  const last = src[count - 1];

  return {
    count,
    validCount,
    min: validCount > 0 ? min : null,
    max: validCount > 0 ? max : null,
    avg: avgRaw !== null ? Number(avgRaw.toFixed(4)) : null,
    stdDev,
    delta,
    goodPct,
    latest: last && !isGapPoint(last) ? Number(last.value) : null,
    latestQuality: last ? String(last.quality || 'DISCONNECTED').toUpperCase() : null,
    latestTsMs: last ? Number(last.tsMs) : null,
    firstTs: first ? Number(first.tsMs) : null,
    lastTs: last ? Number(last.tsMs) : null,
    gapCount,
  };
}

/**
 * Normalize a saved trend view mode ('single' | 'multi').
 *
 * @param {unknown} raw
 * @param {number} [tagCount]
 * @returns {'single' | 'multi'}
 */
export function normalizeTrendMode(raw, tagCount = 2) {
  const s = String(raw || '').trim().toLowerCase();
  if (VALID_TREND_MODES.has(s)) return /** @type {'single' | 'multi'} */ (s);
  return tagCount === 1 ? 'single' : 'multi';
}

/**
 * Normalize mode-specific saved view configuration safely.
 *
 * @param {unknown} raw
 * @param {'single' | 'multi'} mode
 */
export function normalizeViewConfig(raw, mode = 'multi') {
  const src = raw && typeof raw === 'object' ? raw : {};
  const rawLayout = String(src.layout || '').trim().toLowerCase();
  const layout = VALID_MULTI_LAYOUTS.has(rawLayout)
    ? rawLayout
    : (mode === 'single' ? 'auto' : 'stacked');
  const rawChartType = String(src.chartType || '').trim().toLowerCase();
  const chartType = VALID_CHART_TYPES.has(rawChartType) ? rawChartType : 'line';

  const deviceId = typeof src.deviceId === 'string' ? src.deviceId.trim().slice(0, 120) : '';
  const yMinRaw = src.yMin !== undefined && src.yMin !== null && src.yMin !== '' ? Number(src.yMin) : null;
  const yMaxRaw = src.yMax !== undefined && src.yMax !== null && src.yMax !== '' ? Number(src.yMax) : null;
  let yMin = yMinRaw !== null && Number.isFinite(yMinRaw) ? yMinRaw : null;
  let yMax = yMaxRaw !== null && Number.isFinite(yMaxRaw) ? yMaxRaw : null;
  if (yMin !== null && yMax !== null && yMin >= yMax) {
    yMin = null;
    yMax = null;
  }

  return {
    layout,
    chartType,
    deviceId,
    yMin,
    yMax,
    showAlarms: src.showAlarms !== false,
    showAlarmBands: src.showAlarmBands !== false,
  };
}

/**
 * Convert an ISA-18.2 alarm rule record into normalized horizontal limit band(s) for trend overlay.
 * Strictly pure; ignores non-numeric or malformed rules cleanly.
 *
 * @param {Record<string, any>} rule
 * @returns {Array<{ ruleId: string, name: string, tagName: string, severity: string, direction: 'high' | 'low' | 'target', operator: string, value: number }>}
 */
export function normalizeAlarmRuleBands(rule) {
  if (!rule || typeof rule !== 'object') return [];
  const tagName = String(rule.tagName || rule.tag_name || '').trim();
  if (!tagName) return [];
  const op = String(rule.operator || '').trim().toLowerCase();
  const severity = String(rule.severity || 'high').trim().toUpperCase();
  const name = String(rule.name || `${severity} Limit`).trim().slice(0, 80);
  const ruleId = String(rule.id || '');

  let threshold = rule.threshold;
  if (threshold === undefined && typeof rule.threshold_json === 'string') {
    try {
      threshold = JSON.parse(rule.threshold_json);
    } catch {
      threshold = null;
    }
  }

  const out = [];
  const pushNum = (val, direction) => {
    const n = Number(val);
    if (val !== null && val !== undefined && val !== '' && Number.isFinite(n)) {
      out.push({ ruleId, name, tagName, severity, direction, operator: op, value: n });
    }
  };

  if (op === '>' || op === '>=' || op === 'gt' || op === 'gte' || op === 'high' || op === 'hh' || op === 'hi' || op === 'hihi') {
    pushNum(typeof threshold === 'object' && threshold !== null ? (threshold.value ?? threshold.high ?? threshold.max) : threshold, 'high');
  } else if (op === '<' || op === '<=' || op === 'lt' || op === 'lte' || op === 'low' || op === 'll' || op === 'lo' || op === 'lolo') {
    pushNum(typeof threshold === 'object' && threshold !== null ? (threshold.value ?? threshold.low ?? threshold.min) : threshold, 'low');
  } else if (op === 'between' || op === 'outside' || op === 'band' || op === 'range') {
    if (Array.isArray(threshold) && threshold.length >= 2) {
      pushNum(threshold[0], 'low');
      pushNum(threshold[1], 'high');
    } else if (threshold && typeof threshold === 'object') {
      pushNum(threshold.low ?? threshold.min, 'low');
      pushNum(threshold.high ?? threshold.max, 'high');
    }
  } else if (op === '==' || op === 'eq' || op === '!=') {
    pushNum(typeof threshold === 'object' && threshold !== null ? threshold.value : threshold, 'target');
  }

  return out;
}

/**
 * Formula-injection safe CSV cell escaping (neutralizes =, +, -, @, tab, CR while keeping signed numbers).
 *
 * @param {unknown} value
 * @returns {string}
 */
export function escapeTrendCsvCell(value) {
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
 * Build a formula-safe CSV string from one or more trend series payloads.
 *
 * @param {Array<Record<string, any>>} seriesList
 * @returns {string}
 */
export function buildTrendSeriesCsv(seriesList) {
  const header = ['timestamp_iso', 'ts_ms', 'device_name', 'device_id', 'tag_name', 'value', 'unit', 'quality', 'source']
    .map(escapeTrendCsvCell)
    .join(',');
  const lines = [header];
  for (const s of Array.isArray(seriesList) ? seriesList : []) {
    const pts = Array.isArray(s?.points) ? s.points : [];
    for (const pt of pts) {
      const tsMs = Number(pt?.tsMs);
      const iso = Number.isFinite(tsMs) && tsMs > 0 ? new Date(tsMs).toISOString() : '';
      lines.push([
        escapeTrendCsvCell(iso),
        escapeTrendCsvCell(Number.isFinite(tsMs) ? tsMs : ''),
        escapeTrendCsvCell(s.deviceName || ''),
        escapeTrendCsvCell(s.deviceId || ''),
        escapeTrendCsvCell(s.tag || ''),
        escapeTrendCsvCell(pt?.value !== null && pt?.value !== undefined ? pt.value : ''),
        escapeTrendCsvCell(s.unit || ''),
        escapeTrendCsvCell(pt?.quality || ''),
        escapeTrendCsvCell(pt?.source || s.source || ''),
      ].join(','));
    }
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

/**
 * Deduplicate and sanitize an array of requested tag names with zero artificial cap.
 *
 * @param {unknown} raw
 * @returns {string[]}
 */
export function normalizeTagList(raw) {
  let list = [];
  if (Array.isArray(raw)) {
    list = raw;
  } else if (typeof raw === 'string') {
    list = raw.split(',');
  }
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const trimmed = String(item || '').trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}
