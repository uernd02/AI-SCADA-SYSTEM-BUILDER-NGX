// Pure Domain Layer for P4 Live 2D/3D Studio & Real Device Inspector.
// STRICTLY PURE: ZERO DOM access, ZERO fetch/network, ZERO store imports, ZERO side effects.
// Implements ISA-101 / IEC 60617 equipment classification, tag quality aggregation,
// rolling sparkline geometry, high-scale tag filtering, and write payload validation.

const NUMERIC_DATA_TYPES = new Set([
  'uint16', 'int16', 'uint32', 'int32', 'uint64', 'int64',
  'float', 'float32', 'float64', 'double', 'real', 'number', 'numeric', 'word', 'dword',
]);

const CATEGORY_RULES = Object.freeze([
  {
    id: 'vfd',
    label: 'VFD / Motor Drive',
    shortLabel: 'VFD / DRIVE',
    iecCode: 'M~',
    priorityPatterns: [/freq|hz|speed|rpm/i, /current|amp|fla/i, /power|kw|torque/i, /volt|bus|dc/i, /run|status|fault/i],
    matchDevice: /\b(vfd|vsd|drive|inverter|acs\d+|v20|em730|hlp|kc100|altivar|atv|sinamics|g120|powerflex)\b/i,
    matchTag: /\b(freq|output_freq|motor_speed|rpm|dc_bus|torque|drive_status|vfd)\b/i,
  },
  {
    id: 'energy-meter',
    label: 'Energy & Power Meter',
    shortLabel: 'ENERGY METER',
    iecCode: 'kWh',
    priorityPatterns: [/active_power|total_kw|\bkw\b|power/i, /voltage|volt|v_ln|v_ll/i, /current|amp/i, /pf|power_factor|cos/i, /energy|kwh|mwh/i, /freq|hz/i],
    matchDevice: /\b(energy[\s_-]?meter|power[\s_-]?meter|pm\d+|em\d+|meter|analyzer|kwh|sentron|pac\d+|diris|janitza)\b/i,
    matchTag: /\b(kwh|mwh|kvar|kva|active_power|reactive_power|power_factor|thd)\b/i,
  },
  {
    id: 'transformer',
    label: 'Power Transformer',
    shortLabel: 'TRANSFORMER',
    iecCode: 'TX',
    priorityPatterns: [/load|kw|kva/i, /oil|winding|temp/i, /volt/i, /current|amp/i],
    matchDevice: /\b(tx[\s_-]|xfmr|transformer|tr[\s_-]?\d|substation)\b/i,
    matchTag: /\b(oil_temp|winding_temp|tap_pos|buchholz)\b/i,
  },
  {
    id: 'pump',
    label: 'Pump / Booster Skid',
    shortLabel: 'PUMP / MOTOR',
    iecCode: 'PMP',
    priorityPatterns: [/flow|m3|lpm|gpm/i, /press|bar|psi|head/i, /power|kw|amp|current/i, /speed|hz|rpm/i, /vib|temp/i],
    matchDevice: /\b(pump|pmp|booster|motor|compressor|blower|fan|grundfos|wilo|ksb)\b/i,
    matchTag: /\b(flow_rate|discharge_press|suction_press|pump_run)\b/i,
  },
  {
    id: 'hvac',
    label: 'HVAC / Chiller / VAV',
    shortLabel: 'HVAC / CHILLER',
    iecCode: 'HVAC',
    priorityPatterns: [/temp|chws|chwr|supply|return/i, /cop|kw|load|ton/i, /flow|damper|valve|pos/i, /press|hum|rh/i],
    matchDevice: /\b(chiller|chl|ahu|fcu|vav|hvac|belimo|cooling[\s_-]?tower|boiler|heat[\s_-]?pump)\b/i,
    matchTag: /\b(supply_temp|return_temp|setpoint_temp|damper|valve_pos|chws|chwr|cop)\b/i,
  },
  {
    id: 'tank',
    label: 'Tank / Level & Dosing',
    shortLabel: 'TANK / PROCESS',
    iecCode: 'TNK',
    priorityPatterns: [/level|lvl|pct|%/i, /vol|m3|liter/i, /flow|dose|ph|cl2|turb|cond/i, /temp|press/i],
    matchDevice: /\b(tank|tnk|silo|basin|reservoir|dosing|dos|filter|flt|clarifier|vessel|level)\b/i,
    matchTag: /\b(tank_level|level_pct|ph|chlorine|turbidity|conductivity|dosing)\b/i,
  },
  {
    id: 'switchgear',
    label: 'Switchgear / Breaker / MCC',
    shortLabel: 'SWITCHGEAR',
    iecCode: 'MCC',
    priorityPatterns: [/kw|power|load/i, /current|amp/i, /volt/i, /breaker|trip|status|open|close/i],
    matchDevice: /\b(mcc|acb|mccb|breaker|cb[\s_-]|switchgear|panel|incomer|busbar|ats|relay)\b/i,
    matchTag: /\b(breaker_status|trip_status|bus_voltage|incomer)\b/i,
  },
  {
    id: 'solar',
    label: 'Solar PV / BESS Inverter',
    shortLabel: 'SOLAR / BESS',
    iecCode: 'PV',
    priorityPatterns: [/kw|power|ac_power/i, /soc|battery/i, /yield|kwh|irrad/i, /volt|dc/i, /temp/i],
    matchDevice: /\b(solar|pv|bess|battery|sungrow|huawei|sma|fronius|goodwe|growatt|ups)\b/i,
    matchTag: /\b(soc|soh|pv_power|dc_power|irradiance|string_curr)\b/i,
  },
  {
    id: 'plc',
    label: 'PLC / RTU Controller',
    shortLabel: 'PLC / RTU',
    iecCode: 'PLC',
    priorityPatterns: [/pv|cv|sp|value|analog/i, /power|kw|temp|press|flow/i, /run|mode|fault|alarm/i],
    matchDevice: /\b(plc|rtu|s7|siemens|allen[\s_-]?bradley|controllogix|compactlogix|mitsubishi|melsec|fx\d|omron|delta[\s_-]?dvp|schneider[\s_-]?m\d|beckhoff|wago|codesys)\b/i,
    matchTag: /\b(db\d+|mw\d+|qw\d+|iw\d+|plc_status|scan_time)\b/i,
  },
  {
    id: 'sensor',
    label: 'Field Sensor / Transmitter',
    shortLabel: 'SENSOR / IO',
    iecCode: 'SNS',
    priorityPatterns: [/temp|press|flow|level|hum|vib|ppm|ph/i, /value|reading|ai/i],
    matchDevice: /\b(sensor|transmitter|probe|thermo|rtd|pt100|flowmeter|gauge|io[\s_-]?module|adam|gateway)\b/i,
    matchTag: /\b(temperature|pressure|humidity|vibration|co2_ppm)\b/i,
  },
]);

