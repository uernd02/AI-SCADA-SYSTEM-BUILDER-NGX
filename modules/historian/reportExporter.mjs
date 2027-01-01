// Pure Node.js Historian report exporters (CSV, OOXML XLSX, PDF 1.4).
// ZERO external npm dependencies (node:zlib + ./filterDomain.js + ./domain.mjs only).
// ZERO cross-module imports.

import { deflateRawSync } from 'node:zlib';
import { escapeCsvCell } from './domain.mjs';
import { sanitizeReportTitle } from './filterDomain.js';

const CSV_MIME = 'text/csv; charset=utf-8';
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const PDF_MIME = 'application/pdf';

const MAX_PDF_ROWS = 25000;

export const HISTORIAN_REPORT_CSV_COLUMNS = Object.freeze([
  'timestamp_iso',
  'ts_ms',
  'tag_name',
  'device_name',
  'device_id',
  'value',
  'unit',
  'quality',
  'source',
]);

const EMPTY_MESSAGE = 'No recorded historian samples matched the applied filter criteria.';

// ============================================================================
// Shared Normalization & Security Helpers
// ============================================================================

function neutralizeFormulaText(text) {
  if (!text) return '';
  const trimmed = text.trimStart();
  const isPureSignedNumber = /^[+-]?\d+(?:\.\d+)?$/.test(trimmed);
  if (!isPureSignedNumber && (/^[=+\-@\t\r]/.test(text) || /^[=+\-@]/.test(trimmed))) {
    return `'${text}`;
  }
  return text;
}

function formatUtcTimestamp(tsMs) {
  const n = Number(tsMs);
  if (!Number.isFinite(n) || n <= 0) return '';
  return new Date(n).toISOString().replace('T', ' ').replace('Z', ' UTC');
}

function formatIsoTimestamp(tsMs) {
  const n = Number(tsMs);
  if (!Number.isFinite(n) || n <= 0) return '';
  return new Date(n).toISOString();
}

function extractDisplayValue(sample) {
  const valueText = sample?.valueText !== undefined ? sample.valueText : sample?.value_text;
  const valueNum = sample?.valueNum !== undefined ? sample.valueNum : sample?.value_num;
  if (valueText !== null && valueText !== undefined && valueText !== '') {
    return String(valueText);
  }
  if (valueNum !== null && valueNum !== undefined && Number.isFinite(Number(valueNum))) {
    return Number(valueNum);
  }
  if (sample?.value !== null && sample?.value !== undefined) {
    return sample.value;
  }
  return '';
}

function normalizeQualitySummary(qualitySummary, samples) {
  if (qualitySummary && typeof qualitySummary === 'object' && Number.isFinite(Number(qualitySummary.total))) {
    return {
      total: Number(qualitySummary.total || 0),
      good: Number(qualitySummary.good || 0),
      stale: Number(qualitySummary.stale || 0),
      bad: Number(qualitySummary.bad || 0),
      disconnected: Number(qualitySummary.disconnected || 0),
    };
  }
  const counts = { total: samples.length, good: 0, stale: 0, bad: 0, disconnected: 0 };
  for (const s of samples) {
    const q = String(s?.quality || '').toUpperCase();
    if (q === 'GOOD') counts.good += 1;
    else if (q === 'STALE') counts.stale += 1;
    else if (q === 'BAD') counts.bad += 1;
    else if (q === 'DISCONNECTED') counts.disconnected += 1;
  }
  return counts;
}

function normalizeReportPayload(input = {}) {
  const samples = Array.isArray(input.samples) ? input.samples : [];
  const title = sanitizeReportTitle(input.title, 'Historian Data Report');
  const projectName = String(input.projectName ?? '').trim() || 'SCADA Project';
  const generatedAtIso = String(input.generatedAtIso ?? '').trim() || new Date().toISOString();
  const filterSummary = String(input.filterSummary ?? '').trim() || 'All recorded historian samples';
  const summary = normalizeQualitySummary(input.qualitySummary, samples);
  const summaryLine =
    `Total: ${summary.total} | GOOD: ${summary.good} | STALE: ${summary.stale} | BAD: ${summary.bad} | DISCONNECTED: ${summary.disconnected}`;

  return {
    title,
    projectName,
    generatedAtIso,
    filterSummary,
    summary,
    summaryLine,
    samples,
  };
}

// ============================================================================
// 1. CSV EXPORTER (Both Streaming Helpers & Buffer Builder)
// ============================================================================

/**
 * Build formula-safe CSV metadata + column header block for streaming or buffered CSV downloads.
 *
 * @param {{ title?: string, projectName?: string, generatedAtIso?: string, filterSummary?: string, qualitySummary?: Record<string, any> }} meta
 * @returns {string}
 */
