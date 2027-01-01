// Pure domain logic for Real-Time Overview module.
// STRICTLY PURE: zero DB, zero HTTP, zero fs, zero cross-module imports.

const NUMERIC_DATA_TYPES = new Set([
  'uint16',
  'int16',
  'uint32',
  'int32',
  'float32',
  'float64',
  'number',
]);

const ALARM_SEVERITY_RANK = Object.freeze({
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
});

/**
 * Normalize an alarm severity string or alias into canonical ISA-18.2 priority.
 *
 * @param {unknown} raw
 * @returns {'critical' | 'high' | 'medium' | 'low'}
 */
export function normalizeAlarmSeverity(raw) {
  const s = String(raw ?? 'high').trim().toLowerCase();
  if (s === 'critical' || s === 'crit') return 'critical';
  if (s === 'high') return 'high';
  if (s === 'medium' || s === 'med' || s === 'warn' || s === 'warning') return 'medium';
  if (s === 'low' || s === 'info' || s === 'diagnostic') return 'low';
  return 'high';
}

/**
 * Return numeric sort rank for an alarm severity (lower = higher priority).
 *
 * @param {unknown} sev
 * @returns {0 | 1 | 2 | 3}
 */
export function alarmSeverityRank(sev) {
  const norm = normalizeAlarmSeverity(sev);
  return ALARM_SEVERITY_RANK[norm] ?? 1;
}

/**
 * Check whether an alarm severity is high priority ('critical' or 'high').
 *
 * @param {unknown} sev
 * @returns {boolean}
 */
export function isHighPrioritySeverity(sev) {
  if (sev === null || sev === undefined || String(sev).trim() === '') return false;
  const norm = normalizeAlarmSeverity(sev);
  return norm === 'critical' || norm === 'high';
}

/**
 * Deterministic priority sort for alarm events on the same tag:
 * severity rank ASC, raisedAtMs DESC, id ASC.
 *
 * @param {Record<string, any>} a
 * @param {Record<string, any>} b
 * @returns {number}
 */
function compareTagAlarmEvents(a, b) {
  const sevDiff = alarmSeverityRank(a?.severity) - alarmSeverityRank(b?.severity);
  if (sevDiff !== 0) return sevDiff;
  const tsA = Number.isFinite(Number(a?.raisedAtMs)) ? Number(a.raisedAtMs) : 0;
  const tsB = Number.isFinite(Number(b?.raisedAtMs)) ? Number(b.raisedAtMs) : 0;
  if (tsB !== tsA) return tsB - tsA;
  return String(a?.id || '').localeCompare(String(b?.id || ''));
}

/**
 * Resolve Option A alarm display and Tier 1 pinning state for a single tag's alarm events.
 *
 * Option A rules:
 * - Active unacknowledged events -> pinned in Tier 0 (`TRIGGERED_UNACK`).
 * - No unack events, but active acknowledged critical/high event -> pinned in Tier 0 (`HIGH_ACKED_UNSAFE`).
 * - Medium/low acknowledged only, shelved, cleared, or none -> unpinned (`NORMAL`).
 *
 * @param {any[]} eventsForTag
 * @returns {{
 *   alarmPinned: boolean,
 *   alarmDisplayState: 'TRIGGERED_UNACK' | 'HIGH_ACKED_UNSAFE' | 'NORMAL',
 *   alarm: null | {
 *     state: string,
 *     severity: 'critical' | 'high' | 'medium' | 'low',
 *     eventId: string,
 *     unackEventIds: string[],
 *     activeCount: number,
 *     unackCount: number,
 *     ruleName: string,
 *     thresholdText: string,
 *     raisedAtMs: number | null,
 *     ackAtMs: number | null,
 *     ackBy: string | null,
 *     ackComment: string,
 *   },
 * }}
 */
