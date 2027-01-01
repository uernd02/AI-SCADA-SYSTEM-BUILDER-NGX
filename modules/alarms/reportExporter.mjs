// Pure Node.js ISA-18.2 alarm history report exporters (CSV, OOXML XLSX, PDF 1.4).
// ZERO external npm dependencies (node:zlib + ./reportDomain.js only), ZERO cross-module imports.

import { deflateRawSync } from 'node:zlib';
import { sanitizeReportTitle } from './reportDomain.js';
import { computePdfColumnWidths, normalizeReportColumnsInput } from './domain/reportColumnsDomain.mjs';

function resolveDynamicColumns(rawColumns) {
  if (!rawColumns || (Array.isArray(rawColumns) && rawColumns.length === 0)) return null;
  const check = normalizeReportColumnsInput(rawColumns);
  return check.ok && check.columns.length > 0 ? check.columns : null;
}

function extractDynamicFieldValue(ev, col, { compactUtc = false } = {}) {
  const rec = ev && typeof ev === 'object' ? ev : {};
  if (col.kind === 'blank' || String(col.key || '').startsWith('blank_')) {
    return col.defaultValue || (compactUtc ? '' : '');
  }
  const fmtTs = (ms) => (compactUtc ? formatCompactUtcSec(ms) : formatIsoUtc(ms));
  switch (col.key) {
    case 'eventId': return rec.id !== null && rec.id !== undefined ? String(rec.id) : '';
    case 'priority': return String(rec.priority || rec.severity || '').trim().toUpperCase();
    case 'alarmType': return formatAlarmTypeLabel(rec.alarmType);
    case 'alarmClass': return String(rec.alarmClassName || rec.alarmClass || 'Error').trim();
    case 'state': return String(rec.state || '').trim();
    case 'alarmName': return String(rec.alarmName || rec.ruleName || '').trim();
    case 'tagName': return String(rec.tagName || '').trim();
    case 'device': return String(rec.deviceName || rec.deviceId || '').trim();
    case 'triggerValue': return rec.triggerValue !== null && rec.triggerValue !== undefined ? String(rec.triggerValue) : '';
    case 'condition': return String(rec.thresholdText || rec.condition || '').trim();
    case 'raisedAtUtc': return fmtTs(rec.raisedAtMs);
    case 'clearedAtUtc': return fmtTs(rec.clearedAtMs);
    case 'duration': return formatEventDuration(rec);
    case 'ackAtUtc': return fmtTs(rec.ackAtMs);
    case 'ackBy': return String(rec.ackBy || '').trim();
    case 'ackComment': return String(rec.ackComment || '').trim();
    case 'shelvedUntilUtc': return fmtTs(rec.shelvedUntilMs);
    case 'shelveComment': return String(rec.shelveComment || '').trim();
    default: return '';
  }
}

const CSV_MIME = 'text/csv; charset=utf-8';
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const PDF_MIME = 'application/pdf';

const LEDGER_HEADERS = Object.freeze([
  'EventId',
  'Priority',
  'AlarmType',
  'AlarmClass',
  'State',
  'AlarmName',
  'TagName',
  'Device',
  'TriggerValue',
  'Condition',
  'RaisedAtUTC',
  'ClearedAtUTC',
  'Duration',
  'AckAtUTC',
  'AckBy',
  'AckComment',
  'ShelvedUntilUTC',
  'ShelveComment',
]);

function formatAlarmTypeLabel(rawType) {
  const t = String(rawType || 'analog').trim().toLowerCase();
  if (!t) return 'Analog';
  return t.charAt(0).toUpperCase() + t.slice(1);
}

const EMPTY_MESSAGE = 'No alarm history events matched the selected filters.';

// ============================================================================
// Shared Normalization & Security Helpers
// ============================================================================

/**
 * Neutralize spreadsheet formula injection payloads (=, +, -, @, \t, \r)
 * while preserving pure signed numeric strings (e.g. "-12.5", "+42").
 *
 * @param {string} text
 * @returns {string}
 */
function neutralizeFormulaText(text) {
  if (!text) return '';
  const trimmed = text.trimStart();
  const isPureSignedNumber = /^[+-]?\d+(?:\.\d+)?$/.test(trimmed);
  if (!isPureSignedNumber && (/^[=+\-@\t\r]/.test(text) || /^[=+\-@]/.test(trimmed))) {
    return `'${text}`;
  }
  return text;
}

/**
 * Formula-injection-safe RFC-4180 CSV cell encoder.
 *
 * @param {unknown} value
 * @returns {string}
 */
function encodeCsvCell(value) {
  if (value === null || value === undefined) return '""';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? `"${String(value)}"` : '""';
  }
  const safe = neutralizeFormulaText(String(value));
  return `"${safe.replace(/"/g, '""')}"`;
}

/**
 * Format epoch ms into ISO-8601 UTC string, or empty string if absent/invalid.
 *
 * @param {unknown} ms
 * @returns {string}
 */
function formatIsoUtc(ms) {
  const num = typeof ms === 'number' ? ms : Number(ms);
  if (!Number.isFinite(num) || num <= 0) return '';
  const dt = new Date(num);
  return Number.isFinite(dt.getTime()) ? dt.toISOString() : '';
}

/**
 * Format epoch ms into compact UTC 'YYYY-MM-DD HH:MM:SS' for dense PDF columns.
 *
 * @param {unknown} ms
 * @returns {string}
 */
function formatCompactUtcSec(ms) {
  const iso = formatIsoUtc(ms);
  if (!iso) return '-';
  return `${iso.slice(0, 10)} ${iso.slice(11, 19)}`;
}

/**
 * Format duration milliseconds into human-readable industrial duration string.
 *
 * @param {number} diffMs
 * @returns {string}
 */
