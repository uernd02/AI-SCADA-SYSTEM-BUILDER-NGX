// Pure isomorphic domain logic for Real-Time Overview live SCADA cards.
// STRICTLY PURE: zero DOM, window, document, fetch, EventSource, localStorage,
// timers, CustomEvent, fs, SQLite, HTTP, or cross-module imports.

/**
 * Canonical ISA-18.2 severity sort rank (lower number = higher urgency).
 * @type {Readonly<Record<'critical' | 'high' | 'medium' | 'low', number>>}
 */
export const ALARM_SEVERITY_RANK = Object.freeze({
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
});

const EXPLICIT_LEVEL_TOKEN_RE = /(^|[^a-z])(lit|lt|lvl|level|vessel_lvl|water_lvl)([^a-z]|$)/i;
const VESSEL_NOUN_TOKEN_RE = /(^|[^a-z])(tank|sump|silo|hopper|reservoir|basin)([^a-z]|$)/i;
const NON_LEVEL_PERCENT_RE = /(^|[^a-z])(valve|xv|fv|pv|damper|open|close|speed|rpm|load|pf|eff|efficiency|rh|humidity|humid|cpu|mem|memory|duty)([^a-z]|$)/i;
const NON_LEVEL_PERCENT_SUBSTR_RE = /(valve|damper|speed|humidity|humid|duty|cpu|memory)/i;

const PRESSURE_TOKEN_RE = /(^|[^a-z])(pit|pt|press|pressure|bar|psi|kpa|mpa|pa)([^a-z]|$)/i;
const PRESSURE_SUBSTR_RE = /press/i;

const TEMPERATURE_TOKEN_RE = /(^|[^a-z])(tit|tt|temp|temperature|degc|degf|kelvin)([^a-z]|$)/i;
const TEMPERATURE_SUBSTR_RE = /(temp|°\s*[cf])/i;

const VALVE_TOKEN_RE = /(^|[^a-z])(xv|fv|pv|valve|damper|open|close)([^a-z]|$)/i;
const VALVE_SUBSTR_RE = /(valve|damper)/i;

const VIBRATION_TOKEN_RE = /(^|[^a-z])(vit|vib|vibration|ips)([^a-z]|$)/i;
const VIBRATION_SUBSTR_RE = /(mm\/s|vib)/i;

const POWER_TOKEN_RE = /(^|[^a-z])(kwt|kw|mw|kwh|kva|kvar|amp|amps|volt|volts|power|load|bus)([^a-z]|$)/i;
const POWER_SUBSTR_RE = /power/i;

/**
 * Convert an arbitrary value to a finite number, or null if not numeric.
 *
 * @param {unknown} raw
 * @returns {number | null}
 */
function toFiniteNumber(raw) {
  if (raw === null || raw === undefined || raw === '' || typeof raw === 'boolean') {
    return null;
  }
  const num = Number(raw);
  return Number.isFinite(num) ? num : null;
}

/**
 * Clamp a numeric value to [min, max].
 *
 * @param {number} val
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function clamp(val, min, max) {
  if (val < min) return min;
  if (val > max) return max;
  return val;
}

/**
 * Round a floating-point number to a fixed number of decimals without trailing noise.
 *
 * @param {number} num
 * @param {number} [decimals=2]
 * @returns {number}
 */
function roundClean(num, decimals = 2) {
  const factor = 10 ** decimals;
  return Math.round(num * factor) / factor;
}

/**
 * Compute a clean industrial instrument upper scale bound >= target.
 *
 * @param {number} maxRef
 * @returns {number}
 */
function computeNiceUpperBound(maxRef) {
  if (!Number.isFinite(maxRef) || maxRef <= 0) return 100;
  const target = maxRef * 1.1;
  const exponent = Math.floor(Math.log10(target));
  const pow10 = 10 ** exponent;
  const steps = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
  for (const step of steps) {
    const candidate = step * pow10;
    if (candidate >= target - 1e-9) {
      return roundClean(candidate, 4);
    }
  }
  return roundClean(10 * pow10, 4);
}

/**
 * Normalize an alarm severity string into canonical lowercase form.
 * Unknown non-empty values fail-safe to `'high'` (matching ISA-18.2 backend logic).
 *
 * @param {unknown} raw
 * @returns {'critical' | 'high' | 'medium' | 'low'}
 */
