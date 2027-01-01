// Zero-Dependency OpenXML Binary .xlsx Builder (node:zlib DEFLATE + ZIP) & UTF-8 Bangla Print-to-PDF HTML Generator
// Emits spec-compliant PK\x03\x04 OpenXML archives supporting columns past Z (AA..AF+) with zero Excel format-mismatch warnings.

import { deflateRawSync } from 'node:zlib';

// Standard IEEE 802.3 CRC-32 lookup table
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[i] = c >>> 0;
}

export function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  }
  return (c ^ 0xFFFFFFFF) >>> 0;
}

export function colToLetter(colIndex) {
  let n = colIndex + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function xmlEsc(val) {
  if (val === null || val === undefined) return '';
  return String(val)
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function htmlEsc(val) {
  if (val === null || val === undefined) return '';
  return String(val)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function dosDateTime(date = new Date()) {
  const year = Math.max(1980, date.getFullYear());
  const dosTime = ((date.getHours() & 0x1F) << 11) | ((date.getMinutes() & 0x3F) << 5) | ((date.getSeconds() >> 1) & 0x1F);
  const dosDate = (((year - 1980) & 0x7F) << 9) | (((date.getMonth() + 1) & 0x0F) << 5) | (date.getDate() & 0x1F);
  return { dosTime, dosDate };
}

export function buildZipBuffer(entries) {
  const { dosTime, dosDate } = dosDateTime();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const rawBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data), 'utf8');
    const crc = crc32(rawBuf);
    const compBuf = deflateRawSync(rawBuf, { level: 6 });
    const method = 8; // DEFLATE

    // Local File Header (30 bytes + name)
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034B50, 0); // PK\x03\x04
    lfh.writeUInt16LE(20, 4);         // version needed 2.0
    lfh.writeUInt16LE(0x0800, 6);     // UTF-8 filename flag
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(dosTime, 10);
    lfh.writeUInt16LE(dosDate, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(compBuf.length, 18);
    lfh.writeUInt32LE(rawBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    localParts.push(lfh, nameBuf, compBuf);

    // Central Directory File Header (46 bytes + name)
    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014B50, 0); // PK\x01\x02
    cdh.writeUInt16LE(20, 4);         // version made by
    cdh.writeUInt16LE(20, 6);         // version needed
    cdh.writeUInt16LE(0x0800, 8);     // UTF-8 flag
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(dosTime, 12);
    cdh.writeUInt16LE(dosDate, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(compBuf.length, 20);
    cdh.writeUInt32LE(rawBuf.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);         // extra len
    cdh.writeUInt16LE(0, 32);         // comment len
    cdh.writeUInt16LE(0, 34);         // disk start
    cdh.writeUInt16LE(0, 36);         // internal attrs
    cdh.writeUInt32LE(0, 38);         // external attrs
    cdh.writeUInt32LE(offset, 42);    // local header offset

    centralParts.push(cdh, nameBuf);
    offset += lfh.length + nameBuf.length + compBuf.length;
  }

  const cdBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054B50, 0); // PK\x05\x06
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function buildWorksheetXml(rows, isFirstSheet = true) {
  const safeRows = Array.isArray(rows) && rows.length ? rows : [['Empty']];
  const maxCols = safeRows.reduce((m, r) => Math.max(m, Array.isArray(r) ? r.length : 1), 1);
  const lastCol = colToLetter(maxCols - 1);
  const lastRow = Math.max(1, safeRows.length);

  const rowXmls = safeRows.map((row, rIdx) => {
    const rNum = rIdx + 1;
    const isHeader = rIdx === 0;
    const cells = (Array.isArray(row) ? row : [row]).map((val, cIdx) => {
      const ref = `${colToLetter(cIdx)}${rNum}`;
      if (val === null || val === undefined || val === '') {
        return `<c r="${ref}" s="${isHeader ? 1 : 0}"/>`;
      }
      if (typeof val === 'number' && Number.isFinite(val)) {
        const styleIdx = isHeader ? 1 : (Number.isInteger(val) ? 3 : 2);
        return `<c r="${ref}" s="${styleIdx}"><v>${val}</v></c>`;
      }
      const rawStr = String(val);
      const safeFormulaStr = (/^[=+\-@\t\r]/.test(rawStr) || /^[=+\-@]/.test(rawStr.trimStart()))
        ? `'${rawStr}`
        : rawStr;
      return `<c r="${ref}" t="inlineStr" s="${isHeader ? 1 : 0}"><is><t xml:space="preserve">${xmlEsc(safeFormulaStr)}</t></is></c>`;
    }).join('');
    return `<row r="${rNum}">${cells}</row>`;
  }).join('');

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <dimension ref="A1:${lastCol}${lastRow}"/>
  <sheetViews><sheetView${isFirstSheet ? ' tabSelected="1"' : ''} workbookViewId="0"/></sheetViews>
  <sheetFormatPr defaultRowHeight="16"/>
  <sheetData>${rowXmls}</sheetData>
</worksheet>`;
}

export function buildXlsxWorkbook({ sheetName = 'SCADA_Telemetry', rows = [['Empty']], sheets = null }) {
  const sheetList = Array.isArray(sheets) && sheets.length
    ? sheets
    : [{ name: sheetName, rows }];

  const normalizedSheets = sheetList.map((sh, idx) => ({
    name: String(sh.name || `Sheet${idx + 1}`).replace(/[\\/*?:[\]]/g, '_').slice(0, 31) || `Sheet${idx + 1}`,
    rows: Array.isArray(sh.rows) && sh.rows.length ? sh.rows : [['Empty']],
    index: idx + 1,
  }));

  const sheetOverrides = normalizedSheets
    .map(sh => `  <Override PartName="/xl/worksheets/sheet${sh.index}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
    .join('\n');

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
${sheetOverrides}
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbookSheetsXml = normalizedSheets
    .map(sh => `    <sheet name="${xmlEsc(sh.name)}" sheetId="${sh.index}" r:id="rId${sh.index}"/>`)
    .join('\n');

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
${workbookSheetsXml}
  </sheets>
</workbook>`;

  const stylesRelId = `rId${normalizedSheets.length + 1}`;
  const wbRelsEntries = normalizedSheets
    .map(sh => `  <Relationship Id="rId${sh.index}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${sh.index}.xml"/>`)
    .join('\n');

  const wbRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${wbRelsEntries}
  <Relationship Id="${stylesRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2">
    <font><sz val="10"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF111827"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border><left style="thin"/><right style="thin"/><top style="thin"/><bottom style="thin"/><diagonal/></border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="4">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
    <xf numFmtId="2" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>
  </cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

  const zipEntries = [
    { name: '[Content_Types].xml', data: contentTypesXml },
    { name: '_rels/.rels', data: rootRelsXml },
    { name: 'xl/workbook.xml', data: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', data: wbRelsXml },
    { name: 'xl/styles.xml', data: stylesXml },
  ];

  for (const sh of normalizedSheets) {
    zipEntries.push({
      name: `xl/worksheets/sheet${sh.index}.xml`,
      data: buildWorksheetXml(sh.rows, sh.index === 1),
    });
  }

  return buildZipBuffer(zipEntries);
}

function formatTsInTz(tz = 'Asia/Dhaka') {
  try {
    return new Date().toLocaleString('en-GB', { timeZone: tz, hour12: false });
  } catch {
    return new Date().toLocaleString('en-GB', { timeZone: 'Asia/Dhaka', hour12: false });
  }
}

export function buildScadaReportXlsx({
  projectId = '',
  projectName = '',
  siteId = 'gazipur-01',
  siteName = 'Gazipur Textile · Utility Pilot 01',
  clientName = 'Client Organization (SIM)',
  sector = 'Industrial SCADA',
  templateId = 'default',
  counts = {},
  timezone = 'Asia/Dhaka',
  range = '1h',
  rev = 'rev-014',
  originMode = 'SIMULATED',
  streamSeq = 1000,
  assets = {},
  alarms = [],
  notes = [],
  tariff = { peakRateBdt: 13.2, offPeakRateBdt: 9.85, gridCo2KgPerKwh: 0.62 },
  ed25519Fingerprint = '',
  dataClass = 'SIMULATED',
  siteFilter = null,
  replay = null,
}) {
  const effectiveProjectId = projectId || siteId;
  const effectiveProjectName = projectName || siteName;
  const localTs = formatTsInTz(timezone);
  const safeCounts = {
    meters: Number(counts.meters || 0),
    inverters: Number(counts.inverters || 0),
    sensors: Number(counts.sensors || 0),
    plcs: Number(counts.plcs || 0),
    auxUnits: Number(counts.auxUnits || 0),
    totalDevices: Number(counts.totalDevices || Object.keys(assets || {}).length || 0),
    totalTags: Number(counts.totalTags || 0),
  };

  // Sheet 1: Metadata & Summary (plus isolated project alarms & notes)
  const summaryRows = [
    ['Field', 'Value', 'Category', 'Notes'],
    ['Project ID', effectiveProjectId, 'Project', 'Isolated active project scope'],
    ['Project Name', effectiveProjectName, 'Project', 'Active client workspace'],
    ['Client Name', clientName, 'Project', 'Client organization'],
    ['Sector', sector, 'Project', 'Domain classification'],
    ['Template ID', templateId, 'Project', 'Synthesized blueprint template'],
    ['Site ID', siteId, 'Runtime', 'Site identifier'],
    ['Revision Lock', rev, 'Governance', 'Active revision'],
    ['Origin Mode', originMode, 'Governance', 'SIM ONLY · HW LOCKED'],
    ['Data Class', dataClass || 'SIMULATED', 'Provenance', siteFilter ? `Filtered Sub-Site: ${siteFilter}` : 'Full Project Scope'],
    ['Governance Banner', 'SIM ONLY · HW LOCKED', 'Governance', 'physical test pending'],
    ['Bangla Summary', 'সিমুলেশন প্রোটোটাইপ · SIM ONLY', 'Localization', 'ইউটিলিটি ও অপারেশনস রিপোর্ট'],
    ['Timezone', timezone, 'Export', `Generated @ ${localTs}`],
    ['Range', range, 'Export', 'Selected report window'],
    ['Stream Seq', Number(streamSeq), 'Telemetry', 'Monotonic sequence counter'],
    ['Ed25519 Fingerprint', ed25519Fingerprint || 'local-ed25519', 'Integrity', 'Bundle signing key'],
    ['Meters', safeCounts.meters, 'Counts', 'Energy & sub-meters'],
    ['Inverters', safeCounts.inverters, 'Counts', 'Solar / hybrid inverters'],
    ['Sensors', safeCounts.sensors, 'Counts', 'Process & environmental sensors'],
    ['PLCs', safeCounts.plcs, 'Counts', 'Programmable logic controllers'],
    ['Aux Units', safeCounts.auxUnits, 'Counts', 'Auxiliary HVAC/pump/utility units'],
    ['Total Devices', safeCounts.totalDevices, 'Counts', 'Synthesized fleet device count'],
    ['Total Tags', safeCounts.totalTags, 'Counts', 'Allocated SCADA telemetry tags'],
    ['Isolated Assets Exported', Object.keys(assets || {}).length, 'Counts', 'Primary modeled nodes'],
    ['Isolated Alarms Count', Array.isArray(alarms) ? alarms.length : 0, 'Alarms', 'Project-scoped alarm ledger'],
    ['Isolated Notes Count', Array.isArray(notes) ? notes.length : 0, 'Notes', 'Project-scoped engineering notes'],
  ];

  if (Array.isArray(alarms) && alarms.length > 0) {
    summaryRows.push(['', '', '', '']);
    summaryRows.push(['Alarm ID', 'Asset', 'Rule', 'Status / Value / Time']);
    for (const al of alarms) {
      summaryRows.push([
        al.id || '',
        al.asset || '',
        al.rule || '',
        `${al.status || 'ACTIVE'}${al.ackState && al.ackState !== (al.status || 'ACTIVE') ? ` (${al.ackState})` : ''} · val=${al.val ?? ''} · ${al.time || al.ackAt || (al.tsIso ? String(al.tsIso).slice(11, 19) : '') || '—'}`,
      ]);
    }
  }

  if (Array.isArray(notes) && notes.length > 0) {
    summaryRows.push(['', '', '', '']);
    summaryRows.push(['Note Index', 'Author / Time', 'Project Note', 'Scope']);
    notes.forEach((n, idx) => {
      const text = typeof n === 'string' ? n : (n?.text || n?.note || n?.summary || JSON.stringify(n));
      const meta = typeof n === 'object' && n ? `${n.author || 'Engineer'} ${n.ts || n.createdAt || ''}`.trim() : 'Workspace';
      summaryRows.push([idx + 1, meta, text, effectiveProjectId]);
    });
  }

  // Sheet 2: Equipment & Telemetry (32 columns spanning A..AF)
  const headers = [
    'ProjectID', 'ProjectName', 'RevisionLock', 'OriginMode', 'StreamSeq', 'DeviceID',
    'AssetName', 'Model', 'Kind', 'PointUID', 'RatedKW', 'LiveKW',
    'UtilizationPct', 'QualityCode', 'TagSeq', 'TransportBus', 'Breaker', 'Voltage',
    'CurrentA', 'PowerFactor', 'SupplyTempC', 'ReturnTempC', 'ChillerCOP', 'FlowM3h',
    'IrradianceWm2', 'Energy24hKwh', 'VibMmS', 'RulDays', 'PeakTariffBDT', 'EstPeakHrBDT',
    'EstScope2Co2Kg', 'Ed25519Fingerprint',
  ];

  const equipRows = [headers];
  for (const [id, a] of Object.entries(assets || {})) {
    const kw = Number(a.kw || 0);
    const rated = Number(a.ratedKw || 1);
    const util = +((Math.abs(kw) / Math.max(1, rated)) * 100).toFixed(1);
    const peakBdtHr = kw > 0 ? +(kw * tariff.peakRateBdt).toFixed(2) : 0;
    const co2Kg = a.kwh ? +(Number(a.kwh) * tariff.gridCo2KgPerKwh).toFixed(1) : 0;

    equipRows.push([
      effectiveProjectId, effectiveProjectName, rev, originMode, Number(streamSeq), id,
      a.name || id, a.model || '', a.kind || '', a.uid || '', rated, kw,
      util, a.quality || 'GOOD', Number(a.tagSeq || 0), a.bus || '', a.breaker || 'CLOSED', Number(a.volt || 415),
      a.amps ?? '', a.pf ?? '', a.temp ?? '', a.retTemp ?? '', a.cop ?? '', a.flow ?? '',
      a.irrad ?? '', a.kwh ?? 0, a.vibMmS ?? '', a.rulDays ?? '', tariff.peakRateBdt, peakBdtHr,
      co2Kg, `${ed25519Fingerprint} @ ${localTs} (${timezone})`,
    ]);
  }

  const sheets = [
    { name: 'Metadata_Summary', rows: summaryRows },
    { name: 'Equipment_Telemetry', rows: equipRows },
  ];

  if (replay && typeof replay === 'object' && replay.sliceId) {
    const t = replay.totals || replay.expectedTotals || replay;
    const replayRows = [
      ['sliceId', 'sourcePublisher', 'licence', 'rawSha256', 'count', 'validCount', 'gapCount', 'duplicateCount', 'sum', 'min', 'max', 'avg', 'unit'],
      [
        replay.sliceId || '',
        replay.sourcePublisher || replay.publisher || '',
        replay.licence || replay.license || '',
        replay.rawSha256 || replay.sha256 || '',
        Number(t.count ?? replay.count ?? 0),
        Number(t.validCount ?? replay.validCount ?? 0),
        Number(t.gapCount ?? replay.gapCount ?? 0),
        Number(t.duplicateCount ?? replay.duplicateCount ?? 0),
        Number(t.sum ?? replay.sum ?? 0),
        Number(t.min ?? replay.min ?? 0),
        Number(t.max ?? replay.max ?? 0),
        Number(t.avg ?? replay.avg ?? 0),
        t.unit || replay.unit || '',
      ],
    ];
    sheets.push({ name: 'Replay_Reconciliation', rows: replayRows });
  }

  return buildXlsxWorkbook({ sheets });
}

export function buildBanglaReportHtml({
  projectId = '',
  projectName = '',
  siteId = 'gazipur-01',
  siteName = 'Gazipur Textile · Utility Pilot 01',
  clientName = 'Client Organization (SIM)',
  siteSector = 'RMG Textile Spinning & Dyeing',
  sector = '',
  templateId = 'default',
  counts = {},
  timezone = 'Asia/Dhaka',
  range = '1h',
  rev = 'rev-014',
  originMode = 'SIMULATED',
  streamSeq = 1000,
  assets = {},
  alarms = [],
  notes = [],
  handoverLogs = [],
  tariff = { peakRateBdt: 13.2, offPeakRateBdt: 9.85, gridCo2KgPerKwh: 0.62 },
  kwh24h = 18640,
  reconciliationPct = 0.38,
  ed25519Fingerprint = '',
  dataClass = 'SIMULATED',
  siteFilter = null,
  replay = null,
}) {
  const effectiveProjectId = projectId || siteId;
  const effectiveProjectName = projectName || siteName;
  const effectiveSector = sector || siteSector;
  const localNow = formatTsInTz(timezone);
  const watermarkText = originMode === 'LIVE'
    ? 'VERIFIED LIVE TELEMETRY · NGX-3 SCADA'
    : 'SIMULATED DATA · NOT FOR UTILITY BILLING · SIM ONLY · HW LOCKED';

  const safeCounts = {
    meters: Number(counts.meters || 0),
    inverters: Number(counts.inverters || 0),
    sensors: Number(counts.sensors || 0),
    plcs: Number(counts.plcs || 0),
    auxUnits: Number(counts.auxUnits || 0),
    totalDevices: Number(counts.totalDevices || Object.keys(assets || {}).length || 0),
    totalTags: Number(counts.totalTags || 0),
  };

  const assetRows = Object.entries(assets || {}).map(([id, a]) => {
    const kw = Number(a.kw || 0);
    const rated = Number(a.ratedKw || 1);
    const pct = Math.min(100, Math.round((Math.abs(kw) / Math.max(1, rated)) * 100));
    const isThermalAsset = /bess|chill|temp|weather|kiln|furnace|boiler|oven|hvac|ahu|cold/i.test(`${a.kind || ''} ${a.assetClass || ''} ${a.name || ''}`);
    const processVal = (a.flow !== undefined && a.flow !== null)
      ? `${htmlEsc(a.flow)} m³/h`
      : (a.irrad !== undefined && a.irrad !== null)
        ? `${htmlEsc(a.irrad)} W/m²`
        : (a.primaryUnit && !/^kw$/i.test(String(a.primaryUnit)) && a.primaryVal !== undefined && a.primaryVal !== null)
          ? `${htmlEsc(a.primaryVal)} ${htmlEsc(a.primaryUnit)}`
          : (isThermalAsset && a.temp !== undefined && a.temp !== null)
            ? `${htmlEsc(a.temp)} °C`
            : (a.pf !== undefined && a.pf !== null)
              ? `PF ${htmlEsc(a.pf)}`
              : (a.temp !== undefined && a.temp !== null ? `${htmlEsc(a.temp)} °C` : '—');
    return `<tr>
      <td class="mono"><strong>${htmlEsc(id)}</strong></td>
      <td>${htmlEsc(a.name || id)}<div class="sub">${htmlEsc(a.model || '')}</div></td>
      <td class="mono num">${htmlEsc(kw.toFixed(1))} kW</td>
      <td class="mono num">${htmlEsc(pct)}%</td>
      <td class="mono">${htmlEsc(a.quality || 'GOOD')}</td>
      <td class="mono">${processVal}</td>
      <td class="mono">${htmlEsc(a.uid || '')}</td>
    </tr>`;
  }).join('') || '<tr><td colspan="7" style="text-align:center;color:#475569;">কোনো যন্ত্রপাতি পাওয়া যায়নি</td></tr>';

  const alarmRows = Array.isArray(alarms) && alarms.length
    ? alarms.map(al => `<tr>
        <td class="mono">${htmlEsc(al.id)}</td>
        <td class="mono"><strong>${htmlEsc(al.asset)}</strong></td>
        <td>${htmlEsc(al.rule)}</td>
        <td class="mono">${htmlEsc(al.val)}</td>
        <td class="mono">${htmlEsc(al.status)}${al.ackState && al.ackState !== al.status ? ` (${htmlEsc(al.ackState)})` : ''}</td>
        <td class="mono">${htmlEsc(al.time || al.ackAt || (al.tsIso ? String(al.tsIso).slice(11, 19) : '') || '—')}</td>
      </tr>`).join('')
    : '<tr><td colspan="6" style="text-align:center;color:#475569;">কোনো সক্রিয় অ্যালার্ম নেই (0 Standing Critical Alarms)</td></tr>';

  const notesRows = Array.isArray(notes) && notes.length
    ? notes.map((n, idx) => {
        const text = typeof n === 'string' ? n : (n?.text || n?.note || n?.summary || '');
        const author = typeof n === 'object' && n ? (n.author || 'Engineer') : 'Engineer';
        const ts = typeof n === 'object' && n ? (n.ts || n.createdAt || '') : '';
        return `<tr>
          <td class="mono">${htmlEsc(idx + 1)}</td>
          <td class="mono">${htmlEsc(author)}</td>
          <td>${htmlEsc(text)}</td>
          <td class="mono">${htmlEsc(ts)}</td>
        </tr>`;
      }).join('')
    : '<tr><td colspan="4" style="text-align:center;color:#475569;">কোনো প্রকল্প নোট যোগ করা হয়নি (No Project Notes)</td></tr>';

  const latestHandover = Array.isArray(handoverLogs) ? handoverLogs[0] : null;
  const safeKwh = Number.isFinite(Number(kwh24h)) ? Number(kwh24h) : 0;
  const estDailyBdt = Math.round(safeKwh * ((tariff.peakRateBdt * 0.25) + (tariff.offPeakRateBdt * 0.75)));
  const estCo2Ton = ((safeKwh * tariff.gridCo2KgPerKwh) / 1000).toFixed(2);

  return `<!DOCTYPE html>
<html lang="bn">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>NGX-3 SCADA — ইউটিলিটি এনার্জি ও টেলিমেট্রি রিপোর্ট (${htmlEsc(effectiveProjectId)} · ${htmlEsc(rev)})</title>
  <style>
    @page { size: A4; margin: 14mm; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 24px;
      background: #F8FAFC;
      color: #0F172A;
      font-family: 'Noto Sans Bengali', 'Nirmala UI', 'Vrinda', 'Segoe UI', system-ui, sans-serif;
      font-size: 12px;
      line-height: 1.5;
      position: relative;
    }
    .watermark {
      position: fixed;
      top: 48%;
      left: 50%;
      transform: translate(-50%, -50%) rotate(-28deg);
      font-size: 16px;
      font-weight: 800;
      letter-spacing: 0.05em;
      color: rgba(200, 30, 43, 0.13);
      border: 2px solid rgba(200, 30, 43, 0.18);
      padding: 6px 14px;
      pointer-events: none;
      white-space: nowrap;
      max-width: 90%;
      text-align: center;
      z-index: 2;
    }
    .page {
      position: relative;
      z-index: 1;
      max-width: 900px;
      margin: 0 auto;
      background: #FFFFFF;
      border: 1px solid #CBD5E1;
      padding: 22px 26px;
    }
    .no-print {
      max-width: 900px;
      margin: 0 auto 12px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      background: #0F172A;
      color: #F8FAFC;
      padding: 10px 14px;
      border-radius: 3px;
    }
    .no-print button {
      background: #22C3E6;
      color: #0A0C0F;
      border: none;
      padding: 6px 14px;
      font-weight: 700;
      border-radius: 2px;
      cursor: pointer;
    }
    .header {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      border-bottom: 3px solid #C81E2B;
      padding-bottom: 12px;
      margin-bottom: 14px;
    }
    .brand { font-size: 18px; font-weight: 800; letter-spacing: 0.03em; }
    .sub { font-size: 10.5px; color: #475569; }
    .lock-box {
      background: #FEF3C7;
      border: 1px solid #F59E0B;
      color: #92400E;
      padding: 6px 10px;
      font-size: 11px;
      margin-bottom: 14px;
      display: flex;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 8px;
    }
    .meta-grid {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 8px;
      margin-bottom: 14px;
    }
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 10px;
      margin-bottom: 16px;
    }
    .kpi {
      border: 1px solid #CBD5E1;
      background: #F8FAFC;
      padding: 8px 10px;
    }
    .kpi .lbl { font-size: 10px; color: #475569; font-weight: 700; text-transform: uppercase; }
    .kpi .val { font-size: 15px; font-weight: 800; margin-top: 2px; }
    h2 {
      font-size: 13px;
      margin: 16px 0 6px;
      padding-bottom: 4px;
      border-bottom: 1px solid #CBD5E1;
      color: #0F172A;
    }
    table { width: 100%; border-collapse: collapse; font-size: 11px; margin-bottom: 12px; }
    th, td { border: 1px solid #CBD5E1; padding: 5px 7px; text-align: left; }
    th { background: #F1F5F9; font-weight: 700; font-size: 10px; text-transform: uppercase; }
    .mono { font-family: 'Cascadia Mono', Consolas, monospace; font-variant-numeric: tabular-nums; }
    .num { text-align: right; }
    .foot {
      margin-top: 18px;
      padding-top: 8px;
      border-top: 1px solid #CBD5E1;
      font-size: 10px;
      color: #475569;
      display: flex;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 6px;
    }
    @media print {
      body { background: #FFFFFF; padding: 0; }
      .no-print { display: none !important; }
      .page { border: none; padding: 0; max-width: none; }
      tr { break-inside: avoid; }
    }
  </style>
</head>
<body>
  <div class="watermark">${htmlEsc(watermarkText)}</div>
  <div class="no-print">
    <span><strong>NGX-3 SCADA</strong> · সিমুলেশন প্রোটোটাইপ · SIM ONLY · UTF-8 বাংলা প্রিন্ট-টু-PDF রিপোর্ট (${htmlEsc(rev)})</span>
    <button onclick="window.print()">প্রিন্ট / PDF সংরক্ষণ (Print / Save PDF)</button>
  </div>
  <div class="page">
    <div class="header">
      <div>
        <div class="brand">NGX-3 SCADA — ইউটিলিটি এনার্জি ও অপারেশনস রিপোর্ট</div>
        <div class="sub"><strong>${htmlEsc(effectiveProjectName)}</strong> · Client: ${htmlEsc(clientName)} · ${htmlEsc(effectiveSector)}</div>
        <div class="sub mono">Project ID: ${htmlEsc(effectiveProjectId)} · Template: ${htmlEsc(templateId)} · Range: ${htmlEsc(range)} · TZ: ${htmlEsc(timezone)}</div>
      </div>
      <div class="mono" style="text-align:right;font-size:10.5px;">
        <div><strong>Revision Lock:</strong> ${htmlEsc(rev)}</div>
        <div><strong>Time (${htmlEsc(timezone)}):</strong> ${htmlEsc(localNow)}</div>
        <div><strong>Stream Seq:</strong> #${htmlEsc(streamSeq)}</div>
      </div>
    </div>

    <div class="lock-box">
      <span><strong>সিমুলেশন প্রোটোটাইপ · SIM ONLY</strong> · <strong>Data Class:</strong> ${htmlEsc(dataClass || 'SIMULATED')}${siteFilter ? ` · <strong>Site Filter:</strong> ${htmlEsc(siteFilter)}` : ''} · <strong>origin_mode:</strong> ${htmlEsc(originMode)} · <strong>READ_ONLY_MODE=true</strong></span>
      <span class="mono">Ed25519 Key: ${htmlEsc(ed25519Fingerprint || 'verified-local')}</span>
    </div>

    <div class="meta-grid">
      <div class="kpi">
        <div class="lbl">মোট ডিভাইস (Total Devices)</div>
        <div class="val mono">${htmlEsc(safeCounts.totalDevices)}</div>
        <div class="sub">Meters: ${htmlEsc(safeCounts.meters)} · Inv: ${htmlEsc(safeCounts.inverters)} · Sensors: ${htmlEsc(safeCounts.sensors)}</div>
      </div>
      <div class="kpi">
        <div class="lbl">মোট ট্যাগ (Total Tags)</div>
        <div class="val mono">${htmlEsc(safeCounts.totalTags)}</div>
        <div class="sub">PLCs: ${htmlEsc(safeCounts.plcs)} · Aux: ${htmlEsc(safeCounts.auxUnits)}</div>
      </div>
      <div class="kpi">
        <div class="lbl">ক্লায়েন্ট (Client)</div>
        <div class="val" style="font-size:12.5px;">${htmlEsc(clientName)}</div>
        <div class="sub">Template: ${htmlEsc(templateId)}</div>
      </div>
      <div class="kpi">
        <div class="lbl">সময়সীমা ও টাইমজোন</div>
        <div class="val mono" style="font-size:12.5px;">${htmlEsc(range)} · ${htmlEsc(timezone)}</div>
        <div class="sub">সিমুলেশন প্রোটোটাইপ · SIM ONLY</div>
      </div>
    </div>

    <div class="kpi-grid">
      <div class="kpi">
        <div class="lbl">২৪ ঘণ্টা ডিজাইন বেসলাইন (SIM Baseline kWh)</div>
        <div class="val mono">${htmlEsc(safeKwh.toLocaleString('en-US'))} kWh</div>
        <div class="sub">Synthetic plant design baseline (not replay sum)</div>
      </div>
      <div class="kpi">
        <div class="lbl">আনুমানিক রেফারেন্স বিল (SIM Ref · Not For Billing)</div>
        <div class="val mono">৳ ${htmlEsc(estDailyBdt.toLocaleString('en-US'))}</div>
      </div>
      <div class="kpi">
        <div class="lbl">স্কোপ-২ কার্বন বেসলাইন (SIM Scope 2 CO₂e)</div>
        <div class="val mono">${htmlEsc(estCo2Ton)} t CO₂e</div>
      </div>
      <div class="kpi">
        <div class="lbl">সিম রেফ টলারেন্স (SIM Ref Error)</div>
        <div class="val mono">±${htmlEsc(reconciliationPct)}% (SIM REF)</div>
      </div>
    </div>

    <h2>১. লাইভ যন্ত্রপাতি টেলিমেট্রি স্ন্যাপশট (Equipment Telemetry Snapshot)</h2>
    <table>
      <thead>
        <tr><th>অ্যাসেট</th><th>যন্ত্রের নাম ও মডেল</th><th class="num">পাওয়ার (kW)</th><th class="num">ব্যবহার</th><th>কোয়ালিটি</th><th>প্রসেস মান</th><th>Point UID</th></tr>
      </thead>
      <tbody>${assetRows}</tbody>
    </table>

    <h2>২. ISA-18.2 সক্রিয় ও রেকর্ডকৃত অ্যালার্ম (Alarms Ledger)</h2>
    <table>
      <thead>
        <tr><th>ID</th><th>অ্যাসেট</th><th>নিয়ম (Rule)</th><th>মান</th><th>অবস্থা</th><th>সময়</th></tr>
      </thead>
      <tbody>${alarmRows}</tbody>
    </table>

    <h2>৩. প্রকল্প ইঞ্জিনিয়ারিং নোট (Project Notes)</h2>
    <table>
      <thead>
        <tr><th>#</th><th>লেখক</th><th>নোট</th><th>সময়</th></tr>
      </thead>
      <tbody>${notesRows}</tbody>
    </table>

    ${latestHandover ? `
    <h2>৪. সর্বশেষ ডিজিটাল শিফট হ্যান্ডওভার (Shift Handover)</h2>
    <div style="border:1px solid #CBD5E1;padding:9px 11px;background:#F8FAFC;">
      <div><strong>${htmlEsc(latestHandover.shift)}</strong> · ${htmlEsc(latestHandover.outgoing)} → ${htmlEsc(latestHandover.incoming)} (<span class="mono">${htmlEsc(latestHandover.ts)}</span>)</div>
      <div style="margin-top:4px;">${htmlEsc(latestHandover.summary)}</div>
    </div>` : ''}

    ${replay && typeof replay === 'object' && replay.sliceId ? (() => {
      const t = replay.totals || replay.expectedTotals || replay;
      const replaySecBn = latestHandover ? '৫.' : '৪.';
      return `
    <h2>${replaySecBn} রিপ্লে রিকনসিলিয়েশন (Replay Reconciliation · ${htmlEsc(replay.sliceId)})</h2>
    <table>
      <thead>
        <tr><th>Slice ID</th><th>Publisher / Licence</th><th>Raw SHA-256</th><th class="num">Count / Valid</th><th class="num">Gaps / Dupes</th><th class="num">Sum</th><th class="num">Min / Avg / Max</th></tr>
      </thead>
      <tbody>
        <tr>
          <td class="mono"><strong>${htmlEsc(replay.sliceId)}</strong></td>
          <td>${htmlEsc(replay.sourcePublisher || replay.publisher || '—')}<div class="sub">${htmlEsc(replay.licence || replay.license || '—')}</div></td>
          <td class="mono" style="font-size:9px;word-break:break-all;">${htmlEsc(replay.rawSha256 || replay.sha256 || '—')}</td>
          <td class="mono num">${htmlEsc(t.count ?? 0)} / ${htmlEsc(t.validCount ?? 0)}</td>
          <td class="mono num">${htmlEsc(t.gapCount ?? 0)} / ${htmlEsc(t.duplicateCount ?? 0)}</td>
          <td class="mono num">${htmlEsc(t.sum ?? 0)} ${htmlEsc(t.unit || replay.unit || '')}</td>
          <td class="mono num">${htmlEsc(t.min ?? 0)} / ${htmlEsc(t.avg ?? 0)} / ${htmlEsc(t.max ?? 0)}</td>
        </tr>
      </tbody>
    </table>`;
    })() : ''}

    <div class="foot">
      <span>NGX-3 SCADA · সিমুলেশন প্রোটোটাইপ · SIM ONLY · Zero External CDN · paid_api_enabled=false · physical test pending</span>
      <span class="mono">Project: ${htmlEsc(effectiveProjectId)} | Revision Lock: ${htmlEsc(rev)} | origin_mode=${htmlEsc(originMode)}</span>
    </div>
  </div>
</body>
</html>`;
}
