// Verification Suite: Edge-to-Cloud Asynchronous Store-and-Forward Sync (Phase 4A)
// Proves ISA-95 Edge-First resilience & IEC 62443 security invariants using Node.js built-ins ONLY:
//   1. Hexagonal Optional Port Contract (`OPTIONAL_PORT_CONTRACTS.CloudSyncPort`) preserves all 7 core ports
//   2. Edge writes locally to `node:sqlite` while Cloud HTTP ingest server is DOWN ->
//      `flushNow()` buffers durably in disk spool (`totalItems > 0`, `consecutiveFailures > 0`),
//      local SQLite DB stays 100% intact
//   3. Cloud HTTP ingest server starts -> `flushNow()` drains buffered batches in chronological order
//      with Bearer token auth & deterministic idempotency keys, server receives exact historian/state items,
//      spool drains to `0`
//   4. SSRF metadata host (`http://169.254.169.254/latest/meta-data`), non-HTTPS remote URL
//      (`http://example.com/ingest` with `allowInsecureHttp: false`), and HTTP 3xx redirects are rejected fail-closed
//   5. `getStatus()` contains ZERO secrets/tokens/DB passwords even after hostile error responses
//   6. `modules/redundancy/service.mjs` composition root wires `cloudSyncAdapter` lifecycle & `getCloudSyncStatus()`
//
// Run via: node tests/verify-redundancy-edge-cloud-sync.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  PORT_CONTRACTS,
  OPTIONAL_PORT_CONTRACTS,
  assertOptionalPortContract,
} from '../modules/redundancy/ports/contracts.mjs';
import { createCloudSyncAdapter } from '../modules/redundancy/infrastructure/cloudSyncAdapter.mjs';
import { createRuntimeBridge } from '../modules/redundancy/infrastructure/runtimeBridge.mjs';
import { createModule as createRedundancyModule } from '../modules/redundancy/service.mjs';

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`  PASS  ${name}`);
}

function allocateFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

