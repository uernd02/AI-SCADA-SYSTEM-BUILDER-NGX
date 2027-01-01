// High-scale Industrial Reports UI for MERGE AI SCADA.
// Strictly uses CSS variables from /css/tokens.css & classes from /css/workstation.css.
// Crisp in BOTH Daylight Light and Dark Graphite themes. ZERO dummy/hardcoded data.

const TIMEZONES = [
  'Asia/Dhaka',
  'UTC',
  'Asia/Kolkata',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Europe/London',
  'Europe/Berlin',
  'America/New_York',
  'America/Chicago',
  'America/Los_Angeles',
];

const RANGE_PRESETS = [
  { id: '1h', label: 'Last 1h', ms: 60 * 60 * 1000 },
  { id: '24h', label: 'Last 24h', ms: 24 * 60 * 60 * 1000 },
  { id: '7d', label: 'Last 7d', ms: 7 * 24 * 60 * 60 * 1000 },
  { id: '30d', label: 'Last 30d', ms: 30 * 24 * 60 * 60 * 1000 },
  { id: 'custom', label: 'Custom', ms: 0 },
];

function esc(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function toLocalInputValue(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fromLocalInputValue(str) {
  if (!str) return null;
  const parsed = Date.parse(str);
  return Number.isFinite(parsed) ? parsed : null;
}

function fmtTs(msOrIso) {
  if (msOrIso === null || msOrIso === undefined || msOrIso === '') return '—';
  const d = new Date(msOrIso);
  if (Number.isNaN(d.getTime())) return String(msOrIso);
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

function fmtVal(val) {
  if (val === null || val === undefined || val === '') return '—';
  if (typeof val === 'number' && Number.isFinite(val)) {
    return Math.abs(val) >= 1000 ? val.toLocaleString(undefined, { maximumFractionDigits: 3 }) : String(Number(val.toFixed(4)));
  }
  return String(val);
}

function qualityChipClass(q) {
  const up = String(q || '').toUpperCase();
  if (up === 'GOOD') return 'ok';
  if (up === 'STALE') return 'warn';
  if (up === 'BAD' || up === 'ERROR') return 'crit';
  return '';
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
  const apiBase = String(ctx?.apiBase || '/api/modules/reports').replace(/\/+$/, '');
  const abortController = new AbortController();

  const now = Date.now();
  const state = {
    projectId,
    preset: '24h',
    fromMs: now - 24 * 60 * 60 * 1000,
    toMs: now,
    timezone: 'Asia/Dhaka',
    title: '',
    selectedTags: new Set(),
    overview: null,
    schedules: [],
    runs: { items: [], total: 0, page: 1, limit: 20, totalPages: 1 },
    loading: false,
    error: '',
    notice: '',
    editingScheduleId: null,
  };

  pane._reportsCleanup = () => {
    abortController.abort();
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

  function buildRangeParams() {
    if (state.preset !== 'custom') {
      const presetObj = RANGE_PRESETS.find((p) => p.id === state.preset);
      const end = Date.now();
      state.toMs = end;
      state.fromMs = end - (presetObj ? presetObj.ms : 24 * 60 * 60 * 1000);
    }
    const qs = new URLSearchParams();
    qs.set('projectId', state.projectId);
    qs.set('from', String(state.fromMs));
    qs.set('to', String(state.toMs));
    qs.set('tz', state.timezone);
    if (state.selectedTags.size > 0) {
      qs.set('tags', [...state.selectedTags].join(','));
    }
    if (state.title.trim()) {
      qs.set('title', state.title.trim());
    }
    return qs;
  }

  async function loadAll({ reloadRunsPage = null } = {}) {
    if (!state.projectId) {
      state.error = 'No active project selected. Select or open a SCADA project to generate operational reports.';
      render();
      return;
    }
    state.loading = true;
    state.error = '';
    render();
    try {
      const qs = buildRangeParams();
      const runsPage = reloadRunsPage || state.runs.page || 1;
      const [overviewRes, schedulesRes, runsRes] = await Promise.all([
        apiFetch(`/overview?${qs.toString()}`),
        apiFetch(`/schedules?projectId=${encodeURIComponent(state.projectId)}`),
        apiFetch(`/runs?projectId=${encodeURIComponent(state.projectId)}&page=${runsPage}&limit=${state.runs.limit}`),
      ]);
      state.overview = overviewRes;
      const allowedSet = new Set(Array.isArray(overviewRes.availableTags) ? overviewRes.availableTags : []);
      for (const tag of [...state.selectedTags]) {
        if (!allowedSet.has(tag)) state.selectedTags.delete(tag);
      }
      state.schedules = Array.isArray(schedulesRes.items) ? schedulesRes.items : [];
      state.runs = {
        items: Array.isArray(runsRes.items) ? runsRes.items : [],
        total: Number(runsRes.total || 0),
        page: Number(runsRes.page || 1),
        limit: Number(runsRes.limit || 20),
        totalPages: Number(runsRes.totalPages || 1),
      };
    } catch (err) {
      if (err?.name === 'AbortError') return;
      state.error = err?.message || 'Failed to load reports data.';
    } finally {
      state.loading = false;
      render();
    }
  }

  async function triggerExport(format, extraParams = {}) {
    if (!state.projectId) return;
    const qs = buildRangeParams();
    qs.set('format', format);
    for (const [k, v] of Object.entries(extraParams)) {
      if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
    }
    const url = `${apiBase}/download?${qs.toString()}`;
    if (format === 'html') {
      window.open(url, '_blank', 'noopener');
      state.notice = 'Opened Print-PDF HTML report in a new tab.';
    } else {
      const a = document.createElement('a');
      a.href = url;
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      a.remove();
      state.notice = `Downloading ${format.toUpperCase()} operational report...`;
    }
    render();
    // Refresh receipts table shortly after download registers the receipt
    setTimeout(() => {
      if (!abortController.signal.aborted) {
        apiFetch(`/runs?projectId=${encodeURIComponent(state.projectId)}&page=1&limit=${state.runs.limit}`)
          .then((runsRes) => {
            state.runs = {
              items: Array.isArray(runsRes.items) ? runsRes.items : [],
              total: Number(runsRes.total || 0),
              page: Number(runsRes.page || 1),
              limit: Number(runsRes.limit || 20),
              totalPages: Number(runsRes.totalPages || 1),
            };
            render();
          })
          .catch(() => {});
      }
    }, 650);
  }

  function render() {
    const ov = state.overview;
    const devices = ov?.devices || [];
    const connectedDevices = devices.filter((d) => d.state === 'connected').length;
    const totals = ov?.totals || { totalTags: 0, tagsWithData: 0, totalSamples: 0, goodSamples: 0, badSamples: 0, overallGoodPct: null };
    const alarmSum = ov?.alarmSummary || { totalEvents: 0, bySeverity: { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0 } };
    const tagMetrics = ov?.tagMetrics || [];
    const availableTags = ov?.availableTags || [];

    const presetButtons = RANGE_PRESETS.map((p) =>
      `<button type="button" class="seg-btn ${state.preset === p.id ? 'active' : ''}" data-preset="${p.id}">${esc(p.label)}</button>`
    ).join('');

    const tzOptions = TIMEZONES.map((tz) =>
      `<option value="${esc(tz)}" ${state.timezone === tz ? 'selected' : ''}>${esc(tz)}</option>`
    ).join('');

    const tagChipList = availableTags.length
      ? availableTags.map((tag) => {
          const active = state.selectedTags.has(tag);
          return `<button type="button" class="ghost-chip" data-toggle-tag="${esc(tag)}" style="${active ? 'border-color:var(--flow-cyan);color:var(--flow-cyan);background:var(--flow-cyan-bg);' : ''}">${esc(tag)}</button>`;
        }).join('')
      : `<span style="font-size:11px;color:var(--text-muted);">No project tags registered yet.</span>`;

    const tagMetricRows = tagMetrics.length
      ? tagMetrics.map((m) => `
          <tr>
            <td class="num" style="text-align:left;"><strong>${esc(m.tag)}</strong></td>
            <td>${esc(m.deviceName || '—')}</td>
            <td class="num" style="text-align:left;color:var(--text-muted);">${esc(m.unit || '—')}</td>
            <td class="num-col num">${m.count}</td>
            <td class="num-col num">${esc(fmtVal(m.min))}</td>
            <td class="num-col num">${esc(fmtVal(m.max))}</td>
            <td class="num-col num">${esc(fmtVal(m.avg))}</td>
            <td class="num-col num">${esc(fmtVal(m.lastValue))}</td>
            <td class="num-col num">${m.goodPct !== null ? `<span class="chip ${m.goodPct >= 95 ? 'ok' : m.goodPct >= 80 ? 'warn' : 'crit'}">${m.goodPct}%</span>` : '<span class="chip">N/A</span>'}</td>
            <td class="num-col num">${m.badCount + m.staleCount + m.disconnectedCount}</td>
            <td><span class="chip ${qualityChipClass(m.liveQuality)}">${esc(m.liveQuality || 'DISCONNECTED')}</span></td>
          </tr>`).join('')
      : `<tr><td colspan="11" style="text-align:center;padding:18px;color:var(--text-muted);">
          ${ov && !ov.historianAvailable
            ? 'Historian archive table is not present in this runtime. Enable Historian to record real time-series metrics.'
            : 'No recorded samples found for the active project in the selected date range. Connect devices and run Historian to capture live telemetry.'}
         </td></tr>`;

    const scheduleRows = state.schedules.length
      ? state.schedules.map((s) => `
          <tr>
            <td><strong>${esc(s.name)}</strong></td>
            <td><span class="chip cyan">${esc(s.cadence)}</span></td>
            <td><span class="chip">${esc(s.format.toUpperCase())}</span></td>
            <td class="num" style="font-size:10.5px;">${esc(s.timezone)}</td>
            <td><span class="chip ${s.enabled ? 'ok' : ''}">${s.enabled ? 'ENABLED' : 'PAUSED'}</span></td>
            <td class="ts" style="font-size:10.5px;color:var(--text-secondary);">${esc(fmtTs(s.lastRunAt))}</td>
            <td style="white-space:nowrap;">
              <button type="button" class="btn sm primary" data-run-sched="${esc(s.id)}">Run</button>
              <button type="button" class="btn sm" data-toggle-sched="${esc(s.id)}">${s.enabled ? 'Pause' : 'Enable'}</button>
              <button type="button" class="btn sm crit" data-del-sched="${esc(s.id)}">Delete</button>
            </td>
          </tr>`).join('')
      : `<tr><td colspan="7" style="text-align:center;padding:14px;color:var(--text-muted);">No scheduled reports configured yet.</td></tr>`;

    const runRows = state.runs.items.length
      ? state.runs.items.map((r) => `
          <tr>
            <td class="ts" style="font-size:10.5px;white-space:nowrap;">${esc(fmtTs(r.createdAt))}</td>
            <td><strong>${esc(r.title)}</strong></td>
            <td><span class="chip cyan">${esc(String(r.format || '').toUpperCase())}</span></td>
            <td class="num-col num">${r.rowCount}</td>
            <td style="font-size:10.5px;color:var(--text-secondary);">${r.scheduleId ? '<span class="chip">SCHEDULED</span>' : '<span class="chip">ON-DEMAND</span>'}</td>
          </tr>`).join('')
      : `<tr><td colspan="5" style="text-align:center;padding:14px;color:var(--text-muted);">No report receipts recorded yet. Export XLSX, CSV, or Print-PDF HTML above.</td></tr>`;

    pane.innerHTML = `
      <div class="view-header">
        <div>
          <div class="view-title">
            Operational Reports
            ${ov?.projectName ? `<span class="chip cyan">${esc(ov.projectName)}</span>` : ''}
            ${ov ? `<span class="chip ${ov.historianAvailable ? 'ok' : 'warn'}">Historian: ${ov.historianAvailable ? 'READY' : 'OFFLINE'}</span>` : ''}
            ${ov ? `<span class="chip ${ov.alarmsAvailable ? 'ok' : 'warn'}">Alarms: ${ov.alarmsAvailable ? 'READY' : 'OFFLINE'}</span>` : ''}
          </div>
          <div class="view-sub">Live SQLite operational, historian, alarm &amp; shift reports with native OpenXML XLSX, formula-safe CSV, and ISA-101 Print-PDF HTML exports.</div>
        </div>
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
          <button type="button" class="btn" id="rptRefreshBtn" ${state.loading ? 'disabled' : ''}>${state.loading ? 'Loading...' : 'Refresh'}</button>
        </div>
      </div>

      ${state.error ? `<div class="panel" style="border-color:var(--alarm-crit-border);background:var(--alarm-crit-bg);padding:8px 10px;margin-bottom:10px;color:var(--alarm-crit);font-size:12px;">${esc(state.error)}</div>` : ''}
      ${state.notice ? `<div class="panel" style="border-color:var(--status-ok-border);background:var(--status-ok-bg);padding:7px 10px;margin-bottom:10px;color:var(--status-ok);font-size:11.5px;">${esc(state.notice)}</div>` : ''}

      <div class="grid-4">
        <div class="kpi-card">
          <div class="kpi-label">Project Devices <span class="chip ${connectedDevices > 0 ? 'ok' : ''}">${connectedDevices}/${devices.length} LIVE</span></div>
          <div class="kpi-value">${devices.length}</div>
          <div class="kpi-meta">${devices.length ? `${connectedDevices} connected · ${devices.length - connectedDevices} offline` : 'No devices configured'}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Monitored Tags</div>
          <div class="kpi-value">${totals.totalTags}</div>
          <div class="kpi-meta">${totals.tagsWithData} tag(s) with recorded samples</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Recorded Samples <span class="chip ${totals.overallGoodPct !== null && totals.overallGoodPct >= 95 ? 'ok' : totals.totalSamples > 0 ? 'warn' : ''}">${totals.overallGoodPct !== null ? `${totals.overallGoodPct}% GOOD` : 'NO DATA'}</span></div>
          <div class="kpi-value">${totals.totalSamples.toLocaleString()}</div>
          <div class="kpi-meta">${totals.goodSamples.toLocaleString()} good · ${totals.badSamples.toLocaleString()} non-good</div>
        </div>
        <div class="kpi-card ${alarmSum.bySeverity.CRITICAL > 0 ? 'crit' : alarmSum.totalEvents > 0 ? 'warn' : ''}">
          <div class="kpi-label">Alarm Events</div>
          <div class="kpi-value">${alarmSum.totalEvents.toLocaleString()}</div>
          <div class="kpi-meta">CRIT: ${alarmSum.bySeverity.CRITICAL || 0} · HIGH: ${alarmSum.bySeverity.HIGH || 0} · MED: ${alarmSum.bySeverity.MEDIUM || 0}</div>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <div class="pane-title">On-Demand Report Builder</div>
          <div class="seg-group" id="rptPresetGroup">${presetButtons}</div>
        </div>
        <div class="panel-body" style="display:flex;flex-direction:column;gap:10px;">
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:8px;align-items:end;">
            <div>
              <label style="display:block;font-size:10px;font-weight:700;text-transform:uppercase;color:var(--text-muted);margin-bottom:3px;">Report Title</label>
              <input class="input" id="rptTitleInput" type="text" placeholder="${esc((ov?.projectName || state.projectId || 'Project') + ' Operational Report')}" value="${esc(state.title)}" />
            </div>
            <div>
              <label style="display:block;font-size:10px;font-weight:700;text-transform:uppercase;color:var(--text-muted);margin-bottom:3px;">From</label>
              <input class="input" id="rptFromInput" type="datetime-local" value="${esc(toLocalInputValue(state.fromMs))}" />
            </div>
            <div>
              <label style="display:block;font-size:10px;font-weight:700;text-transform:uppercase;color:var(--text-muted);margin-bottom:3px;">To</label>
              <input class="input" id="rptToInput" type="datetime-local" value="${esc(toLocalInputValue(state.toMs))}" />
            </div>
            <div>
              <label style="display:block;font-size:10px;font-weight:700;text-transform:uppercase;color:var(--text-muted);margin-bottom:3px;">Timezone</label>
              <select class="tb-select" id="rptTzSelect" style="width:100%;max-width:none;height:30px;">${tzOptions}</select>
            </div>
          </div>

          <div>
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
              <span style="font-size:10px;font-weight:700;text-transform:uppercase;color:var(--text-muted);">
                Optional Tag Filter (${state.selectedTags.size === 0 ? 'All Project Tags' : `${state.selectedTags.size} selected`})
              </span>
              ${state.selectedTags.size > 0 ? `<button type="button" class="btn sm" id="rptClearTagsBtn">Clear Filter</button>` : ''}
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:4px;max-height:76px;overflow-y:auto;padding:4px;background:var(--bg-input);border:1px solid var(--border-hairline);border-radius:var(--radius-xs);">
              ${tagChipList}
            </div>
          </div>

          <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;padding-top:4px;border-top:1px solid var(--border-hairline);">
            <button type="button" class="btn primary" id="rptDlXlsxBtn" ${!state.projectId ? 'disabled' : ''}>Download XLSX</button>
            <button type="button" class="btn ok" id="rptDlCsvBtn" ${!state.projectId ? 'disabled' : ''}>Download CSV</button>
            <button type="button" class="btn" id="rptOpenHtmlBtn" ${!state.projectId ? 'disabled' : ''}>Open Print-PDF HTML</button>
            <button type="button" class="btn" id="rptPreviewBtn" ${state.loading || !state.projectId ? 'disabled' : ''}>Preview Summary</button>
          </div>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head">
          <div class="pane-title">Live Preview Summary — Project Tag Metrics</div>
          <span class="chip">${tagMetrics.length} Tag(s) · ${totals.totalSamples.toLocaleString()} Sample(s)</span>
        </div>
        <div class="table-wrap">
          <table class="data-table compact">
            <thead>
              <tr>
                <th>Tag</th>
                <th>Device</th>
                <th>Unit</th>
                <th class="num-col">Samples</th>
                <th class="num-col">Min</th>
                <th class="num-col">Max</th>
                <th class="num-col">Avg</th>
                <th class="num-col">Last Value</th>
                <th class="num-col">Good %</th>
                <th class="num-col">Non-Good</th>
                <th>Live Quality</th>
              </tr>
            </thead>
            <tbody>${tagMetricRows}</tbody>
          </table>
        </div>
      </div>

      <div class="grid-2">
        <div class="panel">
          <div class="panel-head">
            <div class="pane-title">Scheduled Reports</div>
            <span class="chip">${state.schedules.length} Schedule(s)</span>
          </div>
          <div class="panel-body" style="border-bottom:1px solid var(--border-hairline);">
            <form id="rptSchedForm" style="display:grid;grid-template-columns:1.4fr 1fr 0.8fr 1fr auto;gap:6px;align-items:center;">
              <input class="input" name="name" type="text" placeholder="Daily Shift Summary" required />
              <select class="tb-select" name="cadence" style="max-width:none;height:29px;">
                <option value="hourly">Hourly</option>
                <option value="shift-8h">Shift (8h)</option>
                <option value="daily" selected>Daily</option>
                <option value="weekly">Weekly</option>
                <option value="monthly">Monthly</option>
              </select>
              <select class="tb-select" name="format" style="max-width:none;height:29px;">
                <option value="xlsx" selected>XLSX</option>
                <option value="csv">CSV</option>
                <option value="html">HTML</option>
                <option value="json">JSON</option>
              </select>
              <select class="tb-select" name="timezone" style="max-width:none;height:29px;">${tzOptions}</select>
              <button type="submit" class="btn primary">Add</button>
            </form>
          </div>
          <div class="table-wrap">
            <table class="data-table compact">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Cadence</th>
                  <th>Format</th>
                  <th>Timezone</th>
                  <th>Status</th>
                  <th>Last Run</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>${scheduleRows}</tbody>
            </table>
          </div>
        </div>

        <div class="panel">
          <div class="panel-head">
            <div class="pane-title">Recent Generated Report Receipts</div>
            <div style="display:flex;gap:5px;align-items:center;">
              <span class="chip">${state.runs.total} Total</span>
              <button type="button" class="btn sm" id="rptRunsPrevBtn" ${state.runs.page <= 1 ? 'disabled' : ''}>Prev</button>
              <span style="font-size:10.5px;color:var(--text-secondary);">Page ${state.runs.page}/${state.runs.totalPages}</span>
              <button type="button" class="btn sm" id="rptRunsNextBtn" ${state.runs.page >= state.runs.totalPages ? 'disabled' : ''}>Next</button>
            </div>
          </div>
          <div class="table-wrap">
            <table class="data-table compact">
              <thead>
                <tr>
                  <th>Generated At</th>
                  <th>Title</th>
                  <th>Format</th>
                  <th class="num-col">Rows</th>
                  <th>Source</th>
                </tr>
              </thead>
              <tbody>${runRows}</tbody>
            </table>
          </div>
        </div>
      </div>
    `;

    bindEvents();
  }

  function bindEvents() {
    pane.querySelector('#rptRefreshBtn')?.addEventListener('click', () => {
      state.notice = '';
      loadAll();
    });

    pane.querySelector('#rptPreviewBtn')?.addEventListener('click', () => {
      state.notice = '';
      loadAll();
    });

    pane.querySelector('#rptTitleInput')?.addEventListener('input', (e) => {
      state.title = e.target.value;
    });

    pane.querySelector('#rptFromInput')?.addEventListener('change', (e) => {
      const parsed = fromLocalInputValue(e.target.value);
      if (parsed !== null) {
        state.fromMs = parsed;
        state.preset = 'custom';
        render();
      }
    });

    pane.querySelector('#rptToInput')?.addEventListener('change', (e) => {
      const parsed = fromLocalInputValue(e.target.value);
      if (parsed !== null) {
        state.toMs = parsed;
        state.preset = 'custom';
        render();
      }
    });

    pane.querySelector('#rptTzSelect')?.addEventListener('change', (e) => {
      state.timezone = e.target.value;
    });

    pane.querySelectorAll('[data-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-preset');
        state.preset = id;
        const p = RANGE_PRESETS.find((x) => x.id === id);
        if (p && p.ms > 0) {
          const end = Date.now();
          state.toMs = end;
          state.fromMs = end - p.ms;
          loadAll();
        } else {
          render();
        }
      });
    });

    pane.querySelectorAll('[data-toggle-tag]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tag = btn.getAttribute('data-toggle-tag');
        if (state.selectedTags.has(tag)) state.selectedTags.delete(tag);
        else state.selectedTags.add(tag);
        render();
      });
    });

    pane.querySelector('#rptClearTagsBtn')?.addEventListener('click', () => {
      state.selectedTags.clear();
      loadAll();
    });

    pane.querySelector('#rptDlXlsxBtn')?.addEventListener('click', () => triggerExport('xlsx'));
    pane.querySelector('#rptDlCsvBtn')?.addEventListener('click', () => triggerExport('csv'));
    pane.querySelector('#rptOpenHtmlBtn')?.addEventListener('click', () => triggerExport('html'));

    pane.querySelector('#rptSchedForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        state.error = '';
        await apiFetch('/schedules', {
          method: 'POST',
          body: JSON.stringify({
            projectId: state.projectId,
            name: String(fd.get('name') || '').trim(),
            cadence: String(fd.get('cadence') || 'daily'),
            format: String(fd.get('format') || 'xlsx'),
            timezone: String(fd.get('timezone') || state.timezone),
            enabled: true,
          }),
        });
        state.notice = 'Report schedule saved.';
        await loadAll();
      } catch (err) {
        state.error = err?.message || 'Failed to save schedule.';
        render();
      }
    });

    pane.querySelectorAll('[data-run-sched]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sid = btn.getAttribute('data-run-sched');
        const sched = state.schedules.find((s) => s.id === sid);
        if (!sched) return;
        triggerExport(sched.format, {
          scheduleId: sched.id,
          title: sched.name,
          tz: sched.timezone,
        });
      });
    });

    pane.querySelectorAll('[data-toggle-sched]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const sid = btn.getAttribute('data-toggle-sched');
        const sched = state.schedules.find((s) => s.id === sid);
        if (!sched) return;
        try {
          await apiFetch('/schedules', {
            method: 'POST',
            body: JSON.stringify({
              projectId: state.projectId,
              id: sched.id,
              name: sched.name,
              cadence: sched.cadence,
              format: sched.format,
              timezone: sched.timezone,
              enabled: !sched.enabled,
            }),
          });
          state.notice = `Schedule "${sched.name}" ${!sched.enabled ? 'enabled' : 'paused'}.`;
          await loadAll();
        } catch (err) {
          state.error = err?.message || 'Failed to update schedule.';
          render();
        }
      });
    });

    pane.querySelectorAll('[data-del-sched]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const sid = btn.getAttribute('data-del-sched');
        try {
          await apiFetch(`/schedules/${encodeURIComponent(sid)}?projectId=${encodeURIComponent(state.projectId)}`, {
            method: 'DELETE',
          });
          state.notice = 'Report schedule deleted.';
          await loadAll();
        } catch (err) {
          state.error = err?.message || 'Failed to delete schedule.';
          render();
        }
      });
    });

    pane.querySelector('#rptRunsPrevBtn')?.addEventListener('click', () => {
      if (state.runs.page > 1) loadAll({ reloadRunsPage: state.runs.page - 1 });
    });

    pane.querySelector('#rptRunsNextBtn')?.addEventListener('click', () => {
      if (state.runs.page < state.runs.totalPages) loadAll({ reloadRunsPage: state.runs.page + 1 });
    });
  }

  await loadAll();
}

export function unmountModule(pane) {
  if (!pane) return;
  if (typeof pane._reportsCleanup === 'function') {
    try {
      pane._reportsCleanup();
    } catch {
      // Ignore cleanup error.
    }
    pane._reportsCleanup = null;
  }
  pane.innerHTML = '';
}