const DEFAULT_CATEGORY = Object.freeze({
  id: 'field-device',
  label: 'Industrial Field Device',
  shortLabel: 'FIELD DEVICE',
  iecCode: 'DEV',
  priorityPatterns: [/kw|power|load/i, /freq|hz|speed|rpm/i, /volt|current|amp/i, /temp|press|flow|level/i],
});

/**
 * Normalize a device comm state string into canonical form.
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
 * Normalize tag quality string into canonical ISA-101 uppercase token.
 * @param {unknown} rawQuality
 * @returns {'GOOD' | 'STALE' | 'BAD' | 'DISCONNECTED' | string}
 */
export function normalizeTagQuality(rawQuality) {
  const q = String(rawQuality || 'DISCONNECTED').trim().toUpperCase();
  if (q === 'GOOD' || q === 'STALE' || q === 'BAD' || q === 'DISCONNECTED') return q;
  if (q === 'ERROR' || q === 'COMM_ERROR') return 'BAD';
  if (q === 'CONNECTING' || q === 'UNCERTAIN') return 'STALE';
  return q || 'DISCONNECTED';
}

/**
 * Map a device state to ISA-101 status chip metadata.
 * @param {unknown} devState
 */
export function getDeviceStatusMeta(devState) {
  const s = normalizeDeviceState(devState);
  if (s === 'connected') {
    return { code: 'ONLINE', chipClass: 'ok', tone: 'var(--status-ok)', isOnline: true };
  }
  if (s === 'connecting') {
    return { code: 'CONNECTING', chipClass: 'warn', tone: 'var(--status-warn)', isOnline: false };
  }
  if (s === 'stale') {
    return { code: 'STALE', chipClass: 'warn', tone: 'var(--status-warn)', isOnline: false };
  }
  if (s === 'error') {
    return { code: 'ERROR', chipClass: 'crit', tone: 'var(--alarm-crit)', isOnline: false };
  }
  return { code: 'OFFLINE', chipClass: '', tone: 'var(--text-muted)', isOnline: false };
}

