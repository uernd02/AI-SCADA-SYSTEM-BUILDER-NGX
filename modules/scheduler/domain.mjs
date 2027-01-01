// Pure domain logic for the Scheduler module.
// STRICTLY PURE: zero DB, zero HTTP, zero fs, zero cross-module imports, zero artificial caps.

export const DEFAULT_TIMEZONE = 'Asia/Dhaka';

export const VALID_RECURRENCE_TYPES = Object.freeze(['once', 'daily', 'weekly', 'interval']);

export const DAY_LABELS = Object.freeze(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);

const WEEKDAY_TO_INDEX = Object.freeze({
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
});

const NUMERIC_DATA_TYPES = Object.freeze(
  new Set(['uint16', 'int16', 'uint32', 'int32', 'float32', 'float64', 'number'])
);

const BOOLEAN_DATA_TYPES = Object.freeze(new Set(['bool', 'boolean']));

const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

const formatterCache = new Map();

function getFormatter(timeZone) {
  let fmt = formatterCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatterCache.set(timeZone, fmt);
  }
  return fmt;
}

/**
 * Validate whether a timezone string is a valid IANA timezone identifier.
 *
 * @param {string} tz
 * @returns {boolean}
 */
export function isValidTimezone(tz) {
  if (typeof tz !== 'string' || !tz.trim()) return false;
  try {
    getFormatter(tz.trim());
    return true;
  } catch {
    return false;
  }
}

/**
 * Extract wall-clock calendar & time parts for a UTC timestamp in an IANA timezone.
 *
 * @param {number} epochMs
 * @param {string} [timeZone='Asia/Dhaka']
 */
export function getZonedParts(epochMs, timeZone = DEFAULT_TIMEZONE) {
  const tz = isValidTimezone(timeZone) ? timeZone.trim() : DEFAULT_TIMEZONE;
  const parts = getFormatter(tz).formatToParts(new Date(epochMs));
  const map = {};
  for (let i = 0; i < parts.length; i++) {
    map[parts[i].type] = parts[i].value;
  }
  const rawHour = Number(map.hour);
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    weekday: WEEKDAY_TO_INDEX[map.weekday] ?? 0,
    hour: rawHour === 24 ? 0 : rawHour,
    minute: Number(map.minute),
    second: Number(map.second),
  };
}

/**
 * Convert a wall-clock date/time in an IANA timezone to UTC epoch milliseconds.
 *
 * @param {{ year: number, month: number, day: number, hour: number, minute: number, second?: number }} local
 * @param {string} [timeZone='Asia/Dhaka']
 * @returns {number}
 */
export function zonedDateTimeToUtcMs({ year, month, day, hour, minute, second = 0 }, timeZone = DEFAULT_TIMEZONE) {
  const tz = isValidTimezone(timeZone) ? timeZone.trim() : DEFAULT_TIMEZONE;
  const targetAsUtc = Date.UTC(year, month - 1, day, hour, minute, second, 0);
  let guess = targetAsUtc;

  for (let i = 0; i < 3; i++) {
    const p = getZonedParts(guess, tz);
    const actualAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second, 0);
    const diff = actualAsUtc - targetAsUtc;
    if (diff === 0) break;
    guess -= diff;
  }
  return guess;
}

function addCalendarDays(year, month, day, deltaDays) {
  const dt = new Date(Date.UTC(year, month - 1, day + deltaDays, 0, 0, 0, 0));
  return {
    year: dt.getUTCFullYear(),
    month: dt.getUTCMonth() + 1,
    day: dt.getUTCDate(),
  };
}

function parseHhmm(timeHhmm) {
  if (typeof timeHhmm !== 'string') return null;
  const m = HHMM_RE.exec(timeHhmm.trim());
  if (!m) return null;
  return { hour: Number(m[1]), minute: Number(m[2]) };
}

function normalizeDaysArray(rawDays) {
  if (!Array.isArray(rawDays)) return [];
  const set = new Set();
  for (let i = 0; i < rawDays.length; i++) {
    const n = Number(rawDays[i]);
    if (Number.isInteger(n) && n >= 0 && n <= 6) {
      set.add(n);
    }
  }
  return [...set].sort((a, b) => a - b);
}

function toFiniteNumberOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Determine whether a tag metadata object is writable.
 *
 * @param {Record<string, any> | null | undefined} tagMeta
 * @returns {boolean}
 */
export function isTagWritable(tagMeta) {
  if (!tagMeta || typeof tagMeta !== 'object') return false;
  if (tagMeta.enabled === false) return false;
  const access = String(tagMeta.access || '').trim().toLowerCase();
  return tagMeta.writeEnabled === true || access === 'write' || access === 'read-write';
}

