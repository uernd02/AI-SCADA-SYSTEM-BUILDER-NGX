// End-to-End & Clean-Layer Verification Suite for Real-Time Overview Redesigned SCADA Cards
// Covers:
//   Suite A — Pure Domain Unit Tests (domain.mjs & domain/cardDomain.js)
//   Suite B — Strict Clean-Layer & Packaging Hygiene Static Audit (zero cross-module imports,
//             pure domain isolation, browser .js import graph, Hardened .exe bundlePolicy)
//   Suite C — Full-Stack Live E2E (300 tags + Alarms + Option A pinning + Ack sync + graceful degradation)
//   Suite D — ZIP Download Export + Run/Go Standalone Runtime + Hardened .exe Bundle Policy

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
} from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  alarmSeverityRank,
  buildTagAlarmIndex,
  buildTagScaleMetaIndex,
  filterAndPaginateTags,
  isHighPrioritySeverity as isHighPriorityDomain,
  normalizeAlarmSeverity,
  resolveTagAlarmSummary,
} from '../modules/real-time-overview/domain.mjs';
import {
  ALARM_SEVERITY_RANK,
  buildPaginationModel,
  buildSparklineGeometry,
  classifyTagKind,
  computeLevelScale,
  formatTagValue,
  formatTimestamp24h,
  isHighPrioritySeverity,
  mergeSparklineSeries,
  normalizeSeverity,
  resolveCardAlarmPresentation,
  validateAckComment,
} from '../modules/real-time-overview/domain/cardDomain.js';
import { createRuntimeDb } from '../modules/_core/runtimeDb.mjs';
import { createTagBus } from '../modules/_core/tagBus.mjs';
import { createModule as createAlarmsModule } from '../modules/alarms/service.mjs';
import { createModule as createOverviewModule } from '../modules/real-time-overview/service.mjs';
import {
  assertSafeExportEntries,
  buildRunnableProjectZip,
} from '../modules/_core/exportRuntimeZip.mjs';
import { extractZipBuffer, listZipEntries } from '../modules/_core/zipBuilder.mjs';
import {
  assertNoEmbeddedPrivateKeyContent,
  validateBundleRelativePath,
} from '../packaging/hardened-installer/domain/bundlePolicy.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const RESULTS = [];

async function runTest(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    const ms = Date.now() - t0;
    RESULTS.push({ name, ok: true, ms });
    console.log(`  [PASS] ${name} (${ms}ms)`);
  } catch (err) {
    const ms = Date.now() - t0;
    RESULTS.push({ name, ok: false, ms, error: err?.stack || String(err) });
    console.error(`  [FAIL] ${name} (${ms}ms): ${err?.message || err}`);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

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

async function waitForHealth(url, timeoutMs = 25000, getLogs = () => '') {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {
      // Server still booting
    }
    await sleep(200);
  }
  throw new Error(`Server at ${url} did not become healthy in ${timeoutMs}ms.\n${getLogs()}`);
}

async function stopChild(child) {
  if (!child || child.exitCode !== null || child.killed) return;
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      resolve();
    }, 4500);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    try { child.kill('SIGINT'); } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