/**
 * Deterministically infer SCADA equipment category from device identity and mapped tags.
 * Pure, stateless, zero hardcoded site/demo assumptions.
 *
 * @param {Record<string, any> | null | undefined} device
 * @param {Array<Record<string, any>>} [tags]
 */
export function classifyDeviceCategory(device, tags = []) {
  const nameText = `${device?.name || ''} ${device?.id || ''} ${device?.model || ''}`;
  for (const rule of CATEGORY_RULES) {
    if (rule.matchDevice.test(nameText)) {
      return {
        id: rule.id,
        label: rule.label,
        shortLabel: rule.shortLabel,
        iecCode: rule.iecCode,
        priorityPatterns: rule.priorityPatterns,
      };
    }
  }

  const safeTags = Array.isArray(tags) ? tags : [];
  const tagCorpus = safeTags
    .slice(0, 60)
    .map((t) => `${t?.tag || ''} ${t?.unit || ''}`)
    .join(' ');

  if (tagCorpus.trim()) {
    for (const rule of CATEGORY_RULES) {
      if (rule.matchTag.test(tagCorpus)) {
        return {
          id: rule.id,
          label: rule.label,
          shortLabel: rule.shortLabel,
          iecCode: rule.iecCode,
          priorityPatterns: rule.priorityPatterns,
        };
      }
    }
  }

  return { ...DEFAULT_CATEGORY };
}

/**
 * Determine whether a tag has a numeric data type or numeric live value.
 * @param {Record<string, any> | null | undefined} item
 */
export function isNumericTag(item) {
  if (!item || typeof item !== 'object') return false;
  if (typeof item.value === 'number' && Number.isFinite(item.value)) return true;
  const dt = String(item.dataType || '').trim().toLowerCase();
  if (NUMERIC_DATA_TYPES.has(dt)) return true;
  return dt.includes('int') || dt.includes('float') || dt.includes('double') || dt.includes('real');
}

/**
 * Compute bounded percentage (0..100) for ISA-101 Moving Analog Indicator (MAI) / micro bar.
 * Returns null if tag has no numeric reading or no bounded range/percentage unit.
 *
 * @param {Record<string, any> | null | undefined} item
 * @returns {number | null}
 */
export function computeTagRangePct(item) {
  if (!item || item.value === null || item.value === undefined || item.value === '') return null;
  const val = Number(item.value);
  if (!Number.isFinite(val)) return null;
  const hasMin = item.writeMin !== null && item.writeMin !== undefined && Number.isFinite(Number(item.writeMin));
  const hasMax = item.writeMax !== null && item.writeMax !== undefined && Number.isFinite(Number(item.writeMax));
  if (hasMin && hasMax && Number(item.writeMax) > Number(item.writeMin)) {
    const min = Number(item.writeMin);
    const max = Number(item.writeMax);
    return Math.max(0, Math.min(100, ((val - min) / (max - min)) * 100));
  }
  const unit = String(item.unit || '').trim();
  if (unit === '%' && val >= 0 && val <= 100) {
    return Math.max(0, Math.min(100, val));
  }
  return null;
}

/**
 * Score a tag to select the best default Hero KPI tag for a device category.
 * @param {Record<string, any>} tag
 * @param {RegExp[]} priorityPatterns
 */
function scoreHeroCandidate(tag, priorityPatterns = []) {
  let score = 0;
  const q = normalizeTagQuality(tag?.quality);
  const hasNumericVal = typeof tag?.value === 'number' && Number.isFinite(tag.value);

  if (q === 'GOOD') score += 40;
  else if (q === 'STALE') score += 15;

  if (hasNumericVal) score += 30;
  else if (isNumericTag(tag)) score += 10;

  if (tag?.unit) score += 8;

  const haystack = `${tag?.tag || ''} ${tag?.unit || ''}`;
  for (let i = 0; i < priorityPatterns.length; i += 1) {
    if (priorityPatterns[i].test(haystack)) {
      score += Math.max(6, 28 - i * 5);
      break;
    }
  }

  return score;
}

