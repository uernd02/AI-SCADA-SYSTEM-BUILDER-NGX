// Reactive Studio State Store + Command Pattern Undo/Redo Stack
// Live telemetry ticks update `liveValues` silently (without notifying structural listeners)
// so 2D/3D/Inspector perform zero-re-render dirty DOM/WebGL patches.

export const WORLD_SCALE_PX_PER_M = 40; // 40px on 2D canvas = 1m in 3D digital twin

export const EDGE_MEDIUM_COLORS = Object.freeze({
  fluid: '#22C3E6',
  power: '#E5A00D',
  steam: '#EF4444',
  air: '#94A3B8',
  gas: '#FACC15',
  signal: '#8B9CF4',
});

export function escHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function normalizePortMediumToEdgeMedium(portMedium) {
  const m = String(portMedium || '').trim().toLowerCase();
  if (m === 'electrical' || m === 'power') return 'power';
  if (m === 'steam' || m === 'thermal') return 'steam';
  if (m === 'air') return 'air';
  if (m === 'gas') return 'gas';
  if (m === 'signal') return 'signal';
  return 'fluid';
}

export function snapVal(val, step, enabled = true) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  if (!enabled || !step || step <= 0) return Math.round(n * 100) / 100;
  return Math.round(n / step) * step;
}

export function pos2dTo3dPosition(pos2d, elevationM = 0) {
  const cx = (Number(pos2d?.x) || 0) + (Number(pos2d?.width) || 120) / 2;
  const cy = (Number(pos2d?.y) || 0) + (Number(pos2d?.height) || 80) / 2;
  const x3 = Math.round(((cx - 500) / WORLD_SCALE_PX_PER_M) * 100) / 100;
  const z3 = Math.round(((cy - 320) / WORLD_SCALE_PX_PER_M) * 100) / 100;
  const y3 = Math.round((Number(elevationM) || 0) * 100) / 100;
  return [x3, y3, z3];
}

export function pos3dTo2dOrigin(position3d, width = 120, height = 80) {
  const x3 = Number(position3d?.[0]) || 0;
  const z3 = Number(position3d?.[2]) || 0;
  const cx = x3 * WORLD_SCALE_PX_PER_M + 500;
  const cy = z3 * WORLD_SCALE_PX_PER_M + 320;
  return {
    x: Math.round(cx - (Number(width) || 120) / 2),
    y: Math.round(cy - (Number(height) || 80) / 2),
  };
}

function normalizeDeg180(deg) {
  let d = Number(deg) || 0;
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  if (Object.is(d, -0)) d = 0;
  return d;
}

/**
 * Canonical 2D -> 3D transform synchronizer.
 * Preserves custom Y elevation when already present on existingTransform3d.position[1],
 * maps X/Z via pos2dTo3dPosition, maps yaw rotation[1], and computes proportional uniform scale
 * when width/height differs from component default dimensions.
 */
export function sync2dTo3d(pos2d, existingTransform3d = null, layerElevationM = 0, comp = null) {
  const existingPos = Array.isArray(existingTransform3d?.position) ? existingTransform3d.position : null;
  const hasCustomY = existingPos && existingPos[1] !== undefined && existingPos[1] !== null && Number.isFinite(Number(existingPos[1]));
  const elevationY = hasCustomY ? Number(existingPos[1]) : (Number(layerElevationM) || 0);

  const position = pos2dTo3dPosition(pos2d, elevationY);

  const existingRot = Array.isArray(existingTransform3d?.rotation) ? existingTransform3d.rotation : [0, 0, 0];
  const rotY = Math.round((-((Number(pos2d?.rotation) || 0) * Math.PI) / 180) * 10000) / 10000;
  const rotation = [
    Number.isFinite(Number(existingRot[0])) ? Number(existingRot[0]) : 0,
    Object.is(rotY, -0) ? 0 : rotY,
    Number.isFinite(Number(existingRot[2])) ? Number(existingRot[2]) : 0,
  ];

  const existingScale = Array.isArray(existingTransform3d?.scale) && existingTransform3d.scale.length === 3
    ? existingTransform3d.scale.map((v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 1))
    : [1, 1, 1];

  let scale = existingScale;
  const w = Number(pos2d?.width);
  const h = Number(pos2d?.height);
  const defW = Number(comp?.defaultWidth);
  const defH = Number(comp?.defaultHeight);

  if (Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0 && Number.isFinite(defW) && defW > 0 && Number.isFinite(defH) && defH > 0) {
    const rw = w / defW;
    const rh = h / defH;
    const isResized = Math.abs(rw - 1) > 0.01 || Math.abs(rh - 1) > 0.01;
    const existingWasScaled = existingScale.some((s) => Math.abs(s - 1) > 0.01);
    if (isResized || existingWasScaled) {
      const uniform = Math.max(0.1, Math.min(20, Math.round(((rw + rh) / 2) * 1000) / 1000));
      scale = [uniform, uniform, uniform];
    }
  }

  return { position, rotation, scale };
}

