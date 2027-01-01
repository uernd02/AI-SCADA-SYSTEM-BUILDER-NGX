// High-scale ISA-18.2 Alarms UI module.
// Strictly uses CSS variables from /css/tokens.css and classes from /css/workstation.css.
// Self-contained: zero imports from /js/store.js, zero external deps, zero emojis, zero dummy devices/tags.

import {
  generateAutoReportTitle,
  REPORT_FORMATS,
  sanitizeReportTitle,
} from './reportDomain.js';
import {
  BUILTIN_ALARM_CLASSES_UI,
  renderAddAlarmClassModalBodyHtml,
  renderAlarmClassChip,
  renderAlarmClassOptionsHtml,
  renderAlarmTypeChip,
  renderAlarmTypeOptionsHtml,
  renderPriorityChip,
} from './presentation/alarmTaxonomyUi.js';
import {
  getDefaultManualReportColumns,
  REPORT_FIELD_CATALOG,
  renderDynamicPreviewHeaderHtml,
  renderDynamicPreviewRowsHtml,
  renderDynamicReportPanelHtml,
} from './presentation/dynamicReportUi.js';

const paneStates = new WeakMap();
const NUMERIC_TYPES = new Set(['uint16', 'int16', 'uint32', 'int32', 'float32', 'float64', 'number']);
const ORDERED_OPS = new Set(['>', '>=', '<', '<=']);
const SSE_SAFETY_NET_MS = 10000;
const SSE_RECONNECT_FALLBACK_MS = 3000;

const CHEVRON_DOWN_SVG =
  '<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">' +
  '<polyline points="3.2,5.8 8,10.8 12.8,5.8"/>' +
  '</svg>';

function escHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDateTime(tsMs) {
  if (!Number.isFinite(Number(tsMs)) || Number(tsMs) <= 0) return '—';
  const d = new Date(Number(tsMs));
  return `${d.toLocaleDateString([], { month: '2-digit', day: '2-digit' })} ${d.toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' })}`;
}

