// High-scale Industrial Event Log & Event Report UI for MERGE AI SCADA.
// Strictly uses CSS variables from /css/tokens.css & classes from /css/workstation.css.
// Crisp in BOTH Daylight Light and Dark Graphite themes. ZERO dummy/hardcoded data.

const CATEGORIES = ['ALL', 'COMM', 'WRITE', 'ALARM', 'CONFIG', 'ENTITLEMENT', 'REPORT', 'SCHEDULER', 'SYSTEM'];
const SEVERITIES = ['all', 'info', 'warn', 'error', 'critical'];

function esc(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtTs(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(Number(ms))) return '—';
  const d = new Date(Number(ms));
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function fromLocalInputValue(str) {
  if (!str) return '';
  const parsed = Date.parse(str);
  return Number.isFinite(parsed) ? String(parsed) : '';
}

function categoryChipClass(cat) {
  const up = String(cat || '').toUpperCase();
  if (up === 'COMM') return 'ok';
  if (up === 'WRITE') return 'vision';
  if (up === 'ALARM') return 'crit';
  if (up === 'CONFIG') return 'warn';
  if (up === 'ENTITLEMENT') return 'cyan';
  if (up === 'REPORT' || up === 'SCHEDULER') return 'cyan';
  return '';
}

function renderActionCell(ev) {
  const action = String(ev?.action || '');
  const upper = action.toUpperCase();
  if (upper === 'ENTITLEMENT_UNLOCK') {
    return `<span style="display:inline-flex;align-items:center;gap:5px;flex-wrap:wrap;"><span>${esc(action)}</span><span class="chip ok">UNLOCK</span></span>`;
  }
  if (upper === 'ENTITLEMENT_BASE_SAVED') {
    return `<span style="display:inline-flex;align-items:center;gap:5px;flex-wrap:wrap;"><span>${esc(action)}</span><span class="chip cyan">BASE</span></span>`;
  }
  if (String(ev?.category || '').toUpperCase() === 'ENTITLEMENT') {
    return `<span style="display:inline-flex;align-items:center;gap:5px;flex-wrap:wrap;"><span>${esc(action)}</span><span class="chip cyan">GRANT</span></span>`;
  }
  if (String(ev?.category || '').toUpperCase() === 'CONFIG') {
    return `<span style="display:inline-flex;align-items:center;gap:5px;flex-wrap:wrap;"><span>${esc(action)}</span><span class="chip warn">CFG</span></span>`;
  }
  return esc(action);
}

function renderDetailCell(ev) {
  const detailText = esc(ev?.detail || '—');
  const meta = ev?.metadata && typeof ev.metadata === 'object' ? ev.metadata : null;
  const catUpper = String(ev?.category || '').toUpperCase();
  const actionUpper = String(ev?.action || '').toUpperCase();
  const isEnt = catUpper === 'ENTITLEMENT' || actionUpper.startsWith('ENTITLEMENT_');
  if (!isEnt || !meta) return detailText;

  const features = Array.isArray(meta.targetFeatures)
    ? meta.targetFeatures
    : (meta.features && typeof meta.features === 'object' ? Object.keys(meta.features) : []);
  const tags = Array.isArray(meta.unlockedTags) && meta.unlockedTags.length
    ? meta.unlockedTags
    : (Array.isArray(meta.newlyEnabledTags) ? meta.newlyEnabledTags : []);

  if (!features.length && !tags.length) return detailText;

  const chips = [
    ...features.map((f) => `<span class="chip cyan" style="font-size:9.5px;height:18px;">${esc(f)}</span>`),
    ...tags.slice(0, 8).map((t) => `<span class="chip ok" style="font-size:9.5px;height:18px;">${esc(t)}</span>`),
    ...(tags.length > 8 ? [`<span class="chip" style="font-size:9.5px;height:18px;">+${tags.length - 8} more</span>`] : []),
  ].join(' ');

  return `<div>${detailText}</div><div style="display:flex;flex-wrap:wrap;gap:4px;margin-top:4px;">${chips}</div>`;
}

function severityChipClass(sev) {
  const low = String(sev || 'info').toLowerCase();
  if (low === 'critical' || low === 'error') return 'crit';
  if (low === 'warn') return 'warn';
  return 'cyan';
}

function resolveProjectId(ctx) {
  if (typeof ctx?.getProjectId === 'function') {
    const v = ctx.getProjectId();
    if (v) return String(v);
  }
  return String(ctx?.projectId || ctx?.runtimeProjectId || '').trim();
}

export async function renderModule(pane, ctx = {}) {
  unmountModule(pane);

  const projectId = resolveProjectId(ctx);
  const apiBase = String(ctx?.apiBase || '/api/modules/event-log').replace(/\/+$/, '');
  const abortController = new AbortController();

  const state = {
    projectId,
    category: 'ALL',
    severity: 'all',
    q: '',
    fromRaw: '',
    toRaw: '',
    page: 1,
    limit: 50,
    autoRefresh: true,
    summary: {
      total: 0,
      latestTsMs: null,
      byCategory: { COMM: 0, WRITE: 0, ALARM: 0, CONFIG: 0, ENTITLEMENT: 0, REPORT: 0, SCHEDULER: 0, SYSTEM: 0 },
      bySeverity: { info: 0, warn: 0, error: 0, critical: 0 },
    },
    events: { items: [], total: 0, page: 1, limit: 50, totalPages: 1 },
    loading: false,
    error: '',
    notice: '',
    noteActor: 'Operator',
    noteSeverity: 'info',
    noteTarget: '',
    noteDetail: '',
    submittingNote: false,
  };

  let searchTimer = null;
  let refreshTimer = null;

  pane._eventLogCleanup = () => {
    abortController.abort();
    if (searchTimer) clearTimeout(searchTimer);
    if (refreshTimer) clearInterval(refreshTimer);
  };

  async function apiFetch(pathAndQuery, options = {}) {
    const res = await fetch(`${apiBase}${pathAndQuery}`, {
      ...options,
      signal: abortController.signal,
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {}),
      },
    });
    const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `Request failed (HTTP ${res.status})`);
    }
    return data;
  }

  function buildFilterQuery({ includePagination = true } = {}) {
    const qs = new URLSearchParams();
    qs.set('projectId', state.projectId);
    if (state.category && state.category !== 'ALL') qs.set('category', state.category);
    if (state.severity && state.severity !== 'all') qs.set('severity', state.severity);
    if (state.q.trim()) qs.set('q', state.q.trim());
    const fromMs = fromLocalInputValue(state.fromRaw);
    const toMs = fromLocalInputValue(state.toRaw);
    if (fromMs) qs.set('from', fromMs);
    if (toMs) qs.set('to', toMs);
    if (includePagination) {
      qs.set('page', String(state.page));
      qs.set('limit', String(state.limit));
    }
    return qs;
  }

  async function loadData({ silent = false } = {}) {
    if (!state.projectId) {
      state.error = 'No active project selected. Select or open a SCADA project to inspect its immutable event log.';
      render();
      return;
    }
    if (!silent) {
      state.loading = true;
      state.error = '';
      render();
    }
    try {
      const qs = buildFilterQuery({ includePagination: true });
      const [eventsRes, summaryRes] = await Promise.all([
        apiFetch(`/events?${qs.toString()}`),
        apiFetch(`/summary?projectId=${encodeURIComponent(state.projectId)}`),
      ]);
      state.events = {
        items: Array.isArray(eventsRes.items) ? eventsRes.items : [],
        total: Number(eventsRes.total || 0),
        page: Number(eventsRes.page || 1),
        limit: Number(eventsRes.limit || state.limit),
        totalPages: Number(eventsRes.totalPages || 1),
      };
      state.summary = {
        total: Number(summaryRes.total || 0),
        latestTsMs: summaryRes.latestTsMs ?? null,
        byCategory: summaryRes.byCategory || state.summary.byCategory,
        bySeverity: summaryRes.bySeverity || state.summary.bySeverity,
      };
      state.error = '';
    } catch (err) {
      if (err?.name === 'AbortError') return;
      state.error = err?.message || 'Failed to load event log.';
    } finally {
      state.loading = false;
      render();
    }
  }

  function triggerExport(format) {
    if (!state.projectId) return;
    const qs = buildFilterQuery({ includePagination: false });
    qs.set('format', format);
    qs.set('tz', 'Asia/Dhaka');
    const url = `${apiBase}/export?${qs.toString()}`;
    if (format === 'html') {
      window.open(url, '_blank', 'noopener');
      state.notice = 'Opened Print Event Report HTML in a new tab.';
    } else {
      const a = document.createElement('a');
      a.href = url;
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      a.remove();
      state.notice = 'Downloading formula-safe Event Log CSV...';
    }
    render();
  }

  function render() {
    const byCat = state.summary.byCategory || {};
    const items = state.events.items || [];
    const startIdx = state.events.total === 0 ? 0 : (state.events.page - 1) * state.events.limit + 1;
    const endIdx = Math.min(state.events.total, state.events.page * state.events.limit);

    const catOptions = CATEGORIES.map((c) =>
      `<option value="${c}" ${state.category === c ? 'selected' : ''}>${c === 'ALL' ? 'All Categories' : c}</option>`
    ).join('');

    const sevOptions = SEVERITIES.map((s) =>
      `<option value="${s}" ${state.severity === s ? 'selected' : ''}>${s === 'all' ? 'All Severities' : s.toUpperCase()}</option>`
    ).join('');

    const eventRows = items.length
      ? items.map((ev) => {
          const metaTitle = ev.metadata ? JSON.stringify(ev.metadata) : '';
          return `
            <tr title="${esc(metaTitle)}">
              <td class="num-col num" style="color:var(--text-muted);">${ev.id}</td>
              <td class="ts" style="white-space:nowrap;font-size:10.5px;">${esc(fmtTs(ev.tsMs))}</td>
              <td><span class="chip ${categoryChipClass(ev.category)}">${esc(ev.category)}</span></td>
              <td><span class="chip ${severityChipClass(ev.severity)}">${esc(String(ev.severity || 'info').toUpperCase())}</span></td>
              <td class="num" style="text-align:left;font-weight:600;">${renderActionCell(ev)}</td>
              <td class="num" style="text-align:left;color:var(--text-secondary);">${esc(ev.target || '—')}</td>
              <td style="white-space:nowrap;">${esc(ev.actor || '—')}</td>
              <td style="max-width:460px;overflow-wrap:anywhere;">${renderDetailCell(ev)}</td>
            </tr>`;
        }).join('')
      : `<tr><td colspan="8" style="text-align:center;padding:20px;color:var(--text-muted);">
          No operational events recorded for this filter yet. Real device connections, tag writes, alarms, reports, configuration saves, and shift notes appear here automatically.
         </td></tr>`;

    pane.innerHTML = `
      <div class="view-header">
        <div>
          <div class="view-title">
            Immutable Event Log
            <span class="chip cyan">APPEND-ONLY AUDIT</span>
            ${state.summary.latestTsMs ? `<span class="chip">Latest: ${esc(fmtTs(state.summary.latestTsMs))}</span>` : ''}
          </div>
          <div class="view-sub">Automatic capture of real device COMM state transitions, safety-bounded writes, ISA-18.2 alarms, reports, configuration revisions, and operator shift notes.</div>
        </div>
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
          <button type="button" class="btn ${state.autoRefresh ? 'ok' : ''}" id="evAutoRefreshBtn">Auto-Refresh: ${state.autoRefresh ? 'ON' : 'OFF'}</button>
          <button type="button" class="btn" id="evRefreshBtn" ${state.loading ? 'disabled' : ''}>${state.loading ? 'Loading...' : 'Refresh'}</button>
        </div>
      </div>

      ${state.error ? `<div class="panel" style="border-color:var(--alarm-crit-border);background:var(--alarm-crit-bg);padding:8px 10px;margin-bottom:10px;color:var(--alarm-crit);font-size:12px;">${esc(state.error)}</div>` : ''}
      ${state.notice ? `<div class="panel" style="border-color:var(--status-ok-border);background:var(--status-ok-bg);padding:7px 10px;margin-bottom:10px;color:var(--status-ok);font-size:11.5px;">${esc(state.notice)}</div>` : ''}

      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px;margin-bottom:10px;">
        <div class="kpi-card" data-kpi-cat="ALL" style="cursor:pointer;${state.category === 'ALL' ? 'border-color:var(--flow-cyan);' : ''}">
          <div class="kpi-label">Total Events</div>
          <div class="kpi-value">${state.summary.total.toLocaleString()}</div>
          <div class="kpi-meta">All categories</div>
        </div>
        <div class="kpi-card" data-kpi-cat="COMM" style="cursor:pointer;${state.category === 'COMM' ? 'border-color:var(--status-ok);' : ''}">
          <div class="kpi-label">Comm Transitions <span class="chip ok">COMM</span></div>
          <div class="kpi-value">${Number(byCat.COMM || 0).toLocaleString()}</div>
          <div class="kpi-meta">Connect / Disconnect / Error</div>
        </div>
        <div class="kpi-card" data-kpi-cat="WRITE" style="cursor:pointer;${state.category === 'WRITE' ? 'border-color:var(--vision-violet);' : ''}">
          <div class="kpi-label">Tag Writes <span class="chip vision">WRITE</span></div>
          <div class="kpi-value">${Number(byCat.WRITE || 0).toLocaleString()}</div>
          <div class="kpi-meta">PLC / Field writes</div>
        </div>
        <div class="kpi-card ${Number(byCat.ALARM || 0) > 0 ? 'crit' : ''}" data-kpi-cat="ALARM" style="cursor:pointer;${state.category === 'ALARM' ? 'border-color:var(--alarm-crit);' : ''}">
          <div class="kpi-label">Alarms <span class="chip crit">ALARM</span></div>
          <div class="kpi-value">${Number(byCat.ALARM || 0).toLocaleString()}</div>
          <div class="kpi-meta">ISA-18.2 transitions</div>
        </div>
        <div class="kpi-card" data-kpi-cat="CONFIG" style="cursor:pointer;${state.category === 'CONFIG' ? 'border-color:var(--status-warn);' : ''}">
          <div class="kpi-label">Config Changes <span class="chip warn">CONFIG</span></div>
          <div class="kpi-value">${Number(byCat.CONFIG || 0).toLocaleString()}</div>
          <div class="kpi-meta">Revisions &amp; builds</div>
        </div>
        <div class="kpi-card" data-kpi-cat="ENTITLEMENT" style="cursor:pointer;${state.category === 'ENTITLEMENT' ? 'border-color:var(--flow-cyan);' : ''}">
          <div class="kpi-label">Entitlements <span class="chip cyan">ENTITLEMENT</span></div>
          <div class="kpi-value">${Number(byCat.ENTITLEMENT || 0).toLocaleString()}</div>
          <div class="kpi-meta">Ed25519 grants &amp; unlocks</div>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <div class="pane-title">Filter &amp; Event Report Export</div>
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
            <button type="button" class="btn ok sm" id="evExportCsvBtn" ${!state.projectId ? 'disabled' : ''}>Export Event CSV</button>
            <button type="button" class="btn primary sm" id="evExportHtmlBtn" ${!state.projectId ? 'disabled' : ''}>Print Event Report HTML</button>
          </div>
        </div>
        <div class="panel-body">
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:8px;align-items:end;">
            <div>
              <label style="display:block;font-size:10px;font-weight:700;text-transform:uppercase;color:var(--text-muted);margin-bottom:3px;">Category</label>
              <select class="tb-select" id="evCatSelect" style="width:100%;max-width:none;height:30px;">${catOptions}</select>
            </div>
            <div>
              <label style="display:block;font-size:10px;font-weight:700;text-transform:uppercase;color:var(--text-muted);margin-bottom:3px;">Severity</label>
              <select class="tb-select" id="evSevSelect" style="width:100%;max-width:none;height:30px;">${sevOptions}</select>
            </div>
            <div>
              <label style="display:block;font-size:10px;font-weight:700;text-transform:uppercase;color:var(--text-muted);margin-bottom:3px;">Search</label>
              <input class="input" id="evSearchInput" type="search" placeholder="Action, tag, device, actor..." value="${esc(state.q)}" />
            </div>
            <div>
              <label style="display:block;font-size:10px;font-weight:700;text-transform:uppercase;color:var(--text-muted);margin-bottom:3px;">From</label>
              <input class="input" id="evFromInput" type="datetime-local" value="${esc(state.fromRaw)}" />
            </div>
            <div>
              <label style="display:block;font-size:10px;font-weight:700;text-transform:uppercase;color:var(--text-muted);margin-bottom:3px;">To</label>
              <input class="input" id="evToInput" type="datetime-local" value="${esc(state.toRaw)}" />
            </div>
            <div style="display:flex;gap:6px;">
              <button type="button" class="btn primary" id="evApplyBtn" style="flex:1;">Apply</button>
              <button type="button" class="btn" id="evClearBtn">Reset</button>
            </div>
          </div>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <div class="pane-title">Add Operator Shift Note</div>
          <span class="chip">IMMUTABLE LOGBOOK ENTRY</span>
        </div>
        <div class="panel-body">
          <form id="evShiftNoteForm" style="display:grid;grid-template-columns:140px 115px 160px 1fr auto;gap:6px;align-items:center;">
            <input class="input" name="actor" type="text" placeholder="Operator name" value="${esc(state.noteActor)}" required />
            <select class="tb-select" name="severity" style="max-width:none;height:29px;">
              <option value="info" ${state.noteSeverity === 'info' ? 'selected' : ''}>INFO</option>
              <option value="warn" ${state.noteSeverity === 'warn' ? 'selected' : ''}>WARN</option>
              <option value="error" ${state.noteSeverity === 'error' ? 'selected' : ''}>ERROR</option>
              <option value="critical" ${state.noteSeverity === 'critical' ? 'selected' : ''}>CRITICAL</option>
            </select>
            <input class="input" name="target" type="text" placeholder="Target (device/area)" value="${esc(state.noteTarget)}" />
            <input class="input" name="detail" type="text" placeholder="Enter shift handover note, inspection finding, or maintenance observation..." value="${esc(state.noteDetail)}" required />
            <button type="submit" class="btn primary" ${state.submittingNote || !state.projectId ? 'disabled' : ''}>${state.submittingNote ? 'Saving...' : 'Record Entry'}</button>
          </form>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <div class="pane-title">Operational Event Stream</div>
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
            <span class="chip">Showing ${startIdx}–${endIdx} of ${state.events.total.toLocaleString()}</span>
            <select class="tb-select" id="evLimitSelect" style="height:23px;font-size:10.5px;">
              ${[25, 50, 100, 250].map((n) => `<option value="${n}" ${state.limit === n ? 'selected' : ''}>${n} / page</option>`).join('')}
            </select>
            <button type="button" class="btn sm" id="evPrevBtn" ${state.events.page <= 1 ? 'disabled' : ''}>Prev</button>
            <span style="font-size:10.5px;color:var(--text-secondary);">Page ${state.events.page}/${state.events.totalPages}</span>
            <button type="button" class="btn sm" id="evNextBtn" ${state.events.page >= state.events.totalPages ? 'disabled' : ''}>Next</button>
          </div>
        </div>
        <div class="table-wrap">
          <table class="data-table compact">
            <thead>
              <tr>
                <th class="num-col">ID</th>
                <th>Timestamp</th>
                <th>Category</th>
                <th>Severity</th>
                <th>Action</th>
                <th>Target</th>
                <th>Actor</th>
                <th>Detail</th>
              </tr>
            </thead>
            <tbody>${eventRows}</tbody>
          </table>
        </div>
      </div>
    `;

    bindEvents();
  }

  function bindEvents() {
    pane.querySelector('#evRefreshBtn')?.addEventListener('click', () => {
      state.notice = '';
      loadData();
    });

    pane.querySelector('#evAutoRefreshBtn')?.addEventListener('click', () => {
      state.autoRefresh = !state.autoRefresh;
      setupAutoRefresh();
      render();
    });

    pane.querySelectorAll('[data-kpi-cat]').forEach((card) => {
      card.addEventListener('click', () => {
        state.category = card.getAttribute('data-kpi-cat') || 'ALL';
        state.page = 1;
        loadData();
      });
    });

    pane.querySelector('#evCatSelect')?.addEventListener('change', (e) => {
      state.category = e.target.value;
      state.page = 1;
      loadData();
    });

    pane.querySelector('#evSevSelect')?.addEventListener('change', (e) => {
      state.severity = e.target.value;
      state.page = 1;
      loadData();
    });

    pane.querySelector('#evSearchInput')?.addEventListener('input', (e) => {
      state.q = e.target.value;
      state.page = 1;
      if (searchTimer) clearTimeout(searchTimer);
      searchTimer = setTimeout(() => loadData({ silent: true }), 320);
    });

    pane.querySelector('#evFromInput')?.addEventListener('change', (e) => {
      state.fromRaw = e.target.value;
      state.page = 1;
      loadData();
    });

    pane.querySelector('#evToInput')?.addEventListener('change', (e) => {
      state.toRaw = e.target.value;
      state.page = 1;
      loadData();
    });

    pane.querySelector('#evApplyBtn')?.addEventListener('click', () => {
      state.page = 1;
      loadData();
    });

    pane.querySelector('#evClearBtn')?.addEventListener('click', () => {
      state.category = 'ALL';
      state.severity = 'all';
      state.q = '';
      state.fromRaw = '';
      state.toRaw = '';
      state.page = 1;
      state.notice = '';
      loadData();
    });

    pane.querySelector('#evExportCsvBtn')?.addEventListener('click', () => triggerExport('csv'));
    pane.querySelector('#evExportHtmlBtn')?.addEventListener('click', () => triggerExport('html'));

    pane.querySelector('#evShiftNoteForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      state.noteActor = String(fd.get('actor') || 'Operator').trim();
      state.noteSeverity = String(fd.get('severity') || 'info');
      state.noteTarget = String(fd.get('target') || '').trim();
      state.noteDetail = String(fd.get('detail') || '').trim();
      if (!state.noteDetail) return;

      state.submittingNote = true;
      state.error = '';
      render();
      try {
        await apiFetch('/events', {
          method: 'POST',
          body: JSON.stringify({
            projectId: state.projectId,
            category: 'SYSTEM',
            severity: state.noteSeverity,
            action: 'OPERATOR_SHIFT_NOTE',
            target: state.noteTarget || null,
            actor: state.noteActor || 'Operator',
            detail: state.noteDetail,
          }),
        });
        state.noteDetail = '';
        state.noteTarget = '';
        state.page = 1;
        state.notice = 'Operator shift note recorded to immutable event log.';
        await loadData();
      } catch (err) {
        state.error = err?.message || 'Failed to record shift note.';
      } finally {
        state.submittingNote = false;
        render();
      }
    });

    pane.querySelector('#evLimitSelect')?.addEventListener('change', (e) => {
      state.limit = Number(e.target.value) || 50;
      state.page = 1;
      loadData();
    });

    pane.querySelector('#evPrevBtn')?.addEventListener('click', () => {
      if (state.events.page > 1) {
        state.page = state.events.page - 1;
        loadData();
      }
    });

    pane.querySelector('#evNextBtn')?.addEventListener('click', () => {
      if (state.events.page < state.events.totalPages) {
        state.page = state.events.page + 1;
        loadData();
      }
    });
  }

  function setupAutoRefresh() {
    if (refreshTimer) {
      clearInterval(refreshTimer);
      refreshTimer = null;
    }
    if (state.autoRefresh) {
      refreshTimer = setInterval(() => {
        if (!abortController.signal.aborted && state.projectId) {
          loadData({ silent: true });
        }
      }, 10000);
    }
  }

  setupAutoRefresh();
  await loadData();
}

export function unmountModule(pane) {
  if (!pane) return;
  if (typeof pane._eventLogCleanup === 'function') {
    try {
      pane._eventLogCleanup();
    } catch {
      // Ignore cleanup error.
    }
    pane._eventLogCleanup = null;
  }
  pane.innerHTML = '';
}
