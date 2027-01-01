// Pure isomorphic Historian dynamic filter, device-wise tag grouping, title, and filename helpers.
// STRICTLY PURE: zero DOM, zero Node built-ins, zero DB, zero HTTP, zero cross-module imports.

export const HISTORIAN_EXPORT_FORMATS = Object.freeze(['csv', 'xlsx', 'pdf']);
export const VALID_HISTORIAN_QUALITIES = Object.freeze(new Set(['GOOD', 'STALE', 'BAD', 'DISCONNECTED']));
export const MAX_REPORT_TITLE_LENGTH = 140;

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
 * Strictly parse a timestamp input into integer epoch milliseconds, or null if empty/invalid.
 * Accepts finite epoch ms numbers, numeric strings, Date instances, and ISO/datetime-local strings.
 *
 * @param {unknown} raw
 * @returns {number | null}
 */
export function parseFilterTimestampMs(raw) {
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

  if (/^[+-]?\d+(?:\.\d+)?$/.test(text)) {
    const num = Number(text);
    return Number.isFinite(num) ? Math.trunc(num) : null;
  }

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

  if (
    /^(?:[A-Za-z]{3},\s*)?\d{1,2}\s+[A-Za-z]{3}\s+\d{4}(?:\s+\d{2}:\d{2}(?::\d{2})?)?(?:\s+(?:GMT|UTC|[+-]\d{4}))?$/i.test(
      text
    )
  ) {
    const parsed = Date.parse(text);
    return Number.isFinite(parsed) ? Math.trunc(parsed) : null;
  }

  return null;
}

/**
 * Normalize quality filter token.
 *
 * @param {unknown} raw
 * @returns {'' | 'GOOD' | 'STALE' | 'BAD' | 'DISCONNECTED'}
 */
export function normalizeQualityFilter(raw) {
  const q = String(raw ?? '').trim().toUpperCase();
  if (!q || q === 'ALL') return '';
  if (VALID_HISTORIAN_QUALITIES.has(q)) {
    return /** @type {'GOOD' | 'STALE' | 'BAD' | 'DISCONNECTED'} */ (q);
  }
  return '';
}

/**
 * Normalize requested export format to 'csv' | 'xlsx' | 'pdf'.
 *
 * @param {unknown} raw
 * @returns {'csv' | 'xlsx' | 'pdf'}
 */
export function normalizeExportFormat(raw) {
  const clean = String(raw ?? 'csv').trim().toLowerCase().replace(/^\.+/, '');
  if (clean === 'excel' || clean === 'xls') return 'xlsx';
  return HISTORIAN_EXPORT_FORMATS.includes(clean)
    ? /** @type {'csv' | 'xlsx' | 'pdf'} */ (clean)
    : 'csv';
}

function hasNonEmptyValue(raw) {
  if (raw === undefined || raw === null) return false;
  if (typeof raw === 'string') return raw.trim() !== '';
  return true;
}

/**
 * Normalize and validate dynamic historian explorer filter input.
 * Supports both legacy single params (deviceId, tag) and multi params (deviceIds, devices, tags, tagNames).
 *
 * @param {Record<string, any>} [raw]
 * @returns {{ ok: true, filter: { deviceIds: string[], tags: string[], quality: '' | 'GOOD' | 'STALE' | 'BAD' | 'DISCONNECTED', search: string, fromMs: number | null, toMs: number | null } } | { ok: false, error: string }}
 */
export function normalizeHistorianFilterInput(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};

  const deviceSource = [];
  if (src.deviceIds !== undefined) deviceSource.push(...parseListParam(src.deviceIds));
  if (src.devices !== undefined) deviceSource.push(...parseListParam(src.devices));
  if (src.deviceId !== undefined) deviceSource.push(...parseListParam(src.deviceId));
  const deviceIds = parseListParam(deviceSource);

  const tagSource = [];
  if (src.tags !== undefined) tagSource.push(...parseListParam(src.tags));
  if (src.tagNames !== undefined) tagSource.push(...parseListParam(src.tagNames));
  if (src.tag !== undefined) tagSource.push(...parseListParam(src.tag));
  const tags = parseListParam(tagSource);

  const rawFrom = src.fromMs !== undefined ? src.fromMs : src.from;
  const rawTo = src.toMs !== undefined ? src.toMs : src.to;

  const hasFrom = hasNonEmptyValue(rawFrom);
  const hasTo = hasNonEmptyValue(rawTo);

  const fromMs = hasFrom ? parseFilterTimestampMs(rawFrom) : null;
  const toMs = hasTo ? parseFilterTimestampMs(rawTo) : null;

  if ((hasFrom && fromMs === null) || (hasTo && toMs === null)) {
    return { ok: false, error: 'Invalid date/time filter value.' };
  }

  if (fromMs !== null && toMs !== null && fromMs > toMs) {
    return {
      ok: false,
      error: 'From date/time must be earlier than or equal to To date/time.',
    };
  }

  const quality = normalizeQualityFilter(src.quality);
  const search = String(src.search ?? src.q ?? '').trim();

  return {
    ok: true,
    filter: {
      deviceIds,
      tags,
      quality,
      search,
      fromMs,
      toMs,
    },
  };
}

