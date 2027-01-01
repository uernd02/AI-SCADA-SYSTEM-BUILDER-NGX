// HTTP & SSE API Client for Build Design (2D/3D Studio).
// Connects cleanly to:
//   - /api/component-library/*
//   - /api/design-studio/*
//   - /api/plant-orchestrator/*
//   - /api/communication/*
// Passes credentials: 'same-origin' and IEC 62443 RBAC headers on every call.

const ALLOWED_COMM_WRITE_ROUTES = Object.freeze(
  new Set([
    's7-write',
    'opc-ua-write',
    'bacnet-write',
    'dnp3-tcp-write',
    'dnp3-serial-write',
    'ethernet-ip-write',
    'raw-tcp-write',
    'slmp-write',
    'ethercat-write',
    'mqtt-publish',
    'modbus-write',
  ])
);

export function createStudioApi(getAuthContext) {
  function resolveAuth() {
    const ctx = typeof getAuthContext === 'function' ? getAuthContext() : {};
    const role = String(ctx?.role || 'engineer').trim().toLowerCase() || 'engineer';
    const actor = String(ctx?.actor || role || 'engineer').trim() || 'engineer';
    const commScope = String(ctx?.commScope || '').trim();
    const isStandalone = Boolean(ctx?.isStandalone || ctx?.mode === 'standalone');
    return { role, actor, commScope, isStandalone };
  }

  function rejectStandaloneMutation(actionLabel = 'Mutation') {
    const err = new Error(`${actionLabel} is disabled in read-only Standalone Operator Runtime.`);
    err.status = 403;
    err.code = 'READ_ONLY_RUNTIME';
    return Promise.reject(err);
  }

  function resolveCommScope(scope) {
    const { commScope } = resolveAuth();
    if (commScope) return commScope;
    return scope !== undefined && scope !== null && String(scope).trim() !== ''
      ? String(scope).trim()
      : 'global';
  }

  async function requestJson(url, { method = 'GET', body, headers = {}, signal } = {}) {
    const { role, actor } = resolveAuth();
    const reqHeaders = {
      Accept: 'application/json',
      'x-scada-role': role,
      'x-user-role': role,
      'x-user-actor': actor,
      ...headers,
    };
    const init = {
      method,
      credentials: 'same-origin',
      headers: reqHeaders,
      signal,
    };
    if (body !== undefined) {
      reqHeaders['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }

    const res = await fetch(url, init);
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }

    if (!res.ok) {
      const err = new Error(data?.error || `Request failed (${res.status} ${res.statusText})`);
      err.status = res.status;
      err.code = data?.code || 'HTTP_ERROR';
      err.data = data;
      err.references = data?.references;
      err.confirmRequired = Boolean(data?.confirmRequired);
      err.sboRequired = Boolean(data?.sboRequired);
      err.retryAfterMs = data?.retryAfterMs;
      err.min = data?.min;
      err.max = data?.max;
      throw err;
    }

    return data ?? { ok: true };
  }

  // ==================== COMPONENT LIBRARY ====================
  const componentLibrary = {
    listCategories() {
      return requestJson('/api/component-library/categories');
    },
    search({ q = '', category = '', isaRole = '', has3d, has2d, limit = 500, offset = 0 } = {}) {
      const params = new URLSearchParams();
      if (q) params.set('q', q);
      if (category) params.set('category', category);
      if (isaRole) params.set('isaRole', isaRole);
      if (has3d !== undefined) params.set('has3d', String(Boolean(has3d)));
      if (has2d !== undefined) params.set('has2d', String(Boolean(has2d)));
      params.set('limit', String(limit));
      params.set('offset', String(offset));
      const path = q ? '/api/component-library/search' : '/api/component-library/components';
      return requestJson(`${path}?${params.toString()}`);
    },
    getComponent(idOrSlug) {
      return requestJson(`/api/component-library/components/${encodeURIComponent(idOrSlug)}`);
    },
    createComponent(payload) {
      return requestJson('/api/component-library/components', {
        method: 'POST',
        body: payload,
      });
    },
    updateComponent(idOrSlug, patch) {
      return requestJson(`/api/component-library/components/${encodeURIComponent(idOrSlug)}`, {
        method: 'PUT',
        body: patch,
      });
    },
    uploadAsset(idOrSlug, { kind, filename, contentBase64, autoExtract = true }) {
      return requestJson(`/api/component-library/components/${encodeURIComponent(idOrSlug)}/assets`, {
        method: 'POST',
        body: { kind, filename, contentBase64, autoExtract },
      });
    },
    deleteComponent(idOrSlug, { force = false } = {}) {
      const qs = force ? '?force=true' : '';
      return requestJson(`/api/component-library/components/${encodeURIComponent(idOrSlug)}${qs}`, {
        method: 'DELETE',
      });
    },
    listPlantTemplates({ category = '', q = '', limit = 500, offset = 0 } = {}) {
      const params = new URLSearchParams();
      if (category) params.set('category', category);
      if (q) params.set('q', q);
      if (limit !== undefined) params.set('limit', String(limit));
      if (offset) params.set('offset', String(offset));
      const qs = params.toString() ? `?${params.toString()}` : '';
      return requestJson(`/api/component-library/templates${qs}`);
    },
    getPlantTemplate(idOrSlug) {
      return requestJson(`/api/component-library/templates/${encodeURIComponent(idOrSlug)}`);
    },
    savePlantTemplate(payload) {
      return requestJson('/api/component-library/templates', {
        method: 'POST',
        body: payload,
      });
    },
    deletePlantTemplate(idOrSlug) {
      return requestJson(`/api/component-library/templates/${encodeURIComponent(idOrSlug)}`, {
        method: 'DELETE',
      });
    },
  };

  // ==================== DESIGN STUDIO ====================
  const designStudio = {
    getProjectScene(projectId, { name = '', isaProfile = '' } = {}) {
      const params = new URLSearchParams();
      if (name) params.set('name', name);
      if (isaProfile) params.set('isaProfile', isaProfile);
      const qs = params.toString() ? `?${params.toString()}` : '';
      return requestJson(`/api/design-studio/project/${encodeURIComponent(projectId)}/scene${qs}`);
    },
    getProjectComm(projectId) {
      return requestJson(`/api/design-studio/project/${encodeURIComponent(projectId)}/comm`);
    },
    setProjectFeatureMode(projectId, payload) {
      return requestJson(`/api/design-studio/project/${encodeURIComponent(projectId)}/feature-mode`, {
        method: 'PUT',
        body: payload,
      });
    },
    getScene(sceneId) {
      return requestJson(`/api/design-studio/scenes/${encodeURIComponent(sceneId)}`);
    },
    updateScene(sceneId, patch) {
      return requestJson(`/api/design-studio/scenes/${encodeURIComponent(sceneId)}`, {
        method: 'PUT',
        body: patch,
      });
    },
    upsertLayer(sceneId, payload) {
      return requestJson(`/api/design-studio/scenes/${encodeURIComponent(sceneId)}/layers`, {
        method: 'POST',
        body: payload,
      });
    },
    deleteLayer(sceneId, layerId) {
      return requestJson(
        `/api/design-studio/scenes/${encodeURIComponent(sceneId)}/layers/${encodeURIComponent(layerId)}`,
        { method: 'DELETE' }
      );
    },
    addNode(sceneId, payload) {
      return requestJson(`/api/design-studio/scenes/${encodeURIComponent(sceneId)}/nodes`, {
        method: 'POST',
        body: payload,
      });
    },
    updateNode(sceneId, nodeId, patch) {
      return requestJson(
        `/api/design-studio/scenes/${encodeURIComponent(sceneId)}/nodes/${encodeURIComponent(nodeId)}`,
        { method: 'PUT', body: patch }
      );
    },
    deleteNode(sceneId, nodeId) {
      return requestJson(
        `/api/design-studio/scenes/${encodeURIComponent(sceneId)}/nodes/${encodeURIComponent(nodeId)}`,
        { method: 'DELETE' }
      );
    },
    addEdge(sceneId, payload) {
      return requestJson(`/api/design-studio/scenes/${encodeURIComponent(sceneId)}/edges`, {
        method: 'POST',
        body: payload,
      });
    },
    updateEdge(sceneId, edgeId, patch) {
      return requestJson(
        `/api/design-studio/scenes/${encodeURIComponent(sceneId)}/edges/${encodeURIComponent(edgeId)}`,
        { method: 'PUT', body: patch }
      );
    },
    deleteEdge(sceneId, edgeId) {
      return requestJson(
        `/api/design-studio/scenes/${encodeURIComponent(sceneId)}/edges/${encodeURIComponent(edgeId)}`,
        { method: 'DELETE' }
      );
    },
    upsertBinding(sceneId, nodeId, payload) {
      return requestJson(
        `/api/design-studio/scenes/${encodeURIComponent(sceneId)}/nodes/${encodeURIComponent(nodeId)}/bindings`,
        { method: 'POST', body: payload }
      );
    },
    autoBindNode(sceneId, nodeId, payload = {}) {
      return requestJson(
        `/api/design-studio/scenes/${encodeURIComponent(sceneId)}/nodes/${encodeURIComponent(nodeId)}/auto-bind`,
        { method: 'POST', body: payload }
      );
    },
    deleteBinding(sceneId, bindingId) {
      return requestJson(
        `/api/design-studio/scenes/${encodeURIComponent(sceneId)}/bindings/${encodeURIComponent(bindingId)}`,
        { method: 'DELETE' }
      );
    },
    listLogicRules(sceneId, nodeId) {
      return requestJson(
        `/api/design-studio/scenes/${encodeURIComponent(sceneId)}/nodes/${encodeURIComponent(nodeId)}/rules`
      );
    },
    upsertLogicRule(sceneId, nodeId, payload) {
      return requestJson(
        `/api/design-studio/scenes/${encodeURIComponent(sceneId)}/nodes/${encodeURIComponent(nodeId)}/rules`,
        { method: 'POST', body: payload }
      );
    },
    deleteLogicRule(sceneId, nodeId, ruleId) {
      return requestJson(
        `/api/design-studio/scenes/${encodeURIComponent(sceneId)}/nodes/${encodeURIComponent(nodeId)}/rules/${encodeURIComponent(ruleId)}`,
        { method: 'DELETE' }
      );
    },
    applyBlueprint(sceneId, payload) {
      return requestJson(`/api/design-studio/scenes/${encodeURIComponent(sceneId)}/apply-blueprint`, {
        method: 'POST',
        body: payload,
      });
    },
    validateScene(sceneId) {
      return requestJson(`/api/design-studio/scenes/${encodeURIComponent(sceneId)}/validate`, {
        method: 'POST',
        body: {},
      });
    },
    listRevisions(sceneId) {
      return requestJson(`/api/design-studio/scenes/${encodeURIComponent(sceneId)}/revisions`);
    },
    saveRevision(sceneId, { comment = '' } = {}) {
      return requestJson(`/api/design-studio/scenes/${encodeURIComponent(sceneId)}/revisions`, {
        method: 'POST',
        body: { comment },
      });
    },
    rollbackRevision(sceneId, revNum) {
      return requestJson(
        `/api/design-studio/scenes/${encodeURIComponent(sceneId)}/revisions/${encodeURIComponent(revNum)}/rollback`,
        { method: 'POST', body: {} }
      );
    },
    getLiveTelemetry(sceneId) {
      return requestJson(`/api/design-studio/scenes/${encodeURIComponent(sceneId)}/live`);
    },
    selectProtectedWrite(sceneId, payload) {
      const { role, actor } = resolveAuth();
      return requestJson(`/api/design-studio/scenes/${encodeURIComponent(sceneId)}/write/select`, {
        method: 'POST',
        body: { ...payload, role, actor },
      });
    },
    executeProtectedWrite(sceneId, payload) {
      const { role, actor } = resolveAuth();
      const body = { ...payload, role, actor };
      if (payload?.sboToken !== undefined) {
        body.sboToken = payload.sboToken;
      }
      return requestJson(`/api/design-studio/scenes/${encodeURIComponent(sceneId)}/write`, {
        method: 'POST',
        body,
      });
    },
    executeWrite(sceneId, payload) {
      return designStudio.executeProtectedWrite(sceneId, payload);
    },
    // ---- Dynamic Zones, Hybrid Main View, Inter-Zone Links & ISA-18.2 Alarm Ack ----
    listZones(sceneId) {
      const { isStandalone } = resolveAuth();
      if (isStandalone) {
        return requestJson('/api/modules/design-studio/zones');
      }
      return requestJson(`/api/design-studio/scenes/${encodeURIComponent(sceneId)}/zones`);
    },
    setupZones(sceneId, payload) {
      if (resolveAuth().isStandalone) return rejectStandaloneMutation('Zone setup');
      return requestJson(`/api/design-studio/scenes/${encodeURIComponent(sceneId)}/zones/setup`, {
        method: 'POST',
        body: payload,
      });
    },
    createZone(sceneId, payload) {
      if (resolveAuth().isStandalone) return rejectStandaloneMutation('Create zone');
      return requestJson(`/api/design-studio/scenes/${encodeURIComponent(sceneId)}/zones`, {
        method: 'POST',
        body: payload,
      });
    },
    updateZone(sceneId, zoneId, patch) {
      if (resolveAuth().isStandalone) return rejectStandaloneMutation('Update zone');
      return requestJson(
        `/api/design-studio/scenes/${encodeURIComponent(sceneId)}/zones/${encodeURIComponent(zoneId)}`,
        { method: 'PUT', body: patch }
      );
    },
    deleteZone(sceneId, zoneId) {
      if (resolveAuth().isStandalone) return rejectStandaloneMutation('Delete zone');
      return requestJson(
        `/api/design-studio/scenes/${encodeURIComponent(sceneId)}/zones/${encodeURIComponent(zoneId)}`,
        { method: 'DELETE' }
      );
    },
    publishZone(sceneId, zoneId, payload = { published: true }) {
      if (resolveAuth().isStandalone) return rejectStandaloneMutation('Publish zone');
      return requestJson(
        `/api/design-studio/scenes/${encodeURIComponent(sceneId)}/zones/${encodeURIComponent(zoneId)}/publish`,
        { method: 'POST', body: payload }
      );
    },
    saveZoneLayouts(sceneId, layouts) {
      if (resolveAuth().isStandalone) return rejectStandaloneMutation('Save zone layout');
      const body = Array.isArray(layouts) ? { layouts } : layouts;
      return requestJson(`/api/design-studio/scenes/${encodeURIComponent(sceneId)}/zones/layout`, {
        method: 'PUT',
        body,
      });
    },
    getZonesSummary(sceneId) {
      if (resolveAuth().isStandalone) {
        return requestJson('/api/modules/design-studio/zones');
      }
      return requestJson(`/api/design-studio/scenes/${encodeURIComponent(sceneId)}/zones/summary`);
    },
    listInterlinks(sceneId) {
      if (resolveAuth().isStandalone) {
        return Promise.resolve({ ok: true, explicit: [], interlinks: [] });
      }
      return requestJson(`/api/design-studio/scenes/${encodeURIComponent(sceneId)}/interlinks`);
    },
    upsertInterlink(sceneId, payload) {
      if (resolveAuth().isStandalone) return rejectStandaloneMutation('Upsert interlink');
      return requestJson(`/api/design-studio/scenes/${encodeURIComponent(sceneId)}/interlinks`, {
        method: 'POST',
        body: payload,
      });
    },
    deleteInterlink(sceneId, linkId) {
      if (resolveAuth().isStandalone) return rejectStandaloneMutation('Delete interlink');
      return requestJson(
        `/api/design-studio/scenes/${encodeURIComponent(sceneId)}/interlinks/${encodeURIComponent(linkId)}`,
        { method: 'DELETE' }
      );
    },
    ackAlarm(sceneId, alarmKey) {
      const { role, actor, isStandalone } = resolveAuth();
      const key = typeof alarmKey === 'string' ? alarmKey : String(alarmKey?.alarmKey || '').trim();
      const body = { alarmKey: key, role, actor };
      if (isStandalone) {
        // Standalone operator runtime may expose a read-only zone surface; reject cleanly if ack endpoint is absent
        return requestJson('/api/modules/design-studio/alarms/ack', {
          method: 'POST',
          body,
        }).catch((err) => {
          if (err?.status === 404 || err?.status === 405) {
            return rejectStandaloneMutation('Alarm acknowledgment');
          }
          throw err;
        });
      }
      return requestJson(`/api/design-studio/scenes/${encodeURIComponent(sceneId)}/alarms/ack`, {
        method: 'POST',
        body,
      });
    },
    saveStandaloneFaceplate(nodeId, faceplateConfig, { auditSummary = '' } = {}) {
      const { role, actor } = resolveAuth();
      return requestJson(`/api/modules/design-studio/nodes/${encodeURIComponent(nodeId)}/faceplate`, {
        method: 'PUT',
        body: { faceplateConfig, auditSummary, role, actor },
      });
    },
  };

  // ==================== TARGET DISPLAY PROFILE ====================
  // Optional decoupled endpoint: never blocks Design Studio when display-profile is unavailable or in standalone mode.
  const displayProfile = {
    async getDisplayProfile(projectId) {
      if (resolveAuth().isStandalone || !projectId) return null;
      try {
        const res = await requestJson(`/api/display-profile/projects/${encodeURIComponent(projectId)}`);
        return res?.profile || res || null;
      } catch (err) {
        if (err?.status === 404 || err?.status === 405 || err?.status === 501) {
          return null;
        }
        return null;
      }
    },
    async saveDisplayProfile(projectId, profile) {
      if (resolveAuth().isStandalone) return rejectStandaloneMutation('Save display profile');
      if (!projectId) {
        const err = new Error('projectId is required to save display profile.');
        err.status = 400;
        throw err;
      }
      const res = await requestJson(`/api/display-profile/projects/${encodeURIComponent(projectId)}`, {
        method: 'PUT',
        body: profile,
      });
      return res?.profile || res;
    },
  };

  // ==================== DEVICE CATALOG & PROJECT COMM ====================
  const catalog = {
    getOverview() {
      return requestJson('/api/v1/catalog/overview');
    },
  };

  const projectComm = {
    getProfilePoints(projectId, profileId, deviceName = '', deviceId = '') {
      const params = new URLSearchParams();
      if (profileId) params.set('profileId', String(profileId));
      if (deviceName) params.set('deviceName', String(deviceName));
      if (deviceId) params.set('deviceId', String(deviceId));
      const qs = params.toString() ? `?${params.toString()}` : '';
      return requestJson(`/api/projects/${encodeURIComponent(projectId)}/profile-points${qs}`);
    },
    saveDeviceWithTags(projectId, payload) {
      return requestJson(`/api/projects/${encodeURIComponent(projectId)}/save-device`, {
        method: 'POST',
        body: payload,
      });
    },
  };

  // ==================== COMMUNICATION RUNTIME ====================
  const comm = {
    getSettings(scope = 'global') {
      const s = resolveCommScope(scope);
      return requestJson(`/api/communication/settings?scope=${encodeURIComponent(s)}`);
    },
    configure({ scope, lease, config } = {}) {
      return requestJson('/api/communication/configure', {
        method: 'POST',
        body: { scope: resolveCommScope(scope), lease, config },
      });
    },
    status(sessionId, lease) {
      const params = new URLSearchParams();
      if (sessionId !== undefined && sessionId !== null) params.set('id', String(sessionId));
      if (lease !== undefined && lease !== null) params.set('lease', String(lease));
      return requestJson(`/api/communication/status?${params.toString()}`);
    },
    connect({ sessionId, lease, deviceId } = {}) {
      return requestJson('/api/communication/connect', {
        method: 'POST',
        body: { sessionId, lease, deviceId },
      });
    },
    disconnect({ sessionId, lease, deviceId } = {}) {
      return requestJson('/api/communication/disconnect', {
        method: 'POST',
        body: { sessionId, lease, deviceId },
      });
    },
    release({ sessionId, lease } = {}) {
      return requestJson('/api/communication/release', {
        method: 'POST',
        body: { sessionId, lease },
      });
    },
    async write(route, payload) {
      const cleanRoute = String(route || '').trim();
      if (!ALLOWED_COMM_WRITE_ROUTES.has(cleanRoute)) {
        const err = new Error(`Unsupported or disallowed communication write route: "${cleanRoute}"`);
        err.code = 'INVALID_COMM_WRITE_ROUTE';
        throw err;
      }
      return requestJson(`/api/communication/${cleanRoute}`, {
        method: 'POST',
        body: payload,
      });
    },
    openStream(sessionId, lease, { onSnapshot, onExpired, onError } = {}) {
      let closed = false;
      let source = null;

      const close = () => {
        if (closed) return;
        closed = true;
        if (source) {
          try {
            source.close();
          } catch {
            // ignore close error
          }
          source = null;
        }
      };

      if (typeof EventSource === 'undefined' || !sessionId) {
        try {
          onError?.(new Error(!sessionId ? 'Missing sessionId for communication stream.' : 'EventSource unavailable.'));
        } catch {
          // ignore listener failure
        }
        return { close };
      }

      const params = new URLSearchParams();
      params.set('id', String(sessionId));
      if (lease !== undefined && lease !== null) params.set('lease', String(lease));
      const url = `/api/communication/stream?${params.toString()}`;

      try {
        source = new EventSource(url, { withCredentials: true });
      } catch (err) {
        try {
          onError?.(err);
        } catch {
          // ignore listener failure
        }
        return { close };
      }

      source.addEventListener('snapshot', (ev) => {
        if (closed) return;
        try {
          const payload = JSON.parse(ev.data);
          onSnapshot?.(payload);
        } catch {
          // ignore malformed SSE JSON
        }
      });

      source.addEventListener('expired', (ev) => {
        if (closed) return;
        let payload = null;
        if (ev?.data) {
          try {
            payload = JSON.parse(ev.data);
          } catch {
            payload = null;
          }
        }
        close();
        try {
          onExpired?.(payload);
        } catch {
          // ignore listener failure
        }
      });

      source.addEventListener('error', (ev) => {
        if (closed) return;
        try {
          onError?.(ev);
        } catch {
          // ignore listener failure
        }
      });

      return { close };
    },
  };

  // ==================== PLANT ORCHESTRATOR ====================
  const plantOrchestrator = {
    plan(payload) {
      return requestJson('/api/plant-orchestrator/plan', {
        method: 'POST',
        body: payload,
      });
    },
    buildAndApply(payload) {
      const { role, actor } = resolveAuth();
      return requestJson('/api/plant-orchestrator/build-and-apply', {
        method: 'POST',
        body: { ...payload, role, author: actor },
      });
    },
  };

  // ==================== SSE LIVE STREAM ====================
  function openEventLiveStream(url, { onSnapshot, onDelta, onStatus } = {}) {
    let closed = false;
    let source = null;
    let reconnectTimer = null;
    let attempt = 0;

    function emitStatus(status) {
      try {
        onStatus?.(status);
      } catch {
        // ignore listener failure
      }
    }

    function connect() {
      if (closed || !url) return;
      emitStatus('connecting');
      try {
        source = new EventSource(url, { withCredentials: true });
      } catch {
        emitStatus('error');
        scheduleReconnect();
        return;
      }

      source.addEventListener('open', () => {
        attempt = 0;
        emitStatus('connected');
      });

      source.addEventListener('snapshot', (ev) => {
        attempt = 0;
        emitStatus('connected');
        try {
          const payload = JSON.parse(ev.data);
          onSnapshot?.(payload);
        } catch {
          // ignore malformed SSE JSON
        }
      });

      source.addEventListener('delta', (ev) => {
        try {
          const payload = JSON.parse(ev.data);
          onDelta?.(payload);
        } catch {
          // ignore malformed SSE JSON
        }
      });

      source.addEventListener('error', () => {
        if (closed) return;
        emitStatus('error');
        if (source) {
          try { source.close(); } catch { /* ignore */ }
          source = null;
        }
        scheduleReconnect();
      });
    }

    function scheduleReconnect() {
      if (closed) return;
      attempt = Math.min(attempt + 1, 6);
      const delayMs = Math.min(1000 * Math.pow(1.6, attempt), 12000);
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(connect, delayMs);
    }

    connect();

    return {
      close() {
        closed = true;
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
        if (source) {
          try { source.close(); } catch { /* ignore */ }
          source = null;
        }
        emitStatus('closed');
      },
    };
  }

  function openLiveStream(sceneId, handlers = {}) {
    const url = sceneId ? `/api/design-studio/scenes/${encodeURIComponent(sceneId)}/live-stream` : '';
    return openEventLiveStream(url, handlers);
  }

  // ==================== STANDALONE RUNTIME ====================
  function normalizeStandaloneScenePayload(res) {
    return {
      ok: res?.ok !== false,
      scene: res?.scene || null,
      components: Array.isArray(res?.components) ? res.components : [],
      devices: Array.isArray(res?.devices) ? res.devices : [],
      mappings: Array.isArray(res?.mappings) ? res.mappings : [],
      designFeature: res?.designFeature ?? null,
      projectMeta: res?.projectMeta || null,
    };
  }

  const standalone = {
    async getScene() {
      try {
        const res = await requestJson('/api/modules/design-studio/scene');
        return normalizeStandaloneScenePayload(res);
      } catch (err) {
        if (err?.status !== 404) throw err;
        const fallback = await requestJson('/api/design-runtime/scene');
        return normalizeStandaloneScenePayload(fallback);
      }
    },
    async listZones() {
      try {
        return await requestJson('/api/modules/design-studio/zones');
      } catch (err) {
        if (err?.status === 404) return { ok: true, zones: [] };
        throw err;
      }
    },
    openLiveStream(handlers = {}) {
      return openEventLiveStream('/api/modules/design-studio/live-stream', handlers);
    },
  };

  return {
    componentLibrary,
    designStudio,
    displayProfile,
    catalog,
    projectComm,
    comm,
    plantOrchestrator,
    standalone,
    openLiveStream,
    // Convenience top-level aliases matching direct method names
    getProjectComm: designStudio.getProjectComm,
    setProjectFeatureMode: designStudio.setProjectFeatureMode,
    listLogicRules: designStudio.listLogicRules,
    upsertLogicRule: designStudio.upsertLogicRule,
    deleteLogicRule: designStudio.deleteLogicRule,
    selectProtectedWrite: designStudio.selectProtectedWrite,
    executeProtectedWrite: designStudio.executeProtectedWrite,
    applyBlueprint: designStudio.applyBlueprint,
    updateScene: designStudio.updateScene,
    listZones: designStudio.listZones,
    setupZones: designStudio.setupZones,
    createZone: designStudio.createZone,
    updateZone: designStudio.updateZone,
    deleteZone: designStudio.deleteZone,
    publishZone: designStudio.publishZone,
    saveZoneLayouts: designStudio.saveZoneLayouts,
    getZonesSummary: designStudio.getZonesSummary,
    listInterlinks: designStudio.listInterlinks,
    upsertInterlink: designStudio.upsertInterlink,
    deleteInterlink: designStudio.deleteInterlink,
    ackAlarm: designStudio.ackAlarm,
    getDisplayProfile: displayProfile.getDisplayProfile,
    saveDisplayProfile: displayProfile.saveDisplayProfile,
    listPlantTemplates: componentLibrary.listPlantTemplates,
    getPlantTemplate: componentLibrary.getPlantTemplate,
    savePlantTemplate: componentLibrary.savePlantTemplate,
    deletePlantTemplate: componentLibrary.deletePlantTemplate,
  };
}

/**
 * Resolve a component asset URL safely for mounted API paths.
 * Preserves /api/design-runtime/assets/... and other /api/... paths unchanged.
 *
 * @param {any} assetRef
 * @returns {string}
 */
export function resolveAssetUrl(assetRef) {
  if (!assetRef) return '';
  if (typeof assetRef === 'string') return assetRef.trim();
  if (assetRef.runtimeUrl) return String(assetRef.runtimeUrl).trim();
  if (assetRef.mountedUrl) return String(assetRef.mountedUrl).trim();
  if (assetRef.url) {
    const rawUrl = String(assetRef.url).trim();
    if (
      rawUrl.startsWith('/api/')
      || rawUrl.startsWith('http://')
      || rawUrl.startsWith('https://')
      || rawUrl.startsWith('data:')
      || rawUrl.startsWith('blob:')
    ) {
      return rawUrl;
    }
    return `/api/component-library${rawUrl.startsWith('/') ? '' : '/'}${rawUrl}`;
  }
  return '';
}
