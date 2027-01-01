// Pure HTTP API Adapter Layer for P4 Live ISA-18.2 Alarms module.
// ZERO DOM access, ZERO business logic, ZERO store imports.

import { apiJson } from '../contracts/hostBridge.js';

const BASE = '/api/modules/alarms';

function buildQuery(params = {}) {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    sp.set(k, String(v));
  }
  const qs = sp.toString();
  return qs ? `?${qs}` : '';
}

export async function getAlarmsSummary(projectId, { signal } = {}) {
  const qs = buildQuery({ projectId });
  return apiJson(`${BASE}/summary${qs}`, { method: 'GET', signal });
}

export async function getAlarmTags(projectId, { signal } = {}) {
  const qs = buildQuery({ projectId });
  return apiJson(`${BASE}/tags${qs}`, { method: 'GET', signal });
}

export async function listAlarmEvents(
  projectId,
  { state = 'active', severity = '', q = '', page = 1, limit = 50 } = {},
  { signal } = {}
) {
  const qs = buildQuery({ projectId, state, severity, q, page, limit });
  return apiJson(`${BASE}/events${qs}`, { method: 'GET', signal });
}

export function buildAlarmEventsExportUrl(
  projectId,
  { state = 'history', severity = '', q = '' } = {}
) {
  const qs = buildQuery({ projectId, state, severity, q });
  return `${BASE}/events/export.csv${qs}`;
}

export async function ackAlarmEvent(
  eventId,
  { projectId, comment, actor },
  { signal } = {}
) {
  const id = encodeURIComponent(String(eventId || '').trim());
  return apiJson(`${BASE}/events/${id}/ack`, {
    method: 'POST',
    body: { projectId, comment, actor },
    signal,
  });
}

export async function shelveAlarmEvent(
  eventId,
  { projectId, comment, minutes, actor },
  { signal } = {}
) {
  const id = encodeURIComponent(String(eventId || '').trim());
  return apiJson(`${BASE}/events/${id}/shelve`, {
    method: 'POST',
    body: { projectId, comment, minutes, actor },
    signal,
  });
}

export async function unshelveAlarmEvent(
  eventId,
  { projectId, actor },
  { signal } = {}
) {
  const id = encodeURIComponent(String(eventId || '').trim());
  return apiJson(`${BASE}/events/${id}/unshelve`, {
    method: 'POST',
    body: { projectId, actor },
    signal,
  });
}

export async function listAlarmRules(
  projectId,
  { q = '', severity = '', enabled = '', page = 1, limit = 100 } = {},
  { signal } = {}
) {
  const qs = buildQuery({ projectId, q, severity, enabled, page, limit });
  return apiJson(`${BASE}/rules${qs}`, { method: 'GET', signal });
}

export async function createAlarmRule(
  {
    projectId,
    name,
    tagName,
    deviceId,
    operator,
    threshold,
    severity,
    deadband,
    delaySeconds,
    acknowledgeRequired,
    enabled,
    actor,
  },
  { signal } = {}
) {
  return apiJson(`${BASE}/rules`, {
    method: 'POST',
    body: {
      projectId,
      name,
      tagName,
      deviceId,
      operator,
      threshold,
      severity,
      deadband,
      delaySeconds,
      acknowledgeRequired,
      enabled,
      actor,
    },
    signal,
  });
}

export async function updateAlarmRule(ruleId, { projectId, actor, ...fields }, { signal } = {}) {
  const id = encodeURIComponent(String(ruleId || '').trim());
  return apiJson(`${BASE}/rules/${id}`, {
    method: 'PUT',
    body: { projectId, ...fields, actor },
    signal,
  });
}

export async function deleteAlarmRule(ruleId, { projectId, actor }, { signal } = {}) {
  const id = encodeURIComponent(String(ruleId || '').trim());
  const qs = buildQuery({ projectId, actor });
  return apiJson(`${BASE}/rules/${id}${qs}`, {
    method: 'DELETE',
    signal,
  });
}