export function buildHistorianCsvHeaderBlock(meta = {}) {
  const title = sanitizeReportTitle(meta.title, 'Historian Data Report');
  const projectName = String(meta.projectName ?? '').trim() || 'SCADA Project';
  const generatedAtIso = String(meta.generatedAtIso ?? '').trim() || new Date().toISOString();
  const filterSummary = String(meta.filterSummary ?? '').trim() || 'All recorded historian samples';
  const q = meta.qualitySummary || null;
  const lines = [
    ['Report Title', title].map(escapeCsvCell).join(','),
    ['Project', projectName].map(escapeCsvCell).join(','),
    ['Generated UTC', generatedAtIso].map(escapeCsvCell).join(','),
    ['Applied Filters', filterSummary].map(escapeCsvCell).join(','),
  ];
  if (q && Number.isFinite(Number(q.total))) {
    const summaryLine = `Total: ${q.total} | GOOD: ${q.good || 0} | STALE: ${q.stale || 0} | BAD: ${q.bad || 0} | DISCONNECTED: ${q.disconnected || 0}`;
    lines.push(['Quality Summary', summaryLine].map(escapeCsvCell).join(','));
  }
  lines.push('');
  lines.push(HISTORIAN_REPORT_CSV_COLUMNS.map(escapeCsvCell).join(','));
  return `${lines.join('\r\n')}\r\n`;
}

/**
 * Build a formula-safe CSV row for a single enriched historian sample.
 *
 * @param {Record<string, any>} sample
 * @returns {string}
 */
export function buildHistorianReportCsvRow(sample) {
  const tsMs = Number(sample?.tsMs ?? sample?.ts_ms ?? 0);
  const iso = formatIsoTimestamp(tsMs);
  const tagName = sample?.tagName ?? sample?.tag_name ?? '';
  const deviceId = sample?.deviceId ?? sample?.device_id ?? '';
  const deviceName = sample?.deviceName || deviceId || '';
  const val = extractDisplayValue(sample);
  const unit = sample?.unit ?? '';
  const quality = sample?.quality ?? '';
  const source = sample?.source ?? '';

  return [
    escapeCsvCell(iso),
    escapeCsvCell(Number.isFinite(tsMs) && tsMs > 0 ? tsMs : ''),
    escapeCsvCell(tagName),
    escapeCsvCell(deviceName),
    escapeCsvCell(deviceId),
    escapeCsvCell(val),
    escapeCsvCell(unit),
    escapeCsvCell(quality),
    escapeCsvCell(source),
  ].join(',');
}

/**
 * Build a complete UTF-8 BOM formula-safe CSV report Buffer.
 *
 * @param {Record<string, any>} payload
 * @returns {{ buffer: Buffer, mimeType: string, rowCount: number }}
 */
export function buildHistorianReportCsv(payload = {}) {
  const { title, projectName, generatedAtIso, filterSummary, summary, samples } =
    normalizeReportPayload(payload);

  const headerBlock = buildHistorianCsvHeaderBlock({
    title,
    projectName,
    generatedAtIso,
    filterSummary,
    qualitySummary: summary,
  });

  const bodyLines = [];
  for (const s of samples) {
    bodyLines.push(`${buildHistorianReportCsvRow(s)}\r\n`);
  }

  return {
    buffer: Buffer.from(`\uFEFF${headerBlock}${bodyLines.join('')}`, 'utf8'),
    mimeType: CSV_MIME,
    rowCount: samples.length,
  };
}

// ============================================================================
// 2. OOXML XLSX EXPORTER (Pure Node.js PKZIP + XML, zero external npm deps)
// ============================================================================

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

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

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

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compressedBuf.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressedBuf);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(compressedBuf.length, 20);
    centralHeader.writeUInt32LE(rawBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(localOffset, 42);

    centralParts.push(centralHeader, nameBuf);
    localOffset += localHeader.length + nameBuf.length + compressedBuf.length;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(localOffset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirBuf, eocd]);
}

