// Pure HTTP API Adapter Layer for P4 Live Trends & SQLite Historian.
// ZERO DOM access, ZERO business logic, ZERO store imports.

import { apiJson } from '../contracts/hostBridge.js';

const TRENDS_BASE = '/api/modules/trends';
const HISTORIAN_BASE = '/api/modules/historian';

function buildQuery(params = {}) {
  const qs = new URLSearchParams();
  for (const [key, val] of Object.entries(params)) {
    if (val === undefined || val === null || val === '') continue;
    qs.set(key, String(val));
  }
  const str = qs.toString();
  return str ? `?${str}` : '';
}

// ==================== TRENDS API ====================

export async function fetchTrendTags(projectId, { signal } = {}) {
  const qs = buildQuery({ projectId });
  return apiJson(`${TRENDS_BASE}/tags${qs}`, { signal });
}

export async function fetchTrendSeries(
  projectId,
  {
    tags = [],
    range = '1h',
    from = '',
    to = '',
    maxPoints = 1000,
    alarms = true,
  } = {},
  { signal } = {},
) {
  const tagCsv = Array.isArray(tags) ? tags.filter(Boolean).join(',') : String(tags || '');
  const qs = buildQuery({
    projectId,
    tags: tagCsv,
    range,
    from,
    to,
    maxPoints,
    alarms: alarms ? '1' : '0',
  });
  return apiJson(`${TRENDS_BASE}/series${qs}`, { signal });
}

export async function fetchTrendViews(projectId, { signal } = {}) {
  const qs = buildQuery({ projectId });
  return apiJson(`${TRENDS_BASE}/views${qs}`, { signal });
}

export async function saveTrendView(projectId, { name, tags = [], rangeKey = '1h' } = {}, { signal } = {}) {
  return apiJson(`${TRENDS_BASE}/views`, {
    method: 'POST',
    body: {
      projectId,
      name,
      tags: Array.isArray(tags) ? tags : [],
      rangeKey,
    },
    signal,
  });
}

export async function deleteTrendView(projectId, viewId, { signal } = {}) {
  const qs = buildQuery({ projectId });
  const encodedId = encodeURIComponent(String(viewId || ''));
  return apiJson(`${TRENDS_BASE}/views/${encodedId}${qs}`, {
    method: 'DELETE',
    signal,
  });
}

// ==================== HISTORIAN API ====================

export async function fetchHistorianStats(projectId, { signal } = {}) {
  const qs = buildQuery({ projectId });
  return apiJson(`${HISTORIAN_BASE}/stats${qs}`, { signal });
}

export async function fetchHistorianSamples(
  projectId,
  {
    tag = '',
    deviceId = '',
    quality = '',
    search = '',
    from = '',
    to = '',
    page = 1,
    limit = 50,
  } = {},
  { signal } = {},
) {
  const qs = buildQuery({
    projectId,
    tag,
    deviceId,
    quality,
    search,
    from,
    to,
    page,
    limit,
  });
  return apiJson(`${HISTORIAN_BASE}/samples${qs}`, { signal });
}

export async function updateHistorianConfig(
  projectId,
  { enabled, intervalMs, covDeadband, retentionDays, mode, tags } = {},
  { actor = 'operator', signal } = {},
) {
  const body = {
    projectId,
    enabled,
    intervalMs,
    covDeadband,
    retentionDays,
    mode,
  };
  if (Array.isArray(tags)) {
    body.tags = tags;
  }
  return apiJson(`${HISTORIAN_BASE}/config`, {
    method: 'PUT',
    headers: actor ? { 'x-ngx-actor': String(actor) } : {},
    body,
    signal,
  });
}

export async function pruneHistorian(
  projectId,
  { retentionDays } = {},
  { actor = 'operator', signal } = {},
) {
  return apiJson(`${HISTORIAN_BASE}/prune`, {
    method: 'POST',
    headers: actor ? { 'x-ngx-actor': String(actor) } : {},
    body: {
      projectId,
      retentionDays,
    },
    signal,
  });
}

export function buildHistorianExportUrl(
  format,
  projectId,
  { tag = '', deviceId = '', quality = '', from = '', to = '' } = {},
) {
  const ext = format === 'json' ? 'json' : 'csv';
  const qs = buildQuery({
    projectId,
    tag,
    deviceId,
    quality,
    from,
    to,
  });
  return `${HISTORIAN_BASE}/export.${ext}${qs}`;
}
