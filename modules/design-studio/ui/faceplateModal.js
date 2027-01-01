// Floating Live Faceplate Modal Manager for Build Design (2D/3D Studio & Standalone/.exe Runtime).
// ISA-101 / IEC 62443 Role-Aware Control Faceplates:
//   - Operator View: Clean header (Name + Online/State + OPERATOR), optional Read-Only KPI strip,
//     optional Device Image, and configured discrete command buttons / setpoints. Zero clutter.
//   - Admin / Engineer View: Control tab (dynamic KPIs + optional Image + Setpoints + Command Buttons),
//     plus [Edit] button (audited dynamic KPIs, buttons & setpoints), [Diagnostics & Tags] tab
//     (Connected Devices + Live Tag Values & Real-Time Write Control), and [Audit Log] tab.
//   - Multi-window floating overlay (up to MAX_OPEN_FACEPLATES) with strict pointer/wheel isolation.

import {
  FACEPLATE_PROFILES,
  MAX_OPEN_FACEPLATES,
  buildComponentFaceplateModel,
  clampModalRect,
  coerceFaceplateSlotWriteValue,
  resolveFaceplatePermissions,
  resolveFaceplateUiAccess,
  resolveProtocolWriteRoute,
  validateModalWriteValue,
} from '../domain/faceplateModel.js';
import { DEFAULT_DEVICE_SVG_ILLUSTRATION } from './faceplateConfigurator.js';
import { escHtml } from './store.js';

const COMPACT_MODAL_WIDTH = 440;
const COMPACT_MODAL_HEIGHT_OPERATOR = 400;
const COMPACT_MODAL_HEIGHT_ADMIN = 520;
const DIAGNOSTICS_MODAL_WIDTH = 740;
const DIAGNOSTICS_MODAL_HEIGHT = 520;
const MODAL_LIMITS = Object.freeze({
  minW: 360,
  minH: 250,
  maxW: 1200,
  maxH: 880,
});
const BOOLEAN_DATA_TYPES = Object.freeze(
  new Set(['bool', 'boolean', 'bit', 'coil', 'discrete', 'digital'])
);
const KEEPALIVE_INTERVAL_MS = 10000;

function resolveMaxOpen() {
  const n = Number(MAX_OPEN_FACEPLATES);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 4;
}

