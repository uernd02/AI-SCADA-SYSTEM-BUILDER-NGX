// Non-invasive real-time telemetry bus observing commManager.sessions.
// NEVER modifies server/communication/* or server/merge-comm-api.mjs.
// Strictly uses Node.js built-ins ONLY (node:events). ZERO dummy/simulated data.

import { EventEmitter } from 'node:events';

/**
 * Resolve canonical projectId from a communication session scope / projectId.
 *
 * @param {string | null | undefined} scope
 * @param {string | null | undefined} sessionProjectId
 * @param {string | null | undefined} runtimeProjectId
 * @returns {string | null}
 */
export function resolveProjectIdFromScope(scope, sessionProjectId = null, runtimeProjectId = null) {
  const s = typeof scope === 'string' ? scope.trim() : '';
  if (s.startsWith('ai-proj:')) {
    const id = s.slice('ai-proj:'.length).trim();
    if (id) return id;
  }
  if (s.startsWith('runtime:')) {
    const id = s.slice('runtime:'.length).trim();
    if (id) return id;
  }

  const sp = typeof sessionProjectId === 'string' ? sessionProjectId.trim() : '';
  if (sp.startsWith('ai-proj:')) {
    const id = sp.slice('ai-proj:'.length).trim();
    if (id) return id;
  }
  if (sp.startsWith('runtime:')) {
    const id = sp.slice('runtime:'.length).trim();
    if (id) return id;
  }
  if (sp && sp !== 'default' && sp !== 'global') {
    return sp;
  }

  if (runtimeProjectId && (s === '' || s === 'default' || s === 'global')) {
    return String(runtimeProjectId);
  }

  return null;
}

/**
 * Format a human-readable industrial register/address display string for any protocol mapping.
 *
 * @param {Record<string, any> | null | undefined} device
 * @param {Record<string, any>} mapping
 * @returns {string}
 */
export function formatAddressDisplay(device, mapping) {
  if (!mapping || typeof mapping !== 'object') return '';
  const protocol = String(device?.protocol || '').toLowerCase();
  const df = mapping.driverFields && typeof mapping.driverFields === 'object' ? mapping.driverFields : {};

  if (protocol.startsWith('modbus')) {
    const area = mapping.area || df.area || 'holding';
    const addr = mapping.address ?? df.address;
    return addr !== undefined && addr !== null ? `${area}:${addr}` : String(area);
  }

  if (protocol === 'siemens-s7') {
    const s7Area = mapping.s7Area || (mapping.dbNumber !== undefined ? 'DB' : 'M');
    const byteOff = mapping.byteOffset ?? 0;
    const bitSuffix = mapping.bitOffset !== undefined ? `.${mapping.bitOffset}` : '';
    if (s7Area === 'DB') {
      return `DB${mapping.dbNumber ?? 1}.${byteOff}${bitSuffix}`;
    }
    return `${s7Area}${byteOff}${bitSuffix}`;
  }

  if (protocol === 'opc-ua' || protocol === 'opc-ua-native') {
    return String(df.nodeId || mapping.path || '');
  }

  if (protocol === 'bacnet-mstp') {
    if (df.objectType !== undefined && df.objectInstance !== undefined) {
      return `OBJ(${df.objectType}:${df.objectInstance})`;
    }
    return String(df.nodeId || '');
  }

  if (protocol === 'dnp3-tcp' || protocol === 'dnp3-serial') {
    if (df.pointGroup !== undefined && df.pointIndex !== undefined) {
      return `${String(df.pointGroup).toUpperCase()}:${df.pointIndex}`;
    }
    return String(df.nodeId || '');
  }

  if (protocol === 'ethernet-ip') {
    if (df.addressMode === 'pccc' && df.pcccAddress) return String(df.pcccAddress).toUpperCase();
    if (df.addressMode === 'cip' && df.cipClass !== undefined) {
      return `CIP(${df.cipClass}:${df.cipInstance ?? 0}:${df.cipAttribute ?? 0})`;
    }
    if (df.tagName) return String(df.tagName);
    return String(df.nodeId || '');
  }

  if (protocol === 'slmp-tcp') {
    if (df.address && typeof df.address === 'string') return df.address;
    const dev = df.device || df.deviceCode || '';
    const head = df.headDevice ?? df.address ?? '';
    return dev || head !== '' ? `${dev}${head}` : '';
  }

  if (protocol === 'mqtt' || protocol === 'tcp-json') {
    return String(mapping.path || device?.topic || '');
  }

  if (df.address !== undefined && df.address !== null) return String(df.address);
  if (df.offset !== undefined && df.offset !== null) return `offset:${df.offset}`;
  if (df.field !== undefined && df.field !== null) return String(df.field);
  if (mapping.path) return String(mapping.path);
  return '';
}

function normalizeDeviceState(devState, hasStaleOnly) {
  if (!devState || !devState.desired) return 'disconnected';
  const raw = String(devState.state || 'disconnected').toLowerCase();
  if (raw === 'connected') return hasStaleOnly ? 'stale' : 'connected';
  if (raw === 'connecting') return 'connecting';
  if (raw === 'retrying' || raw === 'error') return 'error';
  if (raw === 'stale') return 'stale';
  return 'disconnected';
}