/**
 * Validate and coerce a scheduled write value against the target real tag's data type & safety bounds.
 *
 * @param {any} rawValue
 * @param {Record<string, any>} tagMeta
 * @returns {{ ok: boolean, value: any, error?: string }}
 */
export function validateWriteValueForTag(rawValue, tagMeta) {
  if (!tagMeta || typeof tagMeta !== 'object') {
    return { ok: false, value: null, error: 'Target tag metadata is required.' };
  }
  if (!isTagWritable(tagMeta)) {
    return { ok: false, value: null, error: `Target tag "${tagMeta.tag || tagMeta.tagName || ''}" is not writable.` };
  }
  if (rawValue === undefined || rawValue === null || (typeof rawValue === 'string' && rawValue.trim() === '')) {
    return { ok: false, value: null, error: 'Write value is required.' };
  }

  const dataType = String(tagMeta.dataType || tagMeta.type || 'number').trim().toLowerCase();

  if (BOOLEAN_DATA_TYPES.has(dataType)) {
    if (typeof rawValue === 'boolean') return { ok: true, value: rawValue };
    if (rawValue === 1 || rawValue === '1' || String(rawValue).trim().toLowerCase() === 'true') {
      return { ok: true, value: true };
    }
    if (rawValue === 0 || rawValue === '0' || String(rawValue).trim().toLowerCase() === 'false') {
      return { ok: true, value: false };
    }
    return { ok: false, value: null, error: `Tag "${tagMeta.tag}" expects a boolean value (true/false or 1/0).` };
  }

  if (NUMERIC_DATA_TYPES.has(dataType)) {
    const num = Number(rawValue);
    if (!Number.isFinite(num)) {
      return { ok: false, value: null, error: `Tag "${tagMeta.tag}" expects a finite numeric write value.` };
    }
    const min = toFiniteNumberOrNull(tagMeta.writeMin);
    const max = toFiniteNumberOrNull(tagMeta.writeMax);
    if (min !== null && num < min) {
      return {
        ok: false,
        value: null,
        error: `Write value ${num} for "${tagMeta.tag}" is below safety minimum (${min}).`,
      };
    }
    if (max !== null && num > max) {
      return {
        ok: false,
        value: null,
        error: `Write value ${num} for "${tagMeta.tag}" exceeds safety maximum (${max}).`,
      };
    }
    return { ok: true, value: num };
  }

  // Fallback for string or custom types: also enforce numeric bounds if both value and bounds are numeric
  const min = toFiniteNumberOrNull(tagMeta.writeMin);
  const max = toFiniteNumberOrNull(tagMeta.writeMax);
  if ((min !== null || max !== null) && typeof rawValue !== 'boolean') {
    const num = Number(rawValue);
    if (Number.isFinite(num)) {
      if (min !== null && num < min) {
        return {
          ok: false,
          value: null,
          error: `Write value ${num} for "${tagMeta.tag}" is below safety minimum (${min}).`,
        };
      }
      if (max !== null && num > max) {
        return {
          ok: false,
          value: null,
          error: `Write value ${num} for "${tagMeta.tag}" exceeds safety maximum (${max}).`,
        };
      }
    }
  }

  return { ok: true, value: typeof rawValue === 'string' ? rawValue.trim() : rawValue };
}

/**
 * Pure schedule validator and normalizer.
 * New schedules default to enabled: false unless explicitly enabled === true.
 *
 * @param {Record<string, any>} input
 * @param {Record<string, any> | null} targetTagMeta
 */
