// Application service layer for Real-Time Overview module.
// Strictly uses own domain.mjs, repository.mjs, http.mjs, and injected tagBus/runtimeDb.
// ZERO cross-module imports. ZERO dummy/hardcoded devices or tags.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildDeviceRows,
  buildLiveSnapshotCsv,
  buildTagAlarmIndex,
  buildTagScaleMetaIndex,
  computeOverviewKpis,
  filterAndPaginateTags,
  normalizeAlarmSeverity,
  normalizeQuality,
  validateWriteValue,
} from './domain.mjs';
import { createOverviewRepository } from './repository.mjs';
import { createOverviewHttpHandler } from './http.mjs';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const MANIFEST = Object.freeze(
  JSON.parse(readFileSync(path.join(MODULE_DIR, 'manifest.json'), 'utf8'))
);

const MAX_SPARKLINE_POINTS = 24;
const MAX_PROJECTS = 32;
const MAX_TAGS_PER_PROJECT = 5000;
const MAX_SUBSCRIBERS_PER_PROJECT = 64;
const STREAM_COALESCE_MS = 250;

function sanitizeFileSegment(raw) {
  return String(raw || 'project').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 64) || 'project';
}

function normalizeCommFallback(projectId, comm) {
  const inner = comm && typeof comm === 'object'
    ? (comm.config && typeof comm.config === 'object' ? comm.config : comm)
    : {};
  const devices = Array.isArray(inner.devices) ? inner.devices : [];
  const mappings = Array.isArray(inner.mappings) ? inner.mappings : [];
  const devMap = new Map(devices.map((d) => [d.id, d]));

  return {
    projectId: String(projectId),
    scope: `ai-proj:${projectId}`,
    sessionId: null,
    tsMs: Date.now(),
    devices: devices.map((d) => ({
      id: d.id,
      name: d.name || d.id,
      protocol: d.protocol || '',
      host: d.host ?? null,
      port: d.port ?? null,
      serialPath: d.serialPath ?? null,
      unitId: d.unitId ?? null,
      enabled: d.enabled !== false,
      state: 'disconnected',
      error: '',
      lastUpdatedMs: null,
    })),
    tags: mappings.map((m) => {
      const dev = devMap.get(m.deviceId) || null;
      return {
        mappingId: m.id || m.tag,
        tag: m.tag,
        deviceId: m.deviceId || '',
        deviceName: dev?.name || m.deviceId || '',
        protocol: dev?.protocol || '',
        dataType: m.type || 'number',
        unit: m.unit || '',
        access: m.access || 'read',
        writeEnabled: Boolean(m.writeEnabled === true || m.access === 'write' || m.access === 'read-write'),
        writeMin: m.writeMin !== undefined ? m.writeMin : null,
        writeMax: m.writeMax !== undefined ? m.writeMax : null,
        addressDisplay: '',
        value: null,
        quality: 'DISCONNECTED',
        timestampMs: null,
        error: '',
      };
    }),
  };
}

/**
 * Create the Real-Time Overview feature module instance.
 */
