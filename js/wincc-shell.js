// MERGE AI SCADA SYSTEM BUILDER — Siemens TIA Portal / WinCC RT Professional Shell
// Manages the 4-zone engineering shell, top menu & toolbar, collapsible Project Tree,
// Details View, Bottom Inspector (Properties / Info / Diagnostics), Workflow Gating,
// Open Editor Tabs, and Status Bar. Zero emojis — uniform technical SVG icons only.

import { winccIcon } from './wincc-icons.js';
import { escHtml } from './utils.js';
import {
  groupDevicesForTree,
  normalizeProtocolLabel,
} from './project-tree-grouping.js';
import {
  attachVerticalSplitter,
  createSplitterStorageAdapter,
} from '../modules/workspace-splitter/index.js';

const SIDEBAR_WIDTH_STORAGE_KEY = 'merge_scada_tia_sidebar_width_v1';
let sidebarSplitter = null;
let sidebarResizeRaf = 0;

export const WINCC_FEATURES = Object.freeze([
  { id: 'overview-matrix', label: 'Feature Matrix & Preflight', icon: 'feature-preflight', moduleId: 'feature-builder', isOverview: true },
  { id: 'real-time-overview', label: 'Real-Time Overview', icon: 'feature-overview', moduleId: 'feature-builder' },
  { id: 'tag-list', label: 'Tag List', icon: 'feature-tag-list', moduleId: 'feature-builder' },
  { id: 'alarms', label: 'Alarms', icon: 'feature-alarms', moduleId: 'feature-builder' },
  { id: 'historian', label: 'Historian', icon: 'feature-historian', moduleId: 'feature-builder' },
  { id: 'trends', label: 'Trends', icon: 'feature-trends', moduleId: 'feature-builder' },
  { id: 'reports', label: 'Reports', icon: 'feature-reports', moduleId: 'feature-builder' },
  { id: 'event-log', label: 'Event Log', icon: 'feature-event-log', moduleId: 'feature-builder' },
  { id: 'scheduler', label: 'Scheduler', icon: 'feature-scheduler', moduleId: 'feature-builder' },
  { id: 'recipes', label: 'Recipes', icon: 'feature-recipes', moduleId: 'feature-builder' },
  { id: 'ask-ai', label: 'Ask AI', icon: 'feature-ask-ai', moduleId: 'feature-builder' },
  { id: 'redundancy', label: 'Redundancy (HA)', icon: 'redundancy', moduleId: 'redundancy' },
  { id: 'design-studio', label: 'Design Studio', icon: 'feature-design', moduleId: 'design-studio' },
  { id: 'unlock', label: 'Tag Unlock Keys', icon: 'feature-unlock', moduleId: 'feature-builder', isSpecial: true },
]);

const UNLOCK_TAG_LIMIT_FEATURE = Object.freeze({
  id: 'unlock-tag-limit',
  label: 'Unlock Tag Limit',
  icon: 'feature-unlock',
  moduleId: 'license-manager',
  isSpecial: true,
  adminOnly: true,
});

const FEATURE_META_BY_ID = new Map([
  ...WINCC_FEATURES.map((f) => [f.id, f]),
  [UNLOCK_TAG_LIMIT_FEATURE.id, UNLOCK_TAG_LIMIT_FEATURE],
]);

const shellState = {
  initialized: false,
  bridge: null,
  activeProject: null, // Active scope project (Main or selected Sub-SCADA) for backward compatibility
  mainProject: null, // Root Main SCADA project
  activeScopeProject: null, // Currently selected Main or Sub-SCADA project
  mainDevices: [],
  mainMappings: [],
  subScadas: [], // Array of Sub-SCADA objects with normalized devices[] & mappings[]
  assignmentsByMainDeviceId: {}, // { [mainDevId]: [{ subScadaId, subScadaName, subDeviceId }] }
  deviceGroupModeByScope: new Map(), // projectId -> 'device' | 'protocol'
  devices: [],
  mappings: [],
  selectedDeviceId: null,
  selectedFeatureId: null,
  activeView: 'welcome',
  activeModuleId: null,
  activeP4Section: null,
  activeTreeKey: 'welcome',
  featuresUnlockedByProject: new Map(),
  unlockTagLimitRevealedByProject: new Map(),
  featurePlansByProject: new Map(),
  featurePlan: null,
  expandedNodes: new Set(['root', 'devices', 'features']),
  sidebarCollapsed: false,
  detailsCollapsed: false,
  inspectorCollapsed: true,
  inspectorTab: 'properties',
  searchQuery: '',
  infoLog: [],
  openTabs: [],
  deviceFetchSeq: 0,
  hierarchyFetchSeq: 0,
  planFetchSeq: 0,
  subScadaDropBusy: false,
  clockTimer: null,
  statusText: 'MERGE AI SCADA SYSTEM BUILDER ready · SQLite Connected',
  statusLevel: 'ok',
  online: true,
  standaloneStatus: null,
  // Thin presentation mirror of Design Studio's dynamic zone sub-tree (pushed via setDesignZones)
  designZones: [],
  activeDesignZoneId: 'main',
  designZonesCollapsed: false,
  designAlarmRollups: {},
  designZonesSignature: '',
  // Thin presentation state for Design Studio Focus Shell (zero business logic)
  designFocus: {
    active: false,
    ownerSeq: 0,
    ownerId: null,
    sidebarTab: 'tree', // 'tree' | 'design-tool'
    clientPreview: false,
    callbacks: null,
    layoutListeners: new Set(),
  },
  // Non-blocking Designer AI rail toggle & background activity indicator
  designerAiPrevView: null,
  designerAiActivity: { runningCount: 0, readyCount: 0 },
};

function getRootProject() {
  return shellState.mainProject || shellState.activeProject || null;
}

function getActiveScopeProject() {
  return shellState.activeScopeProject || shellState.activeProject || shellState.mainProject || null;
}

function getDeviceGroupMode(scopeId) {
  const key = String(scopeId || '').trim();
  if (!key) return 'device';
  return shellState.deviceGroupModeByScope.get(key) === 'protocol' ? 'protocol' : 'device';
}

function setDeviceGroupMode(scopeId, mode) {
  const key = String(scopeId || '').trim();
  if (!key) return;
  const nextMode = mode === 'protocol' ? 'protocol' : 'device';
  shellState.deviceGroupModeByScope.set(key, nextMode);
  const rootId = String(getRootProject()?.id || '');
  if (key === rootId) {
    shellState.expandedNodes.add('root');
    shellState.expandedNodes.add('devices');
  } else {
    shellState.expandedNodes.add('root');
    shellState.expandedNodes.add(`sub:${key}`);
    shellState.expandedNodes.add(`sub:${key}:devices`);
  }
  renderProjectTree();
}

function findScopeProjectById(scopeId) {
  const sid = String(scopeId || '').trim();
  if (!sid) return getActiveScopeProject();
  if (shellState.mainProject && String(shellState.mainProject.id) === sid) {
    return shellState.mainProject;
  }
  const sub = (shellState.subScadas || []).find((s) => String(s.id) === sid);
  if (sub) return sub;
  if (shellState.activeProject && String(shellState.activeProject.id) === sid) {
    return shellState.activeProject;
  }
  return null;
}

function getDevicesForScope(scopeId) {
  const sid = String(scopeId || '').trim();
  const rootId = String(shellState.mainProject?.id || '');
  if (!sid || sid === rootId) {
    return shellState.mainDevices.length > 0 || shellState.mainProject
      ? shellState.mainDevices
      : shellState.devices;
  }
  const sub = (shellState.subScadas || []).find((s) => String(s.id) === sid);
  return Array.isArray(sub?.devices) ? sub.devices : [];
}

function getMappingsForScope(scopeId) {
  const sid = String(scopeId || '').trim();
  const rootId = String(shellState.mainProject?.id || '');
  if (!sid || sid === rootId) {
    return shellState.mainProject ? shellState.mainMappings : shellState.mappings;
  }
  const sub = (shellState.subScadas || []).find((s) => String(s.id) === sid);
  return Array.isArray(sub?.mappings) ? sub.mappings : [];
}

function syncActiveScopeViewProjection() {
  const scope = getActiveScopeProject();
  if (!scope?.id) {
    shellState.devices = [];
    shellState.mappings = [];
    shellState.featurePlan = null;
    return;
  }
  shellState.activeProject = scope;
  shellState.devices = getDevicesForScope(scope.id);
  shellState.mappings = getMappingsForScope(scope.id);
  shellState.featurePlan = shellState.featurePlansByProject.get(String(scope.id)) || null;
}

function nowTimeStr() {
  try {
    return new Date().toTimeString().slice(0, 8);
  } catch {
    return '00:00:00';
  }
}

export function winccLogInfo(level = 'info', msg = '') {
  const cleanMsg = String(msg || '').trim();
  if (!cleanMsg) return;
  const lvl = ['ok', 'info', 'warn', 'error'].includes(String(level).toLowerCase())
    ? String(level).toLowerCase()
    : 'info';
  shellState.infoLog.unshift({ ts: nowTimeStr(), level: lvl, msg: cleanMsg });
  if (shellState.infoLog.length > 120) {
    shellState.infoLog.length = 120;
  }
  if (shellState.initialized && !shellState.inspectorCollapsed && shellState.inspectorTab === 'info') {
    renderInspectorBody();
  }
}

function injectStaticIcons() {
  document.querySelectorAll('[data-tia-icon]').forEach((el) => {
    const key = el.getAttribute('data-tia-icon');
    const size = Number(el.getAttribute('data-tia-icon-size') || 14);
    if (key) {
      el.innerHTML = winccIcon(key, size);
      el.style.display = 'inline-flex';
      el.style.alignItems = 'center';
    }
  });
}

// Scoped ISA-18.2 zone alarm badge & OT quality dot styles injected once by the thin shell
// so we avoid modifying unrelated shared stylesheets while supporting blink/solid states.
function injectDesignZoneStyles() {
  if (typeof document === 'undefined' || document.getElementById('tia-design-zone-styles')) return;
  const style = document.createElement('style');
  style.id = 'tia-design-zone-styles';
  style.textContent = `
    @keyframes tiaZoneAlarmBlink {
      0%, 49% { opacity: 1; }
      50%, 100% { opacity: 0.35; }
    }
    .tia-zone-indicators {
      margin-left: auto;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      flex-shrink: 0;
    }
    .tia-zone-qdot {
      display: inline-block;
      width: 7px;
      height: 7px;
      border-radius: 50%;
      flex-shrink: 0;
      box-sizing: border-box;
    }
    .tia-zone-qdot.bad {
      background: #9333ea;
      border: 1px solid #581c87;
    }
    .tia-zone-qdot.stale {
      background: #d97706;
      border: 1px solid #92400e;
    }
    .tia-zone-alarm-badge {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 16px;
      height: 15px;
      padding: 0 4px;
      border-radius: 2px;
      border: 1px solid #c42b2b;
      background: #c42b2b;
      color: #ffffff;
      font-family: var(--font-mono, Consolas, 'Courier New', monospace);
      font-size: 9.5px;
      font-weight: 700;
      line-height: 13px;
      flex-shrink: 0;
    }
    .tia-zone-alarm-badge.crit { background: #c42b2b; border-color: #8f1d1d; color: #ffffff; }
    .tia-zone-alarm-badge.high { background: #d9531e; border-color: #9a3412; color: #ffffff; }
    .tia-zone-alarm-badge.med  { background: #d97706; border-color: #92400e; color: #ffffff; }
    .tia-zone-alarm-badge.low  { background: #2d5991; border-color: #1d406b; color: #ffffff; }
    .tia-zone-alarm-badge.blink {
      animation: tiaZoneAlarmBlink 1s steps(2, start) infinite;
    }
    .tia-zone-alarm-badge.solid {
      animation: none;
      opacity: 1;
    }
    @media (prefers-reduced-motion: reduce) {
      .tia-zone-alarm-badge.blink { animation: none; box-shadow: 0 0 0 1px rgba(196, 43, 43, 0.55); }
    }
  `;
  document.head.appendChild(style);
}

function resetDesignZonesState() {
  shellState.designZones = [];
  shellState.activeDesignZoneId = 'main';
  shellState.designAlarmRollups = {};
  shellState.designZonesSignature = '';
}

function normalizeDesignZonesList(rawZones) {
  if (!Array.isArray(rawZones)) return [];
  const list = [];
  const seen = new Set();
  for (let i = 0; i < rawZones.length; i += 1) {
    const z = rawZones[i];
    if (!z || typeof z !== 'object') continue;
    const id = String(z.zoneId ?? z.id ?? '').trim();
    if (!id || id === 'main' || seen.has(id)) continue;
    seen.add(id);
    const name = String(z.name ?? z.label ?? id).trim() || id;
    list.push({ id, zoneId: id, name });
  }
  return list;
}

function normalizeAlarmRollupsMap(rawRollups) {
  const out = {};
  if (!rawRollups || typeof rawRollups !== 'object') return out;
  const entries = rawRollups instanceof Map
    ? Array.from(rawRollups.entries())
    : Object.entries(rawRollups);
  for (const [k, v] of entries) {
    const key = String(k || '').trim();
    if (!key || !v || typeof v !== 'object') continue;
    const totalActive = Number(v.totalActive ?? v.activeCount ?? 0) || 0;
    const unackedCount = Number(v.unackedCount ?? 0) || 0;
    const badQualityCount = Number(v.badQualityCount ?? (v.quality === 'BAD' ? 1 : 0)) || 0;
    const staleCount = Number(v.staleCount ?? (v.quality === 'STALE' ? 1 : 0)) || 0;
    const rawBlink = String(v.blinkState || '').trim().toLowerCase();
    const blinkState = rawBlink === 'blink' || rawBlink === 'solid'
      ? rawBlink
      : (v.hasUnackedAlarm || unackedCount > 0 ? 'blink' : (totalActive > 0 ? 'solid' : 'none'));
    const rawSev = typeof v.highestSeverity === 'string' ? v.highestSeverity.trim().toLowerCase() : '';
    const highestSeverity = ['critical', 'high', 'medium', 'low'].includes(rawSev) ? rawSev : null;
    out[key] = {
      totalActive,
      unackedCount,
      ackedCount: Number(v.ackedCount ?? 0) || 0,
      hasUnackedAlarm: blinkState === 'blink',
      badQualityCount,
      staleCount,
      highestSeverity,
      blinkState,
      colorBlindLabel: typeof v.colorBlindLabel === 'string' ? v.colorBlindLabel : '',
    };
  }
  return out;
}

// Deterministic serialized signature so 1Hz telemetry pushes skip Project Tree DOM thrash
// whenever the visible zone names, active selection, and alarm/quality badges are unchanged.
function buildDesignZonesSignature(zones, activeZoneId, alarmRollups) {
  const rollupKeys = Object.keys(alarmRollups).sort();
  return JSON.stringify({
    activeZoneId,
    zones: zones.map((z) => [z.id, z.name]),
    rollups: rollupKeys.map((k) => {
      const r = alarmRollups[k];
      return [
        k,
        r.totalActive,
        r.unackedCount,
        r.highestSeverity,
        r.blinkState,
        r.badQualityCount,
        r.staleCount,
        r.colorBlindLabel,
      ];
    }),
  });
}

// Pure thin presentation helper for compact ISA-18.2 zone alarm badge + BAD/STALE quality dots.
function renderDesignZoneRollupIndicators(rollup) {
  if (!rollup || typeof rollup !== 'object') return '';
  const parts = [];
  if (rollup.badQualityCount > 0) {
    parts.push(
      `<span class="tia-zone-qdot bad" title="${escHtml(`BAD quality tags: ${rollup.badQualityCount}`)}" aria-label="BAD quality"></span>`,
    );
  }
  if (rollup.staleCount > 0) {
    parts.push(
      `<span class="tia-zone-qdot stale" title="${escHtml(`STALE quality tags: ${rollup.staleCount}`)}" aria-label="STALE quality"></span>`,
    );
  }
  if (rollup.totalActive > 0) {
    const sevCls = rollup.highestSeverity === 'critical'
      ? 'crit'
      : rollup.highestSeverity === 'medium'
        ? 'med'
        : rollup.highestSeverity === 'low'
          ? 'low'
          : 'high';
    const stateCls = rollup.blinkState === 'blink' ? 'blink' : 'solid';
    const tip = rollup.colorBlindLabel
      ? `${rollup.colorBlindLabel} (${rollup.unackedCount} unacked)`
      : `${rollup.totalActive} active alarm(s) · ${rollup.unackedCount} unacked`;
    parts.push(
      `<span class="tia-zone-alarm-badge ${escHtml(sevCls)} ${escHtml(stateCls)}" title="${escHtml(tip)}">${escHtml(String(rollup.totalActive))}</span>`,
    );
  }
  if (parts.length === 0) return '';
  return `<span class="tia-zone-indicators">${parts.join('')}</span>`;
}

export function setDesignZones(payload = {}) {
  const safePayload = payload && typeof payload === 'object' ? payload : {};
  const nextZones = normalizeDesignZonesList(safePayload.zones);
  const nextActiveZoneId = String(safePayload.activeZoneId || 'main').trim() || 'main';
  const nextRollups = normalizeAlarmRollupsMap(safePayload.alarmRollups);

  const signature = buildDesignZonesSignature(nextZones, nextActiveZoneId, nextRollups);
  if (signature === shellState.designZonesSignature) {
    return;
  }

  const prevActiveZoneId = shellState.activeDesignZoneId;
  shellState.designZones = nextZones;
  shellState.activeDesignZoneId = nextActiveZoneId;
  shellState.designAlarmRollups = nextRollups;
  shellState.designZonesSignature = signature;

  renderProjectTree();
  if (
    prevActiveZoneId !== nextActiveZoneId &&
    shellState.activeView === 'mod-host' &&
    shellState.activeModuleId === 'design-studio'
  ) {
    updateEditorHeader();
  }
}

export function selectDesignZone(zoneId = 'main') {
  const targetZoneId = String(zoneId || 'main').trim() || 'main';
  shellState.activeDesignZoneId = targetZoneId;
  shellState.selectedFeatureId = 'design-studio';
  shellState.selectedDeviceId = null;
  shellState.activeTreeKey = `design-zone:${targetZoneId}`;
  shellState.designZonesCollapsed = false;
  shellState.expandedNodes.add('root');
  shellState.expandedNodes.add('features');
  // Keep cached signature aligned with the new active zone selection
  shellState.designZonesSignature = buildDesignZonesSignature(
    shellState.designZones,
    shellState.activeDesignZoneId,
    shellState.designAlarmRollups,
  );

  shellState.bridge?.openProjectModule?.('design-studio', {
    focusFeatureId: 'design-studio',
    activeZoneId: targetZoneId,
  });
  renderProjectTree();
  renderDetailsView();
  renderInspectorBody();
  updateEditorHeader();
}

