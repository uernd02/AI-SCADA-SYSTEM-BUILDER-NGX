// Verification Suite for Phase 1: Redundancy Pure Domain Core, Security Layer & Ports
// Node.js built-ins ONLY (run via: node tests/verify-redundancy-domain.mjs)

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  REDUNDANCY_MODES,
  FAILBACK_POLICIES,
  WITNESS_MODES,
  DB_TOPOLOGIES,
  POLLING_POLICIES,
  NODE_STATES,
  CLUSTER_HEALTH_MODES,
  generateClusterId,
  generateClusterSecret,
  defaultRedundancyConfig,
  validateRedundancyConfig,
  normalizeRedundancyConfig,
  stripSecretsForExport,
  computeConfigHash,
} from '../modules/redundancy/domain/schema.mjs';

import {
  CLUSTER_AUTH_HEADERS,
  sha256Hex,
  signClusterMessage,
  createReplayGuard,
  isAllowedClusterUrl,
  allowedPeerOrigins,
} from '../modules/redundancy/domain/security.mjs';

import { computeHealthScore } from '../modules/redundancy/domain/health.mjs';
import { calculateQuorum, evaluateClusterElection } from '../modules/redundancy/domain/election.mjs';
import { resolveDeviceOwnership, resolveAllDeviceOwnership } from '../modules/redundancy/domain/sharding.mjs';
import { createSpoolQueue } from '../modules/redundancy/domain/storeAndForward.mjs';
import { PORT_CONTRACTS, assertPortContract, createNoopPorts } from '../modules/redundancy/ports/contracts.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`  PASS  ${name}`);
}

function makeNodes(count) {
  return Array.from({ length: count }, (_, i) => ({
    id: `node-${i + 1}`,
    name: `SCADA Node ${i + 1}`,
    priority: (i + 1) * 10,
    baseUrl: `http://10.10.0.${i + 1}:4100`,
    syncUrl: `http://192.168.100.${i + 1}:4101`,
  }));
}

