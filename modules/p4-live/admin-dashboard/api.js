// Pure HTTP API Adapter for P4 Live · Admin Dashboard.
// STRICTLY ZERO DOM access, ZERO business logic, ZERO store imports.

import { apiJson } from '../contracts/hostBridge.js';

const PROJECT_ADMIN_BASE = '/api/modules/rbac-admin';
const BUILDER_ADMIN_BASE = '/api/builder-auth';

function appendIfPresent(searchParams, key, value) {
  if (value === undefined || value === null) return;
  const str = String(value).trim();
  if (str !== '') {
    searchParams.set(key, str);
  }
}

export async function fetchProjectAdminOverview({ projectId = '' } = {}, { signal } = {}) {
  const qs = new URLSearchParams();
  appendIfPresent(qs, 'projectId', projectId);
  const query = qs.toString();
  const url = query
    ? `${PROJECT_ADMIN_BASE}/admin/overview?${query}`
    : `${PROJECT_ADMIN_BASE}/admin/overview`;
  return apiJson(url, { signal });
}

export async function updateProjectAdminLogo({ projectId = '', logo = '' } = {}, { signal } = {}) {
  return apiJson(`${PROJECT_ADMIN_BASE}/admin/logo`, {
    method: 'PUT',
    body: { projectId, logo },
    signal,
  });
}

export async function changeProjectAdminPassword(
  { projectId = '', currentPassword = '', password = '' } = {},
  { signal } = {}
) {
  return apiJson(`${PROJECT_ADMIN_BASE}/auth/password`, {
    method: 'POST',
    body: { projectId, currentPassword, password },
    signal,
  });
}

export async function fetchBuilderAdminOverview({ signal } = {}) {
  return apiJson(`${BUILDER_ADMIN_BASE}/admin/overview`, { signal });
}

export async function updateBuilderAdminLogo({ logo = '' } = {}, { signal } = {}) {
  return apiJson(`${BUILDER_ADMIN_BASE}/admin/logo`, {
    method: 'PUT',
    body: { logo },
    signal,
  });
}

export async function changeBuilderAdminPassword(
  { currentPassword = '', password = '' } = {},
  { signal } = {}
) {
  return apiJson(`${BUILDER_ADMIN_BASE}/password`, {
    method: 'POST',
    body: { currentPassword, password },
    signal,
  });
}
