// Phase 1 Live PostgreSQL 16 Verification Suite:
// Verifies Core Kernel (17 tables), DB Ownership Guard, Dynamic Migration Checksums,
// ISA-95 Atomic Subtree Rename, Soft-Delete Partial Unique Indexes, SCD-2 Tag Revisions,
// Zero-ALTER Dynamic Custom Columns, and Security Primitives.

import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { withEphemeralPgDb } from './_pgTestHarness.mjs';
import { EXPECTED_TABLE_COUNTS } from '../domain/constants.mjs';
import {
  generateUuidV7,
  hashPassword,
  verifyPassword,
  deriveKeyFromSecret,
  encryptSecret,
  decryptSecret,
  computeEventRowHash,
  verifyEventHashChain,
  GENESIS_HASH,
} from '../domain/security.mjs';
import { resolveEffectiveHistorianPolicy } from '../domain/policyResolver.mjs';
import { claimRunnableDatabase } from '../infrastructure/dbOwnership.mjs';
import { runDynamicMigrations, listRuntimeTables } from '../infrastructure/migrationRunner.mjs';
import { createCoreRepositories } from '../repositories/core/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_ROOT = path.resolve(__dirname, '..', 'migrations');

async function main() {
  console.log('=== Phase 1 Verification: Core Kernel, Security & Infra (Live PG16) ===');

  // 1. Verify Security Primitives (scrypt, AES-256-GCM key rotation, SHA-256 chain, UUIDv7)
  const u1 = generateUuidV7();
  const u2 = generateUuidV7();
  assert.ok(u1 < u2, 'UUIDv7 must be monotonically sortable');

  const pwHash = hashPassword('Plant@Secure#2026');
  assert.equal(verifyPassword('Plant@Secure#2026', pwHash), true);
  assert.equal(verifyPassword('WrongPassword', pwHash), false);

  const keyV1 = deriveKeyFromSecret('master-key-v1');
  const keyV2 = deriveKeyFromSecret('master-key-v2');
  const ct = encryptSecret('sk-industrial-secret-token', keyV1, 1);
  assert.equal(decryptSecret(ct, (v) => (v === 1 ? keyV1 : keyV2)), 'sk-industrial-secret-token');

  const row1 = {
    id: 1, project_id: u1, ts_ms: 1700000001000, module_key: 'mod_alarms',
    category: 'ALARM', action: 'TRIGGER', actor_user_id: null, actor_name_snapshot: 'system',
    target_type: 'tag', target_id: '1', result: 'OK', reason_code: null, reason_text: null,
    before_json: null, after_json: { value: 125 },
  };
  const h1 = computeEventRowHash(GENESIS_HASH, row1);
  const row2 = { ...row1, id: 2, ts_ms: 1700000002000, action: 'ACK', prev_hash: h1 };
  const h2 = computeEventRowHash(h1, row2);
  const chainOk = verifyEventHashChain([
    { ...row1, prev_hash: GENESIS_HASH, row_hash: h1 },
    { ...row2, prev_hash: h1, row_hash: h2 },
  ]);
  assert.equal(chainOk.valid, true, 'Valid hash chain must pass');
  const chainTampered = verifyEventHashChain([
    { ...row1, prev_hash: GENESIS_HASH, row_hash: h1 },
    { ...row2, action: 'TAMPERED', prev_hash: h1, row_hash: h2 },
  ]);
  assert.equal(chainTampered.valid, false, 'Tampered row must be caught');
  assert.equal(chainTampered.brokenId, 2);

  // 2. Verify 4-tier Historian policy resolver
  const policiesById = new Map([
    ['p-proj', { id: 'p-proj', interval_ms: 300000 }],
    ['p-area', { id: 'p-area', interval_ms: 60000 }],
    ['p-dev', { id: 'p-dev', interval_ms: 5000 }],
    ['p-tag', { id: 'p-tag', interval_ms: 500 }],
  ]);
  const resTag = resolveEffectiveHistorianPolicy({
    tagId: 42, deviceId: 'dev-1', assetNodeIds: ['equip-1', 'area-1', 'site-1'], projectId: 'proj-1',
    policiesById,
    assignments: [
      { target_type: 'project', target_id: 'proj-1', policy_id: 'p-proj' },
      { target_type: 'asset_node', target_id: 'area-1', policy_id: 'p-area' },
      { target_type: 'device', target_id: 'dev-1', policy_id: 'p-dev' },
      { target_type: 'tag', target_id: '42', policy_id: 'p-tag' },
    ],
  });
  assert.equal(resTag.matchedLevel, 'tag');
  assert.equal(resTag.policy.interval_ms, 500);
  console.log('1. Pure domain security & 4-tier policy resolver: PASS');

  // 3. Verify DB Ownership Guard rejects Builder DB
  await withEphemeralPgDb('p1_owner_guard', async ({ db }) => {
    await db.query('CREATE TABLE public.ngx_builder_projects (id TEXT PRIMARY KEY)');
    await assert.rejects(
      () => db.withTx((client) => claimRunnableDatabase(client, 'plant-alpha')),
      /Builder/i,
      'Ownership guard must reject Builder DB',
    );
  });
  console.log('2. DB Ownership Guard rejects Builder DB: PASS');

  // 4. Verify Core Kernel Dynamic Provisioning + All Repositories on Live PG16
  await withEphemeralPgDb('p1_core', async ({ db }) => {
    const health = await db.healthCheck();
    assert.equal(health.ok, true);

    const projectId = generateUuidV7();
    const migResult = await runDynamicMigrations(db, {
      projectId,
      projectSlug: 'plant-alpha',
      projectName: 'Plant Alpha SCADA',
      timezone: 'Asia/Dhaka',
      enabledModules: [],
      migrationsRoot: MIGRATIONS_ROOT,
    });
    assert.deepEqual(migResult.enabledModules, ['core']);
    assert.equal(migResult.appliedMigrations.length, 1);

    const tables = await listRuntimeTables(db);
    assert.equal(
      tables.length,
      EXPECTED_TABLE_COUNTS.core,
      `Expected exact ${EXPECTED_TABLE_COUNTS.core} Core tables, got ${tables.length}: ${tables.join(', ')}`,
    );

    // Idempotent re-run & ownership scope mismatch rejection
    await runDynamicMigrations(db, {
      projectId,
      projectSlug: 'plant-alpha',
      enabledModules: [],
      migrationsRoot: MIGRATIONS_ROOT,
    });
    await assert.rejects(
      () => db.withTx((client) => claimRunnableDatabase(client, 'other-plant-beta')),
      /belongs to another|already owned|owner/i,
    );
    console.log(`3. Core-only provisioning (${tables.length} exact tables) & idempotency: PASS`);

    const repos = createCoreRepositories(db);

    // Branding
    const brand = await repos.projects.upsertBranding({
      projectId,
      appTitle: 'Plant Alpha HMI',
      logoSha256: 'a'.repeat(64),
      logoMimeType: 'image/png',
      themeJson: { mode: 'dark' },
    });
    assert.equal(brand.appTitle, 'Plant Alpha HMI');

    // ISA-95 Hierarchy + Atomic Subtree Rename
    const site = await repos.assets.createAssetNode({
      projectId, nodeType: 'site', nodeCode: 'plant1', name: 'Main Plant 1',
    });
    const area = await repos.assets.createAssetNode({
      projectId, parentId: site.id, nodeType: 'area', nodeCode: 'utility', name: 'Utility Room',
    });
    const equip = await repos.assets.createAssetNode({
      projectId, parentId: area.id, nodeType: 'equipment', nodeCode: 'boiler1', name: 'Boiler 01',
    });
    assert.equal(equip.nodePath, '/plant1/utility/boiler1');

    await repos.assets.renameAssetNodeAtomic(projectId, area.id, {
      nodeCode: 'power_house',
      name: 'Power House',
    });
    const updatedNodes = await repos.assets.listAssetNodes(projectId);
    const updatedEquip = updatedNodes.find((n) => n.id === equip.id);
    assert.equal(updatedEquip.nodePath, '/plant1/power_house/boiler1', 'Atomic subtree rename failed');
    console.log('4. ISA-95 Hierarchy & Atomic Subtree Rename: PASS');

    // Device + 1:1 Endpoint + Soft-Delete + Re-Create with Same Key (Partial Unique Index)
    const dev1 = await repos.devices.createDeviceWithEndpoint({
      projectId,
      assetNodeId: equip.id,
      deviceKey: 'PLC-01',
      displayName: 'Boiler PLC 01',
      deviceType: 'PLC',
      brand: 'Siemens',
      model: 'S7-1200',
      protocolCode: 'modbus-tcp',
      transportKind: 'tcp',
      configStatus: 'complete',
      endpoint: { host: '192.168.1.11', port: 502, unitId: 1 },
    });
    assert.equal(dev1.endpoint.host, '192.168.1.11');

    await repos.devices.softDeleteDevice(projectId, dev1.id);
    const dev1Recreated = await repos.devices.createDeviceWithEndpoint({
      projectId,
      assetNodeId: equip.id,
      deviceKey: 'PLC-01',
      displayName: 'Boiler PLC 01 Rev2',
      deviceType: 'PLC',
      protocolCode: 'modbus-tcp',
      transportKind: 'tcp',
      configStatus: 'complete',
      endpoint: { host: '192.168.1.12', port: 502, unitId: 1 },
    });
    assert.notEqual(dev1Recreated.id, dev1.id);
    assert.equal(dev1Recreated.deviceKey, 'PLC-01');
    console.log('5. Device 1:1 Endpoint & Soft-Delete Partial Unique Index: PASS');

    // Tag + Protocol/Modbus 1:1 Binding + SCD-2 Revision (PSI -> Bar) + Soft-Delete Re-Create
    const t1 = Date.now() - 10_000;
    const tag1 = await repos.tags.createTagWithBinding({
      projectId,
      deviceId: dev1Recreated.id,
      assetNodeId: equip.id,
      tagKey: 'PLC01_SteamPressure',
      displayName: 'Steam Pressure',
      dataType: 'float64',
      unit: 'PSI',
      accessMode: 'read',
      scale: 1.0,
      offsetVal: 0.0,
      pollMs: 1000,
      validFromMs: t1,
      protocolBinding: {
        protocolCode: 'modbus-tcp',
        addressExpr: 'holding:40001',
        byteOrder: 'big_endian',
      },
      modbusBinding: {
        memoryArea: 'holding',
        wireAddress: 40001,
        readFc: 3,
      },
    });
    assert.equal(tag1.unit, 'PSI');
    assert.equal(tag1.modbusBinding.wireAddress, 40001);

    const t2 = t1 + 5_000;
    const tagUpdated = await repos.tags.updateTagWithRevision(tag1.tagId, {
      unit: 'Bar',
      scale: 0.0689476,
      changedAtMs: t2,
    });
    assert.equal(tagUpdated.unit, 'Bar');

    const revBefore = await repos.tags.getTagRevisionAt(tag1.tagId, t1 + 2_000);
    const revAfter = await repos.tags.getTagRevisionAt(tag1.tagId, t2 + 2_000);
    assert.equal(revBefore.unit, 'PSI', 'Historical revision lookup must return PSI');
    assert.equal(revAfter.unit, 'Bar', 'Current revision lookup must return Bar');

    await repos.tags.softDeleteTag(projectId, tag1.tagId);
    const tagRecreated = await repos.tags.createTagWithBinding({
      projectId,
      deviceId: dev1Recreated.id,
      tagKey: 'PLC01_SteamPressure',
      displayName: 'Steam Pressure New',
      dataType: 'float64',
      unit: 'Bar',
      protocolBinding: { protocolCode: 'modbus-tcp', addressExpr: 'holding:40003' },
    });
    assert.notEqual(tagRecreated.tagId, tag1.tagId);
    console.log('6. Canonical Tag, 1:1 Modbus Binding, SCD-2 Revision & Partial UK: PASS');

    // Dynamic UI Custom Columns (Zero ALTER TABLE)
    const def = await repos.customFields.createFieldDef({
      projectId,
      entityType: 'device',
      fieldKey: 'panel_no',
      label: 'Panel No',
      valueType: 'enum',
      allowedValuesJson: ['MCC-01', 'MCC-02', 'MCC-04'],
    });
    await repos.customFields.setFieldValue({
      projectId,
      entityType: 'device',
      fieldDefId: def.id,
      entityId: dev1Recreated.id,
      value: 'MCC-04',
    });
    const matchedIds = await repos.customFields.filterEntityIdsByValue(projectId, 'device', def.id, 'MCC-04');
    assert.deepEqual(matchedIds, [dev1Recreated.id]);
    console.log('7. Zero-ALTER Dynamic UI Custom Columns & Indexed Filtering: PASS');
  });

  console.log('PASS: Phase 1 Verification Suite 100% PASSED!');
}

main().catch((err) => {
  console.error('FAIL:', err);
  process.exit(1);
});