function formatFilterTimestamp(tsMs) {
  const n = Number(tsMs);
  if (!Number.isFinite(n) || n <= 0) return '';
  const d = new Date(n);
  const pad = (v) => String(v).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatDuration(startMs, endMs) {
  if (!Number.isFinite(Number(startMs))) return '—';
  const end = Number.isFinite(Number(endMs)) && Number(endMs) > 0 ? Number(endMs) : Date.now();
  const diffSec = Math.max(0, Math.floor((end - Number(startMs)) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  if (mins < 60) return `${mins}m ${secs}s`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ${mins % 60}m`;
}

function formatRemaining(untilMs) {
  if (!Number.isFinite(Number(untilMs))) return '';
  const diffMin = Math.max(0, Math.ceil((Number(untilMs) - Date.now()) / 60000));
  if (diffMin < 60) return `${diffMin}m left`;
  return `${Math.floor(diffMin / 60)}h ${diffMin % 60}m left`;
}

function formatLiveVal(val) {
  if (val === null || val === undefined || val === '') return '—';
  if (typeof val === 'boolean') return val ? 'TRUE' : 'FALSE';
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return '—';
    return Number.isInteger(val) ? String(val) : Number(val.toFixed(4)).toString();
  }
  return String(val);
}

function parseDateTimeLocalToMs(raw) {
  const str = String(raw || '').trim();
  if (!str) return null;
  const ms = new Date(str).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function resolveExportFormat(fmt) {
  const clean = String(fmt || '').trim().toLowerCase();
  if (Array.isArray(REPORT_FORMATS)) {
    return REPORT_FORMATS.includes(clean) ? clean : 'csv';
  }
  if (REPORT_FORMATS instanceof Set) {
    return REPORT_FORMATS.has(clean) ? clean : 'csv';
  }
  if (REPORT_FORMATS && typeof REPORT_FORMATS === 'object') {
    const vals = Object.values(REPORT_FORMATS).map((v) => String(v || '').toLowerCase());
    if (vals.includes(clean)) return clean;
    const upper = clean.toUpperCase();
    if (typeof REPORT_FORMATS[upper] === 'string') return REPORT_FORMATS[upper].toLowerCase();
  }
  return clean === 'xlsx' || clean === 'pdf' ? clean : 'csv';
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

function severityChip(sev) {
  return renderPriorityChip(sev);
}

function stateChip(state, shelvedUntilMs) {
  const s = String(state || '').toUpperCase();
  if (s === 'ACTIVE_UNACK') {
    return '<span class="chip crit unack-flash"><span class="sdot crit"></span>ACTIVE UNACK</span>';
  }
  if (s === 'ACTIVE_ACK') {
    return '<span class="chip ack-steady">ACTIVE ACK</span>';
  }
  if (s === 'SHELVED') {
    const rem = formatRemaining(shelvedUntilMs);
    return `<span class="chip warn">SHELVED${rem ? ` · ${escHtml(rem)}` : ''}</span>`;
  }
  if (s === 'CLEARED') {
    return '<span class="chip ok">CLEARED</span>';
  }
  return `<span class="chip">${escHtml(s || 'UNKNOWN')}</span>`;
}

function ensureScopedStyles(pane) {
  if (pane.querySelector('style[data-alm-style]')) return;
  const style = document.createElement('style');
  style.setAttribute('data-alm-style', '1');
  style.textContent = `
    .alm-root { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
    .alm-summary-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      padding: 8px 10px;
      border-radius: var(--radius-xs);
      border: 1px solid var(--border-subtle);
      background: var(--bg-elevated);
    }
    .alm-summary-bar.has-crit {
      border-color: var(--alarm-crit-border);
      background: var(--alarm-crit-bg);
    }
    .alm-summary-bar.has-warn {
      border-color: var(--status-warn-border);
      background: var(--status-warn-bg);
    }
    .alm-summary-chips { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .alm-live-controls { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .alm-live-badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      height: 26px;
      padding: 0 9px;
      border-radius: var(--radius-xs);
      border: 1px solid var(--border-subtle);
      background: var(--bg-panel);
      color: var(--text-secondary);
      font-family: var(--font-mono);
      font-size: 10.5px;
      font-weight: 700;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      white-space: nowrap;
      user-select: none;
    }
    .alm-live-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: var(--text-muted);
      flex-shrink: 0;
    }
    .alm-live-badge.live {
      background: var(--status-ok-bg);
      border-color: var(--status-ok-border);
      color: var(--status-ok);
    }
    .alm-live-badge.live .alm-live-dot {
      background: var(--status-ok);
      box-shadow: 0 0 0 2px rgba(31, 122, 62, 0.22);
    }
    .alm-live-badge.reconnecting {
      background: var(--status-warn-bg);
      border-color: var(--status-warn-border);
      color: var(--status-warn);
    }
    .alm-live-badge.reconnecting .alm-live-dot {
      background: var(--status-warn);
    }
    .alm-live-badge.paused {
      background: var(--bg-rail);
      border-color: var(--border-strong);
      color: var(--text-secondary);
    }
    .alm-live-badge.paused .alm-live-dot {
      background: var(--text-muted);
    }

    .alm-comment-bar {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
      padding: 8px 10px;
      background: var(--bg-elevated);
      border-bottom: 1px solid var(--border-hairline);
    }
    .alm-comment-input { flex: 1 1 280px; min-width: 200px; height: 28px; }
    .alm-toolbar {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
      padding: 8px 10px;
      background: var(--bg-elevated);
      border-bottom: 1px solid var(--border-hairline);
    }
    .alm-search { flex: 1 1 180px; min-width: 140px; max-width: 280px; height: 27px; }
    .alm-form-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 8px;
      align-items: end;
    }
    @media (max-width: 1020px) {
      .alm-form-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    }
    @media (max-width: 640px) {
      .alm-form-grid { grid-template-columns: minmax(0, 1fr); }
    }
    .alm-field { min-width: 0; }
    .alm-field label {
      display: block;
      font-size: 10px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--text-muted);
      margin-bottom: 3px;
    }
    .alm-field .tb-select, .alm-field .input { width: 100%; max-width: none; height: 28px; }
    .alm-field .input.has-error {
      border-color: var(--alarm-crit);
      background: var(--alarm-crit-bg);
    }
    .alm-form-foot {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      margin-top: 10px;
      padding-top: 8px;
      border-top: 1px solid var(--border-hairline);
    }
    .alm-pager {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      padding: 7px 10px;
      background: var(--bg-elevated);
      border-top: 1px solid var(--border-hairline);
      font-size: 11px;
      color: var(--text-secondary);
    }
    .alm-pager-btns { display: flex; align-items: center; gap: 6px; }
    .alm-feedback {
      padding: 6px 10px;
      border-radius: var(--radius-xs);
      font-size: 11.5px;
      display: none;
    }
    .alm-feedback.ok { display: block; color: var(--status-ok); background: var(--status-ok-bg); border: 1px solid var(--status-ok-border); }
    .alm-feedback.err { display: block; color: var(--alarm-crit); background: var(--alarm-crit-bg); border: 1px solid var(--alarm-crit-border); }
    .alm-empty { padding: 22px 14px; text-align: center; color: var(--text-muted); font-size: 12px; }
    .alm-tab-pane { display: none; }
    .alm-tab-pane.active { display: flex; flex-direction: column; gap: 10px; }
    .alm-act-row { display: inline-flex; align-items: center; gap: 4px; flex-wrap: wrap; justify-content: flex-end; }
    .alm-audit-note { font-size: 10.5px; color: var(--text-secondary); max-width: 240px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .alm-check-label { display: inline-flex; align-items: center; gap: 6px; font-size: 11.5px; color: var(--text-primary); cursor: pointer; }
    .alm-chip-info {
      color: var(--flow-cyan-muted, #1d4ed8);
      background: rgba(37, 99, 235, 0.12);
      border-color: rgba(37, 99, 235, 0.35);
    }
    .alm-chip-purple {
      color: #6d28d9;
      background: rgba(124, 58, 237, 0.12);
      border-color: rgba(124, 58, 237, 0.35);
    }
    .alm-class-input-row {
      display: flex;
      align-items: stretch;
      gap: 4px;
    }
    .alm-class-input-row .tb-select {
      flex: 1 1 auto;
      min-width: 0;
    }
    .alm-class-add-btn {
      flex: 0 0 28px;
      width: 28px;
      height: 28px;
      padding: 0;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 15px;
      font-weight: 700;
      line-height: 1;
    }
    .alm-modal-backdrop {
      position: fixed;
      inset: 0;
      z-index: 120;
      background: rgba(15, 23, 42, 0.48);
      display: none;
      align-items: center;
      justify-content: center;
      padding: 16px;
    }
    .alm-modal-backdrop.open { display: flex; }
    .alm-modal {
      width: 100%;
      max-width: 480px;
      background: var(--bg-elevated);
      border: 1px solid var(--border-strong);
      border-radius: var(--radius-xs);
      box-shadow: 0 18px 40px rgba(15, 23, 42, 0.28);
      overflow: hidden;
      display: flex;
      flex-direction: column;
    }
    .alm-modal-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 10px 12px;
      background: var(--bg-rail);
      border-bottom: 1px solid var(--border-subtle);
    }
    .alm-modal-body {
      padding: 12px;
    }
    .alm-feedback.show { display: block; }
    .alm-dyn-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      padding: 7px 10px;
      background: var(--bg-elevated);
      border-bottom: 1px solid var(--border-hairline);
    }
    .alm-dyn-panel {
      padding: 10px;
      background: var(--bg-panel, var(--bg-elevated));
      border-bottom: 1px solid var(--border-subtle);
    }
    .alm-dyn-tpl-row {
      display: flex;
      align-items: flex-end;
      gap: 8px;
      flex-wrap: wrap;
    }
    .alm-dyn-subhead {
      font-size: 10px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--text-muted);
      margin-bottom: 5px;
    }
    .alm-dyn-fields {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
    }
    .alm-dyn-pill {
      padding: 3px 8px;
      border-radius: var(--radius-xs);
      border: 1px solid var(--border-strong);
      background: var(--bg-input);
      color: var(--text-secondary);
      font-size: 11px;
      font-weight: 500;
      cursor: pointer;
    }
    .alm-dyn-pill:hover {
      border-color: var(--border-focus);
      color: var(--text-primary);
    }
    .alm-dyn-pill.active {
      background: rgba(37, 99, 235, 0.12);
      border-color: var(--flow-cyan, #2563eb);
      color: var(--flow-cyan-muted, #1d4ed8);
      font-weight: 600;
    }
    .alm-dyn-blank-row {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
      margin-top: 8px;
    }
    .alm-dyn-col-table td, .alm-dyn-col-table th { vertical-align: middle; }

    /* Industrial Multi-Select Popover */
    .alm-ms { position: relative; width: 100%; }
    .alm-ms-trigger {
      width: 100%;
      height: 28px;
      padding: 0 8px;
      border-radius: var(--radius-xs);
      border: 1px solid var(--border-strong);
      background: var(--bg-input);
      color: var(--text-primary);
      font-family: var(--font-sans);
      font-size: 11.5px;
      font-weight: 500;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      cursor: pointer;
      text-align: left;
    }
    .alm-ms-trigger:hover { border-color: var(--border-focus); background: #fafcff; }
    .alm-ms-trigger.open {
      border-color: var(--border-focus);
      box-shadow: 0 0 0 2px rgba(51, 102, 170, 0.18);
    }
    .alm-ms-trigger.has-sel {
      border-color: var(--flow-cyan);
      background: #f5f9fe;
      font-weight: 600;
      color: var(--flow-cyan-muted);
    }
    .alm-ms-trigger-text {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      min-width: 0;
      flex: 1 1 auto;
    }
    .alm-ms-popover {
      position: absolute;
      top: calc(100% + 2px);
      left: 0;
      z-index: 45;
      min-width: 270px;
      width: 100%;
      max-width: 390px;
      background: var(--bg-elevated);
      border: 1px solid var(--border-strong);
      border-radius: var(--radius-xs);
      box-shadow: 0 8px 24px rgba(27, 34, 44, 0.18);
      display: none;
      flex-direction: column;
    }
    .alm-ms-popover.open { display: flex; }
    .alm-ms-pop-head {
      padding: 6px;
      background: var(--bg-rail);
      border-bottom: 1px solid var(--border-hairline);
      display: flex;
      flex-direction: column;
      gap: 5px;
    }
    .alm-ms-search {
      width: 100%;
      height: 25px;
      font-size: 11px;
    }
    .alm-ms-actions {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
    }
    .alm-ms-act-btns { display: inline-flex; align-items: center; gap: 4px; }
    .alm-ms-count {
      font-family: var(--font-mono);
      font-size: 10px;
      font-weight: 700;
      color: var(--text-muted);
      white-space: nowrap;
    }
    .alm-ms-list {
      max-height: 235px;
      overflow-y: auto;
      padding: 3px 0;
    }
    .alm-ms-group-head {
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
    .alm-ms-group-head:first-child { border-top: none; }
    .alm-ms-group-cnt {
      font-family: var(--font-mono);
      font-size: 9.5px;
      color: var(--text-muted);
    }
    .alm-ms-item {
      display: flex;
      align-items: center;
      gap: 7px;
      padding: 5px 9px;
      font-size: 11.5px;
      color: var(--text-primary);
      cursor: pointer;
      user-select: none;
    }
    .alm-ms-item:hover { background: var(--bg-hover); }
    .alm-ms-item input[type="checkbox"] { margin: 0; flex-shrink: 0; }
    .alm-ms-item-main {
      min-width: 0;
      flex: 1 1 auto;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .alm-ms-item-meta {
      font-family: var(--font-mono);
      font-size: 10px;
      color: var(--text-muted);
      flex-shrink: 0;
      white-space: nowrap;
    }
    .alm-ms-empty {
      padding: 12px 10px;
      text-align: center;
      font-size: 11px;
      color: var(--text-muted);
    }

    /* Alarm History Report Filter & Title Bars */
    .alm-filter-err {
      display: none;
      margin-top: 8px;
      padding: 6px 9px;
      border-radius: var(--radius-xs);
      border: 1px solid var(--alarm-crit-border);
      background: var(--alarm-crit-bg);
      color: var(--alarm-crit);
      font-size: 11px;
      font-weight: 600;
    }
    .alm-filter-err.show { display: block; }
    .alm-filter-hint {
      font-size: 11px;
      color: var(--text-muted);
    }
    .alm-filter-hint.dirty {
      color: var(--status-warn);
      font-weight: 600;
    }
    .alm-export-btns {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      flex-wrap: wrap;
    }
    .alm-report-title-bar {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
      padding: 8px 10px;
      background: var(--bg-rail);
      border-bottom: 1px solid var(--border-hairline);
    }
    .alm-report-title-label {
      font-size: 10px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--text-secondary);
      white-space: nowrap;
    }
    .alm-report-title-input {
      flex: 1 1 320px;
      min-width: 210px;
      height: 28px;
      font-weight: 600;
    }
    .alm-report-summary-strip {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      padding: 7px 10px;
      background: var(--bg-panel);
      border-bottom: 1px solid var(--border-hairline);
    }
    .alm-report-chips {
      display: flex;
      align-items: center;
      gap: 5px;
      flex-wrap: wrap;
    }
  `;
  pane.appendChild(style);
}

/**
 * Clean up active timers, SSE stream, listeners, and requests for the Alarms pane.
 *
 * @param {HTMLElement} pane
 */
export function unmountModule(pane) {
  if (!pane) return;
  const st = paneStates.get(pane);
  if (!st) return;
  st.mounted = false;
  if (st.eventSource) {
    try {
      st.eventSource.close();
    } catch {
      // Ignore EventSource close errors
    }
    st.eventSource = null;
  }
  if (st.timer) {
    clearInterval(st.timer);
    st.timer = null;
  }
  if (st.debounceTimer) {
    clearTimeout(st.debounceTimer);
    st.debounceTimer = null;
  }
  if (st.abortController) {
    try {
      st.abortController.abort();
    } catch {
      // Ignore abort errors
    }
    st.abortController = null;
  }
  if (st.externalMutationHandler && typeof window !== 'undefined') {
    window.removeEventListener('ngx-alarms-mutated', st.externalMutationHandler);
    st.externalMutationHandler = null;
  }
  if (st.docClickHandler && typeof document !== 'undefined') {
    document.removeEventListener('click', st.docClickHandler);
    st.docClickHandler = null;
  }
  if (st.docKeyHandler && typeof document !== 'undefined') {
    document.removeEventListener('keydown', st.docKeyHandler);
    st.docKeyHandler = null;
  }
  paneStates.delete(pane);
}

/**
 * Render and mount the ISA-18.2 Alarms module inside the workstation pane.
 *
 * @param {HTMLElement} pane
 * @param {Record<string, any>} ctx
 */
export async function renderModule(pane, ctx = {}) {
  if (!pane) return;
  unmountModule(pane);

  const projectId = String(ctx?.projectId || '').trim();
  const projectName = String(ctx?.projectName || '').trim();
  const apiBase = String(ctx?.apiBase || '/api/modules/alarms').replace(/\/$/, '');
  const actor = String(ctx?.actor || ctx?.role || 'operator');

  const state = {
    mounted: true,
    projectId,
    projectName,
    apiBase,
    actor,
    activeTab: 'active', // 'active' | 'rules' | 'history'
    livePaused: false,
    sseStatus: 'reconnecting', // 'live' | 'reconnecting' | 'paused'
    sseEverOpened: false,
    eventSource: null,
    timer: null,
    debounceTimer: null,
    abortController: null,
    refreshInFlight: false,
    refreshQueued: false,
    refreshQueuedForceRules: false,
    summary: null,
    entitlementEnforced: false,
    projectTagsLoaded: false,
    projectDevices: [],
    projectTags: [],
    alarmClasses: BUILTIN_ALARM_CLASSES_UI.map((c) => ({ ...c })),
    classModalOpen: false,
    classModalBusy: false,
    classModalError: '',
    reportMode: 'auto', // 'auto' | 'manual'
    reportColumns: getDefaultManualReportColumns(),
    reportTemplates: [],
    selectedReportTemplateId: '',
    reportTemplateNameInput: '',
    reportDesignerError: '',
    reportDesignerBusy: false,
    editingRuleId: null,
    selectedRuleIds: new Set(),
    activeQuery: { q: '', severity: '', alarmType: '', alarmClass: '', page: 1, limit: 50 },
    rulesQuery: { q: '', severity: '', alarmType: '', alarmClass: '', enabled: '', page: 1, limit: 100 },
    historyDraft: {
      deviceIds: new Set(),
      tags: new Set(),
      fromLocal: '',
      toLocal: '',
      q: '',
      severity: '',
      alarmType: '',
      alarmClass: '',
      state: 'history',
      limit: 50,
    },
    historyApplied: {
      deviceIds: [],
      tags: [],
      fromMs: null,
      toMs: null,
      q: '',
      severity: '',
      alarmType: '',
      alarmClass: '',
      state: 'history',
      page: 1,
      limit: 50,
    },
    historyReportTitle: {
      autoTitle: '',
      activeTitle: '',
      draftTitle: '',
      isCustom: false,
      userTouched: false,
    },
    openPopover: null, // 'devices' | 'tags' | null
    devSearchText: '',
    tagSearchText: '',
    exportingFormat: null,
    lastActiveData: null,
    lastRulesData: null,
    lastHistoryData: null,
  };
  paneStates.set(pane, state);

  pane.innerHTML = '';
  ensureScopedStyles(pane);

  const root = document.createElement('div');
  root.className = 'alm-root';
  root.innerHTML = `
    <div class="view-header">
      <div>
        <div class="view-title">
          <span>ISA-18.2 Alarms</span>
          <span class="chip" data-alm-proj-chip>${escHtml(projectName || projectId || 'No Project')}</span>
        </div>
        <div class="view-sub">Real-time on-delay alarm evaluation, audited Ack/Shelve, alarm authoring, and exportable history reports</div>
      </div>
      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
        <div class="seg-group" role="tablist" aria-label="Alarm views">
          <button type="button" class="seg-btn active" data-alm-tab="active">Active Triggered (<span data-alm-tab-active-cnt>0</span>)</button>
          <button type="button" class="seg-btn" data-alm-tab="rules">Alarms (<span data-alm-tab-rules-cnt>0</span>)</button>
          <button type="button" class="seg-btn" data-alm-tab="history">Alarm History (<span data-alm-tab-hist-cnt>0</span>)</button>
        </div>
        <div class="alm-live-controls">
          <span class="alm-live-badge reconnecting" data-alm-live-badge title="Real-time SSE alarm stream status">
            <span class="alm-live-dot" aria-hidden="true"></span>
            <span data-alm-live-text>RECONNECTING</span>
          </span>
          <button type="button" class="btn sm" data-alm-live-toggle>Pause Live</button>
          <button type="button" class="btn sm" data-alm-refresh>Refresh</button>
        </div>
      </div>
    </div>

    <div class="alm-summary-bar" data-alm-summary-bar>
      <div class="alm-summary-chips" data-alm-summary-chips>
        <span class="chip">Loading ISA-18.2 alarm summary…</span>
      </div>
      <span class="chip" data-alm-rules-chip>0 / 0 rules enabled</span>
    </div>

    <div class="alm-feedback" data-alm-feedback></div>

    <!-- TAB 1: ACTIVE TRIGGERED ALARMS -->
    <div class="alm-tab-pane active" data-alm-pane="active">
      <section class="panel">
        <div class="panel-head">
          <span class="pane-title">Active &amp; Shelved Alarms</span>
          <span class="chip" data-alm-active-range>Showing 0–0 of 0</span>
        </div>
        <div class="alm-comment-bar">
          <span class="chip warn">ISA-18.2 Audit Comment Required</span>
          <input type="text" class="input alm-comment-input" data-alm-comment placeholder="Enter mandatory operator audit comment before clicking Ack or Shelve…" />
        </div>
        <div class="alm-toolbar">
          <input type="search" class="input alm-search" data-alm-act-q placeholder="Search alarm name, tag, device…" />
          <select class="tb-select" data-alm-act-sev aria-label="Filter priority">
            <option value="">All Priorities</option>
            <option value="critical">Critical</option>
            <option value="high">High</option>
            <option value="medium">Medium</option>
            <option value="low">Low</option>
          </select>
          <select class="tb-select" data-alm-act-type aria-label="Filter alarm type">
            ${renderAlarmTypeOptionsHtml('', { includeAllLabel: 'All Types' })}
          </select>
          <select class="tb-select" data-alm-act-class aria-label="Filter alarm class">
            ${renderAlarmClassOptionsHtml(BUILTIN_ALARM_CLASSES_UI, '', { includeAllLabel: 'All Classes' })}
          </select>
        </div>
        <div class="table-wrap">
          <table class="data-table compact">
            <thead>
              <tr>
                <th>Priority</th>
                <th>Type</th>
                <th>Class</th>
                <th>State</th>
                <th>Alarm Name</th>
                <th>Tag Name</th>
                <th>Device</th>
                <th class="num-col">Live / Trigger</th>
                <th>Condition</th>
                <th>Raised</th>
                <th>Audit</th>
                <th style="text-align:right;">ISA-18.2 Actions</th>
              </tr>
            </thead>
            <tbody data-alm-act-body>
              <tr><td colspan="12"><div class="alm-empty">Loading active alarms…</div></td></tr>
            </tbody>
          </table>
        </div>
        <div class="alm-pager">
          <span data-alm-act-pager-info>Showing 0–0 of 0</span>
          <div class="alm-pager-btns">
            <button type="button" class="btn sm" data-alm-act-prev disabled>Prev</button>
            <span class="num" data-alm-act-page>Page 1 / 1</span>
            <button type="button" class="btn sm" data-alm-act-next disabled>Next</button>
          </div>
        </div>
      </section>
    </div>

    <!-- TAB 2: ALARM CONFIGURATION -->
    <div class="alm-tab-pane" data-alm-pane="rules">
      <section class="panel">
        <div class="panel-head">
          <span class="pane-title" data-alm-form-title>Author Alarm (Draft by Default)</span>
          <button type="button" class="btn sm" data-alm-reload-tags>Reload Project Tags</button>
        </div>
        <div class="panel-body">
          <form data-alm-rule-form>
            <div class="alm-form-grid">
              <div class="alm-field">
                <label>Alarm Name</label>
                <input type="text" class="input" data-alm-f-name placeholder="e.g. Chiller Supply High Temp" />
              </div>
              <div class="alm-field">
                <label>Alarm Type</label>
                <select class="tb-select" data-alm-f-type>
                  ${renderAlarmTypeOptionsHtml('analog')}
                </select>
              </div>
              <div class="alm-field">
                <label>Alarm Class</label>
                <div class="alm-class-input-row">
                  <select class="tb-select" data-alm-f-class>
                    ${renderAlarmClassOptionsHtml(BUILTIN_ALARM_CLASSES_UI, 'error')}
                  </select>
                  <button type="button" class="btn sm alm-class-add-btn" data-alm-open-add-class title="Add or manage custom Alarm Classes" aria-label="Add custom alarm class">+</button>
                </div>
              </div>
              <div class="alm-field">
                <label>Priority</label>
                <select class="tb-select" data-alm-f-sev>
                  <option value="critical">Critical</option>
                  <option value="high" selected>High</option>
                  <option value="medium">Medium</option>
                  <option value="low">Low</option>
                </select>
              </div>
              <div class="alm-field">
                <label>Device</label>
                <select class="tb-select" data-alm-f-device>
                  <option value="">All Project Devices</option>
                </select>
              </div>
              <div class="alm-field">
                <label>Registered Tag (Exact Match)</label>
                <select class="tb-select" data-alm-f-tag required>
                  <option value="">Select registered tag…</option>
                </select>
              </div>
              <div class="alm-field">
                <label>Operator</label>
                <select class="tb-select" data-alm-f-op>
                  <option value=">">&gt; (Greater Than)</option>
                  <option value=">=">&gt;= (Greater or Equal)</option>
                  <option value="<">&lt; (Less Than)</option>
                  <option value="<=">&lt;= (Less or Equal)</option>
                  <option value="==">== (Equals)</option>
                  <option value="!=">!= (Not Equals)</option>
                </select>
              </div>
              <div class="alm-field">
                <label>Threshold</label>
                <input type="text" class="input num" data-alm-f-threshold placeholder="e.g. 85 or true" required />
              </div>
              <div class="alm-field">
                <label>On-Delay (Seconds)</label>
                <input type="number" step="any" min="0" class="input num" data-alm-f-delay value="0" />
              </div>
            </div>
            <div class="alm-form-foot">
              <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap;">
                <label class="alm-check-label">
                  <input type="checkbox" data-alm-f-ack checked />
                  <span>Acknowledge Required (ISA-18.2)</span>
                </label>
                <span style="font-size:11px;color:var(--text-muted);" data-alm-tag-hint>Select a tag to see data type &amp; unit.</span>
              </div>
              <div style="display:flex;align-items:center;gap:6px;">
                <button type="button" class="btn" data-alm-f-cancel style="display:none;">Cancel Edit</button>
                <button type="submit" class="btn primary" data-alm-f-submit>Create Alarm (Draft)</button>
              </div>
            </div>
          </form>
        </div>
      </section>

      <section class="panel">
        <div class="panel-head">
          <span class="pane-title">Configured Alarms</span>
          <span class="chip" data-alm-rules-range>Showing 0–0 of 0 alarms</span>
        </div>
        <div class="alm-toolbar">
          <input type="search" class="input alm-search" data-alm-rl-q placeholder="Search alarm name or tag…" />
          <select class="tb-select" data-alm-rl-sev aria-label="Filter priority">
            <option value="">All Priorities</option>
            <option value="critical">Critical</option>
            <option value="high">High</option>
            <option value="medium">Medium</option>
            <option value="low">Low</option>
          </select>
          <select class="tb-select" data-alm-rl-type aria-label="Filter alarm type">
            ${renderAlarmTypeOptionsHtml('', { includeAllLabel: 'All Types' })}
          </select>
          <select class="tb-select" data-alm-rl-class aria-label="Filter alarm class">
            ${renderAlarmClassOptionsHtml(BUILTIN_ALARM_CLASSES_UI, '', { includeAllLabel: 'All Classes' })}
          </select>
          <select class="tb-select" data-alm-rl-enabled>
            <option value="">All Status</option>
            <option value="1">Enabled Only</option>
            <option value="0">Draft / Disabled</option>
          </select>
          <button type="button" class="btn ok sm" data-alm-bulk-enable disabled>Bulk Enable</button>
          <button type="button" class="btn warn sm" data-alm-bulk-disable disabled>Bulk Disable</button>
        </div>
        <div class="table-wrap">
          <table class="data-table compact">
            <thead>
              <tr>
                <th style="width:28px;text-align:center;"><input type="checkbox" data-alm-select-all aria-label="Select all visible alarms" /></th>
                <th>Status</th>
                <th>Priority</th>
                <th>Type</th>
                <th>Class</th>
                <th>Alarm Name</th>
                <th>Tag Name</th>
                <th>Condition</th>
                <th class="num-col">On-Delay</th>
                <th>Ack Req</th>
                <th style="text-align:right;">Actions</th>
              </tr>
            </thead>
            <tbody data-alm-rl-body>
              <tr><td colspan="11"><div class="alm-empty">Loading alarms…</div></td></tr>
            </tbody>
          </table>
        </div>
        <div class="alm-pager">
          <span data-alm-rl-pager-info>Showing 0–0 of 0 alarms</span>
          <div class="alm-pager-btns">
            <button type="button" class="btn sm" data-alm-rl-prev disabled>Prev</button>
            <span class="num" data-alm-rl-page>Page 1 / 1</span>
            <button type="button" class="btn sm" data-alm-rl-next disabled>Next</button>
          </div>
        </div>
      </section>
    </div>

    <!-- TAB 3: ALARM HISTORY & EXPORTABLE REPORTS -->
    <div class="alm-tab-pane" data-alm-pane="history">
      <!-- Report Filter Panel -->
      <section class="panel">
        <div class="panel-head">
          <span class="pane-title">Report Filter Criteria</span>
          <button type="button" class="btn sm" data-alm-h-reload-tags>Reload Devices &amp; Tags</button>
        </div>
        <div class="panel-body">
          <div class="alm-form-grid">
            <!-- Multi-Select Devices -->
            <div class="alm-field">
              <label>Devices (Single or Multiple)</label>
              <div class="alm-ms" data-alm-ms="devices">
                <button type="button" class="alm-ms-trigger" data-alm-h-dev-trigger aria-haspopup="listbox" aria-expanded="false">
                  <span class="alm-ms-trigger-text" data-alm-h-dev-label>All Devices</span>
                  ${CHEVRON_DOWN_SVG}
                </button>
                <div class="alm-ms-popover" data-alm-h-dev-popover role="listbox" aria-multiselectable="true">
                  <div class="alm-ms-pop-head">
                    <input type="search" class="input alm-ms-search" data-alm-h-dev-search placeholder="Filter devices…" />
                    <div class="alm-ms-actions">
                      <div class="alm-ms-act-btns">
                        <button type="button" class="btn sm" data-alm-h-dev-all>Select All</button>
                        <button type="button" class="btn sm" data-alm-h-dev-clear>Clear</button>
                      </div>
                      <span class="alm-ms-count" data-alm-h-dev-count>0 selected</span>
                    </div>
                  </div>
                  <div class="alm-ms-list" data-alm-h-dev-list>
                    <div class="alm-ms-empty">Loading project devices…</div>
                  </div>
                </div>
              </div>
            </div>

            <!-- Multi-Select Device-wise Tags -->
            <div class="alm-field">
              <label>Device-wise Tags (Single or Multiple)</label>
              <div class="alm-ms" data-alm-ms="tags">
                <button type="button" class="alm-ms-trigger" data-alm-h-tag-trigger aria-haspopup="listbox" aria-expanded="false">
                  <span class="alm-ms-trigger-text" data-alm-h-tag-label>All Tags</span>
                  ${CHEVRON_DOWN_SVG}
                </button>
                <div class="alm-ms-popover" data-alm-h-tag-popover role="listbox" aria-multiselectable="true">
                  <div class="alm-ms-pop-head">
                    <input type="search" class="input alm-ms-search" data-alm-h-tag-search placeholder="Filter tags or devices…" />
                    <div class="alm-ms-actions">
                      <div class="alm-ms-act-btns">
                        <button type="button" class="btn sm" data-alm-h-tag-all>Select All</button>
                        <button type="button" class="btn sm" data-alm-h-tag-clear>Clear</button>
                      </div>
                      <span class="alm-ms-count" data-alm-h-tag-count>0 selected</span>
                    </div>
                  </div>
                  <div class="alm-ms-list" data-alm-h-tag-list>
                    <div class="alm-ms-empty">Loading project tags…</div>
                  </div>
                </div>
              </div>
            </div>

            <!-- From Date/Time -->
            <div class="alm-field">
              <label for="almHistFrom">From Date &amp; Time</label>
              <input id="almHistFrom" type="datetime-local" class="input num" data-alm-h-from />
            </div>

            <!-- To Date/Time -->
            <div class="alm-field">
              <label for="almHistTo">To Date &amp; Time</label>
              <input id="almHistTo" type="datetime-local" class="input num" data-alm-h-to />
            </div>

            <!-- Search -->
            <div class="alm-field">
              <label for="almHistSearch">Search</label>
              <input id="almHistSearch" type="search" class="input" data-alm-h-q placeholder="Alarm name, tag, device, audit comment…" />
            </div>

            <!-- Priority -->
            <div class="alm-field">
              <label for="almHistSev">Priority</label>
              <select id="almHistSev" class="tb-select" data-alm-h-sev>
                <option value="">All Priorities</option>
                <option value="critical">Critical</option>
                <option value="high">High</option>
                <option value="medium">Medium</option>
                <option value="low">Low</option>
              </select>
            </div>

            <!-- Alarm Type -->
            <div class="alm-field">
              <label for="almHistType">Alarm Type</label>
              <select id="almHistType" class="tb-select" data-alm-h-type>
                ${renderAlarmTypeOptionsHtml('', { includeAllLabel: 'All Types' })}
              </select>
            </div>

            <!-- Alarm Class -->
            <div class="alm-field">
              <label for="almHistClass">Alarm Class</label>
              <select id="almHistClass" class="tb-select" data-alm-h-class>
                ${renderAlarmClassOptionsHtml(BUILTIN_ALARM_CLASSES_UI, '', { includeAllLabel: 'All Classes' })}
              </select>
            </div>

            <!-- State -->
            <div class="alm-field">
              <label for="almHistState">Event State</label>
              <select id="almHistState" class="tb-select" data-alm-h-state>
                <option value="history">Cleared History</option>
                <option value="all">All Events (Active + History)</option>
              </select>
            </div>

            <!-- Rows / Page -->
            <div class="alm-field">
              <label for="almHistLimit">Rows / Page</label>
              <select id="almHistLimit" class="tb-select" data-alm-h-limit>
                <option value="25">25 rows / page</option>
                <option value="50" selected>50 rows / page</option>
                <option value="100">100 rows / page</option>
              </select>
            </div>
          </div>

          <div class="alm-filter-err" data-alm-h-filter-err role="alert"></div>

          <div class="alm-form-foot">
            <span class="alm-filter-hint" data-alm-h-filter-hint>Select devices, tags, or time range and click Apply Report Filter.</span>
            <div style="display:flex;align-items:center;gap:6px;">
              <button type="button" class="btn" data-alm-h-reset>Reset</button>
              <button type="button" class="btn primary" data-alm-h-apply>Apply Report Filter</button>
            </div>
          </div>
        </div>
      </section>

      <!-- Report Preview & Export Panel -->
      <section class="panel">
        <div class="panel-head">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="pane-title">Alarm History &amp; Audit Ledger</span>
            <span class="chip" data-alm-h-range>Showing 0–0 of 0 events</span>
          </div>
          <div class="alm-export-btns">
            <button type="button" class="btn sm" data-alm-hist-export="csv">Export CSV</button>
            <button type="button" class="btn sm" data-alm-hist-export="xlsx">Export Excel (.xlsx)</button>
            <button type="button" class="btn sm primary" data-alm-hist-export="pdf">Export PDF</button>
          </div>
        </div>

        <!-- Auto-Generated & Editable Report Title Bar -->
        <div class="alm-report-title-bar">
          <span class="alm-report-title-label">Report Title</span>
          <input
            type="text"
            class="input alm-report-title-input"
            maxlength="140"
            data-alm-h-title
            aria-label="Alarm History Report Title"
            placeholder="Auto-generated report title…"
          />
          <span class="chip cyan" data-alm-h-title-status>Auto</span>
          <button type="button" class="btn sm" data-alm-h-title-save>Save Title</button>
        </div>

        <!-- Filtered Severity Summary & Active Scope Chips -->
        <div class="alm-report-summary-strip">
          <div class="alm-report-chips" data-alm-h-sev-summary>
            <span class="chip">MATCHING: 0</span>
            <span class="chip">CRITICAL: 0</span>
            <span class="chip">HIGH: 0</span>
            <span class="chip">MEDIUM: 0</span>
            <span class="chip">LOW: 0</span>
          </div>
          <div class="alm-report-chips" data-alm-h-scope-chips></div>
        </div>

        <div data-alm-dyn-report-host></div>

        <div class="table-wrap">
          <table class="data-table compact">
            <thead data-alm-h-head>
              ${renderDynamicPreviewHeaderHtml({ mode: 'auto', columns: [] })}
            </thead>
            <tbody data-alm-h-body>
              <tr><td colspan="12"><div class="alm-empty">Loading alarm history…</div></td></tr>
            </tbody>
          </table>
        </div>
        <div class="alm-pager">
          <span data-alm-h-pager-info>Showing 0–0 of 0 events</span>
          <div class="alm-pager-btns">
            <button type="button" class="btn sm" data-alm-h-prev disabled>Prev</button>
            <span class="num" data-alm-h-page>Page 1 / 1</span>
            <button type="button" class="btn sm" data-alm-h-next disabled>Next</button>
          </div>
        </div>
      </section>
    </div>

    <!-- Custom Alarm Class Modal (+ button) -->
    <div class="alm-modal-backdrop" data-alm-class-modal aria-hidden="true">
      <div class="alm-modal" role="dialog" aria-modal="true" aria-labelledby="almClassModalTitle">
        <div class="alm-modal-head">
          <span class="pane-title" id="almClassModalTitle">Manage Alarm Classes</span>
          <button type="button" class="btn sm" data-alm-close-class-modal aria-label="Close">Close</button>
        </div>
        <div class="alm-modal-body" data-alm-class-modal-body></div>
      </div>
    </div>
  `;
  pane.appendChild(root);

  const refs = {
    projChip: root.querySelector('[data-alm-proj-chip]'),
    summaryBar: root.querySelector('[data-alm-summary-bar]'),
    summaryChips: root.querySelector('[data-alm-summary-chips]'),
    rulesChip: root.querySelector('[data-alm-rules-chip]'),
    feedback: root.querySelector('[data-alm-feedback]'),
    tabBtns: [...root.querySelectorAll('[data-alm-tab]')],
    tabPanes: [...root.querySelectorAll('[data-alm-pane]')],
    tabActiveCnt: root.querySelector('[data-alm-tab-active-cnt]'),
    tabRulesCnt: root.querySelector('[data-alm-tab-rules-cnt]'),
    tabHistCnt: root.querySelector('[data-alm-tab-hist-cnt]'),
    liveBadge: root.querySelector('[data-alm-live-badge]'),
    liveText: root.querySelector('[data-alm-live-text]'),
    liveToggleBtn: root.querySelector('[data-alm-live-toggle]'),
    refreshBtn: root.querySelector('[data-alm-refresh]'),

    // Active tab
    commentInput: root.querySelector('[data-alm-comment]'),
    activeRange: root.querySelector('[data-alm-active-range]'),
    actQ: root.querySelector('[data-alm-act-q]'),
    actSev: root.querySelector('[data-alm-act-sev]'),
    actType: root.querySelector('[data-alm-act-type]'),
    actClass: root.querySelector('[data-alm-act-class]'),
    actBody: root.querySelector('[data-alm-act-body]'),
    actPagerInfo: root.querySelector('[data-alm-act-pager-info]'),
    actPage: root.querySelector('[data-alm-act-page]'),
    actPrev: root.querySelector('[data-alm-act-prev]'),
    actNext: root.querySelector('[data-alm-act-next]'),

    // Rules tab
    formTitle: root.querySelector('[data-alm-form-title]'),
    ruleForm: root.querySelector('[data-alm-rule-form]'),
    reloadTagsBtn: root.querySelector('[data-alm-reload-tags]'),
    fDevice: root.querySelector('[data-alm-f-device]'),
    fTag: root.querySelector('[data-alm-f-tag]'),
    fOp: root.querySelector('[data-alm-f-op]'),
    fThreshold: root.querySelector('[data-alm-f-threshold]'),
    fSev: root.querySelector('[data-alm-f-sev]'),
    fType: root.querySelector('[data-alm-f-type]'),
    fClass: root.querySelector('[data-alm-f-class]'),
    openAddClassBtn: root.querySelector('[data-alm-open-add-class]'),
    fDelay: root.querySelector('[data-alm-f-delay]'),
    fName: root.querySelector('[data-alm-f-name]'),
    fAck: root.querySelector('[data-alm-f-ack]'),
    tagHint: root.querySelector('[data-alm-tag-hint]'),
    fCancel: root.querySelector('[data-alm-f-cancel]'),
    fSubmit: root.querySelector('[data-alm-f-submit]'),
    rulesRange: root.querySelector('[data-alm-rules-range]'),
    rlQ: root.querySelector('[data-alm-rl-q]'),
    rlSev: root.querySelector('[data-alm-rl-sev]'),
    rlType: root.querySelector('[data-alm-rl-type]'),
    rlClass: root.querySelector('[data-alm-rl-class]'),
    rlEnabled: root.querySelector('[data-alm-rl-enabled]'),
    bulkEnableBtn: root.querySelector('[data-alm-bulk-enable]'),
    bulkDisableBtn: root.querySelector('[data-alm-bulk-disable]'),
    selectAllCb: root.querySelector('[data-alm-select-all]'),
    rlBody: root.querySelector('[data-alm-rl-body]'),
    rlPagerInfo: root.querySelector('[data-alm-rl-pager-info]'),
    rlPage: root.querySelector('[data-alm-rl-page]'),
    rlPrev: root.querySelector('[data-alm-rl-prev]'),
    rlNext: root.querySelector('[data-alm-rl-next]'),

    // History tab — Filter panel
    hReloadTagsBtn: root.querySelector('[data-alm-h-reload-tags]'),
    hDevMs: root.querySelector('[data-alm-ms="devices"]'),
    hDevTrigger: root.querySelector('[data-alm-h-dev-trigger]'),
    hDevLabel: root.querySelector('[data-alm-h-dev-label]'),
    hDevPopover: root.querySelector('[data-alm-h-dev-popover]'),
    hDevSearch: root.querySelector('[data-alm-h-dev-search]'),
    hDevAllBtn: root.querySelector('[data-alm-h-dev-all]'),
    hDevClearBtn: root.querySelector('[data-alm-h-dev-clear]'),
    hDevCount: root.querySelector('[data-alm-h-dev-count]'),
    hDevList: root.querySelector('[data-alm-h-dev-list]'),

    hTagMs: root.querySelector('[data-alm-ms="tags"]'),
    hTagTrigger: root.querySelector('[data-alm-h-tag-trigger]'),
    hTagLabel: root.querySelector('[data-alm-h-tag-label]'),
    hTagPopover: root.querySelector('[data-alm-h-tag-popover]'),
    hTagSearch: root.querySelector('[data-alm-h-tag-search]'),
    hTagAllBtn: root.querySelector('[data-alm-h-tag-all]'),
    hTagClearBtn: root.querySelector('[data-alm-h-tag-clear]'),
    hTagCount: root.querySelector('[data-alm-h-tag-count]'),
    hTagList: root.querySelector('[data-alm-h-tag-list]'),

    hFrom: root.querySelector('[data-alm-h-from]'),
    hTo: root.querySelector('[data-alm-h-to]'),
    hQ: root.querySelector('[data-alm-h-q]'),
    hSev: root.querySelector('[data-alm-h-sev]'),
    hType: root.querySelector('[data-alm-h-type]'),
    hClass: root.querySelector('[data-alm-h-class]'),
    hState: root.querySelector('[data-alm-h-state]'),
    hLimit: root.querySelector('[data-alm-h-limit]'),
    classModal: root.querySelector('[data-alm-class-modal]'),
    classModalBody: root.querySelector('[data-alm-class-modal-body]'),
    closeClassModalBtn: root.querySelector('[data-alm-close-class-modal]'),
    hFilterErr: root.querySelector('[data-alm-h-filter-err]'),
    hFilterHint: root.querySelector('[data-alm-h-filter-hint]'),
    hResetBtn: root.querySelector('[data-alm-h-reset]'),
    hApplyBtn: root.querySelector('[data-alm-h-apply]'),

    // History tab — Report preview & export
    hRange: root.querySelector('[data-alm-h-range]'),
    histExportBtns: [...root.querySelectorAll('[data-alm-hist-export]')],
    hTitleInput: root.querySelector('[data-alm-h-title]'),
    hTitleStatus: root.querySelector('[data-alm-h-title-status]'),
    hTitleSaveBtn: root.querySelector('[data-alm-h-title-save]'),
    hSevSummary: root.querySelector('[data-alm-h-sev-summary]'),
    hScopeChips: root.querySelector('[data-alm-h-scope-chips]'),
    hDynHost: root.querySelector('[data-alm-dyn-report-host]'),
    hHead: root.querySelector('[data-alm-h-head]'),
    hBody: root.querySelector('[data-alm-h-body]'),
    hPagerInfo: root.querySelector('[data-alm-h-pager-info]'),
    hPage: root.querySelector('[data-alm-h-page]'),
    hPrev: root.querySelector('[data-alm-h-prev]'),
    hNext: root.querySelector('[data-alm-h-next]'),
  };

  function showFeedback(type, message) {
    if (!message) {
      refs.feedback.className = 'alm-feedback';
      refs.feedback.textContent = '';
      return;
    }
    refs.feedback.className = `alm-feedback ${type === 'ok' ? 'ok' : 'err'}`;
    refs.feedback.textContent = message;
  }

  function setHistoryFilterError(message) {
    if (!message) {
      refs.hFilterErr.textContent = '';
      refs.hFilterErr.classList.remove('show');
      refs.hFrom.classList.remove('has-error');
      refs.hTo.classList.remove('has-error');
      return;
    }
    refs.hFilterErr.textContent = message;
    refs.hFilterErr.classList.add('show');
    refs.hFrom.classList.add('has-error');
    refs.hTo.classList.add('has-error');
  }

  function renderLiveStatusBadge() {
    if (!refs.liveBadge || !refs.liveText || !refs.liveToggleBtn) return;
    if (state.livePaused) {
      refs.liveBadge.className = 'alm-live-badge paused';
      refs.liveText.textContent = 'PAUSED';
      refs.liveToggleBtn.textContent = 'Resume Live';
    } else if (state.sseStatus === 'live') {
      refs.liveBadge.className = 'alm-live-badge live';
      refs.liveText.textContent = 'LIVE · REAL-TIME';
      refs.liveToggleBtn.textContent = 'Pause Live';
    } else {
      refs.liveBadge.className = 'alm-live-badge reconnecting';
      refs.liveText.textContent = 'RECONNECTING';
      refs.liveToggleBtn.textContent = 'Pause Live';
    }
  }

  async function apiJson(path, options = {}) {
    const res = await fetch(`${state.apiBase}${path}`, {
      credentials: 'same-origin',
      cache: 'no-store',
      ...options,
      headers: {
        Accept: 'application/json',
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {}),
      },
    });
    const json = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
    if (!res.ok || json.ok === false) {
      throw new Error(json.error || `Request failed (HTTP ${res.status}).`);
    }
    return json;
  }

  // ---- Normalized Device & Device-wise Tag Catalog ----

  function getDeviceCatalog() {
    const byId = new Map();
    for (const d of state.projectDevices) {
      const id = String(d?.id || '').trim();
      if (!id) continue;
      byId.set(id, {
        id,
        name: String(d?.name || id).trim(),
        protocol: String(d?.protocol || '').trim(),
      });
    }
    for (const t of state.projectTags) {
      const id = String(t?.deviceId || '').trim();
      if (!id || byId.has(id)) continue;
      byId.set(id, {
        id,
        name: String(t?.deviceName || id).trim(),
        protocol: '',
      });
    }
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  }

  function getDeviceNameMap() {
    const map = new Map();
    for (const d of getDeviceCatalog()) {
      map.set(d.id, d.name);
    }
    return map;
  }

  function getEligibleTagsForDraftDevices() {
    const selectedDevs = state.historyDraft.deviceIds;
    if (selectedDevs.size === 0) {
      return state.projectTags;
    }
    return state.projectTags.filter((t) => selectedDevs.has(String(t?.deviceId || '').trim()));
  }

  function pruneDraftTagsForSelectedDevices() {
    if (state.historyDraft.deviceIds.size === 0 || state.historyDraft.tags.size === 0) return;
    const allowedTagNames = new Set(getEligibleTagsForDraftDevices().map((t) => String(t.tag)));
    for (const tagName of [...state.historyDraft.tags]) {
      if (!allowedTagNames.has(tagName)) {
        state.historyDraft.tags.delete(tagName);
      }
    }
  }

  function getGroupedTagsForDraft() {
    const eligible = getEligibleTagsForDraftDevices();
    const devNameMap = getDeviceNameMap();
    const needle = state.tagSearchText.trim().toLowerCase();
    const groupsMap = new Map();

    for (const t of eligible) {
      const tagName = String(t?.tag || '').trim();
      if (!tagName) continue;
      const devId = String(t?.deviceId || '__unassigned__').trim() || '__unassigned__';
      const devName = devNameMap.get(devId) || String(t?.deviceName || '').trim() || (devId === '__unassigned__' ? 'Unassigned Device' : devId);
      if (needle) {
        const hay = `${tagName} ${devName} ${t?.unit || ''} ${t?.dataType || ''}`.toLowerCase();
        if (!hay.includes(needle)) continue;
      }
      if (!groupsMap.has(devId)) {
        groupsMap.set(devId, { deviceId: devId, deviceName: devName, tags: [] });
      }
      groupsMap.get(devId).tags.push(t);
    }

    const groups = [...groupsMap.values()].sort((a, b) =>
      a.deviceName.localeCompare(b.deviceName, undefined, { sensitivity: 'base' })
    );
    for (const g of groups) {
      g.tags.sort((a, b) => String(a.tag).localeCompare(String(b.tag), undefined, { sensitivity: 'base' }));
    }
    return groups;
  }

  function isHistoryDraftDirty() {
    const d = state.historyDraft;
    const a = state.historyApplied;
    const sameSet = (setObj, arr) => {
      if (setObj.size !== arr.length) return false;
      for (const item of arr) {
        if (!setObj.has(item)) return false;
      }
      return true;
    };
    if (!sameSet(d.deviceIds, a.deviceIds)) return true;
    if (!sameSet(d.tags, a.tags)) return true;
    const draftFromMs = parseDateTimeLocalToMs(d.fromLocal);
    const draftToMs = parseDateTimeLocalToMs(d.toLocal);
    if (draftFromMs !== a.fromMs) return true;
    if (draftToMs !== a.toMs) return true;
    if (d.q.trim() !== a.q) return true;
    if (d.severity !== a.severity) return true;
    if (d.alarmType !== a.alarmType) return true;
    if (d.alarmClass !== a.alarmClass) return true;
    if (d.state !== a.state) return true;
    return false;
  }

  function updateHistoryFilterHint() {
    if (!refs.hFilterHint) return;
    if (isHistoryDraftDirty()) {
      refs.hFilterHint.textContent = 'Filter criteria changed — click Apply Report Filter to update preview & auto-generate title.';
      refs.hFilterHint.classList.add('dirty');
    } else {
      refs.hFilterHint.textContent = 'Showing report matching the applied filter criteria.';
      refs.hFilterHint.classList.remove('dirty');
    }
  }

  function updateDeviceTriggerLabel() {
    const selectedIds = [...state.historyDraft.deviceIds];
    const nameMap = getDeviceNameMap();
    if (selectedIds.length === 0) {
      refs.hDevLabel.textContent = 'All Devices';
      refs.hDevTrigger.classList.remove('has-sel');
    } else if (selectedIds.length === 1) {
      refs.hDevLabel.textContent = nameMap.get(selectedIds[0]) || selectedIds[0];
      refs.hDevTrigger.classList.add('has-sel');
    } else {
      refs.hDevLabel.textContent = `${selectedIds.length} Devices Selected`;
      refs.hDevTrigger.classList.add('has-sel');
    }
    refs.hDevCount.textContent = `${selectedIds.length} selected`;
  }

  function renderDeviceChecklist() {
    const catalog = getDeviceCatalog();
    const needle = state.devSearchText.trim().toLowerCase();
    const visible = needle
      ? catalog.filter((d) => `${d.name} ${d.protocol} ${d.id}`.toLowerCase().includes(needle))
      : catalog;

    updateDeviceTriggerLabel();

    if (!catalog.length) {
      refs.hDevList.innerHTML = `<div class="alm-ms-empty">${state.projectTagsLoaded ? 'No devices registered in this project.' : 'Loading project devices…'}</div>`;
      return;
    }
    if (!visible.length) {
      refs.hDevList.innerHTML = '<div class="alm-ms-empty">No devices match your search.</div>';
      return;
    }

    refs.hDevList.innerHTML = visible.map((d) => {
      const checked = state.historyDraft.deviceIds.has(d.id) ? 'checked' : '';
      return `
        <label class="alm-ms-item">
          <input type="checkbox" data-alm-h-dev-cb="${escHtml(d.id)}" ${checked} />
          <span class="alm-ms-item-main" title="${escHtml(d.name)}">${escHtml(d.name)}</span>
          ${d.protocol ? `<span class="alm-ms-item-meta">${escHtml(d.protocol)}</span>` : ''}
        </label>
      `;
    }).join('');
  }

  function updateTagTriggerLabel() {
    const selectedTags = [...state.historyDraft.tags];
    if (selectedTags.length === 0) {
      refs.hTagLabel.textContent = 'All Tags';
      refs.hTagTrigger.classList.remove('has-sel');
    } else if (selectedTags.length === 1) {
      refs.hTagLabel.textContent = selectedTags[0];
      refs.hTagTrigger.classList.add('has-sel');
    } else {
      refs.hTagLabel.textContent = `${selectedTags.length} Tags Selected`;
      refs.hTagTrigger.classList.add('has-sel');
    }
    refs.hTagCount.textContent = `${selectedTags.length} selected`;
  }

  function renderTagChecklist() {
    pruneDraftTagsForSelectedDevices();
    updateTagTriggerLabel();

    const eligible = getEligibleTagsForDraftDevices();
    if (!state.projectTags.length) {
      refs.hTagList.innerHTML = `<div class="alm-ms-empty">${state.projectTagsLoaded ? 'No registered tags in this project.' : 'Loading project tags…'}</div>`;
      return;
    }
    if (!eligible.length) {
      refs.hTagList.innerHTML = '<div class="alm-ms-empty">No tags registered for the selected device(s).</div>';
      return;
    }

    const groups = getGroupedTagsForDraft();
    if (!groups.length) {
      refs.hTagList.innerHTML = '<div class="alm-ms-empty">No tags match your search.</div>';
      return;
    }

    refs.hTagList.innerHTML = groups.map((group) => {
      const rows = group.tags.map((t) => {
        const tagName = String(t.tag);
        const checked = state.historyDraft.tags.has(tagName) ? 'checked' : '';
        const meta = [t.dataType, t.unit].filter(Boolean).join(' · ');
        return `
          <label class="alm-ms-item">
            <input type="checkbox" data-alm-h-tag-cb="${escHtml(tagName)}" ${checked} />
            <span class="alm-ms-item-main" title="${escHtml(tagName)}"><code>${escHtml(tagName)}</code></span>
            ${meta ? `<span class="alm-ms-item-meta">${escHtml(meta)}</span>` : ''}
          </label>
        `;
      }).join('');

      return `
        <div class="alm-ms-group-head">
          <span>${escHtml(group.deviceName)}</span>
          <span class="alm-ms-group-cnt">${group.tags.length} ${group.tags.length === 1 ? 'tag' : 'tags'}</span>
        </div>
        ${rows}
      `;
    }).join('');
  }

  function setOpenPopover(target) {
    state.openPopover = target;
    const devOpen = target === 'devices';
    const tagOpen = target === 'tags';

    refs.hDevPopover.classList.toggle('open', devOpen);
    refs.hDevTrigger.classList.toggle('open', devOpen);
    refs.hDevTrigger.setAttribute('aria-expanded', devOpen ? 'true' : 'false');

    refs.hTagPopover.classList.toggle('open', tagOpen);
    refs.hTagTrigger.classList.toggle('open', tagOpen);
    refs.hTagTrigger.setAttribute('aria-expanded', tagOpen ? 'true' : 'false');

    if (devOpen) {
      renderDeviceChecklist();
      try { refs.hDevSearch.focus({ preventScroll: true }); } catch {}
    } else if (tagOpen) {
      renderTagChecklist();
      try { refs.hTagSearch.focus({ preventScroll: true }); } catch {}
    }
  }

  // ---- Auto-Generated & Editable Report Title ----

  function getActiveProjectDisplayName() {
    return String(state.summary?.projectName || state.projectName || state.projectId || 'SCADA Project').trim();
  }

  function getAppliedDeviceNames() {
    const map = getDeviceNameMap();
    return state.historyApplied.deviceIds.map((id) => map.get(id) || id);
  }

  function syncReportTitleUi() {
    const rt = state.historyReportTitle;
    if (refs.hTitleInput.value !== rt.draftTitle) {
      refs.hTitleInput.value = rt.draftTitle;
    }
    const isDirty = rt.draftTitle.trim() !== rt.activeTitle.trim();
    if (isDirty) {
      refs.hTitleStatus.className = 'chip warn';
      refs.hTitleStatus.textContent = 'Unsaved';
    } else if (rt.isCustom) {
      refs.hTitleStatus.className = 'chip ok';
      refs.hTitleStatus.textContent = 'Saved';
    } else {
      refs.hTitleStatus.className = 'chip cyan';
      refs.hTitleStatus.textContent = 'Auto';
    }
  }

  function regenerateHistoryAutoTitle() {
    const rawAuto = generateAutoReportTitle({
      projectName: getActiveProjectDisplayName(),
      devices: getAppliedDeviceNames(),
      tags: state.historyApplied.tags,
      fromMs: state.historyApplied.fromMs,
      toMs: state.historyApplied.toMs,
      severity: state.historyApplied.severity,
      alarmType: state.historyApplied.alarmType,
      alarmClass: state.historyApplied.alarmClass,
      state: state.historyApplied.state,
    });
    const clean = sanitizeReportTitle(rawAuto) || `${getActiveProjectDisplayName()} - Alarm History Report`;
    state.historyReportTitle.autoTitle = clean;
    state.historyReportTitle.activeTitle = clean;
    state.historyReportTitle.draftTitle = clean;
    state.historyReportTitle.isCustom = false;
    state.historyReportTitle.userTouched = false;
    syncReportTitleUi();
  }

  function commitEditedReportTitle() {
    const fallbackTitle = state.historyReportTitle.autoTitle || `${getActiveProjectDisplayName()} - Alarm History Report`;
    const finalTitle = sanitizeReportTitle(refs.hTitleInput.value, fallbackTitle);
    state.historyReportTitle.activeTitle = finalTitle;
    state.historyReportTitle.draftTitle = finalTitle;
    state.historyReportTitle.isCustom = finalTitle !== state.historyReportTitle.autoTitle;
    state.historyReportTitle.userTouched = true;
    syncReportTitleUi();
    showFeedback('ok', state.historyReportTitle.isCustom ? 'Custom report title saved for export.' : 'Report title set to auto-generated default.');
  }

  function getEffectiveExportTitle() {
    const fallbackTitle = state.historyReportTitle.activeTitle || state.historyReportTitle.autoTitle || `${getActiveProjectDisplayName()} - Alarm History Report`;
    return sanitizeReportTitle(refs.hTitleInput.value, fallbackTitle);
  }

  // ---- Query Parameter Builder for History Preview & Export ----

  function buildHistoryQueryParams({ includePagination = false, format = '', title = '' } = {}) {
    const a = state.historyApplied;
    const qs = new URLSearchParams({
      projectId: state.projectId,
      state: a.state || 'history',
    });
    if (includePagination) {
      qs.set('page', String(a.page || 1));
      qs.set('limit', String(a.limit || 50));
    }
    if (format) {
      qs.set('format', resolveExportFormat(format));
    }
    if (title) {
      qs.set('title', title);
    }
    if (a.severity) qs.set('priority', a.severity);
    if (a.alarmType) qs.set('alarmType', a.alarmType);
    if (a.alarmClass) qs.set('alarmClass', a.alarmClass);
    if (a.q) qs.set('q', a.q);
    if (a.deviceIds.length > 0) qs.set('deviceIds', a.deviceIds.join(','));
    if (a.tags.length > 0) qs.set('tags', a.tags.join(','));
    if (Number.isFinite(a.fromMs)) qs.set('fromMs', String(a.fromMs));
    if (Number.isFinite(a.toMs)) qs.set('toMs', String(a.toMs));
    return qs;
  }

  // ---- Renderers ----

  function renderSummary(s) {
    const prevProjName = state.summary?.projectName || state.projectName || '';
    state.summary = s;
    if (s.projectName) {
      state.projectName = s.projectName;
      refs.projChip.textContent = s.projectName;
      // Upgrade initial auto title once if projectName was newly resolved and user has NOT edited the title
      if (!state.historyReportTitle.userTouched && !state.historyReportTitle.isCustom && prevProjName !== s.projectName) {
        regenerateHistoryAutoTitle();
      }
    }
    refs.tabActiveCnt.textContent = String(s.activeCount || 0);
    refs.tabRulesCnt.textContent = String(s.rulesTotal || 0);
    refs.tabHistCnt.textContent = String(s.historyTotal || 0);
    refs.rulesChip.textContent = `${s.rulesEnabled || 0} / ${s.rulesTotal || 0} rules enabled`;

    const critCount = Number(s.bySeverity?.critical || 0);
    const highCount = Number(s.bySeverity?.high || 0);
    const medCount = Number(s.bySeverity?.medium || 0);
    const lowCount = Number(s.bySeverity?.low || 0);
    const unack = Number(s.unackCount || 0);
    const active = Number(s.activeCount || 0);
    const shelved = Number(s.shelvedCount || 0);

    refs.summaryBar.className = 'alm-summary-bar';
    if (critCount > 0 || unack > 0) {
      refs.summaryBar.classList.add('has-crit');
    } else if (active > 0) {
      refs.summaryBar.classList.add('has-warn');
    }

    refs.summaryChips.innerHTML = `
      <span class="chip ${unack > 0 ? 'crit unack-flash' : 'ok'}"><span class="sdot ${unack > 0 ? 'crit' : 'ok'}"></span>UNACK: ${unack}</span>
      <span class="chip ${critCount > 0 ? 'crit' : ''}">CRITICAL: ${critCount}</span>
      <span class="chip ${highCount > 0 ? 'warn' : ''}">HIGH: ${highCount}</span>
      <span class="chip ${medCount > 0 ? 'cyan' : ''}">MEDIUM: ${medCount}</span>
      <span class="chip">LOW: ${lowCount}</span>
      <span class="chip ${shelved > 0 ? 'warn' : ''}">SHELVED: ${shelved}</span>
    `;
  }

  function renderActiveEvents(data) {
    state.lastActiveData = data;
    state.activeQuery.page = data.page;
    const range = `Showing ${data.startIndex}–${data.endIndex} of ${data.total}`;
    refs.activeRange.textContent = range;
    refs.actPagerInfo.textContent = range;
    refs.actPage.textContent = `Page ${data.page} / ${data.totalPages}`;
    refs.actPrev.disabled = data.page <= 1;
    refs.actNext.disabled = data.page >= data.totalPages;

    if (!data.items || !data.items.length) {
      refs.actBody.innerHTML = '<tr><td colspan="12"><div class="alm-empty">No active or shelved alarms triggered.</div></td></tr>';
      return;
    }

    refs.actBody.innerHTML = data.items.map((ev) => {
      const liveText = ev.liveQuality === 'GOOD'
        ? `${formatLiveVal(ev.liveValue)}${ev.unit ? ` ${ev.unit}` : ''}`
        : `${ev.triggerValue ?? '—'} (${ev.liveQuality || 'OFFLINE'})`;
      const auditParts = [];
      if (ev.ackBy) auditParts.push(`Ack by ${ev.ackBy}: ${ev.ackComment || ''}`);
      if (ev.shelveComment) auditParts.push(`Shelve: ${ev.shelveComment}`);
      const auditText = auditParts.join(' · ') || '—';

      const actions = [];
      if (ev.state === 'ACTIVE_UNACK') {
        actions.push(`<button type="button" class="btn ok sm" data-alm-ack="${escHtml(ev.id)}">Ack</button>`);
      }
      if (ev.state === 'SHELVED') {
        actions.push(`<button type="button" class="btn primary sm" data-alm-unshelve="${escHtml(ev.id)}">Unshelve</button>`);
      } else {
        actions.push(`<button type="button" class="btn warn sm" data-alm-shelve="${escHtml(ev.id)}" data-alm-mins="15">15m</button>`);
        actions.push(`<button type="button" class="btn warn sm" data-alm-shelve="${escHtml(ev.id)}" data-alm-mins="60">1h</button>`);
        actions.push(`<button type="button" class="btn warn sm" data-alm-shelve="${escHtml(ev.id)}" data-alm-mins="240">4h</button>`);
      }

      return `
        <tr>
          <td>${severityChip(ev.priority || ev.severity)}</td>
          <td>${renderAlarmTypeChip(ev.alarmType)}</td>
          <td>${renderAlarmClassChip({ alarmClass: ev.alarmClass, alarmClassName: ev.alarmClassName, alarmClassColor: ev.alarmClassColor, classes: state.alarmClasses })}</td>
          <td>${stateChip(ev.state, ev.shelvedUntilMs)}</td>
          <td><strong>${escHtml(ev.alarmName || ev.ruleName)}</strong></td>
          <td><code>${escHtml(ev.tagName)}</code></td>
          <td>${escHtml(ev.deviceName || '—')}</td>
          <td class="num-col num">${escHtml(liveText)}</td>
          <td class="num">${escHtml(ev.thresholdText || '—')}</td>
          <td class="ts">${escHtml(formatDateTime(ev.raisedAtMs))}</td>
          <td><div class="alm-audit-note" title="${escHtml(auditText)}">${escHtml(auditText)}</div></td>
          <td style="text-align:right;"><div class="alm-act-row">${actions.join('')}</div></td>
        </tr>
      `;
    }).join('');
  }

  function updateBulkButtons() {
    const count = state.selectedRuleIds.size;
    refs.bulkEnableBtn.disabled = count === 0;
    refs.bulkDisableBtn.disabled = count === 0;
    refs.bulkEnableBtn.textContent = count > 0 ? `Bulk Enable (${count})` : 'Bulk Enable';
    refs.bulkDisableBtn.textContent = count > 0 ? `Bulk Disable (${count})` : 'Bulk Disable';
  }

  function renderRules(data) {
    state.lastRulesData = data;
    state.rulesQuery.page = data.page;
    const range = `Showing ${data.startIndex}–${data.endIndex} of ${data.total} alarms`;
    refs.rulesRange.textContent = range;
    refs.rlPagerInfo.textContent = range;
    refs.rlPage.textContent = `Page ${data.page} / ${data.totalPages}`;
    refs.rlPrev.disabled = data.page <= 1;
    refs.rlNext.disabled = data.page >= data.totalPages;

    const visibleIds = new Set((data.items || []).map((r) => r.id));
    for (const id of [...state.selectedRuleIds]) {
      if (!visibleIds.has(id)) state.selectedRuleIds.delete(id);
    }
    refs.selectAllCb.checked = data.items.length > 0 && data.items.every((r) => state.selectedRuleIds.has(r.id));
    updateBulkButtons();

    if (!data.items || !data.items.length) {
      refs.rlBody.innerHTML = '<tr><td colspan="11"><div class="alm-empty">No alarms configured yet. Author an alarm above using your project\'s registered tags.</div></td></tr>';
      return;
    }

    refs.rlBody.innerHTML = data.items.map((r) => {
      const checked = state.selectedRuleIds.has(r.id) ? 'checked' : '';
      return `
        <tr>
          <td style="text-align:center;"><input type="checkbox" data-alm-rl-cb="${escHtml(r.id)}" ${checked} /></td>
          <td>${r.enabled ? '<span class="chip ok">ENABLED</span>' : '<span class="chip">DRAFT</span>'}</td>
          <td>${severityChip(r.priority || r.severity)}</td>
          <td>${renderAlarmTypeChip(r.alarmType)}</td>
          <td>${renderAlarmClassChip({ alarmClass: r.alarmClass, alarmClassName: r.alarmClassName, alarmClassColor: r.alarmClassColor, classes: state.alarmClasses })}</td>
          <td><strong>${escHtml(r.alarmName || r.name)}</strong></td>
          <td><code>${escHtml(r.tagName)}</code></td>
          <td class="num">${escHtml(r.thresholdText || `${r.operator} ${r.threshold}`)}</td>
          <td class="num-col num">${Number(r.delaySeconds || 0)}s</td>
          <td>${r.acknowledgeRequired ? '<span class="chip cyan">YES</span>' : '<span class="chip">AUTO</span>'}</td>
          <td style="text-align:right;">
            <div class="alm-act-row">
              <button type="button" class="btn sm ${r.enabled ? 'warn' : 'ok'}" data-alm-rl-toggle="${escHtml(r.id)}" data-alm-rl-next="${r.enabled ? '0' : '1'}">${r.enabled ? 'Disable' : 'Enable'}</button>
              <button type="button" class="btn sm" data-alm-rl-edit="${escHtml(r.id)}">Edit</button>
              <button type="button" class="btn crit sm" data-alm-rl-del="${escHtml(r.id)}">Delete</button>
            </div>
          </td>
        </tr>
      `;
    }).join('');
  }

  function renderHistoryScopeChips() {
    const a = state.historyApplied;
    const chips = [];
    chips.push(`<span class="chip">${a.state === 'all' ? 'Scope: All Events' : 'Scope: Cleared History'}</span>`);

    const devNames = getAppliedDeviceNames();
    if (devNames.length === 0) {
      chips.push('<span class="chip">Devices: All</span>');
    } else if (devNames.length <= 2) {
      chips.push(`<span class="chip cyan">Devices: ${escHtml(devNames.join(', '))}</span>`);
    } else {
      chips.push(`<span class="chip cyan" title="${escHtml(devNames.join(', '))}">Devices: ${devNames.length} selected</span>`);
    }

    if (a.tags.length === 1) {
      chips.push(`<span class="chip cyan">Tag: ${escHtml(a.tags[0])}</span>`);
    } else if (a.tags.length > 1) {
      chips.push(`<span class="chip cyan" title="${escHtml(a.tags.join(', '))}">Tags: ${a.tags.length} selected</span>`);
    }

    if (Number.isFinite(a.fromMs) || Number.isFinite(a.toMs)) {
      const fromText = Number.isFinite(a.fromMs) ? formatFilterTimestamp(a.fromMs) : 'Start';
      const toText = Number.isFinite(a.toMs) ? formatFilterTimestamp(a.toMs) : 'Now';
      chips.push(`<span class="chip">Range: ${escHtml(fromText)} → ${escHtml(toText)}</span>`);
    }

    if (a.severity) {
      chips.push(`<span class="chip">Priority: ${escHtml(a.severity.toUpperCase())}</span>`);
    }
    if (a.alarmType) {
      chips.push(`<span class="chip">Type: ${escHtml(a.alarmType.charAt(0).toUpperCase() + a.alarmType.slice(1))}</span>`);
    }
    if (a.alarmClass) {
      const clsObj = state.alarmClasses.find((c) => String(c.id).toLowerCase() === String(a.alarmClass).toLowerCase());
      chips.push(`<span class="chip">Class: ${escHtml(clsObj?.name || a.alarmClass)}</span>`);
    }
    if (a.q) {
      chips.push(`<span class="chip">Search: ${escHtml(a.q)}</span>`);
    }

    refs.hScopeChips.innerHTML = chips.join('');
  }

  function renderHistory(data) {
    state.lastHistoryData = data;
    const page = Number(data?.page || 1);
    const totalPages = Math.max(1, Number(data?.totalPages || 1));
    const total = Number(data?.total || 0);
    const startIndex = Number(data?.startIndex || 0);
    const endIndex = Number(data?.endIndex || 0);
    state.historyApplied.page = page;

    const range = `Showing ${startIndex}–${endIndex} of ${total} events`;
    refs.hRange.textContent = range;
    refs.hPagerInfo.textContent = range;
    refs.hPage.textContent = `Page ${page} / ${totalPages}`;
    refs.hPrev.disabled = page <= 1;
    refs.hNext.disabled = page >= totalPages;

    const fs = data?.filteredSummary && typeof data.filteredSummary === 'object'
      ? data.filteredSummary
      : { total, critical: 0, high: 0, medium: 0, low: 0 };
    const fsTotal = Number(fs.total ?? total);
    const fsCrit = Number(fs.critical || 0);
    const fsHigh = Number(fs.high || 0);
    const fsMed = Number(fs.medium || 0);
    const fsLow = Number(fs.low || 0);

    refs.hSevSummary.innerHTML = `
      <span class="chip">MATCHING: ${fsTotal}</span>
      <span class="chip ${fsCrit > 0 ? 'crit' : ''}">CRITICAL: ${fsCrit}</span>
      <span class="chip ${fsHigh > 0 ? 'warn' : ''}">HIGH: ${fsHigh}</span>
      <span class="chip ${fsMed > 0 ? 'cyan' : ''}">MEDIUM: ${fsMed}</span>
      <span class="chip">LOW: ${fsLow}</span>
    `;
    renderHistoryScopeChips();

    if (refs.hHead) {
      refs.hHead.innerHTML = renderDynamicPreviewHeaderHtml({
        mode: state.reportMode,
        columns: state.reportColumns,
      });
    }
    refs.hBody.innerHTML = renderDynamicPreviewRowsHtml({
      events: data?.items || [],
      mode: state.reportMode,
      columns: state.reportColumns,
      alarmClasses: state.alarmClasses,
      formatDateTime,
      formatDuration,
      renderPriorityChip: severityChip,
      renderAlarmTypeChip,
      renderAlarmClassChip,
      stateChip,
    });
  }

  function renderDynamicReportPanel() {
    if (!refs.hDynHost) return;
    refs.hDynHost.innerHTML = renderDynamicReportPanelHtml({
      mode: state.reportMode,
      columns: state.reportColumns,
      templates: state.reportTemplates,
      selectedTemplateId: state.selectedReportTemplateId,
      templateNameInput: state.reportTemplateNameInput,
      error: state.reportDesignerError,
      busy: state.reportDesignerBusy,
    });
  }

  function refreshHistoryPreviewTable() {
    if (refs.hHead) {
      refs.hHead.innerHTML = renderDynamicPreviewHeaderHtml({
        mode: state.reportMode,
        columns: state.reportColumns,
      });
    }
    if (state.lastHistoryData) {
      refs.hBody.innerHTML = renderDynamicPreviewRowsHtml({
        events: state.lastHistoryData?.items || [],
        mode: state.reportMode,
        columns: state.reportColumns,
        alarmClasses: state.alarmClasses,
        formatDateTime,
        formatDuration,
        renderPriorityChip: severityChip,
        renderAlarmTypeChip,
        renderAlarmClassChip,
        stateChip,
      });
    }
  }

  async function loadReportTemplates() {
    if (!state.projectId) return;
    try {
      const data = await apiJson(`/report-templates?projectId=${encodeURIComponent(state.projectId)}`);
      if (!state.mounted) return;
      state.reportTemplates = Array.isArray(data?.items) ? data.items : [];
      if (state.selectedReportTemplateId && !state.reportTemplates.some((t) => t.id === state.selectedReportTemplateId)) {
        state.selectedReportTemplateId = '';
      }
      renderDynamicReportPanel();
    } catch {
      renderDynamicReportPanel();
    }
  }

  // ---- Rule Authoring Helpers (Tab 2 — 100% Intact) ----

  function populateTagDropdown(preserveTag = '') {
    const devId = refs.fDevice.value;
    const filtered = devId
      ? state.projectTags.filter((t) => t.deviceId === devId)
      : state.projectTags;

    const opts = ['<option value="">Select registered tag…</option>'];
    for (const t of filtered) {
      const suffix = [t.dataType, t.unit].filter(Boolean).join(', ');
      opts.push(`<option value="${escHtml(t.tag)}">${escHtml(t.tag)}${suffix ? ` (${escHtml(suffix)})` : ''}</option>`);
    }
    refs.fTag.innerHTML = opts.join('');
    if (preserveTag && filtered.some((t) => t.tag === preserveTag)) {
      refs.fTag.value = preserveTag;
    }
    updateTagTypeConstraints();
  }

  function updateTagTypeConstraints() {
    const selectedTagName = refs.fTag.value;
    const tagObj = state.projectTags.find((t) => t.tag === selectedTagName) || null;
    if (!tagObj) {
      refs.tagHint.textContent = state.projectTags.length
        ? `${state.projectTags.length} registered project tag(s) available.`
        : (state.entitlementEnforced
            ? "No tags enabled for Alarms in this project's active license/config."
            : 'No registered tags in project yet. Add devices & tags in Communication Setup.');
      for (const opt of refs.fOp.options) opt.disabled = false;
      return;
    }

    const dt = String(tagObj.dataType || 'number').toLowerCase();
    const isNumeric = NUMERIC_TYPES.has(dt);
    refs.tagHint.textContent = `Tag type: ${tagObj.dataType}${tagObj.unit ? ` · Unit: ${tagObj.unit}` : ''} · Device: ${tagObj.deviceName || tagObj.deviceId || '—'}`;

    for (const opt of refs.fOp.options) {
      if (ORDERED_OPS.has(opt.value)) {
        opt.disabled = !isNumeric;
      }
    }
    if (!isNumeric && ORDERED_OPS.has(refs.fOp.value)) {
      refs.fOp.value = '==';
    }
    if (!state.editingRuleId && (dt === 'boolean' || dt === 'bool' || dt === 'bit' || dt === 'coil')) {
      refs.fType.value = 'discrete';
      syncFormByAlarmType();
    }
  }

  function syncAlarmClassDropdowns(preserveFormClass = '') {
    const curForm = preserveFormClass || refs.fClass.value || 'error';
    const curAct = state.activeQuery.alarmClass || refs.actClass.value || '';
    const curRl = state.rulesQuery.alarmClass || refs.rlClass.value || '';
    const curHist = state.historyDraft.alarmClass || refs.hClass.value || '';

    refs.fClass.innerHTML = renderAlarmClassOptionsHtml(state.alarmClasses, curForm);
    if (!state.alarmClasses.some((c) => c.id === refs.fClass.value)) {
      refs.fClass.value = state.alarmClasses[0]?.id || 'error';
    }

    refs.actClass.innerHTML = renderAlarmClassOptionsHtml(state.alarmClasses, curAct, { includeAllLabel: 'All Classes' });
    refs.rlClass.innerHTML = renderAlarmClassOptionsHtml(state.alarmClasses, curRl, { includeAllLabel: 'All Classes' });
    refs.hClass.innerHTML = renderAlarmClassOptionsHtml(state.alarmClasses, curHist, { includeAllLabel: 'All Classes' });
  }

  function syncFormByAlarmType() {
    const t = String(refs.fType.value || 'analog').toLowerCase();
    if (t === 'discrete') {
      if (ORDERED_OPS.has(refs.fOp.value)) {
        refs.fOp.value = '==';
      }
      refs.fThreshold.placeholder = 'e.g. true or 1';
    } else if (t === 'analog') {
      refs.fThreshold.placeholder = 'e.g. 85';
    } else {
      refs.fThreshold.placeholder = 'e.g. 1 or FAULT';
    }
  }

  function syncAckPolicyFromSelectedClass() {
    const cid = String(refs.fClass.value || '').toLowerCase();
    const cls = state.alarmClasses.find((c) => String(c.id || '').toLowerCase() === cid);
    if (cls) {
      refs.fAck.checked = cls.acknowledgeRequired !== false;
    }
  }

  function renderAddClassModal() {
    if (!refs.classModalBody) return;
    refs.classModalBody.innerHTML = renderAddAlarmClassModalBodyHtml({
      classes: state.alarmClasses,
      error: state.classModalError,
      busy: state.classModalBusy,
    });
  }

  function openAddClassModal() {
    state.classModalOpen = true;
    state.classModalError = '';
    renderAddClassModal();
    refs.classModal.classList.add('open');
    refs.classModal.setAttribute('aria-hidden', 'false');
    const nameInput = refs.classModalBody.querySelector('[data-alm-cls-name]');
    try { nameInput?.focus({ preventScroll: true }); } catch {}
  }

  function closeAddClassModal() {
    state.classModalOpen = false;
    state.classModalError = '';
    refs.classModal.classList.remove('open');
    refs.classModal.setAttribute('aria-hidden', 'true');
  }

  async function loadAlarmClasses(preserveFormClass = '') {
    if (!state.projectId) return;
    try {
      const data = await apiJson(`/classes?projectId=${encodeURIComponent(state.projectId)}`);
      if (!state.mounted) return;
      if (Array.isArray(data?.items) && data.items.length > 0) {
        state.alarmClasses = data.items;
      }
      syncAlarmClassDropdowns(preserveFormClass);
      if (state.classModalOpen) renderAddClassModal();
    } catch {
      // Keep built-in fallback classes visible
      syncAlarmClassDropdowns(preserveFormClass);
    }
  }

  function resetRuleForm() {
    state.editingRuleId = null;
    refs.formTitle.textContent = 'Author Alarm (Draft by Default)';
    refs.fSubmit.textContent = 'Create Alarm (Draft)';
    refs.fCancel.style.display = 'none';
    refs.ruleForm.reset();
    refs.fSev.value = 'high';
    refs.fType.value = 'analog';
    refs.fClass.value = 'error';
    refs.fDelay.value = '0';
    refs.fAck.checked = true;
    syncFormByAlarmType();
    populateTagDropdown();
  }

  function loadRuleIntoForm(rule) {
    state.editingRuleId = rule.id;
    refs.formTitle.textContent = `Edit Alarm: ${rule.alarmName || rule.name}`;
    refs.fSubmit.textContent = 'Save Alarm Changes';
    refs.fCancel.style.display = 'inline-flex';
    refs.fDevice.value = rule.deviceId || '';
    populateTagDropdown(rule.tagName);
    if (!refs.fTag.value) {
      refs.fDevice.value = '';
      populateTagDropdown(rule.tagName);
    }
    refs.fOp.value = rule.operator || '>';
    refs.fThreshold.value = rule.threshold !== null && rule.threshold !== undefined ? String(rule.threshold) : '';
    refs.fSev.value = rule.priority || rule.severity || 'high';
    refs.fType.value = rule.alarmType || 'analog';
    syncAlarmClassDropdowns(rule.alarmClass || 'error');
    refs.fClass.value = rule.alarmClass || 'error';
    refs.fDelay.value = String(rule.delaySeconds ?? 0);
    refs.fName.value = rule.alarmName || rule.name || '';
    refs.fAck.checked = Boolean(rule.acknowledgeRequired);
    updateTagTypeConstraints();
    syncFormByAlarmType();
    refs.ruleForm.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
  }

  async function loadProjectTags() {
    if (!state.projectId) return;
    try {
      const data = await apiJson(`/tags?projectId=${encodeURIComponent(state.projectId)}`);
      if (!state.mounted) return;
      state.entitlementEnforced = Boolean(data.entitlementEnforced);
      state.projectDevices = Array.isArray(data.devices) ? data.devices : [];
      state.projectTags = Array.isArray(data.tags) ? data.tags : [];
      state.projectTagsLoaded = true;

      // Update Rules tab device/tag selects
      const curDev = refs.fDevice.value;
      const curTag = refs.fTag.value;
      const devOpts = ['<option value="">All Project Devices</option>'];
      for (const d of state.projectDevices) {
        devOpts.push(`<option value="${escHtml(d.id)}">${escHtml(d.name)} (${escHtml(d.protocol || 'device')})</option>`);
      }
      refs.fDevice.innerHTML = devOpts.join('');
      if (curDev && state.projectDevices.some((d) => d.id === curDev)) {
        refs.fDevice.value = curDev;
      }
      populateTagDropdown(curTag);

      // Update History tab multi-select device & tag popovers (preserving current draft selections)
      renderDeviceChecklist();
      renderTagChecklist();
      renderHistoryScopeChips();
    } catch (err) {
      if (state.mounted) showFeedback('err', `Failed to load project tags: ${err.message}`);
    }
  }

  // ---- Data Loading & Real-Time SSE Synchronization ----

  async function loadSummaryAndActiveTab({ fromSse = false, rulesChanged = false } = {}) {
    if (!state.mounted || !state.projectId) return;
    if (state.refreshInFlight) {
      state.refreshQueued = true;
      if (rulesChanged) state.refreshQueuedForceRules = true;
      return;
    }

    state.refreshInFlight = true;
    state.refreshQueued = false;
    const forceRules = rulesChanged || state.refreshQueuedForceRules;
    state.refreshQueuedForceRules = false;

    try {
      const summary = await apiJson(`/summary?projectId=${encodeURIComponent(state.projectId)}`);
      if (!state.mounted) return;
      renderSummary(summary);

      if (state.activeTab === 'active') {
        const qs = new URLSearchParams({
          projectId: state.projectId,
          state: 'active',
          page: String(state.activeQuery.page),
          limit: String(state.activeQuery.limit),
        });
        if (state.activeQuery.q) qs.set('q', state.activeQuery.q);
        if (state.activeQuery.severity) qs.set('priority', state.activeQuery.severity);
        if (state.activeQuery.alarmType) qs.set('alarmType', state.activeQuery.alarmType);
        if (state.activeQuery.alarmClass) qs.set('alarmClass', state.activeQuery.alarmClass);
        const evData = await apiJson(`/events?${qs.toString()}`);
        if (state.mounted) renderActiveEvents(evData);
      } else if (state.activeTab === 'rules') {
        // On SSE events while on Alarms tab, refresh alarms table when RULES_CHANGED (or on manual/non-SSE load)
        if (!fromSse || forceRules) {
          const qs = new URLSearchParams({
            projectId: state.projectId,
            page: String(state.rulesQuery.page),
            limit: String(state.rulesQuery.limit),
          });
          if (state.rulesQuery.q) qs.set('q', state.rulesQuery.q);
          if (state.rulesQuery.severity) qs.set('priority', state.rulesQuery.severity);
          if (state.rulesQuery.alarmType) qs.set('alarmType', state.rulesQuery.alarmType);
          if (state.rulesQuery.alarmClass) qs.set('alarmClass', state.rulesQuery.alarmClass);
          if (state.rulesQuery.enabled !== '') qs.set('enabled', state.rulesQuery.enabled);
          const rlData = await apiJson(`/rules?${qs.toString()}`);
          if (state.mounted) renderRules(rlData);
        }
      } else if (state.activeTab === 'history') {
        // Refresh history table strictly from APPLIED filter — NEVER touch draft inputs or report title
        const qs = buildHistoryQueryParams({ includePagination: true });
        const hData = await apiJson(`/events?${qs.toString()}`);
        if (state.mounted) renderHistory(hData);
      }
    } catch (err) {
      if (state.mounted && !fromSse) {
        showFeedback('err', err.message);
      }
    } finally {
      state.refreshInFlight = false;
      if (state.refreshQueued && state.mounted) {
        const nextForceRules = state.refreshQueuedForceRules;
        state.refreshQueued = false;
        state.refreshQueuedForceRules = false;
        void loadSummaryAndActiveTab({ fromSse: true, rulesChanged: nextForceRules });
      }
    }
  }

  function stopFallbackTimer() {
    if (state.timer) {
      clearInterval(state.timer);
      state.timer = null;
    }
  }

  function scheduleFallbackTimer() {
    stopFallbackTimer();
    if (!state.mounted || state.livePaused) return;
    const intervalMs = state.sseStatus === 'live' ? SSE_SAFETY_NET_MS : SSE_RECONNECT_FALLBACK_MS;
    state.timer = setInterval(() => {
      if (!state.mounted || state.livePaused) {
        stopFallbackTimer();
        return;
      }
      void loadSummaryAndActiveTab({ fromSse: true });
    }, intervalMs);
  }

  function closeEventSource() {
    if (state.eventSource) {
      try {
        state.eventSource.close();
      } catch {
        // Ignore EventSource close errors
      }
      state.eventSource = null;
    }
  }

  function connectEventSource() {
    closeEventSource();
    if (!state.mounted || !state.projectId || state.livePaused) return;
    if (typeof EventSource !== 'function') {
      state.sseStatus = 'reconnecting';
      renderLiveStatusBadge();
      scheduleFallbackTimer();
      return;
    }

    const streamUrl = `${state.apiBase}/stream?projectId=${encodeURIComponent(state.projectId)}`;
    try {
      const es = new EventSource(streamUrl, { withCredentials: true });
      state.eventSource = es;

      const handleStreamConnected = () => {
        if (!state.mounted || state.livePaused || state.eventSource !== es) return;
        const wasDisconnected = state.sseStatus !== 'live' && state.sseEverOpened;
        state.sseStatus = 'live';
        state.sseEverOpened = true;
        renderLiveStatusBadge();
        scheduleFallbackTimer();
        if (wasDisconnected) {
          void loadSummaryAndActiveTab({ fromSse: true, rulesChanged: true });
        }
      };

      es.onopen = handleStreamConnected;
      es.addEventListener('connected', handleStreamConnected);

      es.addEventListener('alarm-change', (evt) => {
        if (!state.mounted || state.livePaused || state.eventSource !== es) return;
        if (state.sseStatus !== 'live') {
          state.sseStatus = 'live';
          state.sseEverOpened = true;
          renderLiveStatusBadge();
          scheduleFallbackTimer();
        }
        let payload = null;
        try {
          payload = evt?.data ? JSON.parse(evt.data) : null;
        } catch {
          payload = null;
        }
        const reason = String(
          payload?.action || payload?.reason || payload?.type || payload?.event || payload?.kind || ''
        ).toUpperCase();
        if (reason === 'CLASSES_CHANGED') {
          void loadAlarmClasses();
        }
        if (reason === 'REPORT_TEMPLATES_CHANGED') {
          void loadReportTemplates();
        }
        const isRulesChanged = reason === 'RULES_CHANGED' || reason === 'CLASSES_CHANGED' || payload?.rulesChanged === true;
        void loadSummaryAndActiveTab({ fromSse: true, rulesChanged: isRulesChanged });
      });

      es.onerror = () => {
        if (!state.mounted || state.livePaused || state.eventSource !== es) return;
        if (state.sseStatus !== 'reconnecting') {
          state.sseStatus = 'reconnecting';
          renderLiveStatusBadge();
          scheduleFallbackTimer();
        }
      };
    } catch {
      state.sseStatus = 'reconnecting';
      renderLiveStatusBadge();
      scheduleFallbackTimer();
    }
  }

  function toggleLiveUpdates() {
    if (state.livePaused) {
      state.livePaused = false;
      state.sseStatus = 'reconnecting';
      renderLiveStatusBadge();
      connectEventSource();
      scheduleFallbackTimer();
      void loadSummaryAndActiveTab();
    } else {
      state.livePaused = true;
      state.sseStatus = 'paused';
      closeEventSource();
      stopFallbackTimer();
      renderLiveStatusBadge();
    }
  }

  // ---- History Filter Actions & Export ----

  function applyHistoryFilters() {
    const fromMs = parseDateTimeLocalToMs(state.historyDraft.fromLocal);
    const toMs = parseDateTimeLocalToMs(state.historyDraft.toLocal);
    if (Number.isFinite(fromMs) && Number.isFinite(toMs) && fromMs > toMs) {
      setHistoryFilterError("Invalid time range: 'From' date & time must be earlier than or equal to 'To' date & time.");
      return;
    }
    setHistoryFilterError('');
    setOpenPopover(null);

    state.historyApplied = {
      deviceIds: [...state.historyDraft.deviceIds],
      tags: [...state.historyDraft.tags],
      fromMs,
      toMs,
      q: state.historyDraft.q.trim(),
      severity: state.historyDraft.severity,
      alarmType: state.historyDraft.alarmType,
      alarmClass: state.historyDraft.alarmClass,
      state: state.historyDraft.state || 'history',
      page: 1,
      limit: Number(state.historyDraft.limit || 50),
    };

    regenerateHistoryAutoTitle();
    updateHistoryFilterHint();
    renderHistoryScopeChips();
    void loadSummaryAndActiveTab();
  }

  function resetHistoryFilters() {
    setHistoryFilterError('');
    setOpenPopover(null);

    state.historyDraft = {
      deviceIds: new Set(),
      tags: new Set(),
      fromLocal: '',
      toLocal: '',
      q: '',
      severity: '',
      alarmType: '',
      alarmClass: '',
      state: 'history',
      limit: 50,
    };
    state.devSearchText = '';
    state.tagSearchText = '';

    refs.hDevSearch.value = '';
    refs.hTagSearch.value = '';
    refs.hFrom.value = '';
    refs.hTo.value = '';
    refs.hQ.value = '';
    refs.hSev.value = '';
    refs.hType.value = '';
    refs.hClass.value = '';
    refs.hState.value = 'history';
    refs.hLimit.value = '50';

    renderDeviceChecklist();
    renderTagChecklist();

    state.historyApplied = {
      deviceIds: [],
      tags: [],
      fromMs: null,
      toMs: null,
      q: '',
      severity: '',
      alarmType: '',
      alarmClass: '',
      state: 'history',
      page: 1,
      limit: 50,
    };

    regenerateHistoryAutoTitle();
    updateHistoryFilterHint();
    renderHistoryScopeChips();
    void loadSummaryAndActiveTab();
  }

  function setExportButtonsState(activeFormat) {
    state.exportingFormat = activeFormat;
    for (const btn of refs.histExportBtns) {
      const fmt = btn.dataset.almHistExport;
      btn.disabled = Boolean(activeFormat);
      if (fmt === 'csv') {
        btn.textContent = activeFormat === 'csv' ? 'Exporting CSV…' : 'Export CSV';
      } else if (fmt === 'xlsx') {
        btn.textContent = activeFormat === 'xlsx' ? 'Exporting Excel…' : 'Export Excel (.xlsx)';
      } else if (fmt === 'pdf') {
        btn.textContent = activeFormat === 'pdf' ? 'Exporting PDF…' : 'Export PDF';
      }
    }
  }

  async function runHistoryExport(rawFormat) {
    if (!state.projectId || state.exportingFormat) return;
    const format = resolveExportFormat(rawFormat);
    const title = getEffectiveExportTitle();
    const isManual = state.reportMode === 'manual';

    setExportButtonsState(format);
    showFeedback('', '');

    try {
      let res;
      if (isManual) {
        const a = state.historyApplied;
        res = await fetch(`${state.apiBase}/events/export`, {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            projectId: state.projectId,
            format,
            title,
            reportMode: 'manual',
            columns: state.reportColumns,
            state: a.state || 'history',
            priority: a.severity || '',
            alarmType: a.alarmType || '',
            alarmClass: a.alarmClass || '',
            q: a.q || '',
            deviceIds: a.deviceIds,
            tags: a.tags,
            fromMs: Number.isFinite(a.fromMs) ? a.fromMs : '',
            toMs: Number.isFinite(a.toMs) ? a.toMs : '',
          }),
        });
      } else {
        const qs = buildHistoryQueryParams({ includePagination: false, format, title });
        res = await fetch(`${state.apiBase}/events/export?${qs.toString()}`, {
          method: 'GET',
          credentials: 'same-origin',
          cache: 'no-store',
        });
      }
      if (!state.mounted) return;

      if (!res.ok) {
        let errMessage = `Export failed (HTTP ${res.status}).`;
        const ct = String(res.headers.get('content-type') || '').toLowerCase();
        if (ct.includes('application/json')) {
          const errJson = await res.json().catch(() => null);
          if (errJson?.error) errMessage = errJson.error;
        } else {
          const errText = await res.text().catch(() => '');
          if (errText.trim()) errMessage = errText.trim().slice(0, 240);
        }
        throw new Error(errMessage);
      }

      const blob = await res.blob();
      if (!state.mounted) return;
      const fallbackName = `alarm-history-report.${format}`;
      const filename = extractDownloadFilename(res.headers.get('content-disposition'), fallbackName);

      const objectUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objectUrl;
      a.download = filename;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => {
        try { URL.revokeObjectURL(objectUrl); } catch {}
      }, 1500);

      showFeedback('ok', `Exported ${format.toUpperCase()} report: ${filename}`);
    } catch (err) {
      if (state.mounted) {
        showFeedback('err', err?.message || `Failed to export ${format.toUpperCase()} report.`);
      }
    } finally {
      if (state.mounted) {
        setExportButtonsState(null);
      }
    }
  }

  function switchTab(tabId) {
    setOpenPopover(null);
    state.activeTab = tabId;
    for (const btn of refs.tabBtns) {
      btn.classList.toggle('active', btn.dataset.almTab === tabId);
    }
    for (const p of refs.tabPanes) {
      p.classList.toggle('active', p.dataset.almPane === tabId);
    }
    if (tabId === 'rules') {
      void loadProjectTags();
    } else if (tabId === 'history') {
      if (!state.projectTagsLoaded || (!state.projectDevices.length && !state.projectTags.length)) {
        void loadProjectTags();
      } else {
        renderDeviceChecklist();
        renderTagChecklist();
      }
    }
    void loadSummaryAndActiveTab();
  }

  // ---- Event Wiring ----

  // Tab & live real-time controls
  for (const btn of refs.tabBtns) {
    btn.addEventListener('click', () => switchTab(btn.dataset.almTab));
  }
  refs.liveToggleBtn.addEventListener('click', () => toggleLiveUpdates());
  refs.refreshBtn.addEventListener('click', () => void loadSummaryAndActiveTab());

  // Active tab filters & pagination
  refs.actQ.addEventListener('input', () => {
    state.activeQuery.q = refs.actQ.value.trim();
    state.activeQuery.page = 1;
    clearTimeout(state.debounceTimer);
    state.debounceTimer = setTimeout(() => void loadSummaryAndActiveTab(), 180);
  });
  refs.actSev.addEventListener('change', () => {
    state.activeQuery.severity = refs.actSev.value;
    state.activeQuery.page = 1;
    void loadSummaryAndActiveTab();
  });
  refs.actType.addEventListener('change', () => {
    state.activeQuery.alarmType = refs.actType.value;
    state.activeQuery.page = 1;
    void loadSummaryAndActiveTab();
  });
  refs.actClass.addEventListener('change', () => {
    state.activeQuery.alarmClass = refs.actClass.value;
    state.activeQuery.page = 1;
    void loadSummaryAndActiveTab();
  });
  refs.actPrev.addEventListener('click', () => {
    if (state.activeQuery.page > 1) {
      state.activeQuery.page -= 1;
      void loadSummaryAndActiveTab();
    }
  });
  refs.actNext.addEventListener('click', () => {
    const tp = state.lastActiveData?.totalPages || 1;
    if (state.activeQuery.page < tp) {
      state.activeQuery.page += 1;
      void loadSummaryAndActiveTab();
    }
  });

  // Rules authoring form
  refs.reloadTagsBtn.addEventListener('click', () => void loadProjectTags());
  refs.fDevice.addEventListener('change', () => populateTagDropdown());
  refs.fTag.addEventListener('change', () => updateTagTypeConstraints());
  refs.fType.addEventListener('change', () => syncFormByAlarmType());
  refs.fClass.addEventListener('change', () => syncAckPolicyFromSelectedClass());
  refs.openAddClassBtn.addEventListener('click', () => openAddClassModal());
  refs.closeClassModalBtn.addEventListener('click', () => closeAddClassModal());
  refs.classModal.addEventListener('click', (e) => {
    if (e.target === refs.classModal) closeAddClassModal();
  });
  refs.classModalBody.addEventListener('submit', async (e) => {
    const form = e.target.closest('[data-alm-add-class-form]');
    if (!form || state.classModalBusy) return;
    e.preventDefault();
    const name = form.querySelector('[data-alm-cls-name]')?.value?.trim() || '';
    const color = form.querySelector('[data-alm-cls-color]')?.value || 'info';
    const acknowledgeRequired = Boolean(form.querySelector('[data-alm-cls-ack]')?.checked);
    state.classModalBusy = true;
    state.classModalError = '';
    renderAddClassModal();
    try {
      const res = await apiJson('/classes', {
        method: 'POST',
        body: JSON.stringify({
          projectId: state.projectId,
          name,
          color,
          acknowledgeRequired,
          actor: state.actor,
        }),
      });
      if (Array.isArray(res?.items)) state.alarmClasses = res.items;
      const newClassId = res?.alarmClass?.id || '';
      syncAlarmClassDropdowns(newClassId);
      if (newClassId) {
        refs.fClass.value = newClassId;
        syncAckPolicyFromSelectedClass();
      }
      state.classModalBusy = false;
      closeAddClassModal();
      showFeedback('ok', `Added alarm class "${res?.alarmClass?.name || name}".`);
    } catch (err) {
      state.classModalBusy = false;
      state.classModalError = err?.message || 'Failed to add alarm class.';
      renderAddClassModal();
    }
  });
  refs.classModalBody.addEventListener('click', async (e) => {
    const delClassBtn = e.target.closest('[data-alm-del-class]');
    if (!delClassBtn || state.classModalBusy) return;
    const classId = delClassBtn.dataset.almDelClass;
    state.classModalBusy = true;
    state.classModalError = '';
    renderAddClassModal();
    try {
      const res = await apiJson(`/classes/${encodeURIComponent(classId)}?projectId=${encodeURIComponent(state.projectId)}&actor=${encodeURIComponent(state.actor)}`, {
        method: 'DELETE',
      });
      if (Array.isArray(res?.items)) state.alarmClasses = res.items;
      syncAlarmClassDropdowns();
      state.classModalBusy = false;
      renderAddClassModal();
      showFeedback('ok', 'Custom alarm class removed.');
    } catch (err) {
      state.classModalBusy = false;
      state.classModalError = err?.message || 'Failed to remove alarm class.';
      renderAddClassModal();
    }
  });
  refs.fCancel.addEventListener('click', () => resetRuleForm());

  refs.ruleForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const tagName = refs.fTag.value.trim();
    if (!tagName) {
      showFeedback('err', 'Please select an exact registered tag from this project.');
      return;
    }
    const payload = {
      projectId: state.projectId,
      deviceId: refs.fDevice.value || undefined,
      tagName,
      operator: refs.fOp.value,
      threshold: refs.fThreshold.value.trim(),
      severity: refs.fSev.value,
      priority: refs.fSev.value,
      alarmType: refs.fType.value,
      alarmClass: refs.fClass.value,
      deadband: 0,
      delaySeconds: refs.fDelay.value === '' ? 0 : Number(refs.fDelay.value),
      name: refs.fName.value.trim(),
      alarmName: refs.fName.value.trim(),
      acknowledgeRequired: refs.fAck.checked,
      actor: state.actor,
    };

    try {
      if (state.editingRuleId) {
        await apiJson(`/rules/${encodeURIComponent(state.editingRuleId)}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        showFeedback('ok', 'Alarm updated.');
      } else {
        // Explicit draft creation (enabled: false)
        payload.enabled = false;
        await apiJson('/rules', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        showFeedback('ok', 'Alarm created as DRAFT. Enable it when ready for live evaluation.');
      }
      resetRuleForm();
      await loadSummaryAndActiveTab();
    } catch (err) {
      showFeedback('err', err.message);
    }
  });

  // Rules list filters, selection, bulk actions, pagination
  refs.rlQ.addEventListener('input', () => {
    state.rulesQuery.q = refs.rlQ.value.trim();
    state.rulesQuery.page = 1;
    clearTimeout(state.debounceTimer);
    state.debounceTimer = setTimeout(() => void loadSummaryAndActiveTab(), 180);
  });
  refs.rlSev.addEventListener('change', () => {
    state.rulesQuery.severity = refs.rlSev.value;
    state.rulesQuery.page = 1;
    void loadSummaryAndActiveTab();
  });
  refs.rlType.addEventListener('change', () => {
    state.rulesQuery.alarmType = refs.rlType.value;
    state.rulesQuery.page = 1;
    void loadSummaryAndActiveTab();
  });
  refs.rlClass.addEventListener('change', () => {
    state.rulesQuery.alarmClass = refs.rlClass.value;
    state.rulesQuery.page = 1;
    void loadSummaryAndActiveTab();
  });
  refs.rlEnabled.addEventListener('change', () => {
    state.rulesQuery.enabled = refs.rlEnabled.value;
    state.rulesQuery.page = 1;
    void loadSummaryAndActiveTab();
  });
  refs.selectAllCb.addEventListener('change', () => {
    const items = state.lastRulesData?.items || [];
    if (refs.selectAllCb.checked) {
      for (const r of items) state.selectedRuleIds.add(r.id);
    } else {
      state.selectedRuleIds.clear();
    }
    for (const cb of refs.rlBody.querySelectorAll('[data-alm-rl-cb]')) {
      cb.checked = refs.selectAllCb.checked;
    }
    updateBulkButtons();
  });

  async function runBulkToggle(enabled) {
    const ids = [...state.selectedRuleIds];
    if (!ids.length) return;
    try {
      const res = await apiJson('/rules/bulk-toggle', {
        method: 'POST',
        body: JSON.stringify({
          projectId: state.projectId,
          ruleIds: ids,
          enabled,
          actor: state.actor,
        }),
      });
      state.selectedRuleIds.clear();
      showFeedback('ok', `${enabled ? 'Enabled' : 'Disabled'} ${res.updatedCount} alarm rule(s).`);
      await loadSummaryAndActiveTab();
    } catch (err) {
      showFeedback('err', err.message);
    }
  }
  refs.bulkEnableBtn.addEventListener('click', () => void runBulkToggle(true));
  refs.bulkDisableBtn.addEventListener('click', () => void runBulkToggle(false));

  refs.rlPrev.addEventListener('click', () => {
    if (state.rulesQuery.page > 1) {
      state.rulesQuery.page -= 1;
      void loadSummaryAndActiveTab();
    }
  });
  refs.rlNext.addEventListener('click', () => {
    const tp = state.lastRulesData?.totalPages || 1;
    if (state.rulesQuery.page < tp) {
      state.rulesQuery.page += 1;
      void loadSummaryAndActiveTab();
    }
  });

  // History filter panel controls
  refs.hReloadTagsBtn.addEventListener('click', () => void loadProjectTags());

  refs.hDevTrigger.addEventListener('click', (e) => {
    e.stopPropagation();
    setOpenPopover(state.openPopover === 'devices' ? null : 'devices');
  });
  refs.hTagTrigger.addEventListener('click', (e) => {
    e.stopPropagation();
    setOpenPopover(state.openPopover === 'tags' ? null : 'tags');
  });
  refs.hDevPopover.addEventListener('click', (e) => e.stopPropagation());
  refs.hTagPopover.addEventListener('click', (e) => e.stopPropagation());

  refs.hDevSearch.addEventListener('input', () => {
    state.devSearchText = refs.hDevSearch.value;
    renderDeviceChecklist();
  });
  refs.hTagSearch.addEventListener('input', () => {
    state.tagSearchText = refs.hTagSearch.value;
    renderTagChecklist();
  });

  refs.hDevAllBtn.addEventListener('click', () => {
    const catalog = getDeviceCatalog();
    const needle = state.devSearchText.trim().toLowerCase();
    const visible = needle
      ? catalog.filter((d) => `${d.name} ${d.protocol} ${d.id}`.toLowerCase().includes(needle))
      : catalog;
    for (const d of visible) {
      state.historyDraft.deviceIds.add(d.id);
    }
    pruneDraftTagsForSelectedDevices();
    renderDeviceChecklist();
    renderTagChecklist();
    updateHistoryFilterHint();
  });

  refs.hDevClearBtn.addEventListener('click', () => {
    state.historyDraft.deviceIds.clear();
    renderDeviceChecklist();
    renderTagChecklist();
    updateHistoryFilterHint();
  });

  refs.hTagAllBtn.addEventListener('click', () => {
    const groups = getGroupedTagsForDraft();
    for (const g of groups) {
      for (const t of g.tags) {
        state.historyDraft.tags.add(String(t.tag));
      }
    }
    renderTagChecklist();
    updateHistoryFilterHint();
  });

  refs.hTagClearBtn.addEventListener('click', () => {
    state.historyDraft.tags.clear();
    renderTagChecklist();
    updateHistoryFilterHint();
  });

  refs.hDevList.addEventListener('change', (e) => {
    const cb = e.target.closest('[data-alm-h-dev-cb]');
    if (!cb) return;
    const devId = cb.dataset.almHDevCb;
    if (cb.checked) state.historyDraft.deviceIds.add(devId);
    else state.historyDraft.deviceIds.delete(devId);
    pruneDraftTagsForSelectedDevices();
    updateDeviceTriggerLabel();
    renderTagChecklist();
    updateHistoryFilterHint();
  });

  refs.hTagList.addEventListener('change', (e) => {
    const cb = e.target.closest('[data-alm-h-tag-cb]');
    if (!cb) return;
    const tagName = cb.dataset.almHTagCb;
    if (cb.checked) state.historyDraft.tags.add(tagName);
    else state.historyDraft.tags.delete(tagName);
    updateTagTriggerLabel();
    updateHistoryFilterHint();
  });

  const handleDateDraftChange = () => {
    state.historyDraft.fromLocal = refs.hFrom.value;
    state.historyDraft.toLocal = refs.hTo.value;
    const fromMs = parseDateTimeLocalToMs(state.historyDraft.fromLocal);
    const toMs = parseDateTimeLocalToMs(state.historyDraft.toLocal);
    if (Number.isFinite(fromMs) && Number.isFinite(toMs) && fromMs > toMs) {
      setHistoryFilterError("Invalid time range: 'From' date & time must be earlier than or equal to 'To' date & time.");
    } else {
      setHistoryFilterError('');
    }
    updateHistoryFilterHint();
  };
  refs.hFrom.addEventListener('change', handleDateDraftChange);
  refs.hTo.addEventListener('change', handleDateDraftChange);

  refs.hQ.addEventListener('input', () => {
    state.historyDraft.q = refs.hQ.value;
    updateHistoryFilterHint();
  });
  refs.hQ.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      applyHistoryFilters();
    }
  });
  refs.hSev.addEventListener('change', () => {
    state.historyDraft.severity = refs.hSev.value;
    updateHistoryFilterHint();
  });
  refs.hType.addEventListener('change', () => {
    state.historyDraft.alarmType = refs.hType.value;
    updateHistoryFilterHint();
  });
  refs.hClass.addEventListener('change', () => {
    state.historyDraft.alarmClass = refs.hClass.value;
    updateHistoryFilterHint();
  });
  refs.hState.addEventListener('change', () => {
    state.historyDraft.state = refs.hState.value;
    updateHistoryFilterHint();
  });
  refs.hLimit.addEventListener('change', () => {
    const lim = Number(refs.hLimit.value || 50);
    state.historyDraft.limit = lim;
    state.historyApplied.limit = lim;
    state.historyApplied.page = 1;
    void loadSummaryAndActiveTab();
  });

  refs.hApplyBtn.addEventListener('click', () => applyHistoryFilters());
  refs.hResetBtn.addEventListener('click', () => resetHistoryFilters());

  // Report title input & Save Title
  refs.hTitleInput.addEventListener('input', () => {
    state.historyReportTitle.draftTitle = refs.hTitleInput.value;
    state.historyReportTitle.userTouched = true;
    syncReportTitleUi();
  });
  refs.hTitleInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitEditedReportTitle();
    }
  });
  refs.hTitleSaveBtn.addEventListener('click', () => commitEditedReportTitle());

  // History pagination
  refs.hPrev.addEventListener('click', () => {
    if (state.historyApplied.page > 1) {
      state.historyApplied.page -= 1;
      void loadSummaryAndActiveTab();
    }
  });
  refs.hNext.addEventListener('click', () => {
    const tp = state.lastHistoryData?.totalPages || 1;
    if (state.historyApplied.page < tp) {
      state.historyApplied.page += 1;
      void loadSummaryAndActiveTab();
    }
  });

  // History export buttons (CSV / Excel / PDF)
  for (const btn of refs.histExportBtns) {
    btn.addEventListener('click', () => {
      void runHistoryExport(btn.dataset.almHistExport);
    });
  }

  // Dynamic Report Builder (Auto / Manual columns, custom names, reorder, blank sign-off columns, saved templates)
  if (refs.hDynHost) {
    refs.hDynHost.addEventListener('input', (e) => {
      const labelInput = e.target.closest('[data-alm-col-label]');
      if (labelInput) {
        const key = labelInput.dataset.almColLabel;
        const col = state.reportColumns.find((c) => c.key === key);
        if (col) {
          col.label = labelInput.value;
          if (refs.hHead) {
            refs.hHead.innerHTML = renderDynamicPreviewHeaderHtml({
              mode: state.reportMode,
              columns: state.reportColumns,
            });
          }
        }
        return;
      }
      const tplNameInput = e.target.closest('[data-alm-tpl-name]');
      if (tplNameInput) {
        state.reportTemplateNameInput = tplNameInput.value;
      }
    });

    refs.hDynHost.addEventListener('change', (e) => {
      const tplSel = e.target.closest('[data-alm-tpl-select]');
      if (!tplSel) return;
      const tid = tplSel.value;
      state.reportDesignerError = '';
      if (!tid) {
        state.selectedReportTemplateId = '';
        state.reportTemplateNameInput = '';
        renderDynamicReportPanel();
        return;
      }
      const found = state.reportTemplates.find((t) => String(t.id) === String(tid));
      if (found && Array.isArray(found.columns) && found.columns.length > 0) {
        state.selectedReportTemplateId = found.id;
        state.reportTemplateNameInput = found.name;
        state.reportColumns = found.columns.map((c) => ({ ...c }));
        state.reportMode = 'manual';
        renderDynamicReportPanel();
        refreshHistoryPreviewTable();
      }
    });

    refs.hDynHost.addEventListener('click', async (e) => {
      const modeBtn = e.target.closest('[data-alm-rep-mode]');
      if (modeBtn) {
        state.reportMode = modeBtn.dataset.almRepMode === 'manual' ? 'manual' : 'auto';
        state.reportDesignerError = '';
        renderDynamicReportPanel();
        refreshHistoryPreviewTable();
        return;
      }

      const toggleBtn = e.target.closest('[data-alm-col-toggle]');
      if (toggleBtn) {
        const key = toggleBtn.dataset.almColToggle;
        const idx = state.reportColumns.findIndex((c) => c.key === key);
        state.reportDesignerError = '';
        if (idx >= 0) {
          if (state.reportColumns.length <= 1) {
            state.reportDesignerError = 'At least one column must remain selected.';
            renderDynamicReportPanel();
            return;
          }
          state.reportColumns.splice(idx, 1);
        } else {
          if (state.reportColumns.length >= 20) {
            state.reportDesignerError = 'Manual report supports at most 20 columns.';
            renderDynamicReportPanel();
            return;
          }
          const meta = REPORT_FIELD_CATALOG.find((f) => f.key === key);
          if (meta) {
            state.reportColumns.push({
              key: meta.key,
              label: meta.defaultLabel,
              kind: 'field',
              defaultValue: '',
            });
          }
        }
        renderDynamicReportPanel();
        refreshHistoryPreviewTable();
        return;
      }

      const addBlankBtn = e.target.closest('[data-alm-blank-col-add]');
      if (addBlankBtn) {
        const blankInput = refs.hDynHost.querySelector('[data-alm-blank-col-name]');
        const label = String(blankInput?.value || '').trim();
        if (!label) {
          state.reportDesignerError = 'Enter a header name for the blank sign-off column.';
          renderDynamicReportPanel();
          return;
        }
        if (state.reportColumns.length >= 20) {
          state.reportDesignerError = 'Manual report supports at most 20 columns.';
          renderDynamicReportPanel();
          return;
        }
        const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30);
        if (!slug) {
          state.reportDesignerError = 'Blank column name must include at least one letter or digit.';
          renderDynamicReportPanel();
          return;
        }
        const key = `blank_${slug}`;
        if (state.reportColumns.some((c) => c.key === key)) {
          state.reportDesignerError = `Column "${label}" is already in this report.`;
          renderDynamicReportPanel();
          return;
        }
        state.reportDesignerError = '';
        state.reportColumns.push({ key, label, kind: 'blank', defaultValue: '' });
        renderDynamicReportPanel();
        refreshHistoryPreviewTable();
        return;
      }

      const upBtn = e.target.closest('[data-alm-col-up]');
      if (upBtn) {
        const idx = state.reportColumns.findIndex((c) => c.key === upBtn.dataset.almColUp);
        if (idx > 0) {
          const tmp = state.reportColumns[idx - 1];
          state.reportColumns[idx - 1] = state.reportColumns[idx];
          state.reportColumns[idx] = tmp;
          renderDynamicReportPanel();
          refreshHistoryPreviewTable();
        }
        return;
      }

      const downBtn = e.target.closest('[data-alm-col-down]');
      if (downBtn) {
        const idx = state.reportColumns.findIndex((c) => c.key === downBtn.dataset.almColDown);
        if (idx >= 0 && idx < state.reportColumns.length - 1) {
          const tmp = state.reportColumns[idx + 1];
          state.reportColumns[idx + 1] = state.reportColumns[idx];
          state.reportColumns[idx] = tmp;
          renderDynamicReportPanel();
          refreshHistoryPreviewTable();
        }
        return;
      }

      const rmBtn = e.target.closest('[data-alm-col-remove]');
      if (rmBtn) {
        if (state.reportColumns.length <= 1) {
          state.reportDesignerError = 'At least one column must remain selected.';
          renderDynamicReportPanel();
          return;
        }
        state.reportColumns = state.reportColumns.filter((c) => c.key !== rmBtn.dataset.almColRemove);
        state.reportDesignerError = '';
        renderDynamicReportPanel();
        refreshHistoryPreviewTable();
        return;
      }

      const resetBtn = e.target.closest('[data-alm-tpl-reset]');
      if (resetBtn) {
        state.reportColumns = getDefaultManualReportColumns();
        state.selectedReportTemplateId = '';
        state.reportTemplateNameInput = '';
        state.reportDesignerError = '';
        renderDynamicReportPanel();
        refreshHistoryPreviewTable();
        return;
      }

      const saveTplBtn = e.target.closest('[data-alm-tpl-save]');
      if (saveTplBtn && !state.reportDesignerBusy) {
        const name = String(state.reportTemplateNameInput || '').trim();
        if (!name) {
          state.reportDesignerError = 'Enter a Template Name before saving.';
          renderDynamicReportPanel();
          return;
        }
        state.reportDesignerBusy = true;
        state.reportDesignerError = '';
        renderDynamicReportPanel();
        try {
          const res = await apiJson('/report-templates', {
            method: 'POST',
            body: JSON.stringify({
              projectId: state.projectId,
              id: state.selectedReportTemplateId || undefined,
              name,
              columns: state.reportColumns,
              actor: state.actor,
            }),
          });
          if (Array.isArray(res?.items)) state.reportTemplates = res.items;
          state.selectedReportTemplateId = res?.template?.id || '';
          state.reportTemplateNameInput = res?.template?.name || name;
          state.reportDesignerBusy = false;
          renderDynamicReportPanel();
          showFeedback('ok', `Saved report template "${state.reportTemplateNameInput}".`);
        } catch (err) {
          state.reportDesignerBusy = false;
          state.reportDesignerError = err?.message || 'Failed to save report template.';
          renderDynamicReportPanel();
        }
        return;
      }

      const delTplBtn = e.target.closest('[data-alm-tpl-del]');
      if (delTplBtn && !state.reportDesignerBusy && state.selectedReportTemplateId) {
        state.reportDesignerBusy = true;
        state.reportDesignerError = '';
        renderDynamicReportPanel();
        try {
          const res = await apiJson(`/report-templates/${encodeURIComponent(state.selectedReportTemplateId)}?projectId=${encodeURIComponent(state.projectId)}&actor=${encodeURIComponent(state.actor)}`, {
            method: 'DELETE',
          });
          if (Array.isArray(res?.items)) state.reportTemplates = res.items;
          state.selectedReportTemplateId = '';
          state.reportTemplateNameInput = '';
          state.reportDesignerBusy = false;
          renderDynamicReportPanel();
          showFeedback('ok', 'Report template deleted.');
        } catch (err) {
          state.reportDesignerBusy = false;
          state.reportDesignerError = err?.message || 'Failed to delete report template.';
          renderDynamicReportPanel();
        }
      }
    });
  }

  // Close open multi-select popovers on outside click / Escape
  state.docClickHandler = (e) => {
    if (!state.mounted || !state.openPopover) return;
    if (!refs.hDevMs.contains(e.target) && !refs.hTagMs.contains(e.target)) {
      setOpenPopover(null);
    }
  };
  state.docKeyHandler = (e) => {
    if (!state.mounted) return;
    if (e.key === 'Escape') {
      if (state.classModalOpen) {
        closeAddClassModal();
        return;
      }
      if (state.openPopover) {
        setOpenPopover(null);
      }
    }
  };
  if (typeof document !== 'undefined') {
    document.addEventListener('click', state.docClickHandler);
    document.addEventListener('keydown', state.docKeyHandler);
  }

  // Delegated row actions
  root.addEventListener('change', (e) => {
    const cb = e.target.closest('[data-alm-rl-cb]');
    if (cb) {
      const id = cb.dataset.almRlCb;
      if (cb.checked) state.selectedRuleIds.add(id);
      else state.selectedRuleIds.delete(id);
      updateBulkButtons();
    }
  });

  root.addEventListener('click', async (e) => {
    const ackBtn = e.target.closest('[data-alm-ack]');
    if (ackBtn) {
      const comment = refs.commentInput.value.trim();
      if (!comment) {
        showFeedback('err', 'Mandatory ISA-18.2 audit comment is required before acknowledging an alarm.');
        refs.commentInput.focus();
        return;
      }
      try {
        await apiJson(`/events/${encodeURIComponent(ackBtn.dataset.almAck)}/ack`, {
          method: 'POST',
          body: JSON.stringify({ projectId: state.projectId, comment, actor: state.actor }),
        });
        showFeedback('ok', 'Alarm acknowledged with audit comment.');
        window.dispatchEvent(new CustomEvent('ngx-alarms-mutated', { detail: { projectId: state.projectId, source: 'alarms-view' } }));
        await loadSummaryAndActiveTab();
      } catch (err) {
        showFeedback('err', err.message);
      }
      return;
    }

    const shelveBtn = e.target.closest('[data-alm-shelve]');
    if (shelveBtn) {
      const comment = refs.commentInput.value.trim();
      if (!comment) {
        showFeedback('err', 'Mandatory ISA-18.2 audit comment is required before shelving an alarm.');
        refs.commentInput.focus();
        return;
      }
      const minutes = Number(shelveBtn.dataset.almMins || 60);
      try {
        await apiJson(`/events/${encodeURIComponent(shelveBtn.dataset.almShelve)}/shelve`, {
          method: 'POST',
          body: JSON.stringify({ projectId: state.projectId, comment, minutes, actor: state.actor }),
        });
        showFeedback('ok', `Alarm shelved for ${minutes} minutes.`);
        window.dispatchEvent(new CustomEvent('ngx-alarms-mutated', { detail: { projectId: state.projectId, source: 'alarms-view' } }));
        await loadSummaryAndActiveTab();
      } catch (err) {
        showFeedback('err', err.message);
      }
      return;
    }

    const unshelveBtn = e.target.closest('[data-alm-unshelve]');
    if (unshelveBtn) {
      try {
        await apiJson(`/events/${encodeURIComponent(unshelveBtn.dataset.almUnshelve)}/unshelve`, {
          method: 'POST',
          body: JSON.stringify({ projectId: state.projectId, actor: state.actor }),
        });
        showFeedback('ok', 'Alarm unshelved and returned to active monitoring.');
        window.dispatchEvent(new CustomEvent('ngx-alarms-mutated', { detail: { projectId: state.projectId, source: 'alarms-view' } }));
        await loadSummaryAndActiveTab();
      } catch (err) {
        showFeedback('err', err.message);
      }
      return;
    }

    const toggleBtn = e.target.closest('[data-alm-rl-toggle]');
    if (toggleBtn) {
      const ruleId = toggleBtn.dataset.almRlToggle;
      const enabled = toggleBtn.dataset.almRlNext === '1';
      try {
        await apiJson(`/rules/${encodeURIComponent(ruleId)}`, {
          method: 'PUT',
          body: JSON.stringify({ projectId: state.projectId, enabled, actor: state.actor }),
        });
        showFeedback('ok', `Alarm rule ${enabled ? 'enabled' : 'disabled'}.`);
        await loadSummaryAndActiveTab();
      } catch (err) {
        showFeedback('err', err.message);
      }
      return;
    }

    const editBtn = e.target.closest('[data-alm-rl-edit]');
    if (editBtn) {
      const ruleId = editBtn.dataset.almRlEdit;
      const rule = (state.lastRulesData?.items || []).find((r) => r.id === ruleId);
      if (rule) {
        if (!state.projectTags.length) await loadProjectTags();
        loadRuleIntoForm(rule);
      }
      return;
    }

    const delBtn = e.target.closest('[data-alm-rl-del]');
    if (delBtn) {
      const ruleId = delBtn.dataset.almRlDel;
      try {
        await apiJson(`/rules/${encodeURIComponent(ruleId)}?projectId=${encodeURIComponent(state.projectId)}&actor=${encodeURIComponent(state.actor)}`, {
          method: 'DELETE',
        });
        if (state.editingRuleId === ruleId) resetRuleForm();
        state.selectedRuleIds.delete(ruleId);
        showFeedback('ok', 'Alarm rule deleted.');
        await loadSummaryAndActiveTab();
      } catch (err) {
        showFeedback('err', err.message);
      }
    }
  });

  if (!state.projectId) {
    state.sseStatus = 'paused';
    state.livePaused = true;
    renderLiveStatusBadge();
    showFeedback('err', 'No active project selected. Select a project to manage ISA-18.2 alarms.');
    return;
  }

  // Generate initial auto report title and render initial live status
  regenerateHistoryAutoTitle();
  renderHistoryScopeChips();
  renderDynamicReportPanel();
  updateHistoryFilterHint();
  renderLiveStatusBadge();

  state.externalMutationHandler = (e) => {
    if (!state.mounted) return;
    if (e?.detail?.source === 'alarms-view') return;
    if (e?.detail?.projectId && String(e.detail.projectId) !== state.projectId) return;
    void loadSummaryAndActiveTab({ fromSse: true });
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('ngx-alarms-mutated', state.externalMutationHandler);
  }

  await Promise.all([loadAlarmClasses(), loadReportTemplates(), loadProjectTags(), loadSummaryAndActiveTab()]);
  connectEventSource();
  scheduleFallbackTimer();
}