function openEdgeRuntimeDb(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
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
      quality TEXT NOT NULL DEFAULT 'GOOD',
      source TEXT NOT NULL DEFAULT 'poll'
    );
  `);

  return {
    db,
    dbPath,
    exec: (sql) => db.exec(sql),
    runInTx: (fn) => {
      db.exec('BEGIN IMMEDIATE');
      try {
        const res = fn();
        db.exec('COMMIT');
        return res;
      } catch (err) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // Ignore rollback error
        }
        throw err;
      }
    },
    close: () => db.close(),
  };
}

function startHttpServer(port, handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.on('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

function stopHttpServer(server) {
  return new Promise((resolve) => {
    if (!server) {
      resolve();
      return;
    }
    server.close(() => resolve());
  });
}

async function removeDirSafe(dirPath) {
  for (let i = 0; i < 6; i += 1) {
    try {
      await fs.rm(dirPath, { recursive: true, force: true });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 80));
    }
  }
}

async function run() {
  console.log('\n[Redundancy Phase 4A Verification Suite: Edge-to-Cloud Store-and-Forward Sync]\n');

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ngx-edge-cloud-sync-'));

  try {
    // -------------------------------------------------------------------------
    // 1. Hexagonal Optional Port Contract Check
    // -------------------------------------------------------------------------
    await test('OPTIONAL_PORT_CONTRACTS.CloudSyncPort preserves all 7 core PORT_CONTRACTS and validates adapters', async () => {
      assert.equal(Object.keys(PORT_CONTRACTS).length, 7);
      assert.deepEqual(OPTIONAL_PORT_CONTRACTS.CloudSyncPort, [
        'pushBatch',
        'flushNow',
        'getStatus',
        'start',
        'stop',
        'close',
      ]);

      const adapter = createCloudSyncAdapter({
        getConfig: () => ({ dbTopology: 'local-sqlite-replicated', cloudSync: { enabled: false, provider: 'none' } }),
        projectId: 'proj-contract',
      });
      assert.equal(assertOptionalPortContract('CloudSyncPort', adapter), adapter);
      await adapter.close();

      assert.throws(
        () => assertOptionalPortContract('CloudSyncPort', { pushBatch: async () => ({}) }),
        /missing required methods/
      );
      assert.throws(
        () => assertOptionalPortContract('UnknownOptionalPort', {}),
        /Unknown optional port contract/
      );
    });

    // -------------------------------------------------------------------------
    // 2 & 3. Edge SQLite Offline Store-and-Forward Buffering + Cloud Recovery Drain
    // -------------------------------------------------------------------------
    await test('Edge writes locally to node:sqlite while Cloud HTTP is DOWN, buffers durably to disk spool, then drains chronologically with Bearer auth when Cloud returns', async () => {
      const dataDir = path.join(tmpRoot, 'edge-plant-1');
      await fs.mkdir(dataDir, { recursive: true });
      const dbPath = path.join(dataDir, 'runtime.sqlite');
      const runtimeDb = openEdgeRuntimeDb(dbPath);
      const projectId = 'plant-alpha';
      const bearerToken = 'edge-sync-bearer-token-super-secret-948271';
      const ingestPort = await allocateFreePort();

      const cfg = {
        enabled: false,
        mode: 'standalone',
        clusterId: 'cluster-edge-alpha',
        dbTopology: 'edge-sqlite-cloud-sync',
        cloudSync: {
          enabled: true,
          provider: 'http-api',
          targetUrl: `http://127.0.0.1:${ingestPort}/api/cloud/ingest`,
          tokenEnvVar: 'REDUNDANCY_CLOUD_SYNC_TOKEN',
          databaseUrlEnvVar: 'REDUNDANCY_CLOUD_DATABASE_URL',
          flushIntervalMs: 5000,
          batchSize: 50,
          allowInsecureHttp: false,
        },
        storeAndForward: {
          maxItems: 5000,
          maxBufferBytes: 10 * 1024 * 1024,
        },
      };

      let clockNow = 1760000000000;
      const runtimeBridge = createRuntimeBridge({
        runtimeDb,
        runtimeProjectId: projectId,
        dataDir,
      });

      const adapter = createCloudSyncAdapter({
        getConfig: () => cfg,
        getEnv: () => ({ REDUNDANCY_CLOUD_SYNC_TOKEN: bearerToken }),
        getLocalNodeId: () => 'edge-plc-pc-1',
        getIsLeader: () => true,
        projectId,
        dataDir,
        stateReplication: runtimeBridge,
        audit: runtimeBridge,
        clock: { nowMs: () => clockNow },
      });

      // Register tag and write Batch 1 historian samples locally to node:sqlite while Cloud is DOWN
      runtimeDb.db.prepare(`
        INSERT INTO ngx_tag_registry (project_id, tag_name, device_id, device_name, protocol, data_type, unit, access)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(projectId, 'Tank_Level_Pct', 'plc-1', 'Main PLC', 'modbus-tcp', 'float', '%', 'read');

      const tagRow = runtimeDb.db
        .prepare('SELECT id FROM ngx_tag_registry WHERE project_id = ? AND tag_name = ?')
        .get(projectId, 'Tank_Level_Pct');
      const tagId = Number(tagRow.id);

      const insertSample = runtimeDb.db.prepare(`
        INSERT INTO ngx_mod_historian_samples (project_id, tag_id, tag_name, device_id, ts_ms, value_num, quality, source)
        VALUES (?, ?, ?, ?, ?, ?, 'GOOD', 'poll')
      `);

      insertSample.run(projectId, tagId, 'Tank_Level_Pct', 'plc-1', clockNow - 3000, 41.5);
      insertSample.run(projectId, tagId, 'Tank_Level_Pct', 'plc-1', clockNow - 2000, 42.0);
      insertSample.run(projectId, tagId, 'Tank_Level_Pct', 'plc-1', clockNow - 1000, 42.5);

      // Flush 1 while Cloud HTTP server is DOWN
      const offlineRes1 = await adapter.flushNow();
      assert.equal(offlineRes1.ok, false, 'Flush must report failure when Cloud HTTP server is down');

      const offlineStatus1 = adapter.getStatus();
      assert.equal(offlineStatus1.enabled, true);
      assert.equal(offlineStatus1.provider, 'http-api');
      assert.equal(offlineStatus1.healthy, false);
      assert.ok(offlineStatus1.consecutiveFailures >= 1, 'consecutiveFailures must increment on failure');
      assert.ok(offlineStatus1.spoolStats.totalItems >= 2, 'historian + state_snapshot must be buffered in disk spool');
      assert.equal(offlineStatus1.lastPulledCursor, 3, 'lastPulledCursor advances only after durable spool enqueue');

      // Verify local SQLite DB stays 100% intact and dedicated cloud spool exists on disk
      const localCount1 = runtimeDb.db
        .prepare('SELECT COUNT(*) AS cnt FROM ngx_mod_historian_samples WHERE project_id = ?')
        .get(projectId).cnt;
      assert.equal(Number(localCount1), 3, 'Local Edge SQLite rows must remain 100% intact');

      const cloudSpoolSubdir = path.join(dataDir, 'redundancy-cloud-spool', 'redundancy-spool');
      const spoolFiles = await fs.readdir(cloudSpoolSubdir);
      assert.ok(spoolFiles.some((f) => f.endsWith('.ndjson')), 'Dedicated disk spool file must exist under redundancy-cloud-spool');

      // Write Batch 2 historian samples while Cloud is STILL DOWN (later timestamp)
      clockNow += 5000;
      insertSample.run(projectId, tagId, 'Tank_Level_Pct', 'plc-1', clockNow - 1000, 43.2);
      insertSample.run(projectId, tagId, 'Tank_Level_Pct', 'plc-1', clockNow, 44.8);

      const offlineRes2 = await adapter.flushNow();
      assert.equal(offlineRes2.ok, false);
      const offlineStatus2 = adapter.getStatus();
      assert.equal(offlineStatus2.consecutiveFailures, 2);
      assert.ok(offlineStatus2.spoolStats.totalItems >= 4, 'Second offline batch must accumulate chronologically in disk spool');
      assert.equal(offlineStatus2.lastPulledCursor, 5);

      // Start Cloud HTTP Ingest Server
      const receivedRequests = [];
      const server = await startHttpServer(ingestPort, (req, res) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          const authHeader = req.headers.authorization || '';
          const idemHeader = req.headers['x-ngx-idempotency-key'] || '';
          if (authHeader !== `Bearer ${bearerToken}`) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
            return;
          }
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          receivedRequests.push({
            method: req.method,
            url: req.url,
            authHeader,
            idemHeader,
            body,
          });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, accepted: body.items.length }));
        });
      });

      try {
        // Cloud is now UP -> flushNow() drains buffered batches chronologically!
        clockNow += 5000;
        const recoveryRes = await adapter.flushNow();
        assert.equal(recoveryRes.ok, true, `Recovery flush failed: ${recoveryRes.error || ''}`);
        assert.ok(recoveryRes.pushed >= 4);

        const recoveredStatus = adapter.getStatus();
        assert.equal(recoveredStatus.healthy, true);
        assert.equal(recoveredStatus.consecutiveFailures, 0);
        assert.equal(recoveredStatus.lastError, null);
        assert.equal(recoveredStatus.lastSyncAtMs, clockNow);
        assert.equal(recoveredStatus.spoolStats.totalItems, 0, 'Spool must drain completely to 0 after cloud ACK');

        // Inspect received cloud payloads
        assert.ok(receivedRequests.length >= 1);
        const firstReq = receivedRequests[0];
        assert.equal(firstReq.method, 'POST');
        assert.equal(firstReq.url, '/api/cloud/ingest');
        assert.equal(firstReq.authHeader, `Bearer ${bearerToken}`);
        assert.ok(typeof firstReq.idemHeader === 'string' && firstReq.idemHeader.length === 64);
        assert.equal(firstReq.body.schema, 'ngx.scada.edge_cloud_sync.v1');
        assert.equal(firstReq.body.projectId, projectId);
        assert.equal(firstReq.body.clusterId, 'cluster-edge-alpha');
        assert.equal(firstReq.body.nodeId, 'edge-plc-pc-1');

        const allReceivedItems = receivedRequests.flatMap((r) => r.body.items);
        const historianItems = allReceivedItems.filter((it) => it.kind === 'historian');
        const snapshotItems = allReceivedItems.filter((it) => it.kind === 'state_snapshot');
        assert.equal(historianItems.length, 2, 'Expected 2 buffered historian delta batches');
        assert.ok(snapshotItems.length >= 2, 'Expected buffered state_snapshot deltas');

        // Verify strict chronological order of historian batches and exact values
        assert.ok(
          historianItems[0].sourceTimestampMs <= historianItems[1].sourceTimestampMs,
          'Historian batches must drain in strict chronological order'
        );
        const allValues = historianItems.flatMap((h) => h.payload.samples.map((s) => s.value_num));
        assert.deepEqual(allValues, [41.5, 42.0, 42.5, 43.2, 44.8]);

        // Verify deterministic idempotencyKey format
        assert.equal(historianItems[0].idempotencyKey, `${projectId}:edge-plc-pc-1:historian:3`);
        assert.equal(historianItems[1].idempotencyKey, `${projectId}:edge-plc-pc-1:historian:5`);
      } finally {
        await stopHttpServer(server);
        await adapter.close();
        runtimeBridge.close();
        runtimeDb.close();
      }
    });

    // -------------------------------------------------------------------------
    // 4. SSRF Metadata Host, Non-HTTPS Remote URL, 3xx Redirect & Leader Gate
    // -------------------------------------------------------------------------
    await test('SSRF metadata host, non-HTTPS remote URL, HTTP 3xx redirects are rejected fail-closed, and standby nodes do not push', async () => {
      const sampleBatch = [
        {
          idempotencyKey: 'proj:node-1:historian:1',
          kind: 'telemetry',
          sourceTimestampMs: Date.now(),
          sourceNodeId: 'node-1',
          payload: { __edgeCloudEnvelope: true, kind: 'historian', cursor: 1, payload: { samples: [] } },
        },
      ];

      // 4a. AWS/Cloud SSRF metadata host blocked fail-closed
      const ssrfAdapter = createCloudSyncAdapter({
        getConfig: () => ({
          dbTopology: 'edge-sqlite-cloud-sync',
          cloudSync: {
            enabled: true,
            provider: 'http-api',
            targetUrl: 'http://169.254.169.254/latest/meta-data',
            allowInsecureHttp: true,
          },
        }),
        projectId: 'proj-sec',
      });
      const ssrfRes = await ssrfAdapter.pushBatch(sampleBatch);
      assert.equal(ssrfRes.ok, false);
      assert.equal(ssrfRes.code, 'SSRF_BLOCKED');
      await ssrfAdapter.close();

      // 4b. Non-HTTPS remote URL rejected fail-closed when allowInsecureHttp is false
      const httpRemoteAdapter = createCloudSyncAdapter({
        getConfig: () => ({
          dbTopology: 'edge-sqlite-cloud-sync',
          cloudSync: {
            enabled: true,
            provider: 'http-api',
            targetUrl: 'http://example.com/ingest',
            allowInsecureHttp: false,
          },
        }),
        projectId: 'proj-sec',
      });
      const httpRemoteRes = await httpRemoteAdapter.pushBatch(sampleBatch);
      assert.equal(httpRemoteRes.ok, false);
      assert.equal(httpRemoteRes.code, 'INSECURE_HTTP_BLOCKED');
      await httpRemoteAdapter.close();

      // 4c. HTTP 3xx redirect rejected fail-closed
      const redirPort = await allocateFreePort();
      const redirServer = await startHttpServer(redirPort, (req, res) => {
        res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data' });
        res.end();
      });
      const redirAdapter = createCloudSyncAdapter({
        getConfig: () => ({
          dbTopology: 'edge-sqlite-cloud-sync',
          cloudSync: {
            enabled: true,
            provider: 'http-api',
            targetUrl: `http://127.0.0.1:${redirPort}/ingest`,
            allowInsecureHttp: false,
          },
        }),
        projectId: 'proj-sec',
      });
      try {
        const redirRes = await redirAdapter.pushBatch(sampleBatch);
        assert.equal(redirRes.ok, false);
        assert.equal(redirRes.code, 'REDIRECT_BLOCKED');
      } finally {
        await redirAdapter.close();
        await stopHttpServer(redirServer);
      }

      // 4d. Standby node (getIsLeader() === false) must NOT pull or push to cloud
      let deltaCalled = false;
      const standbyAdapter = createCloudSyncAdapter({
        getConfig: () => ({
          dbTopology: 'edge-sqlite-cloud-sync',
          cloudSync: {
            enabled: true,
            provider: 'http-api',
            targetUrl: 'http://127.0.0.1:1/ingest',
          },
        }),
        getIsLeader: () => false,
        stateReplication: {
          async getDeltaSince() {
            deltaCalled = true;
            return { items: [], nextCursor: 0 };
          },
        },
        projectId: 'proj-standby',
      });
      const standbyRes = await standbyAdapter.flushNow();
      assert.equal(standbyRes.skipped, true);
      assert.equal(standbyRes.reason, 'not_leader');
      assert.equal(deltaCalled, false);
      await standbyAdapter.close();
    });

    // -------------------------------------------------------------------------
    // 5. ZERO Secrets in getStatus() Even After Hostile Error Responses
    // -------------------------------------------------------------------------
    await test('getStatus() contains ZERO Bearer tokens, DB passwords, or raw DB URLs even after hostile errors', async () => {
      const secretToken = 'tok_live_ULTRA_SECRET_999888777';
      const secretPgPass = 'PgSuperSecretPass!2026';
      const secretPgUrl = `postgres://scada_admin:${secretPgPass}@cloud-db.internal:5432/scada_prod`;

      const errPort = await allocateFreePort();
      const hostileServer = await startHttpServer(errPort, (req, res) => {
        req.resume();
        res.writeHead(500, { 'Content-Type': 'application/json' });
        // Simulate a hostile or buggy server echoing back secrets and DB URLs in the error body
        res.end(
          JSON.stringify({
            error: `Failed auth Bearer ${secretToken} while connecting to ${secretPgUrl}`,
          })
        );
      });

      const dataDir = path.join(tmpRoot, 'edge-secret-test');
      await fs.mkdir(dataDir, { recursive: true });

      const adapter = createCloudSyncAdapter({
        getConfig: () => ({
          dbTopology: 'edge-sqlite-cloud-sync',
          cloudSync: {
            enabled: true,
            provider: 'http-api',
            targetUrl: `http://127.0.0.1:${errPort}/ingest`,
            tokenEnvVar: 'REDUNDANCY_CLOUD_SYNC_TOKEN',
            databaseUrlEnvVar: 'REDUNDANCY_CLOUD_DATABASE_URL',
          },
        }),
        getEnv: () => ({
          REDUNDANCY_CLOUD_SYNC_TOKEN: secretToken,
          REDUNDANCY_CLOUD_DATABASE_URL: secretPgUrl,
        }),
        getLocalNodeId: () => 'edge-node-sec',
        getIsLeader: () => true,
        projectId: 'proj-zero-leak',
        dataDir,
        stateReplication: {
          async getDeltaSince() {
            return {
              items: [{ kind: 'historian', cursor: 1, payload: { samples: [{ v: 1 }] } }],
              nextCursor: 1,
            };
          },
        },
      });

      try {
        const res = await adapter.flushNow();
        assert.equal(res.ok, false);
        const status = adapter.getStatus();
        assert.equal(status.healthy, false);
        assert.equal(status.consecutiveFailures, 1);
        assert.ok(typeof status.lastError === 'string' && status.lastError.length > 0);

        const serialized = JSON.stringify(status);
        assert.equal(serialized.includes(secretToken), false, 'getStatus() MUST NEVER contain Bearer token');
        assert.equal(serialized.includes(secretPgPass), false, 'getStatus() MUST NEVER contain PG password');
        assert.equal(serialized.includes(secretPgUrl), false, 'getStatus() MUST NEVER contain raw PG URL');
        assert.ok(serialized.includes('[REDACTED]'), 'Sanitized error should show redaction marker');
      } finally {
        await adapter.close();
        await stopHttpServer(hostileServer);
      }
    });

    // -------------------------------------------------------------------------
    // 6. Composition Root (service.mjs) Lifecycle & Status Wiring
    // -------------------------------------------------------------------------
    await test('service.mjs instantiates, starts, exposes getCloudSyncStatus(), and cleanly stops cloudSyncAdapter', async () => {
      const dataDir = path.join(tmpRoot, 'service-wiring');
      await fs.mkdir(dataDir, { recursive: true });
      const unusedPort = await allocateFreePort();

      const mod = await createRedundancyModule({
        mode: 'standalone',
        runtimeProjectId: 'proj-service-sync',
        dataDir,
        env: { REDUNDANCY_CLOUD_SYNC_TOKEN: 'service-test-token-hidden' },
        redundancyConfig: {
          enabled: false,
          mode: 'standalone',
          dbTopology: 'edge-sqlite-cloud-sync',
          cloudSync: {
            enabled: true,
            provider: 'http-api',
            targetUrl: `http://127.0.0.1:${unusedPort}/ingest`,
            flushIntervalMs: 60000,
            batchSize: 100,
          },
        },
      });

      assert.equal(typeof mod.getCloudSyncStatus, 'function');
      const beforeStart = mod.getCloudSyncStatus();
      assert.equal(beforeStart.enabled, true);
      assert.equal(beforeStart.provider, 'http-api');
      assert.equal(beforeStart.running, false);

      await mod.start();
      const afterStart = mod.getCloudSyncStatus();
      assert.equal(afterStart.running, true);
      assert.equal(JSON.stringify(afterStart).includes('service-test-token-hidden'), false);

      await mod.stop();
      const afterStop = mod.getCloudSyncStatus();
      assert.equal(afterStop.running, false);
    });

    // -------------------------------------------------------------------------
    // 7. Durable Cursor Across Restart, Alarm Push With 0 Historian Rows, Idle Dedup
    // -------------------------------------------------------------------------
    await test('Restarting adapter loads persisted lastPulledCursor (zero historian re-push), pushes alarm changes with 0 new historian rows, and skips unchanged idle ticks', async () => {
      const dataDir = path.join(tmpRoot, 'edge-restart-alarm-dedup');
      await fs.mkdir(dataDir, { recursive: true });
      const dbPath = path.join(dataDir, 'runtime.sqlite');
      const runtimeDb = openEdgeRuntimeDb(dbPath);
      runtimeDb.db.exec(`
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
      `);

      const projectId = 'plant-restart-check';
      const ingestPort = await allocateFreePort();
      const receivedBatches = [];
      const server = await startHttpServer(ingestPort, (req, res) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          receivedBatches.push(body);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, accepted: body.items.length }));
        });
      });

      const cfg = {
        enabled: false,
        mode: 'standalone',
        clusterId: 'cluster-restart',
        dbTopology: 'edge-sqlite-cloud-sync',
        cloudSync: {
          enabled: true,
          provider: 'http-api',
          targetUrl: `http://127.0.0.1:${ingestPort}/api/cloud/ingest`,
          flushIntervalMs: 5000,
          batchSize: 50,
        },
      };

      let clockNow = 1765000000000;
      const runtimeBridge = createRuntimeBridge({
        runtimeDb,
        runtimeProjectId: projectId,
        dataDir,
      });

      const makeAdapter = () =>
        createCloudSyncAdapter({
          getConfig: () => cfg,
          getEnv: () => ({}),
          getLocalNodeId: () => 'edge-restart-node',
          getIsLeader: () => true,
          projectId,
          dataDir,
          stateReplication: runtimeBridge,
          clock: { nowMs: () => clockNow },
        });

      const adapter1 = makeAdapter();
      let adapter2 = null;

      try {
        runtimeDb.db.prepare(`
          INSERT INTO ngx_tag_registry (project_id, tag_name, device_id, protocol)
          VALUES (?, ?, ?, ?)
        `).run(projectId, 'Pump_Temp', 'plc-1', 'modbus-tcp');
        const tagId = Number(
          runtimeDb.db.prepare('SELECT id FROM ngx_tag_registry WHERE project_id = ? AND tag_name = ?').get(projectId, 'Pump_Temp').id
        );

        const insHist = runtimeDb.db.prepare(`
          INSERT INTO ngx_mod_historian_samples (project_id, tag_id, tag_name, device_id, ts_ms, value_num, quality, source)
          VALUES (?, ?, ?, ?, ?, ?, 'GOOD', 'poll')
        `);
        insHist.run(projectId, tagId, 'Pump_Temp', 'plc-1', clockNow - 2000, 61.1);
        insHist.run(projectId, tagId, 'Pump_Temp', 'plc-1', clockNow - 1000, 62.2);

        // Initial flush pushes historian (cursor 2) + initial state_snapshot
        const f1 = await adapter1.flushNow();
        assert.equal(f1.ok, true);
        assert.equal(f1.pushed, 2);
        assert.equal(adapter1.getStatus().lastPulledCursor, 2);

        // Verify durable checkpoint file exists under <spoolDir>/cloud-sync-state.json
        const statePath = path.join(dataDir, 'redundancy-cloud-spool', 'cloud-sync-state.json');
        const persistedRaw = JSON.parse(await fs.readFile(statePath, 'utf8'));
        assert.equal(persistedRaw.lastPulledCursor, 2);
        assert.ok(typeof persistedRaw.lastSnapshotHash === 'string' && persistedRaw.lastSnapshotHash.length === 64);

        // Idle tick with ZERO state changes must skip snapshot re-enqueue and push 0 items!
        clockNow += 5000;
        const idle1 = await adapter1.flushNow();
        assert.equal(idle1.ok, true);
        assert.equal(idle1.pushed, 0, 'Unchanged idle tick MUST skip state_snapshot re-enqueue');

        // Simulate PC restart: close adapter1, instantiate brand-new adapter2 against SAME dataDir
        await adapter1.close();
        adapter2 = makeAdapter();
        assert.equal(adapter2.getStatus().lastPulledCursor, 2, 'Restarted adapter MUST restore persisted lastPulledCursor');

        // Flush immediately after restart with NO new data -> MUST push 0 (never re-push historian rows 1..2!)
        clockNow += 5000;
        const afterRestartIdle = await adapter2.flushNow();
        assert.equal(afterRestartIdle.ok, true);
        assert.equal(afterRestartIdle.pushed, 0, 'Restarted adapter MUST NOT re-push already-synced historian or unchanged snapshot');

        // Raise an ALARM while historian still has 0 new rows -> content-hashed state_snapshot MUST push immediately!
        clockNow += 5000;
        runtimeDb.db.prepare(`
          INSERT INTO ngx_mod_alarm_events (
            id, project_id, rule_id, rule_name, tag_name, device_name, severity, state,
            trigger_value, threshold_text, raised_at_ms
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run('alm-pump-hi', projectId, 'rule-1', 'Pump Overtemp', 'Pump_Temp', 'PLC-1', 'critical', 'ACTIVE_UNACK', 95.4, '> 90', clockNow);

        const alarmRaiseFlush = await adapter2.flushNow();
        assert.equal(alarmRaiseFlush.ok, true);
        assert.equal(alarmRaiseFlush.pushed, 1, 'Alarm raise with 0 new historian rows MUST push state_snapshot');

        const lastBatchItems = receivedBatches[receivedBatches.length - 1].items;
        assert.equal(lastBatchItems.length, 1);
        assert.equal(lastBatchItems[0].kind, 'state_snapshot');
        assert.match(lastBatchItems[0].idempotencyKey, new RegExp(`^${projectId}:edge-restart-node:state_snapshot:[0-9a-f]{24}$`));
        assert.equal(lastBatchItems[0].payload.alarms.alarmEvents.length, 1);
        assert.equal(lastBatchItems[0].payload.alarms.alarmEvents[0].state, 'ACTIVE_UNACK');

        // Another idle tick after alarm raise -> skipped (0 pushed)
        clockNow += 5000;
        const idleAfterAlarm = await adapter2.flushNow();
        assert.equal(idleAfterAlarm.ok, true);
        assert.equal(idleAfterAlarm.pushed, 0, 'Idle tick after alarm raise MUST be skipped');

        // Acknowledge alarm (still 0 new historian rows) -> MUST push new content-hashed state_snapshot!
        clockNow += 5000;
        runtimeDb.db.prepare(`
          UPDATE ngx_mod_alarm_events SET state = 'ACTIVE_ACK', ack_at_ms = ?, ack_by = 'op-1' WHERE id = 'alm-pump-hi'
        `).run(clockNow);

        const alarmAckFlush = await adapter2.flushNow();
        assert.equal(alarmAckFlush.ok, true);
        assert.equal(alarmAckFlush.pushed, 1, 'Alarm ACK with 0 new historian rows MUST push updated state_snapshot');

        const totalHistorianBatches = receivedBatches
          .flatMap((b) => b.items)
          .filter((it) => it.kind === 'historian').length;
        assert.equal(totalHistorianBatches, 1, 'Already-synced historian history MUST NEVER be re-pushed after restart');
      } finally {
        await stopHttpServer(server);
        if (adapter2) await adapter2.close();
        else await adapter1.close();
        runtimeBridge.close();
        runtimeDb.close();
      }
    });

    // -------------------------------------------------------------------------
    // 8. Strict 2xx Validation: Captive Portal HTML & `{ ok: false }` Rejected Fail-Closed
    // -------------------------------------------------------------------------
    await test('Captive portal 200 OK HTML and 200 OK { ok: false } responses are rejected fail-closed and items stay in spool', async () => {
      const dataDir = path.join(tmpRoot, 'edge-captive-portal');
      await fs.mkdir(dataDir, { recursive: true });
      const portalPort = await allocateFreePort();

      let mode = 'captive_html';
      const portalServer = await startHttpServer(portalPort, (req, res) => {
        req.resume();
        if (mode === 'captive_html') {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<!doctype html><html><body><h1>WiFi Captive Portal Login</h1></body></html>');
          return;
        }
        if (mode === 'json_ok_false') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'upstream_ingest_paused' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });

      let pullCount = 0;
      const adapter = createCloudSyncAdapter({
        getConfig: () => ({
          dbTopology: 'edge-sqlite-cloud-sync',
          cloudSync: {
            enabled: true,
            provider: 'http-api',
            targetUrl: `http://127.0.0.1:${portalPort}/ingest`,
            flushIntervalMs: 5000,
            batchSize: 50,
          },
        }),
        getEnv: () => ({}),
        getLocalNodeId: () => 'edge-portal-node',
        getIsLeader: () => true,
        projectId: 'proj-portal',
        dataDir,
        stateReplication: {
          async getDeltaSince(cursor) {
            pullCount += 1;
            if (pullCount === 1 && cursor === 0) {
              return {
                items: [{ kind: 'historian', cursor: 10, payload: { samples: [{ id: 10, value_num: 99.1 }] } }],
                nextCursor: 10,
              };
            }
            return { items: [], nextCursor: cursor };
          },
        },
      });

      try {
        // 8a. Captive portal 200 OK HTML must NOT ACK spool!
        const resHtml = await adapter.flushNow();
        assert.equal(resHtml.ok, false, 'Captive portal 200 OK HTML MUST be rejected');
        assert.equal(resHtml.code, 'INVALID_RESPONSE_BODY');
        assert.equal(adapter.getStatus().spoolStats.totalItems, 1, 'Item MUST remain safely buffered in spool after HTML 200');

        // 8b. 200 OK with `{ ok: false }` must NOT ACK spool!
        mode = 'json_ok_false';
        const resFalse = await adapter.flushNow();
        assert.equal(resFalse.ok, false, '200 OK with { ok: false } MUST be rejected');
        assert.equal(resFalse.code, 'INGEST_REJECTED');
        assert.equal(adapter.getStatus().spoolStats.totalItems, 1, 'Item MUST remain safely buffered in spool after { ok: false }');

        // 8c. Real 200 OK `{ ok: true }` drains spool cleanly to 0!
        mode = 'valid_json';
        const resOk = await adapter.flushNow();
        assert.equal(resOk.ok, true);
        assert.equal(resOk.pushed, 1);
        assert.equal(adapter.getStatus().spoolStats.totalItems, 0, 'Spool MUST drain to 0 only after valid JSON ACK');
      } finally {
        await adapter.close();
        await stopHttpServer(portalServer);
      }
    });

    console.log(`\nALL ${passed} EDGE-CLOUD SYNC TESTS PASSED!\n`);
  } finally {
    await removeDirSafe(tmpRoot);
  }
}

run().catch((err) => {
  console.error('\nEDGE-CLOUD SYNC TEST FAILURE:', err);
  process.exit(1);
});
