// Verification Suite: ISA-101 Live Popup Faceplate Profiles, Configurator Schema,
// Data-Type/Hex/Scaling Coercion, Role-Based Access, and Standalone Admin Persistence.

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { fileURLToPath } from 'node:url';

import {
  FACEPLATE_DATA_TYPES,
  FACEPLATE_PROFILES,
  FACEPLATE_SLOT_STYLES,
  MAX_FACEPLATE_KPIS,
  MAX_FACEPLATE_SLOTS,
  buildComponentFaceplateModel,
  coerceFaceplateSlotWriteValue,
  createDynamicCommandSlot,
  createDynamicKpiRow,
  createDynamicSetpointSlot,
  inferDefaultFaceplateProfile,
  normalizeFaceplateConfig,
  resolveFaceplateUiAccess,
} from '../modules/design-studio/domain/faceplateModel.js';
import { createModule } from '../modules/design-studio/service.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function createMockReq(method, url, { body = null, rbacSession = null } = {}) {
  const req = new EventEmitter();
  req.method = method;
  req.url = url;
  req.headers = { 'content-type': 'application/json' };
  if (rbacSession) req.rbacSession = rbacSession;
  if (body !== null) {
    queueMicrotask(() => {
      req.emit('data', Buffer.from(JSON.stringify(body), 'utf8'));
      req.emit('end');
    });
  } else {
    queueMicrotask(() => req.emit('end'));
  }
  return req;
}

function createMockRes() {
  const headers = new Map();
  const chunks = [];
  const res = new EventEmitter();
  res.statusCode = 200;
  res.writableEnded = false;
  res.setHeader = (k, v) => headers.set(String(k).toLowerCase(), v);
  res.getHeader = (k) => headers.get(String(k).toLowerCase());
  res.writeHead = (code, hdrs = {}) => {
    res.statusCode = code;
    for (const [k, v] of Object.entries(hdrs)) res.setHeader(k, v);
  };
  res.write = (c) => { chunks.push(Buffer.isBuffer(c) ? c.toString('utf8') : String(c)); return true; };
  res.end = (c) => { if (c !== undefined) res.write(c); res.writableEnded = true; res.emit('close'); };
  res.getJson = () => JSON.parse(chunks.join(''));
  return res;
}

