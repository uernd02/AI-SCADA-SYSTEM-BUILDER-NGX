// Pure Shared Dynamic Zone, Hybrid Main View, ERD Inter-Zone Link, and ISA-18.2 Alarm Rollup Engine.
// STRICTLY PURE .js ESM: shared directly by BOTH Node.js backend AND Browser UI (2D Canvas & 3D Viewport).
// Zero Node imports, zero DOM, zero DB, zero dynamic code execution (eval/new Function).

import {
  DEFAULT_STALE_AFTER_MS,
  classifyLiveQuality,
  evaluateNodeState,
  extractRuleTagKeys,
} from './behaviorEngine.js';

export const MAIN_VIEW_MODES = Object.freeze(['cards', 'components']);
export const MAIN_VIEW_MODE_SET = Object.freeze(new Set(MAIN_VIEW_MODES));

export const ALARM_SEVERITIES = Object.freeze(['critical', 'high', 'medium', 'low']);
export const ALARM_SEVERITY_SET = Object.freeze(new Set(ALARM_SEVERITIES));

export const MAX_ZONES_PER_SCENE = 64;
export const MAX_CARD_KPIS = 12;

export const DEFAULT_ZONE_CARD_WIDTH = 300;
export const DEFAULT_ZONE_CARD_HEIGHT = 210;

const SEVERITY_RANK = Object.freeze({
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
});

const EDGE_MEDIUM_SET = Object.freeze(
  new Set(['fluid', 'power', 'air', 'steam', 'gas', 'signal'])
);

const DANGEROUS_KEYS = Object.freeze(new Set(['__proto__', 'constructor', 'prototype']));

function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function asTrimmedString(val) {
  return typeof val === 'string' ? val.trim() : '';
}

function asFiniteNumber(val) {
  if (val === null || val === undefined || val === '' || typeof val === 'boolean') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

/**
 * Recursively clone plain objects/arrays while stripping prototype-pollution keys.
 * Prevents untrusted JSON payloads from mutating Object.prototype.
 */
function stripDangerousKeys(value, depth = 0) {
  if (depth > 8 || value === null || value === undefined) return value;
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((item) => stripDangerousKeys(item, depth + 1));
  }
  const clean = {};
  for (const key of Object.keys(value)) {
    if (DANGEROUS_KEYS.has(key)) continue;
    clean[key] = stripDangerousKeys(value[key], depth + 1);
  }
  return clean;
}

function hasDangerousOwnKey(obj) {
  if (!isPlainObject(obj)) return false;
  for (const key of Object.keys(obj)) {
    if (DANGEROUS_KEYS.has(key)) return true;
  }
  return false;
}

function lookupLiveEntry(liveMap, tagKey) {
  if (!tagKey || !liveMap) return null;
  if (liveMap instanceof Map) {
    return liveMap.get(tagKey) || null;
  }
  if (typeof liveMap === 'object' && Object.prototype.hasOwnProperty.call(liveMap, tagKey)) {
    return liveMap[tagKey] || null;
  }
  return null;
}

function isAlarmKeyAcked(ackedAlarmKeys, candidates) {
  if (!ackedAlarmKeys) return false;
  for (const key of candidates) {
    if (!key) continue;
    if (ackedAlarmKeys instanceof Set) {
      if (ackedAlarmKeys.has(key)) return true;
    } else if (ackedAlarmKeys instanceof Map) {
      if (ackedAlarmKeys.has(key) && Boolean(ackedAlarmKeys.get(key))) return true;
    } else if (Array.isArray(ackedAlarmKeys)) {
      if (ackedAlarmKeys.includes(key)) return true;
    } else if (typeof ackedAlarmKeys === 'object' && Object.prototype.hasOwnProperty.call(ackedAlarmKeys, key)) {
      if (ackedAlarmKeys[key]) return true;
    }
  }
  return false;
}

function normalizeSeverity(raw) {
  const s = asTrimmedString(raw).toLowerCase();
  return ALARM_SEVERITY_SET.has(s) ? s : 'high';
}

function slugifyZoneKey(rawName, fallbackIndex = 0) {
  const cleaned = asTrimmedString(rawName)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || `zone-${fallbackIndex + 1}`;
}

function normalizeVec3(raw, fallback) {
  if (Array.isArray(raw) && raw.length === 3) {
    const nums = raw.map((v) => asFiniteNumber(v));
    if (nums.every((n) => n !== null)) return nums;
  }
  if (isPlainObject(raw)) {
    const x = asFiniteNumber(raw.x);
    const y = asFiniteNumber(raw.y);
    const z = asFiniteNumber(raw.z);
    if (x !== null && y !== null && z !== null) return [x, y, z];
  }
  return [...fallback];
}

// ---------------------------------------------------------------------------
// 1. Auto-Layout Generator (2D Main View Cards + 3D Campus Grid)
// ---------------------------------------------------------------------------

/**
 * Compute clean non-overlapping centered grid positions for draggable Zone Cards
 * inside `targetWidth × targetHeight` (default 1920 × 1080, 300 × 210 cards).
 *
 * @param {Array<{ zoneId?: string, zoneKey?: string }>} zones
 * @param {number} [targetWidth=1920]
 * @param {number} [targetHeight=1080]
 * @returns {Array<{ zoneId: string | null, zoneKey: string | null, x: number, y: number, width: number, height: number, col: number, row: number }>}
 */
