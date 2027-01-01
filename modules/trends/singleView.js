// Sub-Section 1: Single Device & Parameters — ISA-101 Focused Device Inspector.
// Cascading selection: Step 1 (Single Device) -> Step 2 (Multi-Parameter / Multi-Tag of that Device).
// Features: Real-Time 1s refresh mode + historical presets (5m..30d, Custom),
// SCADA international standard chart types (Line, Bar, Pie, Dot),
// Project Tree collapse button, Graph + Status Fullscreen view,
// ISA-18.2 alarm limit bands, quality-gap honesty, Dual-Cursor A/B Delta, CSV & PNG export.

import { createTrendChart, formatDuration, formatNum, SERIES_PALETTE } from './chartEngine.js';

const PRESET_RANGES = [
  { key: 'realtime', label: 'Real-Time' },
  { key: '5m', label: '5m' },
  { key: '15m', label: '15m' },
  { key: '30m', label: '30m' },
  { key: '1h', label: '1h' },
  { key: '6h', label: '6h' },
  { key: '24h', label: '24h' },
  { key: '7d', label: '7d' },
  { key: '30d', label: '30d' },
  { key: 'custom', label: 'Custom' },
];

const CHART_TYPES = [
  {
    key: 'line',
    label: 'Line',
    title: 'ISA-101 Continuous / Stepped Trend Line',
    icon: '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="1.5,12 5.5,7.5 9,9.5 14.5,3.5"/></svg>',
  },
  {
    key: 'bar',
    label: 'Bar',
    title: 'ISA-101 Time-Bucketed Bar Graph',
    icon: '<svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor"><rect x="2" y="8" width="2.8" height="6" rx="0.5"/><rect x="6.6" y="4.5" width="2.8" height="9.5" rx="0.5"/><rect x="11.2" y="2.5" width="2.8" height="11.5" rx="0.5"/></svg>',
  },
  {
    key: 'pie',
    label: 'Pie',
    title: 'ISA-101 Parameter Share / Operating-Band Distribution Pie',
    icon: '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="8" cy="8" r="5.8"/><path d="M8 2.2V8h5.8"/></svg>',
  },
  {
    key: 'dot',
    label: 'Dot',
    title: 'ISA-101 / IEC 62682 SCADA Standard Discrete Sample Dot Plot',
    icon: '<svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor"><circle cx="3.2" cy="11.2" r="1.7"/><circle cx="6.8" cy="6.2" r="1.7"/><circle cx="10.2" cy="9.4" r="1.7"/><circle cx="13.2" cy="4.0" r="1.7"/></svg>',
  },
];

const SVG_SIDEBAR_TOGGLE = '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="1.5" y="2.5" width="13" height="11" rx="1"/><line x1="6" y1="2.5" x2="6" y2="13.5"/></svg>';
const SVG_FS_ENTER = '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter"><polyline points="2,6 2,2 6,2"/><polyline points="10,2 14,2 14,6"/><polyline points="14,10 14,14 10,14"/><polyline points="6,14 2,14 2,10"/></svg>';
const SVG_FS_EXIT = '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="square" stroke-linejoin="miter"><polyline points="6,2 6,6 2,6"/><polyline points="14,6 10,6 10,2"/><polyline points="10,14 10,10 14,10"/><polyline points="2,10 6,10 6,14"/></svg>';

function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function qualityClass(q) {
  const s = String(q || '').toUpperCase();
  if (s === 'GOOD') return 'ok';
  if (s === 'STALE') return 'warn';
  if (s === 'BAD' || s === 'DISCONNECTED') return 'crit';
  return '';
}

function toMsFromLocal(val) {
  if (!val) return '';
  const ms = Date.parse(val);
  return Number.isFinite(ms) ? String(ms) : '';
}

function findHostSidebarControl() {
  if (typeof document === 'undefined') return null;
  const rtBtn = document.getElementById('rtSidebarToggleBtn');
  if (rtBtn) {
    const sidebarEl = document.getElementById('rtSidebar');
    return {
      btn: rtBtn,
      sidebarEl,
      isCollapsed: () => Boolean(sidebarEl?.classList.contains('collapsed')),
    };
  }
  const builderBtn = document.getElementById('tiaRailTree');
  if (builderBtn) {
    const sidebarEl = document.getElementById('tiaSidebar');
    return {
      btn: builderBtn,
      sidebarEl,
      isCollapsed: () => Boolean(sidebarEl?.classList.contains('collapsed')),
    };
  }
  return null;
}

/**
 * Mount the Single Device & Multi-Parameter Inspector inside a host container.
 *
 * @param {HTMLElement} host
 * @param {{
 *   projectId: string,
 *   api: {
 *     getTags: (deviceId?: string) => Promise<any>,
 *     getSeries: (params: Record<string, any>) => Promise<any>,
 *     listViews: (mode?: string) => Promise<any>,
 *     saveView: (body: Record<string, any>) => Promise<any>,
 *     deleteView: (viewId: string) => Promise<any>,
 *     buildExportCsvUrl: (params: Record<string, any>) => string,
 *   },
 *   initialDeviceId?: string,
 *   initialTag?: string,
 *   onStatus?: (msg: string, tone?: string) => void,
 * }} deps
 */