async function run() {
  console.log('1. Testing profile inference (VFD, Siemens Servo, Valve, PID, Sensor)...');
  assert.equal(inferDefaultFaceplateProfile({ label: 'P-102' }, [{ name: 'vfd-siemens-v20-slave-3' }]), 'vfd');
  assert.equal(inferDefaultFaceplateProfile({ label: 'Axis-1' }, [{ name: 'siemens-v90-servo-1', model: 'SINAMICS V90' }]), 'servo');
  assert.equal(inferDefaultFaceplateProfile({ label: 'XV-104 Control Valve' }, []), 'valve');
  assert.equal(inferDefaultFaceplateProfile({ label: 'Boiler Temp PID' }, []), 'pid');
  assert.equal(
    inferDefaultFaceplateProfile({ label: 'PT-101 Pressure Transmitter' }, [], [{ tag: 'PT101', access: 'read' }]),
    'monitor'
  );
  console.log('   PASS: Smart profile inference verified.');

  console.log('2. Testing dynamic KPIs/commands/setpoints, deletion/empty preservation, starter fallback, factories & image XSS sanitization...');
  {
    assert.equal(MAX_FACEPLATE_KPIS, 32, 'MAX_FACEPLATE_KPIS must be 32');
    assert.equal(MAX_FACEPLATE_SLOTS, 32, 'MAX_FACEPLATE_SLOTS must be 32');
    assert.deepEqual([...FACEPLATE_SLOT_STYLES], ['run', 'stop', 'reset', 'neutral']);

    // 2a. Custom command buttons (all styles), multiple setpoints, 6 KPIs, and image XSS sanitization
    const cfg = normalizeFaceplateConfig({
      profile: 'vfd',
      showImage: true,
      imageDataUrl: 'javascript:alert(1)',
      kpis: [
        { id: 'kpi_1', label: 'Actual Freq', tagKey: 'V20.ACT_FREQ', dataType: 'INT16', scale: 0.01, decimals: 1, unit: 'Hz', kind: 'freq' },
        { id: 'kpi_2', label: 'Motor Current', tagKey: 'V20.ACT_CURR', dataType: 'INT16', scale: 0.1, decimals: 1, unit: 'A', kind: 'current' },
        { id: 'kpi_3', label: 'Fault State', tagKey: 'V20.ZSW1', dataType: 'UINT16', scale: 1, decimals: 0, unit: '', kind: 'status' },
        { id: 'kpi_4', label: 'DC Bus Voltage', tagKey: 'V20.DC_BUS', dataType: 'UINT16', scale: 1, decimals: 0, unit: 'V', kind: 'pv' },
        { id: 'kpi_5', label: 'Motor Temp', tagKey: 'V20.TEMP', dataType: 'FLOAT32', scale: 1, decimals: 1, unit: 'C', kind: 'pv' },
        { id: 'kpi_6', label: 'Output Power', tagKey: 'V20.KW', dataType: 'FLOAT32', scale: 1, decimals: 2, unit: 'kW', kind: 'aux' },
      ],
      slots: [
        { slotId: 'run', kind: 'command', style: 'run', label: 'START PUMP', tagKey: 'V20.STW1', dataType: 'UINT16', writeValue: '0x047F', writeMode: 'direct', confirmRequired: false },
        { slotId: 'stop', kind: 'command', style: 'stop', label: 'HALT', tagKey: 'V20.STW1', dataType: 'UINT16', writeValue: '0x047E', writeMode: 'direct', confirmRequired: true },
        { slotId: 'reset', kind: 'command', style: 'reset', label: 'FAULT ACK', tagKey: 'V20.STW1', dataType: 'UINT16', writeValue: '0x04FE', writeMode: 'pulse', pulseMs: 600, releaseValue: '0x047E' },
        { slotId: 'jog_fwd', kind: 'command', style: 'neutral', label: 'JOG FWD', tagKey: 'V20.STW1', dataType: 'UINT16', writeValue: '0x057F', writeMode: 'pulse', pulseMs: 300, releaseValue: '0x047E' },
        { slotId: 'purge_btn', kind: 'command', style: 'invalid_style', label: 'PURGE', tagKey: 'V20.PURGE', dataType: 'BOOL', writeValue: '1' },
        { slotId: 'freq', kind: 'setpoint', label: 'FREQ HZ', tagKey: 'V20.HSW', dataType: 'INT16', min: 0, max: 50, rawMin: 0, rawMax: 16384, useScaling: true, unit: 'Hz', operatorAccess: 'readonly' },
        { slotId: 'torque_lim', kind: 'setpoint', label: 'TORQUE LIM', tagKey: 'V20.TORQ_SP', dataType: 'FLOAT32', min: 10, max: 150, unit: '%', operatorAccess: 'write' },
      ],
    });
    assert.equal(cfg.kpis.length, 6, 'All 6 dynamic KPI rows must be preserved');
    assert.deepEqual(cfg.kpis.map((k) => k.id), ['kpi_1', 'kpi_2', 'kpi_3', 'kpi_4', 'kpi_5', 'kpi_6']);
    assert.equal(cfg.slots.length, 7, 'All 5 command buttons + 2 setpoints must be preserved');
    assert.deepEqual(cfg.slots.map((s) => s.slotId), ['run', 'stop', 'reset', 'jog_fwd', 'purge_btn', 'freq', 'torque_lim']);
    assert.equal(cfg.slots[0].label, 'START PUMP');
    assert.equal(cfg.slots[0].style, 'run');
    assert.equal(cfg.slots[1].style, 'stop');
    assert.equal(cfg.slots[2].style, 'reset');
    assert.equal(cfg.slots[2].writeMode, 'pulse');
    assert.equal(cfg.slots[2].pulseMs, 600);
    assert.equal(cfg.slots[3].style, 'neutral');
    assert.equal(cfg.slots[3].label, 'JOG FWD');
    assert.equal(cfg.slots[4].style, 'neutral', 'Unknown command style must normalize to neutral');
    assert.equal(cfg.slots[5].kind, 'setpoint');
    assert.equal(cfg.slots[6].kind, 'setpoint');
    assert.equal(cfg.slots[6].operatorAccess, 'write');
    assert.equal(cfg.slots[6].operatorVisible, true);
    assert.equal(cfg.imageDataUrl, '', 'Unsafe javascript: URL must be rejected');

    // Reject SVG data URL XSS vector as well; accept safe PNG data URL & safe relative path
    const svgXssCfg = normalizeFaceplateConfig({
      profile: 'vfd',
      showImage: true,
      imageDataUrl: 'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+',
    });
    assert.equal(svgXssCfg.imageDataUrl, '', 'Unsafe data:image/svg+xml URL must be rejected');

    const relImgCfg = normalizeFaceplateConfig({
      profile: 'vfd',
      showImage: true,
      imageDataUrl: '/assets/devices/pump-p102.png',
    });
    assert.equal(relImgCfg.imageDataUrl, '/assets/devices/pump-p102.png');

    // 2b. Verify MAX_FACEPLATE_KPIS (32) and MAX_FACEPLATE_SLOTS (32) hard caps
    const overCapCfg = normalizeFaceplateConfig({
      profile: 'vfd',
      kpis: Array.from({ length: 40 }, (_, i) => ({ id: `k_${i + 1}`, label: `KPI ${i + 1}`, tagKey: `TAG_${i + 1}` })),
      slots: Array.from({ length: 40 }, (_, i) => ({
        slotId: `btn_${i + 1}`,
        kind: i % 4 === 0 ? 'setpoint' : 'command',
        label: `Slot ${i + 1}`,
        tagKey: `CMD_${i + 1}`,
      })),
    });
    assert.equal(overCapCfg.kpis.length, MAX_FACEPLATE_KPIS, 'KPIs must be capped at MAX_FACEPLATE_KPIS (32)');
    assert.equal(overCapCfg.slots.length, MAX_FACEPLATE_SLOTS, 'Slots must be capped at MAX_FACEPLATE_SLOTS (32)');

    // 2c. Deleting unwanted rows (partial deletion and full empty arrays []) must NOT re-insert profile defaults
    const partialDeleteCfg = normalizeFaceplateConfig({
      profile: 'vfd',
      // Deleted Level PV KPI (leaving 2 KPIs)
      kpis: [
        { id: 'kpi_1', label: 'Actual Freq', tagKey: 'V20.ACT_FREQ', unit: 'Hz', kind: 'freq' },
        { id: 'kpi_2', label: 'Motor Current', tagKey: 'V20.ACT_CURR', unit: 'A', kind: 'current' },
      ],
      // Deleted RESET button and FREQ setpoint (leaving only RUN & STOP)
      slots: [
        { slotId: 'run', kind: 'command', style: 'run', label: 'RUN', tagKey: 'V20.STW1', dataType: 'UINT16', writeValue: '0x047F' },
        { slotId: 'stop', kind: 'command', style: 'stop', label: 'STOP', tagKey: 'V20.STW1', dataType: 'UINT16', writeValue: '0x047E' },
      ],
    });
    assert.equal(partialDeleteCfg.kpis.length, 2, 'Deleted KPI must not be re-inserted');
    assert.deepEqual(partialDeleteCfg.kpis.map((k) => k.id), ['kpi_1', 'kpi_2']);
    assert.equal(partialDeleteCfg.slots.length, 2, 'Deleted RESET and SETPOINT slots must not be re-inserted');
    assert.deepEqual(partialDeleteCfg.slots.map((s) => s.slotId), ['run', 'stop']);

    const emptyAllCfg = normalizeFaceplateConfig({
      profile: 'vfd',
      kpis: [],
      slots: [],
    });
    assert.deepEqual(emptyAllCfg.kpis, [], 'Explicit empty kpis: [] must be preserved as 0 KPIs');
    assert.deepEqual(emptyAllCfg.slots, [], 'Explicit empty slots: [] must be preserved as 0 slots');

    // 2d. Starter template fallback when slots/kpis are omitted (undefined) on unconfigured node or profile reset
    const safeImgCfg = normalizeFaceplateConfig({
      profile: 'servo',
      showImage: true,
      imageDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    });
    assert.equal(safeImgCfg.imageDataUrl, 'data:image/png;base64,iVBORw0KGgo=');
    assert.deepEqual(safeImgCfg.slots.map((s) => s.slotId), ['run', 'stop', 'reset', 'speed']);
    assert.equal(safeImgCfg.kpis.length, FACEPLATE_PROFILES.servo.defaultKpis.length);

    const profileResetCfg = normalizeFaceplateConfig({
      profile: 'vfd',
      slots: undefined,
      kpis: undefined,
    });
    assert.deepEqual(profileResetCfg.slots.map((s) => s.slotId), ['run', 'stop', 'reset', 'freq']);
    assert.equal(profileResetCfg.kpis.length, FACEPLATE_PROFILES.vfd.defaultKpis.length);

    const unconfiguredNodeCfg = normalizeFaceplateConfig(null, {
      node: { label: 'XV-201 Control Valve' },
      devices: [],
      tags: [],
    });
    assert.equal(unconfiguredNodeCfg.profile, 'valve');
    assert.deepEqual(unconfiguredNodeCfg.slots.map((s) => s.slotId), ['open', 'close', 'reset', 'position']);
    assert.equal(unconfiguredNodeCfg.kpis.length, 3);

    // 2e. Dynamic factories & safe ID sanitization/deduplication
    const kpiRow1 = createDynamicKpiRow([]);
    const kpiRow2 = createDynamicKpiRow([kpiRow1]);
    const kpiRowSanitized = createDynamicKpiRow([kpiRow1, kpiRow2], { id: '  Level PV!!@# ', label: 'Level PV' });
    const kpiRowDup = createDynamicKpiRow([kpiRow1, kpiRow2, kpiRowSanitized], { id: 'Level PV!!@#' });
    assert.equal(kpiRow1.id, 'kpi_1');
    assert.equal(kpiRow2.id, 'kpi_2');
    assert.equal(kpiRowSanitized.id, 'Level_PV');
    assert.equal(kpiRowDup.id, 'Level_PV_2');

    const cmd1 = createDynamicCommandSlot([]);
    const cmd2 = createDynamicCommandSlot([cmd1]);
    const cmdSanitized = createDynamicCommandSlot([cmd1, cmd2], { slotId: 'Jog Forward!@#', label: 'JOG FWD', style: 'neutral' });
    const cmdDup = createDynamicCommandSlot([cmd1, cmd2, cmdSanitized], { slotId: 'Jog Forward!@#' });
    assert.equal(cmd1.slotId, 'cmd_1');
    assert.equal(cmd1.kind, 'command');
    assert.equal(cmd2.slotId, 'cmd_2');
    assert.equal(cmdSanitized.slotId, 'jog_forward');
    assert.equal(cmdDup.slotId, 'jog_forward_2');

    const sp1 = createDynamicSetpointSlot([]);
    const sp2 = createDynamicSetpointSlot([sp1]);
    const spDup = createDynamicSetpointSlot([sp1, sp2], { slotId: 'sp_1', label: 'Pressure SP' });
    assert.equal(sp1.slotId, 'sp_1');
    assert.equal(sp1.kind, 'setpoint');
    assert.equal(sp1.writeMode, 'setpoint');
    assert.equal(sp2.slotId, 'sp_2');
    assert.equal(spDup.slotId, 'sp_1_2');

    // normalizeFaceplateConfig deduplicates duplicate IDs in raw input arrays
    const dedupCfg = normalizeFaceplateConfig({
      profile: 'vfd',
      kpis: [
        { id: 'Temp PV!', label: 'Temp 1' },
        { id: 'Temp PV!', label: 'Temp 2' },
        { label: 'Auto KPI' },
      ],
      slots: [
        { slotId: 'Jog!', kind: 'command', label: 'JOG 1' },
        { slotId: 'Jog!', kind: 'command', label: 'JOG 2' },
        { slotId: 'Sp Main', kind: 'setpoint', label: 'SP 1' },
        { slotId: 'Sp Main', kind: 'setpoint', label: 'SP 2' },
      ],
    });
    assert.deepEqual(dedupCfg.kpis.map((k) => k.id), ['Temp_PV', 'Temp_PV_2', 'kpi_1']);
    assert.deepEqual(dedupCfg.slots.map((s) => s.slotId), ['jog', 'jog_2', 'sp_main', 'sp_main_2']);
  }
  console.log('   PASS: Dynamic KPIs/slots, 32-item caps, empty preservation, starter fallback, factories & image sanitization verified.');

  console.log('3. Testing data-type coercion, hex parsing, bounds, and engineering-to-raw scaling...');
  {
    assert.equal(FACEPLATE_DATA_TYPES.includes('UINT16'), true);
    const hexOk = coerceFaceplateSlotWriteValue({ slotId: 'run', kind: 'command', dataType: 'UINT16', writeValue: '0x047F' });
    assert.equal(hexOk.ok, true);
    assert.equal(hexOk.value, 1151);

    const boolOk = coerceFaceplateSlotWriteValue({ slotId: 'run', kind: 'command', dataType: 'BOOL', writeValue: '1' });
    assert.equal(boolOk.ok, true);
    assert.equal(boolOk.value, true);

    const uintErr = coerceFaceplateSlotWriteValue({ slotId: 'run', kind: 'command', dataType: 'UINT16', writeValue: '-5' });
    assert.equal(uintErr.ok, false);

    const spScaled = coerceFaceplateSlotWriteValue(
      { slotId: 'freq', kind: 'setpoint', label: 'FREQ', dataType: 'INT16', min: 0, max: 50, rawMin: 0, rawMax: 16384, useScaling: true, unit: 'Hz' },
      '25'
    );
    assert.equal(spScaled.ok, true);
    assert.equal(spScaled.value, 8192);
    assert.equal(spScaled.engineeringValue, 25);

    const spOver = coerceFaceplateSlotWriteValue(
      { slotId: 'freq', kind: 'setpoint', label: 'FREQ', dataType: 'INT16', min: 0, max: 50, unit: 'Hz' },
      '65'
    );
    assert.equal(spOver.ok, false);
  }
  console.log('   PASS: Data type coercion, hex literals, and scaling verified.');

  console.log('4. Testing Role-Based UI Access (Admin / Publisher / Engineer vs Operator vs Viewer)...');
  {
    const admin = resolveFaceplateUiAccess('admin');
    assert.equal(admin.isAdminRole, true);
    assert.equal(admin.canEditConfig, true);
    assert.equal(admin.canSeeDiagnostics, true);
    assert.equal(admin.canSeeAuditLog, true);
    assert.equal(admin.canWriteSetpoints, true);
    assert.equal(admin.canWriteCommands, true);

    const pub = resolveFaceplateUiAccess('publisher');
    assert.equal(pub.isAdminRole, true);
    assert.equal(pub.canEditConfig, true);

    const op = resolveFaceplateUiAccess('operator', { allowOperatorCommWrite: true });
    assert.equal(op.isAdminRole, false);
    assert.equal(op.isOperatorRole, true);
    assert.equal(op.canEditConfig, false);
    assert.equal(op.canSeeDiagnostics, false);
    assert.equal(op.canSeeAuditLog, false);
    assert.equal(op.canWriteSetpoints, false);
    assert.equal(op.canWriteCommands, true);

    const viewer = resolveFaceplateUiAccess('viewer');
    assert.equal(viewer.canWriteCommands, false);
    assert.equal(viewer.canEditConfig, false);
  }
  console.log('   PASS: RBAC UI matrix verified.');

  console.log('5. Testing buildComponentFaceplateModel live KPI evaluation (5+ KPIs) & machineState...');
  {
    const model = buildComponentFaceplateModel({
      node: {
        nodeId: 'p-102',
        label: 'P-102',
        deviceIds: ['vfd-1'],
        styleOverrides: {
          faceplateConfig: {
            profile: 'vfd',
            showImage: true,
            kpis: [
              { id: 'kpi_1', label: 'Actual Freq', tagKey: 'V20.ACT_FREQ', dataType: 'INT16', scale: 0.01, decimals: 1, unit: 'Hz', kind: 'freq' },
              { id: 'kpi_2', label: 'Motor Current', tagKey: 'V20.ACT_CURR', dataType: 'INT16', scale: 0.1, decimals: 1, unit: 'A', kind: 'current' },
              { id: 'kpi_3', label: 'Fault State', tagKey: 'V20.ZSW1', dataType: 'UINT16', scale: 1, decimals: 0, unit: '', kind: 'status' },
              { id: 'kpi_4', label: 'DC Bus', tagKey: 'V20.DC_BUS', dataType: 'UINT16', scale: 1, decimals: 0, unit: 'V', kind: 'pv' },
              { id: 'kpi_5', label: 'Bearing Temp', tagKey: 'V20.TEMP', dataType: 'FLOAT32', scale: 1, decimals: 1, unit: 'C', kind: 'pv' },
            ],
          },
        },
      },
      projectDevices: [{ id: 'vfd-1', name: 'vfd-siemens-v20-slave-3', protocol: 'modbus-rtu', comPort: 'COM4' }],
      projectTags: [
        { id: 'm1', tag: 'V20.ACT_FREQ', deviceId: 'vfd-1', protocol: 'modbus-rtu', access: 'read', dataType: 'INT16' },
        { id: 'm2', tag: 'V20.ACT_CURR', deviceId: 'vfd-1', protocol: 'modbus-rtu', access: 'read', dataType: 'INT16' },
        { id: 'm3', tag: 'V20.ZSW1', deviceId: 'vfd-1', protocol: 'modbus-rtu', access: 'read', dataType: 'UINT16' },
        { id: 'm4', tag: 'V20.DC_BUS', deviceId: 'vfd-1', protocol: 'modbus-rtu', access: 'read', dataType: 'UINT16' },
        { id: 'm5', tag: 'V20.TEMP', deviceId: 'vfd-1', protocol: 'modbus-rtu', access: 'read', dataType: 'FLOAT32' },
      ],
      commSnapshot: {
        devices: [{ id: 'vfd-1', state: 'connected', desired: true, writeToken: 'tok1' }],
        tags: {
          'V20.ACT_FREQ': { value: 4250, quality: 'GOOD' },
          'V20.ACT_CURR': { value: 148, quality: 'GOOD' },
          'V20.ZSW1': { value: 0, quality: 'GOOD' },
          'V20.DC_BUS': { value: 540, quality: 'GOOD' },
          'V20.TEMP': { value: 62.4, quality: 'GOOD' },
        },
      },
      currentUserRole: 'operator',
      allowOperatorCommWrite: true,
    });
    assert.equal(model.kpiCards.length, 5, 'All 5 dynamic KPI cards must be evaluated without truncation');
    assert.equal(model.kpiCards[0].formattedValue, '42.5 Hz');
    assert.equal(model.kpiCards[1].formattedValue, '14.8 A');
    assert.equal(model.kpiCards[2].formattedValue, 'NO FAULT');
    assert.equal(model.kpiCards[3].formattedValue, '540 V');
    assert.equal(model.kpiCards[4].formattedValue, '62.4 C');
    assert.equal(model.machineState.code, 'RUNNING');
    assert.equal(model.uiAccess.isOperatorRole, true);
  }
  console.log('   PASS: Live KPI formatting (5 KPIs) and RUNNING state verified.');

  console.log('6. Testing standalone PUT /nodes/:nodeId/faceplate RBAC, dynamic persistence & restart overlay...');
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'ds-fp-test-'));
  try {
    writeFileSync(
      path.join(tmpDir, 'design-scene.json'),
      JSON.stringify({
        schema: 'merge-design-scene.v1',
        projectId: 'proj-1',
        scene: {
          id: 'scene-1',
          projectId: 'proj-1',
          name: 'Test Plant',
          nodes: [{ nodeId: 'p-102', componentId: 'pump', deviceIds: ['vfd-1'], label: 'P-102', styleOverrides: {} }],
          edges: [],
          bindings: [],
          logicRules: [],
        },
      }),
      'utf8'
    );

    const audits = [];
    const mod1 = createModule({
      mode: 'standalone',
      dataDir: tmpDir,
      projectId: 'proj-1',
      onAudit: (code, msg) => audits.push({ code, msg }),
    });

    // Operator MUST receive 403
    const opRes = createMockRes();
    await mod1.handleHttp(
      createMockReq('PUT', '/nodes/p-102/faceplate', {
        body: { faceplateConfig: { profile: 'vfd' } },
        rbacSession: { authenticated: true, user: { username: 'op1', roleName: 'operator', is_admin: false } },
      }),
      opRes,
      '/nodes/p-102/faceplate'
    );
    assert.equal(opRes.statusCode, 403, 'Operator must be denied faceplate editing');

    // Unauthenticated caller MUST also be denied (401 or 403)
    const anonRes = createMockRes();
    await mod1.handleHttp(
      createMockReq('PUT', '/nodes/p-102/faceplate', {
        body: { faceplateConfig: { profile: 'vfd' } },
      }),
      anonRes,
      '/nodes/p-102/faceplate'
    );
    assert.equal(anonRes.statusCode === 401 || anonRes.statusCode === 403, true, 'Unauthenticated faceplate edit must be rejected');

    // Admin MUST succeed: persist 5 dynamic KPIs, custom command buttons (including neutral style), and 2 setpoints
    const adminRes = createMockRes();
    await mod1.handleHttp(
      createMockReq('PUT', '/nodes/p-102/faceplate', {
        body: {
          faceplateConfig: {
            profile: 'vfd',
            showImage: true,
            kpis: [
              { id: 'kpi_1', label: 'Actual Freq', tagKey: 'V20.ACT_FREQ', dataType: 'INT16', scale: 0.01, unit: 'Hz', kind: 'freq' },
              { id: 'kpi_2', label: 'Motor Current', tagKey: 'V20.ACT_CURR', dataType: 'INT16', scale: 0.1, unit: 'A', kind: 'current' },
              { id: 'kpi_3', label: 'Fault State', tagKey: 'V20.ZSW1', dataType: 'UINT16', scale: 1, unit: '', kind: 'status' },
              { id: 'kpi_4', label: 'DC Bus', tagKey: 'V20.DC_BUS', dataType: 'UINT16', scale: 1, unit: 'V', kind: 'pv' },
              { id: 'kpi_5', label: 'Motor Temp', tagKey: 'V20.TEMP', dataType: 'FLOAT32', scale: 1, unit: 'C', kind: 'pv' },
            ],
            slots: [
              { slotId: 'run', kind: 'command', style: 'run', label: 'RUN VFD', tagKey: 'V20.STW1', dataType: 'UINT16', writeValue: '0x047F' },
              { slotId: 'stop', kind: 'command', style: 'stop', label: 'STOP VFD', tagKey: 'V20.STW1', dataType: 'UINT16', writeValue: '0x047E' },
              { slotId: 'jog_fwd', kind: 'command', style: 'neutral', label: 'JOG FWD', tagKey: 'V20.STW1', dataType: 'UINT16', writeValue: '0x057F', writeMode: 'pulse', pulseMs: 400, releaseValue: '0x047E' },
              { slotId: 'freq_sp', kind: 'setpoint', label: 'FREQ SP', tagKey: 'V20.HSW', dataType: 'INT16', min: 0, max: 50, rawMin: 0, rawMax: 16384, useScaling: true, unit: 'Hz', operatorAccess: 'readonly' },
              { slotId: 'torque_sp', kind: 'setpoint', label: 'TORQUE SP', tagKey: 'V20.TORQ', dataType: 'FLOAT32', min: 0, max: 120, unit: '%', operatorAccess: 'write' },
            ],
          },
          auditSummary: 'Admin configured dynamic KPIs, custom JOG button, and dual setpoints',
        },
        rbacSession: { authenticated: true, user: { username: 'superadmin', roleName: 'admin', is_admin: true } },
      }),
      adminRes,
      '/nodes/p-102/faceplate'
    );
    assert.equal(adminRes.statusCode, 200);
    const savedJson = adminRes.getJson();
    assert.equal(savedJson.ok, true);
    assert.equal(savedJson.faceplateConfig.kpis.length, 5, '5 dynamic KPIs must persist on server');
    assert.equal(savedJson.faceplateConfig.slots.length, 5, '3 command buttons + 2 setpoints must persist on server');
    assert.deepEqual(savedJson.faceplateConfig.slots.map((s) => s.slotId), ['run', 'stop', 'jog_fwd', 'freq_sp', 'torque_sp']);
    assert.equal(savedJson.faceplateConfig.slots[0].label, 'RUN VFD');
    assert.equal(savedJson.faceplateConfig.slots[2].style, 'neutral');
    assert.equal(savedJson.faceplateConfig.slots[4].kind, 'setpoint');
    assert.equal(audits.some((a) => a.code === 'DESIGN_FACEPLATE_UPDATED'), true);
    assert.equal(existsSync(path.join(tmpDir, 'faceplate-overrides.json')), true);
    mod1.dispose();

    // Restart standalone module and verify dynamic persisted override overlays onto GET /scene
    const mod2 = createModule({ mode: 'standalone', dataDir: tmpDir, projectId: 'proj-1' });
    const sceneRes = createMockRes();
    await mod2.handleHttp(createMockReq('GET', '/scene'), sceneRes, '/scene');
    assert.equal(sceneRes.statusCode, 200);
    const reloadedFp = sceneRes.getJson().scene.nodes[0].styleOverrides.faceplateConfig;
    assert.equal(reloadedFp.kpis.length, 5);
    assert.equal(reloadedFp.slots.length, 5);
    assert.deepEqual(reloadedFp.slots.map((s) => s.slotId), ['run', 'stop', 'jog_fwd', 'freq_sp', 'torque_sp']);
    assert.equal(reloadedFp.slots[0].label, 'RUN VFD');
    assert.equal(reloadedFp.showImage, true);

    // Admin deletes all setpoints and KPIs (0 KPIs, 0 setpoints, only 2 command buttons) and persists
    const trimRes = createMockRes();
    await mod2.handleHttp(
      createMockReq('PUT', '/nodes/p-102/faceplate', {
        body: {
          faceplateConfig: {
            profile: 'vfd',
            showImage: false,
            kpis: [],
            slots: [
              { slotId: 'run', kind: 'command', style: 'run', label: 'RUN ONLY', tagKey: 'V20.STW1', dataType: 'UINT16', writeValue: '0x047F' },
              { slotId: 'stop', kind: 'command', style: 'stop', label: 'STOP ONLY', tagKey: 'V20.STW1', dataType: 'UINT16', writeValue: '0x047E' },
            ],
          },
          auditSummary: 'Admin removed KPIs and setpoints',
        },
        rbacSession: { authenticated: true, user: { username: 'superadmin', roleName: 'admin', is_admin: true } },
      }),
      trimRes,
      '/nodes/p-102/faceplate'
    );
    assert.equal(trimRes.statusCode, 200);
    const trimmedJson = trimRes.getJson();
    assert.deepEqual(trimmedJson.faceplateConfig.kpis, [], '0 KPIs must persist without restoring defaults');
    assert.deepEqual(trimmedJson.faceplateConfig.slots.map((s) => s.slotId), ['run', 'stop'], 'Zero setpoints must persist without restoring defaults');
    mod2.dispose();

    // Restart again and confirm 0 KPIs and 0 setpoints survive restart intact
    const mod3 = createModule({ mode: 'standalone', dataDir: tmpDir, projectId: 'proj-1' });
    const sceneRes2 = createMockRes();
    await mod3.handleHttp(createMockReq('GET', '/scene'), sceneRes2, '/scene');
    assert.equal(sceneRes2.statusCode, 200);
    const reloadedTrimFp = sceneRes2.getJson().scene.nodes[0].styleOverrides.faceplateConfig;
    assert.deepEqual(reloadedTrimFp.kpis, []);
    assert.deepEqual(reloadedTrimFp.slots.map((s) => s.slotId), ['run', 'stop']);
    assert.equal(reloadedTrimFp.slots.filter((s) => s.kind === 'setpoint').length, 0);
    mod3.dispose();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
  console.log('   PASS: Standalone Admin RBAC, audit trail, dynamic/empty persistence & restart overlay verified.');

  console.log('7. Testing UI static/module contracts (faceplateConfigurator.js & faceplateModal.js)...');
  {
    const configuratorPath = path.resolve(__dirname, '../modules/design-studio/ui/faceplateConfigurator.js');
    const modalPath = path.resolve(__dirname, '../modules/design-studio/ui/faceplateModal.js');
    const configuratorSrc = readFileSync(configuratorPath, 'utf8');
    const modalSrc = readFileSync(modalPath, 'utf8');

    // faceplateConfigurator.js dynamic add/delete controls
    assert.equal(configuratorSrc.includes('id="dsFpcAddKpiBtn"') && configuratorSrc.includes('#dsFpcAddKpiBtn'), true, 'faceplateConfigurator.js must provide and bind #dsFpcAddKpiBtn');
    assert.equal(configuratorSrc.includes('id="dsFpcAddCmdBtn"') && configuratorSrc.includes('#dsFpcAddCmdBtn'), true, 'faceplateConfigurator.js must provide and bind #dsFpcAddCmdBtn');
    assert.equal(configuratorSrc.includes('id="dsFpcAddSpBtn"') && configuratorSrc.includes('#dsFpcAddSpBtn'), true, 'faceplateConfigurator.js must provide and bind #dsFpcAddSpBtn');
    assert.equal(configuratorSrc.includes('data-fpc-del-kpi') && configuratorSrc.includes('[data-fpc-del-kpi]'), true, 'faceplateConfigurator.js must provide and bind [data-fpc-del-kpi]');
    assert.equal(configuratorSrc.includes('data-fpc-del-slot') && configuratorSrc.includes('[data-fpc-del-slot]'), true, 'faceplateConfigurator.js must provide and bind [data-fpc-del-slot]');
    assert.equal(configuratorSrc.includes('createDynamicKpiRow'), true, 'faceplateConfigurator.js must use createDynamicKpiRow');
    assert.equal(configuratorSrc.includes('createDynamicCommandSlot'), true, 'faceplateConfigurator.js must use createDynamicCommandSlot');
    assert.equal(configuratorSrc.includes('createDynamicSetpointSlot'), true, 'faceplateConfigurator.js must use createDynamicSetpointSlot');
    assert.equal(/\.slice\(\s*0\s*,\s*3\s*\)/.test(configuratorSrc), false, 'faceplateConfigurator.js must not hardcode .slice(0, 3) on KPIs');

    // faceplateModal.js renders multiple setpoints and all KPIs (no hardcoded .slice(0, 3))
    assert.equal(/\.slice\(\s*0\s*,\s*3\s*\)/.test(modalSrc), false, 'faceplateModal.js must not hardcode .slice(0, 3) on KPIs');
    assert.equal(modalSrc.includes('visibleSpSlots.map('), true, 'faceplateModal.js must render all visible setpoints via visibleSpSlots.map(...)');
    assert.equal(modalSrc.includes('visibleKpiCards.map('), true, 'faceplateModal.js must render all visible KPIs via visibleKpiCards.map(...)');
    assert.equal(modalSrc.includes('for (const spSlot of spSlots)'), true, 'faceplateModal.js must patch live state across all setpoint slots');
    assert.equal(/\.find\(\s*\(\s*s\s*\)\s*=>\s*s\.kind\s*===\s*['"]setpoint['"]\s*\)/.test(modalSrc), false, 'faceplateModal.js must not limit control pane to a single setpoint via .find(...)');
  }
  console.log('   PASS: UI static/module contracts verified.');

  console.log('\nALL LIVE POPUP FACEPLATE PROFILE & RBAC VERIFICATION CHECKS PASSED!');
}

run().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