/**
 * Filter project tags strictly to those belonging to selected deviceIds (or all tags when none selected).
 *
 * @param {Array<{ tag: string, deviceId?: string, deviceName?: string, dataType?: string, unit?: string }>} catalogTags
 * @param {Iterable<string> | null | undefined} selectedDeviceIds
 */
export function getEligibleTagsForDevices(catalogTags = [], selectedDeviceIds = []) {
  const tags = Array.isArray(catalogTags) ? catalogTags : [];
  const devSet = new Set(
    Array.isArray(selectedDeviceIds)
      ? selectedDeviceIds.map((id) => String(id || '').trim()).filter(Boolean)
      : selectedDeviceIds instanceof Set
        ? [...selectedDeviceIds].map((id) => String(id || '').trim()).filter(Boolean)
        : []
  );

  if (devSet.size === 0) return tags;
  return tags.filter((t) => t && t.deviceId && devSet.has(String(t.deviceId)));
}

/**
 * Group eligible tags by device for device-wise multi-tag selection.
 *
 * @param {Array<{ tag: string, deviceId?: string, deviceName?: string, dataType?: string, unit?: string }>} catalogTags
 * @param {Array<{ id: string, name?: string, protocol?: string, state?: string }>} catalogDevices
 * @param {{ selectedDeviceIds?: Iterable<string>, searchText?: string }} [options]
 * @returns {Array<{ deviceId: string, deviceName: string, protocol: string, state: string, tags: Array<any> }>}
 */
export function groupTagsByDevice(
  catalogTags = [],
  catalogDevices = [],
  { selectedDeviceIds = [], searchText = '' } = {}
) {
  const deviceMetaById = new Map();
  for (const d of Array.isArray(catalogDevices) ? catalogDevices : []) {
    if (!d || !d.id) continue;
    deviceMetaById.set(String(d.id), {
      id: String(d.id),
      name: String(d.name || d.id),
      protocol: String(d.protocol || ''),
      state: String(d.state || 'disconnected'),
    });
  }

  const eligible = getEligibleTagsForDevices(catalogTags, selectedDeviceIds);
  const needle = String(searchText || '').trim().toLowerCase();

  /** @type {Map<string, { deviceId: string, deviceName: string, protocol: string, state: string, tags: Array<any> }>} */
  const groups = new Map();

  for (const t of eligible) {
    if (!t || !t.tag) continue;
    const devId = String(t.deviceId || '__unassigned__');
    const devMeta = deviceMetaById.get(devId);
    const devName = devMeta?.name || String(t.deviceName || (devId === '__unassigned__' ? 'Unassigned Device' : devId));

    if (needle) {
      const hay = `${t.tag} ${devName} ${devId} ${t.unit || ''} ${t.dataType || ''}`.toLowerCase();
      if (!hay.includes(needle)) continue;
    }

    let group = groups.get(devId);
    if (!group) {
      group = {
        deviceId: devId,
        deviceName: devName,
        protocol: devMeta?.protocol || String(t.protocol || ''),
        state: devMeta?.state || 'disconnected',
        tags: [],
      };
      groups.set(devId, group);
    }
    group.tags.push(t);
  }

  return [...groups.values()]
    .map((g) => ({
      ...g,
      tags: g.tags.sort((a, b) => String(a.tag).localeCompare(String(b.tag))),
    }))
    .sort((a, b) => a.deviceName.localeCompare(b.deviceName));
}

/**
 * Clean a report title: strip control characters/newlines, collapse whitespace,
 * cap at MAX_REPORT_TITLE_LENGTH, and apply fallback if empty.
 *
 * @param {unknown} rawTitle
 * @param {string} [fallback]
 * @returns {string}
 */
export function sanitizeReportTitle(rawTitle, fallback = 'Historian Data Report') {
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
  return cleanedFallback || 'Historian Data Report';
}

/**
 * Format epoch ms into compact UTC 'YYYY-MM-DD HH:mm'.
 *
 * @param {number} ms
 * @returns {string}
 */