export function mountSingleTrendView(host, { projectId, api, initialDeviceId = '', initialTag = '', onStatus = null }) {
  const initTagStr = String(initialTag || '').trim();
  const st = {
    disposed: false,
    devices: [],
    tags: [],
    selectedDeviceId: String(initialDeviceId || '').trim(),
    selectedTags: initTagStr ? [initTagStr] : [],
    userClearedSelection: false,
    hiddenTags: new Set(),
    tagColorMap: new Map(),
    tagSearch: '',
    popoverOpen: false,
    rangeKey: '1h',
    chartType: 'line', // 'line' | 'bar' | 'pie' | 'dot'
    isFullscreen: false,
    enteredDocFullscreen: false,
    customFrom: '',
    customTo: '',
    liveFrozen: false,
    pausedByZoom: false,
    fetchSeq: 0,
    pollTicks: 0,
    lastUpdatedMs: null,
    showAlarms: true,
    showAlarmBands: true,
    yMin: null,
    yMax: null,
    views: [],
    activeViewId: '',
    seriesPayload: null,
    pollTimer: null,
    pollIntervalMs: 2500,
    chart: null,
  };

  function getColorForTag(tag) {
    if (!st.tagColorMap.has(tag)) {
      st.tagColorMap.set(tag, SERIES_PALETTE[st.tagColorMap.size % SERIES_PALETTE.length]);
    }
    return st.tagColorMap.get(tag);
  }

  function getCurrentDevice() {
    return st.devices.find((d) => d.deviceId === st.selectedDeviceId) || null;
  }

  host.innerHTML = `
    <div class="trd-single-root">
      <div class="trd-single-controls-wrap">
      <!-- Cascading Step 1 (Single Device) -> Step 2 (Multi-Tag / Parameter Picker) Selector Bar -->
      <div class="panel">
        <div class="panel-body">
          <div class="trd-cascade-bar">
            <div class="trd-field trd-field-dev">
              <label for="trdSDevSelect">1. Select Device (Single)</label>
              <select class="tb-select trd-full-select" id="trdSDevSelect">
                <option value="">Loading project devices...</option>
              </select>
            </div>
            <div class="trd-field trd-field-tag">
              <label>2. Select Parameters (Multi-Tag)</label>
              <div class="trd-ms-wrap" id="trdSTagWrap">
                <button type="button" class="trd-ms-trigger" id="trdSTagDropBtn" aria-haspopup="listbox" aria-expanded="false">
                  <span class="trd-ms-trigger-text" id="trdSTagDropLabel">Select a device first...</span>
                  <span class="trd-ms-caret" aria-hidden="true">▾</span>
                </button>
                <div class="trd-ms-popover" id="trdSTagPopover" role="listbox" aria-multiselectable="true">
                  <input class="input" id="trdSTagSearch" type="search" placeholder="Search parameters of this device..." />
                  <div class="trd-ms-actions">
                    <div class="trd-tb-group">
                      <button type="button" class="btn sm" id="trdSTagSelectAllBtn" title="Select all parameters of this device">Select All</button>
                      <button type="button" class="btn sm" id="trdSTagNumericBtn" title="Select numeric parameters of this device">Numeric</button>
                      <button type="button" class="btn sm" id="trdSTagClearBtn" title="Clear parameter selection">Clear</button>
                    </div>
                    <span style="font-size:10.5px;color:var(--text-muted);" id="trdSTagPopCount">0 selected</span>
                  </div>
                  <div class="trd-ms-list" id="trdSTagList">
                    <div class="trd-empty">Select a device first...</div>
                  </div>
                </div>
              </div>
            </div>
            <div class="trd-field trd-field-y">
              <label>Y-Axis Scale</label>
              <div class="trd-inline-row">
                <input class="input num trd-mini-num" id="trdSYMin" type="number" step="any" placeholder="Auto Min" title="Manual Y-Axis Min (leave blank for Auto)" />
                <input class="input num trd-mini-num" id="trdSYMax" type="number" step="any" placeholder="Auto Max" title="Manual Y-Axis Max (leave blank for Auto)" />
                <button type="button" class="btn sm" id="trdSYAutoBtn" title="Reset Y-axis to auto-scale">Auto</button>
              </div>
            </div>
          </div>
          <div class="trd-selected-chips" id="trdSSelectedChips" style="display:none;"></div>
        </div>
      </div>

      <!-- Time Range (Real-Time + Historical Presets), Live Freeze, Alarm Overlays, Views & Export Toolbar -->
      <div class="trd-toolbar">
        <div class="trd-tb-group">
          <div class="seg-group" id="trdSRangeGroup">
            ${PRESET_RANGES.map((r) => `
              <button type="button" class="seg-btn${r.key === '1h' ? ' active' : ''}" data-range="${r.key}" title="${r.key === 'realtime' ? 'Real-Time rolling 60s window with 1-second live refresh' : `Show ${r.label} window`}">${r.label}</button>
            `).join('')}
          </div>
          <button type="button" class="btn sm" id="trdSFreezeBtn" title="Pause live auto-refresh while inspecting">Live</button>
          <button type="button" class="btn sm" id="trdSResetZoomBtn" style="display:none;">Reset Zoom</button>
        </div>

        <div class="trd-tb-group">
          <label class="trd-chk-pill" title="Overlay ISA-18.2 HH/H/L/LL alarm threshold lines">
            <input type="checkbox" id="trdSBandsChk" checked />
            <span>Alarm Limits</span>
          </label>
          <label class="trd-chk-pill" title="Overlay vertical alarm event markers">
            <input type="checkbox" id="trdSAlarmsChk" checked />
            <span>Alarm Events</span>
          </label>
          <select class="tb-select" id="trdSViewsSel" style="min-width:130px;height:24px;font-size:11px;">
            <option value="">Saved Views (0)</option>
          </select>
          <button type="button" class="btn sm primary" id="trdSSaveViewBtn">Save View</button>
          <button type="button" class="btn sm danger" id="trdSDelViewBtn" disabled>Delete</button>
          <button type="button" class="btn sm" id="trdSCsvBtn" title="Download formula-safe CSV">CSV</button>
          <button type="button" class="btn sm" id="trdSPngBtn" title="Download chart PNG snapshot">PNG</button>
        </div>
      </div>

      <div class="trd-custom-bar" id="trdSCustomBar">
        <label>From <input class="input" type="datetime-local" id="trdSFromInput" /></label>
        <label>To <input class="input" type="datetime-local" id="trdSToInput" /></label>
        <button type="button" class="btn sm primary" id="trdSApplyCustomBtn">Apply Range</button>
      </div>
      </div>

      <!-- Fullscreen Stage: Status KPI Strip + Live Tag Status Strip + Graph Panel -->
      <div class="trd-fs-stage" id="trdSFsStage">
        <!-- ISA-101 Precision Telemetry KPI Strip -->
        <div class="trd-kpi-strip" id="trdSKpiStrip">
          <div class="trd-kpi-cell primary">
            <div class="trd-kpi-lbl">Live / Latest</div>
            <div class="trd-kpi-val num" id="trdSKpiLive">—</div>
            <div class="trd-kpi-sub" id="trdSKpiQual">Select parameter(s)</div>
          </div>
          <div class="trd-kpi-cell">
            <div class="trd-kpi-lbl">Min / Max</div>
            <div class="trd-kpi-val num" id="trdSKpiMinMax">—</div>
            <div class="trd-kpi-sub" id="trdSKpiAvg">Avg: — · σ: —</div>
          </div>
          <div class="trd-kpi-cell">
            <div class="trd-kpi-lbl">Window Delta (Δ)</div>
            <div class="trd-kpi-val num" id="trdSKpiDelta">—</div>
            <div class="trd-kpi-sub" id="trdSKpiHealth">Good: — · Gaps: —</div>
          </div>
          <div class="trd-kpi-cell">
            <div class="trd-kpi-lbl">Data Source</div>
            <div class="trd-kpi-val num" id="trdSKpiSource">—</div>
            <div class="trd-kpi-sub" id="trdSKpiSamples">Samples: —</div>
          </div>
        </div>

        <!-- Per-Tag Live Status Strip (stays visible with graph in Fullscreen) -->
        <div class="trd-live-status-strip" id="trdSTagStatusStrip" style="display:none;"></div>

        <!-- Focused Engineering-Unit Chart Panel -->
        <div class="panel trd-fs-chart-panel" id="trdSChartPanel">
          <div class="panel-head trd-panel-head-wrap">
            <div class="trd-tb-group">
              <span class="pane-title" id="trdSChartTitle">SINGLE DEVICE TREND</span>
              <span class="chip" id="trdSTypeChip" style="display:none;"></span>
              <span class="chip" id="trdSRangeChip">1h</span>
              <span class="trd-rt-pill" id="trdSRtBadge" style="display:none;" title="Real-Time 1-second auto-refresh active">
                <span class="trd-rt-dot"></span>
                <span>REAL-TIME · 1s</span>
              </span>
              <span style="font-size:10.5px;color:var(--text-muted);font-variant-numeric:tabular-nums;" id="trdSLastUpdated"></span>
            </div>

            <div class="trd-tb-group">
              <!-- SCADA International Standard Graph Types: Line, Bar, Pie, Dot -->
              <div class="seg-group trd-charttype-group" id="trdSChartTypeGroup" role="group" aria-label="Graph Type">
                ${CHART_TYPES.map((ct) => `
                  <button type="button" class="seg-btn${ct.key === 'line' ? ' active' : ''}" data-chart-type="${ct.key}" title="${esc(ct.title)}">
                    <span style="display:inline-flex;align-items:center;" aria-hidden="true">${ct.icon}</span>
                    <span>${ct.label}</span>
                  </button>
                `).join('')}
              </div>

              <!-- Fullscreen quick Live / Real-Time controls -->
              <button type="button" class="btn sm trd-fs-only" id="trdSFsRtBtn" title="Switch to Real-Time 1s refresh">Real-Time</button>
              <button type="button" class="btn sm trd-fs-only" id="trdSFsFreezeBtn" title="Pause / Resume live updates">Live</button>

              <!-- Project Tree Collapse Button (mirrors shell Project Tree collapse control) -->
              <button type="button" class="trd-icon-btn" id="trdSTreeToggleBtn" title="Collapse / Expand Project Tree" aria-label="Toggle Project Tree">
                <span style="display:inline-flex;align-items:center;" aria-hidden="true">${SVG_SIDEBAR_TOGGLE}</span>
              </button>

              <!-- Fullscreen Graph + Status Button -->
              <button type="button" class="trd-icon-btn" id="trdSFullscreenBtn" title="Open Graph &amp; Status in Fullscreen" aria-pressed="false">
                <span id="trdSFsIcon" style="display:inline-flex;align-items:center;" aria-hidden="true">${SVG_FS_ENTER}</span>
                <span id="trdSFsLabel">Fullscreen</span>
              </button>
            </div>
          </div>

          <div class="panel-body">
            <div class="trd-canvas-wrap" id="trdSCanvasWrap">
              <canvas id="trdSCanvas" style="width:100%;height:380px;display:block;cursor:crosshair;"></canvas>
              <div class="trd-tooltip" id="trdSTooltip"></div>
              <div class="trd-canvas-empty" id="trdSEmpty">Select a device and one or more parameters above to inspect live &amp; historical telemetry.</div>
            </div>

            <!-- Dual-Cursor A/B Delta Strip -->
            <div class="trd-cursor-bar" id="trdSCursorBar" style="display:none;">
              <span class="trd-cursor-info" id="trdSCursorInfo"></span>
              <button type="button" class="btn sm" id="trdSClearCursorsBtn">Clear Cursors</button>
            </div>
            <div style="margin-top:5px;font-size:10.5px;color:var(--text-muted);display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px;" id="trdSChartHint">
              <span>Click chart: A/B Cursors · Drag: Zoom · Dbl-click: Reset Zoom</span>
              <span id="trdSFormatNote">SCADA Standard Format: Line</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;

  const $ = (id) => host.querySelector(`#${id}`);

  st.chart = createTrendChart({
    canvas: $('trdSCanvas'),
    tooltipEl: $('trdSTooltip'),
    onCursorsChange: ({ a, b, values }) => {
      const bar = $('trdSCursorBar');
      const info = $('trdSCursorInfo');
      if (!bar || !info) return;
      if (a === null && b === null) {
        bar.style.display = 'none';
        return;
      }
      bar.style.display = 'flex';
      const visibleSelected = st.selectedTags.filter((t) => !st.hiddenTags.has(t));
      const parts = [];
      if (visibleSelected.length === 1) {
        const entry = values[visibleSelected[0]] || null;
        const unit = entry?.unit ? ` ${entry.unit}` : '';
        if (a !== null) {
          parts.push(`<strong>A:</strong> ${new Date(a).toLocaleTimeString([], { hour12: false })} (${entry?.valA !== null && entry?.valA !== undefined ? `${formatNum(entry.valA, 3)}${esc(unit)}` : '—'})`);
        }
        if (b !== null) {
          parts.push(`<strong>B:</strong> ${new Date(b).toLocaleTimeString([], { hour12: false })} (${entry?.valB !== null && entry?.valB !== undefined ? `${formatNum(entry.valB, 3)}${esc(unit)}` : '—'})`);
          parts.push(`<strong>Δt:</strong> ${esc(formatDuration(b - a))}`);
          if (entry?.deltaY !== null && entry?.deltaY !== undefined) {
            parts.push(`<strong>Δy:</strong> ${entry.deltaY > 0 ? '+' : ''}${formatNum(entry.deltaY, 3)}${esc(unit)}`);
          }
          if (entry?.ratePerMin !== null && entry?.ratePerMin !== undefined) {
            parts.push(`<strong>Rate:</strong> ${entry.ratePerMin > 0 ? '+' : ''}${formatNum(entry.ratePerMin, 3)}${esc(unit)}/min`);
          }
        }
      } else {
        if (a !== null) parts.push(`<strong>Cursor A:</strong> ${new Date(a).toLocaleTimeString([], { hour12: false })}`);
        if (b !== null) {
          parts.push(`<strong>Cursor B:</strong> ${new Date(b).toLocaleTimeString([], { hour12: false })}`);
          parts.push(`<strong>Δt:</strong> ${esc(formatDuration(b - a))}`);
          const deltas = Object.entries(values || {})
            .filter(([, v]) => v && v.deltaY !== null)
            .slice(0, 4)
            .map(([tag, v]) => `${esc(tag)}: ${v.deltaY > 0 ? '+' : ''}${formatNum(v.deltaY, 2)}${v.unit ? ` ${esc(v.unit)}` : ''}`);
          if (deltas.length) parts.push(`<strong>Δy:</strong> ${deltas.join(' · ')}`);
        }
      }
      info.innerHTML = parts.join(' &nbsp;·&nbsp; ');
    },
    onZoomRange: (zoom) => {
      const btn = $('trdSResetZoomBtn');
      if (btn) btn.style.display = zoom ? 'inline-flex' : 'none';
      if (zoom && !st.liveFrozen) {
        st.liveFrozen = true;
        st.pausedByZoom = true;
        updateFreezeButton();
      } else if (!zoom && st.pausedByZoom) {
        st.liveFrozen = false;
        st.pausedByZoom = false;
        updateFreezeButton();
      }
    },
  });

  function updateFreezeButton() {
    const syncBtn = (btn) => {
      if (!btn) return;
      btn.textContent = st.liveFrozen ? 'Paused' : 'Live';
      btn.classList.toggle('warn', st.liveFrozen);
      btn.classList.toggle('ok', !st.liveFrozen);
    };
    syncBtn($('trdSFreezeBtn'));
    syncBtn($('trdSFsFreezeBtn'));
    updateRealTimeBadge();
  }

  function updateRealTimeBadge() {
    const rtBadge = $('trdSRtBadge');
    const fsRtBtn = $('trdSFsRtBtn');
    const isRtActive = st.rangeKey === 'realtime' && !st.liveFrozen;
    if (rtBadge) rtBadge.style.display = isRtActive ? 'inline-flex' : 'none';
    if (fsRtBtn) fsRtBtn.classList.toggle('primary', st.rangeKey === 'realtime');
  }

  function syncTreeToggleButton() {
    const btn = $('trdSTreeToggleBtn');
    if (!btn) return;
    const ctrl = findHostSidebarControl();
    if (!ctrl) {
      btn.style.display = 'none';
      return;
    }
    // Always keep Project Tree collapse/expand button visible (including during Fullscreen!)
    btn.style.display = 'inline-flex';
    const collapsed = ctrl.isCollapsed();
    btn.classList.toggle('active', !collapsed);
    btn.setAttribute('aria-pressed', !collapsed ? 'true' : 'false');
    btn.title = collapsed ? 'Open Project Tree Sidebar' : 'Collapse Project Tree Sidebar';
  }

  function syncFullscreenUi() {
    const modRoot = host.closest?.('.trd-mod-root') || null;
    const stage = $('trdSFsStage');
    const btn = $('trdSFullscreenBtn');
    const icon = $('trdSFsIcon');
    const lbl = $('trdSFsLabel');
    const canvas = $('trdSCanvas');
    if (modRoot) modRoot.classList.toggle('trd-graph-fs', st.isFullscreen);
    if (stage) stage.classList.toggle('trd-fs-active', st.isFullscreen);
    if (btn) {
      btn.classList.toggle('active', st.isFullscreen);
      btn.setAttribute('aria-pressed', st.isFullscreen ? 'true' : 'false');
      btn.title = st.isFullscreen ? 'Exit Fullscreen (Esc)' : 'Open Graph & Status in Fullscreen';
    }
    if (icon) icon.innerHTML = st.isFullscreen ? SVG_FS_EXIT : SVG_FS_ENTER;
    if (lbl) lbl.textContent = st.isFullscreen ? 'Exit Fullscreen' : 'Fullscreen';
    if (canvas && !st.isFullscreen) {
      canvas.style.height = '380px';
    }
    syncTreeToggleButton();
    renderLiveTagStatusStrip(Array.isArray(st.seriesPayload?.series) ? st.seriesPayload.series : []);
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => st.chart?.render());
    }
    setTimeout(() => {
      if (!st.disposed) st.chart?.render();
    }, 120);
  }

  async function setGraphFullscreen(nextState) {
    const wantFs = Boolean(nextState);
    if (wantFs === st.isFullscreen) return;
    st.isFullscreen = wantFs;

    if (wantFs) {
      // Collapse expanded left Project Tree sidebar automatically so Graph + Status gets full width
      // while keeping the far-left Project Tree rail & collapse toggle icon accessible during Fullscreen!
      const ctrl = findHostSidebarControl();
      if (ctrl && !ctrl.isCollapsed()) {
        ctrl.btn.click();
      }
    }

    syncFullscreenUi();

    try {
      const docEl = document.documentElement;
      const currentFsEl = document.fullscreenElement || document.webkitFullscreenElement;
      if (wantFs) {
        if (!currentFsEl) {
          st.enteredDocFullscreen = true;
          if (typeof docEl?.requestFullscreen === 'function') {
            await docEl.requestFullscreen();
          } else if (typeof docEl?.webkitRequestFullscreen === 'function') {
            docEl.webkitRequestFullscreen();
          }
        } else {
          st.enteredDocFullscreen = false;
        }
      } else if (st.enteredDocFullscreen && currentFsEl) {
        st.enteredDocFullscreen = false;
        if (typeof document.exitFullscreen === 'function') {
          await document.exitFullscreen();
        } else if (typeof document.webkitExitFullscreen === 'function') {
          document.webkitExitFullscreen();
        }
      }
    } catch {
      // Workspace fullscreen with left Project Tree rail remains cleanly active even if browser blocks native FS
    }
  }

  function setPopoverOpen(open) {
    st.popoverOpen = Boolean(open);
    const pop = $('trdSTagPopover');
    const trigger = $('trdSTagDropBtn');
    if (pop) pop.classList.toggle('open', st.popoverOpen);
    if (trigger) trigger.setAttribute('aria-expanded', st.popoverOpen ? 'true' : 'false');
    if (st.popoverOpen) {
      const searchEl = $('trdSTagSearch');
      if (searchEl) searchEl.focus();
    }
  }

  function renderDeviceDropdown() {
    const sel = $('trdSDevSelect');
    if (!sel) return;
    if (st.devices.length === 0) {
      sel.innerHTML = '<option value="">No trendable devices configured yet</option>';
      st.selectedDeviceId = '';
      st.selectedTags = [];
      renderTagMultiPicker();
      return;
    }

    // Preserve selection or auto-select device matching initialTag or first connected device
    if (st.selectedTags.length > 0 && !st.selectedDeviceId) {
      const matched = st.tags.find((t) => t.tag === st.selectedTags[0]);
      if (matched) st.selectedDeviceId = matched.deviceId;
    }
    if (!st.selectedDeviceId || !st.devices.some((d) => d.deviceId === st.selectedDeviceId)) {
      const connected = st.devices.find((d) => d.state === 'connected');
      st.selectedDeviceId = (connected || st.devices[0]).deviceId;
    }

    sel.innerHTML = st.devices.map((d) => {
      const statusTxt = d.state === 'connected' ? 'ONLINE' : 'OFFLINE';
      const protoTxt = d.protocol ? ` · ${d.protocol.toUpperCase()}` : '';
      return `<option value="${esc(d.deviceId)}"${d.deviceId === st.selectedDeviceId ? ' selected' : ''}>${esc(d.deviceName)}${esc(protoTxt)} [${statusTxt} · ${d.tags.length} tags]</option>`;
    }).join('');

    renderTagMultiPicker();
  }

  function renderSelectedTagChips() {
    const hostChips = $('trdSSelectedChips');
    if (!hostChips) return;
    if (st.selectedTags.length === 0) {
      hostChips.style.display = 'none';
      hostChips.innerHTML = '';
      return;
    }
    hostChips.style.display = 'flex';
    hostChips.innerHTML = st.selectedTags.map((tag) => {
      const color = getColorForTag(tag);
      const isHidden = st.hiddenTags.has(tag);
      return `
        <span class="trd-tag-pill${isHidden ? ' hidden-pen' : ''}" title="${esc(tag)} — Click label to hide/show on graph">
          <span class="trd-swatch" style="background:${color};border-color:${color};"></span>
          <span class="trd-tag-pill-lbl" data-toggle-vis="${esc(tag)}">${esc(tag)}</span>
          <button type="button" class="trd-tag-pill-rm" data-remove-tag="${esc(tag)}" aria-label="Remove ${esc(tag)}" title="Remove parameter">×</button>
        </span>
      `;
    }).join('');
  }

  function renderTagMultiPicker() {
    const triggerLbl = $('trdSTagDropLabel');
    const popList = $('trdSTagList');
    const popCount = $('trdSTagPopCount');
    const dev = getCurrentDevice();
    const devTags = dev?.tags || [];

    if (devTags.length === 0) {
      st.selectedTags = [];
      if (triggerLbl) triggerLbl.textContent = 'No numeric/boolean parameters on this device';
      if (popCount) popCount.textContent = '0 selected';
      if (popList) popList.innerHTML = '<div class="trd-empty">No numeric/boolean parameters on this device.</div>';
      renderSelectedTagChips();
      return;
    }

    // Keep only tags belonging to the currently selected single device
    const validSet = new Set(devTags.map((t) => t.tag));
    st.selectedTags = st.selectedTags.filter((t) => validSet.has(t));
    if (st.selectedTags.length === 0 && !st.userClearedSelection) {
      st.selectedTags = [devTags[0].tag];
    }
    for (const t of st.selectedTags) getColorForTag(t);

    const selSet = new Set(st.selectedTags);
    if (popCount) popCount.textContent = `${st.selectedTags.length} / ${devTags.length} selected`;

    if (triggerLbl) {
      if (st.selectedTags.length === 0) {
        triggerLbl.textContent = `Select parameters of this device (0 / ${devTags.length})...`;
      } else if (st.selectedTags.length === 1) {
        const tObj = devTags.find((x) => x.tag === st.selectedTags[0]);
        const valTxt = tObj && tObj.liveValue !== null && tObj.liveValue !== undefined
          ? `${formatNum(tObj.liveValue, 2)}${tObj.unit ? ` ${tObj.unit}` : ''}`
          : (tObj?.liveQuality || 'DISCONNECTED');
        const typeTag = tObj?.discrete ? 'DIGITAL' : (tObj?.unit || tObj?.dataType || '');
        triggerLbl.textContent = `${st.selectedTags[0]}${typeTag ? ` (${typeTag})` : ''} — ${valTxt}`;
      } else {
        const preview = st.selectedTags.slice(0, 2).join(', ');
        const extra = st.selectedTags.length > 2 ? ` +${st.selectedTags.length - 2}` : '';
        triggerLbl.textContent = `${st.selectedTags.length} of ${devTags.length} tags: ${preview}${extra}`;
      }
    }

    if (popList) {
      const q = st.tagSearch.trim().toLowerCase();
      const filtered = devTags.filter((t) => {
        if (!q) return true;
        return (
          t.tag.toLowerCase().includes(q) ||
          String(t.unit || '').toLowerCase().includes(q) ||
          String(t.dataType || '').toLowerCase().includes(q)
        );
      });

      if (filtered.length === 0) {
        popList.innerHTML = '<div class="trd-empty">No matching parameters on this device.</div>';
      } else {
        popList.innerHTML = filtered.map((t) => {
          const checked = selSet.has(t.tag);
          const swatch = checked ? getColorForTag(t.tag) : 'transparent';
          const valTxt = t.liveValue !== null && t.liveValue !== undefined
            ? `${formatNum(t.liveValue, 2)}${t.unit ? ` ${t.unit}` : ''}`
            : t.liveQuality;
          const typeTag = t.discrete ? 'DIG' : (t.unit || t.dataType);
          return `
            <label class="trd-tag-item${checked ? ' checked' : ''}" title="${esc(t.tag)} (${esc(typeTag)})">
              <input type="checkbox" data-single-pick-tag="${esc(t.tag)}" ${checked ? 'checked' : ''} />
              <span class="trd-swatch" style="background:${swatch};border-color:${checked ? swatch : 'var(--border-subtle)'};"></span>
              <span class="trd-tag-name">${esc(t.tag)}</span>
              <span class="chip" style="font-size:9.5px;">${esc(typeTag)}</span>
              <span class="trd-tag-val num">${esc(valTxt)}</span>
            </label>
          `;
        }).join('');
      }
    }

    renderSelectedTagChips();
  }

  function renderViewsSelect() {
    const sel = $('trdSViewsSel');
    const delBtn = $('trdSDelViewBtn');
    if (!sel) return;
    sel.innerHTML = `<option value="">Saved Views (${st.views.length})</option>` + st.views.map((v) =>
      `<option value="${esc(v.id)}"${v.id === st.activeViewId ? ' selected' : ''}>${esc(v.name)} (${v.tags.length > 1 ? `${v.tags.length} tags · ` : ''}${esc(v.rangeKey)})</option>`
    ).join('');
    if (delBtn) delBtn.disabled = !st.activeViewId;
  }

  function renderLiveTagStatusStrip(seriesList) {
    const strip = $('trdSTagStatusStrip');
    if (!strip) return;
    if (!Array.isArray(seriesList) || seriesList.length === 0) {
      strip.style.display = 'none';
      strip.innerHTML = '';
      return;
    }
    // Show whenever 2+ tags are active OR in fullscreen so status of every tag is always visible with the graph
    if (seriesList.length < 2 && !st.isFullscreen) {
      strip.style.display = 'none';
      strip.innerHTML = '';
      return;
    }
    strip.style.display = 'flex';
    strip.innerHTML = seriesList.map((s) => {
      const color = getColorForTag(s.tag);
      const isHidden = st.hiddenTags.has(s.tag);
      const unit = s.unit ? ` ${s.unit}` : '';
      const stats = s.stats || {};
      const liveTxt = s.liveValue !== null && s.liveValue !== undefined ? `${formatNum(s.liveValue, 3)}${unit}` : '—';
      const qCls = qualityClass(s.liveQuality);
      return `
        <div class="trd-live-tag-card${isHidden ? ' hidden-pen' : ''}">
          <span class="trd-swatch" style="background:${color};border-color:${color};"></span>
          <span class="trd-live-tag-name" data-toggle-vis="${esc(s.tag)}" title="${esc(s.tag)} — Click to toggle visibility">${esc(s.tag)}</span>
          <span class="trd-live-tag-val">${esc(liveTxt)}</span>
          <span class="trd-live-tag-range">Min ${formatNum(stats.min, 1)} / Max ${formatNum(stats.max, 1)}</span>
          <span class="chip ${qCls}">${esc(s.liveQuality || 'DISCONNECTED')}</span>
        </div>
      `;
    }).join('');
  }

  function renderKpisAndChart() {
    const seriesList = Array.isArray(st.seriesPayload?.series) ? st.seriesPayload.series : [];
    const visibleSeries = seriesList.filter((s) => !st.hiddenTags.has(s.tag));
    const emptyEl = $('trdSEmpty');
    const titleEl = $('trdSChartTitle');
    const typeChip = $('trdSTypeChip');
    const rangeChip = $('trdSRangeChip');
    const lastUpdEl = $('trdSLastUpdated');
    const formatNoteEl = $('trdSFormatNote');

    const rangeLabel = st.rangeKey === 'realtime' ? 'Real-Time (60s)' : (st.rangeKey === 'custom' ? 'Custom' : st.rangeKey);
    if (rangeChip) rangeChip.textContent = rangeLabel;
    if (lastUpdEl) {
      lastUpdEl.textContent = st.lastUpdatedMs
        ? `Updated ${new Date(st.lastUpdatedMs).toLocaleTimeString([], { hour12: false })}`
        : '';
    }
    if (formatNoteEl) {
      const ctObj = CHART_TYPES.find((c) => c.key === st.chartType) || CHART_TYPES[0];
      formatNoteEl.textContent = `SCADA Standard Format: ${ctObj.label}`;
    }

    updateRealTimeBadge();

    if (seriesList.length === 0) {
      if (titleEl) titleEl.textContent = 'SINGLE DEVICE TREND';
      if (typeChip) typeChip.style.display = 'none';
      renderLiveTagStatusStrip([]);
      if (emptyEl) {
        emptyEl.textContent = st.selectedTags.length > 0
          ? `Waiting for live or historical data for ${st.selectedTags.length} selected parameter(s)...`
          : 'Select a device and one or more parameters above to inspect live & historical telemetry.';
        emptyEl.style.display = 'flex';
      }
      st.chart?.update({ series: [], alarmMarkers: [], chartType: st.chartType });
      return;
    }

    const dev = getCurrentDevice();
    const devName = seriesList[0]?.deviceName || dev?.deviceName || '';

    if (seriesList.length === 1) {
      const s = seriesList[0];
      const unit = s.unit ? ` ${s.unit}` : '';
      if (titleEl) {
        titleEl.textContent = `${devName ? `${devName} · ` : ''}${s.tag}${s.unit ? ` (${s.unit})` : ''}`;
      }
      if (typeChip) {
        typeChip.style.display = 'inline-flex';
        typeChip.textContent = s.discrete ? 'DISCRETE · STEPPED' : `ANALOG · ${(s.dataType || 'number').toUpperCase()}`;
      }

      const stats = s.stats || {};
      const liveVal = s.liveValue !== null && s.liveValue !== undefined ? `${formatNum(s.liveValue, 3)}${unit}` : '—';
      const qCls = qualityClass(s.liveQuality);
      $('trdSKpiLive').textContent = liveVal;
      $('trdSKpiQual').innerHTML = `<span class="chip ${qCls}">${esc(s.liveQuality || 'DISCONNECTED')}</span>${s.alarmBands?.length ? ` · ${s.alarmBands.length} limit(s)` : ''}`;

      $('trdSKpiMinMax').textContent = `${formatNum(stats.min, 2)} / ${formatNum(stats.max, 2)}${unit}`;
      $('trdSKpiAvg').textContent = `Avg: ${formatNum(stats.avg, 3)}${unit} · σ: ${formatNum(stats.stdDev, 3)}`;

      const deltaTxt = stats.delta !== null && stats.delta !== undefined
        ? `${stats.delta > 0 ? '+' : ''}${formatNum(stats.delta, 3)}${unit}`
        : '—';
      $('trdSKpiDelta').textContent = deltaTxt;
      $('trdSKpiHealth').textContent = `Good: ${stats.goodPct ?? 0}% · Gaps: ${stats.gapCount ?? 0}`;

      $('trdSKpiSource').textContent = String(s.source || 'empty').toUpperCase();
      $('trdSKpiSamples').textContent = `Samples: ${s.returnedPoints ?? 0} / ${s.totalRawPoints ?? 0}${s.downsampled ? ' (Min-Max)' : ''}`;
    } else {
      // Multi-Parameter KPI aggregation for the single selected device
      if (titleEl) {
        titleEl.textContent = `${devName ? `${devName} · ` : ''}${seriesList.length} Parameters`;
      }
      if (typeChip) {
        typeChip.style.display = 'inline-flex';
        typeChip.textContent = `SINGLE DEVICE · ${visibleSeries.length}/${seriesList.length} VISIBLE`;
      }

      const goodNow = seriesList.filter((s) => String(s.liveQuality || '').toUpperCase() === 'GOOD').length;
      const devOnline = dev?.state === 'connected' || goodNow > 0;
      const qCls = goodNow === seriesList.length ? 'ok' : (goodNow > 0 ? 'warn' : 'crit');
      $('trdSKpiLive').textContent = `${goodNow} / ${seriesList.length} Live`;
      $('trdSKpiQual').innerHTML = `<span class="chip ${qCls}">${devOnline ? 'ONLINE' : 'DISCONNECTED'}</span> · ${esc(devName || 'Device')}`;

      const mins = visibleSeries.map((s) => s.stats?.min).filter((v) => v !== null && v !== undefined && Number.isFinite(Number(v)));
      const maxs = visibleSeries.map((s) => s.stats?.max).filter((v) => v !== null && v !== undefined && Number.isFinite(Number(v)));
      const avgs = visibleSeries.map((s) => s.stats?.avg).filter((v) => v !== null && v !== undefined && Number.isFinite(Number(v)));
      const aggMin = mins.length ? Math.min(...mins) : null;
      const aggMax = maxs.length ? Math.max(...maxs) : null;
      const aggAvg = avgs.length ? avgs.reduce((a, b) => a + b, 0) / avgs.length : null;
      $('trdSKpiMinMax').textContent = `${formatNum(aggMin, 2)} / ${formatNum(aggMax, 2)}`;
      $('trdSKpiAvg').textContent = `Mean across ${visibleSeries.length} tag(s): ${formatNum(aggAvg, 3)}`;

      const totalGaps = seriesList.reduce((acc, s) => acc + Number(s.stats?.gapCount || 0), 0);
      const meanGoodPct = seriesList.length
        ? (seriesList.reduce((acc, s) => acc + Number(s.stats?.goodPct || 0), 0) / seriesList.length).toFixed(1)
        : '0';
      const activeDeltas = visibleSeries.filter((s) => s.stats?.delta !== null && s.stats?.delta !== undefined);
      const deltaSummary = activeDeltas.length > 0
        ? `${activeDeltas[0].stats.delta > 0 ? '+' : ''}${formatNum(activeDeltas[0].stats.delta, 2)} (${activeDeltas.length} active)`
        : '—';
      $('trdSKpiDelta').textContent = deltaSummary;
      $('trdSKpiHealth').textContent = `Good: ${meanGoodPct}% · Total Gaps: ${totalGaps}`;

      const sources = [...new Set(seriesList.map((s) => String(s.source || 'empty').toUpperCase()))];
      const retPts = seriesList.reduce((acc, s) => acc + Number(s.returnedPoints || 0), 0);
      const rawPts = seriesList.reduce((acc, s) => acc + Number(s.totalRawPoints || 0), 0);
      $('trdSKpiSource').textContent = sources.slice(0, 2).join(' / ') || 'EMPTY';
      $('trdSKpiSamples').textContent = `Total Samples: ${retPts} / ${rawPts}`;
    }

    renderLiveTagStatusStrip(seriesList);

    const hasPts = visibleSeries.some((s) => (
      (Array.isArray(s.points) && s.points.length > 0) ||
      (st.chartType === 'pie' && s.liveValue !== null && s.liveValue !== undefined && Number(s.liveValue) !== 0)
    ));
    if (emptyEl) {
      emptyEl.style.display = hasPts ? 'none' : 'flex';
      if (!hasPts) {
        const tagDesc = seriesList.length === 1 ? `"${seriesList[0].tag}"` : `selected ${seriesList.length} parameter(s)`;
        emptyEl.textContent = `No recorded or live samples yet for ${tagDesc} in the ${rangeLabel} window. Connect device or expand time range.`;
      }
    }

    st.chart?.update({
      mode: 'single',
      chartType: st.chartType,
      series: seriesList,
      alarmMarkers: st.seriesPayload?.alarmMarkers || [],
      range: st.seriesPayload?.range,
      showAlarms: st.showAlarms,
      showAlarmBands: st.showAlarmBands,
      manualYMin: st.yMin,
      manualYMax: st.yMax,
      colorsByTag: st.tagColorMap,
      hiddenTags: st.hiddenTags,
    });
  }

  async function refreshCatalog() {
    const data = await api.getTags();
    if (st.disposed) return;
    st.devices = Array.isArray(data.devices) ? data.devices : [];
    st.tags = Array.isArray(data.tags) ? data.tags : [];
    renderDeviceDropdown();
  }

  async function refreshSeries() {
    if (st.disposed) return;
    if (st.selectedTags.length === 0) {
      st.seriesPayload = null;
      renderKpisAndChart();
      return;
    }
    const seq = ++st.fetchSeq;
    try {
      const params = {
        mode: 'single',
        deviceId: st.selectedDeviceId,
        tags: st.selectedTags.join(','),
        range: st.rangeKey,
        maxPoints: 1200,
        alarms: st.showAlarms ? '1' : '0',
        alarmBands: st.showAlarmBands ? '1' : '0',
      };
      if (st.rangeKey === 'custom') {
        const f = toMsFromLocal(st.customFrom);
        const t = toMsFromLocal(st.customTo);
        if (f) params.from = f;
        if (t) params.to = t;
      }
      const data = await api.getSeries(params);
      if (st.disposed || seq !== st.fetchSeq) return;
      st.seriesPayload = data;
      st.lastUpdatedMs = Date.now();
      renderKpisAndChart();
      onStatus?.('', '');
    } catch (err) {
      if (!st.disposed && seq === st.fetchSeq) onStatus?.(`Single Trend error: ${err.message}`, 'err');
    }
  }

  async function refreshViews() {
    try {
      const data = await api.listViews('single');
      if (st.disposed) return;
      st.views = Array.isArray(data.views) ? data.views : [];
      renderViewsSelect();
    } catch {
      // Non-fatal
    }
  }

  function restartPollTimer() {
    if (st.pollTimer) {
      clearInterval(st.pollTimer);
      st.pollTimer = null;
    }
    if (st.disposed) return;
    st.pollIntervalMs = st.rangeKey === 'realtime' ? 1000 : 2500;
    st.pollTimer = setInterval(async () => {
      if (st.disposed || st.liveFrozen || st.rangeKey === 'custom') return;
      st.pollTicks += 1;
      const catalogEvery = st.rangeKey === 'realtime' ? 5 : 4;
      if (st.devices.length === 0 || st.selectedTags.length === 0 || st.pollTicks % catalogEvery === 0) {
        try { await refreshCatalog(); } catch { /* retry next tick */ }
      }
      await refreshSeries();
    }, st.pollIntervalMs);
  }

  function selectRange(nextRangeKey) {
    st.rangeKey = nextRangeKey || '1h';
    $('trdSRangeGroup')?.querySelectorAll('button[data-range]').forEach((b) => {
      b.classList.toggle('active', b.dataset.range === st.rangeKey);
    });
    $('trdSCustomBar')?.classList.toggle('open', st.rangeKey === 'custom');
    st.chart?.resetZoom();
    if (st.rangeKey === 'realtime') {
      st.liveFrozen = false;
      st.pausedByZoom = false;
      updateFreezeButton();
    } else {
      updateRealTimeBadge();
    }
    restartPollTimer();
    if (st.rangeKey !== 'custom') void refreshSeries();
  }

  function selectChartType(nextType) {
    if (!CHART_TYPES.some((c) => c.key === nextType)) return;
    st.chartType = nextType;
    $('trdSChartTypeGroup')?.querySelectorAll('button[data-chart-type]').forEach((b) => {
      b.classList.toggle('active', b.dataset.chartType === st.chartType);
    });
    renderKpisAndChart();
  }

  // Event wiring: Step 1 Device change
  $('trdSDevSelect')?.addEventListener('change', (e) => {
    st.selectedDeviceId = e.target.value || '';
    st.selectedTags = [];
    st.userClearedSelection = false;
    st.hiddenTags.clear();
    st.tagSearch = '';
    if ($('trdSTagSearch')) $('trdSTagSearch').value = '';
    st.chart?.clearCursors();
    st.chart?.resetZoom();
    renderTagMultiPicker();
    void refreshSeries();
  });

  // Event wiring: Step 2 Multi-Parameter Popover
  $('trdSTagDropBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    setPopoverOpen(!st.popoverOpen);
  });

  $('trdSTagPopover')?.addEventListener('click', (e) => {
    e.stopPropagation();
  });

  $('trdSTagSearch')?.addEventListener('input', (e) => {
    st.tagSearch = e.target.value || '';
    renderTagMultiPicker();
  });

  $('trdSTagList')?.addEventListener('change', (e) => {
    const chk = e.target.closest('input[data-single-pick-tag]');
    if (!chk) return;
    const tag = chk.getAttribute('data-single-pick-tag');
    if (chk.checked) {
      st.userClearedSelection = false;
      if (!st.selectedTags.includes(tag)) {
        st.selectedTags.push(tag);
        getColorForTag(tag);
      }
      st.hiddenTags.delete(tag);
    } else {
      st.selectedTags = st.selectedTags.filter((t) => t !== tag);
      st.hiddenTags.delete(tag);
      if (st.selectedTags.length === 0) st.userClearedSelection = true;
    }
    st.chart?.clearCursors();
    renderTagMultiPicker();
    void refreshSeries();
  });

  $('trdSTagSelectAllBtn')?.addEventListener('click', () => {
    const dev = getCurrentDevice();
    if (!dev) return;
    st.userClearedSelection = false;
    st.selectedTags = (dev.tags || []).map((t) => t.tag);
    st.hiddenTags.clear();
    for (const t of st.selectedTags) getColorForTag(t);
    renderTagMultiPicker();
    void refreshSeries();
  });

  $('trdSTagNumericBtn')?.addEventListener('click', () => {
    const dev = getCurrentDevice();
    if (!dev) return;
    st.userClearedSelection = false;
    const nums = (dev.tags || []).filter((t) => t.numeric).map((t) => t.tag);
    st.selectedTags = nums.length > 0 ? nums : (dev.tags || []).slice(0, 1).map((t) => t.tag);
    st.hiddenTags.clear();
    for (const t of st.selectedTags) getColorForTag(t);
    renderTagMultiPicker();
    void refreshSeries();
  });

  $('trdSTagClearBtn')?.addEventListener('click', () => {
    st.selectedTags = [];
    st.userClearedSelection = true;
    st.hiddenTags.clear();
    st.chart?.clearCursors();
    renderTagMultiPicker();
    void refreshSeries();
  });

  // Pill & Live Status Strip interactions (toggle pen visibility or remove tag)
  const handlePillOrStatusClick = (e) => {
    const rmBtn = e.target.closest('[data-remove-tag]');
    if (rmBtn) {
      const tag = rmBtn.getAttribute('data-remove-tag');
      st.selectedTags = st.selectedTags.filter((t) => t !== tag);
      st.hiddenTags.delete(tag);
      if (st.selectedTags.length === 0) st.userClearedSelection = true;
      renderTagMultiPicker();
      void refreshSeries();
      return;
    }
    const visEl = e.target.closest('[data-toggle-vis]');
    if (visEl) {
      const tag = visEl.getAttribute('data-toggle-vis');
      if (st.hiddenTags.has(tag)) st.hiddenTags.delete(tag);
      else st.hiddenTags.add(tag);
      renderSelectedTagChips();
      renderKpisAndChart();
    }
  };
  $('trdSSelectedChips')?.addEventListener('click', handlePillOrStatusClick);
  $('trdSTagStatusStrip')?.addEventListener('click', handlePillOrStatusClick);

  const applyManualY = () => {
    const rawMin = $('trdSYMin')?.value;
    const rawMax = $('trdSYMax')?.value;
    const minN = rawMin !== '' && rawMin !== undefined ? Number(rawMin) : null;
    const maxN = rawMax !== '' && rawMax !== undefined ? Number(rawMax) : null;
    st.yMin = minN !== null && Number.isFinite(minN) ? minN : null;
    st.yMax = maxN !== null && Number.isFinite(maxN) ? maxN : null;
    renderKpisAndChart();
  };
  $('trdSYMin')?.addEventListener('change', applyManualY);
  $('trdSYMax')?.addEventListener('change', applyManualY);
  $('trdSYAutoBtn')?.addEventListener('click', () => {
    st.yMin = null;
    st.yMax = null;
    if ($('trdSYMin')) $('trdSYMin').value = '';
    if ($('trdSYMax')) $('trdSYMax').value = '';
    renderKpisAndChart();
  });

  $('trdSRangeGroup')?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-range]');
    if (!btn) return;
    selectRange(btn.dataset.range || '1h');
  });

  $('trdSChartTypeGroup')?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-chart-type]');
    if (!btn) return;
    selectChartType(btn.dataset.chartType || 'line');
  });

  $('trdSFsRtBtn')?.addEventListener('click', () => {
    selectRange('realtime');
  });

  const toggleFreeze = () => {
    st.liveFrozen = !st.liveFrozen;
    st.pausedByZoom = false;
    updateFreezeButton();
    if (!st.liveFrozen) {
      st.chart?.resetZoom();
      void refreshSeries();
    }
  };
  $('trdSFreezeBtn')?.addEventListener('click', toggleFreeze);
  $('trdSFsFreezeBtn')?.addEventListener('click', toggleFreeze);

  $('trdSTreeToggleBtn')?.addEventListener('click', () => {
    const ctrl = findHostSidebarControl();
    if (!ctrl) return;
    ctrl.btn.click();
    setTimeout(() => {
      if (!st.disposed) {
        syncTreeToggleButton();
        st.chart?.render();
      }
    }, 60);
  });

  $('trdSFullscreenBtn')?.addEventListener('click', () => {
    void setGraphFullscreen(!st.isFullscreen);
  });

  $('trdSApplyCustomBtn')?.addEventListener('click', () => {
    st.customFrom = $('trdSFromInput')?.value || '';
    st.customTo = $('trdSToInput')?.value || '';
    st.chart?.resetZoom();
    void refreshSeries();
  });

  $('trdSResetZoomBtn')?.addEventListener('click', () => {
    st.chart?.resetZoom();
  });

  $('trdSClearCursorsBtn')?.addEventListener('click', () => {
    st.chart?.clearCursors();
  });

  $('trdSBandsChk')?.addEventListener('change', (e) => {
    st.showAlarmBands = Boolean(e.target.checked);
    void refreshSeries();
  });

  $('trdSAlarmsChk')?.addEventListener('change', (e) => {
    st.showAlarms = Boolean(e.target.checked);
    void refreshSeries();
  });

  $('trdSViewsSel')?.addEventListener('change', (e) => {
    const vid = e.target.value || '';
    st.activeViewId = vid;
    if ($('trdSDelViewBtn')) $('trdSDelViewBtn').disabled = !vid;
    const view = st.views.find((v) => v.id === vid);
    if (!view) return;
    if (view.config?.deviceId) st.selectedDeviceId = view.config.deviceId;
    if (Array.isArray(view.tags) && view.tags.length > 0) {
      st.userClearedSelection = false;
      st.selectedTags = [...view.tags];
      st.hiddenTags.clear();
      for (const t of st.selectedTags) getColorForTag(t);
    }
    st.rangeKey = view.rangeKey || '1h';
    if (view.config?.chartType && CHART_TYPES.some((c) => c.key === view.config.chartType)) {
      st.chartType = view.config.chartType;
    }
    st.yMin = view.config?.yMin ?? null;
    st.yMax = view.config?.yMax ?? null;
    if ($('trdSYMin')) $('trdSYMin').value = st.yMin ?? '';
    if ($('trdSYMax')) $('trdSYMax').value = st.yMax ?? '';
    $('trdSRangeGroup')?.querySelectorAll('button[data-range]').forEach((b) => {
      b.classList.toggle('active', b.dataset.range === st.rangeKey);
    });
    $('trdSChartTypeGroup')?.querySelectorAll('button[data-chart-type]').forEach((b) => {
      b.classList.toggle('active', b.dataset.chartType === st.chartType);
    });
    renderDeviceDropdown();
    restartPollTimer();
    void refreshSeries();
  });

  $('trdSSaveViewBtn')?.addEventListener('click', async () => {
    if (st.selectedTags.length === 0) {
      onStatus?.('Select at least one parameter before saving a view.', 'err');
      return;
    }
    const dev = getCurrentDevice();
    const defaultName = st.selectedTags.length === 1
      ? `${st.selectedTags[0]} (${st.rangeKey})`
      : `${dev?.deviceName || 'Device'} · ${st.selectedTags.length} tags (${st.rangeKey})`;
    const name = typeof window.prompt === 'function' ? window.prompt('Save Single Device Trend View as:', defaultName) : defaultName;
    if (!name || !name.trim()) return;
    try {
      const res = await api.saveView({
        projectId,
        name: name.trim(),
        mode: 'single',
        tags: st.selectedTags,
        rangeKey: st.rangeKey,
        config: {
          layout: 'auto',
          chartType: st.chartType,
          deviceId: st.selectedDeviceId,
          yMin: st.yMin,
          yMax: st.yMax,
          showAlarms: st.showAlarms,
          showAlarmBands: st.showAlarmBands,
        },
      });
      st.activeViewId = res.view?.id || '';
      await refreshViews();
      onStatus?.(`Saved Single Device view "${name.trim()}".`, 'ok');
    } catch (err) {
      onStatus?.(`Save failed: ${err.message}`, 'err');
    }
  });

  $('trdSDelViewBtn')?.addEventListener('click', async () => {
    if (!st.activeViewId) return;
    try {
      await api.deleteView(st.activeViewId);
      st.activeViewId = '';
      await refreshViews();
      onStatus?.('Deleted saved trend view.', 'ok');
    } catch (err) {
      onStatus?.(`Delete failed: ${err.message}`, 'err');
    }
  });

  $('trdSCsvBtn')?.addEventListener('click', () => {
    if (st.selectedTags.length === 0) return;
    const url = api.buildExportCsvUrl({
      mode: 'single',
      deviceId: st.selectedDeviceId,
      tags: st.selectedTags.join(','),
      range: st.rangeKey,
      from: st.rangeKey === 'custom' ? toMsFromLocal(st.customFrom) : '',
      to: st.rangeKey === 'custom' ? toMsFromLocal(st.customTo) : '',
    });
    window.open(url, '_blank', 'noopener');
  });

  $('trdSPngBtn')?.addEventListener('click', () => {
    const dataUrl = st.chart?.exportPngDataUrl();
    if (!dataUrl) return;
    const a = document.createElement('a');
    a.href = dataUrl;
    const slug = st.selectedTags.length === 1 ? st.selectedTags[0] : `${st.selectedDeviceId || 'device'}-${st.selectedTags.length}tags`;
    a.download = `trend-single-${st.chartType}-${slug.replace(/[^a-zA-Z0-9._-]+/g, '_')}.png`;
    a.click();
  });

  // Document-level listeners (outside click for popover, Escape for popover/fullscreen, native fullscreen sync)
  const onDocClick = (e) => {
    if (st.popoverOpen && !e.target.closest?.('#trdSTagWrap')) {
      setPopoverOpen(false);
    }
  };
  const onDocKeyDown = (e) => {
    if (e.key === 'Escape') {
      if (st.popoverOpen) {
        setPopoverOpen(false);
      } else if (st.isFullscreen) {
        void setGraphFullscreen(false);
      }
    }
  };
  const onFullscreenChange = () => {
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    if (!fsEl && st.isFullscreen && st.enteredDocFullscreen) {
      st.isFullscreen = false;
      st.enteredDocFullscreen = false;
      syncFullscreenUi();
    } else if (st.isFullscreen) {
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => st.chart?.render());
      }
    }
  };

  let sidebarObserver = null;
  const hostSidebarCtrl = findHostSidebarControl();
  if (typeof MutationObserver === 'function' && hostSidebarCtrl?.sidebarEl) {
    sidebarObserver = new MutationObserver(() => {
      if (st.disposed) return;
      syncTreeToggleButton();
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => st.chart?.render());
      }
    });
    sidebarObserver.observe(hostSidebarCtrl.sidebarEl, { attributes: true, attributeFilter: ['class'] });
  }

  document.addEventListener('click', onDocClick);
  document.addEventListener('keydown', onDocKeyDown);
  document.addEventListener('fullscreenchange', onFullscreenChange);
  document.addEventListener('webkitfullscreenchange', onFullscreenChange);

  updateFreezeButton();
  syncTreeToggleButton();

  async function init() {
    try {
      await Promise.all([refreshCatalog(), refreshViews()]);
      await refreshSeries();
    } catch (err) {
      if (!st.disposed) onStatus?.(`Trends init error: ${err.message}`, 'err');
    }
    if (!st.disposed) {
      restartPollTimer();
    }
  }
  void init();

  return {
    async refresh() {
      await refreshCatalog();
      await refreshSeries();
    },
    destroy() {
      st.disposed = true;
      if (sidebarObserver) {
        sidebarObserver.disconnect();
        sidebarObserver = null;
      }
      if (st.isFullscreen) {
        st.isFullscreen = false;
        const modRoot = host.closest?.('.trd-mod-root') || null;
        if (modRoot) modRoot.classList.remove('trd-graph-fs');
        const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
        if (st.enteredDocFullscreen && fsEl) {
          st.enteredDocFullscreen = false;
          try { document.exitFullscreen?.(); } catch { /* ignore */ }
        }
      }
      document.removeEventListener('click', onDocClick);
      document.removeEventListener('keydown', onDocKeyDown);
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', onFullscreenChange);
      if (st.pollTimer) {
        clearInterval(st.pollTimer);
        st.pollTimer = null;
      }
      st.chart?.destroy();
      st.chart = null;
    },
  };
}
