// HTTP + SSE Transport Adapter for Design Builder AI Sidecar (`/api/design-agent/*`).
// Clean Architecture Rule:
//   - Transport ONLY: zero DOM access, zero UI state, zero secret persistence.
//   - All requests use `credentials: 'same-origin'` and `X-Requested-With: XMLHttpRequest` (CSRF-safe).
//   - JSON `Content-Type` header sent on all JSON mutations.

import { parseFilenameFromDisposition } from '../domain/threadState.js';

export const DEFAULT_AGENT_API_BASE = '/api/design-agent';
export const DEFAULT_COMPONENT_LIBRARY_BASE = '/api/component-library';
const MAX_LIBRARY_CACHE_ENTRIES = 500;

function enc(val) {
  return encodeURIComponent(String(val ?? ''));
}

function isSafeSameOriginPath(raw) {
  const s = String(raw ?? '').trim();
  if (!s || !s.startsWith('/') || s.startsWith('//')) return false;
  if (/[\s"'<>\\]/.test(s)) return false;
  return true;
}

function normalizeLibraryAssetUrl(assetRef, libraryBase) {
  if (!assetRef) return '';
  if (typeof assetRef === 'string') {
    const trimmed = assetRef.trim();
    if (!trimmed || trimmed.startsWith('//') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
      return '';
    }
    if (trimmed.startsWith('/')) {
      return isSafeSameOriginPath(trimmed) ? trimmed : '';
    }
    const candidate = `${libraryBase}/${trimmed.replace(/^\/+/, '')}`;
    return isSafeSameOriginPath(candidate) ? candidate : '';
  }
  const mounted = String(assetRef.mountedUrl || '').trim();
  if (isSafeSameOriginPath(mounted)) return mounted;
  const rel = String(assetRef.url || '').trim();
  if (!rel || rel.startsWith('//') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rel)) return '';
  if (rel.startsWith(libraryBase) && isSafeSameOriginPath(rel)) return rel;
  if (rel.startsWith('/api/') && isSafeSameOriginPath(rel)) return rel;
  if (rel.startsWith('/')) {
    const candidate = `${libraryBase}${rel}`;
    return isSafeSameOriginPath(candidate) ? candidate : '';
  }
  const candidate = `${libraryBase}/${rel.replace(/^\/+/, '')}`;
  return isSafeSameOriginPath(candidate) ? candidate : '';
}

function normalizeLibraryComponent(raw, libraryBase) {
  const comp = raw?.component && typeof raw.component === 'object' ? raw.component : raw;
  if (!comp || typeof comp !== 'object' || (!comp.id && !comp.slug && !comp.name)) {
    return null;
  }
  const asset2dUrl =
    (typeof comp.asset2dUrl === 'string' && normalizeLibraryAssetUrl(comp.asset2dUrl, libraryBase)) ||
    normalizeLibraryAssetUrl(comp.assets?.['2d'], libraryBase);
  const asset3dUrl =
    (typeof comp.asset3dUrl === 'string' && normalizeLibraryAssetUrl(comp.asset3dUrl, libraryBase)) ||
    normalizeLibraryAssetUrl(comp.assets?.['3d'], libraryBase);
  const thumbUrl =
    (typeof comp.thumbUrl === 'string' && normalizeLibraryAssetUrl(comp.thumbUrl, libraryBase)) ||
    normalizeLibraryAssetUrl(comp.assets?.thumb, libraryBase);

  return {
    ...comp,
    asset2dUrl: asset2dUrl || '',
    asset3dUrl: asset3dUrl || '',
    thumbUrl: thumbUrl || '',
    ports: Array.isArray(comp.ports) ? comp.ports : [],
    parts: Array.isArray(comp.parts) ? comp.parts : [],
  };
}

/**
 * Create a Design Builder AI HTTP + SSE transport adapter instance.
 * @param {{ baseUrl?: string, componentLibraryBaseUrl?: string, fetchImpl?: typeof fetch }} [options]
 */
export function createDesignAgentApi({
  baseUrl = DEFAULT_AGENT_API_BASE,
  componentLibraryBaseUrl = DEFAULT_COMPONENT_LIBRARY_BASE,
  fetchImpl = undefined,
} = {}) {
  const apiBase = String(baseUrl || DEFAULT_AGENT_API_BASE).replace(/\/+$/, '');
  const libraryBase = String(componentLibraryBaseUrl || DEFAULT_COMPONENT_LIBRARY_BASE).replace(
    /\/+$/,
    ''
  );
  /** @type {Map<string, Promise<Record<string, any> | null>>} */
  const libraryComponentCache = new Map();
  const doFetch = (...args) => {
    const fn = fetchImpl || globalThis.fetch;
    if (typeof fn !== 'function') {
      throw new Error('Global fetch API is unavailable.');
    }
    return fn(...args);
  };

  async function requestJson(path, { method = 'GET', body = undefined, signal = undefined } = {}) {
    const upper = String(method || 'GET').toUpperCase();
    const hasJsonBody = body !== undefined || upper === 'POST' || upper === 'PUT' || upper === 'PATCH';
    const headers = {
      'X-Requested-With': 'XMLHttpRequest',
    };
    if (hasJsonBody) {
      headers['Content-Type'] = 'application/json';
    }

    const res = await doFetch(`${apiBase}${path}`, {
      method: upper,
      credentials: 'same-origin',
      headers,
      signal,
      ...(hasJsonBody ? { body: JSON.stringify(body !== undefined ? body : {}) } : {}),
    });

    const text = await res.text();
    let parsed = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = { raw: text };
      }
    }

    if (!res.ok) {
      const detail = parsed?.detail || parsed?.error || parsed?.message || `HTTP ${res.status}`;
      const err = new Error(typeof detail === 'string' ? detail : JSON.stringify(detail));
      err.status = res.status;
      err.payload = parsed;
      throw err;
    }

    return parsed || {};
  }

  // -------------------------------------------------------------------------
  // Health
  // -------------------------------------------------------------------------

  async function getHealth({ signal } = {}) {
    return requestJson('/health', { method: 'GET', signal });
  }

  // -------------------------------------------------------------------------
  // Conversation Threads
  // -------------------------------------------------------------------------

  async function listThreads(projectId = null, { limit = 50, signal } = {}) {
    const params = new URLSearchParams();
    params.set('limit', String(limit));
    if (projectId) params.set('project_id', String(projectId));
    return requestJson(`/api/v1/threads?${params.toString()}`, { method: 'GET', signal });
  }

  async function createThread({ projectId = null, sceneId = null, title = undefined } = {}) {
    const payload = {};
    if (projectId !== null && projectId !== undefined) payload.project_id = projectId;
    if (sceneId !== null && sceneId !== undefined) payload.scene_id = sceneId;
    if (title !== undefined) payload.title = title;
    return requestJson('/api/v1/threads', { method: 'POST', body: payload });
  }

  async function updateThread(threadId, { title = undefined, is_pinned = undefined } = {}) {
    const payload = {};
    if (title !== undefined) payload.title = title;
    if (is_pinned !== undefined) payload.is_pinned = Boolean(is_pinned);
    return requestJson(`/api/v1/threads/${enc(threadId)}`, { method: 'PATCH', body: payload });
  }

  async function deleteThread(threadId) {
    return requestJson(`/api/v1/threads/${enc(threadId)}`, { method: 'DELETE' });
  }

  async function getThreadMessages(threadId, { limit = 120, signal } = {}) {
    return requestJson(`/api/v1/threads/${enc(threadId)}/messages?limit=${enc(limit)}`, {
      method: 'GET',
      signal,
    });
  }

  // -------------------------------------------------------------------------
  // Non-Blocking Tasks & SSE Streaming
  // -------------------------------------------------------------------------

  async function listTasks({ threadId = null, signal } = {}) {
    const query = threadId ? `?thread_id=${enc(threadId)}` : '';
    return requestJson(`/api/v1/tasks${query}`, { method: 'GET', signal });
  }

  async function getTask(taskId, { signal } = {}) {
    return requestJson(`/api/v1/tasks/${enc(taskId)}`, { method: 'GET', signal });
  }

  async function submitTask(payload, { signal } = {}) {
    return requestJson('/api/v1/tasks', { method: 'POST', body: payload || {}, signal });
  }

  async function cancelTask(taskId) {
    return requestJson(`/api/v1/tasks/${enc(taskId)}/cancel`, { method: 'POST', body: {} });
  }

  /**
   * Stream real-time Server-Sent Events (SSE) for a background task.
   * Never throws on AbortError; reports completion/failure cleanly via `onClose`.
   *
   * @param {string} taskId
   * @param {{ onEvent?: (evt: any) => void, onClose?: (info: { aborted: boolean, error: Error | null }) => void, signal?: AbortSignal }} [handlers]
   */
  async function streamTaskEvents(taskId, { onEvent, onClose, signal } = {}) {
    let streamError = null;
    try {
      const res = await doFetch(`${apiBase}/api/v1/tasks/${enc(taskId)}/events`, {
        method: 'GET',
        credentials: 'same-origin',
        headers: {
          Accept: 'text/event-stream',
          'X-Requested-With': 'XMLHttpRequest',
        },
        signal,
      });

      if (!res.ok || !res.body) {
        throw new Error(`SSE stream failed (HTTP ${res.status})`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      const flushFrame = (frameText) => {
        if (signal?.aborted) return;
        const lines = frameText.split(/\r?\n/);
        let eventName = '';
        const dataLines = [];
        for (const line of lines) {
          if (!line || line.startsWith(':')) continue;
          if (line.startsWith('event:')) {
            eventName = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trimStart());
          }
        }
        if (dataLines.length === 0) return;
        const rawJson = dataLines.join('\n');
        try {
          const evt = JSON.parse(rawJson);
          if (evt && typeof evt === 'object' && !evt.kind && eventName) {
            evt.kind = eventName;
          }
          onEvent?.(evt);
        } catch {
          // Ignore malformed keepalive/heartbeat chunk
        }
      };

      while (!signal?.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split(/\r?\n\r?\n/);
        buffer = frames.pop() || '';
        for (const frame of frames) {
          if (frame.trim()) flushFrame(frame);
        }
      }
      if (buffer.trim() && !signal?.aborted) {
        flushFrame(buffer);
      }
    } catch (err) {
      if (!signal?.aborted && err?.name !== 'AbortError') {
        streamError = err instanceof Error ? err : new Error(String(err));
      }
    } finally {
      onClose?.({ aborted: Boolean(signal?.aborted), error: streamError });
    }
  }

  // -------------------------------------------------------------------------
  // Previews -> Apply / Library / Template / Download
  // -------------------------------------------------------------------------

  async function listPreviews(threadId = null, { limit = 30, signal } = {}) {
    const params = new URLSearchParams();
    params.set('limit', String(limit));
    if (threadId) params.set('thread_id', String(threadId));
    return requestJson(`/api/v1/previews?${params.toString()}`, { method: 'GET', signal });
  }

  async function getPreview(previewId, { signal } = {}) {
    return requestJson(`/api/v1/previews/${enc(previewId)}`, { method: 'GET', signal });
  }

  async function applyPreview(previewId, body = {}) {
    return requestJson(`/api/v1/previews/${enc(previewId)}/apply`, { method: 'POST', body });
  }

  async function saveToLibrary(previewId, body = {}) {
    return requestJson(`/api/v1/previews/${enc(previewId)}/save-library`, { method: 'POST', body });
  }

  async function saveToTemplate(previewId, body = {}) {
    return requestJson(`/api/v1/previews/${enc(previewId)}/save-template`, { method: 'POST', body });
  }

  async function downloadPreview(previewId, fmt = 'zip', { signal } = {}) {
    const normFmt = String(fmt || 'zip').trim().toLowerCase();
    const res = await doFetch(
      `${apiBase}/api/v1/previews/${enc(previewId)}/download/${enc(normFmt)}`,
      {
        method: 'GET',
        credentials: 'same-origin',
        headers: { 'X-Requested-With': 'XMLHttpRequest' },
        signal,
      }
    );
    if (!res.ok) {
      let msg = `Download failed (HTTP ${res.status})`;
      try {
        const j = await res.json();
        msg = j.detail || j.error || msg;
      } catch {
        // ignore non-JSON error body
      }
      const err = new Error(msg);
      err.status = res.status;
      throw err;
    }
    const blob = await res.blob();
    const fallback = `${previewId}.${normFmt}`;
    const filename = parseFilenameFromDisposition(res.headers.get('content-disposition'), fallback);
    const contentType = res.headers.get('content-type') || 'application/octet-stream';
    return { blob, filename, contentType };
  }

  // -------------------------------------------------------------------------
  // Platform Control Plane (Models, RAM Secrets, Health, Skills, Rules, etc.)
  // -------------------------------------------------------------------------

  async function getModels({ signal } = {}) {
    return requestJson('/api/v1/models', { method: 'GET', signal });
  }

  async function updateModelConfig(body = {}) {
    return requestJson('/api/v1/models/config', { method: 'POST', body });
  }

  async function setModelSecret(body = {}) {
    return requestJson('/api/v1/models/secrets', { method: 'POST', body });
  }

  async function probeModelsHealth({ signal } = {}) {
    return requestJson('/api/v1/models/health', { method: 'GET', signal });
  }

  async function getSkills({ signal } = {}) {
    return requestJson('/api/v1/skills', { method: 'GET', signal });
  }

  async function reloadSkills() {
    return requestJson('/api/v1/skills/reload', { method: 'POST', body: {} });
  }

  async function getRules({ signal } = {}) {
    return requestJson('/api/v1/rules', { method: 'GET', signal });
  }

  async function reloadRules() {
    return requestJson('/api/v1/rules/reload', { method: 'POST', body: {} });
  }

  async function getRoutes({ signal } = {}) {
    return requestJson('/api/v1/routes', { method: 'GET', signal });
  }

  async function getTools({ tags = null, signal } = {}) {
    const query = tags ? `?tags=${enc(Array.isArray(tags) ? tags.join(',') : tags)}` : '';
    return requestJson(`/api/v1/tools${query}`, { method: 'GET', signal });
  }

  async function getProtocols({ signal } = {}) {
    return requestJson('/api/v1/protocols', { method: 'GET', signal });
  }

  async function getChannels({ signal } = {}) {
    return requestJson('/api/v1/channels', { method: 'GET', signal });
  }

  // -------------------------------------------------------------------------
  // Design Component Library Lookup (In-Memory Cached)
  // -------------------------------------------------------------------------

  function setLibraryCacheEntry(cacheKey, promiseVal) {
    if (!cacheKey) return;
    if (libraryComponentCache.has(cacheKey)) {
      libraryComponentCache.delete(cacheKey);
    }
    while (libraryComponentCache.size >= MAX_LIBRARY_CACHE_ENTRIES) {
      const oldestKey = libraryComponentCache.keys().next().value;
      if (oldestKey === undefined) break;
      libraryComponentCache.delete(oldestKey);
    }
    libraryComponentCache.set(cacheKey, promiseVal);
  }

  /**
   * Fetch and cache a Design Library component by id or slug so its real
   * `asset2dUrl`, `asset3dUrl`, `ports`, and `parts` are fetched at most once.
   * Note: shared cache fetches are intentionally NOT bound to a single caller's
   * AbortSignal so aborting caller A never poisons caller B.
   *
   * @param {string} idOrSlug
   * @param {{ signal?: AbortSignal }} [options]
   * @returns {Promise<Record<string, any> | null>}
   */
  async function getLibraryComponent(idOrSlug, { signal } = {}) {
    const key = String(idOrSlug ?? '').trim();
    if (!key || signal?.aborted) return null;

    let reqPromise = libraryComponentCache.get(key);
    if (!reqPromise) {
      reqPromise = (async () => {
        try {
          const res = await doFetch(`${libraryBase}/components/${enc(key)}`, {
            method: 'GET',
            credentials: 'same-origin',
            headers: {
              Accept: 'application/json',
              'X-Requested-With': 'XMLHttpRequest',
            },
          });

          if (res.status === 404) {
            // Cache negative lookup so missing custom/provisional slugs do not hammer the server
            return null;
          }
          if (!res.ok) {
            libraryComponentCache.delete(key);
            return null;
          }

          const text = await res.text();
          if (!text) {
            libraryComponentCache.delete(key);
            return null;
          }
          let parsed = null;
          try {
            parsed = JSON.parse(text);
          } catch {
            libraryComponentCache.delete(key);
            return null;
          }

          const normalized = normalizeLibraryComponent(parsed, libraryBase);
          if (!normalized) {
            libraryComponentCache.delete(key);
            return null;
          }

          const resolvedP = Promise.resolve(normalized);
          setLibraryCacheEntry(key, resolvedP);
          if (normalized.id && normalized.id !== key && !libraryComponentCache.has(normalized.id)) {
            setLibraryCacheEntry(normalized.id, resolvedP);
          }
          if (normalized.slug && normalized.slug !== key && !libraryComponentCache.has(normalized.slug)) {
            setLibraryCacheEntry(normalized.slug, resolvedP);
          }
          return normalized;
        } catch {
          libraryComponentCache.delete(key);
          return null;
        }
      })();

      setLibraryCacheEntry(key, reqPromise);
    }

    const result = await reqPromise;
    return signal?.aborted ? null : result;
  }

  return {
    getHealth,
    listThreads,
    createThread,
    updateThread,
    deleteThread,
    getThreadMessages,
    listTasks,
    getTask,
    submitTask,
    cancelTask,
    streamTaskEvents,
    listPreviews,
    getPreview,
    applyPreview,
    saveToLibrary,
    saveToTemplate,
    downloadPreview,
    getModels,
    updateModelConfig,
    setModelSecret,
    probeModelsHealth,
    getSkills,
    reloadSkills,
    getRules,
    reloadRules,
    getRoutes,
    getTools,
    getProtocols,
    getChannels,
    getLibraryComponent,
  };
}

// Default singleton adapter exports for direct imports
const defaultApi = createDesignAgentApi();

export const {
  getHealth,
  listThreads,
  createThread,
  updateThread,
  deleteThread,
  getThreadMessages,
  listTasks,
  getTask,
  submitTask,
  cancelTask,
  streamTaskEvents,
  listPreviews,
  getPreview,
  applyPreview,
  saveToLibrary,
  saveToTemplate,
  downloadPreview,
  getModels,
  updateModelConfig,
  setModelSecret,
  probeModelsHealth,
  getSkills,
  reloadSkills,
  getRules,
  reloadRules,
  getRoutes,
  getTools,
  getProtocols,
  getChannels,
  getLibraryComponent,
} = defaultApi;

export default defaultApi;
