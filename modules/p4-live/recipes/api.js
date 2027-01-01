// PURE HTTP API Adapter for P4 Live Recipes (ISA-88) module.
// Strictly zero DOM access, zero business logic, zero store imports, zero cross-module imports.

import { apiJson } from '../contracts/hostBridge.js';

const BASE = '/api/modules/recipes';

function buildQuery(params = {}) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    qs.set(k, String(v));
  }
  const str = qs.toString();
  return str ? `?${str}` : '';
}

function buildAuthHeaders(auth = {}) {
  const headers = {};
  const role = String(auth?.role || '').trim();
  const actor = String(auth?.actor || '').trim();
  if (role) headers['x-user-role'] = role;
  if (actor) headers['x-user-actor'] = actor;
  return headers;
}

function withScopedProjectId(payload, projectId) {
  const src = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
  const { projectId: _stripped, ...cleanPayload } = src;
  return projectId ? { ...cleanPayload, projectId } : { ...cleanPayload };
}

// ==================== SUMMARY & TAG CONTEXT ====================

export function fetchRecipeSummary({ projectId, auth, signal } = {}) {
  const q = buildQuery({ projectId });
  return apiJson(`${BASE}/summary${q}`, {
    headers: buildAuthHeaders(auth),
    signal,
  });
}

export function fetchRecipeTags({ projectId, auth, signal } = {}) {
  const q = buildQuery({ projectId });
  return apiJson(`${BASE}/tags${q}`, {
    headers: buildAuthHeaders(auth),
    signal,
  });
}

// ==================== TEMPLATES ====================

export function fetchTemplates({ projectId, auth, signal } = {}) {
  const q = buildQuery({ projectId });
  return apiJson(`${BASE}/templates${q}`, {
    headers: buildAuthHeaders(auth),
    signal,
  });
}

export function createTemplate({ projectId, payload = {}, auth, signal } = {}) {
  const q = buildQuery({ projectId });
  return apiJson(`${BASE}/templates${q}`, {
    method: 'POST',
    headers: buildAuthHeaders(auth),
    body: withScopedProjectId(payload, projectId),
    signal,
  });
}

export function updateTemplate({ projectId, id, payload = {}, auth, signal } = {}) {
  const q = buildQuery({ projectId });
  return apiJson(`${BASE}/templates/${encodeURIComponent(String(id || ''))}${q}`, {
    method: 'PUT',
    headers: buildAuthHeaders(auth),
    body: withScopedProjectId(payload, projectId),
    signal,
  });
}

export function deleteTemplate({ projectId, id, auth, signal } = {}) {
  const q = buildQuery({ projectId });
  return apiJson(`${BASE}/templates/${encodeURIComponent(String(id || ''))}${q}`, {
    method: 'DELETE',
    headers: buildAuthHeaders(auth),
    signal,
  });
}

export function uploadTemplateFromPlc({ projectId, id, payload = {}, auth, signal } = {}) {
  const q = buildQuery({ projectId });
  return apiJson(`${BASE}/templates/${encodeURIComponent(String(id || ''))}/upload${q}`, {
    method: 'POST',
    headers: buildAuthHeaders(auth),
    body: withScopedProjectId(payload, projectId),
    signal,
  });
}

// ==================== RECIPES & VERSIONS ====================

export function fetchRecipes({ projectId, templateId = '', status = '', search = '', auth, signal } = {}) {
  const q = buildQuery({
    projectId,
    templateId,
    status,
    search: String(search || '').trim(),
  });
  return apiJson(`${BASE}/recipes${q}`, {
    headers: buildAuthHeaders(auth),
    signal,
  });
}

export function createRecipe({ projectId, payload = {}, auth, signal } = {}) {
  const q = buildQuery({ projectId });
  return apiJson(`${BASE}/recipes${q}`, {
    method: 'POST',
    headers: buildAuthHeaders(auth),
    body: withScopedProjectId(payload, projectId),
    signal,
  });
}

export function updateRecipe({ projectId, id, payload = {}, auth, signal } = {}) {
  const q = buildQuery({ projectId });
  return apiJson(`${BASE}/recipes/${encodeURIComponent(String(id || ''))}${q}`, {
    method: 'PUT',
    headers: buildAuthHeaders(auth),
    body: withScopedProjectId(payload, projectId),
    signal,
  });
}

