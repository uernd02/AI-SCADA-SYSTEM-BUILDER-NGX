// End-to-End Verification Suite for Real-Time SSE Alarms & Advanced Filtered History Reports (CSV, Excel XLSX, PDF):
//   1. Pure Report Domain (auto-title per filter, custom title sanitization, safe filenames, date range validation)
//   2. Pure Exporters (formula-safe CSV, valid OOXML .xlsx ZIP, spec-valid multi-page PDF 1.4)
//   3. Runnable ZIP Export & Tree-Shaking (reportDomain.js + reportExporter.mjs bundled iff alarms enabled)
//   4. Live Standalone Runtime E2E (same engine as Runnable ZIP & GO / Run):
//      - Fail-closed 401 on /api/modules/alarms/stream and /events/export
//      - Real-time SSE stream receives `connected` + instantaneous `alarm-change` on live Modbus TCP alarm raise/ack/clear
//      - Multi-device, single-device, device-wise multi-tag, date/time range filtering + server-side pagination + filteredSummary
//      - Export CSV, Excel (.xlsx), and PDF with custom edited Report Title reflected in filename & file contents

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';

import {
  generateAutoReportTitle,
  normalizeHistoryFilterInput,
  REPORT_FORMATS,
  sanitizeExportFilename,
  sanitizeReportTitle,
} from '../modules/alarms/reportDomain.js';
import {
  buildAlarmReportCsv,
  buildAlarmReportPdf,
  buildAlarmReportXlsx,
} from '../modules/alarms/reportExporter.mjs';
import { buildRunnableProjectZip } from '../modules/_core/exportRuntimeZip.mjs';
import { extractZipBuffer, listZipEntries } from '../modules/_core/zipBuilder.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForHealth(url, timeoutMs = 25000, getLogs = () => '') {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch { /* wait */ }
    await sleep(200);
  }
  throw new Error(`Server at ${url} did not become healthy in ${timeoutMs}ms.\n${getLogs()}`);
}

function extractCookie(headers, cookieName) {
  const raw = typeof headers.getSetCookie === 'function'
    ? headers.getSetCookie()
    : [headers.get('set-cookie')].filter(Boolean);
  for (const line of raw) {
    const first = String(line || '').split(';')[0];
    const eq = first.indexOf('=');
    if (eq > 0 && first.slice(0, eq).trim() === cookieName) {
      return first.trim();
    }
  }
  return null;
}

async function stopChild(child) {
  if (!child || child.exitCode !== null || child.killed) return;
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      resolve();
    }, 4000);
    child.once('exit', () => { clearTimeout(timer); resolve(); });
    try { child.kill('SIGINT'); } catch { clearTimeout(timer); resolve(); }
  });
}

function startMutableModbusTcpServer(initialRegisters = [100, 100, 100, 100]) {
  const registers = [...initialRegisters];
  return new Promise((resolve, reject) => {
    const sockets = new Set();
    const server = net.createServer((socket) => {
      sockets.add(socket);
      socket.on('error', () => {});
      socket.on('close', () => sockets.delete(socket));
      socket.on('data', (buf) => {
        if (buf.length < 12) return;
        const txId = buf.readUInt16BE(0);
        const unitId = buf.readUInt8(6);
        const fc = buf.readUInt8(7);
        if (fc === 3 || fc === 4) {
          const startAddr = buf.readUInt16BE(8);
          const qty = buf.readUInt16BE(10);
          const byteCount = qty * 2;
          const resp = Buffer.alloc(9 + byteCount);
          resp.writeUInt16BE(txId, 0);
          resp.writeUInt16BE(0, 2);
          resp.writeUInt16BE(3 + byteCount, 4);
          resp.writeUInt8(unitId, 6);
          resp.writeUInt8(fc, 7);
          resp.writeUInt8(byteCount, 8);
          for (let i = 0; i < qty; i += 1) {
            const val = registers[startAddr + i] ?? 0;
            resp.writeUInt16BE(val & 0xffff, 9 + i * 2);
          }
          socket.write(resp);
        }
      });
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        setRegister(idx, val) { registers[idx] = val; },
        close: () => new Promise((r) => {
          for (const s of sockets) {
            try { s.destroy(); } catch {}
          }
          server.close(() => r());
        }),
      });
    });
  });
}

