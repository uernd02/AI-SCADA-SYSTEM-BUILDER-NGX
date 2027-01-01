// Phase 3 Live PostgreSQL 16 Verification Suite:
// Verifies ISA-18.2 Alarms (4 tables), Tamper-Evident Event Log (1 partitioned table + serialized hash chain),
// RBAC Security (5 tables), Kiosk Mode (Alarms+Events without mod_auth), 200-alarm flood, and tamper detection.

import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { withEphemeralPgDb } from './_pgTestHarness.mjs';
import { EXPECTED_TABLE_COUNTS } from '../domain/constants.mjs';
import { generateUuidV7 } from '../domain/security.mjs';
import { runDynamicMigrations, listRuntimeTables } from '../infrastructure/migrationRunner.mjs';
import { createCoreRepositories } from '../repositories/core/index.mjs';
import { createSequentialAuditWriter } from '../infrastructure/sequentialAuditWriter.mjs';
import { createOpsRepositories } from '../repositories/ops/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_ROOT = path.resolve(__dirname, '..', 'migrations');

async function main() {
  console.log('=== Phase 3 Verification: Alarms, Tamper-Evident Audit & RBAC (Live PG16) ===');

  // Test A: Kiosk Mode — Alarms + Event Log WITHOUT mod_auth (zero hard FK to auth_users!)
  await withEphemeralPgDb('p3_kiosk', async ({ db }) => {
    const projectId = generateUuidV7();
    await runDynamicMigrations(db, {
      projectId,
      projectSlug: 'plant-kiosk',
      enabledModules: ['mod_alarms', 'mod_events'],
      migrationsRoot: MIGRATIONS_ROOT,
    });

    const tables = await listRuntimeTables(db);
    const expected = EXPECTED_TABLE_COUNTS.core + EXPECTED_TABLE_COUNTS.mod_alarms + EXPECTED_TABLE_COUNTS.mod_events;
    assert.equal(tables.length, expected, `Expected ${expected} tables without mod_auth, got ${tables.length}`);

    const core = createCoreRepositories(db);
    const auditWriter = createSequentialAuditWriter(db, { flushIntervalMs: 50, maxBatchSize: 100 });
    const ops = createOpsRepositories(db);

    const dev = await core.devices.createDeviceWithEndpoint({
      projectId, deviceKey: 'PLC-01', displayName: 'PLC 01', protocolCode: 'modbus-tcp',
      transportKind: 'tcp', configStatus: 'complete', endpoint: { host: '192.168.1.11', port: 502 },
    });
    const tag = await core.tags.createTagWithBinding({
      projectId, deviceId: dev.id, tagKey: 'PLC01_BoilerTemp_C', displayName: 'Boiler Temp',
      dataType: 'float64', unit: 'C', protocolBinding: { protocolCode: 'modbus-tcp', addressExpr: 'holding:40001' },
    });

    // ISA-18.2 Alarm lifecycle + shelving reason enforcement
    const rule = await ops.alarms.createRule({
      projectId, tagId: tag.tagId, ruleName: 'Boiler Overtemp HIHI',
      alarmClass: 'Safety', limitType: 'HIHI', operator: 'gt', thresholdNum: 120,
      priority: 'CRITICAL', ackRequired: true,
    });
    const raised = await ops.alarms.raiseAlarm({ projectId, ruleId: rule.id, triggerValue: '125.4', raisedAtMs: Date.now() });
    assert.equal(raised.activeState.state, 'UNACK_ACTIVE');

    await ops.alarms.acknowledgeAlarm({ projectId, ruleId: rule.id, eventId: raised.event.id, ackNote: 'Inspecting valve' });
    await ops.alarms.clearAlarm({ projectId, ruleId: rule.id, clearedAtMs: Date.now() + 1000 });

    // ISA-18.2 Shelve requires reasonCode
    await assert.rejects(
      () => ops.alarms.suppressAlarm({ projectId, ruleId: rule.id, actionType: 'SHELVE', actorNameSnapshot: 'op1', reasonCode: '' }),
      /reason/i,
    );
    await ops.alarms.suppressAlarm({
      projectId, ruleId: rule.id, actionType: 'SHELVE', actorNameSnapshot: 'op1',
      reasonCode: 'MAINT_CALIBRATION', reasonText: 'Sensor calibration 1hr', expiresAtMs: Date.now() + 3600000,
    });
    const supLog = await ops.alarms.listSuppressionLog(projectId, rule.id);
    assert.equal(supLog.length, 1);
    console.log('1. Kiosk mode (no mod_auth) & ISA-18.2 Alarm lifecycle/shelving audit: PASS');

    // Guardrail #1: 200 concurrent events into sequentialAuditWriter -> 0 deadlocks + 100% valid SHA-256 chain!
    const baseTs = Date.now();
    const promises = [];
    for (let i = 0; i < 200; i++) {
      promises.push(auditWriter.appendEvent({
        projectId,
        tsMs: baseTs + i,
        moduleKey: 'mod_alarms',
        category: 'ALARM',
        action: `FLOOD_EVENT_${i}`,
        actorNameSnapshot: 'runtime',
        targetType: 'tag',
        targetId: String(tag.tagId),
        result: 'OK',
        afterJson: { seq: i, value: 120 + i * 0.1 },
      }));
    }
    const inserted = await Promise.all(promises);
    assert.equal(inserted.length, 200);
    await auditWriter.stop();

    const chainResult = await ops.events.verifyProjectHashChain(projectId);
    assert.equal(chainResult.valid, true, `Expected valid 200-row chain: ${JSON.stringify(chainResult)}`);
    assert.equal(chainResult.checkedCount, 200);
    console.log('2. 200-concurrent alarm flood serialized into valid SHA-256 hash chain (0 deadlocks): PASS');

    // Tamper Detection: directly mutate row #100 in DB and verify chain catches exact broken row!
    const victim = inserted[100];
    const upd = await db.query(`UPDATE public.event_log SET action = 'TAMPERED_BY_ATTACKER' WHERE id = $1 AND ts_ms = $2`, [victim.id, victim.ts_ms]);
    assert.equal(upd.rowCount, 1, 'Tamper UPDATE must mutate exactly 1 row');
    const tampered = await ops.events.verifyProjectHashChain(projectId);
    assert.equal(tampered.valid, false, 'Tampered row MUST invalidate hash chain');
    assert.equal(Number(tampered.brokenId), Number(victim.id), 'Must pinpoint exact tampered row ID');
    console.log(`3. 21 CFR Part 11 Tamper Detection caught mutated row id=${tampered.brokenId}: PASS`);
  });

  // Test B: Full RBAC Security (mod_auth)
  await withEphemeralPgDb('p3_auth', async ({ db }) => {
    const projectId = generateUuidV7();
    await runDynamicMigrations(db, {
      projectId,
      projectSlug: 'plant-rbac',
      enabledModules: ['mod_alarms', 'mod_events', 'mod_auth'],
      migrationsRoot: MIGRATIONS_ROOT,
    });

    const tables = await listRuntimeTables(db);
    const expected =
      EXPECTED_TABLE_COUNTS.core +
      EXPECTED_TABLE_COUNTS.mod_alarms +
      EXPECTED_TABLE_COUNTS.mod_events +
      EXPECTED_TABLE_COUNTS.mod_auth;
    assert.equal(tables.length, expected);

    const core = createCoreRepositories(db);
    const ops = createOpsRepositories(db);

    const site = await core.assets.createAssetNode({ projectId, nodeType: 'site', nodeCode: 's1', name: 'Site 1' });
    const devA = await core.devices.createDeviceWithEndpoint({
      projectId, assetNodeId: site.id, deviceKey: 'VFD-01', displayName: 'VFD 01',
      protocolCode: 'modbus-tcp', transportKind: 'tcp', endpoint: { host: '10.0.0.1', port: 502 },
    });
    const devB = await core.devices.createDeviceWithEndpoint({
      projectId, assetNodeId: site.id, deviceKey: 'PLC-04', displayName: 'PLC 04',
      protocolCode: 'modbus-tcp', transportKind: 'tcp', endpoint: { host: '10.0.0.4', port: 502 },
    });

    const adminRole = await ops.auth.createRole({ projectId, roleName: 'Admin', isSystemAdmin: true });
    const opRole = await ops.auth.createRole({
      projectId, roleName: 'Operator', isSystemAdmin: false,
      permissions: [{ moduleKey: 'mod_alarms', permissionCode: 'operate' }],
    });

    const opUser = await ops.auth.createUser({ projectId, username: 'rahim', password: 'StrongOp#Password1', roleId: opRole.id });
    assert.equal(opUser.passwordHash, undefined, 'createUser must NEVER return password_hash');

    const login = await ops.auth.authenticateUser({ projectId, username: 'rahim', password: 'StrongOp#Password1', clientIp: '127.0.0.1' });
    assert.ok(login.rawToken);
    const session = await ops.auth.validateSession(projectId, login.rawToken);
    assert.equal(session.user.username, 'rahim');

    // Restrict operator to VFD-01 only (deny PLC-04)
    await ops.auth.setUserResourceScopes(opUser.id, [
      { resourceType: 'device', resourceId: devA.id, allowed: true },
      { resourceType: 'device', resourceId: devB.id, allowed: false },
    ]);

    const allowA = await ops.auth.authorizeAction({ projectId, userId: opUser.id, moduleKey: 'mod_alarms', permissionCode: 'operate', deviceId: devA.id });
    const denyB = await ops.auth.authorizeAction({ projectId, userId: opUser.id, moduleKey: 'mod_alarms', permissionCode: 'operate', deviceId: devB.id });
    const denyCfg = await ops.auth.authorizeAction({ projectId, userId: opUser.id, moduleKey: 'mod_alarms', permissionCode: 'configure', deviceId: devA.id });
    assert.equal(allowA.allowed, true);
    assert.equal(denyB.allowed, false);
    assert.equal(denyCfg.allowed, false);

    // Revoke session
    await ops.auth.revokeSession(login.rawToken);
    const afterRevoke = await ops.auth.validateSession(projectId, login.rawToken);
    assert.equal(afterRevoke, null);

    // Verify admin user bypasses restrictions cleanly
    const adminUser = await ops.auth.createUser({ projectId, username: 'superadmin', password: 'Admin#Password99', roleId: adminRole.id });
    const adminCheck = await ops.auth.authorizeAction({ projectId, userId: adminUser.id, moduleKey: 'mod_alarms', permissionCode: 'configure', deviceId: devB.id });
    assert.equal(adminCheck.allowed, true);
    console.log(`4. RBAC (${tables.length} tables), scrypt auth, hashed session revoke & device ACLs: PASS`);
  });

  console.log('PASS: Phase 3 Verification Suite 100% PASSED!');
}

main().catch((err) => {
  console.error('FAIL:', err);
  process.exit(1);
});
