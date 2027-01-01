import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  initMergeCatalogDb,
  getMergeCatalogDb,
  getCatalogOverview,
  searchCatalogProfiles,
  getCatalogProfileDetail,
  getProtocolCatalogList,
  getSelectableDriverDefinitions,
  getCommSettings,
  saveCommSettings,
} from '../server/merge-sqlite-catalog.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(__dirname, '..', 'data');

console.log('1. Initializing and auto-seeding SQLite catalog & protocol DB...');
const first = await initMergeCatalogDb(dataDir);
assert.equal(first.ok, true);
assert.equal(first.schemaVersion, 4);
console.log('   Seed counts:', JSON.stringify(first.counts));

// Verify exact full-synced counts (17 types, 28 brands [+Allen-Bradley], 58 models [+MicroLogix], 71 profiles [+3 live auto-discovery], 46,503 points)
assert.equal(first.counts.device_types, 17, 'Expected 17 device_types');
assert.equal(first.counts.device_brands, 28, 'Expected 28 device_brands');
assert.equal(first.counts.device_models, 58, 'Expected 58 device_models');
assert.equal(first.counts.device_model_profiles, 71, 'Expected 71 device_model_profiles');
assert.equal(first.counts.device_profile_points, 46503, 'Expected 46503 device_profile_points');
assert.equal(first.counts.modbus_point_mappings, 45098, 'Expected 45098 modbus_point_mappings');
assert.equal(first.counts.native_point_mappings, 1405, 'Expected 1405 native_point_mappings');
assert.equal(first.counts.device_profile_sources, 86, 'Expected 86 device_profile_sources');
assert.equal(first.counts.device_point_value_definitions, 93, 'Expected 93 device_point_value_definitions');
assert.equal(first.counts.device_profile_commands, 50, 'Expected 50 device_profile_commands');
assert.equal(first.counts.device_profile_command_steps, 85, 'Expected 85 device_profile_command_steps');
assert.ok(first.counts.ngx_protocol_packages >= 26, 'Expected >=26 registered protocol packages');
assert.ok(first.pluginCount >= 22, 'Expected >=22 verified .ngxdriver plugins loaded');

console.log('2. Testing idempotent re-seed (must not duplicate or lose any rows)...');
const second = await initMergeCatalogDb(dataDir);
assert.deepEqual(second.counts, first.counts, 'Re-seed must produce identical row counts');

console.log('3. Testing catalog overview, search & profile register inspection...');
const overview = getCatalogOverview();
assert.ok(overview.entries.length >= 68, 'Expected all 68 profiles + doc-only models');
const kincoSearch = searchCatalogProfiles({ q: 'K205-16DT' });
assert.ok(kincoSearch.matched >= 1, 'Expected Kinco K205-16DT from synced catalog');
const kincoDetail = getCatalogProfileDetail(kincoSearch.entries[0].profileId);
assert.equal(kincoDetail.points.length, 8192, 'Kinco K205-16DT should have 8192 register points');
const siemensSearch = searchCatalogProfiles({ q: 'SINAMICS' });
assert.ok(siemensSearch.matched >= 1);
const v20ProfileId = siemensSearch.entries[0].profileId;
const v20Detail = getCatalogProfileDetail(v20ProfileId);
assert.equal(v20Detail.points.length, 9, 'Siemens V20 should have 9 register points');
assert.ok(v20Detail.points[0].modbus, 'Siemens V20 points must have Modbus mappings');
assert.equal(v20Detail.commands.length, 2, 'Siemens V20 should have 2 commands');

const belimoSearch = searchCatalogProfiles({ q: 'T24-V02BAC' });
assert.ok(belimoSearch.matched >= 1, 'Expected BELIMO T24-V02BAC profile(s)');
const belimoEntry = belimoSearch.entries.find(e => e.pointCount === 30) || belimoSearch.entries[0];
const belimoDetail = getCatalogProfileDetail(belimoEntry.profileId);
assert.equal(belimoDetail.points.length, 30, 'BELIMO T24-V02BAC should have 30 BACnet MS/TP points');
assert.ok(belimoDetail.points[0].nativeMapping, 'BELIMO T24-V02BAC points must have native mappings');

console.log('4. Testing all 10 required communication protocols are registered & selectable...');
const protoList = getProtocolCatalogList();
const protoIds = new Set(protoList.map(p => p.protocolId));
for (const required of [
  'modbus-rtu', 'modbus-ascii', 'modbus-tcp', 'raw-tcp',
  'mqtt', 'siemens-s7', 'opc-ua-native', 'opc-ua',
  'bacnet-mstp', 'dnp3-tcp', 'dnp3-serial', 'ethernet-ip', 'slmp-tcp', 'ethercat',
]) {
  assert.ok(protoIds.has(required), `Missing required protocol: ${required}`);
}
const drivers = getSelectableDriverDefinitions();
assert.ok(drivers.some(d => d.manifest.protocolId === 'opc-ua-native'));
assert.ok(drivers.some(d => d.manifest.protocolId === 'modbus-ascii'));
assert.ok(drivers.some(d => d.manifest.protocolId === 'raw-tcp'));
assert.ok(drivers.some(d => d.manifest.protocolId === 'bacnet-mstp'));
assert.ok(drivers.some(d => d.manifest.protocolId === 'dnp3-tcp'));
assert.ok(drivers.some(d => d.manifest.protocolId === 'dnp3-serial'));
assert.ok(drivers.some(d => d.manifest.protocolId === 'ethernet-ip'));
assert.ok(drivers.some(d => d.manifest.protocolId === 'slmp-tcp'));
assert.ok(drivers.some(d => d.manifest.protocolId === 'ethercat'));

// Verify Allen-Bradley MicroLogix (PLC) is seeded for EtherNet/IP, DNP3 over IP, and DNP3 Serial RS-485
const mlEntries = overview.entries.filter(
  e => e.typeCode === 'PLC' && e.brandName === 'Allen-Bradley' && e.modelName === 'MicroLogix'
);
assert.equal(mlEntries.length, 3, 'Expected 3 protocol entries for Allen-Bradley MicroLogix PLC');
for (const expectedAdapter of ['ethernet-ip', 'dnp3-tcp', 'dnp3-serial']) {
  assert.ok(mlEntries.some(e => e.adapterId === expectedAdapter), `Missing MicroLogix catalog entry for ${expectedAdapter}`);
}

console.log('5. Testing communication_settings SQLite persistence...');
const saved = saveCommSettings('verify-test-scope', { version: 1, devices: [], mappings: [] });
assert.equal(saved.ok, true);
const loaded = getCommSettings('verify-test-scope');
assert.equal(loaded.revision, saved.revision);
getMergeCatalogDb().prepare('DELETE FROM communication_settings WHERE scope = ?').run('verify-test-scope');

console.log('PASS: All SQLite Device Knowledge Catalog & Protocol Package tests passed!');
