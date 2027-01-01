// Comprehensive Verification Suite for Global ISA-18.2 / WinCC RT Alarm Annunciator:
//   1. Pure Domain State Machine (priority sort CRITICAL->HIGH->MEDIUM->LOW, dismissal memory,
//      re-open on new alarm or re-trigger, pruning on clear/ack, mandatory ISA-18.2 comment validation)
//   2. Alarms Backend Service & HTTP API (priority-ordered ?state=unack, POST /events/ack-bulk,
//      server-enforced ISA-18.2 mandatory audit comment, /project/:id/summary unackAlarmCount)
//   3. Runnable Project ZIP Export Parity & Tree-Shaking (annunciator bundled iff alarms enabled)
//   4. Live Standalone Runtime E2E (same engine used by Runnable ZIP and GO / Run Standalone Runner):
//      RBAC login -> serve /modules/alarms/annunciator*.js -> trigger multi-priority alarms ->
//      verify priority sort -> verify server-pinned actor on Ack & Bulk Ack -> verify summary drops to 0.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  compareUnackAlarmsByPriority,
  computeUnackPrioritySummary,
  createInitialAnnunciatorState,
  dismissCurrentAnnunciatorAlarms,
  reconcileAnnunciatorState,
  reopenAnnunciatorIfUnack,
  selectSortedUnackAlarms,
  validateAuditComment,
} from '../modules/alarms/annunciatorDomain.js';
import {
  AUDIO_STATUS,
  createInitialHornState,
  getHornToneProfile,
  HORN_MODES,
  HORN_TONE_PROFILES,
  reconcileHornState,
  resolveHornDisplaySnapshot,
  silenceCurrentHorn,
  unsilenceHorn,
} from '../modules/alarms/hornDomain.js';
import { createAlarmSirenAudio } from '../modules/alarms/sirenAudio.js';
import { compareAlarmEventsByPriority } from '../modules/alarms/domain.mjs';
import { createModularRuntime } from '../modules/_core/registry.mjs';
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

