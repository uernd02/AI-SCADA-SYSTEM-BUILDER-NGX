// PURE Presentation & View-State Layer for P4 Live Reports, Scheduler & Event Log.
// Imports ONLY from ../contracts/hostBridge.js and ./api.js.
// Zero store imports, zero sibling module imports, zero raw fetch().

import {
  bindProjectSelector,
  buildProjectBannerHtml,
  deviceStateChipClass,
  ensureP4LiveShellStyles,
  escHtml,
  formatDateTime,
  formatLiveVal,
  qualityChipClass,
  resolveActiveProject,
  severityChipClass,
  triggerUrlDownload,
} from '../contracts/hostBridge.js';

import {
  buildEventLogExportUrl,
  buildReportDownloadUrl,
  buildSchedulerRunsExportUrl,
  createShiftNoteEvent,
  createWriteSchedule,
  deleteReportSchedule,
  deleteWriteSchedule,
  fetchEventLogEvents,
  fetchEventLogSummary,
  fetchReportOverview,
  fetchReportRuns,
  fetchReportSchedules,
  fetchSchedulerRuns,
  fetchWritableTags,
  fetchWriteSchedules,
  runWriteScheduleNow,
  saveReportSchedule,
  updateWriteSchedule,
} from './api.js';

const DEFAULT_TZ = 'Asia/Dhaka';

const RANGE_PRESETS = Object.freeze([
  { id: '1h', label: 'Last 1h', ms: 1 * 60 * 60 * 1000 },
  { id: '6h', label: 'Last 6h', ms: 6 * 60 * 60 * 1000 },
  { id: '24h', label: 'Last 24h', ms: 24 * 60 * 60 * 1000 },
  { id: '7d', label: 'Last 7d', ms: 7 * 24 * 60 * 60 * 1000 },
  { id: '30d', label: 'Last 30d', ms: 30 * 24 * 60 * 60 * 1000 },
]);

const REPORT_CADENCES = Object.freeze([
  { value: 'hourly', label: 'Hourly' },
  { value: 'shift-8h', label: 'Shift (8h)' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'monthly', label: 'Monthly' },
]);

const REPORT_FORMATS = Object.freeze([
  { value: 'xlsx', label: 'XLSX (OpenXML)' },
  { value: 'html', label: 'PDF / Print HTML' },
  { value: 'csv', label: 'CSV' },
  { value: 'json', label: 'JSON' },
]);

const EVENT_CATEGORIES = Object.freeze([
  'ALL',
  'COMM',
  'WRITE',
  'ALARM',
  'CONFIG',
  'ENTITLEMENT',
  'REPORT',
  'SCHEDULER',
  'SYSTEM',
]);

const EVENT_SEVERITIES = Object.freeze([
  'all',
  'info',
  'warn',
  'error',
  'critical',
]);

const WEEKDAY_NAMES = Object.freeze(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);

/** @type {WeakMap<HTMLElement, any>} */
const paneSessions = new WeakMap();

function getRangeBounds(rangeId) {
  const preset = RANGE_PRESETS.find((r) => r.id === rangeId) || RANGE_PRESETS[2];
  const to = Date.now();
  const from = to - preset.ms;
  return { from, to, preset };
}