function isFeaturesUnlocked(projectId = null) {
  const pid = String(projectId || shellState.activeProject?.id || '').trim();
  if (!pid) return false;
  return shellState.featuresUnlockedByProject.get(pid) === true;
}

function isShellAdmin() {
  try {
    return Boolean(shellState.bridge?.isAdmin?.());
  } catch {
    return false;
  }
}

function isUnlockTagLimitRevealed(projectId = null) {
  if (!isShellAdmin()) return false;
  const pid = String(projectId || shellState.activeProject?.id || '').trim();
  if (!pid) return false;
  return shellState.unlockTagLimitRevealedByProject.get(pid) === true;
}

function pickDeviceIcon(dev) {
  const haystack = [
    dev?.deviceType,
    dev?.device_type,
    dev?.name,
    dev?.model,
    dev?.protocol,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  if (/vfd|inverter|drive|motor|pump|chiller|fan|ahu|compressor|hvac/.test(haystack)) {
    return 'device-vfd';
  }
  if (/meter|energy|power|analyzer|breaker|pm\d|kwh|switchgear|transformer/.test(haystack)) {
    return 'device-meter';
  }
  if (/sensor|transmitter|temp|pressure|flow|level|humidity|rtd|thermo|ph\b/.test(haystack)) {
    return 'device-sensor';
  }
  if (/plc|s7|siemens|mitsubishi|allen|rockwell|omron|delta|schneider|rtu|controller|ethercat|slmp/.test(haystack)) {
    return 'device-plc';
  }
  return 'devices';
}

function normalizeDeviceRecord(raw, idx = 0) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || raw.deviceId || raw.device_id || `dev-${idx + 1}`).trim();
  const name = String(raw.name || raw.device_name || raw.label || id).trim();
  return {
    id,
    name,
    deviceType: String(raw.deviceType || raw.device_type || raw.type || '').trim(),
    brand: String(raw.brand || raw.manufacturer || '').trim(),
    model: String(raw.model || '').trim(),
    protocol: String(raw.protocol || raw.driver || '').trim(),
    host: String(raw.host || raw.device_host || raw.ip || '').trim(),
    port: raw.port !== undefined && raw.port !== null && raw.port !== '' ? String(raw.port) : '',
    serialPath: String(raw.serialPath || raw.com_port || '').trim(),
    baudRate: raw.baudRate || raw.baud_rate || '',
    slaveId: raw.unitId ?? raw.slave_id ?? raw.slaveId ?? '',
    enabled: raw.enabled !== false && raw.enabled !== 'false' && raw.enabled !== 0,
    tagCount: Number(raw.tagCount || 0),
    source: raw.source || 'db',
  };
}

function mergeDeviceLists(commDevices = [], configDevices = [], mappings = []) {
  const tagCountsByDev = new Map();
  for (const m of Array.isArray(mappings) ? mappings : []) {
    const did = String(m?.deviceId || m?.device_id || '').trim();
    if (!did) continue;
    tagCountsByDev.set(did, (tagCountsByDev.get(did) || 0) + 1);
  }

  const merged = [];
  const byId = new Map();
  const byName = new Map();

  // Comm settings devices first (their IDs match commUi / tag mappings cleanly)
  for (let i = 0; i < (commDevices || []).length; i += 1) {
    const norm = normalizeDeviceRecord(commDevices[i], i);
    if (!norm) continue;
    norm.tagCount = tagCountsByDev.get(norm.id) || norm.tagCount || 0;
    norm.source = 'comm';
    merged.push(norm);
    byId.set(norm.id, norm);
    byName.set(norm.name.toLowerCase(), norm);
  }

  // Merge / append from device-config SQLite table
  for (let i = 0; i < (configDevices || []).length; i += 1) {
    const norm = normalizeDeviceRecord(configDevices[i], i);
    if (!norm) continue;
    const existing = byId.get(norm.id) || byName.get(norm.name.toLowerCase()) || null;
    if (existing) {
      if (!existing.deviceType && norm.deviceType) existing.deviceType = norm.deviceType;
      if (!existing.brand && norm.brand) existing.brand = norm.brand;
      if (!existing.model && norm.model) existing.model = norm.model;
      if (!existing.protocol && norm.protocol) existing.protocol = norm.protocol;
      if (!existing.host && norm.host) existing.host = norm.host;
      if (!existing.port && norm.port) existing.port = norm.port;
      if (!existing.serialPath && norm.serialPath) existing.serialPath = norm.serialPath;
      if (!existing.baudRate && norm.baudRate) existing.baudRate = norm.baudRate;
      if (existing.slaveId === '' && norm.slaveId !== '') existing.slaveId = norm.slaveId;
      existing.configRecordId = norm.id;
    } else {
      norm.tagCount = tagCountsByDev.get(norm.id) || norm.tagCount || 0;
      norm.source = 'device-config';
      merged.push(norm);
      byId.set(norm.id, norm);
      byName.set(norm.name.toLowerCase(), norm);
    }
  }

  return merged;
}

async function fetchJsonSafe(url) {
  try {
    const res = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

function normalizeDesignStudioMode(raw) {
  const v = String(raw || '').trim().toLowerCase();
  if (v === '2d') return '2d';
  if (v === '3d') return '3d';
  if (v === 'both' || v === 'split') return 'both';
  return 'both';
}

function getFeatureInfoFromPlan(featureId, projectId = null) {
  const pid = String(projectId || getActiveScopeProject()?.id || '').trim();
  const plan = (pid ? shellState.featurePlansByProject.get(pid) : null) || shellState.featurePlan;
  const cfg = plan?.featureState?.config || null;
  const modulesMap = cfg?.modules && typeof cfg.modules === 'object' ? cfg.modules : null;
  const ftMap = cfg?.featureTags && typeof cfg.featureTags === 'object' ? cfg.featureTags : null;
  const rev = plan?.featureState?.configRevision ?? null;
  const scopeMappings = pid ? getMappingsForScope(pid) : shellState.mappings;

  if (featureId === 'overview-matrix') {
    const enabledCount = modulesMap
      ? Object.values(modulesMap).filter((v) => v === true).length
      : 0;
    return {
      configured: Boolean(plan?.featureState?.updatedAt || plan?.featureState?.savedAt || (plan?.builds?.length > 0)),
      enabled: enabledCount > 0,
      badgeText: rev ? `r${rev}` : 'SETUP',
      badgeCls: rev ? 'ok' : '',
      tagCount: Array.isArray(plan?.mappings) ? plan.mappings.length : scopeMappings.length,
    };
  }
  if (featureId === 'design-studio') {
    const normMode = normalizeDesignStudioMode(cfg?.designStudio?.viewMode);
    const modeLabel = normMode === '2d' ? '2D' : normMode === '3d' ? '3D' : '2D+3D';
    if (modulesMap && modulesMap['design-studio'] === true) {
      return {
        configured: true,
        enabled: true,
        badgeText: modeLabel,
        badgeCls: 'ok',
        tagCount: null,
        viewMode: normMode,
      };
    }
    if (modulesMap && modulesMap['design-studio'] === false) {
      return {
        configured: true,
        enabled: false,
        badgeText: 'OFF',
        badgeCls: '',
        tagCount: null,
        viewMode: normMode,
      };
    }
    return {
      configured: false,
      enabled: false,
      badgeText: '2D/3D',
      badgeCls: '',
      tagCount: null,
      viewMode: normMode,
    };
  }
  if (featureId === 'unlock') {
    const grants = Array.isArray(plan?.entitlementStatus?.grants)
      ? plan.entitlementStatus.grants.length
      : 0;
    return {
      configured: grants > 0,
      enabled: grants > 0,
      badgeText: grants > 0 ? `${grants}` : 'KEYS',
      badgeCls: grants > 0 ? 'ok' : '',
      tagCount: grants,
    };
  }
  if (featureId === 'unlock-tag-limit') {
    return {
      configured: true,
      enabled: true,
      badgeText: '+N PQC',
      badgeCls: 'info',
      tagCount: null,
    };
  }

  if (featureId === 'redundancy') {
    const modEnabled = modulesMap ? modulesMap.redundancy === true : false;
    const redCfg = cfg?.redundancy && typeof cfg.redundancy === 'object' ? cfg.redundancy : null;
    const nodeCount = Array.isArray(redCfg?.nodes) ? redCfg.nodes.length : 0;
    const clusterEnabled = Boolean(redCfg?.enabled && redCfg?.mode !== 'standalone');
    let badgeText = '';
    let badgeCls = '';
    if (modulesMap) {
      if (modEnabled && clusterEnabled && nodeCount >= 2) {
        badgeText = `${nodeCount}N`;
        badgeCls = 'ok';
      } else if (modEnabled) {
        badgeText = 'ON';
        badgeCls = 'ok';
      } else {
        badgeText = 'OFF';
        badgeCls = '';
      }
    }
    return {
      configured: Boolean(modulesMap),
      enabled: modEnabled,
      badgeText,
      badgeCls,
      tagCount: null,
    };
  }

  const enabled = modulesMap ? modulesMap[featureId] === true : false;
  const explicitTags = ftMap && Array.isArray(ftMap[featureId]) ? ftMap[featureId] : null;
  const tagCount = explicitTags ? explicitTags.length : null;
  let badgeText = '';
  let badgeCls = '';
  if (modulesMap) {
    if (enabled) {
      badgeText = tagCount !== null ? `${tagCount}t` : 'ON';
      badgeCls = 'ok';
    } else {
      badgeText = 'OFF';
      badgeCls = '';
    }
  }
  return {
    configured: Boolean(modulesMap),
    enabled,
    badgeText,
    badgeCls,
    tagCount,
  };
}

function updateStandaloneRunToolbarUi() {
  const st = shellState.standaloneStatus;
  const isRunning = Boolean(st && st.running);
  const rootProj = getRootProject();
  const hasProject = Boolean(rootProj && rootProj.id);
  const canOpenRunner = hasProject || isRunning;
  const tbRun = document.getElementById('tiaTbRunProject');
  const dot = document.getElementById('tiaTbRunStatusDot');
  const menuRun = document.getElementById('tiaMenuRunBtn');

  if (dot) {
    dot.style.background = isRunning ? '#1f7a3e' : '#9aa6b7';
    dot.style.boxShadow = isRunning ? '0 0 0 2px rgba(31, 122, 62, 0.28)' : 'none';
    dot.style.opacity = isRunning ? '1' : '0.55';
    dot.setAttribute('data-running', isRunning ? 'true' : 'false');
  }

  const labelName = isRunning ? (st.projectName || st.projectId || 'Standalone Project') : '';
  const labelUrl = isRunning ? (st.url || (st.port ? `http://127.0.0.1:${st.port}` : 'localhost')) : '';

  if (tbRun) {
    tbRun.disabled = !canOpenRunner;
    tbRun.classList.toggle('is-standalone-running', isRunning);
    if (isRunning) {
      tbRun.title = `Running: ${labelName} on ${labelUrl}`;
      tbRun.style.borderColor = '#5bc27e';
      tbRun.style.background = 'linear-gradient(180deg, #effaf2 0%, #d8f0df 100%)';
    } else {
      tbRun.title = 'Configure .env & Run Standalone SCADA Project on Localhost';
      tbRun.style.borderColor = '';
      tbRun.style.background = '';
    }
  }

  if (menuRun) {
    menuRun.disabled = !canOpenRunner;
    menuRun.title = isRunning
      ? `Running: ${labelName} on ${labelUrl}`
      : 'Configure .env & Run Standalone SCADA Project on Localhost';
  }
}

export function setStandaloneRunStatus(status) {
  shellState.standaloneStatus = status && typeof status === 'object' ? { ...status } : null;
  updateStandaloneRunToolbarUi();
}

function updateTopBarState() {
  const rootProj = getRootProject();
  const scopeProj = getActiveScopeProject();
  const isSubScope = Boolean(rootProj?.id && scopeProj?.id && String(rootProj.id) !== String(scopeProj.id));
  const pathEl = document.getElementById('tiaProjectPath');
  if (pathEl) {
    if (!rootProj) {
      pathEl.textContent = '- No Project Selected';
      pathEl.title = 'No active project loaded';
    } else if (isSubScope) {
      pathEl.textContent = `- ${rootProj.name || rootProj.id} › ${scopeProj.name || scopeProj.id}`;
      pathEl.title = `Main SCADA: ${rootProj.name || rootProj.id} | Active Sub-SCADA: ${scopeProj.name || scopeProj.id}`;
    } else {
      pathEl.textContent = `- ${rootProj.name || rootProj.id}`;
      pathEl.title = `Active Project: ${rootProj.name || rootProj.id} (${rootProj.id})`;
    }
  }

  const hasProject = Boolean(rootProj && rootProj.id);
  const standaloneRunning = Boolean(shellState.standaloneStatus && shellState.standaloneStatus.running);
  const canOpenRunner = hasProject || standaloneRunning;
  const tbRun = document.getElementById('tiaTbRunProject');
  const menuRun = document.getElementById('tiaMenuRunBtn');
  const focusRun = document.getElementById('tiaFocusRunBtn');
  const tbDl = document.getElementById('tiaTbDownload');
  const menuDl = document.getElementById('tiaMenuDownloadBtn');
  const focusDl = document.getElementById('tiaFocusDownloadBtn');
  const tbHardened = document.getElementById('tiaTbHardenedExport');
  const menuHardened = document.getElementById('tiaMenuHardenedExportBtn');
  const focusHardened = document.getElementById('tiaFocusHardenedBtn');
  const admin = isShellAdmin();
  if (tbRun) tbRun.disabled = !canOpenRunner;
  if (menuRun) menuRun.disabled = !canOpenRunner;
  if (focusRun) focusRun.disabled = !canOpenRunner;
  if (tbDl) tbDl.disabled = !hasProject;
  if (menuDl) menuDl.disabled = !hasProject;
  if (focusDl) focusDl.disabled = !hasProject;
  if (tbHardened) tbHardened.disabled = !hasProject || !admin;
  if (menuHardened) menuHardened.disabled = !hasProject || !admin;
  if (focusHardened) focusHardened.disabled = !hasProject || !admin;

  document.querySelectorAll('[data-admin-only="true"]').forEach((el) => {
    el.style.display = admin ? '' : 'none';
  });

  const isLicMod = shellState.activeView === 'mod-host' && shellState.activeModuleId === 'license-manager';
  document.querySelectorAll('[data-tia-action="unlock-tag-limit"]').forEach((el) => {
    el.classList.toggle('active', isLicMod && shellState.selectedFeatureId === 'unlock-tag-limit');
  });
  document.querySelectorAll('[data-tia-action="install-license"]').forEach((el) => {
    el.classList.toggle('active', isLicMod && shellState.selectedFeatureId === 'install-license');
  });
  document.querySelectorAll('[data-tia-action="export-hardened-installer"]').forEach((el) => {
    el.classList.toggle('active', isLicMod && shellState.selectedFeatureId === 'hardened-installer');
  });
  updateStandaloneRunToolbarUi();

  const railFeat = document.getElementById('tiaRailFeatures');
  if (railFeat) {
    const unlocked = isFeaturesUnlocked(scopeProj?.id);
    railFeat.style.display = unlocked ? 'inline-flex' : 'none';
    railFeat.classList.toggle('active', unlocked && shellState.activeView === 'mod-host');
  }

  const railDevices = document.getElementById('tiaRailDevices');
  if (railDevices) {
    railDevices.classList.toggle('active', shellState.activeView === 'collectors' || shellState.activeView === 'device-config' || shellState.activeView === 'sub-scada-assign');
  }

  const railTree = document.getElementById('tiaRailTree');
  const railDesignTool = document.getElementById('tiaRailDesignTool');
  const isDesignTab = shellState.designFocus.active && shellState.designFocus.sidebarTab === 'design-tool';
  if (railTree) {
    railTree.classList.toggle('active', !shellState.sidebarCollapsed && !isDesignTab);
  }
  if (railDesignTool) {
    railDesignTool.style.display = shellState.designFocus.active ? 'inline-flex' : 'none';
    railDesignTool.classList.toggle('active', !shellState.sidebarCollapsed && isDesignTab);
  }

  const railDesignerAi = document.getElementById('tiaRailDesignerAi');
  if (railDesignerAi) {
    const allowed = typeof shellState.bridge?.canOpenDesignerAi === 'function'
      ? Boolean(shellState.bridge.canOpenDesignerAi())
      : true;
    const showAiRail = Boolean(rootProj?.id) && allowed;
    railDesignerAi.style.display = showAiRail ? 'inline-flex' : 'none';
    railDesignerAi.classList.toggle('active', showAiRail && shellState.activeView === 'designer-ai');
    updateDesignerAiRailIndicator();
  }

  // Highlight active menu & toolbar buttons
  document.querySelectorAll('.tia-menubar [data-tia-view], .tia-toolbar [data-tia-view]').forEach((el) => {
    el.classList.toggle('active', el.getAttribute('data-tia-view') === shellState.activeView);
  });
  document.querySelectorAll('.tia-menubar [data-tia-module], .tia-toolbar [data-tia-module]').forEach((el) => {
    el.classList.toggle(
      'active',
      shellState.activeView === 'mod-host' && shellState.activeModuleId === el.getAttribute('data-tia-module')
    );
  });

  const scopeLbl = document.getElementById('tiaTreeScopeLabel');
  const countBadge = document.getElementById('tiaTreeCountBadge');
  if (scopeLbl) {
    scopeLbl.textContent = rootProj ? (rootProj.name || rootProj.id) : 'Workspace';
    scopeLbl.title = rootProj ? `${rootProj.name || rootProj.id}` : 'No project selected';
  }
  if (countBadge) {
    if (!rootProj) {
      countBadge.textContent = 'No project';
      countBadge.className = 'tia-badge';
    } else {
      const mainDevN = getDevicesForScope(rootProj.id).length;
      const subN = shellState.subScadas.length;
      const unlocked = isFeaturesUnlocked(rootProj.id) || shellState.subScadas.some((s) => isFeaturesUnlocked(s.id));
      if (subN > 0) {
        countBadge.textContent = `${mainDevN} dev · ${subN} sub`;
        countBadge.className = unlocked ? 'tia-badge ok' : 'tia-badge info';
      } else {
        countBadge.textContent = unlocked ? `${mainDevN} dev · Features` : `${mainDevN} dev`;
        countBadge.className = unlocked ? 'tia-badge ok' : 'tia-badge info';
      }
    }
  }
}

function updateEditorHeader() {
  const bcEl = document.getElementById('tiaEditorBreadcrumb');
  const iconEl = document.getElementById('tiaEditorIcon');
  const rootProj = getRootProject();
  const scopeProj = getActiveScopeProject();
  const isSubScope = Boolean(
    rootProj?.id &&
    scopeProj?.id &&
    String(rootProj.id) !== String(scopeProj.id) &&
    shellState.activeView !== 'sub-scada-assign' &&
    shellState.activeView !== 'builder',
  );
  const prefix = rootProj
    ? (isSubScope
        ? `${rootProj.name || rootProj.id} › ${scopeProj.name || scopeProj.id} › `
        : `${rootProj.name || rootProj.id} › `)
    : 'MERGE AI SCADA › ';

  let title = 'Start Workspace';
  let icon = 'project';

  if (shellState.activeView === 'welcome') {
    title = 'Start Workspace';
    icon = 'project';
  } else if (shellState.activeView === 'builder') {
    title = 'AI Engineering Prompt';
    icon = 'ai-prompt';
  } else if (shellState.activeView === 'sub-scada-assign') {
    title = 'Sub-SCADA Device Assignment';
    icon = 'project';
  } else if (shellState.activeView === 'existing-projects') {
    title = 'Existing Projects (SQLite)';
    icon = 'existing-project';
  } else if (shellState.activeView === 'catalog') {
    title = 'Device Knowledge Catalog';
    icon = 'catalog';
  } else if (shellState.activeView === 'comm-protocol') {
    title = 'Communication Protocols';
    icon = 'protocol';
  } else if (shellState.activeView === 'device-config') {
    title = 'Device Configuration Table';
    icon = 'devices';
  } else if (shellState.activeView === 'collectors') {
    const dev = shellState.selectedDeviceId
      ? shellState.devices.find((d) => d.id === shellState.selectedDeviceId)
      : null;
    if (dev) {
      title = `Devices & networks › ${dev.name}`;
      icon = pickDeviceIcon(dev);
    } else {
      title = 'Communication & Tags (Live I/O)';
      icon = 'comm';
    }
  } else if (shellState.activeView === 'mod-host') {
    const fMeta = shellState.selectedFeatureId ? FEATURE_META_BY_ID.get(shellState.selectedFeatureId) : null;
    if (shellState.activeModuleId === 'component-library') {
      title = 'Design Library (2D/3D)';
      icon = 'design-library';
    } else if (shellState.activeModuleId === 'license-manager') {
      if (shellState.selectedFeatureId === 'unlock-tag-limit') {
        title = 'Features › Unlock Tag Limit (+N Hybrid-PQC Quota)';
        icon = 'feature-unlock';
      } else if (shellState.selectedFeatureId === 'hardened-installer') {
        title = 'Export › Hardened Windows Installer (.EXE)';
        icon = 'compile';
      } else {
        title = 'Administration › Installment License Key';
        icon = 'feature-rbac';
      }
    } else if (fMeta && fMeta.id === 'design-studio') {
      const activeZone = shellState.designZones.length > 0
        ? (shellState.activeDesignZoneId === 'main'
            ? 'Main Plant View'
            : (shellState.designZones.find((z) => z.id === shellState.activeDesignZoneId)?.name || null))
        : null;
      title = activeZone ? `Features › ${fMeta.label} › ${activeZone}` : `Features › ${fMeta.label}`;
      icon = fMeta.icon;
    } else if (fMeta) {
      title = `Features › ${fMeta.label}`;
      icon = fMeta.icon;
    } else if (shellState.activeModuleId === 'design-studio') {
      const activeZone = shellState.designZones.length > 0
        ? (shellState.activeDesignZoneId === 'main'
            ? 'Main Plant View'
            : (shellState.designZones.find((z) => z.id === shellState.activeDesignZoneId)?.name || null))
        : null;
      title = activeZone ? `Features › Design Studio › ${activeZone}` : 'Features › Design Studio (2D/3D)';
      icon = 'feature-design';
    } else if (shellState.activeModuleId === 'redundancy') {
      title = 'Features › Redundancy (HA)';
      icon = 'redundancy';
    } else {
      title = 'Features › Feature Builder';
      icon = 'features';
    }
  } else if (shellState.activeView === 'p4-live-host') {
    title = `System Administration › ${shellState.activeP4Section || 'Admin Dashboard'}`;
    icon = 'feature-rbac';
  } else if (shellState.activeView === 'designer-ai') {
    title = 'Designer AI (Multi-Chat Agentic Workspace)';
    icon = 'ai-prompt';
  }

  if (bcEl) bcEl.textContent = `${prefix}${title}`;
  if (iconEl) iconEl.innerHTML = winccIcon(icon, 13);

  const scopeId = String(scopeProj?.id || rootProj?.id || '').trim();
  const isScopedTab =
    shellState.activeView === 'collectors' ||
    (shellState.activeView === 'mod-host' &&
      shellState.activeModuleId !== 'component-library' &&
      !(shellState.activeModuleId === 'license-manager' && shellState.selectedFeatureId === 'install-license'));
  const tabScopeId = isScopedTab && scopeId ? scopeId : null;
  const tabScopeName = isScopedTab && isSubScope ? String(scopeProj?.name || scopeProj?.id || '') : '';
  const baseLabel = title.includes('›') ? title.split('›').pop().trim() : title;
  const shortSubPrefix = tabScopeName
    ? (tabScopeName.length > 14 ? `${tabScopeName.slice(0, 13)}…` : tabScopeName)
    : '';
  const tabLabel = shortSubPrefix ? `${shortSubPrefix} · ${baseLabel}` : baseLabel;
  const tabTitle = tabScopeName ? `${tabScopeName} › ${title}` : title;
  const tabKind =
    shellState.activeView === 'collectors'
      ? (shellState.selectedDeviceId ? 'dev' : 'comm')
      : (shellState.activeView === 'mod-host'
          ? (shellState.activeModuleId === 'component-library' ||
             (shellState.activeModuleId === 'license-manager' && shellState.selectedFeatureId === 'install-license')
              ? 'mod'
              : 'feat')
          : 'view');

  recordOpenTab({
    key: buildCurrentTabKey(),
    label: tabLabel,
    title: tabTitle,
    icon,
    view: shellState.activeView,
    kind: tabKind,
    scopeProjectId: tabScopeId,
    scopeName: tabScopeName || null,
    deviceId: shellState.selectedDeviceId,
    featureId: shellState.selectedFeatureId,
    moduleId: shellState.activeModuleId,
  });
}

function buildCurrentTabKey() {
  const scopeId = String(getActiveScopeProject()?.id || getRootProject()?.id || '').trim();
  const scopePrefix = scopeId ? `${scopeId}:` : '';
  if (shellState.activeView === 'collectors') {
    if (shellState.selectedDeviceId) {
      return `${scopePrefix}dev:${shellState.selectedDeviceId}`;
    }
    return `${scopePrefix}comm:tags`;
  }
  if (shellState.activeView === 'mod-host') {
    if (shellState.activeModuleId === 'component-library') {
      return 'mod:component-library';
    }
    const featId = shellState.selectedFeatureId || shellState.activeModuleId || 'feature-builder';
    if (shellState.activeModuleId === 'license-manager' && featId === 'install-license') {
      return 'mod:license-manager:install-license';
    }
    return `${scopePrefix}feat:${featId}`;
  }
  if (shellState.activeView === 'p4-live-host') {
    return `p4:${shellState.activeP4Section || 'admin'}`;
  }
  return `view:${shellState.activeView}`;
}

function recordOpenTab(tab) {
  if (!tab || !tab.key) return;
  const normalizedTab = {
    ...tab,
    scopeProjectId: tab.scopeProjectId ? String(tab.scopeProjectId) : null,
  };
  const idx = shellState.openTabs.findIndex((t) => t.key === normalizedTab.key);
  if (idx >= 0) {
    shellState.openTabs[idx] = { ...shellState.openTabs[idx], ...normalizedTab };
  } else {
    shellState.openTabs.push(normalizedTab);
    if (shellState.openTabs.length > 7) {
      shellState.openTabs.shift();
    }
  }
  renderOpenTabs();
}

function renderOpenTabs() {
  const host = document.getElementById('tiaOpenTabs');
  if (!host) return;
  const activeKey = buildCurrentTabKey();
  host.innerHTML = shellState.openTabs
    .map((t) => `
      <button type="button" class="tia-win-tab ${t.key === activeKey ? 'active' : ''}" data-open-tab="${escHtml(t.key)}" title="${escHtml(t.title || t.label)}">
        ${winccIcon(t.icon || 'project', 12)}
        <span>${escHtml(t.label)}</span>
      </button>
    `)
    .join('');

  host.querySelectorAll('[data-open-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-open-tab');
      const tab = shellState.openTabs.find((x) => x.key === key);
      if (!tab) return;
      const scopeId = tab.scopeProjectId || null;
      if (scopeId && !findScopeProjectById(scopeId)) {
        shellState.openTabs = shellState.openTabs.filter((x) => x.key !== key);
        renderOpenTabs();
        return;
      }
      const isDevTab = tab.kind === 'dev' || /(^|:)dev:/.test(tab.key);
      const isCommTab = tab.kind === 'comm' || /(^|:)comm(:|$)/.test(tab.key);
      const isFeatTab = tab.kind === 'feat' || /(^|:)feat:/.test(tab.key);

      if (isDevTab && tab.deviceId) {
        selectDevice(tab.deviceId, scopeId);
      } else if (tab.moduleId === 'component-library' || tab.key === 'mod:component-library' || tab.key === 'feat:component-library') {
        shellState.bridge?.openProjectModule?.('component-library', { initialFilter: 'all' });
      } else if (tab.moduleId === 'license-manager') {
        if (!isShellAdmin()) return;
        const mode = tab.featureId === 'unlock-tag-limit' || tab.featureId === 'hardened-installer'
          ? tab.featureId
          : 'install-license';
        if (mode === 'unlock-tag-limit') {
          const targetScopeId = scopeId || getActiveScopeProject()?.id || null;
          if (!targetScopeId || !isFeaturesUnlocked(targetScopeId)) {
            shellState.bridge?.showToast?.('Features are locked for this project scope. Complete Communication & Tags first.');
            return;
          }
          selectFeature('unlock-tag-limit', targetScopeId);
          return;
        }
        if (mode === 'hardened-installer') {
          const rootProj = getRootProject();
          if (!rootProj?.id) return;
          if (String(getActiveScopeProject()?.id || '') !== String(rootProj.id)) {
            setActiveScopeProject(rootProj);
          }
          shellState.selectedFeatureId = 'hardened-installer';
          shellState.selectedDeviceId = null;
          shellState.bridge?.openProjectModule?.('license-manager', {
            mode,
            focusFeatureId: mode,
            projectId: rootProj.id,
          });
          return;
        }
        shellState.bridge?.openProjectModule?.('license-manager', { mode, focusFeatureId: mode });
      } else if (isFeatTab) {
        const targetScopeId = scopeId || getActiveScopeProject()?.id || null;
        if (!targetScopeId || !isFeaturesUnlocked(targetScopeId)) {
          shellState.bridge?.showToast?.('Features are locked for this project scope. Complete Communication & Tags first.');
          return;
        }
        selectFeature(tab.featureId || tab.moduleId || 'overview-matrix', targetScopeId);
      } else if (isCommTab || tab.view === 'collectors') {
        openCommunicationAndTags(scopeId);
      } else if (tab.view === 'p4-live-host') {
        shellState.bridge?.openAdmin?.();
      } else {
        shellState.bridge?.setView?.(tab.view);
      }
    });
  });
}

