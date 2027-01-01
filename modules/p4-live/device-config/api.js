// Pure HTTP API Adapter Layer for P4 Live · Device Config Module.
// STRICTLY ZERO DOM access, ZERO business logic, ZERO store imports.

import { apiJson } from '../contracts/hostBridge.js';

function encodePid(projectId) {
  return encodeURIComponent(String(projectId || '').trim());
}

function isAbortError(err) {
  return err?.name === 'AbortError' || err?.code === 20;
}

export async function fetchDeviceConfig(projectId, { signal } = {}) {
  const pid = encodePid(projectId);
  return apiJson(`/api/device-config?project_id=${pid}`, { method: 'GET', signal });
}

export async function mutateDeviceConfig(
  projectId,
  { changes = [], column_changes = [] } = {},
  { signal } = {}
) {
  const pidRaw = String(projectId || '').trim();
  const pid = encodePid(pidRaw);
  return apiJson(`/api/device-config?project_id=${pid}`, {
    method: 'POST',
    body: {
      project_id: pidRaw,
      projectId: pidRaw,
      changes,
      column_changes,
    },
    signal,
  });
}

export async function createDevice(projectId, values, { signal } = {}) {
  return mutateDeviceConfig(
    projectId,
    {
      changes: [{ action: 'create', values }],
      column_changes: [],
    },
    { signal }
  );
}

export async function updateDevice(projectId, { id, revision, values }, { signal } = {}) {
  return mutateDeviceConfig(
    projectId,
    {
      changes: [{ action: 'update', id, revision, values }],
      column_changes: [],
    },
    { signal }
  );
}

export async function deleteDevice(projectId, { id, revision }, { signal } = {}) {
  return mutateDeviceConfig(
    projectId,
    {
      changes: [{ action: 'delete', id, revision }],
      column_changes: [],
    },
    { signal }
  );
}

export async function addCustomColumn(projectId, label, { signal } = {}) {
  return mutateDeviceConfig(
    projectId,
    {
      changes: [],
      column_changes: [{ action: 'create', label }],
    },
    { signal }
  );
}

export async function deleteCustomColumn(projectId, { id, revision }, { signal } = {}) {
  return mutateDeviceConfig(
    projectId,
    {
      changes: [],
      column_changes: [{ action: 'delete', id, revision }],
    },
    { signal }
  );
}

export async function fetchTagLimit(projectId, { signal } = {}) {
  const pid = encodePid(projectId);
  return apiJson(`/api/projects/${pid}/tag-limit`, { method: 'GET', signal });
}

export async function updateTagLimit(projectId, tagLimit, { signal } = {}) {
  const pid = encodePid(projectId);
  return apiJson(`/api/projects/${pid}/tag-limit`, {
    method: 'PUT',
    body: { tagLimit },
    signal,
  });
}

export async function fetchProtocols({ signal } = {}) {
  try {
    return await apiJson('/api/v1/protocols', { method: 'GET', signal });
  } catch (err) {
    if (isAbortError(err)) throw err;
    try {
      return await apiJson('/api/protocols', { method: 'GET', signal });
    } catch (fallbackErr) {
      if (isAbortError(fallbackErr)) throw fallbackErr;
      return { ok: false, protocols: [] };
    }
  }
}

export async function fetchCommunicationDrivers({ signal } = {}) {
  try {
    return await apiJson('/api/communication/drivers', { method: 'GET', signal });
  } catch (err) {
    if (isAbortError(err)) throw err;
    return { ok: false, drivers: [] };
  }
}

export async function fetchCatalogOverview({ signal } = {}) {
  try {
    return await apiJson('/api/v1/catalog/overview', { method: 'GET', signal });
  } catch (err) {
    if (isAbortError(err)) throw err;
    return { ok: false, entries: [], deviceTypes: [] };
  }
}
