// Pure domain logic for MERGE AI SCADA Reports module.
// STRICTLY PURE: zero DB, zero HTTP, zero fs, zero cross-module imports, zero external npm packages.
// Includes self-contained Node.js built-in (node:zlib) OpenXML (.xlsx) multi-sheet workbook generator.

import { deflateRawSync } from 'node:zlib';

export const VALID_REPORT_FORMATS = Object.freeze(['xlsx', 'csv', 'html', 'json']);
export const VALID_SCHEDULE_CADENCES = Object.freeze(['hourly', 'shift-8h', 'daily', 'weekly', 'monthly']);
export const DEFAULT_TIMEZONE = 'Asia/Dhaka';

const DEFAULT_RANGE_MS = 24 * 60 * 60 * 1000;

/**
 * Format an epoch millisecond timestamp in the specified IANA timezone.
 *
 * @param {number | null | undefined} ms
 * @param {string} [timezone='Asia/Dhaka']
 * @returns {string}
 */
export function formatTimestampInTz(ms, timezone = DEFAULT_TIMEZONE) {
  if (ms === null || ms === undefined || !Number.isFinite(Number(ms))) return '';
  const date = new Date(Number(ms));
  if (Number.isNaN(date.getTime())) return '';
  const tz = typeof timezone === 'string' && timezone.trim() ? timezone.trim() : DEFAULT_TIMEZONE;
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).formatToParts(date);
    const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
    const hour = map.hour === '24' ? '00' : (map.hour || '00');
    return `${map.year}-${map.month}-${map.day} ${hour}:${map.minute}:${map.second}`;
  } catch {
    return date.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
  }
}

/**
 * Validate and normalize timezone string (falls back to DEFAULT_TIMEZONE if invalid).
 *
 * @param {unknown} rawTz
 * @returns {string}
 */
export function normalizeTimezone(rawTz) {
  const candidate = typeof rawTz === 'string' ? rawTz.trim() : '';
  if (!candidate) return DEFAULT_TIMEZONE;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: candidate }).format(new Date(0));
    return candidate;
  } catch {
    return DEFAULT_TIMEZONE;
  }
}

/**
 * Parse a timestamp parameter (epoch ms number, numeric string, or ISO date string).
 *
 * @param {unknown} raw
 * @returns {number | null}
 */
export function parseTimestampParam(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.floor(raw);
  const str = String(raw).trim();
  if (!str) return null;
  if (/^-?\d+(?:\.\d+)?$/.test(str)) {
    const num = Number(str);
    return Number.isFinite(num) ? Math.floor(num) : null;
  }
  const parsed = Date.parse(str);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Normalize report time range (defaults to last 24h if omitted).
 *
 * @param {{ fromMs?: unknown, toMs?: unknown, nowMs?: number }} [params]
 * @returns {{ fromMs: number, toMs: number }}
 */
export function normalizeReportRange({ fromMs, toMs, nowMs = Date.now() } = {}) {
  const now = Number.isFinite(Number(nowMs)) ? Math.floor(Number(nowMs)) : Date.now();
  let end = parseTimestampParam(toMs);
  let start = parseTimestampParam(fromMs);

  if (end === null) end = now;
  if (start === null) start = end - DEFAULT_RANGE_MS;
  if (start > end) {
    const tmp = start;
    start = end;
    end = tmp;
  }
  return { fromMs: start, toMs: end };
}

/**
 * Normalize optional tag filter (array or comma-separated string).
 *
 * @param {unknown} rawTags
 * @returns {string[]}
 */
export function normalizeTagFilter(rawTags) {
  const list = Array.isArray(rawTags)
    ? rawTags
    : (typeof rawTags === 'string' ? rawTags.split(',') : []);
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const tag = String(item || '').trim();
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
  }
  return out;
}

/**
 * Normalize a report format string.
 *
 * @param {unknown} rawFormat
 * @returns {'xlsx' | 'csv' | 'html' | 'json'}
 */
export function normalizeReportFormat(rawFormat) {
  const fmt = String(rawFormat || 'xlsx').trim().toLowerCase();
  return VALID_REPORT_FORMATS.includes(fmt) ? /** @type {'xlsx' | 'csv' | 'html' | 'json'} */ (fmt) : 'xlsx';
}

/**
 * Validate and normalize a report schedule payload.
 *
 * @param {Record<string, any>} raw
 */
export function normalizeScheduleInput(raw = {}) {
  const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 120) : '';
  if (!name) {
    throw Object.assign(new Error('Schedule name is required.'), { status: 400 });
  }
  const rawCadence = String(raw.cadence || 'daily').trim().toLowerCase();
  if (!VALID_SCHEDULE_CADENCES.includes(rawCadence)) {
    throw Object.assign(
      new Error(`Invalid cadence "${rawCadence}". Expected one of: ${VALID_SCHEDULE_CADENCES.join(', ')}.`),
      { status: 400 }
    );
  }
  const rawFmt = String(raw.format || 'xlsx').trim().toLowerCase();
  if (!VALID_REPORT_FORMATS.includes(rawFmt)) {
    throw Object.assign(
      new Error(`Invalid format "${rawFmt}". Expected one of: ${VALID_REPORT_FORMATS.join(', ')}.`),
      { status: 400 }
    );
  }
  const timezone = normalizeTimezone(raw.timezone);
  const enabled = raw.enabled === undefined ? true : Boolean(raw.enabled);
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim().slice(0, 80) : null;

  return {
    id,
    name,
    cadence: rawCadence,
    format: rawFmt,
    timezone,
    enabled,
  };
}

