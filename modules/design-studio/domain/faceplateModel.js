// Pure domain model for Build Design Component Faceplate Modals (Phase 4 + ISA-101 Faceplate Profiles).
// STRICTLY PURE ESM: works identically in Node and Browser — zero I/O, zero DB, zero DOM.

import {
  FACEPLATE_DATA_TYPES,
  FACEPLATE_KPI_KINDS,
  FACEPLATE_PROFILES,
  FACEPLATE_PROFILE_IDS,
  FACEPLATE_SLOT_STYLES,
  FACEPLATE_WRITE_MODES,
  MAX_FACEPLATE_KPIS,
  MAX_FACEPLATE_SLOTS,
  coerceFaceplateSlotWriteValue,
  createDynamicCommandSlot,
  createDynamicKpiRow,
  createDynamicSetpointSlot,
  inferDefaultFaceplateProfile,
  normalizeFaceplateConfig,
} from './faceplateContracts.js';

export {
  FACEPLATE_DATA_TYPES,
  FACEPLATE_KPI_KINDS,
  FACEPLATE_PROFILES,
  FACEPLATE_PROFILE_IDS,
  FACEPLATE_SLOT_STYLES,
  FACEPLATE_WRITE_MODES,
  MAX_FACEPLATE_KPIS,
  MAX_FACEPLATE_SLOTS,
  coerceFaceplateSlotWriteValue,
  createDynamicCommandSlot,
  createDynamicKpiRow,
  createDynamicSetpointSlot,
  inferDefaultFaceplateProfile,
  normalizeFaceplateConfig,
};

export const MAX_OPEN_FACEPLATES = 4;

const CONNECTION_TOGGLE_ROLES = Object.freeze(
  new Set(['admin', 'administrator', 'engineer', 'publisher'])
);

const TAG_WRITE_ROLES = Object.freeze(
  new Set(['admin', 'administrator', 'engineer', 'publisher', 'operator'])
);

const BOOLEAN_TYPES = Object.freeze(
  new Set(['bool', 'boolean', 'bit', 'coil', 'discrete', 'digital'])
);

const NUMERIC_TYPE_RE =
  /^(?:u?int(?:8|16|32|64)?|float(?:32|64)?|double|l?real|number|numeric|integer|d?word|analog|s?byte|u?short|u?long)$/;

/**
 * Resolve the backend communication write route metadata for a device protocol.
 *
 * @param {unknown} protocol
 * @returns {{ route: string, kind: string, requiresConfirmed: boolean } | null}
 */
export function resolveProtocolWriteRoute(protocol) {
  const norm = String(protocol || '').trim().toLowerCase();
  if (!norm) return null;

  if (norm === 'siemens-s7' || norm === 's7' || norm === 's7-tcp') {
    return { route: 's7-write', kind: 's7', requiresConfirmed: false };
  }
  if (norm === 'opc-ua' || norm === 'opc-ua-native' || norm === 'opcua') {
    return { route: 'opc-ua-write', kind: 'opc-ua', requiresConfirmed: true };
  }
  if (norm === 'bacnet-mstp' || norm === 'bacnet') {
    return { route: 'bacnet-write', kind: 'bacnet-mstp', requiresConfirmed: true };
  }
  if (norm === 'dnp3-tcp') {
    return { route: 'dnp3-tcp-write', kind: 'dnp3-tcp', requiresConfirmed: true };
  }
  if (norm === 'dnp3-serial') {
    return { route: 'dnp3-serial-write', kind: 'dnp3-serial', requiresConfirmed: true };
  }
  if (norm === 'ethernet-ip' || norm === 'ethernetip') {
    return { route: 'ethernet-ip-write', kind: 'ethernet-ip', requiresConfirmed: true };
  }
  if (norm === 'raw-tcp') {
    return { route: 'raw-tcp-write', kind: 'raw-tcp', requiresConfirmed: true };
  }
  if (norm === 'slmp-tcp' || norm === 'slmp') {
    return { route: 'slmp-write', kind: 'slmp-tcp', requiresConfirmed: true };
  }
  if (norm === 'ethercat') {
    return { route: 'ethercat-write', kind: 'ethercat', requiresConfirmed: true };
  }
  if (norm === 'mqtt') {
    return { route: 'mqtt-publish', kind: 'mqtt', requiresConfirmed: false };
  }
  if (norm.includes('modbus')) {
    return { route: 'modbus-write', kind: 'modbus', requiresConfirmed: true };
  }

  return null;
}

