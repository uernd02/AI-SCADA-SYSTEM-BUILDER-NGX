// Pure domain logic for the Tag List engineering module.
// STRICTLY PURE: zero DB, zero HTTP, zero fs, zero cross-module imports, zero artificial caps.

const QUALITY_SORT_RANK = Object.freeze({
  GOOD: 1,
  STALE: 2,
  BAD: 3,
  DISCONNECTED: 4,
});

const VALID_SORT_FIELDS = Object.freeze(
  new Set([
    'tag',
    'deviceName',
    'protocol',
    'quality',
    'dataType',
    'access',
    'addressDisplay',
    'groupLabel',
  ])
);

function str(value) {
  if (value === null || value === undefined) return '';
  return String(value);
}

function normLower(value) {
  return str(value).trim().toLowerCase();
}

function toFiniteOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Normalize a merged communication/live tag entry + optional engineering annotation.
 *
 * @param {Record<string, any>} rawTag
 * @param {Map<string, any> | Record<string, any> | null} [deviceLookup]
 * @param {{ groupLabel?: string | null, description?: string | null, updatedAt?: string | null } | null} [note]
 */
export function normalizeTagRecord(rawTag, deviceLookup = null, note = null) {
  const deviceId = str(rawTag?.deviceId).trim();
  const device = deviceLookup instanceof Map
    ? (deviceLookup.get(deviceId) || null)
    : (deviceLookup && typeof deviceLookup === 'object' ? (deviceLookup[deviceId] || null) : null);

  const accessRaw = normLower(rawTag?.access) || 'read';
  const access = (accessRaw === 'write' || accessRaw === 'read-write' || accessRaw === 'read')
    ? accessRaw
    : 'read';

  const writeEnabled = Boolean(
    rawTag?.writeEnabled === true ||
    access === 'write' ||
    access === 'read-write'
  );

  const readable = access !== 'write';
  const quality = str(rawTag?.quality || 'DISCONNECTED').trim().toUpperCase() || 'DISCONNECTED';

  return {
    mappingId: str(rawTag?.mappingId || rawTag?.id || rawTag?.tag).trim(),
    tag: str(rawTag?.tag).trim(),
    deviceId,
    deviceName: str(rawTag?.deviceName || device?.name || deviceId).trim(),
    deviceState: str(device?.state || 'disconnected').trim().toLowerCase(),
    protocol: str(rawTag?.protocol || device?.protocol).trim(),
    addressDisplay: str(rawTag?.addressDisplay).trim(),
    dataType: str(rawTag?.dataType || rawTag?.type || 'number').trim(),
    unit: str(rawTag?.unit).trim(),
    access,
    readable,
    writeEnabled,
    writeMin: toFiniteOrNull(rawTag?.writeMin),
    writeMax: toFiniteOrNull(rawTag?.writeMax),
    enabled: rawTag?.enabled !== false,
    value: rawTag?.value !== undefined ? rawTag.value : null,
    quality,
    timestampMs: typeof rawTag?.timestampMs === 'number' && Number.isFinite(rawTag.timestampMs)
      ? rawTag.timestampMs
      : null,
    error: str(rawTag?.error).trim(),
    groupLabel: str(note?.groupLabel).trim(),
    description: str(note?.description).trim(),
    noteUpdatedAt: note?.updatedAt ? str(note.updatedAt) : null,
  };
}

/**
 * Compute summary KPIs and filter facets in a single O(N) pass over all project tags & devices.
 *
 * @param {Array<Record<string, any>>} tags
 * @param {Array<Record<string, any>>} devices
 */