/**
 * Aggregate quality, writability, primary hero tag, and summary telemetry for one device.
 *
 * @param {Record<string, any> | null | undefined} device
 * @param {Array<Record<string, any>>} tags
 * @param {string} [focusedTagKey]
 */
export function summarizeDeviceTelemetry(device, tags = [], focusedTagKey = '') {
  const safeTags = Array.isArray(tags) ? tags : [];
  const category = classifyDeviceCategory(device, safeTags);
  const statusMeta = getDeviceStatusMeta(device?.state);

  let goodCount = 0;
  let staleCount = 0;
  let badCount = 0;
  let disconnectedCount = 0;
  let writableCount = 0;
  let writableOnlineCount = 0;
  let numericCount = 0;
  let latestTimestampMs = typeof device?.lastUpdatedMs === 'number' && Number.isFinite(device.lastUpdatedMs)
    ? device.lastUpdatedMs
    : 0;

  for (const t of safeTags) {
    const q = normalizeTagQuality(t?.quality);
    if (q === 'GOOD') goodCount += 1;
    else if (q === 'STALE') staleCount += 1;
    else if (q === 'BAD') badCount += 1;
    else disconnectedCount += 1;

    const isWritable = Boolean(
      t?.writeEnabled === true ||
      t?.canWrite === true ||
      t?.access === 'write' ||
      t?.access === 'read-write'
    );
    if (isWritable) {
      writableCount += 1;
      if (t?.canWrite === true || statusMeta.isOnline) {
        writableOnlineCount += 1;
      }
    }

    if (isNumericTag(t)) numericCount += 1;

    const ts = Number(t?.timestampMs);
    if (Number.isFinite(ts) && ts > latestTimestampMs) {
      latestTimestampMs = ts;
    }
  }

  const declaredTotal = Number(device?.tagCount);
  const totalCount = safeTags.length > 0
    ? Math.max(safeTags.length, Number.isFinite(declaredTotal) ? declaredTotal : 0)
    : (Number.isFinite(declaredTotal) ? declaredTotal : 0);

  const effectiveGood = safeTags.length > 0
    ? goodCount
    : (Number.isFinite(Number(device?.goodTagCount)) ? Number(device.goodTagCount) : 0);

  const goodPct = totalCount > 0 ? Math.round((effectiveGood / totalCount) * 1000) / 10 : 0;

  let heroTag = null;
  if (focusedTagKey) {
    heroTag = safeTags.find((t) => String(t?.mappingId || t?.tag) === String(focusedTagKey)) || null;
  }
  if (!heroTag && safeTags.length > 0) {
    let bestScore = -1;
    for (const t of safeTags) {
      const s = scoreHeroCandidate(t, category.priorityPatterns);
      if (s > bestScore) {
        bestScore = s;
        heroTag = t;
      }
    }
  }

  return {
    category,
    statusMeta,
    counts: {
      total: totalCount,
      loaded: safeTags.length,
      good: effectiveGood,
      stale: staleCount,
      bad: badCount,
      disconnected: disconnectedCount,
      writable: writableCount,
      writableOnline: writableOnlineCount,
      numeric: numericCount,
      goodPct,
    },
    latestTimestampMs: latestTimestampMs > 0 ? latestTimestampMs : null,
    heroTag,
  };
}

/**
 * Filter a device's tag list cleanly for high-scale inspection (search + quality/access pill).
 *
 * @param {Array<Record<string, any>>} tags
 * @param {{ query?: string, filter?: 'all' | 'good' | 'issue' | 'rw' }} [opts]
 */
export function filterDeviceTags(tags, { query = '', filter = 'all' } = {}) {
  const safeTags = Array.isArray(tags) ? tags : [];
  const q = String(query || '').trim().toLowerCase();
  const mode = String(filter || 'all').toLowerCase();

  return safeTags.filter((item) => {
    if (!item || typeof item !== 'object') return false;

    if (mode === 'good') {
      if (normalizeTagQuality(item.quality) !== 'GOOD') return false;
    } else if (mode === 'issue') {
      if (normalizeTagQuality(item.quality) === 'GOOD') return false;
    } else if (mode === 'rw') {
      const isWritable = Boolean(
        item.writeEnabled === true ||
        item.canWrite === true ||
        item.access === 'write' ||
        item.access === 'read-write'
      );
      if (!isWritable) return false;
    }

    if (!q) return true;
    const hay = `${item.tag || ''} ${item.addressDisplay || ''} ${item.unit || ''} ${item.dataType || ''} ${item.quality || ''}`.toLowerCase();
    return hay.includes(q);
  });
}