export function resolveTagAlarmSummary(eventsForTag) {
  const events = Array.isArray(eventsForTag) ? eventsForTag : [];
  const unackEvents = [];
  const ackEvents = [];

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (!ev || typeof ev !== 'object') continue;
    const st = String(ev.state || '').trim().toUpperCase();
    if (st === 'ACTIVE_UNACK') {
      unackEvents.push(ev);
    } else if (st === 'ACTIVE_ACK') {
      ackEvents.push(ev);
    }
  }

  unackEvents.sort(compareTagAlarmEvents);
  ackEvents.sort(compareTagAlarmEvents);

  let alarmPinned = false;
  /** @type {'TRIGGERED_UNACK' | 'HIGH_ACKED_UNSAFE' | 'NORMAL'} */
  let alarmDisplayState = 'NORMAL';
  let primary = null;
  let unackEventIds = [];

  if (unackEvents.length > 0) {
    alarmPinned = true;
    alarmDisplayState = 'TRIGGERED_UNACK';
    primary = unackEvents[0];
    unackEventIds = unackEvents
      .map((e) => (e.id !== undefined && e.id !== null ? String(e.id) : ''))
      .filter(Boolean);
  } else {
    const firstHighAck = ackEvents.find((e) =>
      isHighPrioritySeverity(normalizeAlarmSeverity(e.severity))
    );
    if (firstHighAck) {
      alarmPinned = true;
      alarmDisplayState = 'HIGH_ACKED_UNSAFE';
      primary = firstHighAck;
      unackEventIds = [];
    }
  }

  if (!alarmPinned || !primary) {
    return {
      alarmPinned: false,
      alarmDisplayState: 'NORMAL',
      alarm: null,
    };
  }

  const raisedNum = Number(primary.raisedAtMs);
  const ackNum = primary.ackAtMs !== null && primary.ackAtMs !== undefined && primary.ackAtMs !== ''
    ? Number(primary.ackAtMs)
    : NaN;

  return {
    alarmPinned: true,
    alarmDisplayState,
    alarm: {
      state: String(primary.state || '').trim().toUpperCase(),
      severity: normalizeAlarmSeverity(primary.severity),
      eventId: primary.id !== undefined && primary.id !== null ? String(primary.id) : '',
      unackEventIds,
      activeCount: unackEvents.length + ackEvents.length,
      unackCount: unackEvents.length,
      ruleName: String(primary.ruleName || primary.name || ''),
      thresholdText: String(primary.thresholdText || ''),
      raisedAtMs: Number.isFinite(raisedNum) ? raisedNum : null,
      ackAtMs: Number.isFinite(ackNum) ? ackNum : null,
      ackBy: primary.ackBy !== null && primary.ackBy !== undefined && String(primary.ackBy).trim() !== ''
        ? String(primary.ackBy)
        : null,
      ackComment: primary.ackComment !== null && primary.ackComment !== undefined
        ? String(primary.ackComment)
        : '',
    },
  };
}

/**
 * Group active alarm events by tagName and compute Option A summaries per tag.
 *
 * @param {any[]} activeEvents
 * @returns {{
 *   byTag: Map<string, ReturnType<typeof resolveTagAlarmSummary>>,
 *   pinnedAlarmCount: number,
 *   unackTagCount: number,
 * }}
 */
export function buildTagAlarmIndex(activeEvents) {
  const events = Array.isArray(activeEvents) ? activeEvents : [];
  /** @type {Map<string, any[]>} */
  const grouped = new Map();

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (!ev || typeof ev !== 'object') continue;
    const tagName = typeof ev.tagName === 'string' ? ev.tagName : '';
    if (!tagName) continue;
    let list = grouped.get(tagName);
    if (!list) {
      list = [];
      grouped.set(tagName, list);
    }
    list.push(ev);
  }

  /** @type {Map<string, ReturnType<typeof resolveTagAlarmSummary>>} */
  const byTag = new Map();
  let pinnedAlarmCount = 0;
  let unackTagCount = 0;

  for (const [tagName, list] of grouped.entries()) {
    const summary = resolveTagAlarmSummary(list);
    byTag.set(tagName, summary);
    if (summary.alarmPinned) pinnedAlarmCount += 1;
    if (summary.alarmDisplayState === 'TRIGGERED_UNACK') unackTagCount += 1;
  }

  return { byTag, pinnedAlarmCount, unackTagCount };
}