/**
 * Sanitize a string for safe file downloads.
 *
 * @param {string} input
 * @returns {string}
 */
export function sanitizeFilenameSegment(input) {
  const cleaned = String(input || 'report')
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return cleaned || 'report';
}

function roundNum(val, decimals = 4) {
  if (typeof val !== 'number' || !Number.isFinite(val)) return null;
  const factor = 10 ** decimals;
  return Math.round(val * factor) / factor;
}

/**
 * Pure aggregation: compute per-tag metrics strictly from real registered tags & recorded samples.
 *
 * @param {Array<{ tag: string, deviceName?: string, protocol?: string, unit?: string, dataType?: string, quality?: string, value?: unknown }>} projectTags
 * @param {Array<{ tag: string, deviceName?: string, protocol?: string, unit?: string, dataType?: string, tsMs: number, valNum: number | null, valText: string | null, quality: string }>} samples
 * @param {string[]} [tagFilter=[]]
 */
export function summarizeTagMetrics(projectTags = [], samples = [], tagFilter = []) {
  const filterSet = Array.isArray(tagFilter) && tagFilter.length > 0 ? new Set(tagFilter) : null;

  /** @type {Map<string, any>} */
  const accMap = new Map();

  const ensureEntry = (tagName, meta = {}) => {
    if (!accMap.has(tagName)) {
      accMap.set(tagName, {
        tag: tagName,
        deviceName: meta.deviceName || '',
        protocol: meta.protocol || '',
        unit: meta.unit || '',
        dataType: meta.dataType || '',
        liveQuality: meta.liveQuality || '',
        liveValue: meta.liveValue !== undefined ? meta.liveValue : null,
        count: 0,
        numericCount: 0,
        sum: 0,
        min: null,
        max: null,
        firstTsMs: null,
        firstValue: null,
        lastTsMs: null,
        lastValue: null,
        goodCount: 0,
        badCount: 0,
        staleCount: 0,
        disconnectedCount: 0,
      });
    } else {
      const entry = accMap.get(tagName);
      if (!entry.deviceName && meta.deviceName) entry.deviceName = meta.deviceName;
      if (!entry.protocol && meta.protocol) entry.protocol = meta.protocol;
      if (!entry.unit && meta.unit) entry.unit = meta.unit;
      if (!entry.dataType && meta.dataType) entry.dataType = meta.dataType;
    }
    return accMap.get(tagName);
  };

  for (const t of projectTags) {
    if (!t || !t.tag) continue;
    if (filterSet && !filterSet.has(t.tag)) continue;
    ensureEntry(t.tag, {
      deviceName: t.deviceName || t.deviceId || '',
      protocol: t.protocol || '',
      unit: t.unit || '',
      dataType: t.dataType || '',
      liveQuality: t.quality || '',
      liveValue: t.value,
    });
  }

  for (const s of samples) {
    if (!s || !s.tag) continue;
    if (filterSet && !filterSet.has(s.tag)) continue;
    const entry = ensureEntry(s.tag, {
      deviceName: s.deviceName || '',
      protocol: s.protocol || '',
      unit: s.unit || '',
      dataType: s.dataType || '',
    });

    entry.count++;
    const q = String(s.quality || 'UNKNOWN').toUpperCase();
    if (q === 'GOOD') entry.goodCount++;
    else if (q === 'STALE') entry.staleCount++;
    else if (q === 'DISCONNECTED') entry.disconnectedCount++;
    else entry.badCount++;

    const displayVal = s.valNum !== null && s.valNum !== undefined && Number.isFinite(Number(s.valNum))
      ? Number(s.valNum)
      : (s.valText !== null && s.valText !== undefined ? s.valText : null);

    if (typeof displayVal === 'number' && Number.isFinite(displayVal)) {
      entry.numericCount++;
      entry.sum += displayVal;
      if (entry.min === null || displayVal < entry.min) entry.min = displayVal;
      if (entry.max === null || displayVal > entry.max) entry.max = displayVal;
    }

    const ts = Number(s.tsMs);
    if (Number.isFinite(ts)) {
      if (entry.firstTsMs === null || ts < entry.firstTsMs) {
        entry.firstTsMs = ts;
        entry.firstValue = displayVal;
      }
      if (entry.lastTsMs === null || ts >= entry.lastTsMs) {
        entry.lastTsMs = ts;
        entry.lastValue = displayVal;
      }
    }
  }

  let totalSamples = 0;
  let totalGood = 0;
  let totalBad = 0;
  let tagsWithData = 0;

  const tagMetrics = [...accMap.values()]
    .sort((a, b) => a.tag.localeCompare(b.tag))
    .map((e) => {
      totalSamples += e.count;
      totalGood += e.goodCount;
      totalBad += e.badCount + e.staleCount + e.disconnectedCount;
      if (e.count > 0) tagsWithData++;

      const avg = e.numericCount > 0 ? roundNum(e.sum / e.numericCount, 4) : null;
      const min = e.min !== null ? roundNum(e.min, 4) : null;
      const max = e.max !== null ? roundNum(e.max, 4) : null;
      const goodPct = e.count > 0 ? roundNum((e.goodCount / e.count) * 100, 1) : null;

      return {
        tag: e.tag,
        deviceName: e.deviceName,
        protocol: e.protocol,
        unit: e.unit,
        dataType: e.dataType,
        liveQuality: e.liveQuality,
        liveValue: e.liveValue,
        count: e.count,
        numericCount: e.numericCount,
        min,
        max,
        avg,
        firstValue: e.firstValue,
        lastValue: e.lastValue,
        lastTsMs: e.lastTsMs,
        goodCount: e.goodCount,
        badCount: e.badCount,
        staleCount: e.staleCount,
        disconnectedCount: e.disconnectedCount,
        goodPct,
      };
    });

  return {
    tagMetrics,
    totals: {
      totalTags: tagMetrics.length,
      tagsWithData,
      totalSamples,
      goodSamples: totalGood,
      badSamples: totalBad,
      overallGoodPct: totalSamples > 0 ? roundNum((totalGood / totalSamples) * 100, 1) : null,
    },
  };
}

