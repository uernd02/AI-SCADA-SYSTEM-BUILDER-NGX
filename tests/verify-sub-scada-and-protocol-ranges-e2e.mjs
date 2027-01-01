// End-to-End Verification Suite: Sub-SCADA Hierarchy, Range-Based Protocol Assignment,
// Project Tree Grouping, Multi-Target Assignment, Independent Configs, ZIP Export,
// Hardened .exe Bundle Policy Validation, and Live Standalone Runtime Boot.
//
// Pure Node.js built-ins only (zero external dependencies).

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
} from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  extractSubScadaNamesFromPrompt,
  extractProtocolRangesFromPrompt,
  applyProtocolRangesToDevices,
} from '../server/ai-projects/domain/promptRangeParser.mjs';
import {
  groupDevicesForTree,
} from '../js/project-tree-grouping.js';
import { extractZipBuffer } from '../modules/_core/zipBuilder.mjs';
import {
  validateBundleRelativePath,
  assertNoEmbeddedPrivateKeyContent,
} from '../packaging/hardened-installer/domain/bundlePolicy.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const DEFAULT_ADMIN_USER = 'admin';
const DEFAULT_ADMIN_PASS = 'NGXAdmin@123';

const DHAKA_SAVAR_PROMPT =
  "Create a project name 'Dhaka Savar Power SCADA' with 40 VFD, 8 HMI, 15 energy meter. " +
  'VFD 1 to vfd 20, HMI 1 to HMI 5, energy 1 to energy meter 10 will connect with MODBUS RTU 485. ' +
  'VFD 21 to 25, HMI 6 to HMI 7, energy meter 11 to energy meter 13 in modbus tcp. ' +
  "Sub scada 'ETP SCADA', 'Power SCADA', 'machine scada'";

let passedChecks = 0;

