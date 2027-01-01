// Pure isomorphic ISA-18.2 alarm history report filter, title, and filename helpers.
// STRICTLY PURE: zero DOM, zero Node built-ins, zero network, zero cross-module imports.

export const REPORT_FORMATS = Object.freeze(['csv', 'xlsx', 'pdf']);
export const MAX_REPORT_TITLE_LENGTH = 140;

const VALID_SEVERITIES = Object.freeze(new Set(['critical', 'high', 'medium', 'low']));
const VALID_ALARM_TYPES = Object.freeze(new Set(['discrete', 'analog', 'system', 'diagnostic']));

function normalizeAlarmTypeFilter(raw) {
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s || s === 'all') return '';
  if (s === 'digital' || s === 'bit' || s === 'bool' || s === 'boolean') return 'discrete';
  if (s === 'numeric' || s === 'limit') return 'analog';
  if (s === 'sys') return 'system';
  if (s === 'diag' || s === 'diagnostics') return 'diagnostic';
  return VALID_ALARM_TYPES.has(s) ? s : '';
}

function normalizeAlarmClassFilter(raw) {
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s || s === 'all') return '';
  return s;
}

/**
 * Parse a query/filter list parameter (array or comma-separated string).
 * Trims entries, drops empties, and deduplicates while preserving order.
 *
 * @param {unknown} raw
 * @returns {string[]}
 */
export function parseListParam(raw) {
  if (raw === null || raw === undefined) return [];
  const pieces = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (item === null || item === undefined) continue;
      for (const part of String(item).split(',')) {
        pieces.push(part);
      }
    }
  } else if (typeof raw === 'string') {
    for (const part of raw.split(',')) {
      pieces.push(part);
    }
  } else {
    pieces.push(String(raw));
  }

  const seen = new Set();
  const result = [];
  for (const piece of pieces) {
    const clean = piece.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    result.push(clean);
  }
  return result;
}

/**
 * Normalize display labels (like device names) without splitting commas inside array entries.
 *
 * @param {unknown} raw
 * @returns {string[]}
 */
function normalizeDisplayList(raw) {
  if (raw === null || raw === undefined) return [];
  const items = Array.isArray(raw)
    ? raw.map((v) => (v === null || v === undefined ? '' : String(v)))
    : typeof raw === 'string'
      ? raw.split(',')
      : [String(raw)];

  const seen = new Set();
  const out = [];
  for (const item of items) {
    const clean = item.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

/**
 * Validate calendar date bounds (year, 1-based month, 1-based day).
 *
 * @param {number} year
 * @param {number} month
 * @param {number} day
 * @returns {boolean}
 */
function isValidCalendarDate(year, month, day) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

/**
 * Parse a timestamp input into integer epoch milliseconds, or null if empty/invalid.
 * Accepts finite epoch ms numbers, numeric strings, Date instances, and ISO/datetime-local strings.
 *
 * @param {unknown} raw
 * @returns {number | null}
 */
export function parseTimestampMs(raw) {
  if (raw === null || raw === undefined || raw === '' || typeof raw === 'boolean') {
    return null;
  }

  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? Math.trunc(raw) : null;
  }

  if (raw instanceof Date) {
    const t = raw.getTime();
    return Number.isFinite(t) ? Math.trunc(t) : null;
  }

  if (typeof raw !== 'string') {
    return null;
  }

  const text = raw.trim();
  if (!text) return null;

  // Epoch milliseconds provided as numeric string (e.g. '1700000000000')
  if (/^[+-]?\d+(?:\.\d+)?$/.test(text)) {
    const num = Number(text);
    return Number.isFinite(num) ? Math.trunc(num) : null;
  }

  // ISO-8601 / HTML datetime-local string (e.g. '2026-12-29T10:30', '2026-12-29T10:30:00Z')
  const isoMatch = text.match(
    /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:?\d{2})?)?$/i
  );
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    if (!isValidCalendarDate(year, month, day)) return null;

    if (isoMatch[4] !== undefined) {
      const hour = Number(isoMatch[4]);
      const minute = Number(isoMatch[5]);
      const second = isoMatch[6] !== undefined ? Number(isoMatch[6]) : 0;
      if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
        return null;
      }
      if (isoMatch[8] && isoMatch[8].toUpperCase() !== 'Z') {
        const tzDigits = isoMatch[8].slice(1).replace(':', '');
        const tzH = Number(tzDigits.slice(0, 2));
        const tzM = Number(tzDigits.slice(2, 4));
        if (tzH > 23 || tzM > 59) return null;
      }
    }

    const normalizedIso = text.includes(' ') ? text.replace(' ', 'T') : text;
    const parsed = Date.parse(normalizedIso);
    return Number.isFinite(parsed) ? Math.trunc(parsed) : null;
  }

  // Strict RFC-2822 / HTTP-date format (avoids permissive V8 Date.parse quirks on garbage strings)
  if (/^(?:[A-Za-z]{3},\s*)?\d{1,2}\s+[A-Za-z]{3}\s+\d{4}(?:\s+\d{2}:\d{2}(?::\d{2})?)?(?:\s+(?:GMT|UTC|[+-]\d{4}))?$/i.test(text)) {
    const parsed = Date.parse(text);
    return Number.isFinite(parsed) ? Math.trunc(parsed) : null;
  }

  return null;
}