/**
 * Build SVG polyline/area sparkline geometry from rolling numeric samples.
 * Pure, NaN-safe, handles 0, 1, or N samples.
 *
 * @param {number[]} rawSamples
 * @param {{ width?: number, height?: number, padX?: number, padY?: number }} [dims]
 */
export function buildSparklineGeometry(rawSamples, { width = 280, height = 54, padX = 5, padY = 7 } = {}) {
  const arr = (Array.isArray(rawSamples) ? rawSamples : [])
    .map((v) => Number(v))
    .filter((v) => Number.isFinite(v));

  if (arr.length === 0) {
    return {
      hasData: false,
      count: 0,
      minV: null,
      avgV: null,
      maxV: null,
      lineD: '',
      areaD: '',
      lastX: (width / 2).toFixed(1),
      lastY: (height / 2).toFixed(1),
    };
  }

  let minV = arr[0];
  let maxV = arr[0];
  let sum = 0;
  for (let i = 0; i < arr.length; i += 1) {
    const v = arr[i];
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
    sum += v;
  }
  const avgV = sum / arr.length;

  const spanRaw = maxV - minV;
  const pad = spanRaw > 0 ? spanRaw * 0.2 : Math.max(1, Math.abs(maxV) * 0.1);
  const lo = minV - pad;
  const hi = maxV + pad;
  const span = Math.max(1e-6, hi - lo);
  const innerW = Math.max(1, width - padX * 2);
  const innerH = Math.max(1, height - padY * 2);
  const baseY = height - 4;

  const pts = arr.map((v, i) => {
    const x = arr.length > 1 ? padX + (i / (arr.length - 1)) * innerW : width / 2;
    const y = padY + innerH - ((v - lo) / span) * innerH;
    return [x, y];
  });

  const lineD = pts.length > 1
    ? pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ')
    : '';
  const areaD = pts.length > 1
    ? `${lineD} L${pts[pts.length - 1][0].toFixed(1)},${baseY.toFixed(1)} L${pts[0][0].toFixed(1)},${baseY.toFixed(1)} Z`
    : '';
  const last = pts[pts.length - 1];

  return {
    hasData: true,
    count: arr.length,
    minV,
    avgV,
    maxV,
    lineD,
    areaD,
    lastX: last[0].toFixed(1),
    lastY: last[1].toFixed(1),
  };
}

/**
 * Validate and coerce an operator write input against tag dataType and write bounds.
 *
 * @param {unknown} rawValue
 * @param {string} dataType
 * @param {number | null | undefined} writeMin
 * @param {number | null | undefined} writeMax
 */
export function parseWritePayload(rawValue, dataType, writeMin, writeMax) {
  const dt = String(dataType || '').toLowerCase();
  const trimmed = String(rawValue ?? '').trim();
  if (!trimmed) {
    return { ok: false, error: 'Enter a value to write.' };
  }

  if (dt === 'bool' || dt === 'boolean') {
    const lc = trimmed.toLowerCase();
    if (lc === 'true' || lc === '1' || lc === 'on') return { ok: true, value: true };
    if (lc === 'false' || lc === '0' || lc === 'off') return { ok: true, value: false };
    return { ok: false, error: 'Boolean tag requires true/false or 1/0.' };
  }

  if (
    dt.includes('int') ||
    dt.includes('float') ||
    dt.includes('double') ||
    dt.includes('real') ||
    dt === 'number' ||
    dt === 'numeric' ||
    dt === 'word' ||
    dt === 'dword'
  ) {
    const num = Number(trimmed);
    if (!Number.isFinite(num)) {
      return { ok: false, error: `Invalid numeric value for ${dataType}.` };
    }
    if (writeMin !== null && writeMin !== undefined && Number.isFinite(Number(writeMin)) && num < Number(writeMin)) {
      return { ok: false, error: `Value ${num} is below minimum limit (${writeMin}).` };
    }
    if (writeMax !== null && writeMax !== undefined && Number.isFinite(Number(writeMax)) && num > Number(writeMax)) {
      return { ok: false, error: `Value ${num} exceeds maximum limit (${writeMax}).` };
    }
    return { ok: true, value: num };
  }

  return { ok: true, value: trimmed };
}
