// Shared P4 Live Right-Side Inspector Coordinator across all 5 LIVE OPS sections
// (Runtime Overview, Studio 2D/3D, Alarms & Log, History & Trends, Reports & Events).
// Strictly layered: uses hostBridge apiJson, pure studio/domain.js, and pure studio/inspectorView.js.
// ZERO store.js imports, ZERO raw fetch calls, ZERO business logic.

import { apiJson } from './contracts/hostBridge.js';
import { summarizeDeviceTelemetry } from './studio/domain.js';
import { renderLiveDeviceInspector } from './studio/inspectorView.js';

const INSPECTOR_OWNER_ID = 'p4-live-host';
const POLL_INTERVAL_MS = 3000;
const MAX_SPARK_SAMPLES = 40;

const coordinator = {
  active: false,
  sectionId: '',
  projectId: '',
  projectName: '',
  role: 'operator',
  inspectorPort: null,
  slot: null,
  openP4LiveSection: null,
  devices: [],
  inspectedDeviceId: '',
  tagsByDevice: new Map(), // deviceId -> { items: Tag[], total: number }
  focusedTagByDevice: new Map(), // deviceId -> tagKey
  sparkHistory: new Map(), // tagKey -> number[]
  tagQuery: '',
  tagFilter: 'all',
  loadingTags: false,
  lastSeq: 0,
  pollTimer: null,
  abortCtrl: null,
  sectionBridge: null, // optional active-section callbacks (e.g. Studio 2D/3D write bar & stage mode)
  sectionBridgeId: '',
};

function recordNumericSamples(items) {
  if (!Array.isArray(items) || items.length === 0) return;
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    if (String(item.quality || '').toUpperCase() === 'DISCONNECTED') continue;
    if (item.value === null || item.value === undefined || item.value === '') continue;
    const num = typeof item.value === 'number' ? item.value : Number(item.value);
    if (!Number.isFinite(num)) continue;
    const key = String(item.mappingId || `${item.deviceId || ''}:${item.tag || ''}`);
    let arr = coordinator.sparkHistory.get(key);
    if (!arr) {
      arr = [];
      coordinator.sparkHistory.set(key, arr);
    }
    arr.push(num);
    if (arr.length > MAX_SPARK_SAMPLES) {
      arr.splice(0, arr.length - MAX_SPARK_SAMPLES);
    }
  }
}

function cacheTagsFromSnapshot(snap, { exactDeviceId = '' } = {}) {
  const devices = Array.isArray(snap?.devices) ? snap.devices : null;
  if (devices) {
    coordinator.devices = devices;
    const validIds = new Set(devices.map((d) => d.id));
    for (const devId of [...coordinator.tagsByDevice.keys()]) {
      if (!validIds.has(devId)) coordinator.tagsByDevice.delete(devId);
    }
    if (coordinator.inspectedDeviceId && !validIds.has(coordinator.inspectedDeviceId)) {
      coordinator.inspectedDeviceId = '';
    }
    if (!coordinator.inspectedDeviceId && devices.length > 0) {
      coordinator.inspectedDeviceId = devices[0].id;
    }
  }

  const items = Array.isArray(snap?.tags?.items) ? snap.tags.items : [];
  recordNumericSamples(items);

  if (exactDeviceId) {
    coordinator.tagsByDevice.set(exactDeviceId, {
      items,
      total: Number(snap?.tags?.total ?? items.length),
    });
    return;
  }

  // Group partial items by deviceId when no device-scoped bundle exists yet
  const grouped = new Map();
  for (const item of items) {
    if (!item?.deviceId) continue;
    let list = grouped.get(item.deviceId);
    if (!list) {
      list = [];
      grouped.set(item.deviceId, list);
    }
    list.push(item);
  }
  for (const [devId, list] of grouped.entries()) {
    const existing = coordinator.tagsByDevice.get(devId);
    if (!existing || existing.items.length <= list.length) {
      coordinator.tagsByDevice.set(devId, {
        items: list,
        total: Math.max(list.length, Number(existing?.total || 0)),
      });
    }
  }
}

function stopPolling() {
  if (coordinator.pollTimer) {
    clearInterval(coordinator.pollTimer);
    coordinator.pollTimer = null;
  }
  if (coordinator.abortCtrl) {
    try { coordinator.abortCtrl.abort(); } catch { /* ignore */ }
    coordinator.abortCtrl = null;
  }
}