/**
 * Normalize severity filter to '' | 'critical' | 'high' | 'medium' | 'low'.
 *
 * @param {unknown} raw
 * @returns {'' | 'critical' | 'high' | 'medium' | 'low'}
 */
function normalizeSeverityFilter(raw) {
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s || s === 'all') return '';
  if (s === 'crit') return 'critical';
  if (s === 'med' || s === 'warn' || s === 'warning') return 'medium';
  if (VALID_SEVERITIES.has(s)) return /** @type {'critical' | 'high' | 'medium' | 'low'} */ (s);
  return '';
}

/**
 * Check whether a raw filter field was explicitly provided and non-empty.
 *
 * @param {unknown} raw
 * @returns {boolean}
 */
function hasNonEmptyValue(raw) {
  if (raw === undefined || raw === null) return false;
  if (typeof raw === 'string') return raw.trim() !== '';
  return true;
}

/**
 * Normalize and validate alarm history filter parameters.
 *
 * @param {Record<string, any>} [raw]
 * @returns {{ ok: true, filter: { state: string, severity: '' | 'critical' | 'high' | 'medium' | 'low', q: string, deviceIds: string[], tags: string[], fromMs: number | null, toMs: number | null } } | { ok: false, error: string }}
 */
export function normalizeHistoryFilterInput(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};

  const rawDevices = src.deviceIds !== undefined ? src.deviceIds : src.devices;
  const rawTags = src.tags !== undefined ? src.tags : src.tagNames;
  const rawFrom = src.fromMs !== undefined ? src.fromMs : src.from;
  const rawTo = src.toMs !== undefined ? src.toMs : src.to;

  const hasFrom = hasNonEmptyValue(rawFrom);
  const hasTo = hasNonEmptyValue(rawTo);

  const fromMs = hasFrom ? parseTimestampMs(rawFrom) : null;
  const toMs = hasTo ? parseTimestampMs(rawTo) : null;

  if ((hasFrom && fromMs === null) || (hasTo && toMs === null)) {
    return { ok: false, error: 'Invalid date/time filter value.' };
  }

  if (fromMs !== null && toMs !== null && fromMs > toMs) {
    return { ok: false, error: 'From date/time must be earlier than or equal to To date/time.' };
  }

  const state = String(src.state ?? '').trim().toLowerCase() || 'history';
  const rawPriority = (src.priority !== undefined && src.priority !== null && String(src.priority).trim() !== '')
    ? src.priority
    : src.severity;
  const severity = normalizeSeverityFilter(rawPriority);
  const alarmType = normalizeAlarmTypeFilter(src.alarmType ?? src.alarm_type ?? src.type);
  const alarmClass = normalizeAlarmClassFilter(src.alarmClass ?? src.alarm_class ?? src.classId);
  const q = String(src.q ?? '').trim();
  const deviceIds = parseListParam(rawDevices);
  const tags = parseListParam(rawTags);

  return {
    ok: true,
    filter: {
      state,
      severity,
      alarmType,
      alarmClass,
      q,
      deviceIds,
      tags,
      fromMs,
      toMs,
    },
  };
}

/**
 * Clean a report title: strip control characters/newlines, collapse whitespace,
 * cap at MAX_REPORT_TITLE_LENGTH, and apply fallback if empty.
 *
 * @param {unknown} rawTitle
 * @param {string} [fallback]
 * @returns {string}
 */
export function sanitizeReportTitle(rawTitle, fallback = 'Alarm History Report') {
  const cleanText = (val) =>
    String(val ?? '')
      .replace(/[\u0000-\u001F\u007F]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, MAX_REPORT_TITLE_LENGTH)
      .trim();

  const cleaned = cleanText(rawTitle);
  if (cleaned) return cleaned;

  const cleanedFallback = cleanText(fallback);
  return cleanedFallback || 'Alarm History Report';
}