async function run() {
  console.log('\n[Redundancy Phase 1 Verification Suite]\n');

  // ---------------------------------------------------------------------------
  // 1. Manifest & Pure Domain Import Isolation
  // ---------------------------------------------------------------------------
  await test('Manifest exists and matches clean-hexagonal redundancy metadata', () => {
    const manifestPath = path.join(ROOT_DIR, 'modules', 'redundancy', 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.equal(manifest.id, 'redundancy');
    assert.equal(manifest.name, 'High Availability & N-Node Redundancy');
    assert.equal(manifest.version, '1.0.0');
    assert.equal(manifest.architecture, 'clean-hexagonal');
    assert.deepEqual(manifest.dependencies, []);
    assert.ok(typeof manifest.description === 'string' && manifest.description.length > 20);
  });

  await test('Domain layer has 100% pure imports (ONLY node:crypto and local ./ allowed)', () => {
    const domainDir = path.join(ROOT_DIR, 'modules', 'redundancy', 'domain');
    const files = fs.readdirSync(domainDir).filter((f) => f.endsWith('.mjs'));
    assert.ok(files.length >= 6);
    const importRe = /^\s*import\s+[^'"]*['"]([^'"]+)['"]/gm;
    for (const file of files) {
      const src = fs.readFileSync(path.join(domainDir, file), 'utf8');
      let match;
      while ((match = importRe.exec(src)) !== null) {
        const spec = match[1];
        const allowed = spec === 'node:crypto' || spec.startsWith('./');
        assert.equal(allowed, true, `Forbidden import "${spec}" in domain/${file}`);
      }
    }
  });

  // ---------------------------------------------------------------------------
  // 2. Schema Validation, Normalization, Secret Stripping & Hashing
  // ---------------------------------------------------------------------------
  await test('Constants are frozen and default standalone config validates cleanly', () => {
    assert.equal(Object.isFrozen(REDUNDANCY_MODES), true);
    assert.equal(Object.isFrozen(FAILBACK_POLICIES), true);
    assert.equal(Object.isFrozen(WITNESS_MODES), true);
    assert.equal(Object.isFrozen(DB_TOPOLOGIES), true);
    assert.equal(Object.isFrozen(POLLING_POLICIES), true);
    assert.equal(Object.isFrozen(NODE_STATES), true);
    assert.equal(Object.isFrozen(CLUSTER_HEALTH_MODES), true);

    const def = defaultRedundancyConfig();
    assert.equal(def.enabled, false);
    assert.equal(def.mode, 'standalone');
    assert.equal(def.secretEnvVar, 'REDUNDANCY_CLUSTER_SECRET');
    assert.equal(def.witness.secretEnvVar, 'REDUNDANCY_WITNESS_SECRET');
    const res = validateRedundancyConfig(def);
    assert.equal(res.ok, true);
    assert.ok(generateClusterId().startsWith('cluster-'));
    assert.ok(generateClusterSecret().length >= 32);
  });

  await test('Validates 2-node, 3-node, and 5-node cluster configurations', () => {
    for (const count of [2, 3, 5]) {
      const cfg = normalizeRedundancyConfig({
        enabled: true,
        mode: count === 2 ? 'hot-standby' : 'active-active',
        clusterId: '',
        nodes: makeNodes(count),
        witness: count === 2
          ? { mode: 'http-witness', url: 'https://10.10.0.254:4200/witness/' }
          : { mode: 'none' },
        sharding: {
          deviceAssignments: {
            'plc-1': { preferredNodeId: 'node-1', failoverOrder: ['node-2'] },
          },
        },
      });
      assert.equal(cfg.nodes.length, count);
      assert.ok(cfg.clusterId.startsWith('cluster-'));
      if (count === 2) {
        assert.equal(cfg.witness.url, 'https://10.10.0.254:4200/witness');
      }
    }
  });

  await test('Rejects duplicate IDs, duplicate normalized baseUrls, bad URLs, credentials, bad timeout ratio, and prototype pollution', () => {
    // Duplicate IDs
    const dupId = validateRedundancyConfig({
      enabled: true,
      mode: 'hot-standby',
      nodes: [
        { id: 'node-1', name: 'N1', priority: 10, baseUrl: 'http://10.0.0.1:4100' },
        { id: 'node-1', name: 'N2', priority: 20, baseUrl: 'http://10.0.0.2:4100' },
      ],
    });
    assert.equal(dupId.ok, false);
    assert.ok(dupId.errors.some((e) => e.includes('Duplicate node id')));

    // Duplicate normalized baseUrls (trailing slash & uppercase scheme/host)
    const dupUrl = validateRedundancyConfig({
      enabled: true,
      mode: 'hot-standby',
      nodes: [
        { id: 'node-1', name: 'N1', priority: 10, baseUrl: 'http://scada1.local:4100/' },
        { id: 'node-2', name: 'N2', priority: 20, baseUrl: 'HTTP://SCADA1.LOCAL:4100' },
      ],
    });
    assert.equal(dupUrl.ok, false);
    assert.ok(dupUrl.errors.some((e) => e.includes('Duplicate node baseUrl')));

    // Bad protocol & credentialed URL
    const badUrls = validateRedundancyConfig({
      enabled: true,
      mode: 'hot-standby',
      nodes: [
        { id: 'node-1', name: 'N1', priority: 10, baseUrl: 'ftp://10.0.0.1:21' },
        { id: 'node-2', name: 'N2', priority: 20, baseUrl: 'http://admin:pass@10.0.0.2:4100' },
      ],
    });
    assert.equal(badUrls.ok, false);
    assert.ok(badUrls.errors.some((e) => e.includes('http: or https:')));
    assert.ok(badUrls.errors.some((e) => e.includes('credentials')));

    // Bad timeout ratio (< 3 * heartbeatIntervalMs)
    const badTimeout = validateRedundancyConfig({
      enabled: true,
      mode: 'hot-standby',
      heartbeatIntervalMs: 2000,
      failoverTimeoutMs: 5000,
      nodes: makeNodes(2),
    });
    assert.equal(badTimeout.ok, false);
    assert.ok(badTimeout.errors.some((e) => e.includes('>= 3 * heartbeatIntervalMs')));

    // Prototype pollution via JSON.parse
    const pollutedRaw = JSON.parse(
      '{"enabled":false,"sharding":{"deviceAssignments":{"__proto__":{"preferredNodeId":"node-1"}}}}'
    );
    const pollutedRes = validateRedundancyConfig(pollutedRaw);
    assert.equal(pollutedRes.ok, false);
    assert.ok(pollutedRes.errors.some((e) => e.includes('Forbidden key "__proto__"')));

    // Unknown sharding node reference when enabled
    const badShard = validateRedundancyConfig({
      enabled: true,
      mode: 'active-active',
      nodes: makeNodes(2),
      sharding: {
        deviceAssignments: {
          'plc-9': { preferredNodeId: 'node-99' },
        },
      },
    });
    assert.equal(badShard.ok, false);
    assert.ok(badShard.errors.some((e) => e.includes('does not exist in nodes')));
  });

  await test('stripSecretsForExport removes secrets while keeping envVar names; computeConfigHash is deterministic', () => {
    const withSecrets = {
      ...normalizeRedundancyConfig({
        enabled: true,
        mode: 'hot-standby',
        clusterId: 'cluster-alpha',
        nodes: makeNodes(2),
      }),
      clusterSecret: 'super-secret-value-123456',
      token: 'leak-token',
      witness: {
        mode: 'http-witness',
        url: 'http://10.10.0.254:4200',
        secretEnvVar: 'REDUNDANCY_WITNESS_SECRET',
        witnessSecret: 'witness-secret-123456',
        password: 'db-password',
      },
    };
    const stripped = stripSecretsForExport(withSecrets);
    assert.equal('clusterSecret' in stripped, false);
    assert.equal('token' in stripped, false);
    assert.equal('witnessSecret' in stripped.witness, false);
    assert.equal('password' in stripped.witness, false);
    assert.equal(stripped.secretEnvVar, 'REDUNDANCY_CLUSTER_SECRET');
    assert.equal(stripped.witness.secretEnvVar, 'REDUNDANCY_WITNESS_SECRET');

    const cfgA = normalizeRedundancyConfig({
      enabled: true,
      mode: 'hot-standby',
      clusterId: 'cluster-hash-test',
      nodes: makeNodes(2),
    });
    const cfgB = {
      nodes: [...cfgA.nodes].reverse(),
      clusterId: cfgA.clusterId,
      mode: cfgA.mode,
      enabled: cfgA.enabled,
      heartbeatIntervalMs: cfgA.heartbeatIntervalMs,
      failoverTimeoutMs: cfgA.failoverTimeoutMs,
      failbackPolicy: cfgA.failbackPolicy,
      failbackHoldDownMs: cfgA.failbackHoldDownMs,
      clockDriftWarnMs: cfgA.clockDriftWarnMs,
      pollingPolicy: cfgA.pollingPolicy,
      dbTopology: cfgA.dbTopology,
      secretEnvVar: cfgA.secretEnvVar,
      witness: cfgA.witness,
      health: cfgA.health,
      sharding: cfgA.sharding,
      storeAndForward: cfgA.storeAndForward,
      clientLoadBalancing: cfgA.clientLoadBalancing,
      security: cfgA.security,
      clusterSecret: 'runtime-only-secret-ignored-in-hash',
    };
    assert.equal(computeConfigHash(cfgA), computeConfigHash(cfgB));
  });

  // ---------------------------------------------------------------------------
  // 3. Security: HMAC Signing, Replay Guard & SSRF URL Allowlist
  // ---------------------------------------------------------------------------
  await test('HMAC signing, verification, tamper detection, replay rejection, and non-poisonable nonce table', () => {
    const secret = generateClusterSecret();
    const expectedNodes = ['node-1', 'node-2', 'node-3'];
    const guard = createReplayGuard({ windowMs: 30000, maxNonces: 5 });
    const nowMs = 1700000000000;
    const body = JSON.stringify({ state: 'ACTIVE_LEADER', epoch: 3 });

    const makeHeaders = ({ nodeId = 'node-1', method = 'POST', reqPath = '/api/cluster/heartbeat', payload = body, ts = nowMs, nonce = 'nonce_valid_000001', sigOverride = null, sec = secret } = {}) => ({
      [CLUSTER_AUTH_HEADERS.nodeId]: nodeId,
      [CLUSTER_AUTH_HEADERS.timestamp]: String(ts),
      [CLUSTER_AUTH_HEADERS.nonce]: nonce,
      [CLUSTER_AUTH_HEADERS.signature]: sigOverride ?? signClusterMessage({
        secret: sec,
        nodeId,
        method,
        path: reqPath,
        body: payload,
        timestampMs: ts,
        nonce,
      }),
    });

    // Valid request
    const validHeaders = makeHeaders();
    const ok = guard.verify({
      secret,
      expectedNodeIds: expectedNodes,
      method: 'POST',
      path: '/api/cluster/heartbeat',
      body,
      headers: validHeaders,
      nowMs,
    });
    assert.equal(ok.ok, true);
    assert.equal(ok.nodeId, 'node-1');
    assert.equal(guard.size(), 1);

    // Replay rejected
    const replay = guard.verify({
      secret,
      expectedNodeIds: expectedNodes,
      method: 'POST',
      path: '/api/cluster/heartbeat',
      body,
      headers: validHeaders,
      nowMs: nowMs + 500,
    });
    assert.equal(replay.ok, false);
    assert.equal(replay.code, 'REPLAY_DETECTED');

    // Tampered body rejected
    const tamperedBody = guard.verify({
      secret,
      expectedNodeIds: expectedNodes,
      method: 'POST',
      path: '/api/cluster/heartbeat',
      body: '{"state":"ACTIVE_LEADER","epoch":999}',
      headers: makeHeaders({ nonce: 'nonce_valid_000002' }),
      nowMs,
    });
    assert.equal(tamperedBody.ok, false);
    assert.equal(tamperedBody.code, 'INVALID_SIGNATURE');

    // Tampered path rejected
    const tamperedPath = guard.verify({
      secret,
      expectedNodeIds: expectedNodes,
      method: 'POST',
      path: '/api/cluster/switchover',
      body,
      headers: makeHeaders({ nonce: 'nonce_valid_000003' }),
      nowMs,
    });
    assert.equal(tamperedPath.ok, false);
    assert.equal(tamperedPath.code, 'INVALID_SIGNATURE');

    // Expired timestamp rejected
    const expired = guard.verify({
      secret,
      expectedNodeIds: expectedNodes,
      method: 'POST',
      path: '/api/cluster/heartbeat',
      body,
      headers: makeHeaders({ ts: nowMs - 45000, nonce: 'nonce_valid_000004' }),
      nowMs,
    });
    assert.equal(expired.ok, false);
    assert.equal(expired.code, 'TIMESTAMP_OUT_OF_WINDOW');

    // Fail-closed short secret
    const shortSecret = guard.verify({
      secret: 'too-short',
      expectedNodeIds: expectedNodes,
      method: 'POST',
      path: '/api/cluster/heartbeat',
      body,
      headers: validHeaders,
      nowMs,
    });
    assert.equal(shortSecret.ok, false);
    assert.equal(shortSecret.code, 'INVALID_SECRET');

    // Unauthenticated nonce flood MUST NOT poison or evict valid nonces!
    const badSig = sha256Hex('forged-signature');
    for (let i = 0; i < 20; i += 1) {
      const attack = guard.verify({
        secret,
        expectedNodeIds: expectedNodes,
        method: 'POST',
        path: '/api/cluster/heartbeat',
        body,
        headers: makeHeaders({ nonce: `attacker_flood_${String(i).padStart(4, '0')}`, sigOverride: badSig }),
        nowMs: nowMs + 1000,
      });
      assert.equal(attack.ok, false);
      assert.equal(attack.code, 'INVALID_SIGNATURE');
    }
    assert.equal(guard.size(), 1, 'Unauthenticated requests must never insert into nonce table');

    // Original valid nonce MUST still be rejected as replay after attacker flood
    const stillReplayed = guard.verify({
      secret,
      expectedNodeIds: expectedNodes,
      method: 'POST',
      path: '/api/cluster/heartbeat',
      body,
      headers: validHeaders,
      nowMs: nowMs + 1500,
    });
    assert.equal(stillReplayed.ok, false);
    assert.equal(stillReplayed.code, 'REPLAY_DETECTED');

    // Hardened fail-closed replay cache saturation: never evict unexpired nonces (maxNonces = 5; 1 already stored)
    for (let i = 1; i <= 4; i += 1) {
      const res = guard.verify({
        secret,
        expectedNodeIds: expectedNodes,
        method: 'POST',
        path: '/api/cluster/heartbeat',
        body,
        headers: makeHeaders({ nonce: `legit_nonce_0000${i}` }),
        nowMs: nowMs + 2000 + i,
      });
      assert.equal(res.ok, true);
    }
    assert.equal(guard.size(), 5);

    const saturated = guard.verify({
      secret,
      expectedNodeIds: expectedNodes,
      method: 'POST',
      path: '/api/cluster/heartbeat',
      body,
      headers: makeHeaders({ nonce: 'legit_nonce_00005' }),
      nowMs: nowMs + 2010,
    });
    assert.equal(saturated.ok, false);
    assert.equal(saturated.code, 'REPLAY_CACHE_SATURATED');
    assert.equal(guard.size(), 5);

    // Future-timestamp replay protection: nonce expiry must cover Math.max(nowMs, timestampMs) + windowMs
    const futureGuard = createReplayGuard({ windowMs: 30000, maxNonces: 10 });
    const futureTs = nowMs + 25000;
    const futureHeaders = makeHeaders({ ts: futureTs, nonce: 'future_skew_00001' });
    const firstFuture = futureGuard.verify({
      secret,
      expectedNodeIds: expectedNodes,
      method: 'POST',
      path: '/api/cluster/heartbeat',
      body,
      headers: futureHeaders,
      nowMs,
    });
    assert.equal(firstFuture.ok, true);
    const replayFuture = futureGuard.verify({
      secret,
      expectedNodeIds: expectedNodes,
      method: 'POST',
      path: '/api/cluster/heartbeat',
      body,
      headers: futureHeaders,
      nowMs: nowMs + 31000,
    });
    assert.equal(replayFuture.ok, false);
    assert.equal(replayFuture.code, 'REPLAY_DETECTED');

    // Context-bound HMAC headers (x-ngx-cluster-id & x-ngx-cluster-target)
    const boundGuard = createReplayGuard({ windowMs: 30000, maxNonces: 10 });
    const boundNonce = 'bound_ctx_000001';
    const boundSig = signClusterMessage({
      secret,
      nodeId: 'node-1',
      method: 'POST',
      path: '/api/cluster/heartbeat',
      body,
      timestampMs: nowMs,
      nonce: boundNonce,
      clusterId: 'cluster-alpha',
      targetNodeId: 'node-2',
    });
    const boundHeaders = {
      [CLUSTER_AUTH_HEADERS.nodeId]: 'node-1',
      [CLUSTER_AUTH_HEADERS.timestamp]: String(nowMs),
      [CLUSTER_AUTH_HEADERS.nonce]: boundNonce,
      [CLUSTER_AUTH_HEADERS.signature]: boundSig,
      [CLUSTER_AUTH_HEADERS.clusterId]: 'cluster-alpha',
      [CLUSTER_AUTH_HEADERS.targetNodeId]: 'node-2',
    };
    assert.equal(
      boundGuard.verify({
        secret,
        expectedNodeIds: expectedNodes,
        expectedClusterId: 'cluster-beta',
        expectedTargetNodeId: 'node-2',
        method: 'POST',
        path: '/api/cluster/heartbeat',
        body,
        headers: boundHeaders,
        nowMs,
      }).code,
      'CLUSTER_ID_MISMATCH'
    );
    assert.equal(
      boundGuard.verify({
        secret,
        expectedNodeIds: expectedNodes,
        expectedClusterId: 'cluster-alpha',
        expectedTargetNodeId: 'node-3',
        method: 'POST',
        path: '/api/cluster/heartbeat',
        body,
        headers: boundHeaders,
        nowMs,
      }).code,
      'TARGET_NODE_MISMATCH'
    );
    assert.equal(
      boundGuard.verify({
        secret,
        expectedNodeIds: expectedNodes,
        expectedClusterId: 'cluster-alpha',
        expectedTargetNodeId: 'node-2',
        method: 'POST',
        path: '/api/cluster/heartbeat',
        body,
        headers: boundHeaders,
        nowMs,
      }).ok,
      true
    );
  });

  await test('SSRF URL allowlist enforces exact origin match and blocks credentials, link-local, unspecified, metadata & non-http', () => {
    const cfg = normalizeRedundancyConfig({
      enabled: true,
      mode: 'hot-standby',
      nodes: makeNodes(2),
    });
    const origins = allowedPeerOrigins(cfg);
    assert.equal(origins.size, 2);
    assert.equal(isAllowedClusterUrl('http://10.10.0.1:4100/api/cluster/heartbeat', origins), true);
    assert.equal(isAllowedClusterUrl('http://10.10.0.2:4100/api/cluster/snapshot', origins), true);
    assert.equal(isAllowedClusterUrl('http://169.254.169.254/latest/meta-data', origins), false);
    assert.equal(isAllowedClusterUrl('http://169.254.169.254/latest/meta-data', ['http://169.254.169.254']), false);
    assert.equal(isAllowedClusterUrl('http://0.0.0.0:4100/api/cluster/heartbeat', ['http://0.0.0.0:4100']), false);
    assert.equal(isAllowedClusterUrl('http://[fe80::1]:4100/api/cluster/heartbeat', ['http://[fe80::1]:4100']), false);
    assert.equal(isAllowedClusterUrl('http://[::ffff:169.254.169.254]/latest', ['http://[::ffff:169.254.169.254]']), false);
    assert.equal(isAllowedClusterUrl('http://10.10.0.1:9999/api/cluster/heartbeat', origins), false);
    assert.equal(isAllowedClusterUrl('http://user:pass@10.10.0.1:4100/api/cluster/heartbeat', origins), false);
    assert.equal(isAllowedClusterUrl('file:///etc/passwd', origins), false);

    const ssrfSchemaCheck = validateRedundancyConfig({
      enabled: true,
      mode: 'hot-standby',
      nodes: [
        { id: 'node-1', name: 'N1', priority: 10, baseUrl: 'http://169.254.169.254:80' },
        { id: 'node-2', name: 'N2', priority: 20, baseUrl: 'http://0.0.0.0:4100' },
      ],
    });
    assert.equal(ssrfSchemaCheck.ok, false);
  });

  // ---------------------------------------------------------------------------
  // 4. Health Scoring
  // ---------------------------------------------------------------------------
  await test('Health scoring handles healthy, sync-link-only cut, plant link cut, Blind Primary, DB & disk full', () => {
    const policy = { minHealthyScore: 60, degradedScore: 80, maxDiskUsedRatio: 0.95, maxEventLoopLagMs: 500 };

    const healthy = computeHealthScore({
      processHealthy: true,
      plantLinkHealthy: true,
      configuredDeviceCount: 10,
      plcReachabilityRatio: 1,
      dbHealthy: true,
      diskUsedRatio: 0.4,
      eventLoopLagMs: 12,
      syncLinkHealthy: true,
    }, policy);
    assert.equal(healthy.score, 100);
    assert.equal(healthy.status, 'healthy');

    // Sync-only cable cut must NOT cause false failover
    const syncOnlyCut = computeHealthScore({
      processHealthy: true,
      plantLinkHealthy: true,
      configuredDeviceCount: 10,
      plcReachabilityRatio: 1,
      dbHealthy: true,
      diskUsedRatio: 0.4,
      eventLoopLagMs: 15,
      syncLinkHealthy: false,
    }, policy);
    assert.equal(syncOnlyCut.score, 95);
    assert.ok(syncOnlyCut.score >= policy.minHealthyScore);
    assert.ok(syncOnlyCut.reasons.includes('sync_link_degraded'));

    // Plant link cut drops well below minHealthyScore
    const plantCut = computeHealthScore({
      processHealthy: true,
      plantLinkHealthy: false,
      configuredDeviceCount: 10,
      plcReachabilityRatio: 1,
      dbHealthy: true,
    }, policy);
    assert.ok(plantCut.score < policy.minHealthyScore);
    assert.equal(plantCut.status, 'critical');
    assert.ok(plantCut.reasons.includes('plant_link_down'));

    // Blind Primary (0% PLC reachability while devices configured)
    const blindPrimary = computeHealthScore({
      processHealthy: true,
      plantLinkHealthy: true,
      configuredDeviceCount: 8,
      plcReachabilityRatio: 0,
      dbHealthy: true,
    }, policy);
    assert.ok(blindPrimary.score < policy.minHealthyScore);
    assert.equal(blindPrimary.status, 'critical');
    assert.ok(blindPrimary.reasons.includes('plc_unreachable'));

    // Disk full penalty
    const diskFull = computeHealthScore({
      processHealthy: true,
      plantLinkHealthy: true,
      diskUsedRatio: 0.98,
    }, policy);
    assert.equal(diskFull.score, 60);
    assert.equal(diskFull.status, 'degraded');
    assert.ok(diskFull.reasons.includes('disk_full'));

    // Shared Postgres down penalty vs local SQLite down
    const sharedPgDown = computeHealthScore({
      processHealthy: true,
      plantLinkHealthy: true,
      dbHealthy: false,
      dbTopology: 'shared-postgres',
    }, policy);
    assert.equal(sharedPgDown.score, 55);
    assert.equal(sharedPgDown.status, 'critical');

    const localSqliteDown = computeHealthScore({
      processHealthy: true,
      plantLinkHealthy: true,
      dbHealthy: false,
      dbTopology: 'local-sqlite-replicated',
    }, policy);
    assert.equal(localSqliteDown.score, 85);
    assert.equal(localSqliteDown.status, 'healthy');
  });

  // ---------------------------------------------------------------------------
  // 5. N-Node Election, Quorum & Split-Brain Fencing
  // ---------------------------------------------------------------------------
  await test('2-Node + Witness: healthy, Primary crash takeover, Split-Brain fence, Syncing gate, Manual & Delayed-Auto failback, Clock drift', () => {
    const config = normalizeRedundancyConfig({
      enabled: true,
      mode: 'hot-standby',
      clusterId: 'cluster-ha-2w',
      failbackPolicy: 'manual',
      failbackHoldDownMs: 60000,
      clockDriftWarnMs: 1000,
      nodes: makeNodes(2),
      witness: { mode: 'http-witness', url: 'http://10.10.0.254:4200/witness' },
    });
    const configHash = computeConfigHash(config);
    const t0 = 1700000000000;

    assert.deepEqual(calculateQuorum(2, true), { totalVoters: 3, quorumRequired: 2 });

    // Healthy pair -> node-1 leads
    const healthy1 = evaluateClusterElection({
      config,
      localNodeId: 'node-1',
      nowMs: t0,
      currentState: { epoch: 0, syncReady: true, configHash },
      localHealth: { processHealthy: true, score: 100, status: 'healthy' },
      peers: [{ nodeId: 'node-2', reachable: true, lastSeenMs: t0 - 200, healthScore: 100, syncReady: true, configHash, epoch: 0 }],
      witnessVote: true,
    });
    assert.equal(healthy1.state, 'ACTIVE_LEADER');
    assert.equal(healthy1.leaderNodeId, 'node-1');
    assert.equal(healthy1.clusterHealthMode, 'REDUNDANT_HEALTHY');
    assert.equal(healthy1.epoch, 1);
    assert.equal(healthy1.fencingToken, '1:node-1');

    // Primary crashes -> Standby node-2 takes over via Witness vote (1 + 1 = 2 >= 2)
    const takeover2 = evaluateClusterElection({
      config,
      localNodeId: 'node-2',
      nowMs: t0 + 6000,
      currentState: { epoch: 1, leaderNodeId: 'node-1', syncReady: true, configHash },
      localHealth: { processHealthy: true, score: 100, status: 'healthy' },
      peers: [{ nodeId: 'node-1', reachable: false, lastSeenMs: t0, healthScore: 0, syncReady: true, configHash, epoch: 1 }],
      witnessVote: true,
    });
    assert.equal(takeover2.state, 'ACTIVE_LEADER');
    assert.equal(takeover2.leaderNodeId, 'node-2');
    assert.equal(takeover2.isLeader, true);
    assert.equal(takeover2.canWrite, true);
    assert.equal(takeover2.clusterHealthMode, 'DEGRADED_SIMPLEX');
    assert.equal(takeover2.epoch, 2);
    assert.equal(takeover2.fencingToken, '2:node-2');

    // Split-Brain: isolated Primary sees neither node-2 nor Witness -> FENCED (1 < 2)
    const fenced1 = evaluateClusterElection({
      config,
      localNodeId: 'node-1',
      nowMs: t0 + 6000,
      currentState: { epoch: 1, leaderNodeId: 'node-1', syncReady: true, configHash },
      localHealth: { processHealthy: true, score: 100, status: 'healthy' },
      peers: [{ nodeId: 'node-2', reachable: false, lastSeenMs: t0, healthScore: 0, configHash, epoch: 1 }],
      witnessVote: false,
    });
    assert.equal(fenced1.state, 'FENCED');
    assert.equal(fenced1.isLeader, false);
    assert.equal(fenced1.canWrite, false);
    assert.equal(fenced1.leaderNodeId, null);
    assert.equal(fenced1.fencingToken, null);
    assert.equal(fenced1.clusterHealthMode, 'SPLIT_BRAIN_FENCED');
    assert.equal(fenced1.fencedReason, 'quorum_lost');

    // Catch-up Gate: node-1 returns with syncReady=false -> CANNOT steal leadership from ready node-2
    const syncing1 = evaluateClusterElection({
      config,
      localNodeId: 'node-1',
      nowMs: t0 + 10000,
      currentState: { epoch: 2, leaderNodeId: 'node-2', syncReady: false, configHash },
      localHealth: { processHealthy: true, score: 100, status: 'healthy' },
      peers: [{ nodeId: 'node-2', reachable: true, lastSeenMs: t0 + 9900, healthScore: 100, syncReady: true, configHash, epoch: 2 }],
      witnessVote: true,
    });
    assert.equal(syncing1.state, 'SYNCING');
    assert.equal(syncing1.leaderNodeId, 'node-2');
    assert.equal(syncing1.isLeader, false);
    assert.equal(syncing1.canWrite, false);
    assert.equal(syncing1.clusterHealthMode, 'SYNCING');

    // Manual failback anti-flapping: node-1 is now syncReady=true, but node-2 stays leader until manual request
    const holdManual = evaluateClusterElection({
      config,
      localNodeId: 'node-2',
      nowMs: t0 + 20000,
      currentState: { epoch: 2, leaderNodeId: 'node-2', syncReady: true, configHash },
      localHealth: { processHealthy: true, score: 100, status: 'healthy' },
      peers: [{ nodeId: 'node-1', reachable: true, lastSeenMs: t0 + 19900, healthScore: 100, syncReady: true, configHash, epoch: 2, stableHealthySinceMs: t0 + 10000 }],
      witnessVote: true,
      manualFailbackRequested: false,
    });
    assert.equal(holdManual.leaderNodeId, 'node-2');
    assert.equal(holdManual.state, 'ACTIVE_LEADER');
    assert.equal(holdManual.clusterHealthMode, 'REDUNDANT_HEALTHY');

    const doManualFailback = evaluateClusterElection({
      config,
      localNodeId: 'node-2',
      nowMs: t0 + 25000,
      currentState: { epoch: 2, leaderNodeId: 'node-2', syncReady: true, configHash },
      localHealth: { processHealthy: true, score: 100, status: 'healthy' },
      peers: [{ nodeId: 'node-1', reachable: true, lastSeenMs: t0 + 24900, healthScore: 100, syncReady: true, configHash, epoch: 2 }],
      witnessVote: true,
      manualFailbackRequested: true,
    });
    assert.equal(doManualFailback.leaderNodeId, 'node-1');
    assert.equal(doManualFailback.state, 'STANDBY_READY');
    assert.equal(doManualFailback.epoch, 3);

    // Delayed auto-failback hold-down (60s)
    const delayedConfig = { ...config, failbackPolicy: 'delayed-auto', failbackHoldDownMs: 60000 };
    const beforeHoldDown = evaluateClusterElection({
      config: delayedConfig,
      localNodeId: 'node-2',
      nowMs: t0 + 40000,
      currentState: { epoch: 2, leaderNodeId: 'node-2', syncReady: true, configHash },
      localHealth: { processHealthy: true, score: 100, status: 'healthy' },
      peers: [{ nodeId: 'node-1', reachable: true, lastSeenMs: t0 + 39900, healthScore: 100, syncReady: true, configHash, epoch: 2, stableHealthySinceMs: t0 + 10000 }],
      witnessVote: true,
    });
    assert.equal(beforeHoldDown.leaderNodeId, 'node-2');

    const afterHoldDown = evaluateClusterElection({
      config: delayedConfig,
      localNodeId: 'node-2',
      nowMs: t0 + 70000,
      currentState: { epoch: 2, leaderNodeId: 'node-2', syncReady: true, configHash },
      localHealth: { processHealthy: true, score: 100, status: 'healthy' },
      peers: [{ nodeId: 'node-1', reachable: true, lastSeenMs: t0 + 69900, healthScore: 100, syncReady: true, configHash, epoch: 2, stableHealthySinceMs: t0 + 10000 }],
      witnessVote: true,
    });
    assert.equal(afterHoldDown.leaderNodeId, 'node-1');
    assert.equal(afterHoldDown.epoch, 3);

    // Clock drift warning
    const driftRes = evaluateClusterElection({
      config,
      localNodeId: 'node-1',
      nowMs: t0 + 80000,
      currentState: { epoch: 3, leaderNodeId: 'node-1', syncReady: true, configHash },
      localHealth: { processHealthy: true, score: 100, status: 'healthy' },
      peers: [{ nodeId: 'node-2', reachable: true, lastSeenMs: t0 + 79900, healthScore: 100, syncReady: true, configHash, epoch: 3, clockOffsetMs: 2400 }],
      witnessVote: true,
    });
    assert.equal(driftRes.maxClockDriftMs, 2400);
    assert.equal(driftRes.clockDriftWarning, true);
  });

  await test('3-Node cluster (no witness): leader crash takeover & 2-of-3 crash fences survivor', () => {
    const config = normalizeRedundancyConfig({
      enabled: true,
      mode: 'hot-standby',
      clusterId: 'cluster-3n',
      nodes: makeNodes(3),
      witness: { mode: 'none' },
    });
    const configHash = computeConfigHash(config);
    const t0 = 1700000000000;
    assert.deepEqual(calculateQuorum(3, false), { totalVoters: 3, quorumRequired: 2 });

    // node-1 crashes -> node-2 & node-3 form quorum (2 >= 2), node-2 becomes leader
    const resNode2 = evaluateClusterElection({
      config,
      localNodeId: 'node-2',
      nowMs: t0 + 5000,
      currentState: { epoch: 1, leaderNodeId: 'node-1', syncReady: true, configHash },
      localHealth: { processHealthy: true, score: 100, status: 'healthy' },
      peers: [
        { nodeId: 'node-1', reachable: false, lastSeenMs: t0, healthScore: 0, configHash, epoch: 1 },
        { nodeId: 'node-3', reachable: true, lastSeenMs: t0 + 4800, healthScore: 100, syncReady: true, configHash, epoch: 1 },
      ],
    });
    assert.equal(resNode2.state, 'ACTIVE_LEADER');
    assert.equal(resNode2.leaderNodeId, 'node-2');
    assert.equal(resNode2.epoch, 2);
    assert.equal(resNode2.clusterHealthMode, 'REDUNDANT_HEALTHY');

    // node-1 AND node-2 both crash -> node-3 has 1/3 votes < quorum 2 -> FENCED
    const resNode3Fenced = evaluateClusterElection({
      config,
      localNodeId: 'node-3',
      nowMs: t0 + 12000,
      currentState: { epoch: 2, leaderNodeId: 'node-2', syncReady: true, configHash },
      localHealth: { processHealthy: true, score: 100, status: 'healthy' },
      peers: [
        { nodeId: 'node-1', reachable: false, lastSeenMs: t0, healthScore: 0, configHash, epoch: 1 },
        { nodeId: 'node-2', reachable: false, lastSeenMs: t0 + 5000, healthScore: 0, configHash, epoch: 2 },
      ],
    });
    assert.equal(resNode3Fenced.state, 'FENCED');
    assert.equal(resNode3Fenced.isLeader, false);
    assert.equal(resNode3Fenced.canWrite, false);
    assert.equal(resNode3Fenced.clusterHealthMode, 'SPLIT_BRAIN_FENCED');
  });

  await test('5-Node cluster (no witness): quorum=3, tolerates 2 failures, fences on 3 failures', () => {
    const config = normalizeRedundancyConfig({
      enabled: true,
      mode: 'active-active',
      clusterId: 'cluster-5n',
      nodes: makeNodes(5),
      witness: { mode: 'none' },
    });
    const configHash = computeConfigHash(config);
    const t0 = 1700000000000;
    assert.deepEqual(calculateQuorum(5, false), { totalVoters: 5, quorumRequired: 3 });

    // 2 nodes down (node-1, node-2), 3 alive (node-3, node-4, node-5) -> quorum 3/5 satisfied!
    const twoDown = evaluateClusterElection({
      config,
      localNodeId: 'node-3',
      nowMs: t0 + 6000,
      currentState: { epoch: 1, leaderNodeId: 'node-1', syncReady: true, configHash },
      localHealth: { processHealthy: true, score: 100, status: 'healthy' },
      peers: [
        { nodeId: 'node-1', reachable: false, lastSeenMs: t0, healthScore: 0, configHash },
        { nodeId: 'node-2', reachable: false, lastSeenMs: t0, healthScore: 0, configHash },
        { nodeId: 'node-4', reachable: true, lastSeenMs: t0 + 5800, healthScore: 100, syncReady: true, configHash, epoch: 1 },
        { nodeId: 'node-5', reachable: true, lastSeenMs: t0 + 5900, healthScore: 100, syncReady: true, configHash, epoch: 1 },
      ],
    });
    assert.equal(twoDown.state, 'ACTIVE_LEADER');
    assert.equal(twoDown.leaderNodeId, 'node-3');
    assert.equal(twoDown.quorum.hasQuorum, true);
    assert.deepEqual(twoDown.eligibleNodeIds, ['node-3', 'node-4', 'node-5']);

    // 3 nodes down -> only 2 alive (votes=2 < 3) -> FENCED
    const threeDown = evaluateClusterElection({
      config,
      localNodeId: 'node-4',
      nowMs: t0 + 12000,
      currentState: { epoch: 2, leaderNodeId: 'node-3', syncReady: true, configHash },
      localHealth: { processHealthy: true, score: 100, status: 'healthy' },
      peers: [
        { nodeId: 'node-1', reachable: false, lastSeenMs: t0, healthScore: 0, configHash },
        { nodeId: 'node-2', reachable: false, lastSeenMs: t0, healthScore: 0, configHash },
        { nodeId: 'node-3', reachable: false, lastSeenMs: t0 + 6000, healthScore: 0, configHash },
        { nodeId: 'node-5', reachable: true, lastSeenMs: t0 + 11800, healthScore: 100, syncReady: true, configHash, epoch: 2 },
      ],
    });
    assert.equal(threeDown.state, 'FENCED');
    assert.equal(threeDown.quorum.hasQuorum, false);
    assert.equal(threeDown.clusterHealthMode, 'SPLIT_BRAIN_FENCED');
  });

  await test('Hardened election: 3-node asymmetric partition step-down (C-02), gateway-tcp warning (C-03), active-active shardEpoch (C-10) & clock-independent failback (M-01)', () => {
    const config3 = normalizeRedundancyConfig({
      enabled: true,
      mode: 'hot-standby',
      clusterId: 'cluster-3n-asym',
      nodes: makeNodes(3),
      witness: { mode: 'none' },
    });
    const hash3 = computeConfigHash(config3);
    const t0 = 1700000000000;

    // C-02: Node-1 is ACTIVE_LEADER at epoch 1; partition between node-1 and node-2;
    // node-3 (STANDBY_READY) reports acknowledgedLeaderId='node-2' at epoch 2.
    // Node-1 MUST step down and adopt node-2 at epoch 2 (NEVER remain dual-active!).
    const asymStepDown = evaluateClusterElection({
      config: config3,
      localNodeId: 'node-1',
      nowMs: t0 + 5000,
      currentState: { state: 'ACTIVE_LEADER', epoch: 1, leaderNodeId: 'node-1', syncReady: true, configHash: hash3 },
      localHealth: { processHealthy: true, score: 100, status: 'healthy' },
      peers: [
        { nodeId: 'node-2', reachable: false, lastSeenMs: t0, healthScore: 0, configHash: hash3, epoch: 1 },
        { nodeId: 'node-3', reachable: true, lastSeenMs: t0 + 4900, state: 'STANDBY_READY', leaderNodeId: 'node-2', acknowledgedLeaderId: 'node-2', healthScore: 100, syncReady: true, configHash: hash3, epoch: 2 },
      ],
    });
    assert.equal(asymStepDown.isLeader, false);
    assert.equal(asymStepDown.canWrite, false);
    assert.equal(asymStepDown.state, 'STANDBY_READY');
    assert.equal(asymStepDown.leaderNodeId, 'node-2');
    assert.equal(asymStepDown.epoch, 2);

    // C-02 equal-epoch dissent: node-1 is STANDBY_READY at epoch 2 (leader node-2); node-2 still unreachable,
    // node-3 still reports leaderNodeId='node-2' at epoch 2 -> node-1 MUST NOT usurp leadership!
    const noUsurp = evaluateClusterElection({
      config: config3,
      localNodeId: 'node-1',
      nowMs: t0 + 6000,
      currentState: { state: 'STANDBY_READY', epoch: 2, leaderNodeId: 'node-2', syncReady: true, configHash: hash3 },
      localHealth: { processHealthy: true, score: 100, status: 'healthy' },
      peers: [
        { nodeId: 'node-2', reachable: false, lastSeenMs: t0, healthScore: 0, configHash: hash3, epoch: 1 },
        { nodeId: 'node-3', reachable: true, lastSeenMs: t0 + 5900, state: 'STANDBY_READY', leaderNodeId: 'node-2', acknowledgedLeaderId: 'node-2', healthScore: 100, syncReady: true, configHash: hash3, epoch: 2 },
      ],
    });
    assert.equal(noUsurp.isLeader, false);
    assert.equal(noUsurp.leaderNodeId, 'node-2');

    // C-03: gateway-tcp non-exclusive witness emits quorumWarning and does NOT count as exclusive split-brain voter
    const gwCfg = normalizeRedundancyConfig({
      enabled: true,
      mode: 'hot-standby',
      clusterId: 'cluster-gw',
      nodes: makeNodes(2),
      witness: { mode: 'gateway-tcp', host: '10.10.0.254', port: 80 },
    });
    const gwHash = computeConfigHash(gwCfg);
    const gwRes = evaluateClusterElection({
      config: gwCfg,
      localNodeId: 'node-1',
      nowMs: t0,
      currentState: { epoch: 0, syncReady: true, configHash: gwHash },
      localHealth: { processHealthy: true, score: 100 },
      peers: [{ nodeId: 'node-2', reachable: true, lastSeenMs: t0 - 100, healthScore: 100, syncReady: true, configHash: gwHash, epoch: 0 }],
      witnessVote: true,
    });
    assert.equal(gwRes.quorumWarning, 'non_exclusive_gateway_witness');
    assert.equal(gwRes.quorum.totalVoters, 2);

    // C-10: Active-Active fencingToken includes monotonic shardEpoch when membership changes
    const aaCfg = normalizeRedundancyConfig({
      enabled: true,
      mode: 'active-active',
      clusterId: 'cluster-aa-fence',
      nodes: makeNodes(3),
      witness: { mode: 'none' },
    });
    const aaHash = computeConfigHash(aaCfg);
    const aaAll3 = evaluateClusterElection({
      config: aaCfg,
      localNodeId: 'node-1',
      nowMs: t0,
      currentState: { epoch: 0, shardEpoch: 0, syncReady: true, configHash: aaHash },
      localHealth: { processHealthy: true, score: 100 },
      peers: [
        { nodeId: 'node-2', reachable: true, lastSeenMs: t0 - 100, healthScore: 100, syncReady: true, configHash: aaHash, epoch: 0 },
        { nodeId: 'node-3', reachable: true, lastSeenMs: t0 - 100, healthScore: 100, syncReady: true, configHash: aaHash, epoch: 0 },
      ],
    });
    assert.equal(aaAll3.fencingToken, '1:node-1:s1');
    const aaTwoUp = evaluateClusterElection({
      config: aaCfg,
      localNodeId: 'node-1',
      nowMs: t0 + 6000,
      currentState: { ...aaAll3, syncReady: true, configHash: aaHash },
      localHealth: { processHealthy: true, score: 100 },
      peers: [
        { nodeId: 'node-2', reachable: true, lastSeenMs: t0 + 5900, healthScore: 100, syncReady: true, configHash: aaHash, epoch: 1 },
        { nodeId: 'node-3', reachable: false, lastSeenMs: t0, healthScore: 0, syncReady: true, configHash: aaHash, epoch: 1 },
      ],
    });
    assert.equal(aaTwoUp.epoch, 1);
    assert.equal(aaTwoUp.shardEpoch, 2);
    assert.equal(aaTwoUp.fencingToken, '1:node-1:s2');

    // M-01: Clock-independent stableHealthyDurationMs triggers delayed-auto failback even under skewed wall clocks
    const delayedCfg = { ...config3, failbackPolicy: 'delayed-auto', failbackHoldDownMs: 30000 };
    const skewedFailback = evaluateClusterElection({
      config: delayedCfg,
      localNodeId: 'node-2',
      nowMs: t0 + 10000,
      currentState: { state: 'ACTIVE_LEADER', epoch: 2, leaderNodeId: 'node-2', syncReady: true, configHash: hash3 },
      localHealth: { processHealthy: true, score: 100 },
      peers: [
        // Skewed stableHealthySinceMs (in the future!) would fail wall-clock diff, but stableHealthyDurationMs=35000 succeeds!
        { nodeId: 'node-1', reachable: true, lastSeenMs: t0 + 9900, healthScore: 100, syncReady: true, configHash: hash3, epoch: 2, stableHealthySinceMs: t0 + 99999, stableHealthyDurationMs: 35000 },
        { nodeId: 'node-3', reachable: true, lastSeenMs: t0 + 9900, healthScore: 100, syncReady: true, configHash: hash3, epoch: 2 },
      ],
    });
    assert.equal(skewedFailback.leaderNodeId, 'node-1');
    assert.equal(skewedFailback.reason, 'delayed_auto_failback');
  });

  // ---------------------------------------------------------------------------
  // 6. N-Node Active-Active & Hot-Standby Sharding
  // ---------------------------------------------------------------------------
  await test('Active-Active sharding: preferredNodeId, failoverOrder, deterministic hash across 3 nodes, failover redistribution & FENCED block', () => {
    const config = normalizeRedundancyConfig({
      enabled: true,
      mode: 'active-active',
      clusterId: 'cluster-aa-3',
      nodes: makeNodes(3),
      sharding: {
        deviceAssignments: {
          'plc-preferred': { preferredNodeId: 'node-2', failoverOrder: ['node-3', 'node-1'] },
        },
      },
    });

    const healthyState = {
      state: 'ACTIVE_LEADER',
      leaderNodeId: 'node-1',
      fencingToken: '4:node-1',
      eligibleNodeIds: ['node-1', 'node-2', 'node-3'],
    };

    // Preferred node respected
    const pref = resolveDeviceOwnership({
      config,
      electionState: healthyState,
      localNodeId: 'node-2',
      deviceId: 'plc-preferred',
    });
    assert.equal(pref.ownerNodeId, 'node-2');
    assert.equal(pref.isLocalOwner, true);
    assert.equal(pref.canPoll, true);
    assert.equal(pref.canWrite, true);

    // Deterministic hash across 30 unassigned devices: every node agrees 100% identically
    const devices = Array.from({ length: 30 }, (_, i) => `plc-auto-${i + 1}`);
    const view1 = resolveAllDeviceOwnership({ config, electionState: healthyState, localNodeId: 'node-1', deviceIds: devices });
    const view2 = resolveAllDeviceOwnership({ config, electionState: healthyState, localNodeId: 'node-2', deviceIds: devices });
    const view3 = resolveAllDeviceOwnership({ config, electionState: healthyState, localNodeId: 'node-3', deviceIds: devices });

    for (const dev of devices) {
      assert.equal(view1.byDeviceId[dev].ownerNodeId, view2.byDeviceId[dev].ownerNodeId);
      assert.equal(view2.byDeviceId[dev].ownerNodeId, view3.byDeviceId[dev].ownerNodeId);
    }
    // Distribution covers all 3 nodes
    assert.ok(view1.ownedDeviceIds.length > 0);
    assert.ok(view2.ownedDeviceIds.length > 0);
    assert.ok(view3.ownedDeviceIds.length > 0);
    assert.equal(view1.ownedDeviceIds.length + view2.ownedDeviceIds.length + view3.ownedDeviceIds.length, 30);

    // node-2 dies -> plc-preferred fails over to failoverOrder[0] = node-3, and all 30 auto devices redistribute cleanly between node-1 & node-3
    const node2DeadState = {
      state: 'ACTIVE_LEADER',
      leaderNodeId: 'node-1',
      fencingToken: '5:node-1',
      eligibleNodeIds: ['node-1', 'node-3'],
    };
    const failoverPref = resolveDeviceOwnership({
      config,
      electionState: node2DeadState,
      localNodeId: 'node-3',
      deviceId: 'plc-preferred',
    });
    assert.equal(failoverPref.ownerNodeId, 'node-3');
    assert.equal(failoverPref.isLocalOwner, true);
    assert.equal(failoverPref.canWrite, true);

    const red1 = resolveAllDeviceOwnership({ config, electionState: node2DeadState, localNodeId: 'node-1', deviceIds: devices });
    const red3 = resolveAllDeviceOwnership({ config, electionState: node2DeadState, localNodeId: 'node-3', deviceIds: devices });
    assert.equal(red1.ownedDeviceIds.length + red3.ownedDeviceIds.length, 30);
    for (const dev of devices) {
      assert.notEqual(red1.byDeviceId[dev].ownerNodeId, 'node-2');
      assert.equal(red1.byDeviceId[dev].ownerNodeId, red3.byDeviceId[dev].ownerNodeId);
    }

    // FENCED -> zero polling, zero writing
    const fencedState = {
      state: 'FENCED',
      leaderNodeId: null,
      fencingToken: null,
      eligibleNodeIds: [],
    };
    const fencedDev = resolveDeviceOwnership({
      config,
      electionState: fencedState,
      localNodeId: 'node-1',
      deviceId: 'plc-preferred',
    });
    assert.equal(fencedDev.ownerNodeId, null);
    assert.equal(fencedDev.canPoll, false);
    assert.equal(fencedDev.canWrite, false);
    assert.equal(fencedDev.pollingMode, 'fenced');
  });

  // ---------------------------------------------------------------------------
  // 7. Store-and-Forward Spool Queue
  // ---------------------------------------------------------------------------
  await test('Store-and-Forward: live-before-backfill, chronological ordering, dedupe & alarm/audit eviction protection', () => {
    const spool = createSpoolQueue({ maxItems: 5, maxBufferBytes: 1024 });

    // Enqueue backfill & live out of order
    spool.enqueue({ idempotencyKey: 'bf-2', lane: 'backfill', kind: 'telemetry', sourceTimestampMs: 2000, sourceNodeId: 'node-1', payload: { v: 2 }, byteSize: 50 });
    spool.enqueue({ idempotencyKey: 'bf-1', lane: 'backfill', kind: 'telemetry', sourceTimestampMs: 1000, sourceNodeId: 'node-1', payload: { v: 1 }, byteSize: 50 });
    spool.enqueue({ idempotencyKey: 'lv-2', lane: 'live', kind: 'alarm', sourceTimestampMs: 4000, sourceNodeId: 'node-1', payload: { a: 'HI' }, byteSize: 50 });
    spool.enqueue({ idempotencyKey: 'lv-1', lane: 'live', kind: 'audit', sourceTimestampMs: 3000, sourceNodeId: 'node-1', payload: { u: 'op' }, byteSize: 50 });

    // Deduplication
    const dup = spool.enqueue({ idempotencyKey: 'lv-2', lane: 'live', kind: 'alarm', sourceTimestampMs: 4000, sourceNodeId: 'node-1', payload: { a: 'HI' }, byteSize: 50 });
    assert.equal(dup.accepted, false);
    assert.equal(dup.duplicate, true);

    // Peek drains live chronological first, then backfill chronological
    const batch = spool.peekBatch(10);
    assert.deepEqual(batch.map((x) => x.idempotencyKey), ['lv-1', 'lv-2', 'bf-1', 'bf-2']);

    // Add 3 more telemetry items -> exceeds maxItems=5 -> must evict oldest telemetry (bf-1, bf-2), NEVER touching alarm/audit!
    spool.enqueue({ idempotencyKey: 't-3', lane: 'live', kind: 'telemetry', sourceTimestampMs: 5000, sourceNodeId: 'node-1', payload: { v: 3 }, byteSize: 50 });
    spool.enqueue({ idempotencyKey: 't-4', lane: 'live', kind: 'telemetry', sourceTimestampMs: 6000, sourceNodeId: 'node-1', payload: { v: 4 }, byteSize: 50 });
    spool.enqueue({ idempotencyKey: 't-5', lane: 'live', kind: 'telemetry', sourceTimestampMs: 7000, sourceNodeId: 'node-1', payload: { v: 5 }, byteSize: 50 });

    const st = spool.stats();
    assert.equal(st.totalItems, 5);
    assert.equal(st.alarmCount, 1);
    assert.equal(st.droppedTelemetryCount, 2);
    assert.equal(st.droppedCriticalCount, 0);
    assert.equal(spool.has('lv-1'), true, 'audit item must be protected');
    assert.equal(spool.has('lv-2'), true, 'alarm item must be protected');
    assert.equal(spool.has('bf-1'), false, 'oldest telemetry must be evicted first');
    assert.equal(spool.has('bf-2'), false, 'second oldest telemetry must be evicted next');

    // Ack batch
    const acked = spool.ackBatch(['lv-1', 'lv-2']);
    assert.equal(acked, 2);
    assert.equal(spool.stats().totalItems, 3);
    assert.equal(spool.stats().totalBytes, 150);
    assert.equal(spool.stats().oldestTimestampMs, 5000);
  });

  // ---------------------------------------------------------------------------
  // 8. Hexagonal Port Contracts
  // ---------------------------------------------------------------------------
  await test('Hexagonal port contracts validate all 7 ports and reject incomplete adapters', async () => {
    const ports = createNoopPorts();
    assert.equal(Object.keys(PORT_CONTRACTS).length, 7);
    assert.ok(typeof ports.clock.nowMs() === 'number');
    await ports.audit.record({ action: 'test_event' });
    assert.equal(ports.audit.getEntries().length, 1);

    assert.throws(
      () => assertPortContract('WitnessPort', { checkStatus: async () => ({}) }),
      /missing required methods: acquireOrRenewLease/
    );
    assert.throws(
      () => assertPortContract('UnknownPort', {}),
      /Unknown port contract/
    );
  });

  console.log(`\nALL ${passed} TESTS PASSED!\n`);
}

run().catch((err) => {
  console.error('\nTEST FAILURE:', err);
  process.exit(1);
});
