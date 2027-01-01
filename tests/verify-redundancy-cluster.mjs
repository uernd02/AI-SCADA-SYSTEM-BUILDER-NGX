// Comprehensive Live Multi-Node Cluster Integration Test Suite for MERGE AI SCADA Redundancy
// Spins up REAL local HTTP servers (node:http on ephemeral 127.0.0.1:0 ports) running:
//   - createRedundancyModule (modules/redundancy/service.mjs)
//   - createWitnessServer (modules/redundancy/transport/witnessServer.mjs)
//   - CommunicationManager (server/communication/manager.mjs)
//   - createTagBus (modules/_core/tagBus.mjs)
//   - createFileSpoolAdapter (modules/redundancy/infrastructure/fileSpoolAdapter.mjs)
// Run via: node tests/verify-redundancy-cluster.mjs

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { createModule as createRedundancyModule } from '../modules/redundancy/service.mjs';
import { createWitnessServer } from '../modules/redundancy/transport/witnessServer.mjs';
import { createHttpPeerTransport } from '../modules/redundancy/infrastructure/httpPeerTransport.mjs';
import { createWitnessAdapter } from '../modules/redundancy/infrastructure/witnessAdapter.mjs';
import { createFileSpoolAdapter } from '../modules/redundancy/infrastructure/fileSpoolAdapter.mjs';
import {
  CLUSTER_AUTH_HEADERS,
  signClusterMessage,
} from '../modules/redundancy/domain/security.mjs';
import { createTagBus } from '../modules/_core/tagBus.mjs';
import { CommunicationManager } from '../server/communication/manager.mjs';

const REDUNDANCY_PREFIX = '/api/modules/redundancy';

let passed = 0;
async function scenario(name, fn) {
  const started = Date.now();
  await fn();
  passed += 1;
  const elapsedMs = Date.now() - started;
  console.log(`  PASS  ${name} (${elapsedMs}ms)`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, { timeoutMs = 12000, intervalMs = 100, label = 'condition', onPoll = null } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await predicate();
      if (onPoll) await onPoll(value);
      if (value) return value;
    } catch (err) {
      lastError = err;
    }
    await sleep(intervalMs);
  }
  const suffix = lastError ? ` (last error: ${lastError.message})` : '';
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}${suffix}`);
}

function listenServer(server, port = 0, host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      const addr = server.address();
      resolve({ host: addr.address, port: addr.port });
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

async function listenWithRetry(server, port, host = '127.0.0.1', retries = 10) {
  for (let i = 0; i < retries; i += 1) {
    try {
      return await listenServer(server, port, host);
    } catch (err) {
      if (err?.code === 'EADDRINUSE' && i < retries - 1) {
        await sleep(60);
        continue;
      }
      throw err;
    }
  }
  throw new Error(`Unable to bind ${host}:${port}`);
}

function closeHttpServer(server) {
  return new Promise((resolve) => {
    if (!server) {
      resolve();
      return;
    }
    try {
      server.closeAllConnections?.();
    } catch {
      // Ignore closeAllConnections errors
    }
    if (!server.listening) {
      resolve();
      return;
    }
    server.close(() => resolve());
  });
}

function httpRequest({ url, method = 'GET', headers = {}, body = null, timeoutMs = 5000 }) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const bodyBuf = body === null || body === undefined
      ? null
      : (Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8'));
    const reqHeaders = {
      Accept: 'application/json',
      ...headers,
      ...(bodyBuf ? { 'Content-Length': String(bodyBuf.length) } : {}),
    };

    const req = http.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || 80,
        path: `${parsed.pathname}${parsed.search}`,
        method,
        headers: reqHeaders,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = text.trim() ? JSON.parse(text) : null;
          } catch {
            json = null;
          }
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            text,
            json,
          });
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error(`HTTP request timed out after ${timeoutMs}ms`));
    });
    req.on('error', reject);
    if (bodyBuf) req.end(bodyBuf);
    else req.end();
  });
}

/**
 * Create an isolated real HTTP SCADA node hosting createRedundancyModule + CommunicationManager + createTagBus.
 * Supports hard crash (stop + close HTTP server), restart on the same bound port, and optional network partition fault injection.
 */
async function createLiveClusterNode({
  nodeId,
  projectId,
  dataDir,
  server,
  port,
  redundancyConfig,
  clusterSecret,
  witnessSecret = clusterSecret,
  initialSyncReady = null,
  coldStartGraceTicks = 1,
  partitionController = null,
  autoStart = true,
}) {
  const commManager = new CommunicationManager();
  const tagBus = createTagBus({
    commManager,
    pollMs: 500,
    runtimeProjectId: projectId,
  });

  const env = {
    REDUNDANCY_NODE_ID: nodeId,
    REDUNDANCY_CLUSTER_SECRET: clusterSecret,
    REDUNDANCY_WITNESS_SECRET: witnessSecret,
    PORT: String(port),
  };

  let overridePorts = null;
  if (partitionController) {
    const realPeerTransport = createHttpPeerTransport({
      config: redundancyConfig,
      secret: clusterSecret,
      localNodeId: nodeId,
      timeoutMs: 600,
    });
    const realWitnessAdapter = createWitnessAdapter({
      config: redundancyConfig,
      witnessSecret,
      localNodeId: nodeId,
    });

    const blockedPeer = () => ({
      ok: false,
      reachable: false,
      viaSync: false,
      viaPlant: false,
      latencyMs: 0,
      error: 'simulated_network_partition',
    });

    overridePorts = {
      peerTransport: {
        sendHeartbeat: (peer, payload) =>
          partitionController.isIsolated() ? Promise.resolve(blockedPeer()) : realPeerTransport.sendHeartbeat(peer, payload),
        fetchSnapshot: (peer, query) =>
          partitionController.isIsolated()
            ? Promise.resolve({ ok: false, snapshot: null, error: 'simulated_network_partition' })
            : realPeerTransport.fetchSnapshot(peer, query),
        pushReplicationBatch: (peer, payload) =>
          partitionController.isIsolated()
            ? Promise.resolve({ ok: false, acked: 0, error: 'simulated_network_partition' })
            : realPeerTransport.pushReplicationBatch(peer, payload),
        requestSwitchover: (peer, payload) =>
          partitionController.isIsolated()
            ? Promise.resolve({ ok: false, error: 'simulated_network_partition' })
            : realPeerTransport.requestSwitchover(peer, payload),
      },
      witness: {
        acquireOrRenewLease: (opts) =>
          partitionController.isIsolated()
            ? Promise.resolve({ ok: false, enabled: true, granted: false, holderNodeId: null, error: 'simulated_network_partition' })
            : realWitnessAdapter.acquireOrRenewLease(opts),
        releaseLease: (opts) =>
          partitionController.isIsolated()
            ? Promise.resolve({ ok: false, released: false, error: 'simulated_network_partition' })
            : realWitnessAdapter.releaseLease(opts),
        checkStatus: (opts) =>
          partitionController.isIsolated()
            ? Promise.resolve({ ok: false, enabled: true, reachable: false, holderNodeId: null, error: 'simulated_network_partition' })
            : realWitnessAdapter.checkStatus(opts),
      },
    };
  }

  const nodeDataDir = path.join(dataDir, nodeId);
  await fs.mkdir(nodeDataDir, { recursive: true });

  const mod = await createRedundancyModule({
    commManager,
    tagBus,
    mode: 'standalone',
    dataDir: nodeDataDir,
    runtimeProjectId: projectId,
    env,
    port,
    redundancyConfig,
    forceStart: true,
    coldStartGraceTicks,
    initialSyncReady,
    ports: overridePorts,
  });

  const policy = mod.getPolicy();
  commManager.setRedundancyPolicy(policy);
  tagBus.setRedundancyPolicy(policy);

  let stopped = false;

  const requestHandler = async (req, res) => {
    try {
      const parsed = new URL(req.url || '/', `http://127.0.0.1:${port}`);
      const pathname = parsed.pathname;

      if (partitionController?.isIsolated?.() && pathname.startsWith(`${REDUNDANCY_PREFIX}/peer/`)) {
        res.statusCode = 503;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ ok: false, code: 'PARTITIONED', error: 'Node isolated by simulated partition' }));
        return;
      }

      if (pathname.startsWith(REDUNDANCY_PREFIX)) {
        const subPath = pathname.slice(REDUNDANCY_PREFIX.length) || '/';
        const handledPre = await mod.handlePreAuth(req, res, subPath, parsed);
        if (handledPre) return;
        const handledHttp = await mod.handleHttp(req, res, subPath, parsed, {
          isAdmin: true,
          actor: 'test-admin',
          runtimeProjectId: projectId,
        });
        if (handledHttp) return;
      }

      res.statusCode = 404;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ ok: false, error: `Not found: ${pathname}` }));
    } catch (err) {
      if (!res.writableEnded && !res.destroyed) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ ok: false, error: err?.message || 'Internal error' }));
      }
    }
  };

  server.keepAliveTimeout = 100;
  server.removeAllListeners('request');
  server.on('request', requestHandler);

  if (autoStart) {
    await mod.start();
  }

  return {
    nodeId,
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    server,
    mod,
    commManager,
    tagBus,
    start: () => mod.start(),
    getPolicy: () => mod.getPolicy(),
    getCoordinator: () => mod.getCoordinator(),
    getStatus: () => mod.getCoordinator().getStatus(),
    async crash() {
      if (stopped) return;
      stopped = true;
      await mod.stop();
      tagBus.stop();
      commManager.close();
      await closeHttpServer(server);
    },
  };
}