/**
 * Build ISA-101 graduated scale threshold metadata per tag from enabled numeric alarm rules.
 *
 * @param {any[]} rules
 * @returns {Map<string, {
 *   highWarn: number | null,
 *   highCrit: number | null,
 *   lowWarn: number | null,
 *   lowCrit: number | null,
 * }>}
 */
export function buildTagScaleMetaIndex(rules) {
  const safeRules = Array.isArray(rules) ? rules : [];
  /** @type {Map<string, { highWarn: number | null, highCrit: number | null, lowWarn: number | null, lowCrit: number | null }>} */
  const index = new Map();

  for (let i = 0; i < safeRules.length; i++) {
    const rule = safeRules[i];
    if (!rule || typeof rule !== 'object') continue;
    if (rule.enabled === false) continue;
    const tagName = typeof rule.tagName === 'string' ? rule.tagName : '';
    if (!tagName) continue;

    if (
      typeof rule.threshold === 'boolean' ||
      rule.threshold === null ||
      rule.threshold === undefined ||
      rule.threshold === ''
    ) {
      continue;
    }
    const threshold = Number(rule.threshold);
    if (!Number.isFinite(threshold)) continue;

    const op = String(rule.operator || '').trim().toLowerCase();
    const isHighOp = op === '>' || op === '>=' || op === 'gt' || op === 'gte';
    const isLowOp = op === '<' || op === '<=' || op === 'lt' || op === 'lte';
    if (!isHighOp && !isLowOp) continue;

    let entry = index.get(tagName);
    if (!entry) {
      entry = { highWarn: null, highCrit: null, lowWarn: null, lowCrit: null };
      index.set(tagName, entry);
    }

    const sev = normalizeAlarmSeverity(rule.severity);
    const highPrio = isHighPrioritySeverity(sev);

    if (isHighOp) {
      if (highPrio) {
        entry.highCrit = entry.highCrit === null ? threshold : Math.max(entry.highCrit, threshold);
      } else {
        entry.highWarn = entry.highWarn === null ? threshold : Math.min(entry.highWarn, threshold);
      }
    } else if (isLowOp) {
      if (highPrio) {
        entry.lowCrit = entry.lowCrit === null ? threshold : Math.min(entry.lowCrit, threshold);
      } else {
        entry.lowWarn = entry.lowWarn === null ? threshold : Math.max(entry.lowWarn, threshold);
      }
    }
  }

  return index;
}

/**
 * Normalize a device state string into canonical lowercase form.
 *
 * @param {unknown} rawState
 * @returns {'connected' | 'connecting' | 'stale' | 'error' | 'disconnected'}
 */
export function normalizeDeviceState(rawState) {
  const s = String(rawState || 'disconnected').trim().toLowerCase();
  if (s === 'connected') return 'connected';
  if (s === 'connecting') return 'connecting';
  if (s === 'stale') return 'stale';
  if (s === 'error' || s === 'retrying') return 'error';
  return 'disconnected';
}

/**
 * Normalize a tag quality string into canonical uppercase form.
 *
 * @param {unknown} rawQuality
 * @returns {'GOOD' | 'STALE' | 'BAD' | 'DISCONNECTED' | string}
 */
export function normalizeQuality(rawQuality) {
  const q = String(rawQuality || 'DISCONNECTED').trim().toUpperCase();
  if (q === 'GOOD' || q === 'STALE' || q === 'BAD' || q === 'DISCONNECTED') {
    return q;
  }
  return q || 'DISCONNECTED';
}

/**
 * Format a field device's network or serial endpoint for industrial display.
 *
 * @param {Record<string, any> | null | undefined} device
 * @returns {string}
 */
export function formatEndpointDisplay(device) {
  if (!device || typeof device !== 'object') return '—';
  const serial = typeof device.serialPath === 'string' ? device.serialPath.trim() : '';
  if (serial) {
    return device.unitId !== null && device.unitId !== undefined && device.unitId !== ''
      ? `${serial} (ID ${device.unitId})`
      : serial;
  }
  const host = typeof device.host === 'string' ? device.host.trim() : '';
  const port = device.port !== null && device.port !== undefined && device.port !== '' ? String(device.port).trim() : '';
  if (host && port) return `${host}:${port}`;
  if (host) return host;
  if (port) return `:${port}`;
  return '—';
}