/**
 * Pure aggregation: summarize alarm events by severity, state, and top tags.
 *
 * @param {Array<{ severity?: string, state?: string, tag?: string }>} alarmEvents
 */
export function summarizeAlarms(alarmEvents = []) {
  const bySeverity = {
    CRITICAL: 0,
    HIGH: 0,
    MEDIUM: 0,
    LOW: 0,
    DIAGNOSTIC: 0,
    OTHER: 0,
  };
  /** @type {Record<string, number>} */
  const byState = {};
  /** @type {Map<string, number>} */
  const tagCounts = new Map();

  for (const evt of alarmEvents) {
    if (!evt) continue;
    const sev = String(evt.severity || 'MEDIUM').toUpperCase();
    if (Object.prototype.hasOwnProperty.call(bySeverity, sev)) {
      bySeverity[sev]++;
    } else {
      bySeverity.OTHER++;
    }

    const st = String(evt.state || 'UNKNOWN').toUpperCase();
    byState[st] = (byState[st] || 0) + 1;

    if (evt.tag) {
      tagCounts.set(evt.tag, (tagCounts.get(evt.tag) || 0) + 1);
    }
  }

  const topTags = [...tagCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 10)
    .map(([tag, count]) => ({ tag, count }));

  return {
    totalEvents: alarmEvents.length,
    bySeverity,
    byState,
    topTags,
  };
}

/**
 * Formula-injection safe CSV cell encoder (pure).
 *
 * @param {unknown} value
 * @returns {string}
 */
