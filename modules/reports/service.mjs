// Application service layer for MERGE AI SCADA Reports module.
// Strictly uses own domain.mjs, repository.mjs, http.mjs and core runtime contracts.
// ZERO cross-module JS imports. ZERO dummy/hardcoded devices or values.

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_TIMEZONE,
  buildReportCsv,
  buildReportHtml,
  buildReportXlsx,
  normalizeReportFormat,
  normalizeReportRange,
  normalizeScheduleInput,
  normalizeTagFilter,
  normalizeTimezone,
  sanitizeFilenameSegment,
  summarizeAlarms,
  summarizeTagMetrics,
} from './domain.mjs';
import { createReportsRepository } from './repository.mjs';
import { createReportsHttpHandler } from './http.mjs';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const MANIFEST = JSON.parse(readFileSync(path.join(MODULE_DIR, 'manifest.json'), 'utf8'));

function formatDeviceEndpoint(dev) {
  if (!dev || typeof dev !== 'object') return '';
  if (dev.serialPath) return String(dev.serialPath);
  if (dev.host) return dev.port ? `${dev.host}:${dev.port}` : String(dev.host);
  return '';
}

/**
 * Create the Reports feature module instance.
 *
 * @param {{
 *   runtimeDb: any,
 *   tagBus: any,
 *   featureProjectStore?: any,
 *   entitlements?: any,
 *   getProjectComm?: ((projectId: string) => any) | null,
 *   getProjectMeta?: ((projectId: string) => any) | null,
 *   mode?: string,
 *   runtimeProjectId?: string | null,
 * }} deps
 */