/**
 * Compute live fleet & telemetry KPIs and protocol breakdown from a real snapshot.
 *
 * @param {{ devices?: any[], tags?: any[] } | null | undefined} snapshot
 * @param {Set<string> | null} [pinnedSet]
 */
export function computeOverviewKpis(snapshot, pinnedSet = null) {
  const devices = Array.isArray(snapshot?.devices) ? snapshot.devices : [];
  const tags = Array.isArray(snapshot?.tags) ? snapshot.tags : [];

  let devicesOnline = 0;
  let devicesConnecting = 0;
  let devicesStale = 0;
  let devicesError = 0;
  let devicesDisconnected = 0;

  const protoMap = new Map();
  const ensureProto = (protoName) => {
    const key = String(protoName || 'unknown').trim() || 'unknown';
    if (!protoMap.has(key)) {
      protoMap.set(key, {
        protocol: key,
        deviceCount: 0,
        connectedCount: 0,
        tagCount: 0,
        goodTagCount: 0,
      });
    }
    return protoMap.get(key);
  };

  for (const dev of devices) {
    const state = normalizeDeviceState(dev?.state);
    const entry = ensureProto(dev?.protocol);
    entry.deviceCount += 1;
    if (state === 'connected') {
      devicesOnline += 1;
      entry.connectedCount += 1;
    } else if (state === 'connecting') {
      devicesConnecting += 1;
    } else if (state === 'stale') {
      devicesStale += 1;
    } else if (state === 'error') {
      devicesError += 1;
    } else {
      devicesDisconnected += 1;
    }
  }

  let tagsGood = 0;
  let tagsStale = 0;
  let tagsBad = 0;
  let tagsDisconnected = 0;
  let writableTags = 0;
  let writableOnlineTags = 0;
  let pinnedLiveCount = 0;

  const deviceStateById = new Map();
  for (const dev of devices) {
    if (dev && dev.id !== undefined && dev.id !== null) {
      deviceStateById.set(String(dev.id), normalizeDeviceState(dev.state));
    }
  }

  for (const tag of tags) {
    const q = normalizeQuality(tag?.quality);
    const entry = ensureProto(tag?.protocol);
    entry.tagCount += 1;

    if (q === 'GOOD') {
      tagsGood += 1;
      entry.goodTagCount += 1;
    } else if (q === 'STALE') {
      tagsStale += 1;
    } else if (q === 'BAD') {
      tagsBad += 1;
    } else {
      tagsDisconnected += 1;
    }

    const isWritable = Boolean(
      tag?.writeEnabled === true ||
      tag?.access === 'write' ||
      tag?.access === 'read-write'
    );
    if (isWritable) {
      writableTags += 1;
      const devState = deviceStateById.get(String(tag?.deviceId || ''));
      if (devState === 'connected') {
        writableOnlineTags += 1;
      }
    }

    if (pinnedSet && typeof tag?.tag === 'string' && pinnedSet.has(tag.tag)) {
      pinnedLiveCount += 1;
    }
  }

  const tagsTotal = tags.length;
  const tagsUnhealthy = tagsStale + tagsBad + tagsDisconnected;
  const goodRatePct = tagsTotal > 0 ? Number(((tagsGood / tagsTotal) * 100).toFixed(1)) : 0;

  const protocolBreakdown = [...protoMap.values()].sort((a, b) =>
    b.tagCount - a.tagCount || b.deviceCount - a.deviceCount || a.protocol.localeCompare(b.protocol)
  );

  return {
    devicesTotal: devices.length,
    devicesOnline,
    devicesConnecting,
    devicesStale,
    devicesError,
    devicesDisconnected,
    tagsTotal,
    tagsGood,
    tagsStale,
    tagsBad,
    tagsDisconnected,
    tagsUnhealthy,
    goodRatePct,
    writableTags,
    writableOnlineTags,
    pinnedCount: pinnedLiveCount,
    protocolBreakdown,
  };
}

/**
 * Enrich device rows with display endpoint and normalized state.
 *
 * @param {any[]} devices
 * @param {any[]} tags
 */