function matchesSearch(text) {
  const q = shellState.searchQuery.trim().toLowerCase();
  if (!q) return true;
  return String(text || '').toLowerCase().includes(q);
}

function renderTreeRow({
  key,
  depth = 0,
  label,
  sublabel = '',
  icon = 'info',
  expandable = false,
  expanded = false,
  selected = false,
  muted = false,
  badge = '',
  badgeCls = '',
  beforeBadgeHtml = '',
  trailingHtml = '',
  title = '',
  extraCls = '',
  draggable = false,
  dragPayload = '',
  dropSubId = '',
}) {
  const pad = 6 + depth * 18;
  const caretHtml = expandable
    ? `<span class="tia-tree-caret" data-tree-toggle="${escHtml(key)}">${winccIcon(expanded ? 'chevron-down' : 'chevron-right', 11)}</span>`
    : `<span class="tia-tree-caret" aria-hidden="true"></span>`;
  const subHtml = sublabel
    ? `<span style="font-size:10px;color:#596678;margin-left:4px;font-weight:400;">${escHtml(sublabel)}</span>`
    : '';
  const badgeHtml = badge
    ? `<span class="tia-tree-badge ${escHtml(badgeCls)}">${escHtml(badge)}</span>`
    : '';
  const dragAttrs = draggable && dragPayload
    ? ` draggable="true" data-tree-drag-payload="${escHtml(dragPayload)}"`
    : '';
  const dropAttr = dropSubId
    ? ` data-tree-drop-sub="${escHtml(dropSubId)}"`
    : '';
  const classes = [
    'tia-tree-node',
    selected ? 'selected' : '',
    muted ? 'locked' : '',
    draggable && dragPayload ? 'tia-tree-draggable' : '',
    extraCls || '',
  ].filter(Boolean).join(' ');

  return `
    <div class="${classes}"
         role="treeitem"
         aria-selected="${selected ? 'true' : 'false'}"
         data-tree-key="${escHtml(key)}"${dragAttrs}${dropAttr}
         style="padding-left:${pad}px;"
         title="${escHtml(title || (sublabel ? `${label} · ${sublabel}` : label))}">
      ${caretHtml}
      <span class="tia-tree-icon">${winccIcon(icon, 14)}</span>
      <span class="tia-tree-node-label">${escHtml(label)}${subHtml}</span>
      ${beforeBadgeHtml}
      ${badgeHtml}
      ${trailingHtml}
    </div>
  `;
}

function renderTreeModeToggleHtml(scopeId) {
  const mode = getDeviceGroupMode(scopeId);
  return `
    <span class="tia-tree-mode-group" data-tree-mode-scope="${escHtml(scopeId)}">
      <button type="button" class="tia-tree-mode-btn ${mode === 'device' ? 'active' : ''}" data-tree-group-mode="device" data-tree-scope="${escHtml(scopeId)}" title="Group devices by Device Type">Device</button>
      <button type="button" class="tia-tree-mode-btn ${mode === 'protocol' ? 'active' : ''}" data-tree-group-mode="protocol" data-tree-scope="${escHtml(scopeId)}" title="Group devices by Protocol">Protocol</button>
    </span>
  `;
}

function renderDevicesBranchRows({ scopeId, branchKey, baseDepth, allDevices, isMain, q }) {
  const rows = [];
  const list = Array.isArray(allDevices) ? allDevices : [];
  const filteredDevices = list.filter((d) => {
    const protoLabel = normalizeProtocolLabel(d.protocol || d.driver || '');
    return matchesSearch(`${d.name} ${d.protocol} ${protoLabel} ${d.brand} ${d.model} ${d.deviceType}`);
  });
  if (q && !matchesSearch('Devices & networks') && filteredDevices.length === 0) {
    return rows;
  }

  const branchExpanded = q ? true : shellState.expandedNodes.has(branchKey);
  const mode = getDeviceGroupMode(scopeId);
  const activeScopeId = String(getActiveScopeProject()?.id || '');
  const canDragFromMain = isMain && shellState.subScadas.length > 0;

  rows.push(
    renderTreeRow({
      key: branchKey,
      depth: baseDepth,
      label: 'Devices & networks',
      icon: 'network',
      expandable: true,
      expanded: branchExpanded,
      selected: shellState.activeTreeKey === branchKey,
      beforeBadgeHtml: renderTreeModeToggleHtml(scopeId),
      badge: String(list.length),
      badgeCls: list.length > 0 ? 'ok' : '',
      dropSubId: isMain ? '' : scopeId,
      title: isMain
        ? `Main SCADA Devices & networks (${list.length}) · Grouped by ${mode === 'protocol' ? 'Protocol' : 'Device Type'}`
        : `Sub-SCADA Devices & networks (${list.length}) · Drop Main devices here to assign`,
    }),
  );

  if (!branchExpanded) return rows;

  if (filteredDevices.length === 0) {
    rows.push(
      renderTreeRow({
        key: `${branchKey}:empty`,
        depth: baseDepth + 1,
        label: q
          ? '<No matching devices>'
          : (isMain ? '<No devices analyzed yet>' : '<Drop devices here or click Assign>'),
        icon: 'info',
        muted: true,
        dropSubId: isMain ? '' : scopeId,
      }),
    );
    return rows;
  }

  const groups = groupDevicesForTree(filteredDevices, mode);
  for (const grp of groups) {
    const folderKey = `grp:${scopeId}:${mode}:${grp.key}`;
    const folderExpanded = q ? true : shellState.expandedNodes.has(folderKey);
    const folderDragPayload = canDragFromMain
      ? JSON.stringify({
          type: 'main-devices',
          mainProjectId: scopeId,
          deviceIds: grp.devices.map((d) => String(d.id)),
        })
      : '';

    rows.push(
      renderTreeRow({
        key: folderKey,
        depth: baseDepth + 1,
        label: grp.label,
        icon: grp.icon || 'folder',
        expandable: true,
        expanded: folderExpanded,
        selected: shellState.activeTreeKey === folderKey,
        badge: String(grp.count),
        badgeCls: grp.count > 0 ? 'info' : '',
        extraCls: 'tia-tree-folder',
        draggable: canDragFromMain,
        dragPayload: folderDragPayload,
        dropSubId: isMain ? '' : scopeId,
        title: `${grp.label} (${grp.count} device${grp.count === 1 ? '' : 's'})${canDragFromMain ? ' · Drag to assign entire folder to a Sub-SCADA' : ''}`,
      }),
    );

    if (folderExpanded) {
      for (const dev of grp.devices) {
        const protoLabel = normalizeProtocolLabel(dev.protocol || dev.driver || '');
        const sub = mode === 'protocol'
          ? [dev.brand, dev.model].filter(Boolean).join(' · ')
          : [protoLabel !== 'Unassigned' ? protoLabel : '', dev.brand].filter(Boolean).join(' · ');
        const assignedList = isMain && Array.isArray(shellState.assignmentsByMainDeviceId?.[dev.id])
          ? shellState.assignmentsByMainDeviceId[dev.id]
          : [];
        const assignedNames = assignedList.map((a) => a.subScadaName).filter(Boolean).join(', ');
        const devKey = isMain ? `dev:${dev.id}` : `subdev:${scopeId}:${dev.id}`;
        const isDevSelected =
          shellState.activeView === 'collectors' &&
          activeScopeId === String(scopeId) &&
          String(shellState.selectedDeviceId || '') === String(dev.id);
        const devDragPayload = canDragFromMain
          ? JSON.stringify({
              type: 'main-devices',
              mainProjectId: scopeId,
              deviceIds: [String(dev.id)],
            })
          : '';
        const assignPillHtml = assignedList.length > 0
          ? `<span class="tia-tree-badge ok" style="margin-left:3px;" title="Assigned to: ${escHtml(assignedNames)}">${assignedList.length}s</span>`
          : '';

        rows.push(
          renderTreeRow({
            key: devKey,
            depth: baseDepth + 2,
            label: dev.name,
            sublabel: sub,
            icon: pickDeviceIcon(dev),
            selected: isDevSelected,
            badge: dev.tagCount > 0 ? `${dev.tagCount}t` : '',
            badgeCls: dev.tagCount > 0 ? 'ok' : '',
            trailingHtml: assignPillHtml,
            draggable: canDragFromMain,
            dragPayload: devDragPayload,
            dropSubId: isMain ? '' : scopeId,
            title: `${dev.name}${sub ? ` (${sub})` : ''}${dev.host ? ` · ${dev.host}${dev.port ? ':' + dev.port : ''}` : ''}${assignedNames ? ` · Sub-SCADAs: ${assignedNames}` : ''}`,
          }),
        );
      }
    }
  }

  return rows;
}