async function safeRemoveDir(dirPath) {
  if (!dirPath || !existsSync(dirPath)) return;
  for (let i = 0; i < 8; i++) {
    try {
      rmSync(dirPath, { recursive: true, force: true });
      return;
    } catch {
      await sleep(250);
    }
  }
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

function walkFiles(dirAbs) {
  const out = [];
  if (!existsSync(dirAbs)) return out;
  for (const entry of readdirSync(dirAbs)) {
    const full = path.join(dirAbs, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...walkFiles(full));
    } else if (st.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1');
}

function extractStaticImports(source) {
  const code = stripComments(source);
  const specs = [];
  const staticRe = /(?:^|\n)\s*import\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
  let m;
  while ((m = staticRe.exec(code)) !== null) {
    specs.push(m[1]);
  }
  const reExportRe = /(?:^|\n)\s*export\s+[\s\S]*?\s+from\s+['"]([^'"]+)['"]/g;
  while ((m = reExportRe.exec(code)) !== null) {
    specs.push(m[1]);
  }
  return specs;
}

function extractDynamicImports(source) {
  const code = stripComments(source);
  const specs = [];
  const dynRe = /\bimport\s*\(([^)]*)\)/g;
  let m;
  while ((m = dynRe.exec(code)) !== null) {
    specs.push(m[1].trim());
  }
  return specs;
}

function hasRequireCall(source) {
  const code = stripComments(source);
  return /\brequire\s*\(/.test(code);
}

function build300TagCatalogAndFrame({
  projectId,
  tsMs,
  overrides = {},
}) {
  const devices = [
    { id: 'dev-plc-1', name: 'PLC-Process-01', protocol: 'modbus-tcp', host: '127.0.0.1', port: 502, unitId: 1, enabled: true, state: 'connected', lastUpdatedMs: tsMs },
    { id: 'dev-plc-2', name: 'PLC-Utilities-02', protocol: 'opc-ua', host: '127.0.0.1', port: 4840, enabled: true, state: 'connected', lastUpdatedMs: tsMs },
    { id: 'dev-plc-3', name: 'PLC-Power-03', protocol: 'modbus-tcp', host: '127.0.0.1', port: 503, unitId: 2, enabled: true, state: 'connected', lastUpdatedMs: tsMs },
  ];

  const mappings = [];
  const tags = [];

  const specialSpecs = [
    { tag: 'LIT-502_SURGE_TANK', deviceId: 'dev-plc-1', unit: '%', type: 'float32', value: 52.0, writeMin: 0, writeMax: 100, addressDisplay: 'holding:10' },
    { tag: 'PIT-101_MAIN_PRESS', deviceId: 'dev-plc-1', unit: 'bar', type: 'float32', value: 4.5, writeMin: 0, writeMax: 15, addressDisplay: 'holding:11' },
    { tag: 'TIT-201_REACTOR_TEMP', deviceId: 'dev-plc-2', unit: '°C', type: 'float32', value: 64.0, writeMin: 0, writeMax: 150, addressDisplay: 'ns=2;s=ReactorTemp' },
    { tag: 'VIT-301_PUMP_VIB', deviceId: 'dev-plc-3', unit: 'mm/s', type: 'float32', value: 2.1, writeMin: 0, writeMax: 20, addressDisplay: 'holding:20' },
  ];

  const devById = new Map(devices.map((d) => [d.id, d]));

  for (let i = 0; i < specialSpecs.length; i++) {
    const sp = specialSpecs[i];
    const dev = devById.get(sp.deviceId);
    const val = Object.prototype.hasOwnProperty.call(overrides, sp.tag) ? overrides[sp.tag] : sp.value;
    mappings.push({
      id: `map_sp_${i + 1}`,
      deviceId: sp.deviceId,
      tag: sp.tag,
      type: sp.type,
      unit: sp.unit,
      access: 'read-write',
      writeEnabled: true,
      writeMin: sp.writeMin,
      writeMax: sp.writeMax,
      enabled: true,
    });
    tags.push({
      mappingId: `map_sp_${i + 1}`,
      tag: sp.tag,
      deviceId: sp.deviceId,
      deviceName: dev.name,
      protocol: dev.protocol,
      dataType: sp.type,
      unit: sp.unit,
      access: 'read-write',
      writeEnabled: true,
      writeMin: sp.writeMin,
      writeMax: sp.writeMax,
      addressDisplay: sp.addressDisplay,
      value: val,
      quality: 'GOOD',
      timestampMs: tsMs,
      error: '',
    });
  }

  for (let i = 1; i <= 296; i++) {
    const idxStr = String(i).padStart(3, '0');
    const dev = devices[i % devices.length];
    let tagName;
    let unit;
    let value;
    if (i % 5 === 0) {
      tagName = `TANK_${idxStr}_LEVEL`;
      unit = '%';
      value = 40 + (i % 35);
    } else if (i % 5 === 1) {
      tagName = `PT_${idxStr}_LINE_PRESS`;
      unit = 'bar';
      value = Number((3.0 + (i % 10) * 0.2).toFixed(2));
    } else if (i % 5 === 2) {
      tagName = `TT_${idxStr}_LOOP_TEMP`;
      unit = '°C';
      value = Number((35 + (i % 25) * 0.5).toFixed(1));
    } else if (i % 5 === 3) {
      tagName = `VIB_${idxStr}_MOTOR`;
      unit = 'mm/s';
      value = Number((1.2 + (i % 6) * 0.3).toFixed(2));
    } else {
      tagName = `KW_${idxStr}_FEEDER_POWER`;
      unit = 'kW';
      value = 120 + (i % 80);
    }

    const finalVal = Object.prototype.hasOwnProperty.call(overrides, tagName) ? overrides[tagName] : value;
    mappings.push({
      id: `map_gen_${idxStr}`,
      deviceId: dev.id,
      tag: tagName,
      type: 'float32',
      unit,
      access: 'read',
      writeEnabled: false,
      enabled: true,
    });
    tags.push({
      mappingId: `map_gen_${idxStr}`,
      tag: tagName,
      deviceId: dev.id,
      deviceName: dev.name,
      protocol: dev.protocol,
      dataType: 'float32',
      unit,
      access: 'read',
      writeEnabled: false,
      writeMin: null,
      writeMax: null,
      addressDisplay: `holding:${100 + i}`,
      value: finalVal,
      quality: 'GOOD',
      timestampMs: tsMs,
      error: '',
    });
  }

  return {
    commConfig: { version: 1, devices, mappings },
    frame: {
      projectId,
      scope: `ai-proj:${projectId}`,
      sessionId: 'sess-e2e-300',
      tsMs,
      devices,
      tags,
    },
  };
}

console.log('=== Real-Time Overview Redesigned SCADA Cards — Phase 6 Verification ===');

// ===========================================================================
// SUITE A — Pure Domain Unit Tests
// ===========================================================================
console.log('\n--- Suite A: Pure Domain Unit Tests (domain.mjs & domain/cardDomain.js) ---');

await runTest('A1: Option A rules across critical/high/medium/low x ACTIVE_UNACK/ACTIVE_ACK/SHELVED/CLEARED', () => {
  const severities = ['critical', 'high', 'medium', 'low'];

  // Verify severity normalization & ranks
  assert.deepEqual(ALARM_SEVERITY_RANK, { critical: 0, high: 1, medium: 2, low: 3 });
  assert.equal(normalizeAlarmSeverity('CRIT'), 'critical');
  assert.equal(normalizeAlarmSeverity('warn'), 'medium');
  assert.equal(normalizeAlarmSeverity('info'), 'low');
  assert.equal(normalizeSeverity('crit'), 'critical');
  assert.equal(normalizeSeverity('warning'), 'medium');
  assert.equal(alarmSeverityRank('critical'), 0);
  assert.equal(alarmSeverityRank('low'), 3);
  assert.equal(isHighPriorityDomain('critical'), true);
  assert.equal(isHighPriorityDomain('high'), true);
  assert.equal(isHighPriorityDomain('medium'), false);
  assert.equal(isHighPriorityDomain('low'), false);
  assert.equal(isHighPrioritySeverity('critical'), true);
  assert.equal(isHighPrioritySeverity('high'), true);
  assert.equal(isHighPrioritySeverity('medium'), false);
  assert.equal(isHighPrioritySeverity('low'), false);

  for (const sev of severities) {
    // ACTIVE_UNACK -> ALWAYS pinned in Tier 0 (TRIGGERED_UNACK, blinking, Ack form shown)
    const unackSummary = resolveTagAlarmSummary([
      { id: `ev-unack-${sev}`, state: 'ACTIVE_UNACK', severity: sev, ruleName: `${sev} rule`, raisedAtMs: 1000 },
    ]);
    assert.equal(unackSummary.alarmPinned, true, `ACTIVE_UNACK ${sev} must pin`);
    assert.equal(unackSummary.alarmDisplayState, 'TRIGGERED_UNACK');
    assert.equal(unackSummary.alarm.severity, sev);
    assert.deepEqual(unackSummary.alarm.unackEventIds, [`ev-unack-${sev}`]);

    const unackPres = resolveCardAlarmPresentation({
      tag: 'TAG_A',
      quality: 'GOOD',
      pinned: false,
      alarmDisplayState: unackSummary.alarmDisplayState,
      alarm: unackSummary.alarm,
    });
    assert.equal(unackPres.tier, 0);
    assert.equal(unackPres.mode, 'TRIGGERED_UNACK');
    assert.equal(unackPres.isBlinking, true);
    assert.equal(unackPres.showAckForm, true);
    assert.equal(unackPres.bellState, 'ringing');
    if (sev === 'critical' || sev === 'high') {
      assert.equal(unackPres.tone, 'crit');
    } else if (sev === 'medium') {
      assert.equal(unackPres.tone, 'warn');
    } else {
      assert.equal(unackPres.tone, 'low');
    }

    // ACTIVE_ACK -> Option A: critical/high stay pinned (HIGH_ACKED_UNSAFE); medium/low unpin (NORMAL)
    const ackSummary = resolveTagAlarmSummary([
      { id: `ev-ack-${sev}`, state: 'ACTIVE_ACK', severity: sev, ruleName: `${sev} rule`, raisedAtMs: 1000, ackAtMs: 1200, ackBy: 'op1', ackComment: 'Investigating' },
    ]);
    if (sev === 'critical' || sev === 'high') {
      assert.equal(ackSummary.alarmPinned, true, `ACTIVE_ACK ${sev} must stay pinned in Tier 0`);
      assert.equal(ackSummary.alarmDisplayState, 'HIGH_ACKED_UNSAFE');
      assert.equal(ackSummary.alarm.severity, sev);
      assert.equal(ackSummary.alarm.unackCount, 0);

      const ackPres = resolveCardAlarmPresentation({
        tag: 'TAG_A',
        quality: 'GOOD',
        pinned: false,
        alarmDisplayState: ackSummary.alarmDisplayState,
        alarm: ackSummary.alarm,
      });
      assert.equal(ackPres.tier, 0);
      assert.equal(ackPres.mode, 'HIGH_ACKED_UNSAFE');
      assert.equal(ackPres.isBlinking, false);
      assert.equal(ackPres.showAckForm, false);
      assert.equal(ackPres.tone, 'ack');
      assert.equal(ackPres.bellState, 'acked');
    } else {
      assert.equal(ackSummary.alarmPinned, false, `ACTIVE_ACK ${sev} must drop out of Tier 0`);
      assert.equal(ackSummary.alarmDisplayState, 'NORMAL');
      assert.equal(ackSummary.alarm, null);

      // Verify raw-alarm fallback in cardDomain also honors Option A for medium/low ACTIVE_ACK
      const rawFallbackPres = resolveCardAlarmPresentation({
        tag: 'TAG_A',
        quality: 'GOOD',
        pinned: true,
        alarm: { state: 'ACTIVE_ACK', severity: sev, activeCount: 1, unackCount: 0 },
      });
      assert.equal(rawFallbackPres.tier, 1, 'Favorite medium/low ACTIVE_ACK drops to Tier 1 Favorite');
      assert.equal(rawFallbackPres.mode, 'NORMAL');
      assert.equal(rawFallbackPres.isBlinking, false);
      assert.equal(rawFallbackPres.showAckForm, false);
    }

    // SHELVED & CLEARED -> NEVER pinned for any severity
    for (const st of ['SHELVED', 'CLEARED']) {
      const inactiveSummary = resolveTagAlarmSummary([
        { id: `ev-${st}-${sev}`, state: st, severity: sev, raisedAtMs: 1000 },
      ]);
      assert.equal(inactiveSummary.alarmPinned, false, `${st} ${sev} must not pin`);
      assert.equal(inactiveSummary.alarmDisplayState, 'NORMAL');
      assert.equal(inactiveSummary.alarm, null);
    }
  }

  // Mixed events on same tag: unack medium + ack high -> TRIGGERED_UNACK takes precedence
  const mixed = resolveTagAlarmSummary([
    { id: 'ev-h-ack', state: 'ACTIVE_ACK', severity: 'high', raisedAtMs: 1000 },
    { id: 'ev-m-unack', state: 'ACTIVE_UNACK', severity: 'medium', raisedAtMs: 2000 },
  ]);
  assert.equal(mixed.alarmPinned, true);
  assert.equal(mixed.alarmDisplayState, 'TRIGGERED_UNACK');
  assert.equal(mixed.alarm.eventId, 'ev-m-unack');
  assert.equal(mixed.alarm.activeCount, 2);
  assert.equal(mixed.alarm.unackCount, 1);

  // buildTagAlarmIndex & buildTagScaleMetaIndex
  const alarmIdx = buildTagAlarmIndex([
    { id: '1', tagName: 'T_CRIT', state: 'ACTIVE_UNACK', severity: 'critical', raisedAtMs: 100 },
    { id: '2', tagName: 'T_HIGH_ACK', state: 'ACTIVE_ACK', severity: 'high', raisedAtMs: 100 },
    { id: '3', tagName: 'T_MED_ACK', state: 'ACTIVE_ACK', severity: 'medium', raisedAtMs: 100 },
  ]);
  assert.equal(alarmIdx.pinnedAlarmCount, 2);
  assert.equal(alarmIdx.unackTagCount, 1);

  const scaleIdx = buildTagScaleMetaIndex([
    { tagName: 'LIT-502', enabled: true, operator: '>', threshold: 90, severity: 'high' },
    { tagName: 'LIT-502', enabled: true, operator: '>=', threshold: 80, severity: 'medium' },
    { tagName: 'LIT-502', enabled: true, operator: '<', threshold: 10, severity: 'critical' },
    { tagName: 'LIT-502', enabled: true, operator: '<=', threshold: 20, severity: 'low' },
    { tagName: 'LIT-502', enabled: false, operator: '>', threshold: 99, severity: 'critical' },
    { tagName: 'BOOL_TAG', enabled: true, operator: '==', threshold: true, severity: 'high' },
  ]);
  assert.deepEqual(scaleIdx.get('LIT-502'), {
    highWarn: 80,
    highCrit: 90,
    lowWarn: 20,
    lowCrit: 10,
  });
  assert.equal(scaleIdx.has('BOOL_TAG'), false);
});

await runTest('A2: 300-tag sorting & pagination (Tier 0 Alarms > Tier 1 Favorites > Tier 2 Normal + Option A)', () => {
  const rawTags = [];
  for (let i = 1; i <= 300; i++) {
    rawTags.push({
      mappingId: `m_${i}`,
      tag: `TAG_${String(i).padStart(3, '0')}`,
      deviceId: 'dev-1',
      deviceName: 'PLC-1',
      protocol: 'modbus-tcp',
      dataType: 'float32',
      unit: '%',
      access: 'read',
      value: 50,
      quality: 'GOOD',
      timestampMs: 1700000000000,
    });
  }

  // Favorites: TAG_250, TAG_260, TAG_270 (TAG_270 also has Medium ACTIVE_ACK), TAG_280 (High ACTIVE_ACK)
  const pinnedSet = new Set(['TAG_250', 'TAG_260', 'TAG_270', 'TAG_280']);

  const alarmIndex = buildTagAlarmIndex([
    { id: 'e1', tagName: 'TAG_299', state: 'ACTIVE_UNACK', severity: 'low', raisedAtMs: 5000 },
    { id: 'e2', tagName: 'TAG_295', state: 'ACTIVE_UNACK', severity: 'medium', raisedAtMs: 5000 },
    { id: 'e3', tagName: 'TAG_290', state: 'ACTIVE_UNACK', severity: 'high', raisedAtMs: 4000 },
    { id: 'e4', tagName: 'TAG_285', state: 'ACTIVE_UNACK', severity: 'critical', raisedAtMs: 3000 },
    { id: 'e5', tagName: 'TAG_280', state: 'ACTIVE_ACK', severity: 'high', raisedAtMs: 6000 },
    { id: 'e6', tagName: 'TAG_275', state: 'ACTIVE_ACK', severity: 'critical', raisedAtMs: 6000 },
    // Medium & Low ACTIVE_ACK must NOT stay in Tier 0!
    { id: 'e7', tagName: 'TAG_270', state: 'ACTIVE_ACK', severity: 'medium', raisedAtMs: 7000 },
    { id: 'e8', tagName: 'TAG_265', state: 'ACTIVE_ACK', severity: 'low', raisedAtMs: 7000 },
  ]);

  const page1 = filterAndPaginateTags(rawTags, {
    devices: [{ id: 'dev-1', state: 'connected' }],
    pinnedSet,
    alarmIndex,
    page: 1,
    limit: 24,
  });

  assert.equal(page1.total, 300);
  assert.equal(page1.totalPages, 13);
  assert.equal(page1.page, 1);
  assert.equal(page1.items.length, 24);
  assert.equal(page1.startIndex, 1);
  assert.equal(page1.endIndex, 24);

  // Expected exact Tier 0 order (6 pinned alarms):
  // 0: TAG_285 (critical, TRIGGERED_UNACK)
  // 1: TAG_275 (critical, HIGH_ACKED_UNSAFE)
  // 2: TAG_290 (high, TRIGGERED_UNACK)
  // 3: TAG_280 (high, HIGH_ACKED_UNSAFE)
  // 4: TAG_295 (medium, TRIGGERED_UNACK)
  // 5: TAG_299 (low, TRIGGERED_UNACK)
  const expectedTier0 = ['TAG_285', 'TAG_275', 'TAG_290', 'TAG_280', 'TAG_295', 'TAG_299'];
  assert.deepEqual(
    page1.items.slice(0, 6).map((x) => x.tag),
    expectedTier0,
    'Tier 0 alarms must sort by severity rank then unack-before-acked'
  );
  for (let i = 0; i < 6; i++) {
    assert.equal(page1.items[i].alarmTier, 0);
  }
  assert.equal(page1.items[1].alarmDisplayState, 'HIGH_ACKED_UNSAFE');
  assert.equal(page1.items[3].alarmDisplayState, 'HIGH_ACKED_UNSAFE');

  // Expected exact Tier 1 Favorites order (TAG_280 is in Tier 0, so remaining 3 favorites: TAG_250, TAG_260, TAG_270):
  // Note TAG_270 had Medium ACTIVE_ACK and dropped right back to Tier 1 Favorite!
  assert.deepEqual(
    page1.items.slice(6, 9).map((x) => x.tag),
    ['TAG_250', 'TAG_260', 'TAG_270']
  );
  for (let i = 6; i < 9; i++) {
    assert.equal(page1.items[i].alarmTier, 1);
    assert.equal(page1.items[i].pinned, true);
    assert.equal(page1.items[i].alarmDisplayState, 'NORMAL');
  }

  // Tier 2 Normal starts at index 9 with TAG_001
  assert.equal(page1.items[9].alarmTier, 2);
  assert.equal(page1.items[9].tag, 'TAG_001');

  // Verify TAG_265 (Low ACTIVE_ACK, non-favorite) dropped to Tier 2 Normal
  const lowAckLookup = filterAndPaginateTags(rawTags, {
    devices: [{ id: 'dev-1', state: 'connected' }],
    pinnedSet,
    alarmIndex,
    q: 'TAG_265',
  });
  assert.equal(lowAckLookup.total, 1);
  assert.equal(lowAckLookup.items[0].alarmTier, 2);
  assert.equal(lowAckLookup.items[0].alarmDisplayState, 'NORMAL');
  assert.equal(lowAckLookup.items[0].alarm, null);

  // Verify page 13 (last page) has 12 items (300 - 12*24 = 12) and overflow page clamps to 13
  const page13 = filterAndPaginateTags(rawTags, { pinnedSet, alarmIndex, page: 13, limit: 24 });
  assert.equal(page13.page, 13);
  assert.equal(page13.items.length, 12);
  assert.equal(page13.startIndex, 289);
  assert.equal(page13.endIndex, 300);

  const pageOverflow = filterAndPaginateTags(rawTags, { pinnedSet, alarmIndex, page: 99, limit: 24 });
  assert.equal(pageOverflow.page, 13);
  assert.equal(pageOverflow.items.length, 12);

  // Verify alarmFilter='active', 'unack', 'high'
  const activeOnly = filterAndPaginateTags(rawTags, { pinnedSet, alarmIndex, alarmFilter: 'active', limit: 50 });
  assert.equal(activeOnly.total, 6);
  const unackOnly = filterAndPaginateTags(rawTags, { pinnedSet, alarmIndex, alarmFilter: 'unack', limit: 50 });
  assert.equal(unackOnly.total, 4);
  const highOnly = filterAndPaginateTags(rawTags, { pinnedSet, alarmIndex, alarmFilter: 'high', limit: 50 });
  assert.equal(highOnly.total, 4); // 2 critical + 2 high
});

await runTest('A3: Level tag detection vs non-level tags & ISA-101 zoneTone + scale markers', () => {
  // Level tags
  assert.equal(classifyTagKind({ tag: 'LIT-502_SURGE_TANK', unit: '%', dataType: 'float32', value: 65 }), 'level');
  assert.equal(classifyTagKind({ tag: 'TANK_LEVEL', unit: 'm', dataType: 'float32', value: 3.4 }), 'level');
  assert.equal(classifyTagKind({ tag: 'SURGE_VESSEL_01', unit: '%', dataType: 'float32', value: 48 }), 'level');
  assert.equal(classifyTagKind({ tag: 'SUMP_BASIN_01', unit: 'mm', dataType: 'float32', value: 850 }), 'level');

  // Non-level tags (including % non-level like valve position, speed, humidity, load)
  assert.equal(classifyTagKind({ tag: 'XV_101_VALVE_OPEN', unit: '%', dataType: 'float32', value: 75 }), 'valve');
  assert.equal(classifyTagKind({ tag: 'PUMP_SPEED_PCT', unit: '%', dataType: 'float32', value: 80 }), 'generic');
  assert.equal(classifyTagKind({ tag: 'PIT-101_DISCHARGE_PRESS', unit: 'bar', dataType: 'float32', value: 6.2 }), 'pressure');
  assert.equal(classifyTagKind({ tag: 'TANK_01_TEMP', unit: '°C', dataType: 'float32', value: 42 }), 'temperature');
  assert.equal(classifyTagKind({ tag: 'KWT-401_MAIN_POWER', unit: 'kW', dataType: 'float32', value: 450 }), 'power');
  assert.equal(classifyTagKind({ tag: 'VIT-301_BEARING_VIB', unit: 'mm/s', dataType: 'float32', value: 2.3 }), 'vibration');
  assert.equal(classifyTagKind({ tag: 'PUMP_RUN_CMD', unit: '', dataType: 'boolean', value: true }), 'boolean');

  // computeLevelScale returns null for non-level tags
  assert.equal(computeLevelScale({ tag: 'PIT-101_DISCHARGE_PRESS', unit: 'bar', value: 6.2, quality: 'GOOD' }), null);
  assert.equal(computeLevelScale({ tag: 'XV_101_VALVE_OPEN', unit: '%', value: 75, quality: 'GOOD' }), null);
  assert.equal(computeLevelScale({ tag: 'TANK_01_TEMP', unit: '°C', value: 42, quality: 'GOOD' }), null);
  assert.equal(computeLevelScale({ tag: 'KWT-401_MAIN_POWER', unit: 'kW', value: 450, quality: 'GOOD' }), null);

  // Scale markers & zoneTone for LIT-502_SURGE_TANK with thresholds
  const baseLevel = {
    tag: 'LIT-502_SURGE_TANK',
    unit: '%',
    dataType: 'float32',
    quality: 'GOOD',
    scaleMeta: { min: 0, max: 100, highCrit: 90, highWarn: 80, lowWarn: 20, lowCrit: 10 },
  };
  const okScale = computeLevelScale({ ...baseLevel, value: 55 });
  assert.ok(okScale);
  assert.equal(okScale.min, 0);
  assert.equal(okScale.max, 100);
  assert.equal(okScale.percent, 55);
  assert.equal(okScale.zoneTone, 'ok');
  assert.deepEqual(okScale.ticks, [100, 75, 50, 25, 0]);
  assert.deepEqual(okScale.markers, {
    highCritPct: 90,
    highWarnPct: 80,
    lowWarnPct: 20,
    lowCritPct: 10,
  });

  assert.equal(computeLevelScale({ ...baseLevel, value: 84 }).zoneTone, 'warn');
  assert.equal(computeLevelScale({ ...baseLevel, value: 93 }).zoneTone, 'crit');
  assert.equal(computeLevelScale({ ...baseLevel, value: 15 }).zoneTone, 'warn');
  assert.equal(computeLevelScale({ ...baseLevel, value: 8 }).zoneTone, 'crit');
  assert.equal(computeLevelScale({ ...baseLevel, value: 55, quality: 'DISCONNECTED' }).zoneTone, 'offline');
  assert.equal(computeLevelScale({ ...baseLevel, value: null, quality: 'GOOD' }).zoneTone, 'offline');

  // Fallback % ISA-101 bands without alarm thresholds
  assert.equal(computeLevelScale({ tag: 'TANK_LEVEL', unit: '%', value: 92, quality: 'GOOD' }).zoneTone, 'crit');
  assert.equal(computeLevelScale({ tag: 'TANK_LEVEL', unit: '%', value: 82, quality: 'GOOD' }).zoneTone, 'warn');
  assert.equal(computeLevelScale({ tag: 'TANK_LEVEL', unit: '%', value: 50, quality: 'GOOD' }).zoneTone, 'ok');

  // Active alarm overrides zoneTone directly
  const alarmedScale = computeLevelScale({
    tag: 'TANK_LEVEL',
    unit: '%',
    value: 50,
    quality: 'GOOD',
    alarmDisplayState: 'TRIGGERED_UNACK',
    alarm: { state: 'ACTIVE_UNACK', severity: 'low' },
  });
  assert.equal(alarmedScale.zoneTone, 'low');
});

await runTest('A4: Sparkline ring-buffer merge & SVG geometry (0, 1, flat, rising, falling)', () => {
  // mergeSparklineSeries
  assert.deepEqual(mergeSparklineSeries([], [], 42, 'GOOD', 24), [42]);
  assert.deepEqual(mergeSparklineSeries([10, 20], [], 30, 'GOOD', 24), [10, 20, 30]);
  assert.deepEqual(mergeSparklineSeries([10, 20], [], 30, 'DISCONNECTED', 24), [10, 20]);
  assert.deepEqual(mergeSparklineSeries([10], [10, 15, 20, 25], 25, 'GOOD', 24), [10, 15, 20, 25]);
  // Bound maxPoints
  const many = Array.from({ length: 30 }, (_, i) => i + 1);
  const bounded = mergeSparklineSeries([], many, 31, 'GOOD', 24);
  assert.equal(bounded.length, 24);
  assert.equal(bounded[0], 8);
  assert.equal(bounded[23], 31);

  // buildSparklineGeometry: 0 points
  const g0 = buildSparklineGeometry([]);
  assert.equal(g0.hasData, false);
  assert.equal(g0.linePoints, '');
  assert.equal(g0.direction, 'flat');
  assert.equal(g0.min, null);
  assert.equal(g0.max, null);

  // 1 point -> horizontal midline
  const g1 = buildSparklineGeometry([42], 160, 28, 2);
  assert.equal(g1.hasData, true);
  assert.equal(g1.direction, 'flat');
  assert.equal(g1.min, 42);
  assert.equal(g1.max, 42);
  assert.equal(g1.linePoints, '2,14 158,14');
  assert.equal(g1.lastX, 158);
  assert.equal(g1.lastY, 14);

  // Flat multi-point
  const gFlat = buildSparklineGeometry([50, 50, 50, 50], 160, 28, 2);
  assert.equal(gFlat.hasData, true);
  assert.equal(gFlat.direction, 'flat');
  assert.equal(gFlat.min, 50);
  assert.equal(gFlat.max, 50);
  assert.equal(gFlat.lastY, 14);

  // Rising points (SVG y decreases as value rises)
  const gUp = buildSparklineGeometry([10, 20, 30, 40], 160, 28, 2);
  assert.equal(gUp.hasData, true);
  assert.equal(gUp.direction, 'up');
  assert.equal(gUp.min, 10);
  assert.equal(gUp.max, 40);
  assert.equal(gUp.lastY, 2); // top of chart
  assert.ok(gUp.linePoints.startsWith('2,26 '));

  // Falling points (SVG y increases as value falls)
  const gDown = buildSparklineGeometry([40, 30, 20, 10], 160, 28, 2);
  assert.equal(gDown.hasData, true);
  assert.equal(gDown.direction, 'down');
  assert.equal(gDown.min, 10);
  assert.equal(gDown.max, 40);
  assert.equal(gDown.lastY, 26); // bottom of chart
  assert.ok(gDown.linePoints.startsWith('2,2 '));
});

await runTest('A5: Ack comment validation & formatters', () => {
  assert.equal(validateAckComment('').ok, false);
  assert.equal(validateAckComment('    \t\n  ').ok, false);
  assert.equal(validateAckComment(null).ok, false);
  assert.equal(validateAckComment(undefined).ok, false);

  const valid = validateAckComment('  Checked tank gauge locally — pump ramping down  ');
  assert.equal(valid.ok, true);
  assert.equal(valid.comment, 'Checked tank gauge locally — pump ramping down');
  assert.equal(valid.error, '');

  const exact500 = validateAckComment('A'.repeat(500));
  assert.equal(exact500.ok, true);
  assert.equal(exact500.comment.length, 500);

  const over500 = validateAckComment('A'.repeat(501));
  assert.equal(over500.ok, false);
  assert.ok(over500.error.includes('500'));

  // Value & timestamp formatters
  assert.equal(formatTagValue(null), '—');
  assert.equal(formatTagValue(true, 'boolean'), 'TRUE');
  assert.equal(formatTagValue(false, 'boolean'), 'FALSE');
  assert.equal(formatTagValue(12.34567, 'float32'), '12.3457');
  assert.equal(formatTimestamp24h(null), '—');
  assert.match(formatTimestamp24h(1700000000000), /^\d{2}:\d{2}:\d{2}$/);
});

await runTest('A6: Pagination model (1, 5, and 13 pages)', () => {
  const m1 = buildPaginationModel(1, 1);
  assert.deepEqual(m1, [{ type: 'page', page: 1, active: true }]);

  const m5 = buildPaginationModel(3, 5);
  assert.equal(m5.length, 5);
  assert.deepEqual(
    m5.map((x) => (x.type === 'page' ? (x.active ? `[${x.page}]` : String(x.page)) : '...')),
    ['1', '2', '[3]', '4', '5']
  );

  const m13Start = buildPaginationModel(1, 13);
  assert.deepEqual(
    m13Start.map((x) => (x.type === 'page' ? (x.active ? `[${x.page}]` : String(x.page)) : '...')),
    ['[1]', '2', '3', '4', '...', '13']
  );

  const m13Mid = buildPaginationModel(7, 13);
  assert.deepEqual(
    m13Mid.map((x) => (x.type === 'page' ? (x.active ? `[${x.page}]` : String(x.page)) : '...')),
    ['1', '...', '6', '[7]', '8', '...', '13']
  );

  const m13End = buildPaginationModel(13, 13);
  assert.deepEqual(
    m13End.map((x) => (x.type === 'page' ? (x.active ? `[${x.page}]` : String(x.page)) : '...')),
    ['1', '...', '10', '11', '12', '[13]']
  );
});

// ===========================================================================
// SUITE B — Strict Clean-Layer & Packaging Hygiene Static Audit
// ===========================================================================
console.log('\n--- Suite B: Strict Clean-Layer & Packaging Hygiene Static Audit ---');

const RTO_DIR = path.join(ROOT, 'modules', 'real-time-overview');
const ALL_RTO_FILES = walkFiles(RTO_DIR);

await runTest('B1: Zero cross-module imports across ALL files in modules/real-time-overview/', () => {
  assert.ok(ALL_RTO_FILES.length >= 10, `Expected >= 10 files in modules/real-time-overview/, found ${ALL_RTO_FILES.length}`);

  const forbiddenModules = [
    'alarms',
    'historian',
    'trends',
    'reports',
    'event-log',
    'tag-list',
    'scheduler',
    'rbac-admin',
    'feature-builder',
    'ask-ai',
    'redundancy',
  ];

  const violations = [];
  for (const absFile of ALL_RTO_FILES) {
    if (!absFile.endsWith('.js') && !absFile.endsWith('.mjs')) continue;
    const rel = path.relative(ROOT, absFile).replace(/\\/g, '/');
    const src = readFileSync(absFile, 'utf8');

    const staticSpecs = extractStaticImports(src);
    const dynSpecs = extractDynamicImports(src);
    assert.equal(hasRequireCall(src), false, `${rel} must not use require()`);

    for (const spec of [...staticSpecs, ...dynSpecs]) {
      const cleanSpec = spec.replace(/^['"]|['"]$/g, '');
      if (cleanSpec.includes('/js/store.js') || cleanSpec.endsWith('store.js')) {
        violations.push(`${rel} imports forbidden global store "${cleanSpec}"`);
      }
      for (const otherMod of forbiddenModules) {
        const re = new RegExp(`(^|[/\\\\])${otherMod}([/\\\\]|$)`);
        if (re.test(cleanSpec)) {
          violations.push(`${rel} has cross-module import "${cleanSpec}" (references "${otherMod}")`);
        }
      }
    }
  }

  assert.deepEqual(violations, [], `Cross-module isolation violated:\n${violations.join('\n')}`);
});

await runTest('B2: Pure domain files (domain.mjs & domain/cardDomain.js) have ZERO I/O, DOM, timer, or Node imports', () => {
  const pureFiles = [
    'modules/real-time-overview/domain.mjs',
    'modules/real-time-overview/domain/cardDomain.js',
  ];

  const forbiddenGlobals = [
    'window',
    'document',
    'fetch',
    'EventSource',
    'localStorage',
    'sessionStorage',
    'setInterval',
    'setTimeout',
    'clearInterval',
    'clearTimeout',
    'HTMLElement',
    'CustomEvent',
  ];

  const forbiddenStrings = ['node:fs', 'node:sqlite', 'node:http', 'node:https', 'node:child_process'];

  for (const rel of pureFiles) {
    const abs = path.join(ROOT, rel);
    assert.ok(existsSync(abs), `Missing pure domain file: ${rel}`);
    const src = readFileSync(abs, 'utf8');
    const code = stripComments(src);

    assert.deepEqual(extractStaticImports(src), [], `${rel} must have ZERO static imports`);
    assert.deepEqual(extractDynamicImports(src), [], `${rel} must have ZERO dynamic imports`);
    assert.equal(hasRequireCall(src), false, `${rel} must not call require()`);

    for (const token of forbiddenGlobals) {
      const re = new RegExp(`\\b${token}\\b`);
      assert.equal(re.test(code), false, `${rel} must not reference "${token}"`);
    }
    for (const str of forbiddenStrings) {
      assert.equal(code.includes(str), false, `${rel} must not reference "${str}"`);
    }
  }
});

await runTest('B3: Browser import graph from ui.js resolves on disk and uses ONLY .js (zero .mjs, zero .json)', () => {
  const visited = new Set();
  const entryAbs = path.join(RTO_DIR, 'ui.js');
  assert.ok(existsSync(entryAbs), 'modules/real-time-overview/ui.js must exist');

  const queue = [entryAbs];
  while (queue.length > 0) {
    const currentAbs = queue.shift();
    if (visited.has(currentAbs)) continue;
    visited.add(currentAbs);

    const relCurrent = path.relative(ROOT, currentAbs).replace(/\\/g, '/');
    assert.ok(currentAbs.endsWith('.js'), `Browser module must end with .js: ${relCurrent}`);
    assert.ok(!currentAbs.endsWith('.mjs'), `Browser module must NEVER end with .mjs: ${relCurrent}`);
    assert.ok(!currentAbs.endsWith('.json'), `Browser module must NEVER fetch/import .json: ${relCurrent}`);

    const src = readFileSync(currentAbs, 'utf8');
    assert.deepEqual(extractDynamicImports(src), [], `${relCurrent} must have zero dynamic imports`);
    assert.equal(hasRequireCall(src), false, `${relCurrent} must not call require()`);

    const specs = extractStaticImports(src);
    for (const spec of specs) {
      assert.ok(!spec.startsWith('node:'), `${relCurrent} must not import Node built-in "${spec}"`);
      assert.ok(spec.startsWith('.'), `${relCurrent} must use relative browser ESM import, got "${spec}"`);
      assert.ok(spec.endsWith('.js'), `${relCurrent} import "${spec}" must end with .js`);
      assert.ok(!spec.endsWith('.mjs') && !spec.endsWith('.json'), `${relCurrent} must not import .mjs/.json: "${spec}"`);

      const resolved = path.resolve(path.dirname(currentAbs), spec);
      assert.ok(existsSync(resolved), `${relCurrent} import "${spec}" did not resolve on disk (${resolved})`);
      queue.push(resolved);
    }
  }

  // Ensure all 6 browser UI files are reachable in the ui.js graph
  const visitedRel = new Set([...visited].map((p) => path.relative(ROOT, p).replace(/\\/g, '/')));
  const expectedBrowserFiles = [
    'modules/real-time-overview/ui.js',
    'modules/real-time-overview/application/overviewController.js',
    'modules/real-time-overview/infrastructure/overviewApi.js',
    'modules/real-time-overview/domain/cardDomain.js',
    'modules/real-time-overview/presentation/cardRenderer.js',
    'modules/real-time-overview/presentation/cardStyles.js',
  ];
  for (const exp of expectedBrowserFiles) {
    assert.ok(visitedRel.has(exp), `Expected ${exp} in ui.js browser import graph`);
  }
});

const FORBIDDEN_REMOVED_UI_TOKENS = [
  'data-rto-rate',
  'data-rto-refresh',
  'data-rto-export',
  'Export Live CSV',
  'Writable Tags',
  'Connected Field Devices',
  'data-rto-dev-body',
  'data-rto-proto-filter',
  'All Protocols',
];

function assertStreamlinedOverviewUi({ cardRendererSrc, uiSrc, cardStylesSrc, contextLabel }) {
  for (const token of FORBIDDEN_REMOVED_UI_TOKENS) {
    assert.equal(
      cardRendererSrc.includes(token),
      false,
      `[${contextLabel}] presentation/cardRenderer.js must NOT contain removed UI control/markup "${token}"`
    );
    assert.equal(
      uiSrc.includes(token),
      false,
      `[${contextLabel}] ui.js must NOT contain removed UI control/markup "${token}"`
    );
  }

  // Verify 3-column .rto-kpi-grid and auto-live [data-rto-live-chip] (LIVE) ARE present
  assert.ok(
    cardRendererSrc.includes('class="rto-kpi-grid"'),
    `[${contextLabel}] presentation/cardRenderer.js must render .rto-kpi-grid`
  );
  assert.ok(
    cardRendererSrc.includes('data-rto-live-chip'),
    `[${contextLabel}] presentation/cardRenderer.js must render [data-rto-live-chip]`
  );
  assert.ok(
    />\s*LIVE\s*</.test(cardRendererSrc) || cardRendererSrc.includes('</span>LIVE'),
    `[${contextLabel}] presentation/cardRenderer.js must render LIVE indicator text inside [data-rto-live-chip]`
  );

  // Verify exactly 3 KPI cards in both initial shell and live KPI update block
  const kpiBlockMatch = cardRendererSrc.match(/<div class="rto-kpi-grid" data-rto-kpis>([\s\S]*?)<\/div>\s*<section class="panel">/);
  assert.ok(kpiBlockMatch, `[${contextLabel}] Expected initial .rto-kpi-grid markup block`);
  const initialKpiCardCount = (kpiBlockMatch[1].match(/class="kpi-card"/g) || []).length;
  assert.equal(initialKpiCardCount, 3, `[${contextLabel}] Expected exactly 3 KPI cards in initial .rto-kpi-grid, found ${initialKpiCardCount}`);

  if (typeof cardStylesSrc === 'string') {
    assert.match(
      cardStylesSrc,
      /\.rto-kpi-grid\s*\{[^}]*grid-template-columns\s*:\s*repeat\(\s*3\s*,\s*minmax\(\s*0\s*,\s*1fr\s*\)\s*\)/,
      `[${contextLabel}] presentation/cardStyles.js must define 3-column .rto-kpi-grid`
    );
  }
}

async function openSseReader(url, headers = {}) {
  const abortCtrl = new AbortController();
  const res = await fetch(url, {
    method: 'GET',
    headers: {
      ...headers,
      Accept: 'text/event-stream',
    },
    signal: abortCtrl.signal,
  });

  const ct = String(res.headers.get('content-type') || '').toLowerCase();
  const reader = res.body?.getReader ? res.body.getReader() : null;
  const decoder = new TextDecoder();
  let buffer = '';
  const queue = [];

  function drainBuffer() {
    const normalized = buffer.replace(/\r\n/g, '\n');
    const parts = normalized.split('\n\n');
    buffer = parts.pop() || '';
    for (const rawBlock of parts) {
      const lines = rawBlock.split('\n').filter((l) => l.length > 0 && !l.startsWith(':'));
      if (lines.length === 0) continue;
      let eventName = 'message';
      const dataLines = [];
      for (const line of lines) {
        if (line.startsWith('event:')) {
          eventName = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trim());
        }
      }
      const rawData = dataLines.join('\n');
      let parsedData = rawData;
      try {
        parsedData = JSON.parse(rawData);
      } catch {
        // Keep raw string if not JSON
      }
      queue.push({ event: eventName, data: parsedData, rawData });
    }
  }

  async function nextEvent(timeoutMs = 5000) {
    if (queue.length > 0) return queue.shift();
    if (!reader) throw new Error('SSE response has no readable body stream');

    const deadline = Date.now() + timeoutMs;
    while (queue.length === 0) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error(`Timed out after ${timeoutMs}ms waiting for SSE event`);
      }
      let timer = null;
      const chunk = await Promise.race([
        reader.read(),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(`Timed out after ${timeoutMs}ms waiting for SSE chunk`)), remaining);
        }),
      ]).finally(() => {
        if (timer) clearTimeout(timer);
      });

      if (chunk.done) {
        drainBuffer();
        if (queue.length > 0) return queue.shift();
        throw new Error('SSE stream ended before expected event arrived');
      }
      buffer += decoder.decode(chunk.value, { stream: true });
      drainBuffer();
    }
    return queue.shift();
  }

  async function close() {
    try {
      abortCtrl.abort();
    } catch {
      // Ignore abort errors
    }
    if (reader) {
      try {
        await reader.cancel();
      } catch {
        // Ignore cancel errors after abort
      }
    }
  }

  return { status: res.status, contentType: ct, nextEvent, close };
}