function testPureAnnunciatorDomain() {
  console.log('1. Testing pure annunciator domain (priority ordering, dismissal memory, re-trigger, ISA-18.2 comment)...');

  // Strict priority ordering: CRITICAL -> HIGH -> MEDIUM -> LOW, newest first within same severity
  const mixed = [
    { id: 'alm_low_new', severity: 'low', state: 'ACTIVE_UNACK', raisedAtMs: 5000 },
    { id: 'alm_med', severity: 'medium', state: 'ACTIVE_UNACK', raisedAtMs: 4000 },
    { id: 'alm_high_old', severity: 'high', state: 'ACTIVE_UNACK', raisedAtMs: 2000 },
    { id: 'alm_high_new', severity: 'high', state: 'ACTIVE_UNACK', raisedAtMs: 3000 },
    { id: 'alm_crit', severity: 'critical', state: 'ACTIVE_UNACK', raisedAtMs: 1000 },
    { id: 'alm_acked', severity: 'critical', state: 'ACTIVE_ACK', raisedAtMs: 9000 },
    { id: 'alm_shelved', severity: 'high', state: 'SHELVED', raisedAtMs: 9500 },
    { id: 'alm_cleared', severity: 'critical', state: 'CLEARED', raisedAtMs: 9900 },
  ];

  const sorted = selectSortedUnackAlarms(mixed);
  assert.deepEqual(
    sorted.map((a) => a.id),
    ['alm_crit', 'alm_high_new', 'alm_high_old', 'alm_med', 'alm_low_new'],
    'Unack alarms must sort strictly CRITICAL -> HIGH (newest first) -> MEDIUM -> LOW and exclude non-UNACK states'
  );

  // Backend domain comparator parity
  const sortedBackend = [...mixed.slice(0, 5)].sort(compareAlarmEventsByPriority);
  assert.deepEqual(sortedBackend.map((a) => a.id), sorted.map((a) => a.id));

  // Tie-breaker determinism
  assert.ok(compareUnackAlarmsByPriority(
    { id: 'a', severity: 'high', raisedAtMs: 1000 },
    { id: 'b', severity: 'high', raisedAtMs: 1000 }
  ) < 0);

  const summary = computeUnackPrioritySummary(sorted);
  assert.deepEqual(summary, {
    total: 5,
    critical: 1,
    high: 2,
    medium: 1,
    low: 1,
    highestSeverity: 'critical',
  });

  // Dismissal & re-trigger state machine
  let st = createInitialAnnunciatorState();
  assert.equal(st.isOpen, false);

  // Alarm A triggers -> popup opens
  const almA = { id: 'alm_A', severity: 'high', state: 'ACTIVE_UNACK', raisedAtMs: 1000 };
  st = reconcileAnnunciatorState(st, [almA]);
  assert.equal(st.isOpen, true);
  assert.equal(st.undismissedIds.has('alm_A'), true);

  // Operator closes/dismisses popup without acknowledging -> popup closes, alm_A remembered as dismissed
  st = dismissCurrentAnnunciatorAlarms(st);
  assert.equal(st.isOpen, false);
  assert.equal(st.dismissedIds.has('alm_A'), true);

  // Subsequent poll with only alm_A still active -> stays closed!
  st = reconcileAnnunciatorState(st, [almA]);
  assert.equal(st.isOpen, false);
  assert.equal(st.alarms.length, 1);

  // Brand-new CRITICAL Alarm B triggers while alm_A is still active -> popup RE-OPENS with B first!
  const almB = { id: 'alm_B', severity: 'critical', state: 'ACTIVE_UNACK', raisedAtMs: 2000 };
  st = reconcileAnnunciatorState(st, [almA, almB]);
  assert.equal(st.isOpen, true);
  assert.deepEqual(st.alarms.map((a) => a.id), ['alm_B', 'alm_A']);
  assert.equal(st.undismissedIds.has('alm_B'), true);
  assert.equal(st.undismissedIds.has('alm_A'), false);

  // Dismiss both -> stays closed
  st = dismissCurrentAnnunciatorAlarms(st);
  assert.equal(st.isOpen, false);
  assert.equal(st.dismissedIds.has('alm_A'), true);
  assert.equal(st.dismissedIds.has('alm_B'), true);

  // Explicit reopen helper opens if unack exist
  st = reopenAnnunciatorIfUnack(st);
  assert.equal(st.isOpen, true);
  assert.equal(st.dismissedIds.size, 0);

  // Dismiss again, then all alarms ack/clear -> dismissedIds pruned & closed
  st = dismissCurrentAnnunciatorAlarms(st);
  st = reconcileAnnunciatorState(st, []);
  assert.equal(st.isOpen, false);
  assert.equal(st.dismissedIds.size, 0);

  // Mandatory ISA-18.2 audit comment validation
  assert.equal(validateAuditComment('').ok, false);
  assert.equal(validateAuditComment('   \t\n ').ok, false);
  const validComment = validateAuditComment('  Inspected bus voltage, switching tap  ');
  assert.equal(validComment.ok, true);
  assert.equal(validComment.comment, 'Inspected bus voltage, switching tap');
  assert.equal(validateAuditComment('x'.repeat(600)).comment.length, 500);

  console.log('   [PASS] Pure annunciator domain verified.');
}

