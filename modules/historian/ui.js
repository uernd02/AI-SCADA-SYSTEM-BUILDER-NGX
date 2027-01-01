// High-scale industrial Historian view (Vanilla ES module).
// Uses ONLY CSS variables from /css/tokens.css and classes from /css/workstation.css.
// Crisp in BOTH Dark Graphite and Daylight Light themes. ZERO dummy data.

import {
  generateAutoReportTitle,
  getEligibleTagsForDevices,
  groupTagsByDevice,
  parseFilterTimestampMs,
  sanitizeExportFilename,
  sanitizeReportTitle,
} from './filterDomain.js';

const STYLE_ID = 'ngx-mod-historian-style';
const paneStates = new WeakMap();
const SSE_SAFETY_NET_MS = 10000;
const SSE_FALLBACK_POLL_MS = 2000;
const REALTIME_COALESCE_MS = 150;

const CHEVRON_DOWN_SVG =
  '<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">' +
  '<polyline points="3.2,5.8 8,10.8 12.8,5.8"/>' +
  '</svg>';

function injectScopedStyles() {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .hist-mod-root { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
    .hist-cfg-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(145px, 1fr));
      gap: 8px;
      align-items: end;
    }
    .hist-field { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
    .hist-field label {
      font-size: 10px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--text-muted);
    }
    .hist-inline-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .hist-filter-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
      gap: 8px;
      align-items: end;
    }
    .hist-filter-foot {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      margin-top: 10px;
      padding-top: 8px;
      border-top: 1px solid var(--border-hairline);
    }
    .hist-filter-hint {
      font-size: 11px;
      color: var(--text-muted);
    }
    .hist-filter-hint.dirty {
      color: var(--status-warn);
      font-weight: 600;
    }
    .hist-filter-err {
      display: none;
      margin-top: 8px;
      padding: 6px 9px;
      border-radius: var(--radius-xs);
      border: 1px solid rgba(220, 38, 38, 0.35);
      background: rgba(220, 38, 38, 0.09);
      color: var(--alarm-crit);
      font-size: 11px;
      font-weight: 600;
    }
    .hist-filter-err.show { display: block; }

    /* Dynamic Multi-Select Popovers (Devices & Device-wise Tags) */
    .hist-ms { position: relative; min-width: 0; }
    .hist-ms-trigger {
      width: 100%;
      height: 28px;
      padding: 0 8px;
      background: var(--bg-input);
      border: 1px solid var(--border-subtle);
      border-radius: var(--radius-xs);
      color: var(--text-primary);
      font-size: 11.5px;
      font-weight: 500;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      cursor: pointer;
      text-align: left;
    }
    .hist-ms-trigger:hover { border-color: var(--border-focus); background: var(--bg-hover); }
    .hist-ms-trigger.open {
      border-color: var(--border-focus);
      box-shadow: 0 0 0 2px rgba(51, 102, 170, 0.18);
    }
    .hist-ms-trigger.has-sel {
      border-color: var(--flow-cyan);
      font-weight: 600;
      color: var(--flow-cyan);
    }
    .hist-ms-trigger-text {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      min-width: 0;
      flex: 1 1 auto;
    }
    .hist-ms-popover {
      position: absolute;
      top: calc(100% + 3px);
      left: 0;
      z-index: 50;
      min-width: 280px;
      width: 100%;
      max-width: 420px;
      background: var(--bg-elevated);
      border: 1px solid var(--border-strong);
      border-radius: var(--radius-xs);
      box-shadow: 0 10px 26px rgba(0, 0, 0, 0.24);
      display: none;
      flex-direction: column;
    }
    .hist-ms-popover.open { display: flex; }
    .hist-ms-pop-head {
      padding: 6px;
      background: var(--bg-rail);
      border-bottom: 1px solid var(--border-hairline);
      display: flex;
      flex-direction: column;
      gap: 5px;
    }
    .hist-ms-search {
      width: 100%;
      height: 25px;
      font-size: 11px;
    }
    .hist-ms-actions {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
    }
    .hist-ms-act-btns { display: inline-flex; align-items: center; gap: 4px; }
    .hist-ms-count {
      font-family: var(--font-mono);
      font-size: 10px;
      font-weight: 700;
      color: var(--text-muted);
      white-space: nowrap;
    }
    .hist-ms-list {
      max-height: 250px;
      overflow-y: auto;
      padding: 3px 0;
    }
    .hist-ms-group-head {
      position: sticky;
      top: 0;
      z-index: 1;
      padding: 4px 8px;
      background: var(--bg-rail);
      border-top: 1px solid var(--border-hairline);
      border-bottom: 1px solid var(--border-hairline);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      font-size: 10px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--text-secondary);
    }
    .hist-ms-group-head:first-child { border-top: none; }
    .hist-ms-group-left {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .hist-ms-group-right {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      flex-shrink: 0;
    }
    .hist-ms-group-toggle {
      font-size: 9.5px;
      font-weight: 700;
      padding: 1px 5px;
      border-radius: var(--radius-xs);
      border: 1px solid var(--border-subtle);
      background: var(--bg-input);
      color: var(--text-secondary);
      cursor: pointer;
    }
    .hist-ms-group-toggle:hover {
      border-color: var(--border-focus);
      color: var(--text-primary);
    }
    .hist-ms-group-cnt {
      font-family: var(--font-mono);
      font-size: 9.5px;
      color: var(--text-muted);
    }
    .hist-ms-item {
      display: flex;
      align-items: center;
      gap: 7px;
      padding: 5px 9px;
      font-size: 11.5px;
      color: var(--text-primary);
      cursor: pointer;
      user-select: none;
    }
    .hist-ms-item:hover { background: var(--bg-hover); }
    .hist-ms-item input[type="checkbox"] { margin: 0; flex-shrink: 0; }
    .hist-ms-item-main {
      min-width: 0;
      flex: 1 1 auto;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .hist-ms-item-meta {
      font-family: var(--font-mono);
      font-size: 10px;
      color: var(--text-muted);
      flex-shrink: 0;
      white-space: nowrap;
    }
    .hist-ms-empty {
      padding: 12px 10px;
      text-align: center;
      font-size: 11px;
      color: var(--text-muted);
    }

    /* Report Title / Editable File Name Bar & Summary Strip */
    .hist-report-title-bar {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
      padding: 8px 10px;
      background: var(--bg-rail);
      border-bottom: 1px solid var(--border-hairline);
    }
    .hist-report-title-label {
      font-size: 10px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--text-secondary);
      white-space: nowrap;
    }
    .hist-report-title-input {
      flex: 1 1 300px;
      min-width: 200px;
      height: 28px;
      font-weight: 600;
    }
    .hist-filename-preview {
      width: 100%;
      font-family: var(--font-mono);
      font-size: 10.5px;
      color: var(--text-muted);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .hist-summary-strip {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      padding: 7px 10px;
      background: var(--bg-panel);
      border-bottom: 1px solid var(--border-hairline);
    }
    .hist-chips-row {
      display: flex;
      align-items: center;
      gap: 5px;
      flex-wrap: wrap;
    }

    .hist-sel-tags-box {
      margin-top: 8px;
      padding: 8px;
      border: 1px solid var(--border-subtle);
      background: var(--bg-input);
      border-radius: var(--radius-xs);
    }
    .hist-sel-tags-list {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(195px, 1fr));
      gap: 4px 8px;
      max-height: 150px;
      overflow-y: auto;
      margin-top: 6px;
      padding-right: 4px;
    }
    .hist-tag-chk {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 11px;
      color: var(--text-primary);
      cursor: pointer;
      padding: 2px 4px;
      border-radius: var(--radius-xs);
    }
    .hist-tag-chk:hover { background: var(--bg-hover); }
    .hist-tag-chk span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .hist-pager {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      padding: 8px 10px;
      border-top: 1px solid var(--border-hairline);
      font-size: 11px;
      color: var(--text-secondary);
    }
    .hist-empty {
      padding: 24px 12px;
      text-align: center;
      color: var(--text-muted);
      font-size: 12px;
      background: var(--bg-input);
      border: 1px dashed var(--border-subtle);
      border-radius: var(--radius-xs);
    }
    .hist-panel-head-wrap {
      flex-wrap: wrap;
      gap: 6px 12px;
    }
    .hist-status-line {
      font-size: 11px;
      color: var(--text-secondary);
      min-height: 16px;
      max-width: 100%;
      overflow-wrap: anywhere;
      line-height: 1.35;
    }
    .hist-status-line.ok { color: var(--status-ok); }
    .hist-status-line.err {
      color: var(--alarm-crit);
      background: rgba(220, 38, 38, 0.08);
      border: 1px solid rgba(220, 38, 38, 0.25);
      border-radius: var(--radius-xs);
      padding: 3px 8px;
    }
    .hist-chk-toggle {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      height: 28px;
      padding: 0 8px;
      background: var(--bg-input);
      border: 1px solid var(--border-subtle);
      border-radius: var(--radius-xs);
      color: var(--text-primary);
      font-size: 11.5px;
      font-weight: 600;
      cursor: pointer;
    }
  `;
  document.head.appendChild(style);
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatNumber(n) {
  if (n === null || n === undefined || !Number.isFinite(Number(n))) return '—';
  return Number(n).toLocaleString();
}

function formatBytes(bytes) {
  const b = Number(bytes || 0);
  if (!Number.isFinite(b) || b <= 0) return '0 B';
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  if (b < 1024 * 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(2)} MB`;
  return `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatTimestamp(tsMs) {
  if (!Number.isFinite(Number(tsMs)) || Number(tsMs) <= 0) return '—';
  try {
    const d = new Date(Number(tsMs));
    return d.toISOString().replace('T', ' ').replace('Z', ' UTC');
  } catch {
    return String(tsMs);
  }
}

function formatLocalShortTimestamp(tsMs) {
  const n = Number(tsMs);
  if (!Number.isFinite(n) || n <= 0) return '';
  const d = new Date(n);
  const pad = (v) => String(v).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function qualityChipClass(quality) {
  const q = String(quality || '').toUpperCase();
  if (q === 'GOOD') return 'ok';
  if (q === 'STALE') return 'warn';
  if (q === 'BAD' || q === 'DISCONNECTED') return 'crit';
  return '';
}

function resolveProjectId(ctx) {
  if (!ctx) return '';
  if (typeof ctx.projectId === 'string' && ctx.projectId.trim()) return ctx.projectId.trim();
  if (typeof ctx.activeProjectId === 'string' && ctx.activeProjectId.trim()) return ctx.activeProjectId.trim();
  if (typeof ctx.getProjectId === 'function') return String(ctx.getProjectId() || '').trim();
  return '';
}

function extractDownloadFilename(contentDisposition, fallbackName) {
  const header = String(contentDisposition || '');
  const utf8Match = header.match(/filename\*\s*=\s*UTF-8''([^;\r\n]+)/i);
  if (utf8Match && utf8Match[1]) {
    try {
      const decoded = decodeURIComponent(utf8Match[1].trim());
      const safe = decoded.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim();
      if (safe) return safe;
    } catch {
      // Fallback below
    }
  }
  const plainMatch = header.match(/filename\s*=\s*"?([^";\r\n]+)"?/i);
  if (plainMatch && plainMatch[1]) {
    const safe = plainMatch[1].trim().replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim();
    if (safe) return safe;
  }
  return fallbackName;
}

export function unmountModule(pane) {
  const st = paneStates.get(pane);
  if (!st) return;
  st.disposed = true;
  if (st.pollTimer) {
    clearInterval(st.pollTimer);
    st.pollTimer = null;
  }
  if (st.coalesceTimer) {
    clearTimeout(st.coalesceTimer);
    st.coalesceTimer = null;
  }
  if (st.eventSource) {
    try {
      st.eventSource.close();
    } catch {
      // Ignore EventSource close errors.
    }
    st.eventSource = null;
  }
  if (st.outsideClickHandler && typeof document !== 'undefined') {
    document.removeEventListener('mousedown', st.outsideClickHandler);
    st.outsideClickHandler = null;
  }
  if (st.escapeKeyHandler && typeof document !== 'undefined') {
    document.removeEventListener('keydown', st.escapeKeyHandler);
    st.escapeKeyHandler = null;
  }
  if (st.abortController) {
    try {
      st.abortController.abort();
    } catch {
      // Ignore abort cleanup.
    }
    st.abortController = null;
  }
  paneStates.delete(pane);
}

function resolveModuleBaseUrl(rawApiBase, defaultPath) {
  const clean = String(rawApiBase || '').trim().replace(/\/+$/, '');
  if (!clean) return defaultPath;
  if (clean === defaultPath || clean.endsWith(defaultPath) || /\/api\/modules\/[^/]+$/i.test(clean)) {
    return clean;
  }
  return `${clean}${defaultPath}`;
}

export async function renderModule(pane, ctx = {}) {
  if (!pane) return;
  unmountModule(pane);
  injectScopedStyles();

  const projectId = resolveProjectId(ctx);
  const baseUrl = resolveModuleBaseUrl(ctx?.apiBase, '/api/modules/historian');

  const state = {
    disposed: false,
    projectId,
    projectName: String(ctx?.projectName || '').trim(),
    apiBase: baseUrl,
    baseUrl,
    pollTimer: null,
    coalesceTimer: null,
    eventSource: null,
    sseConnected: false,
    outsideClickHandler: null,
    escapeKeyHandler: null,
    abortController: new AbortController(),
    catalog: { devices: [], tags: [] },
    catalogLoaded: false,
    stats: null,
    config: {
      enabled: true,
      mode: 'ALL',
      intervalMs: 5000,
      covDeadband: 0,
      retentionDays: 90,
      tags: [],
    },
    selectedTagsDraft: new Set(),
    tagPickerSearch: '',
    // Dynamic explorer filter draft (user edits here; real-time refresh NEVER overwrites this!)
    filterDraft: {
      deviceIds: new Set(),
      tags: new Set(),
      quality: '',
      fromLocal: '',
      toLocal: '',
      search: '',
    },
    // Active applied filter (drives paginated table + live real-time refreshes + exports)
    filterApplied: {
      deviceIds: [],
      tags: [],
      quality: '',
      fromMs: null,
      toMs: null,
      search: '',
      page: 1,
      limit: 100,
    },
    openPopover: null, // 'devices' | 'tags' | null
    devSearchText: '',
    tagSearchText: '',
    reportTitle: {
      autoTitle: '',
      activeTitle: '',
      draftTitle: '',
      isCustom: false,
      userTouched: false,
    },
    exportingFormat: null,
    samplesResult: {
      items: [],
      total: 0,
      page: 1,
      limit: 100,
      totalPages: 1,
      qualitySummary: { total: 0, good: 0, stale: 0, bad: 0, disconnected: 0 },
    },
    refreshInFlight: false,
    refreshQueued: false,
    statusMsg: '',
    statusTone: '',
    autoRefresh: true,
  };
  paneStates.set(pane, state);

  if (!projectId) {
    pane.innerHTML = `
      <div class="hist-mod-root">
        <div class="view-header">
          <div>
            <div class="view-title">Historian</div>
            <div class="view-sub">Zero-cap SQLite WAL archival with COV deadband, 1-minute rollups, real-time filtering, and PDF/Excel/CSV export.</div>
          </div>
        </div>
        <div class="hist-empty">Select or open a project to view and configure its Historian archive.</div>
      </div>
    `;
    return;
  }

  pane.innerHTML = `
    <div class="hist-mod-root">
      <div class="view-header">
        <div>
          <div class="view-title">
            <span>Historian</span>
            <span class="chip cyan" id="histProjChip">${escapeHtml(state.projectName || projectId)}</span>
            <span class="chip" id="histModeChip">SQLite WAL</span>
            <span class="chip" id="histLiveChip">CONNECTING</span>
          </div>
          <div class="view-sub">Zero-cap SQLite WAL time-series archival with COV deadband, 1-minute rollups, dynamic multi-device/tag filtering, and PDF / Excel / CSV export.</div>
        </div>
        <div class="hist-inline-actions">
          <label class="hist-chk-toggle" title="Real-time live stream updates without resetting filter drafts">
            <input type="checkbox" id="histAutoRefreshChk" checked />
            <span>Live Refresh</span>
          </label>
          <button type="button" class="btn sm" id="histRefreshBtn">Refresh</button>
        </div>
      </div>

      <!-- 4 KPI Cards -->
      <div class="grid-4" id="histKpiGrid">
        <div class="kpi-card">
          <div class="kpi-label"><span>Total Recorded Rows</span><span class="chip" id="histBufChip">0 buf</span></div>
          <div class="kpi-value" id="histKpiRows">—</div>
          <div class="kpi-meta" id="histKpiRollups">1m rollups: —</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>Bound Tags</span><span class="chip cyan" id="histKpiModeBadge">—</span></div>
          <div class="kpi-value" id="histKpiBound">—</div>
          <div class="kpi-meta" id="histKpiRegistered">Registered: —</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>Write Rate &amp; COV</span><span class="chip ok" id="histKpiEnabledBadge">—</span></div>
          <div class="kpi-value" id="histKpiRate">—</div>
          <div class="kpi-meta" id="histKpiPolicy">Interval: — · COV: —</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>Retention &amp; DB Storage</span><span class="chip" id="histKpiWalChip">WAL</span></div>
          <div class="kpi-value" id="histKpiRetention">—</div>
          <div class="kpi-meta" id="histKpiDisk">Disk: — · Est: —</div>
        </div>
      </div>

      <!-- Inline Configuration Panel -->
      <div class="panel">
        <div class="panel-head hist-panel-head-wrap">
          <span class="pane-title">Recording Policy &amp; Retention</span>
          <span class="hist-status-line" id="histStatusLine" role="status" aria-live="polite"></span>
        </div>
        <div class="panel-body">
          <div class="hist-cfg-grid">
            <div class="hist-field">
              <label>Recording</label>
              <label class="hist-chk-toggle">
                <input type="checkbox" id="histCfgEnabled" checked />
                <span>Archival Enabled</span>
              </label>
            </div>
            <div class="hist-field">
              <label for="histCfgMode">Recording Mode</label>
              <select class="tb-select" id="histCfgMode" style="width:100%;max-width:none;">
                <option value="ALL">All Readable Tags</option>
                <option value="ALL_NUMERIC">All Numeric Tags</option>
                <option value="SELECTED">Selected Project Tags</option>
              </select>
            </div>
            <div class="hist-field">
              <label for="histCfgInterval">Interval (ms)</label>
              <input class="input num" id="histCfgInterval" type="number" min="250" step="250" value="5000" />
            </div>
            <div class="hist-field">
              <label for="histCfgCov">COV Deadband</label>
              <input class="input num" id="histCfgCov" type="number" min="0" step="any" value="0" />
            </div>
            <div class="hist-field">
              <label for="histCfgRetention">Retention (Days)</label>
              <input class="input num" id="histCfgRetention" type="number" min="1" step="1" value="90" />
            </div>
            <div class="hist-field">
              <label>&nbsp;</label>
              <div class="hist-inline-actions">
                <button type="button" class="btn primary" id="histSaveCfgBtn">Save Config</button>
                <button type="button" class="btn warn" id="histPruneBtn">Prune Expired</button>
              </div>
            </div>
          </div>

          <div class="hist-sel-tags-box" id="histSelectedTagsBox" style="display:none;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
              <span style="font-size:11px;font-weight:700;color:var(--text-secondary);">
                Select Registered Project Tags (<span id="histSelCount">0</span> selected)
              </span>
              <div class="hist-inline-actions">
                <input class="input" id="histSelTagSearch" type="search" placeholder="Filter project tags..." style="width:180px;height:24px;padding:2px 6px;font-size:11px;" />
                <button type="button" class="btn sm" id="histSelAllBtn">All</button>
                <button type="button" class="btn sm" id="histSelNoneBtn">Clear</button>
              </div>
            </div>
            <div class="hist-sel-tags-list" id="histSelTagsList"></div>
          </div>
        </div>
      </div>

      <!-- Dynamic Filter Panel -->
      <div class="panel">
        <div class="panel-head hist-panel-head-wrap">
          <span class="pane-title">Dynamic Filter Criteria</span>
          <div class="hist-inline-actions">
            <button type="button" class="btn sm" id="histReloadCatalogBtn">Reload Devices &amp; Tags</button>
          </div>
        </div>
        <div class="panel-body">
          <div class="hist-filter-grid">
            <!-- Multi-Select Devices -->
            <div class="hist-field">
              <label>Devices (Single or Multiple)</label>
              <div class="hist-ms" id="histDevMs">
                <button type="button" class="hist-ms-trigger" id="histDevTrigger" aria-haspopup="listbox" aria-expanded="false">
                  <span class="hist-ms-trigger-text" id="histDevLabel">All Devices</span>
                  ${CHEVRON_DOWN_SVG}
                </button>
                <div class="hist-ms-popover" id="histDevPopover" role="listbox" aria-multiselectable="true">
                  <div class="hist-ms-pop-head">
                    <input type="search" class="input hist-ms-search" id="histDevSearch" placeholder="Search devices..." />
                    <div class="hist-ms-actions">
                      <div class="hist-ms-act-btns">
                        <button type="button" class="btn sm" id="histDevSelectAllBtn">Select All</button>
                        <button type="button" class="btn sm" id="histDevClearBtn">Clear</button>
                      </div>
                      <span class="hist-ms-count" id="histDevCount">0 selected</span>
                    </div>
                  </div>
                  <div class="hist-ms-list" id="histDevList">
                    <div class="hist-ms-empty">Loading project devices...</div>
                  </div>
                </div>
              </div>
            </div>

            <!-- Device-wise Multi-Select Tags -->
            <div class="hist-field">
              <label>Device-wise Tags (Single or Multiple)</label>
              <div class="hist-ms" id="histTagMs">
                <button type="button" class="hist-ms-trigger" id="histTagTrigger" aria-haspopup="listbox" aria-expanded="false">
                  <span class="hist-ms-trigger-text" id="histTagLabel">All Tags</span>
                  ${CHEVRON_DOWN_SVG}
                </button>
                <div class="hist-ms-popover" id="histTagPopover" role="listbox" aria-multiselectable="true">
                  <div class="hist-ms-pop-head">
                    <input type="search" class="input hist-ms-search" id="histTagSearch" placeholder="Search tags, devices, units..." />
                    <div class="hist-ms-actions">
                      <div class="hist-ms-act-btns">
                        <button type="button" class="btn sm" id="histTagSelectAllBtn">Select All</button>
                        <button type="button" class="btn sm" id="histTagClearBtn">Clear</button>
                      </div>
                      <span class="hist-ms-count" id="histTagCount">0 selected</span>
                    </div>
                  </div>
                  <div class="hist-ms-list" id="histTagList">
                    <div class="hist-ms-empty">Loading project tags...</div>
                  </div>
                </div>
              </div>
            </div>

            <!-- Quality -->
            <div class="hist-field">
              <label for="histFilterQuality">Quality</label>
              <select class="tb-select" id="histFilterQuality" style="width:100%;max-width:none;">
                <option value="">All Qualities</option>
                <option value="GOOD">GOOD</option>
                <option value="STALE">STALE</option>
                <option value="BAD">BAD</option>
                <option value="DISCONNECTED">DISCONNECTED</option>
              </select>
            </div>

            <!-- From Date/Time -->
            <div class="hist-field">
              <label for="histFilterFrom">From Date &amp; Time</label>
              <input class="input num" id="histFilterFrom" type="datetime-local" />
            </div>

            <!-- To Date/Time -->
            <div class="hist-field">
              <label for="histFilterTo">To Date &amp; Time</label>
              <input class="input num" id="histFilterTo" type="datetime-local" />
            </div>

            <!-- Search -->
            <div class="hist-field">
              <label for="histFilterSearch">Search</label>
              <input class="input" id="histFilterSearch" type="search" placeholder="Tag, device, source..." />
            </div>
          </div>

          <div class="hist-filter-err" id="histFilterErr" role="alert"></div>

          <div class="hist-filter-foot">
            <span class="hist-filter-hint" id="histFilterHint">Select single or multiple devices, device-wise tags, or date/time range and click Apply.</span>
            <div class="hist-inline-actions">
              <button type="button" class="btn sm" id="histResetFilterBtn">Reset</button>
              <button type="button" class="btn primary sm" id="histApplyFilterBtn">Apply Filter</button>
            </div>
          </div>
        </div>
      </div>

      <!-- Recorded Samples Explorer & Export Panel -->
      <div class="panel">
        <div class="panel-head hist-panel-head-wrap">
          <div class="hist-inline-actions">
            <span class="pane-title">Recorded Samples Explorer</span>
            <span class="chip" id="histTotalMatchChip">0 rows</span>
          </div>
          <div class="hist-inline-actions">
            <button type="button" class="btn sm" id="histExportCsvBtn" data-hist-export="csv">Export CSV</button>
            <button type="button" class="btn sm" id="histExportXlsxBtn" data-hist-export="xlsx">Export Excel (.xlsx)</button>
            <button type="button" class="btn sm primary" id="histExportPdfBtn" data-hist-export="pdf">Export PDF</button>
          </div>
        </div>

        <!-- Auto-Generated & User-Editable Report Title / File Name Bar -->
        <div class="hist-report-title-bar">
          <span class="hist-report-title-label">Report Title / File Name</span>
          <input
            type="text"
            class="input hist-report-title-input"
            id="histReportTitleInput"
            maxlength="140"
            aria-label="Historian Report Title and File Name"
            placeholder="Auto-generated report title / file name..."
          />
          <span class="chip cyan" id="histTitleStatusChip">Auto</span>
          <button type="button" class="btn sm" id="histSaveTitleBtn">Save Name</button>
          <button type="button" class="btn sm" id="histResetTitleBtn" title="Regenerate name from active filter">Auto Name</button>
          <div class="hist-filename-preview" id="histFilenamePreview"></div>
        </div>

        <!-- Filtered Quality Summary & Active Scope Chips -->
        <div class="hist-summary-strip">
          <div class="hist-chips-row" id="histQualitySummaryChips">
            <span class="chip">TOTAL: 0</span>
            <span class="chip">GOOD: 0</span>
            <span class="chip">STALE: 0</span>
            <span class="chip">BAD: 0</span>
            <span class="chip">DISCONNECTED: 0</span>
          </div>
          <div class="hist-chips-row" id="histScopeChips"></div>
        </div>

        <div class="table-wrap" id="histSamplesTableWrap">
          <table class="data-table compact">
            <thead>
              <tr>
                <th>Timestamp (UTC)</th>
                <th>Device</th>
                <th>Tag</th>
                <th class="num-col">Value</th>
                <th>Quality</th>
                <th>Source</th>
              </tr>
            </thead>
            <tbody id="histSamplesTbody">
              <tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:16px;">Loading historian samples...</td></tr>
            </tbody>
          </table>
        </div>

        <div class="hist-pager">
          <span id="histPagerRangeInfo">Showing 0–0 of 0 rows</span>
          <div class="hist-inline-actions">
            <button type="button" class="btn sm" id="histFirstPageBtn" disabled>First</button>
            <button type="button" class="btn sm" id="histPrevPageBtn" disabled>Prev</button>
            <span class="num" id="histPageInfo">Page 1 / 1</span>
            <button type="button" class="btn sm" id="histNextPageBtn" disabled>Next</button>
            <button type="button" class="btn sm" id="histLastPageBtn" disabled>Last</button>
          </div>
          <div class="hist-inline-actions">
            <label for="histPageSizeSelect" style="font-size:11px;color:var(--text-muted);">Rows/page</label>
            <select class="tb-select" id="histPageSizeSelect" style="width:74px;height:23px;line-height:21px;font-size:11px;">
              <option value="25">25</option>
              <option value="50">50</option>
              <option value="100" selected>100</option>
              <option value="250">250</option>
              <option value="500">500</option>
            </select>
          </div>
        </div>
      </div>
    </div>
  `;

  const $ = (id) => pane.querySelector(`#${id}`);

  function setStatus(message, tone = '') {
    state.statusMsg = message;
    state.statusTone = tone;
    const el = $('histStatusLine');
    if (!el) return;
    el.textContent = message;
    el.className = `hist-status-line${tone ? ` ${tone}` : ''}`;
    if (message && typeof ctx?.toast === 'function' && tone) {
      try {
        ctx.toast(message);
      } catch {
        // Ignore toast errors.
      }
    }
  }

  function updateLiveBadge() {
    const chip = $('histLiveChip');
    if (!chip) return;
    if (!state.autoRefresh) {
      chip.textContent = 'PAUSED';
      chip.className = 'chip warn';
    } else if (state.sseConnected) {
      chip.textContent = 'LIVE';
      chip.className = 'chip ok';
    } else {
      chip.textContent = 'SYNCING';
      chip.className = 'chip cyan';
    }
  }

  async function apiFetch(path, options = {}) {
    const res = await fetch(`${state.baseUrl}${path}`, {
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

  // ---- Catalog & Device-wise Dynamic Filter Helpers ----

  function getDeviceNameMap() {
    const map = new Map();
    for (const d of state.catalog.devices || []) {
      if (d && d.id) map.set(d.id, d.name || d.id);
    }
    return map;
  }

  function getActiveProjectDisplayName() {
    return String(state.stats?.projectName || state.projectName || state.projectId || 'SCADA Project').trim();
  }

  function pruneDraftTagsForSelectedDevices() {
    if (state.filterDraft.tags.size === 0) return;
    const eligible = getEligibleTagsForDevices(state.catalog.tags, state.filterDraft.deviceIds);
    const eligibleSet = new Set(eligible.map((t) => t.tag));
    for (const tag of [...state.filterDraft.tags]) {
      if (!eligibleSet.has(tag)) {
        state.filterDraft.tags.delete(tag);
      }
    }
  }

  function isDraftDirty() {
    const d = state.filterDraft;
    const a = state.filterApplied;
    const sameSet = (setObj, arr) => {
      if (setObj.size !== arr.length) return false;
      for (const item of arr) {
        if (!setObj.has(item)) return false;
      }
      return true;
    };
    if (!sameSet(d.deviceIds, a.deviceIds)) return true;
    if (!sameSet(d.tags, a.tags)) return true;
    if (d.quality !== a.quality) return true;
    if (d.search.trim() !== a.search) return true;
    const dFrom = parseFilterTimestampMs(d.fromLocal);
    const dTo = parseFilterTimestampMs(d.toLocal);
    if (dFrom !== a.fromMs) return true;
    if (dTo !== a.toMs) return true;
    return false;
  }

  function showFilterError(msg) {
    const el = $('histFilterErr');
    if (!el) return;
    if (msg) {
      el.textContent = msg;
      el.classList.add('show');
    } else {
      el.textContent = '';
      el.classList.remove('show');
    }
  }

  function updateFilterHint() {
    const el = $('histFilterHint');
    if (!el) return;
    if (isDraftDirty()) {
      el.textContent = 'Filter criteria changed — click Apply Filter to update results and report name.';
      el.classList.add('dirty');
    } else {
      el.textContent = 'Showing real-time results matching the applied filter criteria.';
      el.classList.remove('dirty');
    }
  }

  function updateDeviceTriggerLabel() {
    const labelEl = $('histDevLabel');
    const trigEl = $('histDevTrigger');
    const countEl = $('histDevCount');
    if (!labelEl || !trigEl || !countEl) return;

    const selectedIds = [...state.filterDraft.deviceIds];
    const nameMap = getDeviceNameMap();
    if (selectedIds.length === 0) {
      labelEl.textContent = 'All Devices';
      trigEl.classList.remove('has-sel');
    } else if (selectedIds.length === 1) {
      labelEl.textContent = nameMap.get(selectedIds[0]) || selectedIds[0];
      trigEl.classList.add('has-sel');
    } else {
      labelEl.textContent = `${selectedIds.length} Devices Selected`;
      trigEl.classList.add('has-sel');
    }
    countEl.textContent = `${selectedIds.length} selected`;
  }

  function getVisibleFilteredDevices() {
    const needle = state.devSearchText.trim().toLowerCase();
    const devices = state.catalog.devices || [];
    if (!needle) return devices;
    return devices.filter((d) =>
      `${d.name || ''} ${d.id || ''} ${d.protocol || ''} ${d.state || ''}`.toLowerCase().includes(needle)
    );
  }

  function renderDeviceChecklist() {
    const listEl = $('histDevList');
    updateDeviceTriggerLabel();
    if (!listEl) return;

    const catalogDevices = state.catalog.devices || [];
    if (!catalogDevices.length) {
      listEl.innerHTML = `<div class="hist-ms-empty">${state.catalogLoaded ? 'No devices registered in this project.' : 'Loading project devices...'}</div>`;
      return;
    }

    const visible = getVisibleFilteredDevices();
    if (!visible.length) {
      listEl.innerHTML = '<div class="hist-ms-empty">No devices match your search.</div>';
      return;
    }

    listEl.innerHTML = visible.map((d) => {
      const checked = state.filterDraft.deviceIds.has(d.id) ? 'checked' : '';
      const dotCls = String(d.state || '').toLowerCase() === 'connected' ? 'ok' : '';
      const meta = [d.protocol, d.state].filter(Boolean).join(' · ');
      return `
        <label class="hist-ms-item" title="${escapeHtml(d.name || d.id)} (${escapeHtml(d.id)})">
          <input type="checkbox" data-hist-dev-cb="${escapeHtml(d.id)}" ${checked} />
          <span class="sdot ${dotCls}"></span>
          <span class="hist-ms-item-main">${escapeHtml(d.name || d.id)}</span>
          ${meta ? `<span class="hist-ms-item-meta">${escapeHtml(meta)}</span>` : ''}
        </label>
      `;
    }).join('');
  }

  function updateTagTriggerLabel() {
    const labelEl = $('histTagLabel');
    const trigEl = $('histTagTrigger');
    const countEl = $('histTagCount');
    if (!labelEl || !trigEl || !countEl) return;

    const selectedTags = [...state.filterDraft.tags];
    if (selectedTags.length === 0) {
      labelEl.textContent = state.filterDraft.deviceIds.size > 0
        ? 'All Tags (Selected Devices)'
        : 'All Tags';
      trigEl.classList.remove('has-sel');
    } else if (selectedTags.length === 1) {
      labelEl.textContent = selectedTags[0];
      trigEl.classList.add('has-sel');
    } else {
      labelEl.textContent = `${selectedTags.length} Tags Selected`;
      trigEl.classList.add('has-sel');
    }
    countEl.textContent = `${selectedTags.length} selected`;
  }

  function getVisibleGroupedTags() {
    return groupTagsByDevice(state.catalog.tags, state.catalog.devices, {
      selectedDeviceIds: state.filterDraft.deviceIds,
      searchText: state.tagSearchText,
    });
  }

  function renderTagChecklist() {
    pruneDraftTagsForSelectedDevices();
    updateTagTriggerLabel();
    const listEl = $('histTagList');
    if (!listEl) return;

    if (!(state.catalog.tags || []).length) {
      listEl.innerHTML = `<div class="hist-ms-empty">${state.catalogLoaded ? 'No registered tags in this project.' : 'Loading project tags...'}</div>`;
      return;
    }

    const eligible = getEligibleTagsForDevices(state.catalog.tags, state.filterDraft.deviceIds);
    if (!eligible.length) {
      listEl.innerHTML = '<div class="hist-ms-empty">No tags registered for the selected device(s).</div>';
      return;
    }

    const groups = getVisibleGroupedTags();
    if (!groups.length) {
      listEl.innerHTML = '<div class="hist-ms-empty">No tags match your search.</div>';
      return;
    }

    listEl.innerHTML = groups.map((group) => {
      const allGroupSelected = group.tags.length > 0 && group.tags.every((t) => state.filterDraft.tags.has(t.tag));
      const rows = group.tags.map((t) => {
        const tagName = String(t.tag);
        const checked = state.filterDraft.tags.has(tagName) ? 'checked' : '';
        const meta = [t.dataType, t.unit].filter(Boolean).join(' · ');
        return `
          <label class="hist-ms-item" title="${escapeHtml(tagName)} (${escapeHtml(group.deviceName)})">
            <input type="checkbox" data-hist-tag-cb="${escapeHtml(tagName)}" ${checked} />
            <span class="hist-ms-item-main"><code>${escapeHtml(tagName)}</code></span>
            ${meta ? `<span class="hist-ms-item-meta">${escapeHtml(meta)}</span>` : ''}
          </label>
        `;
      }).join('');

      return `
        <div class="hist-ms-group-head">
          <span class="hist-ms-group-left" title="${escapeHtml(group.deviceName)}">${escapeHtml(group.deviceName)}</span>
          <span class="hist-ms-group-right">
            <span class="hist-ms-group-cnt">${group.tags.length} ${group.tags.length === 1 ? 'tag' : 'tags'}</span>
            <button
              type="button"
              class="hist-ms-group-toggle"
              data-hist-group-toggle="${escapeHtml(group.deviceId)}"
              data-hist-group-mode="${allGroupSelected ? 'clear' : 'select'}"
            >${allGroupSelected ? 'None' : 'All'}</button>
          </span>
        </div>
        ${rows}
      `;
    }).join('');
  }

  function setOpenPopover(target) {
    state.openPopover = target;
    const devOpen = target === 'devices';
    const tagOpen = target === 'tags';

    const devPop = $('histDevPopover');
    const devTrig = $('histDevTrigger');
    const tagPop = $('histTagPopover');
    const tagTrig = $('histTagTrigger');

    if (devPop && devTrig) {
      devPop.classList.toggle('open', devOpen);
      devTrig.classList.toggle('open', devOpen);
      devTrig.setAttribute('aria-expanded', devOpen ? 'true' : 'false');
    }
    if (tagPop && tagTrig) {
      tagPop.classList.toggle('open', tagOpen);
      tagTrig.classList.toggle('open', tagOpen);
      tagTrig.setAttribute('aria-expanded', tagOpen ? 'true' : 'false');
    }

    if (devOpen) {
      renderDeviceChecklist();
      try { $('histDevSearch')?.focus({ preventScroll: true }); } catch {}
    } else if (tagOpen) {
      renderTagChecklist();
      try { $('histTagSearch')?.focus({ preventScroll: true }); } catch {}
    }
  }

  // ---- Auto-Generated & Editable Report Title / File Name ----

  function getAppliedDeviceNames() {
    const map = getDeviceNameMap();
    return state.filterApplied.deviceIds.map((id) => map.get(id) || id);
  }

  function getEffectiveExportTitle() {
    const inputVal = $('histReportTitleInput')?.value ?? '';
    const fallbackTitle =
      state.reportTitle.activeTitle ||
      state.reportTitle.autoTitle ||
      `Historian Report - ${getActiveProjectDisplayName()}`;
    return sanitizeReportTitle(inputVal, fallbackTitle);
  }

  function syncReportTitleUi() {
    const inputEl = $('histReportTitleInput');
    const statusEl = $('histTitleStatusChip');
    const previewEl = $('histFilenamePreview');
    const rt = state.reportTitle;

    if (inputEl && document.activeElement !== inputEl && inputEl.value !== rt.draftTitle) {
      inputEl.value = rt.draftTitle;
    }

    const curDraft = (inputEl ? inputEl.value : rt.draftTitle).trim();
    const isDirty = curDraft !== rt.activeTitle.trim();
    if (statusEl) {
      if (isDirty) {
        statusEl.className = 'chip warn';
        statusEl.textContent = 'Unsaved';
      } else if (rt.isCustom) {
        statusEl.className = 'chip ok';
        statusEl.textContent = 'Saved';
      } else {
        statusEl.className = 'chip cyan';
        statusEl.textContent = 'Auto';
      }
    }

    if (previewEl) {
      const effective = sanitizeReportTitle(curDraft, rt.autoTitle || 'Historian Report');
      const baseSlug = sanitizeExportFilename(effective, 'pdf', new Date(), { includeTimestamp: false }).replace(/\.pdf$/i, '');
      previewEl.textContent = `File preview: ${baseSlug}-<timestamp>.{pdf | xlsx | csv}`;
    }
  }

  function regenerateAutoReportTitle({ force = false } = {}) {
    const rawAuto = generateAutoReportTitle({
      projectName: getActiveProjectDisplayName(),
      devices: getAppliedDeviceNames(),
      tags: state.filterApplied.tags,
      quality: state.filterApplied.quality,
      search: state.filterApplied.search,
      fromMs: state.filterApplied.fromMs,
      toMs: state.filterApplied.toMs,
    });
    const clean = sanitizeReportTitle(rawAuto, `Historian Report - ${getActiveProjectDisplayName()}`);
    state.reportTitle.autoTitle = clean;

    if (force || !state.reportTitle.isCustom) {
      state.reportTitle.activeTitle = clean;
      state.reportTitle.draftTitle = clean;
      state.reportTitle.isCustom = false;
      state.reportTitle.userTouched = false;
      const inputEl = $('histReportTitleInput');
      if (inputEl) inputEl.value = clean;
    }
    syncReportTitleUi();
  }

  function commitCustomReportTitle() {
    const inputEl = $('histReportTitleInput');
    const fallbackTitle = state.reportTitle.autoTitle || `Historian Report - ${getActiveProjectDisplayName()}`;
    const finalTitle = sanitizeReportTitle(inputEl?.value ?? '', fallbackTitle);
    state.reportTitle.activeTitle = finalTitle;
    state.reportTitle.draftTitle = finalTitle;
    state.reportTitle.isCustom = finalTitle !== state.reportTitle.autoTitle;
    state.reportTitle.userTouched = true;
    if (inputEl) inputEl.value = finalTitle;
    syncReportTitleUi();
    setStatus(
      state.reportTitle.isCustom
        ? `Custom report file name saved: "${finalTitle}"`
        : 'Report file name matches auto-generated default.',
      'ok'
    );
  }

  // ---- Recording Policy Selected Tags Picker (Config Panel) ----

  function renderSelectedTagsPicker() {
    const box = $('histSelectedTagsBox');
    const listEl = $('histSelTagsList');
    const countEl = $('histSelCount');
    if (!box || !listEl) return;

    const modeVal = $('histCfgMode')?.value || state.config.mode;
    box.style.display = modeVal === 'SELECTED' ? 'block' : 'none';
    if (countEl) countEl.textContent = String(state.selectedTagsDraft.size);
    if (modeVal !== 'SELECTED') return;

    const q = state.tagPickerSearch.trim().toLowerCase();
    const tags = (state.catalog.tags || []).filter((t) => {
      if (!q) return true;
      return t.tag.toLowerCase().includes(q) || String(t.deviceName || '').toLowerCase().includes(q);
    });

    if (tags.length === 0) {
      listEl.innerHTML = `<div style="color:var(--text-muted);font-size:11px;padding:4px;">No registered project tags match the filter.</div>`;
      return;
    }

    listEl.innerHTML = tags.map((t) => {
      const checked = state.selectedTagsDraft.has(t.tag) ? 'checked' : '';
      return `
        <label class="hist-tag-chk" title="${escapeHtml(t.tag)} (${escapeHtml(t.deviceName || t.deviceId || 'Device')})">
          <input type="checkbox" data-sel-tag="${escapeHtml(t.tag)}" ${checked} />
          <span class="num">${escapeHtml(t.tag)}</span>
        </label>
      `;
    }).join('');
  }

  function renderKpis() {
    const s = state.stats;
    if (!s) return;

    if (s.projectName) {
      const prevName = state.projectName;
      state.projectName = s.projectName;
      const projChip = $('histProjChip');
      if (projChip) projChip.textContent = s.projectName;
      if (prevName !== s.projectName && !state.reportTitle.isCustom && !state.reportTitle.userTouched) {
        regenerateAutoReportTitle({ force: true });
      }
    }

    const cfg = s.config || state.config;
    $('histKpiRows').textContent = formatNumber(s.totalSamples);
    $('histBufChip').textContent = `${formatNumber(s.bufferedRows || 0)} buf`;
    $('histKpiRollups').textContent = `1m rollups: ${formatNumber(s.totalRollups)} · Non-GOOD: ${formatNumber(s.badSamples || 0)}`;

    $('histKpiBound').textContent = `${formatNumber(s.boundTagCount)} / ${formatNumber(s.registeredTagCount)}`;
    $('histKpiModeBadge').textContent = cfg.mode || 'ALL';
    $('histKpiRegistered').textContent = `Recorded distinct: ${formatNumber(s.distinctRecordedTags)} · Devices: ${formatNumber(s.registeredDeviceCount)}`;

    $('histKpiRate').textContent = `${formatNumber(s.writesPerMinute || 0)} / min`;
    const enabledBadge = $('histKpiEnabledBadge');
    enabledBadge.textContent = cfg.enabled ? 'ACTIVE' : 'PAUSED';
    enabledBadge.className = `chip ${cfg.enabled ? 'ok' : 'warn'}`;
    $('histKpiPolicy').textContent = `Interval: ${formatNumber(cfg.intervalMs)} ms · COV: ${cfg.covDeadband}`;

    $('histKpiRetention').textContent = `${formatNumber(cfg.retentionDays)} days`;
    $('histKpiWalChip').textContent = String(s.dbStats?.journalMode || 'WAL').toUpperCase();
    const diskText = formatBytes(s.dbStats?.totalDiskBytes || 0);
    const estMb = s.storageEstimate?.estimatedMb ?? 0;
    $('histKpiDisk').textContent = `DB+WAL: ${diskText} · Est ${cfg.retentionDays}d: ${estMb} MB`;
  }

  function applyConfigToForm(cfg) {
    if (!cfg) return;
    state.config = { ...cfg };
    state.selectedTagsDraft = new Set(Array.isArray(cfg.tags) ? cfg.tags : []);
    $('histCfgEnabled').checked = cfg.enabled !== false;
    $('histCfgMode').value = cfg.mode || 'ALL';
    $('histCfgInterval').value = String(cfg.intervalMs ?? 5000);
    $('histCfgCov').value = String(cfg.covDeadband ?? 0);
    $('histCfgRetention').value = String(cfg.retentionDays ?? 90);
    renderSelectedTagsPicker();
  }

  function renderScopeAndQualitySummary() {
    const qEl = $('histQualitySummaryChips');
    const sEl = $('histScopeChips');
    const q = state.samplesResult?.qualitySummary || { total: 0, good: 0, stale: 0, bad: 0, disconnected: 0 };

    if (qEl) {
      qEl.innerHTML = `
        <span class="chip">TOTAL: ${formatNumber(q.total)}</span>
        <span class="chip ${q.good > 0 ? 'ok' : ''}">GOOD: ${formatNumber(q.good)}</span>
        <span class="chip ${q.stale > 0 ? 'warn' : ''}">STALE: ${formatNumber(q.stale)}</span>
        <span class="chip ${q.bad > 0 ? 'crit' : ''}">BAD: ${formatNumber(q.bad)}</span>
        <span class="chip ${q.disconnected > 0 ? 'crit' : ''}">DISCONNECTED: ${formatNumber(q.disconnected)}</span>
      `;
    }

    if (sEl) {
      const a = state.filterApplied;
      const devNames = getAppliedDeviceNames();
      const chips = [];
      if (devNames.length === 0) {
        chips.push('<span class="chip">Devices: All</span>');
      } else if (devNames.length === 1) {
        chips.push(`<span class="chip cyan">Device: ${escapeHtml(devNames[0])}</span>`);
      } else {
        chips.push(`<span class="chip cyan">Devices: ${devNames.length} selected</span>`);
      }

      if (a.tags.length === 1) {
        chips.push(`<span class="chip cyan">Tag: ${escapeHtml(a.tags[0])}</span>`);
      } else if (a.tags.length > 1) {
        chips.push(`<span class="chip cyan">Tags: ${a.tags.length} selected</span>`);
      }

      if (a.quality) {
        chips.push(`<span class="chip ${qualityChipClass(a.quality)}">Quality: ${escapeHtml(a.quality)}</span>`);
      }

      if (Number.isFinite(a.fromMs) || Number.isFinite(a.toMs)) {
        const fromStr = Number.isFinite(a.fromMs) ? formatLocalShortTimestamp(a.fromMs) : '...';
        const toStr = Number.isFinite(a.toMs) ? formatLocalShortTimestamp(a.toMs) : 'Now';
        chips.push(`<span class="chip">Window: ${escapeHtml(fromStr)} → ${escapeHtml(toStr)}</span>`);
      }

      if (a.search) {
        chips.push(`<span class="chip">Search: "${escapeHtml(a.search)}"</span>`);
      }

      sEl.innerHTML = chips.join('');
    }
  }

  function renderSamplesTable() {
    const tbody = $('histSamplesTbody');
    const totalChip = $('histTotalMatchChip');
    const rangeInfo = $('histPagerRangeInfo');
    const pageInfo = $('histPageInfo');
    const firstBtn = $('histFirstPageBtn');
    const prevBtn = $('histPrevPageBtn');
    const nextBtn = $('histNextPageBtn');
    const lastBtn = $('histLastPageBtn');
    if (!tbody) return;

    const { items = [], total = 0, page = 1, limit = 100, totalPages = 1 } = state.samplesResult || {};
    if (totalChip) totalChip.textContent = `${formatNumber(total)} rows`;
    if (pageInfo) pageInfo.textContent = `Page ${page} / ${totalPages}`;
    if (rangeInfo) {
      if (total === 0 || items.length === 0) {
        rangeInfo.textContent = `Showing 0–0 of ${formatNumber(total)} rows`;
      } else {
        const start = (page - 1) * limit + 1;
        const end = Math.min(total, start + items.length - 1);
        rangeInfo.textContent = `Showing ${formatNumber(start)}–${formatNumber(end)} of ${formatNumber(total)} rows`;
      }
    }
    if (firstBtn) firstBtn.disabled = page <= 1;
    if (prevBtn) prevBtn.disabled = page <= 1;
    if (nextBtn) nextBtn.disabled = page >= totalPages;
    if (lastBtn) lastBtn.disabled = page >= totalPages;

    renderScopeAndQualitySummary();

    if (items.length === 0) {
      const hasTags = (state.catalog.tags || []).length > 0;
      const msg = hasTags
        ? 'No recorded historian samples match the applied filter. Adjust devices, tags, or time window and click Apply Filter.'
        : 'No project tags are configured yet. Configure real devices and tags in Communication Setup to record history.';
      tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:20px;">${escapeHtml(msg)}</td></tr>`;
      return;
    }

    const deviceNameById = getDeviceNameMap();

    tbody.innerHTML = items.map((row) => {
      const q = String(row.quality || 'DISCONNECTED').toUpperCase();
      const qClass = qualityChipClass(q);
      const devLabel = row.deviceName || deviceNameById.get(row.deviceId) || row.deviceId || '—';
      const valNumDisplay =
        row.value === null || row.value === undefined
          ? '—'
          : typeof row.value === 'number'
            ? Number(row.value).toLocaleString(undefined, { maximumFractionDigits: 4 })
            : String(row.value);
      const unitSuffix = row.unit && valNumDisplay !== '—' ? ` ${row.unit}` : '';

      return `
        <tr>
          <td class="ts">${escapeHtml(formatTimestamp(row.tsMs))}</td>
          <td>${escapeHtml(devLabel)}</td>
          <td><code class="num">${escapeHtml(row.tagName)}</code></td>
          <td class="num-col num">${escapeHtml(valNumDisplay)}${escapeHtml(unitSuffix)}</td>
          <td><span class="chip ${qClass}">${escapeHtml(q)}</span></td>
          <td style="color:var(--text-secondary);">${escapeHtml(row.source || '—')}</td>
        </tr>
      `;
    }).join('');
  }

  function buildAppliedQueryParams({ includePagination = true, format = '', title = '' } = {}) {
    const a = state.filterApplied;
    const qs = new URLSearchParams();
    qs.set('projectId', state.projectId);
    if (a.deviceIds.length > 0) qs.set('deviceIds', a.deviceIds.join(','));
    if (a.tags.length > 0) qs.set('tags', a.tags.join(','));
    if (a.quality) qs.set('quality', a.quality);
    if (a.search) qs.set('search', a.search);
    if (Number.isFinite(a.fromMs)) qs.set('fromMs', String(a.fromMs));
    if (Number.isFinite(a.toMs)) qs.set('toMs', String(a.toMs));
    if (format) qs.set('format', format);
    if (title) qs.set('title', title);
    if (includePagination) {
      qs.set('page', String(a.page));
      qs.set('limit', String(a.limit));
    }
    return qs.toString();
  }

  async function loadSamples() {
    if (state.disposed) return;
    try {
      const data = await apiFetch(`/samples?${buildAppliedQueryParams({ includePagination: true })}`);
      if (state.disposed) return;
      state.samplesResult = {
        items: data.items || [],
        total: Number(data.total || 0),
        page: Number(data.page || 1),
        limit: Number(data.limit || state.filterApplied.limit),
        totalPages: Number(data.totalPages || 1),
        qualitySummary: data.qualitySummary || {
          total: Number(data.total || 0),
          good: 0,
          stale: 0,
          bad: 0,
          disconnected: 0,
        },
      };
      // Keep current page within bounds if retention prune reduced totalPages
      if (state.filterApplied.page > state.samplesResult.totalPages) {
        state.filterApplied.page = state.samplesResult.totalPages;
      }
      renderSamplesTable();
    } catch (err) {
      if (state.disposed || err?.name === 'AbortError') return;
      setStatus(`Failed to load samples: ${err.message}`, 'err');
    }
  }

  async function loadCatalogAndStats({ syncConfigForm = false, refreshSamples = true } = {}) {
    if (state.disposed) return;
    if (state.refreshInFlight && !syncConfigForm) {
      state.refreshQueued = true;
      return;
    }
    state.refreshInFlight = true;
    try {
      const [statsRes, tagsRes] = await Promise.all([
        apiFetch(`/stats?projectId=${encodeURIComponent(state.projectId)}`),
        apiFetch(`/tags?projectId=${encodeURIComponent(state.projectId)}`),
      ]);
      if (state.disposed) return;

      state.stats = statsRes;
      state.catalog = {
        devices: tagsRes.devices || [],
        tags: tagsRes.tags || [],
      };
      state.catalogLoaded = true;

      renderKpis();
      // Update trigger badges WITHOUT disrupting open popovers or wiping user's draft selections!
      updateDeviceTriggerLabel();
      updateTagTriggerLabel();
      if (state.openPopover === null && !state.reportTitle.autoTitle) {
        regenerateAutoReportTitle({ force: true });
      }
      if (syncConfigForm && statsRes.config) {
        applyConfigToForm(statsRes.config);
      } else if ($('histCfgMode')?.value === 'SELECTED' && document.activeElement !== $('histSelTagSearch')) {
        renderSelectedTagsPicker();
      }

      if (refreshSamples) {
        await loadSamples();
      }
    } catch (err) {
      if (state.disposed || err?.name === 'AbortError') return;
      setStatus(`Historian refresh error: ${err.message}`, 'err');
    } finally {
      state.refreshInFlight = false;
      if (state.refreshQueued && !state.disposed) {
        state.refreshQueued = false;
        scheduleRealtimeRefresh();
      }
    }
  }

  function scheduleRealtimeRefresh() {
    if (state.disposed || !state.autoRefresh) return;
    if (state.coalesceTimer) return;
    state.coalesceTimer = setTimeout(() => {
      state.coalesceTimer = null;
      if (!state.disposed && state.autoRefresh) {
        loadCatalogAndStats({ syncConfigForm: false, refreshSamples: true });
      }
    }, REALTIME_COALESCE_MS);
  }

  // ---- Real-Time SSE Connection + Smart Fallback ----

  function closeStream() {
    if (state.eventSource) {
      try {
        state.eventSource.close();
      } catch {
        // Ignore close errors.
      }
      state.eventSource = null;
    }
    state.sseConnected = false;
    updateLiveBadge();
  }

  function resetPollTimer() {
    if (state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
    if (!state.autoRefresh || state.disposed) return;
    const interval = state.sseConnected ? SSE_SAFETY_NET_MS : SSE_FALLBACK_POLL_MS;
    state.pollTimer = setInterval(() => {
      if (!state.disposed && state.autoRefresh) {
        loadCatalogAndStats({ syncConfigForm: false, refreshSamples: true });
      }
    }, interval);
  }

  function connectStream() {
    closeStream();
    if (state.disposed || !state.autoRefresh || typeof EventSource === 'undefined') {
      resetPollTimer();
      return;
    }
    try {
      const es = new EventSource(
        `${state.baseUrl}/stream?projectId=${encodeURIComponent(state.projectId)}`,
        { withCredentials: true }
      );
      state.eventSource = es;

      es.addEventListener('connected', (ev) => {
        if (state.disposed) return;
        state.sseConnected = true;
        updateLiveBadge();
        resetPollTimer();
        try {
          const data = JSON.parse(ev.data || '{}');
          if (data?.stats) {
            state.stats = data.stats;
            renderKpis();
          }
        } catch {
          // Non-fatal parse ignore.
        }
      });

      es.addEventListener('historian-change', () => {
        if (state.disposed || !state.autoRefresh) return;
        scheduleRealtimeRefresh();
      });

      es.onerror = () => {
        if (state.disposed) return;
        state.sseConnected = false;
        updateLiveBadge();
        resetPollTimer();
      };
    } catch {
      state.sseConnected = false;
      updateLiveBadge();
      resetPollTimer();
    }
  }

  // ---- Apply / Reset Dynamic Filter ----

  function applyDraftFilters() {
    showFilterError('');
    state.filterDraft.quality = $('histFilterQuality')?.value || '';
    state.filterDraft.fromLocal = $('histFilterFrom')?.value || '';
    state.filterDraft.toLocal = $('histFilterTo')?.value || '';
    state.filterDraft.search = $('histFilterSearch')?.value || '';

    const rawFrom = state.filterDraft.fromLocal.trim();
    const rawTo = state.filterDraft.toLocal.trim();
    const fromMs = rawFrom ? parseFilterTimestampMs(rawFrom) : null;
    const toMs = rawTo ? parseFilterTimestampMs(rawTo) : null;

    if ((rawFrom && fromMs === null) || (rawTo && toMs === null)) {
      showFilterError('Invalid From / To date-time value. Please choose a valid date and time.');
      return;
    }
    if (fromMs !== null && toMs !== null && fromMs > toMs) {
      showFilterError('From date/time must be earlier than or equal to To date/time.');
      return;
    }

    pruneDraftTagsForSelectedDevices();

    state.filterApplied = {
      deviceIds: [...state.filterDraft.deviceIds],
      tags: [...state.filterDraft.tags],
      quality: state.filterDraft.quality,
      fromMs,
      toMs,
      search: state.filterDraft.search.trim(),
      page: 1,
      limit: state.filterApplied.limit,
    };

    setOpenPopover(null);
    updateFilterHint();
    regenerateAutoReportTitle({ force: !state.reportTitle.isCustom });
    loadSamples();
  }

  function resetAllFilters() {
    showFilterError('');
    state.filterDraft = {
      deviceIds: new Set(),
      tags: new Set(),
      quality: '',
      fromLocal: '',
      toLocal: '',
      search: '',
    };
    state.filterApplied = {
      deviceIds: [],
      tags: [],
      quality: '',
      fromMs: null,
      toMs: null,
      search: '',
      page: 1,
      limit: state.filterApplied.limit,
    };
    state.devSearchText = '';
    state.tagSearchText = '';

    if ($('histDevSearch')) $('histDevSearch').value = '';
    if ($('histTagSearch')) $('histTagSearch').value = '';
    if ($('histFilterQuality')) $('histFilterQuality').value = '';
    if ($('histFilterFrom')) $('histFilterFrom').value = '';
    if ($('histFilterTo')) $('histFilterTo').value = '';
    if ($('histFilterSearch')) $('histFilterSearch').value = '';

    setOpenPopover(null);
    updateDeviceTriggerLabel();
    updateTagTriggerLabel();
    updateFilterHint();
    regenerateAutoReportTitle({ force: true });
    loadSamples();
  }

  // ---- Export Download Handler (PDF / Excel / CSV) ----

  function setExportButtonsBusy(busyFormat) {
    state.exportingFormat = busyFormat;
    for (const btn of pane.querySelectorAll('[data-hist-export]')) {
      const fmt = btn.getAttribute('data-hist-export');
      btn.disabled = Boolean(busyFormat);
      if (busyFormat && fmt === busyFormat) {
        btn.dataset.origLabel = btn.dataset.origLabel || btn.textContent;
        btn.textContent = `Exporting ${fmt.toUpperCase()}...`;
      } else if (btn.dataset.origLabel) {
        btn.textContent = btn.dataset.origLabel;
      }
    }
  }

  async function triggerExportDownload(format) {
    if (state.exportingFormat || state.disposed) return;

    // Warn gently if user changed filters without clicking Apply
    if (isDraftDirty()) {
      setStatus('Exporting using the currently applied filter criteria (click Apply Filter first to include unapplied changes).');
    }

    const effectiveTitle = getEffectiveExportTitle();
    const qs = buildAppliedQueryParams({
      includePagination: false,
      format,
      title: effectiveTitle,
    });
    const endpoint = `${state.baseUrl}/export.${format}?${qs}`;

    setExportButtonsBusy(format);
    try {
      const res = await fetch(endpoint, {
        credentials: 'same-origin',
        signal: state.abortController?.signal,
      });
      if (!res.ok) {
        let errMsg = `Export failed (HTTP ${res.status})`;
        try {
          const errJson = await res.json();
          if (errJson?.error) errMsg = errJson.error;
        } catch {
          // Non-JSON error body
        }
        throw new Error(errMsg);
      }

      const blob = await res.blob();
      if (state.disposed) return;

      const fallbackName = sanitizeExportFilename(effectiveTitle, format);
      const filename = extractDownloadFilename(res.headers.get('Content-Disposition'), fallbackName);

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        a.remove();
        URL.revokeObjectURL(url);
      }, 1500);

      setStatus(`Downloaded ${format.toUpperCase()}: ${filename}`, 'ok');
    } catch (err) {
      if (state.disposed || err?.name === 'AbortError') return;
      setStatus(`Export ${format.toUpperCase()} failed: ${err.message}`, 'err');
    } finally {
      if (!state.disposed) setExportButtonsBusy(null);
    }
  }

  // ---- Event Bindings ----

  $('histAutoRefreshChk')?.addEventListener('change', (e) => {
    state.autoRefresh = Boolean(e.target.checked);
    if (state.autoRefresh) {
      connectStream();
      loadCatalogAndStats({ syncConfigForm: false, refreshSamples: true });
    } else {
      closeStream();
      resetPollTimer();
    }
    updateLiveBadge();
  });

  $('histRefreshBtn')?.addEventListener('click', () => {
    setStatus('Refreshing historian telemetry...');
    loadCatalogAndStats({ syncConfigForm: false, refreshSamples: true }).then(() => {
      if (!state.disposed) setStatus('');
    });
  });

  $('histReloadCatalogBtn')?.addEventListener('click', async () => {
    setStatus('Reloading devices and tags...');
    await loadCatalogAndStats({ syncConfigForm: false, refreshSamples: false });
    if (!state.disposed) {
      if (state.openPopover === 'devices') renderDeviceChecklist();
      if (state.openPopover === 'tags') renderTagChecklist();
      setStatus(`Loaded ${state.catalog.devices.length} devices and ${state.catalog.tags.length} tags.`, 'ok');
    }
  });

  // Recording policy config panel events
  $('histCfgMode')?.addEventListener('change', () => {
    renderSelectedTagsPicker();
  });

  $('histSelTagSearch')?.addEventListener('input', (e) => {
    state.tagPickerSearch = e.target.value || '';
    renderSelectedTagsPicker();
  });

  $('histSelTagsList')?.addEventListener('change', (e) => {
    const input = e.target.closest('input[data-sel-tag]');
    if (!input) return;
    const tag = input.getAttribute('data-sel-tag');
    if (input.checked) state.selectedTagsDraft.add(tag);
    else state.selectedTagsDraft.delete(tag);
    const countEl = $('histSelCount');
    if (countEl) countEl.textContent = String(state.selectedTagsDraft.size);
  });

  $('histSelAllBtn')?.addEventListener('click', () => {
    for (const t of state.catalog.tags || []) {
      state.selectedTagsDraft.add(t.tag);
    }
    renderSelectedTagsPicker();
  });

  $('histSelNoneBtn')?.addEventListener('click', () => {
    state.selectedTagsDraft.clear();
    renderSelectedTagsPicker();
  });

  $('histSaveCfgBtn')?.addEventListener('click', async () => {
    const btn = $('histSaveCfgBtn');
    if (btn) btn.disabled = true;
    try {
      const payload = {
        projectId: state.projectId,
        enabled: $('histCfgEnabled').checked,
        mode: $('histCfgMode').value,
        intervalMs: Number($('histCfgInterval').value),
        covDeadband: Number($('histCfgCov').value),
        retentionDays: Number($('histCfgRetention').value),
        tags: [...state.selectedTagsDraft],
      };
      const res = await apiFetch('/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (state.disposed) return;
      applyConfigToForm(res.config);
      setStatus('Historian configuration saved (existing archive preserved).', 'ok');
      await loadCatalogAndStats({ syncConfigForm: false, refreshSamples: true });
    } catch (err) {
      if (!state.disposed) setStatus(`Save failed: ${err.message}`, 'err');
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  $('histPruneBtn')?.addEventListener('click', async () => {
    const days = Number($('histCfgRetention').value) || state.config.retentionDays || 90;
    const btn = $('histPruneBtn');
    if (btn) btn.disabled = true;
    try {
      const res = await apiFetch('/prune', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId: state.projectId, retentionDays: days }),
      });
      if (state.disposed) return;
      setStatus(
        `Pruned ${formatNumber(res.deletedSamples)} sample(s) and ${formatNumber(res.deletedRollups)} rollup(s) older than ${res.retentionDays}d.`,
        'ok'
      );
      await loadCatalogAndStats({ syncConfigForm: false, refreshSamples: true });
    } catch (err) {
      if (!state.disposed) setStatus(`Prune failed: ${err.message}`, 'err');
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  // Dynamic Multi-Device Popover events
  $('histDevTrigger')?.addEventListener('click', (e) => {
    e.stopPropagation();
    setOpenPopover(state.openPopover === 'devices' ? null : 'devices');
  });

  $('histDevSearch')?.addEventListener('input', (e) => {
    state.devSearchText = e.target.value || '';
    renderDeviceChecklist();
  });

  $('histDevList')?.addEventListener('change', (e) => {
    const cb = e.target.closest('input[data-hist-dev-cb]');
    if (!cb) return;
    const devId = cb.getAttribute('data-hist-dev-cb');
    if (cb.checked) state.filterDraft.deviceIds.add(devId);
    else state.filterDraft.deviceIds.delete(devId);
    pruneDraftTagsForSelectedDevices();
    updateDeviceTriggerLabel();
    updateTagTriggerLabel();
    updateFilterHint();
  });

  $('histDevSelectAllBtn')?.addEventListener('click', () => {
    for (const d of getVisibleFilteredDevices()) {
      state.filterDraft.deviceIds.add(d.id);
    }
    pruneDraftTagsForSelectedDevices();
    renderDeviceChecklist();
    updateTagTriggerLabel();
    updateFilterHint();
  });

  $('histDevClearBtn')?.addEventListener('click', () => {
    state.filterDraft.deviceIds.clear();
    pruneDraftTagsForSelectedDevices();
    renderDeviceChecklist();
    updateTagTriggerLabel();
    updateFilterHint();
  });

  // Dynamic Device-wise Multi-Tag Popover events
  $('histTagTrigger')?.addEventListener('click', (e) => {
    e.stopPropagation();
    setOpenPopover(state.openPopover === 'tags' ? null : 'tags');
  });

  $('histTagSearch')?.addEventListener('input', (e) => {
    state.tagSearchText = e.target.value || '';
    renderTagChecklist();
  });

  $('histTagList')?.addEventListener('change', (e) => {
    const cb = e.target.closest('input[data-hist-tag-cb]');
    if (!cb) return;
    const tag = cb.getAttribute('data-hist-tag-cb');
    if (cb.checked) state.filterDraft.tags.add(tag);
    else state.filterDraft.tags.delete(tag);
    updateTagTriggerLabel();
    updateFilterHint();
  });

  // Per-device All / None toggle inside Device-wise Tags popover
  $('histTagList')?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-hist-group-toggle]');
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    const targetDevId = btn.getAttribute('data-hist-group-toggle');
    const mode = btn.getAttribute('data-hist-group-mode');
    const groups = getVisibleGroupedTags();
    const grp = groups.find((g) => g.deviceId === targetDevId);
    if (!grp) return;
    for (const t of grp.tags) {
      if (mode === 'clear') state.filterDraft.tags.delete(t.tag);
      else state.filterDraft.tags.add(t.tag);
    }
    renderTagChecklist();
    updateFilterHint();
  });

  $('histTagSelectAllBtn')?.addEventListener('click', () => {
    for (const grp of getVisibleGroupedTags()) {
      for (const t of grp.tags) {
        state.filterDraft.tags.add(t.tag);
      }
    }
    renderTagChecklist();
    updateFilterHint();
  });

  $('histTagClearBtn')?.addEventListener('click', () => {
    state.filterDraft.tags.clear();
    renderTagChecklist();
    updateFilterHint();
  });

  // Outside click & Escape close popovers cleanly
  state.outsideClickHandler = (e) => {
    if (!state.openPopover) return;
    const target = e.target;
    if ($('histDevMs')?.contains(target) || $('histTagMs')?.contains(target)) return;
    setOpenPopover(null);
  };
  document.addEventListener('mousedown', state.outsideClickHandler);

  state.escapeKeyHandler = (e) => {
    if (e.key === 'Escape' && state.openPopover) {
      setOpenPopover(null);
    }
  };
  document.addEventListener('keydown', state.escapeKeyHandler);

  // Other filter inputs (draft state only — Apply commits!)
  $('histFilterQuality')?.addEventListener('change', (e) => {
    state.filterDraft.quality = e.target.value || '';
    updateFilterHint();
  });

  $('histFilterFrom')?.addEventListener('change', (e) => {
    state.filterDraft.fromLocal = e.target.value || '';
    showFilterError('');
    updateFilterHint();
  });

  $('histFilterTo')?.addEventListener('change', (e) => {
    state.filterDraft.toLocal = e.target.value || '';
    showFilterError('');
    updateFilterHint();
  });

  $('histFilterSearch')?.addEventListener('input', (e) => {
    state.filterDraft.search = e.target.value || '';
    updateFilterHint();
  });

  $('histFilterSearch')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      applyDraftFilters();
    }
  });

  $('histApplyFilterBtn')?.addEventListener('click', () => {
    applyDraftFilters();
  });

  $('histResetFilterBtn')?.addEventListener('click', () => {
    resetAllFilters();
  });

  // Report Title / File Name events
  $('histReportTitleInput')?.addEventListener('input', (e) => {
    state.reportTitle.draftTitle = e.target.value || '';
    state.reportTitle.userTouched = true;
    syncReportTitleUi();
  });

  $('histReportTitleInput')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitCustomReportTitle();
    }
  });

  $('histSaveTitleBtn')?.addEventListener('click', () => {
    commitCustomReportTitle();
  });

  $('histResetTitleBtn')?.addEventListener('click', () => {
    regenerateAutoReportTitle({ force: true });
    setStatus('Report file name reset to auto-generated default.', 'ok');
  });

  // Export PDF / Excel / CSV buttons
  $('histExportCsvBtn')?.addEventListener('click', () => triggerExportDownload('csv'));
  $('histExportXlsxBtn')?.addEventListener('click', () => triggerExportDownload('xlsx'));
  $('histExportPdfBtn')?.addEventListener('click', () => triggerExportDownload('pdf'));

  // Pagination events
  $('histFirstPageBtn')?.addEventListener('click', () => {
    if (state.filterApplied.page > 1) {
      state.filterApplied.page = 1;
      loadSamples();
    }
  });

  $('histPrevPageBtn')?.addEventListener('click', () => {
    if (state.filterApplied.page > 1) {
      state.filterApplied.page -= 1;
      loadSamples();
    }
  });

  $('histNextPageBtn')?.addEventListener('click', () => {
    if (state.filterApplied.page < (state.samplesResult?.totalPages || 1)) {
      state.filterApplied.page += 1;
      loadSamples();
    }
  });

  $('histLastPageBtn')?.addEventListener('click', () => {
    const last = state.samplesResult?.totalPages || 1;
    if (state.filterApplied.page < last) {
      state.filterApplied.page = last;
      loadSamples();
    }
  });

  $('histPageSizeSelect')?.addEventListener('change', (e) => {
    state.filterApplied.limit = Number(e.target.value) || 100;
    state.filterApplied.page = 1;
    loadSamples();
  });

  // Initial load + connect real-time SSE stream
  regenerateAutoReportTitle({ force: true });
  await loadCatalogAndStats({ syncConfigForm: true, refreshSamples: true });
  if (!state.disposed) {
    connectStream();
  }
}
