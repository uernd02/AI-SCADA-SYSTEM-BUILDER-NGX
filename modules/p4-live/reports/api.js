// PURE HTTP API Adapter for P4 Live Reports, Scheduler & Event Log module.
// Strictly zero DOM access, zero business logic, zero store imports.

import { apiJson } from '../contracts/hostBridge.js';

function buildQuery(params = {}) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    qs.set(k, String(v));
  }
  const str = qs.toString();
  return str ? `?${str}` : '';
}

// ==================== REPORTS API (/api/modules/reports) ====================

export function fetchReportOverview({ projectId, from, to, tz = 'Asia/Dhaka', signal } = {}) {
  const q = buildQuery({ projectId, from, to, tz });
  return apiJson(`/api/modules/reports/overview${q}`, { signal });
}

export function buildReportDownloadUrl({
  projectId,
  format = 'xlsx',
  from,
  to,
  tz = 'Asia/Dhaka',
  title = '',
  actor = '',
  scheduleId = '',
} = {}) {
  const q = buildQuery({ projectId, format, from, to, tz, title, actor, scheduleId });
  return `/api/modules/reports/download${q}`;
}

export function fetchReportRuns({ projectId, page = 1, limit = 15, signal } = {}) {
  const q = buildQuery({ projectId, page, limit });
  return apiJson(`/api/modules/reports/runs${q}`, { signal });
}

export function fetchReportSchedules({ projectId, signal } = {}) {
  const q = buildQuery({ projectId });
  return apiJson(`/api/modules/reports/schedules${q}`, { signal });
}

export function saveReportSchedule(payload, { signal } = {}) {
  return apiJson('/api/modules/reports/schedules', {
    method: 'POST',
    body: payload,
    signal,
  });
}

export function deleteReportSchedule({ projectId, scheduleId, signal } = {}) {
  const q = buildQuery({ projectId });
  return apiJson(`/api/modules/reports/schedules/${encodeURIComponent(String(scheduleId || ''))}${q}`, {
    method: 'DELETE',
    signal,
  });
}

// ==================== SCHEDULER API (/api/modules/scheduler) ====================

export function fetchWritableTags({ projectId, signal } = {}) {
  const q = buildQuery({ projectId });
  return apiJson(`/api/modules/scheduler/writable-tags${q}`, { signal });
}

export function fetchWriteSchedules({ projectId, signal } = {}) {
  const q = buildQuery({ projectId });
  return apiJson(`/api/modules/scheduler/schedules${q}`, { signal });
}

export function createWriteSchedule(payload, { signal } = {}) {
  return apiJson('/api/modules/scheduler/schedules', {
    method: 'POST',
    body: payload,
    signal,
  });
}

export function updateWriteSchedule(id, payload, { signal } = {}) {
  return apiJson(`/api/modules/scheduler/schedules/${encodeURIComponent(String(id || ''))}`, {
    method: 'PUT',
    body: payload,
    signal,
  });
}

export function deleteWriteSchedule({ projectId, id, signal } = {}) {
  const q = buildQuery({ projectId });
  return apiJson(`/api/modules/scheduler/schedules/${encodeURIComponent(String(id || ''))}${q}`, {
    method: 'DELETE',
    signal,
  });
}

export function runWriteScheduleNow({ projectId, id, signal } = {}) {
  return apiJson(`/api/modules/scheduler/schedules/${encodeURIComponent(String(id || ''))}/run-now`, {
    method: 'POST',
    body: { projectId },
    signal,
  });
}

export function fetchSchedulerRuns({ projectId, page = 1, limit = 15, signal } = {}) {
  const q = buildQuery({ projectId, page, limit });
  return apiJson(`/api/modules/scheduler/runs${q}`, { signal });
}

export function buildSchedulerRunsExportUrl({ projectId, format = 'csv' } = {}) {
  const ext = format === 'html' ? 'html' : 'csv';
  const q = buildQuery({ projectId });
  return `/api/modules/scheduler/runs/export.${ext}${q}`;
}

// ==================== EVENT LOG API (/api/modules/event-log) ====================

export function fetchEventLogSummary({ projectId, signal } = {}) {
  const q = buildQuery({ projectId });
  return apiJson(`/api/modules/event-log/summary${q}`, { signal });
}

export function fetchEventLogEvents({
  projectId,
  category = '',
  severity = '',
  q = '',
  page = 1,
  limit = 25,
  signal,
} = {}) {
  const query = buildQuery({
    projectId,
    category: category && category !== 'ALL' ? category : '',
    severity: severity && severity !== 'all' ? severity : '',
    q: String(q || '').trim(),
    page,
    limit,
  });
  return apiJson(`/api/modules/event-log/events${query}`, { signal });
}

export function createShiftNoteEvent({
  projectId,
  target = '',
  actor = 'operator',
  detail = '',
  severity = 'info',
  signal,
} = {}) {
  return apiJson('/api/modules/event-log/events', {
    method: 'POST',
    body: {
      projectId,
      category: 'SYSTEM',
      severity,
      action: 'OPERATOR_SHIFT_NOTE',
      target,
      actor,
      detail,
    },
    signal,
  });
}

export function buildEventLogExportUrl({
  projectId,
  format = 'csv',
  category = '',
  severity = '',
  q = '',
  tz = 'Asia/Dhaka',
} = {}) {
  const query = buildQuery({
    projectId,
    format,
    category: category && category !== 'ALL' ? category : '',
    severity: severity && severity !== 'all' ? severity : '',
    q: String(q || '').trim(),
    tz,
  });
  return `/api/modules/event-log/export${query}`;
}
