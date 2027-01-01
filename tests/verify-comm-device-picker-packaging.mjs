// End-to-End Packaging & Runtime Verification Suite for `modules/comm-device-picker`:
//   1. ZIP Export Verification (buildRunnableProjectZip + central directory & extracted file assertions)
//   2. Hardened .exe Staging & bundlePolicy.mjs Verification (validateBundleRelativePath + assertNoEmbeddedPrivateKeyContent on EVERY extracted ZIP entry)
//   3. Standalone Run/Go HTTP Serving Verification (boot extracted server/runtime-server.mjs on free port + HTTP 200 / Content-Type / content assertions)
//
// Pure Node.js built-ins only (zero external dependencies).

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
} from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildRunnableProjectZip } from '../modules/_core/exportRuntimeZip.mjs';
import { extractZipBuffer, listZipEntries } from '../modules/_core/zipBuilder.mjs';
import {
  assertNoEmbeddedPrivateKeyContent,
  validateBundleRelativePath,
} from '../packaging/hardened-installer/domain/bundlePolicy.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const REQUIRED_PICKER_FILES = [
  'modules/comm-device-picker/index.js',
  'modules/comm-device-picker/domain/devicePickerModel.js',
  'modules/comm-device-picker/presentation/devicePickerView.js',
  'modules/comm-device-picker/presentation/devicePickerController.js',
  'modules/comm-device-picker/presentation/devicePicker.css',
];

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
      if (res.ok) return res;
    } catch {
      // Server still booting
    }
    await sleep(200);
  }
  const extra = getLogs();
  throw new Error(
    `Standalone runtime at ${url} did not become healthy within ${timeoutMs}ms.${extra ? `\nLogs:\n${extra}` : ''}`,
  );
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

/**
 * Realistic multi-device SCADA project spanning Energy Meters, PLCs, and Servos
 * across Modbus TCP, Modbus RTU, and EtherCAT.
 */
function buildRealisticMultiDeviceFixture() {
  const devices = [
    {
      id: 'em-rtu-01',
      name: 'EM-Main-Incomer-01',
      deviceType: 'Energy Meter',
      brand: 'Schneider',
      model: 'PM5340',
      protocol: 'modbus-rtu',
      connection: { port: 'COM3', baudRate: 9600, dataBits: 8, stopBits: 1, parity: 'none', slaveId: 1 },
      enabled: true,
    },
    {
      id: 'em-tcp-02',
      name: 'EM-Feeder-Sub02',
      deviceType: 'Energy Meter',
      brand: 'Siemens',
      model: 'PAC3220',
      protocol: 'modbus-tcp',
      connection: { host: '192.168.10.21', port: 502, unitId: 1 },
      enabled: true,
    },
    {
      id: 'plc-tcp-01',
      name: 'PLC-LineA-Master',
      deviceType: 'PLC',
      brand: 'Delta',
      model: 'AS228P',
      protocol: 'modbus-tcp',
      connection: { host: '192.168.10.31', port: 502, unitId: 1 },
      enabled: true,
    },
    {
      id: 'plc-rtu-02',
      name: 'PLC-Utilities-RTU',
      deviceType: 'PLC',
      brand: 'Mitsubishi',
      model: 'FX5U',
      protocol: 'modbus-rtu',
      connection: { port: 'COM4', baudRate: 19200, dataBits: 8, stopBits: 1, parity: 'even', slaveId: 2 },
      enabled: true,
    },
    {
      id: 'servo-ecat-01',
      name: 'Servo-AxisX-01',
      deviceType: 'Servo',
      brand: 'Delta',
      model: 'ASDA-A3-E',
      protocol: 'ethercat',
      connection: { interfaceName: 'eth0', slaveIndex: 0, cycleTimeMs: 10 },
      enabled: true,
    },
    {
      id: 'servo-ecat-02',
      name: 'Servo-AxisY-02',
      deviceType: 'Servo',
      brand: 'Beckhoff',
      model: 'AX5206',
      protocol: 'ethercat',
      connection: { interfaceName: 'eth0', slaveIndex: 1, cycleTimeMs: 10 },
      enabled: true,
    },
  ];

  const mappings = [
    {
      id: 'map-em-01',
      deviceId: 'em-rtu-01',
      tag: 'EM01_ActivePower_kW',
      registerType: 'holding',
      address: 3059,
      dataType: 'float32',
      unit: 'kW',
      access: 'read',
      enabled: true,
    },
    {
      id: 'map-plc-01',
      deviceId: 'plc-tcp-01',
      tag: 'PLC_LineA_RunCmd',
      registerType: 'coil',
      address: 0,
      dataType: 'bool',
      unit: '',
      access: 'readwrite',
      enabled: true,
    },
    {
      id: 'map-servo-01',
      deviceId: 'servo-ecat-01',
      tag: 'ServoX_ActualPos_mm',
      registerType: 'pdo',
      address: '0x6064:00',
      dataType: 'int32',
      unit: 'mm',
      access: 'read',
      enabled: true,
    },
  ];

  return {
    project: {
      id: 'proj-comm-picker-qa',
      name: 'Plant-01 Comm Picker QA',
      type: 'scada',
      designMode: 'modular',
    },
    commConfig: {
      version: 1,
      devices,
      mappings,
    },
    featureConfig: {
      preset: 'custom',
      modules: {
        'real-time-overview': true,
        alarms: true,
        trends: false,
        historian: false,
      },
    },
  };
}

