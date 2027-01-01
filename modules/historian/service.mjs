// Application service layer for the Historian feature module.
// Subscribes to tagBus, manages buffered WAL writes + 1m rollups + retention pruning + streaming exports.
// ZERO cross-module imports.

import { readFileSync } from 'node:fs';
import {
  computeRetentionCutoffMs,
  estimateStorageMb,
  isTagEligibleForHistorian,
  normalizeHistorianConfig,
  normalizeQuality,
  normalizeSampleValue,
  parseTimestampMs,
  shouldRecordSample,
} from './domain.mjs';
import {
  buildFilterSummaryText,
  generateAutoReportTitle,
  normalizeExportFormat,
  normalizeHistorianFilterInput,
  sanitizeExportFilename,
  sanitizeReportTitle,
} from './filterDomain.js';
import {
  buildHistorianCsvHeaderBlock,
  buildHistorianReportCsvRow,
  buildHistorianReportPdf,
  buildHistorianReportXlsx,
} from './reportExporter.mjs';
import { createHistorianRepository } from './repository.mjs';
import { createHistorianHttpHandler } from './http.mjs';

const MANIFEST = JSON.parse(
  readFileSync(new URL('./manifest.json', import.meta.url), 'utf8')
);

const FLUSH_INTERVAL_MS = 1000;
const REALTIME_WATCH_FLUSH_MS = 250;
const AUTO_PRUNE_INTERVAL_MS = 6 * 3600_000;
const MAX_PENDING_BEFORE_EAGER_FLUSH = 2000;

function sanitizeFilenamePart(value) {
  return String(value || 'all')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .slice(0, 64) || 'all';
}

function normalizeCommSafe(comm) {
  if (!comm || typeof comm !== 'object') return { devices: [], mappings: [] };
  const inner = comm.config && typeof comm.config === 'object' ? comm.config : comm;
  return {
    devices: Array.isArray(inner.devices) ? inner.devices : [],
    mappings: Array.isArray(inner.mappings) ? inner.mappings : [],
  };
}

/**
 * Create the Historian application service.
 */