await runTest('B4: Hardened .exe bundlePolicy passes on EVERY file in modules/real-time-overview/', () => {
  for (const absFile of ALL_RTO_FILES) {
    const rel = path.relative(ROOT, absFile).replace(/\\/g, '/');
    const normalized = validateBundleRelativePath(rel);
    assert.equal(normalized, rel);
    const buf = readFileSync(absFile);
    assertNoEmbeddedPrivateKeyContent(rel, buf);
  }
});

await runTest('B5: Amendment v2 UI Streamlining Audit (4 marked boxes removed, 3-col KPI grid & auto-live LIVE chip present)', () => {
  const cardRendererSrc = readFileSync(path.join(RTO_DIR, 'presentation', 'cardRenderer.js'), 'utf8');
  const uiSrc = readFileSync(path.join(RTO_DIR, 'ui.js'), 'utf8');
  const cardStylesSrc = readFileSync(path.join(RTO_DIR, 'presentation', 'cardStyles.js'), 'utf8');

  assertStreamlinedOverviewUi({
    cardRendererSrc,
    uiSrc,
    cardStylesSrc,
    contextLabel: 'Suite B source tree',
  });
});

// ===========================================================================
// SUITE C — Full-Stack Live E2E (300 Tags + Alarms + Option A + Ack Sync)
// ===========================================================================
console.log('\n--- Suite C: Full-Stack Live E2E (300 Tags + Alarms + Option A + Ack Sync) ---');

