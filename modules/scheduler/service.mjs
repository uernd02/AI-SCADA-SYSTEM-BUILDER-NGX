// Application service for the Scheduler module.
// Strictly uses own domain.mjs, repository.mjs, http.mjs, and injected _core primitives.
// ZERO cross-module imports. ZERO dummy/hardcoded schedules or devices.
// Selecting this feature NEVER auto-creates or auto-enables schedules.

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createHttpError } from '../_core/httpUtils.mjs';
import {
  computeNextRunMs,
  exportRunsToCsv,
  exportRunsToPrintHtml,
  formatRecurrenceSummary,
  isDue,
  isTagWritable,
  validateScheduleInput,
} from './domain.mjs';
import { createSchedulerRepository } from './repository.mjs';
import { createSchedulerHttpHandler } from './http.mjs';

const MANIFEST = Object.freeze(
  JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'))
);

const TICK_INTERVAL_MS = 15_000;

function extractSavedMappings(comm) {
  if (!comm || typeof comm !== 'object') return [];
  const inner = comm.config && typeof comm.config === 'object' ? comm.config : comm;
  return Array.isArray(inner.mappings) ? inner.mappings : [];
}

function formatWriteValueText(val) {
  if (val === null || val === undefined) return '';
  if (typeof val === 'object') return JSON.stringify(val);
  return String(val);
}