export function normalizeSeverity(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return 'low';
  if (s === 'critical' || s === 'crit') return 'critical';
  if (s === 'high') return 'high';
  if (s === 'medium' || s === 'med' || s === 'warning' || s === 'warn') return 'medium';
  if (s === 'low' || s === 'info' || s === 'diagnostic') return 'low';
  return 'high';
}

/**
 * Check whether an alarm severity is high-priority (Option A: stays pinned until safe).
 *
 * @param {unknown} sev
 * @returns {boolean}
 */
export function isHighPrioritySeverity(sev) {
  if (sev === null || sev === undefined || String(sev).trim() === '') return false;
  const normalized = normalizeSeverity(sev);
  return normalized === 'critical' || normalized === 'high';
}

/**
 * Format a concise industrial alarm summary message for card display.
 * Uses `ruleName` + `thresholdText` (falling back to `message`), appends multi-alarm
 * or ack actor metadata, and never duplicates `pres.statusHint` when `pres.showAckForm === true`.
 *
 * @param {Record<string, any> | null | undefined} alarm
 * @param {Record<string, any> | null | undefined} pres
 * @returns {string}
 */
export function formatCardAlarmMessage(alarm, pres) {
  if (!alarm || typeof alarm !== 'object') {
    return pres?.mode === 'HIGH_ACKED_UNSAFE' ? String(pres?.statusHint || '').trim() : '';
  }

  const ruleName = String(alarm.ruleName || '').trim();
  const thresholdText = String(alarm.thresholdText || '').trim();
  const fallbackMsg = String(alarm.message || '').trim();

  let primary = '';
  if (ruleName && thresholdText) {
    const wrappedThreshold =
      thresholdText.startsWith('(') && thresholdText.endsWith(')')
        ? thresholdText
        : `(${thresholdText})`;
    primary = `${ruleName} ${wrappedThreshold}`;
  } else if (ruleName) {
    primary = ruleName;
  } else if (thresholdText) {
    primary = thresholdText;
  } else if (fallbackMsg) {
    primary = fallbackMsg;
  }

  let text = primary;

  const unackCount = Number(alarm.unackCount || 0);
  if (pres?.mode === 'TRIGGERED_UNACK' && Number.isFinite(unackCount) && unackCount > 1) {
    text = `${text} (+${Math.floor(unackCount) - 1} more)`.trim();
  }

  const ackBy = String(alarm.ackBy || '').trim();
  if (pres?.mode === 'HIGH_ACKED_UNSAFE' && ackBy) {
    text = text ? `${text} · Acked by ${ackBy}` : `Acked by ${ackBy}`;
  }

  if (!text && pres?.mode === 'HIGH_ACKED_UNSAFE' && pres?.showAckForm !== true) {
    return String(pres?.statusHint || '').trim();
  }

  return text.trim();
}

/**
 * Resolve Option A card alarm presentation metadata for a live tag row.
 * Evaluates `tagRow.alarmDisplayState` and `tagRow.alarm` with safe fallback for raw alarm payloads.
 *
 * @param {Record<string, any> | null | undefined} tagRow
 * @returns {{
 *   tier: 0 | 1 | 2,
 *   mode: 'TRIGGERED_UNACK' | 'HIGH_ACKED_UNSAFE' | 'NORMAL',
 *   isBlinking: boolean,
 *   showAckForm: boolean,
 *   severity: 'critical' | 'high' | 'medium' | 'low' | null,
 *   tone: 'crit' | 'warn' | 'low' | 'ack' | 'ok' | 'offline',
 *   badgeText: string,
 *   statusHint: string,
 *   bellState: 'ringing' | 'acked' | 'none',
 *   alarmSummaryText: string,
 *   unackCount: number,
 * }}
 */