async function testModularAlarmsServiceAndPriority() {
  console.log('2. Testing Alarms backend service priority ordering, bulk Ack, and summary unackAlarmCount...');
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'ngx-ann-svc-'));
  const projectId = 'proj-ann-test';

  const commConfig = {
    version: 1,
    devices: [{ id: 'dev-1', name: 'DMeter-01', protocol: 'modbus-tcp', enabled: true }],
    mappings: [
      { id: 'm1', deviceId: 'dev-1', tag: 'DMeter_01.VOLT_L1', type: 'float32', unit: 'V' },
      { id: 'm2', deviceId: 'dev-1', tag: 'DMeter_01.TEMP_MAIN', type: 'float32', unit: 'C' },
      { id: 'm3', deviceId: 'dev-1', tag: 'DMeter_01.PF_AVG', type: 'float32', unit: '' },
    ],
  };

  let runtime = null;
  try {
    runtime = await createModularRuntime({
      dataDir: tmpDir,
      mode: 'builder',
      runtimeProjectId: projectId,
      getProjectComm: () => commConfig,
      getProjectMeta: () => ({ id: projectId, name: 'Annunciator Test Plant' }),
      pollMs: 60_000,
    });

    const alarmsMod = runtime.modules.get('alarms');
    assert.ok(alarmsMod, 'Alarms module must be loaded');

    // Create 3 enabled rules with low, critical, and high severities
    await alarmsMod.createRules(projectId, {
      bulk: [
        { tagName: 'DMeter_01.PF_AVG', operator: '<', threshold: 0.9, severity: 'low', name: 'Low Power Factor', enabled: true },
        { tagName: 'DMeter_01.VOLT_L1', operator: '>', threshold: 224, severity: 'high', name: 'High Voltage L1', enabled: true },
        { tagName: 'DMeter_01.TEMP_MAIN', operator: '>', threshold: 80, severity: 'critical', name: 'Critical Overtemp', enabled: true },
      ],
    }, { actor: 'engineer' });

    // Trigger CRITICAL first (oldest), HIGH second, LOW last (newest)
    alarmsMod.evaluateFrame(projectId, {
      projectId,
      tsMs: 10000,
      tags: [{ tag: 'DMeter_01.TEMP_MAIN', deviceId: 'dev-1', deviceName: 'DMeter-01', value: 92.5, quality: 'GOOD' }],
    });
    alarmsMod.evaluateFrame(projectId, {
      projectId,
      tsMs: 20000,
      tags: [{ tag: 'DMeter_01.VOLT_L1', deviceId: 'dev-1', deviceName: 'DMeter-01', value: 235.8, quality: 'GOOD' }],
    });
    alarmsMod.evaluateFrame(projectId, {
      projectId,
      tsMs: 30000,
      tags: [{ tag: 'DMeter_01.PF_AVG', deviceId: 'dev-1', deviceName: 'DMeter-01', value: 0.72, quality: 'GOOD' }],
    });

    // Query ?state=unack must return CRITICAL -> HIGH -> LOW (NOT reverse chronological!)
    const unackRes = await alarmsMod.listEvents(projectId, { state: 'unack', page: 1, limit: 50 });
    assert.equal(unackRes.total, 3);
    assert.deepEqual(
      unackRes.items.map((e) => e.severity),
      ['critical', 'high', 'low'],
      'listEvents(state="unack") must sort strictly by ISA-18.2 priority'
    );
    assert.equal(alarmsMod.getUnackAlarmCount(projectId), 3);

    // Mandatory audit comment must be enforced on bulk ack
    await assert.rejects(
      () => alarmsMod.ackEventsBulk(projectId, unackRes.items.map((e) => e.id), { actor: 'op1', comment: '   ' }),
      (err) => err?.status === 400 && err?.code === 'COMMENT_REQUIRED'
    );

    // Single ack for top CRITICAL alarm
    await alarmsMod.ackEvent(projectId, unackRes.items[0].id, { actor: 'op1', comment: 'Cooling fan override started' });
    assert.equal(alarmsMod.getUnackAlarmCount(projectId), 2);
    assert.equal(alarmsMod.getActiveAlarmCount(projectId), 3);

    // Bulk ack remaining alarms (including already-acked ID to verify clean skip handling)
    const bulkResult = await alarmsMod.ackEventsBulk(
      projectId,
      unackRes.items.map((e) => e.id),
      { actor: 'op2', comment: 'Shift supervisor verified voltage and PF' }
    );
    assert.equal(bulkResult.acknowledgedCount, 2);
    assert.equal(bulkResult.skippedCount, 1);
    assert.equal(alarmsMod.getUnackAlarmCount(projectId), 0);
    assert.equal(alarmsMod.getActiveAlarmCount(projectId), 3);

    console.log('   [PASS] Alarms backend service priority & bulk Ack verified.');
  } finally {
    if (runtime) await runtime.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

function startMockModbusTcpServer(registers = [250, 95, 70]) {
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

async function testZipExportAndLiveStandaloneRuntime() {
  console.log('3. Testing Runnable ZIP export packaging, tree-shaking, and live Standalone Runtime (same as GO / Run)...');

  const modbusSim = await startMockModbusTcpServer([240, 95, 65]);
  const projectId = 'scada-ann-e2e';
  const commConfig = {
    version: 1,
    devices: [
      {
        id: 'dev-m1',
        name: 'DMeter-01',
        protocol: 'modbus-tcp',
        host: '127.0.0.1',
        port: modbusSim.port,
        unitId: 1,
        pollMs: 300,
        enabled: true,
      },
    ],
    mappings: [
      { id: 'map-1', deviceId: 'dev-m1', tag: 'DMeter_01.VOLT_L1', fc: 3, address: 0, type: 'uint16', unit: 'V', enabled: true },
      { id: 'map-2', deviceId: 'dev-m1', tag: 'DMeter_01.TEMP_MAIN', fc: 3, address: 1, type: 'uint16', unit: 'C', enabled: true },
      { id: 'map-3', deviceId: 'dev-m1', tag: 'DMeter_01.PF_PCT', fc: 3, address: 2, type: 'uint16', unit: '%', enabled: true },
    ],
  };

  // 3a. Export WITH alarms enabled
  const exportedWithAlarms = await buildRunnableProjectZip({
    projectRoot: ROOT,
    project: { id: projectId, name: 'Annunciator E2E Project', type: 'industrial' },
    commConfig,
    featureConfig: {
      modules: {
        'real-time-overview': true,
        alarms: true,
      },
    },
    exportMode: 'standard',
    includeCatalog: true,
    designScene: false,
  });

  const zipFilesWith = new Set(listZipEntries(exportedWithAlarms.zipBuffer).map((e) => e.name));
  assert.ok(zipFilesWith.has('modules/alarms/annunciator.js'), 'ZIP must include modules/alarms/annunciator.js when alarms enabled');
  assert.ok(zipFilesWith.has('modules/alarms/annunciatorDomain.js'), 'ZIP must include modules/alarms/annunciatorDomain.js when alarms enabled');
  assert.ok(zipFilesWith.has('modules/alarms/hornDomain.js'), 'ZIP must include modules/alarms/hornDomain.js when alarms enabled');
  assert.ok(zipFilesWith.has('modules/alarms/sirenAudio.js'), 'ZIP must include modules/alarms/sirenAudio.js when alarms enabled');

  // 3b. Export WITHOUT alarms enabled -> must tree-shake cleanly
  const exportedWithoutAlarms = await buildRunnableProjectZip({
    projectRoot: ROOT,
    project: { id: 'scada-no-alarms', name: 'No Alarms Project', type: 'industrial' },
    commConfig,
    featureConfig: {
      modules: {
        'real-time-overview': true,
        alarms: false,
      },
    },
    exportMode: 'standard',
    includeCatalog: true,
    designScene: false,
  });

  const zipFilesWithout = new Set(listZipEntries(exportedWithoutAlarms.zipBuffer).map((e) => e.name));
  assert.ok(!zipFilesWithout.has('modules/alarms/annunciator.js'), 'ZIP must NOT include annunciator.js when alarms module is disabled');
  assert.ok(!zipFilesWithout.has('modules/alarms/annunciatorDomain.js'), 'ZIP must NOT include annunciatorDomain.js when alarms module is disabled');
  assert.ok(!zipFilesWithout.has('modules/alarms/hornDomain.js'), 'ZIP must NOT include hornDomain.js when alarms module is disabled');
  assert.ok(!zipFilesWithout.has('modules/alarms/sirenAudio.js'), 'ZIP must NOT include sirenAudio.js when alarms module is disabled');

  // 3c. Extract and boot the standalone runtime (identical path to Runnable ZIP & GO / Run)
  mkdirSync(path.join(ROOT, 'data'), { recursive: true });
  const stageDir = mkdtempSync(path.join(ROOT, 'data', '.tmp-ann-standalone-'));
  let child = null;
  let logs = '';

  try {
    extractZipBuffer(exportedWithAlarms.zipBuffer, stageDir);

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
    console.log('   3c. Standalone runtime healthy; verifying static horn/annunciator assets & RBAC login...');

    // Verify static serving of annunciator + horn modules and runtime-app integration
    const [annRes, domRes, hornDomRes, sirenRes, appRes, htmlRes] = await Promise.all([
      fetch(`${base}/modules/alarms/annunciator.js`),
      fetch(`${base}/modules/alarms/annunciatorDomain.js`),
      fetch(`${base}/modules/alarms/hornDomain.js`),
      fetch(`${base}/modules/alarms/sirenAudio.js`),
      fetch(`${base}/js/runtime-app.js`),
      fetch(`${base}/`),
    ]);
    assert.equal(annRes.status, 200, '/modules/alarms/annunciator.js must be served');
    assert.equal(domRes.status, 200, '/modules/alarms/annunciatorDomain.js must be served');
    assert.equal(hornDomRes.status, 200, '/modules/alarms/hornDomain.js must be served');
    assert.equal(sirenRes.status, 200, '/modules/alarms/sirenAudio.js must be served');
    assert.equal(appRes.status, 200, '/js/runtime-app.js must be served');
    assert.equal(htmlRes.status, 200, '/ index.html must be served');

    const appJsText = await appRes.text();
    const htmlText = await htmlRes.text();
    assert.ok(appJsText.includes('/modules/alarms/annunciator.js'), 'runtime-app.js must import /modules/alarms/annunciator.js');
    assert.ok(appJsText.includes('installGlobalAlarmAnnunciator'), 'runtime-app.js must install global alarm annunciator');
    assert.ok(appJsText.includes('onHornStateChange'), 'runtime-app.js must wire onHornStateChange to toolbar horn control');
    assert.ok(appJsText.includes('updateHornIndicator'), 'runtime-app.js must include updateHornIndicator');
    assert.ok(htmlText.includes('id="rtHornBtn"'), 'Standalone index.html must include WinCC toolbar #rtHornBtn');

    // Verify unauthenticated alarm API is fail-closed (401)
    const unauthEvents = await fetch(`${base}/api/modules/alarms/events?projectId=${encodeURIComponent(projectId)}&state=unack`);
    assert.equal(unauthEvents.status, 401, 'Alarms API must require RBAC authentication in standalone runtime');

    // Sign in as default standalone admin
    const loginRes = await fetch(`${base}/api/modules/rbac-admin/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: base,
        'Sec-Fetch-Site': 'same-origin',
      },
      body: JSON.stringify({ projectId, username: 'admin', password: 'NGXAdmin@123' }),
    });
    const loginJson = await loginRes.json();
    assert.equal(loginRes.status, 200, `Standalone admin login failed: ${JSON.stringify(loginJson)}`);
    const sessionCookie = extractCookie(loginRes.headers, 'ngx_project_session');
    assert.ok(sessionCookie, 'Expected ngx_project_session cookie');

    // Verify summary endpoint exposes unackAlarmCount
    const sumRes = await fetch(`${base}/api/modules/project/${encodeURIComponent(projectId)}/summary`, {
      headers: { Cookie: sessionCookie },
    });
    const sumJson = await sumRes.json();
    assert.equal(sumRes.status, 200);
    assert.equal(sumJson.activeAlarmCount, 0);
    assert.equal(sumJson.unackAlarmCount, 0);

    // Verify POST /events/ack-bulk validates mandatory ISA-18.2 audit comment over HTTP
    const badBulkRes = await fetch(`${base}/api/modules/alarms/events/ack-bulk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
      body: JSON.stringify({ projectId, eventIds: ['alm_fake'], comment: '   ' }),
    });
    const badBulkJson = await badBulkRes.json();
    assert.equal(badBulkRes.status, 400);
    assert.equal(badBulkJson.code, 'COMMENT_REQUIRED');

    // Create 3 live enabled alarm rules (low, high, critical) and connect Modbus TCP PLC to trigger all 3 live!
    const createRulesRes = await fetch(`${base}/api/modules/alarms/rules`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
      body: JSON.stringify({
        projectId,
        bulk: [
          { tagName: 'DMeter_01.PF_PCT', operator: '<', threshold: 80, severity: 'low', name: 'Low PF Warning', enabled: true },
          { tagName: 'DMeter_01.VOLT_L1', operator: '>', threshold: 224, severity: 'high', name: 'Overvoltage L1', enabled: true },
          { tagName: 'DMeter_01.TEMP_MAIN', operator: '>', threshold: 85, severity: 'critical', name: 'Critical Main Overtemp', enabled: true },
        ],
      }),
    });
    assert.equal(createRulesRes.status, 201, `Create live rules failed: ${await createRulesRes.clone().text()}`);

    console.log('   3d. Connecting live Modbus TCP PLC simulator & waiting for multi-priority alarms...');
    // Connect communication session to start real Modbus TCP polling
    const lease = 'e2e-ann-lease';
    const cfgRes = await fetch(`${base}/api/communication/configure`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
      body: JSON.stringify({ scope: `ai-proj:${projectId}`, lease }),
      signal: AbortSignal.timeout(8000),
    });
    const cfgJson = await cfgRes.json();
    assert.equal(cfgRes.status, 200, `Comm configure failed: ${JSON.stringify(cfgJson)}`);
    const connRes = await fetch(`${base}/api/communication/connect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
      body: JSON.stringify({ sessionId: cfgJson.sessionId, lease, deviceId: 'dev-m1' }),
      signal: AbortSignal.timeout(8000),
    });
    assert.equal(connRes.status, 200, `Comm connect failed: ${await connRes.clone().text()}`);

    // Wait up to 8s for all 3 live alarms to trigger from real Modbus TCP telemetry
    let liveUnack = [];
    const pollDeadline = Date.now() + 8000;
    while (Date.now() < pollDeadline) {
      const evRes = await fetch(`${base}/api/modules/alarms/events?projectId=${encodeURIComponent(projectId)}&state=unack`, {
        headers: { Cookie: sessionCookie },
      });
      const evJson = await evRes.json();
      if (evRes.status === 200 && Array.isArray(evJson.items) && evJson.items.length === 3) {
        liveUnack = evJson.items;
        break;
      }
      await sleep(250);
    }
    assert.equal(liveUnack.length, 3, `Expected 3 live unack alarms from Modbus TCP, got ${liveUnack.length}`);
    assert.deepEqual(
      liveUnack.map((a) => a.severity),
      ['critical', 'high', 'low'],
      'Live standalone ?state=unack must return strict ISA-18.2 priority order CRITICAL -> HIGH -> LOW'
    );

    // Verify /summary reports activeAlarmCount=3 and unackAlarmCount=3
    const liveSum = await fetch(`${base}/api/modules/project/${encodeURIComponent(projectId)}/summary`, {
      headers: { Cookie: sessionCookie },
    }).then((r) => r.json());
    assert.equal(liveSum.activeAlarmCount, 3);
    assert.equal(liveSum.unackAlarmCount, 3);

    // Single Ack on top CRITICAL alarm with spoofed client actor -> server must pin RBAC actor 'admin'
    const singleAckRes = await fetch(`${base}/api/modules/alarms/events/${encodeURIComponent(liveUnack[0].id)}/ack`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
      body: JSON.stringify({
        projectId,
        actor: 'spoofed_attacker',
        comment: 'Acknowledged from global annunciator; cooling inspected',
      }),
    });
    const singleAckJson = await singleAckRes.json();
    assert.equal(singleAckRes.status, 200, `Single ack failed: ${JSON.stringify(singleAckJson)}`);
    assert.equal(singleAckJson.event.state, 'ACTIVE_ACK');
    assert.equal(singleAckJson.event.ackBy, 'admin', 'Server must enforce authenticated RBAC username on ISA-18.2 audit record');

    // Bulk Ack remaining 2 alarms with spoofed actor -> server pins 'admin' and unack drops to 0
    const bulkAckRes = await fetch(`${base}/api/modules/alarms/events/ack-bulk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
      body: JSON.stringify({
        projectId,
        actor: 'spoofed_attacker',
        eventIds: [liveUnack[1].id, liveUnack[2].id],
        comment: 'Bulk ack from global annunciator after panel verification',
      }),
    });
    const bulkAckJson = await bulkAckRes.json();
    assert.equal(bulkAckRes.status, 200, `Bulk ack failed: ${JSON.stringify(bulkAckJson)}`);
    assert.equal(bulkAckJson.acknowledgedCount, 2);
    assert.ok(bulkAckJson.events.every((ev) => ev.ackBy === 'admin'), 'Bulk ack must enforce authenticated RBAC username');

    // Final summary check: unackAlarmCount === 0, activeAlarmCount === 3 (still active, now ACTIVE_ACK)
    const afterSum = await fetch(`${base}/api/modules/project/${encodeURIComponent(projectId)}/summary`, {
      headers: { Cookie: sessionCookie },
    }).then((r) => r.json());
    assert.equal(afterSum.unackAlarmCount, 0);
    assert.equal(afterSum.activeAlarmCount, 3);

    console.log('   [PASS] Runnable ZIP export & live Standalone Runtime E2E (with real Modbus TCP triggers & RBAC audit) verified.');
  } finally {
    await stopChild(child);
    await modbusSim.close();
    rmSync(stageDir, { recursive: true, force: true });
  }
}

