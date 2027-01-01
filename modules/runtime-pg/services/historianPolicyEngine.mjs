/**
 * Dynamic Historian Storage Policy Engine (`mod_historian`).
 *
 * Completely decoupled from hardcoded polling/storage intervals — supports any configured
 * `interval_ms` across the full domain range (`INTERVAL_MS_MIN`..`INTERVAL_MS_MAX`, e.g. 100ms,
 * 5s, 15m, 5hr, 1 day, 366 days).
 *
 * Evaluates all 4 storage modes (`disabled`, `periodic`, `cov_only`, `cov_with_heartbeat`)
 * and both periodic sampling strategies (`instant_snapshot`, `window_min_max_avg`),
 * resolving effective policies via `resolveEffectiveHistorianPolicy` or a caller-supplied
 * `resolvePolicyFn`.
 */

import {
  INTERVAL_MS_MAX,
  INTERVAL_MS_MIN,
  OPCUA_STATUS,
  SAMPLE_STRATEGIES,
  STORAGE_MODES,
} from '../domain/constants.mjs';
import { resolveEffectiveHistorianPolicy } from '../domain/policyResolver.mjs';

const VALID_STORAGE_MODES = new Set(STORAGE_MODES);
const VALID_SAMPLE_STRATEGIES = new Set(SAMPLE_STRATEGIES);

function buildPoliciesMap(policies) {
  const map = new Map();
  if (!policies) {
    return map;
  }

  if (policies instanceof Map) {
    for (const [key, policy] of policies.entries()) {
      if (policy && typeof policy === 'object') {
        map.set(String(key), policy);
      }
    }
    return map;
  }

  if (Array.isArray(policies)) {
    for (const policy of policies) {
      if (!policy || typeof policy !== 'object') {
        continue;
      }
      const id = policy.id ?? policy.policy_id ?? policy.policyId;
      if (id !== undefined && id !== null && String(id) !== '') {
        map.set(String(id), policy);
      }
    }
    return map;
  }

  if (typeof policies === 'object') {
    for (const [key, policy] of Object.entries(policies)) {
      if (policy && typeof policy === 'object') {
        map.set(String(key), policy);
      }
    }
  }

  return map;
}

function normalizeAssignments(assignments) {
  if (!Array.isArray(assignments)) {
    return [];
  }

  const normalized = [];
  for (const item of assignments) {
    if (!item || typeof item !== 'object') {
      continue;
    }
    const targetType = item.target_type ?? item.targetType;
    const targetId = item.target_id ?? item.targetId;
    const policyId = item.policy_id ?? item.policyId;
    if (!targetType || targetId === undefined || targetId === null || !policyId) {
      continue;
    }
    normalized.push({
      target_type: String(targetType),
      target_id: String(targetId),
      policy_id: String(policyId),
      is_active: item.is_active !== undefined ? item.is_active : item.isActive,
      enabled: item.enabled,
    });
  }
  return normalized;
}

function extractEffectivePolicy(resolved) {
  if (!resolved || typeof resolved !== 'object') {
    return null;
  }

  const rawPolicy =
    resolved.policy && typeof resolved.policy === 'object'
      ? resolved.policy
      : resolved;

  if (rawPolicy.is_active === false || rawPolicy.isActive === false || rawPolicy.enabled === false) {
    return null;
  }

  const storageMode = String(rawPolicy.storage_mode ?? rawPolicy.storageMode ?? 'disabled');
  if (!VALID_STORAGE_MODES.has(storageMode)) {
    return null;
  }

  const rawStrategy = String(
    rawPolicy.sample_strategy ?? rawPolicy.sampleStrategy ?? 'instant_snapshot',
  );
  const sampleStrategy = VALID_SAMPLE_STRATEGIES.has(rawStrategy)
    ? rawStrategy
    : 'instant_snapshot';

  const rawInterval = Number(rawPolicy.interval_ms ?? rawPolicy.intervalMs ?? 1000);
  const intervalMs =
    Number.isFinite(rawInterval) && rawInterval > 0
      ? Math.min(Math.max(Math.trunc(rawInterval), 1), INTERVAL_MS_MAX)
      : INTERVAL_MS_MIN;

  const rawDeadband = Number(rawPolicy.cov_deadband ?? rawPolicy.covDeadband ?? 0);
  const covDeadband = Number.isFinite(rawDeadband) && rawDeadband >= 0 ? rawDeadband : 0;

  const rawPolicyId = rawPolicy.id ?? rawPolicy.policy_id ?? rawPolicy.policyId ?? null;

  return {
    policyId: rawPolicyId ? String(rawPolicyId) : null,
    storageMode,
    intervalMs,
    covDeadband,
    sampleStrategy,
    matchedLevel: resolved.matchedLevel ?? null,
    matchedTargetId: resolved.matchedTargetId ?? null,
  };
}

