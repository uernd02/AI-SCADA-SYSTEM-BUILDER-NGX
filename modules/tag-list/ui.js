// High-scale Engineering Tag List UI module.
// Strictly uses CSS variables from /css/tokens.css and classes from /css/workstation.css.
// Crisp in BOTH Daylight Light and Dark Graphite themes. ZERO hardcoded devices or tags.

const STYLE_ID = 'ngx-mod-tag-list-styles';

function ensureStyles() {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .mod-tl-root { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
    .mod-tl-kpi-strip {
      display: grid;
      grid-template-columns: repeat(5, minmax(0, 1fr));
      gap: 8px;
    }
    @media (max-width: 1120px) {
      .mod-tl-kpi-strip { grid-template-columns: repeat(3, minmax(0, 1fr)); }
    }
    @media (max-width: 680px) {
      .mod-tl-kpi-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    }
    .mod-tl-toolbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      padding: 8px 10px;
      background: var(--bg-panel);
      border: 1px solid var(--border-subtle);
      border-radius: var(--radius-xs);
    }
    .mod-tl-search { flex: 1 1 200px; min-width: 160px; max-width: 320px; }
    .mod-tl-select { min-width: 120px; max-width: 185px; height: 28px; line-height: 26px; }
    .mod-tl-toggle {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      height: 28px;
      padding: 0 8px;
      border: 1px solid var(--border-subtle);
      border-radius: var(--radius-xs);
      background: var(--bg-input);
      color: var(--text-secondary);
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
      user-select: none;
    }
    .mod-tl-toggle input { accent-color: var(--flow-cyan); cursor: pointer; }
    .mod-tl-sort-btn {
      background: none;
      border: none;
      color: inherit;
      font: inherit;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 0;
    }
    .mod-tl-sort-btn:hover { color: var(--flow-cyan); }
    .mod-tl-sort-ind { color: var(--flow-cyan); font-size: 9px; }
    .mod-tl-val-cell {
      font-family: var(--font-mono);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      text-align: right;
    }
    .mod-tl-unit { color: var(--text-muted); font-size: 10px; margin-left: 3px; }
    .mod-tl-addr {
      font-family: var(--font-mono);
      font-size: 10.5px;
      color: var(--text-secondary);
      max-width: 190px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .mod-tl-note-view {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      min-width: 170px;
    }
    .mod-tl-note-text {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
      flex: 1;
    }
    .mod-tl-note-desc {
      font-size: 10.5px;
      color: var(--text-secondary);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      max-width: 220px;
    }
    .mod-tl-note-edit {
      display: flex;
      flex-direction: column;
      gap: 4px;
      min-width: 210px;
      padding: 4px;
      background: var(--bg-elevated);
      border: 1px solid var(--flow-cyan-border);
      border-radius: var(--radius-xs);
    }
    .mod-tl-note-actions {
      display: flex;
      gap: 4px;
      justify-content: flex-end;
    }
    .mod-tl-pager {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 8px;
      padding: 7px 10px;
      background: var(--bg-elevated);
      border-top: 1px solid var(--border-hairline);
      font-size: 11px;
      color: var(--text-secondary);
    }
    .mod-tl-pager-controls {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      flex-wrap: wrap;
    }
    .mod-tl-status-bar {
      padding: 6px 10px;
      border-radius: var(--radius-xs);
      font-size: 11px;
      border: 1px solid var(--flow-cyan-border);
      background: var(--flow-cyan-bg);
      color: var(--flow-cyan);
    }
    .mod-tl-table tbody tr { cursor: default; }
  `;
  document.head.appendChild(style);
}

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatLiveValue(value) {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '—';
    return Number.isInteger(value) ? String(value) : value.toFixed(3).replace(/\.?0+$/, '');
  }
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function formatWriteRange(tag) {
  if (!tag.writeEnabled) return '—';
  const hasMin = tag.writeMin !== null && tag.writeMin !== undefined;
  const hasMax = tag.writeMax !== null && tag.writeMax !== undefined;
  if (!hasMin && !hasMax) return 'Unbounded';
  if (hasMin && hasMax) return `${tag.writeMin} .. ${tag.writeMax}`;
  if (hasMin) return `≥ ${tag.writeMin}`;
  return `≤ ${tag.writeMax}`;
}

function qualityBadgeHtml(quality, error) {
  const q = String(quality || 'DISCONNECTED').toUpperCase();
  let cls = 'chip';
  let dot = '';
  if (q === 'GOOD') {
    cls = 'chip ok';
    dot = '<span class="sdot ok"></span>';
  } else if (q === 'STALE') {
    cls = 'chip warn';
    dot = '<span class="sdot warn"></span>';
  } else if (q === 'BAD') {
    cls = 'chip crit';
    dot = '<span class="sdot crit"></span>';
  }
  const titleAttr = error ? ` title="${esc(error)}"` : '';
  return `<span class="${cls}"${titleAttr}>${dot}${esc(q)}</span>`;
}

function accessBadgeHtml(access, writeEnabled) {
  if (access === 'read-write') return '<span class="chip cyan">R/W</span>';
  if (access === 'write' || writeEnabled) return '<span class="chip warn">WRITE</span>';
  return '<span class="chip">READ</span>';
}

function openCommAndTags(ctx) {
  if (typeof ctx?.openCommSetup === 'function') {
    ctx.openCommSetup();
    return;
  }
  if (typeof ctx?.navigate === 'function') {
    ctx.navigate('comm');
    return;
  }
  if (typeof ctx?.onNavigate === 'function') {
    ctx.onNavigate('comm');
    return;
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('ngx:open-comm-setup', { detail: { projectId: ctx?.projectId || '' } }));
    const commNav = document.querySelector('[data-view="comm"], [data-view="merge-comm"], #navComm');
    if (commNav && typeof commNav.click === 'function') {
      commNav.click();
    }
  }
}

const mountedInstances = new WeakMap();

export function unmountModule(pane) {
  if (!pane) return;
  const inst = mountedInstances.get(pane);
  if (!inst) return;
  inst.destroyed = true;
  if (inst.refreshTimer) {
    clearInterval(inst.refreshTimer);
    inst.refreshTimer = null;
  }
  if (inst.searchTimer) {
    clearTimeout(inst.searchTimer);
    inst.searchTimer = null;
  }
  if (inst.abortController) {
    try { inst.abortController.abort(); } catch { /* ignore */ }
    inst.abortController = null;
  }
  mountedInstances.delete(pane);
  pane.innerHTML = '';
}

export async function renderModule(pane, ctx = {}) {
  if (!pane) return;
  unmountModule(pane);
  ensureStyles();

  const apiBase = String(ctx?.apiBase || '/api/modules/tag-list').replace(/\/+$/, '');
  const projectId = String(ctx?.projectId || '').trim();

  const state = {
    destroyed: false,
    projectId,
    q: '',
    deviceId: '',
    protocol: '',
    access: '',
    quality: '',
    writableOnly: false,
    sort: 'tag',
    dir: 'asc',
    page: 1,
    limit: 50,
    loading: false,
    error: '',
    notice: '',
    editingTag: null,
    editGroup: '',
    editDesc: '',
    savingNote: false,
    data: null,
    refreshTimer: null,
    searchTimer: null,
    abortController: null,
  };

  mountedInstances.set(pane, state);

  pane.innerHTML = `
    <div class="mod-tl-root">
      <div class="view-header">
        <div>
          <div class="view-title">
            <span>Tag List</span>
            <span class="chip cyan" data-tl-sync-chip>LIVE DIRECTORY</span>
          </div>
          <div class="view-sub">High-scale searchable engineering tag directory with live telemetry quality, protocol addresses, and non-destructive area notes.</div>
        </div>
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <button type="button" class="btn sm" data-tl-action="refresh">Refresh</button>
          <button type="button" class="btn sm" data-tl-action="export-csv">Export CSV</button>
          <button type="button" class="btn sm" data-tl-action="export-json">Export JSON</button>
          <button type="button" class="btn sm primary" data-tl-action="open-comm">Open Comm &amp; Tags</button>
        </div>
      </div>

      <div class="mod-tl-kpi-strip" data-tl-kpis></div>

      <div class="mod-tl-toolbar" data-tl-toolbar>
        <input type="search" class="input mod-tl-search" data-tl-filter="q" placeholder="Search tag, device, address, unit, group, note..." aria-label="Search tags" />
        <select class="tb-select mod-tl-select" data-tl-filter="deviceId" aria-label="Filter by device">
          <option value="">All Devices</option>
        </select>
        <select class="tb-select mod-tl-select" data-tl-filter="protocol" aria-label="Filter by protocol">
          <option value="">All Protocols</option>
        </select>
        <select class="tb-select mod-tl-select" data-tl-filter="access" aria-label="Filter by access">
          <option value="">All Access</option>
          <option value="read">Read Only</option>
          <option value="read-write">Read / Write</option>
          <option value="write">Write Only</option>
        </select>
        <select class="tb-select mod-tl-select" data-tl-filter="quality" aria-label="Filter by quality">
          <option value="">All Quality</option>
          <option value="GOOD">GOOD</option>
          <option value="STALE">STALE</option>
          <option value="BAD">BAD</option>
          <option value="DISCONNECTED">DISCONNECTED</option>
        </select>
        <label class="mod-tl-toggle">
          <input type="checkbox" data-tl-filter="writableOnly" />
          <span>Writable Only</span>
        </label>
        <select class="tb-select" style="width:94px;height:28px;line-height:26px;" data-tl-filter="limit" aria-label="Rows per page">
          <option value="25">25 / pg</option>
          <option value="50" selected>50 / pg</option>
          <option value="100">100 / pg</option>
          <option value="250">250 / pg</option>
        </select>
        <button type="button" class="btn sm" data-tl-action="clear-filters">Clear</button>
      </div>

      <div data-tl-feedback></div>

      <div class="panel" style="margin-bottom:0;">
        <div class="panel-head">
          <span class="pane-title">Registered Project Tags</span>
          <span class="chip" data-tl-count-chip>0 tags</span>
        </div>
        <div class="table-wrap" data-tl-table-wrap>
          <div class="ngx-loading-state">Loading registered project tags…</div>
        </div>
        <div class="mod-tl-pager" data-tl-pager></div>
      </div>
    </div>
  `;

  const kpisEl = pane.querySelector('[data-tl-kpis]');
  const feedbackEl = pane.querySelector('[data-tl-feedback]');
  const tableWrapEl = pane.querySelector('[data-tl-table-wrap]');
  const pagerEl = pane.querySelector('[data-tl-pager]');
  const countChipEl = pane.querySelector('[data-tl-count-chip]');
  const syncChipEl = pane.querySelector('[data-tl-sync-chip]');

  const qInput = pane.querySelector('[data-tl-filter="q"]');
  const deviceSelect = pane.querySelector('[data-tl-filter="deviceId"]');
  const protocolSelect = pane.querySelector('[data-tl-filter="protocol"]');
  const accessSelect = pane.querySelector('[data-tl-filter="access"]');
  const qualitySelect = pane.querySelector('[data-tl-filter="quality"]');
  const writableToggle = pane.querySelector('[data-tl-filter="writableOnly"]');
  const limitSelect = pane.querySelector('[data-tl-filter="limit"]');

  function buildQueryParams(includePagination = true) {
    const params = new URLSearchParams();
    if (state.projectId) params.set('projectId', state.projectId);
    if (state.q) params.set('q', state.q);
    if (state.deviceId) params.set('deviceId', state.deviceId);
    if (state.protocol) params.set('protocol', state.protocol);
    if (state.access) params.set('access', state.access);
    if (state.quality) params.set('quality', state.quality);
    if (state.writableOnly) params.set('writableOnly', '1');
    params.set('sort', state.sort);
    params.set('dir', state.dir);
    if (includePagination) {
      params.set('page', String(state.page));
      params.set('limit', String(state.limit));
    }
    return params;
  }

  function renderFeedback() {
    if (state.error) {
      feedbackEl.innerHTML = `<div class="ngx-error-banner">${esc(state.error)}</div>`;
    } else if (state.notice) {
      feedbackEl.innerHTML = `<div class="mod-tl-status-bar">${esc(state.notice)}</div>`;
    } else {
      feedbackEl.innerHTML = '';
    }
  }

  function renderKpis(summary) {
    const s = summary || {
      totalTags: 0,
      totalDevices: 0,
      connectedDevices: 0,
      readableTags: 0,
      writableTags: 0,
      goodQualityNow: 0,
      staleCount: 0,
      badCount: 0,
      disconnectedCount: 0,
    };
    const qualityCardCls = s.badCount > 0 ? 'kpi-card crit' : (s.staleCount > 0 ? 'kpi-card warn' : 'kpi-card');
    kpisEl.innerHTML = `
      <div class="kpi-card">
        <div class="kpi-label"><span>Total Registered Tags</span></div>
        <div class="kpi-value">${s.totalTags.toLocaleString()}</div>
        <div class="kpi-meta">Exact project mappings</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label"><span>Devices</span></div>
        <div class="kpi-value">${s.totalDevices.toLocaleString()}</div>
        <div class="kpi-meta">${s.connectedDevices.toLocaleString()} connected now</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label"><span>Readable Tags</span></div>
        <div class="kpi-value">${s.readableTags.toLocaleString()}</div>
        <div class="kpi-meta">Read &amp; Read/Write</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label"><span>Writable Tags</span></div>
        <div class="kpi-value">${s.writableTags.toLocaleString()}</div>
        <div class="kpi-meta">Write-enabled setpoints</div>
      </div>
      <div class="${qualityCardCls}">
        <div class="kpi-label"><span>Good Quality Now</span></div>
        <div class="kpi-value">${s.goodQualityNow.toLocaleString()}</div>
        <div class="kpi-meta">Stale: ${s.staleCount} · Bad: ${s.badCount} · Off: ${s.disconnectedCount}</div>
      </div>
    `;
  }

  function syncFacetDropdowns(facets) {
    if (!facets) return;

    const currentDev = state.deviceId;
    const devOpts = ['<option value="">All Devices</option>'].concat(
      (facets.devices || []).map((d) => {
        const label = `${d.name} (${d.tagCount})`;
        return `<option value="${esc(d.id)}"${d.id === currentDev ? ' selected' : ''}>${esc(label)}</option>`;
      })
    );
    deviceSelect.innerHTML = devOpts.join('');
    deviceSelect.value = currentDev;

    const currentProto = state.protocol;
    const protoOpts = ['<option value="">All Protocols</option>'].concat(
      (facets.protocols || []).map((p) => (
        `<option value="${esc(p)}"${p === currentProto ? ' selected' : ''}>${esc(p)}</option>`
      ))
    );
    protocolSelect.innerHTML = protoOpts.join('');
    protocolSelect.value = currentProto;
  }

  function sortIndicator(col) {
    if (state.sort !== col) return '<span class="mod-tl-sort-ind" style="opacity:0.35;">⇅</span>';
    return `<span class="mod-tl-sort-ind">${state.dir === 'asc' ? '▲' : '▼'}</span>`;
  }

  function renderTableAndPager() {
    const payload = state.data;
    if (!payload) return;

    const summary = payload.summary || {};
    const items = Array.isArray(payload.items) ? payload.items : [];
    const pg = payload.pagination || { page: 1, limit: state.limit, total: 0, totalPages: 1, hasPrev: false, hasNext: false };

    countChipEl.textContent = `${pg.total.toLocaleString()} matching · ${(summary.totalTags || 0).toLocaleString()} total`;
    if (payload.tsMs) {
      syncChipEl.textContent = `SYNC ${new Date(payload.tsMs).toLocaleTimeString()}`;
    }

    if ((summary.totalTags || 0) === 0) {
      tableWrapEl.innerHTML = `
        <div class="ngx-empty-state" style="margin:12px;">
          <div style="font-weight:700;color:var(--text-primary);margin-bottom:4px;">No Real Tags Registered in This Project Yet</div>
          <div style="margin-bottom:10px;">Configure real industrial devices and register tag mappings in Communication Setup to populate the Tag List.</div>
          <button type="button" class="btn sm primary" data-tl-action="open-comm">Open Comm &amp; Tags</button>
        </div>
      `;
      pagerEl.innerHTML = '<span>0 registered tags</span><span></span>';
      return;
    }

    if (items.length === 0) {
      tableWrapEl.innerHTML = `
        <div class="ngx-empty-state" style="margin:12px;">
          No tags match the current filter criteria.
        </div>
      `;
    } else {
      const rowsHtml = items.map((t) => {
        const isEditing = state.editingTag === t.tag;
        const valText = formatLiveValue(t.value);
        const unitHtml = t.unit && valText !== '—' ? `<span class="mod-tl-unit">${esc(t.unit)}</span>` : (t.unit ? `<span class="mod-tl-unit">(${esc(t.unit)})</span>` : '');
        const noteCellHtml = isEditing
          ? `
            <div class="mod-tl-note-edit">
              <input type="text" class="input" data-tl-note-group placeholder="Area / Group (e.g. Chiller Plant)" value="${esc(state.editGroup)}" maxlength="120" />
              <input type="text" class="input" data-tl-note-desc placeholder="Engineering note..." value="${esc(state.editDesc)}" maxlength="500" />
              <div class="mod-tl-note-actions">
                <button type="button" class="btn sm primary" data-tl-action="save-note" data-tag="${esc(t.tag)}" ${state.savingNote ? 'disabled' : ''}>${state.savingNote ? 'Saving…' : 'Save'}</button>
                <button type="button" class="btn sm" data-tl-action="cancel-note" ${state.savingNote ? 'disabled' : ''}>Cancel</button>
              </div>
            </div>
          `
          : `
            <div class="mod-tl-note-view">
              <div class="mod-tl-note-text">
                ${t.groupLabel ? `<span class="chip cyan" style="align-self:flex-start;">${esc(t.groupLabel)}</span>` : ''}
                ${t.description ? `<span class="mod-tl-note-desc" title="${esc(t.description)}">${esc(t.description)}</span>` : (!t.groupLabel ? '<span style="color:var(--text-muted);">—</span>' : '')}
              </div>
              <button type="button" class="btn sm" data-tl-action="edit-note" data-tag="${esc(t.tag)}" data-group="${esc(t.groupLabel)}" data-desc="${esc(t.description)}">Edit</button>
            </div>
          `;

        return `
          <tr>
            <td><code>${esc(t.tag)}</code></td>
            <td>
              <div style="font-weight:600;">${esc(t.deviceName || '—')}</div>
              <div style="font-size:9.5px;color:var(--text-muted);">${esc(t.deviceState || 'disconnected')}</div>
            </td>
            <td><span class="chip">${esc(t.protocol || '—')}</span></td>
            <td><div class="mod-tl-addr" title="${esc(t.addressDisplay)}">${esc(t.addressDisplay || '—')}</div></td>
            <td><span class="num" style="color:var(--text-secondary);">${esc(t.dataType || '—')}</span></td>
            <td>${accessBadgeHtml(t.access, t.writeEnabled)}</td>
            <td class="num" style="white-space:nowrap;color:var(--text-secondary);">${esc(formatWriteRange(t))}</td>
            <td class="mod-tl-val-cell">${esc(valText)}${unitHtml}</td>
            <td>${qualityBadgeHtml(t.quality, t.error)}</td>
            <td>${noteCellHtml}</td>
          </tr>
        `;
      }).join('');

      tableWrapEl.innerHTML = `
        <table class="data-table compact mod-tl-table">
          <thead>
            <tr>
              <th><button type="button" class="mod-tl-sort-btn" data-tl-sort="tag">Tag Name ${sortIndicator('tag')}</button></th>
              <th><button type="button" class="mod-tl-sort-btn" data-tl-sort="deviceName">Device ${sortIndicator('deviceName')}</button></th>
              <th><button type="button" class="mod-tl-sort-btn" data-tl-sort="protocol">Protocol ${sortIndicator('protocol')}</button></th>
              <th>Address</th>
              <th>Type</th>
              <th>Access</th>
              <th>Write Range</th>
              <th class="num-col">Live Value</th>
              <th><button type="button" class="mod-tl-sort-btn" data-tl-sort="quality">Quality ${sortIndicator('quality')}</button></th>
              <th>Area / Group &amp; Note</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      `;
    }

    const startRow = pg.total === 0 ? 0 : ((pg.page - 1) * pg.limit) + 1;
    const endRow = Math.min(pg.total, pg.page * pg.limit);
    pagerEl.innerHTML = `
      <span class="num">Showing ${startRow.toLocaleString()}–${endRow.toLocaleString()} of ${pg.total.toLocaleString()} tags</span>
      <div class="mod-tl-pager-controls">
        <button type="button" class="btn sm" data-tl-page="1" ${!pg.hasPrev ? 'disabled' : ''}>First</button>
        <button type="button" class="btn sm" data-tl-page="${Math.max(1, pg.page - 1)}" ${!pg.hasPrev ? 'disabled' : ''}>Prev</button>
        <span class="chip">Page ${pg.page} / ${Math.max(1, pg.totalPages)}</span>
        <button type="button" class="btn sm" data-tl-page="${Math.min(pg.totalPages, pg.page + 1)}" ${!pg.hasNext ? 'disabled' : ''}>Next</button>
        <button type="button" class="btn sm" data-tl-page="${Math.max(1, pg.totalPages)}" ${!pg.hasNext ? 'disabled' : ''}>Last</button>
      </div>
    `;
  }

  async function fetchTags({ silent = false } = {}) {
    if (state.destroyed) return;
    if (!state.projectId) {
      state.error = 'No active project selected. Select or create a project to view its registered Tag List.';
      renderFeedback();
      renderKpis(null);
      tableWrapEl.innerHTML = '<div class="ngx-empty-state" style="margin:12px;">Select a project to load its real tag directory.</div>';
      return;
    }

    if (state.abortController) {
      try { state.abortController.abort(); } catch { /* ignore */ }
    }
    const controller = new AbortController();
    state.abortController = controller;

    if (!silent) {
      state.loading = true;
    }

    try {
      const qs = buildQueryParams(true).toString();
      const resp = await fetch(`${apiBase}/tags?${qs}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      const json = await resp.json().catch(() => ({}));
      if (state.destroyed) return;
      if (!resp.ok || json.ok === false) {
        throw new Error(json.error || `Failed to load tag directory (HTTP ${resp.status}).`);
      }

      state.error = '';
      state.data = json;
      if (json.pagination?.page) {
        state.page = json.pagination.page;
      }
      renderFeedback();
      renderKpis(json.summary);
      syncFacetDropdowns(json.facets);
      renderTableAndPager();
    } catch (err) {
      if (err?.name === 'AbortError' || state.destroyed) return;
      state.error = err?.message || 'Unable to load Tag List.';
      renderFeedback();
    } finally {
      state.loading = false;
    }
  }

  async function saveInlineNote(tagName) {
    const groupInput = pane.querySelector('[data-tl-note-group]');
    const descInput = pane.querySelector('[data-tl-note-desc]');
    const groupLabel = groupInput ? groupInput.value.trim() : state.editGroup;
    const description = descInput ? descInput.value.trim() : state.editDesc;

    state.savingNote = true;
    state.editGroup = groupLabel;
    state.editDesc = description;
    renderTableAndPager();

    try {
      const resp = await fetch(`${apiBase}/notes`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          projectId: state.projectId,
          tagName,
          groupLabel,
          description,
        }),
      });
      const json = await resp.json().catch(() => ({}));
      if (!resp.ok || json.ok === false) {
        throw new Error(json.error || `Failed to save note (HTTP ${resp.status}).`);
      }

      state.editingTag = null;
      state.editGroup = '';
      state.editDesc = '';
      state.savingNote = false;
      state.notice = `Saved engineering note for ${tagName}.`;
      state.error = '';
      renderFeedback();
      setTimeout(() => {
        if (!state.destroyed && state.notice.includes(tagName)) {
          state.notice = '';
          renderFeedback();
        }
      }, 3000);
      await fetchTags({ silent: true });
    } catch (err) {
      state.savingNote = false;
      state.error = err?.message || 'Failed to save engineering note.';
      renderFeedback();
      renderTableAndPager();
    }
  }

  function triggerDownload(endpoint) {
    if (!state.projectId) return;
    const qs = buildQueryParams(false).toString();
    const url = `${apiBase}/${endpoint}?${qs}`;
    const a = document.createElement('a');
    a.href = url;
    a.download = '';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  // Filter event bindings
  qInput.addEventListener('input', () => {
    state.q = qInput.value.trim();
    state.page = 1;
    if (state.searchTimer) clearTimeout(state.searchTimer);
    state.searchTimer = setTimeout(() => fetchTags(), 220);
  });

  deviceSelect.addEventListener('change', () => {
    state.deviceId = deviceSelect.value;
    state.page = 1;
    fetchTags();
  });

  protocolSelect.addEventListener('change', () => {
    state.protocol = protocolSelect.value;
    state.page = 1;
    fetchTags();
  });

  accessSelect.addEventListener('change', () => {
    state.access = accessSelect.value;
    state.page = 1;
    fetchTags();
  });

  qualitySelect.addEventListener('change', () => {
    state.quality = qualitySelect.value;
    state.page = 1;
    fetchTags();
  });

  writableToggle.addEventListener('change', () => {
    state.writableOnly = writableToggle.checked;
    state.page = 1;
    fetchTags();
  });

  limitSelect.addEventListener('change', () => {
    const val = Number(limitSelect.value);
    state.limit = Number.isInteger(val) && val >= 1 ? val : 50;
    state.page = 1;
    fetchTags();
  });

  // Delegated click handlers inside pane
  pane.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target.closest('button') : null;
    if (!target) return;

    const action = target.getAttribute('data-tl-action');
    if (action === 'refresh') {
      fetchTags();
      return;
    }
    if (action === 'export-csv') {
      triggerDownload('export.csv');
      return;
    }
    if (action === 'export-json') {
      triggerDownload('export.json');
      return;
    }
    if (action === 'open-comm') {
      openCommAndTags(ctx);
      return;
    }
    if (action === 'clear-filters') {
      state.q = '';
      state.deviceId = '';
      state.protocol = '';
      state.access = '';
      state.quality = '';
      state.writableOnly = false;
      state.page = 1;
      qInput.value = '';
      deviceSelect.value = '';
      protocolSelect.value = '';
      accessSelect.value = '';
      qualitySelect.value = '';
      writableToggle.checked = false;
      fetchTags();
      return;
    }
    if (action === 'edit-note') {
      state.editingTag = target.getAttribute('data-tag') || '';
      state.editGroup = target.getAttribute('data-group') || '';
      state.editDesc = target.getAttribute('data-desc') || '';
      renderTableAndPager();
      const firstInput = pane.querySelector('[data-tl-note-group]');
      if (firstInput) firstInput.focus();
      return;
    }
    if (action === 'cancel-note') {
      state.editingTag = null;
      state.editGroup = '';
      state.editDesc = '';
      renderTableAndPager();
      return;
    }
    if (action === 'save-note') {
      const tagName = target.getAttribute('data-tag');
      if (tagName) saveInlineNote(tagName);
      return;
    }

    const sortCol = target.getAttribute('data-tl-sort');
    if (sortCol) {
      if (state.sort === sortCol) {
        state.dir = state.dir === 'asc' ? 'desc' : 'asc';
      } else {
        state.sort = sortCol;
        state.dir = 'asc';
      }
      state.page = 1;
      fetchTags();
      return;
    }

    const pageAttr = target.getAttribute('data-tl-page');
    if (pageAttr) {
      const nextPage = Number(pageAttr);
      if (Number.isInteger(nextPage) && nextPage >= 1 && nextPage !== state.page) {
        state.page = nextPage;
        fetchTags();
      }
    }
  });

  // Initial fetch & gentle live telemetry refresh (skipped while editing inline note)
  await fetchTags();
  if (!state.destroyed) {
    state.refreshTimer = setInterval(() => {
      if (state.destroyed || state.editingTag || state.loading) return;
      fetchTags({ silent: true });
    }, 3000);
  }
}