/**
 * Canonical 3D -> 2D transform synchronizer.
 * Maps 3D X/Z to 2D x/y via pos3dTo2dOrigin, converts yaw rotation[1] to degrees normalized to [-180, 180],
 * and proportionally scales 2D width/height when transform3d.scale deviates from [1, 1, 1].
 */
export function sync3dTo2d(transform3d, existingPos2d = null, comp = null) {
  const baseW = Number(comp?.defaultWidth) || Number(existingPos2d?.width) || 120;
  const baseH = Number(comp?.defaultHeight) || Number(existingPos2d?.height) || 90;

  let width = Number(existingPos2d?.width) || baseW;
  let height = Number(existingPos2d?.height) || baseH;

  const s = Array.isArray(transform3d?.scale) && transform3d.scale.length === 3 ? transform3d.scale : null;
  if (s) {
    const sx = Math.abs(Number(s[0])) || 1;
    const sy = Math.abs(Number(s[1])) || 1;
    const sz = Math.abs(Number(s[2])) || 1;
    const scaleChanged = Math.abs(sx - 1) > 0.005 || Math.abs(sy - 1) > 0.005 || Math.abs(sz - 1) > 0.005;
    if (scaleChanged) {
      const fx = Math.abs(sx - 1) > 0.005 ? sx : sy;
      const fz = Math.abs(sz - 1) > 0.005 ? sz : fx;
      width = Math.max(24, Math.round(baseW * fx));
      height = Math.max(24, Math.round(baseH * fz));
    }
  }

  const origin = pos3dTo2dOrigin(transform3d?.position || [0, 0, 0], width, height);
  const rawDeg = Math.round((-(Number(transform3d?.rotation?.[1]) || 0) * 180) / Math.PI);
  const rotation = normalizeDeg180(rawDeg);

  return {
    x: origin.x,
    y: origin.y,
    width,
    height,
    rotation,
  };
}