export function computeTagSummaryAndFacets(tags = [], devices = []) {
  const deviceCounts = new Map();
  const protocolSet = new Set();
  const accessSet = new Set();
  const dataTypeSet = new Set();
  const qualitySet = new Set();
  const groupSet = new Set();

  let readableTags = 0;
  let writableTags = 0;
  let goodQualityNow = 0;
  let staleCount = 0;
  let badCount = 0;
  let disconnectedCount = 0;
  let annotatedCount = 0;

  for (let i = 0; i < tags.length; i++) {
    const t = tags[i];
    if (t.readable) readableTags++;
    if (t.writeEnabled) writableTags++;

    if (t.quality === 'GOOD') goodQualityNow++;
    else if (t.quality === 'STALE') staleCount++;
    else if (t.quality === 'BAD') badCount++;
    else disconnectedCount++;

    if (t.groupLabel || t.description) annotatedCount++;

    if (t.deviceId) {
      deviceCounts.set(t.deviceId, (deviceCounts.get(t.deviceId) || 0) + 1);
    }
    if (t.protocol) protocolSet.add(t.protocol);
    if (t.access) accessSet.add(t.access);
    if (t.dataType) dataTypeSet.add(t.dataType);
    if (t.quality) qualitySet.add(t.quality);
    if (t.groupLabel) groupSet.add(t.groupLabel);
  }

  let connectedDevices = 0;
  const deviceFacets = [];
  const seenDevIds = new Set();

  for (let i = 0; i < devices.length; i++) {
    const d = devices[i];
    if (!d || !d.id) continue;
    seenDevIds.add(d.id);
    if (normLower(d.state) === 'connected') connectedDevices++;
    if (d.protocol) protocolSet.add(str(d.protocol).trim());
    deviceFacets.push({
      id: str(d.id),
      name: str(d.name || d.id),
      protocol: str(d.protocol),
      state: normLower(d.state) || 'disconnected',
      tagCount: deviceCounts.get(d.id) || 0,
    });
  }

  // Include any device referenced by a tag even if missing from devices array
  for (const [devId, count] of deviceCounts.entries()) {
    if (seenDevIds.has(devId)) continue;
    const sample = tags.find((t) => t.deviceId === devId);
    deviceFacets.push({
      id: devId,
      name: sample?.deviceName || devId,
      protocol: sample?.protocol || '',
      state: sample?.deviceState || 'disconnected',
      tagCount: count,
    });
  }

  deviceFacets.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));

  const sortAlpha = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
  const qualities = [...qualitySet].sort((a, b) => {
    const ra = QUALITY_SORT_RANK[a] ?? 99;
    const rb = QUALITY_SORT_RANK[b] ?? 99;
    return ra !== rb ? ra - rb : a.localeCompare(b);
  });

  return {
    summary: {
      totalTags: tags.length,
      totalDevices: deviceFacets.length,
      connectedDevices,
      readableTags,
      writableTags,
      goodQualityNow,
      staleCount,
      badCount,
      disconnectedCount,
      annotatedCount,
    },
    facets: {
      devices: deviceFacets,
      protocols: [...protocolSet].sort(sortAlpha),
      accesses: [...accessSet].sort(sortAlpha),
      dataTypes: [...dataTypeSet].sort(sortAlpha),
      qualities,
      groups: [...groupSet].sort(sortAlpha),
    },
  };
}

/**
 * Pure filtering, sorting, and optional pagination for high-scale tag lists (50,000+ tags).
 *
 * @param {Array<Record<string, any>>} tags
 * @param {{
 *   q?: string,
 *   deviceId?: string,
 *   protocol?: string,
 *   access?: string,
 *   dataType?: string,
 *   quality?: string,
 *   writableOnly?: boolean | string | number,
 *   groupLabel?: string,
 *   sort?: string,
 *   dir?: string,
 *   page?: number,
 *   limit?: number,
 *   paginate?: boolean,
 * }} [query]
 */