export function buildDeviceRows(devices, tags) {
  const safeDevices = Array.isArray(devices) ? devices : [];
  const safeTags = Array.isArray(tags) ? tags : [];

  const tagCountsByDev = new Map();
  for (const t of safeTags) {
    const devId = String(t?.deviceId || '');
    if (!devId) continue;
    let rec = tagCountsByDev.get(devId);
    if (!rec) {
      rec = { total: 0, good: 0 };
      tagCountsByDev.set(devId, rec);
    }
    rec.total += 1;
    if (normalizeQuality(t?.quality) === 'GOOD') rec.good += 1;
  }

  return safeDevices.map((d) => {
    const id = String(d?.id || '');
    const counts = tagCountsByDev.get(id) || { total: 0, good: 0 };
    return {
      id,
      name: String(d?.name || id || 'Unnamed Device'),
      protocol: String(d?.protocol || ''),
      host: d?.host ?? null,
      port: d?.port ?? null,
      serialPath: d?.serialPath ?? null,
      unitId: d?.unitId ?? null,
      endpoint: formatEndpointDisplay(d),
      enabled: d?.enabled !== false,
      state: normalizeDeviceState(d?.state),
      error: String(d?.error || ''),
      lastUpdatedMs: typeof d?.lastUpdatedMs === 'number' && Number.isFinite(d.lastUpdatedMs) ? d.lastUpdatedMs : null,
      tagCount: counts.total,
      goodTagCount: counts.good,
    };
  });
}

/**
 * Filter and paginate live tags with zero artificial item cap (supports 50,000+ tags).
 *
 * @param {any[]} rawTags
 * @param {{
 *   devices?: any[],
 *   pinnedSet?: Set<string> | null,
 *   alarmIndex?: Map<string, ReturnType<typeof resolveTagAlarmSummary>> | { byTag?: Map<string, ReturnType<typeof resolveTagAlarmSummary>> } | null,
 *   scaleMetaIndex?: Map<string, { highWarn: number | null, highCrit: number | null, lowWarn: number | null, lowCrit: number | null }> | null,
 *   sparklineIndex?: Map<string, number[]> | null,
 *   alarmFilter?: '' | 'active' | 'unack' | 'high' | 'medium' | 'low' | string,
 *   q?: string,
 *   deviceId?: string,
 *   protocol?: string,
 *   quality?: string,
 *   access?: string,
 *   pinnedOnly?: boolean,
 *   page?: number,
 *   limit?: number,
 * }} [options]
 */