/**
 * Resolve RBAC permissions for faceplate actions.
 *
 * @param {unknown} role
 * @param {{ allowOperatorCommWrite?: boolean }} [options]
 * @returns {{ role: string, canToggleConnection: boolean, canWriteTags: boolean, writeDisabledReason?: string }}
 */
export function resolveFaceplatePermissions(role, { allowOperatorCommWrite = true } = {}) {
  const r = String(role || '').trim().toLowerCase();
  const canToggleConnection = CONNECTION_TOGGLE_ROLES.has(r);
  const isOperatorBlocked = r === 'operator' && !allowOperatorCommWrite;
  const canWriteTags = isOperatorBlocked ? false : TAG_WRITE_ROLES.has(r);
  const result = {
    role: r || 'viewer',
    canToggleConnection,
    canWriteTags,
  };
  if (isOperatorBlocked) {
    result.writeDisabledReason = 'Engineer or Admin role required for direct comm writes';
  }
  return result;
}

/**
 * Resolve role-gated UI capabilities for the ISA-101 Live Popup Faceplate.
 * Admin / Engineer / Publisher get full Control + Setpoint + Edit + Diagnostics + Audit Log.
 * Operator gets clean Control faceplate (RUN / STOP / RESET + read-only KPIs; Setpoint hidden unless slot allows write).
 * Viewer gets read-only faceplate.
 *
 * @param {unknown} role
 * @param {{ isAdmin?: boolean, allowOperatorCommWrite?: boolean }} [options]
 */
export function resolveFaceplateUiAccess(role, { isAdmin = false, allowOperatorCommWrite = true } = {}) {
  const r = String(role || '').trim().toLowerCase() || 'viewer';
  const isAdminRole = Boolean(isAdmin) || CONNECTION_TOGGLE_ROLES.has(r);
  const isOperatorRole = !isAdminRole && r === 'operator';
  const isViewerRole = !isAdminRole && !isOperatorRole;
  return {
    role: isAdmin && !CONNECTION_TOGGLE_ROLES.has(r) ? 'admin' : r,
    displayRole: isAdminRole ? (r === 'engineer' ? 'ENGINEER' : 'ADMIN') : (isOperatorRole ? 'OPERATOR' : 'VIEWER'),
    isAdminRole,
    isOperatorRole,
    isViewerRole,
    canEditConfig: isAdminRole,
    canSeeDiagnostics: isAdminRole,
    canSeeAuditLog: isAdminRole,
    canWriteCommands: isAdminRole || (isOperatorRole && Boolean(allowOperatorCommWrite)),
    canWriteSetpoints: isAdminRole,
  };
}

function toTrimmed(val) {
  if (val === null || val === undefined) return '';
  return String(val).trim();
}

