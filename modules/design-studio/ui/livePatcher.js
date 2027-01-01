// Unified Zero-Re-Render Dirty Live Telemetry Patcher & Behavior Evaluator
// Receives SSE snapshot / delta frames, updates `store.state.liveValues`, tracks dirty tag keys,
// evaluates affected nodes ONCE via shared pure `behaviorEngine.js`, caches in `store.state.evaluatedNodes`,
// and dispatches a single requestAnimationFrame-batched update to Canvas2D, Viewport3D, and Inspector.

import { evaluateNodeState, extractRuleTagKeys } from '../domain/behaviorEngine.js';

const STALENESS_SWEEP_MS = 2500;

export function createLivePatcher(store, targets = {}) {
  const dirtyKeys = new Set();
  const dirtyNodeIds = new Set();
  let pendingFullEvaluate = false;
  let rafId = 0;
  let staleIntervalId = null;
  let disposed = false;

  const scheduleFrame = (cb) => {
    if (typeof requestAnimationFrame === 'function') {
      return requestAnimationFrame(cb);
    }
    return setTimeout(cb, 16);
  };

  const cancelFrame = (id) => {
    if (!id) return;
    if (typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(id);
    } else {
      clearTimeout(id);
    }
  };

  function collectAffectedNodeIds(dirtyTagSet, evaluateAll) {
    const scene = store.state.scene;
    const affected = new Set();
    if (!scene || !Array.isArray(scene.nodes)) return affected;

    if (evaluateAll) {
      for (const n of scene.nodes) {
        if (n?.nodeId) affected.add(n.nodeId);
      }
      return affected;
    }

    for (const nid of dirtyNodeIds) {
      affected.add(nid);
    }

    if (dirtyTagSet.size > 0) {
      for (const b of scene.bindings || []) {
        if (b?.nodeId && b?.tagKey && dirtyTagSet.has(b.tagKey)) {
          affected.add(b.nodeId);
        }
      }
      for (const rule of scene.logicRules || []) {
        if (!rule?.nodeId || rule.enabled === false) continue;
        const ruleTags = extractRuleTagKeys(rule);
        for (const tk of ruleTags) {
          if (dirtyTagSet.has(tk)) {
            affected.add(rule.nodeId);
            break;
          }
        }
      }
    }

    return affected;
  }

  function flush() {
    rafId = 0;
    if (disposed) return;

    const doFullEval = pendingFullEvaluate;
    pendingFullEvaluate = false;

    const dirtyMap = new Map();
    for (const key of dirtyKeys) {
      const entry = store.state.liveValues.get(key);
      if (entry) dirtyMap.set(key, entry);
    }
    const dirtyTagSet = new Set(dirtyKeys);
    dirtyKeys.clear();

    const affectedNodeIds = collectAffectedNodeIds(dirtyTagSet, doFullEval);
    dirtyNodeIds.clear();

    if (dirtyMap.size === 0 && affectedNodeIds.size === 0) return;

    // 1. Evaluate affected nodes ONCE using shared pure behaviorEngine
    const evaluatedMap = new Map();
    if (affectedNodeIds.size > 0 && store.state.scene) {
      const isaProfile = store.state.scene.isaProfile || 'isa101_high_perf';
      const nowMs = Date.now();
      if (!(store.state.evaluatedNodes instanceof Map)) {
        store.state.evaluatedNodes = new Map();
      }
      for (const nodeId of affectedNodeIds) {
        const node = store.getNode(nodeId);
        if (!node) continue;
        const prevState = store.state.evaluatedNodes.get(nodeId) || null;
        const evalResult = evaluateNodeState({
          node,
          bindings: store.getNodeBindings(nodeId),
          logicRules: store.getNodeLogicRules(nodeId),
          liveMap: store.state.liveValues,
          isaProfile,
          nowMs,
          prevState,
        });
        store.state.evaluatedNodes.set(nodeId, evalResult);
        evaluatedMap.set(nodeId, evalResult);
      }
    }

    // 2. Dispatch unified evaluated node state identically to 2D Canvas, 3D Viewport, and Inspector
    if (evaluatedMap.size > 0) {
      try {
        targets.canvas2d?.patchEvaluatedNodes?.(evaluatedMap);
      } catch (err) {
        console.error('[design-studio:livePatcher] canvas2d evaluated patch failed:', err);
      }
      try {
        targets.viewport3d?.patchEvaluatedNodes?.(evaluatedMap);
      } catch (err) {
        console.error('[design-studio:livePatcher] viewport3d evaluated patch failed:', err);
      }
      try {
        targets.inspector?.patchEvaluatedNodes?.(evaluatedMap);
      } catch (err) {
        console.error('[design-studio:livePatcher] inspector evaluated patch failed:', err);
      }
    }

    // 3. Keep raw tag patches dispatched for edge flow tags and inspector live readouts
    if (dirtyMap.size > 0) {
      try {
        targets.canvas2d?.patchLiveTags?.(dirtyMap);
      } catch (err) {
        console.error('[design-studio:livePatcher] canvas2d patch failed:', err);
      }
      try {
        targets.viewport3d?.patchLiveTags?.(dirtyMap);
      } catch (err) {
        console.error('[design-studio:livePatcher] viewport3d patch failed:', err);
      }
      try {
        targets.inspector?.patchLiveValues?.(dirtyMap);
      } catch (err) {
        console.error('[design-studio:livePatcher] inspector patch failed:', err);
      }
    }
  }

  function scheduleFlush() {
    if (disposed || rafId) return;
    rafId = scheduleFrame(flush);
  }

  function ingestPayload(payload, { isSnapshot = false } = {}) {
    if (disposed || !payload || typeof payload !== 'object') return;
    const tagsObj = payload.tags && typeof payload.tags === 'object' ? payload.tags : {};

    if (isSnapshot) {
      store.state.liveValues.clear();
      pendingFullEvaluate = true;
    }

    for (const [tagKey, entry] of Object.entries(tagsObj)) {
      if (!tagKey) continue;
      const normalized = {
        tagKey,
        value: entry?.value !== undefined ? entry.value : null,
        quality: String(entry?.quality || 'DISCONNECTED').toUpperCase(),
        timestampMs: entry?.timestampMs ?? payload.tsMs ?? Date.now(),
        unit: entry?.unit || '',
        dataType: entry?.dataType || '',
        deviceId: entry?.deviceId || '',
        error: entry?.error || '',
      };
      store.state.liveValues.set(tagKey, normalized);
      dirtyKeys.add(tagKey);
    }

    scheduleFlush();
  }

  function reapplyAll(nodeIds = null) {
    if (disposed) return;
    if (Array.isArray(nodeIds) && nodeIds.length > 0) {
      for (const nid of nodeIds) {
        if (nid) dirtyNodeIds.add(nid);
      }
    } else {
      pendingFullEvaluate = true;
    }
    for (const key of store.state.liveValues.keys()) {
      dirtyKeys.add(key);
    }
    scheduleFlush();
  }

  function stopStalenessSweep() {
    if (staleIntervalId !== null) {
      clearInterval(staleIntervalId);
      staleIntervalId = null;
    }
  }

  function syncStalenessSweep() {
    if (disposed) {
      stopStalenessSweep();
      return;
    }
    if (store.state.studioMode === 'live') {
      if (staleIntervalId === null) {
        staleIntervalId = setInterval(() => {
          if (disposed || store.state.studioMode !== 'live') {
            stopStalenessSweep();
            return;
          }
          if (!store.state.scene?.nodes?.length) return;
          pendingFullEvaluate = true;
          scheduleFlush();
        }, STALENESS_SWEEP_MS);
      }
    } else {
      stopStalenessSweep();
    }
  }

  const unsubStudioMode = typeof store.on === 'function'
    ? store.on('studioMode', syncStalenessSweep)
    : () => {};

  syncStalenessSweep();

  function setTargets(nextTargets) {
    Object.assign(targets, nextTargets);
  }

  function dispose() {
    disposed = true;
    stopStalenessSweep();
    try {
      unsubStudioMode();
    } catch {
      // ignore cleanup error
    }
    if (rafId) {
      cancelFrame(rafId);
      rafId = 0;
    }
    dirtyKeys.clear();
    dirtyNodeIds.clear();
  }

  return {
    ingestSnapshot(payload) {
      ingestPayload(payload, { isSnapshot: true });
    },
    ingestDelta(payload) {
      ingestPayload(payload, { isSnapshot: false });
    },
    reapplyAll,
    forceRepatchAll: reapplyAll,
    setTargets,
    dispose,
  };
}

/**
 * Format a live telemetry value cleanly for compact industrial KPI badges.
 *
 * @param {any} entry
 * @returns {string}
 */
export function formatTelemetryValue(entry) {
  if (!entry || entry.value === null || entry.value === undefined) return '—';
  const v = entry.value;
  let str;
  if (typeof v === 'boolean') {
    str = v ? 'RUN / ON' : 'STOP / OFF';
  } else if (typeof v === 'number') {
    str = Math.abs(v) >= 1000
      ? v.toFixed(0)
      : Math.abs(v) >= 10
        ? v.toFixed(1)
        : v.toFixed(2);
  } else {
    str = String(v);
  }
  return entry.unit ? `${str} ${entry.unit}` : str;
}

/**
 * Evaluate boolean/numeric truthiness for SCADA status tags.
 */
export function isTagTruthy(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) && value !== 0;
  if (typeof value === 'string') {
    const s = value.trim().toLowerCase();
    return s === 'true' || s === '1' || s === 'on' || s === 'run' || s === 'running' || s === 'open' || s === 'active';
  }
  return false;
}