/**
 * Create the Scheduler feature module instance.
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
  isLeaderForProject = null,
  isDeviceOwnedForProject = null,
} = {}) {
  const repository = createSchedulerRepository(runtimeDb);

  function isDeviceOwned(projectId, deviceId) {
    if (deviceId && typeof isDeviceOwnedForProject === 'function') {
      return Boolean(isDeviceOwnedForProject(projectId, deviceId));
    }
    if (typeof isLeaderForProject === 'function') {
      return Boolean(isLeaderForProject(projectId));
    }
    return true;
  }

  let timer = null;
  let running = false;
  const inFlightScheduleIds = new Set();

  function resolveProjectId(rawProjectId) {
    const candidate = String(rawProjectId || '').trim();
    if (candidate) return candidate;
    if (runtimeProjectId) return String(runtimeProjectId).trim();
    return '';
  }

  function loadSavedMappingLookup(projectId) {
    const byKey = new Map();
    if (typeof getProjectComm !== 'function') return byKey;
    try {
      const comm = getProjectComm(projectId);
      if (!comm || typeof comm.then === 'function') return byKey;
      const mappings = extractSavedMappings(comm);
      for (let i = 0; i < mappings.length; i++) {
        const m = mappings[i];
        if (!m) continue;
        if (m.id) byKey.set(`id:${m.id}`, m);
        if (m.tag) byKey.set(`tag:${m.tag}`, m);
      }
    } catch {
      // Fall back to live snapshot if comm loader fails.
    }
    return byKey;
  }

  function getSnapshotSafe(projectId) {
    if (!tagBus || typeof tagBus.getLiveSnapshot !== 'function') {
      return { projectId, tsMs: Date.now(), devices: [], tags: [] };
    }
    return tagBus.getLiveSnapshot(projectId);
  }

  function collectWritableTagRecords(projectId) {
    const pid = resolveProjectId(projectId);
    const snapshot = getSnapshotSafe(pid);
    const savedLookup = loadSavedMappingLookup(pid);

    const deviceMap = new Map();
    const devices = Array.isArray(snapshot?.devices) ? snapshot.devices : [];
    for (let i = 0; i < devices.length; i++) {
      const d = devices[i];
      if (d && d.id) deviceMap.set(d.id, d);
    }

    const tags = Array.isArray(snapshot?.tags) ? snapshot.tags : [];
    const writableTags = [];

    for (let i = 0; i < tags.length; i++) {
      const t = tags[i];
      if (!t || !t.tag) continue;
      const saved = savedLookup.get(`id:${t.mappingId}`) || savedLookup.get(`tag:${t.tag}`) || null;
      const merged = saved
        ? {
            ...t,
            enabled: saved.enabled !== false,
            writeMin: t.writeMin !== undefined && t.writeMin !== null ? t.writeMin : saved.writeMin,
            writeMax: t.writeMax !== undefined && t.writeMax !== null ? t.writeMax : saved.writeMax,
          }
        : t;

      if (!isTagWritable(merged)) continue;

      const dev = deviceMap.get(merged.deviceId) || null;

      writableTags.push({
        mappingId: String(merged.mappingId || merged.tag),
        tag: String(merged.tag),
        deviceId: String(merged.deviceId || ''),
        deviceName: String(merged.deviceName || dev?.name || merged.deviceId || ''),
        deviceState: String(dev?.state || 'disconnected'),
        protocol: String(merged.protocol || dev?.protocol || ''),
        addressDisplay: String(merged.addressDisplay || ''),
        dataType: String(merged.dataType || 'number'),
        unit: String(merged.unit || ''),
        access: String(merged.access || 'read-write'),
        writeEnabled: true,
        writeMin: merged.writeMin !== undefined ? merged.writeMin : null,
        writeMax: merged.writeMax !== undefined ? merged.writeMax : null,
        value: merged.value !== undefined ? merged.value : null,
        quality: String(merged.quality || 'DISCONNECTED').toUpperCase(),
        timestampMs: merged.timestampMs ?? null,
      });
    }

    return { pid, snapshot, devices, savedLookup, writableTags };
  }

  /**
   * Return ONLY real entitled writable tags from the project's registered communication mappings.
   *
   * @param {string} projectId
   */
  function assertDeviceFilterAllowed(deviceId, deviceFilter) {
    if (typeof deviceFilter !== 'function') return;
    const cleanDev = String(deviceId || '').trim();
    if (!cleanDev || !deviceFilter(cleanDev)) {
      throw createHttpError(403, `Access denied: device "${cleanDev || 'unknown'}" is not assigned to your account.`, {
        code: 'DEVICE_FORBIDDEN',
      });
    }
  }

  function getWritableTags(projectId, { deviceFilter = null } = {}) {
    const { pid, snapshot, devices, writableTags: allWritable } = collectWritableTagRecords(projectId);
    let writableTags = entitlements && typeof entitlements.isTagEnabled === 'function'
      ? allWritable.filter((m) => entitlements.isTagEnabled(pid, 'scheduler', m.tag))
      : allWritable;
    if (typeof deviceFilter === 'function') {
      writableTags = writableTags.filter((m) => m?.deviceId && deviceFilter(m.deviceId));
    }

    const writableDeviceIds = new Set();
    for (let i = 0; i < writableTags.length; i++) {
      writableDeviceIds.add(writableTags[i].deviceId);
    }

    writableTags.sort((a, b) =>
      a.deviceName.localeCompare(b.deviceName, undefined, { numeric: true, sensitivity: 'base' }) ||
      a.tag.localeCompare(b.tag, undefined, { numeric: true, sensitivity: 'base' })
    );

    const writableDevices = devices
      .filter((d) => d && writableDeviceIds.has(d.id))
      .map((d) => ({
        id: d.id,
        name: d.name || d.id,
        protocol: d.protocol || '',
        state: d.state || 'disconnected',
      }))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));

    return {
      ok: true,
      projectId: pid,
      tsMs: snapshot?.tsMs || Date.now(),
      devices: writableDevices,
      tags: writableTags,
    };
  }

  function findWritableTagMeta(projectId, { mappingId, tagName, deviceId }, { includeUnentitled = false } = {}) {
    const tags = includeUnentitled
      ? collectWritableTagRecords(projectId).writableTags
      : getWritableTags(projectId).tags;
    const mid = String(mappingId || '').trim();
    const tname = String(tagName || '').trim();
    const did = String(deviceId || '').trim();

    if (mid) {
      const exact = tags.find((t) => t.mappingId === mid && (!did || t.deviceId === did));
      if (exact) return exact;
    }
    if (tname) {
      const byTag = tags.find((t) => t.tag === tname && (!did || t.deviceId === did));
      if (byTag) return byTag;
    }
    return null;
  }

  function resolveKnownProjectTagName(projectId, { mappingId, tagName, deviceId }) {
    const pid = resolveProjectId(projectId);
    const snapshot = getSnapshotSafe(pid);
    const savedLookup = loadSavedMappingLookup(pid);
    const mid = String(mappingId || '').trim();
    const tname = String(tagName || '').trim();
    const did = String(deviceId || '').trim();

    if (mid) {
      const savedById = savedLookup.get(`id:${mid}`);
      if (savedById?.tag && (!did || !savedById.deviceId || savedById.deviceId === did)) {
        return String(savedById.tag).trim();
      }
      const snapById = (snapshot?.tags || []).find((t) => t && t.mappingId === mid && (!did || t.deviceId === did));
      if (snapById?.tag) return String(snapById.tag).trim();
    }
    if (tname) {
      const savedByTag = savedLookup.get(`tag:${tname}`);
      if (savedByTag?.tag) return String(savedByTag.tag).trim();
      const snapByTag = (snapshot?.tags || []).find((t) => t && t.tag === tname && (!did || t.deviceId === did));
      if (snapByTag?.tag) return String(snapByTag.tag).trim();
    }
    return '';
  }

  function assertTagEntitledForScheduler(projectId, tagName) {
    if (!entitlements || typeof entitlements.isTagEnabled !== 'function') return;
    const cleanTag = String(tagName || '').trim();
    if (!cleanTag) return;
    if (!entitlements.isTagEnabled(projectId, 'scheduler', cleanTag)) {
      throw createHttpError(403, 'This writable tag is not enabled for Scheduler.', {
        code: 'TAG_NOT_ENTITLED',
      });
    }
  }

  function enrichSchedule(schedule, snapshot) {
    const devices = Array.isArray(snapshot?.devices) ? snapshot.devices : [];
    const tags = Array.isArray(snapshot?.tags) ? snapshot.tags : [];
    const dev = devices.find((d) => d.id === schedule.deviceId) || null;
    const liveTag = tags.find((t) => t.mappingId === schedule.mappingId || t.tag === schedule.tagName) || null;
    const tagEntitled = entitlements && typeof entitlements.isTagEnabled === 'function'
      ? entitlements.isTagEnabled(schedule.projectId, 'scheduler', schedule.tagName)
      : true;

    return {
      ...schedule,
      deviceName: dev?.name || liveTag?.deviceName || schedule.deviceId,
      deviceState: dev?.state || 'disconnected',
      protocol: dev?.protocol || liveTag?.protocol || '',
      tagQuality: liveTag?.quality || 'DISCONNECTED',
      tagValue: liveTag?.value ?? null,
      tagUnit: liveTag?.unit || '',
      tagRegistered: Boolean(liveTag),
      tagEntitled,
      recurrenceSummary: formatRecurrenceSummary(schedule),
    };
  }

  function listSchedules(projectId, { deviceFilter = null } = {}) {
    const pid = resolveProjectId(projectId);
    const snapshot = getSnapshotSafe(pid);
    let schedules = repository.listSchedules(pid).map((s) => enrichSchedule(s, snapshot));
    let runStats;
    if (typeof deviceFilter === 'function') {
      schedules = schedules.filter((s) => s?.deviceId && deviceFilter(s.deviceId));
      const filteredRuns = filterRunsByDevice(pid, repository.listAllRunsForExport({ projectId: pid }), deviceFilter);
      runStats = {
        total: filteredRuns.length,
        successCount: filteredRuns.filter((r) => r.status === 'SUCCESS').length,
        failedCount: filteredRuns.filter((r) => r.status === 'FAILED').length,
      };
    } else {
      runStats = repository.getRunStats(pid);
    }

    return {
      ok: true,
      projectId: pid,
      tsMs: snapshot?.tsMs || Date.now(),
      summary: {
        totalSchedules: schedules.length,
        enabledSchedules: schedules.filter((s) => s.enabled).length,
        disabledSchedules: schedules.filter((s) => !s.enabled).length,
        totalRuns: runStats.total,
        successRuns: runStats.successCount,
        failedRuns: runStats.failedCount,
      },
      items: schedules,
    };
  }

  function createSchedule(payload = {}, { deviceFilter = null, actor = 'engineer' } = {}) {
    const pid = resolveProjectId(payload.projectId);
    if (!pid) {
      throw createHttpError(400, 'projectId is required.');
    }

    const targetLookup = {
      mappingId: payload.mappingId,
      tagName: payload.tagName ?? payload.tag,
      deviceId: payload.deviceId,
    };
    const targetTagMeta = findWritableTagMeta(pid, targetLookup, { includeUnentitled: true });
    const candidateTagName = targetTagMeta?.tag || resolveKnownProjectTagName(pid, targetLookup);
    assertTagEntitledForScheduler(pid, candidateTagName);
    assertDeviceFilterAllowed(targetTagMeta?.deviceId || payload.deviceId, deviceFilter);

    const validation = validateScheduleInput({ ...payload, projectId: pid }, targetTagMeta);
    if (!validation.ok) {
      throw createHttpError(400, validation.errors.join(' '), {
        code: 'INVALID_SCHEDULE',
        errors: validation.errors,
      });
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const norm = validation.normalized;
    assertDeviceFilterAllowed(norm.deviceId, deviceFilter);
    const nextRunMs = norm.enabled ? computeNextRunMs({ ...norm, lastRunMs: null }, nowMs) : null;

    const record = repository.insertSchedule({
      id: randomUUID(),
      ...norm,
      lastRunMs: null,
      nextRunMs,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    if (tagBus && typeof tagBus.emitEvent === 'function') {
      tagBus.emitEvent(pid, {
        category: 'SCHEDULER',
        action: 'SCHEDULE_CREATED',
        actor: String(actor || 'engineer'),
        source: 'scheduler',
        target: record.tagName,
        detail: `Created schedule "${record.name}" -> ${record.tagName} = ${formatWriteValueText(record.writeValue)} (${record.enabled ? 'ENABLED' : 'DISABLED'})`,
        metadata: { scheduleId: record.id, enabled: record.enabled, recurrenceType: record.recurrenceType },
      });
    }

    return enrichSchedule(record, getSnapshotSafe(pid));
  }

  function updateSchedule(id, payload = {}, { deviceFilter = null, actor = 'engineer' } = {}) {
    const sid = String(id || '').trim();
    const pid = resolveProjectId(payload.projectId);
    const existing = repository.getSchedule(sid, pid);
    if (!existing) {
      throw createHttpError(404, `Schedule "${sid}" not found.`);
    }
    assertDeviceFilterAllowed(existing.deviceId, deviceFilter);

    const mergedInput = {
      projectId: existing.projectId,
      name: payload.name !== undefined ? payload.name : existing.name,
      deviceId: payload.deviceId !== undefined ? payload.deviceId : existing.deviceId,
      mappingId: payload.mappingId !== undefined ? payload.mappingId : existing.mappingId,
      tagName: payload.tagName !== undefined ? payload.tagName : existing.tagName,
      writeValue: payload.writeValue !== undefined
        ? payload.writeValue
        : (payload.value !== undefined ? payload.value : existing.writeValue),
      priority: payload.priority !== undefined ? payload.priority : existing.priority,
      recurrenceType: payload.recurrenceType !== undefined ? payload.recurrenceType : existing.recurrenceType,
      timeHhmm: payload.timeHhmm !== undefined ? payload.timeHhmm : existing.timeHhmm,
      days: payload.days !== undefined ? payload.days : existing.days,
      intervalMinutes: payload.intervalMinutes !== undefined ? payload.intervalMinutes : existing.intervalMinutes,
      runAtIso: payload.runAtIso !== undefined ? payload.runAtIso : existing.runAtIso,
      timezone: payload.timezone !== undefined ? payload.timezone : existing.timezone,
      enabled: payload.enabled !== undefined ? payload.enabled === true : existing.enabled,
    };

    const targetLookup = {
      mappingId: mergedInput.mappingId,
      tagName: mergedInput.tagName,
      deviceId: mergedInput.deviceId,
    };
    const targetTagMeta = findWritableTagMeta(existing.projectId, targetLookup, { includeUnentitled: true });
    const candidateTagName =
      targetTagMeta?.tag ||
      resolveKnownProjectTagName(existing.projectId, targetLookup) ||
      String(mergedInput.tagName || existing.tagName || '').trim();
    assertTagEntitledForScheduler(existing.projectId, candidateTagName);
    assertDeviceFilterAllowed(targetTagMeta?.deviceId || mergedInput.deviceId, deviceFilter);

    const validation = validateScheduleInput(mergedInput, targetTagMeta);
    if (!validation.ok) {
      throw createHttpError(400, validation.errors.join(' '), {
        code: 'INVALID_SCHEDULE',
        errors: validation.errors,
      });
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const norm = validation.normalized;
    assertDeviceFilterAllowed(norm.deviceId, deviceFilter);
    const resetOnceLastRun = norm.recurrenceType === 'once' && norm.runAtIso !== existing.runAtIso;
    const effectiveLastRunMs = resetOnceLastRun ? null : existing.lastRunMs;
    const nextRunMs = norm.enabled
      ? computeNextRunMs({ ...norm, lastRunMs: effectiveLastRunMs }, nowMs)
      : null;

    const updated = repository.updateSchedule({
      id: existing.id,
      ...norm,
      lastRunMs: effectiveLastRunMs,
      nextRunMs,
      createdAt: existing.createdAt,
      updatedAt: nowIso,
    });

    if (tagBus && typeof tagBus.emitEvent === 'function') {
      tagBus.emitEvent(existing.projectId, {
        category: 'SCHEDULER',
        action: 'SCHEDULE_UPDATED',
        actor: String(actor || 'engineer'),
        source: 'scheduler',
        target: updated.tagName,
        detail: `Updated schedule "${updated.name}" (${updated.enabled ? 'ENABLED' : 'DISABLED'})`,
        metadata: { scheduleId: updated.id, enabled: updated.enabled, recurrenceType: updated.recurrenceType },
      });
    }

    return enrichSchedule(updated, getSnapshotSafe(existing.projectId));
  }

  function deleteSchedule(id, projectId = '', { deviceFilter = null, actor = 'engineer' } = {}) {
    const sid = String(id || '').trim();
    const pid = resolveProjectId(projectId);
    const existing = repository.getSchedule(sid, pid);
    if (!existing) {
      throw createHttpError(404, `Schedule "${sid}" not found.`);
    }
    assertDeviceFilterAllowed(existing.deviceId, deviceFilter);

    const deleted = repository.deleteSchedule(existing.id, existing.projectId);
    if (deleted && tagBus && typeof tagBus.emitEvent === 'function') {
      tagBus.emitEvent(existing.projectId, {
        category: 'SCHEDULER',
        action: 'SCHEDULE_DELETED',
        actor: String(actor || 'engineer'),
        source: 'scheduler',
        target: existing.tagName,
        detail: `Deleted schedule "${existing.name}" (${existing.tagName})`,
        metadata: { scheduleId: existing.id },
      });
    }

    return { deleted, id: existing.id };
  }

  async function executeSchedule(schedule, { manual = false, actor = 'scheduler' } = {}) {
    if (!schedule || inFlightScheduleIds.has(schedule.id)) {
      return null;
    }
    inFlightScheduleIds.add(schedule.id);

    const executedAtMs = Date.now();
    const snapshot = getSnapshotSafe(schedule.projectId);
    const dev = (snapshot?.devices || []).find((d) => d.id === schedule.deviceId) || null;
    const deviceName = dev?.name || schedule.deviceId || '';
    const writeValueText = formatWriteValueText(schedule.writeValue);

    const targetTagName = schedule.tagName || schedule.tag_name || '';

    let status = 'SUCCESS';
    let detail = '';

    try {
      if (
        entitlements &&
        typeof entitlements.isTagEnabled === 'function' &&
        !entitlements.isTagEnabled(schedule.projectId, 'scheduler', targetTagName)
      ) {
        status = 'BLOCKED';
        detail = 'Tag is disabled by project entitlement.';
      } else {
        if (!tagBus || typeof tagBus.writeTag !== 'function') {
          throw new Error('Live tagBus write interface is unavailable.');
        }

        const writeRes = await tagBus.writeTag({
          projectId: schedule.projectId,
          mappingId: schedule.mappingId,
          value: schedule.writeValue,
          priority: schedule.priority ?? undefined,
          actor,
          source: manual ? 'scheduler-manual' : 'scheduler',
        });

        const verifiedStr = writeRes && typeof writeRes === 'object' && writeRes.verified !== undefined
          ? ` (verified=${String(writeRes.verified)})`
          : '';
        detail = `${manual ? 'Manual trigger' : 'Scheduled write'} succeeded${verifiedStr}.`;
      }
    } catch (err) {
      if (err?.code === 'REDUNDANCY_WRITE_FENCED') {
        if (manual) throw err;
        return null;
      }
      status = 'FAILED';
      detail = String(err?.message || err || 'Device write failed.');
    } finally {
      inFlightScheduleIds.delete(schedule.id);
    }

    const run = repository.insertRun({
      projectId: schedule.projectId,
      scheduleId: schedule.id,
      scheduleName: schedule.name,
      tagName: schedule.tagName,
      deviceName,
      writeValueText,
      status,
      detail,
      executedAtMs,
    });

    let nextEnabled = schedule.enabled;
    let nextRunMs = schedule.nextRunMs;

    if (!manual) {
      if (schedule.recurrenceType === 'once') {
        nextEnabled = false;
        nextRunMs = null;
      } else {
        nextRunMs = nextEnabled
          ? computeNextRunMs({ ...schedule, lastRunMs: executedAtMs }, executedAtMs)
          : null;
      }
    } else if (nextEnabled && !Number.isFinite(Number(nextRunMs))) {
      nextRunMs = computeNextRunMs({ ...schedule, lastRunMs: executedAtMs }, executedAtMs);
    }

    const updatedSchedule = repository.updateRunTiming({
      id: schedule.id,
      projectId: schedule.projectId,
      lastRunMs: executedAtMs,
      nextRunMs,
      enabled: nextEnabled,
      updatedAt: new Date(executedAtMs).toISOString(),
    });

    if (tagBus && typeof tagBus.emitEvent === 'function') {
      tagBus.emitEvent(schedule.projectId, {
        category: 'SCHEDULER',
        action: status === 'SUCCESS'
          ? 'SCHEDULE_EXECUTED'
          : (status === 'BLOCKED' ? 'SCHEDULE_EXECUTION_BLOCKED' : 'SCHEDULE_EXECUTION_FAILED'),
        severity: status === 'SUCCESS' ? 'INFO' : (status === 'BLOCKED' ? 'WARN' : 'ERROR'),
        actor,
        source: manual ? 'scheduler-manual' : 'scheduler',
        target: schedule.tagName,
        detail: `Schedule "${schedule.name}" -> ${schedule.tagName} = ${writeValueText}: ${status} (${detail})`,
        metadata: {
          scheduleId: schedule.id,
          runId: run.id,
          status,
          manual,
          deviceName,
          writeValue: schedule.writeValue,
        },
      });
    }

    return {
      run,
      schedule: updatedSchedule ? enrichSchedule(updatedSchedule, getSnapshotSafe(schedule.projectId)) : null,
    };
  }

  async function runScheduleNow(id, projectId = '', { deviceFilter = null, actor = 'operator' } = {}) {
    const sid = String(id || '').trim();
    const pid = resolveProjectId(projectId);
    const schedule = repository.getSchedule(sid, pid);
    if (!schedule) {
      throw createHttpError(404, `Schedule "${sid}" not found.`);
    }
    assertDeviceFilterAllowed(schedule.deviceId, deviceFilter);
    const result = await executeSchedule(schedule, { manual: true, actor: String(actor || 'operator') });
    if (!result) {
      throw createHttpError(409, `Schedule "${schedule.name}" is already executing.`);
    }
    return result;
  }

  function isProjectSchedulerAllowed(projectId) {
    if (mode === 'standalone' && runtimeProjectId && String(projectId) !== String(runtimeProjectId)) {
      return false;
    }
    if (featureProjectStore && typeof featureProjectStore.getProjectFeatureConfig === 'function') {
      try {
        const cfg = featureProjectStore.getProjectFeatureConfig(projectId);
        if (cfg?.configured === true && cfg?.config?.modules?.scheduler === false) {
          return false;
        }
      } catch {
        // Allow execution if config store is unavailable.
      }
    }
    return true;
  }

  async function tick(nowMs = Date.now()) {
    let dueList;
    try {
      dueList = repository.listDueSchedules(nowMs);
    } catch {
      return;
    }

    for (let i = 0; i < dueList.length; i++) {
      const sched = dueList[i];
      if (!isDue(sched, nowMs)) continue;
      if (!isProjectSchedulerAllowed(sched.projectId)) continue;
      if (!isDeviceOwned(sched.projectId, sched.deviceId || null)) continue;
      try {
        await executeSchedule(sched, { manual: false, actor: 'scheduler' });
      } catch {
        // Isolate individual schedule failures so remaining due schedules still execute.
      }
    }
  }

  function start() {
    if (running) return;
    running = true;
    timer = setInterval(() => {
      if (!running) return;
      tick().catch(() => {});
    }, TICK_INTERVAL_MS);
    timer.unref?.();
  }

  function stop() {
    running = false;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  function filterRunsByDevice(pid, runs, deviceFilter) {
    if (typeof deviceFilter !== 'function') return runs;
    const schedDevById = new Map(repository.listSchedules(pid).map((s) => [s.id, s.deviceId]));
    const snap = getSnapshotSafe(pid);
    const tagDevByName = new Map((snap?.tags || []).map((t) => [t.tag, t.deviceId]));
    return runs.filter((r) => {
      const devId = r?.deviceId || schedDevById.get(r?.scheduleId) || tagDevByName.get(r?.tagName) || '';
      return Boolean(devId) && deviceFilter(devId);
    });
  }

  function queryRuns(params = {}) {
    const pid = resolveProjectId(params.projectId);
    const safePage = Math.max(1, Number.parseInt(params.page, 10) || 1);
    const safeLimit = Math.min(500, Math.max(1, Number.parseInt(params.limit, 10) || 50));

    if (typeof params.deviceFilter === 'function') {
      const allFiltered = filterRunsByDevice(
        pid,
        repository.listAllRunsForExport({
          projectId: pid,
          scheduleId: params.scheduleId || '',
          status: params.status || '',
        }),
        params.deviceFilter
      );
      const total = allFiltered.length;
      const totalPages = Math.max(1, Math.ceil(total / safeLimit));
      const start = (safePage - 1) * safeLimit;
      const items = allFiltered.slice(start, start + safeLimit);
      const stats = {
        total,
        successCount: allFiltered.filter((r) => r.status === 'SUCCESS').length,
        failedCount: allFiltered.filter((r) => r.status === 'FAILED').length,
      };
      return {
        ok: true,
        projectId: pid,
        stats,
        pagination: {
          page: safePage,
          limit: safeLimit,
          total,
          totalPages,
          hasPrev: safePage > 1,
          hasNext: safePage < totalPages,
        },
        items,
      };
    }

    const paged = repository.queryRuns({
      projectId: pid,
      scheduleId: params.scheduleId || '',
      status: params.status || '',
      page: safePage,
      limit: safeLimit,
    });
    const stats = repository.getRunStats(pid);

    return {
      ok: true,
      projectId: pid,
      stats,
      pagination: {
        page: paged.page,
        limit: paged.limit,
        total: paged.total,
        totalPages: paged.totalPages,
        hasPrev: paged.hasPrev,
        hasNext: paged.hasNext,
      },
      items: paged.items,
    };
  }

  function exportRunsCsv(params = {}) {
    const pid = resolveProjectId(params.projectId);
    const runs = filterRunsByDevice(
      pid,
      repository.listAllRunsForExport({
        projectId: pid,
        scheduleId: params.scheduleId || '',
        status: params.status || '',
      }),
      params.deviceFilter
    );
    return {
      csv: exportRunsToCsv(runs),
      total: runs.length,
    };
  }

  function exportRunsHtml(params = {}) {
    const pid = resolveProjectId(params.projectId);
    const runs = filterRunsByDevice(
      pid,
      repository.listAllRunsForExport({
        projectId: pid,
        scheduleId: params.scheduleId || '',
        status: params.status || '',
      }),
      params.deviceFilter
    );
    let projectName = pid;
    if (typeof getProjectMeta === 'function') {
      try {
        const meta = getProjectMeta(pid);
        if (meta?.name) projectName = String(meta.name);
      } catch {
        // Keep projectId as fallback.
      }
    }
    return {
      html: exportRunsToPrintHtml(runs, {
        projectId: pid,
        projectName,
        generatedAt: new Date().toISOString(),
      }),
      total: runs.length,
    };
  }

  const serviceApi = {
    resolveProjectId,
    getWritableTags,
    listSchedules,
    createSchedule,
    updateSchedule,
    deleteSchedule,
    runScheduleNow,
    queryRuns,
    exportRunsCsv,
    exportRunsHtml,
    tick,
  };

  const handleHttp = createSchedulerHttpHandler(serviceApi);

  return {
    id: MANIFEST.id,
    manifest: MANIFEST,
    mode,
    start,
    stop,
    handleHttp,
    ...serviceApi,
  };
}