export function createModule({
  runtimeDb,
  tagBus,
  featureProjectStore = null,
  getProjectComm = null,
  getProjectMeta = null,
  mode = 'builder',
  runtimeProjectId = null,
  entitlements = null,
  modules = null,
} = {}) {
  const repo = createOverviewRepository(runtimeDb);
  const FEATURE_ID = 'real-time-overview';

  /**
   * Bounded in-memory sparkline ring buffer:
   * Map<projectId, Map<tagName, { values: number[], lastTs: number | null }>>
   */
  const sparklineByProject = new Map();
  /**
   * Per-project real-time SSE subscriber hub:
   * Map<projectId, Set<Function>>
   */
  const subscribersByProject = new Map();
  /**
   * Per-project coalescing timers so high-frequency tagBus frames
   * are batched to at most one SSE notification per STREAM_COALESCE_MS window.
   * Map<projectId, ReturnType<typeof setTimeout>>
   */
  const notifyTimersByProject = new Map();
  let frameListenerAttached = false;

  function ensureFrameListenerAttached() {
    if (frameListenerAttached || !tagBus || typeof tagBus.on !== 'function') return;
    tagBus.on('frame', onTagBusFrame);
    frameListenerAttached = true;
  }

  function detachFrameListener() {
    if (!frameListenerAttached || !tagBus) return;
    if (typeof tagBus.off === 'function') {
      tagBus.off('frame', onTagBusFrame);
    } else if (typeof tagBus.removeListener === 'function') {
      tagBus.removeListener('frame', onTagBusFrame);
    }
    frameListenerAttached = false;
  }

  function clearNotifyTimer(projectId) {
    const pendingTimer = notifyTimersByProject.get(projectId);
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      notifyTimersByProject.delete(projectId);
    }
  }

  function deliverToSubscribers(projectId, event) {
    const listeners = subscribersByProject.get(projectId);
    if (!listeners || listeners.size === 0) return;
    for (const listener of [...listeners]) {
      try {
        listener(event);
      } catch {
        // Isolate broken socket/listener errors so telemetry delivery is never disrupted.
      }
    }
  }

  /**
   * Emit a telemetry change event to SSE subscribers for a project.
   * High-frequency frame events are coalesced at STREAM_COALESCE_MS per project,
   * while immediate events (e.g. PIN_CHANGED, SHUTDOWN) are delivered right away.
   *
   * @param {string} projectId
   * @param {Record<string, any>} [payload]
   * @param {{ immediate?: boolean }} [options]
   */
  function emitTelemetryChange(projectId, payload = {}, { immediate = false } = {}) {
    const pid = String(projectId || runtimeProjectId || '').trim();
    if (!pid) return;
    const listeners = subscribersByProject.get(pid);
    if (!listeners || listeners.size === 0) return;

    if (immediate) {
      clearNotifyTimer(pid);
      const event = {
        ...payload,
        projectId: pid,
        action: String(payload?.action || 'TELEMETRY_FRAME'),
        tsMs: Number.isFinite(Number(payload?.tsMs)) ? Number(payload.tsMs) : Date.now(),
      };
      deliverToSubscribers(pid, event);
      return;
    }

    if (notifyTimersByProject.has(pid)) {
      return;
    }

    const timer = setTimeout(() => {
      notifyTimersByProject.delete(pid);
      const currentListeners = subscribersByProject.get(pid);
      if (!currentListeners || currentListeners.size === 0) return;
      deliverToSubscribers(pid, {
        projectId: pid,
        action: 'TELEMETRY_FRAME',
        tsMs: Date.now(),
      });
    }, STREAM_COALESCE_MS);
    timer.unref?.();
    notifyTimersByProject.set(pid, timer);
  }

  /**
   * Subscribe to real-time telemetry change notifications for a project.
   *
   * @param {string} projectId
   * @param {(evt: { projectId: string, action: string, tsMs: number, [key: string]: any }) => void} listener
   * @returns {() => void} Idempotent unsubscribe function.
   */
  function subscribe(projectId, listener) {
    const pid = String(projectId || runtimeProjectId || '').trim();
    if (!pid || typeof listener !== 'function') {
      return () => {};
    }
    let listeners = subscribersByProject.get(pid);
    if (!listeners) {
      listeners = new Set();
      subscribersByProject.set(pid, listeners);
    }
    if (!listeners.has(listener) && listeners.size >= MAX_SUBSCRIBERS_PER_PROJECT) {
      throw Object.assign(
        new Error(
          `Maximum concurrent telemetry stream subscribers (${MAX_SUBSCRIBERS_PER_PROJECT}) reached for project "${pid}".`
        ),
        { status: 503, code: 'TOO_MANY_SUBSCRIBERS' }
      );
    }
    listeners.add(listener);
    ensureFrameListenerAttached();

    let active = true;
    return function unsubscribe() {
      if (!active) return;
      active = false;
      const current = subscribersByProject.get(pid);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) {
        subscribersByProject.delete(pid);
        clearNotifyTimer(pid);
      }
    };
  }

  function recordSample(projectId, tagName, value, quality, timestampMs = null) {
    const pid = String(projectId || '').trim();
    if (!pid || typeof tagName !== 'string' || !tagName) return;

    const normQ = normalizeQuality(quality);
    if (normQ !== 'GOOD' && normQ !== 'STALE') return;

    if (typeof value === 'boolean' || value === null || value === undefined || value === '') return;
    const num = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(num)) return;

    let tagMap = sparklineByProject.get(pid);
    if (!tagMap) {
      if (sparklineByProject.size >= MAX_PROJECTS) {
        const oldestProject = sparklineByProject.keys().next().value;
        if (oldestProject !== undefined) sparklineByProject.delete(oldestProject);
      }
      tagMap = new Map();
      sparklineByProject.set(pid, tagMap);
    }

    let entry = tagMap.get(tagName);
    if (!entry) {
      if (tagMap.size >= MAX_TAGS_PER_PROJECT) {
        const oldestTag = tagMap.keys().next().value;
        if (oldestTag !== undefined) tagMap.delete(oldestTag);
      }
      entry = { values: [], lastTs: null };
      tagMap.set(tagName, entry);
    }

    const ts = typeof timestampMs === 'number' && Number.isFinite(timestampMs) ? timestampMs : null;
    if (ts !== null && entry.lastTs !== null && ts === entry.lastTs) {
      return;
    }
    if (ts === null && entry.values.length > 0 && entry.values[entry.values.length - 1] === num) {
      return;
    }

    entry.values.push(num);
    if (entry.values.length > MAX_SPARKLINE_POINTS) {
      entry.values.shift();
    }
    entry.lastTs = ts;
  }

  function getSparklineIndex(projectId) {
    const pid = String(projectId || '').trim();
    /** @type {Map<string, number[]>} */
    const out = new Map();
    const tagMap = sparklineByProject.get(pid);
    if (!tagMap) return out;
    for (const [tagName, entry] of tagMap.entries()) {
      if (entry.values.length > 0) {
        out.set(tagName, entry.values.slice());
      }
    }
    return out;
  }

  function onTagBusFrame(evt) {
    try {
      const pid = String(evt?.projectId || evt?.frame?.projectId || '').trim();
      if (!pid) return;
      const frame = evt?.frame;
      if (frame && Array.isArray(frame.tags)) {
        const frameTs = typeof frame.tsMs === 'number' && Number.isFinite(frame.tsMs) ? frame.tsMs : null;
        for (let i = 0; i < frame.tags.length; i++) {
          const t = frame.tags[i];
          if (!t || typeof t.tag !== 'string') continue;
          const sampleTs = typeof t.timestampMs === 'number' && Number.isFinite(t.timestampMs)
            ? t.timestampMs
            : frameTs;
          recordSample(pid, t.tag, t.value, t.quality, sampleTs);
        }
      }
      if (subscribersByProject.has(pid)) {
        emitTelemetryChange(pid, { action: 'TELEMETRY_FRAME' });
      }
    } catch {
      // Never allow sparkline sampling errors to disrupt telemetry delivery.
    }
  }

  function isEntitlementEnforced(projectId) {
    return Boolean(
      entitlements &&
      typeof entitlements.hasEntitlements === 'function' &&
      entitlements.hasEntitlements(projectId)
    );
  }

  function isTagEntitled(projectId, tagName) {
    if (!entitlements || typeof entitlements.isTagEnabled !== 'function') return true;
    return entitlements.isTagEnabled(projectId, FEATURE_ID, tagName) === true;
  }

  function filterEntitledTags(projectId, tags) {
    const safeTags = Array.isArray(tags) ? tags : [];
    if (!entitlements) return safeTags;
    if (typeof entitlements.filterTagsForFeature === 'function') {
      return entitlements.filterTagsForFeature(projectId, FEATURE_ID, safeTags, (t) => t?.tag);
    }
    if (typeof entitlements.isTagEnabled === 'function') {
      return safeTags.filter(
        (t) => typeof t?.tag === 'string' && entitlements.isTagEnabled(projectId, FEATURE_ID, t.tag) === true
      );
    }
    return safeTags;
  }

  async function resolveSnapshot(projectId) {
    const pid = String(projectId || runtimeProjectId || '').trim();
    if (!pid) {
      return {
        projectId: '',
        scope: '',
        sessionId: null,
        tsMs: Date.now(),
        devices: [],
        tags: [],
      };
    }

    if (tagBus && typeof tagBus.getLiveSnapshot === 'function') {
      const snap = await Promise.resolve(tagBus.getLiveSnapshot(pid));
      if (snap && typeof snap === 'object') {
        return snap;
      }
    }

    if (typeof getProjectComm === 'function') {
      const comm = await Promise.resolve(getProjectComm(pid));
      return normalizeCommFallback(pid, comm);
    }

    return {
      projectId: pid,
      scope: `ai-proj:${pid}`,
      sessionId: null,
      tsMs: Date.now(),
      devices: [],
      tags: [],
    };
  }

  async function resolveProjectName(projectId) {
    if (typeof getProjectMeta !== 'function') return '';
    try {
      const meta = await Promise.resolve(getProjectMeta(projectId));
      return String(meta?.name || meta?.title || '').trim();
    } catch {
      return '';
    }
  }

  function applyDeviceFilterToSnapshot(snapshot, deviceFilter) {
    if (typeof deviceFilter !== 'function') return snapshot;
    const rawDevices = Array.isArray(snapshot?.devices) ? snapshot.devices : [];
    const rawTags = Array.isArray(snapshot?.tags) ? snapshot.tags : [];
    return {
      ...snapshot,
      devices: rawDevices.filter((d) => Boolean(d?.id && deviceFilter(d.id))),
      tags: rawTags.filter((t) => Boolean(t?.deviceId && deviceFilter(t.deviceId))),
    };
  }

  async function resolveAlarmsContext(projectId, deviceFilter = null) {
    const pid = String(projectId || runtimeProjectId || '').trim();
    const alarmsMod = modules && typeof modules.get === 'function' ? modules.get('alarms') : null;
    if (!pid || !alarmsMod || typeof alarmsMod.listEvents !== 'function') {
      return { available: false, events: [], rules: [], summary: null };
    }

    const hasDeviceFilter = typeof deviceFilter === 'function';
    const eventsQuery = hasDeviceFilter
      ? { state: 'active', limit: 1000, deviceFilter }
      : { state: 'active', limit: 1000 };
    const rulesQuery = hasDeviceFilter
      ? { enabled: 'true', limit: 1000, deviceFilter }
      : { enabled: 'true', limit: 1000 };

    try {
      const [eventsRes, rulesRes, summaryRes] = await Promise.all([
        Promise.resolve(alarmsMod.listEvents(pid, eventsQuery)),
        typeof alarmsMod.listRules === 'function'
          ? Promise.resolve(alarmsMod.listRules(pid, rulesQuery)).catch(() => null)
          : Promise.resolve(null),
        typeof alarmsMod.getSummary === 'function'
          ? Promise.resolve(
              hasDeviceFilter ? alarmsMod.getSummary(pid, { deviceFilter }) : alarmsMod.getSummary(pid)
            ).catch(() => null)
          : Promise.resolve(null),
      ]);

      const rawEvents = Array.isArray(eventsRes?.items)
        ? eventsRes.items
        : (Array.isArray(eventsRes) ? eventsRes : []);
      const rawRules = Array.isArray(rulesRes?.items)
        ? rulesRes.items
        : (Array.isArray(rulesRes) ? rulesRes : []);

      const deviceScopedEvents = hasDeviceFilter
        ? rawEvents.filter((ev) => !ev?.deviceId || deviceFilter(ev.deviceId))
        : rawEvents;
      const deviceScopedRules = hasDeviceFilter
        ? rawRules.filter((r) => !r?.deviceId || deviceFilter(r.deviceId))
        : rawRules;

      const enforced = isEntitlementEnforced(pid);
      const events = enforced
        ? deviceScopedEvents.filter((ev) => typeof ev?.tagName === 'string' && isTagEntitled(pid, ev.tagName))
        : deviceScopedEvents;
      const rules = enforced
        ? deviceScopedRules.filter((r) => typeof r?.tagName === 'string' && isTagEntitled(pid, r.tagName))
        : deviceScopedRules;

      return {
        available: true,
        events,
        rules,
        summary: summaryRes && typeof summaryRes === 'object' ? summaryRes : null,
      };
    } catch {
      return { available: false, events: [], rules: [], summary: null };
    }
  }

  async function getSnapshot(projectId, queryParams = {}) {
    const pid = String(projectId || runtimeProjectId || '').trim();
    const deviceFilter = typeof queryParams?.deviceFilter === 'function' ? queryParams.deviceFilter : null;
    const [rawSnapshot, projectName, alarmsCtx] = await Promise.all([
      resolveSnapshot(pid),
      resolveProjectName(pid),
      resolveAlarmsContext(pid, deviceFilter),
    ]);

    const scopedSnapshot = applyDeviceFilterToSnapshot(rawSnapshot, deviceFilter);
    const allowedTags = filterEntitledTags(pid, scopedSnapshot.tags);
    const snapshot = { ...scopedSnapshot, tags: allowedTags };

    // Defense-in-depth: exclude alarm events/rules for tags explicitly mapped to forbidden devices
    let scopedAlarmEvents = alarmsCtx.events;
    let scopedAlarmRules = alarmsCtx.rules;
    if (deviceFilter) {
      const forbiddenTagNames = new Set();
      const allRawTags = Array.isArray(rawSnapshot?.tags) ? rawSnapshot.tags : [];
      for (let i = 0; i < allRawTags.length; i++) {
        const t = allRawTags[i];
        if (t && typeof t.tag === 'string' && (!t.deviceId || !deviceFilter(t.deviceId))) {
          forbiddenTagNames.add(t.tag);
        }
      }
      if (forbiddenTagNames.size > 0) {
        scopedAlarmEvents = scopedAlarmEvents.filter((ev) => !forbiddenTagNames.has(ev?.tagName));
        scopedAlarmRules = scopedAlarmRules.filter((r) => !forbiddenTagNames.has(r?.tagName));
      }
    }

    // Populate sparkline ring buffer immediately even if start() has not been called
    for (let i = 0; i < allowedTags.length; i++) {
      const t = allowedTags[i];
      if (!t || typeof t.tag !== 'string') continue;
      const sampleTs = typeof t.timestampMs === 'number' && Number.isFinite(t.timestampMs)
        ? t.timestampMs
        : null;
      recordSample(pid, t.tag, t.value, t.quality, sampleTs);
    }

    const allowedTagNameSet = deviceFilter
      ? new Set(allowedTags.map((t) => t?.tag).filter((name) => typeof name === 'string' && name))
      : null;
    const pinnedTags = repo
      .listPinnedTags(pid)
      .filter((t) => isTagEntitled(pid, t) && (!allowedTagNameSet || allowedTagNameSet.has(t)));
    const pinnedSet = new Set(pinnedTags);
    const devices = buildDeviceRows(snapshot.devices, snapshot.tags);
    const kpis = computeOverviewKpis(snapshot, pinnedSet);

    const alarmIndexResult = buildTagAlarmIndex(scopedAlarmEvents);
    const scaleMetaIndex = buildTagScaleMetaIndex(scopedAlarmRules);
    const sparklineIndex = getSparklineIndex(pid);

    const tagsPage = filterAndPaginateTags(snapshot.tags, {
      devices,
      pinnedSet,
      alarmIndex: alarmIndexResult.byTag,
      scaleMetaIndex,
      sparklineIndex,
      alarmFilter: queryParams.alarmFilter || '',
      q: queryParams.q || '',
      deviceId: queryParams.deviceId || '',
      protocol: queryParams.protocol || '',
      quality: queryParams.quality || '',
      access: queryParams.access || '',
      pinnedOnly: Boolean(queryParams.pinnedOnly),
      page: queryParams.page,
      limit: queryParams.limit,
    });

    const enforced = isEntitlementEnforced(pid);
    let alarmSummary = {
      activeCount: 0,
      unackCount: 0,
      ackCount: 0,
      pinnedAlarmCount: alarmIndexResult.pinnedAlarmCount,
      bySeverity: { critical: 0, high: 0, medium: 0, low: 0 },
    };

    if (alarmsCtx.available) {
      if (
        !enforced &&
        alarmsCtx.summary &&
        Number.isFinite(Number(alarmsCtx.summary.activeCount))
      ) {
        alarmSummary = {
          activeCount: Number(alarmsCtx.summary.activeCount || 0),
          unackCount: Number(alarmsCtx.summary.unackCount || 0),
          ackCount: Number(alarmsCtx.summary.ackCount || 0),
          pinnedAlarmCount: alarmIndexResult.pinnedAlarmCount,
          bySeverity: {
            critical: Number(alarmsCtx.summary.bySeverity?.critical || 0),
            high: Number(alarmsCtx.summary.bySeverity?.high || 0),
            medium: Number(alarmsCtx.summary.bySeverity?.medium || 0),
            low: Number(alarmsCtx.summary.bySeverity?.low || 0),
          },
        };
      } else {
        let activeCount = 0;
        let unackCount = 0;
        let ackCount = 0;
        const bySeverity = { critical: 0, high: 0, medium: 0, low: 0 };
        for (let i = 0; i < scopedAlarmEvents.length; i++) {
          const ev = scopedAlarmEvents[i];
          const st = String(ev?.state || '').trim().toUpperCase();
          if (st === 'CLEARED') continue;
          activeCount += 1;
          if (st === 'ACTIVE_UNACK') unackCount += 1;
          else if (st === 'ACTIVE_ACK') ackCount += 1;
          const sev = normalizeAlarmSeverity(ev?.severity);
          bySeverity[sev] += 1;
        }
        alarmSummary = {
          activeCount,
          unackCount,
          ackCount,
          pinnedAlarmCount: alarmIndexResult.pinnedAlarmCount,
          bySeverity,
        };
      }
    }

    const protocolOptions = [...new Set(
      [
        ...devices.map((d) => d.protocol),
        ...(Array.isArray(snapshot.tags) ? snapshot.tags.map((t) => t.protocol) : []),
      ].filter((p) => typeof p === 'string' && p.trim().length > 0)
    )].sort((a, b) => a.localeCompare(b));

    return {
      ok: true,
      projectId: pid,
      projectName: projectName || pid,
      mode,
      tsMs: snapshot.tsMs || Date.now(),
      sessionId: snapshot.sessionId || null,
      entitlementEnforced: enforced,
      alarmsAvailable: alarmsCtx.available,
      alarmSummary,
      kpis,
      devices,
      pinnedTags,
      availableFilters: {
        devices: devices.map((d) => ({ id: d.id, name: d.name, protocol: d.protocol, state: d.state })),
        protocols: protocolOptions,
        qualities: ['GOOD', 'STALE', 'BAD', 'DISCONNECTED', 'UNHEALTHY'],
        alarmFilters: ['active', 'unack', 'high', 'medium', 'low'],
      },
      tags: tagsPage,
    };
  }

  async function writeTag({ projectId, mappingId, value, priority, actor = 'operator', deviceFilter = null } = {}) {
    const pid = String(projectId || runtimeProjectId || '').trim();
    const targetId = String(mappingId || '').trim();
    if (!pid) {
      throw Object.assign(new Error('projectId is required.'), { status: 400 });
    }
    if (!targetId) {
      throw Object.assign(new Error('mappingId is required.'), { status: 400 });
    }

    const snapshot = await resolveSnapshot(pid);
    let tagRow = (snapshot.tags || []).find((t) => t.mappingId === targetId || t.tag === targetId) || null;
    if (!tagRow && typeof getProjectComm === 'function') {
      const comm = await Promise.resolve(getProjectComm(pid));
      const fallback = normalizeCommFallback(pid, comm);
      tagRow = (fallback.tags || []).find((t) => t.mappingId === targetId || t.tag === targetId) || null;
    }
    if (!tagRow) {
      throw Object.assign(new Error(`Tag mapping "${targetId}" was not found in active project.`), { status: 404 });
    }

    if (typeof deviceFilter === 'function' && (!tagRow.deviceId || !deviceFilter(tagRow.deviceId))) {
      throw Object.assign(
        new Error(`Access denied: device "${tagRow.deviceId || 'unknown'}" is not assigned to your account.`),
        { status: 403, code: 'DEVICE_FORBIDDEN' }
      );
    }

    if (entitlements && !isTagEntitled(pid, tagRow.tag)) {
      throw Object.assign(
        new Error('This tag is disabled for Real-Time Overview.'),
        { status: 403, code: 'TAG_NOT_ENTITLED' }
      );
    }

    if (!tagBus || typeof tagBus.writeTag !== 'function') {
      throw Object.assign(new Error('Real-time write bus is unavailable.'), { status: 503 });
    }

    const validation = validateWriteValue(tagRow, value);
    if (!validation.ok) {
      throw Object.assign(new Error(validation.error), { status: 400 });
    }

    return tagBus.writeTag({
      projectId: pid,
      mappingId: tagRow.mappingId || targetId,
      value: validation.value,
      priority,
      actor,
      source: MANIFEST.id,
    });
  }

  async function setPin({ projectId, tagName, pinned = true, actor = 'operator' } = {}) {
    const pid = String(projectId || runtimeProjectId || '').trim();
    const tag = String(tagName || '').trim();
    if (!pid || !tag) {
      throw Object.assign(new Error('projectId and tagName are required.'), { status: 400 });
    }

    if (entitlements && !isTagEntitled(pid, tag)) {
      throw Object.assign(
        new Error('This tag is disabled for Real-Time Overview.'),
        { status: 403, code: 'TAG_NOT_ENTITLED' }
      );
    }

    const result = repo.setTagPinned(pid, tag, Boolean(pinned));
    const entitledPinnedCount = repo.listPinnedTags(pid).filter((t) => isTagEntitled(pid, t)).length;
    tagBus?.emitEvent?.(pid, {
      category: 'OVERVIEW',
      action: pinned ? 'OVERVIEW_TAG_PINNED' : 'OVERVIEW_TAG_UNPINNED',
      actor,
      source: MANIFEST.id,
      target: tag,
      detail: `${pinned ? 'Pinned' : 'Unpinned'} watch tag "${tag}"`,
      metadata: { tagName: tag, pinned: Boolean(pinned) },
    });
    emitTelemetryChange(
      pid,
      { action: 'PIN_CHANGED', tagName: tag, pinned: Boolean(pinned) },
      { immediate: true }
    );
    return { ...result, pinnedCount: entitledPinnedCount };
  }

  async function exportCsv(projectId, { deviceFilter = null } = {}) {
    const pid = String(projectId || runtimeProjectId || '').trim();
    const rawSnapshot = await resolveSnapshot(pid);
    const scopedSnapshot = applyDeviceFilterToSnapshot(rawSnapshot, deviceFilter);
    const allowedTags = filterEntitledTags(pid, scopedSnapshot.tags);
    const snapshot = { ...scopedSnapshot, tags: allowedTags };
    const allowedTagNameSet = typeof deviceFilter === 'function'
      ? new Set(allowedTags.map((t) => t?.tag).filter((name) => typeof name === 'string' && name))
      : null;
    const pinnedSet = new Set(
      repo
        .listPinnedTags(pid)
        .filter((t) => isTagEntitled(pid, t) && (!allowedTagNameSet || allowedTagNameSet.has(t)))
    );
    const { csv, rowCount } = buildLiveSnapshotCsv(snapshot, pinnedSet);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const filename = `live-overview-${sanitizeFileSegment(pid)}-${stamp}.csv`;
    return { filename, csv, rowCount };
  }

  async function getSummary(projectId, { deviceFilter = null } = {}) {
    const pid = String(projectId || runtimeProjectId || '').trim();
    const rawSnapshot = await resolveSnapshot(pid);
    const scopedSnapshot = applyDeviceFilterToSnapshot(rawSnapshot, deviceFilter);
    const allowedTags = filterEntitledTags(pid, scopedSnapshot.tags);
    const snapshot = { ...scopedSnapshot, tags: allowedTags };
    const allowedTagNameSet = typeof deviceFilter === 'function'
      ? new Set(allowedTags.map((t) => t?.tag).filter((name) => typeof name === 'string' && name))
      : null;
    const pinnedSet = new Set(
      repo
        .listPinnedTags(pid)
        .filter((t) => isTagEntitled(pid, t) && (!allowedTagNameSet || allowedTagNameSet.has(t)))
    );
    const kpis = computeOverviewKpis(snapshot, pinnedSet);
    return {
      projectId: pid,
      tsMs: snapshot.tsMs || Date.now(),
      entitlementEnforced: isEntitlementEnforced(pid),
      ...kpis,
    };
  }

  const service = {
    getSnapshot,
    writeTag,
    setPin,
    exportCsv,
    getSummary,
    subscribe,
  };

  const handleHttp = createOverviewHttpHandler(service);

  return {
    id: MANIFEST.id,
    manifest: MANIFEST,
    async start() {
      ensureFrameListenerAttached();
    },
    async stop() {
      detachFrameListener();
      for (const pid of [...subscribersByProject.keys()]) {
        emitTelemetryChange(pid, { action: 'SHUTDOWN' }, { immediate: true });
      }
      for (const timer of notifyTimersByProject.values()) {
        clearTimeout(timer);
      }
      notifyTimersByProject.clear();
      subscribersByProject.clear();
      sparklineByProject.clear();
    },
    handleHttp,
    getSummary,
    getSnapshot,
    writeTag,
    setPin,
    exportCsv,
    subscribe,
  };
}