async function allocateBoundServers(count) {
  const allocated = [];
  for (let i = 0; i < count; i += 1) {
    const server = http.createServer();
    server.keepAliveTimeout = 100;
    const addr = await listenServer(server, 0, '127.0.0.1');
    allocated.push({ server, port: addr.port, baseUrl: `http://127.0.0.1:${addr.port}` });
  }
  return allocated;
}

async function run() {
  console.log('\n[MERGE SCADA Live Multi-Node Cluster Integration Test Suite]\n');

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'merge-scada-ha-cluster-'));

  try {
    // -------------------------------------------------------------------------
    // Scenario 1 — 2-Node + Witness Hot Standby Failover & Anti-Flapping Failback
    // -------------------------------------------------------------------------
    await scenario('Scenario 1: 2-Node + Witness Hot Standby Failover, Tag Replication, Write Fence, Anti-Flapping & Manual Switchover', async () => {
      const sDir = path.join(tmpRoot, 'scenario-1');
      await fs.mkdir(sDir, { recursive: true });
      const projectId = 'proj-ha-2w';
      const clusterSecret = `cluster-secret-${crypto.randomBytes(24).toString('hex')}`;
      const witnessSecret = `witness-secret-${crypto.randomBytes(24).toString('hex')}`;

      const witness = createWitnessServer({
        secret: witnessSecret,
        port: 0,
        host: '127.0.0.1',
        defaultTtlMs: 5000,
      });
      witness.server.keepAliveTimeout = 100;
      const witnessAddr = await witness.start();
      const witnessUrl = `http://127.0.0.1:${witnessAddr.port}`;

      const [slotA, slotB] = await allocateBoundServers(2);
      const nodes = [];

      const redundancyConfig = {
        enabled: true,
        mode: 'hot-standby',
        clusterId: 'cluster-live-2w',
        heartbeatIntervalMs: 200,
        failoverTimeoutMs: 1000,
        failbackPolicy: 'manual',
        failbackHoldDownMs: 60000,
        pollingPolicy: 'active-only',
        dbTopology: 'local-sqlite-replicated',
        nodes: [
          { id: 'node-a', name: 'SCADA Node A', priority: 1, baseUrl: slotA.baseUrl },
          { id: 'node-b', name: 'SCADA Node B', priority: 2, baseUrl: slotB.baseUrl },
        ],
        witness: {
          mode: 'http-witness',
          url: witnessUrl,
          timeoutMs: 600,
          secretEnvVar: 'REDUNDANCY_WITNESS_SECRET',
        },
      };

      try {
        // Start Node-A first so it becomes ACTIVE_LEADER, then start Node-B with initialSyncReady=false
        // so Node-B goes through real SYNCING -> snapshot catch-up -> STANDBY_READY.
        let nodeA = await createLiveClusterNode({
          nodeId: 'node-a',
          projectId,
          dataDir: sDir,
          server: slotA.server,
          port: slotA.port,
          redundancyConfig,
          clusterSecret,
          witnessSecret,
          coldStartGraceTicks: 1,
        });
        nodes.push(nodeA);

        const nodeB = await createLiveClusterNode({
          nodeId: 'node-b',
          projectId,
          dataDir: sDir,
          server: slotB.server,
          port: slotB.port,
          redundancyConfig,
          clusterSecret,
          witnessSecret,
          initialSyncReady: false,
          coldStartGraceTicks: 2,
        });
        nodes.push(nodeB);

        // Wait for Node-A ACTIVE_LEADER and Node-B STANDBY_READY (syncReady === true)
        await waitFor(
          async () => {
            const stA = await nodeA.getStatus();
            const stB = await nodeB.getStatus();
            return (
              stA.state === 'ACTIVE_LEADER' &&
              stA.epoch >= 1 &&
              stB.state === 'STANDBY_READY' &&
              stB.syncReady === true &&
              stB.leaderNodeId === 'node-a'
            );
          },
          { timeoutMs: 8000, intervalMs: 100, label: 'Node-A ACTIVE_LEADER and Node-B STANDBY_READY' }
        );

        const initA = await nodeA.getStatus();
        const initB = await nodeB.getStatus();
        assert.equal(initA.state, 'ACTIVE_LEADER');
        assert.ok(initA.epoch >= 1);
        assert.equal(initB.state, 'STANDBY_READY');
        assert.equal(initB.syncReady, true);

        // Verify canPollDevice on both policy and CommunicationManager
        assert.equal(nodeA.getPolicy().canPollDevice(projectId, 'plc-boiler-1'), true);
        assert.equal(nodeA.commManager.canPollDevice(projectId, 'plc-boiler-1'), true);
        assert.equal(nodeB.getPolicy().canPollDevice(projectId, 'plc-boiler-1'), false);
        assert.equal(nodeB.commManager.canPollDevice(projectId, 'plc-boiler-1'), false);

        // Push live tag frame on Node-A's tagBus -> verify replication to Node-B's tagBus (source: 'replicated')
        nodeA.tagBus.ingestFrame(projectId, {
          tsMs: Date.now(),
          devices: [
            { id: 'plc-boiler-1', name: 'Boiler PLC', protocol: 'modbus-tcp', state: 'connected', enabled: true },
          ],
          tags: [
            {
              mappingId: 'map-temp-1',
              tag: 'Boiler.SteamTemp',
              deviceId: 'plc-boiler-1',
              value: 412.75,
              quality: 'GOOD',
            },
          ],
        });

        const replicatedFrame = await waitFor(
          () => {
            const frame = nodeB.tagBus.getLatestFrame(projectId);
            if (!frame || frame.source !== 'replicated') return null;
            const tempTag = frame.tags?.find((t) => t.tag === 'Boiler.SteamTemp');
            return tempTag && tempTag.value === 412.75 ? frame : null;
          },
          { timeoutMs: 5000, intervalMs: 100, label: 'live tag frame replication from Node-A to Node-B' }
        );
        assert.equal(replicatedFrame.source, 'replicated');
        assert.equal(replicatedFrame.tags.find((t) => t.tag === 'Boiler.SteamTemp').value, 412.75);

        // Verify write fence: succeeds on Node-A, returns { ok: false } on Node-B (and rejects via CommunicationManager)
        const fenceA = nodeA.getPolicy().assertWriteFence({ projectId, deviceId: 'plc-boiler-1', mappingId: 'map-temp-1' });
        assert.equal(fenceA.ok, true);
        const commFenceA = await nodeA.commManager.assertWriteFence(projectId, 'plc-boiler-1', 'map-temp-1');
        assert.equal(commFenceA.ok, true);

        const fenceB = nodeB.getPolicy().assertWriteFence({ projectId, deviceId: 'plc-boiler-1', mappingId: 'map-temp-1' });
        assert.equal(fenceB.ok, false);
        await assert.rejects(
          () => nodeB.commManager.assertWriteFence(projectId, 'plc-boiler-1', 'map-temp-1'),
          (err) => err?.code === 'REDUNDANCY_WRITE_FENCED' && err?.status === 409
        );

        const epochBeforeCrash = initA.epoch;

        // Simulate hard crash of Node-A (stop() + close HTTP server)
        await nodeA.crash();

        // Wait for Node-B to acquire witness lease after Node-A lease expires and take over as ACTIVE_LEADER
        await waitFor(
          async () => {
            const stB = await nodeB.getStatus();
            return stB.state === 'ACTIVE_LEADER' && stB.epoch > epochBeforeCrash;
          },
          { timeoutMs: 12000, intervalMs: 150, label: 'Node-B takeover as ACTIVE_LEADER after Node-A crash' }
        );

        const takeoverB = await nodeB.getStatus();
        assert.equal(takeoverB.state, 'ACTIVE_LEADER');
        assert.equal(takeoverB.leaderNodeId, 'node-b');
        assert.ok(takeoverB.epoch > epochBeforeCrash, `Expected epoch ${takeoverB.epoch} > ${epochBeforeCrash}`);
        assert.equal(nodeB.getPolicy().canPollDevice(projectId, 'plc-boiler-1'), true);
        assert.equal(nodeB.commManager.canPollDevice(projectId, 'plc-boiler-1'), true);
        assert.equal(nodeB.getPolicy().assertWriteFence({ projectId, deviceId: 'plc-boiler-1' }).ok, true);

        const epochAfterFailover = takeoverB.epoch;

        // Bring Node-A back online on its original port -> verify Node-A stays STANDBY_READY (manual failback prevents flapping!)
        const restartedServerA = http.createServer();
        restartedServerA.keepAliveTimeout = 100;
        await listenWithRetry(restartedServerA, slotA.port, '127.0.0.1');

        nodeA = await createLiveClusterNode({
          nodeId: 'node-a',
          projectId,
          dataDir: sDir,
          server: restartedServerA,
          port: slotA.port,
          redundancyConfig,
          clusterSecret,
          witnessSecret,
          initialSyncReady: false,
          coldStartGraceTicks: 2,
        });
        nodes.push(nodeA);

        await waitFor(
          async () => {
            const stA = await nodeA.getStatus();
            const stB = await nodeB.getStatus();
            return (
              stA.state === 'STANDBY_READY' &&
              stA.syncReady === true &&
              stA.leaderNodeId === 'node-b' &&
              stB.state === 'ACTIVE_LEADER'
            );
          },
          { timeoutMs: 8000, intervalMs: 100, label: 'restarted Node-A catches up into STANDBY_READY' }
        );

        // Hold for several heartbeat cycles to verify anti-flapping manual failback holds steady
        await sleep(1000);
        const steadyA = await nodeA.getStatus();
        const steadyB = await nodeB.getStatus();
        assert.equal(steadyA.state, 'STANDBY_READY', 'Manual failback must prevent restarted Node-A from flapping');
        assert.equal(steadyA.leaderNodeId, 'node-b');
        assert.equal(steadyB.state, 'ACTIVE_LEADER');
        assert.equal(nodeA.getPolicy().canPollDevice(projectId, 'plc-boiler-1'), false);
        assert.equal(nodeB.getPolicy().canPollDevice(projectId, 'plc-boiler-1'), true);

        // Trigger Planned Manual Switchover back to Node-A
        const swRes = await nodeB.getCoordinator().requestManualSwitchover('node-a', 'operator-admin');
        assert.equal(swRes.ok, true, `Switchover failed: ${swRes.error || JSON.stringify(swRes)}`);

        await waitFor(
          async () => {
            const stA = await nodeA.getStatus();
            const stB = await nodeB.getStatus();
            return (
              stA.state === 'ACTIVE_LEADER' &&
              stA.epoch > epochAfterFailover &&
              stB.state === 'STANDBY_READY' &&
              stB.leaderNodeId === 'node-a'
            );
          },
          { timeoutMs: 8000, intervalMs: 100, label: 'clean manual switchover handoff back to Node-A' }
        );

        const finalA = await nodeA.getStatus();
        const finalB = await nodeB.getStatus();
        assert.equal(finalA.state, 'ACTIVE_LEADER');
        assert.ok(finalA.epoch > epochAfterFailover, `Expected epoch ${finalA.epoch} > ${epochAfterFailover}`);
        assert.equal(finalB.state, 'STANDBY_READY');
        assert.equal(nodeA.commManager.canPollDevice(projectId, 'plc-boiler-1'), true);
        assert.equal(nodeB.commManager.canPollDevice(projectId, 'plc-boiler-1'), false);
      } finally {
        for (const n of nodes) await n.crash();
        witness.server.closeAllConnections?.();
        await witness.stop();
      }
    });

    // -------------------------------------------------------------------------
    // Scenario 2 — Split-Brain Fencing (2-Node + Witness)
    // -------------------------------------------------------------------------
    await scenario('Scenario 2: Split-Brain Fencing (2-Node + Witness) — Zero Dual-Active Guarantee', async () => {
      const sDir = path.join(tmpRoot, 'scenario-2');
      await fs.mkdir(sDir, { recursive: true });
      const projectId = 'proj-split-brain';
      const clusterSecret = `cluster-secret-${crypto.randomBytes(24).toString('hex')}`;
      const witnessSecret = `witness-secret-${crypto.randomBytes(24).toString('hex')}`;

      const witness = createWitnessServer({
        secret: witnessSecret,
        port: 0,
        host: '127.0.0.1',
        defaultTtlMs: 5000,
      });
      witness.server.keepAliveTimeout = 100;
      const witnessAddr = await witness.start();
      const witnessUrl = `http://127.0.0.1:${witnessAddr.port}`;

      const [slotA, slotB] = await allocateBoundServers(2);
      const nodes = [];

      let nodeAIsolated = false;
      const partitionA = { isIsolated: () => nodeAIsolated };

      const redundancyConfig = {
        enabled: true,
        mode: 'hot-standby',
        clusterId: 'cluster-split-2w',
        heartbeatIntervalMs: 200,
        failoverTimeoutMs: 1000,
        failbackPolicy: 'manual',
        pollingPolicy: 'active-only',
        nodes: [
          { id: 'node-a', name: 'SCADA Node A', priority: 1, baseUrl: slotA.baseUrl },
          { id: 'node-b', name: 'SCADA Node B', priority: 2, baseUrl: slotB.baseUrl },
        ],
        witness: {
          mode: 'http-witness',
          url: witnessUrl,
          timeoutMs: 600,
          secretEnvVar: 'REDUNDANCY_WITNESS_SECRET',
        },
      };

      try {
        const nodeA = await createLiveClusterNode({
          nodeId: 'node-a',
          projectId,
          dataDir: sDir,
          server: slotA.server,
          port: slotA.port,
          redundancyConfig,
          clusterSecret,
          witnessSecret,
          partitionController: partitionA,
          autoStart: false,
        });
        nodes.push(nodeA);

        const nodeB = await createLiveClusterNode({
          nodeId: 'node-b',
          projectId,
          dataDir: sDir,
          server: slotB.server,
          port: slotB.port,
          redundancyConfig,
          clusterSecret,
          witnessSecret,
          initialSyncReady: false,
          coldStartGraceTicks: 2,
          autoStart: false,
        });
        nodes.push(nodeB);

        await Promise.all([nodeA.start(), nodeB.start()]);

        // Wait for steady active/standby AND confirm Node-A holds the witness lease at its active epoch before partitioning
        await waitFor(
          async () => {
            const stA = await nodeA.getStatus();
            const stB = await nodeB.getStatus();
            return (
              stA.state === 'ACTIVE_LEADER' &&
              stA.epoch >= 1 &&
              stA.witness.granted === true &&
              stA.witness.holderNodeId === 'node-a' &&
              stA.witness.epoch === stA.epoch &&
              stB.state === 'STANDBY_READY' &&
              stB.epoch === stA.epoch
            );
          },
          { timeoutMs: 8000, intervalMs: 100, label: 'initial Node-A active with active-epoch witness lease and Node-B standby' }
        );

        // Completely isolate Node-A from both Peer and Witness while Node-B retains Witness access
        nodeAIsolated = true;

        // Continuously assert zero dual-active split-brain while waiting for Node-A FENCED and Node-B ACTIVE_LEADER
        let dualActiveObserved = false;
        await waitFor(
          async () => {
            const stA = await nodeA.getStatus();
            const stB = await nodeB.getStatus();
            if (stA.isLeader && stB.isLeader) {
              dualActiveObserved = true;
            }
            return (
              stA.state === 'FENCED' &&
              stA.clusterHealthMode === 'SPLIT_BRAIN_FENCED' &&
              stB.state === 'ACTIVE_LEADER'
            );
          },
          { timeoutMs: 12000, intervalMs: 100, label: 'Node-A FENCED and Node-B safely ACTIVE_LEADER' }
        );

        assert.equal(dualActiveObserved, false, 'Split-brain dual-active state must NEVER occur');

        const fencedA = await nodeA.getStatus();
        const activeB = await nodeB.getStatus();
        assert.equal(fencedA.state, 'FENCED');
        assert.equal(fencedA.clusterHealthMode, 'SPLIT_BRAIN_FENCED');
        assert.equal(fencedA.isLeader, false);
        assert.equal(nodeA.getPolicy().canPollDevice(projectId, 'plc-1'), false);
        assert.equal(nodeA.commManager.canPollDevice(projectId, 'plc-1'), false);
        assert.equal(nodeA.getPolicy().assertWriteFence({ projectId, deviceId: 'plc-1' }).ok, false);

        assert.equal(activeB.state, 'ACTIVE_LEADER');
        assert.equal(activeB.isLeader, true);
        assert.equal(nodeB.getPolicy().canPollDevice(projectId, 'plc-1'), true);
        assert.equal(nodeB.commManager.canPollDevice(projectId, 'plc-1'), true);
        assert.equal(nodeB.getPolicy().assertWriteFence({ projectId, deviceId: 'plc-1' }).ok, true);
      } finally {
        for (const n of nodes) await n.crash();
        witness.server.closeAllConnections?.();
        await witness.stop();
      }
    });

    // -------------------------------------------------------------------------
    // Scenario 3 — 3-Node Majority Quorum (No Witness Needed)
    // -------------------------------------------------------------------------
    await scenario('Scenario 3: 3-Node Majority Quorum (No Witness) — Failover & Quorum-Loss Fencing', async () => {
      const sDir = path.join(tmpRoot, 'scenario-3');
      await fs.mkdir(sDir, { recursive: true });
      const projectId = 'proj-3node-quorum';
      const clusterSecret = `cluster-secret-${crypto.randomBytes(24).toString('hex')}`;

      const [slot1, slot2, slot3] = await allocateBoundServers(3);
      const nodes = [];

      const redundancyConfig = {
        enabled: true,
        mode: 'hot-standby',
        clusterId: 'cluster-3n-nowitness',
        heartbeatIntervalMs: 200,
        failoverTimeoutMs: 1000,
        failbackPolicy: 'manual',
        pollingPolicy: 'active-only',
        nodes: [
          { id: 'node-1', name: 'SCADA Node 1', priority: 1, baseUrl: slot1.baseUrl },
          { id: 'node-2', name: 'SCADA Node 2', priority: 2, baseUrl: slot2.baseUrl },
          { id: 'node-3', name: 'SCADA Node 3', priority: 3, baseUrl: slot3.baseUrl },
        ],
        witness: { mode: 'none' },
      };

      try {
        const node1 = await createLiveClusterNode({
          nodeId: 'node-1',
          projectId,
          dataDir: sDir,
          server: slot1.server,
          port: slot1.port,
          redundancyConfig,
          clusterSecret,
          autoStart: false,
        });
        const node2 = await createLiveClusterNode({
          nodeId: 'node-2',
          projectId,
          dataDir: sDir,
          server: slot2.server,
          port: slot2.port,
          redundancyConfig,
          clusterSecret,
          autoStart: false,
        });
        const node3 = await createLiveClusterNode({
          nodeId: 'node-3',
          projectId,
          dataDir: sDir,
          server: slot3.server,
          port: slot3.port,
          redundancyConfig,
          clusterSecret,
          autoStart: false,
        });
        nodes.push(node1, node2, node3);
        await Promise.all(nodes.map((n) => n.start()));

        // Verify node-1 leads with all 3 nodes healthy
        await waitFor(
          async () => {
            const [s1, s2, s3] = await Promise.all([node1.getStatus(), node2.getStatus(), node3.getStatus()]);
            return (
              s1.state === 'ACTIVE_LEADER' &&
              s2.state === 'STANDBY_READY' &&
              s2.leaderNodeId === 'node-1' &&
              s3.state === 'STANDBY_READY' &&
              s3.leaderNodeId === 'node-1'
            );
          },
          { timeoutMs: 8000, intervalMs: 100, label: '3-node cluster with node-1 leading' }
        );

        const initialEpoch = (await node1.getStatus()).epoch;

        // Crash node-1 -> verify node-2 takes over (votes = 2 >= 2)
        await node1.crash();

        await waitFor(
          async () => {
            const [s2, s3] = await Promise.all([node2.getStatus(), node3.getStatus()]);
            return (
              s2.state === 'ACTIVE_LEADER' &&
              s2.epoch > initialEpoch &&
              s2.quorum.votes === 2 &&
              s2.quorum.quorumRequired === 2 &&
              s3.state === 'STANDBY_READY' &&
              s3.leaderNodeId === 'node-2'
            );
          },
          { timeoutMs: 8000, intervalMs: 100, label: 'node-2 takeover with majority quorum (2/3)' }
        );

        const st2Active = await node2.getStatus();
        assert.equal(st2Active.state, 'ACTIVE_LEADER');
        assert.equal(st2Active.quorum.votes, 2);
        assert.equal(st2Active.quorum.quorumRequired, 2);
        assert.equal(st2Active.quorum.hasQuorum, true);
        assert.equal(node2.commManager.canPollDevice(projectId, 'plc-main'), true);

        // Crash node-2 as well -> lone node-3 drops to votes = 1 < 2 and immediately enters FENCED
        await node2.crash();

        await waitFor(
          async () => {
            const s3 = await node3.getStatus();
            return (
              s3.state === 'FENCED' &&
              s3.clusterHealthMode === 'SPLIT_BRAIN_FENCED' &&
              s3.quorum.votes === 1 &&
              s3.quorum.hasQuorum === false
            );
          },
          { timeoutMs: 8000, intervalMs: 100, label: 'lone node-3 entering FENCED on quorum loss (1/3)' }
        );

        const st3Fenced = await node3.getStatus();
        assert.equal(st3Fenced.state, 'FENCED');
        assert.equal(st3Fenced.quorum.votes, 1);
        assert.equal(st3Fenced.quorum.quorumRequired, 2);
        assert.equal(st3Fenced.quorum.hasQuorum, false);
        assert.equal(node3.getPolicy().canPollDevice(projectId, 'plc-main'), false);
        assert.equal(node3.commManager.canPollDevice(projectId, 'plc-main'), false);
        assert.equal(node3.getPolicy().assertWriteFence({ projectId, deviceId: 'plc-main' }).ok, false);
      } finally {
        for (const n of nodes) await n.crash();
      }
    });

    // -------------------------------------------------------------------------
    // Scenario 4 — N-Node Active-Active Device Sharding
    // -------------------------------------------------------------------------
    await scenario('Scenario 4: 3-Node Active-Active Device Sharding — Zero Overlap, Zero Orphans & Deterministic Failover', async () => {
      const sDir = path.join(tmpRoot, 'scenario-4');
      await fs.mkdir(sDir, { recursive: true });
      const projectId = 'proj-aa-sharding';
      const clusterSecret = `cluster-secret-${crypto.randomBytes(24).toString('hex')}`;

      const [slot1, slot2, slot3] = await allocateBoundServers(3);
      const nodes = [];

      const devices = ['plc-pref-1', 'plc-pref-2', 'plc-pref-3', 'plc-auto-4', 'plc-auto-5', 'plc-auto-6'];

      const redundancyConfig = {
        enabled: true,
        mode: 'active-active',
        clusterId: 'cluster-aa-3n',
        heartbeatIntervalMs: 200,
        failoverTimeoutMs: 1000,
        failbackPolicy: 'manual',
        pollingPolicy: 'active-only',
        nodes: [
          { id: 'node-1', name: 'SCADA Node 1', priority: 1, baseUrl: slot1.baseUrl },
          { id: 'node-2', name: 'SCADA Node 2', priority: 2, baseUrl: slot2.baseUrl },
          { id: 'node-3', name: 'SCADA Node 3', priority: 3, baseUrl: slot3.baseUrl },
        ],
        witness: { mode: 'none' },
        sharding: {
          deviceAssignments: {
            'plc-pref-1': { preferredNodeId: 'node-1', failoverOrder: ['node-2', 'node-3'] },
            'plc-pref-2': { preferredNodeId: 'node-2', failoverOrder: ['node-3', 'node-1'] },
            'plc-pref-3': { preferredNodeId: 'node-2', failoverOrder: ['node-1', 'node-3'] },
          },
        },
      };

      try {
        const node1 = await createLiveClusterNode({
          nodeId: 'node-1',
          projectId,
          dataDir: sDir,
          server: slot1.server,
          port: slot1.port,
          redundancyConfig,
          clusterSecret,
          autoStart: false,
        });
        const node2 = await createLiveClusterNode({
          nodeId: 'node-2',
          projectId,
          dataDir: sDir,
          server: slot2.server,
          port: slot2.port,
          redundancyConfig,
          clusterSecret,
          autoStart: false,
        });
        const node3 = await createLiveClusterNode({
          nodeId: 'node-3',
          projectId,
          dataDir: sDir,
          server: slot3.server,
          port: slot3.port,
          redundancyConfig,
          clusterSecret,
          autoStart: false,
        });
        nodes.push(node1, node2, node3);
        await Promise.all(nodes.map((n) => n.start()));

        // Wait until all 3 nodes converge on the exact same 3-node healthy cluster view
        await waitFor(
          async () => {
            const statuses = await Promise.all(nodes.map((n) => n.getStatus()));
            return statuses.every(
              (s) =>
                s.state !== 'SYNCING' &&
                s.state !== 'FENCED' &&
                s.leaderNodeId === 'node-1' &&
                s.nodes.filter((x) => x.reachable && x.syncReady).length === 3
            );
          },
          { timeoutMs: 8000, intervalMs: 100, label: 'all 3 active-active nodes healthy and converged' }
        );

        // Assert every device has EXACTLY 1 local owner across all 3 nodes (zero overlap, zero orphans)
        const assertExactSingleOwner = (activeNodes, label) => {
          const ownerMap = {};
          for (const devId of devices) {
            const owners = activeNodes.filter((n) => n.getPolicy().isDeviceOwned(projectId, devId));
            const pollers = activeNodes.filter((n) => n.commManager.canPollDevice(projectId, devId));
            const writers = activeNodes.filter((n) => n.getPolicy().assertWriteFence({ projectId, deviceId: devId }).ok);
            assert.equal(
              owners.length,
              1,
              `[${label}] Device "${devId}" expected exactly 1 owner, got ${owners.map((o) => o.nodeId).join(',') || 'none'}`
            );
            assert.equal(
              pollers.length,
              1,
              `[${label}] Device "${devId}" expected exactly 1 poller, got ${pollers.map((o) => o.nodeId).join(',') || 'none'}`
            );
            assert.equal(
              writers.length,
              1,
              `[${label}] Device "${devId}" expected exactly 1 write-permitted node, got ${writers.map((o) => o.nodeId).join(',') || 'none'}`
            );
            assert.equal(owners[0].nodeId, pollers[0].nodeId);
            assert.equal(owners[0].nodeId, writers[0].nodeId);
            ownerMap[devId] = owners[0].nodeId;
          }
          return ownerMap;
        };

        const beforeOwners = assertExactSingleOwner([node1, node2, node3], '3-nodes-healthy');
        assert.equal(beforeOwners['plc-pref-1'], 'node-1');
        assert.equal(beforeOwners['plc-pref-2'], 'node-2');
        assert.equal(beforeOwners['plc-pref-3'], 'node-2');

        // Stop node-2 -> verify node-2's devices deterministically fail over to node-1 and node-3
        await node2.crash();

        await waitFor(
          async () => {
            const [s1, s3] = await Promise.all([node1.getStatus(), node3.getStatus()]);
            const n2SeenDownOn1 = s1.nodes.find((x) => x.id === 'node-2')?.reachable === false;
            const n2SeenDownOn3 = s3.nodes.find((x) => x.id === 'node-2')?.reachable === false;
            return n2SeenDownOn1 && n2SeenDownOn3 && s1.quorum.hasQuorum && s3.quorum.hasQuorum;
          },
          { timeoutMs: 8000, intervalMs: 100, label: 'node-1 and node-3 detect node-2 down' }
        );

        const afterOwners = assertExactSingleOwner([node1, node3], 'after-node-2-stopped');
        assert.equal(afterOwners['plc-pref-1'], 'node-1', 'plc-pref-1 stays on preferred node-1');
        assert.equal(afterOwners['plc-pref-2'], 'node-3', 'plc-pref-2 deterministically fails over to node-3');
        assert.equal(afterOwners['plc-pref-3'], 'node-1', 'plc-pref-3 deterministically fails over to node-1');
      } finally {
        for (const n of nodes) await n.crash();
      }
    });

    // -------------------------------------------------------------------------
    // Scenario 5 — Offline Store-and-Forward Disk Spool & Priority Backfill
    // -------------------------------------------------------------------------
    await scenario('Scenario 5: Offline Store-and-Forward Disk Spool — Crash Survival, Live-Before-Backfill Order & Compaction', async () => {
      const sDir = path.join(tmpRoot, 'scenario-5');
      await fs.mkdir(sDir, { recursive: true });

      const spoolOpts = {
        dataDir: sDir,
        clusterId: 'cluster-spool-test',
        nodeId: 'node-edge-1',
        maxItems: 1000,
        maxBufferBytes: 2 * 1024 * 1024,
      };

      const spool1 = createFileSpoolAdapter(spoolOpts);
      const spoolPath = path.join(sDir, 'redundancy-spool', spool1.getSpoolFileName());

      // Enqueue mixed backfill telemetry, backfill alarms, and live records in scrambled timestamp order
      const r1 = await spool1.enqueue({
        idempotencyKey: 'bf-tel-2',
        lane: 'backfill',
        kind: 'telemetry',
        sourceTimestampMs: 2000,
        sourceNodeId: 'node-edge-1',
        payload: { tag: 'Line1.Flow', value: 44.2 },
      });
      const r2 = await spool1.enqueue({
        idempotencyKey: 'bf-alm-2',
        lane: 'backfill',
        kind: 'alarm',
        sourceTimestampMs: 2500,
        sourceNodeId: 'node-edge-1',
        payload: { alarmId: 'alm-2', severity: 'critical' },
      });
      const r3 = await spool1.enqueue({
        idempotencyKey: 'live-tel-2',
        lane: 'live',
        kind: 'telemetry',
        sourceTimestampMs: 5000,
        sourceNodeId: 'node-edge-1',
        payload: { tag: 'Line1.Flow', value: 51.8 },
      });
      const r4 = await spool1.enqueue({
        idempotencyKey: 'bf-tel-1',
        lane: 'backfill',
        kind: 'telemetry',
        sourceTimestampMs: 1000,
        sourceNodeId: 'node-edge-1',
        payload: { tag: 'Line1.Flow', value: 41.0 },
      });
      const r5 = await spool1.enqueue({
        idempotencyKey: 'live-alm-1',
        lane: 'live',
        kind: 'alarm',
        sourceTimestampMs: 4500,
        sourceNodeId: 'node-edge-1',
        payload: { alarmId: 'alm-live-1', severity: 'high' },
      });
      const r6 = await spool1.enqueue({
        idempotencyKey: 'bf-alm-1',
        lane: 'backfill',
        kind: 'alarm',
        sourceTimestampMs: 1500,
        sourceNodeId: 'node-edge-1',
        payload: { alarmId: 'alm-1', severity: 'high' },
      });
      const r7 = await spool1.enqueue({
        idempotencyKey: 'live-tel-1',
        lane: 'live',
        kind: 'telemetry',
        sourceTimestampMs: 4000,
        sourceNodeId: 'node-edge-1',
        payload: { tag: 'Line1.Flow', value: 49.5 },
      });

      assert.equal(r1.accepted && r2.accepted && r3.accepted && r4.accepted && r5.accepted && r6.accepted && r7.accepted, true);

      // Duplicate key rejected cleanly
      const dup = await spool1.enqueue({
        idempotencyKey: 'bf-alm-1',
        lane: 'backfill',
        kind: 'alarm',
        sourceTimestampMs: 1500,
        payload: { alarmId: 'alm-1' },
      });
      assert.equal(dup.accepted, false);
      assert.equal(dup.duplicate, true);

      await spool1.close();

      // Confirm NDJSON file exists and is non-empty on disk
      const statBefore = await fs.stat(spoolPath);
      assert.ok(statBefore.size > 0, 'Spool file must exist and be non-empty on disk');

      // Simulate restart by creating a brand-new adapter instance pointing to the same disk file
      const spool2 = createFileSpoolAdapter(spoolOpts);
      try {
        const statsAfterRestart = await spool2.stats();
        assert.equal(statsAfterRestart.totalItems, 7);
        assert.equal(statsAfterRestart.liveCount, 3);
        assert.equal(statsAfterRestart.backfillCount, 4);
        assert.equal(statsAfterRestart.alarmCount, 3);

        // Drain order MUST be: ALL live records in ascending chronological order, THEN ALL backfill records in ascending chronological order
        const batch = await spool2.peekBatch(100);
        assert.deepEqual(
          batch.map((x) => x.idempotencyKey),
          ['live-tel-1', 'live-alm-1', 'live-tel-2', 'bf-tel-1', 'bf-alm-1', 'bf-tel-2', 'bf-alm-2']
        );

        // Ack first 3 (live) records (< 50% of 7 -> compact tombstone appended, zero full-file rewrite)
        const ackedLive = await spool2.ackBatch(['live-tel-1', 'live-alm-1', 'live-tel-2']);
        assert.equal(ackedLive, 3);
        assert.equal((await spool2.stats()).totalItems, 4);

        // Ack 2 more backfill records (tombstones = 5 >= 50% of log lines -> triggers atomic fsync+rename compaction!)
        const ackedHalf = await spool2.ackBatch(['bf-tel-1', 'bf-alm-1']);
        assert.equal(ackedHalf, 2);
        const statAfterPartial = await fs.stat(spoolPath);
        assert.ok(statAfterPartial.size < statBefore.size, 'Disk spool file must shrink after >=50% tombstone compaction');

        // Ack remaining 2 (backfill) records -> verify queue empties and disk file compacts cleanly to 0 bytes
        const ackedBackfill = await spool2.ackBatch(['bf-tel-2', 'bf-alm-2']);
        assert.equal(ackedBackfill, 2);
        const finalStats = await spool2.stats();
        assert.equal(finalStats.totalItems, 0);
        const statAfterFull = await fs.stat(spoolPath);
        assert.equal(statAfterFull.size, 0, 'Disk spool file must compact to 0 bytes when fully drained');
      } finally {
        await spool2.close();
      }
    });

    // -------------------------------------------------------------------------
    // Scenario 6 — Security & Replay Rejection on Live Peer HTTP Endpoint
    // -------------------------------------------------------------------------
    await scenario('Scenario 6: Security & Replay Rejection on Live Peer HTTP Endpoint + Zero Secret Leakage', async () => {
      const sDir = path.join(tmpRoot, 'scenario-6');
      await fs.mkdir(sDir, { recursive: true });
      const projectId = 'proj-security';
      const clusterSecret = `SUPER_SECRET_CLUSTER_KEY_${crypto.randomBytes(16).toString('hex')}`;
      const witnessSecret = `SUPER_SECRET_WITNESS_KEY_${crypto.randomBytes(16).toString('hex')}`;

      const [slotA, slotB] = await allocateBoundServers(2);
      const redundancyConfig = {
        enabled: true,
        mode: 'hot-standby',
        clusterId: 'cluster-sec-test',
        heartbeatIntervalMs: 500,
        failoverTimeoutMs: 2000,
        nodes: [
          { id: 'node-a', name: 'SCADA Node A', priority: 1, baseUrl: slotA.baseUrl },
          { id: 'node-b', name: 'SCADA Node B', priority: 2, baseUrl: slotB.baseUrl },
        ],
        witness: { mode: 'none', secretEnvVar: 'REDUNDANCY_WITNESS_SECRET' },
        security: {
          replayWindowMs: 30000,
          secretEnvVar: 'REDUNDANCY_CLUSTER_SECRET',
        },
      };

      const nodeA = await createLiveClusterNode({
        nodeId: 'node-a',
        projectId,
        dataDir: sDir,
        server: slotA.server,
        port: slotA.port,
        redundancyConfig,
        clusterSecret,
        witnessSecret,
      });

      try {
        const heartbeatPath = `${REDUNDANCY_PREFIX}/peer/heartbeat`;
        const heartbeatUrl = `${slotA.baseUrl}${heartbeatPath}`;
        const bodyStr = JSON.stringify({
          clusterId: redundancyConfig.clusterId,
          nodeId: 'node-b',
          state: 'STANDBY_READY',
          epoch: 1,
          healthScore: 100,
          syncReady: true,
          timestampMs: Date.now(),
        });

        // 1. Unsigned POST to /api/modules/redundancy/peer/heartbeat -> 401
        const unsignedRes = await httpRequest({
          url: heartbeatUrl,
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: bodyStr,
        });
        assert.equal(unsignedRes.status, 401, `Expected 401 for unsigned peer heartbeat, got ${unsignedRes.status}`);
        assert.equal(unsignedRes.json?.ok, false);

        // 1b. Signed heartbeat MISSING x-ngx-cluster-id header -> 401 (CLUSTER_ID_MISMATCH)
        // Verifies Phase 6 IEC 62443 cross-cluster/target header binding is strictly enforced.
        const missingClusterTs = Date.now();
        const missingClusterNonce = crypto.randomBytes(16).toString('hex');
        const missingClusterSig = signClusterMessage({
          secret: clusterSecret,
          nodeId: 'node-b',
          method: 'POST',
          path: heartbeatPath,
          body: bodyStr,
          timestampMs: missingClusterTs,
          nonce: missingClusterNonce,
        });
        const missingClusterRes = await httpRequest({
          url: heartbeatUrl,
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            [CLUSTER_AUTH_HEADERS.nodeId]: 'node-b',
            [CLUSTER_AUTH_HEADERS.timestamp]: String(missingClusterTs),
            [CLUSTER_AUTH_HEADERS.nonce]: missingClusterNonce,
            [CLUSTER_AUTH_HEADERS.signature]: missingClusterSig,
          },
          body: bodyStr,
        });
        assert.equal(
          missingClusterRes.status,
          401,
          `Expected 401 for signed peer heartbeat missing clusterId, got ${missingClusterRes.status}`,
        );
        assert.equal(missingClusterRes.json?.ok, false);
        assert.equal(missingClusterRes.json?.code, 'CLUSTER_ID_MISMATCH');

        // 2. Valid HMAC-SHA256 signed request bound to clusterId + targetNodeId -> 200
        const timestampMs = Date.now();
        const nonce = crypto.randomBytes(16).toString('hex');
        const signature = signClusterMessage({
          secret: clusterSecret,
          nodeId: 'node-b',
          method: 'POST',
          path: heartbeatPath,
          body: bodyStr,
          timestampMs,
          nonce,
          clusterId: redundancyConfig.clusterId,
          targetNodeId: 'node-a',
        });
        const signedHeaders = {
          'Content-Type': 'application/json',
          [CLUSTER_AUTH_HEADERS.nodeId]: 'node-b',
          [CLUSTER_AUTH_HEADERS.timestamp]: String(timestampMs),
          [CLUSTER_AUTH_HEADERS.nonce]: nonce,
          [CLUSTER_AUTH_HEADERS.signature]: signature,
          [CLUSTER_AUTH_HEADERS.clusterId]: redundancyConfig.clusterId,
          [CLUSTER_AUTH_HEADERS.targetNodeId]: 'node-a',
        };

        const validRes = await httpRequest({
          url: heartbeatUrl,
          method: 'POST',
          headers: signedHeaders,
          body: bodyStr,
        });
        assert.equal(validRes.status, 200, `Expected 200 for signed peer heartbeat, got ${validRes.status}: ${validRes.text}`);
        assert.equal(validRes.json?.ok, true);

        // 3. Exact replay of the same headers + body -> 401 (REPLAY_DETECTED)
        const replayRes = await httpRequest({
          url: heartbeatUrl,
          method: 'POST',
          headers: signedHeaders,
          body: bodyStr,
        });
        assert.equal(replayRes.status, 401, `Expected 401 for replayed request, got ${replayRes.status}`);
        assert.equal(replayRes.json?.ok, false);
        assert.equal(replayRes.json?.code, 'REPLAY_DETECTED');

        // 4. Call /api/modules/redundancy/health -> ZERO secrets anywhere in response body
        const healthRes = await httpRequest({
          url: `${slotA.baseUrl}${REDUNDANCY_PREFIX}/health`,
          method: 'GET',
        });
        assert.equal(healthRes.status, 200, `Expected 200 from /health, got ${healthRes.status}`);
        assert.equal(healthRes.text.includes(clusterSecret), false, '/health must NEVER leak clusterSecret value');
        assert.equal(healthRes.text.includes(witnessSecret), false, '/health must NEVER leak witnessSecret value');
        assert.equal(healthRes.text.includes('clusterSecret'), false, '/health must NEVER contain clusterSecret');
        assert.equal(healthRes.text.includes('witnessSecret'), false, '/health must NEVER contain witnessSecret');

        // Also verify /status and /config never leak secret values or secret keys
        for (const endpoint of ['/status', '/config']) {
          const res = await httpRequest({
            url: `${slotA.baseUrl}${REDUNDANCY_PREFIX}${endpoint}`,
            method: 'GET',
          });
          assert.equal(res.status, 200, `Expected 200 from ${endpoint}, got ${res.status}`);
          assert.equal(res.text.includes(clusterSecret), false, `${endpoint} must NEVER leak clusterSecret value`);
          assert.equal(res.text.includes(witnessSecret), false, `${endpoint} must NEVER leak witnessSecret value`);
          assert.equal(res.text.includes('"clusterSecret"'), false, `${endpoint} must NEVER expose clusterSecret key`);
          assert.equal(res.text.includes('"witnessSecret"'), false, `${endpoint} must NEVER expose witnessSecret key`);
        }
      } finally {
        await nodeA.crash();
        await closeHttpServer(slotB.server);
      }
    });

    console.log(`\nALL ${passed} LIVE CLUSTER INTEGRATION SCENARIOS PASSED!\n`);
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('\nCLUSTER INTEGRATION TEST FAILED:', err);
  process.exitCode = 1;
});
