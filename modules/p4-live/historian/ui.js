// Pure Presentation & View-State Layer for P4 Live Trends & SQLite Historian.
// Imports ONLY from ../contracts/hostBridge.js and ./api.js.
// ZERO store imports, ZERO raw fetch(), ZERO sibling module coupling.

import {
  bindProjectSelector,
  buildProjectBannerHtml,
  ensureP4LiveShellStyles,
  escHtml,
  formatDateTime,
  formatLiveVal,
  formatShortTime,
  qualityChipClass,
  resolveActiveProject,
  triggerUrlDownload,
} from '../contracts/hostBridge.js';

import {
  buildHistorianExportUrl,
  deleteTrendView,
  fetchHistorianSamples,
  fetchHistorianStats,
  fetchTrendSeries,
  fetchTrendTags,
  fetchTrendViews,
  pruneHistorian,
  saveTrendView,
  updateHistorianConfig,
} from './api.js';

const paneInstances = new WeakMap();

const RANGES = Object.freeze(['5m', '15m', '1h', '6h', '24h', '7d']);
const MAX_SELECTED_TAGS = 8;
const AUTO_REFRESH_MS = 5000;
const SAMPLES_PAGE_LIMIT = 50;

const SERIES_COLORS = Object.freeze([
  '#22C3E6',
  '#10B981',
  '#E5A00D',
  '#8B9CF4',
  '#EF4444',
  '#EC4899',
  '#14B8A6',
  '#F97316',
]);

// SVG Chart Plot Geometry (viewBox="0 0 820 220")
const SVG_W = 820;
const SVG_H = 220;
const PLOT_X0 = 56;
const PLOT_X1 = 764;
const PLOT_W = PLOT_X1 - PLOT_X0;
const PLOT_Y0 = 16;
const PLOT_Y1 = 190;
const PLOT_H = PLOT_Y1 - PLOT_Y0;

// ==================== PURE FORMATTING HELPERS ====================

function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '—';
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatAxisNum(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '—';
  const abs = Math.abs(n);
  if (abs >= 10000) return `${(n / 1000).toFixed(1)}k`;
  if (abs >= 100) return n.toFixed(0);
  if (abs >= 10) return n.toFixed(1);
  if (abs >= 1) return n.toFixed(2);
  return n.toFixed(3);
}

function formatCount(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '0';
  return n.toLocaleString();
}

function formatXAxisTick(tsMs, spanMs) {
  const n = Number(tsMs);
  if (!Number.isFinite(n) || n <= 0) return '';
  const d = new Date(n);
  if (spanMs >= 18 * 3600 * 1000) {
    const md = d.toLocaleDateString([], { month: '2-digit', day: '2-digit' });
    const hm = d.toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit' });
    return `${md} ${hm}`;
  }
  return d.toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function toNumericValue(val) {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'boolean') return val ? 1 : 0;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function alarmColor(priority) {
  const p = String(priority || '').toLowerCase();
  if (p === 'critical' || p === 'p1') return 'var(--alarm-crit)';
  if (p === 'high' || p === 'warn' || p === 'warning' || p === 'p2') return 'var(--status-warn)';
  return 'var(--flow-cyan)';
}

function findNearestPoint(points, targetTsMs) {
  if (!points.length) return null;
  let lo = 0;
  let hi = points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].tsMs < targetTsMs) lo = mid + 1;
    else hi = mid;
  }
  const candA = points[lo];
  const candB = lo > 0 ? points[lo - 1] : null;
  if (!candB) return candA;
  return Math.abs(candB.tsMs - targetTsMs) <= Math.abs(candA.tsMs - targetTsMs) ? candB : candA;
}

function exportChartSvgToPng(svgEl, projectId, rangeKey) {
  if (!svgEl) return;
  try {
    const cs = getComputedStyle(document.documentElement);
    const resolveVars = (str) =>
      str.replace(/var\((--[a-zA-Z0-9-]+)\)/g, (_, name) =>
        (cs.getPropertyValue(name).trim() || '#22C3E6').replace(/"/g, "'"));

    const clone = svgEl.cloneNode(true);
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.setAttribute('width', String(SVG_W));
    clone.setAttribute('height', String(SVG_H));
    const cross = clone.querySelector('[data-h-cross]');
    if (cross) cross.setAttribute('style', 'display:none;');
    const dots = clone.querySelector('[data-h-dots]');
    if (dots) dots.innerHTML = '';

    const bgRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    bgRect.setAttribute('x', '0');
    bgRect.setAttribute('y', '0');
    bgRect.setAttribute('width', String(SVG_W));
    bgRect.setAttribute('height', String(SVG_H));
    bgRect.setAttribute('fill', cs.getPropertyValue('--sld-bg').trim() || '#0B0E12');
    clone.insertBefore(bgRect, clone.firstChild);

    const rawXml = new XMLSerializer().serializeToString(clone);
    const resolvedXml = resolveVars(rawXml);
    const svgBlob = new Blob([resolvedXml], { type: 'image/svg+xml;charset=utf-8' });
    const svgUrl = URL.createObjectURL(svgBlob);

    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = SVG_W * 2;
      canvas.height = SVG_H * 2;
      const ctx2d = canvas.getContext('2d');
      ctx2d.scale(2, 2);
      ctx2d.drawImage(img, 0, 0, SVG_W, SVG_H);
      URL.revokeObjectURL(svgUrl);

      canvas.toBlob((pngBlob) => {
        if (!pngBlob) return;
        const safeProj = String(projectId || 'project').replace(/[^a-zA-Z0-9_-]/g, '_');
        const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const pngUrl = URL.createObjectURL(pngBlob);
        const a = document.createElement('a');
        a.href = pngUrl;
        a.download = `scada-trend-${safeProj}-${rangeKey || '1h'}-${ts}.png`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(pngUrl), 1500);
      }, 'image/png');
    };
    img.onerror = () => {
      URL.revokeObjectURL(svgUrl);
    };
    img.src = svgUrl;
  } catch {
    // Ignore client canvas serialization failure
  }
}

// ==================== LIFECYCLE MANAGEMENT ====================

export function unmountModule(pane) {
  if (!pane) return;
  const inst = paneInstances.get(pane);
  if (!inst) return;
  inst.disposed = true;
  if (inst.refreshTimer) {
    clearInterval(inst.refreshTimer);
    inst.refreshTimer = null;
  }
  if (inst.searchDebounce) {
    clearTimeout(inst.searchDebounce);
    inst.searchDebounce = null;
  }
  try { inst.masterController.abort(); } catch { /* ignore */ }
  try { inst.trendController?.abort(); } catch { /* ignore */ }
  try { inst.samplesController?.abort(); } catch { /* ignore */ }
  try { inst.statsController?.abort(); } catch { /* ignore */ }
  paneInstances.delete(pane);
}

// ==================== MODULE RENDER ENTRY ====================

