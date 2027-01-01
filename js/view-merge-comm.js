// MERGE AI SCADA SYSTEM BUILDER — P2 · Connectivity / Tags
// Full AI SCADA System Builder 3-Step Communication Workflow (1 · Communication setup | 2 · Register tags | 3 · Live monitor)
// Styled with NGX-3 design tokens, buttons, grids, chips, and tables. Real Read & Write I/O (Zero Simulator).

import { escHtml } from './utils.js';
import { state, showToast } from './store.js';
import { winccIcon } from './wincc-icons.js';
import {
  canonicalizeDriverProtocolId,
  groupDevicesForTree,
  normalizeDeviceTypeLabel,
  normalizeProtocolLabel,
} from './project-tree-grouping.js';
import {
  createCommDevicePickerState,
  renderCommDevicePickerHtml,
  mountCommDevicePicker,
} from '../modules/comm-device-picker/index.js';
import {
  RAW_TCP_SCALAR_TYPES,
  rawTcpScalarWidth,
  emptyRawTcpLayout,
  buildRawTcpMappingsForDevice,
  nextRawTcpOffset,
  layoutFromExistingMappings,
  formatRawTcpMappingAddress,
  renderRawTcpLayoutBuilderHtml,
  wireRawTcpLayoutBuilderEvents,
} from './raw-tcp-layout.js';

const BUILTIN_PROTOCOLS = [
  { key: 'modbus-tcp', label: 'TCP/IP — Modbus TCP' },
  { key: 'modbus-rtu', label: 'Serial — Modbus RTU (RS-485)' },
  { key: 'siemens-s7', label: 'TCP/IP — Siemens S7 (ISO-on-TCP)' },
  { key: 'mqtt', label: 'MQTT / MQTTS' },
  { key: 'tcp-json', label: 'TCP/IP — NGX JSON Lines' },
];

const ENDPOINT_SCHEMA_KEYS = new Set(['host', 'port', 'serialPath', 'baudRate', 'parity', 'dataBits', 'stopBits']);

const commUi = {
  tab: 'devices', // devices | tags | monitor
  loaded: false,
  loading: false,
  scope: 'global',
  config: { version: 1, devices: [], mappings: [] },
  drivers: [], // from GET /api/communication/drivers
  catalogEntries: [], // all SQLite Device Knowledge Catalogue entries
  catalogTypes: [], // from GET /api/v1/catalog/overview
  catalogBrands: [], // from GET /api/v1/catalog/overview
  catalogProfiles: [], // entries with profileId
  selectedDeviceId: null,
  deviceDraft: null,
  editingMappingId: null,
  mappingDraft: null,
  selectedCatalogProfileId: '',
  sessionId: null,
  lease: `merge_ui_${Date.now().toString(36)}`,
  snapshot: null,
  diagResult: null,
  busy: false,
  pollTimer: null,
  pollInFlight: false,
  sseSource: null,
  sseSessionId: null,
  sseConnected: false,
  snapshotSeq: 0,
  writingKeys: new Set(),
  lastWriteBanner: null,
  lastPane: null,
  lastCtx: null,
  mqttTopic: '',
  mqttMessage: '',
  mqttPublishDeviceId: '',
  mqttDrafts: {},
  pollErrors: 0,
  opcUaBrowsedNodes: [],
  opcUaDiscover: {
    loading: false,
    endpointKey: '',
    error: '',
    warnings: [],
    devices: [],
    search: '',
    replaceEmptyGateway: true,
  },
  ethercatInterfaces: [],
  ethercatSlaves: [],
  monitorQ: '',
  monitorDeviceId: 'all',
  monitorGroup: 'all',
  monitorPage: 1,
  monitorPageSize: 50,
  rawLayoutDraft: null,
  rawLayoutDeviceId: null,
  rawArrayMode: false,
  rawArraySize: 4,
  // AI Project Mode state (synced with window.__mergeActiveAiProject)
  activeAiProject: null,
  tagSummary: { tagLimit: null, totalTags: 0, otherDevicesTags: 0, currentDeviceTags: 0 },
  tagLimitInput: '',
  profilePointsLoading: false,
  profilePointsProfileId: null,
  profilePointsDeviceId: null,
  profilePoints: [],
  profilePointsSearch: '',
  profilePointsError: '',
  selectedPointMap: {}, // { [pointId]: { selected: boolean, tagName: string } }
  lastReloadedFocusId: null,
  entitlement: { enforced: false, entitledTags: new Set(), loaded: false },
  unlockReloadSeq: 0,
  _pickerModel: null,
};

let entitlementUnlockListenerWired = false;
let commDevicePickerHandle = null;

function teardownCommDevicePicker() {
  if (commDevicePickerHandle) {
    try { commDevicePickerHandle.destroy(); } catch {}
    commDevicePickerHandle = null;
  }
}

function isStandaloneMode(ctx) {
  return Boolean(ctx?.mode === 'standalone' || commUi.lastCtx?.mode === 'standalone');
}

function isStandaloneEnforced(ctx) {
  if (!isStandaloneMode(ctx)) return false;
  if (commUi.entitlement?.loaded) return Boolean(commUi.entitlement.enforced);
  return Boolean((ctx || commUi.lastCtx)?.entitlementEnforced);
}

function canUnlockTagsInStandalone(ctx) {
  const activeCtx = ctx || commUi.lastCtx || {};
  return Boolean(activeCtx.canUnlockTags);
}

function openUnlockModalSafe(ctx, opts = {}) {
  const activeCtx = ctx || commUi.lastCtx || {};
  if (typeof activeCtx.openUnlockModal === 'function') {
    activeCtx.openUnlockModal(opts);
  } else {
    showToast('Unlock console is unavailable in this session.');
  }
}

function getStandaloneLicensedTagCount() {
  if (isStandaloneEnforced()) {
    return commUi.entitlement?.entitledTags instanceof Set ? commUi.entitlement.entitledTags.size : 0;
  }
  return (commUi.config.mappings || []).filter(m => m && m.enabled !== false).length;
}

function isProfilePointLocked(pt, tagNameVal) {
  if (!isStandaloneEnforced()) return false;
  const cleanTag = String(tagNameVal || pt?.tagName || pt?.defaultTagName || '').trim();
  if (cleanTag && commUi.entitlement?.entitledTags?.has(cleanTag)) return false;
  if (pt?.entitled === true && pt?.locked !== true) return false;
  return true;
}

async function refreshEntitlementStatus(projectId, ctx) {
  if (!isStandaloneMode(ctx) || !projectId) {
    return commUi.entitlement;
  }
  try {
    const res = await apiJson('GET', `/api/modules/entitlements/status?projectId=${encodeURIComponent(projectId)}`);
    let tagList = [];
    if (Array.isArray(res?.entitledTags)) {
      tagList = res.entitledTags;
    } else if (res?.features && typeof res.features === 'object') {
      for (const feat of Object.values(res.features)) {
        if (Array.isArray(feat?.enabled)) {
          tagList.push(...feat.enabled);
        }
      }
    }
    commUi.entitlement = {
      enforced: Boolean(res?.enforced),
      entitledTags: new Set(tagList),
      loaded: true,
    };
  } catch {
    const fallbackEnforced = commUi.entitlement?.loaded
      ? Boolean(commUi.entitlement.enforced)
      : Boolean((ctx || commUi.lastCtx)?.entitlementEnforced);
    commUi.entitlement = {
      enforced: fallbackEnforced,
      entitledTags: commUi.entitlement?.entitledTags instanceof Set ? commUi.entitlement.entitledTags : new Set(),
      loaded: Boolean(commUi.entitlement?.loaded),
    };
  }
  return commUi.entitlement;
}

function ensureEntitlementUnlockListener() {
  if (entitlementUnlockListenerWired || typeof window === 'undefined') return;
  entitlementUnlockListenerWired = true;
  window.addEventListener('ngx-entitlement-unlocked', async () => {
    if (!isStandaloneMode(commUi.lastCtx)) return;
    commUi.unlockReloadSeq = (commUi.unlockReloadSeq || 0) + 1;
    const seq = commUi.unlockReloadSeq;
    const pane = commUi.lastPane;
    const ctx = commUi.lastCtx;
    const projId = commUi.activeAiProject?.id || ctx?.projectId || ctx?.getProjectId?.() || '';
    const savedSearch = commUi.profilePointsSearch || '';
    const savedDeviceId = commUi.selectedDeviceId || commUi.deviceDraft?.id || null;
    try {
      const [setData] = await Promise.all([
        apiJson('GET', `/api/communication/settings?scope=${encodeURIComponent(commUi.scope)}`),
        refreshEntitlementStatus(projId, ctx),
      ]);
      if (seq !== commUi.unlockReloadSeq) return;
      commUi.config = setData.config || { version: 1, devices: [], mappings: [] };
      if (isAiProjectMode()) {
        syncTagSummaryFromServer(setData.tagSummary || null);
      }
      if (savedDeviceId) {
        const updatedDev = commUi.config.devices.find(d => String(d.id) === String(savedDeviceId));
        if (updatedDev) {
          commUi.selectedDeviceId = updatedDev.id;
          if (commUi.deviceDraft && String(commUi.deviceDraft.id) === String(updatedDev.id)) {
            if (updatedDev.profileId !== undefined) commUi.deviceDraft.profileId = updatedDev.profileId;
            if (updatedDev.modelId !== undefined) commUi.deviceDraft.modelId = updatedDev.modelId;
            if (updatedDev.deviceType !== undefined) commUi.deviceDraft.deviceType = updatedDev.deviceType;
            if (updatedDev.brand !== undefined) commUi.deviceDraft.brand = updatedDev.brand;
            if (updatedDev.model !== undefined) commUi.deviceDraft.model = updatedDev.model;
            if (updatedDev.catalogTypeId !== undefined) commUi.deviceDraft.catalogTypeId = updatedDev.catalogTypeId;
            hydrateDraftCatalogMeta(commUi.deviceDraft);
          } else {
            commUi.deviceDraft = hydrateDraftCatalogMeta(structuredClone(updatedDev));
            if (commUi.deviceDraft.pollMs === undefined) commUi.deviceDraft.pollMs = 1000;
            if (commUi.deviceDraft.timeoutMs === undefined) commUi.deviceDraft.timeoutMs = 3000;
            if (commUi.deviceDraft.staleMs === undefined) commUi.deviceDraft.staleMs = 10000;
            if (!commUi.deviceDraft.driverConfig || typeof commUi.deviceDraft.driverConfig !== 'object') {
              commUi.deviceDraft.driverConfig = {};
            }
          }
        }
      }
      if (commUi.deviceDraft?.profileId) {
        await ensureProfilePointsLoaded(commUi.deviceDraft.profileId, commUi.deviceDraft.id, true, true, true);
        if (seq !== commUi.unlockReloadSeq) return;
        commUi.profilePointsSearch = savedSearch;
      }
      if (commUi.sessionId) {
        try {
          const snap = await apiJson(
            'GET',
            `/api/communication/status?id=${encodeURIComponent(commUi.sessionId)}&lease=${encodeURIComponent(commUi.lease)}`,
          );
          if (seq !== commUi.unlockReloadSeq) return;
          commUi.snapshotSeq = (commUi.snapshotSeq || 0) + 1;
          commUi.snapshot = snap;
          syncShellOnlineIndicator(snap);
          if (snap.live) startMonitorPolling();
          else stopMonitorPolling();
        } catch (statusErr) {
          if (seq !== commUi.unlockReloadSeq) return;
          const errMsg = String(statusErr?.message || '').toLowerCase();
          if (errMsg.includes('expired') || errMsg.includes('not found') || errMsg.includes('404')) {
            commUi.sessionId = null;
            await ensureLiveSession().catch(() => {});
            if (seq !== commUi.unlockReloadSeq) return;
          }
        }
      } else {
        await ensureLiveSession().catch(() => {});
        if (seq !== commUi.unlockReloadSeq) return;
      }
    } catch {
      // Keep current state if transient reload error occurs
    } finally {
      if (seq === commUi.unlockReloadSeq && pane?.isConnected && state.activeView === 'collectors') {
        renderCollectors(pane, ctx);
      }
    }
  });
}

function syncRawLayoutDraft(device, force = false) {
  if (!device || device.protocol !== 'raw-tcp') {
    commUi.rawLayoutDraft = null;
    commUi.rawLayoutDeviceId = null;
    return null;
  }
  if (!force && commUi.rawLayoutDraft && commUi.rawLayoutDeviceId === device.id) {
    return commUi.rawLayoutDraft;
  }
  const devRows = commUi.config.mappings.filter(m => m.deviceId === device.id);
  commUi.rawLayoutDraft = devRows.length
    ? layoutFromExistingMappings(device, devRows)
    : emptyRawTcpLayout();
  commUi.rawLayoutDeviceId = device.id;
  return commUi.rawLayoutDraft;
}

function currentScope() {
  if (window.__mergeActiveAiProject?.id) {
    return `ai-proj:${window.__mergeActiveAiProject.id}`;
  }
  // Direct SQLite database scope (independent of dummy projects like gazipur-01)
  return 'global';
}

function isAiProjectMode() {
  return Boolean(commUi.activeAiProject?.id);
}

function getSingleDeviceFocusId() {
  const raw = window.__mergeSingleDeviceFocus;
  return raw ? String(raw).trim() : '';
}

function isSingleDeviceFocusMode() {
  return Boolean(getSingleDeviceFocusId());
}

function pickCommDeviceIcon(dev) {
  const hay = [dev?.deviceType, dev?.name, dev?.model, dev?.protocol]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  if (/vfd|inverter|drive|motor|pump|chiller|fan|ahu|compressor|hvac/.test(hay)) return 'device-vfd';
  if (/meter|energy|power|analyzer|breaker|pm\d|kwh|switchgear|transformer/.test(hay)) return 'device-meter';
  if (/sensor|transmitter|temp|pressure|flow|level|humidity|rtd|thermo|ph\b/.test(hay)) return 'device-sensor';
  if (/plc|s7|siemens|mitsubishi|allen|rockwell|omron|delta|schneider|rtu|controller|ethercat|slmp/.test(hay)) return 'device-plc';
  return 'devices';
}

function syncShellOnlineIndicator(snap = commUi.snapshot) {
  const devices = Array.isArray(snap?.devices) ? snap.devices : [];
  const isConnected = devices.some(d => d && d.state === 'connected') || Boolean(snap?.connected);
  document.getElementById('appShell')?.classList.toggle('is-online', Boolean(isConnected));
}

function notifyShellDevicesChanged(logMsg = '', statusMsg = '') {
  try {
    const hasSubScadas = (window.__winccShell?.getHierarchyState?.()?.subScadas?.length || 0) > 0;
    if (typeof window.__winccShell?.refreshDevices === 'function') {
      void window.__winccShell.refreshDevices(null, hasSubScadas ? { skipHierarchyRefresh: true } : undefined);
    } else {
      window.dispatchEvent(new CustomEvent('merge:devices-updated'));
    }
    if (hasSubScadas) {
      void window.__winccShell?.refreshHierarchy?.();
    }
  } catch {}
  if (logMsg) {
    try {
      const logFn = window.__winccShell?.logInfo || window.__winccShell?.winccLogInfo;
      logFn?.('ok', logMsg);
    } catch {}
  }
  if (statusMsg) {
    try {
      window.__winccShell?.setStatusText?.(statusMsg, 'ok');
    } catch {}
  }
}

function clearProfilePointsState() {
  commUi.profilePointsLoading = false;
  commUi.profilePointsProfileId = null;
  commUi.profilePointsDeviceId = null;
  commUi.profilePoints = [];
  commUi.profilePointsSearch = '';
  commUi.profilePointsError = '';
  commUi.selectedPointMap = {};
}

function getOtherDevicesTagCount(deviceId) {
  return (commUi.config.mappings || []).filter(m => m.deviceId !== deviceId).length;
}

function getSelectedProfilePointsCount() {
  let count = 0;
  for (const entry of Object.values(commUi.selectedPointMap || {})) {
    if (entry && entry.selected) count++;
  }
  return count;
}

function hasLoadedProfilePointsFor(dev) {
  if (!isAiProjectMode() || !dev?.profileId) return false;
  return (
    !commUi.profilePointsLoading &&
    commUi.profilePointsProfileId === String(dev.profileId) &&
    commUi.profilePointsDeviceId === String(dev.id || '')
  );
}

function getProjectedTagUsage(dev) {
  const tagLimit = commUi.tagSummary?.tagLimit ?? commUi.activeAiProject?.tagLimit ?? null;
  const savedTotal = (commUi.config.mappings || []).length;
  if (!dev) {
    return { tagLimit, otherDevicesTags: savedTotal, currentDeviceTags: 0, projectedTotal: savedTotal };
  }
  const otherDevicesTags = getOtherDevicesTagCount(dev.id);
  if (hasLoadedProfilePointsFor(dev)) {
    const currentDeviceTags = getSelectedProfilePointsCount();
    return {
      tagLimit,
      otherDevicesTags,
      currentDeviceTags,
      projectedTotal: otherDevicesTags + currentDeviceTags,
    };
  }
  const currentDeviceTags = (commUi.config.mappings || []).filter(m => m.deviceId === dev.id).length;
  return {
    tagLimit,
    otherDevicesTags,
    currentDeviceTags,
    projectedTotal: savedTotal,
  };
}

function syncTagSummaryFromServer(serverSummary) {
  const totalTags = (commUi.config.mappings || []).length;
  const rawLimit = serverSummary && serverSummary.tagLimit !== undefined
    ? serverSummary.tagLimit
    : (commUi.activeAiProject?.tagLimit ?? commUi.tagSummary?.tagLimit ?? null);
  const tagLimit = rawLimit !== null && rawLimit !== undefined && rawLimit !== '' ? Number(rawLimit) : null;
  commUi.tagSummary = {
    tagLimit: Number.isFinite(tagLimit) ? tagLimit : null,
    totalTags: Number.isFinite(Number(serverSummary?.totalTags)) ? Number(serverSummary.totalTags) : totalTags,
    otherDevicesTags: Number(serverSummary?.otherDevicesTags ?? 0),
    currentDeviceTags: Number(serverSummary?.currentDeviceTags ?? 0),
  };
  if (commUi.activeAiProject) {
    commUi.activeAiProject.tagLimit = commUi.tagSummary.tagLimit;
  }
  commUi.tagLimitInput = commUi.tagSummary.tagLimit !== null ? String(commUi.tagSummary.tagLimit) : '';
}

const CATALOG_PROTO_TO_DRIVER = {
  MODBUS_TCP: 'modbus-tcp',
  MODBUS_RTU: 'modbus-rtu',
  MODBUS_ASCII: 'modbus-ascii',
  SIEMENS_S7: 'siemens-s7',
  OPC_UA: 'opc-ua-native',
  BACNET_MSTP: 'bacnet-mstp',
  DNP3_TCP: 'dnp3-tcp',
  DNP3_SERIAL: 'dnp3-serial',
  ETHERNET_IP: 'ethernet-ip',
  SLMP_TCP: 'slmp-tcp',
  ETHERCAT: 'ethercat',
  RAW_TCP: 'raw-tcp',
  MQTT: 'mqtt',
  TCP_JSON: 'tcp-json',
};

function catalogEntryToDriverChoice(entry) {
  if (!entry) return 'modbus-tcp';
  const mappedId = CATALOG_PROTO_TO_DRIVER[String(entry.protocolCode || '').toUpperCase()] || entry.adapterId || '';
  if (BUILTIN_PROTOCOLS.some(b => b.key === mappedId)) return mappedId;
  if (mappedId) {
    const def = commUi.drivers.find(d => d.manifest.protocolId === mappedId && (!entry.adapterVersion || d.manifest.version === entry.adapterVersion))
      || commUi.drivers.find(d => d.manifest.protocolId === mappedId);
    if (def) return `${def.manifest.protocolId}@${def.manifest.version}`;
  }
  const codeNorm = String(entry.protocolCode || '').toLowerCase().replace(/_/g, '-');
  const byCode = commUi.drivers.find(d => d.manifest.protocolId === codeNorm);
  if (byCode) return `${byCode.manifest.protocolId}@${byCode.manifest.version}`;
  return 'modbus-tcp';
}

function normalizeCommProtocol(rawProto) {
  if (!rawProto) return '';
  const canonical = canonicalizeDriverProtocolId(rawProto);
  return canonical || String(rawProto).trim();
}

function ensureProtocolConnectionDefaults(dev) {
  if (!dev || typeof dev !== 'object') return dev;
  if (dev.protocol) {
    dev.protocol = normalizeCommProtocol(dev.protocol);
  }
  const p = dev.protocol;
  if (!p) return dev;
  if (!dev.driverConfig || typeof dev.driverConfig !== 'object') dev.driverConfig = {};
  if (p === 'modbus-tcp') {
    if (dev.host === undefined || dev.host === null || dev.host === '') dev.host = '192.168.1.20';
    if (dev.port === undefined || dev.port === null || dev.port === '') dev.port = 502;
    if (dev.unitId === undefined || dev.unitId === null || dev.unitId === '') dev.unitId = 1;
  } else if (p === 'modbus-rtu') {
    if (!dev.serialPath) dev.serialPath = 'COM3';
    if (!dev.baudRate) dev.baudRate = 9600;
    if (!dev.parity) dev.parity = 'none';
    if (!dev.dataBits) dev.dataBits = 8;
    if (!dev.stopBits) dev.stopBits = 1;
    if (dev.unitId === undefined || dev.unitId === null || dev.unitId === '') dev.unitId = 1;
  } else if (p === 'modbus-ascii') {
    if (!dev.serialPath) dev.serialPath = 'COM3';
    if (!dev.baudRate) dev.baudRate = 9600;
    if (!dev.parity) dev.parity = 'even';
    if (!dev.dataBits) dev.dataBits = 7;
    if (!dev.stopBits) dev.stopBits = 1;
    if (dev.unitId === undefined || dev.unitId === null || dev.unitId === '') dev.unitId = 1;
  } else if (p === 'siemens-s7') {
    if (!dev.host) dev.host = '192.168.0.9';
    if (!dev.port) dev.port = 102;
    if (dev.rack === undefined || dev.rack === null || dev.rack === '') dev.rack = 0;
    if (dev.slot === undefined || dev.slot === null || dev.slot === '') dev.slot = 1;
  } else if (p === 'mqtt') {
    if (!dev.host) dev.host = '127.0.0.1';
    if (!dev.port) dev.port = 1883;
    if (!dev.topic) dev.topic = 'plant/#';
    if (dev.qos === undefined || dev.qos === null || dev.qos === '') dev.qos = 1;
  } else if (p === 'tcp-json') {
    if (!dev.host) dev.host = '127.0.0.1';
    if (!dev.port) dev.port = 9000;
  }
  return dev;
}

function catalogEntryMatchesDriverProtocol(entry, driverProtocol) {
  if (!entry || !driverProtocol) return false;
  const normTarget = normalizeCommProtocol(driverProtocol);
  const choice = catalogEntryToDriverChoice(entry);
  const { protocol } = parseDriverChoice(choice);
  const normEntry = normalizeCommProtocol(protocol);
  if (normEntry === normTarget) return true;
  if (isOpcUa(normEntry) && isOpcUa(normTarget)) return true;
  return false;
}

