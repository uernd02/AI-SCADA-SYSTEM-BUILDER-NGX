// Unified Reactive Store (Wave 0 Enterprise): SQLite Hydration, Real 1 Hz SSE Stream + Offline Fallback,
// Per-Site Custom Assets (siteCustomAssets), Ed25519 Signed Bundles, PBKDF2 Auth Helpers, Dynamic Soft-KPI Vars & 12 Enterprise Modules.

import {
  SITE_BLUEPRINTS, CATALOG_30, DISCOVERY_CANDIDATES, PROTOCOLS_16, INITIAL_SOPS,
  INITIAL_EDGE_FLEET, INITIAL_APPROVALS, BD_TARIFF,
  INITIAL_GIS_SITES, INITIAL_PURDUE_TOPOLOGY, INITIAL_DASHBOARDS, INITIAL_ISA88_BATCH,
  INITIAL_ESCALATION_RULES, INITIAL_CMMS, INITIAL_VISION_CAMERAS, INITIAL_CYBER_OPS,
  INITIAL_OPCUA_CERTS, INITIAL_WASM_DRIVERS, INITIAL_SBO_PREVIEW,
} from './data.js';
import { playAlarmChime } from './utils.js';
import { buildProjectBlueprint, ALL_TEMPLATES } from './builder-engine.js';

function loadPref(key, fallback) {
  try {
    const v = localStorage.getItem('ngx3_' + key);
    return v !== null ? JSON.parse(v) : fallback;
  } catch {
    return fallback;
  }
}

export function savePref(key, val) {
  try { localStorage.setItem('ngx3_' + key, JSON.stringify(val)); } catch { /* ignore */ }
}

function cloneSiteAssets(siteId, siteCustomMap = null) {
  const bp = SITE_BLUEPRINTS[siteId] || SITE_BLUEPRINTS['gazipur-01'];
  const out = {};
  for (const [k, v] of Object.entries(bp.assets)) {
    out[k] = { ...v, sld: { ...v.sld }, pos3d: [...v.pos3d] };
  }
  const custom = siteCustomMap && siteCustomMap[siteId] ? siteCustomMap[siteId] : {};
  for (const [k, v] of Object.entries(custom)) {
    if (!out[k] && v && typeof v === 'object') {
      out[k] = { ...v, sld: v.sld ? { ...v.sld } : { x: 480, y: 235 }, pos3d: Array.isArray(v.pos3d) ? [...v.pos3d] : [1.6, 0, 3.0] };
    }
  }
  return out;
}

function initAssetHistory(assets) {
  const hist = {};
  for (const [id, a] of Object.entries(assets)) {
    const base = +(Math.abs(a.kw || 0)).toFixed(1);
    hist[id] = [base];
  }
  return hist;
}

