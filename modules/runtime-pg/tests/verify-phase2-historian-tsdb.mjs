// Phase 2 Live PostgreSQL 16 Verification Suite:
// Verifies mod_realtime (1) + mod_historian (8, partitioned/hypertable) + mod_trends (2) = 28 tables with Core.
// Simulates 12 devices / 109 tags (5 Energy Meters, 4 PLCs, 3 VFDs) with user-configurable intervals,
// duplicate timestamp idempotency, slow-window min/max/avg, outage gaps, crash-recovery rollups, and Pivot-Wide.

import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { withEphemeralPgDb } from './_pgTestHarness.mjs';
import { EXPECTED_TABLE_COUNTS, OPCUA_STATUS } from '../domain/constants.mjs';
import { generateUuidV7 } from '../domain/security.mjs';
import { runDynamicMigrations, listRuntimeTables } from '../infrastructure/migrationRunner.mjs';
import { createCoreRepositories } from '../repositories/core/index.mjs';
import { createTelemetryRepositories } from '../repositories/telemetry/index.mjs';
import { createBatchHistorianWriter } from '../infrastructure/batchHistorianWriter.mjs';
import { createHistorianPolicyEngine } from '../services/historianPolicyEngine.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_ROOT = path.resolve(__dirname, '..', 'migrations');