export function computeDefaultZoneCardPositions(zones, targetWidth = 1920, targetHeight = 1080) {
  const list = Array.isArray(zones) ? zones : [];
  const count = list.length;
  if (count === 0) return [];

  const safeW = asFiniteNumber(targetWidth) && targetWidth > 0 ? targetWidth : 1920;
  const safeH = asFiniteNumber(targetHeight) && targetHeight > 0 ? targetHeight : 1080;

  const cardW = DEFAULT_ZONE_CARD_WIDTH;
  const cardH = DEFAULT_ZONE_CARD_HEIGHT;
  const gapX = 36;
  const gapY = 32;

  // Choose balanced column count that fits inside targetWidth while staying close to 16:9 aspect
  const maxColsFit = Math.max(1, Math.floor((safeW - 80 + gapX) / (cardW + gapX)));
  const idealCols = Math.ceil(Math.sqrt(count * (safeW / Math.max(1, safeH)) * 0.85));
  const cols = Math.max(1, Math.min(count, maxColsFit, Math.max(1, idealCols)));
  const rows = Math.ceil(count / cols);

  const gridW = cols * cardW + (cols - 1) * gapX;
  const gridH = rows * cardH + (rows - 1) * gapY;
  const startX = Math.max(40, Math.round((safeW - gridW) / 2));
  const startY = Math.max(40, Math.round((safeH - gridH) / 2));

  return list.map((zone, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    return {
      zoneId: zone?.zoneId ?? zone?.id ?? null,
      zoneKey: zone?.zoneKey ?? null,
      x: startX + col * (cardW + gapX),
      y: startY + row * (cardH + gapY),
      width: cardW,
      height: cardH,
      col,
      row,
    };
  });
}

/**
 * Compute non-overlapping 3D campus grid transforms for zones on the Main View.
 * Preserves Y=0 floor plane so zone footprints never stack on top of each other.
 *
 * @param {Array<{ zoneId?: string, zoneKey?: string }>} zones
 * @param {{ spacingX?: number, spacingZ?: number }} [options]
 */
export function computeDefaultZoneTransforms3d(zones, { spacingX = 18, spacingZ = 16 } = {}) {
  const list = Array.isArray(zones) ? zones : [];
  const count = list.length;
  if (count === 0) return [];

  const cols = Math.max(1, Math.ceil(Math.sqrt(count)));
  const rows = Math.ceil(count / cols);
  const totalW = (cols - 1) * spacingX;
  const totalD = (rows - 1) * spacingZ;

  return list.map((zone, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const x = Math.round((col * spacingX - totalW / 2) * 100) / 100;
    const z = Math.round((row * spacingZ - totalD / 2) * 100) / 100;
    return {
      zoneId: zone?.zoneId ?? zone?.id ?? null,
      zoneKey: zone?.zoneKey ?? null,
      position: [x, 0, z],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
    };
  });
}

// ---------------------------------------------------------------------------
// 2. Local (0, 0) Origin Projection (non-mutating view projection for sub-pages)
// ---------------------------------------------------------------------------

/**
 * Shift a zone's 2D nodes to a comfortable (80, 80) local origin and 3D nodes
 * to a (0, y, 0) XZ origin for individual zone page authoring.
 * NEVER mutates input nodes, edges, or stored coordinates.
 *
 * @param {Array<Record<string, any>>} nodes
 * @param {Array<Record<string, any>>} [edges=[]]
 * @returns {{
 *   nodes: Array<Record<string, any>>,
 *   edges: Array<Record<string, any>>,
 *   offset2d: { dx: number, dy: number },
 *   offset3d: { dx: number, dz: number },
 *   bounds2d: { minX: number, minY: number, maxX: number, maxY: number } | null,
 *   bounds3d: { minX: number, minZ: number, maxX: number, maxZ: number } | null,
 * }}
 */
export function projectZoneNodesToLocalOrigin(nodes, edges = []) {
  const nodeList = Array.isArray(nodes) ? nodes : [];
  const edgeList = Array.isArray(edges) ? edges : [];

  if (nodeList.length === 0) {
    return {
      nodes: [],
      edges: edgeList.map((e) => ({ ...e })),
      offset2d: { dx: 0, dy: 0 },
      offset3d: { dx: 0, dz: 0 },
      bounds2d: null,
      bounds3d: null,
    };
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let has2d = false;

  let minX3 = Infinity;
  let minZ3 = Infinity;
  let maxX3 = -Infinity;
  let maxZ3 = -Infinity;
  let has3d = false;

  for (const n of nodeList) {
    if (!n || typeof n !== 'object') continue;
    const p2 = n.pos2d;
    if (isPlainObject(p2)) {
      const x = asFiniteNumber(p2.x);
      const y = asFiniteNumber(p2.y);
      const w = asFiniteNumber(p2.width) ?? 0;
      const h = asFiniteNumber(p2.height) ?? 0;
      if (x !== null && y !== null) {
        has2d = true;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x + w > maxX) maxX = x + w;
        if (y + h > maxY) maxY = y + h;
      }
    }

    const pos3 = n.transform3d?.position;
    if (Array.isArray(pos3) && pos3.length >= 3) {
      const x3 = asFiniteNumber(pos3[0]);
      const z3 = asFiniteNumber(pos3[2]);
      if (x3 !== null && z3 !== null) {
        has3d = true;
        if (x3 < minX3) minX3 = x3;
        if (z3 < minZ3) minZ3 = z3;
        if (x3 > maxX3) maxX3 = x3;
        if (z3 > maxZ3) maxZ3 = z3;
      }
    }
  }

  const dx = has2d ? 80 - minX : 0;
  const dy = has2d ? 80 - minY : 0;
  const dx3 = has3d ? -minX3 : 0;
  const dz3 = has3d ? -minZ3 : 0;

  const projectedNodes = nodeList.map((n) => {
    const next = { ...n };
    if (isPlainObject(n.pos2d)) {
      const x = asFiniteNumber(n.pos2d.x) ?? 0;
      const y = asFiniteNumber(n.pos2d.y) ?? 0;
      next.pos2d = {
        ...n.pos2d,
        x: x + dx,
        y: y + dy,
      };
    }
    if (isPlainObject(n.transform3d)) {
      const pos = Array.isArray(n.transform3d.position) ? n.transform3d.position : [0, 0, 0];
      const x3 = asFiniteNumber(pos[0]) ?? 0;
      const y3 = asFiniteNumber(pos[1]) ?? 0;
      const z3 = asFiniteNumber(pos[2]) ?? 0;
      next.transform3d = {
        ...n.transform3d,
        position: [x3 + dx3, y3, z3 + dz3],
        ...(Array.isArray(n.transform3d.rotation) ? { rotation: [...n.transform3d.rotation] } : {}),
        ...(Array.isArray(n.transform3d.scale) ? { scale: [...n.transform3d.scale] } : {}),
      };
    }
    return next;
  });

  const projectedEdges = edgeList.map((e) => {
    const next = { ...e };
    if (Array.isArray(e?.waypoints2d)) {
      next.waypoints2d = e.waypoints2d.map((pt) => {
        if (Array.isArray(pt) && pt.length >= 2) {
          return [(asFiniteNumber(pt[0]) ?? 0) + dx, (asFiniteNumber(pt[1]) ?? 0) + dy];
        }
        if (isPlainObject(pt)) {
          return { ...pt, x: (asFiniteNumber(pt.x) ?? 0) + dx, y: (asFiniteNumber(pt.y) ?? 0) + dy };
        }
        return pt;
      });
    }
    if (Array.isArray(e?.waypoints3d)) {
      next.waypoints3d = e.waypoints3d.map((pt) => {
        if (Array.isArray(pt) && pt.length >= 3) {
          return [
            (asFiniteNumber(pt[0]) ?? 0) + dx3,
            asFiniteNumber(pt[1]) ?? 0,
            (asFiniteNumber(pt[2]) ?? 0) + dz3,
          ];
        }
        if (isPlainObject(pt)) {
          return {
            ...pt,
            x: (asFiniteNumber(pt.x) ?? 0) + dx3,
            y: asFiniteNumber(pt.y) ?? 0,
            z: (asFiniteNumber(pt.z) ?? 0) + dz3,
          };
        }
        return pt;
      });
    }
    return next;
  });

  return {
    nodes: projectedNodes,
    edges: projectedEdges,
    offset2d: { dx, dy },
    offset3d: { dx: dx3, dz: dz3 },
    bounds2d: has2d ? { minX, minY, maxX, maxY } : null,
    bounds3d: has3d ? { minX: minX3, minZ: minZ3, maxX: maxX3, maxZ: maxZ3 } : null,
  };
}