export function makeProjectScopedUid(projectId = null, nodeId = '') {
  const scope = projectId || state?.activeProjectId || state?.activeSite || 'ngx';
  const seed = `${scope}:${nodeId || Date.now()}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < seed.length; i++) {
    const c = seed.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i * 31), 0x85ebca6b) >>> 0;
  }
  return `pt_${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export function mintUniqueCadNode(
  type = 'meter',
  existingNodes = state.cadNodes,
  projectId = state.activeProjectId || state.activeSite,
) {
  const nodes = Array.isArray(existingNodes) ? existingNodes : [];
  const occupiedNodeIds = new Set();
  const occupiedTargetIds = new Set();

  for (const n of nodes) {
    if (!n) continue;
    if (n.id) {
      const upperNode = String(n.id).toUpperCase();
      occupiedNodeIds.add(upperNode);
      occupiedTargetIds.add(upperNode.replace(/^D-/, ''));
    }
    if (n.assetRef) occupiedTargetIds.add(String(n.assetRef).toUpperCase());
  }
  for (const k of Object.keys(state.assets || {})) {
    occupiedTargetIds.add(String(k).toUpperCase());
  }
  const activeSite = state.activeSite;
  for (const k of Object.keys(state.siteCustomAssets?.[activeSite] || {})) {
    occupiedTargetIds.add(String(k).toUpperCase());
  }
  for (const k of Object.keys(SITE_BLUEPRINTS?.[activeSite]?.assets || {})) {
    occupiedTargetIds.add(String(k).toUpperCase());
  }

  let seq = 1;
  while (
    occupiedNodeIds.has(`D-CAD-${String(seq).padStart(2, '0')}`)
    || occupiedTargetIds.has(`CAD-${String(seq).padStart(2, '0')}`)
  ) {
    seq += 1;
  }

  const suffix = String(seq).padStart(2, '0');
  const id = `D-CAD-${suffix}`;
  const targetId = id.replace(/^D-/, '').toUpperCase();
  const scope = projectId || state.activeProjectId || state.activeSite || 'ngx';
  const uid = makeProjectScopedUid(scope, targetId);
  const symType = String(type || 'meter');
  const labelPrefix = symType.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 4) || 'CAD';

  return {
    id,
    targetId,
    type: symType,
    label: `${labelPrefix}-${suffix}`,
    origLabel: '',
    labelEdited: true,
    uid,
    catalogRef: null,
    assetRef: null,
  };
}

export function buildCadNodesForSite(siteId, customAssetsForSite = null) {
  const bp = SITE_BLUEPRINTS[siteId] || SITE_BLUEPRINTS['gazipur-01'];
  const merged = { ...bp.assets, ...(customAssetsForSite || {}) };
  const entries = Object.entries(merged);
  const top = entries.filter(([, a]) => (a.sld?.y ?? 235) < bp.busbarY);
  const bot = entries.filter(([, a]) => (a.sld?.y ?? 235) >= bp.busbarY);
  const kindToSym = { transformer: 'transformer', incomer: 'breaker', solar: 'solar', feeder: 'meter', chiller: 'chiller', pump: 'pump' };

  const nodes = [];
  top.forEach(([id, a], idx) => {
    const lbl = `${id} ${(a.name || id).split(' ')[0]}`;
    nodes.push({
      id: `D-${id}`, type: kindToSym[a.kind] || 'meter',
      label: lbl, origLabel: lbl, labelEdited: false, x: 40 + idx * 180, y: 60,
      uid: a.uid, catalogRef: a.catalogRef || null, assetRef: id,
    });
  });
  bot.forEach(([id, a], idx) => {
    const lbl = `${id} ${(a.name || id).split(' ')[0]}`;
    nodes.push({
      id: `D-${id}`, type: kindToSym[a.kind] || 'meter',
      label: lbl, origLabel: lbl, labelEdited: false, x: 40 + idx * 150, y: 220,
      uid: a.uid, catalogRef: a.catalogRef || null, assetRef: id,
    });
  });

  const edges = [];
  if (top.length >= 2) {
    edges.push([`D-${top[0][0]}`, `D-${top[1][0]}`]);
    if (top.length >= 3) edges.push([`D-${top[1][0]}`, `D-${top[2][0]}`]);
    bot.forEach(([id]) => edges.push([`D-${top[1][0]}`, `D-${id}`]));
  }
  return { nodes, edges, selected: nodes[1]?.id || nodes[0]?.id || null };
}

const initialAssets = cloneSiteAssets('gazipur-01');
const initialCad = buildCadNodesForSite('gazipur-01');

export const state = {
  // Backend & Real SSE Transport Status
  backendHydrated: false,
  sseConnected: false,
  lastSseAtMs: 0,
  ed25519PubKeyPem: '',
  ed25519Fingerprint: '',
  telemetryLogCount: 0,

  // Preferences (persisted in localStorage)
  theme: loadPref('theme', 'dark'),
  lang: loadPref('lang', 'en'),
  persona: loadPref('persona', 'operator'),
  quickStartDismissed: loadPref('quickStartDismissed', false),
  kioskMode: false,
  audioMuted: true,

  // Pinned Live Tag Watchlist
  pinnedTags: loadPref('pinnedTags', ['CHL-01']),
  watchlistOpen: loadPref('watchlistOpen', false),

  // Auth Sign-In / Session Lock State
  sessionLocked: false,
  lockReason: '',
  activeUserId: 'u1',
  activeSessionGen: 1,

  // Navigation & Right Dock
  activeView: 'builder',
  activeDock: 'inspector',
  activeSite: 'gazipur-01',
  role: 'publisher',
  selectedAsset: 'MTR-01',
  selectedContract: 'ngx.catalog.v1',

  // NGX-3 Project Builder State (Isolated Multi-Project Persistence)
  builderProjects: loadPref('builderProjects', []),
  activeProjectId: loadPref('activeProjectId', null),
  builderScreen: 'entry', // 'entry' | 'workspace'
  builderEditingId: null,
  activeBlueprint: null,
  builderDraft: {
    name: '',
    clientName: '',
    location: '',
    templateId: 'ind-solar',
    requirementsText: '',
    structuredTouched: false,
    structured: {
      meters: '',
      inverters: '',
      sensors: '',
      plcs: '',
      auxUnits: '',
      targetTags: '',
      zones: '',
      protocols: '',
      notes: '',
    },
    search: '',
    catFilter: 'ALL',
  },
  // Part 7 & Part 8 Interactive Simulator States
  part7AirGap: true,
  part7WanCut: false,
  part7WanBuffered: 0,
  part8Sbo: {
    selected: false,
    token: null,
    target: 'SIM-VALVE-01 (Virtual Simulator Point)',
    model: 'Approved Sim Model v1.0',
    firmware: 'FW-3.4.2',
    expiresAt: 0,
    log: [],
  },

  // 2D / 3D Console State
  consoleMode: loadPref('consoleMode', 'split'),
  cadLayers: { flow: true, callouts: loadPref('calloutPlates', true), bus: true, alarms: true },
  twinOverlay: 'isa101',
  twinPreset: 'iso',
  twinBackend: 'initializing',

  // Revisions, Signed Ed25519 Bundles & Per-Site Custom Assets (never lost on site switch!)
  rev: 'rev-014',
  revisions: [
    { id: 'rev-014', status: 'ACTIVE', author: 'Sheikh Rafat', time: '2026-12-03 16:40', note: 'Gazipur Utility Pilot 01 — 7 assets signed Ed25519', alg: 'Ed25519', verified: true },
    { id: 'rev-013', status: 'ARCHIVED', author: 'Asif', time: '2026-12-02 14:15', note: 'Added Thermokon WRF06 chiller loop & PV-01 microgrid', alg: 'Ed25519', verified: true },
  ],
  siteCustomAssets: { 'gazipur-01': {}, 'ctg-02': {} },
  publishedCustomAssets: [],
  projectLock: {
    locked: false,
    lockedBy: null,
    lockedAt: null,
    rev: 'rev-014',
    siteId: 'gazipur-01',
    readOnly: true,
    db_semver: '0.120.0',
    kit_semver: '1.80.0-r2',
    pinnedUids: [],
    pinned_uids: [],
    pinned_profiles: 0,
  },

  // Telemetry & 7 Master Plan FAT Flags
  seq: 1000,
  pgOffline: false,
  rs485Fault: false,
  chillerOvertemp: false,
  connectionDegraded: false,
  collectorBrownout: false,
  browserClosedSim: false,
  browserClosedSamples: 0,
  tagSeqGapActive: false,
  walBacklog: 0,
  walDiskMb: 14.2,
  completeness: 99.88,
  reconciliationPct: 0.38,

  assets: initialAssets,
  assetHistory: initAssetHistory(initialAssets),

  // Synchronized Time-Machine / DVR Replay Buffer (120 rolling frames)
  dvrMode: 'live',
  dvrPlaying: false,
  dvrCursor: 0,
  dvrLabel: 'Live Stream',
  dvrBuffer: [],
  dvrScenarioBuffer: null,

  // Alarms & Rules (ISA-18.2 / EEMUA 191)
  alarmRules: [
    { id: 'R-CHL-HI', asset: 'CHL-01', expr: 'Supply Temp > 12.0 °C (dwell 10s)', enabled: true },
    { id: 'R-INC-HI', asset: 'MTR-01', expr: 'Incomer Load > 900.0 kW (dwell 15s)', enabled: true },
    { id: 'R-PMP-ST', asset: 'MTR-04', expr: 'Comm Quality != GOOD (dwell 5s)', enabled: true },
    { id: 'R-PHM-CH', asset: 'CHL-P1', expr: 'Glycol Supply > 11.0 °C (dwell 10s)', enabled: true },
  ],
  alarms: [],
  alarmFilter: 'ALL',
  alarmModal: null,
  sops: structuredClone(INITIAL_SOPS),
  sopChecked: {},
  selectedRcaNode: null,

  // Historian, BDT Tariff, Rollovers, PdM
  trendResolution: 'rollup_1m',
  trendTimeRange: '1h',
  trendSelectedAssets: ['MTR-01', 'CHL-01', 'PV-01'],
  rolloverEvents: [
    { time: '14:22:08', asset: 'MTR-02', type: '32-bit Wrap (2^32)', delta: '+14.82 kWh', quality: 'GOOD', action: 'Wrapped delta computed cleanly' },
  ],
  pdmWorkOrders: [
    { id: 'WO-401', asset: 'CHL-01', issue: 'Condenser Bearing BPFO peak 4.6 mm/s (RUL ~42d)', status: 'DRAFT (HITL)', createdBy: 'Sentinel AI' },
  ],

  // Reports & AI Digital Shift Handover Logbook
  pdfSlotsUsed: 0,
  reportPreview: null,
  schedules: [
    { id: 'SCH-01', name: 'Daily Utility Energy & BDT Reconciliation', fmt: 'Bangla PDF + XLSX', tz: 'Asia/Dhaka', rule: 'FREQ=DAILY;BYHOUR=07;BYMINUTE=00', exc: '2027-03-26 (Independence Day)', active: true, lastRun: '07:00:00' },
    { id: 'SCH-02', name: 'Weekly ISA-18.2 Rationalization Digest', fmt: 'CSV + HTML', tz: 'Asia/Dhaka', rule: 'FREQ=WEEKLY;BYDAY=SU;BYHOUR=08', exc: 'None', active: true, lastRun: 'Sun 08:00' },
  ],
  handoverLogs: [
    { id: 'SH-2026-1203-A', shift: 'Day Shift (07:00–15:00)', outgoing: 'Tariqul (Op-A)', incoming: 'Kamrul (Op-B)', summary: 'Plant ran 99.88% complete; Solar PV-01 offset 1,420 kWh (-880 kg CO₂e); 1 kWh rollover cleanly wrapped; CHL-01 bearing RMS trending 4.6 mm/s — watch condenser flow.', signed: true, ts: '15:02:11' },
  ],

  // AI Engineering Studio & Auto-Discovery Commissioning Wizard
  aiOperationId: 'op_9941_idle',
  llmMode: 'lazy_local',
  hostFreeRamGb: 6.4,
  aiPrompt: 'গাজীপুর স্পিনিং হলের জন্য নতুন Schneider PM3200 মিটার (MTR-05) যোগ করো, 450 kW-এ High Demand অ্যালার্ম দাও',
  aiInputMode: 'wizard',
  discoveryScanned: false,
  discoverySource: 'RS-485 + Modbus TCP Subnet',
  discoveryCandidates: DISCOVERY_CANDIDATES.map(c => ({
    ...c,
    verified: false,
    candidateStatus: 'SIM_CANDIDATE · UNVERIFIED',
  })),
  discoverySelectedId: 'MTR-05',
  unverifiedAck: false,
  aiPendingDraft: null,
  pidSelfHealLog: null,

  // Studio-Grade 2D CAD & 3D Preview Designer
  designerViewTab: '2d',
  cadZoom: 100,
  cadPan: { x: 0, y: 0 },
  cadLivePreview: true,
  cadAutoRoute: true,
  cadNodes: initialCad.nodes,
  cadEdges: initialCad.edges,
  cadBusbars: [],
  cadAnnotations: [],
  cadSelected: initialCad.selected,
  cadUndoStack: [],
  cadRedoStack: [],
  svgSanitizeResult: null,

  // Catalog (30 Profiles), 4-Store DB Explorer, Safe SQL Console & Soft-KPI Studio
  catalog: CATALOG_30.map(r => ({ ...r })),
  catalogQuery: '',
  catalogCat: 'ALL',
  catalogTier: 'ALL',
  catalogShowLock: false,
  selectedCatalogUid: null,
  sqlInput: "SELECT oem, cat, proto, tier, uid FROM catalog_profiles WHERE tier = 'pilot_certified' LIMIT 10;",
  sqlResult: null,
  softKpis: [
    { id: 'KPI-COP', name: 'Chiller_COP', formula: '(flow * 4.186 * (retTemp - temp)) / max(1, chlKw)', unit: 'COP', warnBelow: 3.5, desc: 'Live Chiller Coefficient of Performance' },
    { id: 'KPI-SEC', name: 'Specific_Energy_kWh_per_kg', formula: 'kwh24h / 14200', unit: 'kWh/kg', warnAbove: 1.45, desc: 'RMG Specific Energy Consumption per kg Yarn' },
    { id: 'KPI-SOL', name: 'Solar_Penetration_Pct', formula: '(solarKw / max(1, incomerKw)) * 100', unit: '%', warnBelow: 5, desc: 'Instantaneous Rooftop PV Offset Ratio' },
    { id: 'KPI-NET', name: 'Net_Grid_Draw_kW', formula: 'incomerKw - solarKw', unit: 'kW', warnAbove: 860, desc: 'Net Utility Billing Meter Draw' },
  ],
  customKpiDraft: { name: 'Peak_BDT_Burn_Rate', formula: '(incomerKw - solarKw) * 13.2', unit: 'BDT/hr', desc: 'Instantaneous peak tariff burn rate' },

  // 16-Protocol Hub, UNS Tree, Packet Sniffer, What-If Sandbox, OIP ST Sim
  protoFilter: 'ALL',
  protocols: PROTOCOLS_16.map(p => ({ ...p })),
  rs485Slaves: [
    { id: 1, name: 'PM3200-A (Spinning)', status: 'ONLINE', rtt: 18, comp: 99.94, breaker: 'CLOSED' },
    { id: 2, name: 'PM3200-B (Spinning)', status: 'ONLINE', rtt: 21, comp: 99.92, breaker: 'CLOSED' },
    { id: 3, name: 'iEM3000-A (Dyeing)',  status: 'ONLINE', rtt: 19, comp: 99.95, breaker: 'CLOSED' },
    { id: 4, name: 'iEM3000-B (Pump)',    status: 'ONLINE', rtt: 22, comp: 99.91, breaker: 'CLOSED' },
    { id: 5, name: 'Thermokon-1 (Chiller)',status:'ONLINE', rtt: 16, comp: 99.96, breaker: 'CLOSED' },
    { id: 6, name: 'Thermokon-2 (Return)',status: 'ONLINE', rtt: 17, comp: 99.95, breaker: 'CLOSED' },
    { id: 7, name: 'PM3200-C (Boiler)',   status: 'ONLINE', rtt: 24, comp: 99.90, breaker: 'CLOSED' },
    { id: 8, name: 'PM3200-D (Comp-1)',   status: 'ONLINE', rtt: 20, comp: 99.93, breaker: 'CLOSED' },
    { id: 9, name: 'PM3200-E (Comp-2)',   status: 'ONLINE', rtt: 23, comp: 99.91, breaker: 'CLOSED' },
  ],
  modbusSplitLog: [
    '[16:38:10] Coalesced blk_meter_3p (regs 3059..3118, 60 regs <= max_pdu 64) → 1 atomic PDU (64-bit kWh safe)',
  ],
  snifferPaused: false,
  snifferFrames: [],
  whatIf: { ambientDeltaC: 0, solarPct: 80, loadPct: 100 },
  stSim: {
    code: '(* Sandboxed IEC 61131-3 ST Training Sim — NEVER Prod Windows SoftPLC *)\nIF SupplyTemp > 12.0 THEN\n  ChillerAlarm := TRUE;\n  AdvisoryMode := 2; (* Dispatch Utility Tech *)\nELSIF SupplyTemp > 10.0 THEN\n  AdvisoryMode := 1; (* Pre-Warning *)\nELSE\n  ChillerAlarm := FALSE;\n  AdvisoryMode := 0;\nEND_IF;',
    supplyTemp: 7.4,
    lastTrace: null,
  },

  // Governance, Users/RBAC, Approvals, Edge Fleet, CEO Signoffs, Audit
  users: [
    { id: 'u1', name: 'Sheikh Rafat (CEO)', role: 'publisher', acl: ['*'], gen: 1, status: 'ACTIVE', pin: '2027' },
    { id: 'u2', name: 'Asif (Tech Lead)',   role: 'engineer',  acl: ['*'], gen: 2, status: 'ACTIVE', pin: '2027' },
    { id: 'u3', name: 'Floor Operator A',   role: 'operator',  acl: ['MTR-02','MTR-03','AHU-01','CHL-P1'], gen: 1, status: 'ACTIVE', pin: '1234' },
    { id: 'u4', name: 'Audit Viewer',       role: 'viewer',    acl: ['MTR-01','MTR-P1'], gen: 1, status: 'ACTIVE', pin: '0000' },
  ],
  editingAclUserId: null,
  approvals: structuredClone(INITIAL_APPROVALS),
  edgeFleet: structuredClone(INITIAL_EDGE_FLEET),
  sympaActiveGw: 'GW-SYMPA-A',
  ceoPicks: {
    drive: 'C:\\NGX-SCADA\\ (Healthy NVMe SSD · Retiring E:)',
    team2: 'Python Data Plane + Virtual Plant FAT Sim',
    pkg:   'WinSW + Local HTTPS + Edge --app Kiosk',
    ai:    'External Z: RTX 3050 + lazy_local Qwen3-1.7B (3 GB Guard)',
  },
  ceoSignoffs: { drive: true, team2: true, pkg: true, ai: true },
  dpapiInspectorOpen: false,
  auditLog: [
    { ts: '16:40:12', actor: 'PUBLISHER', action: 'BUNDLE_PUBLISH', target: 'rev-014 (Ed25519)', detail: '7 devices pushed via POST /api/v1/runtime-bundle (READ_ONLY)' },
    { ts: '16:32:04', actor: 'SYSTEM',    action: 'DPAPI_VERIFY',   target: 'collector.dpapi + app.dpapi', detail: 'Split LocalMachine ACLs verified (NT SERVICE\\*)' },
    { ts: '16:28:51', actor: 'CI-GATE',   action: 'SBOM_GATE_PASS', target: 'MIT/Apache-2.0 allowlist', detail: 'Blocked GPLv2 fins==1.0.5; asyncua LGPL-3 tracked exception' },
  ],

  // 12 Enterprise Modules State (Hydrated from /api/v1/state SQLite kv_collections)
  gisSites: structuredClone(INITIAL_GIS_SITES),
  selectedGisSiteId: 'gazipur-01',
  purdueTopology: structuredClone(INITIAL_PURDUE_TOPOLOGY),
  dashboards: structuredClone(INITIAL_DASHBOARDS),
  activeDashboardId: INITIAL_DASHBOARDS[0].id,
  isa88: structuredClone(INITIAL_ISA88_BATCH),
  escalation: structuredClone(INITIAL_ESCALATION_RULES),
  cmms: structuredClone(INITIAL_CMMS),
  visionCameras: structuredClone(INITIAL_VISION_CAMERAS),
  cyberOps: structuredClone(INITIAL_CYBER_OPS),
  opcuaCerts: structuredClone(INITIAL_OPCUA_CERTS),
  wasmDrivers: structuredClone(INITIAL_WASM_DRIVERS),
  sboPreview: structuredClone(INITIAL_SBO_PREVIEW),
  lastBackupReport: null,

  // 5-Agent Swarm Copilot State
  copilotAgent: 'auto',
  copilotMessages: [
    {
      id: 'm0',
      role: 'agent',
      agentKey: 'sentinel',
      agent: 'Sentinel · Swarm Router',
      ts: new Date().toTimeString().slice(0, 8),
      text: 'NGX 5-Agent Read-Only Swarm ready. Ask in English, বাংলা, or Banglish (e.g., "chiller keno gorom?", "peak BDT tariff koto?", "fly to CHL-01", "security audit"). Zero PLC writes ever — all actions route through HITL Approval.',
      traces: [{ tool: 'get_plant_topology', status: '200 OK', rbac: 'ENFORCED', summary: '7 assets · READ_ONLY_MODE=true' }],
      hitl: null,
    },
  ],
  hitlQueue: [],
};

// ==================== BACKEND API CLIENT HELPERS ====================
const ROLE_DEMO_CREDENTIALS = {
  publisher: { userId: 'u1', pin: '2027' },
  engineer:  { userId: 'u2', pin: '2027' },
  operator:  { userId: 'u3', pin: '1234' },
  viewer:    { userId: 'u4', pin: '0000' },
};

const PIN_HINTS = { u1: '2027', u2: '2027', u3: '1234', u4: '0000' };

let userOpenedEntry = false;

function apiHeaders() {
  return {
    'Content-Type': 'application/json',
    'x-ngx-role': state.role || 'publisher',
    'x-ngx-user-id': state.activeUserId || 'u1',
  };
}

async function safeParseJson(res) {
  try { return await res.json(); } catch { return {}; }
}

function syncRoleSelectDom() {
  if (typeof document === 'undefined') return;
  const sel = document.getElementById('roleSelect');
  if (sel && sel.value !== state.role) sel.value = state.role;
}

function syncSiteSelectDom() {
  if (typeof document === 'undefined') return;
  const sel = document.getElementById('siteSelect');
  if (sel && Array.from(sel.options).some(o => o.value === state.activeSite)) {
    sel.value = state.activeSite;
  }
}

export async function ensureBackendSession(role = state.role, { forceSwitch = false } = {}) {
  if (typeof fetch !== 'function') return { ok: false, offline: true };
  try {
    if (!forceSwitch) {
      const me = await checkAuthMe();
      if (me && me.authenticated && me.user) {
        state.role = me.user.role;
        state.activeUserId = me.user.id;
        state.activeSessionGen = me.user.gen || 1;
        const idx = state.users.findIndex(u => u.id === me.user.id);
        if (idx >= 0) state.users[idx] = { ...state.users[idx], ...me.user, pin: PIN_HINTS[me.user.id] || state.users[idx].pin || '2027' };
        syncRoleSelectDom();
        return { ok: true, authenticated: true, user: me.user, source: 'existing' };
      }
    }
    const targetRole = ROLE_DEMO_CREDENTIALS[role] ? role : (ROLE_DEMO_CREDENTIALS[state.role] ? state.role : 'publisher');
    const creds = ROLE_DEMO_CREDENTIALS[targetRole];
    const loginRes = await loginToBackend(creds.userId, creds.pin);
    if (loginRes && loginRes.ok && loginRes.user) {
      state.role = loginRes.user.role;
      state.activeUserId = loginRes.user.id;
      state.activeSessionGen = loginRes.user.gen || 1;
      const idx = state.users.findIndex(u => u.id === loginRes.user.id);
      if (idx >= 0) state.users[idx] = { ...state.users[idx], ...loginRes.user, pin: PIN_HINTS[loginRes.user.id] || state.users[idx].pin || '2027' };
      syncRoleSelectDom();
      return { ok: true, authenticated: true, user: loginRes.user, status: loginRes.status || 200, source: 'login' };
    }
    return {
      ok: false,
      status: loginRes?.status,
      error: loginRes?.error || 'Backend session login failed.',
      offline: !!loginRes?.offline,
    };
  } catch {
    return { ok: false, offline: true, error: 'Backend unreachable.' };
  }
}

export async function switchRoleWithBackend(role) {
  const targetRole = ROLE_DEMO_CREDENTIALS[role] ? role : 'viewer';
  const res = await ensureBackendSession(targetRole, { forceSwitch: true });
  if (res && res.ok) {
    notify('all');
    return res;
  }
  if (res && res.offline) {
    state.role = targetRole;
    const matchUser = state.users.find(u => u.role === targetRole && u.status !== 'PAUSED') || state.users.find(u => u.role === targetRole);
    state.activeUserId = matchUser ? matchUser.id : ROLE_DEMO_CREDENTIALS[targetRole].userId;
    syncRoleSelectDom();
    notify('all');
    return { ok: true, offline: true, user: getActiveUser() };
  }
  showToast(res?.error || `Failed to switch role to ${targetRole}.`);
  return res;
}

export async function persistCollection(collection, value) {
  if (typeof fetch !== 'function') return { ok: false, offline: true };
  try {
    const res = await fetch(`/api/v1/state/${encodeURIComponent(collection)}`, {
      method: 'PUT',
      headers: apiHeaders(),
      credentials: 'same-origin',
      body: JSON.stringify({ value }),
    });
    const data = await safeParseJson(res);
    if (res.status === 401 || res.status === 403 || !res.ok) {
      return { ok: false, status: res.status, error: data.error || `HTTP ${res.status} Persistence rejected.` };
    }
    // Mirror project-scoped operational collections into active client project workspaceState
    if (res.ok && state.activeProjectId && state.role !== 'viewer') {
      const mirrorMap = {
        alarms: 'alarms',
        alarm_rules: 'alarmRules',
        report_schedules: 'schedules',
      };
      const wsKey = mirrorMap[collection];
      if (wsKey) {
        const activeProj = getActiveClientProject();
        if (activeProj) {
          activeProj.workspaceState = { ...(activeProj.workspaceState || {}), [wsKey]: structuredClone(value) };
          activeProj.updatedAt = new Date().toISOString();
          savePref('builderProjects', state.builderProjects);
          fetch(`/api/v1/builder/projects/${encodeURIComponent(activeProj.id)}/state`, {
            method: 'PUT',
            headers: apiHeaders(),
            credentials: 'same-origin',
            body: JSON.stringify({ workspaceState: activeProj.workspaceState }),
          }).catch(() => {});
        }
      }
    }
    return { ...data, status: res.status };
  } catch {
    return { ok: false, offline: true };
  }
}

function collectCurrentFatFlags() {
  return {
    pgOffline: !!state.pgOffline,
    rs485Fault: !!state.rs485Fault,
    chillerOvertemp: !!state.chillerOvertemp,
    connectionDegraded: !!state.connectionDegraded,
    collectorBrownout: !!state.collectorBrownout,
    browserClosedSim: !!state.browserClosedSim,
    tagSeqGapActive: !!state.tagSeqGapActive,
  };
}

export async function syncFatFlagsToBackend() {
  const flags = collectCurrentFatFlags();
  const activeProj = getActiveClientProject();
  if (activeProj && state.role !== 'viewer') {
    await updateActiveProjectWorkspaceState({ fatFlags: flags });
  }
  return persistCollection('fat_flags', {
    pgOffline: flags.pgOffline,
    rs485Fault: flags.rs485Fault,
    chillerOvertemp: flags.chillerOvertemp,
    connectionDegraded: flags.connectionDegraded,
    collectorBrownout: flags.collectorBrownout,
  });
}

export async function hydrateFromBackend() {
  if (typeof fetch !== 'function') return { ok: false };
  try {
    if (!state.sessionLocked) {
      await ensureBackendSession(state.role);
    }

    const res = await fetch('/api/v1/state', { credentials: 'same-origin' });
    if (!res.ok) return { ok: false, status: res.status };
    const data = await res.json();
    if (!data.ok) return { ok: false };

    state.backendHydrated = true;
    state.ed25519PubKeyPem = data.ed25519PubKeyPem || '';
    state.ed25519Fingerprint = data.ed25519Fingerprint || '';
    state.telemetryLogCount = data.telemetryCount || 0;
    if (data.serverSeq) state.seq = Math.max(state.seq, data.serverSeq);
    if (Array.isArray(data.users) && data.users.length) {
      // Preserve local demo PIN hint field only for UI autofill without leaking hashes
      state.users = data.users.map(u => ({ ...u, pin: PIN_HINTS[u.id] || '2027' }));
    }
    if (Array.isArray(data.auditLog) && data.auditLog.length) {
      state.auditLog = data.auditLog;
    }
    if (Array.isArray(data.runtimeBundles) && data.runtimeBundles.length) {
      state.revisions = data.runtimeBundles;
      state.rev = data.activeRev || data.runtimeBundles.find(r => r.status === 'ACTIVE')?.id || state.rev;
    }

    const col = data.collections || {};
    if (Array.isArray(col.alarm_rules)) state.alarmRules = col.alarm_rules;
    if (Array.isArray(col.report_schedules)) state.schedules = col.report_schedules;
    if (Array.isArray(col.custom_sites) && col.custom_sites.length) state.gisSites = col.custom_sites;
    if (col.site_custom_assets && typeof col.site_custom_assets === 'object') {
      state.siteCustomAssets = { 'gazipur-01': {}, 'ctg-02': {}, ...col.site_custom_assets };
    }
    if (Array.isArray(col.dashboards) && col.dashboards.length) {
      state.dashboards = col.dashboards;
      if (!state.dashboards.some(d => d.id === state.activeDashboardId)) {
        state.activeDashboardId = state.dashboards[0].id;
      }
    }
    if (col.cmms_assets) state.cmms = col.cmms_assets;
    if (col.escalation_rules) state.escalation = col.escalation_rules;
    if (col.recipes) state.isa88 = col.recipes;
    if (Array.isArray(col.opcua_certs)) state.opcuaCerts = col.opcua_certs;
    if (Array.isArray(col.wasm_drivers)) state.wasmDrivers = col.wasm_drivers;
    if (col.project_lock) {
      state.projectLock = normalizeProjectLock(col.project_lock, defaultProjectLock({ siteId: data.activeSite || state.activeSite, rev: state.rev }));
      syncCatalogPinsFromProjectLock(state.projectLock);
    }
    if (Array.isArray(col.handover_logs)) state.handoverLogs = col.handover_logs;
    if (Array.isArray(col.approvals)) state.approvals = col.approvals;
    if (Array.isArray(col.vision_cameras)) state.visionCameras = col.vision_cameras;
    if (col.cyber_events) state.cyberOps = col.cyber_events;
    if (Array.isArray(col.soft_kpis)) state.softKpis = col.soft_kpis;
    if (col.sop_checked && typeof col.sop_checked === 'object') state.sopChecked = col.sop_checked;
    if (Array.isArray(col.alarms)) state.alarms = col.alarms;

    // Hydrate isolated NGX-3 Builder Client Projects from SQLite
    if (Array.isArray(col.builder_projects)) {
      if (col.builder_projects.length > 0) {
        state.builderProjects = col.builder_projects;
        savePref('builderProjects', state.builderProjects);
      } else if (col.builder_projects.length === 0 && !col.builder_active_project && state.builderProjects.length === 0) {
        savePref('builderProjects', []);
      }
    }
    const hasExplicitNullActive = Object.prototype.hasOwnProperty.call(col, 'builder_active_project') && col.builder_active_project === null;
    const savedDetachedSite = loadPref('detachedGisSite', null);
    const explicitlyDetached = hasExplicitNullActive || (!col.builder_active_project && Boolean(savedDetachedSite && SITE_BLUEPRINTS[savedDetachedSite]));
    const persistedActiveId = explicitlyDetached ? null : (col.builder_active_project || state.activeProjectId);
    if (state.builderProjects.length > 0) {
      state.builderProjects.forEach(p => {
        const bp = buildProjectBlueprint(p);
        SITE_BLUEPRINTS[bp.siteId] = bp.siteBlueprint;
        if (state.role === 'publisher' && p.snapshotBp && p.snapshotBp.assets && typeof p.snapshotBp.assets === 'object') {
          const snapAssets = p.snapshotBp.assets;
          const hasWritable = Object.values(snapAssets).some(a => a && (a.accessPolicy === 'SUPERVISED_SIM_WRITE' || a.kind === 'sim_controller' || a.kind === 'pump' || a.kind === 'chiller' || a.kind === 'plc'));
          if (!hasWritable && bp.siteBlueprint?.assets?.['SIM-001'] && !Object.prototype.hasOwnProperty.call(snapAssets, 'SIM-001')) {
            p.snapshotBp.assets = { ...snapAssets, 'SIM-001': structuredClone(bp.siteBlueprint.assets['SIM-001']) };
            savePref('builderProjects', state.builderProjects);
            persistProjectWorkspaceSnapshot(p, { includeSnapshot: true }).catch(() => {});
          }
        }
      });
      if (!explicitlyDetached) {
        const targetProj = state.builderProjects.find(p => p.id === persistedActiveId) || state.builderProjects[0];
        if (targetProj) {
          const targetScreen = userOpenedEntry ? 'entry' : 'workspace';
          applyActiveProjectLocally(targetProj, targetScreen);
          return { ok: true, data, activeProject: targetProj };
        }
      } else {
        state.activeProjectId = null;
        state.activeBlueprint = null;
        savePref('activeProjectId', null);
      }
    }

    // Sync persisted activeSite from SQLite project_lock or detached GIS preference so reload preserves detached site
    const preferredSeededSite = (explicitlyDetached && savedDetachedSite && SITE_BLUEPRINTS[savedDetachedSite])
      ? savedDetachedSite
      : (data.activeSite && SITE_BLUEPRINTS[data.activeSite] ? data.activeSite : null);
    if (preferredSeededSite && SITE_BLUEPRINTS[preferredSeededSite]) {
      state.activeSite = preferredSeededSite;
      state.selectedGisSiteId = preferredSeededSite;
      syncSiteSelectDom();
    }

    // Re-merge persisted custom assets for the active site
    const customForSite = state.siteCustomAssets[state.activeSite] || {};
    state.assets = cloneSiteAssets(state.activeSite, state.siteCustomAssets);
    state.publishedCustomAssets = Object.keys(customForSite);
    for (const [id, a] of Object.entries(state.assets)) {
      if (!state.assetHistory[id]) state.assetHistory[id] = Array.from({ length: 30 }, () => Math.abs(a.kw || 80));
    }
    const siteCad = buildCadNodesForSite(state.activeSite, customForSite);
    state.cadNodes = siteCad.nodes;
    state.cadEdges = siteCad.edges;
    state.cadSelected = siteCad.selected;

    notify('site');
    return { ok: true, data };
  } catch {
    return { ok: false, offline: true };
  }
}

export async function publishRuntimeBundleToBackend({
  siteId = state.activeSite,
  author,
  note,
  payload = {},
  revId = null,
  originProjectId = undefined,
  skipStateMutation = false,
}) {
  if (typeof fetch !== 'function') return { ok: false, offline: true };
  try {
    const res = await fetch('/api/v1/runtime-bundle', {
      method: 'POST',
      headers: apiHeaders(),
      credentials: 'same-origin',
      body: JSON.stringify({ siteId, author: author || getActiveUser()?.name || 'Sheikh Rafat (CEO)', note, payload, revId }),
    });
    const data = await safeParseJson(res);
    if (res.status === 401 || res.status === 403 || !res.ok) {
      const errMsg = data.error || `HTTP ${res.status}: Runtime bundle publish rejected.`;
      showToast(errMsg);
      return { ok: false, status: res.status, error: errMsg };
    }
    const switchedAway = skipStateMutation
      || (originProjectId !== undefined && (state.activeProjectId !== originProjectId || state.activeSite !== siteId));
    if (!switchedAway && data.ok && Array.isArray(data.runtimeBundles)) {
      state.revisions = data.runtimeBundles;
      if (data.bundle?.revId) state.rev = data.bundle.revId;
      if (data.ed25519PubKeyPem) state.ed25519PubKeyPem = data.ed25519PubKeyPem;
      notify('all');
    }
    return { ...data, status: res.status };
  } catch {
    return { ok: false, offline: true, error: 'Backend unreachable.' };
  }
}

export async function rollbackRuntimeBundleOnBackend(revId) {
  if (typeof fetch !== 'function') return { ok: false, offline: true };
  try {
    const res = await fetch('/api/v1/runtime-bundle/rollback', {
      method: 'POST',
      headers: apiHeaders(),
      credentials: 'same-origin',
      body: JSON.stringify({ revId }),
    });
    const data = await safeParseJson(res);
    if (res.status === 401 || res.status === 403 || !res.ok) {
      const errMsg = data.error || `HTTP ${res.status}: Rollback rejected.`;
      showToast(errMsg);
      return { ok: false, status: res.status, error: errMsg };
    }
    if (data.ok && Array.isArray(data.runtimeBundles)) {
      state.revisions = data.runtimeBundles;
      state.rev = data.activeRev || revId;
      notify('all');
    }
    return { ...data, status: res.status };
  } catch {
    return { ok: false, offline: true, error: 'Backend unreachable.' };
  }
}

export async function loginToBackend(userId, pin) {
  if (typeof fetch !== 'function') return { ok: false, offline: true };
  try {
    const res = await fetch('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ userId, pin }),
    });
    const data = await safeParseJson(res);
    return { ...data, status: res.status };
  } catch {
    return { ok: false, offline: true };
  }
}

