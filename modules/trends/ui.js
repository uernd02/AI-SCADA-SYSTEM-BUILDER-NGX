// High-scale ISA-101 Industrial Trends Coordinator (Vanilla ES module).
// Cleanly mounts two dedicated sub-sections backed by one shared Canvas Chart Engine:
//   1. Single Device & Single Parameter (Focused Diagnostic Inspector)
//   2. Multi Device & Multi Parameter (Cross-Plant Correlation Workbench)
// Zero external dependencies. Crisp in BOTH WinCC Daylight Light and Dark Graphite themes.

import { mountSingleTrendView } from './singleView.js';
import { mountMultiTrendView } from './multiView.js';

const STYLE_ID = 'ngx-mod-trends-v2-style';
const paneStates = new WeakMap();

function injectScopedStyles() {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .trd-mod-root { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
    .trd-subnav-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
      padding: 6px 10px;
      background: var(--bg-panel);
      border: 1px solid var(--border-subtle);
      border-radius: var(--radius-xs);
    }
    .trd-subnav-tabs {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .trd-subtab {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      height: 30px;
      padding: 0 12px;
      border-radius: var(--radius-xs);
      border: 1px solid var(--border-subtle);
      background: var(--bg-input);
      color: var(--text-secondary);
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      transition: background 120ms ease, border-color 120ms ease, color 120ms ease;
    }
    .trd-subtab:hover { border-color: var(--border-strong); color: var(--text-primary); }
    .trd-subtab.active {
      background: var(--flow-cyan);
      border-color: var(--flow-cyan);
      color: #ffffff;
    }
    .trd-subtab-badge {
      font-size: 9.5px;
      font-weight: 700;
      letter-spacing: 0.04em;
      padding: 1px 5px;
      border-radius: 3px;
      background: rgba(128, 128, 128, 0.18);
    }
    .trd-subtab.active .trd-subtab-badge { background: rgba(255, 255, 255, 0.22); color: #ffffff; }
    .trd-status {
      font-size: 11px;
      color: var(--text-secondary);
      min-height: 16px;
      max-width: 100%;
      overflow-wrap: anywhere;
    }
    .trd-status.ok { color: var(--status-ok); }
    .trd-status.err {
      color: var(--alarm-crit);
      background: rgba(220, 38, 38, 0.08);
      border: 1px solid rgba(220, 38, 38, 0.25);
      border-radius: var(--radius-xs);
      padding: 3px 8px;
    }
    .trd-single-root, .trd-multi-root { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
    .trd-cascade-bar {
      display: grid;
      grid-template-columns: minmax(210px, 1.1fr) minmax(240px, 1.3fr) minmax(220px, 0.9fr);
      gap: 10px;
      align-items: end;
    }
    @media (max-width: 960px) {
      .trd-cascade-bar { grid-template-columns: minmax(0, 1fr); }
    }
    .trd-field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
    .trd-field label {
      font-size: 10px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--text-muted);
    }
    .trd-full-select { width: 100%; max-width: none; }
    .trd-inline-row { display: flex; align-items: center; gap: 6px; }
    .trd-mini-num { width: 82px; min-width: 66px; flex: 1; }
    .trd-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      padding: 7px 10px;
      background: var(--bg-panel);
      border: 1px solid var(--border-subtle);
      border-radius: var(--radius-xs);
    }
    .trd-tb-group { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; }
    .trd-panel-head-wrap { flex-wrap: wrap; gap: 6px 10px; }
    .trd-chk-pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      height: 24px;
      padding: 0 8px;
      background: var(--bg-input);
      border: 1px solid var(--border-subtle);
      border-radius: var(--radius-xs);
      color: var(--text-secondary);
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
      user-select: none;
    }
    .trd-chk-pill:hover { border-color: var(--border-strong); color: var(--text-primary); }
    .trd-custom-bar {
      display: none;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
      padding: 6px 10px;
      background: var(--bg-elevated);
      border: 1px solid var(--border-subtle);
      border-radius: var(--radius-xs);
      font-size: 11px;
      color: var(--text-secondary);
    }
    .trd-custom-bar.open { display: flex; }
    .trd-kpi-strip {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
      gap: 8px;
    }
    .trd-kpi-cell {
      padding: 9px 11px;
      background: var(--bg-panel);
      border: 1px solid var(--border-subtle);
      border-radius: var(--radius-xs);
      display: flex;
      flex-direction: column;
      gap: 3px;
      min-width: 0;
    }
    .trd-kpi-cell.primary { border-left: 3px solid var(--flow-cyan); }
    .trd-kpi-lbl {
      font-size: 10px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--text-muted);
    }
    .trd-kpi-val {
      font-size: 17px;
      font-weight: 700;
      color: var(--text-primary);
      font-variant-numeric: tabular-nums;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .trd-kpi-sub {
      font-size: 11px;
      color: var(--text-secondary);
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .trd-workspace {
      display: grid;
      grid-template-columns: 280px minmax(0, 1fr);
      gap: 10px;
      align-items: start;
      min-width: 0;
    }
    .trd-workspace > * { min-width: 0; }
    @media (max-width: 1020px) {
      .trd-workspace { grid-template-columns: minmax(0, 1fr); }
    }
    .trd-chart-col { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
    .trd-picker-body { display: flex; flex-direction: column; gap: 6px; }
    .trd-ergo-note {
      font-size: 10.5px;
      color: var(--alarm-warn);
      background: rgba(217, 119, 6, 0.09);
      border: 1px solid rgba(217, 119, 6, 0.3);
      border-radius: var(--radius-xs);
      padding: 5px 7px;
      line-height: 1.35;
    }
    .trd-dev-tree {
      display: flex;
      flex-direction: column;
      gap: 6px;
      max-height: 520px;
      overflow-y: auto;
      padding-right: 2px;
    }
    .trd-dev-group {
      border: 1px solid var(--border-subtle);
      border-radius: var(--radius-xs);
      background: var(--bg-input);
      overflow: hidden;
    }
    .trd-dev-head {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 5px 7px;
      background: var(--bg-elevated);
      cursor: pointer;
      user-select: none;
      font-size: 11px;
      font-weight: 700;
      color: var(--text-primary);
    }
    .trd-dev-caret { font-size: 10px; color: var(--text-muted); width: 10px; }
    .trd-dev-dot { width: 7px; height: 7px; border-radius: 50%; flex: none; background: var(--text-muted); }
    .trd-dev-dot.ok { background: var(--status-ok); }
    .trd-dev-dot.off { background: var(--alarm-crit); opacity: 0.7; }
    .trd-dev-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .trd-dev-meta { font-size: 10px; color: var(--text-muted); font-variant-numeric: tabular-nums; }
    .trd-mini-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 20px;
      height: 20px;
      padding: 0;
      border-radius: 3px;
      border: 1px solid var(--border-subtle);
      background: var(--bg-panel);
      color: var(--text-primary);
      font-size: 12px;
      font-weight: 700;
      cursor: pointer;
    }
    .trd-mini-btn:hover { border-color: var(--flow-cyan); color: var(--flow-cyan); }
    .trd-dev-tags { display: flex; flex-direction: column; padding: 3px; gap: 2px; }
    .trd-tag-item {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 4px 5px;
      border-radius: var(--radius-xs);
      font-size: 11px;
      color: var(--text-primary);
      cursor: pointer;
    }
    .trd-tag-item:hover { background: var(--bg-hover); }
    .trd-tag-item.checked { background: rgba(2, 132, 199, 0.08); }
    .trd-swatch { width: 8px; height: 8px; border-radius: 2px; border: 1px solid var(--border-subtle); flex: none; }
    .trd-tag-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
    .trd-tag-val { font-size: 10.5px; color: var(--text-muted); white-space: nowrap; font-variant-numeric: tabular-nums; }
    .trd-canvas-wrap {
      position: relative;
      width: 100%;
      min-height: 360px;
      border: 1px solid var(--border-subtle);
      border-radius: var(--radius-xs);
      overflow: hidden;
      background: var(--bg-input);
    }
    .trd-canvas-empty {
      position: absolute;
      inset: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      text-align: center;
      padding: 20px;
      font-size: 12px;
      color: var(--text-muted);
      pointer-events: none;
    }
    .trd-tooltip {
      position: absolute;
      display: none;
      pointer-events: none;
      z-index: 12;
      min-width: 185px;
      max-width: 280px;
      padding: 7px 9px;
      background: var(--bg-panel);
      border: 1px solid var(--border-strong);
      border-radius: var(--radius-xs);
      box-shadow: 0 4px 16px rgba(15, 23, 42, 0.18);
      color: var(--text-primary);
    }
    .trd-cursor-bar {
      margin-top: 8px;
      padding: 6px 10px;
      background: var(--bg-elevated);
      border: 1px solid var(--border-subtle);
      border-radius: var(--radius-xs);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
      font-size: 11px;
      color: var(--text-primary);
      font-variant-numeric: tabular-nums;
    }
    .trd-empty {
      padding: 18px 10px;
      text-align: center;
      color: var(--text-muted);
      font-size: 11.5px;
    }

    /* Single Device Multi-Parameter Picker */
    .trd-ms-wrap { position: relative; width: 100%; min-width: 0; }
    .trd-ms-trigger {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      width: 100%;
      height: 28px;
      padding: 0 9px;
      border: 1px solid var(--border-subtle);
      border-radius: var(--radius-xs);
      background: var(--bg-input);
      color: var(--text-primary);
      font-size: 11.5px;
      font-weight: 500;
      cursor: pointer;
      text-align: left;
    }
    .trd-ms-trigger:hover { border-color: var(--border-strong); }
    .trd-ms-trigger-text {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .trd-ms-caret { font-size: 10px; color: var(--text-muted); flex: none; }
    .trd-ms-popover {
      position: absolute;
      top: calc(100% + 4px);
      left: 0;
      right: 0;
      z-index: 45;
      display: none;
      flex-direction: column;
      gap: 6px;
      padding: 8px;
      background: var(--bg-panel);
      border: 1px solid var(--border-strong);
      border-radius: var(--radius-xs);
      box-shadow: 0 8px 24px rgba(15, 23, 42, 0.22);
      min-width: 260px;
    }
    .trd-ms-popover.open { display: flex; }
    .trd-ms-actions {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      flex-wrap: wrap;
    }
    .trd-ms-list {
      max-height: 240px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 2px;
      border-top: 1px solid var(--border-hairline, var(--border-subtle));
      padding-top: 5px;
    }
    .trd-selected-chips {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 5px;
      padding-top: 8px;
      margin-top: 8px;
      border-top: 1px solid var(--border-hairline, var(--border-subtle));
    }
    .trd-tag-pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      height: 22px;
      padding: 0 6px;
      border-radius: 3px;
      border: 1px solid var(--border-subtle);
      background: var(--bg-elevated);
      color: var(--text-primary);
      font-size: 10.5px;
      font-weight: 600;
      max-width: 260px;
    }
    .trd-tag-pill.hidden-pen { opacity: 0.48; }
    .trd-tag-pill-lbl {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      cursor: pointer;
    }
    .trd-tag-pill-rm {
      border: none;
      background: transparent;
      color: var(--text-muted);
      cursor: pointer;
      padding: 0 2px;
      font-size: 12px;
      line-height: 1;
    }
    .trd-tag-pill-rm:hover { color: var(--alarm-crit); }

    /* Live Tag Status Strip (shown with graph & preserved in fullscreen) */
    .trd-live-status-strip {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .trd-live-tag-card {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      padding: 4px 8px;
      background: var(--bg-panel);
      border: 1px solid var(--border-subtle);
      border-radius: var(--radius-xs);
      font-size: 11px;
      color: var(--text-primary);
      font-variant-numeric: tabular-nums;
      max-width: 100%;
    }
    .trd-live-tag-card.hidden-pen { opacity: 0.48; }
    .trd-live-tag-name {
      font-weight: 600;
      max-width: 200px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      cursor: pointer;
    }
    .trd-live-tag-val { font-weight: 700; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
    .trd-live-tag-range { font-size: 10px; color: var(--text-muted); }

    /* Real-Time Pulse & Chart Type Controls */
    .trd-rt-pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      height: 20px;
      padding: 0 7px;
      border-radius: 3px;
      font-size: 10px;
      font-weight: 700;
      letter-spacing: 0.03em;
      background: rgba(5, 150, 105, 0.12);
      color: var(--status-ok, #059669);
      border: 1px solid rgba(5, 150, 105, 0.35);
    }
    .trd-rt-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--status-ok, #059669);
      animation: trdPulse 1.1s ease-in-out infinite;
    }
    @keyframes trdPulse {
      0%, 100% { opacity: 1; transform: scale(1); }
      50% { opacity: 0.35; transform: scale(0.82); }
    }
    .trd-charttype-group .seg-btn {
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }
    .trd-icon-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      height: 24px;
      padding: 0 8px;
      border-radius: var(--radius-xs);
      border: 1px solid var(--border-subtle);
      background: var(--bg-input);
      color: var(--text-primary);
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
    }
    .trd-icon-btn:hover { border-color: var(--border-strong); background: var(--bg-hover, var(--bg-elevated)); }
    .trd-icon-btn.active {
      background: var(--flow-cyan);
      border-color: var(--flow-cyan);
      color: #ffffff;
    }

    /* Fullscreen Stage (Graph + Status inside workspace, preserving left Project Tree rail & collapsible sidebar) */
    .trd-single-controls-wrap {
      display: flex;
      flex-direction: column;
      gap: 10px;
      min-width: 0;
    }
    .trd-fs-stage {
      display: flex;
      flex-direction: column;
      gap: 10px;
      min-width: 0;
    }
    .tia-editor-scroll:has(.trd-mod-root.trd-graph-fs) {
      display: flex;
      flex-direction: column;
      overflow: hidden;
      padding: 6px 8px;
    }
    .tia-editor-scroll .view-pane:has(> .trd-mod-root.trd-graph-fs) {
      display: flex;
      flex-direction: column;
      flex: 1 1 0;
      height: 100%;
      min-height: 0;
      overflow: hidden;
    }
    .trd-mod-root.trd-graph-fs {
      flex: 1 1 0;
      height: 100%;
      min-height: 0;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .trd-mod-root.trd-graph-fs > .view-header,
    .trd-mod-root.trd-graph-fs > .trd-subnav-bar,
    .trd-mod-root.trd-graph-fs .trd-single-controls-wrap {
      display: none !important;
    }
    .trd-mod-root.trd-graph-fs #trdSubViewHost,
    .trd-mod-root.trd-graph-fs .trd-single-root {
      flex: 1 1 0;
      min-height: 0;
      display: flex;
      flex-direction: column;
    }
    .trd-mod-root.trd-graph-fs .trd-fs-stage {
      flex: 1 1 0;
      min-height: 0;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .trd-mod-root.trd-graph-fs .trd-fs-chart-panel {
      flex: 1 1 0;
      display: flex;
      flex-direction: column;
      min-height: 280px;
    }
    .trd-mod-root.trd-graph-fs .trd-fs-chart-panel > .panel-body {
      flex: 1 1 0;
      display: flex;
      flex-direction: column;
      min-height: 0;
    }
    .trd-mod-root.trd-graph-fs .trd-canvas-wrap {
      flex: 1 1 0;
      min-height: 240px;
      height: 100%;
    }
    .trd-mod-root.trd-graph-fs .trd-canvas-wrap canvas {
      height: 100% !important;
      min-height: 240px;
    }
    .trd-fs-only { display: none; }
    .trd-mod-root.trd-graph-fs .trd-fs-only { display: inline-flex; }
  `;
  document.head.appendChild(style);
}

function escHtml(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function resolveProjectId(ctx) {
  if (!ctx) return '';
  if (typeof ctx.projectId === 'string' && ctx.projectId.trim()) return ctx.projectId.trim();
  if (typeof ctx.activeProjectId === 'string' && ctx.activeProjectId.trim()) return ctx.activeProjectId.trim();
  if (typeof ctx.getProjectId === 'function') return String(ctx.getProjectId() || '').trim();
  return '';
}

/**
 * Safely resolve the Trends API base URL across Builder (""), Standalone ZIP & Run/Go ("/api/modules/trends"),
 * and origin-prefixed hosts ("http://host:port") without ever double-prefixing.
 */
function resolveModuleBaseUrl(rawApiBase, defaultPath) {
  const clean = String(rawApiBase || '').trim().replace(/\/+$/, '');
  if (!clean) return defaultPath;
  if (clean === defaultPath || clean.endsWith(defaultPath) || /\/api\/modules\/[^/]+$/i.test(clean)) {
    return clean;
  }
  return `${clean}${defaultPath}`;
}

function resolveInitialMode(ctx) {
  const candidate = String(
    ctx?.initialMode ||
    ctx?.trendMode ||
    ctx?.moduleOptions?.trendMode ||
    ctx?.moduleOptions?.initialMode ||
    ''
  ).trim().toLowerCase();
  if (candidate === 'single' || candidate === 'multi') return candidate;
  if (ctx?.initialTag || ctx?.moduleOptions?.tag) return 'single';
  return 'single';
}

export function unmountModule(pane) {
  const st = paneStates.get(pane);
  if (!st) return;
  st.disposed = true;
  if (st.activeViewHandle) {
    try {
      st.activeViewHandle.destroy();
    } catch {
      // Ignore cleanup error
    }
    st.activeViewHandle = null;
  }
  if (st.abortController) {
    try {
      st.abortController.abort();
    } catch {
      // Ignore abort cleanup
    }
    st.abortController = null;
  }
  paneStates.delete(pane);
}

export async function renderModule(pane, ctx = {}) {
  if (!pane) return;
  unmountModule(pane);
  injectScopedStyles();

  const projectId = resolveProjectId(ctx);
  const baseUrl = resolveModuleBaseUrl(ctx?.apiBase, '/api/modules/trends');
  const initialMode = resolveInitialMode(ctx);
  const initialDeviceId = String(ctx?.deviceId || ctx?.initialDeviceId || ctx?.moduleOptions?.deviceId || '').trim();
  const initialTag = String(ctx?.tag || ctx?.initialTag || ctx?.moduleOptions?.tag || '').trim();

  const state = {
    disposed: false,
    projectId,
    baseUrl,
    mode: initialMode,
    abortController: new AbortController(),
    activeViewHandle: null,
  };
  paneStates.set(pane, state);

  if (!projectId) {
    pane.innerHTML = `
      <div class="trd-mod-root">
        <div class="view-header">
          <div>
            <div class="view-title">Trends</div>
            <div class="view-sub">ISA-101 Live &amp; Historical Trend Analysis — Single Parameter Inspector &amp; Multi-Device Workbench.</div>
          </div>
        </div>
        <div class="panel"><div class="panel-body"><div class="trd-empty">Select or open a project to analyze live and historical trends.</div></div></div>
      </div>
    `;
    return;
  }

  pane.innerHTML = `
    <div class="trd-mod-root">
      <div class="view-header">
        <div>
          <div class="view-title">
            <span>Trends</span>
            <span class="chip cyan">${escHtml(projectId)}</span>
            <span class="chip" id="trdModeBadge">Single Device &amp; Parameter</span>
          </div>
          <div class="view-sub">ISA-101 live &amp; historical trends with server-side Min-Max peak preservation, quality gap detection &amp; ISA-18.2 alarm overlays.</div>
        </div>
        <div class="trd-tb-group">
          <span class="trd-status" id="trdStatusLine" role="status" aria-live="polite"></span>
          <button type="button" class="btn sm" id="trdRefreshBtn">Refresh</button>
        </div>
      </div>

      <!-- Two Dedicated Industrial Sub-Sections Switcher (synced with Project Tree) -->
      <div class="trd-subnav-bar" role="tablist" aria-label="Trends Sub-Sections">
        <div class="trd-subnav-tabs">
          <button type="button" class="trd-subtab${initialMode === 'single' ? ' active' : ''}" role="tab" aria-selected="${initialMode === 'single' ? 'true' : 'false'}" data-trend-mode="single">
            <span>Single Device &amp; Parameters</span>
            <span class="trd-subtab-badge">INSPECTOR</span>
          </button>
          <button type="button" class="trd-subtab${initialMode === 'multi' ? ' active' : ''}" role="tab" aria-selected="${initialMode === 'multi' ? 'true' : 'false'}" data-trend-mode="multi">
            <span>Multi Device &amp; Multi Parameter</span>
            <span class="trd-subtab-badge">WORKBENCH</span>
          </button>
        </div>
        <span style="font-size:11px;color:var(--text-muted);" id="trdSubDesc"></span>
      </div>

      <div id="trdSubViewHost" style="min-width:0;"></div>
    </div>
  `;

  const $ = (id) => pane.querySelector(`#${id}`);

  function setStatus(message, tone = '') {
    const el = $('trdStatusLine');
    if (!el) return;
    el.textContent = message || '';
    el.className = `trd-status${tone ? ` ${tone}` : ''}`;
  }

  async function apiJson(subPath, options = {}) {
    const res = await fetch(`${state.baseUrl}${subPath}`, {
      credentials: 'same-origin',
      ...options,
      signal: state.abortController?.signal,
    });
    const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
    if (!res.ok || data?.ok === false) {
      throw new Error(data?.error || `Request failed (${res.status})`);
    }
    return data;
  }

  const api = {
    getTags: (deviceId = '') => {
      const qs = new URLSearchParams({ projectId: state.projectId });
      if (deviceId) qs.set('deviceId', deviceId);
      return apiJson(`/tags?${qs.toString()}`);
    },
    getSeries: (params = {}) => {
      const qs = new URLSearchParams({ projectId: state.projectId });
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
      }
      return apiJson(`/series?${qs.toString()}`);
    },
    listViews: (mode = '') => {
      const qs = new URLSearchParams({ projectId: state.projectId });
      if (mode) qs.set('mode', mode);
      return apiJson(`/views?${qs.toString()}`);
    },
    saveView: (body) => apiJson('/views', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    deleteView: (viewId) => apiJson(`/views/${encodeURIComponent(viewId)}?projectId=${encodeURIComponent(state.projectId)}`, {
      method: 'DELETE',
    }),
    buildExportCsvUrl: (params = {}) => {
      const qs = new URLSearchParams({ projectId: state.projectId });
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
      }
      return `${state.baseUrl}/export.csv?${qs.toString()}`;
    },
  };

  function mountSubMode(nextMode, { notifyHost = false } = {}) {
    if (state.disposed) return;
    const mode = nextMode === 'multi' ? 'multi' : 'single';
    state.mode = mode;

    if (state.activeViewHandle) {
      try {
        state.activeViewHandle.destroy();
      } catch {
        // Ignore teardown error
      }
      state.activeViewHandle = null;
    }

    const subHost = $('trdSubViewHost');
    if (!subHost) return;
    subHost.innerHTML = '';
    setStatus('', '');

    pane.querySelectorAll('button[data-trend-mode]').forEach((btn) => {
      const active = btn.dataset.trendMode === mode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });

    const badge = $('trdModeBadge');
    const desc = $('trdSubDesc');
    if (mode === 'single') {
      if (badge) badge.textContent = 'Single Device & Parameter';
      if (desc) desc.textContent = 'Single-device multi-parameter trends · Real-Time 1s refresh · Line/Bar/Pie/Dot · Fullscreen';
      state.activeViewHandle = mountSingleTrendView(subHost, {
        projectId: state.projectId,
        api,
        initialDeviceId,
        initialTag,
        onStatus: setStatus,
      });
    } else {
      if (badge) badge.textContent = 'Multi Device & Multi Parameter';
      if (desc) desc.textContent = 'Cross-device correlation · Stacked ISA-101 lanes · Unit-grouped Multi-Y & Normalized %';
      state.activeViewHandle = mountMultiTrendView(subHost, {
        projectId: state.projectId,
        api,
        onStatus: setStatus,
      });
    }

    if (notifyHost && typeof ctx?.onSubViewChange === 'function') {
      try {
        ctx.onSubViewChange(`trends:${mode}`);
      } catch {
        // Ignore host sync callback error
      }
    }
  }

  pane.querySelectorAll('button[data-trend-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const m = btn.dataset.trendMode;
      if (m && m !== state.mode) {
        mountSubMode(m, { notifyHost: true });
      }
    });
  });

  $('trdRefreshBtn')?.addEventListener('click', () => {
    void state.activeViewHandle?.refresh?.();
  });

  mountSubMode(initialMode, { notifyHost: false });
}
