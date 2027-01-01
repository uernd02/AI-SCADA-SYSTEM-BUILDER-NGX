// Automated verification suite for Design Studio Phase 4:
// - Pure faceplateModel.js domain logic (protocol routes, RBAC permissions, multi-device
//   model aggregation, shared-device impact, live snapshot merge, write validation, modal rect clamping)
// - api.js communication client (comm.* methods, write route allowlist, SSE stream handle)

import assert from 'node:assert/strict';

import {
  MAX_OPEN_FACEPLATES,
  buildComponentFaceplateModel,
  clampModalRect,
  resolveFaceplatePermissions,
  resolveProtocolWriteRoute,
  validateModalWriteValue,
} from '../modules/design-studio/domain/faceplateModel.js';
import { createStudioApi } from '../modules/design-studio/ui/api.js';

async function run() {
  // -------------------------------------------------------------------------
  // 1. Constants & resolveProtocolWriteRoute (all 11 protocols + aliases + unknown)
  // -------------------------------------------------------------------------
  console.log('1. Testing MAX_OPEN_FACEPLATES and resolveProtocolWriteRoute...');
  {
    assert.equal(MAX_OPEN_FACEPLATES, 4, 'MAX_OPEN_FACEPLATES must equal 4');

    const expectedCases = [
      ['siemens-s7', { route: 's7-write', kind: 's7', requiresConfirmed: false }],
      ['S7', { route: 's7-write', kind: 's7', requiresConfirmed: false }],
      ['s7-tcp', { route: 's7-write', kind: 's7', requiresConfirmed: false }],
      ['opc-ua', { route: 'opc-ua-write', kind: 'opc-ua', requiresConfirmed: true }],
      ['opc-ua-native', { route: 'opc-ua-write', kind: 'opc-ua', requiresConfirmed: true }],
      ['OPCUA', { route: 'opc-ua-write', kind: 'opc-ua', requiresConfirmed: true }],
      ['bacnet-mstp', { route: 'bacnet-write', kind: 'bacnet-mstp', requiresConfirmed: true }],
      ['bacnet', { route: 'bacnet-write', kind: 'bacnet-mstp', requiresConfirmed: true }],
      ['dnp3-tcp', { route: 'dnp3-tcp-write', kind: 'dnp3-tcp', requiresConfirmed: true }],
      ['dnp3-serial', { route: 'dnp3-serial-write', kind: 'dnp3-serial', requiresConfirmed: true }],
      ['ethernet-ip', { route: 'ethernet-ip-write', kind: 'ethernet-ip', requiresConfirmed: true }],
      ['ethernetip', { route: 'ethernet-ip-write', kind: 'ethernet-ip', requiresConfirmed: true }],
      ['raw-tcp', { route: 'raw-tcp-write', kind: 'raw-tcp', requiresConfirmed: true }],
      ['slmp-tcp', { route: 'slmp-write', kind: 'slmp-tcp', requiresConfirmed: true }],
      ['slmp', { route: 'slmp-write', kind: 'slmp-tcp', requiresConfirmed: true }],
      ['ethercat', { route: 'ethercat-write', kind: 'ethercat', requiresConfirmed: true }],
      ['mqtt', { route: 'mqtt-publish', kind: 'mqtt', requiresConfirmed: false }],
      ['modbus-tcp', { route: 'modbus-write', kind: 'modbus', requiresConfirmed: true }],
      ['modbus-rtu', { route: 'modbus-write', kind: 'modbus', requiresConfirmed: true }],
      ['modbus-ascii', { route: 'modbus-write', kind: 'modbus', requiresConfirmed: true }],
      ['modbus', { route: 'modbus-write', kind: 'modbus', requiresConfirmed: true }],
      ['custom-modbus-over-tls', { route: 'modbus-write', kind: 'modbus', requiresConfirmed: true }],
    ];

    for (const [proto, expected] of expectedCases) {
      assert.deepEqual(
        resolveProtocolWriteRoute(proto),
        expected,
        `Protocol "${proto}" should map to ${expected.route}`
      );
    }

    assert.equal(resolveProtocolWriteRoute('unknown-proto'), null);
    assert.equal(resolveProtocolWriteRoute('profibus-dp'), null);
    assert.equal(resolveProtocolWriteRoute(''), null);
    assert.equal(resolveProtocolWriteRoute(null), null);
    assert.equal(resolveProtocolWriteRoute(undefined), null);
  }
  console.log('   PASS: All 11 protocol routes, aliases, and unknown fallback verified.');

  // -------------------------------------------------------------------------
  // 2. resolveFaceplatePermissions (RBAC matrix)
  // -------------------------------------------------------------------------
  console.log('2. Testing resolveFaceplatePermissions...');
  {
    for (const role of ['admin', 'ADMIN', 'administrator', 'engineer', 'publisher']) {
      const p = resolveFaceplatePermissions(role);
      assert.equal(p.role, role.toLowerCase());
      assert.equal(p.canToggleConnection, true, `${role} must be able to toggle connection`);
      assert.equal(p.canWriteTags, true, `${role} must be able to write tags`);
    }

    const op = resolveFaceplatePermissions('Operator');
    assert.deepEqual(op, {
      role: 'operator',
      canToggleConnection: false,
      canWriteTags: true,
    });

    const opRestricted = resolveFaceplatePermissions('Operator', { allowOperatorCommWrite: false });
    assert.deepEqual(opRestricted, {
      role: 'operator',
      canToggleConnection: false,
      canWriteTags: false,
      writeDisabledReason: 'Engineer or Admin role required for direct comm writes',
    });

    const engStrict = resolveFaceplatePermissions('engineer', { allowOperatorCommWrite: false });
    assert.deepEqual(engStrict, {
      role: 'engineer',
      canToggleConnection: true,
      canWriteTags: true,
    });

    const viewer = resolveFaceplatePermissions('viewer');
    assert.deepEqual(viewer, {
      role: 'viewer',
      canToggleConnection: false,
      canWriteTags: false,
    });

    const empty = resolveFaceplatePermissions('');
    assert.deepEqual(empty, {
      role: 'viewer',
      canToggleConnection: false,
      canWriteTags: false,
    });

    const unknown = resolveFaceplatePermissions('guest');
    assert.deepEqual(unknown, {
      role: 'guest',
      canToggleConnection: false,
      canWriteTags: false,
    });
  }
  console.log('   PASS: RBAC permissions verified across admin/engineer/operator/viewer.');

  // -------------------------------------------------------------------------
  // 3. buildComponentFaceplateModel (multi-device, shared impact, 25 tags + 1 cross-device)
  // -------------------------------------------------------------------------
  console.log('3. Testing buildComponentFaceplateModel (3 devices, 25 tags + 1 cross-device bound tag)...');
  {
    const projectDevices = [
      {
        id: 'dev-plc-1',
        name: 'Main S7-1500 PLC',
        brand: 'Siemens',
        model: 'S7-1516-3 PN/DP',
        protocol: 'siemens-s7',
        host: '192.168.10.10',
        port: 102,
      },
      {
        id: 'dev-vfd-2',
        name: 'Pump VFD Drive',
        brand: 'ABB',
        model: 'ACS880',
        protocol: 'modbus-tcp',
        host: '192.168.10.22',
        port: 502,
      },
      {
        id: 'dev-meter-3',
        name: 'Incomer Energy Meter',
        brand: 'Schneider',
        model: 'PM8000',
        protocol: 'opc-ua',
        configurationStatus: 'incomplete',
      },
      {
        id: 'dev-ext-4',
        name: 'Header Telemetry RTU',
        brand: 'WAGO',
        model: 'PFC200',
        protocol: 'dnp3-tcp',
        endpointUrl: 'dnp3://192.168.10.50:20000',
      },
      {
        id: 'dev-ro-proto',
        name: 'Legacy Serial Scanner',
        brand: 'Acme',
        model: 'S1',
        protocol: 'custom-readonly-bus',
        comPort: 'COM4',
      },
    ];

    const projectTags = [];
    // 10 tags on PLC-1 (5 read-write, 5 read-only)
    for (let i = 1; i <= 10; i++) {
      projectTags.push({
        id: `m-plc-${i}`,
        tag: `PLC_TAG_${String(i).padStart(2, '0')}`,
        deviceId: 'dev-plc-1',
        address: `DB1,REAL${(i - 1) * 4}`,
        protocol: 'siemens-s7',
        access: i <= 5 ? 'read-write' : 'read',
        dataType: i === 1 ? 'bool' : 'float32',
        unit: i === 1 ? '' : 'bar',
        writeEnabled: i <= 5,
        writeMin: i === 1 ? null : 0,
        writeMax: i === 1 ? null : 100,
      });
    }
    // 8 tags on VFD-2 (4 read-write, 4 read-only)
    for (let i = 1; i <= 8; i++) {
      projectTags.push({
        id: `m-vfd-${i}`,
        tag: `VFD_TAG_${String(i).padStart(2, '0')}`,
        deviceId: 'dev-vfd-2',
        address: `4000${i}`,
        protocol: 'modbus-tcp',
        access: i <= 4 ? 'read-write' : 'read',
        dataType: 'float32',
        unit: 'Hz',
        writeEnabled: i <= 4,
        writeMin: 0,
        writeMax: 60,
      });
    }
    // 7 tags on Energy Meter-3 (all read-only, OPC-UA nodeId)
    for (let i = 1; i <= 7; i++) {
      projectTags.push({
        id: `m-mtr-${i}`,
        tag: `MTR_TAG_${String(i).padStart(2, '0')}`,
        deviceId: 'dev-meter-3',
        driverFields: { nodeId: `ns=2;s=Meter.Ch${i}` },
        protocol: 'opc-ua',
        access: 'read',
        dataType: 'float64',
        unit: 'kW',
        writeEnabled: false,
      });
    }
    // 1 cross-device tag on dev-ext-4 (total 25 device tags + 1 cross-device bound tag = 26)
    projectTags.push({
      id: 'm-ext-1',
      tag: 'HDR_BYPASS_CMD',
      deviceId: 'dev-ext-4',
      address: 'BO:1',
      protocol: 'dnp3-tcp',
      access: 'read-write',
      dataType: 'bool',
      writeEnabled: true,
    });
    // Add duplicate tag in projectTags to confirm deduplication guarantees zero duplicates
    projectTags.push({
      id: 'm-plc-1-dup',
      tag: 'PLC_TAG_01',
      deviceId: 'dev-plc-1',
      address: 'DB1,X0.0',
      protocol: 'siemens-s7',
      access: 'read-write',
      dataType: 'bool',
      writeEnabled: true,
    });

    const node = {
      nodeId: 'node-skid-pump-1',
      label: 'Booster Skid P-101',
      deviceIds: ['dev-plc-1', 'dev-vfd-2', 'dev-meter-3'],
    };

    const sceneNodes = [
      node,
      { nodeId: 'node-valve-2', label: 'Discharge Valve XV-102', deviceIds: ['dev-plc-1'] },
      { nodeId: 'node-tank-3', label: 'Surge Tank TK-103', deviceId: 'dev-plc-1' },
      { nodeId: 'node-other-4', label: 'Unrelated Blower', deviceIds: ['dev-ro-proto'] },
    ];

    const bindings = [
      {
        bindingId: 'bind-1',
        tagKey: 'PLC_TAG_01',
        config: { deviceId: 'dev-plc-1' },
      },
      {
        bindingId: 'bind-2',
        tagKey: 'PLC_TAG_02',
        config: { deviceId: 'dev-plc-1', writeGuard: { enabled: true, min: 10, max: 80 } },
      },
      {
        bindingId: 'bind-3',
        tagKey: 'PLC_TAG_03',
        config: { deviceId: 'dev-plc-1', writeGuard: { enabled: false } },
      },
      {
        bindingId: 'bind-cross-1',
        tagKey: 'HDR_BYPASS_CMD',
        config: {}, // deviceId resolved via matched mapping!
      },
      // Other-node binding sharing dev-ext-4 via matched mapping (LOW-2)
      {
        bindingId: 'bind-other-cross',
        nodeId: 'node-other-4',
        tagKey: 'HDR_BYPASS_CMD',
        config: {},
      },
      // Other-node binding duplicating dev-plc-1 already shared via node-valve-2.deviceIds (dedupe check)
      {
        bindingId: 'bind-other-plc-dup',
        nodeId: 'node-valve-2',
        tagKey: 'PLC_TAG_01',
        config: { deviceId: 'dev-plc-1' },
      },
    ];

    const commSnapshot = {
      devices: [
        { id: 'dev-plc-1', state: 'connected', desired: true, writeToken: 'tok-plc-abc', error: '' },
        { id: 'dev-vfd-2', state: 'disconnected', desired: false, writeToken: '', error: 'ECONNREFUSED' },
        { id: 'dev-meter-3', state: 'disconnected', writeToken: '', error: '' },
        { id: 'dev-ext-4', state: 'connected', desired: true, writeToken: 'tok-ext-xyz', error: '' },
      ],
      tags: {
        PLC_TAG_01: { value: true, quality: 'GOOD', lastSample: 1750000010000, error: '' },
        PLC_TAG_02: { value: 42.5, quality: 'GOOD', lastSample: 1750000010500, error: '' },
        VFD_TAG_01: { value: null, quality: 'BAD', lastSample: 1750000001000, error: 'Device offline' },
      },
    };

    const liveValues = new Map([
      // Should be overridden by commSnapshot.tags.PLC_TAG_02
      ['PLC_TAG_02', { value: 999.9, quality: 'STALE', timestampMs: 1750000000000 }],
      // Should be used since commSnapshot.tags does not contain HDR_BYPASS_CMD
      ['HDR_BYPASS_CMD', { value: false, quality: 'GOOD', timestampMs: 1750000012000 }],
    ]);

    const model = buildComponentFaceplateModel({
      node,
      sceneNodes,
      projectDevices,
      projectTags,
      bindings,
      commSnapshot,
      liveValues,
      currentUserRole: 'engineer',
    });

    assert.equal(model.nodeId, 'node-skid-pump-1');
    assert.equal(model.nodeLabel, 'Booster Skid P-101');
    assert.equal(model.permissions.canToggleConnection, true);
    assert.equal(model.permissions.canWriteTags, true);

    // 3 assigned devices + 1 cross-device resolved from binding's matched mapping
    assert.equal(model.devices.length, 4);
    assert.deepEqual(
      model.devices.map((d) => d.id),
      ['dev-plc-1', 'dev-vfd-2', 'dev-meter-3', 'dev-ext-4']
    );

    const plcDev = model.devices[0];
    assert.equal(plcDev.connected, true);
    assert.equal(plcDev.desired, true);
    assert.equal(plcDev.state, 'connected');
    assert.equal(plcDev.writeToken, 'tok-plc-abc');
    assert.equal(plcDev.endpoint, '192.168.10.10:102');
    assert.equal(plcDev.needsConnectionSetup, false);
    assert.equal(plcDev.isShared, true);
    assert.deepEqual(plcDev.sharedNodeLabels, ['Discharge Valve XV-102', 'Surge Tank TK-103']);
    assert.equal(plcDev.tagCount, 10);

    const vfdDev = model.devices[1];
    assert.equal(vfdDev.connected, false);
    assert.equal(vfdDev.desired, false);
    assert.equal(vfdDev.error, 'ECONNREFUSED');
    assert.equal(vfdDev.isShared, false);
    assert.deepEqual(vfdDev.sharedNodeLabels, []);
    assert.equal(vfdDev.tagCount, 8);

    const meterDev = model.devices[2];
    assert.equal(meterDev.needsConnectionSetup, true);
    assert.equal(meterDev.endpoint, '—');
    assert.equal(meterDev.connected, false);
    assert.equal(meterDev.desired, false);
    assert.equal(meterDev.tagCount, 7);

    const extDev = model.devices[3];
    assert.equal(extDev.connected, true);
    assert.equal(extDev.desired, true);
    assert.equal(extDev.endpoint, 'dnp3://192.168.10.50:20000');
    assert.equal(extDev.isShared, true, 'Cross-device binding on another node must mark device shared');
    assert.deepEqual(extDev.sharedNodeLabels, ['Unrelated Blower']);
    assert.equal(extDev.tagCount, 1);

    // Tag counts & zero duplicate tags
    assert.equal(model.totalTagCount, 26, 'Expected 25 device tags + 1 cross-device bound tag');
    assert.equal(model.tags.length, 26);
    assert.equal(model.boundTagCount, 4);
    const uniqueTagNames = new Set(model.tags.map((t) => t.tag));
    assert.equal(uniqueTagNames.size, model.tags.length, 'Must have zero duplicate tags');

    // Verify specific tag rows
    const byTag = new Map(model.tags.map((t) => [t.tag, t]));

    // Writable connected tag
    const plc01 = byTag.get('PLC_TAG_01');
    assert.equal(plc01.isBoundToComponent, true);
    assert.equal(plc01.bindingId, 'bind-1');
    assert.equal(plc01.canWriteNow, true);
    assert.equal(plc01.writeDisabledReason, '');
    assert.equal(plc01.value, true);
    assert.equal(plc01.quality, 'GOOD');

    // Live snapshot priority over liveValues
    const plc02 = byTag.get('PLC_TAG_02');
    assert.equal(plc02.value, 42.5, 'commSnapshot.tags must take precedence over liveValues');
    assert.equal(plc02.quality, 'GOOD');
    assert.equal(plc02.lastSample, 1750000010500);
    assert.equal(plc02.canWriteNow, true);

    // Guard-disabled tag
    const plc03 = byTag.get('PLC_TAG_03');
    assert.equal(plc03.canWriteNow, false);
    assert.ok(plc03.writeDisabledReason.length > 0);

    // Read-only tag on connected PLC
    const plc06 = byTag.get('PLC_TAG_06');
    assert.equal(plc06.isBoundToComponent, false);
    assert.equal(plc06.canWriteNow, false);
    assert.equal(plc06.writeDisabledReason, 'Tag is read-only');

    // Writable tag on offline VFD
    const vfd01 = byTag.get('VFD_TAG_01');
    assert.equal(vfd01.canWriteNow, false);
    assert.equal(vfd01.writeDisabledReason, 'Device offline — connect first');
    assert.equal(vfd01.quality, 'BAD');
    assert.equal(vfd01.error, 'Device offline');

    // OPC-UA nodeId preserved on meter tag
    const mtr01 = byTag.get('MTR_TAG_01');
    assert.equal(mtr01.nodeId, 'ns=2;s=Meter.Ch1');
    assert.equal(mtr01.canWriteNow, false);
    assert.equal(mtr01.writeDisabledReason, 'Tag is read-only');

    // Cross-device bound tag uses liveValues fallback and is writable because dev-ext-4 is connected
    const ext01 = byTag.get('HDR_BYPASS_CMD');
    assert.equal(ext01.isBoundToComponent, true);
    assert.equal(ext01.deviceId, 'dev-ext-4');
    assert.equal(ext01.value, false);
    assert.equal(ext01.quality, 'GOOD');
    assert.equal(ext01.canWriteNow, true);

    // Viewer role makes all tags read-only with clear reason
    const viewerModel = buildComponentFaceplateModel({
      node,
      sceneNodes,
      projectDevices,
      projectTags,
      bindings,
      commSnapshot,
      liveValues,
      currentUserRole: 'viewer',
    });
    assert.equal(viewerModel.permissions.canToggleConnection, false);
    assert.equal(viewerModel.permissions.canWriteTags, false);
    for (const t of viewerModel.tags) {
      assert.equal(t.canWriteNow, false);
      assert.equal(t.writeDisabledReason, 'Viewer role is read-only');
    }

    // Operator role with allowOperatorCommWrite: false blocks direct comm writes with explicit reason
    const restrictedOpModel = buildComponentFaceplateModel({
      node,
      sceneNodes,
      projectDevices,
      projectTags,
      bindings,
      commSnapshot,
      liveValues,
      currentUserRole: 'operator',
      allowOperatorCommWrite: false,
    });
    assert.equal(restrictedOpModel.permissions.canToggleConnection, false);
    assert.equal(restrictedOpModel.permissions.canWriteTags, false);
    for (const t of restrictedOpModel.tags) {
      assert.equal(t.canWriteNow, false);
      assert.equal(t.writeDisabledReason, 'Engineer or Admin role required for direct comm writes');
    }

    // Operator role with default allowOperatorCommWrite (true) remains writable for connected R/W tags
    const defaultOpModel = buildComponentFaceplateModel({
      node,
      sceneNodes,
      projectDevices,
      projectTags,
      bindings,
      commSnapshot,
      liveValues,
      currentUserRole: 'operator',
    });
    assert.equal(defaultOpModel.permissions.canWriteTags, true);
    assert.equal(defaultOpModel.tags.find((t) => t.tag === 'PLC_TAG_01').canWriteNow, true);

    // Disabled mapping (mapping.enabled === false) disables write BEFORE writeGuard check
    const disabledMappingModel = buildComponentFaceplateModel({
      node: { nodeId: 'node-disabled-map', label: 'Disabled Map Node', deviceIds: ['dev-plc-1'] },
      sceneNodes: [
        { nodeId: 'node-disabled-map', label: 'Disabled Map Node', deviceIds: ['dev-plc-1'] },
        { nodeId: 'node-peer-bind', label: 'Peer Binding Node', deviceIds: [] },
      ],
      projectDevices,
      projectTags: [
        {
          id: 'm-disabled-1',
          tag: 'PLC_DISABLED_TAG',
          deviceId: 'dev-plc-1',
          address: 'DB1,REAL40',
          protocol: 'siemens-s7',
          access: 'read-write',
          dataType: 'float32',
          writeEnabled: true,
          enabled: false,
        },
        {
          id: 'm-disabled-2',
          tag: 'PLC_DISABLED_WITH_GUARD',
          deviceId: 'dev-plc-1',
          address: 'DB1,REAL44',
          protocol: 'siemens-s7',
          access: 'read-write',
          dataType: 'float32',
          writeEnabled: true,
          enabled: false,
          writeGuard: { enabled: false },
        },
      ],
      bindings: [
        {
          bindingId: 'b-peer-dev',
          nodeId: 'node-peer-bind',
          tagKey: 'PLC_DISABLED_TAG',
          config: { deviceId: 'dev-plc-1' },
        },
      ],
      commSnapshot: {
        devices: [{ id: 'dev-plc-1', state: 'connected', desired: true }],
        tags: {},
      },
      currentUserRole: 'engineer',
    });
    const disabledRow1 = disabledMappingModel.tags.find((t) => t.tag === 'PLC_DISABLED_TAG');
    assert.equal(disabledRow1.canWriteNow, false);
    assert.equal(disabledRow1.writeDisabledReason, 'Tag mapping is disabled');
    const disabledRow2 = disabledMappingModel.tags.find((t) => t.tag === 'PLC_DISABLED_WITH_GUARD');
    assert.equal(disabledRow2.canWriteNow, false);
    assert.equal(
      disabledRow2.writeDisabledReason,
      'Tag mapping is disabled',
      'mapping.enabled === false must take precedence before writeGuard check'
    );
    assert.equal(disabledMappingModel.devices[0].isShared, true);
    assert.deepEqual(disabledMappingModel.devices[0].sharedNodeLabels, ['Peer Binding Node']);

    // Unsupported protocol + unmapped bound tag fallback row
    const edgeModel = buildComponentFaceplateModel({
      node: { nodeId: 'node-edge', label: 'Edge Node', deviceIds: ['dev-ro-proto'] },
      sceneNodes: [],
      projectDevices,
      projectTags: [
        {
          id: 'm-ro-proto',
          tag: 'LEGACY_CMD',
          deviceId: 'dev-ro-proto',
          protocol: 'custom-readonly-bus',
          access: 'read-write',
          dataType: 'number',
          writeEnabled: true,
        },
      ],
      bindings: [{ bindingId: 'b-unmapped', tagKey: 'UNMAPPED_BOUND_TAG', config: { unit: 'rpm' } }],
      commSnapshot: {
        devices: [{ id: 'dev-ro-proto', state: 'connected' }],
        tags: {},
      },
      liveValues: { UNMAPPED_BOUND_TAG: { value: 1450, quality: 'GOOD' } },
      currentUserRole: 'admin',
    });
    assert.equal(edgeModel.devices[0].endpoint, 'COM4');
    const legacyTag = edgeModel.tags.find((t) => t.tag === 'LEGACY_CMD');
    assert.equal(legacyTag.canWriteNow, false);
    assert.equal(legacyTag.writeDisabledReason, 'Protocol write not supported');

    const unmappedTag = edgeModel.tags.find((t) => t.tag === 'UNMAPPED_BOUND_TAG');
    assert.ok(unmappedTag, 'Bound tag without mapping must appear as read-only fallback row');
    assert.equal(unmappedTag.access, 'read');
    assert.equal(unmappedTag.isBoundToComponent, true);
    assert.equal(unmappedTag.canWriteNow, false);
    assert.equal(unmappedTag.writeDisabledReason, 'Tag is read-only');
    assert.equal(unmappedTag.value, 1450);
    assert.equal(unmappedTag.unit, 'rpm');
  }
  console.log('   PASS: Multi-device model, shared impact, live merge, and fallback rows verified.');

  // -------------------------------------------------------------------------
  // 4. validateModalWriteValue
  // -------------------------------------------------------------------------
  console.log('4. Testing validateModalWriteValue...');
  {
    const boolTag = { access: 'read-write', dataType: 'boolean', writeEnabled: true };
    assert.deepEqual(validateModalWriteValue({ rawValue: true, tagRow: boolTag }), { ok: true, value: true });
    assert.deepEqual(validateModalWriteValue({ rawValue: false, tagRow: boolTag }), { ok: true, value: false });
    assert.deepEqual(validateModalWriteValue({ rawValue: 'true', tagRow: boolTag }), { ok: true, value: true });
    assert.deepEqual(validateModalWriteValue({ rawValue: 'FALSE', tagRow: boolTag }), { ok: true, value: false });
    assert.deepEqual(validateModalWriteValue({ rawValue: '1', tagRow: boolTag }), { ok: true, value: true });
    assert.deepEqual(validateModalWriteValue({ rawValue: '0', tagRow: boolTag }), { ok: true, value: false });
    assert.deepEqual(validateModalWriteValue({ rawValue: 'on', tagRow: boolTag }), { ok: true, value: true });
    assert.deepEqual(validateModalWriteValue({ rawValue: 'OFF', tagRow: boolTag }), { ok: true, value: false });
    assert.equal(validateModalWriteValue({ rawValue: 'maybe', tagRow: boolTag }).ok, false);

    const numTag = {
      access: 'read-write',
      dataType: 'float32',
      writeEnabled: true,
      writeMin: 0,
      writeMax: 100,
      writeGuard: { enabled: true, min: 10, max: 80 },
    };
    assert.deepEqual(validateModalWriteValue({ rawValue: '42.5', tagRow: numTag }), { ok: true, value: 42.5 });
    assert.deepEqual(validateModalWriteValue({ rawValue: 10, tagRow: numTag }), { ok: true, value: 10 });
    assert.deepEqual(validateModalWriteValue({ rawValue: 80, tagRow: numTag }), { ok: true, value: 80 });
    // Rejected by tightened guard min (10) & max (80)
    assert.equal(validateModalWriteValue({ rawValue: 5, tagRow: numTag }).ok, false);
    assert.equal(validateModalWriteValue({ rawValue: 85, tagRow: numTag }).ok, false);
    // NaN / Infinity / empty / boolean-for-number rejected
    assert.equal(validateModalWriteValue({ rawValue: 'abc', tagRow: numTag }).ok, false);
    assert.equal(validateModalWriteValue({ rawValue: Number.NaN, tagRow: numTag }).ok, false);
    assert.equal(validateModalWriteValue({ rawValue: Number.POSITIVE_INFINITY, tagRow: numTag }).ok, false);
    assert.equal(validateModalWriteValue({ rawValue: '', tagRow: numTag }).ok, false);
    assert.equal(validateModalWriteValue({ rawValue: '   ', tagRow: numTag }).ok, false);
    assert.equal(validateModalWriteValue({ rawValue: null, tagRow: numTag }).ok, false);
    assert.equal(validateModalWriteValue({ rawValue: true, tagRow: numTag }).ok, false);

    // Read-only rejection
    const roTag = { access: 'read', dataType: 'number', writeEnabled: false };
    assert.equal(validateModalWriteValue({ rawValue: 5, tagRow: roTag }).ok, false);

    // Allowed values enforcement
    const enumTag = {
      access: 'read-write',
      dataType: 'uint16',
      writeEnabled: true,
      writeGuard: { enabled: true, allowedValues: [0, 1, 2] },
    };
    assert.deepEqual(validateModalWriteValue({ rawValue: '2', tagRow: enumTag }), { ok: true, value: 2 });
    assert.equal(validateModalWriteValue({ rawValue: '3', tagRow: enumTag }).ok, false);
  }
  console.log('   PASS: Boolean/numeric coercion, min/max guard intersection, allowedValues, and read-only checks verified.');

  // -------------------------------------------------------------------------
  // 5. clampModalRect
  // -------------------------------------------------------------------------
  console.log('5. Testing clampModalRect...');
  {
    const vp = { width: 1280, height: 720 };

    // Off-screen drag negative & extreme positive
    const neg = clampModalRect({ x: -500, y: -200, width: 600, height: 400 }, vp);
    assert.deepEqual(neg, { x: 8, y: 8, width: 600, height: 400 });

    const far = clampModalRect({ x: 5000, y: 5000, width: 600, height: 400 }, vp);
    assert.deepEqual(far, { x: 1280 - 600 - 8, y: 720 - 48, width: 600, height: 400 });

    // Tiny resize clamped to minW/minH
    const tiny = clampModalRect({ x: 100, y: 100, width: 50, height: 20 }, vp);
    assert.deepEqual(tiny, { x: 100, y: 100, width: 420, height: 300 });

    // Huge resize clamped to Math.min(maxW, vpW - 16) and Math.min(maxH, vpH - 16)
    const huge = clampModalRect({ x: 200, y: 200, width: 3000, height: 2000 }, vp);
    assert.equal(huge.width, 1100); // Math.min(1100, 1264)
    assert.equal(huge.height, 704); // Math.min(820, 720 - 16)
    assert.equal(huge.x, 1280 - 1100 - 8); // clamped inside viewport
    assert.equal(huge.y, 200);

    // Small viewport safety
    const smallVp = clampModalRect({ x: 500, y: 500, width: 900, height: 800 }, { width: 400, height: 300 });
    assert.equal(smallVp.width, 384); // 400 - 16
    assert.equal(smallVp.height, 284); // 300 - 16
    assert.equal(smallVp.x, 8);
    assert.equal(smallVp.y, 300 - 48);
  }
  console.log('   PASS: Viewport drag & resize clamping verified.');

  // -------------------------------------------------------------------------
  // 6. createStudioApi comm client & write route allowlist
  // -------------------------------------------------------------------------
  console.log('6. Testing api.js comm client methods, allowlist, and SSE handle...');
  {
    const calls = [];
    const origFetch = globalThis.fetch;
    const origEventSource = globalThis.EventSource;

    globalThis.fetch = async (url, init) => {
      calls.push({ url, init });
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        async text() {
          return JSON.stringify({ ok: true, sessionId: 'sess-1' });
        },
      };
    };

    class MockEventSource {
      constructor(url, opts) {
        this.url = url;
        this.opts = opts;
        this.listeners = new Map();
        this.closed = false;
        MockEventSource.last = this;
      }
      addEventListener(type, fn) {
        this.listeners.set(type, fn);
      }
      emit(type, data) {
        const fn = this.listeners.get(type);
        if (fn) fn(data);
      }
      close() {
        this.closed = true;
      }
    }
    globalThis.EventSource = MockEventSource;

    try {
      const api = createStudioApi(() => ({ role: 'engineer', actor: 'alice' }));

      await api.comm.getSettings('ai-proj:proj-1');
      assert.equal(calls.at(-1).url, '/api/communication/settings?scope=ai-proj%3Aproj-1');
      assert.equal(calls.at(-1).init.method, 'GET');

      await api.comm.getSettings();
      assert.equal(calls.at(-1).url, '/api/communication/settings?scope=global');
      assert.equal(calls.at(-1).init.method, 'GET');

      await api.comm.configure({ scope: 'proj-1', lease: 'lease-1', config: { devices: [] } });
      assert.equal(calls.at(-1).url, '/api/communication/configure');
      assert.equal(calls.at(-1).init.method, 'POST');

      await api.comm.status('sess-1', 'lease-1');
      assert.equal(calls.at(-1).url, '/api/communication/status?id=sess-1&lease=lease-1');
      assert.equal(calls.at(-1).init.method, 'GET');

      await api.comm.connect({ sessionId: 'sess-1', lease: 'lease-1', deviceId: 'dev-plc-1' });
      assert.equal(calls.at(-1).url, '/api/communication/connect');
      assert.equal(calls.at(-1).init.method, 'POST');

      await api.comm.disconnect({ sessionId: 'sess-1', lease: 'lease-1', deviceId: 'dev-plc-1' });
      assert.equal(calls.at(-1).url, '/api/communication/disconnect');
      assert.equal(calls.at(-1).init.method, 'POST');

      await api.comm.release({ sessionId: 'sess-1', lease: 'lease-1' });
      assert.equal(calls.at(-1).url, '/api/communication/release');
      assert.equal(calls.at(-1).init.method, 'POST');

      await api.comm.write('modbus-write', { sessionId: 'sess-1', mappingId: 'm-1', value: 50 });
      assert.equal(calls.at(-1).url, '/api/communication/modbus-write');
      assert.equal(calls.at(-1).init.method, 'POST');

      // Path traversal & unknown route must be rejected before fetch is ever called
      const countBefore = calls.length;
      await assert.rejects(
        () => api.comm.write('../design-studio/admin', {}),
        (err) => err.code === 'INVALID_COMM_WRITE_ROUTE'
      );
      await assert.rejects(
        () => api.comm.write('unknown-write', {}),
        (err) => err.code === 'INVALID_COMM_WRITE_ROUTE'
      );
      assert.equal(calls.length, countBefore, 'Disallowed write route must not invoke fetch');

      // SSE stream handle
      let gotSnap = null;
      let gotExpired = false;
      let gotError = false;
      const handle = api.comm.openStream('sess-1', 'lease-1', {
        onSnapshot: (p) => { gotSnap = p; },
        onExpired: () => { gotExpired = true; },
        onError: () => { gotError = true; },
      });
      assert.equal(
        MockEventSource.last.url,
        '/api/communication/stream?id=sess-1&lease=lease-1'
      );
      assert.deepEqual(MockEventSource.last.opts, { withCredentials: true });

      MockEventSource.last.emit('snapshot', { data: JSON.stringify({ live: true, tags: {} }) });
      assert.deepEqual(gotSnap, { live: true, tags: {} });

      MockEventSource.last.emit('error', { type: 'error' });
      assert.equal(gotError, true);

      MockEventSource.last.emit('expired', {});
      assert.equal(gotExpired, true);
      assert.equal(MockEventSource.last.closed, true);

      // Idempotent close
      handle.close();
      assert.equal(MockEventSource.last.closed, true);
    } finally {
      globalThis.fetch = origFetch;
      globalThis.EventSource = origEventSource;
    }
  }
  console.log('   PASS: api.js comm client & allowlist verified.');

  console.log('\nALL PHASE 4 DOMAIN & COMM API CHECKS PASSED.');
}

run().catch((err) => {
  console.error('Phase 4 verification failed:', err);
  process.exitCode = 1;
});