export function filterAndPaginateTags(rawTags, options = {}) {
  const tags = Array.isArray(rawTags) ? rawTags : [];
  const devices = Array.isArray(options.devices) ? options.devices : [];
  const pinnedSet = options.pinnedSet instanceof Set ? options.pinnedSet : new Set();

  const alarmMap = options.alarmIndex instanceof Map
    ? options.alarmIndex
    : (options.alarmIndex?.byTag instanceof Map ? options.alarmIndex.byTag : null);
  const scaleMetaMap = options.scaleMetaIndex instanceof Map ? options.scaleMetaIndex : null;
  const sparklineMap = options.sparklineIndex instanceof Map ? options.sparklineIndex : null;

  const q = typeof options.q === 'string' ? options.q.trim().toLowerCase() : '';
  const deviceId = typeof options.deviceId === 'string' ? options.deviceId.trim() : '';
  const protocol = typeof options.protocol === 'string' ? options.protocol.trim().toLowerCase() : '';
  const quality = typeof options.quality === 'string' ? options.quality.trim().toUpperCase() : '';
  const access = typeof options.access === 'string' ? options.access.trim().toLowerCase() : '';
  const alarmFilter = typeof options.alarmFilter === 'string' ? options.alarmFilter.trim().toLowerCase() : '';
  const pinnedOnly = Boolean(options.pinnedOnly);

  const rawLimit = Number(options.limit);
  const limit = Number.isInteger(rawLimit) && rawLimit >= 1 ? Math.min(rawLimit, 1000) : 50;
  const rawPage = Number(options.page);
  const requestedPage = Number.isInteger(rawPage) && rawPage >= 1 ? rawPage : 1;

  const deviceStateById = new Map();
  for (const dev of devices) {
    if (dev && dev.id !== undefined && dev.id !== null) {
      deviceStateById.set(String(dev.id), normalizeDeviceState(dev.state));
    }
  }

  const matched = [];
  for (let i = 0; i < tags.length; i++) {
    const t = tags[i];
    if (!t || typeof t.tag !== 'string') continue;

    const isPinned = pinnedSet.has(t.tag);
    if (pinnedOnly && !isPinned) continue;

    const alarmRec = alarmMap ? (alarmMap.get(t.tag) || null) : null;
    const alarmPinned = Boolean(alarmRec?.alarmPinned);
    const alarmTier = alarmPinned ? 0 : (isPinned ? 1 : 2);
    const alarmDisplayState = alarmPinned ? alarmRec.alarmDisplayState : 'NORMAL';
    const alarm = alarmPinned ? alarmRec.alarm : null;

    if (alarmFilter) {
      if (alarmFilter === 'active') {
        if (alarmTier !== 0) continue;
      } else if (alarmFilter === 'unack') {
        if (alarmDisplayState !== 'TRIGGERED_UNACK') continue;
      } else if (alarmFilter === 'high') {
        if (alarmTier !== 0 || !isHighPrioritySeverity(alarm?.severity)) continue;
      } else if (alarmFilter === 'critical') {
        if (alarmTier !== 0 || alarm?.severity !== 'critical') continue;
      } else if (alarmFilter === 'medium') {
        if (alarmTier !== 0 || alarm?.severity !== 'medium') continue;
      } else if (alarmFilter === 'low') {
        if (alarmTier !== 0 || alarm?.severity !== 'low') continue;
      }
    }

    if (deviceId && String(t.deviceId || '') !== deviceId) continue;

    if (protocol && String(t.protocol || '').toLowerCase() !== protocol) continue;

    const normQ = normalizeQuality(t.quality);
    if (quality) {
      if (quality === 'UNHEALTHY') {
        if (normQ === 'GOOD') continue;
      } else if (normQ !== quality) {
        continue;
      }
    }

    const tagAccess = String(t.access || 'read').toLowerCase();
    const writeEnabled = Boolean(
      t.writeEnabled === true ||
      tagAccess === 'write' ||
      tagAccess === 'read-write'
    );
    if (access) {
      if (access === 'writable') {
        if (!writeEnabled) continue;
      } else if (access === 'readonly' || access === 'read') {
        if (access === 'readonly' && writeEnabled) continue;
        if (access === 'read' && tagAccess !== 'read') continue;
      } else if (tagAccess !== access) {
        continue;
      }
    }

    if (q) {
      const hay =
        `${t.tag} ${t.deviceName || ''} ${t.deviceId || ''} ${t.protocol || ''} ${t.addressDisplay || ''} ${t.unit || ''}`.toLowerCase();
      if (!hay.includes(q)) continue;
    }

    const devState = deviceStateById.get(String(t.deviceId || '')) || 'disconnected';
    const rawWriteMin = t.writeMin !== undefined && t.writeMin !== null && t.writeMin !== '' ? Number(t.writeMin) : null;
    const rawWriteMax = t.writeMax !== undefined && t.writeMax !== null && t.writeMax !== '' ? Number(t.writeMax) : null;
    const safeMin = rawWriteMin !== null && Number.isFinite(rawWriteMin) ? rawWriteMin : null;
    const safeMax = rawWriteMax !== null && Number.isFinite(rawWriteMax) ? rawWriteMax : null;
    const ruleScale = scaleMetaMap ? (scaleMetaMap.get(t.tag) || null) : null;
    const rawSpark = sparklineMap ? sparklineMap.get(t.tag) : null;
    const sparkline = Array.isArray(rawSpark)
      ? rawSpark.filter((v) => typeof v === 'number' && Number.isFinite(v))
      : [];

    matched.push({
      mappingId: String(t.mappingId || t.tag),
      tag: t.tag,
      deviceId: String(t.deviceId || ''),
      deviceName: String(t.deviceName || t.deviceId || ''),
      deviceState: devState,
      protocol: String(t.protocol || ''),
      dataType: String(t.dataType || 'number'),
      unit: String(t.unit || ''),
      access: tagAccess,
      writeEnabled,
      canWrite: writeEnabled && devState === 'connected',
      writeMin: safeMin,
      writeMax: safeMax,
      addressDisplay: String(t.addressDisplay || ''),
      value: t.value !== undefined ? t.value : null,
      quality: normQ,
      timestampMs: typeof t.timestampMs === 'number' && Number.isFinite(t.timestampMs) ? t.timestampMs : null,
      error: String(t.error || ''),
      pinned: isPinned,
      sparkline,
      alarmTier,
      alarmDisplayState,
      alarm,
      scaleMeta: {
        min: safeMin,
        max: safeMax,
        highWarn: ruleScale?.highWarn ?? null,
        highCrit: ruleScale?.highCrit ?? null,
        lowWarn: ruleScale?.lowWarn ?? null,
        lowCrit: ruleScale?.lowCrit ?? null,
      },
    });
  }

  // Tier 0 Active Alarms -> Tier 1 Favorites -> Tier 2 Normal; deterministic tie-breakers
  matched.sort((a, b) => {
    if (a.alarmTier !== b.alarmTier) return a.alarmTier - b.alarmTier;
    if (a.alarmTier === 0) {
      const sevDiff = alarmSeverityRank(a.alarm?.severity) - alarmSeverityRank(b.alarm?.severity);
      if (sevDiff !== 0) return sevDiff;
      const ackA = a.alarmDisplayState === 'TRIGGERED_UNACK' ? 0 : 1;
      const ackB = b.alarmDisplayState === 'TRIGGERED_UNACK' ? 0 : 1;
      if (ackA !== ackB) return ackA - ackB;
      const tsA = Number.isFinite(Number(a.alarm?.raisedAtMs)) ? Number(a.alarm.raisedAtMs) : 0;
      const tsB = Number.isFinite(Number(b.alarm?.raisedAtMs)) ? Number(b.alarm.raisedAtMs) : 0;
      if (tsB !== tsA) return tsB - tsA;
    }
    return a.tag.localeCompare(b.tag);
  });

  const total = matched.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const page = Math.min(requestedPage, totalPages);
  const offset = (page - 1) * limit;
  const items = matched.slice(offset, offset + limit);

  return {
    items,
    total,
    totalUnfiltered: tags.length,
    page,
    limit,
    totalPages,
    startIndex: total === 0 ? 0 : offset + 1,
    endIndex: total === 0 ? 0 : offset + items.length,
  };
}