function escapeXml(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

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

function buildXlsxCell(colIdx, rowIdx, value, styleId, { preferNumber = false } = {}) {
  const ref = `${colIndexToLetters(colIdx)}${rowIdx}`;
  if (preferNumber && typeof value === 'number' && Number.isFinite(value)) {
    return `<c r="${ref}" s="${styleId}"><v>${value}</v></c>`;
  }
  const raw = value === null || value === undefined ? '' : String(value);
  const safe = neutralizeFormulaText(raw);
  const escaped = escapeXml(safe);
  const preserve = /^\s|\s$|\n/.test(safe) ? ' xml:space="preserve"' : '';
  return `<c r="${ref}" t="inlineStr" s="${styleId}"><is><t${preserve}>${escaped}</t></is></c>`;
}

function buildXlsxStylesXml() {
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
    '<fonts count="7">',
    // 0: Normal
    '<font><sz val="10"/><color rgb="FF1F2937"/><name val="Calibri"/></font>',
    // 1: Title Banner (White Bold 13pt)
    '<font><b/><sz val="13"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>',
    // 2: Bold Dark Header
    '<font><b/><sz val="10"/><color rgb="FF1B2430"/><name val="Calibri"/></font>',
    // 3: Quality GOOD (Green Bold)
    '<font><b/><sz val="10"/><color rgb="FF15803D"/><name val="Calibri"/></font>',
    // 4: Quality STALE (Amber Bold)
    '<font><b/><sz val="10"/><color rgb="FFB45309"/><name val="Calibri"/></font>',
    // 5: Quality BAD/DISCONNECTED (Red Bold)
    '<font><b/><sz val="10"/><color rgb="FFB91C1C"/><name val="Calibri"/></font>',
    // 6: Muted italic
    '<font><i/><sz val="10"/><color rgb="FF64748B"/><name val="Calibri"/></font>',
    '</fonts>',
    '<fills count="8">',
    '<fill><patternFill patternType="none"/></fill>',
    '<fill><patternFill patternType="gray125"/></fill>',
    // 2: Dark Title Banner (#2C3D52)
    '<fill><patternFill patternType="solid"><fgColor rgb="FF2C3D52"/><bgColor indexed="64"/></patternFill></fill>',
    // 3: Header Strip (#E8EDF4)
    '<fill><patternFill patternType="solid"><fgColor rgb="FFE8EDF4"/><bgColor indexed="64"/></patternFill></fill>',
    // 4: Zebra Row (#F8FAFC)
    '<fill><patternFill patternType="solid"><fgColor rgb="FFF8FAFC"/><bgColor indexed="64"/></patternFill></fill>',
    // 5: GOOD tint (#DCFCE7)
    '<fill><patternFill patternType="solid"><fgColor rgb="FFDCFCE7"/><bgColor indexed="64"/></patternFill></fill>',
    // 6: STALE tint (#FEF3C7)
    '<fill><patternFill patternType="solid"><fgColor rgb="FFFEF3C7"/><bgColor indexed="64"/></patternFill></fill>',
    // 7: BAD tint (#FEE2E2)
    '<fill><patternFill patternType="solid"><fgColor rgb="FFFEE2E2"/><bgColor indexed="64"/></patternFill></fill>',
    '</fills>',
    '<borders count="2">',
    '<border><left/><right/><top/><bottom/><diagonal/></border>',
    '<border>',
    '<left style="thin"><color rgb="FFD5DDE7"/></left>',
    '<right style="thin"><color rgb="FFD5DDE7"/></right>',
    '<top style="thin"><color rgb="FFD5DDE7"/></top>',
    '<bottom style="thin"><color rgb="FFD5DDE7"/></bottom>',
    '<diagonal/>',
    '</border>',
    '</borders>',
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>',
    '<cellXfs count="11">',
    // 0: Default
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>',
    // 1: Title Banner
    '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>',
    // 2: Table/Meta Header
    '<xf numFmtId="0" fontId="2" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>',
    // 3: Data cell (white)
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>',
    // 4: Data cell (zebra)
    '<xf numFmtId="0" fontId="0" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>',
    // 5: Numeric cell (white, right-aligned)
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>',
    // 6: Numeric cell (zebra, right-aligned)
    '<xf numFmtId="0" fontId="0" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>',
    // 7: Quality GOOD
    '<xf numFmtId="0" fontId="3" fillId="5" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>',
    // 8: Quality STALE
    '<xf numFmtId="0" fontId="4" fillId="6" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>',
    // 9: Quality BAD/DISCONNECTED
    '<xf numFmtId="0" fontId="5" fillId="7" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>',
    // 10: Empty italic
    '<xf numFmtId="0" fontId="6" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>',
    '</cellXfs>',
    '</styleSheet>',
  ].join('');
}

function qualityXlsxStyle(quality, zebra) {
  const q = String(quality || '').toUpperCase();
  if (q === 'GOOD') return 7;
  if (q === 'STALE') return 8;
  if (q === 'BAD' || q === 'DISCONNECTED') return 9;
  return zebra ? 4 : 3;
}

