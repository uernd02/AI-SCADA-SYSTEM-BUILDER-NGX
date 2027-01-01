// Application service layer for the Trends feature module.
// Maintains a lightweight per-project in-memory live ring buffer (300 ticks/tag) from tagBus
// and merges with SQLite historical samples/rollups + alarm markers via repository.mjs.
// ZERO cross-module JS imports!

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  buildTrendSeriesCsv,
  computeSeriesStats,
  downsampleSeries,
  isDiscreteTag,
  isNumericTag,
  isTrendableTag,
  mergeHistoricalAndLivePoints,
  normalizeAlarmRuleBands,
  normalizeTagList,
  normalizeTrendMode,
  normalizeViewConfig,
  resolveRangeMs,
  toChartNumericValue,
} from './domain.mjs';
import { createTrendsRepository } from './repository.mjs';
import { createTrendsHttpHandler } from './http.mjs';

const MANIFEST = JSON.parse(
  readFileSync(new URL('./manifest.json', import.meta.url), 'utf8')
);

const LIVE_RING_CAPACITY = 300;

function normalizeCommSafe(comm) {
  if (!comm || typeof comm !== 'object') return { devices: [], mappings: [] };
  const inner = comm.config && typeof comm.config === 'object' ? comm.config : comm;
  return {
    devices: Array.isArray(inner.devices) ? inner.devices : [],
    mappings: Array.isArray(inner.mappings) ? inner.mappings : [],
  };
}

/**
 * Create the Trends application service.
 */