export function resolveCardAlarmPresentation(tagRow) {
  const row = tagRow && typeof tagRow === 'object' ? tagRow : {};
  const alarm = row.alarm && typeof row.alarm === 'object' ? row.alarm : null;
  const rawDisplayState = String(row.alarmDisplayState || '').trim().toUpperCase();

  let mode = 'NORMAL';
  if (rawDisplayState === 'TRIGGERED_UNACK') {
    mode = 'TRIGGERED_UNACK';
  } else if (rawDisplayState === 'HIGH_ACKED_UNSAFE') {
    mode = 'HIGH_ACKED_UNSAFE';
  } else if (rawDisplayState === 'NORMAL') {
    mode = 'NORMAL';
  } else if (alarm) {
    const alarmState = String(alarm.state || '').trim().toUpperCase();
    const unackCount = Number(alarm.unackCount || 0);
    const hasUnackIds = Array.isArray(alarm.unackEventIds) && alarm.unackEventIds.length > 0;
    const activeCount = Number(alarm.activeCount || 0);
    if (alarmState === 'ACTIVE_UNACK' || unackCount > 0 || hasUnackIds) {
      mode = 'TRIGGERED_UNACK';
    } else if ((alarmState === 'ACTIVE_ACK' || activeCount > 0) && isHighPrioritySeverity(alarm.severity)) {
      mode = 'HIGH_ACKED_UNSAFE';
    }
  }

  let result;
  if (mode === 'TRIGGERED_UNACK') {
    const severity = normalizeSeverity(alarm?.severity ?? row.alarmSeverity);
    const highPrio = isHighPrioritySeverity(severity);
    const tone = highPrio ? 'crit' : (severity === 'medium' ? 'warn' : 'low');
    const badgeText =
      severity === 'critical'
        ? 'CRITICAL ALARM'
        : severity === 'high'
          ? 'HIGH ALARM'
          : severity === 'medium'
            ? 'MEDIUM ALARM'
            : 'LOW ALARM';

    result = {
      tier: 0,
      mode: 'TRIGGERED_UNACK',
      isBlinking: true,
      showAckForm: true,
      severity,
      tone,
      badgeText,
      statusHint: highPrio
        ? 'Stays pinned until value returns safe'
        : 'Clears from alarm top after Ack',
      bellState: 'ringing',
    };
  } else if (mode === 'HIGH_ACKED_UNSAFE') {
    const rawSev = normalizeSeverity(alarm?.severity ?? row.alarmSeverity ?? 'high');
    const severity = rawSev === 'critical' ? 'critical' : 'high';
    result = {
      tier: 0,
      mode: 'HIGH_ACKED_UNSAFE',
      isBlinking: false,
      showAckForm: false,
      severity,
      tone: 'ack',
      badgeText: severity === 'critical' ? 'CRITICAL • ACKED' : 'HIGH • ACKED',
      statusHint: 'Acknowledged — waiting for safe value',
      bellState: 'acked',
    };
  } else {
    const quality = String(row.quality || 'DISCONNECTED').trim().toUpperCase() || 'DISCONNECTED';
    const tone =
      quality === 'GOOD'
        ? 'ok'
        : quality === 'STALE'
          ? 'warn'
          : quality === 'BAD'
            ? 'crit'
            : 'offline';

    result = {
      tier: row.pinned ? 1 : 2,
      mode: 'NORMAL',
      isBlinking: false,
      showAckForm: false,
      severity: null,
      tone,
      badgeText: quality === 'GOOD' ? 'NORMAL' : quality,
      statusHint: '',
      bellState: 'none',
    };
  }

  const rawUnack = Number(alarm?.unackCount);
  const unackCount =
    Number.isFinite(rawUnack) && rawUnack > 0
      ? Math.floor(rawUnack)
      : (result.showAckForm ? 1 : 0);

  return {
    ...result,
    alarmSummaryText: formatCardAlarmMessage(alarm, result),
    unackCount,
  };
}

/**
 * Detect non-level specific instrument kinds from name/address/unit text.
 *
 * @param {string} nameAndAddr
 * @param {string} unit
 * @returns {'pressure' | 'temperature' | 'valve' | 'vibration' | 'power' | null}
 */
function detectSpecificNonLevelKind(nameAndAddr, unit) {
  const combined = `${nameAndAddr} ${unit}`;
  if (PRESSURE_TOKEN_RE.test(combined) || PRESSURE_SUBSTR_RE.test(nameAndAddr)) {
    return 'pressure';
  }
  if (TEMPERATURE_TOKEN_RE.test(combined) || TEMPERATURE_SUBSTR_RE.test(combined)) {
    return 'temperature';
  }
  if (VALVE_TOKEN_RE.test(nameAndAddr) || VALVE_SUBSTR_RE.test(nameAndAddr)) {
    return 'valve';
  }
  if (VIBRATION_TOKEN_RE.test(combined) || VIBRATION_SUBSTR_RE.test(combined)) {
    return 'vibration';
  }
  if (POWER_TOKEN_RE.test(combined) || POWER_SUBSTR_RE.test(nameAndAddr)) {
    return 'power';
  }
  return null;
}

