// High-scale Industrial Scheduler & Execution Report UI module.
// Strictly uses CSS variables from /css/tokens.css and classes from /css/workstation.css.
// Crisp in BOTH Daylight Light and Dark Graphite themes. ZERO hardcoded devices, tags, or schedules.

const STYLE_ID = 'ngx-mod-scheduler-styles';

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const COMMON_TIMEZONES = [
  'Asia/Dhaka',
  'UTC',
  'Asia/Kolkata',
  'Asia/Singapore',
  'Asia/Dubai',
  'Asia/Tokyo',
  'Europe/London',
  'Europe/Berlin',
  'America/New_York',
  'America/Chicago',
  'America/Los_Angeles',
];

function ensureStyles() {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .mod-sch-root { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
    .mod-sch-kpi-strip {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 8px;
    }
    @media (max-width: 960px) {
      .mod-sch-kpi-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    }
    .mod-sch-form-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 8px;
      align-items: end;
    }
    @media (max-width: 1120px) {
      .mod-sch-form-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    }
    @media (max-width: 640px) {
      .mod-sch-form-grid { grid-template-columns: minmax(0, 1fr); }
    }
    .mod-sch-field {
      display: flex;
      flex-direction: column;
      gap: 3px;
      min-width: 0;
    }
    .mod-sch-field label {
      font-size: 10px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--text-muted);
    }
    .mod-sch-field .tb-select {
      width: 100%;
      max-width: 100%;
      height: 29px;
      line-height: 27px;
    }
    .mod-sch-hint {
      font-size: 10px;
      color: var(--text-muted);
      font-family: var(--font-mono);
      margin-top: 2px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .mod-sch-days {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
    }
    .mod-sch-day-pill {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      height: 26px;
      padding: 0 7px;
      border-radius: var(--radius-xs);
      border: 1px solid var(--border-subtle);
      background: var(--bg-input);
      color: var(--text-secondary);
      font-size: 10.5px;
      font-weight: 600;
      cursor: pointer;
      user-select: none;
    }
    .mod-sch-day-pill.active {
      background: var(--flow-cyan-bg);
      border-color: var(--flow-cyan-border);
      color: var(--flow-cyan);
    }
    .mod-sch-day-pill input { display: none; }
    .mod-sch-form-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 8px;
      margin-top: 10px;
      padding-top: 8px;
      border-top: 1px solid var(--border-hairline);
    }
    .mod-sch-toggle {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 11.5px;
      font-weight: 600;
      color: var(--text-primary);
      cursor: pointer;
      user-select: none;
    }
    .mod-sch-toggle input { accent-color: var(--flow-cyan); cursor: pointer; }
    .mod-sch-actions {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      flex-wrap: wrap;
    }
    .mod-sch-toolbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      padding: 8px 10px;
      background: var(--bg-panel);
      border: 1px solid var(--border-subtle);
      border-radius: var(--radius-xs);
    }
    .mod-sch-pager {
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
    .mod-sch-notice {
      padding: 7px 10px;
      border-radius: var(--radius-xs);
      font-size: 11px;
      border: 1px solid var(--status-ok-border);
      background: var(--status-ok-bg);
      color: var(--status-ok);
    }
    .mod-sch-warn-banner {
      padding: 8px 10px;
      border-radius: var(--radius-xs);
      font-size: 11px;
      border: 1px solid var(--status-warn-border);
      background: var(--status-warn-bg);
      color: var(--status-warn);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .mod-sch-table tbody tr { cursor: default; }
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

function formatTs(ms, tz) {
  if (ms === null || ms === undefined || !Number.isFinite(Number(ms))) return '—';
  try {
    return new Intl.DateTimeFormat(undefined, {
      timeZone: tz || 'Asia/Dhaka',
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(new Date(Number(ms)));
  } catch {
    return new Date(Number(ms)).toLocaleString();
  }
}

function isoToDatetimeLocal(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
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

function buildTimezoneOptions(selectedTz) {
  const list = [...COMMON_TIMEZONES];
  try {
    const localTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (localTz && !list.includes(localTz)) list.push(localTz);
  } catch { /* ignore */ }
  if (selectedTz && !list.includes(selectedTz)) list.unshift(selectedTz);
  return list.map((tz) => `<option value="${esc(tz)}"${tz === selectedTz ? ' selected' : ''}>${esc(tz)}</option>`).join('');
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
  mountedInstances.delete(pane);
  pane.innerHTML = '';
}

export async function renderModule(pane, ctx = {}) {
  if (!pane) return;
  unmountModule(pane);
  ensureStyles();

  const apiBase = String(ctx?.apiBase || '/api/modules/scheduler').replace(/\/+$/, '');
  const projectId = String(ctx?.projectId || '').trim();

  const state = {
    destroyed: false,
    projectId,
    activeTab: 'schedules', // 'schedules' | 'runs'
    writableDevices: [],
    writableTags: [],
    schedules: [],
    schedulesSummary: null,
    runsData: null,
    runsFilterScheduleId: '',
    runsFilterStatus: '',
    runsPage: 1,
    runsLimit: 50,
    editingId: null,
    form: {
      name: '',
      deviceId: '',
      mappingId: '',
      writeValue: '',
      priority: '',
      recurrenceType: 'daily',
      timeHhmm: '08:00',
      days: [1, 2, 3, 4, 5],
      intervalMinutes: 15,
      runAtLocal: '',
      timezone: 'Asia/Dhaka',
      enabled: false,
    },
    busy: false,
    runningId: null,
    error: '',
    notice: '',
    refreshTimer: null,
  };

  mountedInstances.set(pane, state);

  pane.innerHTML = `
    <div class="mod-sch-root">
      <div class="view-header">
        <div>
          <div class="view-title">
            <span>Scheduler</span>
            <span class="chip cyan">REAL DEVICE WRITES</span>
          </div>
          <div class="view-sub">Time-based scheduled setpoint writes on registered writable tags with real driver execution reporting. Schedules are never auto-created or auto-enabled.</div>
        </div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <div class="seg-group" role="tablist">
            <button type="button" class="seg-btn active" data-sch-tab="schedules" role="tab">Schedules</button>
            <button type="button" class="seg-btn" data-sch-tab="runs" role="tab">Execution Report</button>
          </div>
          <button type="button" class="btn sm" data-sch-action="refresh">Refresh</button>
        </div>
      </div>

      <div class="mod-sch-kpi-strip" data-sch-kpis></div>
      <div data-sch-feedback></div>
      <div data-sch-body>
        <div class="ngx-loading-state">Loading scheduler workspace…</div>
      </div>
    </div>
  `;

  const kpisEl = pane.querySelector('[data-sch-kpis]');
  const feedbackEl = pane.querySelector('[data-sch-feedback]');
  const bodyEl = pane.querySelector('[data-sch-body]');

  function setNotice(msg) {
    state.notice = msg;
    state.error = '';
    renderFeedback();
  }

  function setError(msg) {
    state.error = msg;
    renderFeedback();
  }

  function renderFeedback() {
    if (state.error) {
      feedbackEl.innerHTML = `<div class="ngx-error-banner">${esc(state.error)}</div>`;
    } else if (state.notice) {
      feedbackEl.innerHTML = `<div class="mod-sch-notice">${esc(state.notice)}</div>`;
    } else {
      feedbackEl.innerHTML = '';
    }
  }

  function renderKpis() {
    const s = state.schedulesSummary || {
      totalSchedules: state.schedules.length,
      enabledSchedules: state.schedules.filter((x) => x.enabled).length,
      totalRuns: 0,
      successRuns: 0,
      failedRuns: 0,
    };
    const failCardCls = s.failedRuns > 0 ? 'kpi-card crit' : 'kpi-card';
    kpisEl.innerHTML = `
      <div class="kpi-card">
        <div class="kpi-label"><span>Configured Schedules</span></div>
        <div class="kpi-value">${s.totalSchedules}</div>
        <div class="kpi-meta">Project-scoped schedules</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label"><span>Active / Enabled</span></div>
        <div class="kpi-value">${s.enabledSchedules}</div>
        <div class="kpi-meta">Evaluated every 15s</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label"><span>Writable Tags Ready</span></div>
        <div class="kpi-value">${state.writableTags.length}</div>
        <div class="kpi-meta">${state.writableDevices.length} writable device(s)</div>
      </div>
      <div class="${failCardCls}">
        <div class="kpi-label"><span>Execution Results</span></div>
        <div class="kpi-value">${s.successRuns} <span style="font-size:12px;color:var(--text-muted);">/ ${s.totalRuns}</span></div>
        <div class="kpi-meta">Succeeded · Failed: ${s.failedRuns}</div>
      </div>
    `;
  }

  function syncTabButtons() {
    pane.querySelectorAll('[data-sch-tab]').forEach((btn) => {
      const active = btn.getAttribute('data-sch-tab') === state.activeTab;
      btn.classList.toggle('active', active);
    });
  }

  function resetForm() {
    const defaultDev = state.writableDevices[0]?.id || '';
    const matchingTags = state.writableTags.filter((t) => !defaultDev || t.deviceId === defaultDev);
    state.editingId = null;
    state.form = {
      name: '',
      deviceId: defaultDev,
      mappingId: matchingTags[0]?.mappingId || '',
      writeValue: '',
      priority: '',
      recurrenceType: 'daily',
      timeHhmm: '08:00',
      days: [1, 2, 3, 4, 5],
      intervalMinutes: 15,
      runAtLocal: '',
      timezone: 'Asia/Dhaka',
      enabled: false,
    };
  }

  function getSelectedTagMeta() {
    return state.writableTags.find((t) => t.mappingId === state.form.mappingId) || null;
  }

  function renderSchedulesTab() {
    const hasWritable = state.writableTags.length > 0;
    if (hasWritable && !state.form.deviceId) {
      state.form.deviceId = state.writableDevices[0]?.id || state.writableTags[0]?.deviceId || '';
    }
    const tagsForDevice = state.writableTags.filter(
      (t) => !state.form.deviceId || t.deviceId === state.form.deviceId
    );
    if (hasWritable && !tagsForDevice.some((t) => t.mappingId === state.form.mappingId)) {
      state.form.mappingId = tagsForDevice[0]?.mappingId || '';
    }
    const selTag = getSelectedTagMeta();
    const isBoolTag = selTag && ['bool', 'boolean'].includes(String(selTag.dataType || '').toLowerCase());

    let tagHint = 'Select a writable tag from Communication Setup';
    if (selTag) {
      const rangeStr = (selTag.writeMin !== null || selTag.writeMax !== null)
        ? `Range: [${selTag.writeMin ?? '-∞'} .. ${selTag.writeMax ?? '+∞'}]`
        : 'Range: Unbounded';
      tagHint = `${selTag.dataType}${selTag.unit ? ` (${selTag.unit})` : ''} · ${rangeStr} · Live: ${selTag.value ?? '—'} [${selTag.quality}]`;
    }

    let recurrenceExtraHtml = '';
    if (state.form.recurrenceType === 'daily') {
      recurrenceExtraHtml = `
        <div class="mod-sch-field">
          <label>Time (HH:MM)</label>
          <input type="time" class="input" data-sch-field="timeHhmm" value="${esc(state.form.timeHhmm || '08:00')}" />
        </div>
      `;
    } else if (state.form.recurrenceType === 'weekly') {
      const dayPills = DAY_NAMES.map((label, idx) => {
        const active = state.form.days.includes(idx);
        return `
          <label class="mod-sch-day-pill${active ? ' active' : ''}" data-sch-day-pill="${idx}">
            <input type="checkbox" value="${idx}" ${active ? 'checked' : ''} />
            <span>${label}</span>
          </label>
        `;
      }).join('');
      recurrenceExtraHtml = `
        <div class="mod-sch-field">
          <label>Time (HH:MM)</label>
          <input type="time" class="input" data-sch-field="timeHhmm" value="${esc(state.form.timeHhmm || '08:00')}" />
        </div>
        <div class="mod-sch-field" style="grid-column: span 2;">
          <label>Days of Week</label>
          <div class="mod-sch-days">${dayPills}</div>
        </div>
      `;
    } else if (state.form.recurrenceType === 'interval') {
      recurrenceExtraHtml = `
        <div class="mod-sch-field">
          <label>Every N Minutes (≥ 1)</label>
          <input type="number" min="1" step="1" class="input" data-sch-field="intervalMinutes" value="${esc(state.form.intervalMinutes)}" />
        </div>
      `;
    } else if (state.form.recurrenceType === 'once') {
      recurrenceExtraHtml = `
        <div class="mod-sch-field" style="grid-column: span 2;">
          <label>Run At (Local Date &amp; Time)</label>
          <input type="datetime-local" class="input" data-sch-field="runAtLocal" value="${esc(state.form.runAtLocal)}" />
        </div>
      `;
    }

    const noWritableBanner = !hasWritable
      ? `
        <div class="mod-sch-warn-banner" style="margin-bottom:10px;">
          <span>No write-enabled tags are registered in this project yet. Configure at least one <strong>read-write</strong> or <strong>write</strong> tag in Communication Setup before creating a schedule.</span>
          <button type="button" class="btn sm primary" data-sch-action="open-comm">Open Comm &amp; Tags</button>
        </div>
      `
      : '';

    const devOpts = state.writableDevices.map((d) => (
      `<option value="${esc(d.id)}"${d.id === state.form.deviceId ? ' selected' : ''}>${esc(d.name)} (${esc(d.protocol || 'device')} · ${esc(d.state)})</option>`
    )).join('');

    const tagOpts = tagsForDevice.map((t) => (
      `<option value="${esc(t.mappingId)}"${t.mappingId === state.form.mappingId ? ' selected' : ''}>${esc(t.tag)}${t.addressDisplay ? ` — ${esc(t.addressDisplay)}` : ''}</option>`
    )).join('');

    const writeInputHtml = isBoolTag
      ? `
        <select class="tb-select" data-sch-field="writeValue">
          <option value="true"${String(state.form.writeValue) === 'true' ? ' selected' : ''}>TRUE (1)</option>
          <option value="false"${String(state.form.writeValue) === 'false' ? ' selected' : ''}>FALSE (0)</option>
        </select>
      `
      : `<input type="text" class="input" data-sch-field="writeValue" value="${esc(state.form.writeValue)}" placeholder="${selTag ? `Value (${selTag.dataType})` : 'Setpoint value'}" />`;

    const schedRowsHtml = state.schedules.length === 0
      ? `
        <div class="ngx-empty-state" style="margin:12px;">
          No schedules configured for this project yet. Use the form above to create a real device write schedule (new schedules default to <strong>Disabled</strong> until explicitly enabled).
        </div>
      `
      : `
        <table class="data-table compact mod-sch-table">
          <thead>
            <tr>
              <th>Schedule</th>
              <th>Device &amp; Tag</th>
              <th>Write Value</th>
              <th>Recurrence &amp; TZ</th>
              <th>Next Run</th>
              <th>Last Run</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${state.schedules.map((s) => {
              const isRunning = state.runningId === s.id;
              const qCls = s.tagQuality === 'GOOD' ? 'ok' : (s.tagQuality === 'STALE' ? 'warn' : (s.tagQuality === 'BAD' ? 'crit' : ''));
              return `
                <tr>
                  <td>
                    <div style="font-weight:700;">${esc(s.name)}</div>
                    ${s.priority !== null && s.priority !== undefined ? `<div style="font-size:9.5px;color:var(--text-muted);">Priority ${esc(s.priority)}</div>` : ''}
                  </td>
                  <td>
                    <div><code>${esc(s.tagName)}</code></div>
                    <div style="font-size:10px;color:var(--text-secondary);display:flex;align-items:center;gap:4px;margin-top:2px;">
                      <span class="sdot ${qCls}"></span>
                      <span>${esc(s.deviceName)} (${esc(s.deviceState)})</span>
                    </div>
                  </td>
                  <td class="num" style="font-weight:700;">${esc(typeof s.writeValue === 'object' ? JSON.stringify(s.writeValue) : s.writeValue)}${s.tagUnit ? ` <span style="color:var(--text-muted);font-weight:400;">${esc(s.tagUnit)}</span>` : ''}</td>
                  <td>
                    <div>${esc(s.recurrenceSummary)}</div>
                    <div style="font-size:9.5px;color:var(--text-muted);">${esc(s.timezone)}</div>
                  </td>
                  <td class="num" style="white-space:nowrap;">${esc(s.enabled ? formatTs(s.nextRunMs, s.timezone) : 'Disabled')}</td>
                  <td class="num" style="white-space:nowrap;color:var(--text-secondary);">${esc(formatTs(s.lastRunMs, s.timezone))}</td>
                  <td>
                    ${s.enabled
                      ? '<span class="chip ok"><span class="sdot ok"></span>ENABLED</span>'
                      : '<span class="chip">DISABLED</span>'}
                    ${s.tagEntitled === false
                      ? '<div style="margin-top:3px;"><span class="chip warn">TAG LOCKED</span></div>'
                      : ''}
                  </td>
                  <td>
                    <div class="mod-sch-actions">
                      <button type="button" class="btn sm ${s.enabled ? 'warn' : 'ok'}" data-sch-action="toggle" data-id="${esc(s.id)}" ${state.busy ? 'disabled' : ''}>${s.enabled ? 'Disable' : 'Enable'}</button>
                      <button type="button" class="btn sm primary" data-sch-action="run-now" data-id="${esc(s.id)}" ${isRunning || state.busy ? 'disabled' : ''}>${isRunning ? 'Writing…' : 'Run Now'}</button>
                      <button type="button" class="btn sm" data-sch-action="edit" data-id="${esc(s.id)}" ${state.busy ? 'disabled' : ''}>Edit</button>
                      <button type="button" class="btn sm crit" data-sch-action="delete" data-id="${esc(s.id)}" ${state.busy ? 'disabled' : ''}>Delete</button>
                    </div>
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      `;

    bodyEl.innerHTML = `
      ${noWritableBanner}
      <div class="panel">
        <div class="panel-head">
          <span class="pane-title">${state.editingId ? 'Edit Schedule' : 'Create Real Device Write Schedule'}</span>
          ${state.editingId ? '<span class="chip warn">EDITING EXISTING</span>' : '<span class="chip">DEFAULTS TO DISABLED</span>'}
        </div>
        <div class="panel-body">
          <form data-sch-form>
            <div class="mod-sch-form-grid">
              <div class="mod-sch-field">
                <label>Schedule Name</label>
                <input type="text" class="input" data-sch-field="name" value="${esc(state.form.name)}" placeholder="e.g. Night Setback Chiller SP" maxlength="140" required />
              </div>
              <div class="mod-sch-field">
                <label>Device (Writable Only)</label>
                <select class="tb-select" data-sch-field="deviceId" ${!hasWritable ? 'disabled' : ''}>
                  ${devOpts || '<option value="">No writable devices</option>'}
                </select>
              </div>
              <div class="mod-sch-field">
                <label>Writable Tag</label>
                <select class="tb-select" data-sch-field="mappingId" ${!hasWritable ? 'disabled' : ''}>
                  ${tagOpts || '<option value="">No writable tags</option>'}
                </select>
                <div class="mod-sch-hint" title="${esc(tagHint)}">${esc(tagHint)}</div>
              </div>
              <div class="mod-sch-field">
                <label>Write Value</label>
                ${writeInputHtml}
              </div>

              <div class="mod-sch-field">
                <label>Recurrence</label>
                <select class="tb-select" data-sch-field="recurrenceType">
                  <option value="daily"${state.form.recurrenceType === 'daily' ? ' selected' : ''}>Daily</option>
                  <option value="weekly"${state.form.recurrenceType === 'weekly' ? ' selected' : ''}>Weekly</option>
                  <option value="interval"${state.form.recurrenceType === 'interval' ? ' selected' : ''}>Interval (Minutes)</option>
                  <option value="once"${state.form.recurrenceType === 'once' ? ' selected' : ''}>Once</option>
                </select>
              </div>

              ${recurrenceExtraHtml}

              <div class="mod-sch-field">
                <label>Timezone</label>
                <select class="tb-select" data-sch-field="timezone">
                  ${buildTimezoneOptions(state.form.timezone)}
                </select>
              </div>
              <div class="mod-sch-field">
                <label>Priority (Optional 1–16)</label>
                <input type="number" min="1" max="16" step="1" class="input" data-sch-field="priority" value="${esc(state.form.priority)}" placeholder="Driver default" />
              </div>
            </div>

            <div class="mod-sch-form-footer">
              <label class="mod-sch-toggle">
                <input type="checkbox" data-sch-field="enabled" ${state.form.enabled ? 'checked' : ''} />
                <span>Enable schedule immediately (will execute real writes when due)</span>
              </label>
              <div class="mod-sch-actions">
                <button type="button" class="btn sm" data-sch-action="reset-form">Reset</button>
                <button type="submit" class="btn sm primary" ${!hasWritable || state.busy ? 'disabled' : ''}>
                  ${state.busy ? 'Saving…' : (state.editingId ? 'Update Schedule' : 'Create Schedule')}
                </button>
              </div>
            </div>
          </form>
        </div>
      </div>

      <div class="panel" style="margin-bottom:0;">
        <div class="panel-head">
          <span class="pane-title">Project Schedules</span>
          <span class="chip">${state.schedules.length} total</span>
        </div>
        <div class="table-wrap">${schedRowsHtml}</div>
      </div>
    `;
  }

  function renderRunsTab() {
    const data = state.runsData;
    const items = Array.isArray(data?.items) ? data.items : [];
    const pg = data?.pagination || { page: 1, limit: state.runsLimit, total: 0, totalPages: 1, hasPrev: false, hasNext: false };

    const schedOptions = ['<option value="">All Schedules</option>'].concat(
      state.schedules.map((s) => (
        `<option value="${esc(s.id)}"${s.id === state.runsFilterScheduleId ? ' selected' : ''}>${esc(s.name)} (${esc(s.tagName)})</option>`
      ))
    ).join('');

    const tableHtml = items.length === 0
      ? '<div class="ngx-empty-state" style="margin:12px;">No scheduled write executions recorded yet for the selected filters.</div>'
      : `
        <table class="data-table compact mod-sch-table">
          <thead>
            <tr>
              <th>Executed At</th>
              <th>Schedule</th>
              <th>Device</th>
              <th>Tag</th>
              <th>Written Value</th>
              <th>Status</th>
              <th>Driver Detail</th>
            </tr>
          </thead>
          <tbody>
            ${items.map((r) => {
              const st = String(r.status || '').toUpperCase();
              const statusBadge = st === 'SUCCESS'
                ? '<span class="chip ok"><span class="sdot ok"></span>SUCCESS</span>'
                : (st === 'BLOCKED'
                  ? '<span class="chip warn"><span class="sdot warn"></span>BLOCKED</span>'
                  : '<span class="chip crit"><span class="sdot crit"></span>FAILED</span>');
              return `
                <tr>
                  <td class="num" style="white-space:nowrap;">${esc(formatTs(r.executedAtMs))}</td>
                  <td style="font-weight:600;">${esc(r.scheduleName)}</td>
                  <td>${esc(r.deviceName || '—')}</td>
                  <td><code>${esc(r.tagName)}</code></td>
                  <td class="num">${esc(r.writeValueText)}</td>
                  <td>${statusBadge}</td>
                  <td style="color:var(--text-secondary);max-width:340px;overflow-wrap:anywhere;">${esc(r.detail || '—')}</td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      `;

    const startRow = pg.total === 0 ? 0 : ((pg.page - 1) * pg.limit) + 1;
    const endRow = Math.min(pg.total, pg.page * pg.limit);

    bodyEl.innerHTML = `
      <div class="mod-sch-toolbar" style="margin-bottom:10px;">
        <select class="tb-select" style="min-width:190px;height:28px;line-height:26px;" data-sch-runs-filter="scheduleId" aria-label="Filter by schedule">
          ${schedOptions}
        </select>
        <select class="tb-select" style="min-width:130px;height:28px;line-height:26px;" data-sch-runs-filter="status" aria-label="Filter by status">
          <option value=""${state.runsFilterStatus === '' ? ' selected' : ''}>All Statuses</option>
          <option value="SUCCESS"${state.runsFilterStatus === 'SUCCESS' ? ' selected' : ''}>SUCCESS</option>
          <option value="BLOCKED"${state.runsFilterStatus === 'BLOCKED' ? ' selected' : ''}>BLOCKED</option>
          <option value="FAILED"${state.runsFilterStatus === 'FAILED' ? ' selected' : ''}>FAILED</option>
        </select>
        <select class="tb-select" style="width:94px;height:28px;line-height:26px;" data-sch-runs-filter="limit" aria-label="Rows per page">
          <option value="25"${state.runsLimit === 25 ? ' selected' : ''}>25 / pg</option>
          <option value="50"${state.runsLimit === 50 ? ' selected' : ''}>50 / pg</option>
          <option value="100"${state.runsLimit === 100 ? ' selected' : ''}>100 / pg</option>
          <option value="250"${state.runsLimit === 250 ? ' selected' : ''}>250 / pg</option>
        </select>
        <div style="flex:1;"></div>
        <button type="button" class="btn sm" data-sch-action="export-runs-csv">Export Report CSV</button>
        <button type="button" class="btn sm" data-sch-action="print-runs-html">Print HTML Report</button>
      </div>

      <div class="panel" style="margin-bottom:0;">
        <div class="panel-head">
          <span class="pane-title">Real Execution History</span>
          <span class="chip">${pg.total.toLocaleString()} run(s)</span>
        </div>
        <div class="table-wrap">${tableHtml}</div>
        <div class="mod-sch-pager">
          <span class="num">Showing ${startRow.toLocaleString()}–${endRow.toLocaleString()} of ${pg.total.toLocaleString()} executions</span>
          <div class="mod-sch-actions">
            <button type="button" class="btn sm" data-sch-runs-page="1" ${!pg.hasPrev ? 'disabled' : ''}>First</button>
            <button type="button" class="btn sm" data-sch-runs-page="${Math.max(1, pg.page - 1)}" ${!pg.hasPrev ? 'disabled' : ''}>Prev</button>
            <span class="chip">Page ${pg.page} / ${Math.max(1, pg.totalPages)}</span>
            <button type="button" class="btn sm" data-sch-runs-page="${Math.min(pg.totalPages, pg.page + 1)}" ${!pg.hasNext ? 'disabled' : ''}>Next</button>
            <button type="button" class="btn sm" data-sch-runs-page="${Math.max(1, pg.totalPages)}" ${!pg.hasNext ? 'disabled' : ''}>Last</button>
          </div>
        </div>
      </div>
    `;
  }

  function renderActiveTab() {
    syncTabButtons();
    renderKpis();
    renderFeedback();
    if (!state.projectId) {
      bodyEl.innerHTML = '<div class="ngx-empty-state">Select a project to configure time-based device write schedules.</div>';
      return;
    }
    if (state.activeTab === 'runs') {
      renderRunsTab();
    } else {
      renderSchedulesTab();
    }
  }

  async function apiRequest(path, options = {}) {
    const resp = await fetch(`${apiBase}${path}`, {
      headers: { Accept: 'application/json', ...(options.headers || {}) },
      ...options,
    });
    const json = await resp.json().catch(() => ({}));
    if (!resp.ok || json.ok === false) {
      throw new Error(json.error || `Request failed (HTTP ${resp.status}).`);
    }
    return json;
  }

  async function loadSchedulesAndTags({ preserveForm = true } = {}) {
    if (state.destroyed || !state.projectId) return;
    try {
      const qs = new URLSearchParams({ projectId: state.projectId }).toString();
      const [wtRes, schRes] = await Promise.all([
        apiRequest(`/writable-tags?${qs}`),
        apiRequest(`/schedules?${qs}`),
      ]);
      if (state.destroyed) return;
      state.writableDevices = Array.isArray(wtRes.devices) ? wtRes.devices : [];
      state.writableTags = Array.isArray(wtRes.tags) ? wtRes.tags : [];
      state.schedules = Array.isArray(schRes.items) ? schRes.items : [];
      state.schedulesSummary = schRes.summary || null;

      if (!preserveForm) {
        resetForm();
      }
      renderActiveTab();
    } catch (err) {
      if (state.destroyed) return;
      setError(err?.message || 'Failed to load scheduler data.');
    }
  }

  async function loadRuns() {
    if (state.destroyed || !state.projectId) return;
    try {
      const params = new URLSearchParams({
        projectId: state.projectId,
        page: String(state.runsPage),
        limit: String(state.runsLimit),
      });
      if (state.runsFilterScheduleId) params.set('scheduleId', state.runsFilterScheduleId);
      if (state.runsFilterStatus) params.set('status', state.runsFilterStatus);

      const res = await apiRequest(`/runs?${params.toString()}`);
      if (state.destroyed) return;
      state.runsData = res;
      if (res.pagination?.page) state.runsPage = res.pagination.page;
      if (res.stats && state.schedulesSummary) {
        state.schedulesSummary.totalRuns = res.stats.total;
        state.schedulesSummary.successRuns = res.stats.successCount;
        state.schedulesSummary.failedRuns = res.stats.failedCount;
      }
      renderActiveTab();
    } catch (err) {
      if (state.destroyed) return;
      setError(err?.message || 'Failed to load execution report.');
    }
  }

  async function handleSaveForm() {
    const selTag = getSelectedTagMeta();
    if (!selTag) {
      setError('Select a real writable tag before saving.');
      return;
    }

    const payload = {
      projectId: state.projectId,
      name: state.form.name.trim(),
      deviceId: selTag.deviceId,
      mappingId: selTag.mappingId,
      tagName: selTag.tag,
      writeValue: state.form.writeValue,
      priority: state.form.priority === '' ? null : Number(state.form.priority),
      recurrenceType: state.form.recurrenceType,
      timeHhmm: (state.form.recurrenceType === 'daily' || state.form.recurrenceType === 'weekly')
        ? state.form.timeHhmm
        : null,
      days: state.form.recurrenceType === 'weekly' ? state.form.days : [],
      intervalMinutes: state.form.recurrenceType === 'interval' ? Number(state.form.intervalMinutes) : null,
      runAtIso: state.form.recurrenceType === 'once' && state.form.runAtLocal
        ? new Date(state.form.runAtLocal).toISOString()
        : null,
      timezone: state.form.timezone || 'Asia/Dhaka',
      enabled: Boolean(state.form.enabled),
    };

    state.busy = true;
    renderActiveTab();

    try {
      if (state.editingId) {
        await apiRequest(`/schedules/${encodeURIComponent(state.editingId)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        setNotice(`Updated schedule "${payload.name}".`);
      } else {
        await apiRequest('/schedules', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        setNotice(`Created schedule "${payload.name}" (${payload.enabled ? 'Enabled' : 'Disabled'}).`);
      }
      state.busy = false;
      resetForm();
      await loadSchedulesAndTags({ preserveForm: true });
    } catch (err) {
      state.busy = false;
      setError(err?.message || 'Failed to save schedule.');
      renderActiveTab();
    }
  }

  async function handleToggleSchedule(id) {
    const sched = state.schedules.find((s) => s.id === id);
    if (!sched) return;
    state.busy = true;
    renderActiveTab();
    try {
      await apiRequest(`/schedules/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: state.projectId,
          enabled: !sched.enabled,
        }),
      });
      state.busy = false;
      setNotice(`${!sched.enabled ? 'Enabled' : 'Disabled'} schedule "${sched.name}".`);
      await loadSchedulesAndTags({ preserveForm: true });
    } catch (err) {
      state.busy = false;
      setError(err?.message || 'Failed to update schedule state.');
      renderActiveTab();
    }
  }

  async function handleRunNow(id) {
    const sched = state.schedules.find((s) => s.id === id);
    if (!sched) return;
    state.runningId = id;
    renderActiveTab();
    try {
      const res = await apiRequest(`/schedules/${encodeURIComponent(id)}/run-now`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId: state.projectId }),
      });
      state.runningId = null;
      const run = res.run;
      if (run?.status === 'SUCCESS') {
        setNotice(`Run Now succeeded for "${sched.name}" (${sched.tagName} = ${run.writeValueText}).`);
      } else {
        setError(`Run Now ${run?.status || 'FAILED'} for "${sched.name}": ${run?.detail || 'Driver error'}`);
      }
      await loadSchedulesAndTags({ preserveForm: true });
      if (state.activeTab === 'runs') await loadRuns();
    } catch (err) {
      state.runningId = null;
      setError(err?.message || 'Manual execution failed.');
      renderActiveTab();
    }
  }

  async function handleDeleteSchedule(id) {
    const sched = state.schedules.find((s) => s.id === id);
    if (!sched) return;
    state.busy = true;
    renderActiveTab();
    try {
      const qs = new URLSearchParams({ projectId: state.projectId }).toString();
      await apiRequest(`/schedules/${encodeURIComponent(id)}?${qs}`, { method: 'DELETE' });
      state.busy = false;
      if (state.editingId === id) resetForm();
      setNotice(`Deleted schedule "${sched.name}".`);
      await loadSchedulesAndTags({ preserveForm: true });
    } catch (err) {
      state.busy = false;
      setError(err?.message || 'Failed to delete schedule.');
      renderActiveTab();
    }
  }

  function startEditSchedule(id) {
    const sched = state.schedules.find((s) => s.id === id);
    if (!sched) return;
    state.editingId = sched.id;
    state.form = {
      name: sched.name,
      deviceId: sched.deviceId,
      mappingId: sched.mappingId,
      writeValue: sched.writeValue === null || sched.writeValue === undefined ? '' : String(sched.writeValue),
      priority: sched.priority === null || sched.priority === undefined ? '' : String(sched.priority),
      recurrenceType: sched.recurrenceType || 'daily',
      timeHhmm: sched.timeHhmm || '08:00',
      days: Array.isArray(sched.days) && sched.days.length ? [...sched.days] : [1, 2, 3, 4, 5],
      intervalMinutes: sched.intervalMinutes || 15,
      runAtLocal: isoToDatetimeLocal(sched.runAtIso),
      timezone: sched.timezone || 'Asia/Dhaka',
      enabled: Boolean(sched.enabled),
    };
    state.error = '';
    state.notice = '';
    renderActiveTab();
  }

  function buildRunsExportUrl(endpoint) {
    const params = new URLSearchParams({ projectId: state.projectId });
    if (state.runsFilterScheduleId) params.set('scheduleId', state.runsFilterScheduleId);
    if (state.runsFilterStatus) params.set('status', state.runsFilterStatus);
    return `${apiBase}/runs/${endpoint}?${params.toString()}`;
  }

  // Form field change synchronization
  pane.addEventListener('input', (event) => {
    const el = event.target;
    if (!(el instanceof Element)) return;
    const field = el.getAttribute('data-sch-field');
    if (!field) return;
    if (field === 'enabled') {
      state.form.enabled = Boolean(el.checked);
    } else if (field === 'intervalMinutes') {
      state.form.intervalMinutes = el.value;
    } else {
      state.form[field] = el.value;
    }
  });

  pane.addEventListener('change', (event) => {
    const el = event.target;
    if (!(el instanceof Element)) return;

    const field = el.getAttribute('data-sch-field');
    if (field) {
      if (field === 'enabled') {
        state.form.enabled = Boolean(el.checked);
        return;
      }
      state.form[field] = el.value;
      if (field === 'deviceId') {
        const firstTag = state.writableTags.find((t) => t.deviceId === el.value);
        state.form.mappingId = firstTag?.mappingId || '';
        state.form.writeValue = firstTag && ['bool', 'boolean'].includes(String(firstTag.dataType || '').toLowerCase())
          ? 'true'
          : '';
        renderActiveTab();
        return;
      }
      if (field === 'mappingId') {
        const sel = getSelectedTagMeta();
        if (sel && ['bool', 'boolean'].includes(String(sel.dataType || '').toLowerCase()) && !['true', 'false'].includes(String(state.form.writeValue))) {
          state.form.writeValue = 'true';
        }
        renderActiveTab();
        return;
      }
      if (field === 'recurrenceType') {
        renderActiveTab();
        return;
      }
    }

    const runsFilter = el.getAttribute('data-sch-runs-filter');
    if (runsFilter) {
      if (runsFilter === 'scheduleId') state.runsFilterScheduleId = el.value;
      if (runsFilter === 'status') state.runsFilterStatus = el.value;
      if (runsFilter === 'limit') state.runsLimit = Number(el.value) || 50;
      state.runsPage = 1;
      loadRuns();
    }
  });

  pane.addEventListener('submit', (event) => {
    const formEl = event.target instanceof Element ? event.target.closest('[data-sch-form]') : null;
    if (!formEl) return;
    event.preventDefault();
    handleSaveForm();
  });

  pane.addEventListener('click', (event) => {
    const el = event.target instanceof Element ? event.target : null;
    if (!el) return;

    const dayPill = el.closest('[data-sch-day-pill]');
    if (dayPill) {
      event.preventDefault();
      const idx = Number(dayPill.getAttribute('data-sch-day-pill'));
      if (Number.isInteger(idx) && idx >= 0 && idx <= 6) {
        if (state.form.days.includes(idx)) {
          state.form.days = state.form.days.filter((d) => d !== idx);
        } else {
          state.form.days = [...state.form.days, idx].sort((a, b) => a - b);
        }
        renderActiveTab();
      }
      return;
    }

    const btn = el.closest('button');
    if (!btn) return;

    const tab = btn.getAttribute('data-sch-tab');
    if (tab && tab !== state.activeTab) {
      state.activeTab = tab;
      state.error = '';
      renderActiveTab();
      if (tab === 'runs') loadRuns();
      else loadSchedulesAndTags({ preserveForm: true });
      return;
    }

    const pageAttr = btn.getAttribute('data-sch-runs-page');
    if (pageAttr) {
      const nextPage = Number(pageAttr);
      if (Number.isInteger(nextPage) && nextPage >= 1 && nextPage !== state.runsPage) {
        state.runsPage = nextPage;
        loadRuns();
      }
      return;
    }

    const action = btn.getAttribute('data-sch-action');
    const id = btn.getAttribute('data-id');
    if (action === 'refresh') {
      loadSchedulesAndTags({ preserveForm: true });
      if (state.activeTab === 'runs') loadRuns();
      return;
    }
    if (action === 'open-comm') {
      openCommAndTags(ctx);
      return;
    }
    if (action === 'reset-form') {
      resetForm();
      state.error = '';
      state.notice = '';
      renderActiveTab();
      return;
    }
    if (action === 'toggle' && id) {
      handleToggleSchedule(id);
      return;
    }
    if (action === 'run-now' && id) {
      handleRunNow(id);
      return;
    }
    if (action === 'edit' && id) {
      startEditSchedule(id);
      return;
    }
    if (action === 'delete' && id) {
      handleDeleteSchedule(id);
      return;
    }
    if (action === 'export-runs-csv') {
      const a = document.createElement('a');
      a.href = buildRunsExportUrl('export.csv');
      a.download = '';
      document.body.appendChild(a);
      a.click();
      a.remove();
      return;
    }
    if (action === 'print-runs-html') {
      window.open(buildRunsExportUrl('export.html'), '_blank', 'noopener');
    }
  });

  if (!state.projectId) {
    renderActiveTab();
    return;
  }

  await loadSchedulesAndTags({ preserveForm: false });
  if (!state.destroyed) {
    state.refreshTimer = setInterval(() => {
      if (state.destroyed || state.busy || state.runningId) return;
      if (state.activeTab === 'runs') {
        loadRuns();
      }
    }, 10_000);
  }
}