export function safeCsvCell(value) {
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

function csvRow(cells) {
  return cells.map(safeCsvCell).join(',');
}

/**
 * Generate a formula-safe UTF-8 CSV report (with BOM for Excel UTF-8 compatibility).
 *
 * @param {Record<string, any>} model
 * @returns {string}
 */
export function buildReportCsv(model) {
  const tz = model.timezone || DEFAULT_TIMEZONE;
  const lines = [];

  lines.push(csvRow(['SECTION', 'FIELD', 'VALUE']));
  lines.push(csvRow(['METADATA', 'Report Title', model.title]));
  lines.push(csvRow(['METADATA', 'Project Name', model.projectName]));
  lines.push(csvRow(['METADATA', 'Project ID', model.projectId]));
  lines.push(csvRow(['METADATA', 'From', formatTimestampInTz(model.fromMs, tz)]));
  lines.push(csvRow(['METADATA', 'To', formatTimestampInTz(model.toMs, tz)]));
  lines.push(csvRow(['METADATA', 'Timezone', tz]));
  lines.push(csvRow(['METADATA', 'Generated At', formatTimestampInTz(model.generatedAtMs, tz)]));
  lines.push(csvRow(['METADATA', 'Devices Configured', model.devices.length]));
  lines.push(csvRow(['METADATA', 'Monitored Tags', model.totals.totalTags]));
  lines.push(csvRow(['METADATA', 'Recorded Samples', model.totals.totalSamples]));
  lines.push(csvRow(['METADATA', 'Overall Good %', model.totals.overallGoodPct ?? 'N/A']));
  lines.push(csvRow(['METADATA', 'Alarm Events', model.alarmSummary.totalEvents]));
  lines.push('');

  lines.push(csvRow(['TAG METRICS SUMMARY']));
  lines.push(csvRow(['Tag', 'Device', 'Protocol', 'Unit', 'Samples', 'Min', 'Max', 'Avg', 'Last Value', 'Good %', 'Good Count', 'Bad Count', 'Stale Count', 'Disconnected Count', 'Live Quality']));
  for (const m of model.tagMetrics) {
    lines.push(csvRow([
      m.tag,
      m.deviceName,
      m.protocol,
      m.unit,
      m.count,
      m.min ?? '',
      m.max ?? '',
      m.avg ?? '',
      m.lastValue ?? '',
      m.goodPct !== null ? `${m.goodPct}%` : 'N/A',
      m.goodCount,
      m.badCount,
      m.staleCount,
      m.disconnectedCount,
      m.liveQuality || '',
    ]));
  }
  lines.push('');

  lines.push(csvRow(['ALARM EVENTS']));
  lines.push(csvRow(['Timestamp', 'Severity', 'State', 'Tag', 'Rule', 'Value', 'Threshold', 'Actor', 'Message']));
  for (const a of model.alarmEvents) {
    lines.push(csvRow([
      formatTimestampInTz(a.tsMs, tz),
      a.severity,
      a.state,
      a.tag,
      a.ruleName,
      a.value ?? '',
      a.threshold ?? '',
      a.actor || '',
      a.message || '',
    ]));
  }
  lines.push('');

  lines.push(csvRow(['RAW HISTORIAN SAMPLES']));
  lines.push(csvRow(['Timestamp', 'Tag', 'Device', 'Value', 'Unit', 'Quality']));
  for (const s of model.samples) {
    const val = s.valNum !== null && s.valNum !== undefined ? s.valNum : (s.valText ?? '');
    lines.push(csvRow([
      formatTimestampInTz(s.tsMs, tz),
      s.tag,
      s.deviceName || '',
      val,
      s.unit || '',
      s.quality,
    ]));
  }

  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtNum(val) {
  if (val === null || val === undefined || val === '') return '—';
  if (typeof val === 'number' && Number.isFinite(val)) return String(roundNum(val, 4));
  return String(val);
}

/**
 * Generate a clean ISA-101 Print-to-PDF Industrial HTML report.
 *
 * @param {Record<string, any>} model
 * @returns {string}
 */
export function buildReportHtml(model) {
  const tz = model.timezone || DEFAULT_TIMEZONE;
  const fromStr = formatTimestampInTz(model.fromMs, tz);
  const toStr = formatTimestampInTz(model.toMs, tz);
  const genStr = formatTimestampInTz(model.generatedAtMs, tz);

  const deviceRows = model.devices.length
    ? model.devices.map((d) => `
      <tr>
        <td><strong>${escapeHtml(d.name || d.id)}</strong></td>
        <td class="mono">${escapeHtml(d.protocol || '—')}</td>
        <td class="mono">${escapeHtml(d.endpoint || '—')}</td>
        <td><span class="pill pill-${escapeHtml(String(d.state || 'disconnected').toLowerCase())}">${escapeHtml(String(d.state || 'disconnected').toUpperCase())}</span></td>
        <td class="mono">${escapeHtml(d.error || '—')}</td>
      </tr>`).join('')
    : `<tr><td colspan="5" class="empty">No industrial devices are configured in this project.</td></tr>`;

  const tagRows = model.tagMetrics.length
    ? model.tagMetrics.map((m) => `
      <tr>
        <td class="mono"><strong>${escapeHtml(m.tag)}</strong></td>
        <td>${escapeHtml(m.deviceName || '—')}</td>
        <td class="mono">${escapeHtml(m.unit || '—')}</td>
        <td class="num">${m.count}</td>
        <td class="num">${escapeHtml(fmtNum(m.min))}</td>
        <td class="num">${escapeHtml(fmtNum(m.max))}</td>
        <td class="num">${escapeHtml(fmtNum(m.avg))}</td>
        <td class="num">${escapeHtml(fmtNum(m.lastValue))}</td>
        <td class="num">${m.goodPct !== null ? `${m.goodPct}%` : '—'}</td>
        <td class="num">${m.badCount + m.staleCount + m.disconnectedCount}</td>
      </tr>`).join('')
    : `<tr><td colspan="10" class="empty">No registered tags or recorded samples found for this selection.</td></tr>`;

  const sevOrder = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'DIAGNOSTIC', 'OTHER'];
  const alarmSummaryBadges = sevOrder
    .map((sev) => `<span class="sev-box sev-${sev.toLowerCase()}">${sev}: <strong>${model.alarmSummary.bySeverity[sev] || 0}</strong></span>`)
    .join('');

  const alarmRows = model.alarmEvents.length
    ? model.alarmEvents.map((a) => `
      <tr>
        <td class="mono nowrap">${escapeHtml(formatTimestampInTz(a.tsMs, tz))}</td>
        <td><span class="pill pill-${escapeHtml(String(a.severity || 'medium').toLowerCase())}">${escapeHtml(a.severity)}</span></td>
        <td class="mono">${escapeHtml(a.state)}</td>
        <td class="mono">${escapeHtml(a.tag || '—')}</td>
        <td>${escapeHtml(a.ruleName || '—')}</td>
        <td class="num">${escapeHtml(fmtNum(a.value))}</td>
        <td class="num">${escapeHtml(fmtNum(a.threshold))}</td>
        <td>${escapeHtml(a.message || '—')}</td>
      </tr>`).join('')
    : `<tr><td colspan="8" class="empty">${model.alarmsAvailable ? 'No alarm events occurred during the selected period.' : 'Alarm events table is not present in this runtime.'}</td></tr>`;

  const sampleRows = model.samples.length
    ? model.samples.map((s) => {
        const val = s.valNum !== null && s.valNum !== undefined ? fmtNum(s.valNum) : (s.valText ?? '—');
        return `
      <tr>
        <td class="mono nowrap">${escapeHtml(formatTimestampInTz(s.tsMs, tz))}</td>
        <td class="mono">${escapeHtml(s.tag)}</td>
        <td>${escapeHtml(s.deviceName || '—')}</td>
        <td class="num">${escapeHtml(val)}</td>
        <td class="mono">${escapeHtml(s.unit || '—')}</td>
        <td><span class="pill pill-${escapeHtml(String(s.quality || 'unknown').toLowerCase())}">${escapeHtml(s.quality)}</span></td>
      </tr>`;
      }).join('')
    : `<tr><td colspan="6" class="empty">${model.historianAvailable ? 'No historian samples were recorded in the selected date range.' : 'Historian samples table is not present in this runtime.'}</td></tr>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(model.title)} — ${escapeHtml(model.projectName)}</title>
  <style>
    @page { size: A4 landscape; margin: 12mm; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 20px 24px;
      font-family: 'Segoe UI', system-ui, -apple-system, sans-serif;
      font-size: 12px;
      line-height: 1.45;
      color: #0F172A;
      background: #FFFFFF;
    }
    .no-print {
      display: flex;
      justify-content: space-between;
      align-items: center;
      background: #F1F5F9;
      border: 1px solid #CBD5E1;
      padding: 10px 14px;
      margin-bottom: 16px;
      border-radius: 3px;
    }
    .print-btn {
      background: #0369A1;
      color: #FFFFFF;
      border: 1px solid #075985;
      padding: 6px 14px;
      font-size: 12px;
      font-weight: 600;
      border-radius: 3px;
      cursor: pointer;
    }
    .print-btn:hover { background: #075985; }
    .report-header {
      border-top: 4px solid #B91C1C;
      border-bottom: 2px solid #0F172A;
      padding: 12px 0 10px;
      margin-bottom: 16px;
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 16px;
      flex-wrap: wrap;
    }
    .report-title { font-size: 20px; font-weight: 700; margin: 0 0 4px; color: #0F172A; }
    .report-sub { font-size: 12px; color: #475569; margin: 0; }
    .meta-grid {
      display: grid;
      grid-template-columns: auto auto;
      gap: 3px 16px;
      font-size: 11px;
      text-align: right;
    }
    .meta-label { color: #64748B; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; }
    .meta-val { font-family: Consolas, ui-monospace, monospace; color: #0F172A; font-weight: 600; }
    .kpi-strip {
      display: grid;
      grid-template-columns: repeat(5, minmax(0, 1fr));
      gap: 8px;
      margin-bottom: 16px;
    }
    .kpi {
      border: 1px solid #CBD5E1;
      background: #F8FAFC;
      padding: 8px 10px;
      border-radius: 2px;
    }
    .kpi-label { font-size: 10px; text-transform: uppercase; letter-spacing: 0.05em; color: #475569; font-weight: 700; }
    .kpi-value { font-family: Consolas, ui-monospace, monospace; font-size: 18px; font-weight: 700; margin-top: 2px; }
    h2 {
      font-size: 13px;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: #1E293B;
      border-bottom: 1px solid #CBD5E1;
      padding-bottom: 4px;
      margin: 18px 0 8px;
      page-break-after: avoid;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 11px;
      margin-bottom: 12px;
    }
    thead { display: table-header-group; }
    tr { page-break-inside: avoid; }
    th {
      background: #F1F5F9;
      color: #334155;
      font-size: 10px;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      text-align: left;
      padding: 6px 7px;
      border: 1px solid #CBD5E1;
    }
    td {
      padding: 5px 7px;
      border: 1px solid #E2E8F0;
      vertical-align: top;
    }
    tbody tr:nth-child(even) { background: #FAFBFD; }
    .mono { font-family: Consolas, ui-monospace, monospace; }
    .num { font-family: Consolas, ui-monospace, monospace; text-align: right; white-space: nowrap; }
    .nowrap { white-space: nowrap; }
    .empty { text-align: center; color: #64748B; font-style: italic; padding: 14px; }
    .pill {
      display: inline-block;
      padding: 1px 6px;
      border-radius: 2px;
      font-family: Consolas, ui-monospace, monospace;
      font-size: 10px;
      font-weight: 700;
      border: 1px solid #CBD5E1;
      background: #F1F5F9;
      color: #334155;
    }
    .pill-good, .pill-connected { background: #ECFDF5; border-color: #6EE7B7; color: #047857; }
    .pill-stale, .pill-medium, .pill-warn { background: #FFFBEB; border-color: #FCD34D; color: #B45309; }
    .pill-bad, .pill-error, .pill-critical, .pill-high { background: #FEF2F2; border-color: #FCA5A5; color: #B91C1C; }
    .pill-disconnected, .pill-low, .pill-diagnostic { background: #F1F5F9; border-color: #CBD5E1; color: #475569; }
    .sev-strip { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; }
    .sev-box {
      font-family: Consolas, ui-monospace, monospace;
      font-size: 11px;
      padding: 3px 8px;
      border: 1px solid #CBD5E1;
      background: #F8FAFC;
      border-radius: 2px;
    }
    .report-footer {
      margin-top: 20px;
      padding-top: 8px;
      border-top: 1px solid #CBD5E1;
      font-size: 10px;
      color: #64748B;
      display: flex;
      justify-content: space-between;
    }
    @media print {
      body { padding: 0; }
      .no-print { display: none !important; }
      .page-break { page-break-before: always; }
    }
  </style>
</head>
<body>
  <div class="no-print">
    <div><strong>ISA-101 Print-PDF Operational Report</strong> — Use your browser's Print dialog to save as PDF.</div>
    <button class="print-btn" onclick="window.print()">Print / Save as PDF</button>
  </div>

  <header class="report-header">
    <div>
      <h1 class="report-title">${escapeHtml(model.title)}</h1>
      <p class="report-sub">Project: <strong>${escapeHtml(model.projectName)}</strong> (<code>${escapeHtml(model.projectId)}</code>)</p>
    </div>
    <div class="meta-grid">
      <span class="meta-label">Period Start</span><span class="meta-val">${escapeHtml(fromStr)}</span>
      <span class="meta-label">Period End</span><span class="meta-val">${escapeHtml(toStr)}</span>
      <span class="meta-label">Timezone</span><span class="meta-val">${escapeHtml(tz)}</span>
      <span class="meta-label">Generated At</span><span class="meta-val">${escapeHtml(genStr)}</span>
    </div>
  </header>

  <section class="kpi-strip">
    <div class="kpi">
      <div class="kpi-label">Project Devices</div>
      <div class="kpi-value">${model.devices.length}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Monitored Tags</div>
      <div class="kpi-value">${model.totals.totalTags}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Recorded Samples</div>
      <div class="kpi-value">${model.totals.totalSamples}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Good Quality %</div>
      <div class="kpi-value">${model.totals.overallGoodPct !== null ? `${model.totals.overallGoodPct}%` : 'N/A'}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Alarm Events</div>
      <div class="kpi-value">${model.alarmSummary.totalEvents}</div>
    </div>
  </section>

  <h2>1. Project Communication Devices</h2>
  <table>
    <thead>
      <tr>
        <th>Device Name</th>
        <th>Protocol</th>
        <th>Endpoint</th>
        <th>Live State</th>
        <th>Last Error</th>
      </tr>
    </thead>
    <tbody>${deviceRows}</tbody>
  </table>

  <h2>2. Tag Metrics Summary</h2>
  <table>
    <thead>
      <tr>
        <th>Tag</th>
        <th>Device</th>
        <th>Unit</th>
        <th style="text-align:right">Samples</th>
        <th style="text-align:right">Min</th>
        <th style="text-align:right">Max</th>
        <th style="text-align:right">Avg</th>
        <th style="text-align:right">Last Value</th>
        <th style="text-align:right">Good %</th>
        <th style="text-align:right">Non-Good</th>
      </tr>
    </thead>
    <tbody>${tagRows}</tbody>
  </table>

  <h2>3. Alarm Summary &amp; Events</h2>
  <div class="sev-strip">${alarmSummaryBadges}</div>
  <table>
    <thead>
      <tr>
        <th>Timestamp (${escapeHtml(tz)})</th>
        <th>Severity</th>
        <th>State</th>
        <th>Tag</th>
        <th>Rule</th>
        <th style="text-align:right">Value</th>
        <th style="text-align:right">Threshold</th>
        <th>Message</th>
      </tr>
    </thead>
    <tbody>${alarmRows}</tbody>
  </table>

  <h2 class="page-break">4. Historian Sample Log (${model.samples.length} records)</h2>
  <table>
    <thead>
      <tr>
        <th>Timestamp (${escapeHtml(tz)})</th>
        <th>Tag</th>
        <th>Device</th>
        <th style="text-align:right">Value</th>
        <th>Unit</th>
        <th>Quality</th>
      </tr>
    </thead>
    <tbody>${sampleRows}</tbody>
  </table>

  <footer class="report-footer">
    <span>MERGE AI SCADA — Operational Report Module</span>
    <span>Generated ${escapeHtml(genStr)} (${escapeHtml(tz)})</span>
  </footer>
</body>
</html>`;
}

// ==================== PURE OPENXML (.XLSX) BUILDER (ZERO NPM DEPS) ====================

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  }
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function dosDateTime(date = new Date()) {
  const year = Math.max(1980, date.getUTCFullYear());
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  const hours = date.getUTCHours();
  const minutes = date.getUTCMinutes();
  const seconds = Math.floor(date.getUTCSeconds() / 2);
  const dosTime = (hours << 11) | (minutes << 5) | seconds;
  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  return { dosTime, dosDate };
}