function renderFeaturesBranchRows({ scopeId, branchKey, baseDepth, isMain, q }) {
  const rows = [];
  if (!isFeaturesUnlocked(scopeId)) return rows;

  const activeScopeId = String(getActiveScopeProject()?.id || '');
  const isThisScopeActive = activeScopeId === String(scopeId);
  const featuresExpanded = q ? true : shellState.expandedNodes.has(branchKey);
  const treeFeatures = isUnlockTagLimitRevealed(scopeId)
    ? [...WINCC_FEATURES, UNLOCK_TAG_LIMIT_FEATURE]
    : WINCC_FEATURES;
  const hasDesignZones = isThisScopeActive && shellState.designZones.length > 0;
  const filteredDesignZones = hasDesignZones
    ? shellState.designZones.filter((z) => matchesSearch(z.name))
    : [];
  const designZoneMatchesSearch = hasDesignZones && (
    matchesSearch('Main Plant View') || filteredDesignZones.length > 0
  );
  const filteredFeatures = treeFeatures.filter((f) =>
    matchesSearch(`${f.label} ${f.id}`) || (f.id === 'design-studio' && designZoneMatchesSearch),
  );
  if (q && !matchesSearch('Features') && filteredFeatures.length === 0) {
    return rows;
  }

  const scopePlan = shellState.featurePlansByProject.get(String(scopeId)) || (isThisScopeActive ? shellState.featurePlan : null);
  const rev = scopePlan?.featureState?.configRevision;

  rows.push(
    renderTreeRow({
      key: branchKey,
      depth: baseDepth,
      label: 'Features',
      icon: 'features',
      expandable: true,
      expanded: featuresExpanded,
      selected: shellState.activeTreeKey === branchKey,
      badge: rev ? `r${rev}` : String(treeFeatures.length),
      badgeCls: rev ? 'ok' : '',
    }),
  );

  if (!featuresExpanded) return rows;

  for (const feat of filteredFeatures) {
    const fInfo = feat.id === 'unlock-tag-limit'
      ? { configured: true, enabled: true, badgeText: '+N PQC', badgeCls: 'info', tagCount: null }
      : getFeatureInfoFromPlan(feat.id, scopeId);
    const isDesignStudioNode = feat.id === 'design-studio';
    const showZoneSubTree = isDesignStudioNode && hasDesignZones;
    const zonesExpanded = showZoneSubTree && (q ? true : !shellState.designZonesCollapsed);
    const inDesignStudio =
      isThisScopeActive &&
      shellState.activeView === 'mod-host' &&
      shellState.activeModuleId === 'design-studio';
    const isSelected =
      isThisScopeActive &&
      shellState.activeView === 'mod-host' &&
      ((!showZoneSubTree && shellState.selectedFeatureId === feat.id) ||
        (isDesignStudioNode && inDesignStudio && (!showZoneSubTree || !zonesExpanded)) ||
        (feat.id === 'redundancy' && shellState.activeModuleId === 'redundancy') ||
        (feat.id === 'unlock-tag-limit' && shellState.activeModuleId === 'license-manager' && shellState.selectedFeatureId === 'unlock-tag-limit') ||
        (feat.id === 'overview-matrix' && shellState.activeModuleId === 'feature-builder' && !shellState.selectedFeatureId));

    const featKey = isMain ? `feat:${feat.id}` : `subfeat:${scopeId}:${feat.id}`;
    rows.push(
      renderTreeRow({
        key: featKey,
        depth: baseDepth + 1,
        label: feat.label,
        icon: feat.icon,
        expandable: showZoneSubTree,
        expanded: zonesExpanded,
        selected: isSelected,
        badge: fInfo.badgeText,
        badgeCls: fInfo.badgeCls,
      }),
    );

    if (zonesExpanded) {
      const showAllZones = !q || matchesSearch(`${feat.label} ${feat.id}`);
      if (showAllZones || matchesSearch('Main Plant View')) {
        const mainRollup = shellState.designAlarmRollups?.main || null;
        rows.push(
          renderTreeRow({
            key: isMain ? 'design-zone:main' : `subzone:${scopeId}:main`,
            depth: baseDepth + 2,
            label: 'Main Plant View',
            icon: 'topology',
            selected: inDesignStudio && shellState.activeDesignZoneId === 'main',
            trailingHtml: renderDesignZoneRollupIndicators(mainRollup),
            title: 'Main Plant View — Plant-wide overview',
          }),
        );
      }
      const zonesToRender = showAllZones ? shellState.designZones : filteredDesignZones;
      for (const zone of zonesToRender) {
        const rollup = shellState.designAlarmRollups?.[zone.id] || null;
        const tipSuffix = rollup?.colorBlindLabel && rollup.colorBlindLabel !== 'OK'
          ? ` · ${rollup.colorBlindLabel}`
          : '';
        rows.push(
          renderTreeRow({
            key: isMain ? `design-zone:${zone.id}` : `subzone:${scopeId}:${zone.id}`,
            depth: baseDepth + 2,
            label: zone.name,
            icon: 'feature-overview',
            selected: inDesignStudio && shellState.activeDesignZoneId === zone.id,
            trailingHtml: renderDesignZoneRollupIndicators(rollup),
            title: `${zone.name}${tipSuffix}`,
          }),
        );
      }
    }
  }

  return rows;
}

async function handleTreeDropAssign(targetSubId, rawPayload) {
  if (shellState.subScadaDropBusy || !targetSubId || !rawPayload) return;
  const rootProj = getRootProject();
  if (!rootProj?.id) return;
  let parsed = null;
  try { parsed = JSON.parse(rawPayload); } catch { return; }
  if (!parsed || parsed.type !== 'main-devices' || !Array.isArray(parsed.deviceIds) || parsed.deviceIds.length === 0) {
    return;
  }

  shellState.subScadaDropBusy = true;
  try {
    const res = await fetch(`/api/projects/${encodeURIComponent(rootProj.id)}/sub-scadas/assign-devices`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deviceIds: parsed.deviceIds,
        targetSubScadaIds: [targetSubId],
      }),
    });
    const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `Assign failed (HTTP ${res.status})`);
    }
    const targetSub = shellState.subScadas.find((s) => String(s.id) === String(targetSubId));
    const subName = targetSub?.name || targetSubId;
    const msg = `Assigned ${parsed.deviceIds.length} device${parsed.deviceIds.length === 1 ? '' : 's'} to ${subName}`;
    winccLogInfo('ok', msg);
    setStatusText(msg, 'ok');
    shellState.bridge?.showToast?.(msg);
    shellState.expandedNodes.add(`sub:${targetSubId}`);
    shellState.expandedNodes.add(`sub:${targetSubId}:devices`);
    if (data.hierarchy) {
      applyHierarchy(data.hierarchy);
    } else {
      await refreshHierarchy(rootProj.id);
    }
    if (shellState.activeView === 'sub-scada-assign') {
      shellState.bridge?.setView?.('sub-scada-assign');
    }
  } catch (err) {
    const errMsg = err?.message || 'Failed to assign dragged devices.';
    winccLogInfo('error', errMsg);
    shellState.bridge?.showToast?.(errMsg);
  } finally {
    shellState.subScadaDropBusy = false;
  }
}

async function promptQuickAddSubScada() {
  const rootProj = getRootProject();
  if (!rootProj?.id) return;
  const rawName = typeof window.prompt === 'function'
    ? window.prompt('Enter new Sub-SCADA name (e.g. ETP SCADA, Power SCADA, Machine SCADA):', '')
    : '';
  const name = String(rawName || '').trim();
  if (!name) return;

  try {
    const res = await fetch(`/api/projects/${encodeURIComponent(rootProj.id)}/sub-scadas`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `Create Sub-SCADA failed (HTTP ${res.status})`);
    }
    const createdName = data.subScada?.name || name;
    winccLogInfo('ok', `Created Sub-SCADA: ${createdName}`);
    setStatusText(`Created Sub-SCADA · ${createdName}`, 'ok');
    shellState.bridge?.showToast?.(`Created Sub-SCADA "${createdName}".`);
    if (data.subScada?.id) {
      shellState.expandedNodes.add(`sub:${data.subScada.id}`);
      shellState.expandedNodes.add(`sub:${data.subScada.id}:devices`);
    }
    if (data.hierarchy) {
      applyHierarchy(data.hierarchy);
    } else {
      await refreshHierarchy(rootProj.id);
    }
    openSubScadaAssign();
  } catch (err) {
    shellState.bridge?.showToast?.(err?.message || 'Failed to create Sub-SCADA.');
  }
}

export function renderProjectTree() {
  const host = document.getElementById('tiaProjectTree');
  if (!host) return;
  const rootProj = getRootProject();
  const activeScope = getActiveScopeProject();
  const activeScopeId = String(activeScope?.id || '');
  const q = shellState.searchQuery.trim().toLowerCase();
  const rows = [];

  if (!rootProj || !rootProj.id) {
    const rootExpanded = q ? true : shellState.expandedNodes.has('root');
    rows.push(
      renderTreeRow({
        key: 'root',
        depth: 0,
        label: 'MERGE SCADA Workspace',
        icon: 'project',
        expandable: true,
        expanded: rootExpanded,
        selected: shellState.activeView === 'welcome',
      }),
    );
    if (rootExpanded) {
      const wsItems = [
        { key: 'ws:new-project', label: 'New Project (AI Prompt)', icon: 'new-project', active: shellState.activeView === 'builder' },
        { key: 'ws:existing-projects', label: 'Existing Projects (Database)', icon: 'existing-project', active: shellState.activeView === 'existing-projects' },
        { key: 'ws:catalog', label: 'Device Catalog', icon: 'catalog', active: shellState.activeView === 'catalog' },
        { key: 'ws:comm-protocol', label: 'Communication Protocols', icon: 'protocol', active: shellState.activeView === 'comm-protocol' },
      ];
      for (const it of wsItems) {
        if (!matchesSearch(it.label)) continue;
        rows.push(
          renderTreeRow({
            key: it.key,
            depth: 1,
            label: it.label,
            icon: it.icon,
            selected: it.active,
          }),
        );
      }
    }
  } else {
    const mainId = String(rootProj.id);
    const rootExpanded = q ? true : shellState.expandedNodes.has('root');
    const mainDevices = getDevicesForScope(mainId);
    const mainMappings = getMappingsForScope(mainId);

    rows.push(
      renderTreeRow({
        key: 'root',
        depth: 0,
        label: rootProj.name || mainId,
        icon: 'project',
        expandable: true,
        expanded: rootExpanded,
        selected: shellState.activeTreeKey === 'root',
        title: `Main SCADA Project: ${rootProj.name || mainId} (${mainId})`,
      }),
    );

    if (rootExpanded) {
      // 1. AI Engineering Prompt
      if (matchesSearch('AI Engineering Prompt builder')) {
        rows.push(
          renderTreeRow({
            key: 'proj:builder',
            depth: 1,
            label: 'AI Engineering Prompt',
            icon: 'ai-prompt',
            selected: shellState.activeView === 'builder',
          }),
        );
      }

      // 2. Main SCADA Devices & networks (with [Device] [Protocol] inline toggles + collapsible folders)
      rows.push(
        ...renderDevicesBranchRows({
          scopeId: mainId,
          branchKey: 'devices',
          baseDepth: 1,
          allDevices: mainDevices,
          isMain: true,
          q,
        }),
      );

      // 3. Main SCADA Communication & Tags
      if (matchesSearch('Communication & Tags live io')) {
        rows.push(
          renderTreeRow({
            key: 'proj:comm',
            depth: 1,
            label: 'Communication & Tags',
            icon: 'comm',
            selected:
              shellState.activeView === 'collectors' &&
              !shellState.selectedDeviceId &&
              activeScopeId === mainId,
            badge: mainMappings.length > 0 ? `${mainMappings.length}t` : '',
            badgeCls: mainMappings.length > 0 ? 'ok' : '',
          }),
        );
      }

      // 4. Main SCADA Features branch — STRICTLY GATED until unlocked!
      rows.push(
        ...renderFeaturesBranchRows({
          scopeId: mainId,
          branchKey: 'features',
          baseDepth: 1,
          isMain: true,
          q,
        }),
      );

      // 5. Sub-SCADA Projects section (always exposes clean + Add and Assign controls)
      const subList = Array.isArray(shellState.subScadas) ? shellState.subScadas : [];
      if (!q || subList.length > 0 || matchesSearch('Sub-SCADA Projects assign')) {
        rows.push(`
          <div class="tia-tree-section-head">
            <span class="tia-tree-section-title" title="Multi Sub-SCADA Projects under ${escHtml(rootProj.name || mainId)}">
              Sub-SCADA Projects (${subList.length})
            </span>
            <span class="tia-tree-section-actions">
              ${subList.length > 0 ? `
                <button type="button"
                        class="tia-tree-micro-btn ${shellState.activeView === 'sub-scada-assign' ? 'active' : ''}"
                        data-tree-action="assign-sub-scadas"
                        title="Open Sub-SCADA Device Assignment (Pick &amp; Place)">
                  Assign
                </button>
              ` : ''}
              <button type="button"
                      class="tia-tree-micro-btn"
                      data-tree-action="add-sub-scada"
                      title="Add new Sub-SCADA Project">
                +
              </button>
            </span>
          </div>
        `);

        for (const sub of subList) {
          const sid = String(sub.id);
          const subKey = `sub:${sid}`;
          const subDevs = Array.isArray(sub.devices) ? sub.devices : [];
          const subMaps = Array.isArray(sub.mappings) ? sub.mappings : [];
          const subDevMatches = subDevs.some((d) =>
            matchesSearch(`${d.name} ${d.protocol} ${normalizeProtocolLabel(d.protocol || '')} ${d.brand} ${d.model} ${d.deviceType}`),
          );
          if (q && !matchesSearch(sub.name) && !subDevMatches && !matchesSearch('Communication & Tags Features')) {
            continue;
          }

          const subExpanded = q ? true : shellState.expandedNodes.has(subKey);
          rows.push(
            renderTreeRow({
              key: subKey,
              depth: 1,
              label: sub.name || sid,
              icon: 'project',
              expandable: true,
              expanded: subExpanded,
              selected: shellState.activeTreeKey === subKey,
              badge: String(subDevs.length),
              badgeCls: subDevs.length > 0 ? 'ok' : '',
              dropSubId: sid,
              title: `Sub-SCADA: ${sub.name || sid} (${subDevs.length} devices) · Drop Main devices here to assign`,
            }),
          );

          if (subExpanded) {
            rows.push(
              ...renderDevicesBranchRows({
                scopeId: sid,
                branchKey: `sub:${sid}:devices`,
                baseDepth: 2,
                allDevices: subDevs,
                isMain: false,
                q,
              }),
            );

            if (matchesSearch('Communication & Tags live io') || matchesSearch(sub.name)) {
              rows.push(
                renderTreeRow({
                  key: `sub:${sid}:comm`,
                  depth: 2,
                  label: 'Communication & Tags',
                  icon: 'comm',
                  selected:
                    shellState.activeView === 'collectors' &&
                    !shellState.selectedDeviceId &&
                    activeScopeId === sid,
                  badge: subMaps.length > 0 ? `${subMaps.length}t` : '',
                  badgeCls: subMaps.length > 0 ? 'ok' : '',
                }),
              );
            }

            // Strictly gated per Sub-SCADA!
            rows.push(
              ...renderFeaturesBranchRows({
                scopeId: sid,
                branchKey: `sub:${sid}:features`,
                baseDepth: 2,
                isMain: false,
                q,
              }),
            );
          }
        }
      }
    }
  }

  host.innerHTML = rows.join('');

  // Bind Device / Protocol inline mode toggles
  host.querySelectorAll('[data-tree-group-mode]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const mode = btn.getAttribute('data-tree-group-mode');
      const scopeId = btn.getAttribute('data-tree-scope');
      if (scopeId && mode) setDeviceGroupMode(scopeId, mode);
    });
  });

  // Bind Sub-SCADA section header actions (Assign / +)
  host.querySelectorAll('[data-tree-action]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const act = btn.getAttribute('data-tree-action');
      if (act === 'assign-sub-scadas') {
        openSubScadaAssign();
      } else if (act === 'add-sub-scada') {
        void promptQuickAddSubScada();
      }
    });
  });

  // Bind expand/collapse carets
  host.querySelectorAll('[data-tree-toggle]').forEach((caret) => {
    caret.addEventListener('click', (e) => {
      e.stopPropagation();
      const key = caret.getAttribute('data-tree-toggle');
      if (!key) return;
      if (key === 'feat:design-studio' || /^subfeat:[^:]+:design-studio$/.test(key)) {
        shellState.designZonesCollapsed = !shellState.designZonesCollapsed;
      } else if (shellState.expandedNodes.has(key)) {
        shellState.expandedNodes.delete(key);
      } else {
        shellState.expandedNodes.add(key);
      }
      renderProjectTree();
    });
  });

  // Bind HTML5 dragstart on draggable Main devices / folders
  host.querySelectorAll('[data-tree-drag-payload]').forEach((row) => {
    row.addEventListener('dragstart', (e) => {
      const payload = row.getAttribute('data-tree-drag-payload') || '';
      if (!payload) return;
      e.dataTransfer?.setData('application/x-merge-devices', payload);
      e.dataTransfer?.setData('text/plain', payload);
      if (e.dataTransfer) e.dataTransfer.effectAllowed = 'copy';
    });
  });

  // Bind HTML5 drop targets on Sub-SCADA nodes & their Devices & networks branches
  host.querySelectorAll('[data-tree-drop-sub]').forEach((row) => {
    const subId = row.getAttribute('data-tree-drop-sub');
    if (!subId) return;
    row.addEventListener('dragover', (e) => {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      row.classList.add('tia-tree-drop-active');
    });
    row.addEventListener('dragleave', (e) => {
      if (e.relatedTarget && row.contains(e.relatedTarget)) return;
      row.classList.remove('tia-tree-drop-active');
    });
    row.addEventListener('drop', (e) => {
      e.preventDefault();
      row.classList.remove('tia-tree-drop-active');
      const raw = e.dataTransfer?.getData('application/x-merge-devices') || e.dataTransfer?.getData('text/plain') || '';
      void handleTreeDropAssign(subId, raw);
    });
  });

  // Bind tree row clicks
  host.querySelectorAll('[data-tree-key]').forEach((row) => {
    row.addEventListener('click', () => {
      const key = row.getAttribute('data-tree-key');
      if (!key) return;
      handleTreeNodeClick(key);
    });
  });
}