// ---------------------------------------------------------------------------
// 3. ISA-18.2 / EEMUA 201 Alarm Rollup Engine (3-Valued OT Safety)
// ---------------------------------------------------------------------------

/**
 * Evaluate all bindings, logic rules, and live tag qualities inside a zone.
 * Enforces strict 3-valued safety: missing/BAD values NEVER coerce to 0/false,
 * STALE values are counted separately, and unacknowledged alarms blink until
 * acknowledged (ISA-18.2 anti-fatigue rule).
 *
 * @param {{
 *   zone?: Record<string, any>,
 *   zoneNodes?: Array<Record<string, any>>,
 *   bindings?: Array<Record<string, any>>,
 *   logicRules?: Array<Record<string, any>>,
 *   liveMap?: Map<string, any> | Record<string, any> | null,
 *   ackedAlarmKeys?: Set<string> | Map<string, any> | Array<string> | Record<string, any> | null,
 *   nowMs?: number,
 *   staleAfterMs?: number,
 * }} [params]
 */
export function computeZoneAlarmRollup({
  zone = {},
  zoneNodes = [],
  bindings = [],
  logicRules = [],
  liveMap = null,
  ackedAlarmKeys = null,
  nowMs = Date.now(),
  staleAfterMs = DEFAULT_STALE_AFTER_MS,
} = {}) {
  const effectiveNow = asFiniteNumber(nowMs) ?? Date.now();
  const effectiveStale = asFiniteNumber(staleAfterMs) && staleAfterMs > 0
    ? staleAfterMs
    : DEFAULT_STALE_AFTER_MS;

  const nodeList = Array.isArray(zoneNodes) ? zoneNodes : [];
  const nodeIds = new Set(
    nodeList.map((n) => asTrimmedString(n?.nodeId ?? n?.id)).filter(Boolean)
  );

  // Filter bindings/rules to those owned by this zone's nodes (if zoneNodes provided)
  const zoneBindings = (Array.isArray(bindings) ? bindings : []).filter((b) => {
    if (!b) return false;
    const nid = asTrimmedString(b.nodeId ?? b.node_id);
    return nodeIds.size === 0 ? false : nodeIds.has(nid);
  });

  const zoneRules = (Array.isArray(logicRules) ? logicRules : []).filter((r) => {
    if (!r || r.enabled === false) return false;
    const nid = asTrimmedString(r.nodeId ?? r.node_id);
    return nodeIds.size === 0 ? false : nodeIds.has(nid);
  });

  const bindingsByNode = new Map();
  const bindingsById = new Map();
  for (const b of zoneBindings) {
    const nid = asTrimmedString(b.nodeId ?? b.node_id);
    if (!bindingsByNode.has(nid)) bindingsByNode.set(nid, []);
    bindingsByNode.get(nid).push(b);
    const bid = asTrimmedString(b.bindingId ?? b.binding_id);
    if (bid) bindingsById.set(bid, b);
  }

  const rulesByNode = new Map();
  const rulesById = new Map();
  for (const r of zoneRules) {
    const nid = asTrimmedString(r.nodeId ?? r.node_id);
    if (!rulesByNode.has(nid)) rulesByNode.set(nid, []);
    rulesByNode.get(nid).push(r);
    const rid = asTrimmedString(r.ruleId ?? r.rule_id ?? r.id);
    if (rid) rulesById.set(rid, r);
  }

  // Track unique tags in BAD / STALE quality so one faulty tag does not inflate counts across bindings
  const badTags = new Set();
  const staleTags = new Set();

  const inspectTagQuality = (tagKey) => {
    const cleanKey = asTrimmedString(tagKey);
    if (!cleanKey) return;
    const entry = lookupLiveEntry(liveMap, cleanKey);
    const q = classifyLiveQuality(entry, effectiveNow, effectiveStale);
    if (q === 'BAD') badTags.add(cleanKey);
    else if (q === 'STALE') staleTags.add(cleanKey);
  };

  for (const b of zoneBindings) {
    inspectTagQuality(b.tagKey ?? b.tag_key);
  }
  for (const r of zoneRules) {
    const ruleTags = extractRuleTagKeys(r);
    for (const tk of ruleTags) inspectTagQuality(tk);
  }

  let criticalCount = 0;
  let highCount = 0;
  let mediumCount = 0;
  let lowCount = 0;
  let ackedCount = 0;
  let unackedCount = 0;
  let highestSeverity = null;
  let highestRank = 0;

  const activeAlarms = [];
  const seenAlarmKeys = new Set();

  const recordAlarm = ({ alarmKey, altKeys = [], nodeId, tagKey = '', severity, message, source }) => {
    const key = asTrimmedString(alarmKey);
    if (!key || seenAlarmKeys.has(key)) return;
    seenAlarmKeys.add(key);

    const sev = normalizeSeverity(severity);
    const rank = SEVERITY_RANK[sev] || 0;
    if (rank > highestRank) {
      highestRank = rank;
      highestSeverity = sev;
    }

    if (sev === 'critical') criticalCount += 1;
    else if (sev === 'high') highCount += 1;
    else if (sev === 'medium') mediumCount += 1;
    else lowCount += 1;

    const acked = isAlarmKeyAcked(ackedAlarmKeys, [key, ...altKeys]);
    if (acked) ackedCount += 1;
    else unackedCount += 1;

    activeAlarms.push({
      alarmKey: key,
      nodeId,
      tagKey: asTrimmedString(tagKey),
      severity: sev,
      message: asTrimmedString(message) || 'Active Alarm',
      acked,
      source: asTrimmedString(source),
    });
  };

  const zoneId = asTrimmedString(zone?.zoneId ?? zone?.id);

  // Evaluate each node using the shared pure 3-valued behaviorEngine
  for (const node of nodeList) {
    const nodeId = asTrimmedString(node?.nodeId ?? node?.id);
    if (!nodeId) continue;

    const nBindings = bindingsByNode.get(nodeId) || [];
    const nRules = rulesByNode.get(nodeId) || [];
    if (nBindings.length === 0 && nRules.length === 0) continue;

    const evaluated = evaluateNodeState({
      node,
      bindings: nBindings,
      logicRules: nRules,
      liveMap,
      nowMs: effectiveNow,
      staleAfterMs: effectiveStale,
    });

    for (const alarm of evaluated.activeAlarms || []) {
      const source = asTrimmedString(alarm.source);
      const binding = bindingsById.get(source);
      const tagKey = binding ? asTrimmedString(binding.tagKey ?? binding.tag_key) : '';
      const alarmKey = `${nodeId}:${alarm.id}`;
      const altKeys = [alarm.id, source];
      if (tagKey) altKeys.push(`${nodeId}:${tagKey}`, tagKey);
      if (zoneId) altKeys.push(`${zoneId}:${alarmKey}`);

      recordAlarm({
        alarmKey,
        altKeys,
        nodeId,
        tagKey,
        severity: alarm.severity,
        message: alarm.message,
        source,
      });
    }

    // Also honor simplified rule metadata flag `activeAlarm: true` if a caller supplies pre-evaluated rules
    for (const rule of nRules) {
      if (rule?.activeAlarm === true) {
        const rid = asTrimmedString(rule.ruleId ?? rule.rule_id ?? rule.id) || 'rule';
        const alarmKey = `${nodeId}:${rid}:alarm`;
        recordAlarm({
          alarmKey,
          altKeys: [rid, `${nodeId}:${rid}`],
          nodeId,
          tagKey: asTrimmedString(rule.tagKey),
          severity: rule.severity || 'high',
          message: rule.message || rule.name || 'Active Rule Alarm',
          source: rid,
        });
      }
    }
  }

  const totalActive = activeAlarms.length;
  const badQualityCount = badTags.size;
  const staleCount = staleTags.size;
  const hasUnackedAlarm = unackedCount > 0;

  let blinkState = 'none';
  if (hasUnackedAlarm) blinkState = 'blink';
  else if (ackedCount > 0) blinkState = 'solid';

  // ISA-101 / ISA-18.2 redundant shape + text label for color-blind accessibility
  let colorBlindLabel = 'OK';
  if (criticalCount > 0) colorBlindLabel = `▲ CRIT: ${criticalCount}`;
  else if (highCount > 0) colorBlindLabel = `◆ HIGH: ${highCount}`;
  else if (mediumCount > 0) colorBlindLabel = `● MED: ${mediumCount}`;
  else if (lowCount > 0) colorBlindLabel = `▼ LOW: ${lowCount}`;
  else if (staleCount > 0) colorBlindLabel = `● STALE: ${staleCount}`;
  else if (badQualityCount > 0) colorBlindLabel = `■ BAD: ${badQualityCount}`;

  return {
    zoneId: zoneId || null,
    totalActive,
    unackedCount,
    ackedCount,
    hasUnackedAlarm,
    criticalCount,
    highCount,
    mediumCount,
    lowCount,
    badQualityCount,
    staleCount,
    badTags: [...badTags],
    staleTags: [...staleTags],
    highestSeverity,
    blinkState,
    colorBlindLabel,
    activeAlarms,
  };
}