function getCatalogTypesList() {
  const map = new Map();
  for (const e of commUi.catalogEntries) {
    if (e.typeId && !map.has(String(e.typeId))) {
      map.set(String(e.typeId), { id: String(e.typeId), name: e.typeName });
    }
  }
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function getCatalogBrandsForType(typeId) {
  const map = new Map();
  for (const e of commUi.catalogEntries) {
    if (typeId && String(e.typeId) !== String(typeId)) continue;
    if (e.brandId && !map.has(String(e.brandId))) {
      map.set(String(e.brandId), { id: String(e.brandId), name: e.brandName });
    }
  }
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function getCatalogModelsFor(typeId, brandId) {
  const map = new Map();
  for (const e of commUi.catalogEntries) {
    if (typeId && String(e.typeId) !== String(typeId)) continue;
    if (brandId && String(e.brandId) !== String(brandId)) continue;
    const key = String(e.modelId);
    if (!map.has(key)) {
      map.set(key, {
        id: key,
        modelName: e.modelName,
        brandName: e.brandName,
        typeName: e.typeName,
        typeId: String(e.typeId),
        brandId: String(e.brandId),
        protocols: new Set(),
        maxPoints: 0,
      });
    }
    const item = map.get(key);
    if (e.protocolName) item.protocols.add(e.protocolName);
    if (Number(e.pointCount || 0) > item.maxPoints) item.maxPoints = Number(e.pointCount || 0);
  }
  return [...map.values()].sort((a, b) => a.modelName.localeCompare(b.modelName));
}

function getProfilesForModel(modelId) {
  if (!modelId) return [];
  return commUi.catalogEntries
    .filter(e => String(e.modelId) === String(modelId) && e.profileId)
    .sort((a, b) => Number(b.pointCount || 0) - Number(a.pointCount || 0) || Number(b.version || 0) - Number(a.version || 0));
}

function findBestCatalogProfileFor(modelId, driverProtocol) {
  const list = getProfilesForModel(modelId);
  if (!list.length) return null;
  if (driverProtocol) {
    const exact = list.find(e => catalogEntryMatchesDriverProtocol(e, driverProtocol));
    if (exact) return exact;
  }
  return null;
}

function hydrateDraftCatalogMeta(dev) {
  if (!dev) return dev;
  if (dev.profileId) {
    const entry = commUi.catalogEntries.find(e => String(e.profileId) === String(dev.profileId));
    if (entry) {
      dev._catTypeId = String(entry.typeId);
      dev._catBrandId = String(entry.brandId);
      dev.modelId = String(entry.modelId);
      return dev;
    }
  }
  if (dev.modelId) {
    const entry = commUi.catalogEntries.find(e => String(e.modelId) === String(dev.modelId));
    if (entry) {
      dev._catTypeId = String(entry.typeId);
      dev._catBrandId = String(entry.brandId);
      return dev;
    }
  }
  if (!dev._catTypeId) {
    const typesList = getCatalogTypesList();
    if (dev.catalogTypeId && typesList.some(t => t.id === String(dev.catalogTypeId))) {
      dev._catTypeId = String(dev.catalogTypeId);
    } else if (dev.deviceType) {
      const needle = String(dev.deviceType).trim().toLowerCase();
      const exactType = typesList.find(t => t.name.toLowerCase() === needle)
        || typesList.find(t => t.name.toLowerCase().includes(needle) || needle.includes(t.name.toLowerCase()));
      if (exactType) dev._catTypeId = exactType.id;
    }
  }
  if (!dev._catBrandId && dev.brand) {
    const brandsList = getCatalogBrandsForType(dev._catTypeId || '');
    const needle = String(dev.brand).trim().toLowerCase();
    const exactBrand = brandsList.find(b => b.name.toLowerCase() === needle)
      || brandsList.find(b => b.name.toLowerCase().includes(needle) || needle.includes(b.name.toLowerCase()));
    if (exactBrand) dev._catBrandId = exactBrand.id;
  }
  return dev;
}

function selectDeviceById(devId) {
  if (!devId) return false;
  const targetStr = String(devId);
  let found = commUi.config.devices.find(d => String(d.id) === targetStr);
  if (!found) {
    const shellDevs = window.__winccShell?.getState?.()?.devices || [];
    const shellDev = shellDevs.find(d => String(d.id) === targetStr || String(d.configRecordId) === targetStr);
    if (shellDev?.name) {
      const needle = shellDev.name.trim().toLowerCase();
      found = commUi.config.devices.find(d => String(d.name || '').trim().toLowerCase() === needle);
    }
  }
  if (!found) return false;
  commUi.selectedDeviceId = found.id;
  const draft = ensureProtocolConnectionDefaults(hydrateDraftCatalogMeta(structuredClone(found)));
  if (draft.pollMs === undefined) draft.pollMs = 1000;
  if (draft.timeoutMs === undefined) draft.timeoutMs = 3000;
  if (draft.staleMs === undefined) draft.staleMs = 10000;
  if (!draft.driverConfig || typeof draft.driverConfig !== 'object') draft.driverConfig = {};
  commUi.deviceDraft = draft;
  commUi.diagResult = null;

  if (isAiProjectMode()) {
    if (draft.profileId) {
      ensureProfilePointsLoaded(draft.profileId, draft.id);
    } else {
      clearProfilePointsState();
    }
  }
  return true;
}

function sanitizeTagSegment(value, fallback = 'Device') {
  const clean = String(value || fallback)
    .replace(/[^A-Za-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return clean || fallback;
}

function extractDraftHostForTag(dev) {
  if (!dev) return '';
  const direct = String(dev.host || '').trim();
  if (direct) return direct;
  const ep = String(dev.endpointInput || '').trim();
  if (ep) {
    try {
      const normalized = /^[a-z][a-z0-9+.-]*:\/\//i.test(ep) ? ep : `opc.tcp://${ep}`;
      const u = new URL(normalized);
      if (u.hostname) return u.hostname;
    } catch {}
  }
  return '';
}

function resolveUniqueFrontendTagPrefix(dev, pointCodes, usedOtherTags) {
  const modelEntry = dev?.modelId
    ? commUi.catalogEntries.find(e => String(e.modelId) === String(dev.modelId))
    : null;
  const rawName = String(dev?.name || '').trim();
  const modelName = modelEntry?.modelName || dev?.model || 'Device';
  const nameClean = rawName ? sanitizeTagSegment(rawName, '').slice(0, 80) : '';
  const modelClean = sanitizeTagSegment(modelName, 'Device').slice(0, 80);
  const basePrefix = nameClean || modelClean;

  const hostStr = extractDraftHostForTag(dev);
  const hostClean = hostStr ? sanitizeTagSegment(hostStr, '').slice(0, 40) : '';
  const unitStr = dev?.unitId !== undefined && dev?.unitId !== null ? String(dev.unitId).trim() : '';
  const unitClean = unitStr ? sanitizeTagSegment(unitStr, '').slice(0, 16) : '';

  const collides = (prefix) => {
    if (!usedOtherTags || usedOtherTags.size === 0) return false;
    return pointCodes.some(code => usedOtherTags.has(`${prefix}.${code}`.slice(0, 140)));
  };

  if (!collides(basePrefix)) return basePrefix;

  const candidates = [];
  if (hostClean && unitClean) {
    candidates.push(`${basePrefix}_${hostClean}`);
    candidates.push(`${basePrefix}_S${unitClean}`);
    candidates.push(`${basePrefix}_${hostClean}_S${unitClean}`);
  } else if (hostClean) {
    candidates.push(`${basePrefix}_${hostClean}`);
  } else if (unitClean) {
    candidates.push(`${basePrefix}_S${unitClean}`);
  }

  for (const rawCand of candidates) {
    const cand = rawCand.slice(0, 96);
    if (!collides(cand)) return cand;
  }

  let n = 2;
  while (n < 10000) {
    const cand = `${basePrefix.slice(0, 90)}_${n}`;
    if (!collides(cand)) return cand;
    n += 1;
  }
  return basePrefix;
}

function refreshUneditedProfileTagNames(pane) {
  if (!isAiProjectMode()) return;
  const dev = commUi.deviceDraft;
  const pts = Array.isArray(commUi.profilePoints) ? commUi.profilePoints : [];
  if (!dev || !pts.length) return;

  const devId = String(dev.id || '');
  const usedOtherTags = new Set(
    (commUi.config.mappings || [])
      .filter(m => String(m.deviceId || '') !== devId)
      .map(m => m.tag),
  );
  const pointCodes = pts.map(pt =>
    sanitizeTagSegment(pt.pointCode || `PT_${pt.pointId}`, `PT_${pt.pointId}`),
  );
  const prefix = resolveUniqueFrontendTagPrefix(dev, pointCodes, usedOtherTags);
  const reserved = new Set(usedOtherTags);

  for (let i = 0; i < pts.length; i += 1) {
    const pt = pts[i];
    const key = String(pt.pointId);
    const baseTag = `${prefix}.${pointCodes[i]}`.slice(0, 140);
    let nextDefault = baseTag;
    let suffix = 2;
    while (reserved.has(nextDefault)) {
      nextDefault = `${baseTag.slice(0, 132)}_${suffix++}`.slice(0, 140);
    }

    pt.defaultTagName = nextDefault;
    const entry = commUi.selectedPointMap[key];
    if (pt.alreadySaved) {
      reserved.add(entry?.tagName || pt.tagName || nextDefault);
      continue;
    }
    if (entry?.userEdited) {
      reserved.add(entry.tagName || nextDefault);
      continue;
    }

    pt.tagName = nextDefault;
    reserved.add(nextDefault);
    if (entry) {
      entry.tagName = nextDefault;
    }
    if (pane) {
      const escKey = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(key) : key.replace(/["\\]/g, '\\$&');
      const inp = pane.querySelector(`[data-pt-tagname="${escKey}"]`);
      if (inp && inp.value !== nextDefault) {
        inp.value = nextDefault;
      }
    }
  }
}

async function ensureProfilePointsLoaded(profileId, deviceId, force = false, skipRender = false, preserveSearch = false) {
  if (!isAiProjectMode() || !profileId) {
    clearProfilePointsState();
    return;
  }
  const pidStr = String(profileId);
  const devStr = String(deviceId || '');
  if (
    !force &&
    commUi.profilePointsProfileId === pidStr &&
    commUi.profilePointsDeviceId === devStr &&
    (commUi.profilePointsLoading || commUi.profilePoints.length > 0 || commUi.profilePointsError)
  ) {
    return;
  }

  commUi.profilePointsLoading = true;
  commUi.profilePointsProfileId = pidStr;
  commUi.profilePointsDeviceId = devStr;
  commUi.profilePoints = [];
  if (!preserveSearch) commUi.profilePointsSearch = '';
  commUi.profilePointsError = '';
  commUi.selectedPointMap = {};

  const projId = commUi.activeAiProject.id;
  try {
    const qs = new URLSearchParams({ profileId: pidStr });
    if (devStr) qs.set('deviceId', devStr);
    const activeDraft = commUi.deviceDraft && (!devStr || String(commUi.deviceDraft.id || '') === devStr)
      ? commUi.deviceDraft
      : null;
    if (activeDraft) {
      const draftName = String(activeDraft.name || '').trim();
      const draftHost = extractDraftHostForTag(activeDraft);
      const draftUnitId = activeDraft.unitId !== undefined && activeDraft.unitId !== null
        ? String(activeDraft.unitId).trim()
        : '';
      if (draftName) qs.set('deviceName', draftName);
      if (draftHost) qs.set('host', draftHost);
      if (draftUnitId) qs.set('unitId', draftUnitId);
    }
    const res = await apiJson('GET', `/api/projects/${encodeURIComponent(projId)}/profile-points?${qs.toString()}`);
    if (commUi.profilePointsProfileId !== pidStr || commUi.profilePointsDeviceId !== devStr) {
      return; // Stale response after user switched model/device
    }
    const pts = Array.isArray(res.points) ? res.points : [];
    commUi.profilePoints = pts;
    if (res.tagSummary) syncTagSummaryFromServer(res.tagSummary);
    const enforcedStandalone = isStandaloneEnforced();
    const nextMap = {};
    for (const pt of pts) {
      const key = String(pt.pointId);
      const tagName = pt.tagName || pt.defaultTagName || '';
      if (enforcedStandalone) {
        if (!isProfilePointLocked(pt, tagName)) {
          nextMap[key] = { selected: true, tagName };
        }
      } else if (pt.alreadySaved) {
        nextMap[key] = { selected: true, tagName };
      }
    }
    commUi.selectedPointMap = nextMap;
    // Re-sync in case user typed Device Name / IP / Slave ID while points were loading
    if (!enforcedStandalone) {
      refreshUneditedProfileTagNames(null);
    }
  } catch (err) {
    if (commUi.profilePointsProfileId === pidStr && commUi.profilePointsDeviceId === devStr) {
      commUi.profilePointsError = err?.message || 'Failed to load catalog register points.';
    }
  } finally {
    if (commUi.profilePointsProfileId === pidStr && commUi.profilePointsDeviceId === devStr) {
      commUi.profilePointsLoading = false;
      if (!skipRender && commUi.lastPane?.isConnected && state.activeView === 'collectors') {
        renderCollectors(commUi.lastPane, commUi.lastCtx);
      }
    }
  }
}

function defaultNameForDraft(dev) {
  let base = `PLC ${commUi.config.devices.length + 1}`;
  if (dev?.modelId) {
    const entry = commUi.catalogEntries.find(e => String(e.modelId) === String(dev.modelId));
    if (entry) base = `${entry.brandName} ${entry.modelName}`.slice(0, 78);
  }
  const otherNames = new Set(
    (commUi.config.devices || [])
      .filter(d => String(d.id || '') !== String(dev?.id || ''))
      .map(d => String(d.name || '').trim().toLowerCase())
      .filter(Boolean),
  );
  if (!otherNames.has(base.toLowerCase())) return base;

  const host = extractDraftHostForTag(dev);
  const unitStr = dev?.unitId !== undefined && dev?.unitId !== null ? String(dev.unitId).trim() : '';
  const candidates = [];
  if (host && unitStr) {
    candidates.push(`${base} (${host})`);
    candidates.push(`${base} (Slave ${unitStr})`);
    candidates.push(`${base} (${host} S${unitStr})`);
  } else if (host) {
    candidates.push(`${base} (${host})`);
  } else if (unitStr) {
    candidates.push(`${base} (Slave ${unitStr})`);
  }
  for (const raw of candidates) {
    const cand = raw.slice(0, 78);
    if (!otherNames.has(cand.toLowerCase())) return cand;
  }
  let n = 2;
  while (n < 1000) {
    const cand = `${base.slice(0, 72)} #${n}`;
    if (!otherNames.has(cand.toLowerCase())) return cand;
    n += 1;
  }
  return base;
}

function getDriverDef(protocol, version) {
  return commUi.drivers.find(d => d.manifest.protocolId === protocol && (!version || d.manifest.version === version)) || null;
}

function parseDriverChoice(choice) {
  if (!choice) return { protocol: 'modbus-tcp', protocolVersion: undefined };
  if (choice.includes('@')) {
    const [protocol, protocolVersion] = choice.split('@');
    return { protocol, protocolVersion };
  }
  return { protocol: choice, protocolVersion: undefined };
}

function toDriverChoice(device) {
  if (!device) return 'modbus-tcp';
  if (!device.protocol) return '';
  const normProto = normalizeCommProtocol(device.protocol);
  if (!normProto) return '';
  if (BUILTIN_PROTOCOLS.some(b => b.key === normProto)) return normProto;
  const def = getDriverDef(normProto, device.protocolVersion);
  return def ? `${def.manifest.protocolId}@${def.manifest.version}` : normProto;
}

function isOpcUa(proto) {
  return proto === 'opc-ua' || proto === 'opc-ua-native';
}

function isModbus(proto) {
  return proto === 'modbus-tcp' || proto === 'modbus-rtu' || proto === 'modbus-ascii';
}

function defaultDeviceDraft(choice = 'modbus-tcp') {
  const { protocol, protocolVersion } = parseDriverChoice(choice);
  const def = getDriverDef(protocol, protocolVersion);
  const base = {
    id: `dev_${Date.now().toString(36)}`,
    name: '',
    protocol,
    protocolVersion: def ? def.manifest.version : undefined,
    pollMs: 1000,
    timeoutMs: 3000,
    staleMs: 10000,
    driverConfig: {},
    _catTypeId: '',
    _catBrandId: '',
    modelId: '',
    profileId: '',
  };

  if (protocol === 'modbus-tcp') {
    Object.assign(base, { host: '192.168.1.20', port: 502, unitId: 1 });
  } else if (protocol === 'modbus-rtu') {
    Object.assign(base, { serialPath: 'COM3', baudRate: 9600, parity: 'none', dataBits: 8, stopBits: 1, unitId: 1 });
  } else if (protocol === 'modbus-ascii') {
    Object.assign(base, { serialPath: 'COM3', baudRate: 9600, parity: 'even', dataBits: 7, stopBits: 1, unitId: 1 });
  } else if (protocol === 'siemens-s7') {
    Object.assign(base, { host: '192.168.0.9', port: 102, rack: 0, slot: 1 });
  } else if (protocol === 'mqtt') {
    Object.assign(base, { host: '127.0.0.1', port: 1883, topic: 'plant/#', qos: 1, username: '', passwordEnv: '', tls: false });
  } else if (protocol === 'tcp-json') {
    Object.assign(base, { host: '127.0.0.1', port: 9000 });
  } else if (isOpcUa(protocol)) {
    Object.assign(base, { host: '', port: '', endpointInput: '', driverConfig: { endpointPath: '', securityProfile: '' } });
  } else if (def?.manifest?.connectionSchema?.properties) {
    const props = def.manifest.connectionSchema.properties;
    for (const [k, spec] of Object.entries(props)) {
      const val = spec.default !== undefined ? spec.default : (spec.enum ? spec.enum[0] : (spec.type === 'integer' || spec.type === 'number' ? (spec.minimum ?? 0) : ''));
      if (ENDPOINT_SCHEMA_KEYS.has(k)) {
        base[k] = val;
      } else {
        base.driverConfig[k] = val;
      }
    }
    if (def.manifest.transport === 'tcp') {
      base.host = base.host || '192.168.1.20';
      base.port = Number(base.port || 5000);
    } else if (def.manifest.transport === 'serial') {
      base.serialPath = base.serialPath || 'COM3';
      base.baudRate = Number(base.baudRate || 38400);
      base.parity = base.parity || 'none';
      base.dataBits = Number(base.dataBits || 8);
      base.stopBits = Number(base.stopBits || 1);
    } else if (def.manifest.transport === 'ethercat') {
      base.driverConfig.interfaceName = base.driverConfig.interfaceName || 'auto';
    }
  }
  return base;
}

function defaultMappingDraft(device) {
  const dev = device || commUi.config.devices[0] || null;
  if (!dev) return null;
  const def = getDriverDef(dev.protocol, dev.protocolVersion);
  const base = {
    id: `map_${Date.now().toString(36)}`,
    deviceId: dev.id,
    tag: '',
    displayName: '',
    unit: '',
    scale: 1,
    offset: 0,
    enabled: true,
    access: 'read',
  };

  if (isModbus(dev.protocol)) {
    Object.assign(base, {
      type: 'uint16',
      area: 'holding',
      address: 0,
      byteOrder: 'ABCD',
      access: 'read-write',
      writeEnabled: true,
      writeFunctionCode: 6,
      writeMin: 0,
      writeMax: 65535,
    });
  } else if (dev.protocol === 'siemens-s7') {
    Object.assign(base, {
      type: 'int16',
      s7Area: 'DB',
      dbNumber: 1,
      byteOffset: 0,
      bitOffset: 0,
      access: 'read-write',
    });
  } else if (dev.protocol === 'mqtt') {
    Object.assign(base, { type: 'number', topic: dev.topic || 'plant/telemetry', path: 'value', access: 'read' });
  } else if (dev.protocol === 'tcp-json') {
    Object.assign(base, { type: 'number', path: 'value', access: 'read' });
  } else if (isOpcUa(dev.protocol)) {
    Object.assign(base, {
      type: 'number',
      access: 'read-write',
      driverFields: { nodeId: 'ns=2;s=Temperature', namespaceUri: '' },
    });
  } else if (def?.manifest?.mappingSchema?.properties) {
    const dt = (def.manifest.dataTypes && def.manifest.dataTypes[0]) || 'uint16';
    const fields = {};
    for (const [k, spec] of Object.entries(def.manifest.mappingSchema.properties)) {
      fields[k] = spec.default !== undefined ? spec.default : (spec.enum ? spec.enum[0] : (spec.type === 'integer' || spec.type === 'number' ? (spec.minimum ?? 0) : ''));
    }
    const canWrite = def.manifest.protocolId === 'slmp-tcp' || def.manifest.protocolId === 'bacnet-mstp' || def.manifest.protocolId === 'dnp3-tcp' || def.manifest.protocolId === 'dnp3-serial' || def.manifest.protocolId === 'ethernet-ip' || def.manifest.protocolId === 'ethercat' || def.manifest.protocolId === 'raw-tcp' || def.manifest.operations?.includes('confirmed-write');
    Object.assign(base, {
      type: dt,
      access: canWrite ? 'read-write' : 'read',
      writeEnabled: canWrite,
      writeMin: 0,
      writeMax: 65535,
      driverFields: fields,
    });
    if (def.manifest.protocolId === 'bacnet-mstp') {
      base.bacnetWriteMode = 'priority';
      base.driverFields.propertyId = 85;
    }
    if (def.manifest.protocolId === 'dnp3-tcp' || def.manifest.protocolId === 'dnp3-serial') {
      base.type = 'float32';
      base.access = 'read';
      base.writeEnabled = false;
      base.driverFields.pointGroup = 'AI';
      base.driverFields.pointIndex = 0;
    }
    if (def.manifest.protocolId === 'ethernet-ip') {
      base.type = 'float32';
      base.access = 'read-write';
      base.writeEnabled = true;
      base.driverFields.addressMode = 'symbolic';
      delete base.driverFields.cipClass;
      delete base.driverFields.cipInstance;
      delete base.driverFields.cipAttribute;
    }
    if (def.manifest.protocolId === 'raw-tcp') {
      const devRows = commUi.config.mappings.filter(x => x.deviceId === dev.id);
      base.access = 'read';
      base.writeEnabled = false;
      delete base.writeMin;
      delete base.writeMax;
      base.driverFields.byteOffset = nextRawTcpOffset(devRows, 'receive');
      base.driverFields.byteOrder = devRows[0]?.driverFields?.byteOrder || 'BE';
    }
  } else {
    base.type = 'number';
  }
  return base;
}

function parseOpcUaUrlIntoDevice(dev) {
  if (dev.endpointInput === undefined) return;
  const raw = String(dev.endpointInput || '').trim();
  if (!raw) {
    dev.host = '';
    dev.port = '';
    if (dev.driverConfig) dev.driverConfig.endpointPath = '';
    return;
  }
  try {
    const normalized = /^opc\.tcp:\/\//i.test(raw) ? raw : `opc.tcp://${raw}`;
    const u = new URL(normalized.replace(/^opc\.tcp:/i, 'http:'));
    dev.host = u.hostname || '';
    dev.port = Number(u.port || 4840);
    dev.driverConfig = { ...(dev.driverConfig || {}), endpointPath: u.pathname === '/' ? '' : u.pathname };
  } catch {
    // Keep existing host/port so validation reports invalid endpoint URL
  }
}

function formatOpcUaUrl(dev) {
  if (dev?.endpointInput !== undefined) return String(dev.endpointInput);
  const host = String(dev?.host || '').trim();
  if (!host) return '';
  const port = dev?.port || 4840;
  const ep = dev?.driverConfig?.endpointPath || '';
  return `opc.tcp://${host}:${port}${ep}`;
}

function cleanDeviceForApi(draft) {
  const d = structuredClone(draft);
  const autoName = defaultNameForDraft(draft);
  d.name = String(d.name || '').trim() || autoName;

  for (const key of ['modelId', 'profileId', 'catalogProtocolId']) {
    const rawVal = d[key];
    const strVal = rawVal === undefined || rawVal === null ? '' : String(rawVal).trim();
    if (strVal && /^[1-9]\d{0,18}$/.test(strVal)) d[key] = strVal;
    else delete d[key];
  }
  delete d._catTypeId;
  delete d._catBrandId;

  if (isOpcUa(d.protocol)) {
    parseOpcUaUrlIntoDevice(d);
    delete d.endpointInput;
    if (!d.driverConfig?.securityProfile) delete d.driverConfig.securityProfile;
    if (!d.driverConfig?.endpointPath) delete d.driverConfig.endpointPath;
  }
  if (d.protocol === 'raw-tcp' && d._rawRole === 'listener') {
    d.driverConfig = { ...(d.driverConfig || {}), mode: 'receive' };
  } else {
    delete d.rawListenAddress;
  }
  delete d._rawRole;

  if (d.protocol === 'raw-tcp' && d.driverConfig) {
    if (d.driverConfig.framing !== 'fixed') delete d.driverConfig.frameBytes;
    if (d.driverConfig.framing !== 'delimiter') delete d.driverConfig.delimiterHex;
  }
  if (d.protocol === 'ethercat') {
    d.driverConfig = { ...(d.driverConfig || {}) };
    if (!String(d.driverConfig.interfaceName || '').trim()) {
      d.driverConfig.interfaceName = 'auto';
    }
  }

  // Coerce numeric fields
  d.pollMs = Number(d.pollMs || 1000);
  d.timeoutMs = Number(d.timeoutMs || 3000);
  d.staleMs = Number(d.staleMs || 10000);
  if (d.port !== undefined && d.port !== '') d.port = Number(d.port);
  if (d.unitId !== undefined && d.unitId !== '') d.unitId = Number(d.unitId);
  if (d.baudRate !== undefined && d.baudRate !== '') d.baudRate = Number(d.baudRate);
  if (d.dataBits !== undefined && d.dataBits !== '') d.dataBits = Number(d.dataBits);
  if (d.stopBits !== undefined && d.stopBits !== '') d.stopBits = Number(d.stopBits);
  if (d.rack !== undefined && d.rack !== '') d.rack = Number(d.rack);
  if (d.slot !== undefined && d.slot !== '') d.slot = Number(d.slot);
  if (d.qos !== undefined && d.qos !== '') d.qos = Number(d.qos);
  if (d.passwordEnv === '') delete d.passwordEnv;
  if (d.username === '') delete d.username;
  if (d.topic === '') delete d.topic;
  if (!d.protocolVersion) delete d.protocolVersion;

  // Coerce schema-typed driverConfig fields
  const def = getDriverDef(d.protocol, d.protocolVersion);
  if (def?.manifest?.connectionSchema?.properties && d.driverConfig) {
    const props = def.manifest.connectionSchema.properties;
    for (const [k, spec] of Object.entries(props)) {
      if (ENDPOINT_SCHEMA_KEYS.has(k) || (d.protocol === 'modbus-ascii' && k === 'unitId')) {
        delete d.driverConfig[k];
        continue;
      }
      const v = d.driverConfig[k];
      if (v === '' || v === undefined || v === null) {
        delete d.driverConfig[k];
      } else if (spec.type === 'integer' || spec.type === 'number') {
        d.driverConfig[k] = Number(v);
      } else if (spec.type === 'boolean') {
        d.driverConfig[k] = v === true || v === 'true';
      }
    }
  } else if (BUILTIN_PROTOCOLS.some(b => b.key === d.protocol)) {
    delete d.driverConfig;
  }
  return d;
}

function cleanMappingForApi(draft, device) {
  const m = structuredClone(draft);
  m.scale = m.type === 'boolean' || m.type === 'string' ? 1 : Number(m.scale ?? 1);
  m.offset = m.type === 'boolean' || m.type === 'string' ? 0 : Number(m.offset ?? 0);
  m.enabled = m.enabled !== false;
  if (!m.displayName) delete m.displayName;
  if (!m.unit) delete m.unit;

  if (isModbus(device.protocol)) {
    m.address = Number(m.address || 0);
    const writable = m.access === 'write' || m.access === 'read-write';
    if (writable) {
      m.writeEnabled = true;
      m.writeFunctionCode = Number(m.writeFunctionCode || (m.area === 'coil' ? 5 : 6));
      if (m.type !== 'boolean') {
        m.writeMin = Number(m.writeMin ?? 0);
        m.writeMax = Number(m.writeMax ?? 65535);
      } else {
        delete m.writeMin;
        delete m.writeMax;
      }
    } else {
      delete m.writeEnabled;
      delete m.writeFunctionCode;
      delete m.writeMin;
      delete m.writeMax;
    }
    delete m.driverFields;
  } else if (device.protocol === 'siemens-s7') {
    m.byteOffset = Number(m.byteOffset || 0);
    if (m.s7Area === 'DB') m.dbNumber = Number(m.dbNumber || 1);
    else delete m.dbNumber;
    if (m.type === 'boolean') m.bitOffset = Number(m.bitOffset || 0);
    else delete m.bitOffset;
    if (m.s7Area === 'I') m.access = 'read';
    delete m.driverFields;
  } else if (device.protocol === 'mqtt' || device.protocol === 'tcp-json') {
    delete m.driverFields;
    delete m.writeEnabled;
  } else {
    const def = getDriverDef(device.protocol, device.protocolVersion);
    if (def?.manifest?.mappingSchema?.properties) {
      const df = { ...(m.driverFields || {}) };
      for (const [k, spec] of Object.entries(def.manifest.mappingSchema.properties)) {
        const v = df[k];
        if (v === '' || v === undefined || v === null) {
          delete df[k];
        } else if (spec.type === 'integer' || spec.type === 'number') {
          df[k] = Number(v);
        } else if (spec.type === 'boolean') {
          df[k] = v === true || v === 'true';
        }
      }
      m.driverFields = df;
    }
    const writable = m.access === 'write' || m.access === 'read-write';
    if (writable && !isOpcUa(device.protocol)) {
      m.writeEnabled = true;
      if (m.type !== 'boolean' && m.type !== 'string') {
        m.writeMin = Number(m.writeMin ?? -1000000);
        m.writeMax = Number(m.writeMax ?? 1000000);
      } else {
        delete m.writeMin;
        delete m.writeMax;
      }
    } else if (!writable) {
      delete m.writeEnabled;
      delete m.writeMin;
      delete m.writeMax;
    }
  }
  return m;
}

async function apiJson(method, url, body) {
  const res = await fetch(url, {
    method,
    credentials: 'same-origin',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

async function initCommView(pane, ctx) {
  commUi.loading = true;
  commUi.scope = currentScope();
  commUi.activeAiProject = window.__mergeActiveAiProject || null;
  clearProfilePointsState();
  const entProjId = commUi.activeAiProject?.id || ctx?.projectId || ctx?.getProjectId?.() || '';
  try {
    const [drvData, setData, catData] = await Promise.all([
      apiJson('GET', '/api/communication/drivers'),
      apiJson('GET', `/api/communication/settings?scope=${encodeURIComponent(commUi.scope)}`),
      apiJson('GET', '/api/v1/catalog/overview'),
      isStandaloneMode(ctx) && entProjId ? refreshEntitlementStatus(entProjId, ctx) : Promise.resolve(null),
    ]);
    commUi.drivers = drvData.drivers || [];
    commUi.config = setData.config || { version: 1, devices: [], mappings: [] };
    commUi.catalogEntries = catData.entries || [];
    commUi.catalogTypes = catData.types || [];
    commUi.catalogBrands = catData.brands || [];
    commUi.catalogProfiles = commUi.catalogEntries.filter(e => e.profileId);
    if (isAiProjectMode()) {
      syncTagSummaryFromServer(setData.tagSummary || null);
    }
    commUi.loaded = true;

    const focusDevId = getSingleDeviceFocusId();
    if (focusDevId || window.__mergeSelectDeviceId) {
      const targetDevId = focusDevId || window.__mergeSelectDeviceId;
      window.__mergeSelectDeviceId = null;
      commUi.tab = 'devices';
      if (!selectDeviceById(targetDevId)) {
        if (commUi.config.devices.length) selectDeviceById(commUi.config.devices[0].id);
        else commUi.deviceDraft = defaultDeviceDraft('modbus-tcp');
      }
    } else if (window.__mergePreselectProtocol) {
      const choice = window.__mergePreselectProtocol;
      delete window.__mergePreselectProtocol;
      commUi.tab = 'devices';
      commUi.selectedDeviceId = null;
      commUi.deviceDraft = defaultDeviceDraft(choice);
    } else if (window.__mergePendingCatalogProfile) {
      const pending = window.__mergePendingCatalogProfile;
      delete window.__mergePendingCatalogProfile;
      commUi.selectedCatalogProfileId = String(pending.profileId);
      const entry = commUi.catalogEntries.find(e => String(e.profileId) === String(pending.profileId));
      const choice = entry ? catalogEntryToDriverChoice(entry) : (pending.protocolId || 'modbus-tcp');
      commUi.tab = 'devices';
      commUi.selectedDeviceId = null;
      commUi.deviceDraft = defaultDeviceDraft(choice);
      if (entry) {
        commUi.deviceDraft._catTypeId = String(entry.typeId);
        commUi.deviceDraft._catBrandId = String(entry.brandId);
        commUi.deviceDraft.modelId = String(entry.modelId);
        commUi.deviceDraft.profileId = String(entry.profileId);
      }
    } else if (!commUi.deviceDraft) {
      if (commUi.config.devices.length) {
        selectDeviceById(commUi.config.devices[0].id);
      } else {
        commUi.deviceDraft = defaultDeviceDraft('modbus-tcp');
      }
    }
    const configuredDevices = commUi.config.devices.filter(d => d.protocol);
    if (!commUi.mappingDraft && configuredDevices.length) {
      const targetDev = configuredDevices.find(d => d.id === commUi.selectedDeviceId) || configuredDevices[0];
      commUi.mappingDraft = defaultMappingDraft(targetDev);
    }
    await ensureLiveSession().catch(() => {});
  } catch (err) {
    commUi.diagResult = { ok: false, label: 'LOAD ERROR', detail: err.message };
  } finally {
    commUi.loading = false;
    if (pane.isConnected) renderCollectors(pane, ctx);
  }
}

async function ensureLiveSession() {
  const configuredDevices = (commUi.config.devices || []).filter(d => typeof d?.protocol === 'string' && d.protocol.trim().length > 0);
  if (!configuredDevices.length) {
    commUi.sessionId = null;
    commUi.snapshot = null;
    syncShellOnlineIndicator(null);
    stopMonitorPolling();
    return;
  }
  const snap = await apiJson('POST', '/api/communication/configure', {
    scope: commUi.scope,
    lease: commUi.lease,
    config: commUi.config,
  });
  commUi.sessionId = snap.sessionId;
  commUi.snapshot = snap;
  syncShellOnlineIndicator(snap);
  if (snap.live) startMonitorPolling();
  else stopMonitorPolling();
}

function closeMonitorStream() {
  if (commUi.sseSource) {
    try { commUi.sseSource.close(); } catch {}
    commUi.sseSource = null;
  }
  commUi.sseSessionId = null;
  commUi.sseConnected = false;
}

function stopMonitorPolling() {
  closeMonitorStream();
  if (commUi.pollTimer) {
    clearInterval(commUi.pollTimer);
    commUi.pollTimer = null;
  }
  commUi.lastKeepAliveAt = 0;
}

function startMonitorStream() {
  if (typeof EventSource === 'undefined' || !commUi.sessionId) return;
  if (commUi.sseSource && commUi.sseSessionId === commUi.sessionId) return;
  closeMonitorStream();
  const streamSessionId = commUi.sessionId;
  try {
    const es = new EventSource(`/api/communication/stream?id=${encodeURIComponent(streamSessionId)}&lease=${encodeURIComponent(commUi.lease)}`);
    commUi.sseSource = es;
    commUi.sseSessionId = streamSessionId;
    es.addEventListener('open', () => {
      if (commUi.sseSource !== es) return;
      commUi.sseConnected = true;
      commUi.pollErrors = 0;
    });
    es.addEventListener('snapshot', (ev) => {
      if (commUi.sseSource !== es || commUi.sessionId !== streamSessionId) return;
      try {
        const snap = JSON.parse(ev.data);
        commUi.sseConnected = true;
        commUi.pollErrors = 0;
        commUi.lastKeepAliveAt = Date.now();
        commUi.snapshot = snap;
        syncShellOnlineIndicator(snap);
        if (commUi.lastPane?.isConnected && state.activeView === 'collectors' && commUi.tab === 'monitor') {
          patchMonitorPane(commUi.lastPane);
        }
        if (!snap.live) stopMonitorPolling();
      } catch {}
    });
    es.addEventListener('expired', () => {
      if (commUi.sseSource !== es) return;
      stopMonitorPolling();
    });
    es.addEventListener('error', () => {
      if (commUi.sseSource !== es) return;
      commUi.sseConnected = false;
    });
  } catch {
    commUi.sseConnected = false;
  }
}

function startMonitorPolling() {
  startMonitorStream();
  if (commUi.pollTimer) return;
  commUi.pollErrors = 0;
  commUi.lastKeepAliveAt = 0;
  commUi.pollTimer = setInterval(async () => {
    if (commUi.pollInFlight || !commUi.sessionId) {
      return;
    }
    if (commUi.sseSessionId && commUi.sseSessionId !== commUi.sessionId) {
      startMonitorStream();
    }
    // When SSE real-time push is connected, skip redundant 500ms HTTP status polls.
    if (commUi.sseConnected && commUi.sseSource?.readyState === 1) {
      return;
    }
    const onMonitorView = Boolean(
      commUi.lastPane?.isConnected
      && state.activeView === 'collectors'
      && commUi.tab === 'monitor'
    );
    const now = Date.now();
    // Fallback poll at 500ms while viewing Live Monitor; when on another view (e.g. Live OPS),
    // renew the backend communication session lease every 10s so devices stay connected.
    if (!onMonitorView && (now - (commUi.lastKeepAliveAt || 0)) < 10000) {
      return;
    }
    commUi.pollInFlight = true;
    commUi.lastKeepAliveAt = now;
    const seqAtStart = commUi.snapshotSeq;
    try {
      const snap = await apiJson('GET', `/api/communication/status?id=${encodeURIComponent(commUi.sessionId)}&lease=${encodeURIComponent(commUi.lease)}`);
      commUi.pollErrors = 0;
      if (seqAtStart === commUi.snapshotSeq) {
        commUi.snapshot = snap;
        syncShellOnlineIndicator(snap);
      }
      if (commUi.lastPane?.isConnected && state.activeView === 'collectors' && commUi.tab === 'monitor') {
        patchMonitorPane(commUi.lastPane);
      }
      if (!snap.live) stopMonitorPolling();
    } catch (err) {
      commUi.pollErrors = (commUi.pollErrors || 0) + 1;
      if (String(err?.message || '').toLowerCase().includes('expired') || commUi.pollErrors >= 5) {
        stopMonitorPolling();
      }
    } finally {
      commUi.pollInFlight = false;
    }
  }, 500);
}

function describeEndpoint(d) {
  if (d.protocol === 'modbus-rtu' || d.protocol === 'modbus-ascii') {
    return `${d.serialPath || 'COM?'} · ${d.baudRate || 9600}-${d.dataBits || 8}${(d.parity || 'N')[0].toUpperCase()}${d.stopBits || 1} · Slave ${d.unitId ?? 1}`;
  }
  if (d.protocol === 'bacnet-mstp') {
    return `${d.serialPath || 'COM?'} · ${d.baudRate || 38400} · MAC ${d.driverConfig?.targetMac ?? '?'} · Inst ${d.driverConfig?.deviceInstance ?? '?'}`;
  }
  if (d.protocol === 'dnp3-tcp') {
    return `${d.host || '?'}:${d.port || 20000} · M:${d.driverConfig?.masterAddress ?? 1} → O:${d.driverConfig?.outstationAddress ?? 4}`;
  }
  if (d.protocol === 'dnp3-serial') {
    return `${d.serialPath || 'COM?'} · ${d.baudRate || 9600} · M:${d.driverConfig?.masterAddress ?? 1} → O:${d.driverConfig?.outstationAddress ?? 4}`;
  }
  if (d.protocol === 'ethernet-ip') {
    const slot = d.driverConfig?.slot;
    return `${d.host || '?'}:${d.port || 44818}${slot !== undefined && slot >= 0 ? ` · Slot ${slot}` : ''}`;
  }
  if (d.protocol === 'siemens-s7') {
    return `${d.host || '?'}:${d.port || 102} · Rack ${d.rack ?? 0} / Slot ${d.slot ?? 1}`;
  }
  if (isOpcUa(d.protocol)) {
    return formatOpcUaUrl(d);
  }
  if (d.protocol === 'ethercat') {
    const ifname = String(d.driverConfig?.interfaceName || '').trim();
    const ifaceLabel = (!ifname || /^(auto|any|\*)$/i.test(ifname)) ? 'Auto-detect NIC' : ifname;
    return `${ifaceLabel} · Pos ${d.driverConfig?.position ?? 1}`;
  }
  if (d.serialPath) return `${d.serialPath} · ${d.baudRate || 9600}`;
  return `${d.host || '?'}:${d.port || '?'}`;
}

function protocolDisplayName(d) {
  if (!d?.protocol) return 'Unconfigured (Draft)';
  const b = BUILTIN_PROTOCOLS.find(x => x.key === d.protocol);
  if (b) return b.label;
  const def = getDriverDef(d.protocol, d.protocolVersion);
  return def ? `${def.manifest.displayName} · ${def.manifest.version}` : d.protocol;
}

// ==================== STEP 1: DYNAMIC CONNECTION SETUP FORM ====================
function renderDynamicProtocolFields(dev) {
  const p = dev.protocol;
  if (!p) {
    return `
      <div style="grid-column:1/-1;font-size:11px;color:var(--text-secondary);padding:8px 10px;border:1px solid var(--flow-cyan-border);background:var(--bg-elevated);border-radius:var(--radius-xs, 2px);">
        Select a <strong>Brand &amp; Model</strong> from the SQLite Catalogue above (protocol &amp; register tags will auto-load) or pick a <strong>Protocol</strong> to configure connection parameters.
      </div>`;
  }
  const def = getDriverDef(p, dev.protocolVersion);

  if (p === 'modbus-tcp') {
    return `
      <div>
        <label class="comm-lbl">Device IP / hostname</label>
        <input class="input num" data-df="host" type="text" value="${escHtml(dev.host ?? '')}" placeholder="192.168.1.20" />
      </div>
      <div>
        <label class="comm-lbl">Port</label>
        <input class="input num" data-df="port" type="number" value="${escHtml(String(dev.port ?? 502))}" placeholder="502" />
      </div>
      <div>
        <label class="comm-lbl">Unit / slave ID</label>
        <input class="input num" data-df="unitId" type="number" min="0" max="255" value="${escHtml(String(dev.unitId ?? 1))}" />
      </div>`;
  }

  if (p === 'modbus-rtu' || p === 'modbus-ascii') {
    return `
      <div>
        <label class="comm-lbl">COM / serial port</label>
        <div style="display:flex;gap:4px;">
          <input class="input num" data-df="serialPath" type="text" value="${escHtml(dev.serialPath ?? 'COM3')}" placeholder="COM3" style="flex:1;" />
          <button type="button" class="btn sm" id="commDetectPortsBtn" title="List OS Serial Ports">Scan</button>
        </div>
      </div>
      <div>
        <label class="comm-lbl">Baud rate</label>
        <input class="input num" data-df="baudRate" type="number" value="${escHtml(String(dev.baudRate ?? 9600))}" />
      </div>
      <div>
        <label class="comm-lbl">Parity</label>
        <select class="tb-select" data-df="parity" style="width:100%;max-width:none;">
          ${['none', 'even', 'odd'].map(v => `<option value="${v}" ${(dev.parity || (p === 'modbus-ascii' ? 'even' : 'none')) === v ? 'selected' : ''}>${v[0].toUpperCase() + v.slice(1)}</option>`).join('')}
        </select>
      </div>
      <div>
        <label class="comm-lbl">Data bits</label>
        <select class="tb-select" data-df="dataBits" style="width:100%;max-width:none;">
          ${[8, 7].map(v => `<option value="${v}" ${Number(dev.dataBits ?? (p === 'modbus-ascii' ? 7 : 8)) === v ? 'selected' : ''}>${v}</option>`).join('')}
        </select>
      </div>
      <div>
        <label class="comm-lbl">Stop bits</label>
        <select class="tb-select" data-df="stopBits" style="width:100%;max-width:none;">
          ${[1, 2].map(v => `<option value="${v}" ${Number(dev.stopBits ?? 1) === v ? 'selected' : ''}>${v}</option>`).join('')}
        </select>
      </div>
      <div>
        <label class="comm-lbl">Unit / slave ID</label>
        <input class="input num" data-df="unitId" type="number" min="1" max="247" value="${escHtml(String(dev.unitId ?? 1))}" />
      </div>`;
  }

  if (p === 'siemens-s7') {
    return `
      <div>
        <label class="comm-lbl">Device IP / hostname</label>
        <input class="input num" data-df="host" type="text" value="${escHtml(dev.host ?? '192.168.0.9')}" placeholder="192.168.0.9" />
      </div>
      <div>
        <label class="comm-lbl">Port</label>
        <input class="input num" data-df="port" type="number" value="${escHtml(String(dev.port ?? 102))}" />
      </div>
      <div>
        <label class="comm-lbl">Rack (0–7)</label>
        <input class="input num" data-df="rack" type="number" min="0" max="7" value="${escHtml(String(dev.rack ?? 0))}" />
      </div>
      <div>
        <label class="comm-lbl">CPU slot (0–31)</label>
        <input class="input num" data-df="slot" type="number" min="0" max="31" value="${escHtml(String(dev.slot ?? 1))}" />
      </div>
      <div style="grid-column:1/-1;font-size:10.5px;color:var(--text-secondary);padding:6px 8px;border:1px solid var(--border-hairline);background:var(--bg-input);">
        Siemens S7 / ISO-on-TCP uses port 102. Rack 0 / Slot 1 is standard for S7-1200/1500. Use non-optimized DB with PUT/GET enabled for Read &amp; Write.
      </div>`;
  }

  if (isOpcUa(p)) {
    return `
      <div>
        <label class="comm-lbl">OPC UA endpoint URL</label>
        <input class="input num" data-df="endpointInput" type="text" value="${escHtml(formatOpcUaUrl(dev))}" placeholder="opc.tcp://<host>:<port>" />
      </div>
      <div>
        <label class="comm-lbl">Server security profile (optional)</label>
        <input class="input" data-dc="securityProfile" type="text" value="${escHtml(dev.driverConfig?.securityProfile ?? '')}" placeholder="Leave blank for Anonymous / None" />
      </div>`;
  }

  if (p === 'mqtt') {
    return `
      <div>
        <label class="comm-lbl">Broker IP / hostname</label>
        <input class="input num" data-df="host" type="text" value="${escHtml(dev.host ?? '127.0.0.1')}" />
      </div>
      <div>
        <label class="comm-lbl">Port</label>
        <input class="input num" data-df="port" type="number" value="${escHtml(String(dev.port ?? 1883))}" />
      </div>
      <div>
        <label class="comm-lbl">Subscription topic</label>
        <input class="input num" data-df="topic" type="text" value="${escHtml(dev.topic ?? 'plant/#')}" placeholder="plant/#" />
      </div>
      <div>
        <label class="comm-lbl">Subscription QoS</label>
        <select class="tb-select" data-df="qos" style="width:100%;max-width:none;">
          ${[0, 1, 2].map(q => `<option value="${q}" ${Number(dev.qos ?? 1) === q ? 'selected' : ''}>QoS ${q}</option>`).join('')}
        </select>
      </div>
      <div>
        <label class="comm-lbl">Username (optional)</label>
        <input class="input" data-df="username" type="text" value="${escHtml(dev.username ?? '')}" />
      </div>
      <div>
        <label class="comm-lbl">Password Env Var (NGX_MQTT_*)</label>
        <input class="input num" data-df="passwordEnv" type="text" value="${escHtml(dev.passwordEnv ?? '')}" placeholder="NGX_MQTT_PASSWORD" />
      </div>
      <div style="display:flex;align-items:center;gap:6px;">
        <label style="display:flex;align-items:center;gap:6px;font-size:11px;cursor:pointer;">
          <input type="checkbox" data-df-bool="tls" ${dev.tls ? 'checked' : ''} /> Use TLS (port 8883)
        </label>
      </div>`;
  }

  if (p === 'tcp-json') {
    return `
      <div>
        <label class="comm-lbl">Device IP / hostname</label>
        <input class="input num" data-df="host" type="text" value="${escHtml(dev.host ?? '127.0.0.1')}" />
      </div>
      <div>
        <label class="comm-lbl">Port</label>
        <input class="input num" data-df="port" type="number" value="${escHtml(String(dev.port ?? 9000))}" />
      </div>`;
  }

  // Generic dynamic rendering for all .ngxdriver plugins (Raw TCP, BACnet MS/TP, SLMP TCP, EtherCAT, industrial plugins)
  const props = def?.manifest?.connectionSchema?.properties || {};
  let html = '';

  if (p === 'raw-tcp') {
    const role = dev._rawRole || (dev.rawListenAddress ? 'listener' : 'client');
    html += `
      <div>
        <label class="comm-lbl">Connection role</label>
        <select class="tb-select" data-df="_rawRole" style="width:100%;max-width:none;">
          <option value="client" ${role === 'client' ? 'selected' : ''}>Builder connects to device (Client)</option>
          <option value="listener" ${role === 'listener' ? 'selected' : ''}>Device connects to this PC (Listener)</option>
        </select>
      </div>`;
    if (role === 'listener') {
      html += `
        <div>
          <label class="comm-lbl">PC listening IPv4 address</label>
          <input class="input num" data-df="rawListenAddress" type="text" value="${escHtml(dev.rawListenAddress ?? '')}" placeholder="192.168.1.10" />
        </div>`;
    }
  }

  for (const [key, spec] of Object.entries(props)) {
    if (p === 'raw-tcp') {
      const role = dev._rawRole || (dev.rawListenAddress ? 'listener' : 'client');
      const framing = dev.driverConfig?.framing || 'fixed';
      if (role === 'listener' && key === 'mode') continue;
      if (key === 'frameBytes' && framing !== 'fixed') continue;
      if (key === 'delimiterHex' && framing !== 'delimiter') continue;
    }

    const isEndpoint = ENDPOINT_SCHEMA_KEYS.has(key);
    const val = isEndpoint ? (dev[key] ?? spec.default ?? '') : (dev.driverConfig?.[key] ?? spec.default ?? '');
    const attr = isEndpoint ? `data-df="${escHtml(key)}"` : `data-dc="${escHtml(key)}"`;
    const label = spec.title || key;

    if (spec.enum) {
      html += `
        <div>
          <label class="comm-lbl">${escHtml(label)}</label>
          <select class="tb-select" ${attr} style="width:100%;max-width:none;">
            ${spec.enum.map(opt => `<option value="${escHtml(String(opt))}" ${String(val) === String(opt) ? 'selected' : ''}>${escHtml(String(opt))}</option>`).join('')}
          </select>
        </div>`;
    } else if (spec.type === 'boolean') {
      html += `
        <div style="display:flex;align-items:center;">
          <label style="display:flex;align-items:center;gap:6px;font-size:11px;cursor:pointer;">
            <input type="checkbox" ${isEndpoint ? `data-df-bool="${escHtml(key)}"` : `data-dc-bool="${escHtml(key)}"`} ${val === true || val === 'true' ? 'checked' : ''} /> ${escHtml(label)}
          </label>
        </div>`;
    } else {
      const inputType = spec.type === 'integer' || spec.type === 'number' ? 'number' : 'text';
      const displayVal = (p === 'ethercat' && key === 'interfaceName' && !String(val || '').trim()) ? 'auto' : val;
      const placeholderAttr = (p === 'ethercat' && key === 'interfaceName') ? 'placeholder="auto"' : '';
      html += `
        <div>
          <label class="comm-lbl">${escHtml(label)}</label>
          <input class="input num" ${attr} type="${inputType}" value="${escHtml(String(displayVal))}" ${placeholderAttr} ${spec.minimum !== undefined ? `min="${spec.minimum}"` : ''} ${spec.maximum !== undefined ? `max="${spec.maximum}"` : ''} />
        </div>`;
    }
  }

  if (p === 'ethercat') {
    const visibleNics = commUi.ethercatInterfaces.some(n => n?.physical)
      ? commUi.ethercatInterfaces.filter(n => n?.physical)
      : commUi.ethercatInterfaces;
    html += `
      <div style="grid-column:1/-1;border-top:1px solid var(--border-hairline);padding-top:8px;display:flex;flex-direction:column;gap:6px;">
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
          <button type="button" class="btn sm" id="ecatAutoNicBtn">Auto-Detect NIC</button>
          <button type="button" class="btn sm" id="ecatListNicsBtn">List EtherCAT NICs</button>
          <button type="button" class="btn sm primary" id="ecatScanSlavesBtn">Auto-Scan EtherCAT Slaves</button>
          <span style="font-size:10.5px;color:var(--text-muted);">Set interface to "auto" to auto-detect any connected Ethernet adapter</span>
        </div>
        ${visibleNics.length ? `
          <div style="display:flex;gap:4px;flex-wrap:wrap;">
            <button type="button" class="btn sm" data-pick-nic="auto">Auto-Detect (Any Ethernet NIC)</button>
            ${visibleNics.map(nic => `<button type="button" class="btn sm" data-pick-nic="${escHtml(nic.name || nic)}">${escHtml(nic.description || nic.name || nic)}</button>`).join('')}
          </div>` : ''}
        ${commUi.ethercatSlaves.length ? `
          <div style="display:flex;gap:4px;flex-wrap:wrap;">
            ${commUi.ethercatSlaves.map(sl => `<button type="button" class="btn sm ok" data-pick-slave='${escHtml(JSON.stringify(sl))}'>Pos ${sl.position}: ${escHtml(sl.name || sl.productCode)}${sl.interfaceDescription ? ` (${escHtml(sl.interfaceDescription)})` : ''}</button>`).join('')}
          </div>` : ''}
      </div>`;
  }

  return html;
}

function renderSubScadaScopePillHtml() {
  const proj = commUi.activeAiProject || window.__mergeActiveAiProject || null;
  if (!proj || !proj.id) return '';
  const hier = window.__winccShell?.getHierarchyState?.() || null;
  const mainProj = hier?.mainProject || null;
  const isSub = Boolean(
    proj.parentProjectId ||
    (mainProj?.id && String(mainProj.id) !== String(proj.id)),
  );
  if (!isSub) return '';
  const mainName = mainProj?.name || mainProj?.id || proj.parentProjectId || 'Main SCADA';
  const subName = proj.name || proj.id;
  return `<span class="tia-badge info" id="commSubScadaScopePill" title="Configuring Sub-SCADA scope isolated under Main SCADA">${winccIcon('project', 11)}<span>Sub-SCADA: ${escHtml(subName)} · Main: ${escHtml(mainName)}</span></span>`;
}

// ==================== AI PROJECT BAR & CATALOG REGISTER TAGS SELECTOR ====================
function renderAiProjectBarHtml() {
  if (!isAiProjectMode()) return '';
  const standalone = isStandaloneMode();
  const enforced = isStandaloneEnforced();
  const canUnlock = canUnlockTagsInStandalone();
  const proj = commUi.activeAiProject;
  const dev = commUi.deviceDraft;
  const usage = getProjectedTagUsage(dev);
  const limitText = usage.tagLimit !== null ? usage.tagLimit.toLocaleString() : 'Unlimited';
  const isAtOrOverLimit = usage.tagLimit !== null && usage.projectedTotal >= usage.tagLimit;
  const isOverLimit = usage.tagLimit !== null && usage.projectedTotal > usage.tagLimit;
  const devCount = (commUi.config.devices || []).length;
  const configuredCount = (commUi.config.devices || []).filter(d => typeof d?.protocol === 'string' && d.protocol.trim().length > 0).length;
  const licensedCount = getStandaloneLicensedTagCount();
  const subScopePill = renderSubScadaScopePillHtml();

  return `
    <div class="tia-alert-banner info" style="margin-bottom:8px;">
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0;">
        <span style="display:inline-flex;align-items:center;gap:5px;font-weight:700;color:#1d242e;">
          ${winccIcon('project', 14)}
          <span>${escHtml(proj.name || 'Untitled Project')}</span>
        </span>
        ${subScopePill}
        ${proj.type ? `<span class="tia-badge info">${escHtml(proj.type)}</span>` : ''}
        <span class="tia-badge num">${configuredCount}/${devCount} Devices Configured</span>
        ${enforced ? `
          <span class="tia-badge num ok" id="commProjLicensedTagsBadge">
            Licensed Tags: ${licensedCount.toLocaleString()}
          </span>
        ` : `
          <span class="tia-badge num ${isOverLimit ? 'crit' : isAtOrOverLimit ? 'warn' : 'ok'}" id="commProjTagLimitBadge">
            Project tag limit: ${usage.projectedTotal.toLocaleString()} / ${limitText} tags
          </span>
        `}
      </div>
      <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
        ${enforced ? `
          <span class="tia-badge info">${winccIcon('lock', 11)}<span>Ed25519 Enforced</span></span>
          ${canUnlock ? `<button type="button" class="tia-btn sm primary" id="commBannerUnlockKeyBtn">${winccIcon('unlock', 12)}<span>Unlock Tag with Key</span></button>` : ''}
        ` : `
          <span style="font-size:10.5px;color:#364252;font-weight:600;">Tag Limit:</span>
          <button type="button" class="tia-btn sm" id="commTagLimitDecBtn" title="Decrease tag limit by 10">-</button>
          <input class="tia-input num" id="commTagLimitInput" type="number" min="0" placeholder="Unlimited" value="${escHtml(commUi.tagLimitInput ?? '')}" style="width:88px;height:20px;font-size:11px;text-align:center;" />
          <button type="button" class="tia-btn sm" id="commTagLimitIncBtn" title="Increase tag limit by 10">+</button>
          <button type="button" class="tia-btn sm" id="commTagLimitUnlimitedBtn" title="Clear project tag limit">Unlimited</button>
          <button type="button" class="tia-btn sm primary" id="commTagLimitSaveBtn" ${commUi.busy ? 'disabled' : ''}>${winccIcon('save', 12)}<span>Save Limit</span></button>
        `}
        ${!standalone ? `
          <span style="width:1px;height:16px;background:#b4becb;margin:0 2px;"></span>
          <button type="button" class="tia-btn sm" id="commGoDeviceConfigBtn" title="Open Device Configuration Table synced with this project">${winccIcon('devices', 12)}<span>Device Table</span></button>
          <button type="button" class="tia-btn sm" data-comm-build-design title="Open 2D/3D Build Design Studio for this project">${winccIcon('feature-design', 12)}<span>Design Studio</span></button>
          <button type="button" class="tia-btn sm" id="commGoExistingProjectsBtn" title="Switch or manage saved SQLite SCADA projects">${winccIcon('existing-project', 12)}<span>Projects</span></button>
          <button type="button" class="tia-btn sm" id="commSwitchGlobalDbBtn" title="Exit AI Project scope and return to Global SQLite DB mode">Global DB</button>
        ` : (commUi.lastCtx?.isAdmin ? `
          <button type="button" class="tia-btn sm" id="commGoDeviceConfigBtn" title="Open Device Configuration Table synced with this project">${winccIcon('devices', 12)}<span>Device Table</span></button>
        ` : '')}
      </div>
    </div>
    ${enforced ? `
      <div class="tia-alert-banner warn" style="margin-bottom:8px;">
        <span style="display:inline-flex;align-items:center;gap:6px;line-height:1.4;">
          ${winccIcon('lock', 13)}
          <span><strong>Ed25519 Entitlement Enforced</strong> · Only Mother-licensed tags are active. Device connection parameters (IP/COM/Baud/Slave ID/Poll) remain editable on-site. To enable locked tags, sign in as Engineer or Admin and apply a Mother-signed <code class="num">.ngxunlock</code> key.</span>
        </span>
      </div>
    ` : ''}
  `;
}

function getFilteredProfilePoints() {
  const all = Array.isArray(commUi.profilePoints) ? commUi.profilePoints : [];
  const q = String(commUi.profilePointsSearch || '').trim().toLowerCase();
  if (!q) return all;
  return all.filter(pt => {
    const curTag = commUi.selectedPointMap[String(pt.pointId)]?.tagName ?? pt.tagName ?? pt.defaultTagName ?? '';
    const hay = `${pt.name || ''} ${pt.pointCode || ''} ${curTag} ${pt.hexAddress || ''} ${pt.originalAddress || ''} ${pt.displayAddress || ''} ${pt.wireAddress ?? ''} ${pt.offset ?? ''} ${pt.memoryArea || ''} ${pt.dataType || ''} ${pt.unit || ''}`.toLowerCase();
    return hay.includes(q);
  });
}

function renderProfilePointsRowsHtml() {
  const enforced = isStandaloneEnforced();
  const canUnlock = canUnlockTagsInStandalone();
  const colSpan = enforced ? 8 : 7;
  const filtered = getFilteredProfilePoints();
  if (!filtered.length) {
    return `<tr><td colspan="${colSpan}" style="text-align:center;color:var(--text-muted);padding:14px;">No catalog registers match your search.</td></tr>`;
  }
  const MAX_VISIBLE = 200;
  const visible = filtered.slice(0, MAX_VISIBLE);
  const rowsHtml = visible.map(pt => {
    const key = String(pt.pointId);
    const entry = commUi.selectedPointMap[key];
    const tagNameVal = entry?.tagName !== undefined ? entry.tagName : (pt.tagName || pt.defaultTagName || '');
    const isLocked = isProfilePointLocked(pt, tagNameVal);
    const isChecked = enforced ? !isLocked : Boolean(entry?.selected);
    const addrParts = [];
    if (pt.hexAddress) addrParts.push(pt.hexAddress);
    if (pt.wireAddress !== null && pt.wireAddress !== undefined && String(pt.wireAddress) !== '') {
      addrParts.push(`#${pt.wireAddress}`);
    } else if (pt.originalAddress && pt.originalAddress !== pt.hexAddress) {
      addrParts.push(String(pt.originalAddress));
    }
    if (pt.memoryArea) addrParts.push(pt.memoryArea);
    const addrStr = addrParts.join(' · ') || pt.displayAddress || '—';
    const accessNorm = String(pt.access || '').toLowerCase();
    const accessLbl = (accessNorm === 'read-write' || accessNorm === 'readwrite') ? 'RW' : accessNorm === 'write' ? 'W' : 'R';
    const accessCls = accessLbl === 'R' ? 'cyan' : 'ok';

    if (enforced) {
      const rowStyle = isLocked
        ? 'opacity:0.72;background:#f4f6f9;'
        : 'background:rgba(31,122,62,0.06);';
      const statusCell = isLocked
        ? `<div style="display:inline-flex;align-items:center;gap:5px;flex-wrap:wrap;">
             <span class="tia-badge warn" style="font-size:10px;">🔒 Locked</span>
             ${canUnlock
               ? `<button type="button" class="tia-btn sm primary" data-pt-unlock-tag="${escHtml(tagNameVal)}" data-pt-unlock-name="${escHtml(pt.name || pt.pointCode || tagNameVal)}" title="Apply a Mother-signed .ngxunlock key for ${escHtml(tagNameVal)}">${winccIcon('unlock', 11)}<span>Unlock</span></button>`
               : `<span class="tia-badge" title="Sign in as Engineer or Admin to apply a Mother-signed .ngxunlock key">Engineer Key Required</span>`}
           </div>`
        : `<span class="tia-badge ok" style="font-size:10px;">${winccIcon('check', 10)}<span>Licensed</span></span>`;

      return `
        <tr style="${rowStyle}" data-pt-locked="${isLocked ? '1' : '0'}">
          <td style="width:32px;text-align:center;">
            <input type="checkbox" data-pt-toggle="${escHtml(key)}" ${isChecked ? 'checked' : ''} disabled />
          </td>
          <td style="min-width:200px;">
            <input class="input num" type="text" data-pt-tagname="${escHtml(key)}" value="${escHtml(tagNameVal)}" style="height:24px;font-size:11px;width:100%;" readonly disabled />
          </td>
          <td>
            <div style="font-size:11px;font-weight:600;color:var(--text-primary);">${escHtml(pt.name || pt.pointCode || `Point ${pt.pointId}`)}</div>
            <div class="num" style="font-size:9.5px;color:var(--text-muted);">${escHtml(pt.pointCode || '')}${!isLocked ? ' · active' : ' · locked'}</div>
          </td>
          <td class="num" style="font-size:10.5px;white-space:nowrap;">${escHtml(addrStr)}</td>
          <td class="num" style="font-size:10.5px;">${escHtml(pt.dataType || '—')}</td>
          <td class="num" style="font-size:10.5px;">${escHtml(pt.unit || '—')}</td>
          <td><span class="chip ${accessCls}" style="height:18px;font-size:9.5px;">${accessLbl}</span></td>
          <td style="white-space:nowrap;">${statusCell}</td>
        </tr>`;
    }

    return `
      <tr style="${isChecked ? 'background:var(--flow-cyan-bg, rgba(34,195,230,0.08));' : ''}">
        <td style="width:32px;text-align:center;">
          <input type="checkbox" data-pt-toggle="${escHtml(key)}" ${isChecked ? 'checked' : ''} />
        </td>
        <td style="min-width:200px;">
          <input class="input num" type="text" data-pt-tagname="${escHtml(key)}" value="${escHtml(tagNameVal)}" style="height:24px;font-size:11px;width:100%;" />
        </td>
        <td>
          <div style="font-size:11px;font-weight:600;color:var(--text-primary);">${escHtml(pt.name || pt.pointCode || `Point ${pt.pointId}`)}</div>
          <div class="num" style="font-size:9.5px;color:var(--text-muted);">${escHtml(pt.pointCode || '')}${pt.alreadySaved ? ' · saved' : ''}</div>
        </td>
        <td class="num" style="font-size:10.5px;white-space:nowrap;">${escHtml(addrStr)}</td>
        <td class="num" style="font-size:10.5px;">${escHtml(pt.dataType || '—')}</td>
        <td class="num" style="font-size:10.5px;">${escHtml(pt.unit || '—')}</td>
        <td><span class="chip ${accessCls}" style="height:18px;font-size:9.5px;">${accessLbl}</span></td>
      </tr>`;
  }).join('');

  const overflowRow = filtered.length > MAX_VISIBLE
    ? `<tr><td colspan="${colSpan}" style="text-align:center;color:var(--text-secondary);padding:8px;font-size:10.5px;background:var(--bg-elevated);">Showing first ${MAX_VISIBLE} of ${filtered.length.toLocaleString()} matching registers — refine search box above to see more.</td></tr>`
    : '';
  return rowsHtml + overflowRow;
}

function renderProfilePointsSelectorHtml(dev) {
  if (!isAiProjectMode() || !dev?.profileId) return '';

  const enforced = isStandaloneEnforced();
  const pidStr = String(dev.profileId);
  const devStr = String(dev.id || '');
  if (commUi.profilePointsProfileId !== pidStr || commUi.profilePointsDeviceId !== devStr) {
    if (!commUi.profilePointsLoading) {
      ensureProfilePointsLoaded(pidStr, devStr);
    }
  }

  const totalRows = commUi.profilePoints.length;
  const filtered = getFilteredProfilePoints();
  const usage = getProjectedTagUsage(dev);
  const curCount = getSelectedProfilePointsCount();
  const limitText = usage.tagLimit !== null ? usage.tagLimit.toLocaleString() : 'Unlimited';
  const atLimit = usage.tagLimit !== null && usage.projectedTotal >= usage.tagLimit;
  const overLimit = usage.tagLimit !== null && usage.projectedTotal > usage.tagLimit;

  let licensedPointsCount = 0;
  let lockedPointsCount = 0;
  if (enforced) {
    for (const pt of commUi.profilePoints) {
      const key = String(pt.pointId);
      const entry = commUi.selectedPointMap[key];
      const tagNameVal = entry?.tagName !== undefined ? entry.tagName : (pt.tagName || pt.defaultTagName || '');
      if (isProfilePointLocked(pt, tagNameVal)) lockedPointsCount++;
      else licensedPointsCount++;
    }
  }

  return `
    <div class="tia-fieldset" style="margin-top:8px;margin-bottom:8px;">
      <div class="tia-fieldset-title">
        <span style="display:inline-flex;align-items:center;gap:6px;">
          ${winccIcon('tags', 14)}
          <span>Device Tags &amp; Profile Register Points (${totalRows.toLocaleString()} available)</span>
        </span>
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
          ${enforced ? `
            <span class="tia-badge num ok">Licensed: ${licensedPointsCount.toLocaleString()}</span>
            <span class="tia-badge num ${lockedPointsCount > 0 ? 'warn' : ''}">🔒 Locked: ${lockedPointsCount.toLocaleString()}</span>
          ` : `
            <span class="tia-badge num ${overLimit ? 'crit' : atLimit ? 'warn' : curCount > 0 ? 'ok' : 'info'}" id="commProfileSelCounter">
              Selected for device: ${curCount.toLocaleString()} · Project total: ${(usage.otherDevicesTags + curCount).toLocaleString()} / ${limitText}
            </span>
          `}
        </div>
      </div>
      <div>
        ${commUi.profilePointsLoading ? `
          <div style="padding:10px;font-size:11.5px;color:#2d5991;display:flex;align-items:center;gap:6px;">
            ${winccIcon('refresh', 13)}<span>Loading catalog registers from SQLite...</span>
          </div>
        ` : commUi.profilePointsError ? `
          <div class="tia-alert-banner crit" style="margin-bottom:0;">
            <span style="display:inline-flex;align-items:center;gap:6px;">
              ${winccIcon('error', 14, 'tia-icon-crit')}
              <span>${escHtml(commUi.profilePointsError)}</span>
            </span>
          </div>
        ` : `
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:7px;">
            <div class="tia-tb-search" style="flex:1;min-width:220px;max-width:none;height:24px;">
              ${winccIcon('search', 13)}
              <input id="commProfileTagSearch" type="search" value="${escHtml(commUi.profilePointsSearch || '')}" placeholder="Search register name, code, HEX, or offset..." />
            </div>
            <span class="num" id="commProfileFilterCount" style="font-size:10.5px;color:#596678;">${filtered.length.toLocaleString()} matching</span>
            ${!enforced ? `
              <button type="button" class="tia-btn sm primary" id="commProfileSelectVisibleBtn" title="Select visible registers up to remaining project tag limit">${winccIcon('check', 12)}<span>Select Visible</span></button>
              <button type="button" class="tia-btn sm" id="commProfileUnselectVisibleBtn">${winccIcon('close', 12)}<span>Unselect Visible</span></button>
            ` : ''}
          </div>
          <div class="table-wrap" style="max-height:300px;overflow:auto;">
            <table class="tia-grid">
              <thead>
                <tr>
                  <th style="width:32px;text-align:center;" title="${enforced ? 'License State' : 'Select Register'}">${winccIcon(enforced ? 'lock' : 'check', 12)}</th>
                  <th>${enforced ? 'Tag Name (Read-Only)' : 'Editable Tag Name'}</th>
                  <th>Register / Point</th>
                  <th>Address (HEX / Offset)</th>
                  <th>Type</th>
                  <th>Unit</th>
                  <th>Access</th>
                  ${enforced ? '<th>License / Action</th>' : ''}
                </tr>
              </thead>
              <tbody id="commProfilePointsBody">
                ${renderProfilePointsRowsHtml()}
              </tbody>
            </table>
          </div>
        `}
      </div>
    </div>
  `;
}

function patchProfilePointsCounters(pane) {
  if (isStandaloneEnforced()) return;
  const dev = commUi.deviceDraft;
  if (!dev) return;
  const usage = getProjectedTagUsage(dev);
  const curCount = getSelectedProfilePointsCount();
  const limitText = usage.tagLimit !== null ? usage.tagLimit.toLocaleString() : 'Unlimited';
  const atLimit = usage.tagLimit !== null && usage.projectedTotal >= usage.tagLimit;
  const overLimit = usage.tagLimit !== null && usage.projectedTotal > usage.tagLimit;

  const selChip = pane.querySelector('#commProfileSelCounter');
  if (selChip) {
    selChip.className = `tia-badge num ${overLimit ? 'crit' : atLimit ? 'warn' : curCount > 0 ? 'ok' : 'info'}`;
    selChip.textContent = `Selected for device: ${curCount.toLocaleString()} · Project total: ${(usage.otherDevicesTags + curCount).toLocaleString()} / ${limitText}`;
  }
  const barChip = pane.querySelector('#commProjTagLimitBadge');
  if (barChip) {
    barChip.className = `tia-badge num ${overLimit ? 'crit' : atLimit ? 'warn' : 'ok'}`;
    barChip.textContent = `Project tag limit: ${usage.projectedTotal.toLocaleString()} / ${limitText} tags`;
  }
  const saveLabel = pane.querySelector('#commSaveDeviceBtnLabel');
  const saveBtn = pane.querySelector('#commSaveDeviceBtn');
  if (isAiProjectMode() && hasLoadedProfilePointsFor(dev)) {
    const nextText = `Save Device (${curCount.toLocaleString()} selected tag${curCount === 1 ? '' : 's'})`;
    if (saveLabel) saveLabel.textContent = nextText;
    else if (saveBtn) saveBtn.textContent = nextText;
  }
}

function renderStep1DevicesHtml() {
  const enforced = isStandaloneEnforced();
  const dev = ensureProtocolConnectionDefaults(hydrateDraftCatalogMeta(commUi.deviceDraft || defaultDeviceDraft('modbus-tcp')));
  const choice = toDriverChoice(dev);
  const choiceInKnownOptions = Boolean(
    choice && (
      BUILTIN_PROTOCOLS.some(b => b.key === choice) ||
      commUi.drivers.some(d => `${d.manifest.protocolId}@${d.manifest.version}` === choice)
    ),
  );
  const isSaved = commUi.config.devices.some(d => d.id === dev.id);
  const isConfigured = Boolean(dev.protocol && String(dev.protocol).trim());
  const isSerial = dev.protocol === 'modbus-rtu' || dev.protocol === 'modbus-ascii' || dev.protocol === 'bacnet-mstp' || dev.protocol === 'dnp3-serial' || !!dev.serialPath;

  const typesList = getCatalogTypesList();
  const brandsList = getCatalogBrandsForType(dev._catTypeId || '');
  const modelsList = getCatalogModelsFor(dev._catTypeId || '', dev._catBrandId || '');
  const modelProfiles = dev.modelId ? getProfilesForModel(dev.modelId) : [];
  const matchedProfile = dev.modelId
    ? (modelProfiles.find(p => String(p.profileId) === String(dev.profileId)) || findBestCatalogProfileFor(dev.modelId, dev.protocol))
    : null;
  const savedTagCount = commUi.config.mappings.filter(m => m.deviceId === dev.id).length;
  const autoNameHint = defaultNameForDraft(dev);
  const selectedProfileCount = hasLoadedProfilePointsFor(dev) ? getSelectedProfilePointsCount() : 0;

  const singleFocus = isSingleDeviceFocusMode();
  const saveBtnLabel = enforced
    ? 'Save Connection Settings'
    : isAiProjectMode()
      ? (hasLoadedProfilePointsFor(dev)
          ? `Save Device (${selectedProfileCount.toLocaleString()} selected tag${selectedProfileCount === 1 ? '' : 's'})`
          : 'Save Device')
      : (matchedProfile
          ? `Save Device &amp; Load ${Number(matchedProfile.pointCount || 0).toLocaleString()} DB Registers`
          : 'Save Device');

  const tagCountsByDeviceId = new Map();
  for (const m of (commUi.config.mappings || [])) {
    if (!m || m.deviceId == null) continue;
    const devKey = String(m.deviceId);
    tagCountsByDeviceId.set(devKey, (tagCountsByDeviceId.get(devKey) || 0) + 1);
  }

  let savedDevicesStripHtml = '';
  if (singleFocus) {
    commUi._pickerModel = null;
  } else {
    commUi._pickerModel = createCommDevicePickerState({
      devices: commUi.config.devices,
      selectedDeviceId: dev.id,
      groupDevices: groupDevicesForTree,
      getDeviceTagCount: (d) => tagCountsByDeviceId.get(String(d.id)) || 0,
      pickDeviceIcon: pickCommDeviceIcon,
      normalizeDeviceType: normalizeDeviceTypeLabel,
      normalizeProtocol: normalizeProtocolLabel,
    });
    savedDevicesStripHtml = renderCommDevicePickerHtml({
      model: commUi._pickerModel,
      enforced,
      iconHtml: winccIcon,
      escHtml,
    });
  }

  return `
    ${savedDevicesStripHtml}

    <!-- Fieldset 1: Brand / Device Type / Model (DB Catalog) -->
    <div class="tia-fieldset">
      <div class="tia-fieldset-title">
        <span style="display:inline-flex;align-items:center;gap:6px;">
          ${winccIcon('catalog', 14)}
          <span>Brand / Device Type / Model (DB Catalog) — ${isSaved ? escHtml(dev.name) : 'New Device'}</span>
        </span>
        <div style="display:flex;gap:5px;align-items:center;flex-wrap:wrap;">
          <span class="tia-badge ok">${isAiProjectMode() ? 'Project SQLite DB' : 'Direct SQLite DB'}</span>
          <span class="tia-badge ${isConfigured ? 'info' : 'warn'}">${escHtml(protocolDisplayName(dev))}</span>
        </div>
      </div>
      <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px 10px;">
        <div>
          <label class="comm-lbl">Device Type <span style="color:#596678;font-weight:400;">(SQLite Catalog)</span></label>
          <select class="tb-select" id="commCatTypeSel" style="width:100%;max-width:none;" ${enforced ? 'disabled' : ''}>
            <option value="">— Select Device Type (${typesList.length}) —</option>
            ${typesList.map(t => `<option value="${escHtml(t.id)}" ${String(dev._catTypeId || '') === t.id ? 'selected' : ''}>${escHtml(t.name)}</option>`).join('')}
          </select>
        </div>
        <div>
          <label class="comm-lbl">Brand <span style="color:#596678;font-weight:400;">(SQLite Catalog)</span></label>
          <select class="tb-select" id="commCatBrandSel" style="width:100%;max-width:none;" ${enforced ? 'disabled' : ''}>
            <option value="">— Select Brand (${brandsList.length}) —</option>
            ${brandsList.map(b => `<option value="${escHtml(b.id)}" ${String(dev._catBrandId || '') === b.id ? 'selected' : ''}>${escHtml(b.name)}</option>`).join('')}
          </select>
        </div>
        <div>
          <label class="comm-lbl">Model <span style="color:#596678;font-weight:400;">(${enforced ? 'Locked to licensed catalog profile' : isAiProjectMode() ? 'Loads selectable DB registers below' : 'Auto-loads all DB registers on Save'})</span></label>
          <select class="tb-select" id="commCatModelSel" style="width:100%;max-width:none;" ${enforced ? 'disabled' : ''}>
            <option value="">— Select Model (${modelsList.length}) —</option>
            ${modelsList.map(m => {
              const protoSummary = [...m.protocols].join(' / ');
              const ptsText = m.maxPoints > 0 ? ` · up to ${m.maxPoints.toLocaleString()} pts` : ' · ref only';
              return `<option value="${escHtml(m.id)}" ${String(dev.modelId || '') === m.id ? 'selected' : ''}>${escHtml(m.brandName)} ${escHtml(m.modelName)} (${escHtml(protoSummary)}${ptsText})</option>`;
            }).join('')}
          </select>
        </div>
        <div>
          <label class="comm-lbl">Device Name <span style="color:#596678;font-weight:400;">(editable — defaults to Brand + Model)</span></label>
          <input class="input" data-df="name" type="text" value="${escHtml(dev.name || '')}" placeholder="${escHtml(autoNameHint)}" />
        </div>

        ${dev.modelId ? `
          <div class="tia-alert-banner ${matchedProfile ? 'ok' : 'info'}" style="grid-column:1/-1;margin-bottom:0;padding:5px 8px;">
            ${matchedProfile
              ? `<span style="display:inline-flex;align-items:center;gap:5px;">${winccIcon('check', 13, 'tia-icon-ok')}<strong>SQLite Catalog Profile Matched:</strong> ${escHtml(matchedProfile.brandName)} ${escHtml(matchedProfile.modelName)} · <strong>${escHtml(matchedProfile.protocolName)}</strong> (v${matchedProfile.version})</span>
                 <span class="tia-badge ok num">${Number(matchedProfile.pointCount || 0).toLocaleString()} ${isAiProjectMode() ? 'Catalog Registers Available Below' : 'Registers Auto-Load on Save'}</span>`
              : `<span style="display:inline-flex;align-items:center;gap:5px;">${winccIcon('info', 13, 'tia-icon-info')}<strong>Catalog Model Selected:</strong> No register profile stored for <code>${escHtml(dev.protocol || 'none')}</code>. Available profile(s): ${modelProfiles.length ? modelProfiles.map(p => `${escHtml(p.protocolName)} (${p.pointCount} pts)`).join(', ') : 'Reference only (0 points)'}.</span>
                 <span class="tia-badge info">Manual Tags Optional</span>`}
          </div>` : ''}
      </div>
    </div>

    <!-- Fieldset 2: Protocol & Connection Parameters -->
    <div class="tia-fieldset">
      <div class="tia-fieldset-title">
        <span style="display:inline-flex;align-items:center;gap:6px;">
          ${winccIcon('protocol', 14)}
          <span>Protocol &amp; Connection Parameters</span>
        </span>
        <span class="tia-badge ${isConfigured ? 'ok' : 'warn'}">${isConfigured ? escHtml(dev.protocol) : 'Select Protocol'}</span>
      </div>
      <div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px 10px;">
        <div>
          <label class="comm-lbl">Protocol</label>
          <select class="tb-select" id="commProtoDropdown" style="width:100%;max-width:none;" ${enforced ? 'disabled' : ''}>
            ${!choice ? `<option value="" selected>— Select Protocol (or pick Brand &amp; Model) —</option>` : ''}
            ${choice && !choiceInKnownOptions ? `<option value="${escHtml(choice)}" selected>${escHtml(protocolDisplayName(dev))}</option>` : ''}
            <optgroup label="Built-in Industrial Protocols">
              ${BUILTIN_PROTOCOLS.map(b => `<option value="${escHtml(b.key)}" ${choice === b.key ? 'selected' : ''}>${escHtml(b.label)}</option>`).join('')}
            </optgroup>
            <optgroup label="Installed Drivers &amp; Signed .ngxdriver Plugins">
              ${commUi.drivers.map(d => {
                const k = `${d.manifest.protocolId}@${d.manifest.version}`;
                return `<option value="${escHtml(k)}" ${choice === k ? 'selected' : ''}>${escHtml(d.manifest.displayName)} · ${escHtml(d.manifest.version)}</option>`;
              }).join('')}
            </optgroup>
          </select>
        </div>

        ${renderDynamicProtocolFields(dev)}

        <div>
          <label class="comm-lbl">${dev.protocol === 'mqtt' ? 'Connection check (ms)' : 'Polling interval (ms)'}</label>
          <input class="input num" data-df="pollMs" type="number" min="100" max="60000" value="${escHtml(String(dev.pollMs ?? 1000))}" />
        </div>
        <div>
          <label class="comm-lbl">Request timeout (ms)</label>
          <input class="input num" data-df="timeoutMs" type="number" min="250" max="30000" value="${escHtml(String(dev.timeoutMs ?? 3000))}" />
        </div>
        <div>
          <label class="comm-lbl">Mark data stale after (ms)</label>
          <input class="input num" data-df="staleMs" type="number" min="1000" max="3600000" value="${escHtml(String(dev.staleMs ?? 10000))}" />
        </div>
      </div>

      ${!enforced ? renderOpcUaDeviceDiscoveryHtml(dev) : ''}
    </div>

    <!-- Fieldset 3: Device Tags / Profile Register Points -->
    ${renderProfilePointsSelectorHtml(dev)}

    <!-- WinCC Device Action Bar -->
    <div class="tia-fieldset" style="padding:7px 10px;">
      <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
        <button type="button" class="tia-btn primary" id="commSaveDeviceBtn" ${commUi.busy ? 'disabled' : ''}>
          ${winccIcon('save', 13)}<span id="commSaveDeviceBtnLabel">${saveBtnLabel}</span>
        </button>
        <button type="button" class="tia-btn" id="commPingBtn" ${!isSaved || !isConfigured || commUi.busy ? 'disabled' : ''}>
          ${winccIcon('diagnostics', 13)}<span>${isSerial ? 'Serial Ping' : 'Ping'}</span>
        </button>
        <button type="button" class="tia-btn" id="commPortTestBtn" ${!isSaved || !isConfigured || commUi.busy || dev.protocol === 'ethercat' ? 'disabled' : ''}>
          ${winccIcon('comm', 13)}<span>${isSerial ? 'COM Port Test' : 'Port Test'}</span>
        </button>
        <button type="button" class="tia-btn" id="commGoTagsBtn" ${!isSaved || !isConfigured ? 'disabled' : ''}>
          ${winccIcon('tags', 13)}<span>${enforced ? `View Tags (${savedTagCount})` : `Register Tags (${savedTagCount})`}</span>
        </button>
        <button type="button" class="tia-btn" id="commGoMonitorFromSetupBtn" ${!isSaved || !isConfigured ? 'disabled' : ''}>
          ${winccIcon('online', 13)}<span>Live I/O Monitor</span>
        </button>
        ${isSaved && !enforced ? `<button type="button" class="tia-btn danger" id="commDeleteDeviceBtn" style="margin-left:auto;">${winccIcon('delete', 13)}<span>Remove Device</span></button>` : ''}
      </div>
    </div>
  `;
}

// ==================== STEP 2: REGISTER TAGS ====================
function renderDynamicMappingFields(m, dev) {
  const p = dev.protocol;
  const def = getDriverDef(p, dev.protocolVersion);

  if (isModbus(p)) {
    const writable = m.access === 'write' || m.access === 'read-write';
    const fcOptions = m.area === 'coil' ? [5, 15] : (['uint32', 'int32', 'float32', 'float64'].includes(m.type) ? [16] : [6, 16]);
    return `
      <div>
        <label class="comm-lbl">Data type</label>
        <select class="tb-select" data-mf="type" style="width:100%;max-width:none;">
          ${['uint16', 'int16', 'uint32', 'int32', 'float32', 'float64', 'boolean'].map(t => `<option value="${t}" ${m.type === t ? 'selected' : ''}>${t}</option>`).join('')}
        </select>
      </div>
      <div>
        <label class="comm-lbl">Access mode</label>
        <select class="tb-select" data-mf="access" style="width:100%;max-width:none;">
          <option value="read" ${m.access === 'read' ? 'selected' : ''}>Read only</option>
          <option value="read-write" ${m.access === 'read-write' ? 'selected' : ''}>Read / Write</option>
          <option value="write" ${m.access === 'write' ? 'selected' : ''}>Write only</option>
        </select>
      </div>
      <div>
        <label class="comm-lbl">Register area</label>
        <select class="tb-select" data-mf="area" style="width:100%;max-width:none;">
          <option value="holding" ${m.area === 'holding' ? 'selected' : ''}>Holding Register (FC03)</option>
          <option value="input" ${m.area === 'input' ? 'selected' : ''}>Input Register (FC04)</option>
          <option value="coil" ${m.area === 'coil' ? 'selected' : ''}>Coil (FC01)</option>
          <option value="discrete" ${m.area === 'discrete' ? 'selected' : ''}>Discrete Input (FC02)</option>
        </select>
      </div>
      <div>
        <label class="comm-lbl">Zero-based address (0–65535)</label>
        <input class="input num" data-mf="address" type="number" min="0" max="65535" value="${escHtml(String(m.address ?? 0))}" />
      </div>
      <div>
        <label class="comm-lbl">Byte / word order</label>
        <select class="tb-select" data-mf="byteOrder" style="width:100%;max-width:none;">
          ${['ABCD', 'CDAB', 'BADC', 'DCBA'].map(o => `<option value="${o}" ${(m.byteOrder || 'ABCD') === o ? 'selected' : ''}>${o}</option>`).join('')}
        </select>
      </div>
      ${m.type !== 'boolean' ? `
        <div><label class="comm-lbl">Scale</label><input class="input num" data-mf="scale" type="number" step="any" value="${escHtml(String(m.scale ?? 1))}" /></div>
        <div><label class="comm-lbl">Offset</label><input class="input num" data-mf="offset" type="number" step="any" value="${escHtml(String(m.offset ?? 0))}" /></div>` : ''}
      ${writable ? `
        <div>
          <label class="comm-lbl">Write function code</label>
          <select class="tb-select" data-mf="writeFunctionCode" style="width:100%;max-width:none;">
            ${fcOptions.map(fc => `<option value="${fc}" ${Number(m.writeFunctionCode || fcOptions[0]) === fc ? 'selected' : ''}>FC${String(fc).padStart(2, '0')}</option>`).join('')}
          </select>
        </div>
        ${m.type !== 'boolean' ? `
          <div><label class="comm-lbl">Write minimum</label><input class="input num" data-mf="writeMin" type="number" step="any" value="${escHtml(String(m.writeMin ?? 0))}" /></div>
          <div><label class="comm-lbl">Write maximum</label><input class="input num" data-mf="writeMax" type="number" step="any" value="${escHtml(String(m.writeMax ?? 65535))}" /></div>` : ''}
      ` : ''}`;
  }

  if (p === 'siemens-s7') {
    return `
      <div>
        <label class="comm-lbl">Data type</label>
        <select class="tb-select" data-mf="type" style="width:100%;max-width:none;">
          ${['int16', 'uint16', 'int32', 'uint32', 'float32', 'boolean'].map(t => `<option value="${t}" ${m.type === t ? 'selected' : ''}>${t}</option>`).join('')}
        </select>
      </div>
      <div>
        <label class="comm-lbl">Memory area</label>
        <select class="tb-select" data-mf="s7Area" style="width:100%;max-width:none;">
          ${['DB', 'I', 'Q', 'M'].map(a => `<option value="${a}" ${(m.s7Area || 'DB') === a ? 'selected' : ''}>${a}</option>`).join('')}
        </select>
      </div>
      ${(m.s7Area || 'DB') === 'DB' ? `
        <div><label class="comm-lbl">Data block number</label><input class="input num" data-mf="dbNumber" type="number" min="1" max="65535" value="${escHtml(String(m.dbNumber ?? 1))}" /></div>` : ''}
      <div><label class="comm-lbl">Byte offset</label><input class="input num" data-mf="byteOffset" type="number" min="0" max="65535" value="${escHtml(String(m.byteOffset ?? 0))}" /></div>
      ${m.type === 'boolean' ? `<div><label class="comm-lbl">Bit offset (0–7)</label><input class="input num" data-mf="bitOffset" type="number" min="0" max="7" value="${escHtml(String(m.bitOffset ?? 0))}" /></div>` : ''}
      <div>
        <label class="comm-lbl">Access mode</label>
        <select class="tb-select" data-mf="access" style="width:100%;max-width:none;" ${m.s7Area === 'I' ? 'disabled' : ''}>
          <option value="read-write" ${m.access === 'read-write' ? 'selected' : ''}>Read / Write</option>
          <option value="read" ${m.access === 'read' || m.s7Area === 'I' ? 'selected' : ''}>Read only</option>
        </select>
      </div>
      ${m.type !== 'boolean' ? `
        <div><label class="comm-lbl">Scale</label><input class="input num" data-mf="scale" type="number" step="any" value="${escHtml(String(m.scale ?? 1))}" /></div>
        <div><label class="comm-lbl">Offset</label><input class="input num" data-mf="offset" type="number" step="any" value="${escHtml(String(m.offset ?? 0))}" /></div>` : ''}`;
  }

  if (p === 'mqtt' || p === 'tcp-json') {
    const pathVal = m.pathFormat === 'pointer' ? (m.path ?? '') : (m.path || 'value');
    return `
      <div>
        <label class="comm-lbl">Data type</label>
        <select class="tb-select" data-mf="type" style="width:100%;max-width:none;">
          ${['number', 'boolean', 'string'].map(t => `<option value="${t}" ${m.type === t ? 'selected' : ''}>${t}</option>`).join('')}
        </select>
      </div>
      ${p === 'mqtt' ? `<div><label class="comm-lbl">MQTT topic</label><input class="input num" data-mf="topic" type="text" value="${escHtml(m.topic || dev.topic || '')}" placeholder="plant/meter1" /></div>` : ''}
      <div><label class="comm-lbl">${m.pathFormat === 'pointer' ? 'JSON Pointer' : 'JSON path / key'}</label><input class="input num" data-mf="path" type="text" value="${escHtml(pathVal)}" placeholder="${m.pathFormat === 'pointer' ? '/d/value/0' : 'power.kw'}" /></div>`;
  }

  // OPC UA, BACnet MS/TP, SLMP TCP, Raw TCP, EtherCAT & any .ngxdriver plugin
  const dataTypes = def?.manifest?.dataTypes || ['number', 'boolean', 'string', 'uint16', 'int16', 'uint32', 'int32', 'float32'];
  const props = def?.manifest?.mappingSchema?.properties || {};
  const isRawTcp = p === 'raw-tcp';
  const rawTypeLabel = t => RAW_TCP_SCALAR_TYPES.find(x => x.value === t)?.tiaLabel || t;
  const typeSelectVal = isRawTcp && commUi.rawArrayMode ? 'array' : m.type;
  let html = `
    <div>
      <label class="comm-lbl">Data type</label>
      <select class="tb-select" data-mf="type" style="width:100%;max-width:none;">
        ${dataTypes.map(t => `<option value="${escHtml(t)}" ${typeSelectVal === t ? 'selected' : ''}>${escHtml(isRawTcp ? rawTypeLabel(t) : t)}</option>`).join('')}
        ${isRawTcp && !commUi.editingMappingId ? `<option value="array" ${typeSelectVal === 'array' ? 'selected' : ''}>ARRAY [size]</option>` : ''}
      </select>
    </div>
    ${isRawTcp && commUi.rawArrayMode ? `
      <div>
        <label class="comm-lbl">Array element type</label>
        <select class="tb-select" id="commRawArrElemSel" style="width:100%;max-width:none;">
          ${RAW_TCP_SCALAR_TYPES.map(t => `<option value="${escHtml(t.value)}" ${m.type === t.value ? 'selected' : ''}>${escHtml(t.tiaLabel)}</option>`).join('')}
        </select>
      </div>
      <div>
        <label class="comm-lbl">Array size (1–256)</label>
        <input class="input num" id="commRawArrSizeInp" type="number" min="1" max="256" value="${escHtml(String(commUi.rawArraySize || 4))}" />
      </div>
    ` : ''}
    <div>
      <label class="comm-lbl">${isRawTcp ? 'Area / Access' : 'Access mode'}</label>
      <select class="tb-select" data-mf="access" style="width:100%;max-width:none;">
        <option value="read" ${m.access === 'read' ? 'selected' : ''}>${isRawTcp ? 'Receive Area (Read)' : 'Read only'}</option>
        <option value="write" ${m.access === 'write' ? 'selected' : ''}>${isRawTcp ? 'Send Area (Write)' : 'Write only'}</option>
        <option value="read-write" ${m.access === 'read-write' ? 'selected' : ''}>Read / Write</option>
      </select>
    </div>`;

  for (const [key, spec] of Object.entries(props)) {
    const val = m.driverFields?.[key] ?? spec.default ?? '';
    const label = spec.title || key;
    if (spec.enum) {
      html += `
        <div>
          <label class="comm-lbl">${escHtml(label)}</label>
          <select class="tb-select" data-mdf="${escHtml(key)}" style="width:100%;max-width:none;">
            ${spec.enum.map(opt => `<option value="${escHtml(String(opt))}" ${String(val) === String(opt) ? 'selected' : ''}>${escHtml(String(opt))}</option>`).join('')}
          </select>
        </div>`;
    } else {
      const itype = spec.type === 'integer' || spec.type === 'number' ? 'number' : 'text';
      html += `
        <div>
          <label class="comm-lbl">${escHtml(label)}</label>
          <input class="input num" data-mdf="${escHtml(key)}" type="${itype}" value="${escHtml(String(val))}" />
        </div>`;
    }
  }

  if (m.access !== 'read' && m.type !== 'boolean' && m.type !== 'string' && !isOpcUa(p)) {
    html += `
      <div><label class="comm-lbl">Write minimum</label><input class="input num" data-mf="writeMin" type="number" step="any" value="${escHtml(String(m.writeMin ?? -1000000))}" /></div>
      <div><label class="comm-lbl">Write maximum</label><input class="input num" data-mf="writeMax" type="number" step="any" value="${escHtml(String(m.writeMax ?? 1000000))}" /></div>`;
  }

  if (isOpcUa(p)) {
    html += `
      <div style="grid-column:1/-1;display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
        <button type="button" class="btn sm" id="commBrowseOpcBtn">Browse OPC UA Nodes</button>
        ${commUi.opcUaBrowsedNodes.length ? `
          <select class="tb-select" id="commPickOpcNodeSel" style="flex:1;min-width:220px;">
            <option value="">— Pick discovered OPC UA node (${commUi.opcUaBrowsedNodes.length}) —</option>
            ${renderOpcUaBrowsedNodeOptionsHtml(commUi.opcUaBrowsedNodes)}
          </select>` : ''}
      </div>`;
  }

  return html;
}

function renderStep2TagsHtml() {
  const enforced = isStandaloneEnforced();
  const canUnlock = canUnlockTagsInStandalone();
  const configuredDevices = commUi.config.devices.filter(d => typeof d?.protocol === 'string' && d.protocol.trim().length > 0);
  if (!configuredDevices.length) {
    return `
      <div class="panel">
        <div class="panel-body" style="padding:18px;font-size:12px;color:var(--text-secondary);">
          Configure and save at least one device with a protocol in <strong>1 · Communication setup</strong> before registering tags.
          <button type="button" class="btn sm primary" id="commBackSetupBtn" style="margin-left:8px;">← Go to Communication setup</button>
        </div>
      </div>`;
  }

  const targetDev = configuredDevices.find(d => d.id === commUi.mappingDraft?.deviceId) || configuredDevices[0];
  if (!commUi.mappingDraft || commUi.mappingDraft.deviceId !== targetDev.id) {
    commUi.mappingDraft = defaultMappingDraft(targetDev);
  }
  const m = commUi.mappingDraft;
  const devMappings = commUi.config.mappings.filter(x => x.deviceId === targetDev.id);
  const rawLayoutHtml =
    !enforced && targetDev.protocol === 'raw-tcp'
      ? renderRawTcpLayoutBuilderHtml({
          device: targetDev,
          layout: syncRawLayoutDraft(targetDev),
          disabled: commUi.busy,
          escHtml,
        })
      : '';

  return `
    ${enforced ? `
      <div class="tia-alert-banner info" style="margin-bottom:8px;">
        <span style="display:inline-flex;align-items:center;gap:6px;line-height:1.4;">
          ${winccIcon('lock', 13)}
          <span><strong>Licensed Tag Table (Ed25519 Enforced)</strong> · Manual tag registration and unentitled catalog imports are disabled in standalone runtime. Apply a Mother-signed <code class="num">.ngxunlock</code> key to activate additional tags.</span>
        </span>
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
          ${canUnlock ? `<button type="button" class="tia-btn sm primary" id="commTagsUnlockKeyBtn">${winccIcon('unlock', 12)}<span>Unlock Tag with Key</span></button>` : `<span class="tia-badge" title="Sign in as Engineer or Admin to unlock tags">Engineer Key Required</span>`}
          <button type="button" class="tia-btn sm" id="commGoMonitorBtn">${winccIcon('online', 12)}<span>Open Live I/O Monitor</span></button>
        </div>
      </div>
    ` : `
      ${rawLayoutHtml}

      <!-- Import from Device Knowledge Catalog -->
      <div class="tia-fieldset">
        <div class="tia-fieldset-title">
          <span style="display:inline-flex;align-items:center;gap:6px;">
            ${winccIcon('catalog', 14)}
            <span>Import Registers from SQLite Device Knowledge Catalog</span>
          </span>
          <span class="tia-badge info">${commUi.catalogProfiles.length} Seeded Profiles</span>
        </div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          <select class="tb-select" id="commCatProfileSel" style="flex:1;min-width:260px;">
            <option value="">— Select a Device Knowledge Catalog profile —</option>
            ${commUi.catalogProfiles.map(p => `<option value="${p.profileId}" ${String(commUi.selectedCatalogProfileId) === String(p.profileId) ? 'selected' : ''}>${escHtml(p.brandName)} ${escHtml(p.modelName)} · ${escHtml(p.protocolName)} (${p.pointCount} pts)</option>`).join('')}
          </select>
          <button type="button" class="tia-btn sm primary" id="commImportProfileBtn" ${!commUi.selectedCatalogProfileId || commUi.busy ? 'disabled' : ''}>${winccIcon('download', 12)}<span>Import Profile Registers into ${escHtml(targetDev.name)}</span></button>
        </div>
      </div>

      <!-- Tag Registration Form -->
      <div class="tia-fieldset">
        <div class="tia-fieldset-title">
          <span style="display:inline-flex;align-items:center;gap:6px;">
            ${winccIcon('tags', 14)}
            <span>Register Tag Mapping — ${escHtml(targetDev.name)} (${escHtml(targetDev.protocol)})</span>
          </span>
          <span class="tia-badge ok">${devMappings.length} Tag(s) Registered</span>
        </div>
        <div>
          <div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px 10px;margin-bottom:10px;">
            <div>
              <label class="comm-lbl">Device</label>
              <select class="tb-select" id="commTagDeviceSel" style="width:100%;max-width:none;">
                ${configuredDevices.map(d => `<option value="${escHtml(d.id)}" ${d.id === targetDev.id ? 'selected' : ''}>${escHtml(d.name)} (${escHtml(d.protocol)})</option>`).join('')}
              </select>
            </div>
            <div>
              <label class="comm-lbl">Project tag name</label>
              <input class="input num" data-mf="tag" type="text" value="${escHtml(m.tag || '')}" placeholder="${targetDev.protocol === 'raw-tcp' ? 'Leave blank to auto-generate' : 'Motor1.FrequencyHz'}" />
            </div>
            <div>
              <label class="comm-lbl">Display name / Unit</label>
              <div style="display:flex;gap:5px;">
                <input class="input" data-mf="displayName" type="text" value="${escHtml(m.displayName || '')}" placeholder="Output Frequency" style="flex:2;" />
                <input class="input num" data-mf="unit" type="text" value="${escHtml(m.unit || '')}" placeholder="Hz" style="flex:1;" />
              </div>
            </div>

            ${renderDynamicMappingFields(m, targetDev)}
          </div>

          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;border-top:1px solid #c8d0dc;padding-top:8px;">
            <button type="button" class="tia-btn primary" id="commSaveTagBtn" ${commUi.busy ? 'disabled' : ''}>${winccIcon('save', 13)}<span>${commUi.editingMappingId ? 'Update Tag Mapping' : 'Register Tag'}</span></button>
            <button type="button" class="tia-btn" id="commClearTagBtn">${winccIcon('close', 12)}<span>Clear Form</span></button>
            <button type="button" class="tia-btn" id="commGoMonitorBtn" style="margin-left:auto;">${winccIcon('online', 13)}<span>Open Live I/O Monitor</span></button>
          </div>
        </div>
      </div>
    `}

    <!-- Registered Tags Table -->
    <div class="tia-fieldset">
      <div class="tia-fieldset-title">
        <span style="display:inline-flex;align-items:center;gap:6px;">
          ${winccIcon('feature-tag-list', 14)}
          <span>${enforced ? `Licensed &amp; Project Tags (${commUi.config.mappings.length} Total)` : `Registered Tags (${commUi.config.mappings.length} Total)`}</span>
        </span>
      </div>
      <div class="table-wrap" style="max-height:320px;overflow:auto;">
        <table class="tia-grid">
          <thead><tr><th>Tag / Display Name</th><th>Device</th><th>Source / Address</th><th>Type</th><th>Access</th><th>Actions</th></tr></thead>
          <tbody>
            ${commUi.config.mappings.map(row => {
              const d = commUi.config.devices.find(x => x.id === row.deviceId);
              const addr = isModbus(d?.protocol)
                ? `${row.area} @ ${row.address} (${row.byteOrder || 'ABCD'})`
                : d?.protocol === 'siemens-s7'
                  ? `${row.s7Area === 'DB' ? `DB${row.dbNumber}.` : row.s7Area}${row.byteOffset}${row.type === 'boolean' ? `.${row.bitOffset ?? 0}` : ''}`
                  : d?.protocol === 'raw-tcp'
                    ? formatRawTcpMappingAddress(row)
                    : row.topic
                      ? `${row.topic} → ${row.path || ''}`
                      : row.driverFields
                        ? Object.entries(row.driverFields).map(([k, v]) => `${k}=${v}`).join(', ')
                        : (row.path || '—');
              const isRowLocked = enforced && (!commUi.entitlement.entitledTags.has(row.tag) || row.enabled === false);

              let actionsHtml;
              if (enforced) {
                if (isRowLocked) {
                  actionsHtml = `
                    <div style="display:inline-flex;gap:5px;align-items:center;flex-wrap:wrap;">
                      <span class="tia-badge warn" style="font-size:10px;">🔒 Locked</span>
                      ${canUnlock
                        ? `<button type="button" class="tia-btn sm primary" data-tag-unlock-tag="${escHtml(row.tag)}" data-tag-unlock-name="${escHtml(row.displayName || row.tag)}" data-tag-unlock-dev="${escHtml(d?.name || '')}">${winccIcon('unlock', 11)}<span>Unlock</span></button>`
                        : `<span class="tia-badge" title="Engineer or Admin role required to unlock this tag">Engineer Key Required</span>`}
                    </div>`;
                } else {
                  actionsHtml = `
                    <div style="display:inline-flex;gap:5px;align-items:center;">
                      <span class="tia-badge ok" style="font-size:10px;">${winccIcon('check', 10)}<span>Licensed</span></span>
                      ${row.access !== 'write' ? `<button type="button" class="tia-btn sm" data-read-test="${escHtml(row.id)}" data-dev-id="${escHtml(row.deviceId)}">${winccIcon('diagnostics', 12)}<span>Read Test</span></button>` : ''}
                    </div>`;
                }
              } else {
                actionsHtml = `
                  <div style="display:inline-flex;gap:4px;align-items:center;">
                    ${row.access !== 'write' ? `<button type="button" class="tia-btn sm" data-read-test="${escHtml(row.id)}" data-dev-id="${escHtml(row.deviceId)}">${winccIcon('diagnostics', 12)}<span>Read Test</span></button>` : ''}
                    <button type="button" class="tia-btn sm" data-edit-tag="${escHtml(row.id)}">${winccIcon('edit', 12)}<span>Edit</span></button>
                    <button type="button" class="tia-btn sm danger" data-remove-tag="${escHtml(row.id)}">${winccIcon('delete', 12)}<span>Unmap</span></button>
                  </div>`;
              }

              return `<tr style="${isRowLocked ? 'opacity:0.72;background:#f4f6f9;' : ''}">
                <td><strong>${escHtml(row.displayName || row.tag)}</strong><div class="num" style="font-size:10px;color:#596678;">${escHtml(row.tag)}${row.unit ? ` (${escHtml(row.unit)})` : ''}</div></td>
                <td>${escHtml(d?.name || row.deviceId)}</td>
                <td class="num" style="font-size:10.5px;">${escHtml(addr)}</td>
                <td class="num">${escHtml(row.type)}</td>
                <td><span class="tia-badge ${row.access === 'read' ? 'info' : 'ok'}">${escHtml(row.access || 'read')}</span></td>
                <td style="white-space:nowrap;">${actionsHtml}</td>
              </tr>`;
            }).join('') || '<tr><td colspan="6" style="text-align:center;color:#596678;padding:16px;">No tags registered yet.</td></tr>'}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

// ==================== STEP 3: LIVE MONITOR (PER-DEVICE CONNECT + REAL READ & WRITE) ====================
function getMonitorDeviceCounts() {
  const devices = commUi.config.devices || [];
  const snapDevices = commUi.snapshot?.devices || [];
  let onlineCount = 0;
  let configuredCount = 0;
  let disconnectedConfiguredCount = 0;
  for (const d of devices) {
    const isDraft = !(typeof d?.protocol === 'string' && d.protocol.trim().length > 0);
    if (isDraft) continue;
    configuredCount++;
    const st = snapDevices.find(x => x.id === d.id);
    if (st?.state === 'connected') {
      onlineCount++;
    } else if (!st || (!st.desired && st.state !== 'connecting')) {
      disconnectedConfiguredCount++;
    }
  }
  return { total: devices.length, configuredCount, onlineCount, disconnectedConfiguredCount };
}

function resolveActiveMonitorDevice() {
  const devices = commUi.config.devices || [];
  if (!commUi.monitorDeviceId || commUi.monitorDeviceId === 'all') {
    commUi.monitorDeviceId = 'all';
    return null;
  }
  const found = devices.find(d => d && d.id === commUi.monitorDeviceId) || null;
  if (!found) {
    commUi.monitorDeviceId = 'all';
    commUi.monitorGroup = 'all';
    commUi.monitorPage = 1;
    return null;
  }
  return found;
}

function getMonitorDevicesStructureSig() {
  const devices = commUi.config.devices || [];
  if (!devices.length) return 'empty';
  return JSON.stringify(devices.map(d => {
    const isDraft = !(typeof d?.protocol === 'string' && d.protocol.trim().length > 0);
    return [
      String(d?.id || ''),
      isDraft ? 1 : 0,
      String(d?.name || ''),
      isDraft ? 'Unconfigured' : String(protocolDisplayName(d) || ''),
      isDraft ? String(d?.deviceType || '') : String(describeEndpoint(d) || ''),
    ];
  }));
}

function renderMonitorDeviceCardsHtml() {
  resolveActiveMonitorDevice();
  const devices = commUi.config.devices || [];
  const snapDevices = commUi.snapshot?.devices || [];
  const mappings = commUi.config.mappings || [];
  if (!devices.length) {
    return '<div style="padding:12px;color:#526072;font-size:11.5px;">No devices configured. Add a device in <strong>Devices &amp; Connections</strong>.</div>';
  }

  const tagCountsByDev = new Map();
  for (const m of mappings) {
    if (!m || !m.deviceId) continue;
    tagCountsByDev.set(m.deviceId, (tagCountsByDev.get(m.deviceId) || 0) + 1);
  }

  const rowsHtml = devices.map(d => {
    const isDraft = !(typeof d?.protocol === 'string' && d.protocol.trim().length > 0);
    const tagCount = tagCountsByDev.get(d.id) || 0;
    const isSelected = commUi.monitorDeviceId === d.id;
    const tagControlCellHtml = `
      <td data-dev-cell="tagctl">
        <button type="button" class="tia-btn sm ${isSelected ? 'primary' : ''}" data-mon-select-dev="${escHtml(d.id)}" aria-pressed="${isSelected ? 'true' : 'false'}" title="Show tags and write controls for ${escHtml(d.name || d.id)}" style="min-width:112px;justify-content:center;white-space:nowrap;">${winccIcon('tags', 12)}<span>Tag &amp; Control</span><span data-mon-select-dot aria-hidden="true" style="width:6px;height:6px;border-radius:50%;background:currentColor;display:${isSelected ? 'inline-block' : 'none'};margin-left:2px;flex-shrink:0;"></span></button>
      </td>`;
    if (isDraft) {
      return `
        <tr data-mon-dev-row="${escHtml(d.id)}" class="${isSelected ? 'selected' : ''}">
          <td style="font-weight:700;color:#1b222c;">${escHtml(d.name)}</td>
          <td data-dev-cell="control">
            <button type="button" class="tia-btn sm" data-mon-configure-dev="${escHtml(d.id)}" style="min-width:80px;justify-content:center;">Configure</button>
          </td>
          <td data-dev-cell="status">
            <span class="tia-badge warn" style="display:inline-flex;align-items:center;gap:5px;">
              <span style="width:6px;height:6px;border-radius:50%;background:#b8610d;display:inline-block;"></span>DRAFT
            </span>
          </td>
          <td><span class="tia-badge">Unconfigured</span></td>
          <td class="mono" style="color:#526072;">${escHtml(d.deviceType || 'Select Brand & Model in Devices')}</td>
          <td data-dev-cell="tags" class="mono">${tagCount}</td>
          <td data-dev-cell="scan" class="mono" style="color:#526072;">—</td>
          ${tagControlCellHtml}
        </tr>
      `;
    }

    const st = snapDevices.find(x => x.id === d.id) || { state: 'disconnected', error: '', desired: false };
    const isConn = st.state === 'connected';
    const isBusy = st.state === 'connecting' || st.state === 'disconnecting' || st.state === 'retrying';
    const isErr = st.state === 'error';
    const statusLabel = isConn
      ? 'ONLINE'
      : isErr
        ? 'ERROR'
        : isBusy
          ? String(st.state).toUpperCase()
          : 'OFFLINE';
    const statusCls = isConn ? 'online' : (isErr ? 'crit' : (isBusy ? 'warn' : 'offline'));
    const dotStyle = isConn
      ? 'background:#1f7a3e;'
      : isErr
        ? 'background:#c42b2b;'
        : isBusy
          ? 'background:#b8610d;'
          : 'background:transparent;border:1.5px solid #6b788a;';

    const scanText = isConn
      ? (Number.isFinite(Number(st.latencyMs)) && Number(st.latencyMs) >= 0
          ? `${Math.round(Number(st.latencyMs))} ms`
          : `${Number(d.pollMs || 1000)} ms`)
      : '—';
    const scanColor = isConn ? '#1f7a3e' : '#526072';

    return `
      <tr data-mon-dev-row="${escHtml(d.id)}" class="${isSelected ? 'selected' : ''}">
        <td style="font-weight:700;color:#1b222c;">
          <div>${escHtml(d.name)}</div>
          <div data-dev-cell="error" style="font-size:10px;font-weight:400;color:#c42b2b;white-space:normal;max-width:260px;margin-top:2px;${st.error ? '' : 'display:none;'}">${escHtml(st.error || '')}</div>
        </td>
        <td data-dev-cell="control">
          ${st.desired || isConn
            ? `<button type="button" class="tia-btn sm" data-dev-disconnect="${escHtml(d.id)}" style="min-width:80px;justify-content:center;">Disconnect</button>`
            : `<button type="button" class="tia-btn sm primary" data-dev-connect="${escHtml(d.id)}" style="min-width:80px;justify-content:center;">Connect</button>`}
        </td>
        <td data-dev-cell="status">
          <span class="tia-badge ${statusCls}" data-status-cls="${statusCls}" data-status-label="${escHtml(statusLabel)}" style="display:inline-flex;align-items:center;gap:5px;min-width:74px;">
            <span style="width:6px;height:6px;border-radius:50%;display:inline-block;flex-shrink:0;${dotStyle}"></span>${statusLabel}
          </span>
        </td>
        <td><span class="tia-badge mono">${escHtml(protocolDisplayName(d))}</span></td>
        <td class="mono" style="color:#2c3d52;">${escHtml(describeEndpoint(d))}</td>
        <td data-dev-cell="tags" class="mono" style="font-weight:600;">${tagCount}</td>
        <td data-dev-cell="scan" class="mono" data-scan-color="${scanColor}" style="color:${scanColor};">${escHtml(scanText)}</td>
        ${tagControlCellHtml}
      </tr>
    `;
  }).join('');

  return `
    <div class="table-wrap" style="overflow:auto;">
      <table class="tia-grid" style="margin:0;">
        <thead>
          <tr>
            <th style="min-width:140px;">Device</th>
            <th style="width:104px;">Control</th>
            <th style="width:102px;">Status</th>
            <th style="width:128px;">Protocol</th>
            <th>Endpoint / Port</th>
            <th style="width:68px;">Tags</th>
            <th style="width:92px;">Scan / Cycle</th>
            <th style="width:136px;">Tag &amp; Control</th>
          </tr>
        </thead>
        <tbody>
          ${rowsHtml}
        </tbody>
      </table>
    </div>
  `;
}

function formatMappingAddress(m, dev) {
  if (isModbus(dev?.protocol)) {
    return `${m.area || 'holding'} @ ${m.address} · ${m.type}`;
  }
  if (dev?.protocol === 'siemens-s7') {
    const loc = m.s7Area === 'DB' || m.dbNumber ? `DB${m.dbNumber || 1}.${m.byteOffset}` : `${m.s7Area}${m.byteOffset}`;
    return `${loc}${m.type === 'boolean' ? `.${m.bitOffset ?? 0}` : ''} · ${m.type}`;
  }
  if (dev?.protocol === 'raw-tcp') {
    return formatRawTcpMappingAddress(m);
  }
  if (m.topic) return `${m.topic} → ${m.path || ''}`;
  if (m.driverFields && Object.keys(m.driverFields).length) {
    return Object.entries(m.driverFields).slice(0, 3).map(([k, v]) => `${k}=${v}`).join(', ');
  }
  return m.path || m.type || '—';
}

const OPCUA_CONTAINER_SEG_RE = /^(?:objects|deviceset|serverinterfaces|server\s*interface(?:[\s_-]*\d+)?)$/i;
const OPCUA_DIR_SUFFIX_RE = /(?:[,\s_-]+)(?:read\s*\/?\s*write(?:\s+data)?|receive\s+data|send\s+data|read\s+data|write\s+data|r\s*\/\s*w|r_w|rw|receive|send|read|write)$/i;
const OPCUA_LEAF_DEVICE_RE = /^(master\s+plc|s7\s+communication\s+plc\s*\d+|raw\s+tcp\s+ip\s+plc\s*\d+|(?:siemens|simens|delta)\s+sentron\s+pac\s*\d+|(?:siemens|simens|delta)\s+vfd\s*\d+|(?:siemens|simens|delta)\s+hmi\s*107bv\s*\d+|(?:siemens|simens|delta)\s+plc\s+(?:ex\s*2|es\s*\d+|sx\s*2\s*\d+))/i;

function opcUaSplitContentParts(rawName) {
  const parts = String(rawName || '').split(' / ').map(s => s.trim()).filter(Boolean);
  if (parts.length < 2) return [];
  while (parts.length >= 2 && OPCUA_CONTAINER_SEG_RE.test(parts[0])) {
    parts.shift();
  }
  return parts.length >= 2 ? parts : [];
}

function cleanOpcUaSubDeviceLabel(raw) {
  let s = String(raw || '').trim();
  for (let i = 0; i < 2; i++) {
    const next = s.replace(OPCUA_DIR_SUFFIX_RE, '').trim();
    if (next === s) break;
    s = next;
  }
  s = s.replace(/[,:;\-_\/]+$/g, '').trim();
  s = s.replace(/\bSimens\b/gi, 'Siemens');
  s = s.replace(/\b(VFD|HMI)(\d)/gi, '$1 $2');
  s = s.replace(/\s+/g, ' ');
  return s || String(raw || '').trim();
}

function opcUaSubDeviceKey(label) {
  return String(label || '')
    .toLowerCase()
    .replace(/\bsimens\b/g, 'siemens')
    .replace(/([a-z])(\d)/g, '$1 $2')
    .replace(/(\d)([a-z])/g, '$1 $2')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function buildOpcUaSubDeviceIndex(entries, getName) {
  // Peel a single shared channel container (e.g. KEPServerEX Channel1 / DeviceX / Tag) if every entry shares it.
  const partsList = entries.map(entry => opcUaSplitContentParts(getName(entry)));
  const nonEmpty = partsList.filter(p => p.length >= 2);
  let peelSharedRoot = false;
  if (nonEmpty.length >= 2 && nonEmpty.every(p => p.length >= 3)) {
    const firstRoot = nonEmpty[0][0].toLowerCase();
    if (nonEmpty.every(p => p[0].toLowerCase() === firstRoot)) {
      peelSharedRoot = true;
    }
  }

  const labelByKey = new Map();
  const countByKey = new Map();
  const resolved = entries.map((entry, idx) => {
    const rawParts = partsList[idx];
    const parts = peelSharedRoot && rawParts.length >= 3 ? rawParts.slice(1) : rawParts;
    const rawName = String(getName(entry) || '').trim();
    const leaf = parts.length ? parts[parts.length - 1] : rawName;

    let label = '';
    const leafMatch = leaf.match(OPCUA_LEAF_DEVICE_RE);
    if (leafMatch) {
      label = cleanOpcUaSubDeviceLabel(leafMatch[1]);
    } else if (parts.length >= 2) {
      label = cleanOpcUaSubDeviceLabel(parts[0]);
    }
    const key = label ? opcUaSubDeviceKey(label) : '';
    if (!key) return { key: '', label: '' };

    const prev = labelByKey.get(key);
    if (!prev || label.length > prev.length) {
      labelByKey.set(key, label);
    }
    countByKey.set(key, (countByKey.get(key) || 0) + 1);
    return { key, label };
  });

  const groups = [...labelByKey.entries()]
    .map(([key, label]) => ({ key, label, count: countByKey.get(key) || 0 }))
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: 'base' }));

  const items = resolved.map(r => (r.key ? { key: r.key, label: labelByKey.get(r.key) || r.label } : { key: '', label: '' }));
  return { groups, items };
}

function buildOpcUaDiscoveredDeviceGroups(nodes, fallbackName = 'OPC UA Device') {
  const validNodes = (Array.isArray(nodes) ? nodes : []).filter(n => n && n.nodeId && !n.isArray);
  if (!validNodes.length) return [];
  const { groups, items } = buildOpcUaSubDeviceIndex(validNodes, n => n.displayName || n.nodeId);
  if (groups.length < 2) {
    const cleanName = String(fallbackName || groups[0]?.label || 'OPC UA Device').trim().slice(0, 80) || 'OPC UA Device';
    return [{
      key: 'single_device',
      name: cleanName,
      nodes: validNodes,
      selected: true,
    }];
  }
  const byKey = new Map();
  const ungrouped = [];
  validNodes.forEach((n, idx) => {
    const g = items[idx];
    if (!g.key) {
      ungrouped.push(n);
      return;
    }
    if (!byKey.has(g.key)) byKey.set(g.key, []);
    byKey.get(g.key).push(n);
  });
  const result = groups.map(g => ({
    key: g.key,
    name: g.label.slice(0, 80),
    nodes: byKey.get(g.key) || [],
    selected: true,
  }));
  if (ungrouped.length) {
    result.push({
      key: '__other__',
      name: `${String(fallbackName || 'OPC UA').trim().slice(0, 68)} (Other)`,
      nodes: ungrouped,
      selected: true,
    });
  }
  return result;
}

function buildOpcUaRealTagName(deviceName, displayName, usedTags) {
  const devPrefix = String(deviceName || 'Device')
    .replace(/[^A-Za-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'Device';
  const leafRaw = String(displayName || 'Tag').split(' / ').pop() || 'Tag';
  // Strip redundant leading device name prefix from leaf when it leaves a meaningful signal name
  const devTokens = String(deviceName || '').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  let leafTrimmed = leafRaw.trim();
  if (devTokens) {
    const stripped = leafTrimmed.replace(new RegExp(`^${devTokens}[\\s,:\\-_\\/]*`, 'i'), '').trim();
    if (stripped && /[A-Za-z]/.test(stripped)) {
      leafTrimmed = stripped;
    }
  }
  const leafSlug = leafTrimmed
    .replace(/[^A-Za-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'Tag';
  const base = `${devPrefix}.${leafSlug}`.slice(0, 145);
  let candidate = base;
  let seq = 2;
  while (usedTags.has(candidate)) {
    candidate = `${base}_${seq++}`.slice(0, 158);
  }
  usedTags.add(candidate);
  return candidate;
}

function findMatchingExistingOpcUaDevice(name, endpointUrl, existingDevices) {
  const targetKey = opcUaSubDeviceKey(name);
  const targetUrl = String(endpointUrl || '').trim().toLowerCase();
  return existingDevices.find(d =>
    isOpcUa(d.protocol)
    && formatOpcUaUrl(d).trim().toLowerCase() === targetUrl
    && opcUaSubDeviceKey(d.name) === targetKey
  ) || null;
}

function renderOpcUaDeviceDiscoveryHtml(dev) {
  if (!isOpcUa(dev?.protocol)) return '';
  const disc = commUi.opcUaDiscover || {};
  const currentUrl = String(formatOpcUaUrl(dev) || '').trim();
  const hasResultsForUrl = Boolean(currentUrl) && disc.endpointKey === currentUrl && Array.isArray(disc.devices) && disc.devices.length > 0;
  const qLow = String(disc.search || '').trim().toLowerCase();
  const visibleDevices = hasResultsForUrl
    ? disc.devices.filter(d => !qLow || d.name.toLowerCase().includes(qLow) || d.nodes.some(n => String(n.displayName || '').toLowerCase().includes(qLow)))
    : [];
  const selectedDevices = hasResultsForUrl ? disc.devices.filter(d => d.selected) : [];
  const selectedTagTotal = selectedDevices.reduce((sum, d) => sum + d.nodes.length, 0);
  const allTagTotal = hasResultsForUrl ? disc.devices.reduce((sum, d) => sum + d.nodes.length, 0) : 0;

  const isSavedEmptyGateway = commUi.config.devices.some(d => d.id === dev.id)
    && commUi.config.mappings.filter(m => m.deviceId === dev.id).length === 0
    && hasResultsForUrl && disc.devices.length >= 2;

  return `
    <div style="margin:10px 0 12px 0;padding:10px 12px;border:1px solid var(--flow-cyan-border);background:var(--bg-elevated);border-radius:4px;">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
        <div>
          <strong style="font-size:12px;color:var(--text-primary);">Discover &amp; Add Separate OPC UA Devices</strong>
          <div style="font-size:10.5px;color:var(--text-secondary);margin-top:2px;">
            Scan <code id="commOpcDiscUrlPreview">${escHtml(currentUrl || 'Enter OPC UA endpoint URL above')}</code> to add each PLC / VFD / HMI / Meter as its own real device with registered real tags (usable in Alarms, Trends, Studio &amp; Reports). Multiple devices on the same URL share 1 OPC UA session automatically.
          </div>
        </div>
        <button type="button" class="btn sm primary" id="commDiscoverOpcDevicesBtn" ${disc.loading || commUi.busy ? 'disabled' : ''}>
          ${disc.loading ? 'Scanning OPC UA…' : 'Discover OPC UA Devices'}
        </button>
      </div>

      ${disc.error && disc.endpointKey === currentUrl ? `
        <div style="margin-top:8px;padding:6px 8px;border:1px solid var(--alarm-crit-border);color:var(--alarm-crit);font-size:11px;">
          ${escHtml(disc.error)}
        </div>` : ''}

      ${hasResultsForUrl ? `
        <div style="margin-top:10px;border-top:1px solid var(--border-hairline);padding-top:8px;">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
            <span class="chip ok num">${disc.devices.length} Device${disc.devices.length === 1 ? '' : 's'} · ${allTagTotal.toLocaleString()} Real Tags</span>
            <span class="chip cyan num" id="commOpcDiscSelectedChip">Selected: ${selectedDevices.length} device${selectedDevices.length === 1 ? '' : 's'} · ${selectedTagTotal.toLocaleString()} tags</span>
            <input class="input" id="commOpcDiscSearch" type="text" value="${escHtml(disc.search || '')}" placeholder="Filter discovered devices (e.g. VFD, PLC, HMI, PAC)…" style="flex:1;min-width:180px;height:26px;font-size:11px;" />
            <button type="button" class="btn sm" id="commOpcDiscSelectAllBtn">Select all</button>
            <button type="button" class="btn sm" id="commOpcDiscSelectNoneBtn">Select none</button>
          </div>

          <div class="table-wrap" style="max-height:250px;overflow:auto;border:1px solid var(--border-hairline);">
            <table class="data-table compact">
              <thead>
                <tr>
                  <th style="width:32px;text-align:center;">Add</th>
                  <th>Device Name (editable)</th>
                  <th style="width:80px;">Real Tags</th>
                  <th style="width:80px;">Writable</th>
                  <th>Sample Tags</th>
                </tr>
              </thead>
              <tbody id="commOpcDiscBody">
                ${visibleDevices.map(d => {
                  const rwCount = d.nodes.filter(n => n.access === 'read-write').length;
                  const already = findMatchingExistingOpcUaDevice(d.name, currentUrl, commUi.config.devices);
                  const sampleNames = d.nodes.slice(0, 3).map(n => String(n.displayName || n.nodeId).split(' / ').pop()).join(', ');
                  return `<tr>
                    <td style="text-align:center;"><input type="checkbox" data-opc-disc-toggle="${escHtml(d.key)}" ${d.selected ? 'checked' : ''} /></td>
                    <td>
                      <div style="display:flex;align-items:center;gap:6px;">
                        <input class="input" data-opc-disc-name="${escHtml(d.key)}" type="text" value="${escHtml(d.name)}" style="height:24px;font-size:11px;min-width:160px;flex:1;" />
                        ${already ? '<span class="chip ok" style="font-size:9.5px;">Update existing</span>' : ''}
                      </div>
                    </td>
                    <td class="num" style="font-size:11px;"><strong>${d.nodes.length}</strong></td>
                    <td class="num" style="font-size:11px;">${rwCount > 0 ? `<span class="chip ok">${rwCount} R/W</span>` : '<span class="chip cyan">Read</span>'}</td>
                    <td style="font-size:10px;color:var(--text-muted);">${escHtml(sampleNames)}${d.nodes.length > 3 ? ` (+${d.nodes.length - 3} more)` : ''}</td>
                  </tr>`;
                }).join('') || '<tr><td colspan="5" style="text-align:center;color:var(--text-muted);padding:12px;">No discovered devices match the filter.</td></tr>'}
              </tbody>
            </table>
          </div>

          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-top:8px;">
            ${isSavedEmptyGateway ? `
              <label style="display:flex;align-items:center;gap:6px;font-size:11px;color:var(--text-secondary);cursor:pointer;">
                <input type="checkbox" id="commOpcDiscReplaceEmptyCb" ${disc.replaceEmptyGateway !== false ? 'checked' : ''} />
                Remove empty 0-tag placeholder device ("${escHtml(dev.name)}")
              </label>` : '<span></span>'}
            <button type="button" class="btn primary" id="commImportOpcDevicesBtn" ${!selectedDevices.length || commUi.busy ? 'disabled' : ''}>
              Add Selected as Separate Devices (${selectedDevices.length} device${selectedDevices.length === 1 ? '' : 's'} · ${selectedTagTotal.toLocaleString()} real tags)
            </button>
          </div>
        </div>` : ''}
    </div>`;
}

function renderOpcUaBrowsedNodeOptionsHtml(nodes) {
  const { groups, items } = buildOpcUaSubDeviceIndex(nodes, n => n.displayName || n.nodeId);
  if (groups.length < 2) {
    return nodes.map(n => `<option value="${escHtml(n.nodeId)}">${escHtml(n.displayName)} (${escHtml(n.nodeId)} · ${escHtml(n.dataType)})</option>`).join('');
  }
  const byGroup = new Map();
  const ungrouped = [];
  nodes.forEach((n, idx) => {
    const g = items[idx];
    if (!g.key) {
      ungrouped.push(n);
      return;
    }
    if (!byGroup.has(g.key)) byGroup.set(g.key, []);
    byGroup.get(g.key).push(n);
  });
  let html = groups.map(g => {
    const list = byGroup.get(g.key) || [];
    return `<optgroup label="${escHtml(`${g.label} (${list.length})`)}">${list.map(n => {
      const shortName = String(n.displayName || n.nodeId).split(' / ').pop() || n.displayName || n.nodeId;
      return `<option value="${escHtml(n.nodeId)}">${escHtml(shortName)} (${escHtml(n.nodeId)} · ${escHtml(n.dataType)})</option>`;
    }).join('')}</optgroup>`;
  }).join('');
  if (ungrouped.length) {
    html += `<optgroup label="Other Nodes (${ungrouped.length})">${ungrouped.map(n => `<option value="${escHtml(n.nodeId)}">${escHtml(n.displayName)} (${escHtml(n.nodeId)} · ${escHtml(n.dataType)})</option>`).join('')}</optgroup>`;
  }
  return html;
}

function getAllMonitorRows() {
  const rows = [];
  const mappings = commUi.config.mappings || [];
  for (const m of mappings) {
    rows.push({ kind: 'mapping', deviceId: m.deviceId, mapping: m });
  }
  const snapDevices = commUi.snapshot?.devices || [];
  for (const devSt of snapDevices) {
    if (!Array.isArray(devSt.published) || !devSt.published.length) continue;
    const dev = commUi.config.devices.find(d => d.id === devSt.id);
    const devMappings = mappings.filter(m => m.deviceId === devSt.id);
    const opcNodes = [];
    for (const node of devSt.published) {
      if (node.mappingIds?.length) continue;
      if (dev?.protocol === 'mqtt' && devMappings.some(m => m.topic === node.topic && m.pathFormat === 'pointer' && m.path === node.path)) continue;
      const row = { kind: 'published', deviceId: devSt.id, node, devSt, subDeviceKey: '', subDeviceLabel: '' };
      rows.push(row);
      if (isOpcUa(dev?.protocol)) opcNodes.push(row);
    }
    if (opcNodes.length) {
      const { groups, items } = buildOpcUaSubDeviceIndex(opcNodes, r => r.node.name || r.node.nodeId);
      if (groups.length >= 2) {
        opcNodes.forEach((row, idx) => {
          row.subDeviceKey = items[idx].key;
          row.subDeviceLabel = items[idx].label;
        });
      }
    }
  }
  return rows;
}

function getMonitorSubDeviceGroups(allRows) {
  resolveActiveMonitorDevice();
  const source = allRows || getAllMonitorRows();
  const counts = new Map();
  const labels = new Map();
  for (const item of source) {
    if (commUi.monitorDeviceId !== 'all' && item.deviceId !== commUi.monitorDeviceId) continue;
    if (!item.subDeviceKey) continue;
    counts.set(item.subDeviceKey, (counts.get(item.subDeviceKey) || 0) + 1);
    if (!labels.has(item.subDeviceKey)) labels.set(item.subDeviceKey, item.subDeviceLabel);
  }
  const groups = [...counts.entries()]
    .map(([key, count]) => ({ key, label: labels.get(key) || key, count }))
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: 'base' }));
  return groups.length >= 2 ? groups : [];
}

function renderMonitorGroupSelectHtml(groups) {
  if (!groups || groups.length < 2) return '';
  if (commUi.monitorGroup !== 'all' && !groups.some(g => g.key === commUi.monitorGroup)) {
    commUi.monitorGroup = 'all';
  }
  return `
    <select class="tb-select" id="commMonitorGroupSel" style="width:auto;min-width:210px;max-width:280px;" title="Filter individual PLC / VFD / HMI / Meter sub-devices">
      <option value="all" ${commUi.monitorGroup === 'all' ? 'selected' : ''}>All Sub-Devices (${groups.length})</option>
      ${groups.map(g => `<option value="${escHtml(g.key)}" ${commUi.monitorGroup === g.key ? 'selected' : ''}>${escHtml(g.label)} (${g.count})</option>`).join('')}
    </select>`;
}

function getFilteredMonitorRows(allRows) {
  resolveActiveMonitorDevice();
  const qLow = (commUi.monitorQ || '').trim().toLowerCase();
  const all = allRows || getAllMonitorRows();
  const groups = getMonitorSubDeviceGroups(all);
  const activeGroup = commUi.monitorGroup !== 'all' && groups.some(g => g.key === commUi.monitorGroup)
    ? commUi.monitorGroup
    : 'all';
  return all.filter(item => {
    if (commUi.monitorDeviceId !== 'all' && item.deviceId !== commUi.monitorDeviceId) return false;
    if (activeGroup !== 'all' && item.subDeviceKey !== activeGroup) return false;
    if (qLow) {
      const dev = commUi.config.devices.find(d => d.id === item.deviceId);
      if (item.kind === 'mapping') {
        const m = item.mapping;
        const hay = `${m.displayName || ''} ${m.tag} ${m.area || ''} ${m.address ?? ''} ${m.type || ''} ${dev?.name || ''}`.toLowerCase();
        if (!hay.includes(qLow)) return false;
      } else {
        const n = item.node;
        const hay = `${item.subDeviceLabel || ''} ${n.name || ''} ${n.nodeId || ''} ${n.topic || ''} ${n.path || ''} ${n.type || ''} ${dev?.name || ''}`.toLowerCase();
        if (!hay.includes(qLow)) return false;
      }
    }
    return true;
  });
}

function formatLiveValue(val, unit = '') {
  if (val === undefined) return '—';
  if (val === null) return 'No value';
  if (Array.isArray(val) || (typeof val === 'object')) {
    try { return JSON.stringify(val); } catch { return String(val); }
  }
  return `${val}${unit ? ' ' + unit : ''}`;
}

function renderMonitorPagerHtml(filteredLen) {
  const totalPages = Math.max(1, Math.ceil(filteredLen / commUi.monitorPageSize));
  if (commUi.monitorPage > totalPages) commUi.monitorPage = totalPages;
  if (commUi.monitorPage < 1) commUi.monitorPage = 1;
  if (totalPages <= 1) return '';
  return `
    <button type="button" class="btn sm" id="commMonPrevBtn" ${commUi.monitorPage <= 1 ? 'disabled' : ''}>← Prev</button>
    <span class="num" style="font-size:11px;color:var(--text-secondary);">Page ${commUi.monitorPage} / ${totalPages}</span>
    <button type="button" class="btn sm" id="commMonNextBtn" ${commUi.monitorPage >= totalPages ? 'disabled' : ''}>Next →</button>`;
}

function renderMonitorDiscoveryWarningsHtml() {
  resolveActiveMonitorDevice();
  const snapDevices = commUi.snapshot?.devices || [];
  const warnings = [];
  for (const devSt of snapDevices) {
    if (commUi.monitorDeviceId !== 'all' && devSt.id !== commUi.monitorDeviceId) continue;
    if (Array.isArray(devSt.discoveryWarnings)) {
      for (const w of devSt.discoveryWarnings) warnings.push(w);
    }
  }
  if (!warnings.length) return '';
  return `<div class="tia-alert-banner warn" style="margin:0 0 6px 0;padding:5px 8px;">${warnings.map(w => `<div style="display:flex;align-items:center;gap:5px;">${winccIcon('warning', 13, 'tia-icon-warn')}<span>${escHtml(w)}</span></div>`).join('')}</div>`;
}

function renderMonitorWriteStatusHtml() {
  const b = commUi.lastWriteBanner;
  if (!b) return '';
  const bannerCls = b.ok ? 'ok' : 'crit';
  const chipCls = b.ok ? 'ok' : 'crit';
  return `<div class="tia-alert-banner ${bannerCls}" style="margin:0 0 6px 0;padding:5px 8px;">
    <div style="display:flex;align-items:center;gap:8px;min-width:0;flex-wrap:wrap;">
      <span class="tia-badge ${chipCls}">${escHtml(b.label)}</span>
      <span class="num" style="color:#1b222c;word-break:break-word;">${escHtml(b.detail)}</span>
    </div>
    <button type="button" class="tia-btn sm" data-clear-write-banner="1" title="Dismiss">${winccIcon('close', 12)}</button>
  </div>`;
}

function buildMonitorPageRowModels() {
  const tags = commUi.snapshot?.tags || {};
  const snapDevices = commUi.snapshot?.devices || [];
  const allRows = getAllMonitorRows();
  const filtered = getFilteredMonitorRows(allRows);
  if (!filtered.length) return { allRows, filtered, pageModels: [] };

  const totalPages = Math.max(1, Math.ceil(filtered.length / commUi.monitorPageSize));
  if (commUi.monitorPage > totalPages) commUi.monitorPage = totalPages;
  if (commUi.monitorPage < 1) commUi.monitorPage = 1;
  const start = (commUi.monitorPage - 1) * commUi.monitorPageSize;
  const pageRows = filtered.slice(start, start + commUi.monitorPageSize);

  const pageModels = pageRows.map((item, rowIdx) => {
    const dev = commUi.config.devices.find(d => d.id === item.deviceId);
    const devSt = snapDevices.find(x => x.id === item.deviceId);

    if (item.kind === 'mapping') {
      const m = item.mapping;
      const rowKey = `m:${m.id}`;
      const opcPoint = isOpcUa(dev?.protocol)
        ? (devSt?.published || []).find(p => Array.isArray(p.mappingIds) && p.mappingIds.includes(m.id))
        : null;
      const sample = tags[m.tag] || { value: undefined, quality: 'disconnected', timestamp: 0 };
      const isRawTcpRow = dev?.protocol === 'raw-tcp';
      const isWriteOnlyRow = (m.access || 'read') === 'write';
      const q = isRawTcpRow && isWriteOnlyRow ? 'write-only' : (sample.quality || 'disconnected');
      const qCls = q === 'good' ? 'ok' : (q === 'bad' ? 'crit' : (q === 'stale' || q === 'waiting' ? 'warn' : ''));
      const valStr = isWriteOnlyRow ? '—' : formatLiveValue(sample.value, m.unit || '');
      const lastSentHtml = isRawTcpRow && sample.lastSent
        ? `<div style="font-size:10px;font-weight:400;color:var(--text-secondary);">Last sent: ${escHtml(String(sample.lastSent.value))} · ${escHtml(new Date(sample.lastSent.timestamp).toTimeString().slice(0, 8))}</div>`
        : '';
      const tsStr = sample.timestamp ? new Date(sample.timestamp).toTimeString().slice(0, 8) : '—';
      const effAccess = opcPoint ? opcPoint.access : (m.access || 'read');
      const isWritable = effAccess === 'write' || effAccess === 'read-write';
      const rawWriteSupported = !isRawTcpRow || (Boolean(m.streamWrite) && m.writeEnabled === true && m.enabled !== false);
      const isWriting = commUi.writingKeys.has(rowKey);
      const canWriteNow = isWritable && rawWriteSupported && devSt?.state === 'connected' && Boolean(devSt?.writeToken);
      return {
        kind: 'mapping',
        rowKey,
        item,
        dev,
        devSt,
        m,
        effAccess,
        isWritable,
        isWriting,
        canWriteNow,
        q,
        qCls,
        valStr,
        lastSentHtml,
        errText: sample.error || '',
        tsStr,
        currentValue: sample.value,
        nodeType: String(m.type || 'number').toLowerCase(),
        isArray: false,
      };
    }

    const node = item.node;
    const rowKey = `p:${item.deviceId}:${node.nodeId || `${node.topic || ''}::${node.path || ''}`}`;
    const access = node.access || (dev?.protocol === 'bacnet-mstp' ? 'unavailable' : 'read');
    const isWritable = (access === 'write' || access === 'read-write') && (node.writeEnabled !== false) && (isOpcUa(dev?.protocol) || ['bacnet-mstp', 'dnp3-tcp', 'dnp3-serial', 'ethernet-ip'].includes(dev?.protocol));
    const isWriting = commUi.writingKeys.has(rowKey);
    const canWriteNow = isWritable && devSt?.state === 'connected' && Boolean(devSt?.writeToken);
    const q = access === 'write' ? 'write-only' : (node.quality || 'waiting');
    const qCls = q === 'good' ? 'ok' : (q === 'bad' ? 'crit' : (q === 'stale' || q === 'waiting' ? 'warn' : ''));
    const valStr = access === 'write' ? '—' : formatLiveValue(node.value);
    const tsStr = node.timestamp ? new Date(node.timestamp).toTimeString().slice(0, 8) : '—';
    const pubKey = `pub_${start + rowIdx}`;
    const nodeType = String(node.type || 'number').toLowerCase();
    return {
      kind: 'published',
      rowKey,
      pubKey,
      item,
      dev,
      devSt,
      node,
      effAccess: access,
      isWritable,
      isWriting,
      canWriteNow,
      q,
      qCls,
      valStr,
      lastSentHtml: '',
      errText: node.error || '',
      tsStr,
      currentValue: node.value,
      nodeType,
      isArray: Boolean(node.isArray),
    };
  });

  return { allRows, filtered, pageModels };
}

function renderMonitorRowWriteCellHtml(row) {
  if (!row.isWritable) {
    return '<span style="color:var(--text-muted);font-size:10.5px;">Read only</span>';
  }
  const disabledAttr = (!row.canWriteNow || row.isWriting) ? 'disabled' : '';
  const btnLabel = row.isWriting ? 'Writing…' : 'Write';
  if (row.kind === 'mapping') {
    const m = row.m;
    if (row.nodeType === 'boolean') {
      const preferFalse = row.currentValue === true;
      return `
        <div style="display:flex;gap:4px;align-items:center;">
          <select class="tb-select" data-write-val="${escHtml(m.id)}" style="width:92px;height:24px;font-size:11px;" ${disabledAttr}>
            <option value="true" ${preferFalse ? '' : 'selected'}>TRUE (1)</option>
            <option value="false" ${preferFalse ? 'selected' : ''}>FALSE (0)</option>
          </select>
          <button type="button" class="btn sm primary" data-exec-write="${escHtml(m.id)}" data-row-key="${escHtml(row.rowKey)}" data-dev-id="${escHtml(m.deviceId)}" ${disabledAttr}>${btnLabel}</button>
        </div>`;
    }
    return `
      <div style="display:flex;gap:4px;align-items:center;">
        <input class="input num" data-write-val="${escHtml(m.id)}" type="${row.nodeType === 'string' ? 'text' : 'number'}" step="any" placeholder="New value" style="width:105px;height:24px;font-size:11px;" ${disabledAttr} />
        <button type="button" class="btn sm primary" data-exec-write="${escHtml(m.id)}" data-row-key="${escHtml(row.rowKey)}" data-dev-id="${escHtml(m.deviceId)}" ${disabledAttr}>${btnLabel}</button>
      </div>`;
  }

  const node = row.node;
  if (row.nodeType === 'boolean' && !row.isArray) {
    const preferFalse = row.currentValue === true;
    return `
      <div style="display:flex;gap:4px;align-items:center;">
        <select class="tb-select" data-pub-write-val="${escHtml(row.pubKey)}" style="width:92px;height:24px;font-size:11px;" ${disabledAttr}>
          <option value="true" ${preferFalse ? '' : 'selected'}>TRUE (1)</option>
          <option value="false" ${preferFalse ? 'selected' : ''}>FALSE (0)</option>
        </select>
        <button type="button" class="btn sm primary" data-exec-pub-write="${escHtml(row.pubKey)}" data-row-key="${escHtml(row.rowKey)}" data-dev-id="${escHtml(row.item.deviceId)}" data-node-id="${escHtml(node.nodeId)}" data-node-type="${escHtml(row.nodeType)}" data-is-array="0" ${disabledAttr}>${btnLabel}</button>
      </div>`;
  }
  const isText = row.nodeType === 'string' || row.isArray;
  return `
    <div style="display:flex;gap:4px;align-items:center;">
      <input class="input num" data-pub-write-val="${escHtml(row.pubKey)}" type="${isText ? 'text' : 'number'}" step="any" placeholder="${row.isArray ? '[0, 1]' : 'New value'}" style="width:105px;height:24px;font-size:11px;" ${disabledAttr} />
      <button type="button" class="btn sm primary" data-exec-pub-write="${escHtml(row.pubKey)}" data-row-key="${escHtml(row.rowKey)}" data-dev-id="${escHtml(row.item.deviceId)}" data-node-id="${escHtml(node.nodeId)}" data-node-type="${escHtml(row.nodeType)}" data-is-array="${row.isArray ? '1' : '0'}" ${disabledAttr}>${btnLabel}</button>
    </div>`;
}

function renderMonitorTagsRowsHtml(precomputed) {
  const { allRows, filtered, pageModels } = precomputed || buildMonitorPageRowModels();
  const snapDevices = commUi.snapshot?.devices || [];

  if (!filtered.length) {
    const selectedDev = resolveActiveMonitorDevice();
    const selectedSt = selectedDev ? snapDevices.find(x => x.id === selectedDev.id) : null;
    if (selectedDev && (isOpcUa(selectedDev.protocol) || ['bacnet-mstp', 'dnp3-tcp', 'dnp3-serial', 'ethernet-ip'].includes(selectedDev.protocol))) {
      if (selectedSt?.state === 'connecting') {
        return '<tr><td colspan="7" style="text-align:center;color:var(--flow-cyan);padding:16px;">Connecting and browsing live nodes from device…</td></tr>';
      }
      if (selectedSt?.state === 'connected') {
        return '<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:16px;">Connected — waiting for discovered nodes / telemetry from device…</td></tr>';
      }
      const protoNoun = isOpcUa(selectedDev.protocol) ? 'OPC UA nodes'
        : selectedDev.protocol === 'bacnet-mstp' ? 'BACnet objects'
        : selectedDev.protocol === 'ethernet-ip' ? 'EtherNet/IP tags'
        : 'DNP3 points';
      return `<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:16px;">Click <strong>Connect</strong> above on <strong>${escHtml(selectedDev.name)}</strong> to auto-discover live ${protoNoun}, or register specific tags in <strong>Tags &amp; Mappings</strong>.</td></tr>`;
    }
    if (selectedDev && !String(commUi.monitorQ || '').trim()) {
      return `<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:16px;">No tags registered for <strong>${escHtml(selectedDev.name)}</strong> yet. Click <strong>All Device Tags</strong> to view all devices, or add tags in <strong>Tags &amp; Mappings</strong>.</td></tr>`;
    }
    if (!allRows.length) {
      return '<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:16px;">No tags registered yet. Select a Catalog Model in <strong>Devices &amp; Connections</strong> and click <strong>Save device</strong> to auto-load all DB registers, or click <strong>Connect</strong> on an OPC UA / BACnet / MQTT device to auto-discover live nodes.</td></tr>';
    }
    return '<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:16px;">No register tags match the current filter.</td></tr>';
  }

  return pageModels.map(row => {
    const writeCell = renderMonitorRowWriteCellHtml(row);
    const qualHtml = `<span class="chip ${row.qCls}">${escHtml(row.q)}</span>${row.errText ? `<div style="font-size:9.5px;color:var(--alarm-crit);">${escHtml(row.errText)}</div>` : ''}`;
    if (row.kind === 'mapping') {
      const m = row.m;
      return `<tr data-row-key="${escHtml(row.rowKey)}" data-writable="${row.isWritable ? '1' : '0'}">
        <td>
          <strong>${escHtml(m.displayName || m.tag)}</strong>
          <div class="num" style="font-size:10px;color:var(--text-muted);">${escHtml(m.tag)} · ${escHtml(formatMappingAddress(m, row.dev))}</div>
        </td>
        <td style="font-size:11px;">${escHtml(row.dev?.name || m.deviceId)}</td>
        <td data-cell="access"><span class="chip ${row.isWritable ? 'ok' : 'cyan'}">${escHtml(row.effAccess)}</span></td>
        <td data-cell="val" class="num" style="font-size:13px;font-weight:700;color:var(--flow-cyan);">${escHtml(row.valStr)}${row.lastSentHtml}</td>
        <td data-cell="qual">${qualHtml}</td>
        <td data-cell="ts" class="num" style="font-size:10.5px;">${escHtml(row.tsStr)}</td>
        <td data-cell="write">${writeCell}</td>
      </tr>`;
    }

    const node = row.node;
    const subtitle = node.topic
      ? `${node.topic}${node.path ? ` → ${node.path}` : ''}`
      : `${node.nodeId}${node.type ? ` · ${node.type}${node.isArray ? '[]' : ''}` : ''}`;

    const useFieldBtnHtml = !isStandaloneEnforced() && row.dev?.protocol === 'mqtt' && node.type
      ? `<div style="margin-top:4px;"><button type="button" class="btn sm" data-mqtt-use-field="1" data-dev-id="${escHtml(row.item.deviceId)}" data-topic="${escHtml(node.topic || '')}" data-path="${escHtml(node.path || '')}" data-name="${escHtml(node.name || '')}" data-type="${escHtml(node.type)}">Use field as tag</button></div>`
      : '';

    return `<tr data-row-key="${escHtml(row.rowKey)}" data-writable="${row.isWritable ? '1' : '0'}">
      <td>
        <strong>${escHtml(node.name || node.nodeId)}</strong>
        <div class="num" style="font-size:10px;color:var(--text-muted);">${escHtml(subtitle)}</div>
        ${useFieldBtnHtml}
      </td>
      <td style="font-size:11px;">${row.item.subDeviceLabel
        ? `<div><strong>${escHtml(row.item.subDeviceLabel)}</strong></div><div style="font-size:9.5px;color:var(--text-muted);">${escHtml(row.dev?.name || row.item.deviceId)}</div>`
        : escHtml(row.dev?.name || row.item.deviceId)}</td>
      <td data-cell="access"><span class="chip ${row.isWritable ? 'ok' : 'cyan'}">${escHtml(row.effAccess)}</span></td>
      <td data-cell="val" class="num" style="font-size:13px;font-weight:700;color:var(--flow-cyan);">${escHtml(row.valStr)}</td>
      <td data-cell="qual">${qualHtml}</td>
      <td data-cell="ts" class="num" style="font-size:10.5px;">${escHtml(row.tsStr)}</td>
      <td data-cell="write">${writeCell}</td>
    </tr>`;
  }).join('');
}

function patchMonitorTagsBody(pane, precomputed) {
  const tbody = pane.querySelector('#commMonitorTagsBody');
  if (!tbody) return;
  const computed = precomputed || buildMonitorPageRowModels();
  const { pageModels } = computed;
  const existingTrs = Array.from(tbody.querySelectorAll(':scope > tr[data-row-key]'));

  if (!pageModels.length) {
    const nextHtml = renderMonitorTagsRowsHtml(computed);
    if (existingTrs.length || tbody.innerHTML !== nextHtml) {
      tbody.innerHTML = nextHtml;
    }
    return;
  }

  const sameRows = existingTrs.length === pageModels.length
    && existingTrs.every((tr, idx) => tr.dataset.rowKey === pageModels[idx].rowKey);

  if (!sameRows) {
    tbody.innerHTML = renderMonitorTagsRowsHtml(computed);
    return;
  }

  // Patch live cells in-place without replacing inputs, selects, or Write buttons.
  for (let i = 0; i < pageModels.length; i++) {
    const row = pageModels[i];
    const tr = existingTrs[i];

    const accessTd = tr.querySelector('td[data-cell="access"]');
    if (accessTd) {
      const nextAccessHtml = `<span class="chip ${row.isWritable ? 'ok' : 'cyan'}">${escHtml(row.effAccess)}</span>`;
      if (accessTd.innerHTML !== nextAccessHtml) accessTd.innerHTML = nextAccessHtml;
    }

    const valTd = tr.querySelector('td[data-cell="val"]');
    if (valTd) {
      const nextValHtml = `${escHtml(row.valStr)}${row.lastSentHtml}`;
      if (valTd.innerHTML !== nextValHtml) valTd.innerHTML = nextValHtml;
    }

    const qualTd = tr.querySelector('td[data-cell="qual"]');
    if (qualTd) {
      const nextQualHtml = `<span class="chip ${row.qCls}">${escHtml(row.q)}</span>${row.errText ? `<div style="font-size:9.5px;color:var(--alarm-crit);">${escHtml(row.errText)}</div>` : ''}`;
      if (qualTd.innerHTML !== nextQualHtml) qualTd.innerHTML = nextQualHtml;
    }

    const tsTd = tr.querySelector('td[data-cell="ts"]');
    if (tsTd && tsTd.textContent !== row.tsStr) {
      tsTd.textContent = row.tsStr;
    }

    const writeTd = tr.querySelector('td[data-cell="write"]');
    if (writeTd) {
      const wantWritable = row.isWritable ? '1' : '0';
      if (tr.dataset.writable !== wantWritable) {
        tr.dataset.writable = wantWritable;
        writeTd.innerHTML = renderMonitorRowWriteCellHtml(row);
      } else if (row.isWritable) {
        const shouldDisable = !row.canWriteNow || row.isWriting;
        const valCtrl = writeTd.querySelector('[data-write-val], [data-pub-write-val]');
        const btn = writeTd.querySelector('[data-exec-write], [data-exec-pub-write]');
        if (valCtrl && document.activeElement !== valCtrl && valCtrl.disabled !== shouldDisable) {
          valCtrl.disabled = shouldDisable;
        }
        if (btn) {
          if (btn.disabled !== shouldDisable) btn.disabled = shouldDisable;
          const wantLabel = row.isWriting ? 'Writing…' : 'Write';
          if (btn.textContent !== wantLabel) btn.textContent = wantLabel;
        }
      }
    }
  }
}

function isValidMqttPublishTopic(topic) {
  return typeof topic === 'string' && topic.length > 0 && topic.length <= 512 && !/[+#\u0000-\u001f]/u.test(topic);
}

function getMqttDraft(device) {
  if (!device) return { topic: '', message: '', sending: false, sent: '', error: '' };
  if (!commUi.mqttDrafts[device.id]) {
    const firstMappedTopic = (commUi.config.mappings || []).find(m => m.deviceId === device.id && m.topic)?.topic || '';
    const candidate = device.topic || firstMappedTopic || '';
    const initialTopic = /[+#]/.test(candidate) ? '' : candidate;
    commUi.mqttDrafts[device.id] = {
      topic: initialTopic,
      message: '',
      sending: false,
      sent: '',
      error: '',
    };
  }
  return commUi.mqttDrafts[device.id];
}

function getActiveMqttPublishTarget() {
  resolveActiveMonitorDevice();
  const allDevices = commUi.config.devices || [];
  const snapDevices = commUi.snapshot?.devices || [];
  const mqttDevices = allDevices.filter(d => {
    if (d.protocol !== 'mqtt') return false;
    if (commUi.monitorDeviceId !== 'all' && d.id !== commUi.monitorDeviceId) return false;
    return true;
  });
  if (!mqttDevices.length) return null;

  let device = mqttDevices.find(d => d.id === commUi.mqttPublishDeviceId);
  if (!device) {
    device = mqttDevices.find(d => snapDevices.some(s => s.id === d.id && s.state === 'connected')) || mqttDevices[0];
  }
  commUi.mqttPublishDeviceId = device.id;
  const devSt = snapDevices.find(s => s.id === device.id) || { state: 'disconnected', desired: false };
  const draft = getMqttDraft(device);
  return { device, devSt, draft, mqttDevices };
}

function renderMqttPublishPanelHtml() {
  const target = getActiveMqttPublishTarget();
  if (!target) return '';
  const { device, devSt, draft, mqttDevices } = target;
  const connected = devSt?.state === 'connected';
  const canPublish = connected && Boolean(devSt?.writeToken);
  const validTopic = isValidMqttPublishTopic(draft.topic);
  const btnDisabled = !canPublish || commUi.busy || draft.sending || !validTopic || !draft.message;
  const hintText = !connected
    ? 'Connect the device to publish.'
    : !canPublish && !draft.sending
      ? 'Waiting for authorized publish session…'
      : 'QoS 0 · Retain off';
  const stateChipCls = connected ? 'ok' : (devSt?.state === 'error' ? 'crit' : (devSt?.state === 'connecting' || devSt?.state === 'retrying' ? 'warn' : ''));

  return `
    <div class="panel" style="border-color:var(--flow-cyan-border);" data-mqtt-pub-dev="${escHtml(device.id)}" data-mqtt-pub-count="${mqttDevices.length}">
      <div class="panel-head" style="flex-wrap:wrap;gap:8px;">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span class="pane-title">Publish message</span>
          ${mqttDevices.length > 1 ? `
            <select class="tb-select" id="commMqttDeviceSel" style="width:auto;min-width:150px;">
              ${mqttDevices.map(d => `<option value="${escHtml(d.id)}" ${d.id === device.id ? 'selected' : ''}>${escHtml(d.name)}</option>`).join('')}
            </select>` : `<span class="chip cyan">${escHtml(device.name)}</span>`}
        </div>
        <span class="chip ${stateChipCls}" id="commMqttConnChip">${escHtml(devSt?.state || 'disconnected')}</span>
      </div>
      <div class="panel-body">
        <div style="display:grid;grid-template-columns:minmax(220px,1fr) minmax(260px,1.35fr);gap:12px;align-items:start;">
          <div>
            <label class="comm-lbl" for="commMqttTopic">Publish topic</label>
            <input class="input num" id="commMqttTopic" type="text" maxlength="512" value="${escHtml(draft.topic)}" placeholder="/evt/device1" ${draft.sending ? 'disabled' : ''} style="width:100%;" />
          </div>
          <div>
            <label class="comm-lbl" for="commMqttMsg">Message</label>
            <textarea class="input num" id="commMqttMsg" rows="2" maxlength="65536" placeholder="Text or JSON" ${draft.sending ? 'disabled' : ''} style="width:100%;resize:vertical;min-height:46px;line-height:1.4;">${escHtml(draft.message)}</textarea>
          </div>
        </div>
        <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:10px;">
          <button type="button" class="btn primary" id="commMqttPublishBtn" data-dev-id="${escHtml(device.id)}" ${btnDisabled ? 'disabled' : ''}>${draft.sending ? 'Sending…' : 'Publish'}</button>
          <small id="commMqttHint" style="font-size:11px;color:var(--text-secondary);">${escHtml(hintText)}</small>
        </div>
        <div id="commMqttTopicErr" style="margin-top:6px;font-size:11px;color:var(--alarm-warn);${draft.topic && !validTopic ? '' : 'display:none;'}">Enter a topic without wildcard or control characters.</div>
        <div id="commMqttStatus" role="status" style="margin-top:6px;font-size:11px;${draft.sent ? 'color:var(--status-ok);' : draft.error ? 'color:var(--alarm-crit);' : 'display:none;'}">${escHtml(draft.sent || draft.error || '')}</div>
      </div>
    </div>
  `;
}

function syncMqttPublishControls(pane) {
  const target = getActiveMqttPublishTarget();
  if (!target) return;
  const { device, devSt, draft } = target;
  const connected = devSt?.state === 'connected';
  const canPublish = connected && Boolean(devSt?.writeToken);
  const validTopic = isValidMqttPublishTopic(draft.topic);
  const btnDisabled = !canPublish || commUi.busy || draft.sending || !validTopic || !draft.message;

  const chip = pane.querySelector('#commMqttConnChip');
  if (chip) {
    const stateChipCls = connected ? 'ok' : (devSt?.state === 'error' ? 'crit' : (devSt?.state === 'connecting' || devSt?.state === 'retrying' ? 'warn' : ''));
    chip.className = `chip ${stateChipCls}`;
    chip.textContent = devSt?.state || 'disconnected';
  }
  const topicEl = pane.querySelector('#commMqttTopic');
  if (topicEl) topicEl.disabled = Boolean(draft.sending);
  const msgEl = pane.querySelector('#commMqttMsg');
  if (msgEl) msgEl.disabled = Boolean(draft.sending);
  const btn = pane.querySelector('#commMqttPublishBtn');
  if (btn) {
    btn.disabled = btnDisabled;
    btn.dataset.devId = device.id;
    btn.textContent = draft.sending ? 'Sending…' : 'Publish';
  }
  const hint = pane.querySelector('#commMqttHint');
  if (hint) {
    hint.textContent = !connected
      ? 'Connect the device to publish.'
      : !canPublish && !draft.sending
        ? 'Waiting for authorized publish session…'
        : 'QoS 0 · Retain off';
  }
  const topicErr = pane.querySelector('#commMqttTopicErr');
  if (topicErr) {
    topicErr.style.display = draft.topic && !validTopic ? '' : 'none';
  }
  const statusEl = pane.querySelector('#commMqttStatus');
  if (statusEl) {
    if (draft.sent) {
      statusEl.style.display = '';
      statusEl.style.color = 'var(--status-ok)';
      statusEl.textContent = draft.sent;
    } else if (draft.error) {
      statusEl.style.display = '';
      statusEl.style.color = 'var(--alarm-crit)';
      statusEl.textContent = draft.error;
    } else {
      statusEl.style.display = 'none';
      statusEl.textContent = '';
    }
  }
}

function wireMqttPublishEvents(pane) {
  const box = pane.querySelector('#commMonitorMqttPublishBox');
  if (!box) return;

  box.querySelector('#commMqttDeviceSel')?.addEventListener('change', (e) => {
    commUi.mqttPublishDeviceId = e.target.value;
    box.innerHTML = renderMqttPublishPanelHtml();
    wireMqttPublishEvents(pane);
  });

  box.querySelector('#commMqttTopic')?.addEventListener('input', (e) => {
    const target = getActiveMqttPublishTarget();
    if (!target) return;
    target.draft.topic = e.target.value;
    target.draft.sent = '';
    target.draft.error = '';
    commUi.mqttTopic = e.target.value;
    syncMqttPublishControls(pane);
  });

  box.querySelector('#commMqttMsg')?.addEventListener('input', (e) => {
    const target = getActiveMqttPublishTarget();
    if (!target) return;
    target.draft.message = e.target.value;
    target.draft.sent = '';
    target.draft.error = '';
    commUi.mqttMessage = e.target.value;
    syncMqttPublishControls(pane);
  });

  box.querySelector('#commMqttPublishBtn')?.addEventListener('click', async () => {
    const target = getActiveMqttPublishTarget();
    if (!target) return;
    const { device, devSt, draft } = target;
    const topicEl = box.querySelector('#commMqttTopic');
    const msgEl = box.querySelector('#commMqttMsg');
    const topic = topicEl ? topicEl.value : draft.topic;
    const message = msgEl ? msgEl.value : draft.message;
    draft.topic = topic;
    draft.message = message;

    if (draft.sending || commUi.busy || devSt?.state !== 'connected' || !devSt?.writeToken || !isValidMqttPublishTopic(topic) || !message) {
      syncMqttPublishControls(pane);
      return;
    }

    draft.sending = true;
    draft.sent = '';
    draft.error = '';
    syncMqttPublishControls(pane);
    try {
      const res = await apiJson('POST', '/api/communication/mqtt-publish', {
        sessionId: commUi.sessionId,
        lease: commUi.lease,
        writeToken: devSt.writeToken,
        deviceId: device.id,
        topic,
        message,
      });
      if (res.snapshot) {
        commUi.snapshot = res.snapshot;
      }
      draft.sent = `Sent to ${topic} (QoS 0).`;
      showToast(`Published to ${topic}`);
    } catch (err) {
      draft.error = err?.message || String(err);
      showToast(`MQTT publish failed: ${draft.error}`);
    } finally {
      draft.sending = false;
      patchMonitorPane(pane);
      syncMqttPublishControls(pane);
    }
  });
}

function patchMqttPublishBox(pane) {
  const box = pane.querySelector('#commMonitorMqttPublishBox');
  if (!box) return;
  const target = getActiveMqttPublishTarget();
  const existingPanel = box.querySelector('[data-mqtt-pub-dev]');
  if (!target) {
    if (existingPanel) box.innerHTML = '';
    return;
  }
  const sameDevice = existingPanel && existingPanel.dataset.mqttPubDev === target.device.id && Number(existingPanel.dataset.mqttPubCount) === target.mqttDevices.length;
  if (sameDevice) {
    syncMqttPublishControls(pane);
  } else {
    box.innerHTML = renderMqttPublishPanelHtml();
    wireMqttPublishEvents(pane);
  }
}

function wireMonitorPagerButtons(pane) {
  pane.querySelector('#commMonPrevBtn')?.addEventListener('click', () => {
    if (commUi.monitorPage > 1) {
      commUi.monitorPage--;
      patchMonitorPane(pane);
    }
  });
  pane.querySelector('#commMonNextBtn')?.addEventListener('click', () => {
    commUi.monitorPage++;
    patchMonitorPane(pane);
  });
}

function wireMonitorGroupSelect(pane) {
  pane.querySelector('#commMonitorGroupSel')?.addEventListener('change', (e) => {
    commUi.monitorGroup = e.target.value;
    commUi.monitorPage = 1;
    const computed = buildMonitorPageRowModels();
    const { allRows, filtered } = computed;
    const countEl = pane.querySelector('#commMonitorCountChip');
    if (countEl) countEl.textContent = `${filtered.length.toLocaleString()} / ${allRows.length.toLocaleString()} Tags`;
    const pagerEl = pane.querySelector('#commMonitorPagerBox');
    if (pagerEl) {
      const nextPagerHtml = renderMonitorPagerHtml(filtered.length);
      pagerEl.dataset.lastHtml = nextPagerHtml;
      pagerEl.innerHTML = nextPagerHtml;
      wireMonitorPagerButtons(pane);
    }
    patchMonitorTagsBody(pane, computed);
  });
}

function patchMonitorDevicesBox(pane) {
  const listEl = pane.querySelector('#commMonitorDevicesBox');
  if (!listEl) return;
  resolveActiveMonitorDevice();
  const devices = commUi.config.devices || [];
  const nextSig = getMonitorDevicesStructureSig();
  const tableEl = listEl.querySelector('table.tia-grid');

  if (listEl.dataset.devSig !== nextSig || (devices.length > 0 && !tableEl)) {
    listEl.dataset.devSig = nextSig;
    listEl.innerHTML = renderMonitorDeviceCardsHtml();
    wireMonitorDeviceButtons(pane);
    return;
  }

  wireMonitorDeviceButtons(pane);
  if (!devices.length || !tableEl) return;

  const snapDevices = commUi.snapshot?.devices || [];
  const mappings = commUi.config.mappings || [];
  const tagCountsByDev = new Map();
  for (const m of mappings) {
    if (!m || !m.deviceId) continue;
    tagCountsByDev.set(m.deviceId, (tagCountsByDev.get(m.deviceId) || 0) + 1);
  }

  const rowById = new Map();
  tableEl.querySelectorAll('tbody > tr[data-mon-dev-row]').forEach(tr => {
    rowById.set(tr.dataset.monDevRow, tr);
  });

  for (const d of devices) {
    const tr = rowById.get(String(d.id));
    if (!tr) {
      listEl.dataset.devSig = nextSig;
      listEl.innerHTML = renderMonitorDeviceCardsHtml();
      return;
    }

    const isDraft = !(typeof d?.protocol === 'string' && d.protocol.trim().length > 0);
    const isSelected = commUi.monitorDeviceId === d.id;
    tr.classList.toggle('selected', isSelected);

    const tagCountStr = String(tagCountsByDev.get(d.id) || 0);
    const tagsTd = tr.querySelector('[data-dev-cell="tags"]');
    if (tagsTd && tagsTd.textContent !== tagCountStr) {
      tagsTd.textContent = tagCountStr;
    }

    const selBtn = tr.querySelector('[data-mon-select-dev]');
    if (selBtn) {
      const nextCls = isSelected ? 'tia-btn sm primary' : 'tia-btn sm';
      const nextPressed = isSelected ? 'true' : 'false';
      if (selBtn.className !== nextCls) selBtn.className = nextCls;
      if (selBtn.getAttribute('aria-pressed') !== nextPressed) selBtn.setAttribute('aria-pressed', nextPressed);
      const dot = selBtn.querySelector('[data-mon-select-dot]');
      const nextDotDisplay = isSelected ? 'inline-block' : 'none';
      if (dot && dot.style.display !== nextDotDisplay) {
        dot.style.display = nextDotDisplay;
      }
    }

    if (isDraft) continue;

    const st = snapDevices.find(x => x.id === d.id) || { state: 'disconnected', error: '', desired: false };
    const isConn = st.state === 'connected';
    const isBusy = st.state === 'connecting' || st.state === 'disconnecting' || st.state === 'retrying';
    const isErr = st.state === 'error';
    const statusLabel = isConn
      ? 'ONLINE'
      : isErr
        ? 'ERROR'
        : isBusy
          ? String(st.state).toUpperCase()
          : 'OFFLINE';
    const statusCls = isConn ? 'online' : (isErr ? 'crit' : (isBusy ? 'warn' : 'offline'));
    const dotStyle = isConn
      ? 'background:#1f7a3e;'
      : isErr
        ? 'background:#c42b2b;'
        : isBusy
          ? 'background:#b8610d;'
          : 'background:transparent;border:1.5px solid #6b788a;';

    const errEl = tr.querySelector('[data-dev-cell="error"]');
    if (errEl) {
      const errText = st.error ? String(st.error) : '';
      if (errEl.textContent !== errText) errEl.textContent = errText;
      const nextErrDisplay = errText ? '' : 'none';
      if (errEl.style.display !== nextErrDisplay) errEl.style.display = nextErrDisplay;
    }

    const ctrlTd = tr.querySelector('[data-dev-cell="control"]');
    if (ctrlTd) {
      const wantDisconnect = Boolean(st.desired || isConn);
      const existingBtn = ctrlTd.querySelector('button');
      const hasDisconnect = Boolean(existingBtn && existingBtn.dataset.devDisconnect !== undefined);
      const hasConnect = Boolean(existingBtn && existingBtn.dataset.devConnect !== undefined);
      if (wantDisconnect && !hasDisconnect) {
        ctrlTd.innerHTML = `<button type="button" class="tia-btn sm" data-dev-disconnect="${escHtml(d.id)}" style="min-width:80px;justify-content:center;">Disconnect</button>`;
      } else if (!wantDisconnect && !hasConnect) {
        ctrlTd.innerHTML = `<button type="button" class="tia-btn sm primary" data-dev-connect="${escHtml(d.id)}" style="min-width:80px;justify-content:center;">Connect</button>`;
      }
    }

    const statusTd = tr.querySelector('[data-dev-cell="status"]');
    if (statusTd) {
      const badge = statusTd.querySelector('.tia-badge');
      if (!badge || badge.dataset.statusCls !== statusCls || badge.dataset.statusLabel !== statusLabel) {
        statusTd.innerHTML = `<span class="tia-badge ${statusCls}" data-status-cls="${statusCls}" data-status-label="${escHtml(statusLabel)}" style="display:inline-flex;align-items:center;gap:5px;min-width:74px;"><span style="width:6px;height:6px;border-radius:50%;display:inline-block;flex-shrink:0;${dotStyle}"></span>${statusLabel}</span>`;
      }
    }

    const scanText = isConn
      ? (Number.isFinite(Number(st.latencyMs)) && Number(st.latencyMs) >= 0
          ? `${Math.round(Number(st.latencyMs))} ms`
          : `${Number(d.pollMs || 1000)} ms`)
      : '—';
    const scanTd = tr.querySelector('[data-dev-cell="scan"]');
    if (scanTd) {
      if (scanTd.textContent !== scanText) scanTd.textContent = scanText;
      const wantColor = isConn ? '#1f7a3e' : '#526072';
      if (scanTd.dataset.scanColor !== wantColor) {
        scanTd.dataset.scanColor = wantColor;
        scanTd.style.color = wantColor;
      }
    }
  }
}

function patchMonitorPane(pane) {
  syncShellOnlineIndicator(commUi.snapshot);
  const selectedDev = resolveActiveMonitorDevice();
  const devices = commUi.config.devices || [];
  const isAllScope = !selectedDev;
  const anyLive = Boolean(commUi.snapshot?.live);
  const counts = getMonitorDeviceCounts();
  const liveChip = pane.querySelector('#commMonitorLiveChip');
  if (liveChip) {
    liveChip.className = `tia-badge ${counts.onlineCount > 0 ? 'online' : 'offline'}`;
    liveChip.innerHTML = `<span style="width:6px;height:6px;border-radius:50%;display:inline-block;margin-right:4px;${counts.onlineCount > 0 ? 'background:#1f7a3e;' : 'background:transparent;border:1.5px solid #6b788a;'}"></span>${counts.onlineCount} / ${counts.total} ONLINE`;
  }
  const connAllBtn = pane.querySelector('#commConnectAllBtn');
  if (connAllBtn) connAllBtn.disabled = counts.disconnectedConfiguredCount === 0;
  const discAllBtn = pane.querySelector('#commDisconnectAllBtn');
  if (discAllBtn) discAllBtn.disabled = !anyLive && counts.onlineCount === 0;
  patchMonitorDevicesBox(pane);
  const scopeBadge = pane.querySelector('#commMonitorScopeBadge');
  if (scopeBadge) {
    const nextCls = selectedDev ? 'tia-badge ok' : 'tia-badge info';
    const nextText = selectedDev ? `Device: ${selectedDev.name}` : `All Devices (${devices.length})`;
    if (scopeBadge.className !== nextCls) scopeBadge.className = nextCls;
    if (scopeBadge.textContent !== nextText) scopeBadge.textContent = nextText;
  }
  const allDevBtn = pane.querySelector('#commMonitorAllDevicesBtn');
  if (allDevBtn) {
    const nextCls = isAllScope ? 'tia-btn sm primary' : 'tia-btn sm';
    const nextPressed = isAllScope ? 'true' : 'false';
    const nextDisabled = devices.length === 0;
    const countStr = String(devices.length);
    if (allDevBtn.className !== nextCls) allDevBtn.className = nextCls;
    if (allDevBtn.getAttribute('aria-pressed') !== nextPressed) allDevBtn.setAttribute('aria-pressed', nextPressed);
    if (allDevBtn.disabled !== nextDisabled) allDevBtn.disabled = nextDisabled;
    if (allDevBtn.dataset.deviceCount !== countStr) {
      allDevBtn.dataset.deviceCount = countStr;
      allDevBtn.innerHTML = `${winccIcon('devices', 12)}<span>All Device Tags (${devices.length})</span>`;
    }
  }
  patchMqttPublishBox(pane);
  const computed = buildMonitorPageRowModels();
  const { allRows, filtered } = computed;
  const groups = getMonitorSubDeviceGroups(allRows);
  const groupBox = pane.querySelector('#commMonitorGroupBox');
  if (groupBox) {
    const groupSig = `${commUi.monitorDeviceId}::${commUi.monitorGroup}::${groups.map(g => `${g.key}:${g.count}`).join('|')}`;
    if (groupBox.dataset.groupSig !== groupSig) {
      const activeEl = document.activeElement;
      if (!activeEl || !groupBox.contains(activeEl)) {
        groupBox.dataset.groupSig = groupSig;
        groupBox.innerHTML = renderMonitorGroupSelectHtml(groups);
        wireMonitorGroupSelect(pane);
      }
    }
  }
  const countEl = pane.querySelector('#commMonitorCountChip');
  if (countEl) {
    countEl.textContent = `${filtered.length.toLocaleString()} / ${allRows.length.toLocaleString()} Tags`;
  }
  const pagerEl = pane.querySelector('#commMonitorPagerBox');
  if (pagerEl) {
    const nextPagerHtml = renderMonitorPagerHtml(filtered.length);
    if (pagerEl.dataset.lastHtml !== nextPagerHtml) {
      pagerEl.dataset.lastHtml = nextPagerHtml;
      pagerEl.innerHTML = nextPagerHtml;
      wireMonitorPagerButtons(pane);
    }
  }
  const warnEl = pane.querySelector('#commMonitorWarningsBox');
  if (warnEl) {
    const nextWarnHtml = renderMonitorDiscoveryWarningsHtml();
    if (warnEl.innerHTML !== nextWarnHtml) warnEl.innerHTML = nextWarnHtml;
  }
  const writeStatusEl = pane.querySelector('#commMonitorWriteStatusBox');
  if (writeStatusEl) {
    const nextWriteHtml = renderMonitorWriteStatusHtml();
    if (writeStatusEl.dataset.lastHtml !== nextWriteHtml) {
      writeStatusEl.dataset.lastHtml = nextWriteHtml;
      writeStatusEl.innerHTML = nextWriteHtml;
    }
  }
  patchMonitorTagsBody(pane, computed);
}

function renderStep3MonitorHtml() {
  const selectedDev = resolveActiveMonitorDevice();
  const devices = commUi.config.devices || [];
  const isAllScope = !selectedDev;
  const anyLive = Boolean(commUi.snapshot?.live);
  const counts = getMonitorDeviceCounts();
  const allRows = getAllMonitorRows();
  const groups = getMonitorSubDeviceGroups(allRows);
  const filtered = getFilteredMonitorRows(allRows);
  const groupSig = `${commUi.monitorDeviceId}::${commUi.monitorGroup}::${groups.map(g => `${g.key}:${g.count}`).join('|')}`;

  return `
    <div class="tia-fieldset" style="padding:0;overflow:hidden;">
      <div class="tia-fieldset-title" style="margin:0;padding:6px 10px;background:#e8edf4;border-bottom:1px solid #a4afbe;">
        <span style="display:inline-flex;align-items:center;gap:8px;">
          <span style="font-weight:700;letter-spacing:0.03em;text-transform:uppercase;">Live I/O Monitor — Device Connections</span>
          <span class="tia-badge ${counts.onlineCount > 0 ? 'online' : 'offline'}" id="commMonitorLiveChip" style="display:inline-flex;align-items:center;">
            <span style="width:6px;height:6px;border-radius:50%;display:inline-block;margin-right:4px;${counts.onlineCount > 0 ? 'background:#1f7a3e;' : 'background:transparent;border:1.5px solid #6b788a;'}"></span>${counts.onlineCount} / ${counts.total} ONLINE
          </span>
        </span>
        <div style="display:flex;gap:5px;align-items:center;">
          <button type="button" class="tia-btn sm primary" id="commConnectAllBtn" ${counts.disconnectedConfiguredCount === 0 ? 'disabled' : ''}>Connect All</button>
          <button type="button" class="tia-btn sm" id="commDisconnectAllBtn" ${!anyLive && counts.onlineCount === 0 ? 'disabled' : ''}>Disconnect All</button>
          <button type="button" class="tia-btn sm" id="commRefreshMonitorBtn">Refresh</button>
        </div>
      </div>
      <div id="commMonitorDevicesBox" data-dev-sig="${escHtml(getMonitorDevicesStructureSig())}">
        ${renderMonitorDeviceCardsHtml()}
      </div>
    </div>

    <div id="commMonitorMqttPublishBox">
      ${renderMqttPublishPanelHtml()}
    </div>

    <div class="tia-fieldset" id="commMonitorTagsSection">
      <div class="tia-fieldset-title" style="flex-wrap:wrap;gap:8px;">
        <span style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;">
          ${winccIcon('diagnostics', 14)}
          <span>Live Tag Values &amp; Real-Time Write Control</span>
          <span class="tia-badge ${selectedDev ? 'ok' : 'info'}" id="commMonitorScopeBadge">${escHtml(selectedDev ? `Device: ${selectedDev.name}` : `All Devices (${devices.length})`)}</span>
        </span>
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
          <span class="tia-badge ok num" id="commMonitorCountChip">${filtered.length.toLocaleString()} / ${allRows.length.toLocaleString()} Tags</span>
          <span class="tia-badge info">Real Hardware Read &amp; Write · Zero Simulation</span>
        </div>
      </div>
      <div id="commMonitorWarningsBox">${renderMonitorDiscoveryWarningsHtml()}</div>
      <div id="commMonitorWriteStatusBox">${renderMonitorWriteStatusHtml()}</div>
      <div style="padding-bottom:7px;">
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
          <div class="tia-tb-search" style="flex:1;min-width:220px;max-width:none;height:24px;">
            ${winccIcon('search', 13)}
            <input id="commMonitorSearchInput" type="text" value="${escHtml(commUi.monitorQ || '')}" placeholder="Filter live registers &amp; OPC UA nodes by name, node ID, address, type…" />
          </div>
          <button type="button" class="${isAllScope ? 'tia-btn sm primary' : 'tia-btn sm'}" id="commMonitorAllDevicesBtn" aria-pressed="${isAllScope ? 'true' : 'false'}" data-device-count="${devices.length}" title="Show live tags and write controls for all devices" style="height:24px;white-space:nowrap;" ${devices.length === 0 ? 'disabled' : ''}>${winccIcon('devices', 12)}<span>All Device Tags (${devices.length})</span></button>
          <div id="commMonitorGroupBox" data-group-sig="${escHtml(groupSig)}" style="display:flex;align-items:center;">${renderMonitorGroupSelectHtml(groups)}</div>
          <div id="commMonitorPagerBox" style="display:flex;gap:6px;align-items:center;">${renderMonitorPagerHtml(filtered.length)}</div>
        </div>
      </div>
      <div class="table-wrap" style="max-height:420px;overflow:auto;">
        <table class="tia-grid">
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
          <tbody id="commMonitorTagsBody">
            ${renderMonitorTagsRowsHtml()}
          </tbody>
        </table>
      </div>
    </div>

    ${isAiProjectMode() && !isStandaloneMode() ? `
      <div class="tia-alert-banner ok" style="margin-top:8px;">
        <div style="display:flex;align-items:center;gap:6px;font-size:11.5px;">
          ${winccIcon('features', 14)}
          <span><strong>Next Step · Modular SCADA Features:</strong> Bind verified tags to Real-Time Overview, Alarms, Historian, Trends, Reports, and export a Standalone Runnable ZIP.</span>
        </div>
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
          <button type="button" class="tia-btn primary" data-comm-feature-builder>${winccIcon('features', 13)}<span>Continue to Feature Builder</span></button>
          <button type="button" class="tia-btn sm" data-comm-build-design title="Open 2D/3D Build Design Studio for this project">${winccIcon('feature-design', 12)}<span>Design Studio</span></button>
        </div>
      </div>
    ` : ''}
  `;
}

// ==================== WIRE EVENTS ====================
function wireMonitorDeviceButtons(pane) {
  const listEl = pane.querySelector('#commMonitorDevicesBox');
  if (!listEl || listEl.dataset.wired === '1') return;
  listEl.dataset.wired = '1';

  listEl.addEventListener('click', async (e) => {
    const selectBtn = e.target.closest('[data-mon-select-dev]');
    if (selectBtn && listEl.contains(selectBtn)) {
      const devId = selectBtn.dataset.monSelectDev;
      if (!devId) return;
      commUi.monitorDeviceId = devId;
      commUi.monitorGroup = 'all';
      commUi.monitorPage = 1;
      patchMonitorPane(pane);
      const tagsSection = pane.querySelector('#commMonitorTagsSection');
      if (tagsSection) {
        const rect = tagsSection.getBoundingClientRect();
        const viewH = window.innerHeight || document.documentElement?.clientHeight || 0;
        if (viewH > 0 && rect.top > viewH - 80) {
          tagsSection.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      }
      return;
    }

    const cfgBtn = e.target.closest('[data-mon-configure-dev]');
    if (cfgBtn && listEl.contains(cfgBtn)) {
      const devId = cfgBtn.dataset.monConfigureDev;
      commUi.tab = 'devices';
      selectDeviceById(devId);
      renderCollectors(pane, commUi.lastCtx);
      return;
    }

    const connBtn = e.target.closest('[data-dev-connect]');
    if (connBtn && listEl.contains(connBtn)) {
      const devId = connBtn.dataset.devConnect;
      try {
        if (!commUi.sessionId) await ensureLiveSession();
        const snap = await apiJson('POST', '/api/communication/connect', {
          sessionId: commUi.sessionId,
          lease: commUi.lease,
          deviceId: devId,
        });
        commUi.snapshotSeq++;
        commUi.snapshot = snap;
        syncShellOnlineIndicator(snap);
        const devObj = commUi.config.devices.find(d => d.id === devId);
        if (devObj?.protocol === 'mqtt') commUi.mqttPublishDeviceId = devId;
        startMonitorPolling();
        showToast(`Connecting to device ${devId}…`);
        renderCollectors(pane, commUi.lastCtx);
      } catch (err) {
        commUi.diagResult = { ok: false, label: 'CONNECT FAILED', detail: err.message };
        showToast(err.message);
        renderCollectors(pane, commUi.lastCtx);
      }
      return;
    }

    const discBtn = e.target.closest('[data-dev-disconnect]');
    if (discBtn && listEl.contains(discBtn)) {
      const devId = discBtn.dataset.devDisconnect;
      try {
        const snap = await apiJson('POST', '/api/communication/disconnect', {
          sessionId: commUi.sessionId,
          lease: commUi.lease,
          deviceId: devId,
        });
        commUi.snapshotSeq++;
        commUi.snapshot = snap;
        syncShellOnlineIndicator(snap);
        if (!snap.live) stopMonitorPolling();
        showToast(`Disconnected ${devId}.`);
        renderCollectors(pane, commUi.lastCtx);
      } catch (err) {
        showToast(err.message);
      }
    }
  });
}

async function resolveDeviceWriteToken(devId) {
  let devSt = commUi.snapshot?.devices?.find(x => x.id === devId);
  if (devSt?.writeToken) return devSt.writeToken;
  if (!commUi.sessionId) return null;
  try {
    const snap = await apiJson('GET', `/api/communication/status?id=${encodeURIComponent(commUi.sessionId)}&lease=${encodeURIComponent(commUi.lease)}`);
    commUi.snapshotSeq++;
    commUi.snapshot = snap;
    syncShellOnlineIndicator(snap);
    devSt = snap?.devices?.find(x => x.id === devId);
    return devSt?.writeToken || null;
  } catch {
    return null;
  }
}

function summarizeWriteOutcome(targetLabel, writtenValue, res, extraNote = '') {
  const actualPart = res.actual !== undefined ? ` | Readback: ${JSON.stringify(res.actual)}` : '';
  if (res.verified === true) {
    return {
      ok: true,
      label: 'WRITE VERIFIED',
      detail: `${targetLabel} ← ${JSON.stringify(writtenValue)}${extraNote}${actualPart}`,
      toast: `Write verified: ${targetLabel} = ${JSON.stringify(writtenValue)}${extraNote}`,
    };
  }
  if (res.verified === false) {
    const reason = res.readbackError
      ? ` (${res.readbackError})`
      : res.actual !== undefined
        ? ' (PLC accepted write, but readback returned a different value — PLC logic may overwrite this tag)'
        : '';
    return {
      ok: false,
      label: 'WRITE SENT · READBACK MISMATCH',
      detail: `${targetLabel} ← ${JSON.stringify(writtenValue)}${extraNote}${actualPart}${reason}`,
      toast: `Write sent, readback mismatch: ${targetLabel}${actualPart}`,
    };
  }
  return {
    ok: true,
    label: 'WRITE ACKNOWLEDGED',
    detail: `${targetLabel} ← ${JSON.stringify(writtenValue)}${extraNote}${actualPart}`,
    toast: `Write sent: ${targetLabel} = ${JSON.stringify(writtenValue)}${extraNote}`,
  };
}

function wireMonitorWriteButtons(pane) {
  const writeStatusBox = pane.querySelector('#commMonitorWriteStatusBox');
  if (writeStatusBox && writeStatusBox.dataset.wired !== '1') {
    writeStatusBox.dataset.wired = '1';
    writeStatusBox.addEventListener('click', (e) => {
      if (e.target.closest('[data-clear-write-banner]')) {
        commUi.lastWriteBanner = null;
        writeStatusBox.dataset.lastHtml = '';
        writeStatusBox.innerHTML = '';
      }
    });
  }

  const tbody = pane.querySelector('#commMonitorTagsBody');
  if (!tbody || tbody.dataset.writeDelegated === '1') return;
  tbody.dataset.writeDelegated = '1';

  tbody.addEventListener('click', async (e) => {
    // 1. "Use field as tag" button for discovered MQTT JSON Pointer fields
    const mqttBtn = e.target.closest('[data-mqtt-use-field]');
    if (mqttBtn) {
      const devId = mqttBtn.dataset.devId;
      const dev = commUi.config.devices.find(x => x.id === devId);
      if (!dev) return;
      const topic = mqttBtn.dataset.topic || dev.topic || '';
      const path = mqttBtn.dataset.path || '';
      const name = mqttBtn.dataset.name || '';
      const type = ['number', 'boolean', 'string'].includes(mqttBtn.dataset.type) ? mqttBtn.dataset.type : 'number';
      commUi.editingMappingId = null;
      commUi.mappingDraft = {
        ...defaultMappingDraft(dev),
        tag: `${dev.name}.${path ? name : 'value'}`.slice(0, 155),
        type,
        topic,
        path,
        pathFormat: 'pointer',
      };
      commUi.tab = 'tags';
      showToast('Field selected. Review and click Register tag to save.');
      renderCollectors(pane, commUi.lastCtx);
      return;
    }

    // 2. Registered mapping write button
    const mapBtn = e.target.closest('[data-exec-write]');
    if (mapBtn) {
      const mappingId = mapBtn.dataset.execWrite;
      const devId = mapBtn.dataset.devId;
      const rowKey = mapBtn.dataset.rowKey || `m:${mappingId}`;
      if (commUi.writingKeys.has(rowKey)) return;
      const m = commUi.config.mappings.find(x => x.id === mappingId);
      const dev = commUi.config.devices.find(x => x.id === devId);
      const tr = mapBtn.closest('tr');
      const valEl = tr?.querySelector('[data-write-val]') || pane.querySelector(`[data-write-val="${mappingId}"]`);
      if (!m || !dev || !valEl) {
        showToast('Could not locate tag or input for write.');
        return;
      }

      let value;
      if (m.type === 'boolean') value = valEl.value === 'true';
      else if (m.type === 'string') value = valEl.value;
      else {
        if (String(valEl.value).trim() === '') {
          showToast('Enter a value to write first.');
          valEl.focus();
          return;
        }
        value = Number(valEl.value);
        if (!Number.isFinite(value)) {
          showToast('Enter a valid numeric value to write.');
          return;
        }
      }

      const route =
        dev.protocol === 'siemens-s7' ? '/api/communication/s7-write' :
        isModbus(dev.protocol) ? '/api/communication/modbus-write' :
        isOpcUa(dev.protocol) ? '/api/communication/opc-ua-write' :
        dev.protocol === 'bacnet-mstp' ? '/api/communication/bacnet-write' :
        dev.protocol === 'dnp3-tcp' ? '/api/communication/dnp3-tcp-write' :
        dev.protocol === 'dnp3-serial' ? '/api/communication/dnp3-serial-write' :
        dev.protocol === 'ethernet-ip' ? '/api/communication/ethernet-ip-write' :
        dev.protocol === 'raw-tcp' ? '/api/communication/raw-tcp-write' :
        dev.protocol === 'slmp-tcp' ? '/api/communication/slmp-write' :
        dev.protocol === 'ethercat' ? '/api/communication/ethercat-write' : null;

      if (!route) {
        showToast(`Write is not supported for protocol ${dev.protocol}.`);
        return;
      }

      commUi.writingKeys.add(rowKey);
      mapBtn.disabled = true;
      mapBtn.textContent = 'Writing…';
      try {
        const writeToken = await resolveDeviceWriteToken(devId);
        if (!writeToken) {
          const msg = 'Write session is busy or waiting for the device poll to finish. Wait a moment and try again.';
          commUi.lastWriteBanner = { ok: false, label: 'WRITE NOT READY', detail: msg };
          showToast(msg);
          return;
        }
        const payload = {
          sessionId: commUi.sessionId,
          lease: commUi.lease,
          mappingId,
          value,
          writeToken,
          confirmed: true,
        };
        if (isOpcUa(dev.protocol)) {
          payload.deviceId = dev.id;
          payload.nodeId = m.driverFields?.nodeId;
        }
        const res = await apiJson('POST', route, payload);
        commUi.snapshotSeq++;
        if (res.snapshot) commUi.snapshot = res.snapshot;
        const rawBytesNote = res.bytesSent !== undefined ? ` (${res.bytesSent} bytes sent)` : '';
        const summary = summarizeWriteOutcome(m.tag, value, res, rawBytesNote);
        commUi.lastWriteBanner = { ok: summary.ok, label: summary.label, detail: summary.detail };
        commUi.diagResult = { ok: summary.ok, label: summary.label, detail: summary.detail };
        if (m.type === 'boolean' && res.verified === true && valEl.tagName === 'SELECT') {
          valEl.value = value ? 'false' : 'true';
        }
        showToast(summary.toast);
      } catch (err) {
        commUi.lastWriteBanner = { ok: false, label: 'WRITE FAILED', detail: `${m.tag}: ${err.message}` };
        commUi.diagResult = { ok: false, label: 'WRITE FAILED', detail: err.message };
        showToast(`Write failed: ${err.message}`);
      } finally {
        commUi.writingKeys.delete(rowKey);
        if (pane.isConnected && commUi.tab === 'monitor') patchMonitorPane(pane);
      }
      return;
    }

    // 3. Auto-discovered published node write button (OPC UA, BACnet MS/TP)
    const pubBtn = e.target.closest('[data-exec-pub-write]');
    if (pubBtn) {
      const devId = pubBtn.dataset.devId;
      const nodeId = pubBtn.dataset.nodeId;
      const nodeType = pubBtn.dataset.nodeType || 'number';
      const isArray = pubBtn.dataset.isArray === '1';
      const rowKey = pubBtn.dataset.rowKey || `p:${devId}:${nodeId}`;
      if (commUi.writingKeys.has(rowKey)) return;
      const dev = commUi.config.devices.find(x => x.id === devId);
      const tr = pubBtn.closest('tr');
      const valEl = tr?.querySelector('[data-pub-write-val]') || pane.querySelector(`[data-pub-write-val="${pubBtn.dataset.execPubWrite}"]`);
      if (!dev || !valEl || !nodeId) {
        showToast('Could not locate OPC UA node or value control for write.');
        return;
      }

      let value;
      if (isArray) {
        try {
          value = JSON.parse(valEl.value);
          if (!Array.isArray(value)) throw new Error('Enter a JSON array such as [1, 2].');
        } catch (err) {
          showToast(err.message || 'Enter a valid JSON array.');
          return;
        }
      } else if (nodeType === 'boolean') {
        value = valEl.value === 'true';
      } else if (nodeType === 'string') {
        value = valEl.value;
      } else {
        if (String(valEl.value).trim() === '') {
          showToast('Enter a numeric value to write first.');
          valEl.focus();
          return;
        }
        value = Number(valEl.value);
        if (!Number.isFinite(value)) {
          showToast('Enter a valid numeric value to write.');
          return;
        }
      }

      const route = isOpcUa(dev.protocol)
        ? '/api/communication/opc-ua-write'
        : dev.protocol === 'bacnet-mstp'
          ? '/api/communication/bacnet-write'
          : dev.protocol === 'dnp3-tcp'
            ? '/api/communication/dnp3-tcp-write'
            : dev.protocol === 'dnp3-serial'
              ? '/api/communication/dnp3-serial-write'
              : dev.protocol === 'ethernet-ip'
                ? '/api/communication/ethernet-ip-write'
                : null;
      if (!route) return;

      commUi.writingKeys.add(rowKey);
      pubBtn.disabled = true;
      pubBtn.textContent = 'Writing…';
      try {
        const writeToken = await resolveDeviceWriteToken(devId);
        if (!writeToken) {
          const msg = 'Write session is busy or waiting for the device poll to finish. Wait a moment and try again.';
          commUi.lastWriteBanner = { ok: false, label: 'WRITE NOT READY', detail: msg };
          showToast(msg);
          return;
        }
        const res = await apiJson('POST', route, {
          sessionId: commUi.sessionId,
          lease: commUi.lease,
          deviceId: dev.id,
          nodeId,
          value,
          writeToken,
          confirmed: true,
        });
        commUi.snapshotSeq++;
        if (res.snapshot) commUi.snapshot = res.snapshot;
        const summary = summarizeWriteOutcome(nodeId, value, res);
        commUi.lastWriteBanner = { ok: summary.ok, label: summary.label, detail: summary.detail };
        commUi.diagResult = { ok: summary.ok, label: summary.label, detail: summary.detail };
        if (nodeType === 'boolean' && !isArray && res.verified === true && valEl.tagName === 'SELECT') {
          valEl.value = value ? 'false' : 'true';
        }
        showToast(summary.toast);
      } catch (err) {
        commUi.lastWriteBanner = { ok: false, label: 'WRITE FAILED', detail: `${nodeId}: ${err.message}` };
        commUi.diagResult = { ok: false, label: 'WRITE FAILED', detail: err.message };
        showToast(`Write failed: ${err.message}`);
      } finally {
        commUi.writingKeys.delete(rowKey);
        if (pane.isConnected && commUi.tab === 'monitor') patchMonitorPane(pane);
      }
    }
  });
}

// ==================== WIRE AI PROJECT BAR & PROFILE POINTS SELECTOR ====================
function wireProfilePointsTableEvents(pane) {
  const tbody = pane.querySelector('#commProfilePointsBody');
  if (!tbody) return;

  tbody.querySelectorAll('[data-pt-unlock-tag]').forEach(btn => {
    btn.addEventListener('click', () => {
      const tag = btn.dataset.ptUnlockTag || '';
      const pointName = btn.dataset.ptUnlockName || '';
      openUnlockModalSafe(commUi.lastCtx, {
        tag,
        pointName,
        deviceName: commUi.deviceDraft?.name || '',
      });
    });
  });

  if (isStandaloneEnforced()) return;

  tbody.querySelectorAll('[data-pt-toggle]').forEach(cb => {
    cb.addEventListener('change', () => {
      if (isStandaloneEnforced()) {
        cb.checked = !cb.checked;
        return;
      }
      const ptId = cb.dataset.ptToggle;
      const pt = commUi.profilePoints.find(p => String(p.pointId) === ptId);
      if (!pt) return;
      const dev = commUi.deviceDraft;
      const tagLimit = commUi.tagSummary?.tagLimit ?? commUi.activeAiProject?.tagLimit ?? null;
      const otherTags = dev ? getOtherDevicesTagCount(dev.id) : 0;
      const existing = commUi.selectedPointMap[ptId] || {
        selected: false,
        tagName: pt.tagName || pt.defaultTagName || '',
      };

      if (cb.checked && !existing.selected) {
        const curCount = getSelectedProfilePointsCount();
        if (tagLimit !== null && otherTags + curCount + 1 > tagLimit) {
          cb.checked = false;
          showToast(`Project tag limit (${tagLimit}) reached! Increase tag limit or unselect another tag.`);
          return;
        }
      }

      const escPtId = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(ptId) : String(ptId).replace(/["\\]/g, '\\$&');
      const tagInput = tbody.querySelector(`[data-pt-tagname="${escPtId}"]`);
      commUi.selectedPointMap[ptId] = {
        ...existing,
        selected: cb.checked,
        tagName: tagInput ? tagInput.value : existing.tagName,
      };
      const row = cb.closest('tr');
      if (row) {
        row.style.background = cb.checked ? 'var(--flow-cyan-bg, rgba(34,195,230,0.08))' : '';
      }
      patchProfilePointsCounters(pane);
    });
  });

  tbody.querySelectorAll('[data-pt-tagname]').forEach(inp => {
    inp.addEventListener('input', () => {
      if (isStandaloneEnforced()) return;
      const ptId = inp.dataset.ptTagname;
      const pt = commUi.profilePoints.find(p => String(p.pointId) === ptId);
      const existing = commUi.selectedPointMap[ptId] || {
        selected: false,
        tagName: pt?.tagName || pt?.defaultTagName || '',
      };
      commUi.selectedPointMap[ptId] = {
        ...existing,
        tagName: inp.value,
        userEdited: true,
      };
    });
  });
}

function wireAiProjectBarEvents(pane, ctx) {
  pane.querySelector('#commBannerUnlockKeyBtn')?.addEventListener('click', () => {
    openUnlockModalSafe(ctx, { deviceName: commUi.deviceDraft?.name || '' });
  });

  // Wire Single-Device Focus -> All Devices & Comm/Tags button
  pane.querySelector('#commExitSingleFocusBtn')?.addEventListener('click', () => {
    window.__mergeSingleDeviceFocus = null;
    if (typeof window.__winccShell?.openCommunicationAndTags === 'function') {
      window.__winccShell.openCommunicationAndTags();
    } else {
      renderCollectors(pane, ctx);
    }
  });

  // Wire Continue to Feature Builder (unlocks Features tree for active scope: Main or Sub-SCADA!)
  pane.querySelectorAll('[data-comm-feature-builder]').forEach(btn => {
    btn.addEventListener('click', () => {
      const activeScopeProj = commUi.activeAiProject || window.__mergeActiveAiProject || null;
      const projId = activeScopeProj?.id;
      if (activeScopeProj?.id) {
        window.__mergeActiveAiProject = activeScopeProj;
        window.__winccShell?.setActiveScopeProject?.(activeScopeProj);
      }
      if (projId) window.__winccShell?.unlockFeatures?.(projId);
      ctx?.openProjectModule?.('feature-builder', { focusFeatureId: 'overview-matrix' });
    });
  });

  pane.querySelectorAll('[data-comm-build-design]').forEach(btn => {
    btn.addEventListener('click', () => {
      const activeScopeProj = commUi.activeAiProject || window.__mergeActiveAiProject || null;
      const projId = activeScopeProj?.id;
      if (activeScopeProj?.id) {
        window.__mergeActiveAiProject = activeScopeProj;
        window.__winccShell?.setActiveScopeProject?.(activeScopeProj);
      }
      if (projId) window.__winccShell?.unlockFeatures?.(projId);
      if (typeof ctx?.openProjectModule === 'function') {
        ctx.openProjectModule('design-studio', { focusFeatureId: 'design-studio' });
      } else {
        window.__mergeOpenProjectModule?.('design-studio', { focusFeatureId: 'design-studio' });
      }
    });
  });

  if (!isAiProjectMode()) return;
  const projId = commUi.activeAiProject.id;

  const limitInput = pane.querySelector('#commTagLimitInput');
  limitInput?.addEventListener('input', (e) => {
    commUi.tagLimitInput = e.target.value;
  });

  pane.querySelector('#commTagLimitDecBtn')?.addEventListener('click', () => {
    const cur = Number(commUi.tagLimitInput);
    const next = Number.isFinite(cur) && commUi.tagLimitInput !== '' ? Math.max(0, cur - 10) : 0;
    commUi.tagLimitInput = String(next);
    if (limitInput) limitInput.value = commUi.tagLimitInput;
  });

  pane.querySelector('#commTagLimitIncBtn')?.addEventListener('click', () => {
    const cur = Number(commUi.tagLimitInput);
    const base = Number.isFinite(cur) && commUi.tagLimitInput !== '' ? cur : (commUi.config.mappings.length || 0);
    commUi.tagLimitInput = String(base + 10);
    if (limitInput) limitInput.value = commUi.tagLimitInput;
  });

  pane.querySelector('#commTagLimitUnlimitedBtn')?.addEventListener('click', () => {
    commUi.tagLimitInput = '';
    if (limitInput) limitInput.value = '';
  });

  pane.querySelector('#commTagLimitSaveBtn')?.addEventListener('click', async () => {
    const raw = String(limitInput ? limitInput.value : commUi.tagLimitInput ?? '').trim();
    let nextLimit = null;
    if (raw !== '') {
      const num = Number(raw);
      if (!Number.isInteger(num) || num < 0) {
        showToast('Tag limit must be a non-negative whole number, or blank for Unlimited.');
        return;
      }
      nextLimit = num;
    }
    try {
      const res = await apiJson('PUT', `/api/projects/${encodeURIComponent(projId)}/tag-limit`, {
        tagLimit: nextLimit,
      });
      syncTagSummaryFromServer(res);
      const limitLabel = res.tagLimit ?? 'Unlimited';
      showToast(`Project tag limit updated to ${limitLabel}.`);
      const logFn = window.__winccShell?.logInfo || window.__winccShell?.winccLogInfo;
      logFn?.('ok', `Updated project tag limit to ${limitLabel}`);
      window.__winccShell?.setStatusText?.(`Tag limit set to ${limitLabel}`, 'ok');
      renderCollectors(pane, ctx);
    } catch (err) {
      showToast(err.message);
    }
  });

  pane.querySelector('#commGoDeviceConfigBtn')?.addEventListener('click', () => {
    window.__mergeSingleDeviceFocus = null;
    if (typeof ctx?.setView === 'function') {
      ctx.setView('device-config');
    } else if (typeof ctx?.openDeviceConfig === 'function') {
      ctx.openDeviceConfig();
    }
  });

  pane.querySelector('#commGoExistingProjectsBtn')?.addEventListener('click', () => {
    window.__mergeSingleDeviceFocus = null;
    ctx?.setView?.('existing-projects');
  });

  pane.querySelector('#commSwitchGlobalDbBtn')?.addEventListener('click', () => {
    window.__mergeActiveAiProject = null;
    window.__mergeSelectDeviceId = null;
    window.__mergeSingleDeviceFocus = null;
    commUi.activeAiProject = null;
    commUi.loaded = false;
    commUi.selectedDeviceId = null;
    commUi.deviceDraft = null;
    commUi.mappingDraft = null;
    commUi.lastReloadedFocusId = null;
    commUi.monitorDeviceId = 'all';
    commUi.monitorGroup = 'all';
    commUi.monitorPage = 1;
    commUi.monitorQ = '';
    commUi.mqttPublishDeviceId = '';
    commUi.mqttDrafts = {};
    commUi.lastWriteBanner = null;
    clearProfilePointsState();
    stopMonitorPolling();
    syncShellOnlineIndicator(null);
    window.__winccShell?.syncProject?.(null);
    ctx?.refreshProjectModulesNav?.();
    showToast('Switched to Global SQLite DB Mode.');
    renderCollectors(pane, ctx);
  });
}

// ==================== MAIN RENDERER ====================
export function renderCollectors(pane, ctx) {
  teardownCommDevicePicker();
  commUi.lastPane = pane;
  commUi.lastCtx = ctx;
  ensureEntitlementUnlockListener();

  const scopeNow = currentScope();
  const focusDevId = getSingleDeviceFocusId();
  const targetLookupId = focusDevId || window.__mergeSelectDeviceId || '';
  const needsFocusReload = Boolean(
    targetLookupId
    && commUi.loaded
    && !commUi.config.devices.some(d => String(d.id) === String(targetLookupId))
    && commUi.lastReloadedFocusId !== String(targetLookupId)
  );
  const forceReload = Boolean(window.__mergeAiProjectReload)
    || (window.__mergeActiveAiProject && commUi.activeAiProject && window.__mergeActiveAiProject.revision !== commUi.activeAiProject.revision)
    || needsFocusReload;

  if (commUi.scope !== scopeNow || forceReload) {
    window.__mergeAiProjectReload = false;
    commUi.lastReloadedFocusId = needsFocusReload ? String(targetLookupId) : null;
    commUi.loaded = false;
    commUi.scope = scopeNow;
    commUi.activeAiProject = window.__mergeActiveAiProject || null;
    commUi.selectedDeviceId = null;
    commUi.deviceDraft = null;
    commUi.mappingDraft = null;
    commUi.diagResult = null;
    commUi.sessionId = null;
    commUi.snapshot = null;
    commUi.monitorDeviceId = 'all';
    commUi.monitorGroup = 'all';
    commUi.monitorPage = 1;
    commUi.monitorQ = '';
    commUi.mqttPublishDeviceId = '';
    commUi.mqttDrafts = {};
    commUi.lastWriteBanner = null;
    clearProfilePointsState();
    stopMonitorPolling();
    syncShellOnlineIndicator(null);
    if (!commUi.loading) initCommView(pane, ctx);
  } else if (!commUi.loaded) {
    commUi.activeAiProject = window.__mergeActiveAiProject || null;
    if (!commUi.loading) initCommView(pane, ctx);
  } else {
    commUi.activeAiProject = window.__mergeActiveAiProject || null;
    if (focusDevId) {
      window.__mergeSelectDeviceId = null;
      commUi.tab = 'devices';
      if (String(commUi.selectedDeviceId || '') !== focusDevId || !commUi.deviceDraft || String(commUi.deviceDraft.id || '') !== focusDevId) {
        selectDeviceById(focusDevId);
      }
    } else if (window.__mergeSelectDeviceId) {
      const targetDevId = window.__mergeSelectDeviceId;
      window.__mergeSelectDeviceId = null;
      commUi.tab = 'devices';
      selectDeviceById(targetDevId);
    }
  }

  const singleFocus = isSingleDeviceFocusMode();
  const activeDev = commUi.deviceDraft || commUi.config.devices.find(d => String(d.id) === String(commUi.selectedDeviceId)) || null;
  const activeDevName = activeDev?.name || defaultNameForDraft(activeDev) || 'Device';
  const anyLive = Boolean(commUi.snapshot?.devices?.some(d => d && d.state === 'connected'));
  const usageForSubbar = isAiProjectMode() ? getProjectedTagUsage(activeDev) : null;
  const subbarLimitText = usageForSubbar
    ? (usageForSubbar.tagLimit !== null ? usageForSubbar.tagLimit.toLocaleString() : 'Unlimited')
    : '';

  const standalone = isStandaloneMode(ctx);
  const enforced = isStandaloneEnforced(ctx);
  const licensedSubbarCount = getStandaloneLicensedTagCount();
  const subScadaScopePill = !standalone ? renderSubScadaScopePillHtml() : '';

  const topSubbarHtml = singleFocus
    ? `
      <div class="tia-subbar" style="margin:-8px -10px 8px -10px;">
        <div class="tia-subbar-group">
          <span style="display:inline-flex;align-items:center;gap:6px;font-weight:700;color:#1d242e;">
            ${winccIcon(pickCommDeviceIcon(activeDev), 15)}
            <span>Device Configuration — ${escHtml(activeDevName)}</span>
          </span>
          ${subScadaScopePill}
          ${activeDev?.protocol ? `<span class="tia-badge info mono">${escHtml(activeDev.protocol)}</span>` : '<span class="tia-badge warn">Unconfigured</span>'}
          ${enforced
            ? `<span class="tia-badge num ok" id="commProjLicensedTagsBadge">Licensed Tags: ${licensedSubbarCount.toLocaleString()}</span>`
            : (usageForSubbar ? `<span class="tia-badge num ${usageForSubbar.tagLimit !== null && usageForSubbar.projectedTotal > usageForSubbar.tagLimit ? 'crit' : 'ok'}" id="commProjTagLimitBadge">Project tag limit: ${usageForSubbar.projectedTotal.toLocaleString()} / ${subbarLimitText} tags</span>` : '')}
        </div>
        <div class="tia-subbar-group">
          <button type="button" class="tia-btn sm" id="commExitSingleFocusBtn" title="Show all devices, tags, and live I/O monitor">
            ${winccIcon('comm', 13)}<span>All Devices &amp; Comm/Tags</span>
          </button>
          ${isAiProjectMode() && !standalone ? `
            <button type="button" class="tia-btn sm primary" id="commContinueFeatureBuilderBtn" data-comm-feature-builder title="Unlock Features tree and configure modular SCADA features">
              ${winccIcon('features', 13)}<span>Continue to Feature Builder</span>
            </button>
          ` : ''}
        </div>
      </div>
    `
    : `
      <div class="tia-subbar" style="margin:-8px -10px 8px -10px;" id="commStepTabs">
        <div class="tia-subbar-group">
          <button type="button" class="tia-sub-tab ${commUi.tab === 'devices' ? 'active' : ''}" data-comm-tab="devices">
            ${winccIcon('devices', 13)}<span>Devices &amp; Connections</span>
          </button>
          <button type="button" class="tia-sub-tab ${commUi.tab === 'tags' ? 'active' : ''}" data-comm-tab="tags">
            ${winccIcon('tags', 13)}<span>Tags &amp; Mappings (${commUi.config.mappings.length})</span>
          </button>
          <button type="button" class="tia-sub-tab ${commUi.tab === 'monitor' ? 'active' : ''}" data-comm-tab="monitor">
            ${winccIcon(anyLive ? 'online' : 'diagnostics', 13)}<span>Live I/O Monitor</span>
            ${anyLive ? '<span class="tia-badge online" style="height:14px;font-size:9px;padding:0 4px;">LIVE</span>' : ''}
          </button>
        </div>
        <div class="tia-subbar-group">
          ${subScadaScopePill}
          ${standalone ? `
            <span class="tia-badge ok">Standalone Runtime</span>
            ${enforced ? `<span class="tia-badge info">${winccIcon('lock', 11)}<span>Ed25519 Enforced</span></span>` : ''}
          ` : isAiProjectMode() ? `
            <button type="button" class="tia-btn primary" id="commContinueFeatureBuilderBtn" data-comm-feature-builder title="Unlock Features tree and configure modular SCADA features, bulk tag bindings, and Runnable ZIP export">
              ${winccIcon('features', 13)}<span>Continue to Feature Builder</span>
            </button>
          ` : `
            <span class="tia-badge ok">Real Read &amp; Write</span>
            <span class="tia-badge info">SQLite Direct DB</span>
          `}
        </div>
      </div>
      ${renderAiProjectBarHtml()}
    `;

  pane.innerHTML = `
    <style>
      .comm-lbl { display:block; font-size:10.5px; font-weight:600; color:#364252; margin-bottom:3px; }
    </style>

    ${topSubbarHtml}

    ${(singleFocus || commUi.tab === 'devices') ? renderStep1DevicesHtml() : commUi.tab === 'tags' ? renderStep2TagsHtml() : renderStep3MonitorHtml()}

    ${commUi.diagResult ? `
      <div class="tia-fieldset" style="border-color:${commUi.diagResult.ok ? '#7ec495' : '#df8686'};border-left:3px solid ${commUi.diagResult.ok ? '#1f7a3e' : '#c42b2b'};">
        <div class="tia-fieldset-title">
          <span style="display:inline-flex;align-items:center;gap:6px;">
            ${winccIcon(commUi.diagResult.ok ? 'check' : 'error', 14, commUi.diagResult.ok ? 'tia-icon-ok' : 'tia-icon-crit')}
            <span class="tia-badge ${commUi.diagResult.ok ? 'ok' : 'crit'}">${escHtml(commUi.diagResult.label)}</span>
          </span>
          <button type="button" class="tia-btn sm" id="commClearDiagBtn">${winccIcon('close', 12)}<span>Dismiss</span></button>
        </div>
        <div>
          <pre class="num" style="margin:0;white-space:pre-wrap;font-size:11px;color:#1b222c;">${escHtml(commUi.diagResult.detail)}</pre>
        </div>
      </div>` : ''}
  `;

  wireAiProjectBarEvents(pane, ctx);

  // Top 3-step tabs
  pane.querySelectorAll('[data-comm-tab]').forEach(btn => {
    btn.addEventListener('click', () => {
      commUi.tab = btn.dataset.commTab;
      if (commUi.tab === 'tags' && commUi.selectedDeviceId) {
        const selDev = commUi.config.devices.find(d => d.id === commUi.selectedDeviceId && d.protocol);
        if (selDev?.protocol === 'raw-tcp' && commUi.mappingDraft?.deviceId !== selDev.id) {
          commUi.editingMappingId = null;
          commUi.rawArrayMode = false;
          commUi.mappingDraft = defaultMappingDraft(selDev);
          syncRawLayoutDraft(selDev, true);
        }
      }
      if (commUi.tab === 'monitor') ensureLiveSession().then(() => renderCollectors(pane, ctx)).catch(() => renderCollectors(pane, ctx));
      else renderCollectors(pane, ctx);
    });
  });

  pane.querySelector('#commClearDiagBtn')?.addEventListener('click', () => {
    commUi.diagResult = null;
    renderCollectors(pane, ctx);
  });

  // Step 1 bindings
  if (singleFocus || commUi.tab === 'devices') {
    pane.querySelector('#commNewDeviceBtn')?.addEventListener('click', () => {
      if (isStandaloneEnforced(ctx)) return;
      commUi.selectedDeviceId = null;
      commUi.deviceDraft = defaultDeviceDraft('modbus-tcp');
      commUi.diagResult = null;
      if (isAiProjectMode()) clearProfilePointsState();
      renderCollectors(pane, ctx);
    });
    if (!singleFocus && commUi._pickerModel) {
      commDevicePickerHandle = mountCommDevicePicker({
        containerEl: pane.querySelector('.comm-picker-bar'),
        model: commUi._pickerModel,
        iconHtml: winccIcon,
        escHtml,
        onSelectDevice: (deviceId) => {
          if (String(commUi.selectedDeviceId || '') === String(deviceId) && commUi.deviceDraft && String(commUi.deviceDraft.id || '') === String(deviceId)) return;
          if (selectDeviceById(deviceId)) {
            renderCollectors(pane, ctx);
          }
        },
      });
    }

    // Database-verified cascading Device Type → Brand → Model dropdowns
    pane.querySelector('#commCatTypeSel')?.addEventListener('change', (e) => {
      const nextTypeId = e.target.value;
      commUi.deviceDraft._catTypeId = nextTypeId;
      const validBrands = getCatalogBrandsForType(nextTypeId);
      if (commUi.deviceDraft._catBrandId && !validBrands.some(b => b.id === String(commUi.deviceDraft._catBrandId))) {
        commUi.deviceDraft._catBrandId = '';
        commUi.deviceDraft.modelId = '';
        commUi.deviceDraft.profileId = '';
        if (isAiProjectMode()) clearProfilePointsState();
      } else if (commUi.deviceDraft.modelId) {
        const validModels = getCatalogModelsFor(nextTypeId, commUi.deviceDraft._catBrandId);
        if (!validModels.some(m => m.id === String(commUi.deviceDraft.modelId))) {
          commUi.deviceDraft.modelId = '';
          commUi.deviceDraft.profileId = '';
          if (isAiProjectMode()) clearProfilePointsState();
        }
      }
      renderCollectors(pane, ctx);
    });

    pane.querySelector('#commCatBrandSel')?.addEventListener('change', (e) => {
      const nextBrandId = e.target.value;
      commUi.deviceDraft._catBrandId = nextBrandId;
      if (commUi.deviceDraft.modelId) {
        const validModels = getCatalogModelsFor(commUi.deviceDraft._catTypeId || '', nextBrandId);
        if (!validModels.some(m => m.id === String(commUi.deviceDraft.modelId))) {
          commUi.deviceDraft.modelId = '';
          commUi.deviceDraft.profileId = '';
          if (isAiProjectMode()) clearProfilePointsState();
        }
      }
      renderCollectors(pane, ctx);
    });

    pane.querySelector('#commCatModelSel')?.addEventListener('change', (e) => {
      const nextModelId = e.target.value;
      const prev = commUi.deviceDraft || defaultDeviceDraft('modbus-tcp');
      if (!nextModelId) {
        prev.modelId = '';
        prev.profileId = '';
        if (isAiProjectMode()) clearProfilePointsState();
        renderCollectors(pane, ctx);
        return;
      }
      const anyEntry = commUi.catalogEntries.find(x => String(x.modelId) === String(nextModelId));
      const profiles = getProfilesForModel(nextModelId);
      const existingProto = normalizeCommProtocol(prev.protocol);
      // Prefer a catalog profile matching the device's existing (e.g. AI-assigned) protocol
      const exactProtoMatch = existingProto ? findBestCatalogProfileFor(nextModelId, existingProto) : null;
      const matched = exactProtoMatch || profiles[0] || anyEntry;
      const targetChoice = exactProtoMatch
        ? catalogEntryToDriverChoice(exactProtoMatch)
        : (matched ? catalogEntryToDriverChoice(matched) : (toDriverChoice(prev) || 'modbus-tcp'));
      const { protocol: targetProtoRaw } = parseDriverChoice(targetChoice);
      const targetProto = normalizeCommProtocol(targetProtoRaw);

      let nextDraft = prev;
      if (targetProto !== existingProto) {
        nextDraft = defaultDeviceDraft(targetChoice);
        if (prev.id && commUi.config.devices.some(d => d.id === prev.id)) nextDraft.id = prev.id;
        if (prev.name) nextDraft.name = prev.name;
        if (prev.deviceType) nextDraft.deviceType = prev.deviceType;
        if (prev.catalogTypeId) nextDraft.catalogTypeId = prev.catalogTypeId;
        if (prev.host && nextDraft.host !== undefined) nextDraft.host = prev.host;
        if (prev.serialPath && nextDraft.serialPath !== undefined) nextDraft.serialPath = prev.serialPath;
        if (prev.unitId !== undefined && prev.unitId !== '' && nextDraft.unitId !== undefined) nextDraft.unitId = prev.unitId;
      } else {
        nextDraft.protocol = existingProto;
        ensureProtocolConnectionDefaults(nextDraft);
      }
      if (anyEntry) {
        nextDraft._catTypeId = String(anyEntry.typeId);
        nextDraft._catBrandId = String(anyEntry.brandId);
        nextDraft.deviceType = anyEntry.typeName || nextDraft.deviceType;
        nextDraft.brand = anyEntry.brandName || nextDraft.brand;
        nextDraft.model = anyEntry.modelName || nextDraft.model;
      }
      nextDraft.modelId = String(nextModelId);
      nextDraft.profileId = matched?.profileId ? String(matched.profileId) : '';
      commUi.deviceDraft = nextDraft;
      if (isAiProjectMode()) {
        if (nextDraft.profileId) ensureProfilePointsLoaded(nextDraft.profileId, nextDraft.id, true);
        else clearProfilePointsState();
      }
      renderCollectors(pane, ctx);
    });

    pane.querySelector('#commProtoDropdown')?.addEventListener('change', (e) => {
      const prev = commUi.deviceDraft || {};
      if (!e.target.value) {
        prev.protocol = '';
        prev.profileId = '';
        if (isAiProjectMode()) clearProfilePointsState();
        renderCollectors(pane, ctx);
        return;
      }
      const next = defaultDeviceDraft(e.target.value);
      if (prev.id && commUi.config.devices.some(d => d.id === prev.id)) next.id = prev.id;
      if (prev.name) next.name = prev.name;
      if (prev.deviceType) next.deviceType = prev.deviceType;
      if (prev.catalogTypeId) next.catalogTypeId = prev.catalogTypeId;
      if (prev.brand) next.brand = prev.brand;
      if (prev.model) next.model = prev.model;
      if (prev._catTypeId) next._catTypeId = prev._catTypeId;
      if (prev._catBrandId) next._catBrandId = prev._catBrandId;
      if (prev.modelId) {
        next.modelId = prev.modelId;
        const matched = findBestCatalogProfileFor(prev.modelId, next.protocol);
        next.profileId = matched?.profileId ? String(matched.profileId) : '';
      }
      commUi.deviceDraft = next;
      if (isAiProjectMode()) {
        if (next.profileId) ensureProfilePointsLoaded(next.profileId, next.id, true);
        else clearProfilePointsState();
      }
      renderCollectors(pane, ctx);
    });

    // Catalog Register Tags Selector bindings (AI Project mode)
    if (isAiProjectMode() && commUi.deviceDraft?.profileId) {
      wireProfilePointsTableEvents(pane);

      pane.querySelector('#commProfileTagSearch')?.addEventListener('input', (e) => {
        commUi.profilePointsSearch = e.target.value;
        const filtered = getFilteredProfilePoints();
        const countEl = pane.querySelector('#commProfileFilterCount');
        if (countEl) countEl.textContent = `${filtered.length.toLocaleString()} matching`;
        const tbody = pane.querySelector('#commProfilePointsBody');
        if (tbody) {
          tbody.innerHTML = renderProfilePointsRowsHtml();
          wireProfilePointsTableEvents(pane);
        }
      });

      pane.querySelector('#commProfileSelectVisibleBtn')?.addEventListener('click', () => {
        if (isStandaloneEnforced(ctx)) return;
        const filtered = getFilteredProfilePoints().slice(0, 200);
        const dev = commUi.deviceDraft;
        const tagLimit = commUi.tagSummary?.tagLimit ?? commUi.activeAiProject?.tagLimit ?? null;
        const otherTags = dev ? getOtherDevicesTagCount(dev.id) : 0;
        let curCount = getSelectedProfilePointsCount();
        let added = 0;
        let hitLimit = false;

        for (const pt of filtered) {
          const key = String(pt.pointId);
          const existing = commUi.selectedPointMap[key];
          if (existing?.selected) continue;
          if (tagLimit !== null && otherTags + curCount + 1 > tagLimit) {
            hitLimit = true;
            break;
          }
          commUi.selectedPointMap[key] = {
            ...(existing || {}),
            selected: true,
            tagName: existing?.tagName ?? pt.tagName ?? pt.defaultTagName ?? '',
          };
          curCount++;
          added++;
        }

        const tbody = pane.querySelector('#commProfilePointsBody');
        if (tbody) {
          tbody.innerHTML = renderProfilePointsRowsHtml();
          wireProfilePointsTableEvents(pane);
        }
        patchProfilePointsCounters(pane);
        if (hitLimit) {
          showToast(`Selected ${added} tag(s) — stopped at project tag limit (${tagLimit}).`);
        } else {
          showToast(`Selected ${added} visible register tag(s).`);
        }
      });

      pane.querySelector('#commProfileUnselectVisibleBtn')?.addEventListener('click', () => {
        if (isStandaloneEnforced(ctx)) return;
        const filtered = getFilteredProfilePoints().slice(0, 200);
        let removed = 0;
        for (const pt of filtered) {
          const key = String(pt.pointId);
          if (commUi.selectedPointMap[key]?.selected) {
            commUi.selectedPointMap[key] = {
              ...commUi.selectedPointMap[key],
              selected: false,
            };
            removed++;
          }
        }
        const tbody = pane.querySelector('#commProfilePointsBody');
        if (tbody) {
          tbody.innerHTML = renderProfilePointsRowsHtml();
          wireProfilePointsTableEvents(pane);
        }
        patchProfilePointsCounters(pane);
        showToast(`Unselected ${removed} visible register tag(s).`);
      });
    }
    pane.querySelectorAll('[data-df]').forEach(el => {
      const evt = el.tagName === 'SELECT' ? 'change' : 'input';
      el.addEventListener(evt, () => {
        commUi.deviceDraft[el.dataset.df] = el.value;
        if (el.dataset.df === 'endpointInput') {
          const preview = pane.querySelector('#commOpcDiscUrlPreview');
          if (preview) preview.textContent = String(el.value || '').trim() || 'Enter OPC UA endpoint URL above';
        }
        if (['name', 'host', 'endpointInput', 'unitId'].includes(el.dataset.df)) {
          if (!isStandaloneEnforced(ctx)) {
            refreshUneditedProfileTagNames(pane);
          }
          if (el.dataset.df !== 'name') {
            const nameInp = pane.querySelector('[data-df="name"]');
            if (nameInp) nameInp.placeholder = defaultNameForDraft(commUi.deviceDraft);
          }
        }
        if (el.dataset.df === '_rawRole') renderCollectors(pane, ctx);
      });
    });
    pane.querySelectorAll('[data-df-bool]').forEach(el => {
      el.addEventListener('change', () => { commUi.deviceDraft[el.dataset.dfBool] = el.checked; });
    });
    pane.querySelectorAll('[data-dc]').forEach(el => {
      const evt = el.tagName === 'SELECT' ? 'change' : 'input';
      el.addEventListener(evt, () => {
        commUi.deviceDraft.driverConfig = commUi.deviceDraft.driverConfig || {};
        commUi.deviceDraft.driverConfig[el.dataset.dc] = el.value;
        if (el.dataset.dc === 'framing') renderCollectors(pane, ctx);
      });
    });
    pane.querySelectorAll('[data-dc-bool]').forEach(el => {
      el.addEventListener('change', () => {
        commUi.deviceDraft.driverConfig = commUi.deviceDraft.driverConfig || {};
        commUi.deviceDraft.driverConfig[el.dataset.dcBool] = el.checked;
      });
    });
    pane.querySelector('#commDetectPortsBtn')?.addEventListener('click', async () => {
      try {
        const res = await apiJson('GET', '/api/communication/ports');
        const list = (res.ports || []).map(p => p.path || p).join(', ') || 'No COM ports detected.';
        commUi.diagResult = { ok: true, label: 'SERIAL PORTS', detail: list };
        renderCollectors(pane, ctx);
      } catch (err) {
        commUi.diagResult = { ok: false, label: 'PORT SCAN ERROR', detail: err.message };
        renderCollectors(pane, ctx);
      }
    });
    pane.querySelector('#ecatAutoNicBtn')?.addEventListener('click', () => {
      commUi.deviceDraft.driverConfig = { ...(commUi.deviceDraft.driverConfig || {}), interfaceName: 'auto' };
      commUi.diagResult = { ok: true, label: 'ETHERCAT NIC', detail: 'Set to auto — will auto-detect the connected Ethernet adapter on connect.' };
      renderCollectors(pane, ctx);
    });
    pane.querySelector('#ecatListNicsBtn')?.addEventListener('click', async () => {
      try {
        const res = await apiJson('POST', '/api/communication/ethercat/discover', { op: 'interfaces', version: commUi.deviceDraft.protocolVersion || '1.0.0' });
        commUi.ethercatInterfaces = res.interfaces || [];
        const physical = commUi.ethercatInterfaces.filter(n => n?.physical);
        commUi.diagResult = {
          ok: true,
          label: 'ETHERCAT NICS',
          detail: physical.length
            ? `Physical Ethernet adapters: ${physical.map(n => n.description || n.name).join(', ')}`
            : `Detected ${commUi.ethercatInterfaces.length} adapter(s).`,
        };
        renderCollectors(pane, ctx);
      } catch (err) {
        commUi.diagResult = { ok: false, label: 'ETHERCAT NIC SCAN', detail: err.message };
        renderCollectors(pane, ctx);
      }
    });
    pane.querySelector('#ecatScanSlavesBtn')?.addEventListener('click', async () => {
      try {
        const res = await apiJson('POST', '/api/communication/ethercat/discover', {
          op: 'auto-scan',
          interfaceName: commUi.deviceDraft.driverConfig?.interfaceName || 'auto',
          version: commUi.deviceDraft.protocolVersion || '1.0.0',
        });
        commUi.ethercatSlaves = res.slaves || [];
        if (Array.isArray(res.interfaces) && res.interfaces.length) {
          commUi.ethercatInterfaces = res.interfaces;
        }
        const scannedSummary = (res.scanned || []).map(s => `${s.description || s.name} (${s.ok ? `${s.slaveCount} slave(s)` : (s.error || 'no reply')})`).join('; ');
        if (commUi.ethercatSlaves.length) {
          commUi.diagResult = {
            ok: true,
            label: 'ETHERCAT AUTO-SCAN',
            detail: `Found ${commUi.ethercatSlaves.length} slave(s). Checked: ${scannedSummary}`,
          };
        } else {
          commUi.diagResult = {
            ok: false,
            label: 'ETHERCAT AUTO-SCAN',
            detail: `No EtherCAT slaves replied on any physical Ethernet adapter. Checked: ${scannedSummary || 'none'}.`,
          };
        }
        renderCollectors(pane, ctx);
      } catch (err) {
        commUi.diagResult = { ok: false, label: 'ETHERCAT SCAN', detail: err.message };
        renderCollectors(pane, ctx);
      }
    });
    pane.querySelectorAll('[data-pick-nic]').forEach(btn => {
      btn.addEventListener('click', () => {
        commUi.deviceDraft.driverConfig = { ...(commUi.deviceDraft.driverConfig || {}), interfaceName: btn.dataset.pickNic };
        renderCollectors(pane, ctx);
      });
    });
    pane.querySelectorAll('[data-pick-slave]').forEach(btn => {
      btn.addEventListener('click', () => {
        const sl = JSON.parse(btn.dataset.pickSlave);
        const curIf = String(commUi.deviceDraft.driverConfig?.interfaceName || '').trim();
        const isOnHost = commUi.ethercatInterfaces.some(n => (n?.name || n) === curIf);
        commUi.deviceDraft.name = sl.name || commUi.deviceDraft.name;
        commUi.deviceDraft.driverConfig = {
          ...(commUi.deviceDraft.driverConfig || {}),
          interfaceName: (!curIf || /^(auto|any|\*)$/i.test(curIf) || !isOnHost) ? 'auto' : curIf,
          position: sl.position,
          vendorId: sl.vendorId,
          productCode: sl.productCode,
          revision: sl.revision,
        };
        renderCollectors(pane, ctx);
      });
    });

    pane.querySelector('#commDiscoverOpcDevicesBtn')?.addEventListener('click', async () => {
      const rawUrl = String(formatOpcUaUrl(commUi.deviceDraft) || '').trim();
      const cleaned = cleanDeviceForApi(commUi.deviceDraft);
      const endpointUrl = formatOpcUaUrl(cleaned);
      if (!rawUrl || !cleaned.host) {
        commUi.opcUaDiscover = {
          ...commUi.opcUaDiscover,
          loading: false,
          endpointKey: rawUrl,
          error: 'Enter an OPC UA endpoint URL first (e.g. opc.tcp://host:port).',
          devices: [],
        };
        showToast('Enter an OPC UA endpoint URL first.');
        renderCollectors(pane, ctx);
        return;
      }
      commUi.opcUaDiscover = {
        ...commUi.opcUaDiscover,
        loading: true,
        endpointKey: endpointUrl,
        error: '',
        warnings: [],
      };
      renderCollectors(pane, ctx);
      try {
        const res = await apiJson('POST', '/api/communication/opc-ua/browse', { device: cleaned });
        const nodes = res.nodes || [];
        const groups = buildOpcUaDiscoveredDeviceGroups(nodes, cleaned.name || 'OPC UA Device');
        commUi.opcUaDiscover = {
          loading: false,
          endpointKey: endpointUrl,
          error: groups.length ? '' : 'No readable scalar OPC UA nodes found on this endpoint.',
          warnings: res.warnings || [],
          devices: groups,
          search: '',
          replaceEmptyGateway: true,
        };
        if (groups.length) {
          showToast(`Discovered ${groups.length} OPC UA device(s) with ${nodes.length} real tag(s).`);
        } else {
          showToast('No readable OPC UA tags discovered.');
        }
      } catch (err) {
        commUi.opcUaDiscover = {
          ...commUi.opcUaDiscover,
          loading: false,
          endpointKey: endpointUrl,
          error: err.message || String(err),
          devices: [],
        };
        showToast(`OPC UA discovery failed: ${err.message}`);
      }
      renderCollectors(pane, ctx);
    });

    pane.querySelector('#commOpcDiscSearch')?.addEventListener('input', (e) => {
      const pos = e.target.selectionStart;
      commUi.opcUaDiscover.search = e.target.value;
      renderCollectors(pane, ctx);
      const inp = pane.querySelector('#commOpcDiscSearch');
      if (inp) {
        inp.focus();
        try { inp.setSelectionRange(pos, pos); } catch {}
      }
    });

    pane.querySelector('#commOpcDiscSelectAllBtn')?.addEventListener('click', () => {
      const qLow = String(commUi.opcUaDiscover.search || '').trim().toLowerCase();
      for (const d of commUi.opcUaDiscover.devices || []) {
        if (!qLow || d.name.toLowerCase().includes(qLow)) d.selected = true;
      }
      renderCollectors(pane, ctx);
    });

    pane.querySelector('#commOpcDiscSelectNoneBtn')?.addEventListener('click', () => {
      const qLow = String(commUi.opcUaDiscover.search || '').trim().toLowerCase();
      for (const d of commUi.opcUaDiscover.devices || []) {
        if (!qLow || d.name.toLowerCase().includes(qLow)) d.selected = false;
      }
      renderCollectors(pane, ctx);
    });

    pane.querySelectorAll('[data-opc-disc-toggle]').forEach(cb => {
      cb.addEventListener('change', () => {
        const target = (commUi.opcUaDiscover.devices || []).find(d => d.key === cb.dataset.opcDiscToggle);
        if (target) target.selected = cb.checked;
        renderCollectors(pane, ctx);
      });
    });

    pane.querySelectorAll('[data-opc-disc-name]').forEach(inp => {
      inp.addEventListener('input', () => {
        const target = (commUi.opcUaDiscover.devices || []).find(d => d.key === inp.dataset.opcDiscName);
        if (target) target.name = inp.value;
      });
    });

    pane.querySelector('#commOpcDiscReplaceEmptyCb')?.addEventListener('change', (e) => {
      commUi.opcUaDiscover.replaceEmptyGateway = e.target.checked;
    });

    pane.querySelector('#commImportOpcDevicesBtn')?.addEventListener('click', async () => {
      const disc = commUi.opcUaDiscover;
      const selected = (disc.devices || []).filter(d => d.selected && d.nodes.length > 0);
      if (!selected.length) {
        showToast('Select at least one discovered OPC UA device to add.');
        return;
      }

      const template = cleanDeviceForApi(commUi.deviceDraft);
      const endpointUrl = formatOpcUaUrl(template);
      const removePlaceholder = Boolean(
        disc.replaceEmptyGateway !== false
        && commUi.config.devices.some(d => d.id === template.id)
        && commUi.config.mappings.filter(m => m.deviceId === template.id).length === 0
        && disc.devices.length >= 2
      );

      let nextDevices = removePlaceholder
        ? commUi.config.devices.filter(d => d.id !== template.id)
        : [...commUi.config.devices];
      const replacedDeviceIds = new Set();

      const resolvedEntries = selected.map((entry, idx) => {
        const cleanName = String(entry.name || `OPC UA Device ${idx + 1}`).trim().slice(0, 80) || `OPC UA Device ${idx + 1}`;
        const existing = findMatchingExistingOpcUaDevice(cleanName, endpointUrl, nextDevices);
        let devId;
        if (existing) {
          devId = existing.id;
          replacedDeviceIds.add(devId);
          nextDevices = nextDevices.map(d => d.id === devId ? {
            ...d,
            ...template,
            id: devId,
            name: cleanName,
          } : d);
        } else {
          const slug = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 28) || `dev${idx + 1}`;
          const rand = `${Date.now().toString(36).slice(-4)}${idx.toString(36)}`;
          devId = `dev_opc_${slug}_${rand}`.slice(0, 48);
          const newDev = {
            ...structuredClone(template),
            id: devId,
            name: cleanName,
          };
          delete newDev.modelId;
          delete newDev.profileId;
          delete newDev.catalogProtocolId;
          nextDevices.push(newDev);
        }
        return { devId, name: cleanName, nodes: entry.nodes };
      });

      let nextMappings = (commUi.config.mappings || []).filter(m => !replacedDeviceIds.has(m.deviceId));
      const usedTags = new Set(nextMappings.map(m => m.tag));
      const usedMappingIds = new Set(nextMappings.map(m => m.id));
      let addedTags = 0;

      for (const entry of resolvedEntries) {
        entry.nodes.forEach((node, nIdx) => {
          const tag = buildOpcUaRealTagName(entry.name, node.displayName || node.nodeId, usedTags);
          const shortDisplay = String(node.displayName || node.nodeId).split(' / ').pop().trim().slice(0, 155) || tag;
          let mapId = `map_${entry.devId}_${nIdx}_${Date.now().toString(36).slice(-3)}`.slice(0, 80);
          let dup = 2;
          while (usedMappingIds.has(mapId)) mapId = `${mapId.slice(0, 74)}_${dup++}`;
          usedMappingIds.add(mapId);
          const mapping = {
            id: mapId,
            deviceId: entry.devId,
            tag,
            displayName: shortDisplay,
            type: node.type || 'number',
            scale: 1,
            offset: 0,
            access: node.access === 'read-write' ? 'read-write' : 'read',
            enabled: true,
            driverFields: {
              nodeId: node.nodeId,
              ...(node.namespaceUri ? { namespaceUri: node.namespaceUri } : {}),
            },
          };
          nextMappings.push(mapping);
          addedTags++;
        });
      }

      if (isAiProjectMode()) {
        const tagLimit = commUi.tagSummary?.tagLimit ?? commUi.activeAiProject?.tagLimit ?? null;
        if (tagLimit !== null && nextMappings.length > tagLimit) {
          const msg = `Project tag limit (${tagLimit}) exceeded! Total tags would be ${nextMappings.length}. Increase the Tag Limit or select fewer devices.`;
          commUi.diagResult = { ok: false, label: 'TAG LIMIT EXCEEDED', detail: msg };
          showToast(msg);
          renderCollectors(pane, ctx);
          return;
        }
      }

      commUi.busy = true;
      renderCollectors(pane, ctx);
      try {
        const saved = await apiJson('POST', '/api/communication/settings', {
          scope: commUi.scope,
          config: { version: 1, devices: nextDevices, mappings: nextMappings },
        });
        commUi.config = saved.config;
        if (isAiProjectMode() && saved.tagSummary) syncTagSummaryFromServer(saved.tagSummary);
        const firstAdded = resolvedEntries[0];
        if (firstAdded) {
          selectDeviceById(firstAdded.devId);
        }
        await ensureLiveSession();
        commUi.diagResult = {
          ok: true,
          label: 'OPC UA DEVICES ADDED',
          detail: `Saved ${resolvedEntries.length} separate OPC UA device(s) with ${addedTags} real registered tag(s) into SQLite. Ready in Live Monitor, Alarms, Trends & Reports.`,
        };
        showToast(`Added ${resolvedEntries.length} separate OPC UA device(s) (${addedTags} real tags)!`);
        notifyShellDevicesChanged(
          `Imported ${resolvedEntries.length} OPC UA device(s) (${addedTags} tags)`,
          `Imported ${resolvedEntries.length} OPC UA device(s) · ${addedTags} tags`
        );
      } catch (err) {
        commUi.diagResult = { ok: false, label: 'OPC UA IMPORT FAILED', detail: err.message };
        showToast(`Import failed: ${err.message}`);
      } finally {
        commUi.busy = false;
        renderCollectors(pane, ctx);
      }
    });

    pane.querySelector('#commSaveDeviceBtn')?.addEventListener('click', async () => {
      if (isAiProjectMode()) {
        if (!commUi.deviceDraft?.protocol || !String(commUi.deviceDraft.protocol).trim()) {
          showToast('Select Brand & Model or Protocol first.');
          return;
        }
        const draftCopy = commUi.deviceDraft;
        const cleaned = cleanDeviceForApi(draftCopy);
        if (isOpcUa(cleaned.protocol) && !cleaned.host) {
          const msg = 'Enter an OPC UA endpoint URL first (e.g. opc.tcp://host:port).';
          commUi.diagResult = { ok: false, label: 'ENDPOINT URL REQUIRED', detail: msg };
          showToast(msg);
          renderCollectors(pane, ctx);
          return;
        }
        const typeEntry = draftCopy._catTypeId
          ? getCatalogTypesList().find(t => t.id === String(draftCopy._catTypeId))
          : null;
        const brandEntry = draftCopy._catBrandId
          ? getCatalogBrandsForType(draftCopy._catTypeId || '').find(b => b.id === String(draftCopy._catBrandId))
          : null;
        const modelEntry = cleaned.modelId
          ? commUi.catalogEntries.find(e => String(e.modelId) === String(cleaned.modelId))
          : null;
        const devicePayload = {
          ...cleaned,
          deviceType: modelEntry?.typeName || typeEntry?.name || draftCopy.deviceType || '',
          catalogTypeId: draftCopy._catTypeId || draftCopy.catalogTypeId || null,
          brand: modelEntry?.brandName || brandEntry?.name || draftCopy.brand || '',
          model: modelEntry?.modelName || draftCopy.model || '',
        };

        const enforcedStandalone = isStandaloneEnforced(ctx);
        const hasProfilePts = !enforcedStandalone && hasLoadedProfilePointsFor(draftCopy);
        let selectedPoints;
        if (hasProfilePts) {
          selectedPoints = commUi.profilePoints
            .filter(pt => commUi.selectedPointMap[String(pt.pointId)]?.selected)
            .map(pt => ({
              pointId: pt.pointId,
              tagName: String(commUi.selectedPointMap[String(pt.pointId)]?.tagName || pt.defaultTagName || '').trim(),
            }));
          const tagLimit = commUi.tagSummary?.tagLimit ?? commUi.activeAiProject?.tagLimit ?? null;
          const otherTags = getOtherDevicesTagCount(devicePayload.id);
          if (tagLimit !== null && otherTags + selectedPoints.length > tagLimit) {
            const rem = Math.max(0, tagLimit - otherTags);
            const msg = `Project tag limit (${tagLimit}) exceeded! ${otherTags} tags used by other devices (${rem} remaining, attempted ${selectedPoints.length}). Increase tag limit or unselect tags.`;
            commUi.diagResult = { ok: false, label: 'TAG LIMIT EXCEEDED', detail: msg };
            showToast(msg);
            renderCollectors(pane, ctx);
            return;
          }
        }

        commUi.busy = true;
        renderCollectors(pane, ctx);
        try {
          const projId = commUi.activeAiProject.id;
          const res = await apiJson('POST', `/api/projects/${encodeURIComponent(projId)}/save-device`, {
            device: devicePayload,
            selectedPoints: enforcedStandalone ? undefined : (hasProfilePts ? selectedPoints : undefined),
            replaceDeviceMappings: enforcedStandalone ? false : hasProfilePts,
          });
          commUi.config = res.config || commUi.config;
          if (res.tagSummary) syncTagSummaryFromServer(res.tagSummary);
          const savedId = res.device?.id || devicePayload.id;
          commUi.selectedDeviceId = savedId;
          if (isSingleDeviceFocusMode()) {
            window.__mergeSingleDeviceFocus = savedId;
          }
          delete commUi.mqttDrafts[savedId];
          const savedDev = commUi.config.devices.find(d => d.id === savedId) || res.device || devicePayload;
          commUi.deviceDraft = hydrateDraftCatalogMeta(structuredClone(savedDev));
          if (savedDev.protocol === 'raw-tcp') syncRawLayoutDraft(savedDev, true);
          if (savedDev.profileId) {
            ensureProfilePointsLoaded(savedDev.profileId, savedDev.id, true, false, enforcedStandalone);
          } else {
            clearProfilePointsState();
          }
          const savedCount = res.tagSummary?.currentDeviceTags
            ?? commUi.config.mappings.filter(m => m.deviceId === savedId).length;
          commUi.diagResult = enforcedStandalone
            ? {
                ok: true,
                label: 'CONNECTION SETTINGS SAVED',
                detail: `Updated connection parameters for "${savedDev.name}" (${savedDev.protocol}). Licensed tags preserved (${savedCount} active).`,
              }
            : {
                ok: true,
                label: 'SAVED TO PROJECT SQLITE',
                detail: `Saved "${savedDev.name}" (${savedDev.protocol}) with ${savedCount} tag(s) & synced to Device Config.`,
              };
          showToast(enforcedStandalone
            ? `Saved connection settings for "${savedDev.name}".`
            : `Saved "${savedDev.name}" (${savedCount} tags) & synced to Device Config.`);
          notifyShellDevicesChanged(
            `Saved device "${savedDev.name}" (${savedDev.brand || ''} ${savedDev.model || ''} · ${savedDev.protocol}, ${savedCount} tags)`.replace(/\s+/g, ' ').trim(),
            `Saved ${savedDev.name} (${savedCount} tags) · SQLite Synced`
          );
          const prevSessionId = commUi.sessionId;
          await ensureLiveSession().catch(() => {});
          if (prevSessionId && commUi.sessionId && prevSessionId !== commUi.sessionId) {
            apiJson('POST', '/api/communication/release', { sessionId: prevSessionId, lease: commUi.lease }).catch(() => {});
          }
        } catch (err) {
          commUi.diagResult = { ok: false, label: 'SAVE ERROR', detail: err.message };
          showToast(err.message);
        } finally {
          commUi.busy = false;
          renderCollectors(pane, ctx);
        }
        return;
      }

      // Global SQLite DB mode (100% preserved)
      const cleaned = cleanDeviceForApi(commUi.deviceDraft);
      if (isOpcUa(cleaned.protocol) && !cleaned.host) {
        const msg = 'Enter an OPC UA endpoint URL first (e.g. opc.tcp://host:port).';
        commUi.diagResult = { ok: false, label: 'ENDPOINT URL REQUIRED', detail: msg };
        showToast(msg);
        renderCollectors(pane, ctx);
        return;
      }
      commUi.busy = true;
      renderCollectors(pane, ctx);
      try {
        const existingIdx = commUi.config.devices.findIndex(d => d.id === cleaned.id);
        const nextDevices = [...commUi.config.devices];
        if (existingIdx >= 0) nextDevices[existingIdx] = cleaned;
        else nextDevices.push(cleaned);
        let saved = await apiJson('POST', '/api/communication/settings', {
          scope: commUi.scope,
          config: { version: 1, devices: nextDevices, mappings: commUi.config.mappings },
        });
        commUi.config = saved.config;
        commUi.selectedDeviceId = cleaned.id;
        delete commUi.mqttDrafts[cleaned.id];

        // Auto-load all database registers for the selected catalog profile into Live Monitor
        let importedMsg = '';
        if (cleaned.profileId) {
          const imp = await apiJson('POST', '/api/communication/profile-import', {
            scope: commUi.scope,
            deviceId: cleaned.id,
            profileId: Number(cleaned.profileId),
            replaceDeviceMappings: true,
          });
          commUi.config = imp.config;
          importedMsg = ` + ${imp.added} SQLite catalog register(s) auto-loaded for Live Monitor${imp.skipped ? ` (${imp.skipped} skipped)` : ''}.`;
        }

        const savedDev = commUi.config.devices.find(d => d.id === cleaned.id) || cleaned;
        commUi.deviceDraft = hydrateDraftCatalogMeta(structuredClone(savedDev));
        if (savedDev.protocol === 'raw-tcp') syncRawLayoutDraft(savedDev, true);
        commUi.diagResult = { ok: true, label: 'SAVED TO SQLITE', detail: `Device "${cleaned.name}" (${cleaned.protocol}) saved${importedMsg || '.'}` };
        showToast(`Saved ${cleaned.name}${importedMsg ? ` (${commUi.config.mappings.filter(m => m.deviceId === cleaned.id).length} registers loaded)` : ''}`);
        notifyShellDevicesChanged(
          `Saved device "${cleaned.name}" (${cleaned.protocol})`,
          `Saved ${cleaned.name} · SQLite Synced`
        );
        const prevSessionId = commUi.sessionId;
        await ensureLiveSession();
        if (prevSessionId && commUi.sessionId && prevSessionId !== commUi.sessionId) {
          apiJson('POST', '/api/communication/release', { sessionId: prevSessionId, lease: commUi.lease }).catch(() => {});
        }
      } catch (err) {
        commUi.diagResult = { ok: false, label: 'VALIDATION ERROR', detail: err.message };
        showToast(err.message);
      } finally {
        commUi.busy = false;
        renderCollectors(pane, ctx);
      }
    });

    pane.querySelector('#commPingBtn')?.addEventListener('click', async () => {
      try {
        const res = await apiJson('POST', '/api/communication/diagnose', { scope: commUi.scope, test: 'ping', deviceId: commUi.deviceDraft.id });
        commUi.diagResult = { ok: res.passed, label: `${res.test.toUpperCase()} · ${res.passed ? 'PASS' : 'FAILED'}`, detail: res.detail };
        renderCollectors(pane, ctx);
      } catch (err) {
        commUi.diagResult = { ok: false, label: 'PING ERROR', detail: err.message };
        renderCollectors(pane, ctx);
      }
    });

    pane.querySelector('#commPortTestBtn')?.addEventListener('click', async () => {
      try {
        const res = await apiJson('POST', '/api/communication/diagnose', { scope: commUi.scope, test: 'port', deviceId: commUi.deviceDraft.id });
        commUi.diagResult = { ok: res.passed, label: `${res.test.toUpperCase()} · ${res.passed ? 'PASS' : 'FAILED'}`, detail: res.detail };
        renderCollectors(pane, ctx);
      } catch (err) {
        commUi.diagResult = { ok: false, label: 'PORT TEST ERROR', detail: err.message };
        renderCollectors(pane, ctx);
      }
    });

    pane.querySelector('#commGoTagsBtn')?.addEventListener('click', () => {
      const dev = commUi.config.devices.find(d => d.id === commUi.deviceDraft.id) || commUi.config.devices[0];
      if (dev) {
        commUi.editingMappingId = null;
        commUi.rawArrayMode = false;
        commUi.mappingDraft = defaultMappingDraft(dev);
        syncRawLayoutDraft(dev, true);
      }
      if (isSingleDeviceFocusMode()) {
        window.__mergeSingleDeviceFocus = null;
        window.__winccShell?.setActiveView?.('collectors');
      }
      commUi.tab = 'tags';
      renderCollectors(pane, ctx);
    });

    pane.querySelector('#commGoMonitorFromSetupBtn')?.addEventListener('click', async () => {
      if (isSingleDeviceFocusMode()) {
        window.__mergeSingleDeviceFocus = null;
        window.__winccShell?.setActiveView?.('collectors');
      }
      commUi.tab = 'monitor';
      commUi.monitorPage = 1;
      await ensureLiveSession().catch(() => {});
      renderCollectors(pane, ctx);
    });

    pane.querySelector('#commDeleteDeviceBtn')?.addEventListener('click', async () => {
      if (isStandaloneEnforced(ctx)) return;
      const id = commUi.deviceDraft.id;
      const deletedName = commUi.deviceDraft?.name || id;
      try {
        if (isAiProjectMode()) {
          const projId = commUi.activeAiProject.id;
          const res = await apiJson('DELETE', `/api/projects/${encodeURIComponent(projId)}/devices/${encodeURIComponent(id)}`);
          commUi.config = res.config || { version: 1, devices: [], mappings: [] };
          if (res.tagSummary) syncTagSummaryFromServer(res.tagSummary);
          clearProfilePointsState();
          if (isSingleDeviceFocusMode() && String(window.__mergeSingleDeviceFocus) === String(id)) {
            window.__mergeSingleDeviceFocus = null;
          }
          if (commUi.config.devices.length) {
            selectDeviceById(commUi.config.devices[0].id);
          } else {
            commUi.selectedDeviceId = null;
            commUi.deviceDraft = defaultDeviceDraft('modbus-tcp');
          }
          await ensureLiveSession().catch(() => {});
          showToast('Device removed from project & Device Config.');
          notifyShellDevicesChanged(
            `Removed device "${deletedName}" from project`,
            `Removed ${deletedName} · Project Tree updated`
          );
          renderCollectors(pane, ctx);
          return;
        }
        const nextDevices = commUi.config.devices.filter(d => d.id !== id);
        const nextMappings = commUi.config.mappings.filter(m => m.deviceId !== id);
        const saved = await apiJson('POST', '/api/communication/settings', {
          scope: commUi.scope,
          config: { version: 1, devices: nextDevices, mappings: nextMappings },
        });
        commUi.config = saved.config;
        if (isSingleDeviceFocusMode() && String(window.__mergeSingleDeviceFocus) === String(id)) {
          window.__mergeSingleDeviceFocus = null;
        }
        commUi.deviceDraft = nextDevices[0] ? structuredClone(nextDevices[0]) : defaultDeviceDraft('modbus-tcp');
        commUi.selectedDeviceId = nextDevices[0]?.id || null;
        await ensureLiveSession();
        showToast('Device removed.');
        notifyShellDevicesChanged(
          `Removed device "${deletedName}"`,
          `Removed ${deletedName} · SQLite Synced`
        );
        renderCollectors(pane, ctx);
      } catch (err) {
        showToast(err.message);
      }
    });
  }

  // Step 2 bindings
  if (!singleFocus && commUi.tab === 'tags') {
    pane.querySelector('#commTagsUnlockKeyBtn')?.addEventListener('click', () => {
      openUnlockModalSafe(ctx, {});
    });
    pane.querySelectorAll('[data-tag-unlock-tag]').forEach(btn => {
      btn.addEventListener('click', () => {
        openUnlockModalSafe(ctx, {
          tag: btn.dataset.tagUnlockTag || '',
          pointName: btn.dataset.tagUnlockName || '',
          deviceName: btn.dataset.tagUnlockDev || '',
        });
      });
    });

    const activeTagDev = commUi.config.devices.find(d => d.id === commUi.mappingDraft?.deviceId) || commUi.config.devices[0] || null;
    if (!isStandaloneEnforced(ctx) && activeTagDev?.protocol === 'raw-tcp') {
      wireRawTcpLayoutBuilderEvents({
        root: pane,
        layout: syncRawLayoutDraft(activeTagDev),
        onChange: (nextLayout, rerender) => {
          commUi.rawLayoutDraft = nextLayout;
          if (rerender) renderCollectors(pane, ctx);
        },
        onApply: async () => {
          if (!commUi.rawLayoutDraft?.rows?.length) return;
          commUi.busy = true;
          renderCollectors(pane, ctx);
          try {
            const built = buildRawTcpMappingsForDevice(
              activeTagDev,
              { ...commUi.rawLayoutDraft, replace: true },
              commUi.config.mappings
            );
            const otherMappings = commUi.config.mappings.filter(m => m.deviceId !== activeTagDev.id);
            const nextMappings = [...otherMappings, ...built.mappings];
            const nextDevices = commUi.config.devices.map(d => (d.id === activeTagDev.id ? built.device : d));
            const saved = await apiJson('POST', '/api/communication/settings', {
              scope: commUi.scope,
              config: { version: 1, devices: nextDevices, mappings: nextMappings },
            });
            commUi.config = saved.config;
            const updatedDev = commUi.config.devices.find(d => d.id === activeTagDev.id) || built.device;
            if (commUi.deviceDraft?.id === updatedDev.id) {
              commUi.deviceDraft = hydrateDraftCatalogMeta(structuredClone(updatedDev));
            }
            commUi.editingMappingId = null;
            commUi.rawArrayMode = false;
            commUi.mappingDraft = defaultMappingDraft(updatedDev);
            syncRawLayoutDraft(updatedDev, true);
            const summary = `Applied ${built.mappings.length} Raw TCP tag(s) — Receive: ${built.receiveFrameBytes}B, Send: ${built.sendFrameBytes}B.`;
            commUi.diagResult = { ok: true, label: 'RAW TCP LAYOUT APPLIED', detail: summary };
            showToast(summary);
            await ensureLiveSession();
          } catch (err) {
            commUi.diagResult = { ok: false, label: 'RAW TCP LAYOUT ERROR', detail: err.message };
            showToast(err.message);
          } finally {
            commUi.busy = false;
            renderCollectors(pane, ctx);
          }
        },
      });
    }

    pane.querySelector('#commBackSetupBtn')?.addEventListener('click', () => {
      commUi.tab = 'devices';
      renderCollectors(pane, ctx);
    });
    pane.querySelector('#commCatProfileSel')?.addEventListener('change', (e) => {
      commUi.selectedCatalogProfileId = e.target.value;
      renderCollectors(pane, ctx);
    });
    pane.querySelector('#commImportProfileBtn')?.addEventListener('click', async () => {
      if (isStandaloneEnforced(ctx)) return;
      try {
        const res = await apiJson('POST', '/api/communication/profile-import', {
          scope: commUi.scope,
          deviceId: commUi.mappingDraft.deviceId,
          profileId: Number(commUi.selectedCatalogProfileId),
        });
        commUi.config = res.config;
        if (isAiProjectMode() && res.tagSummary) syncTagSummaryFromServer(res.tagSummary);
        const devNow = commUi.config.devices.find(d => d.id === commUi.mappingDraft?.deviceId);
        if (devNow?.protocol === 'raw-tcp') syncRawLayoutDraft(devNow, true);
        commUi.diagResult = { ok: true, label: 'CATALOG IMPORTED', detail: `Imported ${res.added} register point(s) into ${commUi.mappingDraft.deviceId}.` };
        showToast(`Imported ${res.added} registers from Device Knowledge Catalogue.`);
        notifyShellDevicesChanged(`Imported ${res.added} catalog tag(s)`, `Imported ${res.added} tags · SQLite Synced`);
        await ensureLiveSession();
        renderCollectors(pane, ctx);
      } catch (err) {
        commUi.diagResult = { ok: false, label: 'IMPORT FAILED', detail: err.message };
        showToast(err.message);
        renderCollectors(pane, ctx);
      }
    });
    pane.querySelector('#commTagDeviceSel')?.addEventListener('change', (e) => {
      const dev = commUi.config.devices.find(d => d.id === e.target.value);
      if (dev) {
        commUi.editingMappingId = null;
        commUi.rawArrayMode = false;
        commUi.mappingDraft = defaultMappingDraft(dev);
        syncRawLayoutDraft(dev, true);
        renderCollectors(pane, ctx);
      }
    });
    pane.querySelectorAll('[data-mf]').forEach(el => {
      const evt = el.tagName === 'SELECT' ? 'change' : 'input';
      el.addEventListener(evt, () => {
        if (activeTagDev?.protocol === 'raw-tcp' && el.dataset.mf === 'type') {
          if (el.value === 'array') {
            commUi.rawArrayMode = true;
            renderCollectors(pane, ctx);
            return;
          }
          commUi.rawArrayMode = false;
        }
        if (activeTagDev?.protocol === 'raw-tcp' && el.dataset.mf === 'access') {
          commUi.mappingDraft.access = el.value;
          if (!commUi.editingMappingId) {
            const devRows = commUi.config.mappings.filter(x => x.deviceId === activeTagDev.id && x.id !== commUi.mappingDraft.id);
            commUi.mappingDraft.driverFields = {
              ...(commUi.mappingDraft.driverFields || {}),
              byteOffset: nextRawTcpOffset(devRows, el.value === 'write' ? 'send' : 'receive'),
            };
          }
          renderCollectors(pane, ctx);
          return;
        }
        commUi.mappingDraft[el.dataset.mf] = el.value;
        if (['type', 'access', 'area', 's7Area'].includes(el.dataset.mf)) renderCollectors(pane, ctx);
      });
    });
    pane.querySelector('#commRawArrElemSel')?.addEventListener('change', (e) => {
      commUi.mappingDraft.type = e.target.value;
      renderCollectors(pane, ctx);
    });
    pane.querySelector('#commRawArrSizeInp')?.addEventListener('input', (e) => {
      commUi.rawArraySize = Math.max(1, Math.min(256, Math.trunc(Number(e.target.value) || 1)));
    });
    pane.querySelectorAll('[data-mdf]').forEach(el => {
      const evt = el.tagName === 'SELECT' ? 'change' : 'input';
      el.addEventListener(evt, () => {
        commUi.mappingDraft.driverFields = commUi.mappingDraft.driverFields || {};
        commUi.mappingDraft.driverFields[el.dataset.mdf] = el.value;
      });
    });
    pane.querySelector('#commBrowseOpcBtn')?.addEventListener('click', async () => {
      const dev = commUi.config.devices.find(d => d.id === commUi.mappingDraft.deviceId);
      try {
        const res = await apiJson('POST', '/api/communication/opc-ua/browse', { device: dev });
        commUi.opcUaBrowsedNodes = res.nodes || [];
        showToast(`Discovered ${commUi.opcUaBrowsedNodes.length} OPC UA node(s).`);
        renderCollectors(pane, ctx);
      } catch (err) {
        commUi.diagResult = { ok: false, label: 'OPC UA BROWSE FAILED', detail: err.message };
        renderCollectors(pane, ctx);
      }
    });
    pane.querySelector('#commPickOpcNodeSel')?.addEventListener('change', (e) => {
      const node = commUi.opcUaBrowsedNodes.find(n => n.nodeId === e.target.value);
      if (node) {
        commUi.mappingDraft.tag = commUi.mappingDraft.tag || node.displayName.replace(/[^A-Za-z0-9_.]+/g, '_');
        commUi.mappingDraft.displayName = node.displayName;
        commUi.mappingDraft.type = node.type || 'number';
        commUi.mappingDraft.driverFields = { ...(commUi.mappingDraft.driverFields || {}), nodeId: node.nodeId, namespaceUri: node.namespaceUri || '' };
        renderCollectors(pane, ctx);
      }
    });

    pane.querySelector('#commSaveTagBtn')?.addEventListener('click', async () => {
      if (isStandaloneEnforced(ctx)) return;
      try {
        const dev = commUi.config.devices.find(d => d.id === commUi.mappingDraft.deviceId);
        if (dev?.protocol === 'raw-tcp') {
          const previous = commUi.config.mappings.find(x => x.id === commUi.mappingDraft.id);
          const cleanedBase = cleanMappingForApi(commUi.mappingDraft, dev);
          const isSend = cleanedBase.access === 'write' || cleanedBase.access === 'read-write';
          const isRecv = cleanedBase.access !== 'write';
          const area = cleanedBase.access === 'write' ? 'send' : 'receive';
          const devRows = commUi.config.mappings.filter(x => x.deviceId === dev.id && x.id !== cleanedBase.id);
          const startOffset = Number.isInteger(Number(cleanedBase.driverFields?.byteOffset))
            ? Number(cleanedBase.driverFields.byteOffset)
            : nextRawTcpOffset(devRows, area);
          const width =
            cleanedBase.type === 'string'
              ? Math.max(1, Number(cleanedBase.driverFields?.byteLength) || 16)
              : rawTcpScalarWidth(cleanedBase.type === 'float64' ? 'number' : cleanedBase.type);
          const existingCount = devRows.filter(x => (area === 'send' ? x.access === 'write' : x.access !== 'write')).length;
          const autoLabel = `${area === 'send' ? 'Send_' : 'Recv_'}${existingCount + 1}`;
          const rawName = String(cleanedBase.tag || '').trim();
          const baseTag = rawName || `${dev.name}.${autoLabel}`;
          const baseDisplay = String(cleanedBase.displayName || '').trim() || (rawName ? undefined : autoLabel);
          const count = !previous && commUi.rawArrayMode ? Math.max(1, Math.min(256, Math.trunc(commUi.rawArraySize) || 1)) : 1;
          const used = new Set(commUi.config.mappings.filter(x => x.id !== cleanedBase.id).map(x => x.tag));
          const newItems = [];
          for (let i = 0; i < count; i++) {
            const offset = startOffset + i * width;
            let tag = count > 1 ? `${baseTag}_${i + 1}` : baseTag;
            let n = 2;
            while (used.has(tag)) tag = `${baseTag}_${count > 1 ? `${i + 1}_` : ''}${n++}`;
            used.add(tag);
            const displayName = count > 1 ? `${baseDisplay || autoLabel}[${i + 1}]` : baseDisplay;
            const item = {
              ...cleanedBase,
              id: i === 0 ? cleanedBase.id : `map_${Date.now().toString(36)}_${i}_${Math.random().toString(36).slice(2, 6)}`,
              tag,
              access: cleanedBase.access || 'read',
              enabled: cleanedBase.enabled !== false,
              driverFields: {
                ...(cleanedBase.driverFields || {}),
                byteOffset: offset,
                byteOrder: cleanedBase.driverFields?.byteOrder || 'BE',
                ...(cleanedBase.type === 'string' ? { byteLength: width } : {}),
              },
            };
            if (displayName) item.displayName = displayName;
            newItems.push(item);
          }

          let nextMappings = previous
            ? commUi.config.mappings.map(x => (x.id === cleanedBase.id ? newItems[0] : x))
            : [...commUi.config.mappings, ...newItems];
          let nextDevices = commUi.config.devices;

          if (isSend) {
            const groupId = devRows.find(x => x.streamWrite?.groupId)?.streamWrite?.groupId || `${dev.name.replace(/[^\w.-]+/g, '_')}_send_area`;
            const sendRows = nextMappings.filter(x => x.deviceId === dev.id && (x.access === 'write' || x.access === 'read-write'));
            const maxSendEnd = Math.max(
              ...sendRows.map(x => {
                const off = Number(x.driverFields?.byteOffset) || 0;
                const w = typeof x.driverFields?.byteLength === 'number'
                  ? x.driverFields.byteLength
                  : rawTcpScalarWidth(x.type === 'float64' ? 'number' : x.type);
                return Math.max(off + w, x.streamWrite?.frameBytes || 0);
              }),
              1
            );
            nextMappings = nextMappings.map(x =>
              x.deviceId === dev.id && (x.access === 'write' || x.access === 'read-write')
                ? { ...x, streamWrite: { groupId: x.streamWrite?.groupId || groupId, frameBytes: maxSendEnd }, writeEnabled: true }
                : x
            );
          }
          if (isRecv && (dev.driverConfig?.framing ?? 'fixed') === 'fixed') {
            const needed = startOffset + count * width;
            const currentBytes = Number(dev.driverConfig?.frameBytes) || 0;
            if (needed > currentBytes) {
              const updatedDev = { ...dev, driverConfig: { ...(dev.driverConfig || {}), frameBytes: needed } };
              nextDevices = commUi.config.devices.map(d => (d.id === dev.id ? updatedDev : d));
            }
          }

          const saved = await apiJson('POST', '/api/communication/settings', {
            scope: commUi.scope,
            config: { version: 1, devices: nextDevices, mappings: nextMappings },
          });
          commUi.config = saved.config;
          const updatedDev = commUi.config.devices.find(d => d.id === dev.id) || dev;
          if (commUi.deviceDraft?.id === updatedDev.id) {
            commUi.deviceDraft = hydrateDraftCatalogMeta(structuredClone(updatedDev));
          }
          commUi.editingMappingId = null;
          commUi.rawArrayMode = false;
          commUi.mappingDraft = defaultMappingDraft(updatedDev);
          syncRawLayoutDraft(updatedDev, true);
          const msg = count > 1 ? `${count} Raw TCP array tags registered on ${updatedDev.name}.` : `Tag "${newItems[0].tag}" registered on ${updatedDev.name}.`;
          commUi.diagResult = { ok: true, label: 'TAG SAVED', detail: msg };
          showToast(msg);
          await ensureLiveSession();
          renderCollectors(pane, ctx);
          return;
        }

        const cleaned = cleanMappingForApi(commUi.mappingDraft, dev);
        const idx = commUi.config.mappings.findIndex(x => x.id === cleaned.id);
        const nextMappings = [...commUi.config.mappings];
        if (idx >= 0) nextMappings[idx] = cleaned;
        else nextMappings.push(cleaned);
        const saved = await apiJson('POST', '/api/communication/settings', {
          scope: commUi.scope,
          config: { version: 1, devices: commUi.config.devices, mappings: nextMappings },
        });
        commUi.config = saved.config;
        if (isAiProjectMode() && saved.tagSummary) syncTagSummaryFromServer(saved.tagSummary);
        commUi.editingMappingId = null;
        commUi.mappingDraft = defaultMappingDraft(dev);
        commUi.diagResult = { ok: true, label: 'TAG SAVED', detail: `Tag "${cleaned.tag}" registered on ${dev.name}.` };
        showToast(`Saved tag ${cleaned.tag}`);
        notifyShellDevicesChanged(`Saved tag "${cleaned.tag}" on ${dev.name}`, `Saved tag ${cleaned.tag}`);
        await ensureLiveSession();
        renderCollectors(pane, ctx);
      } catch (err) {
        commUi.diagResult = { ok: false, label: 'TAG VALIDATION ERROR', detail: err.message };
        showToast(err.message);
        renderCollectors(pane, ctx);
      }
    });

    pane.querySelector('#commClearTagBtn')?.addEventListener('click', () => {
      const dev = commUi.config.devices.find(d => d.id === commUi.mappingDraft.deviceId) || commUi.config.devices[0];
      commUi.editingMappingId = null;
      commUi.rawArrayMode = false;
      commUi.mappingDraft = defaultMappingDraft(dev);
      renderCollectors(pane, ctx);
    });

    pane.querySelector('#commGoMonitorBtn')?.addEventListener('click', async () => {
      commUi.tab = 'monitor';
      await ensureLiveSession().catch(() => {});
      renderCollectors(pane, ctx);
    });

    pane.querySelectorAll('[data-read-test]').forEach(btn => {
      btn.addEventListener('click', async () => {
        try {
          const res = await apiJson('POST', '/api/communication/diagnose', {
            scope: commUi.scope,
            test: 'read',
            deviceId: btn.dataset.devId,
            mappingId: btn.dataset.readTest,
          });
          commUi.diagResult = { ok: res.passed, label: `READ TEST · ${res.passed ? 'PASS' : 'FAILED'}`, detail: res.detail };
          renderCollectors(pane, ctx);
        } catch (err) {
          commUi.diagResult = { ok: false, label: 'READ TEST ERROR', detail: err.message };
          renderCollectors(pane, ctx);
        }
      });
    });

    pane.querySelectorAll('[data-edit-tag]').forEach(btn => {
      btn.addEventListener('click', () => {
        if (isStandaloneEnforced(ctx)) return;
        const found = commUi.config.mappings.find(x => x.id === btn.dataset.editTag);
        if (found) {
          commUi.editingMappingId = found.id;
          commUi.rawArrayMode = false;
          commUi.mappingDraft = structuredClone(found);
          renderCollectors(pane, ctx);
        }
      });
    });

    pane.querySelectorAll('[data-remove-tag]').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (isStandaloneEnforced(ctx)) return;
        const nextMappings = commUi.config.mappings.filter(x => x.id !== btn.dataset.removeTag);
        const saved = await apiJson('POST', '/api/communication/settings', {
          scope: commUi.scope,
          config: { version: 1, devices: commUi.config.devices, mappings: nextMappings },
        });
        commUi.config = saved.config;
        if (isAiProjectMode() && saved.tagSummary) syncTagSummaryFromServer(saved.tagSummary);
        const devNow = commUi.config.devices.find(d => d.id === commUi.mappingDraft?.deviceId);
        if (devNow?.protocol === 'raw-tcp') syncRawLayoutDraft(devNow, true);
        await ensureLiveSession();
        showToast('Tag removed.');
        notifyShellDevicesChanged('Removed tag mapping', 'Tag mapping removed · SQLite Synced');
        renderCollectors(pane, ctx);
      });
    });
  }

  // Step 3 bindings
  if (!singleFocus && commUi.tab === 'monitor') {
    wireMonitorDeviceButtons(pane);
    wireMonitorWriteButtons(pane);
    wireMonitorPagerButtons(pane);
    wireMonitorGroupSelect(pane);
    wireMqttPublishEvents(pane);
    pane.querySelector('#commMonitorSearchInput')?.addEventListener('input', (e) => {
      commUi.monitorQ = e.target.value;
      commUi.monitorPage = 1;
      const computed = buildMonitorPageRowModels();
      const { allRows, filtered } = computed;
      const countEl = pane.querySelector('#commMonitorCountChip');
      if (countEl) countEl.textContent = `${filtered.length.toLocaleString()} / ${allRows.length.toLocaleString()} Tags`;
      const pagerEl = pane.querySelector('#commMonitorPagerBox');
      if (pagerEl) {
        const nextPagerHtml = renderMonitorPagerHtml(filtered.length);
        pagerEl.dataset.lastHtml = nextPagerHtml;
        pagerEl.innerHTML = nextPagerHtml;
        wireMonitorPagerButtons(pane);
      }
      patchMonitorTagsBody(pane, computed);
    });
    pane.querySelector('#commMonitorAllDevicesBtn')?.addEventListener('click', () => {
      commUi.monitorDeviceId = 'all';
      commUi.monitorGroup = 'all';
      commUi.monitorPage = 1;
      patchMonitorPane(pane);
    });
    pane.querySelector('#commConnectAllBtn')?.addEventListener('click', async () => {
      const configuredDevs = (commUi.config.devices || []).filter(d => typeof d?.protocol === 'string' && d.protocol.trim().length > 0);
      if (!configuredDevs.length) return;
      try {
        if (!commUi.sessionId) await ensureLiveSession();
        let lastSnap = commUi.snapshot;
        let startedCount = 0;
        for (const d of configuredDevs) {
          const st = lastSnap?.devices?.find(x => x.id === d.id);
          if (st?.desired || st?.state === 'connected') continue;
          lastSnap = await apiJson('POST', '/api/communication/connect', {
            sessionId: commUi.sessionId,
            lease: commUi.lease,
            deviceId: d.id,
          });
          startedCount++;
        }
        commUi.snapshotSeq++;
        if (lastSnap) commUi.snapshot = lastSnap;
        syncShellOnlineIndicator(commUi.snapshot);
        startMonitorPolling();
        showToast(startedCount > 0 ? `Connecting ${startedCount} device(s)…` : 'All configured devices are already connected.');
        renderCollectors(pane, ctx);
      } catch (err) {
        commUi.diagResult = { ok: false, label: 'CONNECT FAILED', detail: err.message };
        showToast(err.message);
        renderCollectors(pane, ctx);
      }
    });
    pane.querySelector('#commDisconnectAllBtn')?.addEventListener('click', async () => {
      try {
        if (!commUi.sessionId) return;
        const snap = await apiJson('POST', '/api/communication/disconnect', { sessionId: commUi.sessionId, lease: commUi.lease });
        commUi.snapshot = snap;
        syncShellOnlineIndicator(snap);
        stopMonitorPolling();
        showToast('Disconnected all devices.');
        renderCollectors(pane, ctx);
      } catch (err) {
        showToast(err.message);
      }
    });
    pane.querySelector('#commRefreshMonitorBtn')?.addEventListener('click', async () => {
      try {
        if (!commUi.sessionId) await ensureLiveSession();
        if (commUi.sessionId) {
          const snap = await apiJson('GET', `/api/communication/status?id=${encodeURIComponent(commUi.sessionId)}&lease=${encodeURIComponent(commUi.lease)}`);
          commUi.snapshotSeq++;
          commUi.snapshot = snap;
          patchMonitorPane(pane);
        }
        showToast('Live connection status refreshed.');
      } catch (err) {
        showToast(err.message);
      }
    });
  }
}

export function patchCollectorsTick() {
  // No simulator ticks in MERGE AI SCADA SYSTEM BUILDER — Live Monitor polls real device values directly.
}
