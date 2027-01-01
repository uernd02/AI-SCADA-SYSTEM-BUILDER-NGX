// Pure Presentation & Transport Contract for P4 Live Modules.
// ZERO business logic, ZERO imports from /js/store.js, ZERO cross-module coupling.

export function escHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export async function apiJson(url, { method = 'GET', body = null, headers = {}, signal = undefined } = {}) {
  const opts = {
    method,
    credentials: 'same-origin',
    signal,
    headers: {
      ...(body !== null ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
  };
  if (body !== null) {
    opts.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (!res.ok || data?.ok === false) {
    const err = new Error(data?.error || `Request failed (HTTP ${res.status})`);
    err.status = res.status;
    err.code = data?.code || '';
    err.data = data;
    throw err;
  }
  return data;
}

export async function fetchLiveProjects(signal) {
  try {
    const data = await apiJson('/api/projects', { signal });
    return Array.isArray(data?.projects) ? data.projects : [];
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    return [];
  }
}

export function resolveActiveProject(ctx = {}) {
  const fromGetter = typeof ctx.getProjectId === 'function' ? ctx.getProjectId() : '';
  const projectId = String(fromGetter || ctx.projectId || ctx.runtimeProjectId || '').trim();
  const fromNameGetter = typeof ctx.getProjectName === 'function' ? ctx.getProjectName() : '';
  const projectName = String(fromNameGetter || ctx.projectName || projectId || '').trim();
  const role = String((typeof ctx.getRole === 'function' ? ctx.getRole() : ctx.role) || 'operator').toLowerCase();
  const actor = String((typeof ctx.getActor === 'function' ? ctx.getActor() : ctx.actor) || role || 'operator');
  return { projectId, projectName, role, actor };
}

export function formatLiveVal(val, unit = '') {
  if (val === null || val === undefined || val === '') return '—';
  let txt;
  if (typeof val === 'boolean') {
    txt = val ? 'TRUE' : 'FALSE';
  } else if (typeof val === 'number') {
    if (!Number.isFinite(val)) return '—';
    txt = Number.isInteger(val) ? String(val) : Number(val.toFixed(3)).toString();
  } else {
    txt = String(val);
  }
  return unit ? `${txt} ${unit}` : txt;
}

export function formatShortTime(tsMs) {
  const n = Number(tsMs);
  if (!Number.isFinite(n) || n <= 0) return '—';
  const d = new Date(n);
  return d.toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function formatDateTime(tsMs) {
  const n = Number(tsMs);
  if (!Number.isFinite(n) || n <= 0) return '—';
  const d = new Date(n);
  const md = d.toLocaleDateString([], { month: '2-digit', day: '2-digit' });
  const tm = d.toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
  return `${md} ${tm}`;
}

export function qualityChipClass(quality) {
  const q = String(quality || '').toUpperCase();
  if (q === 'GOOD') return 'ok';
  if (q === 'STALE' || q === 'CONNECTING') return 'warn';
  if (q === 'BAD' || q === 'ERROR') return 'crit';
  return '';
}

export function deviceStateChipClass(devState) {
  const s = String(devState || '').toLowerCase();
  if (s === 'connected') return 'ok';
  if (s === 'connecting' || s === 'stale') return 'warn';
  if (s === 'error') return 'crit';
  return '';
}

export function severityChipClass(sev) {
  const s = String(sev || '').toLowerCase();
  if (s === 'critical' || s === 'p1') return 'crit';
  if (s === 'high' || s === 'warn' || s === 'warning' || s === 'p2') return 'warn';
  if (s === 'medium' || s === 'info' || s === 'p3') return 'cyan';
  return '';
}

export function renderMaiBar(val, min = 0, max = 100, okLow = 80, okHigh = 100) {
  const span = Math.max(1e-6, max - min);
  const pct = Math.max(0, Math.min(100, ((Number(val) - min) / span) * 100));
  const loPct = Math.max(0, Math.min(100, ((okLow - min) / span) * 100));
  const hiPct = Math.max(loPct, Math.min(100, ((okHigh - min) / span) * 100));
  return `
    <div class="mai-wrap">
      <div class="mai-track">
        <div class="mai-normal" style="left:${loPct.toFixed(1)}%;width:${Math.max(4, hiPct - loPct).toFixed(1)}%;"></div>
        <div class="mai-pointer" style="left:${pct.toFixed(1)}%;"></div>
      </div>
    </div>`;
}

export function ensureP4LiveShellStyles(rootDoc = document) {
  if (!rootDoc?.head || rootDoc.head.querySelector('style[data-p4-live-shell]')) return;
  const style = rootDoc.createElement('style');
  style.setAttribute('data-p4-live-shell', '1');
  style.textContent = `
    /* === WinCC TIA Portal Light Steel-Grey Engineering Shell for P4 Live === */
    .tia-icon {
      display: inline-block;
      vertical-align: middle;
      flex-shrink: 0;
      color: inherit;
    }
    .view-pane.active.p4-live-host {
      display: block;
    }
    .p4-live-host {
      font-family: var(--font-sans, "Segoe UI", Tahoma, Arial, sans-serif);
      font-size: 11.5px;
      line-height: 1.38;
      color: #1b222c;
    }
    .p4-live-host:not(.view-pane) {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .p4-live-host:not(.view-pane) > * {
      flex-shrink: 0;
    }
    .p4-live-host code,
    .p4-live-host .num,
    .p4-live-mono {
      font-family: var(--font-mono, Consolas, "Courier New", monospace);
    }

    /* Subbar & Project Context Divider Bar (WinCC .tia-subbar) */
    .p4-live-divider-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      min-height: 28px;
      padding: 4px 8px;
      margin-bottom: 8px;
      border: 1px solid var(--tia-border-mid, #a4afbe);
      background: linear-gradient(180deg, #eef1f6 0%, #dce3ec 100%);
      border-radius: 1px;
      color: #1d242e;
      font-family: var(--font-sans, "Segoe UI", Tahoma, Arial, sans-serif);
      font-size: 11px;
    }
    .p4-live-divider-left {
      display: flex;
      align-items: center;
      gap: 7px;
      flex-wrap: wrap;
      font-size: 11px;
      color: #1d242e;
    }
    .p4-live-divider-right {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .p4-live-divider-title {
      font-weight: 700;
      color: #1d242e;
    }
    .p4-live-divider-sub {
      color: #49576a;
      font-size: 10.5px;
    }

    /* Panels, Fieldsets & Sub-headers */
    .p4-live-panel,
    .p4-live-card {
      background: var(--tia-surface, #ffffff);
      border: 1px solid var(--tia-border-mid, #a4afbe);
      border-radius: 1px;
      color: #1b222c;
    }
    .p4-live-panel-head,
    .p4-live-section-head {
      min-height: 25px;
      padding: 3px 8px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      background: linear-gradient(180deg, #e8edf4 0%, #dce3ec 100%);
      border-bottom: 1px solid var(--tia-border-mid, #a4afbe);
      color: #1d242e;
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.02em;
    }
    .p4-live-panel-body {
      padding: 8px 10px;
      background: var(--tia-surface, #ffffff);
    }

    /* Beveled WinCC Buttons */
    .p4-live-btn {
      height: 23px;
      padding: 0 9px;
      background: var(--tia-btn-std-bg, linear-gradient(180deg, #f8f9fb 0%, #d9e0ea 100%));
      border: 1px solid var(--tia-btn-std-border, #8693a4);
      border-radius: 1px;
      color: #1b222c;
      font-family: var(--font-sans, "Segoe UI", Tahoma, Arial, sans-serif);
      font-size: 11px;
      font-weight: 600;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 4px;
      cursor: pointer;
      white-space: nowrap;
      line-height: 1;
    }
    .p4-live-btn:hover:not(:disabled) {
      background: linear-gradient(180deg, #ffffff 0%, #e4eef9 100%);
      border-color: #5d7ba1;
      color: #0f294a;
    }
    .p4-live-btn:active:not(:disabled) {
      background: #cde1f8;
      border-color: #3366aa;
    }
    .p4-live-btn.primary {
      background: var(--tia-btn-primary-bg, linear-gradient(180deg, #4b7bb5 0%, #2d5991 100%));
      border-color: var(--tia-btn-primary-border, #1d406b);
      color: #ffffff;
    }
    .p4-live-btn.primary:hover:not(:disabled) {
      background: linear-gradient(180deg, #5688c4 0%, #3464a0 100%);
      border-color: #163358;
      color: #ffffff;
    }
    .p4-live-btn.crit,
    .p4-live-btn.danger {
      background: linear-gradient(180deg, #d64545 0%, #b12626 100%);
      border-color: #851a1a;
      color: #ffffff;
    }
    .p4-live-btn.crit:hover:not(:disabled),
    .p4-live-btn.danger:hover:not(:disabled) {
      background: linear-gradient(180deg, #e15252 0%, #bf2d2d 100%);
      border-color: #6d1313;
      color: #ffffff;
    }
    .p4-live-btn.sm {
      height: 20px;
      padding: 0 7px;
      font-size: 10.5px;
    }
    .p4-live-btn:disabled {
      opacity: 0.48;
      cursor: not-allowed;
    }

    /* Dense 22px WinCC Data Table Styling */
    .p4-live-table,
    .p4-live-host .data-table,
    .p4-live-host .tia-grid {
      width: 100%;
      border-collapse: collapse;
      background: var(--tia-surface, #ffffff);
      border: 1px solid var(--tia-border-mid, #a4afbe);
      font-family: var(--font-sans, "Segoe UI", Tahoma, Arial, sans-serif);
      font-size: 11px;
      color: #1b222c;
    }
    .p4-live-table th,
    .p4-live-host .data-table th,
    .p4-live-host .tia-grid th {
      height: 22px;
      padding: 2px 7px;
      text-align: left;
      background: linear-gradient(180deg, #eef1f6 0%, #d9e0ea 100%);
      border-right: 1px solid #c0c9d6;
      border-bottom: 1px solid #8c97a8;
      color: #1d242e;
      font-size: 10.5px;
      font-weight: 700;
      white-space: nowrap;
    }
    .p4-live-table td,
    .p4-live-host .data-table td,
    .p4-live-host .tia-grid td {
      height: 22px;
      padding: 2px 7px;
      border-right: 1px solid var(--tia-border-light, #c8d0dc);
      border-bottom: 1px solid #d5dce6;
      color: #1b222c;
      vertical-align: middle;
    }
    .p4-live-table th:last-child,
    .p4-live-table td:last-child,
    .p4-live-host .data-table th:last-child,
    .p4-live-host .data-table td:last-child,
    .p4-live-host .tia-grid th:last-child,
    .p4-live-host .tia-grid td:last-child {
      border-right: none;
    }
    .p4-live-table tbody tr:nth-child(even),
    .p4-live-host .data-table tbody tr:nth-child(even),
    .p4-live-host .tia-grid tbody tr:nth-child(even) {
      background: #f8fafc;
    }
    .p4-live-table tbody tr:hover,
    .p4-live-host .data-table tbody tr:hover,
    .p4-live-host .tia-grid tbody tr:hover {
      background: #eaf2fb;
    }
    .p4-live-table tbody tr.selected,
    .p4-live-host .data-table tbody tr.selected,
    .p4-live-host .tia-grid tbody tr.selected {
      background: var(--tia-sel-bg, #cde1f8);
      color: #0f294a;
    }

    /* Empty, Alert, Toolbar & Pager States */
    .p4-live-empty {
      padding: 16px 12px;
      text-align: center;
      color: #596678;
      font-size: 11px;
      background: var(--tia-panel, #f4f6f9);
      border: 1px solid var(--tia-border-light, #c8d0dc);
      border-radius: 1px;
    }
    .p4-live-err {
      padding: 6px 9px;
      border: 1px solid #df8686;
      border-left: 3px solid #c42b2b;
      border-radius: 1px;
      background: #fdf2f2;
      color: #9c1f1f;
      font-size: 11px;
    }
    .p4-live-ok {
      padding: 6px 9px;
      border: 1px solid #7ec495;
      border-left: 3px solid #1f7a3e;
      border-radius: 1px;
      background: #f2faf4;
      color: #175c2f;
      font-size: 11px;
    }
    .p4-live-toolbar {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
      min-height: 28px;
      padding: 4px 8px;
      border-bottom: 1px solid var(--tia-border-mid, #a4afbe);
      background: var(--tia-chrome-alt, #e8edf4);
    }
    .p4-live-pager {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      padding: 5px 8px;
      border-top: 1px solid var(--tia-border-mid, #a4afbe);
      background: var(--tia-panel, #f4f6f9);
      font-size: 10.5px;
      color: #49576a;
    }

    /* Standalone-safe WinCC fallback styling for host primitives */
    .p4-live-host .view-header {
      background: var(--tia-surface, #ffffff);
      border: 1px solid var(--tia-border-mid, #a4afbe);
      border-left: 3px solid #2d5991;
      border-radius: 1px;
      padding: 6px 10px;
      margin-bottom: 0;
    }
    .p4-live-host .view-title {
      font-size: 12.5px;
      font-weight: 700;
      color: #1d242e;
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .p4-live-host .view-sub {
      font-size: 11px;
      color: #596678;
      margin-top: 2px;
    }
    .p4-live-host .panel {
      background: var(--tia-surface, #ffffff);
      border: 1px solid var(--tia-border-mid, #a4afbe);
      border-radius: 1px;
      box-shadow: none;
    }
    .p4-live-host .panel-head {
      min-height: 25px;
      padding: 3px 8px;
      background: linear-gradient(180deg, #e8edf4 0%, #dce3ec 100%);
      border-bottom: 1px solid var(--tia-border-mid, #a4afbe);
    }
    .p4-live-host .panel-head .pane-title {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      color: #1d242e;
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.02em;
    }
    .p4-live-host .panel-body {
      padding: 8px 10px;
      background: var(--tia-surface, #ffffff);
    }
    .p4-live-host .kpi-card {
      background: var(--tia-surface, #ffffff);
      border: 1px solid var(--tia-border-mid, #a4afbe);
      border-radius: 1px;
      padding: 7px 9px;
    }
    .p4-live-host .kpi-label {
      font-size: 10px;
      font-weight: 700;
      color: #49576a;
      text-transform: uppercase;
      letter-spacing: 0.03em;
    }
    .p4-live-host .kpi-value {
      font-size: 17px;
      font-weight: 700;
      color: #1b222c;
      font-family: var(--font-mono, Consolas, "Courier New", monospace);
    }
    .p4-live-host .kpi-meta {
      font-size: 10.5px;
      color: #596678;
    }
    .p4-live-host .btn,
    .p4-live-host .tia-btn {
      height: 23px;
      padding: 0 9px;
      background: var(--tia-btn-std-bg, linear-gradient(180deg, #f8f9fb 0%, #d9e0ea 100%));
      border: 1px solid var(--tia-btn-std-border, #8693a4);
      border-radius: 1px;
      color: #1b222c;
      font-family: var(--font-sans, "Segoe UI", Tahoma, Arial, sans-serif);
      font-size: 11px;
      font-weight: 600;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 4px;
    }
    .p4-live-host .btn:hover:not(:disabled),
    .p4-live-host .tia-btn:hover:not(:disabled) {
      background: linear-gradient(180deg, #ffffff 0%, #e4eef9 100%);
      border-color: #5d7ba1;
      color: #0f294a;
    }
    .p4-live-host .btn.primary,
    .p4-live-host .tia-btn.primary {
      background: var(--tia-btn-primary-bg, linear-gradient(180deg, #4b7bb5 0%, #2d5991 100%));
      border-color: var(--tia-btn-primary-border, #1d406b);
      color: #ffffff;
    }
    .p4-live-host .btn.primary:hover:not(:disabled),
    .p4-live-host .tia-btn.primary:hover:not(:disabled) {
      background: linear-gradient(180deg, #5688c4 0%, #3464a0 100%);
      border-color: #163358;
      color: #ffffff;
    }
    .p4-live-host .btn.crit,
    .p4-live-host .tia-btn.danger {
      background: linear-gradient(180deg, #d64545 0%, #b12626 100%);
      border-color: #851a1a;
      color: #ffffff;
    }
    .p4-live-host .btn.crit:hover:not(:disabled),
    .p4-live-host .tia-btn.danger:hover:not(:disabled) {
      background: linear-gradient(180deg, #e15252 0%, #bf2d2d 100%);
      border-color: #6d1313;
      color: #ffffff;
    }
    .p4-live-host .btn.sm,
    .p4-live-host .tia-btn.sm {
      height: 20px;
      padding: 0 7px;
      font-size: 10.5px;
    }
    .p4-live-host .seg-group {
      border: 1px solid #8c97a8;
      border-radius: 1px;
      background: #f4f6f9;
    }
    .p4-live-host .seg-btn {
      height: 21px;
      font-size: 11px;
      font-weight: 600;
      color: #2c3d52;
      border-radius: 0;
    }
    .p4-live-host .seg-btn.active {
      background: #3366aa;
      color: #ffffff;
    }
    .p4-live-host .chip {
      border-radius: 1px;
      min-height: 18px;
      padding: 0 6px;
      font-size: 10px;
      font-weight: 700;
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }
    .p4-live-host .input,
    .p4-live-host .textarea,
    .p4-live-host .tb-select {
      background-color: #ffffff;
      border: 1px solid #8c97a8;
      border-radius: 1px;
      color: #1b222c;
      font-family: var(--font-sans, "Segoe UI", Tahoma, Arial, sans-serif);
      font-size: 11.5px;
    }
    .p4-live-host .input:focus,
    .p4-live-host .textarea:focus,
    .p4-live-host .tb-select:focus {
      border-color: #3366aa;
      box-shadow: 0 0 0 1px rgba(51, 102, 170, 0.20);
      outline: none;
    }

    /* Scoped Live Device Inspector Dock Mode & WinCC Engineering Styles */
    .app-shell[data-inspector-mode="live-device"] #dockTabCopilot {
      opacity: 0.45;
      pointer-events: none;
      cursor: not-allowed;
    }
    .app-shell[data-inspector-mode="live-device"] #toggleCopilotBtn {
      display: none !important;
    }
    .p4s-insp-dev-name {
      font-family: var(--font-sans, "Segoe UI", Tahoma, Arial, sans-serif);
      font-size: 12.5px;
      font-weight: 700;
      color: #1d242e;
      line-height: 1.25;
      margin-bottom: 2px;
      word-break: break-word;
    }
    .p4s-insp-dev-sub {
      font-family: var(--font-mono, Consolas, "Courier New", monospace);
      font-size: 10.5px;
      color: #596678;
      margin-bottom: 8px;
      word-break: break-word;
    }
    .p4s-insp-err {
      margin-top: 6px;
      padding: 4px 7px;
      font-size: 10.5px;
      border: 1px solid #df8686;
      border-left: 3px solid #c42b2b;
      border-radius: 1px;
      background: #fdf2f2;
      color: #9c1f1f;
      word-break: break-word;
    }
    .p4s-insp-tags-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      margin: 8px 0 5px;
      padding: 3px 6px;
      background: linear-gradient(180deg, #e8edf4 0%, #dce3ec 100%);
      border: 1px solid var(--tia-border-mid, #a4afbe);
      border-radius: 1px;
      color: #1d242e;
      font-size: 10.5px;
      font-weight: 700;
    }
    .p4s-insp-tag-tools {
      display: flex;
      flex-direction: column;
      gap: 5px;
      margin-bottom: 6px;
    }
    .p4s-insp-filter-row {
      display: flex;
      align-items: center;
      gap: 4px;
      flex-wrap: wrap;
    }
    .p4s-insp-fpill {
      height: 20px;
      padding: 0 6px;
      font-size: 10px;
      font-family: var(--font-mono, Consolas, "Courier New", monospace);
      font-weight: 600;
      background: linear-gradient(180deg, #f8f9fb 0%, #e1e7f0 100%);
      border: 1px solid var(--tia-border-mid, #a4afbe);
      border-radius: 1px;
      color: #2c3d52;
      cursor: pointer;
    }
    .p4s-insp-fpill:hover {
      border-color: #76a3d8;
      background: #e4eef9;
      color: #0f294a;
    }
    .p4s-insp-fpill.active {
      border-color: #244d85;
      background: #3366aa;
      color: #ffffff;
    }
    .p4s-insp-tag-list {
      border: 1px solid var(--tia-border-mid, #a4afbe);
      border-radius: 1px;
      background: var(--tia-surface, #ffffff);
      max-height: 268px;
      overflow-y: auto;
      margin-bottom: 8px;
    }
    .p4s-insp-tag-row {
      min-height: 22px;
      padding: 4px 7px;
      border-bottom: 1px solid var(--tia-border-light, #c8d0dc);
      background: #ffffff;
      cursor: pointer;
      transition: background 100ms ease;
    }
    .p4s-insp-tag-row:nth-child(even) {
      background: #f8fafc;
    }
    .p4s-insp-tag-row:last-child {
      border-bottom: none;
    }
    .p4s-insp-tag-row:hover {
      background: #eaf2fb;
    }
    .p4s-insp-tag-row.focused {
      background: var(--tia-sel-bg, #cde1f8);
      box-shadow: inset 2px 0 0 #2d5991;
    }
    .p4s-insp-tag-top {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 6px;
    }
    .p4s-insp-tag-name {
      font-family: var(--font-mono, Consolas, "Courier New", monospace);
      font-size: 10.5px;
      font-weight: 700;
      color: #1b222c;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      min-width: 0;
      flex: 1;
    }
    .p4s-insp-tag-val {
      font-family: var(--font-mono, Consolas, "Courier New", monospace);
      font-size: 11px;
      font-weight: 700;
      color: #1d406b;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .p4s-insp-tag-meta {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 5px;
      margin-top: 2px;
      font-size: 9.5px;
      color: #596678;
      flex-wrap: wrap;
    }
    .p4s-insp-actions {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 5px;
      margin-bottom: 6px;
    }
    .p4s-insp-overview-card {
      padding: 6px 8px;
      border: 1px solid var(--tia-border-mid, #a4afbe);
      border-radius: 1px;
      background: var(--tia-panel, #f4f6f9);
      margin-bottom: 6px;
      cursor: pointer;
      color: #1b222c;
    }
    .p4s-insp-overview-card:hover {
      border-color: #76a3d8;
      background: #cde1f8;
    }
  `;
  rootDoc.head.appendChild(style);
}

export function buildProjectBannerHtml({
  sectionBadge = 'LIVE PROJECT DATA',
  projects = [],
  activeProjectId = '',
  activeProjectName = '',
  extraHtml = '',
} = {}) {
  const opts = projects.length
    ? projects.map((p) => `<option value="${escHtml(p.id)}" ${p.id === activeProjectId ? 'selected' : ''}>${escHtml(p.name || p.id)} (${Number(p.deviceCount || 0)} dev · ${Number(p.tagCount || 0)} tags)</option>`).join('')
    : (activeProjectId ? `<option value="${escHtml(activeProjectId)}" selected>${escHtml(activeProjectName || activeProjectId)}</option>` : '');

  return `
    <div class="p4-live-divider-bar tia-subbar">
      <div class="p4-live-divider-left">
        <span class="chip ok">${escHtml(sectionBadge)}</span>
        <strong class="p4-live-divider-title">Real-Time Project Runtime</strong>
        <span class="p4-live-divider-sub">Live SQLite &amp; Field Device Tags · Modular Reuse</span>
      </div>
      <div class="p4-live-divider-right">
        <label style="font-size:10.5px;font-weight:600;color:#364252;">Active Project:</label>
        <select class="tb-select tia-select" data-p4-proj-select aria-label="Select Live SCADA Project" style="min-width:190px;max-width:260px;height:23px;font-size:11px;">
          <option value="">— Select SCADA Project —</option>
          ${opts}
        </select>
        ${extraHtml}
      </div>
    </div>`;
}

export function bindProjectSelector(root, projects, onSelectProject) {
  const sel = root?.querySelector('[data-p4-proj-select]');
  if (!sel || typeof onSelectProject !== 'function') return;
  sel.addEventListener('change', () => {
    const id = String(sel.value || '').trim();
    const found = projects.find((p) => p.id === id) || (id ? { id, name: id } : null);
    onSelectProject(found);
  });
}

export function triggerUrlDownload(url) {
  const a = document.createElement('a');
  a.href = url;
  a.target = '_blank';
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}