// ---------------------------------------------------------------------------
// 4. Dynamic Zone Card KPI Evaluator (Zero Hardcoded KPIs!)
// ---------------------------------------------------------------------------

function formatGoodKpiValue(value, unit, decimals) {
  let core;
  if (typeof value === 'boolean') {
    core = value ? 'ON' : 'OFF';
  } else if (typeof value === 'number' && Number.isFinite(value)) {
    const dec = Number.isInteger(decimals) && decimals >= 0 && decimals <= 6
      ? decimals
      : (Math.abs(value) >= 100 ? 1 : 2);
    core = Number.isInteger(decimals) && decimals >= 0 && decimals <= 6
      ? value.toFixed(dec)
      : String(Math.round(value * (10 ** dec)) / (10 ** dec));
  } else if (typeof value === 'string') {
    const numeric = asFiniteNumber(value);
    if (numeric !== null && value.trim() !== '') {
      const dec = Number.isInteger(decimals) && decimals >= 0 && decimals <= 6
        ? decimals
        : (Math.abs(numeric) >= 100 ? 1 : 2);
      core = Number.isInteger(decimals) && decimals >= 0 && decimals <= 6
        ? numeric.toFixed(dec)
        : String(Math.round(numeric * (10 ** dec)) / (10 ** dec));
    } else {
      core = value.trim();
    }
  } else {
    return null;
  }
  const cleanUnit = asTrimmedString(unit);
  return cleanUnit ? `${core} ${cleanUnit}` : core;
}