/**
 * Validate a live write value against a tag's metadata and safety bounds.
 *
 * @param {Record<string, any> | null | undefined} tagRow
 * @param {unknown} rawValue
 * @returns {{ ok: boolean, value?: any, error?: string }}
 */
export function validateWriteValue(tagRow, rawValue) {
  if (!tagRow || typeof tagRow !== 'object') {
    return { ok: false, error: 'Target tag was not found in active project mappings.' };
  }
  const writable = Boolean(
    tagRow.writeEnabled === true ||
    tagRow.access === 'write' ||
    tagRow.access === 'read-write'
  );
  if (!writable) {
    return { ok: false, error: `Tag "${tagRow.tag}" is read-only.` };
  }
  if (rawValue === undefined || rawValue === null || rawValue === '') {
    return { ok: false, error: 'A non-empty write value is required.' };
  }

  const dt = String(tagRow.dataType || 'number').toLowerCase();
  if (dt === 'boolean' || dt === 'bool') {
    if (typeof rawValue === 'boolean') return { ok: true, value: rawValue };
    if (typeof rawValue === 'number') {
      if (rawValue === 1 || rawValue === 0) return { ok: true, value: rawValue === 1 };
      return { ok: false, error: `Boolean tag "${tagRow.tag}" requires true/false or 1/0.` };
    }
    const text = String(rawValue).trim().toLowerCase();
    if (text === 'true' || text === '1' || text === 'on') return { ok: true, value: true };
    if (text === 'false' || text === '0' || text === 'off') return { ok: true, value: false };
    return { ok: false, error: `Boolean tag "${tagRow.tag}" requires true/false or 1/0.` };
  }

  if (NUMERIC_DATA_TYPES.has(dt)) {
    const num = Number(rawValue);
    if (!Number.isFinite(num)) {
      return { ok: false, error: `Numeric tag "${tagRow.tag}" requires a finite number.` };
    }
    const hasMin = tagRow.writeMin !== undefined && tagRow.writeMin !== null && tagRow.writeMin !== '' && Number.isFinite(Number(tagRow.writeMin));
    const hasMax = tagRow.writeMax !== undefined && tagRow.writeMax !== null && tagRow.writeMax !== '' && Number.isFinite(Number(tagRow.writeMax));
    if (hasMin && num < Number(tagRow.writeMin)) {
      return { ok: false, error: `Value ${num} is below safety minimum ${tagRow.writeMin} for "${tagRow.tag}".` };
    }
    if (hasMax && num > Number(tagRow.writeMax)) {
      return { ok: false, error: `Value ${num} exceeds safety maximum ${tagRow.writeMax} for "${tagRow.tag}".` };
    }
    return { ok: true, value: num };
  }

  return { ok: true, value: String(rawValue) };
}