function testPureHornDomain() {
  console.log('1b. Testing pure ISA-18.2 horn domain (priority tones, step-down, silence, auto re-sound)...');

  // Priority-differentiated tone profiles (distinct cadences so LOW never blares like CRITICAL)
  assert.ok(HORN_TONE_PROFILES.critical.cycleMs < HORN_TONE_PROFILES.high.cycleMs);
  assert.ok(HORN_TONE_PROFILES.high.cycleMs < HORN_TONE_PROFILES.medium.cycleMs);
  assert.ok(HORN_TONE_PROFILES.medium.cycleMs < HORN_TONE_PROFILES.low.cycleMs);
  assert.equal(getHornToneProfile('critical')?.priorityCode, 'P1');
  assert.equal(getHornToneProfile('high')?.priorityCode, 'P2');
  assert.equal(getHornToneProfile('medium')?.priorityCode, 'P3');
  assert.equal(getHornToneProfile('low')?.priorityCode, 'P4');
  assert.equal(getHornToneProfile(null), null);

  const critA = { id: 'alm_crit_1', severity: 'critical', state: 'ACTIVE_UNACK', raisedAtMs: 1000 };
  const highB = { id: 'alm_high_1', severity: 'high', state: 'ACTIVE_UNACK', raisedAtMs: 2000 };
  const lowC = { id: 'alm_low_1', severity: 'low', state: 'ACTIVE_UNACK', raisedAtMs: 3000 };

  let h = createInitialHornState();
  assert.equal(resolveHornDisplaySnapshot(h).mode, HORN_MODES.IDLE);

  // Trigger CRITICAL + HIGH -> sounds CRITICAL (P1)
  h = reconcileHornState(h, [highB, critA]);
  assert.equal(h.shouldSound, true);
  assert.equal(h.activeSeverity, 'critical');
  assert.equal(resolveHornDisplaySnapshot(h, AUDIO_STATUS.READY).mode, HORN_MODES.SOUNDING);
  assert.equal(resolveHornDisplaySnapshot(h, AUDIO_STATUS.LOCKED).mode, HORN_MODES.AUDIO_LOCKED);

  // CRITICAL gets acknowledged -> horn steps down cleanly to HIGH (P2)
  h = reconcileHornState(h, [highB]);
  assert.equal(h.shouldSound, true);
  assert.equal(h.activeSeverity, 'high');
  assert.equal(h.unackCount, 1);

  // Operator clicks Silence Horn -> silenced WITHOUT acknowledging (hasUnack stays true)
  h = silenceCurrentHorn(h);
  assert.equal(h.shouldSound, false);
  assert.equal(h.silenced, true);
  assert.equal(h.hasUnack, true);
  assert.equal(resolveHornDisplaySnapshot(h, AUDIO_STATUS.READY).mode, HORN_MODES.SILENCED);

  // Poll repeats with only highB -> stays silenced
  h = reconcileHornState(h, [highB]);
  assert.equal(h.shouldSound, false);
  assert.equal(h.silenced, true);

  // Brand-new LOW alarm arrives while highB is silenced -> horn auto re-sounds for lowC!
  h = reconcileHornState(h, [highB, lowC]);
  assert.equal(h.shouldSound, true);
  assert.equal(h.silenced, false);
  assert.equal(h.activeSeverity, 'low');

  // Silence all, then explicit unsilence restores highest active unack priority (high)
  h = silenceCurrentHorn(h);
  assert.equal(h.shouldSound, false);
  h = unsilenceHorn(h);
  assert.equal(h.shouldSound, true);
  assert.equal(h.activeSeverity, 'high');

  // All alarms acknowledged -> horn stops completely & silencedIds pruned
  h = reconcileHornState(h, []);
  assert.equal(h.shouldSound, false);
  assert.equal(h.hasUnack, false);
  assert.equal(h.silencedIds.size, 0);
  assert.equal(resolveHornDisplaySnapshot(h, AUDIO_STATUS.READY).mode, HORN_MODES.IDLE);

  console.log('   [PASS] Pure ISA-18.2 horn domain verified.');
}