/**
 * Evaluate dynamic KPI definitions from `cardConfig.kpis[]` against live telemetry.
 * Strictly refuses to coerce missing/BAD/null/NaN values to 0.
 *
 * @param {{
 *   cardConfig?: Record<string, any> | null,
 *   liveMap?: Map<string, any> | Record<string, any> | null,
 *   nowMs?: number,
 *   staleAfterMs?: number,
 * }} [params]
 */
export function evaluateZoneCardKpis({
  cardConfig = {},
  liveMap = null,
  nowMs = Date.now(),
  staleAfterMs = DEFAULT_STALE_AFTER_MS,
} = {}) {
  const effectiveNow = asFiniteNumber(nowMs) ?? Date.now();
  const effectiveStale = asFiniteNumber(staleAfterMs) && staleAfterMs > 0
    ? staleAfterMs
    : DEFAULT_STALE_AFTER_MS;

  const rawKpis = Array.isArray(cardConfig?.kpis) ? cardConfig.kpis.slice(0, MAX_CARD_KPIS) : [];

  return rawKpis.map((kpi, idx) => {
    const id = asTrimmedString(kpi?.id) || `kpi_${idx + 1}`;
    const label = asTrimmedString(kpi?.label) || asTrimmedString(kpi?.tagKey) || `KPI ${idx + 1}`;
    const tagKey = asTrimmedString(kpi?.tagKey);
    const unit = asTrimmedString(kpi?.unit);
    const group = asTrimmedString(kpi?.group);
    const decimals = Number.isInteger(Number(kpi?.decimals)) && kpi?.decimals !== null && kpi?.decimals !== ''
      ? Math.max(0, Math.min(6, Number(kpi.decimals)))
      : null;

    if (!tagKey) {
      return { id, label, tagKey: '', unit, decimals, group, value: null, quality: 'BAD', formatted: '--- BAD' };
    }

    const entry = lookupLiveEntry(liveMap, tagKey);
    const quality = classifyLiveQuality(entry, effectiveNow, effectiveStale);

    if (quality === 'BAD') {
      return { id, label, tagKey, unit, decimals, group, value: null, quality: 'BAD', formatted: '--- BAD' };
    }
    if (quality === 'STALE') {
      return { id, label, tagKey, unit, decimals, group, value: null, quality: 'STALE', formatted: '--- STALE' };
    }

    const formatted = formatGoodKpiValue(entry.value, unit || entry.unit || '', decimals);
    if (formatted === null) {
      return { id, label, tagKey, unit, decimals, group, value: null, quality: 'BAD', formatted: '--- BAD' };
    }

    return {
      id,
      label,
      tagKey,
      unit: unit || asTrimmedString(entry.unit),
      decimals,
      group,
      value: entry.value,
      quality: 'GOOD',
      formatted,
    };
  });
}

// ---------------------------------------------------------------------------
// 5. ERD-Style Inter-Zone Link Resolver (topology-derived + explicit links)
// ---------------------------------------------------------------------------

/**
 * Derive inter-zone utility trunks automatically wherever a `scene_edges` record
 * connects a node in Zone A to a node in Zone B (A !== B), grouped by
 * `(fromZoneId, toZoneId, medium)` with count, merged cleanly with explicit
 * `zone_interlinks`. Never depends on visual card coordinates so dragging/reordering
 * zones on the Main View never breaks links.
 *
 * @param {{
 *   zones?: Array<Record<string, any>>,
 *   nodes?: Array<Record<string, any>>,
 *   edges?: Array<Record<string, any>>,
 *   explicitInterlinks?: Array<Record<string, any>>,
 * }} [params]
 */