function buildSummarySheetXml({ title, projectName, generatedAtIso, filterSummary, summary, samples }) {
  const distinctDevices = new Set(samples.map((s) => s.deviceName || s.deviceId).filter(Boolean)).size;
  const distinctTags = new Set(samples.map((s) => s.tagName).filter(Boolean)).size;

  const metaRows = [
    ['Project', projectName],
    ['Generated UTC', generatedAtIso],
    ['Applied Filters', filterSummary],
    ['Total Matching Samples', summary.total],
    ['Distinct Devices (in Export)', distinctDevices],
    ['Distinct Tags (in Export)', distinctTags],
    ['GOOD Quality Samples', summary.good],
    ['STALE Quality Samples', summary.stale],
    ['BAD Quality Samples', summary.bad],
    ['DISCONNECTED Samples', summary.disconnected],
  ];

  const rowsXml = [];
  rowsXml.push(
    `<row r="1" ht="26" customHeight="1">${buildXlsxCell(1, 1, title, 1)}${buildXlsxCell(2, 1, '', 1)}</row>`
  );
  rowsXml.push(
    `<row r="2" ht="20" customHeight="1">${buildXlsxCell(1, 2, 'Metric', 2)}${buildXlsxCell(2, 2, 'Value', 2)}</row>`
  );

  for (let i = 0; i < metaRows.length; i += 1) {
    const rIdx = i + 3;
    const [label, val] = metaRows[i];
    const isNum = typeof val === 'number';
    const valStyle = isNum ? (i % 2 === 1 ? 6 : 5) : (i % 2 === 1 ? 4 : 3);
    rowsXml.push(
      `<row r="${rIdx}" ht="19" customHeight="1">${buildXlsxCell(1, rIdx, label, 2)}${buildXlsxCell(2, rIdx, val, valStyle, { preferNumber: isNum })}</row>`
    );
  }

  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
    '<cols><col min="1" max="1" width="28" customWidth="1"/><col min="2" max="2" width="76" customWidth="1"/></cols>',
    `<sheetData>${rowsXml.join('')}</sheetData>`,
    '<mergeCells count="1"><mergeCell ref="A1:B1"/></mergeCells>',
    '</worksheet>',
  ].join('');
}

function buildSamplesSheetXml({ title, filterSummary, samples }) {
  const headers = [
    { label: 'Timestamp (UTC)', width: 24 },
    { label: 'Epoch (ms)', width: 16 },
    { label: 'Device Name', width: 26 },
    { label: 'Device ID', width: 22 },
    { label: 'Tag Name', width: 28 },
    { label: 'Value', width: 16 },
    { label: 'Unit', width: 12 },
    { label: 'Quality', width: 15 },
    { label: 'Source', width: 16 },
  ];

  const colCount = headers.length;
  const lastCol = colIndexToLetters(colCount);
  const colsXml = headers
    .map((h, i) => `<col min="${i + 1}" max="${i + 1}" width="${h.width}" customWidth="1"/>`)
    .join('');

  const rowsXml = [];
  // Row 1: Title banner
  let r1 = '';
  for (let c = 1; c <= colCount; c += 1) {
    r1 += buildXlsxCell(c, 1, c === 1 ? title : '', 1);
  }
  rowsXml.push(`<row r="1" ht="26" customHeight="1">${r1}</row>`);

  // Row 2: Applied filters strip
  let r2 = '';
  for (let c = 1; c <= colCount; c += 1) {
    r2 += buildXlsxCell(c, 2, c === 1 ? `Applied Filters: ${filterSummary}` : '', 2);
  }
  rowsXml.push(`<row r="2" ht="20" customHeight="1">${r2}</row>`);

  // Row 3: Column headers
  const r3 = headers.map((h, i) => buildXlsxCell(i + 1, 3, h.label, 2)).join('');
  rowsXml.push(`<row r="3" ht="21" customHeight="1">${r3}</row>`);

  if (samples.length === 0) {
    let emptyCells = '';
    for (let c = 1; c <= colCount; c += 1) {
      emptyCells += buildXlsxCell(c, 4, c === 1 ? EMPTY_MESSAGE : '', 10);
    }
    rowsXml.push(`<row r="4" ht="22" customHeight="1">${emptyCells}</row>`);
  } else {
    for (let i = 0; i < samples.length; i += 1) {
      const s = samples[i];
      const rowIdx = i + 4;
      const zebra = i % 2 === 1;
      const textStyle = zebra ? 4 : 3;
      const numStyle = zebra ? 6 : 5;
      const qStyle = qualityXlsxStyle(s.quality, zebra);

      const tsMs = Number(s?.tsMs ?? s?.ts_ms ?? 0);
      const val = extractDisplayValue(s);
      const isValNum = typeof val === 'number' && Number.isFinite(val);

      const cells = [
        buildXlsxCell(1, rowIdx, formatUtcTimestamp(tsMs), textStyle),
        buildXlsxCell(2, rowIdx, Number.isFinite(tsMs) && tsMs > 0 ? tsMs : '', numStyle, { preferNumber: true }),
        buildXlsxCell(3, rowIdx, s.deviceName || s.deviceId || '', textStyle),
        buildXlsxCell(4, rowIdx, s.deviceId || '', textStyle),
        buildXlsxCell(5, rowIdx, s.tagName || '', textStyle),
        buildXlsxCell(6, rowIdx, val, isValNum ? numStyle : textStyle, { preferNumber: isValNum }),
        buildXlsxCell(7, rowIdx, s.unit || '', textStyle),
        buildXlsxCell(8, rowIdx, String(s.quality || '').toUpperCase(), qStyle),
        buildXlsxCell(9, rowIdx, s.source || '', textStyle),
      ].join('');

      rowsXml.push(`<row r="${rowIdx}" ht="18" customHeight="1">${cells}</row>`);
    }
  }

  const lastRow = Math.max(4, samples.length + 3);
  const merges = [
    `<mergeCell ref="A1:${lastCol}1"/>`,
    `<mergeCell ref="A2:${lastCol}2"/>`,
  ];
  if (samples.length === 0) {
    merges.push(`<mergeCell ref="A4:${lastCol}4"/>`);
  }

  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
    '<sheetViews><sheetView workbookViewId="0"><pane ySplit="3" topLeftCell="A4" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>',
    `<cols>${colsXml}</cols>`,
    `<sheetData>${rowsXml.join('')}</sheetData>`,
    `<autoFilter ref="A3:${lastCol}${lastRow}"/>`,
    `<mergeCells count="${merges.length}">${merges.join('')}</mergeCells>`,
    '</worksheet>',
  ].join('');
}