function startPolling() {
  if (coordinator.pollTimer) {
    clearInterval(coordinator.pollTimer);
    coordinator.pollTimer = null;
  }
  if (!coordinator.active || !coordinator.projectId) return;
  coordinator.pollTimer = setInterval(() => {
    if (!coordinator.active || !coordinator.projectId) return;
    // When Studio 2D/3D is active and actively pushing snapshots, avoid redundant double-polling
    if (coordinator.sectionBridgeId === 'console' && coordinator.sectionBridge?.isAutoPolling?.()) {
      return;
    }
    void fetchInspectorData({ silent: true });
  }, POLL_INTERVAL_MS);
}

async function fetchInspectorData({ silent = false } = {}) {
  if (!coordinator.active || !coordinator.projectId) return;

  if (coordinator.abortCtrl) {
    try { coordinator.abortCtrl.abort(); } catch { /* ignore */ }
  }
  const ctrl = new AbortController();
  coordinator.abortCtrl = ctrl;

  if (!silent) {
    coordinator.loadingTags = true;
    renderCurrentInspector();
  }

  try {
    const targetDevId = coordinator.inspectedDeviceId;
    const params = new URLSearchParams();
    params.set('projectId', coordinator.projectId);
    params.set('page', '1');
    params.set('limit', targetDevId ? '250' : '50');
    if (targetDevId) params.set('deviceId', targetDevId);

    const snap = await apiJson(`/api/modules/real-time-overview/snapshot?${params.toString()}`, {
      method: 'GET',
      signal: ctrl.signal,
    });
    if (!coordinator.active || ctrl.signal.aborted) return;

    coordinator.lastSeq += 1;
    if (snap?.projectName) coordinator.projectName = snap.projectName;

    const prevDevId = coordinator.inspectedDeviceId;
    cacheTagsFromSnapshot(snap, { exactDeviceId: targetDevId });
    coordinator.loadingTags = false;
    renderCurrentInspector();

    // If initial fetch auto-selected the first device and it had more tags than loaded, fetch its dedicated full tag list
    const nextDevId = coordinator.inspectedDeviceId;
    if (!prevDevId && nextDevId) {
      const devObj = coordinator.devices.find((d) => d.id === nextDevId);
      const cached = coordinator.tagsByDevice.get(nextDevId);
      if (devObj && Number(devObj.tagCount || 0) > Number(cached?.items?.length || 0)) {
        void fetchInspectorData({ silent: true });
      }
    }
  } catch (err) {
    if (err?.name === 'AbortError' || !coordinator.active) return;
    coordinator.loadingTags = false;
    renderCurrentInspector();
  }
}

export function renderCurrentInspector() {
  if (!coordinator.active || !coordinator.slot) return;
  const devices = Array.isArray(coordinator.devices) ? coordinator.devices : [];
  const activeDevId = coordinator.inspectedDeviceId || '';
  const device = activeDevId ? (devices.find((d) => d.id === activeDevId) || null) : null;
  const tagBundle = device ? (coordinator.tagsByDevice.get(device.id) || { items: [], total: 0 }) : { items: [], total: 0 };
  const focusedKey = device ? (coordinator.focusedTagByDevice.get(device.id) || '') : '';
  const summary = device ? summarizeDeviceTelemetry(device, tagBundle.items, focusedKey) : null;
  const heroKey = summary?.heroTag ? String(summary.heroTag.mappingId || summary.heroTag.tag) : '';
  const sparkSamples = heroKey ? (coordinator.sparkHistory.get(heroKey) || []) : [];
  const bridge = coordinator.sectionBridge;
  const stageMode = typeof bridge?.getStageMode === 'function' ? bridge.getStageMode() : '2d-live';

  renderLiveDeviceInspector(
    coordinator.slot,
    {
      projectName: coordinator.projectName || coordinator.projectId,
      devices,
      device,
      deviceTags: tagBundle.items,
      deviceTagsTotal: Math.max(tagBundle.total, Number(device?.tagCount || 0)),
      loadingTags: coordinator.loadingTags,
      focusedTagKey: heroKey,
      sparkSamples,
      tagQuery: coordinator.tagQuery,
      tagFilter: coordinator.tagFilter,
      isViewer: coordinator.role === 'viewer',
      lastSeq: coordinator.lastSeq,
      stageMode,
    },
    {
      onSelectDevice: (devId) => {
        setInspectedDevice(devId, { open: Boolean(devId) });
        bridge?.onSelectDevice?.(devId);
      },
      onFocusTag: (tagKey) => {
        if (!device) return;
        coordinator.focusedTagByDevice.set(device.id, tagKey);
        renderCurrentInspector();
      },
      onTagQueryChange: (q) => {
        coordinator.tagQuery = String(q || '');
        renderCurrentInspector();
      },
      onTagFilterChange: (flt) => {
        coordinator.tagFilter = String(flt || 'all');
        renderCurrentInspector();
      },
      onRequestWriteTag: (tagItem) => {
        if (coordinator.role === 'viewer' || !tagItem) return;
        if (typeof bridge?.onRequestWriteTag === 'function') {
          bridge.onRequestWriteTag(tagItem);
        } else if (typeof coordinator.openP4LiveSection === 'function') {
          coordinator.openP4LiveSection('console');
        }
      },
      onToggleStudioMode: () => {
        if (typeof bridge?.onToggleStudioMode === 'function') {
          bridge.onToggleStudioMode();
        } else if (typeof coordinator.openP4LiveSection === 'function') {
          coordinator.openP4LiveSection('console');
        }
      },
      onRefresh: () => {
        bridge?.onRefresh?.();
        void fetchInspectorData({ silent: false });
      },
    }
  );
}