export function deriveInterZoneLinks({
  zones = [],
  nodes = [],
  edges = [],
  explicitInterlinks = [],
} = {}) {
  const zoneList = Array.isArray(zones) ? zones : [];
  const nodeList = Array.isArray(nodes) ? nodes : [];
  const edgeList = Array.isArray(edges) ? edges : [];
  const explicitList = Array.isArray(explicitInterlinks) ? explicitInterlinks : [];

  const zoneById = new Map();
  const zoneIdByLayerId = new Map();
  for (const z of zoneList) {
    const zid = asTrimmedString(z?.zoneId ?? z?.id);
    if (!zid) continue;
    zoneById.set(zid, z);
    const lid = asTrimmedString(z?.layerId ?? z?.layer_id);
    if (lid) zoneIdByLayerId.set(lid, zid);
  }

  const zoneIdByNodeId = new Map();
  for (const n of nodeList) {
    const nid = asTrimmedString(n?.nodeId ?? n?.id);
    if (!nid) continue;
    const directZoneId = asTrimmedString(n?.zoneId ?? n?.zone_id);
    if (directZoneId && zoneById.has(directZoneId)) {
      zoneIdByNodeId.set(nid, directZoneId);
      continue;
    }
    const lid = asTrimmedString(n?.layerId ?? n?.layer_id);
    if (lid && zoneIdByLayerId.has(lid)) {
      zoneIdByNodeId.set(nid, zoneIdByLayerId.get(lid));
    }
  }

  const trunkMap = new Map();
  for (const edge of edgeList) {
    if (!edge) continue;
    const fromNodeId = asTrimmedString(edge.fromNodeId ?? edge.from_node_id);
    const toNodeId = asTrimmedString(edge.toNodeId ?? edge.to_node_id);
    const fromZoneId = zoneIdByNodeId.get(fromNodeId);
    const toZoneId = zoneIdByNodeId.get(toNodeId);
    if (!fromZoneId || !toZoneId || fromZoneId === toZoneId) continue;

    const rawMedium = asTrimmedString(edge.medium || 'fluid').toLowerCase();
    const medium = EDGE_MEDIUM_SET.has(rawMedium) ? rawMedium : 'fluid';
    const key = `${fromZoneId}|${toZoneId}|${medium}`;

    let entry = trunkMap.get(key);
    if (!entry) {
      entry = {
        linkId: `derived:${fromZoneId}:${toZoneId}:${medium}`,
        fromZoneId,
        toZoneId,
        medium,
        label: '',
        count: 0,
        edgeIds: [],
        derived: true,
        explicit: false,
      };
      trunkMap.set(key, entry);
    }
    entry.count += 1;
    const eid = asTrimmedString(edge.edgeId ?? edge.edge_id);
    if (eid) entry.edgeIds.push(eid);
  }

  for (const link of explicitList) {
    if (!link) continue;
    const fromZoneId = asTrimmedString(link.fromZoneId ?? link.from_zone_id);
    const toZoneId = asTrimmedString(link.toZoneId ?? link.to_zone_id);
    if (!fromZoneId || !toZoneId || fromZoneId === toZoneId) continue;
    if (zoneById.size > 0 && (!zoneById.has(fromZoneId) || !zoneById.has(toZoneId))) continue;

    const rawMedium = asTrimmedString(link.medium || 'fluid').toLowerCase();
    const medium = EDGE_MEDIUM_SET.has(rawMedium) ? rawMedium : 'fluid';
    const key = `${fromZoneId}|${toZoneId}|${medium}`;
    const existing = trunkMap.get(key);
    const explicitId = asTrimmedString(link.linkId ?? link.link_id) || `explicit:${fromZoneId}:${toZoneId}:${medium}`;

    if (existing) {
      existing.linkId = explicitId;
      existing.label = asTrimmedString(link.label) || existing.label;
      existing.explicit = true;
    } else {
      trunkMap.set(key, {
        linkId: explicitId,
        fromZoneId,
        toZoneId,
        medium,
        label: asTrimmedString(link.label),
        count: 0,
        edgeIds: [],
        derived: false,
        explicit: true,
      });
    }
  }

  return [...trunkMap.values()];
}

// ---------------------------------------------------------------------------
// 6. Pure Input Validators (strict bounds + prototype-pollution defense)
// ---------------------------------------------------------------------------

function normalizeCardConfig(raw, errors) {
  if (raw === undefined || raw === null) return { kpis: [] };
  if (!isPlainObject(raw)) {
    errors.push({ field: 'cardConfig', code: 'INVALID_CARD_CONFIG', message: 'cardConfig must be a plain object.' });
    return { kpis: [] };
  }
  const clean = stripDangerousKeys(raw);
  const kpis = [];
  if (clean.kpis !== undefined) {
    if (!Array.isArray(clean.kpis)) {
      errors.push({ field: 'cardConfig.kpis', code: 'INVALID_CARD_KPIS', message: 'cardConfig.kpis must be an array.' });
    } else if (clean.kpis.length > MAX_CARD_KPIS) {
      errors.push({
        field: 'cardConfig.kpis',
        code: 'MAX_CARD_KPIS_EXCEEDED',
        message: `cardConfig.kpis cannot exceed ${MAX_CARD_KPIS} entries (received ${clean.kpis.length}).`,
      });
    } else {
      for (let i = 0; i < clean.kpis.length; i++) {
        const item = clean.kpis[i];
        if (!isPlainObject(item)) {
          errors.push({
            field: `cardConfig.kpis[${i}]`,
            code: 'INVALID_KPI_ITEM',
            message: 'Each KPI entry must be a plain object.',
          });
          continue;
        }
        const tagKey = asTrimmedString(item.tagKey);
        if (!tagKey) {
          errors.push({
            field: `cardConfig.kpis[${i}].tagKey`,
            code: 'REQUIRED',
            message: 'Each KPI entry requires a non-empty tagKey.',
          });
          continue;
        }
        const rawDecimals = item.decimals;
        let decimals = null;
        if (rawDecimals !== undefined && rawDecimals !== null && rawDecimals !== '') {
          const decNum = asFiniteNumber(rawDecimals);
          if (decNum === null || !Number.isInteger(decNum) || decNum < 0 || decNum > 6) {
            errors.push({
              field: `cardConfig.kpis[${i}].decimals`,
              code: 'INVALID_KPI_DECIMALS',
              message: 'KPI decimals must be an integer between 0 and 6.',
            });
          } else {
            decimals = decNum;
          }
        }
        kpis.push({
          id: asTrimmedString(item.id) || `kpi_${i + 1}`,
          label: asTrimmedString(item.label) || tagKey,
          tagKey,
          unit: asTrimmedString(item.unit),
          decimals,
          group: asTrimmedString(item.group),
        });
      }
    }
  }
  return {
    ...clean,
    kpis,
  };
}

function normalizeMainPos2d(raw, errors) {
  if (raw === undefined || raw === null) return {};
  if (!isPlainObject(raw)) {
    errors.push({ field: 'mainPos2d', code: 'INVALID_MAIN_POS2D', message: 'mainPos2d must be a plain object.' });
    return {};
  }
  const clean = stripDangerousKeys(raw);
  const out = {};
  const x = asFiniteNumber(clean.x);
  const y = asFiniteNumber(clean.y);
  const width = asFiniteNumber(clean.width);
  const height = asFiniteNumber(clean.height);
  if (clean.x !== undefined && x === null) {
    errors.push({ field: 'mainPos2d.x', code: 'INVALID_NUMBER', message: 'mainPos2d.x must be a finite number.' });
  } else if (x !== null) {
    out.x = x;
  }
  if (clean.y !== undefined && y === null) {
    errors.push({ field: 'mainPos2d.y', code: 'INVALID_NUMBER', message: 'mainPos2d.y must be a finite number.' });
  } else if (y !== null) {
    out.y = y;
  }
  if (clean.width !== undefined && (width === null || width < 80 || width > 4000)) {
    errors.push({ field: 'mainPos2d.width', code: 'INVALID_DIMENSION', message: 'mainPos2d.width must be between 80 and 4000.' });
  } else if (width !== null) {
    out.width = width;
  }
  if (clean.height !== undefined && (height === null || height < 60 || height > 4000)) {
    errors.push({ field: 'mainPos2d.height', code: 'INVALID_DIMENSION', message: 'mainPos2d.height must be between 60 and 4000.' });
  } else if (height !== null) {
    out.height = height;
  }
  return out;
}