await runTest('C1: 300-tag live pipeline, Tier 0/1/2 ordering, Ack comment enforcement, Option A persistence & clear, graceful degradation', async () => {
  mkdirSync(path.join(ROOT, 'data'), { recursive: true });
  const tmpDir = mkdtempSync(path.join(ROOT, 'data', '.tmp-rto-cards-c-'));
  const projectId = 'proj-rto-300-e2e';

  const runtimeDb = createRuntimeDb({ dataDir: tmpDir });
  let alarmsMod = null;
  let overviewMod = null;
  let overviewNoAlarms = null;
  let tagBus = null;

  try {
    const t0 = Date.now() - 10_000;
    const baseData = build300TagCatalogAndFrame({ projectId, tsMs: t0 });
    const getProjectComm = (pid) => (pid === projectId ? baseData.commConfig : { version: 1, devices: [], mappings: [] });
    const getProjectMeta = (pid) => ({ id: pid, name: 'Suite C 300-Tag Refinery' });

    tagBus = createTagBus({
      commManager: null,
      getProjectComm,
      pollMs: 60_000,
      runtimeProjectId: projectId,
    });

    // Wire modules Map DI identically to modules/_core/registry.mjs
    const modulesMap = new Map();
    alarmsMod = createAlarmsModule({
      runtimeDb,
      tagBus,
      getProjectComm,
      getProjectMeta,
      mode: 'builder',
      runtimeProjectId: projectId,
    });
    modulesMap.set('alarms', alarmsMod);

    overviewMod = createOverviewModule({
      runtimeDb,
      tagBus,
      getProjectComm,
      getProjectMeta,
      mode: 'builder',
      runtimeProjectId: projectId,
      modules: modulesMap,
    });
    modulesMap.set('real-time-overview', overviewMod);

    await alarmsMod.start();
    await overviewMod.start();

    // Mark favorites:
    // - TIT-201_REACTOR_TEMP (will trigger Medium alarm -> after Ack must drop back to Tier 1 Favorite)
    // - PIT-101_MAIN_PRESS (pure favorite)
    // - TANK_005_LEVEL (pure favorite)
    // Note: VIT-301_PUMP_VIB is NOT favorited -> after Ack must drop back to Tier 2 Normal!
    await overviewMod.setPin({ projectId, tagName: 'TIT-201_REACTOR_TEMP', pinned: true, actor: 'op-shift-a' });
    await overviewMod.setPin({ projectId, tagName: 'PIT-101_MAIN_PRESS', pinned: true, actor: 'op-shift-a' });
    await overviewMod.setPin({ projectId, tagName: 'TANK_005_LEVEL', pinned: true, actor: 'op-shift-a' });

    // Configure High, Medium, and Low alarm rules
    const createdRules = await alarmsMod.createRules(projectId, {
      bulk: [
        {
          name: 'Surge Tank High Level',
          tagName: 'LIT-502_SURGE_TANK',
          operator: '>',
          threshold: 90,
          severity: 'high',
          enabled: true,
          acknowledgeRequired: true,
        },
        {
          name: 'Surge Tank Warning Level',
          tagName: 'LIT-502_SURGE_TANK',
          operator: '>',
          threshold: 80,
          severity: 'medium',
          enabled: false, // disabled rule must not trigger or alter active test alarms
        },
        {
          name: 'Reactor Temp High Warning',
          tagName: 'TIT-201_REACTOR_TEMP',
          operator: '>',
          threshold: 85,
          severity: 'medium',
          enabled: true,
          acknowledgeRequired: true,
        },
        {
          name: 'Pump Vibration Advisory',
          tagName: 'VIT-301_PUMP_VIB',
          operator: '>',
          threshold: 7.5,
          severity: 'low',
          enabled: true,
          acknowledgeRequired: true,
        },
      ],
    }, { actor: 'eng-admin' });
    assert.equal(createdRules.count, 4, 'Expected 4 alarm rules created');

    // Feed 2 safe live frames first so sparklines build real multi-point history
    const frame1 = build300TagCatalogAndFrame({
      projectId,
      tsMs: t0,
      overrides: {
        'LIT-502_SURGE_TANK': 60,
        'TIT-201_REACTOR_TEMP': 70,
        'VIT-301_PUMP_VIB': 3.2,
      },
    }).frame;
    tagBus.ingestFrame(projectId, frame1);

    const frame2 = build300TagCatalogAndFrame({
      projectId,
      tsMs: t0 + 1000,
      overrides: {
        'LIT-502_SURGE_TANK': 78,
        'TIT-201_REACTOR_TEMP': 81,
        'VIT-301_PUMP_VIB': 5.8,
      },
    }).frame;
    tagBus.ingestFrame(projectId, frame2);

    // Frame 3: breach High (LIT-502=95), Medium (TIT-201=92), Low (VIT-301=9.4)
    const frame3 = build300TagCatalogAndFrame({
      projectId,
      tsMs: t0 + 2000,
      overrides: {
        'LIT-502_SURGE_TANK': 95,
        'TIT-201_REACTOR_TEMP': 92,
        'VIT-301_PUMP_VIB': 9.4,
      },
    }).frame;
    tagBus.ingestFrame(projectId, frame3);

    // 1. Inspect snapshot: High -> Medium -> Low at top (Tier 0, TRIGGERED_UNACK) ABOVE Favorites ABOVE Normal
    const snap1 = await overviewMod.getSnapshot(projectId, { limit: 24, page: 1 });
    assert.equal(snap1.ok, true);
    assert.equal(snap1.alarmsAvailable, true);
    assert.equal(snap1.alarmSummary.activeCount, 3);
    assert.equal(snap1.alarmSummary.unackCount, 3);
    assert.equal(snap1.alarmSummary.pinnedAlarmCount, 3);
    assert.equal(snap1.tags.total, 300);
    assert.equal(snap1.tags.totalPages, 13);
    assert.equal(snap1.tags.items.length, 24);

    const [tHigh, tMed, tLow] = snap1.tags.items.slice(0, 3);
    assert.equal(tHigh.tag, 'LIT-502_SURGE_TANK');
    assert.equal(tHigh.alarmTier, 0);
    assert.equal(tHigh.alarmDisplayState, 'TRIGGERED_UNACK');
    assert.equal(tHigh.alarm.severity, 'high');
    assert.ok(tHigh.sparkline.length >= 3, `Expected >=3 sparkline points, got ${tHigh.sparkline.length}`);
    assert.deepEqual(tHigh.sparkline.slice(-3), [60, 78, 95]);
    assert.equal(tHigh.scaleMeta.highCrit, 90);
    assert.equal(tHigh.scaleMeta.min, 0);
    assert.equal(tHigh.scaleMeta.max, 100);

    assert.equal(tMed.tag, 'TIT-201_REACTOR_TEMP');
    assert.equal(tMed.alarmTier, 0);
    assert.equal(tMed.alarmDisplayState, 'TRIGGERED_UNACK');
    assert.equal(tMed.alarm.severity, 'medium');
    assert.deepEqual(tMed.sparkline.slice(-3), [70, 81, 92]);
    assert.equal(tMed.scaleMeta.highWarn, 85);

    assert.equal(tLow.tag, 'VIT-301_PUMP_VIB');
    assert.equal(tLow.alarmTier, 0);
    assert.equal(tLow.alarmDisplayState, 'TRIGGERED_UNACK');
    assert.equal(tLow.alarm.severity, 'low');
    assert.deepEqual(tLow.sparkline.slice(-3), [3.2, 5.8, 9.4]);
    assert.equal(tLow.scaleMeta.highWarn, 7.5);

    // Remaining favorites immediately follow Tier 0 (PIT-101_MAIN_PRESS, TANK_005_LEVEL)
    assert.equal(snap1.tags.items[3].alarmTier, 1);
    assert.equal(snap1.tags.items[3].pinned, true);
    assert.equal(snap1.tags.items[4].alarmTier, 1);
    assert.equal(snap1.tags.items[4].pinned, true);
    // Tier 2 Normal follows Tier 1 Favorites
    assert.equal(snap1.tags.items[5].alarmTier, 2);
    assert.equal(snap1.tags.items[5].pinned, false);

    // 2. Empty/whitespace comment Ack MUST be rejected with COMMENT_REQUIRED
    await assert.rejects(
      () => alarmsMod.ackEvent(projectId, tLow.alarm.eventId, { actor: 'op-1', comment: '' }),
      (err) => err?.code === 'COMMENT_REQUIRED' && err?.status === 400
    );
    await assert.rejects(
      () => alarmsMod.ackEvent(projectId, tLow.alarm.eventId, { actor: 'op-1', comment: '   \t  ' }),
      (err) => err?.code === 'COMMENT_REQUIRED' && err?.status === 400
    );

    // 3. Ack Low & Medium alarms with valid audit comments -> BOTH immediately drop out of Tier 0!
    await alarmsMod.ackEvent(projectId, tLow.alarm.eventId, {
      actor: 'op-1',
      comment: 'Vibration logged for next scheduled bearing inspection',
    });
    await alarmsMod.ackEvent(projectId, tMed.alarm.eventId, {
      actor: 'op-1',
      comment: 'Cooling valve opened to 80%, monitoring reactor cooldown',
    });

    const snap2 = await overviewMod.getSnapshot(projectId, { limit: 24, page: 1 });
    assert.equal(snap2.alarmSummary.pinnedAlarmCount, 1, 'Only High alarm should remain pinned in Tier 0');
    assert.equal(snap2.alarmSummary.unackCount, 1);
    assert.equal(snap2.alarmSummary.ackCount, 2);

    // Index 0: High alarm still unack in Tier 0
    assert.equal(snap2.tags.items[0].tag, 'LIT-502_SURGE_TANK');
    assert.equal(snap2.tags.items[0].alarmTier, 0);
    assert.equal(snap2.tags.items[0].alarmDisplayState, 'TRIGGERED_UNACK');

    // Indices 1..3: Tier 1 Favorites MUST now include TIT-201_REACTOR_TEMP (dropped from Tier 0 to Favorite!)
    const favSlice = snap2.tags.items.slice(1, 4);
    assert.ok(favSlice.every((x) => x.alarmTier === 1 && x.pinned === true && x.alarmDisplayState === 'NORMAL'));
    assert.deepEqual(
      favSlice.map((x) => x.tag),
      ['PIT-101_MAIN_PRESS', 'TANK_005_LEVEL', 'TIT-201_REACTOR_TEMP']
    );

    // VIT-301_PUMP_VIB (non-favorite) dropped from Tier 0 to Tier 2 Normal
    const lowLookup = await overviewMod.getSnapshot(projectId, { q: 'VIT-301_PUMP_VIB', limit: 24, page: 1 });
    assert.equal(lowLookup.tags.total, 1);
    assert.equal(lowLookup.tags.items[0].alarmTier, 2);
    assert.equal(lowLookup.tags.items[0].alarmDisplayState, 'NORMAL');
    assert.equal(lowLookup.tags.items[0].alarm, null);

    // 4. Ack High alarm with valid audit comment -> MUST STAY in Tier 0 as HIGH_ACKED_UNSAFE!
    await alarmsMod.ackEvent(projectId, tHigh.alarm.eventId, {
      actor: 'op-lead',
      comment: 'Transfer pump started; holding surge tank card at top until level < 90%',
    });

    const snap3 = await overviewMod.getSnapshot(projectId, { limit: 24, page: 1 });
    assert.equal(snap3.alarmSummary.pinnedAlarmCount, 1, 'High Acked alarm must remain pinned in Tier 0');
    assert.equal(snap3.alarmSummary.unackCount, 0);
    assert.equal(snap3.alarmSummary.ackCount, 3);
    assert.equal(snap3.tags.items[0].tag, 'LIT-502_SURGE_TANK');
    assert.equal(snap3.tags.items[0].alarmTier, 0);
    assert.equal(snap3.tags.items[0].alarmDisplayState, 'HIGH_ACKED_UNSAFE');
    assert.equal(snap3.tags.items[0].alarm.state, 'ACTIVE_ACK');
    assert.equal(snap3.tags.items[0].alarm.ackBy, 'op-lead');
    assert.ok(snap3.tags.items[0].alarm.ackComment.includes('Transfer pump started'));

    // 5. Feed safe live frame for LIT-502_SURGE_TANK -> alarm clears & tag IMMEDIATELY leaves Tier 0!
    const frame4 = build300TagCatalogAndFrame({
      projectId,
      tsMs: t0 + 3000,
      overrides: {
        'LIT-502_SURGE_TANK': 58,
        'TIT-201_REACTOR_TEMP': 92,
        'VIT-301_PUMP_VIB': 9.4,
      },
    }).frame;
    tagBus.ingestFrame(projectId, frame4);

    const snap4 = await overviewMod.getSnapshot(projectId, { limit: 24, page: 1 });
    assert.equal(snap4.alarmSummary.pinnedAlarmCount, 0, 'Zero Tier 0 alarms once High alarm clears');
    assert.equal(snap4.tags.items[0].alarmTier, 1, 'Tier 1 Favorites should now be at very top');
    assert.equal(snap4.tags.items[0].pinned, true);

    const clearedHighLookup = await overviewMod.getSnapshot(projectId, { q: 'LIT-502_SURGE_TANK', limit: 24, page: 1 });
    assert.equal(clearedHighLookup.tags.total, 1);
    assert.equal(clearedHighLookup.tags.items[0].alarmTier, 2);
    assert.equal(clearedHighLookup.tags.items[0].alarmDisplayState, 'NORMAL');
    assert.equal(clearedHighLookup.tags.items[0].alarm, null);
    assert.equal(clearedHighLookup.tags.items[0].value, 58);

    // 6. Graceful degradation when alarms module is NOT installed in modules Map
    overviewNoAlarms = createOverviewModule({
      runtimeDb,
      tagBus,
      getProjectComm,
      getProjectMeta,
      mode: 'standalone',
      runtimeProjectId: projectId,
      modules: new Map(), // alarms intentionally absent
    });
    const degradedSnap = await overviewNoAlarms.getSnapshot(projectId, { limit: 24, page: 1 });
    assert.equal(degradedSnap.ok, true);
    assert.equal(degradedSnap.alarmsAvailable, false, 'alarmsAvailable must be false when alarms module is absent');
    assert.equal(degradedSnap.alarmSummary.activeCount, 0);
    assert.equal(degradedSnap.alarmSummary.pinnedAlarmCount, 0);
    assert.equal(degradedSnap.tags.total, 300);
    assert.equal(degradedSnap.tags.items.length, 24);
    assert.equal(degradedSnap.tags.items[0].alarmTier, 1, 'Favorites still sort above Normal without alarms module');
  } finally {
    await overviewNoAlarms?.stop?.();
    await overviewMod?.stop?.();
    await alarmsMod?.stop?.();
    tagBus?.stop?.();
    runtimeDb?.close?.();
    await safeRemoveDir(tmpDir);
  }
});