/**
 * Format epoch ms into compact UTC 'YYYY-MM-DD HH:mm'.
 *
 * @param {number} ms
 * @returns {string}
 */
function formatCompactUtcDateTime(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/**
 * Generate a concise, human-readable industrial SCADA alarm report title
 * reflecting active project, device, tag, severity, state, and date-range filters.
 *
 * @param {{ projectName?: string, devices?: string[] | string, tags?: string[] | string, fromMs?: number | string | null, toMs?: number | string | null, severity?: string, state?: string }} [options]
 * @returns {string}
 */
export function generateAutoReportTitle({
  projectName = '',
  devices = [],
  tags = [],
  fromMs = null,
  toMs = null,
  severity = '',
  priority = '',
  alarmType = '',
  alarmClass = '',
  state = 'history',
} = {}) {
  const cleanState = String(state ?? 'history').trim().toLowerCase();
  const baseTitle = cleanState === 'all' ? 'Alarm Events Report' : 'Alarm History Report';
  const parts = [baseTitle];

  const cleanProject = String(projectName ?? '').trim();
  if (cleanProject) {
    parts.push(cleanProject);
  }

  const deviceList = normalizeDisplayList(devices);
  if (deviceList.length === 1) {
    parts.push(deviceList[0]);
  } else if (deviceList.length > 1) {
    parts.push(`${deviceList[0]} +${deviceList.length - 1} Devices`);
  } else {
    parts.push('All Devices');
  }

  const tagList = parseListParam(tags);
  if (tagList.length === 1) {
    parts.push(tagList[0]);
  } else if (tagList.length > 1) {
    parts.push(`${tagList.length} Tags`);
  }

  const cleanSeverity = normalizeSeverityFilter(priority || severity);
  if (cleanSeverity) {
    parts.push(cleanSeverity.toUpperCase());
  }

  const cleanType = normalizeAlarmTypeFilter(alarmType);
  if (cleanType) {
    parts.push(cleanType.charAt(0).toUpperCase() + cleanType.slice(1));
  }

  const cleanClass = normalizeAlarmClassFilter(alarmClass);
  if (cleanClass) {
    parts.push(cleanClass.replace(/^custom_/, '').replace(/_/g, ' ').toUpperCase());
  }

  const parsedFrom = parseTimestampMs(fromMs);
  const parsedTo = parseTimestampMs(toMs);
  if (parsedFrom !== null && parsedTo !== null) {
    parts.push(`${formatCompactUtcDateTime(parsedFrom)} to ${formatCompactUtcDateTime(parsedTo)}`);
  } else if (parsedFrom !== null) {
    parts.push(`From ${formatCompactUtcDateTime(parsedFrom)}`);
  } else if (parsedTo !== null) {
    parts.push(`Until ${formatCompactUtcDateTime(parsedTo)}`);
  }

  return sanitizeReportTitle(parts.join(' - '), baseTitle);
}

/**
 * Build an HTTP Content-Disposition-safe export filename from a report title,
 * format extension ('csv' | 'xlsx' | 'pdf'), and timestamp.
 *
 * @param {unknown} title
 * @param {string} [ext]
 * @param {Date | number | string} [nowDate]
 * @returns {string}
 */
export function sanitizeExportFilename(title, ext = 'csv', nowDate = new Date()) {
  const rawExt = String(ext ?? 'csv').trim().toLowerCase().replace(/^\.+/, '');
  const cleanExt = REPORT_FORMATS.includes(rawExt) ? rawExt : 'csv';

  const normalized = String(title ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '');

  const slug = normalized
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 72)
    .replace(/^[-_]+|[-_]+$/g, '');

  const safeSlug = slug || 'alarm-history-report';

  let dt = nowDate instanceof Date ? nowDate : new Date(nowDate);
  if (!Number.isFinite(dt.getTime())) {
    dt = new Date();
  }
  const pad = (n) => String(n).padStart(2, '0');
  const stamp =
    `${dt.getUTCFullYear()}${pad(dt.getUTCMonth() + 1)}${pad(dt.getUTCDate())}` +
    `-${pad(dt.getUTCHours())}${pad(dt.getUTCMinutes())}${pad(dt.getUTCSeconds())}`;

  return `${safeSlug}-${stamp}.${cleanExt}`;
}