/**
 * Build a valid ZIP archive buffer from an array of { name, content } entries using node:zlib deflateRawSync.
 *
 * @param {Array<{ name: string, content: string | Buffer }>} entries
 * @returns {Buffer}
 */
export function buildZipBuffer(entries) {
  const { dosTime, dosDate } = dosDateTime(new Date());
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const rawBuf = Buffer.isBuffer(entry.content) ? entry.content : Buffer.from(String(entry.content), 'utf8');
    const compBuf = deflateRawSync(rawBuf);
    const crc = crc32(rawBuf);

    // Local File Header (30 bytes + filename)
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0); // signature
    lfh.writeUInt16LE(20, 4);         // version needed (2.0)
    lfh.writeUInt16LE(0x0800, 6);     // UTF-8 filename flag
    lfh.writeUInt16LE(8, 8);          // compression method: DEFLATE
    lfh.writeUInt16LE(dosTime, 10);
    lfh.writeUInt16LE(dosDate, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(compBuf.length, 18);
    lfh.writeUInt32LE(rawBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);         // extra length

    localParts.push(lfh, nameBuf, compBuf);

    // Central Directory Header (46 bytes + filename)
    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0); // signature
    cdh.writeUInt16LE(20, 4);         // version made by
    cdh.writeUInt16LE(20, 6);         // version needed
    cdh.writeUInt16LE(0x0800, 8);     // UTF-8 flag
    cdh.writeUInt16LE(8, 10);         // DEFLATE
    cdh.writeUInt16LE(dosTime, 12);
    cdh.writeUInt16LE(dosDate, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(compBuf.length, 20);
    cdh.writeUInt32LE(rawBuf.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);         // extra length
    cdh.writeUInt16LE(0, 32);         // comment length
    cdh.writeUInt16LE(0, 34);         // disk start
    cdh.writeUInt16LE(0, 36);         // internal attrs
    cdh.writeUInt32LE(0, 38);         // external attrs
    cdh.writeUInt32LE(offset, 42);    // local header offset

    centralParts.push(cdh, nameBuf);
    offset += lfh.length + nameBuf.length + compBuf.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function escapeXml(val) {
  return String(val ?? '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function colIndexToLetter(idx) {
  let n = idx + 1;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

function buildWorksheetXml(rows, { headerRows = new Set([0]), colWidths = [] } = {}) {
  const colsXml = colWidths.length
    ? `<cols>${colWidths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`
    : '';

  const rowXmls = [];
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    if (!Array.isArray(row) || row.length === 0) {
      rowXmls.push(`<row r="${r + 1}"/>`);
      continue;
    }
    const isHeader = headerRows.has(r);
    const cellsXml = [];
    for (let c = 0; c < row.length; c++) {
      const val = row[c];
      if (val === null || val === undefined || val === '') continue;
      const ref = `${colIndexToLetter(c)}${r + 1}`;
      const styleAttr = isHeader ? ' s="1"' : '';
      if (typeof val === 'number' && Number.isFinite(val)) {
        cellsXml.push(`<c r="${ref}"${styleAttr} t="n"><v>${val}</v></c>`);
      } else if (typeof val === 'boolean') {
        cellsXml.push(`<c r="${ref}"${styleAttr} t="b"><v>${val ? 1 : 0}</v></c>`);
      } else {
        cellsXml.push(`<c r="${ref}"${styleAttr} t="inlineStr"><is><t xml:space="preserve">${escapeXml(val)}</t></is></c>`);
      }
    }
    rowXmls.push(`<row r="${r + 1}">${cellsXml.join('')}</row>`);
  }

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
    + `<sheetViews><sheetView workbookViewId="0"/></sheetViews>`
    + `<sheetFormatPr defaultRowHeight="18"/>`
    + colsXml
    + `<sheetData>${rowXmls.join('')}</sheetData>`
    + `</worksheet>`;
}

const XLSX_CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet3.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet4.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>`;

const XLSX_ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

const XLSX_WORKBOOK_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Summary" sheetId="1" r:id="rId1"/>
    <sheet name="Tag Metrics" sheetId="2" r:id="rId2"/>
    <sheet name="Alarm Events" sheetId="3" r:id="rId3"/>
    <sheet name="Raw Samples" sheetId="4" r:id="rId4"/>
  </sheets>
</workbook>`;

const XLSX_WORKBOOK_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/>
  <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet4.xml"/>
  <Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

const XLSX_STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2">
    <font><sz val="10"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FF0F172A"/><name val="Calibri"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFE2E8F0"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border><left style="thin"><color rgb="FFCBD5E1"/></left><right style="thin"><color rgb="FFCBD5E1"/></right><top style="thin"><color rgb="FFCBD5E1"/></top><bottom style="thin"><color rgb="FF94A3B8"/></bottom><diagonal/></border>
  </borders>
  <cellStyleXfs count="1">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
  </cellStyleXfs>
  <cellXfs count="2">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
  </cellXfs>
</styleSheet>`;

/**
 * Generate a real multi-sheet OpenXML (.xlsx) workbook Buffer using node:zlib.
 * Sheets: Summary, Tag Metrics, Alarm Events, Raw Samples.
 *
 * @param {Record<string, any>} model
 * @returns {Buffer}
 */
export function buildReportXlsx(model) {
  const tz = model.timezone || DEFAULT_TIMEZONE;

  // Sheet 1: Summary
  const summaryRows = [
    ['MERGE AI SCADA — Operational Report Summary', ''],
    ['Report Title', model.title],
    ['Project Name', model.projectName],
    ['Project ID', model.projectId],
    ['Period Start', formatTimestampInTz(model.fromMs, tz)],
    ['Period End', formatTimestampInTz(model.toMs, tz)],
    ['Timezone', tz],
    ['Generated At', formatTimestampInTz(model.generatedAtMs, tz)],
    [],
    ['Operational KPIs', 'Value'],
    ['Configured Devices', model.devices.length],
    ['Connected Devices (Live)', model.devices.filter((d) => d.state === 'connected').length],
    ['Monitored Tags', model.totals.totalTags],
    ['Tags With Recorded Data', model.totals.tagsWithData],
    ['Total Recorded Samples', model.totals.totalSamples],
    ['Good Samples', model.totals.goodSamples],
    ['Non-Good Samples', model.totals.badSamples],
    ['Overall Good Quality (%)', model.totals.overallGoodPct ?? 'N/A'],
    ['Total Alarm Events', model.alarmSummary.totalEvents],
    ['Critical Alarms', model.alarmSummary.bySeverity.CRITICAL || 0],
    ['High Alarms', model.alarmSummary.bySeverity.HIGH || 0],
    ['Medium Alarms', model.alarmSummary.bySeverity.MEDIUM || 0],
    ['Low Alarms', model.alarmSummary.bySeverity.LOW || 0],
    [],
    ['Device Name', 'Protocol', 'Endpoint', 'Live State', 'Last Error'],
    ...model.devices.map((d) => [d.name || d.id, d.protocol || '', d.endpoint || '', String(d.state || 'disconnected').toUpperCase(), d.error || '']),
  ];

  // Sheet 2: Tag Metrics
  const tagMetricRows = [
    ['Tag', 'Device', 'Protocol', 'Unit', 'Samples', 'Min', 'Max', 'Avg', 'Last Value', 'Good %', 'Good Count', 'Bad Count', 'Stale Count', 'Disconnected Count', 'Live Quality'],
    ...model.tagMetrics.map((m) => [
      m.tag,
      m.deviceName || '',
      m.protocol || '',
      m.unit || '',
      m.count,
      m.min,
      m.max,
      m.avg,
      m.lastValue,
      m.goodPct,
      m.goodCount,
      m.badCount,
      m.staleCount,
      m.disconnectedCount,
      m.liveQuality || '',
    ]),
  ];

  // Sheet 3: Alarm Events
  const alarmRows = [
    [`Timestamp (${tz})`, 'Severity', 'State', 'Tag', 'Rule', 'Value', 'Threshold', 'Actor', 'Message'],
    ...model.alarmEvents.map((a) => [
      formatTimestampInTz(a.tsMs, tz),
      a.severity || '',
      a.state || '',
      a.tag || '',
      a.ruleName || '',
      a.value,
      a.threshold,
      a.actor || '',
      a.message || '',
    ]),
  ];

  // Sheet 4: Raw Samples
  const sampleRows = [
    [`Timestamp (${tz})`, 'Tag', 'Device', 'Value', 'Unit', 'Quality'],
    ...model.samples.map((s) => [
      formatTimestampInTz(s.tsMs, tz),
      s.tag,
      s.deviceName || '',
      s.valNum !== null && s.valNum !== undefined ? s.valNum : (s.valText ?? ''),
      s.unit || '',
      s.quality,
    ]),
  ];

  const sheet1Xml = buildWorksheetXml(summaryRows, {
    headerRows: new Set([0, 9, 24]),
    colWidths: [34, 28, 26, 16, 36],
  });
  const sheet2Xml = buildWorksheetXml(tagMetricRows, {
    headerRows: new Set([0]),
    colWidths: [28, 22, 16, 10, 11, 13, 13, 13, 14, 11, 12, 11, 12, 18, 15],
  });
  const sheet3Xml = buildWorksheetXml(alarmRows, {
    headerRows: new Set([0]),
    colWidths: [22, 12, 14, 24, 24, 13, 13, 16, 44],
  });
  const sheet4Xml = buildWorksheetXml(sampleRows, {
    headerRows: new Set([0]),
    colWidths: [22, 28, 22, 16, 10, 15],
  });

  return buildZipBuffer([
    { name: '[Content_Types].xml', content: XLSX_CONTENT_TYPES },
    { name: '_rels/.rels', content: XLSX_ROOT_RELS },
    { name: 'xl/workbook.xml', content: XLSX_WORKBOOK_XML },
    { name: 'xl/_rels/workbook.xml.rels', content: XLSX_WORKBOOK_RELS },
    { name: 'xl/styles.xml', content: XLSX_STYLES_XML },
    { name: 'xl/worksheets/sheet1.xml', content: sheet1Xml },
    { name: 'xl/worksheets/sheet2.xml', content: sheet2Xml },
    { name: 'xl/worksheets/sheet3.xml', content: sheet3Xml },
    { name: 'xl/worksheets/sheet4.xml', content: sheet4Xml },
  ]);
}