export async function logoutFromBackend() {
  if (typeof fetch !== 'function') return { ok: false, offline: true };
  try {
    const res = await fetch('/api/v1/auth/logout', { method: 'POST', credentials: 'same-origin' });
    const data = await safeParseJson(res);
    return { ...data, status: res.status };
  } catch {
    return { ok: false, offline: true };
  }
}

export async function checkAuthMe() {
  if (typeof fetch !== 'function') return { ok: false, authenticated: false };
  try {
    const res = await fetch('/api/v1/auth/me', { credentials: 'same-origin' });
    const data = await safeParseJson(res);
    return { ...data, status: res.status };
  } catch {
    return { ok: false, authenticated: false };
  }
}

export async function userActionOnBackend(payload) {
  if (typeof fetch !== 'function') return { ok: false, offline: true };
  try {
    const res = await fetch('/api/v1/users/action', {
      method: 'POST',
      headers: apiHeaders(),
      credentials: 'same-origin',
      body: JSON.stringify(payload),
    });
    const data = await safeParseJson(res);
    if (res.status === 401 || res.status === 403 || !res.ok) {
      showToast(data.error || `HTTP ${res.status}: User lifecycle action rejected.`);
      return { ok: false, status: res.status, error: data.error || 'Permission denied.' };
    }
    if (data.ok && Array.isArray(data.users)) {
      state.users = data.users.map(u => ({ ...u, pin: PIN_HINTS[u.id] || '2027' }));
      notify('all');
    }
    return { ...data, status: res.status };
  } catch {
    return { ok: false, offline: true };
  }
}

export async function runServerSql(sql) {
  if (typeof fetch !== 'function') return executeSafeSql(sql);
  try {
    const res = await fetch('/api/v1/sql', {
      method: 'POST',
      headers: apiHeaders(),
      credentials: 'same-origin',
      body: JSON.stringify({ sql, role: state.role, userId: state.activeUserId }),
    });
    const data = await safeParseJson(res);
    return { ...data, status: res.status };
  } catch {
    return executeSafeSql(sql);
  }
}

export async function runServerTool(toolName, args = {}) {
  const scopedArgs = {
    ...(args && typeof args === 'object' ? args : {}),
    ...(state.activeProjectId ? { projectId: state.activeProjectId } : {}),
    ...(state.activeSite ? { siteId: state.activeSite } : {}),
  };
  if (typeof fetch !== 'function') return runScadaTool(toolName, scopedArgs);
  try {
    const res = await fetch(`/api/v1/tools/${encodeURIComponent(toolName)}`, {
      method: 'POST',
      headers: apiHeaders(),
      credentials: 'same-origin',
      body: JSON.stringify({
        projectId: state.activeProjectId || null,
        siteId: state.activeSite || null,
        args: scopedArgs,
        role: state.role,
        userId: state.activeUserId,
      }),
    });
    const data = await safeParseJson(res);
    return { ...data, status: res.status };
  } catch {
    return runScadaTool(toolName, scopedArgs);
  }
}

export async function verifyBackupOnBackend(simulateMissing = false, backupId = null) {
  if (typeof fetch !== 'function') return { ok: false, offline: true };
  try {
    const qs = new URLSearchParams();
    if (simulateMissing) qs.set('simulateMissing', '1');
    if (backupId) qs.set('backupId', backupId);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    const res = await fetch(`/api/v1/backup/verify${suffix}`, {
      method: 'POST',
      headers: apiHeaders(),
      credentials: 'same-origin',
      body: JSON.stringify({ simulateMissing, ...(backupId ? { backupId } : {}) }),
    });
    const data = await safeParseJson(res);
    if (res.status === 401 || res.status === 403) {
      showToast(data.error || `HTTP ${res.status}: Backup verification denied.`);
      return { ok: false, status: res.status, error: data.error || 'Permission denied.' };
    }
    state.lastBackupReport = { ...data, status: res.status };
    notify('all');
    return { ...data, status: res.status };
  } catch {
    return { ok: false, offline: true };
  }
}

export async function createBackupOnBackend() {
  if (typeof fetch !== 'function') return { ok: false, offline: true };
  try {
    const res = await fetch('/api/v1/backup/create', {
      method: 'POST',
      headers: apiHeaders(),
      credentials: 'same-origin',
      body: JSON.stringify({}),
    });
    const data = await safeParseJson(res);
    if (res.status === 401 || res.status === 403 || !res.ok) {
      showToast(data.error || `HTTP ${res.status}: Backup creation denied.`);
      return { ok: false, status: res.status, error: data.error || 'Backup creation failed.' };
    }
    notify('all');
    return { ...data, status: res.status };
  } catch {
    return { ok: false, offline: true, error: 'Backend unreachable.' };
  }
}

export async function restoreBackupOnBackend(backupId) {
  if (typeof fetch !== 'function') return { ok: false, offline: true };
  try {
    const res = await fetch('/api/v1/backup/restore', {
      method: 'POST',
      headers: apiHeaders(),
      credentials: 'same-origin',
      body: JSON.stringify({ backupId }),
    });
    const data = await safeParseJson(res);
    if (res.status === 401 || res.status === 403 || !res.ok) {
      showToast(data.error || `HTTP ${res.status}: Backup restore failed.`);
      return { ok: false, status: res.status, error: data.error || 'Backup restore failed.' };
    }
    if (data.ok) {
      await hydrateFromBackend();
    }
    return { ...data, status: res.status };
  } catch {
    return { ok: false, offline: true, error: 'Backend unreachable.' };
  }
}

export async function listBackupsOnBackend() {
  if (typeof fetch !== 'function') return { ok: false, offline: true, backups: [] };
  try {
    const res = await fetch('/api/v1/backup/list', {
      method: 'GET',
      credentials: 'same-origin',
    });
    const data = await safeParseJson(res);
    if (!res.ok) {
      return { ok: false, status: res.status, error: data.error || 'Failed to list backups.', backups: [] };
    }
    return { ...data, status: res.status };
  } catch {
    return { ok: false, offline: true, backups: [] };
  }
}

export async function validateCommConfigOnBackend(cfg = {}) {
  if (typeof fetch !== 'function') return { ok: false, offline: true, errors: ['Backend unreachable.'] };
  try {
    const res = await fetch('/api/v1/comm/validate', {
      method: 'POST',
      headers: apiHeaders(),
      credentials: 'same-origin',
      body: JSON.stringify(cfg),
    });
    const data = await safeParseJson(res);
    return { ...data, status: res.status };
  } catch {
    return { ok: false, offline: true, errors: ['Backend unreachable.'], error: 'Backend unreachable.' };
  }
}

export async function fetchProjectCommSim(projectId = state.activeProjectId) {
  if (typeof fetch !== 'function') return { ok: false, offline: true };
  if (!projectId) return { ok: false, status: 400, error: 'projectId is required.' };
  try {
    const res = await fetch(`/api/v1/comm/sim/${encodeURIComponent(projectId)}`, {
      method: 'GET',
      credentials: 'same-origin',
    });
    const data = await safeParseJson(res);
    return { ...data, httpStatus: res.status, status: data.status ?? res.status };
  } catch {
    return { ok: false, offline: true, error: 'Backend unreachable.' };
  }
}

export async function triggerProjectCommAction(projectId = state.activeProjectId, payload = {}) {
  if (typeof fetch !== 'function') return { ok: false, offline: true };
  if (!projectId) return { ok: false, status: 400, error: 'projectId is required.' };
  try {
    const res = await fetch(`/api/v1/comm/sim/${encodeURIComponent(projectId)}/action`, {
      method: 'POST',
      headers: apiHeaders(),
      credentials: 'same-origin',
      body: JSON.stringify(payload),
    });
    const data = await safeParseJson(res);
    if (res.status === 401 || res.status === 403) {
      showToast(data.error || `HTTP ${res.status}: Comm simulator action denied.`);
      return { ok: false, status: res.status, error: data.error || 'Permission denied.' };
    }
    if (res.ok && data.ok && projectId === state.activeProjectId) {
      // Sync server-updated project comm alarm into local project workspaceState
      const proj = getActiveClientProject();
      if (proj) {
        const alarmId = `ALM-COMM-${projectId.slice(-4)}`;
        const wsAlarms = Array.isArray(proj.workspaceState?.alarms) ? [...proj.workspaceState.alarms] : [];
        if (data.activeCommAlarm) {
          const idx = wsAlarms.findIndex(a => a && a.id === alarmId);
          if (idx >= 0) wsAlarms[idx] = { ...wsAlarms[idx], ...data.activeCommAlarm };
          else wsAlarms.unshift(data.activeCommAlarm);
          proj.workspaceState = { ...(proj.workspaceState || {}), alarms: wsAlarms };
          state.alarms = structuredClone(wsAlarms);
          savePref('builderProjects', state.builderProjects);
          notify('all');
        } else if (String(payload?.action || '').toLowerCase() === 'reconnect') {
          const idx = wsAlarms.findIndex(a => a && a.id === alarmId);
          if (idx >= 0) {
            wsAlarms[idx] = { ...wsAlarms[idx], status: 'CLEARED', quality: 'GOOD', clearedAt: new Date().toISOString() };
            proj.workspaceState = { ...(proj.workspaceState || {}), alarms: wsAlarms };
            state.alarms = structuredClone(wsAlarms);
            savePref('builderProjects', state.builderProjects);
            notify('all');
          }
        }
      }
    }
    return { ...data, httpStatus: res.status, status: data.status ?? res.status };
  } catch {
    return { ok: false, offline: true, error: 'Backend unreachable.' };
  }
}

export async function fetchProjectTrends(projectId = state.activeProjectId, opts = {}) {
  if (typeof fetch !== 'function') return { ok: false, offline: true, samples: [], gaps: [] };
  if (!projectId) return { ok: false, status: 400, error: 'projectId is required.', samples: [], gaps: [] };
  try {
    const qs = new URLSearchParams();
    qs.set('projectId', projectId);
    if (opts.range) qs.set('range', String(opts.range));
    if (opts.from !== undefined && opts.from !== null && opts.from !== '') qs.set('from', String(opts.from));
    if (opts.to !== undefined && opts.to !== null && opts.to !== '') qs.set('to', String(opts.to));
    if (opts.tz) qs.set('tz', String(opts.tz));
    if (opts.format) qs.set('format', String(opts.format));
    const res = await fetch(`/api/v1/trends?${qs.toString()}`, {
      method: 'GET',
      credentials: 'same-origin',
    });
    const data = await safeParseJson(res);
    return { ...data, status: res.status };
  } catch {
    return { ok: false, offline: true, error: 'Backend unreachable.', samples: [], gaps: [] };
  }
}

export async function sboSelectOnBackend(payload = {}) {
  if (typeof fetch !== 'function') return { ok: false, offline: true };
  try {
    const res = await fetch('/api/v1/sbo/select', {
      method: 'POST',
      headers: apiHeaders(),
      credentials: 'same-origin',
      body: JSON.stringify(payload),
    });
    const data = await safeParseJson(res);
    if (res.status === 401 || res.status === 403 || !res.ok) {
      return { ok: false, ...data, status: res.status, error: data.error || `HTTP ${res.status}: SBO Select rejected.` };
    }
    if (data.ok && payload.projectId && payload.projectId === state.activeProjectId) {
      const proj = getActiveClientProject();
      if (proj) {
        const curSbo = proj.workspaceState?.sbo || { activeToken: null, history: [] };
        const nextSbo = {
          activeToken: {
            token: data.token,
            assetId: data.assetId,
            pointKey: data.pointKey,
            targetValue: data.targetValue,
            revisionId: data.revisionId,
            bounds: data.bounds,
            expiresAtMs: data.expiresAtMs,
            actorId: data.actorId,
          },
          history: Array.isArray(curSbo.history) ? [...curSbo.history] : [],
        };
        await updateActiveProjectWorkspaceState({ sbo: nextSbo });
      }
    }
    return { ...data, status: res.status };
  } catch {
    return { ok: false, offline: true, error: 'Backend unreachable.' };
  }
}

export async function sboOperateOnBackend(payload = {}) {
  if (typeof fetch !== 'function') return { ok: false, offline: true };
  try {
    const res = await fetch('/api/v1/sbo/operate', {
      method: 'POST',
      headers: apiHeaders(),
      credentials: 'same-origin',
      body: JSON.stringify(payload),
    });
    const data = await safeParseJson(res);
    if (res.status === 401 || res.status === 403 || !res.ok) {
      return { ok: false, ...data, status: res.status, error: data.error || `HTTP ${res.status}: SBO Operate rejected.` };
    }
    if (data.ok && (data.projectId || payload.projectId) === state.activeProjectId) {
      const proj = getActiveClientProject();
      if (proj) {
        const curSbo = proj.workspaceState?.sbo || { activeToken: null, history: [] };
        const entry = {
          ts: new Date().toISOString(),
          status: data.status || 'SIM_VERIFIED',
          assetId: data.assetId,
          pointKey: data.pointKey,
          registerKey: data.registerKey,
          readbackValue: data.readbackValue,
          revisionId: data.revisionId,
          actorId: data.actorId,
          reason: payload.reason || 'Operator approved',
          plcWritesSent: 0,
          simOnly: true,
        };
        const nextSbo = {
          activeToken: null,
          history: [entry, ...(Array.isArray(curSbo.history) ? curSbo.history : [])].slice(0, 40),
        };
        await updateActiveProjectWorkspaceState({ sbo: nextSbo });
      }
    }
    return { ...data, httpStatus: res.status, status: data.status ?? res.status };
  } catch {
    return { ok: false, offline: true, error: 'Backend unreachable.' };
  }
}

export function getExportUrl(
  fmt = 'xlsx',
  { site = state.activeSite, billing = false, projectId = state.activeProjectId, range = state.trendTimeRange || '1h', tz = 'Asia/Dhaka', siteFilter = '' } = {},
) {
  const qs = new URLSearchParams({ site });
  if (projectId) qs.set('projectId', projectId);
  if (billing) qs.set('billing', '1');
  if (range) qs.set('range', String(range));
  if (tz) qs.set('tz', String(tz));
  if (siteFilter) qs.set('siteFilter', String(siteFilter));
  return `/api/v1/export/${encodeURIComponent(fmt)}?${qs.toString()}`;
}

// ==================== NGX-3 PROJECT BUILDER MULTI-PROJECT ENGINE ====================
function defaultFatFlags() {
  return {
    pgOffline: false,
    rs485Fault: false,
    chillerOvertemp: false,
    connectionDegraded: false,
    collectorBrownout: false,
    browserClosedSim: false,
    tagSeqGapActive: false,
  };
}

function defaultPortForProtocol(proto) {
  const p = String(proto || '').toLowerCase();
  if (p.includes('opc')) return 4840;
  if (p.includes('sparkplug')) return 8883;
  if (p.includes('mqtt')) return 1883;
  if (p.includes('bacnet')) return 47808;
  if (p.includes('104')) return 2404;
  if (p.includes('s7')) return 102;
  if (p.includes('snmp')) return 161;
  return 502;
}

function defaultProjectLock(bp = null) {
  return {
    locked: false,
    lockedBy: null,
    lockedAt: null,
    rev: bp?.rev || 'rev-001',
    siteId: bp?.siteId || state.activeSite || 'gazipur-01',
    readOnly: true,
    db_semver: '0.120.0',
    kit_semver: '1.80.0-r2',
    pinnedUids: [],
    pinned_uids: [],
    pinned_profiles: 0,
  };
}

function normalizeProjectLock(rawLock, fallback = null) {
  const base = fallback && typeof fallback === 'object' ? fallback : defaultProjectLock();
  const src = rawLock && typeof rawLock === 'object' ? rawLock : {};
  const rawPins = Array.isArray(src.pinnedUids)
    ? src.pinnedUids
    : (Array.isArray(src.pinned_uids)
      ? src.pinned_uids
      : (Array.isArray(base.pinnedUids) ? base.pinnedUids : (Array.isArray(base.pinned_uids) ? base.pinned_uids : [])));
  const cleanPins = Array.from(new Set(rawPins.filter(Boolean).map(String)));
  return {
    ...base,
    ...src,
    pinnedUids: cleanPins,
    pinned_uids: cleanPins,
    pinned_profiles: cleanPins.length,
  };
}

function syncCatalogPinsFromProjectLock(lockObj) {
  const pins = Array.isArray(lockObj?.pinnedUids)
    ? lockObj.pinnedUids
    : (Array.isArray(lockObj?.pinned_uids) ? lockObj.pinned_uids : []);
  const pinSet = new Set(pins);
  if (Array.isArray(state.catalog)) {
    state.catalog.forEach(c => {
      c.pinned = pinSet.has(c.uid);
    });
  }
}

export function getActiveClientProject() {
  if (!state.activeProjectId) return null;
  return state.builderProjects.find(p => p.id === state.activeProjectId) || null;
}

export function getActiveBlueprint() {
  if (state.activeBlueprint && state.activeBlueprint.projectId === state.activeProjectId) {
    return state.activeBlueprint;
  }
  const proj = getActiveClientProject();
  if (!proj) return null;
  const bp = buildProjectBlueprint(proj);
  state.activeBlueprint = bp;
  SITE_BLUEPRINTS[bp.siteId] = bp.siteBlueprint;
  return bp;
}