export function validateScheduleInput(input, targetTagMeta) {
  const errors = [];
  const projectId = String(input?.projectId || '').trim();
  const name = String(input?.name || '').trim();

  if (!projectId) errors.push('projectId is required.');
  if (!name) errors.push('Schedule name is required.');
  if (name.length > 140) errors.push('Schedule name must be 140 characters or fewer.');

  if (!targetTagMeta) {
    errors.push('Selected target tag does not exist in this project\'s registered communication mappings.');
  } else if (!isTagWritable(targetTagMeta)) {
    errors.push(`Tag "${targetTagMeta.tag}" is not write-enabled (writeEnabled must be true).`);
  }

  let coercedValue = null;
  if (targetTagMeta && isTagWritable(targetTagMeta)) {
    const valCheck = validateWriteValueForTag(input?.writeValue ?? input?.value, targetTagMeta);
    if (!valCheck.ok) {
      errors.push(valCheck.error);
    } else {
      coercedValue = valCheck.value;
    }
  }

  let priority = null;
  if (input?.priority !== undefined && input?.priority !== null && input?.priority !== '') {
    const p = Number(input.priority);
    if (!Number.isInteger(p) || p < 1 || p > 16) {
      errors.push('priority must be an integer between 1 and 16 when specified.');
    } else {
      priority = p;
    }
  }

  const recurrenceType = String(input?.recurrenceType || '').trim().toLowerCase();
  if (!VALID_RECURRENCE_TYPES.includes(recurrenceType)) {
    errors.push(`recurrenceType must be one of: ${VALID_RECURRENCE_TYPES.join(', ')}.`);
  }

  const rawTz = typeof input?.timezone === 'string' && input.timezone.trim()
    ? input.timezone.trim()
    : DEFAULT_TIMEZONE;
  if (!isValidTimezone(rawTz)) {
    errors.push(`Invalid IANA timezone "${rawTz}".`);
  }
  const timezone = isValidTimezone(rawTz) ? rawTz : DEFAULT_TIMEZONE;

  let timeHhmm = null;
  let days = [];
  let intervalMinutes = null;
  let runAtIso = null;

  if (recurrenceType === 'daily') {
    const parsed = parseHhmm(input?.timeHhmm);
    if (!parsed) {
      errors.push('Daily schedules require timeHhmm in 24-hour HH:MM format.');
    } else {
      timeHhmm = `${String(parsed.hour).padStart(2, '0')}:${String(parsed.minute).padStart(2, '0')}`;
    }
  } else if (recurrenceType === 'weekly') {
    const parsed = parseHhmm(input?.timeHhmm);
    if (!parsed) {
      errors.push('Weekly schedules require timeHhmm in 24-hour HH:MM format.');
    } else {
      timeHhmm = `${String(parsed.hour).padStart(2, '0')}:${String(parsed.minute).padStart(2, '0')}`;
    }
    days = normalizeDaysArray(input?.days);
    if (days.length === 0) {
      errors.push('Weekly schedules require at least one day of week (0=Sun .. 6=Sat).');
    }
  } else if (recurrenceType === 'interval') {
    const mins = Number(input?.intervalMinutes);
    if (!Number.isInteger(mins) || mins < 1) {
      errors.push('Interval schedules require intervalMinutes to be an integer >= 1.');
    } else {
      intervalMinutes = mins;
    }
  } else if (recurrenceType === 'once') {
    const rawIso = String(input?.runAtIso || '').trim();
    const parsedMs = rawIso ? Date.parse(rawIso) : NaN;
    if (!rawIso || !Number.isFinite(parsedMs)) {
      errors.push('One-time schedules require a valid runAtIso ISO-8601 date/time.');
    } else {
      runAtIso = new Date(parsedMs).toISOString();
    }
  }

  const enabled = input?.enabled === true;

  return {
    ok: errors.length === 0,
    errors,
    normalized: {
      projectId,
      name,
      deviceId: targetTagMeta ? String(targetTagMeta.deviceId || '') : String(input?.deviceId || ''),
      mappingId: targetTagMeta ? String(targetTagMeta.mappingId || targetTagMeta.tag || '') : String(input?.mappingId || ''),
      tagName: targetTagMeta ? String(targetTagMeta.tag || '') : String(input?.tagName || ''),
      writeValue: coercedValue,
      priority,
      recurrenceType,
      timeHhmm,
      days,
      intervalMinutes,
      runAtIso,
      timezone,
      enabled,
    },
  };
}

/**
 * Compute the next UTC epoch millisecond execution time for a schedule.
 * Returns null if the schedule is disabled, invalid, or a completed one-shot schedule.
 *
 * @param {Record<string, any>} schedule
 * @param {number} [nowMs=Date.now()]
 * @returns {number | null}
 */
