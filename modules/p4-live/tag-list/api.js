// Pure HTTP API Adapter Layer for P4 Live · Tag List Management Module.
// STRICTLY ZERO DOM access, ZERO business logic, ZERO store imports.

import { apiJson } from '../contracts/hostBridge.js';

const BASE = '/api/modules/tag-list';

function buildQuery(params = {}) {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    const str = String(v).trim();
    if (str !== '') {
      sp.set(k, str);
    }
  }
  const qs = sp.toString();
  return qs ? `?${qs}` : '';
}

export async function fetchTagList(
  {
    projectId = '',
    q = '',
    deviceId = '',
    protocol = '',
    access = '',
    quality = '',
    groupLabel = '',
    sort = 'tag',
    dir = 'asc',
    page = 1,
    limit = 50,
  } = {},
  { signal } = {}
) {
  const qs = buildQuery({
    projectId,
    q,
    deviceId,
    protocol,
    access,
    quality,
    groupLabel,
    sort,
    dir,
    page,
    limit,
  });
  return apiJson(`${BASE}/tags${qs}`, { method: 'GET', signal });
}

export async function saveTagNote(
  { projectId, tagName, groupLabel = '', description = '' } = {},
  { signal } = {}
) {
  return apiJson(`${BASE}/notes`, {
    method: 'PUT',
    body: {
      projectId: String(projectId || '').trim(),
      tagName: String(tagName || '').trim(),
      groupLabel: String(groupLabel ?? ''),
      description: String(description ?? ''),
    },
    signal,
  });
}

export function buildTagListExportCsvUrl({
  projectId = '',
  q = '',
  deviceId = '',
  protocol = '',
  access = '',
  quality = '',
  groupLabel = '',
  sort = 'tag',
  dir = 'asc',
} = {}) {
  const qs = buildQuery({
    projectId,
    q,
    deviceId,
    protocol,
    access,
    quality,
    groupLabel,
    sort,
    dir,
  });
  return `${BASE}/export.csv${qs}`;
}

export function buildTagListExportJsonUrl({
  projectId = '',
  q = '',
  deviceId = '',
  protocol = '',
  access = '',
  quality = '',
  groupLabel = '',
  sort = 'tag',
  dir = 'asc',
} = {}) {
  const qs = buildQuery({
    projectId,
    q,
    deviceId,
    protocol,
    access,
    quality,
    groupLabel,
    sort,
    dir,
  });
  return `${BASE}/export.json${qs}`;
}