function normalizeTagQuality({ session, devState, device, mapping, rawSample, nowMs }) {
  if (!session || !devState || !devState.desired || mapping.enabled === false) {
    return { value: null, quality: 'DISCONNECTED', timestampMs: null, error: '' };
  }

  const stateStr = String(devState.state || 'disconnected').toLowerCase();
  const devError = String(devState.error || '');

  if (stateStr === 'retrying' || stateStr === 'error') {
    return {
      value: rawSample?.value ?? null,
      quality: 'BAD',
      timestampMs: rawSample?.timestamp ?? null,
      error: devError || String(rawSample?.error || 'Device communication error'),
    };
  }

  if (stateStr !== 'connected') {
    return {
      value: null,
      quality: 'DISCONNECTED',
      timestampMs: rawSample?.timestamp ?? null,
      error: devError,
    };
  }

  if (mapping.access === 'write') {
    return {
      value: null,
      quality: 'GOOD',
      timestampMs: devState.lastSent?.get?.(mapping.id)?.timestamp ?? null,
      error: '',
    };
  }

  if (!rawSample) {
    return {
      value: null,
      quality: 'STALE',
      timestampMs: null,
      error: devError,
    };
  }

  const rawQ = String(rawSample.quality || 'unknown').toLowerCase();
  const sampleTs = typeof rawSample.timestamp === 'number' && Number.isFinite(rawSample.timestamp)
    ? rawSample.timestamp
    : null;
  const isMqttPush = String(device?.protocol || '').toLowerCase() === 'mqtt';
  const staleMs = Number.isFinite(Number(device?.staleMs)) ? Number(device.staleMs) : 10000;

  if (rawQ === 'good') {
    if (!isMqttPush && sampleTs !== null && (nowMs - sampleTs) > staleMs) {
      return {
        value: rawSample.value ?? null,
        quality: 'STALE',
        timestampMs: sampleTs,
        error: devError || String(rawSample.error || ''),
      };
    }
    return {
      value: rawSample.value ?? null,
      quality: 'GOOD',
      timestampMs: sampleTs,
      error: '',
    };
  }

  if (rawQ === 'stale' || rawQ === 'waiting') {
    return {
      value: rawSample.value ?? null,
      quality: 'STALE',
      timestampMs: sampleTs,
      error: devError || String(rawSample.error || ''),
    };
  }

  if (rawQ === 'bad') {
    return {
      value: rawSample.value ?? null,
      quality: 'BAD',
      timestampMs: sampleTs,
      error: devError || String(rawSample.error || ''),
    };
  }

  if (rawQ === 'disconnected') {
    return {
      value: null,
      quality: 'DISCONNECTED',
      timestampMs: sampleTs,
      error: devError || String(rawSample.error || ''),
    };
  }

  return {
    value: rawSample.value ?? null,
    quality: rawQ.toUpperCase(),
    timestampMs: sampleTs,
    error: devError || String(rawSample.error || ''),
  };
}

function sessionLatestLeaseTime(session) {
  if (!session?.leases || typeof session.leases.values !== 'function') return 0;
  let latest = 0;
  for (const ts of session.leases.values()) {
    if (typeof ts === 'number' && ts > latest) latest = ts;
  }
  return latest;
}

function sessionHasDesiredDevice(session) {
  if (!session?.devices || typeof session.devices.values !== 'function') return false;
  for (const st of session.devices.values()) {
    if (st?.desired) return true;
  }
  return false;
}

function normalizeCommObject(comm) {
  if (!comm || typeof comm !== 'object') return { devices: [], mappings: [] };
  const inner = comm.config && typeof comm.config === 'object' ? comm.config : comm;
  return {
    devices: Array.isArray(inner.devices) ? inner.devices : [],
    mappings: Array.isArray(inner.mappings) ? inner.mappings : [],
  };
}

function computeStateFingerprint(frame) {
  const devSig = frame.devices
    .map((d) => `${d.id}:${d.state}:${d.error || ''}`)
    .sort()
    .join('|');
  return `${frame.sessionId || 'NONE'}#${devSig}`;
}

/**
 * Create the non-invasive live telemetry bus.
 *
 * @param {{
 *   commManager?: any,
 *   getProjectComm?: (projectId: string) => { devices: any[], mappings: any[] } | null,
 *   pollMs?: number,
 *   runtimeProjectId?: string | null,
 * }} [options]
 */