function handleTreeNodeClick(key) {
  shellState.activeTreeKey = key;

  if (key === 'root') {
    const rootProj = getRootProject();
    if (!rootProj) {
      shellState.bridge?.setView?.('welcome');
    } else {
      setActiveScopeProject(rootProj);
      if (shellState.expandedNodes.has('root')) shellState.expandedNodes.delete('root');
      else shellState.expandedNodes.add('root');
      renderProjectTree();
      renderDetailsView();
      renderInspectorBody();
    }
    return;
  }

  if (key === 'ws:new-project') {
    shellState.bridge?.newProject?.();
    return;
  }
  if (key === 'ws:existing-projects') {
    shellState.bridge?.setView?.('existing-projects');
    return;
  }
  if (key === 'ws:catalog') {
    shellState.bridge?.setView?.('catalog');
    return;
  }
  if (key === 'ws:comm-protocol') {
    shellState.bridge?.setView?.('comm-protocol');
    return;
  }

  if (key === 'proj:builder') {
    shellState.selectedDeviceId = null;
    shellState.selectedFeatureId = null;
    shellState.bridge?.setView?.('builder');
    return;
  }

  if (key === 'devices') {
    const rootProj = getRootProject();
    if (rootProj) setActiveScopeProject(rootProj);
    shellState.expandedNodes.add('devices');
    shellState.selectedFeatureId = null;
    renderProjectTree();
    renderDetailsView();
    renderInspectorBody();
    return;
  }

  if (key === 'devices:empty') {
    shellState.bridge?.setView?.('builder');
    return;
  }

  // Collapsible device-type or protocol folder
  if (key.startsWith('grp:')) {
    if (shellState.expandedNodes.has(key)) shellState.expandedNodes.delete(key);
    else shellState.expandedNodes.add(key);
    renderProjectTree();
    return;
  }

  if (key.startsWith('dev:')) {
    const devId = key.slice(4);
    const rootProj = getRootProject();
    selectDevice(devId, rootProj?.id || null);
    return;
  }

  if (key === 'proj:comm') {
    const rootProj = getRootProject();
    openCommunicationAndTags(rootProj?.id || null);
    return;
  }

  if (key === 'features') {
    const rootProj = getRootProject();
    shellState.expandedNodes.add('features');
    selectFeature('overview-matrix', rootProj?.id || null);
    return;
  }

  if (key.startsWith('feat:')) {
    const featId = key.slice(5);
    const rootProj = getRootProject();
    selectFeature(featId, rootProj?.id || null);
    return;
  }

  if (key.startsWith('design-zone:')) {
    const zoneId = key.slice('design-zone:'.length) || 'main';
    selectDesignZone(zoneId);
    return;
  }

  // Sub-SCADA tree node interactions
  if (key.startsWith('subdev:')) {
    const rest = key.slice('subdev:'.length);
    const sepIdx = rest.indexOf(':');
    if (sepIdx > 0) {
      const subId = rest.slice(0, sepIdx);
      const devId = rest.slice(sepIdx + 1);
      selectDevice(devId, subId);
    }
    return;
  }

  if (key.startsWith('subfeat:')) {
    const rest = key.slice('subfeat:'.length);
    const sepIdx = rest.indexOf(':');
    if (sepIdx > 0) {
      const subId = rest.slice(0, sepIdx);
      const featId = rest.slice(sepIdx + 1);
      selectFeature(featId, subId);
    }
    return;
  }

  if (key.startsWith('subzone:')) {
    const rest = key.slice('subzone:'.length);
    const sepIdx = rest.indexOf(':');
    if (sepIdx > 0) {
      const subId = rest.slice(0, sepIdx);
      const zoneId = rest.slice(sepIdx + 1) || 'main';
      const subProj = findScopeProjectById(subId);
      if (subProj) setActiveScopeProject(subProj);
      selectDesignZone(zoneId);
    }
    return;
  }

  if (key.startsWith('sub:')) {
    const parts = key.split(':');
    const subId = parts[1] || '';
    const subSection = parts[2] || '';
    const subProj = findScopeProjectById(subId);
    if (!subProj) return;

    if (!subSection) {
      setActiveScopeProject(subProj);
      if (shellState.expandedNodes.has(key)) shellState.expandedNodes.delete(key);
      else shellState.expandedNodes.add(key);
      renderProjectTree();
      renderDetailsView();
      renderInspectorBody();
      return;
    }
    if (subSection === 'devices') {
      if (parts[3] === 'empty') {
        openSubScadaAssign();
        return;
      }
      setActiveScopeProject(subProj);
      shellState.expandedNodes.add(`sub:${subId}`);
      shellState.expandedNodes.add(`sub:${subId}:devices`);
      renderProjectTree();
      renderDetailsView();
      renderInspectorBody();
      return;
    }
    if (subSection === 'comm') {
      openCommunicationAndTags(subId);
      return;
    }
    if (subSection === 'features') {
      shellState.expandedNodes.add(`sub:${subId}`);
      shellState.expandedNodes.add(`sub:${subId}:features`);
      selectFeature('overview-matrix', subId);
    }
  }
}

export function setActiveScopeProject(projectObj) {
  if (!projectObj || !projectObj.id) return null;
  const matched = findScopeProjectById(projectObj.id) || projectObj;
  const prevId = String(shellState.activeScopeProject?.id || '');
  const nextId = String(matched.id);
  shellState.activeScopeProject = matched;
  shellState.activeProject = matched;
  if (!shellState.mainProject && !matched.parentProjectId) {
    shellState.mainProject = matched;
  }
  if (prevId !== nextId) {
    resetDesignZonesState();
    shellState.selectedDeviceId = null;
    shellState.selectedFeatureId = null;
  }
  syncActiveScopeViewProjection();
  if (typeof window !== 'undefined') {
    if (!window.__mergeActiveAiProject || String(window.__mergeActiveAiProject.id) !== nextId) {
      window.__mergeActiveAiProject = matched;
      window.__mergeAiProjectReload = true;
    }
  }
  updateTopBarState();
  renderProjectTree();
  renderDetailsView();
  renderInspectorBody();
  updateEditorHeader();
  return matched;
}

export function openSubScadaAssign() {
  const rootProj = getRootProject();
  if (!rootProj?.id) {
    shellState.bridge?.setView?.('existing-projects');
    return;
  }
  shellState.selectedDeviceId = null;
  shellState.selectedFeatureId = null;
  shellState.activeTreeKey = 'sub-scada-assign';
  if (typeof shellState.bridge?.openSubScadaAssign === 'function') {
    shellState.bridge.openSubScadaAssign();
  } else {
    shellState.bridge?.setView?.('sub-scada-assign');
  }
}

export function selectDevice(deviceId, scopeProjectId = null) {
  const targetScope = scopeProjectId ? findScopeProjectById(scopeProjectId) : getActiveScopeProject();
  const scopeId = String(targetScope?.id || getRootProject()?.id || '');
  const isMain = scopeId === String(getRootProject()?.id || '');
  if (targetScope && String(getActiveScopeProject()?.id || '') !== scopeId) {
    setActiveScopeProject(targetScope);
  }
  const scopeDevices = getDevicesForScope(scopeId);
  const dev = scopeDevices.find((d) => String(d.id) === String(deviceId)) || null;
  shellState.selectedDeviceId = dev ? dev.id : deviceId;
  shellState.selectedFeatureId = null;
  shellState.activeTreeKey = isMain ? `dev:${shellState.selectedDeviceId}` : `subdev:${scopeId}:${shellState.selectedDeviceId}`;
  shellState.expandedNodes.add('root');
  if (isMain) {
    shellState.expandedNodes.add('devices');
  } else {
    shellState.expandedNodes.add(`sub:${scopeId}`);
    shellState.expandedNodes.add(`sub:${scopeId}:devices`);
  }

  // Auto-expand the folder containing this device in the current grouping mode
  if (dev && scopeId) {
    const mode = getDeviceGroupMode(scopeId);
    const grp = groupDevicesForTree([dev], mode)[0];
    if (grp) {
      shellState.expandedNodes.add(`grp:${scopeId}:${mode}:${grp.key}`);
    }
  }

  window.__mergeSelectDeviceId = shellState.selectedDeviceId;
  window.__mergeSingleDeviceFocus = shellState.selectedDeviceId;

  winccLogInfo('info', `Selected device: ${dev ? dev.name : shellState.selectedDeviceId}`);
  if (typeof shellState.bridge?.openDeviceConfig === 'function') {
    shellState.bridge.openDeviceConfig(dev || { id: shellState.selectedDeviceId }, targetScope || null);
  } else {
    shellState.bridge?.setView?.('collectors');
  }
  renderProjectTree();
  renderDetailsView();
  renderInspectorBody();
  updateEditorHeader();
}

export function openCommunicationAndTags(scopeProjectId = null) {
  const targetScope = scopeProjectId ? findScopeProjectById(scopeProjectId) : getActiveScopeProject();
  const rootId = String(getRootProject()?.id || '');
  const scopeId = String(targetScope?.id || rootId || '');
  const isMain = !scopeId || scopeId === rootId;

  shellState.selectedDeviceId = null;
  shellState.selectedFeatureId = null;
  shellState.activeTreeKey = isMain ? 'proj:comm' : `sub:${scopeId}:comm`;
  window.__mergeSingleDeviceFocus = null;

  if (targetScope && typeof shellState.bridge?.openSubScadaScope === 'function') {
    shellState.bridge.openSubScadaScope(targetScope, 'collectors');
  } else {
    if (targetScope) setActiveScopeProject(targetScope);
    shellState.bridge?.setView?.('collectors');
  }
  renderProjectTree();
  renderDetailsView();
  renderInspectorBody();
  updateEditorHeader();
}

export function selectFeature(featureId, scopeProjectId = null) {
  const fMeta = FEATURE_META_BY_ID.get(featureId) || WINCC_FEATURES[0];
  if (fMeta.adminOnly && !isShellAdmin()) {
    shellState.bridge?.showToast?.('Administrator privileges required.');
    return;
  }
  const targetScope = scopeProjectId ? findScopeProjectById(scopeProjectId) : getActiveScopeProject();
  const rootId = String(getRootProject()?.id || '');
  const scopeId = String(targetScope?.id || rootId || '');
  const isMain = !scopeId || scopeId === rootId;

  if (targetScope && String(getActiveScopeProject()?.id || '') !== scopeId) {
    setActiveScopeProject(targetScope);
  }
  shellState.selectedFeatureId = fMeta.id;
  shellState.selectedDeviceId = null;
  shellState.activeTreeKey = isMain ? `feat:${fMeta.id}` : `subfeat:${scopeId}:${fMeta.id}`;
  shellState.expandedNodes.add('root');
  if (isMain) {
    shellState.expandedNodes.add('features');
  } else {
    shellState.expandedNodes.add(`sub:${scopeId}`);
    shellState.expandedNodes.add(`sub:${scopeId}:features`);
  }

  winccLogInfo('info', `Opened Feature: ${fMeta.label}${!isMain && targetScope?.name ? ` (${targetScope.name})` : ''}`);
  if (fMeta.moduleId === 'design-studio') {
    shellState.bridge?.openProjectModule?.('design-studio', { focusFeatureId: 'design-studio' });
  } else if (fMeta.moduleId === 'redundancy') {
    shellState.bridge?.openProjectModule?.('redundancy', { focusFeatureId: 'redundancy' });
  } else if (fMeta.moduleId === 'license-manager') {
    shellState.bridge?.openProjectModule?.('license-manager', { mode: 'unlock-tag-limit', focusFeatureId: 'unlock-tag-limit' });
  } else {
    shellState.bridge?.openProjectModule?.('feature-builder', { focusFeatureId: fMeta.id });
  }
  renderProjectTree();
  renderDetailsView();
  renderInspectorBody();
  updateEditorHeader();
}

export function renderDetailsView() {
  const body = document.getElementById('tiaDetailsBody');
  const ctxBadge = document.getElementById('tiaDetailsCtx');
  if (!body) return;

  const proj = getActiveScopeProject();
  const tk = String(shellState.activeTreeKey || '');
  const inFeatures =
    Boolean(proj && isFeaturesUnlocked(proj.id)) &&
    (shellState.activeView === 'mod-host' ||
      tk === 'features' ||
      tk.startsWith('feat:') ||
      tk.startsWith('design-zone:') ||
      tk.endsWith(':features') ||
      tk.startsWith('subfeat:') ||
      tk.startsWith('subzone:'));

  if (!proj || !proj.id) {
    if (ctxBadge) ctxBadge.textContent = 'Workspace';
    body.innerHTML = `
      <table class="tia-grid">
        <thead><tr><th>Name</th><th>Info</th></tr></thead>
        <tbody>
          <tr><td>Database</td><td>SQLite Connected</td></tr>
          <tr><td>Device I/O</td><td>Live Read / Write</td></tr>
          <tr><td>Status</td><td>Ready for Project</td></tr>
        </tbody>
      </table>
    `;
    return;
  }

  if (inFeatures) {
    if (ctxBadge) ctxBadge.textContent = 'Features';
    const detailFeatures = isUnlockTagLimitRevealed(proj.id)
      ? [...WINCC_FEATURES, UNLOCK_TAG_LIMIT_FEATURE]
      : WINCC_FEATURES;
    const featureRows = detailFeatures.filter((f) => !f.isOverview).map((f) => {
      const info = getFeatureInfoFromPlan(f.id);
      let statusTxt;
      if (f.id === 'design-studio') {
        if (info.enabled) {
          statusTxt = info.viewMode === '2d' ? '2D Only' : info.viewMode === '3d' ? '3D Only' : '2D + 3D';
        } else {
          statusTxt = info.configured ? 'OFF' : 'Not Configured';
        }
      } else if (f.id === 'unlock') {
        statusTxt = `${info.tagCount || 0} key(s)`;
      } else if (f.id === 'unlock-tag-limit') {
        statusTxt = '+N Hybrid-PQC Quota';
      } else if (info.enabled) {
        statusTxt = `Enabled${info.tagCount !== null ? ` · ${info.tagCount} tags` : ''}`;
      } else {
        statusTxt = info.configured ? 'Disabled' : 'Not saved';
      }
      const isSel = shellState.selectedFeatureId === f.id;
      return `
        <tr class="${isSel ? 'selected' : ''}" data-detail-feat="${escHtml(f.id)}" style="cursor:pointer;">
          <td>${escHtml(f.label)}</td>
          <td class="mono" style="font-size:10px;color:${info.enabled ? '#1f7a3e' : '#596678'};">${escHtml(statusTxt)}</td>
        </tr>
      `;
    });
    body.innerHTML = `
      <table class="tia-grid">
        <thead><tr><th>Name</th><th>Info</th></tr></thead>
        <tbody>${featureRows.join('')}</tbody>
      </table>
    `;
    body.querySelectorAll('[data-detail-feat]').forEach((tr) => {
      tr.addEventListener('click', () => selectFeature(tr.getAttribute('data-detail-feat')));
    });
    return;
  }

  if (ctxBadge) ctxBadge.textContent = `Devices (${shellState.devices.length})`;
  if (shellState.devices.length === 0) {
    body.innerHTML = `
      <table class="tia-grid">
        <thead><tr><th>Name</th><th>Info</th></tr></thead>
        <tbody>
          <tr><td>Project</td><td>${escHtml(proj.name || proj.id)}</td></tr>
          <tr><td>Devices</td><td>0 configured</td></tr>
          <tr><td>Tag Limit</td><td>${escHtml(proj.tagLimit ?? 'Unlimited')}</td></tr>
        </tbody>
      </table>
    `;
    return;
  }

  body.innerHTML = `
    <table class="tia-grid">
      <thead><tr><th>Name</th><th>Info</th></tr></thead>
      <tbody>
        ${shellState.devices
          .map((d) => {
            const info = [d.protocol || 'unset', `${d.tagCount} tags`].join(' · ');
            return `
              <tr class="${shellState.selectedDeviceId === d.id ? 'selected' : ''}" data-detail-dev="${escHtml(d.id)}" style="cursor:pointer;">
                <td>${escHtml(d.name)}</td>
                <td class="mono" style="font-size:10px;color:#364252;">${escHtml(info)}</td>
              </tr>
            `;
          })
          .join('')}
      </tbody>
    </table>
  `;
  body.querySelectorAll('[data-detail-dev]').forEach((tr) => {
    tr.addEventListener('click', () => selectDevice(tr.getAttribute('data-detail-dev')));
  });
}