function formatDurationMs(diffMs) {
  const totalSec = Math.max(0, Math.floor(diffMs / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const totalMin = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (totalMin < 60) return `${totalMin}m ${String(sec).padStart(2, '0')}s`;
  const totalHr = Math.floor(totalMin / 60);
  const min = totalMin % 60;
  if (totalHr < 24) return `${totalHr}h ${String(min).padStart(2, '0')}m ${String(sec).padStart(2, '0')}s`;
  const days = Math.floor(totalHr / 24);
  const hr = totalHr % 24;
  return `${days}d ${hr}h ${String(min).padStart(2, '0')}m`;
}

/**
 * Resolve event duration text from explicit fields or raisedAtMs -> clearedAtMs delta.
 *
 * @param {Record<string, any>} ev
 * @returns {string}
 */
function formatEventDuration(ev) {
  if (typeof ev?.durationText === 'string' && ev.durationText.trim()) {
    return ev.durationText.trim();
  }
  if (typeof ev?.duration === 'string' && ev.duration.trim()) {
    return ev.duration.trim();
  }
  if (typeof ev?.durationMs === 'number' && Number.isFinite(ev.durationMs) && ev.durationMs >= 0) {
    return formatDurationMs(ev.durationMs);
  }
  const raised = Number(ev?.raisedAtMs);
  const cleared = Number(ev?.clearedAtMs);
  if (Number.isFinite(raised) && raised > 0 && Number.isFinite(cleared) && cleared > 0) {
    return formatDurationMs(Math.max(0, cleared - raised));
  }
  if (Number.isFinite(raised) && raised > 0 && String(ev?.state || '').toUpperCase() !== 'CLEARED') {
    return 'Active';
  }
  return '';
}

/**
 * Extract the standard 16-column ISA-18.2 row values for an alarm event.
 *
 * @param {Record<string, any>} ev
 * @returns {string[]}
 */
function extractLedgerRow(ev) {
  const rec = ev && typeof ev === 'object' ? ev : {};
  return [
    rec.id !== null && rec.id !== undefined ? String(rec.id) : '',
    String(rec.priority || rec.severity || '').trim().toUpperCase(),
    formatAlarmTypeLabel(rec.alarmType),
    String(rec.alarmClassName || rec.alarmClass || 'Error').trim(),
    String(rec.state || '').trim(),
    String(rec.alarmName || rec.ruleName || '').trim(),
    String(rec.tagName || '').trim(),
    String(rec.deviceName || rec.deviceId || '').trim(),
    rec.triggerValue !== null && rec.triggerValue !== undefined ? String(rec.triggerValue) : '',
    String(rec.thresholdText || rec.condition || '').trim(),
    formatIsoUtc(rec.raisedAtMs),
    formatIsoUtc(rec.clearedAtMs),
    formatEventDuration(rec),
    formatIsoUtc(rec.ackAtMs),
    String(rec.ackBy || '').trim(),
    String(rec.ackComment || '').trim(),
    formatIsoUtc(rec.shelvedUntilMs),
    String(rec.shelveComment || '').trim(),
  ];
}

/**
 * Normalize severity summary counts, computing fallbacks directly from events.
 *
 * @param {Record<string, any> | null | undefined} severitySummary
 * @param {any[]} events
 * @returns {{ total: number, critical: number, high: number, medium: number, low: number }}
 */
function normalizeSeveritySummary(severitySummary, events) {
  const computed = { total: events.length, critical: 0, high: 0, medium: 0, low: 0 };
  for (const ev of events) {
    const sev = String(ev?.severity || '').trim().toLowerCase();
    if (sev === 'critical') computed.critical += 1;
    else if (sev === 'high') computed.high += 1;
    else if (sev === 'medium') computed.medium += 1;
    else if (sev === 'low') computed.low += 1;
  }

  if (!severitySummary || typeof severitySummary !== 'object') {
    return computed;
  }
  const pick = (key) => {
    const raw = severitySummary[key];
    if (raw === undefined || raw === null || raw === '') return computed[key];
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : computed[key];
  };
  return {
    total: pick('total'),
    critical: pick('critical'),
    high: pick('high'),
    medium: pick('medium'),
    low: pick('low'),
  };
}

/**
 * Normalize report metadata block shared across CSV, XLSX, and PDF exporters.
 *
 * @param {Record<string, any>} input
 */
function normalizeReportPayload(input = {}) {
  const events = Array.isArray(input.events) ? input.events : [];
  const title = sanitizeReportTitle(input.title, 'Alarm History Report');
  const projectName = String(input.projectName ?? '').trim() || 'N/A';
  const generatedAtIso = String(input.generatedAtIso ?? '').trim() || new Date().toISOString();

  let filterSummary = '';
  if (typeof input.filterSummary === 'string') {
    filterSummary = input.filterSummary.trim();
  } else if (input.filterSummary && typeof input.filterSummary === 'object') {
    const parts = [];
    for (const [k, v] of Object.entries(input.filterSummary)) {
      if (v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0)) continue;
      parts.push(`${k}: ${Array.isArray(v) ? v.join(', ') : String(v)}`);
    }
    filterSummary = parts.join(' | ');
  }
  if (!filterSummary) {
    filterSummary = 'All matching alarm records';
  }

  const summary = normalizeSeveritySummary(input.severitySummary, events);
  const summaryLine =
    `Total: ${summary.total} | Critical: ${summary.critical} | High: ${summary.high} | Medium: ${summary.medium} | Low: ${summary.low}`;

  return {
    title,
    projectName,
    generatedAtIso,
    filterSummary,
    summary,
    summaryLine,
    events,
  };
}

// ============================================================================
// 1. CSV EXPORTER
// ============================================================================

/**
 * Build a formula-injection-safe ISA-18.2 alarm history CSV report with metadata header.
 *
 * @param {{ title?: string, projectName?: string, generatedAtIso?: string, filterSummary?: string | Record<string, any>, severitySummary?: Record<string, any>, events?: any[] }} payload
 * @returns {{ buffer: Buffer, mimeType: string, rowCount: number }}
 */
export function buildAlarmReportCsv(payload = {}) {
  const { title, projectName, generatedAtIso, filterSummary, summaryLine, events } =
    normalizeReportPayload(payload);
  const dynCols = resolveDynamicColumns(payload.columns);

  const headerRow = dynCols
    ? dynCols.map((c) => encodeCsvCell(c.label)).join(',')
    : LEDGER_HEADERS.map(encodeCsvCell).join(',');

  const lines = [
    ['Report Title', title].map(encodeCsvCell).join(','),
    ['Project', projectName].map(encodeCsvCell).join(','),
    ['Generated UTC', generatedAtIso].map(encodeCsvCell).join(','),
    ['Applied Filters', filterSummary].map(encodeCsvCell).join(','),
    ['Priority Summary', summaryLine].map(encodeCsvCell).join(','),
    '',
    headerRow,
  ];

  for (const ev of events) {
    const vals = dynCols
      ? dynCols.map((c) => extractDynamicFieldValue(ev, c))
      : extractLedgerRow(ev);
    lines.push(vals.map(encodeCsvCell).join(','));
  }

  const csvText = `${lines.join('\r\n')}\r\n`;
  return {
    buffer: Buffer.from(csvText, 'utf8'),
    mimeType: CSV_MIME,
    rowCount: events.length,
  };
}

// ============================================================================
// 2. OOXML XLSX EXPORTER (Pure Node.js ZIP + XML, zero external packages)
// ============================================================================

// Standard IEEE 802.3 CRC-32 lookup table
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) >>> 0 : (c >>> 1) >>> 0;
    }
    table[i] = c;
  }
  return table;
})();

/**
 * Compute unsigned 32-bit CRC-32 of a Buffer.
 *
 * @param {Buffer} buf
 * @returns {number}
 */
function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Convert a Date to MS-DOS date/time 16-bit fields for ZIP headers.
 *
 * @param {Date} dt
 * @returns {{ dosTime: number, dosDate: number }}
 */
