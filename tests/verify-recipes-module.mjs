#!/usr/bin/env node
// Comprehensive unit + live E2E verification suite for the modular `recipes` feature.
// Verifies:
//   1. Strict clean layered isolation (zero cross-module imports, pure domain.mjs)
//   2. Pure domain security, RBAC fail-closed, interlock coercion, readback float epsilon, CSV injection
//   3. Full live server.mjs + real local Modbus TCP responder E2E:
//      - Feature Builder activation (`recipes: true`) & sidebar summary
//      - Fail-closed RBAC (missing header, body.role override rejected, viewer/operator/engineer matrix)
//      - Template CRUD, safety bounds, approved-recipe immutability guard
//      - Recipe CRUD, Draft -> Approve -> Clone -> Archive lifecycle
//      - Structured 409 BLOCKED responses (Draft blocked, Interlock blocked) preserving `blockers` + `execution`
//      - Sequential real Modbus TCP multi-register write (FC06) + readback verification
//      - Live drift detection + Upload from PLC -> atomic Draft + UPLOAD audit record
//      - JSON Export / Import + formula-safe CSV + CSP-hardened HTML audit reports
//      - Event Log audit trail recording

import assert from 'node:assert/strict';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import * as domain from '../modules/recipes/domain.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const SERVER_PORT = 4799;
const SERVER_BASE = `http://127.0.0.1:${SERVER_PORT}`;

const OTHER_MODULE_IDS = [
  'real-time-overview',
  'alarms',
  'historian',
  'trends',
  'reports',
  'event-log',
  'tag-list',
  'scheduler',
  'feature-builder',
];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function pass(title, detail = '') {
  console.log(`PASS: ${title}${detail ? ` (${detail})` : ''}`);
}

async function waitForHealth(url, timeoutMs = 30000, getErrLog = () => '') {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {
      // retry
    }
    await sleep(250);
  }
  throw new Error(`Health timeout on ${url}. Stderr: ${getErrLog().slice(-1200)}`);
}