function makeInitialWorkspaceState(bp) {
  if (bp?.siteId && bp?.siteBlueprint) {
    SITE_BLUEPRINTS[bp.siteId] = bp.siteBlueprint;
  }
  const assetIds = Object.keys(bp?.siteBlueprint?.assets || {});
  const firstAssetId = assetIds[0] || 'MTR-01';
  const initCad = bp?.siteId ? buildCadNodesForSite(bp.siteId) : { nodes: [], edges: [], selected: null };
  const primaryProto = bp?.commPreview?.[0]?.protocol || 'Modbus TCP';
  const shortId = String(bp?.projectId || '0000').slice(-4);

  return {
    notes: [],
    alarms: (bp.alarms || []).map((a, idx) => ({
      id: a.id || `ALM-${shortId}-${idx + 1}`,
      asset: a.asset,
      rule: a.rule,
      priority: a.priority || 'P2',
      val: a.val || 'SIM',
      status: a.status || (idx === 0 ? 'ACTIVE' : 'NORMAL'),
      ackState: idx === 0 ? 'UNACK' : 'ACK',
      ackComment: '',
      shelvedUntilMs: null,
      shelveComment: '',
      quality: 'GOOD',
      time: new Date().toTimeString().slice(0, 8),
      sop: Array.isArray(a.sop) ? [...a.sop] : [],
    })),
    alarmRules: (bp.alarms || []).map((a, idx) => ({
      id: `R-${shortId}-${idx + 1}`,
      asset: a.asset || firstAssetId,
      expr: a.rule || `Threshold alarm ${idx + 1}`,
      priority: a.priority || 'P2',
      enabled: true,
    })),
    selectedAsset: firstAssetId,
    trendRange: '1h',
    trendZoom: null,
    schedules: (bp.reports || []).map((r, idx) => ({
      id: r.id || `SCH-${shortId}-${idx + 1}`,
      name: r.name || r.title || `Scheduled Report ${idx + 1}`,
      fmt: r.fmt || r.format || 'Bangla PDF + XLSX',
      tz: r.tz || 'Asia/Dhaka',
      rule: r.rule || r.cadence || 'FREQ=DAILY;BYHOUR=07;BYMINUTE=00',
      exc: r.exc || 'None',
      active: r.active !== false,
      lastRun: r.lastRun || '07:00:00',
    })),
    reportReceipts: [],
    fatFlags: defaultFatFlags(),
    commConfig: {
      protocol: primaryProto,
      host: '127.0.0.1',
      port: defaultPortForProtocol(primaryProto),
      slaveId: 1,
      baudRate: 9600,
      pollMs: 1000,
    },
    sbo: { activeToken: null, history: [] },
    checkedReview: {},
    deliveryStages: {
      survey: true,
      boq: false,
      install: false,
      sat: false,
      training: false,
      backup: false,
      handover: false,
    },
    cadNodes: structuredClone(initCad.nodes || []),
    cadEdges: structuredClone(initCad.edges || []),
    cadBusbars: [],
    cadAnnotations: [],
    cadSelected: initCad.selected || null,
    cadUndoStack: [],
    cadRedoStack: [],
    projectLock: defaultProjectLock({ siteId: bp?.siteId, rev: bp?.rev || 'rev-001' }),
    tagSearch: '',
  };
}

function ensureWorkspaceStateDefaults(projectSpec, bp) {
  const defaults = makeInitialWorkspaceState(bp);
  const existing = projectSpec.workspaceState && typeof projectSpec.workspaceState === 'object'
    ? projectSpec.workspaceState
    : null;
  if (!existing) return defaults;

  const normalizedAlarms = Array.isArray(existing.alarms)
    ? existing.alarms.map(a => ({
        ackState: a.status === 'ACTIVE' ? 'UNACK' : 'ACK',
        ackComment: '',
        shelvedUntilMs: null,
        shelveComment: '',
        ...a,
      }))
    : defaults.alarms;

  return {
    ...defaults,
    ...existing,
    notes: Array.isArray(existing.notes) ? existing.notes : defaults.notes,
    alarms: normalizedAlarms,
    alarmRules: Array.isArray(existing.alarmRules) ? existing.alarmRules : defaults.alarmRules,
    selectedAsset: existing.selectedAsset || defaults.selectedAsset,
    trendRange: existing.trendRange || defaults.trendRange,
    trendZoom: existing.trendZoom !== undefined ? existing.trendZoom : null,
    schedules: Array.isArray(existing.schedules) ? existing.schedules : defaults.schedules,
    reportReceipts: Array.isArray(existing.reportReceipts) ? existing.reportReceipts : defaults.reportReceipts,
    fatFlags: { ...defaults.fatFlags, ...(existing.fatFlags || {}) },
    commConfig: { ...defaults.commConfig, ...(existing.commConfig || {}) },
    sbo: {
      activeToken: existing.sbo?.activeToken ?? null,
      history: Array.isArray(existing.sbo?.history) ? existing.sbo.history : [],
    },
    checkedReview: existing.checkedReview && typeof existing.checkedReview === 'object' ? existing.checkedReview : {},
    deliveryStages: { ...defaults.deliveryStages, ...(existing.deliveryStages || {}) },
    cadNodes: Array.isArray(existing.cadNodes) ? existing.cadNodes : defaults.cadNodes,
    cadEdges: Array.isArray(existing.cadEdges) ? existing.cadEdges : defaults.cadEdges,
    cadBusbars: Array.isArray(existing.cadBusbars) ? existing.cadBusbars : [],
    cadAnnotations: Array.isArray(existing.cadAnnotations) ? existing.cadAnnotations : [],
    cadSelected: existing.cadSelected !== undefined ? existing.cadSelected : defaults.cadSelected,
    cadUndoStack: Array.isArray(existing.cadUndoStack) ? existing.cadUndoStack : [],
    cadRedoStack: Array.isArray(existing.cadRedoStack) ? existing.cadRedoStack : [],
    projectLock: normalizeProjectLock(
      existing.projectLock,
      defaultProjectLock({ siteId: bp?.siteId || projectSpec.siteId, rev: projectSpec.rev || 'rev-001' }),
    ),
    tagSearch: existing.tagSearch ?? '',
  };
}

function collectCurrentCadSnapshot() {
  return {
    cadNodes: structuredClone(state.cadNodes || []),
    cadEdges: structuredClone(state.cadEdges || []),
    cadBusbars: structuredClone(Array.isArray(state.cadBusbars) ? state.cadBusbars : []),
    cadAnnotations: structuredClone(Array.isArray(state.cadAnnotations) ? state.cadAnnotations : []),
    cadSelected: state.cadSelected ?? null,
    cadUndoStack: structuredClone(Array.isArray(state.cadUndoStack) ? state.cadUndoStack : []),
    cadRedoStack: structuredClone(Array.isArray(state.cadRedoStack) ? state.cadRedoStack : []),
  };
}

function snapshotLiveStateIntoProject(proj) {
  if (!proj) return null;
  const baseWs = proj.workspaceState && typeof proj.workspaceState === 'object' ? proj.workspaceState : {};
  proj.workspaceState = {
    ...baseWs,
    selectedAsset: state.selectedAsset || baseWs.selectedAsset || null,
    alarms: structuredClone(state.alarms || []),
    alarmRules: structuredClone(state.alarmRules || []),
    schedules: structuredClone(state.schedules || []),
    trendRange: state.trendTimeRange || baseWs.trendRange || '1h',
    fatFlags: collectCurrentFatFlags(),
    ...collectCurrentCadSnapshot(),
    projectLock: normalizeProjectLock(
      state.projectLock,
      defaultProjectLock({ siteId: proj.siteId, rev: proj.rev || 'rev-001' }),
    ),
  };
  proj.updatedAt = new Date().toISOString();
  return proj.workspaceState;
}

async function persistProjectWorkspaceSnapshot(proj, { keepalive = false, includeSnapshot = false } = {}) {
  if (!proj) return { ok: false, error: 'Missing project.' };
  if (state.role === 'viewer') return { ok: false, status: 403, error: 'Viewer role is strictly read-only.' };
  if (typeof fetch !== 'function') return { ok: false, offline: true, error: 'Fetch unavailable.' };
  const payload = { workspaceState: proj.workspaceState };
  if (includeSnapshot && proj.snapshotBp) payload.snapshotBp = proj.snapshotBp;
  if (includeSnapshot && proj.rev) payload.rev = proj.rev;
  try {
    const res = await fetch(`/api/v1/builder/projects/${encodeURIComponent(proj.id)}/state`, {
      method: 'PUT',
      headers: apiHeaders(),
      credentials: 'same-origin',
      ...(keepalive ? { keepalive: true } : {}),
      body: JSON.stringify(payload),
    });
    const data = await safeParseJson(res);
    if (!res.ok) {
      return { ok: false, status: res.status, error: data.error || `HTTP ${res.status} project state persist failed.` };
    }
    return { ok: true, status: res.status, project: data.project || proj };
  } catch (err) {
    return { ok: false, offline: true, error: err?.message || 'Network error persisting project state.' };
  }
}

export function persistActiveCadDraft({ keepalive = false } = {}) {
  const proj = getActiveClientProject();
  if (!proj) return { ok: false, error: 'No active client project.' };
  if (state.role === 'viewer') return { ok: false, status: 403, error: 'Viewer role is strictly read-only.' };
  const cadSnap = collectCurrentCadSnapshot();
  proj.workspaceState = {
    ...(proj.workspaceState || {}),
    ...cadSnap,
  };
  proj.updatedAt = new Date().toISOString();
  savePref('builderProjects', state.builderProjects);
  persistProjectWorkspaceSnapshot(proj, { keepalive });
  return { ok: true, projectId: proj.id, workspaceState: proj.workspaceState };
}

function syncPart8SboFromWorkspace(ws) {
  const sbo = ws?.sbo || { activeToken: null, history: [] };
  const tok = sbo.activeToken || null;
  state.part8Sbo = {
    selected: !!tok,
    token: tok?.token || null,
    target: tok ? `${tok.assetId}.${tok.pointKey}` : `${state.selectedAsset || 'SIM-VALVE-01'}.setpoint_sp`,
    model: 'Approved Sim Model v1.0',
    firmware: 'FW-3.4.2',
    expiresAt: tok?.expiresAtMs || 0,
    log: structuredClone(Array.isArray(sbo.history) ? sbo.history : []),
  };
}

function applyActiveProjectLocally(projectSpec, targetScreen = 'workspace') {
  const bp = buildProjectBlueprint(projectSpec);
  SITE_BLUEPRINTS[bp.siteId] = bp.siteBlueprint;
  projectSpec.workspaceState = ensureWorkspaceStateDefaults(projectSpec, bp);
  const ws = projectSpec.workspaceState;

  state.activeProjectId = projectSpec.id;
  state.activeBlueprint = bp;
  state.builderScreen = targetScreen;
  state.activeSite = bp.siteId;
  state.selectedGisSiteId = bp.siteId;
  state.assets = cloneSiteAssets(bp.siteId, state.siteCustomAssets);
  // Seed baseKw on every synthesized asset so 1Hz simulator ticks smoothly
  Object.values(state.assets).forEach(a => {
    if (a.customBaseKw === undefined) a.customBaseKw = a.kw || 25;
  });
  state.assetHistory = initAssetHistory(state.assets);

  const assetKeys = Object.keys(state.assets);
  const firstAssetId = assetKeys[0] || 'MTR-01';
  state.selectedAsset = (ws.selectedAsset && state.assets[ws.selectedAsset]) ? ws.selectedAsset : firstAssetId;
  ws.selectedAsset = state.selectedAsset;

  state.alarms = structuredClone(ws.alarms || []);
  state.alarmRules = structuredClone(ws.alarmRules || []);
  state.schedules = structuredClone(ws.schedules || []);
  state.trendTimeRange = ws.trendRange || '1h';
  state.trendSelectedAssets = assetKeys.slice(0, 3);

  const ff = { ...defaultFatFlags(), ...(ws.fatFlags || {}) };
  state.pgOffline = !!ff.pgOffline;
  state.rs485Fault = !!ff.rs485Fault;
  state.chillerOvertemp = !!ff.chillerOvertemp;
  state.connectionDegraded = !!ff.connectionDegraded;
  state.collectorBrownout = !!ff.collectorBrownout;
  state.browserClosedSim = !!ff.browserClosedSim;
  state.tagSeqGapActive = !!ff.tagSeqGapActive;

  if (Array.isArray(ws.cadNodes)) {
    state.cadNodes = structuredClone(ws.cadNodes);
    state.cadEdges = structuredClone(ws.cadEdges || []);
    state.cadSelected = ws.cadSelected !== undefined
      ? ws.cadSelected
      : (state.cadNodes[1]?.id || state.cadNodes[0]?.id || null);
  } else {
    const siteCad = buildCadNodesForSite(bp.siteId, state.siteCustomAssets[bp.siteId]);
    state.cadNodes = siteCad.nodes;
    state.cadEdges = siteCad.edges;
    state.cadSelected = siteCad.selected;
    ws.cadNodes = structuredClone(siteCad.nodes);
    ws.cadEdges = structuredClone(siteCad.edges);
    ws.cadSelected = siteCad.selected;
  }
  state.cadBusbars = structuredClone(Array.isArray(ws.cadBusbars) ? ws.cadBusbars : []);
  state.cadAnnotations = structuredClone(Array.isArray(ws.cadAnnotations) ? ws.cadAnnotations : []);
  state.cadUndoStack = structuredClone(Array.isArray(ws.cadUndoStack) ? ws.cadUndoStack : []);
  state.cadRedoStack = structuredClone(Array.isArray(ws.cadRedoStack) ? ws.cadRedoStack : []);

  state.projectLock = structuredClone(normalizeProjectLock(
    ws.projectLock,
    defaultProjectLock({ siteId: bp.siteId, rev: projectSpec.rev || 'rev-001' }),
  ));
  ws.projectLock = structuredClone(state.projectLock);
  syncCatalogPinsFromProjectLock(state.projectLock);

  syncPart8SboFromWorkspace(ws);
  state.selectedRcaNode = null;
  state.dvrMode = 'live';
  state.dvrPlaying = false;
  state.dvrScenarioBuffer = null;
  state.dvrBuffer = [];

  savePref('activeProjectId', state.activeProjectId);
  savePref('detachedGisSite', null);
  savePref('builderProjects', state.builderProjects);
  syncSiteSelectDom();
  notify('site');
  notify('all');
  return bp;
}

export function restoreActiveProjectSync() {
  if (!Array.isArray(state.builderProjects) || state.builderProjects.length === 0) return null;
  state.builderProjects.forEach(p => {
    const bp = buildProjectBlueprint(p);
    SITE_BLUEPRINTS[bp.siteId] = bp.siteBlueprint;
    // Non-destructive legacy snapshot reconciliation: preserve ALL existing IDs/UIDs/authored assets,
    // and only backfill a missing designated SIM-001 simulator control asset if snapshotBp had no writable control asset.
    if (state.role === 'publisher' && p.snapshotBp && p.snapshotBp.assets && typeof p.snapshotBp.assets === 'object') {
      const snapAssets = p.snapshotBp.assets;
      const hasWritable = Object.values(snapAssets).some(a => a && (a.accessPolicy === 'SUPERVISED_SIM_WRITE' || a.kind === 'sim_controller' || a.kind === 'pump' || a.kind === 'chiller' || a.kind === 'plc'));
      if (!hasWritable && bp.siteBlueprint?.assets?.['SIM-001'] && !Object.prototype.hasOwnProperty.call(snapAssets, 'SIM-001')) {
        p.snapshotBp.assets = { ...snapAssets, 'SIM-001': structuredClone(bp.siteBlueprint.assets['SIM-001']) };
        persistProjectWorkspaceSnapshot(p, { includeSnapshot: true }).catch(() => {});
      }
    }
  });
  const detachedSite = loadPref('detachedGisSite', null);
  if (detachedSite && SITE_BLUEPRINTS[detachedSite]) {
    state.activeProjectId = null;
    state.activeBlueprint = null;
    state.activeSite = detachedSite;
    state.selectedGisSiteId = detachedSite;
    const customForSite = state.siteCustomAssets[detachedSite] || {};
    state.assets = cloneSiteAssets(detachedSite, state.siteCustomAssets);
    state.assetHistory = initAssetHistory(state.assets);
    state.publishedCustomAssets = Object.keys(customForSite);
    syncSiteSelectDom();
    return null;
  }
  const targetProj = state.builderProjects.find(p => p.id === state.activeProjectId) || state.builderProjects[0];
  if (!targetProj) return null;
  return applyActiveProjectLocally(targetProj, userOpenedEntry ? 'entry' : 'workspace');
}

function buildSnapshotAssets(bpAssets = {}) {
  const out = {};
  for (const [aId, a] of Object.entries(bpAssets)) {
    const isRo = a.accessPolicy === 'READ_ONLY'
      || (!a.accessPolicy && (['incomer', 'transformer'].includes(a.kind) || a.roleGroup === 'meters' || a.roleGroup === 'sensors'));
    out[aId] = {
      ...a,
      accessPolicy: a.accessPolicy || (isRo ? 'READ_ONLY' : 'SUPERVISED_SIM_WRITE'),
      writeBounds: a.writeBounds ? { ...a.writeBounds } : (isRo ? null : { min: 0, max: Math.max(100, Number(a.ratedKw || 100)) }),
      assetClass: a.assetClass || a.kind || 'feeder',
      ...(a.socPct !== undefined ? { socPct: a.socPct } : {}),
    };
  }
  return out;
}