/**
 * Pure industrial tag kind classifier for specialized SCADA card telemetry visuals.
 *
 * @param {Record<string, any> | null | undefined} tagRow
 * @returns {'level' | 'pressure' | 'temperature' | 'valve' | 'vibration' | 'power' | 'boolean' | 'generic'}
 */
export function classifyTagKind(tagRow) {
  const row = tagRow && typeof tagRow === 'object' ? tagRow : {};
  const dataType = String(row.dataType || '').trim().toLowerCase();
  if (dataType === 'bool' || dataType === 'boolean' || typeof row.value === 'boolean') {
    return 'boolean';
  }

  const tagName = String(row.tag || '');
  const addressDisplay = String(row.addressDisplay || '');
  const nameAndAddr = `${tagName} ${addressDisplay}`.trim();
  const unit = String(row.unit || '').trim();
  const unitLower = unit.toLowerCase();

  // Explicit level transmitter / level keyword always classifies as level
  if (EXPLICIT_LEVEL_TOKEN_RE.test(nameAndAddr) || /level/i.test(nameAndAddr)) {
    return 'level';
  }

  // Vessel nouns (tank/sump/silo/hopper/reservoir/basin) classify as level unless
  // the tag clearly represents another specific measurement (e.g. TANK_01_TEMP in °C)
  if (VESSEL_NOUN_TOKEN_RE.test(nameAndAddr)) {
    const specificOther = detectSpecificNonLevelKind(nameAndAddr, unit);
    if (specificOther) return specificOther;
    return 'level';
  }

  // Percent / %vol unit fallback when tag name does not indicate valve/speed/load/etc.
  if (unitLower === '%' || unitLower === '%vol' || unitLower === '% vol' || unitLower === '%full') {
    const isExcluded =
      NON_LEVEL_PERCENT_RE.test(tagName) || NON_LEVEL_PERCENT_SUBSTR_RE.test(tagName);
    if (!isExcluded) {
      return 'level';
    }
  }

  const specific = detectSpecificNonLevelKind(nameAndAddr, unit);
  if (specific) return specific;

  return 'generic';
}

/**
 * Compute ISA-101 / IEC 62682 vertical graduated level scale model for level tags.
 * Returns `null` for non-level tags.
 *
 * @param {Record<string, any> | null | undefined} tagRow
 * @returns {{
 *   min: number,
 *   max: number,
 *   percent: number,
 *   hasNumericValue: boolean,
 *   zoneTone: 'crit' | 'warn' | 'low' | 'ok' | 'offline',
 *   unit: string,
 *   ticks: number[],
 *   markers: {
 *     highCritPct: number | null,
 *     highWarnPct: number | null,
 *     lowWarnPct: number | null,
 *     lowCritPct: number | null,
 *   },
 * } | null}
 */