function toNullableNumber(value) {
  if (value === null || value === undefined) return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function toNullableString(value) {
  if (value === null || value === undefined) return null;
  return String(value);
}

function hasCovChanged(state, { valueNum, valueText, statusCode }, covDeadband) {
  if (!state.hasWritten) {
    return true;
  }
  if (statusCode !== state.lastStatusCode) {
    return true;
  }
  if (valueText !== state.lastValueText) {
    return true;
  }
  if ((valueNum === null) !== (state.lastValueNum === null)) {
    return true;
  }
  if (valueNum !== null && state.lastValueNum !== null) {
    const delta = Math.abs(valueNum - state.lastValueNum);
    return covDeadband > 0 ? delta >= covDeadband : delta > 0;
  }
  return false;
}

function createWindowAccumulator({ tagId, windowStartMs, intervalMs, policyId }) {
  return {
    tagId,
    windowStartMs,
    windowEndMs: windowStartMs + intervalMs,
    intervalMs,
    policyId,
    sampleCount: 0,
    goodNumericCount: 0,
    minVal: null,
    maxVal: null,
    sumVal: 0,
    lastVal: null,
    lastValTsMs: -Infinity,
    badCount: 0,
  };
}

function accumulateIntoWindow(win, { valueNum, statusCode, sourceTsMs }) {
  win.sampleCount += 1;
  const isGood = statusCode === OPCUA_STATUS.GOOD;

  if (!isGood) {
    win.badCount += 1;
    return;
  }

  if (valueNum !== null) {
    win.goodNumericCount += 1;
    win.minVal = win.minVal === null ? valueNum : Math.min(win.minVal, valueNum);
    win.maxVal = win.maxVal === null ? valueNum : Math.max(win.maxVal, valueNum);
    win.sumVal += valueNum;
    if (sourceTsMs >= win.lastValTsMs) {
      win.lastVal = valueNum;
      win.lastValTsMs = sourceTsMs;
    }
  }
}

/**
 * Creates a policy-driven historian ingestion engine backed by a `batchHistorianWriter`.
 *
 * @param {object} options
 * @param {{ enqueueSample: Function, enqueueWindowSample: Function }} options.writer
 * @param {(ctx: { tagId: number | string, deviceId?: string | null, assetNodeIds?: string[], projectId?: string | null }) => object | null} [options.resolvePolicyFn]
 * @param {Map<string, object> | Record<string, object> | Array<object>} [options.policiesById]
 * @param {Array<object>} [options.assignments]
 */
export function createHistorianPolicyEngine({
  writer,
  resolvePolicyFn = null,
  policiesById = null,
  assignments = [],
} = {}) {
  if (
    !writer ||
    typeof writer.enqueueSample !== 'function' ||
    typeof writer.enqueueWindowSample !== 'function'
  ) {
    throw new TypeError(
      'createHistorianPolicyEngine requires a writer with enqueueSample() and enqueueWindowSample().',
    );
  }
  if (resolvePolicyFn !== null && typeof resolvePolicyFn !== 'function') {
    throw new TypeError('resolvePolicyFn must be a function when provided.');
  }

  let policyMap = buildPoliciesMap(policiesById);
  let assignmentList = normalizeAssignments(assignments);

  // Per-tag last-written state for periodic snapshot, cov_only, and cov_with_heartbeat
  const tagStates = new Map();

  // Per-tag open window accumulators for periodic + window_min_max_avg
  const openWindows = new Map();

  const stats = {
    receivedTicks: 0,
    writtenSamples: 0,
    writtenWindows: 0,
    droppedTicks: 0,
  };

  function updatePolicies(policies, nextAssignments = []) {
    policyMap = buildPoliciesMap(policies);
    assignmentList = normalizeAssignments(nextAssignments);
  }

  function resolvePolicy({ tagId, deviceId = null, assetNodeIds = [], projectId = null } = {}) {
    const rawResolved = resolvePolicyFn
      ? resolvePolicyFn({ tagId, deviceId, assetNodeIds, projectId })
      : resolveEffectiveHistorianPolicy({
          tagId: tagId !== undefined && tagId !== null ? String(tagId) : null,
          deviceId: deviceId ? String(deviceId) : null,
          assetNodeIds: Array.isArray(assetNodeIds) ? assetNodeIds.map(String) : [],
          projectId: projectId ? String(projectId) : null,
          policiesById: policyMap,
          assignments: assignmentList,
        });

    return extractEffectivePolicy(rawResolved);
  }

  function emitWindow(win) {
    if (!win || win.sampleCount <= 0) {
      return false;
    }

    writer.enqueueWindowSample({
      tagId: win.tagId,
      windowStartMs: win.windowStartMs,
      windowEndMs: win.windowEndMs,
      policyId: win.policyId,
      sampleCount: win.sampleCount,
      minVal: win.minVal,
      maxVal: win.maxVal,
      avgVal: win.goodNumericCount > 0 ? win.sumVal / win.goodNumericCount : null,
      lastVal: win.lastVal,
      badCount: win.badCount,
    });
    stats.writtenWindows += 1;
    return true;
  }

  function getOrCreateTagState(tagKey) {
    let state = tagStates.get(tagKey);
    if (!state) {
      state = {
        hasWritten: false,
        lastWrittenMs: null,
        lastValueNum: null,
        lastValueText: null,
        lastStatusCode: null,
      };
      tagStates.set(tagKey, state);
    }
    return state;
  }

  function recordSampleWrite(state, tick) {
    writer.enqueueSample({
      tagId: tick.tagId,
      sourceTsMs: tick.sourceTsMs,
      ingestedTsMs: tick.ingestedTsMs,
      valueNum: tick.valueNum,
      valueText: tick.valueText,
      statusCode: tick.statusCode,
      sourceCode: tick.sourceCode,
    });

    state.hasWritten = true;
    state.lastWrittenMs = tick.sourceTsMs;
    state.lastValueNum = tick.valueNum;
    state.lastValueText = tick.valueText;
    state.lastStatusCode = tick.statusCode;
    stats.writtenSamples += 1;
  }

  function ingestLiveTick(input) {
    if (!input || typeof input !== 'object') {
      throw new TypeError('ingestLiveTick requires a tick object.');
    }

    stats.receivedTicks += 1;

    const rawTagId = input.tagId ?? input.tag_id;
    if (rawTagId === undefined || rawTagId === null || String(rawTagId).trim() === '') {
      throw new RangeError('ingestLiveTick requires a valid tagId.');
    }
    const numericTagId = Number(rawTagId);
    const tagId = Number.isFinite(numericTagId) ? Math.trunc(numericTagId) : rawTagId;
    const tagKey = String(tagId);

    const deviceId = input.deviceId ?? input.device_id ?? null;
    const assetNodeIds = Array.isArray(input.assetNodeIds ?? input.asset_node_ids)
      ? (input.assetNodeIds ?? input.asset_node_ids)
      : [];
    const projectId = input.projectId ?? input.project_id ?? null;

    const rawSourceTs = input.sourceTsMs ?? input.source_ts_ms;
    const sourceTsMs =
      rawSourceTs === undefined || rawSourceTs === null
        ? Date.now()
        : Math.trunc(Number(rawSourceTs));
    if (!Number.isFinite(sourceTsMs)) {
      throw new RangeError(`ingestLiveTick: invalid sourceTsMs ${JSON.stringify(rawSourceTs)}`);
    }

    const rawIngestedTs = input.ingestedTsMs ?? input.ingested_ts_ms;
    const ingestedTsMs =
      rawIngestedTs === undefined || rawIngestedTs === null
        ? Date.now()
        : Math.trunc(Number(rawIngestedTs));

    const valueNum = toNullableNumber(
      input.valueNum !== undefined ? input.valueNum : input.value_num,
    );
    const valueText = toNullableString(
      input.valueText !== undefined ? input.valueText : input.value_text,
    );
    const rawStatus = input.statusCode !== undefined ? input.statusCode : input.status_code;
    const statusCode =
      rawStatus === undefined || rawStatus === null
        ? OPCUA_STATUS.GOOD
        : Math.trunc(Number(rawStatus));
    const rawSource = input.sourceCode !== undefined ? input.sourceCode : input.source_code;
    const sourceCode =
      rawSource === undefined || rawSource === null ? 1 : Math.trunc(Number(rawSource));

    const policy = resolvePolicy({ tagId, deviceId, assetNodeIds, projectId });
    if (!policy || policy.storageMode === 'disabled') {
      stats.droppedTicks += 1;
      return { accepted: false, action: 'dropped', reason: policy ? 'disabled' : 'no_policy' };
    }

    const tick = {
      tagId,
      sourceTsMs,
      ingestedTsMs,
      valueNum,
      valueText,
      statusCode,
      sourceCode,
    };

    // 1. Periodic mode
    if (policy.storageMode === 'periodic') {
      if (policy.sampleStrategy === 'window_min_max_avg') {
        const windowStartMs = Math.floor(sourceTsMs / policy.intervalMs) * policy.intervalMs;
        let current = openWindows.get(tagKey);
        let flushedWindow = false;

        if (current) {
          const sameWindow =
            current.windowStartMs === windowStartMs &&
            current.intervalMs === policy.intervalMs &&
            current.policyId === policy.policyId;

          if (!sameWindow) {
            // Flush prior window when advancing forward or when policy interval/id changed.
            if (windowStartMs > current.windowStartMs || current.intervalMs !== policy.intervalMs || current.policyId !== policy.policyId) {
              flushedWindow = emitWindow(current);
              current = createWindowAccumulator({
                tagId,
                windowStartMs,
                intervalMs: policy.intervalMs,
                policyId: policy.policyId,
              });
              openWindows.set(tagKey, current);
            } else {
              // Out-of-order tick from an already-closed earlier window: drop without corrupting active window.
              stats.droppedTicks += 1;
              return { accepted: false, action: 'dropped', reason: 'out_of_order_window_tick' };
            }
          }
        } else {
          current = createWindowAccumulator({
            tagId,
            windowStartMs,
            intervalMs: policy.intervalMs,
            policyId: policy.policyId,
          });
          openWindows.set(tagKey, current);
        }

        accumulateIntoWindow(current, tick);
        return {
          accepted: true,
          action: flushedWindow ? 'window_flushed_and_accumulated' : 'window_accumulated',
          policyId: policy.policyId,
          windowStartMs: current.windowStartMs,
          windowEndMs: current.windowEndMs,
        };
      }

      // Periodic instant_snapshot
      const state = getOrCreateTagState(tagKey);
      if (!state.hasWritten || sourceTsMs - state.lastWrittenMs >= policy.intervalMs) {
        recordSampleWrite(state, tick);
        return { accepted: true, action: 'sample_enqueued', reason: 'periodic', policyId: policy.policyId };
      }

      stats.droppedTicks += 1;
      return { accepted: false, action: 'dropped', reason: 'periodic_interval_not_elapsed' };
    }

    // 2. COV-only mode
    if (policy.storageMode === 'cov_only') {
      const state = getOrCreateTagState(tagKey);
      if (hasCovChanged(state, tick, policy.covDeadband)) {
        recordSampleWrite(state, tick);
        return { accepted: true, action: 'sample_enqueued', reason: 'cov', policyId: policy.policyId };
      }

      stats.droppedTicks += 1;
      return { accepted: false, action: 'dropped', reason: 'within_deadband' };
    }

    // 3. COV-with-heartbeat mode
    if (policy.storageMode === 'cov_with_heartbeat') {
      const state = getOrCreateTagState(tagKey);
      const covTriggered = hasCovChanged(state, tick, policy.covDeadband);
      const heartbeatTriggered =
        state.hasWritten && sourceTsMs - state.lastWrittenMs >= policy.intervalMs;

      if (covTriggered || heartbeatTriggered) {
        recordSampleWrite(state, tick);
        return {
          accepted: true,
          action: 'sample_enqueued',
          reason: covTriggered ? 'cov' : 'heartbeat',
          policyId: policy.policyId,
        };
      }

      stats.droppedTicks += 1;
      return { accepted: false, action: 'dropped', reason: 'within_deadband_and_heartbeat' };
    }

    stats.droppedTicks += 1;
    return { accepted: false, action: 'dropped', reason: 'unsupported_mode' };
  }

  /**
   * Flushes open `window_min_max_avg` accumulators to `writer.enqueueWindowSample(...)`.
   * By default flushes all currently open windows so slow windows (e.g. 5hr, 1 day)
   * can be cleanly persisted on shutdown or test trigger.
   * Pass `{ onlyExpired: true }` with a numeric `nowMs` to flush only windows where
   * `windowEndMs <= nowMs`.
   *
   * @param {number} [nowMs]
   * @param {{ onlyExpired?: boolean }} [options]
   * @returns {number} Number of windows flushed to the writer queue.
   */
  function flushOpenWindows(nowMs = undefined, { onlyExpired = false } = {}) {
    const hasNow = nowMs !== undefined && nowMs !== null && Number.isFinite(Number(nowMs));
    const checkTs = hasNow ? Math.trunc(Number(nowMs)) : null;

    let flushedCount = 0;
    for (const [tagKey, win] of openWindows.entries()) {
      if (onlyExpired && checkTs !== null && win.windowEndMs > checkTs) {
        continue;
      }
      if (emitWindow(win)) {
        flushedCount += 1;
      }
      openWindows.delete(tagKey);
    }
    return flushedCount;
  }

  function resetTagState(tagId) {
    const key = String(tagId);
    tagStates.delete(key);
    openWindows.delete(key);
  }

  function clearState() {
    tagStates.clear();
    openWindows.clear();
  }

  function getMetrics() {
    return {
      receivedTicks: stats.receivedTicks,
      writtenSamples: stats.writtenSamples,
      writtenWindows: stats.writtenWindows,
      droppedTicks: stats.droppedTicks,
      openWindows: openWindows.size,
    };
  }

  return {
    ingestLiveTick,
    updatePolicies,
    resolvePolicy,
    flushOpenWindows,
    flushWindows: flushOpenWindows,
    resetTagState,
    clearState,
    getMetrics,
  };
}