export function getNodeDeviceIds(node) {
  if (!node || typeof node !== 'object') return [];
  const raw = Array.isArray(node.deviceIds)
    ? node.deviceIds
    : (node.deviceId ? [node.deviceId] : []);
  const out = [];
  const seen = new Set();
  for (const id of raw) {
    const s = String(id ?? '').trim();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

export function normalizeNodeDeviceRefs(node) {
  if (!node || typeof node !== 'object') return node;
  const deviceIds = getNodeDeviceIds(node);
  return {
    ...node,
    deviceIds,
    deviceId: deviceIds[0] || null,
  };
}

export function createDefaultDesignFeature() {
  return {
    configured: false,
    enabled: false,
    viewMode: 'both',
    capabilities: {
      featureViewMode: 'both',
      allow2d: true,
      allow3d: true,
      allowSplit: true,
      defaultSceneMode: 'split',
    },
  };
}

export function normalizeDesignFeature(raw) {
  const def = createDefaultDesignFeature();
  if (!raw || typeof raw !== 'object') return def;
  const viewMode = ['2d', '3d', 'both'].includes(raw.viewMode) ? raw.viewMode : 'both';
  const enabled = Boolean(raw.enabled);
  const configured = Boolean(raw.configured);
  const rawCaps = raw.capabilities && typeof raw.capabilities === 'object' ? raw.capabilities : null;
  const fallbackCaps = enabled
    ? {
        featureViewMode: viewMode,
        allow2d: viewMode !== '3d',
        allow3d: viewMode !== '2d',
        allowSplit: viewMode === 'both',
        defaultSceneMode: viewMode === '2d' ? '2d' : viewMode === '3d' ? '3d' : 'split',
      }
    : {
        featureViewMode: viewMode,
        allow2d: true,
        allow3d: true,
        allowSplit: true,
        defaultSceneMode: viewMode === '2d' ? '2d' : viewMode === '3d' ? '3d' : 'split',
      };
  const capabilities = rawCaps
    ? {
        featureViewMode: ['2d', '3d', 'both'].includes(rawCaps.featureViewMode)
          ? rawCaps.featureViewMode
          : fallbackCaps.featureViewMode,
        allow2d: rawCaps.allow2d !== undefined ? Boolean(rawCaps.allow2d) : fallbackCaps.allow2d,
        allow3d: rawCaps.allow3d !== undefined ? Boolean(rawCaps.allow3d) : fallbackCaps.allow3d,
        allowSplit: rawCaps.allowSplit !== undefined ? Boolean(rawCaps.allowSplit) : fallbackCaps.allowSplit,
        defaultSceneMode: ['2d', '3d', 'split'].includes(rawCaps.defaultSceneMode)
          ? rawCaps.defaultSceneMode
          : fallbackCaps.defaultSceneMode,
      }
    : fallbackCaps;
  return { configured, enabled, viewMode, capabilities };
}

export function createStudioStore() {
  const state = {
    projectId: '',
    projectName: '',
    role: 'engineer',
    actor: 'engineer',
    scene: null,
    components: [],
    componentsById: new Map(),
    categories: [],
    projectDevices: [],
    projectTags: [],
    designFeature: createDefaultDesignFeature(),
    revisions: [],
    selectedNodeId: null,
    selectedEdgeId: null,
    inspectorTab: 'properties', // 'properties' | 'bindings' | 'logic' | 'faceplate'
    viewMode: 'split', // 'split' | '2d' | '3d'
    studioMode: 'edit', // 'edit' | 'live'
    activeLayerId: 'all', // 'all' | layer.id
    activeZoneId: 'main', // 'main' | zone.zoneId
    mainViewMode: 'cards', // 'cards' | 'components'
    displayProfile: null,
    ackedAlarmKeys: new Set(),
    gizmoMode: 'translate', // 'translate' | 'rotate' | 'scale' | 'off'
    showGrid: true,
    snapToGrid: true,
    autoSync2d3d: true,
    edgeConnectMode3d: false,
    connectDraft: null, // { fromNodeId, fromPortKey, medium, x, y } | null
    liveValues: new Map(), // Map<tagKey, { tagKey, value, quality, unit, timestampMs, error }>
    evaluatedNodes: new Map(), // Map<nodeId, evaluatedNodeState>
    sseStatus: 'idle', // 'idle' | 'connecting' | 'connected' | 'error' | 'closed'
    validationReport: null,
    loading: false,
    showLibDock: true,
    showInspDock: true,
  };

  // Command Pattern Undo/Redo stack
  const undoStack = [];
  const redoStack = [];
  const MAX_HISTORY = 60;
  let historyBusy = false;

  const listeners = new Map(); // eventName -> Set<fn>

  function on(eventName, fn) {
    if (!listeners.has(eventName)) {
      listeners.set(eventName, new Set());
    }
    listeners.get(eventName).add(fn);
    return () => listeners.get(eventName)?.delete(fn);
  }

  function emit(eventName, payload) {
    const set = listeners.get(eventName);
    if (set) {
      for (const fn of set) {
        try {
          fn(payload, state);
        } catch (err) {
          console.error(`[design-studio:store] listener error (${eventName}):`, err);
        }
      }
    }
    if (eventName !== '*') {
      const anySet = listeners.get('*');
      if (anySet) {
        for (const fn of anySet) {
          try {
            fn({ event: eventName, payload }, state);
          } catch (err) {
            console.error('[design-studio:store] wildcard listener error:', err);
          }
        }
      }
    }
  }

  function setComponents(list) {
    state.components = Array.isArray(list) ? list : [];
    state.componentsById = new Map();
    for (const c of state.components) {
      if (c?.id) state.componentsById.set(c.id, c);
      if (c?.slug) state.componentsById.set(c.slug, c);
    }
    emit('components', state.components);
  }

  function upsertComponentInCatalog(comp) {
    if (!comp?.id) return;
    const idx = state.components.findIndex((c) => c.id === comp.id);
    if (idx >= 0) {
      state.components[idx] = comp;
    } else {
      state.components.unshift(comp);
    }
    state.componentsById.set(comp.id, comp);
    if (comp.slug) state.componentsById.set(comp.slug, comp);
    emit('components', state.components);
  }

  function removeComponentFromCatalog(componentId) {
    state.components = state.components.filter((c) => c.id !== componentId && c.slug !== componentId);
    state.componentsById = new Map();
    for (const c of state.components) {
      if (c?.id) state.componentsById.set(c.id, c);
      if (c?.slug) state.componentsById.set(c.slug, c);
    }
    emit('components', state.components);
  }

  function setCategories(cats) {
    state.categories = Array.isArray(cats) ? cats : [];
    emit('categories', state.categories);
  }

  function setScene(scene) {
    const prevSceneId = state.scene?.id || null;
    state.scene = scene || null;
    if (state.scene) {
      state.scene.layers = Array.isArray(state.scene.layers) ? state.scene.layers : [];
      state.scene.nodes = Array.isArray(state.scene.nodes)
        ? state.scene.nodes.map((n) => normalizeNodeDeviceRefs(n))
        : [];
      state.scene.edges = Array.isArray(state.scene.edges) ? state.scene.edges : [];
      state.scene.bindings = Array.isArray(state.scene.bindings) ? state.scene.bindings : [];
      state.scene.logicRules = Array.isArray(state.scene.logicRules) ? state.scene.logicRules : [];
      state.scene.zones = Array.isArray(state.scene.zones) ? state.scene.zones : [];
      state.scene.interlinks = Array.isArray(state.scene.interlinks) ? state.scene.interlinks : [];
      state.scene.alarmAcks = Array.isArray(state.scene.alarmAcks) ? state.scene.alarmAcks : [];

      // Rebuild acknowledged alarm key set from persisted scene.alarmAcks
      state.ackedAlarmKeys = new Set(
        state.scene.alarmAcks
          .map((a) => String(a?.alarmKey ?? a?.alarm_key ?? '').trim())
          .filter(Boolean)
      );

      // Single-canvas (0-zone) projects open directly into Full Component View;
      // multi-zone projects initialize from scene.mainViewMode || 'cards' on scene load.
      if (state.scene.zones.length > 0) {
        if (['cards', 'components'].includes(state.scene.mainViewMode)) {
          state.mainViewMode = state.scene.mainViewMode;
        } else if (prevSceneId !== state.scene.id || !['cards', 'components'].includes(state.mainViewMode)) {
          state.mainViewMode = 'cards';
        }
      } else {
        state.mainViewMode = 'components';
      }

      // Preserve active zone if still valid on same scene, else reset cleanly to 'main'
      if (prevSceneId !== state.scene.id) {
        state.activeZoneId = 'main';
        state.activeLayerId = 'all';
      } else if (state.activeZoneId !== 'main') {
        const matchedZone = state.scene.zones.find(
          (z) => z.zoneId === state.activeZoneId || z.id === state.activeZoneId
        );
        if (!matchedZone) {
          state.activeZoneId = 'main';
          state.activeLayerId = 'all';
        } else if (matchedZone.layerId) {
          state.activeLayerId = matchedZone.layerId;
        }
      }

      if (['2d', '3d', 'split'].includes(state.scene.viewMode)) {
        state.viewMode = state.scene.viewMode;
      } else if (!['2d', '3d', 'split'].includes(state.viewMode)) {
        state.viewMode = 'split';
      }

      if (state.scene.gridConfig) {
        if (state.scene.gridConfig.enabled !== undefined) {
          state.showGrid = Boolean(state.scene.gridConfig.enabled);
        }
        if (state.scene.gridConfig.snapToGrid !== undefined) {
          state.snapToGrid = Boolean(state.scene.gridConfig.snapToGrid);
        }
      }
      if (prevSceneId !== state.scene.id) {
        state.evaluatedNodes.clear();
      } else {
        const validIds = new Set(state.scene.nodes.map((n) => n.nodeId));
        for (const nid of state.evaluatedNodes.keys()) {
          if (!validIds.has(nid)) state.evaluatedNodes.delete(nid);
        }
      }
      // Clear stale selection if deleted
      if (state.selectedNodeId && !state.scene.nodes.some((n) => n.nodeId === state.selectedNodeId)) {
        state.selectedNodeId = null;
      }
      if (state.selectedEdgeId && !state.scene.edges.some((e) => e.edgeId === state.selectedEdgeId)) {
        state.selectedEdgeId = null;
      }
    } else {
      state.evaluatedNodes.clear();
    }
    emit('scene', state.scene);
  }

  function setProjectContext({ projectId, projectName, devices, mappings, designFeature, role, actor }) {
    if (projectId !== undefined) state.projectId = projectId;
    if (projectName !== undefined) state.projectName = projectName;
    if (Array.isArray(devices)) state.projectDevices = devices;
    if (Array.isArray(mappings)) state.projectTags = mappings;
    if (designFeature !== undefined) state.designFeature = normalizeDesignFeature(designFeature);
    if (role !== undefined) state.role = role;
    if (actor !== undefined) state.actor = actor;
    emit('project', { projectId: state.projectId, projectName: state.projectName });
  }

  function setDesignFeature(designFeature) {
    state.designFeature = normalizeDesignFeature(designFeature);
    emit('feature', state.designFeature);
  }

  function setProjectComm({ devices, mappings, designFeature } = {}) {
    if (Array.isArray(devices)) state.projectDevices = devices;
    if (Array.isArray(mappings)) state.projectTags = mappings;
    if (designFeature !== undefined) {
      state.designFeature = normalizeDesignFeature(designFeature);
      emit('feature', state.designFeature);
    }
    emit('comm', {
      devices: state.projectDevices,
      mappings: state.projectTags,
      designFeature: state.designFeature,
    });
  }

  function setRevisions(revs) {
    state.revisions = Array.isArray(revs) ? revs : [];
    emit('revisions', state.revisions);
  }

  function setSelection({ nodeId = null, edgeId = null, tab } = {}) {
    state.selectedNodeId = nodeId || null;
    state.selectedEdgeId = nodeId ? null : (edgeId || null);
    if (tab) {
      state.inspectorTab = tab;
    } else if (state.studioMode === 'live' && state.selectedNodeId) {
      state.inspectorTab = 'faceplate';
    }
    emit('selection', {
      nodeId: state.selectedNodeId,
      edgeId: state.selectedEdgeId,
      tab: state.inspectorTab,
    });
  }

  function setInspectorTab(tab) {
    if (!['properties', 'bindings', 'logic', 'faceplate'].includes(tab)) return;
    state.inspectorTab = tab;
    emit('selection', {
      nodeId: state.selectedNodeId,
      edgeId: state.selectedEdgeId,
      tab: state.inspectorTab,
    });
  }

  function setAutoSync2d3d(flag) {
    state.autoSync2d3d = Boolean(flag);
    emit('syncMode', state.autoSync2d3d);
  }

  function setEdgeConnectMode3d(flag) {
    state.edgeConnectMode3d = Boolean(flag);
    emit('connectMode3d', state.edgeConnectMode3d);
  }

  function emitNodePreviewTransform(preview) {
    if (!preview || !preview.nodeId) return;
    emit('nodePreviewTransform', {
      nodeId: preview.nodeId,
      source: preview.source === '3d' ? '3d' : '2d',
      pos2d: preview.pos2d || null,
      transform3d: preview.transform3d || null,
    });
  }

  function setViewMode(mode) {
    if (!['split', '2d', '3d'].includes(mode)) return;
    state.viewMode = mode;
    emit('viewMode', mode);
  }

  function setStudioMode(mode) {
    if (!['edit', 'live'].includes(mode)) return;
    state.studioMode = mode;
    state.connectDraft = null;
    if (mode === 'live' && state.selectedNodeId) {
      state.inspectorTab = 'faceplate';
    } else if (mode === 'edit' && state.inspectorTab === 'faceplate') {
      state.inspectorTab = 'properties';
    }
    emit('studioMode', mode);
  }

  function setActiveLayerId(layerId) {
    state.activeLayerId = layerId || 'all';
    emit('layerFilter', state.activeLayerId);
  }

  function getZones() {
    const raw = Array.isArray(state.scene?.zones) ? state.scene.zones : [];
    return [...raw].sort((a, b) => (Number(a?.zoneOrder) || 0) - (Number(b?.zoneOrder) || 0));
  }

  function getZoneById(zoneId) {
    const target = String(zoneId ?? '').trim();
    if (!target || target === 'main') return null;
    const zones = Array.isArray(state.scene?.zones) ? state.scene.zones : [];
    return zones.find((z) => z.zoneId === target || z.id === target || z.zoneKey === target) || null;
  }

  function getActiveZone() {
    if (!state.activeZoneId || state.activeZoneId === 'main') return null;
    return getZoneById(state.activeZoneId);
  }

  function getZoneNodes(zoneId) {
    if (!state.scene?.nodes?.length) return [];
    const zone = getZoneById(zoneId);
    if (!zone) return [];
    const targetLayerId = zone.layerId || null;
    const targetZoneId = zone.zoneId || zone.id || null;
    return state.scene.nodes.filter((n) => {
      if (targetZoneId && n.zoneId && n.zoneId === targetZoneId) return true;
      if (targetLayerId && n.layerId === targetLayerId) return true;
      return false;
    });
  }

  function setActiveZoneId(zoneId) {
    const raw = String(zoneId ?? 'main').trim() || 'main';
    if (raw === 'main') {
      state.activeZoneId = 'main';
      state.activeLayerId = 'all';
    } else {
      const zone = getZoneById(raw);
      if (!zone) {
        state.activeZoneId = 'main';
        state.activeLayerId = 'all';
      } else {
        state.activeZoneId = zone.zoneId || zone.id || raw;
        state.activeLayerId = zone.layerId || 'all';
      }
    }
    // Clear selection if selected node does not belong to the newly active zone
    if (state.selectedNodeId) {
      const vis = getVisibleNodes();
      if (!vis.some((n) => n.nodeId === state.selectedNodeId)) {
        state.selectedNodeId = null;
      }
    }
    emit('zoneChange', {
      activeZoneId: state.activeZoneId,
      zone: getActiveZone(),
      activeLayerId: state.activeLayerId,
    });
  }

  function setMainViewMode(mode) {
    if (!['cards', 'components'].includes(mode)) return;
    state.mainViewMode = mode;
    if (state.scene) {
      state.scene.mainViewMode = mode;
    }
    emit('mainViewMode', mode);
  }

  function setDisplayProfile(profile) {
    state.displayProfile = profile && typeof profile === 'object' ? { ...profile } : null;
    emit('displayProfile', state.displayProfile);
  }

  function markAlarmAcked(alarmKey, actor = state.actor) {
    const key = String(alarmKey || '').trim();
    if (!key) return;
    if (!(state.ackedAlarmKeys instanceof Set)) {
      state.ackedAlarmKeys = new Set();
    }
    state.ackedAlarmKeys.add(key);
    if (state.scene) {
      if (!Array.isArray(state.scene.alarmAcks)) state.scene.alarmAcks = [];
      if (!state.scene.alarmAcks.some((a) => a?.alarmKey === key)) {
        state.scene.alarmAcks.push({ alarmKey: key, ackedBy: actor || 'operator', ackedAt: new Date().toISOString() });
      }
    }
    emit('alarmAck', { alarmKey: key });
  }

  function setZonesLocal(zones) {
    if (!state.scene) return;
    state.scene.zones = Array.isArray(zones) ? zones : [];
    if (state.scene.zones.length === 0) {
      state.activeZoneId = 'main';
      state.activeLayerId = 'all';
      state.mainViewMode = 'components';
    } else if (state.activeZoneId !== 'main' && !getZoneById(state.activeZoneId)) {
      state.activeZoneId = 'main';
      state.activeLayerId = 'all';
    }
    emit('scene', state.scene);
    emit('zones', getZones());
  }

  function upsertZoneLocal(zone) {
    if (!state.scene || !zone?.zoneId) return;
    if (!Array.isArray(state.scene.zones)) state.scene.zones = [];
    const idx = state.scene.zones.findIndex((z) => z.zoneId === zone.zoneId);
    if (idx >= 0) {
      state.scene.zones[idx] = zone;
    } else {
      state.scene.zones.push(zone);
    }
    emit('scene', state.scene);
    emit('zones', getZones());
  }

  function removeZoneLocal(zoneId) {
    if (!state.scene || !zoneId) return;
    state.scene.zones = (state.scene.zones || []).filter((z) => z.zoneId !== zoneId);
    if (state.activeZoneId === zoneId) {
      state.activeZoneId = 'main';
      state.activeLayerId = 'all';
    }
    if (state.scene.zones.length === 0) {
      state.mainViewMode = 'components';
    }
    emit('scene', state.scene);
    emit('zones', getZones());
  }

  function setGizmoMode(mode) {
    if (!['translate', 'rotate', 'scale', 'off'].includes(mode)) return;
    state.gizmoMode = mode;
    emit('gizmoMode', mode);
  }

  function setConnectDraft(draft) {
    state.connectDraft = draft || null;
    emit('connectDraft', state.connectDraft);
  }

  function setValidationReport(report) {
    state.validationReport = report || null;
    emit('validation', state.validationReport);
  }

  function setSseStatus(status) {
    state.sseStatus = status;
    emit('sseStatus', status);
  }

  function toggleGrid(next) {
    state.showGrid = next !== undefined ? Boolean(next) : !state.showGrid;
    emit('grid', { showGrid: state.showGrid, snapToGrid: state.snapToGrid });
  }

  function toggleSnap(next) {
    state.snapToGrid = next !== undefined ? Boolean(next) : !state.snapToGrid;
    emit('grid', { showGrid: state.showGrid, snapToGrid: state.snapToGrid });
  }

  // Local scene mutators (called after API success or during smooth drag)
  function upsertNodeLocal(node, { silent = false } = {}) {
    if (!state.scene || !node?.nodeId) return;
    const normalized = normalizeNodeDeviceRefs(node);
    const idx = state.scene.nodes.findIndex((n) => n.nodeId === normalized.nodeId);
    if (idx >= 0) {
      state.scene.nodes[idx] = normalized;
    } else {
      state.scene.nodes.push(normalized);
    }
    if (!silent) emit('scene', state.scene);
  }

  function updateNode(nodeId, patch = {}, { silent = false } = {}) {
    if (!state.scene || !nodeId) return null;
    const idx = state.scene.nodes.findIndex((n) => n.nodeId === nodeId);
    if (idx < 0) return null;
    const prev = state.scene.nodes[idx];
    const next = { ...prev, ...patch };
    if (Array.isArray(patch.deviceIds)) {
      const cleaned = getNodeDeviceIds({ deviceIds: patch.deviceIds });
      next.deviceIds = cleaned;
      next.deviceId = cleaned[0] || null;
    } else if (patch.deviceId !== undefined) {
      const cleaned = patch.deviceId ? [String(patch.deviceId).trim()].filter(Boolean) : [];
      next.deviceIds = cleaned;
      next.deviceId = cleaned[0] || null;
    } else {
      const normalized = normalizeNodeDeviceRefs(next);
      next.deviceIds = normalized.deviceIds;
      next.deviceId = normalized.deviceId;
    }
    state.scene.nodes[idx] = next;
    if (!silent) emit('scene', state.scene);
    return next;
  }

  function removeNodeLocal(nodeId) {
    if (!state.scene) return;
    state.scene.nodes = state.scene.nodes.filter((n) => n.nodeId !== nodeId);
    state.scene.edges = state.scene.edges.filter(
      (e) => e.fromNodeId !== nodeId && e.toNodeId !== nodeId
    );
    state.scene.bindings = state.scene.bindings.filter((b) => b.nodeId !== nodeId);
    state.scene.logicRules = (state.scene.logicRules || []).filter((r) => r.nodeId !== nodeId);
    state.evaluatedNodes.delete(nodeId);
    if (state.selectedNodeId === nodeId) {
      state.selectedNodeId = null;
    }
    emit('scene', state.scene);
  }

  function upsertEdgeLocal(edge) {
    if (!state.scene || !edge?.edgeId) return;
    const idx = state.scene.edges.findIndex((e) => e.edgeId === edge.edgeId);
    if (idx >= 0) {
      state.scene.edges[idx] = edge;
    } else {
      state.scene.edges.push(edge);
    }
    emit('scene', state.scene);
  }

  function removeEdgeLocal(edgeId) {
    if (!state.scene) return;
    state.scene.edges = state.scene.edges.filter((e) => e.edgeId !== edgeId);
    if (state.selectedEdgeId === edgeId) {
      state.selectedEdgeId = null;
    }
    emit('scene', state.scene);
  }

  function upsertBindingLocal(binding) {
    if (!state.scene || !binding?.bindingId) return;
    const idx = state.scene.bindings.findIndex((b) => b.bindingId === binding.bindingId);
    if (idx >= 0) {
      state.scene.bindings[idx] = binding;
    } else {
      state.scene.bindings.push(binding);
    }
    emit('scene', state.scene);
  }

  function removeBindingLocal(bindingId) {
    if (!state.scene) return;
    state.scene.bindings = state.scene.bindings.filter((b) => b.bindingId !== bindingId);
    emit('scene', state.scene);
  }

  function upsertLogicRuleLocal(rule) {
    if (!state.scene || !rule) return;
    const rid = rule.ruleId || rule.id;
    if (!rid) return;
    if (!Array.isArray(state.scene.logicRules)) {
      state.scene.logicRules = [];
    }
    const idx = state.scene.logicRules.findIndex((r) => (r.ruleId || r.id) === rid);
    if (idx >= 0) {
      state.scene.logicRules[idx] = rule;
    } else {
      state.scene.logicRules.push(rule);
    }
    emit('scene', state.scene);
    emit('logicRules', state.scene.logicRules);
  }

  function removeLogicRuleLocal(ruleId) {
    if (!state.scene || !ruleId) return;
    if (!Array.isArray(state.scene.logicRules)) {
      state.scene.logicRules = [];
    }
    state.scene.logicRules = state.scene.logicRules.filter((r) => (r.ruleId || r.id) !== ruleId);
    emit('scene', state.scene);
    emit('logicRules', state.scene.logicRules);
  }

  // Helpers
  function getNode(nodeId) {
    return state.scene?.nodes?.find((n) => n.nodeId === nodeId) || null;
  }

  function getEdge(edgeId) {
    return state.scene?.edges?.find((e) => e.edgeId === edgeId) || null;
  }

  function getNodeBindings(nodeId) {
    return (state.scene?.bindings || []).filter((b) => b.nodeId === nodeId);
  }

  function getNodeLogicRules(nodeId) {
    return (state.scene?.logicRules || []).filter((r) => r.nodeId === nodeId);
  }

  function getComponent(componentId) {
    return state.componentsById.get(componentId) || null;
  }

  function getLayer(layerId) {
    if (!state.scene?.layers?.length) return null;
    if (!layerId) return state.scene.layers[0];
    return state.scene.layers.find((l) => l.id === layerId || l.layerKey === layerId) || state.scene.layers[0];
  }

  function getVisibleNodes() {
    if (!state.scene?.nodes) return [];
    const layers = state.scene.layers || [];
    const defaultLayerId = layers[0]?.id || null;
    const hiddenLayerIds = new Set(
      layers.filter((l) => l.visible === false).map((l) => l.id)
    );

    // Individual Zone Page strictly isolates nodes belonging to that zone's layer
    if (state.activeZoneId && state.activeZoneId !== 'main') {
      const activeZone = getActiveZone();
      if (!activeZone) return [];
      const targetLayerId = activeZone.layerId || null;
      const targetZoneId = activeZone.zoneId || activeZone.id || null;
      return state.scene.nodes.filter((n) => {
        const belongsToZone =
          (targetZoneId && n.zoneId && n.zoneId === targetZoneId) ||
          (targetLayerId && n.layerId === targetLayerId);
        if (!belongsToZone) return false;
        const effectiveLayerId = n.layerId || defaultLayerId;
        if (effectiveLayerId && hiddenLayerIds.has(effectiveLayerId)) {
          return false;
        }
        return true;
      });
    }

    return state.scene.nodes.filter((n) => {
      const effectiveLayerId = n.layerId || defaultLayerId;
      if (state.activeLayerId !== 'all' && effectiveLayerId !== state.activeLayerId) {
        return false;
      }
      if (effectiveLayerId && hiddenLayerIds.has(effectiveLayerId)) {
        return false;
      }
      return true;
    });
  }

  // ==================== COMMAND PATTERN UNDO / REDO ====================
  function pushCommand(cmd) {
    if (!cmd || typeof cmd.undo !== 'function' || typeof cmd.redo !== 'function') return;
    undoStack.push(cmd);
    if (undoStack.length > MAX_HISTORY) undoStack.shift();
    redoStack.length = 0;
    emit('history', { canUndo: undoStack.length > 0, canRedo: redoStack.length > 0 });
  }

  async function undo() {
    if (historyBusy || undoStack.length === 0) return false;
    historyBusy = true;
    const cmd = undoStack.pop();
    try {
      await cmd.undo();
      redoStack.push(cmd);
      emit('history', { canUndo: undoStack.length > 0, canRedo: redoStack.length > 0 });
      return true;
    } catch (err) {
      undoStack.push(cmd);
      throw err;
    } finally {
      historyBusy = false;
    }
  }

  async function redo() {
    if (historyBusy || redoStack.length === 0) return false;
    historyBusy = true;
    const cmd = redoStack.pop();
    try {
      await cmd.redo();
      undoStack.push(cmd);
      emit('history', { canUndo: undoStack.length > 0, canRedo: redoStack.length > 0 });
      return true;
    } catch (err) {
      redoStack.push(cmd);
      throw err;
    } finally {
      historyBusy = false;
    }
  }

  function clearHistory() {
    undoStack.length = 0;
    redoStack.length = 0;
    emit('history', { canUndo: false, canRedo: false });
  }

  function canUndo() {
    return undoStack.length > 0;
  }

  function canRedo() {
    return redoStack.length > 0;
  }

  return {
    state,
    on,
    emit,
    setComponents,
    upsertComponentInCatalog,
    removeComponentFromCatalog,
    setCategories,
    setScene,
    setProjectContext,
    setDesignFeature,
    setProjectComm,
    setRevisions,
    setSelection,
    setInspectorTab,
    setViewMode,
    setStudioMode,
    setActiveLayerId,
    setActiveZoneId,
    setMainViewMode,
    setDisplayProfile,
    markAlarmAcked,
    setZonesLocal,
    upsertZoneLocal,
    removeZoneLocal,
    getZones,
    getZoneById,
    getActiveZone,
    getZoneNodes,
    setGizmoMode,
    setConnectDraft,
    setValidationReport,
    setSseStatus,
    toggleGrid,
    toggleSnap,
    setAutoSync2d3d,
    setEdgeConnectMode3d,
    emitNodePreviewTransform,
    upsertNodeLocal,
    updateNode,
    removeNodeLocal,
    upsertEdgeLocal,
    removeEdgeLocal,
    upsertBindingLocal,
    removeBindingLocal,
    upsertLogicRuleLocal,
    removeLogicRuleLocal,
    getNode,
    getEdge,
    getNodeBindings,
    getNodeLogicRules,
    getComponent,
    getLayer,
    getVisibleNodes,
    pushCommand,
    undo,
    redo,
    clearHistory,
    canUndo,
    canRedo,
  };
}