export async function renderModule(pane, ctx = {}) {
  if (!pane) return;
  ensureP4LiveShellStyles(pane.ownerDocument || document);
  unmountModule(pane);

  const { projectId, projectName, role, actor } = resolveActiveProject(ctx);
  const projects = Array.isArray(ctx.projects) ? ctx.projects : [];
  const isViewer = role === 'viewer';
  const viewerAttr = isViewer ? 'disabled title="Viewer Role — Read Only"' : '';

  const masterController = new AbortController();
  const signal = masterController.signal;

  const inst = {
    disposed: false,
    masterController,
    trendController: null,
    samplesController: null,
    statsController: null,
    refreshTimer: null,
    searchDebounce: null,
    state: {
      projectId,
      projectName: projectName || projectId,
      role,
      actor,
      isViewer,
      autoRefresh: true,
      rangeKey: '1h',
      trendMode: 'multi', // 'single' | 'multi'
      deviceFilter: '',
      tagSearch: '',
      catalogTags: [],
      catalogDevices: [],
      defaultTags: [],
      selectedTags: [],
      views: [],
      activeViewId: '',
      trendData: null,
      trendError: '',
      trendLoading: false,
      chartCache: null,
      samplesFilter: {
        search: '',
        tag: '',
        quality: '',
        page: 1,
        limit: SAMPLES_PAGE_LIMIT,
      },
      samplesData: null,
      samplesError: '',
      samplesLoading: false,
      statsData: null,
      statsError: '',
      configDirty: false,
      lastUpdatedMs: 0,
    },
  };
  paneInstances.set(pane, inst);

  const isAlive = () => !inst.disposed && paneInstances.get(pane) === inst && pane.isConnected;

  // Empty project state
  if (!projectId) {
    const bannerHtml = buildProjectBannerHtml({
      sectionBadge: 'P4 LIVE · TRENDS & HISTORIAN',
      projects,
      activeProjectId: '',
      activeProjectName: '',
    });
    pane.innerHTML = `
      ${bannerHtml}
      <div class="panel">
        <div class="panel-head">
          <span class="pane-title">Live Project Trends &amp; SQLite Historian</span>
          <span class="chip">No Active Project</span>
        </div>
        <div class="panel-body">
          <div class="p4-live-empty">
            Select an active SCADA project from the <strong>Active Project</strong> selector above to inspect live multi-axis trends, SQLite WAL samples, rollups, and historian retention configuration.
          </div>
        </div>
      </div>`;
    bindProjectSelector(pane, projects, (proj) => {
      if (typeof ctx.selectLiveProject === 'function') ctx.selectLiveProject(proj);
    });
    return;
  }

  // ==================== RENDER STATIC SHELL ====================
  const bannerExtraHtml = `
    <button type="button" class="btn sm ok" data-h-autorefresh title="Toggle 5-second live polling">Auto 5s: ON</button>
    <button type="button" class="btn sm" data-h-refresh title="Refresh trends, samples & historian stats">↻ Refresh</button>
  `;
  const bannerHtml = buildProjectBannerHtml({
    sectionBadge: 'P4 LIVE · TRENDS & HISTORIAN',
    projects,
    activeProjectId: projectId,
    activeProjectName: inst.state.projectName,
    extraHtml: bannerExtraHtml,
  });

  pane.innerHTML = `
    ${bannerHtml}

    <div class="view-header">
      <div>
        <div class="view-title">
          <span>Live Project Trends &amp; SQLite Historian · ${escHtml(inst.state.projectName)}</span>
          <span class="chip ok">SQLite WAL · LTTB</span>
          <span class="chip vision">Multi-Axis · Single/Multi Device</span>
        </div>
        <div class="view-sub">
          Project <span class="num">${escHtml(projectId)}</span> · <span data-h-header-meta>Connecting to live SQLite historian…</span>
        </div>
      </div>
      <div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center;">
        <div class="seg-group" data-h-range-seg role="group" aria-label="Trend Time Range">
          ${RANGES.map((rng) => `<button type="button" class="seg-btn ${inst.state.rangeKey === rng ? 'active' : ''}" data-h-range="${rng}">${rng}</button>`).join('')}
        </div>
        <div class="seg-group" data-h-mode-seg role="group" aria-label="Trend Compare Mode">
          <button type="button" class="seg-btn ${inst.state.trendMode === 'single' ? 'active' : ''}" data-h-mode="single">Single Tag</button>
          <button type="button" class="seg-btn ${inst.state.trendMode === 'multi' ? 'active' : ''}" data-h-mode="multi">Multi-Tag Compare</button>
        </div>
      </div>
    </div>

    <!-- FULL-WIDTH MULTI-AXIS INTERACTIVE TREND CHART PANEL -->
    <div class="panel">
      <div class="panel-head">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <span class="pane-title">Live &amp; Historical Multi-Axis Trend</span>
          <span class="chip cyan num" data-h-trend-chip>Loading…</span>
          <span class="chip warn num" data-h-alarm-chip style="display:none;"></span>
        </div>
        <div style="display:flex;gap:4px;flex-wrap:wrap;align-items:center;">
          <select class="tb-select" data-h-views-select aria-label="Saved Trend Views" style="height:23px;font-size:10.5px;min-width:120px;max-width:165px;">
            <option value="">Saved Views (0)</option>
          </select>
          <button type="button" class="btn sm" data-h-save-view ${viewerAttr} title="Save current tag selection & range as a named view">+ Save View</button>
          <button type="button" class="btn sm crit" data-h-del-view ${viewerAttr} style="display:none;" title="Delete selected saved view">✕</button>
          <button type="button" class="btn sm" data-h-export-png title="Download high-DPI PNG of current trend chart">⬇ Chart PNG</button>
          <button type="button" class="btn sm" data-h-export-csv title="Download Historian CSV">⬇ Historian CSV</button>
          <button type="button" class="btn sm" data-h-export-json title="Download Historian JSON">⬇ Historian JSON</button>
        </div>
      </div>

      <!-- ROW 1: COMPACT SCADA TREND CONTROL BAR -->
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:6px 10px;border-bottom:1px solid var(--border-hairline);background:var(--bg-elevated);">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;flex:1 1 320px;">
          <select class="tb-select" data-h-dev-filter aria-label="Filter tags by device" style="height:24px;font-size:11px;min-width:145px;max-width:210px;">
            <option value="">All Devices</option>
          </select>
          <input type="search" class="input" data-h-tag-search placeholder="Filter trend tags…" aria-label="Filter trend tags" style="height:24px;font-size:11px;padding:2px 8px;min-width:150px;max-width:240px;flex:0 1 200px;" />
          <span class="chip cyan num" data-h-sel-count title="Selected trend pens">0 / ${MAX_SELECTED_TAGS} Pens</span>
          <span class="chip" data-h-axis-hint style="font-size:10px;">Single · Native Y</span>
        </div>
        <div style="display:flex;align-items:center;gap:5px;flex-shrink:0;">
          <button type="button" class="btn sm" data-h-clear-tags title="Deselect all trend pens">Clear</button>
          <button type="button" class="btn sm" data-h-reset-tags title="Reset to project default pens">Default</button>
        </div>
      </div>

      <!-- ROW 2: ISA-101 HIGH-CONTRAST PEN TRAY (BOUNDED & SCROLLABLE FOR HIGH TAG COUNTS) -->
      <div style="padding:7px 10px;border-bottom:1px solid var(--border-hairline);background:var(--bg-input);">
        <div data-h-tag-pills style="display:flex;gap:5px;flex-wrap:wrap;align-items:center;max-height:92px;overflow-y:auto;"></div>
      </div>

      <div data-h-trend-msg style="display:none;margin:6px 8px 0;"></div>

      <div class="panel-body" style="padding:6px;position:relative;user-select:none;" data-h-chart-wrap>
        <svg data-h-svg viewBox="0 0 ${SVG_W} ${SVG_H}" style="width:100%;height:220px;background:var(--sld-bg);border:1px solid var(--border-hairline);display:block;cursor:crosshair;">
          <g data-h-grid></g>
          <g data-h-alarms></g>
          <g data-h-paths></g>
          <line data-h-cross x1="0" y1="${PLOT_Y0}" x2="0" y2="${PLOT_Y1}" stroke="var(--flow-cyan)" stroke-width="1" stroke-dasharray="3 3" style="display:none;pointer-events:none;"/>
          <g data-h-dots style="pointer-events:none;"></g>
        </svg>
        <div data-h-tip class="hist-tooltip" style="display:none;"></div>
      </div>

      <div class="table-wrap" style="border-top:1px solid var(--border-hairline);">
        <table class="data-table compact">
          <thead>
            <tr>
              <th>Series / Tag</th>
              <th>Device</th>
              <th>Source</th>
              <th class="num">Points</th>
              <th class="num">Min</th>
              <th class="num">Avg</th>
              <th class="num">Max</th>
              <th class="num">Latest</th>
              <th>Quality</th>
            </tr>
          </thead>
          <tbody data-h-series-tbody>
            <tr><td colspan="9" style="text-align:center;color:var(--text-muted);padding:10px;">Loading trend series…</td></tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- BOTTOM GRID-2 PANELS -->
    <div class="grid-2">
      <!-- LEFT PANEL: HISTORICAL DATA EXPLORER (SQLITE WAL SAMPLES) -->
      <div class="panel">
        <div class="panel-head">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <span class="pane-title">Historical Data Log</span>
            <span class="chip cyan num" data-h-samples-chip>0 samples</span>
          </div>
          <div style="display:flex;gap:4px;align-items:center;flex-wrap:wrap;">
            <button type="button" class="btn sm" data-h-log-csv title="Export filtered historical log as CSV">⬇ Export CSV</button>
            <button type="button" class="btn sm" data-h-log-json title="Export filtered historical log as JSON">⬇ Export JSON</button>
          </div>
        </div>

        <div class="p4-live-toolbar">
          <input type="search" class="input" data-h-log-search placeholder="Search tag, device, value…" aria-label="Search historical samples" style="flex:1 1 130px;min-width:110px;height:24px;font-size:11px;padding:2px 7px;" />
          <select class="tb-select" data-h-log-tag aria-label="Filter log by tag" style="height:24px;font-size:11px;min-width:115px;max-width:165px;">
            <option value="">All Tags</option>
          </select>
          <select class="tb-select" data-h-log-quality aria-label="Filter log by quality" style="height:24px;font-size:11px;width:106px;">
            <option value="">All Quality</option>
            <option value="GOOD">GOOD</option>
            <option value="STALE">STALE</option>
            <option value="BAD">BAD</option>
          </select>
        </div>

        <div data-h-log-err style="display:none;margin:6px 8px;"></div>

        <div class="table-wrap" style="max-height:316px;overflow:auto;">
          <table class="data-table compact">
            <thead>
              <tr>
                <th>Timestamp</th>
                <th>Tag</th>
                <th>Device</th>
                <th class="num">Value</th>
                <th>Quality</th>
                <th>Source</th>
              </tr>
            </thead>
            <tbody data-h-log-tbody>
              <tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:12px;">Loading SQLite samples…</td></tr>
            </tbody>
          </table>
        </div>

        <div class="p4-live-pager">
          <span class="num" data-h-log-pageinfo>Page 1 / 1</span>
          <div style="display:flex;gap:4px;">
            <button type="button" class="btn sm" data-h-log-prev disabled>◀ Prev</button>
            <button type="button" class="btn sm" data-h-log-next disabled>Next ▶</button>
          </div>
        </div>
      </div>

      <!-- RIGHT PANEL: HISTORIAN ENGINE STATS, ROLLUPS & CONFIG -->
      <div class="panel">
        <div class="panel-head">
          <span class="pane-title">SQLite WAL Historian Engine &amp; Config</span>
          <div style="display:flex;gap:4px;align-items:center;">
            <span class="chip ok num" data-h-journal-chip>WAL</span>
            <span class="chip" data-h-enabled-chip>—</span>
          </div>
        </div>
        <div class="panel-body">
          <div data-h-stats-err style="display:none;margin-bottom:8px;"></div>
          <div class="kv-table" data-h-stats-kv>
            <div class="kv-item"><span class="k">Total Samples</span><span class="v num">—</span></div>
            <div class="kv-item"><span class="k">1-Min Rollups</span><span class="v num">—</span></div>
            <div class="kv-item"><span class="k">Distinct Recorded Tags</span><span class="v num">—</span></div>
            <div class="kv-item"><span class="k">Writes / Min · Buffer</span><span class="v num">—</span></div>
            <div class="kv-item"><span class="k">SQLite Disk Size (DB + WAL)</span><span class="v num">—</span></div>
            <div class="kv-item"><span class="k">Recorded Window</span><span class="v num">—</span></div>
          </div>

          <form data-h-cfg-form style="display:flex;flex-direction:column;gap:7px;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
              <span style="font-size:10.5px;font-weight:700;color:var(--text-muted);letter-spacing:0.3px;">HISTORIAN ENGINE CONFIGURATION</span>
              ${isViewer ? '<span class="chip warn">Viewer Read-Only</span>' : '<span class="chip" data-h-est-chip style="font-size:9.5px;">Est. —</span>'}
            </div>

            <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;">
              <label style="display:flex;align-items:center;gap:6px;padding:4px 7px;background:var(--bg-input);border:1px solid var(--border-hairline);font-size:11px;color:var(--text-primary);cursor:${isViewer ? 'not-allowed' : 'pointer'};">
                <input type="checkbox" data-h-cfg-enabled ${viewerAttr} />
                <span>Historian Enabled</span>
              </label>
              <label style="display:flex;flex-direction:column;gap:2px;font-size:10px;color:var(--text-muted);">
                <span>Recording Mode</span>
                <select class="tb-select" data-h-cfg-mode ${viewerAttr} style="height:24px;font-size:11px;width:100%;">
                  <option value="ALL">ALL</option>
                  <option value="ALL_NUMERIC">ALL_NUMERIC</option>
                  <option value="SELECTED">SELECTED</option>
                </select>
              </label>
              <label style="display:flex;flex-direction:column;gap:2px;font-size:10px;color:var(--text-muted);">
                <span>Sample Interval (ms)</span>
                <input type="number" class="input num" data-h-cfg-interval min="250" max="3600000" step="250" value="5000" ${viewerAttr} style="height:24px;font-size:11px;padding:2px 6px;" />
              </label>
              <label style="display:flex;flex-direction:column;gap:2px;font-size:10px;color:var(--text-muted);">
                <span>COV Deadband</span>
                <input type="number" class="input num" data-h-cfg-deadband min="0" step="0.01" value="0" ${viewerAttr} style="height:24px;font-size:11px;padding:2px 6px;" />
              </label>
              <label style="display:flex;flex-direction:column;gap:2px;font-size:10px;color:var(--text-muted);grid-column:1 / -1;">
                <span>Retention Policy (Days)</span>
                <input type="number" class="input num" data-h-cfg-retention min="1" max="3650" step="1" value="30" ${viewerAttr} style="height:24px;font-size:11px;padding:2px 6px;" />
              </label>
            </div>

            <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-top:2px;">
              <button type="submit" class="btn sm primary" data-h-cfg-save ${viewerAttr}>Save Config</button>
              <button type="button" class="btn sm warn" data-h-cfg-prune ${viewerAttr}>Prune Old Data</button>
            </div>

            <div data-h-cfg-msg style="display:none;"></div>
          </form>
        </div>
      </div>
    </div>
  `;

  // ==================== DOM REFERENCES ====================
  const el = {
    headerMeta: pane.querySelector('[data-h-header-meta]'),
    autoBtn: pane.querySelector('[data-h-autorefresh]'),
    refreshBtn: pane.querySelector('[data-h-refresh]'),
    rangeSeg: pane.querySelector('[data-h-range-seg]'),
    modeSeg: pane.querySelector('[data-h-mode-seg]'),
    trendChip: pane.querySelector('[data-h-trend-chip]'),
    alarmChip: pane.querySelector('[data-h-alarm-chip]'),
    viewsSelect: pane.querySelector('[data-h-views-select]'),
    saveViewBtn: pane.querySelector('[data-h-save-view]'),
    delViewBtn: pane.querySelector('[data-h-del-view]'),
    exportPngBtn: pane.querySelector('[data-h-export-png]'),
    exportCsvBtn: pane.querySelector('[data-h-export-csv]'),
    exportJsonBtn: pane.querySelector('[data-h-export-json]'),
    devFilter: pane.querySelector('[data-h-dev-filter]'),
    tagSearch: pane.querySelector('[data-h-tag-search]'),
    selCount: pane.querySelector('[data-h-sel-count]'),
    axisHint: pane.querySelector('[data-h-axis-hint]'),
    tagPills: pane.querySelector('[data-h-tag-pills]'),
    clearTagsBtn: pane.querySelector('[data-h-clear-tags]'),
    resetTagsBtn: pane.querySelector('[data-h-reset-tags]'),
    trendMsg: pane.querySelector('[data-h-trend-msg]'),
    chartWrap: pane.querySelector('[data-h-chart-wrap]'),
    svg: pane.querySelector('[data-h-svg]'),
    svgGrid: pane.querySelector('[data-h-grid]'),
    svgAlarms: pane.querySelector('[data-h-alarms]'),
    svgPaths: pane.querySelector('[data-h-paths]'),
    svgCross: pane.querySelector('[data-h-cross]'),
    svgDots: pane.querySelector('[data-h-dots]'),
    tip: pane.querySelector('[data-h-tip]'),
    seriesTbody: pane.querySelector('[data-h-series-tbody]'),
    samplesChip: pane.querySelector('[data-h-samples-chip]'),
    logCsvBtn: pane.querySelector('[data-h-log-csv]'),
    logJsonBtn: pane.querySelector('[data-h-log-json]'),
    logSearch: pane.querySelector('[data-h-log-search]'),
    logTag: pane.querySelector('[data-h-log-tag]'),
    logQuality: pane.querySelector('[data-h-log-quality]'),
    logErr: pane.querySelector('[data-h-log-err]'),
    logTbody: pane.querySelector('[data-h-log-tbody]'),
    logPageInfo: pane.querySelector('[data-h-log-pageinfo]'),
    logPrev: pane.querySelector('[data-h-log-prev]'),
    logNext: pane.querySelector('[data-h-log-next]'),
    journalChip: pane.querySelector('[data-h-journal-chip]'),
    enabledChip: pane.querySelector('[data-h-enabled-chip]'),
    statsErr: pane.querySelector('[data-h-stats-err]'),
    statsKv: pane.querySelector('[data-h-stats-kv]'),
    estChip: pane.querySelector('[data-h-est-chip]'),
    cfgForm: pane.querySelector('[data-h-cfg-form]'),
    cfgEnabled: pane.querySelector('[data-h-cfg-enabled]'),
    cfgMode: pane.querySelector('[data-h-cfg-mode]'),
    cfgInterval: pane.querySelector('[data-h-cfg-interval]'),
    cfgDeadband: pane.querySelector('[data-h-cfg-deadband]'),
    cfgRetention: pane.querySelector('[data-h-cfg-retention]'),
    cfgSaveBtn: pane.querySelector('[data-h-cfg-save]'),
    cfgPruneBtn: pane.querySelector('[data-h-cfg-prune]'),
    cfgMsg: pane.querySelector('[data-h-cfg-msg]'),
  };

  // ==================== INLINE FEEDBACK HELPERS ====================

  function showBoxMessage(target, text, type = 'ok') {
    if (!target) return;
    if (!text) {
      target.style.display = 'none';
      target.innerHTML = '';
      return;
    }
    target.style.display = 'block';
    target.className = type === 'err' ? 'p4-live-err' : 'p4-live-ok';
    target.textContent = text;
  }

  function updateHeaderMeta() {
    if (!el.headerMeta) return;
    const st = inst.state;
    const devCount = st.catalogDevices.length || Number(st.statsData?.registeredDeviceCount || 0);
    const tagCount = st.catalogTags.length || Number(st.statsData?.registeredTagCount || 0);
    const updated = st.lastUpdatedMs ? `Updated ${formatShortTime(st.lastUpdatedMs)}` : 'Syncing…';
    el.headerMeta.textContent = `${devCount} devices · ${tagCount} tags · ${updated}`;
  }

  // ==================== TAG SELECTOR & SAVED VIEWS RENDER ====================

  function renderDeviceAndTagFilters() {
    const st = inst.state;

    // Device filter select
    if (el.devFilter) {
      const prev = st.deviceFilter;
      const opts = [
        `<option value="">All Devices (${st.catalogDevices.length})</option>`,
        ...st.catalogDevices.map((d) => {
          const id = d.deviceId || '';
          const label = `${d.deviceName || id} · ${d.protocol || 'IO'} (${Array.isArray(d.tags) ? d.tags.length : 0})`;
          return `<option value="${escHtml(id)}" ${id === prev ? 'selected' : ''}>${escHtml(label)}</option>`;
        }),
      ];
      el.devFilter.innerHTML = opts.join('');
    }

    // Samples explorer tag filter select (preserve user selection)
    if (el.logTag) {
      const curTag = st.samplesFilter.tag;
      const opts = [
        `<option value="">All Tags (${st.catalogTags.length})</option>`,
        ...st.catalogTags.map((t) => {
          const name = t.tag || '';
          const suffix = t.unit ? ` (${t.unit})` : '';
          return `<option value="${escHtml(name)}" ${name === curTag ? 'selected' : ''}>${escHtml(name + suffix)}</option>`;
        }),
      ];
      el.logTag.innerHTML = opts.join('');
    }
  }

  function renderTagPills() {
    const st = inst.state;
    if (!el.tagPills) return;

    const searchQ = String(st.tagSearch || '').trim().toLowerCase();
    const filtered = st.catalogTags.filter((t) => {
      if (st.deviceFilter && t.deviceId !== st.deviceFilter) return false;
      if (searchQ) {
        const hay = `${t.tag || ''} ${t.deviceName || ''} ${t.unit || ''}`.toLowerCase();
        if (!hay.includes(searchQ)) return false;
      }
      return true;
    });

    // Sort active pens first so operators immediately see selected series even with 500+ tags
    const ordered = [...filtered].sort((a, b) => {
      const ia = st.selectedTags.indexOf(a.tag || '');
      const ib = st.selectedTags.indexOf(b.tag || '');
      if (ia >= 0 && ib >= 0) return ia - ib;
      if (ia >= 0) return -1;
      if (ib >= 0) return 1;
      return String(a.tag || '').localeCompare(String(b.tag || ''));
    });

    if (el.selCount) {
      const limit = st.trendMode === 'single' ? 1 : MAX_SELECTED_TAGS;
      el.selCount.textContent = `${st.selectedTags.length} / ${limit} Pens`;
    }

    if (el.axisHint) {
      const cnt = st.selectedTags.length;
      if (st.trendMode === 'single' || cnt <= 1) {
        el.axisHint.textContent = 'Single · Native Y';
      } else if (cnt === 2) {
        el.axisHint.textContent = 'Dual-Y · L/R Native';
      } else {
        el.axisHint.textContent = `Multi-Axis · L=Native, R=0–100%`;
      }
    }

    if (!ordered.length) {
      el.tagPills.innerHTML = `<span style="font-size:11px;color:var(--text-muted);padding:2px 0;">No registered tags match the current device/search filter.</span>`;
      return;
    }

    const visibleLimit = 60;
    const shown = ordered.slice(0, visibleLimit);
    const hiddenCount = ordered.length - shown.length;

    const pillsHtml = shown.map((t) => {
      const tagName = t.tag || '';
      const selIdx = st.selectedTags.indexOf(tagName);
      const isSelected = selIdx >= 0;
      const col = isSelected ? SERIES_COLORS[selIdx % SERIES_COLORS.length] : '';
      const unitStr = t.unit ? String(t.unit) : '';
      const valStr = t.liveValue !== undefined && t.liveValue !== null ? ` · ${formatLiveVal(t.liveValue)}` : '';
      const devTip = t.deviceName || t.deviceId || 'Device';

      const styleStr = isSelected
        ? `display:inline-flex;align-items:center;gap:6px;height:25px;padding:0 8px 0 7px;background:var(--bg-elevated);color:var(--text-primary);border:1px solid ${col};border-left:3px solid ${col};border-radius:var(--radius-xs);font-size:10.5px;font-weight:600;cursor:pointer;max-width:280px;`
        : `display:inline-flex;align-items:center;gap:6px;height:25px;padding:0 8px;background:var(--bg-panel);color:var(--text-secondary);border:1px solid var(--border-subtle);border-radius:var(--radius-xs);font-size:10.5px;font-weight:500;cursor:pointer;max-width:280px;`;

      const swatchHtml = isSelected
        ? `<span style="width:7px;height:7px;border-radius:1px;background:${col};flex-shrink:0;"></span>`
        : `<span style="width:7px;height:7px;border-radius:1px;border:1px solid var(--border-strong);flex-shrink:0;"></span>`;

      const unitHtml = unitStr
        ? `<span style="font-size:9.5px;color:var(--text-muted);font-weight:500;flex-shrink:0;">${escHtml(unitStr)}</span>`
        : '';

      const closeHtml = isSelected && st.trendMode !== 'single'
        ? `<span style="font-size:10px;color:var(--text-muted);margin-left:1px;flex-shrink:0;">×</span>`
        : '';

      return `<button type="button" class="num" data-h-tag-pill="${escHtml(tagName)}" aria-pressed="${isSelected ? 'true' : 'false'}" title="${escHtml(`${tagName} · ${devTip}${unitStr ? ` (${unitStr})` : ''}${valStr}`)}" style="${styleStr}">${swatchHtml}<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(tagName)}</span>${unitHtml}${closeHtml}</button>`;
    }).join('');

    const moreBadge = hiddenCount > 0
      ? `<span class="chip" style="font-size:10px;" title="Use the Filter trend tags search box or Device dropdown to narrow tags">+${hiddenCount} more — refine search</span>`
      : '';

    el.tagPills.innerHTML = pillsHtml + moreBadge;
  }

  function renderViewsDropdown() {
    const st = inst.state;
    if (!el.viewsSelect) return;
    const views = st.views;
    const opts = [
      `<option value="">Saved Views (${views.length})</option>`,
      ...views.map((v) => {
        const tagCount = Array.isArray(v.tags) ? v.tags.length : 0;
        return `<option value="${escHtml(v.id)}" ${v.id === st.activeViewId ? 'selected' : ''}>${escHtml(v.name || v.id)} (${tagCount}t · ${escHtml(v.rangeKey || '1h')})</option>`;
      }),
    ];
    el.viewsSelect.innerHTML = opts.join('');
    if (el.delViewBtn) {
      el.delViewBtn.style.display = st.activeViewId ? 'inline-flex' : 'none';
    }
  }

  // ==================== MULTI-AXIS SVG CHART RENDERER ====================

  function renderTrendChart() {
    const st = inst.state;
    const data = st.trendData;

    if (st.trendError) {
      showBoxMessage(el.trendMsg, `Trends API Error: ${st.trendError}`, 'err');
    } else if (el.trendMsg && el.trendMsg.className === 'p4-live-err') {
      showBoxMessage(el.trendMsg, '');
    }

    if (!data || !Array.isArray(data.series) || !data.series.length) {
      if (el.trendChip) {
        el.trendChip.textContent = st.trendLoading ? 'Loading…' : `${st.rangeKey} · 0 series`;
      }
      if (el.alarmChip) el.alarmChip.style.display = 'none';
      if (el.svgGrid) {
        el.svgGrid.innerHTML = `
          <text x="${SVG_W / 2}" y="${SVG_H / 2}" text-anchor="middle" fill="var(--text-muted)" font-size="12" font-family="var(--font-sans)">
            ${escHtml(st.trendLoading ? 'Loading live & historical trend series…' : 'Select one or more tags above to plot live & historical trends.')}
          </text>`;
      }
      if (el.svgAlarms) el.svgAlarms.innerHTML = '';
      if (el.svgPaths) el.svgPaths.innerHTML = '';
      if (el.seriesTbody) {
        el.seriesTbody.innerHTML = `<tr><td colspan="9" style="text-align:center;color:var(--text-muted);padding:10px;">No series selected.</td></tr>`;
      }
      st.chartCache = null;
      return;
    }

    const rawSeries = data.series;
    const alarmMarkers = Array.isArray(data.alarmMarkers) ? data.alarmMarkers : [];

    // Prepare numeric points & color assignment per series
    const plotted = rawSeries.map((s, idx) => {
      const selIdx = st.selectedTags.indexOf(s.tag);
      const color = SERIES_COLORS[(selIdx >= 0 ? selIdx : idx) % SERIES_COLORS.length];
      const pts = [];
      for (const p of (Array.isArray(s.points) ? s.points : [])) {
        const tsMs = Number(p.tsMs);
        const val = toNumericValue(p.value);
        if (Number.isFinite(tsMs) && val !== null) {
          pts.push({ tsMs, val, quality: p.quality || 'GOOD', source: p.source || s.source || '' });
        }
      }
      pts.sort((a, b) => a.tsMs - b.tsMs);

      let minV = Infinity;
      let maxV = -Infinity;
      for (const p of pts) {
        if (p.val < minV) minV = p.val;
        if (p.val > maxV) maxV = p.val;
      }
      if (!Number.isFinite(minV) || !Number.isFinite(maxV)) {
        const lv = toNumericValue(s.liveValue);
        minV = lv !== null ? lv - 1 : 0;
        maxV = lv !== null ? lv + 1 : 100;
      } else if (minV === maxV) {
        const pad = Math.abs(minV) * 0.1 || 1;
        minV -= pad;
        maxV += pad;
      } else {
        const pad = (maxV - minV) * 0.06;
        minV -= pad;
        maxV += pad;
      }

      return {
        raw: s,
        tag: s.tag || '',
        deviceName: s.deviceName || s.deviceId || '—',
        unit: s.unit || '',
        color,
        points: pts,
        minV,
        maxV,
      };
    });

    // Determine time domain [fromMs, toMs]
    let fromMs = Number(data.range?.fromMs);
    let toMs = Number(data.range?.toMs);
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs) {
      let minT = Infinity;
      let maxT = -Infinity;
      for (const s of plotted) {
        for (const p of s.points) {
          if (p.tsMs < minT) minT = p.tsMs;
          if (p.tsMs > maxT) maxT = p.tsMs;
        }
      }
      if (Number.isFinite(minT) && Number.isFinite(maxT) && maxT > minT) {
        fromMs = minT;
        toMs = maxT;
      } else {
        toMs = Date.now();
        fromMs = toMs - 3600 * 1000;
      }
    }
    const spanMs = Math.max(1000, toMs - fromMs);

    // Axis mode:
    // 1 series: single Left Y native
    // 2 series: Dual Y (Left = series[0], Right = series[1])
    // 3+ series: Left = series[0] native, Right = 0–100% normalized (each series auto-scaled to its own min/max)
    const axisMode = plotted.length === 1 ? 'single' : plotted.length === 2 ? 'dual' : 'multi-norm';

    const mapX = (tsMs) => PLOT_X0 + ((tsMs - fromMs) / spanMs) * PLOT_W;
    const mapY = (val, s) => {
      const denom = Math.max(1e-9, s.maxV - s.minV);
      const frac = (val - s.minV) / denom;
      return PLOT_Y1 - Math.max(0, Math.min(1, frac)) * PLOT_H;
    };

    // Update header chips
    const totalReturnedPts = plotted.reduce((acc, s) => acc + s.points.length, 0);
    if (el.trendChip) {
      el.trendChip.textContent = `${st.rangeKey} · ${plotted.length} series · ${formatCount(totalReturnedPts)} pts`;
    }
    if (el.alarmChip) {
      if (alarmMarkers.length > 0) {
        el.alarmChip.style.display = 'inline-flex';
        el.alarmChip.textContent = `${alarmMarkers.length} Alarm Marker${alarmMarkers.length === 1 ? '' : 's'}`;
      } else {
        el.alarmChip.style.display = 'none';
      }
    }

    // 1. Gridlines, Left Y, Right Y, X Time Ticks
    const gridParts = [];
    const yTicks = 4;
    const leftSeries = plotted[0];
    const rightSeries = axisMode === 'dual' ? plotted[1] : null;

    for (let i = 0; i <= yTicks; i++) {
      const frac = i / yTicks;
      const y = PLOT_Y1 - frac * PLOT_H;
      gridParts.push(
        `<line x1="${PLOT_X0}" y1="${y.toFixed(1)}" x2="${PLOT_X1}" y2="${y.toFixed(1)}" stroke="var(--sld-grid)" stroke-width="1"/>`,
      );
      if (leftSeries) {
        const lv = leftSeries.minV + frac * (leftSeries.maxV - leftSeries.minV);
        gridParts.push(
          `<text x="${PLOT_X0 - 5}" y="${(y + 3).toFixed(1)}" text-anchor="end" fill="${plotted.length > 1 ? leftSeries.color : 'var(--text-muted)'}" font-size="9.5" font-family="var(--font-mono)">${escHtml(formatAxisNum(lv))}</text>`,
        );
      }
      if (axisMode === 'dual' && rightSeries) {
        const rv = rightSeries.minV + frac * (rightSeries.maxV - rightSeries.minV);
        gridParts.push(
          `<text x="${PLOT_X1 + 5}" y="${(y + 3).toFixed(1)}" text-anchor="start" fill="${rightSeries.color}" font-size="9.5" font-family="var(--font-mono)">${escHtml(formatAxisNum(rv))}</text>`,
        );
      } else if (axisMode === 'multi-norm') {
        gridParts.push(
          `<text x="${PLOT_X1 + 5}" y="${(y + 3).toFixed(1)}" text-anchor="start" fill="var(--text-muted)" font-size="9.5" font-family="var(--font-mono)">${Math.round(frac * 100)}%</text>`,
        );
      }
    }

    // Axis top unit labels
    if (leftSeries) {
      const lLbl = leftSeries.unit ? `${leftSeries.tag} (${leftSeries.unit})` : leftSeries.tag;
      gridParts.push(
        `<text x="${PLOT_X0 + 2}" y="11" text-anchor="start" fill="${leftSeries.color}" font-size="9" font-weight="700" font-family="var(--font-mono)">L: ${escHtml(lLbl.slice(0, 26))}</text>`,
      );
    }
    if (axisMode === 'dual' && rightSeries) {
      const rLbl = rightSeries.unit ? `${rightSeries.tag} (${rightSeries.unit})` : rightSeries.tag;
      gridParts.push(
        `<text x="${PLOT_X1 - 2}" y="11" text-anchor="end" fill="${rightSeries.color}" font-size="9" font-weight="700" font-family="var(--font-mono)">R: ${escHtml(rLbl.slice(0, 26))}</text>`,
      );
    } else if (axisMode === 'multi-norm') {
      gridParts.push(
        `<text x="${PLOT_X1 - 2}" y="11" text-anchor="end" fill="var(--text-muted)" font-size="9" font-weight="700" font-family="var(--font-mono)">R: Auto-Norm 0–100%</text>`,
      );
    }

    // X-axis vertical gridlines & time labels
    const xTicks = 5;
    for (let i = 0; i <= xTicks; i++) {
      const frac = i / xTicks;
      const x = PLOT_X0 + frac * PLOT_W;
      const ts = fromMs + frac * spanMs;
      gridParts.push(
        `<line x1="${x.toFixed(1)}" y1="${PLOT_Y0}" x2="${x.toFixed(1)}" y2="${PLOT_Y1}" stroke="var(--sld-grid)" stroke-width="1" stroke-dasharray="2 3"/>`,
      );
      const anchor = i === 0 ? 'start' : i === xTicks ? 'end' : 'middle';
      gridParts.push(
        `<text x="${x.toFixed(1)}" y="${SVG_H - 9}" text-anchor="${anchor}" fill="var(--text-muted)" font-size="9.5" font-family="var(--font-mono)">${escHtml(formatXAxisTick(ts, spanMs))}</text>`,
      );
    }

    // Plot frame border
    gridParts.push(
      `<rect x="${PLOT_X0}" y="${PLOT_Y0}" width="${PLOT_W}" height="${PLOT_H}" fill="none" stroke="var(--border-subtle)" stroke-width="1"/>`,
    );

    if (el.svgGrid) el.svgGrid.innerHTML = gridParts.join('');

    // 2. Alarm Markers (vertical dashed lines)
    const visibleAlarms = [];
    const alarmParts = [];
    for (const am of alarmMarkers) {
      const tsMs = Number(am.tsMs);
      if (!Number.isFinite(tsMs) || tsMs < fromMs || tsMs > toMs) continue;
      const x = mapX(tsMs);
      const col = alarmColor(am.priority);
      visibleAlarms.push({ ...am, tsMs, x, color: col });
      alarmParts.push(
        `<line x1="${x.toFixed(1)}" y1="${PLOT_Y0}" x2="${x.toFixed(1)}" y2="${PLOT_Y1}" stroke="${col}" stroke-width="1.2" stroke-dasharray="3 2" opacity="0.82"/>`,
      );
      alarmParts.push(
        `<polygon points="${(x - 3.5).toFixed(1)},${PLOT_Y0} ${(x + 3.5).toFixed(1)},${PLOT_Y0} ${x.toFixed(1)},${PLOT_Y0 + 6}" fill="${col}"/>`,
      );
    }
    if (el.svgAlarms) el.svgAlarms.innerHTML = alarmParts.join('');

    // 3. Series Curves
    const pathParts = [];
    let anyPointPlotted = false;

    for (const s of plotted) {
      if (!s.points.length) continue;
      anyPointPlotted = true;

      if (s.points.length === 1) {
        const px = mapX(s.points[0].tsMs);
        const py = mapY(s.points[0].val, s);
        pathParts.push(
          `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="3.5" fill="${s.color}" stroke="var(--sld-bg)" stroke-width="1.2"/>`,
        );
        continue;
      }

      const segs = [];
      for (let i = 0; i < s.points.length; i++) {
        const pt = s.points[i];
        const px = mapX(pt.tsMs);
        const py = mapY(pt.val, s);
        segs.push(`${i === 0 ? 'M' : 'L'}${px.toFixed(1)},${py.toFixed(1)}`);
      }
      pathParts.push(
        `<path d="${segs.join(' ')}" fill="none" stroke="${s.color}" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/>`,
      );

      // Highlight latest sample point
      const lastPt = s.points[s.points.length - 1];
      pathParts.push(
        `<circle cx="${mapX(lastPt.tsMs).toFixed(1)}" cy="${mapY(lastPt.val, s).toFixed(1)}" r="2.6" fill="${s.color}" stroke="var(--sld-bg)" stroke-width="1"/>`,
      );
    }

    if (!anyPointPlotted) {
      pathParts.push(
        `<text x="${SVG_W / 2}" y="${(PLOT_Y0 + PLOT_Y1) / 2}" text-anchor="middle" fill="var(--text-muted)" font-size="11.5" font-family="var(--font-sans)">No numeric samples recorded in the ${escHtml(st.rangeKey)} window for the selected tag(s).</text>`,
      );
    }

    if (el.svgPaths) el.svgPaths.innerHTML = pathParts.join('');

    // Store geometry cache for interactive hover crosshair
    st.chartCache = {
      fromMs,
      toMs,
      spanMs,
      plotted,
      visibleAlarms,
      mapX,
      mapY,
    };

    // 4. Compact Series Stats Table below SVG
    if (el.seriesTbody) {
      el.seriesTbody.innerHTML = plotted.map((s) => {
        const r = s.raw;
        const stats = r.stats || {};
        const unit = s.unit;
        const qual = stats.latestQuality || r.liveQuality || 'GOOD';
        const qCls = qualityChipClass(qual);
        const ptsTxt = r.downsampled
          ? `${formatCount(r.returnedPoints)} / ${formatCount(r.rawCountInDb)} (LTTB)`
          : formatCount(r.returnedPoints ?? s.points.length);
        const latestVal = stats.latest !== undefined && stats.latest !== null ? stats.latest : r.liveValue;
        return `
          <tr>
            <td class="num">
              <span style="display:inline-block;width:8px;height:8px;border-radius:1px;background:${s.color};margin-right:6px;vertical-align:middle;"></span>
              <strong>${escHtml(s.tag)}</strong>${unit ? ` <span style="color:var(--text-muted);">(${escHtml(unit)})</span>` : ''}
            </td>
            <td>${escHtml(s.deviceName)}</td>
            <td class="num"><span class="chip" style="font-size:9.5px;">${escHtml(r.source || 'historian')}</span></td>
            <td class="num">${escHtml(ptsTxt)}</td>
            <td class="num">${escHtml(formatLiveVal(stats.min, unit))}</td>
            <td class="num">${escHtml(formatLiveVal(stats.avg, unit))}</td>
            <td class="num">${escHtml(formatLiveVal(stats.max, unit))}</td>
            <td class="num" style="color:${s.color};font-weight:700;">${escHtml(formatLiveVal(latestVal, unit))}</td>
            <td><span class="chip ${qCls}">${escHtml(qual)}</span></td>
          </tr>`;
      }).join('');
    }
  }

  // ==================== INTERACTIVE CROSSHAIR & TOOLTIP ====================

  function hideCrosshair() {
    if (el.svgCross) el.svgCross.style.display = 'none';
    if (el.svgDots) el.svgDots.innerHTML = '';
    if (el.tip) el.tip.style.display = 'none';
  }

  function updateCrosshair(clientX) {
    const cache = inst.state.chartCache;
    if (!el.svg || !el.tip || !cache || !cache.plotted.length) {
      hideCrosshair();
      return;
    }

    const ctm = typeof el.svg.getScreenCTM === 'function' ? el.svg.getScreenCTM() : null;
    const rect = el.svg.getBoundingClientRect();
    let rawSvgX;
    if (ctm && ctm.a) {
      rawSvgX = (clientX - ctm.e) / ctm.a;
    } else {
      rawSvgX = ((clientX - rect.left) / Math.max(1, rect.width)) * SVG_W;
    }
    const clampedX = Math.max(PLOT_X0, Math.min(PLOT_X1, rawSvgX));
    const frac = (clampedX - PLOT_X0) / PLOT_W;
    const targetTsMs = cache.fromMs + frac * cache.spanMs;

    el.svgCross.style.display = 'block';
    el.svgCross.setAttribute('x1', clampedX.toFixed(1));
    el.svgCross.setAttribute('x2', clampedX.toFixed(1));

    const dotParts = [];
    const rowsHtml = [];

    for (const s of cache.plotted) {
      const pt = findNearestPoint(s.points, targetTsMs);
      if (!pt) continue;
      const px = cache.mapX(pt.tsMs);
      const py = cache.mapY(pt.val, s);
      dotParts.push(
        `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="3.8" fill="${s.color}" stroke="var(--sld-bg)" stroke-width="1.5"/>`,
      );
      rowsHtml.push(`
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;line-height:1.45;">
          <span style="color:${s.color};font-weight:700;white-space:nowrap;">━ ${escHtml(s.tag)}</span>
          <span class="num" style="color:var(--text-primary);font-weight:700;white-space:nowrap;">${escHtml(formatLiveVal(pt.val, s.unit))}</span>
        </div>`);
    }

    // Nearby alarm markers within 2.5% of plot span
    const nearAlarms = cache.visibleAlarms.filter((a) => Math.abs(a.tsMs - targetTsMs) <= cache.spanMs * 0.025).slice(0, 2);
    const alarmHtml = nearAlarms.map((a) => `
      <div style="margin-top:4px;padding-top:3px;border-top:1px solid var(--border-hairline);color:${a.color};font-size:10px;">
        <strong>⚠ ${escHtml(a.priority || 'ALARM')}</strong> · ${escHtml(a.tagName || '')}: ${escHtml(a.message || a.eventType || '')}
      </div>`).join('');

    if (el.svgDots) el.svgDots.innerHTML = dotParts.join('');

    el.tip.innerHTML = `
      <div class="num" style="font-size:10px;color:var(--text-muted);margin-bottom:3px;border-bottom:1px solid var(--border-hairline);padding-bottom:2px;">
        ${escHtml(formatDateTime(targetTsMs))}
      </div>
      ${rowsHtml.length ? rowsHtml.join('') : '<div style="color:var(--text-muted);">No points</div>'}
      ${alarmHtml}
    `;
    el.tip.style.display = 'block';

    // Smart tooltip positioning inside chartWrap
    const wrapRect = el.chartWrap.getBoundingClientRect();
    const relX = clientX - wrapRect.left;
    const tipW = el.tip.offsetWidth || 180;
    const leftPos = relX + 14 + tipW > wrapRect.width
      ? Math.max(8, relX - tipW - 14)
      : Math.max(8, relX + 14);
    el.tip.style.left = `${leftPos.toFixed(0)}px`;
    el.tip.style.top = '12px';
  }

  // ==================== HISTORICAL SAMPLES TABLE RENDERER ====================

  function renderSamplesTable() {
    const st = inst.state;
    const data = st.samplesData;

    if (st.samplesError) {
      showBoxMessage(el.logErr, `Historical Log Error: ${st.samplesError}`, 'err');
    } else {
      showBoxMessage(el.logErr, '');
    }

    const total = Number(data?.total || 0);
    const page = Number(data?.page || st.samplesFilter.page || 1);
    const limit = Number(data?.limit || st.samplesFilter.limit || SAMPLES_PAGE_LIMIT);
    const totalPages = Math.max(1, Number(data?.totalPages || Math.ceil(total / Math.max(1, limit)) || 1));
    const items = Array.isArray(data?.items) ? data.items : [];

    if (el.samplesChip) {
      el.samplesChip.textContent = `${formatCount(total)} samples`;
    }

    if (el.logTbody) {
      if (!items.length) {
        el.logTbody.innerHTML = `
          <tr>
            <td colspan="6" style="text-align:center;color:var(--text-muted);padding:14px;">
              ${escHtml(st.samplesLoading ? 'Loading SQLite samples…' : 'No historical samples match the current filter.')}
            </td>
          </tr>`;
      } else {
        el.logTbody.innerHTML = items.map((row) => {
          const tsLabel = row.tsMs ? formatDateTime(row.tsMs) : (row.timestamp || '—');
          const valRaw = row.value !== undefined && row.value !== null
            ? row.value
            : (row.valueNum !== undefined && row.valueNum !== null ? row.valueNum : row.valueText);
          const qual = row.quality || 'GOOD';
          const qCls = qualityChipClass(qual);
          return `
            <tr>
              <td class="num" style="white-space:nowrap;">${escHtml(tsLabel)}</td>
              <td class="num"><strong>${escHtml(row.tagName || '—')}</strong></td>
              <td class="num" style="color:var(--text-secondary);">${escHtml(row.deviceId || '—')}</td>
              <td class="num">${escHtml(formatLiveVal(valRaw))}</td>
              <td><span class="chip ${qCls}">${escHtml(qual)}</span></td>
              <td class="num" style="color:var(--text-muted);">${escHtml(row.source || '—')}</td>
            </tr>`;
        }).join('');
      }
    }

    if (el.logPageInfo) {
      const startIdx = total > 0 ? (page - 1) * limit + 1 : 0;
      const endIdx = Math.min(total, (page - 1) * limit + items.length);
      el.logPageInfo.textContent = total > 0
        ? `Showing ${formatCount(startIdx)}–${formatCount(endIdx)} of ${formatCount(total)} · Page ${page} / ${totalPages}`
        : `0 records · Page 1 / 1`;
    }
    if (el.logPrev) el.logPrev.disabled = page <= 1 || st.samplesLoading;
    if (el.logNext) el.logNext.disabled = page >= totalPages || st.samplesLoading;
  }

  // ==================== HISTORIAN STATS & CONFIG RENDERER ====================

  function renderHistorianStats(syncForm = false) {
    const st = inst.state;
    const d = st.statsData;

    if (st.statsError) {
      showBoxMessage(el.statsErr, `Historian Stats Error: ${st.statsError}`, 'err');
    } else {
      showBoxMessage(el.statsErr, '');
    }

    if (!d) return;

    const db = d.dbStats || {};
    const cfg = d.config || {};
    const est = d.storageEstimate || {};

    if (el.journalChip) {
      el.journalChip.textContent = String(db.journalMode || 'WAL').toUpperCase();
    }
    if (el.enabledChip) {
      const en = Boolean(cfg.enabled);
      el.enabledChip.className = `chip ${en ? 'ok' : 'warn'}`;
      el.enabledChip.textContent = en ? 'RECORDING' : 'PAUSED';
    }
    if (el.estChip && Number.isFinite(Number(est.estimatedMb))) {
      el.estChip.textContent = `Est. ${formatCount(est.samplesPerDay || 0)}/day · ${Number(est.estimatedMb).toFixed(2)} MB`;
    }

    const totalDisk = db.totalDiskBytes ?? ((Number(db.sizeBytes) || 0) + (Number(db.walSizeBytes) || 0));
    const windowTxt = d.oldestTsMs && d.newestTsMs
      ? `${formatDateTime(d.oldestTsMs)} → ${formatDateTime(d.newestTsMs)}`
      : 'No samples recorded yet';

    if (el.statsKv) {
      const badCnt = Number(d.badSamples || 0);
      const badChip = badCnt > 0
        ? ` <span class="chip crit">${formatCount(badCnt)} BAD</span>`
        : ` <span class="chip ok">0 BAD</span>`;
      el.statsKv.innerHTML = `
        <div class="kv-item">
          <span class="k">Total Samples</span>
          <span class="v num"><strong>${escHtml(formatCount(d.totalSamples))}</strong>${badChip}</span>
        </div>
        <div class="kv-item">
          <span class="k">1-Min Rollups</span>
          <span class="v num">${escHtml(formatCount(d.totalRollups))}</span>
        </div>
        <div class="kv-item">
          <span class="k">Distinct Recorded Tags</span>
          <span class="v num">${escHtml(formatCount(d.distinctRecordedTags))} / ${escHtml(formatCount(d.registeredTagCount))} reg · ${escHtml(formatCount(d.registeredDeviceCount))} dev</span>
        </div>
        <div class="kv-item">
          <span class="k">Writes / Min · Buffer</span>
          <span class="v num">${escHtml(formatCount(d.writesPerMinute))} /min · ${escHtml(formatCount(d.bufferedRows))} buffered</span>
        </div>
        <div class="kv-item">
          <span class="k">SQLite Disk Size</span>
          <span class="v num">${escHtml(formatBytes(totalDisk))} <span style="color:var(--text-muted);">(DB ${escHtml(formatBytes(db.sizeBytes))} + WAL ${escHtml(formatBytes(db.walSizeBytes))})</span></span>
        </div>
        <div class="kv-item">
          <span class="k">Recorded Window</span>
          <span class="v num">${escHtml(windowTxt)}</span>
        </div>
      `;
    }

    // Populate config form only on initial load or after save (never overwrite user edits mid-typing)
    if (syncForm && !st.configDirty) {
      if (el.cfgEnabled) el.cfgEnabled.checked = Boolean(cfg.enabled);
      if (el.cfgMode && cfg.mode) el.cfgMode.value = String(cfg.mode);
      if (el.cfgInterval && cfg.intervalMs !== undefined) el.cfgInterval.value = String(cfg.intervalMs);
      if (el.cfgDeadband && cfg.covDeadband !== undefined) el.cfgDeadband.value = String(cfg.covDeadband);
      if (el.cfgRetention && cfg.retentionDays !== undefined) el.cfgRetention.value = String(cfg.retentionDays);
    }
  }

  // ==================== DATA LOADERS (ABORT-SAFE) ====================

  async function loadTrendSeries() {
    if (!isAlive()) return;
    const st = inst.state;

    if (!st.selectedTags.length) {
      st.trendData = null;
      st.trendError = '';
      st.trendLoading = false;
      renderTrendChart();
      return;
    }

    try { inst.trendController?.abort(); } catch { /* ignore */ }
    const ctrl = new AbortController();
    inst.trendController = ctrl;
    st.trendLoading = true;
    st.trendError = '';

    try {
      const res = await fetchTrendSeries(
        projectId,
        {
          tags: st.selectedTags,
          range: st.rangeKey,
          maxPoints: 1000,
          alarms: true,
        },
        { signal: ctrl.signal },
      );
      if (!isAlive() || ctrl.signal.aborted) return;
      st.trendData = res;
      st.trendError = '';
      st.lastUpdatedMs = Date.now();
    } catch (err) {
      if (err?.name === 'AbortError' || !isAlive()) return;
      st.trendError = err?.message || 'Failed to load trend series.';
    } finally {
      if (isAlive() && inst.trendController === ctrl) {
        st.trendLoading = false;
        renderTrendChart();
        updateHeaderMeta();
      }
    }
  }

  async function loadSamples() {
    if (!isAlive()) return;
    const st = inst.state;

    try { inst.samplesController?.abort(); } catch { /* ignore */ }
    const ctrl = new AbortController();
    inst.samplesController = ctrl;
    st.samplesLoading = true;
    st.samplesError = '';

    try {
      const res = await fetchHistorianSamples(
        projectId,
        {
          tag: st.samplesFilter.tag,
          quality: st.samplesFilter.quality,
          search: st.samplesFilter.search,
          page: st.samplesFilter.page,
          limit: st.samplesFilter.limit,
        },
        { signal: ctrl.signal },
      );
      if (!isAlive() || ctrl.signal.aborted) return;
      st.samplesData = res;
      st.samplesError = '';
    } catch (err) {
      if (err?.name === 'AbortError' || !isAlive()) return;
      st.samplesError = err?.message || 'Failed to load historical samples.';
    } finally {
      if (isAlive() && inst.samplesController === ctrl) {
        st.samplesLoading = false;
        renderSamplesTable();
      }
    }
  }

  async function loadStats(syncForm = false) {
    if (!isAlive()) return;
    const st = inst.state;

    try { inst.statsController?.abort(); } catch { /* ignore */ }
    const ctrl = new AbortController();
    inst.statsController = ctrl;

    try {
      const res = await fetchHistorianStats(projectId, { signal: ctrl.signal });
      if (!isAlive() || ctrl.signal.aborted) return;
      st.statsData = res;
      st.statsError = '';
      st.lastUpdatedMs = Date.now();
    } catch (err) {
      if (err?.name === 'AbortError' || !isAlive()) return;
      st.statsError = err?.message || 'Failed to load historian stats.';
    } finally {
      if (isAlive() && inst.statsController === ctrl) {
        renderHistorianStats(syncForm);
        updateHeaderMeta();
      }
    }
  }

  async function loadViews() {
    if (!isAlive()) return;
    try {
      const res = await fetchTrendViews(projectId, { signal });
      if (!isAlive()) return;
      inst.state.views = Array.isArray(res?.views) ? res.views : [];
      renderViewsDropdown();
    } catch (err) {
      if (err?.name === 'AbortError' || !isAlive()) return;
      inst.state.views = [];
      renderViewsDropdown();
    }
  }

  async function loadInitialCatalog() {
    if (!isAlive()) return;
    const st = inst.state;
    try {
      const res = await fetchTrendTags(projectId, { signal });
      if (!isAlive()) return;

      st.catalogTags = Array.isArray(res?.tags) ? res.tags : [];
      st.catalogDevices = Array.isArray(res?.devices) ? res.devices : [];
      st.defaultTags = Array.isArray(res?.defaultTags) && res.defaultTags.length
        ? res.defaultTags.slice(0, MAX_SELECTED_TAGS)
        : st.catalogTags.filter((t) => t.numeric !== false).slice(0, 3).map((t) => t.tag);

      if (res?.defaultRange && RANGES.includes(res.defaultRange)) {
        st.rangeKey = res.defaultRange;
        pane.querySelectorAll('[data-h-range]').forEach((b) => {
          b.classList.toggle('active', b.dataset.hRange === st.rangeKey);
        });
      }

      if (!st.selectedTags.length) {
        st.selectedTags = st.defaultTags.length
          ? [...st.defaultTags]
          : st.catalogTags.slice(0, 1).map((t) => t.tag);
      }

      if (st.trendMode === 'single' && st.selectedTags.length > 1) {
        st.selectedTags = [st.selectedTags[0]];
      }

      renderDeviceAndTagFilters();
      renderTagPills();
      updateHeaderMeta();
    } catch (err) {
      if (err?.name === 'AbortError' || !isAlive()) return;
      st.trendError = err?.message || 'Failed to load trend tags catalog.';
      renderTrendChart();
    }
  }

  async function refreshAllLive() {
    if (!isAlive()) return;
    await Promise.all([
      loadTrendSeries(),
      loadStats(false),
      loadSamples(),
    ]);
  }

  // ==================== EVENT BINDING (ABORT-SIGNAL SCOPED) ====================

  bindProjectSelector(pane, projects, (proj) => {
    if (typeof ctx.selectLiveProject === 'function') {
      ctx.selectLiveProject(proj);
    }
  });

  el.autoBtn?.addEventListener('click', () => {
    inst.state.autoRefresh = !inst.state.autoRefresh;
    el.autoBtn.className = `btn sm ${inst.state.autoRefresh ? 'ok' : ''}`;
    el.autoBtn.textContent = inst.state.autoRefresh ? 'Auto 5s: ON' : 'Auto 5s: OFF';
  }, { signal });

  el.refreshBtn?.addEventListener('click', () => {
    void refreshAllLive();
  }, { signal });

  // Time Range seg-group
  el.rangeSeg?.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-h-range]');
    if (!btn) return;
    const rng = btn.dataset.hRange;
    if (!RANGES.includes(rng) || rng === inst.state.rangeKey) return;
    inst.state.rangeKey = rng;
    el.rangeSeg.querySelectorAll('[data-h-range]').forEach((b) => {
      b.classList.toggle('active', b.dataset.hRange === rng);
    });
    void loadTrendSeries();
  }, { signal });

  // Trend Mode seg-group (Single Tag vs Multi-Tag Compare)
  el.modeSeg?.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-h-mode]');
    if (!btn) return;
    const mode = btn.dataset.hMode;
    if (mode !== 'single' && mode !== 'multi') return;
    if (mode === inst.state.trendMode) return;
    inst.state.trendMode = mode;
    el.modeSeg.querySelectorAll('[data-h-mode]').forEach((b) => {
      b.classList.toggle('active', b.dataset.hMode === mode);
    });
    if (mode === 'single' && inst.state.selectedTags.length > 1) {
      inst.state.selectedTags = [inst.state.selectedTags[0]];
    }
    showBoxMessage(el.trendMsg, '');
    renderTagPills();
    void loadTrendSeries();
  }, { signal });

  // Device filter & Tag search
  el.devFilter?.addEventListener('change', () => {
    inst.state.deviceFilter = String(el.devFilter.value || '');
    renderTagPills();
  }, { signal });

  el.tagSearch?.addEventListener('input', () => {
    inst.state.tagSearch = String(el.tagSearch.value || '');
    renderTagPills();
  }, { signal });

  // Clear all selected pens
  el.clearTagsBtn?.addEventListener('click', () => {
    inst.state.selectedTags = [];
    inst.state.activeViewId = '';
    showBoxMessage(el.trendMsg, '');
    renderViewsDropdown();
    renderTagPills();
    void loadTrendSeries();
  }, { signal });

  // Tag pill clicks (delegated)
  el.tagPills?.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-h-tag-pill]');
    if (!btn) return;
    const tag = btn.dataset.hTagPill;
    if (!tag) return;
    const st = inst.state;

    if (st.trendMode === 'single') {
      st.selectedTags = [tag];
      showBoxMessage(el.trendMsg, '');
    } else {
      const idx = st.selectedTags.indexOf(tag);
      if (idx >= 0) {
        st.selectedTags = st.selectedTags.filter((t) => t !== tag);
        showBoxMessage(el.trendMsg, '');
      } else {
        if (st.selectedTags.length >= MAX_SELECTED_TAGS) {
          showBoxMessage(el.trendMsg, `Maximum ${MAX_SELECTED_TAGS} simultaneous tags reached. Deselect a tag first.`, 'err');
          return;
        }
        st.selectedTags = [...st.selectedTags, tag];
        showBoxMessage(el.trendMsg, '');
      }
    }
    st.activeViewId = '';
    renderViewsDropdown();
    renderTagPills();
    void loadTrendSeries();
  }, { signal });

  // Reset to default tags
  el.resetTagsBtn?.addEventListener('click', () => {
    const st = inst.state;
    const base = st.defaultTags.length
      ? [...st.defaultTags]
      : st.catalogTags.slice(0, 1).map((t) => t.tag);
    st.selectedTags = st.trendMode === 'single' ? base.slice(0, 1) : base.slice(0, MAX_SELECTED_TAGS);
    st.activeViewId = '';
    showBoxMessage(el.trendMsg, '');
    renderViewsDropdown();
    renderTagPills();
    void loadTrendSeries();
  }, { signal });

  // Saved Views: load selected view
  el.viewsSelect?.addEventListener('change', () => {
    const viewId = String(el.viewsSelect.value || '');
    inst.state.activeViewId = viewId;
    if (el.delViewBtn) el.delViewBtn.style.display = viewId ? 'inline-flex' : 'none';
    if (!viewId) return;
    const view = inst.state.views.find((v) => v.id === viewId);
    if (!view) return;
    const tags = Array.isArray(view.tags) ? view.tags.slice(0, MAX_SELECTED_TAGS) : [];
    inst.state.selectedTags = tags;
    inst.state.trendMode = tags.length > 1 ? 'multi' : 'single';
    if (view.rangeKey && RANGES.includes(view.rangeKey)) {
      inst.state.rangeKey = view.rangeKey;
    }
    el.rangeSeg?.querySelectorAll('[data-h-range]').forEach((b) => {
      b.classList.toggle('active', b.dataset.hRange === inst.state.rangeKey);
    });
    el.modeSeg?.querySelectorAll('[data-h-mode]').forEach((b) => {
      b.classList.toggle('active', b.dataset.hMode === inst.state.trendMode);
    });
    renderTagPills();
    void loadTrendSeries();
  }, { signal });

  // Saved Views: save current view (RBAC guarded)
  el.saveViewBtn?.addEventListener('click', async () => {
    if (isViewer) return;
    const st = inst.state;
    if (!st.selectedTags.length) {
      showBoxMessage(el.trendMsg, 'Select at least one tag before saving a trend view.', 'err');
      return;
    }
    const defaultName = `${st.selectedTags[0]}${st.selectedTags.length > 1 ? ` +${st.selectedTags.length - 1}` : ''} (${st.rangeKey})`;
    const name = typeof window !== 'undefined' && typeof window.prompt === 'function'
      ? window.prompt('Save Trend View Name:', defaultName)
      : defaultName;
    if (!name || !name.trim()) return;

    try {
      const res = await saveTrendView(
        projectId,
        { name: name.trim(), tags: st.selectedTags, rangeKey: st.rangeKey },
        { signal },
      );
      if (!isAlive()) return;
      await loadViews();
      if (res?.view?.id) {
        st.activeViewId = res.view.id;
        renderViewsDropdown();
      }
      showBoxMessage(el.trendMsg, `Saved trend view "${name.trim()}".`, 'ok');
    } catch (err) {
      if (err?.name === 'AbortError' || !isAlive()) return;
      showBoxMessage(el.trendMsg, `Failed to save view: ${err?.message || 'Error'}`, 'err');
    }
  }, { signal });

  // Saved Views: delete view (RBAC guarded)
  el.delViewBtn?.addEventListener('click', async () => {
    if (isViewer) return;
    const viewId = inst.state.activeViewId;
    if (!viewId) return;
    try {
      await deleteTrendView(projectId, viewId, { signal });
      if (!isAlive()) return;
      inst.state.activeViewId = '';
      await loadViews();
      showBoxMessage(el.trendMsg, 'Deleted saved trend view.', 'ok');
    } catch (err) {
      if (err?.name === 'AbortError' || !isAlive()) return;
      showBoxMessage(el.trendMsg, `Failed to delete view: ${err?.message || 'Error'}`, 'err');
    }
  }, { signal });

  // Chart PNG & Historian Export buttons (Trend panel header)
  el.exportPngBtn?.addEventListener('click', () => {
    exportChartSvgToPng(el.svg, projectId, inst.state.rangeKey);
  }, { signal });

  el.exportCsvBtn?.addEventListener('click', () => {
    const tag = inst.state.selectedTags.length === 1 ? inst.state.selectedTags[0] : '';
    triggerUrlDownload(buildHistorianExportUrl('csv', projectId, { tag }));
  }, { signal });

  el.exportJsonBtn?.addEventListener('click', () => {
    const tag = inst.state.selectedTags.length === 1 ? inst.state.selectedTags[0] : '';
    triggerUrlDownload(buildHistorianExportUrl('json', projectId, { tag }));
  }, { signal });

  // SVG hover crosshair listeners
  el.svg?.addEventListener('mousemove', (ev) => {
    updateCrosshair(ev.clientX);
  }, { signal });
  el.svg?.addEventListener('mouseleave', () => {
    hideCrosshair();
  }, { signal });

  // Historical Data Log Explorer filters, exports & pagination
  el.logCsvBtn?.addEventListener('click', () => {
    const f = inst.state.samplesFilter;
    triggerUrlDownload(buildHistorianExportUrl('csv', projectId, { tag: f.tag, quality: f.quality }));
  }, { signal });

  el.logJsonBtn?.addEventListener('click', () => {
    const f = inst.state.samplesFilter;
    triggerUrlDownload(buildHistorianExportUrl('json', projectId, { tag: f.tag, quality: f.quality }));
  }, { signal });

  el.logSearch?.addEventListener('input', () => {
    const val = String(el.logSearch.value || '').trim();
    if (inst.searchDebounce) clearTimeout(inst.searchDebounce);
    inst.searchDebounce = setTimeout(() => {
      if (!isAlive()) return;
      inst.state.samplesFilter.search = val;
      inst.state.samplesFilter.page = 1;
      void loadSamples();
    }, 260);
  }, { signal });

  el.logTag?.addEventListener('change', () => {
    inst.state.samplesFilter.tag = String(el.logTag.value || '');
    inst.state.samplesFilter.page = 1;
    void loadSamples();
  }, { signal });

  el.logQuality?.addEventListener('change', () => {
    inst.state.samplesFilter.quality = String(el.logQuality.value || '');
    inst.state.samplesFilter.page = 1;
    void loadSamples();
  }, { signal });

  el.logPrev?.addEventListener('click', () => {
    if (inst.state.samplesFilter.page <= 1) return;
    inst.state.samplesFilter.page -= 1;
    void loadSamples();
  }, { signal });

  el.logNext?.addEventListener('click', () => {
    const totalPages = Math.max(1, Number(inst.state.samplesData?.totalPages || 1));
    if (inst.state.samplesFilter.page >= totalPages) return;
    inst.state.samplesFilter.page += 1;
    void loadSamples();
  }, { signal });

  // Historian Config form dirty tracking & submit (RBAC guarded)
  const markDirty = () => { inst.state.configDirty = true; };
  el.cfgEnabled?.addEventListener('change', markDirty, { signal });
  el.cfgMode?.addEventListener('change', markDirty, { signal });
  el.cfgInterval?.addEventListener('input', markDirty, { signal });
  el.cfgDeadband?.addEventListener('input', markDirty, { signal });
  el.cfgRetention?.addEventListener('input', markDirty, { signal });

  el.cfgForm?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (isViewer) return;

    const enabled = Boolean(el.cfgEnabled?.checked);
    const mode = String(el.cfgMode?.value || 'ALL');
    const intervalMs = Math.max(250, Number(el.cfgInterval?.value || 5000));
    const covDeadband = Math.max(0, Number(el.cfgDeadband?.value || 0));
    const retentionDays = Math.max(1, Math.min(3650, Math.round(Number(el.cfgRetention?.value || 30))));

    if (el.cfgSaveBtn) el.cfgSaveBtn.disabled = true;
    showBoxMessage(el.cfgMsg, '');

    try {
      await updateHistorianConfig(
        projectId,
        { enabled, intervalMs, covDeadband, retentionDays, mode },
        { actor, signal },
      );
      if (!isAlive()) return;
      inst.state.configDirty = false;
      await loadStats(true);
      showBoxMessage(el.cfgMsg, `Historian config saved (${enabled ? 'ENABLED' : 'PAUSED'} · ${intervalMs}ms · ${retentionDays}d · ${mode}).`, 'ok');
    } catch (err) {
      if (err?.name === 'AbortError' || !isAlive()) return;
      showBoxMessage(el.cfgMsg, `Save failed: ${err?.message || 'Unknown error'}`, 'err');
    } finally {
      if (isAlive() && el.cfgSaveBtn && !isViewer) {
        el.cfgSaveBtn.disabled = false;
      }
    }
  }, { signal });

  // Prune Old Data button (RBAC guarded)
  el.cfgPruneBtn?.addEventListener('click', async () => {
    if (isViewer) return;
    const retentionDays = Math.max(1, Math.min(3650, Math.round(Number(el.cfgRetention?.value || 30))));
    if (el.cfgPruneBtn) el.cfgPruneBtn.disabled = true;
    showBoxMessage(el.cfgMsg, '');

    try {
      const res = await pruneHistorian(projectId, { retentionDays }, { actor, signal });
      if (!isAlive()) return;
      const pruned = Number(res?.prunedSamples ?? res?.deletedSamples ?? res?.deleted ?? 0);
      await Promise.all([loadStats(false), loadSamples()]);
      showBoxMessage(el.cfgMsg, `Prune completed (retention > ${retentionDays}d · ${formatCount(pruned)} old rows removed).`, 'ok');
    } catch (err) {
      if (err?.name === 'AbortError' || !isAlive()) return;
      showBoxMessage(el.cfgMsg, `Prune failed: ${err?.message || 'Unknown error'}`, 'err');
    } finally {
      if (isAlive() && el.cfgPruneBtn && !isViewer) {
        el.cfgPruneBtn.disabled = false;
      }
    }
  }, { signal });

  // ==================== INITIAL DATA HYDRATION & LIVE TIMER ====================

  await Promise.all([
    loadInitialCatalog(),
    loadViews(),
    loadStats(true),
    loadSamples(),
  ]);

  if (!isAlive()) return;
  await loadTrendSeries();

  if (!isAlive()) return;
  inst.refreshTimer = setInterval(() => {
    if (!isAlive() || !inst.state.autoRefresh) return;
    void refreshAllLive();
  }, AUTO_REFRESH_MS);
}