async function testSirenAudioAdapter() {
  console.log('1c. Testing Web Audio siren adapter (scheduling, priority switch, autoplay lock/unlock, teardown)...');

  function makeMockAudioContext(initialState = 'running') {
    const listeners = new Map();
    const createdOscs = [];
    let closed = false;
    let resumeShouldUnlock = initialState === 'running';

    const ctx = {
      state: initialState,
      currentTime: 10,
      destination: { kind: 'destination' },
      createdOscs,
      setResumeShouldUnlock(flag) { resumeShouldUnlock = Boolean(flag); },
      isClosed() { return closed; },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        listeners.get(type)?.delete(fn);
      },
      createGain() {
        return {
          gain: {
            value: 1,
            cancelScheduledValues() {},
            setValueAtTime(v) { this.value = v; },
            linearRampToValueAtTime(v) { this.value = v; },
            exponentialRampToValueAtTime(v) { this.value = v; },
          },
          connect() {},
          disconnect() {},
        };
      },
      createBiquadFilter() {
        return {
          type: 'lowpass',
          frequency: { value: 2400 },
          Q: { value: 1 },
          connect() {},
          disconnect() {},
        };
      },
      createOscillator() {
        const osc = {
          type: 'sine',
          startedAt: null,
          stoppedAt: null,
          freqValues: [],
          frequency: {
            setValueAtTime(f) { osc.freqValues.push(f); },
          },
          connect() {},
          disconnect() {},
          start(t) { osc.startedAt = t; },
          stop(t) { osc.stoppedAt = t; },
          onended: null,
        };
        createdOscs.push(osc);
        return osc;
      },
      resume() {
        if (resumeShouldUnlock) {
          ctx.state = 'running';
          for (const fn of listeners.get('statechange') || []) fn();
          return Promise.resolve();
        }
        // Simulate Chromium non-gesture suspended resume hanging/not unlocking
        return new Promise(() => {});
      },
      close() {
        closed = true;
        ctx.state = 'closed';
        return Promise.resolve();
      },
    };
    return ctx;
  }

  // Case A: Starts suspended (autoplay blocked) -> emits LOCKED immediately -> unlock() starts siren
  const statuses = [];
  const mockCtx = makeMockAudioContext('suspended');
  const siren = createAlarmSirenAudio({
    audioContextFactory: () => mockCtx,
    onStatusChange: (s) => statuses.push(s),
  });

  siren.setProfile(getHornToneProfile('critical'));
  await sleep(160);
  assert.equal(siren.getStatus(), AUDIO_STATUS.LOCKED, 'Suspended AudioContext must emit LOCKED without stalling');
  assert.ok(statuses.includes(AUDIO_STATUS.LOCKED));
  assert.equal(mockCtx.createdOscs.length, 0, 'Must not schedule oscillators while suspended');

  // Operator clicks Enable Horn Audio -> unlocks and starts CRITICAL siren immediately
  mockCtx.setResumeShouldUnlock(true);
  const unlocked = await siren.unlock();
  assert.equal(unlocked, true);
  assert.equal(siren.getStatus(), AUDIO_STATUS.READY);
  assert.ok(mockCtx.createdOscs.length >= 4, 'CRITICAL dual-tone siren must schedule oscillators immediately on unlock');

  const countBeforeSameProfile = mockCtx.createdOscs.length;
  // Re-setting exact same profile (e.g. next 2s poll tick) must NOT stutter/restart oscillators
  siren.setProfile(getHornToneProfile('critical'));
  assert.equal(mockCtx.createdOscs.length, countBeforeSameProfile, 'Repeated identical profile must not stutter/restart cycle');

  // Switching priority CRITICAL -> HIGH stops old oscillators and schedules HIGH horn
  siren.setProfile(getHornToneProfile('high'));
  assert.ok(mockCtx.createdOscs.length > countBeforeSameProfile, 'Priority change must immediately schedule new HIGH horn');

  // Stopping (Ack submitted) stops all active oscillators cleanly
  siren.setProfile(null);
  assert.ok(mockCtx.createdOscs.every((o) => o.stoppedAt !== null), 'All scheduled oscillators must be stopped on setProfile(null)');

  // Destroy closes AudioContext cleanly
  siren.destroy();
  assert.equal(mockCtx.isClosed(), true, 'destroy() must close AudioContext cleanly');

  console.log('   [PASS] Web Audio siren adapter verified.');
}

async function main() {
  testPureAnnunciatorDomain();
  testPureHornDomain();
  await testSirenAudioAdapter();
  await testModularAlarmsServiceAndPriority();
  await testZipExportAndLiveStandaloneRuntime();
  console.log('\nALL GLOBAL ALARM ANNUNCIATOR & HORN VERIFICATION CHECKS PASSED!');
}

main().catch((err) => {
  console.error('\nVERIFICATION FAILED:', err);
  process.exit(1);
});
