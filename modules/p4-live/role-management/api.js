// PURE HTTP API Adapter for P4 Live Role Management module.
// Strictly zero DOM access, zero business logic, zero store imports, zero cross-module imports.

import { apiJson } from '../contracts/hostBridge.js';

const PROJECT_BASE = '/api/modules/rbac-admin';
const BUILDER_BASE = '/api/builder-auth';

function buildQuery(params = {}) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    qs.set(k, String(v));
  }
  const str = qs.toString();
  return str ? `?${str}` : '';
}

function isBuilderScope(scope) {
  return scope === 'builder';
}

export function fetchRoles({ scope = 'project', projectId = '', signal } = {}) {
  if (isBuilderScope(scope)) {
    return apiJson(`${BUILDER_BASE}/roles`, { signal });
  }
  const q = buildQuery({ projectId });
  return apiJson(`${PROJECT_BASE}/roles${q}`, { signal });
}

export function createRole({ scope = 'project', projectId = '', name = '', description = '', signal } = {}) {
  if (isBuilderScope(scope)) {
    return apiJson(`${BUILDER_BASE}/roles`, {
      method: 'POST',
      body: { name, description },
      signal,
    });
  }
  return apiJson(`${PROJECT_BASE}/roles`, {
    method: 'POST',
    body: { projectId, name, description },
    signal,
  });
}

export function updateRole({ scope = 'project', projectId = '', id = '', name = '', description = '', signal } = {}) {
  const encodedId = encodeURIComponent(String(id || ''));
  if (isBuilderScope(scope)) {
    return apiJson(`${BUILDER_BASE}/roles/${encodedId}`, {
      method: 'PUT',
      body: { name, description },
      signal,
    });
  }
  return apiJson(`${PROJECT_BASE}/roles/${encodedId}`, {
    method: 'PUT',
    body: { projectId, name, description },
    signal,
  });
}

export function deleteRole({ scope = 'project', projectId = '', id = '', signal } = {}) {
  const encodedId = encodeURIComponent(String(id || ''));
  if (isBuilderScope(scope)) {
    return apiJson(`${BUILDER_BASE}/roles/${encodedId}`, {
      method: 'DELETE',
      signal,
    });
  }
  const q = buildQuery({ projectId });
  return apiJson(`${PROJECT_BASE}/roles/${encodedId}${q}`, {
    method: 'DELETE',
    signal,
  });
}