/**
 * Build a multi-sheet OOXML Excel (.xlsx) workbook Buffer for Historian samples.
 *
 * @param {Record<string, any>} payload
 * @returns {{ buffer: Buffer, mimeType: string, rowCount: number }}
 */
export function buildHistorianReportXlsx(payload = {}) {
  const normalized = normalizeReportPayload(payload);
  const summarySheetXml = buildSummarySheetXml(normalized);
  const samplesSheetXml = buildSamplesSheetXml(normalized);
  const stylesXml = buildXlsxStylesXml();

  const contentTypesXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '<Default Extension="xml" ContentType="application/xml"/>',
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
    '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>',
    '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>',
    '</Types>',
  ].join('');

  const rootRelsXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>',
    '</Relationships>',
  ].join('');

  const workbookXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
    '<sheets>',
    '<sheet name="Historian Samples" sheetId="1" r:id="rId1"/>',
    '<sheet name="Summary" sheetId="2" r:id="rId2"/>',
    '</sheets>',
    '</workbook>',
  ].join('');

  const workbookRelsXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>',
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>',
    '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>',
    '</Relationships>',
  ].join('');

  const buffer = buildZipArchive([
    { name: '[Content_Types].xml', content: contentTypesXml },
    { name: '_rels/.rels', content: rootRelsXml },
    { name: 'xl/workbook.xml', content: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', content: workbookRelsXml },
    { name: 'xl/styles.xml', content: stylesXml },
    { name: 'xl/worksheets/sheet1.xml', content: samplesSheetXml },
    { name: 'xl/worksheets/sheet2.xml', content: summarySheetXml },
  ]);

  return {
    buffer,
    mimeType: XLSX_MIME,
    rowCount: normalized.samples.length,
  };
}

// ============================================================================
// 3. PDF 1.4 EXPORTER (Landscape A4, Multi-Page, Byte-Exact XRef, Zero Deps)
// ============================================================================

const PDF_PAGE_W = 842; // A4 Landscape width in pt
const PDF_PAGE_H = 595; // A4 Landscape height in pt
const PDF_MARGIN_X = 28;
const PDF_TOP_Y = 567;
const PDF_FOOTER_LINE_Y = 36;
const PDF_FOOTER_TEXT_Y = 23;
const PDF_TABLE_BOTTOM_Y = 46;
const PDF_CONTENT_W = PDF_PAGE_W - PDF_MARGIN_X * 2; // 786 pt

