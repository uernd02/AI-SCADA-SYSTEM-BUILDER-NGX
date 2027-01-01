// Pure HTTP API Adapter for P4 Live · Overview & Tag Directory.
// STRICTLY ZERO DOM access, ZERO business logic, ZERO store imports.

import { apiJson } from '../contracts/hostBridge.js';

const OVERVIEW_BASE = '/api/modules/real-time-overview';
const TAG_LIST_BASE = '/api/modules/tag-list';

function appendIfPresent(searchParams, key, value) {
  if (value === undefined || value === null) return;
  const str = String(value).trim();
  if (str !== '') {
    searchParams.set(key, str);
  }
}

export async function fetchOverviewSnapshot(
  {
    projectId = '',
    page = 1,
    limit = 50,
    q = '',
    deviceId = '',
    protocol = '',
    quality = '',
    access = '',
    pinnedOnly = false,
  } = {},
  { signal } = {}
) {
  const qs = new URLSearchParams();
  appendIfPresent(qs, 'projectId', projectId);
  appendIfPresent(qs, 'page', page);
  appendIfPresent(qs, 'limit', limit);
  appendIfPresent(qs, 'q', q);
  appendIfPresent(qs, 'deviceId', deviceId);
  appendIfPresent(qs, 'protocol', protocol);
  appendIfPresent(qs, 'quality', quality);
  appendIfPresent(qs, 'access', access);
  if (pinnedOnly) {
    qs.set('pinnedOnly', '1');
  }
  return apiJson(`${OVERVIEW_BASE}/snapshot?${qs.toString()}`, { signal });
}

export async function writeOverviewTag(
  { projectId, mappingId, value, actor = 'operator' } = {},
  { signal } = {}
) {
  return apiJson(`${OVERVIEW_BASE}/write`, {
    method: 'POST',
    body: { projectId, mappingId, value, actor },
    signal,
  });
}

export async function setOverviewTagPin(
  { projectId, tagName, pinned, actor = 'operator' } = {},
  { signal } = {}
) {
  return apiJson(`${OVERVIEW_BASE}/pin`, {
    method: 'POST',
    body: { projectId, tagName, pinned: Boolean(pinned), actor },
    signal,
  });
}

export function buildOverviewExportCsvUrl(projectId) {
  const qs = new URLSearchParams();
  appendIfPresent(qs, 'projectId', projectId);
  return `${OVERVIEW_BASE}/export.csv?${qs.toString()}`;
}

export async function fetchTagDirectory(
  {
    projectId = '',
    q = '',
    deviceId = '',
    protocol = '',
    access = '',
    quality = '',
    sort = 'tag',
    dir = 'asc',
    page = 1,
    limit = 50,
  } = {},
  { signal } = {}
) {
  const qs = new URLSearchParams();
  appendIfPresent(qs, 'projectId', projectId);
  appendIfPresent(qs, 'q', q);
  appendIfPresent(qs, 'deviceId', deviceId);
  appendIfPresent(qs, 'protocol', protocol);
  appendIfPresent(qs, 'access', access);
  appendIfPresent(qs, 'quality', quality);
  appendIfPresent(qs, 'sort', sort);
  appendIfPresent(qs, 'dir', dir);
  appendIfPresent(qs, 'page', page);
  appendIfPresent(qs, 'limit', limit);
  return apiJson(`${TAG_LIST_BASE}/tags?${qs.toString()}`, { signal });
}

export async function saveTagDirectoryNote(
  { projectId, tagName, groupLabel = '', description = '' } = {},
  { signal } = {}
) {
  return apiJson(`${TAG_LIST_BASE}/notes`, {
    method: 'PUT',
    body: { projectId, tagName, groupLabel, description },
    signal,
  });
}

function buildTagListFilterQuery({
  projectId = '',
  q = '',
  deviceId = '',
  protocol = '',
  access = '',
  quality = '',
  sort = 'tag',
  dir = 'asc',
} = {}) {
  const qs = new URLSearchParams();
  appendIfPresent(qs, 'projectId', projectId);
  appendIfPresent(qs, 'q', q);
  appendIfPresent(qs, 'deviceId', deviceId);
  appendIfPresent(qs, 'protocol', protocol);
  appendIfPresent(qs, 'access', access);
  appendIfPresent(qs, 'quality', quality);
  appendIfPresent(qs, 'sort', sort);
  appendIfPresent(qs, 'dir', dir);
  return qs.toString();
}

export function buildTagDirectoryExportCsvUrl(params = {}) {
  return `${TAG_LIST_BASE}/export.csv?${buildTagListFilterQuery(params)}`;
}

export function buildTagDirectoryExportJsonUrl(params = {}) {
  return `${TAG_LIST_BASE}/export.json?${buildTagListFilterQuery(params)}`;
}