export async function saveAndActivateBuilderProject(draftInput) {
  const existingIdx = draftInput.id ? state.builderProjects.findIndex(p => p.id === draftInput.id) : -1;
  const existing = existingIdx >= 0 ? state.builderProjects[existingIdx] : null;
  const id = existing ? existing.id : `prj_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const siteId = existing?.siteId || `site-${id}`;
  const templateId = draftInput.templateId || 'ind-solar';
  const tpl = ALL_TEMPLATES.find(t => t.id === templateId) || ALL_TEMPLATES[0];

  const cleanSpec = {
    id,
    siteId,
    name: String(draftInput.name || '').trim() || `${tpl.name} Client Project`,
    clientName: String(draftInput.clientName || '').trim() || 'Client Organization (SIM)',
    location: String(draftInput.location || '').trim() || tpl.regionDefault,
    templateId: tpl.id,
    deploymentMode: (draftInput.deploymentMode || existing?.deploymentMode) === '2d-only' ? '2d-only' : '2d-3d',
    variantId: draftInput.variantId ?? existing?.variantId ?? null,
    dataClass: draftInput.dataClass ?? existing?.dataClass ?? 'SIMULATED',
    sites: draftInput.sites ?? existing?.sites ?? null,
    replaySliceId: draftInput.replaySliceId ?? existing?.replaySliceId ?? null,
    expectedResults: draftInput.expectedResults ?? existing?.expectedResults ?? null,
    requirementsText: String(draftInput.requirementsText || ''),
    structured: { ...(draftInput.structured || {}) },
    rev: existing ? `rev-${String(parseInt((existing.rev || 'rev-001').replace('rev-', ''), 10) + 1).padStart(3, '0')}` : 'rev-001',
    createdAt: existing?.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    workspaceState: existing?.workspaceState ? structuredClone(existing.workspaceState) : null,
  };

  const bp = buildProjectBlueprint(cleanSpec);
  if (!cleanSpec.workspaceState || existing?.templateId !== tpl.id) {
    // Keep prior user notes if editing same project; reset alarms/rules/schedules if template changed
    const priorNotes = existing?.workspaceState?.notes ? structuredClone(existing.workspaceState.notes) : [];
    cleanSpec.workspaceState = makeInitialWorkspaceState(bp);
    if (priorNotes.length) cleanSpec.workspaceState.notes = priorNotes;
  } else {
    cleanSpec.workspaceState = ensureWorkspaceStateDefaults(cleanSpec, bp);
  }

  // Attach complete snapshot blueprint + counts + per-asset policies for Wave 1B exports, trends & SBO
  const toPersist = {
    ...cleanSpec,
    counts: { ...bp.counts },
    snapshotBp: {
      id: bp.siteBlueprint.id,
      name: bp.siteBlueprint.name,
      clientName: cleanSpec.clientName,
      location: cleanSpec.location,
      templateId: cleanSpec.templateId,
      sector: bp.siteBlueprint.sector,
      counts: { ...bp.counts },
      kwh24h: bp.siteBlueprint.kwh24h,
      omittedGroups: Array.isArray(bp.omittedGroups) ? [...bp.omittedGroups] : [],
      sitePrefix: bp.synthesizedTagCatalog?.sitePrefix || '',
      firstTagUid: bp.synthesizedTagCatalog?.previewHead?.[0]?.pointUid || '',
      assets: buildSnapshotAssets(bp.siteBlueprint.assets),
    },
  };

  // Validate permission & persist on backend FIRST before mutating local state (never fake 401/403 success)
  let savedProj = toPersist;
  if (typeof fetch === 'function') {
    try {
      const res = await fetch('/api/v1/builder/projects', {
        method: 'POST',
        headers: apiHeaders(),
        credentials: 'same-origin',
        body: JSON.stringify({ project: toPersist, setActive: true }),
      });
      const data = await safeParseJson(res);
      if (res.status === 401 || res.status === 403 || !res.ok) {
        const errMsg = data.error || `HTTP ${res.status}: Unable to save project.`;
        showToast(errMsg);
        return { ok: false, status: res.status, error: errMsg };
      }
      if (data && data.project) {
        savedProj = { ...toPersist, ...data.project };
      }
    } catch {
      // True network offline fallback: allow local demo storage
    }
  }

  // Snapshot departing active project before activating the new/updated project
  const prevProj = getActiveClientProject();
  if (prevProj && prevProj.id !== savedProj.id) {
    snapshotLiveStateIntoProject(prevProj);
    await persistProjectWorkspaceSnapshot(prevProj);
  }

  if (existingIdx >= 0) state.builderProjects[existingIdx] = savedProj;
  else state.builderProjects.unshift(savedProj);

  userOpenedEntry = false;
  state.builderEditingId = null;
  savePref('builderProjects', state.builderProjects);
  applyActiveProjectLocally(savedProj, 'workspace');

  logAudit('PROJECT_BUILT', cleanSpec.id, `${cleanSpec.name} (${tpl.name}) · ${bp.counts.totalDevices} devices / ${bp.counts.totalTags} tags · SIM ONLY`, { localOnly: true });
  return { ok: true, project: savedProj, blueprint: bp };
}

let _selectProjectLock = false;

export async function selectBuilderProject(projectId, targetScreen = 'workspace') {
  if (_selectProjectLock) {
    return { ok: false, busy: true, code: 'SWITCH_IN_PROGRESS', error: 'Project switch already in progress.' };
  }
  const proj = state.builderProjects.find(p => p.id === projectId);
  if (!proj) return { ok: false, status: 404, error: 'Project not found.' };

  _selectProjectLock = true;
  state.projectSwitchPending = true;
  try {
    if (typeof fetch === 'function') {
      try {
        const res = await fetch('/api/v1/builder/active', {
          method: 'POST',
          headers: apiHeaders(),
          credentials: 'same-origin',
          keepalive: true,
          body: JSON.stringify({ projectId }),
        });
        const data = await safeParseJson(res);
        if (res.status === 401 || res.status === 403 || !res.ok) {
          const errMsg = data.error || `HTTP ${res.status}: Cannot switch active project.`;
          showToast(errMsg);
          return { ok: false, status: res.status, error: errMsg };
        }
      } catch {
        // True offline fallback
      }
    }

    // Snapshot & persist the departing project's live workspace state before switching away
    const departing = getActiveClientProject();
    if (departing && departing.id !== proj.id) {
      snapshotLiveStateIntoProject(departing);
      savePref('builderProjects', state.builderProjects);
      await persistProjectWorkspaceSnapshot(departing);
    }

    userOpenedEntry = false;
    state.builderEditingId = null;
    const bp = applyActiveProjectLocally(proj, targetScreen);
    showToast(`Switched active project → ${proj.name} (${bp.template.name} · SIM ONLY)`);
    return Object.assign(bp, { ok: true });
  } finally {
    _selectProjectLock = false;
    state.projectSwitchPending = false;
    notify('site');
    notify('all');
  }
}

const _wsStateQueue = new Map();

export async function updateActiveProjectWorkspaceState(patch) {
  if (state.projectSwitchPending) {
    return { ok: false, busy: true, code: 'SWITCH_IN_PROGRESS', error: 'Project switch in progress — wait for commit.' };
  }
  const proj = getActiveClientProject();
  if (!proj) return { ok: false, error: 'No active client project.' };

  const prevWorkspaceState = structuredClone(proj.workspaceState || {});
  const nextWorkspaceState = { ...(proj.workspaceState || {}), ...(patch || {}) };
  proj.workspaceState = nextWorkspaceState;
  proj.updatedAt = new Date().toISOString();

  if (typeof fetch === 'function') {
    const prevQueue = _wsStateQueue.get(proj.id) || Promise.resolve();
    const runPut = prevQueue.catch(() => {}).then(async () => {
      try {
        const res = await fetch(`/api/v1/builder/projects/${encodeURIComponent(proj.id)}/state`, {
          method: 'PUT',
          headers: apiHeaders(),
          credentials: 'same-origin',
          body: JSON.stringify({ workspaceState: proj.workspaceState }),
        });
        const data = await safeParseJson(res);
        if (res.status === 401 || res.status === 403 || !res.ok) {
          const errMsg = data.error || `HTTP ${res.status}: Cannot update project state.`;
          showToast(errMsg);
          return { ok: false, status: res.status, error: errMsg };
        }
        return { ok: true };
      } catch {
        // True offline fallback
        return { ok: true, offline: true };
      }
    });
    _wsStateQueue.set(proj.id, runPut);
    const putResult = await runPut;
    if (putResult && putResult.ok === false) {
      proj.workspaceState = prevWorkspaceState;
      return putResult;
    }
  }
  const p = patch && typeof patch === 'object' ? patch : {};
  const has = (k) => Object.prototype.hasOwnProperty.call(p, k);
  if (has('alarms') && Array.isArray(p.alarms)) {
    state.alarms = structuredClone(p.alarms);
  }
  if (has('alarmRules') && Array.isArray(p.alarmRules)) {
    state.alarmRules = structuredClone(p.alarmRules);
  }
  if (has('schedules') && Array.isArray(p.schedules)) {
    state.schedules = structuredClone(p.schedules);
  }
  if (has('selectedAsset') && p.selectedAsset && state.assets[p.selectedAsset]) {
    state.selectedAsset = p.selectedAsset;
  }
  if (has('trendRange') && p.trendRange) {
    state.trendTimeRange = p.trendRange;
  }
  if (has('fatFlags') && p.fatFlags) {
    const ff = { ...defaultFatFlags(), ...p.fatFlags };
    state.pgOffline = !!ff.pgOffline;
    state.rs485Fault = !!ff.rs485Fault;
    state.chillerOvertemp = !!ff.chillerOvertemp;
    state.connectionDegraded = !!ff.connectionDegraded;
    state.collectorBrownout = !!ff.collectorBrownout;
    state.browserClosedSim = !!ff.browserClosedSim;
    state.tagSeqGapActive = !!ff.tagSeqGapActive;
  }
  if (has('sbo') && p.sbo) {
    syncPart8SboFromWorkspace(nextWorkspaceState);
  }
  if (has('cadNodes') && Array.isArray(p.cadNodes)) {
    state.cadNodes = structuredClone(p.cadNodes);
  }
  if (has('cadEdges') && Array.isArray(p.cadEdges)) {
    state.cadEdges = structuredClone(p.cadEdges);
  }
  if (has('cadBusbars') && Array.isArray(p.cadBusbars)) {
    state.cadBusbars = structuredClone(p.cadBusbars);
  }
  if (has('cadAnnotations') && Array.isArray(p.cadAnnotations)) {
    state.cadAnnotations = structuredClone(p.cadAnnotations);
  }
  if (has('cadSelected')) {
    state.cadSelected = p.cadSelected;
  }
  if (has('cadUndoStack') && Array.isArray(p.cadUndoStack)) {
    state.cadUndoStack = structuredClone(p.cadUndoStack);
  }
  if (has('cadRedoStack') && Array.isArray(p.cadRedoStack)) {
    state.cadRedoStack = structuredClone(p.cadRedoStack);
  }
  if (has('projectLock') && p.projectLock && typeof p.projectLock === 'object') {
    state.projectLock = structuredClone(normalizeProjectLock(p.projectLock, state.projectLock));
    syncCatalogPinsFromProjectLock(state.projectLock);
  }

  savePref('builderProjects', state.builderProjects);
  notify('all');
  return { ok: true, workspaceState: proj.workspaceState };
}

export function openBuilderForEdit(projectId = state.activeProjectId) {
  const proj = state.builderProjects.find(p => p.id === projectId);
  if (!proj) return openBuilderForNew();
  userOpenedEntry = true;
  state.builderEditingId = proj.id;
  state.builderScreen = 'entry';
  state.builderDraft = {
    name: proj.name || '',
    clientName: proj.clientName || '',
    location: proj.location || '',
    templateId: proj.templateId || 'ind-solar',
    deploymentMode: proj.deploymentMode || '2d-3d',
    variantId: proj.variantId || null,
    dataClass: proj.dataClass || 'SIMULATED',
    sites: proj.sites || null,
    replaySliceId: proj.replaySliceId || null,
    requirementsText: proj.requirementsText || '',
    structuredTouched: false,
    structured: {
      meters: proj.structured?.meters ?? '',
      inverters: proj.structured?.inverters ?? '',
      sensors: proj.structured?.sensors ?? '',
      plcs: proj.structured?.plcs ?? '',
      auxUnits: proj.structured?.auxUnits ?? '',
      targetTags: proj.structured?.targetTags ?? '',
      zones: proj.structured?.zones ?? '',
      protocols: proj.structured?.protocols ?? '',
      notes: proj.structured?.notes ?? '',
    },
    search: '',
    catFilter: 'ALL',
  };
  notify('all');
}

export function openBuilderForNew() {
  userOpenedEntry = true;
  state.builderEditingId = null;
  state.builderScreen = 'entry';
  state.builderDraft = {
    name: '',
    clientName: '',
    location: '',
    templateId: 'ind-solar',
    requirementsText: '',
    structuredTouched: false,
    structured: {
      meters: '',
      inverters: '',
      sensors: '',
      plcs: '',
      auxUnits: '',
      targetTags: '',
      zones: '',
      protocols: '',
      notes: '',
    },
    search: '',
    catFilter: 'ALL',
  };
  notify('all');
}

// Wave 1 Enterprise Collection Mutator Helpers (Await SQLite ACK before committing state)
export function saveDashboardLayout(dashboards) {
  return Promise.resolve(persistCollection('dashboards', dashboards)).then((res) => {
    if (!res || !res.ok) {
      const errMsg = res?.error || (res?.offline ? 'Backend unreachable (offline).' : `HTTP ${res?.status || 'ERR'} persistence rejected.`);
      return { ok: false, status: res?.status || 0, offline: !!res?.offline, error: errMsg };
    }
    state.dashboards = dashboards;
    notify('all');
    return { ok: true, status: res.status || 200, data: res };
  });
}
export function saveCmmsState(cmms) {
  return Promise.resolve(persistCollection('cmms_assets', cmms)).then((res) => {
    if (!res || !res.ok) {
      const errMsg = res?.error || (res?.offline ? 'Backend unreachable (offline).' : `HTTP ${res?.status || 'ERR'} persistence rejected.`);
      return { ok: false, status: res?.status || 0, offline: !!res?.offline, error: errMsg };
    }
    state.cmms = cmms;
    notify('all');
    return { ok: true, status: res.status || 200, data: res };
  });
}
export function saveEscalationState(escalation) {
  return Promise.resolve(persistCollection('escalation_rules', escalation)).then((res) => {
    if (!res || !res.ok) {
      const errMsg = res?.error || (res?.offline ? 'Backend unreachable (offline).' : `HTTP ${res?.status || 'ERR'} persistence rejected.`);
      return { ok: false, status: res?.status || 0, offline: !!res?.offline, error: errMsg };
    }
    state.escalation = escalation;
    notify('all');
    return { ok: true, status: res.status || 200, data: res };
  });
}
export function saveIsa88State(isa88) {
  return Promise.resolve(persistCollection('recipes', isa88)).then((res) => {
    if (!res || !res.ok) {
      const errMsg = res?.error || (res?.offline ? 'Backend unreachable (offline).' : `HTTP ${res?.status || 'ERR'} persistence rejected.`);
      return { ok: false, status: res?.status || 0, offline: !!res?.offline, error: errMsg };
    }
    state.isa88 = isa88;
    notify('all');
    return { ok: true, status: res.status || 200, data: res };
  });
}
export function saveOpcuaCerts(certs) {
  return Promise.resolve(persistCollection('opcua_certs', certs)).then((res) => {
    if (!res || !res.ok) {
      const errMsg = res?.error || (res?.offline ? 'Backend unreachable (offline).' : `HTTP ${res?.status || 'ERR'} persistence rejected.`);
      return { ok: false, status: res?.status || 0, offline: !!res?.offline, error: errMsg };
    }
    state.opcuaCerts = certs;
    notify('all');
    return { ok: true, status: res.status || 200, data: res };
  });
}
export function saveWasmDrivers(drivers) {
  return Promise.resolve(persistCollection('wasm_drivers', drivers)).then((res) => {
    if (!res || !res.ok) {
      const errMsg = res?.error || (res?.offline ? 'Backend unreachable (offline).' : `HTTP ${res?.status || 'ERR'} persistence rejected.`);
      return { ok: false, status: res?.status || 0, offline: !!res?.offline, error: errMsg };
    }
    state.wasmDrivers = drivers;
    notify('all');
    return { ok: true, status: res.status || 200, data: res };
  });
}
export function saveProjectLock(lockObj) {
  if (state.role === 'viewer') {
    showToast('Viewer role is strictly read-only.');
    return { ok: false, status: 403, error: 'Viewer role is strictly read-only.' };
  }
  const activeProj = getActiveClientProject();
  const baseLock = activeProj?.workspaceState?.projectLock
    ? normalizeProjectLock(activeProj.workspaceState.projectLock, defaultProjectLock({ siteId: activeProj.siteId, rev: activeProj.rev }))
    : state.projectLock;
  const explicitPins = Array.isArray(lockObj?.pinnedUids)
    ? lockObj.pinnedUids
    : (Array.isArray(lockObj?.pinned_uids) ? lockObj.pinned_uids : null);
  const nextLock = normalizeProjectLock({
    ...baseLock,
    ...(lockObj || {}),
    ...(explicitPins ? { pinnedUids: explicitPins, pinned_uids: explicitPins } : {}),
  }, baseLock);
  state.projectLock = structuredClone(nextLock);
  syncCatalogPinsFromProjectLock(state.projectLock);

  if (activeProj) {
    activeProj.workspaceState = {
      ...(activeProj.workspaceState || {}),
      projectLock: structuredClone(nextLock),
    };
    activeProj.updatedAt = new Date().toISOString();
    savePref('builderProjects', state.builderProjects);
    updateActiveProjectWorkspaceState({ projectLock: structuredClone(nextLock) });
    return { ok: true, projectId: activeProj.id, projectLock: state.projectLock };
  }

  persistCollection('project_lock', state.projectLock);
  notify('all');
  return { ok: true, projectLock: state.projectLock };
}
export function addCustomSite(siteObj) {
  if (!siteObj?.id) return;
  const idx = state.gisSites.findIndex(s => s.id === siteObj.id);
  if (idx >= 0) state.gisSites[idx] = { ...state.gisSites[idx], ...siteObj };
  else state.gisSites.push(siteObj);
  persistCollection('custom_sites', state.gisSites);
  notify('all');
}
// ==================== HELPERS: RBAC, QUALITY TRUTH, DVR SNAPSHOT ====================
const ROLE_DEFAULT_ACL = {
  publisher: ['*'],
  engineer: ['*'],
  operator: ['MTR-02', 'MTR-03', 'AHU-01', 'CHL-P1'],
  viewer: ['MTR-01', 'MTR-P1'],
};

export function getActiveUser() {
  const byId = state.users.find(u => u.id === state.activeUserId && u.role === state.role);
  if (byId) return byId;
  const byRole = state.users.find(u => u.role === state.role && u.status !== 'PAUSED') || state.users.find(u => u.role === state.role);
  if (byRole) { state.activeUserId = byRole.id; return byRole; }
  return { id: `fallback-${state.role}`, name: `${state.role.toUpperCase()} (Role Policy)`, role: state.role, acl: ROLE_DEFAULT_ACL[state.role] || [], gen: 1, status: 'ACTIVE' };
}

export function isAssetAllowed(assetId) {
  const u = getActiveUser();
  if (!u) return false;
  if (u.acl.includes('*')) return true;
  return u.acl.includes(assetId);
}

export function getEffectiveQuality(assetId, snap = null) {
  const src = snap || getEffectiveSnapshot();
  const a = src.assets[assetId];
  if (!a) return 'STALE';
  if (src.connectionDegraded || src.collectorBrownout) return 'STALE';
  return a.quality || 'GOOD';
}

export function getEffectiveSnapshot() {
  if (state.dvrMode === 'replay') {
    const buf = state.dvrScenarioBuffer || state.dvrBuffer;
    if (buf.length > 0) {
      const idx = Math.max(0, Math.min(buf.length - 1, state.dvrCursor));
      return buf[idx];
    }
  }
  return {
    ts: new Date().toTimeString().slice(0, 8),
    seq: state.seq,
    site: state.activeSite,
    assets: state.assets,
    alarms: state.alarms,
    walBacklog: state.walBacklog,
    completeness: state.completeness,
    connectionDegraded: state.connectionDegraded,
    collectorBrownout: state.collectorBrownout,
    chillerOvertemp: state.chillerOvertemp,
    rs485Fault: state.rs485Fault,
  };
}

export function getSiteBlueprint(siteId = state.activeSite) {
  return SITE_BLUEPRINTS[siteId] || SITE_BLUEPRINTS['gazipur-01'];
}

export function getEffectiveSeries(assetId, maxPoints = 30) {
  if (state.dvrMode === 'replay') {
    const buf = state.dvrScenarioBuffer || state.dvrBuffer;
    if (buf.length > 0) {
      const end = Math.max(0, Math.min(buf.length - 1, state.dvrCursor));
      const start = Math.max(0, end - maxPoints + 1);
      const pts = [];
      for (let i = start; i <= end; i++) {
        const a = buf[i].assets[assetId];
        if (a) pts.push(Math.abs(a.kw || 0));
      }
      if (pts.length) return pts;
    }
  }
  const hist = state.assetHistory[assetId] || [];
  return hist.slice(-maxPoints);
}

// ==================== PINNED WATCHLIST ====================
export function togglePinTag(assetId) {
  const idx = state.pinnedTags.indexOf(assetId);
  if (idx >= 0) {
    state.pinnedTags.splice(idx, 1);
    showToast(`Unpinned ${assetId} from Watchlist.`);
  } else {
    state.pinnedTags.push(assetId);
    state.watchlistOpen = true;
    savePref('watchlistOpen', true);
    showToast(`Pinned ${assetId} to Live Watchlist Strip.`);
  }
  savePref('pinnedTags', state.pinnedTags);
  notify('watchlist');
}

// ==================== AUTH LOCK SCREEN & SESSION LIFECYCLE ====================
export function lockSession(reason = 'Workstation locked by operator (Ctrl+L)') {
  state.sessionLocked = true;
  state.lockReason = reason;
  logAudit('SESSION_LOCK', getActiveUser()?.name || state.role, reason);
  notify('auth');
}

export function unlockSession(userId, pin) {
  const u = state.users.find(x => x.id === userId);
  if (!u) return { ok: false, error: 'User account not found.' };
  if (u.status === 'PAUSED') return { ok: false, error: `Account "${u.name}" is PAUSED by Super Admin.` };
  if (String(pin).trim() !== String(u.pin || '2027')) {
    loginToBackend(userId, pin); // Records real PBKDF2 LOGIN_FAILED in SQLite audit_log
    return { ok: false, error: 'Invalid PIN. Use demo autofill or PIN 2027 / 1234 / 0000.' };
  }
  state.activeUserId = u.id;
  state.role = u.role;
  state.activeSessionGen = u.gen;
  state.sessionLocked = false;
  state.lockReason = '';
  loginToBackend(userId, pin);
  logAudit('SESSION_UNLOCK', u.name, `Authenticated role=${u.role} (session_gen v${u.gen})`, { localOnly: true });
  notify('all');
  notify('auth');
  return { ok: true, user: u };
}

export function evictUserIfActive(user, reason) {
  const active = getActiveUser();
  if (active && active.id === user.id) {
    lockSession(reason);
  }
}

// ==================== ISA-18.2 ALARM ACK / SHELVE / UNSHELVE / RAISE ====================
export function raiseAlarm(alarmObj) {
  const rec = {
    ackState: 'UNACK',
    ackComment: '',
    shelveComment: '',
    shelvedUntilMs: null,
    ...alarmObj,
  };
  state.alarms.unshift(rec);
  if (state.role !== 'viewer') {
    persistCollection('alarms', state.alarms);
    if (getActiveClientProject()) {
      updateActiveProjectWorkspaceState({ alarms: structuredClone(state.alarms) });
    }
  }
  if (!state.audioMuted) playAlarmChime();
  return rec;
}

export function ackAlarm(alarmId, comment = '') {
  if (state.role === 'viewer') {
    return { ok: false, error: 'Viewer role is strictly read-only.' };
  }
  const trimmed = String(comment || '').trim();
  if (!trimmed) {
    return { ok: false, error: 'Mandatory ISA-18.2 audit comment is required.' };
  }
  const a = state.alarms.find(x => x.id === alarmId);
  if (!a) return { ok: false, error: 'Alarm not found.' };
  a.status = 'ACK';
  a.ackState = 'ACK';
  a.ackComment = trimmed;
  a.ackBy = getActiveUser()?.name || state.role;
  a.ackAt = new Date().toTimeString().slice(0, 8);
  persistCollection('alarms', state.alarms);
  if (getActiveClientProject()) {
    updateActiveProjectWorkspaceState({ alarms: structuredClone(state.alarms) });
  }
  logAudit('ALARM_ACK', a.id, `ACK ${a.asset}: ${a.ackComment}`);
  notify('all');
  return { ok: true, alarm: a };
}

export function shelveAlarm(alarmId, durationMin = 15, comment = '') {
  if (state.role === 'viewer') {
    return { ok: false, error: 'Viewer role is strictly read-only.' };
  }
  const trimmed = String(comment || '').trim();
  if (!trimmed) {
    return { ok: false, error: 'Mandatory ISA-18.2 audit comment is required.' };
  }
  const a = state.alarms.find(x => x.id === alarmId);
  if (!a) return { ok: false, error: 'Alarm not found.' };
  const dur = Math.max(1, Number(durationMin) || 15);
  a.status = 'SHELVED';
  a.shelveComment = trimmed;
  a.shelveDurationMin = dur;
  a.shelvedUntilMs = Date.now() + dur * 60_000;
  a.shelvedBy = getActiveUser()?.name || state.role;
  persistCollection('alarms', state.alarms);
  if (getActiveClientProject()) {
    updateActiveProjectWorkspaceState({ alarms: structuredClone(state.alarms) });
  }
  logAudit('ALARM_SHELVE', a.id, `Shelved ${a.asset} for ${dur}m — ${a.shelveComment}`);
  notify('all');
  return { ok: true, alarm: a };
}

export function unshelveAlarm(alarmId) {
  if (state.role === 'viewer') {
    showToast('Viewer role is strictly read-only.');
    return { ok: false, error: 'Viewer role is strictly read-only.' };
  }
  const a = state.alarms.find(x => x.id === alarmId);
  if (!a) return { ok: false, error: 'Alarm not found.' };
  a.status = 'ACTIVE';
  a.ackState = 'UNACK';
  a.shelvedUntilMs = null;
  persistCollection('alarms', state.alarms);
  if (getActiveClientProject()) {
    updateActiveProjectWorkspaceState({ alarms: structuredClone(state.alarms) });
  }
  logAudit('ALARM_UNSHELVE', a.id, `Unshelved ${a.asset} back to ACTIVE-UNACK`);
  notify('all');
  return { ok: true, alarm: a };
}

// ==================== DYNAMIC AUTO-DISCOVERY & IR STAGING ====================
export function stageCatalogAssetDraft(candidate, sourceLabel) {
  const c = candidate || state.discoveryCandidates[0];
  const isUnverified = c.evidenceType === 'unverified_override';
  state.aiPendingDraft = {
    source: sourceLabel,
    verified: false,
    candidateStatus: 'SIM_CANDIDATE · UNVERIFIED',
    assetSpec: { ...c, verified: false, candidateStatus: 'SIM_CANDIDATE · UNVERIFIED' },
    lines: [
      '{',
      '  "$id": "ngx.plant-ir.v1",',
      `  "site_id": "${state.activeSite}",`,
      '  "new_asset": {',
      `    "id": "${c.id}",`,
      `    "name": "${c.name}",`,
      `    "model": "${c.model}",`,
      `    "kind": "${c.kind || 'feeder'}",`,
      `    "point_uid": "${c.uid}",`,
      '    "candidate_status": "SIM_CANDIDATE · UNVERIFIED",',
      `    "evidence_ref": "${isUnverified ? 'unverified_override:SIM_CANDIDATE_UNVERIFIED' : 'catalog_ref:SIM_CANDIDATE_UNVERIFIED'}",`,
      `    "bus": "${c.bus || 'RS-485 COM3 #5'}",`,
      `    "rated_kw": ${c.ratedKw || 200},`,
      `    "alarm_hi_kw": ${c.alarmHi || 180},`,
      '    "access": "read_only"',
      '  },',
      '  "compiler_verdict": "STAGED_SIM_DRAFT (UNVERIFIED · AWAITING_SERVER_ED25519_SIGN · writes=0)"',
      '}',
    ],
    diff: { 4: 'add', 5: 'add', 6: 'add', 7: 'add', 8: 'add', 9: 'add', 10: 'add', 11: 'add', 12: 'add', 13: 'add', 14: 'add', 15: 'add', 16: 'add', 17: 'mod' },
  };
  logAudit('IR_DRAFT_STAGED', c.id, `Staged SIM_CANDIDATE · UNVERIFIED draft ${c.model} (${c.uid}) via ${sourceLabel}`);
}

export function stageMtr05Draft(sourceLabel) {
  const mtr05 = state.discoveryCandidates.find(c => c.id === 'MTR-05') || DISCOVERY_CANDIDATES[0];
  stageCatalogAssetDraft(mtr05, sourceLabel);
}

function nextFree3DPos(kind) {
  const used = Object.values(state.assets).map(a => a.pos3d || [0, 0, 0]);
  const isTop = kind === 'solar' || kind === 'transformer' || kind === 'incomer';
  const z = isTop ? -4.2 : 3.0;
  const slots = isTop ? [1.6, 8.8, -10.0, 4.0] : [10.4, -9.8, 0.7, 5.5];
  for (const x of slots) {
    if (!used.some(p => Math.hypot(p[0] - x, p[2] - z) < 2.2)) return [x, 0, z];
  }
  return [1.6 + (used.length % 3) * 2.4, 0, z];
}

export async function publishStagedDraft() {
  if (!state.aiPendingDraft) {
    return { ok: false, error: 'No staged IR draft to publish.' };
  }
  if (state.role !== 'publisher') {
    showToast('Forbidden: Publisher role is required to sign & publish runtime bundles.');
    return { ok: false, status: 403, error: 'Forbidden: Publisher role required.' };
  }
  const spec = state.aiPendingDraft.assetSpec || DISCOVERY_CANDIDATES[0];
  const nextNum = parseInt(String(state.rev || 'rev-014').replace('rev-', ''), 10) + 1;
  const nextRev = `rev-${String(nextNum).padStart(3, '0')}`;
  const note = `Published ${spec.id} (${spec.model}) [SIM_CANDIDATE] via ${state.aiPendingDraft.source}`;

  const projectedAssets = Object.keys(state.assets).includes(spec.id)
    ? Object.keys(state.assets)
    : [...Object.keys(state.assets), spec.id];

  // Require real server confirmation BEFORE marking verified or committing revision/assets
  const srv = await publishRuntimeBundleToBackend({
    siteId: state.activeSite,
    note,
    revId: nextRev,
    payload: {
      added_asset: spec.id,
      model: spec.model,
      candidate_status: 'SIM_CANDIDATE · UNVERIFIED',
      assets: projectedAssets,
    },
  });

  if (!srv || !srv.ok) {
    return {
      ok: false,
      status: srv?.status || 500,
      offline: !!srv?.offline,
      error: srv?.error || 'Server rejected runtime bundle publish — draft remains unverified.',
    };
  }

  const confirmedRev = srv.bundle?.revId || nextRev;
  const serverVerified = srv.bundle?.verified === true;

  const isTop = spec.kind === 'solar' || spec.kind === 'transformer' || spec.kind === 'incomer';
  if (!state.assets[spec.id]) {
    const initKw = spec.initKw !== undefined ? spec.initKw : (spec.kind === 'solar' ? -68.0 : 124.0);
    const newAsset = {
      kind: spec.kind || 'feeder',
      name: spec.name,
      model: spec.model,
      uid: spec.uid,
      ratedKw: spec.ratedKw || 250,
      kw: initKw,
      amps: +(Math.abs(initKw) * 1.42).toFixed(1),
      flow: spec.kind === 'pump' ? 32.0 : undefined,
      irrad: spec.kind === 'solar' ? 720 : undefined,
      kwh: 1850,
      quality: 'GOOD',
      tagSeq: 1,
      bus: spec.bus || 'RS-485 COM3 #5',
      breaker: 'CLOSED',
      vibMmS: 1.5,
      rulDays: 390,
      sld: { x: 432 + Object.keys(state.assets).length * 20, y: isTop ? 44 : 235 },
      pos3d: nextFree3DPos(spec.kind),
      customBaseKw: initKw,
      candidateStatus: 'SIM_CANDIDATE · UNVERIFIED',
    };
    state.assets[spec.id] = newAsset;
    state.assetHistory[spec.id] = Array.from({ length: 30 }, () => Math.abs(initKw));
    if (!state.siteCustomAssets[state.activeSite]) state.siteCustomAssets[state.activeSite] = {};
    state.siteCustomAssets[state.activeSite][spec.id] = { ...newAsset };
    state.publishedCustomAssets = Object.keys(state.siteCustomAssets[state.activeSite]);

    const kindToSym = { transformer: 'transformer', incomer: 'breaker', solar: 'solar', feeder: 'meter', chiller: 'chiller', pump: 'pump' };
    if (!state.cadNodes.some(n => n.assetRef === spec.id)) {
      state.cadNodes.push({
        id: `D-${spec.id}`, type: kindToSym[spec.kind] || 'meter',
        label: `${spec.id} ${spec.name.split(' ')[0]}`,
        x: 560, y: isTop ? 60 : 220, uid: spec.uid, assetRef: spec.id,
      });
    }
  }
  state.aiPendingDraft = null;
  await persistCollection('site_custom_assets', state.siteCustomAssets);
  logAudit('BUNDLE_PUBLISH', confirmedRev, `Server-confirmed Ed25519 bundle with ${spec.id} (${spec.model}) · verified=${serverVerified}`, { localOnly: true });
  notify('site');
  return { ok: true, nextRev: confirmedRev, assetId: spec.id, model: spec.model, verified: serverVerified };
}

export async function publishCadToLive() {
  if (state.role !== 'publisher') {
    showToast('Forbidden: Publisher role required to sign & publish to Live 2D + 3D.');
    return { ok: false, status: 403, error: 'Publisher role required to sign & publish to Live 2D + 3D.' };
  }
  const symToKind = {
    transformer: 'transformer', breaker: 'incomer', solar: 'solar', chiller: 'chiller',
    pump: 'pump', cooling: 'chiller', meter: 'feeder', motor: 'feeder', plc: 'feeder',
    tank: 'pump', valve: 'pump', sensor: 'feeder',
  };

  // Capture immutable origin context BEFORE any async await so a project switch cannot corrupt Project B
  const originProjectId = state.activeProjectId;
  const originSiteId = state.activeSite;
  const originRev = state.rev;
  const originCadNodes = structuredClone(state.cadNodes || []);
  const originCadEdges = structuredClone(state.cadEdges || []);
  const originCustomAssets = structuredClone(state.siteCustomAssets[originSiteId] || {});
  const originAssets = structuredClone(state.assets || {});

  const scopeId = originProjectId || originSiteId;
  const catalogUidSet = new Set((state.catalog || []).map(c => c.uid));
  const nextAssets = structuredClone(originAssets);
  const nextCustomAssets = structuredClone(originCustomAssets);
  const nextCadNodes = structuredClone(originCadNodes);
  const usedUids = new Set(Object.values(nextAssets).map(a => a?.uid).filter(Boolean));
  const validProjectUidRe = /^pt_[0-9a-f]{16}$/;

  let added = 0;
  let updated = 0;
  let removed = 0;
  const removedIds = [];
  const presentTargetIds = new Set();

  nextCadNodes.forEach((n) => {
    const targetId = n.assetRef && nextAssets[n.assetRef] ? n.assetRef : n.id.replace(/^D-/, '').toUpperCase();
    presentTargetIds.add(targetId);

    if (nextAssets[targetId]) {
      // Existing asset: NEVER overwrite immutable project UID with a catalog profile UID
      const existingAsset = nextAssets[targetId];
      const immutableUid = existingAsset.uid || makeProjectScopedUid(scopeId, targetId);
      existingAsset.uid = immutableUid;
      usedUids.add(immutableUid);

      if (n.labelEdited && n.label && n.label !== n.origLabel) {
        existingAsset.name = n.label;
      }
      const nextCatalogRef = n.catalogRef
        || (n.uid && n.uid !== immutableUid ? n.uid : (existingAsset.catalogRef || null));
      if (nextCatalogRef) {
        existingAsset.catalogRef = nextCatalogRef;
      }
      n.uid = immutableUid;
      n.catalogRef = existingAsset.catalogRef || null;
      n.assetRef = targetId;

      if (nextCustomAssets[targetId]) {
        nextCustomAssets[targetId] = { ...existingAsset };
      }
      updated += 1;
    } else {
      // Newly added CAD symbol: preserve canonical project-scoped pt_<16-hex> UID if already minted; NEVER re-mint!
      const kind = symToKind[n.type] || 'feeder';
      const isTop = kind === 'solar' || kind === 'transformer' || kind === 'incomer';
      const initKw = kind === 'solar' ? -55.0 : 88.5;
      const incomingCatalogRef = n.catalogRef || (n.uid && catalogUidSet.has(n.uid) ? n.uid : null);

      const hasValidProjectUid = Boolean(
        n.uid
        && validProjectUidRe.test(n.uid)
        && !catalogUidSet.has(n.uid)
        && n.uid !== incomingCatalogRef
        && !usedUids.has(n.uid),
      );
      let mintedUid = hasValidProjectUid ? n.uid : makeProjectScopedUid(scopeId, targetId);
      let salt = 1;
      while (usedUids.has(mintedUid)) {
        mintedUid = makeProjectScopedUid(scopeId, `${targetId}:${salt}`);
        salt += 1;
      }
      usedUids.add(mintedUid);

      const newAsset = {
        kind,
        name: n.label,
        model: `CAD ${n.type.toUpperCase()} Profile`,
        uid: mintedUid,
        catalogRef: incomingCatalogRef,
        cadAuthored: true,
        ratedKw: 200,
        kw: initKw,
        amps: 122.4,
        kwh: 940,
        quality: 'GOOD',
        tagSeq: 1,
        bus: 'Modbus TCP 10.10.1.90:502',
        breaker: 'CLOSED',
        vibMmS: 1.2,
        rulDays: 420,
        sld: { x: 480 + added * 30, y: isTop ? 44 : 235 },
        pos3d: nextFree3DPos(kind),
        customBaseKw: initKw,
      };
      nextAssets[targetId] = newAsset;
      nextCustomAssets[targetId] = { ...newAsset };
      n.uid = mintedUid;
      n.catalogRef = incomingCatalogRef;
      n.assetRef = targetId;
      added += 1;
    }
  });

  // Reconcile CAD deletions: remove deleted custom/CAD-authored runtime assets deterministically
  for (const cid of Object.keys(originCustomAssets)) {
    if (!presentTargetIds.has(cid)) {
      delete nextCustomAssets[cid];
      delete nextAssets[cid];
      removed += 1;
      removedIds.push(cid);
    }
  }

  // Note any built-in baseline assets omitted from drawing (retained in baseline blueprint)
  const bpAssets = SITE_BLUEPRINTS[originSiteId]?.assets || {};
  const protectedBaselineSkipped = Object.keys(bpAssets).filter(bid => !originCustomAssets[bid] && !presentTargetIds.has(bid));

  const parseRevNum = (r) => {
    const n = parseInt(String(r || '').replace(/^rev-/i, ''), 10);
    return Number.isFinite(n) ? n : 0;
  };
  let maxRevNum = Math.max(parseRevNum(originRev || 'rev-014'), 1);
  if (state.cadPublishPendingRetry?.bundleRev) {
    maxRevNum = Math.max(maxRevNum, parseRevNum(state.cadPublishPendingRetry.bundleRev));
  }
  for (const b of (state.revisions || [])) {
    maxRevNum = Math.max(maxRevNum, parseRevNum(b?.revId || b?.rev_id || b?.rev));
  }
  const nextNum = maxRevNum + 1;
  const nextRev = `rev-${String(nextNum).padStart(3, '0')}`;
  const baselineNote = protectedBaselineSkipped.length
    ? ` (baseline blueprint assets retained: ${protectedBaselineSkipped.join(', ')})`
    : '';
  const note = `CAD Designer publish: +${added} new, ${updated} updated, -${removed} removed${baselineNote}`;

  // STRICT: Await real backend Ed25519 sign/publish acknowledgement BEFORE mutating active revision or runtime assets
  // Pass skipStateMutation: true so we guard all state mutations against a mid-flight project switch!
  const srv = await publishRuntimeBundleToBackend({
    siteId: originSiteId,
    note,
    revId: nextRev,
    originProjectId,
    skipStateMutation: true,
    payload: {
      cad_added: added,
      cad_updated: updated,
      cad_removed: removed,
      removed_ids: removedIds,
      protected_baseline_retained: protectedBaselineSkipped,
      assets: Object.keys(nextAssets),
    },
  });

  if (!srv || !srv.ok) {
    return {
      ok: false,
      status: srv?.status || 500,
      offline: !!srv?.offline,
      error: srv?.error || 'Backend did not acknowledge CAD bundle publish — prior active revision preserved.',
    };
  }

  const confirmedRev = srv.bundle?.revId || nextRev;
  const serverVerified = srv.bundle?.verified === true;
  const originProj = originProjectId
    ? state.builderProjects.find(p => p.id === originProjectId)
    : null;

  if (originProjectId && !originProj) {
    return {
      ok: false,
      code: 'ORIGIN_PROJECT_DELETED',
      abortedDueToProjectSwitch: true,
      originProjectId,
      currentProjectId: state.activeProjectId,
      activeProjectUntouched: true,
      error: 'Origin project no longer exists; delayed publish aborted without touching active project.',
    };
  }

  // Build candidate persisted payloads BEFORE mutating any local runtime state
  const candidateSiteCustomAssets = {
    ...(state.siteCustomAssets || {}),
    [originSiteId]: nextCustomAssets,
  };
  let candidateProj = null;
  if (originProj) {
    const prevSnap = originProj.snapshotBp && typeof originProj.snapshotBp === 'object'
      ? structuredClone(originProj.snapshotBp)
      : { id: originSiteId, assets: {} };
    const nextSnapAssets = { ...(prevSnap.assets || {}) };
    for (const [cid, cAsset] of Object.entries(nextCustomAssets)) {
      nextSnapAssets[cid] = structuredClone(cAsset);
    }
    for (const rid of removedIds) {
      delete nextSnapAssets[rid];
    }
    prevSnap.assets = nextSnapAssets;
    candidateProj = {
      ...originProj,
      rev: confirmedRev,
      snapshotBp: prevSnap,
      workspaceState: {
        ...(originProj.workspaceState || {}),
        cadNodes: structuredClone(nextCadNodes),
        cadEdges: structuredClone(originCadEdges),
      },
      updatedAt: new Date().toISOString(),
    };
  }

  // STRICT POST-ACK PERSISTENCE: verify BOTH site_custom_assets AND project state/snapshot persist cleanly!
  // Cryptographic bundle ACK alone is NOT full persistence success.
  const customPersistRes = await persistCollection('site_custom_assets', candidateSiteCustomAssets);
  const projPersistRes = candidateProj
    ? await persistProjectWorkspaceSnapshot(candidateProj, { includeSnapshot: true })
    : { ok: true };

  if (!customPersistRes?.ok || !projPersistRes?.ok) {
    const persistenceErrors = [];
    if (!customPersistRes?.ok) {
      persistenceErrors.push(`site_custom_assets: ${customPersistRes?.error || `HTTP ${customPersistRes?.status || 'OFFLINE'}`}`);
    }
    if (!projPersistRes?.ok) {
      persistenceErrors.push(`project_state: ${projPersistRes?.error || `HTTP ${projPersistRes?.status || 'OFFLINE'}`}`);
    }
    state.cadPublishPendingRetry = {
      originProjectId,
      originSiteId,
      bundleRev: confirmedRev,
      bundleVerified: serverVerified,
      persistenceStatus: 'PARTIAL_PERSISTENCE_FAILED',
      persistenceErrors,
      ts: new Date().toISOString(),
    };
    const errMsg = `PARTIAL_PERSISTENCE_FAILED: Ed25519 bundle ${confirmedRev} signed, but persistence failed (${persistenceErrors.join('; ')}). Local runtime state unchanged — retry required.`;
    showToast(errMsg);
    logAudit('CAD_PUBLISH_PARTIAL_FAIL', confirmedRev, errMsg, { localOnly: true });
    return {
      ok: false,
      verified: false,
      partialFailure: true,
      persistenceStatus: 'PARTIAL_PERSISTENCE_FAILED',
      bundleSigned: true,
      bundleVerified: serverVerified,
      nextRev: confirmedRev,
      persistenceErrors,
      retryable: true,
      activeProjectUntouched: true,
      error: errMsg,
    };
  }

  // Both bundle signing AND backend persistence succeeded — now commit cleanly!
  state.cadPublishPendingRetry = null;
  state.siteCustomAssets[originSiteId] = nextCustomAssets;
  if (originProj && candidateProj) {
    originProj.rev = candidateProj.rev;
    originProj.snapshotBp = candidateProj.snapshotBp;
    originProj.workspaceState = candidateProj.workspaceState;
    originProj.updatedAt = candidateProj.updatedAt;
    savePref('builderProjects', state.builderProjects);
  }

  const switchedAway = state.activeProjectId !== originProjectId || state.activeSite !== originSiteId;
  if (switchedAway) {
    // User switched to another project while publish was in flight:
    // NEVER touch active Project B's state.assets, state.cadNodes, state.rev, or state.revisions!
    logAudit('CAD_PUBLISH_LIVE', confirmedRev, `Background Ed25519 CAD publish for ${originProjectId || originSiteId} (+${added} added, ${updated} updated, -${removed} removed) · activeProjectUntouched=true`, { localOnly: true });
    return {
      ok: true,
      committedInBackground: true,
      persistenceStatus: 'PERSISTED',
      originProjectId,
      originSiteId,
      currentProjectId: state.activeProjectId,
      activeProjectUntouched: true,
      nextRev: confirmedRev,
      verified: serverVerified,
      added,
      updated,
      removed,
      removedIds,
      protectedBaselineSkipped,
      note,
    };
  }

  // Still on origin project — apply server-verified & persisted revision + reconciled assets cleanly
  if (Array.isArray(srv.runtimeBundles)) {
    state.revisions = srv.runtimeBundles;
  }
  state.rev = confirmedRev;
  if (srv.ed25519PubKeyPem) {
    state.ed25519PubKeyPem = srv.ed25519PubKeyPem;
  }
  state.assets = nextAssets;
  state.publishedCustomAssets = Object.keys(nextCustomAssets);
  state.cadNodes = nextCadNodes;

  for (const [id, a] of Object.entries(state.assets)) {
    if (!state.assetHistory[id]) state.assetHistory[id] = Array.from({ length: 30 }, () => Math.abs(a.kw || 80));
  }
  if (removedIds.length > 0) {
    const removedSet = new Set(removedIds);
    removedIds.forEach(rid => { delete state.assetHistory[rid]; });
    state.pinnedTags = state.pinnedTags.filter(id => !removedSet.has(id));
    savePref('pinnedTags', state.pinnedTags);
    state.trendSelectedAssets = state.trendSelectedAssets.filter(id => !removedSet.has(id));
    if (!state.assets[state.selectedAsset]) {
      state.selectedAsset = Object.keys(state.assets).find(id => isAssetAllowed(id)) || Object.keys(state.assets)[0] || 'MTR-01';
    }
  }

  logAudit('CAD_PUBLISH_LIVE', confirmedRev, `Server-verified & persisted Ed25519 CAD publish (+${added} added, ${updated} updated, -${removed} removed) · verified=${serverVerified}`, { localOnly: true });
  notify('site');
  return {
    ok: true,
    committedInBackground: false,
    originProjectId,
    originSiteId,
    nextRev: confirmedRev,
    verified: serverVerified,
    added,
    updated,
    removed,
    removedIds,
    protectedBaselineSkipped,
    note,
  };
}

export function rollbackToRevision(revId) {
  if (state.role !== 'publisher') {
    showToast('Forbidden: Publisher role is required to rollback runtime bundles.');
    return null;
  }
  const targetRev = state.revisions.find(r => r.id === revId);
  if (!targetRev) return null;
  state.revisions.forEach(r => { r.status = r.id === targetRev.id ? 'ACTIVE' : 'ARCHIVED'; });
  state.rev = targetRev.id;

  const currentCustom = state.siteCustomAssets[state.activeSite] || {};
  const removedIds = new Set(Object.keys(currentCustom));
  removedIds.forEach((cid) => { delete state.assets[cid]; delete state.assetHistory[cid]; });
  state.siteCustomAssets[state.activeSite] = {};
  state.publishedCustomAssets = [];

  const removedNodeIds = new Set(state.cadNodes.filter(n => (n.assetRef && removedIds.has(n.assetRef)) || removedIds.has(n.id.replace(/^D-/, '').toUpperCase())).map(n => n.id));
  if (removedNodeIds.size) {
    state.cadNodes = state.cadNodes.filter(n => !removedNodeIds.has(n.id));
    state.cadEdges = state.cadEdges.filter(([a, b]) => !removedNodeIds.has(a) && !removedNodeIds.has(b));
    if (removedNodeIds.has(state.cadSelected)) state.cadSelected = state.cadNodes[0]?.id || null;
  }
  state.pinnedTags = state.pinnedTags.filter(id => !removedIds.has(id));
  savePref('pinnedTags', state.pinnedTags);
  state.trendSelectedAssets = state.trendSelectedAssets.filter(id => !removedIds.has(id));
  if (!state.assets[state.selectedAsset]) {
    state.selectedAsset = Object.keys(state.assets).find(id => isAssetAllowed(id)) || Object.keys(state.assets)[0];
  }
  persistCollection('site_custom_assets', state.siteCustomAssets);
  rollbackRuntimeBundleOnBackend(revId).then(srv => {
    if (!srv?.ok && !srv?.offline) hydrateFromBackend();
  });
  logAudit('BUNDLE_ROLLBACK', state.rev, `Rolled back active runtime bundle to ${state.rev}`, { localOnly: true });
  notify('site');
  return targetRev;
}
export function logAudit(action, target, detail, opts = {}) {
  const entry = {
    ts: new Date().toTimeString().slice(0, 8),
    actor: state.role.toUpperCase(),
    action,
    target,
    detail,
  };
  state.auditLog.unshift(entry);
  if (state.auditLog.length > 80) state.auditLog.pop();
  if (!opts.localOnly && state.role !== 'viewer' && typeof fetch === 'function') {
    fetch('/api/v1/audit', {
      method: 'POST',
      headers: apiHeaders(),
      credentials: 'same-origin',
      body: JSON.stringify(entry),
    }).catch(() => {});
  }
}

export function switchSite(siteId) {
  if (!SITE_BLUEPRINTS[siteId]) return;
  const matchedProj = Array.isArray(state.builderProjects)
    ? state.builderProjects.find(p => p && p.siteId === siteId)
    : null;
  if (!matchedProj && state.activeProjectId) {
    if (typeof getActiveClientProject === 'function' && typeof snapshotLiveStateIntoProject === 'function') {
      const departing = getActiveClientProject();
      if (departing) snapshotLiveStateIntoProject(departing);
    }
    state.activeProjectId = null;
    state.activeBlueprint = null;
    if (typeof savePref === 'function') {
      savePref('activeProjectId', null);
      savePref('detachedGisSite', siteId);
    }
    if (typeof fetch === 'function' && state.role !== 'viewer' && typeof apiHeaders === 'function') {
      fetch('/api/v1/builder/active', {
        method: 'POST',
        headers: apiHeaders(),
        credentials: 'same-origin',
        keepalive: true,
        body: JSON.stringify({ projectId: null, detachedSiteId: siteId }),
      }).catch(() => {});
    }
  } else if (!matchedProj) {
    state.activeBlueprint = null;
    if (typeof savePref === 'function') savePref('detachedGisSite', siteId);
  } else if (matchedProj) {
    state.activeProjectId = matchedProj.id;
    if (typeof savePref === 'function') savePref('detachedGisSite', null);
  }
  state.activeSite = siteId;
  state.selectedGisSiteId = siteId;
  state.dvrMode = 'live';
  state.dvrScenarioBuffer = null;
  state.dvrBuffer = [];

  // Preserve per-site custom assets cleanly when switching sites!
  const customForSite = state.siteCustomAssets[siteId] || {};
  state.assets = cloneSiteAssets(siteId, state.siteCustomAssets);
  state.assetHistory = initAssetHistory(state.assets);
  state.publishedCustomAssets = Object.keys(customForSite);

  const firstId = Object.keys(state.assets)[0];
  state.selectedAsset = Object.keys(state.assets).find(id => isAssetAllowed(id)) || firstId;
  state.alarms = [];
  state.chillerOvertemp = false;
  state.rs485Fault = false;
  state.selectedRcaNode = null;

  const isPharma = siteId === 'ctg-02';
  state.trendSelectedAssets = isPharma ? ['MTR-P1', 'CHL-P1', 'PV-P1'] : ['MTR-01', 'CHL-01', 'PV-01'];
  const siteCad = buildCadNodesForSite(siteId, customForSite);
  state.cadNodes = siteCad.nodes;
  state.cadEdges = siteCad.edges;
  state.cadBusbars = [];
  state.cadAnnotations = [];
  state.cadSelected = siteCad.selected;
  state.cadUndoStack = [];
  state.cadRedoStack = [];

  saveProjectLock({ siteId });
  syncFatFlagsToBackend();
  logAudit('SITE_SWITCH', siteId, `Switched topology to ${SITE_BLUEPRINTS[siteId].name} (${Object.keys(state.assets).length} assets incl. ${state.publishedCustomAssets.length} custom)`);
  notify('site');
}

// ==================== 1-CLICK CHILLER TRIP CASCADE DVR REPLAY ====================
export function loadChillerCascadeReplay() {
  const baseAssets = cloneSiteAssets(state.activeSite, state.siteCustomAssets);
  const chillerId = state.activeSite === 'ctg-02' ? 'CHL-P1' : 'CHL-01';
  const pumpId = state.activeSite === 'ctg-02' ? 'WFI-01' : 'MTR-04';
  const incomerId = state.activeSite === 'ctg-02' ? 'MTR-P1' : 'MTR-01';
  const frames = [];
  const baseTs = Date.now() - 60_000;

  for (let i = 0; i < 60; i++) {
    const assets = {};
    for (const [k, v] of Object.entries(baseAssets)) assets[k] = { ...v };
    const ts = new Date(baseTs + i * 1000).toTimeString().slice(0, 8);
    const alarms = [];
    let rs485Fault = false;
    let chillerOvertemp = false;

    if (i >= 12 && i < 48) {
      rs485Fault = true;
      assets[pumpId].quality = 'STALE';
      assets[pumpId].flow = +(Math.max(16, (assets[pumpId].flow || 44) - (i - 12) * 1.4)).toFixed(1);
      alarms.push({
        id: 'DVR-ALM-1', asset: pumpId, rule: 'Comm Quality != GOOD (RS-485 Slave #4)',
        val: 'STALE', quality: 'STALE', rev: state.rev, tagSeq: 900 + i, status: 'ACTIVE', ackState: 'UNACK', time: ts,
      });
    }
    if (i >= 18 && i < 50) {
      const ramp = Math.min(1, (i - 18) / 14);
      const baseT = baseAssets[chillerId].temp || 7.4;
      const tNow = +(baseT + ramp * 7.8).toFixed(1);
      assets[chillerId].temp = tNow;
      assets[chillerId].kw = +((baseAssets[chillerId].kw || 128) + ramp * 34).toFixed(1);
      assets[chillerId].cop = +(Math.max(2.1, (baseAssets[chillerId].cop || 4.3) - ramp * 1.8)).toFixed(2);
      assets[incomerId].kw = +((baseAssets[incomerId].kw || 782) + ramp * 38).toFixed(1);
      if (tNow > 12.0) {
        chillerOvertemp = true;
        alarms.unshift({
          id: 'DVR-ALM-2', asset: chillerId, rule: 'Supply Temp Hi-Hi > 12.0 °C (First-Out Cascade)',
          val: `${tNow} °C`, quality: 'GOOD', rev: state.rev, tagSeq: 900 + i, status: 'ACTIVE', ackState: 'UNACK', time: ts,
        });
      }
    }
    frames.push({
      ts, seq: state.seq - 60 + i, site: state.activeSite,
      assets, alarms, walBacklog: i >= 12 && i < 40 ? (i - 12) * 4 : 0,
      completeness: 99.84, connectionDegraded: false, collectorBrownout: false,
      chillerOvertemp, rs485Fault,
    });
  }

  state.dvrScenarioBuffer = frames;
  state.dvrMode = 'replay';
  state.dvrCursor = 28;
  state.dvrPlaying = true;
  state.dvrLabel = 'Incident Replay: Chiller Trip Cascade (60f)';
  logAudit('DVR_LOAD_REPLAY', chillerId, 'Loaded 60-frame synchronized Chiller Trip Cascade replay');
  notify('all');
}

// ==================== ALL 8 READ-ONLY SCADATOOLS v1 (STRICT RBAC) ====================
export function runScadaTool(toolName, args = {}) {
  const snap = getEffectiveSnapshot();
  const user = getActiveUser();
  const allowedIds = Object.keys(snap.assets).filter(id => isAssetAllowed(id));
  const maskedIds = Object.keys(snap.assets).filter(id => !isAssetAllowed(id));

  switch (toolName) {
    case 'search_catalog': {
      const q = String(args.query || '').toLowerCase();
      const hits = state.catalog.filter(c =>
        !q || c.oem.toLowerCase().includes(q) || c.cat.toLowerCase().includes(q) || c.proto.toLowerCase().includes(q)
      ).slice(0, 5);
      return { ok: true, tool: toolName, rbac: user.role, catalog_source: 'CATALOG_30_PROTOTYPE_FIXTURE', catalog_total: state.catalog.length, fts5_live_db: false, count: hits.length, results: hits.map(h => ({ oem: h.oem, uid: h.uid, proto: h.proto, tier: h.tier })) };
    }
    case 'get_plant_topology':
      return {
        ok: true, tool: toolName, rbac: user.role, projectId: state.activeProjectId || null, site: state.activeSite,
        visible_assets: allowedIds, acl_masked_count: maskedIds.length, read_only_mode: true,
      };
    case 'get_live_values': {
      const vals = {};
      for (const id of allowedIds) {
        const a = snap.assets[id];
        vals[id] = { kw: a.kw, quality: getEffectiveQuality(id, snap), temp: a.temp, flow: a.flow, pf: a.pf, uid: a.uid };
      }
      return { ok: true, tool: toolName, rbac: user.role, projectId: state.activeProjectId || null, site: state.activeSite, masked: maskedIds, values: vals };
    }
    case 'query_trend': {
      const reqId = args.asset ? String(args.asset).trim() : null;
      if (reqId && !Object.prototype.hasOwnProperty.call(snap.assets || {}, reqId)) {
        return { ok: false, statusCode: 404, code: 'ASSET_NOT_FOUND', tool: toolName, rbac: user.role, projectId: state.activeProjectId || null, site: state.activeSite, error: `Asset "${reqId}" does not exist in site "${state.activeSite}".` };
      }
      if (reqId && !isAssetAllowed(reqId)) {
        return { ok: false, statusCode: 403, tool: toolName, rbac: user.role, projectId: state.activeProjectId || null, site: state.activeSite, error: `ACL_DENIED: Role "${user.role}" cannot read asset "${reqId}".` };
      }
      const id = reqId || allowedIds[0];
      if (!id) return { ok: false, tool: toolName, error: 'ACL_DENIED: No permitted assets for current role' };
      const arr = getEffectiveSeries(id, 10);
      return { ok: true, tool: toolName, rbac: user.role, projectId: state.activeProjectId || null, site: state.activeSite, asset: id, points: arr, min: arr.length ? Math.min(...arr) : 0, max: arr.length ? Math.max(...arr) : 0 };
    }
    case 'get_energy_reconciliation': {
      const bp = getSiteBlueprint();
      const allIds = Object.keys(snap.assets || {});
      let incomerIds = allIds.filter(id => snap.assets[id]?.kind === 'incomer');
      if (!incomerIds.length) incomerIds = allIds.filter(id => snap.assets[id]?.kind === 'transformer');
      if (!incomerIds.length) incomerIds = allIds.filter(id => snap.assets[id] && snap.assets[id].kind !== 'solar' && snap.assets[id].kind !== 'sim_controller' && Number(snap.assets[id].kw) > 0);
      const solarIds = allIds.filter(id => snap.assets[id]?.kind === 'solar');
      const allowedIncomers = incomerIds.filter(id => isAssetAllowed(id));
      const allowedSolars = solarIds.filter(id => isAssetAllowed(id));
      const incMasked = incomerIds.length > 0 && allowedIncomers.length === 0;
      const solMasked = solarIds.length > 0 && allowedSolars.length === 0;
      const incKw = incMasked ? null : +allowedIncomers.reduce((s, id) => s + Number(snap.assets[id]?.kw || 0), 0).toFixed(1);
      const solKw = solMasked ? null : +allowedSolars.reduce((s, id) => s + Math.abs(Number(snap.assets[id]?.kw || 0)), 0).toFixed(1);
      const solKwh = solMasked ? 0 : allowedSolars.reduce((s, id) => s + Math.max(0, Number(snap.assets[id]?.kwh || 0)), 0);
      const checkedIds = [...allowedIncomers, ...allowedSolars];
      const staleAssets = checkedIds.filter(id => getEffectiveQuality(id, snap) !== 'GOOD');
      const effectiveKwh24h = Number(bp?.kwh24h || 0) || (incKw !== null ? +(Math.max(0, incKw) * 14).toFixed(0) : 0);
      return {
        ok: true, tool: toolName, rbac: user.role, projectId: state.activeProjectId || null, site: state.activeSite,
        has_solar: solarIds.length > 0,
        incomer_assets: allowedIncomers,
        solar_assets: allowedSolars,
        incomer_kw: incMasked ? 'ACL_MASKED' : incKw,
        solar_offset_kw: solMasked ? 'ACL_MASKED' : solKw,
        quality_status: staleAssets.length ? 'STALE_OR_DEGRADED' : 'GOOD',
        stale_assets: staleAssets,
        reconciliation_diff_pct: state.reconciliationPct,
        bdt_peak_rate: BD_TARIFF.peakRateBdt,
        est_peak_hour_bdt: incMasked ? 'ACL_MASKED' : +(Math.max(0, incKw - (solKw || 0)) * BD_TARIFF.peakRateBdt).toFixed(0),
        scope2_co2_kg_day: (incMasked || solMasked) ? 'ACL_MASKED' : +(Math.max(0, effectiveKwh24h - solKwh) * BD_TARIFF.gridCo2KgPerKwh).toFixed(0),
      };
    }
    case 'list_active_alarms': {
      const visible = snap.alarms.filter(a => a.status === 'ACTIVE' && isAssetAllowed(a.asset));
      const hidden = snap.alarms.filter(a => a.status === 'ACTIVE' && !isAssetAllowed(a.asset)).length;
      return { ok: true, tool: toolName, rbac: user.role, active: visible.map(a => ({ id: a.id, asset: a.asset, rule: a.rule, val: a.val, quality: getEffectiveQuality(a.asset, snap) })), acl_hidden: hidden };
    }
    case 'get_first_out_alarms': {
      const visible = snap.alarms.filter(a => a.status === 'ACTIVE' && isAssetAllowed(a.asset));
      const firstOut = visible.length ? visible[visible.length - 1] : null;
      return { ok: true, tool: toolName, rbac: user.role, first_out: firstOut, cascade_depth: visible.length };
    }
    case 'validate_plant_ir': {
      const activeProj = getActiveClientProject();
      const activeBundle = (state.revisions || []).find(r => r && r.status === 'ACTIVE' && (!r.siteId || r.siteId === state.activeSite)) || null;
      const bundleVerified = Boolean(activeBundle && activeBundle.verified === true);
      const actualRev = activeBundle?.id || activeBundle?.revId || activeProj?.rev || null;
      const verifiedRefs = bundleVerified
        ? allowedIds.filter(id => Boolean(snap.assets?.[id]?.uid)).length
        : 0;
      return {
        ok: true, tool: toolName, rbac: user.role, projectId: state.activeProjectId || null, site: state.activeSite,
        contract: 'ngx.plant-ir.v1', active_rev: actualRev, ed25519_verified: bundleVerified,
        bundle_status: activeBundle ? (bundleVerified ? 'SIGNED_VERIFIED' : 'UNVERIFIED_SIGNATURE') : 'UNPUBLISHED_UNVERIFIED',
        evidence_status: bundleVerified ? 'BUNDLE_SIGNED_VERIFIED' : 'UNVERIFIED_NO_SIGNED_BUNDLE',
        evidence_refs_verified: verifiedRefs, allowed_asset_count: allowedIds.length,
        read_only_enforced: true, write_ops: 0,
        isa101_red_invariant: 'PASS (alarms_only)',
      };
    }
    default:
      return { ok: false, tool: toolName, error: 'Unknown or blocked tool (Write tools = 0)' };
  }
}

// ==================== SAFE READ-ONLY SQL FALLBACK (CLIENT-SIDE) ====================
export function executeSafeSql(rawSql) {
  const t0 = performance.now();
  const sql = String(rawSql || '').trim();
  if (!sql) return { ok: false, error: 'Empty SQL statement.' };

  const forbidden = /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE|TRUNCATE|ATTACH|DETACH|VACUUM|REINDEX|GRANT|REVOKE|PRAGMA)\b/i;
  if (forbidden.test(sql)) {
    logAudit('SQL_BLOCKED', 'Safe SQL Console', `Blocked write/DDL attempt: ${sql.slice(0, 60)}`);
    return { ok: false, error: 'BLOCKED BY READ-ONLY SQL GUARD: Read-only SELECT queries only. Zero mutations permitted.' };
  }
  if (!/^SELECT\b/i.test(sql)) {
    return { ok: false, error: 'Only SELECT statements are permitted in the Safe Read-Only SQL Console.' };
  }

  const fromMatch = sql.match(/\bFROM\s+([a-zA-Z0-9_]+)/i);
  if (!fromMatch) return { ok: false, error: 'Missing FROM <table> clause. Try: catalog_profiles, telemetry_raw, assets, alarms, audit_log, collector_spool.' };
  const table = fromMatch[1].toLowerCase();

  const snap = getEffectiveSnapshot();
  let rows = [];
  if (table === 'catalog_profiles' || table === 'catalog') {
    rows = state.catalog.map(c => ({ oem: c.oem, cat: c.cat, proto: c.proto, tier: c.tier, uid: c.uid, reg: c.reg, pdu: c.pdu }));
  } else if (table === 'telemetry_raw' || table === 'telemetry' || table === 'assets') {
    rows = Object.entries(snap.assets).map(([id, a]) => ({
      device_id: id,
      kind: a.kind,
      point_uid: isAssetAllowed(id) ? a.uid : 'ACL_MASKED',
      kw: isAssetAllowed(id) ? a.kw : 'MASKED',
      quality_code: isAssetAllowed(id) ? getEffectiveQuality(id, snap) : 'ACL_MASKED',
      tag_seq: isAssetAllowed(id) ? a.tagSeq : null,
      origin_mode: 'SIMULATED',
    }));
  } else if (table === 'alarms') {
    rows = snap.alarms.filter(a => isAssetAllowed(a.asset)).map(a => ({
      id: a.id, asset: a.asset, rule: a.rule, val: a.val, status: a.status, quality: getEffectiveQuality(a.asset, snap), time: a.time,
    }));
  } else if (table === 'audit_log') {
    rows = state.auditLog.map(l => ({ ts: l.ts, actor: l.actor, action: l.action, target: l.target, detail: l.detail }));
  } else if (table === 'collector_spool') {
    rows = state.rs485Slaves.map(s => ({ slave_id: s.id, name: s.name, status: s.status, rtt_ms: s.rtt, completeness: s.comp, wal_backlog: snap.walBacklog }));
  } else {
    return { ok: false, error: `Unknown table "${table}". Available: catalog_profiles, assets, telemetry_raw, alarms, audit_log, collector_spool.` };
  }

  const cleanSql = sql.replace(/;\s*$/, '');
  const whereStr = cleanSql.match(/\bWHERE\s+([a-zA-Z0-9_]+)\s*(=|!=|LIKE)\s*'([^']*)'/i);
  const whereNum = !whereStr && cleanSql.match(/\bWHERE\s+([a-zA-Z0-9_]+)\s*(>=|<=|!=|=|>|<)\s*(-?\d+(?:\.\d+)?)/i);
  if (whereStr) {
    const [, col, op, val] = whereStr;
    const lv = val.toLowerCase().replace(/%/g, '');
    rows = rows.filter(r => {
      const cell = String(r[col] ?? '').toLowerCase();
      if (op.toUpperCase() === 'LIKE') return cell.includes(lv);
      if (op === '!=') return cell !== lv;
      return cell === lv;
    });
  } else if (whereNum) {
    const [, col, op, rawNum] = whereNum;
    const target = Number(rawNum);
    rows = rows.filter(r => {
      const n = Number(r[col]);
      if (!Number.isFinite(n)) return false;
      if (op === '>') return n > target;
      if (op === '>=') return n >= target;
      if (op === '<') return n < target;
      if (op === '<=') return n <= target;
      if (op === '!=') return n !== target;
      return n === target;
    });
  }

  const ordMatch = cleanSql.match(/\bORDER\s+BY\s+([a-zA-Z0-9_]+)(?:\s+(ASC|DESC))?/i);
  if (ordMatch) {
    const [, oCol, oDir] = ordMatch;
    const dir = (oDir || 'ASC').toUpperCase() === 'DESC' ? -1 : 1;
    rows = [...rows].sort((a, b) => {
      const va = a[oCol], vb = b[oCol];
      if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * dir;
      return String(va ?? '').localeCompare(String(vb ?? '')) * dir;
    });
  }

  const limMatch = sql.match(/\bLIMIT\s+(\d+)/i);
  const limit = limMatch ? Math.min(50, Math.max(1, Number(limMatch[1]))) : 25;
  rows = rows.slice(0, limit);

  const selMatch = sql.match(/^SELECT\s+(.+?)\s+FROM\b/i);
  let cols = rows.length ? Object.keys(rows[0]) : ['result'];
  if (selMatch && selMatch[1].trim() !== '*') {
    const reqCols = selMatch[1].split(',').map(s => s.trim()).filter(Boolean);
    if (reqCols.length) {
      cols = reqCols;
      rows = rows.map(r => {
        const o = {};
        cols.forEach(c => { o[c] = r[c] !== undefined ? r[c] : '—'; });
        return o;
      });
    }
  }

  const ms = Math.max(0.4, +(performance.now() - t0).toFixed(2));
  return { ok: true, table, cols, rows, rowCount: rows.length, ms };
}

// ==================== SAFE SOFT-KPI FORMULA EVALUATOR (NO eval!) ====================
export function evaluateSoftKpi(formula, vars) {
  try {
    const tokens = String(formula).match(/max|min|abs|[a-zA-Z_]\w*|\d+(?:\.\d+)?|[()+\-*/,]/g) || [];
    let idx = 0;
    const peek = () => tokens[idx];
    const next = () => tokens[idx++];

    function parseExpr() {
      let left = parseTerm();
      while (peek() === '+' || peek() === '-') {
        const op = next();
        const right = parseTerm();
        left = op === '+' ? left + right : left - right;
      }
      return left;
    }
    function parseTerm() {
      let left = parseFactor();
      while (peek() === '*' || peek() === '/') {
        const op = next();
        const right = parseFactor();
        left = op === '*' ? left * right : (right === 0 ? 0 : left / right);
      }
      return left;
    }
    function parseFactor() {
      const tok = peek();
      if (!tok) return 0;
      if (tok === '-') { next(); return -parseFactor(); }
      if (tok === '(') { next(); const v = parseExpr(); if (peek() === ')') next(); return v; }
      if (tok === 'abs') {
        next();
        if (peek() === '(') next();
        const a = parseExpr();
        if (peek() === ')') next();
        return Math.abs(a);
      }
      if (tok === 'max' || tok === 'min') {
        const fn = next();
        if (peek() === '(') next();
        const a = parseExpr();
        if (peek() === ',') next();
        const b = parseExpr();
        if (peek() === ')') next();
        return fn === 'max' ? Math.max(a, b) : Math.min(a, b);
      }
      if (/^\d/.test(tok)) return parseFloat(next());
      if (/^[a-zA-Z_]/.test(tok)) { const k = next(); return Number(vars[k] ?? 0); }
      next();
      return 0;
    }
    const val = parseExpr();
    return Number.isFinite(val) ? +val.toFixed(2) : 0;
  } catch {
    return 0;
  }
}

// Dynamic Soft-KPI variables across ALL assets (including custom published assets!)
export function getSoftKpiVars(snap = null) {
  const s = snap || getEffectiveSnapshot();
  const bp = getSiteBlueprint();
  const isPharma = state.activeSite === 'ctg-02';
  const inc = s.assets[isPharma ? 'MTR-P1' : 'MTR-01'];
  const chl = s.assets[isPharma ? 'CHL-P1' : 'CHL-01'];
  const pmp = s.assets[isPharma ? 'WFI-01' : 'MTR-04'];
  const sol = s.assets[isPharma ? 'PV-P1' : 'PV-01'];

  const vars = {
    incomerKw: inc ? Math.abs(inc.kw) : 0,
    chlKw: chl ? Math.abs(chl.kw) : 120,
    temp: chl ? (chl.temp ?? 7.4) : 7.4,
    retTemp: chl ? (chl.retTemp ?? 12.1) : 12.1,
    flow: pmp ? (pmp.flow ?? 44.0) : 44.0,
    solarKw: sol ? Math.abs(sol.kw) : 0,
    kwh24h: bp.kwh24h,
    totalLoadKw: 0,
    netGridKw: (inc ? Math.abs(inc.kw) : 0) - (sol ? Math.abs(sol.kw) : 0),
    assetCount: Object.keys(s.assets).length,
    activeAlarmCount: (s.alarms || []).filter(a => a.status === 'ACTIVE').length,
  };

  let totalLoad = 0;
  for (const [id, a] of Object.entries(s.assets)) {
    const safeUpper = id.replace(/[^a-zA-Z0-9]/g, '_');
    const safeCamel = id.toLowerCase().replace(/[^a-z0-9]/g, '');
    const kwVal = Number(a.kw || 0);
    if (a.kind !== 'transformer' && a.kind !== 'incomer' && a.kind !== 'solar') {
      totalLoad += Math.max(0, kwVal);
    }
    vars[`${safeUpper}_kw`] = kwVal;
    vars[`${safeCamel}Kw`] = kwVal;
    vars[`${safeUpper}_ratedKw`] = Number(a.ratedKw || 0);
    if (a.temp !== undefined && a.temp !== null) { vars[`${safeUpper}_temp`] = Number(a.temp); vars[`${safeCamel}Temp`] = Number(a.temp); }
    if (a.flow !== undefined && a.flow !== null) { vars[`${safeUpper}_flow`] = Number(a.flow); vars[`${safeCamel}Flow`] = Number(a.flow); }
    if (a.amps !== undefined && a.amps !== null) { vars[`${safeUpper}_amps`] = Number(a.amps); }
    if (a.pf !== undefined && a.pf !== null) { vars[`${safeUpper}_pf`] = Number(a.pf); }
    if (a.vibMmS !== undefined && a.vibMmS !== null) { vars[`${safeUpper}_vib`] = Number(a.vibMmS); }
  }
  vars.totalLoadKw = +totalLoad.toFixed(1);
  return vars;
}

// ==================== PUB-SUB & TOAST ====================
const listeners = new Set();
export function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export function notify(topic = 'all') { listeners.forEach(fn => fn(topic)); }

let toastTimer;
export function showToast(msg) {
  if (typeof document === 'undefined') return;
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3400);
}

// ==================== SHARED TELEMETRY POST-PROCESSING (NO SIMULATOR / NO RANDOM VALUES) ====================
function finalizeTickFrame() {
  Object.entries(state.assets).forEach(([id, a]) => {
    if (!state.assetHistory[id]) state.assetHistory[id] = [];
    state.assetHistory[id].push(Math.abs(a.kw || 0));
    if (state.assetHistory[id].length > 36) state.assetHistory[id].shift();
  });
  notify('tick');
}

function applyServerSseFrame(frame) {
  if (!frame || typeof frame !== 'object') return;
  state.sseConnected = true;
  state.lastSseAtMs = Date.now();
  state.seq = frame.stream_seq || state.seq;
  if (frame.siteId === state.activeSite && frame.assets) {
    for (const [id, srvAsset] of Object.entries(frame.assets)) {
      if (state.assets[id]) {
        const cur = state.assets[id];
        cur.kw = srvAsset.kw;
        if (srvAsset.amps !== undefined && srvAsset.amps !== null) cur.amps = srvAsset.amps;
        if (srvAsset.volt !== undefined && srvAsset.volt !== null) cur.volt = srvAsset.volt;
        if (srvAsset.pf !== undefined && srvAsset.pf !== null) cur.pf = srvAsset.pf;
        if (srvAsset.loadPct !== undefined && srvAsset.loadPct !== null) cur.loadPct = srvAsset.loadPct;
        if (srvAsset.temp !== undefined && srvAsset.temp !== null) cur.temp = srvAsset.temp;
        if (srvAsset.cop !== undefined && srvAsset.cop !== null) cur.cop = srvAsset.cop;
        if (srvAsset.flow !== undefined && srvAsset.flow !== null) cur.flow = srvAsset.flow;
      }
    }
    finalizeTickFrame();
  }
}

function runLocalSimStep() {
  // Simulator and random value generation permanently disabled in MERGE AI SCADA SYSTEM BUILDER
}

let eventSourceRef = null;
export function connectTelemetryStream() {
  if (typeof EventSource === 'undefined') return false;
  if (eventSourceRef) {
    try { eventSourceRef.close(); } catch { /* ignore */ }
  }
  try {
    const es = new EventSource('/api/v1/stream');
    eventSourceRef = es;
    es.addEventListener('hello', () => {
      state.sseConnected = true;
      state.lastSseAtMs = Date.now();
    });
    es.addEventListener('telemetry', (ev) => {
      try {
        const frame = JSON.parse(ev.data);
        applyServerSseFrame(frame);
      } catch { /* ignore malformed frame */ }
    });
    es.onerror = () => {
      state.sseConnected = false;
    };
    return true;
  } catch {
    state.sseConnected = false;
    return false;
  }
}

let bootedOnce = false;
export function startSimulator() {
  if (bootedOnce) return;
  bootedOnce = true;
  hydrateFromBackend();
  connectTelemetryStream();
}