const PDF_COLORS = Object.freeze({
  titleBg: '0.173 0.239 0.322', // #2C3D52
  titleText: '1 1 1',
  stripBg: '0.910 0.929 0.957', // #E8EDF4
  zebraBg: '0.973 0.980 0.988', // #F8FAFC
  whiteBg: '1 1 1',
  gridStroke: '0.820 0.855 0.898',
  darkStroke: '0.280 0.350 0.440',
  textPrimary: '0.120 0.160 0.216',
  textMuted: '0.380 0.440 0.510',
  qGood: '0.082 0.502 0.239', // Green
  qStale: '0.706 0.325 0.035', // Amber
  qBad: '0.725 0.110 0.110', // Red
});

// Column widths sum to exactly 786 pt
const PDF_COLUMNS = Object.freeze([
  { key: 'timestamp', label: 'Timestamp (UTC)', width: 132, align: 'left' },
  { key: 'device', label: 'Device', width: 162, align: 'left' },
  { key: 'tag', label: 'Tag Name', width: 186, align: 'left' },
  { key: 'value', label: 'Value', width: 102, align: 'right' },
  { key: 'unit', label: 'Unit', width: 54, align: 'left' },
  { key: 'quality', label: 'Quality', width: 78, align: 'center' },
  { key: 'source', label: 'Source', width: 72, align: 'left' },
]);

function fmtPt(n) {
  return Number(n).toFixed(2).replace(/\.00$/, '');
}

function normalizePdfText(value) {
  return String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapePdfLiteral(text) {
  return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function estimateHelveticaWidth(text, fontSize, isBold = false) {
  const factor = isBold ? 0.56 : 0.52;
  let units = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if ('iIl1!.,:;|'.includes(ch)) units += 0.32;
    else if ('mwMW@%#'.includes(ch)) units += 0.85;
    else if (ch === ' ') units += 0.28;
    else units += factor;
  }
  return units * fontSize;
}

function fitPdfText(raw, maxWidthPt, fontSize, isBold = false) {
  const text = normalizePdfText(raw);
  if (!text) return '';
  if (estimateHelveticaWidth(text, fontSize, isBold) <= maxWidthPt) return text;
  const ellipsis = '...';
  const ellW = estimateHelveticaWidth(ellipsis, fontSize, isBold);
  const target = Math.max(0, maxWidthPt - ellW);
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const next = out + text[i];
    if (estimateHelveticaWidth(next, fontSize, isBold) > target) break;
    out = next;
  }
  return `${out.trimEnd()}${ellipsis}`;
}

function resolvePdfQualityColor(q) {
  const upper = String(q || '').toUpperCase();
  if (upper === 'GOOD') return PDF_COLORS.qGood;
  if (upper === 'STALE') return PDF_COLORS.qStale;
  if (upper === 'BAD' || upper === 'DISCONNECTED') return PDF_COLORS.qBad;
  return PDF_COLORS.textPrimary;
}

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

function pushPdfLine(cmds, x1, y1, x2, y2, strokeColor, lineWidth = 0.5) {
  cmds.push('q');
  cmds.push(`${fmtPt(lineWidth)} w`);
  cmds.push(`${strokeColor} RG`);
  cmds.push(`${fmtPt(x1)} ${fmtPt(y1)} m ${fmtPt(x2)} ${fmtPt(y2)} l S`);
  cmds.push('Q');
}

function pushPdfText(cmds, text, x, y, fontKey, fontSize, color) {
  if (!text) return;
  cmds.push('BT');
  cmds.push(`/${fontKey} ${fmtPt(fontSize)} Tf`);
  cmds.push(`${color} rg`);
  cmds.push(`1 0 0 1 ${fmtPt(x)} ${fmtPt(y)} Tm`);
  cmds.push(`(${escapePdfLiteral(text)}) Tj`);
  cmds.push('ET');
}

function drawPdfTableHeader(cmds, topY) {
  const headerH = 19;
  const bottomY = topY - headerH;
  pushPdfRect(cmds, PDF_MARGIN_X, bottomY, PDF_CONTENT_W, headerH, PDF_COLORS.stripBg, PDF_COLORS.gridStroke, 0.5);
  pushPdfLine(cmds, PDF_MARGIN_X, bottomY, PDF_MARGIN_X + PDF_CONTENT_W, bottomY, PDF_COLORS.darkStroke, 1.0);

  let x = PDF_MARGIN_X;
  const textY = bottomY + 6;
  for (let i = 0; i < PDF_COLUMNS.length; i += 1) {
    const col = PDF_COLUMNS[i];
    if (i > 0) {
      pushPdfLine(cmds, x, bottomY, x, topY, PDF_COLORS.gridStroke, 0.4);
    }
    const label = fitPdfText(col.label, col.width - 8, 7.6, true);
    let tx = x + 4;
    if (col.align === 'right') {
      tx = x + col.width - 4 - estimateHelveticaWidth(label, 7.6, true);
    } else if (col.align === 'center') {
      tx = x + Math.max(4, (col.width - estimateHelveticaWidth(label, 7.6, true)) / 2);
    }
    pushPdfText(cmds, label, tx, textY, 'F2', 7.6, PDF_COLORS.textPrimary);
    x += col.width;
  }
  return bottomY;
}

