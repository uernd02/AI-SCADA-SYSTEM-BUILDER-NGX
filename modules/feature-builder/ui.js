// MERGE AI SCADA SYSTEM BUILDER — Modular Feature Builder (Siemens TIA Portal / WinCC RT Professional UI)
// Supports 3 focused sub-section modes via ctx.focusFeatureId:
//   Mode A — Individual Feature Sub-Section (single feature enable, policy/rules, feature-wise tag selection)
//   Mode B — Feature Matrix & Preflight (all features table, presets/AI diff, preflight gate, archived builds)
//   Mode C — Tag Unlock Keys (Offline Ed25519 Tag Unlock Key Generator & Grant Audit Trail)
// Zero dummy/hardcoded devices or tags — everything comes strictly from the active project.
// Zero emojis — crisp 14px-16px technical line-art SVG icons from ../../js/wincc-icons.js.

import { winccIcon } from '../../js/wincc-icons.js';
import { renderStartupViewPicker } from '../startup-view/presentation/startupViewPicker.js';
import { normalizeStartupViewConfig } from '../startup-view/domain/startupViewContract.js';
import {
  attachHorizontalSplitter,
  createSplitterStorageAdapter,
} from '../workspace-splitter/index.js';
import {
  DEFAULT_BOTTOM_PANEL_HEIGHT,
  MIN_BOTTOM_PANEL_HEIGHT,
  MIN_PREVIEW_HEIGHT,
  getBottomPanelTabs,
  resolveActiveBottomTab,
  resolvePreviewSpec,
  normalizeExportMode,
  normalizePreviewTheme,
} from './domain/featureWorkspaceLayout.js';
import { createRuntimePreviewHost } from './application/runtimePreviewHost.js';
import {
  ensureRuntimePreviewFrameStyles,
  renderRuntimePreviewFrameHtml,
  updateRuntimePreviewFrameState,
  wireRuntimePreviewFrame,
} from './presentation/runtimePreviewFrame.js';
import {
  ensureExportDropdownStyles,
  renderExportDropdownHtml,
  updateExportDropdownState,
  wireExportDropdown,
} from './presentation/exportDropdown.js';

const paneStates = new WeakMap();
const pendingDrafts = new Map();

const NUMERIC_TYPES = new Set(['uint16', 'int16', 'uint32', 'int32', 'float32', 'float64', 'number']);
const ALARM_OPERATORS = ['>', '>=', '<', '<=', '==', '!='];
const ALARM_PRIORITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];

const FEATURE_TAG_TABS = [
  { id: 'real-time-overview', label: 'Real-Time Overview', short: 'Overview' },
  { id: 'alarms', label: 'Alarms', short: 'Alarms' },
  { id: 'historian', label: 'Historian', short: 'Historian' },
  { id: 'trends', label: 'Trends', short: 'Trends' },
  { id: 'reports', label: 'Reports', short: 'Reports' },
  { id: 'tag-list', label: 'Tag List', short: 'Tag List' },
  { id: 'scheduler', label: 'Scheduler', short: 'Scheduler' },
  { id: 'recipes', label: 'Recipes', short: 'Recipes' },
  { id: 'ask-ai', label: 'Ask AI', short: 'Ask AI' },
];

const FEATURE_SUBSECTIONS = Object.freeze({
  'real-time-overview': {
    id: 'real-time-overview',
    label: 'Real-Time Overview',
    short: 'Overview',
    icon: 'feature-overview',
    hasTags: true,
    group: 'Visualization',
    description: 'Live plant telemetry dashboard displaying real-time device status, KPIs, and live tag values.',
  },
  'tag-list': {
    id: 'tag-list',
    label: 'Tag List',
    short: 'Tag List',
    icon: 'feature-tag-list',
    hasTags: true,
    group: 'Engineering',
    description: 'Tabular live tag monitor with engineering units, quality flags, and authorized write controls.',
  },
  alarms: {
    id: 'alarms',
    label: 'Alarms',
    short: 'Alarms',
    icon: 'feature-alarms',
    hasTags: true,
    group: 'Alarming (ISA-18.2)',
    description: 'Threshold and boolean fault evaluation engine with priorities, deadbands, delays, and acknowledgement.',
  },
  historian: {
    id: 'historian',
    label: 'Historian',
    short: 'Historian',
    icon: 'feature-historian',
    hasTags: true,
    group: 'Time-Series Storage',
    description: 'Local SQLite time-series archival engine with sampling interval, COV deadband, and retention policy.',
  },
  trends: {
    id: 'trends',
    label: 'Trends',
    short: 'Trends',
    icon: 'feature-trends',
    hasTags: true,
    group: 'Analytics',
    description: 'Interactive multi-pen historical and live curve viewer backed by the Historian time-series database.',
  },
  reports: {
    id: 'reports',
    label: 'Reports',
    short: 'Reports',
    icon: 'feature-reports',
    hasTags: true,
    group: 'Reporting',
    description: 'Scheduled daily/shift and on-demand CSV/HTML engineering telemetry and alarm reports.',
  },
  'event-log': {
    id: 'event-log',
    label: 'Event Log',
    short: 'Event Log',
    icon: 'feature-event-log',
    hasTags: false,
    group: 'Audit & Compliance',
    description: 'Immutable SQLite operator and system audit trail capturing writes, acknowledgements, and revisions.',
  },
  scheduler: {
    id: 'scheduler',
    label: 'Scheduler',
    short: 'Scheduler',
    icon: 'feature-scheduler',
    hasTags: true,
    group: 'Automation',
    description: 'Time-based automated setpoint and control command schedules bound to writable project tags.',
  },
  recipes: {
    id: 'recipes',
    label: 'Recipes',
    short: 'Recipes',
    icon: 'feature-recipes',
    hasTags: true,
    group: 'Batch Control',
    description: 'Parameterized recipe sets and batch setpoint downloads bound to writable project tags.',
  },
  'ask-ai': {
    id: 'ask-ai',
    label: 'Ask AI',
    short: 'Ask AI',
    icon: 'feature-ask-ai',
    hasTags: true,
    group: 'AI Assistant',
    description: 'Read-only plant diagnostics and telemetry Q&A assistant scoped strictly to authorized tags.',
  },
  redundancy: {
    id: 'redundancy',
    label: 'Redundancy (HA)',
    short: 'Redundancy',
    icon: 'redundancy',
    hasTags: false,
    group: 'High Availability',
    description: 'N-node High Availability, Hot/Warm Standby failover, Active-Active deterministic device sharding, quorum witness fencing, and Store-and-Forward resilience.',
  },
  'design-studio': {
    id: 'design-studio',
    label: 'Design (2D / 3D Studio)',
    title: 'Design (2D / 3D Studio)',
    short: 'Design Studio',
    icon: 'feature-design',
    hasTags: false,
    group: 'HMI & Digital Twin',
    description: 'Interactive 2D P&ID / HMI canvas and 3D Digital Twin runtime visualization with configurable view mode (2D, 3D, or 2D + 3D).',
  },
});

const INDIVIDUAL_FEATURE_IDS = new Set(Object.keys(FEATURE_SUBSECTIONS));

function normalizeFocusFeatureId(raw) {
  const val = String(raw || '').trim();
  if (val === 'unlock') return 'unlock';
  if (INDIVIDUAL_FEATURE_IDS.has(val)) return val;
  return 'overview-matrix';
}

function escHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDateTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function slugId(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 42) || 'rule';
}

function deepClone(obj) {
  try {
    return JSON.parse(JSON.stringify(obj));
  } catch {
    return {};
  }
}

function getMappingsSignature(mappings) {
  if (!Array.isArray(mappings)) return '0:';
  const tags = mappings
    .filter((m) => m && typeof m.tag === 'string' && m.tag.trim())
    .map((m) => `${m.tag.trim()}|${m.deviceId || ''}|${m.type || ''}|${m.access || ''}|${m.writeEnabled ? 1 : 0}`)
    .sort();
  return `${tags.length}:${tags.join(',')}`;
}

function isNumericMapping(m) {
  return Boolean(m && NUMERIC_TYPES.has(String(m.type || '').toLowerCase()));
}

function isBooleanMapping(m) {
  const t = String(m?.type || '').toLowerCase();
  return t === 'boolean' || t === 'bool';
}

function isWritableMapping(m) {
  return Boolean(m && (m.writeEnabled === true || m.access === 'write' || m.access === 'read-write' || m.access === 'readwrite'));
}

function getMappingAccessBadge(m) {
  if (!m) return 'R';
  if (m.access === 'write') return 'W';
  if (isWritableMapping(m)) return 'RW';
  return 'R';
}

function filterEligibleMappings(featureId, mappings) {
  const fid = String(featureId || '').trim();
  const list = Array.isArray(mappings) ? mappings : [];
  const seen = new Set();
  const registered = [];
  for (const m of list) {
    if (!m || typeof m !== 'object' || typeof m.tag !== 'string') continue;
    const tag = m.tag.trim();
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    registered.push(m);
  }
  if (fid === 'scheduler' || fid === 'recipes') {
    return registered.filter((m) => isWritableMapping(m));
  }
  if (fid === 'trends') {
    return registered.filter((m) => !['string'].includes(String(m.type || '').trim().toLowerCase()));
  }
  return registered;
}

function normalizeDesignStudioViewMode(raw) {
  const v = String(raw || '').trim().toLowerCase();
  if (v === '2d' || v === '3d' || v === 'both') return v;
  if (v === 'split') return 'both';
  return 'both';
}

function formatDesignStudioModeLabel(viewMode, style = 'long') {
  const mode = normalizeDesignStudioViewMode(viewMode);
  if (style === 'badge') {
    if (mode === '2d') return '2D';
    if (mode === '3d') return '3D';
    return '2D + 3D';
  }
  if (mode === '2d') return '2D Only';
  if (mode === '3d') return '3D Only';
  return '2D + 3D';
}

function normalizeAskAiDbEngine(raw) {
  const v = String(raw || '').trim().toLowerCase();
  if (v === 'postgres' || v === 'postgresql' || v === 'pg') return 'postgres';
  return 'sqlite';
}

function formatAskAiDbEngineLabel(dbEngine, style = 'long') {
  const engine = normalizeAskAiDbEngine(dbEngine);
  if (style === 'badge') {
    return engine === 'postgres' ? 'PostgreSQL' : 'SQLite';
  }
  if (style === 'short') {
    return engine === 'postgres' ? 'PostgreSQL 16' : 'SQLite (Local)';
  }
  return engine === 'postgres'
    ? 'PostgreSQL 16 (Enterprise Server)'
    : 'SQLite (Local PC · Zero Setup)';
}

function ensureConfigShape(cfg) {
  const safe = cfg && typeof cfg === 'object' ? cfg : {};
  if (!safe.modules || typeof safe.modules !== 'object') safe.modules = {};
  if (!safe.historian || typeof safe.historian !== 'object') {
    safe.historian = { intervalMs: 5000, covDeadband: 0, retentionDays: 90, tags: 'ALL_NUMERIC' };
  }
  if (!safe.alarms || typeof safe.alarms !== 'object') safe.alarms = { rules: [] };
  if (!Array.isArray(safe.alarms.rules)) safe.alarms.rules = [];
  if (!safe.trends || typeof safe.trends !== 'object') safe.trends = { defaultRange: '1h' };
  if (!safe.reports || typeof safe.reports !== 'object') safe.reports = { dailyEnabled: true };
  const askRaw = safe.askAi && typeof safe.askAi === 'object' ? safe.askAi : {};
  safe.askAi = {
    ...askRaw,
    enabled: safe.modules['ask-ai'] === true,
    dbEngine: normalizeAskAiDbEngine(askRaw.dbEngine ?? askRaw.databaseEngine),
  };
  const dsRaw = safe.designStudio && typeof safe.designStudio === 'object' ? safe.designStudio : {};
  safe.designStudio = {
    ...dsRaw,
    enabled: safe.modules['design-studio'] === true,
    viewMode: normalizeDesignStudioViewMode(dsRaw.viewMode),
  };
  // Preserve and normalize client runtime startup view configuration without mixing business logic here.
  safe.startupView = normalizeStartupViewConfig(safe.startupView);
  return safe;
}

function stripRedundancyForDiff(cfg) {
  const clone = deepClone(ensureConfigShape(cfg || {}));
  delete clone.redundancy;
  if (clone.modules && typeof clone.modules === 'object') {
    delete clone.modules.redundancy;
  }
  return clone;
}

function didOnlyRedundancyChange(prevCfg, nextCfg) {
  try {
    return JSON.stringify(stripRedundancyForDiff(prevCfg)) === JSON.stringify(stripRedundancyForDiff(nextCfg));
  } catch {
    return false;
  }
}

function ensureScopedStyles(pane) {
  ensureRuntimePreviewFrameStyles(pane);
  ensureExportDropdownStyles(pane);
  if (pane.querySelector('style[data-fb-style]')) return;
  const style = document.createElement('style');
  style.setAttribute('data-fb-style', '1');
  style.textContent = `
    .fb-root {
      display: flex;
      flex-direction: column;
      gap: 8px;
      min-width: 0;
      padding-bottom: 10px;
      font-family: "Segoe UI", Tahoma, Arial, sans-serif;
      font-size: 11.5px;
      color: #1b222c;
    }
    .fb-mono {
      font-family: Consolas, "Courier New", monospace;
    }
    .fb-subbar {
      border: 1px solid #8f9cad;
      background: linear-gradient(180deg, #eef1f6 0%, #dce3ed 100%);
      border-radius: 1px;
    }
    .fb-subbar-title {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      font-weight: 700;
      color: #1d242e;
    }
    .fb-sep {
      width: 1px;
      height: 16px;
      background: #a4afbe;
      margin: 0 4px;
      flex-shrink: 0;
    }
    .fb-enable-toggle {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      height: 22px;
      padding: 0 8px;
      background: #ffffff;
      border: 1px solid #8f9cad;
      border-radius: 1px;
      font-size: 11px;
      font-weight: 600;
      color: #1b222c;
      cursor: pointer;
      user-select: none;
    }
    .fb-enable-toggle.is-on {
      background: #e6f4ea;
      border-color: #7ec495;
      color: #175c2f;
    }
    .fb-enable-toggle input[type="checkbox"] {
      margin: 0;
      accent-color: #2d5991;
      cursor: pointer;
    }
    .fb-field-lbl {
      display: block;
      font-size: 10.5px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.03em;
      color: #364252;
      margin-bottom: 3px;
    }
    .fb-muted {
      color: #596678;
      font-size: 11px;
    }
    .fb-presets-strip {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      padding: 6px 8px;
      background: #f4f6f9;
      border: 1px solid #a4afbe;
      border-radius: 1px;
    }
    .fb-presets-bar {
      display: flex;
      align-items: center;
      gap: 4px;
      flex-wrap: wrap;
    }
    .fb-ai-bar {
      display: flex;
      align-items: center;
      gap: 4px;
      flex: 1 1 320px;
      min-width: 240px;
      justify-content: flex-end;
    }
    .fb-ai-input {
      flex: 1 1 180px;
      min-width: 140px;
    }
    .fb-ai-mode {
      width: auto !important;
      min-width: 92px;
    }
    .fb-diff-card {
      background: #eff5fc;
      border: 1px solid #76a3d8;
      border-left: 3px solid #2d5991;
      border-radius: 1px;
      padding: 8px 10px;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .fb-hist-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 8px;
    }
    @media (max-width: 820px) {
      .fb-hist-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    }
    .fb-tag-picker {
      max-height: 150px;
      overflow: auto;
      border: 1px solid #a4afbe;
      background: #f8fafc;
      padding: 6px;
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(195px, 1fr));
      gap: 4px;
      margin-top: 6px;
    }
    .fb-tag-opt {
      display: flex;
      align-items: center;
      gap: 5px;
      font-size: 11px;
      color: #1b222c;
      padding: 2px 4px;
      cursor: pointer;
    }
    .fb-tag-opt:hover {
      background: #eaf2fb;
    }
    .fb-dev-bulk-wrap {
      max-height: 155px;
      overflow: auto;
      border: 1px solid #c2cbd7;
      margin-bottom: 8px;
    }
    .fb-rules-wrap {
      max-height: 250px;
      overflow: auto;
      border: 1px solid #a4afbe;
      background: #ffffff;
    }
    .fb-rules-wrap .tia-grid,
    .fb-table-scroll .tia-grid,
    .fb-dev-bulk-wrap .tia-grid,
    .fb-unlock-table-wrap .tia-grid {
      border: none;
    }
    .fb-rules-wrap thead th,
    .fb-table-scroll thead th,
    .fb-unlock-table-wrap thead th {
      position: sticky;
      top: 0;
      z-index: 2;
    }
    .fb-ftag-controls {
      display: flex;
      align-items: center;
      gap: 5px;
      flex-wrap: wrap;
      margin-bottom: 6px;
    }
    .fb-search-wrap {
      position: relative;
      display: inline-flex;
      align-items: center;
      flex: 1 1 200px;
      min-width: 160px;
    }
    .fb-search-wrap .fb-search-ico {
      position: absolute;
      left: 6px;
      color: #596678;
      pointer-events: none;
      display: inline-flex;
    }
    .fb-search-wrap .tia-input {
      padding-left: 22px;
    }
    .fb-dev-sel {
      width: auto !important;
      min-width: 145px;
      max-width: 220px;
    }
    .fb-table-scroll {
      max-height: 360px;
      overflow: auto;
      border: 1px solid #a4afbe;
      background: #ffffff;
    }
    .fb-ftag-row-disabled {
      color: #6d7888;
      background: #f8f9fb;
    }
    .fb-ftag-row-disabled td {
      color: #6d7888;
    }
    .fb-preflight-metrics {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 6px;
      margin-bottom: 8px;
    }
    @media (max-width: 780px) {
      .fb-preflight-metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    }
    .fb-metric-box {
      padding: 6px 8px;
      border: 1px solid #c2cbd7;
      background: #f4f6f9;
      border-radius: 1px;
    }
    .fb-metric-k {
      font-size: 9.5px;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: #4f5e71;
      font-weight: 700;
    }
    .fb-metric-v {
      font-size: 13px;
      font-weight: 700;
      color: #1b222c;
      margin-top: 2px;
    }
    .fb-gate-list {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .fb-gate-list .tia-alert-banner {
      margin-bottom: 0;
    }
    .fb-builds-block {
      margin-top: 10px;
      padding-top: 8px;
      border-top: 1px solid #c8d0dc;
    }
    .fb-action-bar {
      position: sticky;
      bottom: 0;
      z-index: 20;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
      padding: 7px 10px;
      background: linear-gradient(180deg, #eef1f6 0%, #d9e0ea 100%);
      border: 1px solid #8c97a8;
      border-radius: 1px;
      box-shadow: 0 -2px 8px rgba(27, 34, 44, 0.08);
    }
    .fb-export-opts {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
      font-size: 11px;
      color: #1b222c;
    }
    .fb-radio-lbl {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      cursor: pointer;
      font-weight: 500;
      user-select: none;
    }
    .fb-radio-lbl input {
      margin: 0;
      accent-color: #2d5991;
    }
    .fb-footer-btns {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .fb-toolbar-hint {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      font-size: 10.5px;
      color: #4f5e71;
    }
    .fb-unlock-table-wrap {
      max-height: 340px;
      overflow: auto;
      border: 1px solid #a4afbe;
      background: #ffffff;
    }
    .fb-unlock-source-pills {
      display: flex;
      align-items: center;
      gap: 4px;
      flex-wrap: wrap;
      margin-bottom: 6px;
    }
    .fb-unlock-pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      height: 22px;
      padding: 0 8px;
      border: 1px solid #a4afbe;
      border-radius: 1px;
      background: #f4f6f9;
      color: #2c3847;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
      user-select: none;
    }
    .fb-unlock-pill:hover {
      border-color: #3366aa;
      background: #eaf2fb;
      color: #163761;
    }
    .fb-unlock-pill.active {
      border-color: #2d5991;
      background: #2d5991;
      color: #ffffff;
    }
    .fb-unlock-pill-cnt {
      font-family: Consolas, "Courier New", monospace;
      font-size: 10px;
      padding: 0 4px;
      border-radius: 1px;
      background: rgba(27, 34, 44, 0.08);
    }
    .fb-unlock-pill.active .fb-unlock-pill-cnt {
      background: rgba(255, 255, 255, 0.22);
      color: #ffffff;
    }
    .fb-unlock-row-catalog {
      background: #fbfcfe;
    }
    .fb-unlock-meta-line {
      display: flex;
      align-items: center;
      gap: 5px;
      flex-wrap: wrap;
      margin-top: 2px;
      font-size: 10px;
      color: #596678;
    }
    .fb-unlock-feat-list {
      display: flex;
      align-items: center;
      gap: 4px;
      flex-wrap: wrap;
    }
    .fb-unlock-feat-opt {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 2px 6px;
      border-radius: 1px;
      border: 1px solid #a4afbe;
      background: #f4f6f9;
      font-size: 10.5px;
      color: #1b222c;
      cursor: pointer;
      user-select: none;
    }
    .fb-unlock-feat-opt:hover {
      border-color: #3366aa;
      background: #eaf2fb;
    }
    .fb-unlock-feat-opt.checked {
      border-color: #2d5991;
      background: #cde1f8;
      color: #0f294a;
      font-weight: 600;
    }
    .fb-unlock-feat-on {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      padding: 2px 6px;
      border-radius: 1px;
      border: 1px solid #7ec495;
      background: #e6f4ea;
      font-size: 10px;
      color: #1f7a3e;
      font-weight: 600;
    }
    .fb-unlock-form-grid {
      display: grid;
      grid-template-columns: minmax(150px, 1fr) minmax(220px, 1.8fr) auto;
      gap: 8px;
      align-items: end;
      margin-top: 8px;
      padding-top: 8px;
      border-top: 1px solid #c8d0dc;
    }
    @media (max-width: 860px) {
      .fb-unlock-form-grid { grid-template-columns: 1fr; }
    }
    .fb-unlock-output {
      border: 1px solid #7ec495;
      border-left: 3px solid #1f7a3e;
      background: #f2faf4;
      border-radius: 1px;
      padding: 8px 10px;
      display: flex;
      flex-direction: column;
      gap: 6px;
      margin-top: 8px;
    }
    .fb-unlock-token {
      width: 100%;
      min-height: 64px;
      max-height: 120px;
      resize: vertical;
      font-family: Consolas, "Courier New", monospace;
      font-size: 11px;
      line-height: 1.4;
      padding: 6px 8px;
      border-radius: 1px;
      border: 1px solid #8c97a8;
      background: #ffffff;
      color: #1b222c;
      word-break: break-all;
    }
    .fb-inline-cell {
      display: inline-flex;
      align-items: center;
      gap: 5px;
    }
    .fb-rule-inp {
      height: 22px !important;
      font-size: 11px !important;
      padding: 2px 5px !important;
    }
    .fb-design-mode-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 8px;
      margin-bottom: 10px;
    }
    .fb-askai-db-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
      margin-bottom: 10px;
    }
    @media (max-width: 780px) {
      .fb-design-mode-grid,
      .fb-askai-db-grid { grid-template-columns: 1fr; }
    }
    .fb-design-mode-card {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 4px;
      text-align: left;
      padding: 10px 12px;
      background: #ffffff;
      border: 1px solid #9aa6b7;
      border-radius: 1px;
      cursor: pointer;
      color: #1b222c;
      font-family: inherit;
      transition: border-color 0.12s ease, background-color 0.12s ease, box-shadow 0.12s ease;
    }
    .fb-design-mode-card:hover {
      border-color: #2d5991;
      background: #f3f7fc;
    }
    .fb-design-mode-card.active {
      border-color: #2d5991;
      border-width: 2px;
      padding: 9px 11px;
      background: #e9f2fc;
      box-shadow: inset 0 0 0 1px rgba(45, 89, 145, 0.12);
    }
    .fb-design-mode-card-head {
      width: 100%;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
    }
    .fb-design-mode-title {
      font-size: 12.5px;
      font-weight: 700;
      color: #162436;
    }
    .fb-design-mode-desc {
      font-size: 11px;
      color: #495668;
      line-height: 1.35;
    }
    /* Mode A: Full-height vertical split workspace (Client Preview + Docked Tag/Config Panel) */
    .fb-root.fb-mode-a {
      flex: 1 1 0;
      height: 100%;
      min-height: 0;
      overflow: hidden;
      padding-bottom: 0;
      gap: 6px;
    }
    .fb-mode-a-split {
      flex: 1 1 0;
      min-height: 0;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      gap: 0;
    }
    .fb-split-top {
      flex: 1 1 0;
      min-height: 180px;
      min-width: 0;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .fb-split-handle {
      flex-shrink: 0;
      margin: 2px 0;
    }
    .fb-split-bottom {
      flex: 0 0 auto;
      min-height: 150px;
      min-width: 0;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      background: var(--tia-panel, #f4f6f9);
      border: 1px solid #8f9cad;
      border-radius: 1px;
    }
    .fb-bottom-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      padding: 4px 8px;
      background: linear-gradient(180deg, #eef1f6 0%, #dce3ed 100%);
      border-bottom: 1px solid #8f9cad;
      flex-shrink: 0;
    }
    .fb-bottom-head-left,
    .fb-bottom-head-right {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
      min-width: 0;
    }
    .fb-bottom-tabs {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      background: #cfd8e4;
      padding: 2px;
      border: 1px solid #9aa6b7;
      border-radius: 1px;
    }
    .fb-bottom-tab {
      height: 20px;
      padding: 0 8px;
      border: 1px solid transparent;
      background: transparent;
      color: #2b3645;
      font-family: inherit;
      font-size: 10.5px;
      font-weight: 600;
      cursor: pointer;
      border-radius: 1px;
    }
    .fb-bottom-tab:hover {
      background: #e8eef6;
    }
    .fb-bottom-tab.active {
      background: #ffffff;
      border-color: #7d8898;
      color: #1b222c;
      box-shadow: 0 1px 0 rgba(255, 255, 255, 0.6);
    }
    .fb-bottom-body {
      flex: 1 1 0;
      min-height: 0;
      min-width: 0;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      padding: 6px 8px;
      background: #ffffff;
    }
    .fb-bottom-body.is-scroll {
      overflow: auto;
    }
    .fb-mode-a .fb-bottom-body .fb-table-scroll {
      flex: 1 1 0;
      min-height: 0;
      max-height: none;
      overflow: auto;
    }
    .fb-mode-a .fb-bottom-body .tia-fieldset {
      margin: 0;
      border: none;
      padding: 0;
      background: transparent;
    }
    [data-fb-banner-slot]:empty,
    [data-fb-dep-banner-slot]:empty {
      display: none;
    }
  `;
  pane.appendChild(style);
}