await runTest('C2: Amendment v2 Backend SSE Push (coalesced TELEMETRY_FRAME, immediate PIN_CHANGED, SHUTDOWN on stop)', async () => {
  mkdirSync(path.join(ROOT, 'data'), { recursive: true });
  const tmpDir = mkdtempSync(path.join(ROOT, 'data', '.tmp-rto-sse-c2-'));
  const projectId = 'proj-rto-sse-push';

  const runtimeDb = createRuntimeDb({ dataDir: tmpDir });
  let overviewMod = null;
  let tagBus = null;

  try {
    const t0 = Date.now() - 5000;
    const baseData = build300TagCatalogAndFrame({ projectId, tsMs: t0 });
    const getProjectComm = (pid) => (pid === projectId ? baseData.commConfig : { version: 1, devices: [], mappings: [] });
    const getProjectMeta = (pid) => ({ id: pid, name: 'Suite C2 SSE Push Plant' });

    tagBus = createTagBus({
      commManager: null,
      getProjectComm,
      pollMs: 60_000,
      runtimeProjectId: projectId,
    });

    overviewMod = createOverviewModule({
      runtimeDb,
      tagBus,
      getProjectComm,
      getProjectMeta,
      mode: 'builder',
      runtimeProjectId: projectId,
      modules: new Map(),
    });

    await overviewMod.start();

    assert.equal(typeof overviewMod.subscribe, 'function', 'overviewMod.subscribe must be exported');

    const received = [];
    const secondaryReceived = [];

    const unsubMain = overviewMod.subscribe(projectId, (evt) => {
      received.push(evt);
    });
    const unsubSecondary = overviewMod.subscribe(projectId, (evt) => {
      secondaryReceived.push(evt);
    });

    // Unsubscribe secondary listener before emitting frames (also verify idempotency)
    unsubSecondary();
    unsubSecondary();

    // 1. Emit 3 rapid tagBus frames within coalescing window -> must coalesce into 1 TELEMETRY_FRAME
    for (let i = 0; i < 3; i++) {
      const f = build300TagCatalogAndFrame({
        projectId,
        tsMs: t0 + (i + 1) * 1000,
        overrides: { 'LIT-502_SURGE_TANK': 50 + i },
      }).frame;
      tagBus.ingestFrame(projectId, f);
    }

    // Should not have flushed immediately before the 250ms coalesce window
    assert.equal(received.length, 0, 'Rapid frames should be coalesced rather than firing synchronously');

    // Wait past STREAM_COALESCE_MS (250ms)
    await sleep(400);

    assert.equal(received.length, 1, `Expected 1 coalesced TELEMETRY_FRAME event, got ${received.length}`);
    assert.equal(received[0].action, 'TELEMETRY_FRAME');
    assert.equal(received[0].projectId, projectId);
    assert.equal(typeof received[0].tsMs, 'number');
    assert.equal(secondaryReceived.length, 0, 'Unsubscribed listener must not receive events');

    // 2. setPin must deliver immediate PIN_CHANGED event (no 250ms delay)
    const countBeforePin = received.length;
    await overviewMod.setPin({
      projectId,
      tagName: 'PIT-101_MAIN_PRESS',
      pinned: true,
      actor: 'op-sse',
    });

    assert.equal(received.length, countBeforePin + 1, 'setPin must immediately emit PIN_CHANGED to subscriber');
    const pinEvt = received[received.length - 1];
    assert.equal(pinEvt.action, 'PIN_CHANGED');
    assert.equal(pinEvt.projectId, projectId);
    assert.equal(pinEvt.tagName, 'PIT-101_MAIN_PRESS');
    assert.equal(pinEvt.pinned, true);
    assert.equal(typeof pinEvt.tsMs, 'number');

    // 3. stop() must immediately emit SHUTDOWN to active subscribers
    const countBeforeStop = received.length;
    await overviewMod.stop();
    overviewMod = null;

    assert.equal(received.length, countBeforeStop + 1, 'stop() must immediately emit SHUTDOWN to active subscribers');
    const shutdownEvt = received[received.length - 1];
    assert.equal(shutdownEvt.action, 'SHUTDOWN');
    assert.equal(shutdownEvt.projectId, projectId);

    // Calling unsubMain after stop() should be safely idempotent
    unsubMain();
  } finally {
    await overviewMod?.stop?.();
    tagBus?.stop?.();
    runtimeDb?.close?.();
    await safeRemoveDir(tmpDir);
  }
});