async function main() {
  console.log('=== Phase 2 Verification: Historian, Real-Time & Trends (Live PG16) ===');

  await withEphemeralPgDb('p2_historian', async ({ db }) => {
    const projectId = generateUuidV7();
    await runDynamicMigrations(db, {
      projectId,
      projectSlug: 'plant-historian',
      projectName: 'Plant Historian 109-Tag Test',
      enabledModules: ['mod_realtime', 'mod_historian', 'mod_trends'],
      migrationsRoot: MIGRATIONS_ROOT,
    });

    const tables = await listRuntimeTables(db);
    const expectedCount =
      EXPECTED_TABLE_COUNTS.core +
      EXPECTED_TABLE_COUNTS.mod_realtime +
      EXPECTED_TABLE_COUNTS.mod_historian +
      EXPECTED_TABLE_COUNTS.mod_trends;
    assert.equal(tables.length, expectedCount, `Expected ${expectedCount} tables, got ${tables.length}: ${tables.join(', ')}`);
    console.log(`1. Dynamic provisioning (Core + RealTime + Historian + Trends = ${tables.length} tables): PASS`);

    const core = createCoreRepositories(db);
    const tel = createTelemetryRepositories(db);

    // Seed 12 devices / 109 tags: 5 Energy Meters (x9=45), 4 PLCs (x10=40), 3 VFDs (x8=24)
    const devices = { em: [], plc: [], vfd: [] };
    const tags = { em: [], plc: [], vfd: [] };

    for (let i = 1; i <= 5; i++) {
      const dev = await core.devices.createDeviceWithEndpoint({
        projectId, deviceKey: `EM-0${i}`, displayName: `Energy Meter 0${i}`, deviceType: 'EnergyMeter',
        protocolCode: 'modbus-rtu', transportKind: 'serial', configStatus: 'complete',
        endpoint: { comPort: 'COM3', baudRate: 9600, slaveId: i },
      });
      devices.em.push(dev);
      for (let t = 1; t <= 9; t++) {
        tags.em.push(await core.tags.createTagWithBinding({
          projectId, deviceId: dev.id, tagKey: `EM0${i}_Tag${t}`, displayName: `EM0${i} Tag ${t}`,
          dataType: 'float64', unit: t === 1 ? 'V' : 'kW',
          protocolBinding: { protocolCode: 'modbus-rtu', addressExpr: `holding:${40000 + t}` },
          modbusBinding: { memoryArea: 'holding', wireAddress: 40000 + t, readFc: 3 },
        }));
      }
    }

    for (let i = 1; i <= 4; i++) {
      const dev = await core.devices.createDeviceWithEndpoint({
        projectId, deviceKey: `PLC-0${i}`, displayName: `Boiler PLC 0${i}`, deviceType: 'PLC',
        protocolCode: 'modbus-tcp', transportKind: 'tcp', configStatus: 'complete',
        endpoint: { host: `192.168.1.${10 + i}`, port: 502, unitId: 1 },
      });
      devices.plc.push(dev);
      for (let t = 1; t <= 10; t++) {
        tags.plc.push(await core.tags.createTagWithBinding({
          projectId, deviceId: dev.id, tagKey: `PLC0${i}_Tag${t}`, displayName: `PLC0${i} Tag ${t}`,
          dataType: 'float64', unit: 'C',
          protocolBinding: { protocolCode: 'modbus-tcp', addressExpr: `holding:${40100 + t}` },
        }));
      }
    }

    for (let i = 1; i <= 3; i++) {
      const dev = await core.devices.createDeviceWithEndpoint({
        projectId, deviceKey: `VFD-0${i}`, displayName: `Pump VFD 0${i}`, deviceType: 'VFD',
        protocolCode: 'modbus-tcp', transportKind: 'tcp', configStatus: 'complete',
        endpoint: { host: `192.168.1.${20 + i}`, port: 502, unitId: 1 },
      });
      devices.vfd.push(dev);
      for (let t = 1; t <= 8; t++) {
        tags.vfd.push(await core.tags.createTagWithBinding({
          projectId, deviceId: dev.id, tagKey: `VFD0${i}_Tag${t}`, displayName: `VFD0${i} Tag ${t}`,
          dataType: 'float64', unit: 'Hz',
          protocolBinding: { protocolCode: 'modbus-tcp', addressExpr: `holding:${40200 + t}` },
        }));
      }
    }
    assert.equal(tags.em.length + tags.plc.length + tags.vfd.length, 109);
    console.log('2. Seeded 12 devices / 109 tags (5 EM, 4 PLC, 3 VFD): PASS');

    // Configure user-defined storage policies (NO hardcoding!)
    const polVfdFast = await tel.historian.createPolicy({
      projectId, policyName: 'VFD 1s Fast', storageMode: 'periodic',
      intervalMs: 1000, sampleStrategy: 'instant_snapshot', retentionDays: 90,
    });
    const polPlcCov = await tel.historian.createPolicy({
      projectId, policyName: 'PLC COV 0.5', storageMode: 'cov_with_heartbeat',
      intervalMs: 5000, covDeadband: 0.5, sampleStrategy: 'instant_snapshot', retentionDays: 180,
    });
    const polEmSlowWindow = await tel.historian.createPolicy({
      projectId, policyName: 'EM 5hr Window Summary', storageMode: 'periodic',
      intervalMs: 18_000_000, sampleStrategy: 'window_min_max_avg', retentionDays: 365,
    });

    for (const d of devices.vfd) await tel.historian.assignPolicy({ targetType: 'device', targetId: d.id, policyId: polVfdFast.id });
    for (const d of devices.plc) await tel.historian.assignPolicy({ targetType: 'device', targetId: d.id, policyId: polPlcCov.id });
    for (const d of devices.em)  await tel.historian.assignPolicy({ targetType: 'device', targetId: d.id, policyId: polEmSlowWindow.id });

    const policies = await tel.historian.listPolicies(projectId);
    const assignments = await tel.historian.listPolicyAssignments(projectId);

    const writer = createBatchHistorianWriter(db, { flushIntervalMs: 500, maxBatchSize: 500 });
    const engine = createHistorianPolicyEngine({ writer });
    engine.updatePolicies(policies, assignments);

    // Simulate 5 seconds of live 1s ticks across all 109 tags
    const baseMs = Math.floor(Date.now() / 60000) * 60000;
    for (let sec = 0; sec < 5; sec++) {
      const ts = baseMs + sec * 1000;
      for (const tag of tags.vfd) {
        engine.ingestLiveTick({ tagId: tag.tagId, deviceId: tag.deviceId, projectId, valueNum: 48.0 + sec * 0.5, statusCode: OPCUA_STATUS.GOOD, sourceTsMs: ts });
      }
      for (const tag of tags.plc) {
        // Only jump > 0.5 deadband on sec 0 and sec 3
        const val = sec >= 3 ? 122.0 : 120.0 + sec * 0.1;
        engine.ingestLiveTick({ tagId: tag.tagId, deviceId: tag.deviceId, projectId, valueNum: val, statusCode: OPCUA_STATUS.GOOD, sourceTsMs: ts });
      }
      for (const tag of tags.em) {
        engine.ingestLiveTick({ tagId: tag.tagId, deviceId: tag.deviceId, projectId, valueNum: 230.0 + sec, statusCode: OPCUA_STATUS.GOOD, sourceTsMs: ts });
      }
    }

    // Duplicate timestamp replay (Guardrail #2: must NOT fail batch!)
    writer.enqueueSample({ tagId: tags.vfd[0].tagId, sourceTsMs: baseMs, ingestedTsMs: baseMs + 500, valueNum: 48.1, statusCode: OPCUA_STATUS.GOOD, sourceCode: 2 });
    engine.flushOpenWindows(baseMs + 5000);
    await writer.flush();

    // Check raw VFD samples (5 ticks for VFD01_Tag1)
    const vfdSamples = await tel.historian.querySamples({ tagIds: [tags.vfd[0].tagId], fromMs: baseMs, toMs: baseMs + 10000 });
    assert.equal(vfdSamples.length, 5, 'VFD 1s policy must archive 5 samples');

    // Check PLC COV samples (only sec 0 and sec 3 crossed deadband 0.5 -> 2 samples, not 5!)
    const plcSamples = await tel.historian.querySamples({ tagIds: [tags.plc[0].tagId], fromMs: baseMs, toMs: baseMs + 10000 });
    assert.equal(plcSamples.length, 2, `PLC COV policy should archive 2 samples, got ${plcSamples.length}`);

    // Check Energy Meter 5hr window summary (0 raw samples, 1 window summary with min=230, max=234, avg=232!)
    const emRaw = await tel.historian.querySamples({ tagIds: [tags.em[0].tagId], fromMs: baseMs, toMs: baseMs + 10000 });
    assert.equal(emRaw.length, 0, 'EM 5hr window policy should NOT bloat hist_samples');
    const emWin = await tel.historian.queryWindowSamples({ tagIds: [tags.em[0].tagId], fromMs: baseMs - 18_000_000, toMs: baseMs + 10000 });
    assert.equal(emWin.length, 1);
    assert.equal(emWin[0].minVal, 230);
    assert.equal(emWin[0].maxVal, 234);
    assert.equal(emWin[0].avgVal, 232);
    console.log('3. Policy-driven ingestion (1s VFD, COV PLC, 5hr EM window) & duplicate-ts idempotency: PASS');

    // Crash-recovery rollup recomputation (Guardrail #3)
    await writer.recomputeRollups({ fromMs: baseMs, toMs: baseMs + 60000 });
    const roll1m = await tel.historian.queryRollups({ resolution: '1m', tagIds: [tags.vfd[0].tagId], fromMs: baseMs, toMs: baseMs + 60000 });
    assert.equal(roll1m.length, 1);
    assert.equal(roll1m[0].sampleCount, 5);

    // Outage gap tracking
    const gap = await writer.recordQualityGap({ projectId, deviceId: devices.plc[0].id, gapStartMs: baseMs + 10000, reasonCode: 'COMM_LOST' });
    await writer.closeQualityGap(gap.id, baseMs + 25000);
    const gaps = await tel.historian.queryQualityGaps({ projectId, fromMs: baseMs, toMs: baseMs + 30000 });
    assert.equal(gaps.length, 1);

    // Store Narrow, Present Wide (Pivot-Wide across PLC + VFD)
    const pivot = await tel.historian.queryPivotWide({
      projectId, tagIds: [tags.vfd[0].tagId, tags.plc[0].tagId], fromMs: baseMs, toMs: baseMs + 10000, bucketMs: 1000,
    });
    assert.equal(pivot.columns.length, 2);
    assert.ok(pivot.rows.length >= 2);

    // Real-time pins & Trend views
    await tel.realtime.addPin({ projectId, tagId: tags.vfd[0].tagId, groupName: 'Motors' });
    const pins = await tel.realtime.listPins(projectId);
    assert.equal(pins.length, 1);

    const view = await tel.trends.createTrendView({
      projectId, name: 'Boiler vs VFD', mode: 'multi', defaultRange: '1h',
      pens: [{ tagId: tags.vfd[0].tagId, colorHex: '#2563EB' }, { tagId: tags.plc[0].tagId, colorHex: '#DC2626' }],
    });
    assert.equal(view.pens.length, 2);
    console.log('4. Crash-recovery rollups, outage gaps, Pivot-Wide export, pins & trends: PASS');
  });

  console.log('PASS: Phase 2 Verification Suite 100% PASSED!');
}

main().catch((err) => {
  console.error('FAIL:', err);
  process.exit(1);
});
