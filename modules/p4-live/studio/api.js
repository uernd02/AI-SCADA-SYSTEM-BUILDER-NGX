// Pure HTTP API Adapter Layer for P4 Live Studio Module.
// ZERO DOM access, ZERO business logic, ZERO store imports.

import { apiJson } from '../contracts/hostBridge.js';

export async function fetchStudioSnapshot({
  projectId,
  page = 1,
  limit = 25,
  q = '',
  deviceId = '',
  quality = '',
  signal = undefined,
} = {}) {
  const params = new URLSearchParams();
  if (projectId) params.set('projectId', String(projectId));
  params.set('page', String(page));
  params.set('limit', String(limit));
  if (q) params.set('q', String(q));
  if (deviceId) params.set('deviceId', String(deviceId));
  if (quality) params.set('quality', String(quality));

  return apiJson(`/api/modules/real-time-overview/snapshot?${params.toString()}`, {
    method: 'GET',
    signal,
  });
}

export async function fetchDeviceInspectorSnapshot({
  projectId,
  deviceId,
  page = 1,
  limit = 250,
  signal = undefined,
} = {}) {
  if (!projectId || !deviceId) {
    return null;
  }
  const params = new URLSearchParams();
  params.set('projectId', String(projectId));
  params.set('deviceId', String(deviceId));
  params.set('page', String(page));
  params.set('limit', String(limit));

  return apiJson(`/api/modules/real-time-overview/snapshot?${params.toString()}`, {
    method: 'GET',
    signal,
  });
}

export async function writeTagValue({
  projectId,
  mappingId,
  value,
  actor = 'operator',
  signal = undefined,
} = {}) {
  return apiJson('/api/modules/real-time-overview/write', {
    method: 'POST',
    body: {
      projectId,
      mappingId,
      value,
      actor,
    },
    signal,
  });
}

export async function fetchBlueprintMeta({
  projectId,
  signal = undefined,
} = {}) {
  if (!projectId) {
    return { ok: false, notFound: true, blueprint: null, sceneCount: 0 };
  }
  try {
    const data = await apiJson(
      `/api/design-studio/scenes?projectId=${encodeURIComponent(String(projectId))}`,
      { method: 'GET', signal }
    );
    const scenes = Array.isArray(data?.scenes) ? data.scenes : [];
    const primaryScene = scenes[0] || null;
    return {
      ok: true,
      notFound: scenes.length === 0,
      sceneCount: scenes.length,
      blueprint: primaryScene,
    };
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    return {
      ok: false,
      notFound: err?.status === 404,
      status: err?.status || 0,
      error: err?.message || 'Design Studio scene metadata unavailable',
      sceneCount: 0,
      blueprint: null,
    };
  }
}