export function filterAndSortTags(tags = [], query = {}) {
  const q = normLower(query.q);
  const deviceId = str(query.deviceId).trim();
  const protocol = normLower(query.protocol);
  const access = normLower(query.access);
  const dataType = normLower(query.dataType);
  const quality = str(query.quality).trim().toUpperCase();
  const groupLabel = normLower(query.groupLabel);
  const writableOnly =
    query.writableOnly === true ||
    query.writableOnly === 1 ||
    normLower(query.writableOnly) === '1' ||
    normLower(query.writableOnly) === 'true';

  const hasFilters = Boolean(
    q || deviceId || protocol || access || dataType || quality || groupLabel || writableOnly
  );

  let filtered;
  if (!hasFilters) {
    filtered = tags.slice();
  } else {
    filtered = [];
    for (let i = 0; i < tags.length; i++) {
      const t = tags[i];
      if (deviceId && t.deviceId !== deviceId) continue;
      if (protocol && normLower(t.protocol) !== protocol) continue;
      if (access && normLower(t.access) !== access) continue;
      if (dataType && normLower(t.dataType) !== dataType) continue;
      if (quality && t.quality !== quality) continue;
      if (writableOnly && !t.writeEnabled) continue;
      if (groupLabel && normLower(t.groupLabel) !== groupLabel) continue;

      if (q) {
        const hit =
          t.tag.toLowerCase().includes(q) ||
          t.deviceName.toLowerCase().includes(q) ||
          t.deviceId.toLowerCase().includes(q) ||
          t.protocol.toLowerCase().includes(q) ||
          t.addressDisplay.toLowerCase().includes(q) ||
          t.unit.toLowerCase().includes(q) ||
          t.dataType.toLowerCase().includes(q) ||
          t.groupLabel.toLowerCase().includes(q) ||
          t.description.toLowerCase().includes(q);
        if (!hit) continue;
      }

      filtered.push(t);
    }
  }

  const rawSort = str(query.sort).trim();
  const sortField = VALID_SORT_FIELDS.has(rawSort) ? rawSort : 'tag';
  const dir = normLower(query.dir) === 'desc' ? -1 : 1;

  filtered.sort((a, b) => {
    let cmp = 0;
    if (sortField === 'quality') {
      const ra = QUALITY_SORT_RANK[a.quality] ?? 99;
      const rb = QUALITY_SORT_RANK[b.quality] ?? 99;
      cmp = ra !== rb ? ra - rb : a.quality.localeCompare(b.quality);
    } else {
      const av = str(a[sortField]);
      const bv = str(b[sortField]);
      cmp = av.localeCompare(bv, undefined, { numeric: true, sensitivity: 'base' });
    }
    if (cmp !== 0) return cmp * dir;
    return a.tag.localeCompare(b.tag, undefined, { numeric: true, sensitivity: 'base' });
  });

  const total = filtered.length;
  if (query.paginate === false) {
    return {
      items: filtered,
      total,
      page: 1,
      limit: total,
      totalPages: total > 0 ? 1 : 0,
      hasPrev: false,
      hasNext: false,
      sort: sortField,
      dir: dir === -1 ? 'desc' : 'asc',
    };
  }

  const limit = Number.isInteger(Number(query.limit)) && Number(query.limit) >= 1
    ? Number(query.limit)
    : 50;
  const totalPages = total > 0 ? Math.ceil(total / limit) : 1;
  const rawPage = Number.isInteger(Number(query.page)) && Number(query.page) >= 1
    ? Number(query.page)
    : 1;
  const page = Math.min(rawPage, totalPages);
  const offset = (page - 1) * limit;
  const items = filtered.slice(offset, offset + limit);

  return {
    items,
    total,
    page,
    limit,
    totalPages,
    hasPrev: page > 1,
    hasNext: page < totalPages,
    sort: sortField,
    dir: dir === -1 ? 'desc' : 'asc',
  };
}

/**
 * Pure grouping helper for tag lists (by deviceName, protocol, quality, or groupLabel).
 *
 * @param {Array<Record<string, any>>} tags
 * @param {'deviceName' | 'protocol' | 'quality' | 'groupLabel'} [field='deviceName']
 */
export function groupTagsBy(tags = [], field = 'deviceName') {
  const allowed = new Set(['deviceName', 'protocol', 'quality', 'groupLabel']);
  const keyField = allowed.has(field) ? field : 'deviceName';
  const buckets = new Map();

  for (let i = 0; i < tags.length; i++) {
    const t = tags[i];
    const key = str(t[keyField]).trim() || 'Unassigned';
    let list = buckets.get(key);
    if (!list) {
      list = [];
      buckets.set(key, list);
    }
    list.push(t);
  }

  return [...buckets.entries()]
    .map(([key, items]) => ({ key, count: items.length, items }))
    .sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true, sensitivity: 'base' }));
}