export function computeNextRunMs(schedule, nowMs = Date.now()) {
  if (!schedule || typeof schedule !== 'object') return null;
  if (schedule.enabled !== true) return null;

  const refMs = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const type = String(schedule.recurrenceType || '').trim().toLowerCase();
  const tz = isValidTimezone(schedule.timezone) ? schedule.timezone.trim() : DEFAULT_TIMEZONE;

  if (type === 'once') {
    const targetMs = schedule.runAtIso ? Date.parse(schedule.runAtIso) : NaN;
    if (!Number.isFinite(targetMs)) return null;
    if (typeof schedule.lastRunMs === 'number' && Number.isFinite(schedule.lastRunMs) && schedule.lastRunMs >= targetMs) {
      return null;
    }
    return targetMs;
  }

  if (type === 'interval') {
    const mins = Number(schedule.intervalMinutes);
    if (!Number.isInteger(mins) || mins < 1) return null;
    const stepMs = mins * 60_000;
    const lastMs = typeof schedule.lastRunMs === 'number' && Number.isFinite(schedule.lastRunMs)
      ? schedule.lastRunMs
      : null;
    if (lastMs !== null) {
      const candidate = lastMs + stepMs;
      return candidate > refMs ? candidate : refMs + stepMs;
    }
    return refMs + stepMs;
  }

  if (type === 'daily') {
    const parsed = parseHhmm(schedule.timeHhmm);
    if (!parsed) return null;
    const nowLocal = getZonedParts(refMs, tz);
    for (let dayOffset = 0; dayOffset <= 2; dayOffset++) {
      const date = addCalendarDays(nowLocal.year, nowLocal.month, nowLocal.day, dayOffset);
      const candidateMs = zonedDateTimeToUtcMs(
        { year: date.year, month: date.month, day: date.day, hour: parsed.hour, minute: parsed.minute, second: 0 },
        tz
      );
      if (candidateMs > refMs) {
        return candidateMs;
      }
    }
    return null;
  }

  if (type === 'weekly') {
    const parsed = parseHhmm(schedule.timeHhmm);
    const days = normalizeDaysArray(schedule.days);
    if (!parsed || days.length === 0) return null;
    const daySet = new Set(days);
    const nowLocal = getZonedParts(refMs, tz);
    for (let dayOffset = 0; dayOffset <= 8; dayOffset++) {
      const date = addCalendarDays(nowLocal.year, nowLocal.month, nowLocal.day, dayOffset);
      const candidateMs = zonedDateTimeToUtcMs(
        { year: date.year, month: date.month, day: date.day, hour: parsed.hour, minute: parsed.minute, second: 0 },
        tz
      );
      if (candidateMs <= refMs) continue;
      const candParts = getZonedParts(candidateMs, tz);
      if (daySet.has(candParts.weekday)) {
        return candidateMs;
      }
    }
    return null;
  }

  return null;
}

/**
 * Pure check whether an enabled schedule is due at `nowMs`.
 *
 * @param {Record<string, any>} schedule
 * @param {number} [nowMs=Date.now()]
 * @returns {boolean}
 */
export function isDue(schedule, nowMs = Date.now()) {
  if (!schedule || schedule.enabled !== true) return false;
  const nextMs = Number(schedule.nextRunMs);
  if (!Number.isFinite(nextMs)) return false;
  const refMs = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  return nextMs <= refMs;
}

/**
 * Format a compact human-readable description of a schedule's recurrence.
 *
 * @param {Record<string, any>} schedule
 * @returns {string}
 */
export function formatRecurrenceSummary(schedule) {
  if (!schedule) return '';
  const type = String(schedule.recurrenceType || '').toLowerCase();
  if (type === 'daily') return `Daily @ ${schedule.timeHhmm || '00:00'}`;
  if (type === 'weekly') {
    const dayStr = normalizeDaysArray(schedule.days).map((d) => DAY_LABELS[d]).join(', ');
    return `Weekly (${dayStr || '—'}) @ ${schedule.timeHhmm || '00:00'}`;
  }
  if (type === 'interval') {
    const m = Number(schedule.intervalMinutes) || 1;
    return `Every ${m} min`;
  }
  if (type === 'once') {
    return `Once @ ${schedule.runAtIso || '—'}`;
  }
  return type;
}

/**
 * Formula-injection safe RFC-4180 CSV cell escaper.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function csvEscapeCell(value) {
  if (value === null || value === undefined) return '""';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? `"${String(value)}"` : '""';
  }
  if (typeof value === 'boolean') {
    return `"${value ? 'true' : 'false'}"`;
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
 * Export scheduler execution runs into a formula-injection-safe CSV string.
 *
 * @param {Array<Record<string, any>>} runs
 * @returns {string}
 */
