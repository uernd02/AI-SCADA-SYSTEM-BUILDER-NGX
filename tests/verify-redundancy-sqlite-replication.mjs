// Verification Suite for Full SQLite WAL State Replication in N-Node Redundancy (`runtimeBridge.mjs`)
// Uses Node.js built-in `node:sqlite` (DatabaseSync) with two independent SQLite databases
// (Primary & Standby) intentionally configured with DIFFERENT AUTOINCREMENT `tag_id` sequences!
// Run via: node tests/verify-redundancy-sqlite-replication.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { createRuntimeBridge } from '../modules/redundancy/infrastructure/runtimeBridge.mjs';

const MAX_PEER_BODY_BYTES = 1024 * 1024; // 1 MB transport ceiling

const FULL_TEST_SCHEMA_DDL = `
CREATE TABLE IF NOT EXISTS ngx_tag_registry (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  tag_name TEXT NOT NULL,
  device_id TEXT,
  device_name TEXT,
  protocol TEXT,
  data_type TEXT,
  unit TEXT,
  access TEXT,
  UNIQUE(project_id, tag_name)
);

CREATE TABLE IF NOT EXISTS ngx_mod_historian_samples (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  tag_id INTEGER NOT NULL,
  tag_name TEXT NOT NULL,
  device_id TEXT,
  ts_ms INTEGER NOT NULL,
  value_num REAL,
  value_text TEXT,
  quality TEXT NOT NULL,
  source TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_hist_proj_tag_ts
  ON ngx_mod_historian_samples(project_id, tag_id, ts_ms);

CREATE INDEX IF NOT EXISTS idx_hist_proj_tagname_ts
  ON ngx_mod_historian_samples(project_id, tag_name, ts_ms);

CREATE TABLE IF NOT EXISTS ngx_mod_historian_rollups_1m (
  project_id TEXT NOT NULL,
  tag_id INTEGER NOT NULL,
  tag_name TEXT NOT NULL,
  bucket_ms INTEGER NOT NULL,
  sample_count INTEGER NOT NULL,
  min_val REAL,
  max_val REAL,
  sum_val REAL,
  avg_val REAL,
  last_val REAL,
  bad_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(project_id, tag_id, bucket_ms)
);

CREATE TABLE IF NOT EXISTS ngx_mod_alarm_rules (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  name TEXT NOT NULL,
  tag_name TEXT NOT NULL,
  device_id TEXT,
  operator TEXT NOT NULL,
  threshold_json TEXT NOT NULL,
  severity TEXT NOT NULL,
  deadband REAL NOT NULL DEFAULT 0,
  delay_seconds INTEGER NOT NULL DEFAULT 0,
  acknowledge_required INTEGER NOT NULL DEFAULT 1,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ngx_mod_alarm_events (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  rule_id TEXT NOT NULL,
  rule_name TEXT NOT NULL,
  tag_name TEXT NOT NULL,
  device_name TEXT,
  severity TEXT NOT NULL,
  state TEXT NOT NULL,
  trigger_value REAL,
  threshold_text TEXT,
  raised_at_ms INTEGER NOT NULL,
  cleared_at_ms INTEGER,
  ack_at_ms INTEGER,
  ack_by TEXT,
  ack_comment TEXT,
  shelved_until_ms INTEGER,
  shelve_comment TEXT
);

CREATE TABLE IF NOT EXISTS ngx_rbac_projects (
  project_id TEXT PRIMARY KEY,
  login_logo TEXT NOT NULL DEFAULT '',
  seeded_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ngx_rbac_roles (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES ngx_rbac_projects(project_id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  is_admin INTEGER NOT NULL DEFAULT 0,
  seeded INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(project_id, name COLLATE NOCASE)
);

CREATE TABLE IF NOT EXISTS ngx_rbac_users (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES ngx_rbac_projects(project_id) ON DELETE CASCADE,
  username TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role_id TEXT NOT NULL REFERENCES ngx_rbac_roles(id) ON DELETE RESTRICT,
  active INTEGER NOT NULL DEFAULT 1,
  seeded INTEGER NOT NULL DEFAULT 0,
  features_json TEXT NOT NULL DEFAULT '[]',
  devices_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(project_id, username COLLATE NOCASE)
);

CREATE TABLE IF NOT EXISTS ngx_rbac_sessions (
  token_hash TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES ngx_rbac_users(id) ON DELETE CASCADE,
  created_at_ms INTEGER NOT NULL,
  expires_at_ms INTEGER NOT NULL,
  last_seen_ms INTEGER NOT NULL,
  ip TEXT,
  user_agent TEXT
);

CREATE TABLE IF NOT EXISTS ngx_mod_recipe_templates (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  equipment_area TEXT,
  block_on_critical_alarms INTEGER NOT NULL DEFAULT 1,
  require_approved INTEGER NOT NULL DEFAULT 1,
  stop_on_error INTEGER NOT NULL DEFAULT 1,
  verify_readback INTEGER NOT NULL DEFAULT 1,
  interlock_tag TEXT,
  interlock_operator TEXT,
  interlock_expected_json TEXT,
  active_recipe_id TEXT,
  active_execution_id TEXT,
  active_loaded_at TEXT,
  active_loaded_by TEXT,
  created_by TEXT,
  updated_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(project_id, name)
);

CREATE TABLE IF NOT EXISTS ngx_mod_recipe_parameters (
  id TEXT PRIMARY KEY,
  template_id TEXT NOT NULL REFERENCES ngx_mod_recipe_templates(id) ON DELETE CASCADE,
  param_key TEXT NOT NULL,
  label TEXT NOT NULL,
  tag_name TEXT NOT NULL,
  mapping_id TEXT,
  data_type TEXT NOT NULL,
  unit TEXT,
  min_value REAL,
  max_value REAL,
  tolerance REAL NOT NULL DEFAULT 0,
  default_value_json TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  UNIQUE(template_id, param_key),
  UNIQUE(template_id, tag_name)
);

CREATE TABLE IF NOT EXISTS ngx_mod_recipes (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  template_id TEXT NOT NULL REFERENCES ngx_mod_recipe_templates(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  code TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'DRAFT',
  description TEXT,
  notes TEXT,
  parent_recipe_id TEXT,
  created_by TEXT,
  updated_by TEXT,
  approved_by TEXT,
  approved_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(project_id, template_id, name, version)
);

CREATE TABLE IF NOT EXISTS ngx_mod_recipe_values (
  id TEXT PRIMARY KEY,
  recipe_id TEXT NOT NULL REFERENCES ngx_mod_recipes(id) ON DELETE CASCADE,
  param_key TEXT NOT NULL,
  tag_name TEXT NOT NULL,
  value_json TEXT NOT NULL,
  UNIQUE(recipe_id, param_key)
);
`;