export function createHistorianService({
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
  getRedundancyPolicy = null,
}) {
  const repo = createHistorianRepository({ runtimeDb });

  function isDeviceOwned(projectId, deviceId) {
    if (deviceId && typeof isDeviceOwnedForProject === 'function') {
      return Boolean(isDeviceOwnedForProject(projectId, deviceId));
    }
    if (typeof isLeaderForProject === 'function') {
      return Boolean(isLeaderForProject(projectId));
    }
    return true;
  }

  function getAllowedHistorianTags(projectId) {
    if (!entitlements || typeof entitlements.getAllowedTagSet !== 'function') {
      return null;
    }
    return entitlements.getAllowedTagSet(projectId, 'historian');
  }

  function clearLastRecordedForProject(projectId) {
    const pid = String(projectId || '').trim();
    if (!pid) return;
    const prefix = `${pid}\0`;
    for (const key of lastRecordedByKey.keys()) {
      if (key.startsWith(prefix)) {
        lastRecordedByKey.delete(key);
      }
    }
  }

  /** @type {Array<Record<string, any>>} */
  let pendingBuffer = [];

  /** @type {Map<string, { tsMs: number, valueNum: number | null, valueText: string | null, quality: string }>} */
  const lastRecordedByKey = new Map();

  /** @type {Map<string, { config: ReturnType<typeof normalizeHistorianConfig>, selectedSet: Set<string>, updatedAt: string | null, persisted: boolean }>} */
  const configCache = new Map();

  /** @type {Map<string, Array<{ tsMs: number, count: number }>>} */
  const writeRateBuckets = new Map();

  /** @type {Map<string, Set<(evt: Record<string, any>) => void>>} */
  const subscribersByProject = new Map();

  let flushTimer = null;
  let realtimeFlushTimer = null;
  let pruneTimer = null;
  let started = false;

  function emitProjectChange(projectId, evt) {
    const pid = String(projectId || '').trim();
    if (!pid) return;
    const listeners = subscribersByProject.get(pid);
    if (!listeners || listeners.size === 0) return;
    const payload = {
      projectId: pid,
      tsMs: Date.now(),
      ...evt,
    };
    for (const listener of [...listeners]) {
      try {
        listener(payload);
      } catch {
        // Isolate subscriber errors so one broken stream never impacts others.
      }
    }
  }

  function subscribe(projectId, listener) {
    const pid = String(projectId || '').trim();
    if (!pid || typeof listener !== 'function') return () => {};
    let set = subscribersByProject.get(pid);
    if (!set) {
      set = new Set();
      subscribersByProject.set(pid, set);
    }
    set.add(listener);
    return () => {
      const cur = subscribersByProject.get(pid);
      if (!cur) return;
      cur.delete(listener);
      if (cur.size === 0) {
        subscribersByProject.delete(pid);
      }
    };
  }

  function hasLiveSubscribers(projectId) {
    const set = subscribersByProject.get(String(projectId || '').trim());
    return Boolean(set && set.size > 0);
  }

  function scheduleRealtimeFlush() {
    if (realtimeFlushTimer) return;
    realtimeFlushTimer = setTimeout(() => {
      realtimeFlushTimer = null;
      try {
        flush();
      } catch {
        // Retry on next periodic flush tick.
      }
    }, REALTIME_WATCH_FLUSH_MS);
    realtimeFlushTimer.unref?.();
  }

  function resolveProjectNameSync(projectId) {
    const pid = String(projectId || '').trim();
    if (typeof getProjectMeta === 'function') {
      try {
        const meta = getProjectMeta(pid);
        if (meta && typeof meta === 'object' && typeof meta.then !== 'function') {
          const name = meta.name || meta.title || meta.projectName;
          if (typeof name === 'string' && name.trim()) return name.trim();
        }
      } catch {
        // Fallback to projectId.
      }
    }
    return pid;
  }

  async function resolveProjectName(projectId) {
    const pid = String(projectId || '').trim();
    if (typeof getProjectMeta === 'function') {
      try {
        const meta = await getProjectMeta(pid);
        if (meta && typeof meta === 'object') {
          const name = meta.name || meta.title || meta.projectName;
          if (typeof name === 'string' && name.trim()) return name.trim();
        }
      } catch {
        // Fallback cleanly to projectId.
      }
    }
    return pid;
  }

  function recordWriteRate(projectId, count) {
    if (count <= 0) return;
    const now = Date.now();
    let entries = writeRateBuckets.get(projectId);
    if (!entries) {
      entries = [];
      writeRateBuckets.set(projectId, entries);
    }
    entries.push({ tsMs: now, count });
    const cutoff = now - 60_000;
    while (entries.length > 0 && entries[0].tsMs < cutoff) {
      entries.shift();
    }
  }

  function getWritesPerMinute(projectId) {
    const entries = writeRateBuckets.get(projectId);
    if (!entries || entries.length === 0) return 0;
    const cutoff = Date.now() - 60_000;
    let total = 0;
    while (entries.length > 0 && entries[0].tsMs < cutoff) {
      entries.shift();
    }
    for (const e of entries) {
      total += e.count;
    }
    return total;
  }

  function getConfigEntry(projectId) {
    const pid = String(projectId || '').trim();
    if (!pid) {
      const cfg = normalizeHistorianConfig(null);
      return { config: cfg, selectedSet: new Set(cfg.tags), updatedAt: null, persisted: false };
    }

    const cached = configCache.get(pid);
    if (cached) return cached;

    const stored = repo.getConfig(pid);
    if (stored) {
      const entry = {
        config: normalizeHistorianConfig(stored),
        selectedSet: new Set(stored.tags || []),
        updatedAt: stored.updatedAt || null,
        persisted: true,
      };
      configCache.set(pid, entry);
      return entry;
    }

    // Fall back to featureProjectStore historian defaults if configured
    let fallbackRaw = null;
    if (featureProjectStore && typeof featureProjectStore.getProjectFeatureConfig === 'function') {
      try {
        const projCfg = featureProjectStore.getProjectFeatureConfig(pid);
        if (projCfg?.config?.historian) {
          const h = projCfg.config.historian;
          fallbackRaw = {
            enabled: projCfg.config.modules?.historian !== false,
            intervalMs: h.intervalMs,
            covDeadband: h.covDeadband,
            retentionDays: h.retentionDays,
            tags: h.tags,
          };
        }
      } catch {
        // Use defaults if featureProjectStore lookup fails.
      }
    }

    const normalized = normalizeHistorianConfig(fallbackRaw);
    const entry = {
      config: normalized,
      selectedSet: new Set(normalized.tags),
      updatedAt: null,
      persisted: false,
    };
    configCache.set(pid, entry);
    return entry;
  }

  function getConfig(projectId) {
    const pid = String(projectId || '').trim();
    const entry = getConfigEntry(pid);
    const allowedTags = getAllowedHistorianTags(pid);
    const filteredTags = allowedTags === null
      ? entry.config.tags
      : entry.config.tags.filter((t) => allowedTags.has(t));
    return {
      projectId: pid,
      ...entry.config,
      tags: filteredTags,
      updatedAt: entry.updatedAt,
      persisted: entry.persisted,
    };
  }

  function updateConfig(projectId, patch = {}, { actor = 'operator' } = {}) {
    const pid = String(projectId || '').trim();
    const current = getConfigEntry(pid).config;
    const merged = {
      ...current,
      ...(patch && typeof patch === 'object' ? patch : {}),
    };
    // If mode switched away from SELECTED without specifying tags, retain existing tags array cleanly
    if (patch?.mode && patch.mode !== 'SELECTED' && patch.tags === undefined) {
      merged.tags = current.tags;
    }

    const saved = repo.saveConfig(pid, merged);
    const normalized = normalizeHistorianConfig(saved);
    configCache.set(pid, {
      config: normalized,
      selectedSet: new Set(normalized.tags),
      updatedAt: saved.updatedAt,
      persisted: true,
    });

    tagBus?.emitEvent?.(pid, {
      category: 'CONFIG',
      action: 'HISTORIAN_CONFIG_UPDATED',
      actor: String(actor || 'operator'),
      source: 'historian',
      target: pid,
      detail: `Historian config updated: enabled=${normalized.enabled}, mode=${normalized.mode}, interval=${normalized.intervalMs}ms, cov=${normalized.covDeadband}, retention=${normalized.retentionDays}d`,
      metadata: normalized,
    });

    emitProjectChange(pid, { action: 'CONFIG_UPDATED' });

    return {
      ...saved,
      persisted: true,
    };
  }

  /**
   * Flush all buffered historian samples atomically into SQLite WAL + 1-minute rollups.
   */
  function flush() {
    if (pendingBuffer.length === 0) return 0;
    const batch = pendingBuffer;
    pendingBuffer = [];
    try {
      const inserted = repo.insertBatch(batch);
      // Track per-project write rates and notify live SSE watchers immediately
      const countsByProject = new Map();
      for (const row of batch) {
        countsByProject.set(row.projectId, (countsByProject.get(row.projectId) || 0) + 1);
      }
      for (const [pid, count] of countsByProject) {
        recordWriteRate(pid, count);
        emitProjectChange(pid, { action: 'SAMPLES_RECORDED', inserted: count });
      }
      return inserted;
    } catch (err) {
      const policy = typeof getRedundancyPolicy === 'function' ? getRedundancyPolicy() : null;
      if (
        policy &&
        (policy.isEnabled === undefined || policy.isEnabled?.()) &&
        typeof policy.enqueueSpoolRecord === 'function'
      ) {
        for (const row of batch) {
          Promise.resolve(
            policy.enqueueSpoolRecord({
              kind: 'historian_sample',
              idempotencyKey: `hist:${row.projectId}:${row.tagName}:${row.tsMs}`,
              sourceTimestampMs: row.tsMs,
              payload: row,
            })
          ).catch(() => {});
        }
      } else {
        // Restore batch at front if DB was momentarily busy so zero samples are lost
        pendingBuffer = batch.concat(pendingBuffer);
      }
      throw err;
    }
  }

  function onFrame(payload) {
    const projectId = String(payload?.projectId || payload?.frame?.projectId || '').trim();
    const frame = payload?.frame;
    if (!projectId || !frame || !Array.isArray(frame.tags) || frame.tags.length === 0) {
      return;
    }
    if (frame.source === 'replicated') {
      return;
    }

    const { config, selectedSet } = getConfigEntry(projectId);
    if (!config.enabled) return;

    const frameTsMs = Number.isFinite(Number(frame.tsMs)) ? Math.floor(Number(frame.tsMs)) : Date.now();

    for (const tagEntry of frame.tags) {
      const tagName = typeof tagEntry?.tag === 'string' ? tagEntry.tag.trim() : '';
      if (!tagName) continue;
      if (tagEntry?.source === 'replicated') continue;
      if (!isDeviceOwned(projectId, tagEntry.deviceId || null)) continue;

      if (entitlements && typeof entitlements.isTagEnabled === 'function' && !entitlements.isTagEnabled(projectId, 'historian', tagName)) {
        continue;
      }

      if (!isTagEligibleForHistorian(tagEntry, config, selectedSet)) {
        continue;
      }

      const quality = normalizeQuality(tagEntry.quality);
      const { valueNum, valueText } = normalizeSampleValue(tagEntry.value, quality);
      const sampleTsMs = Number.isFinite(Number(tagEntry.timestampMs)) && quality === 'GOOD'
        ? Math.floor(Number(tagEntry.timestampMs))
        : frameTsMs;

      const cacheKey = `${projectId}\0${tagName}`;
      const prev = lastRecordedByKey.get(cacheKey);
      const candidate = {
        tsMs: sampleTsMs,
        valueNum,
        valueText,
        quality,
      };

      if (!shouldRecordSample(prev, candidate, {
        intervalMs: config.intervalMs,
        covDeadband: config.covDeadband,
      })) {
        continue;
      }

      let tagId;
      try {
        tagId = runtimeDb.ensureTagId(projectId, {
          tagName,
          deviceId: tagEntry.deviceId || null,
          deviceName: tagEntry.deviceName || null,
          protocol: tagEntry.protocol || null,
          dataType: tagEntry.dataType || null,
          unit: tagEntry.unit || null,
          access: tagEntry.access || null,
        });
      } catch {
        continue;
      }

      lastRecordedByKey.set(cacheKey, candidate);
      pendingBuffer.push({
        projectId,
        tagId,
        tagName,
        deviceId: tagEntry.deviceId || null,
        tsMs: sampleTsMs,
        valueNum,
        valueText,
        quality,
        source: tagEntry.protocol ? String(tagEntry.protocol) : 'tagBus',
      });
    }

    if (pendingBuffer.length >= MAX_PENDING_BEFORE_EAGER_FLUSH) {
      try {
        flush();
      } catch {
        // Deferred to next periodic flush tick.
      }
    } else if (pendingBuffer.length > 0 && hasLiveSubscribers(projectId)) {
      scheduleRealtimeFlush();
    }
  }

  /**
   * Gather ONLY the active project's exact registered devices & tags (zero dummy data).
   *
   * @param {string} projectId
   */
  function getProjectCatalog(projectId, { deviceFilter = null } = {}) {
    const pid = String(projectId || '').trim();
    const snapshot = tagBus?.getLiveSnapshot ? tagBus.getLiveSnapshot(pid) : { devices: [], tags: [] };

    const deviceMap = new Map();
    for (const d of snapshot.devices || []) {
      if (d && d.id) {
        deviceMap.set(d.id, {
          id: d.id,
          name: d.name || d.id,
          protocol: d.protocol || '',
          state: d.state || 'disconnected',
        });
      }
    }

    const tagMap = new Map();
    for (const t of snapshot.tags || []) {
      if (t && t.tag) {
        tagMap.set(t.tag, {
          tag: t.tag,
          deviceId: t.deviceId || '',
          deviceName: t.deviceName || t.deviceId || '',
          protocol: t.protocol || '',
          dataType: t.dataType || 'number',
          unit: t.unit || '',
          access: t.access || 'read',
          quality: t.quality || 'DISCONNECTED',
          value: t.value ?? null,
        });
      }
    }

    // Merge saved project comm definitions in case tagBus hasn't hydrated yet
    if (typeof getProjectComm === 'function') {
      try {
        const comm = normalizeCommSafe(getProjectComm(pid));
        for (const d of comm.devices) {
          if (d && d.id && !deviceMap.has(d.id)) {
            deviceMap.set(d.id, {
              id: d.id,
              name: d.name || d.id,
              protocol: d.protocol || '',
              state: 'disconnected',
            });
          }
        }
        for (const m of comm.mappings) {
          if (m && m.tag && !tagMap.has(m.tag)) {
            const dev = deviceMap.get(m.deviceId);
            tagMap.set(m.tag, {
              tag: m.tag,
              deviceId: m.deviceId || '',
              deviceName: dev?.name || m.deviceId || '',
              protocol: dev?.protocol || '',
              dataType: m.type || 'number',
              unit: m.unit || '',
              access: m.access || 'read',
              quality: 'DISCONNECTED',
              value: null,
            });
          }
        }
      } catch {
        // Ignore unavailable comm lookup.
      }
    }

    // Include tags already recorded in ngx_tag_registry for this project
    try {
      const regTags = runtimeDb.listRegisteredTags(pid);
      for (const r of regTags) {
        if (r && r.tagName && !tagMap.has(r.tagName)) {
          tagMap.set(r.tagName, {
            tag: r.tagName,
            deviceId: r.deviceId || '',
            deviceName: r.deviceName || r.deviceId || '',
            protocol: r.protocol || '',
            dataType: r.dataType || 'number',
            unit: r.unit || '',
            access: r.access || 'read',
            quality: 'DISCONNECTED',
            value: null,
          });
        }
      }
    } catch {
      // Ignore registry read errors.
    }

    const allowedTags = getAllowedHistorianTags(pid);
    let tags = [...tagMap.values()].sort((a, b) => a.tag.localeCompare(b.tag));
    let devices = [...deviceMap.values()].sort((a, b) => a.name.localeCompare(b.name));

    if (typeof deviceFilter === 'function') {
      tags = tags.filter((t) => !t.deviceId || deviceFilter(t.deviceId));
      devices = devices.filter((d) => deviceFilter(d.id));
    }

    if (allowedTags !== null) {
      tags = tags.filter((t) => allowedTags.has(t.tag));
      const allowedDeviceIds = new Set(tags.map((t) => t.deviceId).filter(Boolean));
      devices = devices.filter((d) => allowedDeviceIds.has(d.id));
    }

    return { devices, tags };
  }

  function resolveEffectiveAllowedTags(projectId, deviceFilter = null) {
    const allowedTags = getAllowedHistorianTags(projectId);
    if (typeof deviceFilter !== 'function') return allowedTags;
    const scopedCatalog = getProjectCatalog(projectId, { deviceFilter });
    const scopedSet = new Set(scopedCatalog.tags.map((t) => t.tag));
    if (allowedTags === null) return scopedSet;
    const intersection = new Set();
    for (const tag of allowedTags) {
      if (scopedSet.has(tag)) intersection.add(tag);
    }
    return intersection;
  }

  function getStats(projectId, { deviceFilter = null } = {}) {
    const pid = String(projectId || '').trim();
    try {
      flush();
    } catch {
      // Continue reading existing SQLite stats.
    }

    const allowedTags = resolveEffectiveAllowedTags(pid, deviceFilter);
    const dbSummary = repo.getStats(pid, allowedTags);
    const config = getConfig(pid);
    const catalog = getProjectCatalog(pid, { deviceFilter });

    const selectedSet = new Set(config.tags || []);
    const boundTagCount = catalog.tags.filter((t) => isTagEligibleForHistorian(t, config, selectedSet)).length;
    const estimate = estimateStorageMb({
      tagCount: boundTagCount,
      intervalMs: config.intervalMs,
      retentionDays: config.retentionDays,
    });

    const bufferedRows = pendingBuffer.filter(
      (r) => r.projectId === pid && (allowedTags === null || allowedTags.has(r.tagName))
    ).length;

    return {
      ...dbSummary,
      projectName: resolveProjectNameSync(pid),
      registeredTagCount: catalog.tags.length,
      registeredDeviceCount: catalog.devices.length,
      boundTagCount,
      bufferedRows,
      writesPerMinute: getWritesPerMinute(pid),
      config,
      storageEstimate: estimate,
    };
  }

  function buildCatalogLookup(catalog) {
    const deviceNameById = new Map();
    for (const d of catalog.devices || []) {
      if (d && d.id) deviceNameById.set(d.id, d.name || d.id);
    }
    const tagMetaByName = new Map();
    for (const t of catalog.tags || []) {
      if (t && t.tag) {
        tagMetaByName.set(t.tag, {
          unit: t.unit || '',
          deviceName: t.deviceName || deviceNameById.get(t.deviceId) || t.deviceId || '',
        });
      }
    }
    return { deviceNameById, tagMetaByName };
  }

  function enrichSampleRow(row, { deviceNameById, tagMetaByName }) {
    const tagMeta = tagMetaByName.get(row.tagName);
    const deviceName =
      (row.deviceId && deviceNameById.get(row.deviceId)) ||
      tagMeta?.deviceName ||
      row.deviceId ||
      '';
    return {
      ...row,
      deviceName,
      unit: tagMeta?.unit || '',
    };
  }

  function resolveMatchedSearchDeviceIds(catalog, search) {
    const needle = String(search || '').trim().toLowerCase();
    if (!needle) return [];
    const matched = [];
    for (const d of catalog.devices || []) {
      if (!d || !d.id) continue;
      const hay = `${d.name || ''} ${d.id} ${d.protocol || ''}`.toLowerCase();
      if (hay.includes(needle)) matched.push(d.id);
    }
    return matched;
  }

  function resolveValidatedQueryScope(projectId, rawFilter, deviceFilter = null) {
    const parsed = normalizeHistorianFilterInput(rawFilter);
    if (!parsed.ok) {
      throw Object.assign(new Error(parsed.error), { status: 400, code: 'INVALID_FILTER' });
    }

    const filter = parsed.filter;
    const allowedTags = resolveEffectiveAllowedTags(projectId, deviceFilter);
    const catalog = getProjectCatalog(projectId, { deviceFilter });
    const lookup = buildCatalogLookup(catalog);

    // Filter requested tags against allowed entitlement/device scope
    let effectiveTags = filter.tags;
    let emptyByEntitlement = false;
    if (allowedTags !== null) {
      if (allowedTags.size === 0) {
        emptyByEntitlement = true;
      } else if (filter.tags.length > 0) {
        effectiveTags = filter.tags.filter((t) => allowedTags.has(t));
        if (effectiveTags.length === 0) {
          emptyByEntitlement = true;
        }
      }
    }

    // Filter requested deviceIds against RBAC deviceFilter if provided
    let effectiveDeviceIds = filter.deviceIds;
    if (typeof deviceFilter === 'function' && filter.deviceIds.length > 0) {
      effectiveDeviceIds = filter.deviceIds.filter((id) => deviceFilter(id));
      if (effectiveDeviceIds.length === 0) {
        emptyByEntitlement = true;
      }
    }

    const matchedSearchDeviceIds = resolveMatchedSearchDeviceIds(catalog, filter.search);

    return {
      filter,
      effectiveTags,
      effectiveDeviceIds,
      allowedTags,
      emptyByEntitlement,
      catalog,
      lookup,
      matchedSearchDeviceIds,
    };
  }

  function querySamples({
    projectId,
    tag = '',
    tags = [],
    deviceId = '',
    deviceIds = [],
    quality = '',
    search = '',
    from = null,
    to = null,
    fromMs = undefined,
    toMs = undefined,
    page = 1,
    limit = 100,
    deviceFilter = null,
  }) {
    try {
      flush();
    } catch {
      // Continue querying persisted samples.
    }

    const scope = resolveValidatedQueryScope(
      projectId,
      { tag, tags, deviceId, deviceIds, quality, search, from, to, fromMs, toMs },
      deviceFilter
    );

    const safePage = Number.isInteger(page) && page >= 1 ? page : 1;
    const safeLimit = Number.isInteger(limit) && limit >= 1 ? Math.min(limit, 5000) : 100;

    if (scope.emptyByEntitlement) {
      return {
        items: [],
        total: 0,
        page: safePage,
        limit: safeLimit,
        totalPages: 1,
        qualitySummary: { total: 0, good: 0, stale: 0, bad: 0, disconnected: 0 },
        appliedFilter: scope.filter,
      };
    }

    const res = repo.querySamples({
      projectId,
      tags: scope.effectiveTags,
      deviceIds: scope.effectiveDeviceIds,
      quality: scope.filter.quality,
      search: scope.filter.search,
      matchedSearchDeviceIds: scope.matchedSearchDeviceIds,
      fromMs: scope.filter.fromMs,
      toMs: scope.filter.toMs,
      page: safePage,
      limit: safeLimit,
      allowedTags: scope.allowedTags,
    });

    return {
      ...res,
      items: res.items.map((row) => enrichSampleRow(row, scope.lookup)),
      appliedFilter: scope.filter,
    };
  }

  function queryRollups({ projectId, tag, from, to, limit, deviceFilter = null }) {
    try {
      flush();
    } catch {
      // Continue querying persisted rollups.
    }

    const allowedTags = resolveEffectiveAllowedTags(projectId, deviceFilter);
    const requestedTag = typeof tag === 'string' ? tag.trim() : '';
    if (allowedTags !== null && (allowedTags.size === 0 || (requestedTag && !allowedTags.has(requestedTag)))) {
      return [];
    }

    return repo.queryRollups({
      projectId,
      tag: requestedTag,
      fromMs: parseTimestampMs(from),
      toMs: parseTimestampMs(to),
      limit,
      allowedTags,
    });
  }

  function prune(projectId, { retentionDays, actor = 'operator' } = {}) {
    const pid = String(projectId || '').trim();
    try {
      flush();
    } catch {
      // Proceed with prune.
    }

    const cfg = getConfig(pid);
    const effectiveDays = Number.isFinite(Number(retentionDays)) && Number(retentionDays) >= 1
      ? Math.floor(Number(retentionDays))
      : cfg.retentionDays;

    const cutoffMs = computeRetentionCutoffMs(effectiveDays);
    const result = repo.pruneOlderThan(pid, cutoffMs);

    tagBus?.emitEvent?.(pid, {
      category: 'MAINTENANCE',
      action: 'HISTORIAN_PRUNED',
      actor: String(actor || 'operator'),
      source: 'historian',
      target: pid,
      detail: `Pruned historian rows older than ${effectiveDays}d (${result.deletedSamples} samples, ${result.deletedRollups} rollups removed)`,
      metadata: { retentionDays: effectiveDays, ...result },
    });

    emitProjectChange(pid, { action: 'PRUNED', deletedSamples: result.deletedSamples });

    return {
      retentionDays: effectiveDays,
      ...result,
    };
  }

  function buildExportMetadata(projectName, scope, requestedTitle) {
    const deviceDisplayNames = scope.filter.deviceIds.map(
      (id) => scope.lookup.deviceNameById.get(id) || id
    );
    const autoTitle = generateAutoReportTitle({
      projectName,
      devices: deviceDisplayNames,
      tags: scope.filter.tags,
      quality: scope.filter.quality,
      search: scope.filter.search,
      fromMs: scope.filter.fromMs,
      toMs: scope.filter.toMs,
    });
    const title = sanitizeReportTitle(requestedTitle, autoTitle);
    const filterSummary = buildFilterSummaryText({
      devices: deviceDisplayNames,
      tags: scope.filter.tags,
      quality: scope.filter.quality,
      search: scope.filter.search,
      fromMs: scope.filter.fromMs,
      toMs: scope.filter.toMs,
    });
    const generatedAtIso = new Date().toISOString();
    return { title, filterSummary, generatedAtIso, deviceDisplayNames };
  }

  function setDownloadHeaders(res, { mimeType, filename, title }) {
    res.statusCode = 200;
    res.setHeader('Content-Type', mimeType);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`
    );
    if (title) {
      const asciiTitle = String(title).replace(/[^\x20-\x7E]/g, ' ').slice(0, 140);
      res.setHeader('X-Historian-Report-Title', asciiTitle);
    }
  }

  /**
   * Export filtered historian samples in CSV (keyset-streamed), Excel (.xlsx), or PDF 1.4.
   */
  async function exportReport(
    res,
    {
      projectId,
      format = 'csv',
      title: requestedTitle = '',
      tag = '',
      tags = [],
      deviceId = '',
      deviceIds = [],
      quality = '',
      search = '',
      from = null,
      to = null,
      fromMs = undefined,
      toMs = undefined,
      deviceFilter = null,
    }
  ) {
    try {
      flush();
    } catch {
      // Export persisted rows.
    }

    const cleanFormat = normalizeExportFormat(format);
    const scope = resolveValidatedQueryScope(
      projectId,
      { tag, tags, deviceId, deviceIds, quality, search, from, to, fromMs, toMs },
      deviceFilter
    );

    const projectName = await resolveProjectName(projectId);
    const meta = buildExportMetadata(projectName, scope, requestedTitle);
    const filename = sanitizeExportFilename(meta.title, cleanFormat);

    const querySpec = {
      projectId,
      tags: scope.effectiveTags,
      deviceIds: scope.effectiveDeviceIds,
      quality: scope.filter.quality,
      search: scope.filter.search,
      matchedSearchDeviceIds: scope.matchedSearchDeviceIds,
      fromMs: scope.filter.fromMs,
      toMs: scope.filter.toMs,
      allowedTags: scope.allowedTags,
    };

    const qualitySummary = scope.emptyByEntitlement
      ? { total: 0, good: 0, stale: 0, bad: 0, disconnected: 0 }
      : repo.getFilteredQualitySummary(querySpec);

    if (cleanFormat === 'csv') {
      setDownloadHeaders(res, {
        mimeType: 'text/csv; charset=utf-8',
        filename,
        title: meta.title,
      });

      const headerBlock = buildHistorianCsvHeaderBlock({
        title: meta.title,
        projectName,
        generatedAtIso: meta.generatedAtIso,
        filterSummary: meta.filterSummary,
        qualitySummary,
      });
      res.write(`\uFEFF${headerBlock}`);

      if (!scope.emptyByEntitlement) {
        for (const batch of repo.iterateSamplesForExport({ ...querySpec, batchSize: 2000 })) {
          if (res.destroyed || res.writableEnded) break;
          let chunk = '';
          for (const sample of batch) {
            chunk += `${buildHistorianReportCsvRow(enrichSampleRow(sample, scope.lookup))}\r\n`;
          }
          res.write(chunk);
        }
      }

      if (!res.writableEnded && !res.destroyed) {
        res.end();
      }
      return;
    }

    // Collect all matching filtered rows via keyset batches for XLSX / PDF assembly
    const allSamples = [];
    if (!scope.emptyByEntitlement) {
      for (const batch of repo.iterateSamplesForExport({ ...querySpec, batchSize: 2000 })) {
        for (const sample of batch) {
          allSamples.push(enrichSampleRow(sample, scope.lookup));
        }
      }
    }

    const reportPayload = {
      title: meta.title,
      projectName,
      generatedAtIso: meta.generatedAtIso,
      filterSummary: meta.filterSummary,
      qualitySummary,
      samples: allSamples,
    };

    const built = cleanFormat === 'xlsx'
      ? buildHistorianReportXlsx(reportPayload)
      : buildHistorianReportPdf(reportPayload);

    setDownloadHeaders(res, {
      mimeType: built.mimeType,
      filename,
      title: meta.title,
    });
    res.setHeader('Content-Length', String(built.buffer.length));
    if (!res.writableEnded && !res.destroyed) {
      res.end(built.buffer);
    }
  }

  function streamCsvExport(res, params) {
    return exportReport(res, { ...params, format: 'csv' });
  }

  async function streamJsonExport(
    res,
    {
      projectId,
      tag = '',
      tags = [],
      deviceId = '',
      deviceIds = [],
      quality = '',
      search = '',
      from = null,
      to = null,
      fromMs = undefined,
      toMs = undefined,
      title: requestedTitle = '',
      deviceFilter = null,
    }
  ) {
    try {
      flush();
    } catch {
      // Export persisted rows.
    }

    const scope = resolveValidatedQueryScope(
      projectId,
      { tag, tags, deviceId, deviceIds, quality, search, from, to, fromMs, toMs },
      deviceFilter
    );

    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `historian-${sanitizeFilenamePart(projectId)}-${sanitizeFilenamePart(scope.filter.tags[0] || 'all')}-${stamp}.json`;

    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);

    const headerObj = {
      projectId,
      title: sanitizeReportTitle(requestedTitle, 'Historian Data Report'),
      exportedAt: new Date().toISOString(),
      filter: {
        deviceIds: scope.filter.deviceIds,
        tags: scope.filter.tags,
        quality: scope.filter.quality || null,
        search: scope.filter.search || null,
        fromMs: scope.filter.fromMs,
        toMs: scope.filter.toMs,
      },
    };
    const prefix = JSON.stringify(headerObj).slice(0, -1);
    res.write(`${prefix},"samples":[`);

    let first = true;
    let exportedCount = 0;

    if (!scope.emptyByEntitlement) {
      for (const batch of repo.iterateSamplesForExport({
        projectId,
        tags: scope.effectiveTags,
        deviceIds: scope.effectiveDeviceIds,
        quality: scope.filter.quality,
        search: scope.filter.search,
        matchedSearchDeviceIds: scope.matchedSearchDeviceIds,
        fromMs: scope.filter.fromMs,
        toMs: scope.filter.toMs,
        batchSize: 2000,
        allowedTags: scope.allowedTags,
      })) {
        if (res.destroyed || res.writableEnded) break;
        let chunk = '';
        for (const sample of batch) {
          chunk += `${first ? '' : ','}${JSON.stringify(enrichSampleRow(sample, scope.lookup))}`;
          first = false;
          exportedCount++;
        }
        res.write(chunk);
      }
    }

    if (!res.writableEnded && !res.destroyed) {
      res.end(`],"count":${exportedCount}}`);
    }
  }

  function runScheduledRetentionPrune() {
    try {
      const configured = repo.listConfiguredRetentions();
      for (const entry of configured) {
        if (typeof isLeaderForProject === 'function' && !isLeaderForProject(entry.projectId)) continue;
        const cutoffMs = computeRetentionCutoffMs(entry.retentionDays);
        repo.pruneOlderThan(entry.projectId, cutoffMs);
      }
    } catch {
      // Never crash background retention timer.
    }
  }

  function onAudit(evt) {
    if (evt?.action === 'FEATURE_CONFIG_SAVED' && evt?.projectId) {
      configCache.delete(String(evt.projectId).trim());
    }
  }

  function onEntitlementUpdated(evt) {
    const pid = String(evt?.projectId || '').trim();
    if (!pid) {
      configCache.clear();
      lastRecordedByKey.clear();
      return;
    }
    configCache.delete(pid);
    clearLastRecordedForProject(pid);
  }

  function start() {
    if (started) return;
    started = true;

    tagBus?.on?.('frame', onFrame);
    tagBus?.on?.('audit', onAudit);
    tagBus?.on?.('entitlement-updated', onEntitlementUpdated);

    flushTimer = setInterval(() => {
      try {
        flush();
      } catch {
        // Retry on next tick.
      }
    }, FLUSH_INTERVAL_MS);
    flushTimer.unref?.();

    pruneTimer = setInterval(runScheduledRetentionPrune, AUTO_PRUNE_INTERVAL_MS);
    pruneTimer.unref?.();
  }

  function stop() {
    started = false;
    tagBus?.off?.('frame', onFrame);
    tagBus?.off?.('audit', onAudit);
    tagBus?.off?.('entitlement-updated', onEntitlementUpdated);
    if (flushTimer) {
      clearInterval(flushTimer);
      flushTimer = null;
    }
    if (realtimeFlushTimer) {
      clearTimeout(realtimeFlushTimer);
      realtimeFlushTimer = null;
    }
    if (pruneTimer) {
      clearInterval(pruneTimer);
      pruneTimer = null;
    }
    for (const [pid] of [...subscribersByProject.entries()]) {
      emitProjectChange(pid, { action: 'SHUTDOWN' });
    }
    subscribersByProject.clear();
    try {
      flush();
    } catch {
      // Best-effort flush on shutdown.
    }
  }

  return {
    id: MANIFEST.id,
    manifest: MANIFEST,
    mode,
    runtimeProjectId,
    start,
    stop,
    flush,
    subscribe,
    getConfig,
    updateConfig,
    getProjectCatalog,
    getTags: getProjectCatalog,
    getStats,
    querySamples,
    queryRollups,
    prune,
    exportReport,
    streamCsvExport,
    exportCsv: streamCsvExport,
    streamJsonExport,
    exportJson: streamJsonExport,
  };
}

/**
 * Standard module factory expected by modules/_core/registry.mjs.
 */
export function createModule(deps) {
  const service = createHistorianService(deps);
  const handleHttp = createHistorianHttpHandler(service);

  return {
    ...service,
    handleHttp,
  };
}

export default createModule;