/**
 * Pure formula-safe CSV cell encoder (blocks spreadsheet formula injection while preserving signed numbers).
 *
 * @param {unknown} value
 * @returns {string}
 */
export function csvEscapeCell(value) {
  if (value === null || value === undefined) return '""';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? `"${String(value)}"` : '""';
  }
  let text = String(value);
  const trimmed = text.trimStart();
  const isPureSignedNumber = /^[+-]?\d+(?:\.\d+)?$/.test(trimmed);
  if (!isPureSignedNumber && (/^[=+\-@\t\r]/.test(text) || /^[=+\-@]/.test(trimmed))) {
    text = `'${text}`;
  }
  return `"${text.replace(/"/g, '""')}"`;
}

/**
 * Format a full live snapshot into a safe RFC-4180 CSV document.
 *
 * @param {{ tags?: any[], devices?: any[] }} snapshot
 * @param {Set<string> | null} [pinnedSet]
 * @returns {{ csv: string, rowCount: number }}
 */
export function buildLiveSnapshotCsv(snapshot, pinnedSet = null) {
  const tags = Array.isArray(snapshot?.tags) ? snapshot.tags : [];
  const devices = Array.isArray(snapshot?.devices) ? snapshot.devices : [];
  const devStateMap = new Map(devices.map((d) => [String(d.id), normalizeDeviceState(d.state)]));

  const header = [
    'Tag',
    'Device',
    'DeviceId',
    'DeviceState',
    'Protocol',
    'Address',
    'DataType',
    'Access',
    'Writable',
    'Pinned',
    'Value',
    'Unit',
    'Quality',
    'TimestampUTC',
    'Error',
  ].map(csvEscapeCell).join(',');

  const lines = [header];
  for (const t of tags) {
    if (!t || typeof t.tag !== 'string') continue;
    const pinned = pinnedSet instanceof Set && pinnedSet.has(t.tag);
    const devState = devStateMap.get(String(t.deviceId || '')) || 'disconnected';
    const tsIso = typeof t.timestampMs === 'number' && Number.isFinite(t.timestampMs)
      ? new Date(t.timestampMs).toISOString()
      : '';
    const valStr = t.value === null || t.value === undefined ? '' : t.value;

    lines.push([
      t.tag,
      t.deviceName || '',
      t.deviceId || '',
      devState.toUpperCase(),
      t.protocol || '',
      t.addressDisplay || '',
      t.dataType || '',
      t.access || 'read',
      t.writeEnabled ? 'YES' : 'NO',
      pinned ? 'YES' : 'NO',
      valStr,
      t.unit || '',
      normalizeQuality(t.quality),
      tsIso,
      t.error || '',
    ].map(csvEscapeCell).join(','));
  }

  return {
    csv: `${lines.join('\r\n')}\r\n`,
    rowCount: lines.length - 1,
  };
}