function pass(label, detail = '') {
  passedChecks += 1;
  console.log(`[PASS #${String(passedChecks).padStart(2, '0')}] ${label}${detail ? ` — ${detail}` : ''}`);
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

async function waitForHealth(url, timeoutMs = 30000, getLogs = () => '') {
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
  const extra = getLogs();
  throw new Error(`Server at ${url} did not become healthy within ${timeoutMs}ms.${extra ? `\nLogs:\n${extra}` : ''}`);
}

const COOKIE_JAR = new Map();

function captureCookies(base, headers) {
  const list = typeof headers.getSetCookie === 'function'
    ? headers.getSetCookie()
    : [headers.get('set-cookie')].filter(Boolean);
  if (!list.length) return;
  const jar = COOKIE_JAR.get(base) || new Map();
  for (const raw of list) {
    const pair = String(raw || '').split(';')[0].trim();
    const eq = pair.indexOf('=');
    if (eq > 0) {
      jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
  }
  COOKIE_JAR.set(base, jar);
}

function buildCookieHeader(base) {
  const jar = COOKIE_JAR.get(base);
  if (!jar || jar.size === 0) return '';
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

async function apiJson(base, method, route, body) {
  const headers = {
    Origin: base,
    'Sec-Fetch-Site': 'same-origin',
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const cookie = buildCookieHeader(base);
  if (cookie) headers.Cookie = cookie;

  const res = await fetch(`${base}${route}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  captureCookies(base, res.headers);
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, ok: res.ok, headers: res.headers, json, text };
}

async function apiBuffer(base, method, route, body) {
  const headers = {
    Origin: base,
    'Sec-Fetch-Site': 'same-origin',
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const cookie = buildCookieHeader(base);
  if (cookie) headers.Cookie = cookie;

  const res = await fetch(`${base}${route}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  captureCookies(base, res.headers);
  const ab = await res.arrayBuffer();
  return {
    status: res.status,
    ok: res.ok,
    headers: res.headers,
    buffer: Buffer.from(ab),
  };
}

async function stopChild(child) {
  if (!child || child.exitCode !== null || child.killed) return;
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      resolve();
    }, 5000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      child.kill('SIGINT');
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

function collectFilesRecursively(rootDir, currentDir = rootDir, out = []) {
  const entries = readdirSync(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      collectFilesRecursively(rootDir, fullPath, out);
    } else if (entry.isFile()) {
      const relPosix = path.relative(rootDir, fullPath).replace(/\\/g, '/');
      out.push({ fullPath, relPath: relPosix });
    }
  }
  return out;
}

function buildCustomModulesConfig(enabledIds) {
  const enabledSet = new Set(enabledIds);
  const allIds = [
    'real-time-overview',
    'alarms',
    'historian',
    'trends',
    'reports',
    'event-log',
    'tag-list',
    'scheduler',
    'recipes',
    'ask-ai',
    'redundancy',
    'design-studio',
  ];
  const modules = {};
  for (const id of allIds) {
    modules[id] = enabledSet.has(id);
  }
  return modules;
}

async function removeDirWithRetries(dirPath) {
  if (!dirPath || !existsSync(dirPath)) return;
  for (let i = 0; i < 8; i += 1) {
    try {
      rmSync(dirPath, { recursive: true, force: true });
      return;
    } catch {
      await sleep(250);
    }
  }
}

async function main() {
  // =========================================================================
  // TEST GROUP A — Pure Domain Verification
  // =========================================================================
  console.log('\n=== TEST GROUP A: Pure Domain Verification ===');

  // A1. promptRangeParser.mjs — exact Dhaka Savar prompt
  const seedDevices = [];
  for (let i = 1; i <= 40; i += 1) {
    seedDevices.push({
      id: `vfd-${i}`,
      name: `VFD-${String(i).padStart(2, '0')}`,
      deviceType: 'VFD',
      brand: null,
      model: null,
      protocol: null,
    });
  }
  for (let i = 1; i <= 8; i += 1) {
    seedDevices.push({
      id: `hmi-${i}`,
      name: `HMI-${String(i).padStart(2, '0')}`,
      deviceType: 'HMI',
      brand: null,
      model: null,
      protocol: null,
    });
  }
  for (let i = 1; i <= 15; i += 1) {
    seedDevices.push({
      id: `em-${i}`,
      name: `Energy-Meter-${String(i).padStart(2, '0')}`,
      deviceType: 'Energy Meter',
      brand: null,
      model: null,
      protocol: null,
    });
  }
  assert.equal(seedDevices.length, 63, 'Seed devices must total 63 (40 VFD + 8 HMI + 15 Energy Meter)');

  const ranges = extractProtocolRangesFromPrompt(DHAKA_SAVAR_PROMPT);
  assert.equal(ranges.length, 6, `Expected 6 protocol range rules, got ${ranges.length}: ${JSON.stringify(ranges)}`);

  const { devices: mappedDevices, summary } = applyProtocolRangesToDevices(seedDevices, ranges);
  assert.equal(mappedDevices.length, 63, 'Mapped devices must preserve all 63 devices');

  // Verify exact index-by-index protocol mapping and untouched brand/model
  for (let i = 1; i <= 40; i += 1) {
    const d = mappedDevices.find((x) => x.id === `vfd-${i}`);
    assert.ok(d, `Missing vfd-${i}`);
    const expectedProto = i <= 20 ? 'modbus-rtu' : (i <= 25 ? 'modbus-tcp' : null);
    assert.equal(d.protocol, expectedProto, `VFD ${i} expected protocol ${expectedProto}, got ${d.protocol}`);
    assert.equal(d.brand, null, `VFD ${i} brand must remain null`);
    assert.equal(d.model, null, `VFD ${i} model must remain null`);
  }
  for (let i = 1; i <= 8; i += 1) {
    const d = mappedDevices.find((x) => x.id === `hmi-${i}`);
    assert.ok(d, `Missing hmi-${i}`);
    const expectedProto = i <= 5 ? 'modbus-rtu' : (i <= 7 ? 'modbus-tcp' : null);
    assert.equal(d.protocol, expectedProto, `HMI ${i} expected protocol ${expectedProto}, got ${d.protocol}`);
    assert.equal(d.brand, null, `HMI ${i} brand must remain null`);
    assert.equal(d.model, null, `HMI ${i} model must remain null`);
  }
  for (let i = 1; i <= 15; i += 1) {
    const d = mappedDevices.find((x) => x.id === `em-${i}`);
    assert.ok(d, `Missing em-${i}`);
    const expectedProto = i <= 10 ? 'modbus-rtu' : (i <= 13 ? 'modbus-tcp' : null);
    assert.equal(d.protocol, expectedProto, `Energy Meter ${i} expected protocol ${expectedProto}, got ${d.protocol}`);
    assert.equal(d.brand, null, `Energy Meter ${i} brand must remain null`);
    assert.equal(d.model, null, `Energy Meter ${i} model must remain null`);
  }

  const rtuCount = mappedDevices.filter((d) => d.protocol === 'modbus-rtu').length;
  const tcpCount = mappedDevices.filter((d) => d.protocol === 'modbus-tcp').length;
  const unassignedCount = mappedDevices.filter((d) => d.protocol === null).length;
  assert.equal(rtuCount, 35, `Expected 35 modbus-rtu devices, got ${rtuCount}`);
  assert.equal(tcpCount, 10, `Expected 10 modbus-tcp devices (VFD 21..25=5 + HMI 6..7=2 + EM 11..13=3), got ${tcpCount}`);
  assert.equal(unassignedCount, 18, `Expected 18 unassigned (null) devices (VFD 26..40=15 + HMI 8=1 + EM 14..15=2), got ${unassignedCount}`);
  assert.equal(summary.totalAssigned, 45);
  assert.equal(summary.totalUnassigned, 18);
  assert.equal(summary.byProtocol['modbus-rtu'], 35);
  assert.equal(summary.byProtocol['modbus-tcp'], 10);
  pass(
    'promptRangeParser.mjs exact Dhaka Savar protocol ranges verified',
    '63 devices: 35 modbus-rtu, 10 modbus-tcp, 18 null; brand & model untouched (null)',
  );

  // Extract 3 Sub-SCADA names from exact Dhaka Savar prompt
  const extractedSubScadas = extractSubScadaNamesFromPrompt(DHAKA_SAVAR_PROMPT);
  assert.deepEqual(
    extractedSubScadas,
    ['ETP SCADA', 'Power SCADA', 'machine scada'],
    `Expected ['ETP SCADA', 'Power SCADA', 'machine scada'], got ${JSON.stringify(extractedSubScadas)}`,
  );
  pass(
    'promptRangeParser.mjs Sub-SCADA name extraction verified',
    JSON.stringify(extractedSubScadas),
  );

  // A2. js/project-tree-grouping.js — device & protocol grouping
  const byDevice = groupDevicesForTree(mappedDevices, 'device');
  assert.equal(byDevice.length, 3, `Expected 3 device-type folders, got ${byDevice.length}`);
  const deviceLabelsWithCounts = byDevice.map((g) => `${g.label} (${g.count})`);
  assert.deepEqual(
    [...deviceLabelsWithCounts].sort(),
    ['Energy Meter (15)', 'HMI (8)', 'VFD (40)'],
    `Unexpected device groups: ${JSON.stringify(deviceLabelsWithCounts)}`,
  );
  assert.deepEqual(
    deviceLabelsWithCounts,
    ['Energy Meter (15)', 'HMI (8)', 'VFD (40)'],
    `Expected deterministic alphabetical order for device groups, got ${JSON.stringify(deviceLabelsWithCounts)}`,
  );

  const byProtocol = groupDevicesForTree(mappedDevices, 'protocol');
  assert.equal(byProtocol.length, 3, `Expected 3 protocol folders, got ${byProtocol.length}`);
  const protocolLabelsWithCounts = byProtocol.map((g) => `${g.label} (${g.count})`);
  assert.deepEqual(
    protocolLabelsWithCounts,
    ['Modbus RTU (RS485) (35)', 'Modbus TCP (10)', 'Unassigned (18)'],
    `Unexpected protocol groups or ordering: ${JSON.stringify(protocolLabelsWithCounts)}`,
  );
  pass(
    'project-tree-grouping.js device & protocol grouping verified',
    `device=[${deviceLabelsWithCounts.join(', ')}], protocol=[${protocolLabelsWithCounts.join(', ')}]`,
  );

  // =========================================================================
  // TEST GROUP B — Real Server HTTP E2E (isolated temp NGX_DATA_DIR, free port)
  // =========================================================================
  console.log('\n=== TEST GROUP B: Real Server HTTP E2E (Isolated Temp NGX_DATA_DIR) ===');

  mkdirSync(path.join(ROOT, 'data'), { recursive: true });
  const tmpDataDir = mkdtempSync(path.join(ROOT, 'data', '.tmp-sub-scada-e2e-'));
  const builderPort = await getFreePort();
  const runtimePort = await getFreePort();
  const builderBase = `http://127.0.0.1:${builderPort}`;
  const runtimeBase = `http://127.0.0.1:${runtimePort}`;

  let builderProc = null;
  let runtimeProc = null;
  let extractDir = null;
  let builderLogs = '';
  let runtimeLogs = '';

  try {
    builderProc = spawn(process.execPath, ['server.mjs'], {
      cwd: ROOT,
      env: {
        ...process.env,
        PORT: String(builderPort),
        NGX_DATA_DIR: tmpDataDir,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    builderProc.stdout.on('data', (d) => { builderLogs += d.toString('utf8'); });
    builderProc.stderr.on('data', (d) => { builderLogs += d.toString('utf8'); });

    await waitForHealth(`${builderBase}/health`, 30000, () => builderLogs);
    pass('Isolated server.mjs booted cleanly', `${builderBase}/health -> 200 OK`);

    // Fail-closed auth check + Admin login
    const unauthProj = await apiJson(builderBase, 'GET', '/api/projects');
    assert.equal(unauthProj.status, 401, `Expected 401 unauthenticated /api/projects, got ${unauthProj.status}`);

    const loginRes = await apiJson(builderBase, 'POST', '/api/builder-auth/login', {
      username: DEFAULT_ADMIN_USER,
      password: DEFAULT_ADMIN_PASS,
    });
    assert.equal(loginRes.status, 200, `Builder admin login failed: ${loginRes.text}`);
    pass('Authenticated to Builder as Admin', '401 unauthenticated -> 200 logged in');

    // Fetch a real Modbus catalog profile with >= 4 register points for save-device tests
    const catRes = await apiJson(builderBase, 'GET', '/api/v1/catalog/overview');
    assert.equal(catRes.status, 200, `Catalog overview failed: ${catRes.text}`);
    const sampleProfile = (catRes.json?.entries || []).find(
      (e) => e.profileId && (e.pointCount || 0) >= 4 && /modbus/i.test(e.protocolName || e.protocolCode || ''),
    );
    assert.ok(sampleProfile, 'Expected at least one Modbus catalog profile with >= 4 points');

    // Create Main Project "Dhaka Savar Power SCADA"
    const createMainRes = await apiJson(builderBase, 'POST', '/api/projects', {
      name: 'Dhaka Savar Power SCADA',
      type: 'Industrial',
    });
    assert.equal(createMainRes.status, 201, `Create main project failed: ${createMainRes.text}`);
    const mainId = createMainRes.json.project.id;
    assert.ok(mainId, 'Main project ID missing');

    // Add devices with verified protocols (modbus-rtu & modbus-tcp) to Main project
    const mainDevicesSpec = [
      { device_name: 'VFD-01', device_type: 'VFD', protocol: 'modbus-rtu' },
      { device_name: 'VFD-02', device_type: 'VFD', protocol: 'modbus-rtu' },
      { device_name: 'VFD-03', device_type: 'VFD', protocol: 'modbus-rtu' },
      { device_name: 'VFD-21', device_type: 'VFD', protocol: 'modbus-tcp' },
      { device_name: 'HMI-01', device_type: 'HMI', protocol: 'modbus-rtu' },
      { device_name: 'Energy-Meter-01', device_type: 'Energy Meter', protocol: 'modbus-rtu' },
      { device_name: 'Energy-Meter-02', device_type: 'Energy Meter', protocol: 'modbus-tcp' },
    ];
    const dcRes = await apiJson(
      builderBase,
      'POST',
      `/api/device-config?project_id=${encodeURIComponent(mainId)}`,
      {
        changes: mainDevicesSpec.map((values) => ({ action: 'create', values })),
      },
    );
    assert.equal(dcRes.status, 200, `Add Main devices failed: ${dcRes.text}`);
    assert.equal(dcRes.json.devices.length, 7, `Expected 7 devices on Main, got ${dcRes.json.devices.length}`);
    const mainDevByName = new Map(dcRes.json.devices.map((d) => [d.device_name, d]));
    assert.equal(mainDevByName.get('VFD-01').protocol, 'modbus-rtu');
    assert.equal(mainDevByName.get('VFD-21').protocol, 'modbus-tcp');
    assert.equal(mainDevByName.get('HMI-01').protocol, 'modbus-rtu');
    assert.equal(mainDevByName.get('Energy-Meter-02').protocol, 'modbus-tcp');
    pass('Created Main project "Dhaka Savar Power SCADA" with 7 verified-protocol devices', `id=${mainId}`);

    // Create 3 Sub-SCADAs: ETP SCADA, Power SCADA, Machine SCADA
    const subEtpRes = await apiJson(builderBase, 'POST', `/api/projects/${encodeURIComponent(mainId)}/sub-scadas`, {
      name: 'ETP SCADA',
    });
    assert.equal(subEtpRes.status, 201, `Create ETP SCADA failed: ${subEtpRes.text}`);
    const etpId = subEtpRes.json.subScada.id;

    const subPowerRes = await apiJson(builderBase, 'POST', `/api/projects/${encodeURIComponent(mainId)}/sub-scadas`, {
      name: 'Power SCADA',
    });
    assert.equal(subPowerRes.status, 201, `Create Power SCADA failed: ${subPowerRes.text}`);
    const powerId = subPowerRes.json.subScada.id;

    const subMachineRes = await apiJson(builderBase, 'POST', `/api/projects/${encodeURIComponent(mainId)}/sub-scadas`, {
      name: 'Machine SCADA',
    });
    assert.equal(subMachineRes.status, 201, `Create Machine SCADA failed: ${subMachineRes.text}`);
    const machineId = subMachineRes.json.subScada.id;
    pass('Created 3 Sub-SCADAs via POST /api/projects/:id/sub-scadas', 'ETP SCADA, Power SCADA, Machine SCADA');

    // Verify GET /api/projects returns Main with subScadaCount: 3 and does NOT pollute top-level list
    const listProjectsRes = await apiJson(builderBase, 'GET', '/api/projects');
    assert.equal(listProjectsRes.status, 200, `GET /api/projects failed: ${listProjectsRes.text}`);
    const topLevelProjects = listProjectsRes.json.projects || [];
    const mainEntry = topLevelProjects.find((p) => p.id === mainId);
    assert.ok(mainEntry, 'Main project missing from GET /api/projects');
    assert.equal(mainEntry.subScadaCount, 3, `Expected subScadaCount === 3, got ${mainEntry.subScadaCount}`);
    for (const childId of [etpId, powerId, machineId]) {
      assert.ok(
        !topLevelProjects.some((p) => p.id === childId),
        `Child Sub-SCADA ${childId} must NOT pollute top-level GET /api/projects list`,
      );
    }
    pass('GET /api/projects verified', 'Main has subScadaCount=3; 0 child Sub-SCADAs leaked to top-level list');

    // Verify GET /api/projects/:id/hierarchy returns Main + 3 Sub-SCADAs
    const hier0 = await apiJson(builderBase, 'GET', `/api/projects/${encodeURIComponent(mainId)}/hierarchy`);
    assert.equal(hier0.status, 200, `GET hierarchy failed: ${hier0.text}`);
    assert.equal(hier0.json.mainProject.id, mainId);
    assert.equal(hier0.json.subScadas.length, 3);
    assert.deepEqual(
      hier0.json.subScadas.map((s) => s.name),
      ['ETP SCADA', 'Power SCADA', 'Machine SCADA'],
    );
    pass('GET /api/projects/:id/hierarchy verified', 'Main + 3 ordered Sub-SCADAs');

    // Multi-Target Assignment 1: Assign VFD-01..03, HMI-01 to ETP SCADA and Machine SCADA (NOT Power SCADA)
    const subsetIds = [
      mainDevByName.get('VFD-01').id,
      mainDevByName.get('VFD-02').id,
      mainDevByName.get('VFD-03').id,
      mainDevByName.get('HMI-01').id,
    ];
    const assignSubsetRes = await apiJson(
      builderBase,
      'POST',
      `/api/projects/${encodeURIComponent(mainId)}/sub-scadas/assign-devices`,
      {
        deviceIds: subsetIds,
        targetSubScadaIds: [etpId, machineId],
      },
    );
    assert.equal(assignSubsetRes.status, 200, `Assign subset failed: ${assignSubsetRes.text}`);
    const hAfter1 = assignSubsetRes.json.hierarchy;
    const etpAfter1 = hAfter1.subScadas.find((s) => s.id === etpId);
    const powerAfter1 = hAfter1.subScadas.find((s) => s.id === powerId);
    const machineAfter1 = hAfter1.subScadas.find((s) => s.id === machineId);
    assert.equal(etpAfter1.devices.length, 4, `Expected ETP SCADA to have 4 devices, got ${etpAfter1.devices.length}`);
    assert.equal(machineAfter1.devices.length, 4, `Expected Machine SCADA to have 4 devices, got ${machineAfter1.devices.length}`);
    assert.equal(powerAfter1.devices.length, 0, `Expected Power SCADA to still have 0 devices, got ${powerAfter1.devices.length}`);

    for (const devId of subsetIds) {
      const assignedList = hAfter1.assignmentsByMainDeviceId[devId] || [];
      assert.equal(assignedList.length, 2, `Expected device ${devId} assigned to 2 Sub-SCADAs, got ${assignedList.length}`);
      assert.deepEqual(
        assignedList.map((a) => a.subScadaId).sort(),
        [etpId, machineId].sort(),
      );
    }
    pass(
      'Multi-target assignment (2 specific Sub-SCADAs) verified',
      'ETP=4, Machine=4, Power=0; assignmentsByMainDeviceId lists both ETP & Machine',
    );

    // Multi-Target Assignment 2: Assign Energy-Meter-01..02 with assignToAll: true
    const meterIds = [
      mainDevByName.get('Energy-Meter-01').id,
      mainDevByName.get('Energy-Meter-02').id,
    ];
    const assignAllRes = await apiJson(
      builderBase,
      'POST',
      `/api/projects/${encodeURIComponent(mainId)}/sub-scadas/assign-devices`,
      {
        deviceIds: meterIds,
        assignToAll: true,
      },
    );
    assert.equal(assignAllRes.status, 200, `Assign to all failed: ${assignAllRes.text}`);
    const hAfter2 = assignAllRes.json.hierarchy;
    const etpAfter2 = hAfter2.subScadas.find((s) => s.id === etpId);
    const powerAfter2 = hAfter2.subScadas.find((s) => s.id === powerId);
    const machineAfter2 = hAfter2.subScadas.find((s) => s.id === machineId);
    assert.equal(etpAfter2.devices.length, 6, `Expected ETP SCADA to have 6 devices, got ${etpAfter2.devices.length}`);
    assert.equal(machineAfter2.devices.length, 6, `Expected Machine SCADA to have 6 devices, got ${machineAfter2.devices.length}`);
    assert.equal(powerAfter2.devices.length, 2, `Expected Power SCADA to have 2 devices, got ${powerAfter2.devices.length}`);
    for (const devId of meterIds) {
      const assignedList = hAfter2.assignmentsByMainDeviceId[devId] || [];
      assert.equal(assignedList.length, 3, `Expected meter ${devId} assigned to all 3 Sub-SCADAs`);
    }
    pass('Multi-target assignment (assignToAll: true) verified', 'ETP=6, Machine=6, Power=2');

    // Multi-Target Assignment 3: Remove 1 device (VFD-01) from Machine SCADA -> ETP & Main remain intact
    const vfd1MainId = mainDevByName.get('VFD-01').id;
    const machineVfd1Link = (hAfter2.assignmentsByMainDeviceId[vfd1MainId] || []).find(
      (a) => a.subScadaId === machineId,
    );
    assert.ok(machineVfd1Link?.subDeviceId, 'Missing subDeviceId for VFD-01 in Machine SCADA');

    const delSubDevRes = await apiJson(
      builderBase,
      'DELETE',
      `/api/projects/${encodeURIComponent(mainId)}/sub-scadas/${encodeURIComponent(machineId)}/devices/${encodeURIComponent(machineVfd1Link.subDeviceId)}`,
    );
    assert.equal(delSubDevRes.status, 200, `Remove device from Machine SCADA failed: ${delSubDevRes.text}`);
    const hAfter3 = delSubDevRes.json.hierarchy;
    const etpAfter3 = hAfter3.subScadas.find((s) => s.id === etpId);
    const powerAfter3 = hAfter3.subScadas.find((s) => s.id === powerId);
    const machineAfter3 = hAfter3.subScadas.find((s) => s.id === machineId);

    assert.equal(machineAfter3.devices.length, 5, `Expected Machine SCADA to have 5 devices after delete, got ${machineAfter3.devices.length}`);
    assert.equal(etpAfter3.devices.length, 6, `Expected ETP SCADA to still have 6 devices intact, got ${etpAfter3.devices.length}`);
    assert.equal(powerAfter3.devices.length, 2, `Expected Power SCADA to still have 2 devices intact, got ${powerAfter3.devices.length}`);
    assert.equal(hAfter3.mainProject.devices.length, 7, 'Main SCADA must still have all 7 devices intact');
    const vfd1LinksAfter3 = hAfter3.assignmentsByMainDeviceId[vfd1MainId] || [];
    assert.equal(vfd1LinksAfter3.length, 1, 'VFD-01 should now only be linked to ETP SCADA');
    assert.equal(vfd1LinksAfter3[0].subScadaId, etpId);
    pass('Removed 1 device from Machine SCADA without affecting ETP SCADA or Main SCADA', 'Machine=5, ETP=6, Power=2, Main=7');

    // Independent Communication & Tags on Main SCADA, ETP SCADA, AND Power SCADA
    const etpVfd1Link = vfd1LinksAfter3[0];
    const powerEm1Link = (hAfter3.assignmentsByMainDeviceId[mainDevByName.get('Energy-Meter-01').id] || []).find(
      (a) => a.subScadaId === powerId,
    );
    assert.ok(etpVfd1Link?.subDeviceId, 'Missing ETP VFD-01 subDeviceId');
    assert.ok(powerEm1Link?.subDeviceId, 'Missing Power Energy-Meter-01 subDeviceId');

    const ptsMainRes = await apiJson(
      builderBase,
      'GET',
      `/api/projects/${encodeURIComponent(mainId)}/profile-points?profileId=${encodeURIComponent(sampleProfile.profileId)}&deviceId=${encodeURIComponent(vfd1MainId)}`,
    );
    assert.equal(ptsMainRes.status, 200, `Profile points failed: ${ptsMainRes.text}`);
    const pts = ptsMainRes.json.points || [];
    assert.ok(pts.length >= 4, `Expected >= 4 catalog points, got ${pts.length}`);

    // Save configured device + real tags on Main SCADA
    const saveMainDev = await apiJson(builderBase, 'POST', `/api/projects/${encodeURIComponent(mainId)}/save-device`, {
      device: {
        id: vfd1MainId,
        name: 'VFD-01',
        deviceType: 'VFD',
        brand: sampleProfile.brandName,
        model: sampleProfile.modelName,
        modelId: sampleProfile.modelId,
        profileId: sampleProfile.profileId,
        protocol: 'modbus-tcp',
        host: '192.168.10.101',
        port: 502,
        unitId: 1,
        pollMs: 1000,
        timeoutMs: 3000,
        staleMs: 10000,
        enabled: true,
      },
      selectedPoints: [
        { pointId: pts[0].pointId, tagName: 'Main_VFD01_Freq_Hz' },
        { pointId: pts[1].pointId, tagName: 'Main_VFD01_Current_A' },
      ],
      replaceDeviceMappings: true,
    });
    assert.equal(saveMainDev.status, 200, `Save device on Main failed: ${saveMainDev.text}`);
    assert.equal(saveMainDev.json.tagSummary.totalTags, 2);

    // Save configured device + independent real tags on ETP SCADA
    const saveEtpDev = await apiJson(builderBase, 'POST', `/api/projects/${encodeURIComponent(etpId)}/save-device`, {
      device: {
        id: etpVfd1Link.subDeviceId,
        name: 'VFD-01',
        deviceType: 'VFD',
        brand: sampleProfile.brandName,
        model: sampleProfile.modelName,
        modelId: sampleProfile.modelId,
        profileId: sampleProfile.profileId,
        protocol: 'modbus-tcp',
        host: '192.168.20.101',
        port: 502,
        unitId: 11,
        pollMs: 1000,
        timeoutMs: 3000,
        staleMs: 10000,
        enabled: true,
      },
      selectedPoints: [
        { pointId: pts[0].pointId, tagName: 'ETP_VFD01_PumpSpeed_Hz' },
        { pointId: pts[2].pointId, tagName: 'ETP_VFD01_Power_kW' },
      ],
      replaceDeviceMappings: true,
    });
    assert.equal(saveEtpDev.status, 200, `Save device on ETP SCADA failed: ${saveEtpDev.text}`);
    assert.equal(saveEtpDev.json.tagSummary.totalTags, 2);

    // Save configured device + independent real tags on Power SCADA
    const savePowerDev = await apiJson(builderBase, 'POST', `/api/projects/${encodeURIComponent(powerId)}/save-device`, {
      device: {
        id: powerEm1Link.subDeviceId,
        name: 'Energy-Meter-01',
        deviceType: 'Energy Meter',
        brand: sampleProfile.brandName,
        model: sampleProfile.modelName,
        modelId: sampleProfile.modelId,
        profileId: sampleProfile.profileId,
        protocol: 'modbus-tcp',
        host: '192.168.30.201',
        port: 502,
        unitId: 21,
        pollMs: 1000,
        timeoutMs: 3000,
        staleMs: 10000,
        enabled: true,
      },
      selectedPoints: [
        { pointId: pts[1].pointId, tagName: 'Power_EM01_ActivePower_kW' },
        { pointId: pts[3].pointId, tagName: 'Power_EM01_Energy_kWh' },
      ],
      replaceDeviceMappings: true,
    });
    assert.equal(savePowerDev.status, 200, `Save device on Power SCADA failed: ${savePowerDev.text}`);
    assert.equal(savePowerDev.json.tagSummary.totalTags, 2);

    // Confirm independent comm tags persisted across Main, ETP, Power
    const mainComm = await apiJson(builderBase, 'GET', `/api/communication/settings?scope=${encodeURIComponent(`ai-proj:${mainId}`)}`);
    const etpComm = await apiJson(builderBase, 'GET', `/api/communication/settings?scope=${encodeURIComponent(`ai-proj:${etpId}`)}`);
    const powerComm = await apiJson(builderBase, 'GET', `/api/communication/settings?scope=${encodeURIComponent(`ai-proj:${powerId}`)}`);

    assert.deepEqual(
      (mainComm.json.config.mappings || []).map((m) => m.tag).sort(),
      ['Main_VFD01_Current_A', 'Main_VFD01_Freq_Hz'],
    );
    assert.deepEqual(
      (etpComm.json.config.mappings || []).map((m) => m.tag).sort(),
      ['ETP_VFD01_Power_kW', 'ETP_VFD01_PumpSpeed_Hz'],
    );
    assert.deepEqual(
      (powerComm.json.config.mappings || []).map((m) => m.tag).sort(),
      ['Power_EM01_ActivePower_kW', 'Power_EM01_Energy_kWh'],
    );
    pass('Independent Communication & Tags saved on Main, ETP SCADA, and Power SCADA', '2 unique real tags per project');

    // Independent Feature Builder builds on Main (real-time-overview + alarms) AND ETP SCADA (real-time-overview + trends + historian)
    const buildMainRes = await apiJson(builderBase, 'POST', '/api/feature-builder/build', {
      projectId: mainId,
      config: {
        preset: 'custom',
        modules: buildCustomModulesConfig(['real-time-overview', 'alarms']),
        alarms: {
          rules: [
            {
              id: 'alm_main_vfd_freq',
              name: 'Main VFD High Frequency',
              tag: 'Main_VFD01_Freq_Hz',
              operator: '>',
              threshold: 55,
              deadband: 0.5,
              delayMs: 0,
              priority: 'HIGH',
              severity: 'high',
              enabled: true,
            },
          ],
        },
      },
      note: 'Main SCADA features: overview + alarms',
      actor: 'qa-engineer',
    });
    assert.equal(buildMainRes.status, 200, `Build Main features failed: ${buildMainRes.text}`);

    const buildEtpRes = await apiJson(builderBase, 'POST', '/api/feature-builder/build', {
      projectId: etpId,
      config: {
        preset: 'custom',
        modules: buildCustomModulesConfig(['real-time-overview', 'trends', 'historian']),
        historian: {
          intervalMs: 1000,
          mode: 'ALL',
          tags: 'ALL',
          covDeadband: 0,
          retentionDays: 30,
        },
        trends: {
          defaultRange: '1h',
          defaultTags: ['ETP_VFD01_PumpSpeed_Hz'],
        },
      },
      note: 'ETP SCADA features: overview + trends + historian',
      actor: 'qa-engineer',
    });
    assert.equal(buildEtpRes.status, 200, `Build ETP features failed: ${buildEtpRes.text}`);

    const mainSummary = await apiJson(builderBase, 'GET', `/api/modules/project/${encodeURIComponent(mainId)}/summary`);
    const etpSummary = await apiJson(builderBase, 'GET', `/api/modules/project/${encodeURIComponent(etpId)}/summary`);
    assert.equal(mainSummary.status, 200, `Main summary failed: ${mainSummary.text}`);
    assert.equal(etpSummary.status, 200, `ETP summary failed: ${etpSummary.text}`);

    assert.deepEqual(
      (mainSummary.json.enabledModules || []).map((m) => m.id).sort(),
      ['alarms', 'real-time-overview'],
      `Main enabled modules mismatch: ${JSON.stringify(mainSummary.json.enabledModules)}`,
    );
    assert.deepEqual(
      (etpSummary.json.enabledModules || []).map((m) => m.id).sort(),
      ['historian', 'real-time-overview', 'trends'],
      `ETP enabled modules mismatch: ${JSON.stringify(etpSummary.json.enabledModules)}`,
    );
    pass(
      'Independent Feature Builder builds persisted cleanly',
      'Main=[alarms, real-time-overview], ETP=[historian, real-time-overview, trends]',
    );

    // =========================================================================
    // TEST GROUP C — ZIP Download, Hardened .exe Policy Validation & Live Standalone Boot
    // =========================================================================
    console.log('\n=== TEST GROUP C: ZIP Export, Hardened .exe Policy & Standalone Runtime ===');

    const zipRes = await apiBuffer(builderBase, 'POST', '/api/feature-builder/export-zip', {
      projectId: mainId,
      exportMode: 'standard',
    });
    assert.equal(zipRes.status, 200, `export-zip failed with status ${zipRes.status}`);
    assert.ok(
      String(zipRes.headers.get('content-type') || '').includes('application/zip'),
      `Expected application/zip content-type, got ${zipRes.headers.get('content-type')}`,
    );
    assert.ok(zipRes.buffer.length > 1000, `ZIP buffer unexpectedly small: ${zipRes.buffer.length} bytes`);
    assert.equal(zipRes.buffer[0], 0x50);
    assert.equal(zipRes.buffer[1], 0x4b);
    assert.equal(zipRes.buffer[2], 0x03);
    assert.equal(zipRes.buffer[3], 0x04);
    pass('Exported Main project ZIP cleanly', `${zipRes.buffer.length} bytes, valid PKZIP`);

    // Extract ZIP into isolated temp directory inside tmpDataDir (same volume, cleaned up on exit)
    extractDir = path.join(tmpDataDir, 'extracted-runtime');
    mkdirSync(extractDir, { recursive: true });
    const extracted = extractZipBuffer(zipRes.buffer, extractDir);
    assert.ok(extracted.fileCount >= 20, `Expected >= 20 extracted files, got ${extracted.fileCount}`);

    // Verify project.json structure, subScadas, project-tree-grouping.js, and unioned modules
    const projectJsonPath = path.join(extractDir, 'project.json');
    assert.ok(existsSync(projectJsonPath), 'Missing project.json in extracted ZIP');
    const projectBundle = JSON.parse(readFileSync(projectJsonPath, 'utf8'));

    assert.equal(projectBundle.project.id, mainId, `project.json project.id mismatch: ${projectBundle.project.id}`);
    assert.equal(projectBundle.project.name, 'Dhaka Savar Power SCADA');
    assert.ok(Array.isArray(projectBundle.subScadas), 'project.json missing subScadas array');
    assert.equal(projectBundle.subScadas.length, 3, `Expected 3 subScadas in project.json, got ${projectBundle.subScadas.length}`);

    const treeGroupingPath = path.join(extractDir, 'public', 'js', 'project-tree-grouping.js');
    assert.ok(existsSync(treeGroupingPath), 'Missing public/js/project-tree-grouping.js in extracted ZIP');

    const unionedEnabled = new Set(projectBundle.enabledModules || []);
    for (const reqMod of ['real-time-overview', 'alarms', 'trends', 'historian']) {
      assert.ok(
        unionedEnabled.has(reqMod),
        `Expected unioned module "${reqMod}" in project.json enabledModules: ${JSON.stringify(projectBundle.enabledModules)}`,
      );
      assert.ok(
        existsSync(path.join(extractDir, 'modules', reqMod)),
        `Expected packaged module directory modules/${reqMod} in extracted ZIP`,
      );
    }

    const zipEtp = projectBundle.subScadas.find((s) => s.id === etpId);
    const zipPower = projectBundle.subScadas.find((s) => s.id === powerId);
    const zipMachine = projectBundle.subScadas.find((s) => s.id === machineId);
    assert.ok(zipEtp && zipPower && zipMachine, 'All 3 Sub-SCADAs must be present in project.json');
    assert.equal(zipEtp.devices.length, 6);
    assert.equal(zipPower.devices.length, 2);
    assert.equal(zipMachine.devices.length, 5);
    assert.deepEqual([...(zipEtp.enabledModules || [])].sort(), ['historian', 'real-time-overview', 'trends']);
    pass(
      'Extracted ZIP structure verified',
      `project.id=${mainId}, subScadas=3, public/js/project-tree-grouping.js present, unioned modules=[${[...unionedEnabled].sort().join(', ')}]`,
    );

    // Run hardened .exe bundlePolicy.mjs validation against EVERY entry in extracted ZIP
    const extractedFiles = collectFilesRecursively(extractDir);
    assert.ok(extractedFiles.length >= 20, `Expected >= 20 files to validate, found ${extractedFiles.length}`);
    for (const { fullPath, relPath } of extractedFiles) {
      validateBundleRelativePath(relPath);
      const buf = readFileSync(fullPath);
      assertNoEmbeddedPrivateKeyContent(relPath, buf);
    }
    pass(
      'Hardened .exe bundlePolicy.mjs validation passed on EVERY extracted ZIP file',
      `${extractedFiles.length} files validated (0 path/secret/private-key violations)`,
    );

    // Link workspace node_modules junction when permitted (otherwise Node ESM resolves ancestor ROOT/node_modules cleanly)
    const nmTarget = path.join(ROOT, 'node_modules');
    const nmLink = path.join(extractDir, 'node_modules');
    assert.ok(existsSync(nmTarget), 'Workspace node_modules must exist');
    try {
      symlinkSync(nmTarget, nmLink, process.platform === 'win32' ? 'junction' : 'dir');
    } catch (linkErr) {
      if (linkErr?.code !== 'EPERM' && linkErr?.code !== 'EACCES') {
        throw linkErr;
      }
    }

    runtimeProc = spawn(process.execPath, ['server/runtime-server.mjs'], {
      cwd: extractDir,
      env: { ...process.env, PORT: String(runtimePort) },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    runtimeProc.stdout.on('data', (d) => { runtimeLogs += d.toString('utf8'); });
    runtimeProc.stderr.on('data', (d) => { runtimeLogs += d.toString('utf8'); });

    await waitForHealth(`${runtimeBase}/api/health`, 30000, () => runtimeLogs);

    const rtHealth = await apiJson(runtimeBase, 'GET', '/api/health');
    assert.equal(rtHealth.status, 200, `Standalone /api/health failed: ${rtHealth.text}`);
    assert.equal(rtHealth.json.ok, true);
    assert.equal(rtHealth.json.mode, 'standalone');
    assert.equal(rtHealth.json.projectId, mainId);
    pass('Standalone runtime-server.mjs booted cleanly', `GET /api/health -> { ok: true, mode: 'standalone', projectId: '${mainId}' }`);

    // Verify /js/project-tree-grouping.js serves HTTP 200 on standalone runtime
    const rtGroupingRes = await fetch(`${runtimeBase}/js/project-tree-grouping.js`);
    assert.equal(rtGroupingRes.status, 200, `Expected 200 for /js/project-tree-grouping.js, got ${rtGroupingRes.status}`);
    const rtGroupingSrc = await rtGroupingRes.text();
    assert.ok(rtGroupingSrc.includes('groupDevicesForTree'), '/js/project-tree-grouping.js missing groupDevicesForTree');
    pass('Standalone runtime serves /js/project-tree-grouping.js (200 OK)');

    // Fail-closed check + authenticate to standalone runtime
    const rtUnauthBoot = await apiJson(runtimeBase, 'GET', '/api/runtime/bootstrap');
    assert.equal(rtUnauthBoot.status, 401, `Expected 401 unauthenticated /api/runtime/bootstrap, got ${rtUnauthBoot.status}`);

    const rtLogin = await apiJson(runtimeBase, 'POST', '/api/modules/rbac-admin/auth/login', {
      projectId: mainId,
      username: DEFAULT_ADMIN_USER,
      password: DEFAULT_ADMIN_PASS,
    });
    assert.equal(rtLogin.status, 200, `Standalone admin login failed: ${rtLogin.text}`);

    const rtBoot = await apiJson(runtimeBase, 'GET', '/api/runtime/bootstrap');
    assert.equal(rtBoot.status, 200, `Standalone /api/runtime/bootstrap failed: ${rtBoot.text}`);
    assert.equal(rtBoot.json.project.id, mainId);
    assert.equal(rtBoot.json.project.name, 'Dhaka Savar Power SCADA');
    assert.ok(Array.isArray(rtBoot.json.subScadas), 'bootstrap missing subScadas array');
    assert.equal(rtBoot.json.subScadas.length, 3, `Expected 3 subScadas in bootstrap, got ${rtBoot.json.subScadas.length}`);

    const bootEtp = rtBoot.json.subScadas.find((s) => s.id === etpId);
    const bootPower = rtBoot.json.subScadas.find((s) => s.id === powerId);
    const bootMachine = rtBoot.json.subScadas.find((s) => s.id === machineId);
    assert.ok(bootEtp && bootPower && bootMachine, 'Bootstrap missing expected Sub-SCADAs');
    assert.equal(bootEtp.deviceCount, 6, `Bootstrap ETP deviceCount expected 6, got ${bootEtp.deviceCount}`);
    assert.equal(bootPower.deviceCount, 2, `Bootstrap Power deviceCount expected 2, got ${bootPower.deviceCount}`);
    assert.equal(bootMachine.deviceCount, 5, `Bootstrap Machine deviceCount expected 5, got ${bootMachine.deviceCount}`);
    assert.equal(bootEtp.tagCount, 2, `Bootstrap ETP tagCount expected 2, got ${bootEtp.tagCount}`);
    assert.equal(bootPower.tagCount, 2, `Bootstrap Power tagCount expected 2, got ${bootPower.tagCount}`);

    const bootEnabledIds = new Set((rtBoot.json.enabledModules || []).map((m) => m.id));
    for (const reqMod of ['real-time-overview', 'alarms', 'trends', 'historian']) {
      assert.ok(
        bootEnabledIds.has(reqMod),
        `Standalone bootstrap missing enabled module "${reqMod}": ${JSON.stringify([...bootEnabledIds])}`,
      );
    }
    assert.deepEqual([...(bootEtp.enabledModules || [])].sort(), ['historian', 'real-time-overview', 'trends']);
    pass(
      'Standalone /api/runtime/bootstrap verified',
      `subScadas=3 (ETP=6 devs/2 tags, Power=2 devs/2 tags, Machine=5 devs), enabledModules=[${[...bootEnabledIds].sort().join(', ')}]`,
    );

    console.log(`\nALL SUB-SCADA & PROTOCOL RANGE E2E CHECKS PASSED (${passedChecks}/${passedChecks})!`);
  } catch (err) {
    console.error('\nSUB-SCADA & PROTOCOL RANGE E2E FAILED:', err);
    if (builderLogs) console.error('\n--- Builder server.mjs logs ---\n', builderLogs.slice(-4000));
    if (runtimeLogs) console.error('\n--- Standalone runtime-server.mjs logs ---\n', runtimeLogs.slice(-4000));
    process.exitCode = 1;
  } finally {
    await stopChild(runtimeProc);
    await stopChild(builderProc);

    // Safely unlink junction BEFORE deleting extracted directory (never touch workspace node_modules!)
    if (extractDir && existsSync(extractDir)) {
      const nmLink = path.join(extractDir, 'node_modules');
      if (existsSync(nmLink)) {
        try {
          if (process.platform === 'win32') {
            rmdirSync(nmLink);
          } else {
            unlinkSync(nmLink);
          }
        } catch {
          try { unlinkSync(nmLink); } catch {}
        }
      }
      await removeDirWithRetries(extractDir);
    }

    await removeDirWithRetries(tmpDataDir);
  }
}

await main();