function renderInspectorBody() {
  const titleEl = document.getElementById('tiaInspTitle');
  const body = document.getElementById('tiaInspBody');
  if (!body) return;

  const proj = shellState.activeProject;
  const dev = shellState.selectedDeviceId
    ? shellState.devices.find((d) => d.id === shellState.selectedDeviceId)
    : null;
  const feat = shellState.selectedFeatureId
    ? FEATURE_META_BY_ID.get(shellState.selectedFeatureId)
    : null;

  if (titleEl) {
    if (dev) titleEl.textContent = `Inspector · ${dev.name}`;
    else if (feat) titleEl.textContent = `Inspector · ${feat.label}`;
    else if (proj) titleEl.textContent = `Inspector · ${proj.name || proj.id}`;
    else titleEl.textContent = 'Inspector · Workspace';
  }

  document.querySelectorAll('#tiaInspTabs [data-insp-tab]').forEach((tabBtn) => {
    const isAct = tabBtn.getAttribute('data-insp-tab') === shellState.inspectorTab;
    tabBtn.classList.toggle('active', isAct);
    tabBtn.setAttribute('aria-selected', isAct ? 'true' : 'false');
  });

  if (shellState.inspectorTab === 'info') {
    if (shellState.infoLog.length === 0) {
      body.innerHTML = '<div class="tia-empty-state" style="padding:12px;">No engineering log entries yet.</div>';
      return;
    }
    body.innerHTML = `
      <table class="tia-grid">
        <thead><tr><th style="width:74px;">Time</th><th style="width:68px;">Level</th><th>Message</th></tr></thead>
        <tbody>
          ${shellState.infoLog
            .map((entry) => {
              const cls = entry.level === 'error' ? 'crit' : entry.level === 'warn' ? 'warn' : entry.level === 'ok' ? 'ok' : 'info';
              return `
                <tr>
                  <td class="mono">${escHtml(entry.ts)}</td>
                  <td><span class="tia-badge ${cls}" style="height:15px;font-size:9px;">${escHtml(entry.level.toUpperCase())}</span></td>
                  <td>${escHtml(entry.msg)}</td>
                </tr>
              `;
            })
            .join('')}
        </tbody>
      </table>
    `;
    return;
  }

  if (shellState.inspectorTab === 'diagnostics') {
    const userInfo = shellState.bridge?.getAuthSummary?.() || { username: '—', role: '—' };
    const unlocked = isFeaturesUnlocked();
    const rev = shellState.featurePlan?.featureState?.configRevision;
    body.innerHTML = `
      <dl class="tia-prop-grid">
        <dt>Active Project ID</dt><dd class="mono">${escHtml(proj?.id || 'None')}</dd>
        <dt>Project Name</dt><dd>${escHtml(proj?.name || 'No Project Selected')}</dd>
        <dt>Configured Devices</dt><dd class="mono">${shellState.devices.length}</dd>
        <dt>Mapped Tags</dt><dd class="mono">${shellState.mappings.length}</dd>
        <dt>Features Section</dt><dd><span class="tia-badge ${unlocked ? 'ok' : 'offline'}">${unlocked ? 'UNLOCKED' : 'GATED (Complete Comm & Tags first)'}</span></dd>
        <dt>Feature Builder Rev</dt><dd class="mono">${rev ? `rev-${rev}` : 'Not saved'}</dd>
        <dt>SQLite Database</dt><dd><span class="tia-badge ok">CONNECTED</span></dd>
        <dt>Live I/O Engine</dt><dd><span class="tia-badge online">${escHtml(shellState.online ? 'ONLINE · READ/WRITE' : 'OFFLINE')}</span></dd>
        <dt>Authenticated User</dt><dd>${escHtml(userInfo.username)} (${escHtml(userInfo.role)})</dd>
      </dl>
    `;
    return;
  }

  // Properties tab
  if (dev) {
    const endpoint = dev.serialPath
      ? `${dev.serialPath}${dev.baudRate ? ` @ ${dev.baudRate} baud` : ''}`
      : (dev.host ? `${dev.host}${dev.port ? `:${dev.port}` : ''}` : 'Not configured');
    body.innerHTML = `
      <dl class="tia-prop-grid">
        <dt>Device Name</dt><dd><strong>${escHtml(dev.name)}</strong></dd>
        <dt>Device ID</dt><dd class="mono">${escHtml(dev.id)}</dd>
        <dt>Type</dt><dd>${escHtml(dev.deviceType || '—')}</dd>
        <dt>Brand / Model</dt><dd>${escHtml([dev.brand, dev.model].filter(Boolean).join(' · ') || '—')}</dd>
        <dt>Protocol</dt><dd class="mono">${escHtml(dev.protocol || 'Unassigned')}</dd>
        <dt>Endpoint</dt><dd class="mono">${escHtml(endpoint)}</dd>
        <dt>Slave / Unit ID</dt><dd class="mono">${escHtml(dev.slaveId !== '' ? String(dev.slaveId) : '—')}</dd>
        <dt>Mapped Tags</dt><dd class="mono">${dev.tagCount}</dd>
        <dt>Status</dt><dd><span class="tia-badge ${dev.enabled ? 'ok' : 'offline'}">${dev.enabled ? 'ENABLED' : 'DISABLED'}</span></dd>
      </dl>
    `;
    return;
  }

  if (feat && proj) {
    const fInfo = getFeatureInfoFromPlan(feat.id);
    const rev = shellState.featurePlan?.featureState?.configRevision;
    const designModeRow = feat.id === 'design-studio'
      ? `<dt>View Mode</dt><dd class="mono">${escHtml(
          fInfo.enabled
            ? (fInfo.viewMode === '2d' ? '2D Only' : fInfo.viewMode === '3d' ? '3D Only' : '2D + 3D')
            : (fInfo.configured ? 'OFF' : 'Not Configured'),
        )}</dd>`
      : '';
    body.innerHTML = `
      <dl class="tia-prop-grid">
        <dt>Feature</dt><dd><strong>${escHtml(feat.label)}</strong></dd>
        <dt>Feature ID</dt><dd class="mono">${escHtml(feat.id)}</dd>
        <dt>Target Module</dt><dd class="mono">${escHtml(feat.moduleId)}</dd>
        <dt>State</dt><dd><span class="tia-badge ${fInfo.enabled ? 'ok' : 'offline'}">${fInfo.enabled ? 'ENABLED' : (fInfo.configured ? 'DISABLED' : 'PENDING SAVE')}</span></dd>
        ${designModeRow}
        <dt>Selected Tags</dt><dd class="mono">${fInfo.tagCount !== null ? String(fInfo.tagCount) : 'All / N/A'}</dd>
        <dt>Config Revision</dt><dd class="mono">${rev ? `rev-${rev}` : 'Draft'}</dd>
      </dl>
    `;
    return;
  }

  if (proj) {
    body.innerHTML = `
      <dl class="tia-prop-grid">
        <dt>Project Name</dt><dd><strong>${escHtml(proj.name || proj.id)}</strong></dd>
        <dt>Project ID</dt><dd class="mono">${escHtml(proj.id)}</dd>
        <dt>Project Type</dt><dd>${escHtml(proj.type || 'SCADA Project')}</dd>
        <dt>Tag Limit</dt><dd class="mono">${escHtml(proj.tagLimit ?? 'Unlimited')}</dd>
        <dt>Analyzed Devices</dt><dd class="mono">${shellState.devices.length}</dd>
        <dt>Mapped Tags</dt><dd class="mono">${shellState.mappings.length}</dd>
        <dt>Features Tree</dt><dd><span class="tia-badge ${isFeaturesUnlocked(proj.id) ? 'ok' : 'offline'}">${isFeaturesUnlocked(proj.id) ? 'UNLOCKED' : 'LOCKED UNTIL FEATURE BUILDER'}</span></dd>
      </dl>
    `;
    return;
  }

  body.innerHTML = `
    <dl class="tia-prop-grid">
      <dt>Workstation</dt><dd>MERGE AI SCADA SYSTEM BUILDER</dd>
      <dt>Engineering UI</dt><dd>WinCC TIA Portal Engineering Shell</dd>
      <dt>Active Project</dt><dd>None — Create a New Project or open an Existing Project</dd>
      <dt>Persistence</dt><dd>SQLite Database (Real Read/Write)</dd>
    </dl>
  `;
}

export function setStatusText(text, level = 'ok') {
  shellState.statusText = String(text || '').trim() || 'MERGE AI SCADA SYSTEM BUILDER ready · SQLite Connected';
  shellState.statusLevel = level;
  const txtEl = document.getElementById('tiaStatusText');
  const iconEl = document.getElementById('tiaStatusIcon');
  if (txtEl) txtEl.textContent = shellState.statusText;
  if (iconEl) {
    const iconName = level === 'error' ? 'error' : level === 'warn' ? 'warning' : 'check';
    const cls = level === 'error' ? 'tia-icon-crit' : level === 'warn' ? 'tia-icon-warn' : 'tia-icon-ok';
    iconEl.className = cls;
    iconEl.innerHTML = winccIcon(iconName, 12);
  }
}

function notifySidebarLayoutChange(reason = 'layout') {
  const payload = {
    reason,
    collapsed: shellState.sidebarCollapsed,
    sidebarTab: shellState.designFocus.sidebarTab,
    focusActive: shellState.designFocus.active,
    clientPreview: shellState.designFocus.clientPreview,
  };
  const emit = () => {
    for (const fn of shellState.designFocus.layoutListeners) {
      try {
        fn(payload);
      } catch {
        // ignore listener errors
      }
    }
  };
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(emit);
  } else {
    emit();
  }
}

function syncSidebarViewDom() {
  const treeView = document.getElementById('tiaSidebarTreeView');
  const toolView = document.getElementById('tiaSidebarDesignToolView');
  const isDesignTab = shellState.designFocus.active && shellState.designFocus.sidebarTab === 'design-tool';
  if (treeView) treeView.style.display = isDesignTab ? 'none' : 'flex';
  if (toolView) toolView.style.display = isDesignTab ? 'flex' : 'none';

  const railTree = document.getElementById('tiaRailTree');
  const railDesignTool = document.getElementById('tiaRailDesignTool');
  if (railTree) railTree.classList.toggle('active', !shellState.sidebarCollapsed && !isDesignTab);
  if (railDesignTool) {
    railDesignTool.style.display = shellState.designFocus.active ? 'inline-flex' : 'none';
    railDesignTool.classList.toggle('active', !shellState.sidebarCollapsed && isDesignTab);
  }

  const railDesignerAi = document.getElementById('tiaRailDesignerAi');
  if (railDesignerAi) {
    const allowed = typeof shellState.bridge?.canOpenDesignerAi === 'function'
      ? Boolean(shellState.bridge.canOpenDesignerAi())
      : true;
    const showAiRail = Boolean(shellState.activeProject?.id) && allowed;
    railDesignerAi.style.display = showAiRail ? 'inline-flex' : 'none';
    railDesignerAi.classList.toggle('active', showAiRail && shellState.activeView === 'designer-ai');
    updateDesignerAiRailIndicator();
  }
}

function scheduleSidebarResizeNotify() {
  if (typeof requestAnimationFrame !== 'function') {
    notifySidebarLayoutChange('sidebar-resize');
    return;
  }
  if (sidebarResizeRaf) return;
  sidebarResizeRaf = requestAnimationFrame(() => {
    sidebarResizeRaf = 0;
    notifySidebarLayoutChange('sidebar-resize');
  });
}

function initSidebarSplitter() {
  if (sidebarSplitter) return;
  const handleEl = document.getElementById('tiaSidebarResizer');
  const targetEl = document.getElementById('tiaSidebar');
  const containerEl = document.querySelector('.tia-workspace');
  if (!handleEl || !targetEl) return;

  sidebarSplitter = attachVerticalSplitter({
    handleEl,
    targetEl,
    containerEl,
    min: 180,
    max: 520,
    defaultSize: 264,
    minOtherPane: 360,
    maxRatio: 0.45,
    cssVarName: '--tia-sidebar-width',
    storage: createSplitterStorageAdapter(SIDEBAR_WIDTH_STORAGE_KEY),
    isDisabled: () => (
      shellState.sidebarCollapsed
      || (typeof window !== 'undefined' && window.innerWidth <= 720)
      || Boolean(document.getElementById('appShell')?.classList.contains('tia-client-preview'))
    ),
    onResize: () => {
      scheduleSidebarResizeNotify();
    },
    onResizeEnd: () => {
      if (sidebarResizeRaf && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(sidebarResizeRaf);
        sidebarResizeRaf = 0;
      }
      notifySidebarLayoutChange('sidebar-resize-end');
    },
  });
}

function setSidebarCollapsed(collapsed) {
  const next = Boolean(collapsed);
  const changed = next !== shellState.sidebarCollapsed;
  shellState.sidebarCollapsed = next;
  const sb = document.getElementById('tiaSidebar');
  if (sb) sb.classList.toggle('collapsed', shellState.sidebarCollapsed);
  if (!shellState.sidebarCollapsed) {
    sidebarSplitter?.reClamp();
  }
  syncSidebarViewDom();
  if (changed) {
    shellState.designFocus.callbacks?.onSidebarCollapseChange?.(shellState.sidebarCollapsed);
    notifySidebarLayoutChange('sidebar-collapse');
  }
}

export function setDesignSidebarTab(tab = 'tree', { expand = true } = {}) {
  const normalized = tab === 'design-tool' && shellState.designFocus.active ? 'design-tool' : 'tree';
  const prevTab = shellState.designFocus.sidebarTab;
  const prevCollapsed = shellState.sidebarCollapsed;
  shellState.designFocus.sidebarTab = normalized;
  if (expand && shellState.sidebarCollapsed) {
    shellState.sidebarCollapsed = false;
    const sb = document.getElementById('tiaSidebar');
    if (sb) sb.classList.remove('collapsed');
    sidebarSplitter?.reClamp();
  }
  syncSidebarViewDom();
  if (prevTab !== normalized) {
    shellState.designFocus.callbacks?.onSidebarTabChange?.(normalized);
  }
  if (prevCollapsed !== shellState.sidebarCollapsed) {
    shellState.designFocus.callbacks?.onSidebarCollapseChange?.(shellState.sidebarCollapsed);
  }
  if (prevTab !== normalized || prevCollapsed !== shellState.sidebarCollapsed) {
    notifySidebarLayoutChange('sidebar-tab');
  }
}

export function getDesignToolHostEl() {
  return document.getElementById('tiaDesignToolHost');
}

export function updateDesignFocusState(meta = {}) {
  if (!shellState.designFocus.active) return;
  const safe = meta && typeof meta === 'object' ? meta : {};
  const shell = document.getElementById('appShell');

  if (typeof safe.clientPreview === 'boolean') {
    const prevPreview = shellState.designFocus.clientPreview;
    shellState.designFocus.clientPreview = safe.clientPreview;
    if (shell) shell.classList.toggle('tia-client-preview', safe.clientPreview);
    document.querySelectorAll('#tiaFocusModeSeg [data-focus-mode]').forEach((btn) => {
      const m = btn.getAttribute('data-focus-mode');
      btn.classList.toggle('active', safe.clientPreview ? m === 'preview' : m === 'edit');
    });
    if (prevPreview !== safe.clientPreview) {
      if (!safe.clientPreview && !shellState.sidebarCollapsed) {
        sidebarSplitter?.reClamp();
      }
      notifySidebarLayoutChange('client-preview');
    }
  }

  if (typeof safe.breadcrumb === 'string') {
    const crumbEl = document.getElementById('tiaFocusZoneCrumb');
    if (crumbEl) {
      const clean = safe.breadcrumb.trim();
      crumbEl.textContent = clean ? `› ${clean}` : '';
      crumbEl.title = clean;
      crumbEl.style.display = clean ? 'inline' : 'none';
    }
  }

  const saveBtn = document.getElementById('tiaFocusSaveBtn');
  if (saveBtn && typeof safe.canSave === 'boolean') {
    saveBtn.disabled = !safe.canSave;
  }
}

export function enterDesignFocus(callbacks = {}) {
  const ownerId = `ds-focus-${++shellState.designFocus.ownerSeq}`;
  shellState.designFocus.active = true;
  shellState.designFocus.ownerId = ownerId;
  shellState.designFocus.callbacks = callbacks && typeof callbacks === 'object' ? callbacks : {};
  shellState.designFocus.clientPreview = Boolean(callbacks?.initialClientPreview);
  shellState.designFocus.sidebarTab = callbacks?.initialTab === 'tree' ? 'tree' : 'design-tool';

  const shell = document.getElementById('appShell');
  if (shell) {
    shell.classList.add('tia-design-focus');
    shell.classList.toggle('tia-client-preview', shellState.designFocus.clientPreview);
  }
  if (typeof callbacks?.initialCollapsed === 'boolean') {
    shellState.sidebarCollapsed = callbacks.initialCollapsed;
    document.getElementById('tiaSidebar')?.classList.toggle('collapsed', shellState.sidebarCollapsed);
    if (!shellState.sidebarCollapsed) {
      sidebarSplitter?.reClamp();
    }
  }
  syncSidebarViewDom();
  updateTopBarState();
  updateDesignFocusState({
    clientPreview: shellState.designFocus.clientPreview,
    breadcrumb: typeof callbacks?.breadcrumb === 'string' ? callbacks.breadcrumb : '',
    canSave: callbacks?.canSave !== false,
  });
  notifySidebarLayoutChange('enter-focus');
  return {
    ownerId,
    designToolHostEl: getDesignToolHostEl(),
  };
}

export function exitDesignFocus(ownerId = null) {
  if (!shellState.designFocus.active) return;
  if (ownerId && shellState.designFocus.ownerId && ownerId !== shellState.designFocus.ownerId) {
    return;
  }
  closeAllMenus();
  shellState.designFocus.active = false;
  shellState.designFocus.ownerId = null;
  shellState.designFocus.callbacks = null;
  shellState.designFocus.clientPreview = false;
  shellState.designFocus.sidebarTab = 'tree';

  const shell = document.getElementById('appShell');
  if (shell) {
    shell.classList.remove('tia-design-focus');
    shell.classList.remove('tia-client-preview');
  }
  const crumbEl = document.getElementById('tiaFocusZoneCrumb');
  if (crumbEl) {
    crumbEl.textContent = '';
    crumbEl.style.display = 'none';
  }
  syncSidebarViewDom();
  if (!shellState.sidebarCollapsed) {
    sidebarSplitter?.reClamp();
  }
  updateTopBarState();
  notifySidebarLayoutChange('exit-focus');
}

export function onSidebarLayoutChange(listener) {
  if (typeof listener !== 'function') return () => {};
  shellState.designFocus.layoutListeners.add(listener);
  return () => {
    shellState.designFocus.layoutListeners.delete(listener);
  };
}

function syncFullscreenBtnState() {
  const btn = document.getElementById('tiaFocusFullscreenBtn');
  if (!btn) return;
  const isFs = Boolean(document.fullscreenElement);
  btn.classList.toggle('active', isFs);
  btn.title = isFs ? 'Exit Fullscreen (Esc)' : 'Toggle Fullscreen (F11)';
  btn.setAttribute('aria-pressed', isFs ? 'true' : 'false');
}

async function toggleDocumentFullscreen() {
  try {
    if (document.fullscreenElement) {
      await document.exitFullscreen?.();
    } else {
      await document.documentElement?.requestFullscreen?.();
    }
  } catch {
    shellState.bridge?.showToast?.('Fullscreen is not permitted by this browser context.');
  } finally {
    syncFullscreenBtnState();
    notifySidebarLayoutChange('fullscreen');
  }
}

function setDetailsCollapsed(collapsed) {
  shellState.detailsCollapsed = Boolean(collapsed);
  const pane = document.getElementById('tiaDetailsPane');
  const body = document.getElementById('tiaDetailsBody');
  const chev = document.getElementById('tiaDetailsChevron');
  if (pane) {
    pane.style.height = shellState.detailsCollapsed ? '25px' : '';
    pane.style.minHeight = shellState.detailsCollapsed ? '25px' : '';
  }
  if (body) body.style.display = shellState.detailsCollapsed ? 'none' : '';
  if (chev) chev.innerHTML = winccIcon(shellState.detailsCollapsed ? 'chevron-right' : 'chevron-down', 12);
}