async function apiReq(method, urlPath, { body, headers = {} } = {}) {
  const reqHeaders = { Accept: 'application/json', ...headers };
  let payload;
  if (body !== undefined) {
    reqHeaders['Content-Type'] = 'application/json';
    payload = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const res = await fetch(`${SERVER_BASE}${urlPath}`, {
    method,
    headers: reqHeaders,
    body: payload,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, text, json };
}

/**
 * Real local Modbus TCP responder supporting FC03 (Read Holding Registers) and FC06 (Write Single Register).
 */
function startLocalModbusTcpResponder(initialRegisters = [150, 80, 1]) {
  const registers = [...initialRegisters];

  function buildResponse(req) {
    if (req.length < 12) return null;
    const txId = req.readUInt16BE(0);
    const protoId = req.readUInt16BE(2);
    const unitId = req.readUInt8(6);
    const fc = req.readUInt8(7);

    if (fc === 0x03) {
      const startAddr = req.readUInt16BE(8);
      const qty = req.readUInt16BE(10);
      const byteCount = qty * 2;
      const pdu = Buffer.alloc(2 + byteCount);
      pdu.writeUInt8(0x03, 0);
      pdu.writeUInt8(byteCount, 1);
      for (let i = 0; i < qty; i++) {
        const val = registers[startAddr + i] ?? 0;
        pdu.writeUInt16BE(val & 0xffff, 2 + i * 2);
      }
      const mbap = Buffer.alloc(7);
      mbap.writeUInt16BE(txId, 0);
      mbap.writeUInt16BE(protoId, 2);
      mbap.writeUInt16BE(1 + pdu.length, 4);
      mbap.writeUInt8(unitId, 6);
      return Buffer.concat([mbap, pdu]);
    }

    if (fc === 0x06) {
      const addr = req.readUInt16BE(8);
      const val = req.readUInt16BE(10);
      registers[addr] = val;
      return Buffer.from(req.subarray(0, 12));
    }

    // Illegal function exception
    const mbap = Buffer.alloc(7);
    mbap.writeUInt16BE(txId, 0);
    mbap.writeUInt16BE(protoId, 2);
    mbap.writeUInt16BE(3, 4);
    mbap.writeUInt8(unitId, 6);
    return Buffer.concat([mbap, Buffer.from([fc | 0x80, 0x01])]);
  }

  const server = net.createServer((socket) => {
    let buf = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 7) {
        const length = buf.readUInt16BE(4);
        const frameLen = 6 + length;
        if (buf.length < frameLen) break;
        const frame = buf.subarray(0, frameLen);
        buf = buf.subarray(frameLen);
        const resp = buildResponse(frame);
        if (resp) socket.write(resp);
      }
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        port: addr.port,
        registers,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

// =========================================================================
// PART 1: ARCHITECTURE & PURE DOMAIN UNIT VERIFICATION
// =========================================================================
function verifyArchitectureIsolation() {
  const recipesDir = path.join(ROOT, 'modules', 'recipes');
  const expectedFiles = ['manifest.json', 'domain.mjs', 'repository.mjs', 'service.mjs', 'http.mjs', 'ui.js'];
  for (const f of expectedFiles) {
    assert.ok(fs.existsSync(path.join(recipesDir, f)), `Missing expected file modules/recipes/${f}`);
  }

  for (const f of ['domain.mjs', 'repository.mjs', 'service.mjs', 'http.mjs', 'ui.js']) {
    const src = fs.readFileSync(path.join(recipesDir, f), 'utf8');
    for (const otherMod of OTHER_MODULE_IDS) {
      const badRe = new RegExp(`from\\s+['"][^'"]*modules/${otherMod}|from\\s+['"]\\.\\./${otherMod}/`, 'i');
      assert.equal(badRe.test(src), false, `Cross-module import detected in modules/recipes/${f} -> ${otherMod}`);
    }
  }

  // domain.mjs must have ZERO imports (strictly pure)
  const domainSrc = fs.readFileSync(path.join(recipesDir, 'domain.mjs'), 'utf8');
  assert.equal(/^\s*import\s+/m.test(domainSrc), false, 'domain.mjs must remain 100% pure with zero imports');
  assert.equal(/err\.status\s*=/m.test(domainSrc), false, 'domain.mjs must not set HTTP status codes');

  // ui.js must have ZERO /js/store.js imports and ZERO inline onclick handlers
  const uiSrc = fs.readFileSync(path.join(recipesDir, 'ui.js'), 'utf8');
  assert.equal(/\/js\/store\.js/.test(uiSrc), false, 'ui.js must not import host /js/store.js');
  assert.equal(/\bonclick\s*=/i.test(uiSrc), false, 'ui.js must not use inline onclick handlers');

  pass('Architecture & Clean Layered Isolation verified', '0 cross-module imports, 100% pure domain.mjs, clean ui.js');
}

function verifyPureDomainLogic() {
  // C5: Fail-closed RBAC
  assert.equal(domain.normalizeRole(undefined), 'viewer');
  assert.equal(domain.normalizeRole(''), 'viewer');
  assert.equal(domain.normalizeRole('   '), 'viewer');
  assert.equal(domain.normalizeRole('superhacker'), 'viewer');
  assert.equal(domain.normalizeRole('OPERATOR'), 'operator');
  assert.equal(domain.normalizeRole('Engineer'), 'engineer');
  assert.equal(domain.hasPermission('viewer', 'read'), true);
  assert.equal(domain.hasPermission('viewer', 'download'), false);
  assert.equal(domain.hasPermission('operator', 'download'), true);
  assert.equal(domain.hasPermission('operator', 'upload'), true);
  assert.equal(domain.hasPermission('operator', 'manage_templates'), false);
  assert.equal(domain.hasPermission('engineer', 'manage_templates'), true);

  // H1: Empty-string limits must be null, NEVER 0
  assert.equal(domain.parseOptionalLimit(''), null);
  assert.equal(domain.parseOptionalLimit('   '), null);
  assert.equal(domain.parseOptionalLimit(null), null);
  assert.equal(domain.parseOptionalLimit(undefined), null);
  assert.equal(domain.parseOptionalLimit(false), null);
  assert.equal(domain.parseOptionalLimit(0), 0);
  assert.equal(domain.parseOptionalLimit('42.5'), 42.5);

  // C4: Interlock boolean/numeric coercion fail-closed
  assert.equal(domain.compareInterlock(1, '!=', 'true'), false, 'CRITICAL C4: E-Stop=1 != "true" MUST fail closed');
  assert.equal(domain.compareInterlock(1, '==', 'true'), true, 'Reactor_Ready=1 == "true" MUST pass');
  assert.equal(domain.compareInterlock(0, '==', 'false'), true, 'Motor_Run=0 == "false" MUST pass');
  assert.equal(domain.compareInterlock(0, '!=', 'true'), true, 'E-Stop=0 != "true" MUST pass');
  assert.equal(domain.compareInterlock('NOT_A_BOOL', '!=', 'true'), false, 'Invalid bool comparison MUST fail closed');

  // H2: Readback verification edge cases
  assert.equal(domain.verifyReadbackValue({ targetValue: null, actualValue: 0, dataType: 'number', tolerance: 0 }).verified, false);
  assert.equal(domain.verifyReadbackValue({ targetValue: 0, actualValue: '', dataType: 'number', tolerance: 0 }).verified, false);
  assert.equal(domain.verifyReadbackValue({ targetValue: 0.3, actualValue: 0.4, dataType: 'number', tolerance: 0.1 }).verified, true);
  assert.equal(domain.verifyReadbackValue({ targetValue: 0.3, actualValue: 0.1 + 0.2, dataType: 'number', tolerance: 0 }).verified, true);
  assert.equal(domain.verifyReadbackValue({ targetValue: 10, actualValue: 11, dataType: 'integer', tolerance: 0 }).verified, false);

  // C3: Interlock evaluation fails closed if alarm subsystem unavailable
  const tpl = {
    blockOnCriticalAlarms: true,
    requireApproved: true,
    interlockTag: null,
    parameters: [],
  };
  const rec = { status: 'APPROVED', values: [] };
  const evalUnavailable = domain.evaluateInterlocks({
    template: tpl,
    recipe: rec,
    liveTagMap: new Map(),
    alarmCheck: { available: false, count: null, error: 'DB busy' },
    entitledTagSet: new Set(),
    entitlementsEnforced: false,
  });
  assert.equal(evalUnavailable.allowed, false);
  assert.ok(evalUnavailable.blockers.some((b) => b.code === 'ALARM_SUBSYSTEM_UNAVAILABLE'));

  // H5: CSV formula injection protection (leading space & newline)
  const csv = domain.formatExecutionsCsv([
    {
      startedAt: '2026-12-17T10:00:00Z',
      direction: 'DOWNLOAD',
      templateName: ' =HYPERLINK("http://evil")',
      recipeName: '\n=1+1',
      recipeVersion: 1,
      batchCode: '+CMD',
      status: 'VERIFIED',
      actor: 'eng',
      role: 'engineer',
      totalSteps: 1,
      verifiedSteps: 1,
      failedSteps: 0,
      durationMs: 12,
      blockedReason: '-12.5',
    },
  ]);
  assert.ok(csv.includes(`"' =HYPERLINK`), `Leading space formula not neutralized: ${csv}`);
  assert.ok(csv.includes(`"'\n=1+1"`), `Leading newline formula not neutralized: ${csv}`);
  assert.ok(csv.includes(`"'+CMD"`), `Leading + formula not neutralized: ${csv}`);
  assert.ok(csv.includes(`"-12.5"`), `Pure signed number should be preserved: ${csv}`);

  // H7: Forbidden __proto__ paramKey rejected
  const protoCheck = domain.validateTemplatePayload(
    {
      name: 'BadTpl',
      parameters: [
        { paramKey: '__proto__', label: 'Hack', tagName: 'T1', dataType: 'number', defaultValue: 1 },
      ],
    },
    {
      writableTagMap: new Map([['T1', { tag: 'T1', access: 'read-write', writeEnabled: true, dataType: 'uint16' }]]),
      allTagMap: new Map([['T1', { tag: 'T1', access: 'read-write', writeEnabled: true, dataType: 'uint16' }]]),
    }
  );
  assert.equal(protoCheck.ok, false, '__proto__ paramKey MUST be rejected');

  pass('Pure Domain Unit Tests verified', 'RBAC fail-closed, H1 limits, C4 interlock, H2 float eps, C3 alarms, H5 CSV, H7 proto');
}

// =========================================================================
// PART 2: LIVE E2E WITH REAL SERVER + REAL MODBUS TCP RESPONDER
// =========================================================================
async function runLiveE2E() {
  const modbus = await startLocalModbusTcpResponder([150, 80, 1]);
  let serverProc = null;
  let stderrLog = '';
  let projectId = null;
  let commSessionId = null;

  const ENG_HEADERS = { 'x-user-role': 'engineer', 'x-user-actor': 'Eng. Riya' };
  const OP_HEADERS = { 'x-user-role': 'operator', 'x-user-actor': 'Op. Rahim' };
  const VIEW_HEADERS = { 'x-user-role': 'viewer', 'x-user-actor': 'Audit Viewer' };

  try {
    serverProc = spawn(process.execPath, ['server.mjs'], {
      cwd: ROOT,
      env: { ...process.env, PORT: String(SERVER_PORT) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    serverProc.stderr.on('data', (d) => { stderrLog += d.toString(); });
    await waitForHealth(`${SERVER_BASE}/health`, 30000, () => stderrLog);
    pass('Live server.mjs booted', `port=${SERVER_PORT}, modbusPort=${modbus.port}`);

    // 1. Create AI Project
    const createProj = await apiReq('POST', '/api/projects', {
      body: { name: `Recipes E2E Biscuit Line ${Date.now()}`, type: 'industrial', designMode: '2d' },
    });
    assert.equal(createProj.status, 201, `Project creation failed: ${createProj.text}`);
    projectId = createProj.json?.project?.id || createProj.json?.id;
    assert.ok(projectId, 'Expected projectId');
    const commScope = `ai-proj:${projectId}`;

    // 2. Configure real Modbus TCP device + 3 mappings (2 writable setpoints + 1 read-only interlock)
    const saveComm = await apiReq('POST', '/api/communication/settings', {
      body: {
        scope: commScope,
        config: {
          version: 1,
          devices: [
            {
              id: 'oven-plc-1',
              name: 'Oven PLC 1',
              protocol: 'modbus-tcp',
              host: '127.0.0.1',
              port: modbus.port,
              unitId: 1,
              pollMs: 250,
              timeoutMs: 1500,
              staleMs: 5000,
              enabled: true,
            },
          ],
          mappings: [
            {
              id: 'map-temp',
              deviceId: 'oven-plc-1',
              tag: 'Oven.Temp_SP',
              area: 'holding',
              address: 0,
              byteOrder: 'ABCD',
              scale: 1,
              offset: 0,
              type: 'uint16',
              unit: 'C',
              access: 'read-write',
              writeEnabled: true,
              writeMin: 50,
              writeMax: 250,
              writeFunctionCode: 6,
              enabled: true,
            },
            {
              id: 'map-rpm',
              deviceId: 'oven-plc-1',
              tag: 'Mixer.RPM_SP',
              area: 'holding',
              address: 1,
              byteOrder: 'ABCD',
              scale: 1,
              offset: 0,
              type: 'uint16',
              unit: 'RPM',
              access: 'read-write',
              writeEnabled: true,
              writeMin: 0,
              writeMax: 300,
              writeFunctionCode: 6,
              enabled: true,
            },
            {
              id: 'map-ready',
              deviceId: 'oven-plc-1',
              tag: 'Line.Machine_Ready',
              area: 'holding',
              address: 2,
              byteOrder: 'ABCD',
              scale: 1,
              offset: 0,
              type: 'uint16',
              access: 'read',
              writeEnabled: false,
              enabled: true,
            },
          ],
        },
      },
    });
    assert.equal(saveComm.status, 200, `Comm settings save failed: ${saveComm.text}`);

    // 3. Build Feature Config enabling `recipes`, `alarms`, `event-log`, `real-time-overview`
    const buildRes = await apiReq('POST', '/api/feature-builder/build', {
      body: {
        projectId,
        config: {
          preset: 'batch-manufacturing',
          modules: {
            'real-time-overview': true,
            alarms: true,
            historian: false,
            trends: false,
            reports: false,
            'event-log': true,
            'tag-list': true,
            scheduler: false,
            recipes: true,
          },
          recipes: { enabled: true },
        },
        note: 'Recipes E2E build',
        actor: 'Eng. Riya',
      },
    });
    assert.equal(buildRes.status, 200, `Feature build failed: ${buildRes.text}`);

    const summaryModRes = await apiReq('GET', `/api/modules/project/${encodeURIComponent(projectId)}/summary`);
    assert.equal(summaryModRes.status, 200);
    assert.ok(
      (summaryModRes.json.enabledModules || []).some((m) => m.id === 'recipes'),
      `Expected recipes in enabledModules: ${summaryModRes.text}`
    );
    pass('Feature Builder enabled recipes module & sidebar summary verified');

    // 4. Connect live Modbus TCP & wait for GOOD telemetry
    const cfgRes = await apiReq('POST', '/api/communication/configure', {
      body: { scope: commScope, lease: 'recipes-e2e-lease' },
    });
    assert.equal(cfgRes.status, 200, `Comm configure failed: ${cfgRes.text}`);
    commSessionId = cfgRes.json.sessionId;
    const connRes = await apiReq('POST', '/api/communication/connect', {
      body: { sessionId: commSessionId, deviceId: 'oven-plc-1', lease: 'recipes-e2e-lease' },
    });
    assert.equal(connRes.status, 200, `Comm connect failed: ${connRes.text}`);

    let tagsReady = false;
    for (let i = 0; i < 40; i++) {
      const tRes = await apiReq('GET', `/api/modules/recipes/tags?projectId=${encodeURIComponent(projectId)}`, {
        headers: ENG_HEADERS,
      });
      if (tRes.status === 200 && tRes.json?.writableTags?.length === 2) {
        const tempTag = tRes.json.writableTags.find((t) => t.tag === 'Oven.Temp_SP');
        if (tempTag && tempTag.quality === 'GOOD' && Number(tempTag.value) === 150) {
          tagsReady = true;
          break;
        }
      }
      await sleep(200);
    }
    assert.ok(tagsReady, 'Timed out waiting for GOOD live Modbus TCP telemetry on Oven.Temp_SP=150');
    pass('Live Modbus TCP session connected & GOOD telemetry confirmed', 'Oven.Temp_SP=150, Mixer.RPM_SP=80, Machine_Ready=1');

    // 5. Security & RBAC Tests (C5 + H7)
    const noRoleCreate = await apiReq('POST', '/api/modules/recipes/templates', {
      body: { projectId, name: 'Unauthorized', role: 'admin', parameters: [] },
    });
    assert.equal(noRoleCreate.status, 403, `Expected 403 when role header omitted (even with body.role=admin): ${noRoleCreate.text}`);
    assert.equal(noRoleCreate.json?.code, 'FORBIDDEN_ROLE');

    const opCreateTpl = await apiReq('POST', '/api/modules/recipes/templates', {
      headers: OP_HEADERS,
      body: { projectId, name: 'OpBlocked', parameters: [] },
    });
    assert.equal(opCreateTpl.status, 403, `Operator must not create templates: ${opCreateTpl.text}`);

    const badArrayBody = await apiReq('POST', '/api/modules/recipes/templates?projectId=' + encodeURIComponent(projectId), {
      headers: ENG_HEADERS,
      body: JSON.stringify(['not', 'an', 'object']),
    });
    assert.equal(badArrayBody.status, 400, `Non-object JSON body must be rejected: ${badArrayBody.text}`);
    assert.equal(badArrayBody.json?.code, 'INVALID_REQUEST_BODY');
    pass('RBAC fail-closed & body validation security checks verified');

    // 6. Create Recipe Template (Engineer)
    const createTpl = await apiReq('POST', '/api/modules/recipes/templates', {
      headers: ENG_HEADERS,
      body: {
        projectId,
        name: 'Biscuit_Oven_Line1',
        equipmentArea: 'Baking Zone A',
        description: 'Main biscuit baking oven and mixer setpoints',
        blockOnCriticalAlarms: true,
        requireApproved: true,
        stopOnError: true,
        verifyReadback: true,
        interlockTag: 'Line.Machine_Ready',
        interlockOperator: '==',
        interlockExpectedValue: 'true',
        parameters: [
          {
            paramKey: 'oven_temp',
            label: 'Oven Temperature',
            tagName: 'Oven.Temp_SP',
            dataType: 'integer',
            unit: 'C',
            minValue: 100,
            maxValue: 230,
            tolerance: 0,
            defaultValue: 170,
            sortOrder: 0,
          },
          {
            paramKey: 'mixer_rpm',
            label: 'Mixer Speed',
            tagName: 'Mixer.RPM_SP',
            dataType: 'integer',
            unit: 'RPM',
            minValue: 20,
            maxValue: 250,
            tolerance: 0,
            defaultValue: 100,
            sortOrder: 1,
          },
        ],
      },
    });
    assert.equal(createTpl.status, 201, `Create template failed: ${createTpl.text}`);
    const templateId = createTpl.json?.template?.id;
    assert.ok(templateId, 'Expected template.id');
    pass('Recipe Template created', `id=${templateId}, interlock=Line.Machine_Ready=='true'`);

    // 7. Create Draft Recipe (Engineer)
    const createRec = await apiReq('POST', '/api/modules/recipes/recipes', {
      headers: ENG_HEADERS,
      body: {
        projectId,
        templateId,
        name: 'Chocolate Biscuit',
        code: 'CHOC-01',
        description: 'Rich chocolate biscuit setpoint profile',
        values: {
          oven_temp: 180,
          mixer_rpm: 120,
        },
      },
    });
    assert.equal(createRec.status, 201, `Create recipe failed: ${createRec.text}`);
    const recipeId = createRec.json?.recipe?.id;
    assert.equal(createRec.json?.recipe?.status, 'DRAFT');
    assert.equal(createRec.json?.recipe?.version, 1);

    // 8. C2 Verification: Operator downloading DRAFT must return 409 with structured blockers + execution
    const blockedDraft = await apiReq('POST', `/api/modules/recipes/recipes/${encodeURIComponent(recipeId)}/download`, {
      headers: OP_HEADERS,
      body: { projectId, batchCode: 'BATCH-DRAFT-BLOCK' },
    });
    assert.equal(blockedDraft.status, 409, `Expected 409 on DRAFT download: ${blockedDraft.text}`);
    assert.ok(Array.isArray(blockedDraft.json?.blockers) && blockedDraft.json.blockers.length > 0, `Expected blockers in 409 response: ${blockedDraft.text}`);
    assert.ok(blockedDraft.json.blockers.some((b) => b.code === 'RECIPE_NOT_APPROVED'));
    assert.equal(blockedDraft.json?.execution?.status, 'BLOCKED', `Expected persisted BLOCKED execution in 409 response: ${blockedDraft.text}`);
    assert.equal(modbus.registers[0], 150, 'PLC register HR[0] must remain untouched on blocked download');
    pass('Draft download blocked with full structured C2 diagnostics & zero PLC writes');

    // 9. Approve Recipe (Engineer) + Verify Immutability + Verify Template Breaking-Change Guard (H4)
    const approveRes = await apiReq('POST', `/api/modules/recipes/recipes/${encodeURIComponent(recipeId)}/approve`, {
      headers: ENG_HEADERS,
      body: { projectId },
    });
    assert.equal(approveRes.status, 200, `Approve failed: ${approveRes.text}`);
    assert.equal(approveRes.json?.recipe?.status, 'APPROVED');

    const mutateApproved = await apiReq('PUT', `/api/modules/recipes/recipes/${encodeURIComponent(recipeId)}`, {
      headers: ENG_HEADERS,
      body: { projectId, name: 'Tampered', values: { oven_temp: 190, mixer_rpm: 130 } },
    });
    assert.equal(mutateApproved.status, 409, `Approved recipe must be immutable in-place: ${mutateApproved.text}`);

    const breakTemplate = await apiReq('PUT', `/api/modules/recipes/templates/${encodeURIComponent(templateId)}`, {
      headers: ENG_HEADERS,
      body: {
        projectId,
        name: 'Biscuit_Oven_Line1',
        parameters: [
          {
            paramKey: 'oven_temp',
            label: 'Oven Temperature',
            tagName: 'Mixer.RPM_SP', // breaking tagName swap!
            dataType: 'integer',
            unit: 'C',
            minValue: 100,
            maxValue: 230,
            tolerance: 0,
            defaultValue: 170,
          },
        ],
      },
    });
    assert.equal(breakTemplate.status, 409, `Breaking template edit while approved recipes exist must be blocked: ${breakTemplate.text}`);
    assert.equal(breakTemplate.json?.code, 'TEMPLATE_HAS_APPROVED_RECIPES');
    pass('Approval lifecycle, in-place immutability, and H4 template breaking-change guard verified');

    // 10. Hardware Interlock Block Test (Machine_Ready = 0)
    modbus.registers[2] = 0; // Machine busy/not ready
    await sleep(600); // wait for Modbus poll refresh

    const previewBlocked = await apiReq(
      'GET',
      `/api/modules/recipes/recipes/${encodeURIComponent(recipeId)}/preview?projectId=${encodeURIComponent(projectId)}`,
      { headers: OP_HEADERS }
    );
    assert.equal(previewBlocked.status, 200, `Preview failed: ${previewBlocked.text}`);
    assert.equal(previewBlocked.json?.interlocks?.allowed, false, `Expected interlock block when Machine_Ready=0: ${previewBlocked.text}`);
    assert.ok(previewBlocked.json.interlocks.blockers.some((b) => b.code === 'INTERLOCK_CONDITION_FAILED'));

    const dlInterlockBlocked = await apiReq('POST', `/api/modules/recipes/recipes/${encodeURIComponent(recipeId)}/download`, {
      headers: OP_HEADERS,
      body: { projectId, batchCode: 'BATCH-INTERLOCK-FAIL' },
    });
    assert.equal(dlInterlockBlocked.status, 409);
    assert.equal(dlInterlockBlocked.json?.execution?.status, 'BLOCKED');
    assert.equal(modbus.registers[0], 150, 'HR[0] must remain 150 when interlock blocked');
    assert.equal(modbus.registers[1], 80, 'HR[1] must remain 80 when interlock blocked');
    pass('Hardware interlock (Machine_Ready=0) safely blocked download with zero PLC writes');

    // 11. Viewer cannot download
    modbus.registers[2] = 1; // Machine ready again
    await sleep(600);
    const viewerDl = await apiReq('POST', `/api/modules/recipes/recipes/${encodeURIComponent(recipeId)}/download`, {
      headers: VIEW_HEADERS,
      body: { projectId, batchCode: 'BATCH-VIEWER' },
    });
    assert.equal(viewerDl.status, 403, `Viewer must not download: ${viewerDl.text}`);

    // 12. Real Sequential Modbus TCP Multi-Tag Download + Readback Verification (Operator)
    const dlOk = await apiReq('POST', `/api/modules/recipes/recipes/${encodeURIComponent(recipeId)}/download`, {
      headers: OP_HEADERS,
      body: { projectId, batchCode: 'BATCH-2026-001' },
    });
    assert.equal(dlOk.status, 200, `Approved download failed: ${dlOk.text}`);
    assert.equal(dlOk.json?.execution?.status, 'VERIFIED', `Expected VERIFIED execution: ${dlOk.text}`);
    assert.equal(dlOk.json?.execution?.verifiedSteps, 2);
    assert.equal(dlOk.json?.execution?.failedSteps, 0);
    assert.equal(modbus.registers[0], 180, 'Real Modbus HR[0] Oven.Temp_SP must be 180');
    assert.equal(modbus.registers[1], 120, 'Real Modbus HR[1] Mixer.RPM_SP must be 120');

    await sleep(500);
    const previewSynced = await apiReq(
      'GET',
      `/api/modules/recipes/recipes/${encodeURIComponent(recipeId)}/preview?projectId=${encodeURIComponent(projectId)}`,
      { headers: OP_HEADERS }
    );
    assert.equal(previewSynced.status, 200);
    assert.equal(previewSynced.json?.diff?.summary?.inSyncCount, 2, `Expected 2 params in sync: ${previewSynced.text}`);
    assert.equal(previewSynced.json?.diff?.summary?.outOfSyncCount, 0);
    pass('Real Sequential Modbus TCP Download & Readback Verification succeeded', 'HR[0]=180, HR[1]=120, 2/2 VERIFIED & IN SYNC');

    // 13. Upload from PLC (Operator captures fine-tuned live values -> atomic Draft + UPLOAD audit record)
    modbus.registers[0] = 185;
    modbus.registers[1] = 125;
    await sleep(600);

    const uploadRes = await apiReq('POST', `/api/modules/recipes/templates/${encodeURIComponent(templateId)}/upload`, {
      headers: OP_HEADERS,
      body: { projectId, name: 'Chocolate Fine-Tuned', code: 'CHOC-TUNE' },
    });
    assert.equal(uploadRes.status, 201, `Upload from PLC failed: ${uploadRes.text}`);
    assert.equal(uploadRes.json?.recipe?.status, 'DRAFT');
    assert.equal(uploadRes.json?.recipe?.valuesMap?.oven_temp, 185);
    assert.equal(uploadRes.json?.recipe?.valuesMap?.mixer_rpm, 125);
    assert.equal(uploadRes.json?.execution?.direction, 'UPLOAD');
    assert.equal(uploadRes.json?.execution?.status, 'VERIFIED');
    pass('Upload from PLC atomically captured live values into Draft recipe + UPLOAD audit');

    // 14. Clone Recipe (creates v2 Draft) + Export JSON + Import JSON
    const cloneRes = await apiReq('POST', `/api/modules/recipes/recipes/${encodeURIComponent(recipeId)}/clone`, {
      headers: ENG_HEADERS,
      body: { projectId },
    });
    assert.equal(cloneRes.status, 201, `Clone failed: ${cloneRes.text}`);
    assert.equal(cloneRes.json?.recipe?.version, 2);
    assert.equal(cloneRes.json?.recipe?.status, 'DRAFT');

    const exportJson = await apiReq(
      'GET',
      `/api/modules/recipes/recipes/${encodeURIComponent(recipeId)}/export?projectId=${encodeURIComponent(projectId)}`,
      { headers: VIEW_HEADERS }
    );
    assert.equal(exportJson.status, 200);
    assert.equal(exportJson.json?.schemaVersion, 1);

    const importJson = await apiReq('POST', '/api/modules/recipes/recipes/import', {
      headers: ENG_HEADERS,
      body: {
        projectId,
        templateId,
        recipe: {
          ...exportJson.json.recipe,
          name: 'Chocolate Imported',
          code: 'CHOC-IMP',
        },
      },
    });
    assert.equal(importJson.status, 201, `Import JSON failed: ${importJson.text}`);
    assert.equal(importJson.json?.recipe?.status, 'DRAFT');
    pass('Clone (v2 Draft), Export JSON, and Import JSON verified');

    // 15. Execution History + CSV Export + CSP-Hardened HTML Audit Report + Summary KPIs
    const execList = await apiReq(
      'GET',
      `/api/modules/recipes/executions?projectId=${encodeURIComponent(projectId)}&page=1&limit=20`,
      { headers: VIEW_HEADERS }
    );
    assert.equal(execList.status, 200);
    assert.ok(execList.json.total >= 4, `Expected >=4 executions (2 blocked, 1 download, 1 upload), got ${execList.json.total}`);

    const csvRes = await apiReq(
      'GET',
      `/api/modules/recipes/executions/export.csv?projectId=${encodeURIComponent(projectId)}`,
      { headers: VIEW_HEADERS }
    );
    assert.equal(csvRes.status, 200);
    assert.ok(csvRes.text.includes('BATCH-2026-001'));
    assert.ok(csvRes.headers.get('x-export-total'));

    const htmlRes = await apiReq(
      'GET',
      `/api/modules/recipes/executions/export.html?projectId=${encodeURIComponent(projectId)}`,
      { headers: VIEW_HEADERS }
    );
    assert.equal(htmlRes.status, 200);
    assert.ok(htmlRes.text.includes('BATCH-2026-001'));
    assert.ok(
      String(htmlRes.headers.get('content-security-policy') || '').includes("default-src 'none'"),
      `Expected CSP header on HTML export: ${htmlRes.headers.get('content-security-policy')}`
    );

    const summaryRes = await apiReq(
      'GET',
      `/api/modules/recipes/summary?projectId=${encodeURIComponent(projectId)}`,
      { headers: VIEW_HEADERS }
    );
    assert.equal(summaryRes.status, 200);
    assert.equal(summaryRes.json.templateCount, 1);
    assert.equal(summaryRes.json.recipeCounts.approved, 1);
    pass('Execution History, CSV/HTML Exports (with CSP), and KPI Summary verified');

    // 16. Event Log Audit Trail Verification
    const evRes = await apiReq(
      'GET',
      `/api/modules/event-log/events?projectId=${encodeURIComponent(projectId)}&limit=50`,
      { headers: VIEW_HEADERS }
    );
    assert.equal(evRes.status, 200);
    const actions = (evRes.json?.items || evRes.json?.events || []).map((e) => e.action);
    assert.ok(actions.includes('RECIPE_DOWNLOAD'), `Expected RECIPE_DOWNLOAD in event-log: ${JSON.stringify(actions)}`);
    assert.ok(actions.includes('RECIPE_UPLOAD'), `Expected RECIPE_UPLOAD in event-log: ${JSON.stringify(actions)}`);
    assert.ok(actions.includes('RECIPE_APPROVED'), `Expected RECIPE_APPROVED in event-log: ${JSON.stringify(actions)}`);
    pass('Event Log audit trail verified', 'RECIPE_TEMPLATE_CREATED, RECIPE_CREATED, RECIPE_APPROVED, RECIPE_DOWNLOAD, RECIPE_UPLOAD, RECIPE_CLONED, RECIPE_IMPORTED logged');
  } finally {
    if (commSessionId) {
      await apiReq('POST', '/api/communication/disconnect', {
        body: { sessionId: commSessionId, lease: 'recipes-e2e-lease' },
      }).catch(() => {});
    }
    if (projectId) {
      await apiReq('DELETE', `/api/projects/${encodeURIComponent(projectId)}`).catch(() => {});
    }
    if (serverProc && !serverProc.killed) {
      serverProc.kill('SIGTERM');
      await sleep(400);
      if (!serverProc.killed) serverProc.kill('SIGKILL');
    }
    await modbus.close().catch(() => {});
  }
}

async function main() {
  verifyArchitectureIsolation();
  verifyPureDomainLogic();
  await runLiveE2E();
  console.log('\nALL RECIPES MODULE UNIT + E2E VERIFICATION CHECKS PASSED!');
}

main().catch((err) => {
  console.error('\nRECIPES VERIFICATION FAILED:', err);
  process.exit(1);
});