function normalizeMainTransform3d(raw, errors) {
  if (raw === undefined || raw === null) return {};
  if (!isPlainObject(raw)) {
    errors.push({
      field: 'mainTransform3d',
      code: 'INVALID_MAIN_TRANSFORM3D',
      message: 'mainTransform3d must be a plain object.',
    });
    return {};
  }
  const clean = stripDangerousKeys(raw);
  const out = {};
  if (clean.position !== undefined) {
    out.position = normalizeVec3(clean.position, [0, 0, 0]);
  }
  if (clean.rotation !== undefined) {
    out.rotation = normalizeVec3(clean.rotation, [0, 0, 0]);
  }
  if (clean.scale !== undefined) {
    out.scale = normalizeVec3(clean.scale, [1, 1, 1]);
  }
  return out;
}

/**
 * Validate a zone create/update payload.
 *
 * @param {unknown} input
 * @param {{ partial?: boolean }} [options]
 */
export function validateZoneInput(input, { partial = false } = {}) {
  const errors = [];
  if (!isPlainObject(input)) {
    return {
      ok: false,
      errors: [{ field: 'zone', code: 'INVALID_OBJECT', message: 'Zone payload must be a plain object.' }],
    };
  }
  if (hasDangerousOwnKey(input)) {
    return {
      ok: false,
      errors: [{ field: 'zone', code: 'FORBIDDEN_KEY', message: 'Payload contains disallowed prototype keys.' }],
    };
  }

  const value = {};

  if (input.zoneId !== undefined) {
    const zid = asTrimmedString(input.zoneId);
    if (!zid) errors.push({ field: 'zoneId', code: 'INVALID_ID', message: 'zoneId must be a non-empty string.' });
    else value.zoneId = zid;
  }

  if (!partial || input.name !== undefined) {
    const name = asTrimmedString(input.name);
    if (!name) {
      errors.push({ field: 'name', code: 'REQUIRED', message: 'Zone name is required.' });
    } else if (name.length > 120) {
      errors.push({ field: 'name', code: 'MAX_LENGTH', message: 'Zone name must be <= 120 characters.' });
    } else {
      value.name = name;
    }
  }

  const rawKey = input.zoneKey ?? input.zone_key;
  if (!partial || rawKey !== undefined) {
    const key = rawKey !== undefined ? asTrimmedString(rawKey) : slugifyZoneKey(value.name || '', 0);
    if (!key) {
      errors.push({ field: 'zoneKey', code: 'REQUIRED', message: 'zoneKey must be non-empty.' });
    } else if (key.length > 64) {
      errors.push({ field: 'zoneKey', code: 'MAX_LENGTH', message: 'zoneKey must be <= 64 characters.' });
    } else {
      value.zoneKey = key;
    }
  }

  const rawLayerId = input.layerId ?? input.layer_id;
  if (!partial || rawLayerId !== undefined) {
    value.layerId = rawLayerId === null || rawLayerId === undefined || rawLayerId === ''
      ? null
      : asTrimmedString(String(rawLayerId)) || null;
  }

  const rawOrder = input.zoneOrder ?? input.zone_order;
  if (!partial || rawOrder !== undefined) {
    const order = rawOrder === undefined ? 0 : asFiniteNumber(rawOrder);
    if (order === null || !Number.isInteger(order) || order < 0 || order > 1000) {
      errors.push({ field: 'zoneOrder', code: 'INVALID_ORDER', message: 'zoneOrder must be an integer between 0 and 1000.' });
    } else {
      value.zoneOrder = order;
    }
  }

  const rawPublished = input.publishedToMain ?? input.published_to_main ?? input.published;
  if (!partial || rawPublished !== undefined) {
    value.publishedToMain = Boolean(rawPublished);
  }

  const rawPos2d = input.mainPos2d ?? input.main_pos2d;
  if (!partial || rawPos2d !== undefined) {
    value.mainPos2d = normalizeMainPos2d(rawPos2d, errors);
  }

  const rawT3d = input.mainTransform3d ?? input.main_transform3d;
  if (!partial || rawT3d !== undefined) {
    value.mainTransform3d = normalizeMainTransform3d(rawT3d, errors);
  }

  const rawCard = input.cardConfig ?? input.card_config;
  if (!partial || rawCard !== undefined) {
    value.cardConfig = normalizeCardConfig(rawCard, errors);
  }

  return { ok: errors.length === 0, value, errors };
}

/**
 * Validate an explicit inter-zone link payload.
 *
 * @param {unknown} input
 */