function drawPdfSampleRow(cmds, sample, topY, rowH, isZebra) {
  const bottomY = topY - rowH;
  const bg = isZebra ? PDF_COLORS.zebraBg : PDF_COLORS.whiteBg;
  pushPdfRect(cmds, PDF_MARGIN_X, bottomY, PDF_CONTENT_W, rowH, bg, PDF_COLORS.gridStroke, 0.35);

  const val = extractDisplayValue(sample);
  const valStr = typeof val === 'number'
    ? (Number.isInteger(val) ? String(val) : Number(val.toFixed(4)).toString())
    : String(val);

  const row = {
    timestamp: formatUtcTimestamp(sample?.tsMs ?? sample?.ts_ms),
    device: sample?.deviceName || sample?.deviceId || '-',
    tag: sample?.tagName || sample?.tag_name || '-',
    value: valStr === '' ? '-' : valStr,
    unit: sample?.unit || '',
    quality: String(sample?.quality || '').toUpperCase(),
    source: sample?.source || '-',
  };

  let x = PDF_MARGIN_X;
  const textY = bottomY + 5.2;
  const fontSize = 7.3;

  for (let i = 0; i < PDF_COLUMNS.length; i += 1) {
    const col = PDF_COLUMNS[i];
    if (i > 0) {
      pushPdfLine(cmds, x, bottomY, x, topY, PDF_COLORS.gridStroke, 0.3);
    }
    const isQualityCol = col.key === 'quality';
    const fontKey = isQualityCol ? 'F2' : 'F1';
    const color = isQualityCol ? resolvePdfQualityColor(row.quality) : PDF_COLORS.textPrimary;
    const text = fitPdfText(row[col.key], col.width - 8, fontSize, isQualityCol);
    let tx = x + 4;
    if (col.align === 'right') {
      tx = x + col.width - 4 - estimateHelveticaWidth(text, fontSize, isQualityCol);
    } else if (col.align === 'center') {
      tx = x + Math.max(4, (col.width - estimateHelveticaWidth(text, fontSize, isQualityCol)) / 2);
    }
    pushPdfText(cmds, text, tx, textY, fontKey, fontSize, color);
    x += col.width;
  }

  return bottomY;
}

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
  const headerBuf = Buffer.from([
    0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a,
    0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a,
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
 * Build a multi-page Landscape A4 PDF 1.4 Historian report with industrial SCADA styling.
 *
 * @param {Record<string, any>} payload
 * @returns {{ buffer: Buffer, mimeType: string, rowCount: number, truncated: boolean }}
 */
export function buildHistorianReportPdf(payload = {}) {
  const { title, projectName, generatedAtIso, filterSummary, summary, samples } =
    normalizeReportPayload(payload);

  const truncated = samples.length > MAX_PDF_ROWS;
  const renderSamples = truncated ? samples.slice(0, MAX_PDF_ROWS) : samples;

  const rowH = 16.5;
  const headerH = 19;

  const p1TitleH = 28;
  const p1MetaH = 44;
  const p1Gap = 8;
  const p1TableHeaderTop = PDF_TOP_Y - p1TitleH - p1MetaH - p1Gap;
  const p1RowsTop = p1TableHeaderTop - headerH;
  const p1Capacity = Math.max(1, Math.floor((p1RowsTop - PDF_TABLE_BOTTOM_Y) / rowH));

  const contTitleH = 20;
  const contGap = 6;
  const contTableHeaderTop = PDF_TOP_Y - contTitleH - contGap;
  const contRowsTop = contTableHeaderTop - headerH;
  const contCapacity = Math.max(1, Math.floor((contRowsTop - PDF_TABLE_BOTTOM_Y) / rowH));

  const pages = [];
  if (renderSamples.length === 0) {
    pages.push({ isFirst: true, startIdx: 0, items: [] });
  } else {
    let cursor = 0;
    let isFirst = true;
    while (cursor < renderSamples.length) {
      const cap = isFirst ? p1Capacity : contCapacity;
      const slice = renderSamples.slice(cursor, cursor + cap);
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
      const titleBottom = PDF_TOP_Y - p1TitleH;
      pushPdfRect(cmds, PDF_MARGIN_X, titleBottom, PDF_CONTENT_W, p1TitleH, PDF_COLORS.titleBg);
      const titleText = fitPdfText(title, PDF_CONTENT_W - 16, 12.5, true);
      pushPdfText(cmds, titleText, PDF_MARGIN_X + 8, titleBottom + 9.5, 'F2', 12.5, PDF_COLORS.titleText);

      const metaBottom = titleBottom - p1MetaH;
      pushPdfRect(cmds, PDF_MARGIN_X, metaBottom, PDF_CONTENT_W, p1MetaH, PDF_COLORS.stripBg, PDF_COLORS.gridStroke, 0.6);

      const projLabel = fitPdfText(`Project: ${projectName}`, PDF_CONTENT_W * 0.56, 8, true);
      pushPdfText(cmds, projLabel, PDF_MARGIN_X + 8, titleBottom - 13, 'F2', 8, PDF_COLORS.textPrimary);

      const genText = fitPdfText(`Generated UTC: ${generatedAtIso}`, PDF_CONTENT_W * 0.4, 8, false);
      const genW = estimateHelveticaWidth(genText, 8, false);
      pushPdfText(cmds, genText, PDF_MARGIN_X + PDF_CONTENT_W - 8 - genW, titleBottom - 13, 'F1', 8, PDF_COLORS.textMuted);

      const filterText = fitPdfText(`Applied Filters: ${filterSummary}`, PDF_CONTENT_W - 16, 7.8, false);
      pushPdfText(cmds, filterText, PDF_MARGIN_X + 8, titleBottom - 25.5, 'F1', 7.8, PDF_COLORS.textPrimary);

      const summaryY = titleBottom - 38;
      let sx = PDF_MARGIN_X + 8;
      const summarySegments = [
        { text: `Samples: ${summary.total}`, color: PDF_COLORS.textPrimary, bold: true },
        { text: '   |   ', color: PDF_COLORS.textMuted, bold: false },
        { text: `GOOD: ${summary.good}`, color: PDF_COLORS.qGood, bold: true },
        { text: '   |   ', color: PDF_COLORS.textMuted, bold: false },
        { text: `STALE: ${summary.stale}`, color: PDF_COLORS.qStale, bold: true },
        { text: '   |   ', color: PDF_COLORS.textMuted, bold: false },
        { text: `BAD: ${summary.bad}`, color: PDF_COLORS.qBad, bold: true },
        { text: '   |   ', color: PDF_COLORS.textMuted, bold: false },
        { text: `DISCONNECTED: ${summary.disconnected}`, color: PDF_COLORS.qBad, bold: true },
      ];
      if (truncated) {
        summarySegments.push({ text: '   |   ', color: PDF_COLORS.textMuted, bold: false });
        summarySegments.push({ text: `PDF capped at first ${MAX_PDF_ROWS} rows (use CSV/XLSX for full export)`, color: PDF_COLORS.qStale, bold: true });
      }
      for (const seg of summarySegments) {
        const cleanSeg = normalizePdfText(seg.text);
        pushPdfText(cmds, cleanSeg, sx, summaryY, seg.bold ? 'F2' : 'F1', 7.8, seg.color);
        sx += estimateHelveticaWidth(cleanSeg, 7.8, seg.bold) + (seg.text.includes('|') ? 6 : 2);
      }

      tableHeaderTopY = p1TableHeaderTop;
    } else {
      const titleBottom = PDF_TOP_Y - contTitleH;
      pushPdfRect(cmds, PDF_MARGIN_X, titleBottom, PDF_CONTENT_W, contTitleH, PDF_COLORS.titleBg);
      const contTitle = fitPdfText(`${title} (Continued)`, PDF_CONTENT_W - 16, 9.5, true);
      pushPdfText(cmds, contTitle, PDF_MARGIN_X + 8, titleBottom + 6.5, 'F2', 9.5, PDF_COLORS.titleText);

      tableHeaderTopY = contTableHeaderTop;
    }

    let curY = drawPdfTableHeader(cmds, tableHeaderTopY);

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
        curY = drawPdfSampleRow(cmds, page.items[i], curY, rowH, globalIdx % 2 === 1);
      }
    }

    drawPdfFooter(cmds, {
      generatedAtIso,
      projectName,
      pageNum: p + 1,
      totalPages,
    });

    pageStreams.push(cmds.join('\n'));
  }

  return {
    buffer: assemblePdf14Binary(pageStreams),
    mimeType: PDF_MIME,
    rowCount: renderSamples.length,
    truncated,
  };
}