function toFiniteNumberOrNull(val) {
  if (val === null || val === undefined || val === '' || typeof val === 'boolean') {
    return null;
  }
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function normalizeAccess(rawAccess, writeEnabled) {
  const s = toTrimmed(rawAccess).toLowerCase();
  if (s === 'write' || s === 'wo' || s === 'write-only' || s === 'write_only') {
    return 'write';
  }
  if (s === 'read-write' || s === 'read_write' || s === 'rw' || s === 'readwrite') {
    return 'read-write';
  }
  if (s === 'read' || s === 'ro' || s === 'r' || s === 'read-only' || s === 'read_only') {
    return 'read';
  }
  return writeEnabled === true ? 'read-write' : 'read';
}

function formatDeviceEndpoint(dev) {
  if (!dev || typeof dev !== 'object') return '—';
  const endpointUrl = toTrimmed(dev.endpointUrl ?? dev.endpoint ?? dev.brokerUrl ?? dev.url);
  if (endpointUrl) return endpointUrl;

  const host = toTrimmed(dev.host ?? dev.ip);
  if (host) {
    const port = toTrimmed(dev.port);
    return port ? `${host}:${port}` : host;
  }

  const serial = toTrimmed(dev.serialPath ?? dev.comPort ?? dev.serialPort ?? dev.path);
  if (serial) return serial;

  return '—';
}

function extractNodeDirectDeviceIds(node) {
  if (!node || typeof node !== 'object') return [];
  const out = [];
  const seen = new Set();
  const push = (val) => {
    const s = toTrimmed(val);
    if (!s || seen.has(s)) return;
    seen.add(s);
    out.push(s);
  };

  if (Array.isArray(node.deviceIds) && node.deviceIds.length > 0) {
    for (const id of node.deviceIds) push(id);
    if (node.deviceId) push(node.deviceId);
  } else if (node.deviceId) {
    push(node.deviceId);
  }
  return out;
}

function resolveLiveEntry(tag, commSnapshot, liveValues) {
  const snapTags = commSnapshot && typeof commSnapshot === 'object' ? commSnapshot.tags : null;
  if (snapTags && typeof snapTags === 'object' && Object.prototype.hasOwnProperty.call(snapTags, tag)) {
    const entry = snapTags[tag];
    if (entry !== undefined && entry !== null) return entry;
  }
  if (liveValues instanceof Map) {
    if (liveValues.has(tag)) return liveValues.get(tag);
  } else if (liveValues && typeof liveValues === 'object') {
    if (Object.prototype.hasOwnProperty.call(liveValues, tag)) {
      return liveValues[tag];
    }
  }
  return null;
}

/**
 * Build the complete view model for a component's floating faceplate modal.
 *
 * @param {object} params
 * @param {Record<string, any>} params.node
 * @param {Array<Record<string, any>>} [params.sceneNodes=[]]
 * @param {Array<Record<string, any>>} [params.projectDevices=[]]
 * @param {Array<Record<string, any>>} [params.projectTags=[]]
 * @param {Array<Record<string, any>>} [params.bindings=[]]
 * @param {Record<string, any> | null} [params.commSnapshot=null]
 * @param {Map<string, any> | Record<string, any> | null} [params.liveValues=null]
 * @param {string} [params.currentUserRole='viewer']
 * @param {boolean} [params.allowOperatorCommWrite=true]
 */
export function buildComponentFaceplateModel({
  node,
  sceneNodes = [],
  projectDevices = [],
  projectTags = [],
  bindings = [],
  commSnapshot = null,
  liveValues = null,
  currentUserRole = 'viewer',
  allowOperatorCommWrite = true,
} = {}) {
  const safeNode = node && typeof node === 'object' ? node : {};
  const nodeId = toTrimmed(safeNode.nodeId ?? safeNode.id);
  const nodeLabel = toTrimmed(safeNode.label ?? safeNode.name) || nodeId || 'Component';
  const permissions = resolveFaceplatePermissions(currentUserRole, { allowOperatorCommWrite });

  const safeSceneNodes = Array.isArray(sceneNodes) ? sceneNodes : [];
  const safeDevices = Array.isArray(projectDevices) ? projectDevices : [];
  const safeTags = Array.isArray(projectTags) ? projectTags : [];
  const allBindings = Array.isArray(bindings) ? bindings : [];
  const safeBindings = allBindings.filter((b) => {
    if (!b || typeof b !== 'object') return false;
    const bNodeId = toTrimmed(b.nodeId);
    return !bNodeId || !nodeId || bNodeId === nodeId;
  });

  // Index projectDevices by id, deviceId, and name (prefer explicit id/deviceId over name)
  const deviceById = new Map();
  const deviceByName = new Map();
  for (const dev of safeDevices) {
    if (!dev || typeof dev !== 'object') continue;
    const id = toTrimmed(dev.id);
    const devId = toTrimmed(dev.deviceId);
    const name = toTrimmed(dev.name);
    if (id && !deviceById.has(id)) deviceById.set(id, dev);
    if (devId && !deviceById.has(devId)) deviceById.set(devId, dev);
    if (name && !deviceByName.has(name)) deviceByName.set(name, dev);
  }

  const findProjectDevice = (key) => {
    const k = toTrimmed(key);
    if (!k) return null;
    return deviceById.get(k) || deviceByName.get(k) || null;
  };

  const canonicalDeviceId = (key) => {
    const k = toTrimmed(key);
    if (!k) return '';
    const dev = findProjectDevice(k);
    if (!dev) return k;
    return toTrimmed(dev.id ?? dev.deviceId ?? dev.name) || k;
  };

  // Index commSnapshot.devices by id (and deviceId)
  const snapDeviceById = new Map();
  const snapDevices = Array.isArray(commSnapshot?.devices) ? commSnapshot.devices : [];
  for (const sd of snapDevices) {
    if (!sd || typeof sd !== 'object') continue;
    const sid = toTrimmed(sd.id ?? sd.deviceId);
    if (sid && !snapDeviceById.has(sid)) {
      snapDeviceById.set(sid, sd);
    }
    const canon = canonicalDeviceId(sid);
    if (canon && !snapDeviceById.has(canon)) {
      snapDeviceById.set(canon, sd);
    }
  }

  // Index projectTags by tag name for binding lookup
  const mappingByTag = new Map();
  for (const m of safeTags) {
    if (!m || typeof m !== 'object') continue;
    const tagName = toTrimmed(m.tag ?? m.tagKey ?? m.name);
    if (tagName && !mappingByTag.has(tagName)) {
      mappingByTag.set(tagName, m);
    }
  }

  // Index bindings by tag name (preserving order)
  const bindingByTag = new Map();
  for (const b of safeBindings) {
    const tagName = toTrimmed(b.tagKey ?? b.tag);
    if (tagName && !bindingByTag.has(tagName)) {
      bindingByTag.set(tagName, b);
    }
  }

  // Resolve assigned device IDs: node.deviceIds (fallback node.deviceId) + bindings' deviceIds
  const resolvedDeviceIds = [];
  const resolvedDeviceSet = new Set();
  const addResolvedDeviceId = (rawId) => {
    const canon = canonicalDeviceId(rawId);
    if (!canon || resolvedDeviceSet.has(canon)) return;
    resolvedDeviceSet.add(canon);
    resolvedDeviceIds.push(canon);
  };

  for (const id of extractNodeDirectDeviceIds(safeNode)) {
    addResolvedDeviceId(id);
  }

  for (const b of safeBindings) {
    const cfgDevId = toTrimmed(b.config?.deviceId ?? b.deviceId);
    if (cfgDevId) addResolvedDeviceId(cfgDevId);
    const tagName = toTrimmed(b.tagKey ?? b.tag);
    if (tagName) {
      const matched = mappingByTag.get(tagName);
      if (matched) {
        const mDevId = toTrimmed(matched.deviceId ?? matched.deviceName);
        if (mDevId) addResolvedDeviceId(mDevId);
      }
    }
  }

  // Precompute shared-device map across all OTHER sceneNodes and their bindings
  const sharedLabelsByDeviceId = new Map();
  const sceneNodeLabelById = new Map();
  const addSharedLabel = (rawDevId, label) => {
    const canon = canonicalDeviceId(rawDevId);
    if (!canon || !label) return;
    if (!sharedLabelsByDeviceId.has(canon)) {
      sharedLabelsByDeviceId.set(canon, []);
    }
    const labels = sharedLabelsByDeviceId.get(canon);
    if (!labels.includes(label)) {
      labels.push(label);
    }
  };

  for (const other of safeSceneNodes) {
    if (!other || typeof other !== 'object') continue;
    const otherId = toTrimmed(other.nodeId ?? other.id);
    const otherLabel = toTrimmed(other.label ?? other.name) || otherId || 'Component';
    if (otherId && !sceneNodeLabelById.has(otherId)) {
      sceneNodeLabelById.set(otherId, otherLabel);
    }
    if (otherId && nodeId && otherId === nodeId) continue;
    if (other === safeNode) continue;

    for (const rawId of extractNodeDirectDeviceIds(other)) {
      addSharedLabel(rawId, otherLabel);
    }
  }

  for (const b of allBindings) {
    if (!b || typeof b !== 'object') continue;
    const bNodeId = toTrimmed(b.nodeId);
    if (!bNodeId || !nodeId || bNodeId === nodeId) continue;
    const bTagKey = toTrimmed(b.tagKey ?? b.tag);
    const matchedMapping = bTagKey ? mappingByTag.get(bTagKey) : null;
    const bDevId =
      toTrimmed(b.config?.deviceId) ||
      toTrimmed(b.deviceId) ||
      toTrimmed(matchedMapping?.deviceId) ||
      toTrimmed(matchedMapping?.deviceName);
    if (bDevId) {
      const otherLabel = sceneNodeLabelById.get(bNodeId) || bNodeId;
      addSharedLabel(bDevId, otherLabel);
    }
  }

  // Build resolved device summaries (tagCount populated after tags are assembled)
  const deviceSummaryById = new Map();
  const devices = resolvedDeviceIds.map((devId) => {
    const dev = findProjectDevice(devId) || {};
    const snapDev =
      snapDeviceById.get(devId) ||
      (dev.id ? snapDeviceById.get(toTrimmed(dev.id)) : null) ||
      (dev.deviceId ? snapDeviceById.get(toTrimmed(dev.deviceId)) : null) ||
      null;

    const state = toTrimmed(snapDev?.state) || 'disconnected';
    const connected = state.toLowerCase() === 'connected';
    const sharedNodeLabels = sharedLabelsByDeviceId.get(devId) || [];

    const summary = {
      id: devId,
      name: toTrimmed(dev.name) || devId,
      brand: toTrimmed(dev.brand),
      model: toTrimmed(dev.model),
      protocol: toTrimmed(dev.protocol),
      endpoint: formatDeviceEndpoint(dev),
      needsConnectionSetup: Boolean(
        dev.needsConnectionSetup || dev.configurationStatus === 'incomplete'
      ),
      state,
      connected,
      desired: Boolean(snapDev?.desired),
      writeToken: toTrimmed(snapDev?.writeToken),
      error: toTrimmed(snapDev?.error),
      tagCount: 0,
      sharedNodeLabels,
      isShared: sharedNodeLabels.length > 0,
    };
    deviceSummaryById.set(devId, summary);
    return summary;
  });

  // Helper to construct a normalized tag row
  const buildTagRow = (mapping, binding) => {
    const tagName = toTrimmed(mapping?.tag ?? mapping?.tagKey ?? mapping?.name ?? binding?.tagKey ?? binding?.tag);
    const rawDevKey = toTrimmed(
      mapping?.deviceId ?? mapping?.deviceName ?? binding?.config?.deviceId ?? binding?.deviceId
    );
    const devId = canonicalDeviceId(rawDevKey);
    const devSummary = devId ? deviceSummaryById.get(devId) || null : null;
    const projectDev = devId ? findProjectDevice(devId) : null;

    const deviceName =
      devSummary?.name ||
      toTrimmed(projectDev?.name) ||
      toTrimmed(mapping?.deviceName) ||
      devId;
    const protocol =
      toTrimmed(mapping?.protocol) ||
      devSummary?.protocol ||
      toTrimmed(projectDev?.protocol);

    const isMapped = Boolean(mapping);
    const access = isMapped
      ? normalizeAccess(mapping.access, mapping.writeEnabled)
      : 'read';
    const writeEnabled = isMapped
      ? (mapping.writeEnabled !== undefined ? Boolean(mapping.writeEnabled) : access !== 'read')
      : false;
    const writeGuard =
      binding?.writeGuard ?? binding?.config?.writeGuard ?? mapping?.writeGuard ?? null;

    const writeRoute = resolveProtocolWriteRoute(protocol);
    const deviceConnected = Boolean(devSummary?.connected);

    let canWriteNow = false;
    let writeDisabledReason = '';
    if (!permissions.canWriteTags) {
      writeDisabledReason =
        permissions.writeDisabledReason || 'Viewer role is read-only';
    } else if (!isMapped || access === 'read' || mapping.writeEnabled === false) {
      writeDisabledReason = 'Tag is read-only';
    } else if (mapping.enabled === false) {
      writeDisabledReason = 'Tag mapping is disabled';
    } else if (writeGuard && writeGuard.enabled === false) {
      writeDisabledReason = 'Write disabled by guard';
    } else if (!writeRoute) {
      writeDisabledReason = 'Protocol write not supported';
    } else if (!deviceConnected) {
      writeDisabledReason = 'Device offline — connect first';
    } else {
      canWriteNow = true;
    }

    const live = resolveLiveEntry(tagName, commSnapshot, liveValues);
    const liveIsObj = live !== null && typeof live === 'object';
    const value = liveIsObj
      ? (Object.prototype.hasOwnProperty.call(live, 'value') ? live.value : null)
      : (live !== null && live !== undefined ? live : null);
    const liveError = liveIsObj ? toTrimmed(live.error) : '';
    const quality = liveIsObj && toTrimmed(live.quality)
      ? toTrimmed(live.quality)
      : liveError
        ? 'BAD'
        : value !== null && value !== undefined
          ? 'GOOD'
          : 'UNKNOWN';
    const lastSample = liveIsObj
      ? (live.lastSample ?? live.timestamp ?? live.timestampMs ?? live.updatedAt ?? null)
      : null;

    const opcNodeId = toTrimmed(mapping?.nodeId ?? mapping?.driverFields?.nodeId) || null;
    const address =
      toTrimmed(mapping?.address) ||
      opcNodeId ||
      toTrimmed(mapping?.topic) ||
      '';

    return {
      mappingId: isMapped ? (toTrimmed(mapping.id ?? mapping.mappingId) || null) : null,
      tag: tagName,
      address,
      deviceId: devId,
      deviceName,
      protocol,
      access,
      dataType: toTrimmed(mapping?.dataType ?? mapping?.type),
      unit: toTrimmed(mapping?.unit ?? binding?.config?.unit ?? (liveIsObj ? live.unit : '')),
      writeEnabled,
      writeMin: toFiniteNumberOrNull(mapping?.writeMin),
      writeMax: toFiniteNumberOrNull(mapping?.writeMax),
      nodeId: opcNodeId,
      isBoundToComponent: Boolean(binding),
      bindingId: binding ? (toTrimmed(binding.bindingId ?? binding.id) || null) : null,
      writeGuard,
      value,
      quality,
      lastSample,
      error: liveError,
      canWriteNow,
      writeDisabledReason,
    };
  };

  // Assemble deduplicated tags[]
  const tags = [];
  const seenTags = new Set();

  // 1. All mappings in projectTags belonging to this component's resolved devices
  for (const m of safeTags) {
    if (!m || typeof m !== 'object') continue;
    const tagName = toTrimmed(m.tag ?? m.tagKey ?? m.name);
    if (!tagName || seenTags.has(tagName)) continue;
    const mDevId = canonicalDeviceId(m.deviceId ?? m.deviceName);
    if (mDevId && resolvedDeviceSet.has(mDevId)) {
      seenTags.add(tagName);
      tags.push(buildTagRow(m, bindingByTag.get(tagName) || null));
    }
  }

  // 2. Any bound tag on this node not yet added (cross-device mapping or unmapped fallback row)
  for (const b of safeBindings) {
    const tagName = toTrimmed(b.tagKey ?? b.tag);
    if (!tagName || seenTags.has(tagName)) continue;
    seenTags.add(tagName);
    const matchedMapping = mappingByTag.get(tagName) || null;
    tags.push(buildTagRow(matchedMapping, b));
  }

  // Update per-device tagCount
  for (const row of tags) {
    if (row.deviceId && deviceSummaryById.has(row.deviceId)) {
      deviceSummaryById.get(row.deviceId).tagCount += 1;
    }
  }

  const boundTagCount = tags.reduce((acc, t) => acc + (t.isBoundToComponent ? 1 : 0), 0);

  // Build normalized ISA-101 Live Popup Faceplate configuration & live KPI/state summary
  const rawFpConfig = safeNode.styleOverrides?.faceplateConfig || safeNode.faceplateConfig || null;
  const faceplateConfig = normalizeFaceplateConfig(rawFpConfig, {
    node: safeNode,
    devices,
    tags,
  });

  const tagRowByName = new Map();
  for (const row of tags) {
    if (row.tag && !tagRowByName.has(row.tag)) {
      tagRowByName.set(row.tag, row);
    }
  }

  const kpiCards = (faceplateConfig.kpis || []).map((kpi) => {
    const tagRow = kpi.tagKey ? tagRowByName.get(kpi.tagKey) || null : null;
    const rawVal = tagRow ? tagRow.value : null;
    const quality = tagRow ? tagRow.quality : (kpi.tagKey ? 'DISCONNECTED' : 'UNBOUND');
    let formattedValue = '—';
    let stateClass = 'neutral';

    if (rawVal !== null && rawVal !== undefined && rawVal !== '') {
      if (kpi.kind === 'status') {
        if (typeof rawVal === 'boolean') {
          formattedValue = rawVal ? 'FAULT' : 'NO FAULT';
          stateClass = rawVal ? 'fault' : 'ok';
        } else {
          const n = Number(rawVal);
          if (Number.isFinite(n)) {
            if (n === 0) {
              formattedValue = 'NO FAULT';
              stateClass = 'ok';
            } else {
              // Check Siemens V20 ZSW1 fault bit (bit 3 = 0x0008) or non-zero fault code
              const isFault = (n & 0x0008) !== 0 || n < 0;
              formattedValue = isFault ? `FAULT (0x${(n >>> 0).toString(16).toUpperCase()})` : `OK (0x${(n >>> 0).toString(16).toUpperCase()})`;
              stateClass = isFault ? 'fault' : 'ok';
            }
          } else {
            formattedValue = String(rawVal);
          }
        }
      } else if (typeof rawVal === 'boolean') {
        formattedValue = rawVal ? 'ON' : 'OFF';
        stateClass = rawVal ? 'ok' : 'neutral';
      } else {
        const num = Number(rawVal);
        if (Number.isFinite(num)) {
          const scale = Number.isFinite(Number(kpi.scale)) && Number(kpi.scale) !== 0 ? Number(kpi.scale) : 1;
          const scaled = num * scale;
          const dec = Number.isInteger(kpi.decimals) ? kpi.decimals : 1;
          const unit = kpi.unit || tagRow?.unit || '';
          formattedValue = `${scaled.toFixed(dec)}${unit ? ` ${unit}` : ''}`;
        } else {
          formattedValue = String(rawVal);
        }
      }
    } else if (kpi.kind === 'status' && devices.some((d) => d.connected)) {
      formattedValue = 'NO FAULT';
      stateClass = 'ok';
    }

    return {
      ...kpi,
      rawValue: rawVal,
      formattedValue,
      quality,
      stateClass,
      bound: Boolean(kpi.tagKey),
    };
  });

  // Resolve high-level machine operating state badge (ONLINE/RUNNING/STOPPED/FAULT/OFFLINE)
  const anyConnected = devices.some((d) => d.connected);
  const faultKpi = kpiCards.find((k) => k.kind === 'status' && k.stateClass === 'fault');
  const freqOrSpeedKpi = kpiCards.find(
    (k) =>
      (k.kind === 'freq' || k.kind === 'speed' || k.kind === 'current') &&
      k.rawValue !== null &&
      k.rawValue !== undefined &&
      k.rawValue !== '' &&
      typeof k.rawValue !== 'boolean' &&
      Number(k.rawValue) > 0
  );
  const runTag = tags.find((t) => /run|running|motor_on|active|started/i.test(t.tag) && (t.value === true || Number(t.value) > 0));
  let machineState = { code: 'OFFLINE', label: 'OFFLINE', cls: 'offline' };
  if (anyConnected) {
    if (faultKpi) {
      machineState = { code: 'FAULT', label: 'FAULT', cls: 'crit' };
    } else if (freqOrSpeedKpi || runTag) {
      machineState = { code: 'RUNNING', label: 'RUNNING', cls: 'online' };
    } else {
      machineState = { code: 'READY', label: 'READY', cls: 'ready' };
    }
  } else if (devices.length === 0) {
    machineState = { code: 'UNASSIGNED', label: 'NO DEVICE', cls: 'offline' };
  }

  const uiAccess = resolveFaceplateUiAccess(currentUserRole, { allowOperatorCommWrite });

  return {
    nodeId,
    nodeLabel,
    permissions,
    uiAccess,
    faceplateConfig,
    kpiCards,
    machineState,
    devices,
    tags,
    boundTagCount,
    totalTagCount: tags.length,
  };
}

/**
 * Pure validator & type coercer for modal tag writes.
 *
 * @param {{ rawValue: unknown, tagRow: Record<string, any> }} params
 * @returns {{ ok: true, value: boolean | number | string } | { ok: false, error: string }}
 */
export function validateModalWriteValue({ rawValue, tagRow } = {}) {
  if (!tagRow || typeof tagRow !== 'object') {
    return { ok: false, error: 'Tag metadata is missing.' };
  }

  const access = normalizeAccess(tagRow.access, tagRow.writeEnabled);
  if (access === 'read' || tagRow.writeEnabled === false) {
    return { ok: false, error: 'Tag is read-only.' };
  }

  const guard = tagRow.writeGuard && typeof tagRow.writeGuard === 'object' ? tagRow.writeGuard : null;
  if (guard && guard.enabled === false) {
    return { ok: false, error: 'Write is disabled by guard.' };
  }

  if (rawValue === null || rawValue === undefined) {
    return { ok: false, error: 'Enter a value to write.' };
  }
  if (typeof rawValue === 'string' && rawValue.trim() === '') {
    return { ok: false, error: 'Enter a value to write.' };
  }

  const dataType = toTrimmed(tagRow.dataType ?? tagRow.type).toLowerCase();
  let parsed;

  if (BOOLEAN_TYPES.has(dataType)) {
    if (typeof rawValue === 'boolean') {
      parsed = rawValue;
    } else if (typeof rawValue === 'number') {
      if (rawValue === 1) parsed = true;
      else if (rawValue === 0) parsed = false;
      else return { ok: false, error: 'Boolean tag requires true/false, 1/0, or on/off.' };
    } else {
      const s = String(rawValue).trim().toLowerCase();
      if (s === 'true' || s === '1' || s === 'on') parsed = true;
      else if (s === 'false' || s === '0' || s === 'off') parsed = false;
      else return { ok: false, error: 'Boolean tag requires true/false, 1/0, or on/off.' };
    }
  } else if (NUMERIC_TYPE_RE.test(dataType)) {
    if (typeof rawValue === 'boolean') {
      return { ok: false, error: 'Enter a valid finite number.' };
    }
    const num = typeof rawValue === 'number' ? rawValue : Number(String(rawValue).trim());
    if (!Number.isFinite(num)) {
      return { ok: false, error: 'Enter a valid finite number.' };
    }

    const rowMin = toFiniteNumberOrNull(tagRow.writeMin);
    const guardMin = toFiniteNumberOrNull(guard?.min);
    const effectiveMin =
      rowMin !== null && guardMin !== null
        ? Math.max(rowMin, guardMin)
        : rowMin !== null
          ? rowMin
          : guardMin;

    const rowMax = toFiniteNumberOrNull(tagRow.writeMax);
    const guardMax = toFiniteNumberOrNull(guard?.max);
    const effectiveMax =
      rowMax !== null && guardMax !== null
        ? Math.min(rowMax, guardMax)
        : rowMax !== null
          ? rowMax
          : guardMax;

    if (effectiveMin !== null && effectiveMax !== null && effectiveMin > effectiveMax) {
      return {
        ok: false,
        error: `Write limits conflict (min ${effectiveMin} > max ${effectiveMax}).`,
      };
    }
    if (effectiveMin !== null && num < effectiveMin) {
      return {
        ok: false,
        error: `Value ${num} is below minimum limit (${effectiveMin}).`,
      };
    }
    if (effectiveMax !== null && num > effectiveMax) {
      return {
        ok: false,
        error: `Value ${num} exceeds maximum limit (${effectiveMax}).`,
      };
    }

    parsed = num;
  } else {
    parsed = typeof rawValue === 'string' ? rawValue : String(rawValue);
  }

  const allowedValues = Array.isArray(guard?.allowedValues)
    ? guard.allowedValues
    : Array.isArray(tagRow.allowedValues)
      ? tagRow.allowedValues
      : null;

  if (allowedValues && allowedValues.length > 0) {
    const matched = allowedValues.some((allowed) => {
      if (allowed === parsed) return true;
      if (typeof parsed === 'number' && typeof allowed === 'string' && allowed.trim() !== '') {
        return Number(allowed) === parsed;
      }
      if (typeof parsed === 'boolean' && typeof allowed === 'string') {
        const s = allowed.trim().toLowerCase();
        return (parsed && (s === 'true' || s === '1' || s === 'on')) ||
          (!parsed && (s === 'false' || s === '0' || s === 'off'));
      }
      return false;
    });
    if (!matched) {
      return {
        ok: false,
        error: `Value must be one of: ${allowedValues.join(', ')}.`,
      };
    }
  }

  return { ok: true, value: parsed };
}

/**
 * Clamp a floating modal rectangle within the viewport so its dimensions respect
 * min/max limits and its header bar always remains grabbable inside the viewport.
 *
 * @param {{ x?: number, y?: number, width?: number, height?: number }} rect
 * @param {{ width?: number, height?: number }} [viewport]
 * @param {{ minW?: number, minH?: number, maxW?: number, maxH?: number }} [limits]
 * @returns {{ x: number, y: number, width: number, height: number }}
 */
export function clampModalRect(
  { x = 8, y = 8, width = 560, height = 420 } = {},
  viewport = { width: 1280, height: 720 },
  limits = { minW: 420, minH: 300, maxW: 1100, maxH: 820 }
) {
  const vpW =
    Number.isFinite(Number(viewport?.width)) && Number(viewport.width) > 0
      ? Number(viewport.width)
      : 1280;
  const vpH =
    Number.isFinite(Number(viewport?.height)) && Number(viewport.height) > 0
      ? Number(viewport.height)
      : 720;

  const minW = Number.isFinite(Number(limits?.minW)) ? Number(limits.minW) : 420;
  const minH = Number.isFinite(Number(limits?.minH)) ? Number(limits.minH) : 300;
  const maxW = Number.isFinite(Number(limits?.maxW)) ? Number(limits.maxW) : 1100;
  const maxH = Number.isFinite(Number(limits?.maxH)) ? Number(limits.maxH) : 820;

  const upperW = Math.max(1, Math.min(maxW, vpW - 16));
  const lowerW = Math.min(minW, upperW);
  const upperH = Math.max(1, Math.min(maxH, vpH - 16));
  const lowerH = Math.min(minH, upperH);

  const rawW = Number.isFinite(Number(width)) ? Number(width) : lowerW;
  const rawH = Number.isFinite(Number(height)) ? Number(height) : lowerH;

  const clampedW = Math.round(Math.min(upperW, Math.max(lowerW, rawW)));
  const clampedH = Math.round(Math.min(upperH, Math.max(lowerH, rawH)));

  const maxX = Math.max(8, vpW - clampedW - 8);
  const maxY = Math.max(8, vpH - 48);

  const rawX = Number.isFinite(Number(x)) ? Number(x) : 8;
  const rawY = Number.isFinite(Number(y)) ? Number(y) : 8;

  const clampedX = Math.round(Math.min(maxX, Math.max(8, rawX)));
  const clampedY = Math.round(Math.min(maxY, Math.max(8, rawY)));

  return {
    x: clampedX,
    y: clampedY,
    width: clampedW,
    height: clampedH,
  };
}
