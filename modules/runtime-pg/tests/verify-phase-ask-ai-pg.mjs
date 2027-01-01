// Phase 1 Ask AI Enterprise Verification Suite (Live PostgreSQL 16):
// Proves:
// 1. Pure helpers: NFKC normalization (CO₂/H₂O/m³/½), camelCase, compound AND tsquery, Bengali Unicode, OPC-UA quality.
// 2. Exact 64-table / 50-table contracts + ZERO sideways FKs preserved after 002_ngx_ai_settings_meta.sql.
// 3. Provider settings: revision++, secret-preserving model-only updates, test invalidation, atomic revision + ABA race guard.
// 4. Scoped conversations, cascading deleteConversations, two-project isolation on tags/messages/evidence.
// 5. Full-tag catalog RAG across 109 tags / 12 devices / ISA-95 hierarchy with ZERO manual notes,
//    wildcard-free ISA-95 `_` node_code scoping, effective asset override, CO₂/m³/5000-char query stress.
// 6. Read-only evidence queries (db.withReadOnlyTx + write rejection & pool recovery):
//    - queryLatestValues two-phase LATERAL seek across all 109 tags + missingTagCount
//    - queryHistorySummary DB-side aggregation, OPC-UA GOOD-only (BAD + UNCERTAIN excluded),
//      mixed-unit protection (hasMixedUnits + null cross-unit math), validTagCount, quality gaps,
//      and zero-loss hybrid rollup + raw fallback + tail stitching
//    - queryAlarmsSummary ISA-18.2 urgency ordering, standingActiveCount vs unackRtnCount,
//      active vs expired shelve check, >100 events exact totals
//    - queryDevicesInventory + strict tagIds ∩ allowedTagIds intersection + allowedTagIds: [] fail-closed
// 7. Soft-disabled module (`disableModule`) returning `moduleInstalled: false` + standalone core+mod_ngx_ai degradation.

import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { withEphemeralPgDb } from './_pgTestHarness.mjs';
import {
  EXPECTED_TABLE_COUNTS,
  OPCUA_STATUS,
  OPTIONAL_MODULE_KEYS,
} from '../domain/constants.mjs';
import { deriveKeyFromSecret, generateUuidV7 } from '../domain/security.mjs';
import {
  disableModule,
  listRuntimeTables,
  runDynamicMigrations,
} from '../infrastructure/migrationRunner.mjs';
import {
  buildIndustrialTsQuery,
  classifyOpcUaQuality,
  createNgxAiRepo,
  tokenizeIndustrialQuery,
} from '../repositories/enterprise/ngxAiRepo.mjs';
import { createCoreRepositories } from '../repositories/core/index.mjs';
import { createPgRunnableRuntime } from '../index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_ROOT = path.resolve(__dirname, '..', 'migrations');

const TABLE_TO_MODULE_PREFIX = [
  ['core_', 'core'],
  ['rt_', 'mod_realtime'],
  ['hist_', 'mod_historian'],
  ['trend_', 'mod_trends'],
  ['alarm_', 'mod_alarms'],
  ['event_', 'mod_events'],
  ['auth_', 'mod_auth'],
  ['design_', 'mod_design'],
  ['recipe_', 'mod_recipes'],
  ['sched_', 'mod_scheduler'],
  ['report_', 'mod_reports'],
  ['ai_', 'mod_ngx_ai'],
  ['api_', 'mod_integrations'],
  ['webhook_', 'mod_integrations'],
  ['cluster_', 'mod_redundancy'],
];

function ownerModuleOf(tableName) {
  for (const [prefix, mod] of TABLE_TO_MODULE_PREFIX) {
    if (tableName.startsWith(prefix)) return mod;
  }
  return 'unknown';
}

