// Phase 6 End-to-End Local PostgreSQL 16 + TimescaleDB-Ready Runnable Runtime Verification Suite.
// Boots createPgRunnableRuntime() via public modules/runtime-pg/index.mjs with our 12-device / 109-tag
// plant scenario, verifies dynamic Active MERGE 50-table boot, live ticks -> policy-driven Historian ->
// ISA-18.2 Alarm -> Tamper-Evident Audit -> RBAC -> Dynamic Final Report -> Split Backup -> Clean Shutdown.

import assert from 'node:assert/strict';

import { withEphemeralPgDb } from './_pgTestHarness.mjs';
import {
  createPgRunnableRuntime,
  generateUuidV7,
  deriveKeyFromSecret,
  OPCUA_STATUS,
} from '../index.mjs';

async function main() {
  console.log('=== Phase 6 Verification: Full End-to-End Local PG16 Runnable Runtime ===');

  await withEphemeralPgDb('p6_e2e_plant', async ({ db }) => {
    const projectId = generateUuidV7();
    const encKey = deriveKeyFromSecret('phase6-e2e-local-master-key');

    const runtime = await createPgRunnableRuntime({
      db,
      projectId,
      projectSlug: 'plant-e2e-scada',
      projectName: 'MERGE Local PG16 Enterprise Plant',
      timezone: 'Asia/Dhaka',
      enabledModules: [
        'mod_realtime',
        'mod_historian',
        'mod_trends',
        'mod_alarms',
        'mod_events',
        'mod_auth',
        'mod_scheduler',
        'mod_reports',
        'mod_ngx_ai',
      ],
      getEncryptionKey: () => encKey,
      flushIntervalMs: 100,
      auditFlushIntervalMs: 50,
    });

    try {
      // 1. Verify health & exact dynamic table count (50 active tables, 0 skipped module repos loaded!)
      const h = await runtime.health();
      assert.equal(h.ok, true);
      assert.equal(runtime.tables.length, 50, `Expected 50 active tables, got ${runtime.tables.length}`);
      assert.equal(runtime.repos.design, undefined, 'Unselected mod_design must NOT be instantiated');
      assert.equal(runtime.repos.recipes, undefined, 'Unselected mod_recipes must NOT be instantiated');
      assert.equal(runtime.repos.integrations, undefined, 'Unselected mod_integrations must NOT be instantiated');
      assert.equal(runtime.repos.redundancy, undefined, 'Unselected mod_redundancy must NOT be instantiated');
      console.log(`1. Booted dynamic PG16 runtime (50 exact tables, mode=${runtime.capabilities.mode}, 0 unselected repos): PASS`);

      // 2. ISA-95 Hierarchy + 12 Devices (5 EM, 4 PLC, 3 VFD) + 109 Tags
      const site = await runtime.repos.core.assets.createAssetNode({ projectId, nodeType: 'site', nodeCode: 'factory1', name: 'Factory 1' });
      const area = await runtime.repos.core.assets.createAssetNode({ projectId, parentId: site.id, nodeType: 'area', nodeCode: 'boiler', name: 'Boiler House' });

      const allTags = [];
      const devicesByCat = { em: [], plc: [], vfd: [] };

      for (let i = 1; i <= 5; i++) {
        const d = await runtime.repos.core.devices.createDeviceWithEndpoint({
          projectId, assetNodeId: area.id, deviceKey: `EM-0${i}`, displayName: `Energy Meter 0${i}`,
          deviceType: 'EnergyMeter', protocolCode: 'modbus-rtu', transportKind: 'serial', configStatus: 'complete',
          endpoint: { comPort: 'COM3', baudRate: 9600, slaveId: i },
        });
        devicesByCat.em.push(d);
        for (let t = 1; t <= 9; t++) {
          allTags.push(await runtime.repos.core.tags.createTagWithBinding({
            projectId, deviceId: d.id, assetNodeId: area.id, tagKey: `EM0${i}_P${t}`, displayName: `EM0${i} Param ${t}`,
            dataType: 'float64', unit: 'kW', protocolBinding: { protocolCode: 'modbus-rtu', addressExpr: `holding:${40000 + t}` },
            modbusBinding: { memoryArea: 'holding', wireAddress: 40000 + t, readFc: 3 },
          }));
        }
      }
      for (let i = 1; i <= 4; i++) {
        const d = await runtime.repos.core.devices.createDeviceWithEndpoint({
          projectId, assetNodeId: area.id, deviceKey: `PLC-0${i}`, displayName: `PLC 0${i}`,
          deviceType: 'PLC', protocolCode: 'modbus-tcp', transportKind: 'tcp', configStatus: 'complete',
          endpoint: { host: `192.168.1.${10 + i}`, port: 502 },
        });
        devicesByCat.plc.push(d);
        for (let t = 1; t <= 10; t++) {
          allTags.push(await runtime.repos.core.tags.createTagWithBinding({
            projectId, deviceId: d.id, assetNodeId: area.id, tagKey: `PLC0${i}_T${t}`, displayName: `PLC0${i} Tag ${t}`,
            dataType: 'float64', unit: 'C', protocolBinding: { protocolCode: 'modbus-tcp', addressExpr: `holding:${40100 + t}` },
          }));
        }
      }
      for (let i = 1; i <= 3; i++) {
        const d = await runtime.repos.core.devices.createDeviceWithEndpoint({
          projectId, assetNodeId: area.id, deviceKey: `VFD-0${i}`, displayName: `VFD 0${i}`,
          deviceType: 'VFD', protocolCode: 'modbus-tcp', transportKind: 'tcp', configStatus: 'complete',
          endpoint: { host: `192.168.1.${20 + i}`, port: 502 },
        });
        devicesByCat.vfd.push(d);
        for (let t = 1; t <= 8; t++) {
          allTags.push(await runtime.repos.core.tags.createTagWithBinding({
            projectId, deviceId: d.id, assetNodeId: area.id, tagKey: `VFD0${i}_M${t}`, displayName: `VFD0${i} Motor ${t}`,
            dataType: 'float64', unit: 'Hz', protocolBinding: { protocolCode: 'modbus-tcp', addressExpr: `holding:${40200 + t}` },
          }));
        }
      }
      assert.equal(allTags.length, 109);

      // 3. Configure UI Historian Policies (project default = 1s periodic) & reload engine
      const pol1s = await runtime.repos.historian.createPolicy({
        projectId, policyName: 'Plant 1s Default', storageMode: 'periodic',
        intervalMs: 1000, sampleStrategy: 'instant_snapshot', retentionDays: 90,
      });
      await runtime.repos.historian.assignPolicy({ targetType: 'project', targetId: projectId, policyId: pol1s.id });
      await runtime.reloadHistorianPolicies();

      // 4. Drive 3 seconds of live 109-tag ticks via runtime.ingestLiveTick
      const baseMs = Math.floor(Date.now() / 60000) * 60000;
      for (let s = 0; s < 3; s++) {
        for (const tag of allTags) {
          runtime.ingestLiveTick({
            tagId: tag.tagId, deviceId: tag.deviceId, assetNodeIds: [area.id, site.id], projectId,
            valueNum: 50 + s * 2.5, statusCode: OPCUA_STATUS.GOOD, sourceTsMs: baseMs + s * 1000,
          });
        }
      }
      await runtime.historianWriter.flush();
      await runtime.historianWriter.recomputeRollups({ fromMs: baseMs, toMs: baseMs + 60000 });

      const sampleCountRes = await db.query('SELECT COUNT(*)::int AS cnt FROM public.hist_samples');
      assert.equal(sampleCountRes.rows[0].cnt, 327, '3 seconds x 109 tags = 327 archived rows');
      console.log('2. Seeded 12 devices / 109 tags & archived 327 live samples via policy engine: PASS');

      // 5. Alarm Raise + Audit Trail + RBAC Auth Check
      const plcTag = allTags.find((t) => t.tagKey === 'PLC01_T1');
      const rule = await runtime.repos.alarms.createRule({
        projectId, tagId: plcTag.tagId, ruleName: 'Boiler High Temp',
        alarmClass: 'Safety', limitType: 'HIHI', operator: 'gt', thresholdNum: 120, priority: 'CRITICAL',
      });
      const alarmRes = await runtime.repos.alarms.raiseAlarm({ projectId, ruleId: rule.id, triggerValue: '126.8', raisedAtMs: baseMs + 2000 });
      assert.equal(alarmRes.activeState.state, 'UNACK_ACTIVE');

      await runtime.emitAudit({
        moduleKey: 'mod_alarms', category: 'ALARM', action: 'ALARM_RAISED',
        actorNameSnapshot: 'runtime', targetType: 'alarm_rule', targetId: rule.id,
        result: 'OK', afterJson: { value: 126.8 }, tsMs: baseMs + 2000,
      });

      const adminRole = await runtime.repos.auth.createRole({ projectId, roleName: 'Admin', isSystemAdmin: true });
      const adminUser = await runtime.repos.auth.createUser({ projectId, username: 'admin', password: 'LocalAdmin#2026', roleId: adminRole.id });
      const auth = await runtime.repos.auth.authenticateUser({ projectId, username: 'admin', password: 'LocalAdmin#2026', clientIp: '127.0.0.1' });
      assert.equal(auth.user.id, adminUser.id);
      console.log('3. Alarm raise, sequential hash-chained audit write & RBAC login: PASS');

      // 6. Dynamic Final Report (requests installed + uninstalled modules -> zero crashes!)
      const finalReport = await runtime.buildFinalReport({
        fromMs: baseMs, toMs: baseMs + 60000,
        requestedModules: ['mod_historian', 'mod_alarms', 'mod_events', 'mod_scheduler', 'mod_recipes'],
      });
      assert.deepEqual(finalReport.includedModules.sort(), ['mod_alarms', 'mod_events', 'mod_historian', 'mod_scheduler']);
      assert.ok(finalReport.omittedModules.length === 1);

      // 7. Split Backup Plan & Hash-Chain Verification
      const backup = await runtime.getBackupPlan();
      assert.equal(backup.configBackup.tables.length + backup.coldArchive.tables.length, 50);

      const chain = await runtime.repos.events.verifyProjectHashChain(projectId);
      assert.equal(chain.valid, true);
      assert.equal(chain.checkedCount, 1);
      console.log('4. Dynamic Final Report (omitted mod_recipes cleanly), 50-table Split Backup & Hash Chain: PASS');
    } finally {
      await runtime.shutdown();
    }
  });

  console.log('PASS: Phase 6 End-to-End Local PG16 Runnable Runtime Suite 100% PASSED!');
}

main().catch((err) => {
  console.error('FAIL:', err);
  process.exit(1);
});