export function createTagBus({
  commManager = null,
  getProjectComm = null,
  pollMs = 1000,
  runtimeProjectId = null,
} = {}) {
  const bus = new EventEmitter();
  bus.setMaxListeners(100);

  const effectivePollMs = Number.isFinite(Number(pollMs)) && Number(pollMs) >= 100
    ? Math.floor(Number(pollMs))
    : 1000;

  let timer = null;
  let flushTimer = null;
  let started = false;
  let redundancyPolicy = null;
  const authCommCache = new Map();
  const AUTH_COMM_CACHE_TTL_MS = 5000;

  function setRedundancyPolicy(policy) {
    redundancyPolicy = policy || null;
  }

  function hasLocalPollingDevice(session) {
    if (!session?.devices || typeof session.devices.values !== 'function') return false;
    for (const st of session.devices.values()) {
      if (st?.desired && st.state !== 'standby') return true;
    }
    return false;
  }

  function loadProjectCommCached(pid) {
    const key = String(pid || '');
    const now = Date.now();
    const cached = authCommCache.get(key);
    if (cached && now - cached.at < AUTH_COMM_CACHE_TTL_MS) return cached.data;
    const data = loadProjectCommSync(key);
    authCommCache.set(key, { data, at: now });
    return data;
  }

  function onCommManagerUpdate() {
    if (!started || flushTimer) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      try {
        pollNow();
      } catch {
        // Never allow event-driven push errors to crash the runtime loop.
      }
    }, 60);
    flushTimer.unref?.();
  }

  /** @type {Map<string, any>} */
  const lastFrames = new Map();
  /** @type {Map<string, any>} */
  const ingestedFrames = new Map();
  /** @type {Map<string, any>} */
  const replicatedFrames = new Map();
  /** @type {Map<string, Map<string, any>>} */
  const replicatedDevicesByProject = new Map();
  /** @type {Map<string, Map<string, any>>} */
  const replicatedTagsByProject = new Map();
  /** @type {Map<string, string>} */
  const lastFingerprints = new Map();
  /** @type {Set<string>} */
  const trackedProjectIds = new Set();

  function canPollDeviceLocally(projectId, deviceId, session = null) {
    if (redundancyPolicy?.isEnabled?.()) {
      if (typeof redundancyPolicy.canPollDevice === 'function') {
        return Boolean(redundancyPolicy.canPollDevice(projectId, deviceId));
      }
      return true;
    }
    if (session?.devices && deviceId) {
      const st = session.devices.get(deviceId);
      return Boolean(st?.desired && st.state !== 'standby');
    }
    return false;
  }

  function mergeWithReplicated(projectId, localFrame, session = null) {
    const repDevices = replicatedDevicesByProject.get(projectId);
    const repTags = replicatedTagsByProject.get(projectId);
    if ((!repDevices || repDevices.size === 0) && (!repTags || repTags.size === 0)) {
      return localFrame;
    }

    // Prune any replicated entries for devices now owned/polled locally
    if (repDevices) {
      for (const devId of [...repDevices.keys()]) {
        if (canPollDeviceLocally(projectId, devId, session)) {
          repDevices.delete(devId);
        }
      }
    }
    if (repTags) {
      for (const [tagKey, repTag] of [...repTags.entries()]) {
        if (repTag?.deviceId && canPollDeviceLocally(projectId, repTag.deviceId, session)) {
          repTags.delete(tagKey);
        }
      }
    }

    if ((!repDevices || repDevices.size === 0) && (!repTags || repTags.size === 0)) {
      replicatedFrames.delete(projectId);
      return localFrame;
    }

    let hasLocalOwned = false;
    let hasReplicatedOverlay = false;

    const mergedDevices = [];
    const seenDevIds = new Set();
    for (const dev of Array.isArray(localFrame.devices) ? localFrame.devices : []) {
      if (!dev?.id) continue;
      seenDevIds.add(dev.id);
      if (canPollDeviceLocally(projectId, dev.id, session)) {
        hasLocalOwned = true;
        mergedDevices.push(dev);
      } else if (repDevices?.has(dev.id)) {
        hasReplicatedOverlay = true;
        mergedDevices.push({ ...dev, ...repDevices.get(dev.id), source: 'replicated' });
      } else {
        mergedDevices.push(dev);
      }
    }
    if (repDevices) {
      for (const [devId, repDev] of repDevices.entries()) {
        if (!seenDevIds.has(devId) && !canPollDeviceLocally(projectId, devId, session)) {
          seenDevIds.add(devId);
          hasReplicatedOverlay = true;
          mergedDevices.push({ ...repDev, source: 'replicated' });
        }
      }
    }

    const mergedTags = [];
    const seenTags = new Set();
    for (const t of Array.isArray(localFrame.tags) ? localFrame.tags : []) {
      if (!t?.tag) continue;
      seenTags.add(t.tag);
      if (canPollDeviceLocally(projectId, t.deviceId, session)) {
        hasLocalOwned = true;
        mergedTags.push(t);
      } else if (repTags?.has(t.tag)) {
        hasReplicatedOverlay = true;
        mergedTags.push({ ...t, ...repTags.get(t.tag), source: 'replicated' });
      } else {
        mergedTags.push(t);
      }
    }
    if (repTags) {
      for (const [tagKey, repTag] of repTags.entries()) {
        if (!seenTags.has(tagKey) && !canPollDeviceLocally(projectId, repTag?.deviceId, session)) {
          seenTags.add(tagKey);
          hasReplicatedOverlay = true;
          mergedTags.push({ ...repTag, source: 'replicated' });
        }
      }
    }

    const mergedFrame = {
      ...localFrame,
      devices: mergedDevices,
      tags: mergedTags,
    };
    if (hasReplicatedOverlay && !hasLocalOwned) {
      mergedFrame.source = 'replicated';
    } else if (hasReplicatedOverlay && hasLocalOwned) {
      mergedFrame.source = 'mixed';
    }
    return mergedFrame;
  }

  if (runtimeProjectId) {
    trackedProjectIds.add(String(runtimeProjectId));
  }

  function findSessionForProject(projectId) {
    if (!commManager?.sessions || typeof commManager.sessions.values !== 'function') {
      return null;
    }
    const target = String(projectId);
    let best = null;
    let bestDesired = false;
    let bestLease = -1;

    for (const session of commManager.sessions.values()) {
      const resolved = resolveProjectIdFromScope(session.scope, session.projectId, runtimeProjectId);
      if (resolved !== target) continue;
      const desired = sessionHasDesiredDevice(session);
      const lease = sessionLatestLeaseTime(session);
      if (
        !best ||
        (desired && !bestDesired) ||
        (desired === bestDesired && lease > bestLease)
      ) {
        best = session;
        bestDesired = desired;
        bestLease = lease;
      }
    }
    return best;
  }

  function collectActiveSessionsByProject() {
    const byProject = new Map();
    if (!commManager?.sessions || typeof commManager.sessions.values !== 'function') {
      return byProject;
    }
    for (const session of commManager.sessions.values()) {
      const pid = resolveProjectIdFromScope(session.scope, session.projectId, runtimeProjectId);
      if (!pid) continue;
      const existing = byProject.get(pid);
      if (!existing) {
        byProject.set(pid, session);
        continue;
      }
      const curDesired = sessionHasDesiredDevice(session);
      const exDesired = sessionHasDesiredDevice(existing);
      if (
        (curDesired && !exDesired) ||
        (curDesired === exDesired && sessionLatestLeaseTime(session) > sessionLatestLeaseTime(existing))
      ) {
        byProject.set(pid, session);
      }
    }
    return byProject;
  }

  function loadProjectCommSync(projectId) {
    if (typeof getProjectComm !== 'function') {
      return { devices: [], mappings: [] };
    }
    try {
      const res = getProjectComm(projectId);
      if (res && typeof res.then === 'function') {
        return { devices: [], mappings: [] };
      }
      return normalizeCommObject(res);
    } catch {
      return { devices: [], mappings: [] };
    }
  }

  function buildFrame(projectId, session, commData) {
    const nowMs = Date.now();
    const saved = commData || loadProjectCommSync(projectId);

    // Merge saved devices/mappings with session config so all saved devices & exact registered tag names are always present.
    const deviceMap = new Map();
    for (const d of saved.devices) {
      if (d && d.id) deviceMap.set(d.id, d);
    }
    if (session?.config?.devices) {
      for (const d of session.config.devices) {
        if (d && d.id && !deviceMap.has(d.id)) {
          deviceMap.set(d.id, d);
        }
      }
    }

    const mappingMap = new Map();
    for (const m of saved.mappings) {
      if (m && m.tag) mappingMap.set(m.tag, m);
    }
    if (session?.config?.mappings) {
      for (const m of session.config.mappings) {
        if (m && m.tag && !mappingMap.has(m.tag)) {
          mappingMap.set(m.tag, m);
        }
      }
    }

    // Build tags first so we know per-device timestamps and staleness
    const deviceLastUpdated = new Map();
    const deviceTagQualities = new Map();
    const tags = [];

    for (const mapping of mappingMap.values()) {
      const device = deviceMap.get(mapping.deviceId) || null;
      const devState = session?.devices?.get?.(mapping.deviceId) || null;
      const rawSample = session?.tags?.[mapping.tag] || null;

      const resolved = normalizeTagQuality({
        session,
        devState,
        device,
        mapping,
        rawSample,
        nowMs,
      });

      if (resolved.timestampMs !== null) {
        const prevTs = deviceLastUpdated.get(mapping.deviceId) || 0;
        if (resolved.timestampMs > prevTs) {
          deviceLastUpdated.set(mapping.deviceId, resolved.timestampMs);
        }
      }

      if (mapping.enabled !== false && mapping.access !== 'write') {
        if (!deviceTagQualities.has(mapping.deviceId)) {
          deviceTagQualities.set(mapping.deviceId, []);
        }
        deviceTagQualities.get(mapping.deviceId).push(resolved.quality);
      }

      const writeEnabled = Boolean(
        mapping.writeEnabled === true ||
        mapping.access === 'write' ||
        mapping.access === 'read-write'
      );

      tags.push({
        mappingId: mapping.id || mapping.tag,
        tag: mapping.tag,
        deviceId: mapping.deviceId || '',
        deviceName: device?.name || mapping.deviceId || '',
        protocol: device?.protocol || '',
        dataType: mapping.type || 'number',
        unit: mapping.unit || '',
        access: mapping.access || 'read',
        writeEnabled,
        writeMin: mapping.writeMin !== undefined ? mapping.writeMin : null,
        writeMax: mapping.writeMax !== undefined ? mapping.writeMax : null,
        addressDisplay: formatAddressDisplay(device, mapping),
        value: resolved.value,
        quality: resolved.quality,
        timestampMs: resolved.timestampMs,
        error: resolved.error,
      });
    }

    const devices = [];
    for (const device of deviceMap.values()) {
      const devState = session?.devices?.get?.(device.id) || null;
      const qualities = deviceTagQualities.get(device.id) || [];
      const hasStaleOnly = qualities.length > 0 && qualities.every((q) => q === 'STALE');
      const state = normalizeDeviceState(devState, hasStaleOnly);
      const lastUpdatedMs = deviceLastUpdated.get(device.id) ?? null;

      devices.push({
        id: device.id,
        name: device.name || device.id,
        protocol: device.protocol || '',
        host: device.host ?? null,
        port: device.port ?? null,
        serialPath: device.serialPath ?? null,
        unitId: device.unitId ?? null,
        enabled: device.enabled !== false,
        state,
        error: String(devState?.error || ''),
        lastUpdatedMs,
      });
    }

    const scope = session?.scope || (runtimeProjectId && String(projectId) === String(runtimeProjectId)
      ? `runtime:${projectId}`
      : `ai-proj:${projectId}`);

    return {
      projectId: String(projectId),
      scope,
      sessionId: session?.id || null,
      tsMs: nowMs,
      devices,
      tags,
    };
  }

  /**
   * Poll all active/tracked projects once and emit 'frame' when live or on state transitions.
   */
  function pollNow() {
    const activeByProject = collectActiveSessionsByProject();
    const projectIds = new Set([...trackedProjectIds, ...activeByProject.keys()]);

    for (const projectId of projectIds) {
      const session = activeByProject.get(projectId) || null;

      // Preserve replicated live frames on Standby nodes while no local devices are actively polling.
      if (redundancyPolicy?.isEnabled?.() && replicatedFrames.has(projectId) && !hasLocalPollingDevice(session)) {
        continue;
      }

      // If there is no active session and an externally ingested frame exists with no comm session changes, skip overwriting it.
      if (!session && ingestedFrames.has(projectId) && !lastFingerprints.has(projectId)) {
        continue;
      }

      if (session) {
        // Real live session overrides any prior injected test frame
        ingestedFrames.delete(projectId);
        trackedProjectIds.add(projectId);
      }

      const localFrame = buildFrame(projectId, session);
      const frame = mergeWithReplicated(projectId, localFrame, session);
      const nextFp = computeStateFingerprint(frame);
      const prevFp = lastFingerprints.get(projectId);
      const isLiveSession = Boolean(session && sessionHasDesiredDevice(session));
      const stateChanged = prevFp !== undefined && prevFp !== nextFp;

      lastFrames.set(projectId, frame);
      lastFingerprints.set(projectId, nextFp);

      if (isLiveSession || stateChanged || (session && prevFp === undefined)) {
        bus.emit('frame', { projectId, frame });
      }
    }
  }

  /**
   * Start periodic observation of commManager.sessions using an unref'd timer.
   */
  function start() {
    if (started) return;
    started = true;
    commManager?.events?.on?.('update', onCommManagerUpdate);
    pollNow();
    timer = setInterval(() => {
      try {
        pollNow();
      } catch {
        // Never allow observer tick errors to crash the runtime loop.
      }
    }, effectivePollMs);
    timer.unref?.();
  }

  /**
   * Stop periodic polling.
   */
  function stop() {
    started = false;
    commManager?.events?.off?.('update', onCommManagerUpdate);
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  /**
   * Get the latest live snapshot for a project on demand.
   * Always reflects saved project devices & exact tag names even when disconnected.
   *
   * @param {string} projectId
   */
  function getLiveSnapshot(projectId) {
    const pid = String(projectId || '').trim();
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

    const session = findSessionForProject(pid);
    if (redundancyPolicy?.isEnabled?.() && replicatedFrames.has(pid) && !hasLocalPollingDevice(session)) {
      return replicatedFrames.get(pid);
    }

    if (session) {
      ingestedFrames.delete(pid);
      trackedProjectIds.add(pid);
      const frame = mergeWithReplicated(pid, buildFrame(pid, session), session);
      lastFrames.set(pid, frame);
      lastFingerprints.set(pid, computeStateFingerprint(frame));
      return frame;
    }

    if (ingestedFrames.has(pid)) {
      return ingestedFrames.get(pid);
    }

    if (replicatedFrames.has(pid)) {
      return replicatedFrames.get(pid);
    }

    const frame = mergeWithReplicated(pid, buildFrame(pid, null), null);
    lastFrames.set(pid, frame);
    return frame;
  }

  /**
   * Ingest a verified external or deterministic test frame directly into the bus.
   *
   * @param {string} projectId
   * @param {Record<string, any>} rawFrame
   */
  function ingestFrame(projectId, rawFrame) {
    const pid = String(projectId || rawFrame?.projectId || '').trim();
    if (!pid) throw new Error('ingestFrame requires a non-empty projectId.');
    const nowMs = Number.isFinite(Number(rawFrame?.tsMs)) ? Number(rawFrame.tsMs) : Date.now();
    const normalized = {
      projectId: pid,
      scope: rawFrame?.scope || `ai-proj:${pid}`,
      sessionId: rawFrame?.sessionId ?? null,
      tsMs: nowMs,
      devices: Array.isArray(rawFrame?.devices) ? rawFrame.devices.map((d) => ({
        id: d.id,
        name: d.name || d.id,
        protocol: d.protocol || '',
        host: d.host ?? null,
        port: d.port ?? null,
        serialPath: d.serialPath ?? null,
        unitId: d.unitId ?? null,
        enabled: d.enabled !== false,
        state: d.state || 'disconnected',
        error: String(d.error || ''),
        lastUpdatedMs: d.lastUpdatedMs ?? nowMs,
      })) : [],
      tags: Array.isArray(rawFrame?.tags) ? rawFrame.tags.map((t) => ({
        mappingId: t.mappingId || t.id || t.tag,
        tag: t.tag,
        deviceId: t.deviceId || '',
        deviceName: t.deviceName || t.deviceId || '',
        protocol: t.protocol || '',
        dataType: t.dataType || t.type || 'number',
        unit: t.unit || '',
        access: t.access || 'read',
        writeEnabled: Boolean(t.writeEnabled),
        writeMin: t.writeMin !== undefined ? t.writeMin : null,
        writeMax: t.writeMax !== undefined ? t.writeMax : null,
        addressDisplay: t.addressDisplay || '',
        value: t.value !== undefined ? t.value : null,
        quality: String(t.quality || 'DISCONNECTED').toUpperCase(),
        timestampMs: t.timestampMs ?? nowMs,
        error: String(t.error || ''),
      })) : [],
    };

    ingestedFrames.set(pid, normalized);
    lastFrames.set(pid, normalized);
    lastFingerprints.set(pid, computeStateFingerprint(normalized));
    bus.emit('frame', { projectId: pid, frame: normalized });
    return normalized;
  }

  /**
   * Ingest a replicated live telemetry frame from an active cluster peer.
   * Marks `source: 'replicated'` so standby side-effect modules skip duplicate processing
   * while HMI views display live values seamlessly.
   *
   * @param {string} projectId
   * @param {Record<string, any>} rawFrame
   */
  function ingestReplicatedFrame(projectId, rawFrame) {
    const pid = String(projectId || rawFrame?.projectId || '').trim();
    if (!pid) throw new Error('ingestReplicatedFrame requires a non-empty projectId.');
    const nowMs = Number.isFinite(Number(rawFrame?.tsMs)) ? Number(rawFrame.tsMs) : Date.now();
    const session = findSessionForProject(pid);

    let repDevices = replicatedDevicesByProject.get(pid);
    if (!repDevices) {
      repDevices = new Map();
      replicatedDevicesByProject.set(pid, repDevices);
    }
    let repTags = replicatedTagsByProject.get(pid);
    if (!repTags) {
      repTags = new Map();
      replicatedTagsByProject.set(pid, repTags);
    }

    if (Array.isArray(rawFrame?.devices)) {
      for (const d of rawFrame.devices) {
        if (!d?.id) continue;
        if (canPollDeviceLocally(pid, d.id, session)) continue;
        if (d.source === 'replicated' && repDevices.has(d.id)) continue;
        repDevices.set(d.id, { ...d, source: 'replicated' });
      }
    }
    if (Array.isArray(rawFrame?.tags)) {
      for (const t of rawFrame.tags) {
        if (!t?.tag) continue;
        if (t.deviceId && canPollDeviceLocally(pid, t.deviceId, session)) continue;
        if (t.source === 'replicated' && repTags.has(t.tag)) continue;
        repTags.set(t.tag, { ...t, source: 'replicated' });
      }
    }

    const localFrame = buildFrame(pid, session);
    const merged = mergeWithReplicated(pid, localFrame, session);
    const outputFrame = {
      ...(rawFrame && typeof rawFrame === 'object' ? { scope: rawFrame.scope, sessionId: rawFrame.sessionId ?? null } : {}),
      ...merged,
      projectId: pid,
      scope: merged.scope || rawFrame?.scope || `ai-proj:${pid}`,
      sessionId: merged.sessionId ?? rawFrame?.sessionId ?? null,
      tsMs: nowMs,
      source: merged.source || 'replicated',
    };

    replicatedFrames.set(pid, outputFrame);
    lastFrames.set(pid, outputFrame);
    lastFingerprints.set(pid, computeStateFingerprint(outputFrame));
    bus.emit('frame', { projectId: pid, frame: outputFrame });
    return outputFrame;
  }

  /**
   * Return the most recent telemetry frame observed or replicated for a project (or null).
   *
   * @param {string} projectId
   */
  function getLatestFrame(projectId) {
    const pid = String(projectId || '').trim();
    if (!pid) return null;
    return lastFrames.get(pid) || replicatedFrames.get(pid) || ingestedFrames.get(pid) || null;
  }

  /**
   * Emit a passive audit/governance event on the bus for decoupled subscribers (e.g. event-log).
   *
   * @param {string} projectId
   * @param {Record<string, any>} event
   */
  function emitEvent(projectId, event = {}) {
    const tsMs = Number.isFinite(Number(event?.tsMs)) ? Number(event.tsMs) : Date.now();
    const record = {
      projectId: String(projectId || event?.projectId || ''),
      tsMs,
      timestamp: new Date(tsMs).toISOString(),
      ...event,
    };
    bus.emit('audit', record);
    return record;
  }

  /**
   * List project IDs that currently have an active communication session or live ingested frame.
   *
   * @returns {string[]}
   */
  function listActiveProjectIds() {
    const active = new Set();
    for (const pid of collectActiveSessionsByProject().keys()) {
      active.add(pid);
    }
    for (const pid of ingestedFrames.keys()) {
      active.add(pid);
    }
    return [...active];
  }

  /**
   * Safely execute a real tag write by delegating to commManager ONLY when an active connected session exists.
   * Never bypasses real driver safety, write tokens, or saved mapping authorization.
   *
   * @param {{ projectId: string, mappingId: string, value: any, priority?: number, actor?: string, source?: string }} params
   */
  async function writeTag({ projectId, mappingId, value, priority, actor = 'system', source = 'tag-bus' } = {}) {
    const pid = String(projectId || '').trim();
    if (!pid) {
      throw Object.assign(new Error('projectId is required for writeTag.'), { status: 400 });
    }
    if (!mappingId) {
      throw Object.assign(new Error('mappingId is required for writeTag.'), { status: 400 });
    }

    if (redundancyPolicy?.isEnabled?.()) {
      const candidateSession = findSessionForProject(pid);
      const candidateMapping =
        candidateSession?.config?.mappings?.find((m) => m.id === mappingId || m.tag === mappingId) ||
        loadProjectCommCached(pid).mappings.find((m) => m.id === mappingId || m.tag === mappingId) ||
        null;
      const targetDeviceId = candidateMapping?.deviceId || null;
      const fencingToken = redundancyPolicy?.getFencingToken?.(pid, targetDeviceId) || null;
      let fenceRes;
      try {
        fenceRes = await redundancyPolicy.assertWriteFence({
          projectId: pid,
          deviceId: targetDeviceId,
          mappingId,
          fencingToken,
        });
      } catch (err) {
        if (err && typeof err === 'object') {
          if (!err.code) err.code = 'REDUNDANCY_WRITE_FENCED';
          if (!err.status) err.status = 409;
        }
        throw err;
      }
      if (fenceRes && fenceRes.ok === false) {
        const err = new Error(fenceRes.error || 'Write rejected by redundancy fencing policy.');
        err.code = 'REDUNDANCY_WRITE_FENCED';
        err.status = 409;
        if (fenceRes.ownerNodeId !== undefined) err.ownerNodeId = fenceRes.ownerNodeId;
        if (fenceRes.ownerBaseUrl !== undefined) err.ownerBaseUrl = fenceRes.ownerBaseUrl;
        throw err;
      }
    }

    if (commManager && typeof commManager.writeTag === 'function') {
      const res = await commManager.writeTag({ projectId: pid, mappingId, value, priority });
      emitEvent(pid, {
        category: 'WRITE',
        action: 'TAG_WRITE',
        actor,
        source,
        target: mappingId,
        detail: `Write ${mappingId} = ${JSON.stringify(value)}`,
        metadata: { mappingId, value, priority: priority ?? null, ok: true },
      });
      return res;
    }

    const session = findSessionForProject(pid);
    if (!session) {
      throw Object.assign(
        new Error('No active communication session for this project. Connect the device before writing.'),
        { status: 409, code: 'NO_ACTIVE_SESSION' }
      );
    }

    const mapping = session.config?.mappings?.find((m) => m.id === mappingId || m.tag === mappingId);
    if (!mapping) {
      throw Object.assign(
        new Error(`Tag mapping "${mappingId}" not found in active communication session.`),
        { status: 404, code: 'UNKNOWN_MAPPING' }
      );
    }

    if (mapping.enabled === false) {
      throw Object.assign(
        new Error(`Tag "${mapping.tag}" is disabled and cannot be written.`),
        { status: 400, code: 'MAPPING_DISABLED' }
      );
    }

    const writable = mapping.writeEnabled === true || mapping.access === 'write' || mapping.access === 'read-write';
    if (!writable) {
      throw Object.assign(
        new Error(`Tag "${mapping.tag}" is read-only.`),
        { status: 403, code: 'WRITE_NOT_PERMITTED' }
      );
    }

    // Enforce configured safety limits before invoking driver
    if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)))) {
      const numVal = Number(value);
      if (mapping.writeMin !== undefined && mapping.writeMin !== null && Number.isFinite(Number(mapping.writeMin)) && numVal < Number(mapping.writeMin)) {
        throw Object.assign(
          new Error(`Write value ${numVal} for "${mapping.tag}" is below safety minimum ${mapping.writeMin}.`),
          { status: 400, code: 'BELOW_WRITE_MIN' }
        );
      }
      if (mapping.writeMax !== undefined && mapping.writeMax !== null && Number.isFinite(Number(mapping.writeMax)) && numVal > Number(mapping.writeMax)) {
        throw Object.assign(
          new Error(`Write value ${numVal} for "${mapping.tag}" exceeds safety maximum ${mapping.writeMax}.`),
          { status: 400, code: 'ABOVE_WRITE_MAX' }
        );
      }
    }

    const devState = session.devices?.get?.(mapping.deviceId);
    if (!devState || !devState.desired || devState.state !== 'connected') {
      throw Object.assign(
        new Error(`Device "${devState?.device?.name || mapping.deviceId}" is not connected.`),
        { status: 409, code: 'DEVICE_NOT_CONNECTED' }
      );
    }

    const writeToken = devState.writeToken;
    if (!writeToken) {
      throw Object.assign(
        new Error(`Device "${devState.device.name}" has no active write token yet. Wait for a good poll cycle.`),
        { status: 409, code: 'WRITE_TOKEN_UNAVAILABLE' }
      );
    }

    const protocol = String(devState.device.protocol || '').toLowerCase();

    const authorize = async (device, targetMapping) => {
      const saved = loadProjectCommCached(pid);
      if (!saved.mappings.length) return;
      const storedMapping = saved.mappings.find(
        (m) => (m.id === targetMapping.id || m.tag === targetMapping.tag) && m.deviceId === device.id
      );
      if (!storedMapping) {
        // Cache may be stale after recent tag edit; refresh once before rejecting.
        authCommCache.delete(pid);
        const fresh = loadProjectCommCached(pid);
        const freshMapping = fresh.mappings.find(
          (m) => (m.id === targetMapping.id || m.tag === targetMapping.tag) && m.deviceId === device.id
        );
        if (!freshMapping) {
          throw new Error(`Tag "${targetMapping.tag}" is no longer present in saved project communication settings.`);
        }
        if (freshMapping.enabled === false) {
          throw new Error(`Tag "${targetMapping.tag}" is disabled in saved project settings.`);
        }
        const freshWritable = freshMapping.writeEnabled === true || freshMapping.access === 'write' || freshMapping.access === 'read-write';
        if (!freshWritable) {
          throw new Error(`Write access is disabled for tag "${targetMapping.tag}" in saved project settings.`);
        }
        return;
      }
      if (storedMapping.enabled === false) {
        throw new Error(`Tag "${targetMapping.tag}" is disabled in saved project settings.`);
      }
      const stillWritable = storedMapping.writeEnabled === true || storedMapping.access === 'write' || storedMapping.access === 'read-write';
      if (!stillWritable) {
        throw new Error(`Write access is disabled for tag "${targetMapping.tag}" in saved project settings.`);
      }
    };

    try {
      let result;
      if (protocol === 'siemens-s7') {
        result = await commManager.writeS7(session.id, mapping.id, value, writeToken, async () => {
          await authorize(devState.device, mapping);
        });
      } else {
        const kind =
          protocol.startsWith('modbus') ? 'modbus' :
          protocol === 'bacnet-mstp' ? 'bacnet-mstp' :
          protocol === 'dnp3-tcp' ? 'dnp3-tcp' :
          protocol === 'dnp3-serial' ? 'dnp3-serial' :
          protocol === 'ethernet-ip' ? 'ethernet-ip' :
          protocol === 'raw-tcp' ? 'raw-tcp' :
          protocol === 'ethercat' ? 'ethercat' :
          protocol === 'slmp-tcp' ? 'slmp-tcp' :
          (protocol === 'opc-ua' || protocol === 'opc-ua-native') ? 'opc-ua' :
          null;

        if (!kind) {
          throw Object.assign(
            new Error(`Direct tag write is not supported for protocol "${protocol}".`),
            { status: 400, code: 'UNSUPPORTED_WRITE_PROTOCOL' }
          );
        }

        result = await commManager.writeConfirmed(
          kind,
          session.id,
          mapping.id,
          value,
          writeToken,
          authorize,
          undefined,
          priority
        );
      }

      emitEvent(pid, {
        category: 'WRITE',
        action: 'TAG_WRITE',
        actor,
        source,
        target: mapping.tag,
        detail: `Write ${mapping.tag} = ${JSON.stringify(value)}`,
        metadata: {
          mappingId: mapping.id,
          tag: mapping.tag,
          deviceId: mapping.deviceId,
          protocol,
          value,
          priority: priority ?? null,
          verified: result?.verified ?? null,
        },
      });

      return result;
    } catch (error) {
      emitEvent(pid, {
        category: 'WRITE',
        action: 'TAG_WRITE_FAILED',
        severity: 'ERROR',
        actor,
        source,
        target: mapping.tag,
        detail: `Write failed for ${mapping.tag}: ${error?.message || error}`,
        metadata: {
          mappingId: mapping.id,
          tag: mapping.tag,
          deviceId: mapping.deviceId,
          protocol,
          value,
        },
      });
      throw error;
    }
  }

  bus.start = start;
  bus.stop = stop;
  bus.pollNow = pollNow;
  bus.getLiveSnapshot = getLiveSnapshot;
  bus.ingestFrame = ingestFrame;
  bus.ingestReplicatedFrame = ingestReplicatedFrame;
  bus.getLatestFrame = getLatestFrame;
  bus.setRedundancyPolicy = setRedundancyPolicy;
  bus.emitEvent = emitEvent;
  bus.writeTag = writeTag;
  bus.listActiveProjectIds = listActiveProjectIds;

  return bus;
}