async function main() {
  let tempExtractDir = null;
  let runtimeProc = null;
  let runtimeLogs = '';

  try {
    // =========================================================================
    // 1. ZIP Export Verification
    // =========================================================================
    console.log('\n=== PART 1: ZIP Export Verification ===');
    const fixture = buildRealisticMultiDeviceFixture();

    const exportResult = await buildRunnableProjectZip({
      projectRoot: ROOT,
      project: fixture.project,
      commConfig: fixture.commConfig,
      featureConfig: fixture.featureConfig,
      exportMode: 'standard',
      includeCatalog: true,
    });

    assert.ok(Buffer.isBuffer(exportResult.zipBuffer), 'buildRunnableProjectZip must return a Buffer');
    assert.ok(exportResult.zipBuffer.length > 1000, `ZIP buffer unexpectedly small: ${exportResult.zipBuffer.length}`);
    assert.equal(exportResult.zipBuffer[0], 0x50, 'ZIP magic byte 0 must be P');
    assert.equal(exportResult.zipBuffer[1], 0x4b, 'ZIP magic byte 1 must be K');
    assert.equal(exportResult.zipBuffer[2], 0x03, 'ZIP magic byte 2 must be 0x03');
    assert.equal(exportResult.zipBuffer[3], 0x04, 'ZIP magic byte 3 must be 0x04');
    pass(
      'buildRunnableProjectZip built valid PKZIP (internal assertSafeExportEntries passed)',
      `${exportResult.filename} (${exportResult.fileCount} files, ${exportResult.totalBytes} bytes)`,
    );

    // Inspect ZIP Central Directory directly
    const cdEntries = listZipEntries(exportResult.zipBuffer);
    const cdNames = new Set(cdEntries.map((e) => e.name));
    assert.ok(cdEntries.length >= 20, `Expected >= 20 ZIP entries, got ${cdEntries.length}`);

    for (const relPath of REQUIRED_PICKER_FILES) {
      assert.ok(cdNames.has(relPath), `Missing required comm-device-picker file in ZIP central directory: ${relPath}`);
      const meta = cdEntries.find((e) => e.name === relPath);
      assert.ok(meta && meta.uncompressedSize > 0, `ZIP entry ${relPath} must be non-empty`);
    }
    pass(
      'All 5 modules/comm-device-picker/ files present and non-empty in ZIP central directory',
      REQUIRED_PICKER_FILES.join(', '),
    );

    // Extract ZIP into isolated os.tmpdir() directory
    tempExtractDir = mkdtempSync(path.join(os.tmpdir(), 'ngx-comm-picker-pkg-'));
    const extracted = extractZipBuffer(exportResult.zipBuffer, tempExtractDir);
    assert.equal(extracted.fileCount, cdEntries.filter((e) => !e.isDirectory).length);
    pass('Extracted ZIP into os.tmpdir() cleanly', `${tempExtractDir} (${extracted.fileCount} files)`);

    // Verify project.json preserves realistic multi-device fixture
    const projectJson = JSON.parse(readFileSync(path.join(tempExtractDir, 'project.json'), 'utf8'));
    assert.equal(projectJson.project.id, fixture.project.id);
    assert.equal(projectJson.communication.devices.length, 6, 'Expected 6 devices in project.json');
    const types = new Set(projectJson.communication.devices.map((d) => d.deviceType));
    const protocols = new Set(projectJson.communication.devices.map((d) => d.protocol));
    assert.deepEqual([...types].sort(), ['Energy Meter', 'PLC', 'Servo']);
    assert.deepEqual([...protocols].sort(), ['ethercat', 'modbus-rtu', 'modbus-tcp']);
    pass(
      'project.json preserved multi-device fixture',
      'types=[Energy Meter, PLC, Servo], protocols=[ethercat, modbus-rtu, modbus-tcp]',
    );

    // Verify public/index.html, public/js/view-merge-comm.js, server/runtime-server.mjs contents
    const indexHtml = readFileSync(path.join(tempExtractDir, 'public', 'index.html'), 'utf8');
    assert.ok(
      indexHtml.includes('/modules/comm-device-picker/presentation/devicePicker.css'),
      'Extracted public/index.html missing /modules/comm-device-picker/presentation/devicePicker.css',
    );
    pass('public/index.html links /modules/comm-device-picker/presentation/devicePicker.css');

    const viewMergeCommJs = readFileSync(path.join(tempExtractDir, 'public', 'js', 'view-merge-comm.js'), 'utf8');
    assert.ok(
      viewMergeCommJs.includes('../modules/comm-device-picker/index.js'),
      'Extracted public/js/view-merge-comm.js missing import of ../modules/comm-device-picker/index.js',
    );
    pass('public/js/view-merge-comm.js imports ../modules/comm-device-picker/index.js');

    const runtimeServerSrc = readFileSync(path.join(tempExtractDir, 'server', 'runtime-server.mjs'), 'utf8');
    assert.ok(
      runtimeServerSrc.includes("pathname.startsWith('/modules/comm-device-picker/')"),
      'Extracted server/runtime-server.mjs missing pre-activation allowlist for /modules/comm-device-picker/',
    );
    pass('server/runtime-server.mjs contains pre-activation allowlist for /modules/comm-device-picker/');

    // =========================================================================
    // 2. Hardened .exe Staging & Policy Verification (run BEFORE node_modules symlink)
    // =========================================================================
    console.log('\n=== PART 2: Hardened .exe Staging & bundlePolicy.mjs Verification ===');
    const extractedFiles = collectFilesRecursively(tempExtractDir);
    assert.ok(extractedFiles.length >= 20, `Expected >= 20 extracted files, got ${extractedFiles.length}`);

    const validatedRelPaths = new Set();
    for (const { fullPath, relPath } of extractedFiles) {
      validateBundleRelativePath(relPath);
      const buf = readFileSync(fullPath);
      assertNoEmbeddedPrivateKeyContent(relPath, buf);
      validatedRelPaths.add(relPath);
    }

    for (const relPath of REQUIRED_PICKER_FILES) {
      assert.ok(
        validatedRelPaths.has(relPath),
        `Expected ${relPath} to be present and validated by bundlePolicy.mjs`,
      );
    }
    pass(
      'Hardened .exe bundlePolicy.mjs validation passed on EVERY extracted ZIP file',
      `${extractedFiles.length} files validated (0 path/secret/private-key errors; all 5 comm-device-picker files verified)`,
    );

    // =========================================================================
    // 3. Standalone Run/Go HTTP Serving Verification
    // =========================================================================
    console.log('\n=== PART 3: Standalone Run/Go HTTP Serving Verification ===');

    // Link workspace node_modules junction into os.tmpdir() extraction dir when permitted
    const nmTarget = path.join(ROOT, 'node_modules');
    const nmLink = path.join(tempExtractDir, 'node_modules');
    assert.ok(existsSync(nmTarget), 'Workspace node_modules must exist');
    try {
      symlinkSync(nmTarget, nmLink, process.platform === 'win32' ? 'junction' : 'dir');
    } catch (linkErr) {
      if (linkErr?.code !== 'EPERM' && linkErr?.code !== 'EACCES') {
        throw linkErr;
      }
    }

    const port = await getFreePort();
    const baseUrl = `http://127.0.0.1:${port}`;

    runtimeProc = spawn(process.execPath, ['server/runtime-server.mjs'], {
      cwd: tempExtractDir,
      env: {
        ...process.env,
        PORT: String(port),
        HOST: '127.0.0.1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    runtimeProc.stdout.on('data', (d) => { runtimeLogs += d.toString('utf8'); });
    runtimeProc.stderr.on('data', (d) => { runtimeLogs += d.toString('utf8'); });

    await waitForHealth(`${baseUrl}/api/health`, 30000, () => runtimeLogs);
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.mode, 'standalone');
    assert.equal(healthJson.projectId, fixture.project.id);
    pass('Standalone server/runtime-server.mjs booted cleanly', `${baseUrl}/api/health -> 200 OK (${healthJson.projectId})`);

    const httpChecks = [
      {
        route: '/index.html',
        expectedContentType: 'text/html',
        expectedSubstring: '/modules/comm-device-picker/presentation/devicePicker.css',
      },
      {
        route: '/js/view-merge-comm.js',
        expectedContentType: 'javascript',
        expectedSubstring: '../modules/comm-device-picker/index.js',
      },
      {
        route: '/modules/comm-device-picker/index.js',
        expectedContentType: 'javascript',
        expectedSubstring: 'mountCommDevicePicker',
        sourceRelPath: 'modules/comm-device-picker/index.js',
      },
      {
        route: '/modules/comm-device-picker/domain/devicePickerModel.js',
        expectedContentType: 'javascript',
        expectedSubstring: 'buildDevicePickerModel',
        sourceRelPath: 'modules/comm-device-picker/domain/devicePickerModel.js',
      },
      {
        route: '/modules/comm-device-picker/presentation/devicePickerView.js',
        expectedContentType: 'javascript',
        expectedSubstring: 'renderToolbarHtml',
        sourceRelPath: 'modules/comm-device-picker/presentation/devicePickerView.js',
      },
      {
        route: '/modules/comm-device-picker/presentation/devicePickerController.js',
        expectedContentType: 'javascript',
        expectedSubstring: 'export',
        sourceRelPath: 'modules/comm-device-picker/presentation/devicePickerController.js',
      },
      {
        route: '/modules/comm-device-picker/presentation/devicePicker.css',
        expectedContentType: 'text/css',
        expectedSubstring: '.comm-picker-bar',
        sourceRelPath: 'modules/comm-device-picker/presentation/devicePicker.css',
      },
    ];

    for (const check of httpChecks) {
      const res = await fetch(`${baseUrl}${check.route}`);
      assert.equal(res.status, 200, `GET ${check.route} expected HTTP 200, got ${res.status}`);
      const contentType = String(res.headers.get('content-type') || '').toLowerCase();
      assert.ok(
        contentType.includes(check.expectedContentType),
        `GET ${check.route} expected Content-Type containing "${check.expectedContentType}", got "${contentType}"`,
      );
      const body = await res.text();
      assert.ok(body.trim().length > 0, `GET ${check.route} returned empty body`);
      assert.ok(
        body.includes(check.expectedSubstring),
        `GET ${check.route} body missing expected marker "${check.expectedSubstring}"`,
      );
      if (check.sourceRelPath) {
        const expectedSrc = readFileSync(path.join(ROOT, check.sourceRelPath), 'utf8');
        assert.equal(body, expectedSrc, `GET ${check.route} content diverged from workspace ${check.sourceRelPath}`);
      }
      pass(
        `GET ${check.route} -> HTTP 200`,
        `Content-Type="${contentType}", bytes=${Buffer.byteLength(body, 'utf8')}${check.sourceRelPath ? ', 100% parity with workspace' : ''}`,
      );
    }

    console.log(`\nALL COMM-DEVICE-PICKER PACKAGING & RUNTIME CHECKS PASSED (${passedChecks}/${passedChecks})!`);
  } catch (err) {
    console.error('\nCOMM-DEVICE-PICKER PACKAGING VERIFICATION FAILED:', err);
    if (runtimeLogs) {
      console.error('\n--- Standalone runtime-server.mjs logs ---\n', runtimeLogs.slice(-4000));
    }
    process.exitCode = 1;
  } finally {
    await stopChild(runtimeProc);

    // Safely remove node_modules junction/symlink BEFORE removing temp directory (never touch workspace node_modules!)
    if (tempExtractDir && existsSync(tempExtractDir)) {
      const nmLink = path.join(tempExtractDir, 'node_modules');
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
      await removeDirWithRetries(tempExtractDir);
    }
  }
}

await main();