function setInspectorCollapsed(collapsed) {
  shellState.inspectorCollapsed = Boolean(collapsed);
  const pane = document.getElementById('tiaInspectorPane');
  const chev = document.getElementById('tiaInspChevron');
  if (pane) pane.classList.toggle('collapsed', shellState.inspectorCollapsed);
  if (chev) chev.innerHTML = winccIcon(shellState.inspectorCollapsed ? 'chevron-right' : 'chevron-down', 12);
  if (!shellState.inspectorCollapsed) {
    renderInspectorBody();
  }
}

function normalizeHierarchySubScada(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const mappings = Array.isArray(raw.mappings) ? raw.mappings : [];
  const rawDevices = Array.isArray(raw.devices) ? raw.devices : [];
  const merged = mergeDeviceLists(rawDevices, [], mappings);
  return {
    ...raw,
    id: String(raw.id || ''),
    name: String(raw.name || raw.id || 'Sub-SCADA'),
    parentProjectId: raw.parentProjectId ? String(raw.parentProjectId) : null,
    subScadaOrder: Number(raw.subScadaOrder || 0),
    devices: merged,
    mappings,
    deviceCount: merged.length,
    tagCount: mappings.length,
    linkedMainDeviceIds: Array.isArray(raw.linkedMainDeviceIds) ? raw.linkedMainDeviceIds.map(String) : [],
  };
}

export function applyHierarchy(data) {
  if (!data || data.ok === false || !data.mainProject) return null;
  shellState.hierarchyFetchSeq += 1;

  const rootMain = data.mainProject;
  const mainMappings = Array.isArray(rootMain.mappings) ? rootMain.mappings : [];
  const mainRawDevices = Array.isArray(rootMain.devices) ? rootMain.devices : [];
  const mainMergedDevices = mergeDeviceLists(mainRawDevices, [], mainMappings);

  shellState.mainProject = {
    ...rootMain,
    devices: mainMergedDevices,
    mappings: mainMappings,
    deviceCount: mainMergedDevices.length,
    tagCount: mainMappings.length,
  };
  shellState.mainDevices = mainMergedDevices;
  shellState.mainMappings = mainMappings;
  shellState.subScadas = (Array.isArray(data.subScadas) ? data.subScadas : [])
    .map(normalizeHierarchySubScada)
    .filter(Boolean);
  shellState.assignmentsByMainDeviceId =
    data.assignmentsByMainDeviceId && typeof data.assignmentsByMainDeviceId === 'object'
      ? data.assignmentsByMainDeviceId
      : {};

  // Auto-expand small device lists (<= 8 devices) so small single projects feel immediately open
  if (mainMergedDevices.length > 0 && mainMergedDevices.length <= 8) {
    const mode = getDeviceGroupMode(shellState.mainProject.id);
    for (const grp of groupDevicesForTree(mainMergedDevices, mode)) {
      shellState.expandedNodes.add(`grp:${shellState.mainProject.id}:${mode}:${grp.key}`);
    }
  }

  // Keep current active scope synced with fresh hierarchy data
  const curScopeId = String(shellState.activeScopeProject?.id || shellState.activeProject?.id || '');
  const matchedSub = curScopeId
    ? shellState.subScadas.find((s) => String(s.id) === curScopeId)
    : null;
  if (matchedSub) {
    shellState.activeScopeProject = matchedSub;
  } else {
    shellState.activeScopeProject = shellState.mainProject;
  }
  syncActiveScopeViewProjection();

  if (shellState.selectedDeviceId && !shellState.devices.some((d) => String(d.id) === String(shellState.selectedDeviceId))) {
    shellState.selectedDeviceId = null;
  }

  updateTopBarState();
  renderProjectTree();
  renderDetailsView();
  renderInspectorBody();
  updateEditorHeader();
  return getHierarchyState();
}

export async function refreshHierarchy(projectId = null) {
  const targetId = String(projectId || getRootProject()?.id || getActiveScopeProject()?.id || '').trim();
  if (!targetId) return null;

  const seq = ++shellState.hierarchyFetchSeq;
  const data = await fetchJsonSafe(`/api/projects/${encodeURIComponent(targetId)}/hierarchy`);
  if (seq !== shellState.hierarchyFetchSeq) return null;
  if (!data || data.ok === false || !data.mainProject) {
    // Graceful fallback for standalone or legacy environments without /hierarchy
    await refreshDevices(targetId, { skipHierarchyRefresh: true });
    return null;
  }

  return applyHierarchy(data);
}

export function getHierarchyState() {
  return {
    mainProject: shellState.mainProject,
    activeScopeProject: getActiveScopeProject(),
    subScadas: [...shellState.subScadas],
    assignmentsByMainDeviceId: { ...shellState.assignmentsByMainDeviceId },
  };
}

export async function refreshDevices(projectId = null, { skipHierarchyRefresh = false } = {}) {
  const pid = String(projectId || getActiveScopeProject()?.id || '').trim();
  if (!pid) {
    shellState.devices = [];
    shellState.mappings = [];
    shellState.mainDevices = [];
    shellState.mainMappings = [];
    updateTopBarState();
    renderProjectTree();
    renderDetailsView();
    renderInspectorBody();
    return [];
  }

  const seq = ++shellState.deviceFetchSeq;
  const scope = `ai-proj:${pid}`;
  const [devCfgRes, commRes] = await Promise.all([
    fetchJsonSafe(`/api/device-config?project_id=${encodeURIComponent(pid)}`),
    fetchJsonSafe(`/api/communication/settings?scope=${encodeURIComponent(scope)}`),
  ]);

  if (seq !== shellState.deviceFetchSeq) {
    return shellState.devices;
  }

  const fetchedOk = devCfgRes !== null || commRes !== null;
  const commConfig = commRes?.config || commRes || {};
  const commDevices = Array.isArray(commConfig.devices) ? commConfig.devices : [];
  const mappings = Array.isArray(commConfig.mappings) ? commConfig.mappings : [];
  const cfgDevices = Array.isArray(devCfgRes?.devices) ? devCfgRes.devices : [];
  const merged = mergeDeviceLists(commDevices, cfgDevices, mappings);

  const rootId = String(getRootProject()?.id || '');
  if (pid === rootId) {
    if (commRes !== null) {
      shellState.mainMappings = mappings;
    }
    if (fetchedOk) {
      shellState.mainDevices = merged;
    }
    if (shellState.mainProject) {
      shellState.mainProject.devices = shellState.mainDevices;
      shellState.mainProject.mappings = shellState.mainMappings;
      shellState.mainProject.deviceCount = shellState.mainDevices.length;
      shellState.mainProject.tagCount = shellState.mainMappings.length;
    }
  } else {
    const sub = shellState.subScadas.find((s) => String(s.id) === pid);
    if (sub && fetchedOk) {
      sub.devices = merged;
      if (commRes !== null) {
        sub.mappings = mappings;
        sub.tagCount = mappings.length;
      }
      sub.deviceCount = merged.length;
    }
  }

  if (String(getActiveScopeProject()?.id || '') === pid) {
    if (commRes !== null) {
      shellState.mappings = mappings;
    }
    if (fetchedOk) {
      shellState.devices = merged;
    }
    if (shellState.selectedDeviceId && !shellState.devices.some((d) => String(d.id) === String(shellState.selectedDeviceId))) {
      shellState.selectedDeviceId = null;
    }
  }

  // Auto-expand small device lists (<= 8 devices)
  if (merged.length > 0 && merged.length <= 8) {
    const mode = getDeviceGroupMode(pid);
    for (const grp of groupDevicesForTree(merged, mode)) {
      shellState.expandedNodes.add(`grp:${pid}:${mode}:${grp.key}`);
    }
  }

  updateTopBarState();
  renderProjectTree();
  renderDetailsView();
  renderInspectorBody();
  updateEditorHeader();

  if (!skipHierarchyRefresh && shellState.subScadas.length > 0 && rootId) {
    void refreshHierarchy(rootId);
  }

  return merged;
}

export async function refreshFeaturePlan(projectId = null, { allowAutoUnlock = false } = {}) {
  const pid = String(projectId || getActiveScopeProject()?.id || '').trim();
  if (!pid) {
    shellState.featurePlan = null;
    updateTopBarState();
    renderProjectTree();
    return null;
  }

  const plan = await fetchJsonSafe(`/api/feature-builder/plan?projectId=${encodeURIComponent(pid)}`);
  const rootId = String(shellState.mainProject?.id || '');
  const isKnownScope = pid === rootId || shellState.subScadas.some((s) => String(s.id) === pid) || pid === String(shellState.activeProject?.id || '');
  if (!isKnownScope) {
    return null;
  }

  if (plan) {
    shellState.featurePlansByProject.set(pid, plan);
  }
  if (String(getActiveScopeProject()?.id || '') === pid) {
    shellState.featurePlan = plan || null;
  }

  if (allowAutoUnlock && plan) {
    const fs = plan.featureState || null;
    const hasSavedFeatures = Boolean(
      fs?.updatedAt ||
      fs?.savedAt ||
      (Array.isArray(plan.builds) && plan.builds.length > 0) ||
      fs?.config?.enforceFeatureTags === true ||
      plan.configured === true,
    );
    if (hasSavedFeatures) {
      shellState.featuresUnlockedByProject.set(pid, true);
      if (pid === rootId) {
        shellState.expandedNodes.add('features');
      } else {
        shellState.expandedNodes.add(`sub:${pid}`);
        shellState.expandedNodes.add(`sub:${pid}:features`);
      }
      const scopeObj = findScopeProjectById(pid);
      winccLogInfo('ok', `Loaded saved Feature Builder configuration for ${scopeObj?.name || pid}`);
    }
  }

  updateTopBarState();
  renderProjectTree();
  renderDetailsView();
  renderInspectorBody();
  return plan || null;
}

export function unlockFeatures(projectId = null) {
  const pid = String(projectId || getActiveScopeProject()?.id || '').trim();
  if (!pid) return false;
  const rootId = String(getRootProject()?.id || '');
  const isMain = !rootId || pid === rootId;
  const scopeObj = findScopeProjectById(pid);
  const wasUnlocked = shellState.featuresUnlockedByProject.get(pid) === true;
  shellState.featuresUnlockedByProject.set(pid, true);
  shellState.expandedNodes.add('root');
  if (isMain) {
    shellState.expandedNodes.add('features');
  } else {
    shellState.expandedNodes.add(`sub:${pid}`);
    shellState.expandedNodes.add(`sub:${pid}:features`);
  }
  if (!wasUnlocked) {
    winccLogInfo('ok', `Unlocked Features section for ${scopeObj?.name || pid}`);
    setStatusText(`Features unlocked · ${scopeObj?.name || pid}`, 'ok');
  }
  updateTopBarState();
  renderProjectTree();
  renderDetailsView();
  renderInspectorBody();
  void refreshFeaturePlan(pid, { allowAutoUnlock: false });
  return true;
}

export async function syncProject(project, { isExisting = true, devicesFromAi = null, subScadas = null } = {}) {
  if (!project || !project.id) {
    shellState.activeProject = null;
    shellState.mainProject = null;
    shellState.activeScopeProject = null;
    shellState.mainDevices = [];
    shellState.mainMappings = [];
    shellState.subScadas = [];
    shellState.assignmentsByMainDeviceId = {};
    shellState.devices = [];
    shellState.mappings = [];
    shellState.featurePlan = null;
    shellState.featurePlansByProject.clear();
    shellState.selectedDeviceId = null;
    shellState.selectedFeatureId = null;
    // Clear stale Design Studio zones when no project is open
    resetDesignZonesState();
    window.__mergeSingleDeviceFocus = null;
    updateTopBarState();
    renderProjectTree();
    renderDetailsView();
    renderInspectorBody();
    updateEditorHeader();
    return;
  }

  const pid = String(project.id);
  const prevRootId = String(shellState.mainProject?.id || shellState.activeProject?.id || '');
  const isChildOfCurrentRoot = Boolean(project.parentProjectId && String(project.parentProjectId) === prevRootId);
  const switchedRoot = !isChildOfCurrentRoot && prevRootId !== pid;

  if (!project.parentProjectId) {
    shellState.mainProject = { ...project };
  }
  shellState.activeScopeProject = { ...project };
  shellState.activeProject = { ...project };

  if (switchedRoot) {
    shellState.featurePlan = null;
    shellState.featurePlansByProject.clear();
    shellState.subScadas = [];
    shellState.assignmentsByMainDeviceId = {};
    shellState.mainDevices = [];
    shellState.mainMappings = [];
    // Prevent previous project's zones/alarm badges from leaking into the newly opened project tree
    resetDesignZonesState();
  }
  shellState.expandedNodes.add('root');
  shellState.expandedNodes.add('devices');

  // CRITICAL WORKFLOW GATING:
  // Fresh New Project from AI Prompt starts with Features LOCKED (hidden in Project Tree)
  // until engineer explicitly clicks "Continue to Feature Builder".
  if (isExisting === false) {
    shellState.featuresUnlockedByProject.set(pid, false);
    shellState.selectedFeatureId = null;
  }

  if (Array.isArray(subScadas) && subScadas.length > 0) {
    shellState.subScadas = subScadas.map(normalizeHierarchySubScada).filter(Boolean);
    for (const sub of shellState.subScadas) {
      if (isExisting === false) {
        shellState.featuresUnlockedByProject.set(String(sub.id), false);
      }
      shellState.expandedNodes.add(`sub:${sub.id}`);
    }
  }

  if (Array.isArray(devicesFromAi) && devicesFromAi.length > 0) {
    const normList = devicesFromAi.map((d, idx) => normalizeDeviceRecord(d, idx)).filter(Boolean);
    shellState.mainDevices = normList;
    shellState.devices = normList;
    if (normList.length <= 8) {
      const mode = getDeviceGroupMode(pid);
      for (const grp of groupDevicesForTree(normList, mode)) {
        shellState.expandedNodes.add(`grp:${pid}:${mode}:${grp.key}`);
      }
    }
  } else if (switchedRoot) {
    shellState.devices = [];
    shellState.mappings = [];
  }

  if (window.__mergeSelectDeviceId) {
    shellState.selectedDeviceId = String(window.__mergeSelectDeviceId);
  } else if (switchedRoot) {
    shellState.selectedDeviceId = null;
  }

  winccLogInfo('info', `${isExisting === false ? 'Created' : 'Opened'} project: ${project.name || pid}`);
  setStatusText(`Active Project: ${project.name || pid} · SQLite Connected`, 'ok');

  updateTopBarState();
  renderProjectTree();
  renderDetailsView();
  renderInspectorBody();
  updateEditorHeader();

  await refreshHierarchy(pid);
  if (isExisting !== false) {
    const rootId = String(shellState.mainProject?.id || pid);
    const planTargets = [rootId, ...shellState.subScadas.map((s) => String(s.id))];
    await Promise.all(planTargets.map((id) => refreshFeaturePlan(id, { allowAutoUnlock: true })));
  }
}

export function setActiveView(viewId, meta = {}) {
  shellState.activeView = String(viewId || 'welcome');
  shellState.activeModuleId = meta?.moduleId || null;
  shellState.activeP4Section = meta?.p4Section || null;

  if (shellState.activeView === 'mod-host') {
    if (shellState.activeModuleId === 'component-library') {
      shellState.selectedFeatureId = null;
    } else if (meta?.focusFeatureId) {
      shellState.selectedFeatureId = meta.focusFeatureId;
    } else if (shellState.activeModuleId === 'design-studio') {
      shellState.selectedFeatureId = 'design-studio';
    } else if (shellState.activeModuleId === 'redundancy') {
      shellState.selectedFeatureId = 'redundancy';
    } else if (shellState.activeModuleId === 'feature-builder' && !shellState.selectedFeatureId) {
      shellState.selectedFeatureId = 'overview-matrix';
    }
    if (shellState.activeModuleId === 'design-studio' && typeof meta?.activeZoneId === 'string' && meta.activeZoneId.trim()) {
      shellState.activeDesignZoneId = meta.activeZoneId.trim();
      shellState.designZonesSignature = buildDesignZonesSignature(
        shellState.designZones,
        shellState.activeDesignZoneId,
        shellState.designAlarmRollups,
      );
    }
    shellState.selectedDeviceId = null;
  } else if (shellState.activeView === 'collectors') {
    if (window.__mergeSingleDeviceFocus) {
      shellState.selectedDeviceId = String(window.__mergeSingleDeviceFocus);
    } else if (meta?.deviceId) {
      shellState.selectedDeviceId = String(meta.deviceId);
    } else {
      shellState.selectedDeviceId = null;
    }
    shellState.selectedFeatureId = null;
  } else {
    shellState.selectedFeatureId = null;
  }

  if (
    shellState.designFocus.active &&
    !(shellState.activeView === 'mod-host' && shellState.activeModuleId === 'design-studio')
  ) {
    exitDesignFocus();
  }

  updateTopBarState();
  renderProjectTree();
  renderDetailsView();
  renderInspectorBody();
  updateEditorHeader();
}

function closeAllMenus() {
  let closedAny = false;
  document.querySelectorAll('.tia-menu-item.open').forEach((m) => {
    closedAny = true;
    m.classList.remove('open');
    m.setAttribute('aria-expanded', 'false');
  });
  const focusWrap = document.getElementById('tiaFocusMenuWrap');
  const focusBtn = document.getElementById('tiaFocusMenuBtn');
  if (focusWrap && focusWrap.classList.contains('open')) {
    closedAny = true;
    focusWrap.classList.remove('open');
  }
  if (focusBtn) focusBtn.setAttribute('aria-expanded', 'false');
  return closedAny;
}