// ===========================================================================
// SUITE D — ZIP Download Export + Run/Go Standalone Runtime + Hardened .exe Bundle Policy
// ===========================================================================
console.log('\n--- Suite D: ZIP Export + Standalone Runtime + Hardened .exe Bundle Policy ---');

await runTest('D1: Runnable ZIP packaging, Amendment v2 UI parity, standalone runtime boot, SSE push stream, .mjs protection & bundlePolicy gate', async () => {
  const projectId = 'rto-cards-zip-e2e';
  const commConfig = {
    version: 1,
    devices: [
      {
        id: 'dev-sim-1',
        name: 'Tank-Farm-PLC-01',
        protocol: 'modbus-tcp',
        host: '127.0.0.1',
        port: 59999,
        unitId: 1,
        pollMs: 1000,
        enabled: true,
      },
    ],
    mappings: [
      { id: 'm-lvl', deviceId: 'dev-sim-1', tag: 'LIT-502_SURGE_TANK', fc: 3, address: 0, type: 'uint16', unit: '%', access: 'read-write', writeEnabled: true, writeMin: 0, writeMax: 100, enabled: true },
      { id: 'm-prs', deviceId: 'dev-sim-1', tag: 'PIT-101_MAIN_PRESS', fc: 3, address: 1, type: 'uint16', unit: 'bar', access: 'read', enabled: true },
      { id: 'm-tmp', deviceId: 'dev-sim-1', tag: 'TIT-201_REACTOR_TEMP', fc: 3, address: 2, type: 'uint16', unit: '°C', access: 'read', enabled: true },
    ],
  };

  const zipResult = await buildRunnableProjectZip({
    projectRoot: ROOT,
    project: { id: projectId, name: 'RTO Cards Packaging Verification', type: 'industrial' },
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

  assert.ok(Buffer.isBuffer(zipResult.zipBuffer) && zipResult.zipBuffer.length > 0);

  const zipEntries = listZipEntries(zipResult.zipBuffer);
  const zipEntryNames = new Set(zipEntries.map((e) => e.name));

  const requiredRtoZipFiles = [
    'modules/real-time-overview/domain.mjs',
    'modules/real-time-overview/service.mjs',
    'modules/real-time-overview/http.mjs',
    'modules/real-time-overview/repository.mjs',
    'modules/real-time-overview/manifest.json',
    'modules/real-time-overview/ui.js',
    'modules/real-time-overview/domain/cardDomain.js',
    'modules/real-time-overview/infrastructure/overviewApi.js',
    'modules/real-time-overview/application/overviewController.js',
    'modules/real-time-overview/presentation/cardStyles.js',
    'modules/real-time-overview/presentation/cardRenderer.js',
  ];

  for (const requiredFile of requiredRtoZipFiles) {
    assert.ok(zipEntryNames.has(requiredFile), `Exported ZIP is missing required file: ${requiredFile}`);
  }

  mkdirSync(path.join(ROOT, 'data'), { recursive: true });
  const stageDir = mkdtempSync(path.join(ROOT, 'data', '.tmp-rto-cards-d-'));
  let child = null;
  let logs = '';

  try {
    extractZipBuffer(zipResult.zipBuffer, stageDir);

    // Verify assertSafeExportEntries + Hardened .exe bundlePolicy on EVERY extracted file (before linking node_modules)
    const extractedFiles = walkFiles(stageDir);
    assert.ok(extractedFiles.length >= 20, `Expected extracted runtime files, found ${extractedFiles.length}`);

    const reconstructedEntries = [];
    for (const absFile of extractedFiles) {
      const rel = path.relative(stageDir, absFile).replace(/\\/g, '/');
      validateBundleRelativePath(rel);
      const buf = readFileSync(absFile);
      assertNoEmbeddedPrivateKeyContent(rel, buf);
      reconstructedEntries.push({ name: rel, data: buf });
    }
    const projectJsonAbs = path.join(stageDir, 'config', 'project.json');
    const projectJsonText = existsSync(projectJsonAbs) ? readFileSync(projectJsonAbs, 'utf8') : '';
    assertSafeExportEntries(reconstructedEntries, projectJsonText);

    // Amendment v2 ZIP / Run-Go / Hardened .exe UI Parity Audit on extracted files
    const extractedCardRendererSrc = readFileSync(
      path.join(stageDir, 'modules', 'real-time-overview', 'presentation', 'cardRenderer.js'),
      'utf8'
    );
    const extractedUiSrc = readFileSync(
      path.join(stageDir, 'modules', 'real-time-overview', 'ui.js'),
      'utf8'
    );
    const extractedCardStylesSrc = readFileSync(
      path.join(stageDir, 'modules', 'real-time-overview', 'presentation', 'cardStyles.js'),
      'utf8'
    );
    assertStreamlinedOverviewUi({
      cardRendererSrc: extractedCardRendererSrc,
      uiSrc: extractedUiSrc,
      cardStylesSrc: extractedCardStylesSrc,
      contextLabel: 'Suite D ZIP-extracted standalone bundle',
    });

    // Link node_modules identically to Run/Go standalone-runner (gracefully falls back to parent ROOT/node_modules if symlink is restricted)
    const rootNodeModules = path.join(ROOT, 'node_modules');
    const stageNodeModules = path.join(stageDir, 'node_modules');
    if (existsSync(rootNodeModules) && !existsSync(stageNodeModules)) {
      try {
        symlinkSync(rootNodeModules, stageNodeModules, process.platform === 'win32' ? 'junction' : 'dir');
      } catch {
        // stageDir resides under ROOT/data, so Node ESM resolves ROOT/node_modules automatically
      }
    }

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

    // 1. /api/health returns 200
    const healthRes = await fetch(`${base}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.ok, true);

    // 2. HTTP 200 + javascript Content-Type for ui.js AND all 5 nested .js files
    const browserJsUrls = [
      '/modules/real-time-overview/ui.js',
      '/modules/real-time-overview/domain/cardDomain.js',
      '/modules/real-time-overview/infrastructure/overviewApi.js',
      '/modules/real-time-overview/application/overviewController.js',
      '/modules/real-time-overview/presentation/cardStyles.js',
      '/modules/real-time-overview/presentation/cardRenderer.js',
    ];
    for (const jsUrl of browserJsUrls) {
      const res = await fetch(`${base}${jsUrl}`);
      assert.equal(res.status, 200, `Expected HTTP 200 for ${jsUrl}, got ${res.status}`);
      const ct = String(res.headers.get('content-type') || '').toLowerCase();
      assert.ok(ct.includes('javascript'), `Expected javascript content-type for ${jsUrl}, got "${ct}"`);
      const bodyText = await res.text();
      assert.ok(bodyText.length > 50, `Expected non-empty JS body for ${jsUrl}`);
    }

    // 3. HTTP 403/404 for server-side .mjs files (must NEVER be served to browser!)
    for (const protectedUrl of [
      '/modules/real-time-overview/service.mjs',
      '/modules/real-time-overview/domain.mjs',
      '/modules/real-time-overview/http.mjs',
      '/modules/real-time-overview/repository.mjs',
    ]) {
      const res = await fetch(`${base}${protectedUrl}`);
      assert.ok(
        res.status === 403 || res.status === 404,
        `Server-side file ${protectedUrl} must be blocked (403/404), got ${res.status}`
      );
    }

    // 4. GET /api/modules/real-time-overview/snapshot returns 200 with valid tags.items, alarmsAvailable, alarmSummary
    let snapHeaders = {};
    let snapRes = await fetch(`${base}/api/modules/real-time-overview/snapshot?projectId=${encodeURIComponent(projectId)}&limit=24&page=1`);
    if (snapRes.status === 401) {
      // Standalone runtime with RBAC enabled: authenticate as default admin
      const loginRes = await fetch(`${base}/api/modules/rbac-admin/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: base,
          'Sec-Fetch-Site': 'same-origin',
        },
        body: JSON.stringify({ projectId, username: 'admin', password: 'NGXAdmin@123' }),
      });
      assert.equal(loginRes.status, 200, `Standalone admin login failed with status ${loginRes.status}`);
      const cookie = extractCookie(loginRes.headers, 'ngx_project_session');
      assert.ok(cookie, 'Missing ngx_project_session cookie from standalone login');
      snapHeaders = { Cookie: cookie };
      snapRes = await fetch(
        `${base}/api/modules/real-time-overview/snapshot?projectId=${encodeURIComponent(projectId)}&limit=24&page=1`,
        { headers: snapHeaders }
      );
    }

    assert.equal(snapRes.status, 200, `Expected 200 from /api/modules/real-time-overview/snapshot, got ${snapRes.status}`);
    const snapJson = await snapRes.json();
    assert.equal(snapJson.ok, true);
    assert.equal(snapJson.alarmsAvailable, true);
    assert.ok(snapJson.alarmSummary && typeof snapJson.alarmSummary === 'object');
    assert.equal(typeof snapJson.alarmSummary.activeCount, 'number');
    assert.equal(typeof snapJson.alarmSummary.pinnedAlarmCount, 'number');
    assert.ok(Array.isArray(snapJson.tags?.items), 'tags.items must be an array');
    assert.equal(snapJson.tags.total, 3);
    assert.ok(
      snapJson.tags.items.some((t) => t.tag === 'LIT-502_SURGE_TANK'),
      'Snapshot must contain LIT-502_SURGE_TANK'
    );

    // 5. Live standalone HTTP SSE stream (/api/modules/real-time-overview/stream) + live POST /pin mutation
    const sse = await openSseReader(
      `${base}/api/modules/real-time-overview/stream?projectId=${encodeURIComponent(projectId)}`,
      snapHeaders
    );
    try {
      assert.equal(sse.status, 200, `Expected HTTP 200 from /api/modules/real-time-overview/stream, got ${sse.status}`);
      assert.ok(
        sse.contentType.includes('text/event-stream'),
        `Expected Content-Type text/event-stream, got "${sse.contentType}"`
      );

      // Initial connected event must arrive immediately
      const connectedEvt = await sse.nextEvent(5000);
      assert.equal(connectedEvt.event, 'connected', `Expected initial "connected" SSE event, got "${connectedEvt.event}"`);
      assert.equal(connectedEvt.data?.projectId, projectId);

      // Trigger a live POST /api/modules/real-time-overview/pin mutation
      const pinRes = await fetch(`${base}/api/modules/real-time-overview/pin`, {
        method: 'POST',
        headers: {
          ...snapHeaders,
          'Content-Type': 'application/json',
          Origin: base,
          'Sec-Fetch-Site': 'same-origin',
        },
        body: JSON.stringify({
          projectId,
          tagName: 'LIT-502_SURGE_TANK',
          pinned: true,
          actor: 'qa-standalone-sse',
        }),
      });
      assert.equal(pinRes.status, 200, `Expected HTTP 200 from POST /api/modules/real-time-overview/pin, got ${pinRes.status}`);
      const pinJson = await pinRes.json();
      assert.equal(pinJson.ok, true);

      // Assert event: telemetry-change (PIN_CHANGED) arrives over the live SSE stream
      // (Skip any coalesced TELEMETRY_FRAME if one happens to fire simultaneously)
      let pinChangeEvt = null;
      for (let attempt = 0; attempt < 5; attempt++) {
        const evt = await sse.nextEvent(5000);
        if (evt.event === 'telemetry-change' && evt.data?.action === 'PIN_CHANGED') {
          pinChangeEvt = evt;
          break;
        }
      }
      assert.ok(pinChangeEvt, 'Expected SSE event "telemetry-change" with action "PIN_CHANGED" after POST /pin');
      assert.equal(pinChangeEvt.event, 'telemetry-change');
      assert.equal(pinChangeEvt.data.action, 'PIN_CHANGED');
      assert.equal(pinChangeEvt.data.projectId, projectId);
      assert.equal(pinChangeEvt.data.tagName, 'LIT-502_SURGE_TANK');
      assert.equal(pinChangeEvt.data.pinned, true);
    } finally {
      await sse.close();
    }
  } finally {
    await stopChild(child);
    await safeRemoveDir(stageDir);
  }
});

// ===========================================================================
// Final Summary
// ===========================================================================
const passed = RESULTS.filter((r) => r.ok).length;
const failed = RESULTS.filter((r) => !r.ok);

console.log(`\n=== Summary: ${passed}/${RESULTS.length} passed, ${failed.length} failed ===`);
if (failed.length > 0) {
  for (const f of failed) {
    console.error(`\nFAILED: ${f.name}\n${f.error}`);
  }
  process.exit(1);
}