export function createModule({
  runtimeDb,
  tagBus,
  featureProjectStore = null,
  entitlements = null,
  getProjectComm = null,
  getProjectMeta = null,
  mode = 'builder',
  runtimeProjectId = null,
} = {}) {
  const repo = createReportsRepository({ runtimeDb });

  function filterAllowedTag(projectId, tagName) {
    if (!entitlements || typeof entitlements.isTagEnabled !== 'function') return true;
    return entitlements.isTagEnabled(projectId, 'reports', tagName);
  }

  async function resolveProjectName(projectId) {
    if (typeof getProjectMeta === 'function') {
      try {
        const meta = await getProjectMeta(projectId);
        if (meta && typeof meta === 'object') {
          const name = meta.name || meta.title || meta.projectName;
          if (typeof name === 'string' && name.trim()) return name.trim();
        }
      } catch {
        // Fallback cleanly to projectId.
      }
    }
    return String(projectId);
  }

  function resolveProjectSnapshot(projectId) {
    const snap = tagBus?.getLiveSnapshot?.(projectId) || { devices: [], tags: [] };
    const devices = Array.isArray(snap.devices)
      ? snap.devices.map((d) => ({
          id: d.id,
          name: d.name || d.id,
          protocol: d.protocol || '',
          endpoint: formatDeviceEndpoint(d),
          state: d.state || 'disconnected',
          error: d.error || '',
          lastUpdatedMs: d.lastUpdatedMs ?? null,
        }))
      : [];

    // Merge live snapshot tags + registered SQLite tags so all exact project tags are represented
    const tagMap = new Map();
    if (Array.isArray(snap.tags)) {
      for (const t of snap.tags) {
        if (!t || !t.tag) continue;
        tagMap.set(t.tag, {
          tag: t.tag,
          deviceId: t.deviceId || '',
          deviceName: t.deviceName || t.deviceId || '',
          protocol: t.protocol || '',
          unit: t.unit || '',
          dataType: t.dataType || '',
          quality: t.quality || 'DISCONNECTED',
          value: t.value !== undefined ? t.value : null,
        });
      }
    }

    try {
      const regTags = runtimeDb.listRegisteredTags?.(projectId) || [];
      for (const rt of regTags) {
        if (!rt || !rt.tagName || tagMap.has(rt.tagName)) continue;
        tagMap.set(rt.tagName, {
          tag: rt.tagName,
          deviceId: rt.deviceId || '',
          deviceName: rt.deviceName || rt.deviceId || '',
          protocol: rt.protocol || '',
          unit: rt.unit || '',
          dataType: rt.dataType || '',
          quality: 'DISCONNECTED',
          value: null,
        });
      }
    } catch {
      // Ignore if registry query fails.
    }

    return {
      devices,
      tags: [...tagMap.values()].sort((a, b) => a.tag.localeCompare(b.tag)),
    };
  }

  function resolveDefaultTimezone(projectId, requestedTz) {
    if (requestedTz && String(requestedTz).trim()) {
      return normalizeTimezone(requestedTz);
    }
    try {
      const cfg = featureProjectStore?.getProjectFeatureConfig?.(projectId);
      const configuredTz = cfg?.config?.reports?.timezone;
      if (configuredTz && configuredTz !== 'UTC') {
        return normalizeTimezone(configuredTz);
      }
    } catch {
      // Use module default timezone.
    }
    return DEFAULT_TIMEZONE;
  }

  async function buildReportModel({
    projectId,
    title = '',
    fromMs,
    toMs,
    timezone,
    tags = [],
  }) {
    const pid = String(projectId || '').trim();
    if (!pid) {
      throw Object.assign(new Error('projectId is required.'), { status: 400 });
    }

    const range = normalizeReportRange({ fromMs, toMs });
    const tz = resolveDefaultTimezone(pid, timezone);
    const requestedTagFilter = normalizeTagFilter(tags);
    const hadExplicitTagFilter = requestedTagFilter.length > 0;
    const tagFilter = requestedTagFilter.filter((tagName) => filterAllowedTag(pid, tagName));
    const excludedAllRequestedTags = hadExplicitTagFilter && tagFilter.length === 0;

    const projectName = await resolveProjectName(pid);
    const rawSnapshot = resolveProjectSnapshot(pid);
    const devices = rawSnapshot.devices;
    const projectTags = rawSnapshot.tags.filter((t) => t && t.tag && filterAllowedTag(pid, t.tag));

    const histResult = excludedAllRequestedTags
      ? { available: repo.tableExists('ngx_mod_historian_samples'), samples: [] }
      : repo.queryHistorianSamples({
          projectId: pid,
          fromMs: range.fromMs,
          toMs: range.toMs,
          tags: tagFilter,
        });
    const alarmResult = excludedAllRequestedTags
      ? { available: repo.tableExists('ngx_mod_alarm_events'), events: [] }
      : repo.queryAlarmEvents({
          projectId: pid,
          fromMs: range.fromMs,
          toMs: range.toMs,
          tags: tagFilter,
        });

    const allowedSamples = histResult.samples.filter((s) => s && s.tag && filterAllowedTag(pid, s.tag));
    const allowedAlarmEvents = alarmResult.events.filter((ev) => {
      if (!ev) return false;
      if (!ev.tag) return !entitlements?.hasEntitlements?.(pid);
      return filterAllowedTag(pid, ev.tag);
    });

    const { tagMetrics, totals } = excludedAllRequestedTags
      ? summarizeTagMetrics([], [], [])
      : summarizeTagMetrics(projectTags, allowedSamples, tagFilter);
    const alarmSummary = summarizeAlarms(allowedAlarmEvents);
    const cleanTitle = typeof title === 'string' && title.trim()
      ? title.trim().slice(0, 140)
      : `${projectName} Operational Report`;

    return {
      projectId: pid,
      projectName,
      title: cleanTitle,
      fromMs: range.fromMs,
      toMs: range.toMs,
      timezone: tz,
      generatedAtMs: Date.now(),
      tagFilter,
      availableTags: projectTags.map((t) => t.tag),
      historianAvailable: histResult.available,
      alarmsAvailable: alarmResult.available,
      devices,
      tagMetrics,
      totals,
      alarmSummary,
      alarmEvents: allowedAlarmEvents,
      samples: allowedSamples,
    };
  }

  async function getOverview({ projectId, fromMs, toMs, timezone, tags = [] }) {
    const model = await buildReportModel({ projectId, fromMs, toMs, timezone, tags });
    return {
      projectId: model.projectId,
      projectName: model.projectName,
      fromMs: model.fromMs,
      toMs: model.toMs,
      timezone: model.timezone,
      generatedAtMs: model.generatedAtMs,
      tagFilter: model.tagFilter,
      availableTags: model.availableTags,
      historianAvailable: model.historianAvailable,
      alarmsAvailable: model.alarmsAvailable,
      devices: model.devices,
      tagMetrics: model.tagMetrics,
      totals: model.totals,
      alarmSummary: model.alarmSummary,
      recentAlarms: model.alarmEvents.slice(0, 25),
      sampleCount: model.samples.length,
    };
  }

  async function generateReport({
    projectId,
    title = '',
    fromMs,
    toMs,
    timezone,
    format = 'xlsx',
    tags = [],
    scheduleId = null,
    actor = 'operator',
  }) {
    const fmt = normalizeReportFormat(format);
    const model = await buildReportModel({ projectId, title, fromMs, toMs, timezone, tags });

    const stamp = new Date(model.generatedAtMs).toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const baseName = `${sanitizeFilenameSegment(model.title)}_${stamp}`;

    let body;
    let contentType;
    let ext;

    if (fmt === 'xlsx') {
      body = buildReportXlsx(model);
      contentType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      ext = 'xlsx';
    } else if (fmt === 'csv') {
      body = buildReportCsv(model);
      contentType = 'text/csv; charset=utf-8';
      ext = 'csv';
    } else if (fmt === 'html') {
      body = buildReportHtml(model);
      contentType = 'text/html; charset=utf-8';
      ext = 'html';
    } else {
      body = JSON.stringify(model, null, 2);
      contentType = 'application/json; charset=utf-8';
      ext = 'json';
    }

    const filename = `${baseName}.${ext}`;
    const createdAt = new Date(model.generatedAtMs).toISOString();
    const rowCount = model.samples.length + model.alarmEvents.length + model.tagMetrics.length;

    const run = repo.recordRun({
      id: `rpt_${randomUUID().slice(0, 12)}`,
      projectId: model.projectId,
      scheduleId: scheduleId || null,
      title: model.title,
      format: fmt,
      fromMs: model.fromMs,
      toMs: model.toMs,
      rowCount,
      summary: {
        filename,
        timezone: model.timezone,
        tagCount: model.totals.totalTags,
        sampleCount: model.totals.totalSamples,
        goodPct: model.totals.overallGoodPct,
        alarmCount: model.alarmSummary.totalEvents,
      },
      createdAt,
    });

    if (scheduleId) {
      try {
        repo.touchScheduleLastRun(model.projectId, scheduleId, createdAt);
      } catch {
        // Ignore if scheduleId no longer exists.
      }
    }

    tagBus?.emitEvent?.(model.projectId, {
      category: 'REPORT',
      severity: 'info',
      action: 'REPORT_GENERATED',
      target: filename,
      actor: String(actor || 'operator'),
      detail: `Generated ${fmt.toUpperCase()} report "${model.title}" (${model.totals.totalSamples} samples, ${model.alarmSummary.totalEvents} alarms)`,
      metadata: {
        runId: run.id,
        format: fmt,
        fromMs: model.fromMs,
        toMs: model.toMs,
        timezone: model.timezone,
        rowCount,
        scheduleId: scheduleId || null,
      },
    });

    return {
      run,
      format: fmt,
      filename,
      contentType,
      body,
    };
  }

  function listSchedules(projectId) {
    const pid = String(projectId || '').trim();
    if (!pid) throw Object.assign(new Error('projectId is required.'), { status: 400 });
    return repo.listSchedules(pid);
  }

  function saveSchedule(raw) {
    const pid = String(raw?.projectId || '').trim();
    if (!pid) throw Object.assign(new Error('projectId is required.'), { status: 400 });
    const clean = normalizeScheduleInput(raw);
    const existing = clean.id ? repo.getSchedule(pid, clean.id) : null;
    const id = existing ? existing.id : (clean.id || `rsch_${randomUUID().slice(0, 10)}`);
    const saved = repo.saveSchedule({
      id,
      projectId: pid,
      name: clean.name,
      cadence: clean.cadence,
      format: clean.format,
      timezone: clean.timezone,
      enabled: clean.enabled,
      lastRunAt: existing?.lastRunAt || null,
      createdAt: existing?.createdAt || new Date().toISOString(),
    });

    tagBus?.emitEvent?.(pid, {
      category: 'REPORT',
      severity: 'info',
      action: existing ? 'REPORT_SCHEDULE_UPDATED' : 'REPORT_SCHEDULE_CREATED',
      target: saved.name,
      actor: String(raw?.actor || 'operator'),
      detail: `${existing ? 'Updated' : 'Created'} ${saved.cadence} ${saved.format.toUpperCase()} report schedule "${saved.name}" (${saved.timezone})`,
      metadata: {
        scheduleId: saved.id,
        cadence: saved.cadence,
        format: saved.format,
        timezone: saved.timezone,
        enabled: saved.enabled,
      },
    });

    return saved;
  }

  function deleteSchedule(projectId, scheduleId) {
    const pid = String(projectId || '').trim();
    if (!pid) throw Object.assign(new Error('projectId is required.'), { status: 400 });
    const existing = repo.getSchedule(pid, scheduleId);
    const deleted = repo.deleteSchedule(pid, scheduleId);
    if (deleted) {
      tagBus?.emitEvent?.(pid, {
        category: 'REPORT',
        severity: 'info',
        action: 'REPORT_SCHEDULE_DELETED',
        target: existing?.name || scheduleId,
        actor: 'operator',
        detail: `Deleted report schedule "${existing?.name || scheduleId}"`,
        metadata: { scheduleId },
      });
    }
    return deleted;
  }

  function listRuns(projectId, pagination) {
    const pid = String(projectId || '').trim();
    if (!pid) throw Object.assign(new Error('projectId is required.'), { status: 400 });
    return repo.listRuns(pid, pagination);
  }

  const serviceApi = {
    getOverview,
    generateReport,
    listSchedules,
    saveSchedule,
    deleteSchedule,
    listRuns,
  };

  const handleHttp = createReportsHttpHandler({
    service: serviceApi,
    runtimeProjectId,
  });

  return {
    id: MANIFEST.id,
    manifest: MANIFEST,
    mode,
    start() {},
    stop() {},
    handleHttp,
    ...serviceApi,
  };
}