/**
 * Validate engineering note update input for a tag.
 *
 * @param {Record<string, any>} input
 */
export function validateTagNoteInput(input) {
  const projectId = str(input?.projectId).trim();
  const tagName = str(input?.tagName ?? input?.tag).trim();
  const groupLabel = str(input?.groupLabel).trim();
  const description = str(input?.description).trim();

  const errors = [];
  if (!projectId) errors.push('projectId is required.');
  if (!tagName) errors.push('tagName is required.');
  if (groupLabel.length > 120) errors.push('groupLabel must be 120 characters or fewer.');
  if (description.length > 500) errors.push('description must be 500 characters or fewer.');

  return {
    ok: errors.length === 0,
    errors,
    normalized: {
      projectId,
      tagName,
      groupLabel,
      description,
    },
  };
}

/**
 * Formula-injection safe RFC-4180 CSV cell escaper.
 * Preserves pure signed numeric strings without quote-prefixing.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function csvEscapeCell(value) {
  if (value === null || value === undefined) return '""';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? `"${String(value)}"` : '""';
  }
  if (typeof value === 'boolean') {
    return `"${value ? 'true' : 'false'}"`;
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
 * Export normalized tag directory records to a formula-injection-safe CSV string.
 *
 * @param {Array<Record<string, any>>} tags
 * @returns {string}
 */
export function exportTagsToCsv(tags = []) {
  const headers = [
    'Tag Name',
    'Device ID',
    'Device Name',
    'Protocol',
    'Address',
    'Data Type',
    'Access',
    'Writable',
    'Write Min',
    'Write Max',
    'Unit',
    'Live Value',
    'Quality',
    'Last Timestamp',
    'Area / Group',
    'Engineering Note',
    'Error',
  ];

  const lines = [headers.map(csvEscapeCell).join(',')];

  for (let i = 0; i < tags.length; i++) {
    const t = tags[i];
    const tsIso = typeof t.timestampMs === 'number' && Number.isFinite(t.timestampMs)
      ? new Date(t.timestampMs).toISOString()
      : '';
    const liveValue = t.value === null || t.value === undefined
      ? ''
      : (typeof t.value === 'object' ? JSON.stringify(t.value) : t.value);

    const row = [
      t.tag,
      t.deviceId,
      t.deviceName,
      t.protocol,
      t.addressDisplay,
      t.dataType,
      t.access,
      t.writeEnabled ? 'YES' : 'NO',
      t.writeMin !== null && t.writeMin !== undefined ? t.writeMin : '',
      t.writeMax !== null && t.writeMax !== undefined ? t.writeMax : '',
      t.unit,
      liveValue,
      t.quality,
      tsIso,
      t.groupLabel,
      t.description,
      t.error,
    ];
    lines.push(row.map(csvEscapeCell).join(','));
  }

  return `${lines.join('\r\n')}\r\n`;
}

/**
 * Export normalized tag directory records into a structured JSON document.
 *
 * @param {Array<Record<string, any>>} tags
 * @param {{ projectId?: string, exportedAt?: string, summary?: Record<string, any> }} [meta]
 */
export function exportTagsToJson(tags = [], meta = {}) {
  return {
    schema: 'ngx-scada-tag-list/v1',
    projectId: str(meta.projectId),
    exportedAt: meta.exportedAt || new Date().toISOString(),
    total: tags.length,
    summary: meta.summary || null,
    tags: tags.map((t) => ({
      tag: t.tag,
      mappingId: t.mappingId,
      deviceId: t.deviceId,
      deviceName: t.deviceName,
      protocol: t.protocol,
      addressDisplay: t.addressDisplay,
      dataType: t.dataType,
      access: t.access,
      writeEnabled: t.writeEnabled,
      writeMin: t.writeMin,
      writeMax: t.writeMax,
      unit: t.unit,
      value: t.value,
      quality: t.quality,
      timestampMs: t.timestampMs,
      groupLabel: t.groupLabel,
      description: t.description,
      error: t.error,
    })),
  };
}