function defaultOnceDateTimeLocal() {
  const d = new Date(Date.now() + 10 * 60 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatPct(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '—';
  return `${Number(n.toFixed(1))}%`;
}

function formatCreatedAt(val) {
  if (val === null || val === undefined || val === '') return '—';
  if (typeof val === 'number') return formatDateTime(val);
  const parsed = Date.parse(String(val));
  if (Number.isFinite(parsed)) return formatDateTime(parsed);
  return String(val);
}

function categoryChipClass(cat) {
  const c = String(cat || '').toUpperCase();
  if (c === 'ALARM') return 'crit';
  if (c === 'WRITE' || c === 'SCHEDULER') return 'warn';
  if (c === 'COMM' || c === 'REPORT') return 'cyan';
  if (c === 'CONFIG' || c === 'ENTITLEMENT') return 'ok';
  return '';
}

function runStatusChipClass(status) {
  const s = String(status || '').toLowerCase();
  if (s === 'ok' || s === 'success' || s === 'succeeded') return 'ok';
  if (s === 'fail' || s === 'failed' || s === 'error') return 'crit';
  return 'warn';
}

function alarmStateChipClass(st) {
  const s = String(st || '').toUpperCase();
  if (s === 'ACTIVE' || s === 'UNACK' || s === 'TRIGGERED') return 'crit';
  if (s === 'ACK' || s === 'ACKNOWLEDGED' || s === 'SHELVED') return 'warn';
  if (s === 'CLEARED' || s === 'NORMAL' || s === 'OK') return 'ok';
  return '';
}

function createSession(pane, ctx) {
  const identity = resolveActiveProject(ctx);
  const projects = Array.isArray(ctx?.projects) ? ctx.projects : [];
  const activeProject = projects.find((p) => p.id === identity.projectId);
  const projectName = activeProject?.name || identity.projectName || identity.projectId;

  return {
    pane,
    ctx,
    disposed: false,
    controllers: new Set(),
    timers: new Set(),
    state: {
      projectId: identity.projectId,
      projectName,
      projects,
      role: identity.role,
      actor: identity.actor,
      isViewer: identity.role === 'viewer',
      tz: DEFAULT_TZ,
      rangeId: '24h',
      rangeFrom: Date.now() - 24 * 60 * 60 * 1000,
      rangeTo: Date.now(),

      // Sub-tabs
      leftTab: 'metrics', // 'metrics' | 'alarms' | 'receipts'
      rightTab: 'report-schedules', // 'report-schedules' | 'write-scheduler' | 'scheduler-report'

      // Loading & banner feedback
      loading: false,
      busyAction: '',
      notice: null, // { type: 'ok' | 'err', text: string }
      errors: {
        overview: '',
        runs: '',
        reportSchedules: '',
        writeSchedules: '',
        schedulerRuns: '',
        eventLog: '',
      },

      // Data payloads
      overview: null,
      reportRuns: { items: [], total: 0, page: 1, limit: 15, totalPages: 1 },
      reportSchedules: [],
      writableTags: [],
      writeSchedules: { summary: null, items: [] },
      schedulerRuns: { stats: null, pagination: { page: 1, total: 0, totalPages: 1 }, items: [] },
      eventSummary: null,
      eventLog: { items: [], total: 0, page: 1, limit: 25, totalPages: 1 },

      // Event Log filters & shift note draft
      eventFilter: {
        category: 'ALL',
        severity: 'all',
        q: '',
      },
      shiftNoteDraft: '',

      // Report Schedule form state
      showRepSchedForm: false,
      repSchedDraft: {
        name: '',
        cadence: 'daily',
        format: 'xlsx',
        timezone: DEFAULT_TZ,
        enabled: true,
      },

      // Device Write Schedule form state
      showWriteSchedForm: false,
      writeSchedDraft: {
        name: '',
        tagKey: '',
        writeValue: '',
        recurrenceType: 'daily',
        timeHhmm: '08:00',
        days: [1, 2, 3, 4, 5],
        intervalMinutes: '15',
        runAtLocal: defaultOnceDateTimeLocal(),
        timezone: DEFAULT_TZ,
        enabled: false,
      },
    },
  };
}

function trackController(session) {
  const ctrl = new AbortController();
  session.controllers.add(ctrl);
  return ctrl;
}

function releaseController(session, ctrl) {
  session.controllers.delete(ctrl);
}

function scheduleTimer(session, fn, ms) {
  const id = setTimeout(() => {
    session.timers.delete(id);
    if (!session.disposed) fn();
  }, ms);
  session.timers.add(id);
  return id;
}

function clearSessionResources(session) {
  if (!session) return;
  session.disposed = true;
  for (const ctrl of session.controllers) {
    try { ctrl.abort(); } catch { /* ignore */ }
  }
  session.controllers.clear();
  for (const tid of session.timers) {
    clearTimeout(tid);
    clearInterval(tid);
  }
  session.timers.clear();
}

function setNotice(session, type, text) {
  session.state.notice = { type, text };
  render(session);
}

function isAbortError(err) {
  return err?.name === 'AbortError' || String(err?.message || '').toLowerCase().includes('abort');
}

// ==================== DATA LOADERS ====================

async function loadAllData(session) {
  const st = session.state;
  if (!st.projectId) {
    render(session);
    return;
  }

  if (session.loadAllController) {
    try { session.loadAllController.abort(); } catch { /* ignore */ }
    releaseController(session, session.loadAllController);
    session.loadAllController = null;
  }

  const { from, to } = getRangeBounds(st.rangeId);
  st.rangeFrom = from;
  st.rangeTo = to;
  st.loading = true;
  st.errors = {
    overview: '',
    runs: '',
    reportSchedules: '',
    writeSchedules: '',
    schedulerRuns: '',
    eventLog: '',
  };
  render(session);

  const ctrl = trackController(session);
  session.loadAllController = ctrl;
  const signal = ctrl.signal;
  const pid = st.projectId;

  const [
    ovRes,
    runsRes,
    repSchedRes,
    wTagsRes,
    wSchedRes,
    sRunsRes,
    evSumRes,
    evListRes,
  ] = await Promise.allSettled([
    fetchReportOverview({ projectId: pid, from, to, tz: st.tz, signal }),
    fetchReportRuns({ projectId: pid, page: st.reportRuns.page, limit: st.reportRuns.limit, signal }),
    fetchReportSchedules({ projectId: pid, signal }),
    fetchWritableTags({ projectId: pid, signal }),
    fetchWriteSchedules({ projectId: pid, signal }),
    fetchSchedulerRuns({ projectId: pid, page: st.schedulerRuns.pagination.page || 1, limit: 15, signal }),
    fetchEventLogSummary({ projectId: pid, signal }),
    fetchEventLogEvents({
      projectId: pid,
      category: st.eventFilter.category,
      severity: st.eventFilter.severity,
      q: st.eventFilter.q,
      page: st.eventLog.page,
      limit: st.eventLog.limit,
      signal,
    }),
  ]);

  releaseController(session, ctrl);
  if (session.disposed) return;

  if (ovRes.status === 'fulfilled') {
    st.overview = ovRes.value;
    if (ovRes.value?.projectName) st.projectName = ovRes.value.projectName;
  } else if (!isAbortError(ovRes.reason)) {
    st.errors.overview = ovRes.reason?.message || 'Failed to load report overview.';
  }

  if (runsRes.status === 'fulfilled') {
    const d = runsRes.value || {};
    st.reportRuns = {
      items: Array.isArray(d.items) ? d.items : [],
      total: Number(d.total || 0),
      page: Number(d.page || 1),
      limit: Number(d.limit || 15),
      totalPages: Math.max(1, Number(d.totalPages || 1)),
    };
  } else if (!isAbortError(runsRes.reason)) {
    st.errors.runs = runsRes.reason?.message || 'Failed to load report runs.';
  }

  if (repSchedRes.status === 'fulfilled') {
    st.reportSchedules = Array.isArray(repSchedRes.value?.items) ? repSchedRes.value.items : [];
  } else if (!isAbortError(repSchedRes.reason)) {
    st.errors.reportSchedules = repSchedRes.reason?.message || 'Failed to load report schedules.';
  }

  if (wTagsRes.status === 'fulfilled') {
    st.writableTags = Array.isArray(wTagsRes.value?.tags) ? wTagsRes.value.tags : [];
    if (!st.writeSchedDraft.tagKey && st.writableTags.length > 0) {
      const t0 = st.writableTags[0];
      st.writeSchedDraft.tagKey = `${t0.deviceId || ''}::${t0.mappingId || t0.tag || ''}`;
    }
  } else if (!isAbortError(wTagsRes.reason)) {
    st.errors.writeSchedules = wTagsRes.reason?.message || 'Failed to load writable tags.';
  }

  if (wSchedRes.status === 'fulfilled') {
    const d = wSchedRes.value || {};
    st.writeSchedules = {
      summary: d.summary || null,
      items: Array.isArray(d.items) ? d.items : [],
    };
  } else if (!isAbortError(wSchedRes.reason)) {
    st.errors.writeSchedules = wSchedRes.reason?.message || 'Failed to load device write schedules.';
  }

  if (sRunsRes.status === 'fulfilled') {
    const d = sRunsRes.value || {};
    const pg = d.pagination || {};
    st.schedulerRuns = {
      stats: d.stats || null,
      pagination: {
        page: Number(pg.page || 1),
        total: Number(pg.total || 0),
        totalPages: Math.max(1, Number(pg.totalPages || 1)),
      },
      items: Array.isArray(d.items) ? d.items : [],
    };
  } else if (!isAbortError(sRunsRes.reason)) {
    st.errors.schedulerRuns = sRunsRes.reason?.message || 'Failed to load scheduler execution runs.';
  }

  if (evSumRes.status === 'fulfilled') {
    st.eventSummary = evSumRes.value || null;
  }

  if (evListRes.status === 'fulfilled') {
    const d = evListRes.value || {};
    st.eventLog = {
      items: Array.isArray(d.items) ? d.items : [],
      total: Number(d.total || 0),
      page: Number(d.page || 1),
      limit: Number(d.limit || 25),
      totalPages: Math.max(1, Number(d.totalPages || 1)),
    };
  } else if (!isAbortError(evListRes.reason)) {
    st.errors.eventLog = evListRes.reason?.message || 'Failed to load event log.';
  }

  if (session.disposed || ctrl.signal.aborted || session.loadAllController !== ctrl) {
    releaseController(session, ctrl);
    return;
  }
  releaseController(session, ctrl);
  session.loadAllController = null;
  st.loading = false;
  render(session);
}

async function reloadReportRuns(session, page = session.state.reportRuns.page) {
  const st = session.state;
  if (!st.projectId) return;
  const ctrl = trackController(session);
  try {
    const d = await fetchReportRuns({ projectId: st.projectId, page, limit: st.reportRuns.limit, signal: ctrl.signal });
    if (session.disposed) return;
    st.reportRuns = {
      items: Array.isArray(d?.items) ? d.items : [],
      total: Number(d?.total || 0),
      page: Number(d?.page || page),
      limit: Number(d?.limit || st.reportRuns.limit),
      totalPages: Math.max(1, Number(d?.totalPages || 1)),
    };
    st.errors.runs = '';
  } catch (err) {
    if (!isAbortError(err) && !session.disposed) {
      st.errors.runs = err?.message || 'Failed to load report receipts.';
    }
  } finally {
    releaseController(session, ctrl);
    if (!session.disposed) render(session);
  }
}

async function reloadReportSchedules(session) {
  const st = session.state;
  if (!st.projectId) return;
  const ctrl = trackController(session);
  try {
    const d = await fetchReportSchedules({ projectId: st.projectId, signal: ctrl.signal });
    if (session.disposed) return;
    st.reportSchedules = Array.isArray(d?.items) ? d.items : [];
    st.errors.reportSchedules = '';
  } catch (err) {
    if (!isAbortError(err) && !session.disposed) {
      st.errors.reportSchedules = err?.message || 'Failed to load report schedules.';
    }
  } finally {
    releaseController(session, ctrl);
    if (!session.disposed) render(session);
  }
}

async function reloadWriteScheduler(session, runsPage = session.state.schedulerRuns.pagination.page || 1) {
  const st = session.state;
  if (!st.projectId) return;
  const ctrl = trackController(session);
  const [wTagsRes, wSchedRes, sRunsRes] = await Promise.allSettled([
    fetchWritableTags({ projectId: st.projectId, signal: ctrl.signal }),
    fetchWriteSchedules({ projectId: st.projectId, signal: ctrl.signal }),
    fetchSchedulerRuns({ projectId: st.projectId, page: runsPage, limit: 15, signal: ctrl.signal }),
  ]);
  releaseController(session, ctrl);
  if (session.disposed) return;

  if (wTagsRes.status === 'fulfilled') {
    st.writableTags = Array.isArray(wTagsRes.value?.tags) ? wTagsRes.value.tags : [];
  }
  if (wSchedRes.status === 'fulfilled') {
    const d = wSchedRes.value || {};
    st.writeSchedules = {
      summary: d.summary || null,
      items: Array.isArray(d.items) ? d.items : [],
    };
    st.errors.writeSchedules = '';
  } else if (!isAbortError(wSchedRes.reason)) {
    st.errors.writeSchedules = wSchedRes.reason?.message || 'Failed to load device write schedules.';
  }
  if (sRunsRes.status === 'fulfilled') {
    const d = sRunsRes.value || {};
    const pg = d.pagination || {};
    st.schedulerRuns = {
      stats: d.stats || null,
      pagination: {
        page: Number(pg.page || runsPage),
        total: Number(pg.total || 0),
        totalPages: Math.max(1, Number(pg.totalPages || 1)),
      },
      items: Array.isArray(d.items) ? d.items : [],
    };
    st.errors.schedulerRuns = '';
  } else if (!isAbortError(sRunsRes.reason)) {
    st.errors.schedulerRuns = sRunsRes.reason?.message || 'Failed to load scheduler runs.';
  }
  render(session);
}

async function reloadEventLog(session, page = session.state.eventLog.page) {
  const st = session.state;
  if (!st.projectId) return;
  const ctrl = trackController(session);
  const [sumRes, evRes] = await Promise.allSettled([
    fetchEventLogSummary({ projectId: st.projectId, signal: ctrl.signal }),
    fetchEventLogEvents({
      projectId: st.projectId,
      category: st.eventFilter.category,
      severity: st.eventFilter.severity,
      q: st.eventFilter.q,
      page,
      limit: st.eventLog.limit,
      signal: ctrl.signal,
    }),
  ]);
  releaseController(session, ctrl);
  if (session.disposed) return;

  if (sumRes.status === 'fulfilled') {
    st.eventSummary = sumRes.value || null;
  }
  if (evRes.status === 'fulfilled') {
    const d = evRes.value || {};
    st.eventLog = {
      items: Array.isArray(d.items) ? d.items : [],
      total: Number(d.total || 0),
      page: Number(d.page || page),
      limit: Number(d.limit || st.eventLog.limit),
      totalPages: Math.max(1, Number(d.totalPages || 1)),
    };
    st.errors.eventLog = '';
  } else if (!isAbortError(evRes.reason)) {
    st.errors.eventLog = evRes.reason?.message || 'Failed to load event log.';
  }
  render(session);
}

// ==================== RENDER HELPERS ====================

function renderBanner(st) {
  const rangeOpts = RANGE_PRESETS.map(
    (r) => `<option value="${escHtml(r.id)}" ${r.id === st.rangeId ? 'selected' : ''}>${escHtml(r.label)}</option>`
  ).join('');

  const extraHtml = `
    <label style="font-size:10px;color:var(--text-muted);">Range:</label>
    <select class="tb-select" data-p4-rep-range aria-label="Report Time Range" style="height:24px;font-size:11px;min-width:96px;">
      ${rangeOpts}
    </select>
    <button type="button" class="btn sm" data-p4-rep-refresh ${st.loading ? 'disabled' : ''}>${st.loading ? 'Syncing…' : '↻ Refresh'}</button>
  `;

  return buildProjectBannerHtml({
    sectionBadge: 'P4 LIVE · REPORTS, SCHEDULER & EVENT LOG',
    projects: st.projects,
    activeProjectId: st.projectId,
    activeProjectName: st.projectName,
    extraHtml,
  });
}

function renderLeftPanel(st) {
  const ov = st.overview || {};
  const totals = ov.totals || {};
  const alarmSum = ov.alarmSummary || {};
  const sev = alarmSum.bySeverity || {};
  const devices = Array.isArray(ov.devices) ? ov.devices : [];
  const connectedCount = devices.filter((d) => String(d?.state || '').toLowerCase() === 'connected').length;
  const sampleCount = Number(ov.sampleCount ?? totals.totalSamples ?? 0);

  const deviceChipsHtml = devices.length
    ? devices.slice(0, 6).map((d) => `
        <span class="chip ${deviceStateChipClass(d.state)}" style="height:17px;font-size:9px;padding:0 5px;">
          ${escHtml(d.name || d.id)}${d.protocol ? ` · ${escHtml(d.protocol)}` : ''}
        </span>`).join(' ')
    : '<span style="color:var(--text-muted);">No devices registered</span>';

  let subContentHtml = '';

  if (st.leftTab === 'metrics') {
    const metrics = Array.isArray(ov.tagMetrics) ? ov.tagMetrics : [];
    const rows = metrics.length
      ? metrics.map((m) => `
          <tr>
            <td>
              <strong>${escHtml(m.tag)}</strong>
              <div style="font-size:9.5px;color:var(--text-muted);">${escHtml(m.deviceName || '—')}${m.protocol ? ` · ${escHtml(m.protocol)}` : ''}</div>
            </td>
            <td class="num" style="white-space:nowrap;">
              ${escHtml(formatLiveVal(m.liveValue, m.unit || ''))}
              <span class="chip ${qualityChipClass(m.liveQuality)}" style="height:16px;font-size:9px;padding:0 4px;margin-left:3px;">${escHtml(m.liveQuality || '—')}</span>
            </td>
            <td class="num num-col">${Number(m.count || 0)}</td>
            <td class="num num-col">${escHtml(formatLiveVal(m.min))}</td>
            <td class="num num-col">${escHtml(formatLiveVal(m.avg))}</td>
            <td class="num num-col">${escHtml(formatLiveVal(m.max))}</td>
            <td class="num num-col">${escHtml(formatPct(m.goodPct))}</td>
          </tr>`).join('')
      : `<tr><td colspan="7" class="p4-live-empty">${st.loading ? 'Loading live tag metrics…' : 'No tag metrics recorded in the selected window.'}</td></tr>`;

    subContentHtml = `
      ${st.errors.overview ? `<div class="p4-live-err" style="margin-bottom:6px;">${escHtml(st.errors.overview)}</div>` : ''}
      <div class="table-wrap" style="max-height:310px;overflow-y:auto;">
        <table class="data-table compact">
          <thead>
            <tr>
              <th>Tag &amp; Device</th>
              <th>Live</th>
              <th class="num-col">Samples</th>
              <th class="num-col">Min</th>
              <th class="num-col">Avg</th>
              <th class="num-col">Max</th>
              <th class="num-col">Good %</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`;
  } else if (st.leftTab === 'alarms') {
    const topTags = Array.isArray(alarmSum.topTags) ? alarmSum.topTags : [];
    const recentAlarms = Array.isArray(ov.recentAlarms) ? ov.recentAlarms : [];

    const topTagsHtml = topTags.length
      ? `<div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;margin-bottom:6px;font-size:10px;color:var(--text-muted);">
          <span>Top Alarming Tags:</span>
          ${topTags.slice(0, 6).map((t) => `<span class="chip warn" style="height:17px;font-size:9.5px;">${escHtml(t.tag)} (${Number(t.count || 0)})</span>`).join('')}
        </div>`
      : '';

    const rows = recentAlarms.length
      ? recentAlarms.map((a) => `
          <tr>
            <td class="num" style="white-space:nowrap;">${escHtml(formatDateTime(a.tsMs))}</td>
            <td><strong>${escHtml(a.tag)}</strong><div style="font-size:9.5px;color:var(--text-muted);">${escHtml(a.ruleName || '—')}</div></td>
            <td><span class="chip ${severityChipClass(a.severity)}">${escHtml(a.severity || '—')}</span></td>
            <td><span class="chip ${alarmStateChipClass(a.state)}">${escHtml(a.state || '—')}</span></td>
            <td class="num" style="white-space:nowrap;">${escHtml(formatLiveVal(a.value))} / ${escHtml(formatLiveVal(a.threshold))}</td>
            <td style="font-size:10px;color:var(--text-secondary);">${escHtml(a.message || '—')}</td>
          </tr>`).join('')
      : `<tr><td colspan="6" class="p4-live-empty">${st.loading ? 'Loading live alarm report…' : 'No alarm events recorded in the selected window.'}</td></tr>`;

    subContentHtml = `
      ${st.errors.overview ? `<div class="p4-live-err" style="margin-bottom:6px;">${escHtml(st.errors.overview)}</div>` : ''}
      ${topTagsHtml}
      <div class="table-wrap" style="max-height:310px;overflow-y:auto;">
        <table class="data-table compact">
          <thead>
            <tr>
              <th>Time</th>
              <th>Tag &amp; Rule</th>
              <th>Severity</th>
              <th>State</th>
              <th>Val / Thr</th>
              <th>Message</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`;
  } else {
    const runs = st.reportRuns.items;
    const rows = runs.length
      ? runs.map((r) => {
          const sm = r.summary || {};
          return `
            <tr>
              <td class="num" style="white-space:nowrap;">${escHtml(formatCreatedAt(r.createdAt))}</td>
              <td>
                <strong>${escHtml(r.title || sm.filename || r.id)}</strong>
                <div class="num" style="font-size:9.5px;color:var(--text-muted);">${escHtml(sm.filename || r.id)}</div>
              </td>
              <td><span class="chip cyan">${escHtml(String(r.format || '—').toUpperCase())}</span></td>
              <td class="num" style="font-size:9.8px;white-space:nowrap;">${escHtml(formatDateTime(r.fromMs))} → ${escHtml(formatDateTime(r.toMs))}</td>
              <td class="num" style="font-size:10px;white-space:nowrap;">
                ${Number(r.rowCount || 0)} rows · ${Number(sm.tagCount ?? 0)} tags · ${Number(sm.sampleCount ?? 0)} smp · ${escHtml(formatPct(sm.goodPct))} · ${Number(sm.alarmCount ?? 0)} alm
              </td>
            </tr>`;
        }).join('')
      : `<tr><td colspan="5" class="p4-live-empty">${st.loading ? 'Loading export receipts…' : 'No report export receipts recorded yet. Use the export buttons above to generate one.'}</td></tr>`;

    subContentHtml = `
      ${st.errors.runs ? `<div class="p4-live-err" style="margin-bottom:6px;">${escHtml(st.errors.runs)}</div>` : ''}
      <div class="table-wrap" style="max-height:275px;overflow-y:auto;">
        <table class="data-table compact">
          <thead>
            <tr>
              <th>Created</th>
              <th>Title &amp; File</th>
              <th>Format</th>
              <th>Range</th>
              <th>Summary</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      <div class="p4-live-pager">
        <span class="num">Page ${st.reportRuns.page} / ${st.reportRuns.totalPages} · ${st.reportRuns.total} receipts</span>
        <div style="display:flex;gap:4px;">
          <button type="button" class="btn sm" data-p4-runs-page="${st.reportRuns.page - 1}" ${st.reportRuns.page <= 1 ? 'disabled' : ''}>◀ Prev</button>
          <button type="button" class="btn sm" data-p4-runs-page="${st.reportRuns.page + 1}" ${st.reportRuns.page >= st.reportRuns.totalPages ? 'disabled' : ''}>Next ▶</button>
        </div>
      </div>`;
  }

  return `
    <div class="panel">
      <div class="panel-head">
        <span class="pane-title">Live Report Preview (Operational · Historian · Alarm Report)</span>
        <span class="chip cyan num">${sampleCount.toLocaleString()} samples</span>
      </div>
      <div class="panel-body">
        <div class="kv-table">
          <div class="kv-item">
            <span class="k">Total Tags / With Data</span>
            <span class="v num"><strong>${Number(totals.totalTags || 0)}</strong> total · <strong>${Number(totals.tagsWithData || 0)}</strong> with data</span>
          </div>
          <div class="kv-item">
            <span class="k">Samples &amp; Good %</span>
            <span class="v num">
              <strong>${Number(totals.totalSamples || 0).toLocaleString()}</strong>
              (${Number(totals.goodSamples || 0).toLocaleString()} good / ${Number(totals.badSamples || 0).toLocaleString()} bad) ·
              <span class="chip ${Number(totals.overallGoodPct || 0) >= 95 ? 'ok' : (Number(totals.overallGoodPct || 0) >= 80 ? 'warn' : 'crit')}" style="height:17px;font-size:9.5px;">${escHtml(formatPct(totals.overallGoodPct))}</span>
            </span>
          </div>
          <div class="kv-item">
            <span class="k">Alarm Events Summary</span>
            <span class="v num">
              <strong>${Number(alarmSum.totalEvents || 0)}</strong> total ·
              <span class="chip crit" style="height:17px;font-size:9px;">CRIT ${Number(sev.CRITICAL || 0)}</span>
              <span class="chip warn" style="height:17px;font-size:9px;">HIGH ${Number(sev.HIGH || 0)}</span>
              <span class="chip cyan" style="height:17px;font-size:9px;">MED ${Number(sev.MEDIUM || 0)}</span>
              <span class="chip" style="height:17px;font-size:9px;">LOW ${Number(sev.LOW || 0)}</span>
            </span>
          </div>
          <div class="kv-item">
            <span class="k">Connected Devices (${connectedCount}/${devices.length})</span>
            <span class="v" style="display:flex;gap:4px;flex-wrap:wrap;justify-content:flex-end;">${deviceChipsHtml}</span>
          </div>
        </div>

        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
          <div class="seg-group" role="tablist" aria-label="Report Preview Sections">
            <button type="button" class="seg-btn ${st.leftTab === 'metrics' ? 'active' : ''}" data-p4-left-tab="metrics">Tag Metrics (${Array.isArray(ov.tagMetrics) ? ov.tagMetrics.length : 0})</button>
            <button type="button" class="seg-btn ${st.leftTab === 'alarms' ? 'active' : ''}" data-p4-left-tab="alarms">Alarm Report (${Number(alarmSum.totalEvents || 0)})</button>
            <button type="button" class="seg-btn ${st.leftTab === 'receipts' ? 'active' : ''}" data-p4-left-tab="receipts">Export Receipts (${st.reportRuns.total})</button>
          </div>
        </div>

        ${subContentHtml}
      </div>
    </div>`;
}

function renderReportSchedulesTab(st) {
  const roAttr = st.isViewer ? 'disabled title="Viewer Role — Read Only"' : '';
  const draft = st.repSchedDraft;

  const formHtml = st.showRepSchedForm && !st.isViewer
    ? `
      <form data-p4-rep-sched-form style="padding:8px;border-bottom:1px solid var(--border-hairline);background:var(--bg-input);display:flex;flex-direction:column;gap:6px;">
        <div style="display:grid;grid-template-columns:1.4fr 1fr 1fr;gap:6px;align-items:end;">
          <div>
            <label style="font-size:9.5px;color:var(--text-muted);display:block;">Schedule Name</label>
            <input class="input" name="name" value="${escHtml(draft.name)}" placeholder="e.g. Daily Shift Energy Report" required style="padding:3px 6px;font-size:10.5px;width:100%;" />
          </div>
          <div>
            <label style="font-size:9.5px;color:var(--text-muted);display:block;">Cadence</label>
            <select class="tb-select" name="cadence" style="width:100%;height:26px;font-size:10.5px;">
              ${REPORT_CADENCES.map((c) => `<option value="${escHtml(c.value)}" ${draft.cadence === c.value ? 'selected' : ''}>${escHtml(c.label)}</option>`).join('')}
            </select>
          </div>
          <div>
            <label style="font-size:9.5px;color:var(--text-muted);display:block;">Format</label>
            <select class="tb-select" name="format" style="width:100%;height:26px;font-size:10.5px;">
              ${REPORT_FORMATS.map((f) => `<option value="${escHtml(f.value)}" ${draft.format === f.value ? 'selected' : ''}>${escHtml(f.label)}</option>`).join('')}
            </select>
          </div>
        </div>
        <div style="display:flex;align-items:end;justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <div>
              <label style="font-size:9.5px;color:var(--text-muted);display:block;">Timezone</label>
              <input class="input num" name="timezone" value="${escHtml(draft.timezone || DEFAULT_TZ)}" style="padding:3px 6px;font-size:10.5px;width:140px;" />
            </div>
            <label style="display:inline-flex;align-items:center;gap:4px;font-size:10.5px;margin-top:12px;cursor:pointer;">
              <input type="checkbox" name="enabled" ${draft.enabled ? 'checked' : ''} />
              <span>Enabled</span>
            </label>
          </div>
          <div style="display:flex;gap:5px;">
            <button type="button" class="btn sm" data-p4-rep-sched-cancel>Cancel</button>
            <button type="submit" class="btn sm ok" ${st.busyAction ? 'disabled' : ''}>Save Schedule</button>
          </div>
        </div>
      </form>`
    : '';

  const rows = st.reportSchedules.length
    ? st.reportSchedules.map((s) => `
        <tr>
          <td>
            <strong>${escHtml(s.name)}</strong>
            <div class="num" style="font-size:9.5px;color:var(--text-muted);">
              <span class="chip cyan" style="height:16px;font-size:9px;padding:0 4px;">${escHtml(s.timezone || DEFAULT_TZ)}</span>
              <span style="margin-left:4px;color:${s.enabled ? 'var(--status-ok)' : 'var(--status-warn)'};">${s.enabled ? 'ACTIVE' : 'PAUSED'}</span>
            </div>
          </td>
          <td style="white-space:nowrap;">
            <span class="chip">${escHtml(s.cadence || '—')}</span>
            <span class="chip cyan" style="margin-left:3px;">${escHtml(String(s.format || 'xlsx').toUpperCase())}</span>
          </td>
          <td class="num" style="font-size:10px;white-space:nowrap;">${escHtml(formatCreatedAt(s.lastRunAt))}</td>
          <td style="white-space:nowrap;">
            <button type="button" class="btn sm primary" data-p4-rep-sched-run="${escHtml(s.id)}">Run Now</button>
            <button type="button" class="btn sm crit" data-p4-rep-sched-del="${escHtml(s.id)}" ${roAttr}>Delete</button>
          </td>
        </tr>`).join('')
    : `<tr><td colspan="4" class="p4-live-empty">${st.loading ? 'Loading report schedules…' : 'No live report schedules configured for this project.'}</td></tr>`;

  return `
    <div class="p4-live-toolbar" style="justify-content:space-between;">
      <span style="font-size:10.5px;color:var(--text-secondary);">SQLite Report Schedules (${st.reportSchedules.length})</span>
      <button type="button" class="btn sm primary" data-p4-rep-sched-toggle ${roAttr}>${st.showRepSchedForm ? '✕ Close Form' : '+ Add Schedule'}</button>
    </div>
    ${st.errors.reportSchedules ? `<div class="p4-live-err" style="margin:6px;">${escHtml(st.errors.reportSchedules)}</div>` : ''}
    ${formHtml}
    <div class="table-wrap" style="max-height:330px;overflow-y:auto;">
      <table class="data-table compact">
        <thead>
          <tr>
            <th>Schedule &amp; TZ</th>
            <th>Cadence &amp; Format</th>
            <th>Last Run</th>
            <th>Action</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
}

function renderWriteSchedulerTab(st) {
  const roAttr = st.isViewer ? 'disabled title="Viewer Role — Read Only"' : '';
  const summary = st.writeSchedules.summary || {};
  const items = st.writeSchedules.items || [];
  const draft = st.writeSchedDraft;
  const writableTags = st.writableTags || [];

  const selectedTag = writableTags.find((t) => `${t.deviceId || ''}::${t.mappingId || t.tag || ''}` === draft.tagKey) || writableTags[0] || null;
  const boundsHint = selectedTag && (selectedTag.writeMin !== null && selectedTag.writeMin !== undefined || selectedTag.writeMax !== null && selectedTag.writeMax !== undefined)
    ? `Range: ${selectedTag.writeMin ?? '−∞'} .. ${selectedTag.writeMax ?? '+∞'}${selectedTag.unit ? ` ${selectedTag.unit}` : ''}`
    : (selectedTag?.unit ? `Unit: ${selectedTag.unit}` : '');

  let recurrenceFieldHtml = '';
  if (draft.recurrenceType === 'interval') {
    recurrenceFieldHtml = `
      <div>
        <label style="font-size:9.5px;color:var(--text-muted);display:block;">Interval (minutes)</label>
        <input class="input num" type="number" min="1" step="1" name="intervalMinutes" value="${escHtml(draft.intervalMinutes)}" required style="padding:3px 6px;font-size:10.5px;width:100%;" />
      </div>`;
  } else if (draft.recurrenceType === 'once') {
    recurrenceFieldHtml = `
      <div>
        <label style="font-size:9.5px;color:var(--text-muted);display:block;">Run At (local)</label>
        <input class="input num" type="datetime-local" name="runAtLocal" value="${escHtml(draft.runAtLocal)}" required style="padding:3px 6px;font-size:10.5px;width:100%;" />
      </div>`;
  } else {
    recurrenceFieldHtml = `
      <div>
        <label style="font-size:9.5px;color:var(--text-muted);display:block;">Time (HH:MM)</label>
        <input class="input num" type="time" name="timeHhmm" value="${escHtml(draft.timeHhmm || '08:00')}" required style="padding:3px 6px;font-size:10.5px;width:100%;" />
      </div>`;
  }

  const weeklyDaysHtml = draft.recurrenceType === 'weekly'
    ? `
      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:10px;">
        <span style="color:var(--text-muted);">Days:</span>
        ${WEEKDAY_NAMES.map((lbl, idx) => `
          <label style="display:inline-flex;align-items:center;gap:3px;cursor:pointer;">
            <input type="checkbox" name="days" value="${idx}" ${draft.days.includes(idx) ? 'checked' : ''} />
            <span>${lbl}</span>
          </label>`).join('')}
      </div>`
    : '';

  const formHtml = st.showWriteSchedForm && !st.isViewer
    ? `
      <form data-p4-write-sched-form style="padding:8px;border-bottom:1px solid var(--border-hairline);background:var(--bg-input);display:flex;flex-direction:column;gap:6px;">
        ${writableTags.length === 0
          ? `<div class="p4-live-err">No write-enabled device tags found for this project. Enable write access on a communication mapping first.</div>`
          : `
            <div style="display:grid;grid-template-columns:1.2fr 1.6fr;gap:6px;align-items:end;">
              <div>
                <label style="font-size:9.5px;color:var(--text-muted);display:block;">Schedule Name</label>
                <input class="input" name="name" value="${escHtml(draft.name)}" placeholder="e.g. Night Chiller Setpoint" required style="padding:3px 6px;font-size:10.5px;width:100%;" />
              </div>
              <div>
                <label style="font-size:9.5px;color:var(--text-muted);display:block;">Writable Tag</label>
                <select class="tb-select" name="tagKey" style="width:100%;height:26px;font-size:10.5px;">
                  ${writableTags.map((t) => {
                    const key = `${t.deviceId || ''}::${t.mappingId || t.tag || ''}`;
                    return `<option value="${escHtml(key)}" ${key === (selectedTag ? `${selectedTag.deviceId || ''}::${selectedTag.mappingId || selectedTag.tag || ''}` : '') ? 'selected' : ''}>${escHtml(t.tag)} · ${escHtml(t.deviceName || t.deviceId)} (${escHtml(t.protocol || 'DEV')})</option>`;
                  }).join('')}
                </select>
              </div>
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px;align-items:end;">
              <div>
                <label style="font-size:9.5px;color:var(--text-muted);display:block;">Write Value ${boundsHint ? `<span class="num">(${escHtml(boundsHint)})</span>` : ''}</label>
                <input class="input num" name="writeValue" value="${escHtml(draft.writeValue)}" placeholder="e.g. 22.5 or true" required style="padding:3px 6px;font-size:10.5px;width:100%;" />
              </div>
              <div>
                <label style="font-size:9.5px;color:var(--text-muted);display:block;">Recurrence</label>
                <select class="tb-select" name="recurrenceType" style="width:100%;height:26px;font-size:10.5px;">
                  <option value="daily" ${draft.recurrenceType === 'daily' ? 'selected' : ''}>Daily</option>
                  <option value="interval" ${draft.recurrenceType === 'interval' ? 'selected' : ''}>Interval</option>
                  <option value="once" ${draft.recurrenceType === 'once' ? 'selected' : ''}>Once</option>
                  <option value="weekly" ${draft.recurrenceType === 'weekly' ? 'selected' : ''}>Weekly</option>
                </select>
              </div>
              ${recurrenceFieldHtml}
            </div>
            ${weeklyDaysHtml}
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
              <div style="display:flex;align-items:center;gap:8px;">
                <input class="input num" name="timezone" value="${escHtml(draft.timezone || DEFAULT_TZ)}" title="IANA Timezone" style="padding:3px 6px;font-size:10px;width:120px;" />
                <label style="display:inline-flex;align-items:center;gap:4px;font-size:10.5px;cursor:pointer;">
                  <input type="checkbox" name="enabled" ${draft.enabled ? 'checked' : ''} />
                  <span>Enable immediately</span>
                </label>
              </div>
              <div style="display:flex;gap:5px;">
                <button type="button" class="btn sm" data-p4-write-sched-cancel>Cancel</button>
                <button type="submit" class="btn sm ok" ${st.busyAction ? 'disabled' : ''}>Save Write Schedule</button>
              </div>
            </div>
          `}
      </form>`
    : '';

  const rows = items.length
    ? items.map((s) => `
        <tr>
          <td>
            <strong>${escHtml(s.name)}</strong>
            <div class="num" style="font-size:9.5px;color:var(--text-muted);">
              ${escHtml(s.tagName)} = <strong style="color:var(--flow-cyan);">${escHtml(formatLiveVal(s.writeValue))}</strong>
              · ${escHtml(s.deviceName || s.deviceId || '—')}
              <span class="chip ${deviceStateChipClass(s.deviceState)}" style="height:15px;font-size:8.5px;padding:0 4px;">${escHtml(s.deviceState || '—')}</span>
            </div>
            <div class="num" style="font-size:9.2px;color:var(--text-muted);">
              Live: ${escHtml(formatLiveVal(s.tagValue))}
              <span class="chip ${qualityChipClass(s.tagQuality)}" style="height:15px;font-size:8.5px;padding:0 4px;">${escHtml(s.tagQuality || '—')}</span>
            </div>
          </td>
          <td class="num" style="font-size:9.8px;">
            <div>
              <span class="chip ${s.enabled ? 'ok' : 'warn'}" style="height:16px;font-size:9px;padding:0 4px;">${s.enabled ? 'ENABLED' : 'PAUSED'}</span>
              <span style="margin-left:3px;">${escHtml(s.recurrenceSummary || s.recurrenceType || '—')}</span>
            </div>
            <div style="color:var(--text-muted);margin-top:2px;">Next: ${escHtml(formatDateTime(s.nextRunMs))} · Last: ${escHtml(formatDateTime(s.lastRunMs))}</div>
          </td>
          <td style="white-space:nowrap;">
            <button type="button" class="btn sm ${s.enabled ? 'warn' : 'ok'}" data-p4-wsched-toggle="${escHtml(s.id)}" ${roAttr}>${s.enabled ? 'Pause' : 'Enable'}</button>
            <button type="button" class="btn sm primary" data-p4-wsched-run="${escHtml(s.id)}" ${roAttr}>Run Now</button>
            <button type="button" class="btn sm crit" data-p4-wsched-del="${escHtml(s.id)}" ${roAttr}>Delete</button>
          </td>
        </tr>`).join('')
    : `<tr><td colspan="3" class="p4-live-empty">${st.loading ? 'Loading device write schedules…' : 'No real device write schedules configured.'}</td></tr>`;

  return `
    <div class="p4-live-toolbar" style="justify-content:space-between;">
      <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
        <span class="chip num">Total ${Number(summary.totalSchedules ?? items.length)}</span>
        <span class="chip ok num">Enabled ${Number(summary.enabledSchedules ?? 0)}</span>
        <span class="chip cyan num">Writable Tags ${writableTags.length}</span>
      </div>
      <button type="button" class="btn sm primary" data-p4-write-sched-toggle ${roAttr}>${st.showWriteSchedForm ? '✕ Close Form' : '+ New Write Schedule'}</button>
    </div>
    ${st.errors.writeSchedules ? `<div class="p4-live-err" style="margin:6px;">${escHtml(st.errors.writeSchedules)}</div>` : ''}
    ${formHtml}
    <div class="table-wrap" style="max-height:330px;overflow-y:auto;">
      <table class="data-table compact">
        <thead>
          <tr>
            <th>Schedule &amp; Target Tag</th>
            <th>Recurrence &amp; Timing</th>
            <th>Action</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
}

function renderSchedulerReportTab(st) {
  const stats = st.schedulerRuns.stats || {};
  const pg = st.schedulerRuns.pagination || { page: 1, total: 0, totalPages: 1 };
  const items = st.schedulerRuns.items || [];

  const rows = items.length
    ? items.map((r) => `
        <tr>
          <td class="num" style="white-space:nowrap;">${escHtml(formatDateTime(r.executedAtMs))}</td>
          <td><strong>${escHtml(r.scheduleName || '—')}</strong></td>
          <td class="num">
            ${escHtml(r.tagName || '—')}
            <div style="font-size:9.2px;color:var(--text-muted);">${escHtml(r.deviceName || '—')}</div>
          </td>
          <td class="num" style="white-space:nowrap;">${escHtml(r.writeValueText ?? '—')}</td>
          <td><span class="chip ${runStatusChipClass(r.status)}">${escHtml(String(r.status || '—').toUpperCase())}</span></td>
          <td style="font-size:10px;color:var(--text-secondary);">${escHtml(r.detail || '—')}</td>
        </tr>`).join('')
    : `<tr><td colspan="6" class="p4-live-empty">${st.loading ? 'Loading scheduler execution report…' : 'No scheduler executions recorded yet.'}</td></tr>`;

  return `
    <div class="p4-live-toolbar" style="justify-content:space-between;">
      <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
        <span class="chip num">Total ${Number(stats.total ?? pg.total ?? 0)}</span>
        <span class="chip ok num">Success ${Number(stats.successCount ?? 0)}</span>
        <span class="chip ${Number(stats.failedCount || 0) > 0 ? 'crit' : ''} num">Failed ${Number(stats.failedCount ?? 0)}</span>
      </div>
      <div style="display:flex;gap:5px;flex-wrap:wrap;">
        <button type="button" class="btn sm" data-p4-sruns-export="csv">⬇ CSV</button>
        <button type="button" class="btn sm ok" data-p4-sruns-export="html">⬇ Print HTML</button>
      </div>
    </div>
    ${st.errors.schedulerRuns ? `<div class="p4-live-err" style="margin:6px;">${escHtml(st.errors.schedulerRuns)}</div>` : ''}
    <div class="table-wrap" style="max-height:290px;overflow-y:auto;">
      <table class="data-table compact">
        <thead>
          <tr>
            <th>Executed</th>
            <th>Schedule</th>
            <th>Tag &amp; Device</th>
            <th>Write Val</th>
            <th>Status</th>
            <th>Detail</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    <div class="p4-live-pager">
      <span class="num">Page ${pg.page} / ${pg.totalPages} · ${pg.total} runs</span>
      <div style="display:flex;gap:4px;">
        <button type="button" class="btn sm" data-p4-sruns-page="${pg.page - 1}" ${pg.page <= 1 ? 'disabled' : ''}>◀ Prev</button>
        <button type="button" class="btn sm" data-p4-sruns-page="${pg.page + 1}" ${pg.page >= pg.totalPages ? 'disabled' : ''}>Next ▶</button>
      </div>
    </div>`;
}

function renderRightPanel(st) {
  let bodyHtml = '';
  if (st.rightTab === 'report-schedules') {
    bodyHtml = renderReportSchedulesTab(st);
  } else if (st.rightTab === 'write-scheduler') {
    bodyHtml = renderWriteSchedulerTab(st);
  } else {
    bodyHtml = renderSchedulerReportTab(st);
  }

  return `
    <div class="panel">
      <div class="panel-head">
        <span class="pane-title">Scheduler &amp; Execution Report</span>
        <div class="seg-group" role="tablist" aria-label="Scheduler Tabs">
          <button type="button" class="seg-btn ${st.rightTab === 'report-schedules' ? 'active' : ''}" data-p4-right-tab="report-schedules">Report Schedules</button>
          <button type="button" class="seg-btn ${st.rightTab === 'write-scheduler' ? 'active' : ''}" data-p4-right-tab="write-scheduler">Device Write Scheduler</button>
          <button type="button" class="seg-btn ${st.rightTab === 'scheduler-report' ? 'active' : ''}" data-p4-right-tab="scheduler-report">Scheduler Report</button>
        </div>
      </div>
      ${bodyHtml}
    </div>`;
}

function renderEventLogPanel(st) {
  const roAttr = st.isViewer ? 'disabled title="Viewer Role — Read Only"' : '';
  const totalSummary = Number(st.eventSummary?.total ?? st.eventLog.total ?? 0);
  const items = st.eventLog.items || [];

  const rows = items.length
    ? items.map((ev) => `
        <tr>
          <td class="num" style="white-space:nowrap;">${escHtml(ev.tsMs ? formatDateTime(ev.tsMs) : formatCreatedAt(ev.timestamp))}</td>
          <td><span class="chip ${categoryChipClass(ev.category)}">${escHtml(ev.category || '—')}</span></td>
          <td><span class="chip ${severityChipClass(ev.severity)}">${escHtml(String(ev.severity || 'info').toUpperCase())}</span></td>
          <td class="num" style="white-space:nowrap;"><strong>${escHtml(ev.action || '—')}</strong></td>
          <td class="num">${escHtml(ev.target || '—')}</td>
          <td>${escHtml(ev.actor || '—')}</td>
          <td style="font-size:10.5px;color:var(--text-secondary);">${escHtml(ev.detail || '—')}</td>
        </tr>`).join('')
    : `<tr><td colspan="7" class="p4-live-empty">${st.loading ? 'Loading immutable event log…' : 'No event log entries match the current filters.'}</td></tr>`;

  return `
    <div class="panel">
      <div class="panel-head">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <span class="pane-title">Immutable Event Log &amp; Event Report</span>
          <span class="chip cyan num">${totalSummary.toLocaleString()} events</span>
        </div>
        <div style="display:flex;gap:5px;flex-wrap:wrap;">
          <button type="button" class="btn sm" data-p4-ev-export="csv">⬇ Event Report CSV</button>
          <button type="button" class="btn sm ok" data-p4-ev-export="html">⬇ Print Event Report (PDF/HTML)</button>
          <button type="button" class="btn sm" data-p4-ev-export="json">⬇ JSON</button>
        </div>
      </div>

      <div class="p4-live-toolbar" style="justify-content:space-between;">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <select class="tb-select" data-p4-ev-cat aria-label="Filter Event Category" style="height:25px;font-size:10.5px;">
            ${EVENT_CATEGORIES.map((c) => `<option value="${escHtml(c)}" ${st.eventFilter.category === c ? 'selected' : ''}>Category: ${escHtml(c)}</option>`).join('')}
          </select>
          <select class="tb-select" data-p4-ev-sev aria-label="Filter Event Severity" style="height:25px;font-size:10.5px;">
            ${EVENT_SEVERITIES.map((s) => `<option value="${escHtml(s)}" ${st.eventFilter.severity === s ? 'selected' : ''}>Severity: ${escHtml(s.toUpperCase())}</option>`).join('')}
          </select>
          <input class="input" data-p4-ev-search value="${escHtml(st.eventFilter.q)}" placeholder="Search action, target, actor, detail…" style="height:25px;padding:2px 7px;font-size:10.5px;min-width:190px;" />
        </div>

        <form data-p4-shift-note-form style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;flex:1;justify-content:flex-end;min-width:260px;">
          <input class="input" data-p4-shift-note-input value="${escHtml(st.shiftNoteDraft)}" placeholder="Operator shift note / handover remark…" ${roAttr} style="height:25px;padding:2px 7px;font-size:10.5px;min-width:210px;flex:1;max-width:360px;" />
          <button type="submit" class="btn sm primary" ${roAttr || (st.busyAction === 'shift-note' ? 'disabled' : '')}>Record Shift Note</button>
        </form>
      </div>

      ${st.errors.eventLog ? `<div class="p4-live-err" style="margin:6px;">${escHtml(st.errors.eventLog)}</div>` : ''}

      <div class="table-wrap" style="max-height:340px;overflow-y:auto;">
        <table class="data-table compact">
          <thead>
            <tr>
              <th>Time</th>
              <th>Category</th>
              <th>Severity</th>
              <th>Action</th>
              <th>Target</th>
              <th>Actor</th>
              <th>Detail</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>

      <div class="p4-live-pager">
        <span class="num">Page ${st.eventLog.page} / ${st.eventLog.totalPages} · ${st.eventLog.total} matching events</span>
        <div style="display:flex;gap:4px;">
          <button type="button" class="btn sm" data-p4-ev-page="${st.eventLog.page - 1}" ${st.eventLog.page <= 1 ? 'disabled' : ''}>◀ Prev</button>
          <button type="button" class="btn sm" data-p4-ev-page="${st.eventLog.page + 1}" ${st.eventLog.page >= st.eventLog.totalPages ? 'disabled' : ''}>Next ▶</button>
        </div>
      </div>
    </div>`;
}

function render(session) {
  if (session.disposed || !session.pane) return;
  const st = session.state;

  // Preserve focus/caret for search or shift note input across re-renders
  const activeEl = session.pane.ownerDocument?.activeElement;
  const refocusAttr = activeEl?.hasAttribute('data-p4-ev-search')
    ? 'data-p4-ev-search'
    : (activeEl?.hasAttribute('data-p4-shift-note-input') ? 'data-p4-shift-note-input' : '');
  const selStart = typeof activeEl?.selectionStart === 'number' ? activeEl.selectionStart : null;
  const selEnd = typeof activeEl?.selectionEnd === 'number' ? activeEl.selectionEnd : null;

  if (!st.projectId) {
    session.pane.innerHTML = `
      ${renderBanner(st)}
      <div class="panel">
        <div class="panel-head">
          <span class="pane-title">Live Project Reports, Scheduler &amp; Event Log</span>
          <span class="chip warn">NO PROJECT SELECTED</span>
        </div>
        <div class="panel-body">
          <div class="p4-live-empty">
            Select a live SCADA project from the project selector above to inspect real SQLite operational reports, schedules, device write executions, and the immutable event logbook.
          </div>
        </div>
      </div>`;
    bindEvents(session);
    return;
  }

  const noticeHtml = st.notice
    ? `<div class="${st.notice.type === 'err' ? 'p4-live-err' : 'p4-live-ok'}" style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
        <span>${escHtml(st.notice.text)}</span>
        <button type="button" class="btn sm" data-p4-dismiss-notice>✕</button>
      </div>`
    : '';

  const ovFrom = st.overview?.fromMs ?? st.rangeFrom;
  const ovTo = st.overview?.toMs ?? st.rangeTo;

  session.pane.innerHTML = `
    ${renderBanner(st)}

    <div class="view-header">
      <div>
        <div class="view-title">
          <span>Live Project Reports, Scheduler &amp; Event Log · ${escHtml(st.projectName || st.projectId)}</span>
          <span class="chip ok">SQLite Live Data</span>
          <span class="chip cyan">XLSX · PDF · CSV · JSON</span>
        </div>
        <div class="view-sub num">
          Project: ${escHtml(st.projectId)} · Window: ${escHtml(formatDateTime(ovFrom))} → ${escHtml(formatDateTime(ovTo))} (${escHtml(st.tz)})
        </div>
      </div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
        <button type="button" class="btn sm primary" data-p4-rep-dl="xlsx">⬇ XLSX (OpenXML)</button>
        <button type="button" class="btn sm ok" data-p4-rep-dl="html">⬇ Bangla PDF (Print)</button>
        <button type="button" class="btn sm" data-p4-rep-dl="csv">⬇ Export CSV</button>
        <button type="button" class="btn sm" data-p4-rep-dl="json">⬇ Export JSON</button>
      </div>
    </div>

    ${noticeHtml}

    <div class="grid-2">
      ${renderLeftPanel(st)}
      ${renderRightPanel(st)}
    </div>

    ${renderEventLogPanel(st)}
  `;

  bindEvents(session);

  if (refocusAttr) {
    const el = session.pane.querySelector(`[${refocusAttr}]`);
    if (el) {
      el.focus();
      if (selStart !== null && selEnd !== null && typeof el.setSelectionRange === 'function') {
        try { el.setSelectionRange(selStart, selEnd); } catch { /* ignore */ }
      }
    }
  }
}

// ==================== EVENT BINDINGS ====================

function bindEvents(session) {
  const root = session.pane;
  const st = session.state;

  // Project selector in divider banner
  bindProjectSelector(root, st.projects, (proj) => {
    if (typeof session.ctx?.selectLiveProject === 'function') {
      session.ctx.selectLiveProject(proj);
      return;
    }
    st.projectId = proj?.id || '';
    st.projectName = proj?.name || proj?.id || '';
    st.reportRuns.page = 1;
    st.schedulerRuns.pagination.page = 1;
    st.eventLog.page = 1;
    st.notice = null;
    void loadAllData(session);
  });

  // Range preset & refresh
  root.querySelector('[data-p4-rep-range]')?.addEventListener('change', (e) => {
    st.rangeId = String(e.target.value || '24h');
    void loadAllData(session);
  });

  root.querySelector('[data-p4-rep-refresh]')?.addEventListener('click', () => {
    void loadAllData(session);
  });

  root.querySelector('[data-p4-dismiss-notice]')?.addEventListener('click', () => {
    st.notice = null;
    render(session);
  });

  // Top export buttons -> direct /api/modules/reports/download
  root.querySelectorAll('[data-p4-rep-dl]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const fmt = String(btn.getAttribute('data-p4-rep-dl') || 'xlsx');
      const { from, to } = getRangeBounds(st.rangeId);
      const url = buildReportDownloadUrl({
        projectId: st.projectId,
        format: fmt,
        from,
        to,
        tz: st.tz,
        title: `${st.projectName || st.projectId} Operational Report (${st.rangeId})`,
        actor: st.actor,
      });
      triggerUrlDownload(url);
      setNotice(session, 'ok', `Triggered live ${fmt.toUpperCase()} report download (${st.rangeId}). Refreshing export receipts…`);
      scheduleTimer(session, () => {
        void reloadReportRuns(session, 1);
        void reloadEventLog(session, 1);
      }, 900);
    });
  });

  // Left panel sub-tabs
  root.querySelectorAll('[data-p4-left-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      st.leftTab = String(btn.getAttribute('data-p4-left-tab') || 'metrics');
      render(session);
    });
  });

  // Report runs pager
  root.querySelectorAll('[data-p4-runs-page]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = Math.max(1, Number(btn.getAttribute('data-p4-runs-page') || 1));
      void reloadReportRuns(session, target);
    });
  });

  // Right panel sub-tabs
  root.querySelectorAll('[data-p4-right-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      st.rightTab = String(btn.getAttribute('data-p4-right-tab') || 'report-schedules');
      render(session);
    });
  });

  // ---- Report Schedules handlers ----
  root.querySelector('[data-p4-rep-sched-toggle]')?.addEventListener('click', () => {
    if (st.isViewer) return;
    st.showRepSchedForm = !st.showRepSchedForm;
    render(session);
  });

  root.querySelector('[data-p4-rep-sched-cancel]')?.addEventListener('click', () => {
    st.showRepSchedForm = false;
    render(session);
  });

  const repForm = root.querySelector('[data-p4-rep-sched-form]');
  if (repForm) {
    repForm.addEventListener('input', () => {
      st.repSchedDraft = {
        name: repForm.elements.name?.value || '',
        cadence: repForm.elements.cadence?.value || 'daily',
        format: repForm.elements.format?.value || 'xlsx',
        timezone: repForm.elements.timezone?.value || DEFAULT_TZ,
        enabled: Boolean(repForm.elements.enabled?.checked),
      };
    });

    repForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (st.isViewer) return;
      const name = String(repForm.elements.name?.value || '').trim();
      if (!name) {
        setNotice(session, 'err', 'Report schedule name is required.');
        return;
      }
      const payload = {
        projectId: st.projectId,
        name,
        cadence: String(repForm.elements.cadence?.value || 'daily'),
        format: String(repForm.elements.format?.value || 'xlsx'),
        timezone: String(repForm.elements.timezone?.value || DEFAULT_TZ).trim() || DEFAULT_TZ,
        enabled: Boolean(repForm.elements.enabled?.checked),
        actor: st.actor,
      };
      st.busyAction = 'save-rep-sched';
      const ctrl = trackController(session);
      try {
        await saveReportSchedule(payload, { signal: ctrl.signal });
        if (session.disposed) return;
        st.showRepSchedForm = false;
        st.repSchedDraft = { name: '', cadence: 'daily', format: 'xlsx', timezone: DEFAULT_TZ, enabled: true };
        setNotice(session, 'ok', `Saved report schedule "${name}".`);
        await reloadReportSchedules(session);
        void reloadEventLog(session, 1);
      } catch (err) {
        if (!isAbortError(err) && !session.disposed) {
          setNotice(session, 'err', err?.message || 'Failed to save report schedule.');
        }
      } finally {
        releaseController(session, ctrl);
        st.busyAction = '';
        if (!session.disposed) render(session);
      }
    });
  }

  root.querySelectorAll('[data-p4-rep-sched-run]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sid = String(btn.getAttribute('data-p4-rep-sched-run') || '');
      const sched = st.reportSchedules.find((s) => s.id === sid);
      if (!sched) return;
      const { from, to } = getRangeBounds(st.rangeId);
      const url = buildReportDownloadUrl({
        projectId: st.projectId,
        format: sched.format || 'xlsx',
        from,
        to,
        tz: sched.timezone || st.tz,
        title: sched.name || `${st.projectName} Scheduled Report`,
        actor: st.actor,
        scheduleId: sched.id,
      });
      triggerUrlDownload(url);
      setNotice(session, 'ok', `Executed report schedule "${sched.name}" (${String(sched.format || 'xlsx').toUpperCase()}).`);
      scheduleTimer(session, () => {
        void reloadReportSchedules(session);
        void reloadReportRuns(session, 1);
        void reloadEventLog(session, 1);
      }, 900);
    });
  });

  root.querySelectorAll('[data-p4-rep-sched-del]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (st.isViewer) return;
      const sid = String(btn.getAttribute('data-p4-rep-sched-del') || '');
      if (!sid) return;
      const ctrl = trackController(session);
      try {
        await deleteReportSchedule({ projectId: st.projectId, scheduleId: sid, signal: ctrl.signal });
        if (session.disposed) return;
        setNotice(session, 'ok', 'Deleted report schedule.');
        await reloadReportSchedules(session);
        void reloadEventLog(session, 1);
      } catch (err) {
        if (!isAbortError(err) && !session.disposed) {
          setNotice(session, 'err', err?.message || 'Failed to delete report schedule.');
        }
      } finally {
        releaseController(session, ctrl);
      }
    });
  });

  // ---- Device Write Scheduler handlers ----
  root.querySelector('[data-p4-write-sched-toggle]')?.addEventListener('click', () => {
    if (st.isViewer) return;
    st.showWriteSchedForm = !st.showWriteSchedForm;
    if (st.showWriteSchedForm && !st.writeSchedDraft.runAtLocal) {
      st.writeSchedDraft.runAtLocal = defaultOnceDateTimeLocal();
    }
    render(session);
  });

  root.querySelector('[data-p4-write-sched-cancel]')?.addEventListener('click', () => {
    st.showWriteSchedForm = false;
    render(session);
  });

  const writeForm = root.querySelector('[data-p4-write-sched-form]');
  if (writeForm) {
    const syncWriteDraftFromDom = () => {
      const checkedDays = [...writeForm.querySelectorAll('input[name="days"]:checked')].map((el) => Number(el.value));
      st.writeSchedDraft = {
        ...st.writeSchedDraft,
        name: writeForm.elements.name?.value ?? st.writeSchedDraft.name,
        tagKey: writeForm.elements.tagKey?.value ?? st.writeSchedDraft.tagKey,
        writeValue: writeForm.elements.writeValue?.value ?? st.writeSchedDraft.writeValue,
        recurrenceType: writeForm.elements.recurrenceType?.value ?? st.writeSchedDraft.recurrenceType,
        timeHhmm: writeForm.elements.timeHhmm?.value ?? st.writeSchedDraft.timeHhmm,
        intervalMinutes: writeForm.elements.intervalMinutes?.value ?? st.writeSchedDraft.intervalMinutes,
        runAtLocal: writeForm.elements.runAtLocal?.value ?? st.writeSchedDraft.runAtLocal,
        timezone: writeForm.elements.timezone?.value ?? st.writeSchedDraft.timezone,
        enabled: writeForm.elements.enabled ? Boolean(writeForm.elements.enabled.checked) : st.writeSchedDraft.enabled,
        days: writeForm.querySelectorAll('input[name="days"]').length ? checkedDays : st.writeSchedDraft.days,
      };
    };

    writeForm.elements.tagKey?.addEventListener('change', () => {
      syncWriteDraftFromDom();
      render(session);
    });

    writeForm.elements.recurrenceType?.addEventListener('change', () => {
      syncWriteDraftFromDom();
      render(session);
    });

    writeForm.addEventListener('input', syncWriteDraftFromDom);

    writeForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (st.isViewer) return;
      syncWriteDraftFromDom();
      const d = st.writeSchedDraft;
      const targetTag = st.writableTags.find((t) => `${t.deviceId || ''}::${t.mappingId || t.tag || ''}` === d.tagKey) || st.writableTags[0];
      if (!targetTag) {
        setNotice(session, 'err', 'Select a writable device tag first.');
        return;
      }

      const payload = {
        projectId: st.projectId,
        name: String(d.name || '').trim(),
        deviceId: targetTag.deviceId,
        mappingId: targetTag.mappingId || targetTag.tag,
        tagName: targetTag.tag,
        writeValue: d.writeValue,
        recurrenceType: d.recurrenceType,
        timezone: String(d.timezone || DEFAULT_TZ).trim() || DEFAULT_TZ,
        enabled: Boolean(d.enabled),
      };

      if (d.recurrenceType === 'daily') {
        payload.timeHhmm = d.timeHhmm || '08:00';
      } else if (d.recurrenceType === 'weekly') {
        payload.timeHhmm = d.timeHhmm || '08:00';
        payload.days = Array.isArray(d.days) && d.days.length ? d.days : [1, 2, 3, 4, 5];
      } else if (d.recurrenceType === 'interval') {
        payload.intervalMinutes = Math.max(1, parseInt(String(d.intervalMinutes || '15'), 10) || 15);
      } else if (d.recurrenceType === 'once') {
        const ms = Date.parse(d.runAtLocal);
        payload.runAtIso = Number.isFinite(ms) ? new Date(ms).toISOString() : '';
      }

      st.busyAction = 'create-write-sched';
      const ctrl = trackController(session);
      try {
        await createWriteSchedule(payload, { signal: ctrl.signal });
        if (session.disposed) return;
        st.showWriteSchedForm = false;
        st.writeSchedDraft = {
          name: '',
          tagKey: d.tagKey,
          writeValue: '',
          recurrenceType: 'daily',
          timeHhmm: '08:00',
          days: [1, 2, 3, 4, 5],
          intervalMinutes: '15',
          runAtLocal: defaultOnceDateTimeLocal(),
          timezone: DEFAULT_TZ,
          enabled: false,
        };
        setNotice(session, 'ok', `Created device write schedule "${payload.name}" → ${targetTag.tag}.`);
        await reloadWriteScheduler(session, 1);
        void reloadEventLog(session, 1);
      } catch (err) {
        if (!isAbortError(err) && !session.disposed) {
          setNotice(session, 'err', err?.message || 'Failed to create device write schedule.');
        }
      } finally {
        releaseController(session, ctrl);
        st.busyAction = '';
        if (!session.disposed) render(session);
      }
    });
  }

  // Enable/Pause device write schedule via PUT
  root.querySelectorAll('[data-p4-wsched-toggle]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (st.isViewer) return;
      const id = String(btn.getAttribute('data-p4-wsched-toggle') || '');
      const item = (st.writeSchedules.items || []).find((x) => x.id === id);
      if (!item) return;
      const nextEnabled = !item.enabled;
      const ctrl = trackController(session);
      try {
        await updateWriteSchedule(id, { projectId: st.projectId, enabled: nextEnabled }, { signal: ctrl.signal });
        if (session.disposed) return;
        setNotice(session, 'ok', `${nextEnabled ? 'Enabled' : 'Paused'} write schedule "${item.name}".`);
        await reloadWriteScheduler(session);
        void reloadEventLog(session, 1);
      } catch (err) {
        if (!isAbortError(err) && !session.disposed) {
          setNotice(session, 'err', err?.message || 'Failed to update write schedule.');
        }
      } finally {
        releaseController(session, ctrl);
      }
    });
  });

  // Run Now device write schedule via POST
  root.querySelectorAll('[data-p4-wsched-run]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (st.isViewer) return;
      const id = String(btn.getAttribute('data-p4-wsched-run') || '');
      const item = (st.writeSchedules.items || []).find((x) => x.id === id);
      if (!id) return;
      const ctrl = trackController(session);
      try {
        const res = await runWriteScheduleNow({ projectId: st.projectId, id, signal: ctrl.signal });
        if (session.disposed) return;
        const runStatus = res?.run?.status || res?.status || 'executed';
        setNotice(session, 'ok', `Ran write schedule "${item?.name || id}" (${runStatus}).`);
        await reloadWriteScheduler(session, 1);
        void reloadEventLog(session, 1);
      } catch (err) {
        if (!isAbortError(err) && !session.disposed) {
          setNotice(session, 'err', err?.message || 'Failed to execute write schedule.');
        }
      } finally {
        releaseController(session, ctrl);
      }
    });
  });

  // Delete device write schedule via DELETE
  root.querySelectorAll('[data-p4-wsched-del]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (st.isViewer) return;
      const id = String(btn.getAttribute('data-p4-wsched-del') || '');
      const item = (st.writeSchedules.items || []).find((x) => x.id === id);
      if (!id) return;
      const ctrl = trackController(session);
      try {
        await deleteWriteSchedule({ projectId: st.projectId, id, signal: ctrl.signal });
        if (session.disposed) return;
        setNotice(session, 'ok', `Deleted write schedule "${item?.name || id}".`);
        await reloadWriteScheduler(session);
        void reloadEventLog(session, 1);
      } catch (err) {
        if (!isAbortError(err) && !session.disposed) {
          setNotice(session, 'err', err?.message || 'Failed to delete write schedule.');
        }
      } finally {
        releaseController(session, ctrl);
      }
    });
  });

  // Scheduler Report exports & pager
  root.querySelectorAll('[data-p4-sruns-export]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const fmt = String(btn.getAttribute('data-p4-sruns-export') || 'csv');
      const url = buildSchedulerRunsExportUrl({ projectId: st.projectId, format: fmt });
      triggerUrlDownload(url);
    });
  });

  root.querySelectorAll('[data-p4-sruns-page]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const page = Math.max(1, Number(btn.getAttribute('data-p4-sruns-page') || 1));
      void reloadWriteScheduler(session, page);
    });
  });

  // ---- Event Log handlers ----
  root.querySelectorAll('[data-p4-ev-export]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const fmt = String(btn.getAttribute('data-p4-ev-export') || 'csv');
      const url = buildEventLogExportUrl({
        projectId: st.projectId,
        format: fmt,
        category: st.eventFilter.category,
        severity: st.eventFilter.severity,
        q: st.eventFilter.q,
        tz: st.tz,
      });
      triggerUrlDownload(url);
    });
  });

  root.querySelector('[data-p4-ev-cat]')?.addEventListener('change', (e) => {
    st.eventFilter.category = String(e.target.value || 'ALL');
    void reloadEventLog(session, 1);
  });

  root.querySelector('[data-p4-ev-sev]')?.addEventListener('change', (e) => {
    st.eventFilter.severity = String(e.target.value || 'all');
    void reloadEventLog(session, 1);
  });

  root.querySelector('[data-p4-ev-search]')?.addEventListener('input', (e) => {
    st.eventFilter.q = String(e.target.value || '');
    if (session._searchTimer) {
      clearTimeout(session._searchTimer);
      session.timers.delete(session._searchTimer);
    }
    session._searchTimer = scheduleTimer(session, () => {
      session._searchTimer = null;
      void reloadEventLog(session, 1);
    }, 300);
  });

  root.querySelectorAll('[data-p4-ev-page]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const page = Math.max(1, Number(btn.getAttribute('data-p4-ev-page') || 1));
      void reloadEventLog(session, page);
    });
  });

  const shiftInput = root.querySelector('[data-p4-shift-note-input]');
  shiftInput?.addEventListener('input', (e) => {
    st.shiftNoteDraft = String(e.target.value || '');
  });

  root.querySelector('[data-p4-shift-note-form]')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (st.isViewer) return;
    const detail = String(st.shiftNoteDraft || '').trim();
    if (!detail) {
      setNotice(session, 'err', 'Enter a shift note before recording.');
      return;
    }
    st.busyAction = 'shift-note';
    const ctrl = trackController(session);
    try {
      await createShiftNoteEvent({
        projectId: st.projectId,
        target: st.projectName || st.projectId,
        actor: st.actor,
        detail,
        severity: 'info',
        signal: ctrl.signal,
      });
      if (session.disposed) return;
      st.shiftNoteDraft = '';
      setNotice(session, 'ok', 'Recorded operator shift note to immutable event log.');
      await reloadEventLog(session, 1);
    } catch (err) {
      if (!isAbortError(err) && !session.disposed) {
        setNotice(session, 'err', err?.message || 'Failed to record operator shift note.');
      }
    } finally {
      releaseController(session, ctrl);
      st.busyAction = '';
      if (!session.disposed) render(session);
    }
  });
}

// ==================== MODULE LIFECYCLE EXPORTS ====================

export function unmountModule(pane) {
  if (!pane) return;
  const session = paneSessions.get(pane);
  if (session) {
    clearSessionResources(session);
    paneSessions.delete(pane);
  }
}

export async function renderModule(pane, ctx = {}) {
  if (!pane) return;
  unmountModule(pane);
  ensureP4LiveShellStyles(pane.ownerDocument || document);

  const session = createSession(pane, ctx);
  paneSessions.set(pane, session);

  render(session);
  if (session.state.projectId) {
    await loadAllData(session);
  }
}