function openTestRuntimeDb(dbPath, { applySchema = true } = {}) {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
  `);
  if (applySchema) {
    db.exec(FULL_TEST_SCHEMA_DDL);
  }
  let txDepth = 0;
  function runInTx(fn) {
    const isOuter = txDepth === 0;
    const sp = `sp_${txDepth}`;
    db.exec(isOuter ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${sp}`);
    txDepth += 1;
    try {
      const out = fn();
      txDepth -= 1;
      db.exec(isOuter ? 'COMMIT' : `RELEASE SAVEPOINT ${sp}`);
      return out;
    } catch (err) {
      txDepth -= 1;
      try {
        if (isOuter) db.exec('ROLLBACK');
        else {
          db.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
          db.exec(`RELEASE SAVEPOINT ${sp}`);
        }
      } catch {
        // ignore rollback error
      }
      throw err;
    }
  }
  return {
    db,
    dbPath,
    runInTx,
    close() {
      db.close();
    },
  };
}

let passed = 0;
async function test(name, fn) {
  const t0 = Date.now();
  await fn();
  passed += 1;
  console.log(`  [PASS] ${name} (${Date.now() - t0}ms)`);
}

async function run() {
  console.log('\n=== MERGE AI SCADA SQLite WAL Full Replication Verification ===\n');

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'merge-sqlite-repl-'));
  const projectId = 'proj-plant-ha-01';

  const primaryDb = openTestRuntimeDb(path.join(tmpRoot, 'primary.sqlite'));
  const standbyDb = openTestRuntimeDb(path.join(tmpRoot, 'standby.sqlite'));

  const primaryBridge = createRuntimeBridge({
    runtimeDb: primaryDb,
    runtimeProjectId: projectId,
    dataDir: tmpRoot,
  });
  const standbyBridge = createRuntimeBridge({
    runtimeDb: standbyDb,
    runtimeProjectId: projectId,
    dataDir: tmpRoot,
  });

  try {
    // -------------------------------------------------------------------------
    // 1. Tag Registry + Historian Samples with DIFFERENT AUTOINCREMENT tag_ids
    // -------------------------------------------------------------------------
    await test('1. Tag Registry + Historian Samples replicate with cross-DB tag_id remapping & idempotency', async () => {
      // Seed Primary tag registry:
      //   id=1: Boiler.SteamTemp
      //   id=2: Boiler.Pressure
      //   id=3: Turbine.RPM
      const insertRegPrimary = primaryDb.db.prepare(`
        INSERT INTO ngx_tag_registry (project_id, tag_name, device_id, device_name, protocol, data_type, unit, access)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      insertRegPrimary.run(projectId, 'Boiler.SteamTemp', 'plc-1', 'Boiler PLC', 'modbus-tcp', 'float32', 'degC', 'ro');
      insertRegPrimary.run(projectId, 'Boiler.Pressure', 'plc-1', 'Boiler PLC', 'modbus-tcp', 'float32', 'bar', 'ro');
      insertRegPrimary.run(projectId, 'Turbine.RPM', 'plc-2', 'Turbine PLC', 'opc-ua', 'float32', 'rpm', 'ro');

      const pTempId = primaryDb.db.prepare('SELECT id FROM ngx_tag_registry WHERE project_id = ? AND tag_name = ?').get(projectId, 'Boiler.SteamTemp').id;
      const pPressId = primaryDb.db.prepare('SELECT id FROM ngx_tag_registry WHERE project_id = ? AND tag_name = ?').get(projectId, 'Boiler.Pressure').id;
      const pRpmId = primaryDb.db.prepare('SELECT id FROM ngx_tag_registry WHERE project_id = ? AND tag_name = ?').get(projectId, 'Turbine.RPM').id;
      assert.equal(pTempId, 1);
      assert.equal(pPressId, 2);
      assert.equal(pRpmId, 3);

      // Intentionally pre-populate Standby tag registry in a DIFFERENT order with decoy tags!
      //   id=1: Decoy.UnrelatedA
      //   id=2: Decoy.UnrelatedB
      //   id=3: Boiler.Pressure  (Primary id=2 -> Standby id=3)
      //   id=4: Boiler.SteamTemp (Primary id=1 -> Standby id=4)
      //   Turbine.RPM not yet registered on Standby -> should auto-get id=5!
      const insertRegStandby = standbyDb.db.prepare(`
        INSERT INTO ngx_tag_registry (project_id, tag_name, device_id, device_name, protocol, data_type, unit, access)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      insertRegStandby.run(projectId, 'Decoy.UnrelatedA', 'plc-99', 'Decoy', 'modbus-tcp', 'int16', '', 'ro');
      insertRegStandby.run(projectId, 'Decoy.UnrelatedB', 'plc-99', 'Decoy', 'modbus-tcp', 'int16', '', 'ro');
      insertRegStandby.run(projectId, 'Boiler.Pressure', 'plc-1', 'Boiler PLC', 'modbus-tcp', 'float32', null, null);
      insertRegStandby.run(projectId, 'Boiler.SteamTemp', 'plc-1', 'Boiler PLC', 'modbus-tcp', 'float32', null, null);

      const sPressBefore = standbyDb.db.prepare('SELECT id FROM ngx_tag_registry WHERE project_id = ? AND tag_name = ?').get(projectId, 'Boiler.Pressure').id;
      const sTempBefore = standbyDb.db.prepare('SELECT id FROM ngx_tag_registry WHERE project_id = ? AND tag_name = ?').get(projectId, 'Boiler.SteamTemp').id;
      assert.equal(sPressBefore, 3);
      assert.equal(sTempBefore, 4);
      assert.notEqual(pTempId, sTempBefore, 'Primary and Standby tag_id MUST differ for Boiler.SteamTemp');
      assert.notEqual(pPressId, sPressBefore, 'Primary and Standby tag_id MUST differ for Boiler.Pressure');

      // Insert historian samples on Primary using Primary tag_ids (1, 2, 3)
      const insertSample = primaryDb.db.prepare(`
        INSERT INTO ngx_mod_historian_samples (
          project_id, tag_id, tag_name, device_id, ts_ms, value_num, value_text, quality, source
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const baseTs = 1767000000000;
      insertSample.run(projectId, pTempId, 'Boiler.SteamTemp', 'plc-1', baseTs + 1000, 412.5, null, 'GOOD', 'poll');
      insertSample.run(projectId, pTempId, 'Boiler.SteamTemp', 'plc-1', baseTs + 2000, 415.0, null, 'GOOD', 'poll');
      insertSample.run(projectId, pPressId, 'Boiler.Pressure', 'plc-1', baseTs + 1000, 18.4, null, 'GOOD', 'poll');
      insertSample.run(projectId, pRpmId, 'Turbine.RPM', 'plc-2', baseTs + 1500, 3000.25, null, 'GOOD', 'poll');
      insertSample.run(projectId, pTempId, 'Boiler.SteamTemp', 'plc-1', baseTs + 3000, null, 'SENSOR_CAL', 'UNCERTAIN', 'poll');

      // Capture snapshot on Primary and verify payload size << 1MB
      const snap = await primaryBridge.captureSnapshot({ projectId });
      const snapBytes = Buffer.byteLength(JSON.stringify(snap), 'utf8');
      assert.ok(snapBytes < MAX_PEER_BODY_BYTES, `Snapshot (${snapBytes}B) must be strictly below 1MB`);
      assert.equal(snap.tagRegistry.length, 3);
      assert.equal(snap.historianSamples.length, 5);

      // Apply snapshot on Standby
      const applyRes1 = await standbyBridge.applySnapshot(snap, { projectId });
      assert.equal(applyRes1.ok, true);
      assert.equal(applyRes1.tagRegistryApplied, 3);
      assert.equal(applyRes1.historianSamplesApplied, 5);
      assert.equal(applyRes1.historianSamplesDuplicates, 0);

      // Verify Standby tag registry kept its own local IDs AND enriched metadata + added Turbine.RPM
      const sTempRow = standbyDb.db.prepare('SELECT * FROM ngx_tag_registry WHERE project_id = ? AND tag_name = ?').get(projectId, 'Boiler.SteamTemp');
      const sPressRow = standbyDb.db.prepare('SELECT * FROM ngx_tag_registry WHERE project_id = ? AND tag_name = ?').get(projectId, 'Boiler.Pressure');
      const sRpmRow = standbyDb.db.prepare('SELECT * FROM ngx_tag_registry WHERE project_id = ? AND tag_name = ?').get(projectId, 'Turbine.RPM');
      assert.equal(sTempRow.id, 4, 'Standby must preserve local tag_id=4 for Boiler.SteamTemp');
      assert.equal(sTempRow.unit, 'degC', 'Standby tag metadata unit must be backfilled from Primary');
      assert.equal(sPressRow.id, 3, 'Standby must preserve local tag_id=3 for Boiler.Pressure');
      assert.equal(sPressRow.unit, 'bar');
      assert.ok(sRpmRow && Number.isInteger(sRpmRow.id) && sRpmRow.id > 4, 'New tag Turbine.RPM must get a fresh Standby local tag_id > 4');
      assert.notEqual(sRpmRow.id, pRpmId, 'Standby local tag_id for Turbine.RPM must differ from Primary tag_id');
      assert.equal(sRpmRow.protocol, 'opc-ua');

      // Verify ZERO cross-tag corruption in Standby ngx_mod_historian_samples!
      const decoySamples = standbyDb.db.prepare('SELECT * FROM ngx_mod_historian_samples WHERE tag_id IN (1, 2)').all();
      assert.equal(decoySamples.length, 0, 'Decoy tag_ids 1 and 2 on Standby MUST have ZERO samples!');

      const sTempSamples = standbyDb.db.prepare(
        'SELECT * FROM ngx_mod_historian_samples WHERE project_id = ? AND tag_name = ? ORDER BY ts_ms ASC'
      ).all(projectId, 'Boiler.SteamTemp');
      assert.equal(sTempSamples.length, 3);
      assert.ok(sTempSamples.every((r) => r.tag_id === 4), 'Every Boiler.SteamTemp sample on Standby must use local tag_id=4');
      assert.equal(sTempSamples[0].value_num, 412.5);
      assert.equal(sTempSamples[1].value_num, 415.0);
      assert.equal(sTempSamples[2].value_text, 'SENSOR_CAL');
      assert.equal(sTempSamples[2].quality, 'UNCERTAIN');

      const sPressSamples = standbyDb.db.prepare(
        'SELECT * FROM ngx_mod_historian_samples WHERE project_id = ? AND tag_name = ?'
      ).all(projectId, 'Boiler.Pressure');
      assert.equal(sPressSamples.length, 1);
      assert.equal(sPressSamples[0].tag_id, 3);
      assert.equal(sPressSamples[0].value_num, 18.4);

      const sRpmSamples = standbyDb.db.prepare(
        'SELECT * FROM ngx_mod_historian_samples WHERE project_id = ? AND tag_name = ?'
      ).all(projectId, 'Turbine.RPM');
      assert.equal(sRpmSamples.length, 1);
      assert.equal(sRpmSamples[0].tag_id, sRpmRow.id, 'Turbine.RPM sample on Standby must use Standby local tag_id');
      assert.equal(sRpmSamples[0].value_num, 3000.25);

      // Verify 1-minute rollup on Standby uses Standby's remapped tag_id=4
      const sTempRollup = standbyDb.db.prepare(
        'SELECT * FROM ngx_mod_historian_rollups_1m WHERE project_id = ? AND tag_id = ?'
      ).get(projectId, 4);
      assert.ok(sTempRollup, 'Rollup row must exist for remapped Standby tag_id=4');
      assert.equal(sTempRollup.sample_count, 3);
      assert.equal(sTempRollup.bad_count, 1);
      assert.equal(sTempRollup.min_val, 412.5);
      assert.equal(sTempRollup.max_val, 415.0);

      // Replay the EXACT same snapshot -> strictly idempotent (0 duplicates inserted, rollup untouched!)
      const applyRes2 = await standbyBridge.applySnapshot(snap, { projectId });
      assert.equal(applyRes2.ok, true);
      assert.equal(applyRes2.historianSamplesApplied, 0);
      assert.equal(applyRes2.historianSamplesDuplicates, 5);

      const totalAfterReplay = standbyDb.db.prepare('SELECT COUNT(*) AS cnt FROM ngx_mod_historian_samples').get().cnt;
      assert.equal(totalAfterReplay, 5, 'Snapshot replay must NEVER create duplicate historian samples');
      const rollupAfterReplay = standbyDb.db.prepare(
        'SELECT sample_count FROM ngx_mod_historian_rollups_1m WHERE project_id = ? AND tag_id = ?'
      ).get(projectId, 4);
      assert.equal(rollupAfterReplay.sample_count, 3, 'Snapshot replay must NEVER double-count 1m rollups');
    });

    // -------------------------------------------------------------------------
    // 2. Alarms Replication & Monotonicity Guard
    // -------------------------------------------------------------------------
    await test('2. Alarms & alarm monotonicity guard never regress ACTIVE_ACK/CLEARED to ACTIVE_UNACK', async () => {
      const nowIso = '2026-12-29T10:00:00.000Z';
      primaryDb.db.prepare(`
        INSERT INTO ngx_mod_alarm_rules (
          id, project_id, name, tag_name, device_id, operator, threshold_json,
          severity, deadband, delay_seconds, acknowledge_required, enabled, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run('rule-hi-temp', projectId, 'High Steam Temp', 'Boiler.SteamTemp', 'plc-1', '>', '450', 'critical', 2.0, 0, 1, 1, nowIso, nowIso);

      primaryDb.db.prepare(`
        INSERT INTO ngx_mod_alarm_events (
          id, project_id, rule_id, rule_name, tag_name, device_name, severity, state,
          trigger_value, threshold_text, raised_at_ms, cleared_at_ms, ack_at_ms, ack_by, ack_comment,
          shelved_until_ms, shelve_comment
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run('alm-ev-1', projectId, 'rule-hi-temp', 'High Steam Temp', 'Boiler.SteamTemp', 'Boiler PLC', 'critical', 'ACTIVE_UNACK', 462.1, '> 450', 1767000010000, null, null, null, null, null, null);

      const snap1 = await primaryBridge.captureSnapshot({ projectId });
      const res1 = await standbyBridge.applySnapshot(snap1, { projectId });
      assert.equal(res1.ok, true);
      assert.ok(res1.alarmsApplied >= 1);

      const standbyEv1 = standbyDb.db.prepare('SELECT * FROM ngx_mod_alarm_events WHERE id = ?').get('alm-ev-1');
      assert.equal(standbyEv1.state, 'ACTIVE_UNACK');

      // Acknowledge the alarm on Standby (higher rank state: ACTIVE_ACK)
      standbyDb.db.prepare(`
        UPDATE ngx_mod_alarm_events
        SET state = 'ACTIVE_ACK', ack_at_ms = ?, ack_by = 'shift-op', ack_comment = 'Investigating'
        WHERE id = 'alm-ev-1'
      `).run(1767000020000);

      // Replay the STALE ACTIVE_UNACK snapshot from Primary -> monotonicity guard MUST protect ACTIVE_ACK!
      await standbyBridge.applySnapshot(snap1, { projectId });
      const protectedEv = standbyDb.db.prepare('SELECT * FROM ngx_mod_alarm_events WHERE id = ?').get('alm-ev-1');
      assert.equal(protectedEv.state, 'ACTIVE_ACK', 'Stale ACTIVE_UNACK snapshot must NEVER regress ACTIVE_ACK');
      assert.equal(protectedEv.ack_by, 'shift-op');
      assert.equal(protectedEv.ack_at_ms, 1767000020000);

      // Advance Primary to CLEARED -> Standby MUST accept forward transition to CLEARED while preserving ack_by
      primaryDb.db.prepare(`
        UPDATE ngx_mod_alarm_events SET state = 'CLEARED', cleared_at_ms = ? WHERE id = 'alm-ev-1'
      `).run(1767000030000);
      const snap2 = await primaryBridge.captureSnapshot({ projectId });
      await standbyBridge.applySnapshot(snap2, { projectId });

      const clearedEv = standbyDb.db.prepare('SELECT * FROM ngx_mod_alarm_events WHERE id = ?').get('alm-ev-1');
      assert.equal(clearedEv.state, 'CLEARED');
      assert.equal(clearedEv.cleared_at_ms, 1767000030000);
      assert.equal(clearedEv.ack_by, 'shift-op', 'Existing ack_by must be preserved when CLEARED arrives without ack fields');
    });

    // -------------------------------------------------------------------------
    // 3. Recipes Replication (Templates + Params + Recipes + Values) & updated_at Guard
    // -------------------------------------------------------------------------
    await test('3. Recipes replicate cleanly in FK-safe order with updated_at >= guard', async () => {
      const t1 = '2026-12-29T10:00:00.000Z';
      primaryDb.db.prepare(`
        INSERT INTO ngx_mod_recipe_templates (
          id, project_id, name, description, equipment_area,
          block_on_critical_alarms, require_approved, stop_on_error, verify_readback,
          created_by, updated_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 1, 1, 1, 1, 'eng', 'eng', ?, ?)
      `).run('tpl-boiler-1', projectId, 'Boiler Startup', 'Startup setpoints', 'Area-A', t1, t1);

      primaryDb.db.prepare(`
        INSERT INTO ngx_mod_recipe_parameters (
          id, template_id, param_key, label, tag_name, mapping_id, data_type, unit,
          min_value, max_value, tolerance, default_value_json, sort_order
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run('param-1', 'tpl-boiler-1', 'target_temp', 'Target Steam Temp', 'Boiler.SteamTemp', 'm1', 'number', 'degC', 300, 550, 1.5, '420', 0);

      primaryDb.db.prepare(`
        INSERT INTO ngx_mod_recipes (
          id, project_id, template_id, name, code, version, status, description, notes,
          created_by, updated_by, approved_by, approved_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run('rec-1', projectId, 'tpl-boiler-1', 'Grade A Run', 'GR-A', 1, 'APPROVED', 'Standard run', 'v1-initial', 'eng', 'eng', 'admin', t1, t1, t1);

      primaryDb.db.prepare(`
        INSERT INTO ngx_mod_recipe_values (id, recipe_id, param_key, tag_name, value_json)
        VALUES (?, ?, ?, ?, ?)
      `).run('rval-1', 'rec-1', 'target_temp', 'Boiler.SteamTemp', '425');

      const snap1 = await primaryBridge.captureSnapshot({ projectId });
      assert.equal(snap1.recipes.templates.length, 1);
      assert.equal(snap1.recipes.parameters.length, 1);
      assert.equal(snap1.recipes.recipes.length, 1);
      assert.equal(snap1.recipes.values.length, 1);

      const applyRes = await standbyBridge.applySnapshot(snap1, { projectId });
      assert.equal(applyRes.ok, true);
      assert.equal(applyRes.recipesApplied, 2); // 1 template + 1 recipe

      const sRec1 = standbyDb.db.prepare('SELECT * FROM ngx_mod_recipes WHERE id = ?').get('rec-1');
      const sVal1 = standbyDb.db.prepare('SELECT * FROM ngx_mod_recipe_values WHERE recipe_id = ?').get('rec-1');
      assert.equal(sRec1.notes, 'v1-initial');
      assert.equal(sVal1.value_json, '425');

      // Advance recipe on Standby to t2 = 12:00:00Z
      const t2 = '2026-12-29T12:00:00.000Z';
      standbyDb.db.prepare('UPDATE ngx_mod_recipes SET notes = ?, updated_at = ? WHERE id = ?').run('newer-local-t2', t2, 'rec-1');
      standbyDb.db.prepare('UPDATE ngx_mod_recipe_values SET value_json = ? WHERE recipe_id = ?').run('480', 'rec-1');

      // Replay STALE snapshot from t1 = 10:00:00Z -> Standby MUST keep t2!
      const staleRes = await standbyBridge.applySnapshot(snap1, { projectId });
      assert.equal(staleRes.ok, true);
      const afterStaleRec = standbyDb.db.prepare('SELECT * FROM ngx_mod_recipes WHERE id = ?').get('rec-1');
      const afterStaleVal = standbyDb.db.prepare('SELECT * FROM ngx_mod_recipe_values WHERE recipe_id = ?').get('rec-1');
      assert.equal(afterStaleRec.notes, 'newer-local-t2', 'Stale recipe snapshot must NEVER overwrite newer updated_at row');
      assert.equal(afterStaleVal.value_json, '480', 'Stale recipe values must NEVER overwrite newer recipe values');

      // Update Primary recipe to t3 = 13:00:00Z (with regenerated value UUID like real recipes/repository.mjs!)
      const t3 = '2026-12-29T13:00:00.000Z';
      primaryDb.db.prepare('UPDATE ngx_mod_recipes SET notes = ?, updated_at = ? WHERE id = ?').run('newest-primary-t3', t3, 'rec-1');
      primaryDb.db.prepare('DELETE FROM ngx_mod_recipe_values WHERE recipe_id = ?').run('rec-1');
      primaryDb.db.prepare('INSERT INTO ngx_mod_recipe_values (id, recipe_id, param_key, tag_name, value_json) VALUES (?, ?, ?, ?, ?)').run(
        'rval-regenerated-uuid', 'rec-1', 'target_temp', 'Boiler.SteamTemp', '510'
      );

      const snap3 = await primaryBridge.captureSnapshot({ projectId });
      await standbyBridge.applySnapshot(snap3, { projectId });
      const afterNewerRec = standbyDb.db.prepare('SELECT * FROM ngx_mod_recipes WHERE id = ?').get('rec-1');
      const afterNewerVal = standbyDb.db.prepare('SELECT * FROM ngx_mod_recipe_values WHERE recipe_id = ?').get('rec-1');
      assert.equal(afterNewerRec.notes, 'newest-primary-t3');
      assert.equal(afterNewerVal.value_json, '510');
    });

    // -------------------------------------------------------------------------
    // 4. Incremental Cursor in getDeltaSince() & applyDeltaBatch() Persistence + Unknown Kind Safety
    // -------------------------------------------------------------------------
    await test('4. getDeltaSince() incremental cursor drains zero-gap deltas & applyDeltaBatch() persists historian/recipe/tag_registry without false applied on unknown kinds', async () => {
      // Currently Primary has 5 historian samples (ids 1..5). Add 4 more samples (ids 6..9).
      const pTempId = primaryDb.db.prepare('SELECT id FROM ngx_tag_registry WHERE project_id = ? AND tag_name = ?').get(projectId, 'Boiler.SteamTemp').id;
      const pRpmId = primaryDb.db.prepare('SELECT id FROM ngx_tag_registry WHERE project_id = ? AND tag_name = ?').get(projectId, 'Turbine.RPM').id;

      const insertSample = primaryDb.db.prepare(`
        INSERT INTO ngx_mod_historian_samples (
          project_id, tag_id, tag_name, device_id, ts_ms, value_num, value_text, quality, source
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const baseTs = 1767000100000;
      insertSample.run(projectId, pTempId, 'Boiler.SteamTemp', 'plc-1', baseTs + 1000, 420.1, null, 'GOOD', 'poll'); // id=6
      insertSample.run(projectId, pRpmId, 'Turbine.RPM', 'plc-2', baseTs + 2000, 3010.0, null, 'GOOD', 'poll');      // id=7
      insertSample.run(projectId, pTempId, 'Boiler.SteamTemp', 'plc-1', baseTs + 3000, 421.2, null, 'GOOD', 'poll'); // id=8
      insertSample.run(projectId, pRpmId, 'Turbine.RPM', 'plc-2', baseTs + 4000, 3020.5, null, 'GOOD', 'poll');      // id=9

      // Drain incrementally starting after id=5 with batch limit=2
      const d1 = await primaryBridge.getDeltaSince(5, { projectId, limit: 2, includeSnapshot: false });
      assert.equal(d1.hasMore, true);
      assert.equal(d1.items.length, 1);
      assert.equal(d1.items[0].kind, 'historian');
      assert.deepEqual(d1.items[0].payload.samples.map((s) => s.id), [6, 7]);
      assert.equal(d1.nextCursor, 7);

      const d2 = await primaryBridge.getDeltaSince(d1.nextCursor, { projectId, limit: 2, includeSnapshot: false });
      assert.equal(d2.hasMore, false);
      assert.equal(d2.items.length, 1);
      assert.equal(d2.items[0].kind, 'historian');
      assert.deepEqual(d2.items[0].payload.samples.map((s) => s.id), [8, 9]);
      assert.equal(d2.nextCursor, 9);

      // Empty poll must NOT advance cursor past 9 (otherwise future id=10 would be skipped!)
      const dEmpty = await primaryBridge.getDeltaSince(d2.nextCursor, { projectId, includeSnapshot: true });
      assert.equal(dEmpty.nextCursor, 9, 'Empty delta poll must NOT jump cursor past last historian id');
      assert.equal(dEmpty.items.some((i) => i.kind === 'historian'), false);
      assert.equal(dEmpty.items.some((i) => i.kind === 'state_snapshot'), true);

      // Insert row id=10 and prove cursor 9 catches it with zero gaps!
      insertSample.run(projectId, pTempId, 'Boiler.SteamTemp', 'plc-1', baseTs + 5000, 422.3, null, 'GOOD', 'poll'); // id=10
      const d3 = await primaryBridge.getDeltaSince(dEmpty.nextCursor, { projectId, includeSnapshot: false });
      assert.equal(d3.nextCursor, 10);
      assert.deepEqual(d3.items[0].payload.samples.map((s) => s.id), [10]);

      // Apply historian deltas to Standby via applyDeltaBatch()!
      const batchRes = await standbyBridge.applyDeltaBatch([...d1.items, ...d2.items, ...d3.items], { projectId });
      assert.equal(batchRes.ok, true);
      assert.equal(batchRes.applied, 3);
      assert.equal(batchRes.skipped, 0);

      // Verify Standby actually persisted all 5 new samples (total = 10) with correct local remapped tag_ids!
      const totalStandby = standbyDb.db.prepare('SELECT COUNT(*) AS cnt FROM ngx_mod_historian_samples').get().cnt;
      assert.equal(totalStandby, 10, 'applyDeltaBatch(historian) must genuinely persist samples to SQLite');

      const latestTemp = standbyDb.db.prepare(
        'SELECT tag_id, value_num FROM ngx_mod_historian_samples WHERE tag_name = ? ORDER BY ts_ms DESC LIMIT 1'
      ).get('Boiler.SteamTemp');
      assert.equal(latestTemp.tag_id, 4, 'Delta-applied Boiler.SteamTemp sample must remap to local tag_id=4');
      assert.equal(latestTemp.value_num, 422.3);

      const standbyRpmLocalId = standbyDb.db.prepare(
        'SELECT id FROM ngx_tag_registry WHERE project_id = ? AND tag_name = ?'
      ).get(projectId, 'Turbine.RPM').id;
      const latestRpm = standbyDb.db.prepare(
        'SELECT tag_id, value_num FROM ngx_mod_historian_samples WHERE tag_name = ? ORDER BY ts_ms DESC LIMIT 1'
      ).get('Turbine.RPM');
      assert.equal(latestRpm.tag_id, standbyRpmLocalId, 'Delta-applied Turbine.RPM sample must remap to Standby local tag_id');
      assert.equal(latestRpm.value_num, 3020.5);

      // Replay exact same historian deltas -> ZERO duplicates added!
      await standbyBridge.applyDeltaBatch([...d1.items, ...d2.items, ...d3.items], { projectId });
      const totalAfterReplay = standbyDb.db.prepare('SELECT COUNT(*) AS cnt FROM ngx_mod_historian_samples').get().cnt;
      assert.equal(totalAfterReplay, 10, 'Replaying historian delta batches must NOT create duplicates');

      // Test tag_registry + recipe + UNKNOWN delta kinds in applyDeltaBatch()
      const mixedRes = await standbyBridge.applyDeltaBatch([
        {
          kind: 'tag_registry',
          payload: {
            projectId,
            tags: [{ project_id: projectId, tag_name: 'Feedwater.Flow', device_id: 'plc-3', unit: 'm3/h', protocol: 'modbus-tcp' }],
          },
        },
        {
          kind: 'recipe',
          payload: {
            id: 'rec-delta-2',
            project_id: projectId,
            template_id: 'tpl-boiler-1',
            name: 'Grade B Delta',
            code: 'GR-B',
            version: 1,
            status: 'DRAFT',
            notes: 'via-delta',
            created_at: '2026-12-29T14:00:00.000Z',
            updated_at: '2026-12-29T14:00:00.000Z',
          },
        },
        { kind: 'unrecognized_alien_delta', payload: { secret: 'nope' } },
        { kind: 'another_unknown_kind', payload: { x: 1 } },
      ], { projectId });

      assert.equal(mixedRes.ok, true);
      assert.equal(mixedRes.applied, 2, 'Only tag_registry + recipe should count as applied');
      assert.equal(mixedRes.skipped, 2, 'Unrecognized delta kinds MUST increment skipped, NEVER applied!');

      const regRow = standbyDb.db.prepare('SELECT * FROM ngx_tag_registry WHERE project_id = ? AND tag_name = ?').get(projectId, 'Feedwater.Flow');
      assert.ok(regRow && regRow.unit === 'm3/h');
      const recDeltaRow = standbyDb.db.prepare('SELECT * FROM ngx_mod_recipes WHERE id = ?').get('rec-delta-2');
      assert.ok(recDeltaRow && recDeltaRow.notes === 'via-delta');

      // Verify unknown kind alone returns applied=0, skipped=1
      const unknownOnly = await standbyBridge.applyDeltaBatch([
        { kind: 'totally_unknown_event', payload: { foo: 'bar' } },
      ], { projectId });
      assert.equal(unknownOnly.ok, true);
      assert.equal(unknownOnly.applied, 0, 'Unknown delta kind MUST NEVER falsely increment applied');
      assert.equal(unknownOnly.skipped, 1);
    });

    // -------------------------------------------------------------------------
    // 5. IEC 62443 Security Invariant: ZERO password_hash or Secret Leakage
    // -------------------------------------------------------------------------
    await test('5. IEC 62443 Security Invariant: ZERO password_hash or credential leakage in snapshots & deltas', async () => {
      const nowIso = '2026-12-29T10:00:00.000Z';
      const secretSalt = 'UNIQUE_SCRYPT_SALT_99887766';
      const secretPwHash = `scrypt$${secretSalt}$SUPER_SECRET_PASSWORD_HASH_AABBCCDDEEFF`;
      const activeTokenHash = 'sha256_active_session_token_hash_1234567890abcdef';
      const futureExpMs = Date.now() + 3600_000;

      // Seed RBAC project, role, user (with real password_hash), and active session on Primary
      for (const targetDb of [primaryDb, standbyDb]) {
        targetDb.db.prepare('INSERT INTO ngx_rbac_projects (project_id, login_logo, seeded_at, updated_at) VALUES (?, ?, ?, ?)').run(
          projectId, '', nowIso, nowIso
        );
        targetDb.db.prepare('INSERT INTO ngx_rbac_roles (id, project_id, name, is_admin, seeded, created_at, updated_at) VALUES (?, ?, ?, 1, 1, ?, ?)').run(
          'role-admin', projectId, 'Admin', nowIso, nowIso
        );
        targetDb.db.prepare(`
          INSERT INTO ngx_rbac_users (id, project_id, username, password_hash, role_id, active, seeded, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, 1, 1, ?, ?)
        `).run('user-admin-1', projectId, 'admin', secretPwHash, 'role-admin', nowIso, nowIso);
      }

      // Active session exists ONLY on Primary initially
      primaryDb.db.prepare(`
        INSERT INTO ngx_rbac_sessions (token_hash, project_id, user_id, created_at_ms, expires_at_ms, last_seen_ms)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(activeTokenHash, projectId, 'user-admin-1', Date.now(), futureExpMs, Date.now());

      const snap = await primaryBridge.captureSnapshot({ projectId });
      const delta = await primaryBridge.getDeltaSince(0, { projectId, includeSnapshot: true });

      const snapJson = JSON.stringify(snap);
      const deltaJson = JSON.stringify(delta);

      for (const [label, jsonText] of [['snapshot', snapJson], ['delta', deltaJson]]) {
        assert.equal(jsonText.includes(secretPwHash), false, `${label} must NEVER contain password_hash value`);
        assert.equal(jsonText.includes(secretSalt), false, `${label} must NEVER contain password salt`);
        assert.equal(jsonText.includes('password_hash'), false, `${label} must NEVER include password_hash key`);
        assert.equal(jsonText.includes('passwordHash'), false, `${label} must NEVER include passwordHash key`);
        assert.equal(jsonText.includes('api_key'), false, `${label} must NEVER include api_key`);
        assert.equal(jsonText.includes('private_key'), false, `${label} must NEVER include private_key`);
      }

      // Verify active session token hash DOES replicate cleanly to Standby
      assert.equal(snap.rbacSessions.length, 1);
      assert.equal(snap.rbacSessions[0].token_hash, activeTokenHash);

      const applyRes = await standbyBridge.applySnapshot(snap, { projectId });
      assert.equal(applyRes.sessionsApplied, 1);
      const standbySession = standbyDb.db.prepare('SELECT * FROM ngx_rbac_sessions WHERE token_hash = ?').get(activeTokenHash);
      assert.ok(standbySession, 'Active session token hash must replicate to Standby');
      assert.equal(standbySession.user_id, 'user-admin-1');
    });

    // -------------------------------------------------------------------------
    // 6. Optional / Missing Tables Graceful Degradation (No Crashes, No False Applied)
    // -------------------------------------------------------------------------
    await test('6. Missing optional tables degrade safely without crashing or falsely claiming applied', async () => {
      const emptyDb = openTestRuntimeDb(path.join(tmpRoot, 'empty.sqlite'), { applySchema: false });
      const emptyBridge = createRuntimeBridge({ runtimeDb: emptyDb, runtimeProjectId: projectId });
      try {
        const snap = await emptyBridge.captureSnapshot({ projectId });
        assert.deepEqual(snap.tagRegistry, []);
        assert.deepEqual(snap.historianSamples, []);
        assert.deepEqual(snap.recipes, { templates: [], parameters: [], recipes: [], values: [] });

        const applyRes = await emptyBridge.applySnapshot(snap, { projectId });
        assert.equal(applyRes.ok, true);

        const deltaRes = await emptyBridge.applyDeltaBatch([
          { kind: 'historian', payload: { samples: [{ project_id: projectId, tag_name: 'T1', ts_ms: Date.now(), value_num: 1 }] } },
          { kind: 'recipe', payload: { id: 'r1', project_id: projectId, name: 'Test', updated_at: new Date().toISOString() } },
          { kind: 'tag_registry', payload: [{ project_id: projectId, tag_name: 'T1' }] },
        ], { projectId });
        assert.equal(deltaRes.ok, true);
        assert.equal(deltaRes.applied, 0, 'Missing tables must NOT falsely increment applied');
        assert.equal(deltaRes.skipped, 3);
      } finally {
        emptyBridge.close();
        emptyDb.close();
      }
    });

    // -------------------------------------------------------------------------
    // 7. Orphan Recipe FK Safety, Natural UNIQUE Collision Safety & Rollback-Safe Counters
    // -------------------------------------------------------------------------
    await test('7. Orphan recipes & natural UNIQUE collisions do NOT roll back valid templates/recipes, and tx rollback returns 0 applied', async () => {
      const iso = '2026-12-29T15:00:00.000Z';

      // Apply a mixed batch containing:
      //  - 1 valid new template (`tpl-valid-7`) + its parameter
      //  - 1 colliding template with DIFFERENT id (`tpl-name-collision`) but SAME (project_id, name) as existing `Boiler Startup`
      //  - 1 valid recipe (`rec-valid-7`) referencing `tpl-valid-7` + its value
      //  - 1 ORPHAN recipe (`rec-orphan-7`) referencing a non-existent parent template (`tpl-does-not-exist`)
      //  - 1 colliding recipe with DIFFERENT id (`rec-nat-collision`) but SAME (project_id, template_id, name, version) as `rec-1`
      const mixedSnapshot = {
        version: 99,
        projectId,
        capturedAtMs: Date.now(),
        recipes: {
          templates: [
            {
              id: 'tpl-valid-7',
              project_id: projectId,
              name: 'Cooling Tower Template',
              description: 'Valid template in mixed batch',
              created_at: iso,
              updated_at: iso,
            },
            {
              id: 'tpl-name-collision',
              project_id: projectId,
              name: 'Boiler Startup', // Collides with existing tpl-boiler-1 UNIQUE(project_id, name)
              description: 'Conflicting natural key',
              created_at: iso,
              updated_at: iso,
            },
          ],
          parameters: [
            {
              id: 'param-valid-7',
              template_id: 'tpl-valid-7',
              param_key: 'fan_speed',
              label: 'Fan Speed',
              tag_name: 'Cooling.FanSpeed',
              data_type: 'number',
              default_value_json: '75',
              sort_order: 0,
            },
          ],
          recipes: [
            {
              id: 'rec-valid-7',
              project_id: projectId,
              template_id: 'tpl-valid-7',
              name: 'Summer Cooling',
              code: 'CT-SUM',
              version: 1,
              status: 'APPROVED',
              notes: 'valid-survived',
              created_at: iso,
              updated_at: iso,
            },
            {
              id: 'rec-orphan-7',
              project_id: projectId,
              template_id: 'tpl-does-not-exist', // Missing parent template!
              name: 'Orphan Recipe',
              code: 'ORPH-1',
              version: 1,
              status: 'DRAFT',
              created_at: iso,
              updated_at: iso,
            },
            {
              id: 'rec-nat-collision',
              project_id: projectId,
              template_id: 'tpl-boiler-1',
              name: 'Grade A Run', // Collides with existing rec-1 UNIQUE(project_id, template_id, name, version)
              code: 'GR-A-DUP',
              version: 1,
              status: 'DRAFT',
              created_at: iso,
              updated_at: iso,
            },
          ],
          values: [
            {
              id: 'rval-valid-7',
              recipe_id: 'rec-valid-7',
              param_key: 'fan_speed',
              tag_name: 'Cooling.FanSpeed',
              value_json: '82',
            },
            {
              id: 'rval-orphan-7',
              recipe_id: 'rec-orphan-7',
              param_key: 'fan_speed',
              tag_name: 'Cooling.FanSpeed',
              value_json: '10',
            },
          ],
        },
      };

      const applyRes = await standbyBridge.applySnapshot(mixedSnapshot, { projectId });
      assert.equal(applyRes.ok, true);
      assert.equal(applyRes.recipesApplied, 2, 'Exactly 1 valid template + 1 valid recipe must be counted as applied');

      // Verify valid template, parameter, recipe, and value committed cleanly
      const validTpl = standbyDb.db.prepare('SELECT * FROM ngx_mod_recipe_templates WHERE id = ?').get('tpl-valid-7');
      const validParam = standbyDb.db.prepare('SELECT * FROM ngx_mod_recipe_parameters WHERE id = ?').get('param-valid-7');
      const validRec = standbyDb.db.prepare('SELECT * FROM ngx_mod_recipes WHERE id = ?').get('rec-valid-7');
      const validVal = standbyDb.db.prepare('SELECT * FROM ngx_mod_recipe_values WHERE id = ?').get('rval-valid-7');
      assert.ok(validTpl && validTpl.name === 'Cooling Tower Template', 'Valid template MUST survive orphan/collision siblings');
      assert.ok(validParam && validParam.param_key === 'fan_speed', 'Valid parameter MUST commit');
      assert.ok(validRec && validRec.notes === 'valid-survived', 'Valid recipe MUST survive orphan/collision siblings');
      assert.ok(validVal && validVal.value_json === '82', 'Valid recipe value MUST commit');

      // Verify orphan and natural-key collisions were skipped cleanly
      assert.equal(standbyDb.db.prepare('SELECT * FROM ngx_mod_recipes WHERE id = ?').get('rec-orphan-7'), undefined);
      assert.equal(standbyDb.db.prepare('SELECT * FROM ngx_mod_recipe_templates WHERE id = ?').get('tpl-name-collision'), undefined);
      assert.equal(standbyDb.db.prepare('SELECT * FROM ngx_mod_recipes WHERE id = ?').get('rec-nat-collision'), undefined);

      // Verify rollback-safe counters: if runInTx throws after partial inserts, ALL apply* functions return 0!
      const rollbackRuntimeDb = {
        db: standbyDb.db,
        runInTx: (fn) => {
          standbyDb.db.exec('BEGIN IMMEDIATE');
          try {
            fn();
            // Simulate a late commit failure / forced rollback AFTER loop incremented local counters!
            standbyDb.db.exec('ROLLBACK');
            throw new Error('simulated_commit_failure');
          } catch (err) {
            try {
              standbyDb.db.exec('ROLLBACK');
            } catch {
              // already rolled back
            }
            throw err;
          }
        },
      };
      const rollbackBridge = createRuntimeBridge({
        runtimeDb: rollbackRuntimeDb,
        runtimeProjectId: projectId,
      });
      try {
        const rbRes = await rollbackBridge.applySnapshot(
          {
            version: 100,
            projectId,
            capturedAtMs: Date.now(),
            alarms: {
              alarmEvents: [
                {
                  id: 'alm-rb-test',
                  project_id: projectId,
                  rule_id: 'rule-hi-temp',
                  rule_name: 'RB Test',
                  tag_name: 'Boiler.SteamTemp',
                  severity: 'high',
                  state: 'ACTIVE_UNACK',
                  raised_at_ms: Date.now(),
                },
              ],
            },
            tagRegistry: [{ project_id: projectId, tag_name: 'Rollback.Tag', unit: 'psi' }],
            historianSamples: [
              { project_id: projectId, tag_name: 'Boiler.SteamTemp', ts_ms: Date.now() + 99999, value_num: 123.4 },
            ],
            recipes: {
              templates: [
                { id: 'tpl-rb-only', project_id: projectId, name: 'Rollback Template', created_at: iso, updated_at: iso },
              ],
            },
          },
          { projectId }
        );
        assert.equal(rbRes.alarmsApplied, 0, 'Rolled-back alarm tx MUST return 0');
        assert.equal(rbRes.tagRegistryApplied, 0, 'Rolled-back tag registry tx MUST return 0');
        assert.equal(rbRes.historianSamplesApplied, 0, 'Rolled-back historian tx MUST return 0');
        assert.equal(rbRes.recipesApplied, 0, 'Rolled-back recipe tx MUST return 0');
        assert.equal(standbyDb.db.prepare('SELECT * FROM ngx_mod_recipe_templates WHERE id = ?').get('tpl-rb-only'), undefined);
      } finally {
        rollbackBridge.close();
      }
    });

    // -------------------------------------------------------------------------
    // 8. Complete Child Rows Preserved Without Partial Truncation Under Budget Limits
    // -------------------------------------------------------------------------
    await test('8. captureRecipes() preserves complete child rows without partial truncation of template parameters or recipe values', async () => {
      const budgetDb = openTestRuntimeDb(path.join(tmpRoot, 'budget-primary.sqlite'));
      const budgetBridge = createRuntimeBridge({
        runtimeDb: budgetDb,
        runtimeProjectId: projectId,
      });

      try {
        // Seed 3 templates with 200 parameters each (total 600 > MAX_RECIPE_PARAM_ROWS=500):
        // Expect captureRecipes() to include 2 complete templates (400 params) and STOP cleanly
        // before the 3rd template (never 2.5 templates / 500 half-truncated params!), and exclude
        // recipes referencing the uncaptured 3rd template!
        const insTpl = budgetDb.db.prepare(`
          INSERT INTO ngx_mod_recipe_templates (id, project_id, name, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?)
        `);
        const insParam = budgetDb.db.prepare(`
          INSERT INTO ngx_mod_recipe_parameters (
            id, template_id, param_key, label, tag_name, data_type, default_value_json, sort_order
          ) VALUES (?, ?, ?, ?, ?, 'number', '0', ?)
        `);
        const insRec = budgetDb.db.prepare(`
          INSERT INTO ngx_mod_recipes (id, project_id, template_id, name, version, status, created_at, updated_at)
          VALUES (?, ?, ?, ?, 1, 'APPROVED', ?, ?)
        `);
        const insVal = budgetDb.db.prepare(`
          INSERT INTO ngx_mod_recipe_values (id, recipe_id, param_key, tag_name, value_json)
          VALUES (?, ?, ?, ?, '42')
        `);

        budgetDb.runInTx(() => {
          for (let t = 1; t <= 3; t += 1) {
            const tplId = `tpl-budget-${t}`;
            const ts = `2026-12-29T1${4 - t}:00:00.000Z`; // tpl-budget-1 newest, tpl-budget-3 oldest
            insTpl.run(tplId, projectId, `Budget Template ${t}`, ts, ts);
            for (let p = 1; p <= 200; p += 1) {
              insParam.run(`p-${t}-${p}`, tplId, `k_${p}`, `Param ${p}`, `Tag_${t}_${p}`, p);
            }
          }

          // Seed 3 recipes on tpl-budget-1 with 400 values each (total 1200 > MAX_RECIPE_VALUE_ROWS=1000)
          // plus 1 recipe on uncaptured tpl-budget-3 (must NOT be captured as an orphan!).
          for (let r = 1; r <= 3; r += 1) {
            const recId = `rec-budget-${r}`;
            const ts = `2026-12-29T1${4 - r}:00:00.000Z`;
            insRec.run(recId, projectId, 'tpl-budget-1', `Budget Recipe ${r}`, ts, ts);
            for (let v = 1; v <= 400; v += 1) {
              insVal.run(`v-${r}-${v}`, recId, `k_${v}`, `Tag_1_${v}`);
            }
          }
          insRec.run('rec-uncaptured-tpl', projectId, 'tpl-budget-3', 'Excluded Template Recipe', '2026-12-29T15:00:00.000Z', '2026-12-29T15:00:00.000Z');
          insVal.run('v-uncap-1', 'rec-uncaptured-tpl', 'k_1', 'Tag_3_1');
        });

        const snap = await budgetBridge.captureSnapshot({ projectId });
        const { templates, parameters, recipes, values } = snap.recipes;

        // Exactly 2 templates (400 total params), ZERO partial templates
        assert.equal(templates.length, 2, 'Must stop before 3rd template whose 200 params would exceed 500-param budget');
        assert.equal(parameters.length, 400, 'Every captured template must have all 200 parameters (no partial truncation)');
        const capturedTplIds = new Set(templates.map((t) => t.id));
        assert.equal(capturedTplIds.has('tpl-budget-3'), false);

        // Verify per-template parameter completeness
        for (const t of templates) {
          const cnt = parameters.filter((p) => p.template_id === t.id).length;
          assert.equal(cnt, 200, `Template ${t.id} must have complete 200 parameters`);
        }

        // Verify zero orphan recipes referencing uncaptured tpl-budget-3
        assert.equal(recipes.some((r) => r.id === 'rec-uncaptured-tpl'), false, 'Recipe for uncaptured template MUST be excluded');
        assert.ok(recipes.every((r) => capturedTplIds.has(r.template_id)), 'Every captured recipe must reference a captured template');

        // Exactly 2 recipes (800 total values), ZERO partial value truncation (3rd recipe with 400 values omitted cleanly)
        assert.equal(recipes.length, 2, 'Must omit 3rd recipe whose 400 values would exceed 1000-value budget');
        assert.equal(values.length, 800, 'Every captured recipe must have all 400 values (no partial truncation)');
        for (const r of recipes) {
          const cnt = values.filter((v) => v.recipe_id === r.id).length;
          assert.equal(cnt, 400, `Recipe ${r.id} must have complete 400 values`);
        }
      } finally {
        budgetBridge.close();
        budgetDb.close();
      }
    });

    console.log(`\nALL ${passed} SQLITE WAL REPLICATION VERIFICATION TESTS PASSED!\n`);
  } finally {
    primaryBridge.close();
    standbyBridge.close();
    primaryDb.close();
    standbyDb.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('\nSQLITE REPLICATION VERIFICATION FAILED:', err);
  process.exitCode = 1;
});