function handleAction(action) {
  closeAllMenus();
  const b = shellState.bridge;
  if (!b) return;

  if (action === 'new-project') {
    b.newProject?.();
  } else if (action === 'existing-project') {
    b.setView?.('existing-projects');
  } else if (action === 'catalog') {
    b.setView?.('catalog');
  } else if (action === 'protocol') {
    b.setView?.('comm-protocol');
  } else if (action === 'design-library') {
    b.openProjectModule?.('component-library', { initialFilter: 'all' });
  } else if (action === 'design-studio') {
    b.openProjectModule?.('design-studio');
  } else if (action === 'agent-settings') {
    b.openAgentSettings?.();
  } else if (action === 'unlock-tag-limit') {
    if (!isShellAdmin()) {
      b.showToast?.('Administrator privileges required for Unlock Tag Limit.');
      return;
    }
    const scopeProj = getActiveScopeProject();
    const rootId = String(getRootProject()?.id || '').trim();
    const pid = String(scopeProj?.id || rootId || '').trim();
    const isMain = !pid || !rootId || pid === rootId;
    if (pid) {
      shellState.unlockTagLimitRevealedByProject.set(pid, true);
      shellState.featuresUnlockedByProject.set(pid, true);
      shellState.expandedNodes.add('root');
      if (isMain) {
        shellState.expandedNodes.add('features');
      } else {
        shellState.expandedNodes.add(`sub:${pid}`);
        shellState.expandedNodes.add(`sub:${pid}:features`);
      }
    }
    shellState.selectedFeatureId = 'unlock-tag-limit';
    shellState.selectedDeviceId = null;
    shellState.activeTreeKey = isMain ? 'feat:unlock-tag-limit' : `subfeat:${pid}:unlock-tag-limit`;
    winccLogInfo('info', `Opened Unlock Tag Limit (+N Hybrid-PQC Quota Key Generator)${!isMain && scopeProj?.name ? ` · ${scopeProj.name}` : ''}`);
    b.openProjectModule?.('license-manager', { mode: 'unlock-tag-limit', focusFeatureId: 'unlock-tag-limit' });
    updateTopBarState();
    renderProjectTree();
  } else if (action === 'install-license') {
    if (!isShellAdmin()) {
      b.showToast?.('Administrator privileges required for Installment License Key Manager.');
      return;
    }
    shellState.selectedFeatureId = 'install-license';
    shellState.selectedDeviceId = null;
    winccLogInfo('info', 'Opened Admin Installment License Key Manager');
    b.openProjectModule?.('license-manager', { mode: 'install-license', focusFeatureId: 'install-license' });
  } else if (action === 'export-hardened-installer') {
    if (!isShellAdmin()) {
      b.showToast?.('Administrator privileges required for Hardened Windows Installer Export.');
      return;
    }
    const rootProj = getRootProject();
    if (!rootProj?.id) {
      b.showToast?.('Open or create a project first.');
      return;
    }
    if (String(getActiveScopeProject()?.id || '') !== String(rootProj.id)) {
      setActiveScopeProject(rootProj);
    }
    shellState.selectedFeatureId = 'hardened-installer';
    shellState.selectedDeviceId = null;
    winccLogInfo('info', `Opening Separate Hardened Windows Installer Export for ${rootProj.name || rootProj.id}`);
    b.openProjectModule?.('license-manager', {
      mode: 'hardened-installer',
      focusFeatureId: 'hardened-installer',
      projectId: rootProj.id,
    });
  } else if (action === 'run-project') {
    const st = shellState.standaloneStatus;
    const rootProj = getRootProject();
    const targetProject = rootProj?.id
      ? rootProj
      : (st?.running && st.projectId
          ? { id: st.projectId, name: st.projectName || st.projectId }
          : null);
    if (!targetProject) {
      b.showToast?.('Open or create a project first.');
      return;
    }
    winccLogInfo('info', `Opening Standalone Runner (.env & Launch) for ${targetProject.name || targetProject.id}`);
    b.runActiveProject?.(targetProject);
  } else if (action === 'download-project') {
    const rootProj = getRootProject();
    if (!rootProj?.id) {
      b.showToast?.('Open or create a project first.');
      return;
    }
    winccLogInfo('info', `Packaging Runnable ZIP for ${rootProj.name || rootProj.id}`);
    b.downloadActiveProject?.(rootProj);
  }
}

function startClock() {
  if (shellState.clockTimer) clearInterval(shellState.clockTimer);
  const tick = () => {
    const el = document.getElementById('tbClock');
    if (el) el.textContent = nowTimeStr();
  };
  tick();
  shellState.clockTimer = setInterval(tick, 1000);
}

function wireEvents() {
  // Project dropdown menu
  const projMenu = document.getElementById('tiaMenuProject');
  projMenu?.addEventListener('click', (e) => {
    if (e.target.closest('[data-tia-action]')) return;
    e.stopPropagation();
    const nextOpen = !projMenu.classList.contains('open');
    closeAllMenus();
    if (nextOpen) {
      projMenu.classList.add('open');
      projMenu.setAttribute('aria-expanded', 'true');
    }
  });
  projMenu?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      projMenu.click();
    }
  });

  document.addEventListener('click', (e) => {
    if (!e.target.closest?.('.tia-menubar') && !e.target.closest?.('#tiaFocusMenuWrap')) {
      closeAllMenus();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && closeAllMenus()) {
      e.stopPropagation();
    }
  });

  // Design Focus compact top-bar controls
  const focusMenuWrap = document.getElementById('tiaFocusMenuWrap');
  const focusMenuBtn = document.getElementById('tiaFocusMenuBtn');
  focusMenuBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    const nextOpen = !focusMenuWrap?.classList.contains('open');
    closeAllMenus();
    if (nextOpen && focusMenuWrap) {
      focusMenuWrap.classList.add('open');
      focusMenuBtn.setAttribute('aria-expanded', 'true');
    }
  });

  document.getElementById('tiaFocusModeSeg')?.addEventListener('click', (e) => {
    const btn = e.target.closest?.('[data-focus-mode]');
    if (!btn) return;
    const isPreview = btn.getAttribute('data-focus-mode') === 'preview';
    shellState.designFocus.callbacks?.onToggleClientPreview?.(isPreview);
  });

  document.getElementById('tiaFocusSaveBtn')?.addEventListener('click', () => {
    shellState.designFocus.callbacks?.onSave?.();
  });

  document.getElementById('tiaFocusFullscreenBtn')?.addEventListener('click', () => {
    void toggleDocumentFullscreen();
  });

  document.addEventListener('fullscreenchange', () => {
    syncFullscreenBtnState();
    notifySidebarLayoutChange('fullscreen');
  });

  // Top menu & toolbar action buttons
  document.querySelectorAll('[data-tia-action]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      if (el.disabled) return;
      handleAction(el.getAttribute('data-tia-action'));
    });
  });

  // Project search filter
  const searchInp = document.getElementById('tiaProjectSearch');
  searchInp?.addEventListener('input', () => {
    shellState.searchQuery = searchInp.value || '';
    if (shellState.sidebarCollapsed && shellState.searchQuery.trim()) {
      setSidebarCollapsed(false);
    }
    renderProjectTree();
  });
  searchInp?.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      searchInp.value = '';
      shellState.searchQuery = '';
      renderProjectTree();
    } else if (e.key === 'Enter') {
      const firstLeaf = document.querySelector('#tiaProjectTree .tia-tree-node:not([data-tree-key="root"]):not([data-tree-key="devices"]):not([data-tree-key="features"]):not(.locked)');
      if (firstLeaf) firstLeaf.click();
    }
  });

  // Far-left vertical rail
  document.getElementById('tiaRailTree')?.addEventListener('click', () => {
    if (shellState.designFocus.active && shellState.designFocus.sidebarTab !== 'tree') {
      setDesignSidebarTab('tree', { expand: true });
      return;
    }
    setSidebarCollapsed(!shellState.sidebarCollapsed);
  });
  document.getElementById('tiaRailDevices')?.addEventListener('click', () => {
    if (shellState.designFocus.active && shellState.designFocus.sidebarTab !== 'tree') {
      setDesignSidebarTab('tree', { expand: true });
    } else if (shellState.sidebarCollapsed) {
      setSidebarCollapsed(false);
    }
    shellState.expandedNodes.add('root');
    shellState.expandedNodes.add('devices');
    if (shellState.activeProject?.id) {
      openCommunicationAndTags();
    } else {
      shellState.bridge?.setView?.('existing-projects');
    }
  });
  document.getElementById('tiaRailFeatures')?.addEventListener('click', () => {
    const rootId = String(getRootProject()?.id || '').trim();
    const scopeId = String(getActiveScopeProject()?.id || rootId || '').trim();
    if (!scopeId || !isFeaturesUnlocked(scopeId)) return;
    if (shellState.designFocus.active && shellState.designFocus.sidebarTab !== 'tree') {
      setDesignSidebarTab('tree', { expand: true });
    } else if (shellState.sidebarCollapsed) {
      setSidebarCollapsed(false);
    }
    shellState.expandedNodes.add('root');
    if (!rootId || scopeId === rootId) {
      shellState.expandedNodes.add('features');
    } else {
      shellState.expandedNodes.add(`sub:${scopeId}`);
      shellState.expandedNodes.add(`sub:${scopeId}:features`);
    }
    selectFeature('overview-matrix', scopeId);
  });
  document.getElementById('tiaRailDesignTool')?.addEventListener('click', () => {
    if (!shellState.designFocus.active) return;
    if (shellState.designFocus.sidebarTab === 'design-tool' && !shellState.sidebarCollapsed) {
      setSidebarCollapsed(true);
      return;
    }
    setDesignSidebarTab('design-tool', { expand: true });
  });
  document.getElementById('tiaRailDesignerAi')?.addEventListener('click', () => {
    toggleDesignerAi();
  });
  document.getElementById('tiaDesignToolHideBtn')?.addEventListener('click', () => {
    setSidebarCollapsed(true);
  });

  // Tree header buttons
  document.getElementById('tiaTreeExpandAllBtn')?.addEventListener('click', () => {
    shellState.expandedNodes.add('root');
    shellState.expandedNodes.add('devices');
    shellState.expandedNodes.add('features');
    const rootProj = getRootProject();
    if (rootProj?.id) {
      const mainMode = getDeviceGroupMode(rootProj.id);
      for (const grp of groupDevicesForTree(getDevicesForScope(rootProj.id), mainMode)) {
        shellState.expandedNodes.add(`grp:${rootProj.id}:${mainMode}:${grp.key}`);
      }
    }
    for (const sub of shellState.subScadas || []) {
      const sid = String(sub.id);
      shellState.expandedNodes.add(`sub:${sid}`);
      shellState.expandedNodes.add(`sub:${sid}:devices`);
      shellState.expandedNodes.add(`sub:${sid}:features`);
      const subMode = getDeviceGroupMode(sid);
      for (const grp of groupDevicesForTree(sub.devices || [], subMode)) {
        shellState.expandedNodes.add(`grp:${sid}:${subMode}:${grp.key}`);
      }
    }
    shellState.designZonesCollapsed = false;
    renderProjectTree();
  });
  document.getElementById('tiaTreeCollapseAllBtn')?.addEventListener('click', () => {
    shellState.expandedNodes.clear();
    shellState.expandedNodes.add('root');
    shellState.designZonesCollapsed = true;
    renderProjectTree();
  });
  document.getElementById('tiaTreeRefreshBtn')?.addEventListener('click', () => {
    const rootProj = getRootProject();
    if (rootProj?.id) {
      winccLogInfo('info', 'Refreshing project devices, Sub-SCADAs, and features from SQLite...');
      void refreshHierarchy(rootProj.id);
      const scopes = [rootProj.id, ...(shellState.subScadas || []).map((s) => s.id)];
      for (const sid of scopes) {
        if (isFeaturesUnlocked(sid)) {
          void refreshFeaturePlan(sid, { allowAutoUnlock: false });
        }
      }
    } else {
      renderProjectTree();
    }
  });
  document.getElementById('tiaTreeHideBtn')?.addEventListener('click', () => {
    setSidebarCollapsed(true);
  });

  // Details view collapse toggle
  document.getElementById('tiaDetailsHeader')?.addEventListener('click', () => {
    setDetailsCollapsed(!shellState.detailsCollapsed);
  });

  // Bottom Inspector toggle & tabs
  document.getElementById('tiaToggleInspBtn')?.addEventListener('click', () => {
    setInspectorCollapsed(!shellState.inspectorCollapsed);
  });
  document.getElementById('tiaInspHeader')?.addEventListener('click', () => {
    setInspectorCollapsed(!shellState.inspectorCollapsed);
  });
  document.getElementById('tiaInspCollapseBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    setInspectorCollapsed(!shellState.inspectorCollapsed);
  });
  document.querySelectorAll('#tiaInspTabs [data-insp-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      shellState.inspectorTab = btn.getAttribute('data-insp-tab') || 'properties';
      if (shellState.inspectorCollapsed) setInspectorCollapsed(false);
      renderInspectorBody();
    });
  });

  // Listen for custom device-update / feature-update events from views
  window.addEventListener('merge:devices-updated', () => {
    const scopeId = getActiveScopeProject()?.id;
    const rootId = getRootProject()?.id;
    if (scopeId) {
      void refreshDevices(scopeId, { skipHierarchyRefresh: true });
    }
    if (shellState.subScadas.length > 0 && rootId) {
      void refreshHierarchy(rootId);
    }
  });
  window.addEventListener('merge:features-saved', () => {
    const scopeId = getActiveScopeProject()?.id;
    if (scopeId) {
      void refreshFeaturePlan(scopeId, { allowAutoUnlock: false });
    }
  });
}

function updateDesignerAiRailIndicator() {
  const dot = document.getElementById('tiaRailDesignerAiDot');
  const btn = document.getElementById('tiaRailDesignerAi');
  const running = Number(shellState.designerAiActivity?.runningCount) || 0;
  const ready = Number(shellState.designerAiActivity?.readyCount) || 0;
  if (dot) {
    dot.classList.toggle('is-running', running > 0);
    dot.classList.toggle('is-ready', running === 0 && ready > 0);
  }
  if (btn) {
    if (running > 0) {
      btn.title = `Designer AI — ${running} background task(s) running (click to switch / toggle)`;
    } else if (ready > 0) {
      btn.title = `Designer AI — ${ready} preview(s) ready to inspect (click to switch / toggle)`;
    } else {
      btn.title = 'Designer AI — Non-Blocking Multi-Chat Agentic Workspace (click to toggle)';
    }
  }
}

function setDesignerAiActivity(activity = {}) {
  shellState.designerAiActivity = {
    runningCount: Math.max(0, Number(activity?.runningCount) || 0),
    readyCount: Math.max(0, Number(activity?.readyCount) || 0),
  };
  updateDesignerAiRailIndicator();
}

function openDesignerAi() {
  if (typeof shellState.bridge?.canOpenDesignerAi === 'function' && !shellState.bridge.canOpenDesignerAi()) {
    return;
  }
  if (!shellState.activeProject?.id) {
    shellState.bridge?.setView?.('existing-projects');
    return;
  }
  if (shellState.activeView !== 'designer-ai') {
    shellState.designerAiPrevView = {
      view: shellState.activeView,
      moduleId: shellState.activeModuleId,
      featureId: shellState.selectedFeatureId,
      deviceId: shellState.selectedDeviceId,
      p4Section: shellState.activeP4Section,
      sidebarCollapsed: shellState.sidebarCollapsed,
      designFocusActive: shellState.designFocus.active,
      designSidebarTab: shellState.designFocus.sidebarTab,
    };
  }
  setSidebarCollapsed(true);
  shellState.bridge?.setView?.('designer-ai');
}

function closeDesignerAi() {
  if (shellState.activeView !== 'designer-ai') return;
  const prev = shellState.designerAiPrevView;
  shellState.designerAiPrevView = null;
  if (prev && prev.view && prev.view !== 'designer-ai') {
    if (prev.view === 'mod-host' && prev.moduleId && typeof shellState.bridge?.openProjectModule === 'function') {
      const modOpts = {
        focusFeatureId: prev.featureId || null,
        activeZoneId: shellState.activeDesignZoneId || 'main',
      };
      if (prev.moduleId === 'license-manager' && prev.featureId) {
        modOpts.mode = prev.featureId;
      }
      shellState.bridge.openProjectModule(prev.moduleId, modOpts);
      if (prev.moduleId !== 'design-studio' && prev.sidebarCollapsed === false) {
        setSidebarCollapsed(false);
      }
      return;
    }
    if (prev.view === 'collectors') {
      if (prev.deviceId) {
        selectDevice(prev.deviceId);
      } else {
        openCommunicationAndTags();
      }
      if (prev.sidebarCollapsed === false) {
        setSidebarCollapsed(false);
      }
      return;
    }
    shellState.bridge?.setView?.(prev.view);
    if (prev.sidebarCollapsed === false) {
      setSidebarCollapsed(false);
    }
    return;
  }
  if (isFeaturesUnlocked() && typeof shellState.bridge?.openProjectModule === 'function') {
    shellState.bridge.openProjectModule('design-studio');
  } else {
    shellState.bridge?.setView?.('collectors');
  }
}

function toggleDesignerAi() {
  if (shellState.activeView === 'designer-ai') {
    closeDesignerAi();
  } else {
    openDesignerAi();
  }
}

export function initWinccShell(bridge = {}) {
  shellState.bridge = bridge;
  if (!shellState.initialized) {
    shellState.initialized = true;
    injectStaticIcons();
    injectDesignZoneStyles();
    wireEvents();
    initSidebarSplitter();
    startClock();
    setInspectorCollapsed(true);
    winccLogInfo('ok', 'MERGE AI SCADA SYSTEM BUILDER initialized (SQLite + Live I/O)');
  }

  if (window.__mergeActiveAiProject?.id) {
    void syncProject(window.__mergeActiveAiProject, { isExisting: true });
  } else {
    updateTopBarState();
    renderProjectTree();
    renderDetailsView();
    renderInspectorBody();
    updateEditorHeader();
  }

  const api = {
    syncProject,
    applyHierarchy,
    refreshHierarchy,
    setActiveScopeProject,
    getHierarchyState,
    openSubScadaAssign,
    refreshDevices,
    refreshFeaturePlan,
    unlockFeatures,
    isFeaturesUnlocked,
    setActiveView,
    setDesignZones,
    selectDesignZone,
    setStatusText,
    setStandaloneRunStatus,
    winccLogInfo,
    selectDevice,
    selectFeature,
    openCommunicationAndTags,
    renderProjectTree,
    renderDetailsView,
    setSidebarCollapsed,
    setInspectorCollapsed,
    enterDesignFocus,
    exitDesignFocus,
    setDesignSidebarTab,
    updateDesignFocusState,
    getDesignToolHostEl,
    onSidebarLayoutChange,
    openDesignerAi,
    closeDesignerAi,
    toggleDesignerAi,
    setDesignerAiActivity,
    getState: () => ({
      activeProject: shellState.activeProject,
      mainProject: shellState.mainProject,
      activeScopeProject: getActiveScopeProject(),
      subScadas: [...shellState.subScadas],
      assignmentsByMainDeviceId: { ...shellState.assignmentsByMainDeviceId },
      devices: [...shellState.devices],
      mappingsCount: shellState.mappings.length,
      selectedDeviceId: shellState.selectedDeviceId,
      selectedFeatureId: shellState.selectedFeatureId,
      featuresUnlocked: isFeaturesUnlocked(),
      featurePlan: shellState.featurePlan,
      activeView: shellState.activeView,
      standaloneStatus: shellState.standaloneStatus,
      designZones: [...shellState.designZones],
      activeDesignZoneId: shellState.activeDesignZoneId,
      designAlarmRollups: { ...shellState.designAlarmRollups },
    }),
  };

  window.__winccShell = api;
  return api;
}