export function computeLevelScale(tagRow) {
  if (classifyTagKind(tagRow) !== 'level') {
    return null;
  }

  const row = tagRow && typeof tagRow === 'object' ? tagRow : {};
  const scaleMeta = row.scaleMeta && typeof row.scaleMeta === 'object' ? row.scaleMeta : {};
  const unit = String(row.unit || '').trim();
  const isPercentUnit = unit.includes('%');

  const highCrit = toFiniteNumber(scaleMeta.highCrit);
  const highWarn = toFiniteNumber(scaleMeta.highWarn);
  const lowWarn = toFiniteNumber(scaleMeta.lowWarn);
  const lowCrit = toFiniteNumber(scaleMeta.lowCrit);

  const numValue = toFiniteNumber(row.value);
  const hasNumericValue = numValue !== null;
  const quality = String(row.quality || 'DISCONNECTED').trim().toUpperCase();
  const isOnlineQuality = quality === 'GOOD' || quality === 'STALE';

  // 1. Resolve [min, max]
  let min = null;
  let max = null;

  const smMin = toFiniteNumber(scaleMeta.min);
  const smMax = toFiniteNumber(scaleMeta.max);
  if (smMin !== null && smMax !== null && smMax > smMin) {
    min = smMin;
    max = smMax;
  } else {
    const wMin = toFiniteNumber(row.writeMin);
    const wMax = toFiniteNumber(row.writeMax);
    if (wMin !== null && wMax !== null && wMax > wMin) {
      min = wMin;
      max = wMax;
    } else if (isPercentUnit) {
      min = 0;
      max = 100;
    } else {
      const refs = [highCrit, highWarn, lowWarn, lowCrit, numValue].filter(
        (v) => v !== null
      );
      const minRef = refs.length ? Math.min(...refs) : 0;
      const maxRef = refs.length ? Math.max(...refs) : 0;

      min = smMin !== null ? smMin : (wMin !== null ? wMin : (minRef < 0 ? Math.floor(minRef * 1.1) : 0));
      if (smMax !== null && smMax > min) {
        max = smMax;
      } else if (wMax !== null && wMax > min) {
        max = wMax;
      } else {
        const inferredMax = computeNiceUpperBound(maxRef);
        max = inferredMax > min ? inferredMax : min + 100;
      }
    }
  }

  const span = max - min;
  const rawPct = hasNumericValue && isOnlineQuality ? ((numValue - min) / span) * 100 : 0;
  const percent = hasNumericValue && isOnlineQuality ? roundClean(clamp(rawPct, 0, 100), 1) : 0;

  // 2. Resolve ISA-101 / IEC 62682 zoneTone
  const alarmPres = resolveCardAlarmPresentation(row);
  let zoneTone = 'ok';

  if (!isOnlineQuality || !hasNumericValue) {
    zoneTone = 'offline';
  } else if (alarmPres.mode === 'TRIGGERED_UNACK' || alarmPres.mode === 'HIGH_ACKED_UNSAFE') {
    if (alarmPres.severity === 'critical' || alarmPres.severity === 'high') {
      zoneTone = 'crit';
    } else if (alarmPres.severity === 'medium') {
      zoneTone = 'warn';
    } else {
      zoneTone = 'low';
    }
  } else if ((highCrit !== null && numValue >= highCrit) || (lowCrit !== null && numValue <= lowCrit)) {
    zoneTone = 'crit';
  } else if ((highWarn !== null && numValue >= highWarn) || (lowWarn !== null && numValue <= lowWarn)) {
    zoneTone = 'warn';
  } else if (
    isPercentUnit &&
    highCrit === null &&
    highWarn === null &&
    lowWarn === null &&
    lowCrit === null
  ) {
    if (percent >= 90 || percent <= 10) {
      zoneTone = 'crit';
    } else if (percent >= 80 || percent <= 20) {
      zoneTone = 'warn';
    } else {
      zoneTone = 'ok';
    }
  } else {
    zoneTone = 'ok';
  }

  // 3. Threshold marker percentages clamped to [0, 100]
  const toMarkerPct = (threshold) => {
    if (threshold === null) return null;
    return roundClean(clamp(((threshold - min) / span) * 100, 0, 100), 1);
  };

  // 4. Graduated ticks from max down to min (5 major ticks)
  const ticks = [
    roundClean(max, 2),
    roundClean(min + span * 0.75, 2),
    roundClean(min + span * 0.5, 2),
    roundClean(min + span * 0.25, 2),
    roundClean(min, 2),
  ];

  return {
    min,
    max,
    percent,
    hasNumericValue,
    zoneTone,
    unit,
    ticks,
    markers: {
      highCritPct: toMarkerPct(highCrit),
      highWarnPct: toMarkerPct(highWarn),
      lowWarnPct: toMarkerPct(lowWarn),
      lowCritPct: toMarkerPct(lowCrit),
    },
  };
}

/**
 * Pure sparkline series merger: prefers longer/fresher series, appends live numeric
 * sample when quality is GOOD or STALE, and bounds series length to `maxPoints`.
 *
 * @param {unknown} prevSeries
 * @param {unknown} serverSeries
 * @param {unknown} liveValue
 * @param {unknown} quality
 * @param {number} [maxPoints=24]
 * @returns {number[]}
 */