function toDosDateTime(dt) {
  const d = dt instanceof Date && Number.isFinite(dt.getTime()) ? dt : new Date();
  const year = Math.max(1980, Math.min(2107, d.getUTCFullYear()));
  const month = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  const hours = d.getUTCHours();
  const minutes = d.getUTCMinutes();
  const seconds = Math.floor(d.getUTCSeconds() / 2);

  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

/**
 * Assemble a standards-compliant PKZIP archive in memory using deflateRawSync.
 *
 * @param {Array<{ name: string, content: string | Buffer }>} entries
 * @param {Date} [timestamp]
 * @returns {Buffer}
 */
function buildZipArchive(entries, timestamp = new Date()) {
  const { dosTime, dosDate } = toDosDateTime(timestamp);
  const localParts = [];
  const centralParts = [];
  let localOffset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const rawBuf = Buffer.isBuffer(entry.content) ? entry.content : Buffer.from(String(entry.content), 'utf8');
    const compressedBuf = deflateRawSync(rawBuf, { level: 6 });
    const checksum = crc32(rawBuf);

    // Local File Header (30 bytes + filename)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // PK\x03\x04
    localHeader.writeUInt16LE(20, 4); // version needed to extract (2.0)
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(8, 8); // compression method: Deflate
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compressedBuf.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra field length

    localParts.push(localHeader, nameBuf, compressedBuf);

    // Central Directory File Header (46 bytes + filename)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // PK\x01\x02
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 filename flag
    centralHeader.writeUInt16LE(8, 10); // compression method: Deflate
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(compressedBuf.length, 20);
    centralHeader.writeUInt32LE(rawBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra length
    centralHeader.writeUInt16LE(0, 32); // comment length
    centralHeader.writeUInt16LE(0, 34); // disk number start
    centralHeader.writeUInt16LE(0, 36); // internal file attrs
    centralHeader.writeUInt32LE(0, 38); // external file attrs
    centralHeader.writeUInt32LE(localOffset, 42);

    centralParts.push(centralHeader, nameBuf);
    localOffset += localHeader.length + nameBuf.length + compressedBuf.length;
  }

  const centralDirBuf = Buffer.concat(centralParts);

  // End of Central Directory Record (22 bytes)
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // PK\x05\x06
  eocd.writeUInt16LE(0, 4); // number of this disk
  eocd.writeUInt16LE(0, 6); // disk where central dir starts
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(localOffset, 16);
  eocd.writeUInt16LE(0, 20); // comment length

  return Buffer.concat([...localParts, centralDirBuf, eocd]);
}

/**
 * Strip illegal XML 1.0 control characters and escape XML special entities.
 *
 * @param {unknown} value
 * @returns {string}
 */
function escapeXml(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Convert 1-based column index (1 -> A, 16 -> P, 27 -> AA) to Excel column letters.
 *
 * @param {number} index
 * @returns {string}
 */
function colIndexToLetters(index) {
  let n = index;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

/**
 * Build an OOXML inline-string cell (`t="inlineStr"`) with formula-injection protection.
 *
 * @param {number} colIdx 1-based column index
 * @param {number} rowIdx 1-based row index
 * @param {unknown} value
 * @param {number} styleId
 * @returns {string}
 */
function buildXlsxInlineCell(colIdx, rowIdx, value, styleId) {
  const ref = `${colIndexToLetters(colIdx)}${rowIdx}`;
  const raw = value === null || value === undefined ? '' : String(value);
  if (!raw) {
    return `<c r="${ref}" s="${styleId}"/>`;
  }
  const safeText = escapeXml(neutralizeFormulaText(raw));
  return `<c r="${ref}" s="${styleId}" t="inlineStr"><is><t xml:space="preserve">${safeText}</t></is></c>`;
}

/**
 * Resolve cellXf style ID for a severity cell on an even or odd (zebra) body row.
 *
 * @param {string} severityUpper
 * @param {boolean} isZebra
 * @returns {number}
 */
function resolveXlsxSeverityStyle(severityUpper, isZebra) {
  const base = isZebra ? 11 : 7;
  if (severityUpper === 'CRITICAL') return base;
  if (severityUpper === 'HIGH') return base + 1;
  if (severityUpper === 'MEDIUM') return base + 2;
  if (severityUpper === 'LOW') return base + 3;
  return isZebra ? 6 : 5;
}

const XLSX_CONTENT_TYPES_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
  '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
  '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
  '</Types>';

const XLSX_ROOT_RELS_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
  '</Relationships>';

const XLSX_WORKBOOK_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
  '<sheets><sheet name="Alarm History" sheetId="1" r:id="rId1"/></sheets>' +
  '</workbook>';

const XLSX_WORKBOOK_RELS_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
  '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
  '</Relationships>';

// WinCC industrial steel-slate OOXML stylesheet
// Fills 0 (none) and 1 (gray125) are reserved by OOXML spec; custom fills start at index 2.
const XLSX_STYLES_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
  '<fonts count="8">' +
  '<font><sz val="10"/><color rgb="FF1E293B"/><name val="Calibri"/></font>' + // 0: body
  '<font><b/><sz val="13"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>' + // 1: title white bold
  '<font><b/><sz val="10"/><color rgb="FF1E293B"/><name val="Calibri"/></font>' + // 2: bold dark header/label
  '<font><sz val="10"/><color rgb="FF334155"/><name val="Calibri"/></font>' + // 3: meta value
  '<font><b/><sz val="10"/><color rgb="FFC42B2B"/><name val="Calibri"/></font>' + // 4: Critical
  '<font><b/><sz val="10"/><color rgb="FFB8610D"/><name val="Calibri"/></font>' + // 5: High
  '<font><b/><sz val="10"/><color rgb="FF8A6D0B"/><name val="Calibri"/></font>' + // 6: Medium
  '<font><b/><sz val="10"/><color rgb="FF2D5991"/><name val="Calibri"/></font>' + // 7: Low
  '</fonts>' +
  '<fills count="6">' +
  '<fill><patternFill patternType="none"/></fill>' + // 0
  '<fill><patternFill patternType="gray125"/></fill>' + // 1
  '<fill><patternFill patternType="solid"><fgColor rgb="FF2C3D52"/><bgColor indexed="64"/></patternFill></fill>' + // 2: WinCC steel-blue title
  '<fill><patternFill patternType="solid"><fgColor rgb="FFE8EDF4"/><bgColor indexed="64"/></patternFill></fill>' + // 3: metadata & table header
  '<fill><patternFill patternType="solid"><fgColor rgb="FFF4F6F9"/><bgColor indexed="64"/></patternFill></fill>' + // 4: zebra row
  '<fill><patternFill patternType="solid"><fgColor rgb="FFFFFFFF"/><bgColor indexed="64"/></patternFill></fill>' + // 5: white row
  '</fills>' +
  '<borders count="3">' +
  '<border><left/><right/><top/><bottom/><diagonal/></border>' + // 0: none
  '<border>' + // 1: light slate cell grid
  '<left style="thin"><color rgb="FFCBD5E1"/></left>' +
  '<right style="thin"><color rgb="FFCBD5E1"/></right>' +
  '<top style="thin"><color rgb="FFCBD5E1"/></top>' +
  '<bottom style="thin"><color rgb="FFCBD5E1"/></bottom>' +
  '<diagonal/></border>' +
  '<border>' + // 2: table header border
  '<left style="thin"><color rgb="FF94A3B8"/></left>' +
  '<right style="thin"><color rgb="FF94A3B8"/></right>' +
  '<top style="thin"><color rgb="FF94A3B8"/></top>' +
  '<bottom style="medium"><color rgb="FF2C3D52"/></bottom>' +
  '<diagonal/></border>' +
  '</borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="16">' +
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' + // 0: default
  '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>' + // 1: Title banner
  '<xf numFmtId="0" fontId="2" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>' + // 2: Meta label
  '<xf numFmtId="0" fontId="3" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>' + // 3: Meta value
  '<xf numFmtId="0" fontId="2" fillId="3" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>' + // 4: Table header
  '<xf numFmtId="0" fontId="0" fillId="5" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>' + // 5: Body even
  '<xf numFmtId="0" fontId="0" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>' + // 6: Body odd zebra
  '<xf numFmtId="0" fontId="4" fillId="5" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>' + // 7: Crit even
  '<xf numFmtId="0" fontId="5" fillId="5" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>' + // 8: High even
  '<xf numFmtId="0" fontId="6" fillId="5" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>' + // 9: Med even
  '<xf numFmtId="0" fontId="7" fillId="5" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>' + // 10: Low even
  '<xf numFmtId="0" fontId="4" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>' + // 11: Crit odd
  '<xf numFmtId="0" fontId="5" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>' + // 12: High odd
  '<xf numFmtId="0" fontId="6" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>' + // 13: Med odd
  '<xf numFmtId="0" fontId="7" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>' + // 14: Low odd
  '<xf numFmtId="0" fontId="3" fillId="5" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>' + // 15: Empty state banner
  '</cellXfs>' +
  '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
  '</styleSheet>';

const XLSX_COL_WIDTHS = Object.freeze([
  18, // A: EventId
  12, // B: Priority
  14, // C: AlarmType
  15, // D: AlarmClass
  16, // E: State
  26, // F: AlarmName
  24, // G: TagName
  20, // H: Device
  14, // I: TriggerValue
  16, // J: Condition
  24, // K: RaisedAtUTC
  24, // L: ClearedAtUTC
  14, // M: Duration
  24, // N: AckAtUTC
  16, // O: AckBy
  30, // P: AckComment
  24, // Q: ShelvedUntilUTC
  28, // R: ShelveComment
]);

/**
 * Build a genuine OOXML .xlsx workbook for alarm history reports.
 *
 * @param {{ title?: string, projectName?: string, generatedAtIso?: string, filterSummary?: string | Record<string, any>, severitySummary?: Record<string, any>, events?: any[] }} payload
 * @returns {{ buffer: Buffer, mimeType: string, rowCount: number }}
 */
export function buildAlarmReportXlsx(payload = {}) {
  const { title, projectName, generatedAtIso, filterSummary, summary, summaryLine, events } =
    normalizeReportPayload(payload);
  const dynCols = resolveDynamicColumns(payload.columns);
  const activeHeaders = dynCols ? dynCols.map((c) => c.label) : LEDGER_HEADERS;
  const activeWidths = dynCols ? dynCols.map((c) => c.xlsxWidth || 18) : XLSX_COL_WIDTHS;
  const priorityColIdx = dynCols ? dynCols.findIndex((c) => c.key === 'priority') : 1;

  const colCount = activeHeaders.length;
  const lastCol = colIndexToLetters(colCount);
  const rowsXml = [];
  const merges = [];

  // Row 1: Report Title banner merged A1:<lastCol>1 (when colCount > 1)
  {
    const cells = [buildXlsxInlineCell(1, 1, title, 1)];
    for (let c = 2; c <= colCount; c += 1) {
      cells.push(buildXlsxInlineCell(c, 1, '', 1));
    }
    rowsXml.push(`<row r="1" ht="28" customHeight="1">${cells.join('')}</row>`);
    if (colCount > 1) merges.push(`A1:${lastCol}1`);
  }

  // Row 2: Project & Generated UTC (adapts cleanly for narrow manual column counts)
  if (colCount >= 9) {
    const cells = [
      buildXlsxInlineCell(1, 2, 'Project', 2),
      buildXlsxInlineCell(2, 2, projectName, 3),
    ];
    for (let c = 3; c <= 7; c += 1) cells.push(buildXlsxInlineCell(c, 2, '', 3));
    cells.push(buildXlsxInlineCell(8, 2, 'Generated UTC', 2));
    cells.push(buildXlsxInlineCell(9, 2, generatedAtIso, 3));
    for (let c = 10; c <= colCount; c += 1) cells.push(buildXlsxInlineCell(c, 2, '', 3));
    rowsXml.push(`<row r="2" ht="20" customHeight="1">${cells.join('')}</row>`);
    merges.push('B2:G2');
    if (colCount > 9) merges.push(`I2:${lastCol}2`);
  } else if (colCount >= 2) {
    const cells = [
      buildXlsxInlineCell(1, 2, 'Project', 2),
      buildXlsxInlineCell(2, 2, `${projectName} | Generated UTC: ${generatedAtIso}`, 3),
    ];
    for (let c = 3; c <= colCount; c += 1) cells.push(buildXlsxInlineCell(c, 2, '', 3));
    rowsXml.push(`<row r="2" ht="20" customHeight="1">${cells.join('')}</row>`);
    if (colCount > 2) merges.push(`B2:${lastCol}2`);
  } else {
    rowsXml.push(`<row r="2" ht="20" customHeight="1">${buildXlsxInlineCell(1, 2, `Project: ${projectName} | Generated UTC: ${generatedAtIso}`, 3)}</row>`);
  }

  // Row 3: Applied Filter Criteria
  if (colCount >= 2) {
    const cells = [
      buildXlsxInlineCell(1, 3, 'Applied Filters', 2),
      buildXlsxInlineCell(2, 3, filterSummary, 3),
    ];
    for (let c = 3; c <= colCount; c += 1) cells.push(buildXlsxInlineCell(c, 3, '', 3));
    rowsXml.push(`<row r="3" ht="20" customHeight="1">${cells.join('')}</row>`);
    if (colCount > 2) merges.push(`B3:${lastCol}3`);
  } else {
    rowsXml.push(`<row r="3" ht="20" customHeight="1">${buildXlsxInlineCell(1, 3, `Applied Filters: ${filterSummary}`, 3)}</row>`);
  }

  // Row 4: Priority Summary counts
  if (colCount >= 6) {
    const cells = [
      buildXlsxInlineCell(1, 4, 'Summary', 2),
      buildXlsxInlineCell(2, 4, `Total: ${summary.total}`, 2),
      buildXlsxInlineCell(3, 4, `Critical: ${summary.critical}`, 11),
      buildXlsxInlineCell(4, 4, `High: ${summary.high}`, 12),
      buildXlsxInlineCell(5, 4, `Medium: ${summary.medium}`, 13),
      buildXlsxInlineCell(6, 4, `Low: ${summary.low}`, 14),
    ];
    for (let c = 7; c <= colCount; c += 1) cells.push(buildXlsxInlineCell(c, 4, '', 3));
    rowsXml.push(`<row r="4" ht="20" customHeight="1">${cells.join('')}</row>`);
    if (colCount > 6) merges.push(`G4:${lastCol}4`);
  } else if (colCount >= 2) {
    const cells = [
      buildXlsxInlineCell(1, 4, 'Summary', 2),
      buildXlsxInlineCell(2, 4, summaryLine, 3),
    ];
    for (let c = 3; c <= colCount; c += 1) cells.push(buildXlsxInlineCell(c, 4, '', 3));
    rowsXml.push(`<row r="4" ht="20" customHeight="1">${cells.join('')}</row>`);
    if (colCount > 2) merges.push(`B4:${lastCol}4`);
  } else {
    rowsXml.push(`<row r="4" ht="20" customHeight="1">${buildXlsxInlineCell(1, 4, summaryLine, 3)}</row>`);
  }

  // Row 5: Spacer row
  rowsXml.push('<row r="5" ht="8" customHeight="1"/>');

  // Row 6: Table headers (frozen below row 6)
  {
    const cells = activeHeaders.map((hdr, idx) => buildXlsxInlineCell(idx + 1, 6, hdr, 4));
    rowsXml.push(`<row r="6" ht="22" customHeight="1">${cells.join('')}</row>`);
  }

  // Row 7+: Alarm history rows
  let lastDataRow = 6;
  if (events.length === 0) {
    lastDataRow = 7;
    const cells = [buildXlsxInlineCell(1, 7, EMPTY_MESSAGE, 15)];
    for (let c = 2; c <= colCount; c += 1) cells.push(buildXlsxInlineCell(c, 7, '', 15));
    rowsXml.push(`<row r="7" ht="22" customHeight="1">${cells.join('')}</row>`);
    if (colCount > 1) merges.push(`A7:${lastCol}7`);
  } else {
    for (let i = 0; i < events.length; i += 1) {
      const rowNum = 7 + i;
      lastDataRow = rowNum;
      const isZebra = i % 2 === 1;
      const baseStyle = isZebra ? 6 : 5;
      const values = dynCols
        ? dynCols.map((c) => extractDynamicFieldValue(events[i], c))
        : extractLedgerRow(events[i]);
      const sevStyle = priorityColIdx >= 0 ? resolveXlsxSeverityStyle(values[priorityColIdx], isZebra) : baseStyle;

      const cells = values.map((val, idx) =>
        buildXlsxInlineCell(idx + 1, rowNum, val, idx === priorityColIdx ? sevStyle : baseStyle)
      );
      rowsXml.push(`<row r="${rowNum}" ht="18" customHeight="1">${cells.join('')}</row>`);
    }
  }

  const colsXml = activeWidths.map(
    (w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`
  ).join('');

  const mergeCellsXml = merges.length
    ? `<mergeCells count="${merges.length}">${merges.map((ref) => `<mergeCell ref="${ref}"/>`).join('')}</mergeCells>`
    : '';

  const autoFilterXml = events.length > 0 ? `<autoFilter ref="A6:${lastCol}${lastDataRow}"/>` : '';

  const sheet1Xml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<dimension ref="A1:${lastCol}${lastDataRow}"/>` +
    '<sheetViews><sheetView workbookViewId="0">' +
    '<pane ySplit="6" topLeftCell="A7" activePane="bottomLeft" state="frozen"/>' +
    '</sheetView></sheetViews>' +
    '<sheetFormatPr defaultRowHeight="18"/>' +
    `<cols>${colsXml}</cols>` +
    `<sheetData>${rowsXml.join('')}</sheetData>` +
    autoFilterXml +
    mergeCellsXml +
    '<pageSetup orientation="landscape" paperSize="9"/>' +
    '</worksheet>';

  const parsedGenDate = new Date(generatedAtIso);
  const zipBuffer = buildZipArchive(
    [
      { name: '[Content_Types].xml', content: XLSX_CONTENT_TYPES_XML },
      { name: '_rels/.rels', content: XLSX_ROOT_RELS_XML },
      { name: 'xl/workbook.xml', content: XLSX_WORKBOOK_XML },
      { name: 'xl/_rels/workbook.xml.rels', content: XLSX_WORKBOOK_RELS_XML },
      { name: 'xl/styles.xml', content: XLSX_STYLES_XML },
      { name: 'xl/worksheets/sheet1.xml', content: sheet1Xml },
    ],
    parsedGenDate
  );

  return {
    buffer: zipBuffer,
    mimeType: XLSX_MIME,
    rowCount: events.length,
  };
}

// ============================================================================
// 3. PDF 1.4 EXPORTER (Pure Node.js, Landscape A4, Built-in Helvetica Type1)
// ============================================================================

const PDF_PAGE_W = 842; // A4 landscape width in pt
const PDF_PAGE_H = 595; // A4 landscape height in pt
const PDF_MARGIN_X = 28;
const PDF_CONTENT_W = PDF_PAGE_W - PDF_MARGIN_X * 2; // 786 pt
const PDF_TOP_Y = PDF_PAGE_H - 24; // 571 pt
const PDF_FOOTER_LINE_Y = 28;
const PDF_FOOTER_TEXT_Y = 16;
const PDF_TABLE_BOTTOM_Y = 36;

// WinCC industrial RGB colors (0..1)
const PDF_COLORS = Object.freeze({
  titleBg: '0.173 0.239 0.322', // #2C3D52
  titleText: '1 1 1', // #FFFFFF
  stripBg: '0.910 0.929 0.957', // #E8EDF4
  zebraBg: '0.957 0.965 0.976', // #F4F6F9
  whiteBg: '1 1 1',
  gridStroke: '0.796 0.835 0.882', // #CBD5E1
  darkStroke: '0.173 0.239 0.322', // #2C3D52
  textPrimary: '0.118 0.161 0.231', // #1E293B
  textMuted: '0.278 0.333 0.412', // #475569
  sevCritical: '0.769 0.169 0.169', // #C42B2B
  sevHigh: '0.722 0.380 0.051', // #B8610D
  sevMedium: '0.541 0.427 0.043', // #8A6D0B
  sevLow: '0.176 0.349 0.569', // #2D5991
});

// Column layout summing to exact 786 pt printable width
const PDF_COLUMNS = Object.freeze([
  { key: 'severity', label: 'Priority', width: 44 },
  { key: 'typeClass', label: 'Type / Class', width: 84 },
  { key: 'state', label: 'State', width: 60 },
  { key: 'ruleName', label: 'Alarm Name', width: 96 },
  { key: 'tagName', label: 'Tag Name', width: 80 },
  { key: 'device', label: 'Device', width: 64 },
  { key: 'valCond', label: 'Value / Cond', width: 70 },
  { key: 'raised', label: 'Raised (UTC)', width: 76 },
  { key: 'cleared', label: 'Cleared (UTC)', width: 76 },
  { key: 'duration', label: 'Duration', width: 42 },
  { key: 'ackNote', label: 'Ack / Audit Note', width: 94 },
]);

/**
 * Normalize text safely to printable 7-bit ASCII / WinAnsi so built-in Helvetica
 * never renders mojibake across PDF viewers.
 *
 * @param {unknown} raw
 * @returns {string}
 */
function normalizePdfText(raw) {
  return String(raw ?? '')
    .replace(/[\u2014\u2013]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u2026/g, '...')
    .replace(/\u00B0/g, ' deg')
    .replace(/\u2264/g, '<=')
    .replace(/\u2265/g, '>=')
    .replace(/\u2260/g, '!=')
    .replace(/[\u00B7\u2022]/g, '|')
    .replace(/\u00A0/g, ' ')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .replace(/[^\x20-\x7E]/g, '?')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Escape a normalized PDF string for literal syntax `(...)`.
 *
 * @param {string} text
 * @returns {string}
 */
function escapePdfLiteral(text) {
  return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

/**
 * Estimate string width in points for built-in Type1 Helvetica / Helvetica-Bold.
 *
 * @param {string} text
 * @param {number} fontSize
 * @param {boolean} [bold]
 * @returns {number}
 */
function estimateHelveticaWidth(text, fontSize, bold = false) {
  let units = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === ' ') units += 0.28;
    else if ('ilI|!.,:;\'`'.includes(ch)) units += 0.28;
    else if ('fjrt()[]-/"'.includes(ch)) units += 0.36;
    else if ('mwMW@%#'.includes(ch)) units += 0.86;
    else if (ch >= 'A' && ch <= 'Z') units += 0.71;
    else units += 0.56;
  }
  return units * fontSize * (bold ? 1.06 : 1.0);
}

/**
 * Truncate and ellipsize normalized text so it strictly fits within maxWidth pt.
 *
 * @param {unknown} raw
 * @param {number} maxWidth
 * @param {number} fontSize
 * @param {boolean} [bold]
 * @returns {string}
 */
function fitPdfText(raw, maxWidth, fontSize, bold = false) {
  const clean = normalizePdfText(raw);
  if (!clean) return '';
  if (estimateHelveticaWidth(clean, fontSize, bold) <= maxWidth) return clean;

  const ellipsis = '...';
  const ellipsisW = estimateHelveticaWidth(ellipsis, fontSize, bold);
  if (maxWidth <= ellipsisW) return '';

  let lo = 0;
  let hi = clean.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const slice = clean.slice(0, mid).trimEnd();
    if (estimateHelveticaWidth(slice, fontSize, bold) + ellipsisW <= maxWidth) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  const fitted = clean.slice(0, lo).trimEnd();
  return fitted ? `${fitted}${ellipsis}` : '';
}

/**
 * Format a numeric PDF coordinate cleanly (2 decimal places max, no trailing zeros).
 *
 * @param {number} n
 * @returns {string}
 */
function fmtPt(n) {
  return Number.isInteger(n) ? String(n) : Number(n.toFixed(2)).toString();
}

/**
 * Map severity string to PDF RGB triple.
 *
 * @param {string} severity
 * @returns {string}
 */
function resolvePdfSeverityColor(severity) {
  const s = String(severity || '').trim().toLowerCase();
  if (s === 'critical') return PDF_COLORS.sevCritical;
  if (s === 'high') return PDF_COLORS.sevHigh;
  if (s === 'medium') return PDF_COLORS.sevMedium;
  if (s === 'low') return PDF_COLORS.sevLow;
  return PDF_COLORS.textPrimary;
}

/**
 * Build compact PDF display fields for an alarm event row.
 *
 * @param {Record<string, any>} ev
 * @returns {Record<string, string>}
 */
function extractPdfRow(ev) {
  const rec = ev && typeof ev === 'object' ? ev : {};
  const trigger = rec.triggerValue !== null && rec.triggerValue !== undefined ? String(rec.triggerValue).trim() : '';
  const cond = String(rec.thresholdText || rec.condition || '').trim();
  const valCond = trigger && cond ? `${trigger} (${cond})` : trigger || cond || '-';

  const ackBy = String(rec.ackBy || '').trim();
  const ackComment = String(rec.ackComment || '').trim();
  const shelveComment = String(rec.shelveComment || '').trim();
  let ackNote = '-';
  if (ackBy && ackComment) ackNote = `${ackBy}: ${ackComment}`;
  else if (ackBy) ackNote = ackBy;
  else if (ackComment) ackNote = ackComment;
  else if (shelveComment) ackNote = `Shelved: ${shelveComment}`;

  const typeLabel = formatAlarmTypeLabel(rec.alarmType);
  const classLabel = String(rec.alarmClassName || rec.alarmClass || 'Error').trim() || 'Error';

  return {
    severity: String(rec.priority || rec.severity || '').trim().toUpperCase() || '-',
    typeClass: `${typeLabel} / ${classLabel}`,
    state: String(rec.state || '').trim() || '-',
    ruleName: String(rec.alarmName || rec.ruleName || '').trim() || '-',
    tagName: String(rec.tagName || '').trim() || '-',
    device: String(rec.deviceName || rec.deviceId || '').trim() || '-',
    valCond,
    raised: formatCompactUtcSec(rec.raisedAtMs),
    cleared: formatCompactUtcSec(rec.clearedAtMs),
    duration: formatEventDuration(rec) || '-',
    ackNote,
  };
}

/**
 * Append a filled (and optionally stroked) rectangle operator to PDF command list.
 */
function pushPdfRect(cmds, x, y, w, h, fillColor, strokeColor = null, lineWidth = 0.5) {
  cmds.push('q');
  if (fillColor) cmds.push(`${fillColor} rg`);
  if (strokeColor) {
    cmds.push(`${fmtPt(lineWidth)} w`);
    cmds.push(`${strokeColor} RG`);
  }
  cmds.push(`${fmtPt(x)} ${fmtPt(y)} ${fmtPt(w)} ${fmtPt(h)} re`);
  if (fillColor && strokeColor) cmds.push('B');
  else if (fillColor) cmds.push('f');
  else if (strokeColor) cmds.push('S');
  cmds.push('Q');
}

/**
 * Append a single horizontal or vertical stroke line.
 */
function pushPdfLine(cmds, x1, y1, x2, y2, strokeColor, lineWidth = 0.5) {
  cmds.push('q');
  cmds.push(`${fmtPt(lineWidth)} w`);
  cmds.push(`${strokeColor} RG`);
  cmds.push(`${fmtPt(x1)} ${fmtPt(y1)} m ${fmtPt(x2)} ${fmtPt(y2)} l S`);
  cmds.push('Q');
}

/**
 * Append a single-line text draw command.
 */
function pushPdfText(cmds, text, x, y, fontKey, fontSize, color) {
  if (!text) return;
  cmds.push('BT');
  cmds.push(`/${fontKey} ${fmtPt(fontSize)} Tf`);
  cmds.push(`${color} rg`);
  cmds.push(`1 0 0 1 ${fmtPt(x)} ${fmtPt(y)} Tm`);
  cmds.push(`(${escapePdfLiteral(text)}) Tj`);
  cmds.push('ET');
}

/**
 * Render the repeated table column header strip at topY and return bottom Y.
 */
function drawPdfTableHeader(cmds, topY, pdfCols = PDF_COLUMNS) {
  const headerH = 19;
  const bottomY = topY - headerH;
  pushPdfRect(cmds, PDF_MARGIN_X, bottomY, PDF_CONTENT_W, headerH, PDF_COLORS.stripBg, PDF_COLORS.gridStroke, 0.5);
  pushPdfLine(cmds, PDF_MARGIN_X, bottomY, PDF_MARGIN_X + PDF_CONTENT_W, bottomY, PDF_COLORS.darkStroke, 1.0);

  let x = PDF_MARGIN_X;
  const textY = bottomY + 6;
  for (let i = 0; i < pdfCols.length; i += 1) {
    const col = pdfCols[i];
    if (i > 0) {
      pushPdfLine(cmds, x, bottomY, x, topY, PDF_COLORS.gridStroke, 0.4);
    }
    const label = fitPdfText(col.label, col.width - 6, 7.5, true);
    pushPdfText(cmds, label, x + 3, textY, 'F2', 7.5, PDF_COLORS.textPrimary);
    x += col.width;
  }
  return bottomY;
}

/**
 * Render one page footer with timestamp/project on left and "Page X of Y" on right.
 */
function drawPdfFooter(cmds, { generatedAtIso, projectName, pageNum, totalPages }) {
  pushPdfLine(cmds, PDF_MARGIN_X, PDF_FOOTER_LINE_Y, PDF_MARGIN_X + PDF_CONTENT_W, PDF_FOOTER_LINE_Y, PDF_COLORS.gridStroke, 0.6);

  const leftText = fitPdfText(
    `Generated UTC: ${generatedAtIso} | Project: ${projectName}`,
    PDF_CONTENT_W - 110,
    7.5,
    false
  );
  pushPdfText(cmds, leftText, PDF_MARGIN_X, PDF_FOOTER_TEXT_Y, 'F1', 7.5, PDF_COLORS.textMuted);

  const rightText = `Page ${pageNum} of ${totalPages}`;
  const rightW = estimateHelveticaWidth(rightText, 7.5, false);
  pushPdfText(cmds, rightText, PDF_MARGIN_X + PDF_CONTENT_W - rightW, PDF_FOOTER_TEXT_Y, 'F1', 7.5, PDF_COLORS.textMuted);
}

/**
 * Render a single alarm event row in the PDF table.
 */
function drawPdfEventRow(cmds, ev, topY, rowH, isZebra, pdfCols = PDF_COLUMNS, isDynamic = false) {
  const bottomY = topY - rowH;
  const bg = isZebra ? PDF_COLORS.zebraBg : PDF_COLORS.whiteBg;
  pushPdfRect(cmds, PDF_MARGIN_X, bottomY, PDF_CONTENT_W, rowH, bg, PDF_COLORS.gridStroke, 0.35);

  const row = isDynamic ? null : extractPdfRow(ev);
  let x = PDF_MARGIN_X;
  const textY = bottomY + 5.5;
  const fontSize = 7;

  for (let i = 0; i < pdfCols.length; i += 1) {
    const col = pdfCols[i];
    if (i > 0) {
      pushPdfLine(cmds, x, bottomY, x, topY, PDF_COLORS.gridStroke, 0.3);
    }
    const rawCellVal = isDynamic
      ? extractDynamicFieldValue(ev, col, { compactUtc: true })
      : row[col.key];
    const isSeverityCol = col.key === 'severity' || col.key === 'priority';
    const fontKey = isSeverityCol ? 'F2' : 'F1';
    const color = isSeverityCol ? resolvePdfSeverityColor(rawCellVal) : PDF_COLORS.textPrimary;
    const text = fitPdfText(rawCellVal, col.width - 6, fontSize, isSeverityCol);
    pushPdfText(cmds, text, x + 3, textY, fontKey, fontSize, color);
    x += col.width;
  }
  return bottomY;
}

/**
 * Assemble complete PDF 1.4 binary buffer with byte-exact xref table.
 *
 * @param {string[]} pageStreams Array of ASCII PDF content streams (one per page)
 * @returns {Buffer}
 */
function assemblePdf14Binary(pageStreams) {
  const pageCount = pageStreams.length;
  const pageObjIds = [];
  const objects = new Map();

  for (let i = 0; i < pageCount; i += 1) {
    const pageObjId = 5 + i * 2;
    const contentObjId = 6 + i * 2;
    pageObjIds.push(pageObjId);

    const streamBuf = Buffer.from(pageStreams[i], 'latin1');
    objects.set(
      pageObjId,
      Buffer.from(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PDF_PAGE_W} ${PDF_PAGE_H}] ` +
          `/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentObjId} 0 R >>`,
        'latin1'
      )
    );
    objects.set(
      contentObjId,
      Buffer.concat([
        Buffer.from(`<< /Length ${streamBuf.length} >>\nstream\n`, 'latin1'),
        streamBuf,
        Buffer.from('\nendstream', 'latin1'),
      ])
    );
  }

  // Root catalog, page tree, and built-in Type1 Helvetica fonts
  objects.set(1, Buffer.from('<< /Type /Catalog /Pages 2 0 R >>', 'latin1'));
  objects.set(
    2,
    Buffer.from(
      `<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageCount} >>`,
      'latin1'
    )
  );
  objects.set(
    3,
    Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>', 'latin1')
  );
  objects.set(
    4,
    Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>', 'latin1')
  );

  const totalObjects = 4 + pageCount * 2;
  const chunks = [];
  // PDF 1.4 header + binary comment bytes per spec
  const headerBuf = Buffer.from([
    0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, // %PDF-1.4\n
    0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a, // %<4 high-bit bytes>\n
  ]);
  chunks.push(headerBuf);
  let byteOffset = headerBuf.length;

  const offsets = new Array(totalObjects + 1).fill(0);
  for (let objId = 1; objId <= totalObjects; objId += 1) {
    offsets[objId] = byteOffset;
    const prefix = Buffer.from(`${objId} 0 obj\n`, 'latin1');
    const body = objects.get(objId);
    const suffix = Buffer.from('\nendobj\n', 'latin1');
    chunks.push(prefix, body, suffix);
    byteOffset += prefix.length + body.length + suffix.length;
  }

  const xrefOffset = byteOffset;
  const xrefLines = [`xref\n0 ${totalObjects + 1}\n`, '0000000000 65535 f \n'];
  for (let objId = 1; objId <= totalObjects; objId += 1) {
    xrefLines.push(`${String(offsets[objId]).padStart(10, '0')} 00000 n \n`);
  }
  const trailer =
    `trailer\n<< /Size ${totalObjects + 1} /Root 1 0 R >>\n` +
    `startxref\n${xrefOffset}\n%%EOF\n`;

  chunks.push(Buffer.from(xrefLines.join('') + trailer, 'latin1'));
  return Buffer.concat(chunks);
}

/**
 * Build a multi-page Landscape A4 PDF 1.4 alarm history report with WinCC styling.
 *
 * @param {{ title?: string, projectName?: string, generatedAtIso?: string, filterSummary?: string | Record<string, any>, severitySummary?: Record<string, any>, events?: any[] }} payload
 * @returns {{ buffer: Buffer, mimeType: string, rowCount: number }}
 */
export function buildAlarmReportPdf(payload = {}) {
  const { title, projectName, generatedAtIso, filterSummary, summary, events } =
    normalizeReportPayload(payload);
  const dynCols = resolveDynamicColumns(payload.columns);
  const activePdfCols = dynCols
    ? (() => {
        const widths = computePdfColumnWidths(dynCols, PDF_CONTENT_W);
        return dynCols.map((c, idx) => ({
          key: c.key,
          label: c.label,
          width: widths[idx],
          kind: c.kind,
          defaultValue: c.defaultValue,
        }));
      })()
    : PDF_COLUMNS;
  const isDynamicPdf = Boolean(dynCols);

  const rowH = 17;
  const headerH = 19;

  // Vertical layout geometry
  const p1TitleH = 28;
  const p1MetaH = 44;
  const p1Gap = 8;
  const p1TableHeaderTop = PDF_TOP_Y - p1TitleH - p1MetaH - p1Gap; // 491
  const p1RowsTop = p1TableHeaderTop - headerH; // 472
  const p1Capacity = Math.max(1, Math.floor((p1RowsTop - PDF_TABLE_BOTTOM_Y) / rowH));

  const contTitleH = 20;
  const contGap = 6;
  const contTableHeaderTop = PDF_TOP_Y - contTitleH - contGap; // 545
  const contRowsTop = contTableHeaderTop - headerH; // 526
  const contCapacity = Math.max(1, Math.floor((contRowsTop - PDF_TABLE_BOTTOM_Y) / rowH));

  // Paginate events into page slices up front so totalPages is exact
  const pages = [];
  if (events.length === 0) {
    pages.push({ isFirst: true, startIdx: 0, items: [] });
  } else {
    let cursor = 0;
    let isFirst = true;
    while (cursor < events.length) {
      const cap = isFirst ? p1Capacity : contCapacity;
      const slice = events.slice(cursor, cursor + cap);
      pages.push({ isFirst, startIdx: cursor, items: slice });
      cursor += slice.length;
      isFirst = false;
    }
  }

  const totalPages = pages.length;
  const pageStreams = [];

  for (let p = 0; p < totalPages; p += 1) {
    const page = pages[p];
    const cmds = [];
    let tableHeaderTopY;

    if (page.isFirst) {
      // Title bar (#2C3D52)
      const titleBottom = PDF_TOP_Y - p1TitleH;
      pushPdfRect(cmds, PDF_MARGIN_X, titleBottom, PDF_CONTENT_W, p1TitleH, PDF_COLORS.titleBg);
      const titleText = fitPdfText(title, PDF_CONTENT_W - 16, 12.5, true);
      pushPdfText(cmds, titleText, PDF_MARGIN_X + 8, titleBottom + 9.5, 'F2', 12.5, PDF_COLORS.titleText);

      // Metadata block (#E8EDF4)
      const metaBottom = titleBottom - p1MetaH;
      pushPdfRect(cmds, PDF_MARGIN_X, metaBottom, PDF_CONTENT_W, p1MetaH, PDF_COLORS.stripBg, PDF_COLORS.gridStroke, 0.6);

      // Meta line 1: Project (left) & Generated UTC (right)
      const projLabel = fitPdfText(`Project: ${projectName}`, PDF_CONTENT_W * 0.56, 8, true);
      pushPdfText(cmds, projLabel, PDF_MARGIN_X + 8, titleBottom - 13, 'F2', 8, PDF_COLORS.textPrimary);

      const genText = fitPdfText(`Generated UTC: ${generatedAtIso}`, PDF_CONTENT_W * 0.4, 8, false);
      const genW = estimateHelveticaWidth(genText, 8, false);
      pushPdfText(cmds, genText, PDF_MARGIN_X + PDF_CONTENT_W - 8 - genW, titleBottom - 13, 'F1', 8, PDF_COLORS.textMuted);

      // Meta line 2: Applied Filters
      const filterText = fitPdfText(`Applied Filters: ${filterSummary}`, PDF_CONTENT_W - 16, 7.8, false);
      pushPdfText(cmds, filterText, PDF_MARGIN_X + 8, titleBottom - 25.5, 'F1', 7.8, PDF_COLORS.textPrimary);

      // Meta line 3: Severity Summary with colored counts
      const summaryY = titleBottom - 38;
      let sx = PDF_MARGIN_X + 8;
      const summarySegments = [
        { text: `Summary: Total ${summary.total}`, color: PDF_COLORS.textPrimary, bold: true },
        { text: '   |   ', color: PDF_COLORS.textMuted, bold: false },
        { text: `Critical: ${summary.critical}`, color: PDF_COLORS.sevCritical, bold: true },
        { text: '   |   ', color: PDF_COLORS.textMuted, bold: false },
        { text: `High: ${summary.high}`, color: PDF_COLORS.sevHigh, bold: true },
        { text: '   |   ', color: PDF_COLORS.textMuted, bold: false },
        { text: `Medium: ${summary.medium}`, color: PDF_COLORS.sevMedium, bold: true },
        { text: '   |   ', color: PDF_COLORS.textMuted, bold: false },
        { text: `Low: ${summary.low}`, color: PDF_COLORS.sevLow, bold: true },
      ];
      for (const seg of summarySegments) {
        const cleanSeg = normalizePdfText(seg.text);
        pushPdfText(cmds, cleanSeg, sx, summaryY, seg.bold ? 'F2' : 'F1', 8, seg.color);
        sx += estimateHelveticaWidth(cleanSeg, 8, seg.bold) + (seg.text.includes('|') ? 8 : 2);
      }

      tableHeaderTopY = p1TableHeaderTop;
    } else {
      // Continuation page compact title bar
      const titleBottom = PDF_TOP_Y - contTitleH;
      pushPdfRect(cmds, PDF_MARGIN_X, titleBottom, PDF_CONTENT_W, contTitleH, PDF_COLORS.titleBg);
      const contTitle = fitPdfText(`${title} (Continued)`, PDF_CONTENT_W - 16, 9.5, true);
      pushPdfText(cmds, contTitle, PDF_MARGIN_X + 8, titleBottom + 6.5, 'F2', 9.5, PDF_COLORS.titleText);

      tableHeaderTopY = contTableHeaderTop;
    }

    // Table headers (repeated on every page)
    let curY = drawPdfTableHeader(cmds, tableHeaderTopY, activePdfCols);

    if (page.items.length === 0) {
      const emptyH = 26;
      const emptyBottom = curY - emptyH;
      pushPdfRect(cmds, PDF_MARGIN_X, emptyBottom, PDF_CONTENT_W, emptyH, PDF_COLORS.whiteBg, PDF_COLORS.gridStroke, 0.5);
      const msg = normalizePdfText(EMPTY_MESSAGE);
      const msgW = estimateHelveticaWidth(msg, 9, false);
      pushPdfText(cmds, msg, PDF_MARGIN_X + Math.max(8, (PDF_CONTENT_W - msgW) / 2), emptyBottom + 9.5, 'F1', 9, PDF_COLORS.textMuted);
    } else {
      for (let i = 0; i < page.items.length; i += 1) {
        const globalIdx = page.startIdx + i;
        curY = drawPdfEventRow(cmds, page.items[i], curY, rowH, globalIdx % 2 === 1, activePdfCols, isDynamicPdf);
      }
    }

    // Page footer
    drawPdfFooter(cmds, {
      generatedAtIso,
      projectName,
      pageNum: p + 1,
      totalPages,
    });

    pageStreams.push(cmds.join('\n'));
  }

  const pdfBuffer = assemblePdf14Binary(pageStreams);
  return {
    buffer: pdfBuffer,
    mimeType: PDF_MIME,
    rowCount: events.length,
  };
}