export function validateInterlinkInput(input) {
  const errors = [];
  if (!isPlainObject(input)) {
    return {
      ok: false,
      errors: [{ field: 'interlink', code: 'INVALID_OBJECT', message: 'Interlink payload must be a plain object.' }],
    };
  }
  if (hasDangerousOwnKey(input)) {
    return {
      ok: false,
      errors: [{ field: 'interlink', code: 'FORBIDDEN_KEY', message: 'Payload contains disallowed prototype keys.' }],
    };
  }

  const value = {};
  if (input.linkId !== undefined) {
    const lid = asTrimmedString(input.linkId);
    if (!lid) errors.push({ field: 'linkId', code: 'INVALID_ID', message: 'linkId must be a non-empty string.' });
    else value.linkId = lid;
  }

  const fromZoneId = asTrimmedString(input.fromZoneId ?? input.from_zone_id);
  const toZoneId = asTrimmedString(input.toZoneId ?? input.to_zone_id);
  if (!fromZoneId) {
    errors.push({ field: 'fromZoneId', code: 'REQUIRED', message: 'fromZoneId is required.' });
  } else {
    value.fromZoneId = fromZoneId;
  }
  if (!toZoneId) {
    errors.push({ field: 'toZoneId', code: 'REQUIRED', message: 'toZoneId is required.' });
  } else {
    value.toZoneId = toZoneId;
  }
  if (fromZoneId && toZoneId && fromZoneId === toZoneId) {
    errors.push({ field: 'toZoneId', code: 'SELF_INTERLINK', message: 'Inter-zone link cannot connect a zone to itself.' });
  }

  const rawMedium = asTrimmedString(input.medium || 'fluid').toLowerCase();
  if (!EDGE_MEDIUM_SET.has(rawMedium)) {
    errors.push({
      field: 'medium',
      code: 'INVALID_MEDIUM',
      message: `medium must be one of: ${[...EDGE_MEDIUM_SET].join(', ')}.`,
    });
  } else {
    value.medium = rawMedium;
  }

  const label = asTrimmedString(input.label || '');
  if (label.length > 80) {
    errors.push({ field: 'label', code: 'MAX_LENGTH', message: 'label must be <= 80 characters.' });
  } else {
    value.label = label;
  }

  return { ok: errors.length === 0, value, errors };
}

/**
 * Validate dynamic zone setup payload (`0..MAX_ZONES_PER_SCENE`, optional `mainViewMode`).
 *
 * @param {unknown} input
 */
export function validateZonesSetupInput(input) {
  const errors = [];
  if (!isPlainObject(input)) {
    return {
      ok: false,
      errors: [{ field: 'setup', code: 'INVALID_OBJECT', message: 'Zones setup payload must be a plain object.' }],
    };
  }
  if (hasDangerousOwnKey(input)) {
    return {
      ok: false,
      errors: [{ field: 'setup', code: 'FORBIDDEN_KEY', message: 'Payload contains disallowed prototype keys.' }],
    };
  }

  const value = {};
  const rawCount = input.zoneCount ?? input.zone_count ?? 0;
  const count = asFiniteNumber(rawCount);
  if (count === null || !Number.isInteger(count) || count < 0 || count > MAX_ZONES_PER_SCENE) {
    errors.push({
      field: 'zoneCount',
      code: 'INVALID_ZONE_COUNT',
      message: `zoneCount must be an integer between 0 and ${MAX_ZONES_PER_SCENE}.`,
    });
  } else {
    value.zoneCount = count;
  }

  const rawMode = input.mainViewMode ?? input.main_view_mode;
  if (rawMode !== undefined) {
    const mode = asTrimmedString(rawMode).toLowerCase();
    if (!MAIN_VIEW_MODE_SET.has(mode)) {
      errors.push({
        field: 'mainViewMode',
        code: 'INVALID_MAIN_VIEW_MODE',
        message: `mainViewMode must be one of: ${MAIN_VIEW_MODES.join(', ')}.`,
      });
    } else {
      value.mainViewMode = mode;
    }
  }

  value.resetEmpty = Boolean(input.resetEmpty);
  return { ok: errors.length === 0, value, errors };
}

/**
 * Validate batch drag-drop layout updates for Main View zones.
 *
 * @param {unknown} input
 */
export function validateMainZoneLayoutsInput(input) {
  const errors = [];
  const rawList = Array.isArray(input) ? input : (isPlainObject(input) ? input.layouts : null);
  if (!Array.isArray(rawList)) {
    return {
      ok: false,
      errors: [{ field: 'layouts', code: 'INVALID_LAYOUTS', message: 'layouts must be an array.' }],
    };
  }
  if (rawList.length > MAX_ZONES_PER_SCENE) {
    return {
      ok: false,
      errors: [{
        field: 'layouts',
        code: 'MAX_ZONES_EXCEEDED',
        message: `layouts cannot exceed ${MAX_ZONES_PER_SCENE} zones.`,
      }],
    };
  }

  const layouts = [];
  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i];
    if (!isPlainObject(item) || hasDangerousOwnKey(item)) {
      errors.push({ field: `layouts[${i}]`, code: 'INVALID_LAYOUT_ITEM', message: 'Each layout entry must be a safe plain object.' });
      continue;
    }
    const zoneId = asTrimmedString(item.zoneId ?? item.zone_id ?? item.id);
    if (!zoneId) {
      errors.push({ field: `layouts[${i}].zoneId`, code: 'REQUIRED', message: 'zoneId is required.' });
      continue;
    }
    const entry = { zoneId };
    if (item.mainPos2d !== undefined || item.main_pos2d !== undefined) {
      entry.mainPos2d = normalizeMainPos2d(item.mainPos2d ?? item.main_pos2d, errors);
    }
    if (item.mainTransform3d !== undefined || item.main_transform3d !== undefined) {
      entry.mainTransform3d = normalizeMainTransform3d(item.mainTransform3d ?? item.main_transform3d, errors);
    }
    if (item.zoneOrder !== undefined || item.zone_order !== undefined) {
      const ord = asFiniteNumber(item.zoneOrder ?? item.zone_order);
      if (ord === null || !Number.isInteger(ord) || ord < 0 || ord > 1000) {
        errors.push({ field: `layouts[${i}].zoneOrder`, code: 'INVALID_ORDER', message: 'zoneOrder must be an integer 0..1000.' });
      } else {
        entry.zoneOrder = ord;
      }
    }
    if (item.publishedToMain !== undefined || item.published_to_main !== undefined) {
      entry.publishedToMain = Boolean(item.publishedToMain ?? item.published_to_main);
    }
    layouts.push(entry);
  }

  return { ok: errors.length === 0, value: layouts, errors };
}