export function formatCompactUtcDateTime(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/**
 * Generate a concise, human-readable industrial SCADA Historian report title
 * reflecting active project, selected device(s), selected tag(s), quality, and date-range filters.
 *
 * @param {{ projectName?: string, devices?: string[] | string, tags?: string[] | string, quality?: string, search?: string, fromMs?: number | string | null, toMs?: number | string | null }} [options]
 * @returns {string}
 */
export function generateAutoReportTitle({
  projectName = '',
  devices = [],
  tags = [],
  quality = '',
  search = '',
  fromMs = null,
  toMs = null,
} = {}) {
  const baseTitle = 'Historian Report';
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

  const cleanQuality = normalizeQualityFilter(quality);
  if (cleanQuality) {
    parts.push(cleanQuality);
  }

  const parsedFrom = parseFilterTimestampMs(fromMs);
  const parsedTo = parseFilterTimestampMs(toMs);
  if (parsedFrom !== null && parsedTo !== null) {
    parts.push(`${formatCompactUtcDateTime(parsedFrom)} to ${formatCompactUtcDateTime(parsedTo)}`);
  } else if (parsedFrom !== null) {
    parts.push(`From ${formatCompactUtcDateTime(parsedFrom)}`);
  } else if (parsedTo !== null) {
    parts.push(`Until ${formatCompactUtcDateTime(parsedTo)}`);
  }

  const cleanSearch = String(search ?? '').trim();
  if (cleanSearch && parts.length < 5) {
    parts.push(`Search ${cleanSearch.slice(0, 24)}`);
  }

  return sanitizeReportTitle(parts.join(' - '), baseTitle);
}

/**
 * Build a human-readable filter summary line for CSV / Excel / PDF report headers.
 *
 * @param {{ devices?: string[], tags?: string[], quality?: string, search?: string, fromMs?: number | null, toMs?: number | null }} [options]
 * @returns {string}
 */
export function buildFilterSummaryText({
  devices = [],
  tags = [],
  quality = '',
  search = '',
  fromMs = null,
  toMs = null,
} = {}) {
  const parts = [];
  const devList = normalizeDisplayList(devices);
  if (devList.length === 0) {
    parts.push('Devices: All');
  } else if (devList.length <= 3) {
    parts.push(`Devices: ${devList.join(', ')}`);
  } else {
    parts.push(`Devices: ${devList.slice(0, 2).join(', ')} (+${devList.length - 2} more)`);
  }

  const tagList = parseListParam(tags);
  if (tagList.length === 0) {
    parts.push('Tags: All');
  } else if (tagList.length <= 3) {
    parts.push(`Tags: ${tagList.join(', ')}`);
  } else {
    parts.push(`Tags: ${tagList.slice(0, 2).join(', ')} (+${tagList.length - 2} more)`);
  }

  const q = normalizeQualityFilter(quality);
  if (q) parts.push(`Quality: ${q}`);

  const s = String(search ?? '').trim();
  if (s) parts.push(`Search: "${s}"`);

  const fMs = parseFilterTimestampMs(fromMs);
  const tMs = parseFilterTimestampMs(toMs);
  if (fMs !== null && tMs !== null) {
    parts.push(`Window (UTC): ${formatCompactUtcDateTime(fMs)} -> ${formatCompactUtcDateTime(tMs)}`);
  } else if (fMs !== null) {
    parts.push(`From (UTC): ${formatCompactUtcDateTime(fMs)}`);
  } else if (tMs !== null) {
    parts.push(`Until (UTC): ${formatCompactUtcDateTime(tMs)}`);
  } else {
    parts.push('Window: All Recorded Time');
  }

  return parts.join(' | ');
}

/**
 * Build an HTTP Content-Disposition-safe export filename from a report title/name,
 * format extension ('csv' | 'xlsx' | 'pdf'), and optional timestamp.
 * Strips any redundant trailing extension typed by the user (e.g. ".pdf", ".xlsx", ".csv").
 *
 * @param {unknown} titleOrName
 * @param {string} [ext='csv']
 * @param {Date | number | string} [nowDate]
 * @param {{ includeTimestamp?: boolean }} [options]
 * @returns {string}
 */
export function sanitizeExportFilename(
  titleOrName,
  ext = 'csv',
  nowDate = new Date(),
  { includeTimestamp = true } = {}
) {
  const cleanExt = normalizeExportFormat(ext);

  const stripped = String(titleOrName ?? '')
    .trim()
    .replace(/\.(csv|xlsx|xls|pdf|json)$/i, '')
    .trim();

  const normalized = stripped
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '');

  const slug = normalized
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 76)
    .replace(/^[-_]+|[-_]+$/g, '');

  const safeSlug = slug || 'historian-report';

  if (!includeTimestamp) {
    return `${safeSlug}.${cleanExt}`;
  }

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