function verifyPureHelpers() {
  // CamelCase splitting
  const camelTokens = tokenizeIndustrialQuery('BoilerTempIn');
  assert.ok(camelTokens.includes('boiler'), `Expected 'boiler' in ${JSON.stringify(camelTokens)}`);
  assert.ok(camelTokens.includes('temp'), `Expected 'temp' in ${JSON.stringify(camelTokens)}`);
  assert.ok(camelTokens.includes('in'), `Expected 'in' in ${JSON.stringify(camelTokens)}`);

  // Underscore / industrial code splitting + compound retention
  const emTokens = tokenizeIndustrialQuery('EM01_KW_TOTAL');
  assert.ok(emTokens.includes('em01'));
  assert.ok(emTokens.includes('kw'));
  assert.ok(emTokens.includes('total'));
  assert.ok(emTokens.includes('em01_kw_total'));

  // Compound identifier tsquery uses AND so VFD03_M5 does not false-match PM5320!
  const vfdTsq = buildIndustrialTsQuery('VFD03_M5');
  assert.equal(vfdTsq, '(vfd03:* & m5:*)');

  // Hyphenated equipment code expansion (EM-01 -> em01)
  const hyphenTokens = tokenizeIndustrialQuery('EM-01');
  assert.ok(hyphenTokens.includes('em01'));

  // Unicode NFKC normalization (CO₂, H₂O, m³, ½) + strict PG parser safety
  const chemTsq = buildIndustrialTsQuery('CO₂ H₂O m³ ½');
  assert.ok(chemTsq && chemTsq.includes('co2:*') && chemTsq.includes('h2o:*') && chemTsq.includes('m3:*'));

  // Huge 5,000-char query is bounded safely
  const hugeTsq = buildIndustrialTsQuery('EM01 '.repeat(1000));
  assert.ok(hugeTsq && hugeTsq.length < 200);

  // Bengali Unicode preservation with combining marks
  const bnTokens = tokenizeIndustrialQuery('বয়লার তাপমাত্রা 01');
  assert.ok(bnTokens.includes('বয়লার'));
  assert.ok(bnTokens.includes('তাপমাত্রা'));

  // Strict tsquery injection sanitization
  const tsq = buildIndustrialTsQuery("boiler & !temp | (1=1) :* ' ; --");
  assert.ok(tsq && tsq.includes('boiler:*') && tsq.includes('temp:*'));
  assert.ok(!/[&!():;'"\\-]/.test(tsq.replace(/:\*/g, '').replace(/\s*\|\s*/g, '')));

  // OPC-UA quality semantics
  assert.equal(classifyOpcUaQuality(OPCUA_STATUS.GOOD), 'GOOD');
  assert.equal(classifyOpcUaQuality(OPCUA_STATUS.UNCERTAIN_LAST_USABLE), 'UNCERTAIN');
  assert.equal(classifyOpcUaQuality(OPCUA_STATUS.BAD), 'BAD');
  assert.equal(classifyOpcUaQuality(OPCUA_STATUS.BAD_COMM_FAILURE), 'BAD');

  console.log('1. Pure helpers (NFKC CO₂/m³/½, compound AND tsquery, Bengali, 5k-char bound, OPC-UA): PASS');
}

async function main() {
  console.log('=== Phase 1 Ask AI Verification Suite (Live PG16) ===');
  verifyPureHelpers();

  // 2. Full 64-table enterprise schema + ZERO sideways cross-module FKs after 002_ngx_ai_settings_meta.sql
  await withEphemeralPgDb('p1_askai_64', async ({ db }) => {
    const projectId = generateUuidV7();
    await runDynamicMigrations(db, {
      projectId,
      projectSlug: 'askai-full-64',
      enabledModules: [...OPTIONAL_MODULE_KEYS],
      migrationsRoot: MIGRATIONS_ROOT,
    });

    const tables = await listRuntimeTables(db);
    assert.equal(
      tables.length,
      EXPECTED_TABLE_COUNTS.total,
      `Expected exact 64 tables after 002_ngx_ai_settings_meta.sql, got ${tables.length}`,
    );
    const aiTables = tables.filter((t) => t.startsWith('ai_'));
    assert.equal(aiTables.length, 4, `Expected exact 4 mod_ngx_ai tables, got ${aiTables.join(', ')}`);

    // Verify zero sideways FKs (including soft UUID updated_by_user_id)
    const fkRes = await db.query(`
      SELECT tc.table_name AS source_table, ccu.table_name AS target_table
      FROM information_schema.table_constraints tc
      JOIN information_schema.constraint_column_usage ccu
        ON ccu.constraint_name = tc.constraint_name
       AND ccu.table_schema = tc.table_schema
      WHERE tc.constraint_type = 'FOREIGN KEY'
        AND tc.table_schema = 'public'
        AND tc.table_name NOT LIKE '%_p_%'
    `);
    for (const row of fkRes.rows) {
      const srcMod = ownerModuleOf(row.source_table);
      const tgtMod = ownerModuleOf(row.target_table);
      assert.ok(
        tgtMod === 'core' || tgtMod === srcMod,
        `Sideways FK violation: ${row.source_table} -> ${row.target_table}`,
      );
    }

    const migRes = await db.query(
      `SELECT version FROM core_schema_migrations WHERE module_key = 'mod_ngx_ai' ORDER BY version ASC`,
    );
    assert.deepEqual(
      migRes.rows.map((r) => Number(r.version)),
      [1, 2],
      'mod_ngx_ai must have migrations 1 and 2 applied',
    );
    console.log('2. Exact 64-table contract (4 mod_ngx_ai tables) + ZERO sideways FKs + migration 002: PASS');
  });

  // 3. Full Active 50-table Runtime: ALL C1-C3, H1-H7, M1-M8, L1-L4 proofs
  await withEphemeralPgDb('p1_askai_plant', async ({ db }) => {
    const projectId = generateUuidV7();
    const encKey = deriveKeyFromSecret('ask-ai-phase1-master-key');
    const runtime = await createPgRunnableRuntime({
      db,
      projectId,
      projectSlug: 'askai-109-plant',
      projectName: 'Ask AI 109-Tag Plant',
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
      flushIntervalMs: 500,
    });

    try {
      assert.equal(runtime.tables.length, 50, `Expected 50 active MERGE tables, got ${runtime.tables.length}`);
      const aiRepo = runtime.repos.ngxAi;

      // 3a. H1: withReadOnlyTx write rejection & pool recovery
      await assert.rejects(
        () =>
          db.withReadOnlyTx(async (client) => {
            await client.query(`DELETE FROM core_projects WHERE id = $1`, [projectId]);
          }),
        (err) => err && err.code === '25006',
        'withReadOnlyTx MUST reject writes with PG SQLSTATE 25006',
      );
      const poolOkAfterReject = await db.query(`SELECT 1 AS ok`);
      assert.equal(poolOkAfterReject.rows[0].ok, 1, 'Pool must recover cleanly after read-only rejection');

      // L1: Invalid UUID throws ValidationError (not PG 22P02)
      await assert.rejects(
        () => aiRepo.getProviderSettings('not-a-uuid'),
        (err) => err && err.name === 'ValidationError' && err.code === 'INVALID_UUID',
      );

      // 3b. H7 + M3: Settings revision++, secret-preserving model-only update, test invalidation, stale & ABA race guard
      const userAdminId = generateUuidV7();
      const userOpId = generateUuidV7();

      // Creating initial settings without rawSecret MUST fail
      await assert.rejects(
        () => aiRepo.saveProviderSettings({ projectId, provider: 'gemini', model: 'gemini-2.5-flash' }),
        (err) => err && err.code === 'MISSING_RAW_SECRET',
      );

      const saved1 = await aiRepo.saveProviderSettings({
        projectId,
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        rawSecret: 'AIza-initial-secret',
        updatedByUserId: userAdminId,
      });
      assert.equal(saved1.revision, 1);
      assert.equal(saved1.testOk, null);
      assert.equal(saved1.decryptedSecret, undefined);

      const tTest1 = Date.now();
      const tested1 = await aiRepo.recordTestResult(projectId, {
        revision: 1,
        expectedUpdatedAtMs: saved1.updatedAtMs,
        testOk: true,
        testMessage: 'Connected to Gemini 2.5 Flash (182ms)',
        testedAtMs: tTest1,
      });
      assert.ok(tested1);
      assert.equal(tested1.testOk, true);

      // H7: Model-only update OMITTING rawSecret preserves encrypted_secret atomically & invalidates testOk!
      const saved2 = await aiRepo.saveProviderSettings({
        projectId,
        provider: 'gemini',
        model: 'gemini-2.5-pro',
        updatedByUserId: userOpId,
      });
      assert.equal(saved2.revision, 2);
      assert.equal(saved2.testOk, null, 'Model-only edit must invalidate prior testOk');
      assert.equal(saved2.testedAtMs, null);
      assert.equal(saved2.testMessage, null);
      const decryptedAfterModelEdit = await aiRepo.getProviderSettings(projectId, { includeDecryptedSecret: true });
      assert.equal(decryptedAfterModelEdit.decryptedSecret, 'AIza-initial-secret', 'Encrypted secret MUST be preserved');

      // Stale async test for revision 1 MUST be rejected atomically!
      const staleAttempt = await aiRepo.recordTestResult(projectId, {
        revision: 1,
        testOk: true,
        testMessage: 'Stale revision 1 result must be ignored',
      });
      assert.equal(staleAttempt, null);

      // M3: ABA delete + recreate race guard via expectedUpdatedAtMs
      await aiRepo.clearProviderSettings(projectId);
      const recreated = await aiRepo.saveProviderSettings({
        projectId,
        provider: 'openai',
        model: 'gpt-4.1',
        rawSecret: 'sk-recreated',
        updatedAtMs: saved1.updatedAtMs + 5000,
      });
      assert.equal(recreated.revision, 1);
      const abaAttempt = await aiRepo.recordTestResult(projectId, {
        revision: 1,
        expectedUpdatedAtMs: saved1.updatedAtMs,
        testOk: true,
        testMessage: 'ABA stale test must be rejected',
      });
      assert.equal(abaAttempt, null, 'ABA stale test with old updatedAtMs MUST be rejected');

      // L2: testMessage truncation <= 500 chars
      const longMsgRes = await aiRepo.recordTestResult(projectId, {
        revision: 1,
        expectedUpdatedAtMs: recreated.updatedAtMs,
        testOk: true,
        testMessage: 'X'.repeat(900),
      });
      assert.equal(longMsgRes.testMessage.length, 500);
      await aiRepo.clearProviderSettings(projectId);
      console.log('3. Read-only tx 25006, UUID validation, secret-preserving update, revision & ABA race guard: PASS');

      // 3c. Seed Project B (for strict two-project isolation tests!)
      const projectBId = generateUuidV7();
      await runtime.repos.core.projects.upsertProject({
        id: projectBId,
        projectSlug: 'askai-project-b',
        name: 'Project B Isolated',
      });
      const devB = await runtime.repos.core.devices.createDeviceWithEndpoint({
        projectId: projectBId, deviceKey: 'B-DEV-01', displayName: 'Project B Device',
        protocolCode: 'modbus-tcp', transportKind: 'tcp', configStatus: 'complete',
        endpoint: { host: '10.9.9.1', port: 502 },
      });
      const tagB = await runtime.repos.core.tags.createTagWithBinding({
        projectId: projectBId, deviceId: devB.id, tagKey: 'B_SECRET_TAG', displayName: 'B Secret',
        dataType: 'float64', unit: 'kW',
        protocolBinding: { protocolCode: 'modbus-tcp', addressExpr: 'holding:1' },
      });
      const convBProj = await aiRepo.createConversation({
        projectId: projectBId, ownerUserId: userAdminId, title: 'Project B Private',
      });
      await aiRepo.appendMessage({
        conversationId: convBProj.id, projectId: projectBId, role: 'user', content: 'Project B secret msg',
      });

      // M1 + M2: Two-project isolation proofs!
      await assert.rejects(
        () => aiRepo.upsertTagKnowledge({ projectId, tagId: tagB.tagId, engineeringNotes: 'cross-tenant hijack' }),
        (err) => err && err.code === 'TAG_NOT_FOUND',
        'Project A MUST NOT upsert knowledge for Project B tag',
      );
      await assert.rejects(
        () => aiRepo.appendMessage({ conversationId: convBProj.id, projectId, role: 'user', content: 'hijack' }),
        (err) => err && err.code === 'CONVERSATION_NOT_FOUND',
        'Project A MUST NOT append message to Project B conversation',
      );
      assert.equal(
        (await aiRepo.listMessages(convBProj.id, { projectId })).length,
        0,
        'Project A MUST NOT list Project B conversation messages',
      );

      // Conversations scoped lookup & handover deletion
      const convA = await aiRepo.createConversation({ projectId, ownerUserId: userAdminId, title: 'Admin Shift A' });
      const convB = await aiRepo.createConversation({ projectId, ownerUserId: userOpId, title: 'Operator Shift B' });
      await aiRepo.appendMessage({ conversationId: convA.id, projectId, ownerUserId: userAdminId, role: 'user', content: 'Check EM01' });
      assert.ok(await aiRepo.getConversation(projectId, convA.id, { ownerUserId: userAdminId }));
      assert.equal(await aiRepo.getConversation(projectId, convA.id, { ownerUserId: userOpId }), null);

      const delA = await aiRepo.deleteConversations(projectId, { ownerUserId: userAdminId });
      assert.equal(delA.deletedCount, 1);
      assert.equal((await aiRepo.listMessages(convA.id)).length, 0);
      await aiRepo.deleteConversations(projectId);
      console.log('4. Two-project isolation (M1/M2), scoped conversations & cascading deletes: PASS');

      // 3d. Seed ISA-95 Hierarchy (including `_` wildcard-trap sibling areas!) + 12 Devices + 109 Tags
      const site = await runtime.repos.core.assets.createAssetNode({
        projectId, nodeType: 'site', nodeCode: 'factory1', name: 'Factory 1',
      });
      const areaBoiler = await runtime.repos.core.assets.createAssetNode({
        projectId, parentId: site.id, nodeType: 'area', nodeCode: 'boiler_1', name: 'Boiler House',
      });
      const areaBoilerTrap = await runtime.repos.core.assets.createAssetNode({
        projectId, parentId: site.id, nodeType: 'area', nodeCode: 'boilerX1', name: 'Boiler Wildcard Trap',
      });
      const areaSwitchgear = await runtime.repos.core.assets.createAssetNode({
        projectId, parentId: site.id, nodeType: 'area', nodeCode: 'switchgear', name: 'Switchgear Room',
      });
      const eqMotorLine = await runtime.repos.core.assets.createAssetNode({
        projectId, parentId: areaBoiler.id, nodeType: 'equipment', nodeCode: 'drives', name: 'Motor Drives',
      });
      const eqTrap = await runtime.repos.core.assets.createAssetNode({
        projectId, parentId: areaBoilerTrap.id, nodeType: 'equipment', nodeCode: 'trap_eq', name: 'Trap Equipment',
      });

      const allTags = [];
      const emDevices = [];
      const emTags = [];

      // 5 Energy Meters x 9 tags = 45 tags (unit = kW)
      for (let i = 1; i <= 5; i++) {
        const d = await runtime.repos.core.devices.createDeviceWithEndpoint({
          projectId, assetNodeId: areaSwitchgear.id, deviceKey: `EM-0${i}`, displayName: `Energy Meter 0${i}`,
          deviceType: 'EnergyMeter', brand: 'Schneider', model: 'PM5320', protocolCode: 'modbus-rtu',
          transportKind: 'serial', configStatus: 'complete',
          endpoint: { comPort: 'COM3', baudRate: 9600, slaveId: i },
        });
        emDevices.push(d);
        for (let t = 1; t <= 9; t++) {
          const tagKey = t === 1 ? `EM0${i}_KW_TOTAL` : `EM0${i}_P${t}`;
          const tag = await runtime.repos.core.tags.createTagWithBinding({
            projectId, deviceId: d.id, assetNodeId: areaSwitchgear.id,
            tagKey, displayName: t === 1 ? `EM0${i} Active Power Total` : `EM0${i} Param ${t}`,
            dataType: 'float64', unit: 'kW',
            protocolBinding: { protocolCode: 'modbus-rtu', addressExpr: `holding:${40000 + t}` },
          });
          allTags.push(tag);
          emTags.push(tag);
        }
      }

      // 4 PLCs x 10 tags = 40 tags (unit = C); put PLC-04 in `eqTrap` under `boilerX1` to test `_` wildcard safety!
      for (let i = 1; i <= 4; i++) {
        const targetAsset = i === 4 ? eqTrap.id : areaBoiler.id;
        const d = await runtime.repos.core.devices.createDeviceWithEndpoint({
          projectId, assetNodeId: targetAsset, deviceKey: `PLC-0${i}`, displayName: `Boiler PLC 0${i}`,
          deviceType: 'PLC', brand: 'Siemens', model: 'S7-1500', protocolCode: 'modbus-tcp',
          transportKind: 'tcp', configStatus: 'complete',
          endpoint: { host: `192.168.1.${10 + i}`, port: 502 },
        });
        for (let t = 1; t <= 10; t++) {
          const tagKey = i === 1 && t === 1 ? 'BoilerTempIn' : `PLC0${i}_T${t}`;
          allTags.push(await runtime.repos.core.tags.createTagWithBinding({
            projectId, deviceId: d.id, assetNodeId: targetAsset,
            tagKey, displayName: i === 1 && t === 1 ? 'Boiler Inlet Temperature' : `PLC0${i} Temp ${t}`,
            dataType: 'float64', unit: 'C',
            protocolBinding: { protocolCode: 'modbus-tcp', addressExpr: `holding:${40100 + t}` },
          }));
        }
      }

      // 3 VFDs x 8 tags = 24 tags (unit = Hz) under `eqMotorLine` (child of `boiler_1`)
      for (let i = 1; i <= 3; i++) {
        const d = await runtime.repos.core.devices.createDeviceWithEndpoint({
          projectId, assetNodeId: eqMotorLine.id, deviceKey: `VFD-0${i}`, displayName: `Drive VFD 0${i}`,
          deviceType: 'VFD', brand: 'ABB', model: 'ACS580', protocolCode: 'modbus-tcp',
          transportKind: 'tcp', configStatus: 'complete',
          endpoint: { host: `192.168.1.${20 + i}`, port: 502 },
        });
        for (let t = 1; t <= 8; t++) {
          allTags.push(await runtime.repos.core.tags.createTagWithBinding({
            projectId, deviceId: d.id, assetNodeId: eqMotorLine.id,
            tagKey: `VFD0${i}_M${t}`, displayName: `VFD0${i} Motor ${t}`,
            dataType: 'float64', unit: 'Hz',
            protocolBinding: { protocolCode: 'modbus-tcp', addressExpr: `holding:${40200 + t}` },
          }));
        }
      }
      assert.equal(allTags.length, 109);
      const allTagIds = allTags.map((t) => t.tagId);
      const emTagIds = emTags.map((t) => t.tagId);

      // 3e. Full-tag discovery with ZERO manual notes + ISA-95 `_` wildcard safety + CO₂/5k-char queries
      const allKnowledgePage = await aiRepo.listTagKnowledge(projectId, { limit: 200, offset: 0 });
      assert.equal(allKnowledgePage.total, 109);
      assert.equal(allKnowledgePage.items.length, 109);

      const page2 = await aiRepo.listTagKnowledge(projectId, { limit: 40, offset: 40 });
      assert.equal(page2.total, 109);
      assert.equal(page2.items.length, 40);

      // H3: `boiler_1` MUST match 30 PLC (PLC01..03) + 24 VFD = 54 tags, NOT the 10 PLC-04 tags under `boilerX1`!
      const subtreeBoiler = await aiRepo.searchProjectCatalog(projectId, { assetNodeIds: [areaBoiler.id] });
      assert.equal(
        subtreeBoiler.totalMatched,
        54,
        'Wildcard-free ISA-95 subtree `boiler_1` MUST NOT match sibling `boilerX1` (10 PLC-04 tags)',
      );
      assert.equal(subtreeBoiler.items.some((i) => i.deviceKey === 'PLC-04'), false);

      // H3: Effective asset override — move 1 PLC-01 tag to `areaSwitchgear` temporarily and verify `areaBoiler` excludes it!
      const movedTag = allTags.find((t) => t.tagKey === 'PLC01_T10');
      await db.query(`UPDATE core_tags SET asset_node_id = $1 WHERE tag_id = $2`, [areaSwitchgear.id, movedTag.tagId]);
      const subtreeAfterMove = await aiRepo.searchProjectCatalog(projectId, { assetNodeIds: [areaBoiler.id] });
      assert.equal(subtreeAfterMove.totalMatched, 53, 'Tag reassigned to Switchgear must NOT match device area Boiler');
      assert.equal(subtreeAfterMove.items.some((i) => i.tagId === movedTag.tagId), false);
      await db.query(`UPDATE core_tags SET asset_node_id = $1 WHERE tag_id = $2`, [areaBoiler.id, movedTag.tagId]);

      // Catalog RAG searches with ZERO manual notes
      const hitEmExact = await aiRepo.searchProjectCatalog(projectId, { query: 'EM01_KW_TOTAL' });
      assert.equal(hitEmExact.totalEntitled, 109);
      assert.equal(hitEmExact.items[0].tagKey, 'EM01_KW_TOTAL');

      const hitEmPartial = await aiRepo.searchProjectCatalog(projectId, { query: 'EM01' });
      assert.equal(hitEmPartial.items.filter((i) => i.deviceKey === 'EM-01').length, 9);

      const hitVfd = await aiRepo.searchProjectCatalog(projectId, { query: 'VFD03_M5' });
      assert.equal(hitVfd.items.length, 1, 'VFD03_M5 must match ONLY VFD03_M5, not PM5320 energy meters');
      assert.equal(hitVfd.items[0].tagKey, 'VFD03_M5');

      const hitCamel = await aiRepo.searchProjectCatalog(projectId, { query: 'boiler temp' });
      assert.ok(hitCamel.items.some((i) => i.tagKey === 'BoilerTempIn'));

      // H2: Chemical symbols (CO₂/H₂O/m³/½) & 5,000-char stress query MUST NOT crash PostgreSQL!
      const chemRes = await aiRepo.searchProjectCatalog(projectId, { query: 'CO₂ H₂O m³ ½' });
      assert.equal(chemRes.totalEntitled, 109);
      const hugeRes = await aiRepo.searchProjectCatalog(projectId, { query: 'EM01 '.repeat(1000) });
      assert.ok(hugeRes.totalMatched >= 9);

      // Bengali + English knowledge & OR search + clearTagKnowledge
      const boilerTag = allTags.find((t) => t.tagKey === 'BoilerTempIn');
      await aiRepo.upsertTagKnowledge({
        projectId,
        tagId: boilerTag.tagId,
        engineeringNotes: 'বয়লার তাপমাত্রা primary steam inlet sensor',
        operationalContext: 'Normal operating range 85-115 C',
      });
      const bnHits = await aiRepo.searchTagKnowledge(projectId, 'বয়লার');
      assert.equal(bnHits.length, 1);
      const orHits = await aiRepo.searchTagKnowledge(projectId, 'steam totallyunmatchedterm');
      assert.equal(orHits.length, 1);
      const chemK = await aiRepo.searchTagKnowledge(projectId, 'CO₂ H₂O m³ ½');
      assert.ok(Array.isArray(chemK));
      await aiRepo.clearTagKnowledge(projectId);
      console.log('5. 109-tag RAG, ISA-95 `_` wildcard safety, exact VFD03_M5, CO₂/m³/5k-char, Bengali: PASS');

      // 3f. Seed Historian samples for ALL 109 tags + BAD (999999) + UNCERTAIN (7777) + Quality Gap
      const baseMs = Math.floor((Date.now() - 7_200_000) / 60_000) * 60_000; // 2 hours ago, minute-aligned
      for (const tag of allTags) {
        for (let s = 0; s < 3; s++) {
          runtime.historianWriter.enqueueSample({
            tagId: tag.tagId,
            sourceTsMs: baseMs + s * 1000,
            ingestedTsMs: baseMs + s * 1000 + 25,
            valueNum: 50 + s * 2.5, // 50.0, 52.5, 55.0 -> avg 52.5
            statusCode: OPCUA_STATUS.GOOD,
          });
        }
      }
      // 10 BAD samples (999999.0) — MUST be excluded from min/max/avg/sum!
      for (let i = 0; i < 10; i++) {
        runtime.historianWriter.enqueueSample({
          tagId: allTags[i].tagId,
          sourceTsMs: baseMs + 3000,
          ingestedTsMs: baseMs + 3010,
          valueNum: 999999.0,
          statusCode: OPCUA_STATUS.BAD_COMM_FAILURE,
        });
      }
      // 2 UNCERTAIN samples with DISTINCT extreme value (7777.0) — MUST ALSO be excluded from GOOD aggregates (H5)!
      for (let i = 10; i < 12; i++) {
        runtime.historianWriter.enqueueSample({
          tagId: allTags[i].tagId,
          sourceTsMs: baseMs + 3000,
          ingestedTsMs: baseMs + 3010,
          valueNum: 7777.0,
          statusCode: OPCUA_STATUS.UNCERTAIN_LAST_USABLE,
        });
      }
      // Also ingest 1 sample for Project B tag (to test cross-project evidence isolation)
      runtime.historianWriter.enqueueSample({
        tagId: tagB.tagId,
        sourceTsMs: baseMs,
        ingestedTsMs: baseMs + 10,
        valueNum: 12345.0,
        statusCode: OPCUA_STATUS.GOOD,
      });
      await runtime.historianWriter.flush();

      // Recompute 1m rollups ONLY for the first 20 EM tags (leaving 25 EM tags WITHOUT rollups!)
      await runtime.historianWriter.recomputeRollups({
        tagIds: emTagIds.slice(0, 20),
        fromMs: baseMs,
        toMs: baseMs + 60_000,
      });

      // Add a fresh un-rolled-up TAIL sample 1 hour later (value = 77.0) on EM tag #0 to prove C3 tail stitching!
      const tailTsMs = baseMs + 3_600_000;
      runtime.historianWriter.enqueueSample({
        tagId: emTagIds[0],
        sourceTsMs: tailTsMs,
        ingestedTsMs: tailTsMs + 10,
        valueNum: 77.0,
        statusCode: OPCUA_STATUS.GOOD,
      });
      await runtime.historianWriter.flush();

      await runtime.historianWriter.recordQualityGap({
        projectId,
        deviceId: emDevices[0].id,
        gapStartMs: baseMs + 1000,
        gapEndMs: baseMs + 4000,
        reasonCode: 'COMM_LOST',
      });

      // C2: Two-phase LATERAL queryLatestValues across ALL 109 tags + missingTagCount + Project B isolation
      const latestAll = await aiRepo.queryLatestValues(projectId, {
        tagIds: [...allTagIds, tagB.tagId],
        staleThresholdMs: 30_000,
        nowMs: tailTsMs + 10_000,
      });
      assert.equal(latestAll.moduleInstalled, true);
      assert.equal(latestAll.returnedCount, 109, 'Must return all 109 Project A tags and 0 Project B tags');
      assert.equal(latestAll.missingTagCount, 1, '1 Project B tag ID not in Project A -> missingTagCount=1');
      assert.equal(latestAll.items.some((i) => i.tagId === tagB.tagId), false);
      assert.equal(latestAll.items.filter((i) => i.quality === 'BAD').length, 9, 'Tag 0 now has fresh GOOD tail sample 77.0');
      assert.equal(latestAll.items.filter((i) => i.quality === 'UNCERTAIN').length, 2);

      // H5: Mixed-unit protection on groupBy: 'project' across all 109 mixed-unit tags (kW, C, Hz)
      const histMixed = await aiRepo.queryHistorySummary(projectId, {
        tagIds: allTagIds,
        fromMs: baseMs,
        toMs: baseMs + 60_000,
        groupBy: 'project',
      });
      assert.equal(histMixed.resolution, 'raw');
      assert.equal(histMixed.items.length, 1);
      assert.equal(histMixed.items[0].tagCount, 109);
      assert.equal(histMixed.items[0].validTagCount, 109);
      assert.equal(histMixed.items[0].hasMixedUnits, true, 'kW + C + Hz MUST trigger mixed-unit protection');
      assert.deepEqual(histMixed.items[0].unitsPresent, ['C', 'Hz', 'kW']);
      assert.equal(histMixed.items[0].unit, null);
      assert.equal(histMixed.items[0].sumVal, null, 'Cross-unit sum MUST be null');
      assert.equal(histMixed.items[0].avgVal, null, 'Cross-unit avg MUST be null');
      assert.equal(histMixed.items[0].maxVal, null, 'Cross-unit max MUST be null');
      assert.equal(histMixed.items[0].goodSamples, 327);
      assert.equal(histMixed.items[0].badSamples, 10);
      assert.equal(histMixed.items[0].uncertainSamples, 2);
      assert.equal(histMixed.qualityGaps.length, 1);

      // H5: Uniform-unit 45 EM tags (<6h raw): BOTH BAD (999999) AND UNCERTAIN (7777) excluded from GOOD math!
      const histEmRaw = await aiRepo.queryHistorySummary(projectId, {
        tagIds: emTagIds,
        fromMs: baseMs,
        toMs: baseMs + 60_000,
        groupBy: 'project',
      });
      assert.equal(histEmRaw.items[0].tagCount, 45);
      assert.equal(histEmRaw.items[0].validTagCount, 45);
      assert.equal(histEmRaw.items[0].hasMixedUnits, false);
      assert.equal(histEmRaw.items[0].unit, 'kW');
      assert.equal(histEmRaw.items[0].minVal, 50);
      assert.equal(histEmRaw.items[0].maxVal, 55, 'BOTH BAD (999999) and UNCERTAIN (7777) MUST be excluded from maxVal');
      assert.ok(Math.abs(histEmRaw.items[0].avgVal - 52.5) < 1e-6);
      assert.ok(Math.abs(histEmRaw.items[0].sumOfTagAvg - 45 * 52.5) < 1e-6);
      assert.equal(histEmRaw.items[0].badSamples, 10);
      assert.equal(histEmRaw.items[0].uncertainSamples, 2);

      // H5 + L3: groupBy: 'device' across all 12 single-unit devices ordered by sum_of_tag_avg_desc
      const histByDev = await aiRepo.queryHistorySummary(projectId, {
        tagIds: allTagIds,
        fromMs: baseMs,
        toMs: baseMs + 60_000,
        groupBy: 'device',
        orderBy: 'sum_of_tag_avg_desc',
        limit: 50,
      });
      assert.equal(histByDev.totalGroups, 12);
      assert.equal(histByDev.items.every((d) => d.hasMixedUnits === false), true);
      assert.equal(histByDev.items[0].tagCount, 10, '10-tag PLC devices have highest sum_of_tag_avg (525)');

      // C3: Zero-loss hybrid rollup stitching across 24h window:
      // 20 EM tags rolled up + 25 EM tags raw fallback + fresh un-rolled-up tail sample (77.0) on EM tag #0!
      const histStitched = await aiRepo.queryHistorySummary(projectId, {
        tagIds: emTagIds,
        fromMs: baseMs - 20 * 3_600_000,
        toMs: tailTsMs + 3_600_000,
        groupBy: 'project',
      });
      assert.equal(histStitched.resolution, '1m');
      assert.equal(histStitched.sourceTable, 'hist_rollups_1m');
      assert.equal(histStitched.coverage.rollupTagCount, 20, '20 EM tags served from 1m rollup');
      assert.equal(histStitched.coverage.rawFallbackTagCount, 25, '25 EM tags stitched from raw hist_samples');
      assert.equal(histStitched.coverage.tailRawIncluded, true, 'Un-rolled-up tail sample stitched from raw');
      assert.equal(histStitched.items[0].tagCount, 45, 'ZERO tags silently dropped during rollup query');
      assert.equal(histStitched.items[0].maxVal, 77, 'Fresh tail sample (77.0) stitched while BAD/UNCERTAIN excluded');
      console.log('6. LATERAL latest, GOOD-only OPC-UA, mixed-unit protection & zero-loss hybrid rollup stitching: PASS');

      // 3g. M4: ISA-18.2 Alarms Summary (urgency ordering, standingActiveCount vs unackRtnCount, expired shelf)
      const rCrit = await runtime.repos.alarms.createRule({
        projectId, tagId: boilerTag.tagId, ruleName: 'Boiler Overtemp HIHI',
        alarmClass: 'Safety', limitType: 'HIHI', operator: 'gt', thresholdNum: 120, priority: 'CRITICAL',
        chatterWindowSec: 60, chatterMaxCount: 3,
      });
      const rHigh = await runtime.repos.alarms.createRule({
        projectId, tagId: emTagIds[0], ruleName: 'EM01 Overload HI',
        alarmClass: 'Power', limitType: 'HI', operator: 'gt', thresholdNum: 500, priority: 'HIGH',
        chatterMaxCount: 0,
      });
      const rRtn = await runtime.repos.alarms.createRule({
        projectId, tagId: emTagIds[1], ruleName: 'EM01 Voltage Dip LO',
        alarmClass: 'Power', limitType: 'LO', operator: 'lt', thresholdNum: 200, priority: 'HIGH',
      });
      const vfd3Tag = allTags.find((t) => t.tagKey === 'VFD03_M5');
      const rVfd = await runtime.repos.alarms.createRule({
        projectId, tagId: vfd3Tag.tagId, ruleName: 'VFD03 Overcurrent',
        alarmClass: 'Drive', limitType: 'HI', operator: 'gt', thresholdNum: 60, priority: 'MEDIUM',
      });

      // Raise 105 historical events on rHigh + acknowledge -> ACK_ACTIVE
      for (let e = 0; e < 105; e++) {
        await runtime.repos.alarms.raiseAlarm({
          projectId, ruleId: rHigh.id, triggerValue: String(510 + e), raisedAtMs: baseMs + e * 100,
        });
        if (e < 104) {
          await runtime.repos.alarms.clearAlarm({
            projectId, ruleId: rHigh.id, clearedAtMs: baseMs + e * 100 + 50,
          });
        }
      }
      await runtime.repos.alarms.acknowledgeAlarm({
        projectId, ruleId: rHigh.id, userId: userAdminId, ackNote: 'Investigating', ackedAtMs: baseMs + 15000,
      });

      // Raise + clear rRtn without ack -> UNACK_RTN
      await runtime.repos.alarms.raiseAlarm({
        projectId, ruleId: rRtn.id, triggerValue: '192.0', raisedAtMs: baseMs + 11000,
      });
      await runtime.repos.alarms.clearAlarm({
        projectId, ruleId: rRtn.id, clearedAtMs: baseMs + 11500,
      });

      // Genuine chattering on rCrit -> UNACK_ACTIVE + is_chattering=true
      for (let c = 0; c < 3; c++) {
        await runtime.repos.alarms.raiseAlarm({
          projectId, ruleId: rCrit.id, triggerValue: String(130 + c), raisedAtMs: baseMs + 12000 + c * 200,
        });
        if (c < 2) {
          await runtime.repos.alarms.clearAlarm({
            projectId, ruleId: rCrit.id, clearedAtMs: baseMs + 12000 + c * 200 + 100,
          });
        }
      }

      // Raise and shelve rVfd until baseMs + 3_600_000
      await runtime.repos.alarms.raiseAlarm({
        projectId, ruleId: rVfd.id, triggerValue: '65.2', raisedAtMs: baseMs + 13000,
      });
      await runtime.repos.alarms.suppressAlarm({
        projectId, ruleId: rVfd.id, actionType: 'SHELVE',
        actorUserId: userAdminId, actorNameSnapshot: 'admin',
        reasonCode: 'MAINT', reasonText: 'Drive calibration',
        expiresAtMs: baseMs + 3_600_000, nowMs: baseMs + 13500,
      });

      const alarmSummary = await aiRepo.queryAlarmsSummary(projectId, {
        tagIds: allTagIds,
        fromMs: baseMs,
        toMs: baseMs + 60_000,
        limit: 10,
        nowMs: baseMs + 20_000,
      });
      assert.equal(alarmSummary.moduleInstalled, true);
      assert.equal(alarmSummary.activeSummary.totalActive, 4);
      assert.equal(alarmSummary.activeSummary.standingActiveCount, 3, '2 UNACK_ACTIVE + 1 ACK_ACTIVE');
      assert.equal(alarmSummary.activeSummary.unackRtnCount, 1, '1 UNACK_RTN separated from standing active');
      assert.equal(alarmSummary.activeSummary.chatteringCount, 1);
      assert.equal(alarmSummary.activeSummary.shelvedCount, 1);
      assert.equal(alarmSummary.activeAlarms[0].state, 'UNACK_ACTIVE', 'Urgency order: UNACK_ACTIVE first');
      assert.equal(alarmSummary.activeAlarms[0].priority, 'CRITICAL');
      assert.equal(alarmSummary.activeAlarms[3].state, 'UNACK_RTN', 'UNACK_RTN after standing active alarms');
      assert.equal(alarmSummary.events.length, 10);
      assert.equal(alarmSummary.eventSummary.totalEvents, 110, '105 + 1 + 3 + 1 = 110 exact total events');

      // After shelf expiry, shelvedCount MUST drop to 0!
      const alarmAfterExpiry = await aiRepo.queryAlarmsSummary(projectId, {
        tagIds: allTagIds,
        activeOnly: true,
        nowMs: baseMs + 4_000_000,
      });
      assert.equal(alarmAfterExpiry.activeSummary.shelvedCount, 0, 'Expired shelf must NOT count as actively shelved');
      console.log('7. ISA-18.2 alarms (urgency order, standing vs UNACK_RTN, expired shelf, 110 exact totals): PASS');

      // 3h. C1: Strict Entitlement Scoping Proof (simultaneous tagIds ∩ allowedTagIds + allowedTagIds: [])
      const allowed59TagIds = allTagIds.slice(0, 59);
      const excluded50TagIdSet = new Set(allTagIds.slice(59));
      assert.ok(excluded50TagIdSet.has(vfd3Tag.tagId));

      // Simultaneous tagIds=allTagIds AND allowedTagIds=allowed59TagIds -> MUST intersect to 59!
      const intersectLatest = await aiRepo.queryLatestValues(projectId, {
        tagIds: allTagIds,
        allowedTagIds: allowed59TagIds,
      });
      assert.equal(intersectLatest.returnedCount, 59);
      assert.equal(intersectLatest.items.some((i) => excluded50TagIdSet.has(i.tagId)), false);

      const intersectHist = await aiRepo.queryHistorySummary(projectId, {
        tagIds: allTagIds,
        allowedTagIds: allowed59TagIds,
        fromMs: baseMs,
        toMs: baseMs + 60_000,
        groupBy: 'project',
      });
      assert.equal(intersectHist.items[0].tagCount, 59);

      const intersectAlarms = await aiRepo.queryAlarmsSummary(projectId, {
        tagIds: allTagIds,
        allowedTagIds: allowed59TagIds,
        fromMs: baseMs,
        toMs: baseMs + 60_000,
        nowMs: baseMs + 20_000,
      });
      assert.equal(intersectAlarms.activeAlarms.some((a) => excluded50TagIdSet.has(a.tagId)), false);
      assert.equal(intersectAlarms.activeSummary.shelvedCount, 0);
      assert.equal(intersectAlarms.eventSummary.totalEvents, 109);

      // Scoped search for excluded tag VFD03_M5 MUST return 0!
      const scopedSearch = await aiRepo.searchProjectCatalog(projectId, {
        query: 'VFD03_M5',
        allowedTagIds: allowed59TagIds,
      });
      assert.equal(scopedSearch.totalEntitled, 59);
      assert.equal(scopedSearch.totalMatched, 0, 'Excluded tag VFD03_M5 must NEVER appear in scoped search');

      // allowedTagIds: [] fail-closed across ALL endpoints!
      assert.equal((await aiRepo.listTagKnowledge(projectId, { allowedTagIds: [] })).total, 0);
      assert.equal((await aiRepo.searchProjectCatalog(projectId, { query: 'EM01', allowedTagIds: [] })).totalEntitled, 0);
      assert.equal((await aiRepo.queryLatestValues(projectId, { tagIds: allTagIds, allowedTagIds: [] })).returnedCount, 0);
      assert.equal((await aiRepo.queryHistorySummary(projectId, { tagIds: allTagIds, allowedTagIds: [], fromMs: baseMs, toMs: baseMs + 60_000 })).items.length, 0);
      assert.equal((await aiRepo.queryAlarmsSummary(projectId, { tagIds: allTagIds, allowedTagIds: [] })).activeAlarms.length, 0);
      assert.equal((await aiRepo.queryDevicesInventory(projectId, { allowedTagIds: [] })).totalDevices, 0);
      assert.equal((await aiRepo.queryEvidenceReadOnly(projectId, 'devices', { allowedTagIds: [] })).totalDevices, 0);
      console.log('8. Strict tagIds ∩ allowedTagIds intersection + allowedTagIds: [] fail-closed: PASS');

      // 3i. M6: Soft-disabled optional modules return `moduleInstalled: false` even though tables still exist!
      await disableModule(db, projectId, 'mod_historian');
      await disableModule(db, projectId, 'mod_alarms');
      const disabledLatest = await aiRepo.queryLatestValues(projectId, { tagIds: allTagIds });
      assert.equal(disabledLatest.moduleInstalled, false);
      const disabledHist = await aiRepo.queryHistorySummary(projectId, {
        tagIds: allTagIds, fromMs: baseMs, toMs: baseMs + 60_000,
      });
      assert.equal(disabledHist.moduleInstalled, false);
      const disabledAlarms = await aiRepo.queryAlarmsSummary(projectId, { tagIds: allTagIds });
      assert.equal(disabledAlarms.moduleInstalled, false);
      console.log('9. Soft-disabled modules (disableModule) cleanly return moduleInstalled: false: PASS');
    } finally {
      await runtime.shutdown();
    }
  });

  // 4. Standalone Graceful Degradation: ONLY core + mod_ngx_ai (NO mod_historian, NO mod_alarms!)
  await withEphemeralPgDb('p1_askai_minimal', async ({ db }) => {
    const projectId = generateUuidV7();
    await runDynamicMigrations(db, {
      projectId,
      projectSlug: 'askai-minimal-21',
      enabledModules: ['mod_ngx_ai'],
      migrationsRoot: MIGRATIONS_ROOT,
    });

    const tables = await listRuntimeTables(db);
    assert.equal(tables.length, 21, `Expected 17 core + 4 mod_ngx_ai = 21 tables, got ${tables.length}`);

    const core = createCoreRepositories(db);
    const encKey = deriveKeyFromSecret('minimal-key');
    const aiRepo = createNgxAiRepo(db, { getEncryptionKey: () => encKey });

    const dev = await core.devices.createDeviceWithEndpoint({
      projectId, deviceKey: 'DEV-01', displayName: 'Standalone Sensor', protocolCode: 'modbus-tcp',
      transportKind: 'tcp', configStatus: 'complete', endpoint: { host: '10.0.0.1', port: 502 },
    });
    const tag = await core.tags.createTagWithBinding({
      projectId, deviceId: dev.id, tagKey: 'DEV01_TEMP', displayName: 'Temp',
      dataType: 'float64', unit: 'C', protocolBinding: { protocolCode: 'modbus-tcp', addressExpr: 'holding:1' },
    });

    const latestRes = await aiRepo.queryLatestValues(projectId, { tagIds: [tag.tagId] });
    assert.equal(latestRes.moduleInstalled, false);
    assert.equal(latestRes.moduleKey, 'mod_historian');

    const histRes = await aiRepo.queryHistorySummary(projectId, {
      tagIds: [tag.tagId], fromMs: Date.now() - 60_000, toMs: Date.now(),
    });
    assert.equal(histRes.moduleInstalled, false);
    assert.equal(histRes.moduleKey, 'mod_historian');

    const alarmRes = await aiRepo.queryAlarmsSummary(projectId, { tagIds: [tag.tagId] });
    assert.equal(alarmRes.moduleInstalled, false);
    assert.equal(alarmRes.moduleKey, 'mod_alarms');

    const cat = await aiRepo.searchProjectCatalog(projectId, { query: 'DEV01' });
    assert.equal(cat.totalMatched, 1);
    const inv = await aiRepo.queryDevicesInventory(projectId);
    assert.equal(inv.totalDevices, 1);
    assert.equal(inv.totalEntitledTags, 1);
    console.log('10. Standalone degradation without mod_historian / mod_alarms (moduleInstalled: false, 0 crashes): PASS');
  });

  console.log('PASS: Phase 1 Ask AI Verification Suite 100% PASSED!');
}

main().catch((err) => {
  console.error('FAIL:', err);
  process.exit(1);
});