export function deleteRecipe({ projectId, id, auth, signal } = {}) {
  const q = buildQuery({ projectId });
  return apiJson(`${BASE}/recipes/${encodeURIComponent(String(id || ''))}${q}`, {
    method: 'DELETE',
    headers: buildAuthHeaders(auth),
    signal,
  });
}

export function cloneRecipe({ projectId, id, payload = {}, auth, signal } = {}) {
  const q = buildQuery({ projectId });
  return apiJson(`${BASE}/recipes/${encodeURIComponent(String(id || ''))}/clone${q}`, {
    method: 'POST',
    headers: buildAuthHeaders(auth),
    body: withScopedProjectId(payload, projectId),
    signal,
  });
}

export function approveRecipe({ projectId, id, payload = {}, auth, signal } = {}) {
  const q = buildQuery({ projectId });
  return apiJson(`${BASE}/recipes/${encodeURIComponent(String(id || ''))}/approve${q}`, {
    method: 'POST',
    headers: buildAuthHeaders(auth),
    body: withScopedProjectId(payload, projectId),
    signal,
  });
}

export function archiveRecipe({ projectId, id, payload = {}, auth, signal } = {}) {
  const q = buildQuery({ projectId });
  return apiJson(`${BASE}/recipes/${encodeURIComponent(String(id || ''))}/archive${q}`, {
    method: 'POST',
    headers: buildAuthHeaders(auth),
    body: withScopedProjectId(payload, projectId),
    signal,
  });
}

export function exportRecipeJson({ projectId, id, auth, signal } = {}) {
  const q = buildQuery({ projectId });
  return apiJson(`${BASE}/recipes/${encodeURIComponent(String(id || ''))}/export${q}`, {
    headers: buildAuthHeaders(auth),
    signal,
  });
}

export function importRecipeJson({ projectId, payload = {}, auth, signal } = {}) {
  const q = buildQuery({ projectId });
  return apiJson(`${BASE}/recipes/import${q}`, {
    method: 'POST',
    headers: buildAuthHeaders(auth),
    body: withScopedProjectId(payload, projectId),
    signal,
  });
}

// ==================== LIVE PREVIEW & PLC DOWNLOAD ====================

export function fetchRecipePreview({ projectId, id, auth, signal } = {}) {
  const q = buildQuery({ projectId });
  return apiJson(`${BASE}/recipes/${encodeURIComponent(String(id || ''))}/preview${q}`, {
    headers: buildAuthHeaders(auth),
    signal,
  });
}

export function downloadRecipeToPlc({ projectId, id, payload = {}, auth, signal } = {}) {
  const q = buildQuery({ projectId });
  return apiJson(`${BASE}/recipes/${encodeURIComponent(String(id || ''))}/download${q}`, {
    method: 'POST',
    headers: buildAuthHeaders(auth),
    body: withScopedProjectId(payload, projectId),
    signal,
  });
}

// ==================== EXECUTION AUDIT HISTORY ====================

export function fetchExecutions({
  projectId,
  templateId = '',
  recipeId = '',
  status = '',
  direction = '',
  page = 1,
  limit = 25,
  auth,
  signal,
} = {}) {
  const q = buildQuery({
    projectId,
    templateId,
    recipeId,
    status,
    direction,
    page,
    limit,
  });
  return apiJson(`${BASE}/executions${q}`, {
    headers: buildAuthHeaders(auth),
    signal,
  });
}

export function fetchExecutionDetail({ projectId, id, auth, signal } = {}) {
  const q = buildQuery({ projectId });
  return apiJson(`${BASE}/executions/${encodeURIComponent(String(id || ''))}${q}`, {
    headers: buildAuthHeaders(auth),
    signal,
  });
}

export function buildExecutionsExportUrl({
  projectId,
  format = 'csv',
  templateId = '',
  recipeId = '',
  status = '',
  direction = '',
} = {}) {
  const ext = format === 'html' ? 'html' : 'csv';
  const q = buildQuery({
    projectId,
    templateId,
    recipeId,
    status,
    direction,
  });
  return `${BASE}/executions/export.${ext}${q}`;
}