export function createTrendsService({
  runtimeDb,
  tagBus,
  featureProjectStore = null,
  entitlements = null,
  getProjectComm = null,
  getProjectMeta = null,
  mode = 'builder',
  runtimeProjectId = null,
}) {
  const repo = createTrendsRepository({ runtimeDb });

  function isTrendTagEntitled(projectId, tagName) {
    if (!entitlements || typeof entitlements.isTagEnabled !== 'function') {
      return true;
    }
    return entitlements.isTagEnabled(projectId, 'trends', tagName);
  }

  function getAllowedTrendTags(projectId) {
    if (!entitlements || typeof entitlements.getAllowedTagSet !== 'function') {
      return null;
    }
    return entitlements.getAllowedTagSet(projectId, 'trends');
  }

  /** @type {Map<string, Map<string, Array<{ tsMs: number, value: number | null, quality: string, source: string }>>>} */
  const liveBuffers = new Map();

  let started = false;

  function pushLivePoint(projectId, tagName, point) {
    let projMap = liveBuffers.get(projectId);
    if (!projMap) {
      projMap = new Map();
      liveBuffers.set(projectId, projMap);
    }
    let ring = projMap.get(tagName);
    if (!ring) {
      ring = [];
      projMap.set(tagName, ring);
    }

    // Deduplicate consecutive identical timestamp ticks
    const last = ring[ring.length - 1];
    if (last && last.tsMs === point.tsMs) {
      ring[ring.length - 1] = point;
      return;
    }

    ring.push(point);
    if (ring.length > LIVE_RING_CAPACITY) {
      ring.shift();
    }
  }

  function onFrame(payload) {
    const projectId = String(payload?.projectId || payload?.frame?.projectId || '').trim();
    const frame = payload?.frame;
    if (!projectId || !frame || !Array.isArray(frame.tags) || frame.tags.length === 0) {
      return;
    }

    const frameTsMs = Number.isFinite(Number(frame.tsMs)) ? Math.floor(Number(frame.tsMs)) : Date.now();

    for (const tagEntry of frame.tags) {
      const tagName = typeof tagEntry?.tag === 'string' ? tagEntry.tag.trim() : '';
      if (!tagName) continue;
      if (!isTrendTagEntitled(projectId, tagName)) continue;
      if (!isTrendableTag(tagEntry)) continue;

      const quality = String(tagEntry.quality || 'DISCONNECTED').toUpperCase();
      const value = toChartNumericValue(tagEntry.value, quality);
      const tsMs = Number.isFinite(Number(tagEntry.timestampMs)) && quality === 'GOOD'
        ? Math.floor(Number(tagEntry.timestampMs))
        : frameTsMs;

      pushLivePoint(projectId, tagName, {
        tsMs,
        value,
        quality,
        source: 'live',
      });
    }
  }

  /**
   * Return the active project's exact registered trendable (numeric/boolean) tags grouped by device.
   * ZERO dummy tags, ZERO artificial 8-tag limit.
   *
   * @param {string} projectId
   */
  function getAvailableTags(projectId, { deviceId = '', deviceFilter = null } = {}) {
    const pid = String(projectId || '').trim();
    const filterDeviceId = String(deviceId || '').trim();
    const allowedTags = getAllowedTrendTags(pid);
    const snapshot = tagBus?.getLiveSnapshot ? tagBus.getLiveSnapshot(pid) : { devices: [], tags: [] };

    const deviceMap = new Map();
    for (const d of snapshot.devices || []) {
      if (d && d.id) {
        deviceMap.set(d.id, {
          deviceId: d.id,
          deviceName: d.name || d.id,
          protocol: d.protocol || '',
          state: d.state || 'disconnected',
          tags: [],
        });
      }
    }

    const tagMap = new Map();
    for (const t of snapshot.tags || []) {
      if (!t || !t.tag) continue;
      const tagName = String(t.tag).trim();
      if (!tagName) continue;
      if (allowedTags !== null && !allowedTags.has(tagName)) continue;
      if (!isTrendableTag(t)) continue;
      const quality = String(t.quality || 'DISCONNECTED').toUpperCase();
      tagMap.set(tagName, {
        tag: tagName,
        deviceId: t.deviceId || 'unassigned',
        deviceName: t.deviceName || t.deviceId || 'Unassigned',
        protocol: t.protocol || '',
        dataType: t.dataType || 'number',
        unit: t.unit || '',
        access: t.access || 'read',
        numeric: isNumericTag(t),
        discrete: isDiscreteTag(t),
        liveValue: toChartNumericValue(t.value, quality),
        liveQuality: quality,
        liveTimestampMs: t.timestampMs ?? null,
      });
    }

    // Merge saved comm config so all configured project tags appear even before a live session starts
    if (typeof getProjectComm === 'function') {
      try {
        const comm = normalizeCommSafe(getProjectComm(pid));
        for (const d of comm.devices) {
          if (d && d.id && !deviceMap.has(d.id)) {
            deviceMap.set(d.id, {
              deviceId: d.id,
              deviceName: d.name || d.id,
              protocol: d.protocol || '',
              state: 'disconnected',
              tags: [],
            });
          }
        }
        for (const m of comm.mappings) {
          if (!m || !m.tag) continue;
          const tagName = String(m.tag).trim();
          if (!tagName || tagMap.has(tagName)) continue;
          if (allowedTags !== null && !allowedTags.has(tagName)) continue;
          const candidate = {
            dataType: m.type || 'number',
            access: m.access || 'read',
          };
          if (!isTrendableTag(candidate)) continue;
          const dev = deviceMap.get(m.deviceId);
          tagMap.set(tagName, {
            tag: tagName,
            deviceId: m.deviceId || 'unassigned',
            deviceName: dev?.deviceName || m.deviceId || 'Unassigned',
            protocol: dev?.protocol || '',
            dataType: m.type || 'number',
            unit: m.unit || '',
            access: m.access || 'read',
            numeric: isNumericTag(candidate),
            discrete: isDiscreteTag(candidate),
            liveValue: null,
            liveQuality: 'DISCONNECTED',
            liveTimestampMs: null,
          });
        }
      } catch {
        // Ignore unavailable comm callback.
      }
    }

    // Include previously recorded numeric/boolean tags from ngx_tag_registry
    try {
      const regTags = runtimeDb.listRegisteredTags(pid);
      for (const r of regTags) {
        if (!r || !r.tagName) continue;
        const tagName = String(r.tagName).trim();
        if (!tagName || tagMap.has(tagName)) continue;
        if (allowedTags !== null && !allowedTags.has(tagName)) continue;
        if (!isTrendableTag({ dataType: r.dataType, access: r.access })) continue;
        const devId = r.deviceId || 'unassigned';
        if (!deviceMap.has(devId)) {
          deviceMap.set(devId, {
            deviceId: devId,
            deviceName: r.deviceName || devId,
            protocol: r.protocol || '',
            state: 'disconnected',
            tags: [],
          });
        }
        tagMap.set(tagName, {
          tag: tagName,
          deviceId: devId,
          deviceName: r.deviceName || devId,
          protocol: r.protocol || '',
          dataType: r.dataType || 'number',
          unit: r.unit || '',
          access: r.access || 'read',
          numeric: isNumericTag({ dataType: r.dataType, access: r.access }),
          discrete: isDiscreteTag({ dataType: r.dataType, access: r.access }),
          liveValue: null,
          liveQuality: 'DISCONNECTED',
          liveTimestampMs: null,
        });
      }
    } catch {
      // Ignore registry read error.
    }

    // Apply per-device RBAC and optional deviceId query filter
    let sortedTags = [...tagMap.values()].sort((a, b) => a.tag.localeCompare(b.tag));
    if (typeof deviceFilter === 'function') {
      sortedTags = sortedTags.filter((t) => t.deviceId === 'unassigned' || deviceFilter(t.deviceId));
    }
    if (filterDeviceId) {
      sortedTags = sortedTags.filter((t) => t.deviceId === filterDeviceId);
    }

    for (const tagMeta of sortedTags) {
      if (!deviceMap.has(tagMeta.deviceId)) {
        deviceMap.set(tagMeta.deviceId, {
          deviceId: tagMeta.deviceId,
          deviceName: tagMeta.deviceName || tagMeta.deviceId,
          protocol: tagMeta.protocol || '',
          state: 'disconnected',
          tags: [],
        });
      }
      deviceMap.get(tagMeta.deviceId).tags.push(tagMeta);
    }

    const devices = [...deviceMap.values()]
      .filter((d) => {
        if (d.tags.length === 0) return false;
        if (typeof deviceFilter === 'function' && d.deviceId !== 'unassigned' && !deviceFilter(d.deviceId)) return false;
        if (filterDeviceId && d.deviceId !== filterDeviceId) return false;
        return true;
      })
      .map((d) => ({
        ...d,
        tagCount: d.tags.length,
        goodTagCount: d.tags.filter((t) => t.liveQuality === 'GOOD').length,
      }))
      .sort((a, b) => a.deviceName.localeCompare(b.deviceName));

    // Optional project default trend config from featureProjectStore
    let defaultRange = '1h';
    let defaultTags = [];
    if (featureProjectStore && typeof featureProjectStore.getProjectFeatureConfig === 'function') {
      try {
        const cfg = featureProjectStore.getProjectFeatureConfig(pid);
        if (cfg?.config?.trends) {
          defaultRange = cfg.config.trends.defaultRange || '1h';
          const visibleTagSet = new Set(sortedTags.map((t) => t.tag));
          defaultTags = (cfg.config.trends.defaultTags || []).filter((t) => visibleTagSet.has(t));
        }
      } catch {
        // Ignore feature config fallback errors.
      }
    }

    const histTables = repo.hasHistorianTables();

    return {
      tags: sortedTags,
      devices,
      totalTags: sortedTags.length,
      historianAvailable: histTables.samples || histTables.rollups,
      defaultRange,
      defaultTags,
    };
  }

  /**
   * Fetch merged historical + live series with server-side Min-Max downsampling, stats, alarm bands, and alarm markers.
   * ZERO artificial tag cap!
   */
  function getSeries({
    projectId,
    tags = [],
    deviceId = '',
    mode = 'multi',
    range = '1h',
    from = null,
    to = null,
    maxPoints = 1000,
    includeAlarms = true,
    includeAlarmBands = true,
    deviceFilter = null,
  }) {
    const pid = String(projectId || '').trim();
    const resolvedMode = normalizeTrendMode(mode, normalizeTagList(tags).length);
    const available = getAvailableTags(pid, { deviceId, deviceFilter });
    const metaByTag = new Map(available.tags.map((t) => [t.tag, t]));

    const rawRequestedTags = normalizeTagList(tags);
    const requestedTags = rawRequestedTags.filter((tag) => {
      if (!isTrendTagEntitled(pid, tag)) return false;
      if (typeof deviceFilter === 'function' || deviceId) {
        return metaByTag.has(tag);
      }
      return true;
    });

    const resolvedRange = resolveRangeMs(range, from, to, Date.now());
    const safeMaxPoints = Number.isFinite(Number(maxPoints)) && Number(maxPoints) >= 50
      ? Math.min(Math.floor(Number(maxPoints)), 10_000)
      : 1000;

    const projRingMap = liveBuffers.get(pid);

    // Fetch enabled ISA-18.2 alarm limit bands for requested tags (decoupled via sqlite_master)
    const bandsByTag = new Map();
    const allAlarmBands = [];
    if (includeAlarmBands && requestedTags.length > 0) {
      const rawRules = repo.readAlarmLimitRules({ projectId: pid, tags: requestedTags });
      for (const r of rawRules) {
        const bands = normalizeAlarmRuleBands(r);
        for (const b of bands) {
          allAlarmBands.push(b);
          if (!bandsByTag.has(b.tagName)) bandsByTag.set(b.tagName, []);
          bandsByTag.get(b.tagName).push(b);
        }
      }
    }

    let historianAvailable = available.historianAvailable;
    const series = [];

    for (const tagName of requestedTags) {
      const history = repo.readTagHistory({
        projectId: pid,
        tagName,
        fromMs: resolvedRange.fromMs,
        toMs: resolvedRange.toMs,
      });
      if (history.historianAvailable) {
        historianAvailable = true;
      }

      const livePts = projRingMap?.get(tagName) || [];
      const merged = mergeHistoricalAndLivePoints(history.points, livePts, {
        fromMs: resolvedRange.fromMs,
        toMs: resolvedRange.toMs,
      });

      const stats = computeSeriesStats(merged);
      const downsampled = downsampleSeries(merged, safeMaxPoints);
      const meta = metaByTag.get(tagName) || null;

      series.push({
        tag: tagName,
        deviceId: meta?.deviceId || '',
        deviceName: meta?.deviceName || '',
        protocol: meta?.protocol || '',
        unit: meta?.unit || '',
        dataType: meta?.dataType || 'number',
        discrete: meta ? Boolean(meta.discrete) : isDiscreteTag({ dataType: 'number' }),
        liveValue: meta?.liveValue ?? stats.latest,
        liveQuality: meta?.liveQuality || stats.latestQuality || 'DISCONNECTED',
        source: history.points.length > 0 && livePts.length > 0
          ? `${history.source}+live`
          : (history.points.length > 0 ? history.source : (livePts.length > 0 ? 'live-buffer' : 'empty')),
        rawCountInDb: history.rawCountInDb,
        totalRawPoints: downsampled.totalRawPoints,
        returnedPoints: downsampled.returnedPoints,
        downsampled: downsampled.downsampled,
        algorithm: downsampled.algorithm,
        stats,
        alarmBands: bandsByTag.get(tagName) || [],
        points: downsampled.points,
      });
    }

    const rawAlarmMarkers = includeAlarms && requestedTags.length > 0
      ? repo.readAlarmMarkers({
          projectId: pid,
          tags: requestedTags,
          fromMs: resolvedRange.fromMs,
          toMs: resolvedRange.toMs,
        })
      : [];
    const alarmMarkers = rawAlarmMarkers.filter(
      (m) => !m.tagName || isTrendTagEntitled(pid, m.tagName)
    );

    return {
      projectId: pid,
      mode: resolvedMode,
      range: resolvedRange,
      maxPoints: safeMaxPoints,
      historianAvailable,
      series,
      alarmBands: allAlarmBands,
      alarmMarkers,
    };
  }

  function exportSeriesCsv(query) {
    const data = getSeries({
      ...query,
      includeAlarms: false,
      includeAlarmBands: false,
      maxPoints: Number.isFinite(Number(query?.maxPoints)) ? Math.min(Number(query.maxPoints), 10_000) : 10_000,
    });
    const safePid = String(data.projectId || 'project').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 48) || 'project';
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `trends-${safePid}-${data.mode}-${stamp}.csv`;
    const csv = buildTrendSeriesCsv(data.series);
    return { filename, csv, seriesCount: data.series.length };
  }

  function listViews(projectId, { mode = '', deviceFilter = null } = {}) {
    const pid = String(projectId || '').trim();
    const filterMode = String(mode || '').trim().toLowerCase();
    const views = repo.listViews(pid);
    const allowedTags = getAllowedTrendTags(pid);

    let scopedTagSet = null;
    if (typeof deviceFilter === 'function') {
      const avail = getAvailableTags(pid, { deviceFilter });
      scopedTagSet = new Set(avail.tags.map((t) => t.tag));
    }

    return views
      .filter((v) => !filterMode || v.mode === filterMode)
      .map((v) => {
        let filteredTags = Array.isArray(v.tags) ? v.tags : [];
        if (allowedTags !== null) filteredTags = filteredTags.filter((t) => allowedTags.has(t));
        if (scopedTagSet !== null) filteredTags = filteredTags.filter((t) => scopedTagSet.has(t));
        return {
          ...v,
          mode: normalizeTrendMode(v.mode, filteredTags.length),
          config: normalizeViewConfig(v.config, normalizeTrendMode(v.mode, filteredTags.length)),
          tags: filteredTags,
        };
      });
  }

  function saveView(projectIdOrObj, bodyArg = {}, opts = {}) {
    const isObjCall = projectIdOrObj && typeof projectIdOrObj === 'object';
    const pid = String(isObjCall ? (projectIdOrObj.projectId || '') : (projectIdOrObj || '')).trim();
    const body = isObjCall ? projectIdOrObj : (bodyArg || {});
    const name = String(body?.name || '').trim();
    if (!name) {
      throw Object.assign(new Error('Trend view name is required.'), { status: 400 });
    }
    const tags = normalizeTagList(body?.tags);
    if (tags.length === 0) {
      throw Object.assign(new Error('Select at least one tag to save a trend view.'), { status: 400 });
    }
    const mode = normalizeTrendMode(body?.mode, tags.length);
    const finalTags = tags;

    const unauthorizedTags = finalTags.filter((tag) => !isTrendTagEntitled(pid, tag));
    if (unauthorizedTags.length > 0) {
      throw Object.assign(
        new Error(`Tag(s) not entitled for trends: ${unauthorizedTags.join(', ')}`),
        { status: 403, code: 'TAG_NOT_ENTITLED', tags: unauthorizedTags }
      );
    }

    if (typeof opts?.deviceFilter === 'function') {
      const avail = getAvailableTags(pid, { deviceFilter: opts.deviceFilter });
      const allowedSet = new Set(avail.tags.map((t) => t.tag));
      const forbidden = finalTags.filter((t) => !allowedSet.has(t));
      if (forbidden.length > 0) {
        throw Object.assign(
          new Error(`Access denied for tag(s) outside assigned devices: ${forbidden.join(', ')}`),
          { status: 403, code: 'DEVICE_FORBIDDEN' }
        );
      }
    }

    const rangeKey = String(body?.rangeKey || '1h').trim().toLowerCase();
    const config = normalizeViewConfig(body?.config, mode);
    const id = typeof body?.id === 'string' && body.id.trim()
      ? body.id.trim()
      : `tv_${randomUUID().slice(0, 12)}`;

    const saved = repo.saveView({
      id,
      projectId: pid,
      name: name.slice(0, 120),
      tags: finalTags,
      rangeKey,
      mode,
      config,
    });

    tagBus?.emitEvent?.(pid, {
      category: 'CONFIG',
      action: 'TREND_VIEW_SAVED',
      actor: String(opts?.actor || 'operator'),
      source: 'trends',
      target: saved.id,
      detail: `Saved ${saved.mode} trend view "${saved.name}" (${saved.tags.length} tags, range=${saved.rangeKey})`,
      metadata: saved,
    });

    return saved;
  }

  function deleteView(projectId, viewId, opts = {}) {
    const pid = String(projectId || '').trim();
    const deleted = repo.deleteView(pid, viewId);
    if (deleted) {
      tagBus?.emitEvent?.(pid, {
        category: 'CONFIG',
        action: 'TREND_VIEW_DELETED',
        actor: String(opts?.actor || 'operator'),
        source: 'trends',
        target: String(viewId),
        detail: `Deleted trend view ${viewId}`,
      });
    }
    return deleted;
  }

  function onEntitlementUpdated(evt) {
    const pid = String(evt?.projectId || '').trim();
    if (!pid) {
      for (const [projId, projMap] of liveBuffers.entries()) {
        for (const tagName of [...projMap.keys()]) {
          if (!isTrendTagEntitled(projId, tagName)) {
            projMap.delete(tagName);
          }
        }
      }
      return;
    }
    const projMap = liveBuffers.get(pid);
    if (projMap) {
      for (const tagName of [...projMap.keys()]) {
        if (!isTrendTagEntitled(pid, tagName)) {
          projMap.delete(tagName);
        }
      }
    }
  }

  function start() {
    if (started) return;
    started = true;
    tagBus?.on?.('frame', onFrame);
    tagBus?.on?.('entitlement-updated', onEntitlementUpdated);
  }

  function stop() {
    started = false;
    tagBus?.off?.('frame', onFrame);
    tagBus?.off?.('entitlement-updated', onEntitlementUpdated);
  }

  return {
    id: MANIFEST.id,
    manifest: MANIFEST,
    mode,
    runtimeProjectId,
    start,
    stop,
    getAvailableTags,
    getTags: getAvailableTags,
    getSeries,
    exportSeriesCsv,
    listViews,
    saveView,
    deleteView,
  };
}

/**
 * Standard module factory expected by modules/_core/registry.mjs.
 */
export function createModule(deps) {
  const service = createTrendsService(deps);
  const handleHttp = createTrendsHttpHandler(service);

  return {
    ...service,
    handleHttp,
  };
}

export default createModule;