async function apiJson(url, options = {}) {
  const res = await fetch(url, { credentials: 'same-origin', ...options });
  let data = {};
  try {
    data = await res.json();
  } catch {
    data = {};
  }
  if (!res.ok || data.ok === false) {
    const err = new Error(data.error || `Request failed (HTTP ${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename || 'scada-runtime.zip';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function extractFilenameFromDisposition(header, fallback) {
  const raw = String(header || '');
  const m = raw.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i);
  if (m && m[1]) {
    try {
      return decodeURIComponent(m[1].trim());
    } catch {
      return m[1].trim();
    }
  }
  return fallback;
}

function logToWinccShell(level, message) {
  const shell = window.__winccShell;
  if (!shell) return;
  if (typeof shell.logInfo === 'function') {
    shell.logInfo(level, message);
  } else if (typeof shell.winccLogInfo === 'function') {
    shell.winccLogInfo(level, message);
  }
}

/**
 * Clean up timers, abort controllers, and pane state on module exit.
 *
 * @param {HTMLElement} pane
 */
export function unmountModule(pane) {
  if (!pane) return;
  const st = paneStates.get(pane);
  if (!st) return;
  st.mounted = false;
  if (st.preflightTimer) {
    clearTimeout(st.preflightTimer);
    st.preflightTimer = null;
  }
  if (typeof st.teardownModeAControls === 'function') {
    st.teardownModeAControls({ unmountPreview: true });
  } else {
    try {
      st.bottomSplitter?.destroy?.();
    } catch {
      // Ignore splitter cleanup errors
    }
    try {
      st.exportDropdownHandle?.destroy?.();
    } catch {
      // Ignore export dropdown cleanup errors
    }
    try {
      st.previewFrameHandle?.destroy?.();
    } catch {
      // Ignore preview frame cleanup errors
    }
    try {
      st.previewHost?.unmount?.();
    } catch {
      // Ignore preview host unmount errors
    }
    st.bottomSplitter = null;
    st.exportDropdownHandle = null;
    st.previewFrameHandle = null;
    st.activePreviewFeatureId = null;
  }
  if (st.abortController) {
    try {
      st.abortController.abort();
    } catch {
      // Ignore abort errors
    }
    st.abortController = null;
  }
  paneStates.delete(pane);
}

/**
 * Render and mount the Modular Feature Builder workbench inside the target pane.
 *
 * @param {HTMLElement} pane
 * @param {Record<string, any>} ctx
 */
export async function renderModule(pane, ctx = {}) {
  if (!pane) return;
  unmountModule(pane);

  const projectId = String(ctx?.projectId || '').trim();
  const apiBase = String(ctx?.featureBuilderApiBase || '/api/feature-builder').replace(/\/$/, '');
  const actor = String(ctx?.actor || ctx?.role || 'engineer');
  const initialFocus = normalizeFocusFeatureId(ctx?.focusFeatureId);

  const st = {
    mounted: true,
    projectId,
    apiBase,
    actor,
    ctx,
    focusFeatureId: initialFocus,
    loading: true,
    saving: false,
    exporting: false,
    proposing: false,
    dirty: false,
    banner: null, // { type: 'ok' | 'err', text: string }
    plan: null,
    config: null,
    preflight: null,
    diffPreview: null,
    diffPrompt: '',
    diffMode: 'local',
    exportMode: 'standard',
    includeCatalog: true,
    tagFilterText: '',
    activeFeatureTab: INDIVIDUAL_FEATURE_IDS.has(initialFocus) && FEATURE_SUBSECTIONS[initialFocus]?.hasTags
      ? initialFocus
      : 'real-time-overview',
    ftagSearch: '',
    ftagDeviceFilter: '__ALL__',
    unlockSearch: '',
    unlockDeviceFilter: '__ALL__',
    unlockSourceFilter: 'all', // 'all' | 'catalog' | 'saved'
    unlockSelection: Object.create(null), // { [tagName]: Set<featureId> }
    unlockIssuedBy: 'NGX Engineer',
    unlockNote: '',
    unlockApplyLocally: false,
    issuingUnlock: false,
    unlockError: '',
    lastIssuedUnlock: null,
    copiedToken: false,
    preflightTimer: null,
    abortController: new AbortController(),
    bottomTabByFeature: new Map(),
    previewTheme: 'light',
    previewHost: createRuntimePreviewHost(),
    bottomSplitter: null,
    exportDropdownHandle: null,
    previewFrameHandle: null,
    activePreviewFeatureId: null,
    teardownModeAControls: null,
  };
  paneStates.set(pane, st);

  function teardownModeAControls({ unmountPreview = true } = {}) {
    if (st.bottomSplitter) {
      try {
        st.bottomSplitter.destroy();
      } catch {
        // Ignore splitter destroy errors
      }
      st.bottomSplitter = null;
    }
    if (st.exportDropdownHandle) {
      try {
        st.exportDropdownHandle.destroy();
      } catch {
        // Ignore export dropdown destroy errors
      }
      st.exportDropdownHandle = null;
    }
    if (st.previewFrameHandle) {
      try {
        st.previewFrameHandle.destroy();
      } catch {
        // Ignore preview frame destroy errors
      }
      st.previewFrameHandle = null;
    }
    if (unmountPreview) {
      try {
        st.previewHost?.unmount();
      } catch {
        // Ignore preview host unmount errors
      }
      st.activePreviewFeatureId = null;
    }
  }
  st.teardownModeAControls = teardownModeAControls;

  pane.innerHTML = '';
  ensureScopedStyles(pane);

  const root = document.createElement('div');
  root.className = 'fb-root';
  pane.appendChild(root);

  if (!projectId) {
    root.innerHTML = `
      <div class="tia-subbar fb-subbar">
        <div class="tia-subbar-group">
          <span class="fb-subbar-title">${winccIcon('features', 15)}<span>Modular Feature Builder</span></span>
        </div>
      </div>
      <div class="tia-empty-state">
        <div>${winccIcon('project', 22)}</div>
        <div style="font-size:12.5px;font-weight:700;color:#1d242e;">No Active Project Selected</div>
        <div style="max-width:460px;">
          Open a saved project from <strong>Existing Projects</strong> or create a new project from the AI Engineering Prompt, then configure features and tags.
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:4px;">
          <button type="button" class="tia-btn primary" data-fb-open-existing>${winccIcon('existing-project', 13)}<span>Open Existing Projects</span></button>
          <button type="button" class="tia-btn" data-fb-open-comm>${winccIcon('comm', 13)}<span>Communication &amp; Tags</span></button>
        </div>
      </div>
    `;
    root.querySelector('[data-fb-open-existing]')?.addEventListener('click', () => ctx?.setView?.('existing-projects'));
    root.querySelector('[data-fb-open-comm]')?.addEventListener('click', () => ctx?.openCommView?.());
    return;
  }

  function showBanner(type, text) {
    st.banner = text ? { type, text } : null;
  }

  function isModeAActive(expectedFid = null) {
    const focus = normalizeFocusFeatureId(st.focusFeatureId);
    if (!INDIVIDUAL_FEATURE_IDS.has(focus) || !root.classList.contains('fb-mode-a')) {
      return false;
    }
    return expectedFid ? focus === expectedFid : true;
  }

  function buildPreviewFeatureConfig(fid) {
    const meta = FEATURE_SUBSECTIONS[fid] || null;
    const isEnabled = st.config?.modules?.[fid] === true;
    const eligibleTagCount = meta?.hasTags ? filterEligibleMappings(fid, getMappings()).length : 0;
    const selectedTagCount = meta?.hasTags ? getSelectedTagSetForFeature(fid).size : 0;
    const designViewMode = normalizeDesignStudioViewMode(st.config?.designStudio?.viewMode);
    const askAiDbEngine = normalizeAskAiDbEngine(st.config?.askAi?.dbEngine);
    return {
      modules: deepClone(st.config?.modules || {}),
      designStudio: {
        ...deepClone(st.config?.designStudio || {}),
        enabled: st.config?.modules?.['design-studio'] === true,
        viewMode: designViewMode,
      },
      askAi: {
        ...deepClone(st.config?.askAi || {}),
        enabled: st.config?.modules?.['ask-ai'] === true,
        dbEngine: askAiDbEngine,
      },
      isEnabled,
      selectedTagCount,
      eligibleTagCount,
      designViewMode,
      askAiDbEngine,
    };
  }

  function syncModeAModuleToggleUi(fid) {
    const isOn = st.config?.modules?.[fid] === true;
    const cb = root.querySelector(`[data-fb-mod-toggle="${fid}"]`);
    if (cb) {
      cb.checked = isOn;
      cb.closest('.fb-enable-toggle')?.classList.toggle('is-on', isOn);
    }
    const designViewMode = normalizeDesignStudioViewMode(st.config?.designStudio?.viewMode);
    st.previewFrameHandle?.updateState({
      isEnabled: isOn,
      featureId: fid,
      designViewMode,
    });
    if (fid === 'design-studio') {
      const badge = root.querySelector('[data-fb-design-mode-badge]');
      if (badge) {
        badge.textContent = isOn ? formatDesignStudioModeLabel(designViewMode, 'badge') : 'OFF';
        badge.className = `tia-badge ${isOn ? 'ok' : ''}`;
      }
    }
    if (fid === 'ask-ai') {
      const askAiDbEngine = normalizeAskAiDbEngine(st.config?.askAi?.dbEngine);
      const badge = root.querySelector('[data-fb-askai-db-badge]');
      if (badge) {
        badge.textContent = isOn ? formatAskAiDbEngineLabel(askAiDbEngine, 'short') : 'OFF';
        badge.className = 'tia-badge info';
      }
    }
  }

  function renderModeADepBannerHtml(fid) {
    const isOn = st.config?.modules?.[fid] === true;
    if (fid === 'trends' && isOn && !st.config?.modules?.historian) {
      return `
        <div class="tia-alert-banner warn" style="margin-bottom:0;">
          <span class="fb-inline-cell">
            ${winccIcon('warning', 13)}
            <span><strong>Dependency Notice:</strong> Trends requires the <strong>Historian</strong> module to be enabled so historical curves can be recorded.</span>
          </span>
          <button type="button" class="tia-btn sm primary" data-fb-autofix-mod="historian">${winccIcon('check', 11)}<span>Enable Historian</span></button>
        </div>
      `;
    }
    return '';
  }

  function wireModeADepBannerEvents(depSlot) {
    if (!depSlot) return;
    depSlot.querySelectorAll('[data-fb-autofix-mod]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const modId = btn.dataset.fbAutofixMod;
        if (!modId || !st.config) return;
        st.config.modules[modId] = true;
        if (modId === 'design-studio') {
          st.config.designStudio = {
            ...(st.config.designStudio || {}),
            enabled: true,
            viewMode: normalizeDesignStudioViewMode(st.config.designStudio?.viewMode),
          };
        }
        if (modId === 'ask-ai') {
          st.config.askAi = {
            ...(st.config.askAi || {}),
            enabled: true,
            dbEngine: normalizeAskAiDbEngine(st.config.askAi?.dbEngine),
          };
        }
        markDirty();
        if (isModeAActive()) {
          const activeFid = normalizeFocusFeatureId(st.focusFeatureId);
          if (modId === activeFid) {
            syncModeAModuleToggleUi(activeFid);
          }
          refreshModeABanners(activeFid);
          refreshModeABottomBody(activeFid);
          renderFooterState();
        } else {
          renderAll();
        }
        schedulePreflight();
      });
    });
  }

  function refreshModeABanners(fid = normalizeFocusFeatureId(st.focusFeatureId)) {
    const bannerSlot = root.querySelector('[data-fb-banner-slot]');
    if (bannerSlot) {
      bannerSlot.innerHTML = renderBannerHtml();
    }
    const depSlot = root.querySelector('[data-fb-dep-banner-slot]');
    if (depSlot) {
      depSlot.innerHTML = renderModeADepBannerHtml(fid);
      wireModeADepBannerEvents(depSlot);
    }
  }

  function getMappings() {
    return Array.isArray(st.plan?.mappings) ? st.plan.mappings : [];
  }

  function getLockedCatalogPoints() {
    if (Array.isArray(st.plan?.lockedCatalogPoints)) return st.plan.lockedCatalogPoints;
    if (Array.isArray(st.plan?.entitlementStatus?.lockedCatalogPoints)) return st.plan.entitlementStatus.lockedCatalogPoints;
    return [];
  }

  function formatSavedMappingAddress(m, dev) {
    if (!m) return '—';
    if (m.displayAddress) return String(m.displayAddress);
    const proto = String(dev?.protocol || '').toLowerCase();
    if (proto.startsWith('modbus') && m.address !== undefined && m.address !== null) {
      return `${m.area || 'holding'} @ ${m.address}`;
    }
    if (proto === 'siemens-s7' && m.byteOffset !== undefined) {
      const area = m.s7Area === 'DB' ? `DB${m.dbNumber ?? 1}.` : (m.s7Area || 'DB');
      return `${area}${m.byteOffset}${m.type === 'boolean' ? `.${m.bitOffset ?? 0}` : ''}`;
    }
    if (m.driverFields && typeof m.driverFields === 'object') {
      if (m.driverFields.nodeId) return String(m.driverFields.nodeId);
      const entries = Object.entries(m.driverFields).slice(0, 2);
      if (entries.length) return entries.map(([k, v]) => `${k}=${v}`).join(', ');
    }
    if (m.topic || m.path) return [m.topic, m.path].filter(Boolean).join(' → ');
    return '—';
  }

  function getDevices() {
    return Array.isArray(st.plan?.devices) ? st.plan.devices : [];
  }

  function getCatalog() {
    return Array.isArray(st.plan?.catalog) ? st.plan.catalog : [];
  }

  function getPresets() {
    return st.plan?.presets && typeof st.plan.presets === 'object' ? st.plan.presets : {};
  }

  function getHistorianMode() {
    const t = st.config?.historian?.tags;
    if (t === 'ALL' || t === 'ALL_NUMERIC') return t;
    return 'SELECTED';
  }

  function getDeviceByIdMap() {
    return new Map(getDevices().map((d) => [d.id, d]));
  }

  function markDirty() {
    st.dirty = true;
    if (st.projectId && st.config) {
      pendingDrafts.set(st.projectId, {
        config: deepClone(st.config),
        baseConfig: deepClone(st.plan?.featureState?.config || {}),
        baseRevision: st.plan?.featureState?.configRevision || 0,
        mappingsSig: getMappingsSignature(getMappings()),
        exportMode: st.exportMode,
        includeCatalog: st.includeCatalog,
      });
    }
  }

  function clearPendingDraft() {
    if (st.projectId) {
      pendingDrafts.delete(st.projectId);
    }
  }

  function schedulePreflight() {
    if (!st.mounted || !st.config) return;
    if (st.preflightTimer) clearTimeout(st.preflightTimer);
    st.preflightTimer = setTimeout(async () => {
      st.preflightTimer = null;
      if (!st.mounted || !st.config) return;
      try {
        const res = await apiJson(`${st.apiBase}/preflight`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ projectId: st.projectId, config: st.config }),
        });
        if (!st.mounted) return;
        st.preflight = res.preflight;
        renderPreflightSection();
        renderFooterState();
      } catch {
        // Keep last preflight snapshot if transient request fails
      }
    }, 180);
  }

  function navigateToFeatureSubSection(targetId) {
    const nextId = normalizeFocusFeatureId(targetId);
    if (st.dirty) {
      markDirty();
    }
    if (nextId === 'redundancy') {
      if (typeof window.__winccShell?.selectFeature === 'function') {
        window.__winccShell.selectFeature('redundancy');
        return;
      }
      if (typeof ctx?.openProjectModule === 'function') {
        ctx.openProjectModule('redundancy', { focusFeatureId: 'redundancy' });
        return;
      }
    }
    if (nextId === 'design-studio') {
      st.focusFeatureId = 'design-studio';
      renderAll();
      return;
    }
    st.focusFeatureId = nextId;
    if (INDIVIDUAL_FEATURE_IDS.has(nextId) && FEATURE_SUBSECTIONS[nextId]?.hasTags) {
      st.activeFeatureTab = nextId;
    }
    if (typeof window.__winccShell?.selectFeature === 'function') {
      window.__winccShell.selectFeature(nextId);
      return;
    }
    renderAll();
  }

  function getSelectedTagSetForFeature(featureId) {
    const eligible = filterEligibleMappings(featureId, getMappings());
    const eligibleTags = eligible.map((m) => m.tag.trim());
    const eligibleSet = new Set(eligibleTags);
    const ftMap = st.config?.featureTags;
    if (ftMap && typeof ftMap === 'object' && !Array.isArray(ftMap) && Array.isArray(ftMap[featureId])) {
      return new Set(
        ftMap[featureId]
          .filter((t) => typeof t === 'string' && eligibleSet.has(t.trim()))
          .map((t) => t.trim()),
      );
    }
    return new Set(eligibleTags);
  }

  function ensureExplicitFeatureTagsMap() {
    if (!st.config) return {};
    const next = {};
    for (const tab of FEATURE_TAG_TABS) {
      next[tab.id] = [...getSelectedTagSetForFeature(tab.id)];
    }
    st.config.featureTags = next;
    return next;
  }

  function hydrateFeatureTagsFromEntitlements(config, entitlementStatus) {
    if (!config || typeof config !== 'object') return;
    if (entitlementStatus?.enforced && entitlementStatus.features && typeof entitlementStatus.features === 'object') {
      const next = {};
      for (const tab of FEATURE_TAG_TABS) {
        const eligibleSet = new Set(filterEligibleMappings(tab.id, getMappings()).map((m) => m.tag.trim()));
        const featInfo = entitlementStatus.features[tab.id];
        if (featInfo && Array.isArray(featInfo.enabled)) {
          next[tab.id] = featInfo.enabled.filter((t) => eligibleSet.has(t));
        } else {
          next[tab.id] = [];
        }
      }
      config.featureTags = next;
    }
  }

  function setFeatureTagSelection(featureId, tagList) {
    ensureExplicitFeatureTagsMap();
    const eligibleOrder = filterEligibleMappings(featureId, getMappings()).map((m) => m.tag.trim());
    const nextSet = new Set(Array.isArray(tagList) ? tagList : []);
    st.config.featureTags[featureId] = eligibleOrder.filter((t) => nextSet.has(t));
    markDirty();
  }

  function getDisabledRowsForUnlockIssuer() {
    const entStatus = st.plan?.entitlementStatus || null;
    const mappings = getMappings();
    const lockedCatalog = getLockedCatalogPoints();
    const devMap = getDeviceByIdMap();
    const rows = [];
    const seen = new Set();

    // 1. Saved Disabled Tags (tags already in comm.mappings that are disabled in >=1 eligible feature)
    if (entStatus && entStatus.enforced && entStatus.features) {
      for (const m of mappings) {
        if (!m || typeof m.tag !== 'string') continue;
        const tag = m.tag.trim();
        if (!tag || seen.has(tag)) continue;
        seen.add(tag);

        const disabledFeatures = [];
        const enabledFeatures = [];
        for (const tab of FEATURE_TAG_TABS) {
          const eligible = filterEligibleMappings(tab.id, [m]).length > 0;
          if (!eligible) continue;
          const featEntry = entStatus.features[tab.id];
          const isEnabled = Array.isArray(featEntry?.enabled) && featEntry.enabled.includes(tag);
          if (isEnabled) {
            enabledFeatures.push(tab);
          } else {
            disabledFeatures.push(tab);
          }
        }

        if (disabledFeatures.length > 0) {
          const dev = devMap.get(m.deviceId);
          rows.push({
            source: 'saved',
            tag,
            pointId: m.pointId ?? null,
            profileId: dev?.profileId ?? null,
            name: m.displayName || m.name || '',
            pointCode: m.pointCode || '',
            displayAddress: formatSavedMappingAddress(m, dev),
            unit: m.unit || '',
            mapping: m,
            deviceId: m.deviceId || '',
            deviceName: dev?.name || m.deviceId || 'Unassigned',
            protocol: dev?.protocol || '—',
            type: m.type || 'number',
            access: getMappingAccessBadge(m),
            writeEnabled: isWritableMapping(m),
            disabledFeatures,
            enabledFeatures,
          });
        }
      }
    }

    // 2. Locked Device Catalog Registers (unselected SQLite Catalog points — shown even before first base build)
    for (const pt of lockedCatalog) {
      if (!pt || typeof pt !== 'object') continue;
      const tag = String(pt.tag || '').trim();
      if (!tag || seen.has(tag)) continue;
      seen.add(tag);

      const normAccess = String(pt.access || '').trim().toLowerCase();
      const writeEnabled = Boolean(
        pt.writeEnabled === true || normAccess === 'write' || normAccess === 'read-write' || normAccess === 'readwrite'
      );
      const pseudoMapping = {
        tag,
        type: pt.type || 'number',
        access: writeEnabled ? (normAccess === 'write' ? 'write' : 'read-write') : 'read',
        writeEnabled,
      };

      const disabledFeatures = [];
      const enabledFeatures = [];
      for (const tab of FEATURE_TAG_TABS) {
        let eligible = true;
        if (tab.id === 'scheduler' || tab.id === 'recipes') {
          eligible = writeEnabled;
        } else if (tab.id === 'trends') {
          eligible = !['string'].includes(String(pseudoMapping.type || '').trim().toLowerCase());
        }
        if (!eligible) continue;

        const featEntry = entStatus?.enforced && entStatus?.features ? entStatus.features[tab.id] : null;
        const isEnabled = Array.isArray(featEntry?.enabled) && featEntry.enabled.includes(tag);
        if (isEnabled) {
          enabledFeatures.push(tab);
        } else {
          disabledFeatures.push(tab);
        }
      }

      if (disabledFeatures.length > 0) {
        const dev = devMap.get(pt.deviceId);
        rows.push({
          source: 'catalog',
          tag,
          pointId: pt.pointId,
          profileId: pt.profileId ?? dev?.profileId ?? null,
          name: pt.name || pt.pointCode || '',
          pointCode: pt.pointCode || '',
          displayAddress: pt.displayAddress || '—',
          unit: pt.unit || '',
          mapping: pseudoMapping,
          deviceId: pt.deviceId || '',
          deviceName: pt.deviceName || dev?.name || pt.deviceId || 'Unassigned',
          protocol: pt.protocol || dev?.protocol || '—',
          type: pt.type || 'number',
          access: getMappingAccessBadge(pseudoMapping),
          writeEnabled,
          disabledFeatures,
          enabledFeatures,
        });
      }
    }

    return rows;
  }

  function pruneUnlockSelection() {
    const rows = getDisabledRowsForUnlockIssuer();
    const disabledByTag = new Map(rows.map((r) => [r.tag, new Set(r.disabledFeatures.map((f) => f.id))]));
    const nextSel = Object.create(null);
    for (const [tag, featSet] of Object.entries(st.unlockSelection || {})) {
      const allowedFids = disabledByTag.get(tag);
      if (!allowedFids) continue;
      const kept = new Set([...featSet].filter((fid) => allowedFids.has(fid)));
      if (kept.size > 0) nextSel[tag] = kept;
    }
    st.unlockSelection = nextSel;
  }

  function countSelectedUnlockPairs() {
    let total = 0;
    let tagCount = 0;
    for (const featSet of Object.values(st.unlockSelection || {})) {
      if (featSet && featSet.size > 0) {
        tagCount += 1;
        total += featSet.size;
      }
    }
    return { total, tagCount };
  }

  async function copyTextToClipboard(text) {
    if (navigator?.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }

  async function handleIssueUnlock() {
    if (st.issuingUnlock) return;
    pruneUnlockSelection();
    const allRows = getDisabledRowsForUnlockIssuer();
    const rowByTag = new Map(allRows.map((r) => [r.tag, r]));
    const features = {};
    const catalogPoints = [];

    for (const [tag, featSet] of Object.entries(st.unlockSelection || {})) {
      const selectedFids = [...featSet];
      if (selectedFids.length === 0) continue;
      for (const fid of selectedFids) {
        if (!features[fid]) features[fid] = { enable: [] };
        features[fid].enable.push(tag);
      }
      const row = rowByTag.get(tag);
      if (row && row.source === 'catalog') {
        catalogPoints.push({
          deviceId: row.deviceId,
          pointId: row.pointId,
          tag: row.tag,
          features: selectedFids,
        });
      }
    }

    if (Object.keys(features).length === 0) {
      st.unlockError = 'Select at least one locked tag & feature checkbox to generate an offline .ngxunlock key.';
      renderUnlockIssuerDynamic();
      return;
    }

    st.issuingUnlock = true;
    st.unlockError = '';
    st.copiedToken = false;
    renderUnlockIssuerDynamic();

    try {
      const res = await apiJson(`${st.apiBase}/entitlements/issue`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: st.projectId,
          features,
          catalogPoints,
          issuedBy: String(st.unlockIssuedBy || '').trim() || 'NGX Engineer',
          note: String(st.unlockNote || '').trim(),
          applyLocally: Boolean(st.unlockApplyLocally),
          actor: st.actor,
        }),
      });
      if (!st.mounted) return;
      st.lastIssuedUnlock = res;
      if (res.status) {
        st.plan.entitlementStatus = res.status;
      }
      if (Array.isArray(res.lockedCatalogPoints)) {
        st.plan.lockedCatalogPoints = res.lockedCatalogPoints;
      } else if (Array.isArray(res.status?.lockedCatalogPoints)) {
        st.plan.lockedCatalogPoints = res.status.lockedCatalogPoints;
      }
      if (res.appliedLocally) {
        if (catalogPoints.length > 0) {
          try {
            const refreshed = await apiJson(`${st.apiBase}/plan?projectId=${encodeURIComponent(st.projectId)}`);
            if (st.mounted && refreshed) {
              if (Array.isArray(refreshed.mappings)) st.plan.mappings = refreshed.mappings;
              if (Array.isArray(refreshed.lockedCatalogPoints)) st.plan.lockedCatalogPoints = refreshed.lockedCatalogPoints;
              if (refreshed.entitlementStatus) st.plan.entitlementStatus = refreshed.entitlementStatus;
            }
          } catch {
            // Keep returned status if silent plan refresh fails
          }
        }
        hydrateFeatureTagsFromEntitlements(st.config, st.plan.entitlementStatus);
        st.unlockSelection = Object.create(null);
        showBanner('ok', `Signed & locally applied unlock key ${res.grant?.payload?.grantId || ''}. Newly unlocked tags are immediately active.`);
        ctx?.showToast?.(`Unlocked tags applied locally (${res.grant?.payload?.grantId || 'grant'}).`);
        await window.__winccShell?.refreshFeaturePlan?.();
        logToWinccShell('ok', `Issued and applied offline unlock key ${res.grant?.payload?.grantId || ''}.`);
        renderFeatureTagSelectorDynamic();
        renderUnlockHeaderBadges();
      } else {
        ctx?.showToast?.(`Generated signed .ngxunlock key (${res.grant?.payload?.grantId || 'grant'}).`);
        logToWinccShell('ok', `Generated offline .ngxunlock key ${res.grant?.payload?.grantId || ''}.`);
      }
      pruneUnlockSelection();
    } catch (err) {
      if (!st.mounted) return;
      st.unlockError = err.message || 'Failed to generate signed .ngxunlock key.';
    } finally {
      if (st.mounted) {
        st.issuingUnlock = false;
        renderUnlockIssuerDynamic();
      }
    }
  }

  function computeModuleStatLine(modId, cfg = st.config) {
    const mappings = getMappings();
    const devices = getDevices();
    const rules = cfg?.alarms?.rules || [];
    const writable = mappings.filter((m) => isWritableMapping(m));
    const hMode = getHistorianMode();
    const hBound = st.preflight?.summary?.boundHistorianTagCount
      ?? (hMode === 'ALL'
        ? mappings.length
        : hMode === 'ALL_NUMERIC'
          ? mappings.filter(isNumericMapping).length
          : (Array.isArray(cfg?.historian?.tags) ? cfg.historian.tags.length : 0));

    switch (modId) {
      case 'real-time-overview':
        return `${devices.length} dev · ${mappings.length} live tags`;
      case 'alarms':
        return `${rules.length} rule${rules.length === 1 ? '' : 's'} (${rules.filter((r) => r.enabled).length} active)`;
      case 'historian':
        return `${hBound} tags · ${cfg?.historian?.intervalMs || 5000}ms · ${cfg?.historian?.retentionDays || 90}d`;
      case 'trends':
        return cfg?.modules?.historian
          ? `Backed by Historian · ${cfg?.trends?.defaultRange || '1h'}`
          : 'Requires Historian ON';
      case 'reports':
        return `${cfg?.reports?.dailyEnabled ? 'Daily + Shift' : 'On-demand'} · CSV/HTML`;
      case 'event-log':
        return 'Immutable SQLite audit trail';
      case 'tag-list':
        return `${mappings.length} tags · ${writable.length} writable`;
      case 'scheduler':
        return writable.length > 0 ? `${writable.length} writable target(s)` : 'Needs writable tag(s)';
      case 'recipes':
        return writable.length > 0 ? `${writable.length} writable setpoint(s)` : 'Needs writable tag(s)';
      case 'ask-ai':
        return `${mappings.length} tag${mappings.length === 1 ? '' : 's'} · ${formatAskAiDbEngineLabel(cfg?.askAi?.dbEngine, 'short')} · Read-only RAG`;
      case 'redundancy': {
        const r = cfg?.redundancy && typeof cfg.redundancy === 'object' ? cfg.redundancy : {};
        const nodeCount = Array.isArray(r.nodes) ? r.nodes.length : 0;
        const modeLbl = r.mode || 'standalone';
        const witnessLbl = r.witness?.mode && r.witness.mode !== 'none' ? ` · witness: ${r.witness.mode}` : '';
        return r.enabled
          ? `${modeLbl} · ${nodeCount} node${nodeCount === 1 ? '' : 's'}${witnessLbl}`
          : `Standalone (${nodeCount} node${nodeCount === 1 ? '' : 's'} drafted)`;
      }
      case 'design-studio': {
        const dsEnabled = cfg?.modules?.['design-studio'] === true;
        if (!dsEnabled) return 'Disabled';
        const modeLbl = formatDesignStudioModeLabel(cfg?.designStudio?.viewMode, 'long');
        return `Enabled · ${modeLbl}`;
      }
      default:
        return '';
    }
  }

  function applyPresetLocal(presetId) {
    const presets = getPresets();
    const preset = presets[presetId];
    if (!preset || !st.config) return;
    const set = new Set(preset.modules || []);
    const nextModules = {};
    for (const m of getCatalog()) {
      nextModules[m.id] = set.has(m.id);
    }
    if (st.config?.redundancy?.enabled === true || st.config?.modules?.redundancy === true) {
      nextModules.redundancy = true;
    }
    if (nextModules['design-studio'] === undefined) {
      nextModules['design-studio'] = set.has('design-studio');
    }
    st.config = ensureConfigShape({
      ...st.config,
      preset: presetId,
      modules: nextModules,
      scheduler: { ...(st.config.scheduler || {}), enabled: nextModules.scheduler === true },
      recipes: { ...(st.config.recipes || {}), enabled: nextModules.recipes === true },
      askAi: {
        ...(st.config.askAi || {}),
        enabled: nextModules['ask-ai'] === true,
        dbEngine: normalizeAskAiDbEngine(st.config.askAi?.dbEngine),
      },
      designStudio: {
        ...(st.config.designStudio || {}),
        enabled: nextModules['design-studio'] === true,
        viewMode: normalizeDesignStudioViewMode(st.config.designStudio?.viewMode),
      },
    });
    markDirty();
    const enabledCount = Object.values(nextModules).filter(Boolean).length;
    showBanner('ok', `Applied preset "${preset.name}" (${enabledCount} modules enabled). Review and save configuration.`);
    renderAll();
    schedulePreflight();
  }

  function addDraftAlarmRule(overrides = {}) {
    const mappings = getMappings().filter((m) => m && m.enabled !== false && m.access !== 'write');
    if (mappings.length === 0) {
      showBanner('err', 'No readable tags are registered in this project yet. Open Communication & Tags to register real device tags first.');
      if (isModeAActive()) {
        refreshModeABanners();
      } else {
        renderAll();
      }
      return;
    }
    const first = mappings.find(isNumericMapping) || mappings[0];
    const targetTag = overrides.tag || first.tag;
    const mapping = mappings.find((m) => m.tag === targetTag) || first;
    const isBool = isBooleanMapping(mapping);
    const rules = st.config.alarms.rules || [];
    const nextIdx = rules.length + 1;

    const newRule = {
      id: overrides.id || `draft_${slugId(mapping.tag)}_${Date.now().toString(36)}_${nextIdx}`,
      name: overrides.name || `${mapping.tag} ${isBool ? 'Fault' : 'High Limit'}`,
      tag: mapping.tag,
      deviceId: mapping.deviceId || null,
      operator: overrides.operator || (isBool ? '==' : '>'),
      threshold: overrides.threshold !== undefined ? overrides.threshold : (isBool ? true : 100),
      deadband: overrides.deadband ?? 0,
      delayMs: overrides.delayMs ?? (isBool ? 0 : 3000),
      priority: overrides.priority || 'HIGH',
      unit: mapping.unit || '',
      message: overrides.message || '',
      enabled: false,
      latching: false,
    };

    st.config.alarms.rules = [...rules, newRule];
    st.config.modules.alarms = true;
    markDirty();
    if (isModeAActive()) {
      const activeFid = normalizeFocusFeatureId(st.focusFeatureId);
      if (activeFid === 'alarms') syncModeAModuleToggleUi(activeFid);
      refreshModeABanners(activeFid);
      refreshModeABottomBody(activeFid);
      renderFooterState();
    } else {
      renderAll();
    }
    schedulePreflight();
  }

  function generateBulkDraftsForDevice(deviceId, templateType) {
    const mappings = getMappings().filter((m) => {
      if (!m || m.enabled === false || m.access === 'write' || !m.tag) return false;
      if (deviceId && deviceId !== '__ALL__' && m.deviceId !== deviceId) return false;
      return true;
    });
    const existing = st.config.alarms.rules || [];
    const existingSigs = new Set(existing.map((r) => `${r.tag}|${r.operator}`));
    const added = [];

    for (const m of mappings) {
      if (templateType === 'high-limit' && isNumericMapping(m) && !existingSigs.has(`${m.tag}|>`)) {
        const th = Number.isFinite(Number(m.writeMax)) && m.writeMax !== '' && m.writeMax !== null ? Number(m.writeMax) : 100;
        added.push({
          id: `draft_${slugId(m.tag)}_hi_${Date.now().toString(36)}_${added.length + 1}`,
          name: `${m.tag} High Limit`,
          tag: m.tag,
          deviceId: m.deviceId || null,
          operator: '>',
          threshold: th,
          deadband: 0,
          delayMs: 3000,
          priority: 'HIGH',
          unit: m.unit || '',
          message: `${m.tag} exceeded high limit`,
          enabled: false,
          latching: false,
        });
      } else if (templateType === 'low-limit' && isNumericMapping(m) && !existingSigs.has(`${m.tag}|<`)) {
        const th = Number.isFinite(Number(m.writeMin)) && m.writeMin !== '' && m.writeMin !== null ? Number(m.writeMin) : 0;
        added.push({
          id: `draft_${slugId(m.tag)}_lo_${Date.now().toString(36)}_${added.length + 1}`,
          name: `${m.tag} Low Limit`,
          tag: m.tag,
          deviceId: m.deviceId || null,
          operator: '<',
          threshold: th,
          deadband: 0,
          delayMs: 3000,
          priority: 'MEDIUM',
          unit: m.unit || '',
          message: `${m.tag} dropped below low limit`,
          enabled: false,
          latching: false,
        });
      } else if (templateType === 'bool-fault' && isBooleanMapping(m) && !existingSigs.has(`${m.tag}|==`)) {
        added.push({
          id: `draft_${slugId(m.tag)}_fault_${Date.now().toString(36)}_${added.length + 1}`,
          name: `${m.tag} Fault Active`,
          tag: m.tag,
          deviceId: m.deviceId || null,
          operator: '==',
          threshold: true,
          deadband: 0,
          delayMs: 0,
          priority: 'HIGH',
          unit: '',
          message: `${m.tag} entered active fault state`,
          enabled: false,
          latching: false,
        });
      }
    }

    if (added.length === 0) {
      showBanner('err', `No new matching tags available for "${templateType}" draft alarm rules.`);
      if (isModeAActive()) {
        refreshModeABanners();
      } else {
        renderAll();
      }
      return;
    }

    st.config.alarms.rules = [...existing, ...added];
    st.config.modules.alarms = true;
    markDirty();
    showBanner('ok', `Added ${added.length} draft alarm rule(s) (disabled by default — review thresholds before enabling).`);
    if (isModeAActive()) {
      const activeFid = normalizeFocusFeatureId(st.focusFeatureId);
      if (activeFid === 'alarms') syncModeAModuleToggleUi(activeFid);
      refreshModeABanners(activeFid);
      refreshModeABottomBody(activeFid);
      renderFooterState();
    } else {
      renderAll();
    }
    schedulePreflight();
  }

  async function handleProposeDiff() {
    const promptText = String(st.diffPrompt || '').trim();
    if (!promptText) {
      showBanner('err', 'Enter a feature request (e.g. "Energy & Utility with 2s historian and 180 days retention") before clicking Propose Diff.');
      renderAll();
      return;
    }
    st.proposing = true;
    showBanner(null, '');
    renderAll();
    try {
      const res = await apiJson(`${st.apiBase}/propose-diff`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: st.projectId,
          prompt: promptText,
          mode: st.diffMode,
          config: st.config,
        }),
      });
      if (!st.mounted) return;
      st.diffPreview = res;
    } catch (err) {
      if (!st.mounted) return;
      showBanner('err', err.message || 'Failed to generate feature diff.');
    } finally {
      if (!st.mounted) return;
      st.proposing = false;
      renderAll();
    }
  }

  async function handleBuildAndSave() {
    if (st.saving || !st.config) return;
    st.saving = true;
    showBanner(null, '');
    renderFooterState();
    try {
      ensureExplicitFeatureTagsMap();
      const buildConfig = {
        ...st.config,
        enforceFeatureTags: true,
      };
      const res = await apiJson(`${st.apiBase}/build`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: st.projectId,
          config: buildConfig,
          enforceFeatureTags: true,
          actor: st.actor,
        }),
      });
      if (!st.mounted) return;
      st.plan.featureState = res.featureState;
      if (res.entitlementStatus) {
        st.plan.entitlementStatus = res.entitlementStatus;
      }
      if (Array.isArray(res.lockedCatalogPoints)) {
        st.plan.lockedCatalogPoints = res.lockedCatalogPoints;
      } else if (Array.isArray(res.entitlementStatus?.lockedCatalogPoints)) {
        st.plan.lockedCatalogPoints = res.entitlementStatus.lockedCatalogPoints;
      }
      st.config = ensureConfigShape(deepClone(res.featureState.config));
      hydrateFeatureTagsFromEntitlements(st.config, st.plan.entitlementStatus);
      pruneUnlockSelection();
      st.preflight = res.preflight;
      st.dirty = false;
      clearPendingDraft();

      const enabledCount = res.summary?.enabledModules?.length ?? 0;
      const grantSuffix = res.summary?.baseGrantId ? ` · Signed Ed25519 base entitlement (${res.summary.baseGrantId})` : '';
      const rev = res.featureState.configRevision;
      showBanner('ok', `Saved & built rev-${rev} (${enabledCount} module${enabledCount === 1 ? '' : 's'} enabled${grantSuffix}). Top toolbar Download is ready.`);
      ctx?.showToast?.(`Feature Builder saved rev-${rev} (${enabledCount} modules).`);

      await ctx?.refreshProjectModulesNav?.();
      await ctx?.onFeatureSaved?.();
      await window.__winccShell?.refreshFeaturePlan?.();
      logToWinccShell('ok', `Saved Feature Builder rev-${rev} (${enabledCount} module${enabledCount === 1 ? '' : 's'} enabled).`);
      window.__winccShell?.setStatusText?.('Feature configuration saved. Ready to download from top toolbar.');

      renderAll();
    } catch (err) {
      if (!st.mounted) return;
      if (err.data?.preflight) {
        st.preflight = err.data.preflight;
      }
      showBanner('err', err.message || 'Failed to save and build features.');
      logToWinccShell('error', `Feature save failed: ${err.message || 'Unknown error'}`);
      renderAll();
    } finally {
      if (st.mounted) {
        st.saving = false;
        renderFooterState();
      }
    }
  }

  async function handleExportZip() {
    if (st.exporting) return;
    if (st.dirty && (!st.preflight || st.preflight.blockers.length === 0)) {
      await handleBuildAndSave();
      if (st.dirty) return;
    }
    st.exporting = true;
    showBanner(null, '');
    if (isModeAActive()) refreshModeABanners();
    renderFooterState();
    try {
      const res = await fetch(`${st.apiBase}/export-zip`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: st.projectId,
          exportMode: st.exportMode,
          includeCatalog: st.includeCatalog,
        }),
      });
      if (!res.ok) {
        let errText = `Export failed (HTTP ${res.status})`;
        try {
          const errJson = await res.json();
          if (errJson?.error) errText = errJson.error;
        } catch {
          // Ignore parse error
        }
        throw new Error(errText);
      }
      const blob = await res.blob();
      const defaultName = `${slugId(st.plan?.project?.name || st.projectId)}-scada-runtime.zip`;
      const filename = extractFilenameFromDisposition(res.headers.get('content-disposition'), defaultName);
      triggerBlobDownload(blob, filename);

      if (!st.mounted) return;
      showBanner('ok', `Downloaded Runnable SCADA ZIP: ${filename} (${formatBytes(blob.size)}). Archived to project builds.`);
      if (isModeAActive()) {
        refreshModeABanners();
      }
      ctx?.showToast?.(`Downloaded ${filename} (${formatBytes(blob.size)})`);
      logToWinccShell('ok', `Exported runnable SCADA ZIP: ${filename} (${formatBytes(blob.size)}).`);
      window.__winccShell?.setStatusText?.(`Exported ${filename} (${formatBytes(blob.size)})`);

      try {
        const refreshed = await apiJson(`${st.apiBase}/plan?projectId=${encodeURIComponent(st.projectId)}`);
        if (st.mounted && Array.isArray(refreshed.builds)) {
          st.plan.builds = refreshed.builds;
          renderPreflightSection();
        }
        await window.__winccShell?.refreshFeaturePlan?.();
      } catch {
        // Ignore refresh failure
      }
    } catch (err) {
      if (!st.mounted) return;
      showBanner('err', err.message || 'Runnable ZIP export failed.');
      logToWinccShell('error', `ZIP export failed: ${err.message || 'Unknown error'}`);
      if (isModeAActive()) {
        refreshModeABanners();
      } else {
        renderAll();
      }
    } finally {
      if (st.mounted) {
        st.exporting = false;
        renderFooterState();
      }
    }
  }

  function updateSubSectionTagBadges(featureId, selectedCount, eligibleCount) {
    const text = `${selectedCount} / ${eligibleCount} Tags`;
    root.querySelectorAll('[data-fb-subbar-tag-badge]').forEach((el) => {
      el.textContent = text;
      el.className = selectedCount > 0 ? 'tia-badge info' : 'tia-badge';
    });
    root.querySelectorAll('[data-fb-ftag-count-badge]').forEach((el) => {
      el.textContent = `${selectedCount} / ${eligibleCount} Selected`;
      el.className = selectedCount > 0 ? 'tia-badge info' : 'tia-badge';
    });
  }

  function renderFeatureTagSelectorDynamic() {
    const tableSlot = root.querySelector('[data-fb-ftag-table-slot]');
    if (!tableSlot) return;

    const activeId = INDIVIDUAL_FEATURE_IDS.has(st.focusFeatureId) && FEATURE_SUBSECTIONS[st.focusFeatureId]?.hasTags
      ? st.focusFeatureId
      : st.activeFeatureTab;
    const extraSlot = root.querySelector('[data-fb-ftag-actions-extra]');
    const devMap = getDeviceByIdMap();

    const eligible = filterEligibleMappings(activeId, getMappings());
    const selectedSet = getSelectedTagSetForFeature(activeId);
    updateSubSectionTagBadges(activeId, selectedSet.size, eligible.length);

    if (extraSlot) {
      extraSlot.innerHTML = activeId === 'trends'
        ? `<button type="button" class="tia-btn sm" data-fb-sync-trends-hist title="Copy selected Trends tags into Historian so historical curves record seamlessly">${winccIcon('refresh', 12)}<span>Sync to Historian</span></button>`
        : '';
    }

    const searchQ = String(st.ftagSearch || '').trim().toLowerCase();
    const devFilter = st.ftagDeviceFilter || '__ALL__';

    const filtered = eligible.filter((m) => {
      if (devFilter !== '__ALL__' && m.deviceId !== devFilter) return false;
      if (!searchQ) return true;
      const dev = devMap.get(m.deviceId);
      const hay = `${m.tag} ${dev?.name || m.deviceId || ''} ${dev?.protocol || ''} ${m.type || ''} ${m.unit || ''}`.toLowerCase();
      return hay.includes(searchQ);
    });

    const allFilteredChecked = filtered.length > 0 && filtered.every((m) => selectedSet.has(m.tag.trim()));

    if (eligible.length === 0) {
      const emptyHint = activeId === 'scheduler'
        ? 'No writable tags are registered in Communication & Tags yet. Enable Write Access on a tag to schedule it.'
        : activeId === 'recipes'
          ? 'No writable tags are registered in Communication & Tags yet. Enable Write Access on a tag to map recipe setpoints.'
          : activeId === 'trends'
            ? 'No numeric or boolean tags are registered in Communication & Tags yet.'
            : 'No tags are registered in this project yet. Open Communication & Tags to register real device tags first.';
      tableSlot.innerHTML = `
        <div class="tia-empty-state" style="border:none;padding:18px 12px;">
          <div>${winccIcon('tags', 18)}</div>
          <div>${escHtml(emptyHint)}</div>
        </div>
      `;
    } else if (filtered.length === 0) {
      tableSlot.innerHTML = `
        <div style="padding:14px 12px;text-align:center;font-size:11px;color:#596678;">
          No eligible tags match your current search / device filter (${eligible.length} eligible total).
        </div>
      `;
    } else {
      tableSlot.innerHTML = `
        <table class="tia-grid">
          <thead>
            <tr>
              <th style="width:28px;text-align:center;">
                <input type="checkbox" data-fb-ftag-check-visible ${allFilteredChecked ? 'checked' : ''} title="Toggle all filtered rows" />
              </th>
              <th>Tag Name</th>
              <th>Device</th>
              <th>Protocol</th>
              <th>Type / Access</th>
              <th style="width:66px;">Unit</th>
              <th style="width:88px;text-align:right;">Status</th>
            </tr>
          </thead>
          <tbody>
            ${filtered.map((m) => {
              const tag = m.tag.trim();
              const isEnabled = selectedSet.has(tag);
              const dev = devMap.get(m.deviceId);
              const devLabel = dev?.name || m.deviceId || '—';
              const protoLabel = dev?.protocol || '—';
              const typeAccess = `${m.type || 'number'} · ${getMappingAccessBadge(m)}`;
              return `
                <tr class="${isEnabled ? '' : 'fb-ftag-row-disabled'}" data-fb-ftag-row="${escHtml(tag)}">
                  <td style="text-align:center;">
                    <input type="checkbox" data-fb-ftag-cb="${escHtml(tag)}" ${isEnabled ? 'checked' : ''} />
                  </td>
                  <td><span class="fb-mono" style="font-weight:600;">${escHtml(tag)}</span></td>
                  <td>${escHtml(devLabel)}</td>
                  <td><span class="tia-badge info">${escHtml(protoLabel)}</span></td>
                  <td class="fb-mono" style="font-size:10.5px;">${escHtml(typeAccess)}</td>
                  <td class="fb-mono" style="font-size:10.5px;color:#596678;">${escHtml(m.unit || '—')}</td>
                  <td style="text-align:right;">
                    <span class="tia-badge ${isEnabled ? 'ok' : ''}" data-fb-ftag-status>${isEnabled ? 'ENABLED' : 'DISABLED'}</span>
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      `;
    }

    // Wire Trends -> Historian sync button
    extraSlot?.querySelector('[data-fb-sync-trends-hist]')?.addEventListener('click', () => {
      const trendTags = [...getSelectedTagSetForFeature('trends')];
      const histSelected = getSelectedTagSetForFeature('historian');
      for (const t of trendTags) histSelected.add(t);
      setFeatureTagSelection('historian', [...histSelected]);
      st.config.modules.historian = true;
      if (Array.isArray(st.config.historian?.tags)) {
        const mergedHist = new Set(st.config.historian.tags);
        for (const t of trendTags) mergedHist.add(t);
        st.config.historian.tags = [...mergedHist];
      }
      markDirty();
      showBanner('ok', `Synced ${trendTags.length} selected Trends tag(s) into Historian and enabled Historian.`);
      ctx?.showToast?.(`Synced ${trendTags.length} selected Trends tag(s) to Historian.`);
      if (isModeAActive()) {
        const activeFid = normalizeFocusFeatureId(st.focusFeatureId);
        if (activeFid === 'historian') syncModeAModuleToggleUi(activeFid);
        refreshModeABanners(activeFid);
        renderFeatureTagSelectorDynamic();
        renderFooterState();
      } else {
        renderAll();
      }
      schedulePreflight();
    });

    // Wire header toggle visible checkbox
    tableSlot.querySelector('[data-fb-ftag-check-visible]')?.addEventListener('change', (e) => {
      const next = getSelectedTagSetForFeature(activeId);
      for (const m of filtered) {
        if (e.target.checked) next.add(m.tag.trim());
        else next.delete(m.tag.trim());
      }
      setFeatureTagSelection(activeId, [...next]);
      renderFeatureTagSelectorDynamic();
      renderFooterState();
    });

    // Wire individual tag checkboxes (in-place update to preserve scroll position)
    tableSlot.querySelectorAll('[data-fb-ftag-cb]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const tag = cb.dataset.fbFtagCb;
        const next = getSelectedTagSetForFeature(activeId);
        if (cb.checked) next.add(tag);
        else next.delete(tag);
        setFeatureTagSelection(activeId, [...next]);
        const row = cb.closest('tr');
        if (row) {
          row.classList.toggle('fb-ftag-row-disabled', !cb.checked);
          const chip = row.querySelector('[data-fb-ftag-status]');
          if (chip) {
            chip.className = `tia-badge ${cb.checked ? 'ok' : ''}`;
            chip.textContent = cb.checked ? 'ENABLED' : 'DISABLED';
          }
        }
        updateSubSectionTagBadges(activeId, next.size, eligible.length);
        const hdrCb = tableSlot.querySelector('[data-fb-ftag-check-visible]');
        if (hdrCb) hdrCb.checked = filtered.length > 0 && filtered.every((m) => next.has(m.tag.trim()));
        renderFooterState();
      });
    });
  }

  function renderUnlockHeaderBadges() {
    const badgesSlot = root.querySelector('[data-fb-unlock-head-badges]');
    if (!badgesSlot) return;
    const ent = st.plan?.entitlementStatus || null;
    const fp = ent?.publicKeyFingerprint || '—';
    const validGrants = Array.isArray(ent?.grants) ? ent.grants.filter((g) => g.valid).length : 0;
    const enforced = Boolean(ent?.enforced);
    const disabledRows = getDisabledRowsForUnlockIssuer();
    const catalogLockedCount = disabledRows.filter((r) => r.source === 'catalog').length;
    const savedDisabledCount = disabledRows.filter((r) => r.source === 'saved').length;
    badgesSlot.innerHTML = `
      <span class="tia-badge ${enforced ? 'ok' : ''}">${enforced ? 'ED25519 ENFORCED' : 'OPEN (SAVE TO ENFORCE)'}</span>
      <span class="tia-badge info" title="Vendor Ed25519 Public Key Fingerprint">Key: ${escHtml(fp)}</span>
      <span class="tia-badge">${validGrants} Grant${validGrants === 1 ? '' : 's'}</span>
      <span class="tia-badge ${disabledRows.length > 0 ? 'warn' : ''}">${disabledRows.length} Locked Tag${disabledRows.length === 1 ? '' : 's'}</span>
      ${catalogLockedCount > 0 ? `<span class="tia-badge warn" title="Unselected SQLite Device Catalog registers eligible for offline unlock">${catalogLockedCount} Catalog</span>` : ''}
      ${savedDisabledCount > 0 ? `<span class="tia-badge info" title="Saved project tags disabled in one or more features">${savedDisabledCount} Saved Disabled</span>` : ''}
    `;
  }

  function renderUnlockIssuerDynamic() {
    renderUnlockHeaderBadges();
    const bannerSlot = root.querySelector('[data-fb-banner-slot]');
    if (bannerSlot) {
      bannerSlot.innerHTML = renderBannerHtml();
    }
    const summarySlot = root.querySelector('[data-fb-unlock-summary]');
    const pillsSlot = root.querySelector('[data-fb-unlock-pills-slot]');
    const tableSlot = root.querySelector('[data-fb-unlock-table-slot]');
    const applyNoteSlot = root.querySelector('[data-fb-unlock-apply-note-slot]');
    const errSlot = root.querySelector('[data-fb-unlock-err-slot]');
    const issueBtn = root.querySelector('[data-fb-issue-unlock-btn]');
    const outputSlot = root.querySelector('[data-fb-unlock-output-slot]');
    const historySlot = root.querySelector('[data-fb-unlock-history-slot]');
    if (!tableSlot) return;

    const ent = st.plan?.entitlementStatus || null;
    const allDisabledRows = getDisabledRowsForUnlockIssuer();
    const catalogCount = allDisabledRows.filter((r) => r.source === 'catalog').length;
    const savedCount = allDisabledRows.filter((r) => r.source === 'saved').length;
    const q = String(st.unlockSearch || '').trim().toLowerCase();
    const devFilter = st.unlockDeviceFilter || '__ALL__';
    const srcFilter = st.unlockSourceFilter || 'all';

    if (pillsSlot) {
      const pills = [
        { id: 'all', label: 'All Locked', count: allDisabledRows.length },
        { id: 'catalog', label: 'Unselected Catalog Registers', count: catalogCount },
        { id: 'saved', label: 'Saved Disabled Tags', count: savedCount },
      ];
      pillsSlot.innerHTML = pills.map((p) => `
        <button type="button" class="fb-unlock-pill ${srcFilter === p.id ? 'active' : ''}" data-fb-unlock-source="${escHtml(p.id)}">
          <span>${escHtml(p.label)}</span>
          <span class="fb-unlock-pill-cnt">${p.count}</span>
        </button>
      `).join('');

      pillsSlot.querySelectorAll('[data-fb-unlock-source]').forEach((btn) => {
        btn.addEventListener('click', () => {
          st.unlockSourceFilter = btn.dataset.fbUnlockSource || 'all';
          renderUnlockIssuerDynamic();
        });
      });
    }

    const filteredRows = allDisabledRows.filter((r) => {
      if (srcFilter === 'catalog' && r.source !== 'catalog') return false;
      if (srcFilter === 'saved' && r.source !== 'saved') return false;
      if (devFilter !== '__ALL__' && r.deviceId !== devFilter) return false;
      if (!q) return true;
      return `${r.tag} ${r.name || ''} ${r.pointCode || ''} ${r.displayAddress || ''} ${r.deviceName} ${r.protocol} ${r.type} ${r.unit || ''} ${r.source}`
        .toLowerCase()
        .includes(q);
    });

    const { total: selectedPairCount, tagCount: selectedTagCount } = countSelectedUnlockPairs();

    if (summarySlot) {
      summarySlot.textContent = `${selectedPairCount} permission${selectedPairCount === 1 ? '' : 's'} / ${selectedTagCount} tag${selectedTagCount === 1 ? '' : 's'}`;
    }
    if (issueBtn) {
      issueBtn.disabled = st.issuingUnlock || selectedPairCount === 0 || !ent?.canIssueGrants;
      issueBtn.innerHTML = `${winccIcon('unlock', 13)}<span>${st.issuingUnlock ? 'Signing Ed25519 Key...' : 'Generate Signed .ngxunlock Key'}</span>`;
    }
    if (applyNoteSlot) {
      applyNoteSlot.innerHTML = !ent?.enforced && catalogCount > 0
        ? `<div class="tia-alert-banner info" style="margin:0;padding:5px 8px;font-size:10.5px;">
             <span class="fb-inline-cell">
               ${winccIcon('info', 12)}
               <span><strong>Note ("Also apply locally to this project"):</strong> Because no base entitlement is enforced yet, applying a catalog unlock locally will also lock this project's base entitlement to its current saved tags first before activating the unlocked register(s) (safe, zero silent lockout).</span>
             </span>
           </div>`
        : '';
    }
    if (errSlot) {
      errSlot.innerHTML = st.unlockError
        ? `<div class="tia-alert-banner crit" style="margin-top:8px;margin-bottom:0;"><span class="fb-inline-cell">${winccIcon('error', 13)}<span>${escHtml(st.unlockError)}</span></span></div>`
        : '';
    }

    const prevScrollTop = tableSlot.scrollTop;
    if (allDisabledRows.length === 0) {
      tableSlot.innerHTML = `
        <div class="tia-empty-state" style="border:none;padding:18px 12px;">
          <div>${winccIcon('lock', 18)}</div>
          <div>
            ${!ent?.enforced
              ? 'No cryptographic base entitlement has been saved yet and no unselected SQLite catalog registers are pending. Uncheck any tags inside an individual feature sub-section and click <strong>Save Feature Configuration</strong> to lock tags behind Ed25519 entitlements.'
              : 'All registered project tags and device catalog registers are currently <strong>ENABLED</strong> across all eligible features. Uncheck tags inside a feature sub-section and save to lock them before issuing offline unlock keys.'}
          </div>
        </div>
      `;
    } else if (filteredRows.length === 0) {
      tableSlot.innerHTML = `
        <div style="padding:14px 12px;text-align:center;font-size:11px;color:#596678;">
          No locked tags or catalog registers match your current source / search / device filter (${allDisabledRows.length} total).
        </div>
      `;
    } else {
      const MAX_UNLOCK_ROWS = 250;
      const visibleRows = filteredRows.slice(0, MAX_UNLOCK_ROWS);
      tableSlot.innerHTML = `
        <table class="tia-grid">
          <thead>
            <tr>
              <th>Locked Tag / Register</th>
              <th>Address &amp; Type</th>
              <th>Device / Protocol</th>
              <th>Select Features to Unlock</th>
              <th style="width:74px;text-align:right;">Quick</th>
            </tr>
          </thead>
          <tbody>
            ${visibleRows.map((r) => {
              const chosenSet = st.unlockSelection[r.tag] || new Set();
              const allRowSelected = r.disabledFeatures.length > 0 && r.disabledFeatures.every((f) => chosenSet.has(f.id));
              const isCatalog = r.source === 'catalog';
              const srcBadge = isCatalog
                ? `<span class="tia-badge warn" style="font-size:9.5px;height:16px;">${winccIcon('lock', 10)}<span>CATALOG · LOCKED</span></span>`
                : `<span class="tia-badge info" style="font-size:9.5px;height:16px;"><span>SAVED · DISABLED</span></span>`;
              const typeUnit = `${r.type || 'number'}${r.unit ? ` (${r.unit})` : ''} · ${r.access || 'R'}`;
              return `
                <tr class="${isCatalog ? 'fb-unlock-row-catalog' : ''}" data-fb-unlock-source-row="${escHtml(r.source)}">
                  <td>
                    <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                      ${srcBadge}
                      <span class="fb-mono" style="font-weight:600;color:#1b222c;">${escHtml(r.tag)}</span>
                    </div>
                    ${r.name && r.name !== r.tag ? `<div class="fb-unlock-meta-line"><span>${escHtml(r.name)}</span>${r.pointCode ? `<span class="fb-mono">· ${escHtml(r.pointCode)}</span>` : ''}</div>` : ''}
                  </td>
                  <td>
                    <div class="fb-mono" style="font-size:10.5px;font-weight:600;color:#2c3847;">${escHtml(r.displayAddress || '—')}</div>
                    <div class="fb-muted fb-mono" style="font-size:10px;">${escHtml(typeUnit)}</div>
                  </td>
                  <td>
                    <div>${escHtml(r.deviceName)}</div>
                    <span class="tia-badge info">${escHtml(r.protocol)}</span>
                  </td>
                  <td>
                    <div class="fb-unlock-feat-list">
                      ${r.disabledFeatures.map((f) => {
                        const isChecked = chosenSet.has(f.id);
                        return `
                          <label class="fb-unlock-feat-opt ${isChecked ? 'checked' : ''}" title="Unlock ${escHtml(r.tag)} for ${escHtml(f.label)}">
                            <input type="checkbox" data-fb-unlock-tag="${escHtml(r.tag)}" data-fb-unlock-fid="${escHtml(f.id)}" ${isChecked ? 'checked' : ''} />
                            <span>${escHtml(f.short)}</span>
                          </label>
                        `;
                      }).join('')}
                      ${r.enabledFeatures.map((f) => `
                        <span class="fb-unlock-feat-on" title="Already enabled in ${escHtml(f.label)}">${winccIcon('check', 10)}<span>${escHtml(f.short)}</span></span>
                      `).join('')}
                    </div>
                  </td>
                  <td style="text-align:right;">
                    <button type="button" class="tia-btn sm" data-fb-unlock-row-all="${escHtml(r.tag)}">${allRowSelected ? 'None' : 'All'}</button>
                  </td>
                </tr>
              `;
            }).join('')}
            ${filteredRows.length > MAX_UNLOCK_ROWS ? `
              <tr>
                <td colspan="5" style="text-align:center;font-size:10.5px;color:#596678;padding:8px;background:#f4f6f9;">
                  Showing first ${MAX_UNLOCK_ROWS} of ${filteredRows.length.toLocaleString()} matching locked registers — refine search or device filter above to narrow results.
                </td>
              </tr>
            ` : ''}
          </tbody>
        </table>
      `;
    }
    tableSlot.scrollTop = prevScrollTop;

    tableSlot.querySelectorAll('[data-fb-unlock-tag]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const tag = cb.dataset.fbUnlockTag;
        const fid = cb.dataset.fbUnlockFid;
        if (!st.unlockSelection[tag]) st.unlockSelection[tag] = new Set();
        if (cb.checked) st.unlockSelection[tag].add(fid);
        else {
          st.unlockSelection[tag].delete(fid);
          if (st.unlockSelection[tag].size === 0) delete st.unlockSelection[tag];
        }
        st.unlockError = '';
        renderUnlockIssuerDynamic();
      });
    });

    tableSlot.querySelectorAll('[data-fb-unlock-row-all]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tag = btn.dataset.fbUnlockRowAll;
        const row = allDisabledRows.find((r) => r.tag === tag);
        if (!row) return;
        const existing = st.unlockSelection[tag] || new Set();
        const allChecked = row.disabledFeatures.every((f) => existing.has(f.id));
        if (allChecked) {
          delete st.unlockSelection[tag];
        } else {
          st.unlockSelection[tag] = new Set(row.disabledFeatures.map((f) => f.id));
        }
        st.unlockError = '';
        renderUnlockIssuerDynamic();
      });
    });

    if (outputSlot) {
      const issued = st.lastIssuedUnlock;
      if (!issued) {
        outputSlot.innerHTML = '';
      } else {
        const payload = issued.grant?.payload || {};
        const featSummary = Object.entries(payload.features || {})
          .map(([fid, spec]) => `${fid}: +${(spec?.enable || []).length}`)
          .join(' · ');
        const catalogUnlockedCount = Array.isArray(payload.tagMappings)
          ? payload.tagMappings.length
          : (Array.isArray(payload.catalogPoints) ? payload.catalogPoints.length : 0);
        outputSlot.innerHTML = `
          <div class="fb-unlock-output">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
              <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                <span class="tia-badge ok">${winccIcon('check', 11)}<span>SIGNED ED25519 UNLOCK KEY READY</span></span>
                <span class="tia-badge info">${escHtml(payload.grantId || 'grant')}</span>
                <span class="tia-badge">Key: ${escHtml(issued.keyFingerprint || '—')}</span>
                ${catalogUnlockedCount > 0 ? `<span class="tia-badge warn">+${catalogUnlockedCount} Catalog Register${catalogUnlockedCount === 1 ? '' : 's'}</span>` : ''}
                ${issued.appliedLocally ? '<span class="tia-badge ok">APPLIED LOCALLY</span>' : '<span class="tia-badge">OFFLINE KEY ONLY</span>'}
              </div>
              <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                <button type="button" class="tia-btn sm primary" data-fb-copy-unlock-token>
                  ${winccIcon(st.copiedToken ? 'check' : 'edit', 12)}<span>${st.copiedToken ? 'Copied Token' : 'Copy Signed Token'}</span>
                </button>
                <button type="button" class="tia-btn sm" data-fb-dl-unlock-file>
                  ${winccIcon('download', 12)}<span>Download .ngxunlock</span>
                </button>
              </div>
            </div>
            <div style="font-size:11px;color:#364252;">
              <strong>Scope:</strong> ${escHtml(featSummary || '—')} · <strong>Issued By:</strong> ${escHtml(payload.issuedBy || 'NGX Engineer')}${payload.note ? ` · <strong>Note:</strong> ${escHtml(payload.note)}` : ''}
            </div>
            <textarea class="fb-unlock-token" readonly data-fb-unlock-token-ta>${escHtml(issued.token || '')}</textarea>
            <div class="fb-muted" style="font-size:10.5px;">
              Deliver this token or <code class="fb-mono">${escHtml(issued.filename || 'unlock.ngxunlock')}</code> to the client site. Zero ZIP rebuild required — standalone runtime verifies Ed25519 offline and activates tags immediately.
            </div>
          </div>
        `;

        outputSlot.querySelector('[data-fb-copy-unlock-token]')?.addEventListener('click', async () => {
          try {
            await copyTextToClipboard(issued.token || '');
            st.copiedToken = true;
            ctx?.showToast?.('Copied signed Ed25519 unlock token to clipboard.');
            renderUnlockIssuerDynamic();
            setTimeout(() => {
              if (st.mounted && st.copiedToken) {
                st.copiedToken = false;
                renderUnlockIssuerDynamic();
              }
            }, 2500);
          } catch {
            st.unlockError = 'Clipboard access denied by browser. Select the token box and press Ctrl+C.';
            renderUnlockIssuerDynamic();
          }
        });

        outputSlot.querySelector('[data-fb-dl-unlock-file]')?.addEventListener('click', () => {
          const content = `${JSON.stringify(issued.grant, null, 2)}\n`;
          const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
          const dlName = issued.filename || `ngx-unlock-${slugId(st.projectId)}.ngxunlock`;
          triggerBlobDownload(blob, dlName);
          ctx?.showToast?.(`Downloaded ${dlName}`);
        });
      }
    }

    if (historySlot) {
      const grants = Array.isArray(ent?.grants) ? ent.grants : [];
      if (grants.length === 0) {
        historySlot.innerHTML = '';
      } else {
        historySlot.innerHTML = `
          <div style="margin-top:10px;padding-top:8px;border-top:1px solid #c8d0dc;">
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:5px;">
              <span class="fb-field-lbl" style="margin:0;">Signed Entitlement Grant Audit Trail (${grants.length})</span>
              ${ent?.tamperDetected
                ? `<span class="tia-badge crit">${winccIcon('warning', 11)}<span>TAMPER DETECTED (${ent.tamperedCount})</span></span>`
                : `<span class="tia-badge ok">${winccIcon('check', 11)}<span>VERIFIED CHAIN</span></span>`}
            </div>
            <table class="tia-grid">
              <thead>
                <tr>
                  <th style="width:90px;">Type</th>
                  <th>Grant ID</th>
                  <th>Issued By / Note</th>
                  <th style="width:140px;text-align:right;">Timestamp</th>
                </tr>
              </thead>
              <tbody>
                ${grants.slice().reverse().map((g) => `
                  <tr>
                    <td><span class="tia-badge ${g.valid ? (g.grantType === 'unlock' ? 'ok' : 'info') : 'crit'}">${escHtml(String(g.grantType || 'grant').toUpperCase())}</span></td>
                    <td class="fb-mono">${escHtml(g.grantId)}</td>
                    <td>${escHtml(g.issuedBy || 'NGX Engineer')}${g.note ? ` — ${escHtml(g.note)}` : ''}</td>
                    <td class="fb-mono" style="text-align:right;color:#596678;">${escHtml(formatDateTime(g.appliedAt || g.issuedAt))}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        `;
      }
    }
  }

  function renderPreflightSection() {
    const slot = root.querySelector('[data-fb-preflight-body]');
    if (!slot) return;
    const pf = st.preflight || { ok: true, blockers: [], warnings: [], info: [], summary: {} };
    const sum = pf.summary || {};
    const builds = Array.isArray(st.plan?.builds) ? st.plan.builds : [];
    const projId = st.plan?.project?.id || st.projectId;
    const rev = st.plan?.featureState?.configRevision || 0;

    slot.innerHTML = `
      <div class="fb-preflight-metrics">
        <div class="fb-metric-box">
          <div class="fb-metric-k">Gate Status</div>
          <div class="fb-metric-v" style="color:${pf.blockers.length ? '#c42b2b' : pf.warnings.length ? '#b8610d' : '#1f7a3e'};">
            ${pf.blockers.length ? `${pf.blockers.length} BLOCKER` : pf.warnings.length ? `PASS (${pf.warnings.length} WARN)` : 'READY'}
          </div>
        </div>
        <div class="fb-metric-box">
          <div class="fb-metric-k">Est. SQLite (90d)</div>
          <div class="fb-metric-v fb-mono">${Number(sum.estimatedStorageMbPer90d || 0).toFixed(2)} MB</div>
        </div>
        <div class="fb-metric-box">
          <div class="fb-metric-k">Reg. Collisions</div>
          <div class="fb-metric-v fb-mono" style="color:${Number(sum.collisionCount || 0) > 0 ? '#b8610d' : '#1f7a3e'};">${Number(sum.collisionCount || 0)}</div>
        </div>
        <div class="fb-metric-box">
          <div class="fb-metric-k">Stable Project ID</div>
          <div class="fb-metric-v fb-mono" style="font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escHtml(projId)}">${escHtml(projId.slice(0, 14))}${projId.length > 14 ? '...' : ''} · r${rev}</div>
        </div>
      </div>

      <div class="fb-gate-list">
        ${pf.blockers.map((b) => `
          <div class="tia-alert-banner crit">
            <span class="fb-inline-cell">${winccIcon('error', 13)}<span><strong>BLOCKER · ${escHtml(b.code)}:</strong> ${escHtml(b.message)}</span></span>
          </div>
        `).join('')}
        ${pf.warnings.map((w) => `
          <div class="tia-alert-banner warn">
            <span class="fb-inline-cell">${winccIcon('warning', 13)}<span><strong>WARN · ${escHtml(w.code)}:</strong> ${escHtml(w.message)}</span></span>
            ${w.suggestion?.action === 'enable_module' && w.suggestion?.moduleId ? `
              <button type="button" class="tia-btn sm primary" data-fb-autofix-mod="${escHtml(w.suggestion.moduleId)}">
                ${winccIcon('check', 11)}<span>${escHtml(w.suggestion.label || 'Fix')}</span>
              </button>` : ''}
          </div>
        `).join('')}
        ${pf.info.map((inf) => `
          <div class="tia-alert-banner info">
            <span class="fb-inline-cell">${winccIcon('info', 13)}<span><strong>INFO:</strong> ${escHtml(inf.message)}</span></span>
          </div>
        `).join('')}
        ${pf.blockers.length === 0 && pf.warnings.length === 0 && pf.info.length === 0 ? `
          <div class="tia-alert-banner ok">
            <span class="fb-inline-cell">${winccIcon('check', 13)}<span><strong>ALL CHECKS PASSED:</strong> ${Number(sum.deviceCount || 0)} real device(s), ${Number(sum.tagCount || 0)} registered tag(s), zero blockers, stable project_id guaranteed across rebuilds.</span></span>
          </div>
        ` : ''}
      </div>

      ${builds.length > 0 ? `
        <div class="fb-builds-block">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:5px;">
            <span class="fb-field-lbl" style="margin:0;">Archived Runnable ZIP Builds (${builds.length})</span>
            <span class="fb-mono fb-muted" style="font-size:10px;">ngx-projects.sqlite</span>
          </div>
          <table class="tia-grid">
            <thead>
              <tr>
                <th>Archive Filename</th>
                <th style="width:140px;">Built At</th>
                <th style="width:82px;text-align:right;">Size</th>
                <th style="width:105px;text-align:right;">Action</th>
              </tr>
            </thead>
            <tbody>
              ${builds.slice(0, 8).map((b) => `
                <tr>
                  <td class="fb-mono" style="font-weight:600;">${escHtml(b.filename)}</td>
                  <td class="fb-mono" style="color:#596678;">${escHtml(formatDateTime(b.created_at))}</td>
                  <td class="fb-mono" style="text-align:right;">${escHtml(formatBytes(b.size))}</td>
                  <td style="text-align:right;">
                    <a class="tia-btn sm" href="${escHtml(st.apiBase)}/builds/${encodeURIComponent(b.id)}/download?projectId=${encodeURIComponent(st.projectId)}" download="${escHtml(b.filename)}" style="text-decoration:none;">
                      ${winccIcon('download', 12)}<span>Download</span>
                    </a>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      ` : ''}
    `;

    slot.querySelectorAll('[data-fb-autofix-mod]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const modId = btn.dataset.fbAutofixMod;
        if (!modId || !st.config) return;
        st.config.modules[modId] = true;
        if (modId === 'design-studio') {
          st.config.designStudio = {
            ...(st.config.designStudio || {}),
            enabled: true,
            viewMode: normalizeDesignStudioViewMode(st.config.designStudio?.viewMode),
          };
        }
        if (modId === 'ask-ai') {
          st.config.askAi = {
            ...(st.config.askAi || {}),
            enabled: true,
            dbEngine: normalizeAskAiDbEngine(st.config.askAi?.dbEngine),
          };
        }
        markDirty();
        renderAll();
        schedulePreflight();
      });
    });
  }

  function renderFooterState() {
    const saveBtns = root.querySelectorAll('[data-fb-save-build]');
    const overviewBtn = root.querySelector('[data-fb-open-overview]');
    const zipBtns = root.querySelectorAll('[data-fb-export-zip]');
    const hasBlockers = (st.preflight?.blockers?.length || 0) > 0;
    const isBuilt = Boolean(st.plan?.featureState?.configured);

    saveBtns.forEach((btn) => {
      btn.disabled = st.saving || hasBlockers;
      const defaultLbl = btn.dataset.fbSaveLabel || 'Save Feature Configuration';
      const label = st.saving ? 'Saving & Building...' : (st.dirty ? `${defaultLbl} *` : defaultLbl);
      btn.innerHTML = `${winccIcon('save', 13)}<span>${escHtml(label)}</span>`;
    });

    if (overviewBtn) {
      overviewBtn.disabled = !isBuilt || st.saving;
    }

    zipBtns.forEach((btn) => {
      if (btn.closest('[data-fb-export-dropdown]')) return;
      btn.disabled = st.exporting || st.saving || hasBlockers;
      const label = st.exporting ? 'Packaging ZIP...' : 'Download Runnable Project (.ZIP)';
      btn.innerHTML = `${winccIcon('download', 13)}<span>${escHtml(label)}</span>`;
    });

    updateExportDropdownState(root, {
      exportMode: st.exportMode,
      includeCatalog: st.includeCatalog,
      exporting: st.exporting,
      disabled: !st.projectId || st.saving || hasBlockers,
    });
  }

  function renderBannerHtml() {
    if (!st.banner) return '';
    const isOk = st.banner.type === 'ok';
    return `
      <div class="tia-alert-banner ${isOk ? 'ok' : 'crit'}" style="margin-bottom:0;">
        <span class="fb-inline-cell">
          ${winccIcon(isOk ? 'check' : 'error', 13)}
          <span>${escHtml(st.banner.text)}</span>
        </span>
      </div>
    `;
  }

  function renderDiffPreviewHtml() {
    if (!st.diffPreview) return '';
    const d = st.diffPreview.diff || {};
    const modChanges = Object.entries(d.modules || {});
    const histChanges = Object.entries(d.historian || {});
    const designViewChange = d.designStudio?.viewMode
      ? formatDesignStudioModeLabel(d.designStudio.viewMode, 'long')
      : '';
    const askAiDbChange = d.askAi?.dbEngine
      ? formatAskAiDbEngineLabel(d.askAi.dbEngine, 'short')
      : '';
    const alarmAdds = Array.isArray(d.alarmsToAdd) ? d.alarmsToAdd : [];
    const notes = Array.isArray(d.notes) ? d.notes : [];
    const warnings = Array.isArray(d.warnings) ? d.warnings : [];
    const metaLabel = st.diffPreview.mode === 'ai'
      ? `AI (${st.diffPreview.aiMeta?.provider || 'provider'}${st.diffPreview.aiMeta?.model ? ' · ' + st.diffPreview.aiMeta.model : ''})`
      : 'Local Deterministic Parser';

    return `
      <div class="fb-diff-card">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
            <span class="tia-badge info">PROPOSED DIFF PREVIEW</span>
            <span class="tia-badge">${escHtml(metaLabel)}</span>
            ${d.preset ? `<span class="tia-badge ok">Preset: ${escHtml(d.preset)}</span>` : ''}
          </div>
          <div style="display:flex;gap:5px;">
            <button type="button" class="tia-btn sm primary" data-fb-apply-diff>${winccIcon('check', 11)}<span>Apply Diff</span></button>
            <button type="button" class="tia-btn sm" data-fb-discard-diff>${winccIcon('close', 11)}<span>Discard</span></button>
          </div>
        </div>
        <div style="display:flex;gap:12px;flex-wrap:wrap;font-size:11px;color:#364252;">
          ${modChanges.length ? `<div><strong style="color:#1b222c;">Modules:</strong> ${modChanges.map(([k, v]) => `<span class="tia-badge ${v ? 'ok' : ''}" style="margin-left:3px;">${escHtml(k)}: ${v ? 'ON' : 'OFF'}</span>`).join('')}</div>` : ''}
          ${designViewChange ? `<div><strong style="color:#1b222c;">Design Studio:</strong> <span class="tia-badge info" style="margin-left:3px;">${escHtml(designViewChange)}</span></div>` : ''}
          ${askAiDbChange ? `<div><strong style="color:#1b222c;">Ask AI Database:</strong> <span class="tia-badge info" style="margin-left:3px;">${escHtml(askAiDbChange)}</span></div>` : ''}
          ${histChanges.length ? `<div><strong style="color:#1b222c;">Historian:</strong> ${histChanges.map(([k, v]) => `<code class="fb-mono">${escHtml(k)}=${escHtml(Array.isArray(v) ? `${v.length} tags` : String(v))}</code>`).join(' ')}</div>` : ''}
          ${alarmAdds.length ? `<div><strong style="color:#1b222c;">Draft Alarms (+${alarmAdds.length}):</strong> ${alarmAdds.map((a) => `<code class="fb-mono">${escHtml(a.tag)} ${escHtml(a.operator)} ${escHtml(String(a.threshold))}</code>`).join(' ')}</div>` : ''}
        </div>
        ${notes.length ? `<div style="font-size:11px;color:#364252;">${notes.map((n) => `• ${escHtml(n)}`).join('<br/>')}</div>` : ''}
        ${warnings.length ? `<div style="font-size:11px;color:#b8610d;">${warnings.map((w) => `<span class="fb-inline-cell">${winccIcon('warning', 12)}<span>${escHtml(w)}</span></span>`).join('<br/>')}</div>` : ''}
      </div>
    `;
  }

  function renderActionFooterHtml({ saveLabel = 'Save Feature', showOverviewBtn = false } = {}) {
    return `
      <footer class="fb-action-bar">
        <div class="fb-export-opts">
          <label class="fb-radio-lbl">
            <input type="radio" name="fbExportMode" value="standard" ${st.exportMode === 'standard' ? 'checked' : ''} />
            <span>Standard Runnable ZIP</span>
          </label>
          <label class="fb-radio-lbl">
            <input type="radio" name="fbExportMode" value="offline-bundle" ${st.exportMode === 'offline-bundle' ? 'checked' : ''} />
            <span>Offline Plant Bundle ZIP</span>
          </label>
          <label class="fb-radio-lbl">
            <input type="checkbox" data-fb-include-catalog ${st.includeCatalog ? 'checked' : ''} />
            <span>Include Device Catalog</span>
          </label>
          <span class="fb-toolbar-hint">
            ${winccIcon('info', 12)}<span>Top toolbar Download is also ready once saved.</span>
          </span>
        </div>

        <div class="fb-footer-btns">
          <button type="button" class="tia-btn primary" data-fb-save-build data-fb-save-label="${escHtml(saveLabel)}">
            ${winccIcon('save', 13)}<span>${escHtml(saveLabel)}</span>
          </button>
          ${showOverviewBtn ? `
            <button type="button" class="tia-btn" data-fb-open-overview>
              ${winccIcon('feature-overview', 13)}<span>Open Live Overview</span>
            </button>
          ` : ''}
          <button type="button" class="tia-btn" data-fb-export-zip>
            ${winccIcon('download', 13)}<span>Download Runnable Project (.ZIP)</span>
          </button>
        </div>
      </footer>
    `;
  }

  function renderHistorianPolicyFieldsetHtml() {
    const mappings = getMappings();
    const readableMappings = mappings.filter((m) => m && m.enabled !== false && m.access !== 'write' && m.tag);
    const hMode = getHistorianMode();
    const selectedHistTags = new Set(Array.isArray(st.config.historian.tags) ? st.config.historian.tags : []);
    const filteredTagPicker = readableMappings.filter((m) => {
      const q = String(st.tagFilterText || '').trim().toLowerCase();
      if (!q) return true;
      return `${m.tag} ${m.type || ''} ${m.unit || ''}`.toLowerCase().includes(q);
    });

    return `
      <section class="tia-fieldset">
        <div class="tia-fieldset-title">
          <span class="fb-inline-cell">${winccIcon('feature-historian', 14)}<span>Historian Archival Policy</span></span>
          <div style="display:flex;gap:4px;flex-wrap:wrap;">
            <button type="button" class="tia-btn sm primary" data-fb-bind-numeric>Bind All Numeric (5s)</button>
            <button type="button" class="tia-btn sm" data-fb-bind-all>Bind All Tags</button>
          </div>
        </div>

        <div class="fb-hist-grid">
          <div>
            <label class="fb-field-lbl" for="fbHistInterval">Interval (ms)</label>
            <input class="tia-input fb-mono" id="fbHistInterval" type="number" min="250" step="250" value="${escHtml(String(st.config.historian.intervalMs ?? 5000))}" />
          </div>
          <div>
            <label class="fb-field-lbl" for="fbHistDeadband">COV Deadband</label>
            <input class="tia-input fb-mono" id="fbHistDeadband" type="number" min="0" step="0.1" value="${escHtml(String(st.config.historian.covDeadband ?? 0))}" />
          </div>
          <div>
            <label class="fb-field-lbl" for="fbHistRetention">Retention (Days)</label>
            <input class="tia-input fb-mono" id="fbHistRetention" type="number" min="1" step="1" value="${escHtml(String(st.config.historian.retentionDays ?? 90))}" />
          </div>
          <div>
            <label class="fb-field-lbl" for="fbHistMode">Archival Scope Mode</label>
            <select class="tia-select" id="fbHistMode">
              <option value="ALL_NUMERIC" ${hMode === 'ALL_NUMERIC' ? 'selected' : ''}>ALL_NUMERIC</option>
              <option value="ALL" ${hMode === 'ALL' ? 'selected' : ''}>ALL TAGS</option>
              <option value="SELECTED" ${hMode === 'SELECTED' ? 'selected' : ''}>SELECTED (${selectedHistTags.size})</option>
            </select>
          </div>
        </div>

        ${hMode === 'SELECTED' ? `
          <div style="margin-top:8px;padding-top:8px;border-top:1px solid #d5dce6;">
            <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
              <input class="tia-input" data-fb-tag-filter type="text" placeholder="Filter exact registered tags..." value="${escHtml(st.tagFilterText)}" style="flex:1;min-width:160px;" />
              <button type="button" class="tia-btn sm" data-fb-hist-sel-all>Select Shown</button>
              <button type="button" class="tia-btn sm" data-fb-hist-sel-none>Clear</button>
            </div>
            <div class="fb-tag-picker">
              ${filteredTagPicker.length === 0
                ? '<div class="fb-muted" style="padding:4px;">No registered readable tags match filter.</div>'
                : filteredTagPicker.map((m) => `
                  <label class="fb-tag-opt">
                    <input type="checkbox" data-fb-hist-tag="${escHtml(m.tag)}" ${selectedHistTags.has(m.tag) ? 'checked' : ''} />
                    <span class="fb-mono" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escHtml(m.tag)}">${escHtml(m.tag)}</span>
                  </label>
                `).join('')}
            </div>
          </div>
        ` : ''}
      </section>
    `;
  }

  function renderAlarmsPolicyFieldsetHtml() {
    const devices = getDevices();
    const mappings = getMappings();
    const readableMappings = mappings.filter((m) => m && m.enabled !== false && m.access !== 'write' && m.tag);
    const rules = Array.isArray(st.config.alarms?.rules) ? st.config.alarms.rules : [];
    const deviceTagCounts = st.plan?.commSummary?.deviceTagCounts || {};

    return `
      <section class="tia-fieldset">
        <div class="tia-fieldset-title">
          <span class="fb-inline-cell">${winccIcon('feature-alarms', 14)}<span>ISA-18.2 Alarm Rules (${rules.length})</span></span>
          <div style="display:flex;gap:4px;flex-wrap:wrap;">
            <button type="button" class="tia-btn sm primary" data-fb-add-rule>${winccIcon('add', 11)}<span>Add Draft Alarm Rule</span></button>
            ${rules.length > 0 ? `<button type="button" class="tia-btn sm danger" data-fb-clear-rules>${winccIcon('delete', 11)}<span>Clear All Rules</span></button>` : ''}
          </div>
        </div>

        ${devices.length > 0 ? `
          <div style="margin-bottom:8px;">
            <div class="fb-field-lbl">Per-Device Bulk Draft Generators (${devices.length} Device${devices.length === 1 ? '' : 's'})</div>
            <div class="fb-dev-bulk-wrap">
              <table class="tia-grid">
                <thead>
                  <tr>
                    <th>Device</th>
                    <th style="width:120px;">Protocol</th>
                    <th style="width:74px;text-align:right;">Tags</th>
                    <th style="width:270px;text-align:right;">Bulk Alarm Drafts</th>
                  </tr>
                </thead>
                <tbody>
                  ${devices.map((dev) => {
                    const tCount = Number(deviceTagCounts[dev.id] || 0);
                    return `
                      <tr>
                        <td style="font-weight:600;">${escHtml(dev.name || dev.id)}</td>
                        <td><span class="tia-badge info">${escHtml(dev.protocol || 'unassigned')}</span></td>
                        <td class="fb-mono" style="text-align:right;">${tCount}</td>
                        <td style="text-align:right;">
                          <div style="display:inline-flex;gap:4px;flex-wrap:wrap;">
                            <button type="button" class="tia-btn sm" data-fb-bulk-dev="${escHtml(dev.id)}" data-fb-bulk-tpl="high-limit" title="Add draft High-Limit alarm rules for numeric tags">+ Hi Drafts</button>
                            <button type="button" class="tia-btn sm" data-fb-bulk-dev="${escHtml(dev.id)}" data-fb-bulk-tpl="low-limit" title="Add draft Low-Limit alarm rules for numeric tags">+ Lo Drafts</button>
                            <button type="button" class="tia-btn sm" data-fb-bulk-dev="${escHtml(dev.id)}" data-fb-bulk-tpl="bool-fault" title="Add draft Fault alarm rules for boolean tags">+ Bool Drafts</button>
                          </div>
                        </td>
                      </tr>
                    `;
                  }).join('')}
                </tbody>
              </table>
            </div>
          </div>
        ` : ''}

        ${rules.length === 0 ? `
          <div class="tia-empty-state" style="padding:14px 12px;">
            <div>No ISA-18.2 alarm rules configured yet. Click <strong>Add Draft Alarm Rule</strong> or use the per-device bulk draft buttons above.</div>
          </div>
        ` : `
          <div class="fb-rules-wrap">
            <table class="tia-grid">
              <thead>
                <tr>
                  <th style="width:32px;text-align:center;">On</th>
                  <th>Rule Name</th>
                  <th>Registered Tag</th>
                  <th style="width:62px;">Op</th>
                  <th style="width:80px;">Threshold</th>
                  <th style="width:94px;">Priority</th>
                  <th style="width:76px;">Delay ms</th>
                  <th style="width:34px;text-align:center;">Del</th>
                </tr>
              </thead>
              <tbody>
                ${rules.map((r, idx) => `
                  <tr data-fb-rule-idx="${idx}">
                    <td style="text-align:center;">
                      <input type="checkbox" data-fb-rule-field="enabled" ${r.enabled ? 'checked' : ''} title="Enable rule on runtime activation" />
                    </td>
                    <td>
                      <input class="tia-input fb-rule-inp" data-fb-rule-field="name" value="${escHtml(r.name || '')}" style="min-width:110px;" />
                    </td>
                    <td>
                      <select class="tia-select fb-rule-inp" data-fb-rule-field="tag" style="min-width:130px;">
                        ${!readableMappings.some((m) => m.tag === r.tag) && r.tag
                          ? `<option value="${escHtml(r.tag)}" selected>[UNREGISTERED] ${escHtml(r.tag)}</option>`
                          : ''}
                        ${readableMappings.map((m) => `<option value="${escHtml(m.tag)}" ${m.tag === r.tag ? 'selected' : ''}>${escHtml(m.tag)} (${escHtml(m.type || 'num')})</option>`).join('')}
                      </select>
                    </td>
                    <td>
                      <select class="tia-select fb-rule-inp" data-fb-rule-field="operator">
                        ${ALARM_OPERATORS.map((op) => `<option value="${escHtml(op)}" ${r.operator === op ? 'selected' : ''}>${escHtml(op)}</option>`).join('')}
                      </select>
                    </td>
                    <td>
                      <input class="tia-input fb-mono fb-rule-inp" data-fb-rule-field="threshold" value="${escHtml(r.threshold === null || r.threshold === undefined ? '' : String(r.threshold))}" />
                    </td>
                    <td>
                      <select class="tia-select fb-rule-inp" data-fb-rule-field="priority">
                        ${ALARM_PRIORITIES.map((pr) => `<option value="${pr}" ${String(r.priority || 'MEDIUM').toUpperCase() === pr ? 'selected' : ''}>${pr}</option>`).join('')}
                      </select>
                    </td>
                    <td>
                      <input class="tia-input fb-mono fb-rule-inp" type="number" min="0" step="500" data-fb-rule-field="delayMs" value="${escHtml(String(r.delayMs || 0))}" />
                    </td>
                    <td style="text-align:center;">
                      <button type="button" class="tia-btn sm danger" data-fb-del-rule="${idx}" title="Remove alarm rule">${winccIcon('close', 11)}</button>
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        `}
      </section>
    `;
  }

  // ==================== MODE A: INDIVIDUAL FEATURE SUB-SECTION ====================
  function renderModeABottomBodyHtml(fid, activeBottomTab) {
    const meta = FEATURE_SUBSECTIONS[fid];
    const devices = getDevices();
    const isOn = st.config.modules[fid] === true;
    const designViewMode = normalizeDesignStudioViewMode(st.config?.designStudio?.viewMode);
    const design2dActive = isOn && (designViewMode === '2d' || designViewMode === 'both');
    const design3dActive = isOn && (designViewMode === '3d' || designViewMode === 'both');
    const designSplitActive = isOn && designViewMode === 'both';
    const designStatusHint = !isOn
      ? `Design Studio is disabled in this runtime build — both 2D P&ID / HMI and 3D Digital Twin views are excluded until enabled (selected preset mode: ${formatDesignStudioModeLabel(designViewMode, 'long')}).`
      : designViewMode === '2d'
        ? 'Active in runtime: 2D P&ID / HMI view is ENABLED · 3D Digital Twin and Split 2D+3D views are DISABLED.'
        : designViewMode === '3d'
          ? 'Active in runtime: 3D Digital Twin view is ENABLED · 2D P&ID / HMI and Split 2D+3D views are DISABLED.'
          : 'Active in runtime: 2D P&ID / HMI, 3D Digital Twin, and Split 2D + 3D views are ALL ENABLED.';

    if (activeBottomTab === 'tags' && meta.hasTags) {
      return `
        <div class="fb-ftag-controls">
          <div class="fb-search-wrap">
            <span class="fb-search-ico">${winccIcon('search', 12)}</span>
            <input
              type="text"
              class="tia-input"
              data-fb-ftag-search
              value="${escHtml(st.ftagSearch)}"
              placeholder="Search tags by name, device, protocol, unit..."
            />
          </div>
          <select class="tia-select fb-dev-sel" data-fb-ftag-dev-filter aria-label="Filter tags by device">
            <option value="__ALL__" ${st.ftagDeviceFilter === '__ALL__' ? 'selected' : ''}>All Devices (${devices.length})</option>
            ${devices.map((dev) => `
              <option value="${escHtml(dev.id)}" ${st.ftagDeviceFilter === dev.id ? 'selected' : ''}>${escHtml(dev.name || dev.id)}</option>
            `).join('')}
          </select>
          <button type="button" class="tia-btn sm" data-fb-ftag-sel-all>Select All</button>
          <button type="button" class="tia-btn sm" data-fb-ftag-sel-filtered>Select Filtered</button>
          <button type="button" class="tia-btn sm" data-fb-ftag-clear-all>Clear All</button>
          <span data-fb-ftag-actions-extra></span>
        </div>
        <div class="fb-table-scroll" data-fb-ftag-table-slot></div>
      `;
    }

    if (activeBottomTab === 'policy') {
      if (fid === 'historian') return renderHistorianPolicyFieldsetHtml();
      if (fid === 'alarms') return renderAlarmsPolicyFieldsetHtml();
    }

    if (fid === 'ask-ai' && activeBottomTab === 'database') {
      const askAiDbEngine = normalizeAskAiDbEngine(st.config?.askAi?.dbEngine);
      const askAiRuntimeHint = !isOn
        ? `Ask AI is disabled in this runtime build — enable the feature above to include it (configured database engine: ${formatAskAiDbEngineLabel(askAiDbEngine, 'long')}).`
        : askAiDbEngine === 'postgres'
          ? 'Active in runtime: Ask AI connects to PostgreSQL 16 using the existing mod_ngx_ai schema configured in .env.'
          : 'Active in runtime: Ask AI uses a dedicated local data/ask-ai.sqlite file on the client PC (no PostgreSQL setup, no password, no conflict with runtime.sqlite historian writes).';

      return `
        <section class="tia-fieldset" data-fb-ask-ai-db-panel>
          <div class="tia-fieldset-title">
            <span class="fb-inline-cell">${winccIcon('feature-ask-ai', 14)}<span>Ask AI — Database Engine Configuration</span></span>
            <span class="tia-badge ${isOn ? 'info' : ''}">${isOn ? escHtml(formatAskAiDbEngineLabel(askAiDbEngine, 'short')) : 'DISABLED'}</span>
          </div>

          <div class="fb-field-lbl" style="margin-bottom:6px;">Select Ask AI Storage Engine</div>
          <div class="fb-askai-db-grid" role="group" aria-label="Ask AI Database Engine">
            <button
              type="button"
              class="fb-design-mode-card ${askAiDbEngine === 'sqlite' ? 'active' : ''}"
              data-fb-askai-db="sqlite"
              aria-pressed="${askAiDbEngine === 'sqlite' ? 'true' : 'false'}"
            >
              <div class="fb-design-mode-card-head">
                <span class="fb-design-mode-title">SQLite (Local PC)</span>
                ${askAiDbEngine === 'sqlite' ? '<span class="tia-badge ok">SELECTED</span>' : '<span class="tia-badge">DEFAULT · ZERO SETUP</span>'}
              </div>
              <div class="fb-design-mode-desc">Auto-creates a dedicated local data/ask-ai.sqlite database via built-in Node.js SQLite. Zero server setup, zero password, instant Go/Run, ZIP &amp; .exe startup.</div>
            </button>

            <button
              type="button"
              class="fb-design-mode-card ${askAiDbEngine === 'postgres' ? 'active' : ''}"
              data-fb-askai-db="postgres"
              aria-pressed="${askAiDbEngine === 'postgres' ? 'true' : 'false'}"
            >
              <div class="fb-design-mode-card-head">
                <span class="fb-design-mode-title">PostgreSQL 16 (Enterprise)</span>
                ${askAiDbEngine === 'postgres' ? '<span class="tia-badge ok">SELECTED</span>' : '<span class="tia-badge">SERVER</span>'}
              </div>
              <div class="fb-design-mode-desc">Connects to client&#39;s PostgreSQL 16 + TimescaleDB server using the existing mod_ngx_ai schema for enterprise full-text RAG &amp; centralized storage.</div>
            </button>
          </div>

          <div class="tia-alert-banner ${isOn ? 'ok' : 'info'}" style="margin-bottom:8px;" data-fb-askai-db-status-hint>
            <span class="fb-inline-cell">
              ${winccIcon(isOn ? 'check' : 'info', 13)}
              <span>${escHtml(askAiRuntimeHint)}</span>
            </span>
          </div>

          <dl class="tia-prop-grid">
            <dt>Module Status</dt><dd><span class="tia-badge ${isOn ? 'ok' : ''}">${isOn ? 'ENABLED IN BUILD' : 'DISABLED'}</span></dd>
            <dt>Selected Database Engine</dt><dd class="fb-mono">${escHtml(formatAskAiDbEngineLabel(askAiDbEngine, 'long'))}</dd>
            <dt>Client PC Setup</dt><dd>${askAiDbEngine === 'postgres' ? 'Requires PostgreSQL 16 Server &amp; .env' : 'Zero Setup — Auto-Initialized'}</dd>
            <dt>Isolation</dt><dd class="fb-mono">${askAiDbEngine === 'postgres' ? 'PostgreSQL mod_ngx_ai Schema' : 'Dedicated data/ask-ai.sqlite (WAL)'}</dd>
          </dl>
        </section>
      `;
    }

    if (fid === 'design-studio') {
      return `
        <section class="tia-fieldset" data-fb-design-studio-panel>
          <div class="tia-fieldset-title">
            <span class="fb-inline-cell">${winccIcon('feature-design', 14)}<span>Design (2D / 3D Studio) — Runtime View Mode</span></span>
            <button type="button" class="tia-btn sm primary" data-fb-open-design-studio>
              ${winccIcon('feature-design', 12)}<span>Open Design Studio →</span>
            </button>
          </div>

          <div class="fb-field-lbl" style="margin-bottom:6px;">Select Runtime Visualization Mode</div>
          <div class="fb-design-mode-grid" role="group" aria-label="Design Studio View Mode">
            <button
              type="button"
              class="fb-design-mode-card ${designViewMode === '2d' ? 'active' : ''}"
              data-fb-design-mode="2d"
              aria-pressed="${designViewMode === '2d' ? 'true' : 'false'}"
            >
              <div class="fb-design-mode-card-head">
                <span class="fb-design-mode-title">2D</span>
                ${designViewMode === '2d' ? '<span class="tia-badge ok">SELECTED</span>' : '<span class="tia-badge">2D ONLY</span>'}
              </div>
              <div class="fb-design-mode-desc">2D P&amp;ID / HMI enabled · 3D disabled</div>
            </button>

            <button
              type="button"
              class="fb-design-mode-card ${designViewMode === '3d' ? 'active' : ''}"
              data-fb-design-mode="3d"
              aria-pressed="${designViewMode === '3d' ? 'true' : 'false'}"
            >
              <div class="fb-design-mode-card-head">
                <span class="fb-design-mode-title">3D</span>
                ${designViewMode === '3d' ? '<span class="tia-badge ok">SELECTED</span>' : '<span class="tia-badge">3D ONLY</span>'}
              </div>
              <div class="fb-design-mode-desc">3D Digital Twin enabled · 2D disabled</div>
            </button>

            <button
              type="button"
              class="fb-design-mode-card ${designViewMode === 'both' ? 'active' : ''}"
              data-fb-design-mode="both"
              aria-pressed="${designViewMode === 'both' ? 'true' : 'false'}"
            >
              <div class="fb-design-mode-card-head">
                <span class="fb-design-mode-title">2D + 3D</span>
                ${designViewMode === 'both' ? '<span class="tia-badge ok">SELECTED</span>' : '<span class="tia-badge">FULL</span>'}
              </div>
              <div class="fb-design-mode-desc">Both 2D &amp; 3D + Split view enabled</div>
            </button>
          </div>

          <div class="tia-alert-banner ${isOn ? 'ok' : 'info'}" style="margin-bottom:8px;" data-fb-design-status-hint>
            <span class="fb-inline-cell">
              ${winccIcon(isOn ? 'check' : 'info', 13)}
              <span>${escHtml(designStatusHint)}</span>
            </span>
          </div>

          <dl class="tia-prop-grid">
            <dt>Module Status</dt><dd><span class="tia-badge ${isOn ? 'ok' : ''}">${isOn ? 'ENABLED IN BUILD' : 'DISABLED'}</span></dd>
            <dt>Configured View Mode</dt><dd class="fb-mono">${escHtml(formatDesignStudioModeLabel(designViewMode, 'long'))}</dd>
            <dt>2D P&amp;ID / HMI</dt><dd><span class="tia-badge ${design2dActive ? 'ok' : ''}">${design2dActive ? 'ENABLED' : 'DISABLED'}</span></dd>
            <dt>3D Digital Twin</dt><dd><span class="tia-badge ${design3dActive ? 'ok' : ''}">${design3dActive ? 'ENABLED' : 'DISABLED'}</span></dd>
            <dt>Split 2D + 3D View</dt><dd><span class="tia-badge ${designSplitActive ? 'ok' : ''}">${designSplitActive ? 'ENABLED' : 'DISABLED'}</span></dd>
          </dl>
        </section>
      `;
    }

    if (fid === 'redundancy') {
      return `
        <section class="tia-fieldset">
          <div class="tia-fieldset-title">
            <span class="fb-inline-cell">${winccIcon('redundancy', 14)}<span>High Availability &amp; N-Node Redundancy</span></span>
            <button type="button" class="tia-btn sm primary" data-fb-open-redundancy>
              ${winccIcon('redundancy', 12)}<span>Open N-Node Topology &amp; HA Workbench →</span>
            </button>
          </div>
          <div class="tia-alert-banner info" style="margin-bottom:8px;">
            <span class="fb-inline-cell">
              ${winccIcon('info', 13)}
              <span>Configure N-node cluster topology, dual-NIC heartbeat links, split-brain witness, Active-Active device sharding, Store-and-Forward spooling, and IEC 62443 .env deployment snippets in the dedicated Redundancy Workbench.</span>
            </span>
          </div>
          <dl class="tia-prop-grid">
            <dt>Module Status</dt><dd><span class="tia-badge ${isOn ? 'ok' : ''}">${isOn ? 'ENABLED IN BUILD' : 'DISABLED'}</span></dd>
            <dt>Cluster Mode</dt><dd class="fb-mono">${escHtml(st.config?.redundancy?.mode || 'standalone')}</dd>
            <dt>Configured Nodes</dt><dd class="fb-mono">${Array.isArray(st.config?.redundancy?.nodes) ? st.config.redundancy.nodes.length : 0}</dd>
            <dt>Witness Mode</dt><dd class="fb-mono">${escHtml(st.config?.redundancy?.witness?.mode || 'none')}</dd>
          </dl>
        </section>
      `;
    }

    return `
      <section class="tia-fieldset">
        <div class="tia-fieldset-title">
          <span class="fb-inline-cell">${winccIcon('feature-event-log', 14)}<span>Event Log — System Audit Trail Configuration</span></span>
          <span class="tia-badge ok">Automatic Recording</span>
        </div>
        <div class="tia-alert-banner info" style="margin-bottom:8px;">
          <span class="fb-inline-cell">
            ${winccIcon('info', 13)}
            <span>Event Log captures an immutable SQLite audit trail across the entire SCADA runtime. Individual tag selection is not required for this module.</span>
          </span>
        </div>
        <dl class="tia-prop-grid">
          <dt>Storage Backend</dt><dd class="fb-mono">SQLite (Append-Only Audit Table)</dd>
          <dt>Captured Events</dt><dd>Operator tag writes, alarm state transitions &amp; acknowledgements, login/RBAC events, recipe &amp; schedule executions, configuration saves</dd>
          <dt>Module Status</dt><dd><span class="tia-badge ${isOn ? 'ok' : ''}">${isOn ? 'ENABLED IN BUILD' : 'DISABLED'}</span></dd>
        </dl>
      </section>
    `;
  }

  function refreshModeABottomBody(fid) {
    const bottomBodyEl = root.querySelector('[data-fb-bottom-body]');
    if (!bottomBodyEl) return;
    const activeBottomTab = resolveActiveBottomTab(fid, st.bottomTabByFeature.get(fid));
    bottomBodyEl.classList.toggle('is-scroll', activeBottomTab !== 'tags');
    bottomBodyEl.innerHTML = renderModeABottomBodyHtml(fid, activeBottomTab);
    wireModeABottomBodyEvents(bottomBodyEl, fid);
    renderFeatureTagSelectorDynamic();
    renderFooterState();
  }

  function renderModeAIndividualFeature(fid) {
    teardownModeAControls({ unmountPreview: true });
    root.classList.add('fb-mode-a');

    const meta = FEATURE_SUBSECTIONS[fid];
    const isOn = st.config.modules[fid] === true;
    const rev = st.plan.featureState?.configRevision;
    const isConfigured = Boolean(st.plan.featureState?.configured);
    const eligible = meta.hasTags ? filterEligibleMappings(fid, getMappings()) : [];
    const selCount = meta.hasTags ? getSelectedTagSetForFeature(fid).size : 0;
    const designViewMode = normalizeDesignStudioViewMode(st.config?.designStudio?.viewMode);
    const askAiDbEngine = normalizeAskAiDbEngine(st.config?.askAi?.dbEngine);
    const hasBlockers = (st.preflight?.blockers?.length || 0) > 0;

    const bottomTabs = getBottomPanelTabs(fid);
    const activeBottomTab = resolveActiveBottomTab(fid, st.bottomTabByFeature.get(fid));
    st.bottomTabByFeature.set(fid, activeBottomTab);

    const previewSpec = resolvePreviewSpec(fid, {
      isEnabled: isOn,
      selectedTagCount: selCount,
      eligibleTagCount: eligible.length,
      designViewMode,
    });

    root.innerHTML = `
      <div class="tia-subbar fb-subbar">
        <div class="tia-subbar-group">
          <span class="fb-subbar-title">
            ${winccIcon(meta.icon, 15)}
            <span>${escHtml(meta.label)}</span>
          </span>
          <span class="tia-badge ${isConfigured ? 'ok' : 'info'}">${isConfigured ? `rev-${rev}` : 'DRAFT'}</span>
          <span class="fb-sep"></span>
          <label class="fb-enable-toggle ${isOn ? 'is-on' : ''}" title="Enable or disable ${escHtml(meta.label)} in runtime build">
            <input type="checkbox" data-fb-mod-toggle="${escHtml(fid)}" ${isOn ? 'checked' : ''} />
            <span>Enable Feature</span>
          </label>
          ${meta.hasTags
            ? `<span class="tia-badge ${selCount > 0 ? 'info' : ''}" data-fb-subbar-tag-badge>${selCount} / ${eligible.length} Tags</span>${fid === 'ask-ai' ? `<span class="tia-badge info" data-fb-askai-db-badge>${isOn ? escHtml(formatAskAiDbEngineLabel(askAiDbEngine, 'short')) : 'OFF'}</span>` : ''}`
            : fid === 'design-studio'
              ? `<span class="tia-badge ${isOn ? 'ok' : ''}" data-fb-design-mode-badge>${isOn ? escHtml(formatDesignStudioModeLabel(designViewMode, 'badge')) : 'OFF'}</span>`
              : fid === 'redundancy'
                ? '<span class="tia-badge info">High Availability</span>'
                : '<span class="tia-badge ok">System Audit Scope</span>'}
        </div>
        <div class="tia-subbar-group">
          <button type="button" class="tia-btn sm" data-fb-go-matrix>${winccIcon('feature-preflight', 12)}<span>Feature Matrix</span></button>
          ${renderExportDropdownHtml({
            exportMode: st.exportMode,
            includeCatalog: st.includeCatalog,
            exporting: st.exporting,
            disabled: !st.projectId || st.saving || hasBlockers,
          })}
          <button type="button" class="tia-btn primary" data-fb-save-build data-fb-save-label="Save Feature">
            ${winccIcon('save', 13)}<span>Save Feature</span>
          </button>
        </div>
      </div>

      <div data-fb-banner-slot>${renderBannerHtml()}</div>

      <div data-fb-dep-banner-slot>${renderModeADepBannerHtml(fid)}</div>

      <div class="fb-mode-a-split" data-fb-mode-a-split>
        <div class="fb-split-top">
          ${renderRuntimePreviewFrameHtml({
            spec: previewSpec,
            theme: st.previewTheme,
            status: 'loading',
          })}
        </div>

        <div
          class="ws-splitter ws-splitter-h fb-split-handle"
          data-fb-split-handle
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize Client Preview and Feature-Wise Tag Selection panes"
          tabindex="0"
          title="Drag to resize Preview and Tag Selection (double-click to reset)"
        ></div>

        <section class="fb-split-bottom" data-fb-split-bottom data-fb-ftag-panel>
          <header class="fb-bottom-head">
            <div class="fb-bottom-head-left">
              <span class="fb-inline-cell" style="font-weight:700;color:#1d242e;">
                ${winccIcon(meta.hasTags ? 'tags' : meta.icon, 14)}
                <span>${meta.hasTags ? `Feature-Wise Tag Selection — ${escHtml(meta.label)}` : `${escHtml(meta.label)} — Configuration`}</span>
              </span>
              ${bottomTabs.length > 1 ? `
                <div class="fb-bottom-tabs" role="tablist" aria-label="${escHtml(meta.label)} configuration tabs">
                  ${bottomTabs.map((tab) => `
                    <button
                      type="button"
                      class="fb-bottom-tab${tab.id === activeBottomTab ? ' active' : ''}"
                      data-fb-bottom-tab="${escHtml(tab.id)}"
                      role="tab"
                      aria-selected="${tab.id === activeBottomTab ? 'true' : 'false'}"
                    >${escHtml(tab.label)}</button>
                  `).join('')}
                </div>
              ` : ''}
              ${meta.hasTags ? `
                <span class="tia-badge${selCount > 0 ? ' info' : ''}" data-fb-ftag-count-badge>${selCount} / ${eligible.length} Selected</span>
                <span class="tia-badge">Ed25519 Enforced on Save</span>
              ` : ''}
            </div>
            <div class="fb-bottom-head-right">
              <button type="button" class="tia-btn primary" data-fb-save-build data-fb-save-label="Save Feature">
                ${winccIcon('save', 13)}<span>Save Feature</span>
              </button>
            </div>
          </header>

          <div class="fb-bottom-body${activeBottomTab !== 'tags' ? ' is-scroll' : ''}" data-fb-bottom-body>
            ${renderModeABottomBodyHtml(fid, activeBottomTab)}
          </div>
        </section>
      </div>
    `;

    renderFeatureTagSelectorDynamic();
    renderFooterState();
    wireEvents();
    wireModeADepBannerEvents(root.querySelector('[data-fb-dep-banner-slot]'));

    // Wire horizontal pane splitter (top preview <-> bottom tag/config panel)
    const splitContainerEl = root.querySelector('[data-fb-mode-a-split]');
    const splitHandleEl = root.querySelector('[data-fb-split-handle]');
    const splitBottomEl = root.querySelector('[data-fb-split-bottom]');
    if (splitContainerEl && splitHandleEl && splitBottomEl) {
      st.bottomSplitter = attachHorizontalSplitter({
        handleEl: splitHandleEl,
        targetEl: splitBottomEl,
        containerEl: splitContainerEl,
        invertDelta: true,
        min: MIN_BOTTOM_PANEL_HEIGHT,
        max: 620,
        minOtherPane: MIN_PREVIEW_HEIGHT,
        maxRatio: 0.72,
        defaultSize: DEFAULT_BOTTOM_PANEL_HEIGHT,
        storage: createSplitterStorageAdapter('merge_scada_fb_bottom_height_v1'),
      });
    }

    // Wire Export / Download popover dropdown
    st.exportDropdownHandle = wireExportDropdown(root, {
      onExportModeChange: (nextMode) => {
        st.exportMode = normalizeExportMode(nextMode);
        if (st.dirty) markDirty();
        renderFooterState();
      },
      onIncludeCatalogChange: (checked) => {
        st.includeCatalog = Boolean(checked);
        if (st.dirty) markDirty();
        renderFooterState();
      },
      onExportZip: () => void handleExportZip(),
    });

    // Wire flicker-free bottom panel tab switching (e.g. Tags | Historian Policy / Alarm Rules)
    root.querySelectorAll('[data-fb-bottom-tab]').forEach((tabBtn) => {
      tabBtn.addEventListener('click', () => {
        const nextTab = resolveActiveBottomTab(fid, tabBtn.dataset.fbBottomTab);
        if (st.bottomTabByFeature.get(fid) === nextTab) return;
        st.bottomTabByFeature.set(fid, nextTab);
        root.querySelectorAll('[data-fb-bottom-tab]').forEach((btn) => {
          const isAct = btn.dataset.fbBottomTab === nextTab;
          btn.classList.toggle('active', isAct);
          btn.setAttribute('aria-selected', isAct ? 'true' : 'false');
        });
        refreshModeABottomBody(fid);
      });
    });

    // Wire Client Runtime Preview frame controls & mount live runtime module
    st.previewFrameHandle = wireRuntimePreviewFrame(root, {
      onRefresh: () => {
        void st.previewHost.reload(buildPreviewFeatureConfig(fid));
      },
      onThemeChange: (nextTheme) => {
        st.previewTheme = normalizePreviewTheme(nextTheme);
      },
    });

    const previewViewportEl = st.previewFrameHandle.getViewportEl();
    st.activePreviewFeatureId = fid;
    if (previewViewportEl) {
      void st.previewHost.mount({
        containerEl: previewViewportEl,
        featureId: fid,
        hostCtx: ctx,
        featureConfig: buildPreviewFeatureConfig(fid),
        onStateChange: (ev) => {
          if (!st.mounted || st.activePreviewFeatureId !== fid) return;
          updateRuntimePreviewFrameState(root, {
            status: ev.status,
            errorMessage: ev.status === 'error' ? (ev.errorMessage || '') : '',
          });
        },
      });
    }
  }

  // ==================== MODE B: FEATURE MATRIX & PREFLIGHT ====================
  function renderModeBMatrixAndPreflight() {
    const proj = st.plan.project || { id: st.projectId, name: st.projectId };
    const devices = getDevices();
    const mappings = getMappings();
    const rawCatalog = getCatalog();
    const catalog = rawCatalog.some((m) => m.id === 'design-studio')
      ? rawCatalog
      : [
          ...rawCatalog,
          {
            id: 'design-studio',
            name: FEATURE_SUBSECTIONS['design-studio'].label,
            group: FEATURE_SUBSECTIONS['design-studio'].group,
            description: FEATURE_SUBSECTIONS['design-studio'].description,
          },
        ];
    const presets = getPresets();
    const commSum = st.plan.commSummary || {};
    const activeCount = catalog.filter((m) => st.config.modules[m.id] === true).length;
    const isConfigured = Boolean(st.plan.featureState?.configured);
    const rev = st.plan.featureState?.configRevision || 0;

    root.innerHTML = `
      <div class="tia-subbar fb-subbar">
        <div class="tia-subbar-group">
          <span class="fb-subbar-title">
            ${winccIcon('feature-preflight', 15)}
            <span>Feature Matrix &amp; Preflight — ${escHtml(proj.name)}</span>
          </span>
          <span class="tia-badge ${isConfigured ? 'ok' : 'info'}">${isConfigured ? `BUILT · rev-${rev}` : 'DRAFT'}</span>
          <span class="tia-badge info">${activeCount} / ${catalog.length} Active</span>
          <span class="tia-badge">${Number(commSum.deviceCount || devices.length)} Dev · ${Number(commSum.tagCount || mappings.length)} Tags</span>
        </div>
        <div class="tia-subbar-group">
          <button type="button" class="tia-btn sm" data-fb-open-comm>${winccIcon('comm', 12)}<span>Communication &amp; Tags</span></button>
          <button type="button" class="tia-btn sm" data-fb-go-unlock>${winccIcon('feature-unlock', 12)}<span>Tag Unlock Keys</span></button>
          <button type="button" class="tia-btn primary" data-fb-save-build data-fb-save-label="Save & Build Features">
            ${winccIcon('save', 13)}<span>Save &amp; Build Features</span>
          </button>
        </div>
      </div>

      ${renderBannerHtml()}

      <div class="fb-presets-strip">
        <div class="fb-presets-bar">
          <span class="fb-field-lbl" style="margin:0 4px 0 0;">1-Click Presets:</span>
          ${Object.values(presets).map((p) => `
            <button
              type="button"
              class="tia-btn sm ${st.config.preset === p.id ? 'primary' : ''}"
              data-fb-preset="${escHtml(p.id)}"
              title="${escHtml(p.description || '')}"
            >${escHtml(p.name)}</button>
          `).join('')}
        </div>

        <form class="fb-ai-bar" data-fb-diff-form>
          <input
            type="text"
            class="tia-input fb-ai-input"
            data-fb-diff-input
            value="${escHtml(st.diffPrompt)}"
            placeholder="Optional AI Diff: e.g. Energy & Utility, log every 5s, keep 90 days..."
          />
          <select class="tia-select fb-ai-mode" data-fb-diff-mode aria-label="Diff engine mode">
            <option value="local" ${st.diffMode === 'local' ? 'selected' : ''}>Local</option>
            <option value="ai" ${st.diffMode === 'ai' ? 'selected' : ''}>AI (${escHtml(st.plan.providerSummary?.provider || 'LLM')})</option>
          </select>
          <button type="submit" class="tia-btn sm primary" ${st.proposing ? 'disabled' : ''}>
            ${winccIcon('ai-prompt', 12)}<span>${st.proposing ? 'Proposing...' : 'Propose Diff'}</span>
          </button>
        </form>
      </div>

      ${renderDiffPreviewHtml()}

      <section class="tia-fieldset">
        <div class="tia-fieldset-title">
          <span class="fb-inline-cell">${winccIcon('features', 14)}<span>SCADA Feature Modules Matrix</span></span>
          <span class="fb-muted">Click <strong>Configure Tags →</strong> on any feature to open its dedicated sub-section</span>
        </div>

        <table class="tia-grid">
          <thead>
            <tr>
              <th style="width:46px;text-align:center;">Enable</th>
              <th style="width:195px;">Feature Module</th>
              <th>Engineering Scope &amp; Telemetry Summary</th>
              <th style="width:128px;text-align:right;">Selected / Eligible</th>
              <th style="width:105px;text-align:center;">Status</th>
              <th style="width:132px;text-align:right;">Configuration</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td style="text-align:center;" title="Core data plane is always enabled">${winccIcon('lock', 13, 'tia-icon-ok')}</td>
              <td>
                <div class="fb-inline-cell">
                  ${winccIcon('comm', 14)}
                  <div>
                    <div style="font-weight:700;">Communication &amp; Tags</div>
                    <div class="fb-muted" style="font-size:10px;">Core Data Plane</div>
                  </div>
                </div>
              </td>
              <td>
                <div>Real multi-protocol I/O drivers and registered tag table bound to this project.</div>
                <div class="fb-mono fb-muted" style="font-size:10px;">${devices.length} device(s) · ${mappings.length} registered tag(s)${(commSum.protocols || []).length ? ` · ${escHtml(commSum.protocols.join(', '))}` : ''}</div>
              </td>
              <td class="fb-mono" style="text-align:right;">${mappings.length} / ${mappings.length}</td>
              <td style="text-align:center;"><span class="tia-badge ok">LOCKED ON</span></td>
              <td style="text-align:right;">
                <button type="button" class="tia-btn sm" data-fb-open-comm>Open Comm →</button>
              </td>
            </tr>
            ${catalog.map((mod) => {
              const meta = FEATURE_SUBSECTIONS[mod.id] || {
                id: mod.id,
                label: mod.name || mod.id,
                icon: 'features',
                hasTags: mod.id !== 'event-log',
                group: mod.group || 'Module',
              };
              const isOn = st.config.modules[mod.id] === true;
              const depWarn = mod.id === 'trends' && isOn && !st.config.modules.historian;
              const eligibleCount = meta.hasTags ? filterEligibleMappings(mod.id, mappings).length : null;
              const selectedCount = meta.hasTags ? getSelectedTagSetForFeature(mod.id).size : null;
              const statLine = computeModuleStatLine(mod.id);
              const redNodes = Array.isArray(st.config?.redundancy?.nodes) ? st.config.redundancy.nodes.length : 0;
              const designModeBadge = isOn
                ? `<span class="tia-badge info">${escHtml(formatDesignStudioModeLabel(st.config?.designStudio?.viewMode, 'badge'))}</span>`
                : '—';
              const askAiDbBadge = `<span class="tia-badge info" data-fb-matrix-askai-db>${escHtml(formatAskAiDbEngineLabel(st.config?.askAi?.dbEngine, 'badge'))}</span>`;
              const tagCountCellHtml = meta.hasTags
                ? mod.id === 'ask-ai'
                  ? `<span style="display:inline-flex;align-items:center;justify-content:flex-end;gap:5px;flex-wrap:wrap;"><span>${escHtml(`${selectedCount} / ${eligibleCount}`)}</span>${askAiDbBadge}</span>`
                  : escHtml(`${selectedCount} / ${eligibleCount}`)
                : mod.id === 'design-studio'
                  ? designModeBadge
                  : escHtml(mod.id === 'redundancy' ? `${redNodes} Node${redNodes === 1 ? '' : 's'}` : 'Audit Trail');

              return `
                <tr>
                  <td style="text-align:center;">
                    <input type="checkbox" data-fb-mod-toggle="${escHtml(mod.id)}" ${isOn ? 'checked' : ''} title="Enable or disable ${escHtml(mod.name || meta.label)}" />
                  </td>
                  <td>
                    <div class="fb-inline-cell">
                      ${winccIcon(meta.icon, 14)}
                      <div>
                        <div style="font-weight:700;">${escHtml(mod.name || meta.label)}</div>
                        <div class="fb-muted" style="font-size:10px;">${escHtml(mod.group || meta.group || 'Module')}</div>
                      </div>
                    </div>
                  </td>
                  <td>
                    <div>${escHtml(mod.description || meta.description || '')}</div>
                    ${statLine ? `<div class="fb-mono fb-muted" style="font-size:10px;">${escHtml(statLine)}</div>` : ''}
                  </td>
                  <td class="fb-mono" style="text-align:right;font-weight:600;">${tagCountCellHtml}</td>
                  <td style="text-align:center;">
                    ${depWarn
                      ? '<span class="tia-badge warn">NEEDS HIST.</span>'
                      : `<span class="tia-badge ${isOn ? 'ok' : ''}">${isOn ? 'ENABLED' : 'DISABLED'}</span>`}
                  </td>
                  <td style="text-align:right;">
                    <button type="button" class="tia-btn sm" data-fb-configure-feature="${escHtml(mod.id)}">
                      ${meta.hasTags ? 'Configure Tags →' : (mod.id === 'redundancy' ? 'Configure HA →' : (mod.id === 'design-studio' ? 'Configure 2D/3D →' : 'Configure →'))}
                    </button>
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </section>

      <div data-fb-startup-view-slot></div>

      <section class="tia-fieldset">
        <div class="tia-fieldset-title">
          <span class="fb-inline-cell">${winccIcon('compile', 14)}<span>Preflight Consistency Check &amp; Archived Builds</span></span>
          <span class="tia-badge ok">Zero Hallucinated Tags</span>
        </div>
        <div data-fb-preflight-body></div>
      </section>

      ${renderActionFooterHtml({ saveLabel: 'Save & Build Features', showOverviewBtn: true })}
    `;

    // Thin presentation mount for the isolated startup-view picker module.
    const startupSlot = root.querySelector('[data-fb-startup-view-slot]');
    const mountStartupViewPicker = () => {
      if (!startupSlot) return;
      renderStartupViewPicker(startupSlot, {
        startupView: st.config?.startupView,
        enabledModules: st.config?.modules || {},
        designZones: Array.isArray(st.plan?.designZones) ? st.plan.designZones : [],
        designViewMode: normalizeDesignStudioViewMode(st.config?.designStudio?.viewMode),
        onChange: (nextStartupView) => {
          if (!st.config) return;
          st.config.startupView = normalizeStartupViewConfig(nextStartupView);
          markDirty();
          renderFooterState();
          // Re-render only the isolated startup picker slot to update its badge/warning.
          mountStartupViewPicker();
        },
      });
    };
    mountStartupViewPicker();

    renderPreflightSection();
    renderFooterState();
    wireEvents();
  }

  // ==================== MODE C: TAG UNLOCK KEYS ====================
  function renderModeCUnlockKeys() {
    const devices = getDevices();

    root.innerHTML = `
      <div class="tia-subbar fb-subbar">
        <div class="tia-subbar-group">
          <span class="fb-subbar-title">
            ${winccIcon('feature-unlock', 15)}
            <span>Tag Unlock Keys — Offline Ed25519 Entitlements</span>
          </span>
          <span data-fb-unlock-head-badges style="display:inline-flex;align-items:center;gap:4px;flex-wrap:wrap;"></span>
        </div>
        <div class="tia-subbar-group">
          <button type="button" class="tia-btn sm" data-fb-go-matrix>${winccIcon('feature-preflight', 12)}<span>Feature Matrix</span></button>
        </div>
      </div>

      <div data-fb-banner-slot>${renderBannerHtml()}</div>

      <section class="tia-fieldset">
        <div class="tia-fieldset-title">
          <span class="fb-inline-cell">${winccIcon('unlock', 14)}<span>Offline Ed25519 Tag Unlock Key Generator</span></span>
          <span class="tia-badge info" data-fb-unlock-summary>0 permissions / 0 tags</span>
        </div>

        <div class="fb-unlock-source-pills" data-fb-unlock-pills-slot></div>

        <div class="fb-ftag-controls">
          <div class="fb-search-wrap">
            <span class="fb-search-ico">${winccIcon('search', 12)}</span>
            <input
              type="text"
              class="tia-input"
              data-fb-unlock-search
              value="${escHtml(st.unlockSearch)}"
              placeholder="Search locked tags, register names, addresses, devices, protocols..."
            />
          </div>
          <select class="tia-select fb-dev-sel" data-fb-unlock-dev-filter aria-label="Filter locked tags by device">
            <option value="__ALL__" ${st.unlockDeviceFilter === '__ALL__' ? 'selected' : ''}>All Devices (${devices.length})</option>
            ${devices.map((dev) => `
              <option value="${escHtml(dev.id)}" ${st.unlockDeviceFilter === dev.id ? 'selected' : ''}>${escHtml(dev.name || dev.id)}</option>
            `).join('')}
          </select>
          <button type="button" class="tia-btn sm" data-fb-unlock-clear-sel>Clear Selection</button>
        </div>

        <div class="fb-unlock-table-wrap" data-fb-unlock-table-slot></div>

        <div class="fb-unlock-form-grid">
          <div>
            <label class="fb-field-lbl" for="fbUnlockIssuedBy">Issued By</label>
            <input
              class="tia-input"
              id="fbUnlockIssuedBy"
              data-fb-unlock-issued-by
              type="text"
              value="${escHtml(st.unlockIssuedBy)}"
              placeholder="NGX Engineer"
            />
          </div>
          <div>
            <label class="fb-field-lbl" for="fbUnlockNote">PO / Audit Note</label>
            <input
              class="tia-input"
              id="fbUnlockNote"
              data-fb-unlock-note
              type="text"
              value="${escHtml(st.unlockNote)}"
              placeholder="e.g. Client Phase-2 Expansion / PO-2026-041"
            />
          </div>
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;justify-content:flex-end;">
            <label class="fb-radio-lbl" style="font-size:11px;">
              <input type="checkbox" data-fb-unlock-apply-locally ${st.unlockApplyLocally ? 'checked' : ''} />
              <span>Also apply locally to this project</span>
            </label>
            <button type="button" class="tia-btn primary" data-fb-issue-unlock-btn>
              ${winccIcon('unlock', 13)}<span>Generate Signed .ngxunlock Key</span>
            </button>
          </div>
          <div data-fb-unlock-apply-note-slot style="grid-column:1 / -1;"></div>
        </div>

        <div data-fb-unlock-err-slot></div>
        <div data-fb-unlock-output-slot></div>
        <div data-fb-unlock-history-slot></div>
      </section>
    `;

    renderUnlockIssuerDynamic();
    wireEvents();
  }

  function renderAll() {
    if (!st.mounted) return;

    if (st.loading) {
      teardownModeAControls({ unmountPreview: true });
      root.classList.remove('fb-mode-a');
      root.innerHTML = `
        <div class="tia-subbar fb-subbar">
          <div class="tia-subbar-group">
            <span class="fb-subbar-title">${winccIcon('features', 15)}<span>Modular Feature Builder</span></span>
            <span class="tia-badge info">Loading...</span>
          </div>
        </div>
        <div class="tia-empty-state">Loading real project devices, registered tags, and feature configuration...</div>
      `;
      return;
    }

    if (!st.plan || !st.config) {
      teardownModeAControls({ unmountPreview: true });
      root.classList.remove('fb-mode-a');
      root.innerHTML = `
        <div class="tia-alert-banner crit">
          <span class="fb-inline-cell">${winccIcon('error', 13)}<span>${escHtml(st.banner?.text || 'Unable to load Feature Builder plan for this project.')}</span></span>
        </div>
        <div style="display:flex;gap:6px;">
          <button type="button" class="tia-btn primary" data-fb-retry>${winccIcon('refresh', 13)}<span>Retry</span></button>
          <button type="button" class="tia-btn" data-fb-open-comm>${winccIcon('comm', 13)}<span>Open Communication &amp; Tags</span></button>
        </div>
      `;
      root.querySelector('[data-fb-retry]')?.addEventListener('click', () => loadPlan());
      root.querySelector('[data-fb-open-comm]')?.addEventListener('click', () => ctx?.openCommView?.());
      return;
    }

    const mode = normalizeFocusFeatureId(st.focusFeatureId);
    if (mode === 'unlock') {
      teardownModeAControls({ unmountPreview: true });
      root.classList.remove('fb-mode-a');
      renderModeCUnlockKeys();
    } else if (INDIVIDUAL_FEATURE_IDS.has(mode)) {
      renderModeAIndividualFeature(mode);
    } else {
      teardownModeAControls({ unmountPreview: true });
      root.classList.remove('fb-mode-a');
      renderModeBMatrixAndPreflight();
    }
  }

  function wireModeABottomBodyEvents(scopeEl, fid) {
    if (!scopeEl) return;
    const isModeA = root.classList.contains('fb-mode-a');

    scopeEl.querySelectorAll('[data-fb-open-redundancy]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (st.dirty) {
          markDirty();
        }
        if (typeof ctx?.openProjectModule === 'function') {
          ctx.openProjectModule('redundancy', { focusFeatureId: 'redundancy' });
        } else {
          window.__winccShell?.selectFeature?.('redundancy');
        }
      });
    });

    scopeEl.querySelectorAll('[data-fb-open-design-studio]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (st.dirty) {
          markDirty();
        }
        if (typeof ctx?.openProjectModule === 'function') {
          ctx.openProjectModule('design-studio', { focusFeatureId: 'design-studio' });
        } else {
          window.__winccShell?.selectFeature?.('design-studio');
        }
      });
    });

    scopeEl.querySelectorAll('[data-fb-askai-db]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextEngine = normalizeAskAiDbEngine(btn.dataset.fbAskaiDb);
        const currentEngine = normalizeAskAiDbEngine(st.config.askAi?.dbEngine);
        if (nextEngine === currentEngine) return;
        const isOn = st.config.modules?.['ask-ai'] === true;
        st.config.askAi = {
          ...(st.config.askAi || {}),
          enabled: isOn,
          dbEngine: nextEngine,
        };
        markDirty();
        if (isModeAActive('ask-ai')) {
          const badge = root.querySelector('[data-fb-askai-db-badge]');
          if (badge) {
            badge.textContent = isOn ? formatAskAiDbEngineLabel(nextEngine, 'short') : 'OFF';
            badge.className = 'tia-badge info';
          }
          refreshModeABottomBody('ask-ai');
          void st.previewHost.reload(buildPreviewFeatureConfig('ask-ai'));
        } else {
          renderAll();
        }
        schedulePreflight();
      });
    });

    scopeEl.querySelectorAll('[data-fb-design-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = normalizeDesignStudioViewMode(btn.dataset.fbDesignMode);
        const currentMode = normalizeDesignStudioViewMode(st.config.designStudio?.viewMode);
        if (mode === currentMode) return;
        const isOn = st.config.modules?.['design-studio'] === true;
        st.config.designStudio = {
          ...(st.config.designStudio || {}),
          enabled: isOn,
          viewMode: mode,
        };
        markDirty();
        if (isModeAActive('design-studio')) {
          const badge = root.querySelector('[data-fb-design-mode-badge]');
          if (badge) {
            badge.textContent = isOn ? formatDesignStudioModeLabel(mode, 'badge') : 'OFF';
            badge.className = `tia-badge ${isOn ? 'ok' : ''}`;
          }
          st.previewFrameHandle?.updateState({
            isEnabled: isOn,
            featureId: 'design-studio',
            designViewMode: mode,
          });
          refreshModeABottomBody('design-studio');
          void st.previewHost.reload(buildPreviewFeatureConfig('design-studio'));
        } else {
          renderAll();
        }
        schedulePreflight();
      });
    });

    // Historian quick bind & policy fields (Mode A — historian)
    scopeEl.querySelector('[data-fb-bind-numeric]')?.addEventListener('click', () => {
      st.config.modules.historian = true;
      st.config.historian.tags = 'ALL_NUMERIC';
      st.config.historian.intervalMs = 5000;
      markDirty();
      showBanner('ok', 'Bound ALL_NUMERIC registered tags to Historian at 5000 ms interval.');
      if (isModeAActive()) {
        const activeFid = normalizeFocusFeatureId(st.focusFeatureId);
        if (activeFid === 'historian') syncModeAModuleToggleUi(activeFid);
        refreshModeABanners(activeFid);
        refreshModeABottomBody(activeFid);
        renderFooterState();
      } else {
        renderAll();
      }
      schedulePreflight();
    });

    scopeEl.querySelector('[data-fb-bind-all]')?.addEventListener('click', () => {
      st.config.modules.historian = true;
      st.config.historian.tags = 'ALL';
      markDirty();
      showBanner('ok', 'Bound ALL registered tags to Historian.');
      if (isModeAActive()) {
        const activeFid = normalizeFocusFeatureId(st.focusFeatureId);
        if (activeFid === 'historian') syncModeAModuleToggleUi(activeFid);
        refreshModeABanners(activeFid);
        refreshModeABottomBody(activeFid);
        renderFooterState();
      } else {
        renderAll();
      }
      schedulePreflight();
    });

    scopeEl.querySelector('#fbHistInterval')?.addEventListener('change', (e) => {
      const n = Math.max(250, Math.floor(Number(e.target.value) || 5000));
      st.config.historian.intervalMs = n;
      e.target.value = String(n);
      markDirty();
      schedulePreflight();
      renderFooterState();
    });
    scopeEl.querySelector('#fbHistDeadband')?.addEventListener('change', (e) => {
      const n = Math.max(0, Number(e.target.value) || 0);
      st.config.historian.covDeadband = n;
      markDirty();
      schedulePreflight();
      renderFooterState();
    });
    scopeEl.querySelector('#fbHistRetention')?.addEventListener('change', (e) => {
      const n = Math.max(1, Math.floor(Number(e.target.value) || 90));
      st.config.historian.retentionDays = n;
      e.target.value = String(n);
      markDirty();
      schedulePreflight();
      renderFooterState();
    });
    scopeEl.querySelector('#fbHistMode')?.addEventListener('change', (e) => {
      const val = e.target.value;
      if (val === 'ALL' || val === 'ALL_NUMERIC') {
        st.config.historian.tags = val;
      } else {
        const readable = getMappings().filter((m) => m && m.enabled !== false && m.access !== 'write' && m.tag).map((m) => m.tag);
        st.config.historian.tags = Array.isArray(st.config.historian.tags) ? st.config.historian.tags : readable.slice(0, 20);
      }
      markDirty();
      if (isModeA) refreshModeABottomBody(fid);
      else renderAll();
      schedulePreflight();
    });

    scopeEl.querySelector('[data-fb-tag-filter]')?.addEventListener('input', (e) => {
      st.tagFilterText = e.target.value;
      if (isModeA) refreshModeABottomBody(fid);
      else renderAll();
      const inp = root.querySelector('[data-fb-tag-filter]');
      if (inp) {
        inp.focus();
        inp.setSelectionRange(inp.value.length, inp.value.length);
      }
    });

    scopeEl.querySelector('[data-fb-hist-sel-all]')?.addEventListener('click', () => {
      const shown = Array.from(scopeEl.querySelectorAll('[data-fb-hist-tag]')).map((el) => el.dataset.fbHistTag);
      const cur = new Set(Array.isArray(st.config.historian.tags) ? st.config.historian.tags : []);
      shown.forEach((t) => cur.add(t));
      st.config.historian.tags = [...cur];
      markDirty();
      if (isModeA) refreshModeABottomBody(fid);
      else renderAll();
      schedulePreflight();
    });

    scopeEl.querySelector('[data-fb-hist-sel-none]')?.addEventListener('click', () => {
      st.config.historian.tags = [];
      markDirty();
      if (isModeA) refreshModeABottomBody(fid);
      else renderAll();
      schedulePreflight();
    });

    scopeEl.querySelectorAll('[data-fb-hist-tag]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const cur = new Set(Array.isArray(st.config.historian.tags) ? st.config.historian.tags : []);
        if (cb.checked) cur.add(cb.dataset.fbHistTag);
        else cur.delete(cb.dataset.fbHistTag);
        st.config.historian.tags = [...cur];
        const selOpt = scopeEl.querySelector('#fbHistMode option[value="SELECTED"]');
        if (selOpt) {
          selOpt.textContent = `SELECTED (${cur.size})`;
        }
        markDirty();
        schedulePreflight();
        renderFooterState();
      });
    });

    // Alarm rules controls (Mode A — alarms)
    scopeEl.querySelector('[data-fb-add-rule]')?.addEventListener('click', () => addDraftAlarmRule());
    scopeEl.querySelectorAll('[data-fb-bulk-dev]').forEach((btn) => {
      btn.addEventListener('click', () => {
        generateBulkDraftsForDevice(btn.dataset.fbBulkDev, btn.dataset.fbBulkTpl);
      });
    });
    scopeEl.querySelector('[data-fb-clear-rules]')?.addEventListener('click', () => {
      st.config.alarms.rules = [];
      markDirty();
      if (isModeA) refreshModeABottomBody(fid);
      else renderAll();
      schedulePreflight();
    });

    scopeEl.querySelectorAll('tr[data-fb-rule-idx]').forEach((row) => {
      const idx = Number(row.dataset.fbRuleIdx);
      row.querySelectorAll('[data-fb-rule-field]').forEach((el) => {
        const field = el.dataset.fbRuleField;
        el.addEventListener('change', () => {
          const rule = st.config.alarms.rules[idx];
          if (!rule) return;
          if (field === 'enabled') {
            rule.enabled = el.checked;
          } else if (field === 'threshold') {
            const raw = String(el.value).trim();
            if (raw.toLowerCase() === 'true') rule.threshold = true;
            else if (raw.toLowerCase() === 'false') rule.threshold = false;
            else if (raw !== '' && Number.isFinite(Number(raw))) rule.threshold = Number(raw);
            else rule.threshold = raw;
          } else if (field === 'delayMs') {
            rule.delayMs = Math.max(0, Math.floor(Number(el.value) || 0));
          } else if (field === 'tag') {
            rule.tag = el.value;
            const m = getMappings().find((x) => x.tag === el.value);
            if (m) {
              rule.deviceId = m.deviceId || null;
              rule.unit = m.unit || '';
            }
          } else {
            rule[field] = el.value;
          }
          markDirty();
          schedulePreflight();
          renderFooterState();
        });
      });
    });

    scopeEl.querySelectorAll('[data-fb-del-rule]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.fbDelRule);
        st.config.alarms.rules.splice(idx, 1);
        markDirty();
        if (isModeA) refreshModeABottomBody(fid);
        else renderAll();
        schedulePreflight();
      });
    });

    // Feature-Wise Tag Selection controls (Mode A)
    const activeFeatureId = INDIVIDUAL_FEATURE_IDS.has(fid) && FEATURE_SUBSECTIONS[fid]?.hasTags
      ? fid
      : st.activeFeatureTab;

    scopeEl.querySelector('[data-fb-ftag-search]')?.addEventListener('input', (e) => {
      st.ftagSearch = e.target.value;
      renderFeatureTagSelectorDynamic();
    });
    scopeEl.querySelector('[data-fb-ftag-dev-filter]')?.addEventListener('change', (e) => {
      st.ftagDeviceFilter = e.target.value || '__ALL__';
      renderFeatureTagSelectorDynamic();
    });
    scopeEl.querySelector('[data-fb-ftag-sel-all]')?.addEventListener('click', () => {
      const allEligible = filterEligibleMappings(activeFeatureId, getMappings()).map((m) => m.tag.trim());
      setFeatureTagSelection(activeFeatureId, allEligible);
      renderFeatureTagSelectorDynamic();
      renderFooterState();
    });
    scopeEl.querySelector('[data-fb-ftag-sel-filtered]')?.addEventListener('click', () => {
      const devMap = getDeviceByIdMap();
      const searchQ = String(st.ftagSearch || '').trim().toLowerCase();
      const devFilter = st.ftagDeviceFilter || '__ALL__';
      const filtered = filterEligibleMappings(activeFeatureId, getMappings()).filter((m) => {
        if (devFilter !== '__ALL__' && m.deviceId !== devFilter) return false;
        if (!searchQ) return true;
        const dev = devMap.get(m.deviceId);
        return `${m.tag} ${dev?.name || m.deviceId || ''} ${dev?.protocol || ''} ${m.type || ''} ${m.unit || ''}`
          .toLowerCase()
          .includes(searchQ);
      });
      const next = getSelectedTagSetForFeature(activeFeatureId);
      for (const m of filtered) next.add(m.tag.trim());
      setFeatureTagSelection(activeFeatureId, [...next]);
      renderFeatureTagSelectorDynamic();
      renderFooterState();
    });
    scopeEl.querySelector('[data-fb-ftag-clear-all]')?.addEventListener('click', () => {
      setFeatureTagSelection(activeFeatureId, []);
      renderFeatureTagSelectorDynamic();
      renderFooterState();
    });
  }

  function wireEvents() {
    root.querySelectorAll('[data-fb-open-comm]').forEach((btn) => {
      btn.addEventListener('click', () => ctx?.openCommView?.());
    });

    root.querySelectorAll('[data-fb-go-matrix]').forEach((btn) => {
      btn.addEventListener('click', () => navigateToFeatureSubSection('overview-matrix'));
    });

    root.querySelectorAll('[data-fb-go-unlock]').forEach((btn) => {
      btn.addEventListener('click', () => navigateToFeatureSubSection('unlock'));
    });

    root.querySelectorAll('[data-fb-configure-feature]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const modId = btn.dataset.fbConfigureFeature;
        if (modId) navigateToFeatureSubSection(modId);
      });
    });

    root.querySelectorAll('[data-fb-autofix-mod]').forEach((btn) => {
      if (btn.closest('[data-fb-preflight-body]') || btn.closest('[data-fb-dep-banner-slot]')) return;
      btn.addEventListener('click', () => {
        const modId = btn.dataset.fbAutofixMod;
        if (!modId || !st.config) return;
        st.config.modules[modId] = true;
        if (modId === 'design-studio') {
          st.config.designStudio = {
            ...(st.config.designStudio || {}),
            enabled: true,
            viewMode: normalizeDesignStudioViewMode(st.config.designStudio?.viewMode),
          };
        }
        if (modId === 'ask-ai') {
          st.config.askAi = {
            ...(st.config.askAi || {}),
            enabled: true,
            dbEngine: normalizeAskAiDbEngine(st.config.askAi?.dbEngine),
          };
        }
        markDirty();
        if (isModeAActive()) {
          const activeFid = normalizeFocusFeatureId(st.focusFeatureId);
          if (modId === activeFid) syncModeAModuleToggleUi(activeFid);
          refreshModeABanners(activeFid);
          refreshModeABottomBody(activeFid);
          renderFooterState();
        } else {
          renderAll();
        }
        schedulePreflight();
      });
    });

    root.querySelectorAll('[data-fb-preset]').forEach((btn) => {
      btn.addEventListener('click', () => applyPresetLocal(btn.dataset.fbPreset));
    });

    // AI / Local Diff Bar (Mode B)
    root.querySelector('[data-fb-diff-input]')?.addEventListener('input', (e) => {
      st.diffPrompt = e.target.value;
    });
    root.querySelector('[data-fb-diff-mode]')?.addEventListener('change', (e) => {
      st.diffMode = e.target.value === 'ai' ? 'ai' : 'local';
    });
    root.querySelector('[data-fb-diff-form]')?.addEventListener('submit', (e) => {
      e.preventDefault();
      void handleProposeDiff();
    });
    root.querySelector('[data-fb-apply-diff]')?.addEventListener('click', () => {
      if (st.diffPreview?.previewConfig) {
        st.config = ensureConfigShape(deepClone(st.diffPreview.previewConfig));
        if (st.diffPreview.previewPreflight) st.preflight = st.diffPreview.previewPreflight;
        st.diffPreview = null;
        markDirty();
        showBanner('ok', 'Applied proposed feature diff to draft configuration. Click Save & Build Features to persist.');
        renderAll();
        schedulePreflight();
      }
    });
    root.querySelector('[data-fb-discard-diff]')?.addEventListener('click', () => {
      st.diffPreview = null;
      renderAll();
    });

    // Module enable/disable toggles (Mode A subbar & Mode B matrix)
    root.querySelectorAll('[data-fb-mod-toggle]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const modId = cb.dataset.fbModToggle;
        st.config.modules[modId] = cb.checked;
        if (modId === 'scheduler') {
          st.config.scheduler = { ...(st.config.scheduler || {}), enabled: cb.checked };
        }
        if (modId === 'recipes') {
          st.config.recipes = { ...(st.config.recipes || {}), enabled: cb.checked };
        }
        if (modId === 'ask-ai') {
          st.config.askAi = {
            ...(st.config.askAi || {}),
            enabled: cb.checked,
            dbEngine: normalizeAskAiDbEngine(st.config.askAi?.dbEngine),
          };
        }
        if (modId === 'design-studio') {
          st.config.designStudio = {
            ...(st.config.designStudio || {}),
            enabled: cb.checked,
            viewMode: normalizeDesignStudioViewMode(st.config.designStudio?.viewMode),
          };
        }
        st.config.preset = 'custom';
        markDirty();
        if (isModeAActive(modId)) {
          cb.closest('.fb-enable-toggle')?.classList.toggle('is-on', cb.checked);
          const designViewMode = normalizeDesignStudioViewMode(st.config?.designStudio?.viewMode);
          st.previewFrameHandle?.updateState({
            isEnabled: cb.checked,
            featureId: modId,
            designViewMode,
          });
          refreshModeABanners(modId);
          if (modId === 'design-studio') {
            const badge = root.querySelector('[data-fb-design-mode-badge]');
            if (badge) {
              badge.textContent = cb.checked ? formatDesignStudioModeLabel(designViewMode, 'badge') : 'OFF';
              badge.className = `tia-badge ${cb.checked ? 'ok' : ''}`;
            }
            refreshModeABottomBody(modId);
          } else if (modId === 'ask-ai') {
            const askAiDbEngine = normalizeAskAiDbEngine(st.config?.askAi?.dbEngine);
            const badge = root.querySelector('[data-fb-askai-db-badge]');
            if (badge) {
              badge.textContent = cb.checked ? formatAskAiDbEngineLabel(askAiDbEngine, 'short') : 'OFF';
              badge.className = 'tia-badge info';
            }
            refreshModeABottomBody(modId);
          } else if (modId === 'redundancy' || modId === 'event-log') {
            refreshModeABottomBody(modId);
          }
          renderFooterState();
        } else {
          renderAll();
        }
        schedulePreflight();
      });
    });

    // Mode A docked bottom panel events (scoped to bottom body when present)
    const bottomBodyEl = root.querySelector('[data-fb-bottom-body]');
    wireModeABottomBodyEvents(bottomBodyEl || root, st.focusFeatureId);

    // Offline Unlock Key Issuer controls (Mode C)
    root.querySelector('[data-fb-unlock-search]')?.addEventListener('input', (e) => {
      st.unlockSearch = e.target.value;
      renderUnlockIssuerDynamic();
    });
    root.querySelector('[data-fb-unlock-dev-filter]')?.addEventListener('change', (e) => {
      st.unlockDeviceFilter = e.target.value || '__ALL__';
      renderUnlockIssuerDynamic();
    });
    root.querySelector('[data-fb-unlock-clear-sel]')?.addEventListener('click', () => {
      st.unlockSelection = Object.create(null);
      st.unlockError = '';
      renderUnlockIssuerDynamic();
    });
    root.querySelector('[data-fb-unlock-issued-by]')?.addEventListener('input', (e) => {
      st.unlockIssuedBy = e.target.value;
    });
    root.querySelector('[data-fb-unlock-note]')?.addEventListener('input', (e) => {
      st.unlockNote = e.target.value;
    });
    root.querySelector('[data-fb-unlock-apply-locally]')?.addEventListener('change', (e) => {
      st.unlockApplyLocally = e.target.checked;
    });
    root.querySelector('[data-fb-issue-unlock-btn]')?.addEventListener('click', () => void handleIssueUnlock());

    // Action footer & top save controls (Mode B footer exports; Mode A dropdown is owned by wireExportDropdown)
    root.querySelectorAll('input[name="fbExportMode"]').forEach((rad) => {
      if (rad.closest('[data-fb-export-dropdown]')) return;
      rad.addEventListener('change', () => {
        if (rad.checked) {
          st.exportMode = normalizeExportMode(rad.value);
          if (st.dirty) markDirty();
        }
      });
    });
    root.querySelectorAll('[data-fb-include-catalog]').forEach((cb) => {
      if (cb.closest('[data-fb-export-dropdown]')) return;
      cb.addEventListener('change', (e) => {
        st.includeCatalog = e.target.checked;
        if (st.dirty) markDirty();
      });
    });
    root.querySelectorAll('[data-fb-save-build]').forEach((btn) => {
      btn.addEventListener('click', () => void handleBuildAndSave());
    });
    root.querySelector('[data-fb-open-overview]')?.addEventListener('click', () => {
      ctx?.openProjectModule?.('real-time-overview');
    });
    root.querySelectorAll('[data-fb-export-zip]').forEach((btn) => {
      if (btn.closest('[data-fb-export-dropdown]')) return;
      btn.addEventListener('click', () => void handleExportZip());
    });
  }

  async function loadPlan() {
    st.loading = true;
    showBanner(null, '');
    renderAll();
    try {
      const plan = await apiJson(`${st.apiBase}/plan?projectId=${encodeURIComponent(st.projectId)}`, {
        signal: st.abortController?.signal,
      });
      if (!st.mounted) return;
      st.plan = plan;
      const baseRev = plan.featureState?.configRevision || 0;
      const currentSig = getMappingsSignature(plan.mappings);
      const savedDraft = pendingDrafts.get(st.projectId);
      const serverConfig = ensureConfigShape(deepClone(plan.featureState?.config || {}));

      if (savedDraft && savedDraft.baseRevision === baseRev && savedDraft.mappingsSig === currentSig) {
        st.config = ensureConfigShape(deepClone(savedDraft.config));
        st.exportMode = savedDraft.exportMode || 'standard';
        st.includeCatalog = savedDraft.includeCatalog !== false;
        st.dirty = true;
        st.preflight = plan.preflight || null;
        schedulePreflight();
      } else if (
        savedDraft &&
        savedDraft.mappingsSig === currentSig &&
        savedDraft.baseRevision < baseRev &&
        didOnlyRedundancyChange(savedDraft.baseConfig, serverConfig)
      ) {
        const merged = ensureConfigShape(deepClone(savedDraft.config));
        if (serverConfig.redundancy && typeof serverConfig.redundancy === 'object') {
          merged.redundancy = deepClone(serverConfig.redundancy);
        } else {
          delete merged.redundancy;
        }
        const draftRedToggle = savedDraft.config?.modules?.redundancy;
        const baseRedToggle = savedDraft.baseConfig?.modules?.redundancy;
        const serverRedToggle = serverConfig.modules?.redundancy;
        if (serverRedToggle !== baseRedToggle) {
          merged.modules.redundancy = Boolean(serverRedToggle);
        } else if (draftRedToggle !== undefined) {
          merged.modules.redundancy = Boolean(draftRedToggle);
        } else {
          merged.modules.redundancy = Boolean(serverRedToggle);
        }
        st.config = merged;
        st.exportMode = savedDraft.exportMode || 'standard';
        st.includeCatalog = savedDraft.includeCatalog !== false;
        st.dirty = true;
        st.preflight = plan.preflight || null;
        markDirty();
        schedulePreflight();
      } else {
        clearPendingDraft();
        st.config = serverConfig;
        hydrateFeatureTagsFromEntitlements(st.config, plan.entitlementStatus);
        st.preflight = plan.preflight || null;
        st.dirty = false;
      }
      pruneUnlockSelection();
    } catch (err) {
      if (!st.mounted || err?.name === 'AbortError') return;
      showBanner('err', err.message || 'Failed to load Feature Builder plan.');
    } finally {
      if (!st.mounted) return;
      st.loading = false;
      renderAll();
    }
  }

  await loadPlan();
}
