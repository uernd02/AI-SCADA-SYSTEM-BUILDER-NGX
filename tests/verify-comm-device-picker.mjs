import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildDevicePickerModel,
  filterPickerGroups,
  resolveActiveGroupKey,
} from '../modules/comm-device-picker/domain/devicePickerModel.js';
import {
  renderToolbarHtml,
  renderPopoverColumnsHtml,
  renderPopoverDevicesPaneHtml,
} from '../modules/comm-device-picker/presentation/devicePickerView.js';
import {
  groupDevicesForTree,
  normalizeDeviceTypeLabel,
  normalizeProtocolLabel,
} from '../js/project-tree-grouping.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

let passed = 0;

function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  PASS: ${name}`);
}

/**
 * Build a realistic 59-device industrial SCADA plant dataset:
 *   Categories: 12 Energy Meters, 5 HMIs, 23 PLCs, 11 Servos, 8 VFDs (total = 59)
 *   Protocols:  EtherCAT (7), Modbus RTU (13), Modbus TCP (15), OPC UA (6),
 *               Raw TCP (4), Siemens S7 (8), SLMP TCP (6) (total = 59)
 */
function buildPlant59Devices() {
  const devices = [];
  let seq = 1;
  const pushMany = (count, template) => {
    for (let i = 1; i <= count; i += 1) {
      const idx = String(i).padStart(2, '0');
      devices.push({
        id: `dev-${String(seq++).padStart(3, '0')}`,
        name: `${template.prefix}-${idx}`,
        deviceType: template.deviceType,
        protocol: template.protocol,
        brand: template.brand,
        model: template.model,
        configured: true,
        tagCount: template.baseTags + i,
      });
    }
  };

  // 12 Energy Meters (8 Modbus RTU, 4 Modbus TCP)
  pushMany(8, {
    prefix: 'EM-RTU',
    deviceType: 'Energy Meter',
    protocol: 'modbus-rtu',
    brand: 'Schneider',
    model: 'PM5340',
    baseTags: 14,
  });
  pushMany(4, {
    prefix: 'EM-TCP',
    deviceType: 'Energy Meter',
    protocol: 'modbus-tcp',
    brand: 'Siemens',
    model: 'PAC3220',
    baseTags: 18,
  });

  // 5 HMIs (3 Modbus TCP, 2 OPC UA)
  pushMany(3, {
    prefix: 'HMI-LINE',
    deviceType: 'HMI',
    protocol: 'modbus-tcp',
    brand: 'Delta',
    model: 'DOP-107BV',
    baseTags: 22,
  });
  pushMany(2, {
    prefix: 'HMI-CTRL',
    deviceType: 'HMI',
    protocol: 'opc-ua-native',
    brand: 'Siemens',
    model: 'TP1200 Comfort',
    baseTags: 30,
  });

  // 23 PLCs (8 Siemens S7, 6 SLMP TCP, 5 Modbus TCP, 4 OPC UA)
  pushMany(8, {
    prefix: 'PLC-S7',
    deviceType: 'PLC',
    protocol: 'siemens-s7',
    brand: 'Siemens',
    model: 'S7-1515-2 PN',
    baseTags: 40,
  });
  pushMany(6, {
    prefix: 'PLC-MELSEC',
    deviceType: 'PLC',
    protocol: 'slmp-tcp',
    brand: 'Mitsubishi',
    model: 'FX5U-64MT',
    baseTags: 32,
  });
  pushMany(5, {
    prefix: 'PLC-MB',
    deviceType: 'PLC',
    protocol: 'modbus-tcp',
    brand: 'Delta',
    model: 'AS300',
    baseTags: 28,
  });
  pushMany(4, {
    prefix: 'PLC-OPC',
    deviceType: 'PLC',
    protocol: 'opc-ua-native',
    brand: 'Beckhoff',
    model: 'CX2040',
    baseTags: 50,
  });

  // 11 Servos (7 EtherCAT, 4 Raw TCP)
  pushMany(7, {
    prefix: 'SRV-ECAT',
    deviceType: 'Servo',
    protocol: 'ethercat',
    brand: 'Yaskawa',
    model: 'Sigma-7',
    baseTags: 16,
  });
  pushMany(4, {
    prefix: 'SRV-RAW',
    deviceType: 'Servo',
    protocol: 'raw-tcp',
    brand: 'Delta',
    model: 'ASDA-A3',
    baseTags: 12,
  });

  // 8 VFDs (5 Modbus RTU, 3 Modbus TCP)
  pushMany(5, {
    prefix: 'VFD-RTU',
    deviceType: 'VFD',
    protocol: 'modbus-rtu',
    brand: 'ABB',
    model: 'ACS580',
    baseTags: 10,
  });
  pushMany(3, {
    prefix: 'VFD-TCP',
    deviceType: 'VFD',
    protocol: 'modbus-tcp',
    brand: 'Danfoss',
    model: 'FC302',
    baseTags: 15,
  });

  assert.equal(devices.length, 59, 'Plant fixture must have exactly 59 devices');
  return devices;
}

console.log('Running comm-device-picker domain unit tests...');

// ---------------------------------------------------------------------------
// 1. 59-device realistic SCADA plant dataset & exact parity with groupDevicesForTree
// ---------------------------------------------------------------------------
test('59-device plant dataset matches groupDevicesForTree exact category & protocol counts', () => {
  const devices = buildPlant59Devices();
  const selectedId = devices[17].id; // PLC-S7-01 (dev-018)

  const model = buildDevicePickerModel({
    devices,
    selectedDeviceId: selectedId,
    groupDevices: groupDevicesForTree,
    getDeviceTagCount: (dev) => dev.tagCount,
    normalizeDeviceType: normalizeDeviceTypeLabel,
    normalizeProtocol: normalizeProtocolLabel,
  });

  assert.equal(model.totalDevices, 59);
  assert.equal(model.selectedDeviceId, selectedId);

  // Device mode verification
  const expectedTreeDeviceGroups = groupDevicesForTree(devices, 'device');
  assert.equal(model.deviceMode.mode, 'device');
  assert.equal(model.deviceMode.totalDevices, 59);
  assert.equal(model.deviceMode.groupCount, 5);
  assert.equal(model.deviceMode.groups.length, expectedTreeDeviceGroups.length);

  const categoryCounts = Object.fromEntries(
    model.deviceMode.groups.map((g) => [g.label, g.count]),
  );
  assert.deepEqual(categoryCounts, {
    'Energy Meter': 12,
    HMI: 5,
    PLC: 23,
    Servo: 11,
    VFD: 8,
  });

  for (let i = 0; i < expectedTreeDeviceGroups.length; i += 1) {
    assert.equal(model.deviceMode.groups[i].key, expectedTreeDeviceGroups[i].key);
    assert.equal(model.deviceMode.groups[i].label, expectedTreeDeviceGroups[i].label);
    assert.equal(model.deviceMode.groups[i].count, expectedTreeDeviceGroups[i].count);
    assert.equal(model.deviceMode.groups[i].totalCount, expectedTreeDeviceGroups[i].count);
  }

  // Protocol mode verification
  const expectedTreeProtoGroups = groupDevicesForTree(devices, 'protocol');
  assert.equal(model.protocolMode.mode, 'protocol');
  assert.equal(model.protocolMode.totalDevices, 59);
  assert.equal(model.protocolMode.groupCount, 7);
  assert.equal(model.protocolMode.groups.length, expectedTreeProtoGroups.length);

  const protocolCounts = Object.fromEntries(
    model.protocolMode.groups.map((g) => [g.label, g.count]),
  );
  assert.deepEqual(protocolCounts, {
    EtherCAT: 7,
    'Modbus RTU (RS485)': 13,
    'Modbus TCP': 15,
    'OPC UA': 6,
    'Raw TCP': 4,
    'Siemens S7': 8,
    'SLMP TCP': 6,
  });

  for (let i = 0; i < expectedTreeProtoGroups.length; i += 1) {
    assert.equal(model.protocolMode.groups[i].key, expectedTreeProtoGroups[i].key);
    assert.equal(model.protocolMode.groups[i].label, expectedTreeProtoGroups[i].label);
    assert.equal(model.protocolMode.groups[i].count, expectedTreeProtoGroups[i].count);
    assert.equal(model.protocolMode.groups[i].totalCount, expectedTreeProtoGroups[i].count);
  }

  // Selection & subMeta checks in both modes
  const plcGroup = model.deviceMode.groups.find((g) => g.label === 'PLC');
  assert.equal(plcGroup.hasSelected, true);
  assert.equal(
    model.deviceMode.groups.filter((g) => g.hasSelected).length,
    1,
    'Exactly one device-mode group should have hasSelected = true',
  );
  const selectedInDeviceMode = plcGroup.devices.find((d) => d.id === selectedId);
  assert.ok(selectedInDeviceMode);
  assert.equal(selectedInDeviceMode.isSelected, true);
  assert.equal(selectedInDeviceMode.isDraft, false);
  assert.equal(selectedInDeviceMode.subMeta, `siemens-s7 · ${selectedInDeviceMode.tagCount} tags`);

  const s7Group = model.protocolMode.groups.find((g) => g.label === 'Siemens S7');
  assert.equal(s7Group.hasSelected, true);
  const selectedInProtoMode = s7Group.devices.find((d) => d.id === selectedId);
  assert.ok(selectedInProtoMode);
  assert.equal(selectedInProtoMode.isSelected, true);
  assert.equal(selectedInProtoMode.subMeta, `PLC · ${selectedInProtoMode.tagCount} tags`);
});

// ---------------------------------------------------------------------------
// 2. Multi-token case-insensitive search filtering
// ---------------------------------------------------------------------------
test('filterPickerGroups handles empty query, device name, category, protocol, multi-token, and no-match', () => {
  const devices = buildPlant59Devices();
  const selectedId = devices[0].id; // EM-RTU-01
  const model = buildDevicePickerModel({
    devices,
    selectedDeviceId: selectedId,
    groupDevices: groupDevicesForTree,
    normalizeDeviceType: normalizeDeviceTypeLabel,
    normalizeProtocol: normalizeProtocolLabel,
  });

  // Empty & whitespace query preserves original groups
  const emptyRes = filterPickerGroups(model.deviceMode.groups, '   ');
  assert.equal(emptyRes.query, '');
  assert.equal(emptyRes.isFiltered, false);
  assert.equal(emptyRes.totalMatches, 59);
  assert.strictEqual(emptyRes.groups, model.deviceMode.groups);

  // Filter by device name (multi-token, mixed case)
  const byName = filterPickerGroups(model.deviceMode.groups, '  plc-melsec 04 ');
  assert.equal(byName.isFiltered, true);
  assert.equal(byName.query, 'plc-melsec 04');
  assert.equal(byName.totalMatches, 1);
  assert.equal(byName.groups.length, 1);
  assert.equal(byName.groups[0].label, 'PLC');
  assert.equal(byName.groups[0].count, 1);
  assert.equal(byName.groups[0].totalCount, 23);
  assert.equal(byName.groups[0].devices[0].name, 'PLC-MELSEC-04');
  assert.equal(byName.groups[0].hasSelected, false);

  // Filter by category name (group label matches all tokens -> keeps all 12 devices)
  const byCategory = filterPickerGroups(model.deviceMode.groups, 'ENERGY   meter');
  assert.equal(byCategory.isFiltered, true);
  assert.equal(byCategory.totalMatches, 12);
  assert.equal(byCategory.groups.length, 1);
  assert.equal(byCategory.groups[0].label, 'Energy Meter');
  assert.equal(byCategory.groups[0].count, 12);
  assert.equal(byCategory.groups[0].totalCount, 12);
  assert.equal(byCategory.groups[0].hasSelected, true);

  // Filter by protocol name in protocolMode (group label matches)
  const byProtoInProtoMode = filterPickerGroups(model.protocolMode.groups, 'MODBUS RTU');
  assert.equal(byProtoInProtoMode.isFiltered, true);
  assert.equal(byProtoInProtoMode.totalMatches, 13);
  assert.equal(byProtoInProtoMode.groups.length, 1);
  assert.equal(byProtoInProtoMode.groups[0].label, 'Modbus RTU (RS485)');

  // Filter by protocol name in deviceMode (matches across categories via searchHaystack)
  const byProtoInDeviceMode = filterPickerGroups(model.deviceMode.groups, 'modbus rtu');
  assert.equal(byProtoInDeviceMode.isFiltered, true);
  assert.equal(byProtoInDeviceMode.totalMatches, 13);
  assert.equal(byProtoInDeviceMode.groups.length, 2);
  assert.deepEqual(
    byProtoInDeviceMode.groups.map((g) => [g.label, g.count, g.totalCount]),
    [
      ['Energy Meter', 8, 12],
      ['VFD', 5, 8],
    ],
  );

  // Cross-field multi-token (category + protocol + brand)
  const crossToken = filterPickerGroups(model.deviceMode.groups, 'vfd abb rtu');
  assert.equal(crossToken.totalMatches, 5);
  assert.equal(crossToken.groups.length, 1);
  assert.equal(crossToken.groups[0].count, 5);
  assert.equal(crossToken.groups[0].totalCount, 8);

  // No-match state
  const noMatch = filterPickerGroups(model.deviceMode.groups, 'nonexistent-device-xyz');
  assert.equal(noMatch.isFiltered, true);
  assert.equal(noMatch.totalMatches, 0);
  assert.deepEqual(noMatch.groups, []);
});

// ---------------------------------------------------------------------------
// 3. resolveActiveGroupKey precedence
// ---------------------------------------------------------------------------
test('resolveActiveGroupKey enforces preferredKey -> selectedDeviceId -> first group -> null', () => {
  const devices = buildPlant59Devices();
  const vfdId = devices.find((d) => d.deviceType === 'VFD').id;
  const model = buildDevicePickerModel({
    devices,
    selectedDeviceId: vfdId,
    groupDevices: groupDevicesForTree,
    normalizeDeviceType: normalizeDeviceTypeLabel,
    normalizeProtocol: normalizeProtocolLabel,
  });
  const groups = model.deviceMode.groups;

  // 1. preferredKey wins when present
  assert.equal(resolveActiveGroupKey(groups, vfdId, 'servo'), 'servo');

  // 2. Falls back to selectedDeviceId's group when preferredKey is missing or stale
  assert.equal(resolveActiveGroupKey(groups, vfdId, 'non-existent-key'), 'vfd');
  assert.equal(resolveActiveGroupKey(groups, vfdId, null), 'vfd');

  // 3. Falls back to first group when neither preferredKey nor selectedDeviceId matches
  assert.equal(resolveActiveGroupKey(groups, 'unknown-dev-id', 'stale-key'), groups[0].key);
  assert.equal(resolveActiveGroupKey(groups, null, null), groups[0].key);

  // 4. Returns null when groups is empty or invalid
  assert.equal(resolveActiveGroupKey([], vfdId, 'vfd'), null);
  assert.equal(resolveActiveGroupKey(null, vfdId, 'vfd'), null);
});

// ---------------------------------------------------------------------------
// 4. Edge cases: empty, null/malformed, drafts, XSS raw preservation, fallback grouping
// ---------------------------------------------------------------------------
test('handles empty array, omitted options, and null/malformed entries safely', () => {
  const emptyModel = buildDevicePickerModel();
  assert.equal(emptyModel.totalDevices, 0);
  assert.equal(emptyModel.selectedDeviceId, null);
  assert.equal(emptyModel.deviceMode.groupCount, 0);
  assert.deepEqual(emptyModel.deviceMode.groups, []);
  assert.equal(emptyModel.protocolMode.groupCount, 0);
  assert.deepEqual(emptyModel.protocolMode.groups, []);

  const malformed = buildDevicePickerModel({
    devices: [
      null,
      undefined,
      42,
      'invalid-string',
      ['nested-array'],
      { id: 'valid-1', name: 'PLC-Alpha', deviceType: 'PLC', protocol: 'modbus-tcp', tagCount: -7 },
    ],
    groupDevices: groupDevicesForTree,
  });
  assert.equal(malformed.totalDevices, 1);
  assert.equal(malformed.deviceMode.groups[0].devices[0].id, 'valid-1');
  assert.equal(malformed.deviceMode.groups[0].devices[0].tagCount, 0);
});

test('handles draft/unconfigured devices accurately in both modes', () => {
  const draftDevices = [
    { id: 'd-no-proto', name: 'Spare PLC', deviceType: 'PLC', protocol: '', tagCount: 0 },
    { id: 'd-unconf', name: 'Staging VFD', deviceType: 'VFD', protocol: 'modbus-rtu', configured: false, tagCount: 5 },
    { id: 'd-ready', name: 'Live HMI', deviceType: 'HMI', protocol: 'modbus-tcp', configured: true, tagCount: 12 },
  ];

  const model = buildDevicePickerModel({
    devices: draftDevices,
    groupDevices: groupDevicesForTree,
    normalizeDeviceType: normalizeDeviceTypeLabel,
    normalizeProtocol: normalizeProtocolLabel,
  });

  const devRecords = model.deviceMode.groups.flatMap((g) => g.devices);
  const protoRecords = model.protocolMode.groups.flatMap((g) => g.devices);

  const noProtoDev = devRecords.find((d) => d.id === 'd-no-proto');
  assert.equal(noProtoDev.isDraft, true);
  assert.equal(noProtoDev.subMeta, 'draft · PLC');

  const unconfDev = devRecords.find((d) => d.id === 'd-unconf');
  assert.equal(unconfDev.isDraft, true);
  assert.equal(unconfDev.subMeta, 'draft · VFD');

  const readyDev = devRecords.find((d) => d.id === 'd-ready');
  assert.equal(readyDev.isDraft, false);
  assert.equal(readyDev.subMeta, 'modbus-tcp · 12 tags');

  const noProtoInProtoMode = protoRecords.find((d) => d.id === 'd-no-proto');
  assert.equal(noProtoInProtoMode.isDraft, true);
  assert.equal(noProtoInProtoMode.subMeta, 'draft · PLC');

  const readyInProtoMode = protoRecords.find((d) => d.id === 'd-ready');
  assert.equal(readyInProtoMode.isDraft, false);
  assert.equal(readyInProtoMode.subMeta, 'HMI · 12 tags');
});

test('preserves XSS-like device names raw in domain model (never mutates/escapes)', () => {
  const xssName = '<img src=x onerror="alert(1)"> & <script>evil()</script>';
  const model = buildDevicePickerModel({
    devices: [
      { id: 'xss-1', name: xssName, deviceType: 'PLC', protocol: 'modbus-tcp', tagCount: 3 },
    ],
    groupDevices: groupDevicesForTree,
  });

  const rec = model.deviceMode.groups[0].devices[0];
  assert.equal(rec.name, xssName);
  assert.ok(rec.searchHaystack.includes('<img src=x onerror="alert(1)">'));
  assert.ok(!rec.name.includes('&lt;'), 'Domain must not HTML-escape raw device names');
});

test('built-in fallback grouper works deterministically when groupDevices callback is omitted', () => {
  const devices = [
    { id: 'p10', name: 'PLC-10', deviceType: 'PLC', protocol: 'siemens-s7', tagCount: 10 },
    { id: 'p2', name: 'PLC-2', deviceType: 'PLC', protocol: 'siemens-s7', tagCount: 2 },
    { id: 'v1', name: 'VFD-Main', protocol: 'modbus-rtu', tagCount: 6 },
    { id: 'u1', name: 'Mystery Box', protocol: '', tagCount: 0 },
  ];

  const model = buildDevicePickerModel({
    devices,
    selectedDeviceId: 'p2',
  });

  assert.equal(model.totalDevices, 4);
  assert.deepEqual(
    model.deviceMode.groups.map((g) => g.label),
    ['PLC', 'VFD', 'Other Devices'],
    'Fallback device grouper should infer types and sort Other Devices last',
  );
  // Natural sort inside PLC group: PLC-2 before PLC-10
  assert.deepEqual(
    model.deviceMode.groups[0].devices.map((d) => d.name),
    ['PLC-2', 'PLC-10'],
  );
  assert.equal(model.deviceMode.groups[0].hasSelected, true);

  assert.deepEqual(
    model.protocolMode.groups.map((g) => g.label),
    ['modbus-rtu', 'siemens-s7', 'Unassigned'],
    'Fallback protocol grouper should sort Unassigned last',
  );
});

test('singularizes 1 tag vs plural 200 tags / 0 tags and normalizes dev.driver fallback consistently', () => {
  const devices = [
    { id: 'd-one', name: 'PLC-Single', deviceType: 'PLC', protocol: 'modbus-tcp', tagCount: 1 },
    { id: 'd-many', name: 'PLC-Many', deviceType: 'PLC', protocol: 'modbus-tcp', tagCount: 200 },
    { id: 'd-zero', name: 'Servo-Zero', deviceType: 'Servo', driver: '  ethercat  ', tagCount: 0 },
    { id: 'd-driver-one', name: 'Meter-Driver', deviceType: 'Energy Meter', driver: 'modbus-rtu', tagCount: 1 },
  ];

  // Test built-in fallback grouping + item normalization consistency
  const fallbackModel = buildDevicePickerModel({ devices });
  const devRecords = fallbackModel.deviceMode.groups.flatMap((g) => g.devices);
  const protoRecords = fallbackModel.protocolMode.groups.flatMap((g) => g.devices);

  assert.deepEqual(
    fallbackModel.protocolMode.groups.map((g) => g.label),
    ['ethercat', 'modbus-rtu', 'modbus-tcp'],
    'Fallback protocol grouper should normalize trimmed dev.driver fallback identically to dev.protocol',
  );

  const oneDev = devRecords.find((d) => d.id === 'd-one');
  assert.equal(oneDev.subMeta, 'modbus-tcp · 1 tag');
  const oneProto = protoRecords.find((d) => d.id === 'd-one');
  assert.equal(oneProto.subMeta, 'PLC · 1 tag');

  const manyDev = devRecords.find((d) => d.id === 'd-many');
  assert.equal(manyDev.subMeta, 'modbus-tcp · 200 tags');
  const manyProto = protoRecords.find((d) => d.id === 'd-many');
  assert.equal(manyProto.subMeta, 'PLC · 200 tags');

  const zeroDev = devRecords.find((d) => d.id === 'd-zero');
  assert.equal(zeroDev.protocol, 'ethercat');
  assert.equal(zeroDev.isDraft, false);
  assert.equal(zeroDev.subMeta, 'ethercat · 0 tags');
  const zeroProto = protoRecords.find((d) => d.id === 'd-zero');
  assert.equal(zeroProto.subMeta, 'Servo · 0 tags');

  const driverOneDev = devRecords.find((d) => d.id === 'd-driver-one');
  assert.equal(driverOneDev.protocol, 'modbus-rtu');
  assert.equal(driverOneDev.isDraft, false);
  assert.equal(driverOneDev.subMeta, 'modbus-rtu · 1 tag');
  const driverOneProto = protoRecords.find((d) => d.id === 'd-driver-one');
  assert.equal(driverOneProto.subMeta, 'Energy Meter · 1 tag');
});

test('pure presentation view uses aria-haspopup="dialog", omits closed aria-controls, and exports renderPopoverDevicesPaneHtml', () => {
  const model = buildDevicePickerModel({
    devices: [
      { id: 'd1', name: 'PLC-01', deviceType: 'PLC', protocol: 'modbus-tcp', tagCount: 1 },
      { id: 'd2', name: 'Servo-01', deviceType: 'Servo', protocol: 'ethercat', tagCount: 0 },
    ],
    selectedDeviceId: 'd1',
  });

  const toolbarHtml = renderToolbarHtml({ model });
  assert.ok(toolbarHtml.includes('aria-haspopup="dialog"'));
  assert.equal(toolbarHtml.includes('aria-haspopup="menu"'), false);
  assert.equal(toolbarHtml.includes('aria-controls='), false);

  const activeGroup = model.deviceMode.groups[0];
  const paneHtml = renderPopoverDevicesPaneHtml({
    mode: 'device',
    activeGroup,
    selectedDeviceId: 'd1',
  });
  assert.ok(paneHtml.includes('comm-picker-devices-head'));
  assert.ok(paneHtml.includes('PLC-01'));
  assert.ok(paneHtml.includes('modbus-tcp · 1 tag'));

  const colsHtml = renderPopoverColumnsHtml({
    mode: 'device',
    filterResult: filterPickerGroups(model.deviceMode.groups, ''),
    activeGroupKey: activeGroup.key,
    selectedDeviceId: 'd1',
  });
  assert.ok(colsHtml.includes(`<div class="comm-picker-devices" data-picker-devices>${paneHtml}</div>`));
});

// ---------------------------------------------------------------------------
// 5. Architectural purity & manifest checks
// ---------------------------------------------------------------------------
test('architectural purity: devicePickerModel.js has zero DOM/window/fetch/import references', () => {
  const domainPath = path.join(
    ROOT_DIR,
    'modules',
    'comm-device-picker',
    'domain',
    'devicePickerModel.js',
  );
  const src = fs.readFileSync(domainPath, 'utf8');

  assert.equal(/\bdocument\b/.test(src), false, 'Domain file must not reference document');
  assert.equal(/\bwindow\b/.test(src), false, 'Domain file must not reference window');
  assert.equal(/\bfetch\b/.test(src), false, 'Domain file must not reference fetch');
  assert.equal(/(?:^|\n)\s*import\s+/.test(src), false, 'Domain file must have zero import statements');
  assert.equal(src.includes('import '), false, 'Domain file must not contain "import "');
});

test('manifest.json conforms to clean-layer-module contract', () => {
  const manifestPath = path.join(ROOT_DIR, 'modules', 'comm-device-picker', 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  assert.equal(manifest.id, 'comm-device-picker');
  assert.equal(manifest.kind, 'clean-layer-module');
  assert.equal(manifest.group, 'Communication');
  assert.equal(manifest.version, '1.0.0');
  assert.deepEqual(manifest.dependencies, []);
  assert.deepEqual(manifest.layers, ['domain', 'presentation']);
});

console.log(`\nALL ${passed} COMM-DEVICE-PICKER DOMAIN TESTS PASSED!`);