function readZipEntryText(zipBuf, targetName) {
  let offset = 0;
  while (offset + 30 <= zipBuf.length) {
    const sig = zipBuf.readUInt32LE(offset);
    if (sig !== 0x04034b50) break;
    const method = zipBuf.readUInt16LE(offset + 8);
    const compSize = zipBuf.readUInt32LE(offset + 18);
    const nameLen = zipBuf.readUInt16LE(offset + 26);
    const extraLen = zipBuf.readUInt16LE(offset + 28);
    const name = zipBuf.subarray(offset + 30, offset + 30 + nameLen).toString('utf8');
    const dataStart = offset + 30 + nameLen + extraLen;
    const compData = zipBuf.subarray(dataStart, dataStart + compSize);
    if (name === targetName) {
      if (method === 0) return compData.toString('utf8');
      if (method === 8) return inflateRawSync(compData).toString('utf8');
      throw new Error(`Unsupported ZIP compression method ${method} for ${name}`);
    }
    offset = dataStart + compSize;
  }
  return null;
}

function testPureReportDomainAndExporters() {
  console.log('1. Testing pure report domain & CSV/Excel(XLSX)/PDF exporters...');

  assert.deepEqual([...REPORT_FORMATS], ['csv', 'xlsx', 'pdf']);

  // Date/time validation
  const badRange = normalizeHistoryFilterInput({ fromMs: 2000, toMs: 1000 });
  assert.equal(badRange.ok, false, 'fromMs > toMs must fail validation');

  const goodFilter = normalizeHistoryFilterInput({
    deviceIds: 'dev-1,dev-2,dev-1',
    tags: ['T1', 'T2,T3'],
    fromMs: 1700000000000,
    toMs: 1700003600000,
    severity: 'CRITICAL',
    state: 'history',
  });
  assert.equal(goodFilter.ok, true);
  assert.deepEqual(goodFilter.filter.deviceIds, ['dev-1', 'dev-2']);
  assert.deepEqual(goodFilter.filter.tags, ['T1', 'T2', 'T3']);
  assert.equal(goodFilter.filter.severity, 'critical');

  // Auto-generated title changes with filter scope
  const titleAll = generateAutoReportTitle({ projectName: 'Plant Alpha', state: 'history' });
  const titleFiltered = generateAutoReportTitle({
    projectName: 'Plant Alpha',
    devices: ['Boiler-01'],
    tags: ['Boiler_01.TEMP'],
    fromMs: Date.UTC(2026, 11, 29, 8, 0),
    toMs: Date.UTC(2026, 11, 29, 12, 0),
    severity: 'critical',
    state: 'history',
  });
  assert.notEqual(titleAll, titleFiltered);
  assert.ok(titleFiltered.includes('Boiler-01'));
  assert.ok(titleFiltered.includes('Boiler_01.TEMP'));

  // Custom title & safe Content-Disposition filename
  const cleanCustom = sanitizeReportTitle('  Shift A\r\nBoiler "Audit" / Report  ');
  assert.ok(!/[\r\n]/.test(cleanCustom));
  const fname = sanitizeExportFilename(cleanCustom, 'xlsx');
  assert.ok(/^[a-zA-Z0-9_-]+\.xlsx$/.test(fname), `Unsafe export filename: ${fname}`);

  // Sample events including spreadsheet formula injection payload
  const events = [
    {
      id: 'alm_1',
      severity: 'critical',
      state: 'CLEARED',
      ruleName: '=CMD|calc!A0 Overtemp',
      tagName: 'Boiler_01.TEMP',
      deviceName: 'Boiler-01',
      triggerValue: '-12.5',
      thresholdText: '> 85',
      raisedAtMs: 1700000100000,
      clearedAtMs: 1700000225000,
      ackAtMs: 1700000130000,
      ackBy: 'admin',
      ackComment: '+Verified steam trap',
    },
    {
      id: 'alm_2',
      severity: 'high',
      state: 'ACTIVE_UNACK',
      ruleName: 'High Pressure',
      tagName: 'Boiler_01.PRESS',
      deviceName: 'Boiler-01',
      triggerValue: '9.4',
      thresholdText: '> 8.5',
      raisedAtMs: 1700000500000,
      clearedAtMs: null,
    },
  ];

  const payload = {
    title: 'Custom Boiler Audit Title',
    projectName: 'Plant Alpha',
    generatedAtIso: '2026-12-29T12:00:00.000Z',
    filterSummary: { Devices: ['Boiler-01'], Tags: ['Boiler_01.TEMP', 'Boiler_01.PRESS'] },
    severitySummary: { total: 2, critical: 1, high: 1, medium: 0, low: 0 },
    events,
  };

  // CSV check
  const csvOut = buildAlarmReportCsv(payload);
  assert.equal(csvOut.rowCount, 2);
  const csvText = csvOut.buffer.toString('utf8');
  assert.ok(csvText.includes('Custom Boiler Audit Title'));
  assert.ok(csvText.includes("'=CMD|calc!A0 Overtemp"), 'CSV must neutralize formula injection');
  assert.ok(csvText.includes('"-12.5"'), 'CSV must preserve pure signed numeric values');

  // XLSX check
  const xlsxOut = buildAlarmReportXlsx(payload);
  assert.equal(xlsxOut.rowCount, 2);
  assert.equal(xlsxOut.buffer.readUInt32LE(0), 0x04034b50, 'XLSX must be valid PKZIP');
  const sheetXml = readZipEntryText(xlsxOut.buffer, 'xl/worksheets/sheet1.xml');
  assert.ok(sheetXml && sheetXml.includes('Custom Boiler Audit Title'), 'XLSX sheet1 must contain custom report title');
  assert.ok(
    sheetXml.includes("'=CMD|calc!A0 Overtemp") || sheetXml.includes('&apos;=CMD|calc!A0 Overtemp'),
    'XLSX must neutralize formula injection'
  );
  assert.ok(sheetXml.includes('ySplit="6"'), 'XLSX must include frozen header pane');

  // PDF check
  const pdfOut = buildAlarmReportPdf(payload);
  assert.equal(pdfOut.rowCount, 2);
  const pdfText = pdfOut.buffer.toString('latin1');
  assert.ok(pdfText.startsWith('%PDF-1.4'), 'PDF must start with %PDF-1.4');
  assert.ok(pdfText.includes('Custom Boiler Audit Title'), 'PDF must include custom report title');
  assert.ok(pdfText.includes('xref') && pdfText.includes('startxref') && pdfText.trimEnd().endsWith('%%EOF'), 'PDF must have valid xref & EOF');

  console.log('   [PASS] Pure report domain & CSV/XLSX/PDF exporters verified.');
}