export function mergeSparklineSeries(prevSeries, serverSeries, liveValue, quality, maxPoints = 24) {
  const limit = Number.isInteger(maxPoints) && maxPoints >= 2 ? maxPoints : 24;
  const clean = (arr) => {
    if (!Array.isArray(arr)) return [];
    const out = [];
    for (let i = 0; i < arr.length; i++) {
      const n = toFiniteNumber(arr[i]);
      if (n !== null) out.push(n);
    }
    return out;
  };

  const prev = clean(prevSeries);
  const srv = clean(serverSeries);

  let merged;
  if (srv.length === 0) {
    merged = prev.slice();
  } else if (prev.length === 0 || srv.length >= prev.length) {
    merged = srv.slice();
  } else {
    // Preserve longer client series while incorporating any newer server tail
    merged = prev.slice();
    const srvLast = srv[srv.length - 1];
    if (merged[merged.length - 1] !== srvLast) {
      merged.push(srvLast);
    }
  }

  const q = String(quality || '').trim().toUpperCase();
  const liveNum = toFiniteNumber(liveValue);
  if ((q === 'GOOD' || q === 'STALE') && liveNum !== null) {
    if (merged.length === 0) {
      merged.push(liveNum);
    } else if (srv.length === 0) {
      // No server ring buffer supplied; accumulate live sample locally each poll
      merged.push(liveNum);
    } else if (merged[merged.length - 1] !== liveNum) {
      merged.push(liveNum);
    }
  }

  if (merged.length > limit) {
    return merged.slice(merged.length - limit);
  }
  return merged;
}

/**
 * Pure SVG sparkline coordinate geometry builder.
 * Handles 0 points, 1 point (horizontal midline), and 2+ points (including flat lines).
 *
 * @param {unknown} values
 * @param {number} [width=160]
 * @param {number} [height=28]
 * @param {number} [pad=2]
 * @returns {{
 *   hasData: boolean,
 *   linePoints: string,
 *   areaPoints: string,
 *   lastX: number,
 *   lastY: number,
 *   direction: 'up' | 'down' | 'flat',
 *   min: number | null,
 *   max: number | null,
 * }}
 */
export function buildSparklineGeometry(values, width = 160, height = 28, pad = 2) {
  const pts = [];
  if (Array.isArray(values)) {
    for (let i = 0; i < values.length; i++) {
      const n = toFiniteNumber(values[i]);
      if (n !== null) pts.push(n);
    }
  }

  if (pts.length === 0) {
    return {
      hasData: false,
      linePoints: '',
      areaPoints: '',
      lastX: 0,
      lastY: 0,
      direction: 'flat',
      min: null,
      max: null,
    };
  }

  const w = Number.isFinite(width) && width > 4 ? width : 160;
  const h = Number.isFinite(height) && height > 4 ? height : 28;
  const p = Number.isFinite(pad) && pad >= 0 ? Math.min(pad, Math.min(w, h) / 4) : 2;
  const innerW = Math.max(1, w - p * 2);
  const innerH = Math.max(1, h - p * 2);
  const baselineY = roundClean(h - p, 2);

  let min = pts[0];
  let max = pts[0];
  for (let i = 1; i < pts.length; i++) {
    if (pts[i] < min) min = pts[i];
    if (pts[i] > max) max = pts[i];
  }

  if (pts.length === 1) {
    const x0 = roundClean(p, 2);
    const x1 = roundClean(w - p, 2);
    const midY = roundClean(p + innerH / 2, 2);
    const linePoints = `${x0},${midY} ${x1},${midY}`;
    const areaPoints = `${x0},${baselineY} ${x0},${midY} ${x1},${midY} ${x1},${baselineY}`;
    return {
      hasData: true,
      linePoints,
      areaPoints,
      lastX: x1,
      lastY: midY,
      direction: 'flat',
      min,
      max,
    };
  }

  const span = max - min;
  const coords = new Array(pts.length);
  for (let i = 0; i < pts.length; i++) {
    const x = roundClean(p + (i / (pts.length - 1)) * innerW, 2);
    const y =
      span === 0
        ? roundClean(p + innerH / 2, 2)
        : roundClean(p + (1 - (pts[i] - min) / span) * innerH, 2);
    coords[i] = [x, y];
  }

  const linePoints = coords.map(([x, y]) => `${x},${y}`).join(' ');
  const firstX = coords[0][0];
  const lastCoord = coords[coords.length - 1];
  const lastX = lastCoord[0];
  const lastY = lastCoord[1];
  const areaPoints = `${firstX},${baselineY} ${linePoints} ${lastX},${baselineY}`;

  const deltaOverall = pts[pts.length - 1] - pts[0];
  const deltaStep = pts[pts.length - 1] - pts[pts.length - 2];
  const effectiveDelta = Math.abs(deltaOverall) > 1e-9 ? deltaOverall : deltaStep;
  const direction = effectiveDelta > 1e-9 ? 'up' : (effectiveDelta < -1e-9 ? 'down' : 'flat');

  return {
    hasData: true,
    linePoints,
    areaPoints,
    lastX,
    lastY,
    direction,
    min,
    max,
  };
}