export function attachLiveInspector({
  sectionId = 'overview',
  projectId = '',
  projectName = '',
  role = 'operator',
  inspector = null,
  openP4LiveSection = null,
} = {}) {
  const pid = String(projectId || '').trim();
  const nextRole = String(role || 'operator').toLowerCase();

  if (!inspector || typeof inspector.claim !== 'function') {
    return;
  }

  if (!pid) {
    stopLiveInspector();
    return;
  }

  const wasActive = coordinator.active && Boolean(coordinator.slot);
  const projectChanged = coordinator.projectId !== pid;

  coordinator.active = true;
  coordinator.sectionId = sectionId;
  coordinator.inspectorPort = inspector;
  coordinator.openP4LiveSection = typeof openP4LiveSection === 'function' ? openP4LiveSection : coordinator.openP4LiveSection;
  coordinator.role = nextRole;

  if (projectChanged) {
    coordinator.projectId = pid;
    coordinator.projectName = projectName || pid;
    coordinator.devices = [];
    coordinator.inspectedDeviceId = '';
    coordinator.tagsByDevice.clear();
    coordinator.focusedTagByDevice.clear();
    coordinator.sparkHistory.clear();
    coordinator.tagQuery = '';
    coordinator.tagFilter = 'all';
    coordinator.lastSeq = 0;
  } else if (projectName) {
    coordinator.projectName = projectName;
  }

  // Claim dock once (open on initial entry; preserve user's open/closed toggle when switching tabs)
  const shouldOpen = !wasActive;
  coordinator.slot = inspector.claim(INSPECTOR_OWNER_ID, { open: shouldOpen }) || coordinator.slot;

  renderCurrentInspector();
  startPolling();

  if (projectChanged || !wasActive || coordinator.devices.length === 0) {
    void fetchInspectorData({ silent: coordinator.devices.length > 0 });
  }
}

export function registerSectionBridge(sectionId, bridge = null) {
  coordinator.sectionBridgeId = String(sectionId || '');
  coordinator.sectionBridge = bridge;
  renderCurrentInspector();
}

export function unregisterSectionBridge(sectionId) {
  if (coordinator.sectionBridgeId === String(sectionId || '')) {
    coordinator.sectionBridgeId = '';
    coordinator.sectionBridge = null;
  }
}

export function getInspectedDeviceId() {
  return coordinator.inspectedDeviceId || '';
}

export function setInspectedDevice(deviceId, { open = false } = {}) {
  const next = String(deviceId || '');
  const changed = coordinator.inspectedDeviceId !== next;
  coordinator.inspectedDeviceId = next;
  if (changed) {
    coordinator.tagQuery = '';
    coordinator.tagFilter = 'all';
  }
  if (open && next && coordinator.inspectorPort?.open) {
    coordinator.inspectorPort.open();
  }
  renderCurrentInspector();
  if (next) {
    void fetchInspectorData({ silent: !changed });
  }
}

export function syncExternalSnapshot(snap, { exactDeviceId = '' } = {}) {
  if (!coordinator.active || !snap) return;
  coordinator.lastSeq += 1;
  if (snap?.projectName) coordinator.projectName = snap.projectName;
  cacheTagsFromSnapshot(snap, { exactDeviceId });
  renderCurrentInspector();
}

export function isInspectorOpen() {
  return Boolean(coordinator.inspectorPort?.isOpen?.());
}

export function openLiveInspector() {
  coordinator.inspectorPort?.open?.();
  renderCurrentInspector();
}

export function stopLiveInspector() {
  stopPolling();
  const port = coordinator.inspectorPort;
  coordinator.active = false;
  coordinator.sectionId = '';
  coordinator.slot = null;
  coordinator.inspectorPort = null;
  coordinator.sectionBridge = null;
  coordinator.sectionBridgeId = '';
  coordinator.loadingTags = false;
  if (port && typeof port.release === 'function') {
    try { port.release(INSPECTOR_OWNER_ID); } catch { /* ignore */ }
  }
}