async function testLiveStandaloneSseAndFilteredReports() {
  console.log('2. Testing Runnable ZIP packaging, live real-time SSE, multi-filter history & CSV/XLSX/PDF exports...');

  const modbusBoiler = await startMutableModbusTcpServer([60, 4]);
  const modbusChiller = await startMutableModbusTcpServer([15, 220]);

  const projectId = 'scada-rt-report-e2e';
  const commConfig = {
    version: 1,
    devices: [
      {
        id: 'dev-boiler',
        name: 'Boiler-PLC-01',
        protocol: 'modbus-tcp',
        host: '127.0.0.1',
        port: modbusBoiler.port,
        unitId: 1,
        pollMs: 250,
        enabled: true,
      },
      {
        id: 'dev-chiller',
        name: 'Chiller-PLC-02',
        protocol: 'modbus-tcp',
        host: '127.0.0.1',
        port: modbusChiller.port,
        unitId: 1,
        pollMs: 250,
        enabled: true,
      },
    ],
    mappings: [
      { id: 'm-b1', deviceId: 'dev-boiler', tag: 'Boiler_01.TEMP', fc: 3, address: 0, type: 'uint16', unit: 'C', enabled: true },
      { id: 'm-b2', deviceId: 'dev-boiler', tag: 'Boiler_01.PRESS', fc: 3, address: 1, type: 'uint16', unit: 'bar', enabled: true },
      { id: 'm-c1', deviceId: 'dev-chiller', tag: 'Chiller_02.FLOW', fc: 3, address: 0, type: 'uint16', unit: 'L/m', enabled: true },
      { id: 'm-c2', deviceId: 'dev-chiller', tag: 'Chiller_02.VOLT', fc: 3, address: 1, type: 'uint16', unit: 'V', enabled: true },
    ],
  };

  // 2a. Verify ZIP export packaging & tree-shaking
  const [zipWith, zipWithout] = await Promise.all([
    buildRunnableProjectZip({
      projectRoot: ROOT,
      project: { id: projectId, name: 'Realtime Report Plant', type: 'industrial' },
      commConfig,
      featureConfig: { modules: { 'real-time-overview': true, alarms: true } },
      exportMode: 'standard',
      includeCatalog: true,
      designScene: false,
    }),
    buildRunnableProjectZip({
      projectRoot: ROOT,
      project: { id: 'no-alarms-proj', name: 'No Alarms', type: 'industrial' },
      commConfig,
      featureConfig: { modules: { 'real-time-overview': true, alarms: false } },
      exportMode: 'standard',
      includeCatalog: true,
      designScene: false,
    }),
  ]);

  const withNames = new Set(listZipEntries(zipWith.zipBuffer).map((e) => e.name));
  assert.ok(withNames.has('modules/alarms/reportDomain.js'), 'ZIP must include modules/alarms/reportDomain.js');
  assert.ok(withNames.has('modules/alarms/reportExporter.mjs'), 'ZIP must include modules/alarms/reportExporter.mjs');

  const withoutNames = new Set(listZipEntries(zipWithout.zipBuffer).map((e) => e.name));
  assert.ok(!withoutNames.has('modules/alarms/reportDomain.js'), 'ZIP must exclude reportDomain.js when alarms disabled');
  assert.ok(!withoutNames.has('modules/alarms/reportExporter.mjs'), 'ZIP must exclude reportExporter.mjs when alarms disabled');

  mkdirSync(path.join(ROOT, 'data'), { recursive: true });
  const stageDir = mkdtempSync(path.join(ROOT, 'data', '.tmp-rt-report-'));
  let child = null;
  let logs = '';
  const sseAbort = new AbortController();

  try {
    extractZipBuffer(zipWith.zipBuffer, stageDir);
    const port = await getFreePort();
    const base = `http://127.0.0.1:${port}`;

    child = spawn(process.execPath, ['server/runtime-server.mjs'], {
      cwd: stageDir,
      env: {
        ...process.env,
        PORT: String(port),
        HOST: '127.0.0.1',
        RUNTIME_DB_ENGINE: 'sqlite',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    child.stdout.on('data', (d) => { logs += d.toString('utf8'); });
    child.stderr.on('data', (d) => { logs += d.toString('utf8'); });

    await waitForHealth(`${base}/api/health`, 25000, () => logs);

    // Verify static module serving & fail-closed 401 on stream/export
    const [domRes, unauthStream, unauthExport] = await Promise.all([
      fetch(`${base}/modules/alarms/reportDomain.js`),
      fetch(`${base}/api/modules/alarms/stream?projectId=${encodeURIComponent(projectId)}`),
      fetch(`${base}/api/modules/alarms/events/export?projectId=${encodeURIComponent(projectId)}&format=pdf`),
    ]);
    assert.equal(domRes.status, 200);
    assert.equal(unauthStream.status, 401, 'SSE /stream must be fail-closed (401)');
    assert.equal(unauthExport.status, 401, 'Export /events/export must be fail-closed (401)');

    // Admin login
    const loginRes = await fetch(`${base}/api/modules/rbac-admin/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base, 'Sec-Fetch-Site': 'same-origin' },
      body: JSON.stringify({ projectId, username: 'admin', password: 'NGXAdmin@123' }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = extractCookie(loginRes.headers, 'ngx_project_session');
    assert.ok(cookie);

    // Create 4 alarm rules across both devices
    const rulesRes = await fetch(`${base}/api/modules/alarms/rules`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        projectId,
        bulk: [
          { tagName: 'Boiler_01.TEMP', operator: '>', threshold: 80, severity: 'critical', name: 'Boiler High Temp', enabled: true },
          { tagName: 'Boiler_01.PRESS', operator: '>', threshold: 8, severity: 'high', name: 'Boiler High Press', enabled: true },
          { tagName: 'Chiller_02.FLOW', operator: '<', threshold: 10, severity: 'medium', name: 'Chiller Low Flow', enabled: true },
          { tagName: 'Chiller_02.VOLT', operator: '>', threshold: 240, severity: 'low', name: 'Chiller High Volt', enabled: true },
        ],
      }),
    });
    assert.equal(rulesRes.status, 201);

    // Open real-time SSE stream BEFORE triggering any alarms
    const sseEvents = [];
    const sseRes = await fetch(`${base}/api/modules/alarms/stream?projectId=${encodeURIComponent(projectId)}`, {
      headers: { Cookie: cookie, Accept: 'text/event-stream' },
      signal: sseAbort.signal,
    });
    assert.equal(sseRes.status, 200);
    assert.ok(String(sseRes.headers.get('content-type') || '').includes('text/event-stream'));

    const reader = sseRes.body.getReader();
    const decoder = new TextDecoder();
    let sseBuf = '';
    const pumpSse = (async () => {
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          sseBuf += decoder.decode(value, { stream: true });
          const frames = sseBuf.split('\n\n');
          sseBuf = frames.pop() || '';
          for (const frame of frames) {
            if (!frame.trim() || frame.startsWith(':')) continue;
            let evName = 'message';
            let dataStr = '';
            for (const line of frame.split('\n')) {
              if (line.startsWith('event:')) evName = line.slice(6).trim();
              else if (line.startsWith('data:')) dataStr += line.slice(5).trim();
            }
            let parsed = null;
            try { parsed = JSON.parse(dataStr); } catch {}
            sseEvents.push({ event: evName, data: parsed, receivedAt: Date.now() });
          }
        }
      } catch {
        // Expected on abort
      }
    })();

    // Wait briefly for initial `connected` SSE frame
    const connDeadline = Date.now() + 3000;
    while (Date.now() < connDeadline && !sseEvents.some((e) => e.event === 'connected')) {
      await sleep(30);
    }
    assert.ok(sseEvents.some((e) => e.event === 'connected'), 'Expected immediate SSE connected event');

    // Connect both Modbus TCP devices (initially all normal values -> 0 alarms)
    const lease = 'e2e-rt-rep-lease';
    const cfgJson = await fetch(`${base}/api/communication/configure`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ scope: `ai-proj:${projectId}`, lease }),
    }).then((r) => r.json());
    assert.ok(cfgJson.sessionId);

    for (const devId of ['dev-boiler', 'dev-chiller']) {
      const cRes = await fetch(`${base}/api/communication/connect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ sessionId: cfgJson.sessionId, lease, deviceId: devId }),
      });
      assert.equal(cRes.status, 200);
    }
    await sleep(600);

    // Step A: Trigger Boiler alarms at T1
    const tBeforeTrigger = Date.now();
    modbusBoiler.setRegister(0, 95); // > 80 CRITICAL
    modbusBoiler.setRegister(1, 12); // > 8 HIGH

    const raiseDeadline = Date.now() + 5000;
    while (Date.now() < raiseDeadline) {
      const raisedCount = sseEvents.filter((e) => e.event === 'alarm-change' && e.data?.action === 'ALARM_RAISED').length;
      if (raisedCount >= 2) break;
      await sleep(30);
    }
    const boilerRaises = sseEvents.filter((e) => e.event === 'alarm-change' && e.data?.action === 'ALARM_RAISED');
    assert.ok(boilerRaises.length >= 2, `Expected real-time SSE ALARM_RAISED events for Boiler, got ${boilerRaises.length}`);
    console.log(`   [PASS] Real-time SSE pushed Boiler ALARM_RAISED in ${boilerRaises[0].receivedAt - tBeforeTrigger}ms.`);

    // Wait 1.1s so Chiller alarms have a distinct later timestamp for date-range filtering
    await sleep(1100);
    const tMidRange = Date.now();
    modbusChiller.setRegister(0, 5);   // < 10 MEDIUM
    modbusChiller.setRegister(1, 255); // > 240 LOW

    const raiseDeadline2 = Date.now() + 5000;
    while (Date.now() < raiseDeadline2) {
      const raisedCount = sseEvents.filter((e) => e.event === 'alarm-change' && e.data?.action === 'ALARM_RAISED').length;
      if (raisedCount >= 4) break;
      await sleep(30);
    }
    assert.ok(
      sseEvents.filter((e) => e.event === 'alarm-change' && e.data?.action === 'ALARM_RAISED').length >= 4,
      'Expected all 4 real-time ALARM_RAISED SSE events'
    );

    // Ack all 4 active alarms, then return all 4 Modbus registers to normal so they move into CLEARED history
    const activeAll = await fetch(`${base}/api/modules/alarms/events?projectId=${encodeURIComponent(projectId)}&state=active`, {
      headers: { Cookie: cookie },
    }).then((r) => r.json());
    assert.equal(activeAll.total, 4);

    const bulkAckRes = await fetch(`${base}/api/modules/alarms/events/ack-bulk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        projectId,
        eventIds: activeAll.items.map((e) => e.id),
        comment: 'Operator verified both Boiler and Chiller panels',
      }),
    });
    assert.equal(bulkAckRes.status, 200);

    // Return values to normal -> CLEAR into Alarm History
    modbusBoiler.setRegister(0, 60);
    modbusBoiler.setRegister(1, 4);
    modbusChiller.setRegister(0, 18);
    modbusChiller.setRegister(1, 220);

    const clearDeadline = Date.now() + 6000;
    let histAll = null;
    while (Date.now() < clearDeadline) {
      histAll = await fetch(`${base}/api/modules/alarms/events?projectId=${encodeURIComponent(projectId)}&state=history&page=1&limit=2`, {
        headers: { Cookie: cookie },
      }).then((r) => r.json());
      if (histAll.total === 4) break;
      await sleep(150);
    }
    assert.equal(histAll?.total, 4, `Expected 4 cleared history events, got ${histAll?.total}`);
    assert.equal(histAll.items.length, 2, 'Pagination limit=2 must return 2 rows on page 1');
    assert.equal(histAll.totalPages, 2, '4 events with limit=2 must have 2 pages');
    assert.deepEqual(histAll.filteredSummary, { total: 4, critical: 1, high: 1, medium: 1, low: 1 });

    // Single-device filter (Boiler-PLC-01 only)
    const boilerOnly = await fetch(
      `${base}/api/modules/alarms/events?projectId=${encodeURIComponent(projectId)}&state=history&deviceIds=dev-boiler`,
      { headers: { Cookie: cookie } }
    ).then((r) => r.json());
    assert.equal(boilerOnly.total, 2);
    assert.ok(boilerOnly.items.every((e) => e.tagName.startsWith('Boiler_01.')));
    assert.deepEqual(boilerOnly.filteredSummary, { total: 2, critical: 1, high: 1, medium: 0, low: 0 });

    // Device-wise single-tag filter (Boiler_01.PRESS only)
    const boilerPressOnly = await fetch(
      `${base}/api/modules/alarms/events?projectId=${encodeURIComponent(projectId)}&state=history&deviceIds=dev-boiler&tags=Boiler_01.PRESS`,
      { headers: { Cookie: cookie } }
    ).then((r) => r.json());
    assert.equal(boilerPressOnly.total, 1);
    assert.equal(boilerPressOnly.items[0].tagName, 'Boiler_01.PRESS');

    // Multi-device + multi-tag filter across devices
    const multiTag = await fetch(
      `${base}/api/modules/alarms/events?projectId=${encodeURIComponent(projectId)}&state=history&deviceIds=dev-boiler,dev-chiller&tags=Boiler_01.TEMP,Chiller_02.FLOW`,
      { headers: { Cookie: cookie } }
    ).then((r) => r.json());
    assert.equal(multiTag.total, 2);
    assert.deepEqual(multiTag.filteredSummary, { total: 2, critical: 1, high: 0, medium: 1, low: 0 });

    // Date & time range filter (fromMs = tMidRange -> only the 2 Chiller alarms raised after tMidRange!)
    const afterMid = await fetch(
      `${base}/api/modules/alarms/events?projectId=${encodeURIComponent(projectId)}&state=history&fromMs=${tMidRange}`,
      { headers: { Cookie: cookie } }
    ).then((r) => r.json());
    assert.equal(afterMid.total, 2, `Expected 2 Chiller events raised after tMidRange, got ${afterMid.total}`);
    assert.ok(afterMid.items.every((e) => e.tagName.startsWith('Chiller_02.')));

    // Invalid date range rejected with 400
    const badRangeRes = await fetch(
      `${base}/api/modules/alarms/events?projectId=${encodeURIComponent(projectId)}&state=history&fromMs=${tMidRange + 5000}&toMs=${tMidRange}`,
      { headers: { Cookie: cookie } }
    );
    assert.equal(badRangeRes.status, 400);

    // Unsupported doc format rejected with 400 (only csv, xlsx, pdf)
    const docRejectRes = await fetch(
      `${base}/api/modules/alarms/events/export?projectId=${encodeURIComponent(projectId)}&format=doc`,
      { headers: { Cookie: cookie } }
    );
    assert.equal(docRejectRes.status, 400);

    // Export CSV, Excel (.xlsx), and PDF with custom edited Report Title & Boiler-only filter
    const customTitle = 'Shift B Boiler Audit Report';
    const exportBaseQs = `projectId=${encodeURIComponent(projectId)}&state=history&deviceIds=dev-boiler&title=${encodeURIComponent(customTitle)}`;

    const [csvRes, xlsxRes, pdfRes] = await Promise.all([
      fetch(`${base}/api/modules/alarms/events/export?${exportBaseQs}&format=csv`, { headers: { Cookie: cookie } }),
      fetch(`${base}/api/modules/alarms/events/export?${exportBaseQs}&format=xlsx`, { headers: { Cookie: cookie } }),
      fetch(`${base}/api/modules/alarms/events/export?${exportBaseQs}&format=pdf`, { headers: { Cookie: cookie } }),
    ]);

    // CSV verification
    assert.equal(csvRes.status, 200);
    assert.ok(String(csvRes.headers.get('content-disposition') || '').toLowerCase().includes('shift-b-boiler-audit-report'));
    const csvBody = await csvRes.text();
    assert.ok(csvBody.includes(customTitle));
    assert.ok(csvBody.includes('Boiler_01.TEMP') && csvBody.includes('Boiler_01.PRESS'));
    assert.ok(!csvBody.includes('Chiller_02.FLOW'), 'Filtered CSV export must exclude Chiller events');

    // XLSX verification
    assert.equal(xlsxRes.status, 200);
    assert.ok(String(xlsxRes.headers.get('content-type') || '').includes('spreadsheetml.sheet'));
    assert.ok(String(xlsxRes.headers.get('content-disposition') || '').includes('.xlsx"'));
    const xlsxBuf = Buffer.from(await xlsxRes.arrayBuffer());
    assert.equal(xlsxBuf.readUInt32LE(0), 0x04034b50);
    const sheetXml = readZipEntryText(xlsxBuf, 'xl/worksheets/sheet1.xml');
    assert.ok(sheetXml && sheetXml.includes(customTitle));
    assert.ok(sheetXml.includes('Boiler_01.TEMP') && !sheetXml.includes('Chiller_02.FLOW'));

    // PDF verification
    assert.equal(pdfRes.status, 200);
    assert.ok(String(pdfRes.headers.get('content-type') || '').includes('application/pdf'));
    assert.ok(String(pdfRes.headers.get('content-disposition') || '').includes('.pdf"'));
    const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
    const pdfStr = pdfBuf.toString('latin1');
    assert.ok(pdfStr.startsWith('%PDF-1.4') && pdfStr.trimEnd().endsWith('%%EOF'));
    assert.ok(pdfStr.includes(customTitle));
    assert.ok(pdfStr.includes('Boiler_01.TEMP') && !pdfStr.includes('Chiller_02.FLOW'));

    sseAbort.abort();
    await pumpSse;

    console.log('   [PASS] Live Standalone SSE, multi-filter pagination, and CSV/Excel(XLSX)/PDF exports verified.');
  } finally {
    sseAbort.abort();
    await stopChild(child);
    await Promise.all([modbusBoiler.close(), modbusChiller.close()]);
    rmSync(stageDir, { recursive: true, force: true });
  }
}

async function main() {
  testPureReportDomainAndExporters();
  await testLiveStandaloneSseAndFilteredReports();
  console.log('\nALL REAL-TIME SSE & ALARM HISTORY REPORT E2E CHECKS PASSED!');
}

main().catch((err) => {
  console.error('\nVERIFICATION FAILED:', err);
  process.exit(1);
});