/**
 * Validate ISA-18.2 mandatory operator alarm acknowledgment audit comment.
 *
 * @param {unknown} rawComment
 * @returns {{ ok: boolean, comment: string, error: string }}
 */
export function validateAckComment(rawComment) {
  const comment =
    typeof rawComment === 'string'
      ? rawComment.trim()
      : rawComment === null || rawComment === undefined
        ? ''
        : String(rawComment).trim();

  if (!comment) {
    return {
      ok: false,
      comment: '',
      error: 'Audit comment is required to acknowledge an alarm (ISA-18.2).',
    };
  }
  if (comment.length > 500) {
    return {
      ok: false,
      comment,
      error: 'Audit comment must be 500 characters or fewer.',
    };
  }
  return {
    ok: true,
    comment,
    error: '',
  };
}

/**
 * Build a compact pagination model with first/last page anchors and ellipsis markers.
 *
 * @param {number} page
 * @param {number} totalPages
 * @param {number} [maxButtons=5]
 * @returns {Array<{ type: 'page', page: number, active: boolean } | { type: 'ellipsis' }>}
 */
export function buildPaginationModel(page, totalPages, maxButtons = 5) {
  const safeTotal = Math.max(1, Math.floor(Number(totalPages) || 1));
  const safePage = clamp(Math.floor(Number(page) || 1), 1, safeTotal);
  const maxBtns = Math.max(3, Math.floor(Number(maxButtons) || 5));

  if (safeTotal <= maxBtns) {
    const items = [];
    for (let p = 1; p <= safeTotal; p++) {
      items.push({ type: 'page', page: p, active: p === safePage });
    }
    return items;
  }

  const windowSize = Math.max(1, maxBtns - 2);
  const half = Math.floor(windowSize / 2);
  let start = Math.max(2, safePage - half);
  let end = Math.min(safeTotal - 1, start + windowSize - 1);
  start = Math.max(2, end - windowSize + 1);

  /** @type {Array<{ type: 'page', page: number, active: boolean } | { type: 'ellipsis' }>} */
  const items = [{ type: 'page', page: 1, active: safePage === 1 }];

  if (start > 2) {
    items.push({ type: 'ellipsis' });
  }

  for (let p = start; p <= end; p++) {
    items.push({ type: 'page', page: p, active: p === safePage });
  }

  if (end < safeTotal - 1) {
    items.push({ type: 'ellipsis' });
  }

  items.push({ type: 'page', page: safeTotal, active: safePage === safeTotal });
  return items;
}

/**
 * Format a live tag value for industrial SCADA card display.
 *
 * @param {unknown} value
 * @param {string} [dataType]
 * @returns {string}
 */
export function formatTagValue(value, dataType) {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '—';
    const dt = String(dataType || '').toLowerCase();
    if (dt === 'float32' || dt === 'float64' || !Number.isInteger(value)) {
      return Number(value.toFixed(4)).toString();
    }
    return String(value);
  }
  return String(value);
}

/**
 * Format an epoch millisecond timestamp into deterministic 24-hour HH:MM:SS text.
 *
 * @param {unknown} tsMs
 * @returns {string}
 */
export function formatTimestamp24h(tsMs) {
  const num = Number(tsMs);
  if (!Number.isFinite(num) || num <= 0) return '—';
  const d = new Date(num);
  if (Number.isNaN(d.getTime())) return '—';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}
