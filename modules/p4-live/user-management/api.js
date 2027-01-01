// PURE HTTP API Adapter for P4 Live User Management module.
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

export function fetchUsers({ scope = 'project', projectId = '', signal } = {}) {
  if (isBuilderScope(scope)) {
    return apiJson(`${BUILDER_BASE}/users`, { signal });
  }
  const q = buildQuery({ projectId });
  return apiJson(`${PROJECT_BASE}/users${q}`, { signal });
}

export function fetchRoles({ scope = 'project', projectId = '', signal } = {}) {
  if (isBuilderScope(scope)) {
    return apiJson(`${BUILDER_BASE}/roles`, { signal });
  }
  const q = buildQuery({ projectId });
  return apiJson(`${PROJECT_BASE}/roles${q}`, { signal });
}

export function fetchPermissionsCatalog({ scope = 'project', projectId = '', signal } = {}) {
  if (isBuilderScope(scope)) {
    return apiJson(`${BUILDER_BASE}/permissions-catalog`, { signal });
  }
  const q = buildQuery({ projectId });
  return apiJson(`${PROJECT_BASE}/permissions-catalog${q}`, { signal });
}

export function createUser({
  scope = 'project',
  projectId = '',
  username = '',
  password = '',
  roleId = '',
  active = true,
  features = [],
  devices = [],
  signal,
} = {}) {
  if (isBuilderScope(scope)) {
    return apiJson(`${BUILDER_BASE}/users`, {
      method: 'POST',
      body: {
        username,
        password,
        roleId,
        active: Boolean(active),
        features: Array.isArray(features) ? features : [],
      },
      signal,
    });
  }
  return apiJson(`${PROJECT_BASE}/users`, {
    method: 'POST',
    body: {
      projectId,
      username,
      password,
      roleId,
      active: Boolean(active),
      features: Array.isArray(features) ? features : [],
      devices: Array.isArray(devices) ? devices : [],
    },
    signal,
  });
}

export function updateUser({
  scope = 'project',
  projectId = '',
  id = '',
  username = '',
  password = '',
  roleId = '',
  active = true,
  features = [],
  devices = [],
  signal,
} = {}) {
  const encodedId = encodeURIComponent(String(id || ''));
  const hasPassword = typeof password === 'string' && password.length > 0;
  if (isBuilderScope(scope)) {
    const body = {
      username,
      roleId,
      active: Boolean(active),
      features: Array.isArray(features) ? features : [],
    };
    if (hasPassword) body.password = password;
    return apiJson(`${BUILDER_BASE}/users/${encodedId}`, {
      method: 'PUT',
      body,
      signal,
    });
  }
  const body = {
    projectId,
    username,
    roleId,
    active: Boolean(active),
    features: Array.isArray(features) ? features : [],
    devices: Array.isArray(devices) ? devices : [],
  };
  if (hasPassword) body.password = password;
  return apiJson(`${PROJECT_BASE}/users/${encodedId}`, {
    method: 'PUT',
    body,
    signal,
  });
}

export function deleteUser({ scope = 'project', projectId = '', id = '', signal } = {}) {
  const encodedId = encodeURIComponent(String(id || ''));
  if (isBuilderScope(scope)) {
    return apiJson(`${BUILDER_BASE}/users/${encodedId}`, {
      method: 'DELETE',
      signal,
    });
  }
  const q = buildQuery({ projectId });
  return apiJson(`${PROJECT_BASE}/users/${encodedId}${q}`, {
    method: 'DELETE',
    signal,
  });
}