export function exportRunsToCsv(runs = []) {
  const headers = [
    'Run ID',
    'Executed At (ISO)',
    'Schedule ID',
    'Schedule Name',
    'Device Name',
    'Tag Name',
    'Written Value',
    'Status',
    'Driver Detail',
  ];

  const lines = [headers.map(csvEscapeCell).join(',')];
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i];
    const iso = typeof r.executedAtMs === 'number' && Number.isFinite(r.executedAtMs)
      ? new Date(r.executedAtMs).toISOString()
      : '';
    lines.push([
      r.id ?? '',
      iso,
      r.scheduleId ?? '',
      r.scheduleName ?? '',
      r.deviceName ?? '',
      r.tagName ?? '',
      r.writeValueText ?? '',
      r.status ?? '',
      r.detail ?? '',
    ].map(csvEscapeCell).join(','));
  }

  return `${lines.join('\r\n')}\r\n`;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Export scheduler execution runs into a clean printable HTML report (XSS-safe).
 *
 * @param {Array<Record<string, any>>} runs
 * @param {{ projectId?: string, projectName?: string, generatedAt?: string, timezone?: string }} [meta]
 * @returns {string}
 */
export function exportRunsToPrintHtml(runs = [], meta = {}) {
  const generatedAt = meta.generatedAt || new Date().toISOString();
  const projectLabel = meta.projectName || meta.projectId || 'SCADA Project';
  const total = runs.length;
  const okCount = runs.filter((r) => String(r.status).toUpperCase() === 'SUCCESS').length;
  const failCount = total - okCount;

  const rowsHtml = runs.length === 0
    ? '<tr><td colspan="7" style="text-align:center;color:#64748b;padding:18px;">No scheduled write executions recorded yet.</td></tr>'
    : runs.map((r) => {
        const ts = typeof r.executedAtMs === 'number' && Number.isFinite(r.executedAtMs)
          ? new Date(r.executedAtMs).toISOString()
          : '—';
        const ok = String(r.status).toUpperCase() === 'SUCCESS';
        const badgeStyle = ok
          ? 'background:#dcfce7;color:#166534;border:1px solid #86efac;'
          : 'background:#fee2e2;color:#991b1b;border:1px solid #fca5a5;';
        return `<tr>
          <td class="mono">${escapeHtml(ts)}</td>
          <td>${escapeHtml(r.scheduleName)}</td>
          <td>${escapeHtml(r.deviceName || '—')}</td>
          <td class="mono">${escapeHtml(r.tagName)}</td>
          <td class="mono">${escapeHtml(r.writeValueText ?? '')}</td>
          <td><span class="badge" style="${badgeStyle}">${escapeHtml(r.status)}</span></td>
          <td>${escapeHtml(r.detail || '—')}</td>
        </tr>`;
      }).join('\n');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Scheduler Execution Report — ${escapeHtml(projectLabel)}</title>
  <style>
    body { font-family: 'Segoe UI', system-ui, sans-serif; color: #0f172a; margin: 24px; font-size: 12px; }
    h1 { font-size: 18px; margin: 0 0 4px; }
    .meta { color: #475569; margin-bottom: 14px; font-size: 11px; }
    .kpis { display: flex; gap: 12px; margin-bottom: 14px; }
    .kpi { border: 1px solid #cbd5e1; padding: 8px 12px; min-width: 120px; }
    .kpi-l { font-size: 10px; text-transform: uppercase; color: #64748b; font-weight: 700; }
    .kpi-v { font-size: 18px; font-weight: 700; margin-top: 2px; font-family: ui-monospace, monospace; }
    table { width: 100%; border-collapse: collapse; }
    th, td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: left; vertical-align: top; }
    th { background: #f1f5f9; font-size: 10px; text-transform: uppercase; letter-spacing: 0.04em; color: #334155; }
    .mono { font-family: ui-monospace, Consolas, monospace; font-size: 11px; }
    .badge { display: inline-block; padding: 1px 6px; border-radius: 2px; font-weight: 700; font-size: 10px; }
    @media print { body { margin: 10mm; } }
  </style>
</head>
<body>
  <h1>SCADA Scheduler Execution Report</h1>
  <div class="meta">Project: <strong>${escapeHtml(projectLabel)}</strong> · Generated: ${escapeHtml(generatedAt)}</div>
  <div class="kpis">
    <div class="kpi"><div class="kpi-l">Total Runs</div><div class="kpi-v">${total}</div></div>
    <div class="kpi"><div class="kpi-l">Succeeded</div><div class="kpi-v" style="color:#047857;">${okCount}</div></div>
    <div class="kpi"><div class="kpi-l">Failed</div><div class="kpi-v" style="color:#b91c1c;">${failCount}</div></div>
  </div>
  <table>
    <thead>
      <tr>
        <th>Executed At (UTC)</th>
        <th>Schedule</th>
        <th>Device</th>
        <th>Tag</th>
        <th>Written Value</th>
        <th>Status</th>
        <th>Driver Detail</th>
      </tr>
    </thead>
    <tbody>
      ${rowsHtml}
    </tbody>
  </table>
</body>
</html>`;
}