function escapeCssAttr(val) {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(String(val ?? ''));
  }
  return String(val ?? '').replace(/["\\]/g, '\\$&');
}

function getDevId(dev) {
  return String(dev?.id ?? dev?.deviceId ?? '').trim();
}

function getDevName(dev) {
  return String(dev?.name || dev?.label || getDevId(dev) || 'Device');
}

function getDevState(dev) {
  if (dev?.needsConnectionSetup) return 'needs_setup';
  const raw = String(dev?.state ?? dev?.status ?? '').trim().toLowerCase();
  if (raw) return raw;
  return dev?.connected ? 'connected' : 'disconnected';
}

function isDevConnected(dev) {
  return Boolean(dev?.connected || getDevState(dev) === 'connected');
}

function isDevBusyState(state) {
  return state === 'connecting' || state === 'disconnecting' || state === 'retrying';
}

function getDevProtocolLabel(dev) {
  return String(dev?.protocolLabel || dev?.protocol || 'Unconfigured');
}

function getDevEndpoint(dev) {
  if (dev?.endpoint) return String(dev.endpoint);
  if (dev?.endpointSummary) return String(dev.endpointSummary);
  if (dev?.address) return String(dev.address);
  if (dev?.host) return dev?.port ? `${dev.host}:${dev.port}` : String(dev.host);
  if (dev?.serialPath) return String(dev.serialPath);
  return dev?.needsConnectionSetup ? 'Connection not configured' : '—';
}

function getDevTagCount(dev) {
  if (Number.isFinite(Number(dev?.tagCount))) return Number(dev.tagCount);
  if (Number.isFinite(Number(dev?.totalTags))) return Number(dev.totalTags);
  return 0;
}

function getTagRowKey(row, fallbackIdx = 0) {
  const key = String(
    row?.rowKey
    || row?.id
    || (row?.mappingId ? `m:${row.mappingId}` : '')
    || (row?.nodeId ? `p:${row.deviceId || ''}:${row.nodeId}` : '')
    || row?.tagKey
    || row?.tag
    || ''
  ).trim();
  return key || `row_${fallbackIdx}`;
}

function getTagName(row) {
  return String(row?.tagKey || row?.tag || row?.name || '—');
}

function getTagAddress(row) {
  return String(row?.registerAddress || row?.address || row?.addressSummary || '').trim();
}

function isTagBound(row) {
  if (row?.isBoundToComponent !== undefined) return Boolean(row.isBoundToComponent);
  if (row?.isBound !== undefined) return Boolean(row.isBound);
  if (row?.bound !== undefined) return Boolean(row.bound);
  if (Array.isArray(row?.roles)) return row.roles.length > 0;
  return Boolean(row?.roleKey || row?.bindingId);
}

function getTagAccess(row) {
  const raw = String(row?.access || row?.effAccess || '').trim().toLowerCase();
  if (raw) return raw;
  return (row?.isWritable || row?.writable || row?.writeEnabled) ? 'read-write' : 'read';
}

function isTagWritable(row) {
  if (row?.writeEnabled === false) return false;
  if (row?.isWritable !== undefined) return Boolean(row.isWritable);
  if (row?.writable !== undefined) return Boolean(row.writable);
  const acc = getTagAccess(row);
  return acc === 'write' || acc === 'read-write';
}

function getTagDataType(row) {
  return String(row?.dataType || row?.type || 'number').trim().toLowerCase();
}

function getTagQuality(row) {
  const acc = getTagAccess(row);
  const raw = String(row?.quality || '').trim().toUpperCase();
  if (raw) return raw;
  return acc === 'write' ? 'WRITE-ONLY' : 'DISCONNECTED';
}

function getTagTimestampMs(row) {
  const raw = row?.lastSample ?? row?.timestampMs ?? row?.lastSampleMs ?? row?.timestamp ?? null;
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? raw : null;
  }
  const asNum = Number(raw);
  if (Number.isFinite(asNum) && asNum > 0) return asNum;
  const parsed = Date.parse(String(raw));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function getTagRawValue(row) {
  return row?.value !== undefined ? row.value : row?.liveValue;
}

function formatTagLiveValue(row) {
  const acc = getTagAccess(row);
  const val = getTagRawValue(row);
  if (acc === 'write' && (val === null || val === undefined)) return '—';
  if (typeof row?.formattedValue === 'string' && row.formattedValue.length > 0) {
    return row.formattedValue;
  }
  if (val === null || val === undefined) return '—';
  let str;
  if (typeof val === 'boolean') {
    str = val ? 'TRUE (1)' : 'FALSE (0)';
  } else if (typeof val === 'number') {
    if (!Number.isFinite(val)) {
      str = '—';
    } else if (Number.isInteger(val)) {
      str = String(val);
    } else if (Math.abs(val) >= 1000) {
      str = val.toFixed(1);
    } else if (Math.abs(val) >= 10) {
      str = val.toFixed(2);
    } else {
      str = val.toFixed(3);
    }
  } else if (Array.isArray(val) || typeof val === 'object') {
    try {
      str = JSON.stringify(val);
    } catch {
      str = String(val);
    }
  } else {
    str = String(val);
  }
  const unit = String(row?.unit || '').trim();
  return unit && str !== '—' ? `${str} ${unit}` : str;
}

function formatSampleClock(tsMs) {
  if (!tsMs) return '—';
  try {
    const d = new Date(tsMs);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toTimeString().slice(0, 8);
  } catch {
    return '—';
  }
}

function qualityBadgeMeta(quality) {
  const q = String(quality || 'DISCONNECTED').toUpperCase();
  if (q === 'GOOD') return { cls: 'good', label: 'GOOD' };
  if (q === 'BAD' || q === 'ERROR') return { cls: 'bad', label: q };
  if (q === 'STALE' || q === 'UNCERTAIN') return { cls: 'stale', label: q };
  if (q === 'WAITING') return { cls: 'waiting', label: 'WAITING' };
  if (q === 'WRITE-ONLY' || q === 'WRITE_ONLY') return { cls: 'write-only', label: 'WRITE-ONLY' };
  return { cls: 'disconnected', label: q || 'OFFLINE' };
}

function deviceStatusMeta(dev) {
  const st = getDevState(dev);
  if (dev?.needsConnectionSetup || st === 'needs_setup') {
    return { cls: 'setup', label: 'NEEDS SETUP' };
  }
  if (st === 'connected') return { cls: 'online', label: 'ONLINE' };
  if (st === 'standby') return { cls: 'warn', label: 'STANDBY' };
  if (st === 'error') return { cls: 'crit', label: 'ERROR' };
  if (isDevBusyState(st)) return { cls: 'warn', label: st.toUpperCase() };
  return { cls: 'offline', label: 'OFFLINE' };
}

function accessBadgeMeta(access) {
  const a = String(access || 'read').toLowerCase();
  if (a === 'read-write' || a === 'rw') return { cls: 'rw', label: 'R/W' };
  if (a === 'write' || a === 'wo') return { cls: 'wo', label: 'W' };
  return { cls: 'ro', label: 'R' };
}

function findDeviceWriteToken(snapshot, deviceId) {
  if (!snapshot || !Array.isArray(snapshot.devices) || !deviceId) return null;
  const devSt = snapshot.devices.find((d) => String(d?.id ?? d?.deviceId ?? '') === String(deviceId));
  return devSt?.writeToken || null;
}

function findDeviceSnapshot(snapshot, deviceId) {
  if (!snapshot || !Array.isArray(snapshot.devices) || !deviceId) return null;
  return snapshot.devices.find((d) => String(d?.id ?? d?.deviceId ?? '') === String(deviceId)) || null;
}

export function createFaceplateModalManager({
  hostEl,
  store,
  api,
  projectId,
  getCurrentRole,
  getCurrentActor,
  getIsAdmin,
  isStandaloneRuntime = false,
  allowOperatorCommWrite = false,
  onEditFaceplate,
  onCommSnapshot,
  onOpenCommSetup,
  onOpenChange,
} = {}) {
  const mountTarget = hostEl || document.body;
  const layerEl = document.createElement('div');
  layerEl.className = 'ds-fp-layer';
  layerEl.setAttribute('aria-live', 'polite');
  mountTarget.appendChild(layerEl);

  const scope = projectId ? `ai-proj:${projectId}` : 'global';
  const lease = `ds_fp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const maxOpen = resolveMaxOpen();
  const allowOpWrite = Boolean(allowOperatorCommWrite);
  const writeRoleRequirementText = allowOpWrite
    ? 'Operator, Engineer, or Admin role required to write tags'
    : 'Engineer or Admin role required to write tags';

  let disposed = false;
  let zCounter = 120;
  let openSeq = 0;
  let cascadeIdx = 0;
  let focusedNodeId = null;

  // Shared live communication session state across open faceplate popups
  let commSessionId = null;
  let commSnapshot = null;
  let commStreamHandle = null;
  let commKeepaliveTimer = null;
  let commConfigurePromise = null;
  let commStreamConnected = false;

  // Map<nodeId, ModalRecord>
  const openModals = new Map();
  // Active pulse timers so we clear on dispose
  const activePulseTimers = new Set();

  // Active pointer drag/resize session
  let activePointerOp = null;

  function resolveRole() {
    try {
      const r = typeof getCurrentRole === 'function' ? getCurrentRole() : store?.state?.role;
      return String(r || 'viewer').trim().toLowerCase() || 'viewer';
    } catch {
      return 'viewer';
    }
  }

  function resolveActor() {
    try {
      const a = typeof getCurrentActor === 'function' ? getCurrentActor() : store?.state?.actor;
      return String(a || resolveRole() || 'user').trim() || 'user';
    } catch {
      return resolveRole();
    }
  }

  function resolveIsAdminFlag() {
    try {
      if (typeof getIsAdmin === 'function') return Boolean(getIsAdmin());
      return false;
    } catch {
      return false;
    }
  }

  function getViewportSize() {
    const rect = layerEl.getBoundingClientRect();
    const width = Math.max(rect.width || hostEl?.clientWidth || window.innerWidth || 1024, MODAL_LIMITS.minW + 16);
    const height = Math.max(rect.height || hostEl?.clientHeight || window.innerHeight || 680, MODAL_LIMITS.minH + 16);
    return { width, height };
  }

  function applyRectToElement(winEl, rect) {
    winEl.style.left = `${Math.round(rect.x)}px`;
    winEl.style.top = `${Math.round(rect.y)}px`;
    winEl.style.width = `${Math.round(rect.width)}px`;
    winEl.style.height = `${Math.round(rect.height)}px`;
  }

  function stopCommStream() {
    commStreamConnected = false;
    if (commStreamHandle) {
      try { commStreamHandle.close?.(); } catch { /* ignore */ }
      commStreamHandle = null;
    }
  }

  function stopKeepalive() {
    if (commKeepaliveTimer !== null) {
      clearInterval(commKeepaliveTimer);
      commKeepaliveTimer = null;
    }
  }

  function startKeepalive() {
    if (commKeepaliveTimer !== null || disposed) return;
    commKeepaliveTimer = setInterval(async () => {
      if (disposed) {
        stopKeepalive();
        return;
      }
      const hasActiveDevice = Array.isArray(commSnapshot?.devices)
        && commSnapshot.devices.some((d) => d?.state === 'connected' || d?.desired);
      if (!commSessionId || (openModals.size === 0 && !hasActiveDevice) || !api?.comm?.status) return;
      try {
        const snap = await api.comm.status(commSessionId, lease);
        if (!disposed && snap) {
          applyCommSnapshot(snap);
        }
      } catch (err) {
        if (disposed) return;
        const msg = String(err?.message || '').toLowerCase();
        if (err?.status === 404 || msg.includes('expired') || msg.includes('not found')) {
          commSessionId = null;
          stopCommStream();
          if (openModals.size > 0) {
            ensureCommSession({ force: true }).catch(() => {});
          }
        }
      }
    }, KEEPALIVE_INTERVAL_MS);
  }

  function openCommStream(sessionId) {
    stopCommStream();
    if (disposed || !sessionId || typeof api?.comm?.openStream !== 'function') return;
    commStreamHandle = api.comm.openStream(sessionId, lease, {
      onSnapshot(snap) {
        if (disposed) return;
        commStreamConnected = true;
        applyCommSnapshot(snap);
      },
      onExpired() {
        if (disposed) return;
        commStreamConnected = false;
        commSessionId = null;
        stopCommStream();
        if (openModals.size > 0) {
          ensureCommSession({ force: true }).catch(() => {});
        }
      },
      onError() {
        if (disposed) return;
        commStreamConnected = false;
      },
    });
  }

  function applyCommSnapshot(snap) {
    if (disposed || !snap || typeof snap !== 'object') return;
    commSnapshot = snap;
    if (snap.sessionId && snap.sessionId !== commSessionId) {
      commSessionId = snap.sessionId;
    }
    try {
      onCommSnapshot?.(snap);
    } catch (err) {
      console.error('[design-studio:faceplateModal] onCommSnapshot error:', err);
    }
    patchAllOpenModals();
  }

  async function ensureCommSession({ force = false } = {}) {
    if (disposed || typeof api?.comm?.configure !== 'function') return commSnapshot;
    if (!force && commSessionId && commSnapshot) {
      if (!commStreamHandle) openCommStream(commSessionId);
      startKeepalive();
      return commSnapshot;
    }
    if (commConfigurePromise) return commConfigurePromise;

    commConfigurePromise = (async () => {
      try {
        let config = null;
        if (typeof api?.comm?.getSettings === 'function') {
          try {
            const settingsRes = await api.comm.getSettings(scope);
            const loaded = settingsRes?.config && typeof settingsRes.config === 'object'
              ? settingsRes.config
              : settingsRes;
            if (
              loaded
              && typeof loaded === 'object'
              && (Array.isArray(loaded.devices) || Array.isArray(loaded.mappings))
            ) {
              config = loaded;
            }
          } catch {
            // Fall back to in-memory store devices/mappings below
          }
        }
        if (!config) {
          config = {
            version: 1,
            devices: Array.isArray(store?.state?.projectDevices) ? store.state.projectDevices : [],
            mappings: Array.isArray(store?.state?.projectTags) ? store.state.projectTags : [],
          };
        }
        if (disposed) return null;
        const snap = await api.comm.configure({ scope, lease, config });
        if (disposed) return null;
        if (snap?.sessionId) {
          commSessionId = snap.sessionId;
          openCommStream(commSessionId);
          startKeepalive();
        }
        if (snap) applyCommSnapshot(snap);
        return snap;
      } finally {
        commConfigurePromise = null;
      }
    })();

    return commConfigurePromise;
  }

  async function refreshCommStatus(modal = null) {
    if (disposed) return null;
    try {
      let snap = null;
      if (commSessionId && typeof api?.comm?.status === 'function') {
        try {
          snap = await api.comm.status(commSessionId, lease);
        } catch (err) {
          const msg = String(err?.message || '').toLowerCase();
          if (err?.status === 404 || msg.includes('expired') || msg.includes('not found')) {
            commSessionId = null;
            snap = await ensureCommSession({ force: true });
          } else {
            throw err;
          }
        }
      } else {
        snap = await ensureCommSession({ force: true });
      }
      if (!disposed && snap) {
        applyCommSnapshot(snap);
      } else if (!disposed) {
        patchAllOpenModals();
      }
      if (modal && !disposed) {
        setModalFeedback(modal, { kind: 'info', text: 'Live status refreshed.' });
      }
      return snap;
    } catch (err) {
      if (modal && !disposed) {
        setModalFeedback(modal, { kind: 'error', text: `Refresh failed: ${err.message}` });
      }
      return null;
    }
  }

  function buildModelForNode(nodeId) {
    const node = store?.getNode?.(nodeId) || null;
    if (!node) return null;
    const role = resolveRole();
    const isAdmin = resolveIsAdminFlag();
    const built = buildComponentFaceplateModel({
      node,
      sceneNodes: store?.state?.scene?.nodes || [],
      projectDevices: store?.state?.projectDevices || [],
      projectTags: store?.state?.projectTags || [],
      bindings: store?.state?.scene?.bindings || [],
      commSnapshot,
      liveValues: store?.state?.liveValues,
      currentUserRole: isAdmin ? 'admin' : role,
      allowOperatorCommWrite: allowOpWrite,
    });
    if (!built) return null;
    const permissions = built.permissions || resolveFaceplatePermissions(isAdmin ? 'admin' : role, { allowOperatorCommWrite: allowOpWrite });
    const uiAccess = resolveFaceplateUiAccess(role, { isAdmin, allowOperatorCommWrite: allowOpWrite });
    return {
      ...built,
      nodeId: built.nodeId || node.nodeId,
      nodeLabel: built.nodeLabel || node.label || node.nodeId,
      permissions,
      uiAccess,
      devices: Array.isArray(built.devices) ? built.devices : [],
      tags: Array.isArray(built.tags) ? built.tags : [],
      boundTagCount: Number.isFinite(Number(built.boundTagCount))
        ? Number(built.boundTagCount)
        : (Array.isArray(built.tags) ? built.tags.filter(isTagBound).length : 0),
      totalTagCount: Number.isFinite(Number(built.totalTagCount))
        ? Number(built.totalTagCount)
        : (Array.isArray(built.tags) ? built.tags.length : 0),
    };
  }

  function filterTagRows(modal, model) {
    const q = modal.searchQuery.trim().toLowerCase();
    const devFilter = modal.deviceFilter;
    const boundOnly = modal.boundOnly;
    return (model.tags || []).filter((row) => {
      if (devFilter !== 'all' && String(row?.deviceId || '') !== devFilter) {
        return false;
      }
      if (boundOnly && !isTagBound(row)) {
        return false;
      }
      if (!q) return true;
      const hay = [
        getTagName(row),
        getTagAddress(row),
        row?.deviceName,
        row?.roleKey,
        row?.protocol,
        row?.unit,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }

  function computeDeviceStructureSig(model) {
    const perm = model.permissions || {};
    return JSON.stringify({
      canToggle: Boolean(perm.canToggleConnection),
      devices: (model.devices || []).map((d) => [
        getDevId(d),
        getDevName(d),
        getDevProtocolLabel(d),
        getDevEndpoint(d),
        Boolean(d?.needsConnectionSetup),
        Boolean(d?.isShared),
      ]),
    });
  }

  function computeFilterBarSig(modal, model) {
    return JSON.stringify({
      devFilter: modal.deviceFilter,
      boundOnly: modal.boundOnly,
      boundCount: model.boundTagCount,
      totalCount: model.totalTagCount,
      devices: (model.devices || []).map((d) => [getDevId(d), getDevName(d), isDevConnected(d)]),
    });
  }

  function computeTagStructureSig(modal, model, filteredTags) {
    const canWriteRole = Boolean(model.permissions?.canWriteTags);
    return JSON.stringify({
      canWriteRole,
      devFilter: modal.deviceFilter,
      boundOnly: modal.boundOnly,
      q: modal.searchQuery.trim().toLowerCase(),
      rows: filteredTags.map((row, idx) => [
        getTagRowKey(row, idx),
        getTagName(row),
        getTagAddress(row),
        String(row?.deviceId || ''),
        String(row?.deviceName || ''),
        getTagAccess(row),
        isTagWritable(row),
        getTagDataType(row),
        Boolean(row?.isArray),
        isTagBound(row),
        String(row?.roleKey || ''),
      ]),
    });
  }

  function canWriteRowNow(modal, model, row, rowKey) {
    if (!model.permissions?.canWriteTags) {
      return { ok: false, reason: writeRoleRequirementText };
    }
    if (!isTagWritable(row)) {
      return { ok: false, reason: 'Tag is read-only' };
    }
    if (modal.writingKeys.has(rowKey)) {
      return { ok: false, reason: 'Write in progress' };
    }
    const routeInfo = resolveProtocolWriteRoute(row?.protocol);
    if (!routeInfo) {
      return { ok: false, reason: `Write unsupported for protocol ${row?.protocol || 'unknown'}` };
    }
    const dev = (model.devices || []).find((d) => getDevId(d) === String(row?.deviceId || ''));
    const devSnap = findDeviceSnapshot(commSnapshot, row?.deviceId);
    const connected = Boolean(dev && isDevConnected(dev)) || devSnap?.state === 'connected';
    if (!connected) {
      return { ok: false, reason: 'Connect device to enable live write' };
    }
    if (row?.canWriteNow === false && row?.writeDisabledReason) {
      return { ok: false, reason: String(row.writeDisabledReason) };
    }
    return { ok: true, reason: '' };
  }

  function findTagRowByName(model, tagKey) {
    const clean = String(tagKey || '').trim();
    if (!clean) return null;
    const inModel = (model.tags || []).find((t) => getTagName(t) === clean);
    if (inModel) return inModel;
    // Fallback: search store.state.projectTags in case engineer bound a cross-device tag
    const projTag = (store?.state?.projectTags || []).find((m) => String(m?.tag ?? m?.tagKey ?? m?.name ?? '').trim() === clean);
    if (!projTag) return null;
    const dev = (store?.state?.projectDevices || []).find(
      (d) => String(d?.id ?? d?.deviceId ?? '') === String(projTag.deviceId || '')
    );
    return {
      mappingId: projTag.id ?? projTag.mappingId ?? null,
      tag: clean,
      address: projTag.address || projTag.topic || '',
      deviceId: projTag.deviceId || dev?.id || '',
      deviceName: dev?.name || projTag.deviceName || '',
      protocol: projTag.protocol || dev?.protocol || '',
      access: projTag.access || (projTag.writeEnabled ? 'read-write' : 'read'),
      dataType: projTag.dataType || projTag.type || '',
      unit: projTag.unit || '',
      writeEnabled: projTag.writeEnabled !== false,
      nodeId: projTag.nodeId ?? projTag.driverFields?.nodeId ?? null,
    };
  }

  function recordRuntimeAudit(modal, { action, summary }) {
    const entry = {
      ts: new Date().toISOString(),
      actor: resolveActor(),
      role: modal.model?.uiAccess?.displayRole || resolveRole().toUpperCase(),
      action: String(action || 'WRITE'),
      summary: String(summary || ''),
    };
    modal.runtimeAudit.unshift(entry);
    if (modal.runtimeAudit.length > 40) modal.runtimeAudit.length = 40;
    modal.lastWriteSummary = `${summary} by ${entry.actor} · ${formatSampleClock(Date.now())}`;
  }

  function setModalFeedback(modal, feedback) {
    if (!modal || disposed) return;
    if (modal.feedbackTimer) {
      clearTimeout(modal.feedbackTimer);
      modal.feedbackTimer = null;
    }
    modal.feedback = feedback || null;
    renderConfirmationAndFeedback(modal);
    if (feedback && (feedback.kind === 'ok' || feedback.kind === 'info')) {
      modal.feedbackTimer = setTimeout(() => {
        if (disposed || !openModals.has(modal.nodeId)) return;
        modal.feedback = null;
        modal.feedbackTimer = null;
        renderConfirmationAndFeedback(modal);
      }, 5000);
    }
  }

  function renderConfirmationAndFeedback(modal) {
    const slot = modal.refs.bannerSlot;
    if (!slot) return;
    const parts = [];

    if (modal.pendingDisconnect) {
      const pd = modal.pendingDisconnect;
      const sharedText = Array.isArray(pd.sharedNodeLabels) && pd.sharedNodeLabels.length > 0
        ? pd.sharedNodeLabels.join(', ')
        : 'other equipment';
      parts.push(`
        <div class="ds-fp-confirm-bar is-warn" role="alert">
          <div class="ds-fp-confirm-msg">
            <strong>Shared device:</strong> ${escHtml(pd.deviceName)} is also used by ${escHtml(sharedText)}. Disconnecting will interrupt live data on all shared equipment.
          </div>
          <div class="ds-fp-confirm-actions">
            <button type="button" class="ds-btn xs danger" data-fp-confirm-disconnect="${escHtml(pd.deviceId)}">Confirm Disconnect</button>
            <button type="button" class="ds-btn xs" data-fp-cancel-disconnect>Cancel</button>
          </div>
        </div>
      `);
    }

    if (modal.pendingSlotCommand) {
      const pc = modal.pendingSlotCommand;
      parts.push(`
        <div class="ds-fp-confirm-bar is-write" role="alert">
          <div class="ds-fp-confirm-msg">
            <strong>Confirm Command:</strong> Execute <strong>${escHtml(pc.slot.label)}</strong> (<code>${escHtml(pc.displayText)}</code> · ${escHtml(pc.slot.dataType)}) on <strong>${escHtml(modal.model?.nodeLabel || modal.nodeId)}</strong>?
          </div>
          <div class="ds-fp-confirm-actions">
            <button type="button" class="ds-btn xs danger" data-fp-confirm-slot-cmd>Confirm ${escHtml(pc.slot.label)}</button>
            <button type="button" class="ds-btn xs" data-fp-cancel-slot-cmd>Cancel</button>
          </div>
        </div>
      `);
    }

    if (modal.pendingWrite) {
      const pw = modal.pendingWrite;
      parts.push(`
        <div class="ds-fp-confirm-bar is-write" role="alert">
          <div class="ds-fp-confirm-msg">
            <strong>Confirm Write:</strong> Transmit <code>${escHtml(JSON.stringify(pw.value))}</code> to <strong>${escHtml(pw.tagName)}</strong>${pw.deviceName ? ` (${escHtml(pw.deviceName)})` : ''}?
          </div>
          <div class="ds-fp-confirm-actions">
            <button type="button" class="ds-btn xs primary" data-fp-confirm-write>Confirm Write</button>
            <button type="button" class="ds-btn xs" data-fp-cancel-write>Cancel</button>
          </div>
        </div>
      `);
    }

    if (modal.feedback) {
      const fb = modal.feedback;
      const cls = fb.kind === 'ok'
        ? 'is-ok'
        : fb.kind === 'warn'
          ? 'is-warn'
          : fb.kind === 'error'
            ? 'is-err'
            : 'is-info';
      parts.push(`
        <div class="ds-fp-feedback-bar ${cls}" role="status">
          <span class="ds-fp-feedback-text">${escHtml(fb.text)}</span>
          <button type="button" class="ds-btn xs" data-fp-dismiss-feedback aria-label="Dismiss message">×</button>
        </div>
      `);
    }

    slot.innerHTML = parts.join('');
  }

  // ==================== CONTROL FACEPLATE VIEW (IMAGE 2 ADMIN & IMAGE 3 OPERATOR) ====================

  function computeControlStructureSig(model) {
    const cfg = model.faceplateConfig || {};
    const ui = model.uiAccess || {};
    return JSON.stringify({
      isAdmin: Boolean(ui.isAdminRole),
      canWriteCmd: Boolean(ui.canWriteCommands),
      profile: cfg.profile,
      showImage: Boolean(cfg.showImage),
      imageDataUrlLen: (cfg.imageDataUrl || '').length,
      imageCaption: cfg.imageCaption || '',
      showOperatorKpis: cfg.showOperatorKpis !== false,
      disableWhenOffline: cfg.disableWhenOffline !== false,
      kpis: (cfg.kpis || []).map((k) => [k.id, k.label, k.unit, k.kind, k.tagKey]),
      slots: (cfg.slots || []).map((s) => [
        s.slotId, s.kind, s.style, s.label, s.tagKey, s.dataType, s.writeValue,
        s.writeMode, s.min, s.max, s.unit, s.useScaling, s.rawMin, s.rawMax,
        s.operatorAccess, s.confirmRequired,
      ]),
    });
  }

  function renderControlPane(modal, model) {
    const host = modal.refs.controlPane;
    if (!host) return;

    // Preserve any in-progress typed setpoint inputs across rebuilds
    const preservedInputs = new Map();
    host.querySelectorAll('[data-fp-sp-input]').forEach((el) => {
      preservedInputs.set(el.dataset.fpSpInput, el.value);
    });

    const cfg = model.faceplateConfig || {};
    const ui = model.uiAccess || {};
    const isAdmin = Boolean(ui.isAdminRole);
    const profileDef = FACEPLATE_PROFILES[cfg.profile] || FACEPLATE_PROFILES.vfd;
    const allSlots = Array.isArray(cfg.slots) ? cfg.slots : [];
    const cmdSlots = allSlots.filter((s) => s.kind === 'command');
    const spSlots = allSlots.filter((s) => s.kind === 'setpoint');
    const visibleSpSlots = spSlots.filter((s) => isAdmin || s.operatorAccess === 'write');
    const opReadonlySps = !isAdmin ? spSlots.filter((s) => s.operatorAccess === 'readonly') : [];
    const showKpis = isAdmin || cfg.showOperatorKpis !== false;
    const kpiCards = Array.isArray(model.kpiCards) ? model.kpiCards : [];
    const visibleKpiCards = showKpis ? kpiCards : [];
    const hasKpiTiles = visibleKpiCards.length > 0 || opReadonlySps.length > 0;

    const kpiHtml = hasKpiTiles
      ? `
        <div class="ds-fp-ctrl-kpis">
          ${visibleKpiCards.map((kpi) => {
            const valCls = kpi.stateClass === 'ok' ? ' is-ok' : kpi.stateClass === 'fault' ? ' is-fault' : '';
            return `
              <div class="ds-fp-ctrl-kpi" data-fp-kpi-card="${escHtml(kpi.id)}">
                <div class="ds-fp-ctrl-kpi-lbl">${escHtml(kpi.label)}</div>
                <div class="ds-fp-ctrl-kpi-val${valCls}" data-fp-kpi-val="${escHtml(kpi.id)}">${escHtml(kpi.formattedValue)}</div>
              </div>
            `;
          }).join('')}
          ${opReadonlySps.map((sp) => {
            const spTag = sp.tagKey ? findTagRowByName(model, sp.tagKey) : null;
            const liveSp = spTag && spTag.value !== null && spTag.value !== undefined
              ? `${spTag.value}${sp.unit ? ` ${sp.unit}` : ''}`
              : `${sp.writeValue || '—'}${sp.unit ? ` ${sp.unit}` : ''}`;
            const roKey = `sp_ro:${sp.slotId}`;
            return `
              <div class="ds-fp-ctrl-kpi" data-fp-kpi-card="${escHtml(roKey)}">
                <div class="ds-fp-ctrl-kpi-lbl">
                  <span>${escHtml(sp.label || 'SETPOINT')}</span>
                  <span class="ds-fp-lock-ic" title="Read-only for Operator">🔒</span>
                </div>
                <div class="ds-fp-ctrl-kpi-val" data-fp-kpi-val="${escHtml(roKey)}">${escHtml(liveSp)}</div>
              </div>
            `;
          }).join('')}
        </div>
      `
      : '';

    const imageHtml = cfg.showImage
      ? `
        <div class="ds-fp-ctrl-image-box">
          ${cfg.imageDataUrl
            ? `<img src="${escHtml(cfg.imageDataUrl)}" alt="${escHtml(model.nodeLabel)}" class="ds-fp-ctrl-image" />`
            : `<div class="ds-fp-ctrl-svg-wrap">${DEFAULT_DEVICE_SVG_ILLUSTRATION}</div>`}
          <div class="ds-fp-ctrl-image-caption">${escHtml(cfg.imageCaption || `${model.nodeLabel} · ${profileDef.label}`)}</div>
        </div>
      `
      : '';

    const setpointHtml = visibleSpSlots.length > 0
      ? `
        <div class="ds-fp-ctrl-sp-stack">
          ${visibleSpSlots.map((spSlot) => {
            const spTagRow = spSlot.tagKey ? findTagRowByName(model, spSlot.tagKey) : null;
            const initialSpValue = preservedInputs.has(spSlot.slotId)
              ? preservedInputs.get(spSlot.slotId)
              : (spTagRow && spTagRow.value !== null && spTagRow.value !== undefined ? String(spTagRow.value) : (spSlot.writeValue || ''));
            return `
              <div class="ds-fp-ctrl-sp-box">
                <div class="ds-fp-ctrl-sp-head">
                  <span class="ds-fp-ctrl-sp-title">${escHtml(spSlot.label || 'SETPOINT')} <span class="ds-fp-ctrl-sp-prof">(${escHtml(profileDef.shortLabel)})</span></span>
                  <span class="ds-fp-pill rw">${isAdmin ? 'ADMIN ONLY' : 'SETPOINT'}</span>
                </div>
                <div class="ds-fp-ctrl-sp-row">
                  <div class="ds-fp-ctrl-sp-input-wrap">
                    <input
                      type="number"
                      step="any"
                      class="ds-input sm ds-fp-ctrl-sp-input"
                      data-fp-sp-input="${escHtml(spSlot.slotId)}"
                      value="${escHtml(initialSpValue)}"
                      min="${escHtml(spSlot.min)}"
                      max="${escHtml(spSlot.max)}"
                      placeholder="${escHtml(`${spSlot.min}..${spSlot.max}`)}"
                      aria-label="${escHtml(spSlot.label)}"
                    />
                    ${spSlot.unit ? `<span class="ds-fp-ctrl-sp-unit">${escHtml(spSlot.unit)}</span>` : ''}
                  </div>
                  <span class="ds-fp-ctrl-sp-range">Min ${escHtml(spSlot.min)} · Max ${escHtml(spSlot.max)}</span>
                  <button type="button" class="ds-btn sm primary ds-fp-ctrl-sp-apply" data-fp-slot-apply="${escHtml(spSlot.slotId)}">Apply</button>
                </div>
                <div class="ds-fp-ctrl-sp-meta">
                  ${spSlot.tagKey
                    ? `Write Tag: <code>${escHtml(spSlot.tagKey)}</code> (${escHtml(spSlot.dataType)})${spSlot.useScaling ? ` · Scaled ${escHtml(spSlot.rawMin)}..${escHtml(spSlot.rawMax)}` : ''}`
                    : 'No target tag assigned yet — click <strong>Edit</strong> to bind a writable tag'}
                  ${isAdmin ? ' · Click <strong>Edit</strong> for audited config (dynamic controls &amp; setpoints)' : ''}
                </div>
              </div>
            `;
          }).join('')}
        </div>
      `
      : '';

    const isCompletelyEmpty = visibleKpiCards.length === 0
      && opReadonlySps.length === 0
      && !cfg.showImage
      && visibleSpSlots.length === 0
      && cmdSlots.length === 0;

    const cmdHtml = cmdSlots.length > 0
      ? `
        <div class="ds-fp-ctrl-cmd-row">
          ${cmdSlots.map((slot) => `
            <button
              type="button"
              class="ds-fp-cmd-btn is-${escHtml(slot.style || 'neutral')}"
              data-fp-slot-cmd="${escHtml(slot.slotId)}"
            >
              <span class="ds-fp-cmd-dot" data-fp-cmd-dot="${escHtml(slot.slotId)}"></span>
              <span class="ds-fp-cmd-label">${escHtml(slot.label)}</span>
            </button>
          `).join('')}
        </div>
      `
      : (isCompletelyEmpty
        ? `
          <div class="ds-fp-ctrl-monitor-note">
            No KPIs or control slots configured. Click Edit to add.
          </div>
        `
        : (visibleSpSlots.length === 0
          ? `
            <div class="ds-fp-ctrl-monitor-note">
              Monitor-Only — live readback active (no command buttons configured).
            </div>
          `
          : ''));

    host.innerHTML = `${kpiHtml}${imageHtml}${setpointHtml}${cmdHtml}`;
    patchControlLiveState(modal, model);
  }

  function patchControlLiveState(modal, model) {
    const host = modal.refs.controlPane;
    if (!host) return;
    const cfg = model.faceplateConfig || {};
    const ui = model.uiAccess || {};
    const anyConnected = (model.devices || []).some(isDevConnected);
    const offlineBlocked = Boolean(cfg.disableWhenOffline !== false && !anyConnected);
    const isRunning = model.machineState?.code === 'RUNNING';

    // Patch live KPI values in-place
    for (const kpi of model.kpiCards || []) {
      const valEl = host.querySelector(`[data-fp-kpi-val="${escapeCssAttr(kpi.id)}"]`);
      if (!valEl) continue;
      if (valEl.textContent !== kpi.formattedValue) {
        valEl.textContent = kpi.formattedValue;
      }
      valEl.classList.toggle('is-ok', kpi.stateClass === 'ok');
      valEl.classList.toggle('is-fault', kpi.stateClass === 'fault');
    }

    const spSlots = (cfg.slots || []).filter((s) => s.kind === 'setpoint');
    for (const spSlot of spSlots) {
      const spRoEl = host.querySelector(`[data-fp-kpi-val="${escapeCssAttr(`sp_ro:${spSlot.slotId}`)}"]`);
      if (spRoEl) {
        const spTag = spSlot.tagKey ? findTagRowByName(model, spSlot.tagKey) : null;
        const nextText = spTag && spTag.value !== null && spTag.value !== undefined
          ? `${spTag.value}${spSlot.unit ? ` ${spSlot.unit}` : ''}`
          : `${spSlot.writeValue || '—'}${spSlot.unit ? ` ${spSlot.unit}` : ''}`;
        if (spRoEl.textContent !== nextText) spRoEl.textContent = nextText;
      }

      const applyBtn = host.querySelector(`[data-fp-slot-apply="${escapeCssAttr(spSlot.slotId)}"]`);
      if (applyBtn) {
        const busy = modal.writingKeys.has(`slot:${spSlot.slotId}`);
        const canAct = (ui.isAdminRole || spSlot.operatorAccess === 'write') && !offlineBlocked && !busy;
        applyBtn.disabled = !canAct;
        applyBtn.textContent = busy ? 'Writing…' : 'Apply';
        applyBtn.title = offlineBlocked
          ? 'Device offline — connect first'
          : (!spSlot.tagKey ? 'Bind a writable tag in Edit first' : `Apply ${spSlot.label}`);
      }
    }

    for (const slot of (cfg.slots || []).filter((s) => s.kind === 'command')) {
      const btn = host.querySelector(`[data-fp-slot-cmd="${escapeCssAttr(slot.slotId)}"]`);
      if (!btn) continue;
      const busy = modal.writingKeys.has(`slot:${slot.slotId}`);
      const disabled = !ui.canWriteCommands || offlineBlocked || busy;
      btn.disabled = disabled;
      btn.classList.toggle('is-running', slot.style === 'run' && isRunning);
      btn.title = !ui.canWriteCommands
        ? 'Viewer role is read-only'
        : offlineBlocked
          ? 'Device offline — commands locked'
          : (slot.tagKey
            ? `${slot.label} → ${slot.tagKey} (${slot.dataType} = ${slot.writeValue})`
            : `${slot.label} (no tag bound yet)`);
      const lblEl = btn.querySelector('.ds-fp-cmd-label');
      if (lblEl) {
        const nextTxt = busy ? 'Sending…' : slot.label;
        if (lblEl.textContent !== nextTxt) lblEl.textContent = nextTxt;
      }
    }
  }

  function renderAuditPane(modal, model) {
    const host = modal.refs.auditPane;
    if (!host) return;
    const savedAudit = Array.isArray(model.faceplateConfig?.auditTrail) ? model.faceplateConfig.auditTrail : [];
    const combined = [
      ...modal.runtimeAudit,
      ...savedAudit.slice().reverse(),
    ].slice(0, 50);

    if (combined.length === 0) {
      host.innerHTML = '<div class="ds-fp-audit-empty">No faceplate writes or configuration edits logged yet.</div>';
      return;
    }

    host.innerHTML = `
      <div class="ds-fp-audit-list">
        ${combined.map((entry) => `
          <div class="ds-fp-audit-row">
            <div class="ds-fp-audit-top">
              <span class="ds-fp-pill ${String(entry.action || '').includes('EDIT') || String(entry.action || '').includes('CONFIG') ? 'warn' : 'rw'}">${escHtml(entry.action || 'EVENT')}</span>
              <strong class="ds-fp-audit-actor">${escHtml(entry.actor || 'system')}</strong>
              ${entry.role ? `<span class="ds-fp-audit-role">(${escHtml(entry.role)})</span>` : ''}
              <span class="ds-fp-audit-ts">${escHtml(entry.ts ? entry.ts.replace('T', ' ').slice(0, 19) : '—')}</span>
            </div>
            <div class="ds-fp-audit-summary">${escHtml(entry.summary || '—')}</div>
          </div>
        `).join('')}
      </div>
    `;
  }

  function patchFooter(modal, model) {
    const footEl = modal.refs.footerEl;
    if (!footEl) return;
    const ui = model.uiAccess || {};
    const anyConnected = (model.devices || []).some(isDevConnected);
    let nextHtml;
    if (ui.isAdminRole) {
      const leftText = modal.lastWriteSummary
        ? `Last write: ${modal.lastWriteSummary}`
        : (anyConnected ? 'Device online · Ready for control' : 'Device offline · Open Diagnostics tab to connect');
      nextHtml = `
        <span class="ds-fp-foot-left">${escHtml(leftText)}</span>
        <span class="ds-fp-foot-right">${isStandaloneRuntime ? 'Runtime Mode' : 'Live Monitor'}</span>
      `;
    } else {
      const opText = anyConnected
        ? 'Device Online · Ready for operator command'
        : 'Device Offline · Commands locked for safety';
      nextHtml = `<span class="ds-fp-foot-left">${escHtml(opText)}</span>`;
    }
    if (footEl.dataset.lastHtml !== nextHtml) {
      footEl.innerHTML = nextHtml;
      footEl.dataset.lastHtml = nextHtml;
    }
  }

  // ==================== ADMIN DIAGNOSTICS & RAW TAGS TAB (PRESERVED FOR 2 AM TROUBLESHOOTING) ====================

  function renderDeviceControlCellHtml(modal, model, dev) {
    const devId = getDevId(dev);
    const st = getDevState(dev);
    const connected = isDevConnected(dev);
    const isActiveOrPending = connected
      || Boolean(dev?.desired)
      || st === 'connecting'
      || st === 'retrying'
      || st === 'standby';
    const busy = modal.busyDevices.has(devId) || st === 'disconnecting';
    const canToggle = Boolean(model.permissions?.canToggleConnection);

    if (dev?.needsConnectionSetup) {
      const setupBtn = typeof onOpenCommSetup === 'function'
        ? `<button type="button" class="ds-btn xs warn" data-fp-dev-setup="${escHtml(devId)}" title="Open Communication Setup for ${escHtml(getDevName(dev))}">Setup</button>`
        : '';
      return `
        <div class="ds-fp-dev-ctrl">
          <button type="button" class="ds-btn xs" disabled title="Connection setup required">Connect</button>
          <span class="ds-fp-pill setup">Needs Setup</span>
          ${setupBtn}
        </div>
      `;
    }

    if (!canToggle) {
      const roLabel = isActiveOrPending ? (st === 'retrying' ? 'Stop Retry' : 'Disconnect') : 'Connect';
      return `
        <div class="ds-fp-dev-ctrl">
          <button type="button" class="ds-btn xs" disabled title="Engineer or Admin role required">${escHtml(roLabel)}</button>
          <span class="ds-fp-pill readonly-role" title="Engineer or Admin role required">Read-Only</span>
        </div>
      `;
    }

    if (busy) {
      const busyLabel = (st === 'disconnecting' || isActiveOrPending) ? 'Stopping…' : 'Connecting…';
      return `
        <div class="ds-fp-dev-ctrl">
          <button type="button" class="ds-btn xs" disabled>${escHtml(busyLabel)}</button>
        </div>
      `;
    }

    if (isActiveOrPending) {
      const discLabel = st === 'retrying' ? 'Stop Retry' : 'Disconnect';
      const discTitle = st === 'retrying'
        ? `Stop retrying ${getDevName(dev)}`
        : `Disconnect ${getDevName(dev)}`;
      return `
        <div class="ds-fp-dev-ctrl">
          <button type="button" class="ds-btn xs danger" data-fp-dev-disconnect="${escHtml(devId)}" title="${escHtml(discTitle)}">${escHtml(discLabel)}</button>
        </div>
      `;
    }

    return `
      <div class="ds-fp-dev-ctrl">
        <button type="button" class="ds-btn xs primary" data-fp-dev-connect="${escHtml(devId)}" title="Connect ${escHtml(getDevName(dev))}">Connect</button>
      </div>
    `;
  }

  function renderDeviceTableBody(modal, model) {
    const tbody = modal.refs.devTbody;
    if (!tbody) return;
    const devices = model.devices || [];
    if (devices.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="6" class="ds-fp-empty-cell">
            No devices assigned to this component yet. Attach one or more devices in the Inspector to monitor live I/O.
          </td>
        </tr>
      `;
      return;
    }

    tbody.innerHTML = devices.map((dev) => {
      const devId = getDevId(dev);
      const stMeta = deviceStatusMeta(dev);
      const errText = String(dev?.error || dev?.lastError || '').trim();
      const sharedBadge = dev?.isShared
        ? `<span class="ds-fp-pill shared" title="Shared with: ${escHtml((dev.sharedNodeLabels || []).join(', '))}">Shared</span>`
        : '';
      return `
        <tr data-fp-dev-row="${escHtml(devId)}">
          <td>
            <div class="ds-fp-dev-name-line">
              <span class="ds-fp-dev-name" title="${escHtml(getDevName(dev))}">${escHtml(getDevName(dev))}</span>
              ${sharedBadge}
            </div>
            <div class="ds-fp-cell-err" data-fp-dev-cell="error" style="${errText ? '' : 'display:none;'}">${escHtml(errText)}</div>
          </td>
          <td data-fp-dev-cell="control">${renderDeviceControlCellHtml(modal, model, dev)}</td>
          <td data-fp-dev-cell="status">
            <span class="ds-fp-pill ${stMeta.cls}">
              <span class="ds-fp-dot ${stMeta.cls}"></span>
              <span>${escHtml(stMeta.label)}</span>
            </span>
          </td>
          <td><span class="ds-fp-mono-badge">${escHtml(getDevProtocolLabel(dev))}</span></td>
          <td class="ds-fp-mono ds-fp-endpoint" title="${escHtml(getDevEndpoint(dev))}">${escHtml(getDevEndpoint(dev))}</td>
          <td class="ds-fp-mono ds-fp-num" data-fp-dev-cell="tags">${escHtml(String(getDevTagCount(dev)))}</td>
        </tr>
      `;
    }).join('');
  }

  function patchDeviceTableBody(modal, model) {
    const tbody = modal.refs.devTbody;
    if (!tbody) return;
    const sig = computeDeviceStructureSig(model);
    if (sig !== modal.devStructureSig) {
      modal.devStructureSig = sig;
      renderDeviceTableBody(modal, model);
      return;
    }
    for (const dev of model.devices || []) {
      const devId = getDevId(dev);
      const tr = tbody.querySelector(`tr[data-fp-dev-row="${escapeCssAttr(devId)}"]`);
      if (!tr) continue;
      const stMeta = deviceStatusMeta(dev);
      const errText = String(dev?.error || dev?.lastError || '').trim();

      const errEl = tr.querySelector('[data-fp-dev-cell="error"]');
      if (errEl) {
        errEl.textContent = errText;
        errEl.style.display = errText ? '' : 'none';
      }

      const ctrlCell = tr.querySelector('[data-fp-dev-cell="control"]');
      if (ctrlCell) {
        const nextCtrlHtml = renderDeviceControlCellHtml(modal, model, dev);
        if (ctrlCell.dataset.lastHtml !== nextCtrlHtml) {
          ctrlCell.innerHTML = nextCtrlHtml;
          ctrlCell.dataset.lastHtml = nextCtrlHtml;
        }
      }

      const statusCell = tr.querySelector('[data-fp-dev-cell="status"]');
      if (statusCell) {
        const nextStatusKey = `${stMeta.cls}:${stMeta.label}`;
        if (statusCell.dataset.lastKey !== nextStatusKey) {
          statusCell.innerHTML = `
            <span class="ds-fp-pill ${stMeta.cls}">
              <span class="ds-fp-dot ${stMeta.cls}"></span>
              <span>${escHtml(stMeta.label)}</span>
            </span>
          `;
          statusCell.dataset.lastKey = nextStatusKey;
        }
      }

      const tagsCell = tr.querySelector('[data-fp-dev-cell="tags"]');
      if (tagsCell) {
        tagsCell.textContent = String(getDevTagCount(dev));
      }
    }
  }

  function patchFilterBar(modal, model) {
    const bar = modal.refs.filterPillsWrap;
    if (!bar) return;
    if (modal.deviceFilter !== 'all') {
      const exists = (model.devices || []).some((d) => getDevId(d) === modal.deviceFilter);
      if (!exists) modal.deviceFilter = 'all';
    }
    const sig = computeFilterBarSig(modal, model);
    if (sig === modal.filterBarSig) return;
    modal.filterBarSig = sig;

    const devPills = [
      `<button type="button" class="ds-fp-filter-pill${modal.deviceFilter === 'all' ? ' active' : ''}" data-fp-filter-dev="all">All (${(model.devices || []).length})</button>`,
      ...(model.devices || []).map((d) => {
        const id = getDevId(d);
        const online = isDevConnected(d);
        const active = modal.deviceFilter === id;
        return `
          <button type="button" class="ds-fp-filter-pill${active ? ' active' : ''}" data-fp-filter-dev="${escHtml(id)}" title="${escHtml(getDevName(d))}">
            <span class="ds-fp-dot ${online ? 'online' : 'offline'}"></span>
            <span>${escHtml(getDevName(d))}</span>
          </button>
        `;
      }),
    ].join('');

    bar.innerHTML = `
      <div class="ds-fp-pill-group">${devPills}</div>
      <div class="ds-seg ds-fp-bound-seg" role="group" aria-label="Tag scope filter">
        <button type="button" class="ds-seg-btn${modal.boundOnly ? ' active' : ''}" data-fp-filter-bound="bound">Bound Only (${model.boundTagCount})</button>
        <button type="button" class="ds-seg-btn${!modal.boundOnly ? ' active' : ''}" data-fp-filter-bound="all">All Device Tags (${model.totalTagCount})</button>
      </div>
    `;
  }

  function renderWriteCellHtml(modal, model, row, rowKey) {
    if (!isTagWritable(row)) {
      return '<span class="ds-fp-ro-label">Read only</span>';
    }
    if (!model.permissions?.canWriteTags) {
      return `<span class="ds-fp-ro-label" title="${escHtml(writeRoleRequirementText)}">Role restricted</span>`;
    }
    const writeCheck = canWriteRowNow(modal, model, row, rowKey);
    const isWriting = modal.writingKeys.has(rowKey);
    const dataType = getTagDataType(row);
    const isArray = Boolean(row?.isArray);
    const btnLabel = isWriting ? 'Writing…' : 'Write';
    const btnTitle = writeCheck.ok ? `Write to ${getTagName(row)}` : writeCheck.reason;

    if (BOOLEAN_DATA_TYPES.has(dataType) && !isArray) {
      const cur = getTagRawValue(row);
      const preferFalse = cur === true || cur === 1 || String(cur).toLowerCase() === 'true';
      return `
        <div class="ds-fp-write-cell">
          <select class="ds-select sm ds-fp-write-input" data-fp-write-input="${escHtml(rowKey)}" aria-label="Write value for ${escHtml(getTagName(row))}">
            <option value="true"${preferFalse ? '' : ' selected'}>TRUE (1)</option>
            <option value="false"${preferFalse ? ' selected' : ''}>FALSE (0)</option>
          </select>
          <button type="button" class="ds-btn xs primary ds-fp-write-btn" data-fp-write-btn="${escHtml(rowKey)}" title="${escHtml(btnTitle)}" ${writeCheck.ok ? '' : 'disabled'}>${escHtml(btnLabel)}</button>
        </div>
      `;
    }

    const inputType = (dataType === 'string' || isArray) ? 'text' : 'number';
    const minLim = row?.writeGuard?.min ?? row?.writeMin;
    const maxLim = row?.writeGuard?.max ?? row?.writeMax;
    const placeholder = isArray
      ? '[0, 1]'
      : (minLim !== undefined && minLim !== null && maxLim !== undefined && maxLim !== null
        ? `${minLim}..${maxLim}`
        : 'New value');
    return `
      <div class="ds-fp-write-cell">
        <input
          class="ds-input sm ds-fp-write-input"
          data-fp-write-input="${escHtml(rowKey)}"
          type="${inputType}"
          ${inputType === 'number' ? 'step="any"' : ''}
          placeholder="${escHtml(placeholder)}"
          aria-label="Write value for ${escHtml(getTagName(row))}"
        />
        <button type="button" class="ds-btn xs primary ds-fp-write-btn" data-fp-write-btn="${escHtml(rowKey)}" title="${escHtml(btnTitle)}" ${writeCheck.ok ? '' : 'disabled'}>${escHtml(btnLabel)}</button>
      </div>
    `;
  }

  function renderTagTableBody(modal, model, filteredTags) {
    const tbody = modal.refs.tagTbody;
    if (!tbody) return;

    const preservedInputs = new Map();
    tbody.querySelectorAll('[data-fp-write-input]').forEach((el) => {
      const k = el.dataset.fpWriteInput;
      if (k) preservedInputs.set(k, el.value);
    });

    if (filteredTags.length === 0) {
      const hint = modal.boundOnly && model.totalTagCount > 0
        ? 'No bound tags match this filter. Switch to "All Device Tags" to view all registers on attached devices.'
        : 'No tags match the current filter.';
      tbody.innerHTML = `<tr><td colspan="7" class="ds-fp-empty-cell">${escHtml(hint)}</td></tr>`;
      return;
    }

    tbody.innerHTML = filteredTags.map((row, idx) => {
      const rowKey = getTagRowKey(row, idx);
      const tagName = getTagName(row);
      const addr = getTagAddress(row);
      const bound = isTagBound(row);
      const accMeta = accessBadgeMeta(getTagAccess(row));
      const qMeta = qualityBadgeMeta(getTagQuality(row));
      const valText = formatTagLiveValue(row);
      const tsText = formatSampleClock(getTagTimestampMs(row));
      const errText = String(row?.error || '').trim();
      const roleLabel = row?.roleKey ? ` · ${row.roleKey}` : '';

      return `
        <tr data-fp-tag-row="${escHtml(rowKey)}">
          <td>
            <div class="ds-fp-tag-name-line">
              <span class="ds-fp-tag-name" title="${escHtml(tagName)}">${escHtml(tagName)}</span>
              ${bound ? `<span class="ds-fp-pill bound" title="Bound to component${escHtml(roleLabel)}">Bound</span>` : ''}
            </div>
            ${addr ? `<div class="ds-fp-tag-addr" title="${escHtml(addr)}">${escHtml(addr)}</div>` : ''}
          </td>
          <td class="ds-fp-dev-col" title="${escHtml(row?.deviceName || row?.deviceId || '—')}">${escHtml(row?.deviceName || row?.deviceId || '—')}</td>
          <td><span class="ds-fp-pill ${accMeta.cls}">${escHtml(accMeta.label)}</span></td>
          <td>
            <div class="ds-fp-live-val" data-fp-cell="value">${escHtml(valText)}</div>
            <div class="ds-fp-cell-err" data-fp-cell="error" style="${errText ? '' : 'display:none;'}">${escHtml(errText)}</div>
          </td>
          <td data-fp-cell="quality">
            <span class="ds-fp-pill ${qMeta.cls}">${escHtml(qMeta.label)}</span>
          </td>
          <td class="ds-fp-mono ds-fp-sample" data-fp-cell="sample">${escHtml(tsText)}</td>
          <td data-fp-cell="write">${renderWriteCellHtml(modal, model, row, rowKey)}</td>
        </tr>
      `;
    }).join('');

    if (preservedInputs.size > 0) {
      tbody.querySelectorAll('[data-fp-write-input]').forEach((el) => {
        const k = el.dataset.fpWriteInput;
        if (!k || !preservedInputs.has(k)) return;
        const savedVal = preservedInputs.get(k);
        if (el.tagName === 'INPUT') {
          el.value = savedVal;
        } else if (el.tagName === 'SELECT') {
          const hasOption = Array.from(el.options || []).some((opt) => opt.value === savedVal);
          if (hasOption) el.value = savedVal;
        }
      });
    }
  }

  function patchTagTableBody(modal, model) {
    const tbody = modal.refs.tagTbody;
    if (!tbody) return;
    const filteredTags = filterTagRows(modal, model);
    modal.rowLookup = new Map();
    filteredTags.forEach((row, idx) => {
      modal.rowLookup.set(getTagRowKey(row, idx), row);
    });

    const sig = computeTagStructureSig(modal, model, filteredTags);
    if (sig !== modal.tagStructureSig) {
      modal.tagStructureSig = sig;
      renderTagTableBody(modal, model, filteredTags);
      return;
    }

    filteredTags.forEach((row, idx) => {
      const rowKey = getTagRowKey(row, idx);
      const tr = tbody.querySelector(`tr[data-fp-tag-row="${escapeCssAttr(rowKey)}"]`);
      if (!tr) return;

      const valEl = tr.querySelector('[data-fp-cell="value"]');
      if (valEl) {
        const nextVal = formatTagLiveValue(row);
        if (valEl.textContent !== nextVal) valEl.textContent = nextVal;
      }

      const errEl = tr.querySelector('[data-fp-cell="error"]');
      if (errEl) {
        const errText = String(row?.error || '').trim();
        if (errEl.textContent !== errText) errEl.textContent = errText;
        errEl.style.display = errText ? '' : 'none';
      }

      const qualCell = tr.querySelector('[data-fp-cell="quality"]');
      if (qualCell) {
        const qMeta = qualityBadgeMeta(getTagQuality(row));
        const qKey = `${qMeta.cls}:${qMeta.label}`;
        if (qualCell.dataset.lastKey !== qKey) {
          qualCell.innerHTML = `<span class="ds-fp-pill ${qMeta.cls}">${escHtml(qMeta.label)}</span>`;
          qualCell.dataset.lastKey = qKey;
        }
      }

      const sampleEl = tr.querySelector('[data-fp-cell="sample"]');
      if (sampleEl) {
        const nextTs = formatSampleClock(getTagTimestampMs(row));
        if (sampleEl.textContent !== nextTs) sampleEl.textContent = nextTs;
      }

      const writeBtn = tr.querySelector('[data-fp-write-btn]');
      if (writeBtn) {
        const writeCheck = canWriteRowNow(modal, model, row, rowKey);
        const isWriting = modal.writingKeys.has(rowKey);
        writeBtn.disabled = !writeCheck.ok;
        writeBtn.title = writeCheck.ok ? `Write to ${getTagName(row)}` : writeCheck.reason;
        const nextBtnText = isWriting ? 'Writing…' : 'Write';
        if (writeBtn.textContent !== nextBtnText) writeBtn.textContent = nextBtnText;
      }
    });
  }

  function patchHeaderSummary(modal, model) {
    if (modal.refs.titleEl) {
      modal.refs.titleEl.textContent = model.nodeLabel;
    }
    const ui = model.uiAccess || {};
    const isAdmin = Boolean(ui.isAdminRole);
    const onlineCount = (model.devices || []).filter(isDevConnected).length;
    const anyOnline = onlineCount > 0;
    const onlineCls = anyOnline ? 'online' : 'offline';
    const ms = model.machineState || { label: anyOnline ? 'READY' : 'OFFLINE', cls: onlineCls };

    if (modal.refs.metaEl) {
      const statePill = anyOnline && ms.label !== 'ONLINE'
        ? `<span class="ds-fp-pill ${escHtml(ms.cls)}">${escHtml(ms.label)}</span>`
        : '';
      const roleCls = isAdmin ? 'rw' : 'readonly-role';
      const nextHtml = `
        <span class="ds-fp-pill ${onlineCls}">
          <span class="ds-fp-dot ${onlineCls}"></span>
          <span>${anyOnline ? 'ONLINE' : 'OFFLINE'}</span>
        </span>
        ${statePill}
        <span class="ds-fp-pill ${roleCls}">${escHtml(ui.displayRole || 'VIEWER')}</span>
      `;
      if (modal.refs.metaEl.dataset.lastHtml !== nextHtml) {
        modal.refs.metaEl.innerHTML = nextHtml;
        modal.refs.metaEl.dataset.lastHtml = nextHtml;
      }
    }

    // Role-gated header buttons (Admin gets Edit + Refresh + Close; Operator gets ONLY Close)
    if (modal.refs.editBtn) {
      modal.refs.editBtn.style.display = isAdmin ? '' : 'none';
    }
    if (modal.refs.refreshBtn) {
      modal.refs.refreshBtn.style.display = isAdmin ? '' : 'none';
    }
    if (modal.refs.tabBar) {
      modal.refs.tabBar.style.display = isAdmin ? '' : 'none';
      if (!isAdmin && modal.activeTab !== 'control') {
        switchTab(modal, 'control');
      }
    }
  }

  function switchTab(modal, nextTab) {
    const allowed = new Set(['control', 'diagnostics', 'audit']);
    const tab = allowed.has(nextTab) ? nextTab : 'control';
    if (!modal.model?.uiAccess?.isAdminRole && tab !== 'control') return;
    modal.activeTab = tab;

    modal.refs.tabBar?.querySelectorAll('[data-fp-tab]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.fpTab === tab);
    });
    if (modal.refs.controlPane) modal.refs.controlPane.style.display = tab === 'control' ? '' : 'none';
    if (modal.refs.diagnosticsPane) modal.refs.diagnosticsPane.style.display = tab === 'diagnostics' ? '' : 'none';
    if (modal.refs.auditPane) modal.refs.auditPane.style.display = tab === 'audit' ? '' : 'none';

    // Comfortably widen for Diagnostics table, restore compact width for Control faceplate
    const vp = getViewportSize();
    if (tab === 'diagnostics' && modal.rect.width < DIAGNOSTICS_MODAL_WIDTH) {
      modal.savedCompactRect = { ...modal.rect };
      modal.rect = clampModalRect(
        {
          x: modal.rect.x,
          y: modal.rect.y,
          width: Math.min(DIAGNOSTICS_MODAL_WIDTH, vp.width - 32),
          height: Math.max(modal.rect.height, Math.min(DIAGNOSTICS_MODAL_HEIGHT, vp.height - 32)),
        },
        vp,
        MODAL_LIMITS
      );
      applyRectToElement(modal.el, modal.rect);
    } else if (tab === 'control' && modal.savedCompactRect) {
      modal.rect = clampModalRect(
        { ...modal.savedCompactRect, x: modal.rect.x, y: modal.rect.y },
        vp,
        MODAL_LIMITS
      );
      modal.savedCompactRect = null;
      applyRectToElement(modal.el, modal.rect);
    }

    if (tab === 'audit' && modal.model) {
      renderAuditPane(modal, modal.model);
    }
  }

  function patchModal(modal) {
    if (!modal || disposed) return;
    const model = buildModelForNode(modal.nodeId);
    if (!model) {
      closeNode(modal.nodeId);
      return;
    }
    modal.model = model;
    patchHeaderSummary(modal, model);

    // Control faceplate pane
    const ctrlSig = computeControlStructureSig(model);
    if (ctrlSig !== modal.ctrlStructureSig) {
      modal.ctrlStructureSig = ctrlSig;
      renderControlPane(modal, model);
    } else {
      patchControlLiveState(modal, model);
    }

    // Admin Diagnostics & Tags pane
    if (model.uiAccess?.isAdminRole) {
      patchDeviceTableBody(modal, model);
      patchFilterBar(modal, model);
      patchTagTableBody(modal, model);
      if (modal.activeTab === 'audit') {
        renderAuditPane(modal, model);
      }
    }

    patchFooter(modal, model);
  }

  function patchAllOpenModals() {
    if (disposed) return;
    for (const modal of [...openModals.values()]) {
      patchModal(modal);
    }
  }

  async function handleDeviceToggle(modal, deviceId, action) {
    if (disposed || !modal || !deviceId) return;
    const model = modal.model || buildModelForNode(modal.nodeId);
    if (!model?.permissions?.canToggleConnection) {
      setModalFeedback(modal, { kind: 'error', text: 'Engineer or Admin role required to connect or disconnect devices.' });
      return;
    }
    if (modal.busyDevices.has(deviceId)) return;

    modal.busyDevices.add(deviceId);
    modal.pendingDisconnect = null;
    if (action === 'disconnect') {
      if (String(modal.pendingWrite?.tagRow?.deviceId || '') === String(deviceId)) {
        modal.pendingWrite = null;
      }
      for (const openModal of openModals.values()) {
        if (openModal !== modal && String(openModal.pendingWrite?.tagRow?.deviceId || '') === String(deviceId)) {
          openModal.pendingWrite = null;
          renderConfirmationAndFeedback(openModal);
        }
      }
    }
    renderConfirmationAndFeedback(modal);
    patchModal(modal);

    try {
      await ensureCommSession({ force: !findDeviceSnapshot(commSnapshot, deviceId) });
      if (disposed) return;
      if (!commSessionId) {
        throw new Error('Communication session could not be initialized.');
      }
      const fn = action === 'connect' ? api?.comm?.connect : api?.comm?.disconnect;
      if (typeof fn !== 'function') {
        throw new Error(`Communication API "${action}" is unavailable.`);
      }
      const snap = await fn({ sessionId: commSessionId, lease, deviceId });
      if (disposed) return;
      if (snap) {
        applyCommSnapshot(snap);
      }
      const dev = (modal.model?.devices || []).find((d) => getDevId(d) === deviceId);
      const devName = dev ? getDevName(dev) : deviceId;
      if (action === 'connect') {
        const nextState = String(findDeviceSnapshot(snap || commSnapshot, deviceId)?.state || '').trim().toLowerCase();
        if (nextState === 'connected') {
          setModalFeedback(modal, { kind: 'ok', text: `Connected to ${devName}. Live telemetry active.` });
        } else if (nextState === 'standby') {
          setModalFeedback(modal, { kind: 'info', text: `Standby (HA) for ${devName}. Waiting for active role.` });
        } else {
          setModalFeedback(modal, { kind: 'info', text: `Connecting to ${devName}…` });
        }
      } else {
        setModalFeedback(modal, { kind: 'ok', text: `Disconnected ${devName}.` });
      }
    } catch (err) {
      if (!disposed) {
        setModalFeedback(modal, {
          kind: 'error',
          text: `${action === 'connect' ? 'Connect' : 'Disconnect'} failed: ${err.message}`,
        });
      }
    } finally {
      modal.busyDevices.delete(deviceId);
      if (!disposed) patchAllOpenModals();
    }
  }

  async function executeProtocolWriteRaw(modal, { rowKey, tagRow, value, routeInfo, silent = false, auditLabel = '' }) {
    if (disposed || !modal || !tagRow || !routeInfo) return { ok: false };
    if (modal.writingKeys.has(rowKey)) return { ok: false };

    modal.writingKeys.add(rowKey);
    modal.pendingWrite = null;
    modal.pendingSlotCommand = null;
    if (!silent) {
      renderConfirmationAndFeedback(modal);
      patchModal(modal);
    }

    const tagName = getTagName(tagRow);

    try {
      await ensureCommSession();
      if (disposed) return { ok: false };
      if (!commSessionId) {
        throw new Error('Communication session is not initialized.');
      }

      let writeToken = findDeviceWriteToken(commSnapshot, tagRow.deviceId);
      if (!writeToken && typeof api?.comm?.status === 'function') {
        const freshSnap = await api.comm.status(commSessionId, lease);
        if (disposed) return { ok: false };
        if (freshSnap) applyCommSnapshot(freshSnap);
        writeToken = findDeviceWriteToken(commSnapshot, tagRow.deviceId);
      }

      if (!writeToken) {
        throw new Error('Device write token is not ready yet. Ensure the device is online and try again.');
      }

      const payload = routeInfo.kind === 'mqtt'
        ? {
            sessionId: commSessionId,
            lease,
            deviceId: tagRow.deviceId,
            topic: tagRow.address || tagName,
            message: typeof value === 'string' ? value : JSON.stringify(value),
            writeToken,
          }
        : {
            sessionId: commSessionId,
            lease,
            mappingId: tagRow.mappingId,
            value,
            writeToken,
            ...(routeInfo.requiresConfirmed ? { confirmed: true } : {}),
            ...(routeInfo.kind === 'opc-ua' && tagRow.nodeId ? { deviceId: tagRow.deviceId, nodeId: tagRow.nodeId } : {}),
          };

      const res = await api.comm.write(routeInfo.route, payload);
      if (disposed) return { ok: false };
      if (res?.snapshot) {
        applyCommSnapshot(res.snapshot);
      }

      if (!silent) {
        recordRuntimeAudit(modal, {
          action: auditLabel ? 'COMMAND' : 'TAG_WRITE',
          summary: auditLabel || `${tagName} = ${JSON.stringify(value)}`,
        });
        const actualPart = res?.actual !== undefined ? ` · Actual: ${JSON.stringify(res.actual)}` : '';
        if (res?.verified === false) {
          setModalFeedback(modal, {
            kind: 'warn',
            text: `Write sent (${auditLabel || tagName}), readback mismatch${actualPart}`,
          });
        } else {
          setModalFeedback(modal, {
            kind: 'ok',
            text: `${auditLabel || `${tagName} = ${JSON.stringify(value)}`}${res?.verified ? ' · Verified' : ''}${actualPart}`,
          });
        }
      }
      return { ok: true, res };
    } catch (err) {
      if (!disposed && !silent) {
        setModalFeedback(modal, {
          kind: 'error',
          text: `Write failed (${auditLabel || tagName}): ${err.message}`,
        });
      }
      return { ok: false, error: err };
    } finally {
      modal.writingKeys.delete(rowKey);
      if (!disposed) patchAllOpenModals();
    }
  }

  async function executeSlotAction(modal, { slot, coerced, tagRow, routeInfo }) {
    const rowKey = `slot:${slot.slotId}`;
    const auditLabel = `${slot.label}: ${coerced.displayText} (${slot.dataType}) → ${getTagName(tagRow)}`;
    const result = await executeProtocolWriteRaw(modal, {
      rowKey,
      tagRow,
      value: coerced.value,
      routeInfo,
      auditLabel,
    });

    // Momentary pulse release write (e.g. Fault Reset 1 -> 0 after pulseMs)
    if (result?.ok && slot.kind === 'command' && slot.writeMode === 'pulse' && !disposed) {
      const relCoerced = coerceFaceplateSlotWriteValue(slot, slot.releaseValue ?? '0');
      if (relCoerced.ok) {
        const delayMs = Math.max(100, Math.min(10000, Number(slot.pulseMs) || 500));
        const timer = setTimeout(() => {
          activePulseTimers.delete(timer);
          if (disposed || !openModals.has(modal.nodeId)) return;
          void executeProtocolWriteRaw(modal, {
            rowKey: `slot-rel:${slot.slotId}`,
            tagRow,
            value: relCoerced.value,
            routeInfo,
            silent: true,
          });
        }, delayMs);
        activePulseTimers.add(timer);
      }
    }
  }

  function triggerFaceplateSlot(modal, slotId, { overrideRawValue, skipConfirm = false } = {}) {
    if (disposed || !modal || !slotId) return;
    const model = modal.model || buildModelForNode(modal.nodeId);
    if (!model) return;
    const cfg = model.faceplateConfig || {};
    const ui = model.uiAccess || {};
    const slot = (cfg.slots || []).find((s) => s.slotId === slotId);
    if (!slot) return;

    if (slot.kind === 'setpoint') {
      if (!ui.isAdminRole && slot.operatorAccess !== 'write') {
        setModalFeedback(modal, { kind: 'error', text: 'Admin role required to change setpoint.' });
        return;
      }
    } else if (!ui.canWriteCommands) {
      setModalFeedback(modal, { kind: 'error', text: 'Viewer role is read-only.' });
      return;
    }

    const anyConnected = (model.devices || []).some(isDevConnected);
    if (cfg.disableWhenOffline !== false && !anyConnected) {
      setModalFeedback(modal, { kind: 'warn', text: 'Device is offline — connect device before sending commands.' });
      return;
    }

    if (!slot.tagKey) {
      setModalFeedback(modal, {
        kind: 'warn',
        text: ui.isAdminRole
          ? `Slot "${slot.label}" has no bound tag. Click [Edit] to assign a writable tag.`
          : `Command "${slot.label}" is not configured yet. Contact an Administrator.`,
      });
      return;
    }

    const tagRow = findTagRowByName(model, slot.tagKey);
    if (!tagRow) {
      setModalFeedback(modal, { kind: 'error', text: `Bound tag "${slot.tagKey}" was not found in project communication mappings.` });
      return;
    }

    if (!isTagWritable(tagRow)) {
      setModalFeedback(modal, { kind: 'error', text: `Target tag "${slot.tagKey}" is configured as read-only.` });
      return;
    }

    const routeInfo = resolveProtocolWriteRoute(tagRow.protocol);
    if (!routeInfo) {
      setModalFeedback(modal, { kind: 'error', text: `Write is unsupported for protocol "${tagRow.protocol || 'unknown'}".` });
      return;
    }

    const coerced = coerceFaceplateSlotWriteValue(slot, overrideRawValue);
    if (!coerced.ok) {
      setModalFeedback(modal, { kind: 'error', text: coerced.error });
      return;
    }

    if (!skipConfirm && slot.confirmRequired) {
      modal.pendingSlotCommand = {
        slot,
        coerced,
        displayText: coerced.displayText,
        tagRow,
        routeInfo,
      };
      renderConfirmationAndFeedback(modal);
      return;
    }

    void executeSlotAction(modal, { slot, coerced, tagRow, routeInfo });
  }

  function triggerRowWrite(modal, rowKey) {
    if (disposed || !modal || !rowKey) return;
    const model = modal.model || buildModelForNode(modal.nodeId);
    if (!model) return;
    if (!model.permissions?.canWriteTags) {
      setModalFeedback(modal, { kind: 'error', text: `${writeRoleRequirementText}.` });
      return;
    }
    const tagRow = modal.rowLookup.get(rowKey);
    if (!tagRow) return;

    const writeCheck = canWriteRowNow(modal, model, tagRow, rowKey);
    if (!writeCheck.ok) {
      setModalFeedback(modal, { kind: 'warn', text: writeCheck.reason || 'Tag cannot be written right now.' });
      return;
    }

    const routeInfo = resolveProtocolWriteRoute(tagRow.protocol);
    if (!routeInfo) {
      setModalFeedback(modal, { kind: 'error', text: `Write is not supported for protocol "${tagRow.protocol || 'unknown'}".` });
      return;
    }

    const inputEl = modal.refs.tagTbody?.querySelector(`[data-fp-write-input="${escapeCssAttr(rowKey)}"]`);
    if (!inputEl) return;

    const validated = validateModalWriteValue({ rawValue: inputEl.value, tagRow });
    if (!validated || !validated.ok) {
      setModalFeedback(modal, { kind: 'error', text: validated?.error || 'Enter a valid value before writing.' });
      inputEl.focus();
      return;
    }

    const needsConfirm = Boolean(
      tagRow.writeGuard?.confirmRequired
      || tagRow.confirmRequired
      || tagRow.criticalWrite
    );
    if (needsConfirm) {
      modal.pendingWrite = {
        rowKey,
        tagRow,
        tagName: getTagName(tagRow),
        deviceName: tagRow.deviceName || '',
        value: validated.value,
        routeInfo,
      };
      renderConfirmationAndFeedback(modal);
      return;
    }

    void executeProtocolWriteRaw(modal, { rowKey, tagRow, value: validated.value, routeInfo });
  }

  function focusModal(nodeId) {
    const modal = openModals.get(nodeId);
    if (!modal) return;
    focusedNodeId = nodeId;
    modal.zIndex = ++zCounter;
    modal.el.style.zIndex = String(modal.zIndex);
    for (const [id, m] of openModals.entries()) {
      m.el.classList.toggle('is-focused', id === nodeId);
    }
  }

  function notifyOpenChange() {
    if (disposed || typeof onOpenChange !== 'function') return;
    try {
      onOpenChange([...openModals.keys()]);
    } catch (err) {
      console.error('[design-studio:faceplateModal] onOpenChange error:', err);
    }
  }

  function closeNode(nodeId, { silent = false } = {}) {
    const modal = openModals.get(nodeId);
    if (!modal) return;
    if (modal.feedbackTimer) {
      clearTimeout(modal.feedbackTimer);
      modal.feedbackTimer = null;
    }
    if (activePointerOp && activePointerOp.nodeId === nodeId) {
      activePointerOp = null;
    }
    modal.el.remove();
    openModals.delete(nodeId);

    if (focusedNodeId === nodeId) {
      focusedNodeId = null;
      let topModal = null;
      for (const m of openModals.values()) {
        if (!topModal || m.zIndex > topModal.zIndex) topModal = m;
      }
      if (topModal) focusModal(topModal.nodeId);
    }

    if (!silent) {
      notifyOpenChange();
    }
  }

  function closeAll() {
    const hadOpen = openModals.size > 0;
    for (const id of [...openModals.keys()]) {
      closeNode(id, { silent: true });
    }
    if (hadOpen) {
      notifyOpenChange();
    }
  }

  function evictOldestIfNeeded() {
    while (openModals.size >= maxOpen) {
      let victim = null;
      for (const m of openModals.values()) {
        if (m.nodeId === focusedNodeId) continue;
        if (!victim || m.openedOrder < victim.openedOrder) victim = m;
      }
      if (!victim) {
        for (const m of openModals.values()) {
          if (!victim || m.openedOrder < victim.openedOrder) victim = m;
        }
      }
      if (!victim) break;
      closeNode(victim.nodeId, { silent: true });
    }
  }

  function onGlobalPointerMove(ev) {
    if (!activePointerOp || disposed) return;
    const modal = openModals.get(activePointerOp.nodeId);
    if (!modal) {
      activePointerOp = null;
      return;
    }
    const dx = ev.clientX - activePointerOp.startX;
    const dy = ev.clientY - activePointerOp.startY;
    const orig = activePointerOp.origRect;
    let candidate;
    if (activePointerOp.mode === 'drag') {
      candidate = { x: orig.x + dx, y: orig.y + dy, width: orig.width, height: orig.height };
    } else {
      const resizeE = activePointerOp.mode === 'resize-e' || activePointerOp.mode === 'resize-se';
      const resizeS = activePointerOp.mode === 'resize-s' || activePointerOp.mode === 'resize-se';
      candidate = {
        x: orig.x,
        y: orig.y,
        width: resizeE ? orig.width + dx : orig.width,
        height: resizeS ? orig.height + dy : orig.height,
      };
    }
    const clamped = clampModalRect(candidate, getViewportSize(), MODAL_LIMITS);
    modal.rect = clamped;
    applyRectToElement(modal.el, clamped);
  }

  function onGlobalPointerUp() {
    if (!activePointerOp) return;
    const modal = openModals.get(activePointerOp.nodeId);
    if (modal) {
      modal.el.classList.remove('is-dragging', 'is-resizing');
    }
    activePointerOp = null;
  }

  function onWindowResize() {
    if (disposed || openModals.size === 0) return;
    const vp = getViewportSize();
    for (const modal of openModals.values()) {
      modal.rect = clampModalRect(modal.rect, vp, MODAL_LIMITS);
      applyRectToElement(modal.el, modal.rect);
    }
  }

  window.addEventListener('pointermove', onGlobalPointerMove);
  window.addEventListener('pointerup', onGlobalPointerUp);
  window.addEventListener('pointercancel', onGlobalPointerUp);
  window.addEventListener('resize', onWindowResize);

  function openForNode(nodeId) {
    if (disposed || !nodeId) return null;

    if (openModals.has(nodeId)) {
      focusModal(nodeId);
      patchModal(openModals.get(nodeId));
      return openModals.get(nodeId);
    }

    const model = buildModelForNode(nodeId);
    if (!model) return null;

    evictOldestIfNeeded();

    const vp = getViewportSize();
    const isAdmin = Boolean(model.uiAccess?.isAdminRole);
    const hasImage = Boolean(model.faceplateConfig?.showImage);
    const baseHeight = isAdmin
      ? (hasImage ? COMPACT_MODAL_HEIGHT_ADMIN : 410)
      : (hasImage ? COMPACT_MODAL_HEIGHT_OPERATOR : 300);
    const offset = (cascadeIdx % 4) * 28;
    cascadeIdx += 1;
    const initialRect = clampModalRect(
      {
        x: Math.max(20, Math.round((vp.width - COMPACT_MODAL_WIDTH) / 2) + offset - 28),
        y: 28 + offset,
        width: Math.min(COMPACT_MODAL_WIDTH, Math.max(MODAL_LIMITS.minW, vp.width - 32)),
        height: Math.min(baseHeight, Math.max(MODAL_LIMITS.minH, vp.height - 32)),
      },
      vp,
      MODAL_LIMITS
    );

    const winEl = document.createElement('div');
    winEl.className = 'ds-fp-window ds-fp-faceplate-window';
    winEl.setAttribute('role', 'dialog');
    winEl.setAttribute('aria-label', `${model.nodeLabel} Live Faceplate`);
    winEl.dataset.fpNodeId = nodeId;
    applyRectToElement(winEl, initialRect);

    winEl.innerHTML = `
      <div class="ds-fp-header" data-fp-drag-handle>
        <div class="ds-fp-header-left">
          <span class="ds-fp-title-accent"></span>
          <span class="ds-fp-title" data-fp-ref="title">${escHtml(model.nodeLabel)}</span>
          <div class="ds-fp-header-meta" data-fp-ref="meta"></div>
        </div>
        <div class="ds-fp-header-actions">
          <button type="button" class="ds-btn xs ds-fp-edit-btn" data-fp-action="edit-config" data-fp-ref="editBtn" title="Edit Faceplate Configuration (Dynamic KPIs, Buttons &amp; Setpoints)">✎ Edit</button>
          <button type="button" class="ds-btn xs" data-fp-action="refresh" data-fp-ref="refreshBtn" title="Refresh live device &amp; tag status">↻</button>
          <button type="button" class="ds-btn xs ds-fp-close-btn" data-fp-action="close" title="Close faceplate" aria-label="Close">×</button>
        </div>
      </div>

      <div class="ds-fp-tabs" data-fp-ref="tabBar" role="tablist">
        <button type="button" class="ds-fp-tab active" data-fp-tab="control" role="tab">Control</button>
        <button type="button" class="ds-fp-tab" data-fp-tab="diagnostics" role="tab">Diagnostics &amp; Tags</button>
        <button type="button" class="ds-fp-tab" data-fp-tab="audit" role="tab">Audit Log</button>
      </div>

      <div class="ds-fp-body">
        <div class="ds-fp-banner-slot" data-fp-ref="bannerSlot"></div>

        <div class="ds-fp-pane ds-fp-control-pane" data-fp-ref="controlPane"></div>

        <div class="ds-fp-pane ds-fp-diag-pane" data-fp-ref="diagnosticsPane" style="display:none;">
          <section class="ds-fp-section is-devices">
            <div class="ds-fp-section-head">
              <span class="ds-fp-section-title">Connected Devices</span>
              <span class="ds-fp-section-hint">Per-device connection control</span>
            </div>
            <div class="ds-fp-dev-table-wrap">
              <table class="ds-fp-dev-table">
                <thead>
                  <tr>
                    <th>Device</th>
                    <th>Control</th>
                    <th>Status</th>
                    <th>Protocol</th>
                    <th>Endpoint / Port</th>
                    <th>Tags</th>
                  </tr>
                </thead>
                <tbody data-fp-ref="devTbody"></tbody>
              </table>
            </div>
          </section>

          <section class="ds-fp-section is-tags">
            <div class="ds-fp-section-head">
              <span class="ds-fp-section-title">Live Tag Values &amp; Real-Time Write Control</span>
            </div>
            <div class="ds-fp-filter-bar">
              <div class="ds-fp-filter-pills" data-fp-ref="filterPillsWrap"></div>
              <input type="search" class="ds-input sm ds-fp-search" data-fp-ref="searchInput" placeholder="Search tag, register, device…" aria-label="Search tags" />
            </div>
            <div class="ds-fp-tag-table-wrap">
              <table class="ds-fp-tag-table">
                <thead>
                  <tr>
                    <th>Tag / Register Address</th>
                    <th>Device</th>
                    <th>Access</th>
                    <th>Live Value</th>
                    <th>Quality</th>
                    <th>Last Sample</th>
                    <th>Write Value</th>
                  </tr>
                </thead>
                <tbody data-fp-ref="tagTbody"></tbody>
              </table>
            </div>
          </section>
        </div>

        <div class="ds-fp-pane ds-fp-audit-pane" data-fp-ref="auditPane" style="display:none;"></div>
      </div>

      <div class="ds-fp-footer" data-fp-ref="footerEl"></div>

      <div class="ds-fp-resize-e" data-fp-resize="resize-e" aria-hidden="true"></div>
      <div class="ds-fp-resize-s" data-fp-resize="resize-s" aria-hidden="true"></div>
      <div class="ds-fp-resize-se" data-fp-resize="resize-se" title="Drag to resize" aria-hidden="true"></div>
    `;

    const modal = {
      nodeId,
      el: winEl,
      rect: initialRect,
      savedCompactRect: null,
      zIndex: ++zCounter,
      openedOrder: ++openSeq,
      model,
      activeTab: 'control',
      deviceFilter: 'all',
      boundOnly: model.boundTagCount > 0,
      searchQuery: '',
      ctrlStructureSig: '',
      devStructureSig: '',
      filterBarSig: '',
      tagStructureSig: '',
      rowLookup: new Map(),
      busyDevices: new Set(),
      writingKeys: new Set(),
      pendingDisconnect: null,
      pendingWrite: null,
      pendingSlotCommand: null,
      feedback: null,
      feedbackTimer: null,
      runtimeAudit: [],
      lastWriteSummary: '',
      refs: {
        titleEl: winEl.querySelector('[data-fp-ref="title"]'),
        metaEl: winEl.querySelector('[data-fp-ref="meta"]'),
        editBtn: winEl.querySelector('[data-fp-ref="editBtn"]'),
        refreshBtn: winEl.querySelector('[data-fp-ref="refreshBtn"]'),
        tabBar: winEl.querySelector('[data-fp-ref="tabBar"]'),
        bannerSlot: winEl.querySelector('[data-fp-ref="bannerSlot"]'),
        controlPane: winEl.querySelector('[data-fp-ref="controlPane"]'),
        diagnosticsPane: winEl.querySelector('[data-fp-ref="diagnosticsPane"]'),
        auditPane: winEl.querySelector('[data-fp-ref="auditPane"]'),
        footerEl: winEl.querySelector('[data-fp-ref="footerEl"]'),
        devTbody: winEl.querySelector('[data-fp-ref="devTbody"]'),
        filterPillsWrap: winEl.querySelector('[data-fp-ref="filterPillsWrap"]'),
        searchInput: winEl.querySelector('[data-fp-ref="searchInput"]'),
        tagTbody: winEl.querySelector('[data-fp-ref="tagTbody"]'),
      },
    };

    // Strict pointer/wheel/touch isolation from Three.js OrbitControls & 2D SVG canvas
    winEl.addEventListener('pointerdown', (ev) => {
      ev.stopPropagation();
      focusModal(nodeId);
    });
    winEl.addEventListener('mousedown', (ev) => ev.stopPropagation());
    winEl.addEventListener('wheel', (ev) => ev.stopPropagation(), { passive: true });
    winEl.addEventListener('touchstart', (ev) => ev.stopPropagation(), { passive: true });
    winEl.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') {
        ev.stopPropagation();
        closeNode(nodeId);
        return;
      }
      const tag = ev.target?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') {
        ev.stopPropagation();
      }
    });

    // Drag start on header
    const headerEl = winEl.querySelector('[data-fp-drag-handle]');
    headerEl?.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      if (ev.target.closest('button, input, select, a')) return;
      ev.preventDefault();
      ev.stopPropagation();
      focusModal(nodeId);
      activePointerOp = {
        nodeId,
        mode: 'drag',
        startX: ev.clientX,
        startY: ev.clientY,
        origRect: { ...modal.rect },
      };
      winEl.classList.add('is-dragging');
    });

    // Resize handles
    winEl.querySelectorAll('[data-fp-resize]').forEach((handleEl) => {
      handleEl.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0) return;
        ev.preventDefault();
        ev.stopPropagation();
        focusModal(nodeId);
        activePointerOp = {
          nodeId,
          mode: handleEl.dataset.fpResize,
          startX: ev.clientX,
          startY: ev.clientY,
          origRect: { ...modal.rect },
        };
        winEl.classList.add('is-resizing');
      });
    });

    // Search input listener
    modal.refs.searchInput?.addEventListener('input', () => {
      modal.searchQuery = modal.refs.searchInput.value;
      patchTagTableBody(modal, modal.model || buildModelForNode(nodeId));
    });

    // Enter key inside Setpoint input applies setpoint
    modal.refs.controlPane?.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter') return;
      const spInput = ev.target.closest('[data-fp-sp-input]');
      if (!spInput) return;
      ev.preventDefault();
      ev.stopPropagation();
      triggerFaceplateSlot(modal, spInput.dataset.fpSpInput, { overrideRawValue: spInput.value });
    });

    // Enter key inside raw tag write input triggers row write
    modal.refs.tagTbody?.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter') return;
      const inputEl = ev.target.closest('[data-fp-write-input]');
      if (!inputEl) return;
      ev.preventDefault();
      ev.stopPropagation();
      triggerRowWrite(modal, inputEl.dataset.fpWriteInput);
    });

    // Delegated click handler inside the floating modal
    winEl.addEventListener('click', (ev) => {
      // Tab switching (Admin only)
      const tabBtn = ev.target.closest('[data-fp-tab]');
      if (tabBtn) {
        switchTab(modal, tabBtn.dataset.fpTab);
        return;
      }

      // Header actions
      const actionBtn = ev.target.closest('[data-fp-action]');
      if (actionBtn) {
        const act = actionBtn.dataset.fpAction;
        if (act === 'close') {
          closeNode(nodeId);
        } else if (act === 'refresh') {
          void refreshCommStatus(modal);
        } else if (act === 'edit-config') {
          if (modal.model?.uiAccess?.isAdminRole && typeof onEditFaceplate === 'function') {
            onEditFaceplate(nodeId, modal.model);
          }
        }
        return;
      }

      // Faceplate command slot button click (RUN / STOP / RESET / OPEN / CLOSE)
      const slotCmdBtn = ev.target.closest('[data-fp-slot-cmd]');
      if (slotCmdBtn && !slotCmdBtn.disabled) {
        triggerFaceplateSlot(modal, slotCmdBtn.dataset.fpSlotCmd);
        return;
      }

      // Faceplate setpoint Apply button click (FREQ / SPEED / POSITION / SETPOINT)
      const slotApplyBtn = ev.target.closest('[data-fp-slot-apply]');
      if (slotApplyBtn && !slotApplyBtn.disabled) {
        const sid = slotApplyBtn.dataset.fpSlotApply;
        const inp = modal.refs.controlPane?.querySelector(`[data-fp-sp-input="${escapeCssAttr(sid)}"]`);
        triggerFaceplateSlot(modal, sid, { overrideRawValue: inp ? inp.value : undefined });
        return;
      }

      // Slot command confirmation bar
      if (ev.target.closest('[data-fp-confirm-slot-cmd]')) {
        if (modal.pendingSlotCommand) {
          const pc = modal.pendingSlotCommand;
          modal.pendingSlotCommand = null;
          renderConfirmationAndFeedback(modal);
          void executeSlotAction(modal, pc);
        }
        return;
      }
      if (ev.target.closest('[data-fp-cancel-slot-cmd]')) {
        modal.pendingSlotCommand = null;
        renderConfirmationAndFeedback(modal);
        return;
      }

      // Diagnostics confirmation & feedback controls
      const confirmDiscBtn = ev.target.closest('[data-fp-confirm-disconnect]');
      if (confirmDiscBtn) {
        void handleDeviceToggle(modal, confirmDiscBtn.dataset.fpConfirmDisconnect, 'disconnect');
        return;
      }
      if (ev.target.closest('[data-fp-cancel-disconnect]')) {
        modal.pendingDisconnect = null;
        renderConfirmationAndFeedback(modal);
        return;
      }
      if (ev.target.closest('[data-fp-confirm-write]')) {
        if (modal.pendingWrite) {
          const pw = modal.pendingWrite;
          const latestModel = buildModelForNode(modal.nodeId) || modal.model;
          const latestRow = modal.rowLookup.get(pw.rowKey);
          if (!latestModel || !latestRow) {
            modal.pendingWrite = null;
            setModalFeedback(modal, { kind: 'warn', text: 'Target tag is no longer available for write.' });
            return;
          }
          const writeCheck = canWriteRowNow(modal, latestModel, latestRow, pw.rowKey);
          if (!writeCheck.ok) {
            modal.pendingWrite = null;
            setModalFeedback(modal, { kind: 'warn', text: writeCheck.reason || 'Tag cannot be written right now.' });
            return;
          }
          const latestRoute = resolveProtocolWriteRoute(latestRow.protocol) || pw.routeInfo;
          if (!latestRoute) {
            modal.pendingWrite = null;
            setModalFeedback(modal, { kind: 'warn', text: `Write unsupported for protocol ${latestRow.protocol || 'unknown'}.` });
            return;
          }
          void executeProtocolWriteRaw(modal, {
            rowKey: pw.rowKey,
            tagRow: latestRow,
            value: pw.value,
            routeInfo: latestRoute,
          });
        }
        return;
      }
      if (ev.target.closest('[data-fp-cancel-write]')) {
        modal.pendingWrite = null;
        renderConfirmationAndFeedback(modal);
        return;
      }
      if (ev.target.closest('[data-fp-dismiss-feedback]')) {
        setModalFeedback(modal, null);
        return;
      }

      // Device setup / connect / disconnect (Admin Diagnostics tab)
      const setupBtn = ev.target.closest('[data-fp-dev-setup]');
      if (setupBtn) {
        const devId = setupBtn.dataset.fpDevSetup;
        const dev = (modal.model?.devices || []).find((d) => getDevId(d) === devId) || { id: devId };
        onOpenCommSetup?.(dev);
        return;
      }
      const connBtn = ev.target.closest('[data-fp-dev-connect]');
      if (connBtn) {
        void handleDeviceToggle(modal, connBtn.dataset.fpDevConnect, 'connect');
        return;
      }
      const discBtn = ev.target.closest('[data-fp-dev-disconnect]');
      if (discBtn) {
        const devId = discBtn.dataset.fpDevDisconnect;
        const dev = (modal.model?.devices || []).find((d) => getDevId(d) === devId);
        if (
          dev
          && (isDevConnected(dev) || dev.desired || ['connecting', 'retrying', 'standby'].includes(getDevState(dev)))
          && dev.isShared
        ) {
          modal.pendingDisconnect = {
            deviceId: devId,
            deviceName: getDevName(dev),
            sharedNodeLabels: Array.isArray(dev.sharedNodeLabels) ? dev.sharedNodeLabels : [],
          };
          renderConfirmationAndFeedback(modal);
          return;
        }
        void handleDeviceToggle(modal, devId, 'disconnect');
        return;
      }

      // Filter pills (Admin Diagnostics tab)
      const devFilterBtn = ev.target.closest('[data-fp-filter-dev]');
      if (devFilterBtn) {
        modal.deviceFilter = devFilterBtn.dataset.fpFilterDev || 'all';
        patchFilterBar(modal, modal.model || buildModelForNode(nodeId));
        patchTagTableBody(modal, modal.model || buildModelForNode(nodeId));
        return;
      }
      const boundFilterBtn = ev.target.closest('[data-fp-filter-bound]');
      if (boundFilterBtn) {
        modal.boundOnly = boundFilterBtn.dataset.fpFilterBound === 'bound';
        patchFilterBar(modal, modal.model || buildModelForNode(nodeId));
        patchTagTableBody(modal, modal.model || buildModelForNode(nodeId));
        return;
      }

      // Raw tag write button (Admin Diagnostics tab)
      const writeBtn = ev.target.closest('[data-fp-write-btn]');
      if (writeBtn && !writeBtn.disabled) {
        triggerRowWrite(modal, writeBtn.dataset.fpWriteBtn);
      }
    });

    openModals.set(nodeId, modal);
    layerEl.appendChild(winEl);
    focusModal(nodeId);
    patchModal(modal);
    notifyOpenChange();

    if (typeof api?.comm?.configure === 'function') {
      ensureCommSession().catch(() => {});
    }

    return modal;
  }

  // Subscribe to store structural updates so modals stay synchronized with scene/comm edits
  const storeUnsubs = typeof store?.on === 'function'
    ? [
        store.on('scene', patchAllOpenModals),
        store.on('comm', () => {
          if (commSessionId && openModals.size > 0) {
            ensureCommSession({ force: true }).catch(() => {});
          }
          patchAllOpenModals();
        }),
        store.on('project', patchAllOpenModals),
      ]
    : [];

  function dispose() {
    if (disposed) return;
    disposed = true;
    activePointerOp = null;

    for (const t of activePulseTimers) {
      clearTimeout(t);
    }
    activePulseTimers.clear();

    window.removeEventListener('pointermove', onGlobalPointerMove);
    window.removeEventListener('pointerup', onGlobalPointerUp);
    window.removeEventListener('pointercancel', onGlobalPointerUp);
    window.removeEventListener('resize', onWindowResize);

    for (const unsub of storeUnsubs) {
      try { unsub?.(); } catch { /* ignore */ }
    }
    storeUnsubs.length = 0;

    stopKeepalive();
    stopCommStream();

    if (commSessionId && typeof api?.comm?.release === 'function') {
      const sid = commSessionId;
      commSessionId = null;
      api.comm.release({ sessionId: sid, lease }).catch(() => {});
    }

    closeAll();
    layerEl.remove();
  }

  return {
    openForNode,
    closeNode,
    closeAll,
    focusModal,
    refreshCommStatus,
    syncFromStore: patchAllOpenModals,
    getOpenNodeIds: () => [...openModals.keys()],
    getCommSnapshot: () => commSnapshot,
    isStreamConnected: () => commStreamConnected,
    dispose,
  };
}
